import fs from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { seedSettings, type E2EEnv } from './helpers/env'
import {
  processAlive,
  readAllCalls,
  resumedId,
  seedJsonl,
  sendShortcut,
  startSessionIn,
  switchToRow,
  termIds,
  terminalText,
  waitBooted,
  wsRows
} from './helpers/p1'
import { openTabsFile } from './helpers/restartTabs'
import {
  SETUP_STEP_MS,
  clickConnectAccountAgain,
  connectAccountFromSettings,
  koloftIn,
  launchesElsewhere,
  pasteAsks,
  setupBanner,
  setupLaunches,
  setupTabIds,
  typeInTab,
  useTestConnector,
  whatTheTabAsksTheOwner
} from './helpers/connectorSetup'
import { connectorPasteModalTitle } from '../../src/core/connector'
import { OWNER } from '../../src/core/ownerInstructions'
import { connectorKeyAskSummary } from '../../src/main/connectors/connectorSetupHost'

test.setTimeout(300_000)

const WAITING_TO_IDLE_MS = 1000
const IDLE_TO_SLEEP_MS = 3000
const TWO_FULL_IDLE_AND_SLEEP_SPANS_MS = 2 * (WAITING_TO_IDLE_MS + IDLE_TO_SLEEP_MS)
const SAMPLED_EVERY_MS = 500
const KEY_ASK = connectorKeyAskSummary('Test Service')

async function theOneSetupTabOtherThan(page: Page, oldTabId: string): Promise<string> {
  await expect
    .poll(async () => (await setupTabIds(page)).filter((id) => id !== oldTabId), {
      timeout: SETUP_STEP_MS
    })
    .toHaveLength(1)
  const ids = await setupTabIds(page)
  expect(ids).toHaveLength(1)
  return ids[0]
}

async function finishTheSetupWithAKey(
  page: Page,
  setupTab: string,
  account: string
): Promise<void> {
  await typeInTab(page, setupTab, '/koloft connector-setup ask-paste')
  const dialog = page.getByRole('dialog', {
    name: connectorPasteModalTitle('Test Service', 'add')
  })
  await expect(dialog).toBeVisible({ timeout: SETUP_STEP_MS })
  await dialog.locator('input[type="password"]').fill(`test-key:${account}:k1`)
  await dialog.getByRole('button', { name: 'Save key' }).click()
  await expect(setupBanner(page)).toContainText(account, { timeout: SETUP_STEP_MS })
}

function savedOpenTabs(env: E2EEnv): { sessionId: string }[] {
  return (
    JSON.parse(fs.readFileSync(openTabsFile(env), 'utf8')) as { tabs: { sessionId: string }[] }
  ).tabs
}

test.describe('A connector setup tab’s life: restart, staying awake, crash, close and relaunch', () => {
  test('Restart Session keeps it a setup tab: the same conversation resumes under a new tab id, the banner stays, connector-setup works there, and it is not given the owner’s instructions for every workspace, which a plain session gets; Cancel in the banner closes the tab and forgets the setup', async ({
    env
  }) => {
    useTestConnector(env)
    const FOR_EVERY_WORKSPACE = 'Never touch the release branch.'
    seedSettings(env, {
      everyWorkspaceInstructions: [{ text: FOR_EVERY_WORKSPACE, at: 1, by: OWNER }]
    })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      expect(launchesElsewhere(env)[0].argv.join('\n')).toContain(FOR_EVERY_WORKSPACE)
      const first = await connectAccountFromSettings(page)
      const firstLaunch = setupLaunches(env)
      expect(firstLaunch).toHaveLength(1)

      await sendShortcut(app, 'shortcut:restart-session')
      const restarted = await theOneSetupTabOtherThan(page, first)
      await expect.poll(() => setupLaunches(env).length, { timeout: SETUP_STEP_MS }).toBe(2)
      expect(resumedId(setupLaunches(env)[1])).toBe(firstLaunch[0].sessionId)
      for (const { argv } of setupLaunches(env))
        expect(argv.join('\n')).not.toContain(FOR_EVERY_WORKSPACE)
      await expect(setupBanner(page)).toBeVisible()
      expect(await koloftIn(page, restarted, 'connector-setup status')).toContain('koloft exit=0')

      await setupBanner(page).getByRole('button', { name: 'Cancel' }).click()
      await expect.poll(() => termIds(page), { timeout: SETUP_STEP_MS }).not.toContain(restarted)
      expect(await setupTabIds(page)).toEqual([])
      await expect(setupBanner(page)).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('an open setup tab left idle behind another session never falls asleep, while a plain session left the same way does; Connect account again brings the awake setup tab to the front with its banner, and connector-setup still works there', async ({
    env
  }) => {
    useTestConnector(env)
    env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
    env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-b')
      const [plainSleeper] = launchesElsewhere(env)
      const setupTab = await connectAccountFromSettings(page)
      const [setupAgent] = setupLaunches(env)
      await startSessionIn(page, 'ws-a')
      await expect(setupBanner(page)).toHaveCount(0)
      const setupWentBehindBy = Date.now()

      await expect.poll(() => processAlive(plainSleeper.pid), { timeout: 60_000 }).toBe(false)
      while (Date.now() < setupWentBehindBy + TWO_FULL_IDLE_AND_SLEEP_SPANS_MS) {
        expect(processAlive(setupAgent.pid)).toBe(true)
        await page.waitForTimeout(SAMPLED_EVERY_MS)
      }
      expect(processAlive(setupAgent.pid)).toBe(true)
      expect(await setupTabIds(page)).toEqual([setupTab])
      expect(await termIds(page)).toContain(setupTab)

      await clickConnectAccountAgain(page)
      await expect(setupBanner(page)).toBeVisible({ timeout: SETUP_STEP_MS })
      expect(await setupTabIds(page)).toEqual([setupTab])
      expect(await koloftIn(page, setupTab, 'connector-setup status')).toContain('koloft exit=0')
      expect(setupLaunches(env)).toHaveLength(1)
      expect(processAlive(setupAgent.pid)).toBe(true)
    } finally {
      await quitAndClose(app)
    }
  })

  test('once the setup has saved a key, Connect account opens a new setup tab instead of bringing the finished one back', async ({
    env
  }) => {
    useTestConnector(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const finished = await connectAccountFromSettings(page)
      await finishTheSetupWithAKey(page, finished, 'frank@acme.test')

      await clickConnectAccountAgain(page)
      await expect.poll(() => setupTabIds(page), { timeout: SETUP_STEP_MS }).toHaveLength(2)
      expect(await setupTabIds(page)).toContain(finished)
      await expect.poll(() => setupLaunches(env).length, { timeout: SETUP_STEP_MS }).toBe(2)
      expect(setupLaunches(env).map(resumedId)).toEqual([undefined, undefined])
      await expect(setupBanner(page)).not.toContainText('frank@acme.test')
    } finally {
      await quitAndClose(app)
    }
  })

  test('a finished setup tab the owner leaves idle behind another session falls asleep like any session and its agent stops; asleep at quit, it is not brought back on relaunch, while the owner’s own session is', async ({
    env
  }) => {
    useTestConnector(env)
    env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
    env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
    let app = await launchApp(env)
    let plainSession = ''
    const plainResumes = (): number =>
      readAllCalls(env).filter((c) => resumedId(c) === plainSession).length
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const finished = await connectAccountFromSettings(page)
      const [setupAgent] = setupLaunches(env)
      await finishTheSetupWithAKey(page, finished, 'grace@acme.test')

      await startSessionIn(page, 'ws-a')
      plainSession = launchesElsewhere(env)[0].sessionId
      await expect(setupBanner(page)).toHaveCount(0)
      await expect.poll(() => processAlive(setupAgent.pid), { timeout: 60_000 }).toBe(false)
      await expect
        .poll(() => savedOpenTabs(env).map((t) => t.sessionId), { timeout: SETUP_STEP_MS })
        .toContain(plainSession)
    } finally {
      await quitAndClose(app)
    }
    expect(savedOpenTabs(env).map((t) => t.sessionId)).not.toContain(
      setupLaunches(env)[0].sessionId
    )

    app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(plainResumes, { timeout: SETUP_STEP_MS }).toBeGreaterThan(0)
      expect(await setupTabIds(page)).toEqual([])
      expect(setupLaunches(env)).toHaveLength(1)
      await expect(setupBanner(page)).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('when the setup agent ends unexpectedly while the owner is asked for the key, the owner sees the ended-unexpectedly toast, the setup tab closes and the setup is forgotten with nothing left waiting on the owner; Connect account starts over in a new setup tab', async ({
    env
  }) => {
    useTestConnector(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const setupTab = await connectAccountFromSettings(page)
      const [crashed] = setupLaunches(env)

      await typeInTab(page, setupTab, '/koloft connector-setup ask-paste')
      await expect.poll(() => pasteAsks(page), { timeout: SETUP_STEP_MS }).toHaveLength(1)
      await expect
        .poll(() => whatTheTabAsksTheOwner(page, setupTab), { timeout: SETUP_STEP_MS })
        .toEqual([KEY_ASK])

      fs.writeFileSync(path.join(env.home, 'fake-claude-crash-after-end'), '1')
      await typeInTab(page, setupTab, '/exit')
      await expect(page.locator('.toast-msg')).toHaveText(
        'Claude session ended unexpectedly (exit code 1)',
        { timeout: SETUP_STEP_MS }
      )
      await expect.poll(() => termIds(page), { timeout: SETUP_STEP_MS }).not.toContain(setupTab)
      expect(processAlive(crashed.pid)).toBe(false)
      expect(await setupTabIds(page)).toEqual([])
      await expect(setupBanner(page)).toHaveCount(0)
      await expect.poll(() => pasteAsks(page)).toEqual([])
      await expect.poll(() => whatTheTabAsksTheOwner(page, setupTab)).toEqual([])

      const fresh = await connectAccountFromSettings(page)
      expect(fresh).not.toBe(setupTab)
      expect(setupLaunches(env)).toHaveLength(2)
      expect(resumedId(setupLaunches(env)[1])).toBeUndefined()
      await expect(setupBanner(page)).toBeVisible()
      expect(await koloftIn(page, fresh, 'connector-setup status')).toContain('koloft exit=0')
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0062
  test('a setup tab at work is stopped by a quit that keeps the others running, which does not name it, and by a crash that leaves them running, and does not come back', async ({
    env
  }) => {
    useTestConnector(env)
    fs.writeFileSync(path.join(env.home, 'fake-claude-busy-ms'), '1000000')
    let app = await launchApp(env)
    try {
      let page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      const own = wsRows(page, 'ws-a').first()
      await expect(own).toHaveClass(/\bst-waiting\b/, { timeout: SETUP_STEP_MS })
      await typeInTab(page, (await own.getAttribute('data-tab-id'))!, '/busy')
      await expect(own).toHaveClass(/\bst-working\b/, { timeout: SETUP_STEP_MS })
      const setupTab = await connectAccountFromSettings(page)
      await typeInTab(page, setupTab, '/busy')
      await expect
        .poll(() => terminalText(page, setupTab), { timeout: SETUP_STEP_MS })
        .toContain('busy 1')

      const koloft = app.process().pid!
      await app.evaluate(({ app: electronApp }) => void setImmediate(() => electronApp.quit()))
      const question = page.locator('.modal', { hasText: 'Quit Koloft?' })
      await expect(question).toContainText('1 session still has work in hand')
      await question.getByRole('button', { name: 'Keep running & quit' }).click()
      await expect.poll(() => processAlive(koloft), { timeout: SETUP_STEP_MS }).toBe(false)
      await expect.poll(() => processAlive(setupLaunches(env)[0].pid)).toBe(false)
      expect(processAlive(launchesElsewhere(env)[0].pid)).toBe(true)

      app = await launchApp(env)
      page = await app.firstWindow()
      await waitBooted(page)
      await expect(wsRows(page, 'ws-a').first()).toHaveClass(/\bst-working\b/, {
        timeout: SETUP_STEP_MS
      })
      expect(await setupTabIds(page)).toEqual([])
      expect(await page.evaluate(async () => (await window.api.tabs.list()).tabs.length)).toBe(1)
      expect(setupLaunches(env)).toHaveLength(1)

      const another = await connectAccountFromSettings(page)
      await typeInTab(page, another, '/busy')
      await expect
        .poll(() => terminalText(page, another), { timeout: SETUP_STEP_MS })
        .toContain('busy 1')
      const crashes = app.process().pid!
      process.kill(crashes, 'SIGKILL')
      await expect.poll(() => processAlive(crashes), { timeout: SETUP_STEP_MS }).toBe(false)
      await expect
        .poll(() => processAlive(setupLaunches(env)[1].pid), { timeout: SETUP_STEP_MS })
        .toBe(false)
      expect(processAlive(launchesElsewhere(env)[0].pid)).toBe(true)
      app = await launchApp(env)
      page = await app.firstWindow()
      await waitBooted(page)
      await expect(wsRows(page, 'ws-a').first()).toHaveClass(/\bst-working\b/, {
        timeout: SETUP_STEP_MS
      })
      expect(await setupTabIds(page)).toEqual([])
      expect(setupLaunches(env)).toHaveLength(2)
    } finally {
      await quitAndClose(app)
    }
  })

  test('Koloft never brings a setup tab back after a relaunch, whether it was in front or behind another session at quit, while it brings back the owner’s own session; the setup folder is never offered as a workspace', async ({
    env
  }) => {
    useTestConnector(env)
    const sideProject = path.join(env.home, 'side-project')
    fs.mkdirSync(sideProject, { recursive: true })
    seedJsonl(env, sideProject)

    let app = await launchApp(env)
    let plainSession = ''
    const plainResumes = (): number =>
      readAllCalls(env).filter((c) => resumedId(c) === plainSession).length
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      plainSession = launchesElsewhere(env)[0].sessionId
      await connectAccountFromSettings(page)
      await expect(setupBanner(page)).toBeVisible()

      const projects = path.join(env.home, '.claude', 'projects')
      const setupTranscriptLanded = (): boolean =>
        fs
          .readdirSync(projects)
          .filter((bucket) => bucket.endsWith('conductors-connector-setup'))
          .some((bucket) =>
            fs.readdirSync(path.join(projects, bucket)).some((f) => f.endsWith('.jsonl'))
          )
      await expect.poll(setupTranscriptLanded, { timeout: SETUP_STEP_MS }).toBe(true)
      const offered = await page.evaluate(() => window.api.workspace.discover())
      expect(offered.map((f) => path.basename(f.path))).toContain('side-project')
      expect(offered.filter((f) => f.path.includes(`${path.sep}conductors`))).toEqual([])
      await expect
        .poll(() => savedOpenTabs(env).map((t) => t.sessionId), { timeout: SETUP_STEP_MS })
        .toContain(plainSession)
    } finally {
      await quitAndClose(app)
    }
    expect(savedOpenTabs(env).map((t) => t.sessionId)).not.toContain(
      setupLaunches(env)[0].sessionId
    )

    app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(plainResumes, { timeout: SETUP_STEP_MS }).toBeGreaterThan(0)
      expect(await setupTabIds(page)).toEqual([])
      expect(setupLaunches(env)).toHaveLength(1)

      await connectAccountFromSettings(page)
      await switchToRow(page, wsRows(page, 'ws-a').first())
      await expect(setupBanner(page)).toHaveCount(0)
      await expect
        .poll(() => savedOpenTabs(env).map((t) => t.sessionId), { timeout: SETUP_STEP_MS })
        .toContain(plainSession)
    } finally {
      await quitAndClose(app)
    }
    const savedAtQuit = savedOpenTabs(env).map((t) => t.sessionId)
    expect(savedAtQuit).toContain(plainSession)
    expect(savedAtQuit).not.toContain(setupLaunches(env)[1].sessionId)

    const resumesBefore = plainResumes()
    app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(plainResumes, { timeout: SETUP_STEP_MS }).toBeGreaterThan(resumesBefore)
      expect(await setupTabIds(page)).toEqual([])
      expect(setupLaunches(env)).toHaveLength(2)
      await expect(setupBanner(page)).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })
})
