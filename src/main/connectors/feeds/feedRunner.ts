import {
  FeedSlowDown,
  connectorOfFeedToken,
  feedAccountToken,
  feedTokenOfCard,
  type ConnectorAccountMeta,
  type ConnectorDefinition,
  type InboxFeed
} from '@core/connector'
import type { ConnectorAccountStore } from '../connectorAccountStore'
import type { ConnectorRegistry } from '../connectorRegistry'
import type { ConnectorSecretStore } from '../connectorSecretStore'
import type { FeedJudge } from './feedJudge'
import { FeedLedger } from './feedLedger'
import { feedPlaces, type FeedPlaces, type SidebarWorkspace } from './feedPlaces'
import {
  CATCH_UP_REACHES_BACK_MS,
  FeedRoundStopped,
  openKeysOf,
  runFeedRound,
  type FeedInboxHandle
} from './feedRound'

export const FEED_TICK_MS = 15_000
export const FEED_FIRST_LOOK_AFTER_MS = 5_000
const FEED_LOCK_TRIED_EVERY_MS = 60_000
const ACCOUNTS_LOOKED_AT_ONCE = 2
const SLOWEST_LOOK_EVERY_MS = 60 * 60_000
const OFFLINE_TRIED_EVERY_MS = 60_000
const MINUTE_MS = 60_000

export interface FeedInboxService {
  register(def: { id: string; name: string } & FeedPlaces): FeedInboxHandle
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
  tickMs?: number
  firstLookAfterMs?: number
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
  wasOffline?: boolean
}

const feedSourceId = (connectorId: string): string => `feed:${connectorId}`

export class FeedRunner {
  private readonly services = new Map<string, FeedService>()
  private readonly timings = new Map<string, AccountTiming>()
  private ledger: FeedLedger | null = null
  private lockTriedAt: number | undefined
  private firstLook: ReturnType<typeof setTimeout> | undefined
  private ticking: ReturnType<typeof setInterval> | undefined

  constructor(private readonly deps: FeedRunnerDeps) {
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
    this.ticking = undefined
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
        if (service && !wanted.has(token))
          this.ledger.forgetAllButHandled(token, new Set(openKeysOf(service.handle)))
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
    const now = Date.now()
    if (this.lockTriedAt !== undefined && now - this.lockTriedAt < FEED_LOCK_TRIED_EVERY_MS)
      return false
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
      const keysInInbox = new Set(service.handle.list().map((c) => c.key))
      ledger.lookAgainForLostCards(token, keysInInbox, Date.now() - CATCH_UP_REACHES_BACK_MS)
    }
  }

  private everyMs(connectorId: string): number {
    return this.deps.accounts.inboxEveryMin(connectorId) * (this.deps.minuteMs ?? MINUTE_MS)
  }

  private isDue(account: ConnectorAccountMeta, timing: AccountTiming): boolean {
    const now = Date.now()
    if (now < (timing.slowUntil ?? 0)) return false
    const everyMs = this.everyMs(account.connectorId)
    const afterMs = timing.wasOffline ? Math.min(everyMs, OFFLINE_TRIED_EVERY_MS) : everyMs
    return timing.startedAt === undefined || now >= timing.startedAt + afterMs
  }

  private timingOf(accountId: string): AccountTiming {
    const timing = this.timings.get(accountId) ?? {}
    this.timings.set(accountId, timing)
    return timing
  }

  private tick(): void {
    if (!this.haveLock()) return
    const looking = [...this.timings.values()].filter((t) => t.running).length
    const longestAgoFirst = [...this.services.values()]
      .flatMap((service) =>
        this.deps.accounts
          .listAccounts(service.def.id)
          .map((account) => ({ service, account, timing: this.timingOf(account.id) }))
      )
      .filter(
        ({ account, timing }) =>
          !timing.running && this.mayLook(account) && this.isDue(account, timing)
      )
      .sort((a, b) => (a.timing.startedAt ?? 0) - (b.timing.startedAt ?? 0))
    for (const { service, account, timing } of longestAgoFirst.slice(
      0,
      ACCOUNTS_LOOKED_AT_ONCE - looking
    ))
      void this.look(service, account.id, timing)
  }

  private async look(
    service: FeedService,
    accountId: string,
    timing: AccountTiming
  ): Promise<void> {
    const running = new AbortController()
    timing.running = running
    timing.startedAt = Date.now()
    try {
      await this.oneRound(service, accountId, running.signal)
      delete timing.slowUntil
      delete timing.slowEveryMs
    } catch (error) {
      if (error instanceof FeedRoundStopped) delete timing.startedAt
      else if (error instanceof FeedSlowDown) {
        const everyMs = timing.slowEveryMs ?? this.everyMs(service.def.id)
        timing.slowEveryMs = Math.min(SLOWEST_LOOK_EVERY_MS, everyMs * 2)
        timing.slowUntil = Date.now() + (error.retryAfterMs ?? timing.slowEveryMs)
      } else {
        console.error('[koloft] could not look at', service.def.name, error)
        await this.deps.checkOne(accountId, { force: true })
      }
    } finally {
      delete timing.running
      timing.wasOffline = this.deps.accounts.getAccount(accountId)?.offline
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
        !!now &&
        this.mayLook(now) &&
        now.authEpoch === account.authEpoch &&
        accounts.inboxSetting(accountId).wish === wish
      )
    }
    const secret = def.requiresSecret === false ? null : await secrets.getSecret(def.id, accountId)
    if (!stillWanted()) throw new FeedRoundStopped()
    if (def.requiresSecret !== false && secret === null) throw new Error('no saved sign-in')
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
      stillWanted
    })
  }
}
