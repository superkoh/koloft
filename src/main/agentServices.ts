import type {
  AccountKind,
  AccountMeta,
  AccountView,
  BackendId,
  ProjectInfo,
  SignInCommand,
  SignInFolderKind,
  SignInStart
} from '@shared/types'
import type { SessionEvent } from '@shared/sessionEvent'
import type { AgentMain } from '@core/agent/agentsMain'
import type { SentNote, SessionBackend } from '@core/agent/sessionBackends'
import type { SessionRuntime } from '@core/agent/sessionRuntime'
import type { WorktreeResource } from '@core/agent/worktreeRecords'
import type { PtyManager } from './ptyManager'
import type { TreeIo } from './sessionWorktrees'
import type { RealFilesOnMachine } from './realFiles'
import type { ResumeProbes } from './resumePlan'
import type { Machine } from './host/machine'
import type { LaunchIdentity } from './launchPrompt'
import type { StatuslinePaths } from './statuslineParts'
import type { SavedHomeUsageOf } from './savedHomeUsage'

export interface HomeAccountsDeps {
  app: { getPath(name: 'userData'): string }
  accountViews(): AccountView[]
  allLimitedNotice(a: AccountView, backend: BackendId): string | undefined
  findAccount(name: string, kind: AccountKind): AccountMeta | undefined
  foldHomeSignIn(name: string, kind: SignInFolderKind, signedIn: boolean): void
  listAccounts(): AccountMeta[]
  noteHomeAccount(name: string, kind: SignInFolderKind): void
  pushHomeAccount(name: string, kind: SignInFolderKind): void
  savedHomeUsageOf: SavedHomeUsageOf
  usageViews: Map<string, Omit<AccountView, keyof AccountMeta>>
  viewKey(name: string, kind: AccountKind): string
  sessionAccounts():
    { of(backend: BackendId, sessionId: string | undefined): string | undefined } | undefined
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
  homeAccounts: HomeAccountsDeps
  keychainRead(kind: AccountKind, name: string): Promise<string | null>
  keychainWrite(kind: AccountKind, name: string, secret: string): Promise<boolean>
  isGitCheckout(dir: string): Promise<boolean>
  oneShotsEnded(): boolean
  docsWritingOn(): boolean
}

export interface KoloftStoredSessions {
  pty: PtyManager
  runtime: SessionRuntime
  projectInfo(p: string): ProjectInfo
  projectRules(workspace: string): Promise<string | undefined>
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
  replaced(oldKey: string, newKey: string): void
  events(tabId: string, event: SessionEvent): void
  error(message: string): void
  noAccountMessage(backend: BackendId): string
  koloftPrompt(backend: BackendId, rules?: string): string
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
  pokeNow(host: string): void
  setupLine(): string | undefined
  hookSettings(tabId: string): string | undefined
  saidWhenTheMachineWantsAPasswordFirst(refused: BackendId): string
}

export interface KoloftSessions {
  stored: KoloftStoredSessions
  machines: KoloftMachines
  resumeProbes: ResumeProbes
  machineProbes(cwd: string): ResumeProbes
  removeUntouchedWorktree(owner: BackendId, resource: WorktreeResource): Promise<void>
  keepSkillsIn(skillsDir: string, koloftOn: boolean): void
  builtInStatusLine(): StatuslinePaths | undefined
  skipPermissions(): boolean
  assistOf(cwd: string, resumeKey?: string): LaunchIdentity | undefined
  browserEndpoint(tabId: string): string
  noteKoloftSent(tabId: string, note: SentNote): Promise<void>
  screenLines(tabId: string): Promise<string[] | undefined>
  playwrightBin: string
  fallbackBin: string | undefined
  gitBin: string | undefined
  docsSkillsFolder(): string | undefined
  agentTools: {
    enabled(): boolean
    answer(tabId: string | undefined, dir: string, name: string, raw: unknown): void
    skillsFolder(): string | undefined
  }
  gitAccounts: {
    configEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv
    ghWrapper: string
  }
}

export interface AgentSessions {
  backend: SessionBackend
  registered(): void
}

export interface KoloftAppReady {
  hookDir: string
}

export interface StartedAgent {
  main: AgentMain
  appReady(ready: KoloftAppReady): void
  sessions(koloft: KoloftSessions): AgentSessions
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
