import { isDeepStrictEqual } from 'util'
import type { CheckedOut, SessionsOnThings, ThingRef } from '@core/sessionsOnThings'
import { coalesce } from '@core/coalesce'
import { mapAtMost } from '@core/mapAtMost'
import { identityOf } from '@shared/sessionBackend'
import type { BackendId } from '@shared/types'
import { KeptBySession } from './keptBySession'
import type { OpenTab } from './openTabs'

export type TabOfASession = Pick<OpenTab, 'sessionId' | 'kind' | 'cwd' | 'asleep'> & {
  tabId: string
}

export interface OpenSessionsOnThingsDeps {
  file: string
  ready(): boolean
  tabs(): TabOfASession[]
  tabStillOpen(tabId: string): boolean
  branchOf(dir: string): Promise<CheckedOut | null | undefined>
  now(): number
}

interface OnThings {
  startedFor?: string
  branch?: CheckedOut
}

const BRANCH_ASKED_AGAIN_AFTER_MS = 60_000
const FOLDERS_ASKED_AT_ONCE = 4

const text = (raw: unknown): string | undefined =>
  typeof raw === 'string' && raw ? raw : undefined

function savedOnThings(raw: unknown): OnThings | undefined {
  const saved = raw as OnThings | null
  const startedFor = text(saved?.startedFor)
  const repo = text(saved?.branch?.repo)
  const name = text(saved?.branch?.name)
  return startedFor || (repo && name)
    ? { ...(startedFor && { startedFor }), ...(repo && name && { branch: { repo, name } }) }
    : undefined
}

class SessionThings extends KeptBySession<OnThings> {
  constructor(file: string) {
    super(file, savedOnThings)
  }

  set(sessions: { backendId: BackendId; sessionId: string; value: OnThings | undefined }[]): void {
    this.keep(sessions.map((s) => ({ ...s, value: savedOnThings(s.value) })))
  }
}

const sameThing = (id: string): string => id.toLowerCase()
const sameBranch = ({ repo, name }: CheckedOut): string => `${repo.toLowerCase()}\n${name}`

export class OpenSessionsOnThings implements SessionsOnThings {
  private readonly kept: SessionThings
  private readonly startingFor = new Map<string, string>()
  private readonly folders = new Map<string, { askedAt: number; branch: CheckedOut | null }>()
  private readonly listeners = new Set<() => void>()
  private asleepBySession: Map<string, boolean> | undefined

  constructor(private readonly d: OpenSessionsOnThingsDeps) {
    this.kept = new SessionThings(d.file)
  }

  ready(): boolean {
    return this.d.ready()
  }

  onChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async on(things: ThingRef[]): Promise<Set<string>> {
    const dueBefore = this.d.now() - BRANCH_ASKED_AGAIN_AFTER_MS
    const folders = new Set(this.d.tabs().map((t) => t.cwd))
    await this.ask([...folders].filter((dir) => (this.folders.get(dir)?.askedAt ?? 0) <= dueBefore))
    const startedFor = new Set(
      [...this.startingFor].flatMap(([tabId, id]) =>
        this.d.tabStillOpen(tabId) ? [sameThing(id)] : []
      )
    )
    const branches = new Set<string>()
    for (const t of this.d.tabs()) {
      const id = this.kept.of(t.kind, t.sessionId)?.startedFor
      const branch = this.branchOf(t)
      if (id) startedFor.add(sameThing(id))
      if (branch) branches.add(sameBranch(branch))
    }
    return new Set(
      things
        .filter(
          ({ id, branch }) =>
            startedFor.has(sameThing(id)) || (branch && branches.has(sameBranch(branch)))
        )
        .map(({ id }) => id)
    )
  }

  started(tabId: string, thing: string): void {
    this.startingFor.set(tabId, thing)
    this.tabsChanged()
  }

  tabsChanged(tabs = this.d.tabs()): void {
    this.keepWhatTheyWereStartedFor(tabs)
    if (!this.d.ready()) return
    const before = this.asleepBySession
    const now = new Map(tabs.map((t) => [t.sessionId, !!t.asleep]))
    for (const tabId of this.startingFor.keys()) now.set(tabId, false)
    this.asleepBySession = now
    const startedOrWoke = tabs.filter((t) => !t.asleep && before?.get(t.sessionId) !== false)
    void this.ask([...new Set(startedOrWoke.map((t) => t.cwd))])
    const sameSessions = before?.size === now.size && [...now.keys()].every((id) => before.has(id))
    if (!sameSessions) this.changed()
  }

  turnEnded(tabId: string): void {
    const tab = this.d.tabs().find((t) => t.tabId === tabId)
    if (tab) void this.ask([tab.cwd])
  }

  replaced(sessionId: string, by: string): void {
    const { backendId } = identityOf(sessionId) ?? {}
    const value = backendId && this.kept.of(backendId, sessionId)
    if (!value) return
    this.kept.set([
      { backendId, sessionId, value: undefined },
      { backendId, sessionId: by, value }
    ])
  }

  forget(sessionId: string): void {
    const { backendId } = identityOf(sessionId) ?? {}
    if (backendId) this.kept.set([{ backendId, sessionId, value: undefined }])
  }

  flushSync(): void {
    this.kept.flushSync()
  }

  private keepWhatTheyWereStartedFor(tabs: TabOfASession[]): void {
    for (const [tabId, startedFor] of this.startingFor) {
      const tab = tabs.find((t) => t.tabId === tabId)
      if (tab) this.keepAlso(tab, { startedFor })
      if (tab || !this.d.tabStillOpen(tabId)) this.startingFor.delete(tabId)
    }
  }

  private keepAlso({ kind: backendId, sessionId }: TabOfASession, more: OnThings): void {
    this.kept.set([
      { backendId, sessionId, value: { ...this.kept.of(backendId, sessionId), ...more } }
    ])
  }

  private branchOf(t: TabOfASession): CheckedOut | undefined {
    const asked = this.folders.get(t.cwd)
    return asked ? (asked.branch ?? undefined) : this.kept.of(t.kind, t.sessionId)?.branch
  }

  private async ask(folders: string[]): Promise<void> {
    await mapAtMost(folders, FOLDERS_ASKED_AT_ONCE, (dir) =>
      coalesce(`branch of ${dir}`, () => this.askFolder(dir))
    )
  }

  private async askFolder(dir: string): Promise<void> {
    const branch = await this.d.branchOf(dir)
    if (branch === undefined) return
    const here = this.d.tabs().filter((t) => t.cwd === dir)
    const moved = here.some((t) => !isDeepStrictEqual(this.branchOf(t) ?? null, branch))
    this.folders.set(dir, { askedAt: this.d.now(), branch })
    for (const t of here) this.keepAlso(t, { branch: branch ?? undefined })
    if (moved) this.changed()
  }

  private changed(): void {
    if (this.d.ready()) for (const listener of this.listeners) listener()
  }
}
