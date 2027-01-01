interface AgyToolCall {
  id: string
  name: string
  argumentsJson: string
}

const PREFIX = 'CORTEX_STEP_STATUS_'

const stampAt = (clock: string): string => `2026-12-26T05:43:${clock}Z`

export const momentOf = (clock: string): number => Date.parse(stampAt(clock))

const move = (status: string, clock: string): Record<string, string> => ({
  updatedStatus: PREFIX + status,
  timestamp: stampAt(clock)
})

function step(
  moves: Record<string, string>[],
  requestedInteraction?: unknown,
  toolCall?: AgyToolCall
): Record<string, unknown> {
  return {
    status: moves.at(-1)!.updatedStatus,
    ...(requestedInteraction !== undefined && { requestedInteraction }),
    metadata: {
      internalMetadata: { statusTransitions: moves },
      ...(toolCall && { toolCall })
    }
  }
}

const BEFORE_IT_ASKED = [move('PENDING', '01'), move('RUNNING', '01.5')]

export const toRun = (target: string): unknown => ({
  permission: { resource: { action: 'command', target } }
})

export const toPickAColour = (question: string): unknown => ({
  askQuestion: {
    questions: [
      {
        question,
        options: [
          { id: 'r', text: 'Red' },
          { id: 'g', text: 'Green' }
        ]
      }
    ]
  }
})

export const toRead = (target: string): unknown => ({
  permission: { resource: { action: 'read_file', target } }
})

const LINE_ACROSS_THE_SCREEN = '─'.repeat(80)

export const boxToRun = (...commandAsWrapped: string[]): string[] => [
  'Command',
  LINE_ACROSS_THE_SCREEN,
  '',
  'Requesting permission for:',
  ...commandAsWrapped.map((line) => `   ${line}`),
  '',
  'Run this command?',
  '> 1. Yes, run command',
  '  2. Yes, and always allow in this conversation',
  '  4. No'
]

export const boxToRead = (file: string): string[] => [
  'File access',
  LINE_ACROSS_THE_SCREEN,
  `Read: ${file}`,
  'Reason: outside workspace',
  'Allow access to this file?',
  '> 1. Yes, allow access',
  '  4. No'
]

export const toolCall = (name: string, args: unknown): AgyToolCall => ({
  id: 'call_1',
  name,
  argumentsJson: JSON.stringify(args)
})

export const waits = (
  sinceClock: string,
  requestedInteraction: unknown,
  call?: AgyToolCall
): Record<string, unknown> =>
  step([...BEFORE_IT_ASKED, move('WAITING', sinceClock)], requestedInteraction, call)

export const waitedAndRan = (
  sinceClock: string,
  leftClock: string,
  requestedInteraction: unknown
): Record<string, unknown> =>
  step(
    [
      ...BEFORE_IT_ASKED,
      move('WAITING', sinceClock),
      move('RUNNING', leftClock),
      move('DONE', '59')
    ],
    requestedInteraction
  )

export const waitedAndWasRefused = (
  sinceClock: string,
  leftClock: string,
  requestedInteraction: unknown
): Record<string, unknown> =>
  step(
    [...BEFORE_IT_ASKED, move('WAITING', sinceClock), move('ERROR', leftClock)],
    requestedInteraction
  )

export const neverAsked = (): Record<string, unknown> =>
  step([...BEFORE_IT_ASKED, move('DONE', '02')])

export const isNotAskedYet = (requestedInteraction: unknown): Record<string, unknown> =>
  step([move('PENDING', '01')], requestedInteraction)

export const LATEST_SETTINGS = { plannerConfig: { planModel: 'M36' } }

export const trajectoryOf = (
  trajectoryId: string,
  ...steps: Record<string, unknown>[]
): { trajectoryId: string; steps: Record<string, unknown>[] } => ({
  trajectoryId,
  steps: [{ userInput: { userConfig: LATEST_SETTINGS } }, ...steps]
})
