import type { AgentCaller } from '@core/command'

export const CONNECTOR_WRITE_ASK_WAIT_MS = 10 * 60_000

export type ConnectorAccountStatus = 'ok' | 'expired' | 'unverified'

export type ConnectorHealthResult = 'ok' | 'expired' | 'offline' | 'unknown'

export type ConnectorActionTier = 'read' | 'local-write' | 'external-write'

export interface ConnectorAccountMeta {
  id: string
  connectorId: string
  identityKey: string
  label: string
  isDefault: boolean
  status: ConnectorAccountStatus
  offline: boolean
  authEpoch: number
  createdAt: number
  updatedAt: number
}

export interface ConnectorStoreFile {
  version: 1
  accounts: ConnectorAccountMeta[]
  bindings: Record<string, Record<string, string>>
}

export interface ConnectorAccountView {
  id: string
  connectorId: string
  label: string
  isDefault: boolean
  status: ConnectorAccountStatus
  offline: boolean
  usedBy: string[]
}

export interface ConnectorServiceView {
  id: string
  name: string
  does: string
  verb: string
  mandatory: boolean
  needs: readonly string[]
  accounts: ConnectorAccountView[]
}

export interface ConnectorsSnapshot {
  services: ConnectorServiceView[]
  bindings: Record<string, Record<string, string>>
}

export interface WriteConfirmationPreview {
  accountLabel: string
  actionSummary: string
  target: string
  body: string
  attachments?: readonly string[]
}

export type ConnectorActionClassification =
  { tier: 'read' | 'local-write' } | { tier: 'external-write'; preview: WriteConfirmationPreview }

export interface ConnectorRunContext {
  account: ConnectorAccountMeta
  secret: string | null
  caller: AgentCaller
  workspaceKey: string
  isButler: boolean
}

export interface ConnectorRunResult {
  ok: boolean
  text: string
  exit?: number
  untrusted?: boolean
  ifCut?: string
}

export interface ConnectorDefinition {
  id: string
  name: string
  verb: string
  help: string
  requiresSecret?: boolean
  checkHealth(account: ConnectorAccountMeta, secret: string | null): Promise<ConnectorHealthResult>
  classify(
    args: string[],
    ctx: ConnectorRunContext
  ): ConnectorActionClassification | Promise<ConnectorActionClassification>
  run(args: string[], ctx: ConnectorRunContext): Promise<ConnectorRunResult>
  guessForButler?(
    args: string[],
    accounts: readonly ConnectorAccountMeta[]
  ): ConnectorAccountMeta | undefined
  guessForWorkspace?(
    workspaceKey: string,
    accounts: readonly ConnectorAccountMeta[]
  ): Promise<ConnectorAccountMeta | undefined> | ConnectorAccountMeta | undefined
}
