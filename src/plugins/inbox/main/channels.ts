import type { MainIpc } from '@core/ipc'
import { errorText } from '@core/errorText'
import type { InboxAnswers, InboxSnapshot } from '@shared/inbox'
import { stringsIn } from '@shared/workbenchState'
import { CHANNELS } from '../shared/ipc'

export interface Cards {
  snapshot(): InboxSnapshot
  press(cardId: string, actionId: string, answers: InboxAnswers): void
  startIn(cardId: string, workspace: string, ticked: boolean, answers: InboxAnswers): void
  askWhere(cardId: string, answers: InboxAnswers): void
  cancelWhere(cardId: string): void
  retry(cardId: string, answers: InboxAnswers): void
  answering(cardIds: string[]): void
  dismiss(cardId: string): void
  clearNotes(): void
}

export interface ChannelDeps {
  cards: Cards
  toast(text: string): void
}

const areAnswers = (sent: unknown): sent is InboxAnswers => !!sent && typeof sent === 'object'

export function registerChannels(ipc: MainIpc, deps: ChannelDeps): void {
  const { cards } = deps
  ipc.handle(CHANNELS.list, () => cards.snapshot())
  const onCard =
    (act: (cardId: string, ...rest: unknown[]) => void) =>
    (cardId: unknown, ...rest: unknown[]): void => {
      if (typeof cardId !== 'string') return
      try {
        act(cardId, ...rest)
      } catch (error) {
        deps.toast(errorText(error))
      }
    }
  ipc.on(
    CHANNELS.press,
    onCard((id, action, answers) => {
      if (typeof action === 'string' && areAnswers(answers)) cards.press(id, action, answers)
    })
  )
  ipc.on(
    CHANNELS.startIn,
    onCard((id, workspace, ticked, answers) => {
      if (typeof workspace === 'string' && areAnswers(answers))
        cards.startIn(id, workspace, ticked === true, answers)
    })
  )
  ipc.on(
    CHANNELS.askWhere,
    onCard((id, answers) => {
      if (areAnswers(answers)) cards.askWhere(id, answers)
    })
  )
  ipc.on(
    CHANNELS.cancelWhere,
    onCard((id) => cards.cancelWhere(id))
  )
  ipc.on(
    CHANNELS.retry,
    onCard((id, answers) => {
      if (areAnswers(answers)) cards.retry(id, answers)
    })
  )
  ipc.on(
    CHANNELS.dismiss,
    onCard((id) => cards.dismiss(id))
  )
  ipc.on(CHANNELS.answering, (ids: unknown) => cards.answering(stringsIn(ids)))
  ipc.on(CHANNELS.clearNotes, () => cards.clearNotes())
}

export const pushChanged =
  (ipc: MainIpc) =>
  (snapshot: InboxSnapshot): boolean =>
    ipc.push(CHANNELS.changed, snapshot)

export const pushFocus =
  (ipc: MainIpc) =>
  (cardId: string): boolean =>
    ipc.push(CHANNELS.focus, cardId)
