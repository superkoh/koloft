import type { PreloadIpc } from '@core/ipc'
import type { InboxAnswers, InboxSnapshot } from '@shared/inbox'
import { CHANNELS } from '../shared/ipc'

export interface InboxBridge {
  inbox: {
    list(): Promise<InboxSnapshot>
    onChanged(cb: (snapshot: InboxSnapshot) => void): () => void
    onFocus(cb: (cardId: string) => void): () => void
    press(cardId: string, actionId: string, answers: InboxAnswers): void
    startIn(cardId: string, workspace: string, ticked: boolean, answers: InboxAnswers): void
    askWhere(cardId: string, answers: InboxAnswers): void
    cancelWhere(cardId: string): void
    retry(cardId: string, answers: InboxAnswers): void
    answering(cardIds: string[]): void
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
    startIn: (cardId, workspace, ticked, answers) =>
      ipc.send(CHANNELS.startIn, cardId, workspace, ticked, answers),
    askWhere: (cardId, answers) => ipc.send(CHANNELS.askWhere, cardId, answers),
    cancelWhere: (cardId) => ipc.send(CHANNELS.cancelWhere, cardId),
    answering: (cardIds) => ipc.send(CHANNELS.answering, cardIds),
    retry: (cardId, answers) => ipc.send(CHANNELS.retry, cardId, answers),
    dismiss: (cardId) => ipc.send(CHANNELS.dismiss, cardId),
    clearNotes: () => ipc.send(CHANNELS.clearNotes)
  }
})
