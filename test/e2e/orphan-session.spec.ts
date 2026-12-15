import {
  test,
  expect,
  launchApp,
  expectNoToastAtAnyMomentOfAWindow,
  quitAndClose
} from './helpers/app'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import {
  agySessionCalls,
  installAgentFor,
  installAgy,
  installCodex,
  seedSettings,
  type E2EEnv
} from './helpers/env'
import { codexCalls, startCodex } from './helpers/codex'
import {
  agyConversationOnceFirstTurnEnded,
  centerTerm,
  killSession,
  newSessionInWith,
  openMenu,
  processAlive,
  readCalls,
  resumedId,
  runIn,
  startSessionIn,
  waitBooted,
  waitForCalls,
  wsRows
} from './helpers/p1'
import {
  OTHER_AGENTS_ON_THE_MACHINE,
  REMOTE_WS_NAME,
  addRemoteWorkspace,
  agyReady,
  installCodexOnFakeRemote,
  installFakeRemote,
  installRemoteAgy,
  killFakeRemote,
  machineAgyCalls
} from './helpers/remote'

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

const OTHER_KIND_CASE_MS = 240_000
const REMOTE_STATE_ARRIVES_MS = 60_000

const remoteAgy = OTHER_AGENTS_ON_THE_MACHINE.find((a) => a.label === 'Antigravity')!

interface OrphanKind {
  name: string
  remote: boolean
  install: (env: E2EEnv) => void
  start: (page: Page, env: E2EEnv) => Promise<void>
  launches: (env: E2EEnv) => { pid: number }[]
}

const OTHER_KINDS: OrphanKind[] = [
  {
    name: 'local Codex',
    remote: false,
    install: (env) => installCodex(env),
    start: async (page, env) => {
      await startCodex(page, env)
    },
    launches: codexCalls
  },
  {
    name: 'local Antigravity',
    remote: false,
    install: (env) => installAgentFor(env, 'Antigravity', env.workspaces.a),
    start: async (page) => {
      await newSessionInWith(page, 'ws-a', 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'first words')
      await agyConversationOnceFirstTurnEnded(page)
    },
    launches: agySessionCalls
  },
  {
    name: 'remote Claude Code',
    remote: true,
    install: () => {},
    start: async (page) => {
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      await expect(wsRows(page, REMOTE_WS_NAME).first()).toHaveClass(/st-waiting|st-idle/, {
        timeout: REMOTE_STATE_ARRIVES_MS
      })
    },
    launches: readCalls
  },
  {
    name: 'remote Codex',
    remote: true,
    install: installCodexOnFakeRemote,
    start: async (page) => {
      await newSessionInWith(page, REMOTE_WS_NAME, 'Codex')
      await expect(wsRows(page, REMOTE_WS_NAME).first()).toHaveClass(/st-waiting/, {
        timeout: REMOTE_STATE_ARRIVES_MS
      })
    },
    launches: codexCalls
  },
  {
    name: 'remote Antigravity',
    remote: true,
    install: (env) => {
      installAgy(env)
      installRemoteAgy(env)
    },
    start: async (page) => {
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await remoteAgy.bound!(page)
    },
    launches: machineAgyCalls
  }
]

async function aliveSessionIds(page: Page): Promise<string[]> {
  return (await page.evaluate(() => window.api.sessions.list()))
    .filter((s) => s.alive)
    .map((s) => s.sessionId)
}

async function orphanedByAReload(
  env: E2EEnv,
  kind: OrphanKind
): Promise<{ app: ElectronApplication; page: Page; row: Locator; pid: number; id: string }> {
  seedSettings(env, { hintsOff: true })
  kind.install(env)
  if (kind.remote) installFakeRemote(env)
  const { app, page } = await launchWithAdoptionFailed(env)
  await waitBooted(page)
  if (kind.remote) await addRemoteWorkspace(page, env)
  await kind.start(page, env)
  await expect.poll(() => kind.launches(env).length).toBe(1)
  await expect.poll(() => aliveSessionIds(page)).toHaveLength(1)
  const [id] = await aliveSessionIds(page)

  await page.reload()
  await waitBooted(page)
  const row = wsRows(page, kind.remote ? REMOTE_WS_NAME : 'ws-a').first()
  await expect(row).not.toHaveClass(/\bcold\b/, { timeout: REMOTE_STATE_ARRIVES_MS })
  return { app, page, row, pid: kind.launches(env)[0].pid, id }
}

async function openTheUnreachableBox(page: Page, row: Locator, kind: OrphanKind): Promise<Locator> {
  if (kind.remote) {
    await openMenu(page, row)
    await page.locator('.menu .mi', { hasText: /^Close$/ }).click()
  } else await row.click()
  const modal = page.locator('.modal', { hasText: 'Session unreachable' })
  await expect(modal).toBeVisible({ timeout: 15_000 })
  return modal
}

async function expectTheColdRowResumesTheSameSession(
  page: Page,
  env: E2EEnv,
  row: Locator,
  kind: OrphanKind,
  id: string
): Promise<void> {
  await row.click()
  await expect.poll(() => kind.launches(env).length, { timeout: REMOTE_STATE_ARRIVES_MS }).toBe(2)
  await expect.poll(() => aliveSessionIds(page), { timeout: REMOTE_STATE_ARRIVES_MS }).toEqual([id])
}

test.describe('Session unreachable on every other kind of tab', () => {
  test.describe.configure({ mode: 'parallel' })
  test.setTimeout(OTHER_KIND_CASE_MS)
  test.afterEach(({ env }) => killFakeRemote(env))

  for (const kind of OTHER_KINDS) {
    test(`T-ORPH-01 (${kind.name}): a session orphaned by a reload force-closes from the box, then resumes like any cold row`, async ({
      env
    }) => {
      const { app, page, row, pid, id } = await orphanedByAReload(env, kind)
      try {
        expect(processAlive(pid)).toBe(true)
        const modal = await openTheUnreachableBox(page, row, kind)
        await modal.locator('.btn-primary').click()

        await expect.poll(() => processAlive(pid), { timeout: 30_000 }).toBe(false)
        await expect(row).toHaveClass(/\bcold\b/, { timeout: REMOTE_STATE_ARRIVES_MS })
        await expectTheColdRowResumesTheSameSession(page, env, row, kind, id)
      } finally {
        await quitAndClose(app)
      }
    })

    test(`T-ORPH-04 (${kind.name}): the box closes by itself with no note once its session stops on its own, and the row resumes`, async ({
      env
    }) => {
      const { app, page, row, pid, id } = await orphanedByAReload(env, kind)
      try {
        const modal = await openTheUnreachableBox(page, row, kind)

        killSession(pid, env)
        await expect(row).toHaveClass(/\bcold\b/, { timeout: REMOTE_STATE_ARRIVES_MS })
        await expect(modal).toHaveCount(0)
        await expectNoToastAtAnyMomentOfAWindow(page)

        await expectTheColdRowResumesTheSameSession(page, env, row, kind, id)
      } finally {
        await quitAndClose(app)
      }
    })
  }
})
