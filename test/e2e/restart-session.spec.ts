import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import {
  test,
  expect,
  everyDialogAndToastFromNowOn,
  launchApp,
  quitAndClose,
  runInTerminal,
  triggerRestart
} from './helpers/app'
import {
  agySessionCalls,
  E2E_CLAUDE_ACCOUNT,
  installAgy,
  seedSettings,
  trustInAgy,
  writeClaudeWrapper,
  type E2EEnv
} from './helpers/env'
import {
  centerTerm,
  chooseBackend,
  closeActiveTab,
  ENDED_ROW_NOTE,
  endedBar,
  gitCommitAll,
  gitInit,
  gitRepoWithAnIncludedEnv,
  gitWorktreeAdd,
  INCLUDED_ENV,
  killSession,
  newSessionInWith,
  openMenu,
  openWorktreeSession,
  processAlive,
  readCalls,
  resumedId,
  runIn,
  setNextSessionTitle,
  startSessionIn,
  termIds,
  waitBooted,
  waitForCalls,
  wsMenuTexts,
  wsRows,
  type AgentName,
  type ClaudeCall
} from './helpers/p1'
import {
  addRemoteWorkspace,
  agyReady,
  breakLinkOnCallsNaming,
  healConnection,
  killFakeRemote,
  launchWithRemote,
  REMOTE_WS_NAME,
  remoteCommandText,
  remoteDir,
  sshCalls
} from './helpers/remote'
import { EVERY_TAB_KIND_BUT_LOCAL_CLAUDE, kindName, type TabKind } from './helpers/remoteTab'
import { theOpenTabAsKoloftSavedIt } from './helpers/restartTabs'
import {
  turnOffItsOnlyAccountRestartAndSeeWhy,
  untilTheActiveTabsTranscriptIsWritten
} from './helpers/restartNoAccount'
import { EVERY_KIND_OF_TAB, aliveSessions } from './helpers/sessionKinds'
import { WORKBENCH, showBrowse } from './helpers/workbench'
import { barePath } from '../../src/shared/remoteKey'
import { BACKEND_LABEL } from '../../src/shared/sessionBackend'

const SESSION_TITLE = 'Fake session: project notes'
const FAKE_CLAUDE_READLINE_ATTACH_MS = 1500
const SECOND_RESTART_WOULD_LAND_WITHIN_MS = 8000
const UNBOUND_WINDOW_OUTLASTS_ASSERTIONS_MS = 20_000
const SHIM_REGISTRATION_SETTLE_MS = 2000
const OLD_PTY_REVERT_CAN_TRAIL_RELAUNCH_MS = 5000
const TITLE_SAMPLE_INTERVAL_MS = 150
// PLATFORM§59
const CLAUDE_FOUND_NO_PROGRAM = 'Claude stopped with an error (exit code 66)'
const RESTART_COOLDOWN_OUTLASTED_MS = 1500
const CLICKS_MANY_TIMES_WITHIN_ONE_RESTART_MS = 30

function hasMalformedResume(calls: ClaudeCall[]): boolean {
  return calls.some((c) => {
    const i = c.argv.indexOf('--resume')
    if (i < 0) return false
    const id = c.argv[i + 1]
    return !id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  })
}

interface MenuEntry {
  top: string
  id: string
  label: string
  role: string
  accelerator: string
}

async function menuEntries(app: ElectronApplication): Promise<MenuEntry[]> {
  return app.evaluate(({ Menu }) => {
    const out: { top: string; id: string; label: string; role: string; accelerator: string }[] = []
    const menu = Menu.getApplicationMenu()
    if (!menu) return out
    for (const top of menu.items) {
      const stack = top.submenu ? [...top.submenu.items] : []
      while (stack.length) {
        const item = stack.shift()!
        out.push({
          top: top.label ?? '',
          id: item.id ?? '',
          label: item.label ?? '',
          role: String(item.role ?? ''),
          accelerator: String(item.accelerator ?? '')
        })
        if (item.submenu) stack.unshift(...item.submenu.items)
      }
    }
    return out
  })
}

function normalizeAccelerator(accel: string): string {
  return accel
    .toLowerCase()
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
    .sort()
    .join('+')
}

// PLATFORM§6
async function waitForShortcutsReady(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      (window as unknown as { __koloftShortcutsReady?: boolean }).__koloftShortcutsReady === true,
    undefined,
    { timeout: 20_000 }
  )
}

async function countConfirmationsInsteadOfShowingThem(
  app: ElectronApplication,
  page: Page
): Promise<void> {
  await app.evaluate(({ dialog }) => {
    const g = globalThis as unknown as { __koloftDialogCount?: number }
    g.__koloftDialogCount = 0
    const d = dialog as unknown as Record<string, unknown>
    d.showMessageBox = (): Promise<{ response: number }> => {
      g.__koloftDialogCount = (g.__koloftDialogCount ?? 0) + 1
      return Promise.resolve({ response: 0 })
    }
    d.showMessageBoxSync = (): number => {
      g.__koloftDialogCount = (g.__koloftDialogCount ?? 0) + 1
      return 0
    }
  })
  await page.evaluate(() => {
    const w = window as unknown as { __koloftConfirmCount?: number }
    w.__koloftConfirmCount = 0
    window.confirm = (): boolean => {
      w.__koloftConfirmCount = (w.__koloftConfirmCount ?? 0) + 1
      return true
    }
  })
}

async function launch(env: E2EEnv): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await launchApp(env)
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

async function startClaudeTab(
  page: Page,
  env: E2EEnv,
  opts: { wsName?: string; title?: string } = {}
): Promise<void> {
  const title = opts.title ?? SESSION_TITLE
  if (opts.title) setNextSessionTitle(env, opts.title)
  await waitBooted(page)
  await startSessionIn(page, opts.wsName ?? 'ws-a')
  await expect(page.locator('.ws-tab-title', { hasText: title })).toBeVisible({ timeout: 40_000 })
}

function gitRepoIgnoringNotes(dir: string): string {
  fs.mkdirSync(dir, { recursive: true })
  gitInit(dir)
  fs.writeFileSync(path.join(dir, '.gitignore'), 'NOTES.md\n')
  gitCommitAll(dir)
  return dir
}

function gitRepoWhoseWorktreesGetAnEnv(dir: string): string {
  fs.mkdirSync(dir, { recursive: true })
  gitRepoWithAnIncludedEnv(dir)
  return dir
}

async function startWorktreeSession(
  page: Page,
  env: E2EEnv,
  name: string
): Promise<{ row: Locator; first: ClaudeCall; wtDir: string }> {
  await waitBooted(page)
  const dlg = await openWorktreeSession(page, 'ws-a')
  await dlg.getByRole('textbox').click()
  await page.keyboard.type(name)
  await page.keyboard.press('Enter')
  await expect(dlg).toHaveCount(0)
  const row = page.locator('.ws .ws-tab', { hasText: SESSION_TITLE })
  await expect(row).toHaveClass(/st-waiting|st-idle/, { timeout: 60_000 })
  const [first] = await waitForCalls(env, 1)
  return { row, first, wtDir: path.join(env.workspaces.a, '.claude', 'worktrees', name) }
}

const REBUILD_REFUSED_WITHIN_MS = 60_000
const KOLOFT_FOUND_IT_LOCKED = /^The missing worktree is locked; unlock it before rebuilding$/
const WHY_A_LOCKED_WORKTREE_IS_NOT_REBUILT: Record<TabKind['backend'], RegExp> = {
  claude: /^fatal: '.*\/locked' is a missing but locked worktree/,
  codex: KOLOFT_FOUND_IT_LOCKED,
  agy: KOLOFT_FOUND_IT_LOCKED
}
const RESUME_IN_MAIN_VIAS = ['the restart', 'its row, after cancelling the restart'] as const

async function lockAndDeleteTheWorktreeThenResumeInMain(
  app: ElectronApplication,
  page: Page,
  backend: TabKind['backend'],
  repo: string,
  wtDir: string,
  row: Locator,
  via: (typeof RESUME_IN_MAIN_VIAS)[number]
): Promise<void> {
  execFileSync('git', ['-C', repo, 'worktree', 'lock', wtDir])
  fs.rmSync(wtDir, { recursive: true, force: true })
  await triggerRestart(app)
  const escape = page.locator('.modal.lifecycle-modal')
  const escapeShows = async (): Promise<void> => {
    await expect(escape.locator('.modal-header')).toHaveText('Could not rebuild the worktree', {
      timeout: REBUILD_REFUSED_WITHIN_MS
    })
    await expect(escape.locator('.ev-row .ev-text')).toHaveText(
      WHY_A_LOCKED_WORKTREE_IS_NOT_REBUILT[backend]
    )
  }
  await escapeShows()
  if (via === 'its row, after cancelling the restart') {
    await escape.getByRole('button', { name: 'Cancel' }).click()
    await expect(escape).toHaveCount(0)
    await expect(row).toHaveClass(/\bcold\b/, { timeout: REBUILD_REFUSED_WITHIN_MS })
    await row.click()
    await escapeShows()
  }
  await escape.getByRole('button', { name: 'Resume in main without isolation' }).click()
}

const LOCAL_CLAUDE: TabKind = { backend: 'claude', remote: false, install: () => {} }

type DotGitFile = 'gone' | 'gone though git still lists the worktree' | 'leading nowhere'

async function closeAndLeaveItsWorktreeHalfMade(
  app: ElectronApplication,
  page: Page,
  row: Locator,
  wtDir: string,
  dotGitFile: DotGitFile
): Promise<void> {
  commitThenWorkOnInItsWorktree(wtDir)
  await closeItsTab(app, page, row)
  leaveItsWorktreeHalfMade(wtDir, dotGitFile)
}

function commitThenWorkOnInItsWorktree(wtDir: string): void {
  const inTree = (name: string): string => path.join(wtDir, name)
  fs.writeFileSync(inTree('edited.txt'), 'as committed\n')
  fs.writeFileSync(inTree('missing.txt'), 'committed on the branch\n')
  gitCommitAll(wtDir)
  fs.writeFileSync(inTree('edited.txt'), 'edited since\n')
  fs.writeFileSync(inTree('new.txt'), 'written since\n')
}

async function closeItsTab(app: ElectronApplication, page: Page, row: Locator): Promise<void> {
  await closeActiveTab(app, page)
  await expect(row).toHaveClass(/\bcold\b/, { timeout: 90_000 })
}

function leaveItsWorktreeHalfMade(wtDir: string, dotGitFile: DotGitFile): void {
  const registration = gitSays(wtDir, 'rev-parse', '--absolute-git-dir')
  if (dotGitFile !== 'gone though git still lists the worktree')
    fs.rmSync(registration, { recursive: true })
  if (dotGitFile !== 'leading nowhere') fs.rmSync(path.join(wtDir, '.git'))
  fs.rmSync(path.join(wtDir, 'missing.txt'))
  fs.rmSync(path.join(wtDir, '.env'), { force: true })
}

function expectTheUncommittedWorkIsThere(wtDir: string): void {
  expect(fs.readFileSync(path.join(wtDir, 'edited.txt'), 'utf8')).toBe('edited since\n')
  expect(fs.readFileSync(path.join(wtDir, 'new.txt'), 'utf8')).toBe('written since\n')
}

function expectARealWorktreeWithItsWorkKept(wtDir: string): void {
  expect(gitSays(wtDir, 'rev-parse', '--show-toplevel')).toBe(fs.realpathSync(wtDir))
  expect(gitSays(wtDir, 'branch', '--show-current')).toBe(`worktree-${path.basename(wtDir)}`)
  expect(fs.readFileSync(path.join(wtDir, 'missing.txt'), 'utf8')).toBe('committed on the branch\n')
  expect(fs.readFileSync(path.join(wtDir, '.env'), 'utf8')).toBe(INCLUDED_ENV)
  expectTheUncommittedWorkIsThere(wtDir)
  expect(fs.readdirSync(path.dirname(wtDir))).toEqual([path.basename(wtDir)])
}

async function clickUntilItRuns(page: Page, row: Locator, sessionId: string): Promise<void> {
  await row.click()
  await expect
    .poll(async () => (await liveSessionInTheRows(page, row))?.sessionId, { timeout: 90_000 })
    .toBe(sessionId)
  await expect(row).toHaveClass(/\bst-(working|waiting|idle)\b/, { timeout: 60_000 })
}

async function clickUntilItRunsOrSaysWhyNot(page: Page, row: Locator): Promise<'runs' | 'not'> {
  const refusal = page.locator('.modal.lifecycle-modal')
  const toast = page.locator('.toast-msg')
  await expect(toast).toHaveCount(0)
  await row.click()
  let ended: 'runs' | 'not' | undefined
  await expect
    .poll(
      async () => {
        if (await liveSessionInTheRows(page, row)) ended = 'runs'
        else if ((await refusal.count()) + (await toast.count())) ended = 'not'
        return ended
      },
      { timeout: 90_000 }
    )
    .toBeDefined()
  if (await refusal.count()) {
    await refusal.getByRole('button', { name: 'Cancel' }).click()
    await expect(refusal).toHaveCount(0)
  }
  await expect(row).toHaveClass(ended === 'runs' ? /\bst-(working|waiting|idle)\b/ : /\bcold\b/, {
    timeout: 60_000
  })
  return ended!
}

function sshCallsNamingItBeforeATabOpened(env: E2EEnv, after: number, text: string): number {
  const calls = sshCalls(env)
    .slice(after)
    .filter((c) => c.phase === 'start')
  const opened = calls.findIndex((c) => c.argv.includes('-tt'))
  return calls
    .slice(0, opened < 0 ? undefined : opened)
    .filter((c) => remoteCommandText(c.argv).includes(text)).length
}

const CALLS_IN_A_ROW_THAT_FAIL = 3

function gitSays(dir: string, ...args: string[]): string {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trimEnd()
}

async function liveSessionInTheRows(
  page: Page,
  rows: Locator
): Promise<{ sessionId: string; folder: string } | undefined> {
  const tabIds = await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-tab-id')))
  const all = await page.evaluate(() => window.api.sessions.list())
  const s = all.find((x) => tabIds.includes(x.tabId) && x.alive && x.sessionId)
  if (!s) return undefined
  const dir = barePath(s.cwd)
  return { sessionId: s.sessionId, folder: fs.existsSync(dir) ? fs.realpathSync(dir) : dir }
}

async function workspaceThatOffersWorktrees(
  page: Page,
  env: E2EEnv,
  remote: boolean
): Promise<string> {
  const wsName = remote ? REMOTE_WS_NAME : 'ws-a'
  await waitBooted(page)
  if (remote) {
    await addRemoteWorkspace(page, env)
    await expect
      .poll(async () => (await wsMenuTexts(page, wsName)).join(' | '), { timeout: 60_000 })
      .toContain('New worktree session')
  }
  return wsName
}

async function startRemoteClaudeInAWorktreeKoloftHasNoRecordOf(
  page: Page,
  env: E2EEnv,
  repo: string,
  name: string
): Promise<{ row: Locator; sessionId: string; wtDir: string }> {
  const wtDir = gitWorktreeAdd(repo, name)
  const wsName = await workspaceThatOffersWorktrees(page, env, true)
  const dlg = await openWorktreeSession(page, wsName)
  const alreadyThere = dlg.locator('.cb-row', {
    has: page.locator('.wt-name', { hasText: name })
  })
  await expect(alreadyThere).toHaveCount(1, { timeout: 20_000 })
  await alreadyThere.click()
  await expect(dlg).toHaveCount(0)
  const row = wsRows(page, wsName)
  await expect(row).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 120_000 })
  return { row, sessionId: await untilTheActiveTabsTranscriptIsWritten(page), wtDir }
}

async function sessionsToldToTheWindowFromNowOn(
  page: Page
): Promise<() => Promise<string[] | undefined>> {
  await page.evaluate(() => {
    const w = window as unknown as { __sessionsToldLast?: string[] }
    window.api.sessions.onUpdate((told) => {
      w.__sessionsToldLast = told.map((s) => s.tabId)
    })
  })
  return () =>
    page.evaluate(() => (window as unknown as { __sessionsToldLast?: string[] }).__sessionsToldLast)
}

const SAVED_SESSIONS_FILE = { codex: 'sessions.json', agy: 'agy-sessions.json' }

function forgetTheWorktreeRecordWhileAppDown(
  env: E2EEnv,
  backend: keyof typeof SAVED_SESSIONS_FILE
): void {
  const file = path.join(env.userData, SAVED_SESSIONS_FILE[backend])
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  expect(Object.keys(saved.resources)).toHaveLength(1)
  saved.resources = {}
  for (const member of Object.values<{ worktreeResourceId?: string }>(saved.members))
    delete member.worktreeResourceId
  fs.writeFileSync(file, JSON.stringify(saved))
}

async function startWorktreeTabWithATranscript(
  page: Page,
  env: E2EEnv,
  kind: TabKind,
  repo: string,
  name: string
): Promise<{ row: Locator; sessionId: string; wtDir: string }> {
  const wsName = await workspaceThatOffersWorktrees(page, env, kind.remote)
  const dlg = await openWorktreeSession(page, wsName)
  await dlg.locator('input').fill(name)
  const row = wsRows(page, wsName)
  if (kind.backend === 'claude') {
    await chooseBackend(page, 'default')
    await expect(row).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 60_000 })
  } else {
    await chooseBackend(page, BACKEND_LABEL[kind.backend] as AgentName)
    if (kind.backend === 'agy') await agyReady(page)
    else await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
    await runIn(page, centerTerm(page), 'one turn')
    await expect(row.locator('.ws-tab-unread')).toHaveCount(1, { timeout: 60_000 })
  }
  const sessionId = await untilTheActiveTabsTranscriptIsWritten(page)
  const wtDir = path.join(repo, '.claude', 'worktrees', name)
  expect(fs.existsSync(wtDir)).toBe(true)
  return { row, sessionId, wtDir }
}

async function backAfterRelaunch(page: Page, title: string): Promise<void> {
  await expect(page.locator('.ws .ws-tab', { hasText: title })).toHaveClass(
    /\bst-(working|waiting|idle)\b/,
    { timeout: 40_000 }
  )
}

function transcriptPath(env: E2EEnv, workspace: string, sessionId: string): string {
  const encoded = workspace.replace(/[^a-zA-Z0-9]/g, '-')
  return path.join(env.home, '.claude', 'projects', encoded, `${sessionId}.jsonl`)
}

function fileSize(file: string): number {
  try {
    return fs.statSync(file).size
  } catch {
    return 0
  }
}

function describeTranscriptMiss(transcript: string): string {
  const projects = path.dirname(path.dirname(transcript))
  const listing: string[] = []
  try {
    for (const entry of fs.readdirSync(projects)) {
      const full = path.join(projects, entry)
      const files = fs.statSync(full).isDirectory() ? fs.readdirSync(full) : []
      listing.push(`  ${entry}/ -> ${files.join(', ') || '(empty)'}`)
    }
  } catch (err) {
    listing.push(`  <cannot read ${projects}: ${String(err)}>`)
  }
  return (
    `expected transcript: ${transcript}\n` +
    `actual projects dir:\n${listing.join('\n') || '  (no project dirs)'}`
  )
}

async function withTranscriptDiagnostics<T>(transcript: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    throw new Error(`${describeTranscriptMiss(transcript)}\n\n${(err as Error).message}`)
  }
}

async function transcriptBaseline(transcript: string): Promise<number> {
  await withTranscriptDiagnostics(transcript, async () => {
    let previous = -1
    await expect
      .poll(
        () => {
          const size = fileSize(transcript)
          const settled = size > 0 && size === previous
          previous = size
          return settled
        },
        { timeout: 30_000, intervals: [400] }
      )
      .toBe(true)
  })
  return fileSize(transcript)
}

async function waitUntilTranscriptIsOnDiskSoRestartIsNotANoOp(transcript: string): Promise<void> {
  await transcriptBaseline(transcript)
}

async function waitForResumedTurn(
  page: Page,
  transcript: string,
  sizeBefore: number
): Promise<void> {
  await withTranscriptDiagnostics(transcript, () =>
    expect.poll(() => fileSize(transcript), { timeout: 30_000 }).toBeGreaterThan(sizeBefore)
  )
  await page.waitForTimeout(FAKE_CLAUDE_READLINE_ATTACH_MS)
}

test.describe('Restart Session (⇧⌘R / File ▸ Restart Session): a resumable tab relaunches `--resume <same id>` in place, anything else is a silent no-op', () => {
  test.describe('menu structure', () => {
    test('T1: File carries Restart Session (id restart-session, ⇧⌘R)', async ({ app }) => {
      await app.firstWindow()
      const entries = await menuEntries(app)
      const item = entries.find((e) => e.id === 'restart-session')

      expect(item, 'no menu item with id "restart-session"').toBeDefined()
      expect(item!.label).toBe('Restart Session')
      expect(item!.top).toBe('File')
      expect(normalizeAccelerator(item!.accelerator)).toBe(
        normalizeAccelerator('Shift+CmdOrCtrl+R')
      )
    })

    test('T2: Force Reload gave up ⇧⌘R, Reload stayed', async ({ app }) => {
      await app.firstWindow()
      const entries = await menuEntries(app)
      const view = entries.filter((e) => e.top === 'View')
      expect(view.length).toBeGreaterThan(0)

      expect(view.filter((e) => e.role.toLowerCase() === 'forcereload')).toEqual([])
      expect(view.filter((e) => /force\s*reload/i.test(e.label))).toEqual([])
      const shiftCmdR = entries.filter(
        (e) => normalizeAccelerator(e.accelerator) === normalizeAccelerator('Shift+CmdOrCtrl+R')
      )
      expect(shiftCmdR.map((e) => e.id)).toEqual(['restart-session'])

      const reload = view.find(
        (e) => e.role.toLowerCase() === 'reload' || /^reload$/i.test(e.label)
      )
      expect(reload, 'View lost its Reload item').toBeDefined()
      if (reload!.accelerator) {
        expect(normalizeAccelerator(reload!.accelerator)).toBe(normalizeAccelerator('CmdOrCtrl+R'))
      }
    })
  })

  test.describe('the core restart flow', () => {
    test('T3: restart relaunches the SAME session in place and the new terminal works', async ({
      env
    }) => {
      test.setTimeout(240_000)
      const first = await launch(env)
      let sessionId = ''
      try {
        await startClaudeTab(first.page, env)
        const [initial] = await waitForCalls(env, 1)
        sessionId = initial.sessionId
        expect(sessionId).toMatch(/^[0-9a-f-]{36}$/)
      } finally {
        await first.app.close().catch(() => {})
      }

      const { app, page } = await launch(env)
      try {
        await backAfterRelaunch(page, SESSION_TITLE)
        const restored = await waitForCalls(env, 2)
        expect(resumedId(restored[1])).toBe(sessionId)

        const transcript = transcriptPath(env, env.workspaces.a, sessionId)
        const sizeBefore = await transcriptBaseline(transcript)
        const titlesBefore = await page.locator('.ws .ws-tab .ws-tab-title').allTextContents()
        await triggerRestart(app)

        const calls = await waitForCalls(env, 3)
        expect(calls).toHaveLength(3)
        expect(resumedId(calls[2])).toBe(sessionId)
        expect(calls[2].sessionId).toBe(sessionId)
        expect(calls[2].cwd).toBe(env.workspaces.a)

        await expect(page.locator('.ws .ws-tab')).toHaveCount(titlesBefore.length)
        expect(await page.locator('.ws .ws-tab .ws-tab-title').allTextContents()).toEqual(
          titlesBefore
        )

        await expect(page.locator('.ws .ws-tab', { hasText: SESSION_TITLE })).toHaveCount(1)

        await waitForResumedTurn(page, transcript, sizeBefore)
        await runIn(page, centerTerm(page), 'after-restart-marker')
        await expect(centerTerm(page)).toContainText('handled: after-restart-marker', {
          timeout: 20_000
        })
      } finally {
        await app.close().catch(() => {})
      }
    })

    test('T5: restarting a working session is immediate, with no confirmation, and settles back to waiting', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(150_000)
      await startClaudeTab(page, env)
      const [first] = await waitForCalls(env, 1)

      await runIn(page, centerTerm(page), '/busy')
      await expect(page.locator('.ws .ws-tab.st-working')).toBeVisible({ timeout: 20_000 })

      await countConfirmationsInsteadOfShowingThem(app, page)

      await triggerRestart(app)
      const calls = await waitForCalls(env, 2)
      expect(resumedId(calls[1])).toBe(first.sessionId)

      expect(
        await app.evaluate(
          () => (globalThis as { __koloftDialogCount?: number }).__koloftDialogCount ?? -1
        )
      ).toBe(0)
      expect(
        await page.evaluate(
          () => (window as unknown as { __koloftConfirmCount?: number }).__koloftConfirmCount ?? -1
        )
      ).toBe(0)

      await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 40_000 })
    })

    test('T6: the old claude process is dead after a restart', async ({ app, page, env }) => {
      test.setTimeout(150_000)
      await startClaudeTab(page, env)
      const [first] = await waitForCalls(env, 1)
      expect(processAlive(first.pid)).toBe(true)

      await triggerRestart(app)
      const calls = await waitForCalls(env, 2)
      expect(calls[1].pid).not.toBe(first.pid)

      await expect.poll(() => processAlive(first.pid), { timeout: 30_000 }).toBe(false)
      expect(processAlive(calls[1].pid)).toBe(true)
    })
  })

  test.describe('no-op boundaries', () => {
    test('T8: an unbound claude tab is a no-op until it binds, then restarts normally', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(180_000)
      fs.writeFileSync(env.claudeDelayFile, String(UNBOUND_WINDOW_OUTLASTS_ASSERTIONS_MS))
      await waitBooted(page)
      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi', { hasText: 'New session' }).click()

      const [first] = await waitForCalls(env, 1, 30_000)
      await page.waitForTimeout(SHIM_REGISTRATION_SETTLE_MS)
      await expect(page.locator('.ws-tab-title', { hasText: SESSION_TITLE })).toHaveCount(0)

      await triggerRestart(app, 2)
      await page.waitForTimeout(4000)
      expect(readCalls(env)).toHaveLength(1)
      expect(hasMalformedResume(readCalls(env))).toBe(false)
      await expect(page.locator('.ws .ws-tab')).toHaveCount(1)
      await expect(page.locator('.ws .ws-tab.st-pending')).toHaveCount(1)

      fs.rmSync(env.claudeDelayFile, { force: true })
      await expect(page.locator('.ws-tab-title', { hasText: SESSION_TITLE })).toBeVisible({
        timeout: 40_000
      })
      await triggerRestart(app)
      const calls = await waitForCalls(env, 2)
      expect(resumedId(calls[1])).toBe(first.sessionId)
      expect(hasMalformedResume(calls)).toBe(false)
    })

    test('T9: with no claude tab at all the trigger does nothing and nothing breaks', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(120_000)
      await expect(page.locator('.center')).toContainText('No running session', { timeout: 20_000 })
      await waitForShortcutsReady(page)

      await triggerRestart(app, 3)
      await page.waitForTimeout(3000)
      await expect(page.locator('.center')).toContainText('No running session')
      await expect(page.locator('.ws .ws-tab')).toHaveCount(0)
      expect(readCalls(env)).toHaveLength(0)

      await triggerRestart(app, 3)
      await page.waitForTimeout(3000)
      await expect(page.locator('.ws .ws-tab')).toHaveCount(0)
      expect(readCalls(env)).toHaveLength(0)
      await startClaudeTab(page, env)
      expect(readCalls(env)).toHaveLength(1)
    })
  })

  test.describe('concurrency and de-duplication', () => {
    test('T10: two rapid triggers restart the session exactly once', async ({ app, page, env }) => {
      test.setTimeout(150_000)
      await startClaudeTab(page, env)
      const [first] = await waitForCalls(env, 1)

      await triggerRestart(app, 2)
      const calls = await waitForCalls(env, 2)
      expect(resumedId(calls[1])).toBe(first.sessionId)

      await page.waitForTimeout(SECOND_RESTART_WOULD_LAND_WITHIN_MS)
      expect(readCalls(env)).toHaveLength(2)
      await expect(page.locator('.ws .ws-tab')).toHaveCount(1)
      await expect(page.locator('.ws .ws-tab', { hasText: SESSION_TITLE })).toHaveCount(1)

      await runInTerminal(page, 'double-press-marker')
      await expect(page.locator('.term-wrap:visible .xterm')).toContainText(
        'handled: double-press-marker',
        { timeout: 15_000 }
      )
      await expect(page.locator('.term-wrap:visible .xterm')).not.toContainText('fatal:')
    })

    for (const kind of EVERY_KIND_OF_TAB.filter((k) => !k.remote))
      test(`clicking the row of a ${kind.name} session started fresh, all the while it restarts, stays on its tab and starts one new agent, not two`, async ({
        env
      }) => {
        test.setTimeout(180_000)
        kind.install(env)
        seedSettings(env, { hintsOff: true })
        const { app, page } = await launch(env)
        try {
          await waitBooted(page)
          await kind.start(page, env)
          const sessionId = await untilTheActiveTabsTranscriptIsWritten(page)
          const [{ tabId: oldTab }] = await aliveSessions(page)
          const dialogsAndToasts = await everyDialogAndToastFromNowOn(page)

          const clicking = await page.evaluate(
            (every) =>
              window.setInterval(
                () => document.querySelector<HTMLElement>('.ws .ws-tab')?.click(),
                every
              ),
            CLICKS_MANY_TIMES_WITHIN_ONE_RESTART_MS
          )
          await triggerRestart(app)
          await expect
            .poll(
              async () => (await aliveSessions(page)).map((s) => [s.sessionId, s.tabId === oldTab]),
              { timeout: 60_000 }
            )
            .toEqual([[sessionId, false]])
          await page.evaluate((timer) => window.clearInterval(timer), clicking)
          await page.waitForTimeout(SECOND_RESTART_WOULD_LAND_WITHIN_MS)

          expect(kind.launches(env)).toHaveLength(2)
          expect(await aliveSessions(page)).toHaveLength(1)
          await expect(wsRows(page, kind.ws)).toHaveClass(/\bactive\b/)
          await expect(centerTerm(page)).toBeVisible()
          expect(await dialogsAndToasts()).toEqual([])
        } finally {
          await quitAndClose(app)
        }
      })

    test('T11: restarting one session leaves a sibling session untouched', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(180_000)
      await startClaudeTab(page, env, { title: 'Sibling session' })
      const [tabA] = await waitForCalls(env, 1)

      await startClaudeTab(page, env, { wsName: 'ws-b' })
      const afterB = await waitForCalls(env, 2)
      const tabB = afterB[1]
      await expect(page.locator('.ws .ws-tab')).toHaveCount(2)

      await waitUntilTranscriptIsOnDiskSoRestartIsNotANoOp(
        transcriptPath(env, env.workspaces.a, tabA.sessionId)
      )

      await triggerRestart(app)
      const calls = await waitForCalls(env, 3)
      expect(resumedId(calls[2])).toBe(tabB.sessionId)
      await expect.poll(() => processAlive(tabB.pid), { timeout: 30_000 }).toBe(false)
      expect(processAlive(tabA.pid)).toBe(true)
      await expect(page.locator('.ws .ws-tab')).toHaveCount(2)

      await expect(centerTerm(page)).toContainText('ready in', {
        timeout: 20_000
      })
      await page.waitForTimeout(FAKE_CLAUDE_READLINE_ATTACH_MS)
      await runIn(page, centerTerm(page), 'tab-b-marker')
      await expect(centerTerm(page)).toContainText('handled: tab-b-marker', {
        timeout: 20_000
      })
      await expect(page.locator('.ws .ws-tab', { hasText: 'Sibling session' })).toHaveCount(1)
    })
  })

  test.describe('state kept across the swap', () => {
    test('T12: an open preview pane survives the restart, still on screen and not merely loaded behind a reset view', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(150_000)
      await startClaudeTab(page, env)
      const [first] = await waitForCalls(env, 1)

      await showBrowse(page)
      const notes = page.locator(`${WORKBENCH.browseRows}.ft-file`, { hasText: 'NOTES.md' })
      await expect(notes).toBeVisible({ timeout: 20_000 })
      await notes.click()
      await expect(page.locator(WORKBENCH.readingTitle)).toHaveText('NOTES.md')

      await triggerRestart(app)
      const calls = await waitForCalls(env, 2)
      expect(resumedId(calls[1])).toBe(first.sessionId)

      await expect(page.locator(WORKBENCH.readingTitle)).toHaveText('NOTES.md')
      await expect(page.locator(WORKBENCH.readingBody)).toContainText('Written by the fake claude')
    })

    test('T13: restarting the middle session keeps every row, in place, each with its title', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(240_000)
      const titles = ['Alpha session', 'Bravo session', 'Charlie session']
      for (const title of titles) {
        await startClaudeTab(page, env, { title })
      }
      const calls = await waitForCalls(env, 3)
      const bravo = calls[1]

      const orderBefore = await page.locator('.ws .ws-tab .ws-tab-title').allTextContents()
      expect(orderBefore).toEqual(expect.arrayContaining(titles))

      await page.locator('.ws .ws-tab', { hasText: 'Bravo session' }).click()
      await triggerRestart(app)
      const after = await waitForCalls(env, 4)
      expect(resumedId(after[3])).toBe(bravo.sessionId)

      await expect(page.locator('.ws .ws-tab')).toHaveCount(3)
      expect(await page.locator('.ws .ws-tab .ws-tab-title').allTextContents()).toEqual(orderBefore)
      await expect(page.locator('.ws .ws-tab', { hasText: 'Bravo session' })).toHaveCount(1)
    })

    test('T12/T13 on a claude-kind tab: a resumed tab never flashes a default title and keeps its pane across a restart', async ({
      env
    }) => {
      test.setTimeout(240_000)
      const first = await launch(env)
      let sessionId = ''
      try {
        await startClaudeTab(first.page, env)
        const [initial] = await waitForCalls(env, 1)
        sessionId = initial.sessionId
      } finally {
        await first.app.close().catch(() => {})
      }

      const { app, page } = await launch(env)
      try {
        await backAfterRelaunch(page, SESSION_TITLE)
        await waitForCalls(env, 2)

        await showBrowse(page)
        const notes = page.locator(`${WORKBENCH.browseRows}.ft-file`, { hasText: 'NOTES.md' })
        await expect(notes).toBeVisible({ timeout: 25_000 })
        await notes.click()
        await expect(page.locator(WORKBENCH.readingTitle)).toHaveText('NOTES.md')

        const transcript = transcriptPath(env, env.workspaces.a, sessionId)
        const sizeBefore = await transcriptBaseline(transcript)
        await triggerRestart(app)

        let sawRelaunch = false
        let stopAt = 0
        const hardDeadline = Date.now() + 45_000
        while (Date.now() < hardDeadline) {
          expect(
            await page.locator('.ws .ws-tab', { hasText: SESSION_TITLE }).count(),
            'the tab lost its session title during the restart'
          ).toBe(1)
          if (!sawRelaunch && readCalls(env).length >= 3) {
            sawRelaunch = true
            stopAt = Date.now() + OLD_PTY_REVERT_CAN_TRAIL_RELAUNCH_MS
          }
          if (sawRelaunch && Date.now() >= stopAt) break
          await page.waitForTimeout(TITLE_SAMPLE_INTERVAL_MS)
        }
        expect(sawRelaunch, 'the restart never launched claude again').toBe(true)

        const calls = readCalls(env)
        expect(resumedId(calls[2])).toBe(sessionId)
        await expect(page.locator('.ws .ws-tab')).toHaveCount(1)
        await expect(page.locator('.ws .ws-tab', { hasText: SESSION_TITLE })).toHaveCount(1)

        await expect(page.locator(WORKBENCH.readingTitle)).toHaveText('NOTES.md')
        await expect(page.locator(WORKBENCH.readingBody)).toContainText(
          'Written by the fake claude'
        )

        await waitForResumedTurn(page, transcript, sizeBefore)
      } finally {
        await app.close().catch(() => {})
      }
    })

    test('T14: a restarted session is still listed and comes back after an app restart', async ({
      env
    }) => {
      test.setTimeout(240_000)
      const first = await launch(env)
      let sessionId = ''
      try {
        await startClaudeTab(first.page, env)
        const [initial] = await waitForCalls(env, 1)
        sessionId = initial.sessionId

        await triggerRestart(first.app)
        const calls = await waitForCalls(env, 2)
        expect(resumedId(calls[1])).toBe(sessionId)
        await backAfterRelaunch(first.page, SESSION_TITLE)
      } finally {
        await first.app.close().catch(() => {})
      }

      const second = await launch(env)
      try {
        await backAfterRelaunch(second.page, SESSION_TITLE)
        const calls = await waitForCalls(env, 3)
        expect(resumedId(calls[2])).toBe(sessionId)
      } finally {
        await second.app.close().catch(() => {})
      }
    })

    for (const [how, deleteTree] of [
      [
        'with git worktree remove',
        (ws: string, dir: string) =>
          execFileSync('git', ['-C', ws, 'worktree', 'remove', '--force', '--force', dir])
      ],
      [
        'in Finder, which leaves git still registering it',
        (_ws: string, dir: string) => fs.rmSync(dir, { recursive: true, force: true })
      ]
    ] as const) {
      test(`T16: restarting a worktree session whose folder was deleted ${how} rebuilds the worktree and resumes the same session in it, in place`, async ({
        env
      }) => {
        test.setTimeout(180_000)
        const ws = gitRepoIgnoringNotes(env.workspaces.a)
        const { app, page } = await launch(env)
        try {
          const { first, wtDir } = await startWorktreeSession(page, env, 'gone')

          deleteTree(ws, wtDir)
          expect(fs.existsSync(wtDir)).toBe(false)
          await triggerRestart(app)

          const calls = await waitForCalls(env, 2, 60_000)
          expect(resumedId(calls[1])).toBe(first.sessionId)
          expect(fs.realpathSync(calls[1].cwd)).toBe(fs.realpathSync(wtDir))
          await expect(page.locator('.ws .ws-tab', { hasText: SESSION_TITLE })).toHaveCount(1)
          await backAfterRelaunch(page, SESSION_TITLE)
        } finally {
          await app.close().catch(() => {})
        }
      })
    }

    for (const via of RESUME_IN_MAIN_VIAS) {
      test(`T18: when the deleted worktree cannot be rebuilt, the dialog says why, and its "Resume in main without isolation" from ${via} resumes the same session in the same tab, leaving no dead one beside it`, async ({
        env
      }) => {
        test.setTimeout(180_000)
        const ws = gitRepoIgnoringNotes(env.workspaces.a)
        const { app, page } = await launch(env)
        try {
          const { row, first, wtDir } = await startWorktreeSession(page, env, 'locked')
          expect(await termIds(page)).toHaveLength(1)

          await lockAndDeleteTheWorktreeThenResumeInMain(app, page, 'claude', ws, wtDir, row, via)

          const calls = await waitForCalls(env, 2, 60_000)
          expect(resumedId(calls[1])).toBe(first.sessionId)
          expect(fs.realpathSync(calls[1].cwd)).toBe(fs.realpathSync(ws))
          await backAfterRelaunch(page, SESSION_TITLE)
          await expect.poll(() => termIds(page)).toHaveLength(1)
          await expect(page.locator('.ws .ws-tab')).toHaveCount(1)
        } finally {
          await app.close().catch(() => {})
        }
      })
    }

    test.describe('T18 on every other kind of session tab', () => {
      test.afterEach(({ env }) => killFakeRemote(env))
      for (const kind of EVERY_TAB_KIND_BUT_LOCAL_CLAUDE)
        for (const via of RESUME_IN_MAIN_VIAS) {
          test(`T18: in a ${kindName(kind)} tab, when the deleted worktree cannot be rebuilt, the dialog says why, and its "Resume in main without isolation" from ${via} resumes the same session in the same tab, leaving no dead one beside it`, async ({
            env
          }) => {
            test.setTimeout(300_000)
            kind.install(env)
            seedSettings(env, { hintsOff: true })
            const repo = gitRepoIgnoringNotes(kind.remote ? remoteDir(env) : env.workspaces.a)
            const { app, page } = kind.remote ? await launchWithRemote(env) : await launch(env)
            try {
              const { row, sessionId, wtDir } = await startWorktreeTabWithATranscript(
                page,
                env,
                kind,
                repo,
                'locked'
              )
              expect(await termIds(page)).toHaveLength(1)

              await lockAndDeleteTheWorktreeThenResumeInMain(
                app,
                page,
                kind.backend,
                repo,
                wtDir,
                row,
                via
              )

              await expect
                .poll(() => liveSessionInTheRows(page, row), { timeout: 60_000 })
                .toEqual({ sessionId, folder: fs.realpathSync(repo) })
              await expect(row).toHaveClass(/\bst-(working|waiting|idle)\b/, { timeout: 60_000 })
              await expect.poll(() => termIds(page)).toHaveLength(1)
              await expect(page.locator('.ws .ws-tab')).toHaveCount(1)
              expect(fs.existsSync(wtDir)).toBe(false)
            } finally {
              await quitAndClose(app)
            }
          })
        }
    })
  })

  test.describe('a cold row whose worktree folder an interrupted rebuild left half made', () => {
    test.afterEach(({ env }) => killFakeRemote(env))
    for (const [i, kind] of [LOCAL_CLAUDE, ...EVERY_TAB_KIND_BUT_LOCAL_CLAUDE].entries()) {
      const dotGitFile = i % 2 ? 'leading nowhere' : 'gone'
      test(`a click on a ${kindName(kind)} row whose worktree folder is half made, its .git file ${dotGitFile}, resumes the same session with that folder a real worktree on its branch again: the work left in it is kept, the missing file and the .worktreeinclude file are back`, async ({
        env
      }) => {
        test.setTimeout(300_000)
        kind.install(env)
        seedSettings(env, { hintsOff: true })
        const repo = gitRepoWhoseWorktreesGetAnEnv(kind.remote ? remoteDir(env) : env.workspaces.a)
        const { app, page } = kind.remote ? await launchWithRemote(env) : await launch(env)
        try {
          const { row, sessionId, wtDir } = await startWorktreeTabWithATranscript(
            page,
            env,
            kind,
            repo,
            'half-made'
          )
          await closeAndLeaveItsWorktreeHalfMade(app, page, row, wtDir, dotGitFile)

          await clickUntilItRuns(page, row, sessionId)
          expectARealWorktreeWithItsWorkKept(wtDir)
        } finally {
          await quitAndClose(app)
        }
      })
    }

    for (const kind of EVERY_TAB_KIND_BUT_LOCAL_CLAUDE.filter((k) => k.remote)) {
      const dotGitFile =
        kind.backend === 'claude' ? 'gone' : 'gone though git still lists the worktree'
      test(`a click on a ${kindName(kind)} row whose worktree folder is half made, its .git file ${dotGitFile}, keeps the uncommitted work in it and never runs the session in it before it is whole, whichever ${CALLS_IN_A_ROW_THAT_FAIL} calls in a row about that folder ssh fails to connect for, and once the link is back a click resumes the same session with the folder whole, its .worktreeinclude file in it`, async ({
        env
      }) => {
        test.setTimeout(900_000)
        kind.install(env)
        seedSettings(env, { hintsOff: true })
        const repo = gitRepoWhoseWorktreesGetAnEnv(remoteDir(env))
        const { app, page } = await launchWithRemote(env)
        try {
          const { row, sessionId, wtDir } = await startWorktreeTabWithATranscript(
            page,
            env,
            kind,
            repo,
            'half-made'
          )
          await closeAndLeaveItsWorktreeHalfMade(app, page, row, wtDir, dotGitFile)
          const theFolder = '.claude/worktrees/half-made'

          for (let from = 1, reached = true; reached; from++) {
            await test.step(`the link breaks from call ${from} on`, async () => {
              const before = sshCalls(env).length
              breakLinkOnCallsNaming(env, theFolder, from, CALLS_IN_A_ROW_THAT_FAIL)
              const ended = await clickUntilItRunsOrSaysWhyNot(page, row)
              reached = sshCallsNamingItBeforeATabOpened(env, before, theFolder) >= from
              healConnection(env)
              expectTheUncommittedWorkIsThere(wtDir)

              if (ended === 'runs') {
                expectARealWorktreeWithItsWorkKept(wtDir)
                await closeItsTab(app, page, row)
              }
              await clickUntilItRuns(page, row, sessionId)
              expectARealWorktreeWithItsWorkKept(wtDir)
              await closeItsTab(app, page, row)
              leaveItsWorktreeHalfMade(wtDir, dotGitFile)
            })
          }
        } finally {
          await quitAndClose(app)
        }
      })
    }

    test.describe('on another machine, in a worktree Koloft has no record of', () => {
      test.beforeEach(({ env }) => {
        test.setTimeout(300_000)
        seedSettings(env, { hintsOff: true })
      })

      for (const [i, kind] of EVERY_TAB_KIND_BUT_LOCAL_CLAUDE.filter((k) => k.remote).entries()) {
        const dotGitFile = i % 2 ? 'leading nowhere' : 'gone'
        test(`a click on a ${kindName(kind)} row whose worktree folder is half made, its .git file ${dotGitFile}, and whose worktree Koloft has no record of resumes the same session with that folder a real worktree on its branch again: the work left in it is kept, the missing file and the .worktreeinclude file are back`, async ({
          env
        }) => {
          kind.install(env)
          const repo = gitRepoWhoseWorktreesGetAnEnv(remoteDir(env))
          const before = await launchWithRemote(env)
          let left: { sessionId: string; wtDir: string }
          try {
            const { row, ...started } =
              kind.backend === 'claude'
                ? await startRemoteClaudeInAWorktreeKoloftHasNoRecordOf(
                    before.page,
                    env,
                    repo,
                    'half-made'
                  )
                : await startWorktreeTabWithATranscript(before.page, env, kind, repo, 'half-made')
            left = started
            await closeAndLeaveItsWorktreeHalfMade(
              before.app,
              before.page,
              row,
              left.wtDir,
              dotGitFile
            )
          } finally {
            await quitAndClose(before.app)
          }
          if (kind.backend !== 'claude') forgetTheWorktreeRecordWhileAppDown(env, kind.backend)

          const { app, page } = await launch(env)
          try {
            await waitBooted(page)
            const row = wsRows(page, REMOTE_WS_NAME)
            await expect(row).toHaveClass(/\bcold\b/, { timeout: 60_000 })
            await clickUntilItRuns(page, row, left.sessionId)
            expectARealWorktreeWithItsWorkKept(left.wtDir)
          } finally {
            await quitAndClose(app)
          }
        })
      }

      test('restarting (⇧⌘R) a running remote Claude Code session whose worktree folder is half made and whose worktree Koloft has no record of resumes the same session in it with that folder a real worktree on its branch again', async ({
        env
      }) => {
        const repo = gitRepoWhoseWorktreesGetAnEnv(remoteDir(env))
        const { app, page } = await launchWithRemote(env)
        try {
          const { row, sessionId, wtDir } = await startRemoteClaudeInAWorktreeKoloftHasNoRecordOf(
            page,
            env,
            repo,
            'half-made'
          )
          commitThenWorkOnInItsWorktree(wtDir)
          leaveItsWorktreeHalfMade(wtDir, 'gone')
          await triggerRestart(app)

          const calls = await waitForCalls(env, 2, 90_000)
          expect(resumedId(calls[1])).toBe(sessionId)
          expect(fs.realpathSync(calls[1].cwd)).toBe(fs.realpathSync(wtDir))
          expectARealWorktreeWithItsWorkKept(wtDir)
          await expect(row).toHaveCount(1)
        } finally {
          await quitAndClose(app)
        }
      })

      test('restarting (⇧⌘R) a remote Claude Code session opened from its row, after its claude was killed on the machine, resumes the same session in its worktree folder, not in the main checkout', async ({
        env
      }) => {
        const repo = gitRepoWhoseWorktreesGetAnEnv(remoteDir(env))
        const { app, page } = await launchWithRemote(env)
        try {
          const { row, sessionId, wtDir } = await startRemoteClaudeInAWorktreeKoloftHasNoRecordOf(
            page,
            env,
            repo,
            'made-by-hand'
          )
          await closeItsTab(app, page, row)
          await clickUntilItRuns(page, row, sessionId)
          const [, openedFromItsRow] = await waitForCalls(env, 2)
          expect(fs.realpathSync(openedFromItsRow.cwd)).toBe(wtDir)

          const sessionsTheWindowKnows = await sessionsToldToTheWindowFromNowOn(page)
          killSession(openedFromItsRow.pid, env)
          await expect(row.locator('.ws-tab-sub')).toHaveText(ENDED_ROW_NOTE, { timeout: 60_000 })
          await expect.poll(sessionsTheWindowKnows, { timeout: 60_000 }).toEqual([])
          await triggerRestart(app)

          const calls = await waitForCalls(env, 3, 90_000)
          expect(resumedId(calls[2])).toBe(sessionId)
          expect(fs.realpathSync(calls[2].cwd)).toBe(wtDir)
          await expect(row).toHaveCount(1)
        } finally {
          await quitAndClose(app)
        }
      })

      test('when Koloft opens again, a remote Claude Code tab whose worktree folder was left half made and whose worktree Koloft has no record of is not started by itself: a toast says it needs a click, and the folder stays as it was', async ({
        env
      }) => {
        const repo = gitRepoWhoseWorktreesGetAnEnv(remoteDir(env))
        const before = await launchWithRemote(env)
        let wtDir: string
        try {
          const started = await startRemoteClaudeInAWorktreeKoloftHasNoRecordOf(
            before.page,
            env,
            repo,
            'half-made'
          )
          wtDir = started.wtDir
          commitThenWorkOnInItsWorktree(wtDir)
          await theOpenTabAsKoloftSavedIt(env, started.sessionId)
        } finally {
          await quitAndClose(before.app)
        }
        leaveItsWorktreeHalfMade(wtDir, 'gone')

        const { app, page } = await launch(env)
        try {
          await expect(page.locator('.toast-msg')).toContainText(
            'needs you — its worktree changed. Click it to resume.',
            { timeout: 90_000 }
          )
          expect(readCalls(env)).toHaveLength(1)
          expect(fs.existsSync(path.join(wtDir, '.git'))).toBe(false)
          expectTheUncommittedWorkIsThere(wtDir)
        } finally {
          await quitAndClose(app)
        }
      })
    })
  })

  test.describe('fault tolerance', () => {
    test('T15: a respawn that dies at exec says so in the bar above its screen, with no message besides, and keeps its tab, and ⇧⌘R there resumes the same id in it', async ({
      env
    }) => {
      test.setTimeout(180_000)
      const wrapper = writeClaudeWrapper(env)
      env.launchEnv.KOLOFT_CLAUDE_CMD = wrapper

      const { app, page } = await launch(env)
      try {
        await startClaudeTab(page, env)
        const [first] = await waitForCalls(env, 1)

        fs.rmSync(path.join(env.fakeBin, wrapper), { force: true })
        await triggerRestart(app)

        await expect(endedBar(page)).toContainText(CLAUDE_FOUND_NO_PROGRAM, { timeout: 30_000 })
        expect(await page.locator('.toast').count()).toBe(0)
        expect(readCalls(env)).toHaveLength(1)
        const row = page.locator('.ws .ws-tab', { hasText: SESSION_TITLE })
        await expect(row.locator('.ws-tab-sub')).toHaveText(ENDED_ROW_NOTE, { timeout: 20_000 })
        await expect(row).toHaveClass(/\bactive\b/)
        await expect(page.locator('.term-island .term-wrap')).toHaveCount(1)

        writeClaudeWrapper(env, wrapper)
        await page.waitForTimeout(RESTART_COOLDOWN_OUTLASTED_MS)
        await triggerRestart(app)
        const calls = await waitForCalls(env, 2)
        await expect(row.locator('.ws-tab-sub')).not.toHaveText(ENDED_ROW_NOTE, { timeout: 20_000 })
        await expect(page.locator('.term-island .term-wrap')).toHaveCount(1)
        expect(resumedId(calls[1])).toBe(first.sessionId)
        expect(fs.readFileSync(env.wrapperCalls, 'utf8')).toContain(`--resume ${first.sessionId}`)
      } finally {
        await app.close().catch(() => {})
      }
    })

    test('T17: with no Claude account usable, restart says why and leaves the running claude alone', async ({
      env
    }) => {
      test.setTimeout(180_000)
      const { app, page } = await launch(env)
      try {
        await startClaudeTab(page, env)
        const [first] = await waitForCalls(env, 1)
        await waitUntilTranscriptIsOnDiskSoRestartIsNotANoOp(
          transcriptPath(env, env.workspaces.a, first.sessionId)
        )
        await page.evaluate(
          (name) => window.api.accounts.toggle(name, 'apikey', false),
          E2E_CLAUDE_ACCOUNT
        )
        await triggerRestart(app)

        await expect(page.locator('.toast-msg')).toHaveText(
          'No Claude account can be used — check Settings ▸ Accounts.'
        )
        const row = page.locator('.ws .ws-tab', { hasText: SESSION_TITLE })
        await expect(row).toHaveClass(/\bst-(working|waiting|idle)\b/)
        await expect(row).not.toHaveClass(/\bcold\b/)
        expect(processAlive(first.pid)).toBe(true)
        expect(readCalls(env)).toHaveLength(1)
      } finally {
        await app.close().catch(() => {})
      }
    })

    const OTHER_LOCAL_AGENTS = [
      {
        backend: 'agy',
        label: 'Antigravity',
        install: (env: E2EEnv) => {
          installAgy(env)
          trustInAgy(env, env.workspaces.a)
        },
        ready: agyReady,
        launches: agySessionCalls
      }
    ] as const

    for (const agent of OTHER_LOCAL_AGENTS)
      test(`with no ${agent.label} account usable, restarting a local ${agent.label} session says why, keeps the running ${agent.label}, and starts no other`, async ({
        env
      }) => {
        test.setTimeout(180_000)
        agent.install(env)
        seedSettings(env, { hintsOff: true })
        const { app, page } = await launch(env)
        try {
          await waitBooted(page)
          await newSessionInWith(page, 'ws-a', agent.label)
          await expect.poll(() => agent.launches(env).length).toBe(1)
          const [first] = agent.launches(env)
          await agent.ready(page)
          await runIn(page, centerTerm(page), 'one turn')
          const row = wsRows(page, 'ws-a').filter({ hasText: 'one turn' })
          await expect(row).toHaveClass(/\bst-waiting\b/)

          await turnOffItsOnlyAccountRestartAndSeeWhy(app, page, agent.backend)
          await expect(row).toHaveClass(/\bst-(waiting|idle)\b/)
          await expect(row).not.toHaveClass(/\bcold\b/)
          expect(processAlive(first.pid)).toBe(true)
          expect(agent.launches(env)).toHaveLength(1)
        } finally {
          await quitAndClose(app)
        }
      })
  })
})
