import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import {
  DONE_KEPT_MS,
  INBOX_LEVELS,
  INBOX_LIMIT,
  INBOX_OUTCOME_KINDS,
  isAllowedBrowserUrl,
  type InboxAction,
  type InboxBlock,
  type InboxCard,
  type InboxHistory,
  type InboxLevel,
  type InboxLink,
  type InboxOutcomeKind,
  type SettledRecord
} from '@shared/inbox'
import { BackgroundFile } from '../../../main/backgroundFile'
import { cleanModelSetting } from '@shared/pickAgain'

export const INBOX_FILE_VERSION = 2

export interface SavedInbox {
  version: 2
  cards: InboxCard[]
  settled: SettledRecord[]
}

export interface LoadedInbox {
  data: SavedInbox
  migrated: boolean
}

const LEGACY_AUTO_SESSION_KEY = /^(ask|exit|done|failed):/

function inboxFile(): string {
  return path.join(app.getPath('userData'), 'inbox.json')
}

function asString(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback
}

function asLevel(v: unknown): InboxLevel {
  return INBOX_LEVELS.includes(v as InboxLevel) ? (v as InboxLevel) : 'normal'
}

function cleanWhere(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim()
    if (!key || key === 'source') continue
    if (typeof v === 'string' && v) out[key] = v.slice(0, INBOX_LIMIT.whereValue)
  }
  return out
}

function cleanLinks(raw: unknown): InboxLink[] {
  if (!Array.isArray(raw)) return []
  const out: InboxLink[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const l = item as Record<string, unknown>
    const to = l.to as Record<string, unknown> | undefined
    if (typeof l.label !== 'string' || !l.label || !to || typeof to !== 'object') continue
    if (to.type === 'browser' && isAllowedBrowserUrl(to.url))
      out.push({
        label: l.label,
        to: { type: 'browser', url: to.url },
        ...(l.auto ? { auto: true } : {})
      })
    else if (to.type === 'session' && typeof to.session === 'string' && to.session)
      out.push({
        label: l.label,
        to: { type: 'session', session: to.session },
        ...(l.auto ? { auto: true } : {})
      })
    else if (to.type === 'settings' && typeof to.pane === 'string' && to.pane)
      out.push({
        label: l.label,
        to: { type: 'settings', pane: to.pane },
        ...(l.auto ? { auto: true } : {})
      })
    else if (to.type === 'model-setting') {
      const setting = cleanModelSetting(to.setting)
      if (setting)
        out.push({
          label: l.label,
          to: { type: 'model-setting', setting },
          ...(l.auto ? { auto: true } : {})
        })
    }
  }
  return out.slice(0, INBOX_LIMIT.links)
}

function cleanNewSessionActions(raw: unknown): InboxAction[] {
  if (!Array.isArray(raw)) return []
  const out: InboxAction[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const a = item as Record<string, unknown>
    const run = a.run as Record<string, unknown> | undefined
    if (
      typeof a.id !== 'string' ||
      !a.id ||
      typeof a.label !== 'string' ||
      !a.label ||
      run?.type !== 'new-session' ||
      typeof run.task !== 'string' ||
      !run.task
    )
      continue
    const style: 'main' | 'normal' | undefined =
      a.style === 'main'
        ? 'main'
        : a.style === 'danger' || a.style === 'normal'
          ? 'normal'
          : undefined
    const takes = Array.isArray(a.takes)
      ? a.takes.filter((t): t is string => typeof t === 'string' && t.length > 0)
      : undefined
    out.push({
      id: a.id,
      label: a.label,
      ...(style ? { style } : {}),
      ...(takes?.length ? { takes } : {}),
      ...(typeof a.busyText === 'string' && a.busyText ? { busyText: a.busyText } : {}),
      run: {
        type: 'new-session',
        task: run.task,
        ...(typeof run.workspace === 'string' && run.workspace ? { workspace: run.workspace } : {}),
        ...(typeof run.backend === 'string' && run.backend ? { backend: run.backend } : {}),
        ...(typeof run.model === 'string' && run.model ? { model: run.model } : {}),
        ...(typeof run.name === 'string' && run.name ? { name: run.name } : {}),
        ...(typeof run.worktree === 'string' && run.worktree ? { worktree: run.worktree } : {}),
        ...(typeof run.startedFor === 'string' && run.startedFor
          ? { startedFor: run.startedFor }
          : {})
      }
    })
  }
  return out
}

function cleanHistory(raw: unknown): InboxHistory[] {
  if (!Array.isArray(raw)) return []
  const out: InboxHistory[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const h = item as Record<string, unknown>
    if (typeof h.at !== 'number') continue
    out.push({
      at: h.at,
      from: h.from === 'closed' ? 'closed' : 'needs-you',
      to: h.to === 'closed' ? 'closed' : 'needs-you',
      status: asString(h.status),
      by: asString(h.by, 'inbox'),
      why: typeof h.why === 'string' ? h.why : null
    })
  }
  return out.slice(0, 20)
}

function hasSessionAction(rawActions: unknown): boolean {
  if (!Array.isArray(rawActions)) return false
  return rawActions.some((a) => {
    const run = (a as { run?: { type?: unknown } } | null)?.run
    return run?.type === 'session'
  })
}

function autoSessionOf(links: InboxLink[]): string | undefined {
  const auto = links.find((l) => l.auto && l.to.type === 'session')
  return auto && auto.to.type === 'session' ? auto.to.session : undefined
}

function deriveClosedOutcome(
  closedBy: string | null,
  rawActions: unknown,
  links: InboxLink[]
): InboxOutcomeKind {
  if (closedBy === 'you') return 'dismissed'
  if (closedBy === 'inbox') return 'withdrawn'
  if (autoSessionOf(links)) return 'handed-off'
  if (
    closedBy &&
    Array.isArray(rawActions) &&
    rawActions.some((a) => (a as { id?: unknown } | null)?.id === closedBy)
  )
    return 'handed-off'
  return 'withdrawn'
}

function cleanSuggestion(
  raw: unknown,
  actions: InboxAction[]
): { text: string; action?: string } | null {
  if (!raw || typeof raw !== 'object') return null
  const s = raw as Record<string, unknown>
  if (typeof s.text !== 'string' || !s.text) return null
  const action =
    typeof s.action === 'string' && actions.some((a) => a.id === s.action) ? s.action : undefined
  return { text: s.text, ...(action ? { action } : {}) }
}

function cleanNote(raw: unknown): InboxCard['note'] {
  if (!raw || typeof raw !== 'object') return null
  const n = raw as Record<string, unknown>
  if (typeof n.text !== 'string' || !n.text) return null
  if (n.kind === 'result' && n.outcome === 'failed') return { text: n.text }
  if (!('kind' in n)) return { text: n.text }
  return null
}

function withUniqueKey(key: string, id: string, used: Set<string>, source: string): string {
  const slot = (k: string): string => `${source}\0${k}`
  if (!used.has(slot(key))) {
    used.add(slot(key))
    return key
  }
  const suffix = `~${id}`
  const base = key.slice(0, Math.max(1, INBOX_LIMIT.key - suffix.length))
  let candidate = `${base}${suffix}`
  let n = 2
  while (used.has(slot(candidate))) {
    const extra = `~${id}-${n++}`
    candidate = `${key.slice(0, Math.max(1, INBOX_LIMIT.key - extra.length))}${extra}`
  }
  used.add(slot(candidate))
  return candidate
}

export function migrateV1ToV2(rawCards: unknown[], now: number): SavedInbox {
  const kept: InboxCard[] = []
  const settledMap = new Map<string, SettledRecord>()
  const valid = rawCards.filter((item): item is Record<string, unknown> => {
    if (!item || typeof item !== 'object') return false
    const c = item as Record<string, unknown>
    return typeof c.id === 'string' && typeof c.source === 'string' && typeof c.key === 'string'
  })

  for (const c of valid) {
    const id = c.id as string
    const source = c.source as string
    const key = c.key as string
    const state = c.state
    const postedBy = typeof c.postedBy === 'string' && c.postedBy ? c.postedBy : null
    if (state !== 'closed' && source === 'koloft' && !postedBy && LEGACY_AUTO_SESSION_KEY.test(key))
      continue
    if (state === 'in-progress') continue

    const createdAt = typeof c.createdAt === 'number' ? c.createdAt : now
    const stateSince = typeof c.stateSince === 'number' ? c.stateSince : createdAt
    const happenedAt = typeof c.happenedAt === 'number' ? c.happenedAt : null
    const blocks = Array.isArray(c.blocks) ? (c.blocks as InboxBlock[]) : []
    const links = cleanLinks(c.links)
    const base = {
      id,
      source,
      sourceName: asString(c.sourceName, source),
      key,
      title: asString(c.title, key),
      status: asString(c.status),
      level: asLevel(c.level),
      where: cleanWhere(c.where),
      happenedAt,
      blocks,
      links,
      createdAt,
      history: cleanHistory(c.history)
    }

    if (state === 'needs-you' && hasSessionAction(c.actions)) {
      kept.push({
        ...base,
        status: 'Closed on update',
        suggestion: cleanSuggestion(c.suggestion, []),
        actions: [],
        state: 'closed',
        stateSince: now,
        closedAt: now,
        closedBy: 'inbox',
        outcome: 'migrated',
        history: [
          {
            at: now,
            from: 'needs-you' as const,
            to: 'closed' as const,
            status: 'Closed on update',
            by: 'inbox',
            why: 'migrated on update'
          },
          ...base.history
        ].slice(0, 20),
        press: null,
        note: null,
        lastPress: null
      })
      continue
    }

    if (state === 'needs-you') {
      const actions = cleanNewSessionActions(c.actions)
      kept.push({
        ...base,
        suggestion: cleanSuggestion(c.suggestion, actions),
        actions,
        state: 'needs-you',
        stateSince,
        closedAt: null,
        closedBy: null,
        outcome: null,
        press: null,
        note: cleanNote(c.note),
        lastPress: null
      })
      continue
    }

    if (state === 'closed') {
      const closedAt = typeof c.closedAt === 'number' ? c.closedAt : stateSince
      if (now - closedAt > DONE_KEPT_MS) continue
      const closedBy = typeof c.closedBy === 'string' ? c.closedBy : null
      const actions = cleanNewSessionActions(c.actions)
      const outcome = INBOX_OUTCOME_KINDS.includes(c.outcome as InboxOutcomeKind)
        ? (c.outcome as InboxOutcomeKind)
        : deriveClosedOutcome(closedBy, c.actions, links)
      kept.push({
        ...base,
        suggestion: cleanSuggestion(c.suggestion, actions),
        actions,
        state: 'closed',
        stateSince,
        closedAt,
        closedBy,
        outcome,
        press: null,
        note: null,
        lastPress: null
      })
    }
  }

  const orderedByNewest = [...kept].sort((a, b) => b.createdAt - a.createdAt)
  const usedKeys = new Set<string>()
  for (const card of orderedByNewest)
    card.key = withUniqueKey(card.key, card.id, usedKeys, card.source)

  for (const card of kept) {
    if (card.state !== 'closed' || !card.outcome) continue
    const closedAt = card.closedAt ?? now
    const session = autoSessionOf(card.links)
    settledMap.set(`${card.source}\0${card.key}`, {
      source: card.source,
      key: card.key,
      outcome: card.outcome,
      closedAt,
      lastSeenAt: closedAt,
      ...(session ? { session } : {})
    })
  }

  return {
    version: INBOX_FILE_VERSION,
    cards: kept,
    settled: [...settledMap.values()]
  }
}

export function loadInbox(now = Date.now()): LoadedInbox | null {
  try {
    const raw = JSON.parse(fs.readFileSync(inboxFile(), 'utf8')) as {
      version?: unknown
      cards?: unknown
      settled?: unknown
    }
    if (!Array.isArray(raw.cards)) return null
    if (raw.version === INBOX_FILE_VERSION) {
      const cards = raw.cards.filter(
        (c): c is InboxCard =>
          typeof c?.id === 'string' && typeof c.source === 'string' && typeof c.key === 'string'
      )
      const settled = Array.isArray(raw.settled)
        ? raw.settled.filter(
            (r): r is SettledRecord =>
              typeof r?.source === 'string' &&
              typeof r.key === 'string' &&
              typeof r.outcome === 'string' &&
              typeof r.closedAt === 'number' &&
              typeof r.lastSeenAt === 'number'
          )
        : []
      return { data: { version: INBOX_FILE_VERSION, cards, settled }, migrated: false }
    }
    return { data: migrateV1ToV2(raw.cards, now), migrated: true }
  } catch {
    return null
  }
}

const inboxOnDisk = new BackgroundFile(inboxFile)

export function saveInbox(saved: SavedInbox): void {
  inboxOnDisk.write(JSON.stringify(saved))
}

export function flushInbox(): void {
  inboxOnDisk.flushSync()
}
