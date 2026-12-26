import { createHash } from 'crypto'
import type { SessionInfo, WorkspaceRows } from '@shared/types'
import {
  INBOX_LIMIT,
  InboxError,
  isState,
  type InboxAction,
  type InboxCardInput,
  type InboxLink
} from '@shared/inbox'
import { parseRemoteKey } from '@shared/remoteKey'
import { scopeName } from '@shared/scope'
import {
  answered,
  EXIT_USAGE,
  refused,
  splitAtDashes,
  type AgentCaller,
  type AgentReply,
  type AgentVerb
} from '@core/command'
import type { InboxSourceHandle } from '@plugins/inbox/api'
import { placedRows } from './placedRows'

export const KOLOFT_INBOX_SOURCE = { id: 'koloft', name: 'Koloft' } as const

const WORKSPACE_PREFIX_LEN = 8
const MAX_USER_KEY_LEN = INBOX_LIMIT.key - WORKSPACE_PREFIX_LEN - 1
const INVALID_KEY_RE = /[\s\x00-\x1f\x7f]/

export const INBOX_USAGE =
  'koloft inbox: post <key> -- \'<card JSON>\' (alias: add) | close <key> [-- "<status>"] | delete <key> | list [needs-you|closed]'

export interface InboxVerbDeps {
  handle(): InboxSourceHandle | null
  workspaceOf(tabId: string): string | undefined
  sidebar(): WorkspaceRows[]
  allSessions(): SessionInfo[]
}

export function workspaceKeyPrefix(workspacePath: string): string {
  return createHash('sha256').update(workspacePath).digest('hex').slice(0, WORKSPACE_PREFIX_LEN)
}

export function encodeWorkspaceKey(workspacePath: string, userKey: string): string {
  return `${workspaceKeyPrefix(workspacePath)}:${userKey}`
}

function workspacePathOf(caller: AgentCaller, d: InboxVerbDeps): string {
  const placed = placedRows(d.sidebar(), d.allSessions()).find(
    (r) => r.row.id === caller.session.sessionId || r.live?.tabId === caller.tabId
  )
  return placed?.workspace ?? d.workspaceOf(caller.tabId) ?? caller.session.treeRoot ?? caller.cwd
}

function parseJson(text: string, what: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(text)
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>
  } catch {}
  throw new InboxError(`koloft inbox ${what}: after -- give one JSON object`)
}

function checkUserKey(key: string): string | null {
  if (!key || key.length > MAX_USER_KEY_LEN)
    return `koloft inbox: key must be 1–${MAX_USER_KEY_LEN} characters`
  if (INVALID_KEY_RE.test(key))
    return 'koloft inbox: key cannot contain spaces or control characters'
  return null
}

function legacyPayloadProblem(raw: Record<string, unknown>): string | null {
  if (raw.state === 'in-progress')
    return 'koloft inbox: in-progress was removed. Cards stay in needs-you until acted on or closed.'
  if (Array.isArray(raw.actions)) {
    for (const item of raw.actions) {
      if (!item || typeof item !== 'object') continue
      const a = item as Record<string, unknown>
      const run = a.run as Record<string, unknown> | undefined
      if (
        run?.type === 'session' ||
        'then' in a ||
        'lets' in a ||
        'confirm' in a ||
        a.style === 'danger'
      ) {
        return 'koloft inbox: buttons only support {"type":"new-session","task":"…"} (no session, then, lets, confirm, or danger style); pressing a button starts a new session and moves the card to Done.'
      }
    }
  }
  return null
}

function withDefaultWorkspace(
  rawActions: unknown,
  workspacePath: string
): InboxAction[] | undefined {
  if (!Array.isArray(rawActions)) return undefined
  return rawActions.map((item) => {
    if (!item || typeof item !== 'object') return item as InboxAction
    const a = item as Record<string, unknown>
    const run = a.run as Record<string, unknown> | undefined
    if (run && typeof run === 'object' && run.type === 'new-session' && !run.workspace)
      return { ...a, run: { ...run, workspace: workspacePath } } as unknown as InboxAction
    return a as unknown as InboxAction
  })
}

function linksNamingNoMachine(rawLinks: unknown): InboxLink[] | undefined {
  if (!Array.isArray(rawLinks)) return undefined
  return rawLinks.map((l) =>
    l?.to && typeof l.to === 'object' ? { ...l, to: { ...l.to, machine: undefined } } : l
  )
}

function warned(text: string, warnings: string[]): AgentReply {
  return answered(warnings.length ? `${text}\nNote: ${warnings.join('; ')}.` : text)
}

export function inboxVerb(d: InboxVerbDeps): AgentVerb {
  return (args, caller) => {
    const handle = d.handle()
    if (!handle) return refused('koloft inbox: the Inbox is still starting. Try again in a moment.')
    const [sub, key, ...rest] = args
    const { after } = splitAtDashes(rest)

    if (sub === 'move')
      return refused(
        'koloft inbox: move and in-progress were removed. Use "koloft inbox close <key> [-- \\"<status>\\"]" to close a card, or "koloft inbox post <key> -- \'<card JSON>\'" to update it.',
        EXIT_USAGE
      )
    if (sub === 'update')
      return refused(
        'koloft inbox: update was removed. Use "koloft inbox post <key> -- \'<full card JSON>\'" to replace a card in place.',
        EXIT_USAGE
      )

    const wsPath = workspacePathOf(caller, d)
    const prefix = workspaceKeyPrefix(wsPath)

    try {
      if ((sub === 'post' || sub === 'add') && key) {
        const keyErr = checkUserKey(key)
        if (keyErr) return refused(keyErr, EXIT_USAGE)
        const raw = parseJson(after, sub)
        const legacyErr = legacyPayloadProblem(raw)
        if (legacyErr) return refused(legacyErr, EXIT_USAGE)
        const machine = parseRemoteKey(wsPath)?.host
        const customWhere =
          raw.where && typeof raw.where === 'object' && !Array.isArray(raw.where)
            ? (raw.where as Record<string, string>)
            : {}
        const where: Record<string, string> = {
          workspace: scopeName(wsPath),
          ...(machine ? { machine } : {}),
          ...customWhere
        }
        const actions = withDefaultWorkspace(raw.actions, wsPath)
        const links = linksNamingNoMachine(raw.links)
        const input: InboxCardInput = {
          ...(raw as unknown as InboxCardInput),
          key: encodeWorkspaceKey(wsPath, key),
          where,
          ...(actions ? { actions } : {}),
          ...(links ? { links } : {})
        }
        const out = handle.post(input)
        if (out.status === 'settled')
          return answered(
            `Card ${key} was already handled (${out.outcome}) — use a new key for a new update.`
          )
        return warned(
          out.status === 'created' ? `Added card ${key}.` : `Updated card ${key}.`,
          out.warnings
        )
      }

      if (sub === 'close' && key) {
        const keyErr = checkUserKey(key)
        if (keyErr) return refused(keyErr, EXIT_USAGE)
        const ok = handle.withdraw(encodeWorkspaceKey(wsPath, key), after || undefined)
        return ok
          ? answered(`Closed card ${key}.`)
          : refused(`koloft inbox: no open card with key ${key}.`)
      }

      if (sub === 'delete' && key) {
        const keyErr = checkUserKey(key)
        if (keyErr) return refused(keyErr, EXIT_USAGE)
        const ok = handle.remove(encodeWorkspaceKey(wsPath, key))
        return ok
          ? answered(`Deleted card ${key}.`)
          : refused(`koloft inbox: no card with key ${key}.`)
      }

      if (sub === 'list') {
        if (key === 'in-progress')
          return refused(
            'koloft inbox list: in-progress was removed. Use needs-you or closed.',
            EXIT_USAGE
          )
        const stateFilter = key && isState(key) ? key : undefined
        if (key && !stateFilter) return refused(INBOX_USAGE, EXIT_USAGE)
        const tag = `${prefix}:`
        const mine = handle
          .list(stateFilter ? { state: stateFilter } : undefined)
          .filter((c) => c.key.startsWith(tag))
        return answered(
          mine.length
            ? mine
                .map(
                  (c) =>
                    `${c.key.slice(tag.length)} · ${c.state}${c.outcome ? ` · ${c.outcome}` : ''}${c.status ? ` · ${c.status}` : ''} · ${c.title}`
                )
                .join('\n')
            : 'There are no cards for this workspace in the Inbox.'
        )
      }
    } catch (e) {
      if (e instanceof InboxError) return refused(`koloft inbox: ${e.message}`)
      throw e
    }
    return refused(INBOX_USAGE, EXIT_USAGE)
  }
}
