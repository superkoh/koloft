import { isDeepStrictEqual } from 'util'
import type { CheckedOut, SessionsOnThings, ThingRef } from '@core/sessionsOnThings'
import { coalesce } from '@core/coalesce'
import { mapAtMost } from '@core/mapAtMost'
import { nonEmptyString } from '@core/unknownValue'
import { keyedOn, parseRemoteKey } from '@shared/remoteKey'
import { identityOf } from '@shared/sessionBackend'
import type { BackendId, WorktreeInfo } from '@shared/types'
import { KeptBySession } from './keptBySession'

export interface TabOfASession {
  tabId: string
  sessionId: string
  kind: BackendId
  folder?: string
  asleep?: boolean
}

export interface OpenSessionsOnThingsDeps {
  file: string
  ready(): boolean
  tabs(): TabOfASession[]
  branchOf(folder: string): Promise<CheckedOut | null | undefined>
  now(): number
}

interface OnThings {
  startedFor?: string
  branch?: CheckedOut
}

const BRANCH_ASKED_AGAIN_AFTER_MS = 60_000
const FOLDERS_ASKED_AT_ONCE = 4

function savedOnThings(raw: unknown): OnThings | undefined {
  const saved = raw as OnThings | null | undefined
  const startedFor = nonEmptyString(saved?.startedFor)
  const repo = nonEmptyString(saved?.branch?.repo)
  const name = nonEmptyString(saved?.branch?.name)
  const branch = repo && name ? { repo, name } : undefined
  return startedFor || branch
    ? { ...(startedFor && { startedFor }), ...(branch && { branch }) }
    : undefined
}

class SessionThings extends KeptBySession<OnThings> {
  constructor(file: string) {
    super(file, savedOnThings)
  }

  set(backendId: BackendId, sessionId: string, value: OnThings | undefined): void {
    this.keep([{ backendId, sessionId, value: savedOnThings(value) }])
  }
}

const sameThing = (id: string): string => id.toLowerCase()
const sameBranch = ({ repo, name }: CheckedOut): string => `${repo.toLowerCase()}\n${name}`

export async function folderOnOneOf(
  branches: CheckedOut[],
  workspace: string,
  worktrees: Pick<WorktreeInfo, 'dir' | 'branch'>[],
  branchOf: OpenSessionsOnThingsDeps['branchOf']
): Promise<string | undefined> {
  const machine = parseRemoteKey(workspace)?.host
  const checkedOut = worktrees.flatMap(({ dir, branch }) =>
    branch ? (keyedOn(machine, dir) ?? []) : []
  )
  const isOnIt = await mapAtMost(checkedOut, FOLDERS_ASKED_AT_ONCE, async (folder) => {
    const on = await branchOf(folder)
    return !!on && branches.some((b) => sameBranch(b) === sameBranch(on))
  })
  return checkedOut.find((_, i) => isOnIt[i])
}

const idOf = (t: TabOfASession): string => t.sessionId || t.tabId

export class OpenSessionsOnThings implements SessionsOnThings {
  private readonly kept: SessionThings
  private readonly askedAt = new Map<string, number>()
  private readonly asking = new Map<string, Promise<void>>()
  private readonly listeners = new Set<() => void>()
  private seen: Map<string, TabOfASession> | undefined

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
    const due = this.d
      .tabs()
      .filter(
        ({ folder: f }) => f && !this.asking.has(f) && (this.askedAt.get(f) ?? 0) <= dueBefore
      )
    void this.ask(due)
    await Promise.all(this.asking.values())
    const startedFor = new Set<string>()
    const branches = new Set<string>()
    for (const t of this.d.tabs()) {
      const keptForItsTab = this.kept.of(t.kind, t.tabId)
      const on = { ...keptForItsTab, ...this.kept.of(t.kind, idOf(t)) }
      if (on.startedFor) startedFor.add(sameThing(on.startedFor))
      if (on.branch) branches.add(sameBranch(on.branch))
    }
    return new Set(
      things
        .filter(
          ({ id, branches: its = [] }) =>
            startedFor.has(sameThing(id)) || its.some((branch) => branches.has(sameBranch(branch)))
        )
        .map(({ id }) => id)
    )
  }

  started(tabId: string, kind: BackendId, thing: string): void {
    this.kept.set(kind, tabId, { startedFor: thing })
    this.tabsChanged()
    this.changed()
  }

  startedFor(sessionId: string): string | undefined {
    const backendId = identityOf(sessionId)?.backendId
    return backendId && this.kept.of(backendId, sessionId)?.startedFor
  }

  tabsChanged(): void {
    if (!this.d.ready()) return
    const tabs = this.d.tabs()
    for (const t of tabs) if (t.sessionId) this.takeWhatItsTabWasStartedFor(t)
    const before = this.seen
    this.seen = new Map(tabs.map((t) => [idOf(t), t]))
    const movedOut = tabs.filter((t) => {
      const left = before?.get(idOf(t))?.folder
      return left && t.folder && left !== t.folder
    })
    for (const t of movedOut)
      this.kept.set(t.kind, idOf(t), { ...this.kept.of(t.kind, idOf(t)), branch: undefined })
    const newOrWoke = tabs.filter((t) => {
      const was = before?.get(idOf(t))
      return !was?.folder || (was.asleep && !t.asleep)
    })
    void this.ask([...movedOut, ...newOrWoke])
    const sameSessions =
      before?.size === this.seen.size && [...this.seen.keys()].every((id) => before.has(id))
    if (!sameSessions || movedOut.length) this.changed()
  }

  turnEnded(tabId: string): void {
    void this.ask(this.d.tabs().filter((t) => t.tabId === tabId))
  }

  machineIsBack(host: string): void {
    void this.ask(this.d.tabs().filter((t) => t.folder && parseRemoteKey(t.folder)?.host === host))
  }

  carriedOn(sessionId: string, by: string): void {
    const backendId = identityOf(sessionId)?.backendId
    const on = backendId && this.kept.of(backendId, sessionId)
    if (!on) return
    this.kept.set(backendId, by, on)
    this.changed()
  }

  forget(sessionId: string): void {
    const backendId = identityOf(sessionId)?.backendId
    if (backendId) this.kept.set(backendId, sessionId, undefined)
  }

  flushSync(): void {
    this.kept.flushSync()
  }

  private takeWhatItsTabWasStartedFor({ kind, tabId, sessionId }: TabOfASession): void {
    const startedFor = this.kept.of(kind, tabId)?.startedFor
    if (startedFor) this.kept.set(kind, sessionId, { ...this.kept.of(kind, sessionId), startedFor })
    this.kept.set(kind, tabId, undefined)
  }

  private async ask(tabs: TabOfASession[]): Promise<void> {
    const toAsk = [...new Set(tabs.flatMap((t) => t.folder ?? []))]
    const asking = mapAtMost(toAsk, FOLDERS_ASKED_AT_ONCE, (folder) =>
      coalesce(`branch of ${folder}`, () => this.askFolder(folder))
    ).then((moved) => {
      for (const f of toAsk) if (this.asking.get(f) === asking) this.asking.delete(f)
      if (moved.includes(true)) this.changed()
    })
    for (const f of toAsk) this.asking.set(f, asking)
    await asking
  }

  private async askFolder(folder: string): Promise<boolean> {
    const branch = await this.d.branchOf(folder)
    this.askedAt.set(folder, this.d.now())
    if (branch === undefined) return false
    let moved = false
    for (const t of this.d.tabs()) {
      const on = this.kept.of(t.kind, idOf(t))
      if (t.folder !== folder || isDeepStrictEqual(on?.branch ?? null, branch)) continue
      this.kept.set(t.kind, idOf(t), { ...on, branch: branch ?? undefined })
      moved = true
    }
    return moved
  }

  private changed(): void {
    if (this.d.ready()) for (const listener of this.listeners) listener()
  }
}
