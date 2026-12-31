import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import {
  test,
  expect,
  everyDialogAndToastFromNowOn,
  launchApp,
  pendingAttention,
  quitAndClose
} from './helpers/app'
import { seedSettings, type E2EEnv } from './helpers/env'
import {
  ENDED_FROM_OUTSIDE,
  ENDED_ROW_NOTE,
  endedBar,
  type AgentName,
  centerTerm,
  chooseBackend,
  closeKeptTab,
  closeMenu,
  FAKE_SESSION_TITLE,
  type ClaudeCall,
  gitInit,
  gitRepoWithAnIncludedEnv,
  gitWorktreeAdd,
  killSession,
  landsOnTheWorkspaceRow,
  layoutOnDisk,
  menuItemTexts,
  newSessionInWith,
  openMenu,
  openSessionTerminal,
  openWorktreeSession,
  panelShellPid,
  panelTerm,
  processAlive,
  readCalls,
  resumedId,
  runClaudeElsewhere,
  runIn,
  seedJsonl,
  sendShortcut,
  setNextSessionTitle,
  snap,
  startSessionIn,
  switchToRow,
  terminalText,
  termIds,
  waitBooted,
  waitForCalls,
  waitStartupTurnOver,
  wsRows
} from './helpers/p1'
import {
  installStallingGit,
  persistedTabsOnDisk,
  sessionWorkbenchOnDisk,
  wbTabs
} from './helpers/workbench'
import {
  addRemoteWorkspace,
  agyReady,
  killFakeRemote,
  launchWithRemote,
  REMOTE_WS_NAME
} from './helpers/remote'
import {
  EVERY_TAB_KIND_BUT_LOCAL_CLAUDE,
  kindName,
  koloftInSession,
  startRemoteTab,
  type TabKind
} from './helpers/remoteTab'
import { EVERY_KIND_OF_TAB, aliveSessions, type SessionKind } from './helpers/sessionKinds'
import { BACKEND_LABEL } from '../../src/shared/sessionBackend'
import type { BackendId } from '../../src/shared/types'

const SILENCE_LONGER_THAN_TWO_LIVENESS_SWEEPS_OF_2500_MS = 8000
const ROOM_FOR_A_WRONG_REMOVAL_OR_REBIND_MS = 5000
const ROOM_FOR_A_RESPAWN_MS = 2000
const ROOM_FOR_A_LATER_TRANSITION_MS = 3000
const WAITING_TO_IDLE_MS = 1000
const IDLE_TO_SLEEP_MS = 3000
const NO_SLEEP_DURING_THE_CHECKS_MS = 600_000
const ROOM_FOR_AN_AGENT_STARTED_HERE_OR_OVER_SSH_TO_SHOW_MS = 10_000
const BIND_LATER_THAN_THE_QUIT_MS = 15_000
const QUITS_WITHIN_MS = 30_000
const CLOSED_PROGRAM_ENDS_WITHIN_MS = 20_000
const STOPS_SLOWLY_S = 3
const SEEN_WELL_BEFORE_A_SLOW_STOP_ENDS_MS = 1500
const A_CLOSED_TAB_GOES_WITHIN_MS = 30_000
const ROOM_FOR_A_CLICK_TO_ANSWER_A_QUESTION_MS = 1000

function openTabsOnDisk(env: E2EEnv): unknown {
  try {
    return JSON.parse(fs.readFileSync(path.join(env.userData, 'open-tabs.json'), 'utf8'))
  } catch {
    return null
  }
}

async function launchBooted(env: E2EEnv): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await launchApp(env)
  const page = await app.firstWindow()
  await waitBooted(page)
  return { app, page }
}

async function startLocalTab(page: Page, backend: BackendId): Promise<void> {
  await newSessionInWith(page, 'ws-a', BACKEND_LABEL[backend] as AgentName)
  await untilItsFirstTurnIsOver(page, backend)
}

async function untilItsFirstTurnIsOver(page: Page, backend: BackendId): Promise<void> {
  const row = wsRows(page, 'ws-a').first()
  if (backend === 'agy') {
    await agyReady(page)
    await runIn(page, centerTerm(page), 'first words')
    await expect(row.locator('.ws-tab-unread')).toHaveCount(1, { timeout: 60_000 })
    await expect(row).toHaveClass(/\bst-(waiting|idle)\b/)
  } else await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
}

async function liveSessionIn(page: Page, row: Locator): Promise<string | undefined> {
  const tabId = await row.getAttribute('data-tab-id')
  const all = await page.evaluate(() => window.api.sessions.list())
  return all.find((s) => s.tabId === tabId && s.alive && s.sessionId)?.sessionId
}

async function aliveTabs(page: Page): Promise<string[]> {
  const all = await page.evaluate(() => window.api.sessions.list())
  return all.filter((s) => s.alive).map((s) => s.tabId)
}

async function startSession(
  page: Page,
  env: E2EEnv,
  opts: { wsName?: string; title?: string } = {}
): Promise<void> {
  const title = opts.title ?? FAKE_SESSION_TITLE
  if (opts.title) setNextSessionTitle(env, opts.title)
  await waitBooted(page)
  await startSessionIn(page, opts.wsName ?? 'ws-a')
  await expect(page.locator('.ws-tab-title', { hasText: title })).toBeVisible({ timeout: 40_000 })
}

test.describe('Session lifecycle · go-cold paths, cold-row resume, cold restart, statusless lightbar, menus as the operation surface', () => {
  test('T-LIFE-04 / WB-T15: /exit removes the row and its Workbench entry (jsonl kept); kill -9 leaves it cold in place; the next session starts on a clean strip', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(180_000)
    await startSession(page, env, { title: 'Graceful session' })
    await startSession(page, env, { title: 'Hard session' })
    const [graceful, hard] = await waitForCalls(env, 2)

    const gracefulRow = page.locator('.ws .ws-tab', { hasText: 'Graceful session' })
    const hardRow = page.locator('.ws .ws-tab', { hasText: 'Hard session' })
    await expect(gracefulRow).not.toHaveClass(/\bcold\b/)
    await expect(hardRow).not.toHaveClass(/\bcold\b/)

    killSession(hard.pid, env)
    await expect(hardRow).toHaveClass(/\bcold\b/, { timeout: 30_000 })
    await closeKeptTab(page, hardRow)
    await landsOnTheWorkspaceRow(page, 'ws-a')

    await switchToRow(page, gracefulRow)
    await runIn(page, centerTerm(page), '/open http://127.0.0.1:1/graceful')
    await expect
      .poll(() => persistedTabsOnDisk(env, graceful.sessionId).length, { timeout: 30_000 })
      .toBe(1)
    // CC§1
    await runIn(page, centerTerm(page), '/exit')
    await expect(gracefulRow).toHaveCount(0, { timeout: 30_000 })
    await expect
      .poll(() => sessionWorkbenchOnDisk(env, graceful.sessionId), { timeout: 20_000 })
      .toBeNull()

    const jsonl = fs
      .readdirSync(path.join(env.home, '.claude', 'projects'), { recursive: true })
      .map(String)
      .find((p) => p.endsWith(graceful.sessionId + '.jsonl'))
    expect(jsonl).toBeTruthy()

    await expect(page.locator('.ws .ws-tab')).toHaveCount(1)
    await expect(
      page.locator(
        '.ws .ws-tab.st-working, .ws .ws-tab.st-waiting, .ws .ws-tab.st-approval, .ws .ws-tab.st-idle'
      )
    ).toHaveCount(0)
    await snap(page, 'T-LIFE-04')

    await startSession(page, env, { title: 'After the exit' })
    await expect(wbTabs(page)).toHaveCount(1)
  })

  test('a /exit-ed session comes back through Restore session…, resuming the same id', async ({
    page,
    env
  }) => {
    test.setTimeout(180_000)
    await startSession(page, env, { title: 'Round trip session' })
    const [first] = await waitForCalls(env, 1)
    const row = page.locator('.ws .ws-tab', { hasText: 'Round trip session' })

    await runIn(page, centerTerm(page), '/exit')
    await expect(row).toHaveCount(0, { timeout: 30_000 })

    await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
    await page.locator('.menu .mi', { hasText: 'Restore session' }).click()
    const entry = page.getByRole('button', { name: 'Round trip session' })
    await expect(entry).toBeVisible({ timeout: 15_000 })
    await entry.click()

    await expect(row).toHaveCount(1, { timeout: 60_000 })
    const calls = await waitForCalls(env, 2)
    expect(resumedId(calls[1])).toBe(first.sessionId)
  })

  test('T-LIFE-15: a SIGHUP from outside Koloft, on which Claude reports SessionEnd(other), leaves its row there, cold, marked as ended', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(180_000)
    await startSession(page, env, { title: 'Hangup session' })
    const [call] = await waitForCalls(env, 1)
    const row = page.locator('.ws .ws-tab', { hasText: 'Hangup session' })

    await expect.poll(() => pendingAttention(page), { timeout: 20_000 }).toHaveLength(1)

    // CC§1
    process.kill(call.pid, 'SIGHUP')
    await expect(row).toHaveClass(/\bcold\b/, { timeout: 40_000 })
    await expect(page.locator('.ws .ws-tab')).toHaveCount(1)

    await page.waitForTimeout(SILENCE_LONGER_THAN_TWO_LIVENESS_SWEEPS_OF_2500_MS)
    expect((await pendingAttention(page)).map((e) => [e.kind, e.sessionId])).toEqual([
      ['exited', call.sessionId]
    ])
    await expect(row.locator('.ws-tab-sub')).toHaveText(ENDED_ROW_NOTE)
    await expect(page.locator('.ws .ws-tab')).toHaveCount(1)
    await expect(row).toHaveClass(/\bcold\b/)
  })

  test('Koloft still quits, within seconds, when a program in one of its tabs ignores the hangup signal, and that program does not outlive it', async ({
    env
  }) => {
    test.setTimeout(120_000)
    const ignoresHangup = path.join(env.home, 'ignores-hangup.sh')
    fs.writeFileSync(ignoresHangup, "trap '' HUP\nwhile :; do sleep 1; done\n")
    const app = await launchApp(env)
    let pid = 0
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      await openSessionTerminal(app, page)
      pid = await panelShellPid(page, 'HANGUP')
      await runIn(page, panelTerm(page), `exec sh '${ignoresHangup}'`)
      await expect
        .poll(() => execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }))
        .toContain(ignoresHangup)

      const closed = app.waitForEvent('close', { timeout: QUITS_WITHIN_MS })
      await page.evaluate(() => window.api.app.approveQuit()).catch(() => {})
      await closed
      expect(processAlive(pid)).toBe(false)
    } finally {
      await quitAndClose(app).catch(() => {})
      if (pid) killSession(pid, env)
    }
  })

  test('closing a tab whose program ignores the hangup signal still ends that program within seconds, while Koloft keeps running', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(120_000)
    const ignoresHangup = path.join(env.home, 'ignores-hangup.sh')
    fs.writeFileSync(ignoresHangup, "trap '' HUP\nwhile :; do sleep 1; done\n")
    let pid = 0
    try {
      await startSessionIn(page, 'ws-a')
      await openSessionTerminal(app, page)
      pid = await panelShellPid(page, 'CLOSEHUP')
      await runIn(page, panelTerm(page), `exec sh '${ignoresHangup}'`)
      await expect
        .poll(() => execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }))
        .toContain(ignoresHangup)

      await panelTerm(page).click()
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(panelTerm(page)).toHaveCount(0, { timeout: 20_000 })
      await expect
        .poll(() => processAlive(pid), { timeout: CLOSED_PROGRAM_ENDS_WITHIN_MS })
        .toBe(false)
      await expect(wsRows(page, 'ws-a')).toHaveCount(1)
    } finally {
      if (pid) killSession(pid, env)
    }
  })

  test('T-LIFE-16: /compact restarts the session in place, the row does not move, and it ends done, not working', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(180_000)
    await startSession(page, env, { title: 'Compacted session' })
    const [call] = await waitForCalls(env, 1)
    const row = page.locator('.ws .ws-tab', { hasText: 'Compacted session' })
    await expect(row).not.toHaveClass(/\bcold\b/)

    // CC§1
    await runIn(page, centerTerm(page), '/compact')
    await expect(centerTerm(page)).toContainText(`compacted -> session ${call.sessionId}`, {
      timeout: 30_000
    })

    await page.waitForTimeout(ROOM_FOR_A_WRONG_REMOVAL_OR_REBIND_MS)
    await expect(page.locator('.ws .ws-tab')).toHaveCount(1)
    await expect(row).not.toHaveClass(/\bcold\b/)
    await expect(row).toHaveClass(/\bst-waiting\b/)
    expect(readCalls(env)).toHaveLength(1)
    expect(layoutOnDisk(env).members).toContain(call.sessionId)
  })

  test('T-LIFE-05: a session that dies keeps its tab selected, and a bar above its screen and its row say that something outside Koloft ended it; ⌘W then selects its workspace row and leaves a cold, unselected row', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    gitInit(env.workspaces.a)
    await startSessionIn(page, 'ws-a')
    const [session] = await waitForCalls(env, 1)
    const row = wsRows(page, 'ws-a').first()
    await expect(row).toHaveClass(/\bactive\b/)

    killSession(session.pid, env)
    // PLATFORM§29
    await expect(endedBar(page)).toContainText('Something outside Koloft ended this session', {
      timeout: 20_000
    })
    await expect(row.locator('.ws-tab-sub')).toHaveText('main · killed (signal 9)')
    await expect(row.locator('.ws-tab-act')).toHaveText(ENDED_FROM_OUTSIDE)
    await expect(row).toHaveClass(/\bcold\b/)
    await expect(row).toHaveClass(/\bactive\b/)
    await snap(page, 'T-LIFE-05')

    await sendShortcut(app, 'shortcut:close-tab')
    await landsOnTheWorkspaceRow(page, 'ws-a')
    await expect(row).toHaveClass(/\bcold\b/, { timeout: 40_000 })
    await expect(row).not.toHaveClass(/\bactive\b/)
    await expect(row.locator('.ws-tab-sub')).toHaveText('main')
  })

  test('T-LIFE-06: a cold row resumes with --resume in its original cwd, mask shown while binding', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const app1 = await launchApp(env)
    const page1 = await app1.firstWindow()
    await page1.waitForLoadState('domcontentloaded')
    await startSession(page1, env)
    const [first] = await waitForCalls(env, 1)
    const openRow = page1.locator('.ws .ws-tab', { hasText: 'Fake session: project notes' })
    await expect(openRow).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
    await openMenu(page1, openRow)
    await page1.locator('.menu .mi', { hasText: /^Close$/ }).click()
    await expect(openRow).toHaveClass(/\bcold\b/)
    await app1.close()

    fs.writeFileSync(env.claudeDelayFile, '3000')
    const app2 = await launchApp(env)
    try {
      const page2 = await app2.firstWindow()
      await page2.waitForLoadState('domcontentloaded')
      const row = page2.locator('.ws .ws-tab', { hasText: 'Fake session: project notes' })
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await row.click()

      const mask = page2.locator('.term-wrap:visible .empty', {
        hasText: 'Resuming session…'
      })
      await expect(mask).toBeVisible({ timeout: 10_000 })
      await expect(row).toHaveClass(/\bst-pending\b/)
      await expect(row).toHaveClass(/\bactive\b/)
      await snap(page2, 'T-LIFE-06')

      const calls = await waitForCalls(env, 2)
      expect(resumedId(calls[1])).toBe(first.sessionId)
      expect(calls[1].cwd).toBe(env.workspaces.a)

      await expect(mask).toHaveCount(0, { timeout: 30_000 })
      await expect(row).not.toHaveClass(/\bcold\b/, { timeout: 30_000 })
    } finally {
      await app2.close().catch(() => {})
    }
  })

  test('T-LIFE-18: a cold-row click shows the resume mask and selects the row before main has answered, also from a session that ended, whose bar does not stay over the mask', async ({
    env
  }) => {
    test.setTimeout(120_000)
    gitInit(env.workspaces.a)
    execFileSync('git', ['branch', 'worktree-slow'], { cwd: env.workspaces.a })
    const wt = path.join(env.workspaces.a, '.claude', 'worktrees', 'slow')
    const id = seedJsonl(env, env.workspaces.a, {
      summary: 'Slow to plan session',
      cwd: env.workspaces.a,
      worktreeState: { worktreeName: 'slow', worktreePath: wt, originalCwd: env.workspaces.a }
    })
    const stallDone = installStallingGit(env, {
      root: env.workspaces.a,
      subcommand: 'rev-parse',
      lastArg: 'refs/heads/worktree-slow',
      ms: 3000
    })

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      const row = page.locator('.ws .ws-tab', { hasText: 'Slow to plan session' })
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await startSessionIn(page, 'ws-b')
      const [ended] = await waitForCalls(env, 1)
      await expect(wsRows(page, 'ws-b').first()).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      killSession(ended.pid, env)
      await expect(endedBar(page)).toBeVisible({ timeout: 30_000 })
      expect(fs.existsSync(stallDone)).toBe(false)
      await row.click()

      const mask = page.locator('.terminals .empty', { hasText: 'Resuming session…' })
      await expect(mask).toBeVisible({ timeout: 1500 })
      await expect(mask).toContainText('Slow to plan session')
      expect(fs.existsSync(stallDone)).toBe(false)
      await expect(row).toHaveClass(/\bactive\b/)
      await expect(row).toHaveClass(/\bst-pending\b/)
      expect(readCalls(env)).toHaveLength(1)
      expect(await endedBar(page).count()).toBe(0)
      expect(await mask.isVisible()).toBe(true)
      await snap(page, 'T-LIFE-18')

      const calls = await waitForCalls(env, 2)
      expect(resumedId(calls[1])).toBe(id)
      await expect(mask).toHaveCount(0, { timeout: 30_000 })
      await expect(row).not.toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await expect(row).toHaveClass(/\bactive\b/)
    } finally {
      await app.close().catch(() => {})
    }
  })

  // CC§9
  test('a cold row whose resume stops at Claude asking whether to trust its folder lifts the resume mask to show that question, and once answered the session binds in that tab', async ({
    env
  }) => {
    test.setTimeout(120_000)
    const id = seedJsonl(env, env.workspaces.a, { summary: 'Untrusted resume session' })
    fs.writeFileSync(path.join(env.home, 'fake-claude-trust-question'), id)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      const row = page.locator('.ws .ws-tab', { hasText: 'Untrusted resume session' })
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      const before = new Set(await termIds(page))
      await row.click()

      const masks = page.locator('.terminals .empty', { hasText: 'Resuming session…' })
      await expect(masks.first()).toBeVisible({ timeout: 10_000 })
      const calls = await waitForCalls(env, 1)
      expect(resumedId(calls[0])).toBe(id)
      await expect(masks).toHaveCount(0, { timeout: 15_000 })
      let tab = ''
      await expect
        .poll(
          async () => {
            tab = (await termIds(page)).find((t) => !before.has(t)) ?? ''
            return tab ? terminalText(page, tab) : ''
          },
          { timeout: 15_000 }
        )
        .toContain('Quick safety check')

      await centerTerm(page).click()
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await expect(row).not.toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await expect(row).toHaveAttribute('data-tab-id', tab)
      expect(readCalls(env)).toHaveLength(1)
    } finally {
      await app.close().catch(() => {})
    }
  })

  // CC§9
  test('a resume that the person ends at Claude’s folder-trust question says Claude closed before the session started, keeping the exit code', async ({
    env
  }) => {
    test.setTimeout(120_000)
    const id = seedJsonl(env, env.workspaces.a, { summary: 'Declined resume session' })
    fs.writeFileSync(path.join(env.home, 'fake-claude-trust-question'), id)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      const row = page.locator('.ws .ws-tab', { hasText: 'Declined resume session' })
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      const before = new Set(await termIds(page))
      await row.click()
      await waitForCalls(env, 1)
      await expect
        .poll(
          async () => {
            const tab = (await termIds(page)).find((t) => !before.has(t))
            return tab ? terminalText(page, tab) : ''
          },
          { timeout: 15_000 }
        )
        .toContain('Quick safety check')

      await centerTerm(page).click()
      await page.keyboard.press('Enter')
      await expect(page.locator('.toast-msg')).toHaveText(
        'Claude closed before the session started (exit code 1)',
        { timeout: 20_000 }
      )
    } finally {
      await app.close().catch(() => {})
    }
  })

  // CC§11
  test('a cold row whose session another live claude process still runs is not resumed: a notice says so and no claude starts', async ({
    env
  }) => {
    test.setTimeout(120_000)
    const id = seedJsonl(env, env.workspaces.a, { summary: 'Running elsewhere session' })
    const stopOther = runClaudeElsewhere(env, id)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      const row = page.locator('.ws-tab', { hasText: 'Running elsewhere session' })
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await row.click()

      await expect(page.locator('.toast', { hasText: /still running/ })).toBeVisible({
        timeout: 10_000
      })
      await expect(page.locator('.terminals .empty', { hasText: 'Resuming' })).toHaveCount(0)
      await expect(row).toHaveClass(/\bcold\b/)
      expect(readCalls(env)).toHaveLength(0)
    } finally {
      stopOther()
      await app.close().catch(() => {})
    }
  })

  // CC§3
  test('a worktree session whose worktree moved to another branch and holds uncommitted work resumes straight away, with no dialog', async ({
    env
  }) => {
    test.setTimeout(120_000)
    gitInit(env.workspaces.a)
    const wt = gitWorktreeAdd(env.workspaces.a, 'drifted')
    execFileSync('git', ['checkout', '-q', '-b', 'somewhere-else'], { cwd: wt })
    fs.writeFileSync(path.join(wt, 'half-done.txt'), 'uncommitted\n')
    const id = seedJsonl(env, env.workspaces.a, {
      summary: 'Drifted worktree session',
      cwd: env.workspaces.a,
      worktreeState: { worktreeName: 'drifted', worktreePath: wt, originalCwd: env.workspaces.a }
    })

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      const row = page.locator('.ws .ws-tab', { hasText: 'Drifted worktree session' })
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await row.click()

      const calls = await waitForCalls(env, 1)
      expect(resumedId(calls[0])).toBe(id)
      await expect(page.locator('.modal.lifecycle-modal')).toHaveCount(0)
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('the worktree-in-use resume dialog focuses "Resume in new worktree", never the destructive button, and Esc cancels the resume', async ({
    env
  }) => {
    test.setTimeout(180_000)
    gitInit(env.workspaces.a)
    const wt = gitWorktreeAdd(env.workspaces.a, 'shared')
    seedSettings(env, { hintsOff: true })
    seedJsonl(env, env.workspaces.a, {
      summary: 'Shared worktree session',
      cwd: env.workspaces.a,
      worktreeState: { worktreeName: 'shared', worktreePath: wt, originalCwd: env.workspaces.a }
    })

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      const row = page.locator('.ws .ws-tab', { hasText: 'Shared worktree session' })
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await waitBooted(page)

      const c8 = await openWorktreeSession(page, 'ws-a')
      await c8.getByRole('textbox').click()
      await page.keyboard.type('shared')
      await page.keyboard.press('Enter')
      await expect(c8).toHaveCount(0)
      await expect(page.locator('.ws .ws-tab:not(.cold):not(.st-pending)')).toHaveCount(1, {
        timeout: 60_000
      })

      await row.click()
      const dialog = page.locator('.modal.lifecycle-modal')
      await expect(dialog.locator('.modal-header')).toHaveText('Resume "Shared worktree session"', {
        timeout: 20_000
      })
      await expect(dialog.getByRole('button', { name: /^Resume in new worktree/ })).toBeFocused()

      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(page.locator('.terminals .empty', { hasText: 'Resuming session…' })).toHaveCount(
        0
      )
      await expect(row).toHaveClass(/\bcold\b/)
      expect(readCalls(env)).toHaveLength(1)
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('the could-not-rebuild resume dialog focuses Cancel, never "Resume in main without isolation", has no reason row when there is no reason to give, and Esc cancels the resume', async ({
    env
  }) => {
    test.setTimeout(120_000)
    gitInit(env.workspaces.a)
    seedJsonl(env, env.workspaces.a, {
      summary: 'Unrebuildable session',
      cwd: env.workspaces.a,
      worktreeState: {
        worktreeName: 'gone',
        worktreePath: path.join(env.workspaces.a, 'not-a-worktree-home', 'gone'),
        originalCwd: env.workspaces.a
      }
    })

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      const row = page.locator('.ws .ws-tab', { hasText: 'Unrebuildable session' })
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await row.click()

      const dialog = page.locator('.modal.lifecycle-modal')
      await expect(dialog.locator('.modal-header')).toHaveText('Could not rebuild the worktree', {
        timeout: 20_000
      })
      await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
      await expect(dialog.locator('.ev-row')).toHaveCount(0)

      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(page.locator('.terminals .empty', { hasText: 'Resuming session…' })).toHaveCount(
        0
      )
      await expect(row).toHaveClass(/\bcold\b/)
      expect(readCalls(env)).toHaveLength(0)
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('another session waking one whose deleted worktree cannot be rebuilt is told why, not to click it', async ({
    env
  }) => {
    test.setTimeout(120_000)
    gitInit(env.workspaces.a)
    const worktreePath = gitWorktreeAdd(env.workspaces.a, 'gone')
    execFileSync('git', ['worktree', 'lock', worktreePath], { cwd: env.workspaces.a })
    fs.rmSync(worktreePath, { recursive: true })
    const asleep = seedJsonl(env, env.workspaces.a, {
      summary: 'Locked away',
      cwd: env.workspaces.a,
      worktreeState: { worktreeName: 'gone', worktreePath, originalCwd: env.workspaces.a }
    })

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect(wsRows(page, 'ws-a')).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await startSessionIn(page, 'ws-b')
      await expect(wsRows(page, 'ws-b')).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      const [caller] = await termIds(page)

      expect(await koloftInSession(page, caller, `session resume ${asleep}`)).toBe('1')
      const unwrapped = (s: string): string => s.replace(/\s+/g, '')
      expect(unwrapped(await terminalText(page, caller))).toContain(
        unwrapped(
          `Could not start “Locked away” — fatal: '${worktreePath}' is a missing but locked worktree`
        )
      )
    } finally {
      await quitAndClose(app)
    }
  })

  for (const [ending, runningOnes] of [
    ['quits', 'runs again'],
    ['crashes', 'went on all the while, one waiting for an approval still waiting,']
  ] as const) {
    test(`T-LIFE-09: after Koloft ${ending} and opens again, every session is as it was — a running one ${runningOnes} (and is selected if it was), a sleeping one stays asleep until clicked, a closed one stays cold, and an owner never asked about skipping permission asks is not asked for any of it`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
      env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
      seedSettings(env, { hintsOff: true })
      const app1 = await launchApp(env)
      const row1 = (page: Page, title: string) => page.locator('.ws .ws-tab', { hasText: title })
      try {
        const page1 = await app1.firstWindow()
        await page1.waitForLoadState('domcontentloaded')
        await startSession(page1, env, { title: 'Closed D' })
        await expect(row1(page1, 'Closed D')).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
        await openMenu(page1, row1(page1, 'Closed D'))
        await page1.locator('.menu .mi', { hasText: /^Close$/ }).click()
        await expect(row1(page1, 'Closed D')).toHaveClass(/\bcold\b/)
        await startSession(page1, env, { title: 'Running C', wsName: 'ws-b' })
        await waitStartupTurnOver(page1, 'ws-b', 'Running C')
        await runIn(page1, centerTerm(page1), '/bash true')
        await expect(row1(page1, 'Running C')).toHaveClass(/\bst-approval\b/, { timeout: 30_000 })
        await startSession(page1, env, { title: 'Running A' })
        await startSession(page1, env, { title: 'Asleep B', wsName: 'ws-b' })
        const [, c, a, b] = await waitForCalls(env, 4)
        await expect(row1(page1, 'Asleep B')).toHaveClass(/\bst-(waiting|idle)\b/, {
          timeout: 30_000
        })
        await row1(page1, 'Asleep B').click()
        await row1(page1, 'Running A').click()
        await expect(row1(page1, 'Running A')).toHaveClass(/\bactive\b/)
        await expect.poll(() => processAlive(b.pid), { timeout: 40_000 }).toBe(false)
        await expect(row1(page1, 'Asleep B')).toHaveClass(/\bst-idle\b/)
        expect(processAlive(a.pid) && processAlive(c.pid)).toBe(true)
        await expect
          .poll(() => openTabsOnDisk(env))
          .toEqual({
            tabs: expect.arrayContaining([
              expect.objectContaining({ sessionId: a.sessionId }),
              expect.objectContaining({ sessionId: b.sessionId, asleep: true }),
              expect.objectContaining({ sessionId: c.sessionId })
            ]),
            active: a.sessionId
          })
        if (ending === 'crashes') process.kill(app1.process().pid!, 'SIGKILL')
        else await quitAndClose(app1)
        await expect
          .poll(() => [a.pid, c.pid].map(processAlive))
          .toEqual(ending === 'crashes' ? [true, true] : [false, false])
      } finally {
        await app1.close().catch(() => {})
      }

      seedSettings(env, { skipPermissionsAgreed: false })
      env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(NO_SLEEP_DURING_THE_CHECKS_MS)
      const app2 = await launchApp(env)
      try {
        const page2 = await app2.firstWindow()
        await page2.waitForLoadState('domcontentloaded')
        const row = (title: string) => row1(page2, title)
        const callsBefore = ending === 'crashes' ? 4 : 6
        const calls = await waitForCalls(env, callsBefore)
        expect(calls.slice(4).map(resumedId).sort()).toEqual(
          ending === 'crashes' ? [] : [calls[1].sessionId, calls[2].sessionId].sort()
        )
        await expect(row('Running A')).toHaveClass(/\bactive\b/, { timeout: 30_000 })
        await expect(row('Running A')).toHaveClass(/\bst-(working|waiting|idle)\b/)
        await expect(row('Running C')).toHaveClass(
          ending === 'crashes' ? /\bst-approval\b/ : /\bst-(working|waiting|idle|approval)\b/
        )
        await expect(row('Asleep B')).toHaveClass(/\bst-idle\b/)
        await expect(row('Asleep B')).not.toHaveClass(/\bactive\b/)
        await expect(row('Closed D')).toHaveClass(/\bcold\b/)
        await page2.waitForTimeout(ROOM_FOR_A_RESPAWN_MS)
        expect(readCalls(env)).toHaveLength(callsBefore)

        await row('Asleep B').click()
        const woken = await waitForCalls(env, callsBefore + 1)
        expect(resumedId(woken[callsBefore])).toBe(calls[3].sessionId)
        await expect(row('Asleep B')).toHaveClass(/\bactive\b/)
        await expect(row('Asleep B')).toHaveClass(/\bst-(working|waiting|idle)\b/)
        await expect(row('Closed D')).toHaveClass(/\bcold\b/)

        const layout = layoutOnDisk(env)
        expect(layout.version).toBe(6)
        expect(layout).not.toHaveProperty('tabs')
      } finally {
        await app2.close().catch(() => {})
      }
    })
  }

  test.describe('Closing the session on screen, on every kind of session tab', () => {
    test.afterEach(({ env }) => killFakeRemote(env))
    const localClaude: TabKind = { backend: 'claude', remote: false, install: () => {} }
    for (const kind of [localClaude, ...EVERY_TAB_KIND_BUT_LOCAL_CLAUDE])
      test(`a ${kindName(kind)} session closed with ⌘W while on screen selects the row of its workspace, not the other session still open`, async ({
        env
      }) => {
        test.setTimeout(300_000)
        kind.install(env)
        seedSettings(env, { hintsOff: true })
        const { app, page } = kind.remote ? await launchWithRemote(env) : await launchBooted(env)
        const wsName = kind.remote ? REMOTE_WS_NAME : 'ws-a'
        try {
          if (kind.remote) await startRemoteTab(page, env, kind.backend)
          else if (kind.backend === 'claude') {
            await startSessionIn(page, 'ws-a')
            await waitStartupTurnOver(page, 'ws-a')
          } else await startLocalTab(page, kind.backend)
          const closing = wsRows(page, wsName).first()
          await startSessionIn(page, 'ws-b')
          await switchToRow(page, closing)

          await sendShortcut(app, 'shortcut:close-tab')

          await landsOnTheWorkspaceRow(page, wsName)
          await expect(wsRows(page, 'ws-b').first()).not.toHaveClass(/\bactive\b/)
        } finally {
          await quitAndClose(app)
        }
      })

    for (const kind of EVERY_TAB_KIND_BUT_LOCAL_CLAUDE.filter((k) => k.backend === 'agy'))
      test(`a ${kindName(kind)} tab closed with ⌘W at its prompt, before anything is typed and so before it holds a conversation, selects the row of its workspace, not the other session still open`, async ({
        env
      }) => {
        test.setTimeout(300_000)
        kind.install(env)
        seedSettings(env, { hintsOff: true })
        const { app, page } = kind.remote ? await launchWithRemote(env) : await launchBooted(env)
        const wsName = kind.remote ? REMOTE_WS_NAME : 'ws-a'
        try {
          await startSessionIn(page, 'ws-b')
          if (kind.remote) await addRemoteWorkspace(page, env)
          await newSessionInWith(page, wsName, BACKEND_LABEL[kind.backend] as AgentName)
          await agyReady(page)
          await page.waitForTimeout(ROOM_FOR_AN_AGENT_STARTED_HERE_OR_OVER_SSH_TO_SHOW_MS)
          expect(await aliveTabs(page)).toHaveLength(1)

          await sendShortcut(app, 'shortcut:close-tab')

          await landsOnTheWorkspaceRow(page, wsName)
          await expect(wsRows(page, 'ws-b').first()).not.toHaveClass(/\bactive\b/)
        } finally {
          await quitAndClose(app)
        }
      })
  })

  test.describe('Clicking a session’s row right after closing its tab, on every kind of local session tab', () => {
    const clickInTheFrameItsTabGoes = (row: Locator, tabId: string): Promise<void> =>
      row.evaluate(
        (el: HTMLElement, { id, within }) =>
          new Promise<void>((clicked, stillOpen) => {
            const terms = (window as unknown as { __koloftTerms: Record<string, unknown> })
              .__koloftTerms
            const since = performance.now()
            const look = (): void => {
              if (!(id in terms)) {
                el.click()
                clicked()
              } else if (performance.now() - since < within) requestAnimationFrame(look)
              else {
                const dialogs = [...document.querySelectorAll('.modal')].map((m) => m.textContent)
                stillOpen(
                  new Error(
                    `the tab was still open ${within} ms after the close; its row: "${el.className}"; dialogs: ${JSON.stringify(dialogs)}`
                  )
                )
              }
            }
            look()
          }),
        { id: tabId, within: A_CLOSED_TAB_GOES_WITHIN_MS }
      )

    async function closeItClickItsRowAtOnceAndSeeItOpenAgain(
      page: Page,
      env: E2EEnv,
      kind: SessionKind,
      closing: { sessionId: string; tabId: string },
      close: (row: Locator) => Promise<void>,
      whileItStops?: (row: Locator) => Promise<void>
    ): Promise<void> {
      expect(kind.launches(env)).toHaveLength(1)
      const row = wsRows(page, 'ws-a').first()
      const dialogsAndToasts = await everyDialogAndToastFromNowOn(page)

      await Promise.all([clickInTheFrameItsTabGoes(row, closing.tabId), close(row)])
      await whileItStops?.(row)

      await expect
        .poll(
          async () =>
            (await aliveSessions(page)).map((s) => ({
              sessionId: s.sessionId,
              inTheClosedTab: s.tabId === closing.tabId
            })),
          { timeout: 60_000 }
        )
        .toEqual([{ sessionId: closing.sessionId, inTheClosedTab: false }])
      await expect(row).toHaveClass(/\bactive\b/)
      if (whileItStops) await page.waitForTimeout(ROOM_FOR_A_RESPAWN_MS)
      const [before, ...opened] = kind.launches(env)
      expect(opened.map((launch) => launch.cwd)).toEqual([before.cwd])
      expect(await dialogsAndToasts()).toEqual([])
    }

    async function theOneOpenSession(page: Page): Promise<{ sessionId: string; tabId: string }> {
      await expect.poll(async () => (await aliveSessions(page)).length).toBe(1)
      return (await aliveSessions(page))[0]
    }

    const withCmdW =
      (app: ElectronApplication) =>
      async (row: Locator): Promise<void> => {
        await expect(row).toHaveClass(/\bactive\b/)
        await sendShortcut(app, 'shortcut:close-tab')
      }

    const fromItsMenu =
      (page: Page) =>
      async (row: Locator): Promise<void> => {
        await openMenu(page, row)
        await page.locator('.menu .mi', { hasText: /^Close$/ }).click()
      }

    async function leaveItUntilItSleeps(
      page: Page,
      env: E2EEnv,
      { sessionId }: { sessionId: string }
    ): Promise<void> {
      await page.locator('.ws-head', { hasText: 'ws-b' }).click()
      await expect
        .poll(() => openTabsOnDisk(env), { timeout: 40_000 })
        .toMatchObject({ tabs: [{ sessionId, asleep: true }] })
      await expect.poll(async () => (await aliveSessions(page)).length).toBe(0)
    }

    const localKind = (backend: BackendId): SessionKind =>
      EVERY_KIND_OF_TAB.find((k) => !k.remote && k.backend === backend)!

    test('a local Claude Code session closed with ⌘W and clicked at once opens again: the same session in the same folder, with no dialog and no note at any moment', async ({
      env
    }) => {
      test.setTimeout(180_000)
      const claude = localKind('claude')
      seedSettings(env, { hintsOff: true })
      const { app, page } = await launchBooted(env)
      try {
        await claude.start(page, env)
        await waitStartupTurnOver(page, claude.ws)
        const open = await theOneOpenSession(page)
        await closeItClickItsRowAtOnceAndSeeItOpenAgain(page, env, claude, open, withCmdW(app))
      } finally {
        await quitAndClose(app)
      }
    })

    for (const kind of EVERY_KIND_OF_TAB.filter((k) => !k.remote && k.backend !== 'claude'))
      for (const { state, unsaved, asleep } of [
        { state: 'with unsaved work in it, closed with ⌘W', unsaved: 'unsaved work' },
        { state: 'untouched, so closing deletes it, closed with ⌘W' },
        { state: 'untouched, so closing deletes it, closed while it sleeps', asleep: true }
      ])
        test(`a ${kind.name} session in a worktree Koloft made for it, ${state} and clicked at once opens again: the same session in the same folder, with no dialog and no note at any moment`, async ({
          env
        }) => {
          test.setTimeout(180_000)
          kind.install(env)
          seedSettings(env, { hintsOff: true })
          if (asleep) {
            env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
            env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
          }
          const repo = env.workspaces.a
          gitRepoWithAnIncludedEnv(repo)
          const { app, page } = await launchBooted(env)
          try {
            const dialog = await openWorktreeSession(page, 'ws-a')
            await dialog.locator('input').fill('reopened')
            await chooseBackend(page, BACKEND_LABEL[kind.backend] as AgentName)
            await untilItsFirstTurnIsOver(page, kind.backend)
            const worktree = path.join(repo, '.claude', 'worktrees', 'reopened')
            const work = path.join(worktree, 'work.txt')
            if (unsaved) fs.writeFileSync(work, unsaved)

            const open = await theOneOpenSession(page)
            if (asleep) await leaveItUntilItSleeps(page, env, open)
            const close = asleep ? fromItsMenu(page) : withCmdW(app)

            await closeItClickItsRowAtOnceAndSeeItOpenAgain(page, env, kind, open, close)

            expect(kind.launches(env)[1].cwd).toBe(fs.realpathSync(worktree))
            expect(
              execFileSync('git', ['branch', '--show-current'], { cwd: worktree, encoding: 'utf8' })
            ).toBe('worktree-reopened\n')
            if (unsaved) expect(fs.readFileSync(work, 'utf8')).toBe(unsaved)
          } finally {
            await quitAndClose(app)
          }
        })

    test('a click on the row of a local Codex session whose closed tab takes seconds to stop shows "Resuming session…" at once, and a second click still opens it once, with no note', async ({
      env
    }) => {
      test.setTimeout(180_000)
      const codex = localKind('codex')
      codex.install(env)
      seedSettings(env, { hintsOff: true })
      const { app, page } = await launchBooted(env)
      const slowPs = path.join(env.fakeBin, 'ps')
      try {
        await codex.start(page, env)
        const open = await theOneOpenSession(page)
        fs.writeFileSync(slowPs, `#!/bin/sh\nsleep ${STOPS_SLOWLY_S}\nexec /bin/ps "$@"\n`, {
          mode: 0o755
        })
        await closeItClickItsRowAtOnceAndSeeItOpenAgain(
          page,
          env,
          codex,
          open,
          withCmdW(app),
          async (row) => {
            await expect(
              page.locator('.terminals .empty', { hasText: 'Resuming session…' })
            ).toBeVisible({ timeout: SEEN_WELL_BEFORE_A_SLOW_STOP_ENDS_MS })
            expect(codex.launches(env)).toHaveLength(1)
            await row.click()
          }
        )
      } finally {
        fs.rmSync(slowPs, { force: true })
        await quitAndClose(app)
      }
    })
  })

  test.describe('A session on screen that ends by itself, or is closed for good, on every kind of session tab', () => {
    test.afterEach(({ env }) => killFakeRemote(env))
    const closeForGoodWithCmdW = async (
      app: ElectronApplication,
      page: Page,
      ws: string
    ): Promise<void> => {
      await sendShortcut(app, 'shortcut:close-session')
      const go = page
        .locator('.modal', { hasText: 'Close session for good?' })
        .getByRole('button', { name: 'Close for good' })
      await expect(go).toBeEnabled({ timeout: 30_000 })
      await go.click()
      await expect(wsRows(page, ws)).toHaveCount(0, { timeout: 60_000 })
    }
    const ENDINGS: {
      name: string
      end: (
        app: ElectronApplication,
        page: Page,
        ws: string,
        pid: number,
        env: E2EEnv
      ) => Promise<void>
    }[] = [
      {
        name: 'ends itself with /exit',
        end: async (_app, page, ws) => {
          await runIn(page, centerTerm(page), '/exit')
          await expect(wsRows(page, ws)).toHaveCount(0, { timeout: 90_000 })
        }
      },
      {
        name: 'is killed and then closed for good with ⌘W',
        end: async (app, page, ws, pid, env) => {
          const row = wsRows(page, ws).first()
          killSession(pid, env)
          await expect(row.locator('.ws-tab-sub')).toContainText(/killed|exited/, {
            timeout: 60_000
          })
          await expect(row).toHaveClass(/\bactive\b/)
          await closeForGoodWithCmdW(app, page, ws)
        }
      },
      {
        name: 'is closed for good with ⌘W while running',
        end: closeForGoodWithCmdW
      }
    ]
    for (const kind of EVERY_KIND_OF_TAB)
      for (const ending of ENDINGS)
        test(`a ${kind.name} session on screen that ${ending.name} selects the row of its workspace, not the other session still open`, async ({
          env
        }) => {
          test.setTimeout(300_000)
          kind.install(env)
          seedSettings(env, { hintsOff: true })
          const { app, page } = kind.remote ? await launchWithRemote(env) : await launchBooted(env)
          try {
            if (kind.remote) await addRemoteWorkspace(page, env)
            await kind.start(page, env)
            await expect.poll(() => kind.launches(env).length).toBe(1)
            const pid = kind.launches(env)[0].pid
            const onScreen = wsRows(page, kind.ws).first()
            await startSessionIn(page, 'ws-b')
            await switchToRow(page, onScreen)

            await ending.end(app, page, kind.ws, pid, env)

            await landsOnTheWorkspaceRow(page, kind.ws)
            await expect(wsRows(page, 'ws-b').first()).not.toHaveClass(/\bactive\b/)
          } finally {
            await quitAndClose(app)
          }
        })
  })

  test.describe('T-LIFE-09 on every other kind of session tab', () => {
    test.afterEach(({ env }) => killFakeRemote(env))
    for (const kind of EVERY_TAB_KIND_BUT_LOCAL_CLAUDE)
      for (const ending of ['quits', 'crashes'] as const) {
        test(`T-LIFE-09: a ${kindName(kind)} tab asleep when Koloft ${ending} is still asleep when it opens again, with no agent started for it, and clicking it wakes the same session in that one row, with no question about skipping permission asks, never answered`, async ({
          env
        }) => {
          test.setTimeout(300_000)
          kind.install(env)
          seedSettings(env, { hintsOff: true })
          env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
          env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
          const launch = (): Promise<{ app: ElectronApplication; page: Page }> =>
            kind.remote ? launchWithRemote(env) : launchBooted(env)
          const sleeperWs = kind.remote ? REMOTE_WS_NAME : 'ws-a'
          const sleeper = (page: Page): Locator => wsRows(page, sleeperWs).first()
          const other = (page: Page): Locator => wsRows(page, 'ws-b').first()
          let sessionId: string | undefined

          const first = await launch()
          try {
            const { page } = first
            if (kind.remote) await startRemoteTab(page, env, kind.backend)
            else await startLocalTab(page, kind.backend)
            await expect.poll(() => liveSessionIn(page, sleeper(page))).toBeTruthy()
            sessionId = await liveSessionIn(page, sleeper(page))
            await startSessionIn(page, 'ws-b')
            await expect(other(page)).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 30_000 })
            await other(page).click()
            await expect
              .poll(() => openTabsOnDisk(env), { timeout: 60_000 })
              .toMatchObject({
                tabs: expect.arrayContaining([
                  expect.objectContaining({ sessionId, kind: kind.backend, asleep: true })
                ])
              })
            await expect(sleeper(page)).toHaveClass(/\bst-idle\b/)
            if (ending === 'crashes') process.kill(first.app.process().pid!, 'SIGKILL')
            else await quitAndClose(first.app)
          } finally {
            await first.app.close().catch(() => {})
          }

          seedSettings(env, { skipPermissionsAgreed: false })
          env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(NO_SLEEP_DURING_THE_CHECKS_MS)
          const second = await launch()
          try {
            const { page } = second
            await expect(other(page)).toHaveClass(/\bactive\b/, { timeout: 30_000 })
            await expect(other(page)).toHaveClass(/\bst-(working|waiting|idle)\b/, {
              timeout: 30_000
            })
            await expect(sleeper(page)).toHaveClass(/\bst-idle\b/, { timeout: 30_000 })
            const otherTab = await other(page).getAttribute('data-tab-id')
            await page.waitForTimeout(ROOM_FOR_AN_AGENT_STARTED_HERE_OR_OVER_SSH_TO_SHOW_MS)
            await expect(sleeper(page)).toHaveClass(/\bst-idle\b/)
            await expect(sleeper(page)).not.toHaveClass(/\b(active|cold)\b/)
            expect(await aliveTabs(page)).toEqual([otherTab])

            await sleeper(page).click()
            await expect
              .poll(() => liveSessionIn(page, sleeper(page)), { timeout: 90_000 })
              .toBe(sessionId)
            await expect(sleeper(page)).toHaveClass(/\bactive\b/)
            await expect(sleeper(page)).toHaveClass(/\bst-(working|waiting|idle)\b/, {
              timeout: 60_000
            })
            await expect(wsRows(page, sleeperWs)).toHaveCount(1)
            expect(await aliveTabs(page)).toHaveLength(2)
          } finally {
            await quitAndClose(second.app)
          }
        })
      }
  })

  for (const ending of ['quits', 'crashes'] as const) {
    test(`a session still resuming when Koloft ${ending} — not yet bound — comes back running when Koloft opens again`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      const app1 = await launchApp(env)
      let first: ClaudeCall
      try {
        const page1 = await app1.firstWindow()
        await page1.waitForLoadState('domcontentloaded')
        await startSession(page1, env)
        ;[first] = await waitForCalls(env, 1)
        const row = page1.locator('.ws .ws-tab', { hasText: FAKE_SESSION_TITLE })
        await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
        await openMenu(page1, row)
        await page1.locator('.menu .mi', { hasText: /^Close$/ }).click()
        await expect(row).toHaveClass(/\bcold\b/)
        fs.writeFileSync(env.claudeDelayFile, String(BIND_LATER_THAN_THE_QUIT_MS))
        await row.click()
        await waitForCalls(env, 2)
        await expect.poll(() => JSON.stringify(openTabsOnDisk(env))).toContain(first.sessionId)
        if (ending === 'crashes') process.kill(app1.process().pid!, 'SIGKILL')
        else await quitAndClose(app1)
      } finally {
        await app1.close().catch(() => {})
      }

      fs.rmSync(env.claudeDelayFile, { force: true })
      const app2 = await launchApp(env)
      try {
        const page2 = await app2.firstWindow()
        await page2.waitForLoadState('domcontentloaded')
        const launches = ending === 'crashes' ? 2 : 3
        const calls = await waitForCalls(env, launches)
        expect(resumedId(calls[launches - 1])).toBe(first!.sessionId)
        const row = page2.locator('.ws .ws-tab', { hasText: FAKE_SESSION_TITLE })
        await expect(row).toHaveClass(/\bst-(working|waiting|idle)\b/, { timeout: 30_000 })
        await expect(row).toHaveClass(/\bactive\b/)
        await expect
          .poll(() => liveSessionIn(page2, row), { timeout: 30_000 })
          .toBe(first!.sessionId)
        expect(readCalls(env)).toHaveLength(launches)
      } finally {
        await app2.close().catch(() => {})
      }
    })
  }

  test('Keep running: a marked session starts again by itself when Koloft reopens even though its tab was closed — same id, shown resuming, nothing selected — and an unmarked closed one stays cold', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const app1 = await launchApp(env)
    let resident: string
    try {
      const page1 = await app1.firstWindow()
      await page1.waitForLoadState('domcontentloaded')
      await startSession(page1, env, { title: 'Resident session' })
      await startSession(page1, env, { title: 'Plain session', wsName: 'ws-b' })
      const [first] = await waitForCalls(env, 2)
      resident = first.sessionId
      const residentRow = page1.locator('.ws .ws-tab', { hasText: 'Resident session' })
      await expect(residentRow).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      await expect(page1.locator('.ws .ws-tab', { hasText: 'Plain session' })).toHaveClass(
        /\bst-waiting\b/,
        { timeout: 30_000 }
      )

      await openMenu(page1, residentRow)
      await page1.locator('.menu .mi', { hasText: 'Keep running' }).click()
      await expect(residentRow.locator('.ws-tab-resident')).toBeVisible()
      await expect.poll(() => layoutOnDisk(env).resident).toEqual([resident])
      for (const title of ['Resident session', 'Plain session']) {
        await openMenu(page1, page1.locator('.ws .ws-tab', { hasText: title }))
        await page1.locator('.menu .mi', { hasText: /^Close$/ }).click()
        await expect(page1.locator('.ws .ws-tab', { hasText: title })).toHaveClass(/\bcold\b/)
      }
    } finally {
      await app1.close()
    }

    fs.writeFileSync(env.claudeDelayFile, '3000')
    const app2 = await launchApp(env)
    try {
      const page2 = await app2.firstWindow()
      await page2.waitForLoadState('domcontentloaded')
      const residentRow = page2.locator('.ws .ws-tab', { hasText: 'Resident session' })
      await expect(residentRow).toHaveClass(/\bst-pending\b/, { timeout: 30_000 })
      const calls = await waitForCalls(env, 3)
      expect(resumedId(calls[2])).toBe(resident)

      await expect(residentRow).toHaveClass(/\bst-(working|waiting|idle)\b/, { timeout: 30_000 })
      await expect(page2.locator('.ws .ws-tab.active')).toHaveCount(0)
      await expect(page2.locator('.ws .ws-tab', { hasText: 'Plain session' })).toHaveClass(
        /\bcold\b/
      )
      await page2.waitForTimeout(ROOM_FOR_A_RESPAWN_MS)
      expect(readCalls(env)).toHaveLength(3)
    } finally {
      await app2.close().catch(() => {})
    }
  })

  test('Keep running never resumes unattended a session whose worktree needs a person: the row stays cold, a toast names it, and no claude starts', async ({
    env
  }) => {
    test.setTimeout(120_000)
    gitInit(env.workspaces.a)
    const id = seedJsonl(env, env.workspaces.a, {
      summary: 'Gone-worktree resident session',
      cwd: env.workspaces.a,
      worktreeState: {
        worktreeName: 'deleted',
        worktreePath: path.join(env.workspaces.a, '.claude', 'worktrees', 'deleted'),
        originalCwd: env.workspaces.a
      }
    })
    const layoutFile = path.join(env.userData, 'layout.json')
    fs.writeFileSync(layoutFile, JSON.stringify({ ...layoutOnDisk(env), resident: [id] }))

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await expect(
        page.locator('.toast-msg', { hasText: /“Gone-worktree resident session” needs you/ })
      ).toBeVisible({ timeout: 30_000 })
      const row = page.locator('.ws .ws-tab', { hasText: 'Gone-worktree resident session' })
      await expect(row).toHaveClass(/\bcold\b/)
      await expect(row.locator('.ws-tab-resident')).toBeVisible()
      await expect(page.locator('.modal')).toHaveCount(0)
      await page.waitForTimeout(ROOM_FOR_A_RESPAWN_MS)
      expect(readCalls(env)).toHaveLength(0)
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('T-LIFE-10: a bound session that never reports a run-state shows the st-idle bar', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(120_000)
    fs.writeFileSync(env.claudeNoStatusFile, '')
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')

    const row = page.locator('.ws .ws-tab')
    await expect(row).toHaveCount(1, { timeout: 40_000 })
    await expect(row).toHaveClass(/\bst-idle\b/)
    await page.waitForTimeout(ROOM_FOR_A_LATER_TRANSITION_MS)
    await expect(row).toHaveClass(/\bst-idle\b/)
    await expect(
      page.locator('.ws .ws-tab.st-working, .ws-tab.st-waiting, .ws-tab.st-approval')
    ).toHaveCount(0)
    await snap(page, 'T-LIFE-10')
  })

  test("T-LIFE-11: right-click menus carry exactly the per-kind sets, with the A2 negatives, and a running row's Close leaves it cold in place", async ({
    env
  }) => {
    test.setTimeout(180_000)
    seedJsonl(env, env.workspaces.b, { summary: 'Cold menu session' })

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await startSession(page, env, { title: 'Running menu session' })
      const coldRow = page.locator('.ws .ws-tab', { hasText: 'Cold menu session' })
      await expect(coldRow).toBeVisible({ timeout: 20_000 })

      const noForbidden = (items: string[]): void => {
        for (const t of items) {
          expect(t).not.toMatch(/rename/i)
          expect(t).not.toMatch(/account|@/i)
          expect(t).not.toMatch(/worktree/i)
        }
      }

      await openMenu(page, page.locator('.ws .ws-tab', { hasText: 'Running menu session' }))
      const running = await menuItemTexts(page)
      expect(running).toEqual(['Reveal in Finder', 'Copy session ID', 'Keep running', 'Close'])
      noForbidden(running)
      await closeMenu(page)

      const coldMenu = await openMenu(page, coldRow)
      expect((await coldMenu.locator('.mi.head').textContent())?.trim()).toMatch(/^\d+[smhd] ago$/)
      const cold = await menuItemTexts(page)
      expect(cold).toEqual([
        'Resume↩',
        'Reveal in Finder',
        'Copy session ID',
        'Keep running',
        'Remove from list'
      ])
      for (const t of cold) expect(t).not.toMatch(/close|delete/i)
      noForbidden(cold)
      await snap(page, 'T-LIFE-11')
      await closeMenu(page)

      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      const ws = await menuItemTexts(page)
      expect(ws).toEqual([
        'New session⌘N',
        'Restore session…',
        'Session defaults…',
        'Scheduled jobs…',
        'Remove workspace'
      ])
      noForbidden(ws)
      await closeMenu(page)

      const [session] = await waitForCalls(env, 1)
      const runningRow = page.locator('.ws .ws-tab', { hasText: 'Running menu session' })
      await openMenu(page, runningRow)
      await page.locator('.menu .mi', { hasText: /^Close$/ }).click()
      await expect(runningRow).toHaveClass(/\bcold\b/, { timeout: 20_000 })
      await expect.poll(() => processAlive(session.pid), { timeout: 15_000 }).toBe(false)
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('a double-click on Close in a working row’s menu leaves "Close running session?" up with Cancel focused, even when the second click lands on Cancel or Close; a separate click outside cancels it, and the session works on', async ({
    page,
    env
  }) => {
    test.setTimeout(180_000)
    const BUSY_LONGER_THAN_THIS_CASE_MS = 600_000
    fs.writeFileSync(
      path.join(env.home, 'fake-claude-busy-ms'),
      String(BUSY_LONGER_THAN_THIS_CASE_MS)
    )
    await startSession(page, env)
    await waitStartupTurnOver(page, 'ws-a')
    const [session] = await waitForCalls(env, 1)
    await runIn(page, centerTerm(page), '/busy')
    const row = wsRows(page, 'ws-a')
    await expect(row).toHaveClass(/\bst-working\b/, { timeout: 30_000 })

    const question = page.locator('.modal', { hasText: 'Close running session?' })
    const button = (name: string): Locator => question.getByRole('button', { name, exact: true })
    const firstClickAsks = async (): Promise<void> => {
      await openMenu(page, row)
      await page.locator('.menu .mi', { hasText: /^Close$/ }).click()
      await expect(question).toBeVisible()
    }
    const secondClickAnswersNothing = async (): Promise<void> => {
      await page.mouse.down({ clickCount: 2 })
      await page.mouse.up({ clickCount: 2 })
      await page.waitForTimeout(ROOM_FOR_A_CLICK_TO_ANSWER_A_QUESTION_MS)
      await expect(question).toBeVisible()
      await expect(button('Cancel')).toBeFocused()
    }

    await firstClickAsks()
    await secondClickAnswersNothing()
    await page.mouse.down()
    await page.mouse.up()
    await expect(question).toHaveCount(0)
    await page.mouse.move(0, 0)

    for (const name of ['Cancel', 'Close']) {
      await firstClickAsks()
      await button(name).hover()
      await secondClickAnswersNothing()
      await page.locator('.modal-backdrop').click({ position: { x: 5, y: 5 } })
      await expect(question).toHaveCount(0)
    }

    expect(processAlive(session.pid)).toBe(true)
    await expect(row).toHaveClass(/\bst-working\b/)
  })

  test('T-LIFE-14 / WB-T15: Remove from list drops the cold row and its registry entry with its tabs (which survived going cold), never the jsonl', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(180_000)
    await startSession(page, env, { title: 'Remove me' })
    const [call] = await waitForCalls(env, 1)
    const row = page.locator('.ws .ws-tab', { hasText: 'Remove me' })

    await runIn(page, centerTerm(page), '/open http://127.0.0.1:1/removed')
    await expect
      .poll(() => persistedTabsOnDisk(env, call.sessionId).length, { timeout: 30_000 })
      .toBe(1)

    killSession(call.pid, env)
    await expect(row).toHaveClass(/\bcold\b/, { timeout: 40_000 })
    await closeKeptTab(page, row)
    expect(persistedTabsOnDisk(env, call.sessionId)).toHaveLength(1)

    await openMenu(page, row)
    await page.locator('.menu .mi', { hasText: 'Remove from list' }).click()
    await expect(row).toHaveCount(0, { timeout: 20_000 })

    await expect
      .poll(() => sessionWorkbenchOnDisk(env, call.sessionId), { timeout: 10_000 })
      .toBeNull()
    const slugDir = path.join(env.home, '.claude', 'projects')
    const jsonl = fs
      .readdirSync(slugDir, { recursive: true })
      .map(String)
      .find((p) => p.endsWith(call.sessionId + '.jsonl'))
    expect(jsonl).toBeTruthy()
    await snap(page, 'T-LIFE-14')
  })
})
