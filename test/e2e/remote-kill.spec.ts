import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import {
  test,
  expect,
  expectNoToastAtAnyMomentOfAWindow,
  osOutlets,
  pendingAttention,
  quitAndClose
} from './helpers/app'
import type { E2EEnv } from './helpers/env'
import {
  addRemoteWorkspace,
  breakConnection,
  codexServerAlive,
  dropTabLinkWhileItsSessionDies,
  healConnection,
  holdMirrorPullsBack,
  installCodexOnFakeRemote,
  killFakeRemote,
  killLines,
  launchWithRemote,
  liveTmuxSessions,
  machineCodexLog,
  REMOTE_WS_NAME,
  remoteCommandText,
  sshCalls,
  sshCommands,
  tmuxName,
  type SshCall
} from './helpers/remote'
import { codexCalls } from './helpers/codex'
import {
  centerTerm,
  closeActiveTab,
  forceCloseItsOneRowWithNoTab,
  killSession,
  newSessionInWith,
  openMenu,
  processAlive,
  runIn,
  sendShortcut,
  startSessionIn,
  termIds,
  terminalText,
  waitForCalls,
  resumedId,
  readCalls,
  wsGroup,
  wsRows
} from './helpers/p1'

const MIRROR_PULL_SETTLE_MS = 4000
const WAITING_TO_IDLE_MS = 1000
const IDLE_TO_CLOSE_MS = 3000
const TURN_LONGER_THAN_ONE_MIRROR_PULL = '/busy'

const A_CLOSED_TABS_ROW_WOULD_TURN_COLD_WITHIN_MS = 5000
const ROW_LOOKED_AT_EVERY_MS = 250
const A_HEARTBEAT_NOTICES_THE_LINK_IS_DOWN_MS = 60_000
const RECONNECT_AFTER_BACKED_OFF_HEARTBEATS_MS = 90_000
const CODEX_FIXTURE_TITLE = 'Codex fixture session'
const CODEX_STILL_RUNNING_THERE = `Could not stop “${CODEX_FIXTURE_TITLE}” on devbox: ssh exited with 255. It is still running there.`
const FORCE_CLOSE_FAILED_NOTICE =
  'Could not force close — the session may be running outside Koloft.'

test.afterEach(({ env }) => killFakeRemote(env))

interface MachineServer {
  pid: number
  argv: string[]
  tabId: string | null
}

function tabServersOnTheMachine(env: E2EEnv): MachineServer[] {
  return machineCodexLog<MachineServer>(env, 'fake-codex-server-calls.jsonl').filter((c) =>
    c.argv.includes('--listen')
  )
}

async function startRemoteCodex(page: Page, env: E2EEnv): Promise<MachineServer> {
  const before = tabServersOnTheMachine(env).length
  await newSessionInWith(page, REMOTE_WS_NAME, 'Codex')
  await expect.poll(() => tabServersOnTheMachine(env).length, { timeout: 60_000 }).toBe(before + 1)
  await expect(wsRows(page, REMOTE_WS_NAME).filter({ hasText: CODEX_FIXTURE_TITLE })).toHaveClass(
    /st-waiting/,
    { timeout: 60_000 }
  )
  return tabServersOnTheMachine(env)[before]
}

async function rowKeepsReadingRunning(page: Page, row: Locator): Promise<void> {
  await expect(row).not.toHaveClass(/\bcold\b/, { timeout: 30_000 })
  const until = Date.now() + A_CLOSED_TABS_ROW_WOULD_TURN_COLD_WITHIN_MS
  while (Date.now() < until) {
    expect(await row.getAttribute('class')).not.toMatch(/\bcold\b/)
    await page.waitForTimeout(ROW_LOOKED_AT_EVERY_MS)
  }
}

function machineConnection(page: Page): Locator {
  return wsGroup(page, REMOTE_WS_NAME).locator('.ws-conn')
}

async function closeCodexTabWithTheLinkDown(
  app: ElectronApplication,
  page: Page,
  env: E2EEnv
): Promise<string> {
  const server = await startRemoteCodex(page, env)
  const tabId = server.tabId!
  breakConnection(env)
  await sendShortcut(app, 'shortcut:close-tab')
  await expect(page.locator('.toast .toast-msg')).toHaveText(CODEX_STILL_RUNNING_THERE)
  await expect.poll(() => termIds(page), { timeout: 30_000 }).not.toContain(tabId)
  await rowKeepsReadingRunning(page, wsRows(page, REMOTE_WS_NAME))
  expect(codexServerAlive(env, tabId)).toBe(true)
  return tabId
}

async function linkKnownDown(page: Page): Promise<void> {
  await expect(machineConnection(page)).not.toHaveClass(/\bon\b/, {
    timeout: A_HEARTBEAT_NOTICES_THE_LINK_IS_DOWN_MS
  })
}

async function linkBack(page: Page, env: E2EEnv): Promise<void> {
  await linkKnownDown(page)
  healConnection(env)
  await expect(machineConnection(page)).toHaveClass(/\bon\b/, {
    timeout: RECONNECT_AFTER_BACKED_OFF_HEARTBEATS_MS
  })
}

function serverStopOf(env: E2EEnv, tabId: string): SshCall | undefined {
  return sshCalls(env).find((c) => {
    const said = remoteCommandText(c.argv)
    return c.phase === 'end' && c.exit === 0 && said.includes('stop_one()') && said.includes(tabId)
  })
}

function tabStartOf(env: E2EEnv, tabId: string): SshCall | undefined {
  return sshCalls(env).find(
    (c) => c.phase === 'start' && c.argv.join(' ').includes(`tabs/${tabId}.sh`)
  )
}

function closeConfirm(page: Page): Locator {
  return page.locator('.modal', { hasText: 'Close running session?' })
}

function killExits(env: E2EEnv, id: string): (number | undefined)[] {
  return sshCalls(env)
    .filter(
      (c) =>
        c.phase === 'end' && remoteCommandText(c.argv).includes(`kill-session -t ${tmuxName(id)}`)
    )
    .map((c) => c.exit)
}

test.describe('who ends the claude on the other machine: every way of ending a remote session says so over ssh', () => {
  test('E-RW-04: ⌘W kills the remote tmux session and the row goes cold', async ({ env }) => {
    test.setTimeout(240_000)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const [first] = await waitForCalls(env, 1)

      await closeActiveTab(app, page)

      await expect.poll(() => killLines(env, first.sessionId).length, { timeout: 30_000 }).toBe(1)
      await expect.poll(() => processAlive(first.pid), { timeout: 15_000 }).toBe(false)
      await expect(wsRows(page, REMOTE_WS_NAME).first()).toHaveClass(/\bcold\b/, {
        timeout: 60_000
      })
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-31: ⌘W on a remote tab asks first while its turn runs, and closes without asking once the row reads waiting', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const [first] = await waitForCalls(env, 1)
      const row = wsRows(page, REMOTE_WS_NAME).first()
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })

      await runIn(page, centerTerm(page), TURN_LONGER_THAN_ONE_MIRROR_PULL)
      await expect(row).toHaveClass(/\bst-working\b/, { timeout: 60_000 })
      const dialog = closeConfirm(page)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(dialog).toBeVisible({ timeout: 15_000 })
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)

      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 90_000 })
      expect(killLines(env, first.sessionId)).toHaveLength(0)
      await row.click()
      await sendShortcut(app, 'shortcut:close-tab')
      await expect.poll(() => killLines(env, first.sessionId).length, { timeout: 30_000 }).toBe(1)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-05: ⇧⌘R kills the remote session, then starts a new one resuming the same id', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const [first] = await waitForCalls(env, 1)

      await centerTerm(page).click()
      await sendShortcut(app, 'shortcut:restart-session')

      await expect.poll(() => killLines(env, first.sessionId).length, { timeout: 30_000 }).toBe(1)
      await expect.poll(() => processAlive(first.pid), { timeout: 15_000 }).toBe(false)

      const calls = await waitForCalls(env, 2, 90_000)
      const relaunch = calls[calls.length - 1]
      expect(resumedId(relaunch)).toBe(first.sessionId)
      const starts = sshCommands(env).filter((c) => /tabs\/[^"]+\.sh"?\s+start/.test(c))
      expect(starts.length).toBeGreaterThanOrEqual(2)
      expect(relaunch.argv[relaunch.argv.indexOf('--settings') + 1]).toContain('/fake-ssh/machine/')
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-06: removing a remote workspace kills its session and leaves the mirror behind', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const [first] = await waitForCalls(env, 1)

      await openMenu(page, page.locator('.ws-head', { hasText: REMOTE_WS_NAME }))
      await page.locator('.menu .mi.danger', { hasText: 'Remove workspace' }).click()
      const modal = page.locator('.modal')
      await expect(modal).toBeVisible()
      await modal.locator('.btn-primary').first().click()

      await expect(page.locator('.ws-head', { hasText: REMOTE_WS_NAME })).toHaveCount(0, {
        timeout: 30_000
      })
      await expect.poll(() => killLines(env, first.sessionId).length, { timeout: 30_000 }).toBe(1)
      await expect.poll(() => processAlive(first.pid), { timeout: 15_000 }).toBe(false)

      expect(fs.existsSync(path.join(env.userData, 'remote', 'devbox'))).toBe(true)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-11: /exit closes the tab and drops the row, with no kill sent', async ({ env }) => {
    test.setTimeout(240_000)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const [first] = await waitForCalls(env, 1)

      await runIn(page, centerTerm(page), '/exit')

      await expect.poll(() => processAlive(first.pid), { timeout: 60_000 }).toBe(false)
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveCount(0, { timeout: 90_000 })
      expect(killLines(env, first.sessionId)).toEqual([])
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-20: a remote claude that dies without an end report keeps its tab saying it ended with its exit code, its row reading “exited (code 137)”, and raises the “exited” mark, drawn as a hollow ring on its row and said in an OS notification, once the machine’s tmux list has lost it', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const [first] = await waitForCalls(env, 1)
      const row = wsRows(page, REMOTE_WS_NAME).first()
      await expect(row).toHaveClass(/st-waiting|st-idle/, { timeout: 60_000 })
      const tabId = (await row.getAttribute('data-tab-id')) ?? ''

      killSession(first.pid, env)

      await expect
        .poll(() => terminalText(page, tabId), { timeout: 30_000 })
        .toContain('stopped with exit code 137')
      await expect(row.locator('.ws-tab-sub')).toContainText('exited (code 137)')

      await expect
        .poll(async () => (await pendingAttention(page)).map((a) => a.kind), { timeout: 60_000 })
        .toContain('exited')
      await expect(wsRows(page, REMOTE_WS_NAME).locator('.ws-tab-unread.just-done')).toHaveCount(1)
      expect(killLines(env, first.sessionId)).toEqual([])
      const exited = (await pendingAttention(page)).find((a) => a.kind === 'exited')!
      expect(exited.title).toBeTruthy()
      await expect
        .poll(async () => (await osOutlets(app)).notifications, { timeout: 10_000 })
        .toContainEqual({
          title: exited.title,
          body: `ended by something outside Koloft · ${REMOTE_WS_NAME}`
        })
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-26: ⇧⌘R on a remote tab whose claude died while its ssh link was down resumes the same conversation', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const [first] = await waitForCalls(env, 1)
      const row = wsRows(page, REMOTE_WS_NAME).first()
      await expect(row).toHaveClass(/st-waiting|st-idle/, { timeout: 60_000 })
      const tabId = (await row.getAttribute('data-tab-id')) ?? ''

      dropTabLinkWhileItsSessionDies(env, first.pid)

      await expect
        .poll(() => terminalText(page, tabId), { timeout: 60_000 })
        .toContain('stopped with exit code')
      await expect
        .poll(async () => (await pendingAttention(page)).map((a) => a.kind), { timeout: 60_000 })
        .toContain('exited')

      await centerTerm(page).click()
      await sendShortcut(app, 'shortcut:restart-session')

      const calls = await waitForCalls(env, 2, 90_000)
      expect(resumedId(calls[calls.length - 1])).toBe(first.sessionId)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-12: ⌘W with ssh down closes the tab, says the session is still running on the machine, and the row stays running', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const [first] = await waitForCalls(env, 1)
      const row = wsRows(page, REMOTE_WS_NAME).first()
      await expect(row).toHaveClass(/st-waiting|st-idle/, { timeout: 60_000 })
      const title = (await row.locator('.ws-tab-title').textContent())?.trim() ?? ''

      breakConnection(env)
      await closeActiveTab(app, page)

      await expect(page.locator('.toast .toast-msg')).toHaveText(
        `Could not stop “${title}” on devbox: ssh exited with 255. It is still running there.`
      )

      await expect
        .poll(() => killExits(env, first.sessionId).length, { timeout: 30_000 })
        .toBeGreaterThanOrEqual(1)
      expect(killExits(env, first.sessionId).every((exit) => exit === 255)).toBe(true)

      expect(processAlive(first.pid)).toBe(true)
      expect(liveTmuxSessions(env)).toContain(tmuxName(first.sessionId))
      await page.waitForTimeout(3000)
      await expect(wsRows(page, REMOTE_WS_NAME).first()).not.toHaveClass(/\bcold\b/)
      expect(readCalls(env)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-30: ⌘W on a remote tab whose claude is already gone sends a kill that finds nothing, and says nothing about it', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const [first] = await waitForCalls(env, 1)
      const row = wsRows(page, REMOTE_WS_NAME).first()
      await expect(row).toHaveClass(/st-waiting|st-idle/, { timeout: 60_000 })

      dropTabLinkWhileItsSessionDies(env, first.pid)
      await expect.poll(() => processAlive(first.pid), { timeout: 5_000 }).toBe(false)
      await closeActiveTab(app, page)

      await expect.poll(() => killExits(env, first.sessionId), { timeout: 30_000 }).toEqual([1])
      await expectNoToastAtAnyMomentOfAWindow(page)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-19: an idle remote session goes to sleep — its tmux session is killed, the way a local one ends its process, while its row and tab stay — and clicking it resumes the same session on the machine', async ({
    env
  }) => {
    test.setTimeout(240_000)
    env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
    env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_CLOSE_MS)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const [first] = await waitForCalls(env, 1)
      const remoteRow = wsRows(page, REMOTE_WS_NAME).first()
      await expect(remoteRow).toHaveClass(/st-waiting|st-idle/, { timeout: 60_000 })
      await startSessionIn(page, 'ws-a')
      const localRow = wsRows(page, 'ws-a').first()
      await expect(localRow).toHaveClass(/st-waiting|st-idle/, { timeout: 30_000 })
      await localRow.click()
      const asleepTab = await remoteRow.getAttribute('data-tab-id')

      await expect.poll(() => killLines(env, first.sessionId), { timeout: 60_000 }).toHaveLength(1)
      await expect
        .poll(() => liveTmuxSessions(env), { timeout: 30_000 })
        .not.toContain(tmuxName(first.sessionId))
      await expect(remoteRow).toHaveClass(/\bst-idle\b/)
      expect(await termIds(page)).toContain(asleepTab)

      await remoteRow.click()
      const calls = await waitForCalls(env, 3, 60_000)
      expect(resumedId(calls[2])).toBe(first.sessionId)
      await expect(remoteRow).not.toHaveAttribute('data-tab-id', asleepTab ?? '', {
        timeout: 30_000
      })
      await expect(remoteRow).toHaveClass(/\bst-(working|waiting|idle)\b/, { timeout: 60_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-13: after /clear the tmux name follows the new id, and ⇧⌘R stays on the machine', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const [first] = await waitForCalls(env, 1)

      await runIn(page, centerTerm(page), '/clear')
      await expect
        .poll(() => liveTmuxSessions(env), { timeout: 60_000 })
        .not.toContain(tmuxName(first.sessionId))
      const [live] = liveTmuxSessions(env)
      const cleared = live.replace(/^k-/, '')
      expect(cleared).not.toBe(first.sessionId)

      await expect.poll(() => sshCommands(env).length, { timeout: 30_000 }).toBeGreaterThan(0)
      await page.waitForTimeout(MIRROR_PULL_SETTLE_MS)

      await centerTerm(page).click()
      await sendShortcut(app, 'shortcut:restart-session')

      await expect.poll(() => killLines(env, cleared).length, { timeout: 60_000 }).toBe(1)
      const calls = await waitForCalls(env, 2, 90_000)
      const relaunch = calls[calls.length - 1]
      expect(resumedId(relaunch)).toBe(cleared)
      expect(readCalls(env).every((c) => c.cwd.includes('/fake-ssh/machine/'))).toBe(true)
      const starts = sshCommands(env).filter((c) => /tabs\/[^"]+\.sh"?\s+start/.test(c))
      expect(starts.length).toBeGreaterThanOrEqual(2)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-62: ⌘W right after /clear, before Koloft has pulled the new tmux name from the machine, still ends the renamed tmux session there', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const rows = wsRows(page, REMOTE_WS_NAME)
      await expect(rows.first()).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      await rows.first().click()
      const [beforeClear] = liveTmuxSessions(env)

      holdMirrorPullsBack(env)
      await runIn(page, centerTerm(page), '/clear')
      await expect.poll(() => liveTmuxSessions(env)[0], { timeout: 30_000 }).not.toBe(beforeClear)
      await sendShortcut(app, 'shortcut:close-tab')

      await expect.poll(() => liveTmuxSessions(env), { timeout: 30_000 }).toEqual([])
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0039 CODEX§16
  test('E-RW-65: ⌘W on a remote Codex tab with ssh down says its session is still running on the machine and its row keeps reading running with no tab; Force Close on that row fails while the link is down, and once the link is back it ends the app-server there and the row goes cold', async ({
    env
  }) => {
    test.setTimeout(360_000)
    installCodexOnFakeRemote(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const leftTab = await closeCodexTabWithTheLinkDown(app, page, env)
      const row = wsRows(page, REMOTE_WS_NAME)

      await linkKnownDown(page)
      await forceCloseItsOneRowWithNoTab(page, REMOTE_WS_NAME)
      await expect(
        page.locator('.toast .toast-msg', { hasText: FORCE_CLOSE_FAILED_NOTICE })
      ).toBeVisible()
      await expect(row).not.toHaveClass(/\bcold\b/)
      expect(codexServerAlive(env, leftTab)).toBe(true)
      await expect(page.locator('.toast')).toHaveCount(0, { timeout: 15_000 })

      await linkBack(page, env)
      await forceCloseItsOneRowWithNoTab(page, REMOTE_WS_NAME)
      await expect.poll(() => codexServerAlive(env, leftTab), { timeout: 30_000 }).toBe(false)
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await expectNoToastAtAnyMomentOfAWindow(page)
      expect(await termIds(page)).toEqual([])
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0039 CODEX§16
  test('E-RW-66: clicking the row a remote Codex tab closed with ssh down left running, once the link is back, first ends its app-server on the machine, then resumes the same thread in a new tab on a new server there', async ({
    env
  }) => {
    test.setTimeout(360_000)
    installCodexOnFakeRemote(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const leftTab = await closeCodexTabWithTheLinkDown(app, page, env)
      const [first] = codexCalls(env)
      const row = wsRows(page, REMOTE_WS_NAME)

      await linkBack(page, env)
      await row.click()

      await expect.poll(() => tabServersOnTheMachine(env).length, { timeout: 60_000 }).toBe(2)
      await expect.poll(() => codexCalls(env).length, { timeout: 60_000 }).toBe(2)
      expect(codexCalls(env)[1]).toMatchObject({
        method: 'thread/resume',
        sessionId: first.sessionId
      })
      const newTab = tabServersOnTheMachine(env)[1].tabId!
      expect(newTab).not.toBe(leftTab)
      await expect.poll(() => codexServerAlive(env, leftTab), { timeout: 30_000 }).toBe(false)
      expect(serverStopOf(env, leftTab)!.ts).toBeLessThanOrEqual(tabStartOf(env, newTab)!.ts)
      await expect(row).toHaveClass(/st-waiting|st-idle/, { timeout: 60_000 })
      expect(codexServerAlive(env, newTab)).toBe(true)
    } finally {
      await quitAndClose(app)
    }
  })
})
