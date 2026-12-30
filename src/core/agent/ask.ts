import type { SessionStatus } from '@shared/types'
import type { ToolCall } from '@core/moment'
import type { ModeClass } from './sessionBackends'

export interface Option {
  label: string
  description?: string
}

export interface Question {
  question: string
  options: Option[]
  takesOwnWords: boolean
  picksSeveral: boolean
  approvesATool?: true
}

export type AskWhat =
  | { kind: 'questions'; questions: Question[] }
  | { kind: 'plan'; plan?: string }
  | {
      kind: 'approval'
      command?: string
      file?: { path: string; reads: boolean }
      tool?: { name: string; nameWithoutItsServer: string }
      input?: string
      reason?: string
    }

export const PLAN_IS_IN_ITS_SESSION = 'Open the session to read the plan.'

export function questionText(q: Pick<Question, 'question' | 'options'>): string {
  const options = q.options.map(
    (o, i) => `${i + 1}. ${o.label}${o.description ? ` — ${o.description}` : ''}`
  )
  return [q.question, ...options].join('\n')
}

export interface PendingAsk {
  id: string
  what: AskWhat
  itsBoxComesAfter?: string
}

// CC§14 CODEX§3 AGY§14
export interface NoThenWords {
  taken: 'no-then-words'
  wordsToSayOnceTheTurnIsOver: string
}

export type AnswerOutcome =
  | { taken: 'now' }
  | { taken: 'watch' }
  | NoThenWords
  | {
      refused:
        | 'no-ask'
        | 'cannot-read-it'
        | 'cannot-answer-this-kind'
        | 'on-its-way'
        | 'started-in-the-terminal'
        | 'unsent-words-in-the-way'
        | 'not-this-ask'
        | 'behind-another-ask'
        | 'only-in-the-terminal'
    }
  | { refused: 'does-not-fit-the-questions'; questions: Question[] }

export interface AskServices {
  status(): SessionStatus | undefined
  awaitsInput(): boolean
  turnOver(): boolean
  type(keys: string[], stillWanted?: () => boolean): Promise<boolean>
  ownerTouchedSince(at: number): boolean
  answered(reply: string): void
  goingIn(): void
}

export type AskReadings = Pick<AskServices, 'status' | 'awaitsInput'>

export interface AskEvents {
  gone(tabId: string): void
  changed(tabId: string): void
  asked(tabId: string, ask: PendingAsk): void
}

export interface AgentAsks {
  askNow(tabId: string): PendingAsk | undefined
  askShown(tabId: string): PendingAsk | undefined
  pendingAsk(tabId: string, s: AskReadings): Promise<PendingAsk | undefined>
  answer(
    tabId: string,
    askId: string | undefined,
    reply: string,
    s: AskServices
  ): Promise<AnswerOutcome>
  takesAReplyNow(tabId: string, s: AskServices): boolean
  closeItsQuestionsForAMessage(tabId: string, s: AskServices, from: ModeClass): Promise<boolean>
  waitsOnAnAnswerItsHookHolds(tabId: string): boolean
  askGone(tabId: string, closed: boolean): void
  toolRan(tabId: string, call: ToolCall): boolean
  forgetAsks(tabId: string): void
  answersMayComeFromElsewhere(tabId: string, on: boolean): void
  askWentUnanswered(tabId: string): boolean
  listenToAsks(events: AskEvents): () => void
}

export const A_TAKEN_ANSWER_SHOWS_WITHIN_MS = 15_000

export const AN_ASK_IS_READY_FOR_KEYS_WITHIN_MS = 6_000

const END_MARK = '(?:[.。,，~～]|[!！]+)?'
const YES_WORD =
  '(?:yes[,，]?\\s*please|yes|yeah|yep|sure|go\\s+ahead|ok|okay|approved?|lgtm|好|好的|好吧|好啊|可以|可以的|行|同意|是的|没问题)'
const NO_WORD = '(no|deny|不|不行|不要|拒绝|否)'

export const YES = new RegExp(
  `^(?:y|1|${YES_WORD}(?:(?:\\s*[,，]\\s*|\\s+)${YES_WORD})?)${END_MARK}$`,
  'i'
)
export const NO = new RegExp(`^(?:n|3|${NO_WORD})${END_MARK}$`, 'i')
const REFUSAL = new RegExp(`^${NO_WORD}${END_MARK}$`, 'i')

export const ESC = '\x1b'

export function yesOrNo(reply: string): 'yes' | 'no' | undefined {
  const text = reply.trim()
  if (YES.test(text)) return 'yes'
  if (NO.test(text)) return 'no'
  return undefined
}

export function takenAfterTheNoKey(reply: string): { taken: 'watch' } | NoThenWords {
  return yesOrNo(reply)
    ? { taken: 'watch' }
    : { taken: 'no-then-words', wordsToSayOnceTheTurnIsOver: reply.trim() }
}

export function labelsOf(raw: unknown): Option[] {
  return (Array.isArray(raw) ? raw : []).flatMap((o) => {
    const x = (o ?? {}) as { label?: unknown; description?: unknown }
    if (typeof o === 'string') return [{ label: o }]
    return typeof x.label === 'string'
      ? [
          {
            label: x.label,
            ...(typeof x.description === 'string' ? { description: x.description } : {})
          }
        ]
      : []
  })
}

function pickOf(q: Question, word: string): number {
  const pick = /^\d+$/.test(word)
    ? Number(word)
    : q.options.findIndex((o) => o.label.toLowerCase() === word.toLowerCase()) + 1
  return pick >= 1 && pick <= q.options.length ? pick : 0
}

export function picksFor(q: Question, line: string): number[] | undefined {
  if (!q.picksSeveral) {
    const pick = pickOf(q, line)
    return pick ? [pick] : undefined
  }
  const whole = pickOf(q, line)
  if (whole) return [whole]
  const picks = line
    .split(/\s*,\s*/)
    .filter(Boolean)
    .map((word) => pickOf(q, word))
  return picks.length && picks.every((n) => n > 0)
    ? [...new Set(picks)].sort((a, b) => a - b)
    : undefined
}

export function linesPerQuestion(qs: Question[], reply: string): string[] | undefined {
  const all = replyLines(reply)
  if (qs.length === 1) return [all.join(qs[0]!.picksSeveral ? ', ' : ' ')]
  return all.length === qs.length ? all : undefined
}

export function replyLines(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
}

export type QuestionAnswer = { pick: number } | { picks: number[] } | { words: string }

function answerTo(q: Question, line: string): QuestionAnswer | undefined {
  const picks = picksFor(q, line)
  if (!picks) return q.takesOwnWords && line ? { words: line } : undefined
  return q.picksSeveral ? { picks } : { pick: picks[0]! }
}

// CODEX§20 AGY§14
export function questionAnswers(qs: Question[], reply: string): QuestionAnswer[] | undefined {
  const lines = linesPerQuestion(qs, reply)
  if (!lines) return undefined
  const answers = qs.map((x, i) => answerTo(x, lines[i]))
  return answers.every((a): a is QuestionAnswer => a !== undefined) ? answers : undefined
}

export function refusesTheQuestions(qs: Question[], reply: string): boolean {
  const word = REFUSAL.exec(reply.trim())?.[1]
  return !!word && !(qs.length === 1 && picksFor(qs[0]!, word))
}

export interface AnswerKeys {
  yes: string
  no: string
  refuse(qs: Question[]): string[]
  ticks(q: Question, picks: number[]): string[]
  words(q: Question, text: string): string[]
}

function keysOf(keys: AnswerKeys, q: Question, a: QuestionAnswer): string[] {
  if ('pick' in a) return [String(a.pick)]
  if ('picks' in a) return keys.ticks(q, a.picks)
  return keys.words(q, a.words)
}

export function answerKeys(keys: AnswerKeys, qs: Question[], answers: QuestionAnswer[]): string[] {
  return answers.flatMap((a, i) => keysOf(keys, qs[i]!, a))
}
