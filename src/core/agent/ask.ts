export interface Option {
  label: string
  description?: string
}

export interface Question {
  question: string
  options: Option[]
  ownWords?: true
  multiSelect?: true
  fewest?: number
  most?: number
}

export interface CodexApproval {
  id: string | number
  command?: string
  reason?: string
  file?: string
  read?: true
  plan?: true
}

export interface Asked {
  questions: Question[]
}

export interface CodexQuestion extends Asked {
  id: string | number
}

export interface SentAnswer {
  error?: string
  watch?: boolean
}

export const YES = /^(y|yes|ok|okay|approve|1)[.!]?$/i
export const NO = /^(n|no|deny|3)[.!]?$/i
export const REFUSAL = /^(no|deny)\b/i

export const REPLY_YES_OR_NO = 'Reply yes or no.'

export const ESC = '\x1b'

// CODEX§3
export function codexKeyFor(reply: string): string | undefined {
  const text = reply.trim()
  if (YES.test(text)) return 'y'
  if (NO.test(text)) return ESC
  return undefined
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
  if (!q.multiSelect) {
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
  if (qs.length === 1) return [all.join(qs[0]!.multiSelect ? ', ' : ' ')]
  return all.length === qs.length ? all : undefined
}

export function replyLines(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
}

export const fewestOf = (q: Question): number => q.fewest ?? 1
export const mostOf = (q: Question): number => q.most ?? q.options.length

export type QuestionAnswer = { pick: number } | { picks: number[] } | { words: string }

function answerTo(q: Question, line: string): QuestionAnswer | undefined {
  const picks = picksFor(q, line)
  if (!picks) return q.ownWords && line ? { words: line } : undefined
  if (!q.multiSelect) return { pick: picks[0]! }
  return picks.length >= fewestOf(q) && picks.length <= mostOf(q) ? { picks } : undefined
}

// CODEX§20 AGY§14
export function questionAnswers(q: Asked, reply: string): QuestionAnswer[] | undefined {
  const lines = linesPerQuestion(q.questions, reply)
  if (!lines) return undefined
  const answers = q.questions.map((x, i) => answerTo(x, lines[i]))
  return answers.every((a): a is QuestionAnswer => a !== undefined) ? answers : undefined
}

export interface AnswerKeys {
  ticks(q: Question, picks: number[]): string[]
  words(q: Question, text: string): string[]
}

function keysOf(keys: AnswerKeys, q: Question, a: QuestionAnswer): string[] {
  if ('pick' in a) return [String(a.pick)]
  if ('picks' in a) return keys.ticks(q, a.picks)
  return keys.words(q, a.words)
}

export function answerKeys(keys: AnswerKeys, q: Asked, answers: QuestionAnswer[]): string[] {
  return answers.flatMap((a, i) => keysOf(keys, q.questions[i]!, a))
}
