import type { ConnectorAccountMeta, ConnectorDefinition, ConnectorSetupMode } from './types'

export const CONNECTOR_SETUP_VERB = 'connector-setup'
export const CONNECTOR_PASTE_ASK_WAIT_MS = 10 * 60_000
export const CONNECTOR_SETUP_ONLY_REFUSAL =
  'koloft: connector-setup can only be run inside a connector setup session.'
export const NO_AI_ACCOUNT_SETUP_MESSAGE =
  'Sign in to an AI assistant in Settings ▸ Accounts first, or paste an existing key below.'
export const CONNECTOR_SECRET_MAX_BYTES = 64 * 1024
export const CONNECTOR_SECRET_TOO_LARGE = `That is larger than ${CONNECTOR_SECRET_MAX_BYTES / 1024} KB, which no key or credentials file needs. Check that you picked the right file.`
export const CONNECTOR_ERROR_MAX_CHARS = 300

export function connectorSecretTooLarge(text: string): boolean {
  return new TextEncoder().encode(text).length > CONNECTOR_SECRET_MAX_BYTES
}

export function connectorErrorLine(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length > CONNECTOR_ERROR_MAX_CHARS
    ? `${oneLine.slice(0, CONNECTOR_ERROR_MAX_CHARS - 1)}…`
    : oneLine
}

export function connectorPasteModalTitle(
  connectorName: string,
  mode: ConnectorSetupMode,
  targetAccountLabel?: string,
  customTitle?: string
): string {
  if (mode === 'reconnect' && targetAccountLabel) {
    return `Reconnect ${targetAccountLabel}`
  }
  return customTitle ?? `Connect ${connectorName}`
}

export function reconnectIdentityMismatchMessage(
  actualLabel: string,
  expectedLabel: string
): string {
  return `You signed in as ${actualLabel}, expected ${expectedLabel}. Switch accounts and try again.`
}

export function buildConnectorSetupPrompt(
  def: Pick<ConnectorDefinition, 'id' | 'name' | 'setup'>,
  mode: ConnectorSetupMode,
  targetAccount?: Pick<ConnectorAccountMeta, 'id' | 'label'>
): string {
  const setup = def.setup
  const heading =
    mode === 'reconnect' && targetAccount
      ? `Reconnect ${def.name} account "${targetAccount.label}" for the owner.`
      : `Connect a ${def.name} account for the owner.`

  const availableChannels: string[] = []
  if (setup?.pageCapture) {
    availableChannels.push(
      '- "koloft connector-setup capture": capture the credential from the matching Workbench page while detached (Koloft reloads the page automatically and never shows you the secret).'
    )
    availableChannels.push(
      '- "koloft connector-setup reload": reload the matching Workbench page while detached.'
    )
  }
  if (setup?.oauth) {
    availableChannels.push(
      '- "koloft connector-setup oauth": start a one-time localhost callback server, open the authorization URL, exchange the code in Koloft, and save the credential without exposing it to you.'
    )
  }
  availableChannels.push(
    '- "koloft connector-setup ask-paste": open Koloft’s secure paste / JSON file import dialog so the owner can submit a key or downloaded credentials file directly to Koloft (never into chat).'
  )

  const reconnectRule =
    mode === 'reconnect' && targetAccount
      ? `\n- Reconnecting "${targetAccount.label}": Koloft checks that the new credential belongs to the same account and refuses mismatched accounts. Reuse the existing app or authorization whenever possible instead of creating a duplicate app.`
      : ''

  const steps =
    mode === 'reconnect' && setup?.reconnectSteps ? setup.reconnectSteps : (setup?.steps ?? '')

  return [
    heading,
    '',
    'Security and workflow rules:',
    '- NEVER ask the owner to paste a secret, token, password, or credentials JSON into this chat.',
    '- NEVER read, copy, print, or type a secret value in plaintext.',
    '- Run "playwright-cli close" to detach before every step the owner does by hand and before running "koloft connector-setup capture" or Workbench "koloft connector-setup oauth".',
    '- Run "koloft connector-setup status" first and after major steps to check progress and reuse any existing app instead of creating duplicates.' +
      reconnectRule,
    '',
    'Available setup commands (this setup session only):',
    '- "koloft connector-setup status": inspect current setup state.',
    ...availableChannels,
    '- "koloft connector-setup done": verify completion once the credential is saved.',
    ...(steps ? ['', 'Connector steps:', steps] : [])
  ].join('\n')
}

export interface WorkspaceConnectorHint {
  name: string
  verb: string
}

export function workspaceConnectorsPromptLine(
  assigned: readonly WorkspaceConnectorHint[]
): string | undefined {
  if (assigned.length === 0) return undefined
  const entries = assigned.map((c) => `${c.name} (koloft ${c.verb})`).join(', ')
  return `Connectors assigned to this workspace: ${entries}. Run "koloft <verb> help" when you need a connector's commands.`
}
