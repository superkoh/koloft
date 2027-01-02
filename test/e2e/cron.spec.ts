import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { test, expect, launchApp, osOutlets, quitAndClose } from './helpers/app'
import {
  addRemoteWorkspace,
  installCodexOnFakeRemote,
  installFakeRemote,
  installRemoteAgy,
  killFakeRemote,
  launchWithRemote,
  machineAgyApiCalls,
  machineAgyCalls,
  machineAgyGotToldByItsUser,
  machineClaudeTranscript,
  machineCodexLog,
  machineHome,
  noCommandLineOnTheMachineHolds,
  REMOTE_WS_NAME,
  remoteDir
} from './helpers/remote'
import {
  agyCalls,
  agyTranscriptOf,
  asleepOnlyAfterItsNudgeMs,
  installAgy,
  installCodex,
  ownersGemini,
  readsTheModelList,
  seedClaudeTrust,
  seedSettings,
  trustInAgy,
  type AgyCall,
  type E2EEnv
} from './helpers/env'
import {
  codexAnswers,
  codexCalls,
  codexPromptsSent,
  fakeCodexLog,
  type CodexWireLine
} from './helpers/codex'
import { holdTheQueueOfTurnsCutOffIn, promptsAnswered } from './helpers/codexQueue'
import { claudePromptsIn } from './helpers/workbench'
import { cronDialog, histLines, showJobs, shownHistLines, showRunHistory } from './helpers/cron'
import { expectBranchGone, runGit } from './helpers/gitFixture'
import {
  ENDED_FROM_OUTSIDE,
  appendedPrompt,
  auxIcon,
  centerTerm,
  clickAppMenuItem,
  closeMenu,
  encodeCwd,
  focusOwner,
  gitInit,
  killSession,
  landsOnTheWorkspaceRow,
  menuItemTexts,
  oneStillRunning,
  openMenu,
  openWorktreeSession,
  processAlive,
  readCalls,
  resumedId,
  sendShortcut,
  settingsOnDisk,
  startSessionIn,
  transcriptFile,
  waitBooted,
  terminalText,
  waitForCalls,
  wsRows,
  type ClaudeCall
} from './helpers/p1'
import {
  ATTENTION_REASON,
  type BackendId,
  type CronFile,
  type CronJob
} from '../../src/shared/types'
import { askOnlyWhatTheOwnerMustDecide } from '../../src/shared/cronHistory'
import { agentManifest } from '../../src/core/agent/registry'
import { nudgeWords } from '../../src/plugins/sessions/main/stoppedNudge'
import { FROM_KOLOFT } from '../../src/plugins/sessions/shared/messageOpenings'

const gitWhere = (slug: string): string =>
  `A new copy of the repo every time — .claude/worktrees/${slug}-<date>-<time>, ` +
  `branch worktree-${slug}-…. Your own files are never touched. When a run's tab closes, ` +
  `Koloft removes its folder and branch, unless they hold work not committed; its row in ` +
  `the sidebar still resumes it.`

async function openCron(page: Page, wsName: string): Promise<Locator> {
  await openMenu(page, page.locator('.ws-head', { hasText: wsName }))
  await page.locator('.menu .mi', { hasText: 'Scheduled jobs' }).click()
  const dlg = cronDialog(page)
  await expect(dlg).toBeVisible({ timeout: 15_000 })
  return dlg
}

async function closeCron(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(cronDialog(page)).toHaveCount(0)
}

function card(page: Page, name: string): Locator {
  return page.locator('.job-row').filter({
    has: page.locator('.job-name', {
      hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
    })
  })
}

type WhenSpec =
  | { kind: 'daily'; at: string }
  | { kind: 'weekly'; days: string[]; at: string }
  | { kind: 'every'; n: number; unit: 'minutes' | 'hours' }
  | { kind: 'once'; date: string; at: string }
  | { kind: 'after'; n: number; unit: 'minutes' | 'hours' }

interface JobSpec {
  agent?: 'Codex' | 'Antigravity'
  name: string
  task: string
  when?: WhenSpec
  model?: string
  effort?: string
  permission?: string
}

async function fillForm(dlg: Locator, spec: JobSpec): Promise<void> {
  if (spec.agent) await dlg.locator('.chip', { hasText: new RegExp(`^${spec.agent}$`) }).click()
  await dlg.locator('input[aria-label="Name"]').fill(spec.name)
  await dlg.locator('[aria-label="What to run"]').fill(spec.task)
  const when: WhenSpec = spec.when ?? { kind: 'daily', at: '21:00' }
  if (when.kind === 'daily') {
    await dlg.locator('.chip', { hasText: 'Every day' }).click()
    await dlg.locator('input[aria-label="at"]').fill(when.at)
  } else if (when.kind === 'weekly') {
    await dlg.locator('.chip', { hasText: 'Pick days' }).click()
    for (const d of when.days) await dlg.locator('.chip.day', { hasText: d }).click()
    await dlg.locator('input[aria-label="at"]').fill(when.at)
  } else if (when.kind === 'once') {
    await dlg.locator('.chip', { hasText: /^Once$/ }).click()
    await dlg.locator('input[aria-label="on"]').fill(when.date)
    await dlg.locator('input[aria-label="at"]').fill(when.at)
  } else {
    const [chip, label] =
      when.kind === 'every' ? ['Repeat every', 'Repeat every'] : ['After each run', 'Wait']
    await dlg.locator('.chip', { hasText: chip }).click()
    await dlg.locator(`input[aria-label="${label}"]`).fill(String(when.n))
    await dlg.locator('select[aria-label="unit"]').selectOption(when.unit)
  }
  if (spec.model) await dlg.locator('.chip', { hasText: spec.model }).click()
  if (spec.effort) await dlg.locator('.chip', { hasText: spec.effort }).click()
  if (spec.permission) await dlg.locator('.chip', { hasText: spec.permission }).click()
}

async function createJob(page: Page, dlg: Locator, spec: JobSpec): Promise<void> {
  await dlg.locator('button.mini', { hasText: 'New job' }).click()
  await expect(dlg.locator('.fgrid')).toBeVisible()
  await fillForm(dlg, spec)
  await dlg.locator('.modal-foot .btn-primary').click()
  await expect(dlg.locator('.fgrid')).toHaveCount(0)
  await expect(card(page, spec.name)).toHaveCount(1)
}

async function clickRunNow(page: Page, name: string): Promise<void> {
  await card(page, name).locator('button.mini', { hasText: 'Run now' }).click()
}

function toastMsg(page: Page): Locator {
  return page.locator('.toast .toast-msg')
}

function jobSwitch(page: Page, name: string): Locator {
  return page.locator(`input.switch[aria-label="${name} on"]`)
}

async function expectAClosingRunsFirstMessage(
  sent: () => unknown[],
  backend: BackendId,
  timeout: number
): Promise<void> {
  const first = (): string | undefined =>
    sent().find((s): s is string => typeof s === 'string' && s.startsWith('Last run of this task'))
  const agent = agentManifest(backend)
  await expect
    .poll(() => first()?.split('\n\n'), { timeout })
    .toEqual([
      expect.stringMatching(
        /^Last run of this task: 2026-11-18T05:00[+-]\d\d:\d\d, session s-last-run\.$/
      ),
      'look around',
      ...(agent.flags.asksWhatTheOwnerMustDecideWhenItsTaskSaysTo
        ? [askOnlyWhatTheOwnerMustDecide(agent.questionToolName)]
        : [])
    ])
}

function runTree(root: string, wt: string): string {
  return path.join(root, '.claude', 'worktrees', wt)
}

function branchOf(root: string, wt: string): string {
  return runGit(root, 'branch', '--list', `worktree-${wt}`).trim()
}

function storePath(env: E2EEnv): string {
  return path.join(env.userData, 'cron.json')
}

function readStore(env: E2EEnv): CronFile | null {
  try {
    return JSON.parse(fs.readFileSync(storePath(env), 'utf8')) as CronFile
  } catch {
    return null
  }
}

async function storedJobs(env: E2EEnv, count: number): Promise<CronJob[]> {
  await expect.poll(() => readStore(env)?.jobs.length ?? -1, { timeout: 15_000 }).toBe(count)
  return readStore(env)!.jobs
}

function cronRows(page: Page, wsName: string): Locator {
  return wsRows(page, wsName).filter({ has: page.locator('.ws-tab-cron') })
}

function plainRows(page: Page, wsName: string): Locator {
  return wsRows(page, wsName).filter({ hasNot: page.locator('.ws-tab-cron') })
}

function nextRow(page: Page, wsName: string): Locator {
  return page
    .locator('.ws')
    .filter({ has: page.locator('.ws-head', { hasText: wsName }) })
    .locator('.ws-next')
}

async function tabDisplays(page: Page): Promise<string[]> {
  return page
    .locator('.terminals .term-wrap')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).style.display))
}

const EVERY_MINUTE_DUE_PLUS_TICK_MS = 120_000
const DUE_PLUS_WINDOW_FIRST_TICKS_MS = 150_000
const A_LATER_END_OF_THE_FINISHED_RUN_WOULD_HAVE_SHOWN_BY_MS = 5_000
const ROOM_FOR_A_WRONG_WORKTREE_REMOVAL_MS = 5_000
const CLOSE_RECHECK_MS = 2_000
const A_COMMAND_ONLY_WAITS_AFTER_MS = 6_000
const A_SHELL_COUNTS_QUIET_AFTER_MORE_THAN_HALF_THE_5S_SCAN_MS = 6_000
const A_QUIET_SHELL_ONLY_WAITS_AFTER_MS =
  2 * A_SHELL_COUNTS_QUIET_AFTER_MORE_THAN_HALF_THE_5S_SCAN_MS
const A_LEFT_WAITING_CASE_TAKES_AT_MOST_MS = 300_000
const A_HELPER_OUTLASTS_ITS_RUNS_TURN_MS = 15_000
const SEVERAL_CLOSE_CHECKS_MS = CLOSE_RECHECK_MS * 4
const A_CHECK_THAT_NEVER_COMES_IN_THIS_TEST_MS = 600_000
const TUI_GIVES_UP_ON_A_QUESTION_MS = 1_500
const ONE_MINUTE_LESS_THE_POLL_LAG_MS = 55_000
const A_RUN_CLOSES_ITSELF_WITHIN_MS = 90_000
const TIME_TO_FILL_THE_FORM_MS = 90_000
const CLEAR_OF_ANY_MISS_IN_THIS_TEST_MS = 30 * 60_000
const WAITING_TO_IDLE_MS = 1000
const IDLE_TO_SLEEP_MS = 3000
const LEFT_ALONE_BEFORE_KOLOFT_TELLS_IT_TO_ASK_MS = 3000
const ASKING_TO_ASLEEP_MS = asleepOnlyAfterItsNudgeMs(LEFT_ALONE_BEFORE_KOLOFT_TELLS_IT_TO_ASK_MS)
const ANOTHER_ROUND_OF_IDLE_SLEEP_MS = WAITING_TO_IDLE_MS + IDLE_TO_SLEEP_MS * 2

async function waitTurnStopSoTheTranscriptExistsBeforeClose(
  page: Page,
  name: string
): Promise<void> {
  await expect
    .poll(() => card(page, name).locator('.job-last').innerText(), {
      timeout: 90_000
    })
    .toContain('done — waiting for you')
}

async function waitTurnDoneThenTheRowCatchesUpBeforeClosingIt(
  page: Page,
  name: string,
  row: Locator
): Promise<void> {
  await waitTurnStopSoTheTranscriptExistsBeforeClose(page, name)
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
}

async function waitColdRowMarkedBeforeRunNowSoTheCountsAfterMeanSomething(
  page: Page
): Promise<void> {
  await expect(wsRows(page, 'ws-a')).toHaveCount(1, { timeout: 30_000 })
  await expect(cronRows(page, 'ws-a')).toHaveCount(1, { timeout: 30_000 })
}

async function waitRunStateBound(row: Locator): Promise<void> {
  await expect(row).toHaveClass(/\bst-(working|waiting)\b/, { timeout: 60_000 })
}

// CC§9 ADR-0026
function trustClaudeOnTheMachine(env: E2EEnv): void {
  fs.writeFileSync(
    path.join(machineHome(env), '.claude.json'),
    JSON.stringify({ projects: { [remoteDir(env)]: { hasTrustDialogAccepted: true } } })
  )
}

async function launchLocalOrRemote(
  env: E2EEnv,
  remote: boolean | undefined
): Promise<{ app: ElectronApplication; page: Page }> {
  if (remote) return launchWithRemote(env)
  const app = await launchApp(env)
  return { app, page: await app.firstWindow() }
}

function untilThere(env: E2EEnv, file: string): string {
  return `while [ ! -f ${path.join(env.home, file)} ]; do sleep 0.2; done`
}

const RUN_BOUND = 'run-bound'

function onceTheRunIsBound(env: E2EEnv, command: string): string {
  return `${untilThere(env, RUN_BOUND)}; ${command}`
}

async function letTheRunGoOnOnceItIsBound(page: Page, env: E2EEnv, wsName: string): Promise<void> {
  await expect(cronRows(page, wsName)).toHaveClass(/\bst-(working|waiting)\b/, {
    timeout: 120_000
  })
  fs.writeFileSync(path.join(env.home, RUN_BOUND), '')
}

const startAKidOn = (backend: BackendId): string =>
  `koloft session new --backend ${backend} --name kid -- hello`

const START_A_KID = startAKidOn('claude')

async function createClosingJob(dlg: Locator, spec: JobSpec): Promise<void> {
  await dlg.locator('button.mini', { hasText: 'New job' }).click()
  await fillForm(dlg, spec)
  await dlg.locator('.chip', { hasText: 'Close it' }).click()
  await dlg.locator('.modal-foot .btn-primary').click()
}

function kidsToStart(runBackend: BackendId): { backend: BackendId; titled: string }[] {
  const claudeKid = { backend: 'claude' as const, titled: '' }
  if (runBackend === 'claude') return [claudeKid]
  return [
    claudeKid,
    { backend: runBackend, titled: ', the session it started is of the same agent as the run' }
  ]
}

function startAKidOnlyInTheFirstRun(env: E2EEnv, backend: BackendId = 'claude'): string {
  const once = path.join(env.home, 'kid-started')
  return `[ -f ${once} ] || { touch ${once}; ${onceTheRunIsBound(env, startAKidOn(backend))}; }`
}

const HELD_BY_THE_KID = 'done — 1 session it started is still open'
const KEPT_FOR_THE_SESSION_IT_STARTED =
  'with "Close it" on, a run whose own turn has ended stays open and says why while a session it started is still in the list, even once that session’s turn has ended; it does not hold the next run, the job card keeps naming it as an earlier run meanwhile, and it closes for good once that session is closed for good'

async function histStates(page: Page): Promise<string[]> {
  return (await histLines(page)).map((l) => l.state)
}

const HELD_FROM_THE_MOMENT_THE_RELAUNCH_REOPENS_IT =
  'with "Close it" on, a run held by a session it started says so on its card and in History from the moment the relaunch reopens it, never "closing" first'

async function theRunIsHeldByTheSessionItStarted(
  page: Page,
  env: E2EEnv,
  wsName: string,
  job: string
): Promise<void> {
  await letTheRunGoOnOnceItIsBound(page, env, wsName)
  const kidRow = plainRows(page, wsName).filter({ hasText: 'kid' })
  await expect(kidRow).toHaveClass(/\bst-waiting\b/, { timeout: 120_000 })
  fs.writeFileSync(path.join(env.home, 'go-run'), '')
  await expect(card(page, job).locator('.job-last')).toContainText(HELD_BY_THE_KID, {
    timeout: 90_000
  })
}

async function relaunchAndSeeTheRunHeldFromTheStart(
  env: E2EEnv,
  wsName: string,
  job: string
): Promise<void> {
  env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(A_CHECK_THAT_NEVER_COMES_IN_THIS_TEST_MS)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await openCron(page, wsName)
    const last = card(page, job).locator('.job-last')
    const seen = new Set<string>()
    await expect
      .poll(
        async () => {
          const words = [await last.innerText(), ...(await histStates(page))].join(' | ')
          seen.add(words)
          return words
        },
        { timeout: 120_000, intervals: [50] }
      )
      .toContain('Done — 1 session it started is still open')
    await expect(last).toContainText(HELD_BY_THE_KID)
    expect([...seen].filter((words) => /closing/i.test(words))).toEqual([])
  } finally {
    await quitAndClose(app)
  }
}

async function theRunWaitsForTheSessionItStartedThenClosesItself(
  page: Page,
  env: E2EEnv,
  wsName: string,
  job: string,
  kidBackend: BackendId = 'claude'
): Promise<void> {
  await letTheRunGoOnOnceItIsBound(page, env, wsName)
  const kidRow = plainRows(page, wsName).filter({ hasText: 'kid' })
  await expect(kidRow).toHaveClass(/\bst-waiting\b/, { timeout: 120_000 })
  const kidTab = await kidRow.getAttribute('data-tab-id')
  const sessions = await page.evaluate(() => window.api.sessions.list())
  expect(sessions.find((s) => s.tabId === kidTab)?.backendId).toBe(kidBackend)
  fs.writeFileSync(path.join(env.home, 'go-run'), '')
  const last = card(page, job).locator('.job-last')
  await expect(last).toContainText(HELD_BY_THE_KID, { timeout: 90_000 })
  await page.waitForTimeout(SEVERAL_CLOSE_CHECKS_MS)
  await expect(last).toContainText(HELD_BY_THE_KID)
  await expect(cronRows(page, wsName)).toHaveCount(1)

  await clickRunNow(page, job)
  await expect
    .poll(() => histStates(page), { timeout: 120_000 })
    .toEqual(['Done — 1 session it started is still open', 'Done — closed itself'])
  await expect(cronRows(page, wsName)).toHaveCount(1)
  await expect(last).toContainText(HELD_BY_THE_KID)

  await closeCron(page)
  await openMenu(page, kidRow)
  await page.locator('.menu .mi', { hasText: /^Close$/ }).click()
  await expect(kidRow).toHaveClass(/\bcold\b/, { timeout: 60_000 })
  await openMenu(page, kidRow)
  await page.locator('.menu .mi', { hasText: 'Remove from list' }).click()
  await expect(kidRow).toHaveCount(0, { timeout: 30_000 })

  await openCron(page, wsName)
  await expect
    .poll(() => histStates(page), { timeout: 90_000 })
    .toEqual(['Done — closed itself', 'Done — closed itself'])
  await expect(cronRows(page, wsName)).toHaveCount(0)
}

const THE_RUN_WAITING_ON_WHAT_IT_LEFT =
  'with "Close it" on, a run whose turn ended leaving only background work that waits stays open and says once what it waits on, does not hold the next run, and closes for good once that work is gone'

type EndWhatItLeft = (page: Page, env: E2EEnv, tabs: string[]) => Promise<void>

const stopEverythingItLeftWaiting: EndWhatItLeft = async (page, _env, tabs) => {
  for (const tab of tabs)
    await page.evaluate((id) => window.api.terminal.write(id, '/loop-stop\r'), tab)
}

async function theRunWaitingOnWhatItLeftLetsTheNextRunGo(
  app: ElectronApplication,
  page: Page,
  env: E2EEnv,
  wsName: string,
  job: string,
  left: { waits: string; endIt?: EndWhatItLeft }
): Promise<void> {
  await clickRunNow(page, job)
  const stillWaiting = expect.stringMatching(new RegExp(`^Done — still waiting on ${left.waits}`))
  await expect.poll(() => histStates(page), { timeout: 120_000 }).toEqual([stillWaiting])
  await expect(card(page, job).locator('.job-last')).toContainText('done — still waiting on ')

  await clickRunNow(page, job)
  await expect
    .poll(() => histStates(page), { timeout: 120_000 })
    .toEqual([stillWaiting, stillWaiting])
  const notClosed = (await osOutlets(app)).notifications.filter((n) =>
    n.body.startsWith('Finished, but not closed')
  )
  const oncePerRun = {
    title: job,
    body: expect.stringMatching(
      new RegExp(`^Finished, but not closed — still waiting on ${left.waits}`)
    )
  }
  expect(notClosed).toEqual([oncePerRun, oncePerRun])
  const tabs = await page.evaluate(async () =>
    (await window.api.cron.list()).live.map((l) => l.tabId)
  )
  expect(tabs).toHaveLength(2)
  if (!left.endIt) return

  await closeCron(page)
  await left.endIt(page, env, tabs)
  await expect(cronRows(page, wsName)).toHaveCount(0, { timeout: 120_000 })
  await openCron(page, wsName)
  await expect
    .poll(() => histStates(page), { timeout: 30_000 })
    .toEqual(['Done — closed itself', 'Done — closed itself'])
}

function readIfThere(file: string): string {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

const A_TURN_STILL_UNDER_WAY_AT_QUIT_MS = '120000'

function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function unpaddedHour(at: string): string {
  const [h, m] = at.split(':')
  return `${Number(h)}:${m}`
}

async function waitNewCall(env: E2EEnv, before: number, timeout = 60_000): Promise<ClaudeCall> {
  const calls = await waitForCalls(env, before + 1, timeout)
  return calls[calls.length - 1]
}

const promptOf = (call: ClaudeCall): string => appendedPrompt(call)!

function worktreeOf(call: ClaudeCall): string {
  const i = call.argv.indexOf('-w')
  return i >= 0 ? call.argv[i + 1] : ''
}

const LONGER_THAN_ANY_ONE_TEST_MS = '1000000'
const endsItsBusyTurn = (env: E2EEnv, { sessionId }: ClaudeCall): void =>
  fs.writeFileSync(path.join(env.home, `fake-claude-busy-over-${sessionId}`), '')
const TOLD_TO_CARRY_ON = 'Koloft restarted while this scheduled run was working'

test.describe('Scheduled jobs · main flow (edge cases in cron-edge.spec.ts)', () => {
  test.beforeEach(({ env }) => seedClaudeTrust(env, [env.workspaces.a, env.workspaces.b]))

  test('BB-M01: the workspace menu has a Scheduled jobs… item, and it opens the dialog', async ({
    env
  }) => {
    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      expect(await menuItemTexts(page)).toEqual(
        expect.arrayContaining(['Session defaults…', 'Scheduled jobs…', 'Remove workspace'])
      )
      const shape = await page
        .locator('.menu')
        .evaluate((el) =>
          Array.from(el.children).map((c) => (c.classList.contains('sep') ? 'sep' : 'mi'))
        )
      expect(shape).toEqual(['mi', 'mi', 'mi', 'mi', 'mi', 'sep', 'mi'])

      await page.locator('.menu .mi', { hasText: 'Scheduled jobs' }).click()
      await expect(cronDialog(page)).toBeVisible()
      await expect(cronDialog(page).locator('.modal-header')).toHaveText('Scheduled jobs · ws-a')
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('BB-M02: a job is created through the form and read back in words', async ({ env }) => {
    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await expect(dlg.locator('.job-row')).toHaveCount(0)

      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await expect(dlg.locator('.modal-header')).toHaveText('Scheduled jobs · ws-a · new')
      await expect(dlg.locator('.fnote')).toHaveText(gitWhere('job'))

      await dlg.locator('input[aria-label="Name"]').fill('Nightly report')
      await expect(dlg.locator('.fnote')).toHaveText(gitWhere('nightly-report'))

      await dlg.locator('[aria-label="What to run"]').fill('/daily-report')
      await dlg.locator('.chip', { hasText: 'Every day' }).click()
      await dlg.locator('input[aria-label="at"]').fill('21:00')
      // PLATFORM§24
      expect(
        await dlg.locator('input[aria-label="at"]').evaluate((e) => getComputedStyle(e).colorScheme)
      ).toBe('dark')
      await dlg.locator('.chip', { hasText: 'Default' }).click()
      await dlg.locator('.chip', { hasText: 'Same as my other sessions' }).click()
      await dlg.locator('.modal-foot .btn-primary').click()

      await expect(dlg.locator('.fgrid')).toHaveCount(0)
      await expect(dlg.locator('.modal-header')).toHaveText('Scheduled jobs · ws-a')

      const c = card(page, 'Nightly report')
      await expect(c).toHaveCount(1)
      await expect(c.locator('.job-name')).toHaveText('Nightly report')
      await expect(c.locator('.job-task')).toHaveText('/daily-report')
      await expect(c.locator('.job-when')).toHaveText(
        /^Every day at 21:00 · next (today|tomorrow) 21:00$/
      )
      await expect(c.locator('.job-last')).toHaveText('never run')
      await expect(jobSwitch(page, 'Nightly report')).toBeChecked()

      const [job] = await storedJobs(env, 1)
      expect(job.schedule).toEqual({ kind: 'daily', at: '21:00' })
      expect(Object.prototype.hasOwnProperty.call(job, 'model')).toBe(false)
      expect(job.permission).toBe('same')
      expect(job.enabled).toBe(true)
      expect(job.history).toEqual([])

      await c.locator('button.ibtn[aria-label="Edit Nightly report"]').click()
      await expect(dlg.locator('.modal-header')).toHaveText('Scheduled jobs · ws-a · edit')
      await expect(dlg.locator('input[aria-label="Name"]')).toHaveValue('Nightly report')
      await expect(dlg.locator('[aria-label="What to run"]')).toHaveValue('/daily-report')
      await expect(dlg.locator('input[aria-label="at"]')).toHaveValue('21:00')
      await expect(dlg.locator('.chip', { hasText: 'Every day' })).toHaveClass(/\bon\b/)
      await expect(dlg.locator('.chip', { hasText: 'Default' })).toHaveClass(/\bon\b/)
      await expect(dlg.locator('.chip', { hasText: 'Same as my other sessions' })).toHaveClass(
        /\bon\b/
      )
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('BB-M31: a once job and an after-each-run job are created through the form and read back in words; picking After each run turns on "Close it"', async ({
    env
  }) => {
    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      const now = new Date()
      const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 12)
      const date = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`
      await createJob(page, dlg, {
        name: 'Release check',
        task: '/release-check',
        when: { kind: 'once', date, at: '09:00' }
      })
      await expect(card(page, 'Release check').locator('.job-when')).toHaveText(
        /^Once on \d+ \w{3} \d{4} at 9:00 · next tomorrow 09:00$/
      )

      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await expect(dlg.locator('.chip.on', { hasText: 'Leave it open' })).toHaveCount(1)
      await dlg.locator('.chip', { hasText: 'After each run' }).click()
      await expect(dlg.locator('.chip.on', { hasText: 'Close it' })).toHaveCount(1)
      await dlg.locator('.chip', { hasText: 'Every day' }).click()
      await expect(dlg.locator('.chip.on', { hasText: 'Leave it open' })).toHaveCount(1)
      await fillForm(dlg, {
        name: 'Push issues',
        task: '/issue-advance',
        when: { kind: 'after', n: 2, unit: 'hours' }
      })
      await expect(dlg.locator('.chip.on', { hasText: 'Close it' })).toHaveCount(1)
      await dlg.locator('.modal-foot .btn-primary').click()
      await expect(card(page, 'Push issues').locator('.job-when')).toHaveText(
        /^2 hours after each run ends · next (today|tomorrow) \d\d:\d\d$/
      )

      const jobs = await storedJobs(env, 2)
      expect(jobs[0]).toMatchObject({ schedule: { kind: 'once', date, at: '09:00' } })
      expect(jobs[1]).toMatchObject({
        schedule: { kind: 'after', n: 2, unit: 'hours' },
        autoClose: true,
        waitFrom: expect.any(Number)
      })
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('BB-M03: Run now starts a real session in a fresh worktree, behind your work', async ({
    env
  }) => {
    test.setTimeout(120_000)
    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      await startSessionIn(page, 'ws-a')
      const rows = wsRows(page, 'ws-a')
      await expect(rows).toHaveCount(1)
      const before = readCalls(env).length

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, { name: 'Nightly report', task: '/daily-report' })
      await clickRunNow(page, 'Nightly report')
      await expect(page.locator('.modal.wspicker, .modal.worktreesess')).toHaveCount(0)
      await expect(toastMsg(page)).toHaveText('⏰ Nightly report started')
      await closeCron(page)

      await expect(rows).toHaveCount(2, { timeout: 60_000 })
      await expect(cronRows(page, 'ws-a')).toHaveCount(1)

      const call = await waitNewCall(env, before)
      const wt = worktreeOf(call)
      expect(wt).toMatch(/^nightly-report-/)
      await expect(cronRows(page, 'ws-a').locator('.ws-tab-sub')).toHaveText(wt, {
        timeout: 30_000
      })
      expect(
        fs.statSync(path.join(env.workspaces.a, '.claude', 'worktrees', wt)).isDirectory()
      ).toBe(true)

      await expect(plainRows(page, 'ws-a')).toHaveClass(/\bactive\b/)
      await expect(page.locator('.ws .ws-tab.active .ws-tab-cron')).toHaveCount(0)
      await expect.poll(() => tabDisplays(page), { timeout: 30_000 }).toEqual(['block', 'none'])

      expect(call.argv).toContain('--session-id')
      expect(call.argv[call.argv.indexOf('--name') + 1]).toBe('Nightly report')
    } finally {
      await app.close().catch(() => {})
    }
  })

  test("BB-M04: the run's first message is the task text", async ({ env }) => {
    test.setTimeout(120_000)
    const TASK = '/daily-report please "quote" $HOME'
    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, { name: 'Nightly report', task: TASK })
      await clickRunNow(page, 'Nightly report')

      const call = await waitNewCall(env, 0)
      expect(call.firstPrompt).toBe(TASK)

      // CC§2
      const jsonl = path.join(
        env.home,
        '.claude',
        'projects',
        encodeCwd(env.workspaces.a),
        `${call.sessionId}.jsonl`
      )
      await expect
        .poll(
          () => {
            try {
              return fs
                .readFileSync(jsonl, 'utf8')
                .split('\n')
                .filter(Boolean)
                .map((l) => JSON.parse(l) as { type?: string; message?: { content?: unknown } })
                .some((r) => r.type === 'user' && r.message?.content === TASK)
            } catch {
              return false
            }
          },
          { timeout: 40_000 }
        )
        .toBe(true)
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('BB-M05: a finished run waits for you', async ({ env }) => {
    test.setTimeout(120_000)
    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, { name: 'Nightly report', task: '/daily-report' })
      await clickRunNow(page, 'Nightly report')

      const call = await waitNewCall(env, 0)
      const wt = worktreeOf(call)
      const row = cronRows(page, 'ws-a')
      await expect(row).toHaveCount(1, { timeout: 60_000 })
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })

      await page.waitForTimeout(A_LATER_END_OF_THE_FINISHED_RUN_WOULD_HAVE_SHOWN_BY_MS)
      await expect(row).toHaveClass(/\bst-waiting\b/)
      await expect.poll(() => tabDisplays(page), { timeout: 15_000 }).toHaveLength(1)

      await expect(card(page, 'Nightly report').locator('.job-last')).toContainText(
        'done — waiting for you'
      )
      await expect
        .poll(async () => (await histLines(page))[0]?.state, { timeout: 20_000 })
        .toBe('Done — waiting for you')
      expect((await histLines(page))[0].wt).toBe(` · ${wt}`)
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('BB-M35: a run whose agent is killed after the run started reads Agent quit in History, with how it ended, not Closed by you', async ({
    env
  }) => {
    test.setTimeout(120_000)
    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, { name: 'Nightly report', task: '/daily-report' })
      await clickRunNow(page, 'Nightly report')

      const call = await waitNewCall(env, 0)
      await expect(cronRows(page, 'ws-a')).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      killSession(call.pid, env)

      await expect
        .poll(async () => (await histLines(page))[0]?.state, { timeout: 20_000 })
        .toMatch(/^Agent quit — killed \(signal \d+\)$/)
      await expect(card(page, 'Nightly report').locator('.job-last')).toContainText('agent quit')
    } finally {
      await quitAndClose(app)
    }
  })

  test('BB-M34: a run whose agent dies after the run started keeps its tab with its last screen and its folder, as any session tab does, and closing the tab lets the folder go', async ({
    env
  }) => {
    test.setTimeout(120_000)
    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, { name: 'Nightly report', task: '/daily-report' })
      await clickRunNow(page, 'Nightly report')

      const call = await waitNewCall(env, 0)
      const wt = worktreeOf(call)
      const tree = runTree(env.workspaces.a, wt)
      const row = cronRows(page, 'ws-a')
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      killSession(call.pid, env)

      await expect(row.locator('.ws-tab-act')).toHaveText(ENDED_FROM_OUTSIDE, { timeout: 20_000 })
      await expect(row.locator('.ws-tab-sub')).toContainText(/killed \(signal \d+\)/)
      await expect.poll(() => tabDisplays(page)).toHaveLength(1)
      await expect
        .poll(async () => (await histLines(page))[0]?.state, { timeout: 20_000 })
        .toMatch(/^Agent quit — killed \(signal \d+\)$/)
      await page.waitForTimeout(ROOM_FOR_A_WRONG_WORKTREE_REMOVAL_MS)
      expect(fs.existsSync(tree)).toBe(true)
      expect((await histLines(page))[0].folder).toBe('')
      await closeCron(page)

      await row.click()
      await expect(row).toHaveClass(/\bactive\b/)
      await sendShortcut(app, 'shortcut:close-tab')

      await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)
      await expectBranchGone(env.workspaces.a, `worktree-${wt}`)
      await openCron(page, 'ws-a')
      await expect
        .poll(async () => (await histLines(page))[0], { timeout: 20_000 })
        .toMatchObject({ state: expect.stringMatching(/^Agent quit/), folder: ' · folder removed' })
    } finally {
      await quitAndClose(app)
    }
  })

  test('BB-M36: ⇧⌘R on the kept tab of a run whose agent died resumes the same session in the same folder as an ordinary session, History keeps the one Agent quit line, and the folder goes once that session is closed', async ({
    env
  }) => {
    test.setTimeout(180_000)
    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, { name: 'Nightly report', task: '/daily-report' })
      await clickRunNow(page, 'Nightly report')

      const call = await waitNewCall(env, 0)
      const tree = runTree(env.workspaces.a, worktreeOf(call))
      const row = cronRows(page, 'ws-a')
      await waitTurnDoneThenTheRowCatchesUpBeforeClosingIt(page, 'Nightly report', row)
      killSession(call.pid, env)
      await expect(row.locator('.ws-tab-sub')).toContainText(/killed \(signal \d+\)/, {
        timeout: 20_000
      })
      await closeCron(page)

      const before = readCalls(env).length
      await row.click()
      await expect(row).toHaveClass(/\bactive\b/)
      await sendShortcut(app, 'shortcut:restart-session')
      const resume = await waitNewCall(env, before)
      expect(resumedId(resume)).toBe(call.sessionId)
      expect(fs.realpathSync(resume.effectiveCwd ?? resume.cwd)).toBe(fs.realpathSync(tree))
      await waitRunStateBound(row)
      await expect(row.locator('.ws-tab-sub')).not.toContainText('killed')
      await expect.poll(() => tabDisplays(page)).toHaveLength(1)

      await openCron(page, 'ws-a')
      const lines = await histLines(page)
      expect(lines).toHaveLength(1)
      expect(lines[0].state).toMatch(/^Agent quit — killed \(signal \d+\)$/)
      await closeCron(page)

      await page.waitForTimeout(ROOM_FOR_A_WRONG_WORKTREE_REMOVAL_MS)
      expect(fs.existsSync(tree)).toBe(true)
      fs.rmSync(path.join(tree, 'NOTES.md'), { force: true })
      await sendShortcut(app, 'shortcut:close-tab')
      await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)
      await openCron(page, 'ws-a')
      await expect
        .poll(async () => (await histLines(page))[0]?.folder, { timeout: 20_000 })
        .toBe(' · folder removed')
    } finally {
      await quitAndClose(app)
    }
  })

  test('a "Close it" run that closes itself once its turn ends is not nudged, and nudges.log says why under its session', async ({
    env
  }) => {
    test.setTimeout(180_000)
    gitInit(env.workspaces.a)
    env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const dlg = await openCron(page, 'ws-a')
      await createClosingJob(dlg, { name: 'Push issues', task: 'Look at the issues' })
      await clickRunNow(page, 'Push issues')
      const call = await waitNewCall(env, 0)
      await expect
        .poll(async () => (await histLines(page))[0]?.state, {
          timeout: A_RUN_CLOSES_ITSELF_WITHIN_MS
        })
        .toBe('Done — closed itself')
      const log = path.join(env.userData, 'nudges.log')
      const notesOfItsSession = (): string[] =>
        (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n') : [])
          .filter((l) => l.includes(call.sessionId!))
          .map((l) => l.slice(l.indexOf(call.sessionId!) + call.sessionId!.length + 1))
      await expect.poll(notesOfItsSession).toEqual(['not told: closed itself once done'])
      expect(readIfThere(path.join(env.home, WHAT_AGENT_WAS_TOLD.claude))).toBe('')
    } finally {
      await quitAndClose(app)
    }
  })

  const NUDGE_AFTER_MS = 3_000
  const WHAT_AGENT_WAS_TOLD: Record<BackendId, string> = {
    claude: 'fake-claude-peer.jsonl',
    codex: 'fake-codex-wire.jsonl',
    agy: 'fake-agy-api.jsonl'
  }
  const timesToldNotClosed = (backend: BackendId, home: string, why: string): number => {
    const file = path.join(home, WHAT_AGENT_WAS_TOLD[backend])
    const text = readIfThere(file)
    const words = nudgeWords(
      { ask: 'about-not-closing', why },
      agentManifest(backend).questionToolName
    )
    return text.split(words).length - 1
  }

  const BACKGROUND_WORK_ENDS_ONCE_THERE = 'go-bg'
  type AgentWay = Omit<HeldOpenKind, 'agent' | 'remote' | 'setUp'>
  const CLAUDE_RUN: AgentWay = {
    backend: 'claude',
    shell: '/run',
    fails: {
      task: '/rate-limited',
      because: 'API Error: Request rejected (429)',
      prepare: (home) => fs.writeFileSync(path.join(home, 'fake-claude-busy-ms'), '1000')
    },
    leavesBackgroundWork: (env) =>
      `/bg-reported ${path.join(env.home, BACKGROUND_WORK_ENDS_ONCE_THERE)}`
  }
  const aCommandLeftRunning = (env: E2EEnv): string =>
    `/bg ${untilThere(env, BACKGROUND_WORK_ENDS_ONCE_THERE)}`
  const CODEX_RUN: AgentWay = {
    backend: 'codex',
    shell: '/sh',
    fails: {
      task: '/stream-drops',
      because:
        'stream disconnected before completion: Transport error: network error: error decoding response body',
      prepare: (home) => fs.writeFileSync(path.join(home, 'fake-codex-busy-ms'), '2000')
    },
    leavesBackgroundWork: aCommandLeftRunning
  }
  const AGY_RUN: AgentWay = {
    backend: 'agy',
    shell: '/bash',
    permission: 'Never ask',
    fails: { task: '/speak-then-fail', because: 'Error 500' },
    leavesBackgroundWork: aCommandLeftRunning
  }
  interface HeldOpenKind {
    agent?: NonNullable<JobSpec['agent']>
    backend: BackendId
    remote?: true
    setUp: (env: E2EEnv) => void
    shell: string
    permission?: string
    fails: { task: string; because: string; prepare?: (home: string) => void }
    leavesBackgroundWork: (env: E2EEnv) => string
  }
  const HELD_OPEN_NUDGE_KINDS: HeldOpenKind[] = [
    { ...CLAUDE_RUN, setUp: (env) => gitInit(env.workspaces.a) },
    {
      ...CODEX_RUN,
      agent: 'Codex',
      setUp: (env) => {
        installCodex(env)
        gitInit(env.workspaces.a)
      }
    },
    {
      ...AGY_RUN,
      agent: 'Antigravity',
      setUp: (env) => {
        installAgy(env)
        trustInAgy(env, env.workspaces.a)
        gitInit(env.workspaces.a)
      }
    },
    {
      ...CLAUDE_RUN,
      remote: true,
      setUp: (env) => {
        installFakeRemote(env)
        gitInit(remoteDir(env))
        trustClaudeOnTheMachine(env)
      }
    },
    {
      ...CODEX_RUN,
      agent: 'Codex',
      remote: true,
      setUp: (env) => {
        installFakeRemote(env)
        installCodexOnFakeRemote(env)
        gitInit(remoteDir(env))
      }
    },
    {
      ...AGY_RUN,
      agent: 'Antigravity',
      remote: true,
      setUp: (env) => {
        installFakeRemote(env)
        installAgy(env)
        installRemoteAgy(env)
        gitInit(remoteDir(env))
      }
    }
  ]
  const onKind = (kind: HeldOpenKind): string =>
    `in ${kind.agent ?? 'Claude'} on a ${kind.remote ? 'remote' : 'local'} workspace`
  const wsOf = (kind: HeldOpenKind): string => (kind.remote ? REMOTE_WS_NAME : 'ws-a')
  const agentHomeOf = (env: E2EEnv, kind: HeldOpenKind): string =>
    kind.remote ? machineHome(env) : env.home
  async function launchForKind(
    env: E2EEnv,
    kind: HeldOpenKind
  ): Promise<{ app: ElectronApplication; page: Page }> {
    kind.setUp(env)
    env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
    env.launchEnv.KOLOFT_NUDGE_AFTER_MS = String(NUDGE_AFTER_MS)
    return launchLocalOrRemote(env, kind.remote)
  }
  async function openKindsWorkspace(page: Page, env: E2EEnv, kind: HeldOpenKind): Promise<void> {
    await waitBooted(page)
    if (kind.remote) await addRemoteWorkspace(page, env)
  }
  async function openTheRunFromHistory(page: Page, jobName: string): Promise<void> {
    const dlg = cronDialog(page)
    await showRunHistory(dlg)
    await dlg.locator('.hist-row .hist-job').getByText(jobName, { exact: true }).click()
    await expect(dlg).toHaveCount(0)
  }

  test('a one-time job runs at its time, leaves the job list, and stays in History beside the runs of the other workspaces; a click on its run opens the session that closed itself, its folder back, and a run whose session is gone says so', async ({
    env
  }) => {
    test.setTimeout(480_000)
    gitInit(env.workspaces.a)
    const now = Date.now()
    const nightWatch: CronJob = {
      id: 'night-watch',
      workspacePath: env.workspaces.b,
      name: 'Night watch',
      task: '/watch',
      schedule: { kind: 'daily', at: hhmm(new Date(now + CLEAR_OF_ANY_MISS_IN_THIS_TEST_MS)) },
      permission: 'same',
      enabled: true,
      createdAt: now,
      history: [{ dueAt: now - 24 * 60 * 60_000, state: 'closed', sessionId: 's-gone' }]
    }
    fs.writeFileSync(storePath(env), JSON.stringify({ version: 1, jobs: [nightWatch] }))
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const dlg = await openCron(page, 'ws-a')
      const due = new Date(Date.now() + TIME_TO_FILL_THE_FORM_MS)
      await createClosingJob(dlg, {
        name: 'Release check',
        task: 'look around',
        when: { kind: 'once', date: isoDate(due), at: hhmm(due) }
      })
      await expect(card(page, 'Release check')).toHaveCount(1)

      const call = await waitNewCall(env, 0, DUE_PLUS_WINDOW_FIRST_TICKS_MS)
      const tree = runTree(env.workspaces.a, worktreeOf(call))
      await expect(card(page, 'Release check')).toHaveCount(0, { timeout: 60_000 })
      await expect
        .poll(async () => (await histLines(page)).map((l) => [l.job, l.where, l.state]), {
          timeout: A_RUN_CLOSES_ITSELF_WITHIN_MS
        })
        .toEqual([
          ['Release check', 'ws-a', 'Done — closed itself'],
          ['Night watch', 'ws-b', 'Closed by you']
        ])
      await expect(card(page, 'Release check')).toHaveCount(0)
      await expect(wsRows(page, 'ws-a')).toHaveCount(0, { timeout: 30_000 })
      await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)

      await showRunHistory(dlg)
      const ran = dlg.locator('.hist-row').filter({ hasText: 'Release check' })
      await ran.hover()
      for (const act of ['Run Release check now', 'Edit Release check', 'Delete Release check'])
        await expect(ran.getByRole('button', { name: act })).toBeVisible()

      await openTheRunFromHistory(page, 'Night watch')
      await expect(toastMsg(page)).toHaveText('This session can no longer be found.')

      await openCron(page, 'ws-a')
      await openTheRunFromHistory(page, 'Release check')
      expect(resumedId(await waitNewCall(env, 1))).toBe(call.sessionId)
      await expect(wsRows(page, 'ws-a')).toHaveCount(1, { timeout: 60_000 })
      await waitRunStateBound(wsRows(page, 'ws-a'))
      expect(fs.existsSync(tree)).toBe(true)
    } finally {
      await quitAndClose(app)
    }
  })

  for (const kind of HELD_OPEN_NUDGE_KINDS.filter((k) => k.agent || k.remote)) {
    const koloftStartsAgainFirst = !!kind.remote && kind.agent === 'Codex'
    test(`${onKind(kind)}: a click in History on a "Close it" run that closed itself opens the same session again, in its run folder made anew${koloftStartsAgainFirst ? ', also once Koloft has started again' : ''}`, async ({
      env
    }) => {
      test.setTimeout(kind.remote ? 420_000 : 240_000)
      kind.setUp(env)
      const wsName = wsOf(kind)
      const root = kind.remote ? remoteDir(env) : env.workspaces.a
      let { app, page } = await launchLocalOrRemote(env, kind.remote)
      try {
        await openKindsWorkspace(page, env, kind)
        const dlg = await openCron(page, wsName)
        await createClosingJob(dlg, {
          agent: kind.agent,
          name: 'Nightly report',
          task: 'look around'
        })
        await clickRunNow(page, 'Nightly report')
        await expect
          .poll(async () => (await histLines(page))[0]?.state, { timeout: 180_000 })
          .toBe('Done — closed itself')
        const run = readStore(env)!.jobs[0].history[0]
        expect(run.sessionId).toBeTruthy()
        expect(run.worktree).toBeTruthy()
        const tree = runTree(root, run.worktree!)
        await expect.poll(() => tabDisplays(page), { timeout: 60_000 }).toHaveLength(0)
        await expect(wsRows(page, wsName)).toHaveCount(0, { timeout: 60_000 })
        await expect.poll(() => fs.existsSync(tree), { timeout: 60_000 }).toBe(false)

        if (koloftStartsAgainFirst) {
          await quitAndClose(app)
          ;({ app, page } = await launchLocalOrRemote(env, kind.remote))
          await waitBooted(page)
          await openCron(page, wsName)
        }
        await openTheRunFromHistory(page, 'Nightly report')
        // CC§3
        const fakeSaysWhereItResumed = kind.backend !== 'claude'
        const openSessions = async (): Promise<{ sessionId: string; inItsFolder?: boolean }[]> =>
          (await page.evaluate(() => window.api.sessions.list()))
            .filter((s) => s.alive)
            .map((s) => ({
              sessionId: s.sessionId,
              ...(fakeSaysWhereItResumed && {
                inItsFolder: s.cwd.endsWith(`${RUN_FOLDERS}${run.worktree}`)
              })
            }))
        await expect
          .poll(openSessions, { timeout: 120_000 })
          .toEqual([
            { sessionId: run.sessionId, ...(fakeSaysWhereItResumed && { inItsFolder: true }) }
          ])
        const row = wsRows(page, wsName)
        await waitRunStateBound(row)
        if (!fakeSaysWhereItResumed)
          await expect(row.locator('.ws-tab-sub')).toContainText(run.worktree!)
        expect(fs.existsSync(tree)).toBe(true)
      } finally {
        await quitAndClose(app)
        if (kind.remote) killFakeRemote(env)
      }
    })
  }

  const nudgeLines = (env: E2EEnv): string[] =>
    readIfThere(path.join(env.userData, 'nudges.log')).split('\n')
  const timesNudgedAtAll = (env: E2EEnv): number =>
    nudgeLines(env).filter((l) => / told to /.test(l)).length
  const heardFromKoloft = (env: E2EEnv, kind: HeldOpenKind): boolean =>
    readIfThere(path.join(agentHomeOf(env, kind), WHAT_AGENT_WAS_TOLD[kind.backend])).includes(
      FROM_KOLOFT
    )
  const RUN_FOLDERS = `${path.sep}.claude${path.sep}worktrees${path.sep}`
  async function theOpenRun(
    page: Page,
    wsName: string
  ): Promise<{ tabId: string; sessionId: string; cwd: string }> {
    let found = { tabId: '', sessionId: '', cwd: '' }
    await expect
      .poll(
        async () => {
          const tabId = (await cronRows(page, wsName).getAttribute('data-tab-id')) ?? ''
          const s = (await page.evaluate(() => window.api.sessions.list())).find(
            (x) => x.tabId === tabId
          )
          found = { tabId, sessionId: s?.sessionId ?? '', cwd: s?.cwd ?? '' }
          return found.cwd.includes(RUN_FOLDERS) && !!found.sessionId
        },
        { timeout: 60_000 }
      )
      .toBe(true)
    return found
  }

  const A_TURN_LONG_ENOUGH_TO_BE_SEEN_MS = 2_000
  for (const kind of HELD_OPEN_NUDGE_KINDS) {
    test(`${onKind(kind)}: a "Close it" run whose first turn ends without using a tool is told to carry on, does its work in the turn that follows, and closes itself only once that turn ends`, async ({
      env
    }) => {
      test.setTimeout(kind.remote ? 300_000 : 180_000)
      kind.setUp(env)
      const home = agentHomeOf(env, kind)
      const workDone = path.join(home, 'work-done')
      const { app, page } = await launchLocalOrRemote(env, kind.remote)
      try {
        fs.writeFileSync(
          path.join(home, `fake-${kind.backend}-busy-ms`),
          String(A_TURN_LONG_ENOUGH_TO_BE_SEEN_MS)
        )
        fs.writeFileSync(
          path.join(home, `fake-${kind.backend}-asks-when-koloft-speaks`),
          `${kind.shell} sleep ${A_TURN_LONG_ENOUGH_TO_BE_SEEN_MS / 1000}; touch ${workDone}`
        )
        await openKindsWorkspace(page, env, kind)
        const dlg = await openCron(page, wsOf(kind))
        await createClosingJob(dlg, {
          agent: kind.agent,
          name: 'Night job',
          task: '/busy',
          permission: kind.permission
        })
        await clickRunNow(page, 'Night job')
        await expect
          .poll(async () => (await histLines(page))[0]?.state, {
            timeout: kind.remote ? 180_000 : A_RUN_CLOSES_ITSELF_WITHIN_MS
          })
          .toBe('Done — closed itself')
        expect(fs.existsSync(workDone)).toBe(true)
      } finally {
        await quitAndClose(app)
        if (kind.remote) killFakeRemote(env)
      }
    })
  }

  for (const kind of HELD_OPEN_NUDGE_KINDS) {
    test(`${onKind(kind)}: a "Close it" run held open by uncommitted changes is told to ask the owner about them with its own question tool, and once it only answers with words it is not told again`, async ({
      env
    }) => {
      test.setTimeout(kind.remote ? 300_000 : 180_000)
      const { app, page } = await launchForKind(env, kind)
      const wsName = wsOf(kind)
      const home = agentHomeOf(env, kind)
      const notedCount = (): number =>
        nudgeLines(env).filter((l) =>
          l.endsWith('told to ask the owner about not closing: Changes not committed')
        ).length
      try {
        await openKindsWorkspace(page, env, kind)
        const dlg = await openCron(page, wsName)
        await createClosingJob(dlg, {
          agent: kind.agent,
          name: 'Held report',
          task: '/write report.md'
        })
        await clickRunNow(page, 'Held report')
        await expect
          .poll(async () => (await histLines(page))[0]?.state, { timeout: 120_000 })
          .toBe('Done — not closed: Changes not committed')
        await expect.poll(notedCount, { timeout: 60_000 }).toBe(1)
        await expect
          .poll(() => timesToldNotClosed(kind.backend, home, 'Changes not committed'), {
            timeout: 60_000
          })
          .toBeGreaterThan(0)
        await expect
          .poll(
            () =>
              nudgeLines(env).some((l) =>
                l.endsWith('not told: it-answered-a-nudge-without-asking')
              ),
            { timeout: 60_000 }
          )
          .toBe(true)
        await page.waitForTimeout(3 * NUDGE_AFTER_MS)
        expect(notedCount()).toBe(1)
        expect(timesNudgedAtAll(env)).toBe(1)
      } finally {
        await quitAndClose(app)
        if (kind.remote) killFakeRemote(env)
      }
    })
  }

  for (const kind of HELD_OPEN_NUDGE_KINDS) {
    test(`${onKind(kind)}: a "Close it" run held open by unpushed commits is told to ask the owner about them; with its folder then deleted by hand it stays open for the same reason, until another branch holds them`, async ({
      env
    }) => {
      test.setTimeout(kind.remote ? 360_000 : 240_000)
      const { app, page } = await launchForKind(env, kind)
      try {
        await openKindsWorkspace(page, env, kind)
        const dlg = await openCron(page, wsOf(kind))
        await createClosingJob(dlg, {
          agent: kind.agent,
          name: 'Draft commit',
          task: `${kind.shell} git -c user.email=e2e@koloft.test -c user.name=koloft-e2e commit --allow-empty -m draft`,
          permission: kind.permission
        })
        await clickRunNow(page, 'Draft commit')
        const why = 'Commits on no other branch and no remote branch'
        const itsLineComesToRead = (state: string, timeout = 60_000): Promise<void> =>
          expect.poll(async () => (await histLines(page))[0]?.state, { timeout }).toBe(state)
        await itsLineComesToRead(`Done — not closed: ${why}`, 120_000)
        await expect
          .poll(() => timesToldNotClosed(kind.backend, agentHomeOf(env, kind), why), {
            timeout: 60_000
          })
          .toBeGreaterThan(0)
        await expect
          .poll(
            () =>
              nudgeLines(env).some((l) =>
                l.endsWith('not told: it-answered-a-nudge-without-asking')
              ),
            { timeout: 60_000 }
          )
          .toBe(true)

        const root = kind.remote ? remoteDir(env) : env.workspaces.a
        const wt = path.basename((await theOpenRun(page, wsOf(kind))).cwd)
        const tree = runTree(root, wt)
        fs.writeFileSync(path.join(tree, 'draft.txt'), 'goes with the folder')
        await itsLineComesToRead(`Done — not closed: Changes not committed; ${why}`)
        fs.rmSync(tree, { recursive: true })
        await itsLineComesToRead(`Done — not closed: ${why}`)
        await page.waitForTimeout(SEVERAL_CLOSE_CHECKS_MS)
        await itsLineComesToRead(`Done — not closed: ${why}`)
        await expect(cronRows(page, wsOf(kind))).toHaveCount(1)

        runGit(root, 'branch', 'kept-elsewhere', `worktree-${wt}`)
        await itsLineComesToRead('Done — closed itself')
        await expect(cronRows(page, wsOf(kind))).toHaveCount(0, { timeout: 60_000 })
      } finally {
        await quitAndClose(app)
        if (kind.remote) killFakeRemote(env)
      }
    })

    test(`${onKind(kind)}: a "Close it" run held open by a session it started that stopped without closing is told to ask the owner about it`, async ({
      env
    }) => {
      test.setTimeout(kind.remote ? 360_000 : 240_000)
      const { app, page } = await launchForKind(env, kind)
      const wsName = wsOf(kind)
      try {
        await openKindsWorkspace(page, env, kind)
        const dlg = await openCron(page, wsName)
        await createClosingJob(dlg, {
          agent: kind.agent,
          name: 'Spawned kid',
          task: `${kind.shell} until koloft session list > /dev/null; do sleep 0.5; done; ${startAKidOnlyInTheFirstRun(env)}; ${untilThere(env, 'go-run')}`,
          permission: kind.permission
        })
        await clickRunNow(page, 'Spawned kid')
        await theRunIsHeldByTheSessionItStarted(page, env, wsName, 'Spawned kid')
        await expect
          .poll(
            () =>
              timesToldNotClosed(
                kind.backend,
                agentHomeOf(env, kind),
                '1 session it started is still open'
              ),
            { timeout: 60_000 }
          )
          .toBeGreaterThan(0)
      } finally {
        await quitAndClose(app)
        if (kind.remote) killFakeRemote(env)
      }
    })

    test(`${onKind(kind)}: a "Close it" run still running background work is not nudged while that work runs, closes without a nudge if clean, and is nudged once the work ends if changes hold it open`, async ({
      env
    }) => {
      test.setTimeout(kind.remote ? 360_000 : 240_000)
      const { app, page } = await launchForKind(env, kind)
      const wsName = wsOf(kind)
      const home = agentHomeOf(env, kind)
      try {
        await openKindsWorkspace(page, env, kind)
        const dlg = await openCron(page, wsName)
        await createClosingJob(dlg, {
          agent: kind.agent,
          name: 'Bg work',
          task: kind.leavesBackgroundWork(env),
          permission: kind.permission
        })

        const goBg = path.join(env.home, BACKGROUND_WORK_ENDS_ONCE_THERE)
        const backgroundWorkOf = async (tabId: string): Promise<number> =>
          (await page.evaluate(() => window.api.sessions.list())).find((s) => s.tabId === tabId)
            ?.background?.length ?? 0
        const startsWithBackgroundWork = async (): Promise<{ tabId: string; cwd: string }> => {
          await clickRunNow(page, 'Bg work')
          await expect(cronRows(page, wsName)).toHaveCount(1, { timeout: 60_000 })
          const run = await theOpenRun(page, wsName)
          await expect
            .poll(() => backgroundWorkOf(run.tabId), { timeout: 60_000 })
            .toBeGreaterThan(0)
          return run
        }
        const stillWorksPastTheNudgeWait = async (tabId: string): Promise<void> => {
          await page.waitForTimeout(2 * NUDGE_AFTER_MS)
          expect(await backgroundWorkOf(tabId)).toBeGreaterThan(0)
        }

        const clean = await startsWithBackgroundWork()
        await stillWorksPastTheNudgeWait(clean.tabId)
        fs.writeFileSync(goBg, '')
        await expect
          .poll(async () => (await histLines(page))[0]?.state, { timeout: 120_000 })
          .toBe('Done — closed itself')
        expect(timesNudgedAtAll(env)).toBe(0)
        expect(heardFromKoloft(env, kind)).toBe(false)
        await expect(cronRows(page, wsName)).toHaveCount(0, { timeout: 60_000 })

        fs.rmSync(goBg)
        const run = await startsWithBackgroundWork()
        const runFolder = kind.remote
          ? path.join(remoteDir(env), run.cwd.slice(run.cwd.indexOf(RUN_FOLDERS)))
          : run.cwd
        fs.writeFileSync(path.join(runFolder, 'report.md'), 'unsaved work\n')
        await stillWorksPastTheNudgeWait(run.tabId)
        expect(timesToldNotClosed(kind.backend, home, 'Changes not committed')).toBe(0)
        fs.writeFileSync(goBg, '')
        await expect
          .poll(async () => (await histLines(page))[0]?.state, { timeout: 120_000 })
          .toBe('Done — not closed: Changes not committed')
        await expect
          .poll(() => timesToldNotClosed(kind.backend, home, 'Changes not committed'), {
            timeout: 60_000
          })
          .toBeGreaterThan(0)
      } finally {
        await quitAndClose(app)
        if (kind.remote) killFakeRemote(env)
      }
    })

    test(`${onKind(kind)}: a "Close it" run whose turn fails stays open as Turn failed instead of closing itself, and is not nudged`, async ({
      env
    }) => {
      test.setTimeout(kind.remote ? 300_000 : 180_000)
      const { app, page } = await launchForKind(env, kind)
      const wsName = wsOf(kind)
      try {
        kind.fails.prepare?.(agentHomeOf(env, kind))
        await openKindsWorkspace(page, env, kind)
        const dlg = await openCron(page, wsName)
        await createClosingJob(dlg, {
          agent: kind.agent,
          name: 'Failing job',
          task: kind.fails.task,
          permission: kind.permission
        })
        await clickRunNow(page, 'Failing job')
        const failed = new RegExp(
          `^Turn failed: .*${kind.fails.because.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`
        )
        await expect
          .poll(async () => (await histLines(page))[0]?.state, { timeout: 120_000 })
          .toMatch(failed)
        await page.waitForTimeout(3 * CLOSE_RECHECK_MS)
        expect((await histLines(page))[0]?.state).toMatch(failed)
        const run = await theOpenRun(page, wsName)
        await page.keyboard.press('Escape')
        const row = cronRows(page, wsName)
        await expect(row).toHaveClass(/\bfailed\b/, { timeout: 60_000 })
        await expect(row.locator('.ws-tab-act')).toContainText('turn failed:', { timeout: 60_000 })
        await expect
          .poll(
            () =>
              nudgeLines(env).filter(
                (l) =>
                  (l.includes(run.sessionId) || l.includes(run.tabId)) &&
                  l.endsWith('not told: its-turn-was-failed')
              ).length,
            { timeout: 60_000 }
          )
          .toBeGreaterThan(0)
        await page.waitForTimeout(2 * NUDGE_AFTER_MS)
        expect(timesNudgedAtAll(env)).toBe(0)
        expect(heardFromKoloft(env, kind)).toBe(false)
      } finally {
        await quitAndClose(app)
        if (kind.remote) killFakeRemote(env)
      }
    })
  }

  // CC§37
  test('a run is not told to end its turns asking the owner, nor is its session once resumed from the sidebar', async ({
    env
  }) => {
    test.setTimeout(180_000)
    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, { name: 'Nightly report', task: '/daily-report' })
      await clickRunNow(page, 'Nightly report')
      const call = await waitNewCall(env, 0)
      expect(promptOf(call)).toContain('HELPERS')
      expect(promptOf(call)).not.toContain('ENDING A TURN')

      const row = cronRows(page, 'ws-a')
      await waitTurnDoneThenTheRowCatchesUpBeforeClosingIt(page, 'Nightly report', row)
      await closeCron(page)
      await row.click()
      await expect(row).toHaveClass(/\bactive\b/)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })

      const before = readCalls(env).length
      await row.click()
      const resume = await waitNewCall(env, before)
      expect(resumedId(resume)).toBe(call.sessionId)
      expect(promptOf(resume)).not.toContain('ENDING A TURN')
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('BB-M06:closing a finished run yourself takes its folder and branch away and leaves its row, and resuming it from the sidebar makes the folder again for the same session', async ({
    env
  }) => {
    test.setTimeout(180_000)
    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, { name: 'Nightly report', task: '/daily-report' })
      await clickRunNow(page, 'Nightly report')

      const call = await waitNewCall(env, 0)
      const wt = worktreeOf(call)
      const row = cronRows(page, 'ws-a')
      await waitTurnDoneThenTheRowCatchesUpBeforeClosingIt(page, 'Nightly report', row)
      await closeCron(page)

      await row.click()
      await expect(row).toHaveClass(/\bactive\b/)
      await sendShortcut(app, 'shortcut:close-tab')

      await landsOnTheWorkspaceRow(page, 'ws-a')
      await expect.poll(() => tabDisplays(page), { timeout: 30_000 }).toEqual([])
      await expect(page.locator('.modal')).toHaveCount(0)
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await expect(row.locator('.ws-tab-cron')).toHaveCount(1)

      const tree = runTree(env.workspaces.a, wt)
      await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)
      await expectBranchGone(env.workspaces.a, `worktree-${wt}`)

      const dlg2 = await openCron(page, 'ws-a')
      await expect(dlg2).toBeVisible()
      await expect
        .poll(async () => (await histLines(page))[0], { timeout: 20_000 })
        .toMatchObject({ state: 'Closed by you', wt: ` · ${wt}`, folder: ' · folder removed' })
      await closeCron(page)

      const before = readCalls(env).length
      await row.click()
      const resume = await waitNewCall(env, before)
      expect(resumedId(resume)).toBe(call.sessionId)
      await waitRunStateBound(row)
      expect(fs.existsSync(tree)).toBe(true)
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('a job named Session never takes for its own the session-… folder ⌘P made for you: your row has no clock mark, and closing your tab, then a run of the job, leaves your folder, the ignored file in it and its branch', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const ws = env.workspaces.a
    gitInit(ws)
    fs.writeFileSync(path.join(ws, '.gitignore'), 'NOTES.md\n*.env\n')
    runGit(ws, 'add', '.gitignore')
    runGit(ws, 'commit', '-q', '-m', 'ignore')
    seedSettings(env, { hintsOff: true })
    fs.writeFileSync(
      path.join(env.home, 'fake-claude-assist-reply'),
      JSON.stringify({ workspace: 1, worktree: 'main', title: 'Look', sure: true })
    )
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      const now = new Date()
      const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 12)
      const date = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`
      await createJob(page, dlg, {
        name: 'Session',
        task: '/daily-report',
        when: { kind: 'once', date, at: '09:00' }
      })
      await closeCron(page)

      await sendShortcut(app, 'shortcut:command-palette')
      const askBox = page.locator('.modal.palette').getByRole('textbox', { name: 'Ask or jump' })
      await expect(askBox).toBeFocused()
      await askBox.fill('look at the build')
      await page.keyboard.press('Enter')
      const own = worktreeOf(await waitNewCall(env, 0))
      expect(own).toMatch(/^session-\d{6}-\d{4}$/)
      const ownTree = runTree(ws, own)
      const ownRow = wsRows(page, 'ws-a')
      await expect(ownRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      await expect(ownRow.locator('.ws-tab-cron')).toHaveCount(0)
      fs.writeFileSync(path.join(ownTree, 'secret.env'), 'TOKEN=1\n')

      await ownRow.click()
      await expect(ownRow).toHaveClass(/\bactive\b/)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(ownRow).toHaveClass(/\bcold\b/, { timeout: 30_000 })

      await openCron(page, 'ws-a')
      await clickRunNow(page, 'Session')
      const run = worktreeOf(await waitNewCall(env, 1))
      const runRow = cronRows(page, 'ws-a')
      await waitTurnDoneThenTheRowCatchesUpBeforeClosingIt(page, 'Session', runRow)
      await closeCron(page)
      await runRow.click()
      await expect(runRow).toHaveClass(/\bactive\b/)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect.poll(() => fs.existsSync(runTree(ws, run)), { timeout: 30_000 }).toBe(false)

      expect(fs.readFileSync(path.join(ownTree, 'secret.env'), 'utf8')).toBe('TOKEN=1\n')
      expect(branchOf(ws, own)).toContain(`worktree-${own}`)
      await expect(plainRows(page, 'ws-a')).toHaveCount(1)
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('BB-M29: a job that names a model, run on a custom endpoint account that pins its own model, starts without --model and with the context capped at 200k, and its History line says the endpoint set the model', async ({
    env
  }) => {
    test.setTimeout(180_000)
    gitInit(env.workspaces.a)
    seedSettings(env, {
      accounts: [
        {
          name: 'glm',
          kind: 'custom',
          enabled: true,
          fable: 'unknown',
          status: 'ok',
          addedAt: 1,
          baseUrl: 'https://custom-endpoint.invalid/api',
          model: 'glm-5.2'
        }
      ]
    })
    fs.writeFileSync(
      env.keychainFile,
      JSON.stringify({ 'koloft-dev-custom-endpoint': { glm: 'custom-endpoint-fixture-token' } })
    )
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, { name: 'Nightly report', task: '/daily-report', model: 'Sonnet' })
      await clickRunNow(page, 'Nightly report')

      const call = await waitNewCall(env, 0)
      expect(call.argv).not.toContain('--model')
      expect(call.disable1mContext).toBe('1')
      const row = cronRows(page, 'ws-a')
      await waitTurnDoneThenTheRowCatchesUpBeforeClosingIt(page, 'Nightly report', row)
      await closeCron(page)

      await row.click()
      await expect(row).toHaveClass(/\bactive\b/)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })

      await openCron(page, 'ws-a')
      await expect
        .poll(async () => (await histLines(page))[0]?.state, { timeout: 20_000 })
        .toBe('Closed by you — model set by the endpoint account glm')
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('BB-M18: with "Close it" on, a run that left a file uncommitted stays open and says so; once the file is gone it closes for good: tab, row, worktree and branch', async ({
    env
  }) => {
    test.setTimeout(180_000)
    gitInit(env.workspaces.a)
    env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await fillForm(dlg, { name: 'Nightly report', task: '/write report.md' })
      await expect(dlg.locator('.chip.on', { hasText: 'Leave it open' })).toHaveCount(1)
      await dlg.locator('.chip', { hasText: 'Close it' }).click()
      await dlg.locator('.modal-foot .btn-primary').click()
      await expect(card(page, 'Nightly report').locator('.job-task')).toContainText(
        'closes when done'
      )
      await clickRunNow(page, 'Nightly report')

      const call = await waitNewCall(env, 0)
      const wt = worktreeOf(call)
      const tree = path.join(env.workspaces.a, '.claude', 'worktrees', wt)
      const report = path.join(tree, 'report.md')
      await expect.poll(() => fs.existsSync(report), { timeout: 60_000 }).toBe(true)
      await expect
        .poll(async () => (await histLines(page))[0]?.state, { timeout: 60_000 })
        .toBe('Done — not closed: Changes not committed')
      const row = cronRows(page, 'ws-a')
      await expect(row).toHaveCount(1)
      expect(await tabDisplays(page)).toHaveLength(1)

      fs.rmSync(report)
      await expect
        .poll(async () => (await histLines(page))[0]?.state, { timeout: 30_000 })
        .toBe('Done — closed itself')
      expect((await histLines(page))[0].wt).toBe(` · ${wt}`)
      await expect(card(page, 'Nightly report').locator('.job-last')).toContainText(
        'done — closed itself'
      )
      await expect.poll(() => tabDisplays(page), { timeout: 30_000 }).toHaveLength(0)
      await expect(row).toHaveCount(0, { timeout: 30_000 })
      await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)
      await expectBranchGone(env.workspaces.a, `worktree-${wt}`)
      await page.waitForTimeout(ROOM_FOR_A_WRONG_WORKTREE_REMOVAL_MS)
      expect((await histLines(page))[0]).toMatchObject({
        state: 'Done — closed itself',
        folder: ''
      })
    } finally {
      await app.close().catch(() => {})
    }
  })

  test(`BB-M37: ${KEPT_FOR_THE_SESSION_IT_STARTED}`, async ({ env }) => {
    test.setTimeout(240_000)
    gitInit(env.workspaces.a)
    env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const dlg = await openCron(page, 'ws-a')
      await createClosingJob(dlg, {
        name: 'Nightly report',
        task: `/run ${startAKidOnlyInTheFirstRun(env)}; ${untilThere(env, 'go-run')}`
      })
      await clickRunNow(page, 'Nightly report')
      await theRunWaitsForTheSessionItStartedThenClosesItself(page, env, 'ws-a', 'Nightly report')
    } finally {
      await quitAndClose(app)
    }
  })

  const letTheHelperAgentFail = (home: string): void =>
    fs.writeFileSync(path.join(home, 'fake-codex-child-fails'), '')
  const closeTheHelperAgent: EndWhatItLeft = async (page, _env, tabs) => {
    for (const tab of tabs)
      await page.evaluate((id) => window.api.terminal.write(id, 'close child\r'), tab)
  }
  const stopTheDaemon: EndWhatItLeft = async (_page, env) =>
    fs.writeFileSync(path.join(env.home, 'stop-daemon'), '')
  const claudeLeavesAQuietShellOutlastingTheCase = (env: E2EEnv, home: string): void => {
    env.launchEnv.KOLOFT_SERVER_QUIET_MS = String(
      A_SHELL_COUNTS_QUIET_AFTER_MORE_THAN_HALF_THE_5S_SCAN_MS
    )
    env.launchEnv.KOLOFT_ONLY_WAITS_MS = String(A_QUIET_SHELL_ONLY_WAITS_AFTER_MS)
    fs.writeFileSync(
      path.join(home, 'fake-claude-bg-ms'),
      String(A_LEFT_WAITING_CASE_TAKES_AT_MOST_MS)
    )
  }
  const aCommandOnlyWaitsSoon = (env: E2EEnv): void => {
    env.launchEnv.KOLOFT_ONLY_WAITS_MS = String(A_COMMAND_ONLY_WAITS_AFTER_MS)
  }
  const A_CHECKED_COMMAND =
    'a quiet command it was told to check, named a command and not "waiting"'
  const A_QUIET_COMMAND_STOPS_ONCE_THERE = 'stop-command'
  const leaveAQuietCommand = (env: E2EEnv): string =>
    `/bg ${untilThere(env, A_QUIET_COMMAND_STOPS_ONCE_THERE)}`
  const A_QUIET_COMMAND_NAMED = 'command · while \\[ ! -f '
  const stopTheQuietCommand: EndWhatItLeft = async (_page, env) =>
    fs.writeFileSync(path.join(env.home, A_QUIET_COMMAND_STOPS_ONCE_THERE), '')
  const LEFT_WAITING: {
    agent?: JobSpec['agent']
    remote?: true
    what: string
    setUp: (env: E2EEnv) => void
    task: (env: E2EEnv) => string
    waits: string
    endIt?: EndWhatItLeft
  }[] = [
    {
      what: 'a monitor',
      setUp: (env) => gitInit(env.workspaces.a),
      task: () => '/bg-monitor 2.1.329',
      waits: 'monitor · tail -f bot\\.log$',
      endIt: stopEverythingItLeftWaiting
    },
    {
      what: 'a wakeup',
      setUp: (env) => gitInit(env.workspaces.a),
      task: () => '/loop check the build',
      waits: 'monitor · .+',
      endIt: stopEverythingItLeftWaiting
    },
    {
      what: A_CHECKED_COMMAND,
      setUp: (env) => {
        gitInit(env.workspaces.a)
        claudeLeavesAQuietShellOutlastingTheCase(env, env.home)
      },
      task: () => '/bg-shell',
      waits: 'command · npm test$'
    },
    {
      agent: 'Codex',
      what: 'a helper agent whose last turn failed',
      setUp: (env) => {
        installCodex(env)
        gitInit(env.workspaces.a)
        letTheHelperAgentFail(env.home)
      },
      task: () => 'spawn child',
      waits: 'agent · .+',
      endIt: closeTheHelperAgent
    },
    {
      agent: 'Codex',
      what: A_CHECKED_COMMAND,
      setUp: (env) => {
        installCodex(env)
        gitInit(env.workspaces.a)
        aCommandOnlyWaitsSoon(env)
      },
      task: leaveAQuietCommand,
      waits: A_QUIET_COMMAND_NAMED,
      endIt: stopTheQuietCommand
    },
    {
      agent: 'Codex',
      what: `${A_CHECKED_COMMAND}, left by a helper agent the run interrupted`,
      setUp: (env) => {
        installCodex(env)
        gitInit(env.workspaces.a)
        aCommandOnlyWaitsSoon(env)
      },
      task: (env) => `/interrupted-helper-bg ${untilThere(env, A_QUIET_COMMAND_STOPS_ONCE_THERE)}`,
      waits: A_QUIET_COMMAND_NAMED,
      endIt: stopTheQuietCommand
    },
    {
      agent: 'Antigravity',
      what: 'a daemon',
      setUp: (env) => {
        installAgy(env)
        trustInAgy(env, env.workspaces.a)
        gitInit(env.workspaces.a)
      },
      task: (env) => `/bg-daemon ${untilThere(env, 'stop-daemon')}`,
      waits: 'server · while \\[ ! -f ',
      endIt: stopTheDaemon
    },
    {
      agent: 'Antigravity',
      what: A_CHECKED_COMMAND,
      setUp: (env) => {
        installAgy(env)
        trustInAgy(env, env.workspaces.a)
        gitInit(env.workspaces.a)
        aCommandOnlyWaitsSoon(env)
      },
      task: leaveAQuietCommand,
      waits: A_QUIET_COMMAND_NAMED,
      endIt: stopTheQuietCommand
    },
    {
      remote: true,
      what: 'a monitor',
      setUp: (env) => {
        installFakeRemote(env)
        gitInit(remoteDir(env))
        trustClaudeOnTheMachine(env)
      },
      task: () => '/bg-monitor 2.1.329',
      waits: 'monitor · tail -f bot\\.log$',
      endIt: stopEverythingItLeftWaiting
    },
    {
      remote: true,
      what: A_CHECKED_COMMAND,
      setUp: (env) => {
        installFakeRemote(env)
        gitInit(remoteDir(env))
        trustClaudeOnTheMachine(env)
        claudeLeavesAQuietShellOutlastingTheCase(env, machineHome(env))
      },
      task: () => '/bg-shell',
      waits: 'command · npm test$'
    },
    {
      agent: 'Codex',
      remote: true,
      what: 'a helper agent whose last turn failed',
      setUp: (env) => {
        installCodexOnFakeRemote(env)
        letTheHelperAgentFail(machineHome(env))
      },
      task: () => 'spawn child',
      waits: 'agent · .+',
      endIt: closeTheHelperAgent
    },
    {
      agent: 'Codex',
      remote: true,
      what: A_CHECKED_COMMAND,
      setUp: (env) => {
        installCodexOnFakeRemote(env)
        aCommandOnlyWaitsSoon(env)
      },
      task: leaveAQuietCommand,
      waits: A_QUIET_COMMAND_NAMED,
      endIt: stopTheQuietCommand
    },
    {
      agent: 'Antigravity',
      remote: true,
      what: 'a daemon',
      setUp: (env) => {
        installAgy(env)
        installRemoteAgy(env)
      },
      task: (env) => `/bg-daemon ${untilThere(env, 'stop-daemon')}`,
      waits: 'server · while \\[ ! -f ',
      endIt: stopTheDaemon
    },
    {
      agent: 'Antigravity',
      remote: true,
      what: A_CHECKED_COMMAND,
      setUp: (env) => {
        installAgy(env)
        installRemoteAgy(env)
        aCommandOnlyWaitsSoon(env)
      },
      task: leaveAQuietCommand,
      waits: A_QUIET_COMMAND_NAMED,
      endIt: stopTheQuietCommand
    }
  ]
  for (const left of LEFT_WAITING) {
    test(`${THE_RUN_WAITING_ON_WHAT_IT_LEFT}${left.agent ? ` in ${left.agent}` : ''}${left.remote ? ' on a remote workspace' : ''}: ${left.what}`, async ({
      env
    }) => {
      test.setTimeout(A_LEFT_WAITING_CASE_TAKES_AT_MOST_MS)
      left.setUp(env)
      env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
      const { app, page } = await launchLocalOrRemote(env, left.remote)
      const wsName = left.remote ? REMOTE_WS_NAME : 'ws-a'
      try {
        await waitBooted(page)
        if (left.remote) await addRemoteWorkspace(page, env)
        const dlg = await openCron(page, wsName)
        await createClosingJob(dlg, {
          agent: left.agent,
          name: 'Nightly report',
          task: left.task(env)
        })
        await theRunWaitingOnWhatItLeftLetsTheNextRunGo(
          app,
          page,
          env,
          wsName,
          'Nightly report',
          left
        )
      } finally {
        await quitAndClose(app)
        if (left.remote) killFakeRemote(env)
      }
    })
  }

  // CODEX§4
  for (const remote of [undefined, true] as const) {
    test(`with "Close it" on, a run in Codex${remote ? ' on a remote workspace' : ''} whose turn ended stays open while a helper agent it started still works, and closes for good once the helper is done, though nobody closed the helper; the owner is never told it waits`, async ({
      env
    }) => {
      test.setTimeout(A_LEFT_WAITING_CASE_TAKES_AT_MOST_MS)
      if (remote) {
        installFakeRemote(env)
        installCodexOnFakeRemote(env)
      } else installCodex(env)
      const repo = remote ? remoteDir(env) : env.workspaces.a
      gitInit(repo)
      fs.writeFileSync(
        path.join(remote ? machineHome(env) : env.home, 'fake-codex-child-ms'),
        String(A_HELPER_OUTLASTS_ITS_RUNS_TURN_MS)
      )
      env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
      const { app, page } = await launchLocalOrRemote(env, remote)
      const wsName = remote ? REMOTE_WS_NAME : 'ws-a'
      try {
        await waitBooted(page)
        if (remote) await addRemoteWorkspace(page, env)
        const dlg = await openCron(page, wsName)
        await createClosingJob(dlg, {
          agent: 'Codex',
          name: 'Nightly report',
          task: 'spawn child'
        })
        await clickRunNow(page, 'Nightly report')
        const seen: string[] = []
        const itsState = async (): Promise<string> => {
          const state = (await histStates(page)).join(' | ')
          seen.push(state)
          return state
        }
        const row = cronRows(page, wsName)
        await expect(row).toHaveClass(/\bst-bg-run\b/, { timeout: 120_000 })
        expect(await itsState()).toBe('Working')
        const { worktree } = await page.evaluate(async () => (await window.api.cron.list()).live[0])
        const tree = path.join(repo, '.claude', 'worktrees', worktree!)
        expect(fs.existsSync(tree)).toBe(true)

        await expect
          .poll(itsState, { timeout: A_RUN_CLOSES_ITSELF_WITHIN_MS })
          .toBe('Done — closed itself')
        expect(seen.filter((state) => state.includes('waiting on'))).toEqual([])
        await expect(row).toHaveCount(0, { timeout: 60_000 })
        await expect.poll(() => tabDisplays(page), { timeout: 30_000 }).toHaveLength(0)
        await expect.poll(() => fs.existsSync(tree), { timeout: 60_000 }).toBe(false)
        expect(
          (await osOutlets(app)).notifications.filter((n) => n.body.includes('not closed'))
        ).toEqual([])
      } finally {
        await quitAndClose(app)
        if (remote) killFakeRemote(env)
      }
    })
  }

  test('with "Close it" on, a Codex run whose turn ended while a helper that had finished does new work stays open, with that helper on its row, until the helper ends, and then closes', async ({
    env
  }) => {
    test.setTimeout(180_000)
    installCodex(env)
    gitInit(env.workspaces.a)
    env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
    const helperWorksForMs = path.join(env.home, 'fake-codex-child-ms')
    fs.writeFileSync(helperWorksForMs, LONGER_THAN_ANY_ONE_TEST_MS)
    const task = 'spawn and follow up task lint_checker'
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const dlg = await openCron(page, 'ws-a')
      await createClosingJob(dlg, { agent: 'Codex', name: 'Nightly report', task })
      await clickRunNow(page, 'Nightly report')
      await expect
        .poll(() => codexAnswers(fakeCodexLog(env, 'fake-codex-wire.jsonl')), { timeout: 60_000 })
        .toEqual([`Codex fixture answered: ${task}`])
      await page.waitForTimeout(SEVERAL_CLOSE_CHECKS_MS)
      expect(await histStates(page)).toEqual([expect.not.stringMatching(/^Done/)])
      await expect(oneStillRunning(cronRows(page, 'ws-a'))).toHaveAttribute(
        'title',
        /^agent · lint_checker · working$/m
      )

      fs.writeFileSync(helperWorksForMs, '0')
      await expect
        .poll(() => histStates(page), { timeout: A_RUN_CLOSES_ITSELF_WITHIN_MS })
        .toEqual(['Done — closed itself'])
      await expect(cronRows(page, 'ws-a')).toHaveCount(0, { timeout: 30_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  test('with "Close it" on, once 3 runs of a job are left waiting on work they left, the next run is skipped and the owner told each time; one of them ending lets the next run start again', async ({
    env
  }) => {
    test.setTimeout(300_000)
    gitInit(env.workspaces.a)
    env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const dlg = await openCron(page, 'ws-a')
      await createClosingJob(dlg, { name: 'Nightly report', task: '/bg-monitor 2.1.329' })
      const stillWaiting = expect.stringMatching(/^Done — still waiting on monitor · /)
      const waitingRuns: unknown[] = []
      for (let i = 0; i < 3; i++) {
        await clickRunNow(page, 'Nightly report')
        waitingRuns.push(stillWaiting)
        await expect
          .poll(async () => (await histStates(page)).sort(), { timeout: 120_000 })
          .toEqual(waitingRuns)
      }

      const skipped = 'Skipped — 3 runs are still waiting on work they left'
      const SKIPPED_TWICE = 'Skipped 2 times — 3 runs are still waiting on work they left'
      await clickRunNow(page, 'Nightly report')
      await expect
        .poll(async () => (await histStates(page)).sort(), { timeout: 30_000 })
        .toEqual([...waitingRuns, skipped])
      await clickRunNow(page, 'Nightly report')
      await expect
        .poll(async () => (await histStates(page)).sort(), { timeout: 30_000 })
        .toEqual([...waitingRuns, SKIPPED_TWICE])
      const toldSkipped = (await osOutlets(app)).notifications.filter((n) =>
        n.body.startsWith('Skipped')
      )
      expect(toldSkipped).toEqual([
        { title: 'Nightly report', body: skipped },
        { title: 'Nightly report', body: skipped }
      ])

      const [oldest] = await page.evaluate(async () =>
        (await window.api.cron.list()).live.sort((a, b) => a.dueAt - b.dueAt).map((l) => l.tabId)
      )
      await stopEverythingItLeftWaiting(page, env, [oldest])
      await expect
        .poll(async () => (await histStates(page)).sort(), { timeout: 120_000 })
        .toEqual(['Done — closed itself', stillWaiting, stillWaiting, SKIPPED_TWICE])
      await clickRunNow(page, 'Nightly report')
      await expect
        .poll(async () => (await histStates(page)).sort(), { timeout: 120_000 })
        .toEqual(['Done — closed itself', stillWaiting, stillWaiting, stillWaiting, SKIPPED_TWICE])
    } finally {
      await quitAndClose(app)
    }
  })

  test(`BB-M37 after a relaunch: ${HELD_FROM_THE_MOMENT_THE_RELAUNCH_REOPENS_IT}`, async ({
    env
  }) => {
    test.setTimeout(240_000)
    gitInit(env.workspaces.a)
    env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
    const app1 = await launchApp(env)
    try {
      const page = await app1.firstWindow()
      await waitBooted(page)
      const dlg = await openCron(page, 'ws-a')
      await createClosingJob(dlg, {
        name: 'Nightly report',
        task: `/run ${onceTheRunIsBound(env, START_A_KID)}; ${untilThere(env, 'go-run')}`
      })
      await clickRunNow(page, 'Nightly report')
      await theRunIsHeldByTheSessionItStarted(page, env, 'ws-a', 'Nightly report')
    } finally {
      await quitAndClose(app1)
    }
    await relaunchAndSeeTheRunHeldFromTheStart(env, 'ws-a', 'Nightly report')
  })

  test('BB-M30: closing a run yourself keeps a folder that holds a file not committed, and its History line says why', async ({
    env
  }) => {
    test.setTimeout(180_000)
    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, { name: 'Nightly report', task: '/write report.md' })
      await clickRunNow(page, 'Nightly report')

      const call = await waitNewCall(env, 0)
      const wt = worktreeOf(call)
      const tree = runTree(env.workspaces.a, wt)
      await expect
        .poll(() => fs.existsSync(path.join(tree, 'report.md')), { timeout: 60_000 })
        .toBe(true)
      const row = cronRows(page, 'ws-a')
      await waitTurnDoneThenTheRowCatchesUpBeforeClosingIt(page, 'Nightly report', row)
      await closeCron(page)

      await row.click()
      await expect(row).toHaveClass(/\bactive\b/)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })

      await openCron(page, 'ws-a')
      await expect
        .poll(async () => (await histLines(page))[0], { timeout: 30_000 })
        .toMatchObject({
          state: 'Closed by you',
          wt: ` · ${wt}`,
          folder: ' · folder kept: Changes not committed'
        })
      expect(fs.existsSync(path.join(tree, 'report.md'))).toBe(true)
      expect(branchOf(env.workspaces.a, wt)).not.toBe('')
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('BB-M18 in Codex: with "Close it" on, a Codex run that left a file uncommitted stays open and says so; once the file is gone it closes for good: tab, row, worktree and branch', async ({
    env
  }) => {
    test.setTimeout(180_000)
    installCodex(env)
    gitInit(env.workspaces.a)
    env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await dlg.locator('.chip', { hasText: /^Codex$/ }).click()
      await fillForm(dlg, { name: 'Nightly report', task: '/write report.md' })
      await dlg.locator('.chip', { hasText: 'Close it' }).click()
      await dlg.locator('.modal-foot .btn-primary').click()
      await clickRunNow(page, 'Nightly report')

      await expect.poll(() => codexCalls(env).length, { timeout: 60_000 }).toBe(1)
      const tree = codexCalls(env)[0].cwd
      expect(tree).not.toBe(env.workspaces.a)
      const report = path.join(tree, 'report.md')
      await expect.poll(() => fs.existsSync(report), { timeout: 60_000 }).toBe(true)
      await expect
        .poll(async () => (await histLines(page))[0]?.state, { timeout: 60_000 })
        .toBe('Done — not closed: Changes not committed')
      const row = cronRows(page, 'ws-a')
      await expect(row).toHaveCount(1)
      expect(await tabDisplays(page)).toHaveLength(1)
      const branch = runGit(tree, 'rev-parse', '--abbrev-ref', 'HEAD').trim()

      fs.rmSync(report)
      await expect
        .poll(async () => (await histLines(page))[0]?.state, { timeout: 30_000 })
        .toBe('Done — closed itself')
      await expect.poll(() => tabDisplays(page), { timeout: 30_000 }).toHaveLength(0)
      await expect(row).toHaveCount(0, { timeout: 30_000 })
      await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)
      await expectBranchGone(env.workspaces.a, branch)
    } finally {
      await quitAndClose(app)
    }
  })

  const ASKING_RUNS: {
    agent?: NonNullable<JobSpec['agent']>
    remote?: true
    setUp: (env: E2EEnv) => void
    task?: string
  }[] = [
    { setUp: (env) => gitInit(env.workspaces.a) },
    {
      agent: 'Antigravity',
      setUp: (env) => {
        gitInit(env.workspaces.a)
        installAgy(env)
        trustInAgy(env, env.workspaces.a)
      }
    },
    {
      remote: true,
      setUp: (env) => {
        installFakeRemote(env)
        gitInit(remoteDir(env))
        trustClaudeOnTheMachine(env)
      }
    },
    { agent: 'Codex', remote: true, setUp: installCodexOnFakeRemote, task: 'ask me a colour' },
    {
      agent: 'Antigravity',
      remote: true,
      setUp: (env) => {
        installAgy(env)
        installRemoteAgy(env)
      }
    }
  ]
  for (const { agent, remote, setUp, task } of ASKING_RUNS) {
    test(`BB-M33${agent ? ` in ${agent}` : ''}${remote ? ' on a remote workspace' : ''}: with "Close it" on, a run that asks you stays open asking through several close checks; once you pick an answer and its turn ends, it closes`, async ({
      env
    }) => {
      test.setTimeout(remote ? 360_000 : 180_000)
      setUp(env)
      env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
      const { app, page } = await launchLocalOrRemote(env, remote)
      const wsName = remote ? REMOTE_WS_NAME : 'ws-a'
      const settles = remote ? 90_000 : 30_000
      try {
        await waitBooted(page)
        if (remote) await addRemoteWorkspace(page, env)

        const dlg = await openCron(page, wsName)
        await createClosingJob(dlg, {
          agent,
          name: 'Colour check',
          task: task ?? '/ask Which colour?|Red|Blue'
        })
        await clickRunNow(page, 'Colour check')

        const row = cronRows(page, wsName)
        await expect(row).toHaveClass(/st-approval/, { timeout: remote ? 120_000 : 60_000 })
        await page.waitForTimeout(SEVERAL_CLOSE_CHECKS_MS)
        await expect(row).toHaveClass(/st-approval/)
        expect((await histLines(page)).some((line) => line.state.startsWith('Done'))).toBe(false)
        expect(await tabDisplays(page)).toHaveLength(1)

        const tabId = await row.getAttribute('data-tab-id')
        await closeCron(page)
        await row.click()
        await page.evaluate((t) => window.api.terminal.write(t!, '1'), tabId)
        await openCron(page, wsName)
        await expect
          .poll(async () => (await histLines(page))[0]?.state, { timeout: settles })
          .toBe('Done — closed itself')
        await expect(row).toHaveCount(0, { timeout: settles })
      } finally {
        await quitAndClose(app)
        if (remote) killFakeRemote(env)
      }
    })
  }

  const EVERY_KIND_OF_RUN: typeof ASKING_RUNS = [
    ...ASKING_RUNS,
    {
      agent: 'Codex',
      setUp: (env) => {
        installCodex(env)
        gitInit(env.workspaces.a)
      }
    }
  ]
  const ASKS_WHAT_COMES_NEXT_WHEN_KOLOFT_TELLS_IT_TO: Record<
    NonNullable<JobSpec['agent']> | 'Claude',
    { file: string; line: string }
  > = {
    Claude: { file: 'fake-claude-asks-when-koloft-speaks', line: '/ask Next step?|Go on|Close it' },
    Codex: { file: 'fake-codex-asks-when-koloft-speaks', line: 'ask me' },
    Antigravity: {
      file: 'fake-agy-asks-when-koloft-speaks',
      line: '/ask Next step?|Go on|Close it'
    }
  }
  for (const { agent, remote, setUp } of EVERY_KIND_OF_RUN) {
    test(`in ${agent ?? 'Claude'}${remote ? ' on a remote workspace' : ''}: a run left open that finished, that Koloft told to ask what comes next and that nobody answers goes to sleep with its question open and reads "Done — went to sleep" in History, its row and folder kept, and Run now starts the next run`, async ({
      env
    }) => {
      test.setTimeout(remote ? 420_000 : 240_000)
      setUp(env)
      seedSettings(env, { hintsOff: true })
      env.launchEnv.KOLOFT_NUDGE_AFTER_MS = String(LEFT_ALONE_BEFORE_KOLOFT_TELLS_IT_TO_ASK_MS)
      env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
      env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(ASKING_TO_ASLEEP_MS)
      const asks = ASKS_WHAT_COMES_NEXT_WHEN_KOLOFT_TELLS_IT_TO[agent ?? 'Claude']
      const { app, page } = await launchLocalOrRemote(env, remote)
      const wsName = remote ? REMOTE_WS_NAME : 'ws-a'
      const root = remote ? remoteDir(env) : env.workspaces.a
      const expectStates = (states: string[]): Promise<void> =>
        expect.poll(() => histStates(page), { timeout: remote ? 180_000 : 90_000 }).toEqual(states)
      try {
        await waitBooted(page)
        fs.writeFileSync(path.join(remote ? machineHome(env) : env.home, asks.file), asks.line)
        if (remote) await addRemoteWorkspace(page, env)
        await startSessionIn(page, 'ws-b', agent ? { method: 'Claude' } : {})

        const dlg = await openCron(page, wsName)
        await createJob(page, dlg, { agent, name: 'Nightly report', task: 'look around' })
        await clickRunNow(page, 'Nightly report')
        await expectStates(['Done — went to sleep'])

        const rows = cronRows(page, wsName)
        await expect(rows).toHaveCount(1)
        await expect(rows).toHaveClass(/\bst-idle\b/)
        await expect(rows.locator('.ws-tab-act')).toContainText('Asks:')
        await page.waitForTimeout(ROOM_FOR_A_WRONG_WORKTREE_REMOVAL_MS)
        const [slept] = await histLines(page)
        expect(slept.folder).toBe('')
        if (fs.existsSync(path.join(root, '.git'))) {
          const wt = slept.wt.replace(' · ', '')
          expect(wt).not.toBe('')
          expect(fs.existsSync(runTree(root, wt))).toBe(true)
        }

        await clickRunNow(page, 'Nightly report')
        await expectStates(['Done — went to sleep', 'Done — went to sleep'])
        await expect(rows).toHaveCount(2)
      } finally {
        await quitAndClose(app)
        if (remote) killFakeRemote(env)
      }
    })
  }

  test('BB-M33 in Codex: with "Close it" on, a Codex run whose question goes unanswered past the time the TUI would let it go still asks you; once you pick an answer and its turn ends, it closes', async ({
    env
  }) => {
    test.setTimeout(180_000)
    installCodex(env)
    gitInit(env.workspaces.a)
    env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
    fs.writeFileSync(
      path.join(env.home, 'fake-codex-question-gives-up-ms'),
      String(TUI_GIVES_UP_ON_A_QUESTION_MS)
    )
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await fillForm(dlg, { agent: 'Codex', name: 'Colour check', task: 'ask me a colour' })
      await dlg.locator('.chip', { hasText: 'Close it' }).click()
      await dlg.locator('.modal-foot .btn-primary').click()
      await clickRunNow(page, 'Colour check')

      const row = cronRows(page, 'ws-a')
      await expect(row).toHaveClass(/st-approval/, { timeout: 60_000 })
      await page.waitForTimeout(TUI_GIVES_UP_ON_A_QUESTION_MS * 2)
      await expect(row).toHaveClass(/st-approval/)
      expect((await histLines(page)).some((line) => line.state.startsWith('Done'))).toBe(false)
      expect(await tabDisplays(page)).toHaveLength(1)

      const tabId = await row.getAttribute('data-tab-id')
      await closeCron(page)
      await row.click()
      await page.evaluate((t) => window.api.terminal.write(t!, '2'), tabId)
      await openCron(page, 'ws-a')
      await expect
        .poll(async () => (await histLines(page))[0]?.state, { timeout: 30_000 })
        .toBe('Done — closed itself')
      await expect(row).toHaveCount(0, { timeout: 30_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  test('BB-M07: the clock fires on its own, and takes nothing from you', async ({ env }) => {
    test.setTimeout(240_000)
    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      await startSessionIn(page, 'ws-a')
      const rows = wsRows(page, 'ws-a')
      await expect(rows).toHaveCount(1)

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, {
        name: 'Nightly report',
        task: '/daily-report',
        when: { kind: 'every', n: 1, unit: 'minutes' }
      })
      await closeCron(page)

      await centerTerm(page).click()
      expect(await focusOwner(page)).toBe('tui')

      await expect.poll(() => rows.count(), { timeout: EVERY_MINUTE_DUE_PLUS_TICK_MS }).toBe(2)
      await expect(cronRows(page, 'ws-a')).toHaveCount(1)

      await expect(plainRows(page, 'ws-a')).toHaveClass(/\bactive\b/)
      expect(await focusOwner(page)).toBe('tui')
      await expect.poll(() => tabDisplays(page), { timeout: 30_000 }).toEqual(['block', 'none'])
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('BB-M32: an after-each-run job starts its next run only once the wait has passed since the last run closed itself, and skips nothing meanwhile', async ({
    env
  }) => {
    test.setTimeout(360_000)
    gitInit(env.workspaces.a)
    env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, {
        name: 'Push issues',
        task: 'Look at the issues',
        when: { kind: 'after', n: 1, unit: 'minutes' }
      })
      await clickRunNow(page, 'Push issues')
      await waitNewCall(env, 0)
      await expect
        .poll(async () => (await histLines(page))[0]?.state, {
          timeout: A_RUN_CLOSES_ITSELF_WITHIN_MS
        })
        .toBe('Done — closed itself')
      const closedAt = Date.now()

      await waitNewCall(env, 1, EVERY_MINUTE_DUE_PLUS_TICK_MS)
      expect(Date.now() - closedAt).toBeGreaterThanOrEqual(ONE_MINUTE_LESS_THE_POLL_LAG_MS)
      await expect
        .poll(async () => (await histLines(page)).map((l) => l.state), {
          timeout: A_RUN_CLOSES_ITSELF_WITHIN_MS
        })
        .toEqual(['Done — closed itself', 'Done — closed itself'])
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('BB-M08: jobs survive a relaunch; live runs are closed out, never stored; the run’s tab comes back with its folder as the open run, so Run now skips it, and once you close that tab its folder goes and the next run starts', async ({
    env
  }) => {
    test.setTimeout(240_000)
    gitInit(env.workspaces.a)
    const WHEN_NEXT_TODAY_OR_TOMORROW = /^Every day at 21:00 · next (today|tomorrow) 21:00$/
    let wt = ''
    const app1 = await launchApp(env)
    try {
      const page = await app1.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, { name: 'Nightly report', task: '/daily-report' })
      await clickRunNow(page, 'Nightly report')
      wt = worktreeOf(await waitNewCall(env, 0))
      await expect(cronRows(page, 'ws-a')).toHaveCount(1, { timeout: 60_000 })
      await expect(card(page, 'Nightly report').locator('.job-when')).toHaveText(
        WHEN_NEXT_TODAY_OR_TOMORROW
      )
      await waitTurnStopSoTheTranscriptExistsBeforeClose(page, 'Nightly report')
    } finally {
      await app1.close().catch(() => {})
    }

    const store = readStore(env)
    expect(store?.version).toBe(1)
    expect(store?.jobs).toHaveLength(1)
    expect(JSON.stringify(store)).not.toContain('"live"')
    expect(store?.jobs[0].history[0].state).toBe('ended')

    const app2 = await launchApp(env)
    try {
      const page = await app2.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      await expect(nextRow(page, 'ws-a')).toHaveCount(1, { timeout: 20_000 })
      await expect(nextRow(page, 'ws-a').locator('.ws-next-name')).toHaveText('Nightly report')

      const dlg = await openCron(page, 'ws-a')
      await expect(card(page, 'Nightly report')).toHaveCount(1)
      await expect(card(page, 'Nightly report').locator('.job-when')).toHaveText(
        WHEN_NEXT_TODAY_OR_TOMORROW
      )
      await waitColdRowMarkedBeforeRunNowSoTheCountsAfterMeanSomething(page)

      const row = cronRows(page, 'ws-a')
      await waitRunStateBound(row)
      await expect(card(page, 'Nightly report').locator('.job-last')).toContainText(
        'done — waiting for you',
        { timeout: 20_000 }
      )
      const states = async (): Promise<string[]> => (await histLines(page)).map((l) => l.state)
      await expect.poll(states, { timeout: 20_000 }).toEqual(['Done — waiting for you'])

      const callsWhileOpen = readCalls(env).length
      await clickRunNow(page, 'Nightly report')
      await expect(toastMsg(page)).toHaveText(
        '⏰ Nightly report skipped: the last run is still open'
      )
      await expect
        .poll(states, { timeout: 20_000 })
        .toEqual(['Done — waiting for you', 'Skipped — the last run was still open'])
      expect(readCalls(env)).toHaveLength(callsWhileOpen)

      await page.waitForTimeout(ROOM_FOR_A_WRONG_WORKTREE_REMOVAL_MS)
      const tree = runTree(env.workspaces.a, wt)
      expect(fs.existsSync(tree)).toBe(true)

      await closeCron(page)
      await row.click()
      await expect(row).toHaveClass(/\bactive\b/)
      await sendShortcut(app2, 'shortcut:close-tab')
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)
      await openCron(page, 'ws-a')
      await expect
        .poll(async () => (await histLines(page)).find((l) => l.state === 'Closed by you'), {
          timeout: 20_000
        })
        .toMatchObject({ folder: ' · folder removed' })

      const before = readCalls(env).length
      await clickRunNow(page, 'Nightly report')
      await expect(toastMsg(page)).toHaveText('⏰ Nightly report started')
      await waitNewCall(env, before)
      await expect(dlg).toBeVisible()
      await expect(wsRows(page, 'ws-a')).toHaveCount(2, { timeout: 60_000 })
      await expect(cronRows(page, 'ws-a')).toHaveCount(2, { timeout: 60_000 })
    } finally {
      await app2.close().catch(() => {})
    }
  })

  test('BB-M38: a "Close it" run that Koloft quit on in the middle of its work is told to carry on when the relaunch reopens it, and closes for good once that turn ends', async ({
    env
  }) => {
    test.setTimeout(240_000)
    gitInit(env.workspaces.a)
    env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
    const peerLog = path.join(env.home, 'fake-claude-peer.jsonl')
    const app1 = await launchApp(env)
    try {
      const page = await app1.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      const dlg = await openCron(page, 'ws-a')
      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await fillForm(dlg, { name: 'Nightly report', task: '/busy' })
      await dlg.locator('.chip', { hasText: 'Close it' }).click()
      await dlg.locator('.modal-foot .btn-primary').click()
      await clickRunNow(page, 'Nightly report')
      await waitNewCall(env, 0)
      await expect(cronRows(page, 'ws-a')).toHaveClass(/\bst-working\b/, { timeout: 60_000 })
    } finally {
      await app1.close().catch(() => {})
    }
    expect(fs.existsSync(peerLog)).toBe(false)

    const app2 = await launchApp(env)
    try {
      const page = await app2.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      await expect
        .poll(() => (fs.existsSync(peerLog) ? fs.readFileSync(peerLog, 'utf8') : ''), {
          timeout: 60_000
        })
        .toContain(TOLD_TO_CARRY_ON)
      await openCron(page, 'ws-a')
      await expect
        .poll(async () => (await histLines(page))[0]?.state, { timeout: 60_000 })
        .toBe('Done — closed itself')
    } finally {
      await app2.close().catch(() => {})
    }
  })

  // ADR-0062
  test('a scheduled run that goes on while Koloft is gone is never told to carry on: one that ended meanwhile is done when Koloft opens again, and one still at work reads working, through a crash too, lets no second run start, and with "Close it" closes for good once its turn ends', async ({
    env
  }) => {
    test.setTimeout(400_000)
    gitInit(env.workspaces.a)
    env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
    const opens = async (): Promise<{ app: ElectronApplication; page: Page; pid: number }> => {
      const app = await launchApp(env)
      const page = await app.firstWindow()
      await waitBooted(page)
      return { app, page, pid: app.process().pid! }
    }
    const lastRunIs = (page: Page, job: string, words: string): Promise<void> =>
      expect(card(page, job).locator('.job-last')).toContainText(words, { timeout: 150_000 })
    fs.writeFileSync(path.join(env.home, 'fake-claude-busy-ms'), LONGER_THAN_ANY_ONE_TEST_MS)
    let { app, page, pid } = await opens()
    try {
      for (const name of ['Long report', 'Short report']) {
        const dlg = await openCron(page, 'ws-a')
        await dlg.locator('button.mini', { hasText: 'New job' }).click()
        await fillForm(dlg, { name, task: '/busy' })
        if (name === 'Long report') await dlg.locator('.chip', { hasText: 'Close it' }).click()
        await dlg.locator('.modal-foot .btn-primary').click()
        const before = readCalls(env).length
        await clickRunNow(page, name)
        await waitNewCall(env, before)
        await closeCron(page)
        await expect(cronRows(page, 'ws-a').and(page.locator('.st-working'))).toHaveCount(
          before + 1,
          { timeout: 60_000 }
        )
      }
      const [long, short] = readCalls(env)

      await app.evaluate(({ app: electronApp }) => void setImmediate(() => electronApp.quit()))
      await page.getByRole('button', { name: 'Keep running & quit' }).click()
      await expect.poll(() => processAlive(pid), { timeout: 30_000 }).toBe(false)
      endsItsBusyTurn(env, short)
      await expect
        .poll(() => fs.readFileSync(transcriptFile(env.home, short.cwd, short.sessionId), 'utf8'), {
          timeout: 60_000
        })
        .toContain('Busy turn finished.')

      ;({ app, page, pid } = await opens())
      await openCron(page, 'ws-a')
      await lastRunIs(page, 'Short report', 'done — waiting for you')
      await lastRunIs(page, 'Long report', 'working')

      process.kill(pid, 'SIGKILL')
      await expect.poll(() => processAlive(pid), { timeout: 30_000 }).toBe(false)
      ;({ app, page, pid } = await opens())
      await openCron(page, 'ws-a')
      await lastRunIs(page, 'Long report', 'working')
      await lastRunIs(page, 'Short report', 'done — waiting for you')
      await clickRunNow(page, 'Long report')
      await expect(toastMsg(page)).toHaveText('⏰ Long report skipped: the last run is still open')
      endsItsBusyTurn(env, long)
      await lastRunIs(page, 'Long report', 'done — closed itself')
      expect(readCalls(env)).toHaveLength(2)
      expect(fs.existsSync(path.join(env.home, 'fake-claude-peer.jsonl'))).toBe(false)
    } finally {
      await app.close().catch(() => {})
    }
  })

  // ADR-0062
  test('a scheduled run that ended while Koloft was gone, and was then stopped as it rested long enough, is resumed when Koloft opens again, reads done and is never told to carry on', async ({
    env
  }) => {
    test.setTimeout(240_000)
    gitInit(env.workspaces.a)
    env.launchEnv.KOLOFT_STOPS_WHAT_RESTS_MS = '3000'
    fs.writeFileSync(path.join(env.home, 'fake-claude-busy-ms'), LONGER_THAN_ANY_ONE_TEST_MS)
    let app = await launchApp(env)
    try {
      let page = await app.firstWindow()
      await waitBooted(page)
      const dlg = await openCron(page, 'ws-a')
      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await fillForm(dlg, { name: 'Short report', task: '/busy' })
      await dlg.locator('.modal-foot .btn-primary').click()
      await clickRunNow(page, 'Short report')
      const run = await waitNewCall(env, 0)
      await closeCron(page)
      await expect(cronRows(page, 'ws-a')).toHaveClass(/\bst-working\b/, { timeout: 60_000 })
      const koloft = app.process().pid!
      await app.evaluate(({ app: electronApp }) => void setImmediate(() => electronApp.quit()))
      await page.getByRole('button', { name: 'Keep running & quit' }).click()
      await expect.poll(() => processAlive(koloft), { timeout: 30_000 }).toBe(false)
      expect(processAlive(run.pid)).toBe(true)
      endsItsBusyTurn(env, run)
      await expect.poll(() => processAlive(run.pid), { timeout: 60_000 }).toBe(false)

      app = await launchApp(env)
      page = await app.firstWindow()
      await waitBooted(page)
      expect(resumedId(await waitNewCall(env, 1))).toBe(run.sessionId)
      await openCron(page, 'ws-a')
      await expect(card(page, 'Short report').locator('.job-last')).toContainText(
        'done — waiting for you',
        { timeout: 60_000 }
      )
      expect(fs.existsSync(path.join(env.home, 'fake-claude-peer.jsonl'))).toBe(false)
    } finally {
      await app.close().catch(() => {})
    }
  })

  const agyRunsInPlaceSinceAScheduledRunNeverTrustsItsFreshWorktree = (env: E2EEnv): void => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
  }
  const agyTabLaunches = (env: E2EEnv): { pid: number; argv: string[] }[] =>
    agyCalls(env).filter(
      (c) => !c.argv.includes('-p') && !c.argv.includes('--version') && !readsTheModelList(c)
    )
  type AgentLaunch = { pid: number; argv: string[] }
  const STORED_AGENTS: {
    agent: NonNullable<JobSpec['agent']>
    backend: BackendId
    setUp: (env: E2EEnv) => void
    tabLaunches: (env: E2EEnv) => AgentLaunch[]
  }[] = [
    {
      agent: 'Codex',
      backend: 'codex',
      setUp: (env) => {
        installCodex(env)
        gitInit(env.workspaces.a)
      },
      tabLaunches: codexCalls
    },
    {
      agent: 'Antigravity',
      backend: 'agy',
      setUp: agyRunsInPlaceSinceAScheduledRunNeverTrustsItsFreshWorktree,
      tabLaunches: agyTabLaunches
    }
  ]
  for (const { agent, setUp, tabLaunches } of STORED_AGENTS) {
    test(`BB-M34 in ${agent}: a run whose agent dies after the run started keeps its tab and History reads Agent quit; a run folder it has stays until the tab is closed`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      setUp(env)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const dlg = await openCron(page, 'ws-a')
        await createJob(page, dlg, { agent, name: 'Nightly report', task: 'look around' })
        await clickRunNow(page, 'Nightly report')
        await waitTurnDoneThenTheRowCatchesUpBeforeClosingIt(
          page,
          'Nightly report',
          cronRows(page, 'ws-a')
        )
        const row = wsRows(page, 'ws-a')
        await expect(row).toHaveCount(1)
        const home = runTree(env.workspaces.a, '')
        const [wt] = fs.existsSync(home) ? fs.readdirSync(home) : []
        const tree = wt ? runTree(env.workspaces.a, wt) : ''

        killSession(tabLaunches(env).at(-1)!.pid, env)
        await expect(row.locator('.ws-tab-sub')).toContainText(/killed \(signal \d+\)/, {
          timeout: 30_000
        })
        await expect.poll(() => tabDisplays(page)).toHaveLength(1)
        await expect
          .poll(async () => (await histLines(page))[0]?.state, { timeout: 20_000 })
          .toMatch(/^Agent quit — killed \(signal \d+\)$/)
        if (!tree) return
        await page.waitForTimeout(ROOM_FOR_A_WRONG_WORKTREE_REMOVAL_MS)
        expect(fs.existsSync(tree)).toBe(true)
        await closeCron(page)
        await row.click()
        await expect(row).toHaveClass(/\bactive\b/)
        await sendShortcut(app, 'shortcut:close-tab')
        await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)
      } finally {
        await quitAndClose(app)
      }
    })
  }
  const RUNS_IN_A_FOLDER_THAT_IS_NOT_A_REPO: {
    agent?: NonNullable<JobSpec['agent']>
    remote?: true
    setUp: (env: E2EEnv) => void
  }[] = [
    { setUp: () => {} },
    { agent: 'Codex', setUp: (env) => installCodex(env) },
    { agent: 'Antigravity', setUp: agyRunsInPlaceSinceAScheduledRunNeverTrustsItsFreshWorktree },
    {
      remote: true,
      setUp: (env) => {
        installFakeRemote(env)
        trustClaudeOnTheMachine(env)
      }
    },
    { agent: 'Codex', remote: true, setUp: installCodexOnFakeRemote },
    {
      agent: 'Antigravity',
      remote: true,
      setUp: (env) => {
        installAgy(env)
        installRemoteAgy(env)
      }
    }
  ]
  for (const { agent, remote, setUp } of RUNS_IN_A_FOLDER_THAT_IS_NOT_A_REPO) {
    test(`in ${agent ?? 'Claude'}${remote ? ' on a remote workspace' : ''}: a run in a workspace that is not a git repo keeps the clock mark on its row once you close its tab`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      setUp(env)
      const { app, page } = await launchLocalOrRemote(env, remote)
      const wsName = remote ? REMOTE_WS_NAME : 'ws-a'
      try {
        await waitBooted(page)
        if (remote) await addRemoteWorkspace(page, env)
        const dlg = await openCron(page, wsName)
        await createJob(page, dlg, { agent, name: 'Nightly report', task: 'look around' })
        await clickRunNow(page, 'Nightly report')
        await waitTurnDoneThenTheRowCatchesUpBeforeClosingIt(
          page,
          'Nightly report',
          cronRows(page, wsName)
        )
        const row = wsRows(page, wsName)
        await expect(row).toHaveCount(1)
        await closeCron(page)
        await row.click()
        await expect(row).toHaveClass(/\bactive\b/)
        await sendShortcut(app, 'shortcut:close-tab')
        await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
        await openCron(page, wsName)
        await expect
          .poll(async () => (await histLines(page))[0]?.state, { timeout: 30_000 })
          .toBe('Closed by you')
        await closeCron(page)
        await expect(row.locator('.ws-tab-cron')).toHaveCount(1)
      } finally {
        await quitAndClose(app)
        if (remote) killFakeRemote(env)
      }
    })
  }

  test('the tip about two sessions in one folder, raised by a run that closed itself while the dialog was open, is dropped unseen and does not hold back the next tip', async ({
    env
  }) => {
    test.setTimeout(240_000)
    seedSettings(env, { hintsSeen: [] })
    env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      const sharesTheFolder = wsRows(page, 'ws-a')
      const tabId = await sharesTheFolder.getAttribute('data-tab-id')
      await startSessionIn(page, 'ws-b')

      const dlg = await openCron(page, 'ws-a')
      await createClosingJob(dlg, { name: 'Nightly report', task: 'look around' })
      await clickRunNow(page, 'Nightly report')
      await expect
        .poll(() => histStates(page), { timeout: A_RUN_CLOSES_ITSELF_WITHIN_MS })
        .toEqual(['Done — closed itself'])
      await expect(cronRows(page, 'ws-a')).toHaveCount(0, { timeout: 30_000 })
      await closeCron(page)

      await page.evaluate((id) => window.api.terminal.write(id!, '/need-approval\r'), tabId)
      await expect(sharesTheFolder).toHaveClass(/\bst-approval\b/, { timeout: 30_000 })
      await expect(page.locator('.hint-card[data-hint="approval"]')).toBeVisible()
      await expect
        .poll(() => settingsOnDisk(env).hintsSeen, { timeout: 20_000 })
        .toEqual(['approval'])
    } finally {
      await quitAndClose(app)
    }
  })

  for (const { agent, setUp, tabLaunches } of STORED_AGENTS) {
    const launches = (env: E2EEnv): number => tabLaunches(env).length
    test(`BB-M08 in ${agent}: a run left open at quit, whose process Koloft stops first, comes back as the open run, so Run now skips it`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      setUp(env)
      const app1 = await launchApp(env)
      try {
        const page = await app1.firstWindow()
        await waitBooted(page)
        const dlg = await openCron(page, 'ws-a')
        await createJob(page, dlg, { agent, name: 'Nightly report', task: 'look around' })
        await clickRunNow(page, 'Nightly report')
        await waitTurnStopSoTheTranscriptExistsBeforeClose(page, 'Nightly report')
      } finally {
        await app1.close().catch(() => {})
      }
      expect(readStore(env)?.jobs[0].history[0].state).toBe('ended')

      const app2 = await launchApp(env)
      try {
        const page = await app2.firstWindow()
        await waitBooted(page)
        await waitRunStateBound(cronRows(page, 'ws-a'))
        await openCron(page, 'ws-a')
        await expect(card(page, 'Nightly report').locator('.job-last')).toContainText(
          'done — waiting for you',
          { timeout: 20_000 }
        )

        const launchesWhileOpen = launches(env)
        await clickRunNow(page, 'Nightly report')
        await expect(toastMsg(page)).toHaveText(
          '⏰ Nightly report skipped: the last run is still open'
        )
        expect(launches(env)).toBe(launchesWhileOpen)
      } finally {
        await app2.close().catch(() => {})
      }
    })
  }

  const EVERY_AGENT: (Omit<(typeof STORED_AGENTS)[number], 'agent'> & {
    agent?: JobSpec['agent']
  })[] = [
    { backend: 'claude', setUp: (env) => gitInit(env.workspaces.a), tabLaunches: readCalls },
    ...STORED_AGENTS
  ]
  for (const { agent, backend, setUp, tabLaunches } of EVERY_AGENT) {
    test(`in ${agent ?? 'Claude'}: a "Close it" run's first message opens with when the last run was due and its agent's own session id, then the task, and, for an agent known to follow it, ends telling it to ask with its question tool only what the owner must decide`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      setUp(env)
      const app1 = await launchApp(env)
      try {
        const page = await app1.firstWindow()
        await waitBooted(page)
        const dlg = await openCron(page, 'ws-a')
        await createJob(page, dlg, { agent, name: 'Nightly report', task: 'look around' })
        await storedJobs(env, 1)
      } finally {
        await quitAndClose(app1)
      }
      const store = readStore(env)!
      const lastDue = new Date(2026, 10, 18, 5, 0).getTime()
      const sessionId = backend === 'claude' ? 's-last-run' : `${backend}:local:s-last-run`
      store.jobs[0].history = [{ dueAt: lastDue, state: 'closed', sessionId }]
      store.jobs[0].autoClose = true
      fs.writeFileSync(storePath(env), JSON.stringify(store))

      const app2 = await launchApp(env)
      try {
        const page = await app2.firstWindow()
        await waitBooted(page)
        await openCron(page, 'ws-a')
        await clickRunNow(page, 'Nightly report')
        await expectAClosingRunsFirstMessage(
          () => tabLaunches(env).flatMap((c) => c.argv),
          backend,
          60_000
        )
      } finally {
        await quitAndClose(app2)
      }
    })
  }

  const firstLaunchPid = async (launches: () => { pid: number }[]): Promise<number> => {
    await expect.poll(() => launches().length, { timeout: 60_000 }).toBe(1)
    return launches()[0].pid
  }
  const IDLE_RUNS: {
    agent?: NonNullable<JobSpec['agent']>
    setUp: (env: E2EEnv) => void
    runPid: (env: E2EEnv) => Promise<number>
  }[] = [
    { setUp: () => {}, runPid: async (env) => (await waitNewCall(env, 0)).pid },
    {
      agent: 'Codex',
      setUp: installCodex,
      runPid: (env) => firstLaunchPid(() => codexCalls(env))
    },
    {
      agent: 'Antigravity',
      setUp: (env) => {
        installAgy(env)
        trustInAgy(env, env.workspaces.a)
      },
      runPid: (env) => firstLaunchPid(() => agyTabLaunches(env))
    }
  ]
  for (const { agent, setUp, runPid } of IDLE_RUNS) {
    test(`while idle${agent ? ` in ${agent}` : ''}, a "Close it" run held open by a file not committed keeps its tab awake while an idle plain tab goes to sleep, so it stays the open run and is not written closed`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      setUp(env)
      gitInit(env.workspaces.a)
      seedSettings(env, { hintsOff: true })
      env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
      env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const dlg = await openCron(page, 'ws-a')
        await dlg.locator('button.mini', { hasText: 'New job' }).click()
        await fillForm(dlg, { agent, name: 'Nightly report', task: '/write report.md' })
        await dlg.locator('.chip', { hasText: 'Close it' }).click()
        await dlg.locator('.modal-foot .btn-primary').click()
        await clickRunNow(page, 'Nightly report')
        const run = await runPid(env)
        await expect
          .poll(async () => (await histLines(page))[0]?.state, { timeout: 60_000 })
          .toBe('Done — not closed: Changes not committed')
        await closeCron(page)

        const plain = agent ? { method: 'Claude' as const } : {}
        await startSessionIn(page, 'ws-b', plain)
        await startSessionIn(page, 'ws-a', plain)
        const wsB = fs.realpathSync(env.workspaces.b)
        const idlePlainTab = (): ClaudeCall | undefined =>
          readCalls(env).find((c) => fs.realpathSync(c.cwd) === wsB)
        await expect.poll(() => idlePlainTab(), { timeout: 30_000 }).toBeTruthy()
        await expect.poll(() => processAlive(idlePlainTab()!.pid), { timeout: 30_000 }).toBe(false)
        await page.waitForTimeout(ANOTHER_ROUND_OF_IDLE_SLEEP_MS)

        expect(processAlive(run)).toBe(true)
        await openCron(page, 'ws-a')
        expect((await histLines(page))[0]?.state).toBe('Done — not closed: Changes not committed')
        await clickRunNow(page, 'Nightly report')
        await expect(toastMsg(page)).toHaveText(
          '⏰ Nightly report skipped: the last run is still open'
        )
      } finally {
        await quitAndClose(app)
      }
    })
  }

  const setUpOf = (agent: NonNullable<JobSpec['agent']>): ((env: E2EEnv) => void) =>
    STORED_AGENTS.find((a) => a.agent === agent)!.setUp
  const AGENTS_IN_A_GIT_WORKSPACE: {
    agent: NonNullable<JobSpec['agent']>
    backend: BackendId
    setUp: (env: E2EEnv) => void
    shell: string
    permission?: string
    busyFile: string
    heard: (env: E2EEnv) => string
  }[] = [
    {
      agent: 'Codex',
      backend: 'codex',
      setUp: setUpOf('Codex'),
      shell: '/sh',
      busyFile: 'fake-codex-busy-ms',
      heard: (env) => readIfThere(path.join(env.home, 'fake-codex-wire.jsonl'))
    },
    {
      agent: 'Antigravity',
      backend: 'agy',
      setUp: (env) => {
        installAgy(env)
        trustInAgy(env, env.workspaces.a)
        gitInit(env.workspaces.a)
      },
      shell: '/bash',
      permission: 'Never ask',
      busyFile: 'fake-agy-busy-ms',
      heard: (env) => {
        const brain = path.join(ownersGemini(env), 'antigravity-cli', 'brain')
        return (fs.existsSync(brain) ? fs.readdirSync(brain) : [])
          .map((id) => agyTranscriptOf(env, id))
          .join('\n')
      }
    }
  ]
  for (const { agent, backend, setUp, shell, permission } of AGENTS_IN_A_GIT_WORKSPACE) {
    for (const kid of kidsToStart(backend)) {
      test(`BB-M37 in ${agent}${kid.titled}: ${KEPT_FOR_THE_SESSION_IT_STARTED}`, async ({
        env
      }) => {
        test.setTimeout(240_000)
        setUp(env)
        env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
        const app = await launchApp(env)
        try {
          const page = await app.firstWindow()
          await waitBooted(page)
          const dlg = await openCron(page, 'ws-a')
          await createClosingJob(dlg, {
            agent,
            name: 'Nightly report',
            task: `${shell} ${startAKidOnlyInTheFirstRun(env, kid.backend)}; ${untilThere(env, 'go-run')}`,
            permission
          })
          await clickRunNow(page, 'Nightly report')
          await theRunWaitsForTheSessionItStartedThenClosesItself(
            page,
            env,
            'ws-a',
            'Nightly report',
            kid.backend
          )
        } finally {
          await quitAndClose(app)
        }
      })
    }

    test(`BB-M37 after a relaunch in ${agent}: ${HELD_FROM_THE_MOMENT_THE_RELAUNCH_REOPENS_IT}`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      setUp(env)
      env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const dlg = await openCron(page, 'ws-a')
        await createClosingJob(dlg, {
          agent,
          name: 'Nightly report',
          task: `${shell} ${onceTheRunIsBound(env, START_A_KID)}; ${untilThere(env, 'go-run')}`,
          permission
        })
        await clickRunNow(page, 'Nightly report')
        await theRunIsHeldByTheSessionItStarted(page, env, 'ws-a', 'Nightly report')
      } finally {
        await quitAndClose(app)
      }
      await relaunchAndSeeTheRunHeldFromTheStart(env, 'ws-a', 'Nightly report')
    })
  }

  for (const { agent, setUp, busyFile, heard } of AGENTS_IN_A_GIT_WORKSPACE) {
    test(`BB-M38 in ${agent}: a "Close it" ${agent} run that Koloft quit on in the middle of its work is told to carry on when the relaunch reopens it, and closes for good once that turn ends`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      setUp(env)
      env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
      fs.writeFileSync(path.join(env.home, busyFile), A_TURN_STILL_UNDER_WAY_AT_QUIT_MS)
      const app1 = await launchApp(env)
      try {
        const page = await app1.firstWindow()
        await waitBooted(page)
        const dlg = await openCron(page, 'ws-a')
        await createClosingJob(dlg, { agent, name: 'Nightly report', task: '/busy' })
        await clickRunNow(page, 'Nightly report')
        await expect(cronRows(page, 'ws-a')).toHaveClass(/\bst-working\b/, { timeout: 60_000 })
      } finally {
        await quitAndClose(app1)
      }
      expect(heard(env)).not.toContain(TOLD_TO_CARRY_ON)

      const app2 = await launchApp(env)
      try {
        const page = await app2.firstWindow()
        await waitBooted(page)
        await expect.poll(() => heard(env), { timeout: 60_000 }).toContain(TOLD_TO_CARRY_ON)
        await openCron(page, 'ws-a')
        await expect
          .poll(async () => (await histLines(page))[0]?.state, { timeout: 60_000 })
          .toBe('Done — closed itself')
      } finally {
        await quitAndClose(app2)
      }
    })
  }

  // CODEX§17
  test('BB-M38 in Codex, cut off while it waited for an approval: the run is told to carry on when the relaunch reopens it, takes that as its next turn with nobody typing, and closes for good once that turn ends', async ({
    env
  }) => {
    test.setTimeout(240_000)
    setUpOf('Codex')(env)
    holdTheQueueOfTurnsCutOffIn(env.home)
    env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
    const app1 = await launchApp(env)
    try {
      const page = await app1.firstWindow()
      await waitBooted(page)
      const dlg = await openCron(page, 'ws-a')
      await createClosingJob(dlg, { agent: 'Codex', name: 'Nightly report', task: 'approve it' })
      await clickRunNow(page, 'Nightly report')
      await expect(cronRows(page, 'ws-a')).toHaveClass(/\bst-approval\b/, { timeout: 60_000 })
    } finally {
      await quitAndClose(app1)
    }

    const app2 = await launchApp(env)
    try {
      const page = await app2.firstWindow()
      await waitBooted(page)
      await expect
        .poll(() => promptsAnswered(env.home), { timeout: 60_000 })
        .toEqual([expect.stringContaining(TOLD_TO_CARRY_ON)])
      await openCron(page, 'ws-a')
      await expect
        .poll(async () => (await histLines(page))[0]?.state, { timeout: 60_000 })
        .toBe('Done — closed itself')
    } finally {
      await quitAndClose(app2)
    }
  })

  test('BB-M09: switching a job off is shown; on again counts from now', async ({ env }) => {
    test.setTimeout(300_000)
    const now = new Date()
    test.skip(
      now.getHours() === 23 && now.getMinutes() >= 50,
      'a time 2 minutes from now would fall on the next day'
    )
    const at = hhmm(new Date(now.getTime() + 2 * 60_000))

    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, {
        name: 'Nightly report',
        task: '/daily-report',
        when: { kind: 'daily', at }
      })

      await jobSwitch(page, 'Nightly report').click()
      await expect(card(page, 'Nightly report').locator('.job-when')).toHaveText(
        `Every day at ${unpaddedHour(at)} · off`
      )
      await expect.poll(() => readStore(env)?.jobs[0].enabled, { timeout: 15_000 }).toBe(false)

      await page.waitForTimeout(DUE_PLUS_WINDOW_FIRST_TICKS_MS)
      expect(await wsRows(page, 'ws-a').count()).toBe(0)
      expect(readCalls(env)).toHaveLength(0)

      await jobSwitch(page, 'Nightly report').click()
      await expect(card(page, 'Nightly report').locator('.job-when')).toHaveText(
        `Every day at ${unpaddedHour(at)} · next tomorrow ${at}`,
        { timeout: 20_000 }
      )
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('BB-M10: editing a job re-words it and recomputes the next run', async ({ env }) => {
    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, {
        name: 'Nightly report',
        task: '/daily-report',
        when: { kind: 'daily', at: '21:00' }
      })

      await card(page, 'Nightly report')
        .locator('button.ibtn[aria-label="Edit Nightly report"]')
        .click()
      await expect(dlg.locator('.fgrid')).toBeVisible()
      await dlg.locator('.chip', { hasText: 'Pick days' }).click()
      for (const d of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']) {
        await dlg.locator('.chip.day', { hasText: d }).click()
      }
      await dlg.locator('input[aria-label="at"]').fill('09:00')
      await dlg.locator('.modal-foot .btn-primary').click()
      await expect(dlg.locator('.fgrid')).toHaveCount(0)

      await expect(card(page, 'Nightly report').locator('.job-when')).toHaveText(
        /^Weekdays at 9:00 · next (today|tomorrow|Mon|Tue|Wed|Thu|Fri) 09:00$/
      )
      const [job] = await storedJobs(env, 1)
      expect(job.schedule).toEqual({ kind: 'weekly', days: [1, 2, 3, 4, 5], at: '09:00' })
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('BB-M11: deleting a job asks first, with the exact words; History follows the card', async ({
    env
  }) => {
    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      await createJob(page, await openCron(page, 'ws-a'), { name: 'A', task: '/a' })
      await createJob(page, cronDialog(page), { name: 'B', task: '/b' })
      await expect(cronDialog(page).locator('.job-row.on')).toHaveCount(0)
      await closeCron(page)
      const dlg = await openCron(page, 'ws-a')

      const jobShown = dlg.locator('select[aria-label="Job"] option:checked')
      await showRunHistory(dlg)
      await expect(jobShown).toHaveText('All jobs')
      await showJobs(dlg)
      await card(page, 'B').locator('.job-name').click()
      await expect(jobShown).toHaveText('B')
      await showJobs(dlg)

      await card(page, 'B').locator('button.ibtn[aria-label="Delete B"]').click()
      const acts = card(page, 'B').locator('.job-acts')
      await expect(acts).toContainText('Delete this job and its history? Its sessions are kept.')
      await expect(acts.locator('button.mini.danger')).toHaveText('Delete')
      await expect(acts.locator('button.mini').nth(1)).toHaveText('Keep')

      await acts.locator('button.mini', { hasText: 'Keep' }).click()
      await expect(dlg.locator('.job-row')).toHaveCount(2)

      await card(page, 'B').locator('button.ibtn[aria-label="Delete B"]').click()
      await card(page, 'B').locator('.job-acts button.mini.danger').click()
      await expect(dlg.locator('.job-row')).toHaveCount(1)
      await expect(card(page, 'A')).toHaveCount(1)
      const jobs = await storedJobs(env, 1)
      expect(jobs[0].name).toBe('A')
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('BB-M12: model and permission choices reach claude, once each', async ({ env }) => {
    test.setTimeout(180_000)
    gitInit(env.workspaces.a)
    seedSettings(env, {
      skipPermissions: true,
      accounts: [
        { name: 'alpha', kind: 'oauth', enabled: true, fable: 'unknown', status: 'ok', addedAt: 1 }
      ]
    })
    fs.writeFileSync(
      env.keychainFile,
      JSON.stringify({ 'koloft-dev-claude-oauth': { alpha: 'sk-ant-oat01-fixture-alpha' } })
    )

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, {
        name: 'Job A',
        task: '/job-a',
        model: 'Sonnet',
        effort: 'Extra high',
        permission: 'Never ask'
      })
      await createJob(page, dlg, {
        name: 'Job B',
        task: '/job-b',
        permission: 'Let it edit files without asking'
      })
      await createJob(page, dlg, {
        name: 'Job C',
        task: '/job-c',
        permission: 'Same as my other sessions'
      })

      for (const [i, name] of ['Job A', 'Job B', 'Job C'].entries()) {
        const before = readCalls(env).length
        await clickRunNow(page, name)
        await waitNewCall(env, before)
        expect(readCalls(env)).toHaveLength(i + 1)
      }

      const calls = readCalls(env)
      for (const c of calls) expect(c.oauthToken).toBe('sk-ant-oat01-fixture-alpha')
      const byTask = (t: string): ClaudeCall => calls.find((c) => c.firstPrompt === t)!
      const count = (c: ClaudeCall, flag: string): number => c.argv.filter((a) => a === flag).length

      const a = byTask('/job-a')
      expect(a.argv[a.argv.indexOf('--model') + 1]).toBe('sonnet')
      expect(count(a, '--model')).toBe(1)
      expect(a.argv[a.argv.indexOf('--effort') + 1]).toBe('xhigh')
      expect(count(a, '--effort')).toBe(1)
      expect(count(a, '--dangerously-skip-permissions')).toBe(1)

      const b = byTask('/job-b')
      expect(b.argv[b.argv.indexOf('--permission-mode') + 1]).toBe('acceptEdits')
      expect(count(b, '--model')).toBe(0)
      expect(count(b, '--effort')).toBe(0)
      expect(count(b, '--dangerously-skip-permissions')).toBe(0)

      const c = byTask('/job-c')
      expect(count(c, '--model')).toBe(0)
      expect(count(c, '--permission-mode')).toBe(0)
      expect(count(c, '--dangerously-skip-permissions')).toBe(1)

      await expect(card(page, 'Job A').locator('.job-task')).toHaveText('/job-a · sonnet · xhigh')
    } finally {
      await app.close().catch(() => {})
    }
  })

  const A_TASK_OF_SEVERAL_LINES = [
    `/daily-report please "quote" it's $HOME`,
    'then say what broke last night, in more words than one piece of typing holds, so that it goes in as two or more of them',
    '',
    '第二段: keep \\ and this last line whole'
  ].join('\n')

  // CC§9 ADR-0071
  test('BB-M17: a job in a remote workspace starts claude on the machine with its name, model and permission; claude there gets its task of several lines once, as written, and no command line on the machine, where others can read them, holds any of it; it waits for you when its turn ends, and once you close it its folder on the machine goes', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installFakeRemote(env)
    gitInit(remoteDir(env))
    trustClaudeOnTheMachine(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await expect(page.locator('.ws-head', { hasText: REMOTE_WS_NAME })).toBeVisible({
        timeout: 20_000
      })

      const dlg = await openCron(page, REMOTE_WS_NAME)
      await createJob(page, dlg, {
        name: 'Remote report',
        task: A_TASK_OF_SEVERAL_LINES,
        model: 'Sonnet',
        permission: 'Let it edit files without asking'
      })
      await clickRunNow(page, 'Remote report')

      const call = await waitNewCall(env, 0, 120_000)
      expect(call.cwd).toBe(remoteDir(env))
      expect(call.argv[call.argv.indexOf('--name') + 1]).toBe('Remote report')
      expect(call.argv[call.argv.indexOf('--model') + 1]).toBe('sonnet')
      expect(call.argv[call.argv.indexOf('--permission-mode') + 1]).toBe('acceptEdits')
      const tree = runTree(remoteDir(env), worktreeOf(call))
      await expect.poll(() => fs.existsSync(tree), { timeout: 60_000 }).toBe(true)

      const row = wsRows(page, REMOTE_WS_NAME)
      await waitTurnDoneThenTheRowCatchesUpBeforeClosingIt(page, 'Remote report', row)
      expect(
        claudePromptsIn(readIfThere(machineClaudeTranscript(env, call.sessionId))).filter((p) =>
          p.includes('/daily-report')
        )
      ).toEqual([A_TASK_OF_SEVERAL_LINES])
      noCommandLineOnTheMachineHolds(env, A_TASK_OF_SEVERAL_LINES)
      await closeCron(page)
      await row.click()
      await expect(row).toHaveClass(/\bactive\b/)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect.poll(() => fs.existsSync(tree), { timeout: 90_000 }).toBe(false)
      await openCron(page, REMOTE_WS_NAME)
      await expect
        .poll(async () => (await histLines(page))[0], { timeout: 30_000 })
        .toMatchObject({ state: 'Closed by you', folder: ' · folder removed' })
    } finally {
      await quitAndClose(app)
      killFakeRemote(env)
    }
  })

  const A_WAITING_MARK_HELD_BACK_FOR_THE_ANSWER_WOULD_HAVE_SHOWN_BY_MS = 3_000
  const A_QUESTION_SHOWS_BEFORE_ITS_LATE_NOTIFICATION_MS = 4_000
  type NotingWindow = Window & { rowsThatNeededYou: string[] }
  const noteEveryRowThatNeedsYou = (page: Page): Promise<void> =>
    page.evaluate(() => {
      const noted: string[] = []
      ;(window as unknown as NotingWindow).rowsThatNeededYou = noted
      new MutationObserver(() => {
        for (const row of document.querySelectorAll('.ws-tab'))
          if (
            row.classList.contains('st-approval') ||
            row.querySelector('.ws-tab-unread:not(.just-done)')
          )
            noted.push(row.textContent ?? '')
      }).observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class']
      })
    })
  const rowsThatNeededYou = (page: Page): Promise<string[]> =>
    page.evaluate(() => (window as unknown as NotingWindow).rowsThatNeededYou)
  const noticesThatItNeedsYou = async (app: ElectronApplication): Promise<string[]> =>
    (await osOutlets(app)).notifications
      .map((n) => n.body.split(' · ')[0])
      .filter((reason) => reason === ATTENTION_REASON.approval)

  for (const remote of [false, true]) {
    // CC§14
    test(`BB-M39${remote ? ' on a remote workspace' : ''}: a job set to "Let it edit files without asking" renames a file with one plain mv without asking, its row never showing that it needs you and no notification sent; a mv of another shape still asks you, on its row and with one notification, and is not run`, async ({
      env
    }) => {
      test.setTimeout(remote ? 300_000 : 180_000)
      env.launchEnv.KOLOFT_FAKE_PROGRAM_STATUS = '1'
      if (remote) installFakeRemote(env)
      const root = remote ? remoteDir(env) : env.workspaces.a
      const wsName = remote ? REMOTE_WS_NAME : 'ws-a'
      gitInit(root)
      fs.writeFileSync(path.join(root, 'a.txt'), 'kept\n')
      runGit(root, 'add', 'a.txt')
      runGit(root, 'commit', '-qm', 'a file to move')
      if (remote) trustClaudeOnTheMachine(env)
      const { app, page } = await launchLocalOrRemote(env, remote)
      try {
        await waitBooted(page)
        if (remote) await addRemoteWorkspace(page, env)
        const dlg = await openCron(page, wsName)
        await createJob(page, dlg, {
          name: 'Tidy up',
          task: '/daily-report',
          permission: 'Let it edit files without asking'
        })
        await clickRunNow(page, 'Tidy up')
        const call = await waitNewCall(env, 0, 120_000)
        const row = cronRows(page, wsName)
        await waitTurnDoneThenTheRowCatchesUpBeforeClosingIt(page, 'Tidy up', row)
        const tabId = (await row.getAttribute('data-tab-id'))!
        const lineToTheRun = (line: string): Promise<void> =>
          page.evaluate(([id, keys]) => window.api.terminal.write(id, keys), [tabId, `${line}\r`])
        const inTheRunFolder = (file: string): string =>
          path.join(runTree(root, worktreeOf(call)), file)

        await noteEveryRowThatNeedsYou(page)
        await lineToTheRun('/bash mv a.txt b.txt')
        await expect
          .poll(() => terminalText(page, tabId), { timeout: 30_000 })
          .toContain('Ran: mv a.txt b.txt')
        expect(fs.readFileSync(inTheRunFolder('b.txt'), 'utf8')).toBe('kept\n')
        expect(fs.existsSync(inTheRunFolder('a.txt'))).toBe(false)
        await page.waitForTimeout(A_WAITING_MARK_HELD_BACK_FOR_THE_ANSWER_WOULD_HAVE_SHOWN_BY_MS)
        await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        expect(await rowsThatNeededYou(page)).toEqual([])
        expect(await noticesThatItNeedsYou(app)).toEqual([])

        await lineToTheRun('/bash mv -n b.txt c.txt')
        await expect(row).toHaveClass(/\bst-approval\b/, {
          timeout: A_QUESTION_SHOWS_BEFORE_ITS_LATE_NOTIFICATION_MS
        })
        await expect.poll(() => noticesThatItNeedsYou(app)).toHaveLength(1)
        expect(await rowsThatNeededYou(page)).not.toEqual([])
        expect(fs.existsSync(inTheRunFolder('b.txt'))).toBe(true)
        expect(fs.existsSync(inTheRunFolder('c.txt'))).toBe(false)
      } finally {
        await quitAndClose(app)
        if (remote) killFakeRemote(env)
      }
    })
  }

  const REMOTE_TASK = `/daily-report please "quote" it's $HOME`
  const machineCodexConfig = (env: E2EEnv): string =>
    path.join(machineHome(env), '.koloft', 'codex-home', 'config.toml')
  const machineWire = (env: E2EEnv): CodexWireLine[] =>
    machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')
  const REMOTE_FIELDS_AGENTS: {
    agent: NonNullable<JobSpec['agent']>
    repo: boolean
    setUp: (env: E2EEnv) => void
    pickModel: (dlg: Locator) => Promise<void>
    launched: (env: E2EEnv) => { argv: string[]; cwd: string } | undefined
    task: string
    typedOnceItIsReady?: (env: E2EEnv) => string[]
    flags: string[]
    onTheMachine?: { read: (env: E2EEnv) => unknown; is: unknown }
    named: string
  }[] = [
    {
      agent: 'Codex',
      repo: true,
      setUp: (env) => {
        installCodexOnFakeRemote(env)
        fs.mkdirSync(path.dirname(machineCodexConfig(env)), { recursive: true })
        fs.mkdirSync(remoteDir(env), { recursive: true })
        fs.writeFileSync(
          machineCodexConfig(env),
          `[projects.${JSON.stringify(fs.realpathSync(remoteDir(env)))}]\ntrust_level = "trusted"\n`
        )
      },
      pickModel: (dlg) => dlg.locator('.chip', { hasText: /^Luna$/ }).click(),
      launched: (env) => {
        const start = codexCalls(env).find((c) => c.method === 'thread/start')
        return start && { argv: start.argv, cwd: start.effectiveCwd }
      },
      task: REMOTE_TASK,
      flags: ['-a', 'never', '-s', 'danger-full-access', '-m', 'gpt-6-luna', REMOTE_TASK],
      // CODEX§11 CODEX§17
      onTheMachine: {
        read: (env) => ({
          task: codexPromptsSent(machineWire(env)),
          name: machineWire(env).flatMap(({ direction, frame }) =>
            direction === 'client' && frame.method === 'thread/name/set' ? [frame.params?.name] : []
          ),
          runTreeTrusted:
            /\[projects\."[^"]*\/\.claude\/worktrees\/[^"]+"\]\ntrust_level = "trusted"/.test(
              fs.readFileSync(machineCodexConfig(env), 'utf8')
            )
        }),
        is: { task: [REMOTE_TASK], name: ['Remote report'], runTreeTrusted: true }
      },
      named: 'its name'
    },
    {
      agent: 'Antigravity',
      repo: true,
      setUp: (env) => {
        installAgy(env)
        installRemoteAgy(env)
      },
      pickModel: (dlg) => dlg.locator('.chip', { hasText: /^Neon$/ }).click(),
      launched: (env) => machineAgyCalls(env)[0],
      task: A_TASK_OF_SEVERAL_LINES,
      typedOnceItIsReady: machineAgyGotToldByItsUser,
      flags: ['--model', 'gemini-4-neon', '--dangerously-skip-permissions'],
      // AGY§8 AGY§16 AGY§21 AGY§29 AGY§31 ADR-0071
      onTheMachine: {
        read: (env) => [
          ...new Set(
            machineAgyApiCalls(env)
              .filter((c) => c.method === 'UpdateConversationAnnotations')
              .map((c) => (c.body as { annotations?: { title?: string } }).annotations?.title)
          )
        ],
        is: ['Remote report']
      },
      named:
        'all its lines typed in once when agy is ready and on no command line on the machine, where others can read them, its Neon picked from the models this Mac’s account lists, the job’s name on its row and sent to agy on the machine as its title'
    }
  ]
  for (const {
    agent,
    repo,
    setUp,
    pickModel,
    launched,
    task,
    typedOnceItIsReady,
    flags,
    onTheMachine,
    named
  } of REMOTE_FIELDS_AGENTS) {
    test(`BB-M17 in ${agent}: a job in a remote workspace starts ${agent} on the machine with its task untouched, ${named}, its model and permission, waits for you when its turn ends, and once you close it ${repo ? 'its worktree on the machine goes' : 'the folder it ran in stays'}`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      installFakeRemote(env)
      setUp(env)
      if (repo) gitInit(remoteDir(env))
      const { app, page } = await launchWithRemote(env)
      try {
        await addRemoteWorkspace(page, env)
        await expect(page.locator('.ws-head', { hasText: REMOTE_WS_NAME })).toBeVisible({
          timeout: 20_000
        })
        const dlg = await openCron(page, REMOTE_WS_NAME)
        await dlg.locator('button.mini', { hasText: 'New job' }).click()
        await fillForm(dlg, {
          agent,
          name: 'Remote report',
          task,
          permission: 'Never ask'
        })
        await pickModel(dlg)
        await dlg.locator('.modal-foot .btn-primary').click()
        await expect(dlg.locator('.fgrid')).toHaveCount(0)
        await clickRunNow(page, 'Remote report')

        await expect.poll(() => launched(env), { timeout: 120_000 }).toBeTruthy()
        const { argv, cwd } = launched(env)!
        expect(readCalls(env)).toEqual([])
        expect(argv.slice(-flags.length)).toEqual(flags)
        for (const flag of flags.filter((f) => f.startsWith('-')))
          expect(argv.filter((a) => a === flag)).toHaveLength(1)
        if (onTheMachine)
          await expect
            .poll(() => onTheMachine.read(env), { timeout: 60_000 })
            .toEqual(onTheMachine.is)
        const tree = repo ? runTree(remoteDir(env), path.basename(cwd)) : ''
        if (repo) {
          expect(cwd).toBe(tree)
          expect(fs.existsSync(tree)).toBe(true)
        } else expect(fs.realpathSync(cwd)).toBe(fs.realpathSync(remoteDir(env)))

        const row = wsRows(page, REMOTE_WS_NAME)
        await waitTurnDoneThenTheRowCatchesUpBeforeClosingIt(page, 'Remote report', row)
        await expect(row.locator('.ws-tab-title')).toHaveText('Remote report')
        if (typedOnceItIsReady) {
          expect(typedOnceItIsReady(env).filter((t) => t.includes('/daily-report'))).toEqual([task])
          noCommandLineOnTheMachineHolds(env, task)
        }
        await closeCron(page)
        await row.click()
        await expect(row).toHaveClass(/\bactive\b/)
        await sendShortcut(app, 'shortcut:close-tab')
        if (repo) await expect.poll(() => fs.existsSync(tree), { timeout: 90_000 }).toBe(false)
        await openCron(page, REMOTE_WS_NAME)
        await expect
          .poll(async () => (await histLines(page))[0], { timeout: 30_000 })
          .toMatchObject({ state: 'Closed by you', folder: repo ? ' · folder removed' : '' })
        if (!repo) {
          await page.waitForTimeout(ROOM_FOR_A_WRONG_WORKTREE_REMOVAL_MS)
          expect(fs.existsSync(remoteDir(env))).toBe(true)
          expect((await histLines(page))[0].folder).toBe('')
        }
      } finally {
        await quitAndClose(app)
        killFakeRemote(env)
      }
    })
  }

  const A_TURN_THAT_OUTLASTS_A_RESTART_MS = 120_000
  const A_REOPENED_REMOTE_RUN_SHOWS_ITS_TURN_WITHIN_MS = 90_000
  interface AgentThatRunsOnThere {
    agent: JobSpec['agent']
    name: string
    setUp: (env: E2EEnv) => void
    turnLastsFile: string
    task: string
    logsThere: (env: E2EEnv) => string
    itsTurnsLastWords: string
  }
  const AGENTS_THAT_RUN_ON_IN_TMUX: AgentThatRunsOnThere[] = [
    {
      agent: undefined,
      name: 'Claude Code',
      setUp: trustClaudeOnTheMachine,
      turnLastsFile: 'fake-claude-busy-ms',
      task: '/busy',
      logsThere: (env) =>
        [
          path.join(machineHome(env), 'fake-claude-peer.jsonl'),
          ...readCalls(env).map((call) => machineClaudeTranscript(env, call.sessionId))
        ]
          .map(readIfThere)
          .join('\n'),
      itsTurnsLastWords: 'Busy turn finished.'
    },
    {
      agent: 'Antigravity',
      name: 'Antigravity',
      setUp: (env) => {
        installAgy(env)
        installRemoteAgy(env)
      },
      turnLastsFile: 'fake-agy-delay',
      task: 'write the nightly report',
      logsThere: (env) => {
        const gemini = path.join(machineHome(env), '.gemini')
        const brain = path.join(gemini, 'antigravity-cli', 'brain')
        return fs.existsSync(brain)
          ? fs
              .readdirSync(brain)
              .map((id) => agyTranscriptOf(env, id, gemini))
              .join('\n')
          : ''
      },
      itsTurnsLastWords: 'Answer to: '
    }
  ]
  const turnsThereLast = (env: E2EEnv, turnLastsFile: string, ms: number): void =>
    fs.writeFileSync(path.join(machineHome(env), turnLastsFile), String(ms))
  for (const { agent, name, setUp, turnLastsFile, task, logsThere } of AGENTS_THAT_RUN_ON_IN_TMUX)
    test(`a "Close it" run in ${name} on the machine that Koloft quit on in the middle of its turn is not told to carry on when the relaunch reopens it, as ${name} ran on in tmux there, and it closes for good once that turn ends`, async ({
      env
    }) => {
      test.setTimeout(480_000)
      installFakeRemote(env)
      gitInit(remoteDir(env))
      setUp(env)
      turnsThereLast(env, turnLastsFile, A_TURN_THAT_OUTLASTS_A_RESTART_MS)
      try {
        const first = await launchWithRemote(env)
        try {
          await addRemoteWorkspace(first.page, env)
          const dlg = await openCron(first.page, REMOTE_WS_NAME)
          await dlg.locator('button.mini', { hasText: 'New job' }).click()
          await fillForm(dlg, { agent, name: 'Remote report', task })
          await dlg.locator('.chip', { hasText: 'Close it' }).click()
          await dlg.locator('.modal-foot .btn-primary').click()
          await expect(dlg.locator('.fgrid')).toHaveCount(0)
          await clickRunNow(first.page, 'Remote report')
          await expect(cronRows(first.page, REMOTE_WS_NAME)).toHaveClass(/\bst-working\b/, {
            timeout: 120_000
          })
        } finally {
          await quitAndClose(first.app)
        }
        const app = await launchApp(env)
        try {
          const page = await app.firstWindow()
          await waitBooted(page)
          await expect(cronRows(page, REMOTE_WS_NAME)).toHaveClass(/\bst-working\b/, {
            timeout: A_REOPENED_REMOTE_RUN_SHOWS_ITS_TURN_WITHIN_MS
          })
          await openCron(page, REMOTE_WS_NAME)
          await expect
            .poll(async () => (await histLines(page))[0]?.state, { timeout: 300_000 })
            .toBe('Done — closed itself')
          expect(logsThere(env)).not.toContain(TOLD_TO_CARRY_ON)
        } finally {
          await quitAndClose(app)
        }
      } finally {
        killFakeRemote(env)
      }
    })

  const A_TURN_THAT_ENDS_SOON_AFTER_THE_QUIT_MS = 45_000
  const ENDS_WITHIN_ITS_TIME_PLUS_ROOM_MS = A_TURN_THAT_ENDS_SOON_AFTER_THE_QUIT_MS + 60_000
  const A_REOPENED_REMOTE_RUN_CLOSES_ITSELF_WITHIN_MS =
    A_REOPENED_REMOTE_RUN_SHOWS_ITS_TURN_WITHIN_MS + A_RUN_CLOSES_ITSELF_WITHIN_MS
  const quitsKeepingWhatRuns = async (app: ElectronApplication, page: Page): Promise<void> => {
    const pid = app.process().pid!
    await page.evaluate(() => window.api.app.approveQuit(true)).catch(() => {})
    await expect.poll(() => processAlive(pid), { timeout: 30_000 }).toBe(false)
  }
  const AGENTS_WHOSE_TURN_CAN_END_WHILE_KOLOFT_IS_CLOSED: AgentThatRunsOnThere[] = [
    ...AGENTS_THAT_RUN_ON_IN_TMUX,
    {
      agent: 'Codex',
      name: 'Codex',
      setUp: installCodexOnFakeRemote,
      turnLastsFile: 'fake-codex-busy-ms',
      task: '/busy',
      logsThere: (env) => readIfThere(path.join(machineHome(env), 'fake-codex-wire.jsonl')),
      itsTurnsLastWords: 'Codex fixture answered: /busy'
    }
  ]
  for (const {
    agent,
    name,
    setUp,
    turnLastsFile,
    task,
    logsThere,
    itsTurnsLastWords
  } of AGENTS_WHOSE_TURN_CAN_END_WHILE_KOLOFT_IS_CLOSED)
    // ADR-0039
    test(`a "Close it" run in ${name} on the machine whose turn ended there while Koloft was closed counts as done when Koloft opens again: it closes for good and is never told to carry on`, async ({
      env
    }) => {
      test.setTimeout(480_000)
      installFakeRemote(env)
      gitInit(remoteDir(env))
      setUp(env)
      turnsThereLast(env, turnLastsFile, A_TURN_THAT_ENDS_SOON_AFTER_THE_QUIT_MS)
      env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
      try {
        const first = await launchWithRemote(env)
        try {
          await addRemoteWorkspace(first.page, env)
          const dlg = await openCron(first.page, REMOTE_WS_NAME)
          await createClosingJob(dlg, { agent, name: 'Remote report', task })
          await clickRunNow(first.page, 'Remote report')
          await expect(cronRows(first.page, REMOTE_WS_NAME)).toHaveClass(/\bst-working\b/, {
            timeout: 120_000
          })
          await quitsKeepingWhatRuns(first.app, first.page)
        } finally {
          await quitAndClose(first.app)
        }
        expect(logsThere(env)).not.toContain(itsTurnsLastWords)
        await expect
          .poll(() => logsThere(env), { timeout: ENDS_WITHIN_ITS_TIME_PLUS_ROOM_MS })
          .toContain(itsTurnsLastWords)

        const { app, page } = await launchWithRemote(env)
        try {
          await openCron(page, REMOTE_WS_NAME)
          await expect
            .poll(async () => (await histLines(page))[0]?.state, {
              timeout: A_REOPENED_REMOTE_RUN_CLOSES_ITSELF_WITHIN_MS
            })
            .toBe('Done — closed itself')
          expect(logsThere(env)).not.toContain(TOLD_TO_CARRY_ON)
        } finally {
          await quitAndClose(app)
        }
      } finally {
        killFakeRemote(env)
      }
    })

  // AGY§5
  test('an Antigravity job in a remote git workspace agy trusts there starts in its new worktree on the machine without agy asking whether to trust that folder', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installFakeRemote(env)
    installAgy(env)
    installRemoteAgy(env)
    gitInit(remoteDir(env))
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const dlg = await openCron(page, REMOTE_WS_NAME)
      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await fillForm(dlg, { agent: 'Antigravity', name: 'Remote report', task: 'look around' })
      await dlg.locator('.modal-foot .btn-primary').click()
      await clickRunNow(page, 'Remote report')

      await expect.poll(() => machineAgyCalls(env).length, { timeout: 120_000 }).toBe(1)
      expect(machineAgyCalls(env)[0].cwd).toBe(
        runTree(remoteDir(env), path.basename(machineAgyCalls(env)[0].cwd))
      )
      await expect
        .poll(
          () => page.evaluate(async () => (await window.api.cron.list()).live.map((l) => l.state)),
          { timeout: 120_000 }
        )
        .toEqual([expect.stringMatching(/^(running|done)$/)])
    } finally {
      await quitAndClose(app)
      killFakeRemote(env)
    }
  })

  test('BB-M34 on a remote workspace: a run whose agent dies on the machine keeps its tab reading the agent’s own exit code and its folder on the machine, until you close the tab', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installFakeRemote(env)
    gitInit(remoteDir(env))
    trustClaudeOnTheMachine(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const dlg = await openCron(page, REMOTE_WS_NAME)
      await createJob(page, dlg, { name: 'Remote report', task: '/daily-report' })
      await clickRunNow(page, 'Remote report')

      const call = await waitNewCall(env, 0, 120_000)
      const tree = runTree(remoteDir(env), worktreeOf(call))
      const row = cronRows(page, REMOTE_WS_NAME)
      await waitTurnDoneThenTheRowCatchesUpBeforeClosingIt(page, 'Remote report', row)
      killSession(call.pid, env)

      // PLATFORM§35
      await expect(row.locator('.ws-tab-sub')).toContainText('exited (code 137)', {
        timeout: 60_000
      })
      await expect
        .poll(async () => (await histLines(page))[0]?.state, { timeout: 30_000 })
        .toBe('Agent quit — exited (code 137)')
      await page.waitForTimeout(ROOM_FOR_A_WRONG_WORKTREE_REMOVAL_MS)
      expect(fs.existsSync(tree)).toBe(true)
      await closeCron(page)

      await row.click()
      await expect(row).toHaveClass(/\bactive\b/)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect.poll(() => fs.existsSync(tree), { timeout: 90_000 }).toBe(false)
    } finally {
      await quitAndClose(app)
      killFakeRemote(env)
    }
  })

  test('BB-M08 on a remote workspace: a run left open at quit comes back as the open run, so Run now skips it', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installFakeRemote(env)
    gitInit(remoteDir(env))
    trustClaudeOnTheMachine(env)
    try {
      const first = await launchWithRemote(env)
      try {
        await addRemoteWorkspace(first.page, env)
        const dlg = await openCron(first.page, REMOTE_WS_NAME)
        await createJob(first.page, dlg, { name: 'Remote report', task: '/daily-report' })
        await clickRunNow(first.page, 'Remote report')
        await waitTurnStopSoTheTranscriptExistsBeforeClose(first.page, 'Remote report')
      } finally {
        await quitAndClose(first.app)
      }
      expect(readStore(env)?.jobs[0].history[0].state).toBe('ended')

      const { app, page } = await launchWithRemote(env)
      try {
        await waitRunStateBound(cronRows(page, REMOTE_WS_NAME))
        await openCron(page, REMOTE_WS_NAME)
        await expect(card(page, 'Remote report').locator('.job-last')).toContainText(
          'done — waiting for you',
          { timeout: 30_000 }
        )

        const callsWhileOpen = readCalls(env).length
        await clickRunNow(page, 'Remote report')
        await expect(toastMsg(page)).toHaveText(
          '⏰ Remote report skipped: the last run is still open'
        )
        expect(readCalls(env)).toHaveLength(callsWhileOpen)
      } finally {
        await quitAndClose(app)
      }
    } finally {
      killFakeRemote(env)
    }
  })

  const REMOTE_AGENTS: {
    agent: NonNullable<JobSpec['agent']>
    setUp: (env: E2EEnv) => void
    freshLaunches: (env: E2EEnv) => number
  }[] = [
    {
      agent: 'Codex',
      setUp: (env) => {
        installCodexOnFakeRemote(env)
        gitInit(remoteDir(env))
      },
      freshLaunches: (env) => codexCalls(env).filter((c) => c.method === 'thread/start').length
    },
    {
      agent: 'Antigravity',
      setUp: (env) => {
        installAgy(env)
        installRemoteAgy(env)
      },
      freshLaunches: (env) => machineAgyCalls(env).length
    }
  ]
  const trustRemoteDirInClaude = (env: E2EEnv): void => {
    gitInit(remoteDir(env))
    trustClaudeOnTheMachine(env)
  }
  const REMOTE_PROMPTS: {
    agent?: JobSpec['agent']
    backend: BackendId
    setUp: (env: E2EEnv) => void
    prompts: (env: E2EEnv) => unknown[]
  }[] = [
    {
      backend: 'claude',
      setUp: trustRemoteDirInClaude,
      prompts: (env) => readCalls(env).map((c) => c.firstPrompt)
    },
    { ...REMOTE_AGENTS[0], backend: 'codex', prompts: (env) => codexPromptsSent(machineWire(env)) },
    {
      ...REMOTE_AGENTS[1],
      backend: 'agy',
      prompts: machineAgyGotToldByItsUser
    }
  ]
  for (const { agent, backend, setUp, prompts } of REMOTE_PROMPTS) {
    test(`in ${agent ?? 'Claude'} on a remote workspace: a "Close it" run's first message opens with when the last run was due and its agent's own session id, then the task, and, for an agent known to follow it, ends telling it to ask with its question tool only what the owner must decide`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      installFakeRemote(env)
      setUp(env)
      try {
        const first = await launchWithRemote(env)
        try {
          await addRemoteWorkspace(first.page, env)
          const dlg = await openCron(first.page, REMOTE_WS_NAME)
          await createJob(first.page, dlg, { agent, name: 'Remote report', task: 'look around' })
          await storedJobs(env, 1)
        } finally {
          await quitAndClose(first.app)
        }
        const store = readStore(env)!
        const lastDue = new Date(2026, 10, 18, 5, 0).getTime()
        store.jobs[0].history = [
          { dueAt: lastDue, state: 'closed', sessionId: `${backend}:lab:s-last-run` }
        ]
        store.jobs[0].autoClose = true
        fs.writeFileSync(storePath(env), JSON.stringify(store))

        const { app, page } = await launchWithRemote(env)
        try {
          await openCron(page, REMOTE_WS_NAME)
          await clickRunNow(page, 'Remote report')
          await expectAClosingRunsFirstMessage(() => prompts(env), backend, 120_000)
        } finally {
          await quitAndClose(app)
        }
      } finally {
        killFakeRemote(env)
      }
    })
  }

  type TabLaunch = { told: () => string; resumes: string | undefined }
  const AGY_START_FILE_ENV = 'KOLOFT_AGY_START'
  const AGY_RESUME_FLAG = '--conversation='
  const agyLaunchesWithAStartText = (calls: AgyCall[]): TabLaunch[] =>
    calls.flatMap((c) => {
      const startFile = c.env[AGY_START_FILE_ENV]
      return typeof startFile === 'string'
        ? [
            {
              told: () => fs.readFileSync(startFile, 'utf8'),
              resumes: c.argv
                .find((a) => a.startsWith(AGY_RESUME_FLAG))
                ?.slice(AGY_RESUME_FLAG.length)
            }
          ]
        : []
    })
  const QUIET_RUNS: {
    agent?: NonNullable<JobSpec['agent']>
    remote?: true
    setUp: (env: E2EEnv) => void
    launches: (env: E2EEnv) => TabLaunch[]
  }[] = [
    {
      agent: 'Antigravity',
      setUp: agyRunsInPlaceSinceAScheduledRunNeverTrustsItsFreshWorktree,
      launches: (env) => agyLaunchesWithAStartText(agyCalls(env))
    },
    {
      remote: true,
      setUp: trustRemoteDirInClaude,
      launches: (env) =>
        readCalls(env).map((c) => ({ told: () => promptOf(c), resumes: resumedId(c) }))
    },
    {
      agent: 'Antigravity',
      remote: true,
      setUp: (env) => {
        installAgy(env)
        installRemoteAgy(env)
      },
      launches: (env) => agyLaunchesWithAStartText(agyCalls(env, machineHome(env)))
    }
  ]
  // CC§37 AGY§36 AGY§12
  for (const { agent, remote, setUp, launches } of QUIET_RUNS) {
    test(`in ${agent ?? 'Claude'}${remote ? ' on a remote workspace' : ''}: a run is not told to end its turns asking the owner, nor is its session once resumed from the sidebar`, async ({
      env
    }) => {
      test.setTimeout(480_000)
      if (remote) installFakeRemote(env)
      setUp(env)
      const { app, page } = await launchLocalOrRemote(env, remote)
      const wsName = remote ? REMOTE_WS_NAME : 'ws-a'
      const toldOnLaunch = async (count: number): Promise<void> => {
        await expect.poll(() => launches(env).length, { timeout: 120_000 }).toBe(count)
        const told = launches(env)[count - 1].told()
        expect(told).toContain('HELPERS')
        expect(told).not.toContain('ENDING A TURN')
      }
      try {
        await waitBooted(page)
        if (remote) await addRemoteWorkspace(page, env)
        const dlg = await openCron(page, wsName)
        await createJob(page, dlg, { agent, name: 'Nightly report', task: 'look around' })
        await clickRunNow(page, 'Nightly report')
        await toldOnLaunch(1)

        const row = wsRows(page, wsName)
        await waitTurnDoneThenTheRowCatchesUpBeforeClosingIt(page, 'Nightly report', row)
        const tabId = await row.getAttribute('data-tab-id')
        const runSession = (await page.evaluate(() => window.api.sessions.list())).find(
          (s) => s.tabId === tabId
        )?.nativeSessionId
        expect(runSession).toBeTruthy()
        await closeCron(page)
        await row.click()
        await expect(row).toHaveClass(/\bactive\b/)
        await sendShortcut(app, 'shortcut:close-tab')
        await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
        await row.click()
        await toldOnLaunch(2)
        expect(launches(env)[1].resumes).toBe(runSession)
      } finally {
        await quitAndClose(app)
        if (remote) killFakeRemote(env)
      }
    })
  }

  for (const { agent, setUp, freshLaunches } of REMOTE_AGENTS) {
    test(`BB-M08 in ${agent} on a remote workspace: a run left open at quit comes back as the open run, so Run now skips it`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      installFakeRemote(env)
      setUp(env)
      try {
        const first = await launchWithRemote(env)
        try {
          await addRemoteWorkspace(first.page, env)
          const dlg = await openCron(first.page, REMOTE_WS_NAME)
          await createJob(first.page, dlg, { agent, name: 'Remote report', task: 'look around' })
          await clickRunNow(first.page, 'Remote report')
          await waitTurnStopSoTheTranscriptExistsBeforeClose(first.page, 'Remote report')
        } finally {
          await quitAndClose(first.app)
        }
        expect(readStore(env)?.jobs[0].history[0].state).toBe('ended')
        expect(freshLaunches(env)).toBe(1)

        const { app, page } = await launchWithRemote(env)
        try {
          await openCron(page, REMOTE_WS_NAME)
          await expect(card(page, 'Remote report').locator('.job-last')).toContainText(
            'done — waiting for you',
            { timeout: 90_000 }
          )

          await clickRunNow(page, 'Remote report')
          await expect(toastMsg(page)).toHaveText(
            '⏰ Remote report skipped: the last run is still open'
          )
          await expect
            .poll(async () => (await histLines(page)).map((l) => l.state), { timeout: 20_000 })
            .toEqual(['Done — waiting for you', 'Skipped — the last run was still open'])
          expect(freshLaunches(env)).toBe(1)
        } finally {
          await quitAndClose(app)
        }
      } finally {
        killFakeRemote(env)
      }
    })
  }

  test('BB-M19: a remote job set to "Close it" closes for good once its turn ends: tab, row, and its worktree and branch on the machine', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installFakeRemote(env)
    gitInit(remoteDir(env))
    trustClaudeOnTheMachine(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await expect(page.locator('.ws-head', { hasText: REMOTE_WS_NAME })).toBeVisible({
        timeout: 20_000
      })

      const dlg = await openCron(page, REMOTE_WS_NAME)
      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await fillForm(dlg, { name: 'Remote report', task: '/daily-report' })
      await dlg.locator('.chip', { hasText: 'Close it' }).click()
      await dlg.locator('.modal-foot .btn-primary').click()
      await clickRunNow(page, 'Remote report')

      const call = await waitNewCall(env, 0, 120_000)
      const wt = worktreeOf(call)
      expect(wt).not.toBe('')
      const tree = runTree(remoteDir(env), wt)
      expect(call.effectiveCwd, 'claude ran inside the run worktree').toBe(tree)
      await expect
        .poll(async () => (await histLines(page))[0]?.state, { timeout: 90_000 })
        .toBe('Done — closed itself')
      await expect.poll(() => tabDisplays(page), { timeout: 30_000 }).toHaveLength(0)
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveCount(0, { timeout: 30_000 })
      await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)
      await page.waitForTimeout(ROOM_FOR_A_WRONG_WORKTREE_REMOVAL_MS)
      await expectBranchGone(remoteDir(env), `worktree-${wt}`)
      expect((await histLines(page))[0]).toMatchObject({
        state: 'Done — closed itself',
        wt: ` · ${wt}`,
        folder: ''
      })
    } finally {
      await quitAndClose(app)
      killFakeRemote(env)
    }
  })

  const REMOTE_CLOSE_IT_AGENTS: {
    agent: NonNullable<JobSpec['agent']>
    setUp: (env: E2EEnv) => void
    usesATool: Pick<JobSpec, 'task' | 'permission'>
    ranIn: (env: E2EEnv) => string[]
  }[] = [
    {
      agent: 'Codex',
      setUp: (env) => {
        installCodexOnFakeRemote(env)
        gitInit(remoteDir(env))
      },
      usesATool: { task: '/sh ls' },
      ranIn: (env) =>
        codexCalls(env)
          .filter((c) => c.method === 'thread/start')
          .map((c) => c.effectiveCwd)
    },
    {
      agent: 'Antigravity',
      setUp: (env) => {
        installAgy(env)
        installRemoteAgy(env)
      },
      usesATool: { task: '/bash ls', permission: 'Never ask' },
      ranIn: (env) => machineAgyCalls(env).map((c) => c.cwd)
    }
  ]
  for (const { agent, setUp, usesATool, ranIn } of REMOTE_CLOSE_IT_AGENTS) {
    test(`BB-M19 in ${agent}: a remote job set to "Close it" closes for good once its turn ends: tab, row, and on a git folder its worktree and branch on the machine`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      installFakeRemote(env)
      setUp(env)
      const repo = fs.existsSync(path.join(remoteDir(env), '.git'))
      const branches = (): string => (repo ? runGit(remoteDir(env), 'branch', '--list') : '')
      const branchesBefore = branches()
      const { app, page } = await launchWithRemote(env)
      try {
        await addRemoteWorkspace(page, env)
        await expect(page.locator('.ws-head', { hasText: REMOTE_WS_NAME })).toBeVisible({
          timeout: 20_000
        })
        const dlg = await openCron(page, REMOTE_WS_NAME)
        await dlg.locator('button.mini', { hasText: 'New job' }).click()
        await fillForm(dlg, { agent, name: 'Remote report', ...usesATool })
        await dlg.locator('.chip', { hasText: 'Close it' }).click()
        await dlg.locator('.modal-foot .btn-primary').click()
        await clickRunNow(page, 'Remote report')

        await expect.poll(() => ranIn(env).length, { timeout: 120_000 }).toBe(1)
        const [cwd] = ranIn(env)
        expect(readCalls(env)).toEqual([])
        const wt = repo ? path.basename(cwd) : ''
        if (repo) expect(cwd).toBe(runTree(remoteDir(env), wt))
        else expect(fs.realpathSync(cwd)).toBe(fs.realpathSync(remoteDir(env)))

        await expect
          .poll(async () => (await histLines(page))[0]?.state, { timeout: 90_000 })
          .toBe('Done — closed itself')
        await expect.poll(() => tabDisplays(page), { timeout: 30_000 }).toHaveLength(0)
        await expect(wsRows(page, REMOTE_WS_NAME)).toHaveCount(0, { timeout: 30_000 })
        if (repo) await expect.poll(() => fs.existsSync(cwd), { timeout: 30_000 }).toBe(false)
        await page.waitForTimeout(ROOM_FOR_A_WRONG_WORKTREE_REMOVAL_MS)
        expect(fs.existsSync(remoteDir(env))).toBe(true)
        expect(branches()).toBe(branchesBefore)
        expect((await histLines(page))[0]).toMatchObject({
          state: 'Done — closed itself',
          wt: wt ? ` · ${wt}` : '',
          folder: ''
        })
      } finally {
        await quitAndClose(app)
        killFakeRemote(env)
      }
    })
  }

  const REMOTE_GIT_RUNS: {
    agent?: NonNullable<JobSpec['agent']>
    backend: BackendId
    setUp: (env: E2EEnv) => void
    shell: string
    permission?: string
  }[] = [
    { backend: 'claude', setUp: trustClaudeOnTheMachine, shell: '/run' },
    { agent: 'Codex', backend: 'codex', setUp: installCodexOnFakeRemote, shell: '/sh' },
    {
      agent: 'Antigravity',
      backend: 'agy',
      setUp: (env) => {
        installAgy(env)
        installRemoteAgy(env)
      },
      shell: '/bash',
      permission: 'Never ask'
    }
  ]
  for (const { agent, setUp } of REMOTE_GIT_RUNS) {
    test(`while idle${agent ? ` in ${agent}` : ''} on a remote workspace, a "Close it" run held open by a file not committed keeps its tab awake while an idle plain tab goes to sleep, so it stays the open run and is not written closed`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      installFakeRemote(env)
      setUp(env)
      gitInit(remoteDir(env))
      seedSettings(env, { hintsOff: true })
      env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
      env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
      const { app, page } = await launchWithRemote(env)
      try {
        await addRemoteWorkspace(page, env)
        const dlg = await openCron(page, REMOTE_WS_NAME)
        await createClosingJob(dlg, { agent, name: 'Remote report', task: '/write report.md' })
        await clickRunNow(page, 'Remote report')
        await expect
          .poll(async () => (await histLines(page))[0]?.state, { timeout: 120_000 })
          .toBe('Done — not closed: Changes not committed')
        await closeCron(page)
        const runTab = await cronRows(page, REMOTE_WS_NAME).getAttribute('data-tab-id')

        const plain = agent ? { method: 'Claude' as const } : {}
        await startSessionIn(page, 'ws-b', plain)
        const plainTab = await wsRows(page, 'ws-b').getAttribute('data-tab-id')
        expect(plainTab).toBeTruthy()
        const awakeTabs = async (): Promise<(string | undefined)[]> =>
          (await page.evaluate(() => window.api.sessions.list()))
            .filter((s) => s.alive)
            .map((s) => s.tabId)
        await expect.poll(awakeTabs, { timeout: 30_000 }).toContain(plainTab)
        await startSessionIn(page, 'ws-a', plain)
        await expect.poll(awakeTabs, { timeout: 30_000 }).not.toContain(plainTab)
        await page.waitForTimeout(ANOTHER_ROUND_OF_IDLE_SLEEP_MS)

        expect(await awakeTabs()).toContain(runTab)
        await openCron(page, REMOTE_WS_NAME)
        expect((await histLines(page))[0]?.state).toBe('Done — not closed: Changes not committed')
        await clickRunNow(page, 'Remote report')
        await expect(toastMsg(page)).toHaveText(
          '⏰ Remote report skipped: the last run is still open'
        )
      } finally {
        await quitAndClose(app)
        killFakeRemote(env)
      }
    })
  }

  for (const { agent, backend, setUp, shell, permission } of REMOTE_GIT_RUNS) {
    for (const kid of kidsToStart(backend)) {
      test(`BB-M37${agent ? ` in ${agent}` : ''} on a remote workspace${kid.titled}: ${KEPT_FOR_THE_SESSION_IT_STARTED}`, async ({
        env
      }) => {
        test.setTimeout(300_000)
        installFakeRemote(env)
        setUp(env)
        gitInit(remoteDir(env))
        env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
        const { app, page } = await launchWithRemote(env)
        try {
          await addRemoteWorkspace(page, env)
          const dlg = await openCron(page, REMOTE_WS_NAME)
          await createClosingJob(dlg, {
            agent,
            name: 'Remote report',
            task: `${shell} until koloft session list > /dev/null; do sleep 0.5; done; ${startAKidOnlyInTheFirstRun(env, kid.backend)}; ${untilThere(env, 'go-run')}`,
            permission
          })
          await clickRunNow(page, 'Remote report')
          await theRunWaitsForTheSessionItStartedThenClosesItself(
            page,
            env,
            REMOTE_WS_NAME,
            'Remote report',
            kid.backend
          )
        } finally {
          await quitAndClose(app)
          killFakeRemote(env)
        }
      })
    }

    test(`BB-M37 after a relaunch${agent ? ` in ${agent}` : ''} on a remote workspace: ${HELD_FROM_THE_MOMENT_THE_RELAUNCH_REOPENS_IT}`, async ({
      env
    }) => {
      test.setTimeout(360_000)
      installFakeRemote(env)
      setUp(env)
      gitInit(remoteDir(env))
      env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
      try {
        const { app, page } = await launchWithRemote(env)
        try {
          await addRemoteWorkspace(page, env)
          const dlg = await openCron(page, REMOTE_WS_NAME)
          await createClosingJob(dlg, {
            agent,
            name: 'Remote report',
            task: `${shell} until koloft session list > /dev/null; do sleep 0.5; done; ${onceTheRunIsBound(env, START_A_KID)}; ${untilThere(env, 'go-run')}`,
            permission
          })
          await clickRunNow(page, 'Remote report')
          await theRunIsHeldByTheSessionItStarted(page, env, REMOTE_WS_NAME, 'Remote report')
        } finally {
          await quitAndClose(app)
        }
        await relaunchAndSeeTheRunHeldFromTheStart(env, REMOTE_WS_NAME, 'Remote report')
      } finally {
        killFakeRemote(env)
      }
    })
  }

  test('BB-M38 in Codex on a remote workspace: a "Close it" run that Koloft quit on in the middle of its work, whose app-server on the machine the relaunch ends, is told to carry on when the relaunch reopens it, and closes for good once that turn ends', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installFakeRemote(env)
    installCodexOnFakeRemote(env)
    gitInit(remoteDir(env))
    env.launchEnv.KOLOFT_CRON_CLOSE_RECHECK_MS = String(CLOSE_RECHECK_MS)
    fs.writeFileSync(
      path.join(machineHome(env), 'fake-codex-busy-ms'),
      A_TURN_STILL_UNDER_WAY_AT_QUIT_MS
    )
    const heard = (): string => readIfThere(path.join(machineHome(env), 'fake-codex-wire.jsonl'))
    try {
      const first = await launchWithRemote(env)
      try {
        await addRemoteWorkspace(first.page, env)
        const dlg = await openCron(first.page, REMOTE_WS_NAME)
        await createClosingJob(dlg, { agent: 'Codex', name: 'Remote report', task: '/busy' })
        await clickRunNow(first.page, 'Remote report')
        await expect(cronRows(first.page, REMOTE_WS_NAME)).toHaveClass(/\bst-working\b/, {
          timeout: 120_000
        })
      } finally {
        await quitAndClose(first.app)
      }
      expect(heard()).not.toContain(TOLD_TO_CARRY_ON)

      const { app, page } = await launchWithRemote(env)
      try {
        await expect.poll(heard, { timeout: 120_000 }).toContain(TOLD_TO_CARRY_ON)
        await openCron(page, REMOTE_WS_NAME)
        await expect
          .poll(async () => (await histLines(page))[0]?.state, { timeout: 90_000 })
          .toBe('Done — closed itself')
      } finally {
        await quitAndClose(app)
      }
    } finally {
      killFakeRemote(env)
    }
  })

  test('BB-M13: the workspace forecast row shows the nearest next run', async ({ env }) => {
    const now = new Date()
    test.skip(
      now.getHours() * 60 + now.getMinutes() < 15 ||
        now.getHours() * 60 + now.getMinutes() > 24 * 60 - 15,
      'the case needs a time earlier today AND a time later today'
    )
    const later = hhmm(new Date(now.getTime() + 10 * 60_000))
    const past = hhmm(new Date(now.getTime() - 10 * 60_000))

    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, {
        name: 'Earlier today',
        task: '/earlier',
        when: { kind: 'daily', at: past }
      })
      await createJob(page, dlg, {
        name: 'Later today',
        task: '/later',
        when: { kind: 'daily', at: later }
      })
      await closeCron(page)

      const head = page.locator('.ws-head', { hasText: 'ws-a' })
      await expect(head.locator('.ws-badge.cron')).toHaveCount(0)

      const row = nextRow(page, 'ws-a')
      await expect(row).toHaveCount(1)
      await expect(row.locator('.ws-next-name')).toHaveText('Later today')
      await expect(row.locator('.ws-next-more')).toHaveText('+1')
      await expect(row.locator('.ws-next-at')).toHaveText(`today ${later}`)
      await expect(row.locator('.ws-next-at')).toHaveClass(/\bsoon\b/)
      await expect(row).toHaveAttribute(
        'title',
        `Later today · today ${later}\nEarlier today · tomorrow ${past}\nScheduled jobs…`
      )
      expect(
        await page
          .locator('.ws')
          .filter({ has: page.locator('.ws-head', { hasText: 'ws-a' }) })
          .locator('.ws-tabs')
          .evaluate((el) => (el.firstElementChild as HTMLElement | null)?.className ?? '')
      ).toBe('ws-next')

      await row.click()
      await expect(cronDialog(page)).toBeVisible({ timeout: 15_000 })
      await expect(cronDialog(page).locator('.job-row.on .job-name')).toHaveText('Later today')
      await closeCron(page)

      await head.locator('.fico').click()
      await expect(row).toHaveCount(0)
      await head.locator('.fico').click()
      await expect(row).toHaveCount(1)

      const dlg2 = await openCron(page, 'ws-a')
      await jobSwitch(page, 'Later today').click()
      await expect(dlg2.locator('.job-row.off')).toHaveCount(1)
      await closeCron(page)
      await expect(row.locator('.ws-next-name')).toHaveText('Earlier today')
      await expect(row.locator('.ws-next-more')).toHaveCount(0)
      await expect(row.locator('.ws-next-at')).toHaveText(`tomorrow ${past}`)
      await expect(row.locator('.ws-next-at')).not.toHaveClass(/\bsoon\b/)

      const dlg3 = await openCron(page, 'ws-a')
      await jobSwitch(page, 'Earlier today').click()
      await expect(dlg3.locator('.job-row.off')).toHaveCount(2)
      await closeCron(page)
      await expect(row).toHaveCount(0)
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('BB-M15: the job card counts the run folders on disk', async ({ env }) => {
    gitInit(env.workspaces.a)
    const wtRoot = path.join(env.workspaces.a, '.claude', 'worktrees')
    const made: string[] = []
    for (let i = 1; i <= 11; i++) {
      const dir = path.join(wtRoot, `nightly-report-2609${String(i).padStart(2, '0')}-0900`)
      fs.mkdirSync(dir, { recursive: true })
      made.push(dir)
    }

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, { name: 'Nightly report', task: '/daily-report' })

      const last = card(page, 'Nightly report').locator('.job-last')
      await expect(last).toContainText('11 run folders on disk')
      await expect(last.locator('.am')).toHaveText('11 run folders on disk')

      for (const dir of made.slice(0, 8)) fs.rmSync(dir, { recursive: true, force: true })
      await closeCron(page)
      await openCron(page, 'ws-a')

      await expect(last).toContainText('3 run folders on disk')
      await expect(last.locator('.am')).toHaveCount(0)
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('BB-M16: typing / suggests skill names; nothing else is listed; any name still saves', async ({
    env
  }) => {
    gitInit(env.workspaces.a)
    fs.mkdirSync(path.join(env.workspaces.a, '.claude', 'skills', 'zeta'), { recursive: true })
    fs.writeFileSync(
      path.join(env.workspaces.a, '.claude', 'skills', 'zeta', 'SKILL.md'),
      '---\nname: zeta\ndescription: Last one\n---\n'
    )
    fs.mkdirSync(path.join(env.home, '.claude', 'commands'), { recursive: true })
    fs.writeFileSync(path.join(env.home, '.claude', 'commands', 'beta.md'), '# beta\n')

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await expect(dlg.locator('.fgrid')).toBeVisible()
      await expect(dlg.locator('.wt-list')).toHaveCount(0)

      const task = dlg.locator('[aria-label="What to run"]')
      await task.fill('/')
      await expect(dlg.locator('.wt-list .cb-row .wt-name')).toHaveText(['/zeta', '/beta'])
      await expect(dlg.locator('.wt-list .cb-row').first().locator('.note')).toHaveText('Last one')

      await task.fill('/ze')
      await expect(dlg.locator('.wt-list .cb-row .wt-name')).toHaveText(['/zeta'])
      await page.keyboard.press('Enter')
      await expect(task).toHaveValue('/zeta ')
      await expect(dlg.locator('.wt-list')).toHaveCount(0)

      await dlg.locator('input[aria-label="Name"]').fill('Any name')
      await task.fill('/gamma')
      await task.press('Enter')
      await page.keyboard.type('and more')
      await expect(dlg.locator('.fgrid')).toBeVisible()
      await expect(task).toHaveValue('/gamma\nand more')
      await dlg.locator('input[aria-label="Name"]').press('Enter')
      await expect(dlg.locator('.fgrid')).toBeVisible()
      await expect(dlg.locator('.field-hint.bad')).toHaveCount(0)
      await dlg.locator('.modal-foot .btn-primary').click()
      await expect(dlg.locator('.fgrid')).toHaveCount(0)

      const [job] = await storedJobs(env, 1)
      expect(job.task).toBe('/gamma\nand more')
    } finally {
      await app.close().catch(() => {})
    }
  })

  test("BB-M16 in Codex: a Codex task suggests Codex's own skills after $, and switching back to Claude Code brings back the / list", async ({
    env
  }) => {
    installCodex(env)
    gitInit(env.workspaces.a)
    const put = (dir: string, name: string): void => {
      fs.mkdirSync(path.join(dir, name), { recursive: true })
      fs.writeFileSync(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\n---\n`)
    }
    put(path.join(env.workspaces.a, '.claude', 'skills'), 'zeta')
    put(path.join(env.workspaces.a, '.agents', 'skills'), 'ship')
    put(path.join(env.home, '.codex', 'skills'), 'tidy')

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await dlg.locator('.chip', { hasText: /^Codex$/ }).click()
      const task = dlg.locator('[aria-label="What to run"]')
      const listed = dlg.locator('.wt-list .cb-row .wt-name')

      await task.fill('$')
      await expect(listed).toHaveText(['$ship', '$tidy'])
      await task.fill('$ti')
      await page.keyboard.press('Enter')
      await expect(task).toHaveValue('$tidy ')

      await task.fill('/')
      await expect(dlg.locator('p.field-hint', { hasText: "skill's $name" })).toBeVisible()
      await expect(dlg.locator('.wt-list')).toHaveCount(0)

      await dlg.locator('.chip', { hasText: /^Claude$/ }).click()
      await expect(listed).toHaveText(['/zeta'])
    } finally {
      await quitAndClose(app)
    }
  })

  test("BB-M16 in Codex on a remote workspace: a Codex task suggests the skills in the machine owner's own ~/.codex/skills after $, none of this Mac's, and switching to Claude Code brings its / list without them", async ({
    env
  }) => {
    test.setTimeout(180_000)
    installFakeRemote(env)
    installCodexOnFakeRemote(env)
    gitInit(remoteDir(env))
    const put = (dir: string, name: string): void => {
      fs.mkdirSync(path.join(dir, name), { recursive: true })
      fs.writeFileSync(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\n---\n`)
    }
    put(path.join(remoteDir(env), '.claude', 'skills'), 'zeta')
    put(path.join(remoteDir(env), '.agents', 'skills'), 'ship')
    put(path.join(machineHome(env), '.codex', 'skills'), 'tidy')
    put(path.join(env.home, '.codex', 'skills'), 'only-on-this-mac')

    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const dlg = await openCron(page, REMOTE_WS_NAME)
      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await dlg.locator('.chip', { hasText: /^Codex$/ }).click()
      const task = dlg.locator('[aria-label="What to run"]')
      const listed = dlg.locator('.wt-list .cb-row .wt-name')

      await task.fill('$')
      await expect(listed).toHaveText(['$ship', '$tidy'])

      await task.fill('/')
      await dlg.locator('.chip', { hasText: /^Claude$/ }).click()
      await expect(listed).toHaveText(['/zeta'])
    } finally {
      await quitAndClose(app)
      killFakeRemote(env)
    }
  })

  test("BB-M16 in Antigravity: an Antigravity task suggests the project's .agents skills after /, by the name in each skill file", async ({
    env
  }) => {
    installAgy(env)
    gitInit(env.workspaces.a)
    const put = (dir: string, folder: string, frontMatter: string): void => {
      fs.mkdirSync(path.join(dir, folder), { recursive: true })
      fs.writeFileSync(path.join(dir, folder, 'SKILL.md'), `---\n${frontMatter}\n---\n`)
    }
    put(path.join(env.workspaces.a, '.claude', 'skills'), 'zeta', 'name: zeta')
    put(path.join(env.workspaces.a, '.agents', 'skills'), 'ship-dir', 'name: ship')
    put(path.join(env.workspaces.a, '.agents', 'skills'), 'nameless', 'description: No name')

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await dlg.locator('.chip', { hasText: /^Antigravity$/ }).click()
      const task = dlg.locator('[aria-label="What to run"]')

      await expect(dlg.locator('p.field-hint', { hasText: "skill's /name" })).toContainText(
        'the same as in Antigravity CLI'
      )
      await task.fill('/')
      await expect(dlg.locator('.wt-list .cb-row .wt-name')).toHaveText(['/ship'])
      await page.keyboard.press('Enter')
      await expect(task).toHaveValue('/ship ')
    } finally {
      await quitAndClose(app)
    }
  })

  test('BB-N04: a run is an ordinary session to everything else in Koloft', async ({ env }) => {
    test.setTimeout(240_000)
    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const dlg = await openCron(page, 'ws-a')
      await createJob(page, dlg, { name: 'Nightly report', task: '/daily-report' })
      await clickRunNow(page, 'Nightly report')
      const runCall = await waitNewCall(env, 0)
      const run = cronRows(page, 'ws-a')
      await expect(run).toHaveCount(1, { timeout: 60_000 })
      await expect(run).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      await closeCron(page)

      const wtDlg = await openWorktreeSession(page, 'ws-a')
      await wtDlg.getByRole('textbox').click()
      await page.keyboard.type('byhand')
      await page.keyboard.press('Enter')
      await expect(wtDlg).toHaveCount(0)
      const hand = plainRows(page, 'ws-a')
      await expect(hand).toHaveCount(1, { timeout: 60_000 })
      await expect(hand).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })

      await openMenu(page, run)
      const runMenu = await menuItemTexts(page)
      await closeMenu(page)
      await openMenu(page, hand)
      const handMenu = await menuItemTexts(page)
      await closeMenu(page)
      expect(runMenu).toEqual(handMenu)

      await hand.click()
      await expect(hand).toHaveClass(/\bactive\b/)
      await expect(auxIcon(page, 'Workbench')).toHaveAttribute('aria-disabled', 'false')
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(page.locator('.modal')).toHaveCount(0)
      await expect(hand).toHaveClass(/\bcold\b/, { timeout: 30_000 })

      await run.click()
      await expect(run).toHaveClass(/\bactive\b/)
      await expect(auxIcon(page, 'Workbench')).toHaveAttribute('aria-disabled', 'false')
      const before = readCalls(env).length
      await clickAppMenuItem(app, page, 'restart-session')
      const restart = await waitNewCall(env, before)
      expect(resumedId(restart)).toBe(runCall.sessionId)

      await expect(run).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(page.locator('.modal')).toHaveCount(0)
      await landsOnTheWorkspaceRow(page, 'ws-a')
      await expect.poll(() => tabDisplays(page), { timeout: 30_000 }).toEqual([])
    } finally {
      await app.close().catch(() => {})
    }
  })
})
