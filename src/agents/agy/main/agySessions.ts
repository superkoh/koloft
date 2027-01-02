import fs from 'fs'
import path from 'path'
import { execFile } from 'child_process'
import { randomBytes } from 'crypto'
import { promisify } from 'util'
import { setTimeout as wait } from 'timers/promises'
import { errorText } from '@core/errorText'
import {
  PLACEHOLDER_TITLES,
  type BackendSessionInfo,
  type BackgroundItem,
  type CreateTabOptions,
  type LaunchPermission,
  type ModelOnAccounts,
  type OwnPick
} from '@shared/types'
import { turnErrorLine, type Turn, type TurnInOrder } from '@shared/turns'
import type { TranscriptPlaces } from '@core/transcriptPlaces'
import { newestNamed, shortModelName } from '@shared/modelNames'
import { ownPickOf, type ListedModel } from '@shared/sessionPicks'
import { portOffset } from '@shared/worktreeName'
import { costUsdOf, type TokenCounts } from '@shared/pricing'
import { COMMAND_ALREADY_ENDED } from '@shared/backgroundItem'
import { resolvePricing } from '@core/agent/prices'
import { minorLineOf } from '../../../main/cliRuntime'
import { agyCli, agyVersionsNow, NEVER_UPDATES_ITSELF } from './agyRuntime'
import type { KoloftSessions, ToolShim } from '../../../main/agentServices'
import type { OpenShim } from '../../../main/openShimScript'
import type { RestsWhen } from '../../../main/terminals/wire'
import type { TabTakenBack } from '@core/agent/sessionBackends'
import { COULD_NOT_REACH_KOLOFT } from '@core/command'
import { browserControlEnv } from '../../../main/browserControlEnv'
import { BACKGROUND_LABEL_CHARS, scheduleLabel } from '@core/scheduleLabel'
import {
  PROGRAM_STATUS_REPLY,
  ProgramStatusParser,
  statusEvent,
  type ProgramStatus
} from '../../../main/programStatus'
import {
  AGY_COST_ENV,
  AGY_LOG_ENV,
  AGY_OWNER_TITLE_ENV,
  AGY_START_ENV,
  agyLogLine,
  tmuxNameTold,
  koloftHookEntry,
  NO_CONVERSATION_YET,
  runWithSh,
  sessionStartOutput,
  writeAgyScripts,
  type AgyHook,
  type AgyLogLine,
  type AgyTitleState
} from './agyHooks'
import {
  agyTranscript,
  AGY_APP_DIR,
  AGY_HISTORY_STORE,
  agyBrain,
  ancestryOfAgyConversation,
  diffCounts,
  doneToolCalls,
  hasUnreadUserMessage,
  historyEntries,
  lastDiffFor,
  listAgyConversations,
  readAgyConversationTitle,
  readAgyTurns,
  readAgyTurnsInOrder,
  saidInTranscript,
  TranscriptFollower,
  type TokensOfAModelOnADay,
  type TokenTotals
} from './agyStore'
import {
  agyAccountEnv,
  withoutAnotherAccountsSignIn,
  agyJsonText,
  agyOnboardingFile,
  agyTokenFile,
  agyTrustsFolder,
  anyAccountHomeTrusts,
  readableOwnersSkills,
  mergeAgyHooks,
  mergeAgySettings,
  mergedAgyHooks,
  hidesScriptedRunsHere,
  mergedAgySettings,
  ownersPlaywrightMcp,
  ownersSkillsHere,
  ownersTitleCommand,
  prepareAgyHome,
  skillsListNaming,
  titleCommandIn,
  trustsIn,
  writeSkillsList
} from './agyAccounts'
import { readJson } from '../../../main/jsonDrops'
import type { StatuslinePaths } from '../../../main/statuslineParts'
import { setupAgyStatusline } from './agyStatusline'
import { AgyBusyModel } from './agyBusyModel'
import { LineTail } from '../../../main/lineTail'
import { bracketedPaste } from '@core/typeKeys'
import { sleep } from '@core/sleep'
import { sessionIdOfTmux, TAB_TMUX_NAME_SH, tmuxSessionName } from '../../../main/remote/launch'
import { PLAYWRIGHT_OUTPUT_IN_HOME } from '../../../main/remote/playwrightCli'
import { isNewer } from '../../../main/releaseNotes'
import type { ListOfTestedVersions } from '../../../main/testedVersions'
import type { AgentProgram } from '@agents/kit/main/agentProgram'
import { thatTheirsIsNewer } from '@agents/kit/main/ownCopy'
import { wantedOnAMachine } from '@agents/kit/main/ownCopyOnAMachine'
import { toldOnTheMachine } from './agyCopyOnAMachine'
import { everyTabsPlaywrightOutputRealPath } from '../../../main/browserControlEnv'
import {
  AgyApi,
  type AgyTerminal,
  agentStateUpdate,
  CSRF_ENV,
  CSRF_ENV_TAKEN_SINCE,
  CSRF_FLAG,
  type AgyBackgroundTask,
  replyToQuestions,
  showsChoices,
  type InteractionReply,
  type PendingInteraction
} from './agyApi'
import {
  AGY_DROP_COST_SH,
  AGY_HOOK_FILE,
  AGY_KEEP_COST_SH,
  AGY_KEY_FROM_KOLOFT,
  AGY_SIGN_IN_FROM_KOLOFT,
  AGY_REMOTE_GEMINI,
  AGY_SKILLS,
  AGY_STATUSLINE_FILE,
  AGY_TITLE_FILE,
  agyCostName,
  agyLogName,
  agyLogPointer,
  agyTab,
  tabThatWroteAgyLog,
  runMachineScript
} from './agyTab'
import { agyFoldersToMirror } from './agyMirror'
import type { MirrorFolder } from '@core/agent/mirrorFolders'
import { agent as agyManifest } from '../agent'
import type { AgentId } from '@core/agent/registry'
import type { SummaryRow } from './agyStore'
import {
  agyBackgroundTasks,
  agyConversations,
  agyConversationTitle,
  agyHeldElsewhere,
  agyCancelStep,
  agyPendingAsk,
  agyRename,
  agyReply,
  agySend,
  callAgyApi,
  launchAgy,
  readAgyConfig
} from './agyMachine'
import type { Machine } from '../../../main/host/machine'
import { seedAssistMemory } from '../../../main/assistMemory'
import { NOTICE_ENV, noticeFile } from '../../../main/hookFiles'
import { SHELL_WROTE_FIELD } from '@agents/kit/main/hookScriptParts'
import { wholeMinutes } from '@agents/kit/main/longOpenCommands'
import { formatRemoteKey, keyedOn, parseRemoteKey, type RemoteKey } from '@shared/remoteKey'
import { identityOf } from '@shared/sessionBackend'
import { AGY_ARTIFACT_SIDECAR } from '../shared/agyBrain'
import { noteWrite, shellWrittenFiles, wroteEvent, type FileAcc } from '../../../main/touchedFiles'
import { agySessionKey } from './agySessionKey'
import {
  labelsOf,
  questionAnswers,
  refusesTheQuestions,
  yesOrNo,
  type Question
} from '@core/agent/ask'
import type {
  AnsweredInPlace,
  StoredApproval,
  StoredAsk,
  StoredQuestion
} from '@agents/kit/main/keyAnswers'
import { pathWithDirFirst } from '../../../main/toolInstall'
import { nonEmptyString, record } from '@core/unknownValue'
import { agyToolDid } from './agyToolDid'
import { A_SESSION_LEAVES_THE_MACHINE_WITHIN_MS } from '@core/agent/leavesTheMachine'
import { machineOfItsTab, machinesWithItsTabs } from '@agents/kit/main/tabMachines'
import {
  StoredSessions,
  hostOfKey,
  type HistoryEntry,
  ownerTextFor,
  type HistoryListing,
  type StartContext,
  type StoredRun,
  type StoredSessionDeps
} from '@agents/kit/main/storedSessions'
import { whyNoAnswer, type MachineDidNotAnswer } from '../../../main/resumePlan'
import { promptParts, type LaunchIdentity } from '../../../main/launchPrompt'
import { standingFor, writeStandingFiles } from '../../../main/standingInstructions'

const exec = promisify(execFile)

export interface AgyHomePick {
  account: string
  home: string
  banner?: string
  notice?: string
}

export interface AgySessionDeps extends StoredSessionDeps {
  userData: string
  testedVersions: ListOfTestedVersions
  openShimRoot: string
  scriptsDir: string
  ownersGemini(): string
  accountNames(): string[]
  keepSkillsIn(skillsDir: string, koloftOn: boolean): void
  docsWritingOn(): boolean
  pickHome(
    resumeSessionId?: string,
    onlyAsking?: boolean,
    model?: string,
    onAccounts?: ModelOnAccounts
  ): AgyHomePick | undefined
  apiKeyOf(account: string): Promise<string | undefined>
  keptPickOf(key: string | undefined): OwnPick | undefined
  listedModels(account: string): Promise<ListedModel[] | undefined>
  playwrightBin: string
  startToolShim: KoloftSessions['startToolShim']
  screenLines(tabId: string): Promise<string[] | undefined>
  browserEndpoint(tabId: string): Promise<string>
  builtInStatusLine(account: string): StatuslinePaths | undefined
  assistOf(cwd: string, resumeKey?: string): LaunchIdentity | undefined
  agent: {
    enabled(): boolean
    answer(tabId: string | undefined, dir: string, name: string, raw: unknown): void
  }
  gitAccounts: StoredSessionDeps['gitAccounts'] & { ghWrapper: string }
  remote: AgyRemoteDeps
}

export interface AgyRemoteDeps {
  machine(host: string): Machine
  saidWhenTheMachineWantsAPasswordFirst(refused: AgentId): string
  hosts(): string[]
  keyed(host: string, pathOnMachine: string): string
  mirrorDir(host: string): string
  mirrorGemini(host: string): string
  alive(host: string): ReadonlySet<string>
  connected(host: string): boolean
  nextPull(host: string): Promise<void>
  sizeInTheMirrorBeforeThisRun(file: string): number
  mirrorPulledThisRun(host: string): boolean
  setupLine(): string | undefined
}

interface AgyLaunch {
  binary: string
  takesTokenFromEnv: boolean
  pick: AgyHomePick
  kept?: OwnPick
  env: NodeJS.ProcessEnv
}

interface AgyAsk {
  approval?: StoredApproval
  question?: StoredQuestion
  pending?: PendingInteraction
  plan?: string
}

interface AgyCommand {
  item: BackgroundItem
  shown: boolean
  ran?: boolean
  startTime?: number
}

interface AgySchedule {
  item: BackgroundItem
  shown: boolean
  ran?: boolean
  isDaemon: boolean
  startTime?: number
}

interface AgyChild {
  id: string
  parentId: string
  label: string
  state: 'working' | 'waiting'
  isSwarm?: boolean
  swarmGroup?: string
  fromTitle?: boolean
  needsRecentClaim?: boolean
}

interface PendingSpawn {
  id: string
  parentId: string
  stepIdx?: string
  label: string
  isSwarm?: boolean
  swarmGroup?: string
}

interface KnownChild {
  parentId: string
  label: string
  isSwarm?: boolean
  swarmGroup?: string
}

const isOpen = (turn: string | undefined): boolean =>
  turn === 'working' || turn === 'approval' || turn === 'input'

interface AgyRun extends StoredRun {
  account: string
  brain?: string
  terminal?: AgyTerminal
  api?: AgyApi
  apiToken?: string
  shim?: OpenShim
  agentTools?: boolean
  dir?: string
  remote?: {
    host: string
    tmuxName: string
    agentStartedUnder?: string
    costFile: string
    costWrite?: Promise<unknown>
  }
  shown?: string
  lastTitleState?: string
  statesBeforeBind?: ProgramStatus[]
  firstLine?: string
  log: LineTail
  logFromBeforeThisRunNotTakenUp?: boolean
  title?: AgyTitleState
  runsOnModel?: string
  ownPick?: OwnPick
  givenTitle?: string
  titleChase?: {
    id: string
    readsLeft: number
    slowReadsLeft: number
    timer?: ReturnType<typeof setTimeout>
  }
  workingTitleChasedFor?: string
  leftForTheResumePicker?: boolean
  readingAsk?: Promise<void>
  readAskAgain?: boolean
  answeredAsk?: string
  signInBlocks?: boolean
  askReadLater?: ReturnType<typeof setTimeout>
  subagentAsks?: boolean
  touched: Map<string, FileAcc>
  liveWrites: number
  unattributedBackground?: boolean
  mainTurnActive?: boolean
  stoppedWithWorkLeft?: boolean
  exitedAskToIdle?: boolean
  stopError?: string
  turnSeq?: number
  lastTool?: { name: string; key: string }
  schedules?: Map<string, AgySchedule>
  commands?: Map<string, AgyCommand>
  children?: Map<string, AgyChild>
  knownChildren?: Map<string, KnownChild>
  pendingSpawns?: PendingSpawn[]
  recentSpawns?: PendingSpawn[]
  foreignChecked?: Set<string>
  foreignTries?: Map<string, number>
  foreignResolving?: Set<string>
  foreignTimers?: Map<string, ReturnType<typeof setTimeout>>
  pendingForeignHooks?: Map<string, AgyHook[]>
  wokenBySend?: Map<string, { id: string; prev: 'working' | 'waiting' }[]>
  askingCommands?: boolean
  askCommandsAgain?: { everyTask: boolean; pruneFor?: string; droppedIn?: Set<string> }
  endedSinceAsked?: Set<string>
  remoteCountAskedAbout?: string
  countsTasks?: boolean
  waiting?: AgyAsk
  stream?: { conversationId: string; close(): void }
  streamShowsRunning?: boolean
  streamRunStarts?: number
  terminalState?: string
  turnEndedOnTerminal?: boolean
  terminalTurnStarts?: number
  compacting?: { shown: boolean; timer?: ReturnType<typeof setTimeout> }
  transcript?: TranscriptFollower
  busyModel?: AgyBusyModel
  writeStepsListed?: Set<number>
  lastLiveWrite?: string
}

function typedInstead(tabId: string, why: string): false {
  console.error(
    `[koloft] Antigravity tab ${tabId} takes a message in its terminal, not through its API: ${why}`
  )
  return false
}

function sinceThePrompt(held: ProgramStatus[], arrived: ProgramStatus[]): ProgramStatus[] {
  let kept = held
  for (const status of arrived) {
    const last = kept.at(-1)
    if (status.state === 'idle') kept = [status]
    else if (last?.state !== status.state || last.kind !== status.kind) kept = [...kept, status]
  }
  return kept
}

// AGY§9 AGY§25
function agyEnvironment(given: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = withoutAnotherAccountsSignIn(given)
  for (const key of Object.keys(env)) {
    if (key.startsWith('KOLOFT_AGY_') || key.startsWith('ANTIGRAVITY_') || key === NOTICE_ENV)
      delete env[key]
  }
  return env
}

// AGY§3
const TICK_MS = 500
const AN_ASK_READ_IS_AWAITED_FOR_MS = 10_000
const AN_ASK_NOT_FOUND_YET_IS_READ_AGAIN_AFTER_MS = 500
const AN_ASK_NOT_FOUND_IS_READ_AT_MOST_TIMES = 5
const AN_ASK_STILL_NOT_FOUND_IS_READ_AGAIN_AFTER_MS = 5_000
// AGY§10
const A_SUBAGENTS_ASK_MESSAGE = 'Approve subagent action'
// AGY§17
const COMPACTION_SHOWS_AFTER_MS = 500
const CONTEXT_SUMMARY = 'context_summary'
// AGY§8
const LISTED_TITLE_AFTER_PROMPT_MS = 1000
const LISTED_TITLE_REREADS_AFTER_A_TURN = 10
const A_TITLE_STILL_MISSING_ON_THE_MACHINE_IS_READ_AGAIN_EVERY_MS = 30_000
const A_TITLE_STILL_MISSING_ON_THE_MACHINE_IS_READ_AT_MOST_TIMES_UNTIL_THE_NEXT_TURN = 20
// AGY§16
const A_RENAME_REACHES_THE_MACHINES_LIST_WITHIN_MS = 30_000
const REREAD_THE_MACHINES_TITLE_EVERY_MS = 1000
// AGY§16 AGY§26
function askOf(id: string, pending: PendingInteraction): AgyAsk {
  const { command, file, mcp, otherwise, questions, shownAt: shownBy } = pending
  if (questions)
    return {
      pending,
      question: {
        id,
        questions: questions.map((q) =>
          agyQuestion(
            q.question,
            q.options.map((o) => o.text),
            !!q.multiSelect
          )
        ),
        shownBy
      }
    }
  if (file)
    return {
      pending,
      approval: {
        id,
        command: file.path,
        file: file.path,
        ...(file.reads && { read: true as const })
      }
    }
  if (mcp)
    return {
      pending,
      approval: {
        id,
        tool: {
          name: mcp.target,
          nameWithoutItsServer: argOf(mcp.call, 'ToolName') ?? mcp.target
        },
        input: JSON.stringify(mcp.call.Arguments ?? {})
      }
    }
  return { pending, approval: { id, ...(command ? { command } : { reason: otherwise }) } }
}
const askIdFor = (p: PendingInteraction): string =>
  `${p.conversationId}:${p.stepIndex}:${p.waitingSince}`
// AGY§11
const aSubagentAsks = (run: AgyRun): boolean =>
  !!run.subagentAsks ||
  (!!run.waiting?.pending && run.waiting.pending.conversationId !== run.info?.nativeSessionId)
const askIdOf = (ask: AgyAsk | undefined): StoredAsk['id'] | undefined =>
  (ask?.question ?? ask?.approval)?.id
// AGY§9 AGY§24
const HELD_ELSEWHERE =
  'This Antigravity session is open in another agy window. Close it there first: two windows on one conversation lose each other’s turns.'
// AGY§13
const WRITING_TOOLS = new Set(['write_to_file', 'replace_file_content', 'write_file', 'edit_file'])
// AGY§13
const TASK_LINE_MARKS = [
  '"schedule"',
  '"manage_task"',
  '"run_command"',
  '"invoke_subagent"',
  '"manage_subagents"',
  '"send_message"',
  '"post_message"',
  '"swarm"',
  '"swarm_wait"',
  '"subagents"',
  '"tool_confirmation_pending"',
  '"SessionStart"',
  '"PreInvocation"',
  '"Stop"'
]
const FINISHED_TITLE_STATES = new Set([
  'done',
  'completed',
  'complete',
  'finished',
  'killed',
  'cancelled',
  'canceled',
  'errored',
  'failed',
  'stopped'
])
const IDLE_TITLE_STATES = new Set(['idle', 'waiting_for_message', 'waiting'])
const FOREIGN_DB_MAX_TRIES = 10
const FOREIGN_DB_RETRY_MS = 100
const FOREIGN_BUFFER_MAX = 200

// AGY§27
function withoutTheTerminalName(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...env, TERM_PROGRAM: undefined }
}

// AGY§26
function permissionFlags(permission: LaunchPermission): string[] {
  if (permission === 'bypass') return [...agyManifest.flagsThatSkipItsPermissionPrompts]
  if (permission === 'acceptEdits') return ['--mode', 'accept-edits']
  return []
}

// AGY§31
function firstLineToType(opts: CreateTabOptions, resumeId: string | undefined): string | undefined {
  return !resumeId && opts.firstPrompt?.startsWith('/') ? opts.firstPrompt : undefined
}

// ADR-0071
function firstMessageForTheMachineToType(
  opts: CreateTabOptions,
  resumeId: string | undefined
): string | undefined {
  return resumeId ? undefined : opts.firstPrompt || undefined
}

// AGY§21
function agyModelIdOfLabel(label: string): string {
  const id = label
    .replace(/ \([^)]*\)$/, '')
    .toLowerCase()
    .replaceAll(' ', '-')
  return id.startsWith(agyManifest.brandWordStartingItsModelIds) ? id : id.replaceAll('.', '-')
}

const tokenCounts = (t: TokenTotals): TokenCounts => ({
  inTok: t.input,
  outTok: t.output,
  cacheReadTok: t.cacheRead,
  cacheWriteTok: 0,
  cacheWrite1hTok: 0
})

// AGY§21
function costOfEachCallOnItsModelAndDay(
  tokensByModelAndDay: TokensOfAModelOnADay[],
  label: string
): number | undefined {
  if (!tokensByModelAndDay.length) return undefined
  let usd = 0
  for (const { model, day, ...tokens } of tokensByModelAndDay) {
    const pricing = resolvePricing(model || agyModelIdOfLabel(label), day)
    if (!pricing) return undefined
    usd += costUsdOf(pricing, tokenCounts(tokens))
  }
  return usd
}

// AGY§1 AGY§21 AGY§26 AGY§31
function agyArgs(
  opts: CreateTabOptions,
  resumeId: string | undefined,
  permission: LaunchPermission,
  firstLine: string | undefined
): string[] {
  return [
    ...(opts.model ? ['--model', opts.model] : []),
    ...(opts.effort ? ['--effort', opts.effort] : []),
    ...permissionFlags(permission),
    ...(resumeId
      ? [`--conversation=${resumeId}`]
      : opts.firstPrompt && !firstLine
        ? ['-i', opts.firstPrompt]
        : [])
  ]
}

// AGY§14
function agyQuestion(question: string, raw: unknown, multiSelect: boolean): Question {
  const options = labelsOf(raw)
  return { question, options, takesOwnWords: options.length > 0, picksSeveral: multiSelect }
}

// AGY§8
function callKey(hook: AgyHook): string {
  return `${hook.conversationId}:${String(hook.input.stepIdx)}`
}

function argOf(args: Record<string, unknown>, name: string): string | undefined {
  const value = args[name]
  if (typeof value !== 'string') return undefined
  if (!value.startsWith('"')) return value
  try {
    const parsed: unknown = JSON.parse(value)
    return typeof parsed === 'string' ? parsed : value
  } catch {
    return value
  }
}

// AGY§13
function countsFromArgs(
  name: string,
  args: Record<string, unknown>
): { added: number; removed: number } | undefined {
  if (name === 'write_to_file')
    return { added: lineCount(argOf(args, 'CodeContent') ?? ''), removed: 0 }
  if (name === 'write_file') return { added: lineCount(argOf(args, 'Content') ?? ''), removed: 0 }
  if (name === 'edit_file')
    return replacementCounts(argOf(args, 'Target') ?? '', argOf(args, 'Replacement') ?? '')
  return undefined
}

// AGY§8
function listedFirstTime(run: AgyRun, step: unknown): boolean {
  const index = typeof step === 'string' && step !== '' ? Number(step) : step
  if (typeof index !== 'number' || !Number.isInteger(index)) return true
  const listed = (run.writeStepsListed ??= new Set())
  if (listed.has(index)) return false
  listed.add(index)
  return true
}

function writtenFile(cwd: string, target: string): { written: string; file: string } {
  const where = parseRemoteKey(cwd)
  const written = where ? path.posix.resolve(where.path, target) : path.resolve(cwd, target)
  return { written, file: where ? formatRemoteKey(where.host, written) : written }
}

function lineCount(text: string): number {
  return text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0
}

function replacementCounts(
  target: string,
  replacement: string
): { added: number; removed: number } {
  const from = target.split('\n')
  const to = replacement.split('\n')
  let same = 0
  while (same < from.length && same < to.length && from[same] === to[same]) same++
  let sameTail = 0
  while (
    sameTail < from.length - same &&
    sameTail < to.length - same &&
    from[from.length - 1 - sameTail] === to[to.length - 1 - sameTail]
  )
    sameTail++
  return { added: to.length - same - sameTail, removed: from.length - same - sameTail }
}

function readText(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}

const LOG_TAIL_READ_ON_ATTACH_BYTES = 256 * 1024
const REPLAY_LOG_MAX_BYTES = 16 * 1024 * 1024
const SHORT_ROLE_MAX_CHARS = 80

const READS_NOTHING_UNTIL_TAKEN_UP = Number.POSITIVE_INFINITY
const LOG_NAME = 'agy.jsonl'

// ADR-0062 AGY§11
const restsWhen = (log: string): RestsWhen => ({
  log,
  saysItsState: '^\\{"event":"PreInvocation"|^(?!\\{"event":).*"agent_state"',
  isAtRest:
    '^(?!\\{"event":)(?!.*"task_count" *: *[1-9])(?!.*"status" *: *"running").*"agent_state" *: *"idle"'
})

type AgyTabFacts = Pick<
  AgyRun,
  | 'cwd'
  | 'workspace'
  | 'permission'
  | 'bypassing'
  | 'launchName'
  | 'givenTitle'
  | 'firstLine'
  | 'account'
  | 'ownPick'
  | 'runsOnModel'
  | 'brain'
> & {
  apiToken: string
  shim: OpenShim
  agentTools: boolean
  resourceId?: string
  conversationId?: string
}

interface LogFromBeforeThisRun {
  size: number
  beforeThisRun: string
  sinceThen: string
}

function logTail(file: string, sizeBeforeThisRun: number): LogFromBeforeThisRun {
  try {
    const fd = fs.openSync(file, 'r')
    try {
      const size = fs.fstatSync(fd).size
      const read = (from: number, to: number): string => {
        const buf = Buffer.alloc(Math.max(to - from, 0))
        fs.readSync(fd, buf, 0, buf.length, from)
        return buf.toString('utf8')
      }
      const splitAtTheQuit =
        sizeBeforeThisRun > 0 &&
        sizeBeforeThisRun <= size &&
        size - sizeBeforeThisRun <= REPLAY_LOG_MAX_BYTES
      const at = splitAtTheQuit ? sizeBeforeThisRun : size
      return {
        size,
        beforeThisRun: read(Math.max(at - LOG_TAIL_READ_ON_ATTACH_BYTES, 0), at),
        sinceThen: read(at, size)
      }
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return { size: 0, beforeThisRun: '', sinceThen: '' }
  }
}

function readReplayLines(file: string): string[] {
  try {
    const fd = fs.openSync(file, 'r')
    try {
      const size = fs.fstatSync(fd).size
      if (size === 0) return []
      const len = Math.min(size, REPLAY_LOG_MAX_BYTES)
      const start = size - len
      const buf = Buffer.alloc(len)
      fs.readSync(fd, buf, 0, len, start)
      const lines = buf.toString('utf8').split('\n')
      return start > 0 ? lines.slice(1) : lines
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return []
  }
}

function attachedLog(mirror: string, conversationId: string): string | undefined {
  return readText(path.join(mirror, agyLogPointer(conversationId)))?.trim() || undefined
}

// AGY§13
function commandsOf(run: AgyRun, conversationId: string): [string, AgyCommand][] {
  return [...(run.commands ?? [])].filter(([id]) => id.startsWith(`${conversationId}/`))
}

const TASK_OF_STEP = '/task-'

function stepOfTask(taskId: string): number | undefined {
  const at = taskId.lastIndexOf(TASK_OF_STEP)
  const rest = at < 0 ? '' : taskId.slice(at + TASK_OF_STEP.length)
  const step = rest ? Number(rest) : NaN
  return Number.isInteger(step) ? step : undefined
}

function taskIdOfCall(callKey: string): string {
  const at = callKey.lastIndexOf(':')
  return `${callKey.slice(0, at)}${TASK_OF_STEP}${callKey.slice(at + 1)}`
}

function taskIdsOf(run: AgyRun): string[] {
  return [...(run.commands?.keys() ?? []), ...(run.schedules?.keys() ?? [])]
}

function schedulesOf(run: AgyRun, conversationId: string): [string, AgySchedule][] {
  return [...(run.schedules ?? [])].filter(([id]) => id.startsWith(`${conversationId}/`))
}

function agyScheduleLabel(args: Record<string, unknown>): string {
  return scheduleLabel({
    seconds:
      typeof args.DurationSeconds === 'number' && Number.isFinite(args.DurationSeconds)
        ? args.DurationSeconds
        : undefined,
    cron: argOf(args, 'CronExpression'),
    prompt: argOf(args, 'Prompt')
  })
}

// AGY§13
function subagentSpecs(args: Record<string, unknown>, stepIdx: unknown): { label: string }[] {
  const list =
    Array.isArray(args.Subagents) && args.Subagents.length
      ? args.Subagents
      : argOf(args, 'TypeName') || argOf(args, 'Role') || argOf(args, 'Prompt')
        ? [args]
        : []
  if (!list.length) {
    const summary = argOf(args, 'toolSummary')?.replace(/\s+/g, ' ').trim()
    return [
      { label: summary?.slice(0, BACKGROUND_LABEL_CHARS) || `Subagent (${String(stepIdx ?? '')})` }
    ]
  }
  return list.map((raw) => {
    const spec = record(raw)
    const typeName = argOf(spec, 'TypeName')?.trim()
    const role = argOf(spec, 'Role')?.replace(/\s+/g, ' ').trim()
    const prompt = argOf(spec, 'Prompt')?.replace(/\s+/g, ' ').trim()
    const label = role
      ? typeName && typeName !== 'self' && !role.toLowerCase().includes(typeName.toLowerCase())
        ? `${typeName}: ${role}`
        : role
      : (typeName && typeName !== 'self' ? typeName : undefined) || prompt || 'Subagent'
    return { label: label.slice(0, BACKGROUND_LABEL_CHARS) }
  })
}

// AGY§13
function swarmMemberNames(base: string, args: Record<string, unknown>): string[] {
  if (Array.isArray(args.tasks) && args.tasks.length > 0)
    return args.tasks.map((_, i) => `${base}-${i + 1}`)
  const count = typeof args.n === 'number' && Number.isInteger(args.n) && args.n > 1 ? args.n : 1
  return count > 1 ? Array.from({ length: count }, (_, i) => `${base}-${i + 1}`) : [base]
}

// AGY§11
function titleSubagentLabel(sub: { name?: string; role?: string }): string {
  const shortRole =
    sub.role && !sub.role.includes('\n') && sub.role.length <= SHORT_ROLE_MAX_CHARS
      ? sub.role.trim()
      : undefined
  const cleanName = sub.name && sub.name !== 'self' ? sub.name.trim() : undefined
  const fallbackRole = sub.role?.replace(/\s+/g, ' ').trim()
  return (shortRole || cleanName || fallbackRole || 'Subagent').slice(0, BACKGROUND_LABEL_CHARS)
}

function swarmMentions(text: string): { all: boolean; names: Set<string> } {
  const names = new Set<string>()
  let all = false
  for (const m of text.matchAll(/(?:^|[^a-z0-9_-])@([a-z0-9_-]+)/gi)) {
    const target = m[1]!.toLowerCase()
    if (target === 'all') all = true
    else names.add(target)
  }
  return { all, names }
}

function listFromStrings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string' && v.length > 0)
    : []
}

// AGY§11
function midTurn(agentState: string | undefined): boolean {
  return agentState === 'working' || agentState === 'tool_use'
}

// AGY§11 AGY§12 AGY§22 AGY§29
function remoteStatus(run: AgyRun, read: AgyLogLine): ProgramStatus | undefined {
  if ('hook' in read) {
    if (read.hook.conversationId !== run.info?.nativeSessionId) return undefined
    if (read.hook.event === 'PreInvocation') {
      const asksMidTurn = aSubagentAsks(run) && !run.turnEndedOnTerminal
      return asksMidTurn && run.title?.confirmationPending ? undefined : { state: 'working' }
    }
    if (read.hook.event === 'Stop') {
      if (read.hook.input.terminationReason === 'ERROR') {
        const msg = turnErrorLine(nonEmptyString(read.hook.input.error))
        return { state: 'error', ...(msg && { msg }) }
      }
      return { state: 'done' }
    }
    return undefined
  }
  const { agentState, confirmationPending } = read.title
  const interruptedMidTurn = run.shown === 'working' && midTurn(run.lastTitleState)
  const exitedReview =
    run.lastTitleState === 'reviewing' && run.shown !== 'done' && run.shown !== 'error'
  run.lastTitleState = agentState
  // AGY§11
  if (confirmationPending) return { state: 'blocked', kind: 'permission' }
  if (
    agentState === 'idle' &&
    (run.shown === undefined || run.shown === 'blocked' || interruptedMidTurn || exitedReview)
  )
    return { state: 'idle' }
  // AGY§11
  if (agentState === 'tool_use' && run.lastTool?.name === 'ask_question')
    return { state: 'blocked', kind: 'question' }
  if (agentState === 'working' && run.shown === 'blocked') return { state: 'working' }
  return undefined
}

export class AgySessions extends StoredSessions<AgyRun, HistoryEntry, AgyLaunch> {
  readonly id = 'agy'
  readonly historyStore = AGY_HISTORY_STORE
  private parsers = new Map<string, ProgramStatusParser>()
  private logsTakenUpThisRun = new Set<string>()
  private ticking?: ReturnType<typeof setInterval>
  private unreadable = new Set<string>()
  protected readonly program: AgentProgram

  constructor(
    file: string,
    protected deps: AgySessionDeps
  ) {
    super(file, agySessionKey, deps)
    // ADR-0066
    this.program = this.programOf(
      agyCli(deps.userData, deps.testedVersions),
      (version) =>
        `Antigravity CLI ${version} is newer than the version Koloft was tested with (${minorLineOf(agyVersionsNow(deps.testedVersions).wanted)}.x). It may misbehave.`
    )
    deps.pty.on('data', ({ id, data }: { id: string; data: string }) => this.onData(id, data))
  }

  private statusLineWritten?: string

  private statusLineCommand(account: string): string | undefined {
    const paths = this.deps.builtInStatusLine(account)
    if (!paths) return undefined
    this.statusLineWritten ??= setupAgyStatusline(paths)
    return this.statusLineWritten
  }

  private remoteHistory = new Map<string, HistoryEntry[]>()

  private get gemini(): string {
    return this.deps.ownersGemini()
  }

  private geminiOf(cwd: string | undefined): string {
    const key = cwd ? parseRemoteKey(cwd) : null
    return key ? this.deps.remote.mirrorGemini(key.host) : this.gemini
  }

  private cwdOf(key: string): string | undefined {
    return this.store.getMember(key)?.cwd ?? this.history.get(key)?.cwd
  }

  private transcriptOf(key: string): string {
    return agyTranscript(this.geminiOf(this.cwdOf(key)), this.nativeId(key))
  }

  // AGY§8 AGY§29
  protected override isLeftOut(key: string): boolean {
    const host = hostOfKey(key)
    return super.isLeftOut(key) && (!host || this.goneFromTheMachine(host, key))
  }

  usesHost(host: string): boolean {
    return (
      [...this.runs.values()].some((r) => r.remote?.host === host) ||
      !!this.remoteHistory.get(host)?.length
    )
  }

  // AGY§8
  async searchSnippets(
    term: string,
    signal?: AbortSignal
  ): Promise<{ id: string; snippet: string }[]> {
    const wanted = term.toLowerCase()
    const found: { id: string; snippet: string }[] = []
    for (const key of this.history.keys()) {
      if (signal?.aborted) break
      let hit: string | undefined
      await saidInTranscript(this.transcriptOf(key), (text) => {
        if (signal?.aborted) return true
        if (!text.toLowerCase().includes(wanted)) return false
        hit = text
        return true
      }).catch(() => undefined)
      if (hit) found.push({ id: key, snippet: hit })
    }
    return found
  }

  // AGY§5
  trustsFolder(dir: string): boolean | Promise<boolean> {
    const key = parseRemoteKey(dir)
    if (!key && this.trustedHere(undefined, dir)) return true
    const picked = this.deps.pickHome(undefined, true)
    if (!picked) return false
    if (!key) return this.trustedHere(picked.home, dir)
    const { remote } = this.deps
    return readAgyConfig(
      remote.machine(key.host),
      picked.account,
      remote.saidWhenTheMachineWantsAPasswordFirst(this.id)
    ).then((config) => trustsIn(key.path, config.ownSettings, config.ownersSettings))
  }

  // AGY§5
  private trustedHere(accountHome: string | undefined, dir: string): boolean {
    return [this.gemini, accountHome].some((home) => !!home && agyTrustsFolder(home, dir))
  }

  protected async listHistory(): Promise<HistoryListing<HistoryEntry>> {
    const local = await listAgyConversations(
      this.gemini,
      hidesScriptedRunsHere(this.deps.userData, this.deps.accountNames(), this.gemini)
    )
    const { remote } = this.deps
    const hosts = remote.hosts()
    for (const host of this.remoteHistory.keys())
      if (!hosts.includes(host)) {
        this.remoteHistory.delete(host)
        this.listedAt.delete(host)
      }
    const listedHosts: string[] = []
    // AGY§8
    await Promise.all(
      hosts
        .filter((host) => remote.connected(host))
        .map(async (host) => {
          const rows = await agyConversations(remote.machine(host), this.deps.accountNames()).catch(
            () => undefined
          )
          if (!rows) return
          this.remoteHistory.set(
            host,
            historyEntries(rows).map((e) => ({ ...e, cwd: remote.keyed(host, e.cwd) }))
          )
          listedHosts.push(host)
        })
    )
    return {
      entries: [
        ...local.map((entry) => ({ key: agySessionKey(entry.id), entry, archived: false })),
        ...[...this.remoteHistory].flatMap(([host, entries]) =>
          entries.map((entry) => ({ key: agySessionKey(entry.id, host), entry, archived: false }))
        )
      ],
      listedHosts
    }
  }

  private relisting = new Map<string, Promise<true | MachineDidNotAnswer>>()

  relistMachine(host: string): Promise<true | MachineDidNotAnswer> {
    const listed = (this.relisting.get(host) ?? Promise.resolve()).then(() =>
      this.listMachine(host)
    )
    this.relisting.set(host, listed)
    return listed
  }

  // AGY§8
  private async listMachine(host: string): Promise<true | MachineDidNotAnswer> {
    await this.refreshing
    const { remote } = this.deps
    if (this.shuttingDown) return 'unreachable'
    const startedAt = Date.now()
    let rows: SummaryRow[]
    try {
      rows = await agyConversations(remote.machine(host), this.deps.accountNames())
    } catch (error) {
      return whyNoAnswer(error) ?? true
    }
    if (this.shuttingDown || (this.listedAt.get(host) ?? 0) > startedAt) return true
    const entries = historyEntries(rows).map((e) => ({ ...e, cwd: remote.keyed(host, e.cwd) }))
    this.remoteHistory.set(host, entries)
    this.history = new Map([
      ...[...this.history].filter(([key]) => hostOfKey(key) !== host),
      ...entries.map((entry): [string, HistoryEntry] => [agySessionKey(entry.id, host), entry])
    ])
    this.listedAt.set(host, startedAt)
    this.rememberListedTitles(startedAt, host)
    this.changed()
    return true
  }

  // AGY§26
  permissionAResumeKeeps(): undefined {
    return undefined
  }

  async transcriptExists(key: string): Promise<boolean> {
    if (!this.history.has(key)) await this.refreshHistory()
    return this.history.has(key)
  }

  // AGY§8
  readTurns(key: string, n: number): Promise<Turn[]> {
    return this.readTranscript(key, (file) => readAgyTurns(file, n))
  }

  readTurnsInOrder(key: string, n: number): Promise<TurnInOrder[]> {
    return this.readTranscript(key, (file) => readAgyTurnsInOrder(file, n))
  }

  private async readTranscript<T>(key: string, read: (file: string) => Promise<T[]>): Promise<T[]> {
    try {
      const turns = await read(this.transcriptOf(key))
      this.unreadable.delete(key)
      return turns
    } catch (error) {
      if (!this.unreadable.has(key)) {
        this.unreadable.add(key)
        this.deps.error(
          `Koloft could not read this Antigravity session's messages: ${error instanceof Error ? error.message : String(error)}`
        )
      }
      return []
    }
  }

  // AGY§4 AGY§8
  transcriptPlaces(key: string): TranscriptPlaces {
    const id = this.nativeId(key)
    const host = hostOfKey(key)
    if (!host) return { onThisMac: agyTranscript(this.gemini, id) }
    return {
      onThisMac: agyTranscript(this.deps.remote.mirrorGemini(host), id),
      onMachine: agyTranscript(path.posix.join('~', AGY_REMOTE_GEMINI), id)
    }
  }

  get cliBinary(): string | undefined {
    return this.program.binary
  }

  // AGY§43
  get envOfKoloftsCopy(): Record<string, string> {
    return this.program.runs?.isKoloftsCopy ? NEVER_UPDATES_ITSELF : {}
  }

  override get defaultEnv(): NodeJS.ProcessEnv | undefined {
    const { env } = this.program
    return env && { ...env, ...this.envOfKoloftsCopy }
  }

  // AGY§43
  private sayOnceThatTheirsIsNewer(): void {
    const { runs } = this.program
    if (!runs?.theirs || !isNewer(runs.theirs.version, runs.version)) return
    const { version, binary, theirs } = runs
    const told = thatTheirsIsNewer('Antigravity CLI', version, theirs.version, path.dirname(binary))
    try {
      fs.mkdirSync(told.markOnceTold)
    } catch {
      return
    }
    this.deps.error(told.words)
  }

  protected prepare(opts: CreateTabOptions): AgyLaunch {
    // ADR-0030
    const kept = opts.model ? undefined : this.deps.keptPickOf(opts.resumeSessionId)
    const model = opts.model ?? kept?.model
    const pick = this.deps.pickHome(opts.resumeSessionId, false, model, opts.modelOnAccounts)
    if (!pick) throw new Error(this.deps.noAccountMessage('agy'))
    if (pick.notice) this.deps.error(pick.notice)
    return {
      binary: this.program.binary!,
      // AGY§16
      takesTokenFromEnv:
        !!this.program.version && !isNewer(CSRF_ENV_TAKEN_SINCE, this.program.version),
      pick,
      kept,
      env: agyEnvironment(this.defaultEnv ?? process.env)
    }
  }

  protected launchAccount({ pick }: AgyLaunch): string {
    return pick.account
  }

  protected runDetails(
    run: AgyRun
  ): Pick<BackendSessionInfo, 'details' | 'pickedAccount' | 'pickedAccountKind' | 'ownPick'> {
    return {
      ownPick: run.ownPick,
      ...(run.account && { pickedAccount: run.account, pickedAccountKind: 'agy-home' as const })
    }
  }

  // AGY§8 AGY§19
  protected scratchpadOf(run: AgyRun, entry: HistoryEntry): string | undefined {
    return run.brain && keyedOn(run.remote?.host, path.posix.join(run.brain, entry.id))
  }

  // AGY§12
  private learnBrain(run: AgyRun, artifactDir: unknown): void {
    if (typeof artifactDir !== 'string' || !artifactDir.startsWith('/')) return
    const brain = path.posix.dirname(artifactDir)
    if (run.brain === brain || path.posix.basename(brain) !== 'brain') return
    run.brain = brain
    if (!run.info) return
    run.info.scratchpadDir = this.scratchpadOf(run, { id: run.info.nativeSessionId!, cwd: run.cwd })
    this.changed()
  }

  // AGY§9 AGY§24
  private async heldElsewhere(conversationId: string): Promise<boolean> {
    const lock = path.join(this.gemini, AGY_APP_DIR, 'presence', `${conversationId}.lock`)
    if (!fs.existsSync(lock)) return false
    const { stdout } = await exec('lsof', ['-t', lock]).catch(() => ({ stdout: '' }))
    const ours = new Set([...this.runs.values()].map((r) => r.terminal?.pid))
    return stdout
      .split('\n')
      .map(Number)
      .some((pid) => pid > 0 && !ours.has(pid))
  }

  // AGY§21
  private async pickToResumeOn(
    { effort }: CreateTabOptions,
    { kept, pick }: AgyLaunch
  ): Promise<OwnPick | undefined> {
    if (!kept?.model) return undefined
    const listed = await this.deps.listedModels(pick.account)
    const newest = newestNamed(this.id, shortModelName(this.id, kept.model), listed ?? [])
    if (!newest || (effort && !newest.efforts.includes(effort))) return undefined
    return ownPickOf(newest.id, effort ?? newest.efforts.find((e) => e === kept.effort))
  }

  protected async startRun(ctx: StartContext, launch: AgyLaunch): Promise<AgyRun> {
    const remote = parseRemoteKey(ctx.cwd)
    return remote ? this.startRemoteRun(ctx, launch, remote) : this.startLocalRun(ctx, launch)
  }

  // AGY§21
  private followOwnPick(run: AgyRun, { model, effort }: AgyTitleState): void {
    if (!model || !effort) return
    const now = { model: agyModelIdOfLabel(model), effort }
    const runsOnModel = `${shortModelName(this.id, now.model)} ${effort}`
    const changed = !!run.runsOnModel && run.runsOnModel !== runsOnModel
    run.runsOnModel = runsOnModel
    if (changed) run.ownPick = now
    else if (run.ownPick && !run.ownPick.model) run.ownPick = { ...run.ownPick, model: now.model }
    else return
    if (!run.info) return
    run.info.ownPick = run.ownPick
    this.changedSoon()
  }

  private async startLocalRun(ctx: StartContext, launch: AgyLaunch): Promise<AgyRun> {
    const { binary, takesTokenFromEnv, pick, env } = launch
    const { opts, cwd, workspace, resource, freshWorktree } = ctx
    const resumeId = opts.resumeSessionId ? this.nativeId(opts.resumeSessionId) : undefined
    const firstLine = firstLineToType(opts, resumeId)
    if (resumeId && (await this.heldElsewhere(resumeId))) throw new Error(HELD_ELSEWHERE)
    const [apiKey, resumesOn] = await Promise.all([
      this.deps.apiKeyOf(pick.account),
      this.pickToResumeOn(opts, launch)
    ])
    const picked = { ...opts, ...resumesOn }
    const tabId = opts.tabId ?? this.deps.pty.nextId()
    const endpoint = await this.deps.browserEndpoint(tabId)
    this.assertStarting()
    const assist = this.deps.assistOf(cwd, opts.resumeSessionId)
    const conductor = opts.conductor || !!assist
    const role = opts.role ?? assist?.role
    if (conductor && (opts.trustFolder || assist)) seedAssistMemory(cwd)
    const permission = this.permissionOf(opts)
    const agent = this.deps.agent.enabled() ? this.deps.agent : undefined
    const koloftPrompt = !!agent && this.deps.koloftPrompt(this.id, opts.quietTurnEnds)
    const instructions = promptParts(
      !conductor && koloftPrompt,
      role,
      ownerTextFor(ctx, conductor, assist)
    ).join('\n\n')
    const standing = standingFor({
      koloftPrompt,
      ownerText: opts.ownerText,
      conductor,
      workspaceParts: ctx.workspaceParts,
      resumes: resumeId
    })
    const scripts = writeAgyScripts(this.deps.scriptsDir)
    const gemini = this.gemini
    // AGY§4
    prepareAgyHome(pick.home, gemini)
    // AGY§31
    this.deps.keepSkillsIn(path.join(pick.home, AGY_SKILLS), !!agent)
    const ownersSkills = ownersSkillsHere(gemini)
    writeSkillsList(pick.home, ownersSkills)
    // ADR-0026 AGY§5
    const trust = [cwd, workspace].filter((d, i, all) => all.indexOf(d) === i)
    const koloftWorktreeOfTrustedWorkspace = (): boolean =>
      !!resource?.managed && this.trustedHere(pick.home, workspace)
    const resumeInFolderAnAccountTrusts = (): boolean =>
      !!resumeId && anyAccountHomeTrusts(pick.home, cwd)
    mergeAgySettings(pick.home, gemini, {
      trust:
        freshWorktree || opts.trustFolder || assist || koloftWorktreeOfTrustedWorkspace()
          ? trust
          : resumeInFolderAnAccountTrusts()
            ? [cwd]
            : [],
      titleCommand: runWithSh(scripts.title),
      statusLine: this.statusLineCommand(pick.account),
      apiKey: !!apiKey,
      allowKoloft: !!agent,
      playwrightServers: ownersPlaywrightMcp(gemini),
      workbenchBrowser: !!endpoint,
      // AGY§26
      foldersToReadWithoutAsking: [
        everyTabsPlaywrightOutputRealPath(),
        ...readableOwnersSkills(ownersSkills)
      ]
    })
    mergeAgyHooks(pick.home, gemini, koloftHookEntry(runWithSh(scripts.hook)))
    let bound: AgyRun | undefined
    const tools = this.toolShimOf(tabId, !!agent, () => bound?.tabId)
    const dir = tools.shim.shimDir
    const log = path.join(dir, LOG_NAME)
    const startFile = path.join(dir, 'agy-session-start.json')
    try {
      fs.writeFileSync(log, '')
      if (instructions) fs.writeFileSync(startFile, sessionStartOutput(instructions))
      if (standing && this.deps.hookRegDir)
        writeStandingFiles(this.deps.hookRegDir, tabId, standing)
      const token = randomBytes(24).toString('hex')
      const ownerTitle = ownersTitleCommand(gemini)
      const argv = [
        `--gemini_dir=${pick.home}`,
        ...(takesTokenFromEnv ? [] : [`${CSRF_FLAG}=${token}`]),
        ...agyArgs(picked, resumeId, permission, firstLine)
      ]
      this.parsers.set(tabId, new ProgramStatusParser())
      const handle = this.deps.pty.create({
        id: tabId,
        kind: 'agy',
        koloftShim: false,
        finishEnv: withoutTheTerminalName,
        cwd,
        cols: opts.cols,
        rows: opts.rows,
        executable: binary,
        argv,
        aboveItsTools: true,
        // AGY§27
        banner: pick.banner,
        processEnv: {
          ...env,
          PWD: cwd,
          PATH: pathWithDirFirst(env.PATH, dir),
          ...agyAccountEnv(apiKey)
        },
        envSetForThisTab: {
          [AGY_LOG_ENV]: log,
          ...(instructions ? { [AGY_START_ENV]: startFile } : {}),
          [AGY_COST_ENV]: path.join(dir, 'agy-cost'),
          ...(this.deps.hookRegDir && { [NOTICE_ENV]: noticeFile(this.deps.hookRegDir, tabId) }),
          ...(ownerTitle ? { [AGY_OWNER_TITLE_ENV]: ownerTitle } : {}),
          ANT_ACCOUNT: pick.account,
          ...(takesTokenFromEnv ? { [CSRF_ENV]: token } : {}),
          // AGY§30
          ...browserControlEnv(tabId, endpoint)
        },
        resumeSessionId: opts.resumeSessionId,
        outlivesKoloft: () => ({ restsWhen: restsWhen(log), agentFacts: undefined }),
        extraEnv: resource ? { KOLOFT_PORT_OFFSET: String(portOffset(resource.worktreeName)) } : {}
      })
      const run: AgyRun = {
        tabId: handle.id,
        cwd,
        workspace,
        resource,
        explicitStop: false,
        resumeKey: opts.resumeSessionId,
        launchName: opts.name,
        givenTitle: opts.name,
        permission: opts.permission ?? 'default',
        bypassing: permission === 'bypass',
        firstLine,
        account: pick.account,
        ownPick: ownPickOf(picked.model, picked.effort),
        brain: agyBrain(pick.home),
        terminal: handle.proc,
        api: new AgyApi(handle.proc, token),
        apiToken: token,
        shim: tools.shim,
        agentTools: !!agent,
        dir,
        log: new LineTail(log, (line) => bound && this.onLogLine(bound, line)),
        touched: new Map(),
        liveWrites: 0,
        releaseTools: () => {
          tools.release()
          this.parsers.delete(handle.id)
        }
      }
      bound = run
      this.startTicking()
      if (!conductor && !opts.scheduled && !opts.ownerWords) this.sayOnceThatTheirsIsNewer()
      return run
    } catch (error) {
      this.parsers.delete(tabId)
      tools.release()
      throw error
    }
  }

  private toolShimOf(
    tabId: string,
    agentTools: boolean,
    boundTab: () => string | undefined,
    takesBack?: OpenShim
  ): ToolShim {
    const { agent } = this.deps
    return this.deps.startToolShim(
      {
        openShimRoot: this.deps.openShimRoot,
        playwrightBin: this.deps.playwrightBin,
        gitBin: this.deps.gitBin,
        ghWrapper: this.deps.gitAccounts.ghWrapper
      },
      {
        backend: 'agy',
        cannotWriteTheRequest: COULD_NOT_REACH_KOLOFT,
        userZdotdir: undefined,
        open: (target) => this.deps.events(tabId, { type: 'open', target }),
        agent: agentTools
          ? (dir, name, raw): void => void agent.answer(boundTab(), dir, name, raw)
          : undefined,
        takesBack
      }
    )
  }

  // ADR-0062
  takeBack({ tabId, facts, logBytesWhenKoloftLeft }: TabTakenBack): void {
    const known = facts as AgyTabFacts
    const { apiToken, shim, agentTools, resourceId, conversationId, ...same } = known
    const handle = this.deps.pty.get(tabId)!
    const tools = this.toolShimOf(tabId, agentTools, () => tabId, shim)
    this.parsers.set(tabId, new ProgramStatusParser())
    const log = path.join(shim.shimDir, LOG_NAME)
    const run: AgyRun = {
      ...same,
      tabId,
      resource: resourceId ? this.store.getResource(resourceId) : undefined,
      explicitStop: false,
      resumeKey: conversationId && agySessionKey(conversationId),
      terminal: handle.proc,
      api: new AgyApi(handle.proc, apiToken),
      apiToken,
      shim,
      agentTools,
      dir: shim.shimDir,
      log: new LineTail(
        log,
        (line) => this.onLogLine(run, line),
        conversationId ? READS_NOTHING_UNTIL_TAKEN_UP : 0
      ),
      touched: new Map(),
      liveWrites: 0,
      releaseTools: () => {
        tools.release()
        this.parsers.delete(tabId)
      }
    }
    this.runs.set(tabId, run)
    this.startTicking()
    if (!conversationId) return
    this.bindTo(run, conversationId)
    this.takeUpTheLog(run, logBytesWhenKoloftLeft)
    run.shown = undefined
    run.lastTitleState = undefined
  }

  noteFactsForTheNextKoloft(): void {
    for (const run of this.runs.values())
      if (run.apiToken && run.shim)
        this.deps.pty.noteAgentFacts(run.tabId, this.factsOf(run, run.apiToken, run.shim))
  }

  private factsOf(run: AgyRun, apiToken: string, shim: OpenShim): AgyTabFacts {
    const { cwd, workspace, permission, bypassing, launchName, givenTitle } = run
    const { firstLine, account, ownPick, runsOnModel, brain, agentTools } = run
    return {
      cwd,
      workspace,
      permission,
      bypassing,
      launchName,
      givenTitle,
      firstLine,
      account,
      ownPick,
      runsOnModel,
      brain,
      apiToken,
      shim,
      agentTools: !!agentTools,
      resourceId: run.resource?.id,
      conversationId: run.info?.nativeSessionId
    }
  }

  private async startRemoteRun(
    ctx: StartContext,
    launch: AgyLaunch,
    where: RemoteKey
  ): Promise<AgyRun> {
    const { pick, kept } = launch
    const { opts, cwd, workspace, resource, freshWorktree } = ctx
    const { remote } = this.deps
    const machine = remote.machine(where.host)
    const resumeId = opts.resumeSessionId ? this.nativeId(opts.resumeSessionId) : undefined
    const firstMessage = firstMessageForTheMachineToType(opts, resumeId)
    if (
      resumeId &&
      (this.goneThere(where.host, resumeId) || (await machine.tmux.endedByKoloft(resumeId))) &&
      (await agyHeldElsewhere(machine, resumeId))
    )
      throw new Error(HELD_ELSEWHERE)
    const [apiKey, config, resumesOn] = await Promise.all([
      this.deps.apiKeyOf(pick.account),
      readAgyConfig(machine, pick.account, remote.saidWhenTheMachineWantsAPasswordFirst(this.id)),
      this.pickToResumeOn(opts, launch)
    ])
    const updateSwitchesNow = machine.updateSwitches(
      agyManifest.envNamesThatSwitchItsUpdates,
      config.shellFiles
    )
    const picked = { ...opts, ...resumesOn }
    this.assertStarting()
    const tabId = opts.tabId ?? this.deps.pty.nextId()
    const permission = this.permissionOf(opts)
    const workspacePath = parseRemoteKey(workspace)?.path ?? where.path
    const koloftWorktreeOfTrustedWorkspace =
      !!resource?.managed && trustsIn(workspacePath, config.ownSettings, config.ownersSettings)
    const trusted = freshWorktree || opts.trustFolder || koloftWorktreeOfTrustedWorkspace
    const trust = [where.path, workspacePath].filter((d, i, all) => all.indexOf(d) === i)
    // ADR-0026 AGY§5
    const resumeInFolderAnAccountTrusts =
      !!resumeId && trustsIn(where.path, ...config.accountsSettings)
    const m = machine.packageName()
    const agentTools = this.deps.agent.enabled()
    const settings = mergedAgySettings(config.ownSettings, config.ownersSettings, {
      trust: trusted ? trust : resumeInFolderAnAccountTrusts ? [where.path] : [],
      titleCommand: runMachineScript(m, AGY_TITLE_FILE),
      statusLine: this.deps.builtInStatusLine(pick.account)
        ? runMachineScript(m, AGY_STATUSLINE_FILE)
        : undefined,
      apiKey: !!apiKey,
      allowKoloft: agentTools,
      playwrightServers: [],
      workbenchBrowser: false,
      // AGY§26
      foldersToReadWithoutAsking: [
        `${config.home}/${PLAYWRIGHT_OUTPUT_IN_HOME}`,
        ...readableOwnersSkills(config.ownersSkills)
      ]
    })
    const hooks = mergedAgyHooks(
      config.ownersHooks,
      koloftHookEntry(runMachineScript(m, AGY_HOOK_FILE))
    )
    const koloftPrompt = agentTools && this.deps.koloftPrompt(this.id, opts.quietTurnEnds)
    const instructions = promptParts(koloftPrompt, opts.role, ownerTextFor(ctx, false)).join('\n\n')
    const ownerTitle = titleCommandIn(config.ownersSettings)
    const signIn = apiKey ? undefined : readText(agyTokenFile(pick.home))
    const plan = await launchAgy(machine, {
      tabId,
      cwd,
      resumeId,
      env: {
        ANT_ACCOUNT: pick.account,
        ...(apiKey ? { [AGY_KEY_FROM_KOLOFT]: apiKey } : {}),
        ...(signIn ? { [AGY_SIGN_IN_FROM_KOLOFT]: signIn } : {}),
        ...(ownerTitle ? { [AGY_OWNER_TITLE_ENV]: ownerTitle } : {})
      },
      updateSwitchesNow,
      program: agyTab({
        tabId,
        account: pick.account,
        banner: pick.banner,
        args: agyArgs(picked, resumeId, permission, firstMessage),
        firstMessage,
        apiToken: randomBytes(24).toString('hex'),
        settings: agyJsonText(settings),
        hooks: agyJsonText(hooks),
        skillsList:
          config.ownersSkills && agyJsonText(skillsListNaming(config.ownersSkills.folder)),
        onboarding: readText(agyOnboardingFile(pick.home)),
        start: instructions ? sessionStartOutput(instructions) : undefined,
        koloftSkill: agentTools,
        docsSkill: this.deps.docsWritingOn(),
        ownCopy: wantedOnAMachine(agyVersionsNow(this.deps.testedVersions)),
        tellThatTheirsIsNewer: !opts.conductor && !opts.scheduled && !opts.ownerWords
      }),
      portOffset: resource ? portOffset(resource.worktreeName) : undefined,
      standing: standingFor({
        koloftPrompt,
        ownerText: opts.ownerText,
        conductor: false,
        workspaceParts: ctx.workspaceParts,
        resumes: resumeId
      })
    })
    const handle = this.deps.pty.create({
      id: tabId,
      kind: 'agy',
      koloftShim: true,
      cwd: plan.spawnCwd,
      cols: opts.cols,
      rows: opts.rows,
      shell: plan.shell,
      setupCommand: remote.setupLine(),
      launchCommand: () => plan.launchCommand(),
      resumeSessionId: opts.resumeSessionId,
      resized: plan.resized,
      remoteHost: where.host
    })
    const mirror = remote.mirrorDir(where.host)
    const attachTo = plan.attach ? resumeId : undefined
    const tabItsAgentWritesAs = (attachTo && opts.agentStartedUnder) || tabId
    const logName = (attachTo && attachedLog(mirror, attachTo)) || agyLogName(tabItsAgentWritesAs)
    const logFile = path.join(mirror, logName)
    const run: AgyRun = {
      tabId: handle.id,
      cwd,
      workspace,
      resource,
      explicitStop: false,
      resumeKey: opts.resumeSessionId,
      launchName: opts.name,
      givenTitle: opts.name,
      permission: opts.permission ?? 'default',
      bypassing: permission === 'bypass',
      account: pick.account,
      ownPick: plan.attach ? kept : ownPickOf(picked.model, picked.effort),
      remote: {
        host: where.host,
        tmuxName: plan.tmuxName,
        agentStartedUnder: opts.agentStartedUnder,
        costFile: agyCostName(tabThatWroteAgyLog(logName))
      },
      log: new LineTail(
        logFile,
        (line) => this.onLogLine(run, line),
        attachTo ? READS_NOTHING_UNTIL_TAKEN_UP : 0
      ),
      logFromBeforeThisRunNotTakenUp: !!attachTo,
      touched: new Map(),
      liveWrites: 0,
      releaseTools: () => undefined
    }
    if (attachTo)
      setImmediate(() => {
        if (this.runs.get(run.tabId) !== run || run.explicitStop || run.stopping) return
        this.bindTo(run, attachTo)
        if (remote.mirrorPulledThisRun(where.host)) this.takeUpTheLogFromBeforeThisRun(run)
      })
    void remote.nextPull(where.host)
    return run
  }

  private startTicking(): void {
    this.ticking ??= setInterval(() => this.tick(), TICK_MS)
    this.ticking.unref?.()
  }

  protected async endRun(run: AgyRun): Promise<void> {
    run.stream?.close()
    this.stopTitleChase(run)
    if (run.compacting?.timer) clearTimeout(run.compacting.timer)
    this.clearForeignTimers(run)
    if (!run.remote) return
    const { host, tmuxName } = run.remote
    const itsTerminalStillRuns = this.deps.pty.get(run.tabId)?.alive
    const agentStartedUnder = itsTerminalStillRuns ? run.remote.agentStartedUnder : undefined
    const machine = this.deps.remote.machine(host)
    const title = this.shownTitleOf(run.info)
    try {
      fs.rmSync(machine.tabFiles(run.tabId).dir, { recursive: true, force: true })
    } catch (error) {
      this.deps.error(`Could not remove the files of an Antigravity tab on ${host}: ${error}`)
    }
    if (this.shuttingDown) {
      const noConversationSeenYet = !run.info && !sessionIdOfTmux(tmuxName)
      // ADR-0044
      if (noConversationSeenYet && this.deps.remote.connected(host))
        await this.endTmuxThere(host, tmuxName, title)
      return
    }
    // ADR-0044
    const named = await machine.runScript(TAB_TMUX_NAME_SH, [run.tabId])
    await this.endTmuxThere(host, named?.trim() || tmuxName, title, run.tabId, agentStartedUnder)
    await run.remote.costWrite
    const itsAgentMayRunOn = !itsTerminalStillRuns && !!run.remote.agentStartedUnder
    if (itsAgentMayRunOn) return
    await machine.sh(AGY_DROP_COST_SH, [run.remote.costFile]).catch(() => undefined)
  }

  private tick(): void {
    if (![...this.runs.values()].some((r) => !r.remote) && this.ticking) {
      clearInterval(this.ticking)
      this.ticking = undefined
      return
    }
    for (const run of this.runs.values()) {
      if (run.explicitStop || run.remote) continue
      run.log.read()
      this.lookForABusyModel(run)
      if (
        [...(run.commands?.values() ?? [])].some(
          (c) => c.shown && c.item.kind === 'server' && c.startTime !== undefined
        )
      )
        this.publishBackground(run)
    }
  }

  private dropSpawnsOf(
    run: AgyRun,
    drop: (spawn: PendingSpawn) => boolean,
    includeRecent = true
  ): boolean {
    let changed = false
    if (run.pendingSpawns?.length) {
      const next = run.pendingSpawns.filter((s) => !drop(s))
      if (next.length !== run.pendingSpawns.length) {
        run.pendingSpawns = next.length ? next : undefined
        changed = true
      }
    }
    if (includeRecent && run.recentSpawns?.length) {
      const next = run.recentSpawns.filter((s) => !drop(s))
      if (next.length !== run.recentSpawns.length) {
        run.recentSpawns = next.length ? next : undefined
      }
    }
    return changed
  }

  // AGY§11 AGY§13 AGY§19
  private settleCommands(
    run: AgyRun,
    { conversationId, agentState, taskCount, subagents }: AgyTitleState,
    replaying = false,
    wasConfirming = false
  ): void {
    if (taskCount !== undefined) run.countsTasks = true
    if (agentState !== 'idle' && agentState !== 'reviewing') return
    let changed = false
    const hasActiveTitleSubagent = subagents?.some(
      (s) => !FINISHED_TITLE_STATES.has((s.state ?? '').toLowerCase())
    )
    const blocked =
      !replaying &&
      (run.shown === 'blocked' ||
        ((this.deps.runtime.turn(run.tabId) === 'approval' ||
          this.deps.runtime.turn(run.tabId) === 'input' ||
          !!run.exitedAskToIdle) &&
          !run.waiting?.plan))
    if (!replaying && (!conversationId || conversationId === run.info?.nativeSessionId))
      run.exitedAskToIdle = false
    const declinedConfirm = (wasConfirming || blocked) && !aSubagentAsks(run)
    const canPruneSpawns =
      declinedConfirm ||
      (subagents !== undefined && !hasActiveTitleSubagent) ||
      !(run.countsTasks && (taskCount ?? 0) > 0)
    if (!hasActiveTitleSubagent && canPruneSpawns) {
      if (
        this.dropSpawnsOf(
          run,
          (s) => s.parentId === conversationId,
          declinedConfirm || subagents !== undefined
        )
      )
        changed = true
    } else if (!hasActiveTitleSubagent && (declinedConfirm || subagents !== undefined)) {
      if (run.recentSpawns?.length) {
        const next = run.recentSpawns.filter((s) => s.parentId !== conversationId)
        run.recentSpawns = next.length ? next : undefined
      }
    }
    if (declinedConfirm && !taskCount) this.pruneUnconfirmedTasksFor(run, conversationId)
    if (!run.commands?.size && !run.schedules?.size) {
      if (
        run.unattributedBackground &&
        run.countsTasks &&
        !taskCount &&
        subagents !== undefined &&
        subagents.length === 0 &&
        !run.children?.size &&
        !run.pendingSpawns?.length
      ) {
        run.unattributedBackground = false
        changed = true
      }
      if (changed && !replaying) this.publishBackground(run)
      return
    }
    if (run.api && !replaying) {
      if (changed) this.publishBackground(run)
      return this.askCommands(run, declinedConfirm ? conversationId : undefined)
    }
    const myCommands = commandsOf(run, conversationId)
    const mySchedules = schedulesOf(run, conversationId)
    if (!taskCount && run.countsTasks) {
      const dropped = this.dropTasks(
        run,
        myCommands.map(([id]) => id),
        mySchedules.map(([id]) => id),
        replaying
      )
      if (changed && !dropped && !replaying) this.publishBackground(run)
      return
    }
    if (taskCount)
      this.takeTasksBeforeTheCutOne(run, myCommands, mySchedules, taskCount, declinedConfirm)
    for (const [, command] of myCommands) command.shown ||= !!command.ran
    for (const [, schedule] of mySchedules) schedule.shown ||= !!schedule.ran
    this.syncWakeupPending(run)
    if (replaying) return
    this.publishBackground(run)
    const shownTasks = [...myCommands, ...mySchedules].filter(([, t]) => t.shown).length
    const countAskedAbout = `${conversationId}:${taskCount}:${shownTasks}`
    if (
      run.remote &&
      taskCount !== undefined &&
      taskCount < shownTasks &&
      run.remoteCountAskedAbout !== countAskedAbout
    ) {
      run.remoteCountAskedAbout = countAskedAbout
      this.askCommands(run)
    }
  }

  private backgroundTasksOf(
    run: AgyRun
  ): ((conversationId: string) => Promise<AgyBackgroundTask[]>) | undefined {
    const { api, remote } = run
    if (api) return (id) => api.backgroundTasks(id)
    if (remote)
      return async (id) =>
        (await agyBackgroundTasks(this.deps.remote.machine(remote.host), remote.tmuxName, id)).map(
          ({ startTime: _onTheMachinesClock, ...task }) => task
        )
    return undefined
  }

  // AGY§13
  private takeTasksBeforeTheCutOne(
    run: AgyRun,
    myCommands: [string, AgyCommand][],
    mySchedules: [string, AgySchedule][],
    taskCount: number,
    declined: boolean
  ): void {
    const cutId = run.lastTool && taskIdOfCall(run.lastTool.key)
    const replyOrder = (id: string): number => stepOfTask(id) ?? Number.MAX_SAFE_INTEGER
    const unconfirmed = [...myCommands, ...mySchedules]
      .filter(([, task]) => !task.ran && !task.shown)
      .sort(([a], [b]) => replyOrder(a) - replyOrder(b))
    const cut = unconfirmed.find(([id]) => id === cutId)
    for (const [, task] of unconfirmed.filter((t) => t !== cut).slice(0, taskCount)) task.ran = true
    if (declined && cut && !run.commands?.delete(cut[0])) run.schedules?.delete(cut[0])
  }

  // AGY§13 AGY§16
  private askCommands(
    run: AgyRun,
    pruneDeclinedFor?: string,
    droppedIn: ReadonlySet<string> = new Set(),
    everyTask = true
  ): void {
    const backgroundTasks = this.backgroundTasksOf(run)
    if (!backgroundTasks) return
    if (run.askingCommands) {
      run.askCommandsAgain = {
        ...run.askCommandsAgain,
        everyTask: true,
        pruneFor: pruneDeclinedFor ?? run.askCommandsAgain?.pruneFor
      }
      return
    }
    const asked = new Set(everyTask ? taskIdsOf(run) : [])
    const conversations = new Set([...droppedIn, ...[...asked].map((id) => id.split('/')[0])])
    if (!conversations.size) return
    run.askingCommands = true
    run.endedSinceAsked = new Set()
    const ids = [...conversations]
    void Promise.allSettled(ids.map((id) => backgroundTasks(id)))
      .then((lists) => {
        if (this.runs.get(run.tabId) !== run || run.explicitStop) return
        lists.forEach((list, i) => {
          if (list.status === 'fulfilled')
            this.applyApiTasks(run, ids[i]!, list.value, false, !run.remote, asked)
          else if (ids[i] === pruneDeclinedFor) this.pruneUnconfirmedTasksFor(run, ids[i]!)
        })
        this.publishBackground(run)
      })
      .catch(() => undefined)
      .finally(() => {
        run.askingCommands = false
        const next = run.askCommandsAgain
        run.askCommandsAgain = undefined
        if (next && this.runs.get(run.tabId) === run && !run.explicitStop)
          this.askCommands(run, next.pruneFor, next.droppedIn, next.everyTask)
      })
  }

  private askAgainForWhatTheStreamDropped(run: AgyRun, dropped: string[]): void {
    if (!run.askingCommands || !dropped.length) return
    const droppedIn = new Set(run.askCommandsAgain?.droppedIn)
    for (const id of dropped) {
      run.endedSinceAsked?.add(id)
      droppedIn.add(id.split('/')[0]!)
    }
    run.askCommandsAgain = { everyTask: false, ...run.askCommandsAgain, droppedIn }
  }

  private applyApiTasks(
    run: AgyRun,
    conversationId: string,
    tasks: AgyBackgroundTask[],
    publish = true,
    dropUnshown = true,
    asked?: ReadonlySet<string>
  ): void {
    const live = new Set(tasks.map((t) => t.taskId))
    const endedWhileAsked = (id: string): boolean =>
      run.remote
        ? !!asked?.has(id) && !run.commands?.has(id) && !run.schedules?.has(id)
        : !!asked && !!run.endedSinceAsked?.has(id)
    for (const task of tasks) {
      if (endedWhileAsked(task.taskId)) continue
      const richLabel = (task.description || task.toolSummary || '').slice(
        0,
        BACKGROUND_LABEL_CHARS
      )
      if (task.toolName === 'schedule') {
        const existing = run.schedules?.get(task.taskId)
        if (existing) {
          existing.shown = true
          existing.ran = true
          if (task.isDaemon !== undefined) existing.isDaemon = task.isDaemon
          existing.item.state = 'waiting'
          if (richLabel) existing.item.label = richLabel
          if (task.startTime !== undefined) existing.startTime = task.startTime
        } else {
          const isDaemon = task.isDaemon === true
          const label = richLabel || 'Scheduled task'
          ;(run.schedules ??= new Map()).set(task.taskId, {
            item: {
              id: task.taskId,
              kind: 'monitor',
              label,
              state: 'waiting'
            },
            shown: true,
            ran: true,
            isDaemon,
            startTime: task.startTime
          })
        }
      } else {
        const existing = run.commands?.get(task.taskId)
        if (existing) {
          existing.shown = true
          existing.ran = true
          if (task.isDaemon !== undefined) {
            existing.item.kind = task.isDaemon ? 'server' : 'command'
            existing.item.state = task.isDaemon ? 'waiting' : 'working'
          }
          if (richLabel) existing.item.label = richLabel
          if (task.startTime !== undefined) existing.startTime = task.startTime
        } else {
          const isDaemon = task.isDaemon === true
          const label = richLabel || 'Background command'
          ;(run.commands ??= new Map()).set(task.taskId, {
            item: {
              id: task.taskId,
              label,
              ...(isDaemon
                ? { kind: 'server', state: 'waiting' }
                : { kind: 'command', state: 'working' })
            },
            shown: true,
            ran: true,
            startTime: task.startTime
          })
        }
      }
    }
    const askedOnlyForWhatTheStreamDropped = asked?.size === 0
    const canDrop = (id: string, shown: boolean): boolean =>
      !askedOnlyForWhatTheStreamDropped &&
      !live.has(id) &&
      (run.remote
        ? (!asked || asked.has(id)) && (shown || dropUnshown)
        : shown || (dropUnshown && (!asked || asked.has(id))))
    const deadCommands = commandsOf(run, conversationId)
      .filter(([id, c]) => canDrop(id, c.shown))
      .map(([id]) => id)
    const deadSchedules = schedulesOf(run, conversationId)
      .filter(([id, s]) => canDrop(id, s.shown))
      .map(([id]) => id)
    for (const id of deadCommands) run.commands?.delete(id)
    for (const id of deadSchedules) run.schedules?.delete(id)
    if (!asked) this.askAgainForWhatTheStreamDropped(run, [...deadCommands, ...deadSchedules])
    this.syncWakeupPending(run)
    if (publish) this.publishBackground(run)
  }

  // AGY§12 AGY§13
  private sortAnswered(
    run: AgyRun,
    conversationId: string,
    input: Record<string, unknown>,
    replaying = false
  ): void {
    const myCommands = commandsOf(run, conversationId)
    const mySchedules = schedulesOf(run, conversationId)
    if (input.invocationNum !== 0) {
      this.showTasksThatRan(run, conversationId, replaying)
    } else {
      const declinedCommands = myCommands
        .filter(([, command]) => !command.ran && !command.shown)
        .map(([id]) => id)
      const declinedSchedules = mySchedules
        .filter(([, schedule]) => !schedule.ran && !schedule.shown)
        .map(([id]) => id)
      const spawnDropped = this.dropSpawnsOf(run, (s) => s.parentId === conversationId)
      const dropped = this.dropTasks(run, declinedCommands, declinedSchedules, replaying)
      if (spawnDropped && !dropped && !replaying) this.publishBackground(run)
    }
  }

  private showTasksThatRan(run: AgyRun, conversationId: string, replaying: boolean): void {
    let revealed = false
    for (const [, task] of [
      ...commandsOf(run, conversationId),
      ...schedulesOf(run, conversationId)
    ]) {
      task.ran = true
      if (!task.shown) {
        task.shown = true
        revealed = true
      }
    }
    this.syncWakeupPending(run)
    if (revealed && !replaying) this.publishBackground(run)
  }

  private dropTasks(
    run: AgyRun,
    commandIds: string[],
    scheduleIds: string[],
    replaying = false
  ): boolean {
    let changed = false
    for (const id of commandIds) if (run.commands?.delete(id)) changed = true
    for (const id of scheduleIds) if (run.schedules?.delete(id)) changed = true
    this.syncWakeupPending(run)
    if (changed && !replaying) this.publishBackground(run)
    return changed
  }

  private syncWakeupPending(run: AgyRun): void {
    const confirmed = [...(run.schedules?.values() ?? [])].some((s) => s.shown || s.ran)
    this.deps.runtime.setWakeupPending(run.tabId, confirmed)
  }

  private hasActiveAttributed(run: AgyRun): boolean {
    for (const c of run.commands?.values() ?? [])
      if (c.shown && c.item.state === 'working') return true
    for (const s of run.schedules?.values() ?? []) if (s.shown && !s.isDaemon) return true
    for (const ch of run.children?.values() ?? []) if (ch.state === 'working') return true
    return (run.pendingSpawns?.length ?? 0) > 0
  }

  private publishBackground(run: AgyRun): void {
    const items: BackgroundItem[] = []
    let hasExplainedNonIdle = false
    let idleTeammates = 0
    for (const ch of run.children?.values() ?? []) {
      if (ch.state === 'working') {
        items.push({ id: ch.id, kind: 'agent', label: ch.label, state: 'working' })
        hasExplainedNonIdle = true
      } else {
        idleTeammates++
      }
    }
    for (const sp of run.pendingSpawns ?? []) {
      items.push({ id: sp.id, kind: 'agent', label: sp.label, state: 'working' })
      hasExplainedNonIdle = true
    }
    const now = Date.now()
    for (const c of run.commands?.values() ?? []) {
      if (!c.shown) continue
      const item: BackgroundItem =
        c.item.kind === 'server' && c.startTime !== undefined
          ? {
              ...c.item,
              ageMs: wholeMinutes(Math.max(0, now - c.startTime))
            }
          : c.item
      if (item.state === 'working') hasExplainedNonIdle = true
      items.push(
        this.stoppableStep(run, item.id) === undefined ? item : { ...item, stoppable: true }
      )
    }
    for (const s of run.schedules?.values() ?? []) {
      if (!s.shown) continue
      if (!s.isDaemon) hasExplainedNonIdle = true
      items.push(s.item)
    }
    if (idleTeammates > 0)
      items.push({
        id: 'teammates',
        kind: 'teammate',
        label: `${idleTeammates} idle`,
        state: 'waiting'
      })
    if (run.unattributedBackground && !hasExplainedNonIdle)
      items.push({
        id: 'agy-background',
        kind: 'agent',
        label: 'Active background task',
        state: 'working'
      })
    this.deps.events(run.tabId, {
      type: 'background-changed',
      items
    })
  }

  foldersToMirrorFrom(host: string, landing: string): MirrorFolder[] {
    return this.usesHost(host) ? agyFoldersToMirror(landing) : []
  }

  // AGY§29
  mirrorPulled(host: string): void {
    for (const run of this.runs.values()) {
      if (run.remote?.host !== host || run.explicitStop) continue
      if (run.logFromBeforeThisRunNotTakenUp && run.info) this.takeUpTheLogFromBeforeThisRun(run)
      run.log.read()
      this.lookForABusyModel(run)
    }
  }

  private lookForABusyModel(run: AgyRun): void {
    run.busyModel?.look(isOpen(this.deps.runtime.turn(run.tabId)))
  }

  private takeUpTheLogFromBeforeThisRun(run: AgyRun): void {
    run.logFromBeforeThisRunNotTakenUp = false
    const file = run.log.file
    const beforeThisRun = this.logsTakenUpThisRun.has(file)
      ? 0
      : this.deps.remote.sizeInTheMirrorBeforeThisRun(file)
    this.logsTakenUpThisRun.add(file)
    this.takeUpTheLog(run, beforeThisRun)
  }

  private takeUpTheLog(run: AgyRun, beforeThisRun: number): void {
    const { file } = run.log
    const log = logTail(file, beforeThisRun)
    run.log = new LineTail(file, (line) => this.onLogLine(run, line), log.size)
    this.showLastState(run, log)
  }

  noticeRemoteExits(host: string, sessionIds: string[]): void {
    for (const run of this.runs.values()) {
      const { remote } = run
      const sid = remote && sessionIdOfTmux(remote.tmuxName)
      if (remote?.host !== host || !sid || !sessionIds.includes(sid)) continue
      setTimeout(() => {
        const still = this.runs.get(run.tabId) === run && sessionIdOfTmux(remote.tmuxName) === sid
        if (!still || !this.goneThere(host, sid)) return
        void this.stop(run.tabId, 1).catch((error) => this.deps.error(String(error)))
      }, A_SESSION_LEAVES_THE_MACHINE_WITHIN_MS).unref()
    }
  }

  tmuxOfTab(tabId: string): string | undefined {
    return this.runs.get(tabId)?.remote?.tmuxName
  }

  tabOfTmuxSession(host: string, name: string): string | undefined {
    for (const run of this.runs.values()) {
      if (run.remote?.host !== host || run.explicitStop) continue
      if (run.remote.tmuxName === name)
        return this.deps.pty.get(run.tabId)?.alive ? run.tabId : undefined
    }
    return undefined
  }

  machineOfTab(tabId: string): string | undefined {
    return machineOfItsTab(this.deps.pty, this.id, tabId)
  }

  machinesWithTabs(): string[] {
    return machinesWithItsTabs(this.deps.pty, this.id)
  }

  // AGY§29
  sessionsRunningOnTheMachine(workspace: string): string[] {
    const host = parseRemoteKey(workspace)?.host
    if (!host) return []
    const running = this.deps.remote.alive(host)
    if (running.size === 0) return []
    return this.rows(workspace).flatMap((r) =>
      r.nativeSessionId && running.has(r.nativeSessionId) ? [r.id] : []
    )
  }

  async endOnTheMachine(host: string, key: string): Promise<boolean> {
    const id = identityOf(key)?.nativeSessionId
    if (!id) return false
    return this.endTmuxThere(host, tmuxSessionName(id), this.findRow(key)?.title).catch((error) => {
      this.deps.error(String(error))
      return true
    })
  }

  goneFromTheMachine(host: string, key: string): boolean {
    const id = identityOf(key)?.nativeSessionId
    return !id || !this.deps.remote.alive(host).has(id)
  }

  private goneThere(host: string, id: string): boolean {
    return this.deps.remote.connected(host) && !this.deps.remote.alive(host).has(id)
  }

  private async endTmuxThere(
    host: string,
    name: string,
    title: string | undefined,
    tabId?: string,
    agentStartedUnder?: string
  ): Promise<boolean> {
    const problem = await this.deps.remote.machine(host).tmux.end(name, tabId, agentStartedUnder)
    if (problem) this.stillRunningOn(host, problem, title)
    return !!problem
  }

  // AGY§11 AGY§12
  private showLastState(run: AgyRun, log: LogFromBeforeThisRun): void {
    let last: ProgramStatus | undefined
    let reviewing = false
    let lookingForTheEndOfTheTurnOpenAtTheQuit = false
    let endOfTheTurnOpenAtTheQuit: ProgramStatus | undefined
    let turnsAfterIt = 0
    const turnEnds = (status: ProgramStatus | undefined): boolean =>
      status?.state === 'done' || status?.state === 'error'
    const aTurnIsOpen = (): boolean => !!last && !turnEnds(last) && last.state !== 'idle'
    const walk = (text: string): void => {
      for (const read of text.split('\n').map((line) => agyLogLine(line))) {
        if (!read) continue
        if ('hook' in read) {
          this.learnBrain(run, read.hook.input.artifactDirectoryPath)
          if (read.hook.event === 'PreToolUse') this.onHook(run, read.hook)
        }
        if ('title' in read && read.title.conversationId === run.info?.nativeSessionId)
          reviewing = read.title.agentState === 'reviewing'
        const status = remoteStatus(run, read)
        if (status && lookingForTheEndOfTheTurnOpenAtTheQuit) {
          if (turnEnds(status)) endOfTheTurnOpenAtTheQuit = status
          if (turnEnds(status) || status.state === 'idle')
            lookingForTheEndOfTheTurnOpenAtTheQuit = false
        } else if (endOfTheTurnOpenAtTheQuit && status?.state === 'working' && !aTurnIsOpen())
          turnsAfterIt++
        last = status ?? last
        if (last) run.shown = last.state
      }
    }
    walk(log.beforeThisRun)
    lookingForTheEndOfTheTurnOpenAtTheQuit = aTurnIsOpen()
    walk(log.sinceThen)
    if (endOfTheTurnOpenAtTheQuit) {
      run.transcript?.tellATurnReadAsHistoryAgain(turnsAfterIt, aTurnIsOpen())
      this.emitState(run, { state: 'working' })
      this.emitState(run, endOfTheTurnOpenAtTheQuit)
      if (aTurnIsOpen()) this.emitState(run, last!)
    } else if (last) this.emitState(run, turnEnds(last) ? { state: 'idle' } : last)
    // AGY§19
    if (reviewing) void this.readPlan(run)
    this.replayTasks(run)
  }

  private resetTransientForSwitch(run: AgyRun, nextId: string): void {
    run.unattributedBackground = false
    run.mainTurnActive = false
    run.exitedAskToIdle = false
    run.stopError = undefined
    run.pendingSpawns = undefined
    run.recentSpawns = undefined
    run.knownChildren = undefined
    for (const [id, ch] of [...(run.children ?? [])]) {
      if (ch.fromTitle || id === nextId) this.removeChild(run, id)
    }
    run.wokenBySend = undefined
  }

  // AGY§11 AGY§13
  private replayTasks(run: AgyRun): void {
    const mainId = run.info?.nativeSessionId
    const titleIds = new Set<string>()
    const entries: AgyLogLine[] = []
    for (const line of readReplayLines(run.log.file)) {
      const isTitleLine = line.includes('"conversation_id"')
      if (!isTitleLine && !TASK_LINE_MARKS.some((mark) => line.includes(mark))) continue
      const read = agyLogLine(line)
      if (!read) continue
      if ('title' in read && read.title.conversationId) titleIds.add(read.title.conversationId)
      entries.push(read)
    }
    let activeConv: string | undefined
    let mainSeen = false
    let prevTitle: AgyTitleState | undefined
    for (const read of entries) {
      if ('hook' in read) {
        const { hook } = read
        if (hook.conversationId === mainId) {
          mainSeen = true
          if (activeConv !== mainId) {
            if (activeConv !== undefined) {
              this.resetTransientForSwitch(run, hook.conversationId)
              prevTitle = undefined
            }
            activeConv = mainId
          }
          this.trackTasks(run, hook, true, activeConv)
          this.applyMainLifecycleHook(run, hook, true)
        } else if (
          !mainSeen &&
          !hook.parentConversationId &&
          !hook.rootConversationId &&
          (titleIds.has(hook.conversationId) ||
            (hook.event === 'SessionStart' &&
              !run.children?.has(hook.conversationId) &&
              !run.pendingSpawns?.length &&
              !run.recentSpawns?.length))
        ) {
          if (activeConv !== undefined && hook.conversationId !== activeConv) {
            this.resetTransientForSwitch(run, hook.conversationId)
            prevTitle = undefined
          }
          activeConv = hook.conversationId
          this.trackTasks(run, hook, true, activeConv)
          this.applyMainLifecycleHook(run, hook, true)
        } else if (activeConv && this.isAttributedChild(run, hook, activeConv)) {
          this.trackTasks(run, hook, true, activeConv)
          this.onChildHook(run, hook, true, activeConv)
        } else if (
          !mainSeen &&
          !hook.parentConversationId &&
          !hook.rootConversationId &&
          (activeConv === undefined ||
            hook.conversationId === activeConv ||
            hook.event === 'SessionStart')
        ) {
          if (activeConv !== undefined && hook.conversationId !== activeConv) {
            this.resetTransientForSwitch(run, hook.conversationId)
            prevTitle = undefined
          }
          activeConv = hook.conversationId
          this.trackTasks(run, hook, true, activeConv)
          this.applyMainLifecycleHook(run, hook, true)
        } else if (hook.event === 'PostToolUse') {
          this.trackTasks(run, hook, true, activeConv)
        }
      } else {
        const tid = read.title.conversationId
        if (!tid) continue
        if (tid === mainId) {
          mainSeen = true
          if (activeConv !== undefined && activeConv !== mainId) {
            this.resetTransientForSwitch(run, mainId)
            prevTitle = undefined
          }
          activeConv = mainId
        } else if (!mainSeen && (activeConv === undefined || tid !== activeConv)) {
          if (activeConv !== undefined) {
            this.resetTransientForSwitch(run, tid)
            prevTitle = undefined
          }
          activeConv = tid
        }
        if (tid === activeConv) {
          const wasConfirming =
            prevTitle?.agentState === 'tool_use' && !!prevTitle.confirmationPending
          prevTitle = read.title
          if (read.title.agentState === 'idle' || read.title.agentState === 'reviewing')
            run.mainTurnActive = false
          if (read.title.subagents !== undefined)
            this.reconcileTitleSubagents(run, read.title.subagents, true, activeConv)
          this.settleCommands(run, read.title, true, wasConfirming)
        }
      }
    }
    this.syncWakeupPending(run)
    this.publishBackground(run)
    this.askCommands(run)
  }

  // AGY§11 AGY§12
  private onLogLine(run: AgyRun, line: string): void {
    const tmuxName = tmuxNameTold(line)
    if (run.remote && tmuxName) run.remote.tmuxName = tmuxName
    const told = run.remote && toldOnTheMachine(line)
    if (told) this.deps.error(`On ${this.deps.remote.machine(run.remote!.host).name}: ${told}`)
    const read = agyLogLine(line)
    if (!read) return
    if ('hook' in read) this.learnBrain(run, read.hook.input.artifactDirectoryPath)
    if ('hook' in read && !run.info && !run.explicitStop) this.bindTo(run, read.hook.conversationId)
    if ('hook' in read) {
      const { hook } = read
      const mainId = run.info?.nativeSessionId
      if (!mainId || hook.conversationId === mainId) {
        this.trackTasks(run, hook)
        this.onHook(run, hook)
      } else if (this.isAttributedChild(run, hook)) {
        this.trackTasks(run, hook)
        this.onChildHook(run, hook)
      } else if (run.remote || run.foreignChecked?.has(hook.conversationId)) {
        if (hook.event === 'PostToolUse') this.trackTasks(run, hook)
      } else {
        if (hook.event === 'PostToolUse') this.trackTasks(run, hook)
        const buf = (run.pendingForeignHooks ??= new Map()).get(hook.conversationId) ?? []
        if (buf.length < FOREIGN_BUFFER_MAX || hook.event === 'Stop') buf.push(hook)
        run.pendingForeignHooks.set(hook.conversationId, buf)
        if (!run.foreignResolving?.has(hook.conversationId)) {
          ;(run.foreignResolving ??= new Set()).add(hook.conversationId)
          void this.resolveChildFromDb(run, hook.conversationId)
        }
      }
    } else this.onTitle(run, read.title)
    const status = run.remote && run.info && !run.explicitStop && remoteStatus(run, read)
    if (status && status.state !== run.shown) {
      run.shown = status.state
      this.emitState(run, status)
    } else if (run.terminalState === 'blocked') void this.readAsk(run)
  }

  private clearForeignTimers(run: AgyRun): void {
    for (const timer of run.foreignTimers?.values() ?? []) clearTimeout(timer)
    run.foreignTimers = undefined
  }

  private async resolveChildFromDb(run: AgyRun, childId: string): Promise<void> {
    let retrying = false
    try {
      const ancestry = await ancestryOfAgyConversation(this.gemini, childId).catch(() => undefined)
      if (
        this.runs.get(run.tabId) !== run ||
        run.explicitStop ||
        run.stopping ||
        !run.pendingForeignHooks?.has(childId)
      )
        return
      const mainId = run.info?.nativeSessionId
      const belongs =
        !!mainId &&
        !!ancestry &&
        (ancestry.ancestors.includes(mainId) ||
          ancestry.ancestors.some((a) => run.children?.has(a) || run.knownChildren?.has(a)))
      if (belongs && !ancestry.killed) {
        const buffered = run.pendingForeignHooks.get(childId) ?? []
        run.pendingForeignHooks.delete(childId)
        run.foreignTries?.delete(childId)
        for (const hook of buffered) {
          const attributed: AgyHook = {
            ...hook,
            parentConversationId: ancestry.parentId,
            ...(ancestry.agentName && !hook.agentName ? { agentName: ancestry.agentName } : {})
          }
          if (hook.event !== 'PostToolUse') this.trackTasks(run, attributed)
          this.onChildHook(run, attributed)
        }
      } else if (ancestry) {
        run.pendingForeignHooks.delete(childId)
        run.foreignTries?.delete(childId)
        ;(run.foreignChecked ??= new Set()).add(childId)
      } else {
        const tries = (run.foreignTries?.get(childId) ?? 0) + 1
        ;(run.foreignTries ??= new Map()).set(childId, tries)
        if (tries >= FOREIGN_DB_MAX_TRIES) {
          run.pendingForeignHooks.delete(childId)
          run.foreignTries.delete(childId)
          ;(run.foreignChecked ??= new Set()).add(childId)
        } else {
          retrying = true
          const timer = setTimeout(() => {
            run.foreignTimers?.delete(childId)
            if (
              this.runs.get(run.tabId) !== run ||
              run.explicitStop ||
              run.stopping ||
              !run.pendingForeignHooks?.has(childId)
            ) {
              run.foreignResolving?.delete(childId)
              return
            }
            void this.resolveChildFromDb(run, childId)
          }, FOREIGN_DB_RETRY_MS)
          timer.unref?.()
          ;(run.foreignTimers ??= new Map()).set(childId, timer)
        }
      }
    } finally {
      if (!retrying) run.foreignResolving?.delete(childId)
    }
  }

  // AGY§9 AGY§11 AGY§19
  private onTitle(run: AgyRun, state: AgyTitleState): void {
    if (run.explicitStop || run.stopping) return
    // AGY§31
    if (run.firstLine && state.agentState === 'idle') {
      this.deps.pty.write(run.tabId, bracketedPaste(run.firstLine) + '\r')
      run.firstLine = undefined
    }
    const before = run.title
    const wasConfirming = before?.agentState === 'tool_use' && !!before.confirmationPending
    run.title = state
    this.followOwnPick(run, state)
    // AGY§9
    const picked = !!run.leftForTheResumePicker
    run.leftForTheResumePicker = !!run.info && state.conversationId === NO_CONVERSATION_YET
    if (state.conversationId && run.info?.nativeSessionId !== state.conversationId)
      this.bindTo(run, state.conversationId, picked)
    // ADR-0044
    if (run.remote && state.conversationId && state.conversationId !== before?.conversationId)
      run.remote.tmuxName = tmuxSessionName(state.conversationId)
    // AGY§31
    if (!run.info)
      return this.deps.events(run.tabId, {
        type: 'prompt-before-bind',
        shown: state.agentState === 'idle' || midTurn(state.agentState)
      })
    if (
      (state.agentState === 'idle' || state.agentState === 'reviewing') &&
      (!state.conversationId || state.conversationId === run.info.nativeSessionId)
    )
      run.mainTurnActive = false
    if (state.subagents !== undefined) this.reconcileTitleSubagents(run, state.subagents)
    this.settleCommands(run, state, false, wasConfirming)
    if (state.title && state.title !== before?.title) {
      const theTitleAgyMadeUpInItsTurn =
        !!run.givenTitle &&
        !before?.title &&
        (midTurn(state.agentState) || midTurn(before?.agentState)) &&
        state.title !== run.givenTitle
      if (!theTitleAgyMadeUpInItsTurn) {
        run.givenTitle = undefined
        this.stopTitleChase(run)
        this.retitle(run.info, state.title)
      }
    } else if (
      state.agentState === 'working' &&
      before?.agentState !== 'working' &&
      !run.givenTitle &&
      run.info.title === PLACEHOLDER_TITLES.agy &&
      run.info.nativeSessionId &&
      run.workingTitleChasedFor !== run.info.nativeSessionId &&
      !this.history.get(agySessionKey(run.info.nativeSessionId, run.remote?.host))?.name
    ) {
      run.workingTitleChasedFor = run.info.nativeSessionId
      this.chaseListedTitle(run, run.info.nativeSessionId, true)
    }
    // AGY§19
    if (state.agentState === 'reviewing' && before?.agentState !== 'reviewing')
      void this.readPlan(run)
    else if (state.agentState !== 'reviewing' && run.waiting?.plan) run.waiting = undefined
  }

  // AGY§11 AGY§13
  private reconcileTitleSubagents(
    run: AgyRun,
    subagents: NonNullable<AgyTitleState['subagents']>,
    replaying = false,
    activeMainId = run.info?.nativeSessionId
  ): void {
    let changed = false
    if (subagents.length === 0) {
      for (const [id, ch] of [...(run.children ?? [])]) {
        if (ch.fromTitle) {
          this.removeChild(run, id)
          changed = true
        }
      }
      if (changed && !replaying) this.publishBackground(run)
      return
    }
    const hadRealChildren = [...(run.children?.values() ?? [])].some((ch) => !ch.fromTitle)
    let notSeenThroughHooks =
      subagents.filter((sub) => !sub.id).length - (run.knownChildren?.size ?? 0)
    const hadPendingSpawns = (run.pendingSpawns?.length ?? 0) > 0
    const seenIds = new Set<string>()
    subagents.forEach((sub, idx) => {
      const st = (sub.state ?? '').toLowerCase()
      const label = titleSubagentLabel(sub)
      if (FINISHED_TITLE_STATES.has(st)) {
        if (sub.id && run.children?.has(sub.id)) {
          this.removeChild(run, sub.id)
          changed = true
        }
        return
      }
      const nextState: 'working' | 'waiting' = IDLE_TITLE_STATES.has(st) ? 'waiting' : 'working'
      if (sub.id) {
        seenIds.add(sub.id)
        const existing = run.children?.get(sub.id)
        if (existing) {
          if (existing.state !== nextState) {
            existing.state = nextState
            changed = true
          }
          if (label !== 'Subagent' && existing.label === 'Subagent') {
            existing.label = label
            changed = true
          }
          if (nextState === 'working' && run.unattributedBackground) {
            run.unattributedBackground = false
            changed = true
          }
        } else {
          const spawn = this.claimSpawn(run, activeMainId ?? '', true, false)
          ;(run.children ??= new Map()).set(sub.id, {
            id: sub.id,
            parentId: spawn?.parentId ?? activeMainId ?? '',
            label: spawn?.label ?? label,
            state: nextState,
            isSwarm: spawn?.isSwarm,
            swarmGroup: spawn?.swarmGroup,
            fromTitle: true,
            needsRecentClaim: !spawn && !!run.recentSpawns?.length
          })
          if (nextState === 'working') run.unattributedBackground = false
          changed = true
        }
      } else if (!hadRealChildren && !hadPendingSpawns && notSeenThroughHooks-- > 0) {
        const id = `title-subagent:${idx}`
        seenIds.add(id)
        const existing = run.children?.get(id)
        if (existing) {
          if (existing.state !== nextState) {
            existing.state = nextState
            changed = true
          }
          // AGY§13
          if (label !== 'Subagent' && existing.label === 'Subagent') {
            existing.label = label
            changed = true
          }
          if (nextState === 'working' && run.unattributedBackground) {
            run.unattributedBackground = false
            changed = true
          }
        } else {
          ;(run.children ??= new Map()).set(id, {
            id,
            parentId: activeMainId ?? '',
            label,
            state: nextState,
            fromTitle: true
          })
          if (nextState === 'working') run.unattributedBackground = false
          changed = true
        }
      }
    })
    for (const [id, ch] of [...(run.children ?? [])]) {
      if (ch.fromTitle && !seenIds.has(id)) {
        this.removeChild(run, id)
        changed = true
      }
    }
    if (changed && !replaying) this.publishBackground(run)
  }

  private bindTo(run: AgyRun, conversationId: string, pickedFromTheResumeList = false): void {
    const key = agySessionKey(conversationId, run.remote?.host)
    const known = this.history.get(key)
    const switched = !!run.info && (!!known || pickedFromTheResumeList)
    const earlyHooks = run.pendingForeignHooks?.get(conversationId)
    if (run.info) run.givenTitle = undefined
    this.stopTitleChase(run)
    run.workingTitleChasedFor = undefined
    run.touched.clear()
    run.liveWrites = 0
    run.writeStepsListed = undefined
    run.lastLiveWrite = undefined
    this.resetTransientForSwitch(run, conversationId)
    this.clearForeignTimers(run)
    run.foreignChecked = undefined
    run.foreignTries = undefined
    run.foreignResolving = undefined
    run.pendingForeignHooks = undefined
    run.waiting = undefined
    run.answeredAsk = undefined
    run.subagentAsks = undefined
    run.shown = undefined
    run.lastTitleState = undefined
    this.endCompaction(run)
    run.stream?.close()
    run.stream = undefined
    const resumed =
      switched || !!known || (!!run.resumeKey && this.nativeId(run.resumeKey) === conversationId)
    const historyReadable = !resumed
      ? undefined
      : run.remote
        ? this.deps.remote.nextPull(run.remote.host)
        : Promise.resolve()
    const transcript = agyTranscript(this.geminiOf(run.cwd), conversationId)
    run.transcript = new TranscriptFollower(transcript, historyReadable)
    run.busyModel = new AgyBusyModel(transcript, historyReadable, (busy, tell) =>
      this.deps.events(run.tabId, { type: 'model-busy', busy, tell })
    )
    this.bind(run, known ?? { id: conversationId, cwd: run.cwd }, switched ? 'switch' : 'replace')
    if (historyReadable)
      void this.listWritesFromBefore(run, conversationId, historyReadable).catch(() => undefined)
    this.watchApiState(run)
    if (earlyHooks?.length) {
      for (const hook of earlyHooks) {
        if (hook.event !== 'PostToolUse') this.trackTasks(run, hook)
        this.onHook(run, hook)
      }
    }
    if (run.commands?.size || run.schedules?.size || run.children?.size) this.publishBackground(run)
    this.syncWakeupPending(run)
    void this.refreshHistory().catch(() => undefined)
    // AGY§10
    const before = run.statesBeforeBind ?? []
    run.statesBeforeBind = undefined
    if (run.stopping) return
    const replayed = before.length > 1 && before[0].state === 'idle' ? before.slice(1) : before
    for (const status of replayed) this.emitState(run, status)
  }

  private isAttributedChild(
    run: AgyRun,
    hook: AgyHook,
    mainId = run.info?.nativeSessionId
  ): boolean {
    if (!mainId || hook.conversationId === mainId) return false
    if (run.children?.has(hook.conversationId) || run.knownChildren?.has(hook.conversationId))
      return true
    if (
      hook.parentConversationId &&
      (hook.parentConversationId === mainId ||
        run.children?.has(hook.parentConversationId) ||
        run.knownChildren?.has(hook.parentConversationId))
    )
      return true
    if (hook.rootConversationId === mainId) return true
    return (
      hook.event === 'SessionStart' &&
      ((run.pendingSpawns?.length ?? 0) > 0 ||
        (run.recentSpawns?.length ?? 0) > 0 ||
        !!run.mainTurnActive)
    )
  }

  private claimSpawn(
    run: AgyRun,
    parentId: string,
    allowAnyParent = false,
    includeRecent = true
  ): PendingSpawn | undefined {
    const take = (
      list: PendingSpawn[] | undefined,
      idx: number,
      clear: () => void
    ): PendingSpawn | undefined => {
      if (!list || idx < 0 || idx >= list.length) return undefined
      const picked = list.splice(idx, 1)[0]
      if (!list.length) clear()
      return picked
    }
    const pending = run.pendingSpawns
    const recent = includeRecent ? run.recentSpawns : undefined
    const pIdx = pending?.findIndex((s) => s.parentId === parentId) ?? -1
    if (pIdx >= 0) return take(pending, pIdx, () => (run.pendingSpawns = undefined))
    const rIdx = recent?.findIndex((s) => s.parentId === parentId) ?? -1
    if (rIdx >= 0) return take(recent, rIdx, () => (run.recentSpawns = undefined))
    if (allowAnyParent) {
      if (!run.mainTurnActive && pending?.length)
        return take(pending, 0, () => (run.pendingSpawns = undefined))
      if (recent?.length) return take(recent, 0, () => (run.recentSpawns = undefined))
    }
    return undefined
  }

  private rememberChild(run: AgyRun, child: AgyChild): void {
    ;(run.knownChildren ??= new Map()).set(child.id, {
      parentId: child.parentId,
      label: child.label,
      isSwarm: child.isSwarm,
      swarmGroup: child.swarmGroup
    })
  }

  private ensureChild(
    run: AgyRun,
    hook: AgyHook,
    activeMainId = run.info?.nativeSessionId
  ): AgyChild {
    run.unattributedBackground = false
    const existing = run.children?.get(hook.conversationId)
    if (existing) {
      existing.fromTitle = false
      if (existing.needsRecentClaim) {
        existing.needsRecentClaim = false
        if (run.recentSpawns?.length) {
          const parentId = hook.parentConversationId ?? existing.parentId ?? activeMainId ?? ''
          let idx = run.recentSpawns.findIndex((s) => s.parentId === parentId)
          if (idx < 0 && !hook.parentConversationId) idx = 0
          if (idx >= 0) {
            const [spawn] = run.recentSpawns.splice(idx, 1)
            if (!run.recentSpawns.length) run.recentSpawns = undefined
            existing.parentId = spawn.parentId
            existing.label = spawn.label
            existing.isSwarm ||= spawn.isSwarm
            existing.swarmGroup ??= spawn.swarmGroup
          }
        }
      }
      if (
        hook.agentName &&
        hook.agentName !== 'self' &&
        (existing.label === 'Subagent' || existing.label.startsWith('Subagent ('))
      ) {
        existing.label = hook.agentName
      }
      this.rememberChild(run, existing)
      return existing
    }
    const remembered = run.knownChildren?.get(hook.conversationId)
    const fallbackParentId = hook.parentConversationId ?? remembered?.parentId ?? activeMainId ?? ''
    const spawn = remembered
      ? undefined
      : this.claimSpawn(run, fallbackParentId, !hook.parentConversationId)
    const parentId = spawn?.parentId ?? fallbackParentId
    const label =
      remembered?.label ??
      spawn?.label ??
      (hook.agentName && hook.agentName !== 'self' ? hook.agentName : undefined) ??
      'Subagent'
    const child: AgyChild = {
      id: hook.conversationId,
      parentId,
      label,
      state: 'working',
      isSwarm: remembered?.isSwarm || spawn?.isSwarm,
      swarmGroup: remembered?.swarmGroup ?? spawn?.swarmGroup
    }
    ;(run.children ??= new Map()).set(hook.conversationId, child)
    this.rememberChild(run, child)
    return child
  }

  private removeChild(run: AgyRun, childId: string, killed = false): boolean {
    let removed = false
    if (run.children?.delete(childId)) removed = true
    if (killed) run.knownChildren?.delete(childId)
    for (const [id, ch] of [...(run.children ?? [])]) {
      if (ch.parentId === childId && this.removeChild(run, id, killed)) removed = true
    }
    if (killed && run.knownChildren?.size) {
      for (const [id, kn] of [...run.knownChildren]) {
        if (kn.parentId === childId) run.knownChildren.delete(id)
      }
    }
    this.dropSpawnsOf(run, (s) => s.parentId === childId)
    return removed
  }

  private confirmSpawnsForStep(
    run: AgyRun,
    parentId: string,
    step: string,
    failed: boolean
  ): boolean {
    if (!run.pendingSpawns?.length) return false
    const matched: PendingSpawn[] = []
    const next: PendingSpawn[] = []
    for (const s of run.pendingSpawns) {
      if (s.parentId === parentId && s.stepIdx === step) matched.push(s)
      else next.push(s)
    }
    if (!matched.length) return false
    run.pendingSpawns = next.length ? next : undefined
    if (!failed) run.recentSpawns = [...matched, ...(run.recentSpawns ?? [])]
    return true
  }

  private wakeSwarmByMentions(run: AgyRun, key: string, text: string | undefined): boolean {
    if (!text || !run.children?.size) return false
    const { all, names } = swarmMentions(text)
    if (!all && !names.size) return false
    const woken: { id: string; prev: 'working' | 'waiting' }[] = []
    for (const ch of run.children.values()) {
      if (!ch.isSwarm || ch.state === 'working') continue
      const label = ch.label.toLowerCase()
      const group = ch.swarmGroup?.toLowerCase()
      if (all || names.has(label) || (group ? names.has(group) : false)) {
        woken.push({ id: ch.id, prev: ch.state })
        ch.state = 'working'
      }
    }
    if (woken.length) (run.wokenBySend ??= new Map()).set(key, woken)
    return woken.length > 0
  }

  private rollbackWoken(run: AgyRun, key: string, failed: boolean): boolean {
    const woken = run.wokenBySend?.get(key)
    run.wokenBySend?.delete(key)
    if (!failed || !woken?.length) return false
    let changed = false
    for (const w of woken) {
      const ch = run.children?.get(w.id)
      if (ch && ch.state === 'working') {
        ch.state = w.prev
        changed = true
      }
    }
    return changed
  }

  private killSwarmMember(run: AgyRun, name: string): boolean {
    const target = name.toLowerCase()
    let changed = false
    for (const [id, ch] of [...(run.children ?? [])]) {
      if (!ch.isSwarm) continue
      if (ch.label.toLowerCase() === target || ch.swarmGroup?.toLowerCase() === target) {
        if (this.removeChild(run, id, true)) changed = true
      }
    }
    for (const [id, kn] of [...(run.knownChildren ?? [])]) {
      if (!kn.isSwarm) continue
      if (kn.label.toLowerCase() === target || kn.swarmGroup?.toLowerCase() === target)
        run.knownChildren?.delete(id)
    }
    if (
      this.dropSpawnsOf(
        run,
        (s) =>
          !!s.isSwarm &&
          (s.label.toLowerCase() === target || s.swarmGroup?.toLowerCase() === target)
      )
    )
      changed = true
    return changed
  }

  private wakeChildrenByRecipient(
    run: AgyRun,
    key: string,
    recipient: string | undefined
  ): boolean {
    const woken: { id: string; prev: 'working' | 'waiting' }[] = []
    if (recipient === '@children') {
      for (const ch of run.children?.values() ?? []) {
        if (ch.state !== 'working') {
          woken.push({ id: ch.id, prev: ch.state })
          ch.state = 'working'
        }
      }
    } else if (recipient) {
      const ch = run.children?.get(recipient)
      if (ch && ch.state !== 'working') {
        woken.push({ id: ch.id, prev: ch.state })
        ch.state = 'working'
      }
    }
    if (woken.length) (run.wokenBySend ??= new Map()).set(key, woken)
    return woken.length > 0
  }

  private applySubagentPostToolUse(run: AgyRun, hook: AgyHook, isMain: boolean): boolean {
    const { input } = hook
    const call = record(input.toolCall)
    const name = String(call.name ?? '')
    const args = record(call.args)
    const step = String(input.stepIdx)
    if (name === 'invoke_subagent')
      return this.confirmSpawnsForStep(run, hook.conversationId, step, !!input.error)
    if (name === 'swarm') {
      const action = argOf(args, 'action') ?? argOf(args, 'Action')
      const teammate = argOf(args, 'name') ?? argOf(args, 'Name') ?? argOf(args, 'agentName')
      if (action === 'add')
        return this.confirmSpawnsForStep(run, hook.conversationId, step, !!input.error)
      if ((action === 'kill' || action === 'remove') && teammate && !input.error)
        return this.killSwarmMember(run, teammate)
      return false
    }
    if (name === 'manage_subagents' && !input.error) {
      const action = argOf(args, 'Action')
      if (action === 'kill') {
        let changed = false
        for (const cid of listFromStrings(args.ConversationIds))
          if (this.removeChild(run, cid, true)) changed = true
        return changed
      }
      if (action === 'kill_all') {
        if (isMain) {
          if (!run.children?.size && !run.pendingSpawns?.length && !run.recentSpawns?.length)
            return false
          run.children?.clear()
          run.knownChildren?.clear()
          run.pendingSpawns = undefined
          run.recentSpawns = undefined
          return true
        }
        let changed = false
        for (const [id, ch] of [...(run.children ?? [])])
          if (ch.parentId === hook.conversationId && this.removeChild(run, id, true)) changed = true
        if (this.dropSpawnsOf(run, (s) => s.parentId === hook.conversationId)) changed = true
        return changed
      }
      return false
    }
    if (name === 'send_message' || name === 'post_message')
      return this.rollbackWoken(run, `${hook.conversationId}:${step}`, !!input.error)
    return false
  }

  private settleConversationTasksOnStop(
    run: AgyRun,
    conversationId: string,
    fullyIdle: unknown
  ): void {
    for (const [id, command] of commandsOf(run, conversationId)) {
      if (fullyIdle === false || command.ran) {
        command.ran = true
        command.shown = true
      } else if (!command.shown) {
        run.commands?.delete(id)
      }
    }
    for (const [id, schedule] of schedulesOf(run, conversationId)) {
      if (fullyIdle === false || schedule.ran) {
        schedule.ran = true
        schedule.shown = true
      } else if (!schedule.shown) {
        run.schedules?.delete(id)
      }
    }
  }

  private onChildHook(
    run: AgyRun,
    hook: AgyHook,
    replaying = false,
    activeMainId = run.info?.nativeSessionId
  ): void {
    if (run.explicitStop || run.stopping) return
    const { input, event } = hook
    switch (event) {
      case 'SessionStart':
      case 'PreInvocation':
        this.ensureChild(run, hook, activeMainId).state = 'working'
        break
      case 'PreToolUse': {
        const child = this.ensureChild(run, hook, activeMainId)
        child.state = 'working'
        const call = record(input.toolCall)
        const name = String(call.name ?? '')
        const args = record(call.args)
        const key = callKey(hook)
        if (name === 'swarm_wait') {
          child.isSwarm = true
          this.rememberChild(run, child)
        } else if (name === 'send_message') {
          this.wakeChildrenByRecipient(run, key, argOf(args, 'Recipient'))
        } else if (name === 'post_message') {
          this.wakeSwarmByMentions(run, key, argOf(args, 'text'))
        }
        break
      }
      case 'PostToolUse':
        if (run.children?.has(hook.conversationId)) this.ensureChild(run, hook, activeMainId)
        this.applySubagentPostToolUse(run, hook, false)
        break
      case 'Stop':
        this.settleConversationTasksOnStop(run, hook.conversationId, input.fullyIdle)
        if (input.fullyIdle === false) {
          this.ensureChild(run, hook, activeMainId).state = 'working'
        } else {
          const existing = run.children?.get(hook.conversationId)
          if (existing?.isSwarm) existing.state = 'waiting'
          else this.removeChild(run, hook.conversationId)
        }
        this.syncWakeupPending(run)
        break
    }
    if (!replaying) this.publishBackground(run)
  }

  private applyMainLifecycleHook(run: AgyRun, hook: AgyHook, replaying = false): boolean {
    const { input } = hook
    let changed = false
    switch (hook.event) {
      case 'PreInvocation':
        run.mainTurnActive = true
        run.exitedAskToIdle = false
        run.stopError = undefined
        run.lastTool = undefined
        break
      case 'PreToolUse': {
        run.mainTurnActive = true
        const call = record(input.toolCall)
        const name = String(call.name ?? '')
        const args = record(call.args)
        const key = callKey(hook)
        // AGY§12 AGY§29
        run.lastTool = { name, key }
        if (name === 'send_message') {
          if (this.wakeChildrenByRecipient(run, key, argOf(args, 'Recipient'))) changed = true
        } else if (name === 'post_message') {
          if (this.wakeSwarmByMentions(run, key, argOf(args, 'text'))) changed = true
        }
        break
      }
      case 'PostToolUse':
        if (run.lastTool?.key === callKey(hook)) run.lastTool = undefined
        if (this.applySubagentPostToolUse(run, hook, true)) changed = true
        break
      case 'Stop':
        run.lastTool = undefined
        run.mainTurnActive = false
        run.exitedAskToIdle = false
        this.onStop(run, input, replaying, hook.conversationId)
        break
    }
    return changed
  }

  // AGY§12
  private onHook(run: AgyRun, hook: AgyHook): void {
    if (run.explicitStop || run.stopping) return
    if (hook.conversationId !== run.info?.nativeSessionId) return
    const changed = this.applyMainLifecycleHook(run, hook, false)
    if (changed) this.publishBackground(run)
    if (hook.event === 'PostToolUse') {
      const call = record(hook.input.toolCall)
      const name = String(call.name ?? '')
      const args = record(call.args)
      const did = agyToolDid(name, (key) => argOf(args, key), args)
      if (did) this.deps.events(run.tabId, { type: 'did', what: did })
      void this.afterTool(run, hook.input)
    }
  }

  // AGY§13
  private trackTasks(
    run: AgyRun,
    hook: AgyHook,
    replaying = false,
    activeMainId = run.info?.nativeSessionId
  ): void {
    if (run.explicitStop || run.stopping) return
    const { event, input, conversationId } = hook
    if (event === 'PreInvocation') return this.sortAnswered(run, conversationId, input, replaying)
    const call = record(input.toolCall)
    const name = String(call.name ?? '')
    const args = record(call.args)
    const taskId = `${conversationId}/task-${String(input.stepIdx)}`
    const belongs =
      !run.info ||
      conversationId === activeMainId ||
      this.isAttributedChild(run, hook, activeMainId)
    if (event === 'PostToolUse') run.endedSinceAsked?.add(taskId)
    // AGY§13
    if (event === 'PreToolUse' && name === 'ask_question' && belongs) {
      this.showTasksThatRan(run, conversationId, replaying)
      if (!replaying) this.askCommands(run)
      return
    }
    if (name === 'run_command') {
      if (event === 'PreToolUse' && belongs) {
        const label =
          argOf(args, 'CommandLine')?.slice(0, BACKGROUND_LABEL_CHARS) ?? 'Background command'
        const existing = run.commands?.get(taskId)
        if (existing) {
          existing.item.label = label
        } else {
          const item: BackgroundItem = {
            id: taskId,
            label,
            ...(args.IsDaemon === true
              ? { kind: 'server', state: 'waiting' }
              : { kind: 'command', state: 'working' })
          }
          ;(run.commands ??= new Map()).set(taskId, { item, shown: false })
        }
      } else if (event === 'PostToolUse' && run.commands?.has(taskId)) {
        this.dropTasks(run, [taskId], [], replaying)
      }
      return
    }
    if (name === 'invoke_subagent' && event === 'PreToolUse' && belongs) {
      const specs = subagentSpecs(args, input.stepIdx)
      const stepIdx = String(input.stepIdx)
      const spawns = (run.pendingSpawns ??= [])
      specs.forEach((spec, i) => {
        spawns.push({
          id: `${conversationId}/subagent-${stepIdx}-${i}`,
          parentId: conversationId,
          stepIdx,
          label: spec.label
        })
      })
      if (!replaying) this.publishBackground(run)
      return
    }
    if (name === 'swarm' && event === 'PreToolUse' && belongs) {
      const action = argOf(args, 'action') ?? argOf(args, 'Action')
      const teammate = argOf(args, 'name') ?? argOf(args, 'Name') ?? argOf(args, 'agentName')
      if (action === 'add' && teammate) {
        const stepIdx = String(input.stepIdx)
        const spawns = (run.pendingSpawns ??= [])
        swarmMemberNames(teammate, args).forEach((member, i) => {
          spawns.push({
            id: `${conversationId}/swarm-${stepIdx}-${i}`,
            parentId: conversationId,
            stepIdx,
            label: member.slice(0, BACKGROUND_LABEL_CHARS),
            isSwarm: true,
            swarmGroup: teammate
          })
        })
        if (!replaying) this.publishBackground(run)
      }
      return
    }
    if (name !== 'schedule' && name !== 'manage_task') return
    const schedules = (run.schedules ??= new Map())
    const before = schedules.size
    let changed = false
    if (name === 'schedule') {
      if (event === 'PreToolUse' && belongs) {
        const isDaemon = args.IsDaemon === true
        const label = agyScheduleLabel(args)
        const existing = schedules.get(taskId)
        if (existing) {
          existing.item.label = label
          existing.isDaemon = isDaemon
        } else {
          const item: BackgroundItem = {
            id: taskId,
            kind: 'monitor',
            label,
            state: 'waiting'
          }
          schedules.set(taskId, { item, shown: false, isDaemon })
        }
      } else if (event === 'PostToolUse' && schedules.delete(taskId)) {
        changed = true
      }
    } else if (event === 'PostToolUse' && argOf(args, 'Action') === 'kill' && !input.error) {
      const killed = argOf(args, 'TaskId') ?? ''
      const id = killed.includes('/') ? killed : `${conversationId}/${killed}`
      run.endedSinceAsked?.add(id)
      if (schedules.delete(id)) changed = true
      if (run.commands?.delete(id)) changed = true
    }
    if (schedules.size !== before) this.syncWakeupPending(run)
    if (changed && !replaying) this.publishBackground(run)
  }

  // AGY§8 AGY§12
  private async afterTool(run: AgyRun, input: Record<string, unknown>): Promise<void> {
    const call = record(input.toolCall)
    const name = String(call.name ?? '')
    const args = record(call.args)
    const target = argOf(args, 'TargetFile') ?? argOf(args, 'Path')
    const where = parseRemoteKey(run.cwd)
    const shellWrote = shellWrittenFiles(input[SHELL_WROTE_FIELD]).map((f) =>
      where ? formatRemoteKey(where.host, f) : f
    )
    if (shellWrote.length) {
      for (const file of shellWrote) noteWrite(run.touched, file, 0, 0, Date.now())
      this.publishWrite(run, shellWrote[shellWrote.length - 1])
    }
    if (!WRITING_TOOLS.has(name) || !target || input.error) return
    const { written, file } = writtenFile(run.cwd, target)
    const fromArgs = countsFromArgs(name, args)
    let counts = fromArgs ?? { added: 0, removed: 0 }
    if (!fromArgs && run.info) {
      const boundTo = run.transcript
      if (run.remote) await this.deps.remote.nextPull(run.remote.host)
      const transcript = agyTranscript(this.geminiOf(run.cwd), run.info.nativeSessionId!)
      const diff = await lastDiffFor(transcript, written)
      if (run.transcript !== boundTo) return
      if (diff) counts = diffCounts(diff)
    }
    if (!listedFirstTime(run, input.stepIdx)) counts = { added: 0, removed: 0 }
    noteWrite(run.touched, file, counts.added, counts.removed, Date.now())
    this.publishWrite(run, file)
  }

  // AGY§8 AGY§12
  private async listWritesFromBefore(
    run: AgyRun,
    conversationId: string,
    readable: Promise<void>
  ): Promise<void> {
    const boundTo = run.transcript
    await readable
    const transcript = agyTranscript(this.geminiOf(run.cwd), conversationId)
    const calls = await doneToolCalls(transcript, WRITING_TOOLS)
    if (run.transcript !== boundTo || run.stopping || this.runs.get(run.tabId) !== run) return
    let listed = false
    for (const call of calls) {
      const target = argOf(call.args, 'TargetFile') ?? argOf(call.args, 'Path')
      if (!target || !listedFirstTime(run, call.step)) continue
      const counts = countsFromArgs(call.name, call.args) ?? diffCounts(call.result)
      noteWrite(
        run.touched,
        writtenFile(run.cwd, target).file,
        counts.added,
        counts.removed,
        call.at,
        true
      )
      listed = true
    }
    if (listed)
      this.deps.events(run.tabId, wroteEvent(run.touched, run.lastLiveWrite, run.liveWrites))
  }

  private publishWrite(run: AgyRun, last: string): void {
    run.lastLiveWrite = last
    this.deps.events(run.tabId, wroteEvent(run.touched, last, ++run.liveWrites))
  }

  // AGY§12 AGY§17 AGY§22
  private onStop(
    run: AgyRun,
    input: Record<string, unknown>,
    replaying = false,
    conversationId = run.info?.nativeSessionId
  ): void {
    if (!replaying && input.terminationReason === 'ERROR')
      run.stopError = turnErrorLine(nonEmptyString(input.error))
    if (!replaying && input.terminationReason === 'TERMINAL_CUSTOM_HOOK') {
      if (run.api) this.endCompaction(run)
      else this.deps.events(run.tabId, { type: 'compacted' })
    }
    if (conversationId) this.settleConversationTasksOnStop(run, conversationId, input.fullyIdle)
    if (input.fullyIdle !== false) {
      run.unattributedBackground = false
      run.pendingSpawns = undefined
      run.recentSpawns = undefined
      for (const [id, ch] of [...(run.children ?? [])])
        if (ch.state === 'working') this.removeChild(run, id)
    } else {
      run.unattributedBackground = !this.hasActiveAttributed(run)
    }
    this.syncWakeupPending(run)
    if (!replaying) this.publishBackground(run)
  }

  // AGY§10
  private onData(tabId: string, data: string): void {
    const parser = this.parsers.get(tabId)
    if (!parser) return
    const { asked, states } = parser.push(data)
    if (asked) this.deps.pty.write(tabId, PROGRAM_STATUS_REPLY)
    const run = this.runs.get(tabId)
    if (!run || run.explicitStop || states.length === 0) return
    run.log.read()
    if (!run.info) {
      run.statesBeforeBind = sinceThePrompt(run.statesBeforeBind ?? [], states)
      this.deps.pty.wakeReady(tabId)
      return
    }
    for (const status of states) this.emitState(run, status)
  }

  // AGY§8 AGY§10
  showsPromptBeforeBind(tabId: string): boolean {
    const run = this.runs.get(tabId)
    return (
      !!run &&
      !run.info &&
      !run.explicitStop &&
      !run.firstLine &&
      run.statesBeforeBind?.at(-1)?.state === 'idle'
    )
  }

  private pruneUnconfirmedTasksFor(run: AgyRun, conversationId: string): boolean {
    let changed = false
    for (const [id, c] of commandsOf(run, conversationId))
      if (!c.ran && !c.shown && run.commands?.delete(id)) changed = true
    let schedulePruned = false
    for (const [id, s] of schedulesOf(run, conversationId))
      if (!s.ran && !s.shown && run.schedules?.delete(id)) {
        changed = true
        schedulePruned = true
      }
    if (schedulePruned) this.syncWakeupPending(run)
    return changed
  }

  private pruneUnconfirmedFor(run: AgyRun, conversationId: string): boolean {
    let changed = this.pruneUnconfirmedTasksFor(run, conversationId)
    if (this.dropSpawnsOf(run, (s) => s.parentId === conversationId)) changed = true
    return changed
  }

  private emitState(run: AgyRun, status: ProgramStatus): void {
    // AGY§10 AGY§16
    const declinedAsk = status.state === 'idle' && run.terminalState === 'blocked'
    if (status.state === 'done' || status.state === 'error' || declinedAsk) {
      run.turnEndedOnTerminal = true
    } else if (status.state === 'working') {
      if (run.turnEndedOnTerminal)
        run.terminalTurnStarts = Math.min(
          (run.terminalTurnStarts ?? 0) + 1,
          (run.streamRunStarts ?? 0) + 1
        )
      run.turnEndedOnTerminal = false
    }
    run.terminalState = status.state
    run.signInBlocks = status.state === 'blocked' && status.kind === 'auth'
    run.stoppedWithWorkLeft = false
    if (status.state === 'idle' || status.state === 'error') run.mainTurnActive = false
    if (status.state !== 'working' && status.state !== 'blocked') run.busyModel?.turnEnded()
    if (status.state === 'working') {
      run.exitedAskToIdle = false
      run.stopError = undefined
    }
    const turn = this.deps.runtime.turn(run.tabId)
    if (
      (status.state === 'idle' || status.state === 'error') &&
      (turn === 'approval' || turn === 'input') &&
      !run.waiting?.plan
    ) {
      run.exitedAskToIdle = true
      const id = run.info?.nativeSessionId
      if (id && this.pruneUnconfirmedFor(run, id)) {
        run.unattributedBackground &&= !this.hasActiveAttributed(run)
        this.publishBackground(run)
      }
    }
    run.subagentAsks = status.state === 'blocked' && status.msg === A_SUBAGENTS_ASK_MESSAGE
    if (status.state === 'blocked' && status.msg === 'Approve plan')
      void this.readPlan(run).catch((error) => this.deps.error(String(error)))
    else if (status.state === 'blocked' && status.kind !== 'auth') {
      if (run.waiting?.plan) run.waiting = undefined
      void this.readAsk(run)
    } else if (!run.waiting?.plan) run.waiting = undefined
    if (status.state === 'working') this.turnStarted(run)
    if (status.state === 'done') void this.turnDone(run)
    if (status.state === 'idle') this.carryOnAfterAnEsc(run)?.catch(() => undefined)
    // AGY§10 AGY§22
    const failedMsg =
      status.state === 'error' ? turnErrorLine(run.stopError || status.msg) : undefined
    if (failedMsg !== undefined) void this.turnDone(run, failedMsg)
    const event = statusEvent(
      failedMsg !== undefined ? { ...status, msg: failedMsg || undefined } : status
    )
    if (event) this.deps.events(run.tabId, event)
  }

  // AGY§16
  private carryOnAfterAnEsc(run: AgyRun): Promise<void> | undefined {
    const id = run.info?.nativeSessionId
    if (!id || run.stopping) return undefined
    const stays = (): boolean => !run.stopping && run.info?.nativeSessionId === id
    const hasUnread = (): boolean => stays() && hasUnreadUserMessage(this.geminiOf(run.cwd), id)
    if (!run.remote) return run.api?.carryOnAfterAnEsc(id, hasUnread)
    const machine = this.deps.remote.machine(run.remote.host)
    return callAgyApi(machine, run.remote.tmuxName, id, 'carry-on', '')
  }

  private emitFailedTurn(run: AgyRun, failed: string, endedAfterTheNextBegan = false): void {
    this.deps.events(run.tabId, {
      type: 'turn-ended',
      turn: {
        said: [],
        reply: '',
        at: Date.now(),
        cutShort: 'failed',
        ...(failed && { error: failed })
      },
      ...(endedAfterTheNextBegan && { endedAfterTheNextBegan: true })
    })
  }

  // AGY§8 AGY§10 AGY§22
  private async turnDone(run: AgyRun, failed?: string): Promise<void> {
    const seq = run.turnSeq ?? 0
    this.endCompaction(run)
    const id = run.info?.nativeSessionId
    if (!id) {
      if (failed !== undefined) this.emitFailedTurn(run, failed)
      return
    }
    this.chaseListedTitle(run, id, false)
    if (run.remote) await this.deps.remote.nextPull(run.remote.host)
    if (run.info?.nativeSessionId !== id) return
    const nextBegan = (): boolean => (run.turnSeq ?? 0) !== seq
    if (!run.transcript) {
      if (failed !== undefined) this.emitFailedTurn(run, failed, nextBegan())
      return
    }
    const read = await run.transcript.catchUp(nextBegan()).catch(() => undefined)
    if (run.info?.nativeSessionId !== id) return
    if (!read) {
      if (failed !== undefined) this.emitFailedTurn(run, failed, nextBegan())
      return
    }
    const { turns } = read
    const emitTurn = (turn: (typeof turns)[number], lastReply: string): void => {
      this.deps.events(run.tabId, {
        type: 'turn-ended',
        turn,
        ...(lastReply !== turn.reply && { lastReply }),
        ...(nextBegan() && { endedAfterTheNextBegan: true })
      })
    }
    if (failed !== undefined) {
      const last = turns.at(-1)
      for (const turn of turns.slice(0, -1))
        if (turn.reply) emitTurn(turn, run.transcript.lastReply(turn))
      emitTurn(
        {
          ...(last ?? { said: [], reply: '', at: Date.now() }),
          cutShort: 'failed',
          ...(failed && { error: failed })
        },
        last ? run.transcript.lastReply(last) : ''
      )
    } else {
      for (const turn of turns) if (turn.reply) emitTurn(turn, run.transcript.lastReply(turn))
    }
    const model = run.title?.model
    const used = run.title?.contextUsed
    const costUsd = costOfEachCallOnItsModelAndDay(read.tokensByModelAndDay, model ?? '')
    this.keepCost(run, costUsd)
    this.deps.events(run.tabId, {
      type: 'usage',
      usage: {
        ...tokenCounts(read.tokens),
        ...(costUsd !== undefined ? { costUsd } : {}),
        ...(used !== undefined ? { ctxPct: used / 100 } : {}),
        model
      }
    })
  }

  // AGY§11
  private keepCost(run: AgyRun, costUsd: number | undefined): void {
    if (run.dir) {
      const file = path.join(run.dir, 'agy-cost')
      if (costUsd === undefined) fs.rm(file, () => {})
      else fs.writeFile(file, String(costUsd), () => {})
    } else if (run.remote && !(run.explicitStop && !this.shuttingDown)) {
      const machine = this.deps.remote.machine(run.remote.host)
      const { costFile } = run.remote
      run.remote.costWrite = (
        costUsd === undefined
          ? machine.sh(AGY_DROP_COST_SH, [costFile])
          : machine.sh(AGY_KEEP_COST_SH, [costFile], { input: Buffer.from(String(costUsd)) })
      ).catch(() => undefined)
    }
  }

  // AGY§8 AGY§17
  private turnStarted(run: AgyRun): void {
    run.turnSeq = (run.turnSeq ?? 0) + 1
    this.watchApiState(run)
    const id = run.info?.nativeSessionId
    if (
      id &&
      !run.givenTitle &&
      run.workingTitleChasedFor !== id &&
      !this.history.get(agySessionKey(id, run.remote?.host))?.name
    ) {
      run.workingTitleChasedFor = id
      this.chaseListedTitle(run, id, true)
    }
  }

  private stopTitleChase(run: AgyRun): void {
    if (run.titleChase?.timer) clearTimeout(run.titleChase.timer)
    run.titleChase = undefined
  }

  // AGY§8
  private chaseListedTitle(run: AgyRun, id: string, delayFirst: boolean): void {
    const existing = run.titleChase?.id === id ? run.titleChase : undefined
    if (run.titleChase && !existing) this.stopTitleChase(run)
    if (existing) {
      if (delayFirst) return
      existing.readsLeft = LISTED_TITLE_REREADS_AFTER_A_TURN
      existing.slowReadsLeft =
        A_TITLE_STILL_MISSING_ON_THE_MACHINE_IS_READ_AT_MOST_TIMES_UNTIL_THE_NEXT_TURN
      if (!existing.timer) return
      clearTimeout(existing.timer)
      existing.timer = undefined
      void this.takeListedTitle(run, id, existing)
      return
    }
    const chase: NonNullable<AgyRun['titleChase']> = {
      id,
      readsLeft: LISTED_TITLE_REREADS_AFTER_A_TURN,
      slowReadsLeft: A_TITLE_STILL_MISSING_ON_THE_MACHINE_IS_READ_AT_MOST_TIMES_UNTIL_THE_NEXT_TURN
    }
    run.titleChase = chase
    if (delayFirst) this.takeListedTitleSoon(run, id, chase)
    else void this.takeListedTitle(run, id, chase)
  }

  private readRemoteTitle(host: string, id: string): Promise<string | undefined> {
    return agyConversationTitle(this.deps.remote.machine(host), id)
  }

  // AGY§8 AGY§11
  private async takeListedTitle(
    run: AgyRun,
    id: string,
    chase: NonNullable<AgyRun['titleChase']>
  ): Promise<void> {
    if (run.titleChase !== chase) return
    chase.timer = undefined
    const given = run.givenTitle
    const machineOutOfReach = !!run.remote && !this.deps.remote.connected(run.remote.host)
    const listed = !run.remote
      ? readAgyConversationTitle(this.gemini, id)
      : machineOutOfReach
        ? Promise.resolve(undefined)
        : this.readRemoteTitle(run.remote.host, id)
    const name = await listed.catch(() => undefined)
    if (run.titleChase !== chase) return
    const current =
      this.runs.get(run.tabId) === run &&
      !run.explicitStop &&
      !run.stopping &&
      run.info?.nativeSessionId === id
    if (current && !name && chase.readsLeft-- > 0) return this.takeListedTitleSoon(run, id, chase)
    if (
      current &&
      !name &&
      run.remote &&
      run.info?.title === PLACEHOLDER_TITLES.agy &&
      (machineOutOfReach || chase.slowReadsLeft-- > 0)
    )
      return this.takeListedTitleSoon(
        run,
        id,
        chase,
        A_TITLE_STILL_MISSING_ON_THE_MACHINE_IS_READ_AGAIN_EVERY_MS
      )
    this.stopTitleChase(run)
    if (!current || !name || !run.info) return
    if (!given) {
      if (name !== run.info.title) this.retitle(run.info, name)
      return
    }
    if (name === given) {
      run.givenTitle = undefined
      return
    }
    void this.renameInAgy(run, id, given).then(
      () => {
        if (run.givenTitle === given) run.givenTitle = undefined
        if (run.remote)
          void this.relistOnceTheMachineListsIt(run.remote.host, id, given).catch((e) =>
            this.deps.error(String(e))
          )
      },
      (e) => this.deps.error(`could not give the Antigravity conversation ${id} its name: ${e}`)
    )
  }

  // AGY§16
  private async relistOnceTheMachineListsIt(
    host: string,
    id: string,
    title: string
  ): Promise<void> {
    const deadline = Date.now() + A_RENAME_REACHES_THE_MACHINES_LIST_WITHIN_MS
    while (Date.now() < deadline) {
      await wait(REREAD_THE_MACHINES_TITLE_EVERY_MS, undefined, { ref: false })
      if (this.shuttingDown || !this.deps.remote.connected(host)) return
      const listed = await this.readRemoteTitle(host, id).catch(() => undefined)
      if (listed === title) return this.refreshHistoryStartedNow()
    }
  }

  // AGY§16 AGY§29
  private async renameInAgy(run: AgyRun, id: string, title: string): Promise<void> {
    if (!run.remote) {
      if (!run.api) throw new Error('its local API is not known')
      return run.api.rename(id, title)
    }
    return agyRename(this.deps.remote.machine(run.remote.host), run.remote.tmuxName, id, title)
  }

  // AGY§8
  private takeListedTitleSoon(
    run: AgyRun,
    id: string,
    chase: NonNullable<AgyRun['titleChase']>,
    afterMs = LISTED_TITLE_AFTER_PROMPT_MS
  ): void {
    if (run.titleChase !== chase) return
    const timer = setTimeout(() => void this.takeListedTitle(run, id, chase), afterMs)
    timer.unref?.()
    chase.timer = timer
  }

  // AGY§16 AGY§17
  private watchApiState(run: AgyRun): void {
    const id = run.info?.nativeSessionId
    if (!run.api || !id || run.stream?.conversationId === id) return
    run.stream?.close()
    run.streamShowsRunning = undefined
    run.streamRunStarts = 0
    run.terminalTurnStarts = 0
    run.turnEndedOnTerminal = false
    run.stoppedWithWorkLeft = false
    const stream = run.api.streamState(id, (message) => {
      if (
        this.runs.get(run.tabId) !== run ||
        run.info?.nativeSessionId !== id ||
        run.explicitStop ||
        run.stopping
      )
        return
      const update = agentStateUpdate(message)
      if (update.modelAnswers) run.busyModel?.waitIsOver()
      if (update.activeHook === CONTEXT_SUMMARY && !run.compacting) {
        const compacting: AgyRun['compacting'] = { shown: false }
        compacting.timer = setTimeout(() => {
          if (
            this.runs.get(run.tabId) !== run ||
            run.info?.nativeSessionId !== id ||
            run.compacting !== compacting ||
            run.explicitStop ||
            run.stopping
          )
            return
          compacting.shown = true
          this.deps.events(run.tabId, { type: 'compacting' })
        }, COMPACTION_SHOWS_AFTER_MS)
        run.compacting = compacting
      } else if (update.activeHook !== CONTEXT_SUMMARY && run.compacting) this.endCompaction(run)
      const st = update.status ?? update.executorLoopStatus
      const idleNow = st === 'CASCADE_RUN_STATUS_IDLE'
      // AGY§16
      const endsAnEarlierTurn =
        idleNow &&
        run.streamShowsRunning !== undefined &&
        (run.terminalState === 'working' || run.terminalState === 'blocked') &&
        (run.terminalTurnStarts ?? 0) > (run.streamRunStarts ?? 0)
      // AGY§10 AGY§16
      const carriesOnUnannounced = st === 'CASCADE_RUN_STATUS_RUNNING' && !!run.stoppedWithWorkLeft
      if (st && !idleNow && run.streamShowsRunning === false && !carriesOnUnannounced)
        run.streamRunStarts = (run.streamRunStarts ?? 0) + 1
      if (carriesOnUnannounced) {
        run.stoppedWithWorkLeft = false
        if (this.deps.runtime.turn(run.tabId) === 'ended')
          this.deps.events(run.tabId, { type: 'prompt' })
      }
      if (st) run.streamShowsRunning = !idleNow
      if (idleNow && !run.remote) {
        run.log.read()
        if (this.runs.get(run.tabId) !== run || run.info?.nativeSessionId !== id) return
      }
      if (update.backgroundTasksTotal === 0) {
        this.applyApiTasks(run, id, [], true, idleNow && !endsAnEarlierTurn)
      } else if (update.backgroundTasks !== undefined) {
        if (
          update.backgroundTasksTotal === undefined ||
          update.backgroundTasks.length === update.backgroundTasksTotal
        ) {
          this.applyApiTasks(
            run,
            id,
            update.backgroundTasks.map((t) => ({
              ...t,
              conversationId: t.conversationId || id
            })),
            true,
            idleNow && !endsAnEarlierTurn
          )
        } else if (run.commands?.size || run.schedules?.size) {
          this.askCommands(run)
        }
      } else if (
        update.backgroundTasksTotal !== undefined &&
        (run.commands?.size || run.schedules?.size)
      ) {
        this.askCommands(run)
      }
      if (endsAnEarlierTurn) return
      const explicitBusy = update.fullyIdle === false || (update.backgroundTasksTotal ?? 0) > 0
      const streamBusy = explicitBusy || (update.fullyIdle === undefined && idleNow)
      if (update.fullyIdle === true && idleNow) {
        this.endCompaction(run)
        run.mainTurnActive = false
        run.stoppedWithWorkLeft = false
        run.exitedAskToIdle = false
        run.unattributedBackground = false
        run.pendingSpawns = undefined
        run.recentSpawns = undefined
        if (!run.waiting?.plan) run.waiting = undefined
        for (const [cid, ch] of [...(run.children ?? [])])
          if (ch.state === 'working') this.removeChild(run, cid)
        const listed = taskIdsOf(run)
        for (const [tid, c] of [...(run.commands ?? [])])
          if (
            update.backgroundTasksTotal === 0 ||
            (!c.ran && !c.shown) ||
            (c.item.kind !== 'server' && c.item.state === 'working')
          )
            run.commands?.delete(tid)
        for (const [tid, s] of [...(run.schedules ?? [])])
          if (update.backgroundTasksTotal === 0 || (!s.ran && !s.shown) || !s.isDaemon)
            run.schedules?.delete(tid)
        this.askAgainForWhatTheStreamDropped(
          run,
          listed.filter((tid) => !run.commands?.has(tid) && !run.schedules?.has(tid))
        )
        this.syncWakeupPending(run)
        this.publishBackground(run)
        if (!run.waiting?.plan) {
          if (isOpen(this.deps.runtime.turn(run.tabId))) this.stopTheStreamShows(run)
        }
      } else if (streamBusy && idleNow) {
        run.mainTurnActive = false
        const turn = this.deps.runtime.turn(run.tabId)
        if (
          ((turn === 'approval' || turn === 'input') &&
            !run.waiting?.plan &&
            !aSubagentAsks(run)) ||
          !!run.exitedAskToIdle
        ) {
          run.exitedAskToIdle = false
          run.waiting = undefined
          this.pruneUnconfirmedFor(run, id)
          run.unattributedBackground = explicitBusy && !this.hasActiveAttributed(run)
          this.publishBackground(run)
        } else if (explicitBusy && !this.hasActiveAttributed(run)) {
          run.unattributedBackground = true
          this.publishBackground(run)
        }
        if (!run.waiting?.plan && !aSubagentAsks(run) && isOpen(turn)) {
          run.stoppedWithWorkLeft = turn === 'working' && run.terminalState === 'working'
          this.stopTheStreamShows(run)
        }
      }
    })
    run.stream = { conversationId: id, close: stream.close }
  }

  private stopTheStreamShows(run: AgyRun): void {
    run.busyModel?.turnEnded()
    this.deps.events(run.tabId, {
      type: 'stop',
      ...(run.stopError !== undefined && { failed: run.stopError })
    })
  }

  private endCompaction(run: AgyRun): void {
    const c = run.compacting
    if (!c) return
    run.compacting = undefined
    if (c.timer) clearTimeout(c.timer)
    if (c.shown) this.deps.events(run.tabId, { type: 'compacted' })
  }

  private asksWhatItsApiTells(run: AgyRun): boolean {
    return (
      this.runs.get(run.tabId) === run &&
      !run.explicitStop &&
      !run.stopping &&
      run.terminalState === 'blocked' &&
      !run.signInBlocks &&
      !run.waiting?.plan
    )
  }

  // AGY§10 AGY§16
  private readAsk(run: AgyRun): Promise<void> {
    run.readAskAgain = true
    run.readingAsk ??= this.readAskUntilFound(run).finally(() => {
      run.readingAsk = undefined
      this.readAskLater(run)
    })
    return run.readingAsk
  }

  private readAskLater(run: AgyRun): void {
    if (run.askReadLater || (run.waiting && !run.readAskAgain) || !this.asksWhatItsApiTells(run))
      return
    run.askReadLater = setTimeout(
      () => {
        run.askReadLater = undefined
        if (this.asksWhatItsApiTells(run)) void this.readAsk(run)
      },
      run.readAskAgain
        ? AN_ASK_NOT_FOUND_YET_IS_READ_AGAIN_AFTER_MS
        : AN_ASK_STILL_NOT_FOUND_IS_READ_AGAIN_AFTER_MS
    )
    run.askReadLater.unref()
  }

  private async readAskUntilFound(run: AgyRun): Promise<void> {
    let readsLeft = AN_ASK_NOT_FOUND_IS_READ_AT_MOST_TIMES
    while (readsLeft-- > 0 && this.asksWhatItsApiTells(run)) {
      const id = run.info?.nativeSessionId
      if (!id) return
      run.readAskAgain = false
      const read = await this.pendingIn(run, id).then(
        (pending) => ({ pending }),
        () => undefined
      )
      if (!this.asksWhatItsApiTells(run)) return
      if (read && run.info?.nativeSessionId === id && this.nameAsk(run, read.pending)) return
      await sleep(AN_ASK_NOT_FOUND_YET_IS_READ_AGAIN_AFTER_MS)
    }
  }

  private nameAsk(run: AgyRun, pending: PendingInteraction | undefined): boolean {
    const askId = pending && askIdFor(pending)
    const waits = askId !== undefined && askId !== run.answeredAsk
    const before = askIdOf(run.waiting)
    if (!waits) run.waiting = undefined
    else if (askId !== before) run.waiting = askOf(askId, pending!)
    if (askIdOf(run.waiting) !== before) this.changedSoon()
    this.asksMayHaveChanged(run.tabId)
    return waits
  }

  // AGY§16 AGY§29
  private async pendingIn(run: AgyRun, id: string): Promise<PendingInteraction | undefined> {
    const subagents = [...(run.knownChildren?.keys() ?? [])]
    const screen = (): Promise<string[] | undefined> => this.deps.screenLines(run.tabId)
    if (run.remote) {
      const machine = this.deps.remote.machine(run.remote.host)
      return agyPendingAsk(machine, run.remote.tmuxName, id, subagents, screen)
    }
    return run.api?.pending(id, subagents, screen)
  }

  // AGY§19 AGY§40
  private async readPlan(run: AgyRun): Promise<void> {
    const id = run.info?.nativeSessionId
    if (!id) return
    if (run.remote) await this.deps.remote.nextPull(run.remote.host)
    const stillThere = this.runs.get(run.tabId) === run && !run.explicitStop && !run.stopping
    if (!stillThere || run.info?.nativeSessionId !== id) return
    if (run.remote && run.lastTitleState !== 'reviewing') return
    const brain = path.join(agyBrain(this.geminiOf(run.cwd)), id)
    let names: string[] = []
    try {
      names = fs.readdirSync(brain).filter((n) => n.endsWith(AGY_ARTIFACT_SIDECAR))
    } catch {}
    const waiting = names
      .map((n) => ({ n, meta: readJson(path.join(brain, n)) }))
      .find((x) => x.meta.requestFeedback === true)
    if (!waiting) return
    const plan = waiting.n.replace(/\.metadata\.json$/, '')
    const askId = `plan:${id}:${plan}:${String(waiting.meta.updatedAt ?? '')}`
    if (run.waiting?.approval?.id === askId) return
    const text = readText(path.join(brain, plan))?.trim()
    run.waiting = {
      plan,
      approval: { id: askId, command: plan, ...(text && { reason: text }), plan: true }
    }
    if (run.remote) run.shown = 'blocked'
    this.deps.events(run.tabId, { type: 'notify', need: 'approval' })
    this.changedSoon()
  }

  openApproval(tabId: string): StoredApproval | undefined {
    return this.runs.get(tabId)?.waiting?.approval
  }

  openQuestion(tabId: string): StoredQuestion | undefined {
    return this.runs.get(tabId)?.waiting?.question
  }

  openAsk(tabId: string): StoredAsk | undefined {
    return this.openApproval(tabId) ?? this.openQuestion(tabId)
  }

  // AGY§10 AGY§29
  async askRead(tabId: string): Promise<void> {
    const run = this.runs.get(tabId)
    if (!run || run.waiting) return
    if (run.terminalState === 'blocked') await this.askReadAgain(run)
    else if (run.remote) await this.askItsLogHasNotToldYet(run)
  }

  // AGY§16 AGY§29
  private async askItsLogHasNotToldYet(run: AgyRun): Promise<void> {
    const id = run.info?.nativeSessionId
    if (!id || !showsChoices(await this.deps.screenLines(run.tabId))) return
    const pending = await this.pendingIn(run, id).catch(() => undefined)
    if (!pending || run.waiting || run.info?.nativeSessionId !== id) return
    const askId = askIdFor(pending)
    if (askId !== run.answeredAsk) run.waiting = askOf(askId, pending)
  }

  private async askReadAgain(run: AgyRun): Promise<void> {
    await Promise.race([this.readAsk(run), sleep(AN_ASK_READ_IS_AWAITED_FOR_MS)])
  }

  // AGY§14 AGY§16
  private async reply(run: AgyRun, ask: AgyAsk, reply: InteractionReply): Promise<boolean> {
    try {
      if (run.remote) {
        const machine = this.deps.remote.machine(run.remote.host)
        await agyReply(machine, run.remote.tmuxName, ask.pending!, reply)
      } else {
        if (!run.api) throw new Error('its local API is not known')
        await run.api.reply(ask.pending!, reply)
      }
    } catch (error) {
      console.error(`[koloft] Antigravity tab ${run.tabId} took no answer: ${errorText(error)}`)
      await this.askReadAgain(run)
      return false
    }
    const askId = askIdOf(ask)
    run.answeredAsk = String(askId)
    if (askIdOf(run.waiting) === askId) run.waiting = undefined
    const { conversationId, stepIndex } = ask.pending!
    if ('permission' in reply && !reply.permission.allow)
      this.dropTasks(run, [taskIdOfCall(`${conversationId}:${stepIndex}`)], [])
    if (run.remote) this.readAskLater(run)
    else if (this.asksWhatItsApiTells(run)) void this.readAsk(run)
    return true
  }

  // AGY§14 AGY§16
  async closeQuestions(tabId: string): Promise<boolean> {
    const run = this.runs.get(tabId)
    if (!run?.waiting?.question) return false
    return this.reply(run, run.waiting, { askQuestion: { cancelled: true } })
  }

  // AGY§14 AGY§16 AGY§19
  async answer(tabId: string, reply: string): Promise<AnsweredInPlace | false> {
    const run = this.runs.get(tabId)
    const ask = run?.waiting
    if (!run || !ask) return false
    if (ask.question) {
      const { questions } = ask.question
      const refuses = refusesTheQuestions(questions, reply)
      const answers = refuses ? undefined : questionAnswers(questions, reply)
      if (!refuses && !answers) return false
      const said: InteractionReply = answers
        ? replyToQuestions(ask.pending!, answers)
        : { askQuestion: { cancelled: true } }
      return (await this.reply(run, ask, said)) && { taken: 'now' }
    }
    const verdict = yesOrNo(reply)
    const allow = verdict === 'yes'
    const words = verdict ? undefined : reply.trim()
    if (ask.plan) {
      run.waiting = undefined
      const line = `[${allow ? 'Approved' : 'Rejected'}] ${ask.plan}`
      await this.deliverText(run, words ? `${line}\n${words}` : line)
      return { taken: 'now' }
    }
    const permission = { allow, ...(words && { userDenyInstruction: words }) }
    return (await this.reply(run, ask, { permission })) && { taken: 'now' }
  }

  // AGY§15 AGY§16
  private async deliverText(run: AgyRun, text: string): Promise<void> {
    if (!(await this.deliver(run.tabId, text)))
      this.deps.pty.write(run.tabId, bracketedPaste(text) + '\r')
  }

  // AGY§13
  async stopBackground(tabId: string, itemId: string): Promise<string | null> {
    const run = this.runs.get(tabId)
    const step = run && this.stoppableStep(run, itemId)
    if (!run || step === undefined) return COMMAND_ALREADY_ENDED
    try {
      await this.cancelInAgy(run, run.info!.nativeSessionId!, step)
    } catch {
      return 'Antigravity could not stop that command.'
    }
    run.endedSinceAsked?.add(itemId)
    this.dropTasks(run, [itemId], [])
    return null
  }

  private stoppableStep(run: AgyRun, itemId: string): number | undefined {
    return (run.remote || run.api) &&
      run.commands?.get(itemId)?.item.kind === 'command' &&
      itemId.startsWith(`${run.info?.nativeSessionId}/task-`)
      ? stepOfTask(itemId)
      : undefined
  }

  private async cancelInAgy(run: AgyRun, id: string, step: number): Promise<void> {
    if (!run.remote) {
      if (!run.api) throw new Error('its local API is not known')
      return run.api.cancelStep(id, step)
    }
    return agyCancelStep(this.deps.remote.machine(run.remote.host), run.remote.tmuxName, id, step)
  }

  // AGY§16 AGY§29
  async deliver(tabId: string, text: string): Promise<boolean> {
    const run = this.runs.get(tabId)
    const id = run?.info?.nativeSessionId
    if (!run) return typedInstead(tabId, 'its tab is not running')
    if (!id) return typedInstead(tabId, 'it is not bound to a conversation yet')
    const sending = run.remote
      ? agySend(this.deps.remote.machine(run.remote.host), run.remote.tmuxName, id, text)
      : run.api?.send(id, text)
    if (!sending) return typedInstead(tabId, 'its local API is not known')
    try {
      await sending
      return true
    } catch (error) {
      return typedInstead(tabId, errorText(error))
    }
  }
}
