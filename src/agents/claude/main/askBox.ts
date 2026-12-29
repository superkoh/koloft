import path from 'path'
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
const BOX_TOP = /^\s{0,3}─{10,}/
const AROUND_WHAT_IT_ASKS = /^\s{0,3}╌{10,}/
const AS_WIDE_AS_THE_BOX = /^\s{0,3}(?:─{10,}|╌{10,})/
const TWO_COLUMNS_WIDE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Emoji_Presentation}\u3000-\u303f\uff01-\uff60]/u
const FIRST_CHOICE = /^[\s❯]*1\. /
const PICKS_AN_ANSWER = /\bto navigate\b/
const ASKS_ABOUT_A_PLAN = /liketoproceed\?$/
const ASKS_TO_LET_A_TOOL_RUN = /Doyouwantto.*\?$/
const ASKS_ABOUT_A_FILE = /Doyouwantto(?:create|overwrite|makethiseditto)(.*)\?$/
const TOO_LITTLE_TO_TELL = 40
const PART_OF_A_FILE = / · [^/]*\)\s*$/

export type Look = 'this' | 'another' | 'cannot-tell'

interface Drawn {
  text: string
  whole: boolean
}

interface Box {
  kind: 'question' | 'plan' | 'tool' | 'unknown'
  belowItsTitle?: string
  inside?: Drawn
  asks: string
}

const joined = (lines: string[]): string => lines.map((l) => l.replace(/^\s*│/, '')).join('')

const withoutSpaces = (text: string): string => text.replace(/\s+/g, '')

function firstColumns(line: string, columns: number): string {
  const letters = Array.from(line)
  let used = 0
  const end = letters.findIndex((c) => (used += TWO_COLUMNS_WIDE.test(c) ? 2 : 1) > columns)
  return end < 0 ? line : letters.slice(0, end).join('')
}

// CC§14
function boxOn(screen: string[]): Box | undefined {
  const above = (end: number, line: RegExp): number =>
    screen.findLastIndex((l, i) => i < end && line.test(l))
  const choices = above(screen.length, FIRST_CHOICE)
  if (choices < 0) return undefined
  const top = above(choices, BOX_TOP)
  const edge = screen[top] ?? screen.findLast((l) => AS_WIDE_AS_THE_BOX.test(l))
  const width = AS_WIDE_AS_THE_BOX.exec(edge ?? '')?.[0].length
  const lines = width ? screen.map((l) => firstColumns(l, width)) : screen
  const title = lines.findIndex((l, i) => i > top && l.trim())
  const belowItsTitle = (end: number): string | undefined =>
    top < 0 ? undefined : joined(lines.slice(title + 1, end))
  if (lines.slice(choices).some((l) => PICKS_AN_ANSWER.test(l))) {
    const text = belowItsTitle(choices) ?? joined(lines.slice(0, choices))
    return { kind: 'question', inside: { text, whole: top >= 0 }, asks: '' }
  }
  const end = above(choices, AROUND_WHAT_IT_ASKS)
  const start = above(end, AROUND_WHAT_IT_ASKS)
  const asks = withoutSpaces(joined(lines.slice(Math.max(end, top) + 1, choices)))
  const kind = ASKS_ABOUT_A_PLAN.test(asks)
    ? 'plan'
    : ASKS_TO_LET_A_TOOL_RUN.test(asks)
      ? 'tool'
      : 'unknown'
  if (end < top || end < 0) return { kind, asks }
  return {
    kind,
    belowItsTitle: start > top ? belowItsTitle(start) : undefined,
    inside: { text: joined(lines.slice(start + 1, end)), whole: start > top },
    asks
  }
}

const keysAndValues = (value: unknown): string =>
  value !== null && typeof value === 'object'
    ? Object.entries(value)
        .map(([k, v]) => (Array.isArray(value) ? '' : k) + keysAndValues(v))
        .join('')
    : String(value)

function sameText(box: Drawn, asked: string, bare = withoutSpaces): Look {
  const drawn = bare(box.text)
  if (box.whole ? bare(asked) === drawn : bare(asked).endsWith(drawn))
    return box.whole || drawn.length >= TOO_LITTLE_TO_TELL ? 'this' : 'cannot-tell'
  return box.text.includes('…') ? 'cannot-tell' : 'another'
}

// CC§14
function sameFile(box: Box, file: string, folder: string | undefined): Look {
  const name = ASKS_ABOUT_A_FILE.exec(box.asks)?.[1]
  if (name === undefined) return box.kind === 'tool' ? 'another' : 'cannot-tell'
  if (name !== withoutSpaces(path.posix.basename(file)))
    return name.includes('…') ? 'cannot-tell' : 'another'
  const drawn = box.belowItsTitle && withoutSpaces(box.belowItsTitle)
  if (!drawn || drawn.includes('…')) return 'cannot-tell'
  if (drawn.startsWith('/')) return drawn.startsWith(withoutSpaces(file)) ? 'this' : 'another'
  if (!folder) return 'cannot-tell'
  return drawn === withoutSpaces(path.posix.relative(folder, file)) ? 'this' : 'another'
}

function sameQuestion(box: Box, input: Record<string, unknown>): Look {
  const questions = Array.isArray(input.questions) ? input.questions.map(record) : []
  const drawn = withoutSpaces(box.inside!.text)
  const looks = questions.map((q): Look => {
    const asked = withoutSpaces(str(q?.question) ?? '')
    const mayBeIt = !box.inside!.whole && asked && drawn.endsWith(asked)
    return mayBeIt ? 'cannot-tell' : sameText(box.inside!, asked)
  })
  return looks.find((l) => l !== 'another') ?? 'another'
}

export const showsABox = (screen: string[]): boolean => !!boxOn(screen)

// CC§14
export function looksLike(
  lines: string[],
  { tool_name: tool = '', tool_input: input = {}, cwd }: AskPayload
): Look {
  const box = boxOn(lines)
  if (!box) return 'cannot-tell'
  const kind = tool === 'AskUserQuestion' ? 'question' : tool === 'ExitPlanMode' ? 'plan' : 'tool'
  if (box.kind !== 'unknown' && box.kind !== kind) return 'another'
  if (box.kind === 'question') return sameQuestion(box, input)
  if (kind !== 'tool') return 'cannot-tell'
  const file = toolFilePath(input) ?? ''
  if (WRITE_TOOLS.has(tool)) return sameFile(box, file, cwd)
  if (ASKS_ABOUT_A_FILE.test(box.asks)) return 'another'
  const { inside } = box
  if (!inside) return 'cannot-tell'
  if (tool === 'Bash') return sameText(inside, str(input.command) ?? '')
  if (tool === 'WebFetch')
    return sameText(inside, `url: ${str(input.url)} prompt: ${str(input.prompt)}`)
  if (tool === 'Read') {
    const text = inside.text.replace(PART_OF_A_FILE, ')')
    return sameText({ ...inside, text }, `Read(${file})`)
  }
  return mcpServerOf(tool)
    ? sameText(inside, keysAndValues(input), (t) => t.replace(/[^\p{L}\p{N}]+/gu, ''))
    : 'cannot-tell'
}
