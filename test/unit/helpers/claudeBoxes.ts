import path from 'path'
import type { AskPayload } from '../../../src/shared/sessionEvent'

export interface BoxWindow {
  columns: number
  rows: number
}

const inOneLine = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(inOneLine).join(', ')}]`
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  const pairs = Object.entries(value).map(([k, v]) => `${k}: ${inOneLine(v)}`)
  return `{ ${pairs.join(', ')} }`
}

const wrapped = (before: string, text: string, columns: number): string[] =>
  text.split('\n').flatMap((line) => {
    const pieces = line.match(new RegExp(`.{1,${columns - before.length}}`, 'gu')) ?? ['']
    return pieces.map((piece) => before + piece)
  })

const readDrawn = ({ file_path, offset, limit }: Record<string, unknown>): string => {
  const part = offset ? ` · lines ${offset}-${Number(offset) + Number(limit) - 1}` : ''
  return `Read(${file_path}${part})`
}

const argumentsDrawn = (input: object, columns: number): string[] =>
  Object.entries(input).flatMap(([key, value]) =>
    typeof value === 'string' && value.length > columns / 2
      ? [` ${key}:`, ...wrapped('   │ ', value, columns)]
      : wrapped(' ', `${key}: ${inOneLine(value)}`, columns)
  )

interface ToolBox {
  title: string[]
  inside?: string[]
  asks?: string
}

function toolBox(
  { tool_name, tool_input = {}, cwd = '/' }: AskPayload,
  words: string,
  columns: number
): ToolBox {
  const file = String(tool_input.file_path ?? tool_input.notebook_path)
  const name = path.posix.basename(file)
  const under = path.posix.relative(cwd, file)
  switch (tool_name) {
    case 'Bash':
      return {
        title: ['Bash command'],
        inside: wrapped(' │ ', String(tool_input.command), columns)
      }
    case 'Read':
      return { title: ['Read file'], inside: wrapped(' ', readDrawn(tool_input), columns) }
    case 'Write':
      return {
        title: ['Create file', under],
        inside: ['  1 x'],
        asks: `Do you want to create ${name}?`
      }
    case 'Edit':
      return {
        title: ['Edit file', under],
        inside: [' 1 -a', ' 1 +b'],
        asks: `Do you want to make this edit to ${name}?`
      }
    case 'NotebookEdit':
      return {
        title: ['Edit notebook', file, 'Replace cell contents for cell c1'],
        inside: ['  1 -1', '  1 +2'],
        asks: `Do you want to make this edit to ${name}?`
      }
    case 'WebFetch':
      return {
        title: [
          'Fetch',
          `Claude wants to fetch content from ${new URL(String(tool_input.url)).host}`
        ],
        inside: [
          ...wrapped(' ', `url: ${tool_input.url}`, columns),
          ` prompt: ${tool_input.prompt}`
        ],
        asks: 'Do you want to allow Claude to fetch this content?'
      }
  }
  const drawn = tool_name?.startsWith('mcp__') ? argumentsDrawn(tool_input, columns) : []
  return { title: [words.replace('approve ', '')], inside: drawn.length ? drawn : undefined }
}

function toolBoxLines(box: ToolBox, columns: number, tooOldToReport: boolean): string[] {
  const gap = tooOldToReport ? [] : ['']
  const around = '╌'.repeat(columns)
  return [
    '─'.repeat(columns),
    ...box.title.map((line) => ` ${line}`),
    ...gap,
    ...(box.inside ? [around, ...box.inside, around, ...gap] : []),
    ` ${box.asks ?? 'Do you want to proceed?'}`,
    ' ❯ 1. Yes',
    '   2. Yes, and don’t ask again',
    '   3. No',
    '',
    tooOldToReport ? ' Esc to cancel · Tab to amend' : ' tab to amend · esc to cancel'
  ]
}

interface Asked {
  question: string
  options: { label: string }[]
  multiSelect?: boolean
}

function questionLines(asked: Asked, columns: number, tooOldToReport: boolean): string[] {
  const { question, options, multiSelect } = asked
  const rule = '─'.repeat(columns)
  const margin = tooOldToReport ? '' : '  '
  const bare = wrapped(margin, question, columns)
  const text = bare.length > 1 ? wrapped(`${margin}│ `, question, columns) : bare
  const box = multiSelect ? '[ ] ' : ''
  const ownWords = tooOldToReport ? 'Type something.' : 'Type something else'
  const rows = [...options.map((o) => o.label), ownWords].map(
    (label, i) => `${margin}${i ? '  ' : '❯ '}${i + 1}. ${box}${label}`
  )
  const submit = multiSelect ? [`${margin}     Submit`] : []
  if (tooOldToReport)
    return [
      rule,
      multiSelect ? '←  ☐ H  ✔ Submit  →' : ' ☐ H',
      '',
      ...text,
      '',
      ...rows,
      ...submit,
      rule,
      `  ${rows.length + 1}. Chat about this`,
      '',
      'Enter to select · ↑/↓ to navigate · Esc to cancel'
    ]
  const picks = multiSelect ? 'space to toggle' : 'enter to select'
  return [
    rule,
    '  Ask · H',
    '',
    ...text,
    ...rows,
    ...submit,
    '',
    `  ↑/↓ to navigate · ${picks} · esc to cancel`
  ]
}

function planLines(plan: string, columns: number, tooOldToReport: boolean): string[] {
  const line = (of: string): string => `  ${of.repeat(columns - 4)}`
  return [
    '   Here is Claude’s plan:',
    line('╌'),
    ...wrapped('   ', plan, columns),
    line('╌'),
    '',
    line('─'),
    ...(tooOldToReport
      ? [
          '   Claude has written up a plan and is ready to execute. Would you',
          '   like to proceed?'
        ]
      : ['   Would you like to proceed?']),
    '',
    '   ❯ 1. Yes, and use auto mode',
    '     2. Yes, manually approve edits',
    '     3. Tell Claude what to change',
    '        shift+tab to approve with this feedback',
    '',
    '   ctrl+g to edit in Vim · esc to cancel'
  ]
}

const columnsOf = (line: string): number =>
  [...line].reduce((n, c) => n + (/[\u2e80-\uffef\u{1f000}-\u{1faff}]/u.test(c) ? 2 : 1), 0)

export const SCRAP_OF_OLDER_WORDS = 'sesses as lower-risk, and blocks?'
export const SCRAP_OF_AN_OLDER_RULE = '─'.repeat(38)

// CC§14
export function besideAScrap(lines: string[], scrap: string): string[] {
  const columns = Math.max(...lines.map(columnsOf))
  return lines.map((line) =>
    scrap === SCRAP_OF_AN_OLDER_RULE && /[─╌]{10}/u.test(line)
      ? line
      : line + ' '.repeat(columns - columnsOf(line)) + scrap
  )
}

// CC§14
export function boxOf(
  payload: AskPayload,
  words: string,
  { columns, rows }: BoxWindow,
  tooOldToReport: boolean
): string[] {
  const input = payload.tool_input ?? {}
  const box =
    payload.tool_name === 'AskUserQuestion'
      ? questionLines((input.questions as Asked[])[0], columns, tooOldToReport)
      : payload.tool_name === 'ExitPlanMode'
        ? planLines(String(input.plan), columns, tooOldToReport)
        : toolBoxLines(toolBox(payload, words, columns), columns, tooOldToReport)
  const above = box.length - rows
  if (above <= 0) return box
  const shown = box.slice(above)
  if (!tooOldToReport) shown[shown.lastIndexOf('')] = ` ↑ ${above} more lines`
  return shown
}
