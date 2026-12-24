import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { spawnSync } from 'child_process'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-git-remove-'))
  return { app: { getPath: () => base, getName: () => 'koloft', isPackaged: false } }
})

import { app } from 'electron'
import { gitTokenRead, gitTokenWrite } from '../../src/main/accounts'
import { GitAccountService } from '../../src/main/gitAccountService'
import { listGitAccounts } from '../../src/main/gitAccounts'
import { fileNameOf } from '../../src/main/gitConfigFile'
import type { MachineRun } from '../../src/main/gitMachineAccounts'
import { REMOTE_GIT_DIR, remoteShCommand } from '../../src/main/remote/install'
import type { RunResult } from '../../src/main/remote/ssh'
import { rereadSettingsOnNextLoad, saveSettings } from '../../src/main/settings'
import { BackgroundFile } from '../../src/main/backgroundFile'
import { tempFolderGoneAfterTheTest } from './helpers/tempFolder'
import type { GitAccount } from '../../src/shared/types'

const MACHINE = 'devbox'
const SSH_REFUSED = 'ssh: connect to host devbox port 22: Connection refused'

const carol: GitAccount = {
  id: 'git.example.com/carol',
  platform: 'other',
  url: 'https://git.example.com',
  host: 'git.example.com',
  login: 'carol',
  default: true,
  status: 'ok',
  addedAt: 1
}

const dave: GitAccount = {
  id: 'gitlab.com/dave',
  platform: 'gitlab',
  url: 'https://gitlab.com',
  host: 'gitlab.com',
  login: 'dave',
  gcmNamespace: 'koloft-test-dave',
  default: true,
  status: 'ok',
  addedAt: 1
}
const DAVE_SIGN_IN = { username: 'oauth2', password: 'dave-oauth-token' }
const FAKE_GCM = path.join(__dirname, '..', 'e2e', 'fixtures', 'fake-gcm.js')

let machineHome: string
let machine: 'up' | 'down' | 'silent'

function tokenFile(): string {
  return path.join(machineHome, REMOTE_GIT_DIR, 'secrets', fileNameOf(carol.id))
}

const runOnMachine: MachineRun = async (_m, script, args = [], opts = {}) => {
  if (machine === 'silent') return new Promise<RunResult>(() => {})
  if (machine === 'down') return { code: 255, stdout: '', stderr: `${SSH_REFUSED}\n` }
  const r = spawnSync('sh', ['-c', remoteShCommand(script, args)], {
    env: { PATH: '/usr/bin:/bin', HOME: machineHome, GIT_CONFIG_NOSYSTEM: '1' },
    input: opts.input ?? '',
    encoding: 'utf8',
    cwd: machineHome
  })
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

function service(): GitAccountService {
  const userData = app.getPath('userData')
  return new GitAccountService({
    userData,
    requestDir: path.join(userData, 'requests'),
    gitHelper: '/usr/bin/true',
    ghBin: undefined,
    gcmBin: undefined,
    gcmNamespacePrefix: 'koloft-test',
    baseEnv: async () => ({}),
    repoOf: async () => null,
    openInBrowser: () => {},
    progress: () => {},
    accountsChanged: () => {},
    picksChanged: () => {},
    runOnMachine
  })
}

beforeEach(async () => {
  await BackgroundFile.whenAllWritten()
  machineHome = fs.realpathSync(
    tempFolderGoneAfterTheTest('koloft-machine-', () => BackgroundFile.whenAllWritten())
  )
  fs.mkdirSync(path.dirname(tokenFile()), { recursive: true })
  fs.writeFileSync(tokenFile(), 'carol-token')
  rereadSettingsOnNextLoad()
  saveSettings({
    gitMachines: { [MACHINE]: { accounts: [carol], picks: [], dismissed: [] } }
  })
  machine = 'up'
})

const listedOnMachine = (): string[] => listGitAccounts(MACHINE).map((a) => a.login)

describe('removing a git account kept on a machine', () => {
  it('keeps the account listed and says what ssh said when the machine cannot be reached (ssh exits 255), and a try once the machine is back removes it', async () => {
    const s = service()
    machine = 'down'
    expect(await s.remove(carol.id, MACHINE)).toEqual({ ok: false, problem: SSH_REFUSED })
    expect(listedOnMachine()).toEqual(['carol'])
    expect(fs.existsSync(tokenFile())).toBe(true)

    machine = 'up'
    expect(await s.remove(carol.id, MACHINE)).toEqual({ ok: true })
    expect(listedOnMachine()).toEqual([])
    expect(fs.existsSync(tokenFile())).toBe(false)
  })

  it('"remove from list anyway" drops it from the list at once, without waiting on a machine that never answers', async () => {
    machine = 'silent'
    expect(await service().remove(carol.id, MACHINE, true)).toEqual({ ok: true })
    expect(listedOnMachine()).toEqual([])
    expect(fs.existsSync(tokenFile())).toBe(true)
  })
})

describe('removing a git account kept on this Mac', () => {
  const keychainFile = path.join(app.getPath('userData'), 'keychain-fixture.json')
  const savedEnv = {
    background: process.env.KOLOFT_TEST_BACKGROUND,
    keychain: process.env.KOLOFT_KEYCHAIN_FILE
  }

  beforeEach(() => {
    process.env.KOLOFT_TEST_BACKGROUND = '1'
    process.env.KOLOFT_KEYCHAIN_FILE = keychainFile
    fs.rmSync(keychainFile, { force: true })
    saveSettings({ gitAccounts: [carol] })
  })

  afterEach(() => {
    fs.rmSync(keychainFile, { force: true })
    for (const [k, v] of [
      ['KOLOFT_TEST_BACKGROUND', savedEnv.background],
      ['KOLOFT_KEYCHAIN_FILE', savedEnv.keychain]
    ] as const) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  const listedHere = (): string[] => listGitAccounts().map((a) => a.login)

  it('keeps the account listed and says so when the Keychain will not delete its token, and a try once the Keychain lets go removes it', async () => {
    await gitTokenWrite(carol.host, carol.login, 'carol-token')
    const s = service()
    fs.chmodSync(keychainFile, 0o400)
    try {
      const refused = await s.remove(carol.id)
      expect(refused.ok).toBe(false)
      expect(refused.ok === false && refused.problem).toMatch(/Keychain/)
    } finally {
      fs.chmodSync(keychainFile, 0o600)
    }
    expect(listedHere()).toEqual(['carol'])
    expect(await gitTokenRead(carol.host, carol.login)).toBe('carol-token')

    expect(await s.remove(carol.id)).toEqual({ ok: true })
    expect(listedHere()).toEqual([])
    expect(await gitTokenRead(carol.host, carol.login)).toBeNull()
  })

  it('keeps a browser-signed-in account listed and says so when the login tool cannot erase its sign-in, and a try once the store lets go removes it', async () => {
    const gcmHome = tempFolderGoneAfterTheTest('koloft-gcm-home-')
    const store = path.join(path.dirname(keychainFile), 'gcm-store', 'fake-gcm-store.json')
    fs.mkdirSync(path.dirname(store), { recursive: true })
    fs.writeFileSync(store, JSON.stringify({ [dave.gcmNamespace!]: DAVE_SIGN_IN }))
    saveSettings({ gitAccounts: [dave] })
    process.env.KOLOFT_TEST_GCM = FAKE_GCM
    process.env.KOLOFT_FAKE_GCM_HOME = gcmHome
    try {
      const s = service()
      fs.chmodSync(store, 0o400)
      try {
        const refused = await s.remove(dave.id)
        expect(refused.ok).toBe(false)
        expect(refused.ok === false && refused.problem).toBeTruthy()
      } finally {
        fs.chmodSync(store, 0o600)
      }
      expect(listedHere()).toEqual(['dave'])
      expect(JSON.parse(fs.readFileSync(store, 'utf8'))[dave.gcmNamespace!]).toEqual(DAVE_SIGN_IN)

      expect(await s.remove(dave.id)).toEqual({ ok: true })
      expect(listedHere()).toEqual([])
      expect(JSON.parse(fs.readFileSync(store, 'utf8'))[dave.gcmNamespace!]).toBeUndefined()
    } finally {
      delete process.env.KOLOFT_TEST_GCM
      delete process.env.KOLOFT_FAKE_GCM_HOME
      fs.rmSync(path.dirname(store), { recursive: true, force: true })
    }
  })

  it('a browser-signed-in account is removed when Koloft has no login tool to erase its sign-in with', async () => {
    saveSettings({ gitAccounts: [dave] })
    expect(await service().remove(dave.id)).toEqual({ ok: true })
    expect(listedHere()).toEqual([])
  })

  it('a token that was never in the Keychain still counts as removed', async () => {
    expect(await service().remove(carol.id)).toEqual({ ok: true })
    expect(listedHere()).toEqual([])
  })
})

describe('the account the owner is told a gh command in a folder would act as', () => {
  const erin: GitAccount = {
    ...dave,
    id: 'github.com/erin',
    platform: 'github',
    url: 'https://github.com',
    host: 'github.com',
    login: 'erin'
  }

  it('is the GitHub account picked for that repository, and none where nothing or a GitLab account is picked, as gh then uses its own sign-in', async () => {
    const repo = (): string => {
      const dir = fs.realpathSync(tempFolderGoneAfterTheTest('koloft-gh-login-'))
      spawnSync('git', ['init', '-q', dir])
      return dir
    }
    const [onGithub, onGitlab, unpicked] = [repo(), repo(), repo()]
    const keyOf = (dir: string): string => path.join(dir, '.git')
    saveSettings({
      gitAccounts: [erin, dave],
      gitPicks: [
        { repo: keyOf(onGithub), account: erin.id },
        { repo: keyOf(onGitlab), account: dave.id }
      ]
    })
    const s = service()
    const below = path.join(onGithub, 'src')
    fs.mkdirSync(below)
    expect(await s.ghLoginOfFolder(below)).toBe('erin')
    expect(await s.ghLoginOfFolder(onGitlab)).toBeUndefined()
    expect(await s.ghLoginOfFolder(unpicked)).toBeUndefined()
  })
})
