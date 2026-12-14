import type { PreloadIpc } from '@core/ipc'
import type { InboxAnswers, InboxSnapshot } from '@shared/inbox'
import { CHANNELS } from '../shared/ipc'

export interface InboxBridge {
  inbox: {
    list(): Promise<InboxSnapshot>
    onChanged(cb: (snapshot: InboxSnapshot) => void): () => void
    onFocus(cb: (cardId: string) => void): () => void
    press(cardId: string, actionId: string, answers: InboxAnswers): void
    retry(cardId: string): void
    dismiss(cardId: string): void
    clearNotes(): void
  }
}

export const bridge = (ipc: PreloadIpc): InboxBridge => ({
  inbox: {
    list: () => ipc.invoke(CHANNELS.list),
    onChanged: (cb) => ipc.listen(CHANNELS.changed, cb),
    onFocus: (cb) => ipc.listen(CHANNELS.focus, cb),
    press: (cardId, actionId, answers) => ipc.send(CHANNELS.press, cardId, actionId, answers),
    retry: (cardId) => ipc.send(CHANNELS.retry, cardId),
    dismiss: (cardId) => ipc.send(CHANNELS.dismiss, cardId),
    clearNotes: () => ipc.send(CHANNELS.clearNotes)
  }
})
