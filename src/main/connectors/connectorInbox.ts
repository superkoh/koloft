import type {
  AccountIdsByConnector,
  ConnectorAccountMeta,
  ConnectorAccountView,
  ConnectorServiceView,
  ConnectorsSnapshot
} from '@core/connector'
import type { PluginManifest } from '@core/plugin'
import type { InboxCardInput, InboxState } from '@shared/inbox'
import type { MovedRow } from '@shared/movedRow'
import type { ConnectorAccountChecksDeps } from './connectorAccountChecks'
import type { ConnectorAccountStore } from './connectorAccountStore'
import type { ConnectorRegistry } from './connectorRegistry'
import type { ConnectorSecretStore } from './connectorSecretStore'

export const CONNECTORS_INBOX_SOURCE = {
  id: 'connectors',
  name: 'Connectors'
} as const

export interface ConnectorInboxHandle {
  post(input: InboxCardInput): unknown
  withdraw(key: string, reason?: string): boolean
  remove(key: string): boolean
  list(filter?: { state?: InboxState }): Array<{ key: string; state: InboxState }>
  markSynced(): void
}

export interface ConnectorInboxService {
  register(def: { id: string; name: string }): ConnectorInboxHandle
}

export function connectorExpiredCardKey(
  connectorId: string,
  accountId: string,
  authEpoch: number
): string {
  return `${connectorId}:${accountId}:${authEpoch}`
}

export function expiredAccountCard(
  key: string,
  service: string,
  account: string,
  machine?: string
): InboxCardInput {
  return {
    key,
    level: 'high',
    title: `${service} account expired: ${account}${machine ? ` on ${machine}` : ''}`,
    blocks: [
      {
        type: 'text',
        text: 'Reconnect this account in Settings ▸ Connectors to resume access.'
      }
    ],
    actions: [],
    links: [
      {
        label: 'Open Connectors',
        to: { type: 'settings', pane: 'connectors', ...(machine && { machine }) }
      }
    ]
  }
}

export interface ConnectorInboxBridgeDeps {
  inbox: ConnectorInboxService
  registry: ConnectorRegistry
  accounts: ConnectorAccountStore
  secrets: ConnectorSecretStore
  plugins: readonly PluginManifest[]
  onChanged?: (snapshot: ConnectorsSnapshot) => void
  onAccountsChanged?: () => void
  onReconnected?: () => void
}

export class ConnectorInboxBridge {
  private readonly handle: ConnectorInboxHandle
  private readonly removingIds = new Set<string>()
  private readonly turnedOffConnectors = new Set<string>()

  constructor(private readonly deps: ConnectorInboxBridgeDeps) {
    this.handle = deps.inbox.register(CONNECTORS_INBOX_SOURCE)
  }

  private emitChanged(): void {
    this.deps.onChanged?.(this.snapshot())
  }

  notifyChanged(): void {
    this.emitChanged()
  }

  isRemoving(accountId: string): boolean {
    return this.removingIds.has(accountId)
  }

  notifyExpired(account: ConnectorAccountMeta): void {
    const connectorName = this.deps.registry.get(account.connectorId)?.name ?? account.connectorId
    const key = connectorExpiredCardKey(account.connectorId, account.id, account.authEpoch)
    this.handle.post(expiredAccountCard(key, connectorName, account.label))
  }

  reconcileStillExpired(account: ConnectorAccountMeta): void {
    const key = connectorExpiredCardKey(account.connectorId, account.id, account.authEpoch)
    const open = this.handle.list({ state: 'needs-you' }).some((card) => card.key === key)
    if (!open) this.notifyExpired(account)
  }

  withdrawExpiredCard(account: ConnectorAccountMeta, reason: string): boolean {
    return this.handle.withdraw(
      connectorExpiredCardKey(account.connectorId, account.id, account.authEpoch),
      reason
    )
  }

  notifySweepDone(): void {
    this.handle.markSynced()
  }

  syncPluginSwitches(
    isPluginOn: (connectorId: string) => boolean,
    checks?: { checkOne(accountId: string, opts?: { force?: boolean }): Promise<void> }
  ): void {
    for (const card of this.handle.list({ state: 'needs-you' })) {
      const connectorId = card.key.split(':', 1)[0]
      if (connectorId && !isPluginOn(connectorId)) {
        this.handle.remove(card.key)
      }
    }
    const reopened: string[] = []
    for (const def of this.deps.registry.list()) {
      if (!isPluginOn(def.id)) {
        this.turnedOffConnectors.add(def.id)
      } else if (this.turnedOffConnectors.delete(def.id)) {
        reopened.push(def.id)
      }
    }
    if (checks && reopened.length > 0) {
      for (const connectorId of reopened) {
        for (const account of this.deps.accounts.listAccounts(connectorId)) {
          void checks.checkOne(account.id, { force: true })
        }
      }
    }
  }

  reconnectAccount(
    accountId: string,
    patch?: { label?: string }
  ): ConnectorAccountMeta | undefined {
    const current = this.deps.accounts.getAccount(accountId)
    if (!current) return undefined
    this.withdrawExpiredCard(current, 'Reconnected')
    const updated = this.deps.accounts.markReconnected(accountId, patch)
    if (updated) {
      this.emitChanged()
      this.deps.onReconnected?.()
    }
    return updated
  }

  async removeAccount(accountId: string): Promise<{ ok: boolean; problem?: string }> {
    const existing = this.deps.accounts.getAccount(accountId)
    if (!existing) return { ok: true }
    if (this.removingIds.has(accountId))
      return { ok: false, problem: 'Removal already in progress.' }
    this.removingIds.add(accountId)
    try {
      const def = this.deps.registry.get(existing.connectorId)
      if (def?.requiresSecret !== false) {
        const deleted = await this.deps.secrets
          .deleteSecret(existing.connectorId, existing.id)
          .catch(() => false)
        if (!deleted) {
          return {
            ok: false,
            problem:
              'Koloft could not remove its credential from this Mac, so the account is kept. Remove again to retry.'
          }
        }
      } else {
        await this.deps.secrets.deleteSecret(existing.connectorId, existing.id).catch(() => false)
      }
      const { removed } = this.deps.accounts.removeAccount(accountId)
      if (removed) {
        this.withdrawExpiredCard(removed, 'Account removed')
        this.emitChanged()
        this.deps.onAccountsChanged?.()
      }
      return { ok: true }
    } finally {
      this.removingIds.delete(accountId)
    }
  }

  assignAccount(
    workspace: string,
    connectorId: string,
    accountId: string,
    assigned: boolean
  ): boolean {
    const others = this.deps.accounts
      .accountsIn(workspace, connectorId)
      .filter((id) => id !== accountId)
    try {
      this.deps.accounts.setAccountsIn(
        workspace,
        connectorId,
        assigned ? [...others, accountId] : others
      )
    } catch {
      return false
    }
    this.emitChanged()
    return true
  }

  assignNoAccount(workspace: string, connectorId: string): void {
    this.deps.accounts.setAccountsIn(workspace, connectorId, [])
    this.emitChanged()
  }

  removeWorkspaceBindings(workspace: string): boolean {
    const removed = this.deps.accounts.removeWorkspaceBindings(workspace)
    if (removed) this.emitChanged()
    return removed
  }

  moveWorkspaceBindings(row: MovedRow): void {
    this.deps.accounts.moveWorkspaceBindings(row)
    this.emitChanged()
  }

  workspaceBindings(workspace: string): AccountIdsByConnector {
    return this.deps.accounts.getBindingsForWorkspace(workspace)
  }

  snapshot(): ConnectorsSnapshot {
    const services: ConnectorServiceView[] = this.deps.registry.list().map((def) => {
      const manifest = this.deps.plugins.find((p) => p.id === def.id)
      const accounts: ConnectorAccountView[] = this.deps.accounts
        .listAccounts(def.id)
        .map((account) => ({
          id: account.id,
          connectorId: account.connectorId,
          label: account.label,
          status: account.status,
          offline: account.offline,
          usedBy: this.deps.accounts.workspacesUsingAccount(account.id)
        }))
      return {
        id: def.id,
        name: def.name,
        does: manifest?.does ?? '',
        verb: def.verb,
        mandatory: manifest?.mandatory ?? false,
        needs: manifest?.needs ?? [],
        supportsGuidedSetup: Boolean(def.setup?.steps),
        ...(def.setup?.paste && { paste: { ...def.setup.paste } }),
        accounts
      }
    })
    return {
      services,
      bindings: this.deps.accounts.allBindings()
    }
  }

  checkCallbacks(): Pick<
    ConnectorAccountChecksDeps,
    | 'isRemoving'
    | 'onExpired'
    | 'onStillExpired'
    | 'onBeforeReconnected'
    | 'onReconnected'
    | 'onSweepDone'
    | 'onChanged'
  > {
    return {
      isRemoving: (accountId) => this.isRemoving(accountId),
      onExpired: (account) => this.notifyExpired(account),
      onStillExpired: (account) => this.reconcileStillExpired(account),
      onBeforeReconnected: (account) => {
        this.withdrawExpiredCard(account, 'Reconnected')
      },
      onReconnected: () => this.deps.onReconnected?.(),
      onSweepDone: () => this.notifySweepDone(),
      onChanged: () => this.emitChanged()
    }
  }
}
