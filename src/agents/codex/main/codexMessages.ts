import { randomUUID } from 'crypto'
import { record } from '@core/unknownValue'
import type { SentNote, SessionMessages } from '@core/agent/sessionBackends'
import { sentWordsLine } from '../../../main/hookFiles'
import { isKoloftsOwnId, messageIdPrefix } from '../../kit/main/messageIds'

export interface CodexMessageDeps {
  queue(tabId: string, text: string, clientId: string): Promise<void>
  noteKoloftSent(tabId: string, note: SentNote): Promise<void>
}

// ADR-0028 CODEX§17
export function linesOfKoloftsOwnWords(queued: unknown): string {
  const { clientUserMessageId, input } = record(queued)
  return isKoloftsOwnId(String(clientUserMessageId)) && Array.isArray(input)
    ? sentWordsLine(input.map((part) => String(record(part).text ?? '')).join(''))
    : ''
}

export function codexMessages(d: CodexMessageDeps): SessionMessages {
  return {
    send: async (tabId, m) => {
      // ADR-0028 CODEX§33
      if (m.koloftWroteTheOpening) await d.noteKoloftSent(tabId, { words: m.text })
      // CODEX§17
      await d.queue(
        tabId,
        m.text,
        'handedOverAs' in m
          ? m.handedOverAs
          : `${messageIdPrefix(m.koloftWroteTheOpening)}conductor-${randomUUID()}`
      )
      return 'taken'
    },
    mightNotTakeAMessageNow: async () => false
  }
}
