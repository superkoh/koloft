import { execFileSync } from 'child_process'
import { MIN_AGY_VERSION } from '../../src/agents/agy/main/agyMinimum'
import { agyConversationNamesHeartbeat } from '../../src/agents/agy/main/agyMirror'
import { ONLY_WAITING_CHECKED_EVERY_MS } from '../../src/plugins/sessions/main/onlyWaiting'
import { barePath } from '../../src/shared/remoteKey'
import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { test, expect, launchApp, pendingAttention, quitAndClose } from './helpers/app'
import { answerAsItsScreenSays } from './helpers/answerByCode'
import { asksOpenAtOnceAreEachNamedAndAnswered } from './helpers/agyAsksAtOnce'
import {
  E2E_AGY_ACCOUNT,
  addAgyAccount,
  agyTranscriptOf,
  installAgy,
  installAgyWithNoAccount,
  seededAccount,
  seedSettings,
  signInAgyWithGoogle,
  writeAgyWeeklyUsage,
  type AgyApiCall,
  type E2EEnv
} from './helpers/env'
import {
  agyQuotaUsed,
  centerTerm,
  chooseBackend,
  closeActiveTab,
  FAKE_SESSION_TITLE,
  gitCommitAll,
  gitInit,
  gitRepoWithAnIncludedEnv,
  INCLUDED_ENV,
  koloftSessionCommandFromAClaudeTabReadsAgysScreen,
  killSession,
  newSessionInWith,
  oneStillRunning,
  openWorktreeSession,
  processAlive,
  readCalls,
  restoreOffered,
  runIn,
  sendShortcut,
  switchToRow,
  waitForCalls,
  ERASED_BY_COMMAND_BACKSPACE,
  KEPT_AFTER_COMMAND_BACKSPACE,
  sendALineErasedByCommandBackspaceThenAnother,
  sendTwoLinesJoinedByShiftEnter,
  sessionInRow,
  startSessionIn,
  termIds,
  terminalText,
  TWO_LINE_PROMPT,
  untilTheRowHoldsANewSession,
  waitBooted,
  worktreeDialog,
  worktreesGitMakesFromNowOn,
  wsMenuTexts,
  openMenu,
  closeMenu,
  wsRows
} from './helpers/p1'
import {
  REMOTE_WS_NAME,
  agyReady,
  boundRemoteSession,
  breakConnection,
  heartbeatsAnsweredAsking,
  installFakeRemote,
  installRemoteAgy,
  itsFirstTurnHasEndedOnItsRow,
  killFakeRemote,
  liveTmuxSessions,
  machineAgyApiCalls,
  machineAgyCalls,
  machineHome,
  remoteDir,
  killLines,
  seedRemoteWorkspace,
  tmuxName
} from './helpers/remote'
import {
  aClaudeTabToSendFrom,
  messagesRunAtOnceAfterAnEscAndTheStoppedTurnNeverAgain
} from './helpers/agyUnread'
import { turnOffItsOnlyAccountRestartAndSeeWhy } from './helpers/restartNoAccount'
import {
  agyNamesItsModelsWithNoVersion,
  agyRunsOnNeon,
  agyStatusLineDrawnAgainAfterItsFolderIsRemoved,
  agyStatusLineShowsTheSessionCostOnTheNextTurn,
  claudeSettingsNameAnotherEffort
} from './helpers/statusline'

test.afterEach(({ env }) => killFakeRemote(env))

const TURN_LONGER_THAN_A_MIRROR_PULL_MS = '5000'
const LARGEST_PID_NO_PROCESS_GETS = 0x7fffffff
const BACKGROUND_COMMAND_OUTLASTING_MIRROR_PULLS_S = 15
const MODEL_CALL_THAT_NEVER_ANSWERS_ON_ITS_OWN_MS = '600000'
const WAITING_TO_IDLE_MS = 1000
const IDLE_TO_SLEEP_MS = 3000
const A_LATER_MIRROR_PULL_HAS_LANDED_MS = 6000
const SEEN_OPEN_LONGER_THAN_A_MIRROR_PULL_MS = 15_000
const BACKGROUND_COMMAND_OUTLASTING_THE_CASE_S = 600

const OPENS_SEVERAL_ASKS_AT_ONCE = '1.6.4'

const FAKE_AGY = path.join(__dirname, 'fixtures', 'fake-agy.js')

const accountFolder = (env: E2EEnv, name = E2E_AGY_ACCOUNT): string =>
  path.join(machineHome(env), '.koloft', 'agy', name)

function setUp(env: E2EEnv): void {
  installAgy(env)
  installFakeRemote(env)
  installRemoteAgy(env)
  seedRemoteWorkspace(env)
  seedSettings(env, { hintsOff: true })
}

const machineTranscriptOf = (env: E2EEnv, id: string): string =>
  agyTranscriptOf(env, id, path.join(machineHome(env), '.gemini'))

const answersGivenToAgyOnTheMachine = (env: E2EEnv): unknown[] =>
  machineAgyApiCalls(env)
    .filter((c) => c.method === 'HandleCascadeUserInteraction')
    .map((c) => (c.body as { interaction: { permission: unknown } }).interaction.permission)

const machineAgyApp = (env: E2EEnv): string =>
  path.join(machineHome(env), '.gemini', 'antigravity-cli')

function machineUserSets(env: E2EEnv, more: object): void {
  const ownersSettings = path.join(machineAgyApp(env), 'settings.json')
  fs.writeFileSync(
    ownersSettings,
    JSON.stringify({
      ...(JSON.parse(fs.readFileSync(ownersSettings, 'utf8')) as object),
      ...more
    })
  )
}

function agyConversationMadeInAPlainSshTerminal(env: E2EEnv, prompt: string): string {
  machineUserSets(env, { modelProvider: 'gemini' })
  const printed = execFileSync(
    process.execPath,
    [FAKE_AGY, '-p', prompt, '--output-format', 'json'],
    {
      cwd: remoteDir(env),
      env: {
        ...env.launchEnv,
        HOME: machineHome(env),
        PWD: remoteDir(env),
        GEMINI_API_KEY: 'fake-gemini-key'
      }
    }
  ).toString()
  return (JSON.parse(printed) as { conversation_id: string }).conversation_id
}

function accountForgetsTrustIn(env: E2EEnv, tree: string): void {
  const file = path.join(accountFolder(env), 'antigravity-cli', 'settings.json')
  const settings = JSON.parse(fs.readFileSync(file, 'utf8')) as { trustedWorkspaces: string[] }
  const before = settings.trustedWorkspaces.length
  settings.trustedWorkspaces = settings.trustedWorkspaces.filter(
    (dir) => !fs.existsSync(dir) || fs.realpathSync(dir) !== fs.realpathSync(tree)
  )
  expect(settings.trustedWorkspaces.length).toBeLessThan(before)
  fs.writeFileSync(file, JSON.stringify(settings))
}

async function coldRemoteAgyWorktreeRow(
  app: ElectronApplication,
  page: Page,
  env: E2EEnv,
  name: string
): Promise<{ id: string; tree: string; row: ReturnType<typeof wsRows> }> {
  await expect
    .poll(async () => (await wsMenuTexts(page, REMOTE_WS_NAME)).join(' | '), {
      timeout: 60_000
    })
    .toContain('New worktree session')
  await openWorktreeSession(page, REMOTE_WS_NAME)
  await worktreeDialog(page).locator('input').fill(name)
  await chooseBackend(page, 'Antigravity')
  await expect.poll(() => machineAgyCalls(env).length, { timeout: 90_000 }).toBe(1)
  const tree = machineAgyCalls(env)[0].cwd
  await agyReady(page)
  await runIn(page, centerTerm(page), `first words in ${name}`)
  const row = wsRows(page, REMOTE_WS_NAME).filter({ hasText: `first words in ${name}` })
  const { id, tabId } = await boundRemoteSession(page, 'agy')
  await itsFirstTurnHasEndedOnItsRow(page, tabId)
  await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })
  fs.writeFileSync(path.join(tree, 'kept.txt'), 'committed on the branch')
  gitCommitAll(tree)
  await sendShortcut(app, 'shortcut:close-tab')
  await expect(row).toHaveClass(/cold/, { timeout: 30_000 })
  expect(fs.existsSync(tree)).toBe(true)
  accountForgetsTrustIn(env, tree)
  return { id, tree, row }
}

async function resumedInTreeTakingFirstLineAsPrompt(
  page: Page,
  env: E2EEnv,
  id: string,
  tree: string
): Promise<void> {
  await expect.poll(() => machineAgyCalls(env).length, { timeout: 90_000 }).toBe(2)
  const resume = machineAgyCalls(env)[1]
  expect(resume.argv).toContain(`--conversation=${id}`)
  expect(fs.realpathSync(resume.cwd)).toBe(fs.realpathSync(tree))
  expect((await boundRemoteSession(page, 'agy')).id).toBe(id)
  await expect(page.locator('.term-wrap:visible .empty', { hasText: 'Resuming' })).toHaveCount(0)
  await runIn(page, centerTerm(page), 'words after resuming')
  await expect
    .poll(() => machineTranscriptOf(env, id), { timeout: 60_000 })
    .toContain('Answer to: words after resuming')
  expect(await terminalText(page, (await boundRemoteSession(page, 'agy')).tabId)).not.toContain(
    'Do you trust the contents of this project?'
  )
}

async function remoteAgyTabClearedThenPrompted(
  page: Page,
  env: E2EEnv
): Promise<{ row: Locator; cleared: { tabId: string; id: string } }> {
  await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
  await agyReady(page)
  const rows = wsRows(page, REMOTE_WS_NAME)
  await runIn(page, centerTerm(page), 'before clear')
  await expect(rows.filter({ hasText: 'before clear' })).toHaveClass(/\bst-waiting\b/, {
    timeout: 60_000
  })
  const before = await boundRemoteSession(page, 'agy')
  await expect
    .poll(() => machineTranscriptOf(env, before.id), { timeout: 60_000 })
    .toContain('Answer to: before clear')
  await expect.poll(() => liveTmuxSessions(env), { timeout: 30_000 }).toEqual([`k-${before.id}`])

  const openTab = page.locator(`.ws-tab[data-tab-id="${before.tabId}"]`)
  const sessionBeforeClear = await sessionInRow(page, openTab)
  await runIn(page, centerTerm(page), '/clear')
  await untilTheRowHoldsANewSession(page, openTab, sessionBeforeClear, 60_000)
  await runIn(page, centerTerm(page), 'after clear')
  const row = rows.filter({ hasText: 'after clear' })
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
  const cleared = await boundRemoteSession(page, 'agy')
  expect(cleared.id).not.toBe(before.id)
  expect(cleared.tabId).toBe(before.tabId)
  await expect
    .poll(() => machineTranscriptOf(env, cleared.id), { timeout: 60_000 })
    .toContain('Answer to: after clear')
  await expect.poll(() => liveTmuxSessions(env), { timeout: 30_000 }).toEqual([`k-${cleared.id}`])
  expect(machineAgyCalls(env)).toHaveLength(1)
  return { row, cleared }
}

test.describe('Antigravity sessions in a remote workspace, over the fake ssh with tmux and only the CLI faked', () => {
  test.setTimeout(240_000)

  // AGY§4 AGY§11 AGY§12 AGY§31
  test("an Antigravity session in a remote workspace runs agy in tmux on that machine, on the account's own folder there linked to the machine's ~/.gemini with Koloft's scripts, the koloft skill, the machine user's own ~/.gemini/config/skills named in its skills.json and readable with no ask, and the API key, the account named above agy's screen; an agy too old to take Koloft's API token from its environment gets it as a flag; its row binds, takes agy's title and goes working then done", async ({
    env
  }) => {
    setUp(env)
    const ownersSkills = path.join(machineHome(env), '.gemini', 'config', 'skills')
    fs.mkdirSync(path.join(ownersSkills, 'mine'), { recursive: true })
    fs.writeFileSync(path.join(ownersSkills, 'mine', 'SKILL.md'), '---\nname: mine\n---\n')
    fs.writeFileSync(
      path.join(machineHome(env), 'fake-agy-delay'),
      TURN_LONGER_THAN_A_MIRROR_PULL_MS
    )
    fs.writeFileSync(path.join(machineHome(env), 'fake-agy-version'), MIN_AGY_VERSION)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await expect.poll(() => machineAgyCalls(env).length, { timeout: 90_000 }).toBe(1)
      const [call] = machineAgyCalls(env)
      expect(call.argv[0]).toBe(`--gemini_dir=${accountFolder(env)}`)
      expect(call.env.GEMINI_API_KEY).toBe(true)
      expect(call.env.ANTIGRAVITY_SERVER_CSRF_TOKEN).toBe(false)
      expect(call.argv.filter((a) => a.startsWith('--csrf_token='))).toHaveLength(1)
      expect(fs.realpathSync(call.cwd)).toBe(fs.realpathSync(remoteDir(env)))
      const settings = JSON.parse(
        fs.readFileSync(path.join(accountFolder(env), 'antigravity-cli', 'settings.json'), 'utf8')
      ) as {
        title: { command: string }
        trustedWorkspaces: string[]
        permissions: { allow: string[] }
      }
      expect(settings.title.command).toMatch(/\.koloft\/m-[0-9a-f]+\/agy-title\.sh/)
      expect(settings.trustedWorkspaces).toContain(remoteDir(env))
      const realOwnersSkills = fs.realpathSync(ownersSkills)
      expect(
        JSON.parse(fs.readFileSync(path.join(accountFolder(env), 'config', 'skills.json'), 'utf8'))
      ).toEqual({ entries: [{ path: realOwnersSkills }] })
      expect(settings.permissions.allow).toContain(`read_file(${realOwnersSkills})`)
      expect(fs.readlinkSync(path.join(accountFolder(env), 'antigravity-cli', 'brain'))).toBe(
        path.join(machineHome(env), '.gemini', 'antigravity-cli', 'brain')
      )
      const skill = path.join(accountFolder(env), 'antigravity-cli', 'skills', 'koloft', 'SKILL.md')
      expect(fs.lstatSync(skill).isFile()).toBe(true)
      expect(fs.readFileSync(skill, 'utf8')).toMatch(/^---\nname: koloft\n/)

      await agyReady(page)
      await expect(page.locator('.term-wrap:visible .xterm')).toContainText(
        `koloft: → ${E2E_AGY_ACCOUNT}`
      )
      await runIn(page, centerTerm(page), 'remote words')
      const row = wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'remote words' })
      await expect(row).toHaveClass(/st-working/, { timeout: 60_000 })
      await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })
      const { id } = await boundRemoteSession(page, 'agy')
      expect(liveTmuxSessions(env)).toContain(`k-${id}`)
      await runIn(page, centerTerm(page), '/write remote-notes.txt')
      await expect(row.locator('.ws-tab-act')).toHaveText('Last: Wrote remote-notes.txt', {
        timeout: 60_000
      })
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§29
  test('with no agy on this Mac, a local workspace shows "New Antigravity session" shut while a remote one offers it; it runs agy on the machine, its turn goes working then done, and after its tab closes its cold row resumes the same conversation there', async ({
    env
  }) => {
    addAgyAccount(env)
    installFakeRemote(env)
    installRemoteAgy(env)
    seedRemoteWorkspace(env)
    seedSettings(env, { hintsOff: true })
    fs.writeFileSync(
      path.join(machineHome(env), 'fake-agy-delay'),
      TURN_LONGER_THAN_A_MIRROR_PULL_MS
    )
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await expect(page.locator('.menu .mi', { hasText: 'New Antigravity session' })).toHaveClass(
        /\bdisabled\b/
      )
      await closeMenu(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'with no agy here')
      const row = wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'with no agy here' })
      await expect(row).toHaveClass(/st-working/, { timeout: 60_000 })
      await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })
      const { id } = await boundRemoteSession(page, 'agy')

      await closeActiveTab(app, page)
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await row.click()
      await expect.poll(() => machineAgyCalls(env).length, { timeout: 60_000 }).toBe(2)
      expect(machineAgyCalls(env)[1].argv).toContain(`--conversation=${id}`)
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§15 PLATFORM§35
  test('⇧⏎ in a remote Antigravity tab reaches agy through ssh and tmux as a new line in the prompt, and ⏎ then sends both lines as one prompt', async ({
    env
  }) => {
    setUp(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await sendTwoLinesJoinedByShiftEnter(page, centerTerm(page))
      const { id } = await boundRemoteSession(page, 'agy')
      await expect
        .poll(() => agyTranscriptOf(env, id, path.join(machineHome(env), '.gemini')), {
          timeout: 60_000
        })
        .toContain(JSON.stringify(`Answer to: ${TWO_LINE_PROMPT}`).slice(1, -1))
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§15 PLATFORM§35
  test('⌘⌫ in a remote Antigravity tab reaches agy through ssh and tmux as Ctrl-U, so what was typed on the line before it never reaches the prompt', async ({
    env
  }) => {
    setUp(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await sendALineErasedByCommandBackspaceThenAnother(page, centerTerm(page))
      const { id } = await boundRemoteSession(page, 'agy')
      await expect
        .poll(() => agyTranscriptOf(env, id, path.join(machineHome(env), '.gemini')), {
          timeout: 60_000
        })
        .toContain(`Answer to: ${KEPT_AFTER_COMMAND_BACKSPACE}`)
      expect(agyTranscriptOf(env, id, path.join(machineHome(env), '.gemini'))).not.toContain(
        ERASED_BY_COMMAND_BACKSPACE
      )
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§23
  test('koloft session command from a session on this Mac hands back the card a remote agy drew for /help, read off its screen soon after the Enter, as in a local tab; a command agy does not know comes back as agy’s own refusal, never reaches the model, and leaves agy’s box empty for the next prompt', async ({
    env
  }) => {
    setUp(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'first turn')
      const agy = await boundRemoteSession(page, 'agy')
      await expect
        .poll(() => machineTranscriptOf(env, agy.id), { timeout: 60_000 })
        .toContain('Answer to: first turn')
      await koloftSessionCommandFromAClaudeTabReadsAgysScreen(page, env, agy, () =>
        machineTranscriptOf(env, agy.id)
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('an Antigravity worktree session in a remote workspace runs agy on the machine in a worktree made there, with the ignored files .worktreeinclude lists copied in there', async ({
    env
  }) => {
    setUp(env)
    gitRepoWithAnIncludedEnv(remoteDir(env))
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect
        .poll(async () => (await wsMenuTexts(page, REMOTE_WS_NAME)).join(' | '), {
          timeout: 60_000
        })
        .toContain('New worktree session')
      await openWorktreeSession(page, REMOTE_WS_NAME)
      await worktreeDialog(page).locator('input').fill('agy-tree')
      await chooseBackend(page, 'Antigravity')
      await expect.poll(() => machineAgyCalls(env).length, { timeout: 90_000 }).toBe(1)
      const tree = path.join(remoteDir(env), '.claude', 'worktrees', 'agy-tree')
      expect(fs.realpathSync(machineAgyCalls(env)[0].cwd)).toBe(fs.realpathSync(tree))
      expect(fs.readFileSync(path.join(tree, '.env'), 'utf8')).toBe(INCLUDED_ENV)
    } finally {
      await quitAndClose(app)
    }
  })

  test('resuming a remote Claude Code worktree session while an Antigravity tab on the machine works in that worktree asks where to resume, naming the Antigravity session', async ({
    env
  }) => {
    test.setTimeout(300_000)
    setUp(env)
    gitInit(remoteDir(env))
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect
        .poll(async () => (await wsMenuTexts(page, REMOTE_WS_NAME)).join(' | '), {
          timeout: 60_000
        })
        .toContain('New worktree session')
      await openWorktreeSession(page, REMOTE_WS_NAME)
      await worktreeDialog(page).locator('input').fill('cc-shared')
      await chooseBackend(page, 'Claude')
      const claudeRow = wsRows(page, REMOTE_WS_NAME).filter({ hasText: FAKE_SESSION_TITLE })
      await expect(claudeRow).toHaveClass(/st-waiting/, { timeout: 120_000 })
      const [claude] = await waitForCalls(env, 1, 60_000)
      expect(claude.argv.join(' ')).toContain('-w cc-shared')
      const tree = path.join(remoteDir(env), '.claude', 'worktrees', 'cc-shared')

      await switchToRow(page, claudeRow)
      await closeActiveTab(app, page)
      await expect(claudeRow).toHaveClass(/cold/, { timeout: 90_000 })
      expect(fs.existsSync(path.join(tree, '.git'))).toBe(true)

      await expect
        .poll(
          async () => {
            const c8 = await openWorktreeSession(page, REMOTE_WS_NAME)
            const shown = await c8
              .locator('.cb-row', { has: page.locator('.wt-name', { hasText: 'cc-shared' }) })
              .waitFor({ timeout: 3000 })
              .then(() => true)
              .catch(() => false)
            if (shown) return true
            await page.keyboard.press('Escape')
            await expect(c8).toHaveCount(0)
            return false
          },
          { timeout: 120_000 }
        )
        .toBe(true)
      await worktreeDialog(page).locator('input').fill('cc-shared')
      await chooseBackend(page, 'Antigravity')
      await expect.poll(() => machineAgyCalls(env).length, { timeout: 90_000 }).toBe(1)
      expect(fs.realpathSync(machineAgyCalls(env)[0].cwd)).toBe(fs.realpathSync(tree))
      await expect(centerTerm(page)).toContainText('Do you trust the contents of this project?', {
        timeout: 60_000
      })
      await centerTerm(page).click()
      await page.keyboard.press('1')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'agy at work')
      await expect(wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'agy at work' })).toHaveClass(
        /st-waiting/,
        { timeout: 60_000 }
      )

      await claudeRow.click()
      const resume = page.locator('.modal.lifecycle-modal')
      await expect(resume.locator('.ev-danger')).toHaveText(/agy at work/, { timeout: 30_000 })
      await page.keyboard.press('Escape')
      await expect(resume).toHaveCount(0)
      expect(readCalls(env)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§11 PLATFORM§36
  test('a remote Antigravity worktree session shows agy’s own effort on its status line, not Claude’s, and keeps drawing it with no error once its folder is removed from the machine while it runs', async ({
    env
  }) => {
    setUp(env)
    claudeSettingsNameAnotherEffort(machineHome(env))
    gitInit(remoteDir(env))
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect
        .poll(async () => (await wsMenuTexts(page, REMOTE_WS_NAME)).join(' | '), {
          timeout: 60_000
        })
        .toContain('New worktree session')
      await openWorktreeSession(page, REMOTE_WS_NAME)
      await worktreeDialog(page).locator('input').fill('agy-gone-tree')
      await chooseBackend(page, 'Antigravity')
      await expect.poll(() => machineAgyCalls(env).length, { timeout: 90_000 }).toBe(1)
      const tree = machineAgyCalls(env)[0].cwd
      expect(path.basename(tree)).toBe('agy-gone-tree')
      await agyReady(page)
      const tabId = await page.locator('.ws .ws-tab.active').first().getAttribute('data-tab-id')
      await agyStatusLineDrawnAgainAfterItsFolderIsRemoved(page, tabId!, tree)
      expect(machineAgyCalls(env)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§11
  test('a remote Antigravity session’s status line shows what its turns cost so far, as a local one does, also when agy names its model with no version', async ({
    env
  }) => {
    setUp(env)
    agyNamesItsModelsWithNoVersion(machineHome(env))
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      const tabId = await page.locator('.ws .ws-tab.active').first().getAttribute('data-tab-id')
      await agyRunsOnNeon(page, tabId!)
      await agyStatusLineShowsTheSessionCostOnTheNextTurn(
        page,
        tabId!,
        machineHome(env),
        machineAgyCalls(env)[0]
      )
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§5
  test('a cold Antigravity worktree row in a remote workspace agy trusts resumes in its worktree on the machine, trusted there for it even on an account that never trusted that folder, so the first line typed is a prompt agy answers, not a reply to its trust question', async ({
    env
  }) => {
    setUp(env)
    gitInit(remoteDir(env))
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const { id, tree, row } = await coldRemoteAgyWorktreeRow(app, page, env, 'agy-cold')
      await row.click()
      await resumedInTreeTakingFirstLineAsPrompt(page, env, id, tree)
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§5
  test('a cold Antigravity worktree row whose worktree is gone from the machine rebuilds it there with git and resumes the same conversation in it, trusted there for it, so the first line typed is a prompt agy answers, not a reply to its trust question', async ({
    env
  }) => {
    setUp(env)
    gitInit(remoteDir(env))
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const { id, tree, row } = await coldRemoteAgyWorktreeRow(app, page, env, 'agy-gone')
      execFileSync('git', ['-C', remoteDir(env), 'worktree', 'remove', '--force', '--force', tree])
      expect(fs.existsSync(tree)).toBe(false)
      const madeByGit = worktreesGitMakesFromNowOn(remoteDir(env))
      await row.click()
      await resumedInTreeTakingFirstLineAsPrompt(page, env, id, tree)
      expect(madeByGit()).toEqual([fs.realpathSync(tree)])
      expect(fs.readFileSync(path.join(tree, 'kept.txt'), 'utf8')).toBe('committed on the branch')
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§11 AGY§13
  test('a command or subagent agy leaves running in the background on the machine shows on its row the working lamp with ↻, named by its command line or subagent role, until it ends', async ({
    env
  }) => {
    setUp(env)
    fs.writeFileSync(
      path.join(machineHome(env), 'fake-agy-subagent-ms'),
      String(BACKGROUND_COMMAND_OUTLASTING_MIRROR_PULLS_S * 1000)
    )
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(
        page,
        centerTerm(page),
        `/bg sleep ${BACKGROUND_COMMAND_OUTLASTING_MIRROR_PULLS_S}`
      )
      const row = wsRows(page, REMOTE_WS_NAME)
      await expect(row).toHaveClass(/\bst-bg-run\b/, { timeout: 60_000 })
      await expect(row).toHaveClass(/\bst-working\b/)
      await oneStillRunning(row).click()
      await expect(page.locator('.tbu-pop.parked')).toContainText(
        `command · sleep ${BACKGROUND_COMMAND_OUTLASTING_MIRROR_PULLS_S} · working`
      )
      await page.keyboard.press('Escape')
      await expect(row).not.toHaveClass(/\bst-bg-run\b/, { timeout: 60_000 })
      await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })

      await runIn(page, centerTerm(page), '/bg sleep 600')
      await expect(row).toHaveClass(/\bst-bg-run\b/, { timeout: 60_000 })
      await oneStillRunning(row).click()
      await page.locator('.tbu-pop.parked').getByRole('button', { name: 'Stop sleep 600' }).click()
      await expect(row).not.toHaveClass(/\bst-bg-run\b/, { timeout: 10_000 })
      await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })

      await runIn(page, centerTerm(page), '/subagent Check remote auth')
      await expect(row).toHaveClass(/\bst-bg-run\b/, { timeout: 60_000 })
      await expect(row).toHaveClass(/\bst-working\b/)
      await oneStillRunning(row).click()
      await expect(page.locator('.tbu-pop.parked')).toContainText(
        'agent · Check remote auth · working'
      )
      await page.keyboard.press('Escape')
      await expect(row).not.toHaveClass(/\bst-bg-run\b/, { timeout: 60_000 })
      await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§13 AGY§16
  test('a dev server agy parked on the machine and then killed from its /tasks, while another command it started still runs there, leaves the row at once, the other command still shown', async ({
    env
  }) => {
    setUp(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      const row = wsRows(page, REMOTE_WS_NAME)
      await runIn(page, centerTerm(page), '/bg-daemon sleep 900')
      const parked = row.locator('.ws-tab-parked')
      await expect(parked).toHaveText('⏸ 1', { timeout: 60_000 })
      await runIn(page, centerTerm(page), '/bg sleep 600')
      await expect(row).toHaveClass(/\bst-bg-run\b/, { timeout: 60_000 })
      await expect(parked).toHaveText('↻ 1 ⏸ 1')

      const { tabId } = await boundRemoteSession(page, 'agy')
      await page.evaluate((t) => window.api.terminal.write(t, '/tasks\r'), tabId)
      await expect
        .poll(() => terminalText(page, tabId), { timeout: 30_000 })
        .toContain('k kill · esc')
      await page.evaluate((t) => window.api.terminal.write(t, 'k'), tabId)
      await expect
        .poll(() => terminalText(page, tabId), { timeout: 30_000 })
        .toContain('Killed sleep 900')
      await expect(parked).toHaveText('↻ 1', { timeout: 60_000 })
      await expect(row).toHaveClass(/\bst-bg-run\b/)
      await expect(parked).toHaveAttribute('title', 'command · sleep 600 · working')
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§10 AGY§11
  test('agy on the machine answering while a command it started still runs in the background, then carrying on by itself once that command ends, shows the row working again until its last answer', async ({
    env
  }) => {
    setUp(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      const command = `sleep ${BACKGROUND_COMMAND_OUTLASTING_MIRROR_PULLS_S}`
      await runIn(page, centerTerm(page), `/bg-carry-on ${command}`)
      const row = wsRows(page, REMOTE_WS_NAME)
      await expect(row).toHaveClass(/\bst-bg-run\b/, { timeout: 60_000 })
      const { tabId } = await boundRemoteSession(page, 'agy')
      await expect
        .poll(() => terminalText(page, tabId), { timeout: 60_000 })
        .toContain(`Carrying on after ${command}`)
      await expect(row).not.toHaveClass(/\bst-bg-run\b/, { timeout: 30_000 })
      await expect(row).toHaveClass(/\bst-working\b/, { timeout: 30_000 })
      await page.waitForTimeout(A_LATER_MIRROR_PULL_HAS_LANDED_MS)
      expect(await row.getAttribute('class')).toMatch(/\bst-working\b/)
      fs.writeFileSync(path.join(machineHome(env), 'fake-agy-carry-on-go'), '')
      await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§13
  test('a command a remote Antigravity session leaves running after its turn shows the row working, and once it has been open past the mark Koloft names it once to the session on the machine to check; it then rests parked with how long it has run, and the Stop on its card ends it', async ({
    env
  }) => {
    env.launchEnv.KOLOFT_ONLY_WAITS_MS = String(SEEN_OPEN_LONGER_THAN_A_MIRROR_PULL_MS)
    const command = `sleep ${BACKGROUND_COMMAND_OUTLASTING_THE_CASE_S}`
    setUp(env)
    const told = (): AgyApiCall[] =>
      machineAgyApiCalls(env).filter((c) =>
        JSON.stringify(c.body).includes('These background commands are still running')
      )
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      const row = wsRows(page, REMOTE_WS_NAME)
      await runIn(page, centerTerm(page), `/bg ${command}`)
      await expect(row).toHaveClass(/\bst-bg-run\b/, { timeout: 60_000 })
      await expect(row).toHaveClass(/\bst-working\b/)
      expect(told()).toHaveLength(0)

      await expect.poll(() => told().length, { timeout: 90_000 }).toBe(1)
      expect(JSON.stringify(told()[0].body)).toContain(` · ${command}`)
      const badge = row.locator('.ws-tab-parked')
      await expect(badge).toHaveText('⏸ 1', { timeout: 60_000 })
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      await badge.click()
      await expect(page.locator('.tbu-pop.parked')).toContainText(`waiting · ${command} · running`)
      await page.keyboard.press('Escape')

      await page.waitForTimeout(
        ONLY_WAITING_CHECKED_EVERY_MS * 2 + A_LATER_MIRROR_PULL_HAS_LANDED_MS
      )
      expect(told()).toHaveLength(1)
      await expect(row).toHaveClass(/\bst-waiting\b/)

      await badge.click()
      await page
        .locator('.tbu-pop.parked')
        .getByRole('button', { name: `Stop ${command}` })
        .click()
      await expect(badge).toHaveCount(0, { timeout: 60_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§12
  test("a file a shell command of a remote Antigravity session made joins that session's written files, read from the machine", async ({
    env
  }) => {
    setUp(env)
    gitInit(remoteDir(env))
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), '/bash printf made > shell-made.txt')
      const made = path.join(fs.realpathSync(remoteDir(env)), 'shell-made.txt')
      await expect
        .poll(
          async () => {
            const all = await page.evaluate(() => window.api.sessions.list())
            const agy = all.find((s) => s.backendId === 'agy' && s.alive)
            return agy?.files?.filter((f) => f.access === 'wrote').map((f) => barePath(f.src))
          },
          { timeout: 60_000 }
        )
        .toEqual([made])
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§29
  test('a command ask declined with 4 in a remote Antigravity tab takes its row off waiting for approval at once, before any next turn', async ({
    env
  }) => {
    setUp(env)
    seedSettings(env, { skipPermissions: false })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'first turn')
      const row = wsRows(page, REMOTE_WS_NAME)
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const { tabId } = await boundRemoteSession(page, 'agy')
      await page.evaluate((t) => window.api.terminal.write(t, '/bash echo declined\r'), tabId)
      await expect(row).toHaveClass(/\bst-approval\b/, { timeout: 60_000 })
      await page.evaluate((t) => window.api.terminal.write(t, '4'), tabId)
      await expect.poll(() => terminalText(page, tabId)).toContain('User declined the tool call')
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§10 AGY§16 AGY§29
  test('several asks a remote Antigravity session opens at once are answered one by one from another session: the row names the one in the box on the screen, whichever hook came last, and a yes runs that one alone; a yes with no code, with the code of one already answered, or with the code of one the owner answered in the terminal meanwhile, runs nothing, while the next stays named and the command the refusal shows answers it; words in place of a yes reach the model as a no; a subagent’s ask is named once the main agent asks nothing; and two commands that are the same each take their own yes', async ({
    env
  }) => {
    setUp(env)
    seedSettings(env, { skipPermissions: false })
    fs.writeFileSync(path.join(machineHome(env), 'fake-agy-version'), OPENS_SEVERAL_ASKS_AT_ONCE)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const senderTab = await aClaudeTabToSendFrom(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'first turn')
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const { tabId, id } = await boundRemoteSession(page, 'agy')
      await asksOpenAtOnceAreEachNamedAndAnswered(
        { page, env, home: machineHome(env), agyTab: tabId, agyId: id, senderTab, overSsh: true },
        remoteDir(env)
      )
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§16 AGY§26
  test('answering no with koloft session answer on a remote Antigravity session that wants to create a file outside its workspace, and then on one that wants to edit a file, tells agy no: neither file is touched, and each turn goes on with the model told', async ({
    env
  }) => {
    setUp(env)
    seedSettings(env, { skipPermissions: false })
    const outside = path.join(remoteDir(env), '..', 'outside-notes.txt')
    const inside = path.join(remoteDir(env), 'README.md')
    const before = fs.existsSync(inside) ? fs.readFileSync(inside, 'utf8') : null
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-b')
      const helperRow = wsRows(page, 'ws-b').first()
      await expect(helperRow).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      const helperTab = (await helperRow.getAttribute('data-tab-id'))!

      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'first turn')
      const row = wsRows(page, REMOTE_WS_NAME)
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const { tabId, id } = await boundRemoteSession(page, 'agy')
      for (const { line, named, file } of [
        {
          line: '/write ../outside-notes.txt',
          named: 'Wants to edit: outside-notes.txt',
          file: '../outside-notes.txt'
        },
        { line: '/edit README.md', named: 'Wants to edit: README.md', file: 'README.md' }
      ]) {
        await page.evaluate(([t, l]) => window.api.terminal.write(t, `${l}\r`), [tabId, line])
        await expect(row).toHaveClass(/\bst-approval\b/, { timeout: 60_000 })
        await expect(row.locator('.ws-tab-act')).toHaveText(named)
        expect(await answerAsItsScreenSays(page, helperTab, id, 'no')).toBe('0')
        await expect
          .poll(() => terminalText(page, tabId), { timeout: 60_000 })
          .toContain(`Denied: ${file}`)
        await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      }
      expect(await terminalText(page, tabId)).not.toContain('Interrupted')
      expect(answersGivenToAgyOnTheMachine(env)).toEqual([{ allow: false }, { allow: false }])
      expect(fs.existsSync(outside)).toBe(false)
      expect(fs.existsSync(inside) ? fs.readFileSync(inside, 'utf8') : null).toBe(before)
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§16 AGY§26 AGY§29
  test('a file outside its workspace a remote Antigravity session asks to read shows the row as wanting to read it; answering no with koloft session answer tells agy no, so it never reads the file while its turn goes on, and answering yes lets the next ask read it, after which the row says it read that file', async ({
    env
  }) => {
    setUp(env)
    seedSettings(env, { skipPermissions: false })
    const word = 'zebra-quilt-41'
    fs.writeFileSync(path.join(remoteDir(env), '..', 'agy-outside.txt'), `${word}\n`)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-b')
      const helperRow = wsRows(page, 'ws-b').first()
      await expect(helperRow).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      const helperTab = (await helperRow.getAttribute('data-tab-id'))!

      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'first turn')
      const row = wsRows(page, REMOTE_WS_NAME)
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const { tabId, id } = await boundRemoteSession(page, 'agy')
      for (const [verdict, allow] of [
        ['no', false],
        ['yes', true]
      ] as const) {
        await page.evaluate(
          (t) => window.api.terminal.write(t, '/read ../agy-outside.txt\r'),
          tabId
        )
        await expect(row).toHaveClass(/\bst-approval\b/, { timeout: 60_000 })
        await expect(row.locator('.ws-tab-act')).toHaveText('Wants to read: agy-outside.txt')
        expect(await answerAsItsScreenSays(page, helperTab, id, verdict)).toBe('0')
        await expect
          .poll(() => terminalText(page, tabId), { timeout: 60_000 })
          .toContain(allow ? 'Read ../agy-outside.txt' : 'Denied: ../agy-outside.txt')
        await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        expect((await terminalText(page, tabId)).includes(word)).toBe(allow)
        if (!allow)
          await expect(row.locator('.ws-tab-act', { hasText: /^Last: Read/ })).toHaveCount(0)
      }
      await expect(row.locator('.ws-tab-act')).toHaveText('Last: Read agy-outside.txt', {
        timeout: 60_000
      })
      expect(await terminalText(page, tabId)).not.toContain('Interrupted')
      expect(answersGivenToAgyOnTheMachine(env)).toEqual([{ allow: false }, { allow: true }])
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§29
  test('Esc in the middle of a turn in a remote Antigravity tab, which ends the turn with no Stop, takes its row off working at once, before any next turn', async ({
    env
  }) => {
    setUp(env)
    fs.writeFileSync(
      path.join(machineHome(env), 'fake-agy-delay'),
      MODEL_CALL_THAT_NEVER_ANSWERS_ON_ITS_OWN_MS
    )
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'a long turn')
      const row = wsRows(page, REMOTE_WS_NAME)
      await expect(row).toHaveClass(/\bst-working\b/, { timeout: 60_000 })
      const { tabId } = await boundRemoteSession(page, 'agy')
      await page.evaluate((t) => window.api.terminal.write(t, '\x1b'), tabId)
      await expect.poll(() => terminalText(page, tabId)).toContain('Interrupted')
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§9
  test("closing the remote tab ends agy's tmux session there; its row stays, cold, and clicking it resumes the same conversation on the machine, whose resuming mask lifts once the tab binds to it, with the file it wrote before listed again as the session's", async ({
    env
  }) => {
    setUp(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'keep remote')
      const row = wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'keep remote' })
      await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })
      await runIn(page, centerTerm(page), '/write remote-notes.txt')
      await expect(row.locator('.ws-tab-act')).toHaveText('Last: Wrote remote-notes.txt', {
        timeout: 60_000
      })
      const { id } = await boundRemoteSession(page, 'agy')
      await sendShortcut(app, 'shortcut:close-tab')
      await expect.poll(() => liveTmuxSessions(env), { timeout: 30_000 }).not.toContain(`k-${id}`)
      await expect(row).toHaveClass(/cold/, { timeout: 30_000 })
      await row.click()
      await expect.poll(() => machineAgyCalls(env).length, { timeout: 90_000 }).toBe(2)
      expect(machineAgyCalls(env)[1].argv).toContain(`--conversation=${id}`)
      expect((await boundRemoteSession(page, 'agy')).id).toBe(id)
      await expect(page.locator('.term-wrap:visible .empty', { hasText: 'Resuming' })).toHaveCount(
        0
      )
      await expect
        .poll(
          () =>
            page.evaluate(
              (conversation) =>
                window.api.sessions.list().then(
                  (all) =>
                    all
                      .find((s) => s.alive && s.nativeSessionId === conversation)
                      ?.files?.filter((f) => f.access === 'wrote')
                      .map((f) => f.label) ?? []
                ),
              id
            ),
          { timeout: 30_000 }
        )
        .toEqual(['remote-notes.txt'])
    } finally {
      await quitAndClose(app)
    }
  })

  test('⌘W on a remote Antigravity tab with ssh down closes the tab and says, naming the session by its title, that it is still running on the machine', async ({
    env
  }) => {
    setUp(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'keep remote')
      const row = wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'keep remote' })
      const { id, tabId } = await boundRemoteSession(page, 'agy')
      await itsFirstTurnHasEndedOnItsRow(page, tabId)
      await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })
      await expect(row.locator('.ws-tab-title')).toHaveText('keep remote')

      breakConnection(env)
      await sendShortcut(app, 'shortcut:close-tab')

      await expect(page.locator('.toast .toast-msg')).toHaveText(
        'Could not stop “keep remote” on devbox: ssh exited with 255. It is still running there.',
        { timeout: 30_000 }
      )
      await expect.poll(() => termIds(page), { timeout: 30_000 }).not.toContain(tabId)
      expect(liveTmuxSessions(env)).toContain(`k-${id}`)
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0004
  test("a remote tab's folder of files to send, with its account file, that a crash left on this Mac is removed at start-up, and one still there at quit is removed at quit, while a live Koloft's tab folder, anything not named like a tab, the machine package and the accounts' own folders stay", async ({
    env
  }) => {
    setUp(env)
    const tabs = path.join(env.userData, 'remote', 'tabs')
    const machinePackage = path.join(env.userData, 'remote', 'pkg', 'kept.txt')
    const accounts = path.join(env.userData, 'agy-homes')
    const ofAKoloftNotRunning = `pty-${LARGEST_PID_NO_PROCESS_GETS.toString(36)}-a-1`
    const ofALiveKoloft = `pty-${process.pid.toString(36)}-b-1`
    const notATab = 'hook-sessions'
    const leaveTabFolder = (tabId: string): void => {
      fs.mkdirSync(path.join(tabs, tabId), { recursive: true })
      fs.writeFileSync(path.join(tabs, tabId, `${tabId}.env`), "KOLOFT_AGY_KEY='made-up-key'\n")
    }
    leaveTabFolder(ofAKoloftNotRunning)
    leaveTabFolder(ofALiveKoloft)
    leaveTabFolder(notATab)
    fs.mkdirSync(path.dirname(machinePackage), { recursive: true })
    fs.writeFileSync(machinePackage, 'kept')
    const accountsBefore = fs.readdirSync(accounts)
    const app = await launchApp(env)
    try {
      await waitBooted(await app.firstWindow())
      expect(fs.readdirSync(tabs).sort()).toEqual([notATab, ofALiveKoloft].sort())
      const pid = await app.evaluate(() => process.pid)
      leaveTabFolder(`pty-${pid.toString(36)}-c-1`)
    } finally {
      await quitAndClose(app)
    }
    expect(fs.readdirSync(tabs).sort()).toEqual([notATab, ofALiveKoloft].sort())
    expect(fs.readFileSync(machinePackage, 'utf8')).toBe('kept')
    expect(fs.readdirSync(accounts)).toEqual(accountsBefore)
  })

  test('an Antigravity agent that dies on the machine keeps its tab: the screen says its exit code, Koloft says it ended unexpectedly with no key pressed, and its row stays saying “exited (code 137)” with the “exited” mark', async ({
    env
  }) => {
    setUp(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'die remote')
      const row = wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'die remote' })
      await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })
      const { tabId } = await boundRemoteSession(page, 'agy')

      killSession(machineAgyCalls(env)[0].pid, env)

      await expect
        .poll(() => terminalText(page, tabId), { timeout: 30_000 })
        .toContain('stopped with exit code 137')
      await expect(
        page.locator('.toast', {
          hasText: 'Antigravity session ended unexpectedly (exit code 137)'
        })
      ).toBeVisible()
      await expect(row.locator('.ws-tab-sub')).toContainText('exited (code 137)')
      await expect
        .poll(() => terminalText(page, tabId))
        .toContain('[Koloft] Antigravity session ended unexpectedly (exit code 137)')
      await expect
        .poll(async () => (await pendingAttention(page)).map((a) => a.kind), { timeout: 60_000 })
        .toContain('exited')
      await expect(row).toHaveCount(1)
    } finally {
      await quitAndClose(app)
    }
  })

  test('/exit typed in a remote Antigravity tab closes the tab, and its row leaves the list', async ({
    env
  }) => {
    setUp(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'keep remote')
      const row = wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'keep remote' })
      await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })

      await runIn(page, centerTerm(page), '/exit')

      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveCount(0, { timeout: 60_000 })
      await expect.poll(() => termIds(page)).toHaveLength(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('a remote Antigravity that dies before its session starts says so with its exit code, and keeps its tab, row and last screen, with no key pressed', async ({
    env
  }) => {
    setUp(env)
    fs.writeFileSync(path.join(machineHome(env), 'fake-agy-exit'), '3')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await expect(page.locator('.toast-msg')).toHaveText(
        'Antigravity closed before the session started (exit code 3)',
        { timeout: 60_000 }
      )
      const row = wsRows(page, REMOTE_WS_NAME)
      await expect(row).toHaveCount(1)
      await expect(row.locator('.ws-tab-sub')).toContainText('exited (code 3)')
      await expect.poll(() => termIds(page)).toHaveLength(1)
      const [tabId] = await termIds(page)
      await expect
        .poll(() => terminalText(page, tabId))
        .toContain('Antigravity fixture startup failure')
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§8
  test('⇧⌘R on a remote Antigravity tab before its first prompt restarts nothing and says there is nothing to restart yet; agy there keeps taking prompts', async ({
    env
  }) => {
    setUp(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)

      await sendShortcut(app, 'shortcut:restart-session')
      await expect(page.locator('.toast-msg')).toHaveText(
        'Nothing to restart yet — this session has no conversation.',
        { timeout: 20_000 }
      )
      expect(machineAgyCalls(env)).toHaveLength(1)

      await runIn(page, centerTerm(page), 'still here')
      const row = wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'still here' })
      await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })
      expect(machineAgyCalls(env)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })

  test('with no Antigravity account usable, restarting a remote Antigravity session says why, keeps agy running in its tmux session on the machine, and starts no other there', async ({
    env
  }) => {
    setUp(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'one turn')
      const row = wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'one turn' })
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const { id } = await boundRemoteSession(page, 'agy')

      await turnOffItsOnlyAccountRestartAndSeeWhy(app, page, 'agy')
      await expect(row).toHaveClass(/\bst-waiting\b/)
      await expect(row).not.toHaveClass(/\bcold\b/)
      expect(liveTmuxSessions(env)).toContain(`k-${id}`)
      expect(machineAgyCalls(env)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })

  test('after Koloft is reopened, the first remote Antigravity session started while no quota can be read runs on the machine in the account added since, not the one that was full when Koloft was last open', async ({
    env
  }) => {
    installAgyWithNoAccount(env)
    installFakeRemote(env)
    installRemoteAgy(env)
    seedRemoteWorkspace(env)
    signInAgyWithGoogle(env, E2E_AGY_ACCOUNT)
    seedSettings(env, { hintsOff: true, accounts: [seededAccount(E2E_AGY_ACCOUNT, 'agy-home')] })
    const usage = writeAgyWeeklyUsage(env, 0)
    const lastOpen = await launchApp(env)
    try {
      const page = await lastOpen.firstWindow()
      await waitBooted(page)
      await expect.poll(() => agyQuotaUsed(page), { timeout: 30_000 }).toBe(1)
    } finally {
      await quitAndClose(lastOpen)
    }

    signInAgyWithGoogle(env, 'roomy')
    seedSettings(env, {
      accounts: [seededAccount(E2E_AGY_ACCOUNT, 'agy-home'), seededAccount('roomy', 'agy-home')]
    })
    fs.writeFileSync(usage, '{"groups":"unread"}')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await expect.poll(() => machineAgyCalls(env).length, { timeout: 90_000 }).toBe(1)
      expect(machineAgyCalls(env)[0].argv[0]).toBe(`--gemini_dir=${accountFolder(env, 'roomy')}`)
    } finally {
      await quitAndClose(app)
    }
  })

  test('an idle remote Antigravity session goes to sleep — its tmux session on the machine is killed while its row and tab stay — and clicking it resumes the same conversation there, where a line typed in the woken tab and a paste still sent to its old tab both reach it', async ({
    env
  }) => {
    setUp(env)
    env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
    env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'before sleep')
      const asleep = await boundRemoteSession(page, 'agy')
      const said = (): string => machineTranscriptOf(env, asleep.id)
      await expect.poll(said, { timeout: 60_000 }).toContain('Answer to: before sleep')
      const row = wsRows(page, REMOTE_WS_NAME).first()
      await expect(row).toHaveAttribute('data-tab-id', asleep.tabId)
      await startSessionIn(page, 'ws-a', { method: 'Claude' })
      const localRow = wsRows(page, 'ws-a').first()
      await expect(localRow).toHaveClass(/st-waiting|st-idle/, { timeout: 30_000 })
      await localRow.click()

      await expect.poll(() => killLines(env, asleep.id), { timeout: 60_000 }).toHaveLength(1)
      await expect
        .poll(() => liveTmuxSessions(env), { timeout: 30_000 })
        .not.toContain(tmuxName(asleep.id))
      await expect(row).toHaveClass(/\bst-idle\b/)
      await expect(row).not.toHaveClass(/\bcold\b/)
      expect(await termIds(page)).toContain(asleep.tabId)
      expect(machineAgyCalls(env)).toHaveLength(1)

      await row.click()
      await expect.poll(() => machineAgyCalls(env).length, { timeout: 90_000 }).toBe(2)
      expect(machineAgyCalls(env)[1].argv).toContain(`--conversation=${asleep.id}`)
      await expect(row).not.toHaveAttribute('data-tab-id', asleep.tabId, { timeout: 30_000 })
      const wokenTab = (await row.getAttribute('data-tab-id')) ?? ''
      await expect
        .poll(() => terminalText(page, wokenTab), { timeout: 90_000 })
        .toContain('Antigravity CLI')
      await expect
        .poll(() => liveTmuxSessions(env), { timeout: 30_000 })
        .toEqual([tmuxName(asleep.id)])

      await page.evaluate((id) => window.api.terminal.write(id, 'after waking\r'), wokenTab)
      await expect.poll(said, { timeout: 60_000 }).toContain('Answer to: after waking')
      await page.evaluate(
        (id) => window.api.terminal.paste(id, 'pasted into the old tab', '\r'),
        asleep.tabId
      )
      await expect.poll(said, { timeout: 60_000 }).toContain('Answer to: pasted into the old tab')
      await expect
        .poll(() => terminalText(page, wokenTab), { timeout: 30_000 })
        .toContain('Answer to: pasted into the old tab')
      await expect.poll(() => termIds(page), { timeout: 30_000 }).not.toContain(asleep.tabId)
      await expect(row).toHaveClass(/\bst-(waiting|idle)\b/)
      await expect(row).toHaveAttribute('data-tab-id', wokenTab)
      expect(machineAgyCalls(env)).toHaveLength(2)
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§8 AGY§9
  test('after /clear in a remote Antigravity tab its tmux session on the machine takes the name of the new conversation, and closing the tab ends that tmux session there; the row stays, cold, and clicking it resumes the new conversation on the machine', async ({
    env
  }) => {
    setUp(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const { row, cleared } = await remoteAgyTabClearedThenPrompted(page, env)

      await closeActiveTab(app, page)
      await expect.poll(() => liveTmuxSessions(env), { timeout: 30_000 }).toEqual([])
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await row.click()
      await expect.poll(() => machineAgyCalls(env).length, { timeout: 90_000 }).toBe(2)
      expect(machineAgyCalls(env)[1].argv).toContain(`--conversation=${cleared.id}`)
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§8 AGY§9
  test('⇧⌘R on a remote Antigravity tab after /clear ends the agy running on the machine and resumes the new conversation there, in a tmux session of the same name', async ({
    env
  }) => {
    setUp(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const { row, cleared } = await remoteAgyTabClearedThenPrompted(page, env)

      await centerTerm(page).click()
      await sendShortcut(app, 'shortcut:restart-session')
      await expect.poll(() => machineAgyCalls(env).length, { timeout: 90_000 }).toBe(2)
      const [first, relaunch] = machineAgyCalls(env)
      expect(relaunch.argv).toContain(`--conversation=${cleared.id}`)
      expect(fs.realpathSync(relaunch.cwd)).toBe(fs.realpathSync(remoteDir(env)))
      await expect.poll(() => processAlive(first.pid), { timeout: 30_000 }).toBe(false)
      await expect
        .poll(() => liveTmuxSessions(env), { timeout: 30_000 })
        .toEqual([`k-${cleared.id}`])
      await agyReady(page)
      await runIn(page, centerTerm(page), 'after restart')
      await expect
        .poll(() => machineTranscriptOf(env, cleared.id), { timeout: 60_000 })
        .toContain('Answer to: after restart')
      expect((await boundRemoteSession(page, 'agy')).id).toBe(cleared.id)
      await expect(row).toHaveCount(1)
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§11
  test('an Antigravity tab on a remote machine keeps running there while Koloft is closed, and the restarted Koloft attaches to it, reads waiting from the turn that already ended, and follows its turns, the cost on its status line included', async ({
    env
  }) => {
    setUp(env)
    let app = await launchApp(env)
    try {
      let page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'survive a restart')
      await expect(
        wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'survive a restart' })
      ).toHaveClass(/st-waiting/, { timeout: 60_000 })
      const { id } = await boundRemoteSession(page, 'agy')
      await quitAndClose(app)
      expect(liveTmuxSessions(env)).toContain(`k-${id}`)

      fs.writeFileSync(
        path.join(machineHome(env), 'fake-agy-delay'),
        TURN_LONGER_THAN_A_MIRROR_PULL_MS
      )
      app = await launchApp(env)
      page = await app.firstWindow()
      await waitBooted(page)
      const row = wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'survive a restart' })
      await expect(row).not.toHaveClass(/cold/, { timeout: 90_000 })
      await expect.poll(async () => (await boundRemoteSession(page, 'agy')).id).toBe(id)
      await expect(row).toHaveClass(/st-waiting/, { timeout: 30_000 })
      expect(machineAgyCalls(env)).toHaveLength(1)
      await agyReady(page)
      await runIn(page, centerTerm(page), 'after the restart')
      await expect(row).toHaveClass(/st-working/, { timeout: 60_000 })
      await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })
      const tabId = await page.locator('.ws .ws-tab.active').first().getAttribute('data-tab-id')
      await agyStatusLineShowsTheSessionCostOnTheNextTurn(
        page,
        tabId!,
        machineHome(env),
        machineAgyCalls(env)[0]
      )
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§16 AGY§29
  test("koloft session send from a session on this Mac reaches a remote Antigravity tab through agy's own API on that machine, not typed into its screen, with the API token an agy new enough takes from its environment read back there", async ({
    env
  }) => {
    setUp(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'first turn')
      await expect(wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'first turn' })).toHaveClass(
        /st-waiting/,
        { timeout: 60_000 }
      )
      const agy = await boundRemoteSession(page, 'agy')
      const [launched] = machineAgyCalls(env)
      expect(launched.env.ANTIGRAVITY_SERVER_CSRF_TOKEN).toBe(true)
      expect(launched.argv.filter((a) => a.startsWith('--csrf_token='))).toEqual([])

      await startSessionIn(page, 'ws-a', { method: 'Claude' })
      let sender = ''
      await expect
        .poll(async () => {
          const all = await page.evaluate(() => window.api.sessions.list())
          sender = all.find((s) => s.backendId === 'claude' && s.alive)?.tabId ?? ''
          return sender
        })
        .not.toBe('')
      await page.evaluate(
        ([tab, line]) => window.api.terminal.write(tab, line + '\r'),
        [sender, `/koloft session send ${agy.id} hello from the mac`]
      )

      await expect
        .poll(async () => (await terminalText(page, sender)).replace(/\s+/g, ''), {
          timeout: 60_000
        })
        .toMatch(/Sentto.+koloftexit=0/)
      const sentThroughTheApi = machineAgyApiCalls(env)
        .filter((c) => c.method === 'SendUserCascadeMessage' && c.authorized)
        .map((c) => JSON.stringify(c.body))
      expect(sentThroughTheApi.join('\n')).toMatch(
        new RegExp(`"cascadeId":"${agy.id}".*hello from the mac`)
      )
      const typedIntoAgy = fs.readFileSync(
        path.join(accountFolder(env), 'antigravity-cli', 'history.jsonl'),
        'utf8'
      )
      expect(typedIntoAgy).toContain('first turn')
      expect(typedIntoAgy).not.toContain('hello from the mac')
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§16 AGY§29
  test('when the owner stops a turn of a remote Antigravity tab with Esc, while it works or waits for an approval, the messages another session sent it meanwhile run on the machine at once with nobody typing: each once, in order, those waiting together in one turn with one reply; stopped again, that turn makes way for the message that came during it, and with none left nothing runs, the stopped turn least of all', async ({
    env
  }) => {
    setUp(env)
    seedSettings(env, { skipPermissions: false })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const senderTab = await aClaudeTabToSendFrom(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'first turn')
      const { tabId, id } = await boundRemoteSession(page, 'agy')
      await expect
        .poll(() => machineTranscriptOf(env, id), { timeout: 60_000 })
        .toContain('Answer to: first turn')
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/\bst-waiting\b/, {
        timeout: 60_000
      })
      await messagesRunAtOnceAfterAnEscAndTheStoppedTurnNeverAgain({
        page,
        env,
        home: machineHome(env),
        agyTab: tabId,
        agyId: id,
        senderTab
      })
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§19
  test('a plan a remote Antigravity session waits on is recorded on its attention mark from the machine; answering yes with koloft session answer tells agy on the machine the plan is approved', async ({
    env
  }) => {
    setUp(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-b')
      const helperRow = wsRows(page, 'ws-b').first()
      await expect(helperRow).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      const helperTab = (await helperRow.getAttribute('data-tab-id'))!

      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), '/plan')
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/\bst-approval\b/, {
        timeout: 60_000
      })
      await expect
        .poll(async () => (await pendingAttention(page)).find((e) => e.planInFull)?.planInFull, {
          timeout: 30_000
        })
        .toContain('1. Do the thing.')
      const { id } = await boundRemoteSession(page, 'agy')
      expect(await answerAsItsScreenSays(page, helperTab, id, 'yes')).toBe('0')
      await expect
        .poll(
          () =>
            machineAgyApiCalls(env)
              .filter((c) => c.method === 'SendUserCascadeMessage')
              .map((c) => JSON.stringify(c.body))
              .join('\n'),
          { timeout: 60_000 }
        )
        .toContain('[Approved] implementation_plan.md')
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§8
  test('an agy conversation started in a plain ssh terminal on the machine while Koloft is open turns Restore session on for the remote workspace with nothing else done, agy’s own setting on the machine that hides what scripts started turns it off until it is on again, and deleting its .db there turns it off for good', async ({
    env
  }) => {
    setUp(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'from a Koloft tab')
      const row = wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'from a Koloft tab' })
      await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })
      await closeActiveTab(app, page)
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      const beats = (): number => heartbeatsAnsweredAsking(env, agyConversationNamesHeartbeat)
      const beatsWhenTheTabClosed = beats()
      await expect.poll(beats, { timeout: 60_000 }).toBeGreaterThan(beatsWhenTheTabClosed)
      expect(await restoreOffered(page, REMOTE_WS_NAME)).toBe(false)

      const deleteItsDb = (id: string): void =>
        fs.unlinkSync(path.join(machineAgyApp(env), 'conversations', `${id}.db`))
      const id = agyConversationMadeInAPlainSshTerminal(env, 'started in a plain ssh terminal')
      await expect.poll(() => restoreOffered(page, REMOTE_WS_NAME), { timeout: 30_000 }).toBe(true)
      machineUserSets(env, { showHeadlessSessions: false })
      const whileHidden = agyConversationMadeInAPlainSshTerminal(
        env,
        'started while they are hidden'
      )
      await expect.poll(() => restoreOffered(page, REMOTE_WS_NAME), { timeout: 30_000 }).toBe(false)
      machineUserSets(env, { showHeadlessSessions: undefined })
      deleteItsDb(whileHidden)
      await expect.poll(() => restoreOffered(page, REMOTE_WS_NAME), { timeout: 30_000 }).toBe(true)
      deleteItsDb(id)
      await expect.poll(() => restoreOffered(page, REMOTE_WS_NAME), { timeout: 30_000 }).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§8
  test("Restore session of a remote workspace turns on and lists the agy conversations already on the machine when no tab has started there yet, so this Koloft version's files are not on it", async ({
    env
  }) => {
    setUp(env)
    agyConversationMadeInAPlainSshTerminal(env, 'made before this Koloft')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(() => restoreOffered(page, REMOTE_WS_NAME), { timeout: 60_000 }).toBe(true)
      await openMenu(page, page.locator('.ws-head', { hasText: REMOTE_WS_NAME }))
      await page.locator('.menu .mi', { hasText: 'Restore session' }).click()
      const history = page.getByRole('dialog', {
        name: `Restore session · ${REMOTE_WS_NAME}`,
        exact: true
      })
      await expect(
        history.getByRole('button').filter({ hasText: 'made before this Koloft' })
      ).toHaveCount(1, { timeout: 30_000 })
      const koloftOnTheMachine = fs.readdirSync(path.join(machineHome(env), '.koloft'))
      expect(koloftOnTheMachine).toContain('node')
      expect(koloftOnTheMachine.filter((name) => name.startsWith('m-'))).toEqual([])
      expect(machineAgyCalls(env)).toEqual([])
    } finally {
      await quitAndClose(app)
    }
  })
})
