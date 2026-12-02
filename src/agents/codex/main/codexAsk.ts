import { ESC, labelsOf, type AnswerKeys, type Option, type Question } from '@core/agent/ask'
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

const TOOL_PARAMS_ON_SCREEN = 3
const TOOL_PARAM_VALUE_ON_SCREEN_CHARS = 60
const CUT_SHORT = '...'

function jsonAsCodexShowsIt(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(jsonAsCodexShowsIt).join(', ')}]`
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .map(([key, v]) => `${JSON.stringify(key)}: ${jsonAsCodexShowsIt(v)}`)
      .join(', ')}}`
  return JSON.stringify(value) ?? 'null'
}

function toolParamAsCodexShowsIt(value: unknown): string {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ') : jsonAsCodexShowsIt(value)
  return text.length > TOOL_PARAM_VALUE_ON_SCREEN_CHARS
    ? text.slice(0, TOOL_PARAM_VALUE_ON_SCREEN_CHARS - CUT_SHORT.length) + CUT_SHORT
    : text
}

// CODEX§26
function toolParamLines(raw: unknown): string[] {
  return (Array.isArray(raw) ? raw : []).slice(0, TOOL_PARAMS_ON_SCREEN).flatMap((p) => {
    const x = (p ?? {}) as { display_name?: unknown; value?: unknown }
    return typeof x.display_name === 'string'
      ? [`${x.display_name}: ${toolParamAsCodexShowsIt(x.value)}`.trimEnd()]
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
  const params = toolParamLines(meta.tool_params_display)
  return {
    question: [p.message, ...(params.length ? ['', ...params] : [])].join('\n'),
    options,
    takesOwnWords: false,
    picksSeveral: false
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
