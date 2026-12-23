import {
  FeedSlowDown,
  feedCardKey,
  feedCardKeyStart,
  leftOutCardKey,
  type FeedCard,
  type FeedContext,
  type FeedItem,
  type FeedSettled,
  type InboxFeed
} from '@core/connector'
import { within } from '@core/within'
import { INBOX_LIMIT, type InboxBlock, type InboxCardInput, type InboxState } from '@shared/inbox'
import type { FeedBook, FeedCatchUp, FeedThing } from './feedLedger'
import type { FeedJudge } from './feedJudge'

const DAY_MS = 24 * 3_600_000
export const CATCH_UP_REACHES_BACK_MS = 7 * DAY_MS
export const CATCH_UP_WHEN_NOT_LOOKED_FOR_MS = DAY_MS
export const CATCH_UP_CARDS = 20
export const CATCH_UP_ASKS = 60
export const LOOKS_AGAIN_FROM_BEFORE_THE_ROUND_MS = 2 * 60_000
export const LOOK_WITHIN_MS = 60_000
export const DESCRIBE_WITHIN_MS = 20_000
export const ROUNDS_BEFORE_A_FAILING_THING_IS_LEFT_OUT = 3
export const NO_ANSWERS_BEFORE_ASKING_STOPS = 2

export interface FeedInboxHandle {
  post(input: InboxCardInput): { status: 'created' | 'updated' | 'settled' }
  withdraw(key: string, reason?: string): boolean
  remove(key: string): boolean
  list(filter?: { state?: InboxState }): Array<{ key: string; state: InboxState }>
  markSynced(): void
}

export interface FeedRoundInput {
  feed: InboxFeed
  serviceName: string
  handle: FeedInboxHandle
  token: string
  context: FeedContext
  wish: string
  book: FeedBook
  save(): void
  judge: FeedJudge
  now(): number
  stillWanted(): boolean
}

export class FeedRoundStopped extends Error {}

const full = (handle: FeedInboxHandle): boolean =>
  handle.list({ state: 'needs-you' }).length >= INBOX_LIMIT.openCardsPerSource

export function matchWithTheInbox(book: FeedBook, handle: FeedInboxHandle): void {
  const open = new Set(handle.list({ state: 'needs-you' }).map((c) => c.key))
  for (const thing of Object.values(book.things))
    if (thing.key && (thing.outcome === 'card' || thing.outcome === 'handled'))
      thing.outcome = open.has(thing.key) ? 'card' : 'handled'
}

type HowItWasDecided = Pick<FeedThing, 'level' | 'because' | 'notJudged'>

function whyItCameIn(item: FeedItem, decided: HowItWasDecided): InboxBlock[] {
  return [
    {
      type: 'text',
      text: decided.because
        ? `Here because it fits your words: “${decided.because}”`
        : `Here because ${item.why}`
    },
    ...(decided.notJudged
      ? [
          {
            type: 'facts' as const,
            items: [
              { text: 'Not checked against your words: no AI answered', tone: 'bad' as const }
            ]
          }
        ]
      : [])
  ]
}

export async function runFeedRound(r: FeedRoundInput): Promise<void> {
  const { book, handle, token } = r
  const startedAt = r.now()
  matchWithTheInbox(book, handle)
  if (
    book.lookedAt === null ||
    book.since === null ||
    startedAt - book.lookedAt > CATCH_UP_WHEN_NOT_LOOKED_FOR_MS
  ) {
    book.since = startedAt - CATCH_UP_REACHES_BACK_MS
    book.catchUp = { startedAt, posted: 0, leftOut: 0, asked: 0 }
  }
  const since = book.since
  const catchUp = book.catchUp
  const openKeyOf = (itemId: string): string | undefined =>
    handle
      .list({ state: 'needs-you' })
      .find((c) => c.key.startsWith(feedCardKeyStart(token, itemId)))?.key
  const openIds = Object.entries(book.things)
    .filter(([, thing]) => thing.outcome === 'card')
    .map(([id]) => id)

  const limited = async <T>(
    ms: number,
    what: string,
    work: (ctx: FeedContext) => Promise<T>
  ): Promise<T> => {
    const late = new AbortController()
    const signal = AbortSignal.any([r.context.signal, late.signal])
    try {
      return await within(work({ ...r.context, signal }), ms, what)
    } finally {
      late.abort()
      if (!r.stillWanted()) throw new FeedRoundStopped()
    }
  }

  const round = await limited(LOOK_WITHIN_MS, 'Looking took too long', (ctx) =>
    r.feed.look(ctx, since, openIds)
  )
  book.lookedAt = startedAt

  let everythingPlaced = true
  const roundsFailed: Record<string, number> = {}
  let noAnswersInARow = 0

  const settle = (done: FeedSettled): void => {
    const key = openKeyOf(done.id)
    if (key) handle.withdraw(key, done.reason)
    const known = book.things[done.id]
    if (known) Object.assign(known, { mark: done.othersMark, outcome: 'handled' })
  }

  const describe = async (item: FeedItem): Promise<FeedCard | null> => {
    try {
      return await limited(DESCRIBE_WITHIN_MS, 'Reading it took too long', (ctx) =>
        r.feed.describe(ctx, item)
      )
    } catch (error) {
      if (error instanceof FeedRoundStopped || error instanceof FeedSlowDown) throw error
      console.error('[koloft] could not read one thing from', r.serviceName, error)
      return null
    }
  }

  const catchUpOf = (item: FeedItem): FeedCatchUp | undefined =>
    catchUp && item.at <= catchUp.startedAt ? catchUp : undefined

  const askedEnough = (item: FeedItem): boolean => (catchUpOf(item)?.asked ?? 0) >= CATCH_UP_ASKS

  const ask = async (item: FeedItem, made: FeedCard): ReturnType<FeedJudge> => {
    if (noAnswersInARow >= NO_ANSWERS_BEFORE_ASKING_STOPS || askedEnough(item)) return null
    const counted = catchUpOf(item)
    if (counted) counted.asked++
    const verdict = await r.judge(r.wish, item, made, r.context.signal)
    if (!r.stillWanted()) throw new FeedRoundStopped()
    noAnswersInARow = verdict === null ? noAnswersInARow + 1 : 0
    return verdict
  }

  const post = (
    item: FeedItem,
    made: FeedCard,
    key: string,
    decided: HowItWasDecided
  ): 'posted' | 'settled' | 'refused' => {
    try {
      const { status } = handle.post({
        ...made.card,
        where: { account: r.context.account.label, ...made.card.where },
        happenedAt: made.card.happenedAt ?? item.at,
        key,
        level: decided.level ?? item.level,
        blocks: [...whyItCameIn(item, decided), ...(made.card.blocks ?? [])]
      })
      return status === 'settled' ? 'settled' : 'posted'
    } catch (error) {
      console.error('[koloft] the Inbox refused a card of', r.serviceName, error)
      return 'refused'
    }
  }

  const remember = (item: FeedItem, thing: Omit<FeedThing, 'mark' | 'anyMark' | 'at'>): void => {
    book.things[item.id] = {
      ...thing,
      mark: item.othersMark,
      anyMark: item.anyMark,
      at: item.at
    }
  }

  const couldNotPlace = (item: FeedItem, openKey?: string): void => {
    const failed = (book.roundsFailed[item.id] ?? 0) + 1
    if (failed < ROUNDS_BEFORE_A_FAILING_THING_IS_LEFT_OUT) {
      roundsFailed[item.id] = failed
      everythingPlaced = false
    } else if (openKey) {
      remember(item, { ...book.things[item.id], key: openKey, outcome: 'card' })
    } else {
      remember(item, { outcome: 'left-out' })
    }
  }

  const updateOpenCard = async (item: FeedItem, key: string): Promise<void> => {
    const known = book.things[item.id]
    if (known?.anyMark === item.anyMark && known.mark === item.othersMark) return
    const made = await describe(item)
    if (!made) return couldNotPlace(item, key)
    const othersMoved = known?.mark !== item.othersMark
    const verdict = othersMoved && r.wish ? await ask(item, made) : null
    const decidedBefore: HowItWasDecided = known
      ? { level: known.level, because: known.because, notJudged: known.notJudged }
      : r.wish
        ? { notJudged: true }
        : {}
    const decided: HowItWasDecided =
      verdict && verdict !== 'points-at-no-words' && verdict.keep
        ? { level: verdict.level, because: verdict.because }
        : othersMoved && !r.wish
          ? {}
          : decidedBefore
    const outcome = post(item, made, key, decided)
    if (outcome === 'refused') return couldNotPlace(item, key)
    if (outcome === 'settled') everythingPlaced = false
    else remember(item, { ...decided, key, outcome: 'card', workspaces: made.workspaces })
  }

  const bringIn = async (item: FeedItem): Promise<void> => {
    if (book.things[item.id]?.mark === item.othersMark) return
    if (item.at < since) return remember(item, { outcome: 'left-out' })
    if (full(handle)) {
      everythingPlaced = false
      return
    }
    const catchingUp = catchUpOf(item)
    if (catchingUp && (catchingUp.posted >= CATCH_UP_CARDS || (r.wish && askedEnough(item)))) {
      catchingUp.leftOut++
      return remember(item, { outcome: 'left-out' })
    }
    const made = await describe(item)
    if (!made) return couldNotPlace(item)
    const verdict = r.wish ? await ask(item, made) : undefined
    let decided: HowItWasDecided = {}
    if (verdict === null) decided = { notJudged: true }
    else if (verdict && verdict !== 'points-at-no-words') {
      if (!verdict.keep) return remember(item, { outcome: 'rejected' })
      decided = { level: verdict.level, because: verdict.because }
    }
    if (full(handle)) {
      everythingPlaced = false
      return
    }
    const key = feedCardKey(token, item.id, item.othersMark)
    const outcome = post(item, made, key, decided)
    if (outcome === 'refused') return couldNotPlace(item)
    if (outcome === 'settled') return remember(item, { outcome: 'handled' })
    if (catchingUp) catchingUp.posted++
    remember(item, { ...decided, key, outcome: 'card', workspaces: made.workspaces })
  }

  for (const done of round.settled) {
    settle(done)
    r.save()
  }
  for (const item of round.items.toSorted((a, b) => b.at - a.at)) {
    const openKey = openKeyOf(item.id)
    await (openKey ? updateOpenCard(item, openKey) : bringIn(item))
    r.save()
  }
  if (catchUp?.leftOut && !postLeftOut(r, catchUp.startedAt, catchUp.leftOut))
    everythingPlaced = false

  book.roundsFailed = roundsFailed
  if (everythingPlaced) {
    book.since = startedAt - LOOKS_AGAIN_FROM_BEFORE_THE_ROUND_MS
    delete book.catchUp
  }
  r.save()
  handle.markSynced()
}

function postLeftOut(r: FeedRoundInput, catchUpStartedAt: number, leftOut: number): boolean {
  const key = leftOutCardKey(r.token, catchUpStartedAt)
  const there = r.handle.list().some((c) => c.key === key)
  if (!there && full(r.handle)) return false
  r.handle.post({
    key,
    level: 'low',
    title: leftOut === 1 ? '1 older thing was left out' : `${leftOut} older things were left out`,
    where: { account: r.context.account.label },
    blocks: [
      {
        type: 'text',
        text: `Koloft shows the newest ${CATCH_UP_CARDS} from the last 7 days when it starts looking at an account. See the rest in ${r.serviceName}.`
      }
    ]
  })
  return true
}
