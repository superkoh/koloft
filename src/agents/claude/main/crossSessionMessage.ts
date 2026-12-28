import net from 'net'
import { setTimeout as sleep } from 'timers/promises'
import type { ModeClass } from '@core/agent/sessionBackends'
import { agent } from '../agent'

const CLOSING_TAG = agent.textItsMessagesCannotHold
const SOCKET_WRITE_TIMEOUT_MS = 3000
export const MESSAGE_SOCKET_SHOWS_WITHIN_MS = 10_000
// CC§13
const MESSAGES_A_SENDER_MAY_BURST = 30
const MS_UNTIL_A_SENDER_MAY_SEND_ONE_MORE = 2000

// CC§13
export function crossSessionLine(mode: ModeClass, body: string, id: string): string {
  return messageLine(
    `<cross-session-message from-mode="${mode}">\n${body}\n(Koloft message ${id})\n${CLOSING_TAG}`
  )
}

export function messageLine(content: string): string {
  return JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n'
}

export interface KoloftMessage {
  id: string
  mode: string
  said: string
  content: string
}

const KOLOFTS_ENVELOPE = new RegExp(
  `^<cross-session-message from-mode="([a-z]+)">\\n([\\s\\S]*)\\n\\(Koloft message ([A-Za-z0-9-]+)\\)\\n${CLOSING_TAG}$`
)

export function koloftMessageIn(content: string): KoloftMessage | undefined {
  const [, mode, said, id] = KOLOFTS_ENVELOPE.exec(content) ?? []
  return id === undefined ? undefined : { id, mode: mode!, said: said!, content }
}

export interface ClaudeMessage {
  fromSocket: string
  fromName: string
  said: string
  content: string
  arrivedAt: number
}

const CLAUDES_ENVELOPE = new RegExp(
  `^<cross-session-message from="uds:([^"]+)"(?:(?: [a-z-]+="[^"]*")*? from-name="([^"]*)")?[^\\n]*>\\n([\\s\\S]*)\\n${CLOSING_TAG}$`
)

export function claudeMessageIn(content: string, arrivedAt: number): ClaudeMessage | undefined {
  const [, fromSocket, fromName = 'a session', said = ''] = CLAUDES_ENVELOPE.exec(content) ?? []
  return fromSocket === undefined ? undefined : { fromSocket, fromName, said, content, arrivedAt }
}

// CC§13
export const asItIsOnceRead = (content: string): string =>
  content.replace(/^(<cross-session-message[^>]*?) hop-chain="[^"]*"/, '$1')

// CC§11 CC§13
export function writeLine(socketPath: string, line: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath)
    socket.setTimeout(SOCKET_WRITE_TIMEOUT_MS, () =>
      socket.destroy(new Error('the session did not take the message in time.'))
    )
    socket.on('error', (e) => (socket.writableFinished ? resolve() : reject(e)))
    socket.on('close', (hadError) => {
      if (!hadError) resolve()
    })
    socket.on('connect', () => socket.end(line))
    socket.resume()
  })
}

interface Outbox {
  last: Promise<void>
  allowance: number
  at: number
}

const outboxes = new Map<string, Outbox>()

async function takeOneFromTheAllowance(box: Outbox): Promise<void> {
  const now = Date.now()
  box.allowance = Math.min(
    MESSAGES_A_SENDER_MAY_BURST,
    box.allowance + (now - box.at) / MS_UNTIL_A_SENDER_MAY_SEND_ONE_MORE
  )
  box.at = now
  if (box.allowance < 1) {
    await sleep((1 - box.allowance) * MS_UNTIL_A_SENDER_MAY_SEND_ONE_MORE)
    box.allowance = 1
    box.at = Date.now()
  }
  box.allowance -= 1
}

// CC§13
export function writeLineInTurn(
  receiver: string,
  line: string,
  write: (line: string) => Promise<void> = (l) => writeLine(receiver, l)
): Promise<void> {
  const box = outboxes.get(receiver) ?? {
    last: Promise.resolve(),
    allowance: MESSAGES_A_SENDER_MAY_BURST,
    at: Date.now()
  }
  outboxes.set(receiver, box)
  const mine = box.last.then(async () => {
    await takeOneFromTheAllowance(box)
    await write(line)
  })
  box.last = mine.catch(() => undefined)
  return mine
}
