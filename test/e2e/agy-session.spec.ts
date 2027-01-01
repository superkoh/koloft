import fs from 'fs'
import path from 'path'
import { execFileSync, spawn, type ChildProcess } from 'child_process'
import { ONLY_WAITING_CHECKED_EVERY_MS } from '../../src/plugins/sessions/main/onlyWaiting'
import {
  ONLY_IN_THE_TERMINAL,
  STARTED_IN_THE_TERMINAL
} from '../../src/plugins/sessions/main/sessionAsks'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import {
  test,
  expect,
  launchApp,
  pendingAttention,
  ownerWatchesTheWindow,
  quitAndClose
} from './helpers/app'
import { answerAsItsScreenSays, howTheButlerAnswers, howToAnswer } from './helpers/answerByCode'
import { koloftInSession, koloftRunIn, typeIn } from './helpers/remoteTab'
import { asksOpenAtOnceAreEachNamedAndAnswered, rowNamesTheAsk } from './helpers/agyAsksAtOnce'
import {
  E2E_AGY_ACCOUNT,
  E2E_AGY_ACCOUNT_KEY,
  UNPACKAGED_BUILD_AGY_SVC,
  addAgyAccount,
  addKeychainEntry,
  agyCalls,
  agySessionCalls as sessionCalls,
  agyTranscriptOf as transcriptOf,
  installAgy,
  installAgyWithNoAccount,
  ownersGemini,
  seededAccount,
  seedSettings,
  signInAgyWithGoogle,
  trustInAgy,
  writeAgyWeeklyUsage,
  type AgyCall,
  type E2EEnv
} from './helpers/env'
import {
  agentRow,
  agyQuotaUsed,
  agyConversationOnceFirstTurnEnded,
  centerTerm,
  chooseBackend,
  dialogPrimary,
  gitCommitAll,
  gitInit,
  koloftSessionCommandFromAClaudeTabReadsAgysScreen,
  newSessionInWith,
  oneStillRunning,
  openMenu,
  openWorktreeSession,
  killSession,
  processAlive,
  readAllCalls,
  readCalls,
  restoreOffered,
  runIn,
  seedWorktreeInterruptedBeforeAnySessionBound,
  sendShortcut,
  ERASED_BY_COMMAND_BACKSPACE,
  KEPT_AFTER_COMMAND_BACKSPACE,
  sendALineErasedByCommandBackspaceThenAnother,
  sendTwoLinesJoinedByShiftEnter,
  startSessionIn,
  showsTheFolderPage,
  switchToRow,
  terminalText,
  termIds,
  TWO_LINE_PROMPT,
  waitBooted,
  waitConductorStarted,
  wsGroup,
  wsRows
} from './helpers/p1'
import {
  aClaudeTabToSendFrom,
  aMessageWaitsForATurnOnlyEscEnds,
  messagesRunAtOnceAfterAnEscAndTheStoppedTurnNeverAgain,
  noneOfItRan,
  type AgyTabWithASender
} from './helpers/agyUnread'
import { startFakeDiscord, type FakeDiscord } from './helpers/fakeDiscord'
import { WORKBENCH, workbenchIcon, workbenchPanel } from './helpers/workbench'

test.setTimeout(120_000)

const FAKE_AGY = path.join(__dirname, 'fixtures', 'fake-agy.js')
const OPEN_PAST_ITS_TURN_MS = 6_000
const TURN_LONG_ENOUGH_TO_SEE_WORKING_MS = '1500'
const MODEL_CALL_THAT_NEVER_ANSWERS_ON_ITS_OWN_MS = '600000'
const COMPACTION_LONGER_THAN_THE_HALF_SECOND_BEFORE_IT_SHOWS_MS = '3000'
const NAMES_THE_CONVERSATION_LATE_ENOUGH_TO_SEE_THE_MASK_MS = '1500'
const OWNER = { id: '555', username: 'letian' }
const CHANNEL = '222'
const CONDUCTOR_STARTS_AND_ANSWERS_MS = 60_000
const AGY_SETUP_SCREEN = { timeout: 20_000 }
const WAITING_TO_IDLE_MS = 1000
const IDLE_TO_SLEEP_MS = 3000
const A_TURN_LONG_ENOUGH_TO_SEE_THE_MARK_GO_MS = '10000'
const THE_FORM_DRAWS_ITS_TRUST_ANSWER_MS = 500
const OUTSIDE_FILE_WORD = 'zebra-quilt-41'
const COMMAND_OUTLASTING_ITS_TURN = 'sleep 6'
const A_CLICK_OF_THE_LEFT_BUTTON = '\x1b[<0;5;21M\x1b[<0;5;21m'
const A_LATE_ROW_UPDATE_HAS_LANDED_MS = 2000
const OPENS_SEVERAL_ASKS_AT_ONCE_AND_ESCAPES_THE_UNSEEN = '1.6.7'
const ONLY_ANTIGRAVITY_ON = {
  sessionMethods: { defaultBackend: 'agy', enabled: { claude: false, codex: false, agy: true } }
}

const accountHome = (env: E2EEnv): string => path.join(env.userData, 'agy-homes', E2E_AGY_ACCOUNT)
const ownersApp = (env: E2EEnv): string => path.join(ownersGemini(env), 'antigravity-cli')

function ownerSetsInAgy(env: E2EEnv, more: object = {}): void {
  fs.mkdirSync(ownersApp(env), { recursive: true })
  fs.writeFileSync(
    path.join(ownersApp(env), 'settings.json'),
    JSON.stringify({
      trustedWorkspaces: [fs.realpathSync(env.workspaces.a)],
      modelProvider: 'gemini',
      ...more
    })
  )
}

function startedInAPlainTerminal(env: E2EEnv, prompt: string): string {
  const printed = execFileSync(
    process.execPath,
    [FAKE_AGY, '-p', prompt, '--output-format', 'json'],
    {
      cwd: env.workspaces.a,
      env: { ...env.launchEnv, PWD: env.workspaces.a, GEMINI_API_KEY: 'fake-gemini-key' }
    }
  ).toString()
  return (JSON.parse(printed) as { conversation_id: string }).conversation_id
}

function agyRows(page: Page, ws = 'ws-a'): Locator {
  return wsRows(page, ws).filter({
    hasNot: page.getByRole('img', { name: 'Claude', exact: true })
  })
}

function fileLines(file: string): Record<string, unknown>[] {
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>)
}

const apiCalls = (env: E2EEnv): Record<string, unknown>[] =>
  fileLines(path.join(env.home, 'fake-agy-api.jsonl'))
const injected = (env: E2EEnv): Record<string, unknown>[] =>
  fileLines(path.join(env.home, 'fake-agy-injected.jsonl'))

async function signInWithGoogleAs(page: Page, env: E2EEnv, name: string): Promise<AgyCall> {
  const home = path.join(env.userData, 'agy-homes', name)
  const before = agyCalls(env).length
  const signIn = (): AgyCall | undefined =>
    agyCalls(env)
      .slice(before)
      .find((c) => c.geminiDir === home)
  await page.getByRole('button', { name: 'Sign in with Google' }).click()
  await page.locator('.acct-add input[type="text"]').fill(name)
  await page.locator('.acct-add').getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect.poll(signIn, { timeout: 30_000 }).toBeTruthy()
  return signIn()!
}

const textWithNoLineEnds = async (page: Page, tabId: string): Promise<string> =>
  (await terminalText(page, tabId)).replaceAll('\n', '')

const keysInTheKeychain = (env: E2EEnv): Record<string, string> =>
  (JSON.parse(fs.readFileSync(env.keychainFile, 'utf8')) as Record<string, Record<string, string>>)[
    UNPACKAGED_BUILD_AGY_SVC
  ] ?? {}

function apiKeyRouteOf(home: string): string | undefined {
  const file = path.join(home, 'antigravity-cli', 'settings.json')
  return fs.existsSync(file)
    ? (JSON.parse(fs.readFileSync(file, 'utf8')) as { modelProvider?: string }).modelProvider
    : undefined
}

async function startAgy(page: Page, env: E2EEnv, ws = 'ws-a'): Promise<AgyCall> {
  const before = sessionCalls(env).length
  await newSessionInWith(page, ws, 'Antigravity')
  await expect.poll(() => sessionCalls(env).length).toBe(before + 1)
  return sessionCalls(env)[before]
}

async function boundAgy(page: Page): Promise<{ tabId: string; id: string }> {
  let found: { tabId: string; id: string } | undefined
  await expect
    .poll(
      async () => {
        const all = await page.evaluate(() => window.api.sessions.list())
        const s = all.find((x) => x.backendId === 'agy' && x.alive && x.nativeSessionId)
        found = s && { tabId: s.tabId, id: s.nativeSessionId! }
        return !!found
      },
      { timeout: 30_000 }
    )
    .toBe(true)
  return found!
}

async function agyConversationOnceItsRowReadsWaitingAfterTheFirstTurn(
  page: Page
): Promise<{ tabId: string; id: string }> {
  const ended = await agyConversationOnceFirstTurnEnded(page)
  await expect(agyRows(page)).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
  return ended
}

async function anAgyTabBesideAClaudeOne(page: Page, env: E2EEnv): Promise<AgyTabWithASender> {
  const senderTab = await aClaudeTabToSendFrom(page)
  await startAgy(page, env)
  await runIn(page, centerTerm(page), 'first turn')
  const { tabId, id } = await agyConversationOnceItsRowReadsWaitingAfterTheFirstTurn(page)
  return { page, env, home: env.home, agyTab: tabId, agyId: id, senderTab }
}

function lockHolders(lock: string): string {
  try {
    return execFileSync('lsof', ['-t', lock]).toString().trim()
  } catch {
    return ''
  }
}

function seedConductor(env: E2EEnv): void {
  seedSettings(env, {
    hintsOff: true,
    assist: { backend: 'claude' },
    discord: {
      userId: OWNER.id,
      userName: OWNER.username,
      channel: { guildId: '111', channelId: CHANNEL, name: 'koloft-all' }
    }
  })
}

async function connected(
  env: E2EEnv,
  fake: FakeDiscord
): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await launchApp(env)
  const page = await app.firstWindow()
  await waitBooted(page)
  await expect.poll(() => fake.identifies).toBe(1)
  await waitConductorStarted(env, CONDUCTOR_STARTS_AND_ANSWERS_MS)
  return { app, page }
}

async function showChanges(page: Page): Promise<void> {
  const panel = workbenchPanel(page)
  if (!(await panel.isVisible())) {
    await workbenchIcon(page).click()
    await expect(panel).toBeVisible({ timeout: 20_000 })
  }
  const pinned = page.locator(WORKBENCH.tabFiles)
  if (!(await pinned.getAttribute('class'))?.split(/\s+/).includes('on')) await pinned.click()
  const changes = page
    .locator(`${WORKBENCH.kindBar} .seg[aria-label="Files view"] button`)
    .filter({ hasText: 'Changes' })
  await expect(changes).toBeVisible({ timeout: 20_000 })
  if ((await changes.getAttribute('aria-pressed')) !== 'true') await changes.click()
}

function shownPaths(page: Page): Promise<string[]> {
  return page
    .locator('.wb-panel .cv-row')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.path ?? ''))
}

async function onlyThisSessionsFiles(page: Page): Promise<void> {
  const menu = page.locator('.wb-bar .fv-menu')
  await page.locator('.wb-bar .seg button', { hasText: 'Filter' }).click()
  await expect(menu).toBeVisible()
  const chip = page.locator(
    '.fv-filters .fv-fgroup[aria-label="Ownership"] .ft-chip[data-chip="session"]'
  )
  await chip.click()
  await expect(chip).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
}

test.describe('Antigravity CLI sessions through the real agent chooser, OSC 7501 status, title script, hooks and local API, with only the CLI faked', () => {
  // AGY§1 AGY§7
  test("an Antigravity session picked from the split button's agent list runs agy on the account's own folder with Koloft's API token in its environment (an agy new enough to take it there), no permission asks (Skip permission prompts is on by default), the first prompt as -i, the per-folder sign-in switch, the Gemini key, the Workbench browser's address and the account's name for the status line, no Apple_Terminal name (so agy frames its redraws and sends links), the account named above agy's screen; the tab binds to agy's conversation, its row takes the title Assist made, and its light goes working then done, leaving the hollow ring of a finished turn nobody saw, which the bell does not count", async ({
    env
  }) => {
    const PROMPT = 'Tidy the agy readme'
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true, assist: { backend: 'claude' } })
    fs.writeFileSync(
      path.join(env.home, 'fake-claude-assist-reply'),
      JSON.stringify({ workspace: 1, worktree: 'main', title: 'Agy readme', why: 'ws-a.' })
    )
    fs.writeFileSync(path.join(env.home, 'fake-agy-delay'), TURN_LONG_ENOUGH_TO_SEE_WORKING_MS)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await sendShortcut(app, 'shortcut:command-palette')
      const palette = page.locator('.modal.palette')
      const askBox = palette.getByRole('textbox', { name: 'Ask or jump' })
      await expect(askBox).toBeFocused()
      await askBox.fill(PROMPT)
      await palette.getByRole('button', { name: 'Pick an agent' }).click()
      await agentRow(page, 'Antigravity').click()

      await expect.poll(() => sessionCalls(env).length, { timeout: 40_000 }).toBe(1)
      const [call] = sessionCalls(env)
      expect(fs.realpathSync(call.cwd)).toBe(env.workspaces.a)
      expect(call.argv[0]).toBe(`--gemini_dir=${accountHome(env)}`)
      expect(call.env.ANTIGRAVITY_SERVER_CSRF_TOKEN).toBe(true)
      expect(call.argv.slice(1)).toEqual(['--dangerously-skip-permissions', '-i', PROMPT])
      expect(call.env.WSL_INTEROP).toBe('koloft')
      expect(call.env.GEMINI_API_KEY).toBe(true)
      expect(call.env.KOLOFT_BROWSER_CDP).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/cdp\/[0-9a-f]{32}$/)
      expect(call.env.ANT_ACCOUNT).toBe(E2E_AGY_ACCOUNT)
      expect(call.env).not.toHaveProperty('TERM_PROGRAM')
      expect(readAllCalls(env)).toHaveLength(0)
      await expect(page.locator('.term-wrap:visible .xterm')).toContainText(
        `koloft: → ${E2E_AGY_ACCOUNT}`
      )

      const row = agyRows(page)
      await expect(row).toHaveClass(/st-working/, { timeout: 30_000 })
      await expect(row).toHaveClass(/st-waiting/, { timeout: 30_000 })
      await expect(row).toContainText('Agy readme', { timeout: 30_000 })
      await expect(row.locator('.ws-tab-unread.just-done')).toHaveCount(1)
      await expect(page.locator('.aux-ico.waiting-bell')).toHaveCount(0)
      const { id } = await boundAgy(page)
      expect(transcriptOf(env, id)).toContain(`Answer to: ${PROMPT}`)
    } finally {
      await quitAndClose(app)
    }
  })

  test("answering No, exit to agy's trust question before it ever started a conversation puts you back on the folder page", async ({
    env
  }) => {
    installAgy(env)
    seedSettings(env, { hintsOff: true, assist: { backend: 'claude' } })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startAgy(page, env)
      await expect(centerTerm(page)).toContainText('Do you trust the contents of this project?', {
        timeout: 30_000
      })
      await centerTerm(page).click()
      await page.keyboard.press('2')

      await expect(agyRows(page)).toHaveCount(0, { timeout: 30_000 })
      await showsTheFolderPage(page, 'ws-a')
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§4 AGY§11 AGY§12 AGY§31
  test("the account's folder links the owner's ~/.gemini conversations, brain, annotations, presence, summaries and config files, names the owner's own ~/.gemini/config/skills in its skills.json and lets agy read it with no ask, holds Koloft's koloft hook entry and title command, and Koloft's guide and the reply-language reminder quoting the prompt reach the model", async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    const ownersSkills = path.join(ownersGemini(env), 'config', 'skills')
    fs.mkdirSync(path.join(ownersSkills, 'mine'), { recursive: true })
    fs.writeFileSync(path.join(ownersSkills, 'mine', 'SKILL.md'), '---\nname: mine\n---\n')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startAgy(page, env)
      await runIn(page, centerTerm(page), 'first words here')
      await expect(agyRows(page)).toContainText('first words here', { timeout: 30_000 })
      await expect(agyRows(page)).toHaveClass(/st-waiting/)
      await runIn(page, centerTerm(page), 'second words here')
      await expect
        .poll(() => injected(env).filter((r) => r.event === 'request').length, { timeout: 30_000 })
        .toBe(2)

      const home = accountHome(env)
      for (const shared of [
        'antigravity-cli/conversations',
        'antigravity-cli/brain',
        'antigravity-cli/annotations',
        'antigravity-cli/presence',
        'antigravity-cli/conversation_summaries.db',
        'config/projects',
        'config/GEMINI.md',
        'config/config.json',
        'GEMINI.md'
      ]) {
        const own = path.join(home, shared)
        expect(fs.lstatSync(own).isSymbolicLink(), shared).toBe(true)
        expect(fs.readlinkSync(own), shared).toBe(path.join(ownersGemini(env), shared))
      }
      const hooks = JSON.parse(
        fs.readFileSync(path.join(home, 'config', 'hooks.json'), 'utf8')
      ) as Record<string, Record<string, unknown>>
      expect(Object.keys(hooks.koloft).sort()).toEqual([
        'PostToolUse',
        'PreInvocation',
        'PreToolUse',
        'SessionStart',
        'Stop'
      ])
      expect(JSON.stringify(hooks.koloft.SessionStart)).toContain('koloft-agy-hook')
      const settings = JSON.parse(
        fs.readFileSync(path.join(home, 'antigravity-cli', 'settings.json'), 'utf8')
      ) as {
        title: { command: string }
        modelProvider: string
        trustedWorkspaces: string[]
        permissions: { allow: string[] }
      }
      expect(settings.title.command).toContain('koloft-agy-title')
      expect(settings.modelProvider).toBe('gemini')
      expect(settings.trustedWorkspaces).toContain(env.workspaces.a)
      const realOwnersSkills = fs.realpathSync(ownersSkills)
      expect(JSON.parse(fs.readFileSync(path.join(home, 'config', 'skills.json'), 'utf8'))).toEqual(
        { entries: [{ path: realOwnersSkills }] }
      )
      expect(settings.permissions.allow).toContain(`read_file(${realOwnersSkills})`)

      const starts = injected(env).filter((r) => r.event === 'SessionStart')
      expect(starts).toHaveLength(1)
      expect(String(starts[0].systemMessage)).toContain('koloft help')
      const reminders = injected(env)
        .filter((r) => r.event === 'request')
        .flatMap((r) => r.ephemeralMessages as string[])
      expect(reminders.some((m) => m.includes('second words here'))).toBe(true)
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§9
  test('/clear keeps the tab and moves it to the new conversation; the cleared one leaves the list for Restore session, which resumes it with --conversation', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const first = await startAgy(page, env)
      await runIn(page, centerTerm(page), 'first topic')
      await expect(agyRows(page).filter({ hasText: 'first topic' })).toHaveClass(/st-waiting/, {
        timeout: 30_000
      })
      const old = await boundAgy(page)
      await runIn(page, centerTerm(page), '/clear')
      await runIn(page, centerTerm(page), 'second topic')
      await expect(agyRows(page).filter({ hasText: 'second topic' })).toHaveClass(/st-waiting/, {
        timeout: 30_000
      })
      await expect(agyRows(page)).toHaveCount(1)
      const now = await boundAgy(page)
      expect(now.tabId).toBe(old.tabId)
      expect(now.id).not.toBe(old.id)
      expect(sessionCalls(env)).toHaveLength(1)
      expect(sessionCalls(env)[0].pid).toBe(first.pid)

      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi', { hasText: 'Restore session' }).click()
      const history = page.getByRole('dialog', { name: 'Restore session · ws-a', exact: true })
      await history.getByRole('button').filter({ hasText: 'first topic' }).click()
      await expect.poll(() => sessionCalls(env).length).toBe(2)
      expect(sessionCalls(env)[1].argv.slice(1)).toEqual([
        '--dangerously-skip-permissions',
        `--conversation=${old.id}`
      ])
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§14 AGY§16
  test('a file agy asks to write shows the row waiting for approval; the butler answering yes with koloft session answer allows it through the local API, the file is written, and the Changes list shows it as this session’s', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    gitInit(env.workspaces.a)
    gitCommitAll(env.workspaces.a)
    seedConductor(env)
    seedSettings(env, { skipPermissions: false })
    const fake = await startFakeDiscord(env)
    const { app, page } = await connected(env, fake)
    try {
      await startAgy(page, env)
      await runIn(page, centerTerm(page), 'warm up')
      const { tabId, id } = await agyConversationOnceFirstTurnEnded(page)
      await page.evaluate((t) => window.api.terminal.write(t, '/write agy-notes.txt\r'), tabId)
      const target = path.join(env.workspaces.a, 'agy-notes.txt')
      await expect(agyRows(page)).toHaveClass(/\bst-approval\b/, {
        timeout: CONDUCTOR_STARTS_AND_ANSWERS_MS
      })
      await expect(agyRows(page).locator('.ws-tab-act')).toHaveText('Wants to edit: agy-notes.txt')
      expect(fs.existsSync(target)).toBe(false)

      fake.say(OWNER, `/koloft ${await howTheButlerAnswers(page, id)} yes`)
      await expect
        .poll(() => (fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''), {
          timeout: CONDUCTOR_STARTS_AND_ANSWERS_MS
        })
        .toBe('written by fake agy\n')
      const answered = apiCalls(env).filter((c) => c.method === 'HandleCascadeUserInteraction')
      expect(answered).toEqual([
        expect.objectContaining({
          authorized: true,
          body: expect.objectContaining({
            cascadeId: id,
            interaction: expect.objectContaining({ permission: { allow: true } })
          })
        })
      ])
      await expect(agyRows(page)).toHaveClass(/st-waiting/, { timeout: 30_000 })
      await expect(agyRows(page).locator('.ws-tab-act')).toHaveText('Last: Wrote agy-notes.txt')

      await agyRows(page).click()
      await showChanges(page)
      await expect.poll(() => shownPaths(page), { timeout: 30_000 }).toContain('agy-notes.txt')
      await onlyThisSessionsFiles(page)
      await expect.poll(() => shownPaths(page), { timeout: 30_000 }).toEqual(['agy-notes.txt'])
    } finally {
      await quitAndClose(app)
      await fake.close()
    }
  })

  // AGY§26
  test('a file outside its workspace agy asks to read shows the row as wanting to read it; answering no with koloft session answer declines it through the local API, so agy never reads it and the row leaves waiting for approval, and answering yes lets the next ask read it, after which the row says it read that file', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true, skipPermissions: false })
    const outside = path.join(env.workspaces.a, '..', 'agy-outside.txt')
    fs.writeFileSync(outside, `${OUTSIDE_FILE_WORD}\n`)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-b')
      const helperRow = wsRows(page, 'ws-b').first()
      await expect(helperRow).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      const helperTab = (await helperRow.getAttribute('data-tab-id'))!

      await startAgy(page, env)
      await runIn(page, centerTerm(page), 'first turn')
      const { tabId, id } = await agyConversationOnceFirstTurnEnded(page)
      const row = agyRows(page)
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      await expect
        .poll(() => apiCalls(env).some((c) => c.method === 'StreamAgentStateUpdates'), {
          timeout: 30_000
        })
        .toBe(true)
      const answers = (): unknown[] =>
        apiCalls(env)
          .filter((c) => c.method === 'HandleCascadeUserInteraction')
          .map((c) => (c.body as { interaction?: unknown }).interaction)

      for (const [verdict, allow] of [
        ['no', false],
        ['yes', true]
      ] as const) {
        await page.evaluate(
          (t) => window.api.terminal.write(t, '/read ../agy-outside.txt\r'),
          tabId
        )
        await expect(row).toHaveClass(/\bst-approval\b/, { timeout: 30_000 })
        await expect(row.locator('.ws-tab-act')).toHaveText('Wants to read: agy-outside.txt')
        expect(await answerAsItsScreenSays(page, helperTab, id, verdict)).toBe('0')
        await expect
          .poll(answers)
          .toContainEqual(expect.objectContaining({ permission: { allow } }))
        await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
        await expect
          .poll(() => terminalText(page, tabId))
          .toContain(allow ? 'Read ../agy-outside.txt' : 'Denied: ../agy-outside.txt')
        expect((await terminalText(page, tabId)).includes(OUTSIDE_FILE_WORD)).toBe(allow)
        if (!allow)
          await expect(row.locator('.ws-tab-act', { hasText: /^Last: Read/ })).toHaveCount(0)
      }
      await expect(row.locator('.ws-tab-act')).toHaveText('Last: Read agy-outside.txt', {
        timeout: 30_000
      })
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§14 AGY§43
  test('a question the owner clicked into with the mouse in an Antigravity tab is left to them: koloft session answer says so and picks nothing, and their own key still answers it', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true, skipPermissions: false })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-b')
      const helperTab = (await wsRows(page, 'ws-b').first().getAttribute('data-tab-id'))!

      await startAgy(page, env)
      await runIn(page, centerTerm(page), 'first turn')
      const { tabId, id } = await agyConversationOnceFirstTurnEnded(page)
      const type = (keys: string): Promise<void> =>
        page.evaluate(([t, k]) => window.api.terminal.write(t, k), [tabId, keys])
      await type('/ask Which colour?|Red|Green\r')
      await expect(agyRows(page)).toHaveClass(/\bst-approval\b/, { timeout: 30_000 })
      await expect(agyRows(page).locator('.ws-tab-act')).toHaveText('Asks: Which colour?')

      await type(A_CLICK_OF_THE_LEFT_BUTTON)
      await answerAsItsScreenSays(page, helperTab, id, 'Red')
      expect((await terminalText(page, helperTab)).replace(/\s+/g, '')).toContain(
        STARTED_IN_THE_TERMINAL.replace(/\s+/g, '')
      )
      await type('2')
      await expect.poll(() => terminalText(page, tabId)).toContain('Picked: Green')
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§10 AGY§16
  test('several asks agy opens at once are answered one by one from another session: the row names the one in the box on the screen, whichever hook came last, and a yes runs that one alone; a yes with no code, with the code of one already answered, or with the code of one the owner answered in the terminal meanwhile, runs nothing, while the next stays named and the command the refusal shows answers it; words in place of a yes reach the model as a no; a subagent’s ask is named once the main agent asks nothing; and two commands that are the same each take their own yes', async ({
    env
  }) => {
    fs.writeFileSync(
      path.join(env.home, 'fake-agy-version'),
      OPENS_SEVERAL_ASKS_AT_ONCE_AND_ESCAPES_THE_UNSEEN
    )
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true, skipPermissions: false })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await asksOpenAtOnceAreEachNamedAndAnswered(
        await anAgyTabBesideAClaudeOne(page, env),
        env.workspaces.a
      )
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§14 AGY§16
  test('while agy’s local API takes no answer, koloft session answer presses no key in its place: it says nothing was answered and to answer in the terminal, nothing runs and no file is touched, and each ask to write, edit, run or pick stays open and named until the owner answers it there', async ({
    env
  }) => {
    fs.writeFileSync(path.join(env.home, 'fake-agy-api-answers-fail'), '')
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true, skipPermissions: false })
    const outside = path.join(env.workspaces.a, '..', 'agy-outside-new.txt')
    const edited = path.join(env.workspaces.a, 'agy-edit-me.txt')
    const ran = path.join(env.workspaces.a, 'agy-ran.txt')
    fs.writeFileSync(edited, 'kept as it was\n')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-b')
      const helperRow = wsRows(page, 'ws-b').first()
      await expect(helperRow).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      const helperTab = (await helperRow.getAttribute('data-tab-id'))!

      await startAgy(page, env)
      await runIn(page, centerTerm(page), 'first turn')
      const { tabId, id } = await agyConversationOnceFirstTurnEnded(page)
      const row = agyRows(page)
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      const nothingDone = (): void => {
        expect(fs.existsSync(outside)).toBe(false)
        expect(fs.readFileSync(edited, 'utf8')).toBe('kept as it was\n')
        expect(fs.existsSync(ran)).toBe(false)
      }

      for (const { line, named, reply, ownersKey, ends } of [
        {
          line: '/write ../agy-outside-new.txt',
          named: 'Wants to edit: agy-outside-new.txt',
          reply: 'yes',
          ownersKey: '3',
          ends: 'User declined the tool call'
        },
        {
          line: '/edit agy-edit-me.txt',
          named: 'Wants to edit: agy-edit-me.txt',
          reply: 'yes',
          ownersKey: '2',
          ends: 'User declined the tool call'
        },
        {
          line: '/bash touch agy-ran.txt',
          named: 'Wants to run: touch agy-ran.txt',
          reply: 'yes',
          ownersKey: '4',
          ends: 'User declined the tool call'
        },
        {
          line: '/ask Which colour?|Red|Green',
          named: 'Asks: Which colour?',
          reply: 'Red',
          ownersKey: '2',
          ends: 'Picked: Green'
        }
      ]) {
        const tab = { page, agyTab: tabId, agyId: id, senderTab: helperTab }
        const before = (await terminalText(page, tabId)).length
        const since = async (): Promise<string> => (await terminalText(page, tabId)).slice(before)
        await typeIn(page, tabId, `${line}\r`)
        await rowNamesTheAsk(tab, named)
        const how = await howToAnswer(page, helperTab, id)
        const { exit, said } = await koloftRunIn(page, helperTab, `${how} ${reply}`)
        expect(exit).toBe('1')
        expect(said).toContain(ONLY_IN_THE_TERMINAL.replace(/\s+/g, ''))
        await page.waitForTimeout(A_LATE_ROW_UPDATE_HAS_LANDED_MS)
        await rowNamesTheAsk(tab, named)
        nothingDone()
        expect(await since()).not.toMatch(/Interrupted|Picked|Denied|Wrote|Edited|Ran:/)
        await typeIn(page, tabId, ownersKey)
        await expect.poll(since).toContain(ends)
        await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
        nothingDone()
      }
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§10
  test('Esc on a command ask in an Antigravity tab takes its row off waiting for approval at once, and Esc in the middle of a turn, which ends it with no done and no Stop, takes it off working at once', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true, skipPermissions: false })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startAgy(page, env)
      await runIn(page, centerTerm(page), 'first turn')
      const { tabId } = await agyConversationOnceFirstTurnEnded(page)
      const row = agyRows(page)
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      const type = (keys: string): Promise<void> =>
        page.evaluate(([t, k]) => window.api.terminal.write(t, k), [tabId, keys])
      const interruptions = async (): Promise<number> =>
        (await terminalText(page, tabId)).split('Interrupted · What should Antigravity').length - 1

      await type('/bash echo declined\r')
      await expect(row).toHaveClass(/\bst-approval\b/, { timeout: 30_000 })
      await type('\x1b')
      await expect.poll(interruptions).toBe(1)
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })

      fs.writeFileSync(
        path.join(env.home, 'fake-agy-delay'),
        MODEL_CALL_THAT_NEVER_ANSWERS_ON_ITS_OWN_MS
      )
      await type('a long turn\r')
      await expect(row).toHaveClass(/\bst-working\b/, { timeout: 30_000 })
      await type('\x1b')
      await expect.poll(interruptions).toBe(2)
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§16
  test('when the owner stops an Antigravity turn with Esc, while it works or waits for an approval, the messages another session sent it meanwhile run at once with nobody typing: each once, in order, those waiting together in one turn with one reply; stopped again, that turn makes way for the message that came during it, and with none left nothing runs, the stopped turn least of all', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true, skipPermissions: false })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await messagesRunAtOnceAfterAnEscAndTheStoppedTurnNeverAgain(
        await anAgyTabBesideAClaudeOne(page, env)
      )
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§16
  for (const { ended, end } of [
    {
      ended: 'closed with ⌘W',
      end: async (app: ElectronApplication, { page }: AgyTabWithASender) => {
        await sendShortcut(app, 'shortcut:close-tab')
        await page
          .locator('.lifecycle-modal')
          .getByRole('button', { name: 'Close', exact: true })
          .click()
      }
    },
    {
      ended: 'stopped with koloft session stop',
      end: async (_app: ElectronApplication, { page, senderTab, agyId }: AgyTabWithASender) =>
        expect(await koloftInSession(page, senderTab, `session stop ${agyId}`)).toBe('0')
    }
  ])
    test(`an Antigravity tab ${ended} in the middle of a turn, with a message waiting for that turn, starts nothing on its way out`, async ({
      env
    }) => {
      installAgy(env)
      trustInAgy(env, env.workspaces.a)
      seedSettings(env, { hintsOff: true })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const tab = await anAgyTabBesideAClaudeOne(page, env)
        const [{ pid }] = sessionCalls(env)
        await aMessageWaitsForATurnOnlyEscEnds(tab)
        await end(app, tab)
        await expect.poll(() => processAlive(pid), { timeout: 30_000 }).toBe(false)
        await expect(agyRows(page)).toHaveClass(/\bcold\b/, { timeout: 30_000 })
        noneOfItRan(tab)
      } finally {
        await quitAndClose(app)
      }
    })

  // AGY§16
  test('a session that agy starts with koloft session new naming a model no account has starts nothing, and the refusal says to tell the owner, not to pick another; one started with --name and no model keeps that name as its row title, and Koloft renames the conversation in agy to it through agy’s local API; it reports back with koloft session send: the message reaches agy through its local API, marked with who sent it, and agy answers it', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startAgy(page, env)
      await runIn(page, centerTerm(page), 'plan the work')
      const parent = await agyConversationOnceFirstTurnEnded(page)
      const kidRow = wsGroup(page, 'ws-a').locator(
        `.ws-tab[data-tab-id="${parent.tabId}"] + .ws-subtabs > .ws-tab`
      )
      const parentScreen = async (): Promise<string> =>
        (await terminalText(page, parent.tabId)).replace(/\s+/g, '')
      const agySessionsBefore = sessionCalls(env).length

      await page.evaluate(
        (t) =>
          window.api.terminal.write(
            t,
            '/koloft session new --model carbon --name kid-agy -- report back when done\r'
          ),
        parent.tabId
      )
      await expect.poll(parentScreen, { timeout: 30_000 }).toMatch(/koloftexit=[1-9]/)
      expect(await parentScreen()).toContain(
        'Donotpickanother--modelor--effortyourself:stopandtelltheowner'
      )
      await expect(kidRow).toHaveCount(0)
      expect(sessionCalls(env)).toHaveLength(agySessionsBefore)

      await page.evaluate(
        (t) =>
          window.api.terminal.write(
            t,
            '!koloft session new --name kid-agy -- report back when done\r'
          ),
        parent.tabId
      )
      await expect(kidRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const kidTab = (await kidRow.getAttribute('data-tab-id'))!
      const renames = (): unknown[] =>
        apiCalls(env)
          .filter((c) => c.method === 'UpdateConversationAnnotations')
          .map((c) => c.body)
      await expect
        .poll(renames, { timeout: 30_000 })
        .toContainEqual(expect.objectContaining({ annotations: { title: 'kid-agy' } }))
      await expect(kidRow.locator('.ws-tab-title', { hasText: /^kid-agy$/ })).toHaveCount(1)
      await page.evaluate(
        ([tab, line]) => window.api.terminal.write(tab, line + '\r'),
        [kidTab, `!koloft session send ${parent.id} all done`]
      )

      const sent = (): string[] =>
        apiCalls(env)
          .filter((c) => c.method === 'SendUserCascadeMessage')
          .map((c) => JSON.stringify(c.body))
      await expect
        .poll(() => sent().join('\n'), { timeout: 60_000 })
        .toMatch(/\(From the session \\".+\\", id \S+:\) all done/)
      await expect
        .poll(() => transcriptOf(env, parent.id), { timeout: 30_000 })
        .toMatch(/Answer to: \(From the session .+all done/)
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§23
  test('koloft session command from another session hands back the card agy drew for /help, read off its screen soon after the Enter; a command agy does not know comes back as agy’s own refusal, never reaches the model, and leaves agy’s box empty for the next prompt', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startAgy(page, env)
      await runIn(page, centerTerm(page), 'first turn')
      const agy = await agyConversationOnceFirstTurnEnded(page)
      await koloftSessionCommandFromAClaudeTabReadsAgysScreen(page, env, agy, () =>
        transcriptOf(env, agy.id)
      )
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§12 AGY§13 AGY§17
  test('a command or subagent agy leaves running in the background shows the working lamp with ↻, named by its command line or subagent role, until it ends; /compact shows the row working while agy compacts and ends done, not working', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    fs.writeFileSync(
      path.join(env.home, 'fake-agy-compact-ms'),
      COMPACTION_LONGER_THAN_THE_HALF_SECOND_BEFORE_IT_SHOWS_MS
    )
    fs.writeFileSync(path.join(env.home, 'fake-agy-subagent-ms'), '5000')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startAgy(page, env)
      const row = agyRows(page)
      await runIn(page, centerTerm(page), '/bg sleep 6')
      await expect(row).toHaveClass(/\bst-bg-run\b/, { timeout: 30_000 })
      await expect(row).toHaveClass(/st-working/)
      await oneStillRunning(row).click()
      await expect(page.locator('.tbu-pop.parked')).toContainText('command · sleep 6 · working')
      await page.keyboard.press('Escape')
      await expect(row).not.toHaveClass(/\bst-bg-run\b/, { timeout: 20_000 })
      await expect(row).toHaveClass(/st-waiting/, { timeout: 20_000 })

      await runIn(page, centerTerm(page), '/bg sleep 600')
      await expect(row).toHaveClass(/\bst-bg-run\b/, { timeout: 30_000 })
      await oneStillRunning(row).click()
      await page.locator('.tbu-pop.parked').getByRole('button', { name: 'Stop sleep 600' }).click()
      await expect(row).not.toHaveClass(/\bst-bg-run\b/, { timeout: 10_000 })
      await expect(row).toHaveClass(/st-waiting/, { timeout: 20_000 })
      expect(apiCalls(env).filter((c) => c.method === 'CancelCascadeSteps')).toHaveLength(1)

      await runIn(page, centerTerm(page), '/subagent Check auth flow')
      await expect(row).toHaveClass(/\bst-bg-run\b/, { timeout: 30_000 })
      await expect(row).toHaveClass(/st-working/)
      await oneStillRunning(row).click()
      await expect(page.locator('.tbu-pop.parked')).toContainText(
        'agent · Check auth flow · working'
      )
      await page.keyboard.press('Escape')
      await expect(row).not.toHaveClass(/\bst-bg-run\b/, { timeout: 20_000 })
      await expect(row).toHaveClass(/st-waiting/, { timeout: 20_000 })

      await runIn(page, centerTerm(page), '/compact')
      await expect(row).toHaveClass(/st-working/)
      await expect(row).toHaveClass(/st-waiting/, { timeout: 20_000 })
      const { id } = await boundAgy(page)
      expect(transcriptOf(env, id)).toContain('Resuming from a compaction')
      expect(apiCalls(env).some((c) => c.method === 'StreamAgentStateUpdates')).toBe(true)
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§13
  test('a command agy leaves running past the mark after its turn holds the row working until Koloft names it once to the session to check; what the session keeps rests parked, the dot resting, with how long it has run, and the Stop on its card ends it', async ({
    env
  }) => {
    test.setTimeout(150_000)
    env.launchEnv.KOLOFT_ONLY_WAITS_MS = String(OPEN_PAST_ITS_TURN_MS)
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    const told = (): Record<string, unknown>[] =>
      apiCalls(env).filter((c) =>
        JSON.stringify(c.body).includes('These background commands are still running')
      )
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startAgy(page, env)
      const row = agyRows(page)
      await runIn(page, centerTerm(page), '/bg sleep 120')
      await expect(row).toHaveClass(/\bst-bg-run\b/, { timeout: 30_000 })
      await expect(row).toHaveClass(/st-working/)
      expect(told()).toHaveLength(0)

      await expect.poll(() => told().length, { timeout: 60_000 }).toBe(1)
      expect(JSON.stringify(told()[0].body)).toContain(' · sleep 120')
      const badge = row.locator('.ws-tab-parked')
      await expect(badge).toHaveText('⏸ 1', { timeout: 20_000 })
      await expect(row).toHaveClass(/st-waiting/, { timeout: 20_000 })
      await badge.click()
      await expect(page.locator('.tbu-pop.parked')).toContainText('waiting · sleep 120 · running')
      await page.keyboard.press('Escape')

      await page.waitForTimeout(ONLY_WAITING_CHECKED_EVERY_MS * 2)
      expect(told()).toHaveLength(1)
      await expect(row).toHaveClass(/st-waiting/)

      await badge.click()
      await page.locator('.tbu-pop.parked').getByRole('button', { name: 'Stop sleep 120' }).click()
      await expect(badge).toHaveCount(0, { timeout: 10_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§10 AGY§16
  test('agy answering while a command it started still runs in the background, then carrying on by itself once that command ends with no status frame of its own, shows the row working again until its last answer', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startAgy(page, env)
      const row = agyRows(page)
      await runIn(page, centerTerm(page), `/bg-carry-on ${COMMAND_OUTLASTING_ITS_TURN}`)
      await expect(row).toHaveClass(/\bst-bg-run\b/, { timeout: 30_000 })
      const { tabId } = await boundAgy(page)
      await expect
        .poll(() => terminalText(page, tabId), { timeout: 30_000 })
        .toContain(`Carrying on after ${COMMAND_OUTLASTING_ITS_TURN}`)
      await expect(row).not.toHaveClass(/\bst-bg-run\b/)
      await expect(row).toHaveClass(/\bst-working\b/)
      await page.waitForTimeout(A_LATE_ROW_UPDATE_HAS_LANDED_MS)
      expect(await row.getAttribute('class')).toMatch(/\bst-working\b/)
      fs.writeFileSync(path.join(env.home, 'fake-agy-carry-on-go'), '')
      await expect(row).toHaveClass(/st-waiting/, { timeout: 20_000 })
      await expect
        .poll(() => terminalText(page, tabId))
        .toContain(`Carried on after ${COMMAND_OUTLASTING_ITS_TURN}`)
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§9 AGY§24
  test('a conversation another agy process holds is refused on resume, with the reason that it is open in another agy window', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    let other: ChildProcess | undefined
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const first = await startAgy(page, env)
      await runIn(page, centerTerm(page), 'held elsewhere')
      const { id } = await agyConversationOnceItsRowReadsWaitingAfterTheFirstTurn(page)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect.poll(() => processAlive(first.pid)).toBe(false)
      await expect(agyRows(page)).toHaveClass(/cold/)

      other = spawn(
        process.execPath,
        [FAKE_AGY, `--gemini_dir=${accountHome(env)}`, `--conversation=${id}`],
        {
          cwd: env.workspaces.a,
          env: { ...env.launchEnv, PWD: env.workspaces.a, GEMINI_API_KEY: 'fake-gemini-key' },
          stdio: ['pipe', 'ignore', 'ignore']
        }
      )
      const lock = path.join(ownersApp(env), 'presence', `${id}.lock`)
      await expect.poll(() => lockHolders(lock), { timeout: 20_000 }).toBe(String(other.pid))

      await agyRows(page).click()
      await expect(page.getByText(/open in another agy window/)).toBeVisible({ timeout: 20_000 })
      expect(sessionCalls(env).filter((c) => c.pid !== other!.pid)).toHaveLength(1)
    } finally {
      other?.kill('SIGTERM')
      await quitAndClose(app)
    }
  })

  // AGY§5
  test('closing the tab ends agy; its row stays, cold, and clicking it brings the same conversation back — in a folder agy no longer trusts too, masked as resuming only until agy names the conversation, which it does with the trust question still up, so the mask lifts over the question and yes carries on', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const first = await startAgy(page, env)
      await runIn(page, centerTerm(page), 'keep me')
      await expect(agyRows(page)).toContainText('keep me', { timeout: 30_000 })
      const { id } = await agyConversationOnceItsRowReadsWaitingAfterTheFirstTurn(page)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect.poll(() => processAlive(first.pid)).toBe(false)
      await expect(agyRows(page)).toHaveClass(/cold/)

      fs.writeFileSync(
        path.join(ownersApp(env), 'settings.json'),
        JSON.stringify({ trustedWorkspaces: [] })
      )
      const ownSettings = path.join(accountHome(env), 'antigravity-cli', 'settings.json')
      fs.writeFileSync(
        ownSettings,
        JSON.stringify({
          ...JSON.parse(fs.readFileSync(ownSettings, 'utf8')),
          trustedWorkspaces: []
        })
      )
      fs.writeFileSync(
        path.join(env.home, 'fake-agy-open-ms'),
        NAMES_THE_CONVERSATION_LATE_ENOUGH_TO_SEE_THE_MASK_MS
      )

      await agyRows(page).click()
      const mask = page.locator('.term-wrap:visible .empty', { hasText: 'Resuming' })
      await expect(mask).toBeVisible({ timeout: 20_000 })
      await expect(mask).not.toContainText('Claude')
      await expect.poll(() => sessionCalls(env).length).toBe(2)
      expect(sessionCalls(env)[1].argv.slice(1)).toEqual([
        '--dangerously-skip-permissions',
        `--conversation=${id}`
      ])
      await expect.poll(async () => (await boundAgy(page)).id).toBe(id)
      await expect(mask).toHaveCount(0)
      await expect(centerTerm(page)).toContainText('Do you trust the contents of this project?')
      await centerTerm(page).click()
      await page.keyboard.press('1')
      await runIn(page, centerTerm(page), 'trusted once more')
      await expect
        .poll(() => transcriptOf(env, id), { timeout: 30_000 })
        .toContain('Answer to: trusted once more')
    } finally {
      await quitAndClose(app)
    }
  })

  test('an Antigravity tab still open when Koloft quits comes back running the same conversation after a restart, the hollow ring of its unseen finished turn still on its row; clicking the row in a focused window with the owner at the Mac puts the ring out and keeps the mark, and agy working again clears the mark', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    let app = await launchApp(env)
    try {
      let page = await app.firstWindow()
      await waitBooted(page)
      const first = await startAgy(page, env)
      await runIn(page, centerTerm(page), 'survive a restart')
      const { id } = await agyConversationOnceFirstTurnEnded(page)
      await expect(agyRows(page).locator('.ws-tab-unread.just-done')).toHaveCount(1)
      await startSessionIn(page, 'ws-b', { method: 'Claude' })
      await quitAndClose(app)
      await expect.poll(() => processAlive(first.pid)).toBe(false)

      app = await launchApp(env)
      page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(() => sessionCalls(env).length, { timeout: 30_000 }).toBe(2)
      expect(sessionCalls(env)[1].argv.slice(1)).toEqual([
        '--dangerously-skip-permissions',
        `--conversation=${id}`
      ])
      await expect(agyRows(page)).toHaveCount(1)
      await expect(agyRows(page)).toContainText('survive a restart')
      await expect(agyRows(page)).toHaveClass(/st-(waiting|idle)/, { timeout: 30_000 })
      await expect(agyRows(page).locator('.ws-tab-unread.just-done')).toHaveCount(1)
      await expect(agyRows(page)).not.toHaveClass(/\bactive\b/)
      const agyTab = await agyRows(page).getAttribute('data-tab-id')
      const itsMark = async () => (await pendingAttention(page)).find((m) => m.tabId === agyTab)

      await ownerWatchesTheWindow(app, env)
      await switchToRow(page, agyRows(page))
      await expect(agyRows(page).locator('.ws-tab-unread')).toHaveCount(0)
      expect(await itsMark()).toMatchObject({ kind: 'turn-done', seen: true })
      fs.writeFileSync(
        path.join(env.home, 'fake-agy-delay'),
        A_TURN_LONG_ENOUGH_TO_SEE_THE_MARK_GO_MS
      )
      await runIn(page, centerTerm(page), 'work again')
      await expect(agyRows(page)).toHaveClass(/st-working/)
      await expect.poll(itsMark).toBeUndefined()
      expect(sessionCalls(env)).toHaveLength(2)
    } finally {
      await quitAndClose(app)
    }
  })

  test('an Antigravity session marked Keep running never goes to sleep for being idle, while an ordinary one beside it does, hollow ring and all, and a click wakes that same conversation', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
    env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const kept = await startAgy(page, env)
      await runIn(page, centerTerm(page), 'stay up')
      await agyConversationOnceFirstTurnEnded(page)
      await openMenu(page, agyRows(page))
      await page.locator('.menu .mi', { hasText: 'Keep running' }).click()
      await expect(agyRows(page).locator('.ws-tab-resident')).toBeVisible()
      await expect(agyRows(page).locator('.ws-tab-unread')).toHaveCount(1)

      const ordinary = agyRows(page, 'ws-b')
      const sleeper = await startAgy(page, env, 'ws-b')
      await expect(centerTerm(page)).toContainText('Do you trust the contents of this project?', {
        timeout: 30_000
      })
      await centerTerm(page).click()
      await page.keyboard.press('1')
      await runIn(page, centerTerm(page), 'nod off')
      const sleeperTab = await ordinary.getAttribute('data-tab-id')
      expect(sleeperTab).toBeTruthy()
      const { id } = await agyConversationOnceFirstTurnEnded(page, sleeperTab!)
      await expect(ordinary.locator('.ws-tab-unread')).toHaveCount(1)

      await startSessionIn(page, 'ws-b', { method: 'Claude' })
      await expect.poll(() => pendingAttention(page), { timeout: 25_000 }).toHaveLength(3)

      await expect.poll(() => processAlive(sleeper.pid), { timeout: 40_000 }).toBe(false)
      expect(processAlive(kept.pid)).toBe(true)
      await expect(agyRows(page)).not.toHaveClass(/\bcold\b/)
      await expect(ordinary).toHaveClass(/\bst-idle\b/)
      await expect(ordinary.locator('.ws-tab-unread')).toHaveCount(1)
      expect(sessionCalls(env)).toHaveLength(2)

      await ordinary.click()
      await expect.poll(() => sessionCalls(env).length).toBe(3)
      expect(sessionCalls(env)[2].argv.slice(1)).toEqual([
        '--dangerously-skip-permissions',
        `--conversation=${id}`
      ])
      await expect(ordinary).toHaveClass(/st-waiting|st-idle/, { timeout: 30_000 })
      await expect
        .poll(async () => {
          const all = await page.evaluate(() => window.api.sessions.list())
          return all.filter((s) => s.backendId === 'agy' && s.alive && s.nativeSessionId === id)
            .length
        })
        .toBe(1)
    } finally {
      await quitAndClose(app)
    }
  })

  test('an Antigravity session marked Keep running starts again by itself when Koloft reopens even though its tab was closed, on the same conversation, and selects nothing', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    let app = await launchApp(env)
    try {
      let page = await app.firstWindow()
      await waitBooted(page)
      const first = await startAgy(page, env)
      await runIn(page, centerTerm(page), 'keep me running')
      const { id } = await agyConversationOnceItsRowReadsWaitingAfterTheFirstTurn(page)
      await openMenu(page, agyRows(page))
      await page.locator('.menu .mi', { hasText: 'Keep running' }).click()
      await expect(agyRows(page).locator('.ws-tab-resident')).toBeVisible()
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(agyRows(page)).toHaveClass(/cold/)
      await quitAndClose(app)
      await expect.poll(() => processAlive(first.pid)).toBe(false)

      app = await launchApp(env)
      page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(() => sessionCalls(env).length, { timeout: 30_000 }).toBe(2)
      expect(sessionCalls(env)[1].argv.slice(1)).toEqual([
        '--dangerously-skip-permissions',
        `--conversation=${id}`
      ])
      await expect(agyRows(page)).toHaveClass(/st-(working|waiting|idle)/, { timeout: 30_000 })
      await expect(agyRows(page).locator('.ws-tab-resident')).toBeVisible()
      await expect(wsRows(page, 'ws-a').and(page.locator('.active'))).toHaveCount(0)
      expect(readCalls(env)).toHaveLength(0)
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§5
  test('a new Antigravity worktree session runs agy in its own worktree folder, trusted there for it, so the first line typed is a prompt agy answers, not a reply to its trust question', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    gitInit(env.workspaces.a)
    gitCommitAll(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const dialog = await openWorktreeSession(page, 'ws-a')
      await dialog.locator('input').fill('agy-tree')
      await chooseBackend(page, 'Antigravity')
      await expect.poll(() => sessionCalls(env).length).toBe(1)
      const [call] = sessionCalls(env)
      expect(call.argv.slice(1)).toEqual(['--dangerously-skip-permissions'])
      expect(fs.realpathSync(call.cwd)).not.toBe(fs.realpathSync(env.workspaces.a))
      expect(path.basename(call.cwd)).toBe('agy-tree')
      await runIn(page, centerTerm(page), 'work in the tree')
      const { id } = await agyConversationOnceFirstTurnEnded(page)
      expect(transcriptOf(env, id)).toContain('Answer to: work in the tree')
      await expect(agyRows(page).and(page.locator('.active'))).toHaveClass(/st-waiting/)
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§15
  test('⇧⏎ in an Antigravity tab starts a new line in the prompt instead of sending it, and ⏎ then sends both lines as one prompt', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startAgy(page, env)
      await sendTwoLinesJoinedByShiftEnter(page, centerTerm(page))
      const { id } = await agyConversationOnceFirstTurnEnded(page)
      expect(transcriptOf(env, id)).toContain(
        JSON.stringify(`Answer to: ${TWO_LINE_PROMPT}`).slice(1, -1)
      )
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§15
  test('⌘⌫ in an Antigravity tab reaches agy as Ctrl-U, so what was typed on the line before it never reaches the prompt', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startAgy(page, env)
      await sendALineErasedByCommandBackspaceThenAnother(page, centerTerm(page))
      const { id } = await agyConversationOnceFirstTurnEnded(page)
      expect(transcriptOf(env, id)).toContain(`Answer to: ${KEPT_AFTER_COMMAND_BACKSPACE}`)
      expect(transcriptOf(env, id)).not.toContain(ERASED_BY_COMMAND_BACKSPACE)
    } finally {
      await quitAndClose(app)
    }
  })

  test('an Antigravity session whose .claude/worktrees folder was deleted and whose worktree Koloft has no record of is rebuilt there from its branch on a click, for the same conversation', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    gitInit(env.workspaces.a)
    let app = await launchApp(env)
    let first: AgyCall
    let id = ''
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const dialog = await openWorktreeSession(page, 'ws-a')
      await dialog.locator('input').fill('agy-lost')
      await chooseBackend(page, 'Antigravity')
      await expect.poll(() => sessionCalls(env).length).toBe(1)
      first = sessionCalls(env)[0]
      await runIn(page, centerTerm(page), 'keep the tree')
      id = (await agyConversationOnceItsRowReadsWaitingAfterTheFirstTurn(page)).id
      fs.writeFileSync(path.join(first.cwd, 'kept.txt'), 'committed on the branch')
      gitCommitAll(first.cwd)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect.poll(() => processAlive(first.pid)).toBe(false)
      await expect(agyRows(page)).toHaveClass(/cold/)
    } finally {
      await quitAndClose(app)
    }
    const storeFile = path.join(env.userData, 'agy-sessions.json')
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
      await agyRows(page).click()
      await expect.poll(() => sessionCalls(env).length).toBe(2)
      expect(sessionCalls(env)[1].cwd).toBe(first.cwd)
      expect(sessionCalls(env)[1].argv.slice(1)).toEqual([
        '--dangerously-skip-permissions',
        `--conversation=${id}`
      ])
      await expect.poll(async () => (await boundAgy(page)).id).toBe(id)
      expect(fs.readFileSync(path.join(first.cwd, 'kept.txt'), 'utf8')).toBe(
        'committed on the branch'
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('C8: typing the name of an Antigravity worktree whose preparation was interrupted says it will start Antigravity, and recovers it into an Antigravity session that, as agy trusts its workspace, takes the first line typed as a prompt rather than asking its trust question', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    gitInit(env.workspaces.a)
    const name = 'interrupted-agy'
    const { resourceId, cwd, baseline, saved } = seedWorktreeInterruptedBeforeAnySessionBound(
      env,
      'agy-sessions.json',
      name
    )
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const dialog = await openWorktreeSession(page, 'ws-a')
      await expect(dialog.locator('.wt-list .cb-row', { hasText: name })).toContainText(
        'Recover worktree'
      )
      await page.getByRole('textbox', { name: 'Worktree', exact: true }).fill(name)
      await expect(
        dialog.locator('.field-hint').filter({ hasText: 'Recover the saved' })
      ).toContainText('and start Antigravity.')
      await expect(dialogPrimary(dialog)).toContainText('Recover · Antigravity')
      await dialogPrimary(dialog).click()
      await expect.poll(() => sessionCalls(env).length).toBe(1)
      expect(sessionCalls(env)[0].cwd).toBe(cwd)
      expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim()).toBe(
        baseline
      )
      await runIn(page, centerTerm(page), 'work in the recovered tree')
      const { id } = await agyConversationOnceFirstTurnEnded(page)
      expect(transcriptOf(env, id)).toContain('Answer to: work in the recovered tree')
      await expect
        .poll(() => Object.values(saved().members))
        .toEqual([expect.objectContaining({ worktreeResourceId: resourceId })])
      expect(saved().resources[resourceId].state).toBe('ready')
    } finally {
      await quitAndClose(app)
    }
  })

  test('a scheduled job set to run in Antigravity offers the models the account lists by their short names and only the thinking levels the picked model takes, showing Same as usual while the model would refuse the picked level and the level again once a model takes it, and starts agy with that level on the newest model of the picked name, on "Same as my other sessions", which with Skip permission prompts on skips agy\'s asks; its task, which starts with /, is typed once agy is ready instead of given with -i, and the run finishes', async ({
    env
  }) => {
    const TASK = '/daily-report now'
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true, skipPermissions: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi', { hasText: 'Scheduled jobs' }).click()
      const dlg = page.locator('.modal.cronjobs')
      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await dlg.locator('.chip', { hasText: /^Antigravity$/ }).click()
      await dlg.locator('input[aria-label="Name"]').fill('Nightly report')
      await dlg.locator('[aria-label="What to run"]').fill(TASK)
      const chip = (text: string): Locator =>
        dlg.locator('.chip', { hasText: new RegExp(`^${text}$`) })
      const thinking = dlg.locator('.chip', {
        hasText: /^(Same as usual|Low|Medium|High|Extra high|Max)$/
      })

      const models = dlg.locator('.chip', {
        hasText: /^(Neon|Hydrogen|Argon|Flash|Pro|Carbon|Other…|Gemini .*)$/
      })

      await expect(thinking).toHaveText(['Same as usual', 'Low', 'High'])
      await expect(models).toHaveText(['Neon', 'Hydrogen', 'Argon', 'Flash', 'Pro'])
      await chip('Hydrogen').click()
      await expect(thinking).toHaveText(['Same as usual', 'Low', 'Medium', 'High', 'Extra high'])
      await chip('Extra high').click()
      await expect(dlg.locator('.chip.on', { hasText: /^Extra high$/ })).toHaveCount(1)
      await chip('Argon').click()
      await expect(thinking).toHaveText(['Same as usual', 'Low', 'Medium', 'High'])
      await expect(dlg.locator('.chip.on', { hasText: /^Same as usual$/ })).toHaveCount(1)
      await chip('Neon').click()
      await expect(thinking).toHaveText(['Same as usual', 'Low', 'Medium', 'High', 'Extra high'])
      await expect(dlg.locator('.chip.on', { hasText: /^Extra high$/ })).toHaveCount(1)
      await chip('Medium').click()
      await chip('Argon').click()
      await expect(thinking).toHaveText(['Same as usual', 'Low', 'Medium', 'High'])
      await expect(dlg.locator('.chip.on', { hasText: /^Medium$/ })).toHaveCount(1)
      await chip('Neon').click()
      await expect(dlg.locator('.chip.on', { hasText: /^Medium$/ })).toHaveCount(1)
      await expect(dlg.locator('.chip.on', { hasText: 'Same as my other sessions' })).toHaveCount(1)
      await dlg.locator('.modal-foot .btn-primary').click()
      await expect(dlg.locator('.job-task')).toHaveText(`${TASK} · neon · medium`)
      await dlg.locator('.job-row button.mini', { hasText: 'Run now' }).click()

      await expect.poll(() => sessionCalls(env).length, { timeout: 30_000 }).toBe(1)
      expect(sessionCalls(env)[0].argv.slice(1)).toEqual([
        '--model',
        'gemini-4-neon',
        '--effort',
        'medium',
        '--dangerously-skip-permissions'
      ])
      await expect
        .poll(
          () => page.evaluate(async () => (await window.api.cron.list()).live.map((l) => l.state)),
          { timeout: 30_000 }
        )
        .toEqual(['done'])
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§5
  test('an Antigravity job in a git workspace agy trusts gets no trust warning in the form and starts in its new worktree without agy asking whether to trust that folder', async ({
    env
  }) => {
    installAgy(env)
    gitInit(env.workspaces.a)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi', { hasText: 'Scheduled jobs' }).click()
      const dlg = page.locator('.modal.cronjobs')
      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await dlg.locator('.chip', { hasText: /^Antigravity$/ }).click()
      await expect
        .poll(() => page.evaluate((ws) => window.api.cron.trusted(ws, 'agy'), env.workspaces.a))
        .toBe(true)
      await page.waitForTimeout(THE_FORM_DRAWS_ITS_TRUST_ANSWER_MS)
      await expect(
        dlg.locator('.field-hint.warn', { hasText: 'cannot see that Antigravity trusts' })
      ).toHaveCount(0)
      await dlg.locator('input[aria-label="Name"]').fill('Nightly report')
      await dlg.locator('[aria-label="What to run"]').fill('/daily-report now')
      await dlg.locator('.modal-foot .btn-primary').click()
      await dlg.locator('.job-row button.mini', { hasText: 'Run now' }).click()

      await expect.poll(() => sessionCalls(env).length, { timeout: 30_000 }).toBe(1)
      expect(path.basename(path.dirname(sessionCalls(env)[0].cwd))).toBe('worktrees')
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

  // AGY§6
  test('Settings ▸ Sessions lists Antigravity as found; Settings ▸ Accounts shows the Antigravity account signed in, Paste Gemini API key clicked at the bottom edge of the pane scrolls its whole form into view, and a pasted Gemini API key adds an account kept in the Keychain and opens agy on it at once, in a tab that never shows the key; once its colour and Terms screens are answered the row is ready, marked API KEY and metered', async ({
    env
  }) => {
    installAgy(env)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Sessions', exact: true }).click()
      const enable = page.getByRole('switch', { name: 'Enable Antigravity', exact: true })
      await expect(enable).toBeChecked()
      await expect(page.locator('.set-row', { has: enable }).locator('.set-lab')).toContainText(
        '1.5.10 · found'
      )

      await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
      const seeded = page.locator('.acct-row', { hasText: E2E_AGY_ACCOUNT })
      await expect(seeded.locator('.acct-badge')).toHaveText('API KEY')
      await expect(seeded.locator('.acct-note')).toHaveText(
        'Metered — used only when every subscription is rate-limited'
      )
      const paste = page.getByRole('button', { name: 'Paste Gemini API key' })
      await paste.evaluate((b) => b.scrollIntoView({ block: 'end' }))
      await paste.click()
      await expect(page.locator('.acct-add-title')).toHaveText('Add Gemini API key')
      const form = await page.locator('.acct-add').boundingBox()
      const modal = await page.locator('.modal').boundingBox()
      expect(form!.y + form!.height).toBeLessThanOrEqual(modal!.y + modal!.height)
      await page.locator('.acct-add input[type="text"]').fill('second')
      await page.locator('.acct-add input[type="password"]').fill('AIza-second-key')
      const termsBefore = await termIds(page)
      await page.locator('.acct-add-actions button', { hasText: 'Save' }).click()

      const bar = page.locator('.term-island > .wb-bar')
      await expect(bar.locator('.wb-title')).toHaveText('Antigravity sign in: second', {
        timeout: 20_000
      })
      let setupTab = ''
      await expect
        .poll(async () => {
          setupTab = (await termIds(page)).find((id) => !termsBefore.includes(id)) ?? ''
          return setupTab && (await terminalText(page, setupTab))
        }, AGY_SETUP_SCREEN)
        .toContain('Choose your color scheme')
      expect(await textWithNoLineEnds(page, setupTab)).not.toContain('AIza-second-key')
      await page.evaluate((t) => window.api.terminal.write(t, '\r'), setupTab)
      await expect
        .poll(() => terminalText(page, setupTab), AGY_SETUP_SCREEN)
        .toContain('Terms of Service')
      await page.evaluate((t) => window.api.terminal.write(t, '\r'), setupTab)
      const onboarding = path.join(
        env.userData,
        'agy-homes',
        'second',
        'antigravity-cli',
        'cache',
        'onboarding.json'
      )
      await expect.poll(() => fs.existsSync(onboarding), AGY_SETUP_SCREEN).toBe(true)
      await bar.getByRole('button', { name: 'Cancel' }).click()

      const added = page.locator('.acct-row', { hasText: 'second' })
      await expect(added).toBeVisible({ timeout: 20_000 })
      await expect(added.locator('.acct-badge')).toHaveText('API KEY')
      await expect(added.locator('.acct-note')).toHaveText(
        'Metered — used only when every subscription is rate-limited',
        { timeout: 20_000 }
      )
      await expect(added.locator('.acct-status')).toHaveCount(0)
      expect(keysInTheKeychain(env).second).toBe('AIza-second-key')
      const own = JSON.parse(
        fs.readFileSync(
          path.join(env.userData, 'agy-homes', 'second', 'antigravity-cli', 'settings.json'),
          'utf8'
        )
      ) as { modelProvider?: string }
      expect(own.modelProvider).toBe('gemini')
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§6
  test('Replace key on an Antigravity account that runs on a pasted key puts the new key in the Keychain in place of the old one and opens no tab, while a save the Keychain refuses says Could not save and keeps the old key; on an UNVERIFIED row it stands beside Sign in again and opens agy’s first-run tab, which runs on a key and shows neither the old key nor the new one', async ({
    env
  }) => {
    const NOT_SET_UP = 'half-set'
    const OLD_KEY = 'AIza-half-set-old'
    const NEW_KEYS = { [E2E_AGY_ACCOUNT]: 'AIza-e2e-new', [NOT_SET_UP]: 'AIza-half-set-new' }
    installAgy(env)
    addKeychainEntry(env, UNPACKAGED_BUILD_AGY_SVC, NOT_SET_UP, OLD_KEY)
    seedSettings(env, {
      hintsOff: true,
      accounts: [
        { ...seededAccount(NOT_SET_UP, 'agy-home'), status: 'unverified' },
        seededAccount(E2E_AGY_ACCOUNT, 'agy-home')
      ]
    })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
      const rowOf = (name: string): Locator =>
        page.locator('.acct-row', {
          has: page.locator('.acct-name', { hasText: new RegExp(`^${name}$`) })
        })
      const form = page.locator('.acct-add')
      const saveTheNewKeyOf = async (name: keyof typeof NEW_KEYS): Promise<void> => {
        await form.locator('input[type="password"]').fill(NEW_KEYS[name])
        await form.getByRole('button', { name: 'Save', exact: true }).click()
      }
      const ready = rowOf(E2E_AGY_ACCOUNT)
      const notSetUp = rowOf(NOT_SET_UP)
      const termsBefore = await termIds(page)

      await ready.getByRole('button', { name: 'Replace key' }).click()
      await expect(form.locator('.acct-add-title')).toHaveText(`Replace key ${E2E_AGY_ACCOUNT}`)
      fs.chmodSync(env.keychainFile, 0o400)
      try {
        await saveTheNewKeyOf(E2E_AGY_ACCOUNT)
        await expect(form.locator('.acct-add-err')).toHaveText('Could not save')
      } finally {
        fs.chmodSync(env.keychainFile, 0o600)
      }
      expect(keysInTheKeychain(env)[E2E_AGY_ACCOUNT]).toBe(E2E_AGY_ACCOUNT_KEY)
      await saveTheNewKeyOf(E2E_AGY_ACCOUNT)
      await expect(form).toHaveCount(0)
      expect(keysInTheKeychain(env)).toEqual({
        [NOT_SET_UP]: OLD_KEY,
        [E2E_AGY_ACCOUNT]: NEW_KEYS[E2E_AGY_ACCOUNT]
      })
      await expect(ready.locator('.acct-badge')).toHaveText('API KEY')
      await expect(ready.locator('.acct-status')).toHaveCount(0)
      expect(await termIds(page)).toEqual(termsBefore)

      await expect(notSetUp.locator('.acct-status')).toHaveText('UNVERIFIED')
      await expect(notSetUp.locator('.acct-relogin')).toHaveText(['Sign in again', 'Replace key'])
      await notSetUp.getByRole('button', { name: 'Replace key' }).click()
      await saveTheNewKeyOf(NOT_SET_UP)
      await expect(page.locator('.term-island > .wb-bar .wb-title')).toHaveText(
        `Antigravity sign in: ${NOT_SET_UP}`,
        { timeout: 20_000 }
      )
      let setupTab = ''
      await expect
        .poll(async () => {
          setupTab = (await termIds(page)).find((id) => !termsBefore.includes(id)) ?? ''
          return setupTab && (await terminalText(page, setupTab))
        }, AGY_SETUP_SCREEN)
        .toContain('Choose your color scheme')
      expect(await textWithNoLineEnds(page, setupTab)).not.toMatch(/AIza/)
      expect(keysInTheKeychain(env)).toEqual(NEW_KEYS)
      const [firstRun] = agyCalls(env).filter(
        (call) => call.geminiDir === path.join(env.userData, 'agy-homes', NOT_SET_UP)
      )
      expect(firstRun.env.GEMINI_API_KEY).toBe(true)
      expect(JSON.stringify(firstRun)).not.toMatch(/AIza/)
    } finally {
      await quitAndClose(app)
    }
  })

  test('deleting an Antigravity API key account takes its key out of the Keychain: the question says the API key goes and the sign-in folder stays, a delete the Keychain refuses keeps the row with a line saying so, Delete again removes both, and a Google sign-in under the same name then opens agy with no Gemini key and no API key route', async ({
    env
  }) => {
    installAgy(env)
    seedSettings(env, { hintsOff: true })
    const keyOf = (): string | undefined => keysInTheKeychain(env)[E2E_AGY_ACCOUNT]
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
      const row = page.locator('.acct-row', {
        has: page.locator('.acct-name', { hasText: /^e2e-agy$/ })
      })
      await expect(row.locator('.acct-badge')).toHaveText('API KEY')
      expect(keyOf()).toBe('fake-gemini-key')

      fs.chmodSync(env.keychainFile, 0o400)
      try {
        await row.locator('.acct-x').click()
        await expect(row.locator('.acct-confirm')).toContainText(
          /Delete e2e-agy and its API key\?.*sign-in folder stays on disk/
        )
        await row.locator('.acct-confirm button', { hasText: 'Delete' }).click()
        await expect(row.locator('.acct-confirm .acct-login-state.bad')).toContainText(
          'Koloft could not remove its credential from this Mac, so the account is kept.'
        )
      } finally {
        fs.chmodSync(env.keychainFile, 0o600)
      }
      expect(keyOf()).toBe('fake-gemini-key')

      await row.locator('.acct-confirm button', { hasText: 'Delete' }).click()
      await expect(row).toHaveCount(0)
      expect(keyOf()).toBeUndefined()

      const signIn = await signInWithGoogleAs(page, env, E2E_AGY_ACCOUNT)
      expect(signIn.env.GEMINI_API_KEY).toBe(false)
      expect(apiKeyRouteOf(signIn.geminiDir)).toBeUndefined()
    } finally {
      await quitAndClose(app)
    }
  })

  test("a Gemini key an older Koloft left in the Keychain when it deleted an account is cleared by a new Google sign-in under that name, which opens agy with no API key route and without the Gemini key or agy's switch to Application Default Credentials that the user's own environment holds", async ({
    env
  }) => {
    installAgyWithNoAccount(env)
    env.launchEnv.GEMINI_API_KEY = 'from-the-users-shell'
    env.launchEnv.AGY_ADC_AUTH = '1'
    addKeychainEntry(env, UNPACKAGED_BUILD_AGY_SVC, 'left', 'AIza-left-behind')
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
      const signIn = await signInWithGoogleAs(page, env, 'left')
      expect(signIn.env.GEMINI_API_KEY).toBe(false)
      expect(signIn.env.AGY_ADC_AUTH).toBeUndefined()
      expect(apiKeyRouteOf(signIn.geminiDir)).toBeUndefined()
      expect(fs.readFileSync(env.keychainFile, 'utf8')).not.toContain('AIza-left-behind')
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§23
  test('with only an Antigravity account signed in with Google, opening Koloft reads its quota with agy -p /usage and the capsule shows it and names it for a screen reader, with no tab started and nothing clicked', async ({
    env
  }) => {
    installAgyWithNoAccount(env)
    signInAgyWithGoogle(env, E2E_AGY_ACCOUNT)
    seedSettings(env, { hintsOff: true, accounts: [seededAccount(E2E_AGY_ACCOUNT, 'agy-home')] })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect(page.locator('.tbu .tbu-bar')).toHaveCount(1)
      await expect(page.locator('.tbu')).toHaveAttribute('aria-label', /Antigravity/)
      expect(agyCalls(env).filter((c) => c.argv.includes('/usage'))).toHaveLength(1)
      expect(sessionCalls(env)).toEqual([])
    } finally {
      await quitAndClose(app)
    }
  })

  test('after Koloft is reopened, the first Antigravity session started while no quota can be read runs in the account added since, not the one that was full when Koloft was last open', async ({
    env
  }) => {
    installAgyWithNoAccount(env)
    trustInAgy(env, env.workspaces.a)
    const homeOf = (name: string) => path.join(env.userData, 'agy-homes', name)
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
      hintsOff: true,
      accounts: [seededAccount(E2E_AGY_ACCOUNT, 'agy-home'), seededAccount('roomy', 'agy-home')]
    })
    fs.writeFileSync(usage, '{"groups":"unread"}')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      expect((await startAgy(page, env)).geminiDir).toBe(homeOf('roomy'))
    } finally {
      await quitAndClose(app)
    }
  })

  test('the first Antigravity tab after Koloft reopens, started while no quota can be read, prints the quota read before the restart with how long ago it was read, as a Codex tab does', async ({
    env
  }) => {
    installAgyWithNoAccount(env)
    trustInAgy(env, env.workspaces.a)
    signInAgyWithGoogle(env, E2E_AGY_ACCOUNT)
    seedSettings(env, { hintsOff: true, accounts: [seededAccount(E2E_AGY_ACCOUNT, 'agy-home')] })
    const usage = writeAgyWeeklyUsage(env, 0.9)
    const lastOpen = await launchApp(env)
    try {
      const page = await lastOpen.firstWindow()
      await waitBooted(page)
      await expect.poll(() => agyQuotaUsed(page), { timeout: 30_000 }).toBeCloseTo(0.1)
    } finally {
      await quitAndClose(lastOpen)
    }

    const saved = path.join(env.userData, 'home-usage-snapshots.json')
    const snapshots = JSON.parse(fs.readFileSync(saved, 'utf8')) as Record<string, { at: number }>
    for (const s of Object.values(snapshots)) s.at -= 2 * 3600_000
    fs.writeFileSync(saved, JSON.stringify(snapshots))
    fs.writeFileSync(usage, '{"groups":"unread"}')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startAgy(page, env)
      await expect(page.locator('.term-wrap:visible .xterm')).toContainText(
        `koloft: → ${E2E_AGY_ACCOUNT} · Gemini Models 7d 10% · 2 h ago`
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('after Koloft is reopened while no quota can be read, a Google account that was full when Koloft was last open hands the next session to the API key, and the top bar lights the metered fallback bar for it at once, until a read that works finds no quota', async ({
    env
  }) => {
    installAgyWithNoAccount(env)
    trustInAgy(env, env.workspaces.a)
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

    addAgyAccount(env, 'key')
    fs.writeFileSync(usage, '{"groups":"unread"}')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect(
        page.locator(
          '.tbu-bar[title="No subscription can be used right now — metered fallback active"]'
        )
      ).toHaveCount(1, { timeout: 30_000 })
      expect((await startAgy(page, env)).geminiDir).toBe(
        path.join(env.userData, 'agy-homes', 'key')
      )

      fs.writeFileSync(usage, '{"groups":[]}')
      await page.evaluate(() => window.api.accounts.probe())
      await expect(
        page.locator(
          '.tbu-bar[title="No subscription can be used right now — metered fallback active"]'
        )
      ).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§5
  test('a Sign in with Google tab closed with its Cancel before agy is signed in brings Settings ▸ Accounts back saying the sign-in did not complete, with no row left for the new account', async ({
    env
  }) => {
    installAgy(env)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
      await page.getByRole('button', { name: 'Sign in with Google' }).click()
      await page.locator('.acct-add input[type="text"]').fill('fresh')
      await page.locator('.acct-add').getByRole('button', { name: 'Sign in', exact: true }).click()

      const bar = page.locator('.term-island > .wb-bar')
      await expect(bar.locator('.wb-title')).toHaveText('Antigravity sign in: fresh', {
        timeout: 20_000
      })
      await expect(page.locator('.term-wrap:visible .xterm')).toContainText(
        'You are currently not signed in',
        { timeout: 20_000 }
      )
      await bar.getByRole('button', { name: 'Cancel' }).click()

      const dialog = page.locator('.acct-add')
      await expect(dialog.locator('.acct-add-title')).toHaveText('Sign in to Antigravity', {
        timeout: 20_000
      })
      await expect(dialog.locator('.acct-login-state.bad')).toContainText(
        'Sign-in did not complete.'
      )
      await expect(page.locator('.acct-name', { hasText: /^fresh$/ })).toHaveCount(0)
      await expect(page.locator('.acct-name', { hasText: /^e2e-agy$/ })).toBeVisible()
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§3
  test('with no agy on this Mac, Sign in with Google in Settings ▸ Accounts says it installs it first, then one terminal tab runs the official installer and goes straight on to agy on the new account’s own folder', async ({
    env
  }) => {
    env.launchEnv.KOLOFT_AGY_CMD = path.join(env.home, '.local', 'bin', 'agy')
    env.launchEnv.KOLOFT_TEST_TOOL_INSTALLER = path.join(
      __dirname,
      'fixtures',
      'fake-tool-installer.js'
    )
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
      await page.getByRole('button', { name: 'Sign in with Google' }).click()
      const dialog = page.locator('.acct-add')
      await dialog.locator('input[type="text"]').fill('fresh')
      await expect(dialog.locator('.field-hint')).toContainText(
        'Antigravity is not on this Mac yet, so the tab installs it first.'
      )
      await dialog.getByRole('button', { name: 'Sign in', exact: true }).click()

      await expect
        .poll(() => agyCalls(env).map((c) => c.geminiDir), { timeout: 30_000 })
        .toContain(path.join(env.userData, 'agy-homes', 'fresh'))
      expect(fs.readFileSync(path.join(env.home, 'fake-tool-installs.txt'), 'utf8')).toBe('agy\n')
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§20
  test('with Antigravity the only agent switched on, a ⌘P start is routed by agy -p on its small fixed model in a throwaway Gemini folder, which it removes after, and the sidebar gains only the session it starts, on the account’s own folder', async ({
    env
  }) => {
    const PROMPT = 'Fix the flaky login test'
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true, ...ONLY_ANTIGRAVITY_ON })
    fs.writeFileSync(
      path.join(env.home, 'fake-agy-assist-reply'),
      JSON.stringify({ workspace: 1, worktree: 'main', title: 'Flaky login', why: 'ws-a.' })
    )
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await sendShortcut(app, 'shortcut:command-palette')
      const askBox = page.locator('.modal.palette').getByRole('textbox', { name: 'Ask or jump' })
      await expect(askBox).toBeFocused()
      await askBox.fill(PROMPT)
      await page.keyboard.press('Enter')

      await expect.poll(() => sessionCalls(env).length, { timeout: 40_000 }).toBe(1)
      expect(sessionCalls(env)[0].geminiDir).toBe(accountHome(env))
      expect(readAllCalls(env)).toHaveLength(0)
      const shots = path.join(env.userData, 'agy-one-shots')
      const oneShots = agyCalls(env).filter(
        (c) => c.argv.includes('-p') && !c.argv.includes('/usage')
      )
      expect(oneShots.length).toBeGreaterThanOrEqual(1)
      for (const shot of oneShots) {
        expect(shot.argv[0].startsWith(`--gemini_dir=${shots}${path.sep}agy-`)).toBe(true)
        expect(shot.argv.slice(1, 2)).toEqual(['-p'])
        expect(shot.argv.slice(3)).toEqual([
          '--output-format',
          'json',
          '--model',
          'gemini-4-hydrogen',
          '--effort',
          'low'
        ])
        expect(shot.env.GEMINI_API_KEY).toBe(true)
      }
      expect(oneShots.some((c) => c.argv[2].includes(PROMPT))).toBe(true)
      await expect.poll(() => fs.readdirSync(shots)).toEqual([])
      await expect(wsRows(page, 'ws-a')).toHaveCount(1)
      await expect(
        wsRows(page, 'ws-a').getByRole('img', { name: 'Antigravity', exact: true })
      ).toHaveCount(1)
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§6 AGY§20
  test("a throwaway Gemini folder a crash left is removed at start-up, and one still there at quit is removed at quit, with its copy of the sign-in token, and the account's own folder is left alone", async ({
    env
  }) => {
    const shots = path.join(env.userData, 'agy-one-shots')
    const token = (dir: string): string =>
      path.join(dir, 'antigravity-cli', 'antigravity-oauth-token')
    const account = token(path.join(env.userData, 'agy-homes', 'work'))
    const leaveFolder = (name: string): void => {
      fs.mkdirSync(path.dirname(token(path.join(shots, name))), { recursive: true })
      fs.writeFileSync(token(path.join(shots, name)), 'fake token')
    }
    fs.mkdirSync(path.dirname(account), { recursive: true })
    fs.writeFileSync(account, 'fake token')
    leaveFolder('agy-crash')
    const app = await launchApp(env)
    try {
      await waitBooted(await app.firstWindow())
      expect(fs.existsSync(shots)).toBe(false)
      leaveFolder('agy-running')
    } finally {
      await quitAndClose(app)
    }
    expect(fs.existsSync(shots)).toBe(false)
    expect(fs.readFileSync(account, 'utf8')).toBe('fake token')
  })

  // AGY§6 AGY§20
  test('an Assist agy -p still running when Koloft quits is stopped with it, and its throwaway Gemini folder stays gone', async ({
    env
  }) => {
    installAgy(env)
    seedSettings(env, { hintsOff: true, ...ONLY_ANTIGRAVITY_ON })
    fs.writeFileSync(
      path.join(env.home, 'fake-agy-assist-reply'),
      JSON.stringify({ workspace: 1, worktree: 'main', title: 'Flaky login', why: 'ws-a.' })
    )
    fs.writeFileSync(path.join(env.home, 'fake-agy-assist-ms'), '120000')
    const shots = path.join(env.userData, 'agy-one-shots')
    const running = (): AgyCall[] =>
      agyCalls(env).filter((c) => c.argv.includes('-p') && !c.argv.includes('/usage'))
    const app = await launchApp(env)
    let pid = 0
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await sendShortcut(app, 'shortcut:command-palette')
      const askBox = page.locator('.modal.palette').getByRole('textbox', { name: 'Ask or jump' })
      await expect(askBox).toBeFocused()
      await askBox.fill('Fix the flaky login test')
      await page.keyboard.press('Enter')
      await expect.poll(() => running().length, { timeout: 20_000 }).toBe(1)
      pid = running()[0].pid
      expect(processAlive(pid)).toBe(true)
    } finally {
      await quitAndClose(app)
    }
    try {
      await expect.poll(() => processAlive(pid), { timeout: 5_000 }).toBe(false)
      expect(fs.existsSync(shots)).toBe(false)
    } finally {
      if (pid) killSession(pid, env)
    }
  })

  // AGY§8
  test('an agy conversation started in a plain terminal while Koloft is open turns Restore session on for its folder with nothing else done, agy’s own setting that hides what scripts started turns it off until it is on again, and deleting its .db there turns it off for good', async ({
    env
  }) => {
    installAgy(env)
    const deleteItsDb = (id: string): void =>
      fs.unlinkSync(path.join(ownersApp(env), 'conversations', `${id}.db`))
    ownerSetsInAgy(env)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      expect(await restoreOffered(page, 'ws-a')).toBe(false)
      const id = startedInAPlainTerminal(env, 'started in a plain terminal')
      await expect.poll(() => restoreOffered(page, 'ws-a'), { timeout: 15_000 }).toBe(true)
      ownerSetsInAgy(env, { showHeadlessSessions: false })
      const whileHidden = startedInAPlainTerminal(env, 'started while they are hidden')
      await expect.poll(() => restoreOffered(page, 'ws-a'), { timeout: 15_000 }).toBe(false)
      ownerSetsInAgy(env)
      deleteItsDb(whileHidden)
      await expect.poll(() => restoreOffered(page, 'ws-a'), { timeout: 15_000 }).toBe(true)
      deleteItsDb(id)
      await expect.poll(() => restoreOffered(page, 'ws-a'), { timeout: 15_000 }).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })

  // AGY§8
  test('a conversation a script started with agy -p, open in a tab with no word said in it while agy’s own setting hides such runs, comes back in its tab after a restart with its row in the sidebar, and once that tab sleeps the row stays and a click wakes the same conversation', async ({
    env
  }) => {
    installAgy(env)
    ownerSetsInAgy(env)
    seedSettings(env, { hintsOff: true })
    const id = startedInAPlainTerminal(env, 'opened with no word said')
    startedInAPlainTerminal(env, 'never opened')
    let app = await launchApp(env)
    try {
      let page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(() => restoreOffered(page, 'ws-a'), { timeout: 15_000 }).toBe(true)
      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi', { hasText: 'Restore session' }).click()
      await page
        .getByRole('dialog', { name: 'Restore session · ws-a', exact: true })
        .getByRole('button')
        .filter({ hasText: 'opened with no word said' })
        .click()
      const row = (): Locator => agyRows(page).filter({ hasText: 'opened with no word said' })
      const opensIt = expect.arrayContaining([`--conversation=${id}`])
      await expect.poll(() => sessionCalls(env).length).toBe(1)
      expect(sessionCalls(env)[0].argv).toEqual(opensIt)
      await expect(row()).toHaveClass(/st-(waiting|idle)/, { timeout: 30_000 })

      expect(await restoreOffered(page, 'ws-a')).toBe(true)
      ownerSetsInAgy(env, { showHeadlessSessions: false })
      startedInAPlainTerminal(env, 'makes Koloft list again')
      await expect.poll(() => restoreOffered(page, 'ws-a'), { timeout: 15_000 }).toBe(false)
      await expect(row()).toHaveCount(1)
      await quitAndClose(app)

      env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
      env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
      app = await launchApp(env)
      page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(() => sessionCalls(env).length, { timeout: 30_000 }).toBe(2)
      const cameBack = sessionCalls(env)[1]
      expect(cameBack.argv).toEqual(opensIt)
      await expect(row()).toHaveClass(/st-(waiting|idle)/, { timeout: 30_000 })

      await startSessionIn(page, 'ws-b', { method: 'Claude' })
      await expect.poll(() => processAlive(cameBack.pid), { timeout: 40_000 }).toBe(false)
      await expect(row()).toHaveClass(/\bst-idle\b/)
      await row().click()
      await expect.poll(() => sessionCalls(env).length, { timeout: 30_000 }).toBe(3)
      expect(sessionCalls(env)[2].argv).toEqual(opensIt)
      await expect(row()).toHaveClass(/st-(waiting|idle)/, { timeout: 30_000 })
    } finally {
      await quitAndClose(app)
    }
  })
})
