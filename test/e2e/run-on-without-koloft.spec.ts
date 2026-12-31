import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { expect, launchApp, osOutlets, pendingAttention, test } from './helpers/app'
import {
  cdpEndpointOf,
  connectCdp,
  guestByUrl,
  openTabs,
  openViaAgent,
  readExternalOpens
} from './helpers/browser'
import {
  CODEX_HOOK_OUTPUT_LOG,
  codexAnswers,
  codexCalls,
  codexPromptContexts,
  fakeCodexLog,
  SESSIONS_THAT_SPAWN_A_HELPER,
  startCodex,
  startsAHelperThatOutlastsTheCase,
  theHelpersKeepTheirSessionsAwakeUntilTheyEnd,
  type CodexHookOutput,
  type CodexWireLine,
  type HelperAtWork
} from './helpers/codex'
import {
  agySessionCalls,
  codexTrustsWorkspaceA,
  installAgy,
  installCodex,
  processesNaming,
  seedSettings,
  trustInAgy,
  type E2EEnv
} from './helpers/env'
import { startEchoServer } from './helpers/fixtureServer'
import { ownerWrites } from './helpers/instructions'
import {
  LOCAL_AGENTS_RUNNING_A_SHELL_LINE,
  startAgyInWsAAndEndItsFirstTurn
} from './helpers/localAgents'
import {
  agentShell,
  closeActiveTab,
  gitInit,
  gitWorktreeAdd,
  hookContextsIn,
  koloftMessagesIn,
  oneStillRunning,
  openSessionTerminal,
  openWorktreeSession,
  panelShellPid,
  panelTerm,
  processAlive,
  readCalls,
  resumedId,
  runIn,
  setNextSessionTitle,
  startSessionIn,
  switchToRow,
  terminalText,
  transcriptFile,
  waitBooted,
  waitForCalls,
  waitStartupTurnOver
} from './helpers/p1'
import { launchWithRemote } from './helpers/remote'
import { aYesForNoOpenAskIsRefused, howToAnswer } from './helpers/answerByCode'
import { koloftInSession, koloftRunIn, startRemoteTab } from './helpers/remoteTab'
import { attentionReason } from '../../src/shared/types'
import {
  STANDING_SUFFIX,
  THE_STANDING_INSTRUCTIONS_CHANGED
} from '../../src/main/standingInstructions'

const LONGER_THAN_ANY_ONE_TEST_MS = '1000000'
const KOLOFT_ENDS_WITHIN_MS = 30_000
const WORK_SHOWS_ITSELF_WITHIN_MS = 30_000
const RESUMED_WITHIN_MS = 60_000
const WAITING_TO_IDLE_MS = 1000
const IDLE_TO_SLEEP_MS = 3000
const AT_REST_LONG_ENOUGH_MS = 4000
const SEVERAL_TIMES_THAT_REST_MS = 12_000
const A_SECOND_COPY_WOULD_HAVE_STARTED_MS = 12_000
const TWO_MINUTES_OF_STEPS_MS = 400_000
const LAYOUT_SAVE_DEBOUNCE_SETTLE_MS = 3000
const A_CLI_STEP_FINISHES_WITHIN_MS = 60_000
const KEY_OF_THE_TERMINAL_HOSTS = 'koloft-dev-terminal-hosts'

const row = (page: Page, tabId: string): Locator =>
  page.locator(`.ws .ws-tab[data-tab-id="${tabId}"]`)
const activeTab = async (page: Page): Promise<string> =>
  (await page.locator('.ws .ws-tab.active[data-tab-id]').getAttribute('data-tab-id'))!
const openNow = (page: Page) => page.evaluate(() => window.api.tabs.list())
const type = (page: Page, tabId: string, keys: string): Promise<void> =>
  page.evaluate(([id, k]) => window.api.terminal.write(id, k), [tabId, keys])
const shows = (page: Page, tabId: string, state: string): Promise<void> =>
  expect(row(page, tabId)).toHaveClass(new RegExp(`\\b${state}\\b`), {
    timeout: WORK_SHOWS_ITSELF_WITHIN_MS
  })

const A_TOAST_SHOWS_FOR_MS = 4000
const TOASTS_SAMPLED_EVERY_MS = A_TOAST_SHOWS_FOR_MS / 8

function toastsSeenOn(page: Page): { stop(): Promise<string[]> } {
  const said = new Set<string>()
  let watching = true
  const sampling = (async () => {
    while (watching && !page.isClosed()) {
      for (const text of await page
        .locator('.toast')
        .allTextContents()
        .catch(() => []))
        said.add(text)
      await page.waitForTimeout(TOASTS_SAMPLED_EVERY_MS).catch(() => {})
    }
  })()
  return {
    stop: async () => {
      watching = false
      await sampling
      return [...said]
    }
  }
}

const quitQuestion = (page: Page): Locator =>
  page.locator('.modal').filter({ hasText: 'Quit Koloft?' })

const quitsLikeCmdQ = (app: ElectronApplication): Promise<void> =>
  app.evaluate(({ app }) => void setImmediate(() => app.quit()))

const ends = (koloft: number): Promise<void> =>
  expect.poll(() => processAlive(koloft), { timeout: KOLOFT_ENDS_WITHIN_MS }).toBe(false)

interface Koloft {
  app: ElectronApplication
  page: Page
  pid: number
}

async function keepsRunningAndQuits({ app, page, pid }: Koloft): Promise<void> {
  await quitsLikeCmdQ(app)
  await quitQuestion(page).getByRole('button', { name: 'Keep running & quit' }).click()
  await ends(pid)
}

async function opens(
  env: E2EEnv,
  launch: () => Promise<Omit<Koloft, 'pid'>> = async () => {
    const app = await launchApp(env)
    return { app, page: await app.firstWindow() }
  }
): Promise<Koloft> {
  const { app, page } = await launch()
  await waitBooted(page)
  return { app, page, pid: app.process().pid! }
}

async function claudeTitled(page: Page, env: E2EEnv, ws: string, title: string) {
  setNextSessionTitle(env, title)
  const before = readCalls(env).length
  await startSessionIn(page, ws)
  await waitStartupTurnOver(page, ws, title)
  const { pid, sessionId } = readCalls(env)[before]
  return { tab: await activeTab(page), pid, sessionId }
}

const linesIn = (file: string): number =>
  fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').length - 1 : 0

async function goesOnWriting(file: string): Promise<void> {
  const now = linesIn(file)
  await expect
    .poll(() => linesIn(file), { timeout: WORK_SHOWS_ITSELF_WITHIN_MS })
    .toBeGreaterThan(now + 1)
}

const busyCount = async (page: Page, tabId: string): Promise<number[]> =>
  [...(await terminalText(page, tabId)).matchAll(/busy (\d+)/g)].map(([, n]) => Number(n))

async function everyLineOfItsWorkIsThereOnce(page: Page, tabId: string): Promise<void> {
  await expect
    .poll(async () => (await busyCount(page, tabId)).length, {
      timeout: WORK_SHOWS_ITSELF_WITHIN_MS
    })
    .toBeGreaterThan(0)
  const counted = await busyCount(page, tabId)
  expect(counted).toEqual(counted.map((_, i) => i + 1))
  await expect
    .poll(async () => (await busyCount(page, tabId)).length, {
      timeout: WORK_SHOWS_ITSELF_WITHIN_MS
    })
    .toBeGreaterThan(counted.length)
}

const KEPT_CODEX_SERVER_LISTENS_ON = 'ws://127.0.0.1:0'
const keptCodexServers = (env: E2EEnv): number[] =>
  fakeCodexLog<{ pid: number; argv: string[] }>(env, 'fake-codex-server-calls.jsonl')
    .filter(({ argv }) => argv.includes(KEPT_CODEX_SERVER_LISTENS_ON))
    .map(({ pid }) => pid)
const codexScreenReconnects = (env: E2EEnv): number =>
  fakeCodexLog(env, 'fake-codex-reconnects.jsonl').length
const codexCommandsLeftRunning = (env: E2EEnv): number[] =>
  fakeCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl').flatMap(({ direction, frame }) => {
    const item = frame.params?.item as { processId?: string } | undefined
    return direction === 'server' && frame.method === 'item/started' && item?.processId
      ? [Number(item.processId)]
      : []
  })
const parkedBadge = (page: Page, tabId: string): Locator =>
  row(page, tabId).locator('.ws-tab-parked')

function codexScreenReconnectsAsTheRealOne(env: E2EEnv): void {
  fs.writeFileSync(path.join(env.home, 'fake-codex-reconnects'), '')
}

// CODEX§47
function codexScreenGivesUpReconnecting(env: E2EEnv, untilPressed: 'enter' | 'ctrl-r' | 'never') {
  const file = path.join(env.home, 'fake-codex-gives-up-reconnecting')
  if (untilPressed === 'never') fs.rmSync(file, { force: true })
  else fs.writeFileSync(file, untilPressed)
}

async function codexTitled(page: Page, env: E2EEnv, title: string) {
  fs.writeFileSync(path.join(env.home, 'fake-codex-next-title'), title)
  const call = await startCodex(page, env)
  await expect(row(page, await activeTab(page))).toContainText(title, {
    timeout: WORK_SHOWS_ITSELF_WITHIN_MS
  })
  return { tab: await activeTab(page), pid: call.pid, sessionId: call.sessionId }
}

const terminalHost = (env: E2EEnv): number =>
  Number.parseInt(
    fs
      .readdirSync(path.join(env.userData, 'terminal-hosts'))
      .find((name) => name.endsWith('.sock'))!
  )

test.beforeEach(({ env }) => {
  seedSettings(env, { hintsOff: true })
  for (const agent of ['claude', 'codex', 'agy'])
    fs.writeFileSync(path.join(env.home, `fake-${agent}-busy-ms`), LONGER_THAN_ANY_ONE_TEST_MS)
})

test.describe('sessions and Workbench terminals on this Mac while Koloft is away', () => {
  // ADR-0062
  // CODEX§47
  test('⌘Q lists what has work in hand, a Codex session too, and Esc stays; kept running, they go on through that quit, a crash and an update’s restart, which asks nothing, and each time are back in the same tabs with every line, the right state, their web page and browser control, which opens another; what a session was sent while it waited for an approval reaches it once, after the yes; the Codex session goes on in its tab on the same server, with its terminal still at work, its screen brought back whether it gave up reconnecting or not, on screen again as the tab that was, and never started a second time', async ({
    env
  }) => {
    test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    installCodex(env)
    codexTrustsWorkspaceA(env)
    const site = await startEchoServer()
    const webPage = site.page('/kept', '<title>Kept page</title>')
    const tocks = path.join(env.home, 'tocks')
    let { app, page, pid } = await opens(env)
    try {
      const agy = await startAgyInWsAAndEndItsFirstTurn(page)
      const { tab: codex, pid: codexScreen } = await codexTitled(page, env, 'Codes')
      await openSessionTerminal(app, page)
      await runIn(page, panelTerm(page), `sh -c "while sleep 1; do echo tock >> '${tocks}'; done"`)
      await type(page, codex, '/busy\r')
      const asks = await claudeTitled(page, env, 'ws-b', 'Asks')
      await type(page, asks.tab, '/bash make build\r')
      const works = await claudeTitled(page, env, 'ws-b', 'Works')
      const waits = 'please look once you may'
      expect(await koloftInSession(page, agy, `session send ${asks.sessionId} ${waits}`)).toBe('0')
      await type(page, agy, '/busy\r')
      const browserControl = await cdpEndpointOf(env)
      await openViaAgent(page, webPage)
      await guestByUrl(app, webPage)
      await type(page, works.tab, '/busy\r')
      for (const tab of [agy, codex, works.tab]) await shows(page, tab, 'st-working')
      await shows(page, asks.tab, 'st-approval')
      await goesOnWriting(tocks)
      const [shell] = (await openNow(page)).shells
      expect(shell.ownerTabId).toBe(codex)
      const agyPid = agySessionCalls(env).at(-1)!.pid
      const launches = (): number[] => [
        readCalls(env).length,
        agySessionCalls(env).length,
        codexCalls(env).length
      ]
      const launchedOnce = launches()
      const codexServers = keptCodexServers(env)
      expect(codexServers).toHaveLength(1)
      codexScreenReconnectsAsTheRealOne(env)
      codexScreenGivesUpReconnecting(env, 'enter')
      await switchToRow(page, row(page, codex))

      await quitsLikeCmdQ(app)
      const question = quitQuestion(page)
      for (const line of [
        'Works · working',
        'Asks · waiting for approval',
        'Codes · working',
        '· terminal'
      ])
        await expect(question).toContainText(line)
      await expect(question).not.toContainText('stop either way')
      await expect(question).not.toContainText('Sessions on remote machines are not stopped')
      await page.keyboard.press('Escape')
      await expect(question).toHaveCount(0)
      expect(processAlive(pid)).toBe(true)

      await quitsLikeCmdQ(app)
      await expect(question.getByRole('button', { name: 'Keep running & quit' })).toBeFocused()
      await page.keyboard.press('Enter')
      await ends(pid)

      const crashes = async (): Promise<void> => {
        process.kill(pid, 'SIGKILL')
        await ends(pid)
      }
      const restartsForAnUpdate = async (): Promise<void> => {
        await app.evaluate(({ app, ipcMain }) => {
          app.relaunch = () => {}
          setImmediate(() => ipcMain.emit('update:restart', {}))
        })
        await ends(pid)
      }
      const rounds = [
        { leaves: async () => {}, nextTimeTheScreenWaitsFor: 'ctrl-r' as const },
        { leaves: crashes, nextTimeTheScreenWaitsFor: 'never' as const },
        { leaves: restartsForAnUpdate, nextTimeTheScreenWaitsFor: 'never' as const }
      ]
      for (const [round, { leaves, nextTimeTheScreenWaitsFor }] of rounds.entries()) {
        await leaves()
        await goesOnWriting(tocks)
        expect(
          [works.pid, asks.pid, agyPid, codexScreen, ...codexServers].map(processAlive)
        ).toEqual([true, true, true, true, true])

        ;({ app, page, pid } = await opens(env))
        const toasts = toastsSeenOn(page)
        await expect
          .poll(async () => (await openNow(page)).tabs.map((t) => t.id), {
            timeout: RESUMED_WITHIN_MS
          })
          .toEqual(expect.arrayContaining([agy, asks.tab, works.tab, codex]))
        await expect.poll(() => activeTab(page), { timeout: RESUMED_WITHIN_MS }).toBe(codex)
        await expect
          .poll(() => codexScreenReconnects(env), { timeout: RESUMED_WITHIN_MS })
          .toBe(round + 1)
        await shows(page, codex, 'st-working')
        expect(keptCodexServers(env)).toEqual(codexServers)
        codexScreenGivesUpReconnecting(env, nextTimeTheScreenWaitsFor)
        await expect
          .poll(
            async () => {
              const { tabs, shells } = await openNow(page)
              return shells.map((s) => [s.id, tabs.find((t) => t.id === s.ownerTabId)?.kind])
            },
            { timeout: RESUMED_WITHIN_MS }
          )
          .toEqual([[shell.id, 'codex']])
        expect((await openNow(page)).tabs).toHaveLength(4)
        expect(launches()).toEqual(launchedOnce)
        for (const tab of [agy, works.tab]) await shows(page, tab, 'st-working')
        await shows(page, asks.tab, 'st-approval')
        await switchToRow(page, row(page, works.tab))
        await everyLineOfItsWorkIsThereOnce(page, works.tab)
        await openTabs(page).filter({ hasText: 'Kept page' }).click()
        await guestByUrl(app, webPage)
        const browser = await connectCdp(page, browserControl)
        const [context] = browser.contexts()
        expect(context.pages().map((p) => p.url())).toEqual([webPage])
        const another = await context.newPage()
        expect(await another.evaluate(() => 6 * 7)).toBe(42)
        await another.close()
        await browser.close()
        expect((await toasts.stop()).filter((said) => said.includes('Codes'))).toEqual([])
        await switchToRow(page, row(page, codex))
      }

      await switchToRow(page, row(page, asks.tab))
      expect(await terminalText(page, asks.tab)).not.toContain('Ran: make build')
      await type(page, asks.tab, '1')
      await expect.poll(() => terminalText(page, asks.tab)).toContain('Ran: make build')
      await shows(page, asks.tab, 'st-waiting')
      const asksCall = readCalls(env).find((c) => c.sessionId === asks.sessionId)!
      const sentToIt = () =>
        koloftMessagesIn(transcriptFile(env.home, asksCall.cwd, asks.sessionId))
      await expect
        .poll(() => sentToIt().read, { timeout: WORK_SHOWS_ITSELF_WITHIN_MS })
        .toEqual([expect.stringContaining(waits)])
      expect(sentToIt().queued).toEqual([expect.stringContaining(waits)])
      expect(await koloftInSession(page, asks.tab, 'session list')).toBe('0')
    } finally {
      await app.close().catch(() => {})
      await site.close()
    }
  })

  // ADR-0062 CC§14
  test('a yes with the code a session was given before Koloft crashed runs nothing in the Claude Code session that ran on and still asks; the refusal shows what waits and a new command, and that one runs it', async ({
    env
  }) => {
    test.setTimeout(240_000)
    let { app, page, pid } = await opens(env)
    try {
      const asks = await claudeTitled(page, env, 'ws-a', 'Asks')
      const tells = await claudeTitled(page, env, 'ws-b', 'Tells')
      const namesTheAsk = async (): Promise<void> => {
        await expect(row(page, asks.tab).locator('.ws-tab-act')).toHaveText(
          'Wants to run: make build',
          { timeout: RESUMED_WITHIN_MS }
        )
        await shows(page, asks.tab, 'st-approval')
      }
      const ran = async (): Promise<boolean> =>
        (await terminalText(page, asks.tab)).includes('Ran: make build')
      await type(page, asks.tab, '/bash make build\r')
      await namesTheAsk()
      const givenBefore = await howToAnswer(page, tells.tab, asks.sessionId)

      await page.waitForTimeout(LAYOUT_SAVE_DEBOUNCE_SETTLE_MS)
      process.kill(pid, 'SIGKILL')
      await ends(pid)
      expect([asks.pid, tells.pid].map(processAlive)).toEqual([true, true])
      ;({ app, page, pid } = await opens(env))
      await namesTheAsk()

      const givenNow = await aYesForNoOpenAskIsRefused(page, tells.tab, givenBefore, 'make build')
      await namesTheAsk()
      expect(await ran()).toBe(false)
      expect((await koloftRunIn(page, tells.tab, `${givenNow} yes`)).exit).toBe('0')
      await expect.poll(ran, { timeout: WORK_SHOWS_ITSELF_WITHIN_MS }).toBe(true)
      await shows(page, asks.tab, 'st-waiting')
      expect([asks.pid, tells.pid].map(processAlive)).toEqual([true, true])
    } finally {
      await app.close().catch(() => {})
    }
  })

  // ADR-0062 ADR-0063
  test('sessions that ran on through a crash of Koloft, Claude Code in a worktree that was already there, Codex, and an Antigravity a scheduled task started and so told to end its turns quietly, are told nothing at their next turn when nothing changed; instructions the owner saves while they are open reach each of them, still the same process, at its next turn after the next crash, once', async ({
    env
  }) => {
    test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    installCodex(env)
    codexTrustsWorkspaceA(env)
    codexScreenReconnectsAsTheRealOne(env)
    const WRITTEN = 'Answer in Chinese from now on.\n用 "$HOME" 和 \\ 也行。'
    const PROMPT = 'go on'
    gitInit(env.workspaces.b)
    const worktree = gitWorktreeAdd(env.workspaces.b, 'oldwt')
    let { app, page, pid } = await opens(env)
    try {
      const task = await page.evaluate(
        (workspacePath) =>
          window.api.cron.save({
            workspacePath,
            name: 'Nightly',
            task: 'look around',
            schedule: { kind: 'daily', at: '03:00' },
            backend: 'agy',
            permission: 'same',
            enabled: false
          }),
        env.workspaces.a
      )
      if (!task.ok) throw new Error(task.errors.join())
      await page.evaluate((id) => window.api.cron.runNow(id), task.job.id)
      const agyTab = async (): Promise<string | undefined> =>
        (await openNow(page)).tabs.find((t) => t.kind === 'agy')?.id
      await expect.poll(agyTab, { timeout: WORK_SHOWS_ITSELF_WITHIN_MS }).toBeTruthy()
      const agy = (await agyTab())!
      await shows(page, agy, 'st-waiting')
      const { tab: codex } = await codexTitled(page, env, 'Codes')
      setNextSessionTitle(env, 'Ran on')
      const dlg = await openWorktreeSession(page, 'ws-b')
      await dlg.locator('.wt-list .cb-row', { hasText: 'oldwt' }).click()
      await expect(dlg).toHaveCount(0)
      await waitStartupTurnOver(page, 'ws-b', 'Ran on')
      const [call] = readCalls(env)
      expect(fs.realpathSync(call.cwd)).toBe(worktree)
      const claude = await activeTab(page)

      const transcript = transcriptFile(env.home, call.cwd, call.sessionId)
      const codexPrompts = (): CodexHookOutput[] =>
        fakeCodexLog<CodexHookOutput>(env, CODEX_HOOK_OUTPUT_LOG).filter(
          (r) => r.event === 'UserPromptSubmit'
        )
      const agyRequests = (): { event: string; systemMessages: string[] }[] =>
        fakeCodexLog<{ event: string; systemMessages: string[] }>(
          env,
          'fake-agy-injected.jsonl'
        ).filter((r) => r.event === 'request')
      const sessions = [
        {
          tab: claude,
          prompts: () =>
            fs.readFileSync(transcript, 'utf8').split(JSON.stringify(PROMPT)).length - 1,
          handed: () => hookContextsIn(transcript)
        },
        {
          tab: codex,
          prompts: () => codexPrompts().length,
          handed: () => codexPromptContexts(codexPrompts())
        },
        {
          tab: agy,
          prompts: () => agyRequests().length,
          handed: () => agyRequests().at(-1)?.systemMessages ?? []
        }
      ]
      const itsTellingIsAsOf = (tab: string): number =>
        fs.statSync(path.join(env.userData, 'hook-sessions', tab + STANDING_SUFFIX)).mtimeMs
      const processes = (): number[] => [
        ...readCalls(env).map(({ pid }) => pid),
        ...agySessionCalls(env).map(({ pid }) => pid),
        ...codexCalls(env).map(({ pid }) => pid),
        ...keptCodexServers(env)
      ]
      const startedOnce = processes()
      expect(startedOnce).toHaveLength(4)

      const crashesAndIsBack = async (): Promise<void> => {
        await page.waitForTimeout(LAYOUT_SAVE_DEBOUNCE_SETTLE_MS)
        const before = sessions.map(({ tab }) => itsTellingIsAsOf(tab))
        const reconnects = codexScreenReconnects(env)
        process.kill(pid, 'SIGKILL')
        await ends(pid)
        ;({ app, page, pid } = await opens(env))
        for (const [i, { tab }] of sessions.entries()) {
          await expect
            .poll(() => itsTellingIsAsOf(tab), { timeout: RESUMED_WITHIN_MS })
            .toBeGreaterThan(before[i])
          await expect(row(page, tab)).toHaveClass(/\bst-(waiting|idle)\b/, {
            timeout: RESUMED_WITHIN_MS
          })
        }
        await expect
          .poll(() => codexScreenReconnects(env), { timeout: RESUMED_WITHIN_MS })
          .toBe(reconnects + 1)
        expect(processes()).toEqual(startedOnce)
        expect(startedOnce.map(processAlive)).toEqual([true, true, true, true])
      }
      const everyNextTurnLeavesThemTold = async (turn: string, told: unknown[]): Promise<void> => {
        for (const { tab, prompts, handed } of sessions) {
          const before = prompts()
          await type(page, tab, `${PROMPT}\r`)
          await expect
            .poll(prompts, { timeout: WORK_SHOWS_ITSELF_WITHIN_MS, message: turn })
            .toBeGreaterThan(before)
          await shows(page, tab, 'st-waiting')
          expect(
            handed().filter((t) => t.includes(THE_STANDING_INSTRUCTIONS_CHANGED)),
            `${turn}, ${tab}`
          ).toEqual(told)
        }
      }

      await crashesAndIsBack()
      await everyNextTurnLeavesThemTold('the first turn after a crash, nothing changed', [])

      for (const ws of ['ws-a', 'ws-b']) await ownerWrites(page, ws, WRITTEN)
      await crashesAndIsBack()
      const once = [expect.stringContaining(WRITTEN)]
      await everyNextTurnLeavesThemTold('the first turn after the owner wrote and a crash', once)
      await everyNextTurnLeavesThemTold('the turn after that', once)
    } finally {
      await app.close().catch(() => {})
    }
  })

  // ADR-0062 PLATFORM§17
  for (const agent of LOCAL_AGENTS_RUNNING_A_SHELL_LINE)
    test(`${agent.id}: when Koloft crashes, a playwright-cli command of a session that runs on says the Workbench browser could not be reached; once Koloft is back, with another session on screen, the agent’s first command works by itself on its page, and says which page that is; the address of that browser the session was started with, the first one in a terminal host that had only just started, is still the one that leads there`, async ({
      env
    }) => {
      test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
      agent.install(env)
      codexScreenReconnectsAsTheRealOne(env)
      const site = await startEchoServer()
      const typed = agent.typed ?? ((command: string) => `/sh ${command}`)
      const titleSaidInto = (file: string): string =>
        `playwright-cli eval document.title > '${file}.part' 2>&1; mv '${file}.part' '${file}'`
      const saidIn = async (file: string): Promise<string> => {
        await expect
          .poll(() => fs.existsSync(file), { timeout: A_CLI_STEP_FINISHES_WITHIN_MS })
          .toBe(true)
        return fs.readFileSync(file, 'utf8')
      }
      let { app, page, pid } = await opens(env)
      try {
        await expect.poll(() => terminalHost(env)).not.toBeNaN()
        const firstHost = terminalHost(env)
        process.kill(firstHost, 'SIGKILL')
        await expect.poll(() => processAlive(firstHost)).toBe(false)
        const tab = await agent.start(page, env)
        const run = agentShell(page, tab, A_CLI_STEP_FINISHES_WITHIN_MS, agent.typed)
        const startedWith = path.join(env.home, 'address-it-was-started-with')
        await run(`printenv KOLOFT_BROWSER_CDP > '${startedWith}'`)
        const url = site.page('/kept', '<title>the agent’s page</title>')
        await run(`playwright-cli open ${url}`)
        const koloftIsGone = path.join(env.home, 'koloft-is-gone')
        const whileAway = path.join(env.home, 'said-while-koloft-was-away')
        await type(
          page,
          tab,
          `${typed(`until [ -f '${koloftIsGone}' ]; do sleep 0.2; done; ${titleSaidInto(whileAway)}`)}\r`
        )
        const { tab: onScreen } = await claudeTitled(page, env, 'ws-b', 'On screen')
        await page.waitForTimeout(LAYOUT_SAVE_DEBOUNCE_SETTLE_MS)

        process.kill(pid, 'SIGKILL')
        await ends(pid)
        fs.writeFileSync(koloftIsGone, '')
        expect(await saidIn(whileAway)).toContain('the Workbench browser could not be reached')

        ;({ app, page, pid } = await opens(env))
        await expect
          .poll(async () => (await openNow(page)).tabs.map((t) => t.id), {
            timeout: RESUMED_WITHIN_MS
          })
          .toEqual(expect.arrayContaining([tab, onScreen]))
        if (agent.id === 'codex')
          await expect
            .poll(() => codexScreenReconnects(env), { timeout: RESUMED_WITHIN_MS })
            .toBe(1)
        await expect.poll(() => activeTab(page), { timeout: RESUMED_WITHIN_MS }).toBe(onScreen)
        const onceBack = path.join(env.home, 'said-once-koloft-was-back')
        await type(page, tab, `${typed(titleSaidInto(onceBack))}\r`)
        const said = await saidIn(onceBack)
        expect(said).toContain('"the agent’s page"')
        expect(said).toContain('is open again')
        expect(said).toContain(url)
        expect(fs.readFileSync(startedWith, 'utf8').trim()).toBe(
          fs.readFileSync(path.join(env.userData, 'cdp', tab), 'utf8')
        )
      } finally {
        await app.close().catch(() => {})
        await site.close()
      }
    })

  test('“Stop all & quit” leaves nothing Koloft started on this Mac; the next launch resumes the session but opens no terminal again; and with nothing in hand Koloft quits with no question and stops everything too', async ({
    env
  }) => {
    test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
    let { app, page, pid } = await opens(env)
    try {
      const works = await claudeTitled(page, env, 'ws-a', 'Works')
      await openSessionTerminal(app, page)
      const shell = await panelShellPid(page, 'shell')
      await runIn(page, panelTerm(page), 'sleep 654')
      await type(page, works.tab, '/busy\r')
      await shows(page, works.tab, 'st-working')
      await quitsLikeCmdQ(app)
      await expect(quitQuestion(page)).toContainText('sleep 654 · terminal')
      await quitQuestion(page).getByRole('button', { name: 'Stop all & quit' }).click()
      await ends(pid)
      await expect.poll(() => processesNaming(env.home)).toEqual([])
      expect(processAlive(shell)).toBe(false)
      fs.writeFileSync(path.join(env.home, 'fake-claude-resume-runs-no-turn'), '')

      ;({ app, page, pid } = await opens(env))
      const [, again] = await waitForCalls(env, 2)
      expect(resumedId(again)).toBe(works.sessionId)
      await expect(page.locator('.ws .ws-tab')).toHaveClass(/\bst-(waiting|idle)\b/, {
        timeout: RESUMED_WITHIN_MS
      })
      const { tabs, shells } = await openNow(page)
      expect([tabs.length, shells.length]).toEqual([1, 0])

      await quitsLikeCmdQ(app)
      await ends(pid)
      await expect.poll(() => processesNaming(env.home)).toEqual([])
    } finally {
      await app.close().catch(() => {})
    }
  })

  // CODEX§47
  test('⌘Q asks when a Codex session here and a session on another machine work, saying sessions there are not stopped; kept running, both go on; and the Mac shutting down asks nothing and stops all that works here, the Codex session with its server too', async ({
    env
  }) => {
    test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
    installCodex(env)
    codexTrustsWorkspaceA(env)
    codexScreenReconnectsAsTheRealOne(env)
    let { app, page, pid } = await opens(env, () => launchWithRemote(env))
    try {
      const codex = await codexTitled(page, env, 'Codes')
      await type(page, codex.tab, '/busy\r')
      await shows(page, codex.tab, 'st-working')
      const [codexServer] = keptCodexServers(env)
      const far = await startRemoteTab(page, env, 'claude')
      await type(page, far, '/busy\r')
      await shows(page, far, 'st-working')
      const [onTheMachine] = readCalls(env)
      await quitsLikeCmdQ(app)
      const question = quitQuestion(page)
      await expect(question).toContainText('Codes · working')
      await expect(question).toContainText('Sessions on remote machines are not stopped.')
      await expect(question).not.toContainText('stop either way')
      await question.getByRole('button', { name: 'Keep running & quit' }).click()
      await ends(pid)
      expect([codex.pid, codexServer, onTheMachine.pid].map(processAlive)).toEqual([
        true,
        true,
        true
      ])

      ;({ app, page, pid } = await opens(env))
      await shows(page, codex.tab, 'st-working')
      const works = await claudeTitled(page, env, 'ws-b', 'Works')
      await openSessionTerminal(app, page)
      const shell = await panelShellPid(page, 'shell')
      await runIn(page, panelTerm(page), 'sleep 654')
      await type(page, works.tab, '/busy\r')
      await shows(page, works.tab, 'st-working')
      await app.evaluate(({ app, powerMonitor }) => {
        powerMonitor.emit('shutdown')
        setImmediate(() => app.quit())
      })
      await ends(pid)
      await expect
        .poll(() => [works.pid, shell, codex.pid, codexServer].map(processAlive), {
          timeout: KOLOFT_ENDS_WITHIN_MS
        })
        .toEqual([false, false, false, false])
    } finally {
      await app.close().catch(() => {})
    }
  })

  // CODEX§47
  test('“Stop all & quit” ends a Codex session on this Mac with its server and the command it left running in the background, and leaves none of them', async ({
    env
  }) => {
    test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
    installCodex(env)
    codexTrustsWorkspaceA(env)
    const { app, page, pid } = await opens(env)
    try {
      const builds = await codexTitled(page, env, 'Builds')
      await type(page, builds.tab, '/bg sleep 657\r')
      await expect(parkedBadge(page, builds.tab)).toBeVisible({
        timeout: WORK_SHOWS_ITSELF_WITHIN_MS
      })
      const left = [builds.pid, ...keptCodexServers(env), ...codexCommandsLeftRunning(env)]
      expect(left).toHaveLength(3)
      expect(left.map(processAlive)).toEqual([true, true, true])

      await quitsLikeCmdQ(app)
      await expect(quitQuestion(page)).toContainText('Builds')
      await quitQuestion(page).getByRole('button', { name: 'Stop all & quit' }).click()
      await ends(pid)
      await expect
        .poll(() => left.map(processAlive), { timeout: KOLOFT_ENDS_WITHIN_MS })
        .toEqual([false, false, false])
      await expect.poll(() => processesNaming('sleep 657')).toEqual([])
    } finally {
      await app.close().catch(() => {})
    }
  })

  // ADR-0062 CODEX§47
  test('a Codex session here that rests long enough without Koloft is stopped with its server, and resumed when Koloft opens; one that waits for an approval, which is answered once Koloft is back, or runs a command in the background, which its row still shows and ⌘Q still asks about, is kept on its server; closing that tab then ends its server and the command', async ({
    env
  }) => {
    test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
    env.launchEnv.KOLOFT_STOPS_WHAT_RESTS_MS = String(AT_REST_LONG_ENOUGH_MS)
    installCodex(env)
    codexTrustsWorkspaceA(env)
    codexScreenReconnectsAsTheRealOne(env)
    let { app, page, pid } = await opens(env)
    try {
      const rests = await codexTitled(page, env, 'Rests')
      const restsServer = keptCodexServers(env).at(-1)!
      const asks = await codexTitled(page, env, 'Asks')
      const asksServer = keptCodexServers(env).at(-1)!
      await type(page, asks.tab, 'please approve\r')
      await shows(page, asks.tab, 'st-approval')
      const builds = await codexTitled(page, env, 'Builds')
      const buildsServer = keptCodexServers(env).at(-1)!
      await type(page, builds.tab, '/bg sleep 658\r')
      await expect(parkedBadge(page, builds.tab)).toBeVisible({
        timeout: WORK_SHOWS_ITSELF_WITHIN_MS
      })
      const [command] = codexCommandsLeftRunning(env)
      expect(new Set([restsServer, asksServer, buildsServer]).size).toBe(3)
      const screensOpened = codexCalls(env).length

      await keepsRunningAndQuits({ app, page, pid })
      await expect
        .poll(() => [rests.pid, restsServer].map(processAlive), {
          timeout: WORK_SHOWS_ITSELF_WITHIN_MS + SEVERAL_TIMES_THAT_REST_MS
        })
        .toEqual([false, false])
      await new Promise((resolve) => setTimeout(resolve, SEVERAL_TIMES_THAT_REST_MS))
      expect([asks.pid, asksServer, builds.pid, buildsServer, command].map(processAlive)).toEqual([
        true,
        true,
        true,
        true,
        true
      ])

      ;({ app, page, pid } = await opens(env))
      await expect
        .poll(() => codexCalls(env).slice(screensOpened), { timeout: RESUMED_WITHIN_MS })
        .toEqual([expect.objectContaining({ method: 'thread/resume', sessionId: rests.sessionId })])
      await expect
        .poll(async () => (await openNow(page)).tabs.map((t) => t.id), {
          timeout: RESUMED_WITHIN_MS
        })
        .toEqual(expect.arrayContaining([asks.tab, builds.tab]))
      await shows(page, asks.tab, 'st-approval')
      await expect(parkedBadge(page, builds.tab)).toBeVisible({ timeout: RESUMED_WITHIN_MS })

      await quitsLikeCmdQ(app)
      await expect(quitQuestion(page)).toContainText('Builds')
      await page.keyboard.press('Escape')
      await expect(quitQuestion(page)).toHaveCount(0)

      await switchToRow(page, row(page, asks.tab))
      await type(page, asks.tab, 'y')
      await expect
        .poll(() => codexAnswers(fakeCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')), {
          timeout: WORK_SHOWS_ITSELF_WITHIN_MS
        })
        .toContain('Codex fixture answered: please approve')
      await shows(page, asks.tab, 'st-waiting')

      await switchToRow(page, row(page, builds.tab))
      await closeActiveTab(app, page)
      await expect
        .poll(() => [builds.pid, buildsServer, command].map(processAlive), {
          timeout: KOLOFT_ENDS_WITHIN_MS
        })
        .toEqual([false, false, false])
    } finally {
      await app.close().catch(() => {})
    }
  })

  // ADR-0062 CODEX§4
  test('a helper agent still at work in a Codex session here when Koloft was quit to keep it running is on that row as working again once Koloft is back, under the name it had, whichever way Codex spawned it, and keeps the session from going to sleep until it ends', async ({
    env
  }) => {
    test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
    env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
    env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
    installCodex(env)
    codexTrustsWorkspaceA(env)
    codexScreenReconnectsAsTheRealOne(env)
    let { app, page, pid } = await opens(env)
    try {
      const left: (Omit<HelperAtWork, 'row'> & { tab: string })[] = []
      for (const { title, line, onceItEnds } of SESSIONS_THAT_SPAWN_A_HELPER) {
        const codex = await codexTitled(page, env, title)
        left.push({
          tab: codex.tab,
          name: await startsAHelperThatOutlastsTheCase(page, row(page, codex.tab), env.home, line),
          onceItEnds,
          itsSessionIsAwake: () => processAlive(codex.pid)
        })
      }
      const onScreen = await claudeTitled(page, env, 'ws-b', 'On screen')

      await keepsRunningAndQuits({ app, page, pid })
      ;({ app, page, pid } = await opens(env))
      await switchToRow(page, row(page, onScreen.tab))
      await theHelpersKeepTheirSessionsAwakeUntilTheyEnd({
        page,
        home: env.home,
        helpers: left.map((helper) => ({ ...helper, row: row(page, helper.tab) })),
        pastTheirSleepTimeMs: 2 * (WAITING_TO_IDLE_MS + IDLE_TO_SLEEP_MS)
      })
    } finally {
      await app.close().catch(() => {})
    }
  })

  // ADR-0062
  test('what rests long enough without Koloft is stopped, a finished session and an empty terminal, and the session is resumed when Koloft opens; one that waits for an approval or an answer, whose ask is as old as it was and not told of again, or still runs something, and a terminal that runs a command, are kept', async ({
    env
  }) => {
    test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
    env.launchEnv.KOLOFT_STOPS_WHAT_RESTS_MS = String(AT_REST_LONG_ENOUGH_MS)
    fs.writeFileSync(path.join(env.home, 'fake-claude-bg-ms'), LONGER_THAN_ANY_ONE_TEST_MS)
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    let { app, page, pid } = await opens(env)
    try {
      const agy = await startAgyInWsAAndEndItsFirstTurn(page)
      const agyPid = agySessionCalls(env).at(-1)!.pid
      const agyLaunches = agySessionCalls(env).length
      const finished = await claudeTitled(page, env, 'ws-b', 'Finished')
      await openSessionTerminal(app, page)
      const emptyShell = await panelShellPid(page, 'empty')
      await openSessionTerminal(app, page)
      const busyShell = await panelShellPid(page, 'busy')
      await runIn(page, panelTerm(page), 'sleep 654')
      const asks = await claudeTitled(page, env, 'ws-b', 'Asks')
      await type(page, asks.tab, '/bash true\r')
      await shows(page, asks.tab, 'st-approval')
      const wantsAnAnswer = await claudeTitled(page, env, 'ws-b', 'Wants an answer')
      await type(page, wantsAnAnswer.tab, '/ask Which one?|Red|Blue\r')
      await shows(page, wantsAnAnswer.tab, 'st-approval')
      const builds = await claudeTitled(page, env, 'ws-b', 'Builds')
      await type(page, builds.tab, '/bg-shell\r')
      await expect(oneStillRunning(row(page, builds.tab))).toBeVisible({
        timeout: WORK_SHOWS_ITSELF_WITHIN_MS
      })
      const kept = [asks, wantsAnAnswer, builds]
      const askedAt = async (): Promise<Record<string, number>> =>
        Object.fromEntries(
          (await pendingAttention(page))
            .filter(({ kind }) => kind === 'approval')
            .map(({ tabId, at }) => [tabId, at])
        )
      const askedFirst = await askedAt()
      expect(Object.keys(askedFirst).sort()).toEqual([asks.tab, wantsAnAnswer.tab].sort())
      const shells = (await openNow(page)).shells
      const launches = readCalls(env).length

      await keepsRunningAndQuits({ app, page, pid })
      await expect
        .poll(() => [finished.pid, agyPid, emptyShell].map(processAlive), {
          timeout: WORK_SHOWS_ITSELF_WITHIN_MS
        })
        .toEqual([false, false, false])
      await new Promise((resolve) => setTimeout(resolve, SEVERAL_TIMES_THAT_REST_MS))
      expect([...kept.map(({ pid }) => pid), busyShell].map(processAlive)).toEqual(
        Array(4).fill(true)
      )

      ;({ app, page, pid } = await opens(env))
      const calls = await waitForCalls(env, launches + 1)
      expect(calls.slice(launches).map(resumedId)).toEqual([finished.sessionId])
      await expect.poll(() => agySessionCalls(env).length).toBe(agyLaunches + 1)
      await expect
        .poll(async () => (await openNow(page)).tabs.length, { timeout: RESUMED_WITHIN_MS })
        .toBe(5)
      const back = await openNow(page)
      const ids = back.tabs.map((t) => t.id)
      expect(ids).toEqual(expect.arrayContaining(kept.map(({ tab }) => tab)))
      expect([agy, finished.tab].some((id) => ids.includes(id))).toBe(false)
      await expect
        .poll(async () => {
          const now = await openNow(page)
          const resumed = now.tabs.find((t) => t.sessionId === finished.sessionId)
          return now.shells.map((s) => [s.id, !!resumed && s.ownerTabId === resumed.id])
        })
        .toEqual([[shells[1].id, true]])
      await shows(page, asks.tab, 'st-approval')
      await shows(page, wantsAnAnswer.tab, 'st-approval')
      expect(await askedAt()).toEqual(askedFirst)
      expect(
        (await osOutlets(app)).notifications.filter(({ title }) => /Asks|Wants/.test(title))
      ).toEqual([])
      await expect(oneStillRunning(row(page, builds.tab))).toBeVisible()
      await switchToRow(page, row(page, wantsAnAnswer.tab))
      await type(page, wantsAnAnswer.tab, '1')
      await expect.poll(() => terminalText(page, wantsAnAnswer.tab)).toContain('Picked: Red')
    } finally {
      await app.close().catch(() => {})
    }
  })

  // PLATFORM§96
  test('when macOS stops what was left running, the next launch resumes the session and says so in a notice, whose button opens the Login Items page and closes it; the launch after that says nothing', async ({
    env
  }) => {
    test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
    let { app, page, pid } = await opens(env)
    const notice = (): Locator => page.locator('.toast.notice')
    try {
      const works = await claudeTitled(page, env, 'ws-a', 'Works')
      await type(page, works.tab, '/busy\r')
      await shows(page, works.tab, 'st-working')
      await keepsRunningAndQuits({ app, page, pid })
      process.kill(terminalHost(env), 'SIGTERM')
      await expect.poll(() => processAlive(works.pid), { timeout: 30_000 }).toBe(false)

      ;({ app, page, pid } = await opens(env))
      await expect(notice()).toContainText('macOS stopped what you left running')
      expect(resumedId((await waitForCalls(env, 2))[1])).toBe(works.sessionId)
      await notice().getByRole('button', { name: 'Open System Settings' }).click()
      await expect(notice()).toHaveCount(0)
      await expect
        .poll(() => readExternalOpens(env))
        .toEqual([expect.stringContaining('LoginItems-Settings')])

      await app.close()
      ;({ app, page, pid } = await opens(env))
      await waitForCalls(env, 3)
      await expect(notice()).toHaveCount(0)
    } finally {
      await app.close().catch(() => {})
    }
  })

  // ADR-0062
  test('when Koloft cannot read the key to what it left running, it says so in a notice that stays, and starts no second copy of a session that still runs; opened again with the key back, it has that session in the same tab', async ({
    env
  }) => {
    test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
    let { app, page, pid } = await opens(env)
    try {
      const works = await claudeTitled(page, env, 'ws-a', 'Works')
      await type(page, works.tab, '/busy\r')
      await shows(page, works.tab, 'st-working')
      await keepsRunningAndQuits({ app, page, pid })
      const withTheKey = fs.readFileSync(env.keychainFile, 'utf8')
      const { [KEY_OF_THE_TERMINAL_HOSTS]: itsKey, ...others } = JSON.parse(withTheKey)
      expect(itsKey).toBeDefined()
      fs.writeFileSync(env.keychainFile, JSON.stringify(others))
      fs.chmodSync(env.keychainFile, 0o400)

      ;({ app, page, pid } = await opens(env))
      await new Promise((resolve) => setTimeout(resolve, A_SECOND_COPY_WOULD_HAVE_STARTED_MS))
      await expect(page.locator('.toast.notice')).toContainText(
        'could not reach the sessions you left running'
      )
      expect(readCalls(env)).toHaveLength(1)
      expect(processAlive(works.pid)).toBe(true)
      await quitsLikeCmdQ(app)
      await ends(pid)
      fs.chmodSync(env.keychainFile, 0o600)
      fs.writeFileSync(env.keychainFile, withTheKey)

      ;({ app, page, pid } = await opens(env))
      await shows(page, works.tab, 'st-working')
      expect(readCalls(env)).toHaveLength(1)
      expect(processAlive(works.pid)).toBe(true)
    } finally {
      await app.close().catch(() => {})
    }
  })

  // ADR-0062
  test('a Workbench terminal that ran on is back under its session: one that sleeps, which shows it once woken, and one Koloft could not reopen as its worktree is gone, once the owner opens it', async ({
    env
  }) => {
    test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
    env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
    env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
    env.launchEnv.KOLOFT_STOPS_WHAT_RESTS_MS = String(AT_REST_LONG_ENOUGH_MS)
    gitInit(env.workspaces.a)
    let { app, page, pid } = await opens(env)
    const itsTerminalRuns = async (command: string): Promise<{ id: string; pid: number }> => {
      await openSessionTerminal(app, page)
      const pid = await panelShellPid(page, 'shell')
      await runIn(page, panelTerm(page), command)
      return { id: (await openNow(page)).shells.at(-1)!.id, pid }
    }
    const aTerminalOpenedUnderItWhileItSleeps = async (
      ownerTabId: string
    ): Promise<{ id: string; pid: number }> => {
      const itsPid = path.join(env.home, 'its-pid')
      const made = await page.evaluate(
        ([owner, cwd]) =>
          window.api.terminal.create({ kind: 'shell', cwd, util: true, ownerTabId: owner }),
        [ownerTabId, env.workspaces.b]
      )
      if (!made.ok) throw new Error(made.code)
      await type(page, made.id, `echo $$ > '${itsPid}'; sleep 654\r`)
      await expect.poll(() => linesIn(itsPid), { timeout: WORK_SHOWS_ITSELF_WITHIN_MS }).toBe(1)
      return { id: made.id, pid: Number(fs.readFileSync(itsPid, 'utf8')) }
    }
    const rowOf = (title: string): Locator => page.locator('.ws .ws-tab', { hasText: title })
    const showsItsTerminalOnceOpened = async (title: string, id: string): Promise<void> => {
      await switchToRow(page, rowOf(title))
      await expect(page.locator(`.wb-panel .wb-term[data-pty="${id}"]`)).toHaveCount(1, {
        timeout: RESUMED_WITHIN_MS
      })
      const tab = await activeTab(page)
      const { shells } = await openNow(page)
      expect(shells.find((shell) => shell.id === id)?.ownerTabId).toBe(tab)
    }
    try {
      const sleeps = await claudeTitled(page, env, 'ws-b', 'Sleeps')
      setNextSessionTitle(env, 'Lost its folder')
      const dlg = await openWorktreeSession(page, 'ws-a')
      await dlg.getByRole('textbox').fill('gone')
      await page.keyboard.press('Enter')
      const [, lost] = await waitForCalls(env, 2)
      await expect(rowOf('Lost its folder')).toHaveClass(/st-waiting|st-idle/, {
        timeout: WORK_SHOWS_ITSELF_WITHIN_MS
      })
      const underLost = await itsTerminalRuns('sleep 655')
      await expect.poll(() => processAlive(sleeps.pid), { timeout: 40_000 }).toBe(false)
      const underSleeps = await aTerminalOpenedUnderItWhileItSleeps(sleeps.tab)
      const itsShells = [underSleeps, underLost].map((shell) => shell.pid)

      await keepsRunningAndQuits({ app, page, pid })
      await expect
        .poll(() => processAlive(lost.pid), { timeout: WORK_SHOWS_ITSELF_WITHIN_MS })
        .toBe(false)
      fs.rmSync(path.join(env.workspaces.a, '.claude', 'worktrees', 'gone'), { recursive: true })

      ;({ app, page, pid } = await opens(env, async () => {
        const app = await launchApp(env)
        const page = await app.firstWindow()
        await expect(
          page.locator('.toast-msg', { hasText: /“Lost its folder” needs you/ })
        ).toBeVisible({ timeout: RESUMED_WITHIN_MS })
        return { app, page }
      }))
      expect(itsShells.map(processAlive)).toEqual([true, true])
      expect(readCalls(env)).toHaveLength(2)

      await showsItsTerminalOnceOpened('Sleeps', underSleeps.id)
      await showsItsTerminalOnceOpened('Lost its folder', underLost.id)
      const again = readCalls(env).slice(2).map(resumedId)
      expect(again).toEqual([sleeps.sessionId, lost.sessionId])
      expect(itsShells.map(processAlive)).toEqual([true, true])
    } finally {
      await app.close().catch(() => {})
    }
  })

  // ADR-0062
  test('when the terminal host dies while Koloft is open, the row of a session it held says that Koloft’s own terminal host stopped and no notification blames something outside Koloft, and a session started after that still has its koloft and open commands, and both go on through a quit and the next launch, as does one nobody has said a word in, which keeps its row', async ({
    env
  }) => {
    test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
    let { app, page, pid } = await opens(env)
    const itsCommandsWork = async (tab: string, shows: string): Promise<void> => {
      expect(await koloftInSession(page, tab, 'session list')).toBe('0')
      fs.writeFileSync(path.join(env.workspaces.b, shows), '<p>shown</p>')
      await openViaAgent(page, path.join(env.workspaces.b, shows))
      await expect(openTabs(page).filter({ hasText: shows })).toHaveCount(1)
    }
    try {
      const lost = await claudeTitled(page, env, 'ws-a', 'Lost')
      const host = terminalHost(env)
      process.kill(host, 'SIGKILL')
      await expect.poll(() => processAlive(lost.pid)).toBe(false)
      await expect(row(page, lost.tab).locator('.ws-tab-act')).toHaveText(
        'Koloft’s own terminal host stopped, and this terminal with it'
      )
      await expect
        .poll(async () => (await osOutlets(app)).notifications)
        .toContainEqual({ title: 'Lost', body: `${attentionReason({ kind: 'exited' })} · ws-a` })

      const next = await claudeTitled(page, env, 'ws-b', 'Next')
      await itsCommandsWork(next.tab, 'first.html')
      await openSessionTerminal(app, page)
      await runIn(page, panelTerm(page), 'sleep 654')
      fs.writeFileSync(path.join(env.home, 'fake-claude-lazy'), '')
      await startSessionIn(page, 'ws-b')
      const [, , silent] = await waitForCalls(env, 3)
      await expect.poll(() => activeTab(page)).not.toBe(next.tab)
      const silentTab = await activeTab(page)
      await expect
        .poll(() => terminalText(page, silentTab), { timeout: WORK_SHOWS_ITSELF_WITHIN_MS })
        .toContain('bound, no')
      await keepsRunningAndQuits({ app, page, pid })
      ;({ app, page, pid } = await opens(env))
      await expect
        .poll(async () => (await openNow(page)).tabs.map((t) => t.id), {
          timeout: RESUMED_WITHIN_MS
        })
        .toEqual(expect.arrayContaining([next.tab, silentTab]))
      expect([next.pid, silent.pid].map(processAlive)).toEqual([true, true])
      await expect(row(page, silentTab)).toHaveCount(1)
      await switchToRow(page, row(page, next.tab))
      await itsCommandsWork(next.tab, 'second.html')
    } finally {
      await app.close().catch(() => {})
    }
  })

  // ADR-0062
  test('a terminal host that hangs is ended when Koloft opens, and its session is resumed; until then a scheduled task starts no run', async ({
    env
  }) => {
    test.setTimeout(TWO_MINUTES_OF_STEPS_MS)
    let { app, page, pid } = await opens(env)
    try {
      const works = await claudeTitled(page, env, 'ws-a', 'Works')
      await type(page, works.tab, '/busy\r')
      await shows(page, works.tab, 'st-working')
      const saved = await page.evaluate(
        (workspacePath) =>
          window.api.cron.save({
            workspacePath,
            name: 'Nightly',
            task: 'hi',
            schedule: { kind: 'daily', at: '03:00' },
            permission: 'same',
            enabled: false
          }),
        env.workspaces.b
      )
      if (!saved.ok) throw new Error(saved.errors.join())
      await keepsRunningAndQuits({ app, page, pid })
      const host = terminalHost(env)
      process.kill(host, 'SIGSTOP')

      ;({ app, page, pid } = await opens(env))
      const startsARun = await page.evaluate((id) => window.api.cron.runNow(id), saved.job.id)
      expect(startsARun).toEqual({ ok: false, reason: 'not-ready' })
      const [, again] = await waitForCalls(env, 2)
      expect(resumedId(again)).toBe(works.sessionId)
      expect([host, works.pid].map(processAlive)).toEqual([false, false])
      await expect(page.locator('.ws .ws-tab')).toHaveCount(1)
    } finally {
      await app.close().catch(() => {})
    }
  })
})
