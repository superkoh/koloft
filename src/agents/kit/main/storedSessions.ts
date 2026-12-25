import { A_QUIT_ENDS_EVERYTHING, type WhatAQuitEndsToo } from '@core/agent/sessionBackends'
import fs from 'fs'
import path from 'path'
import { modelOnTheAccount } from './homeAccountPicker'
import type {
  AccountMeta,
  BackendAvailability,
  BackendId,
  BackendSessionInfo,
  BackendSessionRow,
  CreateTabOptions,
  DiscoveredFolder,
  LaunchPermission,
  ProjectInfo,
  SessionResumeRequest
} from '@shared/types'
import { isPlaceholderSessionTitle, PLACEHOLDER_TITLES, unseenTurnOf } from '@shared/types'
import {
  BACKEND_LABEL,
  identityOf,
  runsItsProgramOnThisMac,
  sourceOf
} from '@shared/sessionBackend'
import { hostOf, isAbsoluteOnHost, isRemoteKey } from '@shared/remoteKey'
import type { SessionEvent } from '@shared/sessionEvent'
import type { Turn, TurnInOrder } from '@shared/turns'
import type { SearchCandidate } from '@core/agent/search'
import type { TranscriptPlaces } from '@core/transcriptPlaces'
import type { SessionPlace, UsagePlaces } from '@core/agent/usage'
import { placedByOwnRowThenFolder } from './storedUsage'
import type { WorktreeResource } from '@core/agent/worktreeRecords'
import type { MirrorFolder } from '@core/agent/mirrorFolders'
import { SessionStore, hostOfPath, type KeyOf } from './sessionStore'
import { SessionWorktrees, type WorktreesOfEveryAgent } from './sessionWorktrees'
import type { TreeIo } from '../../../main/sessionWorktrees'
import type { PtyManager } from '../../../main/ptyManager'
import {
  MACHINE_ASKS_AT_MOST_EVERY_MS,
  RealFiles,
  realFilesHere,
  realFilesThere,
  type RealFilesOnMachine
} from '../../../main/realFiles'
import {
  dirExistsSync as dirExists,
  occupantName,
  rebuildsTheWorktree,
  MachineOutOfReach,
  rebuildRefused,
  ResumeRefused,
  THE_SESSION_FOLDER_IS_MISSING
} from '../../../main/resumePlan'
import type { CliRuntime } from '../../../main/cliRuntime'
import { runtimeToStartOn, type AgentCli } from './ownCopy'
import { ownerPartsOver, ownerTextOver, type LaunchIdentity } from '../../../main/launchPrompt'
import { forgetAgentsInLoginShell } from '../../../main/loginShell'
import type { LaunchedSession } from '../../../main/accountPicker'
import { isNewer } from '../../../main/releaseNotes'
import { pathWithDirFirst, pathWithDirLast } from '../../../main/toolInstall'
import {
  turnOf,
  type SessionRuntime,
  type StatusEdge,
  type TurnOverEdge
} from '@core/agent/sessionRuntime'
import { rereadWhenRowsInMemoryChange } from './rowsInMemoryChanged'
import { couldNotStopThere, isStandInTitle } from './stopFailedThere'
import { LongOpenCommands } from './longOpenCommands'

const AVAILABILITY_FAILURE_MS = 60_000
export const EMIT_THROTTLE_MS = 500
// CODEX§2 AGY§8
const NEW_SESSION_LIST_LAG_MS = 30_000

const binaryGone = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'

async function programFileAt(binary: string): Promise<string | undefined> {
  try {
    const file = await fs.promises.realpath(binary)
    const { ino, mtimeMs } = await fs.promises.stat(file)
    return `${file} ${ino} ${mtimeMs}`
  } catch {
    return undefined
  }
}

export const hostOfKey = (key: string): string | undefined => {
  const sourceId = identityOf(key)?.sourceId
  return sourceId === 'local' ? undefined : sourceId
}

// ADR-0025
const seenMissing = (cwd: string): boolean => !isRemoteKey(cwd) && !dirExists(cwd)

// ADR-0025
const samePlace = (a: string, b: string): boolean =>
  isRemoteKey(a) || isRemoteKey(b) ? a === b : path.resolve(a) === path.resolve(b)

export interface HistoryEntry {
  id: string
  cwd: string
  name?: string | null
  preview?: string
  createdAt?: number
  updatedAt?: number
}

export interface HistoryListing<H extends HistoryEntry> {
  entries: { key: string; entry: H; archived: boolean }[]
  listedHosts: string[]
}

export interface StoredRun {
  tabId: string
  cwd: string
  workspace: string
  info?: BackendSessionInfo
  resource?: WorktreeResource
  stopping?: Promise<void>
  explicitStop: boolean
  resumeKey?: string
  permission: LaunchPermission
  bypassing: boolean
  conductor?: boolean
  launchName?: string
  filesEvent?: FilesChanged
  realFiles?: RealFiles
  releaseTools(): void
}

type FilesChanged = Extract<SessionEvent, { type: 'files-changed' }>

export interface StoredSessionDeps {
  pty: PtyManager
  runtime: SessionRuntime
  projectInfo(p: string): ProjectInfo
  workspaceInstructions(workspace: string): Promise<string[]>
  changed(): void
  pinnedWorkspaces(): string[]
  rereadRows(): void
  replaced(oldKey: string, newKey: string): void
  leftWorktree(resource: WorktreeResource): Promise<void>
  events(tabId: string, event: SessionEvent): void
  error(message: string): void
  noAccountMessage(backend: BackendId): string
  koloftPrompt(backend: BackendId, quietTurnEnds?: boolean): string
  fallbackBin?: string
  gitBin?: string
  gitAccounts: { configEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv }
  remoteDirExists(dir: string): Promise<boolean>
  remoteTreeIo(cwd: string): TreeIo
  worktreesOfEveryAgent: WorktreesOfEveryAgent
  realFilesOn?: RealFilesOnMachine
  skipPermissions(): boolean
  hookRegDir?: string
}

export interface StartContext {
  opts: CreateTabOptions
  cwd: string
  workspace: string
  resource?: WorktreeResource
  freshWorktree: boolean
  workspaceParts?: string[]
}

const ownTextOf = (ctx: StartContext, assist?: LaunchIdentity): string | undefined =>
  ctx.opts.ownerText ?? assist?.ownerText

export const ownerTextFor = (
  ctx: StartContext,
  conductor: boolean,
  assist?: LaunchIdentity
): string | undefined => ownerTextOver(ownTextOf(ctx, assist), conductor, ctx.workspaceParts)

export const ownerTextApart = (
  ctx: StartContext,
  conductor: boolean,
  assist?: LaunchIdentity
): { own?: string; workspace: string[] } => {
  const own = ownTextOf(ctx, assist)
  if (own !== undefined) return { own: own || undefined, workspace: [] }
  return { workspace: ownerPartsOver(undefined, conductor, ctx.workspaceParts) }
}

type Place = ProjectInfo & { missing: boolean }

interface RowScope {
  byPath: Map<string, WorktreeResource>
  remotePlaces: Map<string, Place>
}

export type MachineNotListed = 'unreachable' | 'sign-in-first'

export abstract class StoredSessions<R extends StoredRun, H extends HistoryEntry, P = undefined> {
  abstract readonly id: BackendId
  protected runs = new Map<string, R>()
  protected history = new Map<string, H>()
  protected archivedIds = new Set<string>()
  protected listedAt = new Map<string | undefined, number>()
  private lastRunAt = new Map<string, number>()
  private places = new Map<string, Place>()
  private probed?: { at: number; reply: BackendAvailability }
  private probing?: Promise<BackendAvailability>
  private probingForATab = false
  private probedBefore = false
  private programProbed?: Promise<string | undefined>
  protected binary?: string
  protected binaryVersion?: string
  protected processEnv?: NodeJS.ProcessEnv
  private lastNotice?: string
  protected refreshing?: Promise<void>
  private historyError?: Error
  private launchingKeys = new Set<string>()
  private relaunchingKeys = new Set<string>()
  private pendingLaunches = new Set<Promise<{ id: string; cwd: string }>>()
  private starting = new Set<LaunchedSession>()
  private startingIn = new Set<{ folder?: string }>()
  private askWatchers = new Set<(tabId: string) => void>()
  protected shuttingDown = false
  private emitTimer?: ReturnType<typeof setTimeout>
  private lastEmitMs = 0
  private rereadWhenItsRowsChanged: () => void
  private longOpen: LongOpenCommands
  readonly store: SessionStore
  readonly worktrees: SessionWorktrees

  constructor(
    file: string,
    protected keyOf: KeyOf,
    protected deps: StoredSessionDeps
  ) {
    this.store = new SessionStore(file, keyOf)
    this.worktrees = new SessionWorktrees(this.store, deps.worktreesOfEveryAgent, deps.remoteTreeIo)
    this.rereadWhenItsRowsChanged = rereadWhenRowsInMemoryChange({
      pinned: () => deps.pinnedWorkspaces(),
      rows: (workspace) =>
        this.rows(workspace).map((r) => (r.pending ? { ...r, mtime: undefined } : r)),
      members: () => this.members(),
      reread: () => deps.rereadRows()
    })
    this.longOpen = new LongOpenCommands(deps.runtime, (tabId, items) => {
      const run = this.runs.get(tabId)
      if (!run?.info || run.explicitStop || run.stopping) return
      if (!deps.runtime.setBackground(tabId, items)) return
      run.info.background = items.length ? items : undefined
      this.changedSoon()
    })
    deps.runtime.on('status', ({ tabId, next }: StatusEdge) => {
      const run = this.runs.get(tabId)
      if (!run?.info || run.explicitStop || run.stopping) return
      run.info.status = next
      run.info.updatedAt = Date.now()
      this.changedSoon()
    })
    deps.runtime.on('turn-over', ({ tabId }: TurnOverEdge) => {
      if (this.runs.has(tabId)) this.changedSoon()
    })
  }

  protected abstract readonly cli: AgentCli

  protected abstract listHistory(): Promise<HistoryListing<H>>
  protected abstract startRun(ctx: StartContext, prepared: P): Promise<R>
  protected abstract untestedNotice(version: string): string

  protected prepare(_opts: CreateTabOptions): P {
    return undefined as P
  }

  protected onceItRuns(_run: R): void {}

  protected async endRun(_run: R): Promise<void> {}

  protected exitedOnItsOwn(_run: R): boolean {
    return true
  }

  protected runDetails(
    _run: R
  ): Pick<
    BackendSessionInfo,
    'details' | 'pickedAccount' | 'pickedAccountKind' | 'runsOnWithoutKoloft' | 'unseen'
  > {
    return {}
  }

  protected abstract scratchpadOf(run: R, entry: H): string | undefined

  protected launchAccount(_prepared: P): string | undefined {
    return undefined
  }

  protected degradedDetails(): BackendSessionInfo['details'] {
    return undefined
  }

  protected archivedNotice(_key: string): string {
    return `This ${this.label} session is archived.`
  }

  private runFromNowOn({
    binary,
    env,
    version,
    verified,
    isKoloftsCopy
  }: CliRuntime): BackendAvailability {
    this.binary = binary
    this.programProbed = programFileAt(binary)
    this.binaryVersion = version
    this.processEnv = this.withShippedTools(env)
    return { id: this.id, available: true, version, verified, isKoloftsCopy }
  }

  private probe(forATab: boolean): Promise<() => BackendAvailability> {
    const whenTooOld = forATab || !this.probedBefore
    this.probedBefore = true
    return runtimeToStartOn(this.cli, { whenTooOld, whenTakenBack: forATab }, this.deps.error).then(
      (runtime) => () => this.runFromNowOn(runtime),
      (error) => () => this.runNothingFromNowOn(error)
    )
  }

  private runNothingFromNowOn(error: unknown): BackendAvailability {
    this.binary = undefined
    this.binaryVersion = undefined
    this.processEnv = undefined
    return {
      id: this.id,
      available: false,
      reason: error instanceof Error ? error.message : `${this.label} CLI is unavailable.`
    }
  }

  // ADR-0033
  private withShippedTools(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const { fallbackBin, gitBin } = this.deps
    let pathVar = env.PATH
    if (fallbackBin) pathVar = pathWithDirLast(pathVar, fallbackBin)
    if (gitBin) pathVar = pathWithDirFirst(pathVar, gitBin)
    return this.deps.gitAccounts.configEnv({ ...env, PATH: pathVar })
  }

  get defaultEnv(): NodeJS.ProcessEnv | undefined {
    return this.processEnv
  }
  abstract permissionAResumeKeeps(key: string): LaunchPermission | undefined
  abstract transcriptExists(key: string): Promise<boolean>
  abstract readTurns(key: string, n: number): Promise<Turn[]>
  abstract readTurnsInOrder(key: string, n: number): Promise<TurnInOrder[]>
  abstract transcriptPlaces(key: string): TranscriptPlaces | undefined
  abstract showsPromptBeforeBind(tabId: string): boolean
  abstract noticeRemoteExits(host: string, sessionIds: string[]): void
  abstract mirrorPulled(host: string): void
  abstract foldersToMirrorFrom(host: string, landing: string): MirrorFolder[]
  abstract tmuxOfTab(tabId: string): string | undefined
  abstract tabOfTmuxSession(host: string, name: string): string | undefined
  abstract machineOfTab(tabId: string): string | undefined
  abstract machinesWithTabs(): string[]
  abstract sessionsRunningOnTheMachine(workspace: string): string[]
  abstract relistMachine(host: string): Promise<true | MachineNotListed>
  abstract endOnTheMachine(host: string, key: string): Promise<boolean>
  abstract goneFromTheMachine(host: string, key: string): boolean
  abstract deliver(tabId: string, text: string): Promise<boolean>

  protected get label(): string {
    return BACKEND_LABEL[this.id]
  }

  protected changed(): void {
    clearTimeout(this.emitTimer)
    this.emitTimer = undefined
    this.lastEmitMs = Date.now()
    this.deps.changed()
    this.rereadWhenItsRowsChanged()
  }

  protected changedSoon(): void {
    if (this.emitTimer) return
    const wait = Math.max(0, EMIT_THROTTLE_MS - (Date.now() - this.lastEmitMs))
    this.emitTimer = setTimeout(() => this.changed(), wait)
  }

  // ADR-0066
  async availabilityForATab(): Promise<BackendAvailability> {
    const { binary, probed } = this
    const programChanged = !!binary && (await programFileAt(binary)) !== (await this.programProbed)
    if (programChanged) this.forgetAvailability()
    const joinsALookThatWasNotForATab = !!this.probing && !this.probingForATab
    const isFine = ({ available, version }: BackendAvailability): boolean =>
      available && !(version && this.cli.takenBack(version))
    const force = !!probed && !isFine(probed.reply)
    const reply = await this.availability({ force, forATab: true })
    return isFine(reply) || !joinsALookThatWasNotForATab
      ? reply
      : this.availability({ force: true, forATab: true })
  }

  async availability(
    opts: { force?: boolean; forATab?: boolean } = {}
  ): Promise<BackendAvailability> {
    const probed = this.probed
    if (
      !opts.force &&
      probed &&
      (probed.reply.available || Date.now() - probed.at < AVAILABILITY_FAILURE_MS)
    )
      return probed.reply
    if (this.probing) return this.probing
    const look = this.probe(!!opts.forATab).then((takeUp) => {
      const wasForgottenMeanwhile = this.probing !== look
      if (wasForgottenMeanwhile) return this.availability(opts)
      this.probing = undefined
      const reply = takeUp()
      this.probed = { at: Date.now(), reply }
      return reply
    })
    this.probing = look
    this.probingForATab = !!opts.forATab
    return look
  }

  // ADR-0066
  private async updateBehind(forATab: boolean): Promise<void> {
    const due = (): boolean =>
      this.cli.runsAnotherThanWanted(this.binaryVersion) && this.cli.updateIsDue(forATab)
    if (!due()) return
    const look = (): Promise<CliRuntime | undefined> => this.cli.find().catch(() => undefined)
    let there = await look()
    if (!there || !due()) return
    if (this.cli.runsAnotherThanWanted(there.version)) {
      if (!(await this.cli.update(there))) return
      there = await look()
    }
    await this.probing
    if (there && !isNewer(this.cli.minVersion, there.version))
      this.probed = { at: Date.now(), reply: this.runFromNowOn(there) }
  }

  // ADR-0067
  async followTheTestedVersions(listChanged: boolean, isTurnedOn: boolean): Promise<void> {
    if (listChanged) this.forgetAvailability()
    const { version } = await this.availability()
    if (this.shuttingDown) return
    if (version) await this.cli.noteUsed(version)
    const isUsedInKoloft = this.runs.size > 0 || this.store.listMembers().length > 0
    if (isTurnedOn && isUsedInKoloft) await this.updateBehind(false)
    if (version) await this.cli.removeCopiesNobodyUses()
  }

  forgetAvailability(): void {
    if (this.probing) this.probedBefore = false
    this.probed = undefined
    this.probing = undefined
    forgetAgentsInLoginShell()
  }

  protected forgetProbe(): void {
    this.forgetAvailability()
    this.binary = undefined
    this.binaryVersion = undefined
    this.processEnv = undefined
  }

  protected noteBinaryGone(error: unknown): void {
    if (binaryGone(error)) this.forgetProbe()
  }

  private noticeAbout(version: string | undefined): string | undefined {
    if (!version) return undefined
    if (this.cli.takenBack(version))
      return `${this.cli.product} ${version} has a known problem with Koloft, and a good version could not be downloaded yet. It may misbehave.`
    return this.cli.isNewerThanTested(version) ? this.untestedNotice(version) : undefined
  }

  private warnOnce(notice: string | undefined): void {
    if (!notice || this.lastNotice === notice) return
    this.lastNotice = notice
    this.deps.error(notice)
  }

  leftSomeRunningWithNoTab(): boolean {
    return false
  }

  hasProcesses(_endsToo?: WhatAQuitEndsToo): boolean {
    return this.runs.size > 0 || this.pendingLaunches.size > 0
  }

  list(): BackendSessionInfo[] {
    return [...this.runs.values()].flatMap((r) => (r.info ? [{ ...r.info }] : []))
  }
  launchedSessions(): LaunchedSession[] {
    const running = [...this.runs.values()]
      .filter((r) => !r.stopping)
      .map((r) => ({
        tabId: r.tabId,
        account: this.runDetails(r).pickedAccount,
        status: r.info?.status
      }))
    return [...running, ...this.starting]
  }
  hasTab(tabId: string): boolean {
    return this.runs.has(tabId)
  }
  accountPickedFor(tabId: string): Pick<AccountMeta, 'name' | 'kind'> | undefined {
    const run = this.runs.get(tabId)
    const { pickedAccount, pickedAccountKind } = run ? this.runDetails(run) : {}
    return pickedAccount && pickedAccountKind
      ? { name: pickedAccount, kind: pickedAccountKind }
      : undefined
  }
  worksUnseen(tabId: string): boolean {
    return !!this.runs.get(tabId)?.info?.unseen
  }
  private worksUnseenInATab(key: string): boolean {
    return !!unseenTurnOf(
      [...this.runs.values()].map((run) => this.runDetails(run)),
      key
    )
  }
  sessionIdOf(tabId: string): string | undefined {
    return this.runs.get(tabId)?.info?.sessionId
  }
  workspaceOfTab(tabId: string): string | undefined {
    return this.runs.get(tabId)?.workspace
  }
  tabsIn(workspace: string): string[] {
    return [...this.runs.values()]
      .filter((r) => !r.stopping && r.workspace === workspace)
      .map((r) => r.tabId)
  }
  aliveTabFor(key: string): string | undefined {
    return [...this.runs.values()].find((r) => r.info?.sessionId === key || r.resumeKey === key)
      ?.tabId
  }
  private readsRunning(key: string): boolean {
    return !!this.aliveTabFor(key) || this.relaunchingKeys.has(key)
  }
  occupantOf(dir: string): string | null {
    for (const run of this.runs.values()) {
      const info = run.info
      if (run.resource && samePlace(run.resource.worktreePath, dir))
        return info ? occupantName(info) : this.startingSessionName()
      if (!info) {
        if (samePlace(run.cwd, dir)) return this.startingSessionName()
        continue
      }
      if (samePlace(info.treeRoot, dir)) return occupantName(info)
      const bound = this.findRow(info.sessionId)?.worktreeState
      if (bound && samePlace(bound.worktreePath, dir)) return occupantName(info)
      for (const { sessionId, title } of info.unseen ?? []) {
        const row = this.findRow(sessionId)
        if (row && samePlace(this.deps.projectInfo(row.cwd).treeRoot, dir)) return title
      }
    }
    for (const { folder } of this.startingIn)
      if (folder && samePlace(folder, dir)) return this.startingSessionName()
    return null
  }

  private startingSessionName(): string {
    return `a starting ${this.label} session`
  }

  runningBindings(): Map<string, string> {
    return new Map(
      [...this.runs.values()].flatMap((run) => {
        const key = run.info?.sessionId ?? run.resumeKey
        return key ? [[key, run.tabId] as const] : []
      })
    )
  }
  findRow(key: string): BackendSessionRow | undefined {
    const member = this.store.getMember(key)
    const entry = this.history.get(key)
    const workspace = member?.workspacePath ?? (entry ? this.workspaceFor(entry.cwd) : undefined)
    return workspace ? this.rows(workspace).find((row) => row.id === key) : undefined
  }
  protected shownTitleOf(
    info: { sessionId: string; title?: string } | undefined
  ): string | undefined {
    if (!info) return undefined
    return isStandInTitle(info.title) ? this.findRow(info.sessionId)?.title : info.title
  }
  protected stillRunningOn(host: string, problem: string, title: string | undefined): void {
    this.deps.error(couldNotStopThere(host, problem, title))
  }
  hasHistoryOn(host: string): boolean {
    for (const key of this.history.keys()) if (hostOfKey(key) === host) return true
    return false
  }
  async localHistoryFolders(): Promise<DiscoveredFolder[]> {
    if (this.refreshing || !this.listedAt.has(undefined)) await this.refreshHistory()
    return [...this.history].flatMap(([key, t]) => {
      if (hostOfKey(key) || this.archivedIds.has(key)) return []
      const use = { sessions: 1, mtime: this.mtimeOf(t) }
      return [{ path: t.cwd, ...use, agents: { [this.id]: use } }]
    })
  }
  private mtimeOf(t: H): number {
    return (t.updatedAt ?? t.createdAt ?? 0) * 1000
  }
  sessionPlaces(): (id: string, host?: string) => SessionPlace | undefined {
    const scope = this.rowScope()
    return (id, host) => {
      const key = this.keyOf(id, host)
      const entry = this.history.get(key)
      const member = this.store.getMember(key)
      const workspace =
        member?.workspacePath ?? (entry ? this.workspaceFor(entry.cwd, scope) : undefined)
      const title = entry ? this.titleOf(key, entry) : member?.title
      return workspace && title !== undefined ? { workspace, title } : undefined
    }
  }
  protected titleOfKey(key: string): string | undefined {
    const entry = this.history.get(key)
    return entry ? this.titleOf(key, entry) : this.store.getMember(key)?.title
  }

  private titleOf(key: string, t: H, member = this.store.getMember(key)): string {
    return (
      t.name ||
      (member?.title && !isPlaceholderSessionTitle(member.title) ? member.title : '') ||
      t.preview?.slice(0, 100) ||
      member?.title ||
      PLACEHOLDER_TITLES[this.id]
    )
  }
  protected rememberListedTitles(listingStartedAt: number, machine?: string): void {
    const liveBySession = new Map<string, R>()
    for (const run of this.runs.values()) {
      if (run.info) liveBySession.set(run.info.sessionId, run)
    }
    const titles = new Map<string, string>()
    for (const m of this.store.listMembers()) {
      const t = this.history.get(m.key)
      if (!t || m.updatedAt >= listingStartedAt) continue
      if (machine !== undefined && hostOfKey(m.key) !== machine) continue
      if (!t.name && !isPlaceholderSessionTitle(m.title)) continue
      const title = this.titleOf(m.key, t, m)
      if (title !== m.title) titles.set(m.key, title)
    }
    this.store.retitleMembers(titles)
    for (const [key, title] of titles) {
      const live = liveBySession.get(key)
      if (
        live?.info &&
        isPlaceholderSessionTitle(live.info.title) &&
        !isPlaceholderSessionTitle(title)
      )
        live.info.title = title
    }
  }
  adopt(keys: string[]): void {
    let adopted = 0
    for (const key of keys) {
      const t = this.history.get(key)
      if (!t || this.store.getMember(key)) continue
      const mtime = this.mtimeOf(t)
      this.store.upsertMember({
        id: t.id,
        key,
        workspacePath: this.workspaceFor(t.cwd),
        cwd: t.cwd,
        title: this.titleOf(key, t),
        createdAt: t.createdAt ? t.createdAt * 1000 : mtime,
        updatedAt: mtime
      })
      adopted++
    }
    if (adopted > 0) this.changed()
  }
  members(): Set<string> {
    return new Set([
      ...this.store.listMembers().map((m) => m.key),
      ...[...this.runs.values()].map((r) => r.info?.sessionId ?? r.resumeKey ?? r.tabId)
    ])
  }

  private rowScope(): RowScope {
    return {
      byPath: new Map(this.store.listResources().map((r) => [r.worktreePath, r])),
      remotePlaces: new Map()
    }
  }

  usagePlaces(): UsagePlaces {
    const placeOf = this.sessionPlaces()
    let scope: RowScope | undefined
    return placedByOwnRowThenFolder(placeOf, (folder) =>
      this.workspaceFor(folder, (scope ??= this.rowScope()))
    )
  }

  rows(workspace: string): BackendSessionRow[] {
    const scope = this.rowScope()
    const rows = new Map<string, BackendSessionRow>()
    for (const [key, t] of this.history) {
      const member = this.store.getMember(key)
      if ((member?.workspacePath ?? this.workspaceFor(t.cwd, scope)) !== workspace) continue
      rows.set(key, this.row(t, scope))
    }
    for (const m of this.store.listMembers(workspace)) {
      if (this.gone(m.key, m.updatedAt)) continue
      const r: BackendSessionRow = rows.get(m.key) ?? {
        id: m.key,
        title: m.title,
        cwd: m.cwd,
        worktree: 'main',
        running: false,
        invalidCwd: seenMissing(m.cwd),
        mtime: m.updatedAt
      }
      r.cwd = m.cwd
      r.invalidCwd = seenMissing(m.cwd)
      r.nativeSessionId = m.id
      r.createdAt = m.createdAt
      r.running = this.readsRunning(m.key)
      const resource = m.worktreeResourceId
        ? this.store.getResource(m.worktreeResourceId)
        : undefined
      if (resource) {
        r.worktree = resource.worktreeName
        r.worktreeState = { ...resource, worktreeBranch: resource.worktreeBranch ?? '' }
      }
      rows.set(m.key, r)
    }
    for (const run of this.runs.values()) {
      if (run.workspace !== workspace || run.info) continue
      if (run.resumeKey && rows.has(run.resumeKey)) {
        rows.get(run.resumeKey)!.running = true
        continue
      }
      rows.set(run.tabId, {
        id: run.tabId,
        title: 'Starting…',
        cwd: run.cwd,
        worktree: run.resource?.worktreeName ?? 'main',
        running: true,
        pending: true,
        invalidCwd: false,
        mtime: Date.now()
      })
    }
    return [...rows.values()].sort(
      (a, b) => Number(!!b.pending) - Number(!!a.pending) || (b.createdAt ?? 0) - (a.createdAt ?? 0)
    )
  }

  private row(t: H, scope: RowScope): BackendSessionRow {
    const key = this.keyOf(t.id, hostOfPath(t.cwd))
    const resource = scope.byPath.get(t.cwd)
    const place = this.placeOf(t.cwd, scope)
    return {
      id: key,
      nativeSessionId: t.id,
      createdAt: (t.createdAt ?? 0) * 1000,
      title: this.titleOf(key, t),
      cwd: t.cwd,
      worktree: resource?.worktreeName ?? place.worktreeName ?? 'main',
      running: this.readsRunning(key),
      invalidCwd: place.missing,
      mtime: this.mtimeOf(t),
      ...(resource
        ? { worktreeState: { ...resource, worktreeBranch: resource.worktreeBranch ?? '' } }
        : {})
    }
  }

  protected workspaceFor(cwd: string, scope?: RowScope): string {
    const resource = scope
      ? scope.byPath.get(cwd)
      : this.store.listResources().find((r) => r.worktreePath === cwd)
    if (resource) return resource.originalCwd
    return scope ? this.placeOf(cwd, scope).root : this.deps.projectInfo(cwd).root
  }

  private placeOf(cwd: string, scope: RowScope): Place {
    const places = isRemoteKey(cwd) ? scope.remotePlaces : this.places
    const known = places.get(cwd)
    if (known) return known
    const place = { ...this.deps.projectInfo(cwd), missing: seenMissing(cwd) }
    places.set(cwd, place)
    return place
  }

  async refreshHistory(): Promise<void> {
    if (this.refreshing) return this.refreshing
    this.refreshing = this.readHistory().finally(() => {
      this.refreshing = undefined
    })
    return this.refreshing
  }

  async refreshHistoryStartedNow(): Promise<void> {
    await this.refreshing
    return this.refreshHistory()
  }

  private async readHistory(): Promise<void> {
    if (this.shuttingDown) return
    let onThisMac = !!this.binary
    if (!onThisMac) {
      const available = await this.availability()
      onThisMac = available.available
      if (!onThisMac && runsItsProgramOnThisMac(this.id, 'ssh')) {
        this.historyError = new Error(available.reason ?? `${this.label} CLI is unavailable.`)
        return
      }
    }
    if (this.shuttingDown) return
    let listing: HistoryListing<H>
    const startedAt = Date.now()
    try {
      listing = await this.listHistory()
    } catch (error) {
      this.noteBinaryGone(error)
      this.historyError = error instanceof Error ? error : new Error(String(error))
      return
    }
    const seen = new Map<string, H>()
    const archivedIds = new Set<string>()
    for (const { key, entry, archived } of listing.entries) {
      if (!onThisMac && !hostOfKey(key)) continue
      seen.set(key, entry)
      if (archived) archivedIds.add(key)
    }
    this.history = seen
    this.places.clear()
    this.archivedIds = archivedIds
    for (const host of [undefined, ...listing.listedHosts]) this.listedAt.set(host, startedAt)
    this.rememberListedTitles(startedAt)
    this.historyError = undefined
    this.changed()
  }

  searchable(workspaces: string[]): SearchCandidate[] {
    return workspaces.flatMap((workspacePath) => {
      const onTheMachine = new Set(this.sessionsRunningOnTheMachine(workspacePath))
      return this.rows(workspacePath)
        .filter((row) => !row.pending && !this.archivedIds.has(row.id))
        .map((row) => ({
          row: {
            ...row,
            running: row.running || onTheMachine.has(row.id),
            ...sourceOf(this.id, workspacePath)
          },
          workspacePath
        }))
    })
  }

  async historyRows(workspace: string): Promise<BackendSessionRow[]> {
    await this.refreshHistory()
    if (this.historyError) throw this.historyError
    const onTheMachine = new Set(this.sessionsRunningOnTheMachine(workspace))
    return this.rows(workspace).filter(
      (r) =>
        !r.running &&
        !onTheMachine.has(r.id) &&
        !this.members().has(r.id) &&
        !this.archivedIds.has(r.id)
    )
  }

  threadGone(key: string): boolean {
    return !this.refreshing && this.gone(key, this.store.getMember(key)?.updatedAt ?? 0)
  }

  // CODEX§15 AGY§8
  private gone(key: string, boundAt: number): boolean {
    if (this.history.has(key)) return false
    const listedAt = this.listedAt.get(hostOfKey(key))
    const lastLive = Math.max(boundAt, this.lastRunAt.get(key) ?? 0)
    return (
      listedAt !== undefined &&
      lastLive < listedAt - NEW_SESSION_LIST_LAG_MS &&
      !this.readsRunning(key)
    )
  }

  launchedBypassingChecks(tabId: string): boolean {
    return !!this.runs.get(tabId)?.bypassing
  }

  protected permissionOf(opts: CreateTabOptions): LaunchPermission {
    const asked = opts.permission ?? 'default'
    return asked === 'default' && this.deps.skipPermissions() ? 'bypass' : asked
  }

  archive(key: string): boolean {
    if (this.aliveTabFor(key) || this.worksUnseenInATab(key)) return false
    const removed = this.removeMember(key)
    this.changed()
    return removed
  }

  protected removeMember(key: string): boolean {
    return this.store.removeMember(key)
  }

  launch(
    opts: CreateTabOptions,
    resource?: WorktreeResource
  ): Promise<{ id: string; cwd: string }> {
    return this.trackLaunch(opts.resumeSessionId, () => this.launchRun(opts, resource))
  }

  protected assertStarting(): void {
    if (this.shuttingDown)
      throw new Error(`Koloft is shutting down; the ${this.label} launch was cancelled.`)
  }

  protected nativeId(key: string): string {
    const identity = identityOf(key)
    if (
      identity?.backendId !== this.id ||
      this.keyOf(identity.nativeSessionId, hostOfKey(key)) !== key
    ) {
      throw new Error(`A ${this.label} session is required.`)
    }
    return identity.nativeSessionId
  }

  // ADR-0025
  protected async dirThere(dir: string): Promise<boolean> {
    if (!isRemoteKey(dir)) return dirExists(dir)
    return this.deps.remoteDirExists(dir)
  }

  private trackLaunch(
    key: string | undefined,
    start: () => Promise<{ id: string; cwd: string }>
  ): Promise<{ id: string; cwd: string }> {
    try {
      this.assertStarting()
      if (key) {
        this.nativeId(key)
        if (this.launchingKeys.has(key))
          throw new Error(`This ${this.label} session is already opening.`)
        this.launchingKeys.add(key)
      }
    } catch (error) {
      return Promise.reject(error)
    }
    const pending = start().finally(() => {
      if (key) this.launchingKeys.delete(key)
      if (key && this.relaunchingKeys.delete(key)) this.changed()
      this.pendingLaunches.delete(pending)
    })
    this.pendingLaunches.add(pending)
    return pending
  }

  private async waitForPrevious(key?: string): Promise<void> {
    if (!key) return
    const previous = [...this.runs.values()].find(
      (r) => r.info?.sessionId === key || r.resumeKey === key
    )
    if (previous?.stopping) {
      this.relaunchingKeys.add(key)
      await previous.stopping
    }
    this.assertStarting()
    if (this.aliveTabFor(key)) throw new Error(`This ${this.label} session is already open.`)
  }

  private async launchRun(
    opts: CreateTabOptions,
    resource?: WorktreeResource
  ): Promise<{ id: string; cwd: string }> {
    if (opts.kind !== this.id) throw new Error(`A ${this.label} launch is required.`)
    return this.inFolder(resource?.worktreePath ?? opts.cwd, (place) =>
      this.launchRunIn(place, opts, resource)
    )
  }

  private async inFolder<T>(
    folder: string | undefined,
    start: (place: { folder?: string }) => Promise<T>
  ): Promise<T> {
    const place = { folder }
    this.startingIn.add(place)
    try {
      return await start(place)
    } finally {
      this.startingIn.delete(place)
    }
  }

  private async launchRunIn(
    place: { folder?: string },
    opts: CreateTabOptions,
    resource?: WorktreeResource
  ): Promise<{ id: string; cwd: string }> {
    await this.waitForPrevious(opts.resumeSessionId)
    const available = await this.availabilityForATab()
    this.assertStarting()
    if (!available.available && runsItsProgramOnThisMac(this.id, hostOf(opts.cwd ?? '')))
      throw new Error(available.reason)
    let cwd = opts.cwd
    if (typeof cwd !== 'string' || !isAbsoluteOnHost(cwd) || !(await this.dirThere(cwd)))
      throw new ResumeRefused('cwd-missing', THE_SESSION_FOLDER_IS_MISSING)
    const workspace = this.workspaceFor(cwd)
    if (opts.resumeSessionId && this.aliveTabFor(opts.resumeSessionId))
      throw new Error(`This ${this.label} session is already open.`)
    const prepared = this.prepare(opts)
    const version = this.binaryVersion
    const notice = this.noticeAbout(version)
    if (version) void this.cli.noteUsed(version)
    void this.updateBehind(true)
    const starting = { tabId: '', account: this.launchAccount(prepared) }
    if (starting.account && opts.modelOnAccounts)
      opts = {
        ...opts,
        model: modelOnTheAccount(opts.model, opts.modelOnAccounts, starting.account)
      }
    this.starting.add(starting)
    let run: R
    let madeForThisLaunch: WorktreeResource | undefined
    try {
      let freshWorktree = false
      if (opts.worktreeResourceId) {
        const saved = this.store.getResource(opts.worktreeResourceId)
        if (!saved || saved.originalCwd !== workspace || opts.worktree || opts.resumeSessionId)
          throw new Error('Invalid worktree recovery request.')
        resource = await this.worktrees.rebuild(saved.id)
        cwd = resource.worktreePath
      } else if (opts.worktree) {
        resource = await this.worktrees.create(workspace, opts.worktree)
        madeForThisLaunch = resource
        cwd = resource.worktreePath
        freshWorktree = !opts.scheduled
      } else if (!resource && this.deps.projectInfo(cwd).worktreeName) {
        resource = await this.worktrees.adopt(workspace, this.deps.projectInfo(cwd).treeRoot)
      }
      place.folder = resource?.worktreePath ?? cwd
      const workspaceParts = await this.deps.workspaceInstructions(workspace)
      this.assertStarting()
      run = await this.startRun(
        { opts, cwd, workspace, resource, freshWorktree, workspaceParts },
        prepared
      )
      this.runs.set(run.tabId, run)
      this.onceItRuns(run)
    } catch (error) {
      if (madeForThisLaunch && !this.shuttingDown) {
        place.folder = undefined
        await this.takeBackTheWorktree(madeForThisLaunch).catch((e) => this.deps.error(String(e)))
      }
      throw error
    } finally {
      this.starting.delete(starting)
    }
    this.changed()
    this.warnOnce(notice)
    return { id: run.tabId, cwd }
  }

  private async takeBackTheWorktree(resource: WorktreeResource): Promise<void> {
    await this.deps.leftWorktree(resource)
    if (!(await this.dirThere(resource.worktreePath)))
      this.store.removeUnusedResourcesAt(resource.worktreePath)
  }

  watchAsks(mayHaveChanged: (tabId: string) => void): () => void {
    this.askWatchers.add(mayHaveChanged)
    return () => void this.askWatchers.delete(mayHaveChanged)
  }

  observe(tabId: string, event: SessionEvent): void {
    if (this.askWatchers.size)
      queueMicrotask(() => this.askWatchers.forEach((watch) => watch(tabId)))
    const run = this.runs.get(tabId)
    if (event.type === 'degraded') {
      this.markDegraded(run)
      this.deps.error(event.message)
      return
    }
    if (!run || run.explicitStop || run.stopping) return
    const info = run.info
    if (!info) return
    const runtime = this.deps.runtime
    const turn = turnOf(event)
    if (turn) {
      runtime.recordTurn(run.tabId, turn, false, event.type === 'stop' ? event.failed : undefined)
      return this.longOpen.turn(run.tabId, turn)
    }
    switch (event.type) {
      case 'compacting':
      case 'compacted': {
        runtime.recordCompaction(run.tabId, event)
        const after = runtime.turn(run.tabId)
        return after && this.longOpen.turn(run.tabId, after)
      }
      case 'background-changed':
        return this.longOpen.given(run.tabId, event.items)
      case 'background-printed':
        return this.longOpen.printed(run.tabId, event.ids)
      case 'usage':
        info.usage = event.usage
        return this.changedSoon()
      case 'title':
        return this.retitle(info, event.title)
      case 'files-changed':
        run.filesEvent = event
        return this.showFiles(run)
      case 'did':
        if (info.lastAction === event.what) return
        info.lastAction = event.what
        return this.changedSoon()
      case 'unseen-turn':
        info.unseen = this.runDetails(run).unseen
        return this.changed()
      case 'model-busy':
        if (!!info.modelBusy === event.busy) return
        info.modelBusy = event.busy || undefined
        return this.changedSoon()
    }
  }

  private showFiles(run: R): void {
    const event = run.filesEvent
    if (!run.info || !event) return
    const real = (run.realFiles ??= this.realFilesFor(run))
    run.info.files = real.merge(event.files)
    run.info.lastTouched = event.lastTouched ? (real.of(event.lastTouched) ?? undefined) : undefined
    run.info.lastWritten = event.lastWritten ? (real.of(event.lastWritten) ?? undefined) : undefined
    if (!real.findingAWrite(event.files)) run.info.liveWrites = event.liveWrites
    this.changedSoon()
  }

  private realFilesFor(run: R): RealFiles {
    const machine = hostOfPath(run.cwd)
    const found = (): void => {
      if (this.runs.get(run.tabId) === run) this.showFiles(run)
    }
    return machine
      ? new RealFiles(
          realFilesThere(machine, this.deps.realFilesOn!),
          found,
          MACHINE_ASKS_AT_MOST_EVERY_MS
        )
      : new RealFiles(realFilesHere, found)
  }

  protected markDegraded(run: R | undefined): void {
    if (!run?.info) return
    run.info.details = this.degradedDetails()
    this.changed()
  }

  protected bind(run: R, entry: H, change: 'replace' | 'switch'): void {
    const key = this.keyOf(entry.id, hostOfPath(entry.cwd)),
      old = run.info?.sessionId
    if (run.info) {
      run.cwd = entry.cwd
      run.workspace = this.workspaceFor(entry.cwd)
      const treeRoot = this.deps.projectInfo(entry.cwd).treeRoot
      run.resource = this.store.listResources().find((r) => r.worktreePath === treeRoot)
    }
    const m = this.store.getMember(key),
      now = Date.now()
    const permission = (change === 'switch' && this.permissionAResumeKeeps(key)) || run.permission
    if (old && old !== key) this.lastRunAt.set(old, now)
    try {
      this.store.upsertMember({
        id: entry.id,
        key,
        workspacePath: run.workspace,
        cwd: run.cwd,
        title:
          run.launchName ||
          entry.name ||
          entry.preview?.slice(0, 100) ||
          m?.title ||
          PLACEHOLDER_TITLES[this.id],
        createdAt: m?.createdAt ?? (entry.createdAt ? entry.createdAt * 1000 : now),
        updatedAt: now,
        worktreeResourceId: run.resource?.id,
        ...(permission !== 'default' ? { permission } : {})
      })
      if (change === 'replace' && old && old !== key) {
        this.deps.replaced(old, key)
        const stillShown = [...this.runs.values()].some(
          (r) => r !== run && r.info?.sessionId === old
        )
        if (!stillShown && !this.worksUnseenInATab(old) && !this.mayStillAsk(run, old))
          this.removeMember(old)
      }
    } catch (e) {
      this.deps.error(String(e))
    }
    run.resumeKey = undefined
    run.launchName = undefined
    run.filesEvent = undefined
    this.deps.runtime.forget(run.tabId)
    this.longOpen.forget(run.tabId)
    run.info = {
      tabId: run.tabId,
      sessionId: key,
      nativeSessionId: entry.id,
      title: this.store.getMember(key)?.title ?? PLACEHOLDER_TITLES[this.id],
      cwd: run.cwd,
      treeRoot: run.cwd,
      worktree: run.resource?.worktreeName,
      alive: true,
      ...this.runDetails(run),
      scratchpadDir: this.scratchpadOf(run, entry),
      updatedAt: now
    }
    this.history.set(key, { ...entry, cwd: run.cwd })
    this.deps.pty.clearResumeIntent(run.tabId)
    this.changed()
    this.deps.events(run.tabId, {
      type: 'bound',
      key,
      ...(change === 'replace' && old && old !== key && { startedOver: true })
    })
  }

  protected retitle(info: BackendSessionInfo, title: string, named?: true): void {
    info.title = title
    try {
      this.store.updateMember(info.sessionId, {
        title,
        updatedAt: Date.now(),
        ...(named ? { named } : {})
      })
    } catch (e) {
      this.deps.error(String(e))
    }
    const t = this.history.get(info.sessionId)
    if (t) t.name = title
    this.changedSoon()
  }

  resume(req: SessionResumeRequest): Promise<{ id: string; cwd: string }> {
    return this.trackLaunch(req.sessionId, () => this.resumeRun(req))
  }

  protected mayStillAsk(_run: R, _key: string): boolean {
    return false
  }
  protected async runHolding(_key: string): Promise<R | undefined> {
    return undefined
  }
  protected async bringOnScreen(_run: R, _key: string): Promise<void> {}
  async cwdOfTheTabHolding(key: string): Promise<string | undefined> {
    return (await this.runHolding(key))?.cwd
  }

  private async resumeRun(req: SessionResumeRequest): Promise<{ id: string; cwd: string }> {
    await this.waitForPrevious(req.sessionId)
    const holding = await this.runHolding(req.sessionId)
    if (holding) {
      await this.bringOnScreen(holding, req.sessionId)
      return { id: holding.tabId, cwd: holding.cwd }
    }
    if (this.archivedIds.has(req.sessionId)) throw new Error(this.archivedNotice(req.sessionId))
    const m = this.store.getMember(req.sessionId)
    const t = this.history.get(req.sessionId)
    if (!m && !t)
      throw new Error(`This ${this.label} session is unavailable. Refresh history and try again.`)
    let resource = m?.worktreeResourceId
      ? this.store.getResource(m.worktreeResourceId)
      : this.store.listResources().find((r) => r.worktreePath === t?.cwd)
    let cwd = m?.cwd ?? t!.cwd
    return this.inFolder(resource?.worktreePath ?? cwd, async (place) => {
      await this.worktrees.whenSettled(resource?.worktreePath ?? cwd)
      if (
        (await rebuildsTheWorktree(
          req.mode,
          async () => !resource || this.dirThere(resource.worktreePath)
        )) ||
        ((!req.mode || req.mode === 'direct') &&
          (await (resource
            ? this.worktrees.halfMade(resource.worktreePath)
            : this.worktrees.halfMadeWithNoRecord(cwd))))
      ) {
        resource = await (
          resource ? this.worktrees.rebuild(resource.id) : this.worktrees.recover(cwd)
        ).catch((error) => {
          throw error instanceof MachineOutOfReach ? error : rebuildRefused(error)
        })
        cwd = resource.worktreePath
      } else if (req.mode === 'renamed') {
        if (!resource || !req.worktree) throw new ResumeRefused('invalid-args')
        resource = await this.worktrees.prepareRenamed(resource.id, req.worktree)
        cwd = resource.worktreePath
      } else if (req.mode === 'main') {
        cwd = resource?.originalCwd ?? this.workspaceFor(cwd)
        resource = undefined
      }
      place.folder = resource?.worktreePath ?? cwd
      this.assertStarting()
      return this.launchRun(
        {
          kind: this.id,
          cwd,
          resumeSessionId: req.sessionId,
          cols: req.cols,
          rows: req.rows,
          role: req.role,
          conductor: req.conductor,
          quietTurnEnds: req.quietTurnEnds,
          permission: req.permission ?? m?.permission,
          trustFolder: req.trustFolder,
          model: req.model,
          effort: req.effort
        },
        resource
      )
    })
  }

  stop(tabId: string, nativeExitCode?: number, restarting = false): Promise<void> {
    const run = this.runs.get(tabId)
    if (!run) return Promise.resolve()
    if (run.stopping) return run.stopping
    const nativeExit = nativeExitCode === 0 && this.exitedOnItsOwn(run) && !run.explicitStop
    const unexpectedExit = nativeExitCode !== undefined && nativeExitCode !== 0 && !run.explicitStop
    run.explicitStop = true
    run.stopping = Promise.resolve()
      .then(() => this.endRun(run))
      .then(async () => {
        run.releaseTools()
        this.deps.pty.kill(tabId)
        this.deps.runtime.forget(tabId)
        this.longOpen.forget(tabId)
        const crashedWithNoRowToMark = unexpectedExit && !run.info?.sessionId
        if (!crashedWithNoRowToMark)
          this.deps.events(tabId, {
            type: 'exited',
            clean: !unexpectedExit,
            title: run.info?.title,
            sessionId: run.info?.sessionId
          })
        this.runs.delete(tabId)
        if (run.info) this.lastRunAt.set(run.info.sessionId, Date.now())
        if (nativeExit && run.info && !run.conductor && !this.aliveTabFor(run.info.sessionId)) {
          try {
            this.removeMember(run.info.sessionId)
          } catch (error) {
            this.deps.error(String(error))
          }
        }
        if (!this.shuttingDown && !restarting && run.resource)
          await this.deps.leftWorktree(run.resource)
        this.changed()
        if (!this.shuttingDown)
          void this.refreshHistory().catch((error) => this.deps.error(String(error)))
      })
      .catch((error) => {
        run.stopping = undefined
        if (run.info) run.info.details = this.degradedDetails()
        this.changed()
        throw error
      })
    return run.stopping
  }

  async stopAll(endsToo = A_QUIT_ENDS_EVERYTHING, deadlineMs = 5000): Promise<void> {
    this.shuttingDown = true
    const stops = (id: string): boolean =>
      endsToo.terminalsKeptHere || !this.deps.pty.get(id)?.outlivesKoloft
    const stopped = (async () => {
      await Promise.allSettled([...this.pendingLaunches])
      await Promise.all([...this.runs.keys()].filter(stops).map((id) => this.stop(id)))
      if (this.refreshing) await this.refreshing
    })()
    stopped.catch(() => {})
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      stopped,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, deadlineMs)
      })
    ])
    clearTimeout(timer)
  }
}
