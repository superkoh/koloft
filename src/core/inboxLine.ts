import type { InboxCardInput } from '@shared/inbox'
import type { ThingRef } from './sessionsOnThings'

export const WHAT_ONLY_THE_OWNER_CAN_DO =
  'What only the owner can do, such as paying or signing, get ready, then guide them through it one step at a time until it is done.'

export const THING_ID = /^[\w.:/#@+=-]{1,200}$/

export interface TakesCareOfIt extends ThingRef {
  name: string
  joinsTheLineLater?: true
}

export interface LineThing extends ThingRef {
  othersAt: number
  at: number
  facts: Record<string, string>
  title: string
  text: string
  neverHigh?: true
  old?: true
  newestComments?: string
  why: string
  card: Omit<InboxCardInput, 'key' | 'level' | 'title'>
  workspaces?: string[]
  takenCareOfBy?: TakesCareOfIt[]
  asksForAJob?: { task: string }
  ownerSpokeLast?: true
}

export const LEAVES_WITHOUT_A_WORD = null
export type WhyItIsGone = string | typeof LEAVES_WITHOUT_A_WORD

export interface InboxFeed<Ctx> {
  look(ctx: Ctx): Promise<{ things: LineThing[] }>
  goneBecause(ctx: Ctx, ids: string[]): Promise<Record<string, WhyItIsGone>>
  readMore(ctx: Ctx, id: string): Promise<string>
}

export interface LineAccount {
  id: string
  label: string
  canLook: boolean
  offline: boolean
  signIn: string
}

export interface LineAccounts<Ctx> {
  inTheInbox(): LineAccount[]
  labelOf(accountId: string): string | undefined
  open(
    accountId: string,
    signal: AbortSignal,
    otherSourcesSendMailFrom: readonly string[]
  ): Promise<Ctx | null>
  couldNotLook(accountId: string): Promise<void>
  folderFor(workspace: string, thingId: string): string
  usedIn(folder: string): string[]
  onePerWorkspace: boolean
  whyNotIn(folder: string, accountId: string): string | undefined | Promise<string | undefined>
  useIn(folder: string, accountId: string): boolean | Promise<boolean>
}

export interface LineSource<Ctx = unknown> {
  id: string
  name: string
  feed: InboxFeed<Ctx>
  accounts: LineAccounts<Ctx>
  everyMin(): number
  lookWithinMs?: number
  settingKeys?: readonly string[]
  keysThatOnlyTurnAccountsOnOrOff?: readonly string[]
  sendsMailFrom?(): string[]
}

export const inboxSourcesOf = (startedPlugins: object): LineSource[] =>
  Object.values(startedPlugins).flatMap(
    (handedIn: { inboxSource?: LineSource } | undefined) => handedIn?.inboxSource ?? []
  )

export class FeedSlowDown extends Error {
  constructor(readonly retryAfterMs?: number) {
    super('The service asked Koloft to slow down.')
  }
}
