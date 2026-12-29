import fs from 'fs'
import path from 'path'
import { isDeepStrictEqual } from 'util'
import type { AskPayload, ReportedTask, SessionEvent } from '@shared/sessionEvent'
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
  NO,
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
import {
  A_BOX_THAT_SHOWS_NO_ASK,
  fits,
  looksLike,
  NO_BOX,
  showsABox,
  theOneInTheBox,
  type BoxWords,
  type Look
} from './askBox'
import { A_HOOK_LINE_FIRED_BEFORE_THE_ANSWER_LANDS_WITHIN_MS } from './claudeDialogWatch'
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

const namesTheSameFile = (folder = '', written: unknown, whole: unknown): boolean =>
  typeof written === 'string' &&
  typeof whole === 'string' &&
  (written.startsWith('~/')
    ? whole.endsWith(written.slice(1))
    : path.resolve(folder, written) === whole)

// CC§14
export function isAskedCall(p: AskPayload, call: ToolCall): boolean {
  const asked = p.tool_input ?? {}
  return (
    p.tool_name === call.name &&
    Object.entries(call.input).every(
      ([k, v]) => isDeepStrictEqual(asked[k], v) || namesTheSameFile(p.cwd, v, asked[k])
    )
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
  return output({ behavior: 'deny', message: NO.test(text) ? 'no' : text })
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
const isAQuestionOrPlan = (p: AskPayload): boolean =>
  ANSWERED_WITHOUT_RUNNING.has(p.tool_name ?? '')

// CC§14
function claudeResultComesAtOnce(p: AskPayload, reply: string): boolean {
  return isAQuestionOrPlan(p) || !YES.test(reply.trim())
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
// CC§14
const A_BOX_COMES_WITH_ITS_ASK_WITHIN_MS = 5_000
const THE_ASK_IN_THE_BOX_IS_HEARD_WITHIN_MS = 3_000
const A_NEW_BOX_TAKES_KEYS_WITHIN_MS = 250
const A_MACHINE_LOGS_AN_ASK_AFTER_ITS_BOX_WITHIN_MS = 250
const A_HOOK_ENDS_AFTER_ITS_ANSWER_WITHIN_MS = 2_000
const A_TAKEN_KEY_CHANGES_THE_SCREEN_WITHIN_MS = 2_000
const THE_SCREEN_IS_FOLLOWED_EVERY_MS = 500
const A_KEY_OF_THE_OWNER_CHANGES_THE_BOX_WITHIN_MS = 1_500

interface OpenClaudeAsk {
  id: string
  payload: AskPayload
  hook?: string
  raw: string
  at: number
  leftToTheTerminalAt: number
  typedAt?: number
  typing?: boolean
  keysSent?: boolean
  unwatched?: boolean
}

interface Box {
  words: BoxWords
  drawnAt: number
  itsAskWasHeard: boolean
  itsAskIsOver?: boolean
  aHookAnsweredAt?: number
}

const onItsWay = (ask: OpenClaudeAsk): boolean =>
  !!ask.typing ||
  (ask.typedAt !== undefined && Date.now() - ask.typedAt < A_TAKEN_ANSWER_SHOWS_WITHIN_MS)

const theTurnIsOver = (s: AskServices): boolean => s.turnOver() && !s.awaitsInput()

const ofAHelper = (ask: OpenClaudeAsk): boolean => !!ask.payload.agent_id
// CC§8
const TASKS_WHOSE_ID_IS_NOT_THEIR_HELPERS = new Set(['workflow', 'teammate'])

// CC§14
const mayBeDrawn = (ask: OpenClaudeAsk): boolean => !ask.hook || !ofAHelper(ask)

// CC§14
const itsBoxMayStillCome = (ask: OpenClaudeAsk): boolean =>
  Date.now() - ask.leftToTheTerminalAt < A_BOX_COMES_WITH_ITS_ASK_WITHIN_MS

export interface ClaudeAskDeps extends DraftsAsideDeps {
  regDir(): string
  permissionClass(tabId: string): ModeClass
  showsDialogsClosing(tabId: string): boolean
  onThisMac(tabId: string): boolean
  onScreenNoSoonerThan(tabId: string): number
  asksInTheBrowser(tabId: string, question: string): void
  waitsForApproval(tabId: string): void
  hearsAllAskedSoFar(tabId: string): Promise<boolean>
}

function readUnlessItsHookJustEnded(file: string): AskPayload | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as AskPayload
  } catch {
    return undefined
  }
}

export class ClaudeAsks implements AgentAsks {
  private open = new Map<string, OpenClaudeAsk[]>()
  private boxes = new Map<string, Box>()
  private boxesAnsweredUnheard = new Map<string, { words: string; at: number }[]>()
  private told = new Map<string, string>()
  private seenOnScreen = new Map<string, OpenClaudeAsk>()
  private followed = new Set<string>()
  private askHooks = new Map<string, Set<string>>()
  private answerable = new Map<string, number>()
  private listeners: AskEvents[] = []
  private watcher: fs.FSWatcher | null = null
  private taken = 0
  private askFilesRaised = new Map<string, string>()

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

  private asks(tab: string): OpenClaudeAsk[] {
    const all = this.open.get(tab)
    if (!all) return []
    const noBox = this.boxes.get(tab)?.words === NO_BOX
    const asks = all.filter((a) =>
      a.hook
        ? fs.existsSync(this.hookFile(tab, a.hook, ASK_SUFFIX))
        : !noBox || itsBoxMayStillCome(a)
    )
    this.open.set(tab, asks)
    return asks
  }

  private waiting(tab: string): OpenClaudeAsk[] {
    return this.asks(tab).filter((a) => !a.unwatched)
  }

  private inTheBox(tab: string, waiting = this.waiting(tab)): OpenClaudeAsk | undefined {
    const box = this.boxes.get(tab)
    return typeof box?.words === 'string' && !box.itsAskIsOver
      ? theOneInTheBox(box.words, waiting.filter(mayBeDrawn))
      : undefined
  }

  private named(tab: string): OpenClaudeAsk | undefined {
    const waiting = this.waiting(tab)
    const before = waiting.find((a) => a.id === this.told.get(tab))
    if (before?.hook) return before
    const inTheBox = this.inTheBox(tab, waiting)
    if (inTheBox) return inTheBox
    const seen = this.seenOnScreen.get(tab)
    if (seen && waiting.includes(seen)) return seen
    const held = waiting.find((a) => a.hook)
    const box = this.boxes.get(tab)
    if (!box) return held ? (before ?? held) : waiting.at(-1)
    const theBoxShowsOneNotHeardYet = typeof box.words === 'string' && !box.itsAskWasHeard
    return (
      before ??
      held ??
      waiting.find(
        (a) =>
          !theBoxShowsOneNotHeardYet ||
          Date.now() - a.leftToTheTerminalAt >= THE_ASK_IN_THE_BOX_IS_HEARD_WITHIN_MS
      )
    )
  }

  private tellWhatWaitsNow(tab: string): void {
    void this.followTheScreen(tab)
    const ask = this.named(tab)
    if (ask && ask.id === this.told.get(tab)) return
    if (!ask) {
      this.told.delete(tab)
      if (this.waiting(tab).length)
        setTimeout(() => this.tellWhatWaitsNow(tab), THE_ASK_IN_THE_BOX_IS_HEARD_WITHIN_MS).unref()
      return
    }
    this.told.set(tab, ask.id)
    this.asksChanged(tab)
    const pending = this.pending(ask)
    for (const l of this.listeners) l.asked(tab, pending)
  }

  private over(tab: string, ask: OpenClaudeAsk, output: unknown = {}): void {
    const box = this.boxes.get(tab)
    if (box && this.inTheBox(tab) === ask) box.itsAskIsOver = true
    if (box && ask.hook) box.aHookAnsweredAt = Date.now()
    this.open.set(
      tab,
      (this.open.get(tab) ?? []).filter((a) => a !== ask)
    )
    if (ask.hook) this.release(tab, ask.hook, output)
  }

  private overWhere(tab: string, ends: (ask: OpenClaudeAsk) => boolean): void {
    for (const ask of this.asks(tab).filter(ends)) this.over(tab, ask)
  }

  private pending(ask: OpenClaudeAsk): PendingAsk {
    return { id: ask.id, what: whatOf(ask.payload) }
  }

  aHelperAsks(tab: string): boolean {
    return this.waiting(tab).some(ofAHelper)
  }

  askNow(tab: string): PendingAsk | undefined {
    const ask = this.named(tab)
    return ask && this.pending(ask)
  }

  askShown(tab: string): PendingAsk | undefined {
    const ask = this.named(tab) ?? this.answeredUnwatched(tab)
    return ask && this.pending(ask)
  }

  private answeredUnwatched(tab: string): OpenClaudeAsk | undefined {
    return this.asks(tab).find((a) => a.unwatched)
  }

  // CC§14
  async pendingAsk(tab: string, s: AskReadings): Promise<PendingAsk | undefined> {
    for (let polls = AN_ASK_TRAILS_ITS_STATUS_POLLS; ; polls--) {
      const open = this.named(tab)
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
      this.onAsk(tab, ask, parts.hook)
    }
  }

  asksChanged(tab: string): void {
    for (const l of this.listeners) l.changed(tab)
  }

  // CC§8 CC§14
  heard(tab: string, event: SessionEvent): void {
    if (this.boxes.has(tab) || (event.type !== 'prompt' && event.type !== 'stop')) return
    const mayStillRun = (helper: string): boolean =>
      event.type === 'prompt' ||
      !event.reported ||
      event.reported.some((t) => t.id === helper || TASKS_WHOSE_ID_IS_NOT_THEIR_HELPERS.has(t.type))
    const answered = this.waiting(tab).filter((a) => a.typedAt !== undefined)
    this.overWhere(tab, (a) => !a.hook && !(a.payload.agent_id && mayStillRun(a.payload.agent_id)))
    this.tellWhatWaitsNow(tab)
    if (answered.some((a) => !this.waiting(tab).includes(a)))
      for (const l of this.listeners) l.gone(tab)
    void this.nameTheOneOnScreen(tab)
    if (event.type === 'stop') void this.endWhatNoListedIdKeeps(tab, event.reported)
  }

  // CC§8
  private async endWhatNoListedIdKeeps(tab: string, listed?: ReportedTask[]): Promise<void> {
    const unsure = this.waiting(tab).filter(
      (a) => !a.hook && listed && !listed.some((t) => t.id === a.payload.agent_id)
    )
    if (!unsure.length) return
    await sleep(A_TAKEN_KEY_CHANGES_THE_SCREEN_WITHIN_MS)
    const screen = await this.d.screen(tab)
    if (!screen || showsABox(screen) || this.boxes.has(tab)) return
    this.overWhere(tab, (a) => unsure.includes(a))
    this.asksChanged(tab)
    this.tellWhatWaitsNow(tab)
  }

  tabWaitsNoMore(tab: string): void {
    void this.nameTheOneOnScreen(tab)
  }

  // CC§12 CC§14
  private wasAnsweredBeforeItWasHeard(tab: string, ask: AskPayload, hook?: string): boolean {
    const words = this.boxes.get(tab)?.words
    if (typeof words === 'string' && fits(words, ask) !== 'no') return false
    const boxes = this.boxesAnsweredUnheard.get(tab) ?? []
    const within = hook
      ? A_HOOK_COMES_AFTER_ITS_DIALOG_CLOSED_WITHIN_MS
      : A_HOOK_LINE_FIRED_BEFORE_THE_ANSWER_LANDS_WITHIN_MS
    const its = boxes.find((b) => Date.now() - b.at < within && fits(b.words, ask) !== 'no')
    if (its) boxes.splice(boxes.indexOf(its), 1)
    return !!its
  }

  // CC§14
  private leaveHeldAsksToTheTerminal(tab: string): void {
    const helpersOnly = this.boxes.has(tab)
    for (const ask of this.asks(tab)) {
      if (!ask.hook || (helpersOnly && !ofAHelper(ask))) continue
      this.release(tab, ask.hook)
      ask.hook = undefined
      ask.leftToTheTerminalAt = Date.now()
    }
  }

  // CC§14
  private endWhatNeverWaitsBeside(tab: string, next: AskPayload): void {
    if (next.agent_id) return
    this.overWhere(
      tab,
      (a) => !ofAHelper(a) && (isAQuestionOrPlan(a.payload) || isAQuestionOrPlan(next))
    )
  }

  onAsk(tab: string, payload: AskPayload, hook?: string): void {
    if (this.wasAnsweredBeforeItWasHeard(tab, payload, hook)) {
      if (hook) this.release(tab, hook)
      return
    }
    const raw = JSON.stringify(payload)
    const same = this.waiting(tab).find((a) => a.hook === hook && a.raw === raw)
    if (same && (same.typedAt === undefined || same.typing)) return
    this.leaveHeldAsksToTheTerminal(tab)
    if (!this.boxes.has(tab)) this.endWhatNeverWaitsBeside(tab, payload)
    const ask: OpenClaudeAsk = {
      id: String(++this.taken),
      payload,
      hook,
      raw,
      at: this.d.onScreenNoSoonerThan(tab),
      leftToTheTerminalAt: Date.now()
    }
    this.open.set(tab, [...this.waiting(tab).filter((a) => a !== same), ask])
    this.seenOnScreen.delete(tab)
    const box = this.boxes.get(tab)
    if (typeof box?.words === 'string' && fits(box.words, payload) !== 'no')
      box.itsAskWasHeard = true
    const signIn = mcpSignInAskedOf(payload)
    if (signIn) this.d.asksInTheBrowser(tab, signIn)
    if (hook) this.askHooks.set(tab, (this.askHooks.get(tab) ?? new Set()).add(hook))
    this.tellWhatWaitsNow(tab)
    void this.nameTheOneOnScreen(tab, true)
  }

  // CC§14
  takesAReplyNow(tab: string, s: AskServices): boolean {
    const ask = this.named(tab)
    if (!ask) return false
    if (ask.hook || !this.noBoxCanBeUp(tab, ask, s)) return true
    this.overWhere(tab, (a) => !a.hook && !ofAHelper(a))
    this.tellWhatWaitsNow(tab)
    return false
  }

  private release(tab: string, hook: string, output: unknown = {}): void {
    if (!fs.existsSync(this.hookFile(tab, hook, ASK_SUFFIX))) return
    try {
      writeWholeBeforeVisible(this.hookFile(tab, hook, ANSWER_SUFFIX), JSON.stringify(output))
    } catch {}
  }

  // CC§14
  toolRan(tab: string, call: ToolCall): boolean {
    const ask = this.asks(tab).find(
      (a) => !ofAHelper(a) && isAskedCall(a.payload, call) && this.inTheBox(tab) !== a
    )
    if (!ask) return false
    this.over(tab, ask)
    this.tellWhatWaitsNow(tab)
    return !ask.hook
  }

  // CC§14
  private async untilItsBoxMayBeUp(tab: string, ask: OpenClaudeAsk): Promise<void> {
    const boxOfAnother = (): boolean => {
      const box = this.boxes.get(tab)
      if (!box) return false
      const aHookMayStillEnd =
        Date.now() - (box.aHookAnsweredAt ?? 0) < A_HOOK_ENDS_AFTER_ITS_ANSWER_WITHIN_MS
      return box.words === NO_BOX || !!box.itsAskIsOver || aHookMayStillEnd
    }
    const until = Date.now() + A_HOOK_ENDS_AFTER_ITS_ANSWER_WITHIN_MS
    while (Date.now() < until && boxOfAnother() && this.waiting(tab).includes(ask))
      await sleep(AN_ASK_POLL_MS)
  }

  // CC§14
  private async whyItIsNotSurelyInTheBox(tab: string, ask: OpenClaudeAsk, s: AskServices) {
    let heardAll = this.d.onThisMac(tab)
    for (;;) {
      const named = this.waiting(tab).filter((a) => this.isNamedByTheBox(tab, a))
      const screen =
        named.length === 1 && named[0] === ask ? undefined : ((await this.d.screen(tab)) ?? [])
      const unreachable = this.whyNoKeyReachesIt(tab, ask, s)
      if (unreachable) return unreachable
      const box = this.boxes.get(tab)
      const may = this.waiting(tab).filter(mayBeDrawn)
      const like = (look: Look): OpenClaudeAsk[] =>
        may.filter((a) => looksLike(screen ?? [], a.payload) === look)
      const [seen, another] = like('this')
      const sure = !screen || (seen === ask && !another)
      if (!sure && seen && !another) {
        this.seenOnScreen.set(tab, seen)
        this.tellWhatWaitsNow(tab)
        return 'behind-another-ask'
      }
      const onlyThisMayBe = may.length === 1 && !box?.itsAskIsOver && !like('another').length
      if (!sure && !onlyThisMayBe) return 'only-in-the-terminal'
      const settlesAt =
        (box?.drawnAt ?? 0) +
        (sure ? A_NEW_BOX_TAKES_KEYS_WITHIN_MS : THE_ASK_IN_THE_BOX_IS_HEARD_WITHIN_MS)
      if (Date.now() < settlesAt) await sleep(settlesAt - Date.now())
      else if (!heardAll) {
        await sleep(A_MACHINE_LOGS_AN_ASK_AFTER_ITS_BOX_WITHIN_MS)
        heardAll = await this.d.hearsAllAskedSoFar(tab)
        if (!heardAll) return 'only-in-the-terminal'
      } else return undefined
    }
  }

  private async theOneOnScreen(tab: string): Promise<OpenClaudeAsk | undefined> {
    const screen = (await this.d.screen(tab)) ?? []
    const [seen, another] = this.waiting(tab).filter((a) => looksLike(screen, a.payload) === 'this')
    return another ? undefined : seen
  }

  // CC§14
  private async nameTheOneOnScreen(tab: string, claudeSaysItItself = false): Promise<void> {
    const until = Date.now() + A_TAKEN_KEY_CHANGES_THE_SCREEN_WITHIN_MS
    while (Date.now() < until && !this.boxes.has(tab) && this.waiting(tab).length) {
      await sleep(AN_ASK_POLL_MS)
      const seen = await this.theOneOnScreen(tab)
      if (!seen || seen.typedAt !== undefined || this.boxes.has(tab)) continue
      const before = this.seenOnScreen.get(tab)
      if (before && before !== seen && this.waiting(tab).includes(before))
        return this.theScreenWentOn(tab, before, seen)
      this.seenOnScreen.set(tab, seen)
      if (!claudeSaysItItself) this.d.waitsForApproval(tab)
      return this.tellWhatWaitsNow(tab)
    }
  }

  // CC§14
  private async followTheScreen(tab: string): Promise<void> {
    if (this.followed.has(tab)) return
    this.followed.add(tab)
    while (this.onlyTheScreenTells(tab)) {
      await sleep(THE_SCREEN_IS_FOLLOWED_EVERY_MS)
      const seen = await this.theOneOnScreen(tab)
      const before = this.seenOnScreen.get(tab)
      if (!seen || seen === before || !this.onlyTheScreenTells(tab)) continue
      if (before) this.theScreenWentOn(tab, before, seen)
      else {
        this.seenOnScreen.set(tab, seen)
        this.tellWhatWaitsNow(tab)
      }
    }
    this.followed.delete(tab)
  }

  private onlyTheScreenTells(tab: string): boolean {
    return (
      this.waiting(tab).filter(mayBeDrawn).length > 1 &&
      this.boxes.get(tab)?.words !== NO_BOX &&
      !this.inTheBox(tab)
    )
  }

  private theScreenWentOn(tab: string, from: OpenClaudeAsk, to: OpenClaudeAsk): void {
    this.over(tab, from)
    const box = this.boxes.get(tab)
    if (box) this.boxes.set(tab, { ...box, drawnAt: Date.now(), itsAskIsOver: false })
    else this.d.waitsForApproval(tab)
    this.seenOnScreen.set(tab, to)
    this.tellWhatWaitsNow(tab)
    for (const l of this.listeners) l.gone(tab)
  }

  private isNamedByTheBox(tab: string, ask: OpenClaudeAsk): boolean {
    const box = this.boxes.get(tab)
    return (
      typeof box?.words === 'string' &&
      !box.itsAskIsOver &&
      mayBeDrawn(ask) &&
      fits(box.words, ask.payload) === 'yes'
    )
  }

  private noBoxCanBeUp(tab: string, ask: OpenClaudeAsk, s: AskServices): boolean {
    return !this.boxes.has(tab) && theTurnIsOver(s) && this.seenOnScreen.get(tab) !== ask
  }

  // CC§12 CC§14
  private whyNoKeyReachesIt(tab: string, ask: OpenClaudeAsk, s: AskServices) {
    const may = this.waiting(tab).filter(mayBeDrawn)
    if (!may.includes(ask)) return 'no-ask'
    const box = this.boxes.get(tab)
    if (!box) return this.noBoxCanBeUp(tab, ask, s) ? 'no-ask' : undefined
    return typeof box.words === 'string' && fits(box.words, ask.payload) !== 'no'
      ? undefined
      : 'only-in-the-terminal'
  }

  // CC§12 CC§14
  async answer(
    tab: string,
    askId: string | undefined,
    reply: string,
    s: AskServices
  ): Promise<AnswerOutcome> {
    const named = this.named(tab)
    const ask = askId === undefined ? named : this.asks(tab).find((a) => a.id === askId)
    if (!ask && named) return { refused: 'not-this-ask' }
    if (!ask || ask.unwatched) {
      const waits = s.status() === 'approval' || s.awaitsInput()
      const answered = askId ? ask : this.answeredUnwatched(tab)
      if (waits && answered && onItsWay(answered)) return { refused: 'on-its-way' }
      return { refused: waits ? 'cannot-read-it' : 'no-ask' }
    }
    if (ask.hook) {
      const held = hookAnswer(ask.payload, reply)
      if ('refused' in held) return held
      this.over(tab, ask, held.output)
      s.answered(reply)
      this.tellWhatWaitsNow(tab)
      return { taken: 'now' }
    }
    const watch = claudeResultComesAtOnce(ask.payload, reply) || this.d.showsDialogsClosing(tab)
    await this.untilItsBoxMayBeUp(tab, ask)
    const unreachable = this.whyNoKeyReachesIt(tab, ask, s)
    if (unreachable) return { refused: unreachable }
    if (onItsWay(ask)) return { refused: 'on-its-way' }
    if (this.theOwnersKeyMayBringTheNext(tab, s)) return { refused: 'started-in-the-terminal' }
    const ownerTouchedIt = s.ownerTouchedSince(this.onScreenSince(tab, ask))
    const keys = claudeKeysFor(ask.payload, reply, ownerTouchedIt || !!ask.keysSent)
    if ('refused' in keys) return keys
    if (takesSeveralPicks(ask.payload) && ownerTouchedIt)
      return { refused: 'started-in-the-terminal' }
    const inTheWay = await this.clearTheWay(tab, ask, keys.keys, s)
    if (inTheWay) return { refused: inTheWay }
    this.seenOnScreen.set(tab, ask)
    ask.keysSent = true
    ask.typedAt = Date.now()
    ask.unwatched = !watch
    const typingFailed = (): void => {
      ask.typedAt = undefined
      if (watch) return
      this.over(tab, ask)
      this.tellWhatWaitsNow(tab)
    }
    s.answered(reply)
    const startedAt = Date.now()
    const stillWanted = watch
      ? (): boolean => this.keysStillReachIt(tab, ask, s, startedAt)
      : undefined
    ask.typing = true
    try {
      if (!(await s.type(keys.keys, stillWanted))) {
        const open = this.waiting(tab).includes(ask)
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
    ask.typedAt = Date.now()
    void this.nameTheOneOnScreen(tab)
    if (!watch) {
      this.tellWhatWaitsNow(tab)
      return { taken: 'now' }
    }
    return ask.payload.tool_name === 'AskUserQuestion'
      ? { taken: 'watch' }
      : takenAfterTheNoKey(reply)
  }

  private onScreenSince(tab: string, ask: OpenClaudeAsk): number {
    return Math.max(ask.at, this.boxes.get(tab)?.drawnAt ?? 0)
  }

  private keysStillReachIt(
    tab: string,
    ask: OpenClaudeAsk,
    s: AskServices,
    startedAt: number
  ): boolean {
    return !this.whyNoKeyReachesIt(tab, ask, s) && !s.ownerTouchedSince(startedAt)
  }

  // CC§14
  private theOwnersKeyMayBringTheNext(tab: string, s: AskServices): boolean {
    const justNow = Date.now() - A_KEY_OF_THE_OWNER_CHANGES_THE_BOX_WITHIN_MS
    return this.waiting(tab).length > 1 && s.ownerTouchedSince(justNow)
  }

  private async clearTheWay(tab: string, ask: OpenClaudeAsk, keys: string[], s: AskServices) {
    const startedAt = Date.now()
    ask.typing = true
    ask.typedAt = startedAt
    try {
      const why = await this.drafts.whyTheDialogTakesNoKeys(tab, s, () =>
        this.keysStillReachIt(tab, ask, s, startedAt)
      )
      const unreachable = this.whyNoKeyReachesIt(tab, ask, s)
      if (unreachable) return unreachable
      if (s.ownerTouchedSince(startedAt))
        return why === 'unsent-words-in-the-way' ? why : 'started-in-the-terminal'
      if (!why || (why !== 'no-ask' && isDeepStrictEqual(keys, [ESC])))
        return await this.whyItIsNotSurelyInTheBox(tab, ask, s)
      void this.drafts.bringBack(tab)
      return why
    } finally {
      ask.typing = false
      ask.typedAt = undefined
    }
  }

  // CC§12 CC§14
  boxShows(tab: string, words: BoxWords | undefined): void {
    const before = this.boxes.get(tab)
    if (words === undefined) return void this.boxes.delete(tab)
    if (typeof before?.words === 'string') {
      const answered = this.inTheBox(tab) ?? this.seenOnScreen.get(tab)
      if (answered) this.over(tab, answered)
      else if (!before.itsAskWasHeard && before.words !== A_BOX_THAT_SHOWS_NO_ASK)
        this.boxesAnsweredUnheard.set(tab, [
          ...(this.boxesAnsweredUnheard.get(tab) ?? []).filter(
            (b) => Date.now() - b.at < A_HOOK_LINE_FIRED_BEFORE_THE_ANSWER_LANDS_WITHIN_MS
          ),
          { words: before.words, at: Date.now() }
        ])
      if (words === NO_BOX) this.overWhere(tab, (a) => !ofAHelper(a))
    }
    const itsAskWasHeard =
      typeof words === 'string' &&
      this.asks(tab).some((a) => mayBeDrawn(a) && fits(words, a.payload) !== 'no')
    this.boxes.set(tab, { words, drawnAt: Date.now(), itsAskWasHeard })
    this.seenOnScreen.delete(tab)
    this.tellWhatWaitsNow(tab)
  }

  // CC§13 CC§14
  async closeItsQuestionsForAMessage(
    tab: string,
    s: AskServices,
    from: ModeClass
  ): Promise<boolean> {
    if (from !== this.d.permissionClass(tab)) return false
    const waiting = this.waiting(tab)
    const ask = waiting.length === 1 ? waiting[0] : undefined
    const untouched =
      ask?.payload.tool_name === 'AskUserQuestion' &&
      !ask.typing &&
      ask.typedAt === undefined &&
      !s.ownerTouchedSince(this.onScreenSince(tab, ask))
    if (!ask || !untouched) return false
    if (ask.hook) {
      this.over(tab, ask, decision({ behavior: 'deny', interrupt: true }))
      return true
    }
    const startedAt = Date.now()
    ask.typedAt = startedAt
    ask.typing = true
    try {
      const inTheBox = !(await this.whyItIsNotSurelyInTheBox(tab, ask, s))
      const pressed =
        inTheBox && (await s.type([ESC], () => this.keysStillReachIt(tab, ask, s, startedAt)))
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
    if (!this.boxes.has(tab))
      this.overWhere(tab, (a) => !a.hook && (closed || a.typedAt !== undefined))
    this.tellWhatWaitsNow(tab)
    void this.drafts.bringBack(tab)
  }

  forgetAsks(tab: string): void {
    this.overWhere(tab, () => true)
    this.open.delete(tab)
    this.boxes.delete(tab)
    this.boxesAnsweredUnheard.delete(tab)
    this.told.delete(tab)
    this.seenOnScreen.delete(tab)
    this.askHooks.delete(tab)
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
