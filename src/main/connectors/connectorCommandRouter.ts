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
  type ConnectorRunContext,
  type ConnectorRunResult,
  type WriteConfirmationPreview
} from '@core/connector'
import { pluginStateOf } from '@core/switches'
import { formatRemoteKey, parseRemoteKey } from '@shared/remoteKey'
import type { ConnectorAccountStore } from './connectorAccountStore'
import type { ConnectorRegistry } from './connectorRegistry'
import type { ConnectorSecretStore } from './connectorSecretStore'

export type ExternalWriteDecision = 'approved' | 'declined' | 'timed-out' | 'stopped-waiting'

export type ExternalWriteOutcome =
  | { decision: 'approved'; result: ConnectorRunResult }
  | { decision: Exclude<ExternalWriteDecision, 'approved'> }

export interface ExternalWriteRequest {
  connector: ConnectorDefinition
  account: ConnectorAccountMeta
  preview: WriteConfirmationPreview
  caller: AgentCaller
}

export type ConfirmExternalWrite = (
  request: ExternalWriteRequest,
  execute: () => Promise<ConnectorRunResult>
) => Promise<ExternalWriteOutcome>

export interface ConnectorCommandRouterDeps {
  registry: ConnectorRegistry
  accounts: ConnectorAccountStore
  secrets: ConnectorSecretStore
  isButler: (caller: AgentCaller) => boolean
  workspaceOfTab?: (tabId: string) => string | undefined
  isPluginOn?: (connectorId: string) => boolean
  confirmExternalWrite?: ConfirmExternalWrite
}

function callerWorkspaceKey(
  caller: AgentCaller,
  accounts: ConnectorAccountStore,
  workspaceOfTab?: (tabId: string) => string | undefined
): string {
  const fromTab = workspaceOfTab?.(caller.tabId)
  const raw = fromTab || caller.session.treeRoot || caller.session.cwd
  if (!raw) return ''
  const keyed =
    caller.session.remote && !parseRemoteKey(raw)
      ? formatRemoteKey(caller.session.remote.host, raw)
      : raw
  return accounts.normalizeWorkspace(keyed)
}

function finalizeRunResult(result: ConnectorRunResult): AgentReply {
  const trimmed = cutForATurn(result.text, result.ifCut)
  const body = result.untrusted ? wrapUntrustedOutput(trimmed) : trimmed
  if (!result.ok) {
    const exit = result.exit && result.exit !== 0 ? result.exit : 1
    return refused(body, exit)
  }
  return answered(body)
}

export class ConnectorCommandRouter {
  private readonly isPluginOn: (connectorId: string) => boolean

  constructor(private readonly deps: ConnectorCommandRouterDeps) {
    this.isPluginOn = deps.isPluginOn ?? ((id) => pluginStateOf(id).on)
  }

  createVerb(connectorId: string): AgentVerb {
    return (args, caller) => this.dispatch(connectorId, args, caller)
  }

  private async resolveNow(
    def: ConnectorDefinition,
    rest: string[],
    accountRef: string | undefined,
    isButler: boolean,
    workspaceKey: string
  ) {
    const serviceAccounts = this.deps.accounts.listAccounts(def.id)
    const bindings = this.deps.accounts.allBindings()
    let guessedAccount: ConnectorAccountMeta | undefined
    if (isButler && accountRef === undefined && def.guessForButler) {
      guessedAccount = def.guessForButler(rest, serviceAccounts)
    } else if (!isButler && !bindings[workspaceKey]?.[def.id] && def.guessForWorkspace) {
      guessedAccount = await def.guessForWorkspace(workspaceKey, serviceAccounts)
    }
    return resolveConnectorAccount({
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
  }

  async dispatch(connectorId: string, args: string[], caller: AgentCaller): Promise<AgentReply> {
    const def = this.deps.registry.get(connectorId)
    if (!def) {
      return refused(`koloft: connector "${connectorId}" is not registered.`)
    }
    if (!this.isPluginOn(def.id)) {
      return refused(connectorTurnedOffMessage(def.name))
    }

    if (args.length === 0 || args[0] === 'help' || args[0] === '--help') {
      return answered(def.help)
    }

    const isButler = this.deps.isButler(caller)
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

    const workspaceKey = callerWorkspaceKey(caller, this.deps.accounts, this.deps.workspaceOfTab)
    const resolved = await this.resolveNow(def, rest, accountRef, isButler, workspaceKey)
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

    const ctx: ConnectorRunContext = { account, secret, caller, workspaceKey, isButler }
    const classification = await def.classify(rest, ctx)
    if (classification.tier === 'external-write') {
      if (!this.deps.confirmExternalWrite) {
        return refused(WRITE_CONFIRMATION_UNAVAILABLE_REFUSAL)
      }
      const outcome = await this.deps.confirmExternalWrite(
        { connector: def, account, preview: classification.preview, caller },
        async () => {
          if (!this.isPluginOn(def.id)) {
            return { ok: false, text: connectorTurnedOffMessage(def.name) }
          }
          const currentWorkspaceKey = callerWorkspaceKey(
            caller,
            this.deps.accounts,
            this.deps.workspaceOfTab
          )
          const rechecked = await this.resolveNow(
            def,
            rest,
            accountRef,
            isButler,
            currentWorkspaceKey
          )
          if (!rechecked.ok) {
            return { ok: false, text: rechecked.error }
          }
          if (rechecked.value.id !== account.id) {
            return {
              ok: false,
              text: `koloft: the assigned ${def.name} account changed while waiting for confirmation. Nothing was sent.`
            }
          }
          const latestAccount = rechecked.value
          if (latestAccount.status === 'expired') {
            return { ok: false, text: accountExpiredMessage(def.name, latestAccount.label) }
          }
          let latestSecret: string | null = null
          if (def.requiresSecret !== false) {
            latestSecret = await this.deps.secrets.getSecret(def.id, latestAccount.id)
            if (latestSecret === null) {
              return { ok: false, text: missingSecretMessage(def.name, latestAccount.label) }
            }
          }
          if (caller.stillWaiting && !caller.stillWaiting()) {
            return { ok: false, text: WRITE_DECLINED_REFUSAL }
          }
          return def.run(rest, {
            account: latestAccount,
            secret: latestSecret,
            caller,
            workspaceKey: currentWorkspaceKey,
            isButler
          })
        }
      )
      if (outcome.decision !== 'approved') {
        return refused(WRITE_DECLINED_REFUSAL)
      }
      return finalizeRunResult(outcome.result)
    }

    return finalizeRunResult(await def.run(rest, ctx))
  }
}
