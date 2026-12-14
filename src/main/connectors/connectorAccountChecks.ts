import type {
  ConnectorAccountMeta,
  ConnectorDefinition,
  ConnectorHealthResult
} from '@core/connector'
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
  now?: () => number
  firstCheckAfterMs?: number
  checkEveryMs?: number
  sameAccountGapMs?: number
  onExpired?: (account: ConnectorAccountMeta) => void
  onReconnected?: (account: ConnectorAccountMeta) => void
  onSweepDone?: () => void
}

export class ConnectorAccountChecks {
  private readonly lastStarted = new Map<string, number>()
  private readonly running = new Map<string, Promise<void>>()
  private readonly now: () => number
  private readonly firstCheckAfterMs: number
  private readonly checkEveryMs: number
  private readonly sameAccountGapMs: number
  private firstTimer: ReturnType<typeof setTimeout> | null = null
  private sweepTimer: ReturnType<typeof setInterval> | null = null

  constructor(private readonly deps: ConnectorAccountChecksDeps) {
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

  async checkAll(): Promise<void> {
    const accounts = this.deps.accounts.listAccounts()
    await Promise.all(accounts.map((a) => this.checkOne(a.id)))
    this.deps.onSweepDone?.()
  }

  checkOne(accountId: string, opts?: { force?: boolean }): Promise<void> {
    const pending = this.running.get(accountId)
    if (pending) return pending
    const currentNow = this.now()
    const last = this.lastStarted.get(accountId)
    if (!opts?.force && last !== undefined && currentNow - last < this.sameAccountGapMs) {
      return Promise.resolve()
    }
    this.lastStarted.set(accountId, currentNow)
    const run = this.runCheck(accountId).finally(() => this.running.delete(accountId))
    this.running.set(accountId, run)
    return run
  }

  private async probe(
    def: ConnectorDefinition,
    account: ConnectorAccountMeta
  ): Promise<ConnectorHealthResult> {
    const secret =
      def.requiresSecret === false ? null : await this.deps.secrets.getSecret(def.id, account.id)
    try {
      return await def.checkHealth(account, secret)
    } catch {
      return 'unknown'
    }
  }

  private async runCheck(accountId: string): Promise<void> {
    const account = this.deps.accounts.getAccount(accountId)
    if (!account) return
    const def = this.deps.registry.get(account.connectorId)
    if (!def) return
    const health = await this.probe(def, account)
    if (health === 'unknown') return
    if (health === 'offline') {
      this.deps.accounts.setOffline(accountId, true)
      return
    }
    this.deps.accounts.setOffline(accountId, false)
    const latest = this.deps.accounts.getAccount(accountId)
    if (!latest) return
    const prevStatus = latest.status
    if (health === 'expired') {
      if (prevStatus !== 'expired') {
        const updated = this.deps.accounts.setStatus(accountId, 'expired')
        if (updated) this.deps.onExpired?.(updated)
      }
      return
    }
    if (prevStatus !== 'ok') {
      const updated = this.deps.accounts.setStatus(accountId, 'ok')
      if (updated && prevStatus === 'expired') this.deps.onReconnected?.(updated)
    }
  }
}
