import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { expect, launchApp, test } from './helpers/app'
import { cdpEndpointOf, connectCdp, guestByUrl, openTabs, openViaAgent } from './helpers/browser'
import { codexCalls, startCodex } from './helpers/codex'
import {
  agySessionCalls,
  codexTrustsWorkspaceA,
  installAgy,
  installCodex,
  processesNaming,
  seedSettings,
  trustInAgy,
  type E2EEnv
} from './helpers/env'
import { startEchoServer } from './helpers/fixtureServer'
import { startAgyInWsAAndEndItsFirstTurn } from './helpers/localAgents'
import {
  oneStillRunning,
  openSessionTerminal,
  panelShellPid,
  panelTerm,
  processAlive,
  readCalls,
  resumedId,
  runIn,
  setNextSessionTitle,
  startSessionIn,
  switchToRow,
  terminalText,
  waitBooted,
  waitForCalls,
  waitStartupTurnOver
} from './helpers/p1'
import { launchWithRemote } from './helpers/remote'
import { koloftInSession, startRemoteTab } from './helpers/remoteTab'

const LONGER_THAN_ANY_ONE_TEST_MS = '1000000'
const KOLOFT_ENDS_WITHIN_MS = 30_000
const WORK_SHOWS_ITSELF_WITHIN_MS = 30_000
const RESUMED_WITHIN_MS = 60_000
const AT_REST_LONG_ENOUGH_MS = 4000
const SEVERAL_TIMES_THAT_REST_MS = 12_000
const TWO_MINUTES_OF_STEPS_MS = 400_000

const row = (page: Page, tabId: string): Locator =>
  page.locator(`.ws .ws-tab[data-tab-id="${tabId}"]`)
const activeTab = async (page: Page): Promise<string> =>
  (await page.locator('.ws .ws-tab.active').getAttribute('data-tab-id'))!
const openNow = (page: Page) => page.evaluate(() => window.api.tabs.list())
const type = (page: Page, tabId: string, keys: string): Promise<void> =>
  page.evaluate(([id, k]) => window.api.terminal.write(id, k), [tabId, keys])
const shows = (page: Page, tabId: string, state: string): Promise<void> =>
  expect(row(page, tabId)).toHaveClass(new RegExp(`\\b${state}\\b`), {
    timeout: WORK_SHOWS_ITSELF_WITHIN_MS
  })

const quitQuestion = (page: Page): Locator =>
  page.locator('.modal').filter({ hasText: 'Quit Koloft?' })

const quitsLikeCmdQ = (app: ElectronApplication): Promise<void> =>
  app.evaluate(({ app }) => void setImmediate(() => app.quit()))

const ends = (koloft: number): Promise<void> =>
  expect.poll(() => processAlive(koloft), { timeout: KOLOFT_ENDS_WITHIN_MS }).toBe(false)

interface Koloft {
  app: ElectronApplication
  page: Page
  pid: number
}

async function keepsRunningAndQuits({ app, page, pid }: Koloft): Promise<void> {
  await quitsLikeCmdQ(app)
  await quitQuestion(page).getByRole('button', { name: 'Keep running & quit' }).click()
  await ends(pid)
}

async function opens(
  env: E2EEnv,
  launch: () => Promise<Omit<Koloft, 'pid'>> = async () => {
    const app = await launchApp(env)
    return { app, page: await app.firstWindow() }
  }
): Promise<Koloft> {
  const { app, page } = await launch()
  await waitBooted(page)
  return { app, page, pid: app.process().pid! }
}

async function claudeTitled(page: Page, env: E2EEnv, ws: string, title: string) {
  setNextSessionTitle(env, title)
  const before = readCalls(env).length
  await startSessionIn(page, ws)
  await waitStartupTurnOver(page, ws, title)
  const { pid, sessionId } = readCalls(env)[before]
  return { tab: await activeTab(page), pid, sessionId }
}

const linesIn = (file: string): number =>
  fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').length - 1 : 0

async function goesOnWriting(file: string): Promise<void> {
  const now = linesIn(file)
  await expect
    .poll(() => linesIn(file), { timeout: WORK_SHOWS_ITSELF_WITHIN_MS })
    .toBeGreaterThan(now + 1)
}

const busyCount = async (page: Page, tabId: string): Promise<number[]> =>
  [...(await terminalText(page, tabId)).matchAll(/busy (\d+)/g)].map(([, n]) => Number(n))

async function everyLineOfItsWorkIsThereOnce(page: Page, tabId: string): Promise<void> {
  await expect
    .poll(async () => (await busyCount(page, tabId)).length, {
      timeout: WORK_SHOWS_ITSELF_WITHIN_MS
    })
    .toBeGreaterThan(0)
  const counted = await busyCount(page, tabId)
  expect(counted).toEqual(counted.map((_, i) => i + 1))
  await expect
    .poll(async () => (await busyCount(page, tabId)).length, {
      timeout: WORK_SHOWS_ITSELF_WITHIN_MS
    })
    .toBeGreaterThan(counted.length)
}

const terminalHost = (env: E2EEnv): number =>
  Number.parseInt(
    fs
      .readdirSync(path.join(env.userData, 'terminal-hosts'))
      .find((name) => name.endsWith('.sock'))!
  )

test.beforeEach(({ env }) => {
  seedSettings(env, { hintsOff: true })
  for (const agent of ['claude', 'codex', 'agy'])
    fs.writeFileSync(path.join(env.home, `fake-${agent}-busy-ms`), LONGER_THAN_ANY_ONE_TEST_MS)
})

test.describe('sessions and Workbench terminals on this Mac while Koloft is away', () => {
  // ADR-0062
  test('⌘Q lists what has work in hand and Esc stays; kept running, they go on through that quit, a crash and an update’s restart, which asks nothing, and each time are back in the same tabs with every line, the right state, their web page and browser control, which opens another; a Codex session is resumed, with its terminal still at work', async ({
    env
  }) => {
    test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    installCodex(env)
    codexTrustsWorkspaceA(env)
    const site = await startEchoServer()
    const webPage = site.page('/kept', '<title>Kept page</title>')
    const tocks = path.join(env.home, 'tocks')
    let { app, page, pid } = await opens(env)
    try {
      const agy = await startAgyInWsAAndEndItsFirstTurn(page)
      await type(page, agy, '/busy\r')
      await startCodex(page, env)
      const codex = await activeTab(page)
      await openSessionTerminal(app, page)
      await runIn(page, panelTerm(page), `while sleep 1; do echo tock >> '${tocks}'; done`)
      await type(page, codex, '/busy\r')
      const asks = await claudeTitled(page, env, 'ws-b', 'Asks')
      await type(page, asks.tab, '/bash make build\r')
      const works = await claudeTitled(page, env, 'ws-b', 'Works')
      const browserControl = await cdpEndpointOf(env)
      await openViaAgent(page, webPage)
      await guestByUrl(app, webPage)
      await type(page, works.tab, '/busy\r')
      for (const tab of [agy, codex, works.tab]) await shows(page, tab, 'st-working')
      await shows(page, asks.tab, 'st-approval')
      await goesOnWriting(tocks)
      const [shell] = (await openNow(page)).shells
      expect(shell.ownerTabId).toBe(codex)
      const agyPid = agySessionCalls(env).at(-1)!.pid
      const launches = (): number[] => [readCalls(env).length, agySessionCalls(env).length]
      const launchedOnce = launches()

      await quitsLikeCmdQ(app)
      const question = quitQuestion(page)
      for (const line of [
        'Works · working',
        'Asks · waiting for approval',
        '· terminal',
        'Codex sessions on this Mac stop either way'
      ])
        await expect(question).toContainText(line)
      await page.keyboard.press('Escape')
      await expect(question).toHaveCount(0)
      expect(processAlive(pid)).toBe(true)

      await quitsLikeCmdQ(app)
      await expect(question.getByRole('button', { name: 'Keep running & quit' })).toBeFocused()
      await page.keyboard.press('Enter')
      await ends(pid)

      const crashes = async (): Promise<void> => {
        process.kill(pid, 'SIGKILL')
        await ends(pid)
      }
      const restartsForAnUpdate = async (): Promise<void> => {
        await app.evaluate(({ app, ipcMain }) => {
          app.relaunch = () => {}
          setImmediate(() => ipcMain.emit('update:restart', {}))
        })
        await ends(pid)
      }
      for (const leaves of [async () => {}, crashes, restartsForAnUpdate]) {
        await leaves()
        await goesOnWriting(tocks)
        expect([works.pid, asks.pid, agyPid].map(processAlive)).toEqual([true, true, true])
        expect(processAlive(codexCalls(env).at(-1)!.pid)).toBe(false)

        ;({ app, page, pid } = await opens(env))
        await expect
          .poll(async () => (await openNow(page)).tabs.map((t) => t.id), {
            timeout: RESUMED_WITHIN_MS
          })
          .toEqual(expect.arrayContaining([agy, asks.tab, works.tab]))
        await expect
          .poll(
            async () => {
              const { tabs, shells } = await openNow(page)
              return shells.map((s) => [s.id, tabs.find((t) => t.id === s.ownerTabId)?.kind])
            },
            { timeout: RESUMED_WITHIN_MS }
          )
          .toEqual([[shell.id, 'codex']])
        expect((await openNow(page)).tabs).toHaveLength(4)
        expect(launches()).toEqual(launchedOnce)
        for (const tab of [agy, works.tab]) await shows(page, tab, 'st-working')
        await shows(page, asks.tab, 'st-approval')
        await switchToRow(page, row(page, works.tab))
        await everyLineOfItsWorkIsThereOnce(page, works.tab)
        await openTabs(page).filter({ hasText: 'Kept page' }).click()
        await guestByUrl(app, webPage)
        const browser = await connectCdp(page, browserControl)
        const [context] = browser.contexts()
        expect(context.pages().map((p) => p.url())).toEqual([webPage])
        const another = await context.newPage()
        expect(await another.evaluate(() => 6 * 7)).toBe(42)
        await another.close()
        await browser.close()
      }

      await switchToRow(page, row(page, asks.tab))
      expect(await terminalText(page, asks.tab)).not.toContain('Ran: make build')
      await type(page, asks.tab, '1')
      await expect.poll(() => terminalText(page, asks.tab)).toContain('Ran: make build')
      await shows(page, asks.tab, 'st-waiting')
      expect(await koloftInSession(page, asks.tab, 'session list')).toBe('0')
    } finally {
      await app.close().catch(() => {})
      await site.close()
    }
  })

  test('“Stop all & quit” leaves nothing Koloft started on this Mac; the next launch resumes the session but opens no terminal again; and with nothing in hand Koloft quits with no question and stops everything too', async ({
    env
  }) => {
    test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
    let { app, page, pid } = await opens(env)
    try {
      const works = await claudeTitled(page, env, 'ws-a', 'Works')
      await openSessionTerminal(app, page)
      const shell = await panelShellPid(page, 'shell')
      await runIn(page, panelTerm(page), 'sleep 654')
      await type(page, works.tab, '/busy\r')
      await shows(page, works.tab, 'st-working')
      await quitsLikeCmdQ(app)
      await expect(quitQuestion(page)).toContainText('sleep 654 · terminal')
      await quitQuestion(page).getByRole('button', { name: 'Stop all & quit' }).click()
      await ends(pid)
      await expect.poll(() => processesNaming(env.home)).toEqual([])
      expect(processAlive(shell)).toBe(false)
      fs.writeFileSync(path.join(env.home, 'fake-claude-resume-runs-no-turn'), '')

      ;({ app, page, pid } = await opens(env))
      const [, again] = await waitForCalls(env, 2)
      expect(resumedId(again)).toBe(works.sessionId)
      await expect(page.locator('.ws .ws-tab')).toHaveClass(/\bst-(waiting|idle)\b/, {
        timeout: RESUMED_WITHIN_MS
      })
      const { tabs, shells } = await openNow(page)
      expect([tabs.length, shells.length]).toEqual([1, 0])

      await quitsLikeCmdQ(app)
      await ends(pid)
      await expect.poll(() => processesNaming(env.home)).toEqual([])
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('no question is asked when only a Codex session here and a session on another machine work: the first stops, the other goes on there; nor when the Mac shuts down, which stops all that works here', async ({
    env
  }) => {
    test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
    installCodex(env)
    codexTrustsWorkspaceA(env)
    let { app, page, pid } = await opens(env, () => launchWithRemote(env))
    try {
      const codex = await startCodex(page, env)
      await type(page, await activeTab(page), '/busy\r')
      const far = await startRemoteTab(page, env, 'claude')
      await type(page, far, '/busy\r')
      await shows(page, far, 'st-working')
      const [onTheMachine] = readCalls(env)
      await quitsLikeCmdQ(app)
      await ends(pid)
      expect([codex.pid, onTheMachine.pid].map(processAlive)).toEqual([false, true])

      ;({ app, page, pid } = await opens(env))
      const works = await claudeTitled(page, env, 'ws-b', 'Works')
      await openSessionTerminal(app, page)
      const shell = await panelShellPid(page, 'shell')
      await runIn(page, panelTerm(page), 'sleep 654')
      await type(page, works.tab, '/busy\r')
      await shows(page, works.tab, 'st-working')
      await app.evaluate(({ app, powerMonitor }) => {
        powerMonitor.emit('shutdown')
        setImmediate(() => app.quit())
      })
      await ends(pid)
      await expect.poll(() => [works.pid, shell].map(processAlive)).toEqual([false, false])
    } finally {
      await app.close().catch(() => {})
    }
  })

  // ADR-0062
  test('what rests long enough without Koloft is stopped, a finished session and an empty terminal, and the session is resumed when Koloft opens; one that waits for an approval or an answer, or still runs something, and a terminal that runs a command, are kept', async ({
    env
  }) => {
    test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
    env.launchEnv.KOLOFT_STOPS_WHAT_RESTS_MS = String(AT_REST_LONG_ENOUGH_MS)
    fs.writeFileSync(path.join(env.home, 'fake-claude-bg-ms'), LONGER_THAN_ANY_ONE_TEST_MS)
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    let { app, page, pid } = await opens(env)
    try {
      const agy = await startAgyInWsAAndEndItsFirstTurn(page)
      const agyPid = agySessionCalls(env).at(-1)!.pid
      const agyLaunches = agySessionCalls(env).length
      const finished = await claudeTitled(page, env, 'ws-b', 'Finished')
      await openSessionTerminal(app, page)
      const emptyShell = await panelShellPid(page, 'empty')
      await openSessionTerminal(app, page)
      const busyShell = await panelShellPid(page, 'busy')
      await runIn(page, panelTerm(page), 'sleep 654')
      const asks = await claudeTitled(page, env, 'ws-b', 'Asks')
      await type(page, asks.tab, '/bash true\r')
      await shows(page, asks.tab, 'st-approval')
      const wantsAnAnswer = await claudeTitled(page, env, 'ws-b', 'Wants an answer')
      await type(page, wantsAnAnswer.tab, '/ask Which one?|Red|Blue\r')
      await shows(page, wantsAnAnswer.tab, 'st-approval')
      const builds = await claudeTitled(page, env, 'ws-b', 'Builds')
      await type(page, builds.tab, '/bg-shell\r')
      await expect(oneStillRunning(row(page, builds.tab))).toBeVisible({
        timeout: WORK_SHOWS_ITSELF_WITHIN_MS
      })
      const kept = [asks, wantsAnAnswer, builds]
      const shells = (await openNow(page)).shells
      const launches = readCalls(env).length

      await keepsRunningAndQuits({ app, page, pid })
      await expect
        .poll(() => [finished.pid, agyPid, emptyShell].map(processAlive), {
          timeout: WORK_SHOWS_ITSELF_WITHIN_MS
        })
        .toEqual([false, false, false])
      await new Promise((resolve) => setTimeout(resolve, SEVERAL_TIMES_THAT_REST_MS))
      expect([...kept.map(({ pid }) => pid), busyShell].map(processAlive)).toEqual(
        Array(4).fill(true)
      )

      ;({ app, page, pid } = await opens(env))
      const calls = await waitForCalls(env, launches + 1)
      expect(calls.slice(launches).map(resumedId)).toEqual([finished.sessionId])
      await expect.poll(() => agySessionCalls(env).length).toBe(agyLaunches + 1)
      await expect
        .poll(async () => (await openNow(page)).tabs.length, { timeout: RESUMED_WITHIN_MS })
        .toBe(5)
      const back = await openNow(page)
      const ids = back.tabs.map((t) => t.id)
      expect(ids).toEqual(expect.arrayContaining(kept.map(({ tab }) => tab)))
      expect([agy, finished.tab].some((id) => ids.includes(id))).toBe(false)
      const resumed = back.tabs.find((t) => t.sessionId === finished.sessionId)
      expect(back.shells).toMatchObject([{ id: shells[1].id, ownerTabId: resumed?.id }])
      await shows(page, asks.tab, 'st-approval')
      await shows(page, wantsAnAnswer.tab, 'st-approval')
      await expect(oneStillRunning(row(page, builds.tab))).toBeVisible()
      await switchToRow(page, row(page, wantsAnAnswer.tab))
      await type(page, wantsAnAnswer.tab, '1')
      await expect.poll(() => terminalText(page, wantsAnAnswer.tab)).toContain('Picked: Red')
    } finally {
      await app.close().catch(() => {})
    }
  })

  // ADR-0062
  test('a terminal host that hangs is ended when Koloft opens, and its session is resumed', async ({
    env
  }) => {
    test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
    let { app, page, pid } = await opens(env)
    try {
      const works = await claudeTitled(page, env, 'ws-a', 'Works')
      await type(page, works.tab, '/busy\r')
      await shows(page, works.tab, 'st-working')
      await keepsRunningAndQuits({ app, page, pid })
      const host = terminalHost(env)
      process.kill(host, 'SIGSTOP')

      ;({ app, page, pid } = await opens(env))
      const [, again] = await waitForCalls(env, 2)
      expect(resumedId(again)).toBe(works.sessionId)
      expect([host, works.pid].map(processAlive)).toEqual([false, false])
      await expect(page.locator('.ws .ws-tab')).toHaveCount(1)
    } finally {
      await app.close().catch(() => {})
    }
  })
})
