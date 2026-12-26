import fs from 'fs'
import path from 'path'

export const LATEST_SETTINGS = { plannerConfig: { planModel: 'M36' } }
const STEPS = [
  { userInput: { userConfig: { plannerConfig: { planModel: 'OLD' } } } },
  { userInput: { userConfig: LATEST_SETTINGS } },
  { plannerResponse: {} }
]
const IDLE = 'CASCADE_RUN_STATUS_IDLE'
const ENDED_BY_ITSELF = { terminationReason: 'EXECUTOR_TERMINATION_REASON_NO_TOOL_CALL' }
const STOPPED = { terminationReason: 'EXECUTOR_TERMINATION_REASON_USER_CANCELED' }

// AGY§16
const agySays = (
  status: string | undefined,
  executorMetadatas: unknown,
  steps: unknown = STEPS
): object => ({ status, trajectory: { trajectoryId: 't1', steps, executorMetadatas } })

export interface AgyAnswer {
  code?: number
  answer: unknown
}

// AGY§16
export const STOPPED_BY_ESC = agySays(IDLE, [ENDED_BY_ITSELF, STOPPED])
export const STILL_STOPPING = agySays('CASCADE_RUN_STATUS_CANCELING', [ENDED_BY_ITSELF, STOPPED])
export const RUNS_A_NEW_TURN = agySays('CASCADE_RUN_STATUS_RUNNING', [ENDED_BY_ITSELF, STOPPED])
export const NEVER_SETTLES: AgyAnswer[] = Array(1000).fill({ answer: STILL_STOPPING })

// AGY§16
export const startsWhatWaits = (cascadeId: string): object => ({
  cascadeId,
  items: [],
  cascadeConfig: LATEST_SETTINGS,
  continueExecution: true
})

export const NOT_KNOWN_TO_BE_STOPPED_BY_ESC: (AgyAnswer & { fact: string })[] = [
  { fact: 'agy still runs', answer: RUNS_A_NEW_TURN },
  { fact: 'agy does not say whether it is idle', answer: agySays(undefined, [STOPPED]) },
  {
    fact: 'the last run ended by itself, though the one before it was stopped with Esc',
    answer: agySays(IDLE, [STOPPED, ENDED_BY_ITSELF])
  },
  {
    fact: 'the last run ended with an error',
    answer: agySays(IDLE, [{ terminationReason: 'EXECUTOR_TERMINATION_REASON_ERROR' }])
  },
  { fact: 'agy does not say why the last run ended', answer: agySays(IDLE, [STOPPED, {}]) },
  { fact: 'agy knows of no run, as after it was opened again', answer: agySays(IDLE, undefined) },
  { fact: 'the runs come in an unknown shape', answer: agySays(IDLE, 'USER_CANCELED') },
  { fact: 'the conversation holds no settings', answer: agySays(IDLE, [STOPPED], []) },
  { fact: 'agy answers null', answer: null },
  { fact: 'agy refuses to answer', code: 500, answer: STOPPED_BY_ESC }
]

const messagesOf = (geminiDir: string, conversationId: string): string =>
  path.join(geminiDir, 'antigravity-cli', 'brain', conversationId, '.system_generated', 'messages')

// AGY§16
export function leaveUnread(
  geminiDir: string,
  conversationId: string,
  id: string,
  sender = 'user'
): void {
  const dir = messagesOf(geminiDir, conversationId)
  fs.mkdirSync(path.join(dir, 'undelivered'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'undelivered', id), '')
  fs.writeFileSync(
    path.join(dir, `${id}.json`),
    JSON.stringify({ sender, recipient: conversationId })
  )
}

export const NO_MESSAGE_OF_THE_USERS_KNOWN_TO_WAIT: {
  fact: string
  leave: (geminiDir: string, conversationId: string) => void
}[] = [
  {
    fact: 'agy has read every message',
    leave: (gemini, c) => {
      leaveUnread(gemini, c, 'm1')
      fs.rmSync(path.join(messagesOf(gemini, c), 'undelivered', 'm1'))
    }
  },
  {
    fact: 'only a message of a subagent waits',
    leave: (gemini, c) => leaveUnread(gemini, c, 'm1', 'the-subagent')
  },
  {
    fact: 'the waiting message does not say who sent it',
    leave: (gemini, c) => {
      leaveUnread(gemini, c, 'm1')
      fs.writeFileSync(path.join(messagesOf(gemini, c), 'm1.json'), '{}')
    }
  },
  {
    fact: 'the folder of unread messages is missing',
    leave: (gemini, c) => {
      leaveUnread(gemini, c, 'm1')
      fs.rmSync(path.join(messagesOf(gemini, c), 'undelivered'), { recursive: true })
    }
  },
  {
    fact: 'the waiting message has no file of its own',
    leave: (gemini, c) => {
      leaveUnread(gemini, c, 'm1')
      fs.rmSync(path.join(messagesOf(gemini, c), 'm1.json'))
    }
  },
  {
    fact: 'the file of the waiting message cannot be read',
    leave: (gemini, c) => {
      leaveUnread(gemini, c, 'm1')
      const file = path.join(messagesOf(gemini, c), 'm1.json')
      fs.rmSync(file)
      fs.mkdirSync(file)
    }
  },
  {
    fact: 'the file of the waiting message is not JSON',
    leave: (gemini, c) => {
      leaveUnread(gemini, c, 'm1')
      fs.writeFileSync(path.join(messagesOf(gemini, c), 'm1.json'), '{"sender":"user"')
    }
  }
]
