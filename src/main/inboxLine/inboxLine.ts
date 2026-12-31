import crypto from 'crypto'
import { coalesce } from '@core/coalesce'
import {
  FeedSlowDown,
  LEAVES_WITHOUT_A_WORD,
  THING_ID,
  type LineAccount,
  type LineSource,
  type LineThing
} from '@core/inboxLine'
import type { SessionOnIt, SessionsOnThings } from '@core/sessionsOnThings'
import { within } from '@core/within'
import {
  INBOX_LIMIT,
  type InboxBlock,
  type InboxCardInput,
  type InboxOutcomeKind,
  type StartsIn
} from '@shared/inbox'
import { INBOX_LINE_SOURCE, type InboxSettings } from '@shared/inboxSettings'
import { describeWhen } from '@shared/schedule'
import type { InboxService, InboxSourceHandle } from '@plugins/inbox/api'
import { JOB_PROMPT_VERSION, buttonFor, thoseWithANameOfTheirOwn } from './lineJob'
import { LineFile, keyInLine, type Handled, type ThingInLine } from './lineFile'
import {
  accountsThatSee,
  linePlaces,
  type LinePlacesDeps,
  type SidebarWorkspace
} from './linePlaces'
import { THINGS_IN_ONE_ASK, whatIsScored, type LineScorer, type ThingToScore } from './lineScorer'
import { waitsForTheOwner, whoIsIn, whoTakesCareOf, type LineNow } from './whoIsIn'

export const LINE_TICK_MS = 15_000
export const LINE_FIRST_LOOK_AFTER_MS = 5_000
const LOCK_TRIED_EVERY_MS = 60_000
const ACCOUNTS_LOOKED_AT_ONCE = 2
const OF_THESE_FROM_SOURCES_WITH_LONG_LOOKS = 1
const SLOWEST_LOOK_EVERY_MS = 60 * 60_000
const OFFLINE_TRIED_EVERY_MS = 60_000
const MINUTE_MS = 60_000
const LOOK_WITHIN_MS = 60_000
const READ_MORE_WITHIN_MS = 20_000
const ASKS_AT_ONCE = 2
const NO_ANSWERS_BEFORE_ASKING_STOPS = 2
const LEFT_OUT_ASKED_AGAIN_AFTER_MIN = 10
const LEFT_OUT_ASKED_AGAIN_AFTER_AT_MOST_MIN = 24 * 60
const FAILING_IS_SAID_AFTER_MIN = 10
const HIGHEST_SCORE = 100
const HASH_CHARS = 32
const THE_OWNER_ANSWERED = 'You answered it'
const NOTHING_IS_LEFT = 'Nothing left to do'

export interface InboxLineDeps {
  inbox: InboxService
  scorer: LineScorer
  sessions: SessionsOnThings
  settings(): InboxSettings
  file: string
  takeLock(): boolean
  releaseLock(): void
  sidebar(): SidebarWorkspace[]
  folderOnBranch: LinePlacesDeps['folderOnBranch']
  tickMs?: number
  firstLookAfterMs?: number
  minuteMs?: number
}

interface Service {
  source: LineSource
  handle: InboxSourceHandle
}

interface AccountTiming {
  startedAt?: number
  slowUntil?: number
  slowEveryMs?: number
  failingSince?: number
  running?: AbortController
}

interface LookingAt {
  service: Service
  account: LineAccount
  timing: AccountTiming
}

interface LeftOut {
  from: string
  times: number
  askAgainAt: number
}

class LookStopped extends Error {}

const HOW_IT_WAS_HANDLED: Record<InboxOutcomeKind, Handled['how']> = {
  'handed-off': 'session',
  dismissed: 'dismissed',
  withdrawn: 'gone',
  migrated: 'gone'
}

const fingerprint = (what: unknown[]): string =>
  crypto.createHash('sha256').update(JSON.stringify(what)).digest('hex').slice(0, HASH_CHARS)

const wordsIn = (thing: ThingToScore): string => fingerprint([whatIsScored(thing), thing.facts])

const rankedFrom = (thing: ThingToScore, matters: string): string =>
  fingerprint([
    whatIsScored(thing),
    thing.facts,
    matters,
    ...(thing.asksForAJob ? [JOB_PROMPT_VERSION] : [])
  ])

const sinceWhen = (at: number): string =>
  describeWhen(new Date(at), new Date()).replace('today ', '')

const things = (n: number, more = ''): string => `${n} ${more}thing${n === 1 ? '' : 's'}`

function keepWhatButtonsTake(blocks: InboxBlock[], room: number): InboxBlock[] {
  let tooMany = blocks.length - room
  return blocks
    .toReversed()
    .filter((block) => 'id' in block || tooMany-- <= 0)
    .toReversed()
}

function inGroups<T>(all: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(all.length / size) }, (_, i) =>
    all.slice(i * size, (i + 1) * size)
  )
}

export class InboxLine {
  private readonly id = crypto.randomUUID()
  private readonly services = new Map<string, Service>()
  private readonly timings = new Map<string, AccountTiming>()
  private readonly contents = new Map<string, LineThing>()
  private readonly posted = new Map<string, string>()
  private readonly refused = new Set<string>()
  private readonly leftOut = new Map<string, LeftOut>()
  private words: InboxSourceHandle | undefined
  private file: LineFile | null = null
  private lockTriedAt: number | undefined
  private firstLook: ReturnType<typeof setTimeout> | undefined
  private ticking: ReturnType<typeof setInterval> | undefined
  private scoring: { stop: AbortController; matters: string } | undefined
  private waitsForSessions = false
  private couldNotCompareUntil = 0

  constructor(private readonly deps: InboxLineDeps) {
    deps.sessions.onChanged(() => void this.place())
  }

  // ADR-0051
  register(source: LineSource): void {
    const handle = this.deps.inbox.register({
      id: `feed:${source.id}`,
      name: source.name,
      ...linePlaces({
        source,
        sidebar: this.deps.sidebar,
        folderOnBranch: this.deps.folderOnBranch,
        thingOf: (id) =>
          (this.file ?? new LineFile(this.deps.file)).things.get(keyInLine(source.id, id))
      })
    })
    this.services.set(source.id, { source, handle })
  }

  start(): void {
    if (!this.services.size) return
    this.words = this.deps.inbox.register(INBOX_LINE_SOURCE)
    this.firstLook = setTimeout(() => {
      this.tick()
      this.ticking = setInterval(() => this.tick(), this.deps.tickMs ?? LINE_TICK_MS)
    }, this.deps.firstLookAfterMs ?? LINE_FIRST_LOOK_AFTER_MS)
  }

  stop(): void {
    clearTimeout(this.firstLook)
    clearInterval(this.ticking)
    this.ticking = undefined
    for (const timing of this.timings.values()) timing.running?.abort()
    this.scoring?.stop.abort()
    if (!this.file) return
    this.followTheInbox(this.file)
    this.file.save()
    this.file.flush()
    this.file = null
    this.deps.releaseLock()
  }

  lookNow(): void {
    for (const timing of this.timings.values()) delete timing.startedAt
    if (this.ticking) this.tick()
  }

  settingsChanged(changed: string[]): void {
    const sources = [...this.services.values()].map(({ source }) => source)
    const isAbout = (keys: readonly string[] = []): boolean =>
      keys.some((key) => changed.includes(key))
    const findOtherThingsNow = sources.filter((s) => isAbout(s.settingKeys))
    for (const source of findOtherThingsNow) this.nextLooksAreQuiet(source)
    if (
      findOtherThingsNow.length ||
      sources.some((s) => isAbout(s.keysThatOnlyTurnAccountsOnOrOff))
    )
      this.followSettings()
    if (findOtherThingsNow.length) this.lookNow()
  }

  private nextLooksAreQuiet(source: LineSource): void {
    for (const { id } of source.accounts.inTheInbox()) {
      const account = keyInLine(source.id, id)
      this.timings.get(account)?.running?.abort()
      this.file?.accountsSeenBefore.delete(account)
    }
  }

  inboxChanged(): void {
    if (this.file) void this.place()
  }

  followSettings(): void {
    if (!this.file) return
    this.leaveOutAccountsTurnedOff(this.file)
    if (this.scoring && this.scoring.matters !== this.deps.settings().matters)
      this.scoring.stop.abort()
    this.tick()
    void this.place()
    void this.score()
  }

  private leaveOutAccountsTurnedOff(file: LineFile): void {
    const wanted = new Set<string>()
    for (const { source } of this.services.values())
      for (const { id } of source.accounts.inTheInbox()) wanted.add(keyInLine(source.id, id))
    for (const thing of file.things.values())
      thing.accounts = thing.accounts.filter((id) => wanted.has(keyInLine(thing.source, id)))
    file.forgetDismissedOfOthersThan(wanted)
    for (const account of file.accountsSeenBefore)
      if (!wanted.has(account)) file.accountsSeenBefore.delete(account)
    for (const [account, timing] of this.timings) {
      if (wanted.has(account)) continue
      timing.running?.abort()
      delete timing.startedAt
      delete timing.failingSince
    }
  }

  private haveLock(): boolean {
    if (this.file) return true
    const now = Date.now()
    if (this.lockTriedAt !== undefined && now - this.lockTriedAt < LOCK_TRIED_EVERY_MS) return false
    this.lockTriedAt = now
    if (!this.deps.takeLock()) return false
    this.file = new LineFile(this.deps.file)
    this.leaveOutAccountsTurnedOff(this.file)
    void this.place()
    return true
  }

  private minutes(n: number): number {
    return n * (this.deps.minuteMs ?? MINUTE_MS)
  }

  private everyMs(source: LineSource): number {
    return this.minutes(source.everyMin())
  }

  private isDue({ service, account, timing }: LookingAt): boolean {
    const everyMs = this.everyMs(service.source)
    const afterMs = account.offline ? Math.min(everyMs, OFFLINE_TRIED_EVERY_MS) : everyMs
    return timing.startedAt === undefined || Date.now() >= timing.startedAt + afterMs
  }

  private timingOf(account: string): AccountTiming {
    const timing = this.timings.get(account) ?? {}
    this.timings.set(account, timing)
    return timing
  }

  private tick(): void {
    if (!this.haveLock()) return
    if (this.waitsForSessions && this.deps.sessions.ready()) void this.score()
    const looking = [...this.timings.values()].filter((t) => t.running).length
    const looks = [...this.services.values()].flatMap((service) =>
      service.source.accounts.inTheInbox().map((account): LookingAt => ({
        service,
        account,
        timing: this.timingOf(keyInLine(service.source.id, account.id))
      }))
    )
    for (const { account, timing } of looks)
      if (!account.canLook) {
        delete timing.startedAt
        delete timing.failingSince
      }
    const now = Date.now()
    const isHeldBack = ({ timing }: LookingAt): boolean => now < (timing.slowUntil ?? 0)
    const due = looks.filter((l) => !l.timing.running && l.account.canLook && this.isDue(l))
    for (const { timing } of due.filter(isHeldBack)) timing.failingSince ??= now
    const longestAgoFirst = due
      .filter((l) => !isHeldBack(l))
      .sort((a, b) => (a.timing.startedAt ?? 0) - (b.timing.startedAt ?? 0))
    const takesLong = ({ service }: LookingAt): boolean => service.source.lookWithinMs !== undefined
    let free = ACCOUNTS_LOOKED_AT_ONCE - looking
    let freeForLongOnes =
      OF_THESE_FROM_SOURCES_WITH_LONG_LOOKS -
      looks.filter((l) => l.timing.running && takesLong(l)).length
    for (const next of longestAgoFirst) {
      if (free <= 0) break
      if (takesLong(next) && freeForLongOnes-- <= 0) continue
      free--
      void this.look(next)
    }
    this.tellWhatCannotBeChecked()
  }

  private tellWhatCannotBeChecked(): void {
    const longEnoughAgo = Date.now() - this.minutes(FAILING_IS_SAID_AFTER_MIN)
    for (const { source, handle } of this.services.values()) {
      const accounts = source.accounts.inTheInbox()
      const failing = accounts.flatMap(({ id, label }) => {
        const since = this.timings.get(keyInLine(source.id, id))?.failingSince
        return since !== undefined && since <= longEnoughAgo ? [{ label, since }] : []
      })
      if (!failing.length) {
        handle.say({})
        continue
      }
      const names = new Intl.ListFormat('en').format(failing.map((f) => f.label))
      const which = failing.length < accounts.length ? ` for ${names}` : ''
      const since = sinceWhen(Math.min(...failing.map((f) => f.since)))
      handle.say({
        above: `Could not check ${source.name}${which} since ${since}, so new things may be missing`
      })
    }
  }

  private async look(looks: LookingAt): Promise<void> {
    const { service, account, timing } = looks
    const running = new AbortController()
    timing.running = running
    timing.startedAt = Date.now()
    try {
      await this.lookOnce(looks, timing.startedAt, running)
      delete timing.slowUntil
      delete timing.slowEveryMs
    } catch (error) {
      if (error instanceof LookStopped) delete timing.startedAt
      else if (error instanceof FeedSlowDown) this.slowDown(service.source, timing, error)
      else {
        console.error('[koloft] could not look at', service.source.name, error)
        await service.source.accounts.couldNotLook(account.id).catch(() => {})
      }
    } finally {
      running.abort()
      delete timing.running
      if (this.file) this.tick()
    }
  }

  private open(source: LineSource, accountId: string, signal: AbortSignal): Promise<unknown> {
    const others = [...this.services.values()].filter((s) => s.source !== source)
    const theySendMailFrom = others.flatMap((s) => s.source.sendsMailFrom?.() ?? [])
    return source.accounts.open(accountId, signal, theySendMailFrom)
  }

  private slowDown(source: LineSource, timing: AccountTiming, asked: FeedSlowDown): void {
    const everyMs = timing.slowEveryMs ?? this.everyMs(source)
    timing.slowEveryMs = Math.min(SLOWEST_LOOK_EVERY_MS, everyMs * 2)
    timing.slowUntil = Date.now() + (asked.retryAfterMs ?? timing.slowEveryMs)
  }

  private async lookOnce(
    { service: { source }, account, timing }: LookingAt,
    startedAt: number,
    running: AbortController
  ): Promise<void> {
    const file = this.file
    const goesOn = <T>(result: T): T => {
      const now = source.accounts.inTheInbox().find((a) => a.id === account.id)
      const same = now?.canLook && now.signIn === account.signIn
      if (running.signal.aborted || !file || this.file !== file || !same) throw new LookStopped()
      return result
    }
    const limited = async <T>(work: Promise<T>): Promise<T> => {
      try {
        return await within(work, source.lookWithinMs ?? LOOK_WITHIN_MS, 'Looking took too long')
      } finally {
        goesOn(undefined)
      }
    }
    const lookForThings = async (): Promise<{ ctx: unknown; things: LineThing[] } | null> => {
      const ctx = await limited(this.open(source, account.id, running.signal))
      return ctx === null ? null : { ctx, ...(await limited(source.feed.look(ctx))) }
    }
    const looked = await lookForThings().catch((error) => {
      if (!(error instanceof LookStopped)) timing.failingSince ??= Date.now()
      throw error
    })
    if (!looked || !file) {
      timing.failingSince ??= Date.now()
      return
    }
    delete timing.failingSince
    const { ctx } = looked
    const seen = looked.things.filter(({ id }) => THING_ID.test(id))
    if (seen.length < looked.things.length)
      console.error('[koloft] left out things with an id it cannot use from', source.name)
    const seenBefore = keyInLine(source.id, account.id)
    const isFirstLook = !file.accountsSeenBefore.has(seenBefore)
    file.accountsSeenBefore.add(seenBefore)
    file.lastLookAt.set(seenBefore, startedAt)
    for (const thing of seen) this.takeIn(file, source, account, thing, startedAt, isFirstLook)
    file.save()
    void this.score()
    const seenIds = new Set(seen.map((t) => t.id))
    const notSeen = [...file.things.values()].filter(
      (t) => t.source === source.id && t.accounts.includes(account.id) && !seenIds.has(t.id)
    )
    if (!notSeen.length) return
    const gone = await limited(
      source.feed.goneBecause(
        ctx,
        notSeen.map((t) => t.id)
      )
    )
    for (const thing of notSeen) {
      const reason = gone[thing.id]
      if (reason === undefined) continue
      thing.accounts = accountsThatSee(thing, source)
        .filter((a) => a.canLook && a.id !== account.id)
        .map((a) => a.id)
      if (!thing.accounts.length && reason !== LEAVES_WITHOUT_A_WORD) thing.gone = reason
    }
    void this.place()
  }

  private takeIn(
    file: LineFile,
    source: LineSource,
    account: LineAccount,
    seen: LineThing,
    lookStartedAt: number,
    isFirstLook: boolean
  ): void {
    const key = keyInLine(source.id, seen.id)
    const known = file.things.get(key)
    const thing: ThingInLine = known ?? {
      id: seen.id,
      source: source.id,
      accounts: [],
      at: seen.at,
      othersAt: seen.othersAt,
      seenAt: lookStartedAt,
      ...((isFirstLook || seen.old) && { staysQuietWhenFirstRanked: true })
    }
    thing.accounts = [...new Set([...thing.accounts, account.id])]
    thing.at = Math.max(thing.at, seen.at)
    thing.othersAt = Math.max(thing.othersAt, seen.othersAt)
    thing.seenAt = Math.max(thing.seenAt, lookStartedAt)
    thing.workspaces = seen.workspaces
    thing.branches = seen.branches
    file.things.set(key, thing)
    this.refused.delete(key)
    const isTheOneItIsReadThrough = accountsThatSee(thing, source)[0]?.id === account.id
    if (!isTheOneItIsReadThrough && this.contents.has(key)) return
    this.contents.set(key, seen)
    thing.takenCareOfBy = seen.takenCareOfBy
    thing.asksForAJob = seen.asksForAJob && true
    thing.ownerSpokeLast = seen.ownerSpokeLast
  }

  private async sessionsOn(file: LineFile): Promise<Map<string, SessionOnIt> | null> {
    const { sessions } = this.deps
    this.waitsForSessions = !sessions.ready()
    if (this.waitsForSessions) return null
    const open = [...file.things.values()].filter((t) => t.accounts.length)
    const on = await sessions.on(
      open.flatMap(({ id, branches, takenCareOfBy = [] }) => [{ id, branches }, ...takenCareOfBy])
    )
    this.waitsForSessions = !sessions.ready()
    return this.waitsForSessions || this.file !== file ? null : on
  }

  private lineNow(file: LineFile, sessionsOn: LineNow['sessionsOn']): LineNow {
    const startingASession = new Set<string>()
    const ownerIsNotDoneWith = new Set<string>()
    let ours = 0
    let open = 0
    for (const { source, handle } of this.services.values()) {
      open = handle.openInTheWholeInbox()
      for (const card of handle.list({ state: 'needs-you' })) {
        ours++
        const key = keyInLine(source.id, card.key)
        if (card.startingASession) startingASession.add(key)
        else if (card.ownerIsNotDone) ownerIsNotDoneWith.add(key)
      }
    }
    return {
      things: file.things,
      hasContent: (key) => this.contents.has(key) && !this.refused.has(key),
      itsJobIsOutOfDate: (key) => this.itsJobIsOutOfDate(file, key),
      settings: this.deps.settings(),
      sessionsOn,
      startingASession,
      ownerIsNotDoneWith,
      otherCards: open - ours,
      now: Date.now()
    }
  }

  private itsJobIsOutOfDate(file: LineFile, key: string): boolean {
    const seen = this.contents.get(key)
    return (
      !!seen?.asksForAJob &&
      file.things.get(key)?.ranking?.rankedFrom !== rankedFrom(seen, this.deps.settings().matters)
    )
  }

  private isToBeComparedWithDismissed(file: LineFile, key: string): boolean {
    const thing = file.things.get(key)
    const dismissedAt = file.lastDismissedAt()
    return (
      !!thing?.asksForAJob &&
      !thing.inInbox &&
      this.contents.has(key) &&
      (thing.ranking?.knewDismissedUntil ?? 0) < dismissedAt &&
      this.couldNotCompareUntil < dismissedAt
    )
  }

  private nextToCompareWithDismissed(file: LineFile, line: LineNow): string[] {
    const { in: isIn, wait } = whoIsIn(line)
    const isToBeCompared = (key: string): boolean => this.isToBeComparedWithDismissed(file, key)
    if (!isIn.some(isToBeCompared)) return []
    return [...isIn, ...wait].filter(isToBeCompared).slice(0, THINGS_IN_ONE_ASK)
  }

  private score(): Promise<void> {
    return coalesce(`rank ${this.id}`, () => this.scoreOnce())
  }

  private async scoreOnce(): Promise<void> {
    const file = this.file
    if (!file) return
    const { matters } = this.deps.settings()
    const stop = new AbortController()
    this.scoring = { stop, matters }
    this.couldNotCompareUntil = 0
    void this.place()
    try {
      this.followTheInbox(file)
      await this.scoreWhatChanged(file, matters, stop.signal)
    } catch (error) {
      console.error('[koloft] could not rank what waits for the Inbox', error)
    }
    this.scoring = undefined
    await this.place()
  }

  private async scoreWhatChanged(
    file: LineFile,
    matters: string,
    signal: AbortSignal
  ): Promise<void> {
    const on = await this.sessionsOn(file)
    if (!on) return
    const line = this.lineNow(file, on)
    const dismissedAt = file.lastDismissedAt()
    const compareAgain = this.nextToCompareWithDismissed(file, line)
    const changed = [...this.contents].filter(([key, seen]) => {
      const thing = file.things.get(key)
      if (!thing || !waitsForTheOwner(thing, line)) return false
      const from = rankedFrom(seen, matters)
      const leftOut = this.leftOut.get(key)
      if (leftOut && leftOut.from !== from) this.leftOut.delete(key)
      const mayAsk = leftOut?.from !== from || line.now >= leftOut.askAgainAt
      return mayAsk && (thing.ranking?.rankedFrom !== from || compareAgain.includes(key))
    })
    type Seen = [key: string, thing: LineThing]
    const newestFirstAndLeftOutLast = ([x, a]: Seen, [y, b]: Seen): number =>
      (this.leftOut.get(x)?.times ?? 0) - (this.leftOut.get(y)?.times ?? 0) || b.at - a.at
    const kindOf = ([key, { asksForAJob }]: Seen): string =>
      !asksForAJob ? 'no job' : file.wasDismissed(key) ? 'dismissed before' : 'job'
    const groups = ['job', 'dismissed before', 'no job']
      .flatMap((kind) =>
        inGroups(
          changed.filter((one) => kindOf(one) === kind).sort(newestFirstAndLeftOutLast),
          THINGS_IN_ONE_ASK
        )
      )
      .sort(([a], [b]) => newestFirstAndLeftOutLast(a, b))
    let noAnswersInARow = 0
    const askInTurn = async (): Promise<void> => {
      for (let group = groups.shift(); group; group = groups.shift()) {
        const asked = new Map<string, ThingToScore>(
          group.filter(([key]) => file.things.get(key)?.accounts.length)
        )
        if (!asked.size) continue
        const knewDismissedUntil = file.lastDismissedAt()
        const { scores, anAiAnswered } = await this.deps.scorer({
          things: asked,
          matters,
          ...(group[0][1].asksForAJob && {
            askForJobsIn: thoseWithANameOfTheirOwn(this.deps.sidebar()),
            dismissed: file.dismissedOtherThan(asked)
          }),
          readMore: (key) => this.readMore(file, key, signal),
          signal
        })
        if (signal.aborted || this.file !== file) return
        noAnswersInARow = scores.size ? 0 : noAnswersInARow + 1
        for (const [key, thing] of asked)
          if (scores.has(key)) this.leftOut.delete(key)
          else if (anAiAnswered) this.waitLongerFor(key, rankedFrom(thing, matters))
        for (const [key, score] of scores) {
          const thing = file.things.get(key)
          if (!thing) continue
          const level =
            score.level === 'high' && this.contents.get(key)?.neverHigh ? 'normal' : score.level
          const ranked = asked.get(key)!
          const from = rankedFrom(ranked, matters)
          const onlyComparedAgain = thing.ranking?.rankedFrom === from
          thing.ranking = {
            ...(thing.ranking && onlyComparedAgain
              ? { ...thing.ranking, skip: score.skip }
              : { ...score, level, rankedFrom: from }),
            ...(ranked.asksForAJob && { knewDismissedUntil })
          }
          if (ranked.asksForAJob && !score.skip) thing.neededTheOwnerFor = wordsIn(ranked)
          if (thing.staysQuietWhenFirstRanked && level === 'high') thing.rang = true
          delete thing.staysQuietWhenFirstRanked
        }
        file.save()
        if (noAnswersInARow >= NO_ANSWERS_BEFORE_ASKING_STOPS) return
      }
    }
    if (compareAgain.length) this.couldNotCompareUntil = dismissedAt
    await Promise.all(Array.from({ length: ASKS_AT_ONCE }, askInTurn))
    const isCompared = (key: string): boolean =>
      (file.things.get(key)?.ranking?.knewDismissedUntil ?? 0) >= dismissedAt
    if (signal.aborted || compareAgain.some(isCompared)) this.couldNotCompareUntil = 0
  }

  private waitLongerFor(key: string, from: string): void {
    const times = (this.leftOut.get(key)?.times ?? 0) + 1
    const waitMin = Math.min(
      LEFT_OUT_ASKED_AGAIN_AFTER_MIN * 2 ** (times - 1),
      LEFT_OUT_ASKED_AGAIN_AFTER_AT_MOST_MIN
    )
    this.leftOut.set(key, { from, times, askAgainAt: Date.now() + this.minutes(waitMin) })
  }

  private async readMore(file: LineFile, key: string, signal: AbortSignal): Promise<string> {
    const thing = file.things.get(key)
    const source = thing && this.services.get(thing.source)?.source
    const account = source && accountsThatSee(thing, source)[0]
    if (!account) throw new Error('no account sees this any more')
    const read = async (): Promise<string> => {
      const ctx = await this.open(source, account.id, signal)
      if (ctx === null) throw new Error('the account is offline')
      return source.feed.readMore(ctx, thing.id)
    }
    try {
      return await within(read(), READ_MORE_WITHIN_MS, 'Reading more took too long')
    } catch (error) {
      if (error instanceof FeedSlowDown)
        this.slowDown(source, this.timingOf(keyInLine(source.id, account.id)), error)
      throw error
    }
  }

  private place(): Promise<void> {
    return coalesce(`place ${this.id}`, async () => {
      try {
        if (this.file) await this.placeOnce(this.file)
      } catch (error) {
        console.error('[koloft] could not put the line into the Inbox', error)
      }
    })
  }

  private async placeOnce(file: LineFile): Promise<void> {
    const on = await this.sessionsOn(file)
    if (!on) return
    this.followTheInbox(file)
    this.takeOutWhatIsDone(file, this.lineNow(file, on))
    if (!this.scoring) this.fillThePlaces(file, this.lineNow(file, on))
    this.tellWhatIsNotShown(this.lineNow(file, on))
    file.save()
  }

  private handled(thing: ThingInLine, handled: Handled): void {
    thing.handled = handled
    delete thing.inInbox
    delete thing.rang
    delete thing.staysQuietWhenFirstRanked
  }

  private forget(file: LineFile, key: string): void {
    file.things.delete(key)
    this.contents.delete(key)
    this.posted.delete(key)
    this.refused.delete(key)
    this.leftOut.delete(key)
  }

  private followTheInbox(file: LineFile): void {
    for (const { source, handle } of this.services.values()) {
      const cards = new Map(handle.list().map((card) => [card.key, card]))
      for (const [key, thing] of file.things) {
        if (thing.source !== source.id) continue
        const card = cards.get(thing.id)
        if (card?.outcome === 'dismissed') file.learnDismissed(key, card)
        else if (card) file.forgetDismissed(key)
        if (!thing.inInbox) continue
        if (!card) {
          delete thing.inInbox
          this.posted.delete(key)
        } else if (card.state === 'closed')
          this.handled(thing, {
            how: HOW_IT_WAS_HANDLED[card.outcome ?? 'withdrawn'],
            at: card.closedAt ?? Date.now(),
            othersAt: thing.shownOthersAt ?? thing.othersAt
          })
      }
      for (const { key, state } of cards.values()) {
        const thing = file.things.get(keyInLine(source.id, key))
        if (state !== 'needs-you' || thing?.inInbox) continue
        if (thing) thing.inInbox = true
        else handle.remove(key)
      }
    }
  }

  private takeOutWhatIsDone(file: LineFile, line: LineNow): void {
    const { sessionsOn, startingASession, now } = line
    for (const thing of file.things.values())
      if (thing.takenCareOfBy?.some(({ id }) => sessionsOn.has(id))) thing.aSessionTookCare = {}
      else if (thing.aSessionTookCare) thing.aSessionTookCare.overAt ??= now
    for (const [key, thing] of file.things) {
      const handle = this.services.get(thing.source)?.handle
      if (!handle || startingASession.has(key)) continue
      const { othersAt } = thing
      const onIt = sessionsOn.get(thing.id)
      if (thing.gone !== undefined) {
        if (thing.accounts.length) {
          delete thing.gone
          continue
        }
        handle.withdraw(thing.id, thing.gone)
        this.forget(file, key)
      } else if (!thing.accounts.length) {
        if (thing.inInbox) handle.remove(thing.id)
        delete thing.inInbox
        if (!thing.handled) this.forget(file, key)
      } else if (onIt) {
        handle.withdraw(thing.id, `On it: “${onIt.title}”`, onIt)
        if (!thing.handled || thing.handled.how === 'settled')
          this.handled(thing, { how: 'session', at: now, othersAt })
        if (thing.handled?.how !== 'session') continue
        thing.handled.sessionSeen = true
        delete thing.handled.sessionOverAt
      } else {
        if (thing.handled?.sessionSeen) thing.handled.sessionOverAt ??= now
        const other = thing.inInbox && whoTakesCareOf(thing, line)
        if (!other) continue
        handle.withdraw(thing.id, `${other} takes care of it`)
        this.handled(thing, { how: 'taken-care-of', at: now, othersAt })
      }
    }
  }

  private fillThePlaces(file: LineFile, line: LineNow): void {
    for (const [key, thing] of file.things)
      if (thing.inInbox && !line.startingASession.has(key) && this.isSettled(thing, key, line)) {
        const why = thing.ownerSpokeLast ? THE_OWNER_ANSWERED : NOTHING_IS_LEFT
        this.services.get(thing.source)?.handle.withdraw(thing.id, why)
        this.handled(thing, { how: 'settled', at: line.now, othersAt: thing.othersAt })
        this.posted.delete(key)
      }
    const isIn = new Set(whoIsIn(line).in)
    for (const [key, thing] of file.things) {
      if (!thing.inInbox || isIn.has(key)) continue
      const isJudgedByWhatItSaysNow = this.contents.has(key) && !line.itsJobIsOutOfDate(key)
      if (thing.asksForAJob && thing.ranking?.skip && !isJudgedByWhatItSaysNow) continue
      this.services.get(thing.source)?.handle.remove(thing.id)
      delete thing.inInbox
      this.posted.delete(key)
    }
    const toCompareFirst = [...isIn].filter((key) => this.isToBeComparedWithDismissed(file, key))
    if (toCompareFirst.length) void this.score()
    for (const key of isIn)
      if (!line.startingASession.has(key) && !toCompareFirst.includes(key)) this.post(file, key)
  }

  private isSettled(thing: ThingInLine, key: string, line: LineNow): boolean {
    const seen = this.contents.get(key)
    return (
      !!seen?.asksForAJob &&
      !!thing.ranking?.skip &&
      !line.itsJobIsOutOfDate(key) &&
      thing.neededTheOwnerFor !== wordsIn(seen)
    )
  }

  private post(file: LineFile, key: string): void {
    const thing = file.things.get(key)!
    const seen = this.contents.get(key)
    const service = this.services.get(thing.source)
    if (!seen || !service || !thing.ranking) return
    if (seen.asksForAJob && (!thing.ranking.job || this.itsJobIsOutOfDate(file, key))) return
    const { level, score } = thing.ranking
    const input = this.cardOf(service.source, thing, seen)
    const order = HIGHEST_SCORE - score
    const startsIn = this.startsIn(thing)
    const text = JSON.stringify([input, order, startsIn])
    if (!thing.inInbox || this.posted.get(key) !== text) {
      try {
        const result = service.handle.post(input, {
          order,
          startsIn,
          bringBack: !!thing.handled,
          quiet: !!thing.rang
        })
        if (result.status === 'settled') {
          this.handled(thing, {
            how: HOW_IT_WAS_HANDLED[result.outcome],
            at: result.closedAt,
            othersAt: thing.shownOthersAt ?? Math.min(thing.othersAt, result.closedAt)
          })
          void this.place()
          return
        }
      } catch (error) {
        console.error('[koloft] the Inbox refused a card of', service.source.name, error)
        this.refused.add(key)
        if (!thing.inInbox) void this.place()
        return
      }
    }
    this.posted.set(key, text)
    thing.inInbox = true
    delete thing.handled
    thing.shownOthersAt = thing.othersAt
    if (level === 'high') thing.rang = true
  }

  private startsIn({ ranking }: ThingInLine): StartsIn | undefined {
    const guess = thoseWithANameOfTheirOwn(this.deps.sidebar()).find(
      ({ path }) => path === ranking?.job?.workspace
    )
    return guess && { workspace: guess.path, name: guess.name }
  }

  private cardOf(source: LineSource, thing: ThingInLine, seen: LineThing): InboxCardInput {
    const { level, why, job } = thing.ranking!
    const account = accountsThatSee(thing, source)[0]
    const blocks = keepWhatButtonsTake(seen.card.blocks ?? [], INBOX_LIMIT.blocks - 1)
    return {
      ...seen.card,
      ...(job &&
        seen.asksForAJob && { actions: [buttonFor(job, thing.id, seen.asksForAJob.task)] }),
      key: thing.id,
      title: seen.title,
      level,
      where: { ...(account && { account: account.label }), ...seen.card.where },
      happenedAt: seen.card.happenedAt ?? seen.at,
      blocks: [{ type: 'text', text: `Here because: ${why || seen.why}` }, ...blocks]
    }
  }

  private tellWhatIsNotShown(line: LineNow): void {
    const { wait, notRanked } = whoIsIn(line)
    const open = this.words?.openInTheWholeInbox() ?? 0
    const nothingIsRankedYet = ![...line.things.values()].some((t) => t.ranking)
    if (!this.scoring || nothingIsRankedYet)
      this.words?.say({
        above: notRanked.length ? `${things(notRanked.length, 'new ')} not ranked yet` : undefined,
        below:
          wait.length && open
            ? `${things(wait.length, 'more ')} ${wait.length === 1 ? 'waits' : 'wait'} behind ${open === 1 ? 'this one' : `these ${open}`}`
            : undefined
      })
  }
}
