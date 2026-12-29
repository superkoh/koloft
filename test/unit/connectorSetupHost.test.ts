import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { AgentCaller, AgentReply } from '@core/command'
import {
  CONNECTOR_ERROR_MAX_CHARS,
  CONNECTOR_SECRET_MAX_BYTES,
  CONNECTOR_SECRET_TOO_LARGE,
  CONNECTOR_SETUP_ONLY_REFUSAL,
  NO_AI_ACCOUNT_SETUP_MESSAGE,
  PAGE_CAPTURE_STILL_ATTACHED,
  reconnectIdentityMismatchMessage,
  type ConnectorDefinition,
  type ConnectorSetupSpec,
  type ConnectorVerifyResult,
  type GuestPage
} from '@core/connector'
import { PLUGIN_FORMAT_VERSION, type PluginManifest } from '@core/plugin'
import type { SessionInfo } from '@shared/types'
import { Inbox } from '../../src/plugins/inbox/main/inbox'
import {
  CONNECTOR_VERIFY_TIMEOUT_MS,
  connectorKeyAskSummary,
  ConnectorAccountStore,
  ConnectorInboxBridge,
  ConnectorRegistry,
  ConnectorSecretStore,
  ConnectorSetupHost,
  type ConnectorSecretBackend,
  type ConnectorSetupHostDeps
} from '../../src/main/connectors'
import type { PickSetupBackendResult } from '../../src/main/connectors/pickSetupBackend'

const CONNECTOR = 'chat-svc'
const NAME = 'Chat Service'
const VERB = 'chat'
const SETUP_TAB = 'tab-setup-1'
const PLAIN_TAB = 'tab-plain-1'
const SECRET = 'S3CRET-value-never-shown'
const keyFor = (identity: string, secret = SECRET): string => `key:${identity}:${secret}`
const PAGE_URL = 'https://chat.example/app/42/token'
const PASTE_WAIT_MS = 10_000

function manifest(): PluginManifest {
  return {
    formatVersion: PLUGIN_FORMAT_VERSION,
    id: CONNECTOR,
    name: NAME,
    does: `${NAME} connector`,
    mandatory: false,
    needs: [],
    kind: 'connector',
    commands: [{ verb: VERB, waitsForOwner: true }]
  }
}

let verifyImpl: (raw: string, identity?: string) => Promise<ConnectorVerifyResult>

function parseKey(raw: string): ConnectorVerifyResult {
  const m = /^key:([^:]+):(.+)$/.exec(raw)
  if (!m) return { ok: false, error: 'Not a Chat Service key.' }
  return {
    ok: true,
    identity: { identityKey: m[1], label: `${m[1]} (Chat)` },
    secretPayload: JSON.stringify({ token: m[2] })
  }
}

function definition(setup: Partial<ConnectorSetupSpec> = {}): ConnectorDefinition {
  return {
    id: CONNECTOR,
    name: NAME,
    verb: VERB,
    help: `Usage: koloft ${VERB}`,
    checkHealth: async () => 'ok',
    classify: () => ({ tier: 'read' }),
    run: async () => ({ ok: true, text: 'ok' }),
    setup: {
      steps: 'STEP-ADD: make an app',
      reconnectSteps: 'STEP-RECONNECT: reuse the app',
      verifyIdentity: (raw, identity) => verifyImpl(raw, identity),
      ...setup
    }
  }
}

function memorySecrets(): { store: ConnectorSecretStore; data: Map<string, string> } {
  const data = new Map<string, string>()
  const backend: ConnectorSecretBackend = {
    read: async (c, a) => data.get(`${c}:${a}`) ?? null,
    write: async (c, a, v) => {
      data.set(`${c}:${a}`, v)
      return true
    },
    remove: async (c, a) => {
      data.delete(`${c}:${a}`)
      return true
    }
  }
  return { store: new ConnectorSecretStore(backend), data }
}

function session(tabId: string): SessionInfo {
  return {
    tabId,
    backendId: 'claude',
    host: 'local',
    sessionId: `s-${tabId}`,
    title: 'Setup',
    cwd: '/setup',
    treeRoot: '/setup',
    alive: true,
    updatedAt: 1
  }
}

const caller = (tabId: string, stillWaiting?: () => boolean): AgentCaller => ({
  tabId,
  cwd: '/setup',
  session: session(tabId),
  ...(stillWaiting && { stillWaiting })
})

interface Launch {
  tabId: string
  backend: string
  title: string
  firstPrompt: string
}

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-setup-host-')))
  verifyImpl = async (raw) => parseKey(raw)
})

afterEach(() => {
  vi.useRealTimers()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

function world(
  opts: {
    def?: ConnectorDefinition
    pick?: PickSetupBackendResult
    pickWith?: () => Promise<PickSetupBackendResult>
    launchAs?: (reserved: string) => string | null
    pages?: GuestPage[]
    attached?: () => boolean
    deps?: Partial<ConnectorSetupHostDeps>
  } = {}
) {
  const plugins = [manifest()]
  const registry = new ConnectorRegistry(plugins)
  registry.register(opts.def ?? definition())
  const accounts = new ConnectorAccountStore({ file: () => path.join(tmpDir, 'connectors.json') })
  const { store: secrets, data } = memorySecrets()
  const secretStore = secrets
  const inbox = new Inbox({
    now: () => 1000,
    startSession: async () => ({ ok: false, why: 'unused' }),
    notifyHighCard: () => {},
    changed: () => {}
  })
  const bridge = new ConnectorInboxBridge({ inbox, registry, accounts, secrets, plugins })
  const launches: Launch[] = []
  const opened: string[] = []
  const broughtToFront: string[] = []
  const ownerIsAsked = new Map<string, string>()
  let picks = 0
  let nextReserved = 0
  const followTheAsk = (tabId: string): void => {
    const asked = host.keyAskOf(tabId)
    if (asked) ownerIsAsked.set(tabId, asked)
    else ownerIsAsked.delete(tabId)
  }
  const host: ConnectorSetupHost = new ConnectorSetupHost({
    registry,
    accounts,
    secrets,
    reconnectAccount: (id, patch) => bridge.reconnectAccount(id, patch),
    onAccountsChanged: () => bridge.notifyChanged(),
    onSetupSessionsChanged: () => {},
    onPasteAsksChanged: () => {},
    owner: { waitsOnTheOwner: followTheAsk, ownerAnswered: followTheAsk },
    pickBackend: async () => {
      picks++
      if (opts.pickWith) return opts.pickWith()
      return opts.pick ?? { ok: true, backend: 'claude' }
    },
    mayStart: async () => true,
    showTab: (tabId) => {
      broughtToFront.push(tabId)
    },
    allocateTabId: () => `reserved-${++nextReserved}`,
    launchSetupTab: async (input) => {
      launches.push(input)
      return opts.launchAs ? opts.launchAs(input.tabId) : SETUP_TAB
    },
    pages: () => opts.pages ?? [],
    relayAttached: () => opts.attached?.() ?? false,
    openWorkbenchUrl: (_tab, url) => {
      opened.push(url)
    },
    openExternalUrl: (url) => {
      opened.push(url)
    },
    ...opts.deps
  })
  const verb = host.createVerb()
  const run = (tabId: string, ...args: string[]): Promise<AgentReply> =>
    Promise.resolve(verb(args, caller(tabId)))
  return {
    host,
    registry,
    accounts,
    secrets: data,
    secretStore,
    inbox,
    bridge,
    launches,
    opened,
    broughtToFront,
    ownerIsAsked,
    picks: () => picks,
    run
  }
}

const savedTokens = (data: Map<string, string>): string[] => [...data.values()]

async function untilAsked(host: ConnectorSetupHost): Promise<string> {
  await vi.waitFor(() => expect(host.listPasteAsks()).toHaveLength(1))
  return host.listPasteAsks()[0].id
}

describe('Connect account and Reconnect open a setup tab on an agent the owner has an account for', () => {
  it('Connect account opens one setup tab on the picked agent, named for the connector, whose agent is told the safety rules, the connector’s steps and the setup commands; the tab the launch reports is the one marked as a setup tab', async () => {
    const w = world({ launchAs: () => 'tab-real' })
    const started = await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })

    expect(started).toEqual({ ok: true, tabId: 'tab-real' })
    expect(w.launches).toHaveLength(1)
    const [launch] = w.launches
    expect(launch.backend).toBe('claude')
    expect(launch.title).toContain(NAME)
    expect(launch.firstPrompt).toContain('playwright-cli close')
    expect(launch.firstPrompt).toContain('STEP-ADD')
    expect(launch.firstPrompt).not.toContain('STEP-RECONNECT')
    for (const sub of ['status', 'ask-paste', 'done'])
      expect(launch.firstPrompt).toContain(`koloft connector-setup ${sub}`)
    expect(w.host.isSetupTab('tab-real')).toBe(true)
    expect(w.host.isSetupTab(launch.tabId)).toBe(false)
    expect(w.host.listSetupSessions()).toEqual([
      { tabId: 'tab-real', connectorId: CONNECTOR, connectorName: NAME, mode: 'add' }
    ])
  })

  it('a connector that offers page capture and sign-in has those commands named to its setup agent', async () => {
    const w = world({
      def: definition({
        pageCapture: { urlPattern: /^https:\/\/chat\.example\//, script: 'x' },
        oauth: {
          authorizeUrl: () => 'https://chat.example/auth',
          exchangeCode: async () => ({ ok: false, error: 'no' })
        }
      })
    })
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    for (const sub of ['capture', 'oauth'])
      expect(w.launches[0].firstPrompt).toContain(`koloft connector-setup ${sub}`)
  })

  it('with no agent signed in, no tab opens and the owner is told to sign in or paste the key', async () => {
    const w = world({ pick: { ok: false, code: 'no-ai-account', error: 'whatever' } })
    const started = await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    expect(started).toEqual({
      ok: false,
      code: 'no-ai-account',
      error: NO_AI_ACCOUNT_SETUP_MESSAGE
    })
    expect(w.launches).toEqual([])
    expect(w.host.listSetupSessions()).toEqual([])
  })

  it('Reconnect opens a tab named for the account, and its agent is told which account and the reconnect steps', async () => {
    const w = world()
    w.accounts.addAccount({
      id: 'acc-1',
      connectorId: CONNECTOR,
      identityKey: 'alice',
      label: 'Alice at Acme',
      status: 'expired'
    })
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'reconnect', targetAccountId: 'acc-1' })
    expect(w.launches[0].title).toContain('Alice at Acme')
    expect(w.launches[0].firstPrompt).toContain('Alice at Acme')
    expect(w.launches[0].firstPrompt).toContain('STEP-RECONNECT')
    expect(w.host.listSetupSessions()[0]).toMatchObject({
      mode: 'reconnect',
      targetAccountId: 'acc-1'
    })
  })

  it('the owner is asked about skipping permission asks for the picked agent before any tab opens; calling the start off opens none, and the next Connect account asks again and starts', async () => {
    const askedFor: string[] = []
    const answers = [false, true]
    const w = world({
      pick: { ok: true, backend: 'codex' },
      deps: {
        mayStart: async (backend) => {
          askedFor.push(backend)
          return answers.shift()!
        }
      }
    })
    expect(await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })).toMatchObject({
      ok: false,
      code: 'called-off'
    })
    expect(w.launches).toEqual([])
    expect(w.host.listSetupSessions()).toEqual([])

    expect(await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })).toMatchObject({
      ok: true
    })
    expect(w.launches).toHaveLength(1)
    expect(askedFor).toEqual(['codex', 'codex'])
  })

  it('a launch that fails leaves no setup tab behind', async () => {
    const w = world({ launchAs: () => null })
    const started = await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    expect(started.ok).toBe(false)
    expect(w.host.listSetupSessions()).toEqual([])
  })
})

const KEY_PAGE = { label: 'Open the key page', url: 'https://chat.example/keys' }
const ADDRESS_AND_KEY = {
  paste: { identity: { placeholder: 'you@chat.example' }, keyPage: KEY_PAGE }
}
const checkAddressAndKey = async (raw: string, address?: string): Promise<ConnectorVerifyResult> =>
  address && raw === SECRET
    ? { ok: true, identity: { identityKey: address, label: address }, secretPayload: raw }
    : { ok: false, error: `The service refused ${address}.` }

describe('A service with no written steps connects by its form alone: an address and a key', () => {
  const noSteps = (): ConnectorDefinition => definition({ ...ADDRESS_AND_KEY, steps: undefined })

  it('no AI session is started for it, neither to connect nor to reconnect, and no agent is looked for', async () => {
    const w = world({ def: noSteps() })
    w.accounts.addAccount({ id: 'a1', connectorId: CONNECTOR, identityKey: 'a', label: 'a' })
    for (const input of [
      { connectorId: CONNECTOR, mode: 'add' },
      { connectorId: CONNECTOR, mode: 'reconnect', targetAccountId: 'a1' }
    ] as const)
      expect(await w.host.startSetup(input)).toMatchObject({ ok: false })
    expect(w.launches).toEqual([])
    expect(w.picks()).toBe(0)
    expect(w.host.listSetupSessions()).toEqual([])
  })

  it('the address and the key are checked together before anything is saved; a refusal saves nothing; Reconnect takes a new key for the same address and refuses another address', async () => {
    verifyImpl = checkAddressAndKey
    const w = world({ def: noSteps() })
    const submit = (
      identity: string,
      rawSecret = SECRET,
      targetAccountId?: string
    ): ReturnType<ConnectorSetupHost['completeSecretCapture']> =>
      w.host.completeSecretCapture({
        connectorId: CONNECTOR,
        mode: targetAccountId ? 'reconnect' : 'add',
        ...(targetAccountId && { targetAccountId }),
        identity,
        rawSecret
      })

    expect(await submit('sam@chat.example', 'wrong')).toEqual({
      ok: false,
      error: 'The service refused sam@chat.example.'
    })
    expect(w.secrets.size).toBe(0)
    expect(w.accounts.listAccounts(CONNECTOR)).toEqual([])

    const added = await submit('sam@chat.example')
    if (!added.ok) throw new Error(added.error)
    expect(w.accounts.listAccounts(CONNECTOR).map((a) => a.label)).toEqual(['sam@chat.example'])

    w.accounts.setStatus(added.accountId, 'expired')
    expect((await submit('kim@chat.example', SECRET, added.accountId)).ok).toBe(false)
    expect(w.accounts.getAccount(added.accountId)?.status).toBe('expired')
    expect(await submit('sam@chat.example', SECRET, added.accountId)).toMatchObject({ ok: true })
    expect(w.accounts.getAccount(added.accountId)?.status).toBe('ok')
    expect(w.accounts.listAccounts(CONNECTOR)).toHaveLength(1)
  })
})

describe('koloft connector-setup runs only in a setup tab', () => {
  it('any other session is refused for every subcommand, while the setup tab is answered', async () => {
    const w = world()
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    for (const sub of ['status', 'capture', 'reload', 'oauth', 'ask-paste', 'done']) {
      const reply = await w.run(PLAIN_TAB, sub)
      expect(reply.exit).not.toBe(0)
      expect(reply.text).toBe(CONNECTOR_SETUP_ONLY_REFUSAL)
    }
    expect(w.host.listPasteAsks()).toEqual([])
    const status = await w.run(SETUP_TAB, 'status')
    expect(status.exit).toBe(0)
  })
})

describe('Channel 3, ask-paste: the owner pastes the key into Koloft’s own dialog, never into the chat', () => {
  it('the ask belongs to the setup tab that asked; a right key goes to the Keychain and the agent hears only which account was saved', async () => {
    const w = world()
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    const replied = w.run(SETUP_TAB, 'ask-paste')
    const askId = await untilAsked(w.host)
    expect(w.host.listPasteAsks()[0].tabId).toBe(SETUP_TAB)

    const submitted = await w.host.submitPasteAsk(askId, keyFor('alice'))
    expect(submitted).toMatchObject({ ok: true, label: 'alice (Chat)' })
    const reply = await replied
    expect(reply.exit).toBe(0)
    expect(reply.text).toContain('alice (Chat)')
    expect(reply.text).not.toContain(SECRET)
    expect(savedTokens(w.secrets).join()).toContain(SECRET)
    expect(w.accounts.listAccounts(CONNECTOR).map((a) => a.label)).toEqual(['alice (Chat)'])
    expect(w.host.listPasteAsks()).toEqual([])
    expect(w.host.listSetupSessions()[0].completed).toMatchObject({ label: 'alice (Chat)' })
    const done = await w.run(SETUP_TAB, 'done')
    expect(done.exit).toBe(0)
    expect(done.text).not.toContain(SECRET)
  })

  it('a wrong key is refused and the dialog keeps waiting, its deadline still counted from when it opened', async () => {
    vi.useFakeTimers()
    const waitMs = 10_000
    const w = world({ deps: { pasteWaitMs: () => waitMs } })
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    let reply: AgentReply | undefined
    void w.run(SETUP_TAB, 'ask-paste').then((r) => (reply = r))
    await vi.advanceTimersByTimeAsync(0)
    const askId = w.host.listPasteAsks()[0].id

    await vi.advanceTimersByTimeAsync(waitMs - 1000)
    const wrong = await w.host.submitPasteAsk(askId, 'not a key')
    expect(wrong.ok).toBe(false)
    expect(w.host.listPasteAsks()).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(999)
    expect(reply).toBeUndefined()
    await vi.advanceTimersByTimeAsync(2)
    expect(reply?.exit).not.toBe(0)
    expect(w.host.listPasteAsks()).toEqual([])
    expect(w.secrets.size).toBe(0)
  })

  it('the box over the terminal asks for the address and names the page that gives the key when the service wants both, and the address given there is checked with the key; Reconnect has the address filled in and locked', async () => {
    verifyImpl = checkAddressAndKey
    const w = world({ def: definition(ADDRESS_AND_KEY) })
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    const replied = w.run(SETUP_TAB, 'ask-paste')
    const askId = await untilAsked(w.host)
    const [asked] = w.host.listPasteAsks()
    expect(asked.identity).toEqual({ placeholder: 'you@chat.example' })
    expect(asked.keyPage).toEqual(KEY_PAGE)
    expect(await w.host.submitPasteAsk(askId, SECRET, 'sam@chat.example')).toMatchObject({
      ok: true,
      label: 'sam@chat.example'
    })
    expect((await replied).text).toContain('sam@chat.example')

    const [account] = w.accounts.listAccounts(CONNECTOR)
    w.host.forgetTab(SETUP_TAB)
    await w.host.startSetup({
      connectorId: CONNECTOR,
      mode: 'reconnect',
      targetAccountId: account.id
    })
    const repliedAgain = w.run(SETUP_TAB, 'ask-paste')
    const again = await untilAsked(w.host)
    expect(w.host.listPasteAsks()[0].identity).toMatchObject({ locked: 'sam@chat.example' })
    expect(await w.host.submitPasteAsk(again, SECRET, 'sam@chat.example')).toMatchObject({
      ok: true
    })
    expect((await repliedAgain).exit).toBe(0)
  })

  it('the owner cancelling tells the agent, and nothing is saved', async () => {
    const w = world()
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    const replied = w.run(SETUP_TAB, 'ask-paste')
    w.host.cancelPasteAsk(await untilAsked(w.host))
    const reply = await replied
    expect(reply.exit).not.toBe(0)
    expect(reply.text).toMatch(/cancel/i)
    expect(w.secrets.size).toBe(0)
  })
})

describe('While the setup agent waits for a pasted key, its tab waits on the owner like any other ask', () => {
  it('the owner is asked, for the setup tab only, to paste the key in Koloft’s box and never send it in a reply; a wrong key keeps the ask; a saved key ends it', async () => {
    const w = world()
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    expect(w.ownerIsAsked.size).toBe(0)
    const replied = w.run(SETUP_TAB, 'ask-paste')
    const askId = await untilAsked(w.host)

    expect([...w.ownerIsAsked]).toEqual([[SETUP_TAB, connectorKeyAskSummary(NAME)]])
    expect(connectorKeyAskSummary(NAME)).not.toContain(SECRET)

    await w.host.submitPasteAsk(askId, 'not a key')
    expect(w.ownerIsAsked.get(SETUP_TAB)).toBe(connectorKeyAskSummary(NAME))

    await w.host.submitPasteAsk(askId, keyFor('alice'))
    await replied
    expect(w.ownerIsAsked.size).toBe(0)
  })

  const endings: [string, (w: ReturnType<typeof world>, askId: string) => Promise<void>][] = [
    ['the owner cancels the box', async (w, askId) => w.host.cancelPasteAsk(askId)],
    [
      'the box times out',
      async () => {
        await vi.advanceTimersByTimeAsync(PASTE_WAIT_MS + 1)
      }
    ],
    ['the setup tab is closed', async (w) => w.host.forgetTab(SETUP_TAB)],
    ['the setup agent ends', async (w) => w.host.agentEnded(SETUP_TAB)]
  ]
  it.each(endings)('the wait on the owner ends when %s', async (_name, end) => {
    vi.useFakeTimers()
    const w = world({ deps: { pasteWaitMs: () => PASTE_WAIT_MS } })
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    let reply: AgentReply | undefined
    void w.run(SETUP_TAB, 'ask-paste').then((r) => (reply = r))
    await vi.advanceTimersByTimeAsync(0)
    const askId = w.host.listPasteAsks()[0].id
    expect(w.ownerIsAsked.get(SETUP_TAB)).toBe(connectorKeyAskSummary(NAME))

    await end(w, askId)
    await vi.advanceTimersByTimeAsync(0)
    expect(reply?.exit).not.toBe(0)
    expect(w.ownerIsAsked.size).toBe(0)
  })
})

describe('Connect account again while that connector’s setup is still open brings its setup tab to the front', () => {
  const tabPerLaunch = (reserved: string): string => `tab-${reserved}`

  it('a second Connect account opens no second tab and asks for no agent: it brings the open setup tab to the front', async () => {
    const w = world({ launchAs: tabPerLaunch })
    const first = await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    expect(first.ok && first.tabId).toBeTruthy()
    const firstTab = first.ok ? first.tabId : ''
    expect(w.broughtToFront).toEqual([])

    const again = await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    expect(again).toEqual({ ok: true, tabId: firstTab })
    expect(w.launches).toHaveLength(1)
    expect(w.picks()).toBe(1)
    expect(w.broughtToFront).toEqual([firstTab])
    expect(w.host.listSetupSessions()).toHaveLength(1)
  })

  it('Reconnect again for the same account brings its tab to the front; Reconnect for another account, or Connect account, opens a tab of its own', async () => {
    const w = world({ launchAs: tabPerLaunch })
    for (const [id, who] of [
      ['acc-1', 'alice'],
      ['acc-2', 'bob']
    ])
      w.accounts.addAccount({
        id,
        connectorId: CONNECTOR,
        identityKey: who,
        label: who,
        status: 'expired'
      })
    const alice = await w.host.startSetup({
      connectorId: CONNECTOR,
      mode: 'reconnect',
      targetAccountId: 'acc-1'
    })
    const aliceAgain = await w.host.startSetup({
      connectorId: CONNECTOR,
      mode: 'reconnect',
      targetAccountId: 'acc-1'
    })
    expect(aliceAgain).toEqual(alice)
    expect(w.launches).toHaveLength(1)
    expect(w.broughtToFront).toEqual([alice.ok && alice.tabId])

    const bob = await w.host.startSetup({
      connectorId: CONNECTOR,
      mode: 'reconnect',
      targetAccountId: 'acc-2'
    })
    const added = await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    expect(w.launches).toHaveLength(3)
    const tabs = [alice, bob, added].map((r) => r.ok && r.tabId)
    expect(new Set(tabs).size).toBe(3)
    expect(w.broughtToFront).toHaveLength(1)
  })

  it('once the setup has finished with a saved key, Connect account opens a new setup tab', async () => {
    const w = world({ launchAs: tabPerLaunch })
    const first = await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    const firstTab = first.ok ? first.tabId : ''
    const replied = w.run(firstTab, 'ask-paste')
    await w.host.submitPasteAsk(await untilAsked(w.host), keyFor('alice'))
    await replied

    const next = await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    expect(next.ok && next.tabId).toBeTruthy()
    expect(next.ok && next.tabId).not.toBe(firstTab)
    expect(w.launches).toHaveLength(2)
    expect(w.broughtToFront).toEqual([])
  })

  it('a setup tab that moved to a new id, as Restart Session does, is the one brought to the front', async () => {
    const w = world({ launchAs: tabPerLaunch })
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    w.host.tabMoved(w.host.listSetupSessions()[0].tabId, 'tab-restarted')

    const again = await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    expect(again).toEqual({ ok: true, tabId: 'tab-restarted' })
    expect(w.broughtToFront).toEqual(['tab-restarted'])
    expect(w.launches).toHaveLength(1)
  })

  it('a second Connect account while the first is still starting, before its tab exists, gets the same answer: one agent is picked and one setup tab opens; once started, the next one brings that tab to the front', async () => {
    let picked!: (r: PickSetupBackendResult) => void
    const w = world({
      launchAs: tabPerLaunch,
      pickWith: () => new Promise((resolve) => (picked = resolve))
    })
    const first = w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    const second = w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    await vi.waitFor(() => expect(w.picks()).toBe(1))
    picked({ ok: true, backend: 'claude' })

    const [a, b] = await Promise.all([first, second])
    expect(a.ok && a.tabId).toBeTruthy()
    expect(b).toEqual(a)
    expect(w.picks()).toBe(1)
    expect(w.launches).toHaveLength(1)
    expect(w.host.listSetupSessions()).toHaveLength(1)

    const third = await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    expect(third).toEqual(a)
    expect(w.broughtToFront).toEqual([a.ok && a.tabId])
    expect(w.launches).toHaveLength(1)
  })

  it('a second Reconnect of the same account while the first is still starting opens no second tab, while a Reconnect of another account started at the same time opens its own', async () => {
    let picks: ((r: PickSetupBackendResult) => void)[] = []
    const w = world({
      launchAs: tabPerLaunch,
      pickWith: () => new Promise((resolve) => picks.push(resolve))
    })
    for (const [id, who] of [
      ['acc-1', 'alice'],
      ['acc-2', 'bob']
    ])
      w.accounts.addAccount({
        id,
        connectorId: CONNECTOR,
        identityKey: who,
        label: who,
        status: 'expired'
      })
    const reconnect = (targetAccountId: string) =>
      w.host.startSetup({ connectorId: CONNECTOR, mode: 'reconnect', targetAccountId })
    const starts = [reconnect('acc-1'), reconnect('acc-1'), reconnect('acc-2')]
    await vi.waitFor(() => expect(picks).toHaveLength(2))
    for (const pick of picks) pick({ ok: true, backend: 'claude' })
    picks = []

    const [alice, aliceAgain, bob] = await Promise.all(starts)
    expect(aliceAgain).toEqual(alice)
    expect(bob.ok && bob.tabId).not.toBe(alice.ok && alice.tabId)
    expect(w.launches).toHaveLength(2)
  })

  it('a start that fails gives every request that joined it the failure, and does not block a later try', async () => {
    let launched = 0
    const w = world({ launchAs: (reserved) => (launched++ === 0 ? null : `tab-${reserved}`) })
    const [a, b] = await Promise.all([
      w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' }),
      w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    ])
    expect(a.ok).toBe(false)
    expect(b).toEqual(a)
    expect(w.launches).toHaveLength(1)

    const retry = await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    expect(retry.ok && retry.tabId).toBeTruthy()
    expect(w.launches).toHaveLength(2)
    expect(w.host.listSetupSessions()).toHaveLength(1)
  })

  it('after the setup tab is closed, Connect account opens a new one', async () => {
    const w = world({ launchAs: tabPerLaunch })
    const first = await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    w.host.forgetTab(first.ok ? first.tabId : '')

    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    expect(w.launches).toHaveLength(2)
    expect(w.broughtToFront).toEqual([])
  })
})

describe('One paste box per setup tab', () => {
  it('asking again while the earlier ask still waits ends the earlier call at once as replaced; the new box is the one shown and waiting on the owner, and a key saved there answers only the new call', async () => {
    const w = world()
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    let earlier: AgentReply | undefined
    void w.run(SETUP_TAB, 'ask-paste').then((r) => (earlier = r))
    const earlierId = await untilAsked(w.host)

    const later = w.run(SETUP_TAB, 'ask-paste')
    await vi.waitFor(() => expect(earlier).toBeDefined())
    expect(earlier?.exit).not.toBe(0)
    expect(earlier?.text).toMatch(/^koloft: replaced by a newer paste box/)
    await vi.waitFor(() => expect(w.host.listPasteAsks()).toHaveLength(1))
    const [shown] = w.host.listPasteAsks()
    expect(shown.id).not.toBe(earlierId)
    expect(shown.tabId).toBe(SETUP_TAB)
    expect([...w.ownerIsAsked]).toEqual([[SETUP_TAB, connectorKeyAskSummary(NAME)]])

    expect((await w.host.submitPasteAsk(earlierId, keyFor('mallory'))).ok).toBe(false)
    expect(await w.host.submitPasteAsk(shown.id, keyFor('alice'))).toMatchObject({ ok: true })
    const reply = await later
    expect(reply.exit).toBe(0)
    expect(reply.text).toContain('alice (Chat)')
    expect(earlier?.text).toMatch(/^koloft: replaced by a newer paste box/)
    expect(w.accounts.listAccounts(CONNECTOR).map((a) => a.label)).toEqual(['alice (Chat)'])
    expect(w.ownerIsAsked.size).toBe(0)
  })

  it('an ask in one setup tab leaves the box of another setup tab waiting', async () => {
    const w = world({ launchAs: (reserved) => `tab-${reserved}` })
    w.accounts.addAccount({
      id: 'acc-1',
      connectorId: CONNECTOR,
      identityKey: 'alice',
      label: 'alice',
      status: 'expired'
    })
    const add = await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    const reconnect = await w.host.startSetup({
      connectorId: CONNECTOR,
      mode: 'reconnect',
      targetAccountId: 'acc-1'
    })
    const addTab = add.ok ? add.tabId : ''
    const reconnectTab = reconnect.ok ? reconnect.tabId : ''
    let addReply: AgentReply | undefined
    void w.run(addTab, 'ask-paste').then((r) => (addReply = r))
    await untilAsked(w.host)
    void w.run(reconnectTab, 'ask-paste')
    await vi.waitFor(() => expect(w.host.listPasteAsks()).toHaveLength(2))
    expect(addReply).toBeUndefined()
    expect(
      w.host
        .listPasteAsks()
        .map((a) => a.tabId)
        .sort()
    ).toEqual([addTab, reconnectTab].sort())
  })
})

describe('Limits: size, time and error length', () => {
  it('a credential over 64 KB counted in bytes is refused before the connector checks it; one of exactly 64 KB is checked', async () => {
    const verify = vi.fn(async (raw: string) => parseKey(raw))
    verifyImpl = verify
    const w = world()
    const twoBytesEach = 'é'.repeat(CONNECTOR_SECRET_MAX_BYTES / 2 + 1)
    const tooBig = await w.host.completeSecretCapture({
      connectorId: CONNECTOR,
      mode: 'add',
      rawSecret: twoBytesEach
    })
    expect(tooBig).toEqual({ ok: false, error: CONNECTOR_SECRET_TOO_LARGE })
    expect(verify).not.toHaveBeenCalled()

    const atTheLimit = keyFor(
      'alice',
      'x'.repeat(CONNECTOR_SECRET_MAX_BYTES - keyFor('alice', '').length)
    )
    expect(Buffer.byteLength(atTheLimit)).toBe(CONNECTOR_SECRET_MAX_BYTES)
    const fits = await w.host.completeSecretCapture({
      connectorId: CONNECTOR,
      mode: 'add',
      rawSecret: atTheLimit
    })
    expect(fits.ok).toBe(true)
    expect(verify).toHaveBeenCalledTimes(1)
  })

  it('a connector that never answers the check gives a timed-out error after 30 seconds, and nothing is saved', async () => {
    vi.useFakeTimers()
    verifyImpl = () => new Promise(() => {})
    const w = world()
    let result: Awaited<ReturnType<ConnectorSetupHost['completeSecretCapture']>> | undefined
    void w.host
      .completeSecretCapture({ connectorId: CONNECTOR, mode: 'add', rawSecret: keyFor('alice') })
      .then((r) => (result = r))
    await vi.advanceTimersByTimeAsync(CONNECTOR_VERIFY_TIMEOUT_MS - 1)
    expect(result).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(result).toMatchObject({ ok: false })
    expect(result?.ok === false && result.error).toMatch(/timed out/i)
    expect(w.secrets.size).toBe(0)
    expect(CONNECTOR_VERIFY_TIMEOUT_MS).toBe(30_000)
  })

  it('a long, many-line error from the connector reaches the dialog and the agent as one short line', async () => {
    verifyImpl = async () => ({
      ok: false,
      error: `first line\n${'detail '.repeat(400)}\n\tlast line`
    })
    const w = world({
      def: definition({
        pageCapture: { urlPattern: /^https:\/\/chat\.example\//, script: 'read' }
      }),
      pages: [{ url: () => PAGE_URL, run: async () => keyFor('alice'), reload: async () => {} }]
    })
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })

    const direct = await w.host.completeSecretCapture({
      connectorId: CONNECTOR,
      mode: 'add',
      rawSecret: keyFor('alice')
    })
    const error = direct.ok ? '' : direct.error
    expect(error).not.toMatch(/\n/)
    expect(error.length).toBeLessThanOrEqual(CONNECTOR_ERROR_MAX_CHARS)
    expect(error.startsWith('first line detail')).toBe(true)

    const reply = await w.run(SETUP_TAB, 'capture')
    expect(reply.exit).not.toBe(0)
    expect(reply.text).not.toMatch(/\n/)
    expect(reply.text.length).toBeLessThanOrEqual(CONNECTOR_ERROR_MAX_CHARS + 'koloft: '.length)
  })
})

describe('Channel 1, capture: Koloft reads the key off the setup tab’s own Workbench page', () => {
  it('reads only the page matching the connector’s address and only while no browser-automation tool is attached; reloads it before the key is checked and saved; the agent hears the account, not the key', async () => {
    const events: string[] = []
    let attached = true
    verifyImpl = async (raw) => {
      events.push('verify')
      return parseKey(raw)
    }
    const other: GuestPage = {
      url: () => 'https://elsewhere.example/token',
      run: async () => {
        events.push('read-other')
        return keyFor('mallory')
      },
      reload: async () => {
        events.push('reload-other')
      }
    }
    const matching: GuestPage = {
      url: () => PAGE_URL,
      run: async () => {
        events.push('read')
        return keyFor('alice')
      },
      reload: async () => {
        events.push('reload')
      }
    }
    const w = world({
      def: definition({
        pageCapture: { urlPattern: /^https:\/\/chat\.example\//, script: 'read' }
      }),
      pages: [other, matching],
      attached: () => attached
    })
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })

    const refusedWhileAttached = await w.run(SETUP_TAB, 'capture')
    expect(refusedWhileAttached.text).toBe(PAGE_CAPTURE_STILL_ATTACHED)
    expect(events).toEqual([])

    attached = false
    const reply = await w.run(SETUP_TAB, 'capture')
    expect(reply.exit).toBe(0)
    expect(reply.text).toContain('alice (Chat)')
    expect(reply.text).not.toContain(SECRET)
    expect(events).toEqual(['read', 'reload', 'verify'])
    expect(savedTokens(w.secrets).join()).toContain(SECRET)
  })

  it('a page reload that never finishes still gets the key saved', async () => {
    const w = world({
      def: definition({
        pageCapture: { urlPattern: /^https:\/\/chat\.example\//, script: 'read' }
      }),
      pages: [
        {
          url: () => PAGE_URL,
          run: async () => keyFor('alice'),
          reload: () => new Promise(() => {})
        }
      ]
    })
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    void w.run(SETUP_TAB, 'capture')
    await vi.waitFor(() => expect(savedTokens(w.secrets).join()).toContain(SECRET))
    expect(w.accounts.listAccounts(CONNECTOR)).toHaveLength(1)
  })
})

describe('Channel 2, oauth: the provider sends the owner back to a one-time localhost address', () => {
  it('opens the sign-in page in the setup tab; a wrong state is refused and saves nothing; the right state saves the key, the agent hears only the account, and the address stops listening', async () => {
    const w = world({
      def: definition({
        oauth: {
          authorizeUrl: (callbackUrl, state) =>
            `https://chat.example/auth?redirect_uri=${encodeURIComponent(callbackUrl)}&state=${state}`,
          exchangeCode: async (code) => ({ ok: true, rawSecret: keyFor('alice', code) })
        }
      })
    })
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    const replied = w.run(SETUP_TAB, 'oauth')
    await vi.waitFor(() => expect(w.opened).toHaveLength(1))
    const auth = new URL(w.opened[0])
    const callback = auth.searchParams.get('redirect_uri')!
    const state = auth.searchParams.get('state')!
    expect(new URL(callback).hostname).toBe('127.0.0.1')

    const forged = await fetch(`${callback}?state=forged-${state}&code=${SECRET}`)
    expect(forged.status).toBe(400)
    expect(w.secrets.size).toBe(0)

    const back = await fetch(`${callback}?state=${state}&code=${SECRET}`)
    expect(back.status).toBe(200)
    const reply = await replied
    expect(reply.exit).toBe(0)
    expect(reply.text).toContain('alice (Chat)')
    expect(reply.text).not.toContain(SECRET)
    expect(savedTokens(w.secrets).join()).toContain(SECRET)
    await expect(fetch(`${callback}?state=${state}&code=again`)).rejects.toThrow()
  })
})

describe('Reconnect is guarded against the wrong account', () => {
  async function expiredAccount(w: ReturnType<typeof world>): Promise<void> {
    w.accounts.addAccount({
      id: 'acc-1',
      connectorId: CONNECTOR,
      identityKey: 'alice',
      label: 'Alice at Acme',
      status: 'expired'
    })
    await w.secretStore.setSecret(CONNECTOR, 'acc-1', 'OLD-TOKEN')
    w.bridge.notifyExpired(w.accounts.getAccount('acc-1')!)
  }
  const cardState = (w: ReturnType<typeof world>): string | undefined =>
    w.inbox.all().find((c) => c.key.includes('acc-1'))?.state

  it('a key for another account is refused in the dialog, which stays open; the old key, the account’s status and its expired card are kept', async () => {
    const w = world()
    await expiredAccount(w)
    expect(cardState(w)).toBe('needs-you')
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'reconnect', targetAccountId: 'acc-1' })
    void w.run(SETUP_TAB, 'ask-paste')
    const askId = await untilAsked(w.host)

    const result = await w.host.submitPasteAsk(askId, keyFor('mallory'))
    expect(result).toEqual({
      ok: false,
      error: reconnectIdentityMismatchMessage('mallory (Chat)', 'Alice at Acme')
    })
    expect(w.host.listPasteAsks()).toHaveLength(1)
    expect(w.secrets.get(`${CONNECTOR}:acc-1`)).toBe('OLD-TOKEN')
    expect(w.accounts.getAccount('acc-1')).toMatchObject({ status: 'expired', authEpoch: 1 })
    expect(w.accounts.listAccounts(CONNECTOR)).toHaveLength(1)
    expect(cardState(w)).toBe('needs-you')
  })

  it('the same account’s key is written, the account turns OK, and its expired card is withdrawn', async () => {
    const w = world()
    await expiredAccount(w)
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'reconnect', targetAccountId: 'acc-1' })
    const replied = w.run(SETUP_TAB, 'ask-paste')
    const askId = await untilAsked(w.host)

    const result = await w.host.submitPasteAsk(askId, keyFor('alice'))
    expect(result).toMatchObject({ ok: true, accountId: 'acc-1', mode: 'reconnect' })
    expect((await replied).exit).toBe(0)
    expect(w.secrets.get(`${CONNECTOR}:acc-1`)).toContain(SECRET)
    expect(w.accounts.getAccount('acc-1')).toMatchObject({ status: 'ok', authEpoch: 2 })
    expect(w.accounts.listAccounts(CONNECTOR)).toHaveLength(1)
    expect(cardState(w)).toBe('closed')
  })
})

describe('A setup tab keeps its memory while the tab lives', () => {
  it('when the tab moves to a new id, as Restart Session does, the new id is the setup tab, still marked done once a key was saved', async () => {
    const w = world()
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    const replied = w.run(SETUP_TAB, 'ask-paste')
    await w.host.submitPasteAsk(await untilAsked(w.host), keyFor('alice'))
    await replied

    w.host.tabMoved(SETUP_TAB, 'tab-restarted')
    expect(w.host.isSetupTab('tab-restarted')).toBe(true)
    expect(w.host.isSetupTab(SETUP_TAB)).toBe(false)
    expect((await w.run('tab-restarted', 'done')).exit).toBe(0)
    expect((await w.run(SETUP_TAB, 'status')).text).toBe(CONNECTOR_SETUP_ONLY_REFUSAL)
  })

  it('when its agent ends, the paste dialog and the sign-in it was waiting on end at once, and nothing waits on the owner any more', async () => {
    const w = world({
      def: definition({
        oauth: {
          authorizeUrl: (callbackUrl, state) =>
            `https://chat.example/auth?r=${encodeURIComponent(callbackUrl)}&state=${state}`,
          exchangeCode: async () => ({ ok: false, error: 'unused' })
        }
      })
    })
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    const paste = w.run(SETUP_TAB, 'ask-paste')
    const signIn = w.run(SETUP_TAB, 'oauth')
    await untilAsked(w.host)
    await vi.waitFor(() => expect(w.opened).toHaveLength(1))
    const callback = new URL(w.opened[0]).searchParams.get('r')!

    w.host.agentEnded(SETUP_TAB)
    expect((await paste).exit).not.toBe(0)
    expect((await signIn).exit).not.toBe(0)
    expect(w.host.listPasteAsks()).toEqual([])
    expect(w.ownerIsAsked.size).toBe(0)
    await expect(fetch(callback)).rejects.toThrow()
  })

  it('closing the tab forgets the setup and ends what it was waiting on', async () => {
    const w = world()
    await w.host.startSetup({ connectorId: CONNECTOR, mode: 'add' })
    const paste = w.run(SETUP_TAB, 'ask-paste')
    await untilAsked(w.host)

    w.host.forgetTab(SETUP_TAB)
    expect((await paste).exit).not.toBe(0)
    expect(w.host.listSetupSessions()).toEqual([])
    expect((await w.run(SETUP_TAB, 'status')).text).toBe(CONNECTOR_SETUP_ONLY_REFUSAL)
  })
})
