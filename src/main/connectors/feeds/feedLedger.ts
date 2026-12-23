import { PrivateRecordFile } from '@core/privateFile'
import type { InboxLevel } from '@shared/inbox'

export const THINGS_KEPT_PER_ACCOUNT = 2_000

export interface FeedThing {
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
  leftOut: number
  asked: number
}

export interface FeedBook {
  lookedAt: number | null
  since: number | null
  catchUp?: FeedCatchUp
  things: Record<string, FeedThing>
  roundsFailed: Record<string, number>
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
    return (this.accounts()[token] ??= {
      lookedAt: null,
      since: null,
      things: {},
      roundsFailed: {}
    })
  }

  thingOfCard(token: string, key: string): FeedThing | undefined {
    return Object.values(this.accounts()[token]?.things ?? {}).find((t) => t.key === key)
  }

  save(): void {
    for (const book of Object.values(this.accounts())) dropTheOldest(book)
    this.file.save()
  }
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
