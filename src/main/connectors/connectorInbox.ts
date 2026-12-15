import type {
  ConnectorAccountMeta,
  ConnectorAccountView,
  ConnectorServiceView,
  ConnectorsSnapshot
} from '@core/connector'
import type { PluginManifest } from '@core/plugin'
import type { InboxCardInput } from '@shared/inbox'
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

export interface ConnectorInboxBridgeDeps {
  inbox: ConnectorInboxService
  registry: ConnectorRegistry
  accounts: ConnectorAccountStore
  secrets: ConnectorSecretStore
  plugins: readonly PluginManifest[]
  onChanged?: (snapshot: ConnectorsSnapshot) => void
}

export class ConnectorInboxBridge {
  private readonly handle: ConnectorInboxHandle

  constructor(private readonly deps: ConnectorInboxBridgeDeps) {
    this.handle = deps.inbox.register(CONNECTORS_INBOX_SOURCE)
  }

  private emitChanged(): void {
    this.deps.onChanged?.(this.snapshot())
  }

  notifyExpired(account: ConnectorAccountMeta): void {
    const connectorName = this.deps.registry.get(account.connectorId)?.name ?? account.connectorId
    this.handle.post({
      key: connectorExpiredCardKey(account.connectorId, account.id, account.authEpoch),
      level: 'high',
      title: `${connectorName} account expired: ${account.label}`,
      blocks: [
        {
          type: 'text',
          text: 'Reconnect this account in Settings ▸ Connectors to resume access.'
        }
      ],
      actions: [],
      links: [{ label: 'Open Connectors', to: { type: 'settings', pane: 'connectors' } }]
    })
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

  reconnectAccount(
    accountId: string,
    patch?: { label?: string }
  ): ConnectorAccountMeta | undefined {
    const current = this.deps.accounts.getAccount(accountId)
    if (!current) return undefined
    this.withdrawExpiredCard(current, 'Reconnected')
    const updated = this.deps.accounts.markReconnected(accountId, patch)
    if (updated) this.emitChanged()
    return updated
  }

  async removeAccount(accountId: string): Promise<{ ok: boolean; problem?: string }> {
    const existing = this.deps.accounts.getAccount(accountId)
    if (!existing) return { ok: true }
    const def = this.deps.registry.get(existing.connectorId)
    if (def?.requiresSecret !== false) {
      const deleted = await this.deps.secrets
        .deleteSecret(existing.connectorId, existing.id)
        .catch(() => false)
      if (!deleted) {
        return {
          ok: false,
          problem:
            'Koloft could not remove its Keychain credential, so the account is kept. Remove again to retry.'
        }
      }
    }
    const { removed } = this.deps.accounts.removeAccount(accountId)
    if (removed) {
      this.withdrawExpiredCard(removed, 'Account removed')
      this.emitChanged()
    }
    return { ok: true }
  }

  makeDefault(connectorId: string, accountId: string): boolean {
    const ok = this.deps.accounts.setDefaultAccount(connectorId, accountId)
    if (ok) this.emitChanged()
    return ok
  }

  setBinding(workspace: string, connectorId: string, accountId: string | null): boolean {
    if (accountId === null) {
      const cleared = this.deps.accounts.clearBinding(workspace, connectorId)
      if (cleared) this.emitChanged()
      return true
    }
    try {
      this.deps.accounts.setBinding(workspace, connectorId, accountId)
      this.emitChanged()
      return true
    } catch {
      return false
    }
  }

  removeWorkspaceBindings(workspace: string): boolean {
    const removed = this.deps.accounts.removeWorkspaceBindings(workspace)
    if (removed) this.emitChanged()
    return removed
  }

  workspaceBindings(workspace: string): Record<string, string> {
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
          isDefault: account.isDefault,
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
    'onExpired' | 'onBeforeReconnected' | 'onSweepDone' | 'onChanged'
  > {
    return {
      onExpired: (account) => this.notifyExpired(account),
      onBeforeReconnected: (account) => {
        this.withdrawExpiredCard(account, 'Reconnected')
      },
      onSweepDone: () => this.notifySweepDone(),
      onChanged: () => this.emitChanged()
    }
  }
}
