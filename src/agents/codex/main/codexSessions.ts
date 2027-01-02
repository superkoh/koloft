import fs from 'fs'
import os from 'os'
import path from 'path'
import readline from 'readline'
import { randomUUID } from 'crypto'
import { spawn } from 'child_process'
import {
  isPlaceholderSessionTitle,
  PLACEHOLDER_TITLES,
  type BackendSessionInfo,
  type BackendSessionRow,
  type CreateTabOptions,
  type LaunchPermission,
  type ModelOnAccounts,
  type OwnPick,
  type UnseenTurn
} from '@shared/types'
import { CODEX_RESET_OUTCOMES, type CodexResetOutcome } from '../shared/savedResets'
import { barePath, keyedOn, parseRemoteKey, type RemoteKey } from '@shared/remoteKey'
import { MAX_READ_TURNS, type Turn, type TurnInOrder, type TurnLog } from '@shared/turns'
import type { TranscriptPlaces } from '@core/transcriptPlaces'
import { nonEmptyString, record } from '@core/unknownValue'
import { sleep } from '@core/sleep'
import {
  A_QUIT_ENDS_EVERYTHING,
  type TabTakenBack,
  type WhatAQuitEndsToo
} from '@core/agent/sessionBackends'
import type { OpenShim } from '../../../main/openShimScript'
import {
  listeningToItsThread,
  screenKeyThatReconnects,
  screenThatEndsItsServer,
  ENTER
} from './codexListening'
import { errorText } from '@core/errorText'
import {
  CodexObservation,
  SENT_AGAIN,
  agentPathOf,
  codexTurns,
  userThread,
  type CodexEvent,
  type CodexThread,
  type ThreadOpened
} from './codexObservation'
import { linesOfKoloftsOwnWords } from './codexMessages'
import { wentThroughKoloft } from '../../kit/main/messageIds'
import {
  CodexRefused,
  CodexRpc,
  codexEnvironment,
  createCodexTransport,
  DEFAULT_MAX_FRAME,
  exitedWith,
  SERVER_PID_FILE,
  type CodexProcessOptions,
  type BeforeAThreadOpens,
  type CodexTransport,
  type CodexTransportOptions,
  type KeptServer
} from './codexTransport'
import {
  codexLaunchLine,
  codexTabScript,
  HELD_FOLDER,
  CODEX_THERE_BEFORE_THE_OWNERS_CONFIG_IS_READ,
  NO_CODEX_CONFIG_THERE,
  HAS_CODEX_HOME_CMD,
  NO_CODEX_HOME_EXIT,
  appServerWhereACodexHomeIsCmd,
  READS_WITHOUT_HOLDING_CMD,
  machineAppServerCmd,
  MachineCodexUpstream,
  proxyCmd,
  serverOfThreadCmd,
  noteThreadBesideTheServerCmd,
  startTheTabServerAgainCmd,
  THE_SERVER_STILL_RUNS_EXIT,
  realDirAndConfigCmd,
  stopCodexServerCmd,
  stopCodexServerNobodyKeepsCmd,
  sweepCodexServersCmd,
  type CodexTabSpec,
  type LoginParams,
  type MachineLogin,
  type MachineUpstreamOptions,
  type NewThreadsRunWith,
  renewStandingScript
} from './codexMachine'
import { codexUsageFolders } from './codexMirror'
import type { MirrorFolder } from '@core/agent/mirrorFolders'
import { assertSafeNames, writeTabPassFile } from '../../../main/remote/launch'
import {
  needsSignIn,
  problemOf,
  sshLinkBroke,
  WantsSignIn,
  type BytesResult
} from '../../../main/remote/ssh'
import { noAnswerFrom, whyNoAnswer, type MachineDidNotAnswer } from '../../../main/resumePlan'
import type { Machine } from '../../../main/host/machine'
import { readProjectDocs, theProjectIsHeldBack, withTheProjectHeldBack } from './codexProjectDocs'
import { REMOTE_HOOK_DIR } from '../../../main/remote/paths'
import { THIS_MAC } from '../../../main/sessionWorktrees'
import {
  AN_ACCOUNT_THAT_CANNOT_BE_READ_COUNTS_AS,
  CODEX_ASKS_AND_WAITS,
  commandsKeepKoloftsVariables,
  developerInstructions,
  hookOverrides,
  EVERY_KEY_SHOWS_AT_ONCE,
  launchChoiceArgs,
  CODEX_SETTLED_THE_PROJECT_ITSELF,
  limitsWithoutTheProject,
  namesLimits,
  machineUsersOwnCodexFolder,
  NO_UPDATE_NOTICE_AT_START,
  permissionConfig,
  permissionsWithNonePicked,
  withItsProfileAsTheSandbox,
  playwrightCacheRootOverride,
  projectSettings,
  playwrightMcpOverrides,
  SANDBOX_NETWORK,
  STATUS_LINE_CONFIG,
  TUI_FEATURES,
  trustedInPlace,
  whoApproves,
  whoThePersonLetsApprove,
  type KoloftHook,
  type ProjectSettings
} from './codexLaunchConfig'
import {
  configWithoutTheProject,
  withTheSandboxOfTheNearestFile,
  couldNotReadTheProject,
  couldNotSetTheLimits,
  couldNotTellThatItIsHeldBack,
  READ_ONCE_SIGNED_IN,
  writableFoldersNamedIn,
  foldersToHold,
  heldInARequest,
  heldOverride,
  hasFullAccess,
  isAPickNeverToAsk,
  namesNeverToAsk,
  limitsNamedIn,
  limitsNamedOverItsServers,
  limitsOfANewThread,
  namedLimits,
  namesThePick,
  runsUnasked,
  saysItAsks,
  type PickedLimits,
  limitsTheProjectGave,
  noLongerAsksAboutEachCommand,
  projectLayers,
  readRulesFiles,
  serversThatOnlyTheProjectStarts,
  settingsThatLetCodexDoMore,
  OFF_WITHOUT_THE_PROJECT,
  couldNotReadItsAgentsMd,
  UNTRUSTED,
  type RulesFile
} from './codexProjectSettings'
import type {
  AgreedTo,
  ProjectSetting,
  ProjectSettingsQuestion,
  ProjectSettingsQuestions
} from '@core/projectSettings'
import { realpathSafe } from '../../../main/projectInfo'
import { permissionFlags, PERMISSIONS, type Permissions } from '../shared/permissions'
import {
  CODEX_REPLY_LANGUAGE_ENV,
  CODEX_QUESTIONS_REACH_THE_OWNER_HOOK,
  CODEX_REPLY_LANGUAGE_HOOKS,
  CODEX_SAID_ENV,
  CODEX_SENT_WORDS_ENV,
  CODEX_SHELL_WRITES_HOOKS,
  CODEX_SHELL_WROTE_ENV,
  SHELL_WROTE_SUFFIX
} from './codexHooks'
import {
  sentWordsFile,
  NOTICE_ENV,
  noticeFile,
  seedHandedOverOwnerWords
} from '../../../main/hookFiles'
import { SHELL_WROTE_FIELD } from '@agents/kit/main/hookScriptParts'
import { couldNotStopThere } from '@agents/kit/main/stopFailedThere'
import { shellWrittenFiles } from '../../../main/touchedFiles'
import {
  acceptCodexHookTrust,
  codexConfigFile,
  codexHookTrusted,
  codexTrustsFolder,
  configTrusts,
  koloftHooksIn,
  trustCodexFolder,
  type ListedHook
} from './codexTrust'
import { CodexSideServers } from './codexSideServers'
import { mapAtMost } from '@core/mapAtMost'
import { seedAssistMemory } from '../../../main/assistMemory'
import { pipeSecretTo } from '../../../main/secretOnStdin'
import { SHORT_TMP_DIR, removeFoldersLeftByEndedRuns } from '../../../main/leftovers'
import { CODEX_TMP_FOLDER, endCodexAppServersLeftByACrash } from './codexLeftovers'
import { codexSessionKey } from './codexSessionKey'
import {
  questionsInRollout,
  ROLLOUT_LINES_ABOUT_QUESTIONS,
  storedThenLive,
  withQuestions,
  type MessageOrQuestion
} from './codexQuestions'
import { PICK_THE_NEW_MODEL, readForModelRetirement } from './modelRetirement'
import { TurnsLeftRunning } from './turnsLeftRunning'
import { codexOwnCopy, codexVersionsNow } from './codexRuntime'
import type { ListOfTestedVersions } from '../../../main/testedVersions'
import type { AgentProgram } from '@agents/kit/main/agentProgram'
import { minorLineOf } from '../../../main/cliRuntime'
import type { KoloftSessions } from '../../../main/agentServices'
import { CODEX_SANDBOX_IS_READ_ONLY } from './codexShim'
import { letTheTabItRanUnderSpeakFor, passOf, TAB_PASS_ENV } from '../../../main/tabPass'
import { bashEnvFileIn, loginShellIsBash } from '../../../main/openShimScript'
import { aboveItsTools } from '../../../main/agentLift'
import { markAttached } from '../../../main/tabIds'
import { stopsWhatRestsWithoutKoloftAfterMs } from '../../../main/terminals/restsAfter'
import { AGENT_SHIM_WAITS_MS } from '@core/command'
import { knownEfforts, ownPickOf, type ListedModel } from '@shared/sessionPicks'
import { isNewer, newestNamed, shortModelName } from '@shared/modelNames'
import { within } from '@core/within'
import { PrivateRecordFile } from '@core/privateFile'
import { browserControlEnv } from '../../../main/browserControlEnv'
import { portOffset } from '@shared/worktreeName'
import { COMMAND_ALREADY_ENDED } from '@shared/backgroundItem'
import { pendingAskOf, type AnsweredInPlace, type StoredAsk } from '@agents/kit/main/keyAnswers'
import { takenAfterTheNoKey } from '@core/agent/ask'
import { CLOSES_THE_QUESTIONS } from './codexAsk'
import { askLine } from '../../../main/rowActivity'
import { EMPTY_THE_BOX } from '@shared/lineEditKeys'
import { codexComposerDraft, codexShowsAnAsk, codexShowsAPanel } from '../shared/inputBox'
import type { UnseenTurnNews } from './unseenTurns'
import type { WaitingAsk } from './asksInLine'
import {
  StoredSessions,
  hostOfKey,
  ownerTextFor,
  type HistoryListing,
  type StartContext,
  type StoredRun,
  type StoredSessionDeps
} from '@agents/kit/main/storedSessions'
import { promptParts, type LaunchIdentity } from '../../../main/launchPrompt'
import {
  renewBothStandingFiles,
  standingFor,
  TOLD_TO_NONE_YET,
  writeStandingFiles
} from '../../../main/standingInstructions'
import type { HistoryStore } from '../../../main/historyWatch'

// CODEX§14
export function codexListedModels(reply: unknown): ListedModel[] {
  const data = (reply as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) return []
  return data.flatMap((m: { id?: unknown; supportedReasoningEfforts?: unknown }) =>
    typeof m?.id !== 'string'
      ? []
      : [
          {
            id: m.id,
            efforts: knownEfforts(
              (Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : []).map(
                (e: unknown) => (e as { reasoningEffort?: unknown })?.reasoningEffort ?? e
              )
            )
          }
        ]
  )
}

const MACHINE_HISTORY_FRESH_MS = 15_000
const A_FIRST_CODEX_INSTALL_ON_A_MACHINE_ENDS_WITHIN_MS = 600_000

const A_RESUME_WAITS_FOR_THE_NEWEST_MODEL_MS = 5000
const A_RESUME_WAITS_FOR_THE_MODEL_IN_PLAIN_CODEX_MS = 4000

// CODEX§14
const CODEX_OWN_PROVIDER = 'openai'

// CODEX§17
const A_TURN_RUNS_FIRST = /active or pending turn/
const QUEUE_ANSWERS_INSIDE_THE_KOLOFT_WAIT_MS = AGENT_SHIM_WAITS_MS / 2
const TERMINATE_ANSWER_MS = 10_000
const MESSAGE_SHOWN_IN_A_NOTICE_CHARS = 120

// CODEX§35
export const CODEX_TAB_ENV = {
  koloftShim: false,
  finishEnv: (env: NodeJS.ProcessEnv) => codexEnvironment(env)
} as const

const sourceKinds = ['cli', 'vscode', 'appServer']

// CODEX§15
const CODEX_LISTS_A_NEW_ROLLOUT_WITHIN_MS = 1000

// CODEX§15
export const CODEX_HISTORY_STORE: HistoryStore = {
  dir: (env) => path.join(path.dirname(codexConfigFile(env)), 'sessions'),
  holdsASession: () => true,
  settleMs: CODEX_LISTS_A_NEW_ROLLOUT_WITHIN_MS
}

// CODEX§15
const rolloutFiles = (listedPath: string): string[] => [listedPath, listedPath + '.zst']
const rolloutOnThisMac = (listedPath: string): boolean =>
  rolloutFiles(listedPath).some((f) => fs.existsSync(f))

async function linesHere(rollout: string): Promise<string[]> {
  const about = new RegExp(ROLLOUT_LINES_ABOUT_QUESTIONS)
  const found: string[] = []
  const lines = readline.createInterface({
    input: fs.createReadStream(rollout),
    crlfDelay: Infinity
  })
  for await (const line of lines) if (about.test(line)) found.push(line)
  return found
}

async function linesOnTheMachine(machine: Machine, rollout: string): Promise<string[]> {
  const script = 'LC_ALL=C grep -E "$1" "$2" || [ $? -eq 1 ]'
  const r = await machine.sh(script, [ROLLOUT_LINES_ABOUT_QUESTIONS, rollout])
  if (r.code !== 0) throw new Error(problemOf(r))
  return r.stdout.toString('utf8').split('\n').filter(Boolean)
}

// CODEX§12
const IMAGES_FOLDER = 'generated_images'

// CODEX§12
export function machineImagesDir(
  machine: string,
  threadId: string,
  rollout: string | null | undefined
): string | undefined {
  const at = rollout?.lastIndexOf('/sessions/') ?? -1
  return at > 0
    ? keyedOn(machine, `${rollout!.slice(0, at)}/${IMAGES_FOLDER}/${threadId}`)
    : undefined
}

async function* everyPage(
  rpc: Pick<CodexTransport, 'request'>,
  method: string,
  params: Record<string, unknown>
): AsyncGenerator<unknown> {
  let cursor: string | undefined
  const cursors = new Set<string>()
  do {
    const reply = record(await rpc.request(method, { limit: 100, cursor, ...params }))
    if (!Array.isArray(reply.data))
      throw new Error('Codex history returned an unsupported response.')
    yield* reply.data
    cursor = typeof reply.nextCursor === 'string' && reply.nextCursor ? reply.nextCursor : undefined
    if (cursor && cursors.has(cursor)) throw new Error('Codex history repeated a page.')
    if (cursor) cursors.add(cursor)
  } while (cursor)
}

const THREADS_CHECKED_AT_ONCE = 8

// CODEX§24
const CODEX_OWN_BLOCK =
  /<\/?(environment_context|cwd|shell|current_date|timezone|INSTRUCTIONS)>|AGENTS\.md instructions for /

// CODEX§19
async function turnsOfThread(rpc: CodexRpc, threadId: string): Promise<TurnLog> {
  const reply = record(await rpc.request('thread/read', { threadId, includeTurns: true }))
  return codexTurns(record(reply.thread).turns)
}

// CODEX§11 CODEX§15
async function loadHeldBack(
  rpc: CodexRpc,
  threadId: string,
  realDir: (cwd: string) => Promise<string>,
  config: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const { thread } = record(await rpc.request('thread/read', { threadId, includeTurns: false }))
  const cwd = nonEmptyString(record(thread).cwd)
  const folders = foldersToHold(cwd ? [cwd, await realDir(cwd)] : [])
  const held = { config: { ...config, projects: heldInARequest(folders) } }
  return record(await rpc.loadThreadIntoThisHome(threadId, held))
}

// CODEX§16
async function threadsItWasForkedFrom(rpc: CodexRpc, threadId: string): Promise<string[]> {
  const sources: string[] = []
  let id: string | undefined = threadId
  while (id) {
    const read = rpc.request('thread/read', { threadId: id, includeTurns: false }).catch(() => ({}))
    id = nonEmptyString(record(record(await read).thread).forkedFromId)
    if (id) sources.unshift(id)
  }
  return sources
}

// CODEX§16
async function ownMcpServersOff(rpc: CodexRpc): Promise<Record<string, unknown>> {
  const { config } = record(await rpc.request('config/read', { includeLayers: false }))
  const names = Object.keys(record(record(config).mcp_servers))
  return { mcp_servers: Object.fromEntries(names.map((name) => [name, { enabled: false }])) }
}

// CODEX§24
async function saidInThread(
  rpc: CodexRpc,
  hit: { id: string; snippet: string },
  searchTerm: string
): Promise<string | undefined> {
  const unchecked = CODEX_OWN_BLOCK.test(hit.snippet) ? undefined : hit.snippet
  try {
    const occurrences = record(
      await rpc.request('thread/searchOccurrences', { threadId: hit.id, searchTerm, limit: 1 })
    )
    const first = record(Array.isArray(occurrences.data) ? occurrences.data[0] : undefined)
    if (typeof first.snippet === 'string') return first.snippet
    const turns = record(await rpc.request('thread/turns/list', { threadId: hit.id, limit: 1 }))
    const indexed = Array.isArray(turns.data) && turns.data.length > 0
    return indexed ? undefined : unchecked
  } catch {
    return unchecked
  }
}

interface SaidHit {
  id: string
  snippet: string
}

// CODEX§15 CODEX§24
async function searchThreads(
  rpc: CodexRpc,
  term: string,
  signal: AbortSignal | undefined,
  wantedKey: (threadId: string) => string | undefined
): Promise<SaidHit[]> {
  const found: (SaidHit & { key: string })[] = []
  const params = { searchTerm: term, archived: false, sourceKinds }
  for await (const value of everyPage(rpc, 'thread/search', params)) {
    if (signal?.aborted) return []
    const item = record(value)
    const thread = userThread(item.thread)
    const key = thread && wantedKey(thread.id)
    if (key)
      found.push({
        id: thread.id,
        key,
        snippet: typeof item.snippet === 'string' ? item.snippet : ''
      })
  }
  const said = await mapAtMost(found, THREADS_CHECKED_AT_ONCE, async (hit) => {
    if (signal?.aborted) return undefined
    const snippet = await saidInThread(rpc, hit, term)
    return snippet === undefined ? undefined : { id: hit.key, snippet }
  })
  return said.flatMap((h) => h ?? [])
}

interface ListedThread {
  thread: CodexThread
  archived: boolean
}

// CODEX§15
async function listThreads(rpc: CodexRpc): Promise<ListedThread[]> {
  const threads: ListedThread[] = []
  for (const archived of [false, true]) {
    for await (const value of everyPage(rpc, 'thread/list', { archived, sourceKinds })) {
      const thread = userThread(value)
      if (thread) threads.push({ thread, archived })
    }
  }
  return threads
}

type UnboundEvent = Exclude<
  CodexEvent,
  {
    type:
      'bound' | 'turn-failed' | 'left-turn' | 'follow-left-thread' | 'interrupted' | 'limits-picked'
  }
>

function keyedFiles(machine: string, event: UnboundEvent): UnboundEvent {
  if (event.type !== 'files-changed') return event
  const at = (p: string | undefined): string | undefined => keyedOn(machine, p)
  return {
    ...event,
    files: event.files.map((f) => ({ ...f, src: at(f.src)! })),
    lastTouched: at(event.lastTouched),
    lastWritten: at(event.lastWritten)
  }
}

export interface CodexMachineDeps {
  instance: string
  machine(name: string): Machine
  connected(machine: string): boolean
  keyed(machine: string, onMachine: string): string
  mirrorDir(machine: string): string
  nextPull(machine: string): Promise<void>
}

function shellWritesFrom(file: string, pulled: () => Promise<void>): () => Promise<string[]> {
  let offset = 0
  return async () => {
    await pulled()
    let fresh: Buffer
    try {
      const fd = fs.openSync(file, 'r')
      try {
        const size = fs.fstatSync(fd).size
        if (size < offset) offset = 0
        const added = Buffer.alloc(size - offset)
        fs.readSync(fd, added, 0, added.length, offset)
        fresh = added.subarray(0, added.lastIndexOf(10) + 1)
      } finally {
        fs.closeSync(fd)
      }
    } catch {
      return []
    }
    offset += fresh.length
    return fresh
      .toString('utf8')
      .split('\n')
      .flatMap((line) => {
        try {
          return shellWrittenFiles(JSON.parse(line)[SHELL_WROTE_FIELD])
        } catch {
          return []
        }
      })
  }
}

export interface CodexSessionDeps extends StoredSessionDeps {
  machine?: CodexMachineDeps
  pickHome(
    resumeSessionId?: string,
    onAccounts?: ModelOnAccounts
  ): { account: string; home: string; notice?: string } | undefined
  homeOf(sessionId: string): string | undefined
  assistOf(cwd: string, resumeKey?: string): LaunchIdentity | undefined
  replyLanguageScript(): string
  builtInStatusLine(): boolean
  browserEndpoint(tabId: string): Promise<string>
  openShimRoot: string
  userData: string
  testedVersions: ListOfTestedVersions
  playwrightBin: string
  startToolShim: KoloftSessions['startToolShim']
  docsSkillsFolder(): string | undefined
  docsWritingOn(): boolean
  agent: {
    enabled(): boolean
    answer(tabId: string | undefined, dir: string, name: string, raw: unknown): void
    skillsFolder(): string | undefined
  }
  gitAccounts: StoredSessionDeps['gitAccounts'] & {
    ghWrapper: string
  }
  screenLines(tabId: string): Promise<string[] | undefined>
  projectSettings: ProjectSettingsQuestions
  standingTextOf(tabId: string): Promise<string | undefined>
}

type ServerOptions = Omit<CodexProcessOptions, 'started'> & { skillRoots?: string[] }

interface CodexRun extends StoredRun {
  observer: CodexObservation
  transport: CodexTransport
  account: string
  machine?: string
  serverKey?: string
  home: string
  shim?: OpenShim
  agentTools?: boolean
  serverOptions?: ServerOptions
  foldersHeldAtStart: string[]
  heldBack?: string
  projectOfItsThread?: ProjectHere
  lookedJustBeforeItsStart?: { cwd: string; at: number }
  thePersonLetsApprove: string
  startsWhatWaited?: boolean
  tookUpAConversation?: boolean
  permissionOfEachItLeft: Record<string, PermissionItRanWith>
  limitsNamedInEachItStarted: Record<string, object>
  startsNext?: { permission: LaunchPermission; limits?: object }
  mayHoldAPickNobodyNoted?: boolean
  unaskedByAPick?: boolean
  neverAskedBeforeAPick: Set<string>
}

type PermissionItRanWith = Pick<CodexRun, 'permission' | 'bypassing' | 'unaskedByAPick'>

interface CodexTabFacts {
  kept: KeptServer
  serverOptions: ServerOptions
  foldersHeldAtStart?: string[]
  heldBack?: string
  thePersonLetsApprove?: string
  approverPickedInThisTab?: string
  limitsPickedInThisTab?: PickedLimits
  tookUpAConversation?: boolean
  permissionOfEachItLeft?: Record<string, PermissionItRanWith>
  limitsNamedInEachItStarted?: Record<string, object>
  mayHoldAPickNobodyNoted?: boolean
  unaskedByAPick?: boolean
  cwd: string
  workspace: string
  resourceId?: string
  sessionKey?: string
  launchName?: string
  account: string
  permission: CodexRun['permission']
  bypassing: boolean
  conductor?: boolean
  home: string
  shim: OpenShim
  agentTools: boolean
}

const SWITCH_LOOK_MS = 100
const A_SWITCH_KOLOFT_LEFT_IN_THE_BOX = /^\/resume [0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const REFUSED_DURING_A_TURN = /'\/resume' is disabled while a task is in progress/
const SWITCH_ENDS_WITHIN_MS = 15_000
const ASKS_FIRST = 'is asking you something. Answer it first.'

const A_TAB_TAKEN_BACK_WAITS_FOR_ITS_CONFIG_MS = 5000
const SCREEN_LOOKS_AFTER_TAKING_BACK = 30
const SCREEN_LOOK_MS = 2000
const A_DUE_BOX_COMES_WITHIN_MS = 8_000
const BOX_LOOK_MS = 100

interface CodexLaunch {
  picked: { account: string; home: string }
  binary: string
  version: string
  processEnv: NodeJS.ProcessEnv | undefined
}

const MODEL_SWITCHED: unique symbol = Symbol('model switched')

const MACHINE_SERVERS_FILE = 'codex-machine-servers.json'
const APPROVER_SETTLED_FILE = 'codex-threads-with-a-settled-approver.json'
const looksLikeATabId = (text: string): boolean => /^[\w-]+$/.test(text)

type MachineServer = 'runs' | 'still to stop'
type ServersOfAMachine = Record<string, MachineServer>

// CODEX§11
const OUTSIDE_EVERY_PROJECT = '/'

interface ConfigRead {
  realCwd?: string
  config?: Record<string, unknown>
  layers?: unknown
  rules?: RulesFile[]
  unread?: string
  mayHoldSettings?: boolean
}

interface ProjectPlace {
  cwd: string
  workspace: string
  home: string
  bypassing: boolean
}

interface TabSoFar {
  trustedOnMachine?: string[]
  heldAtStart?: string[]
}

interface ProjectHere extends ConfigRead {
  workspace: string
  realCwd: string
  accountOnAMachine: Record<string, unknown>
  project: ProjectSettings
  withoutTheProject: Record<string, unknown>
  settings: ProjectSetting[]
  agreed: AgreedTo
  neverTrusted: string[]
  held?: { folders: string[]; newThreadsRunWith: Partial<Permissions> }
}

const A_LOOK_STAYS_FRESH_MS = 5000

// CODEX§11
const itsServerMayNameLimits = ({ serverKey, tabId, serverOptions }: CodexRun): boolean =>
  (!!serverKey && serverKey !== tabId) || namesLimits(serverOptions?.configOverrides)

const limitsWhileHeld = (
  { permission }: Pick<CodexRun, 'permission'>,
  { newThreadsRunWith }: NonNullable<ProjectHere['held']>
): Partial<Permissions> => (permission && PERMISSIONS[permission]) ?? newThreadsRunWith

// CODEX§26
function foldersKoloftLetsItWriteIn(
  { machine, serverOptions }: CodexRun,
  { layers }: ProjectHere
): string[] {
  if (!machine) return writableFoldersNamedIn(serverOptions?.configOverrides ?? [])
  const home = machineUsersHome(layers)
  return home ? [REMOTE_HOOK_DIR.replace('$HOME', home)] : []
}

const machineUsersHome = (configLayers: unknown): string | undefined => {
  const own = machineUsersOwnCodexFolder(
    (Array.isArray(configLayers) ? configLayers : []).map(record)
  )
  return own && path.posix.dirname(own)
}

// CODEX§28
async function configReadThrough(
  withServer: (ask: (rpc: CodexRpc) => Promise<unknown>) => Promise<unknown>,
  cwd: string
): Promise<ConfigRead> {
  const readConfig = (): Promise<unknown> =>
    withServer(async (rpc) => {
      const { config, layers } = record(
        await rpc.request('config/read', { cwd, includeLayers: true })
      )
      const rules = await readRulesFiles((method, params) => rpc.request(method, params), layers)
      return { config: record(config), layers, rules }
    })
  return readConfig()
    .catch(readConfig)
    .then((read) => read as ConfigRead)
    .catch((error) => ({ unread: errorText(error) }))
}

export class CodexSessions extends StoredSessions<CodexRun, CodexThread, CodexLaunch> {
  readonly id = 'codex'
  readonly historyStore = CODEX_HISTORY_STORE
  private crashLeftoversEnded?: Promise<void>
  private listedHooks = new Map<string, ListedHook>()
  private resumedInDefaultHome = new Map<string, Promise<void>>()
  private questionsUnreadable = new Set<string>()
  private sideServers = new CodexSideServers((home: string | undefined) => this.rpc(home))
  private machineSideServers = new CodexSideServers((machine: string) => this.machineRpc(machine))
  private machineHistory = new Map<
    string,
    { at: number; reading?: Promise<void>; error?: unknown }
  >()
  private machinesSwept = new Map<string, Promise<void>>()
  private serversLeftWithNoTab = new Map<string, Map<string, string>>()
  private machineServersOutliveKoloft = false
  private outputBeforeTheThread = new WeakMap<CodexRun, string | typeof MODEL_SWITCHED>()
  protected readonly program: AgentProgram

  private readonly machineServers: PrivateRecordFile<ServersOfAMachine>
  private readonly approverSettled: PrivateRecordFile<true>

  constructor(
    file: string,
    protected deps: CodexSessionDeps
  ) {
    super(file, codexSessionKey, deps)
    const cli = codexOwnCopy(deps.userData, deps.testedVersions)
    this.program = this.programOf(
      () => cli,
      (version) =>
        `Codex ${version} is newer than the version Koloft was tested with (${minorLineOf(codexVersionsNow(deps.testedVersions).wanted)}.x). It may misbehave.`
    )
    this.machineServers = new PrivateRecordFile(() =>
      path.join(path.dirname(file), MACHINE_SERVERS_FILE)
    )
    this.approverSettled = new PrivateRecordFile(() =>
      path.join(path.dirname(file), APPROVER_SETTLED_FILE)
    )
  }

  private noteMachineServers(machine: string, change: (servers: ServersOfAMachine) => void): void {
    const all = this.machineServers.get()
    const servers = (all[machine] ??= {})
    change(servers)
    if (!Object.keys(servers).length) delete all[machine]
    this.machineServers.save()
  }

  private serversWithNoTab(
    states: MachineServer[] = ['runs', 'still to stop']
  ): [machine: string, serverKeys: string[]][] {
    const withATab = new Set([...this.runs.values()].map((run) => run.serverKey))
    return Object.entries(this.machineServers.get()).flatMap(([machine, servers]) => {
      const keys = Object.keys(servers).filter(
        (key) => states.includes(servers[key]) && !withATab.has(key) && looksLikeATabId(key)
      )
      return keys.length ? [[machine, keys]] : []
    })
  }

  // ADR-0039
  private async stopOnMachine(machine: string, serverKeys: string[]): Promise<BytesResult> {
    this.noteMachineServers(machine, (servers) => {
      for (const key of serverKeys) servers[key] = 'still to stop'
    })
    const r = await this.machine(machine).run(
      stopCodexServerCmd(this.machineDeps().instance, ...serverKeys)
    )
    if (r.code !== 0) return r
    this.noteMachineServers(machine, (servers) => {
      for (const key of serverKeys) delete servers[key]
    })
    const left = this.serversLeftWithNoTab.get(machine)
    const ended = [...(left ?? [])].filter(([, serverKey]) => serverKeys.includes(serverKey))
    for (const [session] of ended) left?.delete(session)
    if (ended.length) this.deps.rereadRows()
    return r
  }

  private stillToStop(machine: string): string[] {
    const servers = this.machineServers.get()[machine] ?? {}
    return Object.keys(servers).filter(
      (key) => servers[key] === 'still to stop' && looksLikeATabId(key)
    )
  }

  private async stopWhatIsStillToStop(machine: string): Promise<BytesResult | undefined> {
    const keys = this.stillToStop(machine)
    return keys.length ? this.stopOnMachine(machine, keys) : undefined
  }

  // CODEX§14
  terminalSaid(tabId: string, data: string): void {
    const run = this.runs.get(tabId)
    if (!run || run.info) return
    const tail = this.outputBeforeTheThread.get(run) ?? ''
    if (tail === MODEL_SWITCHED) return
    const read = readForModelRetirement(tail, data)
    this.outputBeforeTheThread.set(run, read.asked ? MODEL_SWITCHED : read.tail)
    if (read.asked) this.deps.pty.write(tabId, PICK_THE_NEW_MODEL)
  }

  private machineDeps(): CodexMachineDeps {
    if (!this.deps.machine) throw new Error('Codex cannot reach remote machines here.')
    return this.deps.machine
  }

  private machine(name: string): Machine {
    return this.machineDeps().machine(name)
  }

  machineOfTab(tabId: string): string | undefined {
    return this.runs.get(tabId)?.machine
  }

  machinesWithTabs(): string[] {
    return [...this.runs.values()].flatMap((r) => (r.machine ? [r.machine] : []))
  }

  private async startTransport(
    options: Parameters<typeof createCodexTransport>[0]
  ): Promise<CodexTransport> {
    // CODEX§5
    await (this.crashLeftoversEnded ??= endCodexAppServersLeftByACrash(CODEX_ASKS_AND_WAITS)
      .catch(() => {})
      .then(() => removeFoldersLeftByEndedRuns(SHORT_TMP_DIR, CODEX_TMP_FOLDER)))
    try {
      return await createCodexTransport(options)
    } catch (error) {
      this.program.forget()
      throw error
    }
  }

  private observing(run: () => CodexRun | undefined, machine: string | undefined) {
    return (event: CodexEvent): void => {
      const bound = run()
      if (event.type === 'turn-failed') {
        if (bound && !bound.explicitStop && !bound.stopping) this.deps.error(event.message)
        return
      }
      if (event.type === 'left-turn') {
        if (bound && !this.shuttingDown) this.tellLeftTurn(bound, event.threadId, event.news)
        return
      }
      if (event.type === 'follow-left-thread') {
        if (bound && !bound.stopping) void this.followLeftThread(bound, event)
        return
      }
      if (event.type === 'interrupted') {
        if (bound && !bound.explicitStop && !bound.stopping)
          void this.startTheQueueIfKoloftsMessagesWait(bound, event.threadId)
        return
      }
      if (event.type === 'limits-picked') {
        if (bound) this.takeThePick(bound, event.threadId, event.pick)
        return
      }
      if (event.type !== 'bound') {
        if (machine && event.type === 'open') return
        if (bound) this.deps.events(bound.tabId, machine ? keyedFiles(machine, event) : event)
        else if (event.type === 'degraded') this.deps.error(event.message)
        return
      }
      if (!bound || bound.explicitStop || bound.stopping) return
      this.takePermissionOfTheConversationOnScreen(bound, event)
      void this.settleApproverOnce(bound, event)
      void this.settleLimitsAfterTheAnswer(bound, event)
      void this.learnCommandsStillRunning(bound, event.thread.id)
      const itsServerRanBefore = !bound.info || bound.info.nativeSessionId === event.thread.id
      if (itsServerRanBefore) void this.learnTurnsStillRunningUnseen(bound)
      if (event.change === 'switch') {
        void this.takeUpItsHelpers(bound)
        if (event.thread.status?.type === 'active' || bound.startsWhatWaited)
          void this.learnWhatStillWaits(bound, event.thread.id)
      }
      // CODEX§34
      if (bound.info?.nativeSessionId === event.thread.id) {
        this.rejoined(bound)
        this.listenToItsThread(bound, event.thread.id)
        return
      }
      const name = bound.launchName
      const forkedFrom = event.forkedNowFrom && bound.info?.sessionId
      // CODEX§17
      if (name)
        bound.transport
          .request('thread/name/set', { threadId: event.thread.id, name })
          .catch((error) => this.deps.error(String(error)))
      this.bind(
        bound,
        machine
          ? { ...event.thread, cwd: this.machineDeps().keyed(machine, event.thread.cwd) }
          : event.thread,
        event.change,
        bound.permission === 'bypass' && !bound.conductor && saysItAsks(event.limits)
          ? 'default'
          : bound.permission
      )
      if (forkedFrom && bound.info) this.deps.forked(forkedFrom, bound.info.sessionId)
      this.listenToItsThread(bound, event.thread.id)
      // CODEX§17
      if (bound.startsWhatWaited)
        bound.transport
          .request('thread/queue/start', { threadId: event.thread.id })
          .catch(() => undefined)
      bound.startsWhatWaited = false
      if (machine && bound.serverKey)
        void this.machine(machine)
          .run(
            noteThreadBesideTheServerCmd(
              this.machineDeps().instance,
              bound.serverKey,
              event.thread.id
            )
          )
          .catch(() => undefined)
    }
  }

  // ADR-0065
  private takePermissionOfTheConversationOnScreen(
    run: CodexRun,
    { thread, change, limits, forkedNowFrom }: Omit<ThreadOpened, 'type'>
  ): void {
    const { info, startsNext, limitsNamedInEachItStarted: named } = run
    const isTheOneItTookUp = !info && change === 'switch'
    const left = info?.nativeSessionId
    const itsServerGaveFullAccess =
      change === 'switch' && itsServerMayNameLimits(run) && hasFullAccess(limits)
    if (isTheOneItTookUp && run.permission === 'bypass' && saysItAsks(limits)) {
      this.keepAsOneThatAsks(run, this.keyOf(thread.id, run.machine))
      if (run.tookUpAConversation) run.bypassing = itsServerGaveFullAccess
    }
    if (isTheOneItTookUp || left === thread.id) return
    const { permission, bypassing, unaskedByAPick } = run
    if (left) run.permissionOfEachItLeft[left] = { permission, bypassing, unaskedByAPick }
    if (forkedNowFrom) {
      if (named[forkedNowFrom]) named[thread.id] = named[forkedNowFrom]
      run.bypassing ||= !!run.tookUpAConversation && itsServerGaveFullAccess
      return
    }
    run.startsNext = undefined
    const unasked = runsUnasked(limits)
    run.unaskedByAPick =
      unasked &&
      (change === 'replace'
        ? isAPickNeverToAsk(run.observer.limitsPickedInThisTab)
        : !!run.permissionOfEachItLeft[thread.id]?.unaskedByAPick)
    if (!run.tookUpAConversation) return
    const asks = limits.approvalPolicy != null && !unasked
    const [meant, itDiffers] =
      change === 'switch'
        ? [this.permissionKeptBy(run, thread.id), asks]
        : [startsNext?.permission ?? this.permissionOfANewTab(), !unasked]
    run.permission = meant === 'bypass' && itDiffers ? 'default' : meant
    run.bypassing = run.permission === 'bypass' || itsServerGaveFullAccess || run.unaskedByAPick
    if (change === 'replace' && startsNext?.limits) named[thread.id] = startsNext.limits
  }

  // CODEX§11
  private takeThePick(run: CodexRun, threadId: string, pick: PickedLimits): void {
    delete run.limitsNamedInEachItStarted[threadId]
    if (run.info?.nativeSessionId !== threadId) return
    run.unaskedByAPick = isAPickNeverToAsk(pick)
    if (run.tookUpAConversation) run.bypassing = run.unaskedByAPick
    const key = run.info.sessionId
    if (!run.unaskedByAPick) this.keepAsOneThatAsks(run, key)
    else if (run.neverAskedBeforeAPick.delete(key)) {
      if (run.tookUpAConversation) run.permission = 'bypass'
      this.store.updateMember(key, { permission: 'bypass' })
    }
  }

  private keepAsOneThatAsks(run: CodexRun, key: string): void {
    if (run.conductor || this.permissionAResumeKeeps(key) !== 'bypass') return
    run.neverAskedBeforeAPick.add(key)
    if (run.tookUpAConversation) run.permission = 'default'
    this.store.updateMember(key, { permission: undefined })
  }

  private permissionOfANewTab(): LaunchPermission {
    return this.deps.skipPermissions() ? 'bypass' : 'default'
  }

  private permissionKeptBy(
    { machine, permissionOfEachItLeft }: CodexRun,
    threadId: string
  ): LaunchPermission {
    return (
      permissionOfEachItLeft[threadId]?.permission ??
      this.permissionAResumeKeeps(this.keyOf(threadId, machine)) ??
      'default'
    )
  }

  // ADR-0065
  private permissionItOpensWith(
    run: CodexRun,
    method: string,
    params: Record<string, unknown>
  ): LaunchPermission {
    const threadId = nonEmptyString(params.threadId)
    const leavesTheOneOnScreen =
      !!run.tookUpAConversation &&
      !!run.info &&
      method !== 'thread/start' &&
      !!threadId &&
      threadId !== run.info.nativeSessionId
    if (leavesTheOneOnScreen) return this.permissionKeptBy(run, threadId)
    if (!this.startsAsANewTab(run, method, params)) return run.permission
    const theyPickedToBeAsked =
      this.namesWhatThePersonPicked(run, params) && !namesNeverToAsk(params)
    return theyPickedToBeAsked ? 'default' : this.permissionOfANewTab()
  }

  // ADR-0065 CODEX§11
  private startsAsANewTab(
    { tookUpAConversation }: CodexRun,
    method: string,
    params: Record<string, unknown>
  ): boolean {
    return !!tookUpAConversation && method === 'thread/start' && params.ephemeral !== true
  }

  // ADR-0065 CODEX§11
  private async limitsOfANewTab(
    run: CodexRun,
    params: Record<string, unknown>,
    permission: LaunchPermission,
    cwd: string,
    { held, config, realCwd, accountOnAMachine, project }: ProjectHere
  ): Promise<object> {
    if (this.namesWhatThePersonPicked(run, params)) return {}
    const everyNewTab = PERMISSIONS[permission]
    if (everyNewTab) return namedLimits(everyNewTab)
    const { machine, home } = run
    const mayNameLimits = itsServerMayNameLimits(run)
    if (!held && !machine && !mayNameLimits) return {}
    const { outsideProjects, trusted: ofTheProject } = project
    const readByCodexItself = {
      ...(!machine && { ...withItsProfileAsTheSandbox(config), ...outsideProjects }),
      ...(!held && ofTheProject)
    }
    const answers = record(config?.projects)
    const answerFor = (dir = ''): unknown => record(answers[dir]).trust_level
    const trusted =
      (!!machine || !!config) &&
      (answerFor(realCwd) === 'trusted' || (await this.trustsFolderAs(home, cwd)))
    const limits =
      held?.newThreadsRunWith ??
      (machine
        ? permissionsWithNonePicked(accountOnAMachine, project, trusted)
        : permissionsWithNonePicked(
            {
              approval_policy: readByCodexItself.approval_policy,
              sandbox_mode: readByCodexItself.sandbox_mode
            },
            CODEX_SETTLED_THE_PROJECT_ITSELF,
            trusted
          ))
    if (!mayNameLimits) return namedLimits(limits)
    const setUntrusted =
      !!held || foldersToHold([realCwd]).some((dir) => answerFor(dir) === UNTRUSTED)
    return limitsNamedOverItsServers(limits, readByCodexItself, setUntrusted)
  }

  // CODEX§11
  private namesWhatThePersonPicked(
    { observer: { limitsPickedInThisTab: pick }, mayHoldAPickNobodyNoted }: CodexRun,
    params: Record<string, unknown>
  ): boolean {
    return (
      namesThePick(params, pick) ||
      (!!mayHoldAPickNobodyNoted && !pick && params.permissions != null)
    )
  }

  // ADR-0065 CODEX§11
  private async settleApproverOnce(
    run: CodexRun,
    { thread, change, approver, approverIsTheirPick, forkedNowFrom }: Omit<ThreadOpened, 'type'>
  ): Promise<void> {
    const settled = this.approverSettled.get()
    if (settled[thread.id]) return
    const pickedByThePerson = approverIsTheirPick || (!!forkedNowFrom && settled[forkedNowFrom])
    if (approver === 'auto_review' && !pickedByThePerson) {
      if (run.thePersonLetsApprove === 'user') {
        if (!(await this.thePersonApprovesFromNowOn(run, thread.id))) return
      } else if (change === 'switch') return
    }
    settled[thread.id] = true
    this.approverSettled.save()
  }

  // ADR-0065
  private async whoThePersonLetsApproveHere({ home, cwd }: CodexTabFacts): Promise<string> {
    const { layers } = await within(
      this.configAt(home, cwd),
      A_TAB_TAKEN_BACK_WAITS_FOR_ITS_CONFIG_MS,
      'the Codex config of a tab that ran on'
    ).catch((): ConfigRead => ({}))
    return whoThePersonLetsApprove({}, projectSettings(layers, []))
  }

  // CODEX§11
  private async thePersonApprovesFromNowOn(run: CodexRun, threadId: string): Promise<boolean> {
    try {
      await run.transport.request('thread/settings/update', { threadId, approvalsReviewer: 'user' })
      return true
    } catch (error) {
      if (!run.stopping)
        this.deps.error(
          `In this Codex session a model may still approve risky commands. Type /permissions in it and pick “Ask for approval”. ${errorText(error)}`
        )
      return false
    }
  }

  // CODEX§47
  private async learnCommandsStillRunning(run: CodexRun, threadId: string): Promise<void> {
    const listed = await run.transport
      .request('thread/backgroundTerminals/list', { threadId })
      .catch(() => undefined)
    const entries = record(listed).data
    if (Array.isArray(entries)) run.observer.commandsStillRunning(threadId, entries)
  }

  // CODEX§4
  private async followLeftThread(
    run: CodexRun,
    { threadId, follow }: { threadId: string; follow: boolean }
  ): Promise<void> {
    const asked = follow
      ? run.transport.request('thread/resume', { threadId, excludeTurns: true })
      : run.transport.request('thread/unsubscribe', { threadId })
    await asked.catch(() => undefined)
    if (follow) await this.learnCommandsStillRunning(run, threadId)
  }

  // CODEX§21
  private async learnTurnsStillRunningUnseen(run: CodexRun): Promise<void> {
    const ask = (method: string, params: object): Promise<Record<string, unknown> | undefined> =>
      run.transport.request(method, params).then(record, () => undefined)
    const helpers: Record<string, unknown>[] = []
    const notFollowedYet: string[] = []
    await Promise.all(
      (await this.threadsItsServerHolds(run)).map(async (threadId) => {
        if (typeof threadId !== 'string' || threadId === run.info?.nativeSessionId) return
        const read = await ask('thread/read', { threadId, includeTurns: false })
        const found = record(read?.thread)
        if (found.parentThreadId) return void helpers.push(found)
        const works = run.observer.foundLoaded(read?.thread)
        if (!run.observer.leftConversationOf(threadId)) return
        if (!works) {
          await this.learnCommandsStillRunning(run, threadId)
          if (!run.observer.followIfItsCommandsRun(threadId)) notFollowedYet.push(threadId)
          return
        }
        const joined = await ask('thread/resume', { threadId, excludeTurns: true })
        run.observer.foundLoaded(joined?.thread)
        void this.learnCommandsStillRunning(run, threadId)
        const thread = userThread(joined?.thread)
        if (thread)
          void this.settleApproverOnce(run, {
            thread,
            change: 'switch',
            approver: nonEmptyString(joined?.approvalsReviewer),
            approverIsTheirPick: false,
            limits: {}
          })
      })
    )
    const itsHelpers = run.observer.helpersAmong(helpers)
    await Promise.all(itsHelpers.map((id) => this.learnCommandsStillRunning(run, id)))
    for (const threadId of itsHelpers) {
      const { status } = helpers.find(({ id }) => id === threadId)!
      run.observer.followAHelperFoundLoaded(threadId, record(status).type === 'active')
    }
    for (const threadId of notFollowedYet) run.observer.followIfItsCommandsRun(threadId)
  }

  // CODEX§49
  private async takeUpItsHelpers(run: CodexRun): Promise<void> {
    const lineCameBackAt = Date.now()
    const reading = run.observer.startReadingHelpers()
    const loaded = await run.transport.request('thread/loaded/list', {}).catch(() => undefined)
    const { data } = record(loaded)
    if (!Array.isArray(data)) return
    const threads = await Promise.all(
      data.map(async (threadId) => {
        const [read, lastTurn] = await Promise.all([
          run.transport
            .request('thread/read', { threadId, includeTurns: false })
            .catch(() => undefined),
          this.lastTurnOf(run, threadId)
        ])
        return { ...record(record(read).thread), lastTurn }
      })
    )
    const joined: string[] = []
    await Promise.allSettled(
      run.observer.helpersToTakeUp(reading, data, threads).map(async (threadId) => {
        await run.transport.request('thread/resume', { threadId, excludeTurns: true })
        joined.push(threadId)
      })
    )
    const asksHaveCome = run.transport.request('thread/loaded/list', {})
    await asksHaveCome.catch(() => undefined)
    run.observer.forgetAsksNotAskedAgain(lineCameBackAt)
    run.transport.letHeldFramesGo()
    for (const threadId of run.observer.helpersToAskAbout(joined)) {
      const helper = record(threads.find((thread) => record(thread).id === threadId))
      const lastTurn = await this.lastTurnOf(run, threadId)
      run.observer.helperLastTurnIs(reading, threadId, lastTurn, agentPathOf(helper))
    }
  }

  // CODEX§4
  private async lastTurnOf(run: CodexRun, threadId: string): Promise<unknown> {
    const newest = { threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' }
    const turns = await run.transport.request('thread/turns/list', newest).catch(() => undefined)
    const { data } = record(turns)
    return Array.isArray(data) ? data[0] : undefined
  }

  // CODEX§21
  private async threadsItsServerHolds(run: CodexRun): Promise<unknown[]> {
    const listed = await run.transport.request('thread/loaded/list', {}).catch(() => undefined)
    const { data } = record(listed)
    if (!Array.isArray(data)) return []
    run.observer.stillLoaded(data)
    return data
  }

  private tellLeftTurn(run: CodexRun, threadId: string, news: UnseenTurnNews): void {
    const key = this.keyOf(threadId, run.machine)
    this.deps.events(run.tabId, {
      type: 'unseen-turn',
      key,
      title: this.titleOfKey(key),
      turn: news.turn,
      asked: news.turn === 'approval' ? askLine(pendingAskOf(news.ask)) : undefined,
      failed: news.turn === 'ended' ? news.failed : undefined
    })
  }

  // CODEX§21
  protected mayStillAsk(run: CodexRun, key: string): boolean {
    return run.observer.hasAHelperAtWork(this.nativeId(key))
  }

  protected async runHolding(key: string): Promise<CodexRun | undefined> {
    const threadId = this.nativeId(key)
    const run = [...this.runs.values()].find(
      (r) =>
        r.info &&
        r.info.sessionId !== key &&
        r.machine === hostOfKey(key) &&
        !r.stopping &&
        r.observer.holds(threadId)
    )
    if (run) await this.threadsItsServerHolds(run)
    return run?.observer.holds(threadId) ? run : undefined
  }

  // CODEX§21
  protected async bringOnScreen(run: CodexRun, key: string): Promise<void> {
    const canBeTyped = (): boolean => !run.observer.waitsForTheOwner() && !run.stopping
    const notNow = (why: string): Error =>
      new Error(`The tab of “${this.shownTitleOf(run.info)}” holds this session and ${why}`)

    const lines = (await this.deps.screenLines(run.tabId)) ?? []
    if (!canBeTyped()) throw notNow(ASKS_FIRST)
    if (!lines.some((line) => line.trim()))
      throw notNow('its screen cannot be read now. Open the Koloft window first.')
    const draft = codexComposerDraft(lines)
    if (
      draft === undefined ||
      codexShowsAPanel(lines) ||
      this.showsABoxNobodyWaitsFor(run.tabId, lines)
    )
      throw notNow('shows a menu. Close that menu first.')
    if (draft && !A_SWITCH_KOLOFT_LEFT_IN_THE_BOX.test(draft))
      throw notNow('has words you have not sent. Send or delete them first.')

    const command = `/resume ${this.nativeId(key)}`
    const refusalsOn = (screen: string[]): number =>
      screen.filter((line) => REFUSED_DURING_A_TURN.test(line)).length
    const refusalsBefore = refusalsOn(lines)
    const until = Date.now() + SWITCH_ENDS_WITHIN_MS
    const keys = [...(draft ? [EMPTY_THE_BOX] : []), command, ENTER]
    let entered = await this.deps.pty.type(run.tabId, keys, canBeTyped)
    while (entered && canBeTyped()) {
      if (run.info?.sessionId === key) return
      const now = (await this.deps.screenLines(run.tabId)) ?? []
      const box = codexComposerDraft(now)
      const stillInTheBox = !!box && command.startsWith(box)
      const refused = stillInTheBox && refusalsOn(now) > refusalsBefore
      entered = !refused && Date.now() < until
      if (entered) await sleep(SWITCH_LOOK_MS)
      else if (stillInTheBox) await this.deps.pty.type(run.tabId, [EMPTY_THE_BOX], canBeTyped)
    }
    if (run.info?.sessionId === key) return
    if (!canBeTyped()) throw notNow(ASKS_FIRST)
    throw notNow('is busy. Try again once it is done.')
  }

  private shellWroteFile(tabId: string, machine: string | undefined): string | undefined {
    const dir = machine ? this.machineDeps().mirrorDir(machine) : this.deps.hookRegDir
    return dir && path.join(dir, tabId + SHELL_WROTE_SUFFIX)
  }

  private observerOf(
    observe: (event: CodexEvent) => void,
    shellWrote: string | undefined,
    machine: string | undefined,
    run: () => CodexRun | undefined,
    itsScreenRanBefore = false
  ): CodexObservation {
    return new CodexObservation(
      observe,
      shellWrote
        ? shellWritesFrom(shellWrote, async () => {
            if (machine) await this.machineDeps().nextPull(machine)
          })
        : undefined,
      machine ? this.turnsLeftRunningOn(machine) : this.turnsLeftRunningHere(run),
      itsScreenRanBefore
    )
  }

  // CODEX§16 CODEX§47
  private turnsLeftRunningHere(run: () => CodexRun | undefined): {
    turns: TurnsLeftRunning
    readTurns: (threadId: string) => Promise<unknown>
  } {
    return {
      turns: TurnsLeftRunning.besideTheStore(this.store.filePath),
      readTurns: async (threadId) => {
        const transport = run()?.transport
        if (!transport) return undefined
        const reply = await transport.request('thread/read', { threadId, includeTurns: true })
        return record(record(reply).thread).turns
      }
    }
  }

  private transportOf(
    observer: CodexObservation,
    run: () => CodexRun | undefined,
    options: Omit<CodexTransportOptions, 'onFrame'>
  ): Promise<CodexTransport> {
    return this.startTransport({
      ...options,
      onFrame: (direction, frame) => {
        observer.receive(direction, frame)
        // CODEX§47
        if (direction === 'server' && frame.method === 'turn/started')
          this.listenToItsThread(run(), record(frame.params).threadId)
      },
      holdBack: (read, forTheScreen) => observer.holdBack(read, forTheScreen),
      takeHeldFrames: () => observer.takeAsksForTheScreen(),
      observes: (direction, head) => observer.wants(direction, head),
      onScreen: () => {
        const tab = this.deps.pty.get(run()?.tabId ?? '')
        if (tab) tab.startStep = 'its screen reached Koloft'
      },
      onDisconnect: () => {
        observer.screenLeft()
        this.markDegraded(run())
      },
      onServerReplaced: (itsTurn) => observer.serverReplaced(itsTurn),
      onError: (error) => {
        this.markDegraded(run())
        this.deps.error(String(error))
      }
    })
  }

  // CODEX§47
  private listenToItsThread(run: CodexRun | undefined, threadId: unknown): void {
    const kept = run?.transport.kept()
    if (!run || !kept || typeof threadId !== 'string' || threadId !== run.info?.nativeSessionId)
      return
    const { port, token } = kept.server
    this.deps.pty.listenFor(
      run.tabId,
      listeningToItsThread(`ws://127.0.0.1:${port}`, token, threadId)
    )
  }

  // ADR-0039 CODEX§47
  private async serverStillRunning(
    machine: string,
    threadId: string,
    tabId: string
  ): Promise<{ serverKey: string; heldAtItsStart?: string[] }> {
    await this.sweptOnce(machine)
    const stopped = await this.stopWhatIsStillToStop(machine)
    const r = await this.machine(machine).run(
      serverOfThreadCmd(this.machineDeps().instance, threadId)
    )
    if (r.code !== 0 && !needsSignIn(r))
      throw new Error(
        `Could not ask ${machine} whether this session still runs there: ${problemOf(r)}`
      )
    const [key = '', ...env] = r.code === 0 ? r.stdout.toString('utf8').trim().split('\n') : []
    if (!key) return { serverKey: tabId }
    assertSafeNames(key)
    if (stopped && this.stillToStop(machine).includes(key))
      throw new Error(
        couldNotStopThere(
          machine,
          problemOf(stopped),
          this.findRow(this.keyOf(threadId, machine))?.title
        )
      )
    if ([...this.runs.values()].some((r) => r.machine === machine && r.serverKey === key))
      return { serverKey: tabId }
    letTheTabItRanUnderSpeakFor(env, tabId)
    markAttached(tabId, true)
    const held = env.filter((l) => l.startsWith(HELD_FOLDER))
    return { serverKey: key, heldAtItsStart: held.map((l) => l.slice(HELD_FOLDER.length)) }
  }

  // ADR-0062
  async takeBack({ tabId, facts }: TabTakenBack): Promise<void> {
    const handle = this.deps.pty.get(tabId)
    if (!handle) return
    const known = facts as CodexTabFacts | undefined
    if (!known) return handle.proc.hangUp()
    let run: CodexRun | undefined
    const observe = this.observing(() => run, undefined)
    const agent = known.agentTools ? this.deps.agent : undefined
    const tools = this.startOpenShim(
      undefined,
      undefined,
      (target) => observe({ type: 'open', target }),
      agent && ((dir, name, raw) => agent.answer(tabId, dir, name, raw)),
      known.shim
    )
    const observer = this.observerOf(
      observe,
      this.shellWroteFile(tabId, undefined),
      undefined,
      () => run,
      true
    )
    observer.approverPickedInThisTab = known.approverPickedInThisTab
    observer.limitsPickedInThisTab = known.limitsPickedInThisTab
    const thePersonLetsApprove =
      known.thePersonLetsApprove ?? (await this.whoThePersonLetsApproveHere(known))
    let transport: CodexTransport
    try {
      transport = await this.transportOf(observer, () => run, {
        ...known.serverOptions,
        beforeAThreadOpens: this.beforeAThreadOpens(() => run),
        outlivesKoloft: known.kept
      })
    } catch (error) {
      tools.release()
      handle.proc.hangUp()
      throw error
    }
    run = {
      tabId,
      cwd: known.cwd,
      workspace: known.workspace,
      resource: known.resourceId ? this.store.getResource(known.resourceId) : undefined,
      observer,
      transport,
      explicitStop: false,
      resumeKey: known.sessionKey,
      launchName: known.launchName,
      account: known.account,
      permission: known.permission,
      bypassing: known.bypassing,
      tookUpAConversation:
        known.tookUpAConversation ?? namesLimits(known.serverOptions.configOverrides),
      mayHoldAPickNobodyNoted:
        known.mayHoldAPickNobodyNoted ?? known.tookUpAConversation === undefined,
      unaskedByAPick: known.unaskedByAPick,
      permissionOfEachItLeft: known.permissionOfEachItLeft ?? {},
      limitsNamedInEachItStarted: known.limitsNamedInEachItStarted ?? {},
      neverAskedBeforeAPick: new Set(),
      conductor: known.conductor,
      home: known.home,
      shim: known.shim,
      agentTools: known.agentTools,
      serverOptions: known.serverOptions,
      foldersHeldAtStart: known.foldersHeldAtStart ?? [],
      heldBack: known.heldBack,
      thePersonLetsApprove,
      releaseTools: tools.release
    }
    this.runs.set(tabId, run)
    if (run.heldBack || run.foldersHeldAtStart.length) void this.askAgainAboutTheProject(run)
    void this.bringBackTheScreen(run)
  }

  // CODEX§47
  private async bringBackTheScreen(run: CodexRun): Promise<void> {
    for (let look = 0; look < SCREEN_LOOKS_AFTER_TAKING_BACK; look++) {
      await sleep(SCREEN_LOOK_MS)
      if (this.runs.get(run.tabId) !== run || run.info) return
      const key = screenKeyThatReconnects(await this.deps.screenLines(run.tabId))
      if (key) this.deps.pty.write(run.tabId, key)
    }
    if (this.runs.get(run.tabId) === run && !run.info) this.deps.pty.get(run.tabId)?.proc.hangUp()
  }

  noteFactsForTheNextKoloft(): void {
    for (const run of this.runs.values()) {
      const facts = this.factsOf(run)
      if (facts) this.deps.pty.noteAgentFacts(run.tabId, facts)
    }
  }

  private factsOf(run: CodexRun): CodexTabFacts | undefined {
    const kept = run.transport.kept()
    if (!kept || !run.shim || !run.serverOptions || run.machine) return undefined
    return {
      kept,
      serverOptions: run.serverOptions,
      foldersHeldAtStart: run.foldersHeldAtStart,
      heldBack: run.heldBack,
      thePersonLetsApprove: run.thePersonLetsApprove,
      approverPickedInThisTab: run.observer.approverPickedInThisTab,
      limitsPickedInThisTab: run.observer.limitsPickedInThisTab,
      tookUpAConversation: run.tookUpAConversation,
      permissionOfEachItLeft: run.permissionOfEachItLeft,
      limitsNamedInEachItStarted: run.limitsNamedInEachItStarted,
      mayHoldAPickNobodyNoted: run.mayHoldAPickNobodyNoted,
      unaskedByAPick: run.unaskedByAPick,
      cwd: run.cwd,
      workspace: run.workspace,
      resourceId: run.resource?.id,
      sessionKey: run.info?.sessionId ?? run.resumeKey,
      launchName: run.launchName,
      account: run.account,
      permission: run.permission,
      bypassing: run.bypassing,
      conductor: run.conductor,
      home: run.home,
      shim: run.shim,
      agentTools: !!run.agentTools
    }
  }

  get cliBinary(): string | undefined {
    return this.program.binary
  }

  // CODEX§15
  private envFor(
    home: string | undefined,
    processEnv = this.program.env
  ): NodeJS.ProcessEnv | undefined {
    return home ? { ...processEnv, CODEX_HOME: home } : processEnv
  }

  // CODEX§27
  private async trustKoloftHooks(
    launch: CodexProcessOptions,
    configFile: string,
    wanted: KoloftHook[]
  ): Promise<Set<string>> {
    const onDisk = wanted.filter((w) => {
      const hook = this.listedHooks.get(w.command)
      return !!hook && codexHookTrusted(configFile, hook.key, hook.currentHash)
    })
    if (onDisk.length === wanted.length) return new Set(wanted.map((w) => w.command))
    return this.askHookTrust(
      { ...launch, configOverrides: [...(launch.configOverrides ?? []), ...hookOverrides(wanted)] },
      configFile,
      wanted
    )
  }

  // CODEX§27
  private async askHookTrust(
    launch: CodexProcessOptions,
    configFile: string,
    wanted: KoloftHook[]
  ): Promise<Set<string>> {
    const rpc = new CodexRpc(launch)
    try {
      const listed = (): Promise<ListedHook[]> => this.listHooks(rpc, launch.cwd, wanted)
      const first = await listed()
      const untrusted = first.filter((h) => h.trustStatus !== 'trusted')
      for (const h of untrusted)
        try {
          acceptCodexHookTrust(configFile, h.key, h.currentHash)
        } catch {}
      const now = untrusted.length ? await listed() : first
      return new Set(now.filter((h) => h.trustStatus === 'trusted').map((h) => h.command))
    } finally {
      await rpc.close().catch(() => {})
    }
  }

  // ADR-0039 CODEX§27
  private async koloftHookStates(
    wanted: KoloftHook[],
    binary: string,
    env: NodeJS.ProcessEnv | undefined
  ): Promise<ListedHook[]> {
    const known = wanted.flatMap((w) => this.listedHooks.get(w.command) ?? [])
    if (known.length === wanted.length) return known
    const rpc = new CodexRpc({
      binary,
      env,
      cwd: os.homedir(),
      configOverrides: hookOverrides(wanted)
    })
    try {
      return await this.listHooks(rpc, os.homedir(), wanted)
    } finally {
      await rpc.close().catch(() => {})
    }
  }

  // CODEX§27
  private async listHooks(rpc: CodexRpc, cwd: string, wanted: KoloftHook[]): Promise<ListedHook[]> {
    const hooks = koloftHooksIn(
      await rpc.request('hooks/list', { cwds: [cwd] }).catch(() => undefined),
      wanted
    )
    for (const hook of hooks) this.listedHooks.set(hook.command, hook)
    return hooks
  }

  // CODEX§16
  private machineRpc(
    machine: string,
    command = machineAppServerCmd(this.machineDeps().instance),
    startsAgainAfter?: CodexProcessOptions['startsAgainAfter']
  ): CodexRpc {
    return new CodexRpc({
      binary: 'ssh',
      args: [...this.machine(machine).sshArgs(true), machine, command],
      cwd: os.homedir(),
      started: (ssh) => this.machine(machine).noteRoomWhenItEnds(ssh),
      startsAgainAfter
    })
  }

  // ADR-0039
  private async withMachineRpc<T>(machine: string, use: (rpc: CodexRpc) => Promise<T>): Promise<T> {
    await this.machine(machine).ready()
    await this.sweptOnce(machine)
    return this.machineSideServers.ask(machine, use)
  }

  // CODEX§16 CODEX§28
  private async listedWhereACodexHomeIs(
    machine: string
  ): Promise<ListedThread[] | null | undefined> {
    await this.machine(machine).ready()
    await this.sweptOnce(machine)
    const command = appServerWhereACodexHomeIsCmd(this.machineDeps().instance)
    return this.machineSideServers
      .ask(machine, listThreads, () =>
        this.machineRpc(machine, command, (error) => exitedWith(error, 1))
      )
      .catch((error) => (exitedWith(error, NO_CODEX_HOME_EXIT) ? null : undefined))
  }

  private withRpcFor<T>(
    key: string,
    home: string | undefined,
    use: (rpc: CodexRpc) => Promise<T>
  ): Promise<T> {
    const machine = hostOfKey(key)
    return machine ? this.withMachineRpc(machine, use) : this.withRpc(home, use)
  }

  // ADR-0039 CODEX§15 CODEX§16
  private machineLogin(home: string): MachineLogin {
    const read = (): LoginParams | undefined => {
      let auth: Record<string, unknown>
      try {
        auth = record(JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8')))
      } catch {
        return undefined
      }
      const tokens = record(auth.tokens)
      if (typeof tokens.access_token === 'string' && typeof tokens.account_id === 'string')
        return {
          type: 'chatgptAuthTokens',
          accessToken: tokens.access_token,
          chatgptAccountId: tokens.account_id,
          chatgptPlanType: null
        }
      return typeof auth.OPENAI_API_KEY === 'string'
        ? { type: 'apiKey', apiKey: auth.OPENAI_API_KEY }
        : undefined
    }
    return {
      params: async () => read(),
      refreshed: async (stale) => {
        let now = read()
        if (!now?.accessToken || now.accessToken === stale) {
          await this.rereadSignIn(home)
          await this.withRpc(home, (rpc) => rpc.request('account/read', { refreshToken: true }))
          now = read()
        }
        if (!now?.accessToken || now.accessToken === stale)
          throw new Error('The Codex account on this Mac could not renew its sign-in.')
        return {
          accessToken: now.accessToken,
          chatgptAccountId: now.chatgptAccountId,
          chatgptPlanType: now.chatgptPlanType
        }
      }
    }
  }

  private rpc(home: string | undefined): CodexRpc {
    return new CodexRpc({ binary: this.program.binary!, env: this.envFor(home), cwd: os.homedir() })
  }

  private async binaryOrThrow(): Promise<string> {
    if (!this.program.binary && !(await this.availability()).available)
      throw new Error('Codex CLI is unavailable.')
    return this.program.binary!
  }

  private async withRpc<T>(
    home: string | undefined,
    use: (rpc: CodexRpc) => Promise<T>
  ): Promise<T> {
    await this.binaryOrThrow()
    try {
      return await this.sideServers.ask(home, use)
    } catch (error) {
      this.program.noteGone(error)
      throw error
    }
  }

  // CODEX§15
  rereadSignIn(home: string): Promise<void> {
    return this.sideServers.forget(home)
  }

  leftSomeRunningWithNoTab(): boolean {
    return this.serversWithNoTab(['runs']).length > 0
  }

  hasProcesses(endsToo = A_QUIT_ENDS_EVERYTHING): boolean {
    return (
      super.hasProcesses() ||
      this.sideServers.anyOpen ||
      this.machineSideServers.anyOpen ||
      (endsToo.whatIsNotBackYet && this.serversWithNoTab().length > 0)
    )
  }

  showsPromptBeforeBind(): boolean {
    return false
  }

  // ADR-0039 CODEX§16
  noticeRemoteExits(): void {}

  mirrorPulled(): void {}

  foldersToMirrorFrom(host: string, landing: string): MirrorFolder[] {
    return this.machinesWithTabs().includes(host) || this.hasHistoryOn(host)
      ? codexUsageFolders(landing)
      : []
  }

  // ADR-0039 CODEX§16
  tmuxOfTab(): undefined {
    return undefined
  }

  // ADR-0039 CODEX§16
  tabOfTmuxSession(): undefined {
    return undefined
  }

  // ADR-0039 CODEX§16
  sessionsRunningOnTheMachine(workspace: string): string[] {
    const left = this.serversLeftWithNoTab.get(parseRemoteKey(workspace)?.host ?? '')
    return left ? this.rows(workspace).flatMap((r) => (left.has(r.id) ? [r.id] : [])) : []
  }

  // ADR-0039 CODEX§16
  async endOnTheMachine(host: string, key: string): Promise<boolean> {
    const problem = await this.stopServerLeftWithNoTab(host, key)
    if (problem) this.stillRunningOn(host, problem, this.findRow(key)?.title)
    return !!problem
  }

  private async stopServerLeftWithNoTab(host: string, key: string): Promise<string | undefined> {
    const tabId = this.serversLeftWithNoTab.get(host)?.get(key)
    if (!tabId) return undefined
    const r = await this.stopOnMachine(host, [tabId])
    return r.code === 0 ? undefined : problemOf(r)
  }

  goneFromTheMachine(host: string, key: string): boolean {
    return !this.serversLeftWithNoTab.get(host)?.has(key)
  }

  async deliver(): Promise<false> {
    return false
  }

  async stopAll(
    endsToo: WhatAQuitEndsToo = A_QUIT_ENDS_EVERYTHING,
    deadlineMs = 5000
  ): Promise<void> {
    this.machineServersOutliveKoloft = !endsToo.serversKeptOnMachines
    const withNoTab = endsToo.whatIsNotBackYet ? this.serversWithNoTab() : []
    await Promise.all([
      super.stopAll(endsToo, deadlineMs),
      within(
        Promise.all(withNoTab.map(([machine, keys]) => this.stopOnMachine(machine, keys))),
        deadlineMs,
        'the machines that hold Codex sessions with no tab'
      ).catch(() => {}),
      this.sideServers.closeAll(),
      this.machineSideServers.closeAll()
    ])
  }

  // CODEX§16
  private async machineConfigAt(
    machine: string,
    cwd: string,
    version: string
  ): Promise<ConfigRead> {
    const there = this.machine(machine)
    const found = await there
      .ready()
      .then(() =>
        there.sh(CODEX_THERE_BEFORE_THE_OWNERS_CONFIG_IS_READ, [version, cwd], {
          timeoutMs: A_FIRST_CODEX_INSTALL_ON_A_MACHINE_ENDS_WITHIN_MS
        })
      )
      .catch(() => undefined)
    if (found && needsSignIn(found) && !this.machineSideServers.isOpen(machine))
      return { mayHoldSettings: true, unread: READ_ONCE_SIGNED_IN }
    const [realCwd = '', projectFolder, configThere] =
      found?.stdout.toString('utf8').split('\n') ?? []
    const read = await configReadThrough((ask) => this.withMachineRpc(machine, ask), realCwd || cwd)
    return {
      realCwd: realCwd || cwd,
      mayHoldSettings: projectFolder !== '',
      ...(configThere === NO_CODEX_CONFIG_THERE && { config: {} }),
      ...read
    }
  }

  // CODEX§11 CODEX§16 CODEX§17 CODEX§38 ADR-0069
  private async projectHere(
    { cwd, workspace, home, bypassing }: ProjectPlace,
    version: string,
    { trustedOnMachine = [], heldAtStart = [] }: TabSoFar = {}
  ): Promise<ProjectHere> {
    const machine = parseRemoteKey(cwd)?.host
    const bareCwd = barePath(cwd)
    const outsideEveryProject = (): Promise<Record<string, unknown> | undefined> =>
      this.configAt(home, OUTSIDE_EVERY_PROJECT).then(
        ({ config, layers }) => config && withTheSandboxOfTheNearestFile(config, layers)
      )
    const [read, accountOnAMachine] = machine
      ? await Promise.all([
          this.machineConfigAt(machine, bareCwd, version),
          outsideEveryProject().then((read) => read ?? AN_ACCOUNT_THAT_CANNOT_BE_READ_COUNTS_AS)
        ])
      : [await this.localProjectAt(home, cwd), {}]
    const { realCwd = bareCwd, layers, rules = [], unread } = read
    const thePersonsHome = machine ? machineUsersHome(layers) : realpathSafe(os.homedir())
    const thePersonsOwn = thePersonsHome && path.posix.join(thePersonsHome, '.codex')
    const trustedNow = trustedOnMachine.map((dir) => (dir === bareCwd ? realCwd : dir))
    const project = projectSettings(layers, trustedNow)
    const withoutTheProject = layers
      ? configWithoutTheProject(layers)
      : (!machine && (await outsideEveryProject())) || {}
    const account = machine ? accountOnAMachine : withoutTheProject
    const settings = bypassing
      ? []
      : settingsThatLetCodexDoMore(layers, rules, account, thePersonsOwn)
    const agreed = settings.length
      ? this.deps.projectSettings.agreedTo(workspace, this.id, settings)
      : 'yes'
    const neverTrusted = projectLayers(layers, thePersonsOwn)
      .filter(({ loads }) => !loads)
      .map(({ codexFolder }) => path.posix.dirname(codexFolder))
      .filter((dir) => !trustedNow.includes(dir))
    const here = {
      ...read,
      workspace,
      realCwd,
      accountOnAMachine,
      project,
      withoutTheProject,
      settings,
      agreed,
      neverTrusted
    }
    const answered = settings.length > 0 && agreed !== 'not answered'
    const codexTrustsItAlready = async (): Promise<boolean> =>
      projectLayers(layers, thePersonsOwn).length > 0
        ? !neverTrusted.length
        : trustedNow.includes(realCwd) || (await this.trustsFolderAs(home, cwd))
    const cannotTell = !!unread && !!read.mayHoldSettings
    const folders = foldersToHold([bareCwd, realCwd], thePersonsHome)
    const heldUntilItStartsAgain =
      heldAtStart.length > 0 && folders.every((dir) => heldAtStart.includes(dir))
    if (bypassing || (agreed === 'yes' && !cannotTell && !heldUntilItStartsAgain)) return here
    return {
      ...here,
      ...(layers !== undefined && { config: withoutTheProject }),
      held: {
        folders,
        newThreadsRunWith: limitsWithoutTheProject(account, project, {
          trusted: answered || (await codexTrustsItAlready()),
          codexReadsTheAccount: !machine
        })
      }
    }
  }

  // ADR-0069
  private async toldThatItIsHeldBack(
    machine: string | undefined,
    { realCwd, withoutTheProject, project }: ProjectHere
  ): Promise<string> {
    const files = await readProjectDocs(
      machine ? this.machine(machine) : THIS_MAC,
      realCwd,
      withoutTheProject,
      project.trustedOrNot
    ).catch((error) => {
      this.deps.error(couldNotReadItsAgentsMd(errorText(error)))
      return []
    })
    return theProjectIsHeldBack(files)
  }

  private async localProjectAt(home: string, cwd: string): Promise<ConfigRead> {
    const realCwd = realpathSafe(cwd)
    const read = await this.configAt(home, cwd)
    const folders = foldersToHold([realCwd], os.homedir())
    return {
      ...read,
      realCwd,
      mayHoldSettings: folders.some((dir) => fs.existsSync(path.join(dir, '.codex')))
    }
  }

  // ADR-0069
  private beforeAThreadOpens(run: () => CodexRun | undefined): BeforeAThreadOpens {
    return async (method, params) => {
      const tab = run()
      if (!tab) return params
      const permission = this.permissionItOpensWith(tab, method, params)
      const asANewTab = this.startsAsANewTab(tab, method, params)
      const opensWith = (request: Record<string, unknown>): Record<string, unknown> => {
        if (asANewTab) tab.startsNext = { permission, limits: limitsNamedIn(request) }
        const threadId = String(params.threadId)
        return method !== 'thread/start' && itsServerMayNameLimits(tab)
          ? { ...request, ...tab.limitsNamedInEachItStarted[threadId] }
          : request
      }
      const heldAtStart = tab.foldersHeldAtStart.length > 0
      if (permission === 'bypass' && !(asANewTab && heldAtStart)) {
        if (!tab.tookUpAConversation || params.ephemeral === true) return params
        tab.projectOfItsThread = undefined
        if (!heldAtStart)
          await this.tellThroughItsHooks(tab, method, undefined).catch((error) =>
            this.deps.error(couldNotTellThatItIsHeldBack(errorText(error)))
          )
        return opensWith(
          asANewTab && !this.namesWhatThePersonPicked(tab, params)
            ? { ...params, ...namedLimits(PERMISSIONS.bypass!) }
            : params
        )
      }
      const cwd = this.whereItOpens(tab.cwd, params)
      const here = await this.projectAsAThreadOpens(tab, cwd)
      tab.projectOfItsThread = here
      const held = params.ephemeral !== true && !!here.held
      const heldBack = held ? await this.toldThatItIsHeldBack(tab.machine, here) : undefined
      if (params.ephemeral !== true)
        await this.tellThroughItsHooks(tab, method, heldBack).catch((error) =>
          this.deps.error(couldNotTellThatItIsHeldBack(errorText(error)))
        )
      const limits = asANewTab ? await this.limitsOfANewTab(tab, params, permission, cwd, here) : {}
      if (!here.held) return opensWith({ ...params, ...limits })
      if (this.runs.get(tab.tabId) === tab && !tab.stopping) this.askAboutTheProject(tab, here)
      const { folders } = here.held
      const { project, withoutTheProject } = here
      const overrides = tab.serverOptions?.configOverrides ?? []
      return opensWith({
        ...params,
        ...(heldBack && {
          developerInstructions: withTheProjectHeldBack(
            params.developerInstructions,
            overrides,
            withoutTheProject,
            heldBack
          )
        }),
        ...(method === 'thread/start'
          ? {
              ...limitsOfANewThread(
                params,
                project.trustedOrNot,
                limitsWhileHeld({ permission }, here.held),
                tab.observer.limitsPickedInThisTab
              ),
              ...limits
            }
          : { runtimeWorkspaceRoots: params.runtimeWorkspaceRoots ?? [barePath(cwd)] }),
        ...(!folders.every((dir) => tab.foldersHeldAtStart.includes(dir)) && {
          config: {
            ...record(params.config),
            projects: heldInARequest(folders),
            mcp_servers: {
              ...record(record(params.config).mcp_servers),
              ...serversThatOnlyTheProjectStarts(overrides, withoutTheProject)
            }
          }
        })
      })
    }
  }

  private async projectAsAThreadOpens(tab: CodexRun, cwd: string): Promise<ProjectHere> {
    const { lookedJustBeforeItsStart: look, projectOfItsThread } = tab
    tab.lookedJustBeforeItsStart = undefined
    if (projectOfItsThread && look?.cwd === cwd && Date.now() - look.at < A_LOOK_STAYS_FRESH_MS)
      return projectOfItsThread
    const workspace = cwd === tab.cwd ? tab.workspace : this.workspaceFor(cwd)
    const here = await this.projectHere(
      { cwd, workspace, home: tab.home, bypassing: false },
      this.program.version!,
      { heldAtStart: tab.foldersHeldAtStart }
    )
    this.sayWhenUnread(here)
    return here
  }

  private whereItOpens(tabsCwd: string, params: Record<string, unknown>): string {
    const machine = parseRemoteKey(tabsCwd)?.host
    const named = nonEmptyString(params.cwd)
    if (named) return machine ? this.machineDeps().keyed(machine, named) : named
    const threadId = nonEmptyString(params.threadId)
    return (threadId && this.history.get(this.keyOf(threadId, machine))?.cwd) || tabsCwd
  }

  private sayWhenUnread({ held, unread }: ProjectHere): void {
    if (held && unread) this.deps.error(couldNotReadTheProject(unread))
  }

  // ADR-0063 ADR-0069
  toldBesidesTheWorkspace(tabId: string): string[] {
    const heldBack = this.runs.get(tabId)?.heldBack
    return heldBack ? [heldBack] : []
  }

  // ADR-0063 ADR-0069
  private async tellThroughItsHooks(
    run: CodexRun,
    method: string,
    heldBack: string | undefined
  ): Promise<void> {
    const before = run.heldBack
    if (!before && !heldBack) return
    run.heldBack = heldBack
    try {
      const text = await this.deps.standingTextOf(run.tabId)
      if (text === undefined) return
      const itsRequestSaysIt = method === 'thread/start' || before === heldBack
      const standing = { text, ...(!itsRequestSaysIt && { resumes: TOLD_TO_NONE_YET }) }
      if (run.machine) {
        const script = renewStandingScript(this.machineDeps().instance, run.serverKey!, standing)
        const { code, stderr } = await this.machine(run.machine).sh(script, [])
        if (code !== 0) throw new Error(stderr)
      } else if (this.deps.hookRegDir)
        renewBothStandingFiles(this.deps.hookRegDir, run.tabId, standing)
    } catch (error) {
      run.heldBack = before
      throw error
    }
  }

  protected override onceItRuns(run: CodexRun): void {
    if (run.projectOfItsThread?.held) this.askAboutTheProject(run, run.projectOfItsThread)
  }

  // ADR-0069
  private askAboutTheProject(
    run: CodexRun,
    { workspace, agreed, settings, neverTrusted }: ProjectHere
  ): void {
    if (agreed !== 'not answered') return
    this.deps.projectSettings.ask(run.tabId, workspace, this.id, {
      settings,
      offWithoutThem: OFF_WITHOUT_THE_PROJECT,
      startsAgainAfterANoToo: neverTrusted.length > 0
    })
  }

  async projectSettingsIn(workspace: string): Promise<ProjectSettingsQuestion | null> {
    await this.binaryOrThrow()
    const home = this.deps.pickHome()?.home
    if (!home) return null
    const place = { cwd: workspace, workspace, home, bypassing: false }
    const { settings, unread } = await this.projectHere(place, this.program.version!)
    if (unread) throw new Error(unread)
    return settings.length
      ? { settings, offWithoutThem: OFF_WITHOUT_THE_PROJECT, startsAgainAfterANoToo: false }
      : null
  }

  private async askAgainAboutTheProject(run: CodexRun): Promise<void> {
    const here = await this.projectHere({ ...run, bypassing: false }, this.program.version!)
    if (!run.stopping && !run.explicitStop) this.askAboutTheProject(run, here)
  }

  // ADR-0069 CODEX§11
  private async settleLimitsAfterTheAnswer(
    run: CodexRun,
    { thread, change, limits }: Omit<ThreadOpened, 'type'>
  ): Promise<void> {
    const { transport, projectOfItsThread: here } = run
    if (!here || change !== 'switch') return
    const { project, withoutTheProject, held, settings, agreed, accountOnAMachine } = here
    const answered = settings.length > 0 && agreed !== 'not answered'
    const now = { ...(held ? withoutTheProject : here.config), ...accountOnAMachine }
    const tookBackWhatTheProjectGave =
      held &&
      !run.unaskedByAPick &&
      limitsTheProjectGave(
        limits,
        project.trustedOrNot,
        limitsWhileHeld(run, held),
        withoutTheProject,
        foldersKoloftLetsItWriteIn(run, here)
      )
    if (tookBackWhatTheProjectGave && run.tookUpAConversation) run.bypassing = false
    const update =
      tookBackWhatTheProjectGave || (answered && noLongerAsksAboutEachCommand(limits, now))
    if (!update) return
    await transport
      .request('thread/settings/update', { threadId: thread.id, ...update })
      .catch((error) => this.deps.error(couldNotSetTheLimits(errorText(error))))
  }

  // ADR-0028 CODEX§17
  private koloftsWordsStillWaiting(key: string, home: string): Promise<string | undefined> {
    const read = (): Promise<string> =>
      this.withRpcFor(key, home, async (rpc) => {
        let lines = ''
        const threadId = this.nativeId(key)
        for await (const queued of everyPage(rpc, 'thread/queue/list', { threadId }))
          lines += linesOfKoloftsOwnWords(queued)
        return lines
      })
    // CODEX§28
    return read()
      .catch(read)
      .catch(() => undefined)
  }

  private configAt(home: string, cwd: string): Promise<ConfigRead> {
    return configReadThrough((ask) => this.withRpc(home, ask), cwd)
  }

  private browserOverrides(config: Record<string, unknown>): string[] {
    const cacheDir = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')
    fs.mkdirSync(cacheDir, { recursive: true })
    return [
      ...playwrightMcpOverrides(config.mcp_servers),
      playwrightCacheRootOverride(config.sandbox_workspace_write, cacheDir)
    ]
  }

  // CODEX§14
  listedModels(home: string | undefined): Promise<ListedModel[]> {
    return this.withRpc(home, (rpc) => rpc.request('model/list', {})).then(codexListedModels)
  }

  // CODEX§15
  async readAccount(home: string): Promise<{ signedIn: boolean; apiKey?: true; limits?: unknown }> {
    return this.withRpc(home, async (rpc) => {
      const account = record(await rpc.request('account/read', {}))
      if (!account.account) return { signedIn: false }
      if (record(account.account).type === 'apiKey') return { signedIn: true, apiKey: true }
      return { signedIn: true, limits: await rpc.request('account/rateLimits/read', {}) }
    })
  }

  // CODEX§15
  async storeApiKey(home: string, key: string): Promise<void> {
    const binary = await this.binaryOrThrow()
    await pipeSecretTo(binary, ['login', '--with-api-key'], this.envFor(home), key)
    await this.rereadSignIn(home)
  }

  // CODEX§15
  async useResetCredit(home: string): Promise<CodexResetOutcome> {
    const done = record(
      await this.withRpc(home, (rpc) =>
        rpc.request('account/rateLimitResetCredit/consume', { idempotencyKey: randomUUID() })
      )
    )
    return CODEX_RESET_OUTCOMES.find((o) => o === done.outcome) ?? 'failed'
  }

  // CODEX§15
  protected async listHistory(): Promise<HistoryListing<CodexThread>> {
    const local = await this.withRpc(undefined, (rpc) => listThreads(rpc))
    const onMachines = [...this.history].flatMap(([key, entry]) =>
      hostOfKey(key) ? [{ key, entry, archived: this.archivedIds.has(key) }] : []
    )
    return { entries: [...this.listedOn(undefined, local), ...onMachines], listedHosts: [] }
  }

  private listedOn(
    machine: string | undefined,
    threads: ListedThread[]
  ): { key: string; entry: CodexThread; archived: boolean }[] {
    return threads.map(({ thread, archived }) => ({
      key: codexSessionKey(thread.id, machine),
      entry: machine ? { ...thread, cwd: this.machineDeps().keyed(machine, thread.cwd) } : thread,
      archived
    }))
  }

  // CODEX§16
  async refreshMachineHistory(machine: string, force = false): Promise<void> {
    const state = this.machineHistory.get(machine) ?? { at: 0 }
    this.machineHistory.set(machine, state)
    if (state.reading) return state.reading
    if (!force && Date.now() - state.at < MACHINE_HISTORY_FRESH_MS) {
      if (state.error) throw state.error
      return
    }
    state.reading = this.readMachineHistory(machine)
      .then(
        () => {
          state.error = undefined
        },
        (error: unknown) => {
          state.error = error
          throw error
        }
      )
      .finally(() => {
        state.reading = undefined
        state.at = Date.now()
      })
    return state.reading
  }

  async relistMachine(
    machine: string,
    { firstAnswer, namesAreThere } = { firstAnswer: false, namesAreThere: true }
  ): Promise<true | MachineDidNotAnswer> {
    if (
      firstAnswer &&
      !namesAreThere &&
      !this.machineHistory.has(machine) &&
      !this.hasAnUnnamedSessionOn(machine)
    )
      return true
    await this.machineHistory.get(machine)?.reading?.catch(() => undefined)
    if (this.shuttingDown) return true
    return this.refreshMachineHistory(machine, true).then(
      () => true as const,
      (error) => {
        const unanswered = whyNoAnswer(error)
        if (unanswered) return unanswered
        if (firstAnswer) console.error(`[koloft] Codex on ${machine} could not list: ${error}`)
        else this.deps.error(String(error))
        return true
      }
    )
  }

  private hasAnUnnamedSessionOn(machine: string): boolean {
    return this.store
      .listMembers()
      .some((m) => hostOfKey(m.key) === machine && isPlaceholderSessionTitle(m.title))
  }

  private async readMachineHistory(machine: string): Promise<void> {
    const startedAt = Date.now()
    // CODEX§16
    const lineWasOpen = this.machineSideServers.isOpen(machine)
    const reachedBefore = this.machinesSwept.has(machine) && this.machineDeps().connected(machine)
    const onItsLine =
      lineWasOpen || reachedBefore ? await this.listedWhereACodexHomeIs(machine) : undefined
    if (this.shuttingDown) return
    const noHome = onItsLine === null
    let threads = onItsLine ?? []
    let homeThere = threads.length > 0 || (!!onItsLine && !lineWasOpen)
    if (!homeThere && !noHome) {
      const home = await this.machine(machine).run(HAS_CODEX_HOME_CMD)
      if (needsSignIn(home)) throw new WantsSignIn(problemOf(home))
      if (sshLinkBroke(home)) throw noAnswerFrom(home, problemOf(home))
      homeThere = home.code === 0
      threads = homeThere ? (onItsLine ?? (await this.withMachineRpc(machine, listThreads))) : []
    }
    if (this.shuttingDown) return
    const others = (key: string): boolean => hostOfKey(key) !== machine
    this.history = new Map([...this.history].filter(([key]) => others(key)))
    this.archivedIds = new Set([...this.archivedIds].filter(others))
    for (const { key, entry, archived } of this.listedOn(machine, threads)) {
      this.history.set(key, entry)
      if (archived) this.archivedIds.add(key)
    }
    if (homeThere) this.listedAt.set(machine, startedAt)
    else this.listedAt.delete(machine)
    this.rememberListedTitles(startedAt, machine)
    this.changed()
  }

  async historyRows(workspace: string): Promise<BackendSessionRow[]> {
    const machine = parseRemoteKey(workspace)?.host
    if (!machine) return super.historyRows(workspace)
    await this.refreshMachineHistory(machine)
    return this.rows(workspace).filter(
      (r) => !r.running && !this.members().has(r.id) && !this.archivedIds.has(r.id)
    )
  }

  stop(tabId: string, nativeExitCode?: number, restarting = false): Promise<void> {
    const machine = this.runs.get(tabId)?.machine
    const stopped = super.stop(tabId, nativeExitCode, restarting)
    const state = machine && this.machineHistory.get(machine)
    if (restarting && state) state.at = 0
    else if (machine)
      void stopped.then(
        () => this.relistMachine(machine),
        () => {}
      )
    return stopped
  }

  // CODEX§24
  async searchSnippets(term: string, signal?: AbortSignal): Promise<SaidHit[]> {
    if (!(await this.availability()).available) return []
    return this.withRpc(undefined, (rpc) =>
      searchThreads(rpc, term, signal, (id) => codexSessionKey(id))
    ).catch(() => [])
  }

  // CODEX§16 CODEX§24
  async searchMachines(
    keys: string[],
    term: string,
    signal: AbortSignal,
    found: (hit: SaidHit) => void
  ): Promise<void> {
    const wanted = new Set(keys)
    const machines = new Set(keys.flatMap((key) => hostOfKey(key) ?? []))
    await Promise.all(
      [...machines]
        .filter((machine) => !!this.deps.machine?.connected(machine))
        .map(async (machine) => {
          if (signal.aborted || this.shuttingDown) return
          const wantedKey = (id: string): string | undefined => {
            const key = codexSessionKey(id, machine)
            return wanted.has(key) ? key : undefined
          }
          const hits = await this.withMachineRpc(machine, (rpc) =>
            searchThreads(rpc, term, signal, wantedKey)
          ).catch((): SaidHit[] => [])
          if (!signal.aborted) hits.forEach(found)
        })
    )
  }

  // CODEX§11
  permissionAResumeKeeps(key: string): LaunchPermission | undefined {
    const known = this.store.getMember(key)
    return known && (known.permission ?? 'default')
  }

  // CODEX§15
  async transcriptExists(key: string): Promise<boolean> {
    if (this.archivedIds.has(key)) return false
    const machine = hostOfKey(key)
    const listed = machine ? undefined : this.history.get(key)?.path
    if (listed && rolloutOnThisMac(listed)) return true
    const file = await this.rolloutOf(key)
    if (!file) return false
    if (!machine) return rolloutOnThisMac(file)
    const there = this.machine(machine)
    const found = await Promise.all(
      rolloutFiles(file).map(async (f) => (await there.sh('test -f "$1"', [f])).code === 0)
    )
    return found.includes(true)
  }

  private rolloutOf(key: string, home?: string): Promise<string | null | undefined> {
    return this.withRpcFor(key, home, async (rpc) => {
      const threadId = this.nativeId(key)
      const reply = record(await rpc.request('thread/read', { threadId, includeTurns: false }))
      return userThread(reply.thread)?.path
    })
  }

  openAsk(tabId: string): StoredAsk | undefined {
    return this.runs.get(tabId)?.observer.openAsk()
  }

  // CODEX§49
  async answerById(tabId: string, reply: string): Promise<AnsweredInPlace | false> {
    const sent = await this.sendById(tabId, reply)
    if (typeof sent === 'string') return { refused: sent }
    if (!sent) return false
    return 'questions' in sent ? { taken: 'watch' } : takenAfterTheNoKey(reply)
  }

  async closeQuestionsById(tabId: string): Promise<boolean | 'not-now'> {
    const sent = await this.sendById(tabId, CLOSES_THE_QUESTIONS)
    return typeof sent === 'string' ? 'not-now' : !!sent
  }

  // CODEX§49
  private async screenOnceTheBoxIsUp(
    tabId: string,
    observer: CodexObservation,
    ask: WaitingAsk
  ): Promise<string[]> {
    const giveUpAt = Date.now() + A_DUE_BOX_COMES_WITHIN_MS
    for (;;) {
      const lines = (await this.deps.screenLines(tabId)) ?? []
      const itsBoxIsUp = codexShowsAnAsk(lines) && !observer.aBoxUpNowIsTheOneJustAnswered()
      const mayStillCome = observer.itsBoxIsDue(ask.id) && Date.now() <= giveUpAt
      if (!lines.length || itsBoxIsUp || !mayStillCome) return lines
      await sleep(BOX_LOOK_MS)
    }
  }

  private async sendById(
    tabId: string,
    reply: string | typeof CLOSES_THE_QUESTIONS
  ): Promise<StoredAsk | 'on-its-way' | 'not-this-ask' | undefined> {
    const run = this.runs.get(tabId)
    const asked = run?.observer.askInLine()
    if (!run || !asked) return undefined
    const { observer, transport } = run
    const lines = await this.screenOnceTheBoxIsUp(tabId, observer, asked)
    const ask = observer.askInLine()
    if (ask?.named.id !== asked.named.id) return 'not-this-ask'
    if (reply === CLOSES_THE_QUESTIONS && observer.anotherAskWaitsToo()) return 'not-this-ask'
    if (observer.itsAnswerIsOnItsWay(ask.id)) return 'on-its-way'
    const aBoxIsUp = codexShowsAnAsk(lines)
    if (lines.length && !aBoxIsUp) observer.noBoxIsUp()
    if (aBoxIsUp && observer.onlyItsBoxCanBeUp(ask.id)) return undefined
    const answer = observer.answerById(ask.id, reply)
    if (!answer) return undefined
    if ('interruptTurn' in answer) {
      transport.request('turn/interrupt', answer.interruptTurn).catch(() => undefined)
      return ask.named
    }
    try {
      transport.answer(ask.id, answer.result)
    } catch (error) {
      observer.itsAnswerDidNotGo(ask.id)
      throw error
    }
    return ask.named
  }

  // CODEX§49
  showsABoxNobodyWaitsFor(tabId: string, lines: string[]): boolean {
    return codexShowsAnAsk(lines) && !!this.runs.get(tabId)?.observer.noAskWaits()
  }

  asksStill(tabId: string, askId: string): boolean {
    return !!this.runs.get(tabId)?.observer.asksStill(askId)
  }

  questionWentUnanswered(tabId: string): boolean {
    return !!this.runs.get(tabId)?.observer.questionWentUnanswered()
  }

  turnsOf(key: string, n: number): Turn[] | undefined {
    return this.liveTurns(key)?.last(n)
  }

  private liveTurns(key: string): TurnLog | undefined {
    return [...this.runs.values()].find((r) => r.info?.sessionId === key)?.observer.turns
  }

  async readTurns(key: string, n: number): Promise<Turn[]> {
    return (await this.storedTurns(key)).last(n)
  }

  async readTurnsInOrder(key: string, n: number): Promise<TurnInOrder[]> {
    const live = this.liveTurns(key)
    const stored = await (live
      ? this.threadTurns(key, this.deps.homeOf(key)).catch(() => undefined)
      : this.storedTurns(key))
    const turns = storedThenLive(
      stored?.inOrder(MAX_READ_TURNS) ?? [],
      live?.inOrder(MAX_READ_TURNS) ?? []
    )
    const questions = await this.questionsOf(key).catch((error): MessageOrQuestion[] => {
      if (!this.questionsUnreadable.has(key))
        this.deps.error(
          `Koloft could not read the questions this Codex session asked: ${errorText(error)}`
        )
      this.questionsUnreadable.add(key)
      return []
    })
    return withQuestions(turns, questions).slice(-n)
  }

  // CODEX§19 CODEX§20
  private async questionsOf(key: string): Promise<MessageOrQuestion[]> {
    const file = this.history.get(key)?.path ?? (await this.rolloutOf(key, this.deps.homeOf(key)))
    if (!file) return []
    const machine = hostOfKey(key)
    return questionsInRollout(
      machine
        ? await linesOnTheMachine(this.machine(machine), barePath(file))
        : await linesHere(file)
    )
  }

  // CODEX§15 CODEX§19
  private async storedTurns(key: string): Promise<TurnLog> {
    const machine = hostOfKey(key)
    if (machine) return this.turnsAnyCodexTookOn(machine, key)
    const turns = await this.threadTurns(key, this.deps.homeOf(key)).catch(() => undefined)
    if (turns?.last(1).length) return turns
    await this.indexInDefaultHome(this.nativeId(key))
    return this.threadTurns(key)
  }

  // CODEX§19
  private threadTurns(key: string, home?: string): Promise<TurnLog> {
    return this.withRpcFor(key, home, (rpc) => turnsOfThread(rpc, this.nativeId(key)))
  }

  // CODEX§16 CODEX§47
  private async turnsAnyCodexTookOn(machine: string, key: string): Promise<TurnLog> {
    try {
      return await this.readWithoutHolding(machine, key, async (rpc) => {
        return turnsOfThread(rpc, this.nativeId(key))
      })
    } catch (error) {
      console.error(`[koloft] Codex on ${machine} could not read ${key} aside: ${error}`)
      const turns = await this.threadTurns(key)
      if (!turns.last(1).length) throw error
      return turns
    }
  }

  // CODEX§16 CODEX§47
  private async readWithoutHolding<T>(
    machine: string,
    key: string,
    read: (rpc: CodexRpc, resumed: Record<string, unknown>) => Promise<T>
  ): Promise<T> {
    const there = this.machine(machine)
    await there.ready()
    const realDir = async (cwd: string): Promise<string> =>
      (await there.sh('cd "$1" && pwd -P', [cwd])).stdout.toString().trim()
    const threadId = this.nativeId(key)
    const rpc = this.machineRpc(machine, READS_WITHOUT_HOLDING_CMD)
    try {
      const config = await ownMcpServersOff(rpc)
      for (const source of await threadsItWasForkedFrom(rpc, threadId))
        await loadHeldBack(rpc, source, realDir, config).catch(() => {})
      return await read(rpc, await loadHeldBack(rpc, threadId, realDir, config))
    } finally {
      await rpc.close().catch(() => {})
    }
  }

  // CODEX§15
  private indexInDefaultHome(threadId: string): Promise<void> {
    let loading = this.resumedInDefaultHome.get(threadId)
    if (!loading) {
      loading = this.loadInDefaultHome(threadId).catch((error) => {
        this.program.noteGone(error)
        console.error(`[koloft] Codex could not load ${threadId} in the default home: ${error}`)
      })
      this.resumedInDefaultHome.set(threadId, loading)
    }
    return loading
  }

  private async loadInDefaultHome(threadId: string): Promise<void> {
    await this.binaryOrThrow()
    const rpc = this.rpc(undefined)
    try {
      await loadHeldBack(rpc, threadId, async (cwd) => realpathSafe(cwd))
    } finally {
      await rpc.close().catch(() => {})
    }
  }

  // CODEX§14
  private async newerModelToResumeOn(
    { resumeSessionId: key, model, effort }: CreateTabOptions,
    home: string
  ): Promise<OwnPick | undefined> {
    if (!key || model) return undefined
    const read = (rpc: CodexRpc): Promise<unknown> =>
      rpc.request('thread/read', { threadId: this.nativeId(key), includeTurns: false })
    const machine = hostOfKey(key)
    const lastHome = machine ? home : this.deps.homeOf(key)
    const all = Promise.all([
      machine ? this.withMachineRpc(machine, read) : this.withRpc(lastHome, read),
      this.listedModels(home),
      // CODEX§14 CODEX§16
      machine &&
        within(
          this.readWithoutHolding(machine, key, async (_, now) => now),
          A_RESUME_WAITS_FOR_THE_MODEL_IN_PLAIN_CODEX_MS,
          'the model plain codex last ran it on'
        ).catch(() => undefined)
    ])
    const answered = await within(
      all,
      A_RESUME_WAITS_FOR_THE_NEWEST_MODEL_MS,
      'the newest model'
    ).catch(() => undefined)
    if (!answered) return undefined
    const [reply, listed, now] = answered
    const recorded = record(record(reply).thread)
    const thread = now || recorded
    const last = thread.model
    if (typeof last !== 'string' || thread.modelProvider !== CODEX_OWN_PROVIDER) return undefined
    const changedInPlainCodex =
      !!recorded.model &&
      (recorded.model !== last || recorded.reasoningEffort !== thread.reasoningEffort)
    const newest = newestNamed(this.id, shortModelName(this.id, last), listed)
    if (!newest || isNewer(last, newest.id))
      return changedInPlainCodex
        ? ownPickOf(last, effort ?? knownEfforts([thread.reasoningEffort])[0])
        : undefined
    if (newest.id === last && !changedInPlainCodex && (!lastHome || home === lastHome))
      return undefined
    return ownPickOf(newest.id, effort ?? newest.efforts.find((e) => e === thread.reasoningEffort))
  }

  // CODEX§2
  transcriptPlaces(key: string): TranscriptPlaces | undefined {
    const file = this.history.get(key)?.path
    if (!file) return undefined
    return hostOfKey(key) ? { onMachine: file } : { onThisMac: file }
  }

  // CODEX§11
  protected permissionOf(opts: CreateTabOptions): LaunchPermission {
    return opts.resumeSessionId ? (opts.permission ?? 'default') : super.permissionOf(opts)
  }

  protected prepare(opts: CreateTabOptions): CodexLaunch {
    // CODEX§15 CODEX§18 ADR-0030
    const picked = this.deps.pickHome(opts.resumeSessionId, opts.modelOnAccounts)
    if (!picked) throw new Error(this.deps.noAccountMessage('codex'))
    if (picked.notice) this.deps.error(picked.notice)
    return {
      picked,
      binary: this.program.binary!,
      version: this.program.version!,
      processEnv: this.program.env
    }
  }

  protected launchAccount({ picked }: CodexLaunch): string {
    return picked.account
  }

  protected async startRun(
    ctx: StartContext,
    { picked, binary, version, processEnv }: CodexLaunch
  ): Promise<CodexRun> {
    const { cwd, resource, freshWorktree, workspace } = ctx
    const home = picked.home
    const opts = { ...ctx.opts, ...(await this.newerModelToResumeOn(ctx.opts, home)) }
    const machine = parseRemoteKey(cwd)?.host
    // CODEX§16
    if (machine && opts.resumeSessionId) {
      const problem = await this.stopServerLeftWithNoTab(machine, opts.resumeSessionId)
      if (problem)
        throw new Error(
          couldNotStopThere(machine, problem, this.findRow(opts.resumeSessionId)?.title)
        )
    }
    const trustedOnMachine: string[] = []
    const trust = (dir: string, env: NodeJS.ProcessEnv | undefined): void => {
      if (machine) trustedOnMachine.push(barePath(dir))
      else trustCodexFolder(dir, env)
    }
    // ADR-0026 CODEX§11
    const trustNow = freshWorktree
      ? [workspace, cwd]
      : resource?.managed && (await this.trustsFolder(workspace))
        ? [cwd]
        : []
    for (const dir of trustNow) trust(dir, processEnv)
    // ADR-0029
    const assist = machine ? undefined : this.deps.assistOf(cwd, opts.resumeSessionId)
    const conductor = !machine && (opts.conductor || !!assist)
    const role = opts.role ?? assist?.role
    if (opts.trustFolder || assist) trust(cwd, this.envFor(home, processEnv))
    if (conductor && (opts.trustFolder || assist)) seedAssistMemory(cwd)
    const tabId = opts.tabId ?? this.deps.pty.nextId()
    const endpoint = machine ? '' : await this.deps.browserEndpoint(tabId)
    const agent = this.deps.agent.enabled() ? this.deps.agent : undefined
    const koloftPrompt = !!agent && this.deps.koloftPrompt(this.id, opts.quietTurnEnds)
    const permission = this.permissionOf(opts)
    const permissions = PERMISSIONS[permission]
    const place: ProjectPlace = { cwd, workspace, home, bypassing: permission === 'bypass' }
    if (machine) await this.machine(machine).ready()
    let here = await this.projectHere(place, version, { trustedOnMachine })
    const saidYes = here.agreed === 'yes' && here.settings.length > 0
    const trustToo = [
      ...(saidYes ? here.neverTrusted : []),
      ...this.sidebarFolderNobodyAnsweredFor(ctx, here)
    ].filter((dir) => !trustedOnMachine.includes(barePath(dir)))
    if (trustToo.length) {
      for (const dir of trustToo) trust(dir, this.envFor(home, processEnv))
      here = await this.projectHere(place, version, { trustedOnMachine })
    }
    this.sayWhenUnread(here)
    const { config, layers, accountOnAMachine, project, held } = here
    const trustedJustNow = trustedOnMachine.includes(barePath(cwd))
    const instructions = promptParts(
      !conductor && koloftPrompt,
      role,
      ownerTextFor(ctx, conductor, assist)
    )
    const standing = standingFor({
      koloftPrompt,
      ownerText: opts.ownerText,
      conductor,
      workspaceParts: ctx.workspaceParts,
      resumes: opts.resumeSessionId && this.nativeId(opts.resumeSessionId)
    })
    const approver = whoApproves(accountOnAMachine, project)
    const approverConfig = `approvals_reviewer=${JSON.stringify(approver)}`
    const browser = endpoint && config ? this.browserOverrides(config) : []
    const stillWaiting =
      opts.resumeSessionId && this.koloftsWordsStillWaiting(opts.resumeSessionId, home)
    const { serverKey, heldAtItsStart } =
      machine && opts.resumeSessionId
        ? await this.serverStillRunning(machine, this.nativeId(opts.resumeSessionId), tabId)
        : { serverKey: tabId, heldAtItsStart: undefined }
    const sentWords = serverKey === tabId && stillWaiting ? await stillWaiting : undefined
    this.assertStarting()
    let bound: CodexRun | undefined
    const observe = this.observing(() => bound, machine)
    const openShim = machine
      ? undefined
      : this.startOpenShim(
          process.env.ZDOTDIR,
          processEnv?.BASH_ENV,
          (target) => observe({ type: 'open', target }),
          agent && ((dir, name, raw) => agent.answer(bound?.tabId, dir, name, raw))
        )
    const env = openShim
      ? {
          ...this.envFor(home, processEnv),
          ZDOTDIR: openShim.zdotDir,
          ...(loginShellIsBash() && { BASH_ENV: bashEnvFileIn(openShim.shimDir) })
        }
      : this.envFor(home, processEnv)
    const said = openShim && path.join(openShim.shimDir, 'said')
    if (said && opts.ownerWords) seedHandedOverOwnerWords(said, opts.ownerWords)
    if (!machine && standing && this.deps.hookRegDir)
      writeStandingFiles(this.deps.hookRegDir, tabId, standing)
    // ADR-0028
    if (!machine && sentWords && this.deps.hookRegDir)
      fs.writeFileSync(sentWordsFile(this.deps.hookRegDir, tabId), sentWords)
    const shellWrote = this.shellWroteFile(serverKey, machine)
    if (shellWrote) fs.rmSync(shellWrote, { force: true })
    const observer = this.observerOf(observe, shellWrote, machine, () => bound)
    const builtInStatusLine = this.deps.builtInStatusLine()
    const processOptions: CodexProcessOptions = {
      binary,
      env,
      sessionEnv: {
        ...(resource && { KOLOFT_PORT_OFFSET: String(portOffset(resource.worktreeName)) }),
        KOLOFT_TAB_ID: tabId,
        ...(!machine && { [TAB_PASS_ENV]: passOf(tabId) }),
        ...(!machine && browserControlEnv(tabId, endpoint)),
        ...(said && {
          [CODEX_REPLY_LANGUAGE_ENV]: this.deps.replyLanguageScript(),
          [CODEX_SAID_ENV]: said,
          ...(this.deps.hookRegDir && {
            [NOTICE_ENV]: noticeFile(this.deps.hookRegDir, tabId),
            [CODEX_SENT_WORDS_ENV]: sentWordsFile(this.deps.hookRegDir, tabId),
            [CODEX_SHELL_WROTE_ENV]: path.join(this.deps.hookRegDir, tabId + SHELL_WROTE_SUFFIX)
          })
        })
      },
      cwd,
      configOverrides: [
        ...(held ? [heldOverride(held.folders)] : []),
        ...(builtInStatusLine ? [STATUS_LINE_CONFIG] : []),
        ...browser,
        ...commandsKeepKoloftsVariables(config?.shell_environment_policy),
        SANDBOX_NETWORK,
        approverConfig,
        ...(instructions.length
          ? [developerInstructions(instructions, config?.developer_instructions)]
          : []),
        ...(opts.resumeSessionId ? permissionConfig(permissions) : []),
        CODEX_ASKS_AND_WAITS
      ]
    }
    const hooks: KoloftHook[] = [
      ...CODEX_REPLY_LANGUAGE_HOOKS,
      ...CODEX_SHELL_WRITES_HOOKS,
      CODEX_QUESTIONS_REACH_THE_OWNER_HOOK
    ]
    let transport: CodexTransport | undefined
    try {
      const noPermissionPickedThere = !!machine && !permissions && !held
      const [hookTrust, , trustedThere, loginPath] = machine
        ? await Promise.all([
            this.koloftHookStates(hooks, binary, processEnv),
            this.sweptOnce(machine),
            noPermissionPickedThere && (trustedJustNow || this.machineTrusts(parseRemoteKey(cwd)!)),
            this.machine(machine)
              .loginPath()
              .catch(() => '')
          ])
        : [[], undefined, false, '']
      // CODEX§16
      const newThreadsRunWith = noPermissionPickedThere
        ? permissionsWithNonePicked(accountOnAMachine, project, trustedThere)
        : (permissions ?? held?.newThreadsRunWith)
      // ADR-0031
      const trusted = machine
        ? new Set(hookTrust.map((h) => h.command))
        : await this.trustKoloftHooks(
            processOptions,
            codexConfigFile(this.envFor(home, processEnv)),
            hooks
          )
      this.assertStarting()
      const serverConfig = [
        ...processOptions.configOverrides!,
        ...hookOverrides(trustedInPlace(hooks, trusted))
      ]
      const skillRoots = [agent?.skillsFolder(), this.deps.docsSkillsFolder()].filter(
        (root): root is string => !!root
      )
      const serverOptions: ServerOptions = {
        ...processOptions,
        configOverrides: serverConfig,
        ...(!machine && { skillRoots })
      }
      const foldersHeldAtStart = heldAtItsStart ?? held?.folders ?? []
      const beforeAThreadOpens = this.beforeAThreadOpens(() => bound)
      transport = await this.transportOf(observer, () => bound, {
        ...serverOptions,
        beforeAThreadOpens,
        ...(machine
          ? {
              upstream: (frame, failure, serverReplaced) =>
                new MachineCodexUpstream(
                  this.machineUpstream(
                    machine,
                    tabId,
                    serverKey,
                    home,
                    observer,
                    () => bound?.cwd ?? cwd,
                    { ...(!opts.resumeSessionId && newThreadsRunWith), approver },
                    beforeAThreadOpens
                  ),
                  frame,
                  failure,
                  serverReplaced
                )
            }
          : { outlivesKoloft: true })
      })
      const browserControl = !!machine && !!(await this.deps.browserEndpoint(tabId))
      this.assertStarting()
      const argv = [
        '--remote',
        transport.url,
        '-C',
        barePath(cwd),
        ...(builtInStatusLine ? ['-c', STATUS_LINE_CONFIG] : []),
        '-c',
        NO_UPDATE_NOTICE_AT_START,
        '-c',
        EVERY_KEY_SHOWS_AT_ONCE,
        ...(held ? ['-c', heldOverride(held.folders)] : []),
        ...TUI_FEATURES,
        ...(opts.resumeSessionId
          ? []
          : ['-c', approverConfig, ...permissionFlags(newThreadsRunWith)]),
        ...launchChoiceArgs(opts)
      ]
      if (opts.resumeSessionId) argv.push('resume', this.nativeId(opts.resumeSessionId))
      else if (opts.firstPrompt) argv.push(opts.firstPrompt)
      const launch = machine
        ? {
            cwd: os.homedir(),
            executable: '/bin/sh',
            argv: [
              '-c',
              this.machineLaunchLine(machine, tabId, aboveItsTools([binary, ...argv]), {
                version,
                knownBadVersions: codexVersionsNow(this.deps.testedVersions).allTakenBack,
                cwd: barePath(cwd),
                trust: trustedOnMachine,
                env: processOptions.sessionEnv ?? {},
                config: serverConfig,
                hookTrust: hookTrust.map((h) => ({ key: h.key, hash: h.currentHash })),
                ownerWords: opts.ownerWords,
                sentWords,
                standing,
                foldersHeld: held?.folders,
                agentTools: !!agent,
                docsSkill: this.deps.docsWritingOn(),
                loginPath,
                browserControl,
                serverKey,
                keeperRestMs: stopsWhatRestsWithoutKoloftAfterMs()
              })
            ]
          }
        : {
            cwd,
            ...screenThatEndsItsServer(
              path.join(transport.relayDir, SERVER_PID_FILE),
              aboveItsTools([binary, ...argv])
            ),
            outlivesKoloft: () => ({
              restsWhen: 'by-what-it-hears' as const,
              agentFacts: undefined
            })
          }
      if (machine)
        this.noteMachineServers(machine, (servers) => {
          servers[serverKey] = 'runs'
        })
      const handle = this.deps.pty.create({
        id: tabId,
        kind: 'codex',
        ...CODEX_TAB_ENV,
        ...launch,
        cols: opts.cols,
        rows: opts.rows,
        processEnv: env,
        resumeSessionId: opts.resumeSessionId
      })
      const run: CodexRun = {
        tabId: handle.id,
        cwd,
        workspace,
        resource,
        observer,
        transport,
        explicitStop: false,
        resumeKey: opts.resumeSessionId,
        launchName: opts.name,
        account: picked.account,
        permission,
        bypassing: permission === 'bypass',
        tookUpAConversation: !!opts.resumeSessionId,
        permissionOfEachItLeft: {},
        limitsNamedInEachItStarted: {},
        neverAskedBeforeAPick: new Set(),
        conductor,
        machine,
        serverKey: machine && serverKey,
        home,
        shim: openShim?.shim,
        agentTools: !!agent,
        serverOptions,
        foldersHeldAtStart,
        projectOfItsThread: here,
        lookedJustBeforeItsStart:
          heldAtItsStart || permission === 'bypass' ? undefined : { cwd, at: Date.now() },
        thePersonLetsApprove: whoThePersonLetsApprove(accountOnAMachine, project),
        startsWhatWaited: sentWords !== undefined,
        releaseTools: openShim?.release ?? ((): void => {})
      }
      bound = run
      return run
    } catch (error) {
      await transport?.stop()
      openShim?.release()
      if (machine)
        fs.rmSync(this.machine(machine).tabFiles(tabId).dir, { recursive: true, force: true })
      throw error
    }
  }

  // CODEX§16 CODEX§19
  private turnsLeftRunningOn(machine: string): {
    turns: TurnsLeftRunning
    readTurns: (threadId: string) => Promise<unknown>
  } {
    return {
      turns: TurnsLeftRunning.besideTheStore(this.store.filePath),
      readTurns: (threadId) =>
        this.withMachineRpc(machine, (rpc) =>
          rpc.request('thread/read', { threadId, includeTurns: true })
        ).then((reply) => record(record(reply).thread).turns)
    }
  }

  // ADR-0026 ADR-0069 CODEX§11
  private sidebarFolderNobodyAnsweredFor(
    { opts, workspace, cwd, resource }: StartContext,
    { held, config, neverTrusted, realCwd }: ProjectHere
  ): string[] {
    const inTheSidebar = this.deps.pinnedWorkspaces().includes(workspace)
    const isItOrItsWorktree = cwd === workspace || resource?.worktreePath === cwd
    const mayBringWhatNobodyWasAskedAbout =
      this.permissionOf(opts) === 'bypass' && neverTrusted.length > 0
    const notNow = held || !config || mayBringWhatNobodyWasAskedAbout
    if (!inTheSidebar || !isItOrItsWorktree || notNow) return []
    const answers = record(config.projects)
    const saidNo = foldersToHold([realCwd, barePath(workspace)]).some(
      (dir) => record(answers[dir]).trust_level === UNTRUSTED
    )
    return saidNo || answers[realCwd] ? [] : [cwd]
  }

  private trustsFolderAs(home: string, dir: string): boolean | Promise<boolean> {
    return parseRemoteKey(dir)
      ? this.trustsFolder(dir)
      : codexTrustsFolder(codexConfigFile(this.envFor(home, this.program.env)), dir)
  }

  // CODEX§11
  trustsFolder(dir: string): boolean | Promise<boolean> {
    const onMachine = parseRemoteKey(dir)
    return onMachine
      ? this.machineTrusts(onMachine)
      : codexTrustsFolder(codexConfigFile(this.program.env), dir)
  }

  // CODEX§11
  async machineTrusts(dir: RemoteKey): Promise<boolean> {
    const r = await this.machine(dir.host).run(realDirAndConfigCmd(dir.path))
    if (r.code !== 0) return false
    const said = r.stdout.toString('utf8')
    const newline = said.indexOf('\n')
    return configTrusts(said.slice(newline + 1), said.slice(0, newline).trim())
  }

  // ADR-0039
  private sweptOnce(machine: string): Promise<void> {
    let swept = this.machinesSwept.get(machine)
    if (!swept) {
      swept = (async () => {
        await this.stopWhatIsStillToStop(machine)
        const r = await this.machine(machine).run(sweepCodexServersCmd(this.machineDeps().instance))
        if (r.code !== 0) return
        const kept = r.stdout.toString('utf8').split('\n').filter(looksLikeATabId)
        this.noteMachineServers(machine, (servers) => {
          for (const key of Object.keys(servers)) if (servers[key] === 'runs') delete servers[key]
          for (const key of kept) servers[key] ??= 'runs'
        })
      })().catch(() => {})
      this.machinesSwept.set(machine, swept)
    }
    return swept
  }

  // ADR-0039 CODEX§16
  private machineUpstream(
    machine: string,
    tabId: string,
    serverKey: string,
    home: string,
    observer: CodexObservation,
    cwdNow: () => string,
    newThreadsRunWith: NewThreadsRunWith = {},
    beforeAThreadOpens: BeforeAThreadOpens = async (_method, params) => params
  ): MachineUpstreamOptions {
    const there = this.machine(machine)
    const { instance } = this.machineDeps()
    return {
      connect: () => {
        const ssh = spawn('ssh', [...there.sshArgs(true), machine, proxyCmd(instance, serverKey)], {
          stdio: 'pipe'
        })
        there.noteRoomWhenItEnds(ssh)
        return ssh
      },
      login: this.machineLogin(home),
      macCwd: os.homedir(),
      machineCwd: () => barePath(cwdNow()),
      threadOnScreen: () => observer.threadOnScreen(),
      newThreadsRunWith,
      beforeAThreadOpens,
      rejoined: () => {
        const run = this.runs.get(tabId)
        if (!run) return
        void this.learnTurnsStillRunningUnseen(run)
        void this.takeUpItsHelpers(run)
      },
      startServerAgain: async () => {
        const r = await there.run(startTheTabServerAgainCmd(tabId), {
          input: Buffer.from(`${passOf(tabId)}\n`),
          timeoutMs: A_FIRST_CODEX_INSTALL_ON_A_MACHINE_ENDS_WITHIN_MS
        })
        if (sshLinkBroke(r)) return 'machine-unreached'
        if (r.code === THE_SERVER_STILL_RUNS_EXIT) return 'still-runs'
        if (r.code !== 0) return { failed: r.stdout.toString().trim() || r.stderr }
        markAttached(tabId, false)
        return 'started'
      },
      stopServer: async () => {
        const run = this.runs.get(tabId)
        if (!run) return
        // ADR-0039
        if (this.machineServersOutliveKoloft) {
          await there.run(stopCodexServerNobodyKeepsCmd(instance, serverKey))
          return
        }
        const title = this.shownTitleOf(run.info)
        const key = run.info?.sessionId ?? run.resumeKey
        const r = await this.stopOnMachine(machine, [serverKey])
        if (sshLinkBroke(r) && key && !this.shuttingDown) {
          this.stillRunningOn(machine, problemOf(r), title)
          const left = this.serversLeftWithNoTab.get(machine) ?? new Map<string, string>()
          this.serversLeftWithNoTab.set(machine, left.set(key, serverKey))
          this.deps.rereadRows()
        }
      },
      maxFrameBytes: DEFAULT_MAX_FRAME,
      report: (error) => this.deps.error(String(error))
    }
  }

  private machineLaunchLine(
    machine: string,
    tabId: string,
    tui: string[],
    spec: Omit<CodexTabSpec, 'tabId' | 'instance' | 'machineName'>
  ): string {
    const there = this.machine(machine)
    const tabFiles = there.tabFiles(tabId)
    fs.mkdirSync(tabFiles.dir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(
      path.join(tabFiles.dir, `${tabId}.sh`),
      codexTabScript({
        ...spec,
        tabId,
        instance: this.machineDeps().instance,
        machineName: there.packageName()
      }),
      { mode: 0o700 }
    )
    writeTabPassFile(tabFiles.dir, tabId)
    return codexLaunchLine({
      host: machine,
      sshOptions: there.sshArgs(false),
      tabFilesPushed: tabFiles.pushedLine(),
      tabId,
      tui
    })
  }

  private startOpenShim(
    userZdotdir: string | undefined,
    userBashEnv: string | undefined,
    open: (target: string) => void,
    agent?: (dir: string, name: string, raw: unknown) => void,
    takesBack?: OpenShim
  ): { shim: OpenShim; shimDir: string; zdotDir: string; release(): void } {
    const { shim, release } = this.deps.startToolShim(
      {
        openShimRoot: this.deps.openShimRoot,
        playwrightBin: this.deps.playwrightBin,
        gitBin: this.deps.gitBin,
        ghWrapper: this.deps.gitAccounts.ghWrapper
      },
      {
        backend: 'codex',
        cannotWriteTheRequest: CODEX_SANDBOX_IS_READ_ONLY,
        userZdotdir,
        userBashEnv,
        open,
        agent,
        takesBack
      }
    )
    return { shim, shimDir: shim.shimDir, zdotDir: shim.zdotDir, release }
  }

  // CODEX§34
  private rejoined(run: CodexRun): void {
    if (run.info) Object.assign(run.info, this.runDetails(run))
    this.changed()
    for (const cut of run.observer.takeQueuedCutOffByAReplacedServer()) {
      if (cut.sentAgain)
        this.deps.error(
          `Codex stopped twice in the middle of a message Koloft gave it, so Koloft did not send it a third time: "${cut.text.slice(0, MESSAGE_SHOWN_IN_A_NOTICE_CHARS)}"`
        )
      else
        this.queueInto(run.tabId, cut.text, `${cut.clientId}${SENT_AGAIN}`, true).catch((error) =>
          this.deps.error(String(error))
        )
    }
  }

  // CODEX§17
  queueMessage(tabId: string, text: string, clientId = `koloft-${randomUUID()}`): Promise<void> {
    return this.queueInto(tabId, text, clientId, false)
  }

  private async queueInto(
    tabId: string,
    text: string,
    clientId: string,
    sentAgain: boolean
  ): Promise<void> {
    const run = this.runs.get(tabId)
    const threadId = run?.info?.nativeSessionId
    if (!run || !threadId) throw new Error('that Codex session has not started yet.')
    const until = Date.now() + QUEUE_ANSWERS_INSIDE_THE_KOLOFT_WAIT_MS
    const ask = async (method: string, params = {}): Promise<Record<string, unknown>> =>
      record(
        await run.transport.request(
          method,
          { threadId, ...params },
          Math.max(until - Date.now(), 0)
        )
      )
    run.observer.queuedMessage(clientId, text, sentAgain)
    try {
      const { queuedSubmission } = await ask('thread/queue/add', {
        clientUserMessageId: clientId,
        input: [{ type: 'text', text, text_elements: [] }]
      })
      const refusal: unknown = await ask('thread/queue/start').then(
        () => undefined,
        (error) => error
      )
      if (!(refusal instanceof CodexRefused) || A_TURN_RUNS_FIRST.test(refusal.message)) return
      const neverRuns = await ask('thread/queue/delete', {
        queuedSubmissionId: record(queuedSubmission).id
      }).then(
        ({ deleted }) => deleted === true,
        (error) => error instanceof CodexRefused
      )
      if (neverRuns) throw refusal
    } catch (error) {
      run.observer.queueRefused(clientId)
      throw error
    }
  }

  // CODEX§17
  private async learnWhatStillWaits(run: CodexRun, threadId: string): Promise<void> {
    run.observer.queueBeingRead = threadId
    try {
      for await (const queued of everyPage(run.transport, 'thread/queue/list', { threadId })) {
        const { clientUserMessageId, input } = record(queued)
        const id = String(clientUserMessageId)
        const text = Array.isArray(input) ? input.map((part) => record(part).text).join('') : ''
        if (wentThroughKoloft(id)) run.observer.stillQueued(threadId, id, text)
      }
    } catch {
      return
    } finally {
      if (run.observer.queueBeingRead === threadId) run.observer.queueBeingRead = undefined
      this.deps.pty.wakeReady(run.tabId)
    }
  }

  // CODEX§17
  private async startTheQueueIfKoloftsMessagesWait(run: CodexRun, threadId: string): Promise<void> {
    try {
      for await (const queued of everyPage(run.transport, 'thread/queue/list', { threadId }))
        if (wentThroughKoloft(String(record(queued).clientUserMessageId)))
          return void (await run.transport.request('thread/queue/start', { threadId }))
    } catch {
      return
    }
  }

  // CODEX§4
  async stopBackground(tabId: string, itemId: string): Promise<string | null> {
    const run = this.runs.get(tabId)
    const process = run?.observer.processOf(itemId)
    if (!run || !process) return COMMAND_ALREADY_ENDED
    try {
      const answer = await run.transport.request(
        'thread/backgroundTerminals/terminate',
        process,
        TERMINATE_ANSWER_MS
      )
      if (record(answer).terminated === true) return null
      run.observer.processEnded(itemId)
      return COMMAND_ALREADY_ENDED
    } catch (error) {
      return `Codex could not stop that command: ${errorText(error)}`
    }
  }

  queueDrained(tabId: string): boolean {
    return this.runs.get(tabId)?.observer.queueDrained() ?? true
  }

  protected async endRun(run: CodexRun): Promise<void> {
    run.observer.stillLoaded([])
    if (run.machine)
      try {
        fs.rmSync(this.machine(run.machine).tabFiles(run.tabId).dir, {
          recursive: true,
          force: true
        })
      } catch (error) {
        this.deps.error(`Could not remove the files of a Codex tab on ${run.machine}: ${error}`)
      }
    await run.transport.stop()
  }

  protected exitedOnItsOwn(run: CodexRun): boolean {
    return run.observer.unsubscribed
  }

  protected runDetails(
    run: CodexRun
  ): Pick<
    BackendSessionInfo,
    'details' | 'pickedAccount' | 'pickedAccountKind' | 'runsOnWithoutKoloft' | 'unseen'
  > {
    const unseen = run.observer.unseenNow().map(({ threadId, asks }): UnseenTurn => {
      const sessionId = this.keyOf(threadId, run.machine)
      const title = this.titleOfKey(sessionId) ?? PLACEHOLDER_TITLES[this.id]
      return { sessionId, title, status: asks ? 'approval' : 'working' }
    })
    return {
      details: { observation: 'live' },
      unseen: unseen.length ? unseen : undefined,
      // ADR-0039
      ...(run.machine && { runsOnWithoutKoloft: true }),
      ...(run.account && { pickedAccount: run.account, pickedAccountKind: 'codex-home' })
    }
  }

  // CODEX§12 CODEX§15
  protected scratchpadOf(run: CodexRun, thread: CodexThread): string | undefined {
    return run.machine
      ? machineImagesDir(run.machine, thread.id, thread.path)
      : path.join(run.home, IMAGES_FOLDER, thread.id)
  }

  protected degradedDetails(): BackendSessionInfo['details'] {
    return { observation: 'degraded' }
  }

  // CODEX§2
  protected archivedNotice(key: string): string {
    return `Archived in Codex. Run codex unarchive ${this.nativeId(key)} first.`
  }
}
