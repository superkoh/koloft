import { labelsOf } from '@core/agent/ask'
import { jsonRecord, nonEmptyString, record } from '@core/unknownValue'
import {
  pickWithNote,
  type AskedLine,
  type AskedQuestion,
  type TurnInOrder,
  type TurnLine
} from '@shared/turns'
import { itemIdOf } from './codexObservation'

// CODEX§20
export const ROLLOUT_LINES_ABOUT_QUESTIONS =
  '"payload":\\{"type":"(item_completed".*(UserMessage|AgentMessage)|(function_call|custom_tool_call)".*request_user_input|function_call_output".*answers|verified_answer")'

export type MessageOrQuestion = { messageId: string } | AskedLine

interface Asked {
  callId: unknown
  ids: unknown[]
  line: AskedLine
}

const NONE_OF_THE_ABOVE = 'None of the above'
const NOTE = 'user_note: '

// CODEX§20
function ownersAnswer(given: string): string | undefined {
  const at = given.indexOf(NOTE)
  const pick = (at < 0 ? given : given.slice(0, at)).trim()
  const note = at < 0 ? '' : given.slice(at + NOTE.length).trim()
  return nonEmptyString(note && pick === NONE_OF_THE_ABOVE ? note : pickWithNote(pick, note))
}

const CALLS_THE_QUESTION_TOOL = /request_user_input\s*\(/
const A_FIELD_OF_A_QUESTION = /\b(question|label|description)"?\s*:\s*("(?:[^"\\]|\\.)*")/g

function jsonText(literal: string): string | undefined {
  try {
    return JSON.parse(literal)
  } catch {
    return undefined
  }
}

// CODEX§20
function questionsInJavaScript(source: string): AskedQuestion[] {
  if (!CALLS_THE_QUESTION_TOOL.test(source)) return []
  const questions: AskedQuestion[] = []
  for (const [, field, literal] of source.matchAll(A_FIELD_OF_A_QUESTION)) {
    const text = jsonText(literal)
    const options = questions.at(-1)?.options
    if (text === undefined) continue
    if (field === 'question') questions.push({ question: text, options: [] })
    else if (field === 'label') options?.push({ label: text })
    else if (options?.length) options[options.length - 1].description = text
  }
  return questions
}

// CODEX§20
const isVerified = (verified: string, { question }: AskedQuestion): boolean =>
  verified === question || verified.startsWith(`${question}\n`)

// CODEX§20
export function questionsInRollout(lines: string[]): MessageOrQuestion[] {
  const found: MessageOrQuestion[] = []
  const asks: Asked[] = []
  const ask = (at: number, callId: unknown, ids: unknown[], questions: AskedQuestion[]): void => {
    if (!questions.length) return
    const line: AskedLine = { who: 'question', questions, at }
    found.push(line)
    asks.push({ callId, ids, line })
  }
  for (const raw of lines) {
    const { type, timestamp, payload } = jsonRecord(raw)
    const p = record(payload)
    const at = Date.parse(String(timestamp)) || 0
    if (p.type === 'item_completed') {
      const item = record(p.item)
      if (item.type === 'UserMessage' || item.type === 'AgentMessage')
        found.push({ messageId: String(item.id) })
    } else if (p.type === 'function_call' && p.name === 'request_user_input') {
      const { questions } = jsonRecord(p.arguments)
      const asked = (Array.isArray(questions) ? questions : []).map(record)
      ask(
        at,
        p.call_id,
        asked.map((q) => q.id),
        asked.map((q) => ({ question: String(q.question), options: labelsOf(q.options) }))
      )
    } else if (p.type === 'custom_tool_call' && typeof p.input === 'string') {
      ask(at, p.call_id, [], questionsInJavaScript(p.input))
    } else if (p.type === 'function_call_output') {
      const answers = record(jsonRecord(p.output).answers)
      const answered = asks.find((a) => a.callId === p.call_id)
      answered?.line.questions.forEach((q, i) => {
        const given = record(answers[String(answered.ids[i])]).answers
        if (Array.isArray(given)) q.answer = ownersAnswer(given.join('\n'))
      })
    } else if (type === 'retained_context' && p.type === 'verified_answer') {
      const verified = (Array.isArray(p.questions) ? p.questions : []).map(record).map((q) => ({
        question: String(q.question),
        options: [],
        answer: ownersAnswer(String(q.answer))
      }))
      const answered = asks.findLast(
        ({ callId, line }) =>
          callId === p.call_id ||
          (line.questions.every((q) => q.answer === undefined) &&
            verified.every((v) => line.questions.some((q) => isVerified(v.question, q))))
      )
      if (answered)
        for (const q of answered.line.questions)
          q.answer = verified.find((v) => isVerified(v.question, q))?.answer ?? q.answer
      else ask(at, p.call_id, [], verified)
    }
  }
  return found
}

const messageIdOf = (line: TurnLine): string | undefined =>
  line.who === 'question' ? undefined : itemIdOf(line)

export function storedThenLive(stored: TurnInOrder[], live: TurnInOrder[]): TurnInOrder[] {
  const heardLive = new Set(live.flatMap((turn) => turn.lines.map(messageIdOf)))
  heardLive.delete(undefined)
  const beforeLive: TurnInOrder[] = []
  for (const turn of stored) {
    const liveFrom = turn.lines.findIndex((line) => heardLive.has(messageIdOf(line)))
    if (liveFrom < 0) beforeLive.push(turn)
    else {
      if (liveFrom > 0) beforeLive.push({ lines: turn.lines.slice(0, liveFrom) })
      break
    }
  }
  return [...beforeLive, ...live]
}

export function withQuestions(turns: TurnInOrder[], inRollout: MessageOrQuestion[]): TurnInOrder[] {
  const placeOf = new Map<string, { lines: TurnLine[]; line: TurnLine }>()
  for (const { lines } of turns)
    for (const line of lines) {
      const id = messageIdOf(line)
      if (id) placeOf.set(id, { lines, line })
    }
  let after: { lines: TurnLine[]; line: TurnLine } | undefined
  for (const next of inRollout) {
    if ('messageId' in next) after = placeOf.get(next.messageId) ?? after
    else if (after) {
      after.lines.splice(after.lines.indexOf(after.line) + 1, 0, next)
      after = { lines: after.lines, line: next }
    }
  }
  return turns
}
