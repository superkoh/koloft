import type { ProjectSettingsAnswers } from '@core/projectSettings'
import type { SessionRoute } from './sessionRoute'
import { turnErrorLine } from './turns'
import type { TokenCounts } from './pricing'
import type { PluginSettingValues } from '@plugins/settings'
import type { InstructionsVersion } from '@core/ownerInstructions'
import type {
  AccountIdsByConnector,
  ConnectorPasteAskView,
  ConnectorSecretSubmitResult,
  ConnectorSetupMeta,
  ConnectorSetupMode,
  ConnectorSetupStartResult,
  ConnectorsSnapshot,
  WriteAskView
} from '@core/connector'
import type { CronEffort } from './efforts'
import { DEFAULT_INBOX_SETTINGS, type InboxSettings } from './inboxSettings'
import type { ModelChoices } from './modelNames'
import type { LaunchNotice, Notice } from './pickAgain'
import {
  ACCOUNT_KIND_IDS,
  AGENT_IDS,
  AGENT_PICKED_ON_FIRST_OPEN,
  accountKindFacts,
  agentManifest,
  ofEachAgent,
  type AccountKindId,
  type AgentId,
  type AgentSettingValues,
  type SignInFolderOf
} from '@core/agent/registry'

export interface ProjectInfo {
  root: string
  treeRoot: string
  worktreeName?: string
}

export type AccountKind = AccountKindId

export const ACCOUNT_KINDS: readonly AccountKind[] = ACCOUNT_KIND_IDS

export const isAccountKind = (kind: unknown): kind is AccountKind =>
  ACCOUNT_KINDS.some((k) => k === kind)

export const SIGN_IN_FOLDER_OF = Object.fromEntries(
  AGENT_IDS.flatMap((id) =>
    agentManifest(id)
      .accountKinds.filter((kind) => kind.isASignInFolder)
      .map((kind) => [id, kind.id])
  )
) as SignInFolderOf

export type SignInBackend = keyof typeof SIGN_IN_FOLDER_OF
export type SignInFolderKind = (typeof SIGN_IN_FOLDER_OF)[SignInBackend]

export const SIGN_IN_FOLDER_KINDS: readonly AccountKind[] = Object.values(SIGN_IN_FOLDER_OF)

// ADR-0001
export const keepsSecretInKeychain = (kind: AccountKind): boolean =>
  !accountKindFacts(kind).storesAPastedKeyItself

export const takesAnEndpoint = (kind: AccountKind): boolean =>
  accountKindFacts(kind).takesAnEndpoint

export const BACKEND_OF_SIGN_IN_FOLDER = Object.fromEntries(
  Object.entries(SIGN_IN_FOLDER_OF).map(([backend, kind]) => [kind, backend])
) as Record<SignInFolderKind, SignInBackend>

export type AccountStatus = 'ok' | 'expired' | 'unverified'

export const ACCOUNT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/

// PLATFORM§3
export function keychainNamespace(appName: string): string {
  return /^koloft-[a-z0-9-]+$/.test(appName) ? appName : 'koloft'
}

export function keychainService(appName: string, kind: AccountKind): string {
  return keychainNamespace(appName) + keychainServiceSuffix(kind)
}

export type GitPlatform = 'github' | 'ghes' | 'gitlab' | 'bitbucket' | 'azure' | 'gitea' | 'other'

export const GIT_PLATFORMS: readonly GitPlatform[] = [
  'github',
  'ghes',
  'gitlab',
  'bitbucket',
  'azure',
  'gitea',
  'other'
]

export function gitKeychainService(appName: string, host: string): string {
  return `${keychainNamespace(appName)}-git-${host.toLowerCase()}`
}

export function connectorKeychainService(appName: string, connectorId: string): string {
  return `${keychainNamespace(appName)}-connector-${connectorId.toLowerCase()}`
}

export interface GitAuthor {
  name: string
  email: string
}

export interface GitAccount {
  id: string
  platform: GitPlatform
  url: string
  host: string
  login: string
  author?: GitAuthor
  gcmNamespace?: string
  default: boolean
  status: AccountStatus
  expiredAt?: number
  addedAt: number
}

export type GitSshKeyState = 'unchecked' | 'not-taken' | 'works'

export interface GitRepoPick {
  repo: string
  account: string
  sshKey?: GitSshKeyState
  publicKeyOnMachine?: string
}

export type WorkspaceGitSsh =
  | { kind: 'https-refused'; sshOnly: boolean }
  | { kind: 'key'; publicKey: string; keysPage: string; notTakenYet: boolean }

export interface GitMachine {
  accounts: GitAccount[]
  picks: GitRepoPick[]
  dismissed: string[]
  leftoverKeys?: string[]
}

export interface GitAccountView extends GitAccount {
  usedBy: string[]
  checkError?: 'offline'
  machine?: string
}

export type GitLoginProgress =
  | { phase: 'checking' }
  | { phase: 'code'; code: string; url: string }
  | { phase: 'browser'; url?: string }
  | { phase: 'saved'; login: string }
  | { phase: 'failed'; message: string }

export type GitLoginStart =
  | { ok: true }
  | { ok: false; error: 'no-sandbox' | 'no-gh' | 'no-gcm' | 'busy' | 'bad-url' }
  | { ok: false; error: 'machine'; message: string }

export interface GitTokenAdd {
  platform: GitPlatform
  url: string
  token: string
  username?: string
  machine?: string
  again?: string
}

export type GitTokenAddResult =
  | { ok: true; login: string }
  | {
      ok: false
      error: 'rejected' | 'offline' | 'failed' | 'missing-scope' | 'bad-url'
      scope?: string
    }
  | { ok: false; error: 'machine' | 'other-account'; message: string }

export type GitAccountRemoveResult = { ok: true } | { ok: false; problem: string }

export type GitClueReason = 'url-user' | 'config-user' | 'gh-user' | 'ssh-greeting' | 'commit-email'

export type GitAccountSuggestion =
  | { kind: 'off' }
  | { kind: 'none'; host: string }
  | {
      kind: 'use' | 'add' | 'cannot-push' | 'hint'
      host: string
      login: string
      reason: GitClueReason
    }
  | { kind: 'only-one-can-push' | 'default-can-push'; host: string; login: string }
  | { kind: 'org-blocked'; host: string; login: string; org: string; sso?: true }

export interface WorkspaceGitAccount {
  id: string
  login: string
  host: string
  platform: GitPlatform
  author?: GitAuthor
  status: AccountStatus
  sharedWith: string[]
  pushBlockedByOrg?: string
  pushNeedsSso?: true
  ssh?: WorkspaceGitSsh
}

export function keychainServiceSuffix(kind: AccountKind): string {
  return accountKindFacts(kind).keychainServiceSuffix
}

export interface AccountMeta {
  name: string
  kind: AccountKind
  enabled: boolean
  // CC§7
  fable: 'yes' | 'no' | 'unknown'
  status: AccountStatus
  addedAt: number
  fableCheckedAt?: number
  baseUrl?: string
  model?: string
}

export function isHttpUrl(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 300) return false
  if (!/^https?:\/\/[A-Za-z0-9._~:/?#@!$&*+,;=%-]+$/.test(v)) return false
  try {
    const u = new URL(v)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

const SHELL_EXPORT_SAFE_MODEL_ID_RE = /^[A-Za-z0-9._:@/\-[\]]{1,64}$/

export function sanitizeAccountList(raw: unknown): AccountMeta[] {
  if (!Array.isArray(raw)) return []
  const out: AccountMeta[] = []
  const seen = new Set<string>()
  for (const a of raw as Partial<AccountMeta>[]) {
    if (!a || typeof a.name !== 'string' || !ACCOUNT_NAME_RE.test(a.name)) continue
    if (!a.kind || !ACCOUNT_KINDS.includes(a.kind)) continue
    if (takesAnEndpoint(a.kind) && !isHttpUrl(a.baseUrl)) continue
    const key = `${a.kind}:${a.name.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      name: a.name,
      kind: a.kind,
      enabled: a.enabled !== false,
      fable: a.fable === 'yes' || a.fable === 'no' ? a.fable : 'unknown',
      status: a.status === 'expired' || a.status === 'unverified' ? a.status : 'ok',
      addedAt: typeof a.addedAt === 'number' ? a.addedAt : 0,
      ...(typeof a.fableCheckedAt === 'number' && Number.isFinite(a.fableCheckedAt)
        ? { fableCheckedAt: a.fableCheckedAt }
        : {}),
      ...(takesAnEndpoint(a.kind)
        ? {
            baseUrl: a.baseUrl,
            model:
              typeof a.model === 'string' && SHELL_EXPORT_SAFE_MODEL_ID_RE.test(a.model)
                ? a.model
                : undefined
          }
        : {})
    })
  }
  return out
}

// PLATFORM§27
export type ProbeErrorKind = 'expired' | 'network' | 'model-unavailable' | 'unknown'

export interface UsageSnapshot {
  u5: number
  u7: number
  uoi: number
  s5: string
  s7: string
  soi: string
  r5: number
  r7: number
  roi: number
  overage: string
  // CC§7
  has5h: boolean
  // CC§7
  hasOi: boolean
  at: number
}

// CODEX§15
export interface LimitWindow {
  minutes: number
  used: number
  resetsAt: number
}

export interface WindowLimits {
  windows: LimitWindow[]
  at: number
  reached?: boolean
  credits?: { unlimited: boolean; balance?: number }
  resets?: { available: number; firstExpiresAt?: number }
}

export interface QuotaBucket {
  id?: string
  label: string
  used: number
  resetsAt?: number
  minutes?: number
}

export interface AccountView extends AccountMeta {
  usage?: UsageSnapshot
  limits?: WindowLimits
  quota?: QuotaBucket[]
  quotaAt?: number
  probeError?: ProbeErrorKind
  whyNoProgram?: string
  apiKey?: true
}

export interface LoginProgress {
  phase: 'starting' | 'browser' | 'saved' | 'failed'
  name: string
  url?: string
  tail?: string
  tabId?: string
  cwd?: string
}

export interface SignInProgress {
  kind: AccountKind
  name: string
  again: boolean
  phase: 'starting' | 'browser' | 'inATab' | 'saved' | 'failed'
  url?: string
  tail?: string
  tab?: { tabId: string; cwd?: string }
}

export type SignInStart =
  | { ok: true; progress: SignInProgress }
  | { ok: false; error: 'invalid-name' | 'duplicate' | 'unknown' | 'keychain' }

export interface SignInNews {
  progress: SignInProgress | null
  heldFailure: SignInProgress | null
}

export interface SignInCommand {
  binary?: string
  env: Record<string, string>
  key?: { env: string; value: string }
  envThatWouldSignItInAsAnotherAccount: readonly string[]
  args?: string[]
}

export interface AccountAddResult {
  ok: boolean
  error?: 'invalid-name' | 'duplicate' | 'invalid-endpoint' | ProbeErrorKind
  account?: AccountView
}

export interface AppSettings {
  sessionMethods: SessionMethods
  fontFamily: string
  fontSize: number
  workbenchWidth: number
  filePaneWidth: number
  browserPaneWidth: number
  fileTreeHeight: number
  sidebarWidth: number
  sidebarHidden: boolean
  skipPermissions: boolean
  skipPermissionsAgreed: boolean
  accounts: AccountMeta[]
  notifyTurnDone: boolean
  notifyApproval: boolean
  notifyExited: boolean
  notifyApprovalSound: boolean
  dockBadge: boolean
  // CC§6
  statuslineBuiltin: boolean
  gitAutoFetch: boolean
  gitAutoPull: boolean
  agentTools: boolean
  pluginsOn: Record<string, boolean>
  notesHeight: number
  notesFolded: boolean
  keepAwake: boolean
  sessionsAskWhatIsNext: boolean
  worldClocks: string[]
  onboardingSeen: boolean
  assist: AssistSetting
  newProjectFolders: Record<string, string>
  movedWorkspaces: Record<string, string>
  hintsSeen: string[]
  hintsOff: boolean
  gitAccounts: GitAccount[]
  gitPicks: GitRepoPick[]
  gitSuggestionsDismissed: string[]
  gitMachines: Record<string, GitMachine>
  inbox: InboxSettings
  sessionDefaults: Record<string, SessionDefaults>
  sessionDefaultsRepositories: Record<string, string>
  projectSettingsAnswers: ProjectSettingsAnswers
  koloftPicks: Partial<Record<BackendId, OwnPick>>
  everyWorkspaceInstructions: InstructionsVersion[]
}

export type Settings = AppSettings & AgentSettingValues & PluginSettingValues

export interface OwnPick {
  model?: string
  effort?: CronEffort
}

export interface SessionDefaults {
  picks: Partial<Record<BackendId, OwnPick>>
  instructions?: InstructionsVersion[]
  leavesOutEveryWorkspace?: true
}

export type SessionDefaultsDraft = Omit<SessionDefaults, 'instructions'> & {
  instructions: string
  instructionsOpened: string
}

export type SessionDefaultsRead =
  { ok: true; defaults: SessionDefaults } | { ok: false; error: string }

export type AssistRowId = string

export interface AssistPick {
  backend: BackendId
  model?: string
  effort?: CronEffort
}

export interface AssistSetting {
  butler?: AssistPick
}

export type { ButlerSession, ButlerSetting } from '@plugins/butler/shared/types'
export { DEFAULT_BUTLER_NAME } from '@plugins/butler/shared/types'
export type {
  ConductorSaveResult,
  DiscordChannel,
  DiscordGuild,
  DiscordPhase,
  DiscordSettings,
  DiscordStatus,
  DiscordUser,
  SessionRoom
} from '@plugins/discord/shared/types'
export { DISCORD_OFF } from '@plugins/discord/shared/types'

export type ConductorOpenResult = { ok: true; tabId: string } | { ok: false; error: string }

export interface PaletteRequest {
  words: string
  pictures: string[]
  backend: BackendId
  title?: string
  about?: string
  at?: string
}

export const CORE_HINT_IDS = ['workbench', 'approval', 'agent-web', 'worktree'] as const
export type HintId = (typeof CORE_HINT_IDS)[number]

export const WORLD_CLOCK_MAX = 3

export const SIDEBAR_MIN = 240

export const APP_DEFAULT_SETTINGS: AppSettings = {
  sessionMethods: {
    defaultBackend: AGENT_PICKED_ON_FIRST_OPEN,
    enabled: ofEachAgent(() => true)
  },
  fontFamily:
    '"JetBrainsMono Nerd Font", "MesloLGS NF", "FiraCode Nerd Font", Menlo, Monaco, monospace',
  fontSize: 13,
  workbenchWidth: 560,
  filePaneWidth: 560,
  browserPaneWidth: 560,
  fileTreeHeight: 260,
  sidebarWidth: 280,
  sidebarHidden: false,
  skipPermissions: true,
  skipPermissionsAgreed: false,
  accounts: [],
  notifyTurnDone: true,
  notifyApproval: true,
  notifyExited: true,
  notifyApprovalSound: false,
  dockBadge: true,
  statuslineBuiltin: true,
  gitAutoFetch: true,
  gitAutoPull: false,
  agentTools: true,
  pluginsOn: {},
  notesHeight: 260,
  notesFolded: false,
  keepAwake: true,
  sessionsAskWhatIsNext: true,
  worldClocks: [],
  onboardingSeen: false,
  assist: {},
  newProjectFolders: {},
  movedWorkspaces: {},
  hintsSeen: [],
  hintsOff: false,
  gitAccounts: [],
  gitPicks: [],
  gitSuggestionsDismissed: [],
  gitMachines: {},
  inbox: DEFAULT_INBOX_SETTINGS,
  sessionDefaults: {},
  sessionDefaultsRepositories: {},
  projectSettingsAnswers: {},
  koloftPicks: {},
  everyWorkspaceInstructions: []
}

export type BackendId = AgentId
export type HostId = 'local' | 'ssh'

export interface UsageRecord extends TokenCounts {
  sessionId: string
  day: string
  model: string
  surchargeUsd: number
}

export interface UsageRow extends UsageRecord {
  backend: BackendId
  workspace: string
}

export interface UsageRead {
  rows: UsageRow[]
  titles: Record<string, string>
  reading: boolean
}
export interface SessionMethods {
  defaultBackend: BackendId
  enabled: Record<BackendId, boolean>
}
export type TabKind = 'shell' | BackendId

export interface ScreenSize {
  cols: number
  rows: number
}

export interface BackendAvailability {
  id: BackendId
  available: boolean
  reason?: string
  version?: string
  verified?: boolean
  isKoloftsCopy?: boolean
}

export type LaunchPermission = 'default' | 'acceptEdits' | 'bypass'

export interface CreateTabOptions {
  tabId?: string
  worktreeResourceId?: string
  kind: TabKind
  cwd?: string
  cols?: number
  rows?: number
  resumeSessionId?: string
  // CC§3
  worktree?: string
  anyFreeWorktreeName?: boolean
  permission?: LaunchPermission
  model?: string
  effort?: CronEffort
  modelOnAccounts?: ModelOnAccounts
  firstPrompt?: string
  besideFirstPrompt?: string
  name?: string
  // ADR-0026
  scheduled?: boolean
  util?: boolean
  ownerTabId?: string
  role?: string
  ownerText?: string
  ownerWords?: string
  conductor?: boolean
  quietTurnEnds?: boolean
  agentStartedUnder?: string
  trustFolder?: boolean
  startedFor?: string
  picksUpFrom?: string
  byHand?: boolean
}

export type ModelOnAccounts = Record<string, string>

export interface MachineState {
  critical: boolean
  slowed: string[]
  memory: Record<string, number>
}

export type CreateTabResult =
  | {
      ok: true
      id: string
      sessionId?: string
      cwd: string
      worktree?: string
    }
  | { ok: false; code: 'invalid-args' }

export type TabCreateAnswer =
  | CreateTabResult
  | { ok: false; code: 'model'; notice: LaunchNotice }
  | { ok: false; code: 'called-off' }

export type SkipAsksAnswer = 'skip' | 'ask'

export const START_CALLED_OFF = 'called off'

export interface AdoptableTab {
  id: string
  kind: TabKind
  cwd: string
  sessionId?: string
  resumeSessionId?: string
  title?: string
  asleep?: true
}

export interface ShellTabBack {
  id: string
  ownerTabId: string
  cwd: string
  title?: string
}

export interface TabInventoryReply {
  tabs: AdoptableTab[]
  shells: ShellTabBack[]
  activeTabBeforeReload: string | null
}

export type PreviewKind = 'markdown' | 'image' | 'pdf'

export type FileAccess = 'read' | 'wrote'

export interface PreviewItem {
  kind?: PreviewKind
  src: string
  label: string
  access?: FileAccess
  added?: number
  removed?: number
  wroteAt?: number
  onlyInHistory?: true
}

export type GitFileStatus = 'modified' | 'added' | 'deleted' | 'untracked' | 'renamed' | 'conflict'

export type GitStatusMap = Record<string, GitFileStatus>

export type GitNumstatMap = Record<string, { added: number; removed: number }>

export type BaseChoice = 'merge-base' | 'head'

export type GitHead = { branch: string } | { detached: true }

export interface GitChanges {
  base: string | null
  head: GitHead | null
  status: GitStatusMap
  numstat: GitNumstatMap
  missing: boolean
}

export const HIDDEN_BY_DEFAULT_NAMES: ReadonlySet<string> = new Set(['node_modules', '.git'])

export interface DirEntry {
  name: string
  path: string
  isDir: boolean
  ignored?: boolean
}

export interface DirChanges {
  listsChanged: string[]
  replacedTrees: string[]
}

export type DirChangeListener = (root: string, changes?: DirChanges) => void

// PLATFORM§3
export interface EditFingerprint {
  mtimeMs: number
  size: number
}

export interface EditOpenResult {
  text: string
  mtimeMs: number
  size: number
  eol: 'lf' | 'crlf'
  readOnly: null | 'notUtf8' | 'mixedEol' | 'noPerm' | 'dirNotWritable'
}

export type EditWriteResult =
  | { ok: true; mtimeMs: number; size: number }
  | {
      ok: false
      code: 'stale'
      mtimeMs: number
      size: number
      text: string | null
    }

export interface EditCreateResult {
  path: string
  mtimeMs: number
  size: number
}

export interface SearchHit {
  name: string
  path: string
  rel: string
  ignored?: boolean
}

export interface ContentHit {
  path: string
  rel: string
  line: number
  text: string
}

export type AttentionKind = 'turn-done' | 'turn-failed' | 'approval' | 'exited'

export interface AttentionSubject {
  title?: string
  sessionId?: string
  asked?: string
  questionInFull?: string
  planInFull?: string
  error?: string
}

export type SecretAskShape =
  | { kind: 'sudo'; command: string; prompt: string }
  | { kind: 'page' | 'tap'; guestId: number; url: string; label: string }
  | { kind: 'url'; signIn: string }

export type SecretAskView = SecretAskShape & { id: string; tabId: string }

export interface AttentionEvent extends AttentionSubject {
  tabId: string
  kind: AttentionKind
  at: number
  seen?: boolean
  wasAsking?: boolean
  stoppedByRestart?: boolean
  questionOfANudge?: boolean
}

export function asksTheOwner(e: Pick<AttentionEvent, 'kind' | 'wasAsking'>): boolean {
  return e.kind === 'approval' || !!e.wasAsking
}

export function isUnseenNews(e: Pick<AttentionEvent, 'kind' | 'wasAsking' | 'seen'>): boolean {
  return !asksTheOwner(e) && !e.seen
}

export function sessionsAskingTheOwner<E extends AttentionEvent>(pending: readonly E[]): E[] {
  const asking = new Map<string, E>()
  for (const e of [...pending].sort((a, b) => a.at - b.at)) {
    const session = e.sessionId || e.tabId
    if (asksTheOwner(e) && !asking.has(session)) asking.set(session, e)
  }
  return [...asking.values()]
}

export function isAFinishedTurn(e: Pick<AttentionEvent, 'kind' | 'wasAsking'>): boolean {
  return e.kind === 'turn-done' && !e.wasAsking
}

export interface OsOutletsSeenByTests {
  notifications: { title: string; body: string }[]
  inNotificationCenter: { title: string; body: string }[]
  dockBadge: string
  windowHidden: boolean
}

export const ATTENTION_REASON: Record<AttentionKind, string> = {
  'turn-done': 'turn done — your move',
  'turn-failed': 'turn failed',
  approval: 'waiting for your approval',
  exited: 'session exited unexpectedly'
}

export const ASKED_BEFORE_IT_STOPPED_REASON = 'was asking you when it stopped'

export const MODEL_AT_CAPACITY = 'The model is at capacity, you can pick another one'

export function attentionReason(e: Pick<AttentionEvent, 'kind' | 'wasAsking' | 'error'>): string {
  if (e.wasAsking) return ASKED_BEFORE_IT_STOPPED_REASON
  if (e.kind === 'turn-failed') {
    const why = turnErrorLine(e.error)
    return why ? `${ATTENTION_REASON['turn-failed']}: ${why}` : ATTENTION_REASON['turn-failed']
  }
  return ATTENTION_REASON[e.kind]
}

export interface FlowStats {
  tabId: string
  sentUnits: number
  ackedUnits: number
  blocked: boolean
  paused: boolean
  inflight: number
  attached: boolean
}

// CC§8
export type SessionStatus = 'working' | 'waiting' | 'approval' | 'idle'

export interface LeftoverProcess {
  pid: number
  command: string
}

export interface ListeningPort {
  port: number
  pid: number
  process: string
}

export interface BackgroundItem {
  id: string
  kind: 'agent' | 'command' | 'server' | 'monitor' | 'teammate' | 'waiter'
  label: string
  state: 'working' | 'waiting' | 'unknown'
  ageMs?: number
  quietMs?: number
  stoppable?: boolean
  ofALeftConversation?: boolean
  letsTheSessionSleep?: boolean
  finished?: boolean
}

export type WorkInHand = 'working' | 'approval' | 'background'

export interface QuitQuestion {
  sessions: { title: string; work: WorkInHand }[]
  terminals: string[]
  stopEitherWay: string[]
  remoteSessionsOpen: boolean
  someNotBackYet: boolean
}

export interface SessionUsage {
  inTok: number
  outTok: number
  cacheWriteTok: number
  cacheWrite1hTok?: number
  cacheReadTok: number
  costUsd?: number
  todayCostUsd?: number
  todayDayKey?: string
  model?: string
  ctxTokens?: number
  ctxPct?: number
}

export const PLACEHOLDER_TITLES = ofEachAgent((id) => `${agentManifest(id).name} session`)

const PLACEHOLDER_TITLE_SET = new Set<string>(Object.values(PLACEHOLDER_TITLES))

export function isPlaceholderSessionTitle(title: string | undefined): boolean {
  return !!title && PLACEHOLDER_TITLE_SET.has(title)
}

export const PENDING_SESSION_TITLE = 'Starting…'

export interface SessionSource {
  backendId: BackendId
  host: HostId
}

export interface BackendSessionInfo {
  background?: BackgroundItem[]
  nativeSessionId?: string
  tabId: string
  sessionId: string
  title: string
  cwd: string
  treeRoot: string
  worktree?: string
  // CC§1
  relocated?: boolean
  details?: {
    observation?: 'live' | 'degraded'
  }
  files?: PreviewItem[]
  lastTouched?: string
  lastWritten?: string
  liveWrites?: number
  lastAction?: string
  asksInTheBrowser?: string
  modelBusy?: boolean
  account?: string
  pickedAccount?: string
  pickedAccountKind?: AccountKind
  ownPick?: OwnPick
  // CC§2
  scratchpadDir?: string
  alive: boolean
  // ADR-0025
  remote?: { host: string }
  runsOnWithoutKoloft?: boolean
  runsOnWithNoTab?: boolean
  status?: SessionStatus
  unseen?: UnseenTurn[]
  usage?: SessionUsage
  updatedAt: number
}

export interface UnseenTurn {
  sessionId: string
  title: string
  status: 'working' | 'approval'
}

export function unseenTurnOf(
  sessions: readonly Pick<BackendSessionInfo, 'unseen'>[],
  sessionId: string
): UnseenTurn | undefined {
  for (const s of sessions)
    for (const turn of s.unseen ?? []) if (turn.sessionId === sessionId) return turn
  return undefined
}

export interface InBackground {
  status: 'working' | 'approval' | 'waiting'
  asks?: string
}

export interface DocVerdict {
  show: boolean
  at: number
}

export interface WorkspaceClaim {
  by: string
  shownAs: string
}

export interface FolderClaim extends WorkspaceClaim {
  path: string
}

export interface SessionInfo extends BackendSessionInfo, SessionSource {
  overseer?: boolean
  turnOver?: boolean
  asking?: string
  docVerdicts?: Record<string, DocVerdict>
}

export const PLAN_READY = 'Plan ready: implement it?'

export interface ReleaseNotes {
  version: string
  notes: string
}

export interface FolderUse {
  sessions: number
  mtime: number
}

export interface DiscoveredFolder extends FolderUse {
  path: string
  agents: Partial<Record<BackendId, FolderUse>>
}

export interface UpdateCheckResult {
  status: 'available' | 'current' | 'restart-required'
  current: string
  latest?: string
  installed?: string
  releases?: ReleaseNotes[]
  omittedReleases?: number
  htmlUrl?: string
}

export interface UpdateProgress {
  percent: number
  transferred: number
  total: number
}

export interface OpenRequest {
  tabId: string
  path: string
  source: 'agent' | 'user'
  view?: ArtifactView
}

export interface BrowserOpenRequest {
  tabId: string
  url: string
  source: 'agent' | 'user'
  osFallback?: string
  popup?: number
}

export type PopupShown = 'in-its-tab' | 'under-something' | 'off-screen'

export interface PopupState {
  url: string
  loading: boolean
  canBack: boolean
  canForward: boolean
  opener: number
}

export interface PopupEvent {
  guestId: number
  type: string
  detail: object
  state: PopupState
}

export const BROWSER_PARTITION = 'persist:koloft-browser'

export const CHROME_WEB_STORE_URL = 'https://chromewebstore.google.com/'

export interface GithubInfo {
  repoUrl: string
  pullsUrl: string
  branch: string | null
  pr: number | null
  pending: boolean
  failed: boolean
  canPush: boolean
}

export type GithubTarget = 'repo' | 'issues' | 'pulls' | 'pr' | 'compare'

export type PrCheckBucket = 'pass' | 'fail' | 'pending' | 'skipping' | 'cancel'

export interface PrCheck {
  name: string
  bucket: PrCheckBucket
  link: string
  workflow: string
}

export type PrChecks =
  { state: 'ok'; checks: PrCheck[] } | { state: 'no-gh' | 'signed-out' | 'no-pr' | 'failed' }

export type GitStepResult = { ok: true } | { ok: false; reason: string }

export interface GitReadiness {
  head: GitHead
  commitable: boolean
  pushRemote: string | null
}

export interface GithubItem {
  kind: 'issue' | 'pr'
  number: number
  title: string
  url: string
  updatedAt: string
  branch?: string
}

export type GithubOpenItems =
  | { state: 'no-repo' | 'no-gh' | 'signed-out' | 'failed' }
  | { state: 'items'; repo: string; issues: GithubItem[]; prs: GithubItem[] }

export type PrWorktreeResult = { ok: true; dir: string } | { ok: false; reason: string }

// PLATFORM§15
export interface ExtensionInfo {
  id: string
  name: string
  version: string
  enabled: boolean
}

export interface ExtensionPopupAnchor {
  x: number
  y: number
  width: number
  height: number
}

export interface ExtensionPermissionRequest {
  kind: 'permission' | 'install'
  id: string
  name: string
  version?: string
  permissions: string[]
  origins: string[]
}

export interface BrowserDownload {
  name: string
  path: string
}

export interface BrowserPermissionAsk {
  id: string
  origin: string
  permission: string
  guestId: number
}

export interface BrowserPageFullscreen {
  guestId: number
  on: boolean
}

export interface PageSpot {
  right: number
  bottom: number
}

export interface PageSelection {
  guestId: number
  end: PageSpot | null
}

export interface PageWords {
  said: string
  words: string
  around: { before: string; after: string } | null
}

export interface BrowserPermissionRefusal {
  origin: string
  permission: string
  guestId: number
}

export type BrowserDownloadEvent =
  | { id: string; kind: 'started'; name: string; total: number }
  | { id: string; kind: 'progress'; received: number }
  | { id: string; kind: 'retrying' }
  | { id: string; kind: 'done'; state: 'completed' | 'cancelled' | 'interrupted'; path?: string }

export interface BrowserAudioState {
  guestId: number
  audible: boolean
  muted: boolean
}

export interface BrowserAuthChallenge {
  id: string
  kind: 'auth'
  origin: string
  realm: string
  guestId: number
  overlay: boolean
  onPage: boolean
}

export interface BrowserJsDialog {
  id: string
  kind: 'alert' | 'confirm' | 'prompt'
  origin: string
  message: string
  defaultValue: string
  guestId: number
  overlay: boolean
  onPage: boolean
}

export interface BrowserStripTarget {
  targetId: string
  url: string
  title: string
  guestId: number | null
}

export interface BrowserCdpOp {
  opId: string
  kind: 'mount' | 'create' | 'close' | 'stage' | 'report'
  sessionId: string
  targetId?: string
  url?: string
  popup?: number
}

export interface BrowserCdpOpResult {
  opId: string
  ok: boolean
  targetId?: string
  guestId?: number
  error?: string
}

export interface BrowserCdpAttached {
  sessionId: string
  targetIds: string[]
}

export interface BrowserPagesInUse {
  guestIds: number[]
  owners: string[]
  windowOnScreen: boolean
}

export interface BrowserOverlayOpen {
  url: string
  presentation: 'now' | 'background'
}

export interface BrowserDialogAnswer {
  ok: boolean
  value?: string
  username?: string
  password?: string
}

export type BrowserCommand =
  | 'toggle-browser'
  | 'browser-new-tab'
  | 'browser-close-tab'
  | 'browser-focus-address'
  | 'browser-back'
  | 'browser-forward'
  | 'browser-reload'
  | 'browser-zoom-in'
  | 'browser-zoom-out'
  | 'browser-zoom-reset'
  | 'browser-devtools'
  | 'toggle-focus-mode'

export type WorkbenchShortcut = 'cycle-next' | 'cycle-prev'

export type WindowCommand =
  'window-devtools' | 'window-zoom-in' | 'window-zoom-out' | 'window-zoom-reset'

export interface TerminalData {
  id: string
  data: string
}

export interface TerminalExit {
  id: string
  exitCode: number
  signal?: number
  unexpected?: true
  hostStopped?: true
  accountIssue?: string
}

export interface UnexpectedExitScreen {
  id: string
  lines: string[]
}

export function exitedAbnormally(exit: Pick<TerminalExit, 'exitCode' | 'signal'>): boolean {
  // PLATFORM§29
  return exit.exitCode !== 0 || !!exit.signal
}

const SIGHUP = 1
const SIGQUIT = 3
const SIGKILL = 9
const SIGTERM = 15
const SENT_BY_ANOTHER_PROGRAM: ReadonlySet<number> = new Set([SIGHUP, SIGQUIT, SIGKILL, SIGTERM])
const A_SHELL_ADDS_TO_A_SIGNAL = 128

export function endedFromOutside(
  unexpectedExit: Pick<TerminalExit, 'exitCode' | 'signal' | 'hostStopped'>
): boolean {
  const { exitCode, signal, hostStopped } = unexpectedExit
  if (hostStopped) return false
  return (
    !exitedAbnormally(unexpectedExit) ||
    SENT_BY_ANOTHER_PROGRAM.has(signal || exitCode - A_SHELL_ADDS_TO_A_SIGNAL)
  )
}

export function endedRowNote(exit: Pick<TerminalExit, 'exitCode' | 'signal'>): string {
  if (!exitedAbnormally(exit)) return 'killed'
  return exit.signal ? `killed (signal ${exit.signal})` : `exited (code ${exit.exitCode})`
}

export interface TerminalProcessTitle {
  id: string
  name: string
}

export interface TerminalCwd {
  id: string
  cwd: string
}

export interface ScreenRequest {
  requestId: string
  tabId: string
}

export interface ScreenAnswer {
  requestId: string
  lines: string[] | null
  unwrapped?: string[]
  sizedToPane: boolean
}

export interface CoreApi {
  isDev: boolean
  domRenderer: boolean
  testMode: boolean
  home: string
  // PLATFORM§5
  app: {
    onQuitRequested(cb: (question?: QuitQuestion) => void): () => void
    approveQuit(sessionsRunOn?: boolean): void
    holdQuit(): void
    declineQuit(): void
    openLoginItems(): void
  }
  terminal: {
    create(opts: CreateTabOptions): Promise<TabCreateAnswer>
    write(id: string, data: string): void
    paste(id: string, text: string, typedAfter?: string): Promise<void>
    copy(text: string): void
    ack(id: string, utf16Units: number): void
    attach(id: string): void
    onScreen(id: string, onScreen: boolean): void
    flowStats(): Promise<FlowStats[]>
    resize(id: string, cols: number, rows: number, sessionScreen: boolean): void
    kill(id: string, restarting?: boolean): void
    onData(id: string, cb: (data: string) => void): () => void
    onExit(cb: (e: TerminalExit) => void): () => void
    onProcessTitle(cb: (t: TerminalProcessTitle) => void): () => void
    onCwd(cb: (c: TerminalCwd) => void): () => void
    onSpawned(cb: (t: SpawnedTab) => void): () => void
    onShellBack(cb: (shell: ShellTabBack) => void): () => void
    onScreenRequest(cb: (r: ScreenRequest) => void): () => void
    answerScreen(a: ScreenAnswer): void
    logUnexpectedExit(s: UnexpectedExitScreen): void
  }
  tabs: {
    list(): Promise<TabInventoryReply>
    moved(oldTabId: string, newTabId: string): void
    onKilledByMain(cb: (tabId: string) => void): () => void
    onSlept(cb: (tabId: string) => void): () => void
    onPromptBeforeBind(cb: (tabId: string, shown: boolean) => void): () => void
  }
  sessionScreenAtLoad: ScreenSize | null
  browserTabCap: number
  git: {
    commit(root: string, message: string): Promise<GitStepResult>
    push(root: string): Promise<GitStepResult>
    readiness(root: string): Promise<GitReadiness | null>
  }
  os: {
    open(path: string): void
    reveal(path: string): void
  }
  workspace: {
    pickFolder(): Promise<string | null>
    add(path: string): Promise<WorkspaceAddResult>
    remove(path: string): Promise<WorkspaceRemoveResult>
    removeConfirmed(path: string): Promise<void>
    move(path: string, before: string | null): Promise<void>
    historyRows(path: string, opts?: { quiet: boolean }): Promise<SessionRow[]>
    rows(): Promise<WorkspaceRows[]>
    onRows(cb: (rows: WorkspaceRows[]) => void): () => void
    fetchFreshness(path: string): Promise<WorkspaceFreshness | null>
    pull(path: string, expect: { branch: string; head: string }): Promise<WorkspacePullResult>
    discover(): Promise<DiscoveredFolder[]>
    pinRecent(paths: string[]): Promise<void>
    createProject(parent: string, name: string): Promise<ProjectCreateResult>
  }
  assist: {
    route(id: number, message: string): Promise<SessionRoute | null>
    nameWorktree(id: number, task: string): Promise<string | null>
    cancel(id: number): void
  }
  settings: {
    get(): Promise<Settings>
    set(patch: Partial<Settings>): Promise<Settings>
    onUpdate(cb: (s: Settings) => void): () => void
  }
  usage: {
    read(): Promise<UsageRead>
    onChanged(cb: (read: UsageRead) => void): () => void
  }
  models: {
    choices(backend: BackendId, waitForTheAccounts: boolean): Promise<ModelChoices>
  }
  accounts: {
    list(): Promise<AccountView[]>
    add(
      name: string,
      kind: AccountKind,
      secret: string,
      endpoint?: { baseUrl: string; model?: string }
    ): Promise<AccountAddResult>
    replaceKey(name: string, kind: AccountKind, key: string): Promise<AccountAddResult>
    remove(name: string, kind: AccountKind): Promise<boolean>
    toggle(name: string, kind: AccountKind, enabled: boolean): Promise<void>
    probe(recheck?: boolean): Promise<AccountView[]>
    act(kind: AccountKind, name: string, action: string): Promise<string>
    beginSignIn(kind: AccountKind, name: string, again?: boolean): Promise<SignInStart>
    heldSignInFailure(): Promise<SignInProgress | null>
    onSignInProgress(cb: (news: SignInNews) => void): () => void
    endSignIn(kind: AccountKind, name: string): void
    onUpdate(cb: (accounts: AccountView[]) => void): () => void
  }
  gitAccounts: {
    list(): Promise<GitAccountView[]>
    onUpdate(cb: (accounts: GitAccountView[]) => void): () => void
    loginStart(
      platform: GitPlatform,
      url: string,
      machine?: string,
      again?: string
    ): Promise<GitLoginStart>
    loginCancel(): void
    loginBrowser(): void
    onLoginProgress(cb: (p: GitLoginProgress) => void): () => void
    addToken(add: GitTokenAdd): Promise<GitTokenAddResult>
    remove(id: string, machine?: string, anyway?: boolean): Promise<GitAccountRemoveResult>
    makeDefault(id: string, machine?: string): Promise<void>
    check(): Promise<void>
    pick(wsPath: string, id: string | null): Promise<void>
    suggest(wsPath: string, network: boolean): Promise<GitAccountSuggestion>
    dismiss(wsPath: string): Promise<void>
    makeSshKey(wsPath: string): Promise<void>
    checkSshKey(wsPath: string): Promise<void>
  }
  // ADR-0006
  update: {
    version(): Promise<string>
    check(): Promise<UpdateCheckResult>
    download(): Promise<UpdateCheckResult | undefined>
    restart(): void
    openRelease(): void
    onProgress(cb: (p: UpdateProgress) => void): () => void
    offer(): Promise<UpdateCheckResult | null>
    onOffer(cb: (offer: UpdateCheckResult | null) => void): () => void
  }
  // PLATFORM§10
  windowFocus: {
    onChange(cb: (focused: boolean) => void): () => void
  }
  windowFullscreen: {
    get(): Promise<boolean>
    onChange(cb: (on: boolean) => void): () => void
  }
  shortcuts: {
    onNewTerminalTab(cb: () => void): () => void
    onFocusNotes(cb: () => void): () => void
    onNextWaitingSession(cb: () => void): () => void
    onToggleSidebar(cb: () => void): () => void
    onNewSession(cb: () => void): () => void
    onNewWorktreeSession(cb: () => void): () => void
    onCloseTab(cb: () => void): () => void
    onCloseSession(cb: () => void): () => void
    onFind(cb: () => void): () => void
    onCheckUpdate(cb: () => void): () => void
    onOpenSettings(cb: () => void): () => void
    onCommandPalette(cb: () => void): () => void
    onRestartSession(cb: () => void): () => void
    onAddWorkspace(cb: () => void): () => void
    onSave(cb: () => void): () => void
    onFindFiles(cb: () => void): () => void
    // PLATFORM§7
    onBrowserCommand(cb: (cmd: BrowserCommand) => void): () => void
    // PLATFORM§7
    onWorkbenchShortcut(cb: (cmd: WorkbenchShortcut) => void): () => void
    windowCommand(cmd: WindowCommand): void
  }
  webgl: {
    // PLATFORM§20
    onRepair(cb: () => void): () => void
  }
  toast: {
    onShow(cb: (text: string) => void): () => void
    onNotice(cb: (notice: Notice) => void): () => void
  }
  machine: {
    onState(cb: (s: MachineState) => void): () => void
    now(): Promise<MachineState | null>
    free(tabId: string): Promise<boolean>
  }
  palette: {
    savePicture(dataUrl: string): Promise<string | null>
  }
  skipAsks: {
    mayStart(agent: BackendId, folder: string): Promise<boolean>
    askedAbout(): Promise<BackendId | null>
    onQuestion(cb: (agent: BackendId | null) => void): () => void
    answer(answer: SkipAsksAnswer): void
    callOff(): void
  }
  writeAsks: {
    list(): Promise<WriteAskView[]>
    onAsks(cb: (asks: WriteAskView[]) => void): () => void
    answer(id: string, allowed: boolean): void
    dismiss(id: string): void
  }
  connectors: {
    list(): Promise<ConnectorsSnapshot>
    onUpdate(cb: (snapshot: ConnectorsSnapshot) => void): () => void
    remove(accountId: string): Promise<{ ok: boolean; problem?: string }>
    check(): Promise<void>
    assignAccount(
      workspace: string,
      connectorId: string,
      accountId: string,
      assigned: boolean
    ): Promise<boolean>
    assignNoAccount(workspace: string, connectorId: string): Promise<void>
    workspaceBindings(workspace: string): Promise<AccountIdsByConnector>
    startSetup(input: {
      connectorId: string
      mode: ConnectorSetupMode
      targetAccountId?: string
    }): Promise<ConnectorSetupStartResult>
    submitSecret(input: {
      connectorId: string
      mode: ConnectorSetupMode
      targetAccountId?: string
      rawSecret: string
      identity?: string
    }): Promise<ConnectorSecretSubmitResult>
    listSetupSessions(): Promise<ConnectorSetupMeta[]>
    onSetupSessions(cb: (sessions: ConnectorSetupMeta[]) => void): () => void
    listPasteAsks(): Promise<ConnectorPasteAskView[]>
    onPasteAsks(cb: (asks: ConnectorPasteAskView[]) => void): () => void
    submitPasteAsk(
      askId: string,
      rawSecret: string,
      identity?: string
    ): Promise<ConnectorSecretSubmitResult>
    cancelPasteAsk(askId: string): void
  }
}

export type Schedule =
  | { kind: 'daily'; at: string }
  | { kind: 'weekly'; days: number[]; at: string }
  | { kind: 'every'; n: number; unit: 'minutes' | 'hours' }
  | { kind: 'once'; date: string; at: string }
  | { kind: 'after'; n: number; unit: 'minutes' | 'hours' }

export type CronPermission = 'same' | 'acceptEdits' | 'skipAll'
export { CRON_EFFORTS, isCronEffort, type CronEffort } from './efforts'

export interface CronJob {
  id: string
  workspacePath: string
  name: string
  task: string
  schedule: Schedule
  backend?: string
  model?: string
  effort?: CronEffort
  permission: CronPermission
  autoClose?: true
  enabled: boolean
  createdAt: number
  waitFrom?: number
  timesCheckedUntil?: number
  leftTheList?: true
  history: HistoryLine[]
}

export type HistoryState =
  | 'closed'
  | 'slept'
  | 'slept-unfinished'
  | 'quit'
  | 'finished'
  | 'failed'
  | 'ended'
  | 'skipped'
  | 'missed'

export interface HistoryLine {
  dueAt: number
  manual?: true
  state: HistoryState
  count?: number
  until?: number
  worktree?: string
  note?: string
  sessionId?: string
  removed?: true
  kept?: string
  liveState?: 'running' | 'done' | 'failed'
  startingInTab?: string
  error?: string
  letTheNextRunGo?: true
  wasDone?: true
  sessionsItStartedOpen?: number
  runsStillWaiting?: number
}

export interface CronFile {
  version: 1
  jobs: CronJob[]
}

export type LiveState = 'launching' | 'running' | 'done' | 'failed'

export interface LiveRun {
  jobId: string
  tabId: string
  sessionId?: string
  worktree?: string
  state: LiveState
  startedAt: number
  dueAt: number
  manual?: true
  kept?: string
  error?: string
  closing?: 'soon' | 'after-background-work' | 'after-sessions-it-started' | 'after-parked-work'
  sessionsItStartedOpen?: number
  waitsOn?: string
  letTheNextRunGo?: true
  wasDone?: true
  note?: string
}

export interface CronState {
  jobs: CronJob[]
  live: LiveRun[]
  folders: Record<string, number>
  notes: Record<string, string>
}

export interface SkillSuggestion {
  name: string
  description?: string
  source: 'project' | 'home'
}

export interface SpawnedTab {
  id: string
  kind: BackendId
  cwd: string
  title: string
  jobId?: string
  sessionId?: string
  launch?: CreateTabOptions
}

export type CronSaveInput = Omit<
  CronJob,
  'history' | 'createdAt' | 'id' | 'waitFrom' | 'timesCheckedUntil'
> & {
  id?: string
}
export type CronSaveResult = { ok: true; job: CronJob } | { ok: false; errors: string[] }
export type CronRunNowResult =
  | { ok: true }
  | { ok: false; reason: 'skipped' | 'not-ready' | 'unknown-job' }
  | {
      ok: false
      reason: 'failed' | 'folder-missing' | 'no-account' | 'turned-off' | 'model' | 'unreachable'
      why: string
    }

export type AuxMode = 'preview' | 'browser' | null

export const DEFAULT_TERMINAL_TITLE = 'zsh'

export interface BrowserTabState {
  url: string
  title: string
}

export interface SessionBrowserState {
  tabs: BrowserTabState[]
}

export interface SessionAuxState {
  auxMode: AuxMode
  browser?: SessionBrowserState
}

export type WorkbenchTabKind = 'files' | 'web' | 'file' | 'terminal'

export type ArtifactView = 'render' | 'diff' | 'source'

export interface PersistedTab {
  kind: Exclude<WorkbenchTabKind, 'files' | 'terminal'>
  title: string
  url?: string
  path?: string
  view?: ArtifactView
  openedByAgent?: true
}

export interface SessionWorkbenchState {
  open: boolean
  tabs: PersistedTab[]
}

export interface LayoutV2 {
  version: 2
  workspaces: { path: string }[]
  aux: {
    defaultMode: AuxMode
  }
  sessions: Record<string, SessionAuxState>
}

export interface LayoutV4 {
  version: 4
  workspaces: { path: string }[]
  workbench: {
    defaultOpen: boolean
  }
  sessions: Record<string, SessionWorkbenchState>
}

export type LayoutV3 = Omit<LayoutV4, 'version'> & { version: 3 }

export type LayoutV5 = Omit<LayoutV4, 'version'> & { version: 5; members: string[] }

export type LayoutV6 = Omit<LayoutV5, 'version' | 'sessions'> & {
  version: 6
  panels: LayoutV5['sessions']
  resident?: string[]
  workspacePanels?: Record<string, SessionWorkbenchState>
}

// CC§2
export interface WorktreeStateMeta {
  originalCwd: string
  worktreePath: string
  worktreeName: string
  worktreeBranch: string
  originalHeadCommit: string
}

export interface BackendSessionRow {
  nativeSessionId?: string
  createdAt?: number
  id: string
  title: string
  untitled?: true
  // CC§2
  worktree: string
  cwd: string
  running: boolean
  invalidCwd: boolean
  mtime: number
  pending?: boolean
  worktreeState?: WorktreeStateMeta
  revealDir?: string
}

export interface SessionRow extends BackendSessionRow, SessionSource {
  resident?: boolean
  parentId?: string
  wayUp?: string[]
  inBackground?: InBackground
}

export interface SearchSnippet {
  before: string
  match: string
  after: string
}

export interface SessionSearchHit {
  row: SessionRow
  workspacePath: string
  snippet?: SearchSnippet
}

export interface SessionSearchHits {
  searchId: number
  hits: SessionSearchHit[]
  onlyMachinesLeft: boolean
  done: boolean
}

export interface WorkspaceFreshness {
  state: 'ok' | 'none' | 'error'
  behind: number
  ahead: number
  branch: string
  head: string
  defRef: string
  onDefault: boolean
  dirty: boolean
  linked: boolean
  hasSubmodules: boolean
  fetchedAt: number | null
  lastAttemptAt: number | null
}

export interface WorkspacePullSummary {
  count: number
  from: string
  to: string
}

export type WorkspacePullResult =
  { ok: true; summary: WorkspacePullSummary } | { ok: false; reason: string }

export interface McpServer {
  name: string
  backend: BackendId
  onlyIn?: string
}

export interface WorkspaceRows {
  workspace: {
    path: string
    missing: boolean
    isGit: boolean
    hasHistory: boolean
    freshness?: WorkspaceFreshness
    plugins?: Readonly<Record<string, unknown>>
    gitAccount?: WorkspaceGitAccount
    gitPickable?: boolean
    answeredAboutItsSettings?: boolean
    remote?: { host: string; path: string; connected: boolean; problem?: string }
    claim?: WorkspaceClaim
  }
  rows: SessionRow[]
  waysUpOfEndedTabs?: Record<string, string[] | undefined>
}

export interface WorktreeInfo {
  recoveryResourceId?: string
  recoveryBackend?: BackendId
  name: string
  dir: string
  branch?: string
}

export type WorkspaceAddResult =
  | { code: 'added'; path: string }
  | { code: 'exists'; path: string }
  | { code: 'rejected-worktree' }
  | { code: 'not-found' }

export type ProjectCreateResult = { ok: true; path: string } | { ok: false; reason: string }

export interface WorkspaceRemoveResult {
  running: number
  jobs: number
  removed: boolean
}

export interface SessionResumeRequest {
  sessionId: string
  cwd: string
  cols?: number
  rows?: number
  // CC§3
  mode?: 'direct' | 'rebuild' | 'renamed' | 'main'
  worktree?: string
  rebuild?: { worktreePath: string; branch: string; baseRef: string }
  role?: string
  conductor?: boolean
  quietTurnEnds?: boolean
  permission?: LaunchPermission
  trustFolder?: boolean
  model?: string
  effort?: CronEffort
  firstPrompt?: string
  byHand?: boolean
  agentStartedUnder?: string
}

export const UNREACHABLE_NOTICE =
  "This session's machine cannot be reached — try again once it is back."

export const CONNECTION_FULL_NOTICE =
  'Too many tabs share one connection to this machine (its sshd MaxSessions) — close some, or raise MaxSessions there'

export type ResumeFailure = 'cwd-missing' | 'invalid-args' | 'rebuild-failed' | 'called-off'

export type SessionResumeResult =
  | { ok: true; id: string; cwd: string; kind?: TabKind; movedTo?: string }
  | { ok: false; code: ResumeFailure; reason?: string }
  | { ok: false; code: 'backend'; message: string; outOfReach?: true }

export type ResumePlan =
  | { action: 'direct'; cwd: string }
  | {
      action: 'rebuild'
      worktreeName: string
      worktreePath: string
      branch: string
      baseRef: string
      resumeCwd: string
    }
  | {
      action: 'dialog'
      worktreePath: string
      worktreeName: string
      occupiedBy: string
      resumeCwd: string
      renamedName?: string
    }
  | {
      action: 'unavailable'
      reason:
        | 'no-cwd'
        | 'not-found'
        | 'running'
        | 'unreachable'
        | 'connection-full'
        | 'sign-in-first'
        | 'agent-not-loaded'
    }
