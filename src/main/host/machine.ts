import type { ChildProcess } from 'child_process'
import type { UpdateSwitches } from '../remote/gitAccounts'
import type { OwnCopyWanted } from '../remote/ownCopy'
import type { BytesResult } from '../remote/ssh'
import type { StandingInstructions } from '../standingInstructions'

export interface RunOnMachineOptions {
  timeoutMs?: number
  input?: Buffer
}

export interface FirstMessage {
  pieces: string[]
  asAPaste: boolean
  thenKeys: string[]
  onceTrue: string
}

export interface TabProgram {
  run: string
  firstMessage?: FirstMessage
  ensureTool?: string
  ownCopy?: OwnCopyWanted
  beforeTmux: string
  whenItEnds: string
  envThatWouldSignItInAsAnotherAccount: readonly string[]
  files: Record<string, string>
}

export interface TabContent {
  cwd: string
  fallbackCwd?: string
  env?: Record<string, string>
  portOffset?: number
  ownerWords?: string
  standing?: StandingInstructions
  loginPath?: string
  updateSwitches?: UpdateSwitches
  agentStartedUnder?: string
  program: TabProgram
}

export type TmuxSessionNamedFor = { session: string } | { tab: string }

export interface OpenedTmux {
  mode: 'start' | 'attach'
  tmuxName: string
  packageName: string
  loginPath: Promise<string>
  spawnCwd: string
  shell: string
  resized(tabId: string, cols: number, rows: number): void
  launchCommand(tabId: string, content: TabContent): string
}

export type RequestCallerState = 'runs' | 'runs-in-a-namespace' | 'gone' | 'request-gone'

export interface Machine {
  readonly name: string
  bare(p: string): string
  ready(): Promise<void>
  run(cmd: string, opts?: RunOnMachineOptions): Promise<BytesResult>
  sh(script: string, args: string[], opts?: RunOnMachineOptions): Promise<BytesResult>
  runScript(script: string, args: string[], timeoutMs?: number): Promise<string | null>
  reachOrThrow(): Promise<void>
  updateSwitches(
    names: readonly string[],
    shellFiles: string | undefined
  ): () => Promise<UpdateSwitches>
  reachAndAskForUpdateSwitches(names: readonly string[]): Promise<() => Promise<UpdateSwitches>>
  sshArgs(background: boolean): string[]
  noteRoomWhenItEnds(backgroundSsh: ChildProcess): void
  loginPath(): Promise<string>
  packageName(): string
  tabFiles(tabId: string): { dir: string; pushedLine(): string }
  tmux: {
    open(named: TmuxSessionNamedFor): Promise<OpenedTmux>
    end(tmuxName: string, tabId?: string): Promise<string | undefined>
    endedByKoloft(sessionId: string): Promise<boolean>
    rename(tabId: string, from: string, to: string): Promise<boolean>
    sessionStartedUnder(tabId: string): Promise<string | undefined>
    speakForWhoRanThere(tabId: string, tmuxName: string): Promise<void>
  }
  answerRequest(requestId: string, reply: string | null): Promise<void>
  requestCallerWaits(requestId: string, pid: number): Promise<RequestCallerState | undefined>
}
