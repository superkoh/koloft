import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { execFileSync, spawn } from 'child_process'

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
import {
  ASK_PLATFORMS,
  FORGET_SECRETS,
  MACHINE_PREFLIGHT,
  machineHelperScript,
  machinePaths,
  type MachinePaths
} from '../../src/main/remote/gitAccounts'
import { REMOTE_GIT_DIR, remoteShCommand } from '../../src/main/remote/install'
import type { RunResult } from '../../src/main/remote/ssh'
import { rereadSettingsOnNextLoad, saveSettings } from '../../src/main/settings'
import { BackgroundFile } from '../../src/main/backgroundFile'
import { startFakeForge, type FakeForge } from '../e2e/helpers/fakeForge'
import { startFakeGithub, type FakeGithub, type FakeRepoAccess } from '../e2e/helpers/fakeGithub'
import { folderGoneAfterTheFile, tempFolderGoneAfterTheTest } from './helpers/tempFolder'
import { formatRemoteKey } from '../../src/shared/remoteKey'
import type { GitAccount, GitLoginProgress, WorkspaceGitAccount } from '../../src/shared/types'

folderGoneAfterTheFile(app.getPath('userData'))

const MACHINE = 'devbox'
const A_CHECK_IS_DONE_WITHIN_MS = 10_000
const AN_ANSWER_HANDED_OVER_IS_TAKEN_IN_WITHIN_MS = 100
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
let linkBreaksDuringACheck: Promise<void> | undefined
let pushQuestions: PushQuestions | undefined
let beforeForgetting: (() => Promise<void>) | undefined
let machineHasNoTimeoutCommand: boolean
let githubRepo: { owner: string; name: string } | null

function tokenFile(): string {
  return path.join(machineHome, REMOTE_GIT_DIR, 'secrets', fileNameOf(carol.id))
}

interface PushQuestions {
  urlPrefix: string
  answered: number
  handedOver: number
  heldBack?: Promise<void>
}

async function handOverAnswerTo(question: string): Promise<void> {
  const q = pushQuestions
  if (!q || !question.includes(q.urlPrefix)) return
  q.answered++
  await q.heldBack
  q.handedOver++
}

const runOnMachine: MachineRun = async (_m, script, args = [], opts = {}) => {
  if (machine === 'silent') return new Promise<RunResult>(() => {})
  if (machine === 'down') return { code: 255, stdout: '', stderr: `${SSH_REFUSED}\n` }
  if (linkBreaksDuringACheck && script === ASK_PLATFORMS) {
    await linkBreaksDuringACheck
    return { code: 255, stdout: '', stderr: 'Connection closed\n' }
  }
  if (script === FORGET_SECRETS) await beforeForgetting?.()
  return new Promise<RunResult>((done) => {
    const child = spawn('sh', ['-c', remoteShCommand(script, args)], {
      env: { PATH: '/usr/bin:/bin', HOME: machineHome, GIT_CONFIG_NOSYSTEM: '1' },
      cwd: machineHome
    })
    const said = { stdout: '', stderr: '' }
    child.stdout.on('data', (d) => (said.stdout += d))
    child.stderr.on('data', (d) => (said.stderr += d))
    child.on('close', async (code) => {
      if (script === ASK_PLATFORMS) await handOverAnswerTo(args.join(' '))
      if (script === MACHINE_PREFLIGHT && machineHasNoTimeoutCommand)
        said.stdout = said.stdout.replace(/^timeout\n/m, '')
      done({ code, ...said })
    })
    child.stdin.on('error', () => {})
    child.stdin.end(opts.input ?? '')
  })
}

function service(progress: (p: GitLoginProgress) => void = () => {}): GitAccountService {
  const userData = app.getPath('userData')
  return new GitAccountService({
    userData,
    requestDir: path.join(userData, 'requests'),
    gitHelper: '/usr/bin/true',
    ghBin: undefined,
    gcmBin: undefined,
    gcmNamespacePrefix: 'koloft-test',
    baseEnv: async () => ({}),
    repoOf: async () => githubRepo,
    openInBrowser: () => {},
    progress,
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
  linkBreaksDuringACheck = undefined
  pushQuestions = undefined
  beforeForgetting = undefined
  machineHasNoTimeoutCommand = false
  githubRepo = null
})

const listedOnMachine = (): string[] => listGitAccounts(MACHINE).map((a) => a.login)

const keychainFile = path.join(app.getPath('userData'), 'keychain-fixture.json')

function eachCaseHasAnEmptyKeychain(): void {
  const savedEnv = {
    background: process.env.KOLOFT_TEST_BACKGROUND,
    keychain: process.env.KOLOFT_KEYCHAIN_FILE
  }

  beforeEach(() => {
    process.env.KOLOFT_TEST_BACKGROUND = '1'
    process.env.KOLOFT_KEYCHAIN_FILE = keychainFile
    fs.rmSync(keychainFile, { force: true })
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
}

const onDevbox = (): MachinePaths => machinePaths(machineHome, fileNameOf)

function putHelperOnTheMachine(a: GitAccount): void {
  const helper = onDevbox().helper(a)
  fs.mkdirSync(path.dirname(helper), { recursive: true })
  fs.writeFileSync(helper, machineHelperScript(a, onDevbox()))
}

async function keepTokens(a: GitAccount, here: string, there: string): Promise<void> {
  putHelperOnTheMachine(a)
  fs.writeFileSync(onDevbox().secret(a), there)
  await gitTokenWrite(a.host, a.login, here)
}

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
  eachCaseHasAnEmptyKeychain()
  beforeEach(() => saveSettings({ gitAccounts: [carol] }))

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
    const store = path.join(path.dirname(keychainFile), 'gcm-store')
    const davesFolder = path.join(store, dave.gcmNamespace!)
    const davesSignIn = path.join(davesFolder, 'fake-gcm-credential.json')
    fs.mkdirSync(davesFolder, { recursive: true })
    fs.writeFileSync(davesSignIn, JSON.stringify(DAVE_SIGN_IN))
    saveSettings({ gitAccounts: [dave] })
    process.env.KOLOFT_TEST_GCM = FAKE_GCM
    process.env.KOLOFT_FAKE_GCM_HOME = gcmHome
    try {
      const s = service()
      fs.chmodSync(davesFolder, 0o500)
      try {
        const refused = await s.remove(dave.id)
        expect(refused.ok).toBe(false)
        expect(refused.ok === false && refused.problem).toBeTruthy()
      } finally {
        fs.chmodSync(davesFolder, 0o700)
      }
      expect(listedHere()).toEqual(['dave'])
      expect(JSON.parse(fs.readFileSync(davesSignIn, 'utf8'))).toEqual(DAVE_SIGN_IN)

      expect(await s.remove(dave.id)).toEqual({ ok: true })
      expect(listedHere()).toEqual([])
      expect(fs.existsSync(davesSignIn)).toBe(false)
    } finally {
      delete process.env.KOLOFT_TEST_GCM
      delete process.env.KOLOFT_FAKE_GCM_HOME
      fs.rmSync(store, { recursive: true, force: true })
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

describe('the account koloft gh and Koloft’s own screens run gh as', () => {
  eachCaseHasAnEmptyKeychain()

  const erin: GitAccount = {
    ...dave,
    id: 'github.com/erin',
    platform: 'github',
    url: 'https://github.com',
    host: 'github.com',
    login: 'erin',
    gcmNamespace: undefined
  }

  const onServer = (host: string): GitAccount => ({
    ...erin,
    id: `${host}/octo`,
    platform: 'ghes',
    url: `https://${host}`,
    host,
    login: 'octo'
  })
  const octo = onServer('ghe.example.com:8443')

  const repo = (): string => {
    const dir = fs.realpathSync(tempFolderGoneAfterTheTest('koloft-gh-login-'))
    execFileSync('git', ['init', '-q', dir])
    return dir
  }
  const pick = (picks: [string, GitAccount][]): unknown =>
    saveSettings({
      gitAccounts: [...new Set(picks.map(([, a]) => a))],
      gitPicks: picks.map(([dir, a]) => ({ repo: path.join(dir, '.git'), account: a.id }))
    })

  it('is the one picked for that repository, in the folders below it too, and none where nothing is picked', async () => {
    const [onGithub, onGitlab, unpicked] = [repo(), repo(), repo()]
    pick([
      [onGithub, erin],
      [onGitlab, dave]
    ])
    const s = service()
    const below = path.join(onGithub, 'src')
    fs.mkdirSync(below)
    expect(await s.accountOf(below)).toMatchObject({ login: 'erin', platform: 'github' })
    expect(await s.accountOf(onGitlab)).toMatchObject({ login: 'dave', platform: 'gitlab' })
    expect(await s.accountOf(unpicked)).toBeUndefined()
  })

  // PLATFORM§49
  it.each([
    [erin, 'GH_TOKEN', 'GH_ENTERPRISE_TOKEN'],
    [octo, 'GH_ENTERPRISE_TOKEN', 'GH_TOKEN'],
    [onServer('octo.ghe.com'), 'GH_TOKEN', 'GH_ENTERPRISE_TOKEN']
  ] as const)(
    'gives gh the key of $id for its own server, and for any other server a word that is no key, so gh never takes this Mac’s own sign-in or a key from Koloft’s environment',
    async (a, itsOwn, otherServers) => {
      for (const name of [
        'GH_TOKEN',
        'GITHUB_TOKEN',
        'GH_ENTERPRISE_TOKEN',
        'GITHUB_ENTERPRISE_TOKEN'
      ])
        vi.stubEnv(name, 'from-the-environment')
      try {
        saveSettings({ gitAccounts: [a] })
        await gitTokenWrite(a.host, a.login, 'its-key')
        const env = await service().ghEnvOf(a.id)
        expect(env?.GH_HOST).toBe(a.host)
        expect(env?.[itsOwn]).toBe('its-key')
        expect(env?.[otherServers]).toBeTruthy()
        expect(env?.[otherServers]).not.toBe('its-key')
        expect(Object.values(env ?? {})).not.toContain('from-the-environment')
      } finally {
        vi.unstubAllEnvs()
      }
    }
  )

  it('is none when its key is not in the Keychain, when it is not on GitHub, or when there is no such account', async () => {
    saveSettings({ gitAccounts: [erin, dave] })
    await gitTokenWrite(dave.host, dave.login, 'dave-token')
    const s = service()
    expect(await s.ghEnvOf(erin.id)).toBeUndefined()
    expect(await s.ghEnvOf(dave.id)).toBeUndefined()
    expect(await s.ghEnvOf('github.com/nobody')).toBeUndefined()
  })

  it('Koloft’s own screens run gh as the github.com account picked, and else leave gh its own sign-in', async () => {
    const [onGithub, onEnterprise, unpicked] = [repo(), repo(), repo()]
    pick([
      [onGithub, erin],
      [onEnterprise, octo]
    ])
    await gitTokenWrite(erin.host, erin.login, 'erin-key')
    await gitTokenWrite(octo.host, octo.login, 'octo-key')
    const s = service()
    expect((await s.ghEnv(onGithub))?.GH_TOKEN).toBe('erin-key')
    expect(await s.ghEnv(onEnterprise)).toBeUndefined()
    expect(await s.ghEnv(unpicked)).toBeUndefined()
  })
})

describe('checking the same account kept on this Mac and on a machine', () => {
  const FOUR_CHECKS_MS = 4 * A_CHECK_IS_DONE_WITHIN_MS
  const SAME_CHECK_GAP_MS = 60_000
  let forge: FakeForge

  eachCaseHasAnEmptyKeychain()
  beforeEach(async () => {
    forge = await startFakeForge('gitea')
  })
  afterEach(() => forge.close())

  function onTheForge(login: string): GitAccount {
    const { host } = new URL(forge.url)
    return { ...carol, id: `${host}/${login}`, platform: 'gitea', url: forge.url, host, login }
  }

  const shownBy = (s: GitAccountService): string[] =>
    s
      .views()
      .map((v) =>
        [v.login, 'on', v.machine ?? 'this Mac', v.status, v.checkError ?? ''].join(' ').trim()
      )

  it(
    'marks each by its own token only: turned down there it expires there, working again it goes back to normal, and a machine out of reach shows it offline and keeps it expired; an account on a server with no API stays as it was',
    async () => {
      const erin = onTheForge('erin')
      await keepTokens(erin, 'token-here', 'token-there')
      saveSettings({
        gitAccounts: [{ ...erin, status: 'expired' }],
        gitMachines: { [MACHINE]: { accounts: [erin, carol], picks: [], dismissed: [] } }
      })
      const aCheckAfterARestartShows = async (rows: string[]): Promise<void> => {
        await BackgroundFile.whenAllWritten()
        const s = service()
        s.checkAll()
        await expect.poll(() => shownBy(s), { timeout: A_CHECK_IS_DONE_WITHIN_MS }).toEqual(rows)
      }

      forge.addUser('token-here', { login: 'erin' })
      await aCheckAfterARestartShows([
        'erin on this Mac ok',
        'erin on devbox expired',
        'carol on devbox ok'
      ])

      machine = 'down'
      await aCheckAfterARestartShows([
        'erin on this Mac ok',
        'erin on devbox expired offline',
        'carol on devbox ok'
      ])

      machine = 'up'
      forge.removeToken('token-here')
      forge.addUser('token-there', { login: 'erin' })
      await aCheckAfterARestartShows([
        'erin on this Mac expired',
        'erin on devbox ok',
        'carol on devbox ok'
      ])
    },
    FOUR_CHECKS_MS
  )

  it(
    'a sign-in saved while a check still waits for its answer wins over that late answer, expired or offline, on this Mac and on the machine, and the next check counts again',
    async () => {
      const [erin, frank] = [onTheForge('erin'), onTheForge('frank')]
      await keepTokens(erin, 'old-here', 'old-there')
      await keepTokens(frank, 'old-frank-here', 'old-frank-there')
      saveSettings({
        gitAccounts: [erin, frank],
        gitMachines: { [MACHINE]: { accounts: [erin, frank], picks: [], dismissed: [] } }
      })
      let answersArrive = (): void => {}
      const heldBack = new Promise<void>((r) => (answersArrive = r))
      linkBreaksDuringACheck = heldBack
      let answersOnTheWay = 0
      const realFetch = globalThis.fetch
      const fetching = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        const answer = await realFetch(url, init)
        if (/ old-/.test(new Headers(init?.headers).get('authorization') ?? '')) {
          answersOnTheWay++
          await heldBack
        }
        return answer
      })
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        const s = service()
        s.checkAll()
        await expect
          .poll(() => answersOnTheWay, { timeout: A_CHECK_IS_DONE_WITHIN_MS })
          .toBe([erin, frank].length)
        for (const [token, where] of [
          ['new-here', undefined],
          ['new-there', MACHINE]
        ] as const) {
          forge.addUser(token, { login: 'erin' })
          expect(
            await s.addToken({ platform: 'gitea', url: forge.url, token, machine: where })
          ).toEqual({ ok: true, login: 'erin' })
        }

        answersArrive()
        await expect
          .poll(() => shownBy(s), { timeout: A_CHECK_IS_DONE_WITHIN_MS })
          .toEqual(
            expect.arrayContaining(['frank on this Mac expired', 'frank on devbox ok offline'])
          )
        expect(shownBy(s)).toEqual(
          expect.arrayContaining(['erin on this Mac ok', 'erin on devbox ok'])
        )

        linkBreaksDuringACheck = undefined
        forge.removeToken('new-here')
        forge.removeToken('new-there')
        vi.setSystemTime(Date.now() + SAME_CHECK_GAP_MS)
        s.checkAll()
        await expect
          .poll(() => shownBy(s), { timeout: A_CHECK_IS_DONE_WITHIN_MS })
          .toEqual(expect.arrayContaining(['erin on this Mac expired', 'erin on devbox expired']))
      } finally {
        vi.useRealTimers()
        fetching.mockRestore()
      }
    },
    FOUR_CHECKS_MS
  )

  it(
    'a browser sign-in that replaces an older one on the machine keeps the account there, signed in and with the new sign-in, though a check starts and answers while it is still being put there',
    async () => {
      const erin = { ...onTheForge('erin'), gcmNamespace: 'koloft-test-older' }
      const frank = onTheForge('frank')
      putHelperOnTheMachine(erin)
      await keepTokens(frank, 'revoked', 'revoked')
      const { gcmBin } = onDevbox()
      fs.mkdirSync(path.dirname(gcmBin), { recursive: true })
      fs.writeFileSync(gcmBin, `#!/bin/sh\nexec '${process.execPath}' '${FAKE_GCM}' "$@"\n`, {
        mode: 0o755
      })
      saveSettings({
        gitAccounts: [],
        gitMachines: { [MACHINE]: { accounts: [erin, frank], picks: [], dismissed: [] } }
      })
      forge.addUser('new-oauth-token', { login: 'erin' })
      const gcmHome = tempFolderGoneAfterTheTest('koloft-gcm-home-')
      fs.writeFileSync(
        path.join(gcmHome, 'approve-gcm-login'),
        JSON.stringify({ username: 'oauth2', password: 'new-oauth-token' })
      )
      process.env.KOLOFT_TEST_GCM = FAKE_GCM
      process.env.KOLOFT_FAKE_GCM_HOME = gcmHome
      try {
        const said: GitLoginProgress[] = []
        const s = service((p) => said.push(p))
        let answeredMidway = false
        beforeForgetting = async () => {
          beforeForgetting = undefined
          s.checkAll()
          await expect
            .poll(() => shownBy(s), { timeout: A_CHECK_IS_DONE_WITHIN_MS })
            .toContain('frank on devbox expired')
          answeredMidway = true
        }

        expect(await s.loginStart('gitea', forge.url, MACHINE)).toEqual({ ok: true })
        await expect
          .poll(() => said.at(-1)?.phase, { timeout: 2 * A_CHECK_IS_DONE_WITHIN_MS })
          .not.toBe('browser')

        expect(said.at(-1)).toEqual({ phase: 'saved', login: 'erin' })
        expect(answeredMidway).toBe(true)
        expect(shownBy(s)).toContain('erin on devbox ok')
        const kept = listGitAccounts(MACHINE).find((a) => a.login === 'erin')
        expect(kept?.gcmNamespace).toMatch(/^koloft-test-/)
        expect(kept?.gcmNamespace).not.toBe(erin.gcmNamespace)
        const answer = await runOnMachine(MACHINE, `sh '${onDevbox().helper(erin)}' x get`)
        expect(answer.stdout).toBe('username=erin\npassword=new-oauth-token\n')
      } finally {
        delete process.env.KOLOFT_TEST_GCM
        delete process.env.KOLOFT_FAKE_GCM_HOME
      }
    },
    FOUR_CHECKS_MS
  )
})

describe('a repository of an organization on GitHub Enterprise, and the accounts kept for it', () => {
  const REPO = 'acme/widget'
  let github: FakeGithub
  let questions: PushQuestions

  eachCaseHasAnEmptyKeychain()
  beforeEach(async () => {
    github = await startFakeGithub()
    githubRepo = { owner: 'acme', name: 'widget' }
    questions = { urlPrefix: `${github.url}/api/v3/repos/`, answered: 0, handedOver: 0 }
    pushQuestions = questions
    const realFetch = globalThis.fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const answer = await realFetch(url, init)
      await answer.clone().text()
      await handOverAnswerTo(String(url))
      return answer
    })
  })
  afterEach(async () => {
    vi.mocked(globalThis.fetch).mockRestore()
    await github.close()
  })

  const tokenOf = (login: string): string => `token-of-${login}`

  async function keptEverywhere(...logins: string[]): Promise<GitAccount[]> {
    const { host } = new URL(github.url)
    const accounts = logins.map((login): GitAccount => ({
      ...carol,
      id: `${host}/${login}`,
      platform: 'ghes',
      url: github.url,
      host,
      login,
      default: false
    }))
    for (const a of accounts) {
      github.addUser(tokenOf(a.login), { login: a.login })
      await keepTokens(a, tokenOf(a.login), tokenOf(a.login))
    }
    saveSettings({
      gitAccounts: accounts,
      gitMachines: { [MACHINE]: { accounts, picks: [], dismissed: [] } }
    })
    return accounts
  }

  function workspaceOn(where: string | undefined): string {
    const dir = path.join(
      where ? machineHome : fs.realpathSync(tempFolderGoneAfterTheTest('koloft-widget-')),
      'widget'
    )
    execFileSync('git', ['init', '-q', dir])
    execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', `${github.url}/${REPO}.git`])
    return where ? formatRemoteKey(where, dir) : dir
  }

  type Warning = Pick<WorkspaceGitAccount, 'pushBlockedByOrg' | 'pushNeedsSso'>
  const BLOCKED_APP: Warning = { pushBlockedByOrg: 'acme' }
  const WANTS_SSO: Warning = { pushBlockedByOrg: 'acme', pushNeedsSso: true }

  function erinShows(s: GitAccountService, ws: string, warning: Warning): void {
    const { login, pushBlockedByOrg, pushNeedsSso } = s.workspaceAccount(ws) ?? {}
    expect({ login, pushBlockedByOrg, pushNeedsSso }).toEqual({ login: 'erin', ...warning })
  }

  async function answersTakenIn(count: number): Promise<void> {
    await expect
      .poll(() => questions.handedOver, { timeout: A_CHECK_IS_DONE_WITHIN_MS })
      .toBe(count)
    await new Promise((r) => setTimeout(r, AN_ANSWER_HANDED_OVER_IS_TAKEN_IN_WITHIN_MS))
    expect(questions.answered).toBe(count)
  }

  const HERE_AND_THERE: [string, string | undefined][] = [
    ['this Mac', undefined],
    ['a machine', MACHINE]
  ]

  it.each(HERE_AND_THERE)(
    'on %s, an account picked for it is shown blocked by the organization, for its app or for want of a single sign-on, until it is picked again and can push',
    async (_name, where) => {
      const [erin] = await keptEverywhere('erin')
      const ws = workspaceOn(where)
      const s = service()
      const pickedShows = async (access: FakeRepoAccess, warning: Warning): Promise<void> => {
        github.setAccess(tokenOf('erin'), REPO, access)
        const before = questions.handedOver
        await s.pick(ws, erin.id)
        await answersTakenIn(before + 1)
        erinShows(s, ws, warning)
      }

      await pickedShows('org-blocked', BLOCKED_APP)
      await pickedShows('org-wants-sso', WANTS_SSO)
      await pickedShows('push', {})
    },
    3 * A_CHECK_IS_DONE_WITHIN_MS
  )

  it.each(HERE_AND_THERE)(
    'on %s, signing in again to an account shown blocked asks the organization about the new token: the warning is back while it still blocks that one and gone once it lets one in, with no new pick, and the account of the same name kept elsewhere keeps its own warning',
    async (_name, where) => {
      const [erin] = await keptEverywhere('erin')
      github.setAccess(tokenOf('erin'), REPO, 'org-blocked')
      const ws = workspaceOn(where)
      const elsewhere = workspaceOn(where ? undefined : MACHINE)
      const s = service()
      for (const w of [ws, elsewhere]) await s.pick(w, erin.id)
      await answersTakenIn(2)
      for (const w of [ws, elsewhere]) erinShows(s, w, BLOCKED_APP)
      const signedInAgainShows = async (
        token: string,
        access: FakeRepoAccess,
        warning: Warning
      ): Promise<void> => {
        github.addUser(token, { login: 'erin' })
        github.setAccess(token, REPO, access)
        const before = questions.handedOver
        expect(
          await s.addToken({ platform: 'ghes', url: github.url, token, machine: where })
        ).toEqual({ ok: true, login: 'erin' })
        await answersTakenIn(before + 1)
        erinShows(s, ws, warning)
        erinShows(s, elsewhere, BLOCKED_APP)
      }

      await signedInAgainShows('second-token', 'org-wants-sso', WANTS_SSO)
      await signedInAgainShows('third-token', 'push', {})
    },
    4 * A_CHECK_IS_DONE_WITHIN_MS
  )

  it.each(HERE_AND_THERE)(
    'on %s, signing in again before the organization answered about the old token asks about the new one, and the late answer about the old token changes nothing',
    async (_name, where) => {
      const [erin] = await keptEverywhere('erin')
      github.setAccess(tokenOf('erin'), REPO, 'org-blocked')
      github.addUser('new-token', { login: 'erin' })
      github.setAccess('new-token', REPO, 'org-wants-sso')
      const ws = workspaceOn(where)
      const s = service()
      let letTheAnswerThrough = (): void => {}
      questions.heldBack = new Promise<void>((r) => (letTheAnswerThrough = r))
      await s.pick(ws, erin.id)
      await expect.poll(() => questions.answered, { timeout: A_CHECK_IS_DONE_WITHIN_MS }).toBe(1)
      questions.heldBack = undefined

      expect(
        await s.addToken({ platform: 'ghes', url: github.url, token: 'new-token', machine: where })
      ).toEqual({ ok: true, login: 'erin' })
      await expect.poll(() => questions.handedOver, { timeout: A_CHECK_IS_DONE_WITHIN_MS }).toBe(1)
      letTheAnswerThrough()
      await answersTakenIn(2)
      erinShows(s, ws, WANTS_SSO)
    },
    3 * A_CHECK_IS_DONE_WITHIN_MS
  )

  it('on a machine, even one with no timeout command, the one account there that can push is suggested', async () => {
    machineHasNoTimeoutCommand = true
    await keptEverywhere('erin', 'frank')
    github.setAccess(tokenOf('erin'), REPO, 'org-blocked')
    github.setAccess(tokenOf('frank'), REPO, 'push')
    expect(await service().suggest(workspaceOn(MACHINE), true)).toMatchObject({
      kind: 'only-one-can-push',
      login: 'frank'
    })
  })
})
