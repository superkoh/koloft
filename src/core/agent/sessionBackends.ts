import type {
  AccountMeta,
  AttentionSubject,
  BackendAvailability,
  BackendId,
  BackendSessionInfo,
  BackendSessionRow,
  CreateTabOptions,
  CreateTabResult,
  DocVerdict,
  HostId,
  LaunchPermission,
  ResumePlan,
  SessionInfo,
  SessionResumeRequest,
  SessionResumeResult,
  SessionRow
} from '@shared/types'
import type { SessionEvent } from '@shared/sessionEvent'
import type { ProjectSettingsQuestion } from '../projectSettings'
import type { AgentAsks } from './ask'
import type { Turn, TurnInOrder } from '@shared/turns'
import {
  worktreeRecordsOfEveryAgent,
  type WorktreeRecords,
  type WorktreeRecordsOfEveryAgent
} from './worktreeRecords'
import { identityOf, notLoadedLine, sourceOf, SESSION_BACKENDS } from '@shared/sessionBackend'
import { hostOf } from '@shared/remoteKey'
import { firstFreeName, isValidWorktreeName } from '@shared/worktreeName'
import { NO_USABLE_ACCOUNT } from '@shared/accountUsage'
import { NOT_IN_THE_BACKGROUND } from '@shared/backgroundItem'
import type { TabEnded } from '../moment'
import type { TranscriptPlaces } from '../transcriptPlaces'
import { rowsOfEveryAgent, type RowsOfEveryAgent, type SessionRowsSource } from './sessionRows'
import type { MirrorFolder } from './mirrorFolders'
import { sleep } from '../sleep'
import { A_SESSION_LEAVES_THE_MACHINE_WITHIN_MS } from './leavesTheMachine'

export type ModeClass = 'bypass' | 'prompting'

export type SentNote = { id: string } | { words: string }

export type MessageToSend = {
  text: string
  senderPermission: ModeClass
  koloftWroteTheOpening: boolean
} & ({ handedOverAs: string } | { sentBy: string; until: number })

export type SendOutcome = 'taken' | 'only-its-terminal-takes-it'

export interface SessionMessages {
  send(tabId: string, m: MessageToSend): Promise<SendOutcome>
  mightNotTakeAMessageNow(
    tabId: string,
    turnHasEnded: (tabId: string) => Promise<boolean>
  ): Promise<boolean>
}

export type HandOverLaunch =
  { role: string; firstPrompt: string } | { firstPrompt: string; besideFirstPrompt?: string }

export type TabExit = Pick<TabEnded, 'tabId' | 'exitCode' | 'signal' | 'unexpected'>

export interface QuotedOwnerWords {
  words: string | undefined
}

export interface WorktreeExitWatch {
  startedRemoving(printed: string): boolean
  terminalEnded(): string | undefined
  koloftQuits(): void
}

export interface WhatAQuitEndsToo {
  terminalsKeptHere: boolean
  serversKeptOnMachines: boolean
  whatIsNotBackYet: boolean
}

export const A_QUIT_ENDS_EVERYTHING: WhatAQuitEndsToo = {
  terminalsKeptHere: true,
  serversKeptOnMachines: true,
  whatIsNotBackYet: true
}

export interface TabTakenBack {
  tabId: string
  facts: unknown
  logBytesWhenKoloftLeft: number
}

export interface SessionBackend extends SessionRowsSource, SessionMessages, AgentAsks {
  id: BackendId
  recoversWorktrees?: true
  availability(): Promise<BackendAvailability>
  forgetAvailability(): void
  list(): BackendSessionInfo[]
  runningBindings(): Map<string, string>
  historyRows(workspacePath: string): Promise<BackendSessionRow[]>
  create(spec: CreateTabOptions): Promise<CreateTabResult>
  handOverLaunch(handOver: string, task: string): HandOverLaunch
  resume(request: SessionResumeRequest): Promise<SessionResumeResult>
  resumePlan(key: string): Promise<ResumePlan>
  takeBack(tab: TabTakenBack): Promise<void>
  hasTab(tabId: string): boolean
  workspaceOfTab(tabId: string): string | undefined
  tabsIn(workspace: string): string[]
  aliveTabFor(key: string): string | undefined
  stop(tabId: string, restarting?: boolean): void | Promise<void>
  archive(key: string): boolean
  adopt(keys: string[]): void
  transcriptExists(key: string): boolean | Promise<boolean>
  observe(tabId: string, event: SessionEvent): void
  occupantOf(dir: string): string | null
  accountUsable(): boolean
  trustsFolder(dir: string): boolean | Promise<boolean>
  projectSettingsIn(workspace: string): Promise<ProjectSettingsQuestion | null>
  toldBesidesTheWorkspace(tabId: string): string[]
  turns(key: string, n: number): Promise<Turn[]>
  turnsInOrder(key: string, n: number): Promise<TurnInOrder[]>
  transcriptPlaces(key: string): TranscriptPlaces | undefined
  permissionAResumeKeeps(key: string): LaunchPermission | undefined
  permissionClass(tabId: string): ModeClass
  ownerWordsItQuotes(tabId: string | undefined): QuotedOwnerWords | null
  accountItPicked(tabId: string): Pick<AccountMeta, 'name' | 'kind'> | undefined
  peerNames(): (key: string) => Promise<string | null>
  runningElsewhere(key: string): boolean | Promise<boolean>
  workStillRunning(tabId: string): Promise<boolean>
  worktreeRecords: WorktreeRecords
  worktreeExitWatch(tabId: string, hostOfTab: () => HostId): WorktreeExitWatch | undefined
  tabExited(exit: TabExit): void | Promise<void>
  leftSomeRunningWithNoTab(): boolean
  quitWaitsForIt(endsToo: WhatAQuitEndsToo): boolean
  endBeforeQuit(endsToo: WhatAQuitEndsToo): Promise<void>
  flushSync(): void
  beforeWorkspaceRemoved(workspace: string): Promise<void>
  showsPromptBeforeBind(tabId: string): boolean
  queueDrained(tabId: string): boolean
  sessionGone(key: string): boolean
  noticeRemoteExits(host: string, sessionIds: string[]): void
  mirrorPulled(host: string): void
  foldersToMirrorFrom(host: string, landing: string): MirrorFolder[]
  tmuxOfTab(tabId: string): string | undefined
  tabOfTmuxSession(host: string, name: string): string | undefined
  machineOfTab(tabId: string): string | undefined
  machinesWithTabs(): string[]
  sessionsRunningOnTheMachine(workspace: string): string[]
  endOnTheMachine(host: string, key: string): Promise<boolean>
  goneFromTheMachine(host: string, key: string): boolean
  showsAPanel(tabId: string, screen?: string[]): Promise<boolean | undefined>
  stopBackground(tabId: string, itemId: string): Promise<string | null>
  stopInBackground(key: string): Promise<string | null>
}

export interface MachineReach {
  poke(host: string): void
  connected(host: string): boolean
}

export type LeftTheMachine = 'gone' | 'alive' | 'unreachable'

const MACHINE_LOOKED_AT_AGAIN_EVERY_MS = 500

export interface SessionLifecycle {
  prompted(tabId: string, beganBeforeThisRun: boolean): void
  didSomething(tabId: string): void
  bound(
    tabId: string,
    key: string,
    idleCompaction: boolean,
    startedOver: boolean,
    branched: boolean
  ): void
  exited(tabId: string, subject: AttentionSubject): void
  clearAttention(tabId: string, boundTo?: string): void
  open(tabId: string, target: string): void
  turnEnded(tabId: string, turn: Turn, endedAfterTheNextBegan: boolean, lastReply?: string): void
  asked(tabId: string, id: string): void
  promptBeforeBind(tabId: string, shown: boolean): void
  unseenTurn(event: Extract<SessionEvent, { type: 'unseen-turn' }>): void
}

const CLEAN_EXIT_HIDES_A_LATER_EXIT_MS = 30_000

export class SessionBackends {
  private adapters = new Map<BackendId, SessionBackend>()
  private cleanExitAt = new Map<string, number>()
  private resuming = new Map<string, Promise<SessionResumeResult>>()
  private questionsAsked = 0
  private agentsAtQuit: 'not asked to end' | 'ending' | 'ended' = 'not asked to end'
  isKoloftsOwnSession: (tabOrSessionId: string) => boolean = () => false
  endsItsTurnsQuietly: (sessionId: string) => boolean = () => false
  ownerWantsWhatIsNextAsked: () => boolean = () => true
  turnOver: (tabId: string) => boolean = () => false
  askingOf: (tabId: string) => string | undefined = () => undefined
  modelBusy: (tabId: string) => void = () => {}
  agentLeftRunningUnder: (sessionId: string) => string | undefined = () => undefined
  isBackIn: (sessionId: string, tabId: string) => void = () => {}
  verdictsOnFilesOf: (sessionId: string) => Record<string, DocVerdict> | undefined = () => undefined
  noAccountMessage: (backend: BackendId) => string = (backend) => NO_USABLE_ACCOUNT[backend]
  turnedOff: (backend: BackendId) => string | null = () => null
  worktreeRootOf: (workspace: string) => Promise<string> = async (workspace) => workspace
  worktreeNameTakenAt: (root: string, name: string) => Promise<boolean> = async () => false
  reopenLeftWorktree: (root: string, name: string) => Promise<string | undefined> = async () =>
    undefined
  private worktreesStarting = new Set<{ root: string; name: string; tabId?: string }>()
  readonly rows: RowsOfEveryAgent = rowsOfEveryAgent(() =>
    this.builtInListOrder().map((backend) => ({ id: backend.id, rows: backend }))
  )
  readonly worktreeRecords: WorktreeRecordsOfEveryAgent = worktreeRecordsOfEveryAgent(() =>
    this.builtInListOrder()
  )

  constructor(private lifecycle: SessionLifecycle) {}

  private builtInListOrder(): SessionBackend[] {
    return SESSION_BACKENDS.flatMap((id) => {
      const backend = this.adapters.get(id)
      return backend ? [backend] : []
    })
  }

  observe(tabId: string, event: SessionEvent): void {
    switch (event.type) {
      case 'bound':
        this.cleanExitAt.delete(tabId)
        if (!event.idleCompaction) this.lifecycle.clearAttention(tabId, event.key)
        return this.lifecycle.bound(
          tabId,
          event.key,
          !!event.idleCompaction,
          !!event.startedOver,
          !!event.branched
        )
      case 'exited':
        return this.exited(tabId, event.clean, { title: event.title, sessionId: event.sessionId })
      case 'open':
        return this.lifecycle.open(tabId, event.target)
      case 'turn-ended':
        return this.lifecycle.turnEnded(
          tabId,
          event.turn,
          !!event.endedAfterTheNextBegan,
          event.lastReply
        )
      case 'asked':
        return this.lifecycle.asked(tabId, String(++this.questionsAsked))
      case 'prompt-before-bind':
        return this.lifecycle.promptBeforeBind(tabId, event.shown)
      case 'prompt':
        this.lifecycle.prompted(tabId, !!event.beganBeforeThisRun)
        break
      case 'did':
        if (event.what !== undefined) this.lifecycle.didSomething(tabId)
        break
      case 'unseen-turn':
        this.lifecycle.unseenTurn(event)
        break
      case 'model-busy':
        if (event.tell) this.modelBusy(tabId)
    }
    this.ownerOfTab(tabId)?.observe(tabId, event)
  }

  private exited(tabId: string, clean: boolean, subject: AttentionSubject): void {
    const now = Date.now()
    for (const [id, at] of this.cleanExitAt) {
      if (now - at > CLEAN_EXIT_HIDES_A_LATER_EXIT_MS) this.cleanExitAt.delete(id)
    }
    if (clean) {
      this.cleanExitAt.set(tabId, now)
      this.lifecycle.clearAttention(tabId)
    } else if (!this.cleanExitAt.has(tabId)) this.lifecycle.exited(tabId, subject)
  }

  register(adapter: SessionBackend): void {
    if (this.adapters.has(adapter.id))
      throw new Error(`Session backend already registered: ${adapter.id}`)
    this.adapters.set(adapter.id, adapter)
  }

  get(id: BackendId): SessionBackend {
    const backend = this.adapters.get(id)
    if (!backend) throw new Error(notLoadedLine(id))
    return backend
  }

  private ownerOfSession(key: string): SessionBackend | undefined {
    const identity = identityOf(key)
    return identity && this.adapters.get(identity.backendId)
  }

  aliveTabFor(key: string): string | undefined {
    return this.ownerOfSession(key)?.aliveTabFor(key)
  }

  transcriptExists(key: string): boolean | Promise<boolean> {
    return this.ownerOfSession(key)?.transcriptExists(key) ?? false
  }

  async projectSettingsIn(
    workspace: string
  ): Promise<{ agent: BackendId; question: ProjectSettingsQuestion }[]> {
    const brought = await Promise.all(
      this.builtInListOrder().map(async (backend) => {
        if (!(await backend.availability()).available) return []
        const question = await backend.projectSettingsIn(workspace)
        return question ? [{ agent: backend.id, question }] : []
      })
    )
    return brought.flat()
  }

  trustsFolder(backend: BackendId, dir: string): boolean | Promise<boolean> {
    return this.adapters.get(backend)?.trustsFolder(dir) ?? true
  }

  noAccountToResume(key: string): string | null {
    const owner = this.ownerOfSession(key)
    return owner ? this.noUsableAccount(owner.id) : null
  }

  resumePlan(key: string): Promise<ResumePlan> {
    return (
      this.ownerOfSession(key)?.resumePlan(key) ??
      Promise.resolve({
        action: 'unavailable',
        reason: identityOf(key) ? 'agent-not-loaded' : 'not-found'
      })
    )
  }

  isToldToEndQuietly(sessionId: string | undefined): boolean {
    return !this.ownerWantsWhatIsNextAsked() || (!!sessionId && this.endsItsTurnsQuietly(sessionId))
  }

  resumeUnderWay(sessionId: string): Promise<SessionResumeResult> | undefined {
    return this.resuming.get(sessionId)
  }

  resume(request: SessionResumeRequest): Promise<SessionResumeResult> {
    const { sessionId } = request
    const owner = this.ownerOfSession(sessionId)
    if (!owner) return Promise.resolve({ ok: false, code: 'invalid-args' })
    const quietTurnEnds = request.quietTurnEnds || this.isToldToEndQuietly(sessionId)
    const agentStartedUnder = this.agentLeftRunningUnder(sessionId)
    const opening = this.resuming.get(sessionId)
    if (agentStartedUnder && opening) return opening
    const resumed = owner.resume({ ...request, quietTurnEnds, agentStartedUnder }).then((r) => {
      if (r.ok) this.isBackIn(sessionId, r.id)
      return r
    })
    if (opening) return resumed
    this.resuming.set(sessionId, resumed)
    const over = (): void => void this.resuming.delete(sessionId)
    void resumed.then(over, over)
    return resumed
  }

  archive(key: string): boolean {
    return this.ownerOfSession(key)?.archive(key) ?? false
  }

  occupantOf(dir: string): string | null {
    for (const backend of this.builtInListOrder()) {
      const occupant = backend.occupantOf(dir)
      if (occupant) return occupant
    }
    return null
  }

  everyAgent(): SessionBackend[] {
    return this.builtInListOrder()
  }

  runningBindings(): Map<string, string> {
    return new Map(this.everyAgent().flatMap((backend) => [...backend.runningBindings()]))
  }

  ownerOfTab(tabId: string): SessionBackend | undefined {
    return this.builtInListOrder().find((backend) => backend.hasTab(tabId))
  }

  workspaceOfTab(tabId: string): string | undefined {
    return this.ownerOfTab(tabId)?.workspaceOfTab(tabId)
  }

  toldBesidesTheWorkspace(tabId: string): string[] {
    return this.ownerOfTab(tabId)?.toldBesidesTheWorkspace(tabId) ?? []
  }

  tabsIn(workspace: string): string[] {
    return this.everyAgent().flatMap((backend) => backend.tabsIn(workspace))
  }

  showsAPanel(tabId: string, screen?: string[]): Promise<boolean | undefined> {
    const session = this.list().find((s) => s.tabId === tabId)
    return session
      ? this.get(session.backendId).showsAPanel(tabId, screen)
      : Promise.resolve(undefined)
  }

  stopBackground(tabId: string, itemId: string): Promise<string | null> {
    const owner = this.ownerOfTab(tabId)
    return owner
      ? owner.stopBackground(tabId, itemId)
      : Promise.resolve('That session is no longer open.')
  }

  stopInBackground(key: string): Promise<string | null> {
    return this.ownerOfSession(key)?.stopInBackground(key) ?? Promise.resolve(NOT_IN_THE_BACKGROUND)
  }

  availability(
    unregistered: (id: BackendId) => BackendAvailability
  ): Promise<BackendAvailability[]> {
    return Promise.all(
      SESSION_BACKENDS.map((id) => {
        const backend = this.adapters.get(id)
        return backend ? backend.availability() : unregistered(id)
      })
    )
  }

  forgetAvailability(): void {
    for (const backend of this.builtInListOrder()) backend.forgetAvailability()
  }

  list(): SessionInfo[] {
    return this.builtInListOrder().flatMap((backend) =>
      backend.list().map((s): SessionInfo => ({
        ...s,
        backendId: backend.id,
        host: s.remote ? 'ssh' : hostOf(s.cwd),
        nativeSessionId: s.nativeSessionId ?? s.sessionId,
        overseer: this.isKoloftsOwnSession(s.tabId) || this.isKoloftsOwnSession(s.sessionId),
        turnOver: this.turnOver(s.tabId),
        asking: this.askingOf(s.tabId) ?? s.asksInTheBrowser,
        docVerdicts: s.sessionId ? this.verdictsOnFilesOf(s.sessionId) : undefined
      }))
    )
  }

  turns(key: string, n: number): Promise<Turn[]> {
    return this.ownerOfSession(key)?.turns(key, n) ?? Promise.resolve([])
  }

  turnsInOrder(key: string, n: number): Promise<TurnInOrder[]> {
    return this.ownerOfSession(key)?.turnsInOrder(key, n) ?? Promise.resolve([])
  }

  permissionAResumeKeeps(key: string): LaunchPermission | undefined {
    return this.ownerOfSession(key)?.permissionAResumeKeeps(key)
  }

  transcriptPlaces(key: string): TranscriptPlaces | undefined {
    return this.ownerOfSession(key)?.transcriptPlaces(key)
  }

  permissionClass(tabId: string): ModeClass {
    return this.ownerOfTab(tabId)?.permissionClass(tabId) ?? 'prompting'
  }

  ownerWordsItQuotes(backend: BackendId, tabId: string | undefined): QuotedOwnerWords | null {
    return this.adapters.get(backend)?.ownerWordsItQuotes(tabId) ?? null
  }

  send(backend: BackendId, tabId: string, m: MessageToSend): Promise<SendOutcome> {
    return this.get(backend).send(tabId, m)
  }

  mightNotTakeAMessageNow(
    backend: BackendId,
    tabId: string,
    turnHasEnded: (tabId: string) => Promise<boolean>
  ): Promise<boolean> {
    return this.get(backend).mightNotTakeAMessageNow(tabId, turnHasEnded)
  }

  handOverLaunch(backend: BackendId, handOver: string, task: string): HandOverLaunch {
    return this.get(backend).handOverLaunch(handOver, task)
  }

  peerNames(): (s: { backendId: BackendId; sessionId: string }) => Promise<string | null> {
    const lookups = new Map<BackendId, (key: string) => Promise<string | null>>()
    return async ({ backendId, sessionId }) => {
      const backend = this.adapters.get(backendId)
      if (!backend) return null
      const lookup = lookups.get(backendId) ?? backend.peerNames()
      lookups.set(backendId, lookup)
      return lookup(sessionId)
    }
  }

  async runningElsewhere(backendId: BackendId, key: string): Promise<boolean> {
    return (await this.adapters.get(backendId)?.runningElsewhere(key)) ?? false
  }

  async workStillRunning(tabId: string): Promise<boolean> {
    return (await this.ownerOfTab(tabId)?.workStillRunning(tabId)) ?? false
  }

  tabExited(exit: TabExit, endFailed: (error: unknown) => void): void {
    for (const s of this.worktreesStarting)
      if (s.tabId === exit.tabId) this.worktreesStarting.delete(s)
    for (const backend of this.builtInListOrder())
      void Promise.resolve(backend.tabExited(exit)).catch(endFailed)
  }

  someLeftRunningWithNoTab(): boolean {
    return this.builtInListOrder().some((b) => b.leftSomeRunningWithNoTab())
  }

  holdsQuitUntilAgentsEnded(
    quit: () => void,
    endFailed: (backend: BackendId, error: unknown) => void,
    endsToo: WhatAQuitEndsToo
  ): boolean {
    const backends = this.builtInListOrder()
    if (this.agentsAtQuit === 'ended' || !backends.some((b) => b.quitWaitsForIt(endsToo)))
      return false
    if (this.agentsAtQuit === 'not asked to end') {
      this.agentsAtQuit = 'ending'
      void Promise.all(
        backends.map((b) => b.endBeforeQuit(endsToo).catch((error) => endFailed(b.id, error)))
      ).finally(() => {
        this.agentsAtQuit = 'ended'
        quit()
      })
    }
    return true
  }

  flushSync(): void {
    for (const backend of this.builtInListOrder()) backend.flushSync()
  }

  async beforeWorkspaceRemoved(workspace: string): Promise<void> {
    await Promise.all(this.builtInListOrder().map((b) => b.beforeWorkspaceRemoved(workspace)))
  }

  showsPromptBeforeBind(tabId: string): boolean {
    return this.builtInListOrder().some((backend) => backend.showsPromptBeforeBind(tabId))
  }

  queueDrained(tabId: string): boolean {
    return this.ownerOfTab(tabId)?.queueDrained(tabId) ?? true
  }

  sessionStillThere(key: string, foundOrRunning: ReadonlySet<string>): boolean {
    if (foundOrRunning.has(key)) return true
    const identity = identityOf(key)
    if (!identity) return false
    const backend = this.adapters.get(identity.backendId)
    return !backend || !backend.sessionGone(key)
  }

  noticeRemoteExits(host: string, sessionIds: string[]): void {
    for (const backend of this.builtInListOrder()) backend.noticeRemoteExits(host, sessionIds)
  }

  mirrorPulled(host: string): void {
    for (const backend of this.builtInListOrder()) backend.mirrorPulled(host)
  }

  foldersToMirrorFrom(host: string, landing: string): MirrorFolder[] {
    const folders = this.builtInListOrder().flatMap((b) => b.foldersToMirrorFrom(host, landing))
    return [
      ...folders.filter((f) => f.holds === 'records'),
      ...folders.filter((f) => f.holds === 'usage')
    ]
  }

  tmuxOfTab(tabId: string): string | undefined {
    for (const backend of this.builtInListOrder()) {
      const name = backend.tmuxOfTab(tabId)
      if (name !== undefined) return name
    }
    return undefined
  }

  tabOfTmuxSession(host: string, name: string): string | undefined {
    for (const backend of this.builtInListOrder()) {
      const tabId = backend.tabOfTmuxSession(host, name)
      if (tabId !== undefined) return tabId
    }
    return undefined
  }

  machineOfTab(tabId: string): string | undefined {
    for (const backend of this.builtInListOrder()) {
      const machine = backend.machineOfTab(tabId)
      if (machine !== undefined) return machine
    }
    return undefined
  }

  machinesWithTabs(): string[] {
    return [...new Set(this.builtInListOrder().flatMap((b) => b.machinesWithTabs()))]
  }

  sessionsRunningOnTheMachine(workspace: string): string[] {
    return this.builtInListOrder().flatMap((b) => b.sessionsRunningOnTheMachine(workspace))
  }

  async endOnTheMachine(host: string, key: string): Promise<boolean> {
    return (await this.ownerOfSession(key)?.endOnTheMachine(host, key)) ?? false
  }

  async waitGoneFromTheMachine(
    host: string,
    key: string,
    machine: MachineReach
  ): Promise<LeftTheMachine> {
    const owner = this.ownerOfSession(key)
    const gone = (): boolean =>
      machine.connected(host) && (!owner || owner.goneFromTheMachine(host, key))
    machine.poke(host)
    const deadline = Date.now() + A_SESSION_LEAVES_THE_MACHINE_WITHIN_MS
    while (!gone()) {
      if (Date.now() >= deadline) return machine.connected(host) ? 'alive' : 'unreachable'
      await sleep(MACHINE_LOOKED_AT_AGAIN_EVERY_MS)
    }
    return 'gone'
  }

  async historyRows(
    workspacePath: string,
    partlyUnread: (backend: BackendId, error: unknown) => void
  ): Promise<SessionRow[]> {
    const backends = this.builtInListOrder()
    const answers = await Promise.allSettled(backends.map((b) => b.historyRows(workspacePath)))
    const rows: SessionRow[] = []
    const failures: { id: BackendId; error: unknown }[] = []
    answers.forEach((answer, i) => {
      if (answer.status === 'fulfilled')
        rows.push(
          ...answer.value.map((r) => ({ ...r, ...sourceOf(backends[i].id, workspacePath) }))
        )
      else failures.push({ id: backends[i].id, error: answer.reason })
    })
    if (failures.length && !rows.length) throw failures[0].error
    for (const f of failures) partlyUnread(f.id, f.error)
    return rows.filter((r) => !this.isKoloftsOwnSession(r.id)).sort((a, b) => b.mtime - a.mtime)
  }

  adopt(rows: readonly Pick<SessionRow, 'id' | 'backendId'>[]): void {
    for (const backend of this.builtInListOrder())
      backend.adopt(rows.filter((r) => r.backendId === backend.id).map((r) => r.id))
  }

  create(options: CreateTabOptions): Promise<CreateTabResult> {
    if (options.kind === 'shell') throw new Error('A utility terminal is not a session.')
    if (
      !SESSION_BACKENDS.includes(options.kind) ||
      options.util ||
      (options.worktreeResourceId && !this.adapters.get(options.kind)?.recoversWorktrees)
    ) {
      return Promise.resolve({ ok: false, code: 'invalid-args' })
    }
    const refused =
      (!options.resumeSessionId && this.turnedOff(options.kind)) ||
      this.noUsableAccount(options.kind)
    if (refused) return Promise.reject(new Error(refused))
    const quietTurnEnds =
      options.quietTurnEnds || options.scheduled || this.isToldToEndQuietly(options.resumeSessionId)
    const backend = this.get(options.kind)
    const launch = { ...options, quietTurnEnds }
    if (!options.worktree || options.resumeSessionId) return backend.create(launch)
    return this.createInWorktree(backend, launch, options.worktree)
  }

  async worktreeNamesTakenIn(workspace: string): Promise<(name: string) => Promise<boolean>> {
    const root = await this.worktreeRootOf(workspace)
    return async (name) => this.startingIn(root, name) || this.worktreeNameTakenAt(root, name)
  }

  private startingIn(root: string, name: string): boolean {
    for (const s of this.worktreesStarting) {
      if (s.tabId !== undefined && !this.ownerOfTab(s.tabId)) this.worktreesStarting.delete(s)
      else if (s.root === root && s.name.toLowerCase() === name.toLowerCase()) return true
    }
    return false
  }

  private async createInWorktree(
    backend: SessionBackend,
    options: CreateTabOptions,
    wished: string
  ): Promise<CreateTabResult> {
    const root = await this.worktreeRootOf(options.cwd ?? '')
    let name = wished
    if (options.anyFreeWorktreeName) {
      const taken = async (n: string): Promise<boolean> =>
        this.startingIn(root, n) || this.worktreeNameTakenAt(root, n)
      do name = await firstFreeName(wished, taken)
      while (this.startingIn(root, name))
    }
    const starting: { root: string; name: string; tabId?: string } = { root, name }
    this.worktreesStarting.add(starting)
    try {
      const typedByThePerson = !options.anyFreeWorktreeName && !options.scheduled
      const reopened =
        typedByThePerson && isValidWorktreeName(name)
          ? await this.reopenLeftWorktree(root, name)
          : undefined
      const made = await backend.create(
        reopened
          ? { ...options, cwd: reopened, worktree: undefined, trustFolder: true }
          : { ...options, worktree: name }
      )
      if (made.ok) starting.tabId = made.id
      return made.ok && name !== wished ? { ...made, worktree: name } : made
    } finally {
      if (starting.tabId === undefined) this.worktreesStarting.delete(starting)
    }
  }

  // ADR-0030
  noUsableAccount(kind: BackendId): string | null {
    const backend = this.adapters.get(kind)
    if (!backend) return notLoadedLine(kind)
    return backend.accountUsable() ? null : this.noAccountMessage(kind)
  }
}
