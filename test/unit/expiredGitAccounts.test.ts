import { afterAll, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import {
  EACH_WAY_ONCE,
  MACHINE,
  OLD_SECRET,
  SIGN_IN_FINISHES_WITHIN_MS,
  account,
  approveInTheBrowser,
  eachCaseHasAFreshMacAndMachine,
  endOfSignIn,
  installGcmOnTheMachine,
  keepOldSecret,
  launchKoloft,
  machineHome,
  openCardIds,
  openCards,
  passTime,
  pasted,
  restartKoloft,
  runOnMachine,
  secretOf,
  secretsKept,
  sidebarStartsWithWorkspacesOn,
  world,
  type EndOfSignIn,
  type RunningKoloft
} from './helpers/gitAccountsWorld'
import { NODE_ENDS_WITH_THIS_TEST } from './helpers/endsWithThisTest'
import { forge, github } from './helpers/gitAccountServers'
import { startFakeForge } from '../e2e/helpers/fakeForge'
import { gitTokenWrite } from '../../src/main/accounts'
import { GitAccountChecks } from '../../src/main/gitAccountChecks'
import { listGitAccounts, listGitPicks } from '../../src/main/gitAccounts'
import { fileNameOf } from '../../src/main/gitConfigFile'
import { CredentialManager } from '../../src/main/gitCredentialManager'
import { machineHelperScript, machinePaths } from '../../src/main/remote/gitAccounts'
import { SSH_LINK_BROKE_EXIT } from '../../src/main/remote/ssh'
import { saveSettings } from '../../src/main/settings'
import { gitPlatformName } from '../../src/shared/gitAccountOps'
import { DONE_KEPT_MS } from '../../src/shared/inbox'
import {
  GIT_PLATFORMS,
  type GitAccount,
  type GitMachine,
  type GitPlatform
} from '../../src/shared/types'

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const OTHER_MACHINE = 'buildbox'
const DAVE_HERE = 'GitHub account expired: dave'
const DAVE_ON_MACHINE = `${DAVE_HERE} on ${MACHINE}`
const DAVE_ON_OTHER_MACHINE = `${DAVE_HERE} on ${OTHER_MACHINE}`
const OLD_NAMESPACE = 'koloft-test-old'
const A_CHECK_IS_DONE_WITHIN_MS = 10_000
const SIGN_IN_TOOL_TIME_LIMIT_MS = 20_000

const dave = (over: Partial<GitAccount> = {}): GitAccount =>
  account('github', 'https://github.com', over)

const openTitles = (k: RunningKoloft): string[] =>
  openCards(k)
    .map((c) => c.title)
    .sort()
const machineKeeps = (...accounts: GitAccount[]): GitMachine => ({
  accounts,
  picks: [],
  dismissed: []
})

eachCaseHasAFreshMacAndMachine()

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
${NODE_ENDS_WITH_THIS_TEST}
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
    sidebarStartsWithWorkspacesOn([MACHINE, OTHER_MACHINE])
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

describe('signing in again to an account that needs it', () => {
  const cases = EACH_WAY_ONCE.flatMap((w) => [
    { ...w, where: 'this Mac', machine: undefined },
    { ...w, where: 'a remote machine', machine: MACHINE }
  ])

  it.each(cases)(
    'with $way on $where: finished as someone else it changes nothing, keeps no new secret and says who signed in; finished as the same login in other letter case it works; Add account still takes anyone',
    async ({ platform, url, gcm, signIn, machine }) => {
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
      ): Promise<EndOfSignIn> => {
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
      approveInTheBrowser(secretOf('bob'))
      expect(await endOfSignIn(koloft, bobSince)).toEqual({ saved: true })
      await Promise.all(erase.mock.results.map((r) => r.value))
      const after = Object.fromEntries(listGitAccounts(machine).map((a) => [a.login, a]))
      expect(after).toEqual({ alice, bob: expect.objectContaining({ status: 'ok' }) })
    },
    30_000
  )
})
