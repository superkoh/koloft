import { ESC, labelsOf, type AnswerKeys, type Question } from '@core/agent/ask'
import { keysFor, typedPieces } from '@core/typeKeys'

// CODEX§20
export function codexQuestionOf(
  method: string,
  p: Record<string, unknown>
): { questions: Question[] } | undefined {
  if (method === 'item/tool/requestUserInput') {
    const raw = Array.isArray(p.questions) ? p.questions : []
    const questions = raw.flatMap((x): Question[] => {
      const q = (x ?? {}) as { question?: unknown; options?: unknown; isOther?: unknown }
      const options = labelsOf(q.options)
      return typeof q.question === 'string' && options.length
        ? [
            {
              question: q.question,
              options,
              takesOwnWords: q.isOther === true,
              picksSeveral: false
            }
          ]
        : []
    })
    return raw.length && questions.length === raw.length ? { questions } : undefined
  }
  if (method !== 'mcpServer/elicitation/request' || p.mode !== 'form') return undefined
  const schema = (p.requestedSchema ?? {}) as { properties?: Record<string, { enum?: unknown }> }
  const fields = Object.values(schema.properties ?? {})
  const options = labelsOf(fields[0]?.enum)
  return fields.length === 1 && typeof p.message === 'string' && options.length
    ? {
        questions: [{ question: p.message, options, takesOwnWords: false, picksSeveral: false }]
      }
    : undefined
}

// CODEX§20
const codexAsksNoQuestionTakingSeveralPicks = (): string[] => []

// CODEX§20
const noteUnderNoneOfTheAbove = (q: Question, text: string): string[] => [
  ...keysFor([...q.options.map(() => 'Down'), 'Tab']),
  ...typedPieces(text),
  '\r'
]

// CODEX§3 CODEX§20
export const CODEX_ANSWER_KEYS: AnswerKeys = {
  yes: 'y',
  no: ESC,
  ticks: codexAsksNoQuestionTakingSeveralPicks,
  words: noteUnderNoneOfTheAbove
}
