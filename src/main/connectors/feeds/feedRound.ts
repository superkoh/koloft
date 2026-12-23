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
import { INBOX_LIMIT, type InboxBlock, type InboxCardInput } from '@shared/inbox'
import type { ConnectorInboxHandle } from '../connectorInbox'
import { markHandled, type FeedBook, type FeedCatchUp, type FeedThing } from './feedLedger'
import type { FeedJudge } from './feedJudge'

const DAY_MS = 24 * 3_600_000
export const CATCH_UP_REACHES_BACK_MS = 7 * DAY_MS
const CATCH_UP_WHEN_NOT_LOOKED_FOR_MS = DAY_MS
const CATCH_UP_CARDS = 20
const CATCH_UP_ASKS = 60
const LOOKS_AGAIN_FROM_BEFORE_THE_ROUND_MS = 2 * 60_000
const LOOK_WITHIN_MS = 60_000
const DESCRIBE_WITHIN_MS = 20_000
const FAILED_ROUNDS_BEFORE_A_THING_IS_LEFT_OUT = 3
const A_THING_NOT_READ_IS_LEFT_OUT_AFTER_MS = DAY_MS
const READING_STOPS_WHEN_NOTHING_WAS_READ_FOR_MS = 60_000
const NO_ANSWERS_BEFORE_ASKING_STOPS = 2

export interface FeedInboxHandle extends ConnectorInboxHandle {
  post(input: InboxCardInput): { status: 'created' | 'updated' | 'settled' }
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
  stillWanted(): boolean
}

export class FeedRoundStopped extends Error {}

interface OpenCards {
  count: number
  keyByStart: Map<string, string>
}

export const openKeysOf = (handle: ConnectorInboxHandle): string[] =>
  handle.list({ state: 'needs-you' }).map((c) => c.key)

function openCardsNow(handle: FeedInboxHandle): OpenCards {
  const keys = openKeysOf(handle)
  return {
    count: keys.length,
    keyByStart: new Map(keys.map((key) => [key.slice(0, key.lastIndexOf(':') + 1), key]))
  }
}

function keepWhatButtonsTake(blocks: InboxBlock[], room: number): InboxBlock[] {
  let tooMany = blocks.length - room
  return blocks
    .toReversed()
    .filter((block) => 'id' in block || tooMany-- <= 0)
    .toReversed()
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
  const startedAt = Date.now()
  const openAtFirst = new Set(openKeysOf(handle))
  markHandled(book.things, openAtFirst)
  if (
    book.lookedAt === null ||
    book.since === null ||
    startedAt - book.lookedAt > CATCH_UP_WHEN_NOT_LOOKED_FOR_MS
  ) {
    book.since = startedAt - CATCH_UP_REACHES_BACK_MS
    book.catchUp = { startedAt, posted: 0, asked: 0 }
    if (!book.leftOut || !openAtFirst.has(book.leftOut.key))
      book.leftOut = { key: leftOutCardKey(token, startedAt), count: 0 }
  }
  const since = book.since
  const catchUp = book.catchUp
  const leftOutNow: string[] = []
  let open = openCardsNow(handle)
  const openKeyOf = (itemId: string): string | undefined =>
    open.keyByStart.get(feedCardKeyStart(token, itemId))
  const isFull = (): boolean => open.count >= INBOX_LIMIT.openCardsPerSource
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
      open = openCardsNow(handle)
    }
  }

  const round = await limited(LOOK_WITHIN_MS, 'Looking took too long', (ctx) =>
    r.feed.look(ctx, since, openIds)
  )
  book.lookedAt = startedAt

  let everythingPlaced = true
  const notRead: { item: FeedItem; openKey?: string }[] = []
  let readAny = false
  let noAnswersInARow = 0

  const settle = (done: FeedSettled): void => {
    const key = openKeyOf(done.id)
    if (key) handle.withdraw(key, done.reason)
    const known = book.things[done.id]
    if (known) Object.assign(known, { mark: done.othersMark, outcome: 'handled' })
  }

  const describe = async (item: FeedItem): Promise<FeedCard | null> => {
    try {
      const made = await limited(DESCRIBE_WITHIN_MS, 'Reading it took too long', (ctx) =>
        r.feed.describe(ctx, item)
      )
      readAny = true
      return made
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
    open = openCardsNow(handle)
    noAnswersInARow = verdict === null ? noAnswersInARow + 1 : 0
    return verdict
  }

  const post = (
    item: FeedItem,
    made: FeedCard,
    key: string,
    decided: HowItWasDecided
  ): 'posted' | 'settled' | 'refused' => {
    const added = whyItCameIn(item, decided)
    try {
      const { status } = handle.post({
        ...made.card,
        where: { account: r.context.account.label, ...made.card.where },
        happenedAt: made.card.happenedAt ?? item.at,
        key,
        level: decided.level ?? item.level,
        blocks: [
          ...added,
          ...keepWhatButtonsTake(made.card.blocks ?? [], INBOX_LIMIT.blocks - added.length)
        ]
      })
      return status === 'settled' ? 'settled' : 'posted'
    } catch (error) {
      console.error('[koloft] the Inbox refused a card of', r.serviceName, error)
      return 'refused'
    }
  }

  const remember = (item: FeedItem, thing: Omit<FeedThing, 'mark' | 'anyMark' | 'at'>): void => {
    book.things[item.id] = {
      countedIn: book.things[item.id]?.countedIn,
      ...thing,
      mark: item.othersMark,
      anyMark: item.anyMark,
      at: item.at
    }
    delete book.notRead[item.id]
  }

  const giveUpOrTryAgain = (): void => {
    for (const { item, openKey } of notRead) {
      const failing = (book.notRead[item.id] ??= { firstAt: startedAt, whileOthersWereRead: 0 })
      if (readAny) failing.whileOthersWereRead++
      if (
        failing.whileOthersWereRead < FAILED_ROUNDS_BEFORE_A_THING_IS_LEFT_OUT &&
        startedAt - failing.firstAt < A_THING_NOT_READ_IS_LEFT_OUT_AFTER_MS
      )
        everythingPlaced = false
      else if (openKey) remember(item, { ...book.things[item.id], key: openKey, outcome: 'card' })
      else remember(item, { outcome: 'left-out' })
    }
  }

  const updateOpenCard = async (item: FeedItem, key: string): Promise<void> => {
    const known = book.things[item.id]
    if (known?.anyMark === item.anyMark && known.mark === item.othersMark) return
    const made = await describe(item)
    if (!made) return void notRead.push({ item, openKey: key })
    const othersMoved = known?.mark !== item.othersMark
    const verdict = othersMoved && r.wish ? await ask(item, made) : null
    const decidedAnew = verdict && verdict !== 'points-at-no-words' && verdict.keep
    let decided: HowItWasDecided = known ?? { notJudged: true }
    if (decidedAnew) decided = { level: verdict.level, because: verdict.because }
    else if (othersMoved && !r.wish) decided = {}
    const outcome = post(item, made, key, decided)
    if (outcome === 'refused') return void notRead.push({ item, openKey: key })
    if (outcome === 'settled') everythingPlaced = false
    else {
      const { level, because, notJudged } = decided
      remember(item, {
        level,
        because,
        notJudged,
        key,
        outcome: 'card',
        workspaces: made.workspaces
      })
    }
  }

  const bringIn = async (item: FeedItem): Promise<void> => {
    if (book.things[item.id]?.mark === item.othersMark) return
    if (item.at < since) return remember(item, { outcome: 'left-out' })
    if (isFull()) {
      everythingPlaced = false
      return
    }
    const catchingUp = catchUpOf(item)
    if (catchingUp && (catchingUp.posted >= CATCH_UP_CARDS || (r.wish && askedEnough(item)))) {
      const { key: countedIn } = book.leftOut!
      if (book.things[item.id]?.countedIn !== countedIn) book.leftOut!.count++
      leftOutNow.push(item.id)
      return remember(item, { outcome: 'left-out', countedIn })
    }
    const made = await describe(item)
    if (!made) return void notRead.push({ item })
    const verdict = r.wish ? await ask(item, made) : undefined
    let decided: HowItWasDecided = {}
    if (verdict === null) decided = { notJudged: true }
    else if (verdict && verdict !== 'points-at-no-words') {
      if (!verdict.keep) return remember(item, { outcome: 'rejected' })
      decided = { level: verdict.level, because: verdict.because }
    }
    if (isFull()) {
      everythingPlaced = false
      return
    }
    const key = feedCardKey(token, item.id, item.othersMark)
    const outcome = post(item, made, key, decided)
    if (outcome === 'refused') return void notRead.push({ item })
    if (outcome === 'settled') return remember(item, { outcome: 'handled' })
    if (catchingUp) catchingUp.posted++
    remember(item, { ...decided, key, outcome: 'card', workspaces: made.workspaces })
  }

  round.settled.forEach(settle)
  open = openCardsNow(handle)
  r.save()
  const readingSince = Date.now()
  for (const item of round.items.toSorted((a, b) => b.at - a.at)) {
    if (
      notRead.length &&
      !readAny &&
      Date.now() - readingSince >= READING_STOPS_WHEN_NOTHING_WAS_READ_FOR_MS
    ) {
      everythingPlaced = false
      break
    }
    const openBefore = open
    const openKey = openKeyOf(item.id)
    await (openKey ? updateOpenCard(item, openKey) : bringIn(item))
    const waitedForTheService = open !== openBefore
    if (!waitedForTheService) continue
    open = openCardsNow(handle)
    r.save()
  }
  giveUpOrTryAgain()
  if (catchUp && !postLeftOut(r, isFull(), leftOutNow, startedAt)) everythingPlaced = false

  if (everythingPlaced) {
    book.since = startedAt - LOOKS_AGAIN_FROM_BEFORE_THE_ROUND_MS
    delete book.catchUp
    book.notRead = {}
  }
  r.save()
  handle.markSynced()
}

function postLeftOut(
  { book, handle, context, serviceName, token }: FeedRoundInput,
  full: boolean,
  leftOutNow: string[],
  roundStartedAt: number
): boolean {
  const { key, count } = book.leftOut!
  if (!count) return true
  const there = handle.list().find((c) => c.key === key)
  if (there?.state === 'closed') {
    if (!leftOutNow.length) return true
    book.leftOut = { key: leftOutCardKey(token, roundStartedAt), count: leftOutNow.length }
    for (const id of leftOutNow) book.things[id].countedIn = book.leftOut.key
  }
  if (full && there?.state !== 'needs-you') return false
  const left = book.leftOut!
  handle.post({
    key: left.key,
    level: 'low',
    title:
      left.count === 1 ? '1 older thing was left out' : `${left.count} older things were left out`,
    where: { account: context.account.label },
    blocks: [
      {
        type: 'text',
        text: `Koloft shows the newest ${CATCH_UP_CARDS} from the last 7 days when it starts looking at an account. See the rest in ${serviceName}.`
      }
    ]
  })
  return true
}
