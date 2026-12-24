import { record } from '@core/unknownValue'
import type { SentNote, SessionMessages } from '@core/agent/sessionBackends'
import { sentWordsLine } from '../../../main/hookFiles'

export interface CodexMessageDeps {
  queue(tabId: string, text: string, clientId: string): Promise<void>
  noteKoloftSent(tabId: string, note: SentNote): Promise<void>
}

// ADR-0028
const KOLOFTS_OWN_ID_PREFIX = 'koloft-'
const PASSED_ON_ID_PREFIX = 'passed-on-'

// ADR-0028 CODEX§17
export function linesOfKoloftsOwnWords(queued: unknown): string {
  const { clientUserMessageId, input } = record(queued)
  return String(clientUserMessageId).startsWith(KOLOFTS_OWN_ID_PREFIX) && Array.isArray(input)
    ? sentWordsLine(input.map((part) => String(record(part).text ?? '')).join(''))
    : ''
}

export function codexMessages(d: CodexMessageDeps): SessionMessages {
  let queued = 0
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
          : `${m.koloftWroteTheOpening ? KOLOFTS_OWN_ID_PREFIX : PASSED_ON_ID_PREFIX}conductor-${++queued}`
      )
      return 'taken'
    },
    mightNotTakeAMessageNow: async () => false
  }
}
