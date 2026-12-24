import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { AgentCaller } from '@core/command'
import {
  BUTLER_ONLY_ACCOUNTS_REFUSAL,
  UNTRUSTED_OUTPUT_NOTICE,
  WRITE_CONFIRMATION_UNAVAILABLE_REFUSAL,
  WRITE_DECLINED_REFUSAL,
  accountExpiredMessage,
  accountFlagRefusedMessage,
  connectorTurnedOffMessage,
  missingSecretMessage,
  noWorkspaceAccountMessage,
  type ConnectorAccountMeta,
  type ConnectorDefinition,
  type ConnectorHealthResult,
  type ConnectorRunContext,
  type ConnectorRunResult
} from '@core/connector'
import { PLUGIN_FORMAT_VERSION, type PluginManifest } from '@core/plugin'
import { formatRemoteKey } from '@shared/remoteKey'
import type { SessionInfo } from '@shared/types'
import { SESSION_WORKTREES_FOLDER } from '@shared/worktreeName'
import {
  ConnectorAccountChecks,
  ConnectorAccountStore,
  ConnectorCommandRouter,
  ConnectorRegistry,
  ConnectorSecretStore,
  normalizeConnectorWorkspaceKey,
  type ConnectorSecretBackend,
  type ExternalWriteRequest
} from '../../src/main/connectors'

function manifest(
  id: string,
  commands: PluginManifest['commands'],
  kind: PluginManifest['kind'] | null = 'connector'
): PluginManifest {
  return {
    formatVersion: PLUGIN_FORMAT_VERSION,
    id,
    name: `Service ${id}`,
    does: 'Test connector',
    mandatory: false,
    needs: [],
    ...(kind !== null && { kind }),
    commands
  }
}

function makeCaller(opts: {
  cwd: string
  treeRoot?: string
  sessionCwd?: string
  remoteHost?: string
  tabId?: string
}): AgentCaller {
  const session: SessionInfo = {
    tabId: opts.tabId ?? 'tab-1',
    backendId: 'claude',
    host: opts.remoteHost ? 'ssh' : 'local',
    sessionId: 'sess-1',
    title: 'Session',
    cwd: opts.sessionCwd ?? opts.cwd,
    treeRoot: opts.treeRoot ?? opts.cwd,
    alive: true,
    updatedAt: 1,
    ...(opts.remoteHost && { remote: { host: opts.remoteHost } })
  }
  return { tabId: session.tabId, cwd: opts.cwd, session }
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

function makeDef(overrides: Partial<ConnectorDefinition> = {}): ConnectorDefinition {
  return {
    id: 'mail-svc',
    name: 'Mail Service',
    verb: 'mail',
    help: 'Usage: koloft mail <read|draft|send>',
    checkHealth: async () => 'ok',
    classify: async (args, ctx) => {
      if (args[0] === 'send') {
        return {
          tier: 'external-write',
          preview: {
            accountLabel: ctx.account.label,
            actionSummary: 'Send message',
            target: args[1] ?? 'unknown',
            body: args.slice(2).join(' ')
          }
        }
      }
      if (args[0] === 'draft') return { tier: 'local-write' }
      return { tier: 'read' }
    },
    run: async (args, ctx) => ({
      ok: true,
      text: `${ctx.account.label}:${args.join(' ')}`,
      untrusted: args[0] === 'read'
    }),
    ...overrides
  }
}

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-connector-test-')))
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('ConnectorRegistry', () => {
  it('accepts a connector manifest with kind: connector and waitsForOwner: true and rejects invalid registrations', () => {
    const plugins = [
      manifest('mail-svc', [{ verb: 'mail', waitsForOwner: true }]),
      manifest('bad-svc', [{ verb: 'bad' }]),
      manifest('non-connector', [{ verb: 'nonc', waitsForOwner: true }], null)
    ]
    const registry = new ConnectorRegistry(plugins)
    const good = makeDef()
    registry.register(good)
    expect(registry.get('mail-svc')).toBe(good)
    expect(registry.getByVerb('mail')).toBe(good)
    expect(registry.list()).toEqual([good])

    expect(() =>
      registry.register(makeDef({ id: 'bad-svc', name: 'Bad Service', verb: 'bad' }))
    ).toThrow(/waitsForOwner/)

    expect(() =>
      registry.register(makeDef({ id: 'non-connector', name: 'Non', verb: 'nonc' }))
    ).toThrow(/kind: 'connector'/)

    expect(() =>
      registry.register(makeDef({ id: 'missing-svc', name: 'Missing', verb: 'missing' }))
    ).toThrow(/no matching plugin manifest/)

    expect(() => registry.register(makeDef({ id: 'mail-svc', verb: 'other' }))).toThrow(
      /already registered/
    )
  })
})

describe('ConnectorAccountStore', () => {
  it('persists accounts with 0600 mode, maintains a single isDefault, promotes oldest on default removal, and increments authEpoch on reconnect', () => {
    const file = path.join(tmpDir, 'connectors.json')
    let now = 1_000
    const store = new ConnectorAccountStore({ file: () => file, now: () => ++now })

    const first = store.addAccount({
      id: 'a1',
      connectorId: 'mail-svc',
      identityKey: 'work@example.test',
      label: 'Work'
    })
    expect(first.isDefault).toBe(true)
    expect(first.authEpoch).toBe(1)
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)

    const second = store.addAccount({
      id: 'a2',
      connectorId: 'mail-svc',
      identityKey: 'personal@example.test',
      label: 'Personal',
      isDefault: true
    })
    const third = store.addAccount({
      id: 'a3',
      connectorId: 'mail-svc',
      identityKey: 'team@example.test',
      label: 'Team'
    })
    expect(second.isDefault).toBe(true)
    expect(store.getAccount('a1')?.isDefault).toBe(false)
    expect(third.isDefault).toBe(false)

    expect(store.setDefaultAccount('mail-svc', 'a3')).toBe(true)
    expect(store.getAccount('a3')?.isDefault).toBe(true)
    expect(store.getAccount('a2')?.isDefault).toBe(false)

    expect(() =>
      store.addAccount({
        id: '   ',
        connectorId: 'mail-svc',
        identityKey: 'empty@example.test',
        label: 'Empty'
      })
    ).toThrow(/must not be empty/)

    expect(() =>
      store.addAccount({
        id: 'a1',
        connectorId: 'other-svc',
        identityKey: 'other@example.test',
        label: 'Collide'
      })
    ).toThrow(/already exists/)

    expect(() =>
      store.addAccount({
        connectorId: 'mail-svc',
        identityKey: 'work@example.test',
        label: 'Dup'
      })
    ).toThrow(/already has an account/)

    store.removeAccount('a3')
    expect(store.getAccount('a1')?.isDefault).toBe(true)
    expect(store.getAccount('a2')?.isDefault).toBe(false)

    store.setStatus('a1', 'expired')
    store.setOffline('a1', true)
    expect(store.listReadyAccounts('mail-svc').map((a) => a.id)).toEqual(['a2'])

    const reconnected = store.markReconnected('a1', { label: 'Work Renamed' })
    expect(reconnected?.status).toBe('ok')
    expect(reconnected?.offline).toBe(false)
    expect(reconnected?.authEpoch).toBe(2)
    expect(reconnected?.label).toBe('Work Renamed')
    expect(store.listReadyAccounts('mail-svc').map((a) => a.id)).toEqual(['a1', 'a2'])

    store.setOffline('a2', true)
    expect(store.listReadyAccounts('mail-svc').map((a) => a.id)).toEqual(['a1'])

    const reloaded = new ConnectorAccountStore({ file: () => file })
    expect(reloaded.getAccount('a1')?.authEpoch).toBe(2)
    expect(reloaded.getAccount('a2')?.offline).toBe(false)
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(raw.version).toBe(1)
  })

  it('repairs duplicate defaults, duplicate ids, and dangling bindings when loading corrupted disk state', () => {
    const file = path.join(tmpDir, 'connectors.json')
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        accounts: [
          {
            id: 'a1',
            connectorId: 'mail-svc',
            identityKey: 'one@example.test',
            label: 'One',
            isDefault: true,
            status: 'ok',
            offline: true,
            authEpoch: 2,
            createdAt: 1,
            updatedAt: 1
          },
          {
            id: 'a1',
            connectorId: 'mail-svc',
            identityKey: 'dup-id@example.test',
            label: 'DupId',
            isDefault: true,
            status: 'ok',
            offline: false,
            authEpoch: 1,
            createdAt: 2,
            updatedAt: 2
          },
          {
            id: 'a2',
            connectorId: 'mail-svc',
            identityKey: 'two@example.test',
            label: 'Two',
            isDefault: true,
            status: 'ok',
            offline: false,
            authEpoch: 1,
            createdAt: 3,
            updatedAt: 3
          }
        ],
        bindings: {
          '/ws/a': { 'mail-svc': 'a1', ghost: 'missing' },
          '/ws/dangling': { 'mail-svc': 'deleted-id' }
        }
      })
    )
    const store = new ConnectorAccountStore({ file: () => file })
    const accounts = store.listAccounts('mail-svc')
    expect(accounts.map((a) => ({ id: a.id, isDefault: a.isDefault, offline: a.offline }))).toEqual(
      [
        { id: 'a1', isDefault: true, offline: false },
        { id: 'a2', isDefault: false, offline: false }
      ]
    )
    expect(store.allBindings()).toEqual({ '/ws/a': { 'mail-svc': 'a1' } })
  })

  describe('what goes into the Inbox', () => {
    const OFF = { on: false, wish: '' }
    const storeFile = (): string => path.join(tmpDir, 'connectors.json')
    const openStore = (): ConnectorAccountStore =>
      new ConnectorAccountStore({ file: storeFile, normalizeWorkspace: (w) => w })
    const accountOnDisk = (id: string, inbox?: unknown): Record<string, unknown> => ({
      id,
      connectorId: 'mail-svc',
      identityKey: `${id}@example.test`,
      label: id,
      isDefault: id === 'a1',
      status: 'ok',
      offline: false,
      authEpoch: 3,
      createdAt: 1,
      updatedAt: 2,
      ...(inbox !== undefined && { inbox })
    })
    const writeStore = (file: Record<string, unknown>): void =>
      fs.writeFileSync(storeFile(), JSON.stringify({ version: 1, bindings: {}, ...file }))

    it('a file from before these settings keeps its accounts and workspaces, with nothing in the Inbox and a look every 5 minutes', () => {
      const accounts = [accountOnDisk('a1'), accountOnDisk('a2')]
      const bindings = { '/ws/a': { 'mail-svc': 'a2' } }
      writeStore({ accounts, bindings })
      const store = openStore()
      expect(store.listAccounts()).toEqual(accounts)
      expect(store.allBindings()).toEqual(bindings)
      expect([store.inboxSetting('a1'), store.inboxSetting('a2')]).toEqual([OFF, OFF])
      expect(store.inboxEveryMin('mail-svc')).toBe(5)
    })

    it('an account’s switch and wish and a service’s interval are kept through every other change to the accounts and a restart, each account and service with its own', () => {
      writeStore({ accounts: [accountOnDisk('a1'), accountOnDisk('a2'), accountOnDisk('a3')] })
      const store = openStore()
      expect(store.setInboxSetting('a1', { wish: 'Only mail from Ann' })).toBe(true)
      expect(store.inboxSetting('a1')).toEqual({ on: false, wish: 'Only mail from Ann' })
      expect(store.setInboxSetting('a1', { on: true })).toBe(true)
      store.setInboxEveryMin('mail-svc', 15)
      store.setInboxEveryMin('chat-svc', 1)

      store.addAccount({
        id: 'a4',
        connectorId: 'mail-svc',
        identityKey: 'four@example.test',
        label: 'Four'
      })
      store.setDefaultAccount('mail-svc', 'a2')
      store.updateAccount('a1', { label: 'Renamed' })
      store.setStatus('a1', 'expired')
      store.setOffline('a1', true)
      store.markReconnected('a1')
      store.setBinding('/ws/a', 'mail-svc', 'a1')
      store.clearBinding('/ws/a', 'mail-svc')
      store.setBinding('/ws/b', 'mail-svc', 'a1')
      store.removeWorkspaceBindings('/ws/b')
      store.removeAccount('a3')

      for (const now of [store, openStore()]) {
        expect(now.inboxSetting('a1')).toEqual({ on: true, wish: 'Only mail from Ann' })
        expect([now.inboxSetting('a2'), now.inboxSetting('a4')]).toEqual([OFF, OFF])
        expect(now.inboxEveryMin('mail-svc')).toBe(15)
        expect(now.inboxEveryMin('chat-svc')).toBe(1)
        expect(now.inboxEveryMin('other-svc')).toBe(5)
      }
    })

    it('junk in the file reads as off, no wish and 5 minutes, and leaves the good settings beside it alone', () => {
      writeStore({
        accounts: [
          accountOnDisk('a1', 'on'),
          accountOnDisk('a2', { on: 'true', wish: 7 }),
          accountOnDisk('a3', { on: true, wish: ['mail'] }),
          accountOnDisk('a4', { on: 1, wish: 'No newsletters' })
        ],
        inboxEveryMin: { 'mail-svc': 7, 'chat-svc': '15', 'code-svc': 60 }
      })
      const store = openStore()
      expect(['a1', 'a2', 'a3', 'a4'].map((id) => store.inboxSetting(id))).toEqual([
        OFF,
        OFF,
        { on: true, wish: '' },
        { on: false, wish: 'No newsletters' }
      ])
      expect(['mail-svc', 'chat-svc', 'code-svc'].map((id) => store.inboxEveryMin(id))).toEqual([
        5, 5, 60
      ])
      writeStore({ accounts: [accountOnDisk('a1')], inboxEveryMin: 'often' })
      expect(openStore().inboxEveryMin('mail-svc')).toBe(5)
    })

    it('a wish is cut to 300 characters, typed in or already in the file', () => {
      const tooLong = 'x'.repeat(301)
      writeStore({
        accounts: [accountOnDisk('a1', { on: true, wish: tooLong }), accountOnDisk('a2')]
      })
      const store = openStore()
      store.setInboxSetting('a2', { wish: tooLong })
      expect(['a1', 'a2'].map((id) => store.inboxSetting(id).wish)).toEqual([
        'x'.repeat(300),
        'x'.repeat(300)
      ])
    })
  })

  it('inherits bindings for local/remote worktrees, handles symlinks and deleted paths, and cleans up on workspace removal', () => {
    const file = path.join(tmpDir, 'connectors.json')
    const mainRepo = path.join(tmpDir, 'repo')
    const gitWorktreeMeta = path.join(mainRepo, '.git', 'worktrees', 'feat-1')
    const worktreeDir = path.join(mainRepo, SESSION_WORKTREES_FOLDER, 'feat-1')
    fs.mkdirSync(gitWorktreeMeta, { recursive: true })
    fs.mkdirSync(worktreeDir, { recursive: true })
    fs.writeFileSync(path.join(worktreeDir, '.git'), `gitdir: ${gitWorktreeMeta}\n`)

    const symlinkParent = path.join(tmpDir, 'link-to-repo')
    fs.symlinkSync(mainRepo, symlinkParent)

    const store = new ConnectorAccountStore({ file: () => file })
    store.addAccount({
      id: 'a1',
      connectorId: 'mail-svc',
      identityKey: 'work@example.test',
      label: 'Work'
    })

    expect(store.removeWorkspaceBindings(mainRepo)).toBe(false)
    store.setBinding(mainRepo, 'mail-svc', 'a1')
    expect(store.getBinding(worktreeDir, 'mail-svc')).toBe('a1')
    expect(store.getBinding(`${symlinkParent}/`, 'mail-svc')).toBe('a1')
    expect(
      store.getBinding(path.join(symlinkParent, SESSION_WORKTREES_FOLDER, 'deleted-wt'), 'mail-svc')
    ).toBe('a1')

    expect(normalizeConnectorWorkspaceKey('ssh://devbox///')).toBe('ssh://devbox/')
    expect(normalizeConnectorWorkspaceKey('ssh://devbox/srv//project/')).toBe(
      'ssh://devbox/srv/project'
    )

    const remoteMain = formatRemoteKey('devbox', '/srv/project')
    const remoteWorktree = formatRemoteKey(
      'devbox',
      `/srv/project/${SESSION_WORKTREES_FOLDER}/branch-a`
    )
    store.setBinding(remoteMain, 'mail-svc', 'a1')
    expect(store.getBinding(remoteWorktree, 'mail-svc')).toBe('a1')
    expect(store.workspacesUsingAccount('a1').sort()).toEqual([mainRepo, remoteMain].sort())

    expect(store.removeWorkspaceBindings(`${symlinkParent}/`)).toBe(true)
    expect(store.getBinding(worktreeDir, 'mail-svc')).toBeUndefined()

    const { removed, clearedWorkspaces } = store.removeAccount('a1')
    expect(removed?.id).toBe('a1')
    expect(clearedWorkspaces).toEqual([remoteMain])
    expect(store.getBinding(remoteMain, 'mail-svc')).toBeUndefined()
  })
})

describe('ConnectorAccountChecks', () => {
  it('never marks offline, unknown, or secret errors as expired, debounces 60s, ignores disabled plugins, and advances authEpoch on recovery', async () => {
    const file = path.join(tmpDir, 'connectors.json')
    let healthResult: ConnectorHealthResult = 'offline'
    let shouldThrow = false
    const checkHealth = vi.fn(async () => {
      if (shouldThrow) throw new Error('network boom')
      return healthResult
    })
    const registry = new ConnectorRegistry([
      manifest('mail-svc', [{ verb: 'mail', waitsForOwner: true }])
    ])
    registry.register(makeDef({ checkHealth }))
    const accounts = new ConnectorAccountStore({ file: () => file })
    accounts.addAccount({
      id: 'a1',
      connectorId: 'mail-svc',
      identityKey: 'work@example.test',
      label: 'Work'
    })

    let secretShouldReject = false
    const secretData = new Map<string, string>([['mail-svc:a1', JSON.stringify({ token: 't1' })]])
    const secrets = new ConnectorSecretStore({
      read: async (c, a) => {
        if (secretShouldReject) throw new Error('keychain locked')
        return secretData.get(`${c}:${a}`) ?? null
      },
      write: async (c, a, v) => {
        secretData.set(`${c}:${a}`, v)
        return true
      },
      remove: async (c, a) => secretData.delete(`${c}:${a}`)
    })

    let clock = 100_000
    let pluginOn = false
    const expired: ConnectorAccountMeta[] = []
    const reconnected: Array<{ account: ConnectorAccountMeta; prevEpoch: number }> = []
    let sweeps = 0
    const checks = new ConnectorAccountChecks({
      registry,
      accounts,
      secrets,
      isPluginOn: () => pluginOn,
      now: () => clock,
      onExpired: (a) => expired.push(a),
      onReconnected: (account, prevEpoch) => reconnected.push({ account, prevEpoch }),
      onSweepDone: () => {
        sweeps++
      }
    })

    await checks.checkAll()
    expect(checkHealth).not.toHaveBeenCalled()
    expect(sweeps).toBe(1)

    pluginOn = true
    await checks.checkAll()
    expect(accounts.getAccount('a1')?.offline).toBe(true)
    expect(accounts.getAccount('a1')?.status).toBe('ok')
    expect(expired).toEqual([])
    expect(sweeps).toBe(2)

    clock += 10_000
    healthResult = 'expired'
    await checks.checkOne('a1')
    expect(checkHealth).toHaveBeenCalledTimes(1)
    expect(accounts.getAccount('a1')?.status).toBe('ok')

    clock += 60_000
    secretShouldReject = true
    await checks.checkAll()
    expect(sweeps).toBe(3)
    expect(accounts.getAccount('a1')?.status).toBe('ok')
    expect(expired).toEqual([])
    secretShouldReject = false

    clock += 60_000
    shouldThrow = true
    await checks.checkOne('a1')
    expect(accounts.getAccount('a1')?.status).toBe('ok')
    expect(expired).toEqual([])

    shouldThrow = false
    clock += 60_000
    healthResult = 'unknown'
    await checks.checkOne('a1')
    expect(accounts.getAccount('a1')?.status).toBe('ok')
    expect(expired).toEqual([])

    clock += 60_000
    healthResult = 'expired'
    await checks.checkOne('a1')
    expect(accounts.getAccount('a1')?.status).toBe('expired')
    expect(accounts.getAccount('a1')?.offline).toBe(false)
    expect(expired.map((a) => a.id)).toEqual(['a1'])

    clock += 60_000
    await checks.checkOne('a1')
    expect(expired).toHaveLength(1)

    healthResult = 'ok'
    await checks.checkOne('a1', { force: true })
    expect(accounts.getAccount('a1')?.status).toBe('ok')
    expect(accounts.getAccount('a1')?.authEpoch).toBe(2)
    expect(reconnected).toEqual([
      { account: expect.objectContaining({ id: 'a1', authEpoch: 2, status: 'ok' }), prevEpoch: 1 }
    ])
  })

  it('ignores stale in-flight probes after markReconnected, coalesces concurrent checks, and queues forced re-checks', async () => {
    const file = path.join(tmpDir, 'connectors.json')
    const resolvers: Array<(r: ConnectorHealthResult) => void> = []
    const checkHealth = vi.fn(
      () =>
        new Promise<ConnectorHealthResult>((resolve) => {
          resolvers.push(resolve)
        })
    )
    const registry = new ConnectorRegistry([
      manifest('mail-svc', [{ verb: 'mail', waitsForOwner: true }])
    ])
    registry.register(makeDef({ checkHealth }))
    const accounts = new ConnectorAccountStore({ file: () => file })
    accounts.addAccount({
      id: 'a1',
      connectorId: 'mail-svc',
      identityKey: 'work@example.test',
      label: 'Work'
    })
    const { store: secrets } = memorySecrets()
    await secrets.setSecret('mail-svc', 'a1', JSON.stringify({ token: 'old' }))

    const expired: ConnectorAccountMeta[] = []
    const checks = new ConnectorAccountChecks({
      registry,
      accounts,
      secrets,
      isPluginOn: () => true,
      onExpired: (a) => expired.push(a)
    })

    const first = checks.checkOne('a1')
    const coalesced = checks.checkOne('a1')
    expect(coalesced).toBe(first)
    await vi.waitFor(() => expect(checkHealth).toHaveBeenCalledTimes(1))

    accounts.markReconnected('a1')
    const forced = checks.checkOne('a1', { force: true })

    resolvers[0]('expired')
    await first
    expect(accounts.getAccount('a1')?.status).toBe('ok')
    expect(accounts.getAccount('a1')?.authEpoch).toBe(2)
    expect(expired).toEqual([])

    await vi.waitFor(() => expect(checkHealth).toHaveBeenCalledTimes(2))
    resolvers[1]('ok')
    await forced
    expect(accounts.getAccount('a1')?.status).toBe('ok')
  })
})

describe('ConnectorCommandRouter', () => {
  it('enforces switch, butler-only accounts, --account isolation, workspaceOfTab, live binding updates, TOCTOU re-check, failure wrapping, and untrusted boundaries', async () => {
    const file = path.join(tmpDir, 'connectors.json')
    const mainRepo = path.join(tmpDir, 'app')
    const otherRepo = path.join(tmpDir, 'other')
    const gitWorktreeMeta = path.join(mainRepo, '.git', 'worktrees', 'wt1')
    const worktreeDir = path.join(mainRepo, SESSION_WORKTREES_FOLDER, 'wt1')
    fs.mkdirSync(gitWorktreeMeta, { recursive: true })
    fs.mkdirSync(worktreeDir, { recursive: true })
    fs.mkdirSync(otherRepo, { recursive: true })
    fs.writeFileSync(path.join(worktreeDir, '.git'), `gitdir: ${gitWorktreeMeta}\n`)

    const registry = new ConnectorRegistry([
      manifest('mail-svc', [{ verb: 'mail', waitsForOwner: true }]),
      manifest('no-secret-svc', [{ verb: 'nosec', waitsForOwner: true }])
    ])
    const runSpy = vi.fn(
      async (args: string[], ctx: ConnectorRunContext): Promise<ConnectorRunResult> => {
        if (args[0] === 'huge') {
          return { ok: true, text: 'x'.repeat(25_000), untrusted: true }
        }
        if (args[0] === 'fail-untrusted') {
          return { ok: false, exit: 0, text: 'external error body', untrusted: true }
        }
        if (args[0] === 'fail-code') {
          return { ok: false, exit: 7, text: 'boom' }
        }
        return {
          ok: true,
          text: `${ctx.account.label}:${ctx.secret ?? 'none'}:${args.join(' ')}`,
          untrusted: args[0] === 'read'
        }
      }
    )
    registry.register(
      makeDef({
        guessForButler: (args, accts) =>
          args.includes('hint-personal') ? accts.find((a) => a.id === 'a2') : undefined,
        guessForWorkspace: (wsKey, accts) =>
          wsKey === otherRepo ? accts.find((a) => a.id === 'a2') : undefined,
        run: runSpy
      })
    )
    registry.register(
      makeDef({
        id: 'no-secret-svc',
        name: 'No Secret Service',
        verb: 'nosec',
        requiresSecret: false,
        run: async (args, ctx) => ({
          ok: true,
          text: `${ctx.account.label}:${ctx.secret}:${args.join(' ')}`
        })
      })
    )

    const accounts = new ConnectorAccountStore({ file: () => file })
    accounts.addAccount({
      id: 'a1',
      connectorId: 'mail-svc',
      identityKey: 'work@example.test',
      label: 'Work',
      isDefault: true
    })
    accounts.addAccount({
      id: 'a2',
      connectorId: 'mail-svc',
      identityKey: 'personal@example.test',
      label: 'Personal'
    })
    accounts.addAccount({
      id: 'ns1',
      connectorId: 'no-secret-svc',
      identityKey: 'ns@example.test',
      label: 'Bridge',
      isDefault: true
    })
    const { store: secrets } = memorySecrets()
    await secrets.setSecret('mail-svc', 'a1', JSON.stringify({ token: 'tok-work' }))
    await secrets.setSecret('mail-svc', 'a2', JSON.stringify({ token: 'tok-personal' }))

    let pluginOn = false
    let confirmDecision: 'approved' | 'declined' = 'declined'
    let duringConfirmWait: (() => Promise<void> | void) | undefined
    const confirmSpy = vi.fn(
      async (_req: ExternalWriteRequest, execute?: () => Promise<ConnectorRunResult>) => {
        if (duringConfirmWait) await duringConfirmWait()
        if (confirmDecision !== 'approved') return { decision: confirmDecision } as const
        return { decision: 'approved' as const, result: await execute!() }
      }
    )

    const tabWorkspaces = new Map<string, string>([['pinned-tab', mainRepo]])
    const router = new ConnectorCommandRouter({
      registry,
      accounts,
      secrets,
      isPluginOn: () => pluginOn,
      isButler: (c) => c.tabId === 'butler-tab',
      workspaceOfTab: (tabId) => tabWorkspaces.get(tabId),
      confirmExternalWrite: confirmSpy
    })

    const wsCaller = makeCaller({ cwd: mainRepo, tabId: 'ws-tab' })
    const wtCaller = makeCaller({ cwd: worktreeDir, tabId: 'wt-tab' })
    const pinnedCallerRelocated = makeCaller({
      cwd: otherRepo,
      treeRoot: otherRepo,
      tabId: 'pinned-tab'
    })
    const remoteCaller = makeCaller({
      cwd: '/srv/remote-app',
      remoteHost: 'devbox',
      tabId: 'remote-tab'
    })
    const butlerCaller = makeCaller({ cwd: tmpDir, tabId: 'butler-tab' })

    expect(await router.dispatch('mail-svc', ['read', '1'], wsCaller)).toEqual({
      exit: 1,
      text: connectorTurnedOffMessage('Mail Service')
    })

    pluginOn = true
    expect(await router.dispatch('mail-svc', ['help'], wsCaller)).toEqual({
      exit: 0,
      text: 'Usage: koloft mail <read|draft|send>'
    })

    expect(await router.dispatch('mail-svc', ['accounts'], wsCaller)).toEqual({
      exit: 1,
      text: BUTLER_ONLY_ACCOUNTS_REFUSAL
    })
    const butlerAccounts = await router.dispatch('mail-svc', ['accounts'], butlerCaller)
    expect(butlerAccounts.exit).toBe(0)
    expect(butlerAccounts.text).toContain('Work (id: a1, ok, default)')
    expect(butlerAccounts.text).toContain('Personal (id: a2, ok)')

    expect(await router.dispatch('mail-svc', ['--account', 'Work', 'read', '1'], wsCaller)).toEqual(
      { exit: 1, text: accountFlagRefusedMessage('Mail Service') }
    )
    expect(await router.dispatch('mail-svc', ['read', '1'], wsCaller)).toEqual({
      exit: 1,
      text: noWorkspaceAccountMessage('Mail Service')
    })
    expect(await router.dispatch('mail-svc', ['read', '1'], remoteCaller)).toEqual({
      exit: 1,
      text: noWorkspaceAccountMessage('Mail Service')
    })

    const guessedWs = await router.dispatch(
      'mail-svc',
      ['draft', 'auto'],
      makeCaller({ cwd: otherRepo, tabId: 'other-tab' })
    )
    expect(guessedWs).toEqual({ exit: 0, text: 'Personal:{"token":"tok-personal"}:draft auto' })

    accounts.setBinding(mainRepo, 'mail-svc', 'a1')
    const pinnedHit = await router.dispatch('mail-svc', ['draft', 'pinned'], pinnedCallerRelocated)
    expect(pinnedHit).toEqual({ exit: 0, text: 'Work:{"token":"tok-work"}:draft pinned' })

    const emptySessionCaller = makeCaller({ cwd: mainRepo, treeRoot: '', sessionCwd: '' })
    expect(await router.dispatch('mail-svc', ['draft', 'escape'], emptySessionCaller)).toEqual({
      exit: 1,
      text: noWorkspaceAccountMessage('Mail Service')
    })

    const wtRead = await router.dispatch('mail-svc', ['read', '42'], wtCaller)
    expect(wtRead.exit).toBe(0)
    expect(wtRead.text.startsWith(`${UNTRUSTED_OUTPUT_NOTICE}\n`)).toBe(true)
    expect(wtRead.text).toContain('Work:{"token":"tok-work"}:read 42')

    accounts.setBinding(mainRepo, 'mail-svc', 'a2')
    expect(await router.dispatch('mail-svc', ['draft', 'note'], wsCaller)).toEqual({
      exit: 0,
      text: 'Personal:{"token":"tok-personal"}:draft note'
    })

    accounts.clearBinding(mainRepo, 'mail-svc')
    expect(await router.dispatch('mail-svc', ['draft', 'note'], wsCaller)).toEqual({
      exit: 1,
      text: noWorkspaceAccountMessage('Mail Service')
    })

    expect(await router.dispatch('mail-svc', ['draft', 'hi'], butlerCaller)).toEqual({
      exit: 0,
      text: 'Work:{"token":"tok-work"}:draft hi'
    })
    expect(await router.dispatch('mail-svc', ['draft', 'hint-personal'], butlerCaller)).toEqual({
      exit: 0,
      text: 'Personal:{"token":"tok-personal"}:draft hint-personal'
    })
    expect(
      await router.dispatch('mail-svc', ['--account', 'personal', 'draft', 'x'], butlerCaller)
    ).toEqual({ exit: 0, text: 'Personal:{"token":"tok-personal"}:draft x' })

    expect(await router.dispatch('no-secret-svc', ['draft', 'ok'], butlerCaller)).toEqual({
      exit: 0,
      text: 'Bridge:null:draft ok'
    })

    await secrets.deleteSecret('mail-svc', 'a1')
    expect(await router.dispatch('mail-svc', ['draft', 'hi'], butlerCaller)).toEqual({
      exit: 1,
      text: missingSecretMessage('Mail Service', 'Work')
    })
    await secrets.setSecret('mail-svc', 'a1', JSON.stringify({ token: 'tok-work' }))

    accounts.setStatus('a1', 'expired')
    expect(await router.dispatch('mail-svc', ['draft', 'hi'], butlerCaller)).toEqual({
      exit: 1,
      text: accountExpiredMessage('Mail Service', 'Work')
    })
    accounts.setStatus('a1', 'ok')

    runSpy.mockClear()
    confirmDecision = 'declined'
    expect(
      await router.dispatch('mail-svc', ['send', 'bob@example.test', 'hi'], butlerCaller)
    ).toEqual({ exit: 1, text: WRITE_DECLINED_REFUSAL })
    expect(runSpy).not.toHaveBeenCalled()

    confirmDecision = 'approved'
    duringConfirmWait = async () => {
      await secrets.setSecret('mail-svc', 'a1', JSON.stringify({ token: 'tok-rotated' }))
    }
    const approved = await router.dispatch(
      'mail-svc',
      ['send', 'bob@example.test', 'hi'],
      butlerCaller
    )
    expect(approved).toEqual({
      exit: 0,
      text: 'Work:{"token":"tok-rotated"}:send bob@example.test hi'
    })
    expect(runSpy).toHaveBeenCalledTimes(1)

    accounts.setBinding(mainRepo, 'mail-svc', 'a1')
    runSpy.mockClear()
    duringConfirmWait = () => {
      accounts.setBinding(mainRepo, 'mail-svc', 'a2')
    }
    const switchedDuringWait = await router.dispatch(
      'mail-svc',
      ['send', 'bob@example.test', 'stale'],
      wsCaller
    )
    expect(switchedDuringWait.exit).toBe(1)
    expect(switchedDuringWait.text).toContain('changed while waiting for confirmation')
    expect(runSpy).not.toHaveBeenCalled()

    duringConfirmWait = () => {
      pluginOn = false
    }
    const disabledDuringWait = await router.dispatch(
      'mail-svc',
      ['send', 'bob@example.test', 'off'],
      wsCaller
    )
    expect(disabledDuringWait).toEqual({
      exit: 1,
      text: connectorTurnedOffMessage('Mail Service')
    })
    expect(runSpy).not.toHaveBeenCalled()
    pluginOn = true
    duringConfirmWait = undefined

    const routerWithoutConfirm = new ConnectorCommandRouter({
      registry,
      accounts,
      secrets,
      isPluginOn: () => true,
      isButler: () => true
    })
    runSpy.mockClear()
    expect(
      await routerWithoutConfirm.dispatch(
        'mail-svc',
        ['send', 'bob@example.test', 'hi'],
        butlerCaller
      )
    ).toEqual({ exit: 1, text: WRITE_CONFIRMATION_UNAVAILABLE_REFUSAL })
    expect(runSpy).not.toHaveBeenCalled()

    const untrustedFail = await router.dispatch('mail-svc', ['fail-untrusted'], butlerCaller)
    expect(untrustedFail.exit).toBe(1)
    expect(untrustedFail.text.startsWith(`${UNTRUSTED_OUTPUT_NOTICE}\n`)).toBe(true)
    expect(untrustedFail.text).toContain('external error body')

    expect(await router.dispatch('mail-svc', ['fail-code'], butlerCaller)).toEqual({
      exit: 7,
      text: 'boom'
    })

    const huge = await router.dispatch('mail-svc', ['huge'], butlerCaller)
    expect(huge.exit).toBe(0)
    const startMatch = huge.text.match(/<<<KOLOFT-UNTRUSTED-START-([0-9a-f]{12})>>>/)
    expect(startMatch).not.toBeNull()
    expect(huge.text.endsWith(`<<<KOLOFT-UNTRUSTED-END-${startMatch![1]}>>>`)).toBe(true)
    expect(huge.text).toContain('[koloft: cut at 20000 characters]')
  })
})
