import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentCaller } from '@core/command'
import {
  CONNECTOR_SETUP_ONLY_REFUSAL,
  CONNECTOR_SETUP_VERB,
  NO_AI_ACCOUNT_SETUP_MESSAGE,
  PAGE_CAPTURE_STILL_ATTACHED,
  reconnectIdentityMismatchMessage,
  type ConnectorDefinition,
  type ConnectorPasteAskView,
  type ConnectorSetupMeta,
  type GuestPage
} from '@core/connector'
import { PLUGIN_FORMAT_VERSION, type PluginManifest } from '@core/plugin'
import { PLUGINS } from '@plugins/list'
import type { InboxCardInput, InboxState } from '@shared/inbox'
import { formatRemoteKey } from '@shared/remoteKey'
import {
  ConnectorAccountStore,
  ConnectorInboxBridge,
  ConnectorRegistry,
  ConnectorSecretStore,
  ConnectorSetupHost,
  workspaceConnectorsPrompt,
  type ConnectorInboxService,
  type ConnectorSecretBackend,
  type PickSetupBackendResult
} from '../../src/main/connectors'
import {
  buildRemoteAgentShim,
  folderAgentShim,
  verbsWaitingForOwner
} from '../../src/main/agentShim'
import { CODEX_SANDBOX_IS_READ_ONLY } from '../../src/agents/codex/main/codexShim'

const dirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-connector-setup-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()!
    fs.chmodSync(dir, 0o755)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeMemorySecrets(): {
  store: ConnectorSecretStore
  map: Map<string, string>
  failWrites: { value: boolean }
} {
  const map = new Map<string, string>()
  const failWrites = { value: false }
  const backend: ConnectorSecretBackend = {
    async read(connectorId, accountId) {
      return map.get(`${connectorId}:${accountId}`) ?? null
    },
    async write(connectorId, accountId, payloadJson) {
      if (failWrites.value) return false
      map.set(`${connectorId}:${accountId}`, payloadJson)
      return true
    },
    async remove(connectorId, accountId) {
      map.delete(`${connectorId}:${accountId}`)
      return true
    }
  }
  return { store: new ConnectorSecretStore(backend), map, failWrites }
}

function makeFakeInbox(): {
  service: ConnectorInboxService
  posted: InboxCardInput[]
  withdrawn: Array<{ key: string; reason?: string }>
  openCards: Map<string, InboxState>
} {
  const posted: InboxCardInput[] = []
  const withdrawn: Array<{ key: string; reason?: string }> = []
  const openCards = new Map<string, InboxState>()
  const service: ConnectorInboxService = {
    register() {
      return {
        post(input) {
          posted.push(input)
          openCards.set(input.key, 'needs-you')
        },
        withdraw(key, reason) {
          withdrawn.push({ key, reason })
          return openCards.delete(key)
        },
        remove(key) {
          return openCards.delete(key)
        },
        list(filter) {
          return [...openCards.entries()]
            .filter(([, state]) => !filter?.state || state === filter.state)
            .map(([key, state]) => ({ key, state }))
        },
        markSynced() {}
      }
    }
  }
  return { service, posted, withdrawn, openCards }
}

function makeManifest(id = 'svc-a', verb = 'svc-a'): PluginManifest {
  return {
    formatVersion: PLUGIN_FORMAT_VERSION,
    id,
    name: 'Service A',
    does: 'Test connector service.',
    mandatory: false,
    kind: 'connector',
    needs: [],
    commands: [{ verb, waitsForOwner: true }]
  }
}

function makeConnectorDef(
  id = 'svc-a',
  verb = 'svc-a',
  overrides: Partial<ConnectorDefinition> = {}
): ConnectorDefinition {
  return {
    id,
    name: 'Service A',
    verb,
    help: `Usage: koloft ${verb} read`,
    requiresSecret: true,
    checkHealth: async () => 'ok',
    classify: () => ({ tier: 'read' }),
    run: async () => ({ ok: true, text: 'ok' }),
    setup: {
      steps: '1. Sign in.\n2. Capture secret.',
      reconnectSteps: '1. Re-authorize existing app.',
      pageCapture: {
        urlPattern: /^https:\/\/console\.service-a\.test\/keys(?:[/?#].*)?$/,
        script: `(() => document.body.innerText.trim())()`
      },
      oauth: {
        openIn: 'workbench',
        authorizeUrl: (callbackUrl, state) =>
          `https://auth.service-a.test/authorize?redirect_uri=${encodeURIComponent(callbackUrl)}&state=${encodeURIComponent(state)}`,
        exchangeCode: async (code) => {
          if (!code.startsWith('code:')) return { ok: false, error: 'Bad OAuth code.' }
          const [, identityKey, token] = code.split(':')
          return { ok: true, rawSecret: `key:${identityKey}:${token}` }
        }
      },
      paste: {
        title: 'Connect Service A',
        hint: 'Paste key or import JSON.',
        placeholder: 'Paste key…',
        acceptJsonFile: true,
        submitLabel: 'Save key'
      },
      verifyIdentity: async (raw) => {
        const trimmed = raw.trim()
        if (trimmed.startsWith('{')) {
          try {
            const parsed = JSON.parse(trimmed) as {
              identityKey?: string
              label?: string
              token?: string
            }
            if (!parsed.identityKey || !parsed.token) {
              return { ok: false, error: 'JSON must include identityKey and token.' }
            }
            return {
              ok: true,
              identity: {
                identityKey: parsed.identityKey,
                label: parsed.label || parsed.identityKey
              },
              secretPayload: JSON.stringify(parsed)
            }
          } catch {
            return { ok: false, error: 'Invalid JSON credential.' }
          }
        }
        const m = /^key:([^:\s]+):(\S+)$/.exec(trimmed)
        if (!m) return { ok: false, error: 'Invalid credential format.' }
        return {
          ok: true,
          identity: { identityKey: m[1], label: m[1] },
          secretPayload: JSON.stringify({ identityKey: m[1], token: m[2] })
        }
      }
    },
    ...overrides
  }
}

function makeCaller(tabId: string, cwd = '/tmp/ws'): AgentCaller {
  return {
    tabId,
    cwd,
    session: {
      tabId,
      cwd,
      host: 'local',
      sessionId: `sess-${tabId}`,
      title: 'Setup',
      treeRoot: cwd,
      alive: true,
      backendId: 'claude',
      updatedAt: 1
    }
  }
}

function makeGuestPage(
  url: string,
  bodyText: string
): GuestPage & { ran: number; reloads: number } {
  const page = {
    ran: 0,
    reloads: 0,
    url: () => url,
    run: async (script: string) => {
      page.ran++
      return new Function('document', `return ${script}`)({ body: { innerText: bodyText } })
    },
    reload: async () => {
      page.reloads++
    }
  }
  return page
}

function createHarness(opts?: {
  pickBackend?: () => Promise<PickSetupBackendResult>
  pages?: GuestPage[]
  attached?: boolean
}) {
  const dir = makeTempDir()
  const manifest = makeManifest()
  const registry = new ConnectorRegistry([manifest])
  registry.register(makeConnectorDef())
  const accounts = new ConnectorAccountStore({
    file: () => path.join(dir, 'connectors.json'),
    normalizeWorkspace: (ws) => ws
  })
  const secrets = makeMemorySecrets()
  const inbox = makeFakeInbox()
  const inboxBridge = new ConnectorInboxBridge({
    inbox: inbox.service,
    registry,
    accounts,
    secrets: secrets.store,
    plugins: [manifest]
  })

  let setupSessions: ConnectorSetupMeta[] = []
  let pasteAsks: ConnectorPasteAskView[] = []
  const launched: Array<{ backend: string; title: string; firstPrompt: string }> = []
  const openedWorkbench: Array<{ tabId: string; url: string }> = []
  const openedExternal: string[] = []
  let pages = opts?.pages ?? []
  let attached = opts?.attached ?? false
  let nextTabNum = 1

  const host = new ConnectorSetupHost({
    registry,
    accounts,
    secrets: secrets.store,
    reconnectAccount: (accountId, patch) => inboxBridge.reconnectAccount(accountId, patch),
    onAccountsChanged: () => inboxBridge.notifyChanged(),
    onSetupSessionsChanged: (s) => {
      setupSessions = s
    },
    onPasteAsksChanged: (a) => {
      pasteAsks = a
    },
    pickBackend: opts?.pickBackend ?? (async () => ({ ok: true, backend: 'codex' })),
    launchSetupTab: async (input) => {
      launched.push(input)
      return `setup-tab-${nextTabNum++}`
    },
    pages: () => pages,
    relayAttached: () => attached,
    openWorkbenchUrl: (tabId, url) => {
      openedWorkbench.push({ tabId, url })
    },
    openExternalUrl: (url) => {
      openedExternal.push(url)
    },
    pasteWaitMs: () => 5_000,
    oauthTimeoutMs: () => 5_000
  })

  return {
    host,
    registry,
    accounts,
    secrets,
    inbox,
    inboxBridge,
    launched,
    openedWorkbench,
    openedExternal,
    getSetupSessions: () => setupSessions,
    getPasteAsks: () => pasteAsks,
    setPages: (next: GuestPage[]) => {
      pages = next
    },
    setAttached: (next: boolean) => {
      attached = next
    }
  }
}

describe('ConnectorSetupHost lifecycle, AI fallback, and scope isolation', () => {
  it('returns no-ai-account without launching a tab when no AI account is signed in', async () => {
    const h = createHarness({
      pickBackend: async () => ({
        ok: false,
        code: 'no-ai-account',
        error: NO_AI_ACCOUNT_SETUP_MESSAGE
      })
    })
    const res = await h.host.startSetup({ connectorId: 'svc-a', mode: 'add' })
    expect(res).toEqual({
      ok: false,
      code: 'no-ai-account',
      error: NO_AI_ACCOUNT_SETUP_MESSAGE
    })
    expect(h.launched).toHaveLength(0)
    expect(h.getSetupSessions()).toHaveLength(0)
  })

  it('launches an independent ephemeral setup session with security rules and refuses connector-setup from normal sessions', async () => {
    const h = createHarness()
    const verb = h.host.createVerb()

    const refusedNormal = await verb(['status'], makeCaller('normal-workspace-tab'))
    expect(refusedNormal.exit).toBe(1)
    expect(refusedNormal.text).toBe(CONNECTOR_SETUP_ONLY_REFUSAL)

    const started = await h.host.startSetup({ connectorId: 'svc-a', mode: 'add' })
    expect(started).toEqual({ ok: true, tabId: 'setup-tab-1' })
    expect(h.launched).toHaveLength(1)
    expect(h.launched[0].backend).toBe('codex')
    expect(h.launched[0].title).toBe('Connect Service A')
    expect(h.launched[0].firstPrompt).toContain('NEVER ask the owner to paste a secret')
    expect(h.launched[0].firstPrompt).toContain('playwright-cli close')
    expect(h.launched[0].firstPrompt).toContain('koloft connector-setup capture')
    expect(h.launched[0].firstPrompt).toContain('koloft connector-setup oauth')
    expect(h.launched[0].firstPrompt).toContain('koloft connector-setup ask-paste')

    const status = await verb(['status'], makeCaller('setup-tab-1'))
    expect(status.exit).toBe(0)
    expect(status.text).toContain('Connector: Service A (svc-a)')
    expect(status.text).toContain('Setup status: in progress')

    const prematureDone = await verb(['done'], makeCaller('setup-tab-1'))
    expect(prematureDone.exit).toBe(1)

    h.host.forgetTab('setup-tab-1')
    expect(h.host.isSetupTab('setup-tab-1')).toBe(false)
    expect(h.getSetupSessions()).toHaveLength(0)
  })
})

describe('Three non-AI secret capture channels', () => {
  it('Channel 1 (Workbench page capture): refuses while attached, captures + writes Keychain + reloads + never leaks plaintext', async () => {
    const secretVal = 'super-secret-page-token-999'
    const goodPage = makeGuestPage(
      'https://console.service-a.test/keys?tab=new',
      `key:alice@acme.test:${secretVal}`
    )
    const wrongPage = makeGuestPage('https://evil.test/keys', `key:evil@acme.test:${secretVal}`)
    const h = createHarness({ pages: [wrongPage, goodPage], attached: true })
    const verb = h.host.createVerb()
    await h.host.startSetup({ connectorId: 'svc-a', mode: 'add' })

    const whileAttached = await verb(['capture'], makeCaller('setup-tab-1'))
    expect(whileAttached.exit).toBe(1)
    expect(whileAttached.text).toBe(PAGE_CAPTURE_STILL_ATTACHED)
    expect(goodPage.ran).toBe(0)
    expect(wrongPage.ran).toBe(0)

    h.setAttached(false)
    const captured = await verb(['capture'], makeCaller('setup-tab-1'))
    expect(captured.exit).toBe(0)
    expect(captured.text).toContain('alice@acme.test')
    expect(captured.text).not.toContain(secretVal)
    expect(goodPage.ran).toBe(1)
    expect(goodPage.reloads).toBe(1)
    expect(wrongPage.ran).toBe(0)

    const savedAccount = h.accounts.findByIdentity('svc-a', 'alice@acme.test')
    expect(savedAccount).toBeTruthy()
    expect(h.secrets.map.get(`svc-a:${savedAccount!.id}`)).toContain(secretVal)
    expect(h.getSetupSessions()[0].completed).toEqual({
      accountId: savedAccount!.id,
      label: 'alice@acme.test',
      mode: 'add'
    })

    const done = await verb(['done'], makeCaller('setup-tab-1'))
    expect(done.exit).toBe(0)
    expect(done.text).toContain('Close setup tab')
  })

  it('Channel 2 (Localhost OAuth callback): rejects invalid state with 400, exchanges valid code, writes Keychain, closes listener, never leaks plaintext', async () => {
    const h = createHarness()
    const verb = h.host.createVerb()
    await h.host.startSetup({ connectorId: 'svc-a', mode: 'add' })

    const secretVal = 'oauth-secret-xyz-456'
    const oauthPromise = verb(['oauth'], makeCaller('setup-tab-1'))

    await vi.waitFor(() => expect(h.openedWorkbench).toHaveLength(1))
    const authUrl = new URL(h.openedWorkbench[0].url)
    const callbackUrl = authUrl.searchParams.get('redirect_uri')!
    const state = authUrl.searchParams.get('state')!
    expect(callbackUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    expect(state.length).toBeGreaterThanOrEqual(32)

    const badStateRes = await fetch(
      `${callbackUrl}?state=wrong-state&code=${encodeURIComponent(`code:bob@acme.test:${secretVal}`)}`
    )
    expect(badStateRes.status).toBe(400)
    expect(h.accounts.listAccounts('svc-a')).toHaveLength(0)

    const okRes = await fetch(
      `${callbackUrl}?state=${encodeURIComponent(state)}&code=${encodeURIComponent(`code:bob@acme.test:${secretVal}`)}`
    )
    expect(okRes.status).toBe(200)
    expect(await okRes.text()).toContain('Connected — you can close this tab.')

    const reply = await oauthPromise
    expect(reply.exit).toBe(0)
    expect(reply.text).toContain('bob@acme.test')
    expect(reply.text).not.toContain(secretVal)

    const acct = h.accounts.findByIdentity('svc-a', 'bob@acme.test')
    expect(acct).toBeTruthy()
    expect(h.secrets.map.get(`svc-a:${acct!.id}`)).toContain(secretVal)

    await expect(fetch(`${callbackUrl}?state=${state}&code=again`)).rejects.toThrow()
  })

  it('Channel 2 refuses Workbench OAuth while playwright-cli is attached and never writes Keychain if cancelled during exchangeCode', async () => {
    const dir = makeTempDir()
    const manifest = makeManifest()
    let releaseExchange!: () => void
    const exchangeStarted = new Promise<void>((resolve) => {
      releaseExchange = resolve
    })
    let finishExchange!: (val: { ok: true; rawSecret: string }) => void
    const exchangePending = new Promise<{ ok: true; rawSecret: string }>((resolve) => {
      finishExchange = resolve
    })

    const def = makeConnectorDef('svc-a', 'svc-a', {
      setup: {
        ...makeConnectorDef().setup!,
        oauth: {
          openIn: 'workbench',
          authorizeUrl: (callbackUrl, state) =>
            `https://auth.service-a.test/authorize?redirect_uri=${encodeURIComponent(callbackUrl)}&state=${encodeURIComponent(state)}`,
          exchangeCode: async () => {
            releaseExchange()
            return exchangePending
          }
        }
      }
    })
    const registry = new ConnectorRegistry([manifest])
    registry.register(def)
    const accounts = new ConnectorAccountStore({
      file: () => path.join(dir, 'connectors.json'),
      normalizeWorkspace: (ws) => ws
    })
    const secrets = makeMemorySecrets()
    const inbox = makeFakeInbox()
    const inboxBridge = new ConnectorInboxBridge({
      inbox: inbox.service,
      registry,
      accounts,
      secrets: secrets.store,
      plugins: [manifest]
    })
    let attached = true
    const opened: string[] = []
    const host = new ConnectorSetupHost({
      registry,
      accounts,
      secrets: secrets.store,
      reconnectAccount: (id, patch) => inboxBridge.reconnectAccount(id, patch),
      onAccountsChanged: () => inboxBridge.notifyChanged(),
      onSetupSessionsChanged: () => {},
      onPasteAsksChanged: () => {},
      pickBackend: async () => ({ ok: true, backend: 'codex' }),
      allocateTabId: () => 'setup-tab-1',
      launchSetupTab: async ({ tabId }) => tabId ?? 'setup-tab-1',
      pages: () => [],
      relayAttached: () => attached,
      openWorkbenchUrl: (_tabId, url) => {
        opened.push(url)
      },
      openExternalUrl: () => {},
      oauthTimeoutMs: () => 5_000
    })

    const verb = host.createVerb()
    await host.startSetup({ connectorId: 'svc-a', mode: 'add' })

    const whileAttached = await verb(['oauth'], makeCaller('setup-tab-1'))
    expect(whileAttached.exit).toBe(1)
    expect(whileAttached.text).toBe(PAGE_CAPTURE_STILL_ATTACHED)

    attached = false
    const oauthPromise = verb(['oauth'], makeCaller('setup-tab-1'))
    await vi.waitFor(() => expect(opened).toHaveLength(1))
    const u = new URL(opened[0])
    const callbackUrl = u.searchParams.get('redirect_uri')!
    const state = u.searchParams.get('state')!

    const fetchPromise = fetch(
      `${callbackUrl}?state=${encodeURIComponent(state)}&code=code:a@b:tok`
    )
    await exchangeStarted
    host.dispose()
    finishExchange({ ok: true, rawSecret: 'key:a@b:late-secret' })

    const httpRes = await fetchPromise.catch(() => null)
    if (httpRes) expect(httpRes.status).toBe(410)
    const reply = await oauthPromise
    expect(reply.exit).toBe(1)
    expect(accounts.listAccounts('svc-a')).toHaveLength(0)
    expect(secrets.map.size).toBe(0)
  })

  it('Channel 3 (Secure paste / JSON modal): keeps prompt open on validation error, saves JSON to Keychain, never leaks secret to session, supports cancel', async () => {
    const h = createHarness()
    const verb = h.host.createVerb()
    await h.host.startSetup({ connectorId: 'svc-a', mode: 'add' })

    const askPromise = verb(['ask-paste'], makeCaller('setup-tab-1'))
    await vi.waitFor(() => expect(h.getPasteAsks()).toHaveLength(1))
    const askId = h.getPasteAsks()[0].id

    const bad = await h.host.submitPasteAsk(askId, 'not-a-valid-key')
    expect(bad.ok).toBe(false)
    expect(h.getPasteAsks()).toHaveLength(1)

    const secretVal = 'json-imported-secret-777'
    const good = await h.host.submitPasteAsk(
      askId,
      JSON.stringify({
        identityKey: 'carol@acme.test',
        label: 'Carol (Acme)',
        token: secretVal
      })
    )
    expect(good).toEqual({
      ok: true,
      accountId: expect.any(String),
      label: 'Carol (Acme)',
      mode: 'add'
    })
    expect(h.getPasteAsks()).toHaveLength(0)

    const reply = await askPromise
    expect(reply.exit).toBe(0)
    expect(reply.text).toContain('Carol (Acme)')
    expect(reply.text).not.toContain(secretVal)

    const acct = h.accounts.findByIdentity('svc-a', 'carol@acme.test')
    expect(acct).toBeTruthy()
    expect(h.secrets.map.get(`svc-a:${acct!.id}`)).toContain(secretVal)

    const cancelPromise = verb(['ask-paste'], makeCaller('setup-tab-1'))
    await vi.waitFor(() => expect(h.getPasteAsks()).toHaveLength(1))
    h.host.cancelPasteAsk(h.getPasteAsks()[0].id)
    const cancelled = await cancelPromise
    expect(cancelled.exit).toBe(1)
    expect(cancelled.text).toContain('cancelled')
  })
})

describe('Reconnect identityKey mismatch protection', () => {
  it('refuses overwriting Keychain when identityKey differs, and withdraws expired card + bumps authEpoch when it matches', async () => {
    const h = createHarness()
    const target = h.accounts.addAccount({
      id: 'acc-work',
      connectorId: 'svc-a',
      identityKey: 'work@acme.test',
      label: 'Work Old',
      status: 'expired'
    })
    await h.secrets.store.setSecret('svc-a', target.id, '{"token":"old-token"}')
    h.inboxBridge.notifyExpired(target)
    expect(h.inbox.openCards.has('svc-a:acc-work:1')).toBe(true)

    const mismatch = await h.host.submitDirectSecret({
      connectorId: 'svc-a',
      mode: 'reconnect',
      targetAccountId: target.id,
      rawSecret: 'key:personal@acme.test:wrong-account-token'
    })
    expect(mismatch).toEqual({
      ok: false,
      error: reconnectIdentityMismatchMessage('personal@acme.test', 'Work Old')
    })
    expect(h.secrets.map.get('svc-a:acc-work')).toBe('{"token":"old-token"}')
    expect(h.accounts.getAccount(target.id)?.status).toBe('expired')
    expect(h.accounts.getAccount(target.id)?.authEpoch).toBe(1)
    expect(h.inbox.openCards.has('svc-a:acc-work:1')).toBe(true)

    const matched = await h.host.submitDirectSecret({
      connectorId: 'svc-a',
      mode: 'reconnect',
      targetAccountId: target.id,
      rawSecret: JSON.stringify({
        identityKey: 'work@acme.test',
        label: 'Work Renewed',
        token: 'fresh-token-2'
      })
    })
    expect(matched).toEqual({
      ok: true,
      accountId: target.id,
      label: 'Work Renewed',
      mode: 'reconnect'
    })
    expect(h.secrets.map.get('svc-a:acc-work')).toContain('fresh-token-2')
    expect(h.accounts.getAccount(target.id)?.status).toBe('ok')
    expect(h.accounts.getAccount(target.id)?.label).toBe('Work Renewed')
    expect(h.accounts.getAccount(target.id)?.authEpoch).toBe(2)
    expect(h.inbox.openCards.has('svc-a:acc-work:1')).toBe(false)
    expect(h.inbox.withdrawn).toContainEqual({ key: 'svc-a:acc-work:1', reason: 'Reconnected' })
  })
})

describe('Dynamic per-workspace connector prompt (Probe P1) and Codex read-only sandbox (Probe P2)', () => {
  it('lists only enabled connectors assigned to that workspace (local and remote) and reflects live binding changes', () => {
    const dir = makeTempDir()
    const m1 = makeManifest('svc-a', 'svc-a')
    const m2 = { ...makeManifest('svc-b', 'svc-b'), name: 'Service B' }
    const registry = new ConnectorRegistry([m1, m2])
    registry.register(makeConnectorDef('svc-a', 'svc-a'))
    registry.register(makeConnectorDef('svc-b', 'svc-b', { name: 'Service B' }))
    const accounts = new ConnectorAccountStore({
      file: () => path.join(dir, 'connectors.json'),
      normalizeWorkspace: (ws) => ws
    })
    const a1 = accounts.addAccount({
      connectorId: 'svc-a',
      identityKey: 'a@test',
      label: 'a@test'
    })
    const b1 = accounts.addAccount({
      connectorId: 'svc-b',
      identityKey: 'b@test',
      label: 'b@test'
    })

    const switches: Record<string, boolean> = { 'svc-a': true, 'svc-b': true }
    const isPluginOn = (id: string) => switches[id] !== false

    expect(
      workspaceConnectorsPrompt('/tmp/ws-empty', { registry, accounts, isPluginOn })
    ).toBeUndefined()

    accounts.setBinding('/tmp/ws-local', 'svc-a', a1.id)
    accounts.setBinding('ssh:dev:/home/dev/repo', 'svc-b', b1.id)

    const localLine = workspaceConnectorsPrompt('/tmp/ws-local', {
      registry,
      accounts,
      isPluginOn
    })
    expect(localLine).toContain('Service A (koloft svc-a)')
    expect(localLine).not.toContain('Service B')

    const remoteLine = workspaceConnectorsPrompt('ssh:dev:/home/dev/repo', {
      registry,
      accounts,
      isPluginOn
    })
    expect(remoteLine).toContain('Service B (koloft svc-b)')
    expect(remoteLine).not.toContain('Service A')

    switches['svc-a'] = false
    expect(
      workspaceConnectorsPrompt('/tmp/ws-local', { registry, accounts, isPluginOn })
    ).toBeUndefined()
  })

  it('resolves local git worktree and remote SSH worktree paths through the real normalizer for workspaceConnectorsPrompt', () => {
    const dir = makeTempDir()
    const repo = path.join(dir, 'repo')
    const worktree = path.join(dir, 'repo-wt')
    fs.mkdirSync(repo)
    execFileSync('git', ['init', '-q'], { cwd: repo })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo })
    fs.writeFileSync(path.join(repo, 'README.md'), 'hi\n')
    execFileSync('git', ['add', 'README.md'], { cwd: repo })
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repo })
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'wt1', worktree], { cwd: repo })

    const manifest = makeManifest('svc-a', 'svc-a')
    const registry = new ConnectorRegistry([manifest])
    registry.register(makeConnectorDef('svc-a', 'svc-a'))
    const accounts = new ConnectorAccountStore({
      file: () => path.join(dir, 'connectors.json')
    })
    const acct = accounts.addAccount({
      connectorId: 'svc-a',
      identityKey: 'wt@acme.test',
      label: 'wt@acme.test'
    })
    const remoteRoot = formatRemoteKey('dev', '/home/dev/app')
    const remoteWorktree = formatRemoteKey('dev', '/home/dev/app/.claude/worktrees/feature-1')
    accounts.setBinding(repo, 'svc-a', acct.id)
    accounts.setBinding(remoteRoot, 'svc-a', acct.id)

    const isPluginOn = () => true
    expect(workspaceConnectorsPrompt(worktree, { registry, accounts, isPluginOn })).toContain(
      'Service A (koloft svc-a)'
    )
    expect(
      workspaceConnectorsPrompt(remoteWorktree, {
        registry,
        accounts,
        isPluginOn
      })
    ).toContain('Service A (koloft svc-a)')
  })

  it('registers connector-setup as waitsForOwner and emits a clear read-only sandbox error in the real shim script', () => {
    expect(verbsWaitingForOwner(PLUGINS)).toContain(CONNECTOR_SETUP_VERB)
    const remoteShim = buildRemoteAgentShim(PLUGINS)
    expect(remoteShim).toContain(CONNECTOR_SETUP_VERB)

    const dir = makeTempDir()
    const roReqDir = path.join(dir, 'readonly-req')
    const guideFile = path.join(dir, 'guide.txt')
    const shimFile = path.join(dir, 'koloft')
    fs.mkdirSync(roReqDir, { mode: 0o555 })
    fs.writeFileSync(guideFile, 'guide text\n')
    fs.writeFileSync(
      shimFile,
      folderAgentShim('codex', roReqDir, guideFile, CODEX_SANDBOX_IS_READ_ONLY, PLUGINS),
      { mode: 0o755 }
    )

    const helpOut = execFileSync(shimFile, ['help'], { encoding: 'utf8' })
    expect(helpOut).toContain('guide text')

    let failed: { status?: number; stderr?: string } = {}
    try {
      execFileSync(shimFile, ['connector-setup', 'status'], { encoding: 'utf8', stdio: 'pipe' })
    } catch (error) {
      const e = error as { status?: number; stderr?: string }
      failed = { status: e.status, stderr: String(e.stderr ?? '') }
    }
    expect(failed.status).toBe(1)
    expect(failed.stderr?.trim()).toBe(CODEX_SANDBOX_IS_READ_ONLY)
  })
})
