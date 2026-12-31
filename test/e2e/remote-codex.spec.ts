import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { randomUUID } from 'crypto'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { codexThreadNamesHeartbeat } from '../../src/agents/codex/main/codexMirror'
import { test, expect, osOutlets, pendingAttention, quitAndClose } from './helpers/app'
import { portOffset } from '../../src/shared/worktreeName'
import { barePath } from '../../src/shared/remoteKey'
import {
  CODEX_ASKS_AND_WAITS,
  NO_FILE_SIDE_PANEL,
  STATUS_LINE_CONFIG
} from '../../src/agents/codex/main/codexLaunchConfig'
import {
  ENDED_FROM_OUTSIDE,
  agentRow,
  centerTerm,
  chooseBackend,
  codexAccountsWithLimits,
  gitInit,
  gitRepoWithAnIncludedEnv,
  INCLUDED_ENV,
  killSession,
  menuItemTexts,
  newSessionInWith,
  oneStillRunning,
  handedFromKoloft,
  openMenu,
  openWorktreeSession,
  processAlive,
  readCalls,
  restoreOffered,
  runIn,
  closeActiveTab,
  sendShortcut,
  ERASED_BY_COMMAND_BACKSPACE,
  FAKE_SESSION_TITLE,
  KEPT_AFTER_COMMAND_BACKSPACE,
  sendALineErasedByCommandBackspaceThenAnother,
  sendTwoLinesJoinedByShiftEnter,
  settingsOnDisk,
  startSessionIn,
  switchToRow,
  terminalText,
  termIds,
  TWO_LINE_PROMPT,
  waitForCalls,
  waitStartupTurnOver,
  worktreeDialog,
  wsMenuTexts,
  wsRows
} from './helpers/p1'
import {
  addRemoteWorkspace,
  aHeldTabScriptIsOver,
  boundRemoteSession,
  breakConnection,
  healConnection,
  heartbeatsAnsweredAsking,
  codexServerAlive as serverAlive,
  holdCallsNamingAllOf,
  holdNoCallBesidesThoseAlreadyHeld,
  installCodexOnFakeRemote,
  killFakeRemote,
  launchWithRemote,
  letHeldCallsThrough,
  machineCodexLog,
  machineHome,
  MAC_CODEX_ACCESS_TOKEN,
  promptContextsOnTheMachine,
  remoteDir,
  remoteKey,
  REMOTE_WS_NAME,
  seedRemoteWorkspace,
  sshCommands
} from './helpers/remote'
import {
  E2E_CODEX_ACCOUNT,
  processesNaming,
  seededAccount,
  seedSettings,
  type E2EEnv
} from './helpers/env'
import { answerAsItsScreenSays } from './helpers/answerByCode'
import { aYesForAnAskTheOwnerAnsweredRunsNothingOfTheNext } from './helpers/codexAsks'
import { koloftInSession } from './helpers/remoteTab'
import {
  aHelperBroughtBackKeepsItAwakeUntilClosed,
  aFinishedHelperShowsForNewWorkButNotForAMessage,
  aHelperFinishes,
  anOldSessionAsksAgainUntilThePersonPicksTheModel,
  ASKS_TO_RUN_AN_MCP_TOOL,
  eachAnswerReachesTheAskTheRowNames,
  eachNewGoesByTheSwitchOfThatMomentUntilThePersonPicks,
  codexAnswers,
  backgroundTerminalsEnded,
  codexOpensStatusAsAReportInPages,
  CODEX_KEEPS_A_THREAD_NOBODY_FOLLOWS_MS,
  codexPromptsSent,
  expectEveryStatusPageOnceAndNoChat,
  fakeCodexLog,
  MCP_TOOL_APPROVAL_LINE,
  leavesTwoConversationsUntilCodexClosesTheSecond,
  modelPicks,
  restoreFrom,
  seedAnOldCodexSessionWhereAModelApproves,
  SESSIONS_THAT_SPAWN_A_HELPER,
  startsAHelperThatOutlastsTheCase,
  stopsFromItsCard,
  theHelpersKeepTheirSessionsAwakeUntilTheyEnd,
  threadsLetGo,
  threadsOpenedWith,
  toolApprovalAnswers,
  type CodexWireLine,
  type HelperAtWork,
  type ThreadOpenedWith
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
import { turnOffItsOnlyAccountRestartAndSeeWhy } from './helpers/restartNoAccount'
import { BROWSER } from './helpers/browser'
import { hostResolverSwitch, startEchoServer } from './helpers/fixtureServer'
import { ownerWrites } from './helpers/instructions'
import {
  aNoIsNotAskedAgainAndTheWorkspaceMenuTakesItBack,
  aYesStartsItAgainWithTheProjectsSettings,
  bringsItsOwnCodexSettings,
  codexTrustsItAlready,
  type CodexInAProject
} from './helpers/projectSettings'
import {
  LAUNCHED_WITH_SUFFIX,
  THE_STANDING_INSTRUCTIONS_CHANGED
} from '../../src/main/standingInstructions'

test.setTimeout(180_000)

const A_CLI_STEP_FINISHES_WITHIN_MS = 60_000
const PAGE_HOST_THAT_IS_NOT_THE_MAC = 'remote-page.test'

const KOLOFT_SHIM_WAITS_UP_TO_10S_PLUS_ROOM_MS = 30_000
const WAITING_TO_IDLE_MS = 1000
const IDLE_TO_SLEEP_MS = 3000
const TURN_OUTLIVES_THE_QUIT_MS = 15_000
const A_TYPED_PROMPT_REACHES_THE_LINE_MS = 1000
const A_DEAD_SERVER_IS_NOTICED_AND_REPLACED_WITHIN_MS = 40_000
const A_PASS_WRITTEN_OUT = /KOLOFT_TAB_PASS=[0-9a-f]{16}/

interface TuiCall {
  pid: number
  argv: string[]
  cwd: string
  effectiveCwd: string
  sessionId: string
  method: string
}

interface ServerCall {
  pid: number
  argv: string[]
  cwd: string
  codexHome: string
  tabId: string | null
  portOffset: string | null
}

function tuiCalls(env: E2EEnv): TuiCall[] {
  const file = path.join(env.home, 'fake-codex-calls.jsonl')
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as TuiCall)
}

function machineServers(env: E2EEnv): ServerCall[] {
  return machineCodexLog<ServerCall>(env, 'fake-codex-server-calls.jsonl').filter((c) =>
    c.argv.includes('--listen')
  )
}

function stdioServers(env: E2EEnv): ServerCall[] {
  return machineCodexLog<ServerCall>(env, 'fake-codex-server-calls.jsonl').filter((c) =>
    c.argv.includes('--stdio')
  )
}

function sideServers(env: E2EEnv): ServerCall[] {
  return stdioServers(env).filter((c) => c.codexHome.endsWith(KOLOFTS_CODEX_HOME))
}

function historyListings(env: E2EEnv): number {
  return machineCodexLog<{ direction: string; frame: { method?: string } }>(
    env,
    'fake-codex-wire.jsonl'
  ).filter(({ direction, frame }) => direction === 'client' && frame.method === 'thread/list')
    .length
}

function shellOfTheCodexOnTheMachine(
  page: Page,
  env: E2EEnv
): (command: string) => Promise<string> {
  let steps = 0
  return async (command) => {
    steps += 1
    const out = path.join(remoteDir(env), `.step-${steps}.out`)
    await runIn(
      page,
      centerTerm(page),
      `/sh (${command}) > ${out}.part 2>&1; mv ${out}.part ${out}`
    )
    await expect
      .poll(() => fs.existsSync(out), { timeout: A_CLI_STEP_FINISHES_WITHIN_MS })
      .toBe(true)
    return fs.readFileSync(out, 'utf8')
  }
}

async function startRemoteCodex(page: Page, env: E2EEnv): Promise<ServerCall> {
  const before = machineServers(env).length
  await newSessionInWith(page, REMOTE_WS_NAME, 'Codex')
  await expect.poll(() => machineServers(env).length, { timeout: 60_000 }).toBe(before + 1)
  await expect(
    wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'Codex fixture session' })
  ).toHaveClass(/st-waiting/, { timeout: 60_000 })
  return machineServers(env)[before]
}

async function aRemoteCodexTabBesideAClaudeOneHere(
  page: Page,
  env: E2EEnv
): Promise<CodexTabWithASender> {
  await addRemoteWorkspace(page, env)
  await startSessionIn(page, 'ws-b')
  const sender = wsRows(page, 'ws-b').first()
  await expect(sender).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
  await startRemoteCodex(page, env)
  const { tabId, id } = await boundRemoteSession(page, 'codex')
  return {
    page,
    home: machineHome(env),
    codexTab: tabId,
    codexId: id,
    senderTab: (await sender.getAttribute('data-tab-id'))!
  }
}

const inAProjectOnTheMachine = (page: Page, env: E2EEnv): CodexInAProject => ({
  page,
  wsName: REMOTE_WS_NAME,
  folder: remoteDir(env),
  servers: () => machineServers(env),
  screens: () => tuiCalls(env),
  wire: () => machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')
})

function proxyLines(env: E2EEnv): number[] {
  return execFileSync('ps', ['-eo', 'pid=,command='], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.includes('app-server proxy') && line.includes(machineHome(env)))
    .map((line) => Number(line.trim().split(/\s+/)[0]))
}

const threadsOpenedOnTheMachine = (env: E2EEnv): ThreadOpenedWith[] =>
  threadsOpenedWith(machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl'))

function aReadOnlyAccountAndAMachineThatAllowsEverything(env: E2EEnv): void {
  fs.mkdirSync(remoteDir(env), { recursive: true })
  const accounts = path.join(env.home, '.codex')
  const machines = path.join(machineHome(env), '.codex')
  for (const dir of [accounts, machines]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(accounts, 'config.toml'), 'sandbox_mode = "read-only"\n')
  fs.writeFileSync(
    path.join(machines, 'config.toml'),
    'sandbox_mode = "danger-full-access"\napproval_policy = "never"\n' +
      `[projects."${fs.realpathSync(remoteDir(env))}"]\ntrust_level = "trusted"\n`
  )
}

function turnStartsTheMachineGot(env: E2EEnv, text: string): number {
  return codexPromptsSent(machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')).filter(
    (sent) => sent === text
  ).length
}

async function liveCodexThreads(page: Page): Promise<string[]> {
  const all = await page.evaluate(() => window.api.sessions.list())
  return all
    .filter((s) => s.backendId === 'codex' && s.alive && s.nativeSessionId)
    .map((s) => s.nativeSessionId!)
    .sort()
}

const KOLOFT_ENDS_WITHIN_MS = 30_000
const LAYOUT_SAVE_DEBOUNCE_SETTLE_MS = 3000
const KEY_OF_THE_TERMINAL_HOSTS = 'koloft-dev-terminal-hosts'

const serversFolder = (env: E2EEnv): string => path.join(machineHome(env), '.koloft', 'cx')

function writtenBesideTheServer(
  env: E2EEnv,
  serverTab: string,
  what: 'keeper' | 'thread'
): string | undefined {
  const servers = serversFolder(env)
  if (!fs.existsSync(servers)) return undefined
  for (const instance of fs.readdirSync(servers)) {
    const file = path.join(servers, instance, `${serverTab}.${what}`)
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim()
  }
  return undefined
}

function keeperOf(env: E2EEnv, serverTab: string): number | undefined {
  const pid = writtenBesideTheServer(env, serverTab, 'keeper')
  return pid === undefined ? undefined : Number(pid)
}

const nothingOfKoloftsCodexRunsThere = (env: E2EEnv): Promise<void> =>
  expect.poll(() => processesNaming(serversFolder(env)), { timeout: 60_000 }).toEqual([])

async function keepsRunningAndQuits({
  app,
  page
}: {
  app: ElectronApplication
  page: Page
}): Promise<void> {
  const pid = app.process().pid!
  await app.evaluate(({ app }) => void setImmediate(() => app.quit()))
  await page
    .locator('.modal')
    .filter({ hasText: 'Quit Koloft?' })
    .getByRole('button', { name: 'Keep running & quit' })
    .click()
  await expect.poll(() => processAlive(pid), { timeout: KOLOFT_ENDS_WITHIN_MS }).toBe(false)
}

interface LeftRunning {
  serverTab: string
  keeper: number
  threadId: string
}

async function quitsWithTheAnswerKeepRunning({
  app,
  page
}: {
  app: ElectronApplication
  page: Page
}): Promise<void> {
  const pid = app.process().pid!
  await page.evaluate(() => window.api.app.approveQuit(true)).catch(() => {})
  await expect.poll(() => processAlive(pid), { timeout: KOLOFT_ENDS_WITHIN_MS }).toBe(false)
}

async function quitsAskingNothing({ app }: { app: ElectronApplication }): Promise<void> {
  const pid = app.process().pid!
  await app.evaluate(({ app }) => void setImmediate(() => app.quit()))
  await expect.poll(() => processAlive(pid), { timeout: KOLOFT_ENDS_WITHIN_MS }).toBe(false)
}

async function twoCodexSessionsLeftRunningThere(env: E2EEnv): Promise<LeftRunning[]> {
  const first = await launchWithRemote(env)
  try {
    await addRemoteWorkspace(first.page, env)
    for (const started of [1, 2]) {
      await newSessionInWith(first.page, REMOTE_WS_NAME, 'Codex')
      await expect.poll(() => machineServers(env).length, { timeout: 60_000 }).toBe(started)
    }
    await expect(
      wsRows(first.page, REMOTE_WS_NAME).and(first.page.locator('.st-waiting'))
    ).toHaveCount(2, { timeout: 60_000 })
    const besideThem = (): (string | undefined)[] =>
      machineServers(env).flatMap(({ tabId }) => [
        writtenBesideTheServer(env, tabId!, 'keeper'),
        writtenBesideTheServer(env, tabId!, 'thread')
      ])
    await expect.poll(() => besideThem().every(Boolean), { timeout: 30_000 }).toBe(true)
    await quitsWithTheAnswerKeepRunning(first)
  } finally {
    await quitAndClose(first.app)
  }
  const left = machineServers(env).map(({ tabId }) => ({
    serverTab: tabId!,
    keeper: keeperOf(env, tabId!)!,
    threadId: writtenBesideTheServer(env, tabId!, 'thread')!
  }))
  expect(stillRunningOf(env, left)).toEqual(left)
  return left
}

const stillRunningOf = (env: E2EEnv, left: LeftRunning[]): LeftRunning[] =>
  left.filter((l) => serverAlive(env, l.serverTab) && processAlive(l.keeper))

const looksForTheServerOf = (threadId: string): string[] => ['"$D"/*.thread', threadId]
const READS_THE_LOGIN_PATH = ['KOLOFT_LOGIN_PATH_FILE']
const STARTS_THE_SERVER_OF_A_TAB = ['.koloft/tabs/', '.sh" start']

async function openedAgainAndQuitWithBothStillOnTheirWayBack(
  env: E2EEnv,
  [notFoundYet, foundThere]: LeftRunning[],
  quits: (opened: { app: ElectronApplication; page: Page }) => Promise<void>
): Promise<void> {
  const before = { held: sshCommands(env, 'held').length, end: sshCommands(env, 'end').length }
  const nowThereIsOne = (phase: 'held' | 'end', texts: string[]): boolean =>
    sshCommands(env, phase)
      .slice(before[phase])
      .some((sent) => texts.every((text) => sent.includes(text)))
  holdCallsNamingAllOf(env, looksForTheServerOf(notFoundYet.threadId), READS_THE_LOGIN_PATH)
  const opened = await launchWithRemote(env)
  try {
    await expect
      .poll(
        () =>
          nowThereIsOne('held', looksForTheServerOf(notFoundYet.threadId)) &&
          nowThereIsOne('end', looksForTheServerOf(foundThere.threadId)) &&
          nowThereIsOne('held', READS_THE_LOGIN_PATH),
        { timeout: 60_000 }
      )
      .toBe(true)
    holdNoCallBesidesThoseAlreadyHeld(env)
    expect(await termIds(opened.page)).toEqual([])
    await quits(opened)
  } finally {
    await quitAndClose(opened.app)
    letHeldCallsThrough(env)
  }
}

async function bothAreBack(page: Page, env: E2EEnv, threadIds: string[]): Promise<void> {
  const resumed = (): string[] =>
    tuiCalls(env)
      .filter((c) => c.method === 'thread/resume')
      .map((c) => c.sessionId)
      .sort()
  await expect.poll(resumed, { timeout: 90_000 }).toEqual([...threadIds].sort())
  await expect(wsRows(page, REMOTE_WS_NAME).and(page.locator('.st-waiting, .st-idle'))).toHaveCount(
    2,
    { timeout: 90_000 }
  )
}

async function koloftExitsIn(page: Page, tabId: string): Promise<string[]> {
  return [...(await terminalText(page, tabId)).matchAll(/koloft exit=(\d+)/g)].map((m) => m[1])
}

const KOLOFTS_CODEX_HOME = path.join('.koloft', 'codex-home')
const PLAIN_CODEX_HOME = '.codex'

function aSessionLeftThere(
  env: E2EEnv,
  codexHome: string,
  preview: string
): { id: string; file: string } {
  const sessions = path.join(machineHome(env), codexHome, 'sessions')
  fs.mkdirSync(sessions, { recursive: true })
  const id = randomUUID()
  const file = path.join(sessions, `${id}.json`)
  const now = Math.floor(Date.now() / 1000)
  fs.writeFileSync(
    file,
    JSON.stringify({
      id,
      cwd: fs.realpathSync(remoteDir(env)),
      path: path.join(sessions, `${id}.jsonl`),
      name: null,
      preview,
      createdAt: now,
      updatedAt: now,
      cliVersion: '0.161.0',
      source: codexHome === PLAIN_CODEX_HOME ? 'cli' : 'vscode',
      threadSource: 'user',
      ephemeral: false,
      status: { type: 'notLoaded' },
      turns: []
    })
  )
  return { id, file }
}

test.describe('Codex on a remote workspace: its app-server runs on the machine, its screen on this Mac, signed in from this Mac', () => {
  test.afterEach(({ env }) => killFakeRemote(env))

  // ADR-0039 CODEX§15
  test("E-RC-24: a thread another Koloft starts in Koloft's Codex home on the machine while this one is open turns Restore session on for the remote workspace with nothing else done, and deleting it there turns it off again", async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await expect
        .poll(() => heartbeatsAnsweredAsking(env, codexThreadNamesHeartbeat), { timeout: 60_000 })
        .toBeGreaterThan(0)
      expect(await restoreOffered(page, REMOTE_WS_NAME)).toBe(false)
      const { file } = aSessionLeftThere(env, KOLOFTS_CODEX_HOME, 'started by another Koloft')
      await expect.poll(() => restoreOffered(page, REMOTE_WS_NAME), { timeout: 30_000 }).toBe(true)
      const answersWhenListed = heartbeatsAnsweredAsking(env, codexThreadNamesHeartbeat)
      await expect
        .poll(() => heartbeatsAnsweredAsking(env, codexThreadNamesHeartbeat), { timeout: 30_000 })
        .toBeGreaterThan(answersWhenListed + 1)
      fs.unlinkSync(file)
      await expect.poll(() => restoreOffered(page, REMOTE_WS_NAME), { timeout: 30_000 }).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0039 CODEX§15 CODEX§47
  test('E-RC-42: a session a person started with plain codex in a terminal on the machine is offered by Restore session beside the one an older Koloft started there, each opens in a tab, and a plain one started while Koloft is open turns up with nothing else done', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    seedSettings(env, { hintsOff: true })
    fs.mkdirSync(remoteDir(env), { recursive: true })
    const left = [
      { title: 'typed in a terminal there', home: PLAIN_CODEX_HOME },
      { title: 'left by an older Koloft', home: KOLOFTS_CODEX_HOME }
    ].map(({ title, home }) => ({ title, ...aSessionLeftThere(env, home, title) }))
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const opensInATab = async ({ title, id }: { title: string; id: string }): Promise<void> => {
        const opened = tuiCalls(env).length
        await restoreFrom(page, REMOTE_WS_NAME, title)
        await expect.poll(() => tuiCalls(env).length, { timeout: 60_000 }).toBe(opened + 1)
        expect(tuiCalls(env)[opened]).toMatchObject({ method: 'thread/resume', sessionId: id })
        await expect(wsRows(page, REMOTE_WS_NAME).filter({ hasText: title })).toHaveClass(
          /st-waiting|st-idle/,
          { timeout: 60_000 }
        )
      }
      for (const session of left) await opensInATab(session)

      await expect.poll(() => restoreOffered(page, REMOTE_WS_NAME), { timeout: 30_000 }).toBe(false)
      const title = 'typed there while Koloft is open'
      const later = { title, ...aSessionLeftThere(env, PLAIN_CODEX_HOME, title) }
      await expect.poll(() => restoreOffered(page, REMOTE_WS_NAME), { timeout: 30_000 }).toBe(true)
      await opensInATab(later)
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0039 ADR-0047 CODEX§16
  test("E-RC-01: a Codex session there starts its own app-server on the machine in Koloft's Codex home, signed in with the Mac account's token that never lands on the machine, told on its first start to ask first and write only in its folder, with its sandbox open to the network and Koloft's reply-language hook trusted and run there; it binds in the sidebar, and closing its tab ends that server", async ({
    env
  }) => {
    seedSettings(env, { skipPermissions: false })
    installCodexOnFakeRemote(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const server = await startRemoteCodex(page, env)
      expect(server).toMatchObject({
        cwd: fs.realpathSync(remoteDir(env)),
        codexHome: path.join(machineHome(env), '.koloft', 'codex-home')
      })
      expect(server.tabId).toMatch(/^pty-/)
      expect(server.argv).toContain('sandbox_workspace_write.network_access=true')
      expect(machineCodexLog(env, 'fake-codex-logins.jsonl')).toEqual([
        { type: 'chatgptAuthTokens', accessToken: MAC_CODEX_ACCESS_TOKEN, accountId: 'mac-account' }
      ])
      expect(fs.existsSync(path.join(server.codexHome, 'auth.json'))).toBe(false)
      const tui = tuiCalls(env)
      expect(tui).toHaveLength(1)
      expect(tui[0]).toMatchObject({ cwd: remoteDir(env), effectiveCwd: remoteDir(env) })
      expect(tui[0].argv.join(' ')).toContain('-a on-request -s workspace-write')
      expect(serverAlive(env, server.tabId!)).toBe(true)
      const replyLanguage = machineCodexLog<{ event: string; stdout: string }>(
        env,
        'fake-codex-hook-output.jsonl'
      ).find((h) => h.event === 'UserPromptSubmit')
      expect(replyLanguage?.stdout).toContain(
        "The user's latest message begins: «Codex fixture session"
      )

      await sendShortcut(app, 'shortcut:close-tab')
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/cold/, { timeout: 30_000 })
      await expect.poll(() => serverAlive(env, server.tabId!), { timeout: 30_000 }).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§15 CODEX§16 CODEX§17
  test("E-RC-26: a Codex session there reads the machine owner's own ~/.codex/AGENTS.md and the skills in ~/.codex/skills from Koloft's Codex home, beside Koloft's own skill, and its app-server is handed the owner's own developer_instructions from ~/.codex/config.toml first, then Koloft's after them", async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    const ownersRules = '# Rules\nAlways answer in French.\n'
    const ownersInstructions = 'Answer like a pirate, said the machine owner.'
    const owner = path.join(machineHome(env), '.codex')
    fs.mkdirSync(owner, { recursive: true })
    fs.writeFileSync(path.join(owner, 'AGENTS.md'), ownersRules, { mode: 0o600 })
    fs.writeFileSync(
      path.join(owner, 'config.toml'),
      `developer_instructions = ${JSON.stringify(ownersInstructions)}\nmodel = "gpt-5.5"\n`,
      { mode: 0o600 }
    )
    const ownersSkill = '---\nname: ship\ndescription: d\n---\nShip it the way the owner does.\n'
    fs.mkdirSync(path.join(owner, 'skills', 'ship'), { recursive: true })
    fs.writeFileSync(path.join(owner, 'skills', 'ship', 'SKILL.md'), ownersSkill)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const server = await startRemoteCodex(page, env)
      expect(fs.readFileSync(path.join(server.codexHome, 'AGENTS.md'), 'utf8')).toBe(ownersRules)
      const skill = (name: string): string =>
        fs.readFileSync(path.join(server.codexHome, 'skills', name, 'SKILL.md'), 'utf8')
      expect(skill('ship')).toBe(ownersSkill)
      expect(skill('koloft')).toMatch(/^---\nname: koloft\n/)
      const handed = server.argv
        .filter((a) => a.startsWith('developer_instructions='))
        .map((a) => JSON.parse(a.slice('developer_instructions='.length)) as string)
      expect(handed).toHaveLength(1)
      expect(handed[0].startsWith(`${ownersInstructions}\n\n`)).toBe(true)
      expect(handed[0].slice(ownersInstructions.length)).toContain('You are running inside Koloft')
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§14 CODEX§16
  test('E-RC-25: a Codex session there whose screen on this Mac stops before the thread opens at Codex’s question about a retiring model gets "1. Try new model" picked by Koloft, and then starts on the machine and binds', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    fs.writeFileSync(path.join(env.home, 'fake-codex-retiring-model'), '')
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startRemoteCodex(page, env)
      expect(modelPicks(env)).toEqual([{ pid: tuiCalls(env)[0].pid, kept: false }])
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0039 CODEX§15 CODEX§16
  test('E-RC-14: a Codex session there whose Mac account is a pasted OpenAI API key signs the machine’s app-server in with that key, which never lands on the machine, and binds in the sidebar', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    const key = 'sk-proj-e2e-made-up-key'
    fs.writeFileSync(
      path.join(env.userData, 'codex-homes', E2E_CODEX_ACCOUNT, 'auth.json'),
      JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: key })
    )
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const server = await startRemoteCodex(page, env)
      expect(machineCodexLog(env, 'fake-codex-logins.jsonl')).toEqual([
        { type: 'apiKey', accessToken: null, accountId: null, apiKey: key }
      ])
      expect(fs.existsSync(path.join(server.codexHome, 'auth.json'))).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })

  test('after Koloft is reopened, the first remote Codex session started before any limit read has answered signs in on the machine with the account that had room when Koloft was last open, not the full one listed first', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    seedRemoteWorkspace(env)
    const signedIn = (name: string, usedPercent: number): void => {
      const home = path.join(env.userData, 'codex-homes', name)
      fs.mkdirSync(home, { recursive: true })
      fs.writeFileSync(
        path.join(home, 'auth.json'),
        JSON.stringify({
          usedPercent,
          tokens: { access_token: `${name}-access-token`, account_id: name }
        })
      )
    }
    signedIn(E2E_CODEX_ACCOUNT, 100)
    signedIn('roomy', 10)
    seedSettings(env, {
      hintsOff: true,
      accounts: [
        ...(settingsOnDisk(env).accounts as Record<string, unknown>[]),
        seededAccount('roomy', 'codex-home')
      ]
    })
    const lastOpen = await launchWithRemote(env)
    try {
      await expect.poll(() => codexAccountsWithLimits(lastOpen.page), { timeout: 30_000 }).toBe(2)
    } finally {
      await quitAndClose(lastOpen.app)
    }

    fs.writeFileSync(path.join(env.home, 'fake-codex-account-read-fails'), '')
    const { app, page } = await launchWithRemote(env)
    try {
      await startRemoteCodex(page, env)
      await expect
        .poll(() => machineCodexLog(env, 'fake-codex-logins.jsonl'), { timeout: 30_000 })
        .toEqual([
          { type: 'chatgptAuthTokens', accessToken: 'roomy-access-token', accountId: 'roomy' }
        ])
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§4
  test("a command Codex leaves running in the background on the machine, its own or a helper agent's, is stopped from its row's card, also once /new left its conversation behind for longer than Codex keeps one nobody follows: Koloft asks the app-server there to end it in the thread that ran it, it says it did, the row's badge goes, and only then does it close the thread", async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    fs.writeFileSync(
      path.join(machineHome(env), 'fake-codex-holds-a-left-thread-ms'),
      String(CODEX_KEEPS_A_THREAD_NOBODY_FOLLOWS_MS)
    )
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startRemoteCodex(page, env)
      const row = wsRows(page, REMOTE_WS_NAME)
      const badge = row.locator('.ws-tab-parked')
      await runIn(page, centerTerm(page), '/bg sleep 600')
      await expect(badge).toBeVisible({ timeout: 30_000 })
      await badge.click()
      await page.locator('.tbu-pop.parked').getByRole('button', { name: 'Stop sleep 600' }).click()
      await expect(badge).toHaveCount(0, { timeout: 30_000 })
      await runIn(page, centerTerm(page), '/helper-bg sleep 700')
      await expect(badge).toBeVisible({ timeout: 30_000 })
      await expect(row).not.toHaveClass(/\bst-bg-run\b/, { timeout: 30_000 })
      await runIn(page, centerTerm(page), '/bg sleep 800')
      const [left] = tuiCalls(env)
      const wire = (): CodexWireLine[] => machineCodexLog(env, 'fake-codex-wire.jsonl')
      await leavesTwoConversationsUntilCodexClosesTheSecond({
        page,
        row,
        screens: () => tuiCalls(env),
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

  // CODEX§2 CODEX§16
  test('E-RC-16: ⇧⏎ in a remote Codex tab starts a new line in the prompt instead of sending it, and ⏎ then sends both lines as one prompt to the app-server on the machine', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startRemoteCodex(page, env)
      await sendTwoLinesJoinedByShiftEnter(page, centerTerm(page))
      await expect
        .poll(() => codexPromptsSent(machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')))
        .toContain(TWO_LINE_PROMPT)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§16 CODEX§25
  test('E-RC-21: ⌘⌫ in a remote Codex tab reaches the TUI as Ctrl-U, so what was typed on the line before it never reaches the app-server on the machine', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startRemoteCodex(page, env)
      await sendALineErasedByCommandBackspaceThenAnother(page, centerTerm(page))
      const sent = (): unknown[] =>
        codexPromptsSent(machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl'))
      await expect.poll(sent).toContain(KEPT_AFTER_COMMAND_BACKSPACE)
      expect(JSON.stringify(sent())).not.toContain(ERASED_BY_COMMAND_BACKSPACE)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§27
  test("E-RC-11:a file a shell command of a Codex session there made joins that session's written files, read from the machine through the mirror", async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    const { app, page } = await launchWithRemote(env)
    try {
      gitInit(remoteDir(env))
      await addRemoteWorkspace(page, env)
      await startRemoteCodex(page, env)
      await runIn(page, centerTerm(page), '/sh printf made > shell-made.txt')
      const made = path.join(fs.realpathSync(remoteDir(env)), 'shell-made.txt')
      await expect
        .poll(
          async () => {
            const all = await page.evaluate(() => window.api.sessions.list())
            const codex = all.find((s) => s.backendId === 'codex' && s.alive)
            return codex?.files?.filter((f) => f.access === 'wrote').map((f) => barePath(f.src))
          },
          { timeout: 60_000 }
        )
        .toEqual([made])
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§4
  test('a child agent a Codex session there leaves running shows on its row the working lamp with ↻, named by the task name Codex gave it, until it ends, and the row says Last: Started a helper', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    fs.writeFileSync(path.join(machineHome(env), 'fake-codex-child-ms'), '8000')
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startRemoteCodex(page, env)
      const row = wsRows(page, REMOTE_WS_NAME)
      await runIn(page, centerTerm(page), 'spawn task lint_checker')
      await expect(row).toHaveClass(/\bst-bg-run\b/, { timeout: 30_000 })
      await expect(row).toHaveClass(/\bst-working\b/)
      await expect(row.locator('.ws-tab-act')).toHaveText('Last: Started a helper: lint_checker')
      await oneStillRunning(row).click()
      await expect(page.locator('.tbu-pop.parked')).toContainText('agent · lint_checker · working')
      await page.keyboard.press('Escape')
      await expect(row).not.toHaveClass(/\bst-bg-run\b/, { timeout: 30_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RC-08: a remote Codex whose screen on this Mac dies before its session starts keeps its tab, row and last screen, and ⇧⌘R starts it again in that tab', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    const failOnStart = path.join(env.home, 'fake-codex-exit')
    fs.writeFileSync(failOnStart, '3')
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Codex')
      await expect(page.locator('.toast-msg')).toHaveText(
        'Codex closed before the session started (exit code 3)',
        { timeout: 60_000 }
      )
      const row = wsRows(page, REMOTE_WS_NAME)
      await expect(row).toHaveCount(1)
      await expect(row.locator('.ws-tab-sub')).toContainText('exited (code 3)')
      const [tabId] = await termIds(page)
      expect(await terminalText(page, tabId)).toContain('Codex fixture startup failure')

      fs.rmSync(failOnStart)
      const servers = machineServers(env).length
      await sendShortcut(app, 'shortcut:restart-session')
      await expect.poll(() => machineServers(env).length, { timeout: 60_000 }).toBe(servers + 1)
      await expect(row).toHaveCount(1)
      await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })
      await expect(row.locator('.ws-tab-sub')).not.toContainText('exited')
      expect(await termIds(page)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RC-10: a remote Codex that koloft session new started from a session on this Mac and whose screen dies before its session starts keeps its row, and ⇧⌘R starts it again in that tab', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    seedSettings(env, { hintsOff: true })
    const failOnStart = path.join(env.home, 'fake-codex-exit')
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, 'ws-a', { method: 'Claude' })
      fs.writeFileSync(failOnStart, '3')
      await runIn(
        page,
        centerTerm(page),
        `/koloft session new --backend codex --workspace ${remoteKey(env)} --name kid -- hello`
      )
      const row = wsRows(page, REMOTE_WS_NAME)
      await expect(row.locator('.ws-tab-sub')).toContainText('exited (code 3)', {
        timeout: 60_000
      })

      fs.rmSync(failOnStart)
      const servers = machineServers(env).length
      await switchToRow(page, row)
      await sendShortcut(app, 'shortcut:restart-session')
      await expect.poll(() => machineServers(env).length, { timeout: 60_000 }).toBe(servers + 1)
      await expect(row).toHaveCount(1)
      await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })
      await expect(row.locator('.ws-tab-sub')).not.toContainText('exited')
      expect(await termIds(page)).toHaveLength(2)
    } finally {
      await quitAndClose(app)
    }
  })

  test('koloft session command /status in a remote Codex session hands the caller every page of the report Codex opens on its screen as one answer, as in a local Codex tab, and closes it, so the next command, /compact, runs', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    codexOpensStatusAsAReportInPages(env)
    seedSettings(env, { hintsOff: true })
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startRemoteCodex(page, env)
      const [thread] = await liveCodexThreads(page)
      await startSessionIn(page, 'ws-a', { method: 'Claude' })

      await runIn(page, centerTerm(page), `/koloft session command ${thread} /status`)
      const status = (): string | undefined =>
        handedFromKoloft(env).find((m) =>
          /\(From Koloft:\) ⌨️ \*\*[^*]+\*\* ran \/status:\n```\n/.test(m)
        )
      await expect.poll(status, { timeout: 60_000 }).toBeTruthy()
      expectEveryStatusPageOnceAndNoChat(status()!)

      await runIn(page, centerTerm(page), `/koloft session command ${thread} /compact`)
      await expect
        .poll(() => handedFromKoloft(env), { timeout: 60_000 })
        .toContainEqual(expect.stringMatching(/⌨️ \*\*[^*]+\*\* ran \/compact:\nDone\./))
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RC-18: /new in a remote Codex tab binds its one row to the new thread on the machine, as /clear does in a remote Claude tab; the old thread waits in Restore session, which resumes it there in a tab of its own once Codex let it go, and ⇧⌘R on the tab resumes the new thread on the machine', async ({
    env
  }) => {
    test.setTimeout(240_000)
    installCodexOnFakeRemote(env)
    seedSettings(env, { hintsOff: true })
    const nextTitle = (title: string): void =>
      fs.writeFileSync(path.join(machineHome(env), 'fake-codex-next-title'), title)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const rows = wsRows(page, REMOTE_WS_NAME)
      fs.writeFileSync(path.join(machineHome(env), 'fake-codex-holds-a-left-thread-ms'), '0')
      nextTitle('Before new')
      await newSessionInWith(page, REMOTE_WS_NAME, 'Codex')
      await waitStartupTurnOver(page, REMOTE_WS_NAME, 'Before new')
      const [before] = tuiCalls(env)
      const [firstServer] = machineServers(env)
      const tabs = await termIds(page)

      nextTitle('After new')
      await runIn(page, centerTerm(page), '/new')
      await expect.poll(() => tuiCalls(env).length, { timeout: 30_000 }).toBe(2)
      const after = tuiCalls(env)[1]
      expect(after.method).toBe('thread/start')
      await expect
        .poll(() => liveCodexThreads(page), { timeout: 30_000 })
        .toEqual([after.sessionId])
      await expect(rows).toHaveText(/After new/)
      await expect(rows).toHaveClass(/\bactive\b/)
      expect(await termIds(page)).toEqual(tabs)
      expect(machineServers(env)).toHaveLength(1)
      await expect
        .poll(() => threadsLetGo(machineCodexLog(env, 'fake-codex-wire.jsonl')), {
          timeout: 30_000
        })
        .toEqual([before.sessionId])

      const listedBeforeTheDialog = historyListings(env)
      await openMenu(page, page.locator('.ws-head', { hasText: REMOTE_WS_NAME }))
      await page.locator('.menu .mi', { hasText: 'Restore session' }).click()
      const history = page.getByRole('dialog', {
        name: `Restore session · ${REMOTE_WS_NAME}`,
        exact: true
      })
      const entry = (title: RegExp): Locator =>
        history.getByRole('button').filter({ hasText: title })
      await expect(entry(/Before new/)).toHaveCount(1, { timeout: 30_000 })
      await expect
        .poll(() => historyListings(env), { timeout: 30_000 })
        .toBeGreaterThan(listedBeforeTheDialog)
      await expect(entry(/After new/)).toHaveCount(0)
      await entry(/Before new/).click()
      await expect.poll(() => tuiCalls(env).length, { timeout: 60_000 }).toBe(3)
      expect(tuiCalls(env)[2]).toMatchObject({
        method: 'thread/resume',
        sessionId: before.sessionId
      })
      expect(machineServers(env)).toHaveLength(2)
      await expect(rows).toHaveCount(2)

      const renewed = rows.filter({ hasText: /After new/ })
      await switchToRow(page, renewed)
      await sendShortcut(app, 'shortcut:restart-session')
      await expect.poll(() => tuiCalls(env).length, { timeout: 60_000 }).toBe(4)
      expect(tuiCalls(env)[3]).toMatchObject({
        method: 'thread/resume',
        sessionId: after.sessionId
      })
      expect(machineServers(env)).toHaveLength(3)
      await expect.poll(() => serverAlive(env, firstServer.tabId!), { timeout: 30_000 }).toBe(false)
      await expect(rows).toHaveCount(2)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§21
  test('a remote Codex conversation left by /new while it works asks on its own row with the red dot, and a click on it brings the question back in the same tab, on the same server, where a yes lets it finish', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    seedSettings(env, { hintsOff: true })
    fs.writeFileSync(path.join(env.home, 'fake-codex-draws-its-box'), '')
    const onTheMachine = (name: string, text: string): void =>
      fs.writeFileSync(path.join(machineHome(env), name), text)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startRemoteCodex(page, env)
      await waitStartupTurnOver(page, REMOTE_WS_NAME, 'Codex fixture session')
      const tabs = await termIds(page)
      const rows = wsRows(page, REMOTE_WS_NAME)
      const old = rows.filter({ hasText: 'Codex fixture session' })
      const redDot = old.locator('.ws-tab-unread:not(.just-done)')

      await runIn(page, centerTerm(page), 'approve later')
      await expect(old).toHaveClass(/st-working/, { timeout: 30_000 })
      onTheMachine('fake-codex-next-title', 'New work')
      await runIn(page, centerTerm(page), '/new')
      await waitStartupTurnOver(page, REMOTE_WS_NAME, 'New work')
      onTheMachine('fake-codex-approve-now', '')
      await expect(old).toHaveClass(/st-approval/, { timeout: 30_000 })
      await expect(old.locator('.ws-tab-act')).toHaveText('Wants to run: echo approved')
      await expect(redDot).toHaveCount(1)

      await old.click()
      await expect(old).toHaveClass(/\bactive\b/, { timeout: 30_000 })
      await expect.poll(() => terminalText(page, tabs[0])).toContain('Approve command?')
      expect(await termIds(page)).toEqual(tabs)
      expect(machineServers(env)).toHaveLength(1)
      await runIn(page, centerTerm(page), 'y')
      await expect(old).toHaveClass(/st-waiting/, { timeout: 30_000 })
      await expect(redDot).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RC-19: a remote Codex whose screen on this Mac is killed after its session started keeps its tab saying so, turns its row cold reading “killed (signal 9)”, ends its app-server on the machine and raises the “exited” mark — a hollow ring on its row and an OS notification — as a local Codex does; ⇧⌘R resumes the same thread on a new server there', async ({
    env
  }) => {
    test.setTimeout(240_000)
    installCodexOnFakeRemote(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const server = await startRemoteCodex(page, env)
      const row = wsRows(page, REMOTE_WS_NAME)
      const [tabId] = await termIds(page)
      const [{ pid, sessionId }] = tuiCalls(env)
      await expect.poll(() => pendingAttention(page), { timeout: 10_000 }).toHaveLength(1)
      expect(serverAlive(env, server.tabId!)).toBe(true)
      expect(processAlive(pid)).toBe(true)

      killSession(pid, env)

      await expect
        .poll(() => terminalText(page, tabId), { timeout: 30_000 })
        .toContain(`[Koloft] ${ENDED_FROM_OUTSIDE} (signal 9)`)
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await expect(row.locator('.ws-tab-sub')).toContainText('killed (signal 9)')
      await expect
        .poll(async () => (await pendingAttention(page)).map((a) => a.kind), { timeout: 30_000 })
        .toEqual(['exited'])
      await expect(row.locator('.ws-tab-unread.just-done')).toHaveCount(1)
      const [exited] = await pendingAttention(page)
      await expect
        .poll(async () => (await osOutlets(app)).notifications, { timeout: 10_000 })
        .toContainEqual({
          title: exited.title,
          body: `ended by something outside Koloft · ${REMOTE_WS_NAME}`
        })
      await expect.poll(() => serverAlive(env, server.tabId!), { timeout: 30_000 }).toBe(false)
      expect(await termIds(page)).toEqual([tabId])

      await sendShortcut(app, 'shortcut:restart-session')
      await expect.poll(() => tuiCalls(env).length, { timeout: 60_000 }).toBe(2)
      expect(tuiCalls(env)[1]).toMatchObject({ method: 'thread/resume', sessionId })
      expect(machineServers(env)).toHaveLength(2)
      await expect.poll(() => liveCodexThreads(page), { timeout: 30_000 }).toEqual([sessionId])
      await expect(row).not.toHaveClass(/\bcold\b/)
      expect(await termIds(page)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0039 CODEX§16
  test("E-RC-02: a closed remote Codex session resumes from its row on a new server there; koloft inside it answers from this Koloft, and Koloft's Codex home there holds the koloft skill; and when its ssh line drops, the next prompt still gets its answer, and so does one typed while the line was dying, once", async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const first = await startRemoteCodex(page, env)
      const threadId = tuiCalls(env)[0].sessionId
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/cold/, { timeout: 30_000 })

      await wsRows(page, REMOTE_WS_NAME).click()
      await expect.poll(() => machineServers(env).length, { timeout: 60_000 }).toBe(2)
      await expect.poll(() => tuiCalls(env).length, { timeout: 60_000 }).toBe(2)
      const resumed = tuiCalls(env)[1]
      expect(resumed).toMatchObject({ method: 'thread/resume', sessionId: threadId })
      for (const { argv } of tuiCalls(env)) {
        expect(argv[argv.indexOf(NO_FILE_SIDE_PANEL) - 1]).toBe('-c')
        expect(argv[argv.indexOf(CODEX_ASKS_AND_WAITS) - 1]).toBe('-c')
      }
      const tabId = machineServers(env)[1].tabId!
      expect(tabId).not.toBe(first.tabId)
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/st-waiting|st-idle/, {
        timeout: 30_000
      })

      await page.evaluate(
        ([id, line]) => window.api.terminal.write(id, line),
        [tabId, '/koloft help\r']
      )
      await expect
        .poll(() => koloftExitsIn(page, tabId), {
          timeout: KOLOFT_SHIM_WAITS_UP_TO_10S_PLUS_ROOM_MS
        })
        .toEqual(['0'])
      await expect(wsRows(page, REMOTE_WS_NAME).locator('.ws-tab-act')).toHaveText(
        'Last: Ran koloft help'
      )
      expect(
        fs.readFileSync(
          path.join(machineHome(env), '.koloft', 'codex-home', 'skills', 'koloft', 'SKILL.md'),
          'utf8'
        )
      ).toMatch(/^---\nname: koloft\n/)

      const turnsDone = async (): Promise<number> =>
        (await terminalText(page, tabId)).split('Codex done').length - 1
      const before = await turnsDone()
      const dropped = proxyLines(env)
      expect(dropped).toHaveLength(1)
      process.kill(dropped[0], 'SIGKILL')
      await expect
        .poll(() => proxyLines(env).filter((pid) => pid !== dropped[0]), { timeout: 30_000 })
        .toHaveLength(1)
      await page.evaluate(
        ([id, line]) => window.api.terminal.write(id, line),
        [tabId, 'after the drop\r']
      )
      await expect.poll(turnsDone, { timeout: 60_000 }).toBe(before + 1)
      expect(
        fs.readFileSync(path.join(machineHome(env), 'fake-codex-wire.jsonl'), 'utf8')
      ).toContain('Codex fixture answered: after the drop')
      expect(machineCodexLog(env, 'fake-codex-logins.jsonl')).toHaveLength(3)

      const dying = proxyLines(env)
      expect(dying).toHaveLength(1)
      process.kill(dying[0], 'SIGSTOP')
      try {
        await page.evaluate(
          ([id, line]) => window.api.terminal.write(id, line),
          [tabId, 'into the dying line\r']
        )
        await expect.poll(() => terminalText(page, tabId)).toContain('into the dying line')
        await new Promise((r) => setTimeout(r, A_TYPED_PROMPT_REACHES_THE_LINE_MS))
        expect(turnStartsTheMachineGot(env, 'into the dying line')).toBe(0)
      } finally {
        process.kill(dying[0], 'SIGKILL')
      }
      await expect.poll(turnsDone, { timeout: 60_000 }).toBe(before + 2)
      expect(turnStartsTheMachineGot(env, 'into the dying line')).toBe(1)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§34
  test('E-RC-09: when the Codex screen on this Mac loses its connection mid-turn, it connects again over a new line to the same app-server on the machine, which finishes the turn it was running, and the tab answers the next prompt', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    fs.writeFileSync(path.join(env.home, 'fake-codex-reconnects'), '')
    fs.writeFileSync(path.join(machineHome(env), 'fake-codex-busy-ms'), '4000')
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const server = await startRemoteCodex(page, env)
      const tabId = server.tabId!
      const row = wsRows(page, REMOTE_WS_NAME)
      const type = (line: string): Promise<void> => runIn(page, centerTerm(page), line)
      await type('/busy')
      await expect(row).toHaveClass(/st-working/, { timeout: 30_000 })
      await type('/drop')
      await expect
        .poll(() => fakeCodexLog<{ sessionId: string }>(env, 'fake-codex-reconnects.jsonl'))
        .toEqual([expect.objectContaining({ sessionId: tuiCalls(env)[0].sessionId })])
      await expect(row).toHaveClass(/st-waiting/, { timeout: 30_000 })
      await type('after the drop')
      const answers = (): string[] =>
        codexAnswers(machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl'))
      await expect
        .poll(answers, { timeout: 60_000 })
        .toContain('Codex fixture answered: after the drop')
      expect(answers()).toContain('Codex fixture answered: /busy')
      expect(machineServers(env)).toHaveLength(1)
      expect(serverAlive(env, tabId)).toBe(true)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§34 ADR-0039
  test('E-RC-36: when the app-server on the machine dies under an idle remote Codex tab opened by resuming a closed session, the next prompt is answered, once, by a new app-server there, on the screen and the thread the tab had; koloft inside it still works, and closing the tab ends the new one too', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startRemoteCodex(page, env)
      const threadId = tuiCalls(env)[0].sessionId
      const row = wsRows(page, REMOTE_WS_NAME)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(row).toHaveClass(/cold/, { timeout: 30_000 })
      await row.click()
      await expect.poll(() => tuiCalls(env).length, { timeout: 60_000 }).toBe(2)
      await expect(row).toHaveClass(/st-waiting|st-idle/, { timeout: 30_000 })
      const [, resumed] = machineServers(env)
      const tabId = resumed.tabId!

      killSession(resumed.pid, env)
      await expect.poll(() => serverAlive(env, tabId)).toBe(false)
      await page.evaluate(
        ([id, line]) => window.api.terminal.write(id, line),
        [tabId, 'after its server died\r']
      )
      await expect
        .poll(() => terminalText(page, tabId), {
          timeout: A_DEAD_SERVER_IS_NOTICED_AND_REPLACED_WITHIN_MS
        })
        .toContain('Codex done')
      expect(codexAnswers(machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl'))).toContain(
        'Codex fixture answered: after its server died'
      )
      expect(turnStartsTheMachineGot(env, 'after its server died')).toBe(1)
      expect(machineServers(env).map((server) => server.tabId)).toEqual([
        expect.any(String),
        tabId,
        tabId
      ])
      expect(tuiCalls(env)).toHaveLength(2)
      expect(processAlive(tuiCalls(env)[1].pid)).toBe(true)
      expect(await liveCodexThreads(page)).toEqual([threadId])

      expect(await koloftInSession(page, tabId, 'help')).toBe('0')
      expect(sshCommands(env).filter((command) => A_PASS_WRITTEN_OUT.test(command))).toEqual([])

      await sendShortcut(app, 'shortcut:close-tab')
      await expect.poll(() => serverAlive(env, tabId), { timeout: 30_000 }).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§34 ADR-0039
  test('E-RC-37: when the app-server on the machine dies in the middle of a turn and nobody types, the remote Codex row stops reading working by itself, the screen on this Mac connects again to a new app-server there on the same thread and shows the lost turn as interrupted, and the next prompt is answered', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    fs.writeFileSync(path.join(env.home, 'fake-codex-reconnects'), '')
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const { pid, tabId } = await startRemoteCodex(page, env)
      const row = wsRows(page, REMOTE_WS_NAME)
      const type = (line: string): Promise<void> => runIn(page, centerTerm(page), line)
      await type('hold this turn')
      await expect(row).toHaveClass(/st-working/, { timeout: 30_000 })

      killSession(pid, env)
      await expect(row).toHaveClass(/st-waiting/, {
        timeout: A_DEAD_SERVER_IS_NOTICED_AND_REPLACED_WITHIN_MS
      })
      await expect
        .poll(() => fakeCodexLog<{ sessionId: string }>(env, 'fake-codex-reconnects.jsonl'), {
          timeout: 30_000
        })
        .toEqual([expect.objectContaining({ sessionId: tuiCalls(env)[0].sessionId })])
      await expect.poll(() => terminalText(page, tabId!)).toContain('Conversation interrupted')

      await type('after the lost turn')
      await expect
        .poll(() => codexAnswers(machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')), {
          timeout: 60_000
        })
        .toContain('Codex fixture answered: after the lost turn')
      expect(turnStartsTheMachineGot(env, 'hold this turn')).toBe(1)
      expect(machineServers(env).map((server) => server.tabId)).toEqual([tabId, tabId])
      expect(tuiCalls(env)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§11
  test('E-RC-03: a Codex worktree session there gets its worktree made on the machine with the ignored files .worktreeinclude lists copied in there, its server the port offset of that name, with skip permission prompts on, approvals and the sandbox off, and its screen on this Mac the same status line as a local tab, limits left included', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    fs.mkdirSync(remoteDir(env), { recursive: true })
    fs.writeFileSync(path.join(remoteDir(env), 'README.md'), '# proj\n')
    gitRepoWithAnIncludedEnv(remoteDir(env))
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await expect
        .poll(
          async () => {
            await openMenu(page, page.locator('.ws-head', { hasText: REMOTE_WS_NAME }))
            const items = await menuItemTexts(page)
            await page.keyboard.press('Escape')
            await expect(page.locator('.menu')).toHaveCount(0)
            return items.join(' | ')
          },
          { timeout: 60_000 }
        )
        .toContain('New worktree session')
      await openWorktreeSession(page, REMOTE_WS_NAME)
      await worktreeDialog(page).locator('input').fill('rc-tree')
      await chooseBackend(page, 'Codex')
      await expect.poll(() => machineServers(env).length, { timeout: 60_000 }).toBe(1)
      const tree = path.join(remoteDir(env), '.claude', 'worktrees', 'rc-tree')
      expect(fs.existsSync(path.join(tree, '.git'))).toBe(true)
      expect(fs.readFileSync(path.join(tree, '.env'), 'utf8')).toBe(INCLUDED_ENV)
      expect(machineServers(env)[0]).toMatchObject({
        cwd: fs.realpathSync(tree),
        portOffset: String(portOffset('rc-tree'))
      })
      await expect.poll(() => tuiCalls(env).length, { timeout: 60_000 }).toBe(1)
      expect(tuiCalls(env)[0].argv.join(' ')).toContain('-a never -s danger-full-access')
      expect(tuiCalls(env)[0].argv).toContain(STATUS_LINE_CONFIG)
    } finally {
      await quitAndClose(app)
    }
  })

  test('closing a remote Codex worktree tab keeps its untouched worktree while a Claude Code tab on the machine works in it, and resuming that Codex session asks where to resume, naming the Claude Code session', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installCodexOnFakeRemote(env)
    fs.mkdirSync(remoteDir(env), { recursive: true })
    gitInit(remoteDir(env))
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await expect
        .poll(async () => (await wsMenuTexts(page, REMOTE_WS_NAME)).join(' | '), {
          timeout: 60_000
        })
        .toContain('New worktree session')
      await openWorktreeSession(page, REMOTE_WS_NAME)
      await worktreeDialog(page).locator('input').fill('rc-shared')
      await chooseBackend(page, 'Codex')
      const codexRow = wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'Codex fixture session' })
      await expect(codexRow).toHaveClass(/st-waiting/, { timeout: 60_000 })
      const tree = path.join(remoteDir(env), '.claude', 'worktrees', 'rc-shared')

      const listed = (c8: Locator): Locator =>
        c8.locator('.cb-row', { has: page.locator('.wt-name', { hasText: 'rc-shared' }) })
      await expect
        .poll(
          async () => {
            const c8 = await openWorktreeSession(page, REMOTE_WS_NAME)
            const shown = await listed(c8)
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
      fs.writeFileSync(path.join(machineHome(env), 'fake-claude-lazy'), '')
      await listed(worktreeDialog(page)).click()
      await expect(worktreeDialog(page)).toHaveCount(0)
      const [claude] = await waitForCalls(env, 1, 60_000)
      expect(fs.realpathSync(claude.cwd)).toBe(fs.realpathSync(tree))
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveCount(2, { timeout: 60_000 })
      await expect(page.locator('.ws .ws-tab.st-pending')).toHaveCount(0, { timeout: 60_000 })

      await switchToRow(page, codexRow)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(codexRow).toHaveClass(/cold/, { timeout: 30_000 })
      await codexRow.click()
      const resume = page.locator('.modal.lifecycle-modal')
      await expect(resume.locator('.ev-danger')).toHaveText(claude.sessionId, {
        timeout: 30_000
      })
      await page.keyboard.press('Escape')
      await expect(resume).toHaveCount(0)
      expect(fs.existsSync(path.join(tree, '.git'))).toBe(true)
      expect(
        execFileSync('git', ['branch', '--list', 'worktree-rc-shared'], {
          cwd: remoteDir(env),
          encoding: 'utf8'
        }).trim()
      ).not.toBe('')
    } finally {
      await quitAndClose(app)
    }
  })

  test('resuming a remote Claude Code worktree session while a Codex tab on the machine works in that worktree asks where to resume, naming the Codex session', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installCodexOnFakeRemote(env)
    fs.mkdirSync(remoteDir(env), { recursive: true })
    gitInit(remoteDir(env))
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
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
      await chooseBackend(page, 'Codex')
      const codexRow = wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'Codex fixture session' })
      await expect(codexRow).toHaveClass(/st-waiting/, { timeout: 60_000 })
      expect(fs.realpathSync(tuiCalls(env)[0].effectiveCwd)).toBe(fs.realpathSync(tree))

      await claudeRow.click()
      const resume = page.locator('.modal.lifecycle-modal')
      await expect(resume.locator('.ev-danger')).toHaveText('Codex fixture session', {
        timeout: 30_000
      })
      await page.keyboard.press('Escape')
      await expect(resume).toHaveCount(0)
      expect(readCalls(env)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§16
  test('E-RC-05: closing a remote Codex tab, restarting its session and closing it again all ask one app-server on the machine for its sessions, and no app-server is left there when Koloft quits', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startRemoteCodex(page, env)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/cold/, { timeout: 30_000 })
      await expect.poll(() => sideServers(env).length, { timeout: 30_000 }).toBe(1)
      await wsRows(page, REMOTE_WS_NAME).click()
      await expect.poll(() => machineServers(env).length, { timeout: 60_000 }).toBe(2)
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/st-waiting|st-idle/, {
        timeout: 30_000
      })
      await sendShortcut(app, 'shortcut:restart-session')
      await expect.poll(() => machineServers(env).length, { timeout: 60_000 }).toBe(3)
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/st-waiting|st-idle/, {
        timeout: 30_000
      })
      const listedBeforeTheLastClose = historyListings(env)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/cold/, { timeout: 30_000 })
      await expect
        .poll(() => historyListings(env), { timeout: 30_000 })
        .toBeGreaterThan(listedBeforeTheLastClose)
      expect(sideServers(env)).toHaveLength(1)
      expect(processAlive(sideServers(env)[0].pid)).toBe(true)
    } finally {
      await quitAndClose(app)
    }
    await expect
      .poll(() => stdioServers(env).filter(({ pid }) => processAlive(pid)), { timeout: 10_000 })
      .toEqual([])
  })

  test('E-RC-17: with no Codex account usable, restarting a remote Codex session says why, keeps its Codex and its app-server on the machine running, and starts no other', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const server = await startRemoteCodex(page, env)
      const row = wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'Codex fixture session' })

      await turnOffItsOnlyAccountRestartAndSeeWhy(app, page, 'codex')
      await expect(row).toHaveClass(/\bst-waiting\b/)
      await expect(row).not.toHaveClass(/\bcold\b/)
      expect(serverAlive(env, server.tabId!)).toBe(true)
      expect(machineServers(env)).toHaveLength(1)
      expect(tuiCalls(env)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RC-15: ⌘W on a remote Codex tab with ssh down closes the tab and says, naming the session by its title, that it is still running on the machine, where its app-server stays up', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const server = await startRemoteCodex(page, env)
      const [tabId] = await termIds(page)

      breakConnection(env)
      await sendShortcut(app, 'shortcut:close-tab')

      await expect(page.locator('.toast .toast-msg')).toHaveText(
        'Could not stop “Codex fixture session” on devbox: ssh exited with 255. It is still running there.'
      )
      await expect.poll(() => termIds(page), { timeout: 30_000 }).not.toContain(tabId)
      expect(serverAlive(env, server.tabId!)).toBe(true)
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0039
  // ADR-0039 CODEX§47
  test('E-RC-13: quitting Koloft to keep its sessions running leaves on the machine the app-server of every remote Codex tab beside its keeper, the working one finishing its turn with no screen connected; the next Koloft start ends only the server whose keeper is gone; and “Stop all & quit” ends every server there, a working one too, with its keeper', async ({
    env
  }) => {
    test.setTimeout(240_000)
    installCodexOnFakeRemote(env)
    fs.writeFileSync(
      path.join(machineHome(env), 'fake-codex-busy-ms'),
      String(TURN_OUTLIVES_THE_QUIT_MS)
    )
    const answers = (): string[] =>
      codexAnswers(machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl'))
    const first = await launchWithRemote(env)
    let idleTab = ''
    let workingTab = ''
    let keepers: number[] = []
    try {
      await addRemoteWorkspace(first.page, env)
      await newSessionInWith(first.page, REMOTE_WS_NAME, 'Codex')
      await expect.poll(() => machineServers(env).length, { timeout: 60_000 }).toBe(1)
      await newSessionInWith(first.page, REMOTE_WS_NAME, 'Codex')
      await expect.poll(() => machineServers(env).length, { timeout: 60_000 }).toBe(2)
      idleTab = machineServers(env)[0].tabId!
      workingTab = machineServers(env)[1].tabId!
      const rows = wsRows(first.page, REMOTE_WS_NAME)
      await expect(rows.and(first.page.locator('.st-waiting'))).toHaveCount(2, {
        timeout: 60_000
      })
      await first.page.evaluate(
        ([id, line]) => window.api.terminal.write(id, line),
        [workingTab, '/busy\r']
      )
      await expect(rows.and(first.page.locator('.st-working'))).toHaveCount(1, {
        timeout: 30_000
      })
      await expect
        .poll(() => [idleTab, workingTab].map((tab) => keeperOf(env, tab)).every(Boolean), {
          timeout: 30_000
        })
        .toBe(true)
      keepers = [idleTab, workingTab].map((tab) => keeperOf(env, tab)!)
      await keepsRunningAndQuits(first)
    } finally {
      await quitAndClose(first.app)
    }
    await expect
      .poll(answers, { timeout: TURN_OUTLIVES_THE_QUIT_MS + 30_000 })
      .toContain('Codex fixture answered: /busy')
    expect([idleTab, workingTab].map((tab) => serverAlive(env, tab))).toEqual([true, true])
    expect(keepers.map(processAlive)).toEqual([true, true])
    await killSession(keepers[0], env)
    await expect.poll(() => processAlive(keepers[0])).toBe(false)
    const threadIds = tuiCalls(env).map((c) => c.sessionId)

    const again = await launchWithRemote(env)
    try {
      await expect.poll(() => serverAlive(env, idleTab), { timeout: 60_000 }).toBe(false)
      expect(serverAlive(env, workingTab)).toBe(true)
      expect(processAlive(keepers[1])).toBe(true)
      await bothAreBack(again.page, env, threadIds)
    } finally {
      await quitAndClose(again.app)
    }
    await nothingOfKoloftsCodexRunsThere(env)
  })

  // ADR-0039
  test('E-RC-30: “Stop all & quit” right after Koloft was opened again ends the app-server and keeper there of every remote Codex session the last quit left running that is still on its way back with no tab yet: one Koloft has not found on the machine yet, and one it has', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    const left = await twoCodexSessionsLeftRunningThere(env)
    await openedAgainAndQuitWithBothStillOnTheirWayBack(env, left, ({ app }) => app.close())
    await nothingOfKoloftsCodexRunsThere(env)
  })

  // ADR-0039
  test('E-RC-31: when the machine cannot be reached at a “Stop all & quit” with remote Codex sessions still on their way back, the next Koloft start ends their app-servers there first and brings each session back on a new one, never joining the one the owner stopped', async ({
    env
  }) => {
    test.setTimeout(240_000)
    installCodexOnFakeRemote(env)
    const left = await twoCodexSessionsLeftRunningThere(env)
    await openedAgainAndQuitWithBothStillOnTheirWayBack(env, left, ({ app }) => {
      breakConnection(env)
      return app.close()
    })
    expect(stillRunningOf(env, left)).toEqual(left)
    healConnection(env)
    const callsMade = sshCommands(env).length

    const again = await launchWithRemote(env)
    try {
      await bothAreBack(
        again.page,
        env,
        left.map((l) => l.threadId)
      )
      const joined = sshCommands(env)
        .slice(callsMade)
        .filter((sent) => sent.includes('app-server proxy'))
      expect(
        left.filter((l) => joined.some((sent) => sent.includes(`${l.serverTab}.sock`)))
      ).toEqual([])
      expect(machineServers(env)).toHaveLength(4)
      expect(left.filter((l) => serverAlive(env, l.serverTab))).toEqual([])
    } finally {
      await quitAndClose(again.app)
    }
  })

  // ADR-0039
  test('E-RC-32: remote Codex sessions still on their way back outlive a quit where Koloft asked nothing, and one answered “Keep running & quit”; the next Koloft start joins the same app-servers, no new one started', async ({
    env
  }) => {
    test.setTimeout(240_000)
    installCodexOnFakeRemote(env)
    const left = await twoCodexSessionsLeftRunningThere(env)
    await openedAgainAndQuitWithBothStillOnTheirWayBack(env, left, quitsAskingNothing)
    await openedAgainAndQuitWithBothStillOnTheirWayBack(env, left, quitsWithTheAnswerKeepRunning)

    const again = await launchWithRemote(env)
    try {
      await bothAreBack(
        again.page,
        env,
        left.map((l) => l.threadId)
      )
      expect(stillRunningOf(env, left)).toEqual(left)
      expect(machineServers(env)).toHaveLength(2)
    } finally {
      await quitAndClose(again.app)
    }
  })

  // ADR-0039 CODEX§4
  test('a helper agent still at work in a Codex session there when Koloft was quit to keep it running is on that row as working again once Koloft is back, under the name it had, whichever way Codex spawned it, and keeps the session from going to sleep until it ends', async ({
    env
  }) => {
    test.setTimeout(360_000)
    installCodexOnFakeRemote(env)
    seedSettings(env, { hintsOff: true })
    env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
    env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
    const titled = (page: Page, title: string): Locator =>
      wsRows(page, REMOTE_WS_NAME).filter({ hasText: title })
    const left: (Omit<HelperAtWork, 'row'> & { title: string })[] = []
    const first = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(first.page, env)
      for (const { title, line, onceItEnds } of SESSIONS_THAT_SPAWN_A_HELPER) {
        fs.writeFileSync(path.join(machineHome(env), 'fake-codex-next-title'), title)
        await newSessionInWith(first.page, REMOTE_WS_NAME, 'Codex')
        const row = titled(first.page, title)
        await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })
        const serverTab = (await row.getAttribute('data-tab-id'))!
        left.push({
          title,
          name: await startsAHelperThatOutlastsTheCase(first.page, row, machineHome(env), line),
          onceItEnds,
          itsSessionIsAwake: () => serverAlive(env, serverTab)
        })
      }
      await startSessionIn(first.page, 'ws-a', { method: 'Claude' })
      await waitStartupTurnOver(first.page, 'ws-a')
      await keepsRunningAndQuits(first)
    } finally {
      await quitAndClose(first.app)
    }

    const again = await launchWithRemote(env)
    try {
      await switchToRow(again.page, wsRows(again.page, 'ws-a').first())
      await theHelpersKeepTheirSessionsAwakeUntilTheyEnd({
        page: again.page,
        home: machineHome(env),
        helpers: left.map((helper) => ({ ...helper, row: titled(again.page, helper.title) })),
        pastTheirSleepTimeMs: 2 * (WAITING_TO_IDLE_MS + IDLE_TO_SLEEP_MS)
      })
    } finally {
      await quitAndClose(again.app)
    }
  })

  // ADR-0039
  test('E-RC-33: “Stop all & quit” while the script that starts the app-server of a remote Codex tab still runs on the machine leaves no app-server and no keeper there, though that script goes on after the stop and after its ssh line is gone', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      holdCallsNamingAllOf(env, STARTS_THE_SERVER_OF_A_TAB)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Codex')
      await expect
        .poll(() => sshCommands(env, 'held').length, { timeout: 60_000 })
        .toBeGreaterThan(0)
      await app.close()
      expect(machineServers(env)).toEqual([])
    } finally {
      await quitAndClose(app)
      letHeldCallsThrough(env)
    }
    await expect.poll(() => aHeldTabScriptIsOver(env), { timeout: 60_000 }).toBe(true)
    await nothingOfKoloftsCodexRunsThere(env)
  })

  // ADR-0039 CODEX§16
  test('E-RC-27: a remote Codex tab whose turn was working when Koloft quit, and that finished on the machine while Koloft was closed, comes back after the relaunch with a new hollow ring on its row for that turn; the idle tab beside it keeps only the ring it already had', async ({
    env
  }) => {
    test.setTimeout(240_000)
    installCodexOnFakeRemote(env)
    fs.writeFileSync(
      path.join(machineHome(env), 'fake-codex-busy-ms'),
      String(TURN_OUTLIVES_THE_QUIT_MS)
    )
    const answers = (): string[] =>
      codexAnswers(machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl'))
    const sessionOfTab = async (page: Page, tabId: string): Promise<string | undefined> =>
      (await page.evaluate(() => window.api.sessions.list())).find((s) => s.tabId === tabId)
        ?.sessionId
    const ringsBySession = async (page: Page): Promise<Record<string, number>> =>
      Object.fromEntries(
        (await pendingAttention(page)).flatMap((mark) =>
          mark.kind === 'turn-done' && mark.sessionId ? [[mark.sessionId, mark.at]] : []
        )
      )
    const first = await launchWithRemote(env)
    let idleSession: string | undefined
    let workingSession: string | undefined
    let idleRingAt = 0
    let quitAt = 0
    try {
      await addRemoteWorkspace(first.page, env)
      await newSessionInWith(first.page, REMOTE_WS_NAME, 'Codex')
      await expect.poll(() => machineServers(env).length, { timeout: 60_000 }).toBe(1)
      await newSessionInWith(first.page, REMOTE_WS_NAME, 'Codex')
      await expect.poll(() => machineServers(env).length, { timeout: 60_000 }).toBe(2)
      const [idleTab, workingTab] = machineServers(env).map((s) => s.tabId!)
      const rows = wsRows(first.page, REMOTE_WS_NAME)
      await expect(rows.and(first.page.locator('.st-waiting'))).toHaveCount(2, {
        timeout: 60_000
      })
      await expect.poll(() => sessionOfTab(first.page, idleTab)).toBeTruthy()
      await expect.poll(() => sessionOfTab(first.page, workingTab)).toBeTruthy()
      idleSession = await sessionOfTab(first.page, idleTab)
      workingSession = await sessionOfTab(first.page, workingTab)
      await first.page.evaluate(
        ([id, line]) => window.api.terminal.write(id, line),
        [workingTab, '/busy\r']
      )
      await expect(rows.and(first.page.locator('.st-working'))).toHaveCount(1, {
        timeout: 30_000
      })
      await expect
        .poll(async () => Object.keys(await ringsBySession(first.page)), { timeout: 30_000 })
        .toEqual([idleSession])
      idleRingAt = (await ringsBySession(first.page))[idleSession!]
      quitAt = Date.now()
      await keepsRunningAndQuits(first)
    } finally {
      await quitAndClose(first.app)
    }
    await expect
      .poll(answers, { timeout: TURN_OUTLIVES_THE_QUIT_MS + 30_000 })
      .toContain('Codex fixture answered: /busy')

    const again = await launchWithRemote(env)
    try {
      await expect
        .poll(async () => Object.keys(await ringsBySession(again.page)).sort(), {
          timeout: 90_000
        })
        .toEqual([idleSession, workingSession].sort())
      const rings = await ringsBySession(again.page)
      expect(rings[idleSession!]).toBe(idleRingAt)
      expect(rings[workingSession!]).toBeGreaterThan(quitAt)
      await expect(
        wsRows(again.page, REMOTE_WS_NAME).locator('.ws-tab-unread.just-done')
      ).toHaveCount(2)
    } finally {
      await quitAndClose(again.app)
    }
  })

  // ADR-0039 ADR-0063 CODEX§47
  test('E-RC-28: a remote Codex tab waiting for an approval when Koloft quits to keep it running counts as work in the question, which does not say sessions there are not stopped; after the relaunch it is back on the same app-server, no second one started, where the approval is answered, and the koloft command inside it works for the new tab; its next turn there is told nothing about instructions, as none changed; the ones the owner then saves reach it, on that same app-server, at its next turn after Koloft crashed and is back, once', async ({
    env
  }) => {
    test.setTimeout(360_000)
    installCodexOnFakeRemote(env)
    const first = await launchWithRemote(env)
    let serverTab = ''
    let threadId = ''
    const WRITTEN = 'Answer in Chinese from now on.\n用 "$HOME" 和 \\ 也行。'
    const startedWith = (): string =>
      fs.readFileSync(
        path.join(
          machineHome(env),
          '.koloft',
          'hook-sessions',
          `${serverTab}${LAUNCHED_WITH_SUFFIX}`
        ),
        'utf8'
      )
    const toldAtANextTurn = async (page: Page, words: string): Promise<string[]> => {
      const row = wsRows(page, REMOTE_WS_NAME)
      const tabId = (await row.getAttribute('data-tab-id'))!
      const already = promptContextsOnTheMachine(env, 'codex', '').length
      await page.evaluate(
        ([id, line]) => window.api.terminal.write(id, line),
        [tabId, `${words}\r`]
      )
      await expect
        .poll(() => codexAnswers(machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')), {
          timeout: 60_000
        })
        .toContain(`Codex fixture answered: ${words}`)
      await expect(row).toHaveClass(/st-waiting/, { timeout: 30_000 })
      const handed = promptContextsOnTheMachine(env, 'codex', '').slice(already)
      expect(handed).toHaveLength(1)
      return handed.filter((text) => text.includes(THE_STANDING_INSTRUCTIONS_CHANGED))
    }
    try {
      await addRemoteWorkspace(first.page, env)
      serverTab = (await startRemoteCodex(first.page, env)).tabId!
      threadId = tuiCalls(env).at(-1)!.sessionId
      await runIn(first.page, centerTerm(first.page), 'please approve')
      await expect(wsRows(first.page, REMOTE_WS_NAME)).toHaveClass(/st-approval/, {
        timeout: 30_000
      })
      await first.app.evaluate(({ app }) => void setImmediate(() => app.quit()))
      const question = first.page.locator('.modal').filter({ hasText: 'Quit Koloft?' })
      await expect(question).toContainText('waiting for approval')
      await expect(question).not.toContainText('Sessions on remote machines are not stopped')
      await expect(question).not.toContainText('stop either way')
      await first.page.keyboard.press('Escape')
      await expect(question).toHaveCount(0)
      await keepsRunningAndQuits(first)
    } finally {
      await quitAndClose(first.app)
    }
    expect(serverAlive(env, serverTab)).toBe(true)
    const screensOpened = tuiCalls(env).length
    const itsServerStartedWith = startedWith()

    const again = await launchWithRemote(env)
    try {
      const row = wsRows(again.page, REMOTE_WS_NAME)
      await expect(row).toHaveClass(/st-approval/, { timeout: 90_000 })
      expect(tuiCalls(env).slice(screensOpened)).toEqual([
        expect.objectContaining({ method: 'thread/resume', sessionId: threadId })
      ])
      expect(machineServers(env).map((s) => s.tabId)).toEqual([serverTab])
      const tabId = (await row.getAttribute('data-tab-id'))!
      await switchToRow(again.page, row)
      await again.page.evaluate(([id]) => window.api.terminal.write(id, 'y'), [tabId])
      await expect
        .poll(() => codexAnswers(machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')), {
          timeout: 30_000
        })
        .toContain('Codex fixture answered: please approve')
      await expect(row).toHaveClass(/st-waiting/, { timeout: 30_000 })
      expect(await koloftInSession(again.page, tabId, 'session list')).toBe('0')
      expect(await toldAtANextTurn(again.page, 'with nothing changed')).toEqual([])
      await ownerWrites(again.page, REMOTE_WS_NAME, WRITTEN)
      await again.page.waitForTimeout(LAYOUT_SAVE_DEBOUNCE_SETTLE_MS)
      const koloft = again.app.process().pid!
      process.kill(koloft, 'SIGKILL')
      await expect.poll(() => processAlive(koloft), { timeout: KOLOFT_ENDS_WITHIN_MS }).toBe(false)
    } finally {
      await quitAndClose(again.app)
    }

    const afterTheCrash = await launchWithRemote(env)
    try {
      await expect(wsRows(afterTheCrash.page, REMOTE_WS_NAME)).toHaveClass(/st-(waiting|idle)/, {
        timeout: 90_000
      })
      await expect.poll(() => tuiCalls(env).length, { timeout: 60_000 }).toBe(screensOpened + 2)
      expect(await toldAtANextTurn(afterTheCrash.page, 'after the owner wrote')).toEqual([
        expect.stringContaining(WRITTEN)
      ])
      expect(await toldAtANextTurn(afterTheCrash.page, 'and once more')).toEqual([])
      expect(startedWith()).toBe(itsServerStartedWith)
      expect(machineServers(env).map((s) => s.tabId)).toEqual([serverTab])
    } finally {
      await quitAndClose(afterTheCrash.app)
    }
  })

  // ADR-0039 ADR-0062
  test('E-RC-29: when Koloft cannot read the key of its terminal host, ⌘Q still asks about a working remote Codex tab, lists a working tab on this Mac as one that stops either way, and keeping them stops the tab on this Mac and leaves the app-server running on the machine', async ({
    env
  }) => {
    test.setTimeout(240_000)
    installCodexOnFakeRemote(env)
    fs.writeFileSync(
      path.join(machineHome(env), 'fake-codex-busy-ms'),
      String(TURN_OUTLIVES_THE_QUIT_MS)
    )
    const withTheKey = JSON.parse(fs.readFileSync(env.keychainFile, 'utf8'))
    delete withTheKey[KEY_OF_THE_TERMINAL_HOSTS]
    fs.writeFileSync(env.keychainFile, JSON.stringify(withTheKey))
    fs.chmodSync(env.keychainFile, 0o400)
    const first = await launchWithRemote(env)
    let serverTab = ''
    let herePid = 0
    try {
      const callsBefore = readCalls(env).length
      await startSessionIn(first.page, 'ws-a')
      herePid = readCalls(env)[callsBefore].pid
      const here = wsRows(first.page, 'ws-a').first()
      const hereTab = (await here.getAttribute('data-tab-id'))!
      await first.page.evaluate(([id]) => window.api.terminal.write(id, '/busy\r'), [hereTab])
      await expect(here).toHaveClass(/st-working/, { timeout: 30_000 })

      await addRemoteWorkspace(first.page, env)
      serverTab = (await startRemoteCodex(first.page, env)).tabId!
      await first.page.evaluate(([id]) => window.api.terminal.write(id, '/busy\r'), [serverTab])
      await expect(wsRows(first.page, REMOTE_WS_NAME)).toHaveClass(/st-working/, {
        timeout: 30_000
      })
      await first.app.evaluate(({ app }) => void setImmediate(() => app.quit()))
      const question = first.page.locator('.modal').filter({ hasText: 'Quit Koloft?' })
      await expect(question).toContainText('Codex fixture session')
      await expect(question).not.toContainText(FAKE_SESSION_TITLE)
      await expect(question).toContainText('sessions on this Mac stop either way')
      await first.page.keyboard.press('Escape')
      await expect(question).toHaveCount(0)
      expect(processAlive(herePid)).toBe(true)
      await keepsRunningAndQuits(first)
    } finally {
      await quitAndClose(first.app)
      fs.chmodSync(env.keychainFile, 0o600)
    }
    await expect.poll(() => processAlive(herePid), { timeout: 30_000 }).toBe(false)
    expect(serverAlive(env, serverTab)).toBe(true)
    await expect
      .poll(() => codexAnswers(machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')), {
        timeout: TURN_OUTLIVES_THE_QUIT_MS + 30_000
      })
      .toContain('Codex fixture answered: /busy')
  })

  // CODEX§4
  for (const withAHelper of [false, true])
    test(`E-RC-06: an idle remote Codex session${withAHelper ? ' whose helper finished and was never closed' : ''} goes to sleep — its app-server on the machine ends while its row, the hollow ring of its unseen turn and its tab stay — and clicking it wakes the same thread on a new server there${withAHelper ? ', where that helper, brought back with new work, keeps it awake until it is closed' : ''}`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      installCodexOnFakeRemote(env)
      env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
      env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
      const { app, page } = await launchWithRemote(env)
      try {
        await addRemoteWorkspace(page, env)
        const first = await startRemoteCodex(page, env)
        const threadId = tuiCalls(env)[0].sessionId
        const remoteRow = wsRows(page, REMOTE_WS_NAME).first()
        if (withAHelper) await aHelperFinishes(page, remoteRow, machineHome(env))
        await startSessionIn(page, 'ws-a', { method: 'Claude' })
        const localRow = wsRows(page, 'ws-a').first()
        await expect(localRow).toHaveClass(/st-waiting|st-idle/, { timeout: 30_000 })
        await localRow.click()
        const asleepTab = await remoteRow.getAttribute('data-tab-id')
        expect(asleepTab).toBe(first.tabId)

        await expect(remoteRow.locator('.ws-tab-unread.just-done')).toHaveCount(1)
        await expect.poll(() => serverAlive(env, first.tabId!), { timeout: 60_000 }).toBe(false)
        await expect(remoteRow).toHaveClass(/\bst-idle\b/)
        await expect(remoteRow.locator('.ws-tab-unread.just-done')).toHaveCount(1)
        expect(await termIds(page)).toContain(asleepTab)
        expect(tuiCalls(env)).toHaveLength(1)

        await remoteRow.click()
        await expect.poll(() => machineServers(env).length, { timeout: 60_000 }).toBe(2)
        await expect.poll(() => tuiCalls(env).length, { timeout: 60_000 }).toBe(2)
        expect(tuiCalls(env)[1]).toMatchObject({ method: 'thread/resume', sessionId: threadId })
        await expect(remoteRow).not.toHaveAttribute('data-tab-id', asleepTab ?? '', {
          timeout: 30_000
        })
        await expect(remoteRow).toHaveClass(/st-waiting|st-idle/, { timeout: 30_000 })
        await expect.poll(() => termIds(page), { timeout: 30_000 }).not.toContain(asleepTab)
        if (withAHelper)
          await aHelperBroughtBackKeepsItAwakeUntilClosed({
            page,
            row: remoteRow,
            home: machineHome(env),
            otherRow: localRow,
            pastItsSleepTimeMs: 2 * (WAITING_TO_IDLE_MS + IDLE_TO_SLEEP_MS),
            alive: () => serverAlive(env, machineServers(env)[1].tabId!)
          })
      } finally {
        await quitAndClose(app)
      }
    })

  // CODEX§4
  test('a helper with a task name that finished in a Codex session there is on its row as working again, under the same name, once it is given new work, not when it only gets a message, and keeps the session from going to sleep until it ends', async ({
    env
  }) => {
    test.setTimeout(240_000)
    installCodexOnFakeRemote(env)
    env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
    env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
    seedSettings(env, { hintsOff: true })
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const { tabId } = await startRemoteCodex(page, env)
      const row = wsRows(page, REMOTE_WS_NAME).first()
      const home = machineHome(env)
      const name = await aFinishedHelperShowsForNewWorkButNotForAMessage(page, row, home)
      await startSessionIn(page, 'ws-a', { method: 'Claude' })
      await theHelpersKeepTheirSessionsAwakeUntilTheyEnd({
        page,
        home,
        helpers: [
          {
            row,
            name,
            onceItEnds: 'leaves the row',
            itsSessionIsAwake: () => serverAlive(env, tabId!)
          }
        ],
        pastTheirSleepTimeMs: 2 * (WAITING_TO_IDLE_MS + IDLE_TO_SLEEP_MS)
      })
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§3 CODEX§25
  test('E-RC-20: Esc on an approval the app-server on the machine asks for takes the remote Codex row off waiting for approval at once, and Esc in the middle of a turn there takes it off working at once', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const { tabId } = await startRemoteCodex(page, env)
      const row = wsRows(page, REMOTE_WS_NAME)
      const interruptions = async (): Promise<number> =>
        (await terminalText(page, tabId!)).split('Conversation interrupted').length - 1

      await runIn(page, centerTerm(page), 'approve')
      await expect(row).toHaveClass(/st-approval/, { timeout: 30_000 })
      await page.keyboard.press('Escape')
      await expect.poll(interruptions, { timeout: 30_000 }).toBe(1)
      await expect(row).toHaveClass(/st-waiting/, { timeout: 30_000 })

      await runIn(page, centerTerm(page), 'hold')
      await expect(row).toHaveClass(/st-working/, { timeout: 30_000 })
      await page.keyboard.press('Escape')
      await expect.poll(interruptions, { timeout: 30_000 }).toBe(2)
      await expect(row).toHaveClass(/st-waiting/, { timeout: 30_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0065 CODEX§11
  test('E-RC-39: an old Codex session on the machine where a model approves asks the person again once resumed, and runs a risky command there only after the yes; once the person picks “Approve for me” there, it runs one with nobody asked, also after its tab was closed and opened again', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    seedSettings(env, { hintsOff: true, skipPermissions: false })
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await expect
        .poll(() => heartbeatsAnsweredAsking(env, codexThreadNamesHeartbeat), { timeout: 60_000 })
        .toBeGreaterThan(0)
      seedAnOldCodexSessionWhereAModelApproves(
        path.join(machineHome(env), '.koloft', 'codex-home'),
        remoteDir(env)
      )
      await anOldSessionAsksAgainUntilThePersonPicksTheModel(
        { app, page },
        REMOTE_WS_NAME,
        remoteDir(env),
        () => machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')
      )
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§17
  test('E-RC-34: a koloft session send to a remote Codex tab that waits for an approval leaves the approval open and runs once that turn is over; when the owner stops a turn with Esc, while it works or waits for an approval, the messages that waited for it run at once, each once, in order, with nobody typing or sending anything more', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    seedSettings(env, { hintsOff: true })
    const { app, page } = await launchWithRemote(env)
    try {
      await messagesWaitForATurnAndRunByThemselvesOnceItEndsOrIsStoppedWithEsc(
        await aRemoteCodexTabBesideAClaudeOneHere(page, env)
      )
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0028 CODEX§17
  for (const { left, holdsItsQueue } of WAYS_A_CUT_LEAVES_THE_QUEUE)
    test(`E-RC-35: a remote Codex session cut off while it waited for an approval, ${left}, takes the messages sent to it before the cut as its next turns once Koloft opens it again, and after them what another session sends it, with nobody typing, each once, in order and none flagged as not sent by Koloft`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      installCodexOnFakeRemote(env)
      seedSettings(env, { hintsOff: true })
      const machine = machineHome(env)
      const first = await launchWithRemote(env)
      let tab: CodexTabWithASender
      let answeredBefore: number
      try {
        if (holdsItsQueue) holdTheQueueOfTurnsCutOffIn(machine)
        tab = await aRemoteCodexTabBesideAClaudeOneHere(first.page, env)
        answeredBefore = promptsAnswered(machine).length
        await messagesWaitForAnApproval(tab)
      } finally {
        await quitAndClose(first.app)
      }

      const { app, page } = await launchWithRemote(env)
      try {
        await onceOpenAgainTheyRunAndThenTheNextOne(page, machine, tab.codexId, answeredBefore)
      } finally {
        await quitAndClose(app)
      }
    })

  // CODEX§3
  test('E-RC-42: a yes from a session on this Mac with the code of an approval the owner answered in the remote Codex tab meanwhile runs nothing of the next one on the machine, and the command the refusal shows runs that one there; koloft session list says where to see how to answer, session screen and session read print the command, and a yes with no code is refused with it', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    seedSettings(env, { hintsOff: true })
    const { app, page } = await launchWithRemote(env)
    try {
      await aYesForAnAskTheOwnerAnsweredRunsNothingOfTheNext(
        await aRemoteCodexTabBesideAClaudeOneHere(page, env),
        remoteDir(env)
      )
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§26
  test('E-RC-23: an MCP tool approval the app-server on the machine asks for shows its question and tool parameters on the remote Codex row; answering 2 (Allow for this session) with koloft session answer reaches that app-server as Codex’s session-allow answer, and the row goes back to waiting', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, 'ws-b')
      const helperRow = wsRows(page, 'ws-b').first()
      await expect(helperRow).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      const helperTab = (await helperRow.getAttribute('data-tab-id'))!

      await startRemoteCodex(page, env)
      const row = wsRows(page, REMOTE_WS_NAME)
      const codexId = (await page.evaluate(() => window.api.sessions.list())).find(
        (s) => s.backendId === 'codex'
      )!.sessionId
      await runIn(page, centerTerm(page), ASKS_TO_RUN_AN_MCP_TOOL)
      await expect(row).toHaveClass(/st-approval/, { timeout: 30_000 })
      await expect(row.locator('.ws-tab-act')).toHaveText(MCP_TOOL_APPROVAL_LINE)
      expect(await answerAsItsScreenSays(page, helperTab, codexId, '2')).toBe('0')
      await expect
        .poll(
          () => toolApprovalAnswers(machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')),
          { timeout: 20_000 }
        )
        .toEqual([{ action: 'accept', _meta: { persist: 'session' } }])
      await expect(row).toHaveClass(/st-waiting/, { timeout: 30_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§49
  test('two helpers and the main agent of a remote Codex session wait for a command each, another session says no to the first, and one more helper asks: each yes after that runs on the machine the command the row names and no other, and nothing is left in the message box', async ({
    env
  }) => {
    test.setTimeout(240_000)
    installCodexOnFakeRemote(env)
    seedSettings(env, { hintsOff: true })
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, 'ws-b')
      const helperRow = wsRows(page, 'ws-b').first()
      await expect(helperRow).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      const helperTab = (await helperRow.getAttribute('data-tab-id'))!

      await startRemoteCodex(page, env)
      await waitStartupTurnOver(page, REMOTE_WS_NAME, 'Codex fixture session')
      const { id } = await boundRemoteSession(page, 'codex')
      await eachAnswerReachesTheAskTheRowNames(
        page,
        {
          row: wsRows(page, REMOTE_WS_NAME),
          id,
          folder: remoteDir(env),
          home: machineHome(env),
          wire: () => machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')
        },
        (reply) => answerAsItsScreenSays(page, helperTab, id, reply)
      )
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§11 CODEX§16
  test('E-RC-04: with skip permission prompts off, a new Codex session in a folder the machine already trusts runs with the sandbox the Mac account’s config.toml sets, not the wider one in the machine’s own, and with ask-first filled in for the approval setting that account leaves out, though the machine’s own says never ask', async ({
    env
  }) => {
    seedSettings(env, { skipPermissions: false })
    installCodexOnFakeRemote(env)
    aReadOnlyAccountAndAMachineThatAllowsEverything(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startRemoteCodex(page, env)
      expect(tuiCalls(env)[0].argv.join(' ')).toContain('-a on-request -s read-only')
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0065 CODEX§11
  test('E-RC-38: with skip permission prompts off, /new in a remote Codex tab that was closed and resumed, and /clear there after its app-server on the machine died and a new one took its place, each start a conversation with the sandbox the Mac account’s config.toml sets, not the wider one in the machine’s own, and with ask-first, though the machine’s own says never ask; the conversation resumed from its row, and the one Koloft opens again on the new app-server, are handed neither, so they keep what they had', async ({
    env
  }) => {
    seedSettings(env, { skipPermissions: false, hintsOff: true })
    installCodexOnFakeRemote(env)
    aReadOnlyAccountAndAMachineThatAllowsEverything(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const row = wsRows(page, REMOTE_WS_NAME)
      await startRemoteCodex(page, env)
      const openedInTheFirstTab = threadsOpenedOnTheMachine(env).length
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(row).toHaveClass(/cold/, { timeout: 30_000 })
      await row.click()
      await expect.poll(() => tuiCalls(env).length, { timeout: 60_000 }).toBe(2)
      await expect(row).toHaveClass(/st-waiting|st-idle/, { timeout: 30_000 })

      const openedSince = (): ThreadOpenedWith[] =>
        threadsOpenedOnTheMachine(env).slice(openedInTheFirstTab)
      const askingNothing = { method: 'thread/resume' }
      const asTheAccountSays = {
        method: 'thread/start',
        approvalPolicy: 'on-request',
        sandbox: 'read-only'
      }

      fs.writeFileSync(path.join(machineHome(env), 'fake-codex-next-title'), 'After new')
      await runIn(page, centerTerm(page), '/new')
      await waitStartupTurnOver(page, REMOTE_WS_NAME, 'After new')
      expect(openedSince()).toEqual([askingNothing, asTheAccountSays])

      killSession(machineServers(env)[1].pid, env)
      await expect
        .poll(openedSince, { timeout: A_DEAD_SERVER_IS_NOTICED_AND_REPLACED_WITHIN_MS })
        .toEqual([askingNothing, asTheAccountSays, askingNothing])
      await runIn(page, centerTerm(page), '/clear')
      await expect.poll(() => tuiCalls(env).length, { timeout: 30_000 }).toBe(4)
      expect(openedSince()).toEqual([
        askingNothing,
        asTheAccountSays,
        askingNothing,
        asTheAccountSays
      ])
      const [, ...ofTheResumedTab] = machineServers(env)
      expect(ofTheResumedTab).toHaveLength(2)
      for (const { argv } of ofTheResumedTab)
        expect(argv.join(' ')).not.toMatch(/sandbox_mode=|approval_policy=/)
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0065 CODEX§11
  test('E-RC-43: /new in a remote Codex tab that was closed and opened again goes by where Skip permission prompts stands at that moment, not by the old conversation, which was made to ask: on, it never asks; off, it gets what the Mac account’s config.toml says, not the machine’s own, which allows everything; and what the person picks with /permissions there stays, whatever the switch says', async ({
    env
  }) => {
    test.setTimeout(300_000)
    seedSettings(env, { skipPermissions: false, hintsOff: true })
    installCodexOnFakeRemote(env)
    aReadOnlyAccountAndAMachineThatAllowsEverything(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startRemoteCodex(page, env)
      await waitStartupTurnOver(page, REMOTE_WS_NAME, 'Codex fixture session')
      await eachNewGoesByTheSwitchOfThatMomentUntilThePersonPicks(
        { app, page },
        REMOTE_WS_NAME,
        machineHome(env),
        () => machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl'),
        { approvalPolicy: 'on-request', sandbox: 'read-only' }
      )
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0069
  test('E-RC-40: a Codex tab in a project on the machine whose own .codex folder starts a program runs without it, told the project’s AGENTS.md by Koloft, and asks over the tab; koloft session answer cannot answer that; “Use them” starts the same conversation again there with the project’s settings', async ({
    env
  }) => {
    seedSettings(env, { skipPermissions: false, hintsOff: true })
    installCodexOnFakeRemote(env)
    bringsItsOwnCodexSettings(remoteDir(env))
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await aYesStartsItAgainWithTheProjectsSettings(inAProjectOnTheMachine(page, env))
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0069
  test('E-RC-41: after “Start without them” in a project the machine already trusts, the running Codex goes on and the next Codex tab there starts without its settings and asks nothing, and “Project’s settings…” in the workspace’s menu turns them on for the tabs started after it', async ({
    env
  }) => {
    test.setTimeout(240_000)
    seedSettings(env, { skipPermissions: false, hintsOff: true })
    installCodexOnFakeRemote(env)
    bringsItsOwnCodexSettings(remoteDir(env))
    codexTrustsItAlready(machineHome(env), remoteDir(env))
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await aNoIsNotAskedAgainAndTheWorkspaceMenuTakesItBack(inAProjectOnTheMachine(page, env))
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§8
  test('E-RC-07: with the built-in status line off, a Codex session there gets no status line from Koloft on its app-server on the machine or its screen on this Mac, so the screen shows the one in the owner’s own config.toml here', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    seedSettings(env, { statuslineBuiltin: false })
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const server = await startRemoteCodex(page, env)
      const statusLine = (argv: string[]): string[] =>
        argv.filter((a) => a.startsWith('tui.status_line='))
      expect(tuiCalls(env)).toHaveLength(1)
      expect(statusLine(tuiCalls(env)[0].argv)).toEqual([])
      expect(server.argv).toContain(CODEX_ASKS_AND_WAITS)
      expect(statusLine(server.argv)).toEqual([])
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RC-12: with Claude switched off in Settings ▸ Sessions, Codex becomes the default and what the butler runs on, the last method left on cannot be switched off, and the New session menus of this Mac and of the remote workspace offer no Claude and start Codex', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    seedSettings(env, { hintsOff: true })
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await sendShortcut(app, 'shortcut:open-settings')
      await page.getByRole('tab', { name: 'Sessions', exact: true }).click()
      const defaultMethod = page.getByRole('button', { name: 'Default session method' })
      const methodSwitch = (name: string): Locator =>
        page.getByRole('switch', { name: `Enable ${name}`, exact: true })
      await expect(defaultMethod).toHaveText('Claude')
      await methodSwitch('Claude').uncheck()
      await expect(defaultMethod).toHaveText('Codex')
      await expect(methodSwitch('Codex')).toBeEnabled()
      await methodSwitch('Antigravity').uncheck()
      await expect(methodSwitch('Codex')).toBeChecked()
      await expect(methodSwitch('Codex')).toBeDisabled()
      await expect(methodSwitch('Claude')).toBeEnabled()
      await page.getByRole('tab', { name: 'Assist', exact: true }).click()
      await page.getByRole('button', { name: /^Alfred: / }).click()
      await expect(page.locator('.set-main .set-ph h3')).toHaveText('Butler')
      await page.getByRole('button', { name: /^Alfred: / }).click()
      const runsOn = page.getByRole('button', { name: 'Alfred runs on' })
      await expect(runsOn).toHaveText('Codex')
      await runsOn.click()
      await expect(agentRow(page, 'Claude')).toHaveAttribute('aria-disabled', 'true')
      await expect(agentRow(page, 'Claude')).toContainText('Off')
      await page.keyboard.press('Escape')
      await expect(page.getByRole('listbox', { name: 'Agents' })).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(page.locator('.set-main')).toHaveCount(0)

      const offeredIn = async (wsName: string): Promise<string[]> => {
        await openMenu(page, page.locator('.ws-head', { hasText: wsName }))
        const items = await menuItemTexts(page)
        await page.keyboard.press('Escape')
        await expect(page.locator('.menu')).toHaveCount(0)
        return items
      }
      const local = (await offeredIn('ws-a')).join(' | ')
      expect(local).toContain('New session')
      expect(local).not.toMatch(/Claude/)
      await expect
        .poll(async () => (await offeredIn(REMOTE_WS_NAME)).join(' | '), { timeout: 60_000 })
        .toContain('New session')
      expect((await offeredIn(REMOTE_WS_NAME)).join(' | ')).not.toMatch(/Claude/)

      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi', { hasText: 'New session' }).click()
      await expect.poll(() => tuiCalls(env).length, { timeout: 60_000 }).toBe(1)
      expect(tuiCalls(env)[0].cwd).toBe(env.workspaces.a)
      await openMenu(page, page.locator('.ws-head', { hasText: REMOTE_WS_NAME }))
      await page.locator('.menu .mi', { hasText: 'New session' }).click()
      await expect.poll(() => machineServers(env).length, { timeout: 60_000 }).toBe(1)
      await expect.poll(() => tuiCalls(env).length, { timeout: 60_000 }).toBe(2)
      expect(readCalls(env)).toEqual([])
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0055 CODEX§26 PLATFORM§33
  test("E-RC-22: Koloft's playwright-cli, run by a Codex session on the machine, drives that tab's Workbench browser through the address Koloft writes there, with Codex told to run it outside its sandbox, but never opens a file of the Mac; switching browser control off takes the address away, and the next tab started then gets no such rule", async ({
    env
  }) => {
    test.setTimeout(300_000)
    installCodexOnFakeRemote(env)
    const server = await startEchoServer()
    env.extraArgs.push(hostResolverSwitch([PAGE_HOST_THAT_IS_NOT_THE_MAC]))
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const { tabId } = await startRemoteCodex(page, env)
      const rules = path.join(machineHome(env), '.koloft', 'codex-home', 'rules')
      const rule = path.join(rules, 'koloft-browser.rules')
      expect(fs.readFileSync(rule, 'utf8')).toBe(
        'prefix_rule(pattern=["playwright-cli"], decision="allow")\n'
      )
      const address = path.join(machineHome(env), '.koloft', 'tabs', `${tabId}.cdp`)
      await expect
        .poll(() => (fs.existsSync(address) ? fs.readFileSync(address, 'utf8') : ''), {
          timeout: 30_000
        })
        .toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/cdp\/[0-9a-f]{32}$/)

      const title = `remote-codex-${Date.now().toString(36)}`
      const url = server
        .page('/remote-codex', `<title>${title}</title><body>from the machine</body>`)
        .replace('127.0.0.1', PAGE_HOST_THAT_IS_NOT_THE_MAC)
      const run = shellOfTheCodexOnTheMachine(page, env)
      expect(await run(`playwright-cli open ${url}`)).toContain(`Page Title: ${title}`)
      await expect(page.locator(BROWSER.drivenTab)).toHaveCount(1, { timeout: 30_000 })
      const macFile = path.join(env.home, 'only-on-the-mac.html')
      fs.writeFileSync(macFile, '<title>only-on-the-mac</title>')
      expect(await run(`playwright-cli goto file://${macFile}`)).toContain(
        'cannot reach files or servers of the Mac'
      )
      await run('playwright-cli close')

      await page.evaluate(() => window.api.settings.set({ browserControl: false }))
      await expect.poll(() => fs.existsSync(address), { timeout: 30_000 }).toBe(false)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Codex')
      await expect.poll(() => machineServers(env).length, { timeout: 60_000 }).toBe(2)
      expect(fs.readdirSync(rules)).toEqual([])
    } finally {
      await quitAndClose(app)
      await server.close()
    }
  })
})
