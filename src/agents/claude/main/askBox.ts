import type { AskPayload } from '@shared/sessionEvent'
import { str } from '@core/whatItDid'
import { record } from '@core/unknownValue'
import {
  asInAToolName,
  mcpServerOf,
  toolFilePath,
  withoutMcpServer,
  WRITE_TOOLS
} from './claudeTouchedFiles'

export const A_BOX_THAT_SHOWS_NO_ASK = 'a box that shows no ask'
export const NO_BOX = null

export type BoxWords = string | typeof NO_BOX

type Fits = 'yes' | 'no' | 'maybe'

// CC§14
const NAMES_NO_QUESTION = 'input needed'
const NAMES_NO_APPROVAL = 'permission prompt'
const NAMED_IN_FULL_UP_TO = 700
const ONE_FILE = /^approve ([^:]+): (.*)$/
const NAMED_BY_THE_TOOL_ALONE: Record<string, string> = {
  ExitPlanMode: 'approve plan',
  NotebookEdit: 'approve Edit Notebook',
  WebSearch: 'approve Web Search',
  Skill: 'approve Skill'
}
const NAMES_ANOTHER_TOOL = new RegExp(
  `^(?!approve )|^(?:${Object.values(NAMED_BY_THE_TOOL_ALONE).join('|')})$|^approve (?:Bash|Read|Write|Update|Create|Fetch): | \\(MCP\\)$`
)

const onOneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

function questionWords(input: Record<string, unknown>): string {
  const [first] = Array.isArray(input.questions) ? input.questions.map(record) : []
  const labels = Array.isArray(first?.options) ? first.options.map((o) => record(o)?.label) : []
  return `answer: ${str(first?.question) ?? ''} (${labels.join(' · ')})`
}

// CC§14
function wordsOf({ tool_name: tool = '', tool_input: input = {} }: AskPayload): string | undefined {
  if (tool === 'AskUserQuestion') return questionWords(input)
  if (NAMED_BY_THE_TOOL_ALONE[tool]) return NAMED_BY_THE_TOOL_ALONE[tool]
  if (tool === 'Bash') return `approve Bash: ${str(input.command) ?? ''}`
  if (tool === 'WebFetch') return `approve Fetch: ${str(input.url) ?? ''}`
  if (tool === 'Read') return `approve Read: ${toolFilePath(input) ?? ''}`
  if (WRITE_TOOLS.has(tool)) return `approve Write: ${toolFilePath(input) ?? ''}`
  const server = mcpServerOf(tool)
  return server && `approve ${server} - ${withoutMcpServer(tool)} (MCP)`
}

// CC§14
function fitsTheMcpTool(said: string, expected: string, server: string): Fits {
  const asATool = asInAToolName(said)
  if (asATool === asInAToolName(expected)) return 'yes'
  const ofItsServer = asATool.startsWith(asInAToolName(`approve ${server} - `))
  return ofItsServer && said.endsWith('(MCP)') ? 'maybe' : 'no'
}

// CC§14
export function fits(words: string, ask: AskPayload): Fits {
  if (words === A_BOX_THAT_SHOWS_NO_ASK) return 'no'
  const said = onOneLine(words)
  const expected = onOneLine(wordsOf(ask) ?? '')
  const tool = ask.tool_name ?? ''
  if (!said) return 'maybe'
  if (said === NAMES_NO_QUESTION || said === NAMES_NO_APPROVAL) {
    const ofItsKind = (said === NAMES_NO_QUESTION) === (tool === 'AskUserQuestion')
    return ofItsKind && (!expected || expected.length > NAMED_IN_FULL_UP_TO) ? 'maybe' : 'no'
  }
  if (said === expected) return 'yes'
  if (WRITE_TOOLS.has(tool) && !NAMED_BY_THE_TOOL_ALONE[tool]) {
    const [, verb, file] = ONE_FILE.exec(said) ?? []
    return verb !== 'Read' && file === ONE_FILE.exec(expected)?.[2] ? 'yes' : 'no'
  }
  if (!expected) return NAMES_ANOTHER_TOOL.test(said) ? 'no' : 'maybe'
  const server = mcpServerOf(tool)
  return server ? fitsTheMcpTool(said, expected, server) : 'no'
}

// CC§14
export function theOneInTheBox<T extends { payload: AskPayload }>(
  words: string,
  asks: T[]
): T | undefined {
  const those = (fit: Fits): T[] => asks.filter((a) => fits(words, a.payload) === fit)
  const sure = those('yes')
  const [only, another] = sure.length ? sure : those('maybe')
  return another ? undefined : only
}

// CC§14
const BOX_TOP = /^\s*─{10,}\s*$/
const AROUND_WHAT_IT_ASKS = /^\s*╌{10,}\s*$/
const FIRST_CHOICE = /^[\s❯]*1\. Yes/
const TOO_LITTLE_TO_TELL = 40
const PART_OF_A_FILE = / · [^/]*\)\s*$/

export type Look = 'this' | 'another' | 'cannot-tell'

// CC§14
function whatTheBoxDraws(lines: string[]): { text: string; whole: boolean } | undefined {
  const above = (end: number, line: RegExp): number =>
    lines.findLastIndex((l, i) => i < end && line.test(l))
  const choices = above(lines.length, FIRST_CHOICE)
  const top = above(choices, BOX_TOP)
  const end = above(choices, AROUND_WHAT_IT_ASKS)
  const start = above(end, AROUND_WHAT_IT_ASKS)
  if (end < 0 || start < top) return undefined
  const drawn = lines.slice(start + 1, end).map((l) => l.replace(/^\s*│/, ''))
  return { text: drawn.join(''), whole: start >= 0 }
}

const keysAndValues = (value: unknown): string =>
  value !== null && typeof value === 'object'
    ? Object.entries(value)
        .map(([k, v]) => (Array.isArray(value) ? '' : k) + keysAndValues(v))
        .join('')
    : String(value)

// CC§14
export function looksLike(
  lines: string[],
  { tool_name: tool = '', tool_input: input = {} }: AskPayload
): Look {
  const box = whatTheBoxDraws(lines)
  const isMcp = !!mcpServerOf(tool)
  const text = isMcp
    ? keysAndValues(input)
    : tool === 'Bash'
      ? str(input.command)
      : tool === 'Read' && `Read(${toolFilePath(input) ?? ''})`
  if (!box || typeof text !== 'string') return 'cannot-tell'
  const bare = (t: string): string => t.replace(isMcp ? /[^\p{L}\p{N}]+/gu : /\s+/g, '')
  const drawn = bare(tool === 'Read' ? box.text.replace(PART_OF_A_FILE, ')') : box.text)
  const asked = bare(text)
  if (box.whole ? asked === drawn : asked.endsWith(drawn))
    return box.whole || drawn.length >= TOO_LITTLE_TO_TELL ? 'this' : 'cannot-tell'
  return box.text.includes('…') ? 'cannot-tell' : 'another'
}
