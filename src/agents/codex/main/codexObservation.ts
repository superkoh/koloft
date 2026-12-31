import { pickedLimits, type LimitsOfAThread, type PickedLimits } from './codexProjectSettings'
import { PLAN_READY, type BackgroundItem } from '@shared/types'
import { codexEditTarget, codexItemDid, codexTaskName } from './codexItemDid'
import type { SessionEvent } from '@shared/sessionEvent'
import type { Turn } from '@core/agent/sessionRuntime'
import { nonEmptyString, record } from '@core/unknownValue'
import path from 'path'
import { schemeOf } from '@shared/browserRoute'
import { costUsdOf, longContextSurchargeUsd, type TokenCounts } from '@shared/pricing'
import { resolvePricing } from '@core/agent/prices'
import {
  capTouched,
  noteRead,
  noteWrite,
  touchedItem,
  type FileAcc
} from '../../../main/touchedFiles'
import { TAB_OPEN_SHIM_SENT } from '../../../main/openShimScript'
import type { CodexFrameHead, ReadFrame, TurnOfAReplacedServer } from './codexTransport'
import {
  TurnLog,
  turnErrorLine,
  type SaidLine,
  type TurnCutShort,
  type Turn as TalkTurn
} from '@shared/turns'
import type { Question } from '@core/agent/ask'
import type { StoredAsk } from '@agents/kit/main/keyAnswers'
import { codexAnswerById, codexQuestionOf, type AnswerById } from './codexAsk'
import { WORDS_OF_A_MODEL_AT_CAPACITY } from './codexCatalog'
import type { TurnsLeftRunning } from './turnsLeftRunning'
import { UnseenTurns, type AskOfThread, type UnseenTurnNews } from './unseenTurns'
import { AsksInLine, type AskId, type ReadableAsk, type WaitingAsk } from './asksInLine'

// CODEX§45
function saysTheModelIsAtCapacity(error: Record<string, unknown>): boolean {
  return (
    error.codexErrorInfo === 'serverOverloaded' ||
    (typeof error.additionalDetails === 'string' &&
      error.additionalDetails.includes(WORDS_OF_A_MODEL_AT_CAPACITY))
  )
}

function turnMovedOn(method: string, item: Record<string, unknown>): boolean {
  return (
    ((method === 'item/started' || method === 'item/completed') && item.type !== 'userMessage') ||
    method === 'error' ||
    method === 'thread/tokenUsage/updated' ||
    method === 'turn/started' ||
    method === 'turn/completed' ||
    asksTheOwner(method)
  )
}

export interface CodexThread {
  id: string
  cwd: string
  name?: string | null
  preview?: string
  createdAt?: number
  updatedAt?: number
  forkedFromId?: string | null
  path?: string | null
  ephemeral?: boolean
  parentThreadId?: string | null
  threadSource?: string
  canAcceptDirectInput?: boolean
  source?: unknown
  model?: string | null
  status?: { type: string; activeFlags?: string[] }
}

// CODEX§2
export function userThread(value: unknown): CodexThread | null {
  const t = record(value)
  if (
    typeof t.id !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t.id) ||
    typeof t.cwd !== 'string' ||
    !path.isAbsolute(t.cwd)
  )
    return null
  if (
    t.ephemeral === true ||
    t.threadSource === 'system' ||
    t.parentThreadId ||
    t.canAcceptDirectInput === false ||
    Object.hasOwn(record(t.source), 'subAgent')
  )
    return null
  for (const key of ['name', 'preview', 'path', 'model']) {
    if (t[key] !== undefined && t[key] !== null && typeof t[key] !== 'string') return null
  }
  return t as unknown as CodexThread
}

export interface ThreadOpened {
  type: 'bound'
  thread: CodexThread
  change: 'replace' | 'switch'
  approver?: string
  approverIsTheirPick: boolean
  limits: LimitsOfAThread
  forkedNowFrom?: string | null
}

// CODEX§49
const OPENS_A_HELPER = '/subagents'

export type CodexEvent =
  | Exclude<SessionEvent, { type: 'bound' | 'unseen-turn' }>
  | ThreadOpened
  | { type: 'turn-failed'; message: string }
  | { type: 'left-turn'; threadId: string; news: UnseenTurnNews }
  | { type: 'follow-left-thread'; threadId: string; follow: boolean }
  | { type: 'interrupted'; threadId: string }
  | { type: 'limits-picked'; threadId: string; pick: PickedLimits }

const TURN_EVENT: Record<Turn, CodexEvent> = {
  working: { type: 'prompt' },
  approval: { type: 'notify', need: 'approval' },
  input: { type: 'notify', need: 'input' },
  ended: { type: 'stop' }
}

const TURN_CUT_SHORT: Record<string, TurnCutShort | undefined> = {
  failed: 'failed',
  interrupted: 'interrupted'
}

// CODEX§16
const RAN_TO_ITS_END = ['completed', 'failed']

function failedWithNoWords(turn: Record<string, unknown>): TalkTurn {
  const error = turnErrorLine(nonEmptyString(record(turn.error).message))
  return {
    said: [],
    reply: '',
    at: typeof turn.completedAt === 'number' ? turn.completedAt * 1000 : Date.now(),
    cutShort: 'failed',
    ...(error && { error })
  }
}

function patchDelta(kind: unknown, diff: string): { added: number; removed: number } {
  const lines = diff.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  if (kind === 'add') return { added: lines.length, removed: 0 }
  return {
    added: lines.filter((l) => l.startsWith('+')).length,
    removed: lines.filter((l) => l.startsWith('-')).length
  }
}

const itemIds = new WeakMap<SaidLine, string>()

export const itemIdOf = (line: SaidLine): string | undefined => itemIds.get(line)

function codexTurnLine(item: Record<string, unknown>, at: number): SaidLine | null {
  const line = saidInItem(item, at)
  if (line && typeof item.id === 'string') itemIds.set(line, item.id)
  return line
}

// CODEX§19
function saidInItem(item: Record<string, unknown>, at: number): SaidLine | null {
  if (item.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim())
    return { who: 'assistant', text: item.text.trim(), at }
  if (item.type !== 'userMessage' || !Array.isArray(item.content)) return null
  const text = item.content
    .map(record)
    .flatMap((c) => (c.type === 'text' && typeof c.text === 'string' ? [c.text] : []))
    .join('\n')
    .trim()
  return text ? { who: 'owner', text, at } : null
}

// CODEX§19
const CODEX_TOOL_ITEMS: ReadonlySet<string> = new Set([
  'commandExecution',
  'fileChange',
  'mcpToolCall',
  'dynamicToolCall',
  'collabAgentToolCall',
  'subAgentActivity',
  'webSearch',
  'imageView',
  'sleep',
  'imageGeneration',
  'functionCallOutput'
])

function isCodexToolStart(item: Record<string, unknown>): boolean {
  return (
    typeof item.type === 'string' &&
    CODEX_TOOL_ITEMS.has(item.type) &&
    (item.type !== 'subAgentActivity' || item.kind === 'started')
  )
}

// CODEX§19
export function codexTurns(turns: unknown): TurnLog {
  const log = new TurnLog()
  for (const turn of Array.isArray(turns) ? turns.map(record) : []) {
    const at = typeof turn.completedAt === 'number' ? turn.completedAt * 1000 : 0
    for (const item of Array.isArray(turn.items) ? turn.items.map(record) : []) {
      const line = codexTurnLine(item, at)
      if (line) log.add(line, true)
      else if (isCodexToolStart(item)) log.toolUsed()
    }
    const open = log.open()
    if (open) {
      const cutShort = TURN_CUT_SHORT[String(turn.status)]
      if (cutShort) open.cutShort = cutShort
      if (cutShort === 'failed') {
        const error = turnErrorLine(nonEmptyString(record(turn.error).message))
        if (error) open.error = error
      }
      log.end(open)
    }
  }
  return log
}

// CODEX§4
function childAgentLabel(id: string, agentPath?: unknown): string {
  return codexTaskName(agentPath) ?? `Agent ${id.slice(0, 8)}`
}

// CODEX§4
function helperStateOf(status: unknown): BackgroundItem['state'] {
  const { type, activeFlags } = record(status)
  if (type === 'active')
    return Array.isArray(activeFlags) && activeFlags.length > 0 ? 'unknown' : 'working'
  return type === 'idle' || type === 'notLoaded' || type === 'systemError' ? 'waiting' : 'unknown'
}

// CODEX§4
export function agentPathOf(thread: Record<string, unknown>): string | undefined {
  const { thread_spawn: spawn } = record(record(thread.source).subAgent)
  return nonEmptyString(record(spawn).agent_path)
}

const OPEN_ONE_TARGET = /^open\s+(?:'([^']+)'|"([^"]+)"|([^\s'"-]\S*))$/
const OPEN_RAN = ['completed', 'failed']

const ITEMS_WITHOUT_STATUS: ReadonlySet<string> = new Set(['webSearch', 'subAgentActivity'])

// CODEX§4 CODEX§12
function itemFinished(item: Record<string, unknown>): boolean {
  if (item.status === 'completed') return true
  if (ITEMS_WITHOUT_STATUS.has(item.type as string)) return item.status === undefined
  return (
    item.type === 'commandExecution' &&
    item.status === 'failed' &&
    typeof item.exitCode === 'number' &&
    item.exitCode > 0
  )
}

function openTarget(command: string, cwd: unknown): string | null {
  const m = OPEN_ONE_TARGET.exec(command.trim())
  const arg = m && (m[1] ?? m[2] ?? m[3])
  if (!arg) return null
  if (schemeOf(arg)) return arg
  return typeof cwd === 'string' && path.isAbsolute(cwd) ? path.resolve(cwd, arg) : null
}

const THREAD_OPENERS = ['thread/start', 'thread/resume', 'thread/fork']
const CLIENT_METHODS_OBSERVED = [
  ...THREAD_OPENERS,
  'thread/unsubscribe',
  'thread/settings/update',
  'turn/start',
  'turn/steer'
]
const SERVER_METHODS_OBSERVED = [
  'item/started',
  'item/completed',
  'thread/status/changed',
  'turn/started',
  'turn/completed',
  'thread/name/updated',
  'thread/tokenUsage/updated',
  'thread/closed',
  'serverRequest/resolved',
  'error'
]

// CODEX§4
const COMMAND_PRINTED = 'item/commandExecution/outputDelta'
const A_PRINT_IS_NOTED_ONCE_PER_MS = 2_000

// CODEX§3
function asksTheOwner(method: string): boolean {
  return (
    method.endsWith('/requestApproval') ||
    method === 'item/tool/requestUserInput' ||
    method === 'mcpServer/elicitation/request'
  )
}

const isApproval = ({ method }: Pick<WaitingAsk, 'method'>): boolean =>
  method.endsWith('/requestApproval')

function storedAskOf(
  id: AskId,
  p: Record<string, unknown>,
  method: string,
  file?: string
): StoredAsk {
  const question = codexQuestionOf(method, p)
  if (question) return { id, ...question, shownBy: Date.now() }
  return {
    id,
    ...(typeof p.command === 'string' ? { command: p.command } : {}),
    ...(file ? { file } : {}),
    ...(typeof p.reason === 'string' ? { reason: p.reason } : {})
  }
}

function noAnswers(result: unknown): boolean {
  const answers = record(result).answers
  return !!answers && typeof answers === 'object' && Object.keys(answers).length === 0
}

interface WireTokens {
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  cacheWriteInputTokens?: number
}

function isTokenCount(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0
}

function isWireTokens(t: Record<string, unknown>): t is Record<string, unknown> & WireTokens {
  return (
    isTokenCount(t.inputTokens) &&
    isTokenCount(t.outputTokens) &&
    isTokenCount(t.cachedInputTokens) &&
    (t.cacheWriteInputTokens === undefined || isTokenCount(t.cacheWriteInputTokens))
  )
}

// CODEX§13
function tokenCountsOf(t: WireTokens): TokenCounts {
  return {
    inTok: Math.max(0, t.inputTokens - t.cachedInputTokens),
    outTok: t.outputTokens,
    cacheReadTok: t.cachedInputTokens,
    cacheWriteTok: t.cacheWriteInputTokens ?? 0,
    cacheWrite1hTok: 0
  }
}

export const SENT_AGAIN = '-again'

export interface QueuedByKoloft {
  clientId: string
  text: string
  sentAgain: boolean
  started: boolean
  turnId?: string
}

interface Activity extends BackgroundItem {
  root: string
  owner: string
  visible: boolean
  processId?: string
}

interface HelpersRead {
  onTheRowBefore: string[]
  statusToldSince: Map<string, unknown>
  completedSince: Set<string>
}

export class CodexObservation {
  private requests = new Map<
    string | number,
    {
      method: string
      generation: number
      threadId?: string
      cwd?: string
      namesTheirPick?: boolean
    }
  >()
  private serversReplaced = 0
  private asks = new AsksInLine()
  private theScreenReconnected: boolean
  private generation = 0
  private threadId?: string
  private liveTurns = new Set<string>()
  private turnsStarted = 0
  private model?: string
  private pricedThrough = 0
  private longContextSurchargeUsd = 0
  private mainTurn: Turn = 'ended'
  private publishedTurn?: Turn
  private lastTurnError?: string
  private pendingStopFailed?: string
  private waitingForInput = false
  private unanswered = false
  private roots = new Set<string>()
  private childRoots = new Map<string, string>()
  private childTurns = new Map<string, string | undefined>()
  private stoppedOnPurpose = new Set<string>()
  private helpersRead?: HelpersRead
  private activities = new Map<string, Activity>()
  private followedForItsCommands = new Map<string, string>()
  private printNoted = new Map<string, number>()
  private touched = new Map<string, FileAcc>()
  private lastTouched?: string
  private lastWritten?: string
  private liveWrites = 0
  private planReady = false
  private waitsOnABusyModel = false
  private toldBusyInTurn?: string
  private editing = new Map<string, string>()
  private startedToolItems = new Set<string>()
  private queuedByKoloft = new Map<string, QueuedByKoloft>()
  private messagesRead = new Set<string>()
  queueBeingRead: string | undefined
  private steersNotReadYet = new Set<string>()
  private serverWasReplaced = false
  private endedUnseen = new Map<string, string>()
  private unseen = new UnseenTurns((threadId, news) =>
    this.emit({ type: 'left-turn', threadId, news })
  )
  unsubscribed = false
  approverPickedInThisTab?: string
  limitsPickedInThisTab?: PickedLimits
  turns = new TurnLog()

  constructor(
    private emit: (event: CodexEvent) => void,
    private takeShellWrites: () => Promise<string[]> = async () => [],
    private leftRunning?: {
      turns: TurnsLeftRunning
      readTurns: (threadId: string) => Promise<unknown>
    },
    itsScreenRanBefore = false
  ) {
    this.theScreenReconnected = itsScreenRanBefore
  }

  private async noteShellWrites(): Promise<void> {
    const thread = this.threadId
    const wrote = await this.takeShellWrites()
    if (!wrote.length || thread !== this.threadId) return
    for (const file of wrote) noteWrite(this.touched, file, 0, 0, Date.now())
    this.lastTouched = this.lastWritten = wrote[wrote.length - 1]
    this.liveWrites++
    this.publishFiles()
  }

  // CODEX§17
  queuedMessage(clientId: string, text: string, sentAgain = false): void {
    this.queuedByKoloft.set(clientId, { clientId, text, sentAgain, started: false })
  }

  stillQueued(threadId: string, clientId: string, text: string): void {
    const known = this.queuedByKoloft.has(clientId) || this.messagesRead.has(clientId)
    if (threadId === this.threadId && !known)
      this.queuedMessage(clientId, text, clientId.endsWith(SENT_AGAIN))
  }

  queueRefused(clientId: string): void {
    this.queuedByKoloft.delete(clientId)
  }

  queueDrained(): boolean {
    if (this.threadId && this.queueBeingRead === this.threadId) return false
    for (const sent of this.queuedByKoloft.values()) if (!sent.started) return false
    return true
  }

  threadOnScreen(): string | undefined {
    return this.threadId
  }

  // CODEX§21
  holds(threadId: string): boolean {
    return this.roots.has(threadId)
  }

  hasAHelperAtWork(threadId: string): boolean {
    return [...this.activities.values()].some(
      (a) => a.root === threadId && a.kind === 'agent' && a.state === 'working'
    )
  }

  unseenNow(): { threadId: string; asks: boolean }[] {
    return this.unseen.now()
  }

  // CODEX§21
  stillLoaded(threadIds: readonly unknown[]): void {
    for (const root of [...this.roots])
      if (root !== this.threadId && !threadIds.includes(root)) this.roots.delete(root)
    this.commandsGone(({ owner }) => owner !== this.threadId && !threadIds.includes(owner))
    this.unseen.allGoneBut(threadIds)
  }

  // CODEX§21
  foundLoaded(value: unknown): boolean {
    const thread = userThread(value)
    if (!thread || thread.id === this.threadId) return false
    this.roots.add(thread.id)
    const { type } = record(thread.status)
    if (type === 'active') {
      if (!this.unseen.runs(thread.id)) this.unseen.started(thread.id)
      return true
    }
    const turnId = this.leftRunning?.turns.of(thread.id)
    if (turnId && this.unseen.runs(thread.id)) this.endedWhileUnseen(thread.id, turnId)
    this.unseen.ended(thread.id, type === 'systemError' ? '' : undefined)
    return false
  }

  private endedWhileUnseen(threadId: string, turnId: string): void {
    this.leftRunning?.turns.forget(threadId, turnId)
    this.endedUnseen.set(threadId, turnId)
  }

  waitsForTheOwner(): boolean {
    return this.publishedTurn === 'approval' || this.publishedTurn === 'input'
  }

  turnRunning(): boolean {
    return this.publishedTurn === 'working'
  }

  processOf(itemId: string): { threadId: string; processId: string } | undefined {
    const activity = this.activities.get(itemId)
    return activity?.processId
      ? { threadId: activity.owner, processId: activity.processId }
      : undefined
  }

  // CODEX§47
  commandsStillRunning(threadId: string, entries: unknown[]): void {
    let changed = false
    const listedEntries = entries.map(record)
    const keyOf = (itemId: unknown): string => `command:${threadId}:${String(itemId)}`
    const listed = new Set(listedEntries.map((entry) => keyOf(entry.itemId)))
    const wasLeft = this.leftConversationOf(threadId) !== undefined
    for (const [key, activity] of this.activities)
      if (
        activity.kind === 'command' &&
        activity.owner === threadId &&
        (wasLeft || (activity.visible && activity.state === 'unknown')) &&
        !listed.has(key)
      ) {
        this.activities.delete(key)
        changed = true
      }
    for (const entry of listedEntries) {
      const key = keyOf(entry.itemId)
      if (typeof entry.itemId !== 'string' || this.activities.has(key)) continue
      this.activities.set(key, {
        id: key,
        kind: 'command',
        label:
          typeof entry.command === 'string' ? entry.command.slice(0, 160) : 'Background command',
        state: 'unknown',
        owner: threadId,
        root: this.rootOfItOrItsCommands(threadId) ?? threadId,
        visible: true,
        processId: typeof entry.processId === 'string' ? entry.processId : undefined
      })
      changed = true
    }
    if (wasLeft && !this.unseen.runs(threadId)) this.markBackgroundCommands(threadId)
    if (changed || wasLeft) this.publishActivity()
  }

  // CODEX§4
  followIfItsCommandsRun(threadId: string): boolean {
    const root = this.leftConversationOf(threadId)
    if (!root || !this.runsACommandUnderIt(root)) return false
    this.followedForItsCommands.set(threadId, root)
    this.emit({ type: 'follow-left-thread', threadId, follow: true })
    return true
  }

  // CODEX§4
  followAHelperFoundLoaded(threadId: string, itsTurnRuns: boolean): void {
    const root = this.childRoots.get(threadId)
    if (root !== this.threadId && !itsTurnRuns) this.followIfItsCommandsRun(threadId)
    else if (root && this.runsACommandUnderIt(root))
      this.emit({ type: 'follow-left-thread', threadId, follow: true })
  }

  leftConversationOf(threadId: string): string | undefined {
    const root = this.rootOfItOrItsCommands(threadId)
    return root === this.threadId ? undefined : root
  }

  private rootOfItOrItsCommands(threadId: string): string | undefined {
    return (
      this.rootOf(threadId) ??
      [...this.activities.values()].find((a) => a.kind === 'command' && a.owner === threadId)?.root
    )
  }

  private runsACommandUnderIt(root: string): boolean {
    return [...this.activities.values()].some(
      (a) => a.root === root && a.kind === 'command' && a.visible
    )
  }

  private letGoOfThreadsWhoseCommandsEnded(): void {
    if ([...this.requests.values()].some(({ method }) => THREAD_OPENERS.includes(method))) return
    for (const [threadId, root] of this.followedForItsCommands) {
      const onScreen = root === this.threadId
      if (!onScreen && this.runsACommandUnderIt(root)) continue
      this.followedForItsCommands.delete(threadId)
      if (!onScreen) this.emit({ type: 'follow-left-thread', threadId, follow: false })
    }
  }

  private commandsGone(gone: (command: Activity) => boolean): void {
    const before = this.activities.size
    for (const [key, a] of this.activities)
      if (a.kind === 'command' && gone(a)) this.activities.delete(key)
    if (this.activities.size !== before) this.publishActivity()
  }

  processEnded(itemId: string): void {
    if (this.activities.delete(itemId)) this.publishActivity()
  }

  // CODEX§34
  screenLeft(): void {
    this.requests.clear()
    this.asks.screenLeft()
    this.theScreenReconnected = true
  }

  // CODEX§34
  serverReplaced(itsTurn: TurnOfAReplacedServer): void {
    this.serversReplaced++
    this.helpersRead = undefined
    this.activities.clear()
    this.followedForItsCommands.clear()
    this.childRoots.clear()
    this.childTurns.clear()
    this.asks.serverReplaced()
    this.stillLoaded([])
    if (itsTurn === 'may have ended') {
      this.takeStartedOnes()
      if (this.asks.all().length || this.waitingForInput) this.mainTurn = 'working'
      this.forgetRequests()
    } else {
      this.forgetStartedOnesOfEarlierTurns()
      this.serverWasReplaced ||= itsTurn === 'cut off'
      this.forgetRunningTurns()
      const cutOff = this.turns.open()
      if (cutOff) this.turns.end(cutOff)
    }
    this.publishActivity()
  }

  takeQueuedCutOffByAReplacedServer(): QueuedByKoloft[] {
    if (!this.serverWasReplaced) return []
    this.serverWasReplaced = false
    return this.takeStartedOnes()
  }

  private takeStartedOnes(): QueuedByKoloft[] {
    const started = [...this.queuedByKoloft.values()].filter((sent) => sent.started)
    for (const { clientId } of started) this.queuedByKoloft.delete(clientId)
    return started
  }

  private forgetStartedOnesOfEarlierTurns(): void {
    const lastTurn = [...this.liveTurns].at(-1)
    if (!lastTurn) return
    for (const [clientId, { started, turnId }] of this.queuedByKoloft)
      if (started && turnId && turnId !== lastTurn) this.queuedByKoloft.delete(clientId)
  }

  private forgetRequests(): void {
    this.asks.clear()
    this.waitingForInput = false
  }

  private forgetRunningTurns(): void {
    this.liveTurns.clear()
    this.forgetRequests()
    this.editing.clear()
    this.lastTurnError = undefined
    this.pendingStopFailed = undefined
    this.mainTurn = 'ended'
    this.endABusyModelWait()
  }

  // CODEX§34
  private idOutside(requestId: AskId): AskId {
    return this.serversReplaced ? `${this.serversReplaced}:${requestId}` : requestId
  }

  askInLine(): ReadableAsk | undefined {
    return this.asks.named()
  }

  // CODEX§49
  openAsk(): StoredAsk | undefined {
    const ask = this.askInLine()
    if (!ask) return undefined
    return this.asks.comesOnceItsHelperIsOpened(ask)
      ? { ...ask.named, itsBoxComesAfter: OPENS_A_HELPER }
      : ask.named
  }

  // CODEX§3
  asksStill(id: string): boolean {
    return this.asks.all().some((ask) => String(this.idOutside(ask.id)) === id)
  }

  // CODEX§49
  holdBack({ head, parse }: ReadFrame, forTheScreen: Buffer): boolean {
    return (
      head.method !== undefined &&
      asksTheOwner(head.method) &&
      this.asks.hold(parse().id as AskId, forTheScreen)
    )
  }

  takeAsksForTheScreen(): Buffer[] {
    return this.asks.takeForTheScreen()
  }

  itsBoxIsDue(id: AskId): boolean {
    return this.asks.itsBoxIsDue(id)
  }

  onlyItsBoxCanBeUp(id: AskId): boolean {
    return this.asks.onlyItsBoxCanBeUp(id)
  }

  noBoxIsUp(): void {
    this.asks.noBoxIsUp()
  }

  aBoxUpNowIsTheOneJustAnswered(): boolean {
    return this.asks.aBoxUpNowIsTheOneJustAnswered()
  }

  noAskWaits(): boolean {
    return this.asks.noneWaits()
  }

  anotherAskWaitsToo(): boolean {
    return this.asks.all().length > 1
  }

  // CODEX§49
  forgetAsksNotAskedAgain(lineCameBackAt: number): void {
    if (this.asks.forgetWhatWasNotAskedAgain(lineCameBackAt)) this.anAskIsOver()
  }

  itsAnswerDidNotGo(id: AskId): void {
    this.asks.itsAnswerDidNotGo(id)
  }

  itsAnswerIsOnItsWay(id: AskId): boolean {
    return this.asks.itsAnswerIsOnItsWay(id)
  }

  // CODEX§49
  answerById(id: AskId, reply: Parameters<typeof codexAnswerById>[1]): AnswerById | undefined {
    const ask = this.asks.get(id)
    const answer = ask && codexAnswerById(ask, reply)
    if (answer) this.asks.answeredById(id)
    return answer
  }

  // CODEX§20
  questionWentUnanswered(): boolean {
    return this.unanswered
  }

  helpersAmong(loaded: readonly unknown[]): string[] {
    const found = new Set<string>()
    const loadedIds = loaded.map((thread) => record(thread).id)
    for (let known = -1; known !== found.size;) {
      known = found.size
      for (const { id, parentThreadId: parent } of loaded.map(record)) {
        if (typeof id !== 'string' || typeof parent !== 'string' || found.has(id)) continue
        const root =
          this.rootOf(parent) ??
          this.rootOfItOrItsCommands(id) ??
          (loadedIds.includes(parent) ? undefined : parent)
        if (!root) continue
        this.childRoots.set(id, root)
        found.add(id)
      }
    }
    return [...found]
  }

  private helperTurnsMayEndUnheard(): void {
    for (const id of this.childTurns.keys()) this.childTurns.set(id, undefined)
  }

  startReadingHelpers(): HelpersRead {
    this.helperTurnsMayEndUnheard()
    const onTheRowBefore = [...this.activities.values()]
      .filter(({ kind, root }) => kind === 'agent' && root === this.threadId)
      .map(({ owner }) => owner)
    return (this.helpersRead = {
      onTheRowBefore,
      statusToldSince: new Map(),
      completedSince: new Set()
    })
  }

  // CODEX§4 CODEX§49
  helpersToTakeUp(read: HelpersRead, ids: unknown[], loaded: readonly unknown[]): string[] {
    const root = this.threadId
    if (!root || read !== this.helpersRead) return []
    for (const id of read.onTheRowBefore) {
      const { type: told } = record(read.statusToldSince.get(id))
      if (told ? told !== 'notLoaded' : ids.includes(id)) continue
      this.activities.delete(`agent:${id}`)
      this.helperOver(id, root)
    }
    const found = this.helpersAmong(loaded).filter((id) => this.childRoots.get(id) === root)
    if (this.theScreenReconnected) for (const id of found) this.asks.theScreenMustOpenFirst(id)
    this.theScreenReconnected = false
    const helpers = loaded
      .map(record)
      .filter(({ id }) => found.includes(id as string))
      .map((helper) => ({
        id: helper.id as string,
        agentPath: agentPathOf(helper),
        lastTurn: record(helper.lastTurn).status,
        status: record(read.statusToldSince.get(helper.id as string) ?? helper.status)
      }))
      .filter(({ status }) => status.type !== 'notLoaded')
    for (const { id, agentPath, lastTurn, status } of helpers) {
      const key = `agent:${id}`
      const state = helperStateOf(status)
      if (status.type === 'active') {
        this.childTurns.set(id, undefined)
        this.stoppedOnPurpose.delete(id)
      } else this.childTurnOver(id)
      const readBeforeItsNews = read.statusToldSince.has(id)
      const completed = readBeforeItsNews ? read.completedSince.has(id) : lastTurn === 'completed'
      const finished = status.type === 'idle' && (completed || this.stoppedOnPurpose.has(id))
      this.activities.set(key, {
        id: key,
        kind: 'agent',
        label: this.activities.get(key)?.label ?? childAgentLabel(id, agentPath),
        state,
        finished,
        owner: id,
        root,
        visible: !finished || agentPath === undefined
      })
    }
    this.publishActivity()
    return helpers.map(({ id }) => id)
  }

  helpersToAskAbout(joined: string[]): string[] {
    return [...this.activities.values()]
      .filter(({ kind, root }) => kind === 'agent' && root === this.threadId)
      .filter(({ owner, state, finished }) =>
        state === 'waiting' ? !finished : joined.includes(owner) && this.isInAnUnknownTurn(owner)
      )
      .map(({ owner }) => owner)
  }

  helperLastTurnIs(
    read: HelpersRead,
    threadId: string,
    turn: unknown,
    agentPath: string | undefined
  ): void {
    if (read !== this.helpersRead) return
    const { id, status } = record(turn)
    if (status === 'inProgress' && typeof id === 'string' && this.isInAnUnknownTurn(threadId))
      this.childTurns.set(threadId, id)
    const helper = this.activities.get(`agent:${threadId}`)
    if (status !== 'completed' || helper?.state !== 'waiting') return
    Object.assign(helper, { finished: true, visible: agentPath === undefined })
    this.publishActivity()
  }

  private isInAnUnknownTurn(threadId: string): boolean {
    return this.childTurns.has(threadId) && this.childTurns.get(threadId) === undefined
  }

  private printMayBeNoted(id: string, now: number): boolean {
    const activity = this.activities.get(id)
    return (
      activity?.kind === 'command' &&
      activity.visible === true &&
      now - (this.printNoted.get(id) ?? -Infinity) >= A_PRINT_IS_NOTED_ONCE_PER_MS
    )
  }

  wants(direction: 'client' | 'server', { method, replyTo }: CodexFrameHead): boolean {
    if (method === COMMAND_PRINTED && direction === 'server') {
      if (this.liveTurns.size) return false
      const now = Date.now()
      for (const id of this.activities.keys()) if (this.printMayBeNoted(id, now)) return true
      return false
    }
    if (method !== undefined)
      return direction === 'client'
        ? CLIENT_METHODS_OBSERVED.includes(method)
        : SERVER_METHODS_OBSERVED.includes(method) || asksTheOwner(method)
    return (
      replyTo !== undefined &&
      (direction === 'client' ? this.asks.knows(replyTo) : this.requests.has(replyTo))
    )
  }

  receive(direction: 'client' | 'server', value: unknown): void {
    const f = record(value),
      p = record(f.params)
    const id = typeof f.id === 'string' || typeof f.id === 'number' ? f.id : undefined
    const method = typeof f.method === 'string' ? f.method : undefined
    if (!this.wants(direction, method !== undefined ? { method } : { replyTo: id })) return
    if (direction === 'client') {
      if (id !== undefined && method && THREAD_OPENERS.includes(method)) {
        if (p.ephemeral === true || p.threadSource === 'system') return
        this.unsubscribed = false
        this.requests.set(id, {
          method,
          generation: ++this.generation,
          cwd: typeof p.cwd === 'string' && path.isAbsolute(p.cwd) ? p.cwd : undefined,
          namesTheirPick:
            p.approvalsReviewer != null && p.approvalsReviewer === this.approverPickedInThisTab
        })
      }
      if (
        id !== undefined &&
        method === 'thread/unsubscribe' &&
        typeof p.threadId === 'string' &&
        this.rootOfItOrItsCommands(p.threadId)
      ) {
        if (p.threadId === this.threadId) this.unsubscribed = false
        this.requests.set(id, { method, generation: this.generation, threadId: p.threadId })
      }
      if (method === 'turn/start' && p.threadId === this.threadId) this.unsubscribed = false
      // CODEX§17
      if (method === 'turn/steer' && typeof p.clientUserMessageId === 'string')
        this.steersNotReadYet.add(p.clientUserMessageId)
      // CODEX§11
      if (method === 'thread/settings/update') {
        this.approverPickedInThisTab =
          nonEmptyString(p.approvalsReviewer) ?? this.approverPickedInThisTab
        const pick = pickedLimits(p)
        if (pick) {
          this.limitsPickedInThisTab = pick
          this.emit({ type: 'limits-picked', threadId: String(p.threadId), pick })
        }
      }
      if (id !== undefined && !method) {
        // CODEX§20
        if (this.asks.get(id)?.method === 'item/tool/requestUserInput')
          this.unanswered = noAnswers(f.result)
        if (this.asks.answeredOnTheScreen(id)) this.anAskIsOver()
      }
      return
    }
    if (id !== undefined && !method) {
      const req = this.requests.get(id)
      if (!req) return
      this.requests.delete(id)
      const { id: opened, parentThreadId } = record(record(f.result).thread)
      // CODEX§49
      if (typeof opened === 'string' && typeof parentThreadId === 'string') {
        this.asks.theScreenOpened(opened)
        this.publishActivity()
        return
      }
      if (req.threadId && req.threadId !== this.threadId)
        return void this.followIfItsCommandsRun(req.threadId)
      if (req.generation !== this.generation) return
      if (req.method === 'thread/unsubscribe') {
        this.unsubscribed = !f.error && record(f.result).status === 'unsubscribed'
        return
      }
      if (f.error) {
        this.degraded(String(record(f.error).message ?? 'Codex could not open the session.'))
        return
      }
      const result = record(f.result)
      const thread = userThread(result.thread)
      if (!thread) {
        this.degraded('Codex returned an unsupported session response.')
        return
      }
      // CODEX§34
      const reopened = thread.id === this.threadId
      const endedWhileTheScreenWasAway =
        reopened && record(thread.status).type !== 'active' && this.liveTurns.size > 0
      if (endedWhileTheScreenWasAway) this.liveTurns.clear()
      const asksLeft = this.asksOnScreen()
      const leftAtWork =
        !reopened && (this.liveTurns.size || asksLeft.length) ? this.threadId : undefined
      if (!reopened) {
        this.unseen.backOnScreen(thread.id)
        if (leftAtWork) this.unseen.leftBehind(leftAtWork, this.liveTurns, asksLeft)
        this.asks.leftTheConversation()
        this.helperTurnsMayEndUnheard()
        this.unanswered = false
        this.serverWasReplaced = false
        this.queuedByKoloft.clear()
        this.forgetRunningTurns()
        this.touched.clear()
        this.lastTouched = this.lastWritten = undefined
        this.liveWrites = 0
        this.planReady = false
        this.startedToolItems.clear()
        this.pricedThrough = this.longContextSurchargeUsd = 0
      }
      // CODEX§11
      if (req.method === 'thread/resume' && this.threadId && this.threadId !== thread.id)
        this.limitsPickedInThisTab = undefined
      this.threadId = thread.id
      this.asks.theScreenOpened(thread.id)
      this.roots.add(thread.id)
      this.unsubscribed = false
      this.publishedTurn = undefined
      this.model = typeof result.model === 'string' ? result.model : (thread.model ?? undefined)
      const cwd =
        typeof result.cwd === 'string' && path.isAbsolute(result.cwd)
          ? result.cwd
          : (req.cwd ?? thread.cwd)
      this.emit({
        type: 'bound',
        thread: { ...thread, cwd, model: this.model },
        change: req.method === 'thread/start' ? 'replace' : 'switch',
        approver: nonEmptyString(result.approvalsReviewer),
        approverIsTheirPick: !!req.namesTheirPick,
        limits: { approvalPolicy: result.approvalPolicy, sandbox: result.sandbox },
        forkedNowFrom: req.method === 'thread/fork' ? thread.forkedFromId : undefined
      })
      if (leftAtWork) this.unseen.tellNow(leftAtWork)
      if (reopened) this.publishFiles()
      else {
        this.seedFilesFromHistory(record(result.thread))
        const turns = record(result.thread).turns
        this.turns = codexTurns(turns)
        const running = (Array.isArray(turns) ? turns.map(record) : []).find(
          (t) => t.status === 'inProgress' && typeof t.id === 'string'
        )
        const runningId = running ? String(running.id) : this.leftRunning?.turns.of(thread.id)
        if (runningId && record(thread.status).type === 'active') this.liveTurns.add(runningId)
      }
      this.status(thread.status)
      if (!reopened || endedWhileTheScreenWasAway)
        void this.tellTheTurnThatEndedUnwatched(thread.id)
      return
    }
    // CODEX§49
    if (method === 'serverRequest/resolved' && this.asks.over(p.requestId as AskId, this.threadId))
      return this.anAskIsOver()
    if (
      (method === 'turn/completed' || method === 'thread/closed') &&
      typeof p.threadId === 'string' &&
      p.threadId !== this.threadId &&
      this.asks.threadOver(p.threadId, this.threadId)
    )
      this.anAskIsOver()
    this.observeActivity(method, p)
    const root = typeof p.threadId === 'string' ? this.rootOf(p.threadId) : undefined
    if (root !== undefined && root !== this.threadId) {
      const turnId = record(p.turn).id
      if (p.threadId === root && typeof turnId === 'string') {
        if (method === 'turn/started') this.leftRunning?.turns.started(root, turnId)
        if (method === 'turn/completed') this.endedWhileUnseen(root, turnId)
      }
      if (method === 'thread/closed' && p.threadId === root) this.roots.delete(root)
      if (method === 'turn/completed' && p.threadId === root) {
        this.markBackgroundCommands(root)
        this.publishActivity()
      }
      if (id !== undefined && method && asksTheOwner(method)) {
        this.asks.askedInAnotherConversation(id)
        this.unseen.asked(root, String(p.threadId), storedAskOf(this.idOutside(id), p, method))
      } else if (method === 'serverRequest/resolved')
        this.unseen.answered(root, this.idOutside(p.requestId as AskId))
      else this.unseen.receive(root, method, p)
      return
    }
    const ownedChild = root !== undefined && p.threadId !== root
    if (!this.threadId || (p.threadId !== this.threadId && !ownedChild)) {
      if (id !== undefined) this.asks.askedInAnotherConversation(id)
      return
    }
    const item = record(p.item)
    if (!ownedChild) this.noteABusyModel(method, p, item)
    // CODEX§17
    if (
      (method === 'item/started' || method === 'item/completed') &&
      item.type === 'userMessage' &&
      typeof item.clientId === 'string'
    ) {
      this.messagesRead.add(item.clientId)
      this.steersNotReadYet.delete(item.clientId)
      const sent = this.queuedByKoloft.get(item.clientId)
      if (sent) {
        sent.started = true
        if (typeof p.turnId === 'string') sent.turnId = p.turnId
      }
    }
    const itemBelongsToOpenTurn =
      typeof p.turnId !== 'string' || this.liveTurns.size === 0 || this.liveTurns.has(p.turnId)
    if (
      method === 'item/started' &&
      !ownedChild &&
      itemBelongsToOpenTurn &&
      isCodexToolStart(item)
    ) {
      this.turns.toolUsed()
      if (typeof item.id === 'string') this.startedToolItems.add(item.id)
    }
    if (method === 'item/completed') {
      if (typeof item.id === 'string') this.editing.delete(item.id)
      if (this.noteFiles(item, true)) this.publishFiles()
      if (item.type === 'commandExecution') void this.noteShellWrites()
      this.observeOpen(item)
      const at = typeof p.completedAtMs === 'number' ? p.completedAtMs : Date.now()
      const alreadyStarted = typeof item.id === 'string' && this.startedToolItems.delete(item.id)
      if (!ownedChild) {
        const line = codexTurnLine(item, at)
        if (line) this.turns.add(line, true)
        else if (!alreadyStarted && itemBelongsToOpenTurn && isCodexToolStart(item))
          this.turns.toolUsed()
      }
    }
    // CODEX§3
    if (id !== undefined && method && asksTheOwner(method)) {
      const file = typeof p.itemId === 'string' ? this.editing.get(p.itemId) : undefined
      const threadId = p.threadId as string
      const stored = storedAskOf(this.idOutside(id), p, method, file)
      const named = isApproval({ method }) || 'questions' in stored ? stored : undefined
      this.asks.asked({ id, method, threadId, params: p, named })
      this.mainTurn = isApproval({ method }) ? 'approval' : 'input'
      if (this.mainTurn === 'input') this.markBackgroundCommands(threadId)
      this.publishActivity()
    } else if (method === 'item/started') {
      const file = codexEditTarget(item)
      if (file && typeof item.id === 'string') this.editing.set(item.id, file)
    } else if (ownedChild) {
      return
    } else if (method === 'item/completed') {
      const did =
        item.type === 'plan' ? PLAN_READY : itemFinished(item) ? codexItemDid(item) : undefined
      if (!did) return
      this.planReady = did === PLAN_READY
      this.emit({ type: 'did', what: did })
    } else if (method === 'thread/status/changed') {
      this.status(p.status)
    } else if (method === 'turn/started') {
      const turn = record(p.turn)
      this.turnsStarted++
      this.steersNotReadYet.clear()
      if (typeof turn.id === 'string') {
        this.liveTurns.add(turn.id)
        this.leftRunning?.turns.started(this.threadId, turn.id)
      }
      this.waitingForInput = false
      this.unanswered = false
      this.lastTurnError = undefined
      this.pendingStopFailed = undefined
      this.mainTurn = 'working'
      this.publishActivity()
      if (this.planReady) {
        this.planReady = false
        this.emit({ type: 'did', what: undefined })
      }
    } else if (method === 'turn/completed') {
      const turn = record(p.turn)
      if (typeof turn.id === 'string')
        for (const [clientId, sent] of this.queuedByKoloft)
          if (sent.started && (sent.turnId ?? turn.id) === turn.id)
            this.queuedByKoloft.delete(clientId)
      const fresh = typeof turn.id === 'string' && this.liveTurns.delete(turn.id)
      if (!fresh) {
        if (typeof turn.id === 'string') this.leftRunning?.turns.forget(this.threadId, turn.id)
        return
      }
      const stillLive = [...this.liveTurns].at(-1)
      if (stillLive) this.leftRunning?.turns.started(this.threadId, stillLive)
      else this.leftRunning?.turns.over(this.threadId)
      void this.noteShellWrites()
      this.asks.threadOver(this.threadId, this.threadId)
      this.waitingForInput = false
      this.markBackgroundCommands(this.threadId)
      // CODEX§3 CODEX§39
      const cutShort = TURN_CUT_SHORT[String(turn.status)]
      const turnError =
        cutShort === 'failed'
          ? turnErrorLine(nonEmptyString(record(turn.error).message) ?? this.lastTurnError)
          : undefined
      this.pendingStopFailed = turnError
      // CODEX§32
      this.mainTurn = this.liveTurns.size ? 'working' : 'ended'
      this.publishActivity()
      this.pendingStopFailed = undefined
      const finished = this.turns.open()
      if (!this.liveTurns.size) this.startedToolItems.clear()
      if (finished && this.turns.end(finished)) {
        const lastReply = this.turns.lastReply(finished)
        this.emit({
          type: 'turn-ended',
          turn: {
            ...finished,
            said: [...finished.said],
            ...(cutShort && { cutShort }),
            ...(turnError && { error: turnError })
          },
          ...(lastReply !== finished.reply && { lastReply })
        })
      } else if (cutShort === 'failed')
        this.emit({
          type: 'turn-ended',
          turn: {
            said: [],
            reply: '',
            at: Date.now(),
            cutShort: 'failed',
            ...(turnError && { error: turnError })
          }
        })
      // CODEX§17
      const theScreenStartsTheNextTurn = this.steersNotReadYet.size > 0
      if (cutShort === 'interrupted' && !theScreenStartsTheNextTurn)
        this.emit({ type: 'interrupted', threadId: this.threadId })
    } else if (method === 'thread/name/updated' && typeof p.threadName === 'string') {
      this.emit({ type: 'title', title: p.threadName })
    } else if (method === 'thread/tokenUsage/updated') {
      const u = record(p.tokenUsage),
        total = record(u.total),
        last = record(u.last)
      if (!isWireTokens(total)) return
      const ctx = isTokenCount(last.totalTokens) ? last.totalTokens : undefined
      const window = isTokenCount(u.modelContextWindow) ? u.modelContextWindow : undefined
      const tokens = tokenCountsOf(total)
      const pricing = this.model ? resolvePricing(this.model) : undefined
      const through = total.inputTokens + total.outputTokens
      if (pricing && through > this.pricedThrough && isWireTokens(last)) {
        this.pricedThrough = through
        this.longContextSurchargeUsd += longContextSurchargeUsd(pricing, tokenCountsOf(last))
      }
      this.emit({
        type: 'usage',
        usage: {
          ...tokens,
          ...(pricing
            ? { costUsd: costUsdOf(pricing, tokens) + this.longContextSurchargeUsd }
            : {}),
          ctxTokens: ctx,
          ...(window && ctx !== undefined ? { ctxPct: ctx / window } : {}),
          model: this.model
        }
      })
    } else if (method === 'error' && p.willRetry !== true) {
      // CODEX§39
      const message = String(record(p.error).message ?? 'Codex reported an error.')
      this.lastTurnError = turnErrorLine(message)
      this.emit({
        type: 'turn-failed',
        message
      })
    }
  }

  private anAskIsOver(): void {
    if (!this.asks.all().length) {
      this.waitingForInput = false
      this.mainTurn = this.liveTurns.size ? 'working' : 'ended'
    }
    this.publishActivity()
  }

  private asksOnScreen(): AskOfThread[] {
    return this.asks.all().map(({ id, threadId, params, method, named }) => ({
      threadId,
      ask: named ?? storedAskOf(this.idOutside(id), params, method)
    }))
  }

  private rootOf(threadId: string): string | undefined {
    return this.roots.has(threadId) ? threadId : this.childRoots.get(threadId)
  }

  // CODEX§45
  private noteABusyModel(
    method: string | undefined,
    p: Record<string, unknown>,
    item: Record<string, unknown>
  ): void {
    if (!method) return
    if (method === 'error' && p.willRetry === true) {
      if (this.waitsOnABusyModel || !saysTheModelIsAtCapacity(record(p.error))) return
      this.waitsOnABusyModel = true
      const turnId = typeof p.turnId === 'string' ? p.turnId : undefined
      const tell = turnId === undefined || this.toldBusyInTurn !== turnId
      this.toldBusyInTurn = turnId
      return this.emit({ type: 'model-busy', busy: true, tell })
    }
    if (turnMovedOn(method, item)) this.endABusyModelWait()
  }

  private endABusyModelWait(): void {
    if (!this.waitsOnABusyModel) return
    this.waitsOnABusyModel = false
    this.emit({ type: 'model-busy', busy: false, tell: false })
  }

  // CODEX§16
  private async tellTheTurnThatEndedUnwatched(threadId: string): Promise<void> {
    const left = this.leftRunning
    const told = this.endedUnseen.get(threadId)
    this.endedUnseen.delete(threadId)
    const turnId = left?.turns.of(threadId) ?? told
    if (!left || !turnId) return
    const startedBeforeTheRead = this.turnsStarted
    const turns = await left.readTurns(threadId).catch(() => undefined)
    if (!Array.isArray(turns) || threadId !== this.threadId) return
    const found = turns.map(record).find((t) => t.id === turnId)
    if (found?.status === 'inProgress') return
    left.turns.forget(threadId, turnId)
    if (!found || !RAN_TO_ITS_END.includes(String(found.status))) return
    if (this.turnsStarted !== startedBeforeTheRead || this.publishedTurn !== 'ended') return
    const log = codexTurns([found])
    const turn =
      log.last(1)[0] ?? (found.status === 'failed' ? failedWithNoWords(found) : undefined)
    if (!turn) return
    const lastReply = log.lastReply(turn)
    if (turnId !== told) {
      this.emit({ type: 'prompt' })
      this.emit(
        turn.cutShort === 'failed' ? { type: 'stop', failed: turn.error ?? '' } : { type: 'stop' }
      )
    }
    this.emit({
      type: 'turn-ended',
      turn: { ...turn, said: [...turn.said] },
      ...(lastReply !== turn.reply && { lastReply })
    })
  }

  // CODEX§12
  private seedFilesFromHistory(thread: Record<string, unknown>): void {
    for (const turn of Array.isArray(thread.turns) ? thread.turns.map(record) : []) {
      for (const item of Array.isArray(turn.items) ? turn.items.map(record) : []) {
        this.noteFiles(item, false)
      }
    }
    this.publishFiles()
  }

  // CODEX§12
  private noteFiles(item: Record<string, unknown>, live: boolean): boolean {
    if (item.status !== 'completed') return false
    let changed = false
    if (item.type === 'fileChange' && Array.isArray(item.changes)) {
      for (const change of item.changes.map(record)) {
        const kind = record(change.kind)
        const target = typeof kind.move_path === 'string' ? kind.move_path : change.path
        if (kind.type === 'delete' || typeof target !== 'string' || !path.isAbsolute(target))
          continue
        const { added, removed } = patchDelta(
          kind.type,
          typeof change.diff === 'string' ? change.diff : ''
        )
        noteWrite(this.touched, target, added, removed, Date.now(), !live)
        this.lastTouched = this.lastWritten = target
        changed = true
      }
      if (changed && live) this.liveWrites++
    } else if (item.type === 'commandExecution' && Array.isArray(item.commandActions)) {
      for (const action of item.commandActions.map(record)) {
        if (action.type !== 'read' || typeof action.path !== 'string') continue
        if (!path.isAbsolute(action.path)) continue
        noteRead(this.touched, action.path)
        this.lastTouched = action.path
        changed = true
      }
    }
    return changed
  }

  private publishFiles(): void {
    this.emit({
      type: 'files-changed',
      files: capTouched([...this.touched].map(([src, acc]) => touchedItem(src, acc))),
      lastTouched: this.lastTouched,
      lastWritten: this.lastWritten,
      liveWrites: this.liveWrites
    })
  }

  // CODEX§12
  private observeOpen(item: Record<string, unknown>): void {
    if (item.type !== 'commandExecution' || !OPEN_RAN.includes(String(item.status))) return
    if (!Array.isArray(item.commandActions)) return
    const targets = item.commandActions.flatMap((raw) => {
      const action = record(raw)
      const target =
        typeof action.command === 'string' ? openTarget(action.command, item.cwd) : null
      return target ? [target] : []
    })
    if (!targets.length || String(item.aggregatedOutput ?? '').includes(TAB_OPEN_SHIM_SENT)) return
    for (const target of targets) this.emit({ type: 'open', target })
  }

  private degraded(message: string): void {
    this.emit({ type: 'degraded', message })
  }

  // CODEX§39
  private status(raw: unknown): void {
    const s = record(raw),
      flags = Array.isArray(s.activeFlags) ? s.activeFlags : []
    this.waitingForInput = flags.includes('waitingOnUserInput')
    if (this.asks.all().some(isApproval) || flags.includes('waitingOnApproval'))
      this.mainTurn = 'approval'
    else if (this.asks.all().length || flags.includes('waitingOnUserInput')) this.mainTurn = 'input'
    else if (s.type === 'active') this.mainTurn = 'working'
    else if (s.type === 'idle' || s.type === 'notLoaded' || s.type === 'systemError')
      this.mainTurn = 'ended'
    this.publishActivity()
  }

  private markBackgroundCommands(owner: string): void {
    for (const activity of this.activities.values()) {
      if (activity.owner === owner && activity.kind === 'command') {
        activity.visible = true
        // CODEX§4
        activity.state = 'unknown'
      }
    }
  }

  private observeActivity(method: string | undefined, params: Record<string, unknown>): void {
    const owner = typeof params.threadId === 'string' ? params.threadId : undefined
    if (!owner) return
    if (method === 'thread/status/changed') {
      this.helpersRead?.statusToldSince.set(owner, params.status)
      if (record(params.status).type === 'active') {
        this.helpersRead?.completedSince.delete(owner)
        this.stoppedOnPurpose.delete(owner)
      }
    }
    if (method === 'turn/completed' && record(params.turn).status === 'completed')
      this.helpersRead?.completedSince.add(owner)
    const item = record(params.item)
    const root = this.rootOfItOrItsCommands(owner)
    if (!root) return
    // CODEX§4
    if (method === 'thread/closed') {
      this.followedForItsCommands.delete(owner)
      return this.commandsGone((command) => command.owner === owner)
    }
    let changed = false
    if (
      (method === 'item/started' || method === 'item/completed') &&
      item.type === 'collabAgentToolCall' &&
      item.senderThreadId === owner
    ) {
      const receivers = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : []
      for (const id of receivers) {
        if (typeof id !== 'string' || id === root) continue
        const spawned = item.tool === 'spawnAgent'
        if ((spawned || item.tool === 'resumeAgent') && item.status === 'completed')
          this.childRoots.set(id, root)
        if (this.childRoots.get(id) !== root) continue
        const status = record(record(item.agentsStates)[id]).status
        const key = `agent:${id}`
        // CODEX§4
        const closed = item.tool === 'closeAgent' && item.status === 'completed'
        if (closed || status === 'shutdown' || status === 'notFound') {
          this.activities.delete(key)
          if (closed)
            for (const activity of this.activities.values())
              if (activity.owner === id) this.activities.delete(activity.id)
          this.helperOver(id, root)
        } else {
          const isInATurn = this.childTurns.has(id)
          const works =
            status === 'running' ||
            (status === 'pendingInit' && (spawned || isInATurn)) ||
            (item.tool === 'sendInput' && isInATurn)
          const state = works
            ? 'working'
            : ['pendingInit', 'completed', 'interrupted', 'errored'].includes(String(status))
              ? 'waiting'
              : 'unknown'
          if (state === 'waiting') this.childTurnOver(id)
          const saysNoEnd = status === undefined || status === 'pendingInit'
          const finished = saysNoEnd ? this.activities.get(key)?.finished : status === 'completed'
          this.activities.set(key, {
            id: key,
            kind: 'agent',
            label: this.activities.get(key)?.label ?? childAgentLabel(id),
            state,
            finished: !works && finished,
            owner: id,
            root,
            visible: true
          })
        }
        changed = true
      }
    } else if (
      (method === 'item/started' || method === 'item/completed') &&
      item.type === 'subAgentActivity' &&
      typeof item.agentThreadId === 'string' &&
      item.agentThreadId !== root
    ) {
      // CODEX§4
      const id = item.agentThreadId
      const key = `agent:${id}`
      if (item.kind === 'started') {
        this.childRoots.set(id, root)
        this.activities.set(key, {
          id: key,
          kind: 'agent',
          label: childAgentLabel(id, item.agentPath),
          state: 'working',
          owner: id,
          root,
          visible: true
        })
        changed = true
      } else if (item.kind === 'completed' || item.kind === 'interrupted') {
        if (item.kind === 'interrupted') this.stoppedOnPurpose.add(id)
        this.childTurnOver(id)
        this.unseen.helperOver(root, id)
        const child = this.activities.get(key)
        if (child) Object.assign(child, { state: 'waiting', visible: false })
        changed = child !== undefined
      }
    } else if (
      (method === 'item/started' || method === 'item/completed') &&
      item.type === 'commandExecution' &&
      typeof item.id === 'string'
    ) {
      const key = `command:${owner}:${item.id}`
      if (
        method === 'item/completed' &&
        ['completed', 'failed', 'declined'].includes(String(item.status))
      ) {
        changed = this.activities.delete(key)
      } else if (item.status === 'inProgress') {
        const previous = this.activities.get(key)
        const visible = previous?.visible ?? (owner === this.threadId && !this.liveTurns.size)
        this.activities.set(key, {
          id: key,
          kind: 'command',
          label:
            typeof item.command === 'string' ? item.command.slice(0, 160) : 'Background command',
          state: visible ? 'unknown' : 'working',
          owner,
          root,
          visible,
          processId: typeof item.processId === 'string' ? item.processId : previous?.processId
        })
        changed = true
      }
    } else if (method === COMMAND_PRINTED) {
      // CODEX§4
      const id = `command:${owner}:${String(params.itemId)}`
      const now = Date.now()
      if (!this.printMayBeNoted(id, now)) return
      for (const noted of this.printNoted.keys())
        if (!this.activities.has(noted)) this.printNoted.delete(noted)
      this.printNoted.set(id, now)
      this.emit({ type: 'background-printed', ids: [id] })
      return
    } else if (this.childRoots.get(owner) === root) {
      const child = this.activities.get(`agent:${owner}`)
      if (method === 'thread/status/changed') {
        const { type } = record(params.status)
        const itsTurnTellsHowItEnded = this.childTurns.get(owner) !== undefined
        if (type === 'idle' && itsTurnTellsHowItEnded) return
        const works = type === 'active'
        if (works) this.childTurns.set(owner, this.childTurns.get(owner))
        else this.childTurnOver(owner)
        if (child) {
          child.state = helperStateOf(params.status)
          child.visible ||= works
          if (type === 'active' || type === 'systemError') child.finished = false
        }
        changed = true
      } else if (method === 'turn/started') {
        const turn = record(params.turn)
        if (typeof turn.id === 'string') this.childTurns.set(owner, turn.id)
        if (child) Object.assign(child, { state: 'working', finished: false })
        changed = true
      } else if (method === 'turn/completed') {
        const turn = record(params.turn)
        const itsTurn = this.childTurns.get(owner)
        if (typeof turn.id !== 'string' || (itsTurn !== undefined && itsTurn !== turn.id)) return
        this.childTurnOver(owner)
        if (child) Object.assign(child, { state: 'waiting', finished: turn.status === 'completed' })
        changed = true
      }
    }
    if (changed) this.publishActivity()
  }

  private childTurnOver(owner: string): void {
    this.childTurns.delete(owner)
    this.markBackgroundCommands(owner)
  }

  private helperOver(threadId: string, root: string): void {
    this.childRoots.delete(threadId)
    this.childTurns.delete(threadId)
    this.unseen.helperOver(root, threadId)
  }

  private publishActivity(): void {
    const items = [...this.activities.values()]
      .filter((item) => item.visible && (item.root === this.threadId || item.kind === 'command'))
      .map(({ id, kind, label, state, finished, processId, root }) => ({
        id,
        kind,
        label,
        state,
        ...(processId && { stoppable: true }),
        ...(root !== this.threadId && { ofALeftConversation: true }),
        ...(kind === 'agent' && state === 'waiting' && { letsTheSessionSleep: true }),
        ...(finished && { finished })
      }))
    this.emit({ type: 'background-changed', items })
    this.letGoOfThreadsWhoseCommandsEnded()
    const turn: Turn = this.asks.all().some(isApproval)
      ? 'approval'
      : this.asks.all().length || this.waitingForInput
        ? 'input'
        : this.mainTurn === 'approval'
          ? 'approval'
          : this.liveTurns.size
            ? 'working'
            : this.mainTurn
    if (turn === this.publishedTurn) return
    this.publishedTurn = turn
    this.emit(
      turn === 'ended' && this.pendingStopFailed !== undefined
        ? { type: 'stop', failed: this.pendingStopFailed }
        : TURN_EVENT[turn]
    )
  }
}
