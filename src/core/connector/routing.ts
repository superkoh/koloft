import { fail, type Parsed } from '@core/command'
import type { ConnectorAccountMeta } from './types'

export const BUTLER_ONLY_ACCOUNTS_REFUSAL =
  'koloft: listing accounts is only allowed in the butler session.'

export const WRITE_DECLINED_REFUSAL =
  'The owner declined (or did not answer in time). Nothing was done. Do not retry on your own, and do not bypass this using another shell command.'

export const WRITE_CONFIRMATION_UNAVAILABLE_REFUSAL =
  'koloft: external write confirmation is not enabled yet. Nothing was sent.'

export function connectorTurnedOffMessage(connectorName: string): string {
  return `koloft: ${connectorName} is turned off in Settings ▸ Connectors.`
}

export function accountFlagRefusedMessage(connectorName: string): string {
  return `koloft: --account is only allowed in the butler session; this workspace can only use its assigned ${connectorName} account.`
}

export function noWorkspaceAccountMessage(connectorName: string): string {
  return `koloft: no ${connectorName} account assigned to this workspace. Assign one in the workspace menu or Settings ▸ Connectors.`
}

function noAccountsConnectedMessage(connectorName: string): string {
  return `koloft: no ${connectorName} accounts are connected. Add one in Settings ▸ Connectors.`
}

export function accountExpiredMessage(connectorName: string, accountLabel: string): string {
  return `koloft: ${connectorName} account "${accountLabel}" has expired. Reconnect it in Settings ▸ Connectors.`
}

export function missingSecretMessage(connectorName: string, accountLabel: string): string {
  return `koloft: credentials for ${connectorName} account "${accountLabel}" are missing. Reconnect it in Settings ▸ Connectors.`
}

export interface ExtractedAccountFlag {
  accountRef?: string
  rest: string[]
}

export function extractAccountFlag(args: readonly string[]): Parsed<ExtractedAccountFlag> {
  let accountRef: string | undefined
  const rest: string[] = []
  let afterDashes = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!afterDashes && arg === '--') {
      afterDashes = true
      rest.push(arg)
      continue
    }
    if (!afterDashes && arg === '--account') {
      const next = args[i + 1]
      if (!next || next === '--') return fail('koloft: --account requires an account label or id.')
      if (accountRef !== undefined) return fail('koloft: --account may only be passed once.')
      accountRef = next
      i++
      continue
    }
    if (!afterDashes && arg.startsWith('--account=')) {
      const value = arg.slice('--account='.length)
      if (!value) return fail('koloft: --account requires an account label or id.')
      if (accountRef !== undefined) return fail('koloft: --account may only be passed once.')
      accountRef = value
      continue
    }
    rest.push(arg)
  }
  return { ok: true, value: { ...(accountRef !== undefined && { accountRef }), rest } }
}

export type AccountToChoose = Pick<
  ConnectorAccountMeta,
  'id' | 'connectorId' | 'label' | 'status' | 'offline'
> & { isDefault?: boolean }

function findByRef<A extends AccountToChoose>(
  accounts: readonly A[],
  ref: string,
  connectorName: string,
  verb: string
): Parsed<A> {
  const byId = accounts.find((a) => a.id === ref)
  if (byId) return { ok: true, value: byId }
  const exactLabel = accounts.filter((a) => a.label === ref)
  if (exactLabel.length === 1) return { ok: true, value: exactLabel[0] }
  const lower = ref.toLowerCase()
  const byLabel = accounts.filter((a) => a.label.toLowerCase() === lower)
  if (byLabel.length === 1) return { ok: true, value: byLabel[0] }
  if (byLabel.length > 1)
    return fail(
      `koloft: more than one ${connectorName} account matches "${ref}". Pass the account id from "koloft ${verb} accounts".`
    )
  return fail(
    `koloft: no ${connectorName} account matches "${ref}". Run "koloft ${verb} accounts" to see available accounts.`
  )
}

export interface ResolveConnectorAccountInput<A extends AccountToChoose = ConnectorAccountMeta> {
  connectorId: string
  connectorName: string
  verb: string
  accountRef?: string
  accounts: readonly A[]
  guessedAccount?: A
}

export function resolveConnectorAccount<A extends AccountToChoose>(
  input: ResolveConnectorAccountInput<A>
): Parsed<A> {
  const serviceAccounts = input.accounts.filter((a) => a.connectorId === input.connectorId)
  if (input.accountRef !== undefined) {
    return findByRef(serviceAccounts, input.accountRef, input.connectorName, input.verb)
  }

  if (input.guessedAccount && input.guessedAccount.connectorId === input.connectorId) {
    return { ok: true, value: input.guessedAccount }
  }

  const fallback = serviceAccounts.find((a) => a.isDefault)
  if (fallback) return { ok: true, value: fallback }

  if (serviceAccounts.length === 0) return fail(noAccountsConnectedMessage(input.connectorName))
  return fail(
    `koloft: no default ${input.connectorName} account is set. Pass --account <label|id> or set a default in Settings ▸ Connectors.`
  )
}

export interface PickConnectorAccountInput {
  connectorName: string
  verb: string
  isButler: boolean
  accountRef?: string
  allowedAccounts: readonly ConnectorAccountMeta[]
}

export function pickConnectorAccount({
  connectorName,
  verb,
  isButler,
  accountRef,
  allowedAccounts
}: PickConnectorAccountInput): Parsed<ConnectorAccountMeta> {
  if (allowedAccounts.length === 0)
    return fail(
      isButler
        ? noAccountsConnectedMessage(connectorName)
        : noWorkspaceAccountMessage(connectorName)
    )
  if (accountRef !== undefined) return findByRef(allowedAccounts, accountRef, connectorName, verb)
  if (allowedAccounts.length === 1) return { ok: true, value: allowedAccounts[0] }
  return fail(
    [
      `koloft: ${isButler ? `several ${connectorName} accounts are connected` : `this workspace uses several ${connectorName} accounts`}. Say which one with --account <label|id>:`,
      formatAccountsList(connectorName, allowedAccounts)
    ].join('\n')
  )
}

export function formatAccountsList(
  connectorName: string,
  accounts: readonly AccountToChoose[]
): string {
  if (accounts.length === 0) return `No ${connectorName} accounts connected.`
  return accounts
    .map((a) => {
      const tags: string[] = [a.status]
      if (a.offline) tags.push('offline')
      if (a.isDefault) tags.push('default')
      return `${a.label} (id: ${a.id}, ${tags.join(', ')})`
    })
    .join('\n')
}
