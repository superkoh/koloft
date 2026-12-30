import {
  ESC,
  labelsOf,
  questionAnswers,
  refusesTheQuestions,
  yesOrNo,
  type AnswerKeys,
  type Option,
  type Question,
  type QuestionAnswer
} from '@core/agent/ask'
import { record } from '@core/unknownValue'
import { keysFor, typedPieces } from '@core/typeKeys'

const ALLOW: Option = { label: 'Allow', description: 'Run the tool and continue' }
const ALLOW_FOR_THIS_SESSION: Option = {
  label: 'Allow for this session',
  description: 'Run the tool and remember this choice for this session'
}
const ALWAYS_ALLOW: Option = {
  label: 'Always allow',
  description: 'Run the tool and remember this choice for future tool calls'
}
const CANCEL: Option = { label: 'Cancel', description: 'Cancel this tool call' }

// CODEX§26
function toolApprovalOptions(persist: unknown): Option[] | undefined {
  if (persist === undefined) return [ALLOW, CANCEL]
  const remembersBoth =
    Array.isArray(persist) &&
    persist.length === 2 &&
    persist.includes('session') &&
    persist.includes('always')
  return remembersBoth ? [ALLOW, ALLOW_FOR_THIS_SESSION, ALWAYS_ALLOW, CANCEL] : undefined
}

function jsonAsCodexShowsIt(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(jsonAsCodexShowsIt).join(', ')}]`
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .map(([key, v]) => `${JSON.stringify(key)}: ${jsonAsCodexShowsIt(v)}`)
      .join(', ')}}`
  return JSON.stringify(value) ?? 'null'
}

function toolParamAsCodexShowsIt(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\r?\n/g, ' ') : jsonAsCodexShowsIt(value)
}

// CODEX§26
function everyToolParamLine(raw: unknown): string[] {
  return (Array.isArray(raw) ? raw : []).flatMap((p) => {
    const x = (p ?? {}) as { display_name?: unknown; value?: unknown }
    return typeof x.display_name === 'string'
      ? [`${x.display_name}: ${toolParamAsCodexShowsIt(x.value)}`]
      : []
  })
}

// CODEX§26
function toolApprovalOf(p: Record<string, unknown>): Question | undefined {
  const meta = (p._meta ?? {}) as {
    codex_approval_kind?: unknown
    persist?: unknown
    tool_params_display?: unknown
  }
  const schema = (p.requestedSchema ?? {}) as { properties?: Record<string, unknown> }
  if (meta.codex_approval_kind !== 'mcp_tool_call' || typeof p.message !== 'string') return
  if (Object.keys(schema.properties ?? {}).length) return
  const options = toolApprovalOptions(meta.persist)
  if (!options) return
  const params = everyToolParamLine(meta.tool_params_display)
  return {
    question: [p.message, ...(params.length ? ['', ...params] : [])].join('\n'),
    options,
    takesOwnWords: false,
    picksSeveral: false,
    approvesATool: true
  }
}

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
  const toolApproval = toolApprovalOf(p)
  if (toolApproval) return { questions: [toolApproval] }
  const schema = (p.requestedSchema ?? {}) as { properties?: Record<string, { enum?: unknown }> }
  const fields = Object.values(schema.properties ?? {})
  const options = labelsOf(fields[0]?.enum)
  return fields.length === 1 && typeof p.message === 'string' && options.length
    ? {
        questions: [{ question: p.message, options, takesOwnWords: false, picksSeveral: false }]
      }
    : undefined
}

export type AnswerById =
  { result: unknown } | { interruptTurn: { threadId: unknown; turnId: unknown } }

export const CLOSES_THE_QUESTIONS = Symbol('closes the questions')

const NONE_OF_THE_ABOVE = 'None of the above'

const wordsOf = (q: Question, a: QuestionAnswer): string[] => {
  if ('words' in a) return [NONE_OF_THE_ABOVE, `user_note: ${a.words}`]
  const picks = 'pick' in a ? [a.pick] : a.picks
  return picks.map((n) => q.options[n - 1]!.label)
}

// CODEX§26
const FORM_ANSWERS_OF_A_TOOL_APPROVAL = new Map<Option, unknown>([
  [ALLOW, null],
  [ALLOW_FOR_THIS_SESSION, { persist: 'session' }],
  [ALWAYS_ALLOW, { persist: 'always' }]
])
const CANCELLED_FORM = { action: 'cancel', content: null, _meta: null }

function formAnswerOf(p: Record<string, unknown>, q: Question, pick: number): unknown {
  const option = q.options[pick - 1]!
  if (toolApprovalOf(p))
    return FORM_ANSWERS_OF_A_TOOL_APPROVAL.has(option)
      ? {
          action: 'accept',
          content: null,
          _meta: FORM_ANSWERS_OF_A_TOOL_APPROVAL.get(option)
        }
      : CANCELLED_FORM
  const [field] = Object.keys(record(record(p.requestedSchema).properties))
  return { action: 'accept', content: { [field!]: option.label }, _meta: null }
}

function approvalAnswerOf(method: string, p: Record<string, unknown>, yes: boolean): unknown {
  if (method !== 'item/permissions/requestApproval') return { decision: yes ? 'accept' : 'cancel' }
  return { permissions: yes ? p.permissions : {}, scope: 'turn' }
}

// CODEX§49
export function codexAnswerById(
  { method, params }: { method: string; params: Record<string, unknown> },
  reply: string | typeof CLOSES_THE_QUESTIONS
): AnswerById | undefined {
  const closes = reply === CLOSES_THE_QUESTIONS
  if (method.endsWith('/requestApproval'))
    return closes
      ? undefined
      : { result: approvalAnswerOf(method, params, yesOrNo(reply) === 'yes') }
  const questions = codexQuestionOf(method, params)?.questions
  if (!questions) return undefined
  const isAForm = method === 'mcpServer/elicitation/request'
  if (closes || refusesTheQuestions(questions, reply))
    return isAForm
      ? { result: CANCELLED_FORM }
      : { interruptTurn: { threadId: params.threadId, turnId: params.turnId } }
  const answers = questionAnswers(questions, reply)
  if (!answers) return undefined
  if (isAForm) {
    const [answer] = answers
    return answer && 'pick' in answer
      ? { result: formAnswerOf(params, questions[0]!, answer.pick) }
      : undefined
  }
  const ids = (params.questions as { id: string }[]).map((q) => q.id)
  return {
    result: {
      answers: Object.fromEntries(
        answers.map((a, i) => [ids[i], { answers: wordsOf(questions[i]!, a) }])
      )
    }
  }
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
  refuse: () => [ESC],
  ticks: codexAsksNoQuestionTakingSeveralPicks,
  words: noteUnderNoneOfTheAbove
}
