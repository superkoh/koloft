// ADR-0054
import type {
  AccountAddResult,
  McpServer,
  ModelOnAccounts,
  SignInNews,
  SignInProgress,
  SignInStart
} from '@shared/types'
import type { ListedModel } from '@shared/sessionPicks'
import type { AssistJob, ModelAndEffort } from '../assistModels'
import {
  AGENT_IDS,
  accountKindFacts,
  agentManifest,
  agentOfAccountKind,
  type AccountKindId,
  type AgentId
} from './registry'
import type { AgentUsage } from './usage'
import type { AgentSearch } from './search'

export interface OneShotTarget {
  binary: string
  env: NodeJS.ProcessEnv
  args?: string[]
  model: string | undefined
  done(): void
}

export interface AgentOneShot {
  argv(job: AssistJob, launch: ModelAndEffort): string[]
  stdin(job: AssistJob): string
  answerFrom(stdout: string): string | null
  stdoutSaysItsModelIsAtCapacity: RegExp
  argsThatTurnEveryToolOff: readonly string[]
}

export interface AgentCatalog {
  moreSkillFoldersEveryAccountReadsOnThisMac(): readonly string[]
  moreSkillFoldersInTheHomeOfAMachine(): readonly string[]
  mcpServersOn(folders: readonly string[]): Promise<McpServer[]>
  listedModelsOf(account: string): Promise<ListedModel[] | undefined>
  oneShot: AgentOneShot
}

export interface SkillPackage {
  name: string
  description: string
  koloftPromptFor: ((agent: AgentId, quietTurnEnds: boolean) => string) | null
}

export interface AgentTools {
  shimScript(): string
  filesBesideTheSkills(pkg: SkillPackage): Record<string, string>
}

export interface AgentShimScript {
  command: string
  script: string
}

export interface EnsureOnTheMachine {
  word: string | undefined
  command: string
  functions: string
  install: string
  whichNodeWillDo: string
}

export interface AgentMachinePackage {
  filesForTheMachinePackage(): Record<string, string>
  ensureOnTheMachine: EnsureOnTheMachine | null
}

export const STAT_OF_NAME_TIME_AND_SIZE_SET_BEFORE_THE_SHELL_TABS = 'st'

export interface AgentHeartbeat {
  shell: string
  shellAfterTheShellTabs: string
  linesStartWith: readonly string[]
}

export interface HeartbeatPiece extends AgentHeartbeat {
  id: AgentId
}

export const NO_SUCH_ACTION = 'noSuchAction'

export interface StartAsk {
  tabId: string
  resumeSessionId?: string
}

export interface StartPick {
  answer: object
  secret?: string
}

export const NO_START_PICK: StartPick = { answer: {} }

export interface AgentAccounts {
  pickForThisStart(ask: StartAsk): Promise<StartPick>
  probeAll(): Promise<void>
  addSecret(
    kind: AccountKindId,
    name: string,
    secret: string,
    endpoint?: { baseUrl?: string; model?: string }
  ): Promise<AccountAddResult>
  forget(kind: AccountKindId, name: string): void
  folderSaysItRunsOnAKey(kind: AccountKindId, name: string): boolean
  signIn(kind: AccountKindId, name: string, again: boolean): Promise<SignInStart>
  cancelSignIn(kind: AccountKindId, name: string): void
  act(kind: AccountKindId, name: string, action: string): Promise<string>
  takeWhyAStartFoundNoAccount(tabId: string): string | undefined
}

type SignInListener = (news: SignInNews, heldFailureChanged: boolean) => void

export interface AgentMain {
  id: AgentId
  installCommand(): string
  oneShotTarget(
    model: string | undefined,
    onAccounts: ModelOnAccounts
  ): Promise<OneShotTarget | null>
  catalog: AgentCatalog
  tools: AgentTools
  machinePackage: AgentMachinePackage
  heartbeat: AgentHeartbeat | null
  accounts: AgentAccounts
  usage: AgentUsage
  search: AgentSearch
  terminalSaid(tabId: string, data: string): void
  terminalEnded(tabId: string): void
  hookSettingsInAnyTab(tabId: string): string | undefined
  machineChanged(host: string): void
  heartbeatAnswered(host: string, said: readonly string[] | null, at: number): void
}

export class AgentsMain {
  private built = new Map<AgentId, AgentMain>()

  register(agent: AgentMain): void {
    this.built.set(agent.id, agent)
  }

  inListOrder(): AgentMain[] {
    return AGENT_IDS.flatMap((id) => this.built.get(id) ?? [])
  }

  terminalSaid(id: AgentId, tabId: string, data: string): void {
    this.built.get(id)?.terminalSaid(tabId, data)
  }

  terminalEnded(tabId: string): void {
    for (const agent of this.inListOrder()) agent.terminalEnded(tabId)
  }

  hookSettingsInAnyTab(tabId: string): string | undefined {
    for (const agent of this.inListOrder()) {
      const file = agent.hookSettingsInAnyTab(tabId)
      if (file) return file
    }
    return undefined
  }

  machineChanged(host: string): void {
    for (const agent of this.inListOrder()) agent.machineChanged(host)
  }

  heartbeatAnswered(
    host: string,
    saidByAgent: ReadonlyMap<AgentId, readonly string[]> | null,
    at: number
  ): void {
    for (const agent of this.inListOrder())
      agent.heartbeatAnswered(host, saidByAgent && (saidByAgent.get(agent.id) ?? []), at)
  }

  takeWhyAStartFoundNoAccount(tabId: string): string | undefined {
    let why: string | undefined
    for (const agent of this.inListOrder())
      why = agent.accounts.takeWhyAStartFoundNoAccount(tabId) ?? why
    return why
  }

  async oneShotTarget(
    id: AgentId,
    model: string | undefined,
    onAccounts: ModelOnAccounts
  ): Promise<OneShotTarget | null> {
    return (await this.built.get(id)?.oneShotTarget(model, onAccounts)) ?? null
  }

  installCommand(id: AgentId): string {
    const agent = this.built.get(id)
    if (!agent) throw new Error(`No agent ${id} is running here.`)
    return agent.installCommand()
  }

  oneShot(id: AgentId): AgentOneShot | undefined {
    return this.built.get(id)?.catalog.oneShot
  }

  async listedModelsOf(id: AgentId, account: string): Promise<ListedModel[] | undefined> {
    return this.built.get(id)?.catalog.listedModelsOf(account)
  }

  moreSkillFoldersEveryAccountReadsOnThisMac(id: AgentId): readonly string[] {
    return this.built.get(id)?.catalog.moreSkillFoldersEveryAccountReadsOnThisMac() ?? []
  }

  moreSkillFoldersInTheHomeOfAMachine(id: AgentId): readonly string[] {
    return this.built.get(id)?.catalog.moreSkillFoldersInTheHomeOfAMachine() ?? []
  }

  shimScripts(): AgentShimScript[] {
    return this.inListOrder().map((agent) => ({
      command: agentManifest(agent.id).command,
      script: agent.tools.shimScript()
    }))
  }

  filesBesideTheSkills(pkg: SkillPackage): Record<string, string> {
    return Object.assign(
      {},
      ...this.inListOrder().map((agent) => agent.tools.filesBesideTheSkills(pkg))
    )
  }

  filesForTheMachinePackage(): [string, string][] {
    return this.inListOrder().flatMap((agent) =>
      Object.entries(agent.machinePackage.filesForTheMachinePackage())
    )
  }

  heartbeatPieces(): HeartbeatPiece[] {
    return this.inListOrder().flatMap((agent) =>
      agent.heartbeat ? [{ id: agent.id, ...agent.heartbeat }] : []
    )
  }

  ensuresOnTheMachine(): EnsureOnTheMachine[] {
    return this.inListOrder().flatMap((agent) => agent.machinePackage.ensureOnTheMachine ?? [])
  }

  async mcpServersOn(folders: readonly string[]): Promise<McpServer[]> {
    const each = await Promise.all(
      this.inListOrder().map((agent) => agent.catalog.mcpServersOn(folders))
    )
    return each.flat()
  }

  private ownerOf(kind: AccountKindId): AgentMain | undefined {
    const id = agentOfAccountKind(kind)
    return id && this.built.get(id)
  }

  async pickForThisStart(id: AgentId | undefined, ask: StartAsk): Promise<StartPick> {
    const agent = id && this.built.get(id)
    return agent ? agent.accounts.pickForThisStart(ask) : NO_START_PICK
  }

  async probeAllAccounts(): Promise<void> {
    await Promise.all(this.inListOrder().map((agent) => agent.accounts.probeAll()))
  }

  async probeSignInFolderAccounts(): Promise<void> {
    await Promise.all(
      this.inListOrder()
        .filter((agent) => agentManifest(agent.id).accountKinds.some((k) => k.isASignInFolder))
        .map((agent) => agent.accounts.probeAll())
    )
  }

  addSecret(
    kind: AccountKindId,
    name: string,
    secret: string,
    endpoint?: { baseUrl?: string; model?: string }
  ): Promise<AccountAddResult> {
    const owner = this.ownerOf(kind)
    if (!owner) throw new Error(`No agent keeps accounts of the kind ${kind}.`)
    return owner.accounts.addSecret(kind, name, secret, endpoint)
  }

  forgetAccount(kind: AccountKindId, name: string): void {
    this.ownerOf(kind)?.accounts.forget(kind, name)
  }

  folderSaysItRunsOnAKey(kind: AccountKindId, name: string): boolean {
    return this.ownerOf(kind)?.accounts.folderSaysItRunsOnAKey(kind, name) ?? false
  }

  async act(kind: AccountKindId, name: string, action: string): Promise<string> {
    return (await this.ownerOf(kind)?.accounts.act(kind, name, action)) ?? NO_SUCH_ACTION
  }

  private heldFailure: SignInProgress | null = null
  private tabsSigningIn = new Map<string, number>()
  private signInListener: SignInListener = () => {}

  watchSignIns(listener: SignInListener): void {
    this.signInListener = listener
  }

  async signIn(kind: AccountKindId, name: string, again: boolean): Promise<SignInStart> {
    const owner = this.ownerOf(kind)
    if (!owner || !accountKindFacts(kind).signsInThroughABrowser)
      return { ok: false, error: 'invalid-name' }
    return owner.accounts.signIn(kind, name, again)
  }

  signInChanged(progress: SignInProgress): void {
    const key = `${progress.kind}:${progress.name}`
    const tabs = this.tabsSigningIn.get(key) ?? 0
    if (progress.phase === 'inATab') this.tabsSigningIn.set(key, tabs + 1)
    const held = progress.phase === 'failed' && tabs > 0
    if (held) {
      this.tabsSigningIn.set(key, tabs - 1)
      this.heldFailure = progress
    }
    this.signInListener({ progress, heldFailure: this.heldFailure }, held)
  }

  heldSignInFailure(): SignInProgress | null {
    return this.heldFailure
  }

  forgetHeldSignInFailure(): void {
    this.heldFailure = null
    this.signInListener({ progress: null, heldFailure: null }, true)
  }

  endSignIn(kind: AccountKindId, name: string): void {
    if (this.heldFailure?.kind === kind && this.heldFailure.name === name)
      this.forgetHeldSignInFailure()
    this.ownerOf(kind)?.accounts.cancelSignIn(kind, name)
  }
}
