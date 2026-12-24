import crypto from 'crypto'
import type { InboxCardInput, InboxLevel } from '@shared/inbox'
import type { ConnectorAccountMeta } from './types'

export const INBOX_WISH_MAX_CHARS = 300
export const INBOX_EVERY_MIN = [1, 5, 15, 60] as const
export type InboxEveryMin = (typeof INBOX_EVERY_MIN)[number]
export const INBOX_EVERY_MIN_AT_FIRST: InboxEveryMin = 5

export const isInboxEveryMin = (v: unknown): v is InboxEveryMin =>
  INBOX_EVERY_MIN.includes(v as InboxEveryMin)

export interface AccountInboxSetting {
  on: boolean
  wish: string
}

export interface FeedContext {
  account: ConnectorAccountMeta
  secret: string | null
  signal: AbortSignal
}

export interface FeedItem {
  id: string
  othersMark: string
  anyMark: string
  at: number
  why: string
  level: InboxLevel
}

export interface FeedSettled {
  id: string
  othersMark: string
  reason: string
}

export interface FeedRound {
  items: FeedItem[]
  settled: FeedSettled[]
}

export interface FeedCard {
  card: Omit<InboxCardInput, 'key' | 'level'>
  facts: Record<string, string>
  forJudge: string
  workspaces?: string[]
}

export interface InboxFeed {
  look(ctx: FeedContext, since: number, openIds: string[]): Promise<FeedRound>
  describe(ctx: FeedContext, item: FeedItem): Promise<FeedCard>
}

export class FeedSlowDown extends Error {
  constructor(readonly retryAfterMs?: number) {
    super('The service asked Koloft to slow down.')
  }
}

const HASH_CHARS = 32

const hashOf = (text: string): string =>
  crypto.createHash('sha256').update(text).digest('hex').slice(0, HASH_CHARS)

export const feedAccountToken = (
  account: Pick<ConnectorAccountMeta, 'connectorId' | 'identityKey'>
): string => `${account.connectorId}-${hashOf(account.identityKey)}`

export const connectorOfFeedToken = (token: string): string => token.slice(0, -HASH_CHARS - 1)

export const feedCardKey = (token: string, itemId: string, othersMark: string): string =>
  `${feedCardKeyStart(token, itemId)}${hashOf(othersMark)}`

export const feedCardKeyStart = (token: string, itemId: string): string =>
  `${token}:${hashOf(itemId)}:`

export const leftOutCardKey = (token: string, catchUpStartedAt: number): string =>
  `${token}:left-out:${catchUpStartedAt}`

export const feedTokenOfCard = (key: string): string => key.split(':', 1)[0]
