import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentCaller } from '@core/command'
import {
  CONNECTOR_ERROR_MAX_CHARS,
  CONNECTOR_SECRET_MAX_BYTES,
  CONNECTOR_SECRET_TOO_LARGE,
  CONNECTOR_SETUP_ONLY_REFUSAL,
  CONNECTOR_SETUP_VERB,
  NO_AI_ACCOUNT_SETUP_MESSAGE,
  PAGE_CAPTURE_STILL_ATTACHED,
  reconnectIdentityMismatchMessage,
  type ConnectorDefinition,
  type ConnectorOAuthCaptureSpec,
  type ConnectorPasteAskView,
  type ConnectorSetupMeta,
  type GuestPage
} from '@core/connector'
import { PLUGIN_FORMAT_VERSION, type PluginManifest } from '@core/plugin'
import { PLUGINS } from '@plugins/list'
import type { InboxCardInput, InboxState } from '@shared/inbox'
import { formatRemoteKey } from '@shared/remoteKey'
import type { BackendAvailability, BackendId } from '@shared/types'
import {
  ConnectorAccountStore,
  ConnectorInboxBridge,
  ConnectorRegistry,
  ConnectorSecretStore,
  ConnectorSetupHost,
  OAUTH_EXCHANGE_TIMED_OUT,
  pickSetupBackend,
  startOAuthCallbackCapture,
  workspaceConnectorsPrompt,
  type ConnectorInboxService,
  type ConnectorSecretBackend,
  type PickSetupBackendInput,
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
} {
  const map = new Map<string, string>()
  const backend: ConnectorSecretBackend = {
    async read(connectorId, accountId) {
      return map.get(`${connectorId}:${accountId}`) ?? null
    },
    async write(connectorId, accountId, payloadJson) {
      map.set(`${connectorId}:${accountId}`, payloadJson)
      return true
    },
    async remove(connectorId, accountId) {
      map.delete(`${connectorId}:${accountId}`)
      return true
    }
  }
  return { store: new ConnectorSecretStore(backend), map }
}

function makeFakeInbox(): {
  service: ConnectorInboxService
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
  return { service, withdrawn, openCards }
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

function workbenchOAuth(
  exchangeCode: ConnectorOAuthCaptureSpec['exchangeCode'] = async (code) => {
    if (!code.startsWith('code:')) return { ok: false, error: 'Bad OAuth code.' }
    const [, identityKey, token] = code.split(':')
    return { ok: true, rawSecret: `key:${identityKey}:${token}` }
  },
  more: Partial<ConnectorOAuthCaptureSpec> = {}
): ConnectorOAuthCaptureSpec {
  return {
    openIn: 'workbench',
    authorizeUrl: (callbackUrl, state) =>
      `https://auth.service-a.test/authorize?redirect_uri=${encodeURIComponent(callbackUrl)}&state=${encodeURIComponent(state)}`,
    exchangeCode,
    ...more
  }
}

function makeConnectorDef(
  id = 'svc-a',
  verb = 'svc-a',
  overrides: Partial<ConnectorDefinition> = {},
  oauth: ConnectorOAuthCaptureSpec = workbenchOAuth()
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
      oauth,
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
  def?: ConnectorDefinition
  pickBackend?: () => Promise<PickSetupBackendResult>
  launch?: (tabId: string) => Promise<string | null>
  pages?: GuestPage[]
  attached?: boolean
  oauthTimeoutMs?: number
}) {
  const dir = makeTempDir()
  const def = opts?.def ?? makeConnectorDef()
  const manifest = makeManifest(def.id, def.verb)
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

  let setupSessions: ConnectorSetupMeta[] = []
  let pasteAsks: ConnectorPasteAskView[] = []
  const launched: Array<{ backend: string; title: string; firstPrompt: string }> = []
  const openedWorkbench: string[] = []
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
    allocateTabId: () => `setup-tab-${nextTabNum++}`,
    launchSetupTab: async (input) => {
      launched.push(input)
      return opts?.launch ? opts.launch(input.tabId) : input.tabId
    },
    pages: () => opts?.pages ?? [],
    relayAttached: () => attached,
    openWorkbenchUrl: (_tabId, url) => {
      openedWorkbench.push(url)
    },
    openExternalUrl: () => {},
    pasteWaitMs: () => 5_000,
    oauthTimeoutMs: () => opts?.oauthTimeoutMs
  })

  return {
    host,
    verb: host.createVerb(),
    accounts,
    secrets,
    inbox,
    inboxBridge,
    launched,
    openedWorkbench,
    setupSessions: () => setupSessions,
    pasteAsks: () => pasteAsks,
    setAttached: (next: boolean) => {
      attached = next
    }
  }
}

async function startedHarness(
  opts?: Parameters<typeof createHarness>[0]
): Promise<ReturnType<typeof createHarness>> {
  const h = createHarness(opts)
  await h.host.startSetup({ connectorId: 'svc-a', mode: 'add' })
  return h
}

async function waitForPasteAsk(h: ReturnType<typeof createHarness>): Promise<string> {
  await vi.waitFor(() => expect(h.pasteAsks()).toHaveLength(1))
  return h.pasteAsks()[0].id
}

async function callbackFrom(h: ReturnType<typeof createHarness>): Promise<{
  callbackUrl: string
  state: string
}> {
  await vi.waitFor(() => expect(h.openedWorkbench).toHaveLength(1))
  const authUrl = new URL(h.openedWorkbench[0])
  return {
    callbackUrl: authUrl.searchParams.get('redirect_uri')!,
    state: authUrl.searchParams.get('state')!
  }
}

describe('starting a guided setup', () => {
  it('with no AI account signed in, starts no tab and says to sign in or paste a key', async () => {
    const h = createHarness({
      pickBackend: async () => ({
        ok: false,
        code: 'no-ai-account',
        error: NO_AI_ACCOUNT_SETUP_MESSAGE
      })
    })
    const res = await h.host.startSetup({ connectorId: 'svc-a', mode: 'add' })
    expect(res).toEqual({ ok: false, code: 'no-ai-account', error: NO_AI_ACCOUNT_SETUP_MESSAGE })
    expect(h.launched).toHaveLength(0)
    expect(h.setupSessions()).toHaveLength(0)
  })

  it('opens a tab on the picked agent whose first prompt carries the safety rules and the setup commands', async () => {
    const h = createHarness()
    const started = await h.host.startSetup({ connectorId: 'svc-a', mode: 'add' })
    expect(started).toEqual({ ok: true, tabId: 'setup-tab-1' })
    expect(h.launched).toHaveLength(1)
    expect(h.launched[0].backend).toBe('codex')
    expect(h.launched[0].title).toBe('Connect Service A')
    for (const words of [
      'NEVER ask the owner to paste a secret',
      'playwright-cli close',
      'koloft connector-setup capture',
      'koloft connector-setup oauth',
      'koloft connector-setup ask-paste'
    ])
      expect(h.launched[0].firstPrompt).toContain(words)
  })

  it('counts the tab as a setup tab before it starts, so a command it runs at once is not refused', async () => {
    let statusDuringLaunch = ''
    const h = createHarness({
      launch: async (tabId) => {
        statusDuringLaunch = (await h.verb(['status'], makeCaller(tabId))).text
        return tabId
      }
    })
    await h.host.startSetup({ connectorId: 'svc-a', mode: 'add' })
    expect(statusDuringLaunch).toContain('Setup status: in progress')
  })

  it('forgets the tab when it could not start', async () => {
    const h = createHarness({ launch: async () => null })
    const res = await h.host.startSetup({ connectorId: 'svc-a', mode: 'add' })
    expect(res.ok).toBe(false)
    expect(h.setupSessions()).toEqual([])
  })
})

describe('who may run connector-setup', () => {
  it('refuses it in an ordinary session', async () => {
    const h = await startedHarness()
    const reply = await h.verb(['status'], makeCaller('normal-workspace-tab'))
    expect(reply.exit).toBe(1)
    expect(reply.text).toBe(CONNECTOR_SETUP_ONLY_REFUSAL)
  })

  it('answers status in the setup tab, and done only once a credential is saved', async () => {
    const h = await startedHarness()
    const status = await h.verb(['status'], makeCaller('setup-tab-1'))
    expect(status.exit).toBe(0)
    expect(status.text).toContain('Connector: Service A (svc-a)')
    expect((await h.verb(['done'], makeCaller('setup-tab-1'))).exit).toBe(1)
  })
})

describe('a setup tab across a restart, a sleep and a close', () => {
  it('keeps the setup when its agent restarts or sleeps, and follows the tab to its new id', async () => {
    const h = await startedHarness()
    h.host.tabEnded('setup-tab-1', true)
    expect(h.host.isSetupTab('setup-tab-1')).toBe(true)

    h.host.tabMoved('setup-tab-1', 'setup-tab-9')
    expect(h.host.isSetupTab('setup-tab-1')).toBe(false)
    expect(h.setupSessions().map((s) => s.tabId)).toEqual(['setup-tab-9'])
    expect((await h.verb(['status'], makeCaller('setup-tab-9'))).exit).toBe(0)
  })

  it('ends a paste prompt that was waiting when the agent restarted, since nobody waits for it', async () => {
    const h = await startedHarness()
    const asked = h.verb(['ask-paste'], makeCaller('setup-tab-1'))
    await waitForPasteAsk(h)
    h.host.tabEnded('setup-tab-1', true)
    expect((await asked).exit).toBe(1)
    expect(h.pasteAsks()).toEqual([])
  })

  it('forgets the setup once the tab is closed for good', async () => {
    const h = await startedHarness()
    h.host.tabEnded('setup-tab-1', false)
    expect(h.host.isSetupTab('setup-tab-1')).toBe(false)
    expect(h.setupSessions()).toEqual([])
  })
})

describe('channel 1: the key read straight from a Workbench page', () => {
  const SECRET = 'super-secret-page-token-999'

  it('refuses while playwright-cli is still attached, and runs nothing on the page', async () => {
    const page = makeGuestPage(
      'https://console.service-a.test/keys',
      `key:alice@acme.test:${SECRET}`
    )
    const h = await startedHarness({ pages: [page], attached: true })
    const reply = await h.verb(['capture'], makeCaller('setup-tab-1'))
    expect(reply.text).toBe(PAGE_CAPTURE_STILL_ATTACHED)
    expect(page.ran).toBe(0)
  })

  it('saves the key in the Keychain, tells the session only the account, and touches no other page', async () => {
    const good = makeGuestPage(
      'https://console.service-a.test/keys?tab=new',
      `key:alice@acme.test:${SECRET}`
    )
    const other = makeGuestPage('https://evil.test/keys', `key:evil@acme.test:${SECRET}`)
    const h = await startedHarness({ pages: [other, good] })
    const reply = await h.verb(['capture'], makeCaller('setup-tab-1'))
    expect(reply.exit).toBe(0)
    expect(reply.text).toContain('alice@acme.test')
    expect(reply.text).not.toContain(SECRET)
    expect(other.ran).toBe(0)
    const saved = h.accounts.findByIdentity('svc-a', 'alice@acme.test')!
    expect(h.secrets.map.get(`svc-a:${saved.id}`)).toContain(SECRET)
    expect(h.setupSessions()[0].completed).toEqual({
      accountId: saved.id,
      label: 'alice@acme.test',
      mode: 'add'
    })
  })

  it('reloads the page before the key is checked and saved, so it is off screen while that runs', async () => {
    const page = makeGuestPage(
      'https://console.service-a.test/keys',
      `key:alice@acme.test:${SECRET}`
    )
    const base = makeConnectorDef()
    let reloadsWhenChecked = -1
    const def = makeConnectorDef('svc-a', 'svc-a', {
      setup: {
        ...base.setup!,
        verifyIdentity: async (raw) => {
          reloadsWhenChecked = page.reloads
          return base.setup!.verifyIdentity(raw)
        }
      }
    })
    const h = await startedHarness({ def, pages: [page] })
    await h.verb(['capture'], makeCaller('setup-tab-1'))
    expect(reloadsWhenChecked).toBe(1)
  })
})

describe('channel 2: a one-time localhost callback', () => {
  const SECRET = 'oauth-secret-xyz-456'
  const codeFor = (who: string): string => encodeURIComponent(`code:${who}:${SECRET}`)

  it('answers 400 to a callback with the wrong state and saves nothing', async () => {
    const h = await startedHarness()
    const run = h.verb(['oauth'], makeCaller('setup-tab-1'))
    const { callbackUrl, state } = await callbackFrom(h)
    expect(callbackUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    expect(state.length).toBeGreaterThanOrEqual(32)
    const res = await fetch(`${callbackUrl}?state=wrong-state&code=${codeFor('bob@acme.test')}`)
    expect(res.status).toBe(400)
    expect(h.accounts.listAccounts('svc-a')).toHaveLength(0)
    h.host.forgetTab('setup-tab-1')
    await run
  })

  it('exchanges the code, saves the key, tells the session only the account, and stops listening', async () => {
    const h = await startedHarness()
    const run = h.verb(['oauth'], makeCaller('setup-tab-1'))
    const { callbackUrl, state } = await callbackFrom(h)
    const res = await fetch(`${callbackUrl}?state=${state}&code=${codeFor('bob@acme.test')}`)
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('Connected — you can close this tab.')
    const reply = await run
    expect(reply.exit).toBe(0)
    expect(reply.text).toContain('bob@acme.test')
    expect(reply.text).not.toContain(SECRET)
    const acct = h.accounts.findByIdentity('svc-a', 'bob@acme.test')!
    expect(h.secrets.map.get(`svc-a:${acct.id}`)).toContain(SECRET)
    await expect(fetch(`${callbackUrl}?state=${state}&code=again`)).rejects.toThrow()
  })

  it('refuses a Workbench sign-in while playwright-cli is attached', async () => {
    const h = await startedHarness({ attached: true })
    const reply = await h.verb(['oauth'], makeCaller('setup-tab-1'))
    expect(reply.text).toBe(PAGE_CAPTURE_STILL_ATTACHED)
    expect(h.openedWorkbench).toHaveLength(0)
  })

  it('saves nothing when the tab closes while the code is being exchanged', async () => {
    let exchangeStarted!: () => void
    const started = new Promise<void>((resolve) => (exchangeStarted = resolve))
    let finishExchange!: (v: { ok: true; rawSecret: string }) => void
    const def = makeConnectorDef(
      'svc-a',
      'svc-a',
      {},
      workbenchOAuth(async () => {
        exchangeStarted()
        return new Promise((resolve) => (finishExchange = resolve))
      })
    )
    const h = await startedHarness({ def })
    const run = h.verb(['oauth'], makeCaller('setup-tab-1'))
    const { callbackUrl, state } = await callbackFrom(h)
    const callback = fetch(`${callbackUrl}?state=${state}&code=code:a@b:tok`).catch(() => null)
    await started
    h.host.dispose()
    finishExchange({ ok: true, rawSecret: 'key:a@b:late-secret' })
    await callback
    expect((await run).exit).toBe(1)
    expect(h.accounts.listAccounts('svc-a')).toHaveLength(0)
    expect(h.secrets.map.size).toBe(0)
  })

  it('waits as long as the connector asks when Koloft sets no wait of its own', async () => {
    const def = makeConnectorDef('svc-a', 'svc-a', {}, workbenchOAuth(undefined, { timeoutMs: 50 }))
    const h = await startedHarness({ def })
    const reply = await h.verb(['oauth'], makeCaller('setup-tab-1'))
    expect(reply.exit).toBe(1)
    expect(reply.text).toContain('Timed out waiting for the authorization callback')
  })

  it('gives up and closes the port when exchanging the code hangs', async () => {
    const run = await startOAuthCallbackCapture({
      spec: workbenchOAuth(() => new Promise(() => {})),
      openUrl: () => {},
      saveRawSecret: async () => ({ ok: false, error: 'not reached' }),
      exchangeTimeoutMs: 50
    })
    const callback = fetch(`${run.callbackUrl}?state=${run.state}&code=code:a@b:tok`).catch(
      () => null
    )
    expect(await run.promise).toEqual({ ok: false, error: OAUTH_EXCHANGE_TIMED_OUT })
    await callback
    await expect(fetch(`${run.callbackUrl}?state=${run.state}&code=x`)).rejects.toThrow()
  })

  it("cuts a connector's or the provider's error text to one short line before it reaches the session or the page", async () => {
    const long = `line one\n${'x'.repeat(CONNECTOR_ERROR_MAX_CHARS * 2)}`
    const def = makeConnectorDef(
      'svc-a',
      'svc-a',
      {},
      workbenchOAuth(async () => ({ ok: false, error: long }))
    )
    const h = await startedHarness({ def })
    const run = h.verb(['oauth'], makeCaller('setup-tab-1'))
    const { callbackUrl, state } = await callbackFrom(h)
    await fetch(`${callbackUrl}?state=${state}&code=code:a@b:tok`)
    const reply = await run
    expect(reply.text).not.toContain('\n')
    expect(reply.text.length).toBeLessThanOrEqual(CONNECTOR_ERROR_MAX_CHARS + 'koloft: '.length)
  })
})

describe('channel 3: the secure paste and .json import dialog', () => {
  it('keeps the prompt open after a key that does not check out', async () => {
    const h = await startedHarness()
    const asked = h.verb(['ask-paste'], makeCaller('setup-tab-1'))
    const askId = await waitForPasteAsk(h)
    expect((await h.host.submitPasteAsk(askId, 'not-a-valid-key')).ok).toBe(false)
    expect(h.pasteAsks()).toHaveLength(1)
    h.host.cancelPasteAsk(askId)
    await asked
  })

  it('saves an imported .json credential and tells the session only the account', async () => {
    const secret = 'json-imported-secret-777'
    const h = await startedHarness()
    const asked = h.verb(['ask-paste'], makeCaller('setup-tab-1'))
    const askId = await waitForPasteAsk(h)
    const good = await h.host.submitPasteAsk(
      askId,
      JSON.stringify({ identityKey: 'carol@acme.test', label: 'Carol (Acme)', token: secret })
    )
    expect(good).toEqual({
      ok: true,
      accountId: expect.any(String),
      label: 'Carol (Acme)',
      mode: 'add'
    })
    const reply = await asked
    expect(reply.exit).toBe(0)
    expect(reply.text).toContain('Carol (Acme)')
    expect(reply.text).not.toContain(secret)
    const acct = h.accounts.findByIdentity('svc-a', 'carol@acme.test')!
    expect(h.secrets.map.get(`svc-a:${acct.id}`)).toContain(secret)
  })

  it('tells the session the owner cancelled', async () => {
    const h = await startedHarness()
    const asked = h.verb(['ask-paste'], makeCaller('setup-tab-1'))
    h.host.cancelPasteAsk(await waitForPasteAsk(h))
    const reply = await asked
    expect(reply.exit).toBe(1)
    expect(reply.text).toContain('cancelled')
  })

  it('refuses a credential over the size limit before the connector sees it', async () => {
    const base = makeConnectorDef()
    const verify = vi.fn(base.setup!.verifyIdentity)
    const def = makeConnectorDef('svc-a', 'svc-a', {
      setup: { ...base.setup!, verifyIdentity: verify }
    })
    const h = createHarness({ def })
    const res = await h.host.completeSecretCapture({
      connectorId: 'svc-a',
      mode: 'add',
      rawSecret: 'x'.repeat(CONNECTOR_SECRET_MAX_BYTES + 1)
    })
    expect(res).toEqual({ ok: false, error: CONNECTOR_SECRET_TOO_LARGE })
    expect(verify).not.toHaveBeenCalled()
  })
})

describe('reconnecting an account', () => {
  async function expiredWorkAccount() {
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
    return { h, target }
  }

  it('refuses a key of another account and leaves the old key, the status and the expired card as they were', async () => {
    const { h, target } = await expiredWorkAccount()
    const res = await h.host.completeSecretCapture({
      connectorId: 'svc-a',
      mode: 'reconnect',
      targetAccountId: target.id,
      rawSecret: 'key:personal@acme.test:wrong-account-token'
    })
    expect(res).toEqual({
      ok: false,
      error: reconnectIdentityMismatchMessage('personal@acme.test', 'Work Old')
    })
    expect(h.secrets.map.get('svc-a:acc-work')).toBe('{"token":"old-token"}')
    expect(h.accounts.getAccount(target.id)?.status).toBe('expired')
    expect(h.accounts.getAccount(target.id)?.authEpoch).toBe(1)
    expect(h.inbox.openCards.has('svc-a:acc-work:1')).toBe(true)
  })

  it('takes a key of the same account: writes it, marks the account ok, bumps authEpoch and withdraws the expired card', async () => {
    const { h, target } = await expiredWorkAccount()
    const res = await h.host.completeSecretCapture({
      connectorId: 'svc-a',
      mode: 'reconnect',
      targetAccountId: target.id,
      rawSecret: JSON.stringify({
        identityKey: 'work@acme.test',
        label: 'Work Renewed',
        token: 'fresh-token-2'
      })
    })
    expect(res).toEqual({
      ok: true,
      accountId: target.id,
      label: 'Work Renewed',
      mode: 'reconnect'
    })
    expect(h.secrets.map.get('svc-a:acc-work')).toContain('fresh-token-2')
    const after = h.accounts.getAccount(target.id)!
    expect([after.status, after.label, after.authEpoch]).toEqual(['ok', 'Work Renewed', 2])
    expect(h.inbox.withdrawn).toContainEqual({ key: 'svc-a:acc-work:1', reason: 'Reconnected' })
  })
})

describe('picking the agent a setup tab runs on', () => {
  const ALL: BackendId[] = ['claude', 'codex', 'agy']
  const installed = (missing: BackendId[] = []): BackendAvailability[] =>
    ALL.map((id) => ({ id, available: !missing.includes(id) }))
  const input = (more: Partial<PickSetupBackendInput>): PickSetupBackendInput => ({
    backends: ALL,
    installed: installed(),
    turnedOff: () => null,
    noUsableAccount: () => null,
    notInstalledLine: (b) => `${b} is not installed on this Mac.`,
    pick: (usable) => (usable.has('claude') ? 'claude' : [...usable][0]),
    ...more
  })

  it('takes the default agent when it has an account, else the first one that does', () => {
    expect(pickSetupBackend(input({}))).toEqual({ ok: true, backend: 'claude' })
    expect(
      pickSetupBackend(input({ noUsableAccount: (b) => (b === 'claude' ? 'no account' : null) }))
    ).toEqual({ ok: true, backend: 'codex' })
  })

  it('says to sign in when agents are installed but none has an account', () => {
    expect(pickSetupBackend(input({ noUsableAccount: () => 'no account' }))).toEqual({
      ok: false,
      code: 'no-ai-account',
      error: NO_AI_ACCOUNT_SETUP_MESSAGE
    })
  })

  it('says the default agent is not installed when no agent is', () => {
    expect(pickSetupBackend(input({ installed: installed(ALL) }))).toEqual({
      ok: false,
      code: 'unavailable',
      error: 'claude is not installed on this Mac.'
    })
  })
})

describe('the line naming the connectors assigned to a workspace (probe P1)', () => {
  it('lists only enabled connectors assigned to that workspace (local and remote) and follows binding and switch changes', () => {
    const dir = makeTempDir()
    const registry = new ConnectorRegistry([
      makeManifest('svc-a', 'svc-a'),
      { ...makeManifest('svc-b', 'svc-b'), name: 'Service B' }
    ])
    registry.register(makeConnectorDef('svc-a', 'svc-a'))
    registry.register(makeConnectorDef('svc-b', 'svc-b', { name: 'Service B' }))
    const accounts = new ConnectorAccountStore({
      file: () => path.join(dir, 'connectors.json'),
      normalizeWorkspace: (ws) => ws
    })
    const a1 = accounts.addAccount({ connectorId: 'svc-a', identityKey: 'a@test', label: 'a@test' })
    const b1 = accounts.addAccount({ connectorId: 'svc-b', identityKey: 'b@test', label: 'b@test' })
    const switches: Record<string, boolean> = { 'svc-a': true, 'svc-b': true }
    const deps = { registry, accounts, isPluginOn: (id: string) => switches[id] !== false }

    expect(workspaceConnectorsPrompt('/tmp/ws-empty', deps)).toBeUndefined()
    accounts.setBinding('/tmp/ws-local', 'svc-a', a1.id)
    accounts.setBinding('ssh:dev:/home/dev/repo', 'svc-b', b1.id)
    const localLine = workspaceConnectorsPrompt('/tmp/ws-local', deps)
    expect(localLine).toContain('Service A (koloft svc-a)')
    expect(localLine).not.toContain('Service B')
    const remoteLine = workspaceConnectorsPrompt('ssh:dev:/home/dev/repo', deps)
    expect(remoteLine).toContain('Service B (koloft svc-b)')
    expect(remoteLine).not.toContain('Service A')
    switches['svc-a'] = false
    expect(workspaceConnectorsPrompt('/tmp/ws-local', deps)).toBeUndefined()
  })

  it('resolves a local git worktree and a remote worktree to their workspace through the real normalizer', () => {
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

    const registry = new ConnectorRegistry([makeManifest('svc-a', 'svc-a')])
    registry.register(makeConnectorDef('svc-a', 'svc-a'))
    const accounts = new ConnectorAccountStore({ file: () => path.join(dir, 'connectors.json') })
    const acct = accounts.addAccount({
      connectorId: 'svc-a',
      identityKey: 'wt@acme.test',
      label: 'wt@acme.test'
    })
    accounts.setBinding(repo, 'svc-a', acct.id)
    accounts.setBinding(formatRemoteKey('dev', '/home/dev/app'), 'svc-a', acct.id)
    const deps = { registry, accounts, isPluginOn: () => true }
    expect(workspaceConnectorsPrompt(worktree, deps)).toContain('Service A (koloft svc-a)')
    expect(
      workspaceConnectorsPrompt(
        formatRemoteKey('dev', '/home/dev/app/.claude/worktrees/feature-1'),
        deps
      )
    ).toContain('Service A (koloft svc-a)')
  })
})

describe('connector-setup in a read-only Codex sandbox (probe P2)', () => {
  it('waits for the owner like other connector commands and says plainly the sandbox is read-only', () => {
    expect(verbsWaitingForOwner(PLUGINS)).toContain(CONNECTOR_SETUP_VERB)
    expect(buildRemoteAgentShim(PLUGINS)).toContain(CONNECTOR_SETUP_VERB)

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
    expect(execFileSync(shimFile, ['help'], { encoding: 'utf8' })).toContain('guide text')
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
