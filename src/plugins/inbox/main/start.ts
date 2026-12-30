import type { PluginStart, StopOnQuit } from '@core/pluginStart'
import type { InboxSnapshot } from '@shared/inbox'
import type { HighCardNotice, InboxService } from '../api'
import { pushChanged, pushFocus, registerChannels } from './channels'
import { Inbox, type InboxHost } from './inbox'
import { flushInbox, loadInbox, saveInbox } from './inboxFile'
import { followSessionBounds } from './sessionHooks'

export interface InboxStartDeps {
  now(): number
  startSession: InboxHost['startSession']
  notifyHighCard(notice: HighCardNotice): void
  onChanged(snapshot: InboxSnapshot): void
  quitting(): boolean
  toast(text: string): void
}

export const start: PluginStart<
  InboxStartDeps,
  {
    service: InboxService
    rekeySessionLink: (from: string, to: string) => void
    conversationReplaced: (from: string, by: string) => void
    openHighCount: () => number
    focusCard: (cardId: string) => boolean
    flushInbox: StopOnQuit
  }
> = ({ moments, ipc }, d) => {
  const pushInbox = pushChanged(ipc)
  const focusCard = pushFocus(ipc)
  let pushQueued = false
  const loaded = loadInbox(d.now())
  const inbox = new Inbox(
    {
      now: d.now,
      startSession: d.startSession,
      notifyHighCard: d.notifyHighCard,
      changed: () => {
        if (pushQueued) return
        pushQueued = true
        queueMicrotask(() => {
          pushQueued = false
          if (!d.quitting()) saveInbox(inbox.savedState())
          const snap = inbox.snapshot()
          pushInbox(snap)
          d.onChanged(snap)
        })
      }
    },
    loaded?.data ?? null
  )
  if (loaded?.migrated && !d.quitting()) saveInbox(inbox.savedState())
  followSessionBounds(moments, inbox)
  registerChannels(ipc, { cards: inbox, toast: d.toast })
  return {
    service: inbox,
    rekeySessionLink: (from, to) => inbox.rekeySessionLink(from, to),
    conversationReplaced: (from, by) => inbox.conversationReplaced(from, by),
    openHighCount: () =>
      inbox.snapshot().cards.filter((c) => c.state === 'needs-you' && c.level === 'high').length,
    focusCard,
    flushInbox
  }
}
