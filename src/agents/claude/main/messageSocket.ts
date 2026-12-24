import type { SessionInfo } from '@shared/types'
import type { SentNote, SessionMessages } from '@core/agent/sessionBackends'
import { writeToMachineSocket } from '../../../main/remote/ssh'
import { messageIdPrefix } from '../../kit/main/messageIds'
import { MESSAGE_SOCKET_SHOWS_WITHIN_MS, crossSessionLine } from './crossSessionMessage'

export interface MessageSocketDeps {
  readonly tracker: { remoteOf(tabId: string): { host: string } | undefined }
  readonly writeLineInTurn: (
    receiver: string,
    line: string,
    write?: (line: string) => Promise<void>
  ) => Promise<void>
  remoteControlDir: string
  sessionOfTab(tabId: string): Pick<SessionInfo, 'sessionId'> | undefined
  liveClaudeRegistryOn(host: string): Promise<string>
  whenMessagingSocket(sessionId: string, ms: number): Promise<string | null>
  whenMessagingSocketOnMachine(
    sessionId: string,
    ms: number,
    readLiveRegistry: () => Promise<string>
  ): Promise<string | null>
}

export type WriteLine = (line: string) => Promise<void>

// CC§13
export async function messageSocketOf(
  d: MessageSocketDeps,
  tabId: string,
  ms: number
): Promise<WriteLine> {
  const sessionId = d.sessionOfTab(tabId)?.sessionId
  const host = d.tracker.remoteOf(tabId)?.host
  if (!sessionId) throw new Error(NO_MESSAGE_SOCKET)
  const socket = host
    ? await d.whenMessagingSocketOnMachine(sessionId, ms, () => d.liveClaudeRegistryOn(host))
    : await d.whenMessagingSocket(sessionId, ms)
  if (!socket) throw new Error(NO_MESSAGE_SOCKET)
  if (!host) return (line) => d.writeLineInTurn(socket, line)
  return (line) =>
    d.writeLineInTurn(`${host}:${socket}`, line, (l) =>
      writeToMachineSocket(host, socket, l, { controlDir: d.remoteControlDir })
    )
}

export interface ClaudeMessageDeps {
  sendPeerLine(tabId: string, line: string, ms: number): Promise<void>
  noteKoloftSent(tabId: string, note: SentNote): Promise<void>
}

export function claudeMessages(d: ClaudeMessageDeps): SessionMessages {
  const { sendPeerLine } = d
  let lined = 0
  return {
    send: async (tabId, m) => {
      const handedOver = 'handedOverAs' in m
      // ADR-0028
      const id = handedOver
        ? m.handedOverAs
        : `${messageIdPrefix(m.koloftWroteTheOpening)}${m.sentBy}-${++lined}`
      if (m.koloftWroteTheOpening) await d.noteKoloftSent(tabId, { id })
      await sendPeerLine(
        tabId,
        crossSessionLine(m.senderPermission, m.text, id),
        handedOver ? MESSAGE_SOCKET_SHOWS_WITHIN_MS : m.until - Date.now()
      )
      return 'taken'
    },
    mightNotTakeAMessageNow: async () => false
  }
}

const NO_MESSAGE_SOCKET = 'Koloft could not find where that session takes messages.'
