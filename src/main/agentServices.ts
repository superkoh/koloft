import type { ProjectSettingsQuestions } from '@core/projectSettings'
import type {
  AccountKind,
  AccountMeta,
  AccountView,
  BackendId,
  ProjectInfo,
  SessionInfo,
  SignInCommand,
  SignInFolderKind,
  SignInProgress,
  SignInStart,
  OwnPick
} from '@shared/types'
import type { ListedModel } from '@shared/modelNames'
import type { SessionEvent } from '@shared/sessionEvent'
import type { AgentMain } from '@core/agent/agentsMain'
import type { CommandOutput } from '@core/agent/commandOutput'
import type { ToolCall } from '@core/moment'
import type { KeptInLayout } from '@core/agent/sessionRows'
import type { SentNote, SessionBackend } from '@core/agent/sessionBackends'
import type { SessionRuntime } from '@core/agent/sessionRuntime'
import type { WorktreeResource } from '@core/agent/worktreeRecords'
import type { PtyManager } from './ptyManager'
import type { Hosts } from './host/hosts'
import type { Host } from './host/host'
import type { TreeIo } from './sessionWorktrees'
import type { RealFilesOnMachine } from './realFiles'
import type { ResumeProbes } from './resumePlan'
import type { Machine } from './host/machine'
import type { LaunchIdentity } from './launchPrompt'
import type { StatuslinePaths } from './statuslineParts'
import type { SavedHomeUsageOf } from './savedHomeUsage'
import type { RanOn } from './sessionAccounts'
import type { OpenShim } from './openShimScript'
import type { InstallTab, RunningInstall } from './toolInstall'
import type { TestedVersions } from './testedVersions'

export interface HomeAccountsDeps {
  app: { getPath(name: 'userData'): string }
  accountViews(): AccountView[]
  allLimitedNotice(
    a: AccountView,
    backend: BackendId,
    accounts: readonly AccountView[]
  ): string | undefined
  findAccount(name: string, kind: AccountKind): AccountMeta | undefined
  foldHomeSignIn(name: string, kind: SignInFolderKind, signedIn: boolean): void
  listAccounts(): AccountMeta[]
  noteHomeAccount(name: string, kind: SignInFolderKind): void
  pushHomeAccount(name: string, kind: SignInFolderKind): void
  savedHomeUsageOf: SavedHomeUsageOf
  usageViews: Map<string, Omit<AccountView, keyof AccountMeta>>
  viewKey(name: string, kind: AccountKind): string
  sessionAccounts():
    { of(backend: BackendId, sessionId: string | undefined): RanOn | undefined } | undefined
  signInInATab(
    kind: SignInFolderKind,
    name: string,
    again: boolean,
    own: {
      homeLogin(name: string): Promise<SignInCommand>
      probeHomeAccount(name: string): Promise<void>
    }
  ): Promise<SignInStart>
}

export interface SignInWithoutATab {
  said(data: string): void
  endedBeforeItWasDone(): void
}

export interface OpensSignInsWithoutATab {
  opened(tabId: string, signIn: SignInWithoutATab): void
  done(tabId: string): void
}

export interface KoloftForAgents {
  userData: string
  appVersion: string
  testedVersions: Pick<TestedVersions, 'of' | 'afterEachRead'>
  isTurnedOn(backend: BackendId): boolean
  homeAccounts: HomeAccountsDeps
  keychainRead(kind: AccountKind, name: string): Promise<string | null>
  keychainWrite(kind: AccountKind, name: string, secret: string): Promise<boolean>
  isGitCheckout(dir: string): Promise<boolean>
  keptPickOf(backend: BackendId, sessionId: string | undefined): OwnPick | undefined
  listedModels(backend: BackendId, account: string): Promise<ListedModel[] | undefined>
  oneShotsEnded(): boolean
  runtime: SessionRuntime
  pty: PtyManager
  pushAccounts(): void
  notifyExpired(name: string, agentName: string): void
  signInChanged(progress: SignInProgress): void
  loginEnvReady(): Promise<void>
  cronTestMs(name: string, dflt: number): number
  setupLine(): string | undefined
  installStarted(backend: BackendId, install: RunningInstall): void
  installTabOf(backend: BackendId): InstallTab | null
  signInsWithoutATab: OpensSignInsWithoutATab
  dialogClosed(tabId: string): void
}

export interface KoloftWorkspaces {
  pinnedPaths(): string[]
  listedPaths(): string[]
  remoteTargets(): { host: string; paths: string[] }[]
  kept: KeptInLayout
  rereadRows(): void
  rereadGrownRows(): void
  runningBindings(): Map<string, string>
  remoteRunning(host: string): Set<string>
  sessionsOnDiskOrRunning(ids: ReadonlySet<string>): void
  memberDropped(sessionId: string, why: string): void
}

export interface KoloftStoredSessions {
  pty: PtyManager
  runtime: SessionRuntime
  projectInfo(p: string): ProjectInfo
  workspaceInstructions(workspace: string): Promise<string[]>
  remoteDirExists(dir: string): Promise<boolean>
  remoteTreeIo(cwd: string): TreeIo
  worktreesOfEveryAgent: {
    recorded(worktreePath: string): boolean
    readonly preparing: Map<string, Promise<unknown>>
  }
  realFilesOn: RealFilesOnMachine
  changed(): void
  pinnedWorkspaces(): string[]
  rereadRows(): void
  reopensInATab(sessionId: string): boolean
  replaced(oldKey: string, newKey: string): void
  forked(fromKey: string, newKey: string): void
  events(tabId: string, event: SessionEvent): void
  error(message: string): void
  noAccountMessage(backend: BackendId): string
  koloftPrompt(backend: BackendId, quietTurnEnds?: boolean): string
  hookRegDir: string
}

export interface KoloftMachines {
  machine(host: string): Machine
  hosts(): string[]
  keyed(host: string, pathOnMachine: string): string
  mirrorDir(host: string): string
  alive(host: string): ReadonlySet<string>
  connected(host: string): boolean
  nextPull(host: string): Promise<void>
  hooksPulledFromNowOn(host: string): Promise<boolean>
  newInTheMirrorSince(host: string): number
  sizeInTheMirrorBeforeThisRun(file: string): number
  mirrorPulledThisRun(host: string): boolean
  pokeNow(host: string): void
  setupLine(): string | undefined
  saidWhenTheMachineWantsAPasswordFirst(refused: BackendId): string
  targets(): { host: string; paths: string[] }[]
  realPath(host: string, pathOnMachine: string): string
  heartbeatSaid(host: string, agent: BackendId): readonly string[]
  controlDir: string
}

export interface ToolShimFolders {
  openShimRoot: string
  playwrightBin: string
  gitBin: string | undefined
  ghWrapper: string
}

export interface ToolShimAsk {
  backend: BackendId
  cannotWriteTheRequest: string
  userZdotdir: string | undefined
  userBashEnv?: string
  open(target: string): void
  agent: ((dir: string, name: string, raw: unknown) => void) | undefined
  takesBack?: OpenShim
}

export interface ToolShim {
  shim: OpenShim
  release(): void
}

export interface KoloftSessions {
  stored: KoloftStoredSessions
  startToolShim(folders: ToolShimFolders, ask: ToolShimAsk): ToolShim
  machines: KoloftMachines
  hosts: Hosts<Host & Machine>
  resumeProbes: ResumeProbes
  machineProbes(cwd: string): ResumeProbes
  removeUntouchedWorktree(owner: BackendId, resource: WorktreeResource): Promise<void>
  keepSkillsIn(skillsDir: string, koloftOn: boolean): void
  builtInStatusLine(): StatuslinePaths | undefined
  skipPermissions(): boolean
  assistOf(cwd: string, resumeKey?: string): LaunchIdentity | undefined
  browserEndpoint(tabId: string): Promise<string>
  noteKoloftSent(tabId: string, note: SentNote): Promise<void>
  screenLines(tabId: string): Promise<string[] | undefined>
  notice(text: string): void
  playwrightBin: string
  fallbackBin: string | undefined
  gitBin: string | undefined
  docsSkillsFolder(): string | undefined
  docsPluginFolder(): string | undefined
  docsWritingOn(): boolean
  agentTools: {
    enabled(): boolean
    answer(tabId: string | undefined, dir: string, name: string, raw: unknown): void
    skillsFolder(): string | undefined
    pluginFolder(): string | undefined
  }
  gitAccounts: {
    configEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv
    ghWrapper: string
  }
  pastedPicturesDir(): string
  leftBehind(sessionId: string): boolean
  sessionOfTab(tabId: string): Pick<SessionInfo, 'sessionId'> | undefined
  sessionRebound(prevId: string, nextId: string, source: string): void
  sessionTheTabHeld(tabId: string, when: number): string | undefined
  messaged(tabId: string, fromSessionId: string): void
  projectSettings: ProjectSettingsQuestions
  standingTextOf(tabId: string): Promise<string | undefined>
  sentItself(toTabId: string, fromSessionId: string): void
  tellFromKoloft(tabId: string, text: string): Promise<boolean>
  isKoloftsOwnSession(sessionId: string): boolean
  handedOverAgain(tabId: string, message: string): void
  mayNotHaveArrived(tabId: string, message: string, why: string): void
  relocated(moved: { tabId: string; dir: string; backendId: BackendId }): void
  toolDone(tabId: string, call: ToolCall): void
  commandOutput(tabId: string, output: CommandOutput): void
}

export interface AgentSessions {
  backend: SessionBackend
  registered(): void
}

export interface KoloftAppReady {
  hookDir: string
  settingsDir: string
  shimRegDir: string
}

export interface StartedAgent {
  main: AgentMain
  appReady(ready: KoloftAppReady): void
  sessions(koloft: KoloftSessions): AgentSessions
  workspacesBuilt(workspaces: KoloftWorkspaces): void
  workspacesRescanned(): void
  quitting(): void
}

export type StartAgent = (koloft: KoloftForAgents) => StartedAgent

export function sessionsOfEach(
  agents: readonly StartedAgent[],
  koloft: KoloftSessions,
  register: (backend: SessionBackend) => void,
  couldNotLoad: (id: BackendId, error: unknown) => void
): void {
  for (const agent of agents) {
    let built: AgentSessions
    try {
      built = agent.sessions(koloft)
    } catch (error) {
      couldNotLoad(agent.main.id, error)
      continue
    }
    register(built.backend)
    built.registered()
  }
}
