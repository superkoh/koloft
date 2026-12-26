import fs from 'fs'
import path from 'path'
import { isDeepStrictEqual } from 'util'
import type { AskPayload, SessionEvent } from '@shared/sessionEvent'
import type { ToolCall } from '@core/moment'
import type { ModeClass } from '@core/agent/sessionBackends'
import { keysFor, typedPieces } from '@core/typeKeys'
import { CLEAR_TO_LINE_START } from '@shared/lineEditKeys'
import { str } from '@core/whatItDid'
import { sleep } from '@core/sleep'
import { record } from '@core/unknownValue'
import {
  A_TAKEN_ANSWER_SHOWS_WITHIN_MS,
  ESC,
  labelsOf,
  linesPerQuestion,
  picksFor,
  refusesTheQuestions,
  takenAfterTheNoKey,
  YES,
  type AgentAsks,
  type AnswerOutcome,
  type AskEvents,
  type AskReadings,
  type AskServices,
  type AskWhat,
  type PendingAsk,
  type Question
} from '@core/agent/ask'
import { toolFilePath, withoutMcpServer, WRITE_TOOLS } from './claudeTouchedFiles'
import {
  watchAndSweepJsonDrops,
  writeWholeBeforeVisible,
  type DropHandlerFor
} from '../../../main/jsonDrops'
import { pidAlive } from '../../../main/leftovers'
import { DraftsAside, type DraftsAsideDeps } from './draftsAside'

// CC§14
export function questionsOf(p: AskPayload): Question[] {
  const raw = p.tool_input?.questions
  if (!Array.isArray(raw)) return []
  return raw.flatMap((q): Question[] => {
    const r = q as { question?: unknown; options?: unknown; multiSelect?: unknown }
    if (typeof r.question !== 'string') return []
    return [
      {
        question: r.question,
        options: labelsOf(r.options),
        takesOwnWords: true,
        picksSeveral: r.multiSelect === true
      }
    ]
  })
}

function planOf(p: AskPayload): string | undefined {
  const plan = p.tool_input?.plan
  return typeof plan === 'string' ? plan : undefined
}

const CLAUDE_READ_TOOLS: ReadonlySet<string> = new Set(['Read', 'Grep', 'Glob'])

export function whatOf(p: AskPayload): AskWhat {
  if (p.tool_name === 'AskUserQuestion') return { kind: 'questions', questions: questionsOf(p) }
  const plan = planOf(p)
  if (plan !== undefined) return { kind: 'plan', plan }
  const command = str(p.tool_input?.command)
  const approval = { kind: 'approval' } as const
  if (command) return { ...approval, command }
  const file = toolFilePath(p.tool_input)
  const tool = p.tool_name ?? ''
  const input = JSON.stringify(p.tool_input ?? {})
  const read = CLAUDE_READ_TOOLS.has(tool)
  if (!file || (!read && !WRITE_TOOLS.has(tool))) {
    const name = tool || 'a tool'
    return { ...approval, tool: { name, nameWithoutItsServer: withoutMcpServer(name) }, input }
  }
  const saysMoreThanThePath = Object.keys(p.tool_input ?? {}).length > 1
  return {
    ...approval,
    file: { path: file, reads: read },
    ...(saysMoreThanThePath && { input })
  }
}

// CC§14
export function isAskedCall(p: AskPayload, call: ToolCall): boolean {
  const asked = p.tool_input ?? {}
  return (
    p.tool_name === call.name &&
    Object.entries(call.input).every(([k, v]) => isDeepStrictEqual(asked[k], v))
  )
}

function answerOf(q: Question, line: string): string {
  const picks = picksFor(q, line)
  return picks ? picks.map((n) => q.options[n - 1]!.label).join(', ') : line
}

function decision(d: Record<string, unknown>): Record<string, unknown> {
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: d } }
}

type Refusal = Extract<AnswerOutcome, { refused: string }>

// CC§14
export function hookAnswer(
  p: AskPayload,
  reply: string
): { output: Record<string, unknown> } | Refusal {
  const text = reply.trim()
  const input = p.tool_input ?? {}
  const output = (d: Record<string, unknown>): { output: Record<string, unknown> } => ({
    output: decision(d)
  })
  if (p.tool_name === 'AskUserQuestion') {
    const qs = questionsOf(p)
    if (refusesTheQuestions(qs, text)) return output({ behavior: 'deny', message: text })
    const lines = linesPerQuestion(qs, text)
    if (!lines) return { refused: 'does-not-fit-the-questions', questions: qs }
    const answers = Object.fromEntries(qs.map((q, i) => [q.question, answerOf(q, lines[i]!)]))
    return output({ behavior: 'allow', updatedInput: { ...input, answers } })
  }
  if (YES.test(text)) return output({ behavior: 'allow', updatedInput: input })
  return output({ behavior: 'deny', message: text })
}

// CC§14
function endsWithASubmit(qs: Question[]): boolean {
  return qs.length !== 1 || qs[0]!.picksSeveral
}

// CC§14
const NEXT_QUESTION_AFTER_TICKS = '\t'
const SUBMIT_ON_THE_REVIEW_PAGE = '1'
const SUBMIT_A_LONE_MANY_PICK_QUESTION = '\r'
const SHIFT_TAB = 'Shift-Tab'
const PASSES_SO_A_STALLED_READ_CANNOT_SWALLOW_THE_WAY_BACK = 2

const presses = (key: string, n: number): string[] => keysFor(Array<string>(n).fill(key))

const rowsUnderTheOptions = (q: Question): number => (q.picksSeveral ? 3 : 2)

// CC§14
function takesSeveralPicks(p: AskPayload): boolean {
  return p.tool_name === 'AskUserQuestion' && questionsOf(p).some((q) => q.picksSeveral)
}

// CC§14
function backToTheFirstQuestion(qs: Question[]): string[] {
  const toTheBottomRow = Math.max(...qs.map((q) => q.options.length + rowsUnderTheOptions(q)))
  const ontoAnOptionOfEachKindOfQuestion = [...new Set(qs.map(rowsUnderTheOptions))]
  const pass = ontoAnOptionOfEachKindOfQuestion.flatMap((ups) => [
    ...presses('Down', toTheBottomRow),
    ...presses('Up', ups),
    ...presses(SHIFT_TAB, qs.length)
  ])
  return Array<string[]>(PASSES_SO_A_STALLED_READ_CANNOT_SWALLOW_THE_WAY_BACK).fill(pass).flat()
}

// CC§14
const A_LETTER_TYPED_ON_AN_OPTION_GOES_INTO_THE_OWN_WORDS_FIELD = 'x'

// CC§14
function emptyTheOwnWordsField(q: Question): string[] {
  return [
    ...presses('Down', q.options.length + rowsUnderTheOptions(q)),
    ...presses('Up', rowsUnderTheOptions(q) - 1),
    A_LETTER_TYPED_ON_AN_OPTION_GOES_INTO_THE_OWN_WORDS_FIELD,
    CLEAR_TO_LINE_START
  ]
}

// CC§14
function intoTheFieldOfAFreshQuestion(q: Question): string[] {
  return q.picksSeveral ? presses('Down', q.options.length) : [String(q.options.length + 1)]
}

// CC§14
function questionKeys(q: Question, line: string, emptyItFirst: boolean): string[] {
  const picks = picksFor(q, line)
  if (picks) {
    const ontoAnOption = emptyItFirst ? [...emptyTheOwnWordsField(q), ...presses('Up', 1)] : []
    const moveOn = q.picksSeveral ? [NEXT_QUESTION_AFTER_TICKS] : []
    return [...ontoAnOption, ...picks.map(String), ...moveOn]
  }
  const intoTheField = emptyItFirst ? emptyTheOwnWordsField(q) : intoTheFieldOfAFreshQuestion(q)
  const moveOn = q.picksSeveral ? [...presses('Up', 1), NEXT_QUESTION_AFTER_TICKS] : ['\r']
  return [...intoTheField, ...typedPieces(line), ...moveOn]
}

// CC§14
const MOST_ROWS_A_PLAN_DIALOG_DRAWS = 5

// CC§14
function emptyThePlanFeedbackRowFromAnyRow(): string[] {
  const nextRow = [...presses('Down', 1), CLEAR_TO_LINE_START]
  return [
    CLEAR_TO_LINE_START,
    ...Array<string[]>(MOST_ROWS_A_PLAN_DIALOG_DRAWS - 1)
      .fill(nextRow)
      .flat()
  ]
}

type KeysOrRefusal = { keys: string[] } | Refusal

// CC§14
export function claudeKeysFor(
  p: AskPayload,
  reply: string,
  keysPressedSinceAsked = true
): KeysOrRefusal {
  const text = reply.trim()
  if (p.tool_name === 'AskUserQuestion') {
    const qs = questionsOf(p)
    if (refusesTheQuestions(qs, text)) return { keys: [ESC] }
    const lines = linesPerQuestion(qs, text)
    if (!lines) return { refused: 'does-not-fit-the-questions', questions: qs }
    const answers = qs.flatMap((q, i) =>
      questionKeys(q, lines[i]!, keysPressedSinceAsked || i === 0)
    )
    if (!endsWithASubmit(qs)) return { keys: answers }
    const wayBack = keysPressedSinceAsked ? backToTheFirstQuestion(qs) : []
    const submit = qs.length === 1 ? SUBMIT_A_LONE_MANY_PICK_QUESTION : SUBMIT_ON_THE_REVIEW_PAGE
    return { keys: [...wayBack, ...answers, submit] }
  }
  if (p.tool_name === 'ExitPlanMode' && YES.test(text))
    return { keys: [...emptyThePlanFeedbackRowFromAnyRow(), ...keysFor([SHIFT_TAB])] }
  return { keys: [YES.test(text) ? '1' : ESC] }
}

// CC§8
function mcpSignInAskedOf(p: AskPayload): string | undefined {
  const isASignIn = record(p.tool_input?.metadata).source === 'mcp_step_up_reauth'
  return isASignIn && !p.agent_id ? questionsOf(p)[0]?.question : undefined
}

const ANSWERED_WITHOUT_RUNNING = new Set(['AskUserQuestion', 'ExitPlanMode'])

// CC§14
function claudeResultComesAtOnce(p: AskPayload, reply: string): boolean {
  return ANSWERED_WITHOUT_RUNNING.has(p.tool_name ?? '') || !YES.test(reply.trim())
}

// CC§14
const answerableMarker = (regDir: string, tabId: string): string =>
  path.join(regDir, `${tabId}.answerable`)

// CC§14
export function markAnswerable(regDir: string, tabId: string, on: boolean): void {
  const file = answerableMarker(regDir, tabId)
  if (on) fs.writeFileSync(file, '')
  else fs.rmSync(file, { force: true })
}

// CC§14
export const A_HOOK_COMES_AFTER_ITS_DIALOG_CLOSED_WITHIN_MS = 2_000
const ASK_SUFFIX = '.ask.json'
const ANSWER_SUFFIX = '.answer.json'

function askFileParts(name: string): { tab: string; hook: string } | undefined {
  if (!name.endsWith(ASK_SUFFIX)) return undefined
  const [tab, hook] = name.slice(0, -ASK_SUFFIX.length).split('.')
  return hook ? { tab: tab!, hook } : undefined
}

const AN_ASK_TRAILS_ITS_STATUS_POLLS = 8
const AN_ASK_POLL_MS = 250

interface OpenClaudeAsk {
  id: string
  payload: AskPayload
  hook?: string
  raw: string
  at: number
  typedAt?: number
  typing?: boolean
  keysSent?: boolean
}

export interface ClaudeAskDeps extends DraftsAsideDeps {
  regDir(): string
  permissionClass(tabId: string): ModeClass
  showsDialogsClosing(tabId: string): boolean
  onThisMac(tabId: string): boolean
  onScreenNoSoonerThan(tabId: string): number
  asksInTheBrowser(tabId: string, question: string): void
}

function readUnlessItsHookJustEnded(file: string): AskPayload | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as AskPayload
  } catch {
    return undefined
  }
}

export class ClaudeAsks implements AgentAsks {
  private asks = new Map<string, OpenClaudeAsk>()
  private askHooks = new Map<string, Set<string>>()
  private answerable = new Map<string, number>()
  private listeners: AskEvents[] = []
  private watcher: fs.FSWatcher | null = null
  private taken = 0
  private given = new Map<string, { payload: AskPayload; raw: string; id?: string }>()
  private askFilesRaised = new Map<string, string>()
  private drawnDialog = new Map<string, { hook?: string; answeredAt?: number }>()
  private unwatchedKeysSent = new Map<string, { at: number; id: string }>()

  private drafts: DraftsAside

  constructor(private d: ClaudeAskDeps) {
    this.drafts = new DraftsAside(d)
  }

  listenToAsks(events: AskEvents): () => void {
    this.listeners.push(events)
    this.watcher ??= this.watchAsks()
    return () => {
      this.listeners = this.listeners.filter((l) => l !== events)
      if (this.listeners.length) return
      this.watcher?.close()
      this.watcher = null
    }
  }

  private hookFile(tab: string, hook: string, suffix: string): string {
    return path.join(this.d.regDir(), `${tab}.${hook}${suffix}`)
  }

  waitsOnAnAnswerItsHookHolds(tab: string): boolean {
    const hooks = this.askHooks.get(tab)
    if (!hooks) return false
    for (const hook of hooks)
      if (!fs.existsSync(this.hookFile(tab, hook, ASK_SUFFIX))) hooks.delete(hook)
    return hooks.size > 0
  }

  private openAsk(tab: string): OpenClaudeAsk | undefined {
    const ask = this.asks.get(tab)
    if (!ask?.hook) return ask
    return fs.existsSync(this.hookFile(tab, ask.hook, ASK_SUFFIX)) ? ask : undefined
  }

  private pending(ask: OpenClaudeAsk): PendingAsk {
    return { id: ask.id, what: whatOf(ask.payload) }
  }

  askNow(tab: string): PendingAsk | undefined {
    const ask = this.openAsk(tab)
    return ask && this.pending(ask)
  }

  aSubagentAsks(tab: string): boolean {
    return !!this.openAsk(tab)?.payload.agent_id
  }

  askShown(tab: string): PendingAsk | undefined {
    const open = this.openAsk(tab)
    if (open?.hook) return this.pending(open)
    const given = this.given.get(tab)
    return given?.id === undefined ? undefined : { id: given.id, what: whatOf(given.payload) }
  }

  // CC§14
  async pendingAsk(tab: string, s: AskReadings): Promise<PendingAsk | undefined> {
    for (let polls = AN_ASK_TRAILS_ITS_STATUS_POLLS; ; polls--) {
      const open = this.openAsk(tab)
      const ask = open?.hook
        ? this.pending(open)
        : s.status() === 'approval'
          ? this.askShown(tab)
          : undefined
      if (ask) return ask
      if (!polls) return undefined
      if (s.status() !== 'approval' && !s.awaitsInput()) return undefined
      await sleep(AN_ASK_POLL_MS)
    }
  }

  // CC§14 PLATFORM§28
  private watchAsks(): fs.FSWatcher | null {
    const dir = this.d.regDir()
    const askFileWritten =
      (writtenNoSoonerThan: number): DropHandlerFor =>
      (name) => {
        const parts = askFileParts(name)
        if (!parts) return null
        const { tab, hook } = parts
        if (fs.existsSync(path.join(dir, name)))
          return (obj, full): void => {
            const st = fs.statSync(full, { throwIfNoEntry: false })
            if (!st || st.mtimeMs < writtenNoSoonerThan) return
            const written = `${st.ino}:${st.mtimeMs}`
            if (this.askFilesRaised.get(name) === written) return
            this.askFilesRaised.set(name, written)
            this.onAsk(tab, obj as AskPayload, hook)
          }
        this.askFilesRaised.delete(name)
        if (this.askHooks.get(tab)?.delete(hook)) for (const l of this.listeners) l.changed(tab)
        return null
      }
    const askOfALiveHookSinceItsTabWasMarked: DropHandlerFor = (name) => {
      const parts = askFileParts(name)
      const markedAt = parts && this.answerable.get(parts.tab)
      return markedAt !== undefined && pidAlive(Number(parts!.hook))
        ? askFileWritten(markedAt)(name)
        : null
    }
    return watchAndSweepJsonDrops(dir, askFileWritten(0), askOfALiveHookSinceItsTabWasMarked)
  }

  takeBack(tab: string): void {
    const dir = this.d.regDir()
    if (fs.existsSync(answerableMarker(dir, tab))) this.answerable.set(tab, Date.now())
    for (const name of fs.readdirSync(dir)) {
      const parts = askFileParts(name)
      if (parts?.tab !== tab || !pidAlive(Number(parts.hook))) continue
      const ask = readUnlessItsHookJustEnded(path.join(dir, name))
      if (!ask) continue
      this.asks.delete(tab)
      this.onAsk(tab, ask, parts.hook)
    }
  }

  asksChanged(tab: string): void {
    for (const l of this.listeners) l.changed(tab)
  }

  heard(tab: string, event: SessionEvent): void {
    if (event.type === 'asked')
      this.given.set(tab, { payload: event.ask, raw: JSON.stringify(event.ask) })
    else if (event.type === 'prompt' || event.type === 'bound') this.given.delete(tab)
  }

  onAsk(tab: string, payload: AskPayload, hook?: string): void {
    const drawn = this.drawnDialog.get(tab)
    if (hook && drawn && drawn.hook === undefined) drawn.hook = hook
    const answeredBeforeItsHook =
      drawn?.answeredAt !== undefined &&
      Date.now() - drawn.answeredAt < A_HOOK_COMES_AFTER_ITS_DIALOG_CLOSED_WITHIN_MS
    if (hook && drawn?.hook === hook && answeredBeforeItsHook) return this.release(tab, hook)
    const raw = JSON.stringify(payload)
    const before = this.asks.get(tab)
    const same = before && before.hook === hook && before.raw === raw
    const given = this.given.get(tab)
    if (same && (before.typedAt === undefined || before.typing)) {
      if (!hook && given?.raw === raw) given.id = before.id
      return
    }
    if (before?.hook && before.hook !== hook) this.release(tab, before.hook)
    const at = this.d.onScreenNoSoonerThan(tab)
    const ask: OpenClaudeAsk = { id: String(++this.taken), payload, hook, raw, at }
    if (!hook && given?.raw === raw) given.id = ask.id
    this.asks.set(tab, ask)
    this.unwatchedKeysSent.delete(tab)
    const signIn = mcpSignInAskedOf(payload)
    if (signIn) this.d.asksInTheBrowser(tab, signIn)
    if (hook) this.askHooks.set(tab, (this.askHooks.get(tab) ?? new Set()).add(hook))
    this.asksChanged(tab)
    const pending = this.pending(ask)
    for (const l of this.listeners) l.asked(tab, pending)
  }

  // CC§14
  takesAReplyNow(tab: string, s: AskServices): boolean {
    const ask = this.openAsk(tab)
    if (ask && (!!ask.hook || !(s.turnOver() && !s.awaitsInput()))) return true
    this.asks.delete(tab)
    return false
  }

  private release(tab: string, hook: string, output: unknown = {}): void {
    if (!fs.existsSync(this.hookFile(tab, hook, ASK_SUFFIX))) return
    try {
      writeWholeBeforeVisible(this.hookFile(tab, hook, ANSWER_SUFFIX), JSON.stringify(output))
    } catch {}
  }

  private answerHook(tab: string, output: unknown): void {
    const hook = this.asks.get(tab)?.hook
    this.asks.delete(tab)
    if (hook) this.release(tab, hook, output)
  }

  // CC§14
  toolRan(tab: string, call: ToolCall): boolean {
    const given = this.given.get(tab)
    const ask = this.asks.get(tab)
    if (ask && isAskedCall(ask.payload, call)) this.answerHook(tab, {})
    return !!given && isAskedCall(given.payload, call)
  }

  // CC§12 CC§14
  async answer(
    tab: string,
    askId: string | undefined,
    reply: string,
    s: AskServices
  ): Promise<AnswerOutcome> {
    const ask = this.openAsk(tab)
    if (!ask) {
      const waits = s.status() === 'approval' || s.awaitsInput()
      const sent = this.unwatchedKeysSent.get(tab)
      const sentToThisAsk = sent && (askId === undefined || askId === sent.id)
      if (waits && sentToThisAsk && Date.now() - sent.at < A_TAKEN_ANSWER_SHOWS_WITHIN_MS)
        return { refused: 'on-its-way' }
      return { refused: waits ? 'cannot-read-it' : 'no-ask' }
    }
    if (askId !== undefined && ask.id !== askId) return { refused: 'not-this-ask' }
    if (ask.hook) {
      const held = hookAnswer(ask.payload, reply)
      if ('refused' in held) return held
      this.answerHook(tab, held.output)
      s.answered(reply)
      return { taken: 'now' }
    }
    const watch = claudeResultComesAtOnce(ask.payload, reply) || this.d.showsDialogsClosing(tab)
    if (s.turnOver() && !s.awaitsInput()) return { refused: 'no-ask' }
    const onItsWay =
      ask.typedAt !== undefined && Date.now() - ask.typedAt < A_TAKEN_ANSWER_SHOWS_WITHIN_MS
    if (ask.typing || onItsWay) return { refused: 'on-its-way' }
    const ownerTouchedIt = s.ownerTouchedSince(ask.at)
    const keys = claudeKeysFor(ask.payload, reply, ownerTouchedIt || !!ask.keysSent)
    if ('refused' in keys) return keys
    if (takesSeveralPicks(ask.payload) && ownerTouchedIt)
      return { refused: 'started-in-the-terminal' }
    const inTheWay = await this.clearTheWay(tab, ask, keys.keys, s)
    if (inTheWay) return { refused: inTheWay }
    ask.keysSent = true
    const unwatched = watch ? undefined : { at: Infinity, id: ask.id }
    if (unwatched) {
      this.asks.delete(tab)
      this.unwatchedKeysSent.set(tab, unwatched)
    } else ask.typedAt = Date.now()
    const typingFailed = (): void => {
      ask.typedAt = undefined
      if (unwatched && this.unwatchedKeysSent.get(tab) === unwatched)
        this.unwatchedKeysSent.delete(tab)
    }
    s.answered(reply)
    const startedAt = Date.now()
    const stillWanted = watch
      ? (): boolean => this.asks.get(tab) === ask && !s.ownerTouchedSince(startedAt)
      : undefined
    ask.typing = true
    try {
      if (!(await s.type(keys.keys, stillWanted))) {
        const open = this.asks.get(tab) === ask
        typingFailed()
        s.answered('')
        return { refused: open ? 'started-in-the-terminal' : 'no-ask' }
      }
    } catch (error) {
      typingFailed()
      throw error
    } finally {
      ask.typing = false
    }
    if (unwatched) {
      unwatched.at = Date.now()
      return { taken: 'now' }
    }
    ask.typedAt = Date.now()
    return ask.payload.tool_name === 'AskUserQuestion'
      ? { taken: 'watch' }
      : takenAfterTheNoKey(reply)
  }

  private async clearTheWay(tab: string, ask: OpenClaudeAsk, keys: string[], s: AskServices) {
    const startedAt = Date.now()
    const isOpen = (): boolean => this.asks.get(tab) === ask
    const untouched = (): boolean => !s.ownerTouchedSince(startedAt)
    ask.typing = true
    ask.typedAt = startedAt
    try {
      const why = await this.drafts.whyTheDialogTakesNoKeys(tab, s, () => isOpen() && untouched())
      if (!isOpen()) return 'no-ask'
      if (!untouched()) return why === 'unsent-words-in-the-way' ? why : 'started-in-the-terminal'
      if (!why || isDeepStrictEqual(keys, [ESC])) return undefined
      void this.drafts.bringBack(tab)
      return why
    } finally {
      ask.typing = false
      ask.typedAt = undefined
    }
  }

  // CC§12 CC§14
  dialogDrawn(tab: string): void {
    this.drawnDialog.set(tab, {})
  }

  // CC§12 CC§14
  answeredOnScreen(tab: string): void {
    const drawn = this.drawnDialog.get(tab)
    if (!drawn) return
    drawn.answeredAt = Date.now()
    if (drawn.hook && this.asks.get(tab)?.hook === drawn.hook) this.answerHook(tab, {})
  }

  // CC§13 CC§14
  async closeItsQuestionsForAMessage(
    tab: string,
    s: AskServices,
    from: ModeClass
  ): Promise<boolean> {
    if (from !== this.d.permissionClass(tab)) return false
    const ask = this.openAsk(tab)
    const untouched =
      ask?.payload.tool_name === 'AskUserQuestion' &&
      !ask.typing &&
      ask.typedAt === undefined &&
      !s.ownerTouchedSince(ask.at)
    if (!ask || !untouched) return false
    if (ask.hook) {
      this.answerHook(tab, decision({ behavior: 'deny', interrupt: true }))
      return true
    }
    if (s.turnOver() && !s.awaitsInput()) return false
    const startedAt = Date.now()
    ask.typedAt = startedAt
    ask.typing = true
    try {
      const pressed = await s.type(
        [ESC],
        () => this.asks.get(tab) === ask && !s.ownerTouchedSince(startedAt)
      )
      if (pressed) ask.keysSent = true
      else ask.typedAt = undefined
      return pressed
    } catch {
      ask.typedAt = undefined
      return false
    } finally {
      ask.typing = false
    }
  }

  askGone(tab: string, closed: boolean): void {
    this.given.delete(tab)
    this.unwatchedKeysSent.delete(tab)
    const ask = this.asks.get(tab)
    if (ask && !ask.hook && (closed || ask.typedAt !== undefined)) this.asks.delete(tab)
    void this.drafts.bringBack(tab)
  }

  forgetAsks(tab: string): void {
    this.given.delete(tab)
    this.answerHook(tab, {})
    this.askHooks.delete(tab)
    this.drawnDialog.delete(tab)
    this.unwatchedKeysSent.delete(tab)
    this.drafts.forget(tab)
    if (this.answerable.delete(tab) && this.d.regDir()) markAnswerable(this.d.regDir(), tab, false)
  }

  // CC§11 CC§14
  answersMayComeFromElsewhere(tab: string, on: boolean): void {
    if (!this.d.regDir() || (on && !this.d.onThisMac(tab)) || on === this.answerable.has(tab))
      return
    if (on) this.answerable.set(tab, Date.now())
    else this.answerable.delete(tab)
    markAnswerable(this.d.regDir(), tab, on)
  }

  askWentUnanswered(): boolean {
    return false
  }
}
