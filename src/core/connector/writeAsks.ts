import type { WriteConfirmationPreview } from './types'

export type WriteAskAnsweredAt = 'computer' | 'phone'

export type WriteAskPhase = 'pending' | 'running' | 'failed'

export interface WriteAsk {
  tabId: string
  connectorId: string
  connectorName: string
  accountLabel: string
  by: string
  preview: WriteConfirmationPreview
}

export interface WriteAskView extends WriteAsk {
  id: string
  phase: WriteAskPhase
  error?: string
}

export type WriteAskEnd =
  | { how: 'sent'; at: WriteAskAnsweredAt }
  | { how: 'declined'; at: WriteAskAnsweredAt }
  | { how: 'failed'; at: WriteAskAnsweredAt; error: string }
  | { how: 'timeout' | 'tab-closed' | 'stopped-waiting' }

export interface WriteAskListener {
  asked(id: string, ask: WriteAsk): void
  running(id: string, at: WriteAskAnsweredAt): void
  ended(id: string, end: WriteAskEnd): void
}

export const WRITE_ALLOW_LABEL = 'Allow'
export const WRITE_DECLINE_LABEL = 'Decline'
export const WRITE_DISMISS_LABEL = 'Dismiss'
export const WRITE_NOTHING_SENT_NOTE = 'Nothing is sent until you allow it.'
