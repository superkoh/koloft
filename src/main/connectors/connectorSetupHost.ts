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
  CONNECTOR_SECRET_TOO_LARGE,
  CONNECTOR_SETUP_ONLY_REFUSAL,
  NO_AI_ACCOUNT_SETUP_MESSAGE,
  PAGE_CAPTURE_STILL_ATTACHED,
  buildConnectorSetupPrompt,
  captureSecretFromPage,
  connectorErrorLine,
  connectorPasteModalTitle,
  connectorSecretTooLarge,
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
import type { OwnerWaits } from '@core/ownerWaits'
import type { BackendId } from '@shared/types'
import type { ConnectorAccountStore } from './connectorAccountStore'
import type { ConnectorRegistry } from './connectorRegistry'
import type { ConnectorSecretStore } from './connectorSecretStore'
import { startOAuthCallbackCapture, type OAuthCaptureRun } from './oauthCallbackCapture'
import type { PickSetupBackendResult } from './pickSetupBackend'

const CALLER_CHECK_MS = 2_000
export const CONNECTOR_VERIFY_TIMEOUT_MS = 30_000
export const connectorKeyAskSummary = (connectorName: string): string =>
  `${connectorName}: paste the key in the box on Koloft's window on the Mac. Never send it in a reply.`
const SETUP_USAGE =
  'koloft: usage: koloft connector-setup status | capture | reload | oauth | ask-paste | done'

export interface ConnectorSetupHostDeps {
  registry: ConnectorRegistry
  accounts: ConnectorAccountStore
  secrets: ConnectorSecretStore
  reconnectAccount(accountId: string, patch?: { label?: string }): ConnectorAccountMeta | undefined
  onAccountsChanged(): void
  onSetupSessionsChanged(sessions: ConnectorSetupMeta[]): void
  onPasteAsksChanged(asks: ConnectorPasteAskView[]): void
  owner: OwnerWaits
  pickBackend(): Promise<PickSetupBackendResult>
  showTab(tabId: string): void
  allocateTabId(): string
  launchSetupTab(input: {
    tabId: string
    backend: BackendId
    title: string
    firstPrompt: string
  }): Promise<string | null>
  pages(tabId: string): GuestPage[]
  relayAttached(tabId: string): boolean
  openWorkbenchUrl(tabId: string, url: string): Promise<void> | void
  openExternalUrl(url: string): Promise<void> | void
  pasteWaitMs?: () => number
  oauthTimeoutMs?: () => number | undefined
  newId?: () => string
}

interface PendingPasteAsk {
  view: ConnectorPasteAskView
  submitting: boolean
  resolve: (outcome: { saved: true; label: string } | { saved: false; reason: string }) => void
  timer: ReturnType<typeof setTimeout>
  poll?: ReturnType<typeof setInterval>
}

export class ConnectorSetupHost {
  private readonly sessions = new Map<string, ConnectorSetupMeta>()
  private readonly pasteAsks = new Map<string, PendingPasteAsk>()
  private readonly activeOAuth = new Map<string, Set<OAuthCaptureRun>>()
  private readonly starting = new Map<string, Promise<ConnectorSetupStartResult>>()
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

  keyAskOf(tabId: string): string | undefined {
    for (const pending of this.pasteAsks.values()) {
      if (pending.view.tabId === tabId) return connectorKeyAskSummary(pending.view.connectorName)
    }
    return undefined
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
    if (pending.timer) clearTimeout(pending.timer)
    if (pending.poll) clearInterval(pending.poll)
    this.emitPasteAsks()
    this.deps.owner.ownerAnswered(pending.view.tabId)
    pending.resolve(outcome)
  }

  private stopWaitingIn(tabId: string, reason: string): void {
    for (const [askId, pending] of [...this.pasteAsks.entries()]) {
      if (pending.view.tabId === tabId) this.finishPasteAsk(askId, { saved: false, reason })
    }
    const runs = this.activeOAuth.get(tabId)
    if (runs) {
      this.activeOAuth.delete(tabId)
      for (const run of runs) run.cancel(reason)
    }
  }

  forgetTab(tabId: string): void {
    const hadSession = this.sessions.delete(tabId)
    this.stopWaitingIn(tabId, 'Setup tab closed.')
    if (hadSession) this.emitSetupSessions()
  }

  agentEnded(tabId: string): void {
    this.stopWaitingIn(tabId, 'Setup session ended.')
  }

  tabMoved(oldTabId: string, newTabId: string): void {
    const session = this.sessions.get(oldTabId)
    if (!session || oldTabId === newTabId) return
    this.stopWaitingIn(oldTabId, 'Setup session ended.')
    this.sessions.delete(oldTabId)
    this.sessions.set(newTabId, { ...session, tabId: newTabId })
    this.emitSetupSessions()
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

  startSetup(input: {
    connectorId: string
    mode: ConnectorSetupMode
    targetAccountId?: string
  }): Promise<ConnectorSetupStartResult> {
    const key = [input.connectorId, input.mode, input.targetAccountId ?? ''].join('\n')
    const inFlight = this.starting.get(key)
    if (inFlight) return inFlight
    const started = this.startSetupOnce(input).finally(() => this.starting.delete(key))
    this.starting.set(key, started)
    return started
  }

  private async startSetupOnce(input: {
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

    const stillOpen = [...this.sessions.values()].find(
      (s) =>
        !s.completed &&
        s.connectorId === def.id &&
        s.mode === input.mode &&
        s.targetAccountId === targetAccount?.id
    )
    if (stillOpen) {
      this.deps.showTab(stillOpen.tabId)
      return { ok: true, tabId: stillOpen.tabId }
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
    const reservedTabId = this.deps.allocateTabId()
    const metaFor = (tabId: string): ConnectorSetupMeta => ({
      tabId,
      connectorId: def.id,
      connectorName: def.name,
      mode: input.mode,
      ...(targetAccount && {
        targetAccountId: targetAccount.id,
        targetAccountLabel: targetAccount.label
      })
    })

    this.sessions.set(reservedTabId, metaFor(reservedTabId))
    this.emitSetupSessions()

    const tabId = await this.deps
      .launchSetupTab({ tabId: reservedTabId, backend: picked.backend, title, firstPrompt })
      .catch(() => null)

    if (!tabId) {
      if (this.sessions.delete(reservedTabId)) this.emitSetupSessions()
      return { ok: false, code: 'failed', error: 'Koloft could not start a setup session.' }
    }
    this.tabMoved(reservedTabId, tabId)
    return { ok: true, tabId }
  }

  private async saveAndReconnect(
    connectorId: string,
    accountId: string,
    label: string,
    payload: string,
    mode: ConnectorSetupMode,
    tabId: string | undefined,
    stillValid?: () => boolean
  ): Promise<ConnectorSecretSubmitResult> {
    if (stillValid && !stillValid()) {
      return { ok: false, error: 'Setup was cancelled before saving.' }
    }
    const savedSecret = await this.deps.secrets
      .setSecret(connectorId, accountId, payload)
      .catch(() => false)
    if (!savedSecret) {
      return { ok: false, error: 'Koloft could not save the credential in the Keychain.' }
    }
    const updated = this.deps.reconnectAccount(accountId, { label })
    if (!updated) {
      await this.deps.secrets.deleteSecret(connectorId, accountId).catch(() => false)
      return { ok: false, error: 'That account no longer exists.' }
    }
    this.markSetupCompleted(tabId, accountId, updated.label, mode)
    return { ok: true, accountId, label: updated.label, mode }
  }

  async completeSecretCapture(input: {
    connectorId: string
    mode: ConnectorSetupMode
    targetAccountId?: string
    rawSecret: string
    tabId?: string
    stillValid?: () => boolean
  }): Promise<ConnectorSecretSubmitResult> {
    const def = this.deps.registry.get(input.connectorId)
    if (!def || !def.setup) {
      return { ok: false, error: `Connector "${input.connectorId}" does not support key setup.` }
    }
    if (connectorSecretTooLarge(input.rawSecret)) {
      return { ok: false, error: CONNECTOR_SECRET_TOO_LARGE }
    }
    const rawSecret = input.rawSecret.trim()
    if (!rawSecret) {
      return { ok: false, error: 'Please paste a key or select a credentials file.' }
    }

    let verified
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), CONNECTOR_VERIFY_TIMEOUT_MS)
    })
    try {
      verified = await Promise.race([def.setup.verifyIdentity(rawSecret), timedOut])
    } catch {
      return { ok: false, error: `Could not verify this ${def.name} credential.` }
    } finally {
      clearTimeout(timer)
    }
    if (!verified) {
      return { ok: false, error: `Timed out checking this ${def.name} credential. Try again.` }
    }
    if (!verified.ok) {
      return { ok: false, error: connectorErrorLine(verified.error) }
    }
    if (input.stillValid && !input.stillValid()) {
      return { ok: false, error: 'Setup was cancelled before saving.' }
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
      return this.saveAndReconnect(
        def.id,
        target.id,
        label,
        payload,
        'reconnect',
        input.tabId,
        input.stillValid
      )
    }

    const existing = this.deps.accounts.findByIdentity(def.id, identityKey)
    if (existing) {
      return this.saveAndReconnect(
        def.id,
        existing.id,
        label,
        payload,
        'add',
        input.tabId,
        input.stillValid
      )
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

  async submitPasteAsk(askId: string, rawSecret: string): Promise<ConnectorSecretSubmitResult> {
    const pending = this.pasteAsks.get(askId)
    if (!pending) {
      return { ok: false, error: 'This credential prompt is no longer waiting.' }
    }
    if (pending.submitting) {
      return { ok: false, error: 'Already verifying a credential. Wait a moment and try again.' }
    }
    pending.submitting = true
    try {
      const result = await this.completeSecretCapture({
        connectorId: pending.view.connectorId,
        mode: pending.view.mode,
        targetAccountId: pending.view.targetAccountId,
        rawSecret,
        tabId: pending.view.tabId,
        stillValid: () => this.pasteAsks.has(askId)
      })
      if (result.ok) {
        this.finishPasteAsk(askId, { saved: true, label: result.label })
      }
      return result
    } finally {
      pending.submitting = false
    }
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
    return {
      id,
      tabId,
      connectorId: def.id,
      connectorName: def.name,
      mode: session.mode,
      ...(session.targetAccountId && { targetAccountId: session.targetAccountId }),
      ...(session.targetAccountLabel && { targetAccountLabel: session.targetAccountLabel }),
      title: connectorPasteModalTitle(
        def.name,
        session.mode,
        session.targetAccountLabel,
        spec?.title
      ),
      hint:
        spec?.hint ??
        `Paste your ${def.name} credential or choose a .json file. Koloft stores it straight in your Keychain without showing it to the session.`,
      placeholder: spec?.placeholder ?? 'Paste key or token…',
      acceptJsonFile: spec?.acceptJsonFile ?? true,
      submitLabel: spec?.submitLabel ?? 'Save credential'
    }
  }

  private runStatus(session: ConnectorSetupMeta, def: ConnectorDefinition): AgentReply {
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
          tabId,
          stillValid: () => this.sessions.has(tabId)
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
    if (caller.stillWaiting && !caller.stillWaiting()) {
      return refused('koloft: caller stopped waiting')
    }
    if ((spec.openIn ?? 'workbench') === 'workbench' && this.deps.relayAttached(tabId)) {
      return refused(PAGE_CAPTURE_STILL_ATTACHED)
    }
    const run = await startOAuthCallbackCapture({
      spec,
      timeoutMs: this.deps.oauthTimeoutMs?.(),
      openUrl: (url, target) =>
        target === 'browser'
          ? this.deps.openExternalUrl(url)
          : this.deps.openWorkbenchUrl(tabId, url),
      saveRawSecret: (rawSecret, stillValid) =>
        this.completeSecretCapture({
          connectorId: def.id,
          mode: session.mode,
          targetAccountId: session.targetAccountId,
          rawSecret,
          tabId,
          stillValid: () => stillValid() && this.sessions.has(tabId)
        })
    })
    if (!this.sessions.has(tabId) || (caller.stillWaiting && !caller.stillWaiting())) {
      run.cancel('Setup tab closed.')
      return refused('koloft: Setup tab closed.')
    }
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
    if (caller.stillWaiting && !caller.stillWaiting()) {
      return refused('koloft: caller stopped waiting')
    }
    for (const [earlierId, earlier] of [...this.pasteAsks]) {
      if (earlier.view.tabId === tabId) {
        this.finishPasteAsk(earlierId, { saved: false, reason: 'replaced by a newer paste box' })
      }
    }
    const askId = this.newId()
    const view = this.buildPasteAskView(askId, tabId, session, def)
    const waitMs = this.deps.pasteWaitMs?.() ?? CONNECTOR_PASTE_ASK_WAIT_MS
    const outcome = await new Promise<
      { saved: true; label: string } | { saved: false; reason: string }
    >((resolve) => {
      const poll = caller.stillWaiting
        ? setInterval(() => {
            if (caller.stillWaiting && !caller.stillWaiting()) {
              this.finishPasteAsk(askId, { saved: false, reason: 'caller stopped waiting' })
            }
          }, CALLER_CHECK_MS)
        : undefined
      const timer = setTimeout(
        () =>
          this.finishPasteAsk(askId, { saved: false, reason: 'timed out waiting for credential' }),
        waitMs
      )
      this.pasteAsks.set(askId, { view, submitting: false, resolve, timer, poll })
      this.emitPasteAsks()
      this.deps.owner.waitsOnTheOwner(tabId)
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
