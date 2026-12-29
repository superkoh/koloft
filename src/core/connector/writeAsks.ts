import type { AgentCaller } from '../command'
import type { ConnectorRunResult, WriteConfirmationPreview } from './types'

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
  | { how: 'done'; at: WriteAskAnsweredAt }
  | { how: 'left-to-the-session'; at: WriteAskAnsweredAt }
  | { how: 'declined'; at: WriteAskAnsweredAt }
  | { how: 'failed'; at: WriteAskAnsweredAt; error: string }
  | { how: 'timeout' | 'tab-closed' | 'stopped-waiting' }

export interface WriteAskListener {
  asked(id: string, ask: WriteAsk): void
  running(id: string, at: WriteAskAnsweredAt): void
  ended(id: string, end: WriteAskEnd): void
}

export type ExternalWriteDecision = 'approved' | 'declined' | 'timed-out' | 'stopped-waiting'

export type ExternalWriteOutcome =
  | { decision: 'approved'; result: ConnectorRunResult }
  | { decision: Exclude<ExternalWriteDecision, 'approved'> }

export interface ExternalWriteRequest {
  connector: { id: string; name: string }
  account: { label: string }
  preview: WriteConfirmationPreview
  caller: AgentCaller
  commandStartedAt: number
}

export type ConfirmExternalWrite = (
  request: ExternalWriteRequest,
  execute?: () => Promise<ConnectorRunResult>
) => Promise<ExternalWriteOutcome>

export const WRITE_ALLOW_LABEL = 'Allow'
export const WRITE_DECLINE_LABEL = 'Decline'
export const WRITE_DISMISS_LABEL = 'Dismiss'
export const WRITE_WORKING = 'Working…'
export const WRITE_NOTHING_DONE_NOTE = 'Nothing is done until you allow it.'
