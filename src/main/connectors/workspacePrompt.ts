import { workspaceConnectorsPromptLine, type WorkspaceConnectorHint } from '@core/connector'
import { pluginStateOf } from '@core/switches'
import type { ConnectorAccountStore } from './connectorAccountStore'
import type { ConnectorRegistry } from './connectorRegistry'

export interface WorkspaceConnectorsPromptDeps {
  registry: ConnectorRegistry
  accounts: ConnectorAccountStore
  isPluginOn?: (connectorId: string) => boolean
}

export function workspaceConnectorsPrompt(
  workspace: string,
  deps: WorkspaceConnectorsPromptDeps
): string | undefined {
  if (!workspace) return undefined
  const isOn = deps.isPluginOn ?? ((id) => pluginStateOf(id).on)
  const bindings = deps.accounts.getBindingsForWorkspace(workspace)
  const assigned: WorkspaceConnectorHint[] = []
  for (const [connectorId, accountId] of Object.entries(bindings)) {
    if (!isOn(connectorId)) continue
    const def = deps.registry.get(connectorId)
    if (!def) continue
    const account = deps.accounts.getAccount(accountId)
    if (!account || account.connectorId !== connectorId) continue
    assigned.push({ name: def.name, verb: def.verb })
  }
  return workspaceConnectorsPromptLine(assigned)
}
