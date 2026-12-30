import type {
  ConnectorAccountMeta,
  ConnectorDefinition,
  ConnectorFeedContext
} from '@core/connector'
import type { LineSource } from '@core/inboxLine'
import type { ConnectorAccountStore, ConnectorSecretStore } from '../connectors'

const LOOKS_EVERY_MIN = 5

export interface ConnectorLineDeps {
  accounts: ConnectorAccountStore
  secrets: ConnectorSecretStore
  isPluginOn(connectorId: string): boolean
  isRemoving(accountId: string): boolean
  checkOne(accountId: string, opts: { force: true }): Promise<void>
  assignAccount(workspace: string, connectorId: string, accountId: string): boolean
}

export function connectorLineSource(
  { id, name, inboxFeed, inboxRules, requiresSecret }: ConnectorDefinition,
  { accounts, secrets, isPluginOn, isRemoving, checkOne, assignAccount }: ConnectorLineDeps
): LineSource<ConnectorFeedContext> | null {
  if (!inboxFeed) return null

  const onlineAgain = async (accountId: string): Promise<ConnectorAccountMeta | undefined> => {
    if (accounts.getAccount(accountId)?.offline) await checkOne(accountId, { force: true })
    const account = accounts.getAccount(accountId)
    return account?.offline ? undefined : account
  }

  return {
    id,
    name,
    feed: inboxFeed,
    everyMin: () => LOOKS_EVERY_MIN,
    lookWithinMs: inboxRules?.lookWithinMs,
    keysThatOnlyTurnAccountsOnOrOff: inboxRules?.settingKeys,
    accounts: {
      inTheInbox: () =>
        isPluginOn(id)
          ? accounts
              .listAccounts(id)
              .filter((account) => inboxRules?.isTurnedOn(account.id) ?? true)
              .map((account) => ({
                id: account.id,
                label: account.label,
                canLook: account.status !== 'expired' && !isRemoving(account.id),
                offline: account.offline,
                signIn: String(account.authEpoch)
              }))
          : [],
      labelOf: (accountId) => accounts.getAccount(accountId)?.label,
      open: async (accountId, signal, otherSourcesSendMailFrom) => {
        const account = await onlineAgain(accountId)
        if (!account) return null
        const secret = requiresSecret === false ? null : await secrets.getSecret(id, accountId)
        if (requiresSecret !== false && secret === null) throw new Error('no saved sign-in')
        return { account, secret, signal, otherSourcesSendMailFrom }
      },
      couldNotLook: (accountId) => checkOne(accountId, { force: true }),
      folderFor: (workspace) => workspace,
      usedIn: (workspace) => accounts.accountsIn(workspace, id),
      onePerWorkspace: false,
      whyNotIn: () => undefined,
      useIn: (workspace, accountId) => assignAccount(workspace, id, accountId)
    }
  }
}
