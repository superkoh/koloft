import type { InboxCardInput } from '@shared/inbox'

export interface ThingRef {
  id: string
  branch?: { repo: string; name: string }
}

export interface SessionsOnThings {
  ready(): boolean
  on(things: ThingRef[]): Promise<Set<string>>
  onChanged(listener: () => void): () => void
}

export const THING_ID = /^[\w.:/#@+=-]{1,200}$/

export interface LineThing extends ThingRef {
  othersAt: number
  at: number
  facts: Record<string, string>
  title: string
  text: string
  newestComments?: string
  why: string
  card: Omit<InboxCardInput, 'key' | 'level' | 'title'>
  workspaces?: string[]
}

export interface InboxFeed<Ctx> {
  look(ctx: Ctx): Promise<{ things: LineThing[] }>
  goneBecause(ctx: Ctx, ids: string[]): Promise<Record<string, string>>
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
  open(accountId: string, signal: AbortSignal): Promise<Ctx | null>
  couldNotLook(accountId: string): Promise<void>
  usedIn(workspace: string): string | undefined
  useIn(workspace: string, accountId: string): boolean
}

export interface LineSource<Ctx = unknown> {
  id: string
  name: string
  feed: InboxFeed<Ctx>
  accounts: LineAccounts<Ctx>
  everyMin(): number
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
