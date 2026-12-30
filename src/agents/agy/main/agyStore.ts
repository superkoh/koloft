import fs from 'fs'
import os from 'os'
import path from 'path'
import readline from 'readline'
import { fileURLToPath } from 'url'
import {
  ReplyTails,
  type AskedLine,
  type SaidLine,
  type Turn,
  type TurnInOrder,
  type TurnLine
} from '@shared/turns'
import { localDayKey } from '@shared/usageFormat'
import { labelsOf } from '@core/agent/ask'
import { AGY_LOGS_FOLDER } from '../shared/agyBrain'
import { nonEmptyString, record } from '@core/unknownValue'
import { readAppendedLines, type AppendCursor } from '../../../main/appendedLines'
import type { HistoryStore } from '../../../main/historyWatch'
import type { HistoryEntry } from '@agents/kit/main/storedSessions'

export const AGY_APP_DIR = 'antigravity-cli'

const ASK_QUESTION = 'ask_question'
// AGY§14
const SKIPPED = 'User Skipped'

// AGY§4
export function ownersGeminiDir(env: NodeJS.ProcessEnv): string {
  return path.join(env.HOME || os.homedir(), '.gemini')
}

// AGY§8
export function summariesDb(geminiDir: string): string {
  return path.join(geminiDir, AGY_APP_DIR, 'conversation_summaries.db')
}

// AGY§8
export function agyBrain(geminiDir: string): string {
  return path.join(geminiDir, AGY_APP_DIR, 'brain')
}

// AGY§8
export function agyTranscript(geminiDir: string, conversationId: string): string {
  return path.join(agyBrain(geminiDir), conversationId, AGY_LOGS_FOLDER, 'logs', 'transcript.jsonl')
}

// AGY§16
export function hasUnreadUserMessage(geminiDir: string, conversationId: string): boolean {
  const dir = path.join(agyBrain(geminiDir), conversationId, AGY_LOGS_FOLDER, 'messages')
  const senderOf = (id: string): unknown =>
    record(JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), 'utf8'))).sender
  return fs.readdirSync(path.join(dir, 'undelivered')).some((id) => senderOf(id) === 'user')
}

export const conversationDb = (geminiDir: string, id: string): string =>
  path.join(geminiDir, AGY_APP_DIR, 'conversations', `${id}.db`)

// AGY§8
const AGY_LISTS_A_NEW_CONVERSATION_WITHIN_MS = 1500

// AGY§8
export const AGY_HISTORY_STORE: HistoryStore = {
  dir: (env) => path.join(ownersGeminiDir(env), AGY_APP_DIR, 'conversations'),
  holdsASession: (rel) => !rel.includes(path.sep) && rel.endsWith('.db'),
  settleMs: AGY_LISTS_A_NEW_CONVERSATION_WITHIN_MS
}

// AGY§8
export const annotationFile = (geminiDir: string, id: string): string =>
  path.join(geminiDir, AGY_APP_DIR, 'annotations', `${id}.pbtxt`)

const ANNOTATION_TITLE_RE = /^title:\s*"((?:[^"\\]|\\.)*)"/m

const PBTXT_SIMPLE_ESCAPES: Record<string, number> = {
  a: 0x07,
  b: 0x08,
  f: 0x0c,
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  v: 0x0b,
  '\\': 0x5c,
  "'": 0x27,
  '"': 0x22,
  '?': 0x3f
}

function decodePbtxtString(raw: string): string | undefined {
  const bytes: number[] = []
  for (let i = 0; i < raw.length;) {
    if (raw[i] !== '\\') {
      const cp = raw.codePointAt(i)!
      const ch = String.fromCodePoint(cp)
      for (const b of Buffer.from(ch, 'utf8')) bytes.push(b)
      i += ch.length
      continue
    }
    i++
    if (i >= raw.length) return undefined
    const esc = raw[i]
    if (esc >= '0' && esc <= '7') {
      const oct = raw.slice(i, i + 3).match(/^[0-7]{1,3}/)![0]
      bytes.push(parseInt(oct, 8) & 0xff)
      i += oct.length
    } else if (esc === 'x' || esc === 'X') {
      const hex = raw.slice(i + 1, i + 3).match(/^[0-9a-fA-F]{1,2}/)?.[0]
      if (!hex) return undefined
      bytes.push(parseInt(hex, 16))
      i += 1 + hex.length
    } else if (esc === 'u' || esc === 'U') {
      const len = esc === 'u' ? 4 : 8
      const hex = raw.slice(i + 1, i + 1 + len)
      if (!new RegExp(`^[0-9a-fA-F]{${len}}$`).test(hex)) return undefined
      const cp = parseInt(hex, 16)
      if (cp > 0x10ffff) return undefined
      for (const b of Buffer.from(String.fromCodePoint(cp), 'utf8')) bytes.push(b)
      i += 1 + len
    } else if (esc in PBTXT_SIMPLE_ESCAPES) {
      bytes.push(PBTXT_SIMPLE_ESCAPES[esc])
      i++
    } else {
      return undefined
    }
  }
  return Buffer.from(bytes).toString('utf8')
}

// AGY§8
export function parseAnnotationTitle(text: string): string | undefined {
  const matched = ANNOTATION_TITLE_RE.exec(text)
  if (!matched) return undefined
  const decoded = decodePbtxtString(matched[1])
  return decoded || undefined
}

// AGY§8
function readAnnotationTitle(geminiDir: string, id: string): string | undefined {
  try {
    return parseAnnotationTitle(fs.readFileSync(annotationFile(geminiDir, id), 'utf8'))
  } catch {
    return undefined
  }
}

// AGY§8
export async function readAgyConversationTitle(
  geminiDir: string,
  conversationId: string
): Promise<string | undefined> {
  const db = summariesDb(geminiDir)
  if (fs.existsSync(db)) {
    let sqlite: InstanceType<typeof import('node:sqlite').DatabaseSync> | undefined
    try {
      const { DatabaseSync } = await import('node:sqlite')
      sqlite = new DatabaseSync(db, { readOnly: true })
      const row = sqlite
        .prepare('select title from conversation_summaries where conversation_id = ?')
        .get(conversationId) as { title?: unknown } | undefined
      if (typeof row?.title === 'string' && row.title) return row.title
    } catch {
    } finally {
      sqlite?.close()
    }
  }
  return readAnnotationTitle(geminiDir, conversationId)
}

export interface SummaryRow {
  conversation_id: unknown
  title: unknown
  preview: unknown
  workspace_uris: unknown
  last_modified_time: unknown
  step_count: unknown
  non_top_level?: unknown
  left_out?: boolean
  born?: unknown
  touched?: unknown
  annotation?: unknown
}

const seconds = (ms: number): number => Math.floor(ms / 1000)

// AGY§8
const AGY_DATETIME = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/
const NEVER_YEAR = '0001'

function timeOf(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined
  const m = AGY_DATETIME.exec(value)
  if (!m || m[1].startsWith(NEVER_YEAR)) return undefined
  const ms = Date.parse(`${m[1]}T${m[2]}.${(m[3] ?? '0').padEnd(3, '0').slice(0, 3)}${m[4]}`)
  return Number.isFinite(ms) ? seconds(ms) : undefined
}

function firstFolder(uris: unknown): string | undefined {
  const first = parsedList(uris).find((u) => typeof u === 'string')
  if (!first) return undefined
  try {
    return first.startsWith('file:') ? fileURLToPath(first) : first
  } catch {
    return undefined
  }
}

// AGY§8
const topLevelRows = (moreColumns = ''): string =>
  `select conversation_id, title, preview, workspace_uris, last_modified_time, step_count${moreColumns}
  from conversation_summaries
  where (parent_conversation_id is null or parent_conversation_id = '')
    and (app_data_dir is null or app_data_dir = '' or app_data_dir = '${AGY_APP_DIR}')`

// AGY§8
export const TOP_LEVEL_ROWS = topLevelRows(', non_top_level')
// AGY§8
export const TOP_LEVEL_ROWS_BEFORE_1_6_4 = topLevelRows()

// AGY§8
export function leaveOutScriptedRuns(rows: SummaryRow[], leaveOut: boolean): SummaryRow[] {
  return rows.map((row) => ({ ...row, left_out: leaveOut && row.non_top_level === 1 }))
}

const MAX_ANCESTOR_HOPS = 16

export interface AgyConversationAncestry {
  parentId: string
  ancestors: string[]
  agentName?: string
  killed?: boolean
}

// AGY§8 AGY§13
export async function ancestryOfAgyConversation(
  geminiDir: string,
  conversationId: string
): Promise<AgyConversationAncestry | undefined> {
  const db = summariesDb(geminiDir)
  if (!fs.existsSync(db)) return undefined
  const { DatabaseSync } = await import('node:sqlite')
  const sqlite = new DatabaseSync(db, { readOnly: true })
  try {
    let stmt: ReturnType<InstanceType<typeof DatabaseSync>['prepare']>
    try {
      stmt = sqlite.prepare(
        'select parent_conversation_id, agent_name, killed from conversation_summaries where conversation_id = ?'
      )
    } catch {
      stmt = sqlite.prepare(
        'select parent_conversation_id from conversation_summaries where conversation_id = ?'
      )
    }
    const first = stmt.get(conversationId) as
      { parent_conversation_id?: unknown; agent_name?: unknown; killed?: unknown } | undefined
    if (!first) return undefined
    const parentId = nonEmptyString(first.parent_conversation_id) ?? ''
    const agentName = nonEmptyString(first.agent_name)
    const killed = first.killed === 1 || first.killed === true
    if (!parentId) {
      return {
        parentId: '',
        ancestors: [],
        ...(agentName && { agentName }),
        ...(killed && { killed: true })
      }
    }
    const ancestors = [parentId]
    const seen = new Set([conversationId, parentId])
    let cur: string | undefined = parentId
    while (cur && ancestors.length < MAX_ANCESTOR_HOPS) {
      const nextRow = stmt.get(cur) as { parent_conversation_id?: unknown } | undefined
      const nextParent = nonEmptyString(nextRow?.parent_conversation_id)
      if (!nextParent || seen.has(nextParent)) break
      seen.add(nextParent)
      ancestors.push(nextParent)
      cur = nextParent
    }
    return {
      parentId,
      ancestors,
      ...(agentName && { agentName }),
      ...(killed && { killed: true })
    }
  } catch {
    return undefined
  } finally {
    sqlite.close()
  }
}

// AGY§8
function readStepsWithoutSummary(row: SummaryRow, geminiDir: string, id: string): boolean {
  const transcript = fs.statSync(agyTranscript(geminiDir, id), { throwIfNoEntry: false })
  if (!transcript?.size) return false
  row.touched = transcript.mtimeMs
  return true
}

export async function listAgyConversations(
  geminiDir: string,
  scriptedRunsLeftOut = false
): Promise<HistoryEntry[]> {
  const db = summariesDb(geminiDir)
  if (!fs.existsSync(db)) return []
  const { DatabaseSync } = await import('node:sqlite')
  const sqlite = new DatabaseSync(db, { readOnly: true })
  let rows: SummaryRow[]
  try {
    let listed: ReturnType<typeof sqlite.prepare>
    try {
      listed = sqlite.prepare(TOP_LEVEL_ROWS)
    } catch {
      listed = sqlite.prepare(TOP_LEVEL_ROWS_BEFORE_1_6_4)
    }
    rows = listed.all() as unknown as SummaryRow[]
  } finally {
    sqlite.close()
  }
  const kept = rows.filter((row) => {
    const id = row.conversation_id
    if (typeof id !== 'string') return false
    const st = fs.statSync(conversationDb(geminiDir, id), { throwIfNoEntry: false })
    if (!st) return false
    if (!(Number(row.step_count) > 0) && !readStepsWithoutSummary(row, geminiDir, id)) return false
    row.born = st.birthtimeMs || st.ctimeMs
    if (!row.title) row.title = readAnnotationTitle(geminiDir, id)
    return true
  })
  return historyEntries(leaveOutScriptedRuns(kept, scriptedRunsLeftOut))
}

export function historyEntries(rows: SummaryRow[]): HistoryEntry[] {
  return rows.flatMap((row) => {
    const id = row.conversation_id
    const cwd = firstFolder(row.workspace_uris)
    if (typeof id !== 'string' || !id || !cwd) return []
    const touched = typeof row.touched === 'number' ? seconds(row.touched) : undefined
    const updatedAt = timeOf(row.last_modified_time) ?? touched
    const born = typeof row.born === 'number' ? row.born : undefined
    const annotated =
      typeof row.annotation === 'string' ? parseAnnotationTitle(row.annotation) : undefined
    const entry: HistoryEntry = {
      id,
      cwd,
      name: (typeof row.title === 'string' && row.title) || annotated || null,
      preview: typeof row.preview === 'string' ? row.preview : undefined,
      createdAt: born ? seconds(born) : updatedAt,
      updatedAt,
      ...(row.left_out && { leftOutOfLists: true })
    }
    return [entry]
  })
}

// AGY§8
export const AGY_LIST_JS = `import fs from 'fs'
import { DatabaseSync } from 'node:sqlite'
const [dir, accounts, sql, sqlBefore, ...accountNames] = process.argv.slice(1)
const db = dir + '/conversation_summaries.db'
let rows = []
if (fs.existsSync(db)) {
  const sqlite = new DatabaseSync(db, { readOnly: true })
  try {
    let listed
    try {
      listed = sqlite.prepare(sql)
    } catch {
      listed = sqlite.prepare(sqlBefore)
    }
    rows = listed.all()
  } finally {
    sqlite.close()
  }
}
const stepsWithoutSummary = (row) => {
  const id = row.conversation_id
  const transcript = fs.statSync(dir + '/brain/' + id + '/${AGY_LOGS_FOLDER}/logs/transcript.jsonl')
  if (transcript.size === 0) return false
  row.touched = transcript.mtimeMs
  return true
}
rows = rows.filter((row) => {
  try {
    const st = fs.statSync(dir + '/conversations/' + row.conversation_id + '.db')
    if (!(row.step_count > 0) && !stepsWithoutSummary(row)) return false
    row.born = st.birthtimeMs || st.ctimeMs
    if (!row.title) {
      try {
        row.annotation = fs.readFileSync(dir + '/annotations/' + row.conversation_id + '.pbtxt', 'utf8')
      } catch {}
    }
    return true
  } catch {
    return false
  }
})
const settingsIn = (folder) => {
  try {
    return JSON.parse(fs.readFileSync(folder + '/settings.json', 'utf8'))
  } catch {
    return {}
  }
}
process.stdout.write(
  JSON.stringify({
    rows,
    ownersSettings: settingsIn(dir),
    accountsSettings: accountNames.map((name) => settingsIn(accounts + '/' + name + '/${AGY_APP_DIR}'))
  })
)
`

const USER_REQUEST = /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/

// AGY§2 AGY§8
export function ownersWords(content: string): string {
  return (USER_REQUEST.exec(content)?.[1] ?? content).trim()
}

export interface TranscriptStep {
  index: number | undefined
  type: string
  status: string
  error: string
  content: string
  at: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  toolCalls: unknown
  model: string
}

export function stepOf(line: string): TranscriptStep | undefined {
  let r: Record<string, unknown>
  try {
    r = record(JSON.parse(line))
  } catch {
    return undefined
  }
  if (typeof r.type !== 'string') return undefined
  const num = (v: unknown): number => (typeof v === 'number' ? v : 0)
  return {
    index: typeof r.step_index === 'number' ? r.step_index : undefined,
    type: r.type,
    status: typeof r.status === 'string' ? r.status : '',
    error: typeof r.error === 'string' ? r.error : '',
    content: typeof r.content === 'string' ? r.content : '',
    at: (timeOf(r.created_at) ?? 0) * 1000,
    inputTokens: num(r.input_tokens),
    outputTokens: num(r.output_tokens),
    cacheReadTokens: num(r.cache_read_tokens),
    toolCalls: r.tool_calls,
    model: typeof r.model === 'string' ? r.model : ''
  }
}

// AGY§8
export async function eachTranscriptStep(
  file: string,
  each: (step: TranscriptStep) => boolean | void
): Promise<void> {
  if (!fs.existsSync(file)) return
  const lines = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      const step = line && stepOf(line)
      if (step && each(step) === true) return
    }
  } finally {
    lines.close()
  }
}

const saidOf = (step: TranscriptStep): SaidLine | undefined =>
  step.type === 'USER_INPUT'
    ? { who: 'owner', text: ownersWords(step.content), at: step.at }
    : step.type === 'PLANNER_RESPONSE' && step.content
      ? { who: 'assistant', text: step.content, at: step.at }
      : undefined

const callsATool = (step: TranscriptStep): boolean =>
  step.type === 'PLANNER_RESPONSE' && Array.isArray(step.toolCalls) && step.toolCalls.length > 0

const isAnAnswer = (step: TranscriptStep): boolean =>
  step.type === 'PLANNER_RESPONSE' &&
  step.status === 'DONE' &&
  (!!step.content.trim() || callsATool(step))

const isHalfAnAnswer = (step: TranscriptStep): boolean =>
  step.type === 'PLANNER_RESPONSE' && step.status === 'ERROR'

// AGY§22
class StepsUntilAnAnswer {
  held: TranscriptStep[] = []

  thatStandAfter(step: TranscriptStep): TranscriptStep[] {
    const answered = isAnAnswer(step)
    const stillTrying =
      !answered && (step.type === 'PLANNER_RESPONSE' || step.type === 'ERROR_MESSAGE')
    if (stillTrying && (this.held.length || isHalfAnAnswer(step))) {
      this.held.push(step)
      return []
    }
    const wasTriedAgain = (s: TranscriptStep, i: number): boolean =>
      isHalfAnAnswer(s) && this.held[i + 1]?.type === 'ERROR_MESSAGE'
    const stand = answered ? this.held.filter((s, i) => !wasTriedAgain(s, i)) : this.held
    this.held = []
    return [...stand, step]
  }
}

// AGY§22
async function eachStepThatStands(
  file: string,
  each: (step: TranscriptStep) => boolean | void
): Promise<void> {
  const steps = new StepsUntilAnAnswer()
  const stopsAt = (step: TranscriptStep): boolean => each(step) === true
  let stopped = false
  await eachTranscriptStep(file, (step) => {
    stopped = steps.thatStandAfter(step).some(stopsAt)
    return stopped
  })
  if (!stopped) steps.held.some(stopsAt)
}

// AGY§8
export async function readAgyTurns(file: string, n: number): Promise<Turn[]> {
  const turns: Turn[] = []
  await eachStepThatStands(file, (step) => addToTurns(turns, step))
  return turns.slice(-n)
}

// AGY§8 AGY§14
export async function readAgyTurnsInOrder(file: string, n: number): Promise<TurnInOrder[]> {
  const turns: Turn[] = []
  const linesOf: TurnLine[][] = []
  let unanswered: (AskedLine | undefined)[] = []
  await eachStepThatStands(file, (step) => {
    addToTurns(turns, step)
    if (step.type === 'GENERIC') {
      const answers = answersIn(step)
      unanswered.shift()?.questions.forEach((q, i) => (q.answer = answers[i]))
      return
    }
    const asked: typeof unanswered = []
    if (step.type === 'PLANNER_RESPONSE') {
      const calls = Array.isArray(step.toolCalls) ? step.toolCalls : []
      asked.push(...calls.map((call) => askedIn(call, step.at)))
      unanswered = [...asked]
    }
    if (!turns.length) return
    const lines = (linesOf[turns.length - 1] ??= [])
    lines.push(...[saidOf(step), ...asked].filter((line) => line !== undefined))
  })
  return turns
    .map(({ cutShort, error }, i) => ({ cutShort, error, lines: linesOf[i] ?? [] }))
    .slice(-n)
}

// AGY§14
function askedIn(call: unknown, at: number): AskedLine | undefined {
  const { name, args } = record(call)
  if (name !== ASK_QUESTION) return undefined
  const questions = parsedList(record(args).questions)
    .map(record)
    .map((q) => ({ question: String(q.question), options: labelsOf(q.options) }))
  return questions.length ? { who: 'question', questions, at } : undefined
}

function parsedList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  try {
    const list: unknown = JSON.parse(String(value))
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

// AGY§14
function answersIn(step: TranscriptStep): (string | undefined)[] {
  if (step.status !== 'DONE') return []
  return step.content
    .split(/^A\d+: /m)
    .slice(1)
    .map((answer) => answer.trim())
    .map((answer) => (answer === SKIPPED ? undefined : nonEmptyString(answer)))
}

function addToTurns(turns: Turn[], step: TranscriptStep, tails?: ReplyTails): void {
  const said = saidOf(step)
  if (said) {
    const open = turns[turns.length - 1]
    if (said.who === 'owner' || !open) turns.push({ said: [], reply: '', at: said.at })
    const turn = turns[turns.length - 1]
    if (said.who === 'owner') turn.said.push(said)
    else {
      turn.reply = turn.reply ? `${turn.reply}\n\n${said.text}` : said.text
      tails?.spoke(turn, said.text)
    }
    turn.at = said.at
  }
  if (callsATool(step) || step.type === 'GENERIC') {
    const open = turns[turns.length - 1]
    if (!open) return
    open.usedATool = true
    tails?.toolUsed(open)
  }
}

// AGY§8
export async function saidInTranscript(
  file: string,
  each: (text: string) => boolean | void
): Promise<void> {
  await eachStepThatStands(file, (step) => {
    const said = saidOf(step)
    return said ? each(said.text) : undefined
  })
}

const DIFF_BLOCK = /\[diff_block_start\]([\s\S]*?)\[diff_block_end\]/g

// AGY§8
export function diffCounts(content: string): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const [, block] of content.matchAll(DIFF_BLOCK))
    for (const line of block.split('\n')) {
      if (line.startsWith('+')) added++
      else if (line.startsWith('-')) removed++
    }
  return { added, removed }
}

export async function lastDiffFor(file: string, target: string): Promise<string | undefined> {
  let found: string | undefined
  await eachTranscriptStep(file, (step) => {
    if (
      step.type === 'GENERIC' &&
      step.content.includes('[diff_block_start]') &&
      step.content.includes(target)
    )
      found = step.content
  })
  return found
}

export interface DoneToolCall {
  name: string
  args: Record<string, unknown>
  result: string
  at: number
  step: number | undefined
}

// AGY§8
export async function doneToolCalls(
  file: string,
  wanted: ReadonlySet<string>
): Promise<DoneToolCall[]> {
  const done: DoneToolCall[] = []
  let calls: unknown[] = []
  let results: TranscriptStep[] = []
  const pairWhenEveryCallHasItsResult = (): void => {
    if (results.length === calls.length)
      calls.forEach((raw, i) => {
        const call = record(raw)
        const name = String(call.name ?? '')
        const result = results[i]
        if (result.status === 'DONE' && wanted.has(name))
          done.push({
            name,
            args: record(call.args),
            result: result.content,
            at: result.at,
            step: result.index
          })
      })
    calls = []
    results = []
  }
  await eachTranscriptStep(file, (step) => {
    if (step.type === 'GENERIC') results.push(step)
    else if (step.type === 'PLANNER_RESPONSE' || step.type === 'USER_INPUT') {
      pairWhenEveryCallHasItsResult()
      if (Array.isArray(step.toolCalls)) calls = step.toolCalls
    }
  })
  pairWhenEveryCallHasItsResult()
  return done
}

export interface TokenTotals {
  input: number
  output: number
  cacheRead: number
}

export interface TokensOfAModelOnADay extends TokenTotals {
  model: string
  day: string
}

export interface TurnsAndTokens {
  turns: Turn[]
  tokens: TokenTotals
  tokensByModelAndDay: TokensOfAModelOnADay[]
}

const noTokens = (): TokenTotals => ({ input: 0, output: 0, cacheRead: 0 })

function addTokens(to: TokenTotals, more: TokenTotals): TokenTotals {
  to.input += more.input
  to.output += more.output
  to.cacheRead += more.cacheRead
  return to
}

const LINE_ABOVE_THE_ANSWERS = /^(?:Created At|Completed At|Duration): /
const CANCELLED_QUESTION_ERROR = 'user cancelled ask_question'

// AGY§14
function questionWasSkipped(step: TranscriptStep): boolean {
  if (step.status === 'ERROR') return step.error === CANCELLED_QUESTION_ERROR
  if (step.status !== 'DONE') return false
  const lines = step.content.split('\n')
  let i = 0
  while (i < lines.length && LINE_ABOVE_THE_ANSWERS.test(lines[i])) i++
  const answers = lines.slice(i)
  return answers.length > 0 && answers.every((line, n) => line === `A${n + 1}: ${SKIPPED}`)
}

// AGY§8 AGY§14 AGY§22
export class TranscriptFollower {
  private cursor: AppendCursor = { offset: 0, tail: [] }
  private turns: Turn[] = []
  private steps = new StepsUntilAnAnswer()
  private toldWhileHeld = new WeakSet<TranscriptStep>()
  private tokensByModelAndDay = new Map<string, TokensOfAModelOnADay>()
  private toldReply = new WeakMap<Turn, string>()
  private tails = new ReplyTails()
  private pendingTools: string[] = []
  private pendingToolIndex = 0
  private historyUnread: boolean
  private readAsHistory: Turn[] = []
  private toTellAgain?: Turn
  private anotherRunsAfterIt = false
  private reading: Promise<unknown>

  constructor(
    readonly file: string,
    historyReadable?: Promise<void>
  ) {
    this.historyUnread = !!historyReadable
    this.reading = historyReadable
      ? historyReadable.then(() => this.readWhatWasAdded(true)).catch(() => {})
      : Promise.resolve()
  }

  // AGY§10
  async catchUp(onlyEnded = false): Promise<TurnsAndTokens> {
    const sizeWhenAsked = fs.statSync(this.file, { throwIfNoEntry: false })?.size
    const read = this.reading.then(() => this.readWhatWasAdded(false, onlyEnded, sizeWhenAsked))
    this.reading = read.catch(() => undefined)
    return read
  }

  lastReply(turn: Turn): string {
    return this.tails.lastReply(turn)
  }

  tellATurnReadAsHistoryAgain(turnsAfterIt: number, anotherRunsNow: boolean): void {
    this.reading = this.reading.then(() => {
      this.toTellAgain = this.readAsHistory.at(-1 - turnsAfterIt)
      this.anotherRunsAfterIt = anotherRunsNow
      this.readAsHistory = []
      if (this.toTellAgain) this.toldReply.delete(this.toTellAgain)
    })
  }

  private async readWhatWasAdded(
    asHistory: boolean,
    onlyEnded = false,
    sizeWhenAsked = Infinity
  ): Promise<TurnsAndTokens> {
    const lastStillRuns = onlyEnded || this.anotherRunsAfterIt
    this.anotherRunsAfterIt = false
    const unreadable = { turns: [], ...this.tokensSoFar() }
    const size = (await fs.promises.stat(this.file).catch(() => undefined))?.size
    if (size === undefined || (asHistory && size === 0)) return unreadable
    let endedTurnsAreHistory = this.historyUnread
    if (size < this.cursor.offset) {
      this.cursor = { offset: 0, tail: [] }
      this.turns = []
      this.steps = new StepsUntilAnAnswer()
      this.tokensByModelAndDay.clear()
      this.pendingTools = []
      this.pendingToolIndex = 0
      endedTurnsAreHistory = true
    }
    const ended: Turn[] = []
    const upTo = Math.min(size, sizeWhenAsked)
    while (this.cursor.offset < upTo) {
      const from = this.cursor.offset
      const lines = await readAppendedLines(this.file, upTo, this.cursor)
      if (lines === null) return unreadable
      if (this.cursor.offset === from) break
      for (const line of lines) {
        const step = line && stepOf(line)
        if (step) this.add(step, ended)
      }
    }
    const lineWithNoNewlineYet =
      this.cursor.tail.length && stepOf(Buffer.concat(this.cursor.tail).toString('utf8'))
    if (lineWithNoNewlineYet) {
      this.add(lineWithNoNewlineYet, ended)
      this.cursor.tail = []
    }
    const [last] = this.turns
    const history = [...(endedTurnsAreHistory ? ended : []), ...(asHistory ? this.turns : [])]
    for (const turn of history) this.toldReply.set(turn, this.asItStands(turn).reply)
    if (asHistory) this.readAsHistory = history
    this.historyUnread = false
    const due = last && !lastStillRuns ? [...ended, last] : ended
    if (this.toTellAgain && !due.includes(this.toTellAgain)) due.unshift(this.toTellAgain)
    this.toTellAgain = undefined
    const snapshots: Turn[] = []
    for (const turn of due) {
      const copy = this.asItStands(turn)
      if (this.toldReply.get(turn) === copy.reply) continue
      this.toldReply.set(turn, copy.reply)
      this.tails.toolUsed(turn)
      if (turn === last) this.steps.held.forEach((step) => this.toldWhileHeld.add(step))
      snapshots.push(copy)
    }
    return {
      turns: snapshots,
      ...this.tokensSoFar()
    }
  }

  private asItStands(turn: Turn): Turn {
    const copy: Turn = { ...turn, said: [...turn.said] }
    this.tails.copy(turn, copy)
    if (turn === this.turns.at(-1)) for (const step of this.steps.held) this.say([copy], step)
    return copy
  }

  private say(turns: Turn[], step: TranscriptStep): void {
    addToTurns(turns, step, this.tails)
    const turn = turns.at(-1)
    if (turn && this.toldWhileHeld.has(step)) this.tails.toolUsed(turn)
  }

  private tokensSoFar(): Omit<TurnsAndTokens, 'turns'> {
    return {
      tokens: [...this.tokensByModelAndDay.values()].reduce(addTokens, noTokens()),
      tokensByModelAndDay: structuredClone([...this.tokensByModelAndDay.values()])
    }
  }

  private add(step: TranscriptStep, ended: Turn[]): void {
    if (step.type === 'USER_INPUT') {
      this.pendingTools = []
      this.pendingToolIndex = 0
    } else if (step.type === 'GENERIC') {
      const tool = this.pendingTools[this.pendingToolIndex++]
      const open = this.turns[this.turns.length - 1]
      if (tool === ASK_QUESTION && open) {
        if (questionWasSkipped(step)) open.cutShort = 'interrupted'
        else delete open.cutShort
      }
    } else if (step.type === 'PLANNER_RESPONSE') {
      this.pendingTools = Array.isArray(step.toolCalls)
        ? step.toolCalls.map((c) => String(record(c).name ?? ''))
        : []
      this.pendingToolIndex = 0
    }
    for (const stands of this.steps.thatStandAfter(step)) this.say(this.turns, stands)
    if (this.turns.length > 1) ended.push(...this.turns.splice(0, 1))
    if (step.type !== 'PLANNER_RESPONSE') return
    const { model } = step
    const day = localDayKey(step.at)
    const key = `${day}\n${model}`
    const sums = this.tokensByModelAndDay.get(key) ?? { ...noTokens(), model, day }
    this.tokensByModelAndDay.set(key, sums)
    addTokens(sums, {
      input: step.inputTokens,
      output: step.outputTokens,
      cacheRead: step.cacheReadTokens
    })
  }
}
