import { EventEmitter } from 'events'
import fs from 'fs'
import path from 'path'
import os from 'os'
import type { AccountKind, BackendId, SessionStatus, BackgroundItem, OwnPick } from '@shared/types'
import type { ClaudeSessionInfo as SessionInfo } from './claudeSessionInfo'
import { agent } from '../agent'
import type { ReportedTask, SessionEvent } from '@shared/sessionEvent'
import {
  TurnLog,
  saidNothing,
  turnErrorLine,
  type SaidLine,
  type Turn as TalkTurn,
  type TurnInOrder
} from '@shared/turns'
import { sleep } from '@core/sleep'
import { encodeCwd } from '@shared/cwdKey'
import { isCronEffort } from '@shared/efforts'
import { shortModelName } from '@shared/modelNames'
import { projectInfoFor, realpathSafe } from '../../../main/projectInfo'
import { worktreeHomeRoot } from '../../../main/resumePlan'
import type { ItemAtRest } from './workAtRest'
import { inspectTaskProcs, isTaskOutputOf, type ShellProc, type TaskProcs } from './taskProcs'
import type { ToolShellsOnMachine } from './machineToolShells'
import { sharedProcessTable } from '../../../main/processTable'
import { envMs, turnOf, type SessionRuntime, type Turn } from '@core/agent/sessionRuntime'
import type { ToolCall } from '@core/moment'
import {
  readAppendedLines,
  readAppendedLinesNow,
  type AppendCursor
} from '../../../main/appendedLines'
import { capTouched, shellWrittenFiles, touchedItem } from '../../../main/touchedFiles'
import {
  MACHINE_ASKS_AT_MOST_EVERY_MS,
  RealFiles,
  realFilesHere,
  type RealFilesOnMachine
} from '../../../main/realFiles'
import { asInAToolName, ClaudeTouchedFiles, mcpServerOf, toolFilePath } from './claudeTouchedFiles'
import { claudeToolDid } from './claudeToolDid'
import { noteQuestions } from './claudeQuestions'
import { PLACEHOLDER_SESSION_TITLE, TitleSources } from './titleSources'
import { UsageMeter } from '../../../main/usageMeter'
import { wakeupItem } from '@core/scheduleLabel'
import { nonEmptyString, record } from '@core/unknownValue'
import { BackgroundLedger, isBackgroundSpawnAck } from '../../../main/backgroundLedger'
import type { LaunchedSession } from '../../../main/accountPicker'
import type { MachineTmp } from './machineTmp'
import { REMOTE_CLAUDE_PROJECTS } from './claudeMirror'
import type { RemoteTab } from '../../../main/host/host'
import type { RanOn } from '../../../main/sessionAccounts'
import type { TranscriptPlaces } from '@core/transcriptPlaces'
import {
  aCommandRanLocallyOrIsUnknown,
  claudeWroteIt,
  commandOutputOf
} from './claudeCommandOutput'
import { levelNamedBy, levelSetLast, modelAfterCommand, type LevelSet } from './claudeOwnPick'
import { MAY_TELL_THE_MODEL } from './transcriptModelPatterns'
import type { CommandOutput } from '@core/agent/commandOutput'
import { withoutHandover } from './handoverCut'
import { messageText, thinkingIsWrittenToTheOwner } from './messageText'
import {
  parseRecord,
  type TextBlock,
  type ToolResultBlock,
  type TranscriptRecord
} from '../../../main/transcriptRecord'
import { ONLY_WAITS_AFTER_MS, wholeMinutes } from '@agents/kit/main/longOpenCommands'

export const PROJECTS_ROOT = path.join(os.homedir(), '.claude', 'projects')
const TMP_ROOT = ((): string => {
  try {
    return fs.realpathSync('/tmp')
  } catch {
    return '/tmp'
  }
})()
const SUBAGENT_SCAN_MS = envMs('KOLOFT_SUBAGENT_SCAN_MS', 5000)
const EMIT_THROTTLE_MS = 500
const RESUME_AFTER_STOP_MS = envMs('KOLOFT_RESUME_AFTER_STOP_MS', 2000)
const STOP_TIME_IS_IN_WHOLE_SECONDS_MS = 1000
const STOP_HOLD_MS = envMs('KOLOFT_STOP_HOLD_MS', 10_000)
const BG_SILENCE_MAX_MS = envMs('KOLOFT_BG_SILENCE_MS', 10 * 60_000)
// CC§8
const SERVER_QUIET_WINDOW_MS = envMs('KOLOFT_SERVER_QUIET_MS', 2 * 60_000)
const IDLE_SERVER_CPU_MS_PER_MINUTE = 3000
// CC§8
const LONGEST_PAUSE_INSIDE_A_JOB_MS = envMs('KOLOFT_JOB_PAUSE_MS', 5 * 60_000)
const PROGRAM_STARTS_SEEN_BY_A_JOB = 3
// CC§8
const TEAMMATE_QUIET_MS = envMs('KOLOFT_TEAMMATE_QUIET_MS', 60_000)
const PROCS_SCAN_MS = envMs('KOLOFT_PROCS_SCAN_MS', 5000)
const MACHINE_ANSWER_TRUSTED_FOR_MS = envMs('KOLOFT_MACHINE_ANSWER_TRUSTED_MS', 60_000)
// CC§2
const RELOCATE_SETTLE_MS = envMs('KOLOFT_RELOCATE_SETTLE_MS', 1200)
// CC§2
const TURN_TEXT_WAIT_MS = envMs('KOLOFT_TURN_TEXT_WAIT_MS', 5000)
const A_WAITING_LINE_STARTS_WITHIN_MS = envMs('KOLOFT_WAITING_LINE_STARTS_MS', 1000)
const A_COMPACT_THAT_WAITED_IS_BELIEVED_FOR_MS = envMs('KOLOFT_COMPACT_THAT_WAITED_MS', 180_000)
const A_STOP_WAITS_FOR_ITS_LINES_AT_MOST_MS = 60_000
const A_REPLY_LEFT_BEHIND_IS_LOOKED_FOR_EVERY_MS = 250

function machineAnswerIsTrusted(t: Pick<Tracked, 'machineAnsweredAt'>, now: number): boolean {
  return now - t.machineAnsweredAt < MACHINE_ANSWER_TRUSTED_FOR_MS
}

// CC§8
function aHelperWorks(t: Pick<Tracked, 'subagentFiles' | 'ledger'>): boolean {
  return [...t.subagentFiles].some(([file, { atWork, quietMs, lastLineAt }]) => {
    const id = path.basename(file, '.jsonl').replace(/^agent-/, '')
    const goesOn = atWork && !t.ledger.hasEnded(id, lastLineAt)
    return quietMs < (goesOn ? BG_SILENCE_MAX_MS : STOP_HOLD_MS)
  })
}

// PLATFORM§3
function cpuSpentSince(seen: Map<number, number>, cpuMsByPid: Map<number, number>): number {
  let spent = 0
  for (const [pid, cpuMs] of cpuMsByPid) {
    const before = seen.get(pid) ?? 0
    spent += cpuMs >= before ? cpuMs - before : cpuMs
  }
  return spent
}

// CC§8
export function parseReportedTasks(bgl: unknown): ReportedTask[] | undefined {
  if (typeof bgl !== 'string') return undefined
  const out: ReportedTask[] = []
  for (const pair of bgl.split(',')) {
    const i = pair.indexOf(':')
    if (i <= 0) continue
    out.push({ id: pair.slice(0, i), type: pair.slice(i + 1) })
  }
  return out
}

// CC§8
function wakeupItems(crons: unknown[]): BackgroundItem[] {
  return crons.flatMap((cron) => {
    const c = record(cron)
    const id = nonEmptyString(c.id)
    return id
      ? [
          wakeupItem(id, {
            cron: nonEmptyString(c.schedule),
            once: c.recurring === false,
            prompt: nonEmptyString(c.prompt)
          })
        ]
      : []
  })
}

export function sessionEventFromHook(
  event?: string,
  message?: string,
  bgl?: unknown,
  ask?: unknown,
  trigger?: unknown
): SessionEvent | null {
  switch (event) {
    case 'ask':
      return ask && typeof ask === 'object' ? { type: 'asked', ask } : null
    case 'prompt':
      return { type: 'prompt' }
    case 'compacting':
      return trigger === 'auto' || trigger === 'manual'
        ? { type: 'compacting', trigger }
        : { type: 'compacting' }
    case 'compacted':
      return { type: 'compacted' }
    case 'stop':
      return { type: 'stop', reported: parseReportedTasks(bgl) }
    // CC§34
    case 'stop-failed':
      return { type: 'stop', reported: parseReportedTasks(bgl), failed: turnErrorLine(message) }
    case 'notify': {
      const m = (message || '').toLowerCase()
      // CC§8
      const approval = m.includes('permission') || m.includes('approval')
      return { type: 'notify', need: approval ? 'approval' : 'input' }
    }
    default:
      return null
  }
}

// CC§8
export const THE_SAME_CLAUDE_GOES_ON = new Set(['clear', 'resume', 'fork'])
// CC§8
const AGENT_TYPES = new Set(['subagent', 'workflow', 'mcp-task', 'cloud-session'])
// CC§8
const TYPES_THAT_WRITE_HELPER_TRANSCRIPTS = new Set(['subagent', 'workflow', 'teammate'])
// CC§8
const MONITOR_SCRIPT_ID_PREFIX = 'b'

// CC§8
function taskNotificationText(obj: TranscriptRecord): string | null {
  if (obj.type === 'attachment') {
    const a = obj.attachment
    return a?.commandMode === 'task-notification' && typeof a.prompt === 'string' ? a.prompt : null
  }
  if (obj.type === 'queue-operation') {
    const c = obj.content
    return typeof c === 'string' && c.startsWith('<task-notification>') ? c : null
  }
  if (obj.origin?.kind === 'task-notification') {
    return messageText(obj.message?.content) ?? ''
  }
  return null
}

// CC§8
function saysAnotherClaudeLostTrackOfTheTask(obj: TranscriptRecord): boolean {
  return !!taskNotificationText(obj)?.includes("didn't finish before the previous session ended")
}

// CC§8
function theHelperGoesOnAfter(obj: TranscriptRecord): boolean {
  if (obj.type === 'user') return !INTERRUPT_TEXTS.has(messageText(obj.message?.content) ?? '')
  const stopReason = obj.message?.stop_reason
  return !stopReason || stopReason === 'tool_use'
}

// CC§8
async function readTeammateFlag(jsonl: string): Promise<boolean | undefined> {
  try {
    const meta = JSON.parse(
      await fs.promises.readFile(jsonl.replace(/\.jsonl$/, '.meta.json'), 'utf8')
    )
    return meta?.taskKind === 'in_process_teammate'
  } catch {
    return undefined
  }
}

// CC§8
async function listSubagentJsonls(dir: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (d: string, depth: number): Promise<void> => {
    if (depth > 6 || out.length >= 500) return
    let ents: fs.Dirent[]
    try {
      ents = await fs.promises.readdir(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of ents) {
      const full = path.join(d, e.name)
      if (e.isDirectory()) await walk(full, depth + 1)
      else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(full)
      if (out.length >= 500) return
    }
  }
  await walk(dir, 0)
  return out
}

// CC§2
const BASH_WRITES = /(^|[^0-9&])>>?\s*(?!\/dev\/null)\S|\btee\s|\bsed\s+-i\b|\btouch\s/
const TASK_LABEL_FIELD: Record<string, string> = {
  Bash: 'command',
  Monitor: 'command',
  Agent: 'description'
}
const UNACKED_TOOL_CAP = 64

// CC§8
const callsTheServerToSignInTo =
  (question?: string) =>
  (call: { name: string }): boolean =>
    asInAToolName(question).startsWith(asInAToolName(`MCP server ${mcpServerOf(call.name)} needs`))

// CC§2
const NEVER_RAN = ["The user doesn't want to proceed with this tool use", '[Tool call skipped:']

function aCommandStoppedWhileRunning(tool: string, record: TranscriptRecord): boolean {
  return tool === 'Bash' && record.toolCallEnded === 'stopped_during_run'
}

function neverRan(tool: string, result: ToolResultBlock, record: TranscriptRecord): boolean {
  const content = result.content
  return (
    result.is_error === true &&
    !aCommandStoppedWhileRunning(tool, record) &&
    typeof content === 'string' &&
    NEVER_RAN.some((start) => content.startsWith(start))
  )
}

const THIS_MAC_TMP: MachineTmp = { tmpRoot: TMP_ROOT, uid: process.getuid?.() ?? 0 }

function sessionTmpDir(
  jsonlPath: string | null,
  launchCwd?: string,
  machine: MachineTmp | null = THIS_MAC_TMP
): string | null {
  if (!jsonlPath || !jsonlPath.endsWith('.jsonl')) return null
  const sessionId = path.basename(jsonlPath, '.jsonl')
  const transcriptSlug = path.basename(path.dirname(jsonlPath))
  if (!sessionId || !transcriptSlug) return null
  const launchSlug = launchCwd ? encodeCwd(launchCwd) : ''
  const slug =
    launchSlug && transcriptSlug.startsWith(launchSlug + '-') ? launchSlug : transcriptSlug
  const base =
    process.env.KOLOFT_SCRATCHPAD_BASE ||
    (machine && path.join(machine.tmpRoot, `claude-${machine.uid}`))
  return base ? path.join(base, slug, sessionId) : null
}

// CC§2
export function scratchpadDirFor(
  jsonlPath: string | null,
  launchCwd?: string,
  machine?: MachineTmp | null
): string | null {
  const dir = sessionTmpDir(jsonlPath, launchCwd, machine)
  return dir && path.join(dir, 'scratchpad')
}

interface TranscriptLeft extends AppendCursor {
  file: string
}

interface TurnsLeft extends TranscriptLeft {
  read: TurnReader
  stops: Pick<KeptStop, 'failed'>[]
}

interface SubagentFile extends AppendCursor {
  activeMs: number
  teammate?: boolean
  atWork?: boolean
  quietMs: number
  lastLineAt: number
  writtenBeforeTheBind?: boolean
}

// CC§2
export const INTERRUPT_TEXTS = new Set([
  '[Request interrupted by user]',
  '[Request interrupted by user for tool use]'
])

// CC§2
const IMAGE_PLACEHOLDER = /\[Image(?: #\d+)?\]/g

// CC§2
const PROMPT_COMMAND =
  /^<command-message>[\s\S]*?<command-name>([\s\S]*?)<\/command-name>(?:\s*<command-args>([\s\S]*?)<\/command-args>)?/

function promptCommandText(raw: string): string | null {
  const m = PROMPT_COMMAND.exec(raw)
  return m ? `${m[1].trim()} ${m[2]?.trim() ?? ''}`.trim() : null
}

export function classifyUserPrompt(text: string): {
  genuine: boolean
  title: string | null
  commandArgs: string | null
  commandName: string | null
} {
  let candidate: string
  let isCommand = false
  let commandName: string | null = null
  // CC§9
  if (/^<command-(name|message|args|contents)>/.test(text)) {
    isCommand = true
    const m = text.match(/<command-args>([\s\S]*?)<\/command-args>/)
    candidate = m ? m[1] : ''
    if (!candidate.trim())
      commandName = text.match(/<command-name>([\s\S]*?)<\/command-name>/)?.[1]?.trim() || null
  } else if (
    /^<(bash-input|bash-stdout|bash-stderr|local-command)/.test(text) ||
    text.startsWith('Base directory for this skill')
  ) {
    return { genuine: false, title: null, commandArgs: null, commandName: null }
  } else {
    candidate = withoutHandover(text)
  }
  const genuine = candidate.trim().length > 0
  const stripped = candidate.replace(IMAGE_PLACEHOLDER, '')
  if (stripped !== candidate) candidate = stripped.replace(/[ \t]{2,}/g, ' ')
  const usable = candidate.trim() || null
  return {
    genuine,
    title: isCommand ? null : usable,
    commandArgs: isCommand ? usable : null,
    commandName
  }
}

// CC§13
const PEER_MESSAGE = /^Another Claude session sent a message:\n([\s\S]*?)\n\nThis came from another/
// CC§13
const PEER_ENVELOPE = /^<cross-session-message[^>\n]*>\n([\s\S]*)\n<\/cross-session-message>$/

function peerText(raw: string): string {
  const inner = PEER_MESSAGE.exec(raw)?.[1] ?? raw
  return (PEER_ENVELOPE.exec(inner)?.[1] ?? inner).trim()
}

// CC§2
function commandEcho(obj: { origin?: unknown }, raw: string | null): boolean {
  return raw !== null && raw.startsWith('/') && claudeWroteIt(obj)
}

// CC§1
export function compactionSummary(obj: { isCompactSummary?: unknown }): boolean {
  return obj.isCompactSummary === true
}

// CC§2 CC§8
const WRITTEN_BY_CLAUDE_CODE = /^<(task-notification|system-reminder|teammate-message)[\s>]/

export function whoTyped(record: { origin?: unknown }, text: string): 'owner' | 'peer' | null {
  if (WRITTEN_BY_CLAUDE_CODE.test(text)) return null
  const kind = (record.origin as { kind?: unknown } | null | undefined)?.kind
  if (kind === undefined || kind === 'human') return 'owner'
  return kind === 'peer' ? 'peer' : null
}

type TurnPiece = { line: SaidLine; midTurn: boolean; moreFollows?: true } | 'tool'

function recordTime(obj: TranscriptRecord): number {
  const ts = Date.parse(obj.timestamp ?? '')
  return isFinite(ts) ? ts : Date.now()
}

// CC§2 CC§13
function claudeTurnPieces(obj: TranscriptRecord | null): TurnPiece[] {
  if (!obj || obj.isSidechain === true) return []
  const at = recordTime(obj)
  if (obj.type === 'user') {
    const raw = messageText(obj.message?.content)
    const who = raw === null ? null : whoTyped(obj, raw)
    if (raw === null || !who) return []
    if (who === 'peer') return [{ line: { who, text: peerText(raw), at }, midTurn: false }]
    const command = obj.isMeta ? null : promptCommandText(raw)
    if (command) return [{ line: { who, text: command, at }, midTurn: false }]
    if (
      obj.isMeta ||
      compactionSummary(obj) ||
      INTERRUPT_TEXTS.has(raw) ||
      commandEcho(obj, raw) ||
      !classifyUserPrompt(raw).title
    )
      return []
    return [{ line: { who, text: raw.trim(), at }, midTurn: false }]
  }
  if (obj.type === 'attachment') {
    const a = obj.attachment
    if (a?.type !== 'queued_command' || a.commandMode !== 'prompt' || typeof a.prompt !== 'string')
      return []
    const who = whoTyped(a, a.prompt)
    if (!who) return []
    const text = who === 'peer' ? peerText(a.prompt) : a.prompt.trim()
    return [{ line: { who, text, at }, midTurn: true }]
  }
  const content = obj.message?.content
  if (obj.type !== 'assistant' || !Array.isArray(content)) return []
  if (obj.message?.model === '<synthetic>' && obj.isApiErrorMessage !== true) return []
  const readsThinking = thinkingIsWrittenToTheOwner(obj.thinkingDisplay)
  return content.flatMap((b): TurnPiece[] => {
    if (b?.type === 'tool_use') return ['tool']
    const words =
      b?.type === 'text' ? b.text : readsThinking && b?.type === 'thinking' ? b.thinking : ''
    const said = typeof words === 'string' ? words.trim() : ''
    if (!said) return []
    const line: SaidLine = { who: 'assistant', text: said, at }
    return [{ line, midTurn: true, ...(b.type === 'thinking' && { moreFollows: true }) }]
  })
}

// CC§8
function aNoteClaudeStartsNoTurnFrom(obj: TranscriptRecord): boolean {
  return obj.queueTranscriptOnly === true
}

function aPromptOfTheMainThread(obj: TranscriptRecord): boolean {
  if (obj.type !== 'user' || obj.isSidechain === true || aNoteClaudeStartsNoTurnFrom(obj))
    return false
  const content = obj.message?.content
  return !(Array.isArray(content) && content.some((b) => b?.type === 'tool_result'))
}

function aPromptThatOpensNoLine(obj: TranscriptRecord, pieces: TurnPiece[]): boolean {
  if (pieces.length || !aPromptOfTheMainThread(obj)) return false
  if (obj.isMeta || compactionSummary(obj)) return false
  const raw = messageText(obj.message?.content)
  return raw !== null && !INTERRUPT_TEXTS.has(raw)
}

// CC§2
const OF_A_BUILT_IN_COMMAND = /^<(command-name>(?!\/goal<)|local-command|bash-)/

// CC§2 CC§8
function aTaskNotificationOpensATurn(obj: TranscriptRecord): boolean {
  return aPromptOfTheMainThread(obj) && obj.origin?.kind === 'task-notification'
}

// CC§2
function theTurnEndsHere(obj: TranscriptRecord | null): boolean {
  return obj?.type === 'system' && obj.subtype === 'turn_duration' && obj.isSidechain !== true
}

function theOwnerStoppedItHere(obj: TranscriptRecord | null): boolean {
  if (obj?.type !== 'user' || obj.isSidechain === true) return false
  return INTERRUPT_TEXTS.has(messageText(obj.message?.content) ?? '')
}

function endTheTurnItsRecordsEnded(log: TurnLog, ended: TalkTurn | undefined): void {
  if (ended && ended === log.open()) log.end(ended)
}

interface TurnsReadBack {
  turns: TalkTurn[]
  inOrder: TurnInOrder[]
}

interface TurnReader {
  log: TurnLog
  started: number
  ended?: TalkTurn
  stoppedWithEsc?: TalkTurn
  replyDone: boolean
}

function readTurnLine(read: TurnReader, line: string): void {
  const { log } = read
  const obj = parseRecord(line)
  if (obj && aTaskNotificationOpensATurn(obj)) {
    endTheTurnItsRecordsEnded(log, read.ended)
    const before = log.open()
    log.promptWithNoLine(recordTime(obj))
    if (log.open() !== before) read.replyDone = false
  }
  for (const piece of claudeTurnPieces(obj)) {
    if (piece === 'tool') {
      read.replyDone = false
      log.toolUsed()
      continue
    }
    endTheTurnItsRecordsEnded(log, read.ended)
    const before = log.open()
    const itSaidNothingYet = !!before && saidNothing(before)
    log.add(piece.line, piece.midTurn, obj?.isApiErrorMessage !== true)
    if (log.open() !== before || itSaidNothingYet) read.started++
    if (log.open() === read.stoppedWithEsc) read.stoppedWithEsc = undefined
    read.replyDone = piece.line.who === 'assistant' && !piece.moreFollows
  }
  if (obj) noteQuestions(log, obj, recordTime(obj), read.ended)
  // CC§34
  if (obj && obj.isSidechain !== true && obj.isApiErrorMessage === true) {
    const open = log.open()
    if (open) {
      open.cutShort = 'failed'
      const err = turnErrorLine(messageText(obj.message?.content) ?? undefined)
      if (err) open.error = err
    }
  }
  if (theTurnEndsHere(obj)) read.ended = log.open()
  if (theOwnerStoppedItHere(obj)) read.stoppedWithEsc = log.open()
}

export function lastTurnsOfLines(lines: string[], n: number): TurnsReadBack & { started: number } {
  const read: TurnReader = { log: new TurnLog(), started: 0, replyDone: false }
  for (const line of lines) readTurnLine(read, line)
  return { turns: read.log.last(n), inOrder: read.log.inOrder(n), started: read.started }
}

export const TRANSCRIPT_TAIL_FIRST_READ_BYTES = 64 * 1024

export async function readFromTheEnd<T>(
  file: string,
  found: (lines: string[], wholeFile: boolean) => T | undefined
): Promise<T | undefined> {
  const fh = await fs.promises.open(file, 'r')
  try {
    let start = (await fh.stat()).size
    let tail = Buffer.alloc(0)
    for (let chunk = TRANSCRIPT_TAIL_FIRST_READ_BYTES; ; chunk *= 2) {
      const from = Math.max(0, start - chunk)
      const head = Buffer.alloc(start - from)
      await fh.read(head, 0, head.length, from)
      tail = Buffer.concat([head, tail])
      start = from
      const lines = tail.toString('utf8').split('\n')
      const answer = found(start === 0 ? lines : lines.slice(1), start === 0)
      if (start === 0 || answer !== undefined) return answer
    }
  } finally {
    await fh.close()
  }
}

const readBack = (file: string, n: number): Promise<TurnsReadBack | undefined> =>
  readFromTheEnd(file, (lines, wholeFile) => {
    const read = lastTurnsOfLines(lines, n)
    return wholeFile || read.started > n ? read : undefined
  })

export async function transcriptTurns(file: string, n: number): Promise<TalkTurn[]> {
  return (await readBack(file, n))?.turns ?? []
}

export async function transcriptTurnsInOrder(file: string, n: number): Promise<TurnInOrder[]> {
  return (await readBack(file, n))?.inOrder ?? []
}

function modelThatWrote(obj: TranscriptRecord | null): string | undefined {
  const model = obj?.type === 'assistant' && obj.isSidechain !== true && obj.message?.model
  return typeof model === 'string' && model !== '<synthetic>' ? model : undefined
}

const ranOnTheFamily = (family: string, model: string | undefined): boolean =>
  !!model && shortModelName(agent.id, model) === shortModelName(agent.id, family)

// CC§3
const modelToldToTheAgent = (obj: TranscriptRecord | null): string | undefined =>
  obj?.attachment?.type === 'model' ? obj.attachment.identity?.modelId : undefined

export const modelNamedIn = (obj: TranscriptRecord | null): string | undefined =>
  modelThatWrote(obj) ?? modelToldToTheAgent(obj)

const MAY_TELL = new RegExp(MAY_TELL_THE_MODEL)
const HOLDS_A_TOOL_RESULT = '"type":"tool_result"'
const IS_A_REPLY = '"type":"assistant"'

// CC§3
const aSkillNamesTheModelOfItsTurn = (obj: TranscriptRecord): boolean =>
  obj.attachment?.type === 'command_permissions' && !!obj.attachment.model

// CC§3 CC§13
const opensATurn = (obj: TranscriptRecord): boolean =>
  aPromptOfTheMainThread(obj) && !compactionSummary(obj) && (!obj.isMeta || !!obj.turnOrigin)

// CC§2
function opensATurnClaudeAnswers(obj: TranscriptRecord): boolean {
  const text = messageText(obj.message?.content) ?? ''
  const printedByClaude =
    INTERRUPT_TEXTS.has(text) || OF_A_BUILT_IN_COMMAND.test(text) || commandEcho(obj, text)
  return opensATurn(obj) && !printedByClaude
}

// CC§3
export function modelOutsideSkillTurns(file: string): Promise<string | undefined> {
  return readFromTheEnd(file, (lines, wholeFile) => {
    let model: string | undefined
    let beforeTheSkillInItsTurn = false
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]!
      if (!MAY_TELL.test(line) || line.includes(HOLDS_A_TOOL_RESULT)) continue
      if (model && line.includes(IS_A_REPLY)) continue
      const obj = parseRecord(line)
      if (!obj || obj.isSidechain === true) continue
      if (aSkillNamesTheModelOfItsTurn(obj)) {
        model = undefined
        beforeTheSkillInItsTurn = true
      } else if (opensATurn(obj)) {
        if (model) return model
        beforeTheSkillInItsTurn = false
      } else {
        model ??= beforeTheSkillInItsTurn ? modelNamedIn(obj) : modelThatWrote(obj)
      }
    }
    return wholeFile ? model : undefined
  })
}

// CC§2
export function findTranscript(projectsRoot: string, sessionId: string): string | null {
  let buckets: string[]
  try {
    buckets = fs.readdirSync(projectsRoot)
  } catch {
    return null
  }
  const hits = buckets
    .map((b) => path.join(projectsRoot, b, sessionId + '.jsonl'))
    .filter((file) => fs.existsSync(file))
  if (hits.length < 2) return hits[0] ?? null
  return hits
    .map((file) => ({ file, mtime: fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? -1 }))
    .reduce((a, b) => (b.mtime > a.mtime ? b : a)).file
}

interface ShellActivity {
  seen: Map<number, number>
  spentMs: number
  outputBytes: number
  printed: boolean
  at: number
  quiet: boolean
  quietSince?: number
  worked: boolean
  listened: boolean
  programStartsSeenAt: number[]
  broughtBackByProgramStarts: boolean
}

const startsProgramsLikeAJob = (activity: ShellActivity): boolean =>
  activity.programStartsSeenAt.length >= PROGRAM_STARTS_SEEN_BY_A_JOB

const quietFor = (activity: ShellActivity | undefined): number =>
  activity?.quietSince === undefined ? 0 : activity.at - activity.quietSince

const onlyWaits = (activity: ShellActivity | undefined): boolean =>
  quietFor(activity) >= ONLY_WAITS_AFTER_MS

const quietMsOf = (activity: ShellActivity | undefined): number | undefined =>
  activity?.quietSince === undefined ? undefined : wholeMinutes(quietFor(activity))

const serverAtRestBeforeThisRun = (t: Tracked, taskId: string): boolean =>
  t.atRestBeforeThisRun.some((item) => item.id === taskId && item.kind === 'server')

// CC§2
const cameBeforeTheStop = (at: number, stoppedAt: number | undefined): boolean =>
  stoppedAt !== undefined && at <= stoppedAt

// CC§2
const cameAfterTheStop = (at: number, stoppedAt: number | undefined): boolean =>
  stoppedAt !== undefined && at >= stoppedAt + STOP_TIME_IS_IN_WHOLE_SECONDS_MS

interface KeptStop {
  at: number
  itsMachineSaysAt?: number
  failed?: string
  itsTurn?: TalkTurn
}

interface Tracked {
  info: SessionInfo
  compacting?: false | 'auto' | 'manual'
  idleCompaction?: boolean
  launchCwd: string
  lastPromptsPermissionMode?: string
  readOffset: number
  tailBuf: Buffer[]
  titles: TitleSources
  touched: ClaudeTouchedFiles
  real: RealFiles
  liveWrites: number
  parsePromise?: Promise<void>
  parseAgain: boolean
  statusSeq: number
  caughtUp: boolean
  jsonlListener?: () => void
  sidecarTitle: string | null
  meter: UsageMeter
  subagentFiles: Map<string, SubagentFile>
  subagentScanMs: number
  helpersTakenOffTheRow: BackgroundItem[]
  ledger: BackgroundLedger
  teammateActiveMs: number
  lastBgActivityTs: number
  lastMainActivityTs: number
  lastTalkAt: number
  lastStopAt?: number
  lastStopPromptId?: string
  bindMs: number
  historyBeforeMs: number
  resetMs: number
  reported: ReportedTask[]
  reportedAt: number
  leftSinceTheLastList: TranscriptLeft[]
  leftWithNoTranscriptYet: string[]
  sessionsThisClaudeLeft: string[]
  atRestBeforeThisRun: ItemAtRest[]
  wakeups: BackgroundItem[]
  openTools: Map<string, ToolCall & { main: boolean }>
  notedOnceItRan: Map<string, (result: ToolResultBlock, record: TranscriptRecord) => void>
  procs: TaskProcs | null
  shellActivity: Map<string, ShellActivity>
  procsAt: number
  couldLookAt: number
  restedWhileItCouldNotLook: boolean
  procsPromise?: Promise<void>
  toolShellsOnMachine: string[]
  machineAnsweredAt: number
  lastInterruptTs: number
  promptIdsRead: string[]
  latestTurnReadBeganAt: number
  escEndedEveryTurnRead: boolean
  aLineCameDuringTheTurn: boolean
  itsMachineSaysItWasAskedAt?: number
  lastPromptReadAt: number
  stoppedByItsHook?: { promptId: string; statusSeq: number }
  levelsShown: LevelSet[]
  levelTyped?: LevelSet
  rootPinAwaitingCatchup: boolean
  turns: TurnLog
  replyDone: boolean
  endingTurn?: {
    turn: TalkTurn
    endsWithTheNext: boolean
    itsMachineSaysItStoppedAt?: number
    stopsOfTheNext: KeptStop[]
    deadline: ReturnType<typeof setTimeout>
  }
  stopsBeingRead: KeptStop[]
  movesToAnotherRoom: number
  stopsBeforeTheirLines: KeptStop[]
  theLastTurnToEndStoppedAt?: number
  lastTurnError?: string
  promptSinceLastStop: boolean
  openWhenTheNextPromptCame?: TalkTurn
  turnStoppedWithEsc?: TalkTurn
  promptedSinceBind: boolean
  fresh: boolean
  historyTurnAwaitsItsStop: boolean
  historyTurnEnded?: TalkTurn
  stoppedBeforeTheLatestPrompt?: TalkTurn
  openAtTheCatchUpAndEndedAsHistory?: TalkTurn
  linesMayGoOnWithTheTurnOpenAtTheCatchUp: boolean
  aStopIsComingForTheTurnOpenAtTheCatchUp: boolean
  turnsAfterTheTurnReadAsHistoryTheNextStopEnds?: number
  inode?: number
  swept?: boolean
  relocatedCwd?: string
  lastWorktreeStateInBatch?: string
  landTimer?: ReturnType<typeof setTimeout>
  remote?: RemoteTab
  ranWithoutKoloft?: true
  startedBeforeThisRun?: boolean
  subagentTimer?: ReturnType<typeof setInterval>
}

export class SessionTracker extends EventEmitter<{
  update: [SessionInfo[]]
  relocated: [{ tabId: string; dir: string; backendId: BackendId }]
  'tool-done': [ToolCall & { tabId: string }]
  did: [{ tabId: string; what: string }]
  'browser-ask': [{ tabId: string }]
  'waits-no-more': [{ tabId: string }]
  'command-output': [CommandOutput & { tabId: string }]
  'command-ran-locally-or-unknown': [{ tabId: string }]
  'turn-ended': [
    { tabId: string; turn: TalkTurn; lastReply?: string; endedAfterTheNextBegan?: boolean }
  ]
}> {
  private tracked = new Map<string, Tracked>()
  ranOnOf: (sessionId: string) => RanOn | undefined = () => undefined
  private pendingPicked = new Map<string, { account: string; kind: AccountKind }>()
  private ownPicks = new Map<string, OwnPick>()
  private emitTimer?: ReturnType<typeof setTimeout>
  private lastEmitMs = 0

  constructor(private runtime: SessionRuntime) {
    super()
    runtime.on('status', ({ tabId, next }) => this.statusChanged(tabId, next))
    runtime.on('turn-over', ({ tabId }) => {
      if (this.tracked.has(tabId)) this.updateSoon()
    })
  }

  pidOf?: (tabId: string) => number | undefined
  inspect = async (
    rootPid: number,
    isOurs: (output: string) => boolean,
    roundMs?: number
  ): Promise<TaskProcs | null> =>
    inspectTaskProcs(
      await (roundMs ? sharedProcessTable.eachRound(roundMs) : sharedProcessTable.fresh()),
      rootPid,
      isOurs
    )
  leftBehind?: (sessionId: string) => boolean
  dialogJustClosed?: (tabId: string) => boolean
  atRestBeforeThisRun?: (sessionId: string) => ItemAtRest[] | undefined
  machineTmp?: (host: string) => MachineTmp | undefined
  realFilesOn?: RealFilesOnMachine

  private realFilesOf(tabId: string, remote: RemoteTab | undefined): RealFiles {
    const real: RealFiles = remote
      ? new RealFiles(
          (files) => this.realFilesOn!(remote.host, files),
          () => found(),
          MACHINE_ASKS_AT_MOST_EVERY_MS
        )
      : new RealFiles(realFilesHere, () => found())
    const found = (): void => {
      const t = this.tracked.get(tabId)
      if (t?.real === real) this.recompute(t)
    }
    return real
  }

  track(tabId: string, cwd: string, remote?: RemoteTab): void {
    const prev = this.tracked.get(tabId)
    if (prev) this.cleanup(prev)

    const info: SessionInfo = {
      tabId,
      sessionId: '',
      title: PLACEHOLDER_SESSION_TITLE,
      cwd,
      treeRoot: cwd,
      jsonlPath: null,
      files: [],
      alive: true,
      updatedAt: Date.now()
    }
    if (remote) info.remote = { host: remote.host }
    info.ownPick = this.ownPicks.get(tabId)
    const pendingPick = this.pendingPicked.get(tabId)
    if (pendingPick) {
      info.pickedAccount = pendingPick.account
      info.pickedAccountKind = pendingPick.kind
      this.pendingPicked.delete(tabId)
    }
    const t: Tracked = {
      info,
      launchCwd: remote ? cwd : realpathSafe(cwd),
      readOffset: 0,
      tailBuf: [],
      titles: new TitleSources(),
      touched: new ClaudeTouchedFiles(),
      real: this.realFilesOf(tabId, remote),
      liveWrites: 0,
      sidecarTitle: null,
      parseAgain: false,
      statusSeq: 0,
      caughtUp: false,
      meter: new UsageMeter(),
      subagentFiles: new Map(),
      subagentScanMs: 0,
      helpersTakenOffTheRow: [],
      ledger: new BackgroundLedger(),
      teammateActiveMs: 0,
      lastBgActivityTs: 0,
      lastMainActivityTs: 0,
      lastTalkAt: 0,
      bindMs: Date.now(),
      historyBeforeMs: Date.now(),
      resetMs: Date.now(),
      reported: [],
      reportedAt: 0,
      leftSinceTheLastList: [],
      leftWithNoTranscriptYet: [],
      sessionsThisClaudeLeft: [],
      atRestBeforeThisRun: [],
      wakeups: [],
      openTools: new Map(),
      notedOnceItRan: new Map(),
      procs: null,
      shellActivity: new Map(),
      procsAt: 0,
      couldLookAt: 0,
      restedWhileItCouldNotLook: false,
      toolShellsOnMachine: [],
      machineAnsweredAt: 0,
      lastInterruptTs: 0,
      promptIdsRead: [],
      latestTurnReadBeganAt: 0,
      escEndedEveryTurnRead: false,
      aLineCameDuringTheTurn: false,
      lastPromptReadAt: 0,
      levelsShown: [],
      rootPinAwaitingCatchup: false,
      turns: new TurnLog(),
      replyDone: false,
      stopsBeingRead: [],
      movesToAnotherRoom: 0,
      stopsBeforeTheirLines: [],
      promptSinceLastStop: false,
      promptedSinceBind: false,
      fresh: false,
      historyTurnAwaitsItsStop: false,
      linesMayGoOnWithTheTurnOpenAtTheCatchUp: false,
      aStopIsComingForTheTurnOpenAtTheCatchUp: false,
      remote
    }
    this.tracked.set(tabId, t)
    this.updateSoon()
    // ADR-0025
    if (!remote) this.resolveWorktree(t)
  }

  itRanWithoutKoloft(tabId: string): void {
    const t = this.tracked.get(tabId)
    if (t) t.ranWithoutKoloft = true
  }

  itsStartIsFromBeforeThisRun(tabId: string): void {
    const t = this.tracked.get(tabId)
    if (t) t.startedBeforeThisRun = true
  }

  private isInItsFirstTurn(t: Tracked): boolean {
    return t.fresh && !t.startedBeforeThisRun && (!!t.remote || t.turns.holdsOneTurn())
  }

  setAlive(tabId: string, alive: boolean): void {
    if (!alive) {
      this.pendingPicked.delete(tabId)
      this.ownPicks.delete(tabId)
    }
    const t = this.tracked.get(tabId)
    if (t) {
      if (!alive) this.stopFollowing(t)
      t.info.alive = alive
      t.info.updatedAt = Date.now()
      this.updateSoon()
    }
  }

  noteWhenItStopped(tabId: string, atSeconds: unknown, promptId?: string): void {
    const t = this.tracked.get(tabId)
    if (!t) return
    t.lastStopPromptId = promptId
    if (typeof atSeconds === 'number') t.lastStopAt = atSeconds * 1000
  }

  noteWhenItWasAsked(tabId: string, atSeconds: unknown): void {
    const t = this.tracked.get(tabId)
    if (t) t.itsMachineSaysItWasAskedAt = Number(atSeconds) * 1000
  }

  receive(tabId: string, event: SessionEvent): void {
    // CC§14
    if (event.type === 'notify' && this.dialogJustClosed?.(tabId)) return
    const t = this.tracked.get(tabId)
    if (event.type === 'compacting' || event.type === 'compacted') {
      if (t) this.compaction(t, event)
      return
    }
    if (t && turnOf(event)) {
      t.compacting = false
      t.idleCompaction = false
      if (event.type === 'stop') this.asksInTheBrowser(tabId)
    }
    if (event.type === 'prompt' && t) {
      // CC§2
      const itsOwnRecordWasReadFirst = t.lastPromptReadAt >= (t.itsMachineSaysItWasAskedAt ?? NaN)
      t.aLineCameDuringTheTurn = !this.runtime.turnOver(tabId) && !itsOwnRecordWasReadFirst
      if (!t.promptSinceLastStop) t.openWhenTheNextPromptCame = t.turns.open()
      t.promptSinceLastStop = true
      t.promptedSinceBind = true
      t.lastTurnError = undefined
      if (t.caughtUp) t.historyTurnAwaitsItsStop = false
    }
    const endsATurnReadAsHistory = t?.turnsAfterTheTurnReadAsHistoryTheNextStopEnds !== undefined
    if (event.type === 'stop') {
      const hasAPromptOfItsOwn = !!t?.promptSinceLastStop
      const openWhenItsPromptCame = t?.openWhenTheNextPromptCame
      if (t) {
        t.promptSinceLastStop = false
        t.openWhenTheNextPromptCame = undefined
        if (event.failed !== undefined)
          t.lastTurnError =
            (t.turns.open()?.cutShort === 'failed' ? t.turns.open()?.error : undefined) ||
            event.failed
        else t.lastTurnError = undefined
      }
      void this.endTurn(
        tabId,
        hasAPromptOfItsOwn,
        openWhenItsPromptCame,
        t?.lastStopPromptId,
        t?.lastStopAt,
        event.failed
      )
    }
    const turn = turnOf(event)
    if (turn === 'working' || turn === 'approval') this.recordHookTurn(tabId, turn)
    // CC§8
    else if (turn) {
      const failed =
        event.type === 'stop'
          ? event.failed !== undefined
            ? (t?.lastTurnError ?? event.failed)
            : undefined
          : t?.lastTurnError
      const stop = event.type === 'stop' ? event : undefined
      const stoppedPromptId = stop && !endsATurnReadAsHistory ? t?.lastStopPromptId : undefined
      void this.reportTurnEnd(tabId, stop?.reported, failed, stoppedPromptId)
    }
  }

  // CC§1
  private compaction(
    t: Tracked,
    event: Extract<SessionEvent, { type: 'compacting' | 'compacted' }>
  ): void {
    const tabId = t.info.tabId
    if (event.type === 'compacting') {
      t.idleCompaction = event.trigger === 'auto' && this.runtime.turnOver(tabId)
      if (t.idleCompaction) return
      t.lastTurnError = undefined
    } else if (!t.compacting) return
    t.compacting = event.type === 'compacting' && (event.trigger ?? 'auto')
    if (t.stoppedByItsHook?.statusSeq === t.statusSeq) t.stoppedByItsHook.statusSeq++
    t.statusSeq++
    this.runtime.recordCompaction(tabId, event)
  }

  takeIdleCompaction(tabId: string): boolean {
    const t = this.tracked.get(tabId)
    if (!t?.idleCompaction) return false
    t.idleCompaction = false
    return true
  }

  asksInTheBrowser(tabId: string, question?: string): void {
    const t = this.tracked.get(tabId)
    if (!t || t.info.asksInTheBrowser === question) return
    t.info.asksInTheBrowser = question
    this.updateSoon()
    this.emit('browser-ask', { tabId })
  }

  // CC§14
  dialogAnswered(tabId: string): void {
    if (this.runtime.turn(tabId) !== 'working') this.recordHookTurn(tabId, 'working')
  }

  // CC§8
  setSessionCrons(tabId: string, crons: unknown[]): void {
    const wakeups = wakeupItems(crons)
    this.runtime.setWakeupPending(tabId, crons.length > 0)
    const t = this.tracked.get(tabId)
    if (!t) return
    const before = new Set(t.wakeups.map((w) => w.id))
    t.wakeups = wakeups
    const others = (t.info.background ?? []).filter((item) => !before.has(item.id))
    this.setBackgroundItems(t, [...others, ...wakeups])
  }

  setStatus(tabId: string, status: SessionStatus): void {
    this.recordHookTurn(tabId, status === 'working' || status === 'approval' ? status : 'ended')
  }

  private recordHookTurn(tabId: string, turn: Turn): void {
    const t = this.tracked.get(tabId)
    if (!t) return
    t.statusSeq++
    this.applyStatus(t, turn)
  }

  private applyStatus(t: Tracked, turn: Turn, heldByBackground = false, failed?: string): void {
    if (this.tracked.get(t.info.tabId) !== t) return
    if (t.compacting && turn === 'working') return
    t.compacting = false
    this.runtime.recordTurn(t.info.tabId, turn, heldByBackground, failed)
  }

  private statusChanged(tabId: string, status: SessionStatus): void {
    const t = this.tracked.get(tabId)
    if (!t) return
    const waitsNoMore = t.info.status === 'approval' && status !== 'approval'
    t.info.status = status
    t.info.updatedAt = Date.now()
    this.updateSoon()
    if (waitsNoMore) this.emit('waits-no-more', { tabId })
  }

  // CC§8
  private isTaskOutputOfItsClaude(t: Tracked): (output: string) => boolean {
    const nowInAnotherTab = new Set(
      [...this.tracked.values()].filter((o) => o !== t).map((o) => o.info.sessionId)
    )
    const left = t.sessionsThisClaudeLeft.filter((id) => !nowInAnotherTab.has(id))
    const its = [t.info.sessionId, ...left].map((id) => isTaskOutputOf(id, t.reported))
    return (output) => its.some((isOurs) => isOurs(output))
  }

  async workStillRunning(tabId: string): Promise<boolean> {
    const t = this.tracked.get(tabId)
    if (!t) return false
    if (this.leftBehind?.(t.info.sessionId)) return true
    if (t.remote) {
      const works = t.toolShellsOnMachine.length > 0 || aHelperWorks(t)
      if (works && t.machineAnsweredAt && !machineAnswerIsTrusted(t, Date.now()))
        throw new Error(`Koloft cannot reach ${t.remote.host}`)
      return works
    }
    if (aHelperWorks(t)) return true
    const root = this.pidOf?.(tabId)
    const sessionId = t.info.sessionId
    if (!root || !sessionId) return true
    const procs = await this.inspect(root, this.isTaskOutputOfItsClaude(t))
    return !procs || procs.shells.size > 0
  }

  // CC§8
  private async showOnlyHelpersAtWork(t: Tracked): Promise<void> {
    const { tabId } = t.info
    const isAHelper = ({ id, kind }: BackgroundItem): boolean =>
      kind === 'agent' &&
      t.reported.some((x) => x.id === id && TYPES_THAT_WRITE_HELPER_TRANSCRIPTS.has(x.type))
    if (!t.info.background?.some(isAHelper) && !t.helpersTakenOffTheRow.length) return
    const works = await this.workStillRunning(tabId).catch(() => true)
    if (this.tracked.get(tabId) !== t || t.info.status !== 'approval') return
    const items = t.info.background ?? []
    const helpers = [...items, ...t.helpersTakenOffTheRow].filter(isAHelper)
    t.helpersTakenOffTheRow = works ? [] : helpers
    this.setBackgroundItems(t, [
      ...(works ? helpers : []),
      ...items.filter((item) => !isAHelper(item))
    ])
  }

  // CC§2
  async reportTurnEnd(
    tabId: string,
    list?: ReportedTask[],
    failed?: string,
    stoppedPromptId = ''
  ): Promise<void> {
    const t = this.tracked.get(tabId)
    if (!t) return
    const seq = t.statusSeq
    const takeTheList = (): void => {
      if (list === undefined) return
      t.reportedAt = Date.now()
      t.reported = [...list]
      t.ledger.noteStillAtWork(list.map((task) => task.id))
    }
    takeTheList()
    try {
      await this.parse(t)
    } catch {}
    if (this.tracked.get(tabId) !== t || t.statusSeq !== seq) return
    if (list !== undefined) {
      takeTheList()
      t.leftSinceTheLastList = []
      t.leftWithNoTranscriptYet = []
      this.rememberWhatItWasToldToCheckBeforeThisRun(t)
      await this.refreshProcs(t, true)
      if (this.tracked.get(tabId) !== t || t.statusSeq !== seq) return
    }
    if (this.aTurnBeganAfterTheStopOf(t, stoppedPromptId)) {
      this.judgeReported(t)
      this.applyStatus(t, 'working')
      return
    }
    const open = t.turns.open()
    const parsedError = open?.cutShort === 'failed' ? open.error : undefined
    const turnFailed =
      failed !== undefined
        ? parsedError || t.lastTurnError || failed
        : open?.cutShort === 'failed'
          ? (open.error ?? '')
          : t.lastTurnError
    if (turnFailed !== undefined) t.lastTurnError = turnFailed
    this.applyStatus(t, 'ended', this.judgeReported(t), turnFailed)
  }

  private markStopFailed(turn: TalkTurn, failed: string | undefined): void {
    if (failed === undefined) return
    turn.cutShort = 'failed'
    const err = turn.error || failed
    if (err) turn.error = err
  }

  // CC§2 CC§21
  private async endTurn(
    tabId: string,
    hasAPromptOfItsOwn: boolean,
    openWhenItsPromptCame: TalkTurn | undefined,
    promptId: string | undefined,
    itsMachineSaysAt: number | undefined,
    failed?: string
  ): Promise<void> {
    const t = this.tracked.get(tabId)
    if (!t) return
    const turnsAfterIt = t.turnsAfterTheTurnReadAsHistoryTheNextStopEnds
    t.turnsAfterTheTurnReadAsHistoryTheNextStopEnds = undefined
    const sessionItCameFor = t.info.sessionId
    const stop = { at: Date.now(), itsMachineSaysAt, failed }
    if (turnsAfterIt === undefined) t.stopsBeingRead.push(stop)
    await this.parse(t).catch(() => {})
    if (this.tracked.get(tabId) !== t) return
    if (turnsAfterIt === undefined && !t.stopsBeingRead.includes(stop)) return
    t.stopsBeingRead = t.stopsBeingRead.filter((s) => s !== stop)
    const itsSessionIsStillBound = t.info.sessionId === sessionItCameFor
    if (turnsAfterIt !== undefined) {
      if (turnsAfterIt === 0) t.historyTurnAwaitsItsStop = false
      const readAsHistory = itsSessionIsStillBound && t.turns.withTurnsAfterIt(turnsAfterIt)
      if (!readAsHistory) return
      if (readAsHistory === t.openAtTheCatchUpAndEndedAsHistory)
        this.forgetTheTurnOpenAtTheCatchUp(t)
      this.markStopFailed(readAsHistory, failed)
      t.turns.end(readAsHistory)
      return this.emitTurnEnded(t, readAsHistory, false)
    }
    const turn = itsSessionIsStillBound
      ? this.turnItsStopEnds(t, openWhenItsPromptCame, promptId)
      : undefined
    const itsTurnWasCaughtUpAsHistory = t.historyTurnAwaitsItsStop
    t.historyTurnAwaitsItsStop = false
    const itsOwnStopCameAlready = t.stopsBeforeTheirLines.some((s) => s.itsTurn === turn)
    const waiting = turn && this.waitForTheLastWordsOf(t, turn)
    if (t.remote && hasAPromptOfItsOwn && turn?.reply && waiting) {
      waiting.stopsOfTheNext.push(stop)
      this.endOpenTurn(t, turn, itsMachineSaysAt, true)
    } else if (
      turn &&
      !itsOwnStopCameAlready &&
      (failed !== undefined || !this.itsWordsMayStillBeOnTheirWay(t, turn))
    ) {
      this.markStopFailed(turn, failed)
      this.endOpenTurn(t, turn, itsMachineSaysAt, hasAPromptOfItsOwn)
    } else if (turn && !itsOwnStopCameAlready) {
      t.stopsBeforeTheirLines.push({ ...stop, itsTurn: turn })
    } else if (
      t.remote &&
      itsSessionIsStillBound &&
      hasAPromptOfItsOwn &&
      !itsTurnWasCaughtUpAsHistory
    ) {
      t.stopsBeforeTheirLines.push(stop)
    } else if (failed !== undefined) {
      this.emitAFailureWithNoTurn(tabId, failed, false)
    }
  }

  private emitAFailureWithNoTurn(
    tabId: string,
    failed: string,
    endedAfterTheNextBegan: boolean
  ): void {
    this.emit('turn-ended', {
      tabId,
      turn: {
        said: [],
        reply: '',
        at: Date.now(),
        cutShort: 'failed',
        ...(failed && { error: failed })
      },
      ...(endedAfterTheNextBegan && { endedAfterTheNextBegan })
    })
  }

  theNextStopEndsATurnReadAsHistory(tabId: string, turnsAfterIt: number | undefined): void {
    const t = this.tracked.get(tabId)
    if (t) t.turnsAfterTheTurnReadAsHistoryTheNextStopEnds = turnsAfterIt
  }

  theTurnOpenAtTheCatchUpGoesOn(tabId: string): void {
    const t = this.tracked.get(tabId)
    if (!t) return
    t.aStopIsComingForTheTurnOpenAtTheCatchUp = true
    if (t.caughtUp) this.reopenTheTurnAStopIsComingFor(t)
  }

  // CC§2
  async anotherTurnIsOnDiskAfter(
    tabId: string,
    stoppedPromptId = ''
  ): Promise<boolean | undefined> {
    const t = this.tracked.get(tabId)
    if (!t) return undefined
    const seq = t.statusSeq
    await this.parse(t).catch(() => {})
    const nothingNewerSaidSo = this.tracked.get(tabId) === t && t.statusSeq === seq
    return nothingNewerSaidSo ? this.readLinesOfATurnAfter(t, stoppedPromptId) : undefined
  }

  private reopenTheTurnAStopIsComingFor(t: Tracked): void {
    const turn = t.openAtTheCatchUpAndEndedAsHistory
    if (turn && (t.turns.reopen(turn) || t.turns.open() === turn))
      t.historyTurnAwaitsItsStop = false
  }

  private forgetTheTurnOpenAtTheCatchUp(t: Tracked): void {
    t.openAtTheCatchUpAndEndedAsHistory = undefined
    t.linesMayGoOnWithTheTurnOpenAtTheCatchUp = false
  }

  private linesAfterTheCatchUpGoOnWithItsOpenTurn(t: Tracked, piece: TurnPiece): void {
    const turn = t.openAtTheCatchUpAndEndedAsHistory
    if (!turn || !t.linesMayGoOnWithTheTurnOpenAtTheCatchUp) return
    if (piece === 'tool' || piece.midTurn || piece.line.who === 'assistant') t.turns.reopen(turn)
    else this.forgetTheTurnOpenAtTheCatchUp(t)
  }

  private theTurnOpenAtTheCatchUpEndedOnDisk(t: Tracked): void {
    t.linesMayGoOnWithTheTurnOpenAtTheCatchUp = false
    const turn = t.openAtTheCatchUpAndEndedAsHistory
    if (turn && !t.aStopIsComingForTheTurnOpenAtTheCatchUp && t.turns.open() === turn)
      t.turns.end(turn)
  }

  // CC§2
  private endTheTurnsItLeaves(t: Tracked, file: string, itsRoomGoesAlong: boolean): void {
    if (!t.caughtUp) return
    const waiting = t.endingTurn
    const stops = [
      ...(waiting ? [{}, ...waiting.stopsOfTheNext] : []),
      ...(this.aStopAwaitsItsLines(t) ? t.stopsBeforeTheirLines : []),
      ...t.stopsBeingRead
    ]
    t.stopsBeingRead = []
    if (!stops.length) return
    const left: TurnsLeft = {
      file,
      offset: t.readOffset,
      tail: t.tailBuf,
      read: {
        log: t.turns,
        started: 0,
        replyDone: t.replyDone,
        stoppedWithEsc: t.turnStoppedWithEsc
      },
      stops
    }
    let lines: string[] = []
    try {
      lines = readAppendedLinesNow(file, left)
    } catch {}
    this.readOnInWhatItLeft(t, left, lines)
    this.endTheReplyItLeft(t, left, t.promptSinceLastStop)
    if (itsRoomGoesAlong) void this.waitForTheRepliesItLeft(t, left)
    else this.tellOfTheFailuresItLeft(t, left)
  }

  private readOnInWhatItLeft(t: Tracked, left: TurnsLeft, lines: string[]): void {
    const { read } = left
    for (const line of lines) {
      const before = read.log.open()
      readTurnLine(read, line)
      if (before !== read.log.open()) this.endATurnItLeft(t, left, before, true)
    }
  }

  private endTheReplyItLeft(t: Tracked, left: TurnsLeft, theNextBegan: boolean): void {
    const { read } = left
    const open = read.log.open()
    if (read.replyDone || (open && open === read.ended))
      this.endATurnItLeft(t, left, open, theNextBegan)
  }

  private async waitForTheRepliesItLeft(t: Tracked, left: TurnsLeft): Promise<void> {
    const { movesToAnotherRoom } = t
    const isStillItsOwn = (): boolean =>
      this.tracked.get(t.info.tabId) === t &&
      t.movesToAnotherRoom === movesToAnotherRoom &&
      ![...this.tracked.values()].some((other) => other.info.jsonlPath === left.file)
    let grewAt = Date.now()
    const lastLookAt = grewAt + A_STOP_WAITS_FOR_ITS_LINES_AT_MOST_MS
    while (left.stops.length && Date.now() < lastLookAt) {
      await sleep(A_REPLY_LEFT_BEHIND_IS_LOOKED_FOR_EVERY_MS)
      const readUpTo = left.offset
      const st = await this.statSafe(left.file)
      const lines = st && (await readAppendedLines(left.file, st.size, left))
      if (!isStillItsOwn()) return
      this.readOnInWhatItLeft(t, left, lines ?? [])
      if (left.offset !== readUpTo) {
        grewAt = Date.now()
        continue
      }
      this.endTheReplyItLeft(t, left, true)
      if (Date.now() - grewAt < TURN_TEXT_WAIT_MS) continue
      this.endATurnItLeft(t, left, left.read.log.open(), true)
      if (!t.remote) break
    }
    this.endATurnItLeft(t, left, left.read.log.open(), true)
    this.tellOfTheFailuresItLeft(t, left)
  }

  private tellOfTheFailuresItLeft(t: Tracked, { stops }: TurnsLeft): void {
    for (const { failed } of stops.splice(0))
      if (failed !== undefined) this.emitAFailureWithNoTurn(t.info.tabId, failed, true)
  }

  private endATurnItLeft(
    t: Tracked,
    { read, stops }: TurnsLeft,
    turn: TalkTurn | undefined,
    theNextBegan: boolean
  ): void {
    if (!turn || turn === read.stoppedWithEsc || !stops.length) return
    if (!read.log.end(turn) && turn !== read.ended) return
    this.markStopFailed(turn, stops.shift()?.failed)
    this.emitTurnEnded(t, turn, theNextBegan, read.log)
  }

  private emitTurnEnded(
    t: Tracked,
    turn: TalkTurn,
    endedAfterTheNextBegan: boolean,
    log = t.turns
  ): void {
    if (saidNothing(turn)) return
    const lastReply = log.lastReply(turn)
    this.emit('turn-ended', {
      tabId: t.info.tabId,
      turn: { ...turn, said: [...turn.said] },
      ...(lastReply !== turn.reply && { lastReply }),
      ...(endedAfterTheNextBegan && { endedAfterTheNextBegan })
    })
  }

  private itsWordsMayStillBeOnTheirWay(t: Tracked, turn: TalkTurn): boolean {
    return !!t.remote && saidNothing(turn)
  }

  private turnItsStopEnds(
    t: Tracked,
    openWhenItsPromptCame: TalkTurn | undefined,
    promptId: string | undefined
  ): TalkTurn | undefined {
    const tookItsPrompt = promptId ? t.turns.unendedThatTook(promptId) : undefined
    if (tookItsPrompt) return tookItsPrompt
    const openWhenTheNextCame = t.promptSinceLastStop ? t.openWhenTheNextPromptCame : undefined
    const itsOwn =
      openWhenTheNextCame !== openWhenItsPromptCame &&
      openWhenTheNextCame !== t.turnStoppedWithEsc &&
      t.turns.holdsUnended(openWhenTheNextCame)
    return itsOwn ? openWhenTheNextCame : t.turns.open()
  }

  private waitForTheLastWordsOf(t: Tracked, turn: TalkTurn): Tracked['endingTurn'] {
    return t.endingTurn?.turn === turn ? t.endingTurn : undefined
  }

  private theNextTurnsWordsJoinTheWaitingOne(t: Tracked, line: SaidLine): void {
    const waiting = t.endingTurn
    if (!waiting || waiting.turn !== t.turns.open() || line.who !== 'assistant') return
    if (!cameAfterTheStop(line.at, waiting.itsMachineSaysItStoppedAt)) return
    const itsStop = waiting.stopsOfTheNext.shift()
    if (!itsStop) return
    waiting.itsMachineSaysItStoppedAt = itsStop.itsMachineSaysAt
    this.markStopFailed(waiting.turn, itsStop.failed)
  }

  private endOpenTurn(
    t: Tracked,
    turn: TalkTurn,
    itsMachineSaysItStoppedAt: number | undefined,
    theStopHasAPromptOfItsOwn = false
  ): void {
    if (t.replyDone || turn !== t.turns.open()) return this.finishTurn(t, turn)
    const waiting = this.waitForTheLastWordsOf(t, turn)
    const theNextStoppedToo = theStopHasAPromptOfItsOwn && !!waiting
    clearTimeout(t.endingTurn?.deadline)
    t.endingTurn = {
      turn,
      endsWithTheNext: theNextStoppedToo || turn === t.turnStoppedWithEsc,
      itsMachineSaysItStoppedAt: theNextStoppedToo
        ? waiting.itsMachineSaysItStoppedAt
        : itsMachineSaysItStoppedAt,
      stopsOfTheNext: waiting?.stopsOfTheNext ?? [],
      deadline: setTimeout(() => this.finishTurn(t, turn), TURN_TEXT_WAIT_MS)
    }
  }

  private closeTheTurnItsStopEnded(t: Tracked, theNextBegan: boolean): void {
    const open = t.turns.open()
    if (t.endingTurn && !t.remote) this.finishTurn(t, t.endingTurn.turn, theNextBegan)
    else if (open && (t.replyDone || this.itsWordsMayStillBeOnTheirWay(t, open))) {
      const stop = this.takeStopBeforeItsLines(t, open)
      if (stop) {
        this.markStopFailed(open, stop.failed)
        this.finishTurn(t, open)
      }
    }
  }

  private aStopAwaitsItsLines(t: Tracked): boolean {
    const now = Date.now()
    t.stopsBeforeTheirLines = t.stopsBeforeTheirLines.filter((s) =>
      s.itsTurn
        ? t.turns.holdsUnended(s.itsTurn)
        : now - s.at < A_STOP_WAITS_FOR_ITS_LINES_AT_MOST_MS
    )
    return t.stopsBeforeTheirLines.length > 0
  }

  private takeStopBeforeItsLines(t: Tracked, turn: TalkTurn): KeptStop | undefined {
    const kept = t.stopsBeforeTheirLines
    const itsOwn = kept.findIndex((s) => s.itsTurn === turn)
    if (itsOwn >= 0) return kept.splice(itsOwn, 1)[0]
    if (!this.aStopAwaitsItsLines(t) || !(t.fresh || turn.at >= t.bindMs)) return undefined
    const began = turn.said[0]?.at ?? turn.at
    if (cameBeforeTheStop(began, t.theLastTurnToEndStoppedAt)) return undefined
    t.stopsBeforeTheirLines = t.stopsBeforeTheirLines.filter(
      (s) => s.itsTurn || !cameAfterTheStop(began, s.itsMachineSaysAt)
    )
    const oldest = t.stopsBeforeTheirLines.findIndex((s) => !s.itsTurn)
    return oldest >= 0 ? t.stopsBeforeTheirLines.splice(oldest, 1)[0] : undefined
  }

  private finishTurn(t: Tracked, turn: TalkTurn, theNextBegan = false): void {
    const theNextPromptOpensATurnOfItsOwn = !!turn.reply
    const waiting = this.waitForTheLastWordsOf(t, turn)
    const stopsOfTheNext = waiting?.stopsOfTheNext ?? []
    const endedAfterTheNextBegan =
      theNextBegan ||
      stopsOfTheNext.length > 0 ||
      turn !== t.turns.open() ||
      (theNextPromptOpensATurnOfItsOwn &&
        (turn === t.openWhenTheNextPromptCame || t.promptSinceLastStop))
    if (waiting) {
      clearTimeout(waiting.deadline)
      t.endingTurn = undefined
      t.stopsBeforeTheirLines.push(...stopsOfTheNext)
      t.theLastTurnToEndStoppedAt = waiting.itsMachineSaysItStoppedAt
    }
    if (turn.cutShort === 'failed' && !endedAfterTheNextBegan && !t.promptSinceLastStop)
      t.lastTurnError = turn.error ?? t.lastTurnError ?? ''
    if (this.tracked.get(t.info.tabId) === t && t.turns.end(turn))
      this.emitTurnEnded(t, turn, endedAfterTheNextBegan)
  }

  private judgeReported(t: Tracked, holding = true): boolean {
    const now = Date.now()
    const procs = t.procs
    const parked: BackgroundItem[] = []
    const running: BackgroundItem[] = []
    const run = (task: ReportedTask, kind: BackgroundItem['kind'], label: string): void => {
      running.push({ id: task.id, kind, label, state: 'working' })
    }
    const parkWaiter = (
      task: ReportedTask,
      label: string,
      quietMs?: number,
      stoppable = false
    ): void => {
      parked.push({
        id: task.id,
        kind: 'waiter',
        label,
        state: 'waiting',
        quietMs,
        ...(stoppable && { stoppable })
      })
    }
    const parkServer = (task: ReportedTask, label: string, sh?: ShellProc): void => {
      parked.push({
        id: task.id,
        kind: 'server',
        label,
        state: 'waiting',
        ...(sh && { ageMs: wholeMinutes(sh.ageMs), stoppable: true })
      })
    }
    let observed = false
    let trusted = false
    const reportedIds = new Set(t.reported.map((x) => x.id))
    const toolShells = t.remote
      ? machineAnswerIsTrusted(t, now)
        ? t.toolShellsOnMachine
        : []
      : [...(procs?.shells.keys() ?? [])]
    const toolCallInFlight = toolShells.some((id) => !reportedIds.has(id))
    const agentsFresh = now - Math.max(t.lastBgActivityTs, t.reportedAt) < BG_SILENCE_MAX_MS
    const teammatesFresh = now - t.teammateActiveMs < TEAMMATE_QUIET_MS
    let idleTeammates = 0
    for (const task of t.reported) {
      const isMonitor =
        ((task.type === 'shell' || task.type === 'monitor') && t.ledger.isMonitor(task.id)) ||
        (task.type === 'monitor' && task.id.startsWith(MONITOR_SCRIPT_ID_PREFIX))
      if (isMonitor) {
        const label = t.ledger.labelOf(task.id) ?? task.id
        parked.push({ id: task.id, kind: 'monitor', label, state: 'waiting' })
      } else if (task.type === 'shell') {
        const label = t.ledger.labelOf(task.id) ?? task.id
        const kept = this.runtime.wasToldToCheck(t.info.tabId, task.id)
        const sh = procs?.shells.get(task.id)
        const activity = t.shellActivity.get(task.id)
        if (!sh) {
          if (t.ledger.hasEnded(task.id)) continue
          if (serverAtRestBeforeThisRun(t, task.id)) parkServer(task, label)
          else if (kept && !activity?.worked && (procs || t.remote)) parkWaiter(task, label)
          else {
            if (procs) observed = true
            else trusted = true
            run(task, 'command', label)
          }
        } else {
          if (
            sh.listening &&
            activity &&
            (activity.quiet || activity.broughtBackByProgramStarts) &&
            !startsProgramsLikeAJob(activity)
          ) {
            parkServer(task, label, sh)
          } else if (kept && !activity?.worked) {
            parkWaiter(task, label, quietMsOf(activity), true)
          } else {
            observed = true
            running.push({
              id: task.id,
              kind: 'command',
              label,
              state: 'working',
              stoppable: true,
              ...(!kept && onlyWaits(activity) && { quietMs: quietMsOf(activity) })
            })
          }
        }
      } else if (AGENT_TYPES.has(task.type)) {
        // CC§8
        if (agentsFresh || toolCallInFlight) {
          observed = true
          run(task, 'agent', t.ledger.labelOf(task.id) ?? task.type)
        }
      } else if (task.type === 'teammate') {
        if (teammatesFresh || toolCallInFlight) {
          observed = true
          run(task, 'agent', 'teammate')
        } else idleTeammates++
      }
    }
    if (idleTeammates)
      parked.push({
        id: 'teammates',
        kind: 'teammate',
        label: `${idleTeammates} idle`,
        state: 'waiting'
      })
    parked.push(...t.wakeups)
    const unheardMs = Math.min(this.quietMs(t), now - t.couldLookAt)
    const busy = observed || (trusted && unheardMs < BG_SILENCE_MAX_MS)
    this.setBackgroundItems(t, busy && holding ? [...running, ...parked] : parked)
    return busy
  }

  private reportedShellsRunningAJob(t: Tracked): ShellActivity[] {
    return t.reported.flatMap((task) => {
      const activity = t.shellActivity.get(task.id)
      return task.type === 'shell' &&
        !t.ledger.isMonitor(task.id) &&
        t.procs?.shells.has(task.id) &&
        activity &&
        startsProgramsLikeAJob(activity)
        ? [activity]
        : []
    })
  }

  private aWaiterWorksAgain(t: Tracked): boolean {
    return t.reported.some(
      (task) =>
        this.runtime.wasToldToCheck(t.info.tabId, task.id) &&
        !!t.procs?.shells.has(task.id) &&
        !!t.shellActivity.get(task.id)?.worked
    )
  }

  private setBackgroundItems(t: Tracked, items: BackgroundItem[]): void {
    if (this.tracked.get(t.info.tabId) !== t || !this.runtime.setBackground(t.info.tabId, items))
      return
    t.info.background = items.length ? items : undefined
    t.info.updatedAt = Date.now()
    this.updateSoon()
  }

  private async refreshProcs(t: Tracked, force = false): Promise<void> {
    if (t.remote) {
      const now = Date.now()
      if (now - t.procsAt >= MACHINE_ANSWER_TRUSTED_FOR_MS) {
        t.procs = null
        t.shellActivity.clear()
      }
      return
    }
    const observable = (x: ReportedTask): boolean =>
      x.type === 'teammate' || AGENT_TYPES.has(x.type) || x.type === 'shell'
    if (!t.reported.some(observable)) return
    if (t.procsPromise) await t.procsPromise
    if (!force && Date.now() - t.procsAt < PROCS_SCAN_MS) return
    const root = this.pidOf?.(t.info.tabId)
    const sessionId = t.info.sessionId
    if (!root || !sessionId) return
    t.procsPromise = (async () => {
      try {
        const isOurs = this.isTaskOutputOfItsClaude(t)
        const procs = await this.inspect(root, isOurs, force ? undefined : PROCS_SCAN_MS)
        if (this.tracked.get(t.info.tabId) !== t) return
        t.procs = procs
        t.procsAt = procs?.at ?? Date.now()
        if (procs) {
          t.couldLookAt = t.procsAt
          this.sampleShellActivity(t, procs, t.procsAt)
        }
      } finally {
        t.procsPromise = undefined
      }
    })()
    await t.procsPromise
  }

  private sampleShellActivity(t: Tracked, procs: TaskProcs, now: number): void {
    for (const id of t.shellActivity.keys())
      if (!procs.shells.has(id) && !t.reported.some((task) => task.id === id))
        t.shellActivity.delete(id)
    for (const [id, sh] of procs.shells) {
      const prev = t.shellActivity.get(id)
      if (!prev) {
        t.shellActivity.set(id, {
          seen: sh.cpuMsByPid,
          spentMs: 0,
          outputBytes: sh.outputBytes,
          printed: false,
          at: now,
          quiet: serverAtRestBeforeThisRun(t, id),
          worked: false,
          listened: sh.listening,
          programStartsSeenAt: [],
          broughtBackByProgramStarts: false
        })
        t.atRestBeforeThisRun = t.atRestBeforeThisRun.filter(
          (item) => item.id !== id || item.kind !== 'server'
        )
        continue
      }
      if (prev.listened && [...sh.cpuMsByPid.keys()].some((pid) => !prev.seen.has(pid)))
        prev.programStartsSeenAt.push(now)
      const starts = prev.programStartsSeenAt
      while (starts.length && now - starts[0] >= LONGEST_PAUSE_INSIDE_A_JOB_MS) starts.shift()
      prev.listened ||= sh.listening
      prev.spentMs += cpuSpentSince(prev.seen, sh.cpuMsByPid)
      prev.seen = sh.cpuMsByPid
      prev.printed ||= sh.outputBytes > prev.outputBytes
      prev.outputBytes = sh.outputBytes
      if (now - prev.at < SERVER_QUIET_WINDOW_MS) continue
      prev.quiet =
        !prev.printed && (prev.spentMs * 60_000) / (now - prev.at) < IDLE_SERVER_CPU_MS_PER_MINUTE
      const watchedAllAlong = now - prev.at <= 2 * SERVER_QUIET_WINDOW_MS
      prev.quietSince = !prev.quiet
        ? undefined
        : watchedAllAlong
          ? (prev.quietSince ?? prev.at)
          : now - SERVER_QUIET_WINDOW_MS
      prev.worked = !prev.quiet
      prev.spentMs = 0
      prev.printed = false
      prev.at = now
    }
  }

  private quietMs(t: Tracked): number {
    return (
      Date.now() -
      Math.max(t.lastMainActivityTs, t.lastBgActivityTs, this.runtime.statusSince(t.info.tabId))
    )
  }

  private transcriptHere(
    t: Tracked,
    { transcriptPath, sessionId, cwd }: { transcriptPath: string; sessionId: string; cwd: string }
  ): string {
    if (t.remote) {
      const slug = transcriptPath
        ? path.basename(path.dirname(transcriptPath))
        : encodeCwd(cwd || t.info.cwd)
      return sessionId ? path.join(t.remote.projectsRoot, slug, sessionId + '.jsonl') : ''
    }
    if (transcriptPath || !sessionId) return transcriptPath
    return path.join(PROJECTS_ROOT, encodeCwd(t.info.cwd), sessionId + '.jsonl')
  }

  // CC§1
  bindSession(
    tabId: string,
    transcriptPath: string,
    sessionId: string,
    cwd = '',
    account = '',
    source = ''
  ): void {
    const t = this.tracked.get(tabId)
    if (!t) return
    if (account && t.info.account !== account) {
      t.info.account = account
      t.info.updatedAt = Date.now()
      this.updateSoon()
    }
    if (cwd) {
      if (source !== 'compact') this.setTreeRoot(t, cwd)
      if (cwd !== t.info.cwd) {
        t.info.cwd = cwd
        t.info.updatedAt = Date.now()
        this.updateSoon()
      }
    } else if (source !== 'compact') {
      t.rootPinAwaitingCatchup = true
    }
    const file = this.transcriptHere(t, { transcriptPath, sessionId, cwd })
    const itsTasksGoOn = THE_SAME_CLAUDE_GOES_ON.has(source)
    if (file && file !== t.info.jsonlPath) {
      const itsRoomGoesAlong = itsTasksGoOn && source !== 'resume'
      if (!itsRoomGoesAlong) t.movesToAnotherRoom++
      const { lastBgActivityTs, lastMainActivityTs, teammateActiveMs } = t
      const { jsonlPath: left, sessionId: itLeft } = t.info
      const helpersThatGoOn = new Map<string, SubagentFile>()
      if (itsTasksGoOn && left && itLeft) {
        this.endTheTurnsItLeaves(t, left, itsRoomGoesAlong)
        t.leftSinceTheLastList.push({ file: left, offset: t.readOffset, tail: t.tailBuf })
        const folderLeft = left.replace(/\.jsonl$/, '')
        const folder = file.replace(/\.jsonl$/, '')
        for (const [helper, read] of t.subagentFiles) {
          t.leftSinceTheLastList.push({ file: helper, offset: read.offset, tail: read.tail })
          if (read.atWork)
            helpersThatGoOn.set(folder + helper.slice(folderLeft.length), {
              ...read,
              offset: 0,
              tail: []
            })
        }
        t.sessionsThisClaudeLeft.push(itLeft)
      }
      this.bind(t, file, source === 'startup' || source === 'clear', source === 'fork')
      if (itsTasksGoOn) {
        Object.assign(t, { lastBgActivityTs, lastMainActivityTs, teammateActiveMs })
        for (const [helper, read] of helpersThatGoOn) t.subagentFiles.set(helper, read)
      }
    }
    if (source !== 'compact') {
      if (!itsTasksGoOn) {
        t.reported = []
        t.leftSinceTheLastList = []
        t.leftWithNoTranscriptYet = []
        t.sessionsThisClaudeLeft = []
      }
      t.lastTurnError = undefined
      this.runtime.clearFailed(tabId)
      t.statusSeq++
      const wasAtRest = t.info.status === 'waiting' || t.info.status === 'idle'
      this.applyStatus(t, 'ended', this.judgeReported(t, !wasAtRest) && !wasAtRest)
    }
  }

  setPickedAccount(tabId: string, account: string, kind: AccountKind): void {
    const t = this.tracked.get(tabId)
    if (!t) {
      this.pendingPicked.set(tabId, { account, kind })
      return
    }
    if (t.info.pickedAccount !== account || t.info.pickedAccountKind !== kind) {
      t.info.pickedAccount = account
      t.info.pickedAccountKind = kind
      t.info.updatedAt = Date.now()
      this.updateSoon()
    }
  }

  setOwnPick(tabId: string, pick: OwnPick): void {
    this.ownPicks.set(tabId, pick)
    const t = this.tracked.get(tabId)
    if (!t?.info.alive) return
    t.info.ownPick = pick
    this.updateSoon()
  }

  private followOwnPick(
    t: Tracked,
    obj: TranscriptRecord,
    printed: string | undefined,
    live: boolean
  ): void {
    const before = t.info.ownPick
    let now = before
    if (live && printed) now = modelAfterCommand(printed, before)
    else if (live && before?.model && ranOnTheFamily(before.model, modelThatWrote(obj)))
      now = { ...before, model: undefined }
    const typed = printed && levelNamedBy(printed)
    if (typed) {
      t.levelTyped = { ...typed, atMs: recordTime(obj) }
      if (live || t.levelsShown.length)
        now = { ...now, effort: levelSetLast(t.levelsShown, t.levelTyped)?.effort }
    }
    if (now && now !== before) this.setOwnPick(t.info.tabId, now)
  }

  // CC§3
  noteLevelChanged(tabId: string, { level, at }: { level?: unknown; at?: unknown }): void {
    const t = this.tracked.get(tabId)
    if (!t || !isCronEffort(level) || typeof at !== 'number') return
    t.levelsShown.push({ effort: level, atMs: at * 1000 })
    const effort = levelSetLast(t.levelsShown, t.levelTyped)?.effort
    this.setOwnPick(tabId, { ...t.info.ownPick, effort })
  }

  movePick(from: string, to: string): void {
    const pick = this.pendingPicked.get(from)
    if (!pick) return
    this.pendingPicked.delete(from)
    this.setPickedAccount(to, pick.account, pick.kind)
  }

  launchedSessions(): LaunchedSession[] {
    const tracked = [...this.tracked.values()]
      .filter((t) => t.info.alive)
      .map(({ info }) => ({
        tabId: info.tabId,
        account: info.pickedAccount ?? info.account,
        kind: info.pickedAccountKind,
        status: info.status
      }))
    const awaiting = [...this.pendingPicked].map(([tabId, pick]) => ({ tabId, ...pick }))
    return [...tracked, ...awaiting]
  }

  untrack(tabId: string): void {
    this.asksInTheBrowser(tabId)
    const t = this.tracked.get(tabId)
    if (t) this.cleanup(t)
    this.tracked.delete(tabId)
    this.updateSoon()
  }

  // CC§8
  toolShellsOnMachineSaid(host: string, said: ToolShellsOnMachine | null, at: number): void {
    if (!said) return
    for (const t of this.tracked.values()) {
      if (t.remote?.host !== host) continue
      const isOurs = this.isTaskOutputOfItsClaude(t)
      const idIfMine = (output: string): string[] =>
        t.info.sessionId && isOurs(output) ? [path.posix.basename(output, '.output')] : []
      t.toolShellsOnMachine = said.outputs.flatMap(idIfMine)
      t.machineAnsweredAt = at
      if (!said.shells || at - t.procsAt < PROCS_SCAN_MS) continue
      const mine = said.shells.flatMap(({ output, ...sh }): [string, ShellProc][] =>
        idIfMine(output).map((id) => [id, sh])
      )
      t.procs = { at, shells: new Map(mine) }
      t.procsAt = t.couldLookAt = at
      this.sampleShellActivity(t, t.procs, at)
    }
  }

  lastPromptsPermissionModeOf(tabId: string): string | undefined {
    return this.tracked.get(tabId)?.lastPromptsPermissionMode
  }

  remoteOf(tabId: string): RemoteTab | undefined {
    return this.tracked.get(tabId)?.remote
  }

  shellOfTask(tabId: string, taskId: string): number | undefined {
    return this.tracked.get(tabId)?.procs?.shells.get(taskId)?.pid
  }

  shellGone(tabId: string, taskId: string, stoppedByKoloft: boolean): void {
    const t = this.tracked.get(tabId)
    if (!t) return
    if (stoppedByKoloft) t.ledger.noteEnded([taskId])
    t.procs?.shells.delete(taskId)
    t.toolShellsOnMachine = t.toolShellsOnMachine.filter((id) => id !== taskId)
    this.setBackgroundItems(t, t.info.background?.filter((item) => item.id !== taskId) ?? [])
    this.reconcileBackground(t)
  }

  workAtRest(): { sessionId: string; atRest: ItemAtRest[] }[] {
    return [...this.tracked.values()].flatMap(({ info, procs, reportedAt }) => {
      const judged = !!procs && reportedAt > 0 && this.runtime.turnOver(info.tabId)
      if (!info.alive || !judged) return []
      const atRest = (info.background ?? []).flatMap(({ id, kind }) =>
        kind === 'server' || kind === 'waiter' ? [{ id, kind }] : []
      )
      return [{ sessionId: info.sessionId, atRest }]
    })
  }

  private rememberWhatItWasToldToCheckBeforeThisRun(t: Tracked): void {
    const checked = t.atRestBeforeThisRun.filter((item) => item.kind === 'waiter')
    this.runtime.toldToCheck(
      t.info.tabId,
      checked.map((item) => item.id)
    )
  }

  infoOf(tabId: string): SessionInfo | undefined {
    return this.tracked.get(tabId)?.info
  }

  // CC§8
  async rememberTasksItsLastTurnLeft(
    tabId: string,
    list: ReportedTask[],
    leftSince: string[] = [],
    listedAtMs = 0,
    aTurnAfterItGoesOn = false
  ): Promise<void> {
    const t = this.tracked.get(tabId)
    if (!t) return
    const seq = t.statusSeq
    const takeTheList = (): void => {
      const left = list.filter((task) => !t.ledger.hasEnded(task.id, listedAtMs))
      const startedSince = t.reported.filter((task) => !left.some((x) => x.id === task.id))
      t.reportedAt = Date.now()
      t.reported = aTurnAfterItGoesOn ? [...left, ...startedSince] : left
      t.ledger.noteStillAtWork(t.reported.map((task) => task.id))
      this.rememberWhatItWasToldToCheckBeforeThisRun(t)
    }
    if (aTurnAfterItGoesOn) takeTheList()
    t.leftWithNoTranscriptYet.push(...leftSince)
    t.sessionsThisClaudeLeft.push(...leftSince)
    try {
      await this.parse(t)
    } catch {}
    if (this.tracked.get(tabId) !== t || t.statusSeq !== seq) return
    takeTheList()
    if (aTurnAfterItGoesOn) return
    await this.refreshProcs(t, true)
    if (this.tracked.get(tabId) !== t || t.statusSeq !== seq) return
    this.applyStatus(t, 'ended', this.judgeReported(t))
  }

  noteShellWrites(tabId: string, wrote: unknown): void {
    const t = this.tracked.get(tabId)
    const files = shellWrittenFiles(wrote)
    if (!t || !files.length) return
    for (const abs of files) t.touched.noteShellWrite(abs, Date.now())
    t.liveWrites++
    this.recompute(t)
  }

  setRemoteTmuxName(tabId: string, tmuxName: string): void {
    const t = this.tracked.get(tabId)
    if (t?.remote) t.remote.tmuxName = tmuxName
  }

  list(): SessionInfo[] {
    return [...this.tracked.values()].map((t) => t.info)
  }

  // CC§2
  transcriptExists(sessionId: string): boolean {
    if (!sessionId) return false
    for (const t of this.tracked.values()) {
      if (t.info.sessionId !== sessionId) continue
      return !!t.info.jsonlPath && fs.existsSync(t.info.jsonlPath)
    }
    return !!findTranscript(PROJECTS_ROOT, sessionId)
  }

  transcriptPlaces(sessionId: string): TranscriptPlaces | undefined {
    for (const t of this.tracked.values()) {
      const file = t.info.sessionId === sessionId && t.info.jsonlPath
      if (!file) continue
      if (!t.remote) return { onThisMac: file }
      const inProjects = path.relative(t.remote.projectsRoot, file)
      return {
        onThisMac: file,
        onMachine: path.posix.join('~', REMOTE_CLAUDE_PROJECTS, inProjects)
      }
    }
    return undefined
  }

  turnsOf(sessionId: string, n: number): TalkTurn[] | undefined {
    return this.liveTurns(sessionId)?.last(n)
  }

  turnsInOrderOf(sessionId: string, n: number): TurnInOrder[] | undefined {
    return this.liveTurns(sessionId)?.inOrder(n)
  }

  private liveTurns(sessionId: string): TurnLog | undefined {
    for (const t of this.tracked.values())
      if (t.info.alive && t.info.sessionId === sessionId) return t.turns
    return undefined
  }

  aliveTabFor(sessionId: string): string | null {
    if (!sessionId) return null
    for (const t of this.tracked.values()) {
      if (t.info.alive && t.info.sessionId === sessionId) return t.info.tabId
    }
    return null
  }

  private cleanup(t: Tracked): void {
    this.runtime.forget(t.info.tabId)
    this.stopFollowing(t)
  }

  private stopFollowing(t: Tracked): void {
    if (t.subagentTimer) clearInterval(t.subagentTimer)
    if (t.landTimer) clearTimeout(t.landTimer)
    this.unwatchTranscript(t)
  }

  // CC§2 PLATFORM§1
  private resolveWorktree(t: Tracked): void {
    if (t.remote) return
    this.applyWorktree(
      t,
      t.info.treeRoot ? projectInfoFor(t.info.treeRoot).worktreeName : undefined
    )
  }

  // CC§1 CC§2 CC§3 ADR-0025
  private followWorktreeState(t: Tracked): void {
    const bound = t.lastWorktreeStateInBatch
    t.lastWorktreeStateInBatch = undefined
    if (!bound || t.remote || t.landTimer || bound === t.info.treeRoot || !fs.existsSync(bound))
      return
    this.setTreeRoot(t, bound)
  }

  private setTreeRoot(t: Tracked, root: string): void {
    t.rootPinAwaitingCatchup = false
    if (!root || t.info.treeRoot === root) return
    t.info.treeRoot = root
    t.info.updatedAt = Date.now()
    this.resolveWorktree(t)
    this.updateSoon()
  }

  private applyWorktree(t: Tracked, name: string | undefined): void {
    if (t.info.worktree === name) return
    t.info.worktree = name
    t.info.updatedAt = Date.now()
    this.updateSoon()
  }

  updateSoon(): void {
    if (this.emitTimer) return
    const wait = Math.max(0, EMIT_THROTTLE_MS - (Date.now() - this.lastEmitMs))
    this.emitTimer = setTimeout(() => {
      this.emitTimer = undefined
      this.lastEmitMs = Date.now()
      this.emit('update', this.list())
    }, wait)
  }

  private resetParseState(t: Tracked, keepBindMs = false): void {
    t.readOffset = 0
    t.tailBuf = []
    t.titles = new TitleSources()
    t.touched = new ClaudeTouchedFiles()
    t.real = this.realFilesOf(t.info.tabId, t.remote)
    t.relocatedCwd = undefined
    t.lastWorktreeStateInBatch = undefined
    t.info.lastTouched = undefined
    t.info.lastWritten = undefined
    t.info.lastAction = undefined
    t.caughtUp = false
    t.meter = new UsageMeter()
    t.subagentFiles = new Map()
    t.subagentScanMs = 0
    t.info.usage = undefined
    t.teammateActiveMs = 0
    t.openTools = new Map()
    t.notedOnceItRan = new Map()
    t.lastBgActivityTs = 0
    t.lastMainActivityTs = 0
    t.lastInterruptTs = 0
    t.promptIdsRead = []
    t.latestTurnReadBeganAt = 0
    t.escEndedEveryTurnRead = false
    t.stoppedByItsHook = undefined
    t.turns = new TurnLog()
    t.replyDone = false
    clearTimeout(t.endingTurn?.deadline)
    t.endingTurn = undefined
    t.stopsBeforeTheirLines = []
    t.historyTurnEnded = undefined
    t.stoppedBeforeTheLatestPrompt = undefined
    t.openAtTheCatchUpAndEndedAsHistory = undefined
    t.linesMayGoOnWithTheTurnOpenAtTheCatchUp = false
    t.lastTurnError = undefined
    if (!keepBindMs) {
      this.asksInTheBrowser(t.info.tabId)
      t.aStopIsComingForTheTurnOpenAtTheCatchUp = false
      t.bindMs = Date.now()
      t.promptedSinceBind = false
      t.fresh = false
      t.startedBeforeThisRun = false
      t.historyTurnAwaitsItsStop = false
    }
    t.resetMs = Date.now()
  }

  // PLATFORM§28
  private watchTranscript(t: Tracked, file: string): void {
    this.unwatchTranscript(t)
    t.info.jsonlPath = file
    t.sidecarTitle = null
    t.jsonlListener ??= (): void => void this.parse(t)
    fs.watchFile(file, { interval: 500 }, t.jsonlListener)
    void this.readSidecarTitle(t)
  }

  // PLATFORM§28
  private unwatchTranscript(t: Tracked): void {
    if (t.info.jsonlPath && t.jsonlListener) fs.unwatchFile(t.info.jsonlPath, t.jsonlListener)
  }

  private async readSidecarTitle(t: Tracked): Promise<void> {
    const file = t.info.jsonlPath
    if (!file) return
    let title: string | null = null
    try {
      title = (await fs.promises.readFile(this.sidecarOf(file), 'utf8')).trim() || null
    } catch {}
    if (t.info.jsonlPath !== file || this.tracked.get(t.info.tabId) !== t) return
    if (title === t.sidecarTitle) return
    t.sidecarTitle = title
    this.recompute(t)
  }

  private bind(t: Tracked, file: string, fresh = false, holdsACopiedHistory = false): void {
    this.watchTranscript(t, file)
    const sessionId = path.basename(file, '.jsonl')
    if (t.info.sessionId && t.info.sessionId !== sessionId) {
      t.levelsShown = []
      t.levelTyped = undefined
    }
    const firstSinceItsLaunch = !t.info.sessionId
    if (!firstSinceItsLaunch) t.historyBeforeMs = Date.now()
    else t.atRestBeforeThisRun = this.atRestBeforeThisRun?.(sessionId) ?? []
    t.info.sessionId = sessionId
    if (t.landTimer) clearTimeout(t.landTimer)
    t.landTimer = undefined
    t.info.relocated = undefined
    t.info.scratchpadDir = this.scratchpadOf(t, file)
    this.resetParseState(t)
    t.fresh = fresh
    t.swept = false
    try {
      const st = fs.statSync(file)
      t.caughtUp = st.size === 0
      // PLATFORM§34
      t.inode = t.remote ? undefined : st.ino
    } catch {
      t.caughtUp = !holdsACopiedHistory
      t.inode = undefined
    }
    if (t.subagentTimer) clearInterval(t.subagentTimer)
    t.subagentTimer = setInterval(() => {
      void this.readSidecarTitle(t)
      void this.parse(t)
    }, SUBAGENT_SCAN_MS)
    this.recompute(t)
    void this.parse(t)
  }

  private scratchpadOf(t: Tracked, file: string): string | undefined {
    const machine = t.remote ? (this.machineTmp?.(t.remote.host) ?? null) : undefined
    return scratchpadDirFor(file, t.launchCwd, machine) ?? undefined
  }

  fillMachineScratchpads(host: string): void {
    for (const t of this.tracked.values()) {
      if (t.remote?.host !== host || t.info.scratchpadDir || !t.info.jsonlPath) continue
      t.info.scratchpadDir = this.scratchpadOf(t, t.info.jsonlPath)
      if (t.info.scratchpadDir) this.recompute(t)
    }
  }

  private resolvePath(t: Tracked, raw: string): string | null {
    let p = raw
    if (p === '~' || p === '~/') return null
    if (p.startsWith('~/')) {
      // ADR-0025
      if (t.remote) return p
      p = path.join(os.homedir(), p.slice(2))
    } else if (!path.isAbsolute(p)) p = path.resolve(t.info.cwd, p)
    return p
  }

  private parse(t: Tracked): Promise<void> {
    if (t.parsePromise) {
      t.parseAgain = true
      return t.parsePromise
    }
    t.parsePromise = (async () => {
      try {
        do {
          t.parseAgain = false
          await this.parseOnce(t)
        } while (t.parseAgain)
      } finally {
        t.parsePromise = undefined
      }
    })()
    return t.parsePromise
  }

  // CC§2
  private async followRelocation(t: Tracked): Promise<fs.Stats | undefined> {
    const p = t.info.jsonlPath
    if (!p) return undefined
    const st = await this.statSafe(p)
    if (st) {
      if (t.inode === undefined || st.ino === t.inode) return st
    } else if (t.swept) {
      return undefined
    }
    const moved = this.findRelocated(t)
    if (!moved) {
      t.swept = true
      return st
    }
    this.adoptRelocated(t, moved)
    return await this.statSafe(moved)
  }

  private async statSafe(p: string): Promise<fs.Stats | undefined> {
    try {
      return await fs.promises.stat(p)
    } catch {
      return undefined
    }
  }

  // CC§2 PLATFORM§34
  private findRelocated(t: Tracked): string | null {
    const id = t.info.sessionId
    if (!id) return null
    if (t.remote ? !t.readOffset : t.inode === undefined) return null
    const root = t.remote ? t.remote.projectsRoot : PROJECTS_ROOT
    let buckets: string[]
    try {
      buckets = fs.readdirSync(root)
    } catch {
      return null
    }
    let newest: { file: string; mtimeMs: number } | null = null
    for (const b of buckets) {
      const file = path.join(root, b, id + '.jsonl')
      if (file === t.info.jsonlPath) continue
      let st: fs.Stats
      try {
        st = fs.statSync(file)
      } catch {
        continue
      }
      if (!t.remote) {
        if (st.ino === t.inode) return file
      } else if (!newest || st.mtimeMs > newest.mtimeMs) {
        newest = { file, mtimeMs: st.mtimeMs }
      }
    }
    return newest?.file ?? null
  }

  private adoptRelocated(t: Tracked, file: string): void {
    this.watchTranscript(t, file)
    t.info.updatedAt = Date.now()
    this.updateSoon()
    if (t.landTimer) clearTimeout(t.landTimer)
    t.landTimer = setTimeout(() => {
      t.landTimer = undefined
      this.land(t)
    }, RELOCATE_SETTLE_MS)
  }

  // CC§2 CC§4
  private land(t: Tracked): void {
    const dir = t.relocatedCwd
    t.relocatedCwd = undefined
    if (!dir || dir === t.info.treeRoot) return
    const leftItsWorktreeForItsCheckout = worktreeHomeRoot(t.info.treeRoot) === dir
    t.info.relocated = true
    this.setTreeRoot(t, dir)
    if (!leftItsWorktreeForItsCheckout)
      this.emit('relocated', { tabId: t.info.tabId, dir, backendId: agent.id })
  }

  private async parseOnce(t: Tracked): Promise<void> {
    if (!t.info.jsonlPath) return
    await this.readTheRestOfWhatItLeft(t)
    let mainChanged = false
    const st = await this.followRelocation(t)
    const p = t.info.jsonlPath
    if (st) {
      t.swept = false
      if (!t.remote) t.inode = st.ino
      if (st.size < t.readOffset) this.resetParseState(t, true)
      if (st.size > t.readOffset) mainChanged = await this.ingestMainAppend(t, p, st)
    }
    const subChanged = await this.tailSubagents(t)
    const s = t.info.status
    if (this.runtime.isHeldByBackground(t.info.tabId) || (s !== 'working' && s !== 'approval'))
      await this.refreshProcs(t)
    if (mainChanged || subChanged) this.recompute(t)
    if (t.info.status === 'approval') await this.showOnlyHelpersAtWork(t)
    else t.helpersTakenOffTheRow = []
    this.reconcileBackground(t)
  }

  private async findTheTranscriptsItLeft(t: Tracked): Promise<void> {
    const { leftWithNoTranscriptYet, leftSinceTheLastList } = t
    for (const id of [...leftWithNoTranscriptYet]) {
      const file = findTranscript(t.remote?.projectsRoot ?? PROJECTS_ROOT, id)
      if (!file) continue
      leftWithNoTranscriptYet.splice(leftWithNoTranscriptYet.indexOf(id), 1)
      const helpers = await listSubagentJsonls(path.join(file.replace(/\.jsonl$/, ''), 'subagents'))
      for (const each of [file, ...helpers])
        leftSinceTheLastList.push({ file: each, offset: 0, tail: [] })
    }
  }

  // CC§8
  private async readTheRestOfWhatItLeft(t: Tracked): Promise<void> {
    await this.findTheTranscriptsItLeft(t)
    for (const left of t.leftSinceTheLastList) {
      const st = await this.statSafe(left.file)
      while (st && left.offset < st.size) {
        const from = left.offset
        const lines = await readAppendedLines(left.file, st.size, left)
        if (lines === null || left.offset === from) break
        for (const line of lines) {
          const obj = parseRecord(line)
          if (!obj) continue
          this.noteTaskLabels(t, obj)
          this.noteSpawn(t, obj)
          if (!saysAnotherClaudeLostTrackOfTheTask(obj)) this.ingestTaskEnd(t, obj)
        }
      }
    }
  }

  private reconcileBackground(t: Tracked): void {
    const s = t.info.status
    if (
      (s === 'waiting' || s === 'idle') &&
      t.caughtUp &&
      t.lastBgActivityTs > this.runtime.statusSince(t.info.tabId) + RESUME_AFTER_STOP_MS
    ) {
      this.applyStatus(t, 'ended', true)
      return
    }
    if (!this.runtime.isHeldByBackground(t.info.tabId)) {
      if (s === 'working' || s === 'approval') return
      const canLookAgain = t.restedWhileItCouldNotLook && !!t.procs
      if (canLookAgain) t.restedWhileItCouldNotLook = false
      const startingProgramsAgain = t.caughtUp ? this.reportedShellsRunningAJob(t) : []
      const comesBack =
        startingProgramsAgain.length > 0 ||
        (t.caughtUp && (this.aWaiterWorksAgain(t) || canLookAgain))
      if (this.judgeReported(t, comesBack) && comesBack) {
        for (const activity of startingProgramsAgain) activity.broughtBackByProgramStarts = true
        this.applyStatus(t, 'ended', true)
      }
      return
    }
    // CC§8
    if (!this.judgeReported(t) && this.quietMs(t) >= STOP_HOLD_MS) {
      t.restedWhileItCouldNotLook = !t.procs
      this.applyStatus(t, 'ended')
    }
  }

  private async ingestMainAppend(t: Tracked, p: string, st: fs.Stats): Promise<boolean> {
    const aStopHadComeBeforeTheseLines = this.aStopCameBeforeItsLines(t)
    let sawLines = false
    let lastPromptAt: number | undefined
    let lastAnswerAt: number | undefined
    let sawInterrupt = false
    while (t.readOffset < st.size) {
      const cur = { offset: t.readOffset, tail: t.tailBuf }
      const lines = await readAppendedLines(p, st.size, cur)
      if (this.tracked.get(t.info.tabId) !== t || t.info.jsonlPath !== p) return false
      if (lines === null || cur.offset === t.readOffset) break
      t.readOffset = cur.offset
      t.tailBuf = cur.tail
      if (lines.length) sawLines = true
      for (const line of lines) {
        if (!line) continue
        const activity = this.ingestLine(t, line)
        if (activity === 'user') {
          lastPromptAt = t.lastTalkAt
          t.lastPromptReadAt = t.lastTalkAt
          sawInterrupt = false
        } else if (activity === 'assistant') lastAnswerAt = t.lastTalkAt
        else if (activity === 'interrupt') sawInterrupt = true
      }
    }
    if (!sawLines) return false
    if (t.rootPinAwaitingCatchup) this.setTreeRoot(t, t.info.cwd)
    this.followWorktreeState(t)
    const caughtUpBeforeTheseLines = t.caughtUp
    if (!t.caughtUp) {
      const history = t.turns.open()
      if (history && history.at < t.bindMs && !this.isInItsFirstTurn(t)) {
        t.turns.end(history)
        t.historyTurnAwaitsItsStop = t.promptedSinceBind
        if ((t.remote || t.ranWithoutKoloft) && history !== t.historyTurnEnded) {
          t.openAtTheCatchUpAndEndedAsHistory = history
          t.linesMayGoOnWithTheTurnOpenAtTheCatchUp = true
        }
      }
      t.caughtUp = true
      if (t.aStopIsComingForTheTurnOpenAtTheCatchUp) this.reopenTheTurnAStopIsComingFor(t)
    }
    const open = t.turns.open()
    const stop = open && this.takeStopBeforeItsLines(t, open)
    if (stop && this.itsWordsMayStillBeOnTheirWay(t, open)) {
      t.stopsBeforeTheirLines.push({ ...stop, itsTurn: open })
    } else if (stop) {
      this.markStopFailed(open, stop.failed)
      this.endOpenTurn(t, open, stop.itsMachineSaysAt)
    }
    const linesOfATurnItsStopEnded =
      aStopHadComeBeforeTheseLines && (!t.turns.open() || this.aStopCameBeforeItsLines(t))
    if (sawInterrupt)
      await this.interruptTurn(
        t,
        () =>
          !this.aCompactThatWaitedRunsAfterTheStop(t) &&
          this.runtime.turnSince(t.info.tabId) <= t.lastInterruptTs
      )
    else if (caughtUpBeforeTheseLines && !linesOfATurnItsStopEnded)
      this.resumeWorkingIfStale(
        t,
        lastPromptAt !== undefined && !this.askedBeforeItsLastStop(t, lastPromptAt),
        lastAnswerAt !== undefined && !this.answeredBeforeItsLastStop(t, lastAnswerAt)
      )
    return true
  }

  // CC§2
  private askedBeforeItsLastStop(t: Tracked, at: number): boolean {
    return cameBeforeTheStop(at, t.lastStopAt) || this.theLastLinesAreOfAStoppedTurn(t)
  }

  // CC§2
  private answeredBeforeItsLastStop(t: Tracked, at: number): boolean {
    return (
      (t.lastStopAt !== undefined && at < t.lastStopAt + STOP_TIME_IS_IN_WHOLE_SECONDS_MS) ||
      this.theLastLinesAreOfAStoppedTurn(t)
    )
  }

  private theLastLinesAreOfAStoppedTurn(t: Tracked): boolean {
    return !!t.stoppedByItsHook && t.promptIdsRead.at(-1) === t.stoppedByItsHook.promptId
  }

  private aStopCameBeforeItsLines(t: Tracked): boolean {
    return this.aStopAwaitsItsLines(t) || (!!t.remote && !!t.endingTurn)
  }

  private aCompactThatWaitedRunsAfterTheStop(t: Tracked): boolean {
    return t.compacting === 'manual' && t.stoppedByItsHook?.statusSeq === t.statusSeq
  }

  private async interruptTurn(t: Tracked, isStillTheOpenTurn: () => boolean): Promise<void> {
    const s = t.info.status
    if ((s !== 'working' && s !== 'approval') || !isStillTheOpenTurn()) return
    await this.refreshProcs(t, true)
    if (this.tracked.get(t.info.tabId) !== t || !isStillTheOpenTurn()) return
    this.applyStatus(t, 'ended', this.judgeReported(t))
  }

  // CC§2
  async endTheTurnIfItsEscWasReadBefore(tabId: string, promptId: string): Promise<void> {
    const t = this.tracked.get(tabId)
    if (!t) return
    const seq = t.statusSeq
    if (!t.caughtUp) await this.parse(t).catch(() => {})
    if (this.tracked.get(tabId) !== t || t.statusSeq !== seq) return
    if (t.escEndedEveryTurnRead && t.promptIdsRead.includes(promptId))
      await this.endTheStoppedTurn(t, t.promptIdsRead.at(-1)!)
  }

  // CC§1 CC§2
  wasJustStoppedByItsHook(tabId: string, promptId: string): boolean {
    const t = this.tracked.get(tabId)
    const stopped = t?.stoppedByItsHook
    return !!stopped && stopped.promptId === promptId && stopped.statusSeq === t.statusSeq
  }

  // CC§1 CC§2
  async turnWasStopped(tabId: string, promptId = ''): Promise<void> {
    const t = this.tracked.get(tabId)
    if (!t) return
    const ended = this.endTheStoppedTurn(t, promptId)
    t.aLineCameDuringTheTurn = false
    await ended
  }

  private async endTheStoppedTurn(t: Tracked, promptId: string): Promise<void> {
    const { tabId } = t.info
    const stopped = { promptId, statusSeq: t.statusSeq }
    t.stoppedByItsHook = stopped
    const wait = t.aLineCameDuringTheTurn ? TURN_TEXT_WAIT_MS : A_WAITING_LINE_STARTS_WITHIN_MS
    const aCancelledCompactIsOverBy = Date.now() + A_COMPACT_THAT_WAITED_IS_BELIEVED_FOR_MS
    await sleep(wait)
    while (
      t.compacting === 'manual' &&
      t.stoppedByItsHook === stopped &&
      Date.now() < aCancelledCompactIsOverBy
    )
      await sleep(A_WAITING_LINE_STARTS_WITHIN_MS)
    if (this.tracked.get(tabId) !== t) return
    await this.parse(t).catch(() => {})
    if (this.tracked.get(tabId) !== t) return
    await this.interruptTurn(
      t,
      () =>
        t.stoppedByItsHook === stopped &&
        t.statusSeq === stopped.statusSeq &&
        !this.readLinesOfATurnAfter(t, promptId)
    )
  }

  private anotherTurnBeganSinceItsHook(t: Tracked, promptId: string | undefined): boolean {
    const stopped = t.stoppedByItsHook
    return !!promptId && stopped?.promptId === promptId && stopped.statusSeq !== t.statusSeq
  }

  // CC§2
  private aTurnBeganAfterTheStopOf(t: Tracked, promptId: string): boolean {
    return (
      this.readLinesOfATurnAfter(t, promptId) &&
      !t.escEndedEveryTurnRead &&
      t.latestTurnReadBeganAt > (t.lastStopAt ?? Infinity)
    )
  }

  private readLinesOfATurnAfter(t: Tracked, promptId: string): boolean {
    return t.promptIdsRead.includes(promptId) && t.promptIdsRead.at(-1) !== promptId
  }

  private async tailSubagents(t: Tracked): Promise<boolean> {
    const p = t.info.jsonlPath
    if (!p || !t.info.sessionId) return false
    const now = Date.now()
    const rescan = now - t.subagentScanMs >= SUBAGENT_SCAN_MS
    if (rescan) {
      const lastScanAt = t.subagentScanMs
      const writtenBeforeTheBind = lastScanAt === 0
      t.subagentScanMs = now
      const files = t.subagentFiles
      if (!t.remote || !t.machineAnsweredAt || machineAnswerIsTrusted(t, now))
        for (const helper of files.values()) {
          const watchedMs = now - Math.max(lastScanAt, helper.activeMs)
          helper.quietMs += Math.min(watchedMs, 2 * SUBAGENT_SCAN_MS)
        }
      const found = await listSubagentJsonls(
        path.join(path.dirname(p), t.info.sessionId, 'subagents')
      )
      if (this.tracked.get(t.info.tabId) !== t || t.subagentFiles !== files) return false
      for (const f of found) {
        if (!files.has(f))
          files.set(f, {
            offset: 0,
            tail: [],
            activeMs: now,
            quietMs: 0,
            lastLineAt: 0,
            writtenBeforeTheBind
          })
      }
    }
    const due = [...t.subagentFiles].filter(
      ([, sst]) => rescan || now - sst.activeMs < SUBAGENT_SCAN_MS
    )
    const folded = await Promise.all(due.map(([file, sst]) => this.tailSubagentFile(t, file, sst)))
    return folded.some(Boolean)
  }

  private async tailSubagentFile(t: Tracked, file: string, sst: SubagentFile): Promise<boolean> {
    const stale = (): boolean =>
      this.tracked.get(t.info.tabId) !== t || t.subagentFiles.get(file) !== sst
    let st: fs.Stats
    try {
      st = await fs.promises.stat(file)
    } catch {
      return false
    }
    if (st.size < sst.offset) {
      sst.offset = 0
      sst.tail = []
    }
    if (st.size === sst.offset) return false
    sst.activeMs = Date.now()
    if (sst.teammate === undefined) {
      sst.teammate = await readTeammateFlag(file)
      if (stale()) return false
    }
    if (sst.teammate) t.teammateActiveMs = sst.activeMs
    let folded = false
    while (sst.offset < st.size) {
      const from = sst.offset
      const lines = await readAppendedLines(file, st.size, sst)
      if (stale()) return false
      if (lines === null || sst.offset === from) break
      for (const line of lines) {
        const obj = parseRecord(line)
        if (!obj) continue
        const ts = Math.min(Date.parse(obj.timestamp ?? ''), Date.now())
        if (isFinite(ts) && ts > t.lastBgActivityTs) t.lastBgActivityTs = ts
        if (isFinite(ts)) sst.lastLineAt = ts
        this.ingestTaskEnd(t, obj)
        if (obj.type === 'user' || obj.type === 'assistant') sst.atWork = theHelperGoesOnAfter(obj)
        if (obj.type === 'assistant' && obj.message?.usage) {
          t.meter.add(obj, false)
          folded = true
        }
      }
    }
    sst.quietMs = sst.writtenBeforeTheBind && sst.lastLineAt ? Date.now() - sst.lastLineAt : 0
    sst.writtenBeforeTheBind = false
    return folded
  }

  // PLATFORM§28
  private resumeWorkingIfStale(t: Tracked, sawUserPrompt: boolean, sawAssistant: boolean): void {
    const s = t.info.status
    if (!s || s === 'working') return
    if (sawUserPrompt) {
      this.applyStatus(t, 'working')
      return
    }
    if (!sawAssistant) return
    if (s === 'approval' || s === 'idle') {
      this.applyStatus(t, 'working')
    } else if (
      s === 'waiting' &&
      Date.now() - this.runtime.statusSince(t.info.tabId) > RESUME_AFTER_STOP_MS
    ) {
      // CC§2
      this.applyStatus(t, 'working')
    }
  }

  private noteTaskLabels(t: Tracked, obj: TranscriptRecord): void {
    const content = obj.message?.content
    if (obj.type !== 'assistant' || !Array.isArray(content)) return
    for (const b of content) {
      if (b?.type !== 'tool_use') continue
      const label = b.input?.[TASK_LABEL_FIELD[b.name]]
      if (typeof label === 'string') t.ledger.noteToolLabel(b.id, label)
    }
  }

  private noteSpawn(t: Tracked, obj: TranscriptRecord): ReportedTask | null {
    const tur = obj.toolUseResult
    const content = obj.message?.content
    if (!isBackgroundSpawnAck(tur) || !Array.isArray(content)) return null
    const toolUseIds: string[] = []
    for (const b of content) {
      if (b?.type === 'tool_result' && typeof b.tool_use_id === 'string')
        toolUseIds.push(b.tool_use_id)
    }
    return t.ledger.noteSpawnAck(tur, toolUseIds)
  }

  private ingestSpawnAck(t: Tracked, obj: TranscriptRecord): void {
    const tur = obj.toolUseResult
    if (!isBackgroundSpawnAck(tur) || !Array.isArray(obj.message?.content)) return
    const task = this.noteSpawn(t, obj)
    const ts = Date.parse(obj.timestamp ?? '')
    const live =
      t.caughtUp ||
      (t.fresh && (!!t.remote || !t.startedBeforeThisRun)) ||
      (isFinite(ts) && ts >= t.bindMs && ts <= Date.now())
    if (!live) return
    // CC§8
    if (tur.status === 'teammate_spawned') t.teammateActiveMs = Date.now()
    if (task && !t.reported.some((x) => x.id === task.id)) {
      t.reported.push(task)
    }
    const at = Math.min(isFinite(ts) ? ts : Date.now(), Date.now())
    if (at > t.lastBgActivityTs) t.lastBgActivityTs = at
  }

  // CC§14
  private ingestToolDone(t: Tracked, obj: TranscriptRecord): void {
    const content = obj.message?.content
    if (!Array.isArray(content)) return
    for (const b of content) {
      if (b?.type !== 'tool_result') continue
      const noteIt = t.notedOnceItRan.get(b.tool_use_id)
      t.notedOnceItRan.delete(b.tool_use_id)
      noteIt?.(b, obj)
      const open = t.openTools.get(b.tool_use_id)
      if (!open) continue
      t.openTools.delete(b.tool_use_id)
      const { main, ...call } = open
      const isOfTheSignIn = callsTheServerToSignInTo(t.info.asksInTheBrowser)
      if (isOfTheSignIn(open) && ![...t.openTools.values()].some(isOfTheSignIn))
        this.asksInTheBrowser(t.info.tabId)
      const did =
        main && !neverRan(call.name, b, obj) ? claudeToolDid(call.name, call.input) : undefined
      t.info.lastAction = did ?? t.info.lastAction
      if (!t.caughtUp) continue
      if (did) this.emit('did', { tabId: t.info.tabId, what: did })
      this.emit('tool-done', { tabId: t.info.tabId, ...call })
    }
  }

  // CC§8
  private ingestTaskEnd(t: Tracked, obj: TranscriptRecord): void {
    const text = taskNotificationText(obj)
    const gone = new Set(text === null ? [] : t.ledger.noteNotification(text))
    const stopped = obj.toolUseResult?.task_id
    if (stopped) gone.add(stopped)
    t.ledger.noteEnded(gone, Date.parse(obj.timestamp ?? '') || undefined)
    if (!gone.size) return
    t.reported = t.reported.filter((x) => !gone.has(x.id))
    this.setBackgroundItems(
      t,
      (t.info.background ?? []).filter((item) => !gone.has(item.id))
    )
  }

  private ingestLine(t: Tracked, line: string): 'user' | 'assistant' | 'interrupt' | null {
    const obj = parseRecord(line)
    if (!obj) return null
    let activity: 'user' | 'assistant' | 'interrupt' | null = null
    if (typeof obj.cwd === 'string' && obj.cwd && obj.cwd !== t.info.cwd) {
      t.info.cwd = obj.cwd
      // ADR-0025
      if (!t.remote && !fs.existsSync(t.info.treeRoot)) this.setTreeRoot(t, obj.cwd)
    }
    t.titles.noteRecord(obj)
    // CC§5
    if (typeof obj.permissionMode === 'string') t.lastPromptsPermissionMode = obj.permissionMode
    // CC§2
    if (obj.type === 'relocated' && typeof obj.relocatedCwd === 'string' && obj.relocatedCwd) {
      t.relocatedCwd = obj.relocatedCwd
    }
    if (obj.type === 'worktree-state') {
      const bound = obj.worktreeSession?.worktreePath
      t.lastWorktreeStateInBatch = typeof bound === 'string' && bound ? bound : undefined
    }
    // CC§2
    const recTs = Math.min(Date.parse(obj.timestamp ?? ''), Date.now())
    const mainThread = obj.isSidechain !== true
    const { promptId } = obj
    if (promptId && promptId !== t.promptIdsRead.at(-1) && opensATurnClaudeAnswers(obj)) {
      t.promptIdsRead.push(promptId)
      t.latestTurnReadBeganAt = recordTime(obj)
      t.escEndedEveryTurnRead = false
    }
    if (isFinite(recTs)) {
      if (!mainThread) {
        if (recTs > t.lastBgActivityTs) t.lastBgActivityTs = recTs
      } else if (recTs > t.lastMainActivityTs) {
        t.lastMainActivityTs = recTs
      }
    }
    const pieces = claudeTurnPieces(obj)
    if (aPromptOfTheMainThread(obj)) this.forgetTheTurnOpenAtTheCatchUp(t)
    else if (theTurnEndsHere(obj)) this.theTurnOpenAtTheCatchUpEndedOnDisk(t)
    for (const piece of pieces) {
      this.linesAfterTheCatchUpGoOnWithItsOpenTurn(t, piece)
      if (piece === 'tool') {
        t.replyDone = false
        t.turns.toolUsed()
      } else {
        if (!t.caughtUp) endTheTurnItsRecordsEnded(t.turns, t.historyTurnEnded)
        const before = t.turns.open()
        const alreadyOver = t.endingTurn?.endsWithTheNext ? undefined : t.endingTurn?.turn
        t.turns.add(piece.line, piece.midTurn, obj.isApiErrorMessage !== true, alreadyOver)
        const holdsThisLine = t.turns.open()
        if (promptId && holdsThisLine && piece.line.who !== 'assistant')
          t.turns.tookPrompt(holdsThisLine, promptId)
        this.theNextTurnsWordsJoinTheWaitingOne(t, piece.line)
        if (t.turns.open() === t.turnStoppedWithEsc) t.turnStoppedWithEsc = undefined
        if (before && before !== t.turns.open()) {
          const stop = this.takeStopBeforeItsLines(t, before)
          if (stop) {
            this.markStopFailed(before, stop.failed)
            this.finishTurn(t, before)
          }
        }
        t.replyDone = piece.line.who === 'assistant' && !piece.moreFollows
      }
    }
    noteQuestions(
      t.turns,
      obj,
      recordTime(obj),
      t.caughtUp ? t.stoppedBeforeTheLatestPrompt : t.historyTurnEnded
    )
    // CC§34
    if (mainThread && obj.isApiErrorMessage === true) {
      const errText = turnErrorLine(messageText(obj.message?.content) ?? undefined)
      const failed = t.turns.open()
      if (failed) {
        failed.cutShort = 'failed'
        if (errText) failed.error = errText
      }
    }
    if (!t.caughtUp && theTurnEndsHere(obj)) {
      const open = t.turns.open()
      t.historyTurnEnded = open && open.at < t.bindMs ? open : undefined
    }
    const ending = t.endingTurn?.turn
    if (ending && (t.replyDone || ending !== t.turns.open())) this.finishTurn(t, ending)
    if (aPromptThatOpensNoLine(obj, pieces)) {
      t.stoppedBeforeTheLatestPrompt = t.endingTurn?.turn
      const waiting = t.endingTurn
      if (
        waiting?.stopsOfTheNext.length &&
        !cameBeforeTheStop(recordTime(obj), waiting.itsMachineSaysItStoppedAt)
      )
        this.finishTurn(t, waiting.turn)
      const aCommandRunsATurn = t.promptSinceLastStop && !aTaskNotificationOpensATurn(obj)
      this.closeTheTurnItsStopEnded(t, aCommandRunsATurn)
    }
    if (aTaskNotificationOpensATurn(obj)) {
      if (!t.caughtUp) endTheTurnItsRecordsEnded(t.turns, t.historyTurnEnded)
      const before = t.turns.open()
      t.turns.promptWithNoLine(recordTime(obj))
      if (t.turns.open() !== before) t.replyDone = false
    }
    this.noteTaskLabels(t, obj)
    if (obj.type === 'user') {
      this.ingestSpawnAck(t, obj)
      this.ingestToolDone(t, obj)
    }
    this.ingestTaskEnd(t, obj)
    const live = t.caughtUp || t.fresh || recTs >= t.bindMs
    const output = commandOutputOf(obj)
    this.followOwnPick(t, obj, output?.text, live)
    if (output && t.caughtUp) this.emit('command-output', { tabId: t.info.tabId, ...output })
    if (aCommandRanLocallyOrIsUnknown(obj))
      this.emit('command-ran-locally-or-unknown', { tabId: t.info.tabId })
    if (obj.type === 'user' && !obj.isMeta && !compactionSummary(obj)) {
      const c = obj.message?.content
      let raw: string | null = null
      let hasImage = false
      if (typeof c === 'string') raw = c
      else if (Array.isArray(c)) {
        const text = c.find((x): x is TextBlock => x?.type === 'text')
        if (text?.text) raw = text.text
        hasImage = c.some((x) => x?.type === 'image')
      }
      if (raw?.startsWith('<bash-input>')) t.escEndedEveryTurnRead = false
      if (raw !== null && INTERRUPT_TEXTS.has(raw) && mainThread) {
        t.escEndedEveryTurnRead = true
        if (t.caughtUp || (isFinite(recTs) && recTs >= t.resetMs)) {
          const at = isFinite(recTs) ? recTs : Date.now()
          if (at > t.lastInterruptTs) t.lastInterruptTs = at
          t.turnStoppedWithEsc = t.turns.open()
          return this.anotherTurnBeganSinceItsHook(t, obj.promptId) ? null : 'interrupt'
        }
        return null
      }
      const cls = raw !== null ? classifyUserPrompt(raw) : null
      const named = raw !== null && whoTyped(obj, raw) ? cls : null
      if (named) t.titles.notePrompt(named)
      const asksClaude = mainThread && !commandEcho(obj, raw) && !aNoteClaudeStartsNoTurnFrom(obj)
      if ((cls?.genuine || hasImage) && asksClaude) {
        activity = 'user'
        if (
          (t.caughtUp || (isFinite(recTs) && recTs >= t.resetMs)) &&
          this.runtime.isHeldByBackground(t.info.tabId) &&
          !this.askedBeforeItsLastStop(t, recordTime(obj))
        ) {
          this.applyStatus(t, 'working')
        }
      }
    }
    if (obj.type === 'assistant' && obj.message?.usage) {
      t.meter.add(obj, mainThread)
    }
    const content = obj.message?.content
    if (obj.type === 'assistant' && Array.isArray(content)) {
      if (mainThread) activity = 'assistant'
      const liveNow = t.caughtUp || (isFinite(recTs) && recTs >= t.bindMs)
      for (const b of content) {
        if (!b || b.type !== 'tool_use') continue
        if (liveNow && typeof b.id === 'string') {
          if (t.openTools.size >= UNACKED_TOOL_CAP)
            t.openTools.delete(t.openTools.keys().next().value as string)
          t.openTools.set(b.id, { name: b.name, input: b.input ?? {}, main: mainThread })
        }
        const command = b.input?.command
        const shellWrites =
          b.name === 'Bash' && liveNow && typeof command === 'string' && BASH_WRITES.test(command)
        // CC§2
        const raw = toolFilePath(b.input)
        const fp = raw ? this.resolvePath(t, raw) : null
        if (!fp && !shellWrites) continue
        const at = isFinite(recTs) ? recTs : Date.now()
        const noteIt = (result?: ToolResultBlock, record?: TranscriptRecord): void => {
          if (shellWrites && !(result && record && neverRan(b.name, result, record))) t.liveWrites++
          if (result?.is_error === true || !fp) return
          const ranAt = Date.parse((record ?? obj).timestamp ?? '')
          const ranNow = t.caughtUp || t.fresh || ranAt >= t.historyBeforeMs
          if (t.touched.noteToolCall(b.name, b.input, fp, at, !ranNow) && ranNow) t.liveWrites++
        }
        if (typeof b.id !== 'string') noteIt()
        else {
          if (t.notedOnceItRan.size >= UNACKED_TOOL_CAP)
            t.notedOnceItRan.delete(t.notedOnceItRan.keys().next().value as string)
          t.notedOnceItRan.set(b.id, noteIt)
        }
      }
    }
    if (activity) t.lastTalkAt = recordTime(obj)
    return activity
  }

  private sidecarOf(jsonlPath: string): string {
    return jsonlPath.replace(/\.jsonl$/, '.title')
  }

  private recompute(t: Tracked): void {
    const touched = [...t.touched.files].map(([abs, acc]) => touchedItem(abs, acc))
    const files = capTouched(t.real.merge(touched))

    t.info.title = t.titles.title(t.sidecarTitle)
    t.info.files = files
    const { lastTouched, lastWritten } = t.touched
    t.info.lastTouched = lastTouched ? (t.real.of(lastTouched) ?? undefined) : undefined
    t.info.lastWritten = lastWritten ? (t.real.of(lastWritten) ?? undefined) : undefined
    if (t.liveWrites && !t.real.findingAWrite(touched)) t.info.liveWrites = t.liveWrites
    t.info.usage = t.meter.usage()
    t.info.updatedAt = Date.now()
    this.updateSoon()
  }
}
