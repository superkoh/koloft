import type { AgentCaller } from '@core/command'
import type { InboxFeed } from '../inboxLine'

export const CONNECTOR_WRITE_ASK_WAIT_MS = 10 * 60_000

export type ConnectorAccountStatus = 'ok' | 'expired' | 'unverified'

export type ConnectorHealthResult = 'ok' | 'expired' | 'offline' | 'unknown'

export type ConnectorActionTier = 'read' | 'local-write' | 'external-write'

export interface ConnectorAccountMeta {
  id: string
  connectorId: string
  identityKey: string
  label: string
  status: ConnectorAccountStatus
  offline: boolean
  authEpoch: number
  createdAt: number
  updatedAt: number
}

export type AccountIdsByConnector = Record<string, string[]>

export interface ConnectorStoreFile {
  version: 1
  accounts: ConnectorAccountMeta[]
  bindings: Record<string, AccountIdsByConnector>
}

export interface ConnectorAccountView {
  id: string
  connectorId: string
  label: string
  status: ConnectorAccountStatus
  offline: boolean
  usedBy: string[]
}

export type ConnectorSetupMode = 'add' | 'reconnect'

export interface ConnectorIdentity {
  identityKey: string
  label: string
}

export type ConnectorVerifyResult =
  { ok: true; identity: ConnectorIdentity; secretPayload?: string } | { ok: false; error: string }

export interface ConnectorPageCaptureSpec {
  urlPattern: RegExp
  script: string
  noPageMessage?: string
  noSecretMessage?: string
}

export interface ConnectorOAuthCaptureSpec {
  port?: number
  callbackPath?: string
  openIn?: 'workbench' | 'browser'
  timeoutMs?: number
  authorizeUrl(callbackUrl: string, state: string): string | Promise<string>
  exchangeCode(
    code: string,
    callbackUrl: string
  ): Promise<{ ok: true; rawSecret: string } | { ok: false; error: string }>
}

export interface ConnectorKeyPage {
  label: string
  url: string
}

export interface ConnectorIdentityField {
  placeholder: string
  locked?: string
}

export interface ConnectorPasteViewSpec {
  title?: string
  hint?: string
  placeholder?: string
  acceptJsonFile?: boolean
  submitLabel?: string
  openLabel?: string
  identity?: { placeholder: string }
  keyPage?: ConnectorKeyPage
}

export interface ConnectorSetupSpec {
  steps?: string
  reconnectSteps?: string
  pageCapture?: ConnectorPageCaptureSpec
  oauth?: ConnectorOAuthCaptureSpec
  paste?: ConnectorPasteViewSpec
  verifyIdentity(rawSecret: string, identity?: string): Promise<ConnectorVerifyResult>
}

export interface ConnectorSetupMeta {
  tabId: string
  connectorId: string
  connectorName: string
  mode: ConnectorSetupMode
  targetAccountId?: string
  targetAccountLabel?: string
  completed?: {
    accountId: string
    label: string
  }
}

export interface ConnectorPasteAskView {
  id: string
  tabId: string
  connectorId: string
  connectorName: string
  mode: ConnectorSetupMode
  targetAccountId?: string
  title: string
  hint: string
  placeholder: string
  acceptJsonFile: boolean
  submitLabel: string
  identity?: ConnectorIdentityField
  keyPage?: ConnectorKeyPage
}

export type ConnectorSetupStartResult =
  | { ok: true; tabId: string }
  | {
      ok: false
      code: 'no-ai-account' | 'unavailable' | 'not-found' | 'failed' | 'called-off'
      error: string
    }

export type ConnectorSecretSubmitResult =
  | { ok: true; accountId: string; label: string; mode: ConnectorSetupMode }
  | { ok: false; error: string }

export interface ConnectorServiceView {
  id: string
  name: string
  does: string
  verb: string
  mandatory: boolean
  needs: readonly string[]
  supportsGuidedSetup: boolean
  paste?: ConnectorPasteViewSpec
  accounts: ConnectorAccountView[]
}

export interface ConnectorsSnapshot {
  services: ConnectorServiceView[]
  bindings: Record<string, AccountIdsByConnector>
}

export interface WriteConfirmationPreview {
  accountLabel: string
  actionSummary: string
  target: string
  body: string
  attachments?: readonly string[]
}

export type ConnectorActionClassification =
  | { tier: 'read' | 'local-write' }
  | {
      tier: 'external-write'
      preview: WriteConfirmationPreview
      run(secret: string | null): Promise<ConnectorRunResult>
    }
  | ({ tier: 'refused' } & Omit<ConnectorRunResult, 'ok'>)

export interface SessionFile {
  whereItReallyIs: string
  bytes: Buffer
}

export interface SessionFiles {
  read(file: string): Promise<SessionFile>
  saveNew(name: string, bytes: Buffer): Promise<string>
}

export interface ConnectorRunContext {
  account: ConnectorAccountMeta
  secret: string | null
  caller: AgentCaller
  workspaceKey: string
  isButler: boolean
  files: SessionFiles
  stillAllowed(): boolean
}

export interface ConnectorRunResult {
  ok: boolean
  text: string
  exit?: number
  untrusted?: boolean
  koloftSays?: string
  ifCut?: string
  signInRefused?: boolean
}

export interface ConnectorFeedContext {
  account: ConnectorAccountMeta
  secret: string | null
  signal: AbortSignal
  otherSourcesSendMailFrom: readonly string[]
}

export interface ConnectorInboxRules {
  isTurnedOn(accountId: string): boolean
  settingKeys: readonly string[]
  lookWithinMs: number
}

export interface ConnectorDefinition {
  id: string
  name: string
  verb: string
  help: string
  requiresSecret?: boolean
  setup?: ConnectorSetupSpec
  inboxFeed?: InboxFeed<ConnectorFeedContext>
  inboxRules?: ConnectorInboxRules
  checkHealth(account: ConnectorAccountMeta, secret: string | null): Promise<ConnectorHealthResult>
  classify(
    args: string[],
    ctx: ConnectorRunContext
  ): ConnectorActionClassification | Promise<ConnectorActionClassification>
  run(args: string[], ctx: ConnectorRunContext): Promise<ConnectorRunResult>
}

export const connectedFact = (connectorId: string): string => `${connectorId}-connected`

export const connectorsOf = (startedPlugins: object): ConnectorDefinition[] =>
  Object.values(startedPlugins).flatMap(
    (handedIn: { connector?: ConnectorDefinition } | undefined) => handedIn?.connector ?? []
  )
