import { expect } from 'vitest'
import {
  at,
  said,
  human,
  A_TASK_NOTIFICATION,
  TURN_TEXT_WAIT_SHORTENED_MS,
  toolCallAndItsResult,
  appendLive,
  waitFor,
  text
} from './sessionTracker'
import type { TurnInOrder } from '@shared/turns'
import type { SessionTracker } from './sessionTracker'

export const UPDATES = { thinkingDisplay: 'updates' }
export const bash = {
  type: 'tool_use',
  id: 'toolu_1',
  name: 'Bash',
  input: { command: 'sleep 15' }
}
export const toolResult = (s: number): unknown => ({
  type: 'user',
  isSidechain: false,
  timestamp: at(s),
  message: { role: 'user', content: [{ tool_use_id: 'toolu_1', type: 'tool_result' }] }
})
export const queued = (prompt: string, kind: string, s: number): unknown => ({
  type: 'attachment',
  isSidechain: false,
  timestamp: at(s),
  attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin: { kind } }
})

export const COLOUR = 'Which colour?'

export const asks = (id: string, questions: object[], s: number): unknown =>
  said({ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions } }, s)
export const colour = {
  question: COLOUR,
  header: 'Colour',
  options: [{ label: 'Red', description: 'Like a rose' }, { label: 'Green' }],
  multiSelect: false
}

export const asksWhichColour = (id: string, s: number): unknown => asks(id, [colour], s)
export const answeredWith = (answers: Record<string, string>): object => ({
  toolUseResult: { questions: [], answers, annotations: {} }
})
export const resultOf = (id: string, over: object, s: number, block: object = {}): unknown => ({
  type: 'user',
  isSidechain: false,
  timestamp: at(s),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, ...block }] },
  ...over
})

export const linesOf = (turns: TurnInOrder[]): unknown[] =>
  turns.map((t) =>
    t.lines.map((l) =>
      l.who === 'question'
        ? l.questions.map((q) => [q.question, q.options.map((o) => o.label), q.answer])
        : [l.who, l.text]
    )
  )

export const A_BUILT_IN_COMMAND = human(
  '<command-name>/init</command-name>\n<command-message>init</command-message>\n<command-args></command-args>',
  0
)
export const askedAndPicked = [[COLOUR, ['Red', 'Green'], 'Red']]
export const asksAndIsAnswered = [
  asksWhichColour('toolu_a', 1),
  resultOf('toolu_a', answeredWith({ [COLOUR]: 'Red' }), 2)
]

export const main = { isSidechain: false }
export const turnEnd = (ms: number): unknown => ({
  type: 'system',
  subtype: 'turn_duration',
  ...main,
  durationMs: ms
})
export const user = (content: unknown, over: object = {}): unknown => ({
  type: 'user',
  ...main,
  ...over,
  message: { role: 'user', content }
})
export const reply = (block: unknown, over: object = {}): unknown => ({
  type: 'assistant',
  ...main,
  ...over,
  message: { role: 'assistant', content: [block] }
})
export const taskNotice = user(
  '<task-notification>\n<task-id>bn1a1rj78</task-id>\n<tool-use-id>toolu_bg1</tool-use-id>',
  { origin: { kind: 'task-notification', producer: 'session-task' } }
)

export const askTool = { type: 'tool_use', id: 'toolu_ask', name: 'AskUserQuestion', input: {} }
export const promptsThatOpenNoLine: [string, unknown][] = [
  [
    'a slash command’s echo',
    { type: 'user', isSidechain: false, message: { role: 'user', content: '/ask Which size?' } }
  ],
  ['a task notification', A_TASK_NOTIFICATION]
]

export const LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS = TURN_TEXT_WAIT_SHORTENED_MS * 2

export const THE_OWNER_TYPES_A_MOMENT_LATER_MS = 300

export interface AClaudeTab {
  tracker: SessionTracker
  tab: string
  sid: string
  file: string
}
export const ONLY_TOOLS = [human('Read the notes', 0), ...toolCallAndItsResult('toolu_read')]
export const theWaitingTurn = { said: ['Read the notes'], reply: '', endedAfterTheNextBegan: true }
export const theTypedTurn = { said: ['Tidy them'], reply: 'Tidied.', endedAfterTheNextBegan: false }

export async function onlyToolsUpToItsStop({ tracker, tab, file }: AClaudeTab): Promise<void> {
  tracker.receive(tab, { type: 'prompt' })
  appendLive(file, ...ONLY_TOOLS)
  await waitFor(tracker, (x) => x.tabId === tab && x.status === 'working')
  tracker.receive(tab, { type: 'stop' })
}

export async function theTypedLineIsRead({ tracker, sid, file }: AClaudeTab): Promise<void> {
  appendLive(file, human('Tidy them', 0))
  await expect
    .poll(() => tracker.turnsOf(sid, 5)?.some((t) => t.said.some((l) => l.text === 'Tidy them')))
    .toBe(true)
}

export async function itsHookThenItsLine(on: AClaudeTab): Promise<void> {
  on.tracker.receive(on.tab, { type: 'prompt' })
  await theTypedLineIsRead(on)
}

export const theOwnerPressesEsc = ({ file }: AClaudeTab): void =>
  appendLive(file, human('[Request interrupted by user]', 0))

export const itEndsAtItsOwnStop = ({ tracker, tab, file }: AClaudeTab): void => {
  appendLive(file, said(text('Tidied.'), 0))
  tracker.receive(tab, { type: 'stop' })
}

export async function reportedWhenALineIsTypedWhileOnlyToolsWait(
  on: AClaudeTab,
  typedTurn: (on: AClaudeTab) => Promise<void>,
  upToItsStop = onlyToolsUpToItsStop
): Promise<unknown[]> {
  const reported: unknown[] = []
  on.tracker.on('turn-ended', (e) =>
    reported.push({
      said: e.turn.said.map((l) => l.text),
      reply: e.turn.reply,
      endedAfterTheNextBegan: !!e.endedAfterTheNextBegan
    })
  )
  await upToItsStop(on)
  await new Promise((r) => setTimeout(r, THE_OWNER_TYPES_A_MOMENT_LATER_MS))
  await typedTurn(on)
  await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 2))
  return reported
}
