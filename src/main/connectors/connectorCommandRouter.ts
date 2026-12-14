import {
  EXIT_USAGE,
  answered,
  cutForATurn,
  refused,
  type AgentCaller,
  type AgentReply,
  type AgentVerb
} from '@core/command'
import {
  BUTLER_ONLY_ACCOUNTS_REFUSAL,
  WRITE_CONFIRMATION_UNAVAILABLE_REFUSAL,
  WRITE_DECLINED_REFUSAL,
  accountExpiredMessage,
  accountFlagRefusedMessage,
  connectorTurnedOffMessage,
  extractAccountFlag,
  formatAccountsList,
  missingSecretMessage,
  resolveConnectorAccount,
  wrapUntrustedOutput,
  type ConnectorAccountMeta,
  type ConnectorDefinition,
  type WriteConfirmationPreview
} from '@core/connector'
import { pluginStateOf } from '@core/switches'
import { formatRemoteKey, parseRemoteKey } from '@shared/remoteKey'
import type { ConnectorAccountStore } from './connectorAccountStore'
import type { ConnectorRegistry } from './connectorRegistry'
import type { ConnectorSecretStore } from './connectorSecretStore'

export type ExternalWriteDecision = 'approved' | 'declined' | 'timed-out' | 'stopped-waiting'

export interface ExternalWriteRequest {
  connector: ConnectorDefinition
  account: ConnectorAccountMeta
  preview: WriteConfirmationPreview
  caller: AgentCaller
}

export type ConfirmExternalWrite = (request: ExternalWriteRequest) => Promise<ExternalWriteDecision>

export interface ConnectorCommandRouterDeps {
  registry: ConnectorRegistry
  accounts: ConnectorAccountStore
  secrets: ConnectorSecretStore
  isButler: (caller: AgentCaller) => boolean
  isPluginOn?: (connectorId: string) => boolean
  confirmExternalWrite?: ConfirmExternalWrite
}

function callerWorkspaceKey(caller: AgentCaller, accounts: ConnectorAccountStore): string {
  const raw = caller.session.treeRoot || caller.session.cwd || caller.cwd
  const keyed =
    caller.session.remote && !parseRemoteKey(raw)
      ? formatRemoteKey(caller.session.remote.host, raw)
      : raw
  return accounts.normalizeWorkspace(keyed)
}

export class ConnectorCommandRouter {
  private readonly isPluginOn: (connectorId: string) => boolean

  constructor(private readonly deps: ConnectorCommandRouterDeps) {
    this.isPluginOn = deps.isPluginOn ?? ((id) => pluginStateOf(id).on)
  }

  createVerb(connectorId: string): AgentVerb {
    return (args, caller) => this.dispatch(connectorId, args, caller)
  }

  async dispatch(connectorId: string, args: string[], caller: AgentCaller): Promise<AgentReply> {
    const def = this.deps.registry.get(connectorId)
    if (!def) {
      return refused(`koloft: connector "${connectorId}" is not registered.`)
    }
    if (!this.isPluginOn(def.id)) {
      return refused(connectorTurnedOffMessage(def.name))
    }

    const isButler = this.deps.isButler(caller)
    const first = args[0]
    if (!first || first === 'help' || first === '--help') {
      return answered(def.help)
    }
    if (first === 'accounts') {
      if (!isButler) return refused(BUTLER_ONLY_ACCOUNTS_REFUSAL)
      return answered(formatAccountsList(def.name, this.deps.accounts.listAccounts(def.id)))
    }

    const parsedFlag = extractAccountFlag(args)
    if (!parsedFlag.ok) return refused(parsedFlag.error, EXIT_USAGE)
    const { accountRef, rest } = parsedFlag.value
    if (!isButler && accountRef !== undefined) {
      return refused(accountFlagRefusedMessage(def.name))
    }
    if (rest.length === 0) return refused(def.help, EXIT_USAGE)
    if (rest[0] === 'help' || rest[0] === '--help') return answered(def.help)
    if (rest[0] === 'accounts') {
      if (!isButler) return refused(BUTLER_ONLY_ACCOUNTS_REFUSAL)
      return answered(formatAccountsList(def.name, this.deps.accounts.listAccounts(def.id)))
    }

    const serviceAccounts = this.deps.accounts.listAccounts(def.id)
    const bindings = this.deps.accounts.allBindings()
    const workspaceKey = callerWorkspaceKey(caller, this.deps.accounts)

    let guessedAccount: ConnectorAccountMeta | undefined
    if (isButler && accountRef === undefined && def.guessForButler) {
      guessedAccount = def.guessForButler(rest, serviceAccounts)
    } else if (!isButler && !bindings[workspaceKey]?.[def.id] && def.guessForWorkspace) {
      guessedAccount = await def.guessForWorkspace(workspaceKey, serviceAccounts)
    }

    const resolved = resolveConnectorAccount({
      connectorId: def.id,
      connectorName: def.name,
      verb: def.verb,
      isButler,
      workspaceKey,
      accountRef,
      accounts: serviceAccounts,
      bindings,
      guessedAccount
    })
    if (!resolved.ok) return refused(resolved.error)
    const account = resolved.value

    if (account.status === 'expired') {
      return refused(accountExpiredMessage(def.name, account.label))
    }

    let secret: string | null = null
    if (def.requiresSecret !== false) {
      secret = await this.deps.secrets.getSecret(def.id, account.id)
      if (secret === null) {
        return refused(missingSecretMessage(def.name, account.label))
      }
    }

    const classification = def.classify(rest, account)
    if (classification.tier === 'external-write') {
      if (!this.deps.confirmExternalWrite) {
        return refused(WRITE_CONFIRMATION_UNAVAILABLE_REFUSAL)
      }
      const decision = await this.deps.confirmExternalWrite({
        connector: def,
        account,
        preview: classification.preview,
        caller
      })
      if (decision !== 'approved') {
        return refused(WRITE_DECLINED_REFUSAL)
      }
    }

    const result = await def.run(rest, {
      account,
      secret,
      caller,
      workspaceKey,
      isButler
    })
    if (!result.ok) {
      return refused(result.text, result.exit ?? 1)
    }
    const trimmed = cutForATurn(result.text, result.ifCut)
    return answered(result.untrusted ? wrapUntrustedOutput(trimmed) : trimmed)
  }
}
