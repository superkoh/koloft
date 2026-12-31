import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import { agentManifest } from '../../src/core/agent/registry'
import type { BackendId, SessionInfo } from '../../src/shared/types'
import {
  test,
  expect,
  launchApp,
  pendingAttention,
  quitAndClose,
  triggerRestart
} from './helpers/app'
import {
  agySessionCalls,
  agyTranscriptOf,
  installAgy,
  installCodex,
  fakeGhEnvFile,
  installFakeGh,
  seedSettings,
  setGithubFixture,
  trustInAgy,
  type E2EEnv
} from './helpers/env'
import { expectBranchGone, runGit, setupGitFixture } from './helpers/gitFixture'
import { addAccount, BOB_TOKEN, cloneOf, withFakeGithubFor } from './helpers/githubAccounts'
import { installHalfWayWorktreeRemoval, installStallingGit } from './helpers/gitSpawnLog'
import {
  codexAnswers,
  codexCalls,
  fakeCodexLog,
  startLocalSession,
  type CodexWireLine
} from './helpers/codex'
import { setupChangeFixture } from './helpers/filesFixture'
import {
  sessionPromptsHandedOut,
  agentPluginSays,
  docsSkillHandedOut,
  filesNamedUnder,
  koloftSkillsUnder,
  promptsEachLaunchGot,
  PASSWORDS_IN_THE_SKILL
} from './helpers/koloftSkills'
import { DISCORD_PREFIX } from '../../src/plugins/discord/api'
import { switchPlugin } from './helpers/extensions'
import {
  claudeIsToldTheHandoverOnce,
  hearsOnceOfEachMessageItsClosedStarterNeverGot,
  itsSkillRunsAndItKnowsWhoStartedIt,
  TASK_THAT_RUNS_A_SKILL
} from './helpers/handOver'
import { WORKBENCH } from './helpers/workbench'
import {
  aClaudeSessionBesideItReadsTheQuestionTheOwnerAnswered,
  koloftInSession as koloftInTab,
  rowOfTab,
  typeIn
} from './helpers/remoteTab'
import { guestByUrl, guestContents, newWebTab, typeInAddressBar } from './helpers/browser'
import { startEchoServer } from './helpers/fixtureServer'
import {
  appendedPrompt,
  agyConversationOnceFirstTurnEnded,
  boundSessionId,
  centerTerm,
  chooseBackend,
  closeActiveTab,
  gitInit,
  gitMark,
  handedFromKoloft,
  killSession,
  koloftMessagesIn,
  newSessionInWith,
  notesOnDisk,
  notesPath,
  openGitPanel,
  openMenu,
  openSessionTerminal,
  openWorktreeSession,
  panelTerm,
  processAlive,
  readCalls,
  resumedId,
  runIn,
  startSessionIn,
  switchToRow,
  termIds,
  terminalText,
  toolFolderOfTheOneTab,
  transcriptFile,
  turnOffSessionsAskingWhatIsNext,
  waitBooted,
  waitForCalls,
  wsGroup,
  wsRows
} from './helpers/p1'

const CENTER = '.term-island .term-wrap'
const PANEL = '.wb-panel .wb-term'
const BOUND_CHANNEL = { guildId: '111', channelId: '222', name: 'koloft-all' }
const KOLOFT_SHIM_WAITS_UP_TO_60S_ON_A_CLOSE_PLUS_ROOM_MS = 80_000
const A_PICKED_ACCOUNT_SHOWS_WITHIN_MS = 30_000
const A_PULL_REQUESTS_CHECKS_SHOW_WITHIN_MS = 30_000
const HOLD_KID_BEFORE_IT_BINDS_MS = 5_000
const ASSIST_TITLES_PAST_THE_SHIMS_TEN_SECONDS_MS = 15_000
const ASSIST_GIVES_UP_WELL_AFTER_THE_SLOW_TITLE_MS = 40_000
const FIRST_SIBLING_STILL_STARTING_MS = 30_000
const STILL_OPENING_WHILE_TWO_MESSAGES_ARE_SENT_MS = 15_000
const A_WORKTREE_REMOVAL_SLOWER_THAN_A_QUICK_GIT_CALL_MS = 7_000
const A_REMOVAL_STILL_DELETING_WHEN_CLOSE_ASKS_MS = 3_000
const MEMORY_READ_TWICE_PLUS_ROOM_MS = 40_000
const ONE_LEFTOVER_SCAN_ROUND_AND_ROOM_MS = 45_000
const WAITING_TO_IDLE_MS = 1000
const IDLE_TO_SLEEP_MS = 3000
const SEVERAL_IDLE_TABS_WOULD_HAVE_SLEPT_MS = 4 * (WAITING_TO_IDLE_MS + IDLE_TO_SLEEP_MS)

function shownTermText(page: Page, box: string): Promise<string> {
  return page.evaluate((sel) => {
    const terms =
      (
        window as unknown as {
          __koloftTerms?: Record<
            string,
            {
              element?: HTMLElement
              buffer: {
                active: {
                  length: number
                  getLine(
                    i: number
                  ): { isWrapped: boolean; translateToString(trim?: boolean): string } | undefined
                }
              }
            }
          >
        }
      ).__koloftTerms ?? {}
    for (const t of Object.values(terms)) {
      const wrap = t.element?.closest(sel)
      if (!t.element || !wrap || wrap.getClientRects().length === 0) continue
      if (getComputedStyle(t.element).visibility === 'hidden') continue
      const b = t.buffer.active
      let text = ''
      for (let i = 0; i < b.length; i++) {
        const line = b.getLine(i)
        if (!line) continue
        text += (i === 0 || line.isWrapped ? '' : '\n') + line.translateToString(true)
      }
      return text
    }
    return ''
  }, box)
}

async function koloftExits(page: Page): Promise<string[]> {
  const text = await shownTermText(page, CENTER)
  return [...text.matchAll(/\[fake-(?:claude|codex|agy)\] koloft exit=(\d+)/g)].map((m) => m[1])
}

async function koloftInSession(page: Page, args: string): Promise<string> {
  const before = (await koloftExits(page)).length
  await runIn(page, centerTerm(page), `/koloft ${args}`)
  await expect
    .poll(async () => (await koloftExits(page)).length, {
      timeout: KOLOFT_SHIM_WAITS_UP_TO_60S_ON_A_CLOSE_PLUS_ROOM_MS
    })
    .toBe(before + 1)
  return (await koloftExits(page))[before]
}

const ENDING_A_TURN = 'ENDING A TURN'

async function openCron(page: Page, wsName: string): Promise<Locator> {
  await openMenu(page, page.locator('.ws-head', { hasText: wsName }))
  await page.locator('.menu .mi', { hasText: 'Scheduled jobs' }).click()
  const dlg = page.locator('.modal.cronjobs')
  await expect(dlg).toBeVisible({ timeout: 15_000 })
  return dlg
}

function installAgent(env: E2EEnv, backend: BackendId): void {
  if (backend === 'codex') installCodex(env)
  if (backend === 'agy') {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
  }
}

async function startAgentTab(page: Page, env: E2EEnv, backend: BackendId): Promise<void> {
  if (backend === 'claude' || backend === 'codex') {
    await startLocalSession(page, env, backend)
    return
  }
  const row = wsRows(page, 'ws-a')
  await newSessionInWith(page, 'ws-a', 'Antigravity')
  await expect.poll(() => agySessionCalls(env).length, { timeout: 60_000 }).toBe(1)
  await runIn(page, centerTerm(page), 'warm up')
  await agyConversationOnceFirstTurnEnded(page)
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
}

function agentProcessOf(env: E2EEnv, backend: BackendId): number {
  return backend === 'codex' ? codexCalls(env)[0].pid : agySessionCalls(env)[0].pid
}

async function leaveAProgramRunning(
  page: Page,
  env: E2EEnv,
  backend: BackendId,
  pidFile: string
): Promise<number> {
  const toolCall = backend === 'codex' ? '/sh' : '/bash'
  await runIn(
    page,
    centerTerm(page),
    `${toolCall} perl -e 'use POSIX; exit if fork; POSIX::setsid(); exit if fork; open F, ">", "${pidFile}"; print F $$; close F; open STDIN, "</dev/null"; open STDOUT, ">/dev/null"; open STDERR, ">/dev/null"; exec "${process.execPath}", "-e", "setTimeout(()=>{},6e5)", "${env.home}"'`
  )
  await expect
    .poll(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim(), {
      timeout: 30_000
    })
    .toBeTruthy()
  const leftRunning = Number(fs.readFileSync(pidFile, 'utf8'))
  expect(processAlive(leftRunning)).toBe(true)
  return leftRunning
}

function processOf(env: E2EEnv, backend: BackendId, sessionId: string): number | undefined {
  if (backend === 'claude') return readCalls(env).find((c) => c.sessionId === sessionId)?.pid
  return agySessionCalls(env)[0]?.pid
}

function reportReached(env: E2EEnv, backend: BackendId, parentId: string): string {
  const file = (name: string): string => {
    const p = path.join(env.home, name)
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''
  }
  if (backend === 'claude') return file('fake-claude-peer.jsonl')
  if (backend === 'codex') return file('fake-codex-wire.jsonl')
  return agyTranscriptOf(env, parentId)
}

function parentStartedAgain(env: E2EEnv, backend: BackendId, parentId: string): boolean {
  if (backend === 'agy')
    return agySessionCalls(env).some((c) => c.argv.includes(`--conversation=${parentId}`))
  return true
}

async function aChildWhoseParentTabWasClosed(
  page: Page,
  env: E2EEnv,
  backend: BackendId,
  task = 'report back when done'
): Promise<{ parentId: string; kidTab: string }> {
  await startAgentTab(page, env, backend)
  const parentTab = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
  const sessionOf = async (tab: string): Promise<SessionInfo | undefined> =>
    (await page.evaluate(() => window.api.sessions.list())).find((s) => s.tabId === tab)
  if (backend === 'agy')
    await expect.poll(async () => (await sessionOf(parentTab))?.nativeSessionId).toBeTruthy()
  const parent = (await sessionOf(parentTab))!
  const parentId = parent.nativeSessionId ?? parent.sessionId
  const parentPid =
    backend === 'codex'
      ? undefined
      : processOf(env, backend, backend === 'claude' ? parent.sessionId : parentId)
  if (backend !== 'codex') expect(parentPid).toBeDefined()
  expect(await koloftInSession(page, `session new -- ${task}`)).toBe('0')
  const kidRow = wsGroup(page, 'ws-a').locator(
    `.ws-tab[data-tab-id="${parentTab}"] + .ws-subtabs > .ws-tab`
  )
  await expect(kidRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
  const kidTab = (await kidRow.getAttribute('data-tab-id'))!
  expect((await sessionOf(kidTab))?.backendId).toBe(backend)
  await page.evaluate((tab) => window.api.terminal.kill(tab), parentTab)
  await expect
    .poll(async () =>
      (await page.evaluate(() => window.api.sessions.list())).some(
        (s) => s.alive && s.tabId === parentTab
      )
    )
    .toBe(false)
  if (parentPid) await expect.poll(() => processAlive(parentPid), { timeout: 30_000 }).toBe(false)
  return { parentId, kidTab }
}

test.describe('`koloft` inside a Koloft tab: the command Koloft puts on PATH reaches Koloft and acts for the session it runs in', () => {
  for (const backend of SESSION_BACKENDS)
    test(`koloft cron add from a ${backend} session adds a job to its pinned workspace, shown in Scheduled jobs and in koloft cron list, and show and off find it by its name with spaces given without quotes`, async ({
      env
    }) => {
      test.setTimeout(120_000)
      installAgent(env, backend)
      seedSettings(env, { hintsOff: true })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startAgentTab(page, env, backend)

        expect(
          await koloftInSession(page, 'cron add --name "Nightly tests" --daily 09:00 -- say hi')
        ).toBe('0')
        expect(await koloftInSession(page, 'cron list')).toBe('0')
        expect(await shownTermText(page, CENTER)).toMatch(/^1\. Nightly tests · /m)
        expect(await koloftInSession(page, 'cron off Nightly tests')).toBe('0')
        expect(await koloftInSession(page, 'cron show Nightly tests')).toBe('0')
        expect(await shownTermText(page, CENTER)).toMatch(/^On: no · no next run$/m)

        const dlg = await openCron(page, 'ws-a')
        await expect(
          dlg
            .locator('.job-row')
            .filter({ has: page.locator('.job-name', { hasText: /^Nightly tests$/ }) })
        ).toHaveCount(1)
      } finally {
        await quitAndClose(app)
      }
    })

  for (const backend of SESSION_BACKENDS.filter((b) => b !== 'claude'))
    test(`a web page in the Workbench of a ${backend} session that is not on screen goes when memory turns critical, and loads again by itself when the owner comes back to that session`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      installAgent(env, backend)
      seedSettings(env, { hintsOff: true })
      const server = await startEchoServer()
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startAgentTab(page, env, backend)
        await newWebTab(page)
        await typeInAddressBar(page, server.page('/kept', '<!doctype html><title>kept</title>'))
        await guestByUrl(app, '/kept')
        const stillThere = async (): Promise<boolean> =>
          (await guestContents(app)).some((g) => g.url.includes('/kept'))

        await startSessionIn(page, 'ws-b', { method: 'Claude' })
        expect(await stillThere()).toBe(true)
        fs.writeFileSync(env.launchEnv.KOLOFT_TEST_MACHINE_FILE!, JSON.stringify({ pressure: 4 }))
        await expect.poll(stillThere, { timeout: MEMORY_READ_TWICE_PLUS_ROOM_MS }).toBe(false)
        expect(server.count('/kept')).toBe(1)

        await switchToRow(page, wsRows(page, 'ws-a').first())
        await expect.poll(() => server.count('/kept'), { timeout: 30_000 }).toBe(2)
        await expect.poll(stillThere).toBe(true)
      } finally {
        await quitAndClose(app)
        await server.close()
      }
    })

  for (const backend of SESSION_BACKENDS)
    test(`koloft open and koloft diff from a ${backend} session show a file, then its change as a diff, in that session's Workbench, a source file too, and koloft note reads and adds to its workspace note`, async ({
      env
    }) => {
      test.setTimeout(120_000)
      const appTs = path.join(env.workspaces.a, 'src', 'app.ts')
      fs.mkdirSync(path.dirname(appTs), { recursive: true })
      fs.writeFileSync(appTs, 'export const app = 1\n')
      setupChangeFixture(env.workspaces.a)
      fs.appendFileSync(path.join(env.workspaces.a, 'README.md'), 'a line the agent added\n')
      fs.appendFileSync(appTs, 'export const addedByTheAgent = 2\n')
      const note = notesPath(env, env.workspaces.a)
      fs.mkdirSync(path.dirname(note), { recursive: true })
      fs.writeFileSync(note, 'from the owner')
      installAgent(env, backend)
      seedSettings(env, { hintsOff: true })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startAgentTab(page, env, backend)

        expect(await koloftInSession(page, 'open README.md')).toBe('0')
        await expect(page.locator(WORKBENCH.readingTitle)).toHaveText('README.md')
        await expect(page.locator(WORKBENCH.readingBody)).toContainText('koloft-e2e-alpha')

        const viewMode = page.locator(WORKBENCH.viewSegOn)
        await expect(viewMode).toHaveText('Rendered')
        expect(await koloftInSession(page, 'diff README.md')).toBe('0')
        await expect(viewMode).toHaveText('Diff')
        await expect(page.locator(WORKBENCH.readingBody)).toContainText('a line the agent added')

        expect(await koloftInSession(page, 'open src/app.ts')).toBe('0')
        await expect(page.locator(WORKBENCH.readingTitle)).toHaveText('src/app.ts')
        await expect(page.locator(WORKBENCH.readingBody)).toContainText('export const app = 1')
        expect(await koloftInSession(page, 'diff src/app.ts')).toBe('0')
        await expect(viewMode).toHaveText('Diff')
        await expect(page.locator(WORKBENCH.readingBody)).toContainText('addedByTheAgent')

        expect(await koloftInSession(page, 'note')).toBe('0')
        expect(await shownTermText(page, CENTER)).toContain('from the owner')
        expect(await koloftInSession(page, 'note append from the agent')).toBe('0')
        expect(notesOnDisk(env, env.workspaces.a)).toBe('from the owner\nfrom the agent\n')
      } finally {
        await quitAndClose(app)
      }
    })

  test('koloft session new starts a sibling in the same workspace, named and titled by a short title made from its task, nested under the caller while it is still starting, and leaves the caller on screen; folded, the caller’s row counts the sibling once it asks the owner', async ({
    page,
    env
  }) => {
    test.setTimeout(120_000)
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const callerTabId = await wsRows(page, 'ws-a').first().getAttribute('data-tab-id')
    expect(callerTabId).toBeTruthy()
    const callsBefore = readCalls(env).length
    const caller = wsGroup(page, 'ws-a').locator(`.ws-tab[data-tab-id="${callerTabId}"]`)
    const nested = wsGroup(page, 'ws-a').locator(
      `.ws-tab[data-tab-id="${callerTabId}"] + .ws-subtabs > .ws-tab`
    )
    fs.writeFileSync(path.join(env.home, 'fake-claude-delay'), String(HOLD_KID_BEFORE_IT_BINDS_MS))

    expect(await koloftInSession(page, 'session new -- hello')).toBe('0')

    await expect(nested).toHaveClass(/\bst-pending\b/, { timeout: 30_000 })
    await expect(wsRows(page, 'ws-a')).toHaveCount(2)
    const calls = await waitForCalls(env, callsBefore + 1, 60_000)
    const kid = calls[calls.length - 1]
    expect(kid.argv[kid.argv.indexOf('--name') + 1]).toBe('hello (titled)')
    expect(kid.firstPrompt).toMatch(/\n\nhello$/)
    await expect(nested).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
    await expect(nested.locator('.ws-tab-title', { hasText: /^hello \(titled\)$/ })).toHaveCount(
      1,
      {
        timeout: 30_000
      }
    )
    await expect(wsGroup(page, 'ws-a').locator('.ws-tab.active')).toHaveAttribute(
      'data-tab-id',
      callerTabId!
    )

    const nestedTabId = (await nested.getAttribute('data-tab-id'))!
    await page.evaluate((id) => window.api.terminal.write(id, '/need-approval\r'), nestedTabId)
    await expect(nested.locator('.ws-tab-unread:not(.just-done)')).toHaveCount(1, {
      timeout: 30_000
    })
    await caller.locator('.ws-tab-fold').click()
    await expect(nested).toHaveCount(0)
    await expect(caller.locator('.ws-unread-count')).toHaveText('1')
    await expect(caller.locator('.ws-tab-parked:not(.ws-unread-count)')).toHaveText('1')
    await caller.locator('.ws-tab-fold').click()
    await expect(nested).toHaveCount(1)
    await expect(caller.locator('.ws-tab-parked')).toHaveCount(0)
  })

  test('koloft session new whose title takes Assist longer than the shim’s 10 s wait for other verbs still answers that it started the session, under the name Assist gave', async ({
    env
  }) => {
    test.setTimeout(120_000)
    env.launchEnv.KOLOFT_ASSIST_TIMEOUT_MS = String(ASSIST_GIVES_UP_WELL_AFTER_THE_SLOW_TITLE_MS)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      const callsBefore = readCalls(env).length
      fs.writeFileSync(path.join(env.home, 'fake-claude-assist-reply'), 'Slow title\n')
      fs.writeFileSync(
        path.join(env.home, 'fake-claude-assist-ms'),
        String(ASSIST_TITLES_PAST_THE_SHIMS_TEN_SECONDS_MS)
      )

      expect(await koloftInSession(page, 'session new -- hello')).toBe('0')

      expect(await shownTermText(page, CENTER)).toMatch(
        /Started (?:\w+ )*session "Slow title" in a new tab/
      )
      const calls = await waitForCalls(env, callsBefore + 1, 60_000)
      const kid = calls[calls.length - 1]
      expect(kid.argv[kid.argv.indexOf('--name') + 1]).toBe('Slow title')
    } finally {
      await quitAndClose(app)
    }
  })

  test('a second koloft session new whose task gets the same title, run while the first sibling has not started yet, names its sibling with a number, so SendMessage tells the two apart', async ({
    page,
    env
  }) => {
    test.setTimeout(120_000)
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const callsBefore = readCalls(env).length
    fs.writeFileSync(
      path.join(env.home, 'fake-claude-delay'),
      String(FIRST_SIBLING_STILL_STARTING_MS)
    )

    expect(await koloftInSession(page, 'session new -- hello')).toBe('0')
    expect(await koloftInSession(page, 'session new -- hello')).toBe('0')

    const calls = await waitForCalls(env, callsBefore + 2, 60_000)
    const names = calls.slice(-2).map((c) => c.argv[c.argv.indexOf('--name') + 1])
    expect(names.sort()).toEqual(['hello (titled)', 'hello (titled) 2'])
  })

  test('koloft session list gives every open session’s transcript, Claude, Codex and Antigravity alike, as a file on this Mac that holds what the session was asked', async ({
    env
  }) => {
    test.setTimeout(180_000)
    installCodex(env)
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a', { method: 'Claude' })
      const children = [
        { label: 'Codex', backend: 'codex', marker: 'codex-marker' },
        { label: 'Antigravity', backend: 'agy', marker: 'agy-marker' }
      ] as const
      for (const { backend, marker } of children)
        expect(await koloftInSession(page, `session new --backend ${backend} -- ${marker}`)).toBe(
          '0'
        )
      await expect(wsRows(page, 'ws-a')).toHaveCount(3, { timeout: 60_000 })

      const listed = async (): Promise<Record<string, string>> => {
        await koloftInSession(page, 'session list')
        const text = await shownTermText(page, CENTER)
        const lastList = text.slice(text.lastIndexOf('(you) · Claude'))
        const found: Record<string, string> = {}
        for (const m of lastList.matchAll(
          /· (Claude|Codex|Antigravity) · .*· transcript: (\S+)$/gm
        ))
          found[m[1]] = m[2]
        return found
      }
      const holds = (file: string | undefined, words: string): boolean =>
        !!file && fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(words)
      await expect
        .poll(
          async () => {
            const files = await listed()
            return [
              fs.existsSync(files.Claude ?? ''),
              ...children.map(({ label, marker }) => holds(files[label], marker))
            ]
          },
          { timeout: 90_000, intervals: [3_000] }
        )
        .toEqual([true, true, true])
    } finally {
      await quitAndClose(app)
    }
  })

  for (const backend of SESSION_BACKENDS)
    test(`koloft session read of a ${backend} session, run from a Claude session beside it, prints the question the owner answered in its tab where it was asked: its words, its options, then what the owner picked`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      installAgent(env, backend)
      seedSettings(env, { hintsOff: true })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startAgentTab(page, env, backend)
        const tab = (await wsRows(page, 'ws-a').getAttribute('data-tab-id'))!
        await aClaudeSessionBesideItReadsTheQuestionTheOwnerAnswered(page, 'ws-a', tab, backend)
      } finally {
        await quitAndClose(app)
      }
    })

  test('with Codex switched off in Settings ▸ Sessions, koloft session new --backend codex and a new Codex tab both start nothing and say Codex is turned off', async ({
    env
  }) => {
    test.setTimeout(180_000)
    installCodex(env)
    seedSettings(env, {
      hintsOff: true,
      sessionMethods: {
        defaultBackend: 'claude',
        enabled: { claude: true, codex: false, agy: true }
      }
    })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      expect(await koloftInSession(page, 'session new --backend codex -- hello')).not.toBe('0')
      expect((await shownTermText(page, CENTER)).replace(/\s+/g, '')).toContain(
        'CodexisturnedoffinSettings▸Sessions'
      )
      const refusal = await page.evaluate(async (cwd) => {
        try {
          await window.api.terminal.create({ kind: 'codex', cwd })
          return ''
        } catch (e) {
          return String(e)
        }
      }, env.workspaces.a)
      expect(refusal).toContain('Codex is turned off in Settings ▸ Sessions')
      await expect(wsRows(page, 'ws-a')).toHaveCount(1)
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0031
  test('a Claude child started by koloft session new has its reply-language hook start from the owner’s last words to its starter, not from its own task', async ({
    page,
    env
  }) => {
    const ownerWords = 'make the sidebar a little darker'
    const saidFiles = (): string[] => {
      const dir = path.join(env.userData, 'hook-sessions')
      return fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.said'))
        .map((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim())
    }
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const callerTabId = await wsRows(page, 'ws-a').first().getAttribute('data-tab-id')
    const kid = wsGroup(page, 'ws-a').locator(
      `.ws-tab[data-tab-id="${callerTabId}"] + .ws-subtabs > .ws-tab`
    )
    await runIn(page, centerTerm(page), ownerWords)
    await expect.poll(saidFiles, { timeout: 30_000 }).toEqual([ownerWords])
    expect(await koloftInSession(page, 'session new -- hello')).toBe('0')
    await expect(kid).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
    expect(saidFiles()).toEqual([ownerWords, ownerWords])
  })

  // CC§17
  test('a Claude child whose task starts with a command Claude Code does not know works on it all the same: Koloft sends it the whole task once more as a message, with the handover beside it', async ({
    page,
    env
  }) => {
    test.setTimeout(120_000)
    const TASK = '/nosuch the docs'
    const sentAgain = (): string[] => {
      const taken = path.join(env.home, 'fake-claude-peer.jsonl')
      if (!fs.existsSync(taken)) return []
      return fs
        .readFileSync(taken, 'utf8')
        .split('\n')
        .filter((l) => l.includes(TASK))
        .map((l) => (JSON.parse(l) as { message: { content: string } }).message.content)
    }
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const callerTabId = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
    const callerId = (await boundSessionId(page, callerTabId))!
    expect(await koloftInSession(page, `session new -- ${TASK}`)).toBe('0')
    await expect.poll(sentAgain, { timeout: 60_000 }).toHaveLength(1)
    expect(sentAgain()[0]).toContain(`>\n${TASK}\n`)

    const kid = readCalls(env).find((c) => c.firstPrompt === TASK)!
    await claudeIsToldTheHandoverOnce(
      transcriptFile(env.home, env.workspaces.a, kid.sessionId),
      callerId
    )
  })

  // CODEX§17
  test('a Codex session started by koloft session new --name in a Codex session is nested under it, titled by that name, which Koloft gives its thread with thread/name/set, and the reply that ends its first turn, which it never sent back itself, is handed to its starter, so that turn leaves no mark on its row; a turn the owner types into it leaves one', async ({
    env
  }) => {
    test.setTimeout(120_000)
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await newSessionInWith(page, 'ws-a', 'Codex')
      const caller = wsRows(page, 'ws-a')
      await expect(caller).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const callerTabId = await caller.getAttribute('data-tab-id')

      expect(await koloftInSession(page, 'session new --name kid-codex -- hello')).toBe('0')

      const kid = wsGroup(page, 'ws-a').locator(
        `.ws-tab[data-tab-id="${callerTabId}"] + .ws-subtabs > .ws-tab`
      )
      await expect(kid).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      await expect(wsRows(page, 'ws-a')).toHaveCount(2)
      await expect(kid.locator('.ws-tab-title', { hasText: /^kid-codex$/ })).toHaveCount(1)
      const wire = path.join(env.home, 'fake-codex-wire.jsonl')
      const wireText = (): string => (fs.existsSync(wire) ? fs.readFileSync(wire, 'utf8') : '')
      await expect
        .poll(wireText, { timeout: 60_000 })
        .toMatch(
          /"thread\/queue\/add".+\(From the session \\".+\\", id \S+:\) Codex fixture answered: /
        )
      expect(wireText()).toMatch(/"thread\/name\/set".*"name":"kid-codex"/)
      const kidTab = (await kid.getAttribute('data-tab-id'))!
      const kidMark = async (): Promise<string | undefined> =>
        (await pendingAttention(page)).find((e) => e.tabId === kidTab)?.kind
      await expect(kid).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      expect(await kidMark()).toBeUndefined()
      await page.evaluate(
        ([tab, line]) => window.api.terminal.write(tab, line + '\r'),
        [kidTab, 'what the owner typed here']
      )
      await expect.poll(kidMark, { timeout: 60_000 }).toBe('turn-done')
    } finally {
      await quitAndClose(app)
    }
  })

  for (const backend of SESSION_BACKENDS)
    test(`a ${backend} child${backend === 'codex' ? '' : ', started on a /<skill> task that stays its first words and told once who started it,'} reports to the ${backend} session that started it after that session’s tab was closed: koloft session send with the id from its first message starts the parent again and delivers the report marked with who sent it`, async ({
      env
    }) => {
      test.setTimeout(120_000)
      installAgent(env, backend)
      seedSettings(env, { hintsOff: true })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const { parentId, kidTab } = await aChildWhoseParentTabWasClosed(
          page,
          env,
          backend,
          backend === 'codex' ? undefined : TASK_THAT_RUNS_A_SKILL
        )
        if (backend !== 'codex')
          await itsSkillRunsAndItKnowsWhoStartedIt(page, env, {
            backend,
            tabId: kidTab,
            parentId,
            remote: false
          })
        await page.evaluate(
          ([tab, line]) => window.api.terminal.write(tab, line + '\r'),
          [kidTab, `/koloft session send ${parentId} all done`]
        )
        await expect
          .poll(() => reportReached(env, backend, parentId), { timeout: 60_000 })
          .toMatch(/\(From the session \\".+\\", id \S+:\) all done/)
        expect(parentStartedAgain(env, backend, parentId)).toBe(true)
      } finally {
        await quitAndClose(app)
      }
    })

  for (const backend of SESSION_BACKENDS)
    test(`a ${backend} child whose closed ${backend} starter cannot be started again hears from Koloft, once for each message it sent there, that it could not be delivered and why, also after the turns those notices start end, and session-troubles.log says so`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      installAgent(env, backend)
      seedSettings(env, { hintsOff: true })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const { parentId, kidTab } = await aChildWhoseParentTabWasClosed(page, env, backend)
        await hearsOnceOfEachMessageItsClosedStarterNeverGot(page, env, {
          backend,
          tabId: kidTab,
          parentId,
          remote: false
        })
      } finally {
        await quitAndClose(app)
      }
    })

  test('when a message to a closed Claude session fails, the session that sent it is told in the tab a restart has moved it to meanwhile, and the new conversation a /clear has put in a sender’s tab meanwhile is not told', async ({
    env
  }) => {
    test.setTimeout(240_000)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const opened = async (ws: string): Promise<{ tab: string; id: string }> => {
        await startSessionIn(page, ws)
        const row = page.locator('.ws .ws-tab.active[data-tab-id]')
        await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        const tab = (await row.getAttribute('data-tab-id'))!
        return { tab, id: (await boundSessionId(page, tab))! }
      }
      const target = await opened('ws-a')
      await page.evaluate((tab) => window.api.terminal.kill(tab), target.tab)
      const itsPid = processOf(env, 'claude', target.id)!
      await expect.poll(() => processAlive(itsPid), { timeout: 30_000 }).toBe(false)
      const cleared = await opened('ws-a')
      const restarted = await opened('ws-b')

      const hang = path.join(env.home, 'fake-claude-hang')
      fs.writeFileSync(hang, 'silently')
      for (const { tab } of [cleared, restarted])
        expect(await koloftInTab(page, tab, `session send ${target.id} hello`)).toBe('0')
      const hung = (): number | undefined =>
        readCalls(env).find((c) => resumedId(c) === target.id)?.pid
      await expect.poll(hung, { timeout: 30_000 }).toBeDefined()
      fs.rmSync(hang)

      await typeIn(page, cleared.tab, '/clear\r')
      await expect
        .poll(
          async () => ((await boundSessionId(page, cleared.tab)) ?? cleared.id) !== cleared.id,
          {
            timeout: 30_000
          }
        )
        .toBe(true)
      await triggerRestart(app)
      const movedTo = (): Promise<string | undefined> =>
        page.evaluate(
          ({ tab, id }) =>
            window.api.sessions
              .list()
              .then((all) => all.find((s) => s.alive && s.sessionId === id && s.tabId !== tab))
              .then((s) => s?.tabId),
          restarted
        )
      await expect.poll(movedTo, { timeout: 60_000 }).toBeDefined()
      const newTab = rowOfTab(page, (await movedTo())!)
      await expect(newTab).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })

      killSession(hung()!, env)
      const itReads = transcriptFile(env.home, env.workspaces.b, restarted.id)
      const notDelivered = '[Koloft] Could not deliver to '
      await expect
        .poll(
          () => koloftMessagesIn(itReads).read.filter((said) => said.includes(notDelivered)).length,
          { timeout: 60_000 }
        )
        .toBe(1)
      await expect(newTab).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      expect(reportReached(env, 'claude', '').split(notDelivered)).toHaveLength(2)
    } finally {
      await quitAndClose(app)
    }
  })

  test('messages another session sends a closed Claude session with koloft session send while it still opens from the owner’s click on its row are answered that they go once it is ready, arrive once each in the order they were sent, and start no second Claude for it', async ({
    env
  }) => {
    test.setTimeout(180_000)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startAgentTab(page, env, 'claude')
      const target = readCalls(env)[0]
      const targetTab = (await wsRows(page, 'ws-a').getAttribute('data-tab-id'))!
      await page.evaluate((tab) => window.api.terminal.kill(tab), targetTab)
      const closedRow = wsRows(page, 'ws-a')
      await expect(closedRow).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await expect.poll(() => processAlive(target.pid), { timeout: 30_000 }).toBe(false)

      await startSessionIn(page, 'ws-b')
      const senderRow = wsRows(page, 'ws-b')
      await expect(senderRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const senderTab = (await senderRow.getAttribute('data-tab-id'))!
      const startedAgain = (): number =>
        readCalls(env).filter((c) => resumedId(c) === target.sessionId).length
      expect(startedAgain()).toBe(0)

      fs.writeFileSync(
        path.join(env.home, 'fake-claude-delay'),
        String(STILL_OPENING_WHILE_TWO_MESSAGES_ARE_SENT_MS)
      )
      await closedRow.click()
      await expect.poll(startedAgain, { timeout: 30_000 }).toBe(1)

      const sent = ['first message', 'second message']
      const repliedLater = async (): Promise<number> =>
        [
          ...(await terminalText(page, senderTab))
            .replace(/\s+/g, ' ')
            .matchAll(/Will deliver when .+? is ready\./g)
        ].length
      for (const [i, words] of sent.entries()) {
        await page.evaluate(
          ([tab, line]) => window.api.terminal.write(tab, line + '\r'),
          [senderTab, `/koloft session send ${target.sessionId} ${words}`]
        )
        await expect.poll(repliedLater, { timeout: 10_000 }).toBe(i + 1)
      }
      expect(reportReached(env, 'claude', target.sessionId)).toBe('')

      const arrived = (): string[] =>
        [
          ...reportReached(env, 'claude', target.sessionId).matchAll(
            /\(From the session \\".+?\\", id \S+:\) (first message|second message)/g
          )
        ].map((m) => m[1])
      await expect.poll(arrived, { timeout: 60_000 }).toContain('second message')
      await expect(closedRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      expect(arrived()).toEqual(sent)
      expect(startedAgain()).toBe(1)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§34
  test('a codex child’s report whose turn has just begun in the reopened codex parent when that parent’s app-server dies is sent again, once, after Koloft starts a new app-server and the parent’s screen joins it, and the parent answers it', async ({
    env
  }) => {
    test.setTimeout(120_000)
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    fs.writeFileSync(path.join(env.home, 'fake-codex-reconnects'), '')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const { parentId, kidTab } = await aChildWhoseParentTabWasClosed(page, env, 'codex')
      fs.writeFileSync(path.join(env.home, 'fake-codex-server-dies-on'), ':) all done')
      await page.evaluate(
        ([tab, line]) => window.api.terminal.write(tab, line + '\r'),
        [kidTab, `/koloft session send ${parentId} all done`]
      )
      const wire = (): CodexWireLine[] => fakeCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')
      const report = /^\(From the session ".+", id \S+:\) all done$/
      const answered = /^Codex fixture answered: \(From the session ".+", id \S+:\) all done$/
      await expect
        .poll(() => codexAnswers(wire()).filter((text) => answered.test(text)), {
          timeout: 60_000
        })
        .toHaveLength(1)
      expect(
        fakeCodexLog<{ text: string }>(env, 'fake-codex-server-deaths.jsonl').map((d) =>
          report.test(d.text)
        )
      ).toEqual([true])
      expect(fakeCodexLog(env, 'fake-codex-reconnects.jsonl')).toEqual([
        expect.objectContaining({ sessionId: parentId })
      ])
      expect(
        wire().filter(
          ({ frame }) =>
            frame.method === 'thread/queue/add' &&
            JSON.stringify(frame.params).includes(':) all done')
        )
      ).toHaveLength(2)
    } finally {
      await quitAndClose(app)
    }
  })

  test('a codex child reports to the codex worktree session that started it after that session’s tab was closed and its untouched worktree went with it: koloft session send makes the worktree again in place and delivers the report', async ({
    env
  }) => {
    test.setTimeout(120_000)
    installCodex(env)
    gitInit(env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const dlg = await openWorktreeSession(page, 'ws-a')
      await dlg.locator('input').fill('reports-here')
      await chooseBackend(page, 'Codex')
      const parentRow = wsRows(page, 'ws-a').first()
      await expect(parentRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const parentTab = (await parentRow.getAttribute('data-tab-id'))!
      const parent = (await page.evaluate(() => window.api.sessions.list())).find(
        (s) => s.tabId === parentTab
      )!
      const parentId = parent.nativeSessionId ?? parent.sessionId
      const tree = parent.cwd
      expect(tree).not.toBe(env.workspaces.a)

      expect(await koloftInSession(page, 'session new -- report back when done')).toBe('0')
      const kidRow = wsGroup(page, 'ws-a').locator(
        `.ws-tab[data-tab-id="${parentTab}"] + .ws-subtabs > .ws-tab`
      )
      await expect(kidRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const kidTab = (await kidRow.getAttribute('data-tab-id'))!

      await page.evaluate((tab) => window.api.terminal.kill(tab), parentTab)
      await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)
      await page.evaluate(
        ([tab, line]) => window.api.terminal.write(tab, line + '\r'),
        [kidTab, `/koloft session send ${parentId} all done`]
      )
      const wire = path.join(env.home, 'fake-codex-wire.jsonl')
      await expect
        .poll(() => fs.readFileSync(wire, 'utf8'), { timeout: 60_000 })
        .toMatch(/\(From the session \\".+\\", id \S+:\) all done/)
      expect(fs.existsSync(tree)).toBe(true)
    } finally {
      await quitAndClose(app)
    }
  })

  test('an agy session that koloft session new starts in a folder agy never trusted gets past agy’s trust question with nobody at its terminal', async ({
    env
  }) => {
    test.setTimeout(120_000)
    installAgy(env)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a', { method: 'Claude' })

      expect(
        await koloftInSession(page, 'session new --workspace ws-b --backend agy -- hello')
      ).toBe('0')

      await expect(wsRows(page, 'ws-b').first()).toHaveClass(/\bst-waiting\b/, {
        timeout: 60_000
      })
    } finally {
      await quitAndClose(app)
    }
  })

  test('koloft session new --workspace starts the sibling in another sidebar workspace, as a top-level row there', async ({
    page,
    env
  }) => {
    test.setTimeout(120_000)
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const callsBefore = readCalls(env).length

    expect(await koloftInSession(page, 'session new --workspace ws-b --name kid -- hello')).toBe(
      '0'
    )

    await expect(wsRows(page, 'ws-b')).toHaveCount(1, { timeout: 60_000 })
    const calls = await waitForCalls(env, callsBefore + 1, 60_000)
    expect(calls[calls.length - 1].cwd).toMatch(/\/ws-b$/)
    await expect(wsRows(page, 'ws-a')).toHaveCount(1)
    await expect(wsGroup(page, 'ws-b').locator('.ws-tabs > .ws-tab')).toHaveCount(1)
  })

  test("koloft in a session's Workbench shell acts for the session that owns the shell", async ({
    app,
    page
  }) => {
    test.setTimeout(180_000)
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    await openSessionTerminal(app, page)

    await runIn(page, panelTerm(page), 'koloft help; echo "help-exit=$?"')
    await expect
      .poll(async () => /help-exit=(\d+)/.exec(await shownTermText(page, PANEL))?.[1], {
        timeout: KOLOFT_SHIM_WAITS_UP_TO_60S_ON_A_CLOSE_PLUS_ROOM_MS
      })
      .toBe('0')
  })

  test('koloft session close refuses while the worktree holds uncommitted work, then closes the session for good: tab, row, worktree and branch, even when removing the worktree takes longer than a few seconds', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const fx = setupGitFixture(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      const dlg = await openWorktreeSession(page, 'repo')
      await dlg.getByRole('textbox').click()
      await page.keyboard.type('done')
      await page.keyboard.press('Enter')
      const rows = wsRows(page, 'repo')
      await expect(rows).toHaveCount(1, { timeout: 60_000 })
      await expect(rows).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const tree = path.join(fx.clone, '.claude', 'worktrees', 'done')
      await expect.poll(() => fs.existsSync(path.join(tree, 'NOTES.md'))).toBe(true)

      expect(await koloftInSession(page, 'session close')).toBe('1')
      expect(await shownTermText(page, CENTER)).toContain('nothing was closed')
      await expect(rows).toHaveCount(1)
      expect(fs.existsSync(tree)).toBe(true)

      fs.rmSync(path.join(tree, 'NOTES.md'))
      installStallingGit(env, {
        root: fx.clone,
        subcommand: 'worktree',
        verb: 'remove',
        lastArg: tree,
        ms: A_WORKTREE_REMOVAL_SLOWER_THAN_A_QUICK_GIT_CALL_MS
      })
      await runIn(page, centerTerm(page), '/koloft session close')
      await expect(rows).toHaveCount(0, { timeout: 30_000 })
      await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)
      await expectBranchGone(fx.clone, 'worktree-done')
      expect(runGit(fx.clone, 'worktree', 'list')).not.toContain('done')
    } finally {
      await quitAndClose(app)
    }
  })

  test('koloft session close right after koloft session stop on a scheduled run waits while Koloft is still deleting the run’s worktree, then closes it on the first try: row, worktree and branch; a run still open closes the same way with no stop first', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const fx = setupGitFixture(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      const dlg = await openWorktreeSession(page, 'repo')
      await dlg.getByRole('textbox').click()
      await page.keyboard.type('caller')
      await page.keyboard.press('Enter')
      const rows = wsRows(page, 'repo')
      await expect(rows).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })

      expect(await koloftInSession(page, 'cron add --name tidy --daily 09:00 -- hello')).toBe('0')
      expect(await koloftInSession(page, 'cron run tidy')).toBe('0')
      const runRow = rows.filter({ has: page.locator('.ws-tab-cron') })
      await expect(runRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const run = readCalls(env).find((c) => c.argv[c.argv.indexOf('-w') + 1]?.startsWith('tidy-'))!
      const wt = run.argv[run.argv.indexOf('-w') + 1]
      const tree = path.join(fx.clone, '.claude', 'worktrees', wt)

      const halfWay = installHalfWayWorktreeRemoval(
        env,
        wt,
        A_REMOVAL_STILL_DELETING_WHEN_CLOSE_ASKS_MS
      )
      expect(await koloftInSession(page, `session stop ${run.sessionId}`)).toBe('0')
      await expect.poll(() => fs.existsSync(halfWay), { timeout: 30_000 }).toBe(true)
      expect(await koloftInSession(page, `session close ${run.sessionId}`)).toBe('0')
      await expect(runRow).toHaveCount(0, { timeout: 30_000 })
      expect(fs.existsSync(tree)).toBe(false)
      await expectBranchGone(fx.clone, `worktree-${wt}`)
      await expect(rows).toHaveCount(1)

      const before = readCalls(env).length
      expect(await koloftInSession(page, 'cron run tidy')).toBe('0')
      const next = (await waitForCalls(env, before + 1))[before]
      const nextWt = next.argv[next.argv.indexOf('-w') + 1]
      const nextTree = path.join(fx.clone, '.claude', 'worktrees', nextWt)
      await expect(runRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      expect(await koloftInSession(page, `session close ${next.sessionId}`)).toBe('0')
      await expect(runRow).toHaveCount(0, { timeout: 30_000 })
      await expect.poll(() => fs.existsSync(nextTree), { timeout: 30_000 }).toBe(false)
      await expectBranchGone(fx.clone, `worktree-${nextWt}`)
    } finally {
      await quitAndClose(app)
    }
  })

  test('koloft session close in a worktree session that Koloft resumed from the repo root after a restart still removes its worktree and branch', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const fx = setupGitFixture(env)
    const tree = path.join(fx.clone, '.claude', 'worktrees', 'again')
    const before = await launchApp(env)
    try {
      const page = await before.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      const dlg = await openWorktreeSession(page, 'repo')
      await dlg.getByRole('textbox').click()
      await page.keyboard.type('again')
      await page.keyboard.press('Enter')
      await expect(wsRows(page, 'repo')).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
    } finally {
      await quitAndClose(before)
    }

    const after = await launchApp(env)
    try {
      const page = await after.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      const rows = wsRows(page, 'repo')
      await expect(rows).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const resumed = readCalls(env).at(-1)!
      expect(resumed.argv).toContain('--resume')
      expect(resumed.cwd).toBe(fs.realpathSync(fx.clone))

      fs.rmSync(path.join(tree, 'NOTES.md'), { force: true })
      await runIn(page, centerTerm(page), '/koloft session close')
      await expect(rows).toHaveCount(0, { timeout: 30_000 })
      await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)
      await expectBranchGone(fx.clone, 'worktree-again')
    } finally {
      await quitAndClose(after)
    }
  })

  test('koloft session close <child> closes a session the caller started in a worktree, only once nothing in it would be lost, and leaves the caller open', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const fx = setupGitFixture(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      const dlg = await openWorktreeSession(page, 'repo')
      await dlg.getByRole('textbox').click()
      await page.keyboard.type('parent')
      await page.keyboard.press('Enter')
      const rows = wsRows(page, 'repo')
      await expect(rows).toHaveCount(1, { timeout: 60_000 })
      await expect(rows).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const callerTabId = await rows.getAttribute('data-tab-id')
      expect(await koloftInSession(page, 'session new -w kid --name kid -- hello')).toBe('0')
      await expect(rows).toHaveCount(2, { timeout: 60_000 })
      const child = rows.and(page.locator(`.ws-tab:not([data-tab-id="${callerTabId}"])`))
      await expect(child).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const childTabId = await child.getAttribute('data-tab-id')
      const tree = path.join(fx.clone, '.claude', 'worktrees', 'kid')
      expect(fs.existsSync(tree)).toBe(true)

      fs.writeFileSync(path.join(tree, 'left-behind.txt'), 'not committed')
      expect(await koloftInSession(page, `session close ${childTabId}`)).toBe('1')
      expect(await shownTermText(page, CENTER)).toContain('left-behind.txt')
      await expect(rows).toHaveCount(2)

      fs.rmSync(path.join(tree, 'left-behind.txt'))
      expect(await koloftInSession(page, `session close ${childTabId}`)).toBe('0')
      await expect(rows).toHaveCount(1, { timeout: 30_000 })
      await expect(rows).toHaveAttribute('data-tab-id', callerTabId!)
      await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)
      await expectBranchGone(fx.clone, 'worktree-kid')
    } finally {
      await quitAndClose(app)
    }
  })

  test('koloft session close <child> whose worktree git cannot delete is refused in the answer, in git’s own words, with the commands that finish it, and is not told a second time to the caller that started it; once they ran, closing again works', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const fx = setupGitFixture(env)
    fs.appendFileSync(path.join(fx.clone, '.git', 'info', 'exclude'), 'node_modules/\n')
    const app = await launchApp(env)
    const readOnly = path.join(fx.clone, '.claude', 'worktrees', 'kid', 'node_modules', 'ro')
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      const dlg = await openWorktreeSession(page, 'repo')
      await dlg.getByRole('textbox').click()
      await page.keyboard.type('parent')
      await page.keyboard.press('Enter')
      const rows = wsRows(page, 'repo')
      await expect(rows).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const callerTabId = await rows.getAttribute('data-tab-id')
      expect(await koloftInSession(page, 'session new -w kid --name kid -- hello')).toBe('0')
      await expect(rows).toHaveCount(2, { timeout: 60_000 })
      const child = rows.and(page.locator(`.ws-tab:not([data-tab-id="${callerTabId}"])`))
      await expect(child).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const childTabId = await child.getAttribute('data-tab-id')
      fs.mkdirSync(readOnly, { recursive: true })
      fs.writeFileSync(path.join(readOnly, 'pkg.js'), 'ignored')
      fs.chmodSync(readOnly, 0o555)

      expect(await koloftInSession(page, `session close ${childTabId}`)).toBe('1')
      const answer = (await shownTermText(page, CENTER)).replace(/\s/g, '')
      expect(answer).toContain('Koloftcouldnotfinishclosingkid.')
      expect(answer).toContain('Permissiondenied')
      expect(answer).toContain('Tofinishbyhand,run:chmod')
      await expect(rows).toHaveCount(2, { timeout: 30_000 })

      fs.chmodSync(readOnly, 0o755)
      fs.rmSync(path.join(fx.clone, '.claude', 'worktrees', 'kid'), { recursive: true })
      runGit(fx.clone, 'branch', '-D', 'worktree-kid')
      expect(await koloftInSession(page, 'session close kid')).toBe('0')
      expect(await shownTermText(page, CENTER)).toContain('Closed "kid" for good')
      expect(handedFromKoloft(env).join('\n')).not.toContain('could not finish closing')
      await expect(rows).toHaveCount(1, { timeout: 30_000 })
      expect(runGit(fx.clone, 'branch', '--list', 'worktree-kid').trim()).toBe('')
    } finally {
      if (fs.existsSync(readOnly)) fs.chmodSync(readOnly, 0o755)
      await quitAndClose(app)
    }
  })

  test('koloft session close also stops the background program the session left running and closes the ended session it started, worktree and branch too; stopping that one with koloft session stop told the session that started it nothing', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const fx = setupGitFixture(env)
    const pidFile = path.join(env.home, 'left-running.pid')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      const dlg = await openWorktreeSession(page, 'repo')
      await dlg.getByRole('textbox').click()
      await page.keyboard.type('parent')
      await page.keyboard.press('Enter')
      const rows = wsRows(page, 'repo')
      await expect(rows).toHaveCount(1, { timeout: 60_000 })
      await expect(rows).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const callerTabId = await rows.getAttribute('data-tab-id')
      const parentTree = path.join(fx.clone, '.claude', 'worktrees', 'parent')
      await expect.poll(() => fs.existsSync(path.join(parentTree, 'NOTES.md'))).toBe(true)
      fs.rmSync(path.join(parentTree, 'NOTES.md'))

      expect(await koloftInSession(page, 'session new -w kid --name kid -- hello')).toBe('0')
      await expect(rows).toHaveCount(2, { timeout: 60_000 })
      const child = rows.and(page.locator(`.ws-tab:not([data-tab-id="${callerTabId}"])`))
      await expect(child).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const kid = readCalls(env).find((c) => c.argv.includes('kid'))!
      expect(await koloftInSession(page, `session stop ${kid.sessionId}`)).toBe('0')
      await expect(child).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      const kidTree = path.join(fx.clone, '.claude', 'worktrees', 'kid')
      expect(fs.existsSync(kidTree)).toBe(true)

      const parentSession = readCalls(env)[0].sessionId
      await runIn(
        page,
        centerTerm(page),
        `/sh CLAUDE_CODE_SESSION_ID=${parentSession} nohup '${process.execPath}' -e 'setTimeout(()=>{},6e5)' '${env.home}' >/dev/null 2>&1 & echo $! > '${pidFile}'`
      )
      await expect
        .poll(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8'))
        .toBeTruthy()
      const leftRunning = Number(fs.readFileSync(pidFile, 'utf8'))
      expect(processAlive(leftRunning)).toBe(true)
      expect(reportReached(env, 'claude', '')).not.toContain('ended unexpectedly')

      expect(await koloftInSession(page, 'session close')).toBe('0')
      expect(await shownTermText(page, CENTER)).toContain(
        'Also closing the ended sessions it started:'
      )
      await expect(rows).toHaveCount(0, { timeout: 60_000 })
      await expect.poll(() => fs.existsSync(kidTree), { timeout: 30_000 }).toBe(false)
      await expect.poll(() => fs.existsSync(parentTree), { timeout: 30_000 }).toBe(false)
      await expectBranchGone(fx.clone, 'worktree-*')
      await expect.poll(() => processAlive(leftRunning), { timeout: 30_000 }).toBe(false)
    } finally {
      if (fs.existsSync(pidFile)) killSession(Number(fs.readFileSync(pidFile, 'utf8')), env)
      await quitAndClose(app)
    }
  })

  for (const backend of SESSION_BACKENDS.filter((b) => b !== 'claude'))
    test(`a program a ${backend} session's command left running on its own shows on that session's row, and koloft session close stops it`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      installAgent(env, backend)
      seedSettings(env, { hintsOff: true })
      const pidFile = path.join(env.home, 'left-running.pid')
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startAgentTab(page, env, backend)
        const row = wsRows(page, 'ws-a')
        await expect(row).toHaveCount(1)

        const leftRunning = await leaveAProgramRunning(page, env, backend, pidFile)

        const badge = row.locator('.ws-tab-parked')
        await expect(badge).toHaveText('⏸ 1', { timeout: ONE_LEFTOVER_SCAN_ROUND_AND_ROOM_MS })
        await badge.click()
        await expect(page.locator('.tbu-pop.parked .parked-line')).toHaveText(
          /^left running · node -e /
        )
        await page.keyboard.press('Escape')

        await runIn(page, centerTerm(page), '/koloft session close')
        await expect(row).toHaveCount(0, { timeout: 30_000 })
        await expect.poll(() => processAlive(leftRunning), { timeout: 30_000 }).toBe(false)
      } finally {
        if (fs.existsSync(pidFile)) killSession(Number(fs.readFileSync(pidFile, 'utf8')), env)
        await quitAndClose(app)
      }
    })

  for (const backend of SESSION_BACKENDS.filter((b) => b !== 'claude'))
    test(`an idle ${backend} tab whose command left a program running on its own does not go to sleep, and sleeps once that program ends`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      installAgent(env, backend)
      env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
      env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
      seedSettings(env, { hintsOff: true })
      const pidFile = path.join(env.home, 'left-running.pid')
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startAgentTab(page, env, backend)
        const agent = agentProcessOf(env, backend)
        const row = wsRows(page, 'ws-a')
        const leftRunning = await leaveAProgramRunning(page, env, backend, pidFile)
        await expect(row.locator('.ws-tab-parked')).toHaveText('⏸ 1', {
          timeout: ONE_LEFTOVER_SCAN_ROUND_AND_ROOM_MS
        })

        await startSessionIn(page, 'ws-b', { method: 'Claude' })
        await row.click()
        await wsRows(page, 'ws-b').first().click()
        await expect(row).toHaveClass(/\bst-idle\b/, { timeout: 30_000 })
        await page.waitForTimeout(SEVERAL_IDLE_TABS_WOULD_HAVE_SLEPT_MS)
        expect(processAlive(agent)).toBe(true)

        killSession(leftRunning, env)
        await expect
          .poll(() => processAlive(agent), { timeout: ONE_LEFTOVER_SCAN_ROUND_AND_ROOM_MS })
          .toBe(false)
        expect(await termIds(page)).toContain(await row.getAttribute('data-tab-id'))
      } finally {
        if (fs.existsSync(pidFile)) killSession(Number(fs.readFileSync(pidFile, 'utf8')), env)
        await quitAndClose(app)
      }
    })

  test('koloft session close <a session that went to sleep> closes its tab too, not only its row', async ({
    env
  }) => {
    test.setTimeout(180_000)
    env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
    env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      const rows = wsRows(page, 'ws-a')
      await startSessionIn(page, 'ws-a')
      await expect(rows).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const callerTabId = await rows.getAttribute('data-tab-id')
      const caller = rows.and(page.locator(`.ws-tab[data-tab-id="${callerTabId}"]`))
      expect(await koloftInSession(page, 'session new --name sleeper -- hello')).toBe('0')
      await expect(rows).toHaveCount(2, { timeout: 60_000 })
      const child = rows.and(page.locator(`.ws-tab:not([data-tab-id="${callerTabId}"])`))
      await expect(child).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const sleeper = (await waitForCalls(env, 2)).find((c) => c.argv.includes('sleeper'))!
      await child.click()
      await caller.click()
      const asleepTab = await child.getAttribute('data-tab-id')
      await expect.poll(() => processAlive(sleeper.pid), { timeout: 60_000 }).toBe(false)
      await expect(child).toHaveAttribute('data-tab-id', asleepTab!)
      await expect(caller).toHaveClass(/\bactive\b/)

      expect(await koloftInSession(page, `session close ${sleeper.sessionId}`)).toBe('0')
      await expect(rows).toHaveCount(1, { timeout: 30_000 })
      await expect.poll(() => termIds(page), { timeout: 30_000 }).not.toContain(asleepTab)
      await expect
        .poll(() => fs.readFileSync(path.join(env.userData, 'open-tabs.json'), 'utf8'))
        .not.toContain(sleeper.sessionId)
    } finally {
      await quitAndClose(app)
    }
  })

  test('koloft session close <child> still reaches a child its parent started before Koloft restarted, now a cold row still nested under it', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const fx = setupGitFixture(env)
    const rowOf = (page: Page, worktree: string): Locator =>
      wsRows(page, 'repo').filter({
        has: page.locator('.ws-tab-sub', { hasText: new RegExp(`^${worktree}$`) })
      })
    const before = await launchApp(env)
    try {
      const page = await before.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      const dlg = await openWorktreeSession(page, 'repo')
      await dlg.getByRole('textbox').click()
      await page.keyboard.type('parent')
      await page.keyboard.press('Enter')
      await expect(rowOf(page, 'parent')).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      expect(await koloftInSession(page, 'session new -w kid --name kid -- hello')).toBe('0')
      await expect(rowOf(page, 'kid')).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      await openMenu(page, rowOf(page, 'kid'))
      await page.locator('.menu .mi', { hasText: /^Close$/ }).click()
      await expect(rowOf(page, 'kid')).toHaveClass(/\bcold\b/, { timeout: 30_000 })
    } finally {
      await quitAndClose(before)
    }
    const kid = readCalls(env).find((c) => c.argv.includes('kid'))!
    const tree = path.join(fx.clone, '.claude', 'worktrees', 'kid')

    const after = await launchApp(env)
    try {
      const page = await after.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      await expect(rowOf(page, 'kid')).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await expect(
        wsGroup(page, 'repo').locator('.ws-subtabs > .ws-tab', {
          has: page.locator('.ws-tab-sub', { hasText: /^kid$/ })
        })
      ).toHaveCount(1)
      await rowOf(page, 'parent').click()
      await expect(rowOf(page, 'parent')).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })

      expect(await koloftInSession(page, `session close ${kid.sessionId}`)).toBe('0')
      await expect(rowOf(page, 'kid')).toHaveCount(0, { timeout: 30_000 })
      await expect(rowOf(page, 'parent')).toHaveCount(1)
      await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)
      await expectBranchGone(fx.clone, 'worktree-kid')
    } finally {
      await quitAndClose(after)
    }
  })

  // CC§13
  test('a Claude session starts with Koloft’s prompt, which sends work needing a worktree of its own to koloft session new -w', async ({
    page,
    env
  }) => {
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    expect(appendedPrompt((await waitForCalls(env, 1))[0])).toContain('koloft session new -w')
  })

  // CC§37 AGY§36
  for (const backend of SESSION_BACKENDS.filter(
    (b) => agentManifest(b).flags.endsEachTurnAskingWhenTold
  ))
    test(`a ${backend} session is told to end every turn asking the owner what comes next, and a session it starts with koloft session new is not`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      installAgent(env, backend)
      const prompts = (): string[] => promptsEachLaunchGot(env, backend, env.home)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startAgentTab(page, env, backend)
        await expect.poll(() => prompts().length, { timeout: 30_000 }).toBe(1)
        expect(prompts()[0]).toContain(ENDING_A_TURN)
        expect(await koloftInSession(page, `session new --backend ${backend} -- say hi`)).toBe('0')
        await expect.poll(() => prompts().length, { timeout: 60_000 }).toBe(2)
        expect(prompts()[1]).toContain('HELPERS')
        expect(prompts()[1]).not.toContain(ENDING_A_TURN)
      } finally {
        await quitAndClose(app)
      }
    })

  // CC§37 AGY§36
  for (const backend of SESSION_BACKENDS.filter(
    (b) => agentManifest(b).flags.endsEachTurnAskingWhenTold
  ))
    test(`a ${backend} session started after the owner turned off sessions asking what’s next, with the switch beside Keep Mac awake, is not told to end its turns asking`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      installAgent(env, backend)
      const prompts = (): string[] => promptsEachLaunchGot(env, backend, env.home)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await turnOffSessionsAskingWhatIsNext(page)
        await startAgentTab(page, env, backend)
        await expect.poll(() => prompts().length, { timeout: 30_000 }).toBe(1)
        expect(prompts()[0]).toContain('HELPERS')
        expect(prompts()[0]).not.toContain(ENDING_A_TURN)
      } finally {
        await quitAndClose(app)
      }
    })

  // CC§37 AGY§17
  test('a Claude Code session that started while sessions asked what’s next is not told to end its turns asking once it resumes after the owner turned that off', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const prompts = (): string[] => promptsEachLaunchGot(env, 'claude', env.home)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startLocalSession(page, env, 'claude')
      expect(prompts()[0]).toContain(ENDING_A_TURN)
      await turnOffSessionsAskingWhatIsNext(page)
      const row = wsRows(page, 'ws-a').first()
      await closeActiveTab(app, page)
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await row.click()
      await expect.poll(() => prompts().length, { timeout: 60_000 }).toBe(2)
      expect(resumedId(readCalls(env)[1])).toBe(readCalls(env)[0].sessionId)
      expect(prompts()[1]).toContain('HELPERS')
      expect(prompts()[1]).not.toContain(ENDING_A_TURN)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§17
  test('a Codex session gets the koloft skill through its app-server, from a folder outside the Codex home it shares with the owner’s own codex', async ({
    env
  }) => {
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startLocalSession(page, env, 'codex')
      const sent = fs
        .readFileSync(path.join(env.home, 'fake-codex-wire.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(
          (line) =>
            JSON.parse(line) as {
              direction: string
              frame: { method?: string; params?: { extraRoots?: string[] } }
            }
        )
        .filter((e) => e.direction === 'client')
        .map((e) => e.frame)
      const [root] = sent.find((f) => f.method === 'skills/extraRoots/set')!.params!.extraRoots!
      expect(root.startsWith(env.launchEnv.CODEX_HOME!)).toBe(false)
      expect(fs.readFileSync(path.join(root, 'koloft', 'SKILL.md'), 'utf8')).toMatch(
        /^---\nname: koloft\n/
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('with agent tools off in Settings, koloft in a new session is refused, and the session starts without Koloft’s prompt', async ({
    env
  }) => {
    test.setTimeout(120_000)
    seedSettings(env, { agentTools: false })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')

      expect(await koloftInSession(page, 'help')).not.toBe('0')
      expect((await waitForCalls(env, 1))[0].argv).not.toContain('--append-system-prompt')
    } finally {
      await quitAndClose(app)
    }
  })

  for (const backend of SESSION_BACKENDS)
    test(`with Docs writing turned off in Settings ▸ Plugins, a new ${backend} session is handed no koloft-docs skill`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      installAgent(env, backend)
      seedSettings(env, { pluginsOn: { 'docs-writing': false } })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startAgentTab(page, env, backend)
        expect(await koloftInSession(page, 'help')).toBe('0')
        expect(
          docsSkillHandedOut(
            env.home,
            readCalls(env).flatMap((c) => c.argv)
          )
        ).toEqual([])
      } finally {
        await quitAndClose(app)
      }
    })

  for (const backend of SESSION_BACKENDS)
    test(`with Passwords and sign-in turned off in Settings ▸ Plugins, a new ${backend} session's koloft help and koloft skill say nothing of passwords, koloft secret and koloft page are refused, and Koloft puts no sudo of its own on its PATH`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      installAgent(env, backend)
      seedSettings(env, { pluginsOn: { passwords: false } })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startAgentTab(page, env, backend)

        expect(await koloftInSession(page, 'secret page input')).not.toBe('0')
        expect(await koloftInSession(page, 'page tap iframe -- "Tick it."')).not.toBe('0')
        const refusals = (await shownTermText(page, CENTER)).match(
          /koloft: Passwords and sign-in is turned off in Settings ▸ Plugins\./g
        )
        expect(refusals).toHaveLength(2)
        expect(await koloftInSession(page, 'help')).toBe('0')
        const help = await shownTermText(page, CENTER)
        expect(help).toContain('koloft session new')
        expect(help).not.toContain('PASSWORDS, CODES')
        const skills = koloftSkillsUnder(env.home)
        expect(skills.length).toBeGreaterThan(0)
        for (const skill of skills) expect(skill).not.toContain('get a password, code or sign-in')
        expect(filesNamedUnder(env.home, 'koloft-askpass')).toEqual([])
      } finally {
        await quitAndClose(app)
      }
    })

  for (const backend of SESSION_BACKENDS)
    test(`turning Passwords and sign-in off in Settings ▸ Plugins while a ${backend} session is open takes Koloft's sudo and its password helper out of that session's own tool folder, and turning it on puts them back`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      installAgent(env, backend)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startAgentTab(page, env, backend)
        const folder = toolFolderOfTheOneTab(env, backend)
        const sudoFiles = (): string[] =>
          fs
            .readdirSync(folder)
            .filter((n) => n === 'sudo' || n === 'koloft-askpass')
            .sort()
        expect(sudoFiles()).toEqual(['koloft-askpass', 'sudo'])

        await switchPlugin(page, 'Passwords and sign-in', false)
        await expect.poll(sudoFiles).toEqual([])

        await switchPlugin(page, 'Passwords and sign-in', true)
        await expect.poll(sudoFiles).toEqual(['koloft-askpass', 'sudo'])
      } finally {
        await quitAndClose(app)
      }
    })

  for (const backend of SESSION_BACKENDS)
    test(`with Discord set up but turned off in Settings ▸ Plugins, a new ${backend} session's koloft help, koloft skill and session prompt say nothing of Discord, and koloft discord is refused`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      installAgent(env, backend)
      seedSettings(env, { pluginsOn: { discord: false }, discord: { channel: BOUND_CHANNEL } })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startAgentTab(page, env, backend)

        expect(await koloftInSession(page, 'discord status')).not.toBe('0')
        expect(await shownTermText(page, CENTER)).toContain(
          'koloft: Discord is turned off in Settings ▸ Plugins.'
        )
        expect(await koloftInSession(page, 'help')).toBe('0')
        const help = await shownTermText(page, CENTER)
        expect(help).toContain('koloft session new')
        expect(help).not.toContain('koloft discord setup')
        const skills = koloftSkillsUnder(env.home)
        expect(skills.length).toBeGreaterThan(0)
        for (const skill of skills) expect(skill).not.toMatch(/discord/i)
        const prompts = (): string[] => sessionPromptsHandedOut(env.home)[backend]
        await expect.poll(() => prompts().length).toBeGreaterThan(0)
        for (const prompt of prompts()) expect(prompt).not.toContain(DISCORD_PREFIX)
      } finally {
        await quitAndClose(app)
      }
    })

  test('an owner who never set up Discord has it off: a new session’s koloft help, koloft skill and prompt say nothing of Discord, and koloft discord is refused', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')

      expect(await koloftInSession(page, 'discord status')).not.toBe('0')
      expect(await shownTermText(page, CENTER)).toContain(
        'koloft: Discord is turned off in Settings ▸ Plugins.'
      )
      expect(await koloftInSession(page, 'help')).toBe('0')
      expect(await shownTermText(page, CENTER)).not.toContain('koloft discord setup')
      for (const skill of koloftSkillsUnder(env.home)) expect(skill).not.toMatch(/discord/i)
      const prompts = sessionPromptsHandedOut(env.home).claude
      expect(prompts.length).toBeGreaterThan(0)
      for (const prompt of prompts) expect(prompt).not.toContain(DISCORD_PREFIX)
    } finally {
      await quitAndClose(app)
    }
  })

  for (const backend of SESSION_BACKENDS)
    test(`with Todo turned off in Settings ▸ Plugins, koloft todo in a new ${backend} session is refused with the reason`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      installAgent(env, backend)
      seedSettings(env, { pluginsOn: { todo: false } })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startAgentTab(page, env, backend)

        expect(await koloftInSession(page, 'todo')).not.toBe('0')
        expect(await shownTermText(page, CENTER)).toContain(
          'koloft: Todo is turned off in Settings ▸ Plugins.'
        )
      } finally {
        await quitAndClose(app)
      }
    })

  for (const backend of SESSION_BACKENDS)
    test(`koloft gh in a ${backend} session is refused while no GitHub account is picked for its workspace, though this Mac has one and the sidebar counts and the pull request’s checks show as ever; once the owner picks it where the refusal says, the same command runs as that account`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      installAgent(env, backend)
      const github = await withFakeGithubFor(env)
      addAccount(env, github, 'bob', BOB_TOKEN)
      github.setAccess(BOB_TOKEN, 'acme/app', 'push')
      cloneOf(`${github.url}/acme/app.git`, env.workspaces.a)
      setGithubFixture(env, {
        [env.workspaces.a]: {
          owner: 'acme',
          repo: 'app',
          branch: 'feature/login',
          pr: 5,
          issues: 12,
          prs: 3
        }
      })
      installFakeGh(env, {
        checks: [
          {
            name: 'check',
            bucket: 'pass',
            link: 'https://github.com/acme/app/actions/runs/1/job/2',
            workflow: 'CI'
          }
        ],
        issues: [
          {
            number: 7,
            title: 'koloft-gh-ran-here',
            url: 'https://github.com/acme/app/issues/7',
            updatedAt: '2026-11-01T00:00:00Z'
          }
        ]
      })
      const ghRanAs = (): string => fs.readFileSync(fakeGhEnvFile(env), 'utf8')
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startAgentTab(page, env, backend)

        expect(await koloftInSession(page, 'gh issue list --search login')).toBe('1')
        const refused = await shownTermText(page, CENTER)
        expect(refused).toContain('no GitHub account is picked for this workspace')
        expect(refused).toContain('rest the pointer on this workspace in the sidebar')
        await expect(gitMark(page, 'ws-a').locator('.ws-gh > button')).toHaveText(['12', '3'])
        await expect(page.locator('.wb-gh .ci')).toHaveClass(/\bpass\b/, {
          timeout: A_PULL_REQUESTS_CHECKS_SHOW_WITHIN_MS
        })
        expect(ghRanAs()).toContain('args=pr checks 5')
        expect(ghRanAs()).not.toContain('args=issue list')

        const card = await openGitPanel(page, 'ws-a')
        await card.locator('.tbu-act', { hasText: 'Pick account' }).click()
        await card.locator('.tbu-act', { hasText: /^bob/ }).click()
        await expect(card.locator('.tbu-pop-head', { hasText: 'as bob' })).toBeVisible({
          timeout: A_PICKED_ACCOUNT_SHOWS_WITHIN_MS
        })
        await page.mouse.move(1, 1)
        await expect(card).toHaveCount(0)

        expect(await koloftInSession(page, 'gh issue list --search login')).toBe('0')
        const answered = await shownTermText(page, CENTER)
        expect(answered).toMatch(
          /<<<KOLOFT-UNTRUSTED-START-(\w+)>>>[^]*koloft-gh-ran-here[^]*<<<KOLOFT-UNTRUSTED-END-\1>>>/
        )
        expect(ghRanAs()).toMatch(
          new RegExp(
            `^GH_TOKEN=${BOB_TOKEN} GH_ENTERPRISE_TOKEN=\\S+ GH_HOST=github\\.com args=issue list --search login$`,
            'm'
          )
        )
      } finally {
        await quitAndClose(app)
        await github.close()
      }
    })

  for (const backend of SESSION_BACKENDS)
    test(`with GitHub turned off in Settings ▸ Connectors, a new ${backend} session's koloft help and koloft skill say nothing of koloft gh, and koloft gh and koloft todo are refused with the reason`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      installAgent(env, backend)
      seedSettings(env, { pluginsOn: { github: false } })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startAgentTab(page, env, backend)

        expect(await koloftInSession(page, 'gh auth status')).not.toBe('0')
        expect(await koloftInSession(page, 'todo')).not.toBe('0')
        const said = await shownTermText(page, CENTER)
        expect(said).toContain('koloft: GitHub is turned off in Settings ▸ Connectors.')
        expect(said).toContain(
          'koloft: Todo is off because GitHub is turned off in Settings ▸ Connectors.'
        )
        expect(await koloftInSession(page, 'help')).toBe('0')
        const help = await shownTermText(page, CENTER)
        expect(help).toContain('koloft session new')
        expect(help).not.toContain('koloft gh <gh command>')
        const skills = koloftSkillsUnder(env.home)
        expect(skills.length).toBeGreaterThan(0)
        for (const skill of skills) expect(skill).not.toContain('koloft gh ')
      } finally {
        await quitAndClose(app)
      }
    })

  test('turning Passwords and sign-in off in Settings ▸ Plugins while Koloft runs rewrites the koloft skill at once, and koloft secret in a session started afterwards is refused', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const holdsPasswords = (): boolean =>
        koloftSkillsUnder(env.userData).some((s) => s.includes(PASSWORDS_IN_THE_SKILL))
      expect(holdsPasswords()).toBe(true)
      await switchPlugin(page, 'Passwords and sign-in', false)
      await expect.poll(holdsPasswords).toBe(false)

      await startSessionIn(page, 'ws-a')
      expect(await koloftInSession(page, 'secret')).not.toBe('0')
      expect(await shownTermText(page, CENTER)).toContain(
        'koloft: Passwords and sign-in is turned off in Settings ▸ Plugins.'
      )
    } finally {
      await quitAndClose(app)
    }
  })
})
