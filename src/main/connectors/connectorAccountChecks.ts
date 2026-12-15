import type {
  ConnectorAccountMeta,
  ConnectorDefinition,
  ConnectorHealthResult
} from '@core/connector'
import { pluginStateOf } from '@core/switches'
import type { ConnectorAccountStore } from './connectorAccountStore'
import type { ConnectorRegistry } from './connectorRegistry'
import type { ConnectorSecretStore } from './connectorSecretStore'

export const CONNECTOR_ACCOUNT_CHECK_EVERY_MS = 6 * 3_600_000
export const CONNECTOR_FIRST_CHECK_AFTER_MS = 3_000
export const CONNECTOR_SAME_ACCOUNT_CHECK_GAP_MS = 60_000

export interface ConnectorAccountChecksDeps {
  registry: ConnectorRegistry
  accounts: ConnectorAccountStore
  secrets: ConnectorSecretStore
  isPluginOn?: (connectorId: string) => boolean
  isRemoving?: (accountId: string) => boolean
  now?: () => number
  firstCheckAfterMs?: number
  checkEveryMs?: number
  sameAccountGapMs?: number
  onExpired?: (account: ConnectorAccountMeta) => void
  onStillExpired?: (account: ConnectorAccountMeta) => void
  onBeforeReconnected?: (account: ConnectorAccountMeta) => void
  onReconnected?: (account: ConnectorAccountMeta, previousAuthEpoch: number) => void
  onChanged?: () => void
  onSweepDone?: () => void
}

export class ConnectorAccountChecks {
  private readonly lastStarted = new Map<string, number>()
  private readonly running = new Map<string, Promise<void>>()
  private readonly isPluginOn: (connectorId: string) => boolean
  private readonly now: () => number
  private readonly firstCheckAfterMs: number
  private readonly checkEveryMs: number
  private readonly sameAccountGapMs: number
  private firstTimer: ReturnType<typeof setTimeout> | null = null
  private sweepTimer: ReturnType<typeof setInterval> | null = null

  constructor(private readonly deps: ConnectorAccountChecksDeps) {
    this.isPluginOn = deps.isPluginOn ?? ((id) => pluginStateOf(id).on)
    this.now = deps.now ?? Date.now
    this.firstCheckAfterMs = deps.firstCheckAfterMs ?? CONNECTOR_FIRST_CHECK_AFTER_MS
    this.checkEveryMs = deps.checkEveryMs ?? CONNECTOR_ACCOUNT_CHECK_EVERY_MS
    this.sameAccountGapMs = deps.sameAccountGapMs ?? CONNECTOR_SAME_ACCOUNT_CHECK_GAP_MS
  }

  start(): void {
    this.stop()
    this.firstTimer = setTimeout(() => {
      this.firstTimer = null
      void this.checkAll()
    }, this.firstCheckAfterMs)
    this.firstTimer.unref?.()
    this.sweepTimer = setInterval(() => void this.checkAll(), this.checkEveryMs)
    this.sweepTimer.unref?.()
  }

  stop(): void {
    if (this.firstTimer) {
      clearTimeout(this.firstTimer)
      this.firstTimer = null
    }
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer)
      this.sweepTimer = null
    }
  }

  async checkAll(opts?: { force?: boolean }): Promise<void> {
    const accounts = this.deps.accounts.listAccounts()
    await Promise.all(accounts.map((a) => this.checkOne(a.id, opts)))
    this.deps.onSweepDone?.()
  }

  checkOne(accountId: string, opts?: { force?: boolean }): Promise<void> {
    if (this.deps.isRemoving?.(accountId)) return Promise.resolve()
    const pending = this.running.get(accountId)
    if (pending) {
      if (!opts?.force) return pending
      return pending.then(() => this.checkOne(accountId, { force: true }))
    }
    const account = this.deps.accounts.getAccount(accountId)
    if (!account) return Promise.resolve()
    const def = this.deps.registry.get(account.connectorId)
    if (!def || !this.isPluginOn(account.connectorId)) return Promise.resolve()
    const currentNow = this.now()
    const last = this.lastStarted.get(accountId)
    if (!opts?.force && last !== undefined && currentNow - last < this.sameAccountGapMs) {
      return Promise.resolve()
    }
    this.lastStarted.set(accountId, currentNow)
    const run = this.runCheck(account, def).finally(() => {
      if (this.running.get(accountId) === run) this.running.delete(accountId)
    })
    this.running.set(accountId, run)
    return run
  }

  private async probe(
    def: ConnectorDefinition,
    account: ConnectorAccountMeta
  ): Promise<ConnectorHealthResult> {
    try {
      const secret =
        def.requiresSecret === false ? null : await this.deps.secrets.getSecret(def.id, account.id)
      return await def.checkHealth(account, secret)
    } catch {
      return 'unknown'
    }
  }

  private async runCheck(account: ConnectorAccountMeta, def: ConnectorDefinition): Promise<void> {
    const startedEpoch = account.authEpoch
    const health = await this.probe(def, account)
    if (health === 'unknown') return
    const latest = this.deps.accounts.getAccount(account.id)
    if (
      !latest ||
      latest.authEpoch !== startedEpoch ||
      !this.isPluginOn(account.connectorId) ||
      this.deps.isRemoving?.(account.id)
    ) {
      return
    }
    if (health === 'offline') {
      const changed = !latest.offline
      this.deps.accounts.setOffline(account.id, true)
      if (changed) this.deps.onChanged?.()
      return
    }
    const wasOffline = latest.offline
    this.deps.accounts.setOffline(account.id, false)
    const prevStatus = latest.status
    if (health === 'expired') {
      if (prevStatus !== 'expired') {
        const updated = this.deps.accounts.setStatus(account.id, 'expired')
        if (updated) this.deps.onExpired?.(updated)
        this.deps.onChanged?.()
      } else {
        this.deps.onStillExpired?.(latest)
        if (wasOffline) this.deps.onChanged?.()
      }
      return
    }
    if (prevStatus === 'expired') {
      this.deps.onBeforeReconnected?.(latest)
      const updated = this.deps.accounts.markReconnected(account.id)
      if (updated) this.deps.onReconnected?.(updated, startedEpoch)
      this.deps.onChanged?.()
    } else if (prevStatus !== 'ok') {
      this.deps.accounts.setStatus(account.id, 'ok')
      this.deps.onChanged?.()
    } else if (wasOffline) {
      this.deps.onChanged?.()
    }
  }
}
