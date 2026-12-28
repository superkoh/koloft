import {
  test,
  expect,
  launchApp,
  expectNoToastAtAnyMomentOfAWindow,
  quitAndClose
} from './helpers/app'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { seedSettings, type E2EEnv } from './helpers/env'
import {
  killSession,
  openMenu,
  processAlive,
  resumedId,
  sendShortcut,
  startSessionIn,
  waitBooted,
  waitForCalls,
  wsRows
} from './helpers/p1'
import { addRemoteWorkspace, installFakeRemote, killFakeRemote } from './helpers/remote'
import {
  A_REMOTE_ROW_STATE_ARRIVES_MS,
  EVERY_KIND_OF_TAB,
  aliveSessions,
  type SessionKind
} from './helpers/sessionKinds'

async function launchWithAdoptionFailed(
  env: E2EEnv
): Promise<{ app: ElectronApplication; page: Page }> {
  env.launchEnv.KOLOFT_TEST_NO_ADOPT = '1'
  const app = await launchApp(env)
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

test.describe("Session unreachable → Force Close: the fallback when a reload fails to re-adopt main's live ptys", () => {
  test('T-ORPH-01: a session orphaned by a reload force-closes, then resumes like any cold row', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const { app, page } = await launchWithAdoptionFailed(env)
    try {
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      const [launch] = await waitForCalls(env, 1)
      const row = wsRows(page, 'ws-a').first()
      await expect(row).not.toHaveClass(/\bcold\b/)
      expect(processAlive(launch.pid)).toBe(true)

      await page.reload()
      await waitBooted(page)
      await expect(row).not.toHaveClass(/\bcold\b/, { timeout: 30_000 })
      expect(processAlive(launch.pid)).toBe(true)

      await row.click()
      const modal = page.locator('.modal', { hasText: 'Session unreachable' })
      await expect(modal).toBeVisible({ timeout: 15_000 })
      await modal.locator('.btn-primary').click()

      await expect.poll(() => processAlive(launch.pid), { timeout: 30_000 }).toBe(false)
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })

      await row.click()
      const calls = await waitForCalls(env, 2)
      expect(resumedId(calls[1])).toBe(launch.sessionId)
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('T-ORPH-02: Cancel leaves the orphan running — the confirm is not a kill switch', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const { app, page } = await launchWithAdoptionFailed(env)
    try {
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      const [launch] = await waitForCalls(env, 1)

      await page.reload()
      await waitBooted(page)
      const row = wsRows(page, 'ws-a').first()
      await row.click()
      const modal = page.locator('.modal', { hasText: 'Session unreachable' })
      await expect(modal).toBeVisible({ timeout: 15_000 })
      await modal.locator('.mini', { hasText: 'Cancel' }).click()

      await expect(modal).toHaveCount(0)
      expect(processAlive(launch.pid)).toBe(true)
      await expect(row).not.toHaveClass(/\bcold\b/)
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('T-ORPH-04: the box closes by itself with no note once its session stops on its own, and the row resumes', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const { app, page } = await launchWithAdoptionFailed(env)
    try {
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      const [launch] = await waitForCalls(env, 1)

      await page.reload()
      await waitBooted(page)
      const row = wsRows(page, 'ws-a').first()
      await row.click()
      const modal = page.locator('.modal', { hasText: 'Session unreachable' })
      await expect(modal).toBeVisible({ timeout: 15_000 })

      killSession(launch.pid, env)
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await expect(modal).toHaveCount(0)
      await expectNoToastAtAnyMomentOfAWindow(page)

      await row.click()
      const calls = await waitForCalls(env, 2)
      expect(resumedId(calls[1])).toBe(launch.sessionId)
    } finally {
      await app.close().catch(() => {})
    }
  })
})

const macOSRefusesToEndProcesses = (app: ElectronApplication): Promise<void> =>
  app.evaluate(() => {
    const kill = process.kill.bind(process)
    process.kill = (pid, signal) => {
      if (signal === 'SIGTERM' || signal === 'SIGKILL')
        throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
      return kill(pid, signal)
    }
  })

test('a local Codex session that goes on because closing its tab could not stop it still gets the box when its row is clicked', async ({
  env
}) => {
  test.setTimeout(180_000)
  const codex = EVERY_KIND_OF_TAB.find((k) => k.name === 'local Codex')!
  seedSettings(env, { hintsOff: true })
  codex.install(env)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await codex.start(page, env)
    const row = wsRows(page, codex.ws).first()

    await macOSRefusesToEndProcesses(app)
    await sendShortcut(app, 'shortcut:close-tab')
    await expect(page.locator('.toast', { hasText: 'kill EPERM' })).toBeVisible({ timeout: 30_000 })
    await row.click()

    await expect(page.locator('.modal', { hasText: 'Session unreachable' })).toBeVisible({
      timeout: 15_000
    })
    expect(codex.launches(env)).toHaveLength(1)
  } finally {
    await quitAndClose(app)
  }
})

const OTHER_KIND_CASE_MS = 240_000
const THE_KIND_THE_CASES_ABOVE_COVER = 'local Claude Code'

interface Orphan {
  page: Page
  row: Locator
  pid: number
  id: string
}

async function withASessionOrphanedByAReload(
  env: E2EEnv,
  kind: SessionKind,
  then: (orphan: Orphan) => Promise<void>
): Promise<void> {
  seedSettings(env, { hintsOff: true })
  kind.install(env)
  if (kind.remote) installFakeRemote(env)
  const { app, page } = await launchWithAdoptionFailed(env)
  try {
    await waitBooted(page)
    if (kind.remote) await addRemoteWorkspace(page, env)
    await kind.start(page, env)
    await expect.poll(() => kind.launches(env).length).toBe(1)
    await expect.poll(async () => (await aliveSessions(page)).length).toBe(1)
    const [{ sessionId: id }] = await aliveSessions(page)

    await page.reload()
    await waitBooted(page)
    const row = wsRows(page, kind.ws).first()
    await expect(row).not.toHaveClass(/\bcold\b/, { timeout: A_REMOTE_ROW_STATE_ARRIVES_MS })
    await then({ page, row, pid: kind.launches(env)[0].pid, id })
  } finally {
    await quitAndClose(app)
  }
}

async function openTheUnreachableBox(
  page: Page,
  row: Locator,
  kind: SessionKind
): Promise<Locator> {
  if (kind.remote) {
    await openMenu(page, row)
    await page.locator('.menu .mi', { hasText: /^Close$/ }).click()
  } else await row.click()
  const modal = page.locator('.modal', { hasText: 'Session unreachable' })
  await expect(modal).toBeVisible({ timeout: 15_000 })
  return modal
}

async function expectTheColdRowResumesTheSameSession(
  env: E2EEnv,
  kind: SessionKind,
  { page, row, id }: Orphan
): Promise<void> {
  await row.click()
  await expect
    .poll(() => kind.launches(env).length, { timeout: A_REMOTE_ROW_STATE_ARRIVES_MS })
    .toBe(2)
  await expect
    .poll(async () => (await aliveSessions(page)).map((s) => s.sessionId), {
      timeout: A_REMOTE_ROW_STATE_ARRIVES_MS
    })
    .toEqual([id])
}

test.describe('Session unreachable on every other kind of tab', () => {
  test.describe.configure({ mode: 'parallel' })
  test.setTimeout(OTHER_KIND_CASE_MS)
  test.afterEach(({ env }) => killFakeRemote(env))

  for (const kind of EVERY_KIND_OF_TAB.filter((k) => k.name !== THE_KIND_THE_CASES_ABOVE_COVER)) {
    test(`T-ORPH-01 (${kind.name}): a session orphaned by a reload force-closes from the box, then resumes like any cold row`, async ({
      env
    }) => {
      await withASessionOrphanedByAReload(env, kind, async (orphan) => {
        const { page, row, pid } = orphan
        expect(processAlive(pid)).toBe(true)
        const modal = await openTheUnreachableBox(page, row, kind)
        await modal.locator('.btn-primary').click()

        await expect.poll(() => processAlive(pid), { timeout: 30_000 }).toBe(false)
        await expect(row).toHaveClass(/\bcold\b/, { timeout: A_REMOTE_ROW_STATE_ARRIVES_MS })
        await expectTheColdRowResumesTheSameSession(env, kind, orphan)
      })
    })

    test(`T-ORPH-04 (${kind.name}): the box closes by itself with no note once its session stops on its own, and the row resumes`, async ({
      env
    }) => {
      await withASessionOrphanedByAReload(env, kind, async (orphan) => {
        const { page, row, pid } = orphan
        const modal = await openTheUnreachableBox(page, row, kind)

        killSession(pid, env)
        await expect(row).toHaveClass(/\bcold\b/, { timeout: A_REMOTE_ROW_STATE_ARRIVES_MS })
        await expect(modal).toHaveCount(0)
        await expectNoToastAtAnyMomentOfAWindow(page)

        await expectTheColdRowResumesTheSameSession(env, kind, orphan)
      })
    })
  }
})
