import crypto from 'crypto'
import {
  answered,
  EXIT_USAGE,
  refused,
  type AgentCaller,
  type AgentReply,
  type AgentVerb
} from '@core/command'
import {
  CONNECTOR_PASTE_ASK_WAIT_MS,
  CONNECTOR_SETUP_ONLY_REFUSAL,
  NO_AI_ACCOUNT_SETUP_MESSAGE,
  PAGE_CAPTURE_STILL_ATTACHED,
  buildConnectorSetupPrompt,
  captureSecretFromPage,
  reconnectIdentityMismatchMessage,
  reloadMatchingPages,
  type ConnectorAccountMeta,
  type ConnectorDefinition,
  type ConnectorPasteAskView,
  type ConnectorSecretSubmitResult,
  type ConnectorSetupMeta,
  type ConnectorSetupMode,
  type ConnectorSetupStartResult,
  type GuestPage
} from '@core/connector'
import type { BackendId } from '@shared/types'
import type { ConnectorAccountStore } from './connectorAccountStore'
import type { ConnectorRegistry } from './connectorRegistry'
import type { ConnectorSecretStore } from './connectorSecretStore'
import {
  DEFAULT_OAUTH_CALLBACK_TIMEOUT_MS,
  startOAuthCallbackCapture,
  type OAuthCaptureRun
} from './oauthCallbackCapture'

const CALLER_CHECK_MS = 2_000
const SETUP_USAGE =
  'koloft: usage: koloft connector-setup status | capture | reload | oauth | ask-paste | done'

export type PickSetupBackendResult =
  | { ok: true; backend: BackendId }
  | { ok: false; code: 'no-ai-account' | 'unavailable'; error: string }

export interface ConnectorSetupHostDeps {
  registry: ConnectorRegistry
  accounts: ConnectorAccountStore
  secrets: ConnectorSecretStore
  reconnectAccount(accountId: string, patch?: { label?: string }): ConnectorAccountMeta | undefined
  onAccountsChanged(): void
  onSetupSessionsChanged(sessions: ConnectorSetupMeta[]): void
  onPasteAsksChanged(asks: ConnectorPasteAskView[]): void
  pickBackend(): Promise<PickSetupBackendResult>
  launchSetupTab(input: {
    backend: BackendId
    title: string
    firstPrompt: string
  }): Promise<string | null>
  pages(tabId: string): GuestPage[]
  relayAttached(tabId: string): boolean
  openWorkbenchUrl(tabId: string, url: string): Promise<void> | void
  openExternalUrl(url: string): Promise<void> | void
  pasteWaitMs?: () => number
  oauthTimeoutMs?: () => number
  newId?: () => string
}

interface PendingPasteAsk {
  view: ConnectorPasteAskView
  resolve: (outcome: { saved: true; label: string } | { saved: false; reason: string }) => void
  timer: ReturnType<typeof setTimeout>
  poll?: ReturnType<typeof setInterval>
}

export class ConnectorSetupHost {
  private readonly sessions = new Map<string, ConnectorSetupMeta>()
  private readonly pasteAsks = new Map<string, PendingPasteAsk>()
  private readonly activeOAuth = new Map<string, Set<OAuthCaptureRun>>()
  private readonly newId: () => string

  constructor(private readonly deps: ConnectorSetupHostDeps) {
    this.newId = deps.newId ?? (() => crypto.randomUUID())
  }

  listSetupSessions(): ConnectorSetupMeta[] {
    return [...this.sessions.values()].map((s) => ({
      ...s,
      ...(s.completed && { completed: { ...s.completed } })
    }))
  }

  listPasteAsks(): ConnectorPasteAskView[] {
    return [...this.pasteAsks.values()].map((p) => ({ ...p.view }))
  }

  isSetupTab(tabId: string): boolean {
    return this.sessions.has(tabId)
  }

  getSetupSession(tabId: string): ConnectorSetupMeta | undefined {
    return this.sessions.get(tabId)
  }

  private emitSetupSessions(): void {
    this.deps.onSetupSessionsChanged(this.listSetupSessions())
  }

  private emitPasteAsks(): void {
    this.deps.onPasteAsksChanged(this.listPasteAsks())
  }

  private finishPasteAsk(
    askId: string,
    outcome: { saved: true; label: string } | { saved: false; reason: string }
  ): void {
    const pending = this.pasteAsks.get(askId)
    if (!pending) return
    this.pasteAsks.delete(askId)
    clearTimeout(pending.timer)
    if (pending.poll) clearInterval(pending.poll)
    this.emitPasteAsks()
    pending.resolve(outcome)
  }

  forgetTab(tabId: string): void {
    const hadSession = this.sessions.delete(tabId)
    for (const [askId, pending] of [...this.pasteAsks.entries()]) {
      if (pending.view.tabId === tabId) {
        this.finishPasteAsk(askId, { saved: false, reason: 'Setup tab closed.' })
      }
    }
    const runs = this.activeOAuth.get(tabId)
    if (runs) {
      this.activeOAuth.delete(tabId)
      for (const run of runs) run.cancel('Setup tab closed.')
    }
    if (hadSession) this.emitSetupSessions()
  }

  dispose(): void {
    for (const tabId of [...this.sessions.keys()]) {
      this.forgetTab(tabId)
    }
    for (const askId of [...this.pasteAsks.keys()]) {
      this.finishPasteAsk(askId, { saved: false, reason: 'Cancelled.' })
    }
    for (const runs of this.activeOAuth.values()) {
      for (const run of runs) run.cancel('Cancelled.')
    }
    this.activeOAuth.clear()
  }

  async startSetup(input: {
    connectorId: string
    mode: ConnectorSetupMode
    targetAccountId?: string
  }): Promise<ConnectorSetupStartResult> {
    const def = this.deps.registry.get(input.connectorId)
    if (!def || !def.setup) {
      return {
        ok: false,
        code: 'not-found',
        error: `Connector "${input.connectorId}" does not support guided setup.`
      }
    }

    let targetAccount: ConnectorAccountMeta | undefined
    if (input.mode === 'reconnect') {
      if (!input.targetAccountId) {
        return { ok: false, code: 'not-found', error: 'No target account specified for reconnect.' }
      }
      targetAccount = this.deps.accounts.getAccount(input.targetAccountId)
      if (!targetAccount || targetAccount.connectorId !== def.id) {
        return { ok: false, code: 'not-found', error: 'That account no longer exists.' }
      }
    }

    const picked = await this.deps.pickBackend()
    if (!picked.ok) {
      return {
        ok: false,
        code: picked.code,
        error: picked.code === 'no-ai-account' ? NO_AI_ACCOUNT_SETUP_MESSAGE : picked.error
      }
    }

    const title =
      input.mode === 'reconnect' && targetAccount
        ? `Reconnect ${targetAccount.label}`
        : `Connect ${def.name}`
    const firstPrompt = buildConnectorSetupPrompt(def, input.mode, targetAccount)
    const tabId = await this.deps.launchSetupTab({
      backend: picked.backend,
      title,
      firstPrompt
    })
    if (!tabId) {
      return {
        ok: false,
        code: 'failed',
        error: 'Koloft could not start a setup session.'
      }
    }

    this.sessions.set(tabId, {
      tabId,
      connectorId: def.id,
      connectorName: def.name,
      mode: input.mode,
      ...(targetAccount && {
        targetAccountId: targetAccount.id,
        targetAccountLabel: targetAccount.label
      })
    })
    this.emitSetupSessions()
    return { ok: true, tabId }
  }

  async completeSecretCapture(input: {
    connectorId: string
    mode: ConnectorSetupMode
    targetAccountId?: string
    rawSecret: string
    tabId?: string
  }): Promise<ConnectorSecretSubmitResult> {
    const def = this.deps.registry.get(input.connectorId)
    if (!def || !def.setup) {
      return { ok: false, error: `Connector "${input.connectorId}" does not support key setup.` }
    }
    const rawSecret = input.rawSecret.trim()
    if (!rawSecret) {
      return { ok: false, error: 'Please paste a key or select a credentials file.' }
    }

    let verified
    try {
      verified = await def.setup.verifyIdentity(rawSecret)
    } catch {
      return { ok: false, error: `Could not verify this ${def.name} credential.` }
    }
    if (!verified.ok) {
      return { ok: false, error: verified.error }
    }

    const { identityKey, label } = verified.identity
    const payload = verified.secretPayload ?? rawSecret

    if (input.mode === 'reconnect') {
      if (!input.targetAccountId) {
        return { ok: false, error: 'No target account specified for reconnect.' }
      }
      const target = this.deps.accounts.getAccount(input.targetAccountId)
      if (!target || target.connectorId !== def.id) {
        return { ok: false, error: 'That account no longer exists.' }
      }
      if (identityKey !== target.identityKey) {
        return {
          ok: false,
          error: reconnectIdentityMismatchMessage(label, target.label)
        }
      }
      const savedSecret = await this.deps.secrets
        .setSecret(def.id, target.id, payload)
        .catch(() => false)
      if (!savedSecret) {
        return { ok: false, error: 'Koloft could not save the credential in the Keychain.' }
      }
      const updated = this.deps.reconnectAccount(target.id, { label })
      const finalLabel = updated?.label ?? label
      this.markSetupCompleted(input.tabId, target.id, finalLabel, 'reconnect')
      return { ok: true, accountId: target.id, label: finalLabel, mode: 'reconnect' }
    }

    const existing = this.deps.accounts.findByIdentity(def.id, identityKey)
    if (existing) {
      const savedSecret = await this.deps.secrets
        .setSecret(def.id, existing.id, payload)
        .catch(() => false)
      if (!savedSecret) {
        return { ok: false, error: 'Koloft could not save the credential in the Keychain.' }
      }
      const updated = this.deps.reconnectAccount(existing.id, { label })
      const finalLabel = updated?.label ?? label
      this.markSetupCompleted(input.tabId, existing.id, finalLabel, 'add')
      return { ok: true, accountId: existing.id, label: finalLabel, mode: 'add' }
    }

    const accountId = this.newId()
    const savedSecret = await this.deps.secrets
      .setSecret(def.id, accountId, payload)
      .catch(() => false)
    if (!savedSecret) {
      return { ok: false, error: 'Koloft could not save the credential in the Keychain.' }
    }
    try {
      this.deps.accounts.addAccount({
        id: accountId,
        connectorId: def.id,
        identityKey,
        label,
        status: 'ok'
      })
    } catch (error) {
      await this.deps.secrets.deleteSecret(def.id, accountId).catch(() => false)
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Could not save the account.'
      }
    }
    this.deps.onAccountsChanged()
    this.markSetupCompleted(input.tabId, accountId, label, 'add')
    return { ok: true, accountId, label, mode: 'add' }
  }

  private markSetupCompleted(
    tabId: string | undefined,
    accountId: string,
    label: string,
    mode: ConnectorSetupMode
  ): void {
    if (!tabId) return
    const session = this.sessions.get(tabId)
    if (!session) return
    session.completed = { accountId, label, mode }
    this.emitSetupSessions()
  }

  submitDirectSecret(input: {
    connectorId: string
    mode: ConnectorSetupMode
    targetAccountId?: string
    rawSecret: string
  }): Promise<ConnectorSecretSubmitResult> {
    return this.completeSecretCapture(input)
  }

  async submitPasteAsk(askId: string, rawSecret: string): Promise<ConnectorSecretSubmitResult> {
    const pending = this.pasteAsks.get(askId)
    if (!pending) {
      return { ok: false, error: 'This credential prompt is no longer waiting.' }
    }
    const result = await this.completeSecretCapture({
      connectorId: pending.view.connectorId,
      mode: pending.view.mode,
      targetAccountId: pending.view.targetAccountId,
      rawSecret,
      tabId: pending.view.tabId
    })
    if (result.ok) {
      this.finishPasteAsk(askId, { saved: true, label: result.label })
    }
    return result
  }

  cancelPasteAsk(askId: string): void {
    this.finishPasteAsk(askId, { saved: false, reason: 'cancelled' })
  }

  private buildPasteAskView(
    id: string,
    tabId: string,
    session: ConnectorSetupMeta,
    def: ConnectorDefinition
  ): ConnectorPasteAskView {
    const spec = def.setup?.paste
    const defaultTitle =
      session.mode === 'reconnect' && session.targetAccountLabel
        ? `Reconnect ${session.targetAccountLabel}`
        : `Connect ${def.name}`
    return {
      id,
      tabId,
      connectorId: def.id,
      connectorName: def.name,
      mode: session.mode,
      ...(session.targetAccountId && { targetAccountId: session.targetAccountId }),
      ...(session.targetAccountLabel && { targetAccountLabel: session.targetAccountLabel }),
      title: spec?.title ?? defaultTitle,
      hint:
        spec?.hint ??
        `Paste your ${def.name} credential or choose a .json file. Koloft stores it straight in your Keychain without showing it to the session.`,
      placeholder: spec?.placeholder ?? 'Paste key or token…',
      acceptJsonFile: spec?.acceptJsonFile ?? true,
      submitLabel: spec?.submitLabel ?? 'Save credential'
    }
  }

  private async runStatus(
    session: ConnectorSetupMeta,
    def: ConnectorDefinition
  ): Promise<AgentReply> {
    const accounts = this.deps.accounts.listAccounts(def.id)
    const lines = [
      `Connector: ${def.name} (${def.id})`,
      `Mode: ${session.mode}`,
      ...(session.targetAccountLabel ? [`Target account: ${session.targetAccountLabel}`] : []),
      `Setup status: ${session.completed ? `saved (${session.completed.label})` : 'in progress'}`,
      `Connected accounts: ${accounts.length > 0 ? accounts.map((a) => `${a.label} [${a.status}]`).join(', ') : 'none'}`
    ]
    return answered(lines.join('\n'))
  }

  private async runCapture(
    tabId: string,
    session: ConnectorSetupMeta,
    def: ConnectorDefinition
  ): Promise<AgentReply> {
    const spec = def.setup?.pageCapture
    if (!spec) {
      return refused(`koloft: ${def.name} does not support Workbench page capture.`)
    }
    const outcome = await captureSecretFromPage(
      this.deps.pages(tabId),
      this.deps.relayAttached(tabId),
      spec.urlPattern,
      spec.script,
      (rawSecret) =>
        this.completeSecretCapture({
          connectorId: def.id,
          mode: session.mode,
          targetAccountId: session.targetAccountId,
          rawSecret,
          tabId
        })
    )
    if (outcome.status === 'attached') return refused(PAGE_CAPTURE_STILL_ATTACHED)
    if (outcome.status === 'no-page') {
      return refused(
        spec.noPageMessage ??
          `No matching ${def.name} page is open in this session's Workbench browser.`
      )
    }
    if (outcome.status === 'no-secret') {
      return refused(
        spec.noSecretMessage ??
          `No credential was found on the ${def.name} page; Koloft reloaded it.`
      )
    }
    if (!outcome.result.ok) {
      return refused(`koloft: ${outcome.result.error}`)
    }
    return answered(
      `Saved ${def.name} credential for ${outcome.result.label}. Koloft reloaded the page so the secret is no longer on screen. Tell the owner they can close this setup tab.`
    )
  }

  private async runReload(tabId: string, def: ConnectorDefinition): Promise<AgentReply> {
    const spec = def.setup?.pageCapture
    if (!spec) {
      return refused(`koloft: ${def.name} does not define a Workbench page to reload.`)
    }
    const outcome = await reloadMatchingPages(
      this.deps.pages(tabId),
      this.deps.relayAttached(tabId),
      spec.urlPattern
    )
    if (outcome === 'attached') return refused(PAGE_CAPTURE_STILL_ATTACHED)
    if (outcome === 'no-page') {
      return refused(
        spec.noPageMessage ??
          `No matching ${def.name} page is open in this session's Workbench browser.`
      )
    }
    return answered(`Reloaded the ${def.name} page. You may open it with playwright-cli again.`)
  }

  private async runOAuth(
    tabId: string,
    session: ConnectorSetupMeta,
    def: ConnectorDefinition,
    caller: AgentCaller
  ): Promise<AgentReply> {
    const spec = def.setup?.oauth
    if (!spec) {
      return refused(`koloft: ${def.name} does not support localhost OAuth callback capture.`)
    }
    const run = await startOAuthCallbackCapture({
      spec,
      timeoutMs:
        this.deps.oauthTimeoutMs?.() ?? spec.timeoutMs ?? DEFAULT_OAUTH_CALLBACK_TIMEOUT_MS,
      openUrl: (url, target) =>
        target === 'browser'
          ? this.deps.openExternalUrl(url)
          : this.deps.openWorkbenchUrl(tabId, url),
      saveRawSecret: (rawSecret) =>
        this.completeSecretCapture({
          connectorId: def.id,
          mode: session.mode,
          targetAccountId: session.targetAccountId,
          rawSecret,
          tabId
        })
    })
    let runs = this.activeOAuth.get(tabId)
    if (!runs) {
      runs = new Set()
      this.activeOAuth.set(tabId, runs)
    }
    runs.add(run)
    const poll = caller.stillWaiting
      ? setInterval(() => {
          if (caller.stillWaiting && !caller.stillWaiting()) {
            run.cancel('Caller stopped waiting.')
          }
        }, CALLER_CHECK_MS)
      : undefined
    try {
      const result = await run.promise
      if (!result.ok) {
        return refused(`koloft: ${result.error}`)
      }
      return answered(
        `Saved ${def.name} credential for ${result.label}. Tell the owner they can close this setup tab.`
      )
    } finally {
      if (poll) clearInterval(poll)
      const current = this.activeOAuth.get(tabId)
      if (current) {
        current.delete(run)
        if (current.size === 0) this.activeOAuth.delete(tabId)
      }
    }
  }

  private async runAskPaste(
    tabId: string,
    session: ConnectorSetupMeta,
    def: ConnectorDefinition,
    caller: AgentCaller
  ): Promise<AgentReply> {
    const askId = this.newId()
    const view = this.buildPasteAskView(askId, tabId, session, def)
    const waitMs = this.deps.pasteWaitMs?.() ?? CONNECTOR_PASTE_ASK_WAIT_MS
    const outcome = await new Promise<
      { saved: true; label: string } | { saved: false; reason: string }
    >((resolve) => {
      const timer = setTimeout(() => {
        this.finishPasteAsk(askId, { saved: false, reason: 'timed out waiting for credential' })
      }, waitMs)
      const poll = caller.stillWaiting
        ? setInterval(() => {
            if (caller.stillWaiting && !caller.stillWaiting()) {
              this.finishPasteAsk(askId, { saved: false, reason: 'caller stopped waiting' })
            }
          }, CALLER_CHECK_MS)
        : undefined
      this.pasteAsks.set(askId, { view, resolve, timer, poll })
      this.emitPasteAsks()
    })
    if (!outcome.saved) {
      return refused(`koloft: ${outcome.reason}`)
    }
    return answered(
      `Saved ${def.name} credential for ${outcome.label}. Tell the owner they can close this setup tab.`
    )
  }

  private runDone(session: ConnectorSetupMeta, def: ConnectorDefinition): AgentReply {
    if (!session.completed) {
      return refused(
        `koloft: no ${def.name} credential has been saved in this setup session yet. Complete capture, oauth, or ask-paste first.`
      )
    }
    return answered(
      `Connected ${def.name} as ${session.completed.label}. The owner can click "Close setup tab" at the top of this tab.`
    )
  }

  createVerb(): AgentVerb {
    return async (args, caller) => {
      const session = this.sessions.get(caller.tabId)
      if (!session) {
        return refused(CONNECTOR_SETUP_ONLY_REFUSAL)
      }
      const def = this.deps.registry.get(session.connectorId)
      if (!def || !def.setup) {
        return refused(`koloft: connector "${session.connectorId}" is no longer available.`)
      }
      const [sub, ...rest] = args
      if (rest.length > 0) return refused(SETUP_USAGE, EXIT_USAGE)
      if (sub === 'status') return this.runStatus(session, def)
      if (sub === 'capture') return this.runCapture(caller.tabId, session, def)
      if (sub === 'reload') return this.runReload(caller.tabId, def)
      if (sub === 'oauth') return this.runOAuth(caller.tabId, session, def, caller)
      if (sub === 'ask-paste') return this.runAskPaste(caller.tabId, session, def, caller)
      if (sub === 'done') return this.runDone(session, def)
      return refused(SETUP_USAGE, EXIT_USAGE)
    }
  }
}
