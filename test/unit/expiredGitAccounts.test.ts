import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawn } from 'child_process'
import fs from 'fs'
import path from 'path'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.realpathSync(nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-git-expired-')))
  return { app: { getPath: () => base, getName: () => 'koloft', isPackaged: false } }
})

const github = await vi.hoisted(async () => {
  const { startFakeGithub } = await import('../e2e/helpers/fakeGithub')
  const server = await startFakeGithub()
  process.env.KOLOFT_GITHUB_API_URL = server.url
  process.env.KOLOFT_BITBUCKET_API_URL = server.url
  return server
})

import { app } from 'electron'
import { startFakeForge } from '../e2e/helpers/fakeForge'
import { gitTokenWrite } from '../../src/main/accounts'
import { BackgroundFile } from '../../src/main/backgroundFile'
import { ExpiredGitAccountCards } from '../../src/main/expiredGitAccountCards'
import { GitAccountChecks } from '../../src/main/gitAccountChecks'
import { GitAccountService, type GitAccountServiceDeps } from '../../src/main/gitAccountService'
import { listGitAccounts, listGitPicks } from '../../src/main/gitAccounts'
import { fileNameOf } from '../../src/main/gitConfigFile'
import { CredentialManager } from '../../src/main/gitCredentialManager'
import type { MachineRun } from '../../src/main/gitMachineAccounts'
import { machineHelperScript, machinePaths } from '../../src/main/remote/gitAccounts'
import { SSH_LINK_BROKE_EXIT } from '../../src/main/remote/ssh'
import { REMOTE_GIT_DIR, remoteShCommand } from '../../src/main/remote/install'
import { rereadSettingsOnNextLoad, saveSettings } from '../../src/main/settings'
import { Inbox } from '../../src/plugins/inbox/main/inbox'
import type { SavedInbox } from '../../src/plugins/inbox/main/inboxFile'
import { gitAccountId, gitHostOf, gitPlatformName } from '../../src/shared/gitAccountOps'
import { DONE_KEPT_MS, type InboxCard } from '../../src/shared/inbox'
import {
  GIT_PLATFORMS,
  type GitAccount,
  type GitLoginProgress,
  type GitMachine,
  type GitPlatform
} from '../../src/shared/types'

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const MACHINE = 'devbox'
const OTHER_MACHINE = 'buildbox'
const DAVE_HERE = 'GitHub account expired: dave'
const DAVE_ON_MACHINE = `${DAVE_HERE} on ${MACHINE}`
const DAVE_ON_OTHER_MACHINE = `${DAVE_HERE} on ${OTHER_MACHINE}`
const OLD_SECRET = 'the-secret-that-stopped-working'
const OLD_NAMESPACE = 'koloft-test-old'
const FIXTURES = path.join(__dirname, '..', 'e2e', 'fixtures')
const FAKE_GCM = path.join(FIXTURES, 'fake-gcm.js')
const FAKE_GH_LOGIN = path.join(FIXTURES, 'fake-gh-login.js')
const GCM_STORE = 'fake-gcm-store.json'
const SIGN_IN_FINISHES_WITHIN_MS = 10_000
const A_CHECK_IS_DONE_WITHIN_MS = 10_000
const SIGN_IN_TOOL_TIME_LIMIT_MS = 20_000

const userData = app.getPath('userData')
const world = path.join(userData, 'world')
const keychainFile = path.join(world, 'keychain.json')
const machineHome = path.join(world, 'machine-home')
const machineGitDir = path.join(machineHome, REMOTE_GIT_DIR)
const signInStores = path.join(userData, 'git-accounts', 'machine-sign-in')
const TEST_ENV = {
  KOLOFT_TEST_BACKGROUND: '1',
  KOLOFT_KEYCHAIN_FILE: keychainFile,
  KOLOFT_TEST_GCM: FAKE_GCM,
  KOLOFT_FAKE_GCM_HOME: world,
  KOLOFT_TEST_GH_LOGIN: FAKE_GH_LOGIN,
  KOLOFT_FAKE_GH_LOGIN_HOME: world
}

const runOnMachine: MachineRun = (_machine, script, args = [], opts = {}) =>
  new Promise((done) => {
    const child = spawn('sh', ['-c', remoteShCommand(script, args)], {
      env: { PATH: '/usr/bin:/bin', HOME: machineHome, GIT_CONFIG_NOSYSTEM: '1' },
      cwd: machineHome
    })
    const said = { stdout: '', stderr: '' }
    child.stdout.on('data', (d) => (said.stdout += d))
    child.stderr.on('data', (d) => (said.stderr += d))
    child.on('close', (code) => done({ code, ...said }))
    child.stdin.end(opts.input ?? '')
  })

function account(platform: GitPlatform, url: string, over: Partial<GitAccount> = {}): GitAccount {
  const login = over.login ?? 'dave'
  const host = gitHostOf(url)
  return {
    id: gitAccountId(host, login),
    platform,
    url,
    host,
    login,
    default: true,
    status: 'ok',
    addedAt: 1,
    ...over
  }
}

const dave = (over: Partial<GitAccount> = {}): GitAccount =>
  account('github', 'https://github.com', over)

interface RunningKoloft {
  service: GitAccountService
  inbox: Inbox
  requestDir: string
  highNotices: string[]
  progress: GitLoginProgress[]
  sidebarNowHasWorkspacesOn(machines: string[]): void
}

let launches = 0
let machinesInSidebar = [MACHINE]

function launchKoloft(
  savedInbox: SavedInbox | null = null,
  over: Partial<GitAccountServiceDeps> = {}
): RunningKoloft {
  const highNotices: string[] = []
  const progress: GitLoginProgress[] = []
  const requestDir = path.join(world, `requests-${++launches}`)
  const inbox = new Inbox(
    {
      now: () => Date.now(),
      startSession: async () => ({ ok: false, why: 'unused' }),
      notifyHighCard: (notice) => highNotices.push(notice.title),
      changed: () => {}
    },
    savedInbox
  )
  const cards = new ExpiredGitAccountCards(inbox)
  const service = new GitAccountService({
    userData,
    requestDir,
    gitHelper: '/usr/bin/true',
    ghBin: undefined,
    gcmBin: undefined,
    gcmNamespacePrefix: 'koloft-test',
    baseEnv: async () => process.env,
    repoOf: async () => null,
    openInBrowser: () => {},
    progress: (p) => progress.push(p),
    accountsChanged: (views) => cards.follow(views, machinesInSidebar),
    picksChanged: () => {},
    runOnMachine,
    ...over
  })
  service.start()
  const sidebarNowHasWorkspacesOn = (machines: string[]): void => {
    machinesInSidebar = machines
    cards.follow(service.views(), machinesInSidebar)
  }
  return { service, inbox, requestDir, highNotices, progress, sidebarNowHasWorkspacesOn }
}

async function restartKoloft(before: RunningKoloft): Promise<RunningKoloft> {
  before.service.stop()
  await BackgroundFile.whenAllWritten()
  rereadSettingsOnNextLoad()
  return launchKoloft(JSON.parse(JSON.stringify(before.inbox.savedState())) as SavedInbox)
}

const openCards = (k: RunningKoloft): InboxCard[] =>
  k.inbox.all().filter((c) => c.state !== 'closed')
const openCardIds = (k: RunningKoloft): string[] => openCards(k).map((c) => c.id)
const openTitles = (k: RunningKoloft): string[] =>
  openCards(k)
    .map((c) => c.title)
    .sort()
const machineKeeps = (...accounts: GitAccount[]): GitMachine => ({
  accounts,
  picks: [],
  dismissed: []
})

const passTime = (ms: number): unknown => vi.setSystemTime(Date.now() + ms)

const forge = await startFakeForge('gitea')
afterAll(() => forge.close())

const savedEnv = Object.fromEntries(Object.keys(TEST_ENV).map((k) => [k, process.env[k]]))

beforeEach(async () => {
  Object.assign(process.env, TEST_ENV)
  machinesInSidebar = [MACHINE]
  await BackgroundFile.whenAllWritten()
  fs.rmSync(path.join(userData, 'settings.json'), { force: true })
  rereadSettingsOnNextLoad()
  fs.rmSync(world, { recursive: true, force: true })
  fs.mkdirSync(machineHome, { recursive: true })
  vi.spyOn(GitAccountChecks.prototype, 'start').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const [k, v] of Object.entries(savedEnv))
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
})

afterAll(async () => {
  await BackgroundFile.whenAllWritten()
  fs.rmSync(userData, { recursive: true, force: true })
  await github.close()
})

describe('the Inbox card of a code account that stopped being accepted', () => {
  it('one High card per expiry that opens Settings ▸ Connectors: a restart makes no second one, signing in again takes it away, and a later expiry makes a new one', async () => {
    saveSettings({ gitAccounts: [dave()] })
    await gitTokenWrite('github.com', 'dave', 'gho_revoked')
    let koloft = launchKoloft()
    expect(koloft.inbox.all()).toEqual([])

    koloft.service.checkAll()
    await vi.waitFor(() => expect(openCards(koloft)).toHaveLength(1))
    const [first] = openCards(koloft)
    expect(first).toMatchObject({
      sourceName: 'Git accounts',
      level: 'high',
      title: expect.stringMatching(/GitHub.*dave/),
      links: [{ to: { type: 'settings', pane: 'connectors' } }]
    })
    expect(koloft.highNotices).toHaveLength(1)

    passTime(HOUR_MS)
    koloft = await restartKoloft(koloft)
    expect(openCardIds(koloft)).toEqual([first.id])
    expect(koloft.highNotices).toEqual([])

    github.addUser('gho_fresh', { login: 'dave' })
    const { service } = koloft
    expect(
      await service.addToken({
        platform: 'github',
        url: 'https://github.com',
        token: 'gho_fresh',
        again: 'dave'
      })
    ).toEqual({ ok: true, login: 'dave' })
    expect(openCards(koloft)).toEqual([])

    passTime(DAY_MS)
    github.removeToken('gho_fresh')
    service.checkAll()
    await vi.waitFor(() => expect(openCards(koloft)).toHaveLength(1))
    expect(openCardIds(koloft)).not.toContain(first.id)
    expect(koloft.highNotices).toHaveLength(1)
  })

  it('an account saved as expired by an older Koloft, with no time, gets one card at the first start and no second one at the next; dismissed, it stays closed at every later start, also once the Inbox has dropped its closed cards', async () => {
    saveSettings({ gitAccounts: [dave({ status: 'expired' })] })
    let koloft = launchKoloft()
    const [card] = openCards(koloft)
    expect(openCards(koloft)).toHaveLength(1)

    passTime(HOUR_MS)
    koloft = await restartKoloft(koloft)
    expect(openCardIds(koloft)).toEqual([card.id])

    koloft.inbox.dismiss(card.id)
    for (const later of [HOUR_MS, DONE_KEPT_MS + DAY_MS, DAY_MS]) {
      passTime(later)
      koloft = await restartKoloft(koloft)
      expect(openCards(koloft)).toEqual([])
      expect(koloft.highNotices).toEqual([])
    }
  })

  it('every platform gets its card; an "other server" account only once a git call was turned down there, and one more turned-down call makes no second card', async () => {
    const urlOf: Record<GitPlatform, string> = {
      github: 'https://github.com',
      ghes: github.url,
      gitlab: github.url,
      bitbucket: 'https://bitbucket.org',
      azure: `${github.url}/acme`,
      gitea: github.url,
      other: 'https://git.example.com'
    }
    const accounts = GIT_PLATFORMS.map((p) => account(p, urlOf[p], { login: `${p}-user` }))
    saveSettings({ gitAccounts: accounts })
    for (const a of accounts) await gitTokenWrite(a.host, a.login, 'revoked')
    const koloft = launchKoloft()
    const cardOf = (p: GitPlatform): unknown =>
      expect.stringMatching(new RegExp(`^${gitPlatformName(p)}.*${p}-user`))
    const titles = (): string[] => openCards(koloft).map((c) => c.title)

    koloft.service.checkAll()
    const checked = GIT_PLATFORMS.filter((p) => p !== 'other')
    await vi.waitFor(() => expect(titles()).toHaveLength(checked.length))
    expect(titles()).toEqual(expect.arrayContaining(checked.map(cardOf)))

    const other = accounts.find((a) => a.platform === 'other')!
    const gitCallTurnedDown = async (n: number): Promise<void> => {
      const file = path.join(koloft.requestDir, `git-turned-down-${n}.json`)
      fs.writeFileSync(`${file}.tmp`, JSON.stringify({ kind: 'rejected', account: other.id }))
      fs.renameSync(`${file}.tmp`, file)
      await vi.waitFor(() => expect(fs.existsSync(file)).toBe(false), 5_000)
    }
    await gitCallTurnedDown(1)
    await vi.waitFor(() => expect(titles()).toContainEqual(cardOf('other')))
    const shown = openCardIds(koloft)
    expect(shown).toHaveLength(GIT_PLATFORMS.length)

    passTime(HOUR_MS)
    await gitCallTurnedDown(2)
    expect(openCardIds(koloft)).toEqual(shown)
    expect(koloft.highNotices).toHaveLength(GIT_PLATFORMS.length)
  })

  it.each([
    { was: 'expired', how: 'signed in to again', again: 'dave', cardsBefore: 1 },
    { was: 'ok', how: 'given a new token through Add account', again: undefined, cardsBefore: 0 }
  ] as const)(
    'a check still running with the old key when an account marked $was is $how, and then turned down, leaves it signed in and makes no card',
    async ({ was, again, cardsBefore }) => {
      saveSettings({ gitAccounts: [dave({ status: was })] })
      await gitTokenWrite('github.com', 'dave', OLD_SECRET)
      const realFetch = globalThis.fetch
      let answerTheOldKey = (): void => {}
      const held = new Promise<void>((resolve) => (answerTheOldKey = resolve))
      let oldKeyAsked = false
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        if (JSON.stringify(init?.headers).includes(OLD_SECRET)) {
          oldKeyAsked = true
          await held
        }
        return realFetch(url, init)
      })
      const check = vi.spyOn(GitAccountChecks.prototype, 'checkOne')
      const koloft = launchKoloft()
      expect(openCards(koloft)).toHaveLength(cardsBefore)
      koloft.service.checkAll()
      await vi.waitFor(() => expect(oldKeyAsked).toBe(true))

      github.addUser('gho_renewed', { login: 'dave' })
      await koloft.service.addToken({
        platform: 'github',
        url: 'https://github.com',
        token: 'gho_renewed',
        ...(again && { again })
      })
      expect(openCards(koloft)).toEqual([])

      answerTheOldKey()
      await check.mock.results[0].value
      expect(listGitAccounts().map((a) => a.status)).toEqual(['ok'])
      expect(openCards(koloft)).toEqual([])
      expect(koloft.highNotices).toHaveLength(cardsBefore)
    }
  )

  it('removing an account takes away its card and no other: the same login on a remote machine and on this Mac each lose only their own', async () => {
    saveSettings({
      gitAccounts: [dave({ status: 'expired' })],
      gitMachines: { [MACHINE]: machineKeeps(dave({ status: 'expired' })) }
    })
    await gitTokenWrite('github.com', 'dave', OLD_SECRET)
    const koloft = launchKoloft()
    expect(openTitles(koloft)).toEqual([DAVE_HERE, DAVE_ON_MACHINE])
    expect(await koloft.service.remove(dave().id, MACHINE)).toEqual({ ok: true })
    expect(openTitles(koloft)).toEqual([DAVE_HERE])
    expect(await koloft.service.remove(dave().id)).toEqual({ ok: true })
    expect(openCards(koloft)).toEqual([])
  })

  it('while an account is being removed, a check that finds its key already gone makes no card and no notification', async () => {
    const leaving = account('gitea', forge.url, { gcmNamespace: OLD_NAMESPACE })
    saveSettings({ gitAccounts: [leaving] })
    await keepOldSecret(leaving, undefined)
    const koloft = launchKoloft()
    const check = vi.spyOn(GitAccountChecks.prototype, 'checkOne')
    const erase = CredentialManager.prototype.erase
    vi.spyOn(CredentialManager.prototype, 'erase').mockImplementation(async function (
      this: CredentialManager,
      a
    ) {
      const erased = await erase.call(this, a)
      const asked = forge.hits.length
      koloft.service.checkAll()
      await check.mock.results[0].value
      expect(forge.hits.length).toBeGreaterThan(asked)
      return erased
    })

    expect(await koloft.service.remove(leaving.id)).toEqual({ ok: true })
    expect(listGitAccounts()).toEqual([])
    expect(koloft.inbox.all()).toEqual([])
    expect(koloft.highNotices).toEqual([])
  })

  it.each([
    { tool: 'hangs until its time limit', status: 'ok', cards: 0 },
    { tool: 'cannot be started', status: 'ok', cards: 0 },
    { tool: 'answers that it has no usable sign-in', status: 'expired', cards: 1 }
  ])(
    'an account signed in through the browser whose sign-in tool $tool, on a server that takes no call without a key: status $status, $cards card(s)',
    async ({ tool, status, cards }) => {
      const hanging = path.join(world, 'hanging-gcm.js')
      const started = path.join(world, 'hanging-gcm-started')
      const hangs = tool.startsWith('hangs')
      if (hangs) {
        fs.writeFileSync(
          hanging,
          `process.on('SIGTERM', () => process.exit(143))
require('fs').writeFileSync(${JSON.stringify(started)}, '')
setInterval(() => {}, 1000)`
        )
        process.env.KOLOFT_TEST_GCM = hanging
      }
      if (tool === 'cannot be started') delete process.env.KOLOFT_TEST_GCM
      saveSettings({
        gitAccounts: [account('gitea', forge.url, { gcmNamespace: OLD_NAMESPACE })]
      })
      const check = vi.spyOn(GitAccountChecks.prototype, 'checkOne')
      const koloft = launchKoloft(null, { gcmBin: path.join(world, 'no-such-tool') })
      if (hangs) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      koloft.service.checkAll()
      if (hangs) {
        await vi.waitFor(() => expect(fs.existsSync(started)).toBe(true), 5_000)
        vi.advanceTimersByTime(SIGN_IN_TOOL_TIME_LIMIT_MS)
      }
      await check.mock.results[0].value

      expect(listGitAccounts().map((a) => a.status)).toEqual([status])
      expect(openCards(koloft)).toHaveLength(cards)
      expect(koloft.highNotices).toHaveLength(cards)
    }
  )

  it('a server or a remote machine that cannot be reached makes no card, and a card already open for an account on that machine stays', async () => {
    const gone = await startFakeForge('gitea')
    await gone.close()
    const unreachable = account('gitea', gone.url)
    saveSettings({
      gitAccounts: [unreachable],
      gitMachines: {
        [MACHINE]: machineKeeps(dave({ status: 'expired', expiredAt: 5 }), dave({ login: 'erin' }))
      }
    })
    await gitTokenWrite(unreachable.host, 'dave', OLD_SECRET)
    const koloft = launchKoloft(null, {
      runOnMachine: async () => ({ code: SSH_LINK_BROKE_EXIT, stdout: '', stderr: '' })
    })
    const before = openCardIds(koloft)
    expect(openTitles(koloft)).toEqual([DAVE_ON_MACHINE])
    koloft.service.checkAll()
    await vi.waitFor(() =>
      expect(koloft.service.views().map((v) => [v.machine, v.login, v.checkError])).toEqual([
        [undefined, 'dave', 'offline'],
        [MACHINE, 'dave', 'offline'],
        [MACHINE, 'erin', 'offline']
      ])
    )
    expect(koloft.inbox.all().map((c) => c.id)).toEqual(before)
  })

  it('an account a check finds turned down on a remote machine gets one High card whose link names that machine, still one after a restart; the same login expiring on this Mac gets a card of its own; signing in again on the machine as someone else changes nothing, as the right person takes away only its card, and a later expiry there makes a new one', async () => {
    const both = account('gitea', forge.url)
    saveSettings({ gitAccounts: [both], gitMachines: { [MACHINE]: machineKeeps(both) } })
    forge.addUser('works-on-this-mac', { login: 'dave' })
    await gitTokenWrite(both.host, 'dave', 'works-on-this-mac')
    await keepOldSecret(both, MACHINE)
    const onMachine = machinePaths(machineHome, fileNameOf)
    fs.mkdirSync(path.dirname(onMachine.helper(both)), { recursive: true })
    fs.writeFileSync(onMachine.helper(both), machineHelperScript(both, onMachine))
    const statuses = (): string[] =>
      [undefined, MACHINE].flatMap((m) => listGitAccounts(m).map((a) => a.status))
    const checkFinds = async (here: string, there: string): Promise<void> => {
      koloft.service.checkAll()
      await vi.waitFor(() => expect(statuses()).toEqual([here, there]), A_CHECK_IS_DONE_WITHIN_MS)
    }

    let koloft = launchKoloft()
    expect(koloft.inbox.all()).toEqual([])
    await checkFinds('ok', 'expired')
    const [onDevbox] = openCards(koloft)
    expect(openCards(koloft)).toHaveLength(1)
    expect(onDevbox).toMatchObject({
      sourceName: 'Git accounts',
      level: 'high',
      title: expect.stringMatching(/^Gitea.* account expired: dave on devbox$/),
      links: [{ to: { type: 'settings', pane: 'connectors', machine: MACHINE } }]
    })
    expect(koloft.highNotices).toEqual([onDevbox.title])

    passTime(HOUR_MS)
    koloft = await restartKoloft(koloft)
    expect(openCardIds(koloft)).toEqual([onDevbox.id])
    expect(koloft.highNotices).toEqual([])

    forge.removeToken('works-on-this-mac')
    await checkFinds('expired', 'expired')
    const cards = openCardIds(koloft)
    expect(cards).toHaveLength(2)
    expect(cards).toContain(onDevbox.id)

    const signInOnMachineAs = (login: string): ReturnType<typeof pasted> => {
      forge.addUser(secretOf(login), { login })
      return pasted(koloft, {
        platform: 'gitea',
        url: forge.url,
        token: secretOf(login),
        machine: MACHINE,
        again: 'dave'
      })
    }
    const before = { accounts: listGitAccounts(MACHINE), secrets: secretsKept() }
    expect(await signInOnMachineAs('mallory')).toEqual({
      message: 'You signed in as mallory. This account is dave. Nothing was changed.'
    })
    expect({ accounts: listGitAccounts(MACHINE), secrets: secretsKept() }).toEqual(before)
    expect(openCardIds(koloft)).toEqual(cards)
    expect(await signInOnMachineAs('dave')).toEqual({ saved: true })
    expect(statuses()).toEqual(['expired', 'ok'])
    const onThisMac = cards.filter((id) => id !== onDevbox.id)
    expect(openCardIds(koloft)).toEqual(onThisMac)

    passTime(DAY_MS)
    forge.removeToken(secretOf('dave'))
    await checkFinds('expired', 'expired')
    expect(openCards(koloft)).toHaveLength(2)
    expect(openCardIds(koloft)).toContain(onThisMac[0])
    expect(openCardIds(koloft)).not.toContain(onDevbox.id)
  }, 30_000)

  it('an account an older Koloft saved as expired on this Mac and on two remote machines gets one card for each place; the last workspace of a machine leaving the sidebar takes only its card, and one added there again brings one back', async () => {
    saveSettings({
      gitAccounts: [dave({ status: 'expired' })],
      gitMachines: {
        [MACHINE]: machineKeeps(dave({ status: 'expired' })),
        [OTHER_MACHINE]: machineKeeps(dave({ status: 'expired' }))
      }
    })
    machinesInSidebar = [MACHINE, OTHER_MACHINE]
    let koloft = launchKoloft()
    const everywhere = [DAVE_HERE, DAVE_ON_OTHER_MACHINE, DAVE_ON_MACHINE]
    expect(openTitles(koloft)).toEqual(everywhere)
    const others = openCards(koloft)
      .filter((c) => c.title !== DAVE_ON_MACHINE)
      .map((c) => c.id)

    koloft.sidebarNowHasWorkspacesOn([OTHER_MACHINE])
    expect(openCardIds(koloft)).toEqual(others)
    koloft = await restartKoloft(koloft)
    expect(openCardIds(koloft)).toEqual(others)
    expect(listGitAccounts(MACHINE)).toHaveLength(1)

    koloft.sidebarNowHasWorkspacesOn([MACHINE, OTHER_MACHINE])
    expect(openTitles(koloft)).toEqual(everywhere)
    expect(koloft.highNotices).toEqual([DAVE_ON_MACHINE])
  })

  it.each([
    { away: 'an hour', ms: HOUR_MS },
    { away: 'longer than the Inbox keeps closed cards', ms: DONE_KEPT_MS + DAY_MS }
  ])(
    'a dismissed card of an account on a remote machine stays closed when a workspace there comes back to the sidebar after $away and a restart',
    async ({ ms }) => {
      saveSettings({
        gitMachines: { [MACHINE]: machineKeeps(dave({ status: 'expired', expiredAt: 5 })) }
      })
      let koloft = launchKoloft()
      expect(openTitles(koloft)).toEqual([DAVE_ON_MACHINE])
      koloft.inbox.dismiss(openCardIds(koloft)[0])
      koloft.sidebarNowHasWorkspacesOn([])
      passTime(ms)
      koloft = await restartKoloft(koloft)
      koloft.sidebarNowHasWorkspacesOn([MACHINE])
      expect(openCards(koloft)).toEqual([])
      expect(koloft.highNotices).toEqual([])
    }
  )
})

interface WayToSignIn {
  platform: GitPlatform
  url: string
  gcm?: boolean
  signIn(
    k: RunningKoloft,
    who: { login: string; again?: string; machine?: string }
  ): Promise<{ saved: true } | { message: string }>
}

async function finishedInBrowser(
  k: RunningKoloft,
  start: () => ReturnType<GitAccountService['loginStart']>
): Promise<{ saved: true } | { message: string }> {
  const before = k.progress.length
  expect(await start()).toEqual({ ok: true })
  return endOfSignIn(k, before)
}

async function endOfSignIn(
  k: RunningKoloft,
  before: number
): Promise<{ saved: true } | { message: string }> {
  const end = await vi.waitFor(() => {
    const p = k.progress.slice(before).find((x) => x.phase === 'saved' || x.phase === 'failed')
    expect(p).toBeDefined()
    return p!
  }, SIGN_IN_FINISHES_WITHIN_MS)
  return end.phase === 'failed' ? { message: end.message } : { saved: true }
}

async function pasted(
  k: RunningKoloft,
  add: Parameters<GitAccountService['addToken']>[0]
): Promise<{ saved: true } | { message: string }> {
  const r = await k.service.addToken(add)
  if (r.ok) return { saved: true }
  return { message: 'message' in r ? r.message : r.error }
}

const secretOf = (login: string): string => `new-secret-of-${login}`

const WAYS: Record<string, WayToSignIn> = {
  "GitHub's browser code flow": {
    platform: 'github',
    url: 'https://github.com',
    signIn: (k, { login, again, machine }) => {
      github.addUser(secretOf(login), { login })
      process.env.KOLOFT_FAKE_GH_LOGIN_TOKEN = secretOf(login)
      fs.writeFileSync(path.join(world, 'approve-gh-login'), '')
      return finishedInBrowser(k, () => k.service.loginStart('github', '', machine, again))
    }
  },
  "Git Credential Manager's browser flow": {
    platform: 'gitea',
    url: forge.url,
    gcm: true,
    signIn: (k, { login, again, machine }) => {
      forge.addUser(secretOf(login), { login })
      fs.writeFileSync(
        path.join(world, 'approve-gcm-login'),
        JSON.stringify({ username: 'OAUTH_USER', password: secretOf(login) })
      )
      return finishedInBrowser(k, () => k.service.loginStart('gitea', forge.url, machine, again))
    }
  },
  'a pasted token': {
    platform: 'ghes',
    url: github.url,
    signIn: (k, { login, again, machine }) => {
      github.addUser(secretOf(login), { login })
      return pasted(k, {
        platform: 'ghes',
        url: github.url,
        token: secretOf(login),
        ...(machine && { machine }),
        ...(again && { again })
      })
    }
  },
  '"other server" username and token': {
    platform: 'other',
    url: 'https://git.example.com',
    signIn: (k, { login, again, machine }) =>
      pasted(k, {
        platform: 'other',
        url: 'https://git.example.com',
        token: secretOf(login),
        username: login,
        ...(machine && { machine }),
        ...(again && { again })
      })
  }
}

function installGcmOnTheMachine(): void {
  const gcm = path.join(machineHome, '.koloft', 'gcm', 'git-credential-manager')
  fs.mkdirSync(path.dirname(gcm), { recursive: true })
  fs.writeFileSync(gcm, `#!/bin/sh\nexec '${process.execPath}' '${FAKE_GCM}' "$@"\n`, {
    mode: 0o755
  })
}

async function keepOldSecret(a: GitAccount, machine: string | undefined): Promise<void> {
  if (!a.gcmNamespace && !machine) {
    await gitTokenWrite(a.host, a.login, OLD_SECRET)
    return
  }
  const file = a.gcmNamespace
    ? path.join(machine ? machineGitDir : world, 'gcm-store', GCM_STORE)
    : path.join(machineGitDir, 'secrets', fileNameOf(a.id))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(
    file,
    a.gcmNamespace
      ? JSON.stringify({ [a.gcmNamespace]: { username: 'OAUTH_USER', password: OLD_SECRET } })
      : OLD_SECRET
  )
}

function secretsKept(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const parsed = (text: string): unknown => {
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }
  if (fs.existsSync(keychainFile)) out.keychain = parsed(fs.readFileSync(keychainFile, 'utf8'))
  for (const dir of [
    path.join(world, 'gcm-store'),
    path.join(machineGitDir, 'gcm-store'),
    path.join(machineGitDir, 'secrets'),
    signInStores
  ])
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      const file = path.join(dir, name)
      out[file] = fs.statSync(file).isFile() ? parsed(fs.readFileSync(file, 'utf8')) : 'a folder'
    }
  return out
}

describe('signing in again to an account that needs it', () => {
  const cases = Object.keys(WAYS).flatMap((way) => [
    { way, where: 'this Mac', machine: undefined },
    { way, where: 'a remote machine', machine: MACHINE }
  ])

  it.each(cases)(
    'with $way on $where: finished as someone else it changes nothing, keeps no new secret and says who signed in; finished as the same login in other letter case it works; Add account still takes anyone',
    async ({ way, machine }) => {
      const { platform, url, gcm, signIn } = WAYS[way]
      const expired = account(platform, url, {
        status: 'expired',
        expiredAt: 5,
        ...(gcm && { gcmNamespace: OLD_NAMESPACE })
      })
      const kept = {
        accounts: [expired],
        picks: [{ repo: '/repos/app/.git', account: expired.id }]
      }
      saveSettings(
        machine
          ? { gitMachines: { [machine]: { ...kept, dismissed: [] } } }
          : { gitAccounts: kept.accounts, gitPicks: kept.picks }
      )
      if (machine) installGcmOnTheMachine()
      await keepOldSecret(expired, machine)
      const secretsBefore = secretsKept()
      expect(JSON.stringify(secretsBefore)).toContain(OLD_SECRET)
      const erase = vi.spyOn(CredentialManager.prototype, 'erase')
      const koloft = launchKoloft()
      const signInAndLetErasesFinish = async (
        login: string,
        again?: string
      ): ReturnType<typeof signIn> => {
        const end = await signIn(koloft, { login, again, machine })
        await Promise.all(erase.mock.results.map((r) => r.value))
        return end
      }

      expect(await signInAndLetErasesFinish('mallory', 'dave')).toEqual({
        message: 'You signed in as mallory. This account is dave. Nothing was changed.'
      })
      expect(listGitAccounts(machine)).toEqual(kept.accounts)
      expect(listGitPicks(machine)).toEqual(kept.picks)
      await vi.waitFor(() => expect(secretsKept()).toEqual(secretsBefore), 5_000)

      expect(await signInAndLetErasesFinish('Dave', 'dave')).toEqual({
        saved: true
      })
      expect(listGitAccounts(machine).map((a) => [a.id, a.status])).toEqual([[expired.id, 'ok']])
      expect(listGitPicks(machine)).toEqual(kept.picks)
      expect(JSON.stringify(secretsKept())).toContain(secretOf('Dave'))

      expect(await signInAndLetErasesFinish('mallory')).toEqual({ saved: true })
      expect(listGitAccounts(machine).map((a) => a.login)).toEqual(['Dave', 'mallory'])
    },
    30_000
  )

  it.each([
    { step: 'waiting in the browser', machine: undefined },
    { step: 'still getting a remote machine ready', machine: MACHINE }
  ])(
    "called off while $step, alice's sign-in makes way for bob's: his starts at once, finishes as bob and leaves alice as she was",
    async ({ machine }) => {
      const [alice, bob] = ['alice', 'bob'].map((login) =>
        account('gitea', forge.url, {
          login,
          default: login === 'alice',
          status: 'expired',
          expiredAt: 5,
          gcmNamespace: `koloft-test-old-${login}`
        })
      )
      const accounts = [alice, bob]
      saveSettings(
        machine
          ? { gitMachines: { [machine]: { accounts, picks: [], dismissed: [] } } }
          : { gitAccounts: accounts }
      )
      if (machine) installGcmOnTheMachine()
      let machineAnswersAlice = (): void => {}
      const heldForAlice = new Promise<void>((resolve) => (machineAnswersAlice = resolve))
      let callsToTheMachine = 0
      const koloft = launchKoloft(null, {
        runOnMachine: async (...call) => {
          if (++callsToTheMachine === 1) await heldForAlice
          return runOnMachine(...call)
        }
      })
      const { service, progress } = koloft
      const browserOpen = (since: number): Promise<void> =>
        vi.waitFor(
          () =>
            expect(progress.slice(since)).toContainEqual({
              phase: 'browser',
              url: expect.any(String)
            }),
          SIGN_IN_FINISHES_WITHIN_MS
        )
      const erase = vi.spyOn(CredentialManager.prototype, 'erase')

      const aliceStart = service.loginStart('gitea', forge.url, machine, 'alice')
      if (machine) await vi.waitFor(() => expect(callsToTheMachine).toBe(1))
      else await browserOpen(0)

      const bobSince = progress.length
      service.loginCancel()
      expect(await service.loginStart('gitea', forge.url, machine, 'bob')).toEqual({ ok: true })
      machineAnswersAlice()
      await aliceStart
      await browserOpen(bobSince)
      if (!machine) await vi.waitFor(() => expect(erase).toHaveBeenCalledTimes(1))
      await Promise.all(erase.mock.results.map((r) => r.value))

      forge.addUser(secretOf('bob'), { login: 'bob' })
      fs.writeFileSync(
        path.join(world, 'approve-gcm-login'),
        JSON.stringify({ username: 'OAUTH_USER', password: secretOf('bob') })
      )
      expect(await endOfSignIn(koloft, bobSince)).toEqual({ saved: true })
      await Promise.all(erase.mock.results.map((r) => r.value))
      const after = Object.fromEntries(listGitAccounts(machine).map((a) => [a.login, a]))
      expect(after).toEqual({ alice, bob: expect.objectContaining({ status: 'ok' }) })
    },
    30_000
  )
})
