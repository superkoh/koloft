import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import fs from 'fs'
import path from 'path'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-accounts-'))
  return { app: { getPath: () => base, getName: () => 'koloft', isPackaged: false } }
})

const security = vi.hoisted(() => ({
  exitCode: (() => 44) as (args: string[]) => number | null
}))

vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('child_process')>()),
  execFile: (
    _cmd: string,
    args: string[],
    _opts: unknown,
    done: (err: Error | null, stdout: string) => void
  ) => {
    const code = security.exitCode(args)
    done(code === 0 ? null : Object.assign(new Error('security failed'), { code }), '')
  }
}))

import { app } from 'electron'
import { loadSettings, saveSettings, rereadSettingsOnNextLoad } from '../../src/main/settings'
import { BackgroundFile, FOLDER_OF_HALF_WRITTEN_FILES } from '../../src/main/backgroundFile'
import {
  keychainRead,
  keychainWrite,
  keychainDelete,
  gitTokenRead,
  gitTokenWrite,
  gitTokenDelete,
  connectorSecretRead,
  connectorSecretWrite,
  connectorSecretDelete,
  listAccounts,
  upsertAccountMeta,
  removeAccountMeta,
  setAccountEnabled,
  validateNewAccount,
  recordProbeOutcome,
  resetProbeOutcomeState
} from '../../src/main/accounts'
import { recordFableCapability } from '../../src/agents/claude/main/claudeAccounts'
import {
  connectorKeychainService,
  gitKeychainService,
  keychainNamespace,
  keychainService,
  type AccountMeta
} from '../../src/shared/types'
import { ConnectorSecretStore } from '../../src/main/connectors'

const userData = app.getPath('userData')
const settingsFile = path.join(userData, 'settings.json')
const fixtureFile = path.join(userData, 'keychain-fixture.json')

const ENV_KEYS = ['KOLOFT_TEST_BACKGROUND', 'KOLOFT_KEYCHAIN_FILE'] as const
const savedEnv: Record<string, string | undefined> = {}
for (const k of ENV_KEYS) savedEnv[k] = process.env[k]

function meta(p: Partial<AccountMeta>): AccountMeta {
  return {
    name: 'acct',
    kind: 'oauth',
    enabled: true,
    fable: 'unknown',
    status: 'ok',
    addedAt: 1,
    ...p
  }
}

beforeEach(async () => {
  await BackgroundFile.whenAllWritten()
  fs.rmSync(settingsFile, { force: true })
  rereadSettingsOnNextLoad()
  fs.rmSync(fixtureFile, { force: true })
  resetProbeOutcomeState()
  security.exitCode = () => 44
  process.env.KOLOFT_TEST_BACKGROUND = '1'
  process.env.KOLOFT_KEYCHAIN_FILE = fixtureFile
})

afterAll(async () => {
  await BackgroundFile.whenAllWritten()
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  fs.rmSync(userData, { recursive: true, force: true })
})

describe('U3 · registry persistence', () => {
  it('add / toggle / remove merge into settings.json and survive a reload', () => {
    upsertAccountMeta(meta({ name: 'bravo' }))
    upsertAccountMeta(meta({ name: 'alpha' }))
    expect(
      loadSettings()
        .accounts.map((a) => a.name)
        .sort()
    ).toEqual(['alpha', 'bravo'])

    setAccountEnabled('bravo', 'oauth', false)
    expect(listAccounts().find((a) => a.name === 'bravo')?.enabled).toBe(false)

    removeAccountMeta('alpha', 'oauth')
    expect(listAccounts().map((a) => a.name)).toEqual(['bravo'])
  })

  it('updating an account keeps its POSITION; only new ones append (a probe must not move a row under the cursor)', () => {
    for (const n of ['alpha', 'bravo', 'charlie']) upsertAccountMeta(meta({ name: n }))
    upsertAccountMeta(meta({ name: 'bravo', status: 'expired' }))
    upsertAccountMeta(meta({ name: 'alpha', fable: 'yes' }))
    expect(listAccounts().map((a) => a.name)).toEqual(['alpha', 'bravo', 'charlie'])
    upsertAccountMeta(meta({ name: 'api', kind: 'apikey' }))
    expect(listAccounts().map((a) => a.name)).toEqual(['alpha', 'bravo', 'charlie', 'api'])
  })

  it('custom entries survive only with a valid http(s) URL and a safe model id (both land in shell exports in the shim)', async () => {
    saveSettings({})
    await BackgroundFile.whenAllWritten()
    const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
    const base = { kind: 'custom', enabled: true, fable: 'unknown', status: 'ok', addedAt: 1 }
    raw.accounts = [
      { ...base, name: 'good', baseUrl: 'https://ok.test/api', model: 'glm-5.2[1m]' },
      { ...base, name: 'nourl' },
      { ...base, name: 'badscheme', baseUrl: 'file:///etc/passwd' },
      { ...base, name: 'quoted', baseUrl: 'https://x.test/"; rm -rf $HOME; #' },
      { ...base, name: 'badmodel', baseUrl: 'https://ok.test', model: 'a"; touch /tmp/pwned; #' }
    ]
    fs.writeFileSync(settingsFile, JSON.stringify(raw))
    rereadSettingsOnNextLoad()
    const kept = loadSettings().accounts
    expect(kept.map((a) => a.name)).toEqual(['good', 'badmodel'])
    expect(kept[0].model).toBe('glm-5.2[1m]')
    expect(kept[1].model).toBeUndefined()
  })

  it('saveSettings writes atomically: no half-written file remains, content is complete JSON', async () => {
    upsertAccountMeta(meta({ name: 'bravo' }))
    await BackgroundFile.whenAllWritten()
    expect(fs.readdirSync(path.join(userData, FOLDER_OF_HALF_WRITTEN_FILES))).toEqual([])
    const parsed = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
    expect(parsed.accounts).toHaveLength(1)
  })

  it('LEAK ASSERTION: settings.json never contains sk-ant bytes', async () => {
    await keychainWrite('oauth', 'bravo', 'sk-ant-oat01-SUPER-SECRET')
    upsertAccountMeta(meta({ name: 'bravo' }))
    await BackgroundFile.whenAllWritten()
    expect(fs.readFileSync(settingsFile, 'utf8')).not.toContain('sk-ant')
  })

  it('settings.json is read once: later loads and saves never read it again, each load hands back its own copy, and a save is seen by the next load', () => {
    const reads = vi.spyOn(fs, 'readFileSync')
    loadSettings().accounts.push(meta({ name: 'only-in-a-copy' }))
    expect(loadSettings().accounts).toEqual([])
    saveSettings({ keepAwake: false })
    expect(loadSettings().keepAwake).toBe(false)
    saveSettings({ keepAwake: true })
    expect(loadSettings().keepAwake).toBe(true)
    expect(reads.mock.calls.filter(([p]) => p === settingsFile)).toHaveLength(1)
    reads.mockRestore()
  })

  it('hostile entries on disk are dropped on load (names reach a shell)', async () => {
    saveSettings({})
    await BackgroundFile.whenAllWritten()
    const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
    raw.accounts = [
      { name: 'ok-name', kind: 'oauth', enabled: true, fable: 'unknown', status: 'ok', addedAt: 1 },
      { name: 'bad;rm -rf $HOME', kind: 'oauth', enabled: true },
      { name: 'ok-name', kind: 'oauth', enabled: true },
      { name: 'x'.repeat(64), kind: 'oauth', enabled: true },
      { name: 'other', kind: 'not-a-kind', enabled: true }
    ]
    fs.writeFileSync(settingsFile, JSON.stringify(raw))
    rereadSettingsOnNextLoad()
    expect(loadSettings().accounts.map((a) => a.name)).toEqual(['ok-name'])
  })
})

describe('U3 · name validation (main-side)', () => {
  it.each(['a b', 'a"b', 'a$b', 'a`b`', 'a[31m', '', '.dot-start', 'x'.repeat(33)])(
    'rejects %j',
    (bad) => {
      expect(validateNewAccount(bad as string, 'oauth')).toBe('invalid-name')
    }
  )

  it('rejects duplicates case-insensitively within a kind, allows across kinds', () => {
    upsertAccountMeta(meta({ name: 'Bravo' }))
    expect(validateNewAccount('bravo', 'oauth')).toBe('duplicate')
    expect(validateNewAccount('bravo', 'apikey')).toBe('ok')
  })
})

describe('U3 · per-build keychain namespace', () => {
  it("a production build keeps the historical service names — a change orphans every shipped install's credentials", () => {
    expect(keychainService('koloft', 'oauth')).toBe('koloft-claude-oauth')
    expect(keychainService('koloft', 'apikey')).toBe('koloft-anthropic-api')
    expect(keychainService('koloft', 'custom')).toBe('koloft-custom-endpoint')
  })

  it('each build gets a Keychain namespace of its own: it keeps dev, beta and production apart, and is not a security line', () => {
    expect(
      new Set(['koloft-dev', 'koloft-beta', 'koloft'].map((n) => keychainNamespace(n))).size
    ).toBe(3)
    expect(keychainService('koloft-dev', 'oauth')).toBe('koloft-dev-claude-oauth')
    expect(keychainService('koloft-beta', 'oauth')).toBe('koloft-beta-claude-oauth')
    expect(keychainService('koloft-dev', 'oauth')).not.toBe(keychainService('koloft', 'oauth'))
  })

  it.each(['koloft', 'Koloft', 'koloft2', '', 'something-else', 'koloft-'])(
    'unrecognised app name %j falls back to the production namespace, so a rename never orphans stored tokens',
    (n) => {
      expect(keychainNamespace(n as string)).toBe('koloft')
    }
  )

  it("never yields a name that could break out of the shim's bash assignment", () => {
    for (const n of ['koloft-dev', 'koloft-beta', 'koloft', 'koloft-a"; rm -rf $HOME; #']) {
      expect(keychainNamespace(n)).toMatch(/^[a-z0-9-]+$/)
    }
  })
})

describe('U3 · keychain adapter seams', () => {
  it('fixture roundtrip: write → read → delete, file mode 0600', async () => {
    expect(await keychainWrite('oauth', 'bravo', 'tok-1')).toBe(true)
    expect(await keychainRead('oauth', 'bravo')).toBe('tok-1')
    expect(await keychainRead('apikey', 'bravo')).toBeNull()
    const mode = fs.statSync(fixtureFile).mode & 0o777
    expect(mode).toBe(0o600)
    await keychainDelete('oauth', 'bravo')
    expect(await keychainRead('oauth', 'bravo')).toBeNull()
  })

  it("a git account's token lives in its own per-host slot, apart from a Claude account of the same name", async () => {
    await keychainWrite('oauth', 'bravo', 'claude-tok')
    expect(await gitTokenWrite('github.com', 'bravo', 'gho_1')).toBe(true)
    const stored = JSON.parse(fs.readFileSync(fixtureFile, 'utf8'))
    expect(stored[gitKeychainService('koloft', 'github.com')]).toEqual({ bravo: 'gho_1' })
    expect(await gitTokenRead('github.com', 'bravo')).toBe('gho_1')
    await gitTokenDelete('github.com', 'bravo')
    expect(await gitTokenRead('github.com', 'bravo')).toBeNull()
    expect(await keychainRead('oauth', 'bravo')).toBe('claude-tok')
  })

  it('stores connector secrets in a per-connector Keychain service apart from agent and git tokens', async () => {
    const payload = JSON.stringify({ accessToken: 'tok-abc', refreshToken: 'ref-xyz' })
    expect(connectorKeychainService('koloft-dev', 'mail-svc')).toBe('koloft-dev-connector-mail-svc')
    expect(await connectorSecretWrite('mail-svc', 'acc-1', payload)).toBe(true)
    const stored = JSON.parse(fs.readFileSync(fixtureFile, 'utf8'))
    expect(stored[connectorKeychainService('koloft', 'mail-svc')]).toEqual({ 'acc-1': payload })
    expect(await connectorSecretRead('mail-svc', 'acc-1')).toBe(payload)
    const secretStore = new ConnectorSecretStore()
    expect(await secretStore.getSecret('mail-svc', 'acc-1')).toBe(payload)
    expect(await secretStore.deleteSecret('mail-svc', 'acc-1')).toBe(true)
    expect(await connectorSecretRead('mail-svc', 'acc-1')).toBeNull()
    expect(await connectorSecretDelete('mail-svc', 'acc-1')).toBe(true)
    expect(await connectorSecretRead('', 'acc-1')).toBeNull()
    expect(await connectorSecretWrite('mail-svc', '', payload)).toBe(false)
    expect(await connectorSecretDelete('', '')).toBe(false)
  })

  it('outside test mode the fixture is IGNORED (production refuses the plaintext seam)', async () => {
    fs.writeFileSync(fixtureFile, JSON.stringify({ 'koloft-claude-oauth': { bravo: 'tok-x' } }))
    delete process.env.KOLOFT_TEST_BACKGROUND
    expect(await keychainRead('oauth', 'bravo')).toBeNull()
  })

  it('a delete reports the secret gone when it was removed or was never there, and not gone when the write fails', async () => {
    await keychainWrite('oauth', 'bravo', 'tok-1')
    expect(await keychainDelete('oauth', 'bravo')).toBe(true)
    expect(await keychainDelete('agy-home', 'never-stored')).toBe(true)
    await keychainWrite('agy-home', 'kept', 'AIza-kept')
    fs.chmodSync(fixtureFile, 0o400)
    try {
      expect(await keychainDelete('agy-home', 'kept')).toBe(false)
    } finally {
      fs.chmodSync(fixtureFile, 0o600)
    }
    expect(await keychainRead('agy-home', 'kept')).toBe('AIza-kept')
  })

  it('outside test mode a delete counts a removed entry and one security reports as not there (exit 44) as gone, and a locked, cancelled or timed-out Keychain as not removed', async () => {
    delete process.env.KOLOFT_TEST_BACKGROUND
    security.exitCode = () => 0
    expect(await keychainDelete('agy-home', 'stored')).toBe(true)

    security.exitCode = (args) => (args[0] === 'delete-generic-password' ? 44 : 0)
    expect(await keychainDelete('agy-home', 'deleted-by-the-other-click')).toBe(true)

    for (const refusal of [51, 1, null]) {
      security.exitCode = () => refusal
      expect(await keychainDelete('agy-home', 'locked')).toBe(false)
    }
  })
})

describe('U3 · 401 double-confirm / heal (only 401 ever mutates status)', () => {
  beforeEach(() => {
    upsertAccountMeta(meta({ name: 'bravo' }))
  })

  it('a lone 401 is a flap: status unchanged', () => {
    expect(recordProbeOutcome('bravo', 'oauth', '401')).toBe('ok')
    expect(listAccounts()[0].status).toBe('ok')
  })

  it('two consecutive 401s → expired; a later success heals back to ok', () => {
    recordProbeOutcome('bravo', 'oauth', '401')
    expect(recordProbeOutcome('bravo', 'oauth', '401')).toBe('expired')
    expect(listAccounts()[0].status).toBe('expired')
    expect(recordProbeOutcome('bravo', 'oauth', 'ok')).toBe('ok')
    expect(listAccounts()[0].status).toBe('ok')
  })

  it('a plain failure BREAKS the 401 chain (401, fail, 401 ≠ expired)', () => {
    recordProbeOutcome('bravo', 'oauth', '401')
    recordProbeOutcome('bravo', 'oauth', 'fail')
    recordProbeOutcome('bravo', 'oauth', '401')
    expect(listAccounts()[0].status).toBe('ok')
  })

  it('plain failures never mutate status, and enabled stays untouched throughout', () => {
    setAccountEnabled('bravo', 'oauth', true)
    recordProbeOutcome('bravo', 'oauth', 'fail')
    recordProbeOutcome('bravo', 'oauth', '401')
    recordProbeOutcome('bravo', 'oauth', '401')
    const a = listAccounts()[0]
    expect(a.status).toBe('expired')
    expect(a.enabled).toBe(true)
  })
})

describe('U3 · fable capability + §08 downgrade clock', () => {
  it("a 'no' verdict stamps fableCheckedAt", () => {
    upsertAccountMeta(meta({ name: 'acct' }))
    recordFableCapability('acct', 'oauth', 'no', 555)
    const a = listAccounts()[0]
    expect(a.fable).toBe('no')
    expect(a.fableCheckedAt).toBe(555)
  })

  it("a repeat 'no' RESTAMPS — the weekly retry measures from the LAST verdict", () => {
    upsertAccountMeta(meta({ name: 'acct', fable: 'no', fableCheckedAt: 555 }))
    recordFableCapability('acct', 'oauth', 'no', 999)
    expect(listAccounts()[0].fableCheckedAt).toBe(999)
  })

  it("a 'yes' verdict flips the badge back", () => {
    upsertAccountMeta(meta({ name: 'acct', fable: 'no', fableCheckedAt: 555 }))
    recordFableCapability('acct', 'oauth', 'yes', 999)
    expect(listAccounts()[0].fable).toBe('yes')
  })

  it('fableCheckedAt survives the settings sanitizer; non-numeric garbage is dropped', async () => {
    saveSettings({})
    await BackgroundFile.whenAllWritten()
    const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
    const base = { kind: 'oauth', enabled: true, fable: 'no', status: 'ok', addedAt: 1 }
    raw.accounts = [
      { ...base, name: 'good', fableCheckedAt: 123 },
      { ...base, name: 'evil', fableCheckedAt: 'DROP TABLE' }
    ]
    fs.writeFileSync(settingsFile, JSON.stringify(raw))
    rereadSettingsOnNextLoad()
    const accs = loadSettings().accounts
    expect(accs.find((a) => a.name === 'good')?.fableCheckedAt).toBe(123)
    expect(accs.find((a) => a.name === 'evil')?.fableCheckedAt).toBeUndefined()
  })
})

describe('U4 · accounts:add IPC wiring', () => {
  it('the preload forwards the endpoint argument to main (a drop would save the account silently without it)', () => {
    const root = path.resolve(__dirname, '../..')
    const preload = fs.readFileSync(path.join(root, 'src/preload/index.ts'), 'utf8')
    const call = preload.match(
      /add:\s*\(([^)]*)\)\s*=>\s*ipcRenderer\.invoke\(CH\.accounts\.add,([^)]*)\)/
    )
    expect(call, 'accounts.add is not a direct ipcRenderer.invoke').not.toBeNull()
    const params = call![1].split(',').map((s) => s.trim())
    const forwarded = call![2].split(',').map((s) => s.trim())
    expect(params).toEqual(['name', 'kind', 'secret', 'endpoint'])
    expect(forwarded).toEqual(params)
  })
})
