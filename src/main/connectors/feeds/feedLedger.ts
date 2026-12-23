import { PrivateRecordFile } from '@core/privateFile'
import type { InboxLevel } from '@shared/inbox'

const THINGS_KEPT_PER_ACCOUNT = 2_000

export interface FeedThing {
  countedIn?: string
  mark: string
  anyMark: string
  key?: string
  outcome: 'card' | 'handled' | 'rejected' | 'left-out'
  level?: InboxLevel
  because?: string
  notJudged?: true
  workspaces?: string[]
  at: number
}

export interface FeedCatchUp {
  startedAt: number
  posted: number
  asked: number
}

export interface FeedBook {
  lookedAt: number | null
  since: number | null
  catchUp?: FeedCatchUp
  leftOut?: { key: string; count: number }
  things: Record<string, FeedThing>
  notRead: Record<string, { firstAt: number; whileOthersWereRead: number }>
}

type LedgerFile = Record<string, FeedBook>

export class FeedLedger {
  private readonly file: PrivateRecordFile<LedgerFile>

  constructor(file: string) {
    this.file = new PrivateRecordFile<LedgerFile>(() => file)
  }

  private accounts(): LedgerFile {
    return (this.file.get().accounts ??= {})
  }

  tokens(): string[] {
    return Object.keys(this.accounts())
  }

  book(token: string): FeedBook {
    return (this.accounts()[token] ??= emptyBook())
  }

  forgetAllButHandled(token: string, openKeys: ReadonlySet<string>): void {
    const { things } = this.book(token)
    markHandled(things, openKeys)
    this.accounts()[token] = {
      ...emptyBook(),
      things: Object.fromEntries(
        Object.entries(things).filter(([, thing]) => thing.outcome === 'handled')
      )
    }
  }

  lookAgainForLostCards(token: string, keysInInbox: ReadonlySet<string>, since: number): void {
    const book = this.book(token)
    const lost = Object.entries(book.things).filter(
      ([, thing]) => thing.outcome === 'card' && !keysInInbox.has(thing.key!)
    )
    if (!lost.length) return
    for (const [id, { at }] of lost) {
      delete book.things[id]
      if (book.catchUp && at <= book.catchUp.startedAt) book.catchUp.posted--
    }
    if (book.since !== null) book.since = Math.min(book.since, since)
  }

  thingOfCard(token: string, key: string): FeedThing | undefined {
    return Object.values(this.accounts()[token]?.things ?? {}).find((t) => t.key === key)
  }

  save(): void {
    for (const book of Object.values(this.accounts())) dropTheOldest(book)
    this.file.save()
  }
}

const emptyBook = (): FeedBook => ({
  lookedAt: null,
  since: null,
  things: {},
  notRead: {}
})

export function markHandled(things: FeedBook['things'], openKeys: ReadonlySet<string>): void {
  for (const thing of Object.values(things))
    if (thing.key) thing.outcome = openKeys.has(thing.key) ? 'card' : 'handled'
}

function dropTheOldest(book: FeedBook): void {
  const extra = Object.keys(book.things).length - THINGS_KEPT_PER_ACCOUNT
  if (extra <= 0) return
  Object.entries(book.things)
    .filter(([, thing]) => thing.outcome !== 'card')
    .sort(([, a], [, b]) => a.at - b.at)
    .slice(0, extra)
    .forEach(([id]) => delete book.things[id])
}
