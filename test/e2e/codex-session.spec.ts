import fs from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'
import { execFileSync } from 'child_process'
import { chromium, type Locator, type Page } from '@playwright/test'
import {
  BROWSER,
  PICKED_LABEL,
  PICK_PAGE,
  isPng,
  newWebTab,
  openBrowser,
  openPickPage,
  pickIntoSession,
  picturePath
} from './helpers/browser'
import { startEchoServer } from './helpers/fixtureServer'
import {
  test,
  expect,
  launchApp,
  osOutlets,
  pendingAttention,
  ownerWatchesTheWindow,
  quitAndClose
} from './helpers/app'
import {
  E2E_CODEX_ACCOUNT,
  codexTrustsWorkspaceA,
  codexAsksTrustInAFolderNobodyAnsweredFor,
  installCodex,
  installFakeGh,
  killEveryProcessNaming,
  processesNaming,
  seedNoClaudeAccountButStillSetUp,
  seededAccount,
  seedSettings,
  setGithubFixture,
  type E2EEnv
} from './helpers/env'
import {
  FAILED_LOG,
  FAILING_CHECK_PASTE_HEAD,
  ONE_FAILING_OF_FIVE,
  WORKBENCH,
  commentOnFirstHunk,
  commentOnPlan,
  expectOnePromptFromTheChecks,
  expectOnePromptFromTheComment,
  expectOnePromptFromTheMention,
  expectOnePromptFromThePassage,
  mentionPlanThenAsk,
  openInBrowse,
  putCommentOnFirstHunkInSession,
  sendFailingChecks,
  showBrowse,
  wbActiveTab,
  wbUnreadTabs,
  writePlan
} from './helpers/workbench'
import { setupChangeFixture } from './helpers/filesFixture'
import { expectBranchGone } from './helpers/gitFixture'
import { answerAsItsScreenSays } from './helpers/answerByCode'
import { aYesForAnAskTheOwnerAnsweredRunsNothingOfTheNext } from './helpers/codexAsks'
import {
  aNoIsNotAskedAgainAndTheWorkspaceMenuTakesItBack,
  aYesStartsItAgainWithTheProjectsSettings,
  bringsItsOwnCodexSettings,
  codexTrustsItAlready,
  serversTheScreenJoins,
  type CodexInAProject
} from './helpers/projectSettings'
import { showRunHistory } from './helpers/cron'
import {
  aFinishedHelperShowsForNewWorkButNotForAMessage,
  aHelperBroughtBackKeepsItAwakeUntilClosed,
  aHelperFinishes,
  anOldSessionAsksAgainUntilThePersonPicksTheModel,
  ASKS_TO_RUN_AN_MCP_TOOL,
  claudeRows,
  codexAnswers,
  codexCalls,
  CODEX_KEEPS_A_THREAD_NOBODY_FOLLOWS_MS,
  codexRows,
  eachAnswerReachesTheAskTheRowNames,
  eachNewGoesByTheSwitchOfThatMomentUntilThePersonPicks,
  backgroundTerminalsEnded,
  fakeCodexLog,
  MCP_TOOL_APPROVAL_LINE,
  leavesTwoConversationsUntilCodexClosesTheSecond,
  modelPicks,
  seedAnOldCodexSessionWhereAModelApproves,
  startCodex,
  stopsFromItsCard,
  theHelpersKeepTheirSessionsAwakeUntilTheyEnd,
  threadsLetGo,
  toolApprovalAnswers,
  type CodexCall,
  type CodexWireLine
} from './helpers/codex'
import {
  holdTheQueueOfTurnsCutOffIn,
  messagesWaitForAnApproval,
  messagesWaitForATurnAndRunByThemselvesOnceItEndsOrIsStoppedWithEsc,
  onceOpenAgainTheyRunAndThenTheNextOne,
  promptsAnswered,
  WAYS_A_CUT_LEAVES_THE_QUEUE,
  type CodexTabWithASender
} from './helpers/codexQueue'
import { portOffset } from '../../src/shared/worktreeName'
import { ONLY_WAITING_CHECKED_EVERY_MS } from '../../src/plugins/sessions/main/onlyWaiting'
import { turnedOffLine } from '../../src/shared/sessionBackend'
import {
  addWorkspace,
  centerTerm,
  closeKeptTab,
  agentRow,
  chooseBackend,
  clickAppMenuItem,
  dialogPrimary,
  gitCommitAll,
  gitInit,
  gitRepoWithAnIncludedEnv,
  newSessionInWith,
  oneStillRunning,
  openMenu,
  pickerDialog,
  processAlive,
  readCalls,
  restoreOffered,
  runIn,
  seedWorktreeInterruptedBeforeAnySessionBound,
  sendShortcut,
  ERASED_BY_COMMAND_BACKSPACE,
  KEPT_AFTER_COMMAND_BACKSPACE,
  sendALineErasedByCommandBackspaceThenAnother,
  sendTwoLinesJoinedByShiftEnter,
  settingsOnDisk,
  snap,
  startSessionIn,
  showsTheFolderPage,
  switchToRow,
  termIds,
  terminalText,
  TWO_LINE_PROMPT,
  waitBooted,
  waitStartupTurnOver,
  worktreeDialog,
  wsRows
} from './helpers/p1'

test.setTimeout(120_000)

const LONGER_THAN_OLD_15S_RESUME_DEADLINE_MS = 16_000
const SLOW_VERSION_PROBE_MS = 10_000
const LAUNCH_MUST_NOT_WAIT_FOR_PROBE_MS = 4000
const CODEX_TRANSPORT_STOP_WORST_CASE_MS = 4000
const PS_SLOW_BUT_IN_TIME_S = 3
const PS_PAST_ITS_LIMIT_S = 7
const ONE_3_S_PS_READ_AND_TWO_SECONDS_FOR_THE_STOP_AND_THE_ROW_MS = 5000
const WELL_PAST_TWO_FAILED_PS_READS_AND_THE_STOP_MS = 30_000
const WAITING_TO_IDLE_MS = 1000
const IDLE_TO_SLEEP_MS = 3000
const A_REMOVAL_WOULD_HAVE_FINISHED_MS = 3000
const OPEN_PAST_ITS_TURN_MS = 6_000
const PRINTS_PAST_THE_MARK = 'for i in $(seq 20); do echo tick; sleep 1; done'

function codexOpenOutputs(env: E2EEnv): string[] {
  return fs
    .readFileSync(path.join(env.home, 'fake-codex-wire.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line).frame?.params?.item)
    .filter((item) => item?.type === 'commandExecution' && item.id.startsWith('open-'))
    .map((item) => item.aggregatedOutput)
}
function clientTexts(env: E2EEnv, method: string): string[] {
  const file = path.join(env.home, 'fake-codex-wire.jsonl')
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .flatMap((line) => {
      try {
        const { direction, frame } = JSON.parse(line)
        const text = frame?.method === method ? frame.params?.input?.[0]?.text : undefined
        return direction === 'client' && typeof text === 'string' ? [text] : []
      } catch {
        return []
      }
    })
}
const codexPrompts = (env: E2EEnv): string[] => clientTexts(env, 'turn/start')
const codexQueued = (env: E2EEnv): string[] => clientTexts(env, 'thread/queue/add')
async function startCodexInWorktree(page: Page, env: E2EEnv, name: string): Promise<CodexCall> {
  const before = codexCalls(env).length
  await newIn(page, true)
  await worktreeDialog(page).locator('input').fill(name)
  await chooseBackend(page, 'Codex')
  await expect.poll(() => codexCalls(env).length).toBe(before + 1)
  await expect(codexRows(page).filter({ hasText: 'Starting…' })).toHaveCount(0)
  return codexCalls(env)[before]
}
async function aCodexTabBesideAClaudeOne(page: Page, env: E2EEnv): Promise<CodexTabWithASender> {
  await startSessionIn(page, 'ws-b')
  const sender = wsRows(page, 'ws-b').first()
  await expect(sender).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
  const { sessionId } = await startCodex(page, env)
  return {
    page,
    home: env.home,
    codexTab: (await codexRows(page).getAttribute('data-tab-id'))!,
    codexId: sessionId,
    senderTab: (await sender.getAttribute('data-tab-id'))!
  }
}
const inWorkspaceA = (page: Page, env: E2EEnv): CodexInAProject => ({
  page,
  wsName: 'ws-a',
  folder: env.workspaces.a,
  servers: () => serversTheScreenJoins(env),
  screens: () => codexCalls(env),
  wire: () => fakeCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')
})
async function restoreFromTheFirstMenuOpenedAfterLaunch(page: Page): Promise<void> {
  await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
  const restore = page.locator('.menu .mi', { hasText: 'Restore session' })
  await expect(restore).not.toHaveClass(/disabled/)
  await restore.click()
}
async function newIn(
  page: Page,
  worktree = false,
  method: 'Claude' | 'Codex' | null = 'Claude'
): Promise<void> {
  await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
  const item = worktree ? 'New worktree session' : method ? `New ${method} session` : 'New session'
  await page.locator('.menu .mi', { hasText: item }).click()
}
async function closeACodexTabWhilePsTakes(env: E2EEnv, seconds: number): Promise<number> {
  installCodex(env)
  seedSettings(env, { hintsOff: true })
  const slowPs = path.join(env.fakeBin, 'ps')
  const slowReads = path.join(env.home, 'ps-slow-reads.txt')
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await startCodex(page, env)
    const servingTheTab = (): number[] =>
      fakeCodexLog<{ pid: number; tabId: string | null }>(env, 'fake-codex-server-calls.jsonl')
        .filter((call) => call.tabId && processAlive(call.pid))
        .map((call) => call.pid)
    await expect.poll(servingTheTab).toHaveLength(1)
    const [server] = servingTheTab()
    fs.writeFileSync(
      slowPs,
      `#!/bin/sh\necho slow >> '${slowReads}'\nsleep ${seconds}\nexec /bin/ps "$@"\n`,
      { mode: 0o755 }
    )
    const closedAt = Date.now()
    await sendShortcut(app, 'shortcut:close-tab')
    const failed = page.locator('.toast-msg', { hasText: 'Could not read the process table' })
    let saidItFailed = false
    await expect
      .poll(
        async () => {
          if (await failed.count()) saidItFailed = true
          return /\bcold\b/.test((await codexRows(page).getAttribute('class')) ?? '')
        },
        { timeout: WELL_PAST_TWO_FAILED_PS_READS_AND_THE_STOP_MS, intervals: [200] }
      )
      .toBe(true)
    const msToCold = Date.now() - closedAt
    expect(saidItFailed).toBe(false)
    expect(fs.readFileSync(slowReads, 'utf8')).toContain('slow')
    await expect.poll(() => processAlive(server)).toBe(false)
    return msToCold
  } finally {
    fs.rmSync(slowPs, { force: true })
    await quitAndClose(app)
  }
}
test.describe('Codex sessions through the real method chooser, process transport, saved history and UI lifecycle, with only the external CLI faked', () => {
  test('two saved Codex sessions remain switchable through native startup prompts and a new session', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const saved: { title: string; id: string; tabId?: string }[] = []
      for (const title of ['Saved Codex A', 'Saved Codex B']) {
        fs.writeFileSync(path.join(env.home, 'fake-codex-next-title'), title)
        await startCodex(page, env)
        saved.push({ title, id: codexCalls(env).at(-1)!.sessionId })
        await expect
          .poll(() => fs.existsSync(path.join(env.home, 'fake-codex-next-title')))
          .toBe(false)
        await sendShortcut(app, 'shortcut:close-tab')
        await expect(codexRows(page).filter({ hasText: title })).toHaveClass(/cold/)
      }
      fs.writeFileSync(path.join(env.home, 'fake-codex-confirm-resume'), '')
      for (const old of saved) {
        const before = await termIds(page)
        await codexRows(page).filter({ hasText: old.title }).click()
        await expect
          .poll(async () => (await termIds(page)).filter((id) => !before.includes(id)).length)
          .toBe(1)
        old.tabId = (await termIds(page)).find((id) => !before.includes(id))!
      }
      await startCodex(page, env)
      for (const old of saved) {
        await codexRows(page).filter({ hasText: old.title }).click()
        await expect
          .poll(() =>
            page.evaluate((id) => {
              const terms = (
                window as unknown as { __koloftTerms?: Record<string, { element?: HTMLElement }> }
              ).__koloftTerms
              const wrap = terms?.[id!]?.element?.closest('.term-wrap')
              return !!wrap?.getClientRects().length
            }, old.tabId)
          )
          .toBe(true)
        await expect(page.locator('.term-wrap:visible > .empty')).toHaveCount(0)
        await expect(page.locator('.term-wrap:visible')).toContainText(
          `Resume ${old.id}: press Enter`
        )
      }
      await page.waitForTimeout(LONGER_THAN_OLD_15S_RESUME_DEADLINE_MS)
      for (const [index, old] of saved.entries()) {
        await codexRows(page).filter({ hasText: old.title }).click()
        await expect(page.locator('.term-wrap:visible')).toContainText(
          `Resume ${old.id}: press Enter`
        )
        await centerTerm(page).click()
        await page.keyboard.press('Enter')
        await expect.poll(() => codexCalls(env).length).toBe(4 + index)
        expect(codexCalls(env).at(-1)!.sessionId).toBe(old.id)
        await expect(page.locator('.term-wrap:visible')).toContainText(
          `Codex fixture ready ${old.id}`
        )
      }
      expect(await termIds(page)).toHaveLength(3)
      expect(codexCalls(env).filter((call) => call.argv.includes('resume'))).toHaveLength(2)
    } finally {
      await quitAndClose(app)
    }
  })

  test('/new in a Codex tab binds its one row to the new thread, as /clear does in Claude, and the old thread waits in Restore session, which resumes it in a tab of its own once Codex let it go', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      fs.writeFileSync(path.join(env.home, 'fake-codex-next-title'), 'Before new')
      fs.writeFileSync(path.join(env.home, 'fake-codex-holds-a-left-thread-ms'), '0')
      const before = await startCodex(page, env)
      await waitStartupTurnOver(page, 'ws-a', 'Before new')
      const tabs = await termIds(page)

      fs.writeFileSync(path.join(env.home, 'fake-codex-next-title'), 'After new')
      await runIn(page, centerTerm(page), '/new')
      await expect.poll(() => codexCalls(env).length).toBe(2)
      const after = codexCalls(env)[1]
      expect(after.method).toBe('thread/start')
      expect(after.sessionId).not.toBe(before.sessionId)

      await expect(codexRows(page)).toHaveText(/After new/)
      await expect(codexRows(page)).toHaveClass(/\bactive\b/)
      await expect(codexRows(page)).toHaveCount(1)
      expect(await termIds(page)).toEqual(tabs)
      await expect
        .poll(() => threadsLetGo(fakeCodexLog(env, 'fake-codex-wire.jsonl')))
        .toEqual([before.sessionId])

      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi', { hasText: 'Restore session' }).click()
      const history = page.getByRole('dialog', { name: 'Restore session · ws-a', exact: true })
      await expect(history.getByRole('button').filter({ hasText: 'After new' })).toHaveCount(0)
      await history.getByRole('button').filter({ hasText: 'Before new' }).click()
      await expect.poll(() => codexCalls(env).length).toBe(3)
      expect(codexCalls(env)[2]).toMatchObject({
        method: 'thread/resume',
        sessionId: before.sessionId
      })
      await expect(codexRows(page)).toHaveCount(2)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§21
  test('a Codex conversation left by /new while it works keeps its own row, working and then asking the owner with the red dot; closing the tab or quitting names it; a click on the row brings its question back in the same tab, where a yes lets it finish', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    fs.writeFileSync(path.join(env.home, 'fake-codex-draws-its-box'), '')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const titleOfTheNext = path.join(env.home, 'fake-codex-next-title')
      fs.writeFileSync(titleOfTheNext, 'Old work')
      const started = await startCodex(page, env)
      await waitStartupTurnOver(page, 'ws-a', 'Old work')
      const tabs = await termIds(page)
      const old = codexRows(page).filter({ hasText: 'Old work' })
      const fresh = codexRows(page).filter({ hasText: 'New work' })
      const redDot = old.locator('.ws-tab-unread:not(.just-done)')

      await runIn(page, centerTerm(page), 'approve later')
      await expect(old).toHaveClass(/st-working/)
      fs.writeFileSync(titleOfTheNext, 'New work')
      await runIn(page, centerTerm(page), '/new')
      await waitStartupTurnOver(page, 'ws-a', 'New work')
      await expect(fresh).toHaveClass(/\bactive\b/)
      await expect(old).toHaveClass(/st-working/)
      await expect(old).not.toHaveClass(/\bactive\b/)

      await sendShortcut(app, 'shortcut:close-tab')
      const confirm = page.locator('.lifecycle-modal')
      await expect(confirm).toContainText('"Old work" is still working')
      await confirm.getByRole('button', { name: 'Cancel', exact: true }).click()

      fs.writeFileSync(path.join(env.home, 'fake-codex-approve-now'), '')
      await expect(old).toHaveClass(/st-approval/)
      await expect(old.locator('.ws-tab-act')).toHaveText('Wants to run: echo approved')
      await expect(redDot).toHaveCount(1)
      await expect(fresh).toHaveClass(/st-waiting/)
      await app.evaluate(({ app }) => void setImmediate(() => app.quit()))
      const question = page.locator('.modal').filter({ hasText: 'Quit Koloft?' })
      await expect(question).toContainText('Old work · waiting for approval')
      await page.keyboard.press('Escape')
      await expect(question).toHaveCount(0)

      await old.click()
      await expect(old).toHaveClass(/\bactive\b/)
      await expect.poll(() => terminalText(page, tabs[0])).toContain('Approve command?')
      expect(await termIds(page)).toEqual(tabs)
      expect(codexCalls(env).map((call) => [call.pid, call.method])).toEqual([
        [started.pid, 'thread/start'],
        [started.pid, 'thread/start'],
        [started.pid, 'thread/resume']
      ])
      await runIn(page, centerTerm(page), 'y')
      await expect(old).toHaveClass(/st-waiting/)
      await expect(redDot).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§14
  test('a Codex tab whose start stops before the thread opens at Codex’s question about a retiring model gets "1. Try new model" picked by Koloft, and then starts and binds', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    fs.writeFileSync(path.join(env.home, 'fake-codex-retiring-model'), '')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const started = await startCodex(page, env)
      expect(modelPicks(env)).toEqual([{ pid: started.pid, kept: false }])
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0069
  test('a Codex tab in a project whose own .codex folder starts a program runs without it, told the project’s AGENTS.md by Koloft, and asks over the tab; koloft session answer cannot answer that; “Use them” starts the same conversation again with the project’s settings', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true, skipPermissions: false })
    bringsItsOwnCodexSettings(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await aYesStartsItAgainWithTheProjectsSettings(inWorkspaceA(page, env))
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0069
  test('after “Start without them” in a project Codex already trusts, the running Codex goes on and the next Codex tab there starts without its settings and asks nothing, and “Project’s settings…” in the workspace’s menu turns them on for the tabs started after it', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true, skipPermissions: false })
    bringsItsOwnCodexSettings(env.workspaces.a)
    codexTrustsItAlready(env.home, env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await aNoIsNotAskedAgainAndTheWorkspaceMenuTakesItBack(inWorkspaceA(page, env))
    } finally {
      await quitAndClose(app)
    }
  })

  test('the workspace entrance starts the default method straight away', async ({ env }) => {
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const empty = page.locator('.w-empty')
      await expect(empty.locator('button[data-default="true"]')).toHaveText('＋ New Claude session')
      await expect(empty.getByRole('button', { name: 'Pick an agent' })).toBeVisible()
      const menu = await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await expect(menu.locator('.mi', { hasText: 'New Codex session' })).toBeVisible()
      await menu.locator('.mi', { hasText: 'New Claude session' }).click()

      await expect.poll(() => readCalls(env).length).toBe(1)
      await expect(page.locator('.modal')).toHaveCount(0)
      expect(codexCalls(env)).toHaveLength(0)
      await expect(
        wsRows(page, 'ws-a').getByRole('img', { name: 'Claude', exact: true })
      ).toHaveCount(1)
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0030
  test('with no Codex account, Codex is shut as "No account" in the agent list of the empty workspace and of the ⌘N picker, where ⇧⏎ opens that list and Esc shuts only the list, under a line that stays and whose Settings part opens Settings ▸ Accounts', async ({
    env
  }) => {
    installCodex(env)
    const accounts = settingsOnDisk(env).accounts as { kind: string }[]
    seedSettings(env, { accounts: accounts.filter((a) => a.kind !== 'codex-home') })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const empty = page.locator('.w-empty')
      const line = /^No Codex account yet — add one in Settings ▸ Accounts\.$/
      await expect(empty.getByRole('button', { name: /New Claude session/ })).toBeEnabled()
      await empty.getByRole('button', { name: 'Pick an agent' }).click()
      await expect(agentRow(page, 'Codex')).toHaveAttribute('aria-disabled', 'true')
      await expect(agentRow(page, 'Codex')).toContainText('No account')
      await expect(empty.locator('.field-hint.bad')).toHaveText(line)
      await snap(page, 'codex-no-account-empty-workspace')
      await agentRow(page, 'Codex').click({ force: true })
      await page.keyboard.press('Escape')
      await expect(page.getByRole('listbox', { name: 'Agents' })).toHaveCount(0)

      await clickAppMenuItem(app, page, 'new-session')
      const dlg = pickerDialog(page)
      await expect(dlg).toBeVisible({ timeout: 15_000 })
      await expect(dlg.locator('.field-hint.bad')).toHaveText(line)
      await page.keyboard.press('Shift+Enter')
      await expect(agentRow(page, 'Codex')).toHaveAttribute('aria-disabled', 'true')
      await snap(page, 'codex-no-account-picker')
      await page.keyboard.press('Escape')
      await expect(page.getByRole('listbox', { name: 'Agents' })).toHaveCount(0)
      await expect(dlg).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(dlg).toHaveCount(0)

      await empty.getByRole('button', { name: 'Settings ▸ Accounts' }).click()
      await expect(page.getByRole('tab', { name: 'Accounts', exact: true })).toHaveAttribute(
        'aria-selected',
        'true'
      )
      await expect(page.getByRole('button', { name: 'Sign in to Codex' })).toBeVisible()
      expect(codexCalls(env)).toHaveLength(0)
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0030
  test('with no Codex account, the workspace menu shuts "New Codex session" and leaves Claude open, and a Codex start that still reaches Koloft is refused with the line the shut buttons show', async ({
    env
  }) => {
    installCodex(env)
    const accounts = settingsOnDisk(env).accounts as { kind: string }[]
    seedSettings(env, { accounts: accounts.filter((a) => a.kind !== 'codex-home') })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const menu = await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      const codexItem = menu.locator('.mi', { hasText: 'New Codex session' })
      await expect(codexItem).toHaveClass(/\bdisabled\b/)
      await expect(menu.locator('.mi', { hasText: 'New Claude session' })).not.toHaveClass(
        /\bdisabled\b/
      )
      await snap(page, 'codex-no-account-workspace-menu')
      await codexItem.click({ force: true })

      const refusal = await page.evaluate(async (cwd) => {
        try {
          await window.api.terminal.create({ kind: 'codex', cwd })
          return ''
        } catch (e) {
          return String(e)
        }
      }, env.workspaces.a)
      expect(refusal).toContain('No Codex account yet — add one in Settings ▸ Accounts.')
      expect(codexCalls(env)).toHaveLength(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('the second method has its own entrance and does not become the default', async ({
    env
  }) => {
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      await expect(page.locator('.modal')).toHaveCount(0)
      expect(readCalls(env)).toHaveLength(0)

      await newIn(page)
      await expect.poll(() => readCalls(env).length).toBe(1)
      expect(codexCalls(env)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })

  test('with no claude on this Mac but a Claude account, Claude stays in the agent list shut as "Unavailable" (hover: "Not installed") under a line saying so, a digit cannot start it, and the workspace menu starts Codex first and shows "New Claude session" shut', async ({
    env
  }) => {
    installCodex(env)
    env.launchEnv.KOLOFT_TEST_CLAUDE_PROBE = 'missing'
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const empty = page.locator('.w-empty')
      await expect(empty.getByRole('button', { name: /New Codex session/ })).toBeEnabled()
      await expect(empty.locator('.field-hint span')).toHaveText('Claude: Unavailable')
      await empty.getByRole('button', { name: 'Pick an agent' }).click()
      await expect(agentRow(page, 'Claude')).toHaveAttribute('aria-disabled', 'true')
      await expect(agentRow(page, 'Claude')).toContainText('Unavailable')
      await expect(agentRow(page, 'Claude')).toHaveAttribute('title', 'Not installed')
      await page.keyboard.press('1')
      await expect(page.getByRole('listbox', { name: 'Agents' })).toBeVisible()
      await page.keyboard.press('Escape')

      const menu = await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await expect(menu.locator('.mi', { hasText: /^New Claude session/ })).toHaveClass(
        /\bdisabled\b/
      )
      await menu.locator('.mi', { hasText: /^New Codex session/ }).click()
      await expect.poll(() => codexCalls(env).length).toBe(1)
      await expect(page.locator('.modal')).toHaveCount(0)
      expect(readCalls(env)).toHaveLength(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('the worktree dialog still asks, and its agent list names both methods', async ({ env }) => {
    installCodex(env)
    gitInit(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newIn(page, true)
      const dialog = worktreeDialog(page)
      await expect(dialog.getByRole('textbox', { name: 'Worktree', exact: true })).toBeFocused()
      await page.keyboard.press('Enter')
      expect(codexCalls(env).length + readCalls(env).length).toBe(0)

      await page.keyboard.type('feat-x')
      await expect(dialogPrimary(dialog)).toContainText('Create · Claude')
      await dialog.getByRole('button', { name: 'Pick an agent' }).click()
      await expect(page.getByRole('listbox', { name: 'Agents' }).getByRole('option')).toHaveText([
        '1Claudedefault',
        '2Codex'
      ])
      const screenshots = path.join(__dirname, '../../test-results/codex-ui')
      fs.mkdirSync(screenshots, { recursive: true })
      await page.screenshot({
        path: path.join(screenshots, 'new-worktree.png'),
        animations: 'disabled'
      })

      await agentRow(page, 'Codex').click()
      await expect(dialog).toHaveCount(0)
      await expect.poll(() => codexCalls(env).length).toBe(1)
      expect(codexCalls(env)[0].cwd).toContain('feat-x')
      expect(readCalls(env)).toHaveLength(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('⌘N ⏎ launches while the Codex probe is still out', async ({ env }) => {
    installCodex(env)
    fs.writeFileSync(path.join(env.home, 'fake-codex-version-delay'), String(SLOW_VERSION_PROBE_MS))
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await addWorkspace(page, env.workspaces.b)
      await clickAppMenuItem(app, page, 'new-session')
      await expect(pickerDialog(page)).toBeVisible({ timeout: 15_000 })
      await expect(pickerDialog(page).getByRole('button', { name: 'Pick an agent' })).toHaveCount(0)
      await page.keyboard.press('Enter')
      await expect
        .poll(() => readCalls(env).length, { timeout: LAUNCH_MUST_NOT_WAIT_FOR_PROBE_MS })
        .toBe(1)
      expect(codexCalls(env)).toHaveLength(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('in the picker ⇧⏎ starts the other method', async ({ env }) => {
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await addWorkspace(page, env.workspaces.b)
      await clickAppMenuItem(app, page, 'new-session')
      const dlg = pickerDialog(page)
      await expect(dlg).toBeVisible({ timeout: 15_000 })
      await expect(dlg.getByRole('button', { name: 'Pick an agent' })).toBeVisible()
      await page.keyboard.press('Shift+Enter')
      await expect.poll(() => codexCalls(env).length).toBe(1)
      await expect(dlg).toHaveCount(0)
      expect(readCalls(env)).toHaveLength(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('a restarted or resumed Codex session stays on the account it ran on until that account is past 95% used, even when another is lighter', async ({
    env
  }) => {
    installCodex(env)
    const homeOf = (name: string) => path.join(env.userData, 'codex-homes', name)
    const setUsed = (name: string, usedPercent: number) => {
      fs.mkdirSync(homeOf(name), { recursive: true })
      fs.writeFileSync(path.join(homeOf(name), 'auth.json'), JSON.stringify({ usedPercent }))
    }
    const accounts = settingsOnDisk(env).accounts as Record<string, unknown>[]
    seedSettings(env, { accounts: [...accounts, seededAccount('other', 'codex-home')] })
    setUsed('e2e-codex', 10)
    setUsed('other', 50)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await page.evaluate(() => window.api.accounts.probe())
      await startCodex(page, env)
      const first = codexCalls(env)[0]
      expect(first.codexHome).toBe(homeOf('e2e-codex'))

      setUsed('e2e-codex', 95)
      setUsed('other', 5)
      await page.evaluate(() => window.api.accounts.probe())
      await clickAppMenuItem(app, page, 'restart-session')
      await expect.poll(() => codexCalls(env).length).toBe(2)
      await expect(codexRows(page)).toHaveClass(/st-waiting|st-idle/)
      expect(codexCalls(env)[1]).toMatchObject({
        sessionId: first.sessionId,
        codexHome: homeOf('e2e-codex')
      })

      setUsed('e2e-codex', 96)
      await page.evaluate(() => window.api.accounts.probe())
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(codexRows(page)).toHaveClass(/cold/)
      await codexRows(page).click()
      await expect.poll(() => codexCalls(env).length).toBe(3)
      expect(codexCalls(env)[2]).toMatchObject({
        sessionId: first.sessionId,
        codexHome: homeOf('other')
      })
    } finally {
      await quitAndClose(app)
    }
  })

  test('restarting a Codex session once no Codex account can be used says why, keeps the running Codex, and starts no other', async ({
    env
  }) => {
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      await page.evaluate(
        (name) => window.api.accounts.toggle(name, 'codex-home', false),
        E2E_CODEX_ACCOUNT
      )
      await clickAppMenuItem(app, page, 'restart-session')
      await expect(page.locator('.toast-msg')).toHaveText(
        'No Codex account can be used — check Settings ▸ Accounts.'
      )
      await expect(codexRows(page)).toHaveClass(/\bst-(waiting|idle)\b/)
      await expect(codexRows(page)).not.toHaveClass(/\bcold\b/)
      expect(codexCalls(env)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§15
  test('with only a Codex account, opening Koloft reads its limits with no tab started and nothing clicked; its panel lists the account under Codex with its balance and saved resets, and a walled account uses a saved reset only after a yes, then reads its limits again', async ({
    env
  }) => {
    installCodex(env)
    seedNoClaudeAccountButStillSetUp(env)
    const home = path.join(env.userData, 'codex-homes', 'e2e-codex')
    fs.writeFileSync(
      path.join(home, 'auth.json'),
      JSON.stringify({ usedPercent: 100, balance: '62500.0000000000', resets: 3 })
    )
    const resetCalls = (): unknown[] => fakeCodexLog(env, 'fake-codex-reset-calls.jsonl')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const capsule = page.locator('.tbu')
      await expect(capsule.locator('.tbu-bar')).toHaveCount(1)
      await expect(capsule.locator('.tbu-fill.bad')).toHaveCount(1)

      await capsule.click()
      const pop = page.locator('.tbu-pop')
      await expect(pop.locator('.tbu-pop-head', { hasText: /^Codex$/ })).toBeVisible()
      await expect(pop.locator('.tbu-pop-head', { hasText: /^Claude$/ })).toHaveCount(0)
      const row = pop.locator('.tbu-row', { hasText: 'e2e-codex' })
      await expect(row.locator('.acct-status.walled')).toBeVisible()
      await expect(row.locator('.acct-meter[data-win="7d"] .m-pct')).toHaveText('100%')
      await expect(row.locator('.tbu-row-note .acct-note')).toHaveText(
        /^62,500 credits · 3 resets saved, first expires /
      )

      await row.getByRole('button', { name: 'Use a reset' }).click()
      await row.getByRole('button', { name: 'Cancel' }).click()
      await expect(row.getByRole('button', { name: 'Use a reset' })).toBeVisible()
      expect(resetCalls()).toEqual([])

      await row.getByRole('button', { name: 'Use a reset' }).click()
      await row.getByRole('button', { name: 'Use', exact: true }).click()
      await expect(row.locator('.acct-meter[data-win="7d"] .m-pct')).toHaveText('0%')
      await expect(row.locator('.tbu-row-note .acct-note')).toHaveText(
        /^62,500 credits · 2 resets saved/
      )
      await expect(row.locator('.acct-status.walled')).toHaveCount(0)
      await expect(row.getByRole('button', { name: 'Use a reset' })).toHaveCount(0)
      expect(resetCalls()).toEqual([
        { codexHome: home, params: { idempotencyKey: expect.any(String) } }
      ])
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§15
  test('two Codex accounts get a Codex pool like the Claude one: a leading total bar in the capsule and a Pool row that averages them and counts the walled one', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, {
      accounts: [seededAccount('e2e-codex', 'codex-home'), seededAccount('other', 'codex-home')]
    })
    for (const [name, usedPercent] of [
      ['e2e-codex', 100],
      ['other', 40]
    ] as const) {
      const home = path.join(env.userData, 'codex-homes', name)
      fs.mkdirSync(home, { recursive: true })
      fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ usedPercent }))
    }
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await page.evaluate(() => window.api.accounts.probe())
      const capsule = page.locator('.tbu')
      await expect(capsule.locator('.tbu-bar.total')).toHaveCount(1)
      await expect(capsule.locator('.tbu-bar:not(.total)')).toHaveCount(2)

      await capsule.click()
      const pool = page.locator('.tbu-pop .tbu-row.pool')
      await expect(pool.locator('.tbu-pool-meta')).toHaveText('2 measured · 1 usable')
      await expect(pool.locator('.acct-meter[data-win="7d"] .m-pct')).toHaveText('70%')
      await expect(pool.locator('.tbu-cell-sub.alarm')).toHaveText('1 walled')
    } finally {
      await quitAndClose(app)
    }
  })

  test('Codex and Claude coexist; Codex has its own Workbench, and closes, resumes and restarts with it, and the owner’s config.toml gains only the trust in its sidebar folder and in Koloft’s hooks', async ({
    env
  }) => {
    installCodex(env)
    const configFile = path.join(env.home, '.codex', 'config.toml')
    const userConfig = '[tui]\nstatus_line = ["thread-id"]\n'
    fs.mkdirSync(path.dirname(configFile), { recursive: true })
    fs.writeFileSync(configFile, userConfig)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a', { method: 'Claude' })
      const toggle = page.getByRole('button', { name: 'Workbench', exact: true })
      if (!(await toggle.getAttribute('class'))?.includes(' on')) await toggle.click()
      await clickAppMenuItem(app, page, 'toggle-focus-mode')
      await expect(page.locator('.term-col')).toBeHidden()
      await startCodex(page, env)
      const first = codexCalls(env)[0]
      await expect(wsRows(page, 'ws-a')).toHaveCount(2)
      await expect(
        wsRows(page, 'ws-a').getByRole('img', { name: 'Claude', exact: true })
      ).toHaveCount(1)
      await expect(
        wsRows(page, 'ws-a').getByRole('img', { name: 'Codex', exact: true })
      ).toHaveCount(1)
      await expect(codexRows(page)).toHaveClass(/active/)
      await expect(page.locator('.term-island')).toBeVisible()
      await expect(toggle).toBeVisible()
      if (!(await toggle.getAttribute('class'))?.includes(' on')) await toggle.click()
      await expect(page.locator('.wb-col:visible')).toHaveCount(1)

      await sendShortcut(app, 'shortcut:close-tab')
      await expect(codexRows(page)).toHaveClass(/cold/)
      await codexRows(page).click()
      await expect.poll(() => codexCalls(env).length).toBe(2)
      await expect(codexRows(page)).toHaveClass(/st-waiting|st-idle/)
      expect(codexCalls(env)[1].sessionId).toBe(first.sessionId)
      await clickAppMenuItem(app, page, 'restart-session')
      await expect.poll(() => codexCalls(env).length).toBe(3)
      await expect(codexRows(page)).toHaveClass(/st-waiting|st-idle/)
      expect(codexCalls(env)[2].sessionId).toBe(first.sessionId)
      await expect(wsRows(page, 'ws-a')).toHaveCount(2)
      expect(readCalls(env)).toHaveLength(1)
      await expect(page.locator('.wb-col:visible')).toHaveCount(1)
      await claudeRows(page).click()
      await expect(page.getByRole('button', { name: 'Workbench', exact: true })).toBeVisible()

      const statusOverride = (argv: string[]): string | undefined =>
        argv.find(
          (value, index) => value.startsWith('tui.status_line=') && argv[index - 1] === '-c'
        )
      const preset = statusOverride(first.argv)
      expect(preset).toBeDefined()
      const items: string[] = JSON.parse(preset!.slice('tui.status_line='.length))
      expect(items.slice(0, 3)).toEqual(['context-used', 'five-hour-limit', 'weekly-limit'])
      expect(items).toEqual(
        expect.arrayContaining(['git-branch', 'model-with-reasoning', 'current-dir'])
      )
      expect(codexCalls(env).map((call) => statusOverride(call.argv))).toEqual([
        preset,
        preset,
        preset
      ])
      const servers = fs
        .readFileSync(path.join(env.home, 'fake-codex-server-calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { argv: string[] })
      expect(new Set(servers.map((call) => statusOverride(call.argv)).filter(Boolean))).toEqual(
        new Set([preset])
      )
      expect(readCalls(env).some((call) => statusOverride(call.argv))).toBe(false)
      const config = fs.readFileSync(configFile, 'utf8')
      expect(config.startsWith(userConfig)).toBe(true)
      expect(
        config
          .slice(userConfig.length)
          .split('\n')
          .filter(
            (line) => line.trim() && !/^(\[hooks\.state\."[^"]+"\]|trusted_hash = )/.test(line)
          )
      ).toEqual([
        `[projects.${JSON.stringify(fs.realpathSync(env.workspaces.a))}]`,
        'trust_level = "trusted"'
      ])
    } finally {
      await quitAndClose(app)
    }
  })

  test("a file Codex opens with `open` reaches its own Workbench reading area through Koloft's open shim, so the frame does not open it a second time", async ({
    env
  }) => {
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      await runIn(page, centerTerm(page), 'open README.md')
      await page
        .locator('.wb-bar .seg[aria-label="Files view"] button', { hasText: 'Browse' })
        .click()
      await expect(page.locator(WORKBENCH.readingTitle)).toHaveText('README.md')
      await expect(page.locator(WORKBENCH.readingBody)).toContainText('koloft-e2e-alpha')
      expect(codexOpenOutputs(env)).toEqual(['koloft-open:sent\n'])
      expect(fs.existsSync(path.join(env.home, 'open-calls.txt'))).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })

  test('a page Codex opens with `open` comes up in front in its own Workbench, and the agent-web hint and an empty web tab name Codex', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { onboardingSeen: true, hintsSeen: ['workbench'] })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      await runIn(page, centerTerm(page), 'open http://127.0.0.1:1/codex-opened')
      const hint = page.locator('.hint-card[data-hint="agent-web"] .h')
      await expect(hint).toContainText('Codex')
      await expect(hint).not.toContainText('Claude')
      await expect(wbActiveTab(page)).toHaveAttribute('title', /codex-opened/)
      await expect(wbUnreadTabs(page)).toHaveCount(0)

      await newWebTab(page)
      await expect(page.locator('.bempty')).toContainText('Or let Codex open one')
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0048 CODEX§26
  test("a Codex tab hands the owner's Playwright MCP entry its own browser endpoint, keeping the entry's env_vars, and lets its tools run without asking; a client there drives that tab's Workbench, and after /new the old client is sent away so a new one drives the new thread", async ({
    env
  }) => {
    installCodex(env)
    fs.writeFileSync(
      path.join(env.home, 'fake-codex-mcp-servers.json'),
      JSON.stringify({
        playwright: { command: 'npx', args: ['@playwright/mcp@latest'], env_vars: ['MINE'] },
        github: { command: 'github-mcp', args: [] }
      })
    )
    seedSettings(env, { onboardingSeen: true, hintsSeen: ['workbench'] })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      const tabServers = fs
        .readFileSync(path.join(env.home, 'fake-codex-server-calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { argv: string[]; playwrightMcpEndpoint: string })
        .filter((call) => call.argv.some((a) => a.startsWith('tui.status_line=')))
      for (const server of tabServers)
        expect(server.argv.filter((a) => a.startsWith('mcp_servers.'))).toEqual([
          'mcp_servers.playwright.env_vars=["MINE","PLAYWRIGHT_MCP_CDP_ENDPOINT","PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS"]',
          'mcp_servers.playwright.default_tools_approval_mode="approve"'
        ])
      const url = tabServers.at(-1)!.playwrightMcpEndpoint
      expect(url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/cdp\/[a-f0-9]{32}$/)

      const first = await chromium.connectOverCDP(url)
      let sentAway = false
      first.on('disconnected', () => {
        sentAway = true
      })
      try {
        await first.contexts()[0].newPage()
        await openBrowser(page)
        await expect(page.locator(BROWSER.drivenTab)).toHaveCount(1, { timeout: 30_000 })
        await runIn(page, centerTerm(page), '/new')
        await expect.poll(() => sentAway, { timeout: 30_000 }).toBe(true)
      } finally {
        await first.close().catch(() => {})
      }
      const second = await chromium.connectOverCDP(url)
      try {
        const driven = await second.contexts()[0].newPage()
        expect(await driven.evaluate('1 + 1')).toBe(2)
      } finally {
        await second.close()
      }
    } finally {
      await quitAndClose(app)
    }
  })

  test('Codex worktree survives close and can be rebuilt on resume; each time it is made it gets the .worktreeinclude files, and every run in it the same port offset', async ({
    env
  }) => {
    installCodex(env)
    gitRepoWithAnIncludedEnv(env.workspaces.a)
    const includedIn = (dir: string): boolean => fs.existsSync(path.join(dir, '.env'))
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newIn(page, true)
      const dialog = worktreeDialog(page)
      await expect(dialog).toBeVisible()
      await dialog.locator('input').fill('codex-feature')
      await chooseBackend(page, 'Codex')
      await expect.poll(() => codexCalls(env).length).toBe(1)
      await expect(codexRows(page)).toHaveClass(/st-waiting/)
      const first = codexCalls(env)[0]
      expect(first.cwd).not.toBe(env.workspaces.a)
      expect(fs.existsSync(first.cwd)).toBe(true)
      expect(includedIn(first.cwd)).toBe(true)
      let menu = await openMenu(page, codexRows(page))
      await expect(menu.locator('.mi', { hasText: 'Reveal in Finder' })).not.toHaveClass(/disabled/)
      await page.keyboard.press('Escape')
      const marker = path.join(first.cwd, 'unfinished.txt')
      fs.writeFileSync(marker, 'retain my edits')
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(codexRows(page)).toHaveClass(/cold/)
      expect(fs.readFileSync(marker, 'utf8')).toBe('retain my edits')
      menu = await openMenu(page, codexRows(page))
      await expect(menu.locator('.mi', { hasText: 'Reveal in Finder' })).not.toHaveClass(/disabled/)
      await page.keyboard.press('Escape')
      await codexRows(page).click()
      await expect.poll(() => codexCalls(env).length).toBe(2)
      await expect(codexRows(page)).toHaveClass(/st-waiting|st-idle/)
      expect(fs.readFileSync(marker, 'utf8')).toBe('retain my edits')
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(codexRows(page)).toHaveClass(/cold/)
      execFileSync('git', ['worktree', 'remove', '--force', first.cwd], { cwd: env.workspaces.a })
      await codexRows(page).click()
      await expect.poll(() => codexCalls(env).length).toBe(3)
      await expect(codexRows(page)).toHaveClass(/st-waiting|st-idle/)
      expect(codexCalls(env)[2].cwd).toBe(first.cwd)
      expect(codexCalls(env)[2].sessionId).toBe(first.sessionId)
      expect(fs.existsSync(first.cwd)).toBe(true)
      expect(includedIn(first.cwd)).toBe(true)
      expect(readCalls(env)).toHaveLength(0)
      const offsets = fs
        .readFileSync(path.join(env.home, 'fake-codex-server-calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => (JSON.parse(line) as { portOffset: string | null }).portOffset)
        .filter((offset) => offset !== null)
      const offset = String(portOffset('codex-feature'))
      expect(offsets.length).toBeGreaterThanOrEqual(3)
      expect(new Set(offsets)).toEqual(new Set([offset]))
    } finally {
      await quitAndClose(app)
    }
  })

  test('an untouched Codex worktree goes with its tab, folder and worktree-<name> branch, clicking the cold row makes it again in place for the same thread, and a restart after that resumes the same thread in that same folder', async ({
    env
  }) => {
    installCodex(env)
    gitInit(env.workspaces.a)
    const branches = (): string =>
      execFileSync('git', ['branch', '--list', 'worktree-codex-clean'], {
        cwd: env.workspaces.a,
        encoding: 'utf8'
      }).trim()
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const first = await startCodexInWorktree(page, env, 'codex-clean')
      await expect(codexRows(page)).toHaveClass(/st-waiting/)
      expect(fs.existsSync(first.cwd)).toBe(true)
      expect(branches()).not.toBe('')

      await sendShortcut(app, 'shortcut:close-tab')
      await expect(codexRows(page)).toHaveClass(/cold/)
      await expect.poll(() => fs.existsSync(first.cwd)).toBe(false)
      await expectBranchGone(env.workspaces.a, 'worktree-codex-clean')

      await codexRows(page).click()
      await expect.poll(() => codexCalls(env).length).toBe(2)
      await expect(codexRows(page)).toHaveClass(/st-waiting|st-idle/)
      expect(codexCalls(env)[1]).toMatchObject({ cwd: first.cwd, sessionId: first.sessionId })
      const madeAgain = fs.statSync(first.cwd).ino

      await clickAppMenuItem(app, page, 'restart-session')
      await expect.poll(() => codexCalls(env).length).toBe(3)
      await expect(codexRows(page)).toHaveClass(/st-waiting|st-idle/)
      expect(codexCalls(env)[2]).toMatchObject({ cwd: first.cwd, sessionId: first.sessionId })
      expect(fs.statSync(first.cwd).ino).toBe(madeAgain)
      expect(branches()).not.toBe('')
    } finally {
      await quitAndClose(app)
    }
  })

  test('a Codex session whose .claude/worktrees folder was deleted and whose worktree Koloft has no record of is rebuilt there from its branch on a click, for the same thread', async ({
    env
  }) => {
    installCodex(env)
    gitInit(env.workspaces.a)
    let app = await launchApp(env)
    let first: CodexCall
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      first = await startCodexInWorktree(page, env, 'codex-lost')
      await expect(codexRows(page)).toHaveClass(/st-waiting/)
      fs.writeFileSync(path.join(first.cwd, 'kept.txt'), 'committed on the branch')
      gitCommitAll(first.cwd)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(codexRows(page)).toHaveClass(/cold/)
    } finally {
      await quitAndClose(app)
    }
    const storeFile = path.join(env.userData, 'sessions.json')
    const store = JSON.parse(fs.readFileSync(storeFile, 'utf8'))
    store.resources = {}
    for (const member of Object.values<{ worktreeResourceId?: string }>(store.members))
      delete member.worktreeResourceId
    fs.writeFileSync(storeFile, JSON.stringify(store))
    fs.rmSync(first.cwd, { recursive: true, force: true })

    app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await codexRows(page).click()
      await expect.poll(() => codexCalls(env).length).toBe(2)
      await expect(codexRows(page)).toHaveClass(/st-waiting|st-idle/)
      expect(codexCalls(env)[1]).toMatchObject({ cwd: first.cwd, sessionId: first.sessionId })
      expect(fs.readFileSync(path.join(first.cwd, 'kept.txt'), 'utf8')).toBe(
        'committed on the branch'
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('a Codex worktree another session still runs in stays when one tab closes, and goes when the last one does', async ({
    env
  }) => {
    installCodex(env)
    gitInit(env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const tree = (await startCodexInWorktree(page, env, 'codex-shared')).cwd
      expect((await startCodexInWorktree(page, env, 'codex-shared')).cwd).toBe(tree)
      await expect(codexRows(page).and(page.locator('.st-waiting'))).toHaveCount(2)

      await sendShortcut(app, 'shortcut:close-tab')
      await expect(codexRows(page).and(page.locator('.cold'))).toHaveCount(1)
      await page.waitForTimeout(A_REMOVAL_WOULD_HAVE_FINISHED_MS)
      expect(fs.existsSync(tree)).toBe(true)

      await codexRows(page).and(page.locator('.st-waiting')).click()
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(codexRows(page).and(page.locator('.cold'))).toHaveCount(2)
      await expect.poll(() => fs.existsSync(tree)).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })

  test('a Codex worktree a Claude session was opened in stays while that Claude session runs, and goes when Codex is the last to leave it', async ({
    env
  }) => {
    installCodex(env)
    gitInit(env.workspaces.a)
    fs.writeFileSync(path.join(env.workspaces.a, '.gitignore'), 'NOTES.md\n')
    gitCommitAll(env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const tree = (await startCodexInWorktree(page, env, 'codex-mixed')).cwd
      await newIn(page, true)
      await worktreeDialog(page).locator('input').fill('codex-mixed')
      await chooseBackend(page, 'default')
      await expect(claudeRows(page)).toHaveClass(/st-waiting/)
      const notes = path.join(tree, 'NOTES.md')
      await expect.poll(() => fs.existsSync(notes)).toBe(true)
      fs.copyFileSync(notes, path.join(env.workspaces.a, 'NOTES.md'))

      await codexRows(page).click()
      await expect(codexRows(page)).toHaveClass(/\bactive\b/)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(codexRows(page)).toHaveClass(/cold/)
      await page.waitForTimeout(A_REMOVAL_WOULD_HAVE_FINISHED_MS)
      expect(fs.existsSync(tree)).toBe(true)

      await claudeRows(page).click()
      await expect(claudeRows(page)).toHaveClass(/\bactive\b/)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(claudeRows(page)).toHaveClass(/cold/)
      await codexRows(page).click()
      await expect(codexRows(page)).toHaveClass(/st-waiting|st-idle/)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(codexRows(page)).toHaveClass(/cold/)
      await expect.poll(() => fs.existsSync(tree)).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })

  test('mixed sessions receive worktree and Codex approval hints without Claude-only guidance', async ({
    env
  }) => {
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a', { method: 'Claude' })
      await startCodex(page, env)
      const worktreeHint = page.locator('.hint-card[data-hint="worktree"]')
      await expect(worktreeHint.locator('.h')).toHaveText('Two sessions on one folder?')
      await worktreeHint.getByRole('button', { name: 'Got it', exact: true }).click()
      const tabId = await codexRows(page).getAttribute('data-tab-id')
      expect(tabId).toBeTruthy()
      await claudeRows(page).click()
      await page.evaluate((id) => window.api.terminal.write(id!, 'approve\r'), tabId)
      const approvalHint = page.locator('.hint-card[data-hint="approval"]')
      await expect(approvalHint.locator('.h')).toHaveText('Amber means a session needs you')
      await expect(codexRows(page)).toHaveClass(/st-approval/)
      await approvalHint.getByRole('button', { name: 'Got it', exact: true }).click()
      await codexRows(page).click()
      await expect(page.locator('.term-island .term-wrap:visible')).toContainText(
        'Approve command?'
      )
      await runIn(page, centerTerm(page), 'y')
      await expect(codexRows(page)).toHaveClass(/st-waiting/)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§4
  for (const withAHelper of [false, true])
    test(`an idle Codex session${withAHelper ? ' whose helper finished and was never closed' : ''} goes to sleep: its CLI ends while its row and tab stay, and clicking it wakes the same thread in that tab${withAHelper ? ', where that helper, brought back with new work, keeps it awake until it is closed' : ''}`, async ({
      env
    }) => {
      test.setTimeout(150_000)
      installCodex(env)
      env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
      env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
      seedSettings(env, { hintsOff: true })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startCodex(page, env)
        const first = codexCalls(env)[0]
        if (withAHelper) await aHelperFinishes(page, codexRows(page), env.home)
        await startSessionIn(page, 'ws-b', { method: 'Claude' })
        await expect.poll(() => pendingAttention(page), { timeout: 25_000 }).toHaveLength(2)
        await codexRows(page).click()
        await wsRows(page, 'ws-b').first().click()
        await expect.poll(() => processAlive(first.pid), { timeout: 40_000 }).toBe(false)
        const asleepTab = await codexRows(page).getAttribute('data-tab-id')
        await expect(codexRows(page)).toHaveClass(/\bst-idle\b/)
        expect(await termIds(page)).toContain(asleepTab)
        expect(codexCalls(env)).toHaveLength(1)

        await codexRows(page).click()
        await expect.poll(() => codexCalls(env).length).toBe(2)
        expect(codexCalls(env)[1].sessionId).toBe(first.sessionId)
        await expect(codexRows(page)).not.toHaveAttribute('data-tab-id', asleepTab ?? '')
        await expect(codexRows(page)).toHaveClass(/st-waiting|st-idle/, { timeout: 30_000 })
        await expect.poll(() => termIds(page), { timeout: 30_000 }).not.toContain(asleepTab)
        if (withAHelper)
          await aHelperBroughtBackKeepsItAwakeUntilClosed({
            page,
            row: codexRows(page),
            home: env.home,
            otherRow: wsRows(page, 'ws-b').first(),
            pastItsSleepTimeMs: 2 * (WAITING_TO_IDLE_MS + IDLE_TO_SLEEP_MS),
            alive: () => processAlive(codexCalls(env)[1].pid)
          })
      } finally {
        await quitAndClose(app)
      }
    })

  // CODEX§4
  test('a helper with a task name that finished in a Codex session is on its row as working again, under the same name, once it is given new work, not when it only gets a message, and keeps the session from going to sleep until it ends', async ({
    env
  }) => {
    test.setTimeout(150_000)
    installCodex(env)
    env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
    env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const { pid } = await startCodex(page, env)
      const row = codexRows(page)
      const name = await aFinishedHelperShowsForNewWorkButNotForAMessage(page, row, env.home)
      await startSessionIn(page, 'ws-b', { method: 'Claude' })
      await theHelpersKeepTheirSessionsAwakeUntilTheyEnd({
        page,
        home: env.home,
        helpers: [
          { row, name, onceItEnds: 'leaves the row', itsSessionIsAwake: () => processAlive(pid) }
        ],
        pastTheirSleepTimeMs: 2 * (WAITING_TO_IDLE_MS + IDLE_TO_SLEEP_MS)
      })
    } finally {
      await quitAndClose(app)
    }
  })

  test('a Codex worktree tab that goes to sleep keeps its untouched worktree and wakes in it, and closing it while asleep takes the worktree with it', async ({
    env
  }) => {
    installCodex(env)
    gitInit(env.workspaces.a)
    env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
    env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const first = await startCodexInWorktree(page, env, 'codex-sleepy')
      await expect(codexRows(page)).toHaveClass(/st-waiting/)
      await startSessionIn(page, 'ws-b', { method: 'Claude' })
      await expect.poll(() => pendingAttention(page), { timeout: 25_000 }).toHaveLength(2)
      await codexRows(page).click()
      await wsRows(page, 'ws-b').first().click()
      await expect.poll(() => processAlive(first.pid), { timeout: 40_000 }).toBe(false)
      await expect(codexRows(page)).toHaveClass(/\bst-idle\b/)
      await page.waitForTimeout(A_REMOVAL_WOULD_HAVE_FINISHED_MS)
      expect(fs.existsSync(first.cwd)).toBe(true)

      await codexRows(page).click()
      await expect.poll(() => codexCalls(env).length).toBe(2)
      const woken = codexCalls(env)[1]
      expect(woken).toMatchObject({ cwd: first.cwd, sessionId: first.sessionId })

      await expect(codexRows(page)).toHaveClass(/st-waiting/)
      await wsRows(page, 'ws-b').first().click()
      await expect.poll(() => processAlive(woken.pid), { timeout: 40_000 }).toBe(false)
      await openMenu(page, codexRows(page))
      await page.locator('.menu .mi', { hasText: /^Close$/ }).click()
      await expect.poll(() => fs.existsSync(first.cwd)).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })

  test('a Codex that fails before any session binds leaves no mark behind once you close its kept tab, so the Dock badge counts nothing no row can show, and you stay on the folder page', async ({
    env
  }) => {
    installCodex(env)
    fs.writeFileSync(path.join(env.home, 'fake-codex-exit'), '3')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, 'ws-a', 'Codex')
      await expect(page.locator('.toast-msg')).toHaveText(
        'Codex closed before the session started (exit code 3)',
        { timeout: 20_000 }
      )
      await closeKeptTab(page, wsRows(page, 'ws-a'))
      await expect.poll(() => termIds(page)).toHaveLength(0)
      await showsTheFolderPage(page, 'ws-a')
      await page.waitForTimeout(CODEX_TRANSPORT_STOP_WORST_CASE_MS)
      expect(await pendingAttention(page)).toEqual([])
    } finally {
      await quitAndClose(app)
    }
  })

  test('Codex unavailable status uses the existing detail badge and keeps the terminal accessible', async ({
    env
  }) => {
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      await runIn(page, centerTerm(page), '/resume 00000000-0000-4000-8000-000000000099')
      const row = codexRows(page)
      const badge = row.getByRole('button', { name: 'Status unavailable', exact: true })
      await expect(badge).toBeVisible()
      await expect(row).not.toHaveClass(/st-approval|st-working|st-waiting|st-idle|cold/)
      await badge.click()
      await expect(page.locator('.tbu-pop.parked')).toContainText('may still be running')
      await snap(page, 'UI-audit-status-unavailable')
      await page.keyboard.press('Escape')
      await row.click()
      await expect(centerTerm(page)).toBeVisible()
      await runIn(page, centerTerm(page), '/new')
      await expect(row).toHaveClass(/st-waiting/)
      await expect(badge).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§4
  test("a command Codex leaves running in the background, its own or a helper agent's, is stopped from its row's card, also once /new left its conversation behind for longer than Codex keeps one nobody follows: Koloft asks Codex to end it in the thread that ran it, Codex says it did, the row's badge goes, and only then does Codex close the thread", async ({
    env
  }) => {
    installCodex(env)
    fs.writeFileSync(
      path.join(env.home, 'fake-codex-holds-a-left-thread-ms'),
      String(CODEX_KEEPS_A_THREAD_NOBODY_FOLLOWS_MS)
    )
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const left = await startCodex(page, env)
      const badge = codexRows(page).locator('.ws-tab-parked')
      await runIn(page, centerTerm(page), '/bg sleep 600')
      await expect(badge).toBeVisible({ timeout: 15_000 })
      await badge.click()
      await page.locator('.tbu-pop.parked').getByRole('button', { name: 'Stop sleep 600' }).click()
      await expect(badge).toHaveCount(0, { timeout: 10_000 })
      await runIn(page, centerTerm(page), '/helper-bg sleep 700')
      await expect(badge).toBeVisible({ timeout: 15_000 })
      await expect(codexRows(page)).not.toHaveClass(/\bst-bg-run\b/, { timeout: 10_000 })
      await runIn(page, centerTerm(page), '/bg sleep 800')
      const wire = (): CodexWireLine[] => fakeCodexLog(env, 'fake-codex-wire.jsonl')
      await leavesTwoConversationsUntilCodexClosesTheSecond({
        page,
        row: codexRows(page),
        screens: () => codexCalls(env),
        wire
      })
      expect(threadsLetGo(wire())).not.toContain(left.sessionId)
      await stopsFromItsCard(page, badge, ['sleep 700', 'sleep 800'])
      expect(backgroundTerminalsEnded(wire())).toEqual([true, true, true])
      await expect.poll(() => threadsLetGo(wire()), { timeout: 30_000 }).toContain(left.sessionId)
    } finally {
      await quitAndClose(app)
    }
  })

  test('a Codex turn that ends while its child agent still runs shows the working lamp with ↻, and turn-done — its mark and its OS notification — waits for the child; a child Codex gave a task name is named by it; the row says Last: Started a helper', async ({
    env
  }) => {
    installCodex(env)
    fs.writeFileSync(path.join(env.home, 'fake-codex-child-ms'), '6000')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      const row = codexRows(page)
      await expect.poll(() => pendingAttention(page), { timeout: 10_000 }).toHaveLength(1)
      const notifiedBefore = (await osOutlets(app)).notifications.length
      await runIn(page, centerTerm(page), 'spawn child')
      const running = oneStillRunning(row)
      await expect(running).toBeVisible()
      await expect(row.locator('.ws-tab-act')).toHaveText(
        'Last: Started a helper: Check the lint config'
      )
      await expect(row).toHaveClass(/st-working/)
      await expect(row).toHaveClass(/\bst-bg-run\b/)
      expect(await pendingAttention(page)).toHaveLength(0)
      expect((await osOutlets(app)).notifications).toHaveLength(notifiedBefore)
      await running.click()
      await expect(page.locator('.tbu-pop.parked')).toContainText('Turn done · still running')
      await page.keyboard.press('Escape')
      await expect(running).toHaveCount(0, { timeout: 15_000 })
      await expect(row).toHaveClass(/st-waiting/)
      await expect(row).not.toHaveClass(/\bst-bg-run\b/)
      await expect
        .poll(() => pendingAttention(page), { timeout: 10_000 })
        .toMatchObject([{ kind: 'turn-done' }])
      const [mark] = await pendingAttention(page)
      expect(mark.title).toBeTruthy()
      expect((await osOutlets(app)).notifications.slice(notifiedBefore)).toEqual([
        { title: mark.title, body: 'turn done — your move · ws-a' }
      ])

      await runIn(page, centerTerm(page), 'spawn task lint_checker')
      const stillRunning = row.locator('.ws-tab-parked.bg-run')
      await expect(row.locator('.ws-tab-act')).toHaveText('Last: Started a helper: lint_checker')
      await stillRunning.click()
      await expect(page.locator('.tbu-pop.parked')).toContainText('agent · lint_checker · working')
      await page.keyboard.press('Escape')
      await expect(stillRunning).toHaveCount(0, { timeout: 15_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§4
  test('a command Codex leaves running past the mark after its turn, printing nothing, is named once to the session to check; what the session keeps rests parked with how long it has run, and the Stop on its card ends it, while one that keeps printing is never named', async ({
    env
  }) => {
    test.setTimeout(150_000)
    env.launchEnv.KOLOFT_ONLY_WAITS_MS = String(OPEN_PAST_ITS_TURN_MS)
    installCodex(env)
    const toldToCheck = (): string[] =>
      codexQueued(env).filter((p) => p.includes('These background commands are still running'))
    const timesTold = (): number => toldToCheck().length
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      const row = codexRows(page)
      const badge = row.locator('.ws-tab-parked')

      await runIn(page, centerTerm(page), `/bg ${PRINTS_PAST_THE_MARK}`)
      await expect(badge).toBeVisible()
      await page.waitForTimeout(OPEN_PAST_ITS_TURN_MS + 2 * ONLY_WAITING_CHECKED_EVERY_MS)
      expect(timesTold()).toBe(0)
      await expect(badge).toHaveCount(0, { timeout: 30_000 })

      await runIn(page, centerTerm(page), '/bg sleep 120')
      await expect.poll(timesTold, { timeout: 60_000 }).toBe(1)
      expect(toldToCheck()[0]).toContain(' · sleep 120\n')
      expect(toldToCheck()[0]).not.toContain('tick')
      await expect(badge).toHaveText('⏸ 1', { timeout: 15_000 })
      await expect(row).toHaveClass(/st-waiting/)
      await badge.click()
      await expect(page.locator('.tbu-pop.parked')).toContainText('waiting · sleep 120 · running')
      await page.keyboard.press('Escape')

      await page.waitForTimeout(ONLY_WAITING_CHECKED_EVERY_MS * 2)
      expect(timesTold()).toBe(1)

      await badge.click()
      await page.locator('.tbu-pop.parked').getByRole('button', { name: 'Stop sleep 120' }).click()
      await expect(badge).toHaveCount(0, { timeout: 10_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0031 CODEX§27
  test("a Codex tab's own app-server runs Koloft's reply-language hooks once Koloft has trusted them: the prompt and every tool call hand Codex the owner's words, which a slash command alone does not replace", async ({
    env
  }) => {
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      await runIn(page, centerTerm(page), '/koloft help')
      const handed = (): { event: string; context: string }[] =>
        fs
          .readFileSync(path.join(env.home, 'fake-codex-hook-output.jsonl'), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as { event: string; stdout: string })
          .filter((h) => h.stdout)
          .map((h) => ({
            event: h.event,
            context: (JSON.parse(h.stdout) as { hookSpecificOutput: { additionalContext: string } })
              .hookSpecificOutput.additionalContext
          }))
      await expect
        .poll(() => {
          try {
            return handed()
              .slice(1)
              .map((h) => `${h.event} ${h.context.includes('«Codex fixture session»')}`)
          } catch {
            return []
          }
        })
        .toEqual(['UserPromptSubmit true', 'PostToolUse true'])
    } finally {
      await quitAndClose(app)
    }
  })

  test('Codex approval, interruption and close confirmation use the shared session controls', async ({
    env
  }) => {
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      const line = codexRows(page).locator('.ws-tab-act')
      await runIn(page, centerTerm(page), '/sh echo hi')
      await expect(line).toHaveText('Last: Ran echo hi')
      await runIn(page, centerTerm(page), 'approve')
      await expect(codexRows(page)).toHaveClass(/st-approval/)
      await expect(line).toHaveText('Wants to run: echo approved')
      await sendShortcut(app, 'shortcut:close-tab')
      const confirm = page.locator('.lifecycle-modal')
      await expect(confirm).toContainText('pending permission prompt')
      await confirm.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(codexRows(page)).toHaveClass(/st-approval/)
      await runIn(page, centerTerm(page), 'y')
      await expect(codexRows(page)).toHaveClass(/st-waiting/)
      await runIn(page, centerTerm(page), 'please ask me')
      await expect(codexRows(page)).toHaveClass(/st-approval/)
      await expect(line).toHaveText('Asks: Which colour do you prefer?')
      await page.keyboard.press('2')
      await expect(codexRows(page)).toHaveClass(/st-waiting/)
      await expect(line).toHaveText('Last: Ran echo hi')
      await runIn(page, centerTerm(page), 'hold')
      await expect(codexRows(page)).toHaveClass(/st-working/)
      await page.keyboard.press('Control+C')
      await expect(codexRows(page)).toHaveClass(/st-waiting/)
      await runIn(page, centerTerm(page), 'hold')
      await expect(codexRows(page)).toHaveClass(/st-working/)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(confirm).toContainText('still working')
      await confirm.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(codexRows(page)).toHaveClass(/cold/)
      expect(codexCalls(env)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0065 CODEX§11
  test('an old Codex session where a model approves asks the person again once resumed, and runs a risky command only after the yes; once the person picks “Approve for me” there, it runs one with nobody asked, also after its tab was closed and opened again', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true, skipPermissions: false })
    seedAnOldCodexSessionWhereAModelApproves(env.launchEnv.CODEX_HOME!, env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await anOldSessionAsksAgainUntilThePersonPicksTheModel(
        { app, page },
        'ws-a',
        env.workspaces.a,
        () => fakeCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')
      )
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0065 CODEX§11
  test('/new in a Codex tab that was closed and opened again goes by where Skip permission prompts stands at that moment, not by the old conversation, which was made to never ask: on, it never asks; off, it gets what the account’s config.toml says; and what the person picks with /permissions there stays, whatever the switch says', async ({
    env
  }) => {
    test.setTimeout(240_000)
    installCodex(env)
    codexTrustsWorkspaceA(env)
    const config = path.join(env.launchEnv.CODEX_HOME!, 'config.toml')
    fs.writeFileSync(
      config,
      'sandbox_mode = "read-only"\napproval_policy = "on-request"\n' +
        fs.readFileSync(config, 'utf8')
    )
    seedSettings(env, { hintsOff: true, skipPermissions: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      await waitStartupTurnOver(page, 'ws-a', 'Codex fixture session')
      await eachNewGoesByTheSwitchOfThatMomentUntilThePersonPicks(
        { app, page },
        'ws-a',
        env.home,
        () => fakeCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl'),
        { approvalPolicy: 'on-request', sandbox: 'read-only' }
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('closing a local Codex tab on a Mac so busy that ps takes 3 s to answer takes its row cold after one such read, sooner than two would take, says nothing failed, and stops its app-server', async ({
    env
  }) => {
    const msToCold = await closeACodexTabWhilePsTakes(env, PS_SLOW_BUT_IN_TIME_S)
    expect(msToCold).toBeLessThan(ONE_3_S_PS_READ_AND_TWO_SECONDS_FOR_THE_STOP_AND_THE_ROW_MS)
  })

  test('closing a local Codex tab on a Mac so busy that ps takes 7 s, past the 5 s Koloft gives one read, still takes its row cold, says nothing failed, and stops its app-server', async ({
    env
  }) => {
    await closeACodexTabWhilePsTakes(env, PS_PAST_ITS_LIMIT_S)
  })

  // CODEX§3 CODEX§25
  test('Esc on a Codex approval takes its row off waiting for approval at once, and Esc in the middle of a turn takes it off working at once', async ({
    env
  }) => {
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      const row = codexRows(page)
      const tabId = (await row.getAttribute('data-tab-id'))!
      const interruptions = async (): Promise<number> =>
        (await terminalText(page, tabId)).split('Conversation interrupted').length - 1

      await runIn(page, centerTerm(page), 'approve')
      await expect(row).toHaveClass(/st-approval/)
      await page.keyboard.press('Escape')
      await expect.poll(interruptions).toBe(1)
      await expect(row).toHaveClass(/st-waiting/)

      await runIn(page, centerTerm(page), 'hold')
      await expect(row).toHaveClass(/st-working/)
      await page.keyboard.press('Escape')
      await expect.poll(interruptions).toBe(2)
      await expect(row).toHaveClass(/st-waiting/)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§17
  test('a koloft session send to a Codex tab that waits for an approval leaves the approval open and runs once that turn is over; when the owner stops a turn with Esc, while it works or waits for an approval, the messages that waited for it run at once, each once, in order, with nobody typing or sending anything more', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await messagesWaitForATurnAndRunByThemselvesOnceItEndsOrIsStoppedWithEsc(
        await aCodexTabBesideAClaudeOne(page, env)
      )
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0028 CODEX§17
  for (const { left, holdsItsQueue } of WAYS_A_CUT_LEAVES_THE_QUEUE)
    test(`a Codex session cut off while it waited for an approval, ${left}, takes the messages sent to it before the cut as its next turns once Koloft opens it again, and after them what another session sends it, with nobody typing, each once, in order and none flagged as not sent by Koloft`, async ({
      env
    }) => {
      installCodex(env)
      seedSettings(env, { hintsOff: true })
      if (holdsItsQueue) holdTheQueueOfTurnsCutOffIn(env.home)
      let app = await launchApp(env)
      try {
        let page = await app.firstWindow()
        await waitBooted(page)
        const tab = await aCodexTabBesideAClaudeOne(page, env)
        const answeredBefore = promptsAnswered(env.home).length
        await messagesWaitForAnApproval(tab)
        await quitAndClose(app)

        app = await launchApp(env)
        page = await app.firstWindow()
        await waitBooted(page)
        await onceOpenAgainTheyRunAndThenTheNextOne(page, env.home, tab.codexId, answeredBefore)
      } finally {
        await quitAndClose(app)
      }
    })

  // CODEX§3
  test('a yes from another session with the code of a Codex approval the owner answered in the terminal meanwhile runs nothing of the next one, and the command the refusal shows runs that one; koloft session list says where to see how to answer, session screen and session read print the command, and a yes with no code is refused with it', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await aYesForAnAskTheOwnerAnsweredRunsNothingOfTheNext(
        await aCodexTabBesideAClaudeOne(page, env),
        env.workspaces.a
      )
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§26
  test('a Codex MCP tool approval shows its question and tool parameters on the row; answering 3 (Always allow) with koloft session answer gives the app-server Codex’s always-allow answer, and the row goes back to waiting', async ({
    env
  }) => {
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-b')
      const helperRow = wsRows(page, 'ws-b').first()
      await expect(helperRow).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      const helperTab = (await helperRow.getAttribute('data-tab-id'))!

      await startCodex(page, env)
      const row = codexRows(page)
      const codexId = (await page.evaluate(() => window.api.sessions.list())).find(
        (s) => s.backendId === 'codex'
      )!.sessionId
      await runIn(page, centerTerm(page), ASKS_TO_RUN_AN_MCP_TOOL)
      await expect(row).toHaveClass(/st-approval/)
      await expect(row.locator('.ws-tab-act')).toHaveText(MCP_TOOL_APPROVAL_LINE)
      expect(await answerAsItsScreenSays(page, helperTab, codexId, '3')).toBe('0')
      await expect
        .poll(
          () => toolApprovalAnswers(fakeCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')),
          { timeout: 20_000 }
        )
        .toEqual([{ action: 'accept', _meta: { persist: 'always' } }])
      await expect(row).toHaveClass(/st-waiting/)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§49
  test('two helpers and the main agent of a Codex session wait for a command each, another session says no to the first, and one more helper asks: each yes after that runs the command the row names and no other, and nothing is left in the message box', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const { codexId, senderTab } = await aCodexTabBesideAClaudeOne(page, env)
      await eachAnswerReachesTheAskTheRowNames(
        page,
        {
          row: codexRows(page),
          id: codexId,
          folder: env.workspaces.a,
          home: env.home,
          wire: () => fakeCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')
        },
        (reply) => answerAsItsScreenSays(page, senderTab, codexId, reply)
      )
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§2
  test('⇧⏎ in a Codex tab starts a new line in the prompt instead of sending it, and ⏎ then sends both lines as one prompt', async ({
    env
  }) => {
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      await sendTwoLinesJoinedByShiftEnter(page, centerTerm(page))
      await expect.poll(() => codexPrompts(env)).toContain(TWO_LINE_PROMPT)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§25
  test('⌘⌫ in a Codex tab reaches the TUI as Ctrl-U, so what was typed on the line before it never reaches the prompt', async ({
    env
  }) => {
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      await sendALineErasedByCommandBackspaceThenAnother(page, centerTerm(page))
      await expect.poll(() => codexPrompts(env)).toContain(KEPT_AFTER_COMMAND_BACKSPACE)
      expect(JSON.stringify(codexPrompts(env))).not.toContain(ERASED_BY_COMMAND_BACKSPACE)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§34
  // CODEX§47
  test('a Codex screen whose connection drops mid-turn connects again to the same app-server, which still runs that turn: the row goes on showing it working, no second server starts, and the tab is live again and answers the next prompt', async ({
    env
  }) => {
    installCodex(env)
    fs.writeFileSync(path.join(env.home, 'fake-codex-reconnects'), '')
    fs.writeFileSync(path.join(env.home, 'fake-codex-busy-ms'), '60000')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      await runIn(page, centerTerm(page), '/busy')
      await expect(codexRows(page)).toHaveClass(/st-working/)
      await runIn(page, centerTerm(page), '/drop')
      await expect.poll(() => fakeCodexLog(env, 'fake-codex-reconnects.jsonl')).toHaveLength(1)
      await expect(codexRows(page)).toHaveClass(/st-working/)
      expect(
        fakeCodexLog<{ argv: string[] }>(env, 'fake-codex-server-calls.jsonl').filter(({ argv }) =>
          argv.includes('--listen')
        )
      ).toHaveLength(1)
      await runIn(page, centerTerm(page), 'after the drop')
      const answers = (): string[] =>
        codexAnswers(fakeCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl'))
      await expect
        .poll(answers, { timeout: 30_000 })
        .toContain('Codex fixture answered: after the drop')
      const [codex] = (await page.evaluate(() => window.api.sessions.list())).filter(
        (s) => s.alive && s.details?.observation
      )
      expect(codex.details?.observation).toBe('live')
      expect(codexCalls(env)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })

  test('Codex list removal and native exit preserve restorable CLI history', async ({ env }) => {
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      const first = codexCalls(env)[0]
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(codexRows(page)).toHaveClass(/cold/)
      await openMenu(page, codexRows(page))
      await page.locator('.menu .mi', { hasText: 'Remove from list' }).click()
      await expect(codexRows(page)).toHaveCount(0)
      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi', { hasText: 'Restore session' }).click()
      const history = page.getByRole('dialog', { name: 'Restore session · ws-a', exact: true })
      const row = history.getByRole('button').filter({ hasText: 'Codex fixture session' })
      await snap(page, 'UI-audit-history')
      await row.click()
      await expect.poll(() => codexCalls(env).length).toBe(2)
      await expect(codexRows(page)).toHaveClass(/st-idle|st-waiting/)
      expect(codexCalls(env)[1].sessionId).toBe(first.sessionId)
      await runIn(page, centerTerm(page), '/exit')
      await expect(codexRows(page)).toHaveCount(0)
      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi', { hasText: 'Restore session' }).click()
      await expect(
        history.getByRole('button').filter({ hasText: 'Codex fixture session' })
      ).toBeVisible()
      expect(readCalls(env)).toHaveLength(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('renderer reload adopts the same Codex process and keeps the terminal usable', async ({
    env
  }) => {
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      const first = codexCalls(env)[0]
      const ids = await termIds(page)
      expect(ids).toHaveLength(1)
      await page.reload()
      await waitBooted(page)
      await expect.poll(() => termIds(page)).toEqual(ids)
      await expect(codexRows(page)).not.toHaveClass(/cold/)
      await switchToRow(page, codexRows(page))
      await runIn(page, centerTerm(page), 'hold after reload')
      await expect(codexRows(page)).toHaveClass(/st-working/)
      await page.keyboard.press('Control+C')
      await expect(codexRows(page)).toHaveClass(/st-waiting/)
      expect(codexCalls(env)).toHaveLength(1)
      expect(processAlive(first.pid)).toBe(true)
    } finally {
      await quitAndClose(app)
    }
  })

  test('app restart brings an open Codex member back running with its native identity, and restores removed history with its native identity', async ({
    env
  }) => {
    installCodex(env)
    let app = await launchApp(env)
    try {
      let page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      const historyId = codexCalls(env)[0].sessionId
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(codexRows(page)).toHaveClass(/cold/)
      await openMenu(page, codexRows(page))
      await page.locator('.menu .mi', { hasText: 'Remove from list' }).click()
      await expect(codexRows(page)).toHaveCount(0)
      await startCodex(page, env)
      const member = codexCalls(env)[1]
      await quitAndClose(app)
      await expect.poll(() => processAlive(member.pid)).toBe(false)

      app = await launchApp(env)
      page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(() => codexCalls(env).length, { timeout: 30_000 }).toBe(3)
      expect(codexCalls(env)[2].sessionId).toBe(member.sessionId)
      await expect(codexRows(page)).toHaveCount(1)
      await expect(codexRows(page)).toHaveClass(/st-(working|waiting|idle)/, { timeout: 30_000 })
      await restoreFromTheFirstMenuOpenedAfterLaunch(page)
      const history = page.getByRole('dialog', { name: 'Restore session · ws-a', exact: true })
      await history.getByRole('button').filter({ hasText: 'Codex fixture session' }).click()
      await expect.poll(() => codexCalls(env).length).toBe(4)
      expect(codexCalls(env)[3].sessionId).toBe(historyId)
      await expect(codexRows(page)).toHaveCount(2)
      expect(readCalls(env)).toHaveLength(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('after Koloft crashes, a Codex session that was open comes back running with its native identity', async ({
    env
  }) => {
    installCodex(env)
    let app = await launchApp(env)
    try {
      let page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      const first = codexCalls(env)[0]
      process.kill(app.process().pid!, 'SIGKILL')
      await expect.poll(() => processAlive(first.pid)).toBe(false)
      await app.close().catch(() => {})

      app = await launchApp(env)
      page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(() => codexCalls(env).length, { timeout: 30_000 }).toBe(2)
      expect(codexCalls(env)[1].sessionId).toBe(first.sessionId)
      await expect(codexRows(page)).toHaveClass(/st-(working|waiting|idle)/, { timeout: 30_000 })
      await expect(codexRows(page)).toHaveClass(/\bactive\b/)
    } finally {
      await quitAndClose(app)
    }
  })

  test('the hollow ring of a Codex turn nobody saw survives a Koloft restart on its row, which comes back running, and goes out when the row is clicked in a focused window with the owner at the Mac, the mark kept', async ({
    env
  }) => {
    installCodex(env)
    let app = await launchApp(env)
    try {
      let page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      const first = codexCalls(env)[0]
      await expect(codexRows(page).locator('.ws-tab-unread.just-done')).toHaveCount(1)
      await quitAndClose(app)

      app = await launchApp(env)
      page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(() => codexCalls(env).length, { timeout: 30_000 }).toBe(2)
      expect(codexCalls(env)[1].sessionId).toBe(first.sessionId)
      await expect(codexRows(page)).toHaveClass(/st-waiting/, { timeout: 30_000 })
      await expect(codexRows(page).locator('.ws-tab-unread.just-done')).toHaveCount(1)

      await ownerWatchesTheWindow(app, env)
      await codexRows(page).click()
      await expect(codexRows(page)).toHaveClass(/\bactive\b/)
      await expect(codexRows(page).locator('.ws-tab-unread')).toHaveCount(0)
      expect(await pendingAttention(page)).toMatchObject([{ kind: 'turn-done', seen: true }])
      expect(codexCalls(env)).toHaveLength(2)
    } finally {
      await quitAndClose(app)
    }
  })

  test('a Codex session marked Keep running starts again by itself when Koloft reopens even though its tab was closed, with its native identity, and selects nothing', async ({
    env
  }) => {
    installCodex(env)
    let app = await launchApp(env)
    try {
      let page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      const first = codexCalls(env)[0]
      await openMenu(page, codexRows(page))
      await page.locator('.menu .mi', { hasText: 'Keep running' }).click()
      await expect(codexRows(page).locator('.ws-tab-resident')).toBeVisible()
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(codexRows(page)).toHaveClass(/cold/)
      await quitAndClose(app)
      await expect.poll(() => processAlive(first.pid)).toBe(false)

      app = await launchApp(env)
      page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(() => codexCalls(env).length, { timeout: 30_000 }).toBe(2)
      expect(codexCalls(env)[1].sessionId).toBe(first.sessionId)
      await expect(codexRows(page)).toHaveClass(/st-(working|waiting|idle)/, { timeout: 30_000 })
      await expect(codexRows(page).locator('.ws-tab-resident')).toBeVisible()
      await expect(wsRows(page, 'ws-a').and(page.locator('.active'))).toHaveCount(0)
      expect(readCalls(env)).toHaveLength(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('workspace removal counts and stops both CLI runs while preserving their histories', async ({
    env
  }) => {
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a', { method: 'Claude' })
      await startCodex(page, env)
      const claude = readCalls(env)[0]
      const codex = codexCalls(env)[0]
      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi.danger', { hasText: 'Remove workspace' }).click()
      const confirm = page.locator('.modal')
      await expect(confirm).toContainText('2 running sessions')
      await confirm.getByRole('button', { name: 'Close & remove', exact: true }).click()
      await expect(page.locator('.ws-head .ws-name', { hasText: 'ws-a' })).toHaveCount(0)
      await expect.poll(() => processAlive(claude.pid)).toBe(false)
      await expect.poll(() => processAlive(codex.pid)).toBe(false)
      await addWorkspace(page, env.workspaces.a)
      await expect(wsRows(page, 'ws-a')).toHaveCount(2)
      await expect(wsRows(page, 'ws-a').and(page.locator('.cold'))).toHaveCount(2)
      await codexRows(page).click()
      await expect.poll(() => codexCalls(env).length).toBe(2)
      expect(codexCalls(env)[1].sessionId).toBe(codex.sessionId)
      expect(readCalls(env)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§11
  test('Codex recovers a worktree preparation interrupted before any session bound, and in a sidebar workspace nobody answered Codex’s trust question for it starts there without asking whether to trust the worktree', async ({
    env
  }) => {
    installCodex(env)
    gitInit(env.workspaces.a)
    codexAsksTrustInAFolderNobodyAnsweredFor(env)
    const name = 'interrupted-codex'
    const { resourceId, cwd, baseline, saved } = seedWorktreeInterruptedBeforeAnySessionBound(
      env,
      'sessions.json',
      name
    )
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newIn(page, true)
      const dialog = worktreeDialog(page)
      await expect(dialog.locator('.wt-list .cb-row', { hasText: name })).toContainText(
        'Recover worktree'
      )
      await page.getByRole('textbox', { name: 'Worktree', exact: true }).fill(name)
      await expect(
        dialog.locator('.field-hint').filter({ hasText: 'Recover the saved' })
      ).toContainText('and start Codex.')
      await expect(dialog.locator('.modal-foot button')).toHaveCount(2)
      await expect(dialogPrimary(dialog)).toContainText('Recover · Codex')
      await expect(dialog.locator('.fresh-line')).toHaveCount(0)
      await dialog.locator('.wt-list .cb-row', { hasText: name }).click()
      await expect.poll(() => codexCalls(env).length).toBe(1)
      await expect(codexRows(page)).toHaveClass(/st-waiting/)
      expect(codexCalls(env)[0].cwd).toBe(cwd)
      expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim()).toBe(
        baseline
      )
      await expect
        .poll(() => Object.values(saved().members))
        .toEqual([expect.objectContaining({ worktreeResourceId: resourceId })])
      expect(Object.keys(saved().resources)).toEqual([resourceId])
      expect(saved().resources[resourceId].state).toBe('ready')
      expect(readCalls(env)).toHaveLength(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('the saved default method is what an entrance starts, across a restart and a switch-off that refuses new Codex sessions but still resumes and restarts old ones', async ({
    env
  }) => {
    installCodex(env)
    gitInit(env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    let app = await launchApp(env)
    try {
      let page = await app.firstWindow()
      await waitBooted(page)
      await sendShortcut(app, 'shortcut:open-settings')
      await expect(page.locator('.set-main')).toContainText('Sign in to Codex')
      await page.getByRole('tab', { name: 'Sessions', exact: true }).click()
      const defaultMethod = (): Locator =>
        page.getByRole('button', { name: 'Default session method' })
      await expect(defaultMethod()).toHaveText('Claude')
      const screenshots = path.join(__dirname, '../../test-results/codex-ui')
      fs.mkdirSync(screenshots, { recursive: true })
      await page.screenshot({
        path: path.join(screenshots, 'session-methods.png'),
        animations: 'disabled'
      })
      await defaultMethod().click()
      await agentRow(page, 'Codex').click()
      await expect(defaultMethod()).toHaveText('Codex')
      await page.keyboard.press('Escape')

      await newIn(page, false, 'Codex')
      await expect.poll(() => codexCalls(env).length).toBe(1)
      await expect(page.locator('.modal')).toHaveCount(0)
      expect(readCalls(env)).toHaveLength(0)
      await expect
        .poll(async () => {
          const [tab] = await termIds(page)
          return tab ? terminalText(page, tab) : ''
        })
        .toContain('Codex done')
      await expect(codexRows(page)).toHaveClass(/st-waiting/)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(codexRows(page)).toHaveClass(/cold/)
      await quitAndClose(app)
      app = await launchApp(env)
      page = await app.firstWindow()
      await waitBooted(page)
      await newIn(page, true)
      const primary = page.locator('.modal-foot button[data-default=true]')
      await expect(primary).toContainText('Create')
      await expect(primary).toContainText('Codex')
      await expect(primary).toBeDisabled()
      await expect(primary).not.toHaveAttribute('title', 'Checking…')
      await page.getByRole('textbox', { name: 'Worktree', exact: true }).fill('default-worktree')
      await expect(primary).toBeEnabled()
      await page.keyboard.press('Enter')
      await expect.poll(() => codexCalls(env).length).toBe(2)
      expect(codexCalls(env)[1].cwd).toContain('default-worktree')
      await expect(codexRows(page)).toHaveCount(2)
      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Sessions', exact: true }).click()
      await expect(defaultMethod()).toHaveText('Codex')
      await page.getByRole('switch', { name: 'Enable Codex', exact: true }).uncheck()
      await expect(defaultMethod()).toHaveText('Claude')
      await defaultMethod().click()
      await expect(agentRow(page, 'Codex')).toHaveAttribute('aria-disabled', 'true')
      await expect(agentRow(page, 'Codex')).toContainText('Off')
      await page.keyboard.press('Escape')
      await expect(page.getByRole('listbox', { name: 'Agents' })).toHaveCount(0)
      await page.keyboard.press('Escape')

      const menu = await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await expect(menu.locator('.mi', { hasText: 'New Codex session' })).toHaveCount(0)
      await menu.locator('.mi', { hasText: 'New session' }).click()
      await expect.poll(() => readCalls(env).length).toBe(1)
      await expect(page.locator('.modal')).toHaveCount(0)
      expect(codexCalls(env)).toHaveLength(2)
      const refusal = await page.evaluate(async (cwd) => {
        try {
          await window.api.terminal.create({ kind: 'codex', cwd })
          return ''
        } catch (e) {
          return String(e)
        }
      }, env.workspaces.a)
      expect(refusal).toContain(turnedOffLine('codex'))
      const row = codexRows(page).filter({ hasText: 'default-worktree' })
      await row.click()
      await clickAppMenuItem(app, page, 'restart-session')
      await expect.poll(() => codexCalls(env).length).toBe(3)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(row).toHaveClass(/cold/)
      await row.click()
      await expect.poll(() => codexCalls(env).length).toBe(4)
      await expect(row).toHaveClass(/st-waiting|st-idle/)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§15
  test('a Codex account signed in from Settings, whose codex login never sees the API keys the user’s own environment holds, shows its weekly use back in Settings ▸ Accounts once the sign-in tab closes, and a new Codex session runs in its own sign-in folder', async ({
    env
  }) => {
    installCodex(env)
    env.launchEnv.CODEX_API_KEY = 'from-the-users-shell'
    env.launchEnv.OPENAI_API_KEY = 'from-the-users-shell'
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
      await page.getByRole('button', { name: 'Sign in to Codex' }).click()
      await page.getByPlaceholder('Name this account (e.g. work)').fill('work')
      const loginHeld = path.join(env.home, 'fake-codex-login-waits')
      fs.writeFileSync(loginHeld, '')
      await page.locator('.acct-add').getByRole('button', { name: 'Sign in', exact: true }).click()
      await expect(page.locator('.modal')).toHaveCount(0)
      fs.rmSync(loginHeld)
      const home = path.join(env.userData, 'codex-homes', 'work')
      await expect
        .poll(() => fs.existsSync(path.join(home, 'auth.json')), { timeout: 30_000 })
        .toBe(true)
      expect(
        JSON.parse(fs.readFileSync(path.join(home, 'fake-codex-login-keys-seen.json'), 'utf8'))
      ).toEqual([])
      await expect(page.getByRole('tab', { name: 'Accounts', exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
        { timeout: 20_000 }
      )
      await expect(
        page.locator('.acct-row', { hasText: 'work' }).locator('.acct-meter[data-win="7d"] .m-pct')
      ).toHaveText('30%', { timeout: 30_000 })
      await snap(page, 'codex-sign-in-back-in-settings')
      await page.keyboard.press('Escape')

      await startCodex(page, env)
      expect(codexCalls(env).at(-1)!.codexHome).toBe(home)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§15
  test('Paste API key opens its form inside the Codex section, closing the Claude Paste token form opened before it; an OpenAI API key pasted there is logged in with codex login --with-api-key into the new account’s own sign-in folder (a login that fails says Could not save and adds no row), its row carries the API KEY badge and the metered note with no meters, Codex sessions run in that folder, starting them does not re-check the account, and Delete, asked with a line that says the API key goes and the sign-in folder stays, removes the row and the key and leaves the folder, and a sign-in waiting under the same name right after is not shown as signed in on the deleted key when usage is refreshed', async ({
    env
  }) => {
    installCodex(env)
    const accounts = settingsOnDisk(env).accounts as { kind: string }[]
    seedSettings(env, {
      hintsOff: true,
      accounts: accounts.filter((a) => a.kind !== 'codex-home')
    })
    const key = 'sk-proj-e2e-made-up-key'
    const home = path.join(env.userData, 'codex-homes', 'metered')
    const accountReads = (): number =>
      fakeCodexLog<{ codexHome: string }>(env, 'fake-codex-account-reads.jsonl').filter(
        (r) => r.codexHome === home
      ).length
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
      await page.getByRole('button', { name: 'Paste token' }).click()
      const codexSection = page
        .locator('.set-grp', { hasText: /^Codex$/ })
        .locator('xpath=following-sibling::div[1]')
      await codexSection.getByRole('button', { name: 'Paste API key' }).click()
      await expect(page.locator('.acct-add')).toHaveCount(1)
      const dialog = codexSection.locator('.acct-add')
      await expect(dialog.locator('.acct-add-title')).toHaveText('Add OpenAI API key')
      await dialog.getByPlaceholder('Account name (e.g. personal)').fill('metered')
      const loginFails = path.join(env.home, 'fake-codex-key-login-fails')
      fs.writeFileSync(loginFails, '')
      await dialog.locator('input[type="password"]').fill(key)
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(dialog.locator('.acct-add-err')).toHaveText('Could not save', {
        timeout: 30_000
      })
      await expect(page.locator('.acct-name', { hasText: /^metered$/ })).toHaveCount(0)
      fs.rmSync(loginFails)
      await dialog.locator('input[type="password"]').fill(key)
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(dialog).toHaveCount(0, { timeout: 30_000 })

      const row = page.locator('.acct-row', {
        has: page.locator('.acct-name', { hasText: /^metered$/ })
      })
      await expect(row.locator('.acct-badge')).toHaveText('API KEY')
      await expect(row.locator('.acct-note')).toHaveText(
        'Metered — used only when every subscription is rate-limited'
      )
      await expect(row.locator('.acct-status')).toHaveCount(0)
      await expect(row.locator('.acct-meter')).toHaveCount(0)
      expect(JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8'))).toMatchObject({
        OPENAI_API_KEY: key
      })
      await expect
        .poll(() => ((settingsOnDisk(env).accounts ?? []) as { name: string }[]).map((a) => a.name))
        .toContain('metered')
      expect(fs.readFileSync(path.join(env.userData, 'settings.json'), 'utf8')).not.toContain(key)
      await snap(page, 'codex-api-key-row')
      await page.keyboard.press('Escape')

      const readsAfterAdding = accountReads()
      expect((await startCodex(page, env)).codexHome).toBe(home)
      expect((await startCodex(page, env)).codexHome).toBe(home)
      await page.evaluate(() => window.api.accounts.probe())
      expect(accountReads()).toBe(readsAfterAdding + 1)

      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
      await page.evaluate(() => window.api.accounts.probe())
      await row.locator('.acct-x').click()
      await expect(row.locator('.acct-confirm')).toContainText(
        /Delete metered and its API key\?.*sign-in folder stays on disk.*sessions stay in your history/
      )
      await row.locator('.acct-confirm button', { hasText: 'Delete' }).click()
      await expect(row).toHaveCount(0)
      expect(fs.existsSync(path.join(home, 'auth.json'))).toBe(false)
      expect(fs.existsSync(home)).toBe(true)

      fs.writeFileSync(path.join(env.home, 'fake-codex-login-waits'), '')
      await codexSection.getByRole('button', { name: 'Sign in to Codex' }).click()
      await dialog.getByPlaceholder('Name this account (e.g. work)').fill('metered')
      await dialog.getByRole('button', { name: 'Sign in', exact: true }).click()
      await expect(page.locator('.term-island > .wb-bar .wb-title')).toHaveText(
        'Codex sign in: metered',
        { timeout: 20_000 }
      )
      const readsBeforeRefresh = accountReads()
      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
      await page.getByRole('button', { name: 'Refresh usage' }).click()
      await expect(page.getByRole('button', { name: '✓ Updated' })).toBeVisible({ timeout: 30_000 })
      expect(accountReads()).toBeGreaterThan(readsBeforeRefresh)
      await expect(row.locator('.acct-status.unverified')).toBeVisible()
      await expect(row.locator('.acct-badge')).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§15
  test('Replace key on a Codex account that runs on a pasted key, switched off or not, opens the paste form titled with its name, which cannot be changed: a save that fails says Could not save and leaves the old key in its sign-in folder, one that works puts the new key there while the row keeps its place, its off switch and its added date, the next look at its models reads them again within the minute, and both the session that ran on it, opened again, and a new one then send the new key; an account signed in through a browser has no such button; and deleting the account while yet another key is being saved leaves neither its row nor a key once that save ends', async ({
    env
  }) => {
    installCodex(env)
    const OLD_KEY = 'sk-proj-e2e-made-up-old-key'
    const NEW_KEY = 'sk-proj-e2e-made-up-new-key'
    const home = path.join(env.userData, 'codex-homes', 'metered')
    const login = path.join(home, 'auth.json')
    fs.mkdirSync(home, { recursive: true })
    fs.writeFileSync(login, JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: OLD_KEY }))
    const others = (settingsOnDisk(env).accounts as { kind: string }[]).filter(
      (a) => a.kind !== 'codex-home'
    )
    seedSettings(env, {
      hintsOff: true,
      accounts: [
        ...others,
        seededAccount('metered', 'codex-home'),
        { ...seededAccount(E2E_CODEX_ACCOUNT, 'codex-home'), enabled: false }
      ]
    })
    const keyOnDisk = (): string =>
      (JSON.parse(fs.readFileSync(login, 'utf8')) as { OPENAI_API_KEY: string }).OPENAI_API_KEY
    const keysSentBy = (threadId: string): string[] =>
      fakeCodexLog<{ threadId: string; key: string }>(env, 'fake-codex-turn-keys.jsonl')
        .filter((turn) => turn.threadId === threadId)
        .map((turn) => turn.key)
    const modelReads = (): number =>
      ['fake-codex-wire.jsonl', 'fake-codex-reader-wire.jsonl']
        .flatMap((log) => fakeCodexLog<CodexWireLine>(env, log))
        .filter((line) => line.direction === 'client' && line.frame.method === 'model/list').length
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const readsOfALookAtTheModels = async (): Promise<number> => {
        const before = modelReads()
        expect(await page.evaluate(() => window.api.models.choices('codex', true))).toHaveProperty(
          'models'
        )
        return modelReads() - before
      }
      const old = await startCodex(page, env)
      expect(old.codexHome).toBe(home)
      await expect.poll(() => keysSentBy(old.sessionId)).toEqual([OLD_KEY])
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(codexRows(page)).toHaveClass(/cold/)

      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
      const codexSection = page
        .locator('.set-grp', { hasText: /^Codex$/ })
        .locator('xpath=following-sibling::div[1]')
      const row = codexSection.locator('.acct-row', {
        has: page.locator('.acct-name', { hasText: /^metered$/ })
      })
      const form = codexSection.locator('.acct-add')
      const replaceKey = codexSection.getByRole('button', { name: 'Replace key', exact: true })
      await expect(row.locator('.acct-badge')).toHaveText('API KEY')
      await expect(replaceKey).toHaveCount(1)
      await readsOfALookAtTheModels()
      expect(await readsOfALookAtTheModels()).toBe(0)
      await row.getByRole('switch').click()
      await expect(row).toHaveClass(/\boff\b/)

      await row.getByRole('button', { name: 'Replace key', exact: true }).click()
      await expect(form.locator('.acct-add-title')).toHaveText('Replace key metered')
      const name = form.locator('input[type="text"]')
      await expect(name).toHaveValue('metered')
      await expect(name).not.toBeEditable()
      const loginFails = path.join(env.home, 'fake-codex-key-login-fails')
      fs.writeFileSync(loginFails, '')
      await form.locator('input[type="password"]').fill(NEW_KEY)
      await form.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(form.locator('.acct-add-err')).toHaveText('Could not save', { timeout: 30_000 })
      expect(keyOnDisk()).toBe(OLD_KEY)
      fs.rmSync(loginFails)

      await form.locator('input[type="password"]').fill(NEW_KEY)
      await form.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(form).toHaveCount(0, { timeout: 30_000 })
      expect(keyOnDisk()).toBe(NEW_KEY)
      await expect(codexSection.locator('.acct-name')).toHaveText(['metered', E2E_CODEX_ACCOUNT])
      await expect(row).toHaveClass(/\boff\b/)
      await expect(row.locator('.acct-badge')).toHaveText('API KEY')
      expect(
        (await page.evaluate(() => window.api.accounts.list())).find((a) => a.name === 'metered')
      ).toMatchObject({ enabled: false, status: 'ok', addedAt: 1 })
      await row.getByRole('switch').click()
      await expect(row).not.toHaveClass(/\boff\b/)
      expect(await readsOfALookAtTheModels()).toBe(1)
      await page.keyboard.press('Escape')

      await codexRows(page).click()
      await expect.poll(() => codexCalls(env).length).toBe(2)
      await expect(codexRows(page)).toHaveClass(/st-waiting|st-idle/)
      expect(codexCalls(env)[1]).toMatchObject({ sessionId: old.sessionId, codexHome: home })
      await runIn(page, centerTerm(page), 'once more')
      await expect.poll(() => keysSentBy(old.sessionId)).toEqual([OLD_KEY, NEW_KEY])

      const fresh = await startCodex(page, env)
      expect(fresh.codexHome).toBe(home)
      await expect.poll(() => keysSentBy(fresh.sessionId)).toEqual([NEW_KEY])

      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
      const saveHeld = path.join(env.home, 'fake-codex-login-waits')
      fs.writeFileSync(saveHeld, '')
      await replaceKey.click()
      await form.locator('input[type="password"]').fill('sk-proj-e2e-made-up-last-key')
      await form.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(form.getByRole('button', { name: 'Saving…' })).toBeVisible()
      await row.locator('.acct-x').click()
      await row.locator('.acct-confirm button', { hasText: 'Delete' }).click()
      await expect(row.locator('.acct-confirm')).toHaveCount(0)
      fs.rmSync(saveHeld)
      await expect(form).toHaveCount(0, { timeout: 30_000 })
      await expect(row).toHaveCount(0)
      expect(
        (await page.evaluate(() => window.api.accounts.list())).map((a) => a.name)
      ).not.toContain('metered')
      expect(fs.existsSync(login)).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§15
  test('a Codex sign-in that worked but whose first check after it fails keeps the new account’s row and says nothing failed, and a later Refresh usage shows its weekly use', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    const readFails = path.join(env.home, 'fake-codex-account-read-fails')
    const workHome = path.join(env.userData, 'codex-homes', 'work')
    const signedInReadFailed = (): boolean =>
      fakeCodexLog<{ codexHome: string; signedIn: boolean }>(
        env,
        'fake-codex-account-read-failures.jsonl'
      ).some((r) => r.codexHome === workHome && r.signedIn)
    fs.writeFileSync(readFails, '')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
      await page.getByRole('button', { name: 'Sign in to Codex' }).click()
      await page.getByPlaceholder('Name this account (e.g. work)').fill('work')
      await page.locator('.acct-add').getByRole('button', { name: 'Sign in', exact: true }).click()
      await expect.poll(signedInReadFailed, { timeout: 30_000 }).toBe(true)
      fs.rmSync(readFails)

      await page.getByRole('button', { name: 'Refresh usage' }).click()
      const row = page.locator('.acct-row', {
        has: page.locator('.acct-name', { hasText: /^work$/ })
      })
      await expect(row.locator('.acct-meter[data-win="7d"] .m-pct')).toHaveText('30%', {
        timeout: 30_000
      })
      await expect(page.locator('.acct-login-state.bad')).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§15 CC§7
  test('once codex cannot be run, Refresh usage in Settings ▸ Accounts says so beside the use read before; Probe now in the usage popover then says at once that the codex put back is too old, in words that fit the popover; and Refresh usage shows the new use without any such words at once when codex works again, though pressed while an automatic read still runs', async ({
    env
  }) => {
    installCodex(env, '{"usedPercent":40}')
    seedSettings(env, { hintsOff: true })
    const codex = path.join(env.fakeBin, 'codex')
    const codexElsewhere = path.join(env.home, 'codex-elsewhere')
    const olderThanKoloftTakes = path.join(env.fakeBin, 'fake-codex-version')
    const claudeUsage = await startEchoServer()
    let claudeAnswers = true
    const letClaudeAnswer: (() => void)[] = []
    claudeUsage.route('/v1/messages', (_req, res) => {
      if (claudeAnswers) res.end('{}')
      else letClaudeAnswer.push(() => res.end('{}'))
    })
    env.launchEnv.KOLOFT_PROBE_BASE_URL = claudeUsage.origin
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const openAccounts = async (): Promise<void> => {
        await sendShortcut(app, 'shortcut:open-settings')
        await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
      }
      const untilThePressHasReachedMain = (): Promise<unknown> =>
        page.evaluate(() => window.api.accounts.list())
      const row = page.locator('.acct-row', { hasText: E2E_CODEX_ACCOUNT })
      const weekly = row.locator('.acct-meter[data-win="7d"] .m-pct')
      const refresh = page.getByRole('button', { name: 'Refresh usage' })
      await openAccounts()
      await expect(weekly).toHaveText('40%')

      fs.renameSync(codex, codexElsewhere)
      killEveryProcessNaming(codex)
      await expect.poll(() => processesNaming(codex)).toEqual([])
      await refresh.click()
      await expect(row).toContainText('Could not run Codex CLI from your shell environment.')
      await expect(weekly).toHaveText('40%')
      await snap(page, 'accounts-why-codex-cannot-run')
      await page.keyboard.press('Escape')
      await expect(row).toHaveCount(0)

      fs.writeFileSync(olderThanKoloftTakes, '0.1.0')
      fs.renameSync(codexElsewhere, codex)
      await page.locator('.tbu').click()
      await page.locator('.tbu-pop').getByRole('button', { name: 'Probe now' }).click()
      await expect(page.locator('.tbu-pop .tbu-row', { hasText: E2E_CODEX_ACCOUNT })).toContainText(
        'this Mac has 0.1.0'
      )
      const widerThanThePopover = await page
        .locator('.tbu-pop .tbu-rows')
        .evaluate((rows) => rows.scrollWidth - rows.clientWidth)
      expect(widerThanThePopover).toBeLessThanOrEqual(0)
      await snap(page, 'usage-popover-why-codex-cannot-run')
      await page.keyboard.press('Escape')
      await expect(page.locator('.tbu-pop')).toHaveCount(0)

      claudeAnswers = false
      await openAccounts()
      await expect(row).toContainText('this Mac has 0.1.0')
      await expect.poll(() => letClaudeAnswer.length).toBeGreaterThan(0)
      fs.writeFileSync(
        path.join(env.userData, 'codex-homes', E2E_CODEX_ACCOUNT, 'auth.json'),
        '{"usedPercent":55}'
      )
      fs.rmSync(olderThanKoloftTakes)
      await refresh.click()
      await untilThePressHasReachedMain()
      claudeAnswers = true
      for (const answer of letClaudeAnswer) answer()
      await expect(weekly).toHaveText('55%')
      await expect(row).not.toContainText('this Mac has')
      await expect(row).not.toContainText('Probe failed')
    } finally {
      await quitAndClose(app)
      await claudeUsage.close()
    }
  })

  // CODEX§15
  test('a Codex sign-in tab still waiting for the browser names itself above the terminal, and its Cancel closes it and brings Settings ▸ Accounts back saying the sign-in did not complete, with no row left for the new account even when an older Koloft left an API key in the folder of that name, and Try again opens the tab again', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    const leftBehind = path.join(env.userData, 'codex-homes', 'work', 'auth.json')
    fs.mkdirSync(path.dirname(leftBehind), { recursive: true })
    fs.writeFileSync(
      leftBehind,
      JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-proj-left-behind' })
    )
    fs.writeFileSync(path.join(env.home, 'fake-codex-login-waits'), '')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
      await page.getByRole('button', { name: 'Sign in to Codex' }).click()
      await page.getByPlaceholder('Name this account (e.g. work)').fill('work')
      await page.locator('.acct-add').getByRole('button', { name: 'Sign in', exact: true }).click()
      await expect(page.locator('.modal')).toHaveCount(0)

      const bar = page.locator('.term-island > .wb-bar')
      await expect(bar.locator('.wb-title')).toHaveText('Codex sign in: work', { timeout: 20_000 })
      await snap(page, 'codex-sign-in-tab-bar')
      await expect(page.locator('.term-wrap:visible .xterm')).toContainText(
        'Open this page to sign in',
        { timeout: 20_000 }
      )
      await bar.getByRole('button', { name: 'Cancel' }).click()

      await expect(bar).toHaveCount(0)
      await expect(page.getByRole('tab', { name: 'Accounts', exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
        { timeout: 20_000 }
      )
      expect(fs.existsSync(leftBehind)).toBe(false)
      const dialog = page.locator('.acct-add')
      await expect(dialog.locator('.acct-login-state.bad')).toContainText(
        'Sign-in did not complete.',
        { timeout: 20_000 }
      )
      await expect(dialog.locator('.acct-login-tail')).toHaveText(
        'Open this page to sign in: https://auth.openai.com/oauth/authorize?fake=1'
      )
      await expect(page.locator('.acct-name', { hasText: /^work$/ })).toHaveCount(0)
      await snap(page, 'codex-sign-in-did-not-complete')

      await dialog.getByRole('button', { name: 'Try again' }).click()
      await expect(bar.locator('.wb-title')).toHaveText('Codex sign in: work', { timeout: 20_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§15
  test('a Codex Sign in again that is cancelled says the sign-in did not complete and keeps the account’s row, still asking to sign in again', async ({
    env
  }) => {
    installCodex(env)
    fs.rmSync(path.join(env.userData, 'codex-homes', E2E_CODEX_ACCOUNT, 'auth.json'))
    const settings = JSON.parse(
      fs.readFileSync(path.join(env.userData, 'settings.json'), 'utf8')
    ) as { accounts: Record<string, unknown>[] }
    seedSettings(env, {
      hintsOff: true,
      accounts: settings.accounts.map((a) =>
        a.name === E2E_CODEX_ACCOUNT ? { ...a, status: 'expired' } : a
      )
    })
    fs.writeFileSync(path.join(env.home, 'fake-codex-login-waits'), '')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
      const row = page.locator('.acct-row', {
        has: page.locator('.acct-name', { hasText: /^e2e-codex$/ })
      })
      await row.getByRole('button', { name: 'Sign in again' }).click()
      await page.locator('.acct-add').getByRole('button', { name: 'Sign in', exact: true }).click()

      const bar = page.locator('.term-island > .wb-bar')
      await expect(bar.locator('.wb-title')).toHaveText(`Codex sign in: ${E2E_CODEX_ACCOUNT}`, {
        timeout: 20_000
      })
      await bar.getByRole('button', { name: 'Cancel' }).click()

      const dialog = page.locator('.acct-add')
      await expect(dialog.locator('.acct-add-title')).toHaveText(
        `Sign in again ${E2E_CODEX_ACCOUNT}`,
        { timeout: 20_000 }
      )
      await expect(dialog.locator('.acct-login-state.bad')).toContainText(
        'Sign-in did not complete.'
      )
      await expect(row.getByRole('button', { name: 'Sign in again' })).toBeVisible()
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(dialog).toHaveCount(0)
      await expect(row).toBeVisible()
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§15
  test('with two Codex accounts, once both show their weekly use in Settings ▸ Accounts, every new Codex session runs in the one with more room left, even though it is listed second', async ({
    env
  }) => {
    installCodex(env)
    const busy = path.join(env.userData, 'codex-homes', 'e2e-codex')
    const roomy = path.join(env.userData, 'codex-homes', 'roomy')
    fs.writeFileSync(path.join(busy, 'auth.json'), JSON.stringify({ usedPercent: 90 }))
    fs.mkdirSync(roomy, { recursive: true })
    fs.writeFileSync(path.join(roomy, 'auth.json'), JSON.stringify({ usedPercent: 10 }))
    const settings = JSON.parse(
      fs.readFileSync(path.join(env.userData, 'settings.json'), 'utf8')
    ) as { accounts: Record<string, unknown>[] }
    seedSettings(env, {
      hintsOff: true,
      accounts: [
        ...settings.accounts,
        { ...settings.accounts.find((a) => a.name === 'e2e-codex'), name: 'roomy' }
      ]
    })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
      const weekly = (name: string): Locator =>
        page.locator('.acct-row', { hasText: name }).locator('.acct-meter[data-win="7d"] .m-pct')
      await expect(weekly('e2e-codex')).toHaveText('90%', { timeout: 30_000 })
      await expect(weekly('roomy')).toHaveText('10%', { timeout: 30_000 })
      await page.keyboard.press('Escape')

      await startCodex(page, env)
      await startCodex(page, env)
      expect(codexCalls(env).map((c) => c.codexHome)).toEqual([roomy, roomy])
    } finally {
      await quitAndClose(app)
    }
  })

  test('after Koloft is reopened while every limit read fails, the first Codex session runs in the account that had room when Koloft was last open, not the full one listed first, Settings ▸ Accounts shows the limits read when Koloft was last open, and opening the top-bar usage reads them again though they are under 5 minutes old', async ({
    env
  }) => {
    installCodex(env)
    const homeOf = (name: string) => path.join(env.userData, 'codex-homes', name)
    fs.writeFileSync(path.join(homeOf('e2e-codex'), 'auth.json'), '{"usedPercent":100}')
    fs.mkdirSync(homeOf('roomy'), { recursive: true })
    fs.writeFileSync(path.join(homeOf('roomy'), 'auth.json'), '{"usedPercent":10}')
    const accounts = settingsOnDisk(env).accounts as Record<string, unknown>[]
    seedSettings(env, {
      hintsOff: true,
      accounts: [...accounts, seededAccount('roomy', 'codex-home')]
    })
    const lastOpen = await launchApp(env)
    try {
      const page = await lastOpen.firstWindow()
      await waitBooted(page)
      await page.evaluate(() => window.api.accounts.probe())
    } finally {
      await quitAndClose(lastOpen)
    }

    fs.writeFileSync(path.join(env.home, 'fake-codex-account-read-fails'), '')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
      const weekly = (name: string): Locator =>
        page.locator('.acct-row', { hasText: name }).locator('.acct-meter[data-win="7d"] .m-pct')
      await expect(weekly('e2e-codex')).toHaveText('100%', { timeout: 30_000 })
      await expect(weekly('roomy')).toHaveText('10%')
      await page.keyboard.press('Escape')
      await expect(page.locator('.acct-row')).toHaveCount(0)

      expect((await startCodex(page, env)).codexHome).toBe(homeOf('roomy'))

      await expect
        .poll(() =>
          page.evaluate(async () =>
            (await window.api.accounts.list()).filter((a) => a.probeError).map((a) => a.name)
          )
        )
        .toEqual(expect.arrayContaining(['e2e-codex', 'roomy']))
      fs.rmSync(path.join(env.home, 'fake-codex-account-read-fails'))
      fs.writeFileSync(path.join(homeOf('roomy'), 'auth.json'), '{"usedPercent":20}')
      await page.locator('.tbu').click()
      await expect(
        page
          .locator('.tbu-pop .tbu-row', { hasText: 'roomy' })
          .locator('.acct-meter[data-win="7d"] .m-pct')
      ).toHaveText('20%')
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§14
  test('a scheduled job set to run in Codex offers Codex’s models by name and starts Codex with its task, the picked model and thinking level, starting on "Same as my other sessions", which with Skip permission prompts on never asks, and counts as running once Codex binds', async ({
    env
  }) => {
    const TASK = '/daily-report now'
    installCodex(env)
    gitInit(env.workspaces.a)
    seedSettings(env, { hintsOff: true, skipPermissions: true })
    codexTrustsWorkspaceA(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi', { hasText: 'Scheduled jobs' }).click()
      const dlg = page.locator('.modal.cronjobs')
      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await dlg.locator('.chip', { hasText: /^Codex$/ }).click()
      await dlg.locator('input[aria-label="Name"]').fill('Nightly report')
      await dlg.locator('[aria-label="What to run"]').fill(TASK)
      await dlg.locator('.chip', { hasText: /^Luna$/ }).click()
      await dlg.locator('.chip', { hasText: /^High$/ }).click()
      await expect(dlg.locator('.chip', { hasText: 'Opus' })).toHaveCount(0)
      await expect(dlg.locator('.chip', { hasText: /^(GPT-|Other…)/ })).toHaveCount(0)
      await expect(dlg.locator('.chip.on', { hasText: 'Same as my other sessions' })).toHaveCount(1)
      await expect(dlg.locator('.field-hint.warn')).toHaveCount(0)
      await dlg.locator('.modal-foot .btn-primary').click()
      await expect(dlg.locator('.job-task')).toHaveText(`${TASK} · luna · high`)
      await dlg.locator('.job-row button.mini', { hasText: 'Run now' }).click()

      await expect.poll(() => codexCalls(env).length, { timeout: 30_000 }).toBe(1)
      expect(codexCalls(env)[0].argv.slice(-9)).toEqual([
        '-a',
        'never',
        '-s',
        'danger-full-access',
        '-m',
        'gpt-6-luna',
        '-c',
        'model_reasoning_effort="high"',
        TASK
      ])
      await expect
        .poll(
          () => page.evaluate(async () => (await window.api.cron.list()).live.map((l) => l.state)),
          { timeout: 30_000 }
        )
        .toEqual([expect.stringMatching(/^(running|done)$/)])
    } finally {
      await quitAndClose(app)
    }
  })

  test('a Codex job set to "Close it" closes for good once Codex finishes the turn: tab, row and worktree', async ({
    env
  }) => {
    installCodex(env)
    gitInit(env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    codexTrustsWorkspaceA(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi', { hasText: 'Scheduled jobs' }).click()
      const dlg = page.locator('.modal.cronjobs')
      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await dlg.locator('.chip', { hasText: /^Codex$/ }).click()
      await dlg.locator('input[aria-label="Name"]').fill('Nightly report')
      await dlg.locator('[aria-label="What to run"]').fill('/sh ls')
      await dlg.locator('.chip', { hasText: 'Close it' }).click()
      await dlg.locator('.modal-foot .btn-primary').click()
      await dlg.locator('.job-row button.mini', { hasText: 'Run now' }).click()

      await expect.poll(() => codexCalls(env).length, { timeout: 30_000 }).toBe(1)
      await showRunHistory(dlg)
      await expect(dlg.locator('.hist-row').first()).toContainText('Done — closed itself', {
        timeout: 30_000
      })
      const tree = codexCalls(env)[0].cwd
      expect(tree).not.toBe(env.workspaces.a)
      await expect(page.locator('.terminals .term-wrap')).toHaveCount(0, { timeout: 30_000 })
      await expect(wsRows(page, 'ws-a')).toHaveCount(0, { timeout: 30_000 })
      await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§11
  test('a Codex job in a git workspace nobody answered Codex’s trust question for starts in its new worktree without Codex asking whether to trust that folder', async ({
    env
  }) => {
    installCodex(env)
    gitInit(env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    codexAsksTrustInAFolderNobodyAnsweredFor(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi', { hasText: 'Scheduled jobs' }).click()
      const dlg = page.locator('.modal.cronjobs')
      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await dlg.locator('.chip', { hasText: /^Codex$/ }).click()
      await dlg.locator('input[aria-label="Name"]').fill('Nightly report')
      await dlg.locator('[aria-label="What to run"]').fill('/daily-report now')
      await dlg.locator('.modal-foot .btn-primary').click()
      await dlg.locator('.job-row button.mini', { hasText: 'Run now' }).click()

      await expect.poll(() => codexCalls(env).length, { timeout: 30_000 }).toBe(1)
      expect(path.basename(path.dirname(codexCalls(env)[0].cwd))).toBe('worktrees')
      await expect
        .poll(
          () => page.evaluate(async () => (await window.api.cron.list()).live.map((l) => l.state)),
          { timeout: 30_000 }
        )
        .toEqual([expect.stringMatching(/^(running|done)$/)])
    } finally {
      await quitAndClose(app)
    }
  })

  test('a Codex job left open loses its folder and branch when you close its tab, though the run left an ignored build file Codex itself would keep; its line says so, and clicking its cold row makes the folder again for the same thread', async ({
    env
  }) => {
    installCodex(env)
    gitInit(env.workspaces.a)
    fs.writeFileSync(path.join(env.workspaces.a, '.gitignore'), 'build/\n')
    gitCommitAll(env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    codexTrustsWorkspaceA(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi', { hasText: 'Scheduled jobs' }).click()
      const dlg = page.locator('.modal.cronjobs')
      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await dlg.locator('.chip', { hasText: /^Codex$/ }).click()
      await dlg.locator('input[aria-label="Name"]').fill('Nightly report')
      await dlg.locator('[aria-label="What to run"]').fill('/daily-report now')
      await dlg.locator('.modal-foot .btn-primary').click()
      await dlg.locator('.job-row button.mini', { hasText: 'Run now' }).click()

      await expect.poll(() => codexCalls(env).length, { timeout: 30_000 }).toBe(1)
      const first = codexCalls(env)[0]
      const tree = first.cwd
      expect(path.basename(path.dirname(tree))).toBe('worktrees')
      const branch = `worktree-${path.basename(tree)}`
      fs.mkdirSync(path.join(tree, 'build'))
      fs.writeFileSync(path.join(tree, 'build', 'out.txt'), 'made by the run')
      await expect(dlg.locator('.job-last')).toContainText('done — waiting for you', {
        timeout: 30_000
      })
      await page.keyboard.press('Escape')
      await expect(dlg).toHaveCount(0)

      await codexRows(page).click()
      await expect(codexRows(page)).toHaveClass(/\bactive\b/)
      await expect(codexRows(page)).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(codexRows(page)).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)
      await expectBranchGone(env.workspaces.a, branch)

      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi', { hasText: 'Scheduled jobs' }).click()
      await showRunHistory(dlg)
      await expect(dlg.locator('.hist-row').first().locator('.hist-folder')).toHaveText(
        ' · folder removed',
        { timeout: 30_000 }
      )
      await expect(dlg.locator('.hist-row').first().locator('.hist-state')).toHaveText(
        'Closed by you'
      )
      await page.keyboard.press('Escape')
      await expect(dlg).toHaveCount(0)

      await codexRows(page).click()
      await expect.poll(() => codexCalls(env).length, { timeout: 30_000 }).toBe(2)
      await expect(codexRows(page)).toHaveClass(/st-waiting|st-idle/, { timeout: 30_000 })
      expect(codexCalls(env)[1]).toMatchObject({ cwd: tree, sessionId: first.sessionId })
      expect(fs.existsSync(tree)).toBe(true)
    } finally {
      await quitAndClose(app)
    }
  })

  test('✎ comment on a Changes hunk lands in the Codex composer as a paste with the note typed after it, unsent until the person presses Enter', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    setupChangeFixture(env.workspaces.a).modifyTracked(1)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      await showBrowse(page)
      await page
        .locator(`${WORKBENCH.kindBar} .seg[aria-label="Files view"] button`)
        .filter({ hasText: 'Changes' })
        .click()

      const note = 'Codex keep the old name'
      const head = await commentOnFirstHunk(page, 'src/change-1.ts', note)
      await expectOnePromptFromTheComment(() => codexPrompts(env), head, note)
    } finally {
      await quitAndClose(app)
    }
  })

  test('✎ comment on words in a rendered Markdown file lands in the Codex composer as a paste with the note typed after it, unsent until the person presses Enter', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    const plan = writePlan(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      await openInBrowse(page, plan)

      const note = 'Codex make it 5 tries'
      await commentOnPlan(page, note)
      await expectOnePromptFromThePassage(() => codexPrompts(env), note)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§25
  test('a Browse row’s @ Inject into terminal puts @ and its path in the Codex composer, and the words typed after it go with it as one message', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    const plan = writePlan(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)

      const words = 'Codex summarize this file'
      await mentionPlanThenAsk(page, plan, words)
      await expectOnePromptFromTheMention(() => codexPrompts(env), words)
    } finally {
      await quitAndClose(app)
    }
  })

  test('BP-06: an element picked in a Workbench web tab lands in the Codex composer as one paste with its picture on this Mac, unsent until the person presses Enter', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    const server = await startEchoServer()
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      const guest = await openPickPage(app, page, server.page('/pick', PICK_PAGE))

      await pickIntoSession(page, guest, '#buy', ' BP-06 codex')
      const fromPick = (): string[] => codexPrompts(env).filter((p) => p.includes('BP-06'))
      await expect.poll(fromPick, { timeout: 30_000 }).toHaveLength(1)
      const [prompt] = fromPick()
      expect(prompt).toContain('Element picked in the Workbench browser')
      expect(prompt).toContain(`Element: ${PICKED_LABEL}`)
      const picture = picturePath(prompt)
      expect(picture.startsWith(path.join(env.userData, 'element-picks'))).toBe(true)
      expect(isPng(picture)).toBe(true)
    } finally {
      await quitAndClose(app)
      await server.close()
    }
  })

  test('GitHub button ▸ Send failing checks lands in the Codex composer as one paste, unsent until the person presses Enter, with gh run on this Mac', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    installFakeGh(env, { checks: ONE_FAILING_OF_FIVE, failedLog: FAILED_LOG })
    setGithubFixture(env, {
      [env.workspaces.a]: { owner: 'acme', repo: 'widgets', branch: 'feature/login', pr: 265 }
    })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      await expect(page.locator('.wb-gh .ci')).toHaveClass(/\bfail\b/, { timeout: 30_000 })
      await sendFailingChecks(page)
      await expectOnePromptFromTheChecks(() => codexPrompts(env))
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§23
  test('failing checks sent while a ✎ comment and its note still wait in the Codex composer start on lines of their own, and one Enter sends both as one message', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    setupChangeFixture(env.workspaces.a).modifyTracked(1)
    installFakeGh(env, { checks: ONE_FAILING_OF_FIVE, failedLog: FAILED_LOG })
    setGithubFixture(env, {
      [env.workspaces.a]: { owner: 'acme', repo: 'widgets', branch: 'feature/login', pr: 265 }
    })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      await expect(page.locator('.wb-gh .ci')).toHaveClass(/\bfail\b/, { timeout: 30_000 })
      await showBrowse(page)
      await page
        .locator(`${WORKBENCH.kindBar} .seg[aria-label="Files view"] button`)
        .filter({ hasText: 'Changes' })
        .click()

      const note = 'Codex keep the old name.'
      const head = await putCommentOnFirstHunkInSession(page, 'src/change-1.ts', note)
      await sendFailingChecks(page)
      const fromNote = (): string[] => codexPrompts(env).filter((p) => p.includes(note))
      await expect.poll(fromNote, { timeout: 30_000 }).toHaveLength(1)
      const [prompt] = fromNote()
      expect(prompt.startsWith(head)).toBe(true)
      expect(prompt).toContain(`${note}\n\n${FAILING_CHECK_PASTE_HEAD}`)
    } finally {
      await quitAndClose(app)
    }
  })

  test('a Codex session started in a plain terminal while Koloft is open turns Restore session on for its folder with nothing else done, and deleting it there turns it off again', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      expect(await restoreOffered(page, 'ws-a')).toBe(false)
      const now = Math.floor(Date.now() / 1000)
      const id = randomUUID()
      const rollout = path.join(env.launchEnv.CODEX_HOME!, 'sessions', `${id}.json`)
      fs.writeFileSync(
        rollout,
        JSON.stringify({
          id,
          cwd: fs.realpathSync(env.workspaces.a),
          path: null,
          name: null,
          preview: 'started in a plain terminal',
          createdAt: now,
          updatedAt: now,
          cliVersion: '0.161.0',
          source: 'cli',
          threadSource: 'user',
          ephemeral: false,
          status: { type: 'notLoaded' },
          turns: []
        })
      )
      await expect.poll(() => restoreOffered(page, 'ws-a'), { timeout: 15_000 }).toBe(true)
      fs.unlinkSync(rollout)
      await expect.poll(() => restoreOffered(page, 'ws-a'), { timeout: 15_000 }).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })
})
