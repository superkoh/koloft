import {
  FeedSlowDown,
  connectorOfFeedToken,
  feedAccountToken,
  feedTokenOfCard,
  type ConnectorAccountMeta,
  type ConnectorDefinition,
  type InboxFeed
} from '@core/connector'
import type { InboxAction, InboxCard, InboxPlace, PickedPlace } from '@shared/inbox'
import type { ConnectorAccountStore } from '../connectorAccountStore'
import type { ConnectorRegistry } from '../connectorRegistry'
import type { ConnectorSecretStore } from '../connectorSecretStore'
import type { FeedJudge } from './feedJudge'
import { FeedLedger, type FeedBook } from './feedLedger'
import { feedPlaces, type FeedStartResult, type SidebarWorkspace } from './feedPlaces'
import {
  CATCH_UP_REACHES_BACK_MS,
  FeedRoundStopped,
  matchWithTheInbox,
  runFeedRound,
  type FeedInboxHandle
} from './feedRound'

export const FEED_TICK_MS = 15_000
export const FEED_FIRST_LOOK_AFTER_MS = 5_000
export const FEED_LOCK_TRIED_EVERY_MS = 60_000
export const ACCOUNTS_LOOKED_AT_ONCE = 2
export const SLOWEST_LOOK_EVERY_MS = 60 * 60_000
const MINUTE_MS = 60_000

export interface FeedInboxService {
  register(def: {
    id: string
    name: string
    placesFor(card: Readonly<InboxCard>, action: Readonly<InboxAction>): Promise<InboxPlace[]>
    beforeStart(
      card: Readonly<InboxCard>,
      action: Readonly<InboxAction>,
      picked?: Readonly<PickedPlace>
    ): Promise<FeedStartResult>
  }): FeedInboxHandle
}

export interface FeedRunnerDeps {
  inbox: FeedInboxService
  registry: ConnectorRegistry
  accounts: ConnectorAccountStore
  secrets: ConnectorSecretStore
  judge: FeedJudge
  ledgerFile: string
  takeLock(): boolean
  releaseLock(): void
  isPluginOn(connectorId: string): boolean
  isRemoving(accountId: string): boolean
  checkOne(accountId: string, opts: { force: true }): Promise<void>
  setBinding(workspace: string, connectorId: string, accountId: string): boolean
  sidebar(): SidebarWorkspace[]
  now?: () => number
  tickMs?: number
  firstLookAfterMs?: number
  lockTriedEveryMs?: number
  minuteMs?: number
}

interface FeedService {
  def: ConnectorDefinition
  feed: InboxFeed
  handle: FeedInboxHandle
}

interface AccountTiming {
  startedAt?: number
  slowUntil?: number
  slowEveryMs?: number
  running?: AbortController
}

export const feedSourceId = (connectorId: string): string => `feed:${connectorId}`

export class FeedRunner {
  private readonly services = new Map<string, FeedService>()
  private readonly timings = new Map<string, AccountTiming>()
  private readonly now: () => number
  private ledger: FeedLedger | null = null
  private lockTriedAt: number | undefined
  private firstLook: ReturnType<typeof setTimeout> | undefined
  private ticking: ReturnType<typeof setInterval> | undefined

  constructor(private readonly deps: FeedRunnerDeps) {
    this.now = deps.now ?? Date.now
    for (const def of deps.registry.list()) {
      if (!def.inboxFeed) continue
      const places = feedPlaces({
        connectorId: def.id,
        connectorName: def.name,
        accounts: deps.accounts,
        sidebar: deps.sidebar,
        workspacesInCard: (token, key) =>
          (this.ledger ?? new FeedLedger(deps.ledgerFile)).thingOfCard(token, key)?.workspaces,
        setBinding: deps.setBinding
      })
      const handle = deps.inbox.register({ id: feedSourceId(def.id), name: def.name, ...places })
      this.services.set(def.id, { def, feed: def.inboxFeed, handle })
    }
  }

  start(): void {
    if (!this.services.size) return
    this.firstLook = setTimeout(() => {
      this.tick()
      this.ticking = setInterval(() => this.tick(), this.deps.tickMs ?? FEED_TICK_MS)
    }, this.deps.firstLookAfterMs ?? FEED_FIRST_LOOK_AFTER_MS)
  }

  stop(): void {
    clearTimeout(this.firstLook)
    clearInterval(this.ticking)
    for (const timing of this.timings.values()) timing.running?.abort()
    if (!this.ledger) return
    this.ledger = null
    this.deps.releaseLock()
  }

  lookNow(accountId?: string): void {
    for (const [id, timing] of this.timings)
      if (!accountId || id === accountId) delete timing.startedAt
    if (this.ticking) this.tick()
  }

  followSettings(): void {
    const wanted = this.wantedTokens()
    if (this.ledger) {
      for (const token of this.ledger.tokens()) {
        const service = this.services.get(connectorOfFeedToken(token))
        if (service && !wanted.has(token)) forgetWhatIsOpen(this.ledger.book(token), service.handle)
      }
      this.ledger.save()
    }
    for (const { handle } of this.services.values())
      for (const { key } of handle.list({ state: 'needs-you' }))
        if (!wanted.has(feedTokenOfCard(key))) handle.remove(key)
    for (const [accountId, timing] of this.timings) {
      const account = this.deps.accounts.getAccount(accountId)
      if (account && this.isWanted(account)) continue
      timing.running?.abort()
      delete timing.startedAt
    }
    if (this.ticking) this.tick()
  }

  private isWanted(account: ConnectorAccountMeta): boolean {
    return (
      this.deps.isPluginOn(account.connectorId) && this.deps.accounts.inboxSetting(account.id).on
    )
  }

  private mayLook(account: ConnectorAccountMeta): boolean {
    return (
      this.isWanted(account) && account.status !== 'expired' && !this.deps.isRemoving(account.id)
    )
  }

  private wantedTokens(): Set<string> {
    return new Set(
      this.deps.accounts
        .listAccounts()
        .filter((a) => this.isWanted(a))
        .map(feedAccountToken)
    )
  }

  private haveLock(): boolean {
    if (this.ledger) return true
    const now = this.now()
    const everyMs = this.deps.lockTriedEveryMs ?? FEED_LOCK_TRIED_EVERY_MS
    if (this.lockTriedAt !== undefined && now - this.lockTriedAt < everyMs) return false
    this.lockTriedAt = now
    if (!this.deps.takeLock()) return false
    this.ledger = new FeedLedger(this.deps.ledgerFile)
    this.lookAgainForLostCards(this.ledger)
    this.followSettings()
    return true
  }

  private lookAgainForLostCards(ledger: FeedLedger): void {
    for (const token of ledger.tokens()) {
      const service = this.services.get(connectorOfFeedToken(token))
      if (!service) continue
      const book = ledger.book(token)
      const inInbox = new Set(service.handle.list().map((c) => c.key))
      const lost = Object.entries(book.things).filter(
        ([, thing]) => thing.outcome === 'card' && !inInbox.has(thing.key!)
      )
      if (!lost.length) continue
      for (const [id] of lost) delete book.things[id]
      if (book.since !== null)
        book.since = Math.min(book.since, this.now() - CATCH_UP_REACHES_BACK_MS)
    }
  }

  private everyMs(connectorId: string): number {
    return this.deps.accounts.inboxEveryMin(connectorId) * (this.deps.minuteMs ?? MINUTE_MS)
  }

  private isDue(account: ConnectorAccountMeta, timing: AccountTiming): boolean {
    const now = this.now()
    return (
      now >= (timing.slowUntil ?? 0) &&
      (timing.startedAt === undefined ||
        now >= timing.startedAt + this.everyMs(account.connectorId))
    )
  }

  private tick(): void {
    if (!this.haveLock()) return
    for (const service of this.services.values())
      for (const account of this.deps.accounts.listAccounts(service.def.id)) {
        const looking = [...this.timings.values()].filter((t) => t.running).length
        if (looking >= ACCOUNTS_LOOKED_AT_ONCE) return
        const timing = this.timings.get(account.id) ?? {}
        this.timings.set(account.id, timing)
        if (timing.running || !this.mayLook(account) || !this.isDue(account, timing)) continue
        void this.look(service, account.id, timing)
      }
  }

  private async look(
    service: FeedService,
    accountId: string,
    timing: AccountTiming
  ): Promise<void> {
    const running = new AbortController()
    timing.running = running
    timing.startedAt = this.now()
    try {
      await this.oneRound(service, accountId, running.signal)
      delete timing.slowUntil
      delete timing.slowEveryMs
    } catch (error) {
      if (error instanceof FeedRoundStopped) delete timing.startedAt
      else if (error instanceof FeedSlowDown) {
        const everyMs = timing.slowEveryMs ?? this.everyMs(service.def.id)
        timing.slowEveryMs = Math.min(SLOWEST_LOOK_EVERY_MS, everyMs * 2)
        timing.slowUntil = this.now() + (error.retryAfterMs ?? timing.slowEveryMs)
      } else {
        console.error('[koloft] could not look at', service.def.name, error)
        await this.deps.checkOne(accountId, { force: true })
      }
    } finally {
      delete timing.running
      if (this.ledger) this.tick()
    }
  }

  private async oneRound(
    { def, feed, handle }: FeedService,
    accountId: string,
    signal: AbortSignal
  ): Promise<void> {
    const { accounts, secrets } = this.deps
    if (accounts.getAccount(accountId)?.offline) {
      await this.deps.checkOne(accountId, { force: true })
      if (accounts.getAccount(accountId)?.offline) return
    }
    const account = accounts.getAccount(accountId)
    const ledger = this.ledger
    if (!account || !ledger) return
    const { wish } = accounts.inboxSetting(accountId)
    const token = feedAccountToken(account)
    const stillWanted = (): boolean => {
      const now = accounts.getAccount(accountId)
      return (
        !signal.aborted &&
        this.ledger === ledger &&
        !!now &&
        this.mayLook(now) &&
        now.authEpoch === account.authEpoch &&
        accounts.inboxSetting(accountId).wish === wish
      )
    }
    const secret = def.requiresSecret === false ? null : await secrets.getSecret(def.id, accountId)
    if (!stillWanted()) throw new FeedRoundStopped()
    await runFeedRound({
      feed,
      serviceName: def.name,
      handle,
      token,
      context: { account, secret, signal },
      wish,
      book: ledger.book(token),
      save: () => ledger.save(),
      judge: this.deps.judge,
      now: this.now,
      stillWanted
    })
  }
}

function forgetWhatIsOpen(book: FeedBook, handle: FeedInboxHandle): void {
  matchWithTheInbox(book, handle)
  for (const [id, thing] of Object.entries(book.things))
    if (thing.outcome === 'card' || thing.outcome === 'left-out') delete book.things[id]
  book.lookedAt = null
  book.since = null
  book.roundsFailed = {}
  delete book.catchUp
}
