import fs from 'fs'
import type { BackendId } from '@shared/types'
import { backendIdOf } from '@shared/sessionBackend'
import { BackgroundFile } from './backgroundFile'

export interface OpenTab {
  sessionId: string
  kind: BackendId
  title: string
  cwd: string
  treeRoot?: string
  asleep?: true
  tabIds?: string[]
  startedUnder?: string
}

export interface OpenTabs {
  tabs: OpenTab[]
  active?: string
}

const NOTHING_OPEN: OpenTabs = { tabs: [] }

function isOpenTab(v: unknown): v is OpenTab {
  const t = v as OpenTab
  return (
    !!t &&
    typeof t.sessionId === 'string' &&
    !!t.sessionId &&
    backendIdOf(t.kind) !== undefined &&
    typeof t.title === 'string' &&
    typeof t.cwd === 'string' &&
    (t.treeRoot === undefined || typeof t.treeRoot === 'string') &&
    (t.tabIds === undefined ||
      (Array.isArray(t.tabIds) &&
        t.tabIds.every((id) => typeof id === 'string' && /^\S+$/.test(id)))) &&
    (t.startedUnder === undefined ||
      (typeof t.startedUnder === 'string' && /^\S+$/.test(t.startedUnder)))
  )
}

export function readOpenTabs(file: string): OpenTabs {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as OpenTabs
    const tabs = Array.isArray(raw?.tabs) ? raw.tabs.filter(isOpenTab) : []
    return typeof raw.active === 'string' ? { tabs, active: raw.active } : { tabs }
  } catch {
    return NOTHING_OPEN
  }
}

export function openTabsNow(
  awake: [tabId: string, tab: OpenTab][],
  asleep: Iterable<[tabId: string, tab: OpenTab]>,
  activeSessionId: string | undefined
): OpenTabs {
  const sleeping = new Map(asleep)
  const tabs = new Map<string, OpenTab>()
  for (const t of [
    ...awake
      .filter(([tabId, t]) => sleeping.get(tabId)?.sessionId !== t.sessionId)
      .map(([, t]) => t),
    ...[...sleeping.values()].map((s) => ({ ...s, asleep: true as const }))
  ])
    if (!tabs.has(t.sessionId)) tabs.set(t.sessionId, t)
  return activeSessionId && tabs.has(activeSessionId)
    ? { tabs: [...tabs.values()], active: activeSessionId }
    : { tabs: [...tabs.values()] }
}

export interface RestorePlan {
  awake: OpenTab[]
  keepRunningOnly: string[]
  asleep: OpenTab[]
}

export function restorePlan(saved: OpenTabs, keepRunning: readonly string[]): RestorePlan {
  const resident = new Set(keepRunning)
  const awake = saved.tabs
    .filter((t) => !t.asleep || resident.has(t.sessionId))
    .map(({ asleep: _, ...t }) => t)
    .sort((a, b) => Number(b.sessionId === saved.active) - Number(a.sessionId === saved.active))
  const saw = new Set(saved.tabs.map((t) => t.sessionId))
  return {
    awake,
    keepRunningOnly: keepRunning.filter((id) => !saw.has(id)),
    asleep: saved.tabs.filter((t) => t.asleep && !resident.has(t.sessionId))
  }
}

export class OpenTabsFile {
  private written: string
  private readonly disk: BackgroundFile

  constructor(file: string, onDisk: OpenTabs) {
    this.disk = new BackgroundFile(() => file)
    this.written = JSON.stringify(onDisk)
  }

  write(state: OpenTabs): void {
    const text = JSON.stringify(state)
    if (text === this.written) return
    this.written = text
    this.disk.write(text)
  }

  flushSync(): void {
    this.disk.flushSync()
  }
}
