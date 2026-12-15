import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { installAgy, seedSettings, type E2EEnv } from './helpers/env'
import {
  addRemoteWorkspace,
  agyReady,
  breakConnection,
  healConnection,
  installCodexOnFakeRemote,
  installFakeRemote,
  installRemoteAgy,
  killFakeRemote,
  launchWithRemote,
  liveTmuxSessions,
  machineCodexLog,
  REMOTE_WS_NAME,
  seedRemoteWorkspace,
  tmuxName
} from './helpers/remote'
import {
  centerTerm,
  newSessionInWith,
  processAlive,
  runIn,
  sendShortcut,
  startSessionIn,
  termIds,
  waitBooted,
  waitForCalls,
  wsRows
} from './helpers/p1'

const SAMPLE_EVERY_MS = 1000
const SAMPLES_WHILE_DOWN = 30
const SAMPLES_AFTER_HEAL = 30

interface RowSample {
  t: number
  phase: 'ssh down' | 'ssh back'
  rows: { cls: string; text: string }[]
}

test.afterEach(({ env }) => killFakeRemote(env))

async function readRows(rows: Locator): Promise<{ cls: string; text: string }[]> {
  return rows.evaluateAll((els) =>
    els.map((e) => ({
      cls: e.className,
      text: (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim()
    }))
  )
}

async function watchRowAfterClose(
  kind: string,
  page: Page,
  env: E2EEnv,
  rows: Locator,
  stillOnMachine: () => boolean
): Promise<void> {
  const samples: RowSample[] = []
  for (let i = 0; i < SAMPLES_WHILE_DOWN; i++) {
    samples.push({ t: i, phase: 'ssh down', rows: await readRows(rows) })
    await page.waitForTimeout(SAMPLE_EVERY_MS)
  }
  const aliveWhileDown = stillOnMachine()
  healConnection(env)
  for (let i = 0; i < SAMPLES_AFTER_HEAL; i++) {
    samples.push({ t: SAMPLES_WHILE_DOWN + i, phase: 'ssh back', rows: await readRows(rows) })
    await page.waitForTimeout(SAMPLE_EVERY_MS)
  }
  const aliveAfterHeal = stillOnMachine()
  const changes = samples.filter(
    (s, i) => i === 0 || JSON.stringify(s.rows) !== JSON.stringify(samples[i - 1].rows)
  )
  console.log(
    `PROBE1371 ${JSON.stringify({ kind, aliveWhileDown, aliveAfterHeal, changes, last: samples[samples.length - 1] })}`
  )
}

async function closeWithSshDown(app: ElectronApplication, page: Page, env: E2EEnv): Promise<void> {
  const [tabId] = await termIds(page)
  breakConnection(env)
  await sendShortcut(app, 'shortcut:close-tab')
  await expect(page.locator('.toast .toast-msg')).toContainText('It is still running there.', {
    timeout: 30_000
  })
  await expect.poll(() => termIds(page), { timeout: 30_000 }).not.toContain(tabId)
}

test.describe('probe #1371: the row of a remote tab closed with ssh down, for each agent', () => {
  test.setTimeout(300_000)

  test('Claude Code, remote', async ({ env }) => {
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const [first] = await waitForCalls(env, 1)
      const rows = wsRows(page, REMOTE_WS_NAME)
      await expect(rows.first()).toHaveClass(/st-waiting|st-idle/, { timeout: 60_000 })
      await closeWithSshDown(app, page, env)
      await watchRowAfterClose(
        'claude',
        page,
        env,
        rows,
        () => processAlive(first.pid) && liveTmuxSessions(env).includes(tmuxName(first.sessionId))
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('Codex, remote', async ({ env }) => {
    installCodexOnFakeRemote(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Codex')
      const rows = wsRows(page, REMOTE_WS_NAME)
      await expect(rows.filter({ hasText: 'Codex fixture session' })).toHaveClass(/st-waiting/, {
        timeout: 60_000
      })
      const servers = machineCodexLog<{ pid: number; argv: string[] }>(
        env,
        'fake-codex-server-calls.jsonl'
      ).filter((c) => c.argv.includes('--listen'))
      await closeWithSshDown(app, page, env)
      await watchRowAfterClose('codex', page, env, rows, () =>
        servers.some((s) => processAlive(s.pid))
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('Antigravity, remote', async ({ env }) => {
    installAgy(env)
    installFakeRemote(env)
    installRemoteAgy(env)
    seedRemoteWorkspace(env)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'keep remote')
      const rows = wsRows(page, REMOTE_WS_NAME)
      await expect(rows.filter({ hasText: 'keep remote' })).toHaveClass(/st-waiting/, {
        timeout: 60_000
      })
      const before = liveTmuxSessions(env)
      await closeWithSshDown(app, page, env)
      await watchRowAfterClose('agy', page, env, rows, () =>
        before.every((name) => liveTmuxSessions(env).includes(name))
      )
    } finally {
      await quitAndClose(app)
    }
  })
})
