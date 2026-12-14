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
  noWorkspaceAccountMessage,
  type ConnectorAccountMeta,
  type ConnectorDefinition,
  type ConnectorHealthResult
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
  type ConnectorSecretBackend,
  type ExternalWriteRequest
} from '../../src/main/connectors'

function manifest(id: string, commands: PluginManifest['commands']): PluginManifest {
  return {
    formatVersion: PLUGIN_FORMAT_VERSION,
    id,
    name: `Service ${id}`,
    does: 'Test connector',
    mandatory: false,
    needs: [],
    kind: 'connector',
    commands
  }
}

function makeCaller(opts: {
  cwd: string
  treeRoot?: string
  remoteHost?: string
  tabId?: string
}): AgentCaller {
  const session: SessionInfo = {
    tabId: opts.tabId ?? 'tab-1',
    backendId: 'claude',
    host: opts.remoteHost ? 'ssh' : 'local',
    sessionId: 'sess-1',
    title: 'Session',
    cwd: opts.cwd,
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
    classify: (args, account) => {
      if (args[0] === 'send') {
        return {
          tier: 'external-write',
          preview: {
            accountLabel: account.label,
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
  it('accepts a connector whose verb declares waitsForOwner: true and rejects one without it', () => {
    const plugins = [
      manifest('mail-svc', [{ verb: 'mail', waitsForOwner: true }]),
      manifest('bad-svc', [{ verb: 'bad' }])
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
      registry.register(makeDef({ id: 'missing-svc', name: 'Missing', verb: 'missing' }))
    ).toThrow(/no matching plugin manifest/)

    expect(() => registry.register(makeDef({ id: 'mail-svc', verb: 'other' }))).toThrow(
      /already registered/
    )
  })
})

describe('ConnectorAccountStore', () => {
  it('persists accounts and bindings with 0600 mode, maintains a single isDefault, and increments authEpoch on reconnect', () => {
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
    expect(second.isDefault).toBe(true)
    expect(store.getAccount('a1')?.isDefault).toBe(false)

    expect(() =>
      store.addAccount({
        connectorId: 'mail-svc',
        identityKey: 'work@example.test',
        label: 'Dup'
      })
    ).toThrow(/already has an account/)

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

  it('inherits bindings from the main workspace for local git worktrees and remote worktrees, and cleans up on workspace removal', () => {
    const file = path.join(tmpDir, 'connectors.json')
    const mainRepo = path.join(tmpDir, 'repo')
    const gitWorktreeMeta = path.join(mainRepo, '.git', 'worktrees', 'feat-1')
    const worktreeDir = path.join(mainRepo, '.claude', 'worktrees', 'feat-1')
    fs.mkdirSync(gitWorktreeMeta, { recursive: true })
    fs.mkdirSync(worktreeDir, { recursive: true })
    fs.writeFileSync(path.join(worktreeDir, '.git'), `gitdir: ${gitWorktreeMeta}\n`)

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

    const remoteMain = formatRemoteKey('devbox', '/srv/project')
    const remoteWorktree = formatRemoteKey(
      'devbox',
      `/srv/project/${SESSION_WORKTREES_FOLDER}/branch-a`
    )
    store.setBinding(remoteMain, 'mail-svc', 'a1')
    expect(store.getBinding(remoteWorktree, 'mail-svc')).toBe('a1')
    expect(store.workspacesUsingAccount('a1').sort()).toEqual([mainRepo, remoteMain].sort())

    expect(store.removeWorkspaceBindings(mainRepo)).toBe(true)
    expect(store.getBinding(worktreeDir, 'mail-svc')).toBeUndefined()

    const { removed, clearedWorkspaces } = store.removeAccount('a1')
    expect(removed?.id).toBe('a1')
    expect(clearedWorkspaces).toEqual([remoteMain])
    expect(store.getBinding(remoteMain, 'mail-svc')).toBeUndefined()
  })
})

describe('ConnectorAccountChecks', () => {
  it('never marks offline or unknown as expired, debounces per account for 60s, and fires onExpired/onReconnected/onSweepDone accurately', async () => {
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
    const { store: secrets } = memorySecrets()
    await secrets.setSecret('mail-svc', 'a1', JSON.stringify({ token: 't1' }))

    let clock = 100_000
    const expired: ConnectorAccountMeta[] = []
    const reconnected: ConnectorAccountMeta[] = []
    let sweeps = 0
    const checks = new ConnectorAccountChecks({
      registry,
      accounts,
      secrets,
      now: () => clock,
      onExpired: (a) => expired.push(a),
      onReconnected: (a) => reconnected.push(a),
      onSweepDone: () => {
        sweeps++
      }
    })

    await checks.checkAll()
    expect(accounts.getAccount('a1')?.offline).toBe(true)
    expect(accounts.getAccount('a1')?.status).toBe('ok')
    expect(expired).toEqual([])
    expect(sweeps).toBe(1)

    clock += 10_000
    healthResult = 'expired'
    await checks.checkOne('a1')
    expect(checkHealth).toHaveBeenCalledTimes(1)
    expect(accounts.getAccount('a1')?.status).toBe('ok')

    clock += 60_000
    shouldThrow = true
    await checks.checkOne('a1')
    expect(checkHealth).toHaveBeenCalledTimes(2)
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
    expect(reconnected.map((a) => a.id)).toEqual(['a1'])
  })
})

describe('ConnectorCommandRouter', () => {
  it('enforces switch, butler-only accounts, --account isolation, live binding updates, worktree inheritance, expiry, confirmation slot, truncation and untrusted wrapping', async () => {
    const file = path.join(tmpDir, 'connectors.json')
    const mainRepo = path.join(tmpDir, 'app')
    const gitWorktreeMeta = path.join(mainRepo, '.git', 'worktrees', 'wt1')
    const worktreeDir = path.join(mainRepo, '.claude', 'worktrees', 'wt1')
    fs.mkdirSync(gitWorktreeMeta, { recursive: true })
    fs.mkdirSync(worktreeDir, { recursive: true })
    fs.writeFileSync(path.join(worktreeDir, '.git'), `gitdir: ${gitWorktreeMeta}\n`)

    const registry = new ConnectorRegistry([
      manifest('mail-svc', [{ verb: 'mail', waitsForOwner: true }])
    ])
    const runSpy = vi.fn(async (args: string[], ctx: { account: ConnectorAccountMeta }) => {
      if (args[0] === 'huge') {
        return { ok: true, text: 'x'.repeat(25_000), untrusted: true }
      }
      return {
        ok: true,
        text: `${ctx.account.label}:${args.join(' ')}`,
        untrusted: args[0] === 'read'
      }
    })
    registry.register(
      makeDef({
        guessForButler: (args, accts) =>
          args.includes('hint-personal') ? accts.find((a) => a.id === 'a2') : undefined,
        run: runSpy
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
    const { store: secrets } = memorySecrets()
    await secrets.setSecret('mail-svc', 'a1', JSON.stringify({ token: 'tok-work' }))
    await secrets.setSecret('mail-svc', 'a2', JSON.stringify({ token: 'tok-personal' }))

    let pluginOn = false
    let confirmResult: 'approved' | 'declined' | null = null
    const confirmSpy = vi.fn(async (_req: ExternalWriteRequest) => confirmResult ?? 'declined')
    const router = new ConnectorCommandRouter({
      registry,
      accounts,
      secrets,
      isPluginOn: () => pluginOn,
      isButler: (c) => c.tabId === 'butler-tab',
      confirmExternalWrite: confirmSpy
    })

    const wsCaller = makeCaller({ cwd: mainRepo, tabId: 'ws-tab' })
    const wtCaller = makeCaller({ cwd: worktreeDir, tabId: 'wt-tab' })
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

    accounts.setBinding(mainRepo, 'mail-svc', 'a1')
    const wtRead = await router.dispatch('mail-svc', ['read', '42'], wtCaller)
    expect(wtRead.exit).toBe(0)
    expect(wtRead.text.startsWith(`${UNTRUSTED_OUTPUT_NOTICE}\n`)).toBe(true)
    expect(wtRead.text).toContain('Work:read 42')

    accounts.setBinding(mainRepo, 'mail-svc', 'a2')
    const liveSwitch = await router.dispatch('mail-svc', ['draft', 'note'], wsCaller)
    expect(liveSwitch).toEqual({ exit: 0, text: 'Personal:draft note' })

    accounts.clearBinding(mainRepo, 'mail-svc')
    expect(await router.dispatch('mail-svc', ['draft', 'note'], wsCaller)).toEqual({
      exit: 1,
      text: noWorkspaceAccountMessage('Mail Service')
    })

    const butlerDefault = await router.dispatch('mail-svc', ['draft', 'hi'], butlerCaller)
    expect(butlerDefault).toEqual({ exit: 0, text: 'Work:draft hi' })
    const butlerGuessed = await router.dispatch(
      'mail-svc',
      ['draft', 'hint-personal'],
      butlerCaller
    )
    expect(butlerGuessed).toEqual({ exit: 0, text: 'Personal:draft hint-personal' })
    const butlerExplicit = await router.dispatch(
      'mail-svc',
      ['--account', 'personal', 'draft', 'x'],
      butlerCaller
    )
    expect(butlerExplicit).toEqual({ exit: 0, text: 'Personal:draft x' })

    accounts.setStatus('a1', 'expired')
    expect(await router.dispatch('mail-svc', ['draft', 'hi'], butlerCaller)).toEqual({
      exit: 1,
      text: accountExpiredMessage('Mail Service', 'Work')
    })
    accounts.setStatus('a1', 'ok')

    runSpy.mockClear()
    confirmResult = 'declined'
    const declined = await router.dispatch(
      'mail-svc',
      ['send', 'bob@example.test', 'hi'],
      butlerCaller
    )
    expect(declined).toEqual({ exit: 1, text: WRITE_DECLINED_REFUSAL })
    expect(runSpy).not.toHaveBeenCalled()

    confirmResult = 'approved'
    const approved = await router.dispatch(
      'mail-svc',
      ['send', 'bob@example.test', 'hi'],
      butlerCaller
    )
    expect(approved).toEqual({ exit: 0, text: 'Work:send bob@example.test hi' })
    expect(runSpy).toHaveBeenCalledTimes(1)

    const routerWithoutConfirm = new ConnectorCommandRouter({
      registry,
      accounts,
      secrets,
      isPluginOn: () => true,
      isButler: () => true
    })
    runSpy.mockClear()
    const blocked = await routerWithoutConfirm.dispatch(
      'mail-svc',
      ['send', 'bob@example.test', 'hi'],
      butlerCaller
    )
    expect(blocked).toEqual({ exit: 1, text: WRITE_CONFIRMATION_UNAVAILABLE_REFUSAL })
    expect(runSpy).not.toHaveBeenCalled()

    const huge = await router.dispatch('mail-svc', ['huge'], butlerCaller)
    expect(huge.exit).toBe(0)
    const startMatch = huge.text.match(/<<<KOLOFT-UNTRUSTED-START-([0-9a-f]{12})>>>/)
    expect(startMatch).not.toBeNull()
    expect(huge.text.endsWith(`<<<KOLOFT-UNTRUSTED-END-${startMatch![1]}>>>`)).toBe(true)
    expect(huge.text).toContain('[koloft: cut at 20000 characters]')
  })
})
