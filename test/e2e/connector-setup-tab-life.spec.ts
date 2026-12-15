import fs from 'node:fs'
import path from 'node:path'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import type { E2EEnv } from './helpers/env'
import {
  processAlive,
  readAllCalls,
  resumedId,
  seedJsonl,
  sendShortcut,
  startSessionIn,
  switchToRow,
  termIds,
  waitBooted,
  wsRows,
  type ClaudeCall
} from './helpers/p1'
import { openTabsFile } from './helpers/restartTabs'
import {
  SETUP_STEP_MS,
  connectAccountFromSettings,
  koloftIn,
  setupBanner,
  setupTabIds,
  typeInTab,
  useTestConnector
} from './helpers/connectorSetup'

test.setTimeout(300_000)

const WAITING_TO_IDLE_MS = 1000
const IDLE_TO_SLEEP_MS = 3000

const SETUP_FOLDER_TAIL = path.join('conductors', 'connector-setup')
const setupLaunches = (env: E2EEnv): ClaudeCall[] =>
  readAllCalls(env).filter((c) => c.cwd.endsWith(SETUP_FOLDER_TAIL))

async function theOneSetupTabOtherThan(
  page: Parameters<typeof setupTabIds>[0],
  oldTabId: string
): Promise<string> {
  await expect
    .poll(async () => (await setupTabIds(page)).filter((id) => id !== oldTabId), {
      timeout: SETUP_STEP_MS
    })
    .toHaveLength(1)
  const ids = await setupTabIds(page)
  expect(ids).toHaveLength(1)
  return ids[0]
}

function savedOpenTabs(env: E2EEnv): { sessionId: string; asleep?: boolean }[] {
  return (
    JSON.parse(fs.readFileSync(openTabsFile(env), 'utf8')) as {
      tabs: { sessionId: string; asleep?: boolean }[]
    }
  ).tabs
}

test.describe('A connector setup tab’s life: restart, crash, sleep, close and relaunch', () => {
  test('Restart Session keeps it a setup tab: the same conversation resumes under a new tab id, the banner stays and connector-setup works there; Cancel in the banner closes the tab and forgets the setup', async ({
    env
  }) => {
    useTestConnector(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const first = await connectAccountFromSettings(page)
      const firstLaunch = setupLaunches(env)
      expect(firstLaunch).toHaveLength(1)

      await sendShortcut(app, 'shortcut:restart-session')
      const restarted = await theOneSetupTabOtherThan(page, first)
      await expect.poll(() => setupLaunches(env).length, { timeout: SETUP_STEP_MS }).toBe(2)
      expect(resumedId(setupLaunches(env)[1])).toBe(firstLaunch[0].sessionId)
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

  test('when the setup agent ends by itself, the paste dialog it waited on ends and the tab stays a setup tab with its banner; resuming it keeps connector-setup working', async ({
    env
  }) => {
    useTestConnector(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const setupTab = await connectAccountFromSettings(page)
      const [launch] = setupLaunches(env)

      await typeInTab(page, setupTab, '/koloft connector-setup ask-paste')
      await expect
        .poll(() => page.evaluate(() => window.api.connectors.listPasteAsks()), {
          timeout: SETUP_STEP_MS
        })
        .toHaveLength(1)
      fs.writeFileSync(path.join(env.home, 'fake-claude-crash-after-end'), '1')
      await typeInTab(page, setupTab, '/exit')
      await expect.poll(() => processAlive(launch.pid), { timeout: SETUP_STEP_MS }).toBe(false)
      await expect
        .poll(() => page.evaluate(() => window.api.connectors.listPasteAsks()), {
          timeout: SETUP_STEP_MS
        })
        .toEqual([])
      expect(await termIds(page)).toContain(setupTab)
      expect(await setupTabIds(page)).toEqual([setupTab])
      await expect(setupBanner(page)).toBeVisible()

      await sendShortcut(app, 'shortcut:restart-session')
      const resumed = await theOneSetupTabOtherThan(page, setupTab)
      await expect.poll(() => setupLaunches(env).length, { timeout: SETUP_STEP_MS }).toBe(2)
      expect(resumedId(setupLaunches(env)[1])).toBe(launch.sessionId)
      expect(await koloftIn(page, resumed, 'connector-setup status')).toContain('koloft exit=0')
    } finally {
      await quitAndClose(app)
    }
  })

  test('Koloft never brings a setup tab back after a relaunch, whether it was open or asleep, while it brings back the owner’s own session; the setup folder is never offered as a workspace', async ({
    env
  }) => {
    useTestConnector(env)
    const sideProject = path.join(env.home, 'side-project')
    fs.mkdirSync(sideProject, { recursive: true })
    seedJsonl(env, sideProject)

    let app = await launchApp(env)
    let plainSession = ''
    let setupSession = ''
    const plainResumes = (): number =>
      readAllCalls(env).filter((c) => resumedId(c) === plainSession).length
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      plainSession = readAllCalls(env).find((c) => !c.cwd.endsWith(SETUP_FOLDER_TAIL))!.sessionId
      await connectAccountFromSettings(page)
      setupSession = setupLaunches(env)[0].sessionId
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
    expect(savedOpenTabs(env).map((t) => t.sessionId)).not.toContain(setupSession)

    env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
    env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
    app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(plainResumes, { timeout: SETUP_STEP_MS }).toBeGreaterThan(0)
      expect(await setupTabIds(page)).toEqual([])
      expect(setupLaunches(env)).toHaveLength(1)

      const asleepSetup = await connectAccountFromSettings(page)
      const sleeper = setupLaunches(env)[1]
      await switchToRow(page, wsRows(page, 'ws-a').first())
      await expect(setupBanner(page)).toHaveCount(0)
      await expect.poll(() => processAlive(sleeper.pid), { timeout: 60_000 }).toBe(false)
      expect(await setupTabIds(page)).toEqual([asleepSetup])
      await expect
        .poll(() => savedOpenTabs(env).map((t) => t.sessionId), { timeout: SETUP_STEP_MS })
        .toContain(plainSession)
      expect(savedOpenTabs(env).map((t) => t.sessionId)).not.toContain(sleeper.sessionId)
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
