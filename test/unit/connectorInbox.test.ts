import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type {
  ConnectorDefinition,
  ConnectorHealthResult,
  ConnectorsSnapshot,
  ConnectorVerifyResult
} from '@core/connector'
import { PLUGIN_FORMAT_VERSION, type PluginManifest } from '@core/plugin'
import { Inbox } from '../../src/plugins/inbox/main/inbox'
import {
  CONNECTORS_INBOX_SOURCE,
  ConnectorAccountChecks,
  ConnectorAccountStore,
  ConnectorInboxBridge,
  ConnectorRegistry,
  ConnectorSecretStore,
  connectorExpiredCardKey,
  type ConnectorSecretBackend
} from '../../src/main/connectors'

function makeManifest(id: string, name: string, verb: string): PluginManifest {
  return {
    formatVersion: PLUGIN_FORMAT_VERSION,
    id,
    name,
    does: `${name} connector`,
    mandatory: false,
    needs: [],
    kind: 'connector',
    commands: [{ verb, waitsForOwner: true }]
  }
}

function makeDef(
  id: string,
  name: string,
  verb: string,
  checkHealth: () => Promise<ConnectorHealthResult>
): ConnectorDefinition {
  return {
    id,
    name,
    verb,
    help: `Usage: koloft ${verb}`,
    checkHealth,
    classify: () => ({ tier: 'read' }),
    run: async () => ({ ok: true, text: 'ok' })
  }
}

function memorySecrets(): {
  store: ConnectorSecretStore
  data: Map<string, string>
  failDelete: { current: boolean }
} {
  const data = new Map<string, string>()
  const failDelete = { current: false }
  const backend: ConnectorSecretBackend = {
    read: async (c, a) => data.get(`${c}:${a}`) ?? null,
    write: async (c, a, v) => {
      data.set(`${c}:${a}`, v)
      return true
    },
    remove: async (c, a) => {
      if (failDelete.current) return false
      data.delete(`${c}:${a}`)
      return true
    }
  }
  return { store: new ConnectorSecretStore(backend), data, failDelete }
}

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-connector-inbox-')))
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('ConnectorInboxBridge + Inbox + ConnectorAccountChecks', () => {
  it('posts High card with settings/connectors link on expired, ignores offline/unknown, withdraws then increments authEpoch on reconnect so a second expiry is not swallowed by the 7-day tombstone, withdraws on account removal, and calls markSynced after sweeps', async () => {
    let clock = 1_000_000
    let health: ConnectorHealthResult = 'offline'
    const highNotices: string[] = []
    const inbox = new Inbox({
      now: () => clock,
      startSession: async () => ({ ok: false, why: 'unused' }),
      notifyHighCard: (notice) => highNotices.push(notice.key),
      changed: () => {}
    })
    const markSyncedSpy = vi.spyOn(inbox, 'markSynced' as never)

    const plugins = [makeManifest('mail-svc', 'Mail Service', 'mail')]
    const registry = new ConnectorRegistry(plugins)
    registry.register(makeDef('mail-svc', 'Mail Service', 'mail', async () => health))

    const storeFile = path.join(tmpDir, 'connectors.json')
    const accounts = new ConnectorAccountStore({
      file: () => storeFile,
      now: () => clock
    })
    const a1 = accounts.addAccount({
      id: 'a1',
      connectorId: 'mail-svc',
      identityKey: 'work@acme.test',
      label: 'work@acme.test'
    })
    const { store: secrets, failDelete } = memorySecrets()
    await secrets.setSecret('mail-svc', 'a1', JSON.stringify({ token: 'tok-1' }))

    const snapshots: ConnectorsSnapshot[] = []
    const bridge = new ConnectorInboxBridge({
      inbox,
      registry,
      accounts,
      secrets,
      plugins,
      onChanged: (snap) => snapshots.push(snap)
    })

    expect(inbox.isReady(CONNECTORS_INBOX_SOURCE.id)).toBe(true)

    const checks = new ConnectorAccountChecks({
      registry,
      accounts,
      secrets,
      isPluginOn: () => true,
      now: () => clock,
      ...bridge.checkCallbacks()
    })

    await checks.checkAll()
    expect(accounts.getAccount('a1')?.status).toBe('ok')
    expect(accounts.getAccount('a1')?.offline).toBe(true)
    expect(inbox.all()).toEqual([])
    expect(markSyncedSpy).toHaveBeenCalledTimes(1)

    clock += 60_000
    health = 'unknown'
    await checks.checkAll()
    expect(accounts.getAccount('a1')?.status).toBe('ok')
    expect(inbox.all()).toEqual([])
    expect(markSyncedSpy).toHaveBeenCalledTimes(2)

    clock += 60_000
    health = 'expired'
    await checks.checkAll()
    expect(accounts.getAccount('a1')?.status).toBe('expired')
    expect(accounts.getAccount('a1')?.offline).toBe(false)
    const firstKey = connectorExpiredCardKey('mail-svc', a1.id, 1)
    expect(highNotices).toEqual([firstKey])
    const firstCard = inbox.all().find((c) => c.key === firstKey)
    expect(firstCard).toMatchObject({
      source: 'connectors',
      sourceName: 'Connectors',
      key: 'mail-svc:a1:1',
      state: 'needs-you',
      level: 'high',
      title: 'Mail Service account expired: work@acme.test',
      blocks: [
        {
          type: 'text',
          text: 'Reconnect this account in Settings ▸ Connectors to resume access.'
        }
      ],
      actions: [],
      links: [{ label: 'Open Connectors', to: { type: 'settings', pane: 'connectors' } }]
    })

    clock += 60_000
    health = 'ok'
    await checks.checkAll()
    expect(accounts.getAccount('a1')?.status).toBe('ok')
    expect(accounts.getAccount('a1')?.authEpoch).toBe(2)
    expect(inbox.all().find((c) => c.key === firstKey)?.state).toBe('closed')
    expect(inbox.all().find((c) => c.key === firstKey)?.status).toBe('Reconnected')
    expect(inbox.settledRecords().some((r) => r.key === firstKey)).toBe(true)

    clock += 60_000
    health = 'expired'
    await checks.checkAll()
    const secondKey = connectorExpiredCardKey('mail-svc', a1.id, 2)
    expect(secondKey).toBe('mail-svc:a1:2')
    expect(highNotices).toEqual([firstKey, secondKey])
    const secondCard = inbox.all().find((c) => c.key === secondKey)
    expect(secondCard?.state).toBe('needs-you')
    expect(secondCard?.level).toBe('high')

    failDelete.current = true
    const failedRemove = await bridge.removeAccount('a1')
    expect(failedRemove.ok).toBe(false)
    expect(accounts.getAccount('a1')).toBeDefined()
    expect(inbox.all().find((c) => c.key === secondKey)?.state).toBe('needs-you')

    failDelete.current = false
    const removed = await bridge.removeAccount('a1')
    expect(removed).toEqual({ ok: true })
    expect(accounts.getAccount('a1')).toBeUndefined()
    expect(inbox.all().find((c) => c.key === secondKey)?.state).toBe('closed')
    expect(inbox.all().find((c) => c.key === secondKey)?.status).toBe('Account removed')
    expect(snapshots.length).toBeGreaterThan(0)
  })

  it('withdraws the active card before bumping authEpoch during explicit reconnectAccount, adds and takes away one account of a workspace without touching its others, and clears them when the workspace is removed', async () => {
    const inbox = new Inbox({
      now: () => 5000,
      startSession: async () => ({ ok: false, why: 'unused' }),
      notifyHighCard: () => {},
      changed: () => {}
    })
    const plugins = [makeManifest('chat-svc', 'Chat Service', 'chat')]
    const registry = new ConnectorRegistry(plugins)
    registry.register(makeDef('chat-svc', 'Chat Service', 'chat', async () => 'ok'))

    const storeFile = path.join(tmpDir, 'connectors.json')
    const wsDir = path.join(tmpDir, 'repo-a')
    fs.mkdirSync(wsDir, { recursive: true })
    const accounts = new ConnectorAccountStore({ file: () => storeFile })
    accounts.addAccount({
      id: 'c1',
      connectorId: 'chat-svc',
      identityKey: 'team:u1',
      label: 'Acme · @alice',
      status: 'expired'
    })
    accounts.addAccount({
      id: 'c2',
      connectorId: 'chat-svc',
      identityKey: 'team:u2',
      label: 'Acme · @bob'
    })
    const { store: secrets } = memorySecrets()
    const events: string[] = []
    const origMarkReconnected = accounts.markReconnected.bind(accounts)
    vi.spyOn(accounts, 'markReconnected').mockImplementation((id, patch) => {
      events.push(`bump:${accounts.getAccount(id)?.authEpoch}`)
      return origMarkReconnected(id, patch)
    })

    const bridge = new ConnectorInboxBridge({
      inbox,
      registry,
      accounts,
      secrets,
      plugins,
      onChanged: () => events.push('changed')
    })

    const origWithdraw = bridge.withdrawExpiredCard.bind(bridge)
    vi.spyOn(bridge, 'withdrawExpiredCard').mockImplementation((acct, reason) => {
      events.push(`withdraw:${acct.authEpoch}:${reason}`)
      return origWithdraw(acct, reason)
    })

    const expiredAccount = accounts.getAccount('c1')!
    bridge.notifyExpired(expiredAccount)
    expect(inbox.all().find((c) => c.key === 'chat-svc:c1:1')?.state).toBe('needs-you')

    const reconnected = bridge.reconnectAccount('c1', { label: 'Acme · @alice-new' })
    expect(reconnected?.authEpoch).toBe(2)
    expect(reconnected?.label).toBe('Acme · @alice-new')
    expect(events.slice(0, 2)).toEqual(['withdraw:1:Reconnected', 'bump:1'])
    expect(inbox.all().find((c) => c.key === 'chat-svc:c1:1')?.state).toBe('closed')

    const usedBy = (): string[][] => bridge.snapshot().services[0].accounts.map((a) => a.usedBy)
    expect(bridge.assignAccount(wsDir, 'chat-svc', 'c1', true)).toBe(true)
    expect(bridge.assignAccount(wsDir, 'chat-svc', 'c2', true)).toBe(true)
    expect(bridge.assignAccount(wsDir, 'chat-svc', 'nobody', true)).toBe(false)
    expect(bridge.workspaceBindings(wsDir)).toEqual({ 'chat-svc': ['c1', 'c2'] })
    expect(usedBy()).toEqual([[wsDir], [wsDir]])

    expect(bridge.assignAccount(wsDir, 'chat-svc', 'c1', false)).toBe(true)
    expect(bridge.workspaceBindings(wsDir)).toEqual({ 'chat-svc': ['c2'] })
    bridge.assignNoAccount(wsDir, 'chat-svc')
    expect(bridge.workspaceBindings(wsDir)).toEqual({})
    expect(bridge.assignAccount(wsDir, 'chat-svc', 'c1', true)).toBe(true)

    expect(bridge.removeWorkspaceBindings(wsDir)).toBe(true)
    expect(bridge.workspaceBindings(wsDir)).toEqual({})
    expect(usedBy()).toEqual([[], []])
  })

  it('reconciles pre-existing expired accounts, removes active cards without writing tombstones when a connector plugin turns off and re-posts when turned back on, and suppresses in-flight probes during account removal or plugin disable', async () => {
    let clock = 10_000
    let pluginOn = true
    let health: ConnectorHealthResult = 'expired'
    const inbox = new Inbox({
      now: () => clock,
      startSession: async () => ({ ok: false, why: 'unused' }),
      notifyHighCard: () => {},
      changed: () => {}
    })
    const plugins = [makeManifest('mail-svc', 'Mail Service', 'mail')]
    const registry = new ConnectorRegistry(plugins)

    let releaseProbe: ((r: ConnectorHealthResult) => void) | null = null
    let holdProbe = false
    registry.register(
      makeDef('mail-svc', 'Mail Service', 'mail', () => {
        if (!holdProbe) return Promise.resolve(health)
        return new Promise<ConnectorHealthResult>((resolve) => {
          releaseProbe = resolve
        })
      })
    )

    const storeFile = path.join(tmpDir, 'connectors.json')
    const accounts = new ConnectorAccountStore({ file: () => storeFile, now: () => clock })
    accounts.addAccount({
      id: 'a1',
      connectorId: 'mail-svc',
      identityKey: 'work@acme.test',
      label: 'work@acme.test',
      status: 'expired'
    })

    let releaseDelete: ((ok: boolean) => void) | null = null
    const secrets = new ConnectorSecretStore({
      read: async () => JSON.stringify({ token: 'tok' }),
      write: async () => true,
      remove: () =>
        new Promise<boolean>((resolve) => {
          releaseDelete = resolve
        })
    })

    const bridge = new ConnectorInboxBridge({
      inbox,
      registry,
      accounts,
      secrets,
      plugins
    })
    const checks = new ConnectorAccountChecks({
      registry,
      accounts,
      secrets,
      isPluginOn: () => pluginOn,
      now: () => clock,
      sameAccountGapMs: 0,
      ...bridge.checkCallbacks()
    })

    await checks.checkAll()
    const key = connectorExpiredCardKey('mail-svc', 'a1', 1)
    expect(inbox.all().find((c) => c.key === key)?.state).toBe('needs-you')

    pluginOn = false
    bridge.syncPluginSwitches(() => pluginOn, checks)
    expect(inbox.all().find((c) => c.key === key)).toBeUndefined()
    expect(inbox.settledRecords()).toEqual([])

    pluginOn = true
    bridge.syncPluginSwitches(() => pluginOn, checks)
    await vi.waitFor(() => expect(inbox.all().find((c) => c.key === key)?.state).toBe('needs-you'))

    const card = inbox.all().find((c) => c.key === key)!
    inbox.dismiss(card.id)
    const firstSeen = inbox.settledRecords().find((r) => r.key === key)!.lastSeenAt
    clock += 100_000
    await checks.checkAll()
    expect(inbox.all().find((c) => c.key === key)?.state).toBe('closed')
    expect(inbox.settledRecords().find((r) => r.key === key)!.lastSeenAt).toBe(clock)
    expect(clock).toBeGreaterThan(firstSeen)

    accounts.addAccount({
      id: 'a2',
      connectorId: 'mail-svc',
      identityKey: 'other@acme.test',
      label: 'other@acme.test',
      status: 'ok'
    })
    holdProbe = true
    const inFlight = checks.checkOne('a2', { force: true })
    await vi.waitFor(() => expect(releaseProbe).not.toBeNull())
    const removing = bridge.removeAccount('a2')
    await vi.waitFor(() => expect(releaseDelete).not.toBeNull())
    releaseProbe!('expired')
    await inFlight
    expect(inbox.all().find((c) => c.key === 'mail-svc:a2:1')).toBeUndefined()
    releaseDelete!(true)
    expect(await removing).toEqual({ ok: true })
  })
})

it('Settings is told to set a service up through an AI session only when the service has written steps; one with only a form is handed over with that form', () => {
  const ids = ['steps-svc', 'form-svc', 'plain-svc']
  const plugins = ids.map((id) => makeManifest(id, id, id))
  const registry = new ConnectorRegistry(plugins)
  const def = (id: string): ConnectorDefinition => makeDef(id, id, id, async () => 'ok')
  const verifyIdentity = async (): Promise<ConnectorVerifyResult> => ({ ok: false, error: 'no' })
  const paste = {
    openLabel: 'Connect mailbox',
    identity: { placeholder: 'you@acme.test' },
    keyPage: { label: 'Open the key page', url: 'https://acme.test/keys' }
  }
  registry.register({ ...def('steps-svc'), setup: { steps: 'Make an app.', verifyIdentity } })
  registry.register({ ...def('form-svc'), setup: { paste, verifyIdentity } })
  registry.register(def('plain-svc'))
  const { store: secrets } = memorySecrets()
  const bridge = new ConnectorInboxBridge({
    inbox: new Inbox({
      now: Date.now,
      startSession: async () => ({ ok: false, why: 'unused' }),
      notifyHighCard: () => {},
      changed: () => {}
    }),
    registry,
    accounts: new ConnectorAccountStore({ file: () => path.join(tmpDir, 'connectors.json') }),
    secrets,
    plugins
  })
  expect(bridge.snapshot().services.map((s) => [s.id, s.supportsGuidedSetup, s.paste])).toEqual([
    ['steps-svc', true, undefined],
    ['form-svc', false, paste],
    ['plain-svc', false, undefined]
  ])
})

describe('who feeds the Inbox from the connected accounts', () => {
  it('hears at once that an account was removed, or that an expired one works again, by a new sign-in or by a check', async () => {
    const plugins = [makeManifest('mail-svc', 'Mail Service', 'mail')]
    let health: ConnectorHealthResult = 'ok'
    const registry = new ConnectorRegistry(plugins)
    registry.register(makeDef('mail-svc', 'Mail Service', 'mail', async () => health))
    const accounts = new ConnectorAccountStore({ file: () => path.join(tmpDir, 'connectors.json') })
    accounts.addAccount({
      id: 'm1',
      connectorId: 'mail-svc',
      identityKey: 'm1@acme.test',
      label: 'm1'
    })
    const { store: secrets } = memorySecrets()
    const told: string[] = []
    const bridge = new ConnectorInboxBridge({
      inbox: new Inbox({
        now: Date.now,
        startSession: async () => ({ ok: false, why: 'unused' }),
        notifyHighCard: () => {},
        changed: () => {}
      }),
      registry,
      accounts,
      secrets,
      plugins,
      onAccountsChanged: () => told.push('accounts changed'),
      onReconnected: () => told.push('works again')
    })
    const checks = new ConnectorAccountChecks({
      registry,
      accounts,
      secrets,
      isPluginOn: () => true,
      sameAccountGapMs: 0,
      ...bridge.checkCallbacks()
    })
    const checkFinds = async (result: ConnectorHealthResult): Promise<void> => {
      health = result
      await checks.checkOne('m1', { force: true })
    }

    await checkFinds('expired')
    expect(told).toEqual([])
    await checkFinds('ok')
    expect(told.splice(0)).toEqual(['works again'])

    await checkFinds('expired')
    bridge.reconnectAccount('m1')
    expect(told.splice(0)).toEqual(['works again'])

    await bridge.removeAccount('m1')
    expect(told).toEqual(['accounts changed'])
  })
})
