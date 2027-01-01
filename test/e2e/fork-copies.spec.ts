import { spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import { noticeFile, noticeLine } from '../../src/main/hookFiles'
import { isAFinishedTurn } from '../../src/shared/types'
import { test, expect, launchApp, pendingAttention, quitAndClose } from './helpers/app'
import { cronDialog, histLines } from './helpers/cron'
import { seedClaudeTrust, seedSettings, type E2EEnv } from './helpers/env'
import { expectBranchGone, runGit } from './helpers/gitFixture'
import {
  boundSessionId,
  centerTerm,
  crashesAndOpensAgain,
  FAKE_SESSION_TITLE,
  gitInit,
  goBackFromTheListToTheConversation,
  layoutOnDisk,
  menuItemTexts,
  oneStillRunning,
  openMenu,
  openWorktreeSession,
  processAlive,
  readCalls,
  resumedId,
  runIn,
  seedJsonl,
  sendShortcut,
  startSessionIn,
  switchToRow,
  terminalText,
  transcriptFile,
  untilTheRowHoldsANewSession,
  waitBooted,
  waitStartupTurnOver,
  wsMenuTexts,
  wsRows
} from './helpers/p1'
import {
  addRemoteWorkspace,
  breakConnection,
  healConnection,
  holdCallsNamingAllOf,
  installFakeRemote,
  killFakeRemote,
  letHeldCallsThrough,
  liveTmuxSessions,
  machineHome,
  mirrorProjectDir,
  remoteDir,
  remoteKey,
  REMOTE_WS_NAME,
  sshCommands,
  theMachineWantsAPassword
} from './helpers/remote'
import { koloftRunIn, rowOfTab, typeIn } from './helpers/remoteTab'
import { openTabsFile, theOpenTabAsKoloftSavedIt } from './helpers/restartTabs'
import { WELCOME_PAGE } from './helpers/workbench'

const LOCAL_CASE_TAKES_MS = 240_000
const REMOTE_CASE_TAKES_MS = 480_000
const within = { timeout: 60_000 }
const YES_KEY = '1'
const ROOM_FOR_A_WRONG_WORKTREE_REMOVAL_MS = 5_000
const IN_THE_BACKGROUND = '· in the background'
const COPIES = '.ws-subtabs > .ws-tab'

interface Job {
  pid: number
  jobId: string
  sessionId: string
  spare?: boolean
}

function runningJobs(home: string): Job[] {
  const registry = path.join(home, '.claude', 'sessions')
  if (!fs.existsSync(registry)) return []
  return fs
    .readdirSync(registry)
    .flatMap((name) => {
      try {
        return [JSON.parse(fs.readFileSync(path.join(registry, name), 'utf8'))]
      } catch {
        return []
      }
    })
    .filter((entry) => entry.kind === 'bg' && !entry.spare && processAlive(entry.pid))
}

async function theOneJob(home: string): Promise<Job> {
  await expect.poll(() => runningJobs(home).length, within).toBe(1)
  return runningJobs(home)[0]
}

const conversationOf = (home: string, pid: number): string =>
  JSON.parse(fs.readFileSync(path.join(home, '.claude', 'sessions', `${pid}.json`), 'utf8'))
    .sessionId

async function takesTheMoveThatWaits(home: string, pid: number): Promise<string> {
  const before = conversationOf(home, pid)
  fs.writeFileSync(path.join(home, 'go-later'), '')
  await expect.poll(() => conversationOf(home, pid), within).not.toBe(before)
  return conversationOf(home, pid)
}

async function movesWait(page: Page, tabId: string, ...moves: string[]): Promise<void> {
  for (const move of moves) {
    await typeIn(page, tabId, `/later ${move}\r`)
    await expect.poll(() => terminalText(page, tabId), within).toContain(`armed ${move}`)
  }
}

const theCopyHereSays = (env: E2EEnv, sessionId: string, said: string): Promise<void> => {
  const itsCopyHere = path.join(mirrorProjectDir(env), `${sessionId}.jsonl`)
  return expect
    .poll(() => fs.existsSync(itsCopyHere) && fs.readFileSync(itsCopyHere, 'utf8'), within)
    .toContain(said)
}

const theOnlyRunOfATaskWas = (env: E2EEnv, sessionId: string): void =>
  fs.writeFileSync(
    path.join(env.userData, 'cron.json'),
    JSON.stringify({
      version: 1,
      jobs: [
        {
          id: 'nightly',
          workspacePath: remoteKey(env),
          name: 'Nightly check',
          task: 'Check the build.',
          schedule: { kind: 'daily', at: '03:00' },
          permission: 'same',
          enabled: true,
          createdAt: 1,
          history: [{ dueAt: 2, state: 'ended', sessionId, liveState: 'done' }]
        }
      ]
    })
  )

const theCopysFirstLineIs = (home: string, line: string): void =>
  fs.writeFileSync(path.join(home, 'fake-claude-task-line'), line)

const endTheBusyTurnOf = (home: string, sessionId: string): void =>
  fs.writeFileSync(path.join(home, `fake-claude-busy-over-${sessionId}`), '')

const attachesTo = (env: E2EEnv, jobId: string): number =>
  readCalls(env).filter((call) => call.argv.join(' ').endsWith(`attach ${jobId}`)).length

const resumesOf = (env: E2EEnv, sessionId: string): number =>
  readCalls(env).filter((call) => resumedId(call) === sessionId).length

async function pickInMenu(page: Page, row: Locator, item: string | RegExp): Promise<void> {
  await openMenu(page, row)
  await page.locator('.menu .mi', { hasText: item }).click()
}

const rowsUnder = (page: Page, tabId: string): Locator =>
  page.locator(`.ws-tab[data-tab-id="${tabId}"] + ${COPIES}`)

// CC§5
async function typeInTheList(page: Page, tabId: string, task: string): Promise<void> {
  await typeIn(page, tabId, '/move-to-background\r')
  await expect
    .poll(() => terminalText(page, tabId), within)
    .toContain('list of sessions, type a task')
  await typeIn(page, tabId, `${task}\r`)
  await expect.poll(() => terminalText(page, tabId), within).toContain('task -> ')
}

const tabOf = async (row: Locator): Promise<string> => {
  await expect(row).toHaveAttribute('data-tab-id', /.+/, within)
  return (await row.getAttribute('data-tab-id'))!
}

for (const remote of [false, true]) {
  // CC§5
  test(`a copy made with /fork ${remote ? 'on a machine over SSH ' : ''}has a row under its session that says how it stands with no tab open; a click joins the running copy instead of starting it again, a turn it answers at once is marked while another tab is on screen, closing its tab leaves it at work, and Stop ends it into a row that resumes like any other`, async ({
    env
  }, testInfo) => {
    test.setTimeout(remote ? REMOTE_CASE_TAKES_MS : LOCAL_CASE_TAKES_MS)
    seedSettings(env, { hintsOff: true })
    if (remote) installFakeRemote(env)
    const home = remote ? machineHome(env) : env.home
    const ws = remote ? REMOTE_WS_NAME : 'ws-a'
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      if (remote) await addRemoteWorkspace(page, env)
      await startSessionIn(page, ws, { remote })
      await waitStartupTurnOver(page, ws)
      const parent = wsRows(page, ws).first()
      const parentTab = await tabOf(parent)
      const parentId = await boundSessionId(page, parentTab)
      const marksOf = async (sessionId: string): Promise<string[]> =>
        (await pendingAttention(page)).filter((m) => m.sessionId === sessionId).map((m) => m.kind)

      const turnsEndedSince = async (at: number): Promise<number> =>
        (await pendingAttention(page)).filter(
          (m) => m.sessionId === job.sessionId && isAFinishedTurn(m) && m.at > at
        ).length

      theCopysFirstLineIs(home, '/bash npm test')
      await runIn(page, centerTerm(page), '/fork try it with a cookie')
      const copy = wsRows(page, ws).and(page.locator(COPIES))
      await expect(copy).toHaveClass(/\bst-approval\b/, within)
      await expect(copy.locator('.ws-tab-title')).toHaveText(
        `${FAKE_SESSION_TITLE} ⑂ try it with a cookie`
      )
      await expect(copy.locator('.ws-tab-sub')).toContainText(IN_THE_BACKGROUND)
      await expect(copy.locator('.ws-tab-act')).toHaveText('Bash: npm test')
      await expect(copy.locator('.ws-tab-unread:not(.just-done)')).toHaveCount(1)
      await expect(copy).not.toHaveAttribute('data-tab-id', /.+/)
      const job = await theOneJob(home)
      expect(await marksOf(job.sessionId)).toEqual(['approval'])
      await expect(parent).toHaveClass(/\bst-waiting\b/)
      await page.locator('.isl-sessions').screenshot({ path: testInfo.outputPath('copy-asks.png') })

      await switchToRow(page, copy)
      const copyTab = await tabOf(copy)
      await expect
        .poll(() => terminalText(page, copyTab), within)
        .toContain('[fake-claude] asking: Bash')
      const answeredAt = Date.now()
      await typeIn(page, copyTab, YES_KEY)
      await expect.poll(() => terminalText(page, copyTab), within).toContain('Ran: npm test')
      await expect.poll(() => turnsEndedSince(answeredAt), within).toBe(1)
      await expect(copy).toHaveClass(/\bst-waiting\b/, within)
      expect(attachesTo(env, job.jobId)).toBe(1)
      expect(resumesOf(env, job.sessionId)).toBe(0)
      expect((await theOneJob(home)).pid).toBe(job.pid)
      expect(await boundSessionId(page, parentTab)).toBe(parentId)

      await switchToRow(page, parent)
      const typedAt = Date.now()
      await typeIn(page, copyTab, 'answered at once\r')
      await expect.poll(() => turnsEndedSince(typedAt), within).toBe(1)
      await expect(copy).toHaveClass(/\bst-waiting\b/, within)

      await switchToRow(page, copy)
      await typeIn(page, copyTab, '/busy\r')
      await expect(copy).toHaveClass(/\bst-working\b/, within)
      await openMenu(page, copy)
      const showItsFolder = remote ? 'Copy path' : 'Reveal in Finder'
      expect(await menuItemTexts(page)).toEqual(['Close', showItsFolder, 'Copy session ID', 'Stop'])
      await page.locator('.menu .mi', { hasText: 'Close' }).click()
      await expect
        .poll(async () => ({
          asked: await page.locator('.modal').allTextContents(),
          tab: await copy.getAttribute('data-tab-id')
        }))
        .toEqual({ asked: [], tab: null })
      await expect(copy).toHaveClass(/\bst-working\b/)
      await expect(copy.locator('.ws-tab-sub')).toContainText(IN_THE_BACKGROUND)
      expect((await theOneJob(home)).pid).toBe(job.pid)

      endTheBusyTurnOf(home, job.sessionId)
      await expect(copy).toHaveClass(/\bst-waiting\b/, within)
      await expect(copy.locator('.ws-tab-unread.just-done')).toHaveCount(1)
      expect(await marksOf(job.sessionId)).toEqual(['turn-done'])

      await page.locator('.ws-head', { hasText: ws }).click()
      await expect(page.locator(`${WELCOME_PAGE} .big`)).toHaveText(ws)
      const recent = page.locator(`${WELCOME_PAGE} .recent-row .ws-tab-title`)
      await expect(recent).toHaveCount(0)

      await openMenu(page, copy)
      expect(await menuItemTexts(page)).toEqual([
        expect.stringMatching(/^Open/),
        showItsFolder,
        'Copy session ID',
        'Stop'
      ])
      await page.locator('.menu .mi', { hasText: 'Stop' }).click()
      await expect(copy).toHaveClass(/\bcold\b/, within)
      await expect(copy.locator('.ws-tab-sub')).not.toContainText(IN_THE_BACKGROUND)
      expect(runningJobs(home)).toEqual([])
      await expect(recent).toHaveText([`${FAKE_SESSION_TITLE} ⑂ try it with a cookie`])

      await switchToRow(page, copy)
      await expect.poll(() => resumesOf(env, job.sessionId), within).toBe(1)
      await expect(copy).toHaveClass(/\bst-waiting\b/, within)
      expect(attachesTo(env, job.jobId)).toBe(1)
    } finally {
      await quitAndClose(app)
      if (remote) killFakeRemote(env)
    }
  })
}

for (const remote of [false, true]) {
  // CC§5
  test(`a task typed in the list ← opens ${remote ? 'on a machine over SSH ' : ''}has a row that says how it stands, under the session it was typed in though another tab is open in the same folder; a click joins it, its own koloft commands are refused, a task typed where it is shown sits under it though that tab closes at once, and Stop ends it; the conversation that was left keeps its row and its tab, and goes on with its task still under it`, async ({
    env
  }, testInfo) => {
    test.setTimeout(remote ? REMOTE_CASE_TAKES_MS : LOCAL_CASE_TAKES_MS)
    seedSettings(env, { hintsOff: true })
    if (remote) installFakeRemote(env)
    const home = remote ? machineHome(env) : env.home
    const ws = remote ? REMOTE_WS_NAME : 'ws-a'
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      if (remote) await addRemoteWorkspace(page, env)
      const rows = wsRows(page, ws)
      await startSessionIn(page, ws, { remote })
      await waitStartupTurnOver(page, ws)
      const firstTab = await tabOf(rows)
      await startSessionIn(page, ws, { remote })
      const tab = await tabOf(rows.and(page.locator(`:not([data-tab-id="${firstTab}"])`)))
      const row = rowOfTab(page, tab)
      await expect
        .poll(async () => (await pendingAttention(page)).some((m) => m.tabId === tab), within)
        .toBe(true)
      await expect(row).toHaveClass(/\bst-waiting\b/, within)
      const left = await boundSessionId(page, tab)

      await typeInTheList(page, firstTab, 'count the files')
      const taskOfTheFirst = rowsUnder(page, firstTab)
      await expect(taskOfTheFirst.locator('.ws-tab-title')).toHaveText('count the files', within)
      await expect(taskOfTheFirst).toHaveClass(/\bst-waiting\b/, within)
      theCopysFirstLineIs(home, '/bash npm test')
      await typeInTheList(page, tab, 'run the tests')
      const task = rowsUnder(page, tab)
      await expect(task).toHaveClass(/\bst-approval\b/, within)
      await expect(task.locator('.ws-tab-title')).toHaveText('run the tests')
      await expect(task.locator('.ws-tab-sub')).toContainText(IN_THE_BACKGROUND)
      await expect(task.locator('.ws-tab-act')).toHaveText('Bash: npm test')
      await expect(rows).toHaveCount(4)
      await expect(row).toHaveClass(/\bst-waiting\b/)
      expect(await boundSessionId(page, tab)).toBe(left)
      await page.locator('.isl-sessions').screenshot({ path: testInfo.outputPath('task-asks.png') })

      await switchToRow(page, task)
      const taskTab = await tabOf(task)
      const taskId = (await boundSessionId(page, taskTab))!
      const job = runningJobs(home).find(({ sessionId }) => sessionId === taskId)!
      await expect
        .poll(() => terminalText(page, taskTab), within)
        .toContain('[fake-claude] asking: Bash')
      await typeIn(page, taskTab, YES_KEY)
      await expect.poll(() => terminalText(page, taskTab), within).toContain('Ran: npm test')
      await expect(task).toHaveClass(/\bst-waiting\b/, within)
      expect(attachesTo(env, job.jobId)).toBe(1)
      expect(resumesOf(env, taskId)).toBe(0)
      expect(processAlive(job.pid)).toBe(true)
      const refused = await koloftRunIn(page, taskTab, 'session close')
      expect(refused.said).toContain('runsinthebackground')
      expect(refused.exit).toBe('1')

      await typeInTheList(page, taskTab, 'look at one test')
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(task).not.toHaveAttribute('data-tab-id', /.+/, within)
      const taskOfTheTask = page.locator(`${COPIES} + ${COPIES}`)
      await expect(taskOfTheTask.locator('.ws-tab-title')).toHaveText('look at one test', within)
      await expect(taskOfTheTask).toHaveClass(/\bst-waiting\b/, within)

      await pickInMenu(page, task, 'Stop')
      await expect(task).toHaveClass(/\bcold\b/, within)
      expect(processAlive(job.pid)).toBe(false)
      expect(runningJobs(home)).toHaveLength(2)

      await typeIn(page, tab, '\r')
      await typeIn(page, tab, 'go on after the task\r')
      await expect
        .poll(() => terminalText(page, tab), within)
        .toContain('handled: go on after the task')
      await untilTheRowHoldsANewSession(page, row, left!, within.timeout)
      await expect(task.locator('.ws-tab-title')).toHaveText('run the tests')
      await expect(row).toHaveClass(/\bst-waiting\b/, within)
      await expect(rows).toHaveCount(5)
    } finally {
      await quitAndClose(app)
      if (remote) killFakeRemote(env)
    }
  })
}

// CC§5
test('a task typed in the list of a session that koloft session new started moves under the session above when the one between is removed from the list, and is still there once Koloft was started again', async ({
  env
}) => {
  test.setTimeout(LOCAL_CASE_TAKES_MS)
  seedSettings(env, { hintsOff: true })
  const task = (page: Page, above: string): Locator =>
    page.locator(`.ws-tab:has-text("${above}") + ${COPIES}`).filter({ hasText: 'count the files' })
  let app = await launchApp(env)
  try {
    let page = await app.firstWindow()
    await waitBooted(page)
    const rows = wsRows(page, 'ws-a')
    await startSessionIn(page, 'ws-a')
    await waitStartupTurnOver(page, 'ws-a')
    const above = await tabOf(rows)
    const started = await koloftRunIn(
      page,
      above,
      'session new --backend claude --name between -- hi'
    )
    expect(started.exit).toBe('0')
    const between = rowsUnder(page, above)
    await expect(between.locator('.ws-tab-title')).toHaveText('between', within)
    await expect(between).toHaveClass(/\bst-waiting\b/, within)
    await switchToRow(page, between)
    await typeInTheList(page, await tabOf(between), 'count the files')
    await expect(task(page, 'between')).toHaveClass(/\bst-waiting\b/, within)

    const itsRow = rows.filter({ hasText: 'between' })
    await pickInMenu(page, itsRow, /^Close$/)
    await expect(itsRow).toHaveClass(/\bcold\b/, within)
    await pickInMenu(page, itsRow, 'Remove from list')
    await expect(rows).toHaveCount(2, within)
    await expect(task(page, FAKE_SESSION_TITLE)).toHaveCount(1)

    await quitAndClose(app)
    app = await launchApp(env)
    page = await app.firstWindow()
    await waitBooted(page)
    await expect(task(page, FAKE_SESSION_TITLE)).toHaveCount(1, within)
    await expect(wsRows(page, 'ws-a')).toHaveCount(2)
  } finally {
    await quitAndClose(app)
  }
})

for (const remote of [false, true]) {
  // CC§5 ADR-0052
  test(`koloft session close run by a /fork copy ${remote ? 'on a machine over SSH ' : ''}does nothing and says why, and the tab the copy was made in stays open; the same command run by the session of that tab closes it`, async ({
    env
  }) => {
    test.setTimeout(remote ? REMOTE_CASE_TAKES_MS : LOCAL_CASE_TAKES_MS)
    seedSettings(env, { hintsOff: true })
    if (remote) installFakeRemote(env)
    const ws = remote ? REMOTE_WS_NAME : 'ws-a'
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      if (remote) await addRemoteWorkspace(page, env)
      await startSessionIn(page, ws, { remote })
      await waitStartupTurnOver(page, ws)
      const parentTab = await tabOf(wsRows(page, ws).first())
      const parent = page.locator(`.ws-tab[data-tab-id="${parentTab}"]`)
      const parentId = await boundSessionId(page, parentTab)

      await runIn(page, centerTerm(page), '/fork try it with a cookie')
      const copy = wsRows(page, ws).and(page.locator(COPIES))
      await expect(copy).toHaveClass(/\bst-waiting\b/, within)
      await switchToRow(page, copy)
      const copyTab = await tabOf(copy)
      await expect.poll(() => terminalText(page, copyTab), within).toContain('try it with a cookie')
      const refused = await koloftRunIn(page, copyTab, 'session close')
      expect(refused.said).toContain('runsinthebackground')
      expect(refused.said).toContain('Nothingwasdone')
      expect(refused.exit).toBe('1')
      await expect(parent).toHaveClass(/\bst-waiting\b/)
      expect(await boundSessionId(page, parentTab)).toBe(parentId)
      await typeIn(page, parentTab, 'still there\r')
      await expect
        .poll(() => terminalText(page, parentTab), within)
        .toContain('handled: still there')

      await typeIn(page, parentTab, '/koloft session close\r')
      await expect(parent).toHaveCount(0, within)
    } finally {
      await quitAndClose(app)
      if (remote) killFakeRemote(env)
    }
  })
}

for (const remote of [false, true]) {
  // CC§5 CC§8
  test(`/branch typed ${remote ? 'on a machine over SSH ' : ''}while a command runs in the background takes the tab to the new conversation: its row has the new title and shows the command until it ends, then rests, and the conversation it left has a row of its own that opens again and stays at rest, though Claude notes there that the command did not finish`, async ({
    env
  }) => {
    test.setTimeout(remote ? REMOTE_CASE_TAKES_MS : LOCAL_CASE_TAKES_MS)
    seedSettings(env, { hintsOff: true })
    if (remote) installFakeRemote(env)
    const home = remote ? machineHome(env) : env.home
    const ws = remote ? REMOTE_WS_NAME : 'ws-a'
    fs.writeFileSync(path.join(home, 'fake-claude-bg-ms'), String(REMOTE_CASE_TAKES_MS))
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      if (remote) await addRemoteWorkspace(page, env)
      await startSessionIn(page, ws, { remote })
      await waitStartupTurnOver(page, ws)
      const tab = await tabOf(wsRows(page, ws))
      const row = rowOfTab(page, tab)
      const left = (await boundSessionId(page, tab))!
      await runIn(page, centerTerm(page), '/bg-shell')
      await expect(oneStillRunning(row)).toBeVisible(within)

      await runIn(page, centerTerm(page), '/branch')
      await untilTheRowHoldsANewSession(page, row, left, within.timeout)
      const branch = await boundSessionId(page, tab)
      await expect(row.locator('.ws-tab-title')).toHaveText(
        'Set up the project notes (Branch)',
        within
      )
      const itLeft = wsRows(page, ws).filter({ hasText: FAKE_SESSION_TITLE })
      await expect(itLeft).toHaveClass(/\bcold\b/, within)
      await expect(wsRows(page, ws)).toHaveCount(2)
      await expect(row).toHaveClass(/\bst-working\b/)
      await oneStillRunning(row).click()
      await expect(page.locator('.tbu-pop.parked')).toContainText('command · npm test · working')
      await page.keyboard.press('Escape')

      await typeIn(page, tab, '/tasks x\r')
      await expect(row.locator('.ws-tab-parked')).toHaveCount(0, within)
      await expect(row).toHaveClass(/\bst-waiting\b/, within)

      fs.writeFileSync(path.join(home, 'fake-claude-resume-runs-no-turn'), '')
      await switchToRow(page, itLeft)
      await expect.poll(() => resumesOf(env, left), within).toBe(1)
      await expect(itLeft).toHaveClass(/\bst-waiting\b/, within)
      const leftTab = await tabOf(itLeft)
      expect(await boundSessionId(page, leftTab)).toBe(left)
      await typeIn(page, leftTab, '/rename read past the note\r')
      const opened = rowOfTab(page, leftTab)
      await expect(opened.locator('.ws-tab-title')).toHaveText('read past the note', within)
      const folder = remote ? remoteDir(env) : env.workspaces.a
      expect(fs.readFileSync(transcriptFile(home, folder, left), 'utf8')).toContain(
        "didn't finish before the previous session ended"
      )
      await expect(opened).toHaveClass(/\bst-waiting\b/)
      expect(await boundSessionId(page, tab)).toBe(branch)
    } finally {
      await quitAndClose(app)
      if (remote) killFakeRemote(env)
    }
  })
}

for (const remote of [false, true]) {
  // CC§5 ADR-0044 ADR-0062
  test(`a /branch and a /clear that waited behind the turn of a Claude Code session ${remote ? 'on a machine over SSH ' : ''}and took effect while Koloft was closed: once it is open again the one tab, with its Keep running mark, holds the conversation that runs, no second Claude is started, and both conversations left have a row at rest${remote ? '; when the machine is away as Koloft opens, nothing is started, and once it answers, the tab comes back by itself on the one that runs, also with a click on the old row meanwhile, which then rests, and as the run of the scheduled task it was; when the machine wants a password, a wrong one and then the right one bring the tab back there too' : ''}`, async ({
    env
  }) => {
    test.setTimeout(remote ? REMOTE_CASE_TAKES_MS : LOCAL_CASE_TAKES_MS)
    seedSettings(env, { hintsOff: true })
    if (remote) installFakeRemote(env)
    const home = remote ? machineHome(env) : env.home
    const folder = remote ? remoteDir(env) : env.workspaces.a
    const ws = remote ? REMOTE_WS_NAME : 'ws-a'
    fs.writeFileSync(path.join(home, 'fake-claude-busy-ms'), String(REMOTE_CASE_TAKES_MS))
    let app = await launchApp(env)
    try {
      let page = await app.firstWindow()
      await waitBooted(page)
      if (remote) await addRemoteWorkspace(page, env)
      await startSessionIn(page, ws, { remote })
      await waitStartupTurnOver(page, ws)
      const [{ pid, sessionId: first }] = readCalls(env)
      const itsTab = await tabOf(wsRows(page, ws))
      await pickInMenu(page, wsRows(page, ws), 'Keep running')
      await expect(wsRows(page, ws).locator('.ws-tab-resident')).toBeVisible()
      await expect.poll(() => layoutOnDisk(env).resident, within).toEqual([first])
      await movesWait(page, itsTab, '/branch', '/clear')
      await typeIn(page, itsTab, '/busy\r')
      await expect(wsRows(page, ws)).toHaveClass(/\bst-working\b/, within)
      await theOpenTabAsKoloftSavedIt(env, first)

      const holdsTheOneThatRuns = async (running: string, title: string): Promise<string> => {
        const open = wsRows(page, ws).and(page.locator('[data-tab-id]'))
        await expect(open).toHaveCount(1, within)
        const tab = await tabOf(open)
        await expect.poll(() => boundSessionId(page, tab), within).toBe(running)
        await expect(open.locator('.ws-tab-resident')).toBeVisible()
        await typeIn(page, tab, `${title}\r`)
        await expect.poll(() => terminalText(page, tab), within).toContain(`handled: ${title}`)
        expect(fs.readFileSync(transcriptFile(home, folder, running), 'utf8')).toContain(title)
        await expect(open).toHaveClass(/\bst-waiting\b/, within)
        expect(readCalls(env)).toHaveLength(1)
        expect(processAlive(pid)).toBe(true)
        return tab
      }

      let running = ''
      ;({ app, page } = await crashesAndOpensAgain(app, env, async () => {
        endTheBusyTurnOf(home, first)
        await expect
          .poll(() => fs.readFileSync(transcriptFile(home, folder, first), 'utf8'), within)
          .toContain('Busy turn finished.')
        await takesTheMoveThatWaits(home, pid)
        running = await takesTheMoveThatWaits(home, pid)
      }))
      const tab = await holdsTheOneThatRuns(running, 'after two moves')
      await expect(wsRows(page, ws)).toHaveCount(3)
      for (const left of [FAKE_SESSION_TITLE, 'Set up the project notes (Branch)'])
        await expect(wsRows(page, ws).filter({ hasText: left })).toHaveClass(/\bcold\b/)
      if (!remote) return

      await movesWait(page, tab, '/clear')
      await theOpenTabAsKoloftSavedIt(env, running)
      await theCopyHereSays(env, running, 'after two moves')
      ;({ app, page } = await crashesAndOpensAgain(app, env, async () => {
        breakConnection(env)
        theOnlyRunOfATaskWas(env, running)
        running = await takesTheMoveThatWaits(home, pid)
      }))
      await expect(page.locator('.toast-msg', { hasText: 'Could not start' })).toBeVisible(within)
      const oldRow = wsRows(page, ws).filter({ hasText: 'after two moves' })
      await expect(oldRow).toHaveClass(/\bcold\b/)
      holdCallsNamingAllOf(env, ['list-panes -a -F'])
      healConnection(env)
      await expect
        .poll(() => sshCommands(env, 'held').length, {
          timeout: REMOTE_CASE_TAKES_MS / 4
        })
        .toBeGreaterThan(0)
      await oldRow.click()
      await expect(oldRow).toHaveClass(/\bst-pending\b/)
      letHeldCallsThrough(env)
      const tabOfTheRun = await holdsTheOneThatRuns(running, 'after a third move')
      await expect(wsRows(page, ws)).toHaveCount(4)
      await expect(oldRow).toHaveClass(/\bcold\b/)
      await expect(oldRow).not.toHaveClass(/\bst-pending\b/)
      const { live } = await page.evaluate(() => window.api.cron.list())
      expect(live).toMatchObject([{ tabId: tabOfTheRun, sessionId: running }])

      await movesWait(page, tabOfTheRun, '/clear', '/clear')
      await theOpenTabAsKoloftSavedIt(env, running)
      await theCopyHereSays(env, running, 'after a third move')
      ;({ app, page } = await crashesAndOpensAgain(app, env, async () => {
        theMachineWantsAPassword(env, 'a wrong one')
        await takesTheMoveThatWaits(home, pid)
        running = await takesTheMoveThatWaits(home, pid)
      }))
      const heldBefore = wsRows(page, ws).filter({ hasText: 'after a third move' })
      await expect(heldBefore).toContainText('exited (code 4)', within)
      const endedTab = await tabOf(heldBefore)
      theMachineWantsAPassword(env, 'the right one')
      await heldBefore.click()
      await sendShortcut(app, 'shortcut:restart-session')
      await expect(rowOfTab(page, endedTab)).toHaveCount(0, within)
      await holdsTheOneThatRuns(running, 'after a password')
      await expect(wsRows(page, ws)).toHaveCount(6)
      await expect(heldBefore).toHaveClass(/\bcold\b/)
    } finally {
      await quitAndClose(app)
      if (remote) killFakeRemote(env)
    }
  })
}

for (const remote of [false, true]) {
  // CC§5 CC§8 ADR-0044
  test(`a command that still runs ${remote ? 'on a machine over SSH ' : ''}after the left arrow, a turn, a /clear and a crash of Koloft shows by its name on the one tab, which holds the conversation that runs, starts no second Claude and still shows when Claude asks`, async ({
    env
  }) => {
    test.setTimeout(remote ? REMOTE_CASE_TAKES_MS : LOCAL_CASE_TAKES_MS)
    seedSettings(env, { hintsOff: true })
    if (remote) installFakeRemote(env)
    const home = remote ? machineHome(env) : env.home
    const ws = remote ? REMOTE_WS_NAME : 'ws-a'
    fs.writeFileSync(path.join(home, 'fake-claude-bg-ms'), String(REMOTE_CASE_TAKES_MS))
    let app = await launchApp(env)
    try {
      let page = await app.firstWindow()
      await waitBooted(page)
      if (remote) await addRemoteWorkspace(page, env)
      await startSessionIn(page, ws, { remote })
      await waitStartupTurnOver(page, ws)
      const tab = await tabOf(wsRows(page, ws))
      const row = rowOfTab(page, tab)
      const holdsANewOneAfter = async (left: string): Promise<string> => {
        await untilTheRowHoldsANewSession(page, row, left, within.timeout)
        const now = (await boundSessionId(page, tab))!
        if (remote) await expect.poll(() => liveTmuxSessions(env), within).toEqual([`k-${now}`])
        return now
      }
      const first = (await boundSessionId(page, tab))!
      await runIn(page, centerTerm(page), '/bg-shell')
      await expect(oneStillRunning(row)).toBeVisible(within)

      await runIn(page, centerTerm(page), '/move-to-background')
      await expect.poll(() => terminalText(page, tab), within).toContain('list of sessions')
      await goBackFromTheListToTheConversation(page)
      await runIn(page, centerTerm(page), 'go on after the move')
      const moved = await holdsANewOneAfter(first)
      await runIn(page, centerTerm(page), '/clear')
      const running = await holdsANewOneAfter(moved)
      await theOpenTabAsKoloftSavedIt(env, running)

      ;({ app, page } = await crashesAndOpensAgain(app, env))
      const open = wsRows(page, ws).and(page.locator('[data-tab-id]'))
      await expect(open).toHaveCount(1, within)
      await expect(oneStillRunning(open)).toBeVisible(within)
      await expect(open).toHaveClass(/\bst-working\b/)
      const tabAgain = await tabOf(open)
      expect(await boundSessionId(page, tabAgain)).toBe(running)
      await oneStillRunning(open).click()
      await expect(page.locator('.tbu-pop.parked')).toContainText('command · npm test · working')
      await page.keyboard.press('Escape')

      await typeIn(page, tabAgain, '/bash npm run lint\r')
      await expect(open).toHaveClass(/\bst-approval\b/, within)
      expect(readCalls(env)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
      if (remote) killFakeRemote(env)
    }
  })
}

// CC§5
test('a bare /fork made in a terminal outside Koloft and picked in Restore session opens where it runs, and once its tab is closed its row says it waits for its first message', async ({
  env
}) => {
  test.setTimeout(LOCAL_CASE_TAKES_MS)
  const outside = spawn(path.join(env.fakeBin, 'claude'), {
    cwd: env.workspaces.a,
    env: env.launchEnv,
    stdio: ['pipe', 'ignore', 'ignore']
  })
  outside.stdin.write('/fork\r')
  const job = await theOneJob(env.home)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await expect(wsRows(page, 'ws-a')).toHaveCount(0)
    await pickInMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }), 'Restore session')
    await page.getByRole('button', { name: '⑂' }).click(within)

    const row = wsRows(page, 'ws-a')
    const tab = await tabOf(row)
    await typeIn(page, tab, '/later nothing\r')
    await expect.poll(() => terminalText(page, tab), within).toContain('armed nothing')
    expect(attachesTo(env, job.jobId)).toBe(1)
    expect(resumesOf(env, job.sessionId)).toBe(0)

    await pickInMenu(page, row, 'Close')
    await expect(row).not.toHaveAttribute('data-tab-id', /.+/, within)
    await expect(row.locator('.ws-tab-sub')).toContainText(IN_THE_BACKGROUND, within)
    await expect(row.locator('.ws-tab-act')).toHaveText('Waits for its first message')
    expect((await theOneJob(env.home)).pid).toBe(job.pid)
  } finally {
    outside.kill('SIGKILL')
    await quitAndClose(app)
  }
})

// CC§5
test('a task typed just before Koloft quit has its row under its own session once Koloft is open again, while the tab of that session is still asleep; the settings file its job names is kept however old, and an equally old one no job names is gone', async ({
  env
}) => {
  test.setTimeout(LOCAL_CASE_TAKES_MS)
  const ITS_TAB = 'pty-last-run'
  const asleep = (title: string, tabId: string): object => ({
    sessionId: seedJsonl(env, env.workspaces.a, { summary: title }),
    kind: 'claude',
    title,
    cwd: env.workspaces.a,
    asleep: true,
    tabIds: [tabId]
  })
  const left = asleep('Fix the login', ITS_TAB) as { sessionId: string }
  fs.writeFileSync(
    openTabsFile(env),
    JSON.stringify({ tabs: [asleep('Write the docs', 'pty-another'), left] })
  )
  const settingsDir = path.join(env.userData, 'hooks', 'settings')
  fs.mkdirSync(settingsDir, { recursive: true })
  const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000)
  const [namedByTheJob, namedByNoJob] = [ITS_TAB, 'pty-last-run-no-job'].map((tabId) => {
    const file = path.join(settingsDir, `${tabId}.json`)
    fs.writeFileSync(file, '{}')
    fs.utimesSync(file, twoDaysAgo, twoDaysAgo)
    return file
  })
  const tabOfTheLastRun = spawn(
    path.join(env.fakeBin, 'claude'),
    ['--settings', namedByTheJob, '--resume', left.sessionId],
    { cwd: env.workspaces.a, env: env.launchEnv, stdio: ['pipe', 'ignore', 'ignore'] }
  )
  tabOfTheLastRun.stdin.write('/move-to-background\rrun the tests\r')
  await theOneJob(env.home)
  tabOfTheLastRun.kill('SIGKILL')
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    const rows = wsRows(page, 'ws-a')
    const itsSession = rows.filter({ hasText: 'Fix the login' })
    await expect(itsSession).toHaveClass(/\bst-idle\b/, within)
    const task = page.locator(`.ws-tab:has-text("Fix the login") + ${COPIES}`)
    await expect(task.locator('.ws-tab-title')).toHaveText('run the tests', within)
    await expect(task.locator('.ws-tab-sub')).toContainText(IN_THE_BACKGROUND)
    await expect(itsSession).toHaveClass(/\bst-idle\b/)
    await expect(rows).toHaveCount(3)
    expect(fs.existsSync(namedByNoJob)).toBe(false)
    expect(fs.existsSync(namedByTheJob)).toBe(true)
  } finally {
    await quitAndClose(app)
  }
})

for (const remote of [false, true]) {
  // CC§5
  test(`a worktree session ${remote ? 'on a machine over SSH ' : ''}is not closed for good while its /fork copy runs on in that worktree with no tab, nor is the copy itself: each refusal says why and the copy works on; once the copy is stopped, the close takes the session, the worktree and its branch`, async ({
    env
  }) => {
    test.setTimeout(remote ? REMOTE_CASE_TAKES_MS : LOCAL_CASE_TAKES_MS)
    seedSettings(env, { hintsOff: true })
    if (remote) installFakeRemote(env)
    const home = remote ? machineHome(env) : env.home
    const ws = remote ? REMOTE_WS_NAME : 'ws-a'
    const repo = remote ? remoteDir(env) : env.workspaces.a
    const itsTree = path.join('.claude', 'worktrees', 'done')
    const tree = path.join(repo, itsTree)
    const treeAsKoloftNamesIt = remote ? `${remoteKey(env)}/${itsTree}` : tree
    gitInit(repo)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      if (remote) await addRemoteWorkspace(page, env)
      await expect
        .poll(async () => (await wsMenuTexts(page, ws)).join(' | '), within)
        .toContain('New worktree session')
      const dlg = await openWorktreeSession(page, ws)
      await dlg.getByRole('textbox').click()
      await page.keyboard.type('done')
      await page.keyboard.press('Enter')
      await waitStartupTurnOver(page, ws)
      const parentTab = await tabOf(wsRows(page, ws).first())
      const parent = page.locator(`.ws-tab[data-tab-id="${parentTab}"]`)
      fs.rmSync(path.join(tree, 'NOTES.md'))

      theCopysFirstLineIs(home, '/busy')
      await runIn(page, centerTerm(page), '/fork try it with a cookie')
      const copy = wsRows(page, ws).filter({ hasText: '⑂' })
      await expect(copy).toHaveClass(/\bst-working\b/, within)
      await expect(copy.locator('.ws-tab-sub')).toContainText(`done ${IN_THE_BACKGROUND}`)
      const job = await theOneJob(home)
      const worksOnInTheWorktree = async (): Promise<void> => {
        expect((await theOneJob(home)).pid).toBe(job.pid)
        expect(fs.existsSync(tree)).toBe(true)
        await expect(copy).toHaveClass(/\bst-working\b/)
      }

      const dialog = page.locator('.modal', { hasText: 'Close session for good?' })
      const closeForGood = dialog.getByRole('button', { name: 'Close for good' })
      await sendShortcut(app, 'shortcut:close-session')
      await expect(dialog.locator('.close-left')).toHaveText(
        [
          `The session "${FAKE_SESSION_TITLE} ⑂ try it with a cookie" is still open in ${treeAsKoloftNamesIt}.`
        ],
        within
      )
      await expect(closeForGood).toHaveCount(0)
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await worksOnInTheWorktree()

      await switchToRow(page, copy)
      await tabOf(copy)
      await sendShortcut(app, 'shortcut:close-session')
      await expect(dialog.locator('.close-left')).toHaveText(
        ['it still runs in the background: stop it first, then close it'],
        within
      )
      await expect(closeForGood).toHaveCount(0)
      await dialog.getByRole('button', { name: 'Close tab only' }).click()
      await expect(copy).not.toHaveAttribute('data-tab-id', /.+/, within)
      await worksOnInTheWorktree()

      await pickInMenu(page, copy, 'Stop')
      await expect(copy).toHaveClass(/\bcold\b/, within)
      await switchToRow(page, parent)
      await sendShortcut(app, 'shortcut:close-session')
      await expect(closeForGood).toBeEnabled(within)
      await closeForGood.click()
      await expect(parent).toHaveCount(0, within)
      await expect.poll(() => fs.existsSync(tree), within).toBe(false)
      await expectBranchGone(repo, 'worktree-done')
    } finally {
      await quitAndClose(app)
      if (remote) killFakeRemote(env)
    }
  })
}

// CC§5
test('closing the tab of a scheduled run whose /fork copy is still at work leaves the worktree of the run and its branch, and the copy works on', async ({
  env
}) => {
  test.setTimeout(LOCAL_CASE_TAKES_MS)
  seedSettings(env, { hintsOff: true })
  gitInit(env.workspaces.a)
  seedClaudeTrust(env, [env.workspaces.a])
  fs.writeFileSync(
    path.join(env.userData, 'cron.json'),
    JSON.stringify({
      version: 1,
      jobs: [
        {
          id: 'nightly',
          workspacePath: env.workspaces.a,
          name: 'Nightly check',
          task: 'Check the build.',
          schedule: { kind: 'daily', at: '03:00' },
          permission: 'same',
          enabled: true,
          createdAt: 1,
          history: []
        }
      ]
    })
  )
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    const jobs = cronDialog(page)
    const openJobs = (): Promise<void> =>
      pickInMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }), 'Scheduled jobs')
    await openJobs()
    await jobs.locator('button.mini', { hasText: 'Run now' }).click()
    await expect(jobs.locator('.job-last')).toContainText('done — waiting for you', within)
    await page.keyboard.press('Escape')
    await expect(jobs).toHaveCount(0)

    const run = wsRows(page, 'ws-a').filter({ has: page.locator('.ws-tab-cron') })
    const runTab = await tabOf(run)
    await switchToRow(page, run)
    theCopysFirstLineIs(env.home, '/busy')
    await typeIn(page, runTab, '/fork try it with a cookie\r')
    const copy = wsRows(page, 'ws-a').and(page.locator(COPIES))
    await expect(copy).toHaveClass(/\bst-working\b/, within)
    const job = await theOneJob(env.home)
    const worktrees = path.join(env.workspaces.a, '.claude', 'worktrees')
    const [name, ...others] = fs.readdirSync(worktrees)
    expect(others).toEqual([])

    await sendShortcut(app, 'shortcut:close-tab')
    await expect(page.locator(`.ws-tab[data-tab-id="${runTab}"]`)).toHaveCount(0, within)
    await openJobs()
    await expect.poll(async () => (await histLines(page))[0]?.state, within).toBe('Closed by you')
    await page.waitForTimeout(ROOM_FOR_A_WRONG_WORKTREE_REMOVAL_MS)
    expect((await histLines(page))[0].folder).not.toContain('removed')
    expect(fs.existsSync(path.join(worktrees, name, '.git'))).toBe(true)
    expect(runGit(env.workspaces.a, 'branch', '--list', `worktree-${name}`)).toContain(name)
    expect((await theOneJob(env.home)).pid).toBe(job.pid)
    await expect(copy).toHaveClass(/\bst-working\b/)
  } finally {
    await quitAndClose(app)
  }
})

// CC§5
test('removing a workspace whose only running session is a /fork copy with no tab asks first and counts it; Cancel leaves the copy at work, and confirming ends it', async ({
  page,
  env
}) => {
  test.setTimeout(LOCAL_CASE_TAKES_MS)
  await waitBooted(page)
  await startSessionIn(page, 'ws-a')
  await waitStartupTurnOver(page, 'ws-a')
  theCopysFirstLineIs(env.home, '/busy')
  await runIn(page, centerTerm(page), '/fork try it with a cookie')
  const rows = wsRows(page, 'ws-a')
  const copy = rows.filter({ hasText: '⑂' })
  await expect(copy).toHaveClass(/\bst-working\b/, within)
  const job = await theOneJob(env.home)
  await pickInMenu(page, rows.first(), /^Close$/)
  await expect(rows.first()).toHaveClass(/\bcold\b/, within)

  const head = page.locator('.ws-head', { hasText: 'ws-a' })
  const dialog = page.locator('.modal', { hasText: 'Remove workspace' })
  await pickInMenu(page, head, 'Remove workspace')
  await expect(dialog).toContainText('1 running session will be closed')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(copy).toHaveClass(/\bst-working\b/)
  expect((await theOneJob(env.home)).pid).toBe(job.pid)

  await pickInMenu(page, head, 'Remove workspace')
  await dialog.getByRole('button', { name: 'Close & remove' }).click()
  await expect(head).toHaveCount(0, within)
  await expect.poll(() => processAlive(job.pid), within).toBe(false)
})

// CC§5
test('what a /fork copy does never reaches the tab it was made in: that tab keeps its own question and the notice Koloft left it while the copy ends a turn, and its own session after a /clear in the copy', async ({
  page,
  env
}) => {
  test.setTimeout(LOCAL_CASE_TAKES_MS)
  await waitBooted(page)
  await startSessionIn(page, 'ws-a')
  await waitStartupTurnOver(page, 'ws-a')
  const parent = wsRows(page, 'ws-a').first()
  const parentTab = await tabOf(parent)
  const parentId = (await boundSessionId(page, parentTab))!
  const said = (sessionId: string): string =>
    fs.readFileSync(transcriptFile(env.home, env.workspaces.a, sessionId), 'utf8')

  theCopysFirstLineIs(env.home, '/busy')
  await runIn(page, centerTerm(page), '/fork try it with a cookie')
  const copy = wsRows(page, 'ws-a').and(page.locator(COPIES))
  await expect(copy).toHaveClass(/\bst-working\b/, within)
  await expect(parent).toHaveClass(/\bst-waiting\b/)
  const job = await theOneJob(env.home)

  await typeIn(page, parentTab, '/ask Which colour?|Red|Blue\r')
  await expect(parent).toHaveClass(/\bst-approval\b/, within)
  const forTheParent = 'only the first session reads this'
  const notice = noticeFile(path.join(env.userData, 'hook-sessions'), parentTab)
  fs.writeFileSync(notice, noticeLine(forTheParent))
  endTheBusyTurnOf(env.home, job.sessionId)
  await expect(copy).toHaveClass(/\bst-waiting\b/, within)
  await expect(parent).toHaveClass(/\bst-approval\b/)
  await expect(parent.locator('.ws-tab-act')).toContainText('Which colour?')
  expect(said(job.sessionId)).not.toContain(forTheParent)
  await typeIn(page, parentTab, YES_KEY)
  await expect.poll(() => said(parentId), within).toContain(`Stop said: ${forTheParent}`)
  await expect(parent).toHaveClass(/\bst-waiting\b/, within)

  await switchToRow(page, copy)
  const copyTab = await tabOf(copy)
  await typeIn(page, copyTab, '/clear\r')
  await expect
    .poll(() => boundSessionId(page, copyTab), within)
    .toBe(await afterItsClear(env.home, job))
  expect(await boundSessionId(page, parentTab)).toBe(parentId)
  await expect(wsRows(page, 'ws-a')).toHaveCount(2)
  await expect(copy.locator('.ws-tab-sub')).toContainText(IN_THE_BACKGROUND)
})

async function afterItsClear(home: string, job: Job): Promise<string> {
  const now = (): string | undefined => runningJobs(home)[0]?.sessionId
  await expect.poll(now, within).not.toBe(job.sessionId)
  return now()!
}
