import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  NO_AI_ACCOUNT_SETUP_MESSAGE,
  workspaceConnectorsPromptLine,
  type ConnectorDefinition
} from '@core/connector'
import { PLUGIN_FORMAT_VERSION, type PluginManifest } from '@core/plugin'
import type { BackendAvailability, BackendId } from '@shared/types'
import {
  ConnectorAccountStore,
  ConnectorRegistry,
  pickSetupBackend,
  workspaceConnectorsPrompt
} from '../../src/main/connectors'

const ALL: BackendId[] = ['claude', 'codex', 'agy']

function pick(opts: {
  installed?: BackendId[]
  signedIn?: BackendId[]
  off?: BackendId[]
  preferred?: BackendId
}) {
  const installed = opts.installed ?? ALL
  return pickSetupBackend({
    backends: ALL,
    installed: ALL.map((id): BackendAvailability => ({
      id,
      available: installed.includes(id),
      ...(!installed.includes(id) && { reason: `${id} missing` })
    })),
    turnedOff: (b) => (opts.off?.includes(b) ? `${b} is off` : null),
    noUsableAccount: (b) => (opts.signedIn?.includes(b) ? null : `${b} has no account`),
    notInstalledLine: (b) => `${b} not installed`,
    pick: (usable) => {
      const preferred = opts.preferred ?? 'claude'
      return usable.has(preferred) ? preferred : [...usable][0]
    }
  })
}

describe('which agent a setup tab runs on', () => {
  it('the default agent when it is signed in, else the first other agent that is installed, on and signed in', () => {
    expect(pick({ signedIn: ['claude', 'codex'] })).toEqual({ ok: true, backend: 'claude' })
    expect(pick({ signedIn: ['codex'] })).toEqual({ ok: true, backend: 'codex' })
    expect(pick({ signedIn: ['claude', 'agy'], off: ['claude'] })).toEqual({
      ok: true,
      backend: 'agy'
    })
    expect(pick({ signedIn: ['claude', 'agy'], installed: ['agy'] })).toEqual({
      ok: true,
      backend: 'agy'
    })
  })

  it('no tab when no installed agent is signed in: the owner is told to sign in or paste the key', () => {
    expect(pick({ signedIn: [] })).toEqual({
      ok: false,
      code: 'no-ai-account',
      error: NO_AI_ACCOUNT_SETUP_MESSAGE
    })
    expect(pick({ signedIn: ['codex'], installed: ['claude'] })).toMatchObject({
      code: 'no-ai-account'
    })
  })

  it('when no agent is installed and on, it says why the default one cannot run', () => {
    expect(pick({ signedIn: ALL, installed: [] })).toEqual({
      ok: false,
      code: 'unavailable',
      error: 'claude missing'
    })
    expect(pick({ signedIn: ALL, off: ALL })).toEqual({
      ok: false,
      code: 'unavailable',
      error: 'claude is off'
    })
  })
})

describe('the connector line a session in a workspace is told', () => {
  let tmpDir: string
  let wsA: string
  let wsB: string

  beforeEach(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-ws-connectors-')))
    wsA = path.join(tmpDir, 'ws-a')
    wsB = path.join(tmpDir, 'ws-b')
    fs.mkdirSync(wsA)
    fs.mkdirSync(wsB)
  })

  afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

  function connector(id: string, name: string, verb: string) {
    const manifest: PluginManifest = {
      formatVersion: PLUGIN_FORMAT_VERSION,
      id,
      name,
      does: name,
      mandatory: false,
      needs: [],
      kind: 'connector',
      commands: [{ verb, waitsForOwner: true }]
    }
    const def: ConnectorDefinition = {
      id,
      name,
      verb,
      help: '',
      checkHealth: async () => 'ok',
      classify: () => ({ tier: 'read' }),
      run: async () => ({ ok: true, text: '' })
    }
    return { manifest, def }
  }

  it('names each connector assigned to the workspace and its koloft command, once also when it uses several of its accounts; a workspace with none, a connector switched off or an assignment removed is not told', () => {
    const mail = connector('mail-svc', 'Mail Service', 'mail')
    const chat = connector('chat-svc', 'Chat Service', 'chat')
    const registry = new ConnectorRegistry([mail.manifest, chat.manifest])
    registry.register(mail.def)
    registry.register(chat.def)
    const accounts = new ConnectorAccountStore({ file: () => path.join(tmpDir, 'c.json') })
    accounts.addAccount({ id: 'm1', connectorId: 'mail-svc', identityKey: 'm', label: 'm' })
    accounts.addAccount({ id: 'm2', connectorId: 'mail-svc', identityKey: 'm2', label: 'm2' })
    accounts.addAccount({ id: 'c1', connectorId: 'chat-svc', identityKey: 'c', label: 'c' })
    accounts.setAccountsIn(wsA, 'mail-svc', ['m1', 'm2'])
    accounts.setAccountsIn(wsA, 'chat-svc', ['c1'])
    const off = new Set<string>()
    const lineFor = (ws: string): string | undefined =>
      workspaceConnectorsPrompt(ws, { registry, accounts, isPluginOn: (id) => !off.has(id) })

    expect(lineFor(wsA)).toBe(
      workspaceConnectorsPromptLine([
        { name: 'Mail Service', verb: 'mail' },
        { name: 'Chat Service', verb: 'chat' }
      ])
    )
    expect(lineFor(wsB)).toBeUndefined()

    off.add('chat-svc')
    expect(lineFor(wsA)).toContain('Mail Service')
    expect(lineFor(wsA)).not.toContain('Chat Service')

    accounts.setAccountsIn(wsA, 'mail-svc', [])
    expect(lineFor(wsA)).toBeUndefined()

    off.clear()
    accounts.removeAccount('c1')
    expect(lineFor(wsA)).toBeUndefined()
  })
})
