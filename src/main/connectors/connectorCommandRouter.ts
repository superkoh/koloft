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
  WRITE_CONFIRMATION_UNAVAILABLE_REFUSAL,
  WRITE_DECLINED_REFUSAL,
  accountExpiredMessage,
  connectorTurnedOffMessage,
  extractAccountFlag,
  formatAccountsList,
  missingSecretMessage,
  noWorkspaceAccountMessage,
  pickConnectorAccount,
  wrapUntrustedOutput,
  type ConfirmExternalWrite,
  type ConnectorAccountMeta,
  type ConnectorDefinition,
  type ConnectorRunContext,
  type ConnectorRunResult,
  type SessionFiles
} from '@core/connector'
import { pluginStateOf } from '@core/switches'
import { formatRemoteKey, parseRemoteKey } from '@shared/remoteKey'
import type { ConnectorAccountStore } from './connectorAccountStore'
import type { ConnectorRegistry } from './connectorRegistry'
import type { ConnectorSecretStore } from './connectorSecretStore'

export interface ConnectorCommandRouterDeps {
  registry: ConnectorRegistry
  accounts: ConnectorAccountStore
  secrets: ConnectorSecretStore
  isButler: (caller: AgentCaller) => boolean
  sessionFiles: (caller: AgentCaller) => SessionFiles
  workspaceOfTab?: (tabId: string) => string | undefined
  isPluginOn?: (connectorId: string) => boolean
  confirmExternalWrite?: ConfirmExternalWrite
  checkAccountNow?: (accountId: string) => void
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

export class ConnectorCommandRouter {
  private readonly isPluginOn: (connectorId: string) => boolean

  constructor(private readonly deps: ConnectorCommandRouterDeps) {
    this.isPluginOn = deps.isPluginOn ?? ((id) => pluginStateOf(id).on)
  }

  createVerb(connectorId: string): AgentVerb {
    return (args, caller) => this.dispatch(connectorId, args, caller)
  }

  private accountsAllowed(
    connectorId: string,
    isButler: boolean,
    workspaceKey: string
  ): ConnectorAccountMeta[] {
    const all = this.deps.accounts.listAccounts(connectorId)
    if (isButler) return all
    const assigned = this.deps.accounts.allBindings()[workspaceKey]?.[connectorId] ?? []
    return all.filter((a) => assigned.includes(a.id))
  }

  private finish(account: ConnectorAccountMeta, result: ConnectorRunResult): AgentReply {
    if (result.signInRefused) this.deps.checkAccountNow?.(account.id)
    const trimmed = cutForATurn(result.text, result.ifCut)
    const shown = result.untrusted ? wrapUntrustedOutput(trimmed) : trimmed
    const body = result.koloftSays ? `${shown}\n${result.koloftSays}` : shown
    if (!result.ok) {
      const exit = result.exit && result.exit !== 0 ? result.exit : 1
      return refused(body, exit)
    }
    return answered(body)
  }

  async dispatch(connectorId: string, args: string[], caller: AgentCaller): Promise<AgentReply> {
    const commandStartedAt = Date.now()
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
    if (rest.length === 0) return refused(def.help, EXIT_USAGE)
    if (rest[0] === 'help' || rest[0] === '--help') return answered(def.help)

    const workspaceKey = callerWorkspaceKey(caller, this.deps.accounts, this.deps.workspaceOfTab)
    const allowedAccounts = this.accountsAllowed(def.id, isButler, workspaceKey)
    if (rest[0] === 'accounts') {
      if (!isButler && allowedAccounts.length === 0) {
        return refused(noWorkspaceAccountMessage(def.name))
      }
      return answered(formatAccountsList(def.name, allowedAccounts))
    }

    const resolved = pickConnectorAccount({
      connectorName: def.name,
      verb: def.verb,
      isButler,
      accountRef,
      allowedAccounts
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

    const ctx: ConnectorRunContext = {
      account,
      secret,
      caller,
      workspaceKey,
      isButler,
      files: this.deps.sessionFiles(caller),
      stillAllowed: () =>
        this.isPluginOn(def.id) &&
        this.accountsAllowed(
          def.id,
          isButler,
          callerWorkspaceKey(caller, this.deps.accounts, this.deps.workspaceOfTab)
        ).some((a) => a.id === account.id)
    }
    const classification = await def.classify(rest, ctx)
    if (classification.tier === 'refused') {
      return this.finish(account, { ok: false, ...classification })
    }
    if (classification.tier === 'external-write') {
      if (!this.deps.confirmExternalWrite) {
        return refused(WRITE_CONFIRMATION_UNAVAILABLE_REFUSAL)
      }
      const outcome = await this.deps.confirmExternalWrite(
        { connector: def, account, preview: classification.preview, caller, commandStartedAt },
        async () => {
          if (!this.isPluginOn(def.id)) {
            return { ok: false, text: connectorTurnedOffMessage(def.name) }
          }
          const currentWorkspaceKey = callerWorkspaceKey(
            caller,
            this.deps.accounts,
            this.deps.workspaceOfTab
          )
          const latestAccount = this.accountsAllowed(def.id, isButler, currentWorkspaceKey).find(
            (a) => a.id === account.id
          )
          if (!latestAccount) {
            return {
              ok: false,
              text: `koloft: the assigned ${def.name} account changed while waiting for confirmation. Nothing was done.`
            }
          }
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
          return classification.run(latestSecret)
        }
      )
      if (outcome.decision !== 'approved') {
        return refused(WRITE_DECLINED_REFUSAL)
      }
      return this.finish(account, outcome.result)
    }

    return this.finish(account, await def.run(rest, ctx))
  }
}
