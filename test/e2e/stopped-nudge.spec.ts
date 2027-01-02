import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { agentManifest } from '../../src/core/agent/registry'
import { nudgeWords, type Nudge } from '../../src/plugins/sessions/main/stoppedNudge'
import { NOT_SENT_BY_KOLOFT } from '../../src/plugins/sessions/shared/hookRules'
import { SESSION_BACKENDS, identityOf } from '../../src/shared/sessionBackend'
import { ATTENTION_REASON, type BackendId } from '../../src/shared/types'
import {
  test,
  expect,
  launchApp,
  osOutlets,
  ownerIsAtTheMac,
  ownerWatchesTheWindow,
  pendingAttention,
  quitAndClose
} from './helpers/app'
import { holdTheQueueOfTurnsCutOffIn, promptsAnswered } from './helpers/codexQueue'
import {
  AN_ASK_AGAIN_WOULD_HAVE_BEEN_SENT_WITHIN_MS,
  A_HELPERS_FIRST_TURN_RUNS_IN_PLACE_OF_ITS_TASK,
  A_HELPERS_HELD_LINE_RUNS_ONCE_THIS_EXISTS,
  A_SECOND_HAND_OVER_WOULD_ARRIVE_WITHIN_MS
} from './helpers/handOver'
import {
  asleepOnlyAfterItsNudgeMs,
  installAgentFor,
  seedSettings,
  type E2EEnv
} from './helpers/env'
import {
  agyConversationOnceFirstTurnEnded,
  centerTerm,
  closeActiveTab,
  hookContextsIn,
  koloftMessagesIn,
  newSessionInWith,
  pidsStillWritingTheBackgroundCommand,
  processAlive,
  readCalls,
  resumedId,
  runIn,
  startSessionIn,
  terminalText,
  transcriptFile,
  waitBooted,
  waitForCalls,
  wsRows,
  type AgentName,
  type ClaudeCall
} from './helpers/p1'
import {
  REMOTE_WS_NAME,
  addRemoteWorkspace,
  agyReady,
  killFakeRemote,
  launchWithRemote,
  machineClaudeTranscript,
  machineHome,
  remoteKey
} from './helpers/remote'
import {
  EVERY_TAB_KIND_BUT_LOCAL_CLAUDE,
  installOnTheMachine,
  kindName,
  koloftInSession,
  koloftRunIn,
  startRemoteTab,
  type TabKind
} from './helpers/remoteTab'

const LEFT_ALONE_FOR_MS = 3_000
const LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS = 5 * LEFT_ALONE_FOR_MS
const A_NUDGE_ARRIVES_WITHIN_MS = 60_000
const A_LOCAL_CASE_TAKES_MS = 150_000
const A_REMOTE_CASE_TAKES_MS = 240_000
const A_REMOTE_CASE_WITH_THREE_LAUNCHES_TAKES_MS = 480_000
const A_SHORT_TURN_MS = '500'
const A_TURN_WAITS_FOR_ITS_LAST_WORDS_MS = 20_000
const TURNS_THAT_SIT_OUT_THAT_WAIT = ['the first turn', 'carry on'].length
const A_FILE_THE_TURN_BEFORE_WRITES = 'notes-before.md'

const AGENT_NAME: Record<BackendId, AgentName> = {
  claude: 'Claude',
  codex: 'Codex',
  agy: 'Antigravity'
}

const WHAT_EACH_AGENT_WAS_TOLD: Record<BackendId, string> = {
  claude: 'fake-claude-peer.jsonl',
  codex: 'fake-codex-wire.jsonl',
  agy: 'fake-agy-api.jsonl'
}

const A_QUOTE_IS_ESCAPED_IN_WHAT_AN_AGENT_LOGS = '"'

function timesTold(backend: BackendId, home: string, nudge: Nudge): number {
  const file = path.join(home, WHAT_EACH_AGENT_WAS_TOLD[backend])
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const upToItsFirstQuote = nudgeWords(nudge, agentManifest(backend).questionToolName).split(
    A_QUOTE_IS_ESCAPED_IN_WHAT_AN_AGENT_LOGS
  )[0]
  return text.split(upToItsFirstQuote).length - 1
}

const timesToldToAsk = (backend: BackendId, home: string): number =>
  timesTold(backend, home, { ask: 'the-owner' })

const notedOf =
  (env: E2EEnv, sessionId: string) =>
  (what: string): boolean => {
    const log = path.join(env.userData, 'nudges.log')
    const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n') : []
    return lines.some((l) => l.includes(sessionId) && l.endsWith(what))
  }

function nudgesAfter(env: E2EEnv, ms = LEFT_ALONE_FOR_MS): void {
  env.launchEnv.KOLOFT_NUDGE_AFTER_MS = String(ms)
}

const typeInto = (page: Page, tabId: string, keys: string): Promise<void> =>
  page.evaluate(([id, k]) => window.api.terminal.write(id, k), [tabId, keys])

const theInputMethodSays = (
  page: Page,
  type: 'compositionstart' | 'compositionupdate' | 'compositionend'
): Promise<void> =>
  page.evaluate(
    (t) => void document.body.dispatchEvent(new CompositionEvent(t, { bubbles: true })),
    type
  )

const typesTheMomentTheWindowIsInFront = (page: Page, tabId: string, keys: string): Promise<void> =>
  page.evaluate(
    ([id, k]) =>
      void window.api.windowFocus.onChange((inFront) => {
        if (inFront) window.api.terminal.write(id, k)
      }),
    [tabId, keys]
  )

async function startLocalTab(page: Page, backend: BackendId): Promise<string> {
  const row = wsRows(page, 'ws-a').first()
  if (backend === 'claude') await startSessionIn(page, 'ws-a')
  else await newSessionInWith(page, 'ws-a', AGENT_NAME[backend])
  if (backend === 'agy') {
    await agyReady(page)
    await runIn(page, centerTerm(page), 'warm up')
    await agyConversationOnceFirstTurnEnded(page)
  }
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
  return (await row.getAttribute('data-tab-id'))!
}

const KEYS_READ_APART_MS = 300

const LONG_ENOUGH_FOR_TWO_MORE_NUDGES_AFTER_IT_IS_LEFT_ALONE_MS = 2 * LEFT_ALONE_FOR_MS + 1_000

const TOLD_TO_ASK = {
  told: 'told to ask the owner',
  leftAlone: 'not told: it-answered-a-nudge-without-asking'
}
const TOLD_TO_REPORT = {
  told: 'told to report to its starter',
  leftAlone: 'not told: it-answered-a-nudge-without-reporting'
}

async function toldTwiceAndNotAgain(
  told: () => number,
  env: E2EEnv,
  sessionId: string,
  nudge: typeof TOLD_TO_ASK
): Promise<void> {
  const notedCount = (): number => timesNoted(env, sessionId, nudge.told)
  await expect.poll(notedCount, { timeout: A_NUDGE_ARRIVES_WITHIN_MS }).toBe(2)
  expect(told()).toBeGreaterThan(0)
  await expect
    .poll(() => notedOf(env, sessionId)(nudge.leftAlone), { timeout: A_NUDGE_ARRIVES_WITHIN_MS })
    .toBe(true)
  await new Promise((r) => setTimeout(r, LONG_ENOUGH_FOR_TWO_MORE_NUDGES_AFTER_IT_IS_LEFT_ALONE_MS))
  expect(notedCount()).toBe(2)
}

async function toldOnceAndNotAgain(
  told: () => number,
  env: E2EEnv,
  sessionId: string
): Promise<void> {
  const notedCount = (): number => timesNoted(env, sessionId, TOLD_TO_ASK.told)
  await expect.poll(notedCount, { timeout: A_NUDGE_ARRIVES_WITHIN_MS }).toBe(1)
  await expect.poll(told, { timeout: A_NUDGE_ARRIVES_WITHIN_MS }).toBeGreaterThan(0)
  await expect
    .poll(() => notedOf(env, sessionId)(TOLD_TO_ASK.leftAlone), {
      timeout: A_NUDGE_ARRIVES_WITHIN_MS
    })
    .toBe(true)
  await new Promise((r) => setTimeout(r, LONG_ENOUGH_FOR_TWO_MORE_NUDGES_AFTER_IT_IS_LEFT_ALONE_MS))
  expect(notedCount()).toBe(1)
}

const doesATurnThatEndsAsUsual = (page: Page, tabId: string): Promise<void> =>
  typeInto(page, tabId, 'say hello\r')

const KEYS_THAT_ANSWER_ITS_QUESTION: Record<BackendId, string[]> = {
  claude: ['\x1b[B', '\x1b[B', 'just explain', '\r'],
  codex: ['\t', 'just explain', '\r'],
  agy: ['1']
}

const WHAT_SHOWS_ITS_QUESTION_ON_SCREEN: Record<BackendId, string> = {
  claude: 'dialog on screen',
  codex: 'Which colour do you prefer?',
  agy: 'Question 1/1:'
}

const AN_ANSWERED_QUESTION_STAYS_ON_SCREEN: Record<BackendId, boolean> = {
  claude: true,
  codex: false,
  agy: true
}

async function isNudgedAgainAfterAnAnswerButNotAfterEsc(
  page: Page,
  env: E2EEnv,
  tabId: string,
  ws: string,
  home: string,
  backend: BackendId
): Promise<void> {
  const sessionId = (await sessionAsMainSeesIt(page, tabId))!.sessionId
  const row = wsRows(page, ws).first()
  const nudgesSent = (): number => timesNoted(env, sessionId, 'told to ask the owner')
  const questionShownTimes = (n: number): Promise<void> =>
    expect
      .poll(
        async () =>
          (await terminalText(page, tabId)).split(WHAT_SHOWS_ITS_QUESTION_ON_SCREEN[backend])
            .length - 1,
        { timeout: 30_000 }
      )
      .toBe(n)

  await doesATurnThatEndsAsUsual(page, tabId)
  await expect(row).toHaveClass(/\bst-approval\b/, { timeout: A_NUDGE_ARRIVES_WITHIN_MS })
  await questionShownTimes(1)
  expect(nudgesSent()).toBe(1)
  expect(timesToldToAsk(backend, home)).toBeGreaterThan(0)

  for (const key of KEYS_THAT_ANSWER_ITS_QUESTION[backend]) {
    await typeInto(page, tabId, key)
    await page.waitForTimeout(KEYS_READ_APART_MS)
  }
  await expect.poll(nudgesSent, { timeout: A_NUDGE_ARRIVES_WITHIN_MS }).toBe(2)
  await expect(row).toHaveClass(/\bst-approval\b/, { timeout: 60_000 })
  await questionShownTimes(AN_ANSWERED_QUESTION_STAYS_ON_SCREEN[backend] ? 2 : 1)

  await typeInto(page, tabId, '\x1b')
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
  await new Promise((r) => setTimeout(r, LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS))
  expect(nudgesSent()).toBe(2)

  await doesATurnThatEndsAsUsual(page, tabId)
  await expect.poll(nudgesSent, { timeout: A_NUDGE_ARRIVES_WITHIN_MS }).toBe(3)
}

const WAITING_TO_IDLE_MS = 1_000
const ASKING_TO_ASLEEP_MS = 8_000
const TWO_SLEEP_CYCLES_MS = 2 * ASKING_TO_ASLEEP_MS
const ASLEEP_ONLY_AFTER_ITS_NUDGE_MS = asleepOnlyAfterItsNudgeMs(LEFT_ALONE_FOR_MS)
const AN_AGENT_PUT_TO_SLEEP_HAS_STOPPED_WITHIN_MS = 15_000
const A_COMMAND_OUTLASTING_THE_CASE_MS = 600_000
const QUIET = /\bst-(waiting|idle)\b/
const RED_DOT = '.ws-tab-unread:not(.just-done)'
const WHAT_IT_ASKS_WHEN_KOLOFT_SPEAKS: Record<BackendId, string> = {
  claude: '/ask Next step?|Go on|Close it',
  codex: 'ask me',
  agy: '/ask Next step?|Go on|Close it'
}

function asksWhenKoloftSpeaks(home: string, backend: BackendId): void {
  fs.writeFileSync(
    path.join(home, `fake-${backend}-asks-when-koloft-speaks`),
    WHAT_IT_ASKS_WHEN_KOLOFT_SPEAKS[backend]
  )
}

function sleepsSoonFromAQuestion(env: E2EEnv, ms = ASKING_TO_ASLEEP_MS): void {
  env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
  env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(ms)
}

function timesToldToAskAgain(backend: BackendId, home: string): number {
  const file = path.join(home, WHAT_EACH_AGENT_WAS_TOLD[backend])
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const words = nudgeWords({ ask: 'again' }, agentManifest(backend).questionToolName)
  return text.split(words).length - 1
}

const markOfSession = async (page: Page, sessionId: string) =>
  (await pendingAttention(page)).find((e) => e.sessionId === sessionId)

const markOfTab = async (page: Page, tabId: string) =>
  (await pendingAttention(page)).find((e) => e.tabId === tabId)

async function asksTheQuestionOfANudge(page: Page, tabId: string): Promise<string> {
  const mark = () => markOfTab(page, tabId)
  await expect
    .poll(async () => (await mark())?.questionOfANudge, { timeout: A_NUDGE_ARRIVES_WITHIN_MS })
    .toBe(true)
  return (await mark())!.sessionId!
}

function savedAsleep(env: E2EEnv, sessionId: string): boolean {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(env.userData, 'open-tabs.json'), 'utf8'))
    return (saved.tabs as { sessionId: string; asleep?: boolean }[]).some(
      (t) => t.sessionId === sessionId && t.asleep
    )
  } catch {
    return false
  }
}

async function stillAsksWithItsRedDot(page: Page, ws: string, sessionId: string): Promise<void> {
  const row = wsRows(page, ws).first()
  await expect(row.locator(RED_DOT)).toHaveCount(1)
  await expect(row.locator('.ws-tab-act')).toContainText('Asks:')
  expect(await markOfSession(page, sessionId)).toMatchObject({
    wasAsking: true,
    questionOfANudge: true
  })
}

async function asksItsOwnQuestion(
  page: Page,
  tabId: string,
  backend: BackendId,
  line = WHAT_IT_ASKS_WHEN_KOLOFT_SPEAKS[backend]
): Promise<{ sessionId: string; question: string }> {
  await typeInto(page, tabId, line + '\r')
  const mark = () => markOfTab(page, tabId)
  await expect.poll(async () => (await mark())?.questionInFull, { timeout: 90_000 }).toBeTruthy()
  const { sessionId, questionInFull } = (await mark())!
  return { sessionId: sessionId!, question: questionInFull! }
}

async function stillAsksItsOwnQuestion(
  page: Page,
  ws: string,
  sessionId: string,
  question: string
): Promise<void> {
  const row = wsRows(page, ws).first()
  await expect(row.locator(RED_DOT)).toHaveCount(1)
  expect(await markOfSession(page, sessionId)).toMatchObject({
    wasAsking: true,
    questionInFull: question
  })
  expect((await markOfSession(page, sessionId))?.questionOfANudge).toBeUndefined()
}

async function staysAwakeUntilItsCommandEnds(
  page: Page,
  home: string,
  sessionId: string
): Promise<void> {
  await page.waitForTimeout(TWO_SLEEP_CYCLES_MS)
  expect((await markOfSession(page, sessionId))?.kind).toBe('approval')
  const pids = pidsStillWritingTheBackgroundCommand(home)
  expect(pids).not.toBe('')
  spawnSync('kill', pids.split('\n'))
}

async function isListedAsAsleepAndAsking(
  page: Page,
  readerTab: string,
  sessionId: string
): Promise<void> {
  await expect(async () => {
    const { said } = await koloftRunIn(
      page,
      readerTab,
      `session list --workspace ${REMOTE_WS_NAME}`
    )
    expect(said).toContain('asleep,stillaskingtheowneraquestion')
    expect(said).toContain(`koloftsessionresume${identityOf(sessionId)!.nativeSessionId}`)
  }).toPass({ timeout: AN_AGENT_PUT_TO_SLEEP_HAS_STOPPED_WITHIN_MS })
}

const whatItWasTold = (home: string, backend: BackendId): string =>
  fs.readFileSync(path.join(home, WHAT_EACH_AGENT_WAS_TOLD[backend]), 'utf8')

const handedItsQuestion = (backend: BackendId, question: string): string =>
  JSON.stringify(
    nudgeWords({ ask: 'again', question }, agentManifest(backend).questionToolName)
  ).slice(1, -1)

async function opensAndIsAskedAgain(
  page: Page,
  env: E2EEnv,
  ws: string,
  sessionId: string,
  told: () => number
): Promise<void> {
  ownerIsAtTheMac(env)
  await page.waitForTimeout(LEFT_ALONE_FOR_MS)
  expect(told()).toBe(0)
  await wsRows(page, ws).first().click()
  await expect.poll(told, { timeout: A_NUDGE_ARRIVES_WITHIN_MS }).toBeGreaterThan(0)
  await expect
    .poll(async () => (await markOfSession(page, sessionId))?.kind, { timeout: 60_000 })
    .toBe('approval')
  await expect(wsRows(page, ws).first().locator(RED_DOT)).toHaveCount(1)
}

interface WhereTheOwnerIs {
  owner: string
  itsTabIsInFront: boolean
  awayAsKoloftOpens: boolean
}

async function withItsQuestionOfLastRunInFrontAndTheOwnerAway(
  env: E2EEnv,
  body: (koloft: {
    app: ElectronApplication
    page: Page
    tabId: string
    stillAsks: () => Promise<void>
    wasAsking: () => Promise<boolean | undefined>
  }) => Promise<void>
): Promise<void> {
  seedSettings(env, { hintsOff: true })
  let asked = { sessionId: '', question: '' }
  const first = await launchApp(env)
  try {
    const page = await first.firstWindow()
    await waitBooted(page)
    asked = await asksItsOwnQuestion(page, await startLocalTab(page, 'claude'), 'claude')
  } finally {
    await quitAndClose(first)
  }

  fs.writeFileSync(path.join(env.home, 'fake-claude-resume-runs-no-turn'), '')
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    const row = wsRows(page, 'ws-a').first()
    await expect(row).toHaveClass(QUIET, { timeout: 30_000 })
    await expect(row).toHaveClass(/\bactive\b/)
    await body({
      app,
      page,
      tabId: (await row.getAttribute('data-tab-id'))!,
      stillAsks: () => stillAsksItsOwnQuestion(page, 'ws-a', asked.sessionId, asked.question),
      wasAsking: async () => (await markOfSession(page, asked.sessionId))?.wasAsking
    })
  } finally {
    await quitAndClose(app)
  }
}

const WHERE_THE_OWNER_IS: WhereTheOwnerIs[] = [
  {
    owner: 'the owner, whose tab in front it is,',
    itsTabIsInFront: true,
    awayAsKoloftOpens: false
  },
  { owner: 'the owner, once at its tab,', itsTabIsInFront: false, awayAsKoloftOpens: false },
  {
    owner: 'the owner, away with its tab in front, only once they are back at it,',
    itsTabIsInFront: true,
    awayAsKoloftOpens: true
  }
]

async function takesTheMessageThenIsHandedItsQuestion(
  env: E2EEnv,
  { itsTabIsInFront, awayAsKoloftOpens }: WhereTheOwnerIs,
  codex: {
    home: string
    workspace: string
    launch: () => Promise<{ app: ElectronApplication; page: Page }>
    startCodex: (page: Page) => Promise<string>
  }
): Promise<void> {
  const { home, workspace, launch, startCodex } = codex
  seedSettings(env, { hintsOff: true })
  let asked = { sessionId: '', question: '' }
  let answeredBeforeTheCut = 0
  const first = await launch()
  try {
    const { page } = first
    holdTheQueueOfTurnsCutOffIn(home)
    asked = await asksItsOwnQuestion(page, await startCodex(page), 'codex')
    await startSessionIn(page, 'ws-b', { method: 'Claude' })
    const sender = (await wsRows(page, 'ws-b').first().getAttribute('data-tab-id'))!
    await koloftSends(page, sender, asked.sessionId)
    await expect
      .poll(() => whatItWasTold(home, 'codex'), { timeout: A_MESSAGE_GOES_IN_WITHIN_MS })
      .toContain('thread/queue/add')
    if (itsTabIsInFront) await wsRows(page, workspace).first().click()
    await expect(wsRows(page, itsTabIsInFront ? workspace : 'ws-b').first()).toHaveClass(
      /\bactive\b/
    )
    const answers = promptsAnswered(home)
    expect(answers).not.toContain(A_MESSAGE)
    answeredBeforeTheCut = answers.length
  } finally {
    await quitAndClose(first.app)
  }

  const { sessionId, question } = asked
  const answered = (): string[] => promptsAnswered(home).slice(answeredBeforeTheCut)
  if (!awayAsKoloftOpens) ownerIsAtTheMac(env)
  const { app, page } = await launch()
  try {
    const row = wsRows(page, workspace).first()
    await expect.poll(() => answered()[0], { timeout: A_NUDGE_ARRIVES_WITHIN_MS }).toBe(A_MESSAGE)
    if (awayAsKoloftOpens) {
      await expect(row).toHaveClass(/\bactive\b/)
      await expect(row).toHaveClass(QUIET, { timeout: 60_000 })
      await page.waitForTimeout(AN_ASK_AGAIN_WOULD_HAVE_BEEN_SENT_WITHIN_MS)
      await expect(row).toHaveClass(QUIET)
      await stillAsksItsOwnQuestion(page, workspace, sessionId, question)
      expect(answered()).toEqual([A_MESSAGE])
      await ownerWatchesTheWindow(app, env)
    }
    if (!itsTabIsInFront) await row.click()
    await expect
      .poll(answered, { timeout: A_NUDGE_ARRIVES_WITHIN_MS })
      .toEqual([
        A_MESSAGE,
        expect.stringContaining(
          nudgeWords({ ask: 'again', question }, agentManifest('codex').questionToolName)
        )
      ])
  } finally {
    await quitAndClose(app)
  }
}

test.describe(() => {
  test.setTimeout(A_LOCAL_CASE_TAKES_MS)

  for (const backend of SESSION_BACKENDS)
    test(`a ${backend} session that finished a turn and is left alone is told to ask the owner with its own question tool; when it only answers with words it is left alone, not told a second time`, async ({
      env
    }) => {
      nudgesAfter(env)
      if (backend !== 'claude') installAgentFor(env, AGENT_NAME[backend], env.workspaces.a)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const tabId = await startLocalTab(page, backend)
        const sessionId = (await sessionAsMainSeesIt(page, tabId))!.sessionId
        await doesATurnThatEndsAsUsual(page, tabId)
        await toldOnceAndNotAgain(() => timesToldToAsk(backend, env.home), env, sessionId)
      } finally {
        await quitAndClose(app)
      }
    })

  for (const backend of SESSION_BACKENDS)
    test(`a ${backend} session that asks after a nudge, gets answered and only talks back is told to ask again, while pressing Esc on that question brings no further nudge until the owner speaks again`, async ({
      env
    }) => {
      nudgesAfter(env)
      asksWhenKoloftSpeaks(env.home, backend)
      if (backend !== 'claude') installAgentFor(env, AGENT_NAME[backend], env.workspaces.a)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const tabId = await startLocalTab(page, backend)
        await isNudgedAgainAfterAnAnswerButNotAfterEsc(page, env, tabId, 'ws-a', env.home, backend)
      } finally {
        await quitAndClose(app)
      }
    })

  test('the turn in which a session only answers the nudge with words rings no notification, and its row keeps the finished-turn mark', async ({
    env
  }) => {
    nudgesAfter(env, 2 * LEFT_ALONE_FOR_MS)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const tabId = await startLocalTab(page, 'claude')
      const notices = async (): Promise<number> => (await osOutlets(app)).notifications.length
      const beforeItsOwnTurn = await notices()
      await doesATurnThatEndsAsUsual(page, tabId)
      await expect.poll(notices, { timeout: 30_000 }).toBeGreaterThan(beforeItsOwnTurn)
      const beforeTheNudge = await notices()
      expect(timesToldToAsk('claude', env.home)).toBe(0)
      await expect
        .poll(() => terminalText(page, tabId), { timeout: A_NUDGE_ARRIVES_WITHIN_MS })
        .toContain('took a peer message')
      await expect(wsRows(page, 'ws-a').first()).toHaveClass(/\bst-waiting\b/, { timeout: 15_000 })
      await expect
        .poll(async () => (await pendingAttention(page)).some((e) => e.tabId === tabId))
        .toBe(true)
      await new Promise((r) => setTimeout(r, LEFT_ALONE_FOR_MS))
      expect(await notices()).toBe(beforeTheNudge)
    } finally {
      await quitAndClose(app)
    }
  })

  test('a session the owner is looking at is told to ask like any other, but not while words the owner typed sit unsent in its box, and why is written down', async ({
    env
  }) => {
    nudgesAfter(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await ownerWatchesTheWindow(app, env)
      const tabId = await startLocalTab(page, 'claude')
      await doesATurnThatEndsAsUsual(page, tabId)
      await expect.poll(() => terminalText(page, tabId), { timeout: 30_000 }).toContain('say hello')
      await typeInto(page, tabId, 'half a thought')
      await expect(wsRows(page, 'ws-a').first()).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      await new Promise((r) =>
        setTimeout(r, LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS)
      )
      expect(timesToldToAsk('claude', env.home)).toBe(0)
      await typeInto(page, tabId, '\r')
      await expect
        .poll(() => timesToldToAsk('claude', env.home), { timeout: A_NUDGE_ARRIVES_WITHIN_MS })
        .toBe(1)
      expect(fs.readFileSync(path.join(env.userData, 'nudges.log'), 'utf8')).toMatch(
        /held: owner-has-unsent-words[\s\S]*told to ask the owner/
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('a session the owner is looking at is not told to ask while the owner has a word open in an input method, and is told once the word is picked', async ({
    env
  }) => {
    nudgesAfter(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await ownerWatchesTheWindow(app, env)
      const tabId = await startLocalTab(page, 'claude')
      await theInputMethodSays(page, 'compositionstart')
      await doesATurnThatEndsAsUsual(page, tabId)
      await expect(wsRows(page, 'ws-a').first()).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      await theInputMethodSays(page, 'compositionupdate')
      await new Promise((r) => setTimeout(r, 2 * LEFT_ALONE_FOR_MS))
      expect(timesToldToAsk('claude', env.home)).toBe(0)
      await theInputMethodSays(page, 'compositionend')
      await expect
        .poll(() => timesToldToAsk('claude', env.home), { timeout: A_NUDGE_ARRIVES_WITHIN_MS })
        .toBe(1)
    } finally {
      await quitAndClose(app)
    }
  })
})

interface CutShort {
  how: string
  lengthFile?: string
  lengthMs?: string
  line: string
  endKey?: string
  typedWhileTheTurnBeforeWaitsForItsLastWords?: { line: string; shows: string; waitsMs?: number }
  ended: string
}

const A_TURN_EVEN_A_REMOTE_ROW_SHOWS_WORKING_MS = '10000'
const A_TURN_ONLY_ESC_ENDS_MS = '600000'

const CUT_SHORT: Record<BackendId, CutShort[]> = {
  // CC§34
  claude: [
    {
      how: 'a model error ends',
      lengthFile: 'fake-claude-busy-ms',
      line: '/rate-limited',
      ended: 'API Error: Request rejected (429)'
    },
    {
      how: 'the owner interrupts with Esc',
      line: '/hold',
      endKey: '\x1b',
      ended: 'What should Claude do instead?'
    },
    {
      how: 'the owner interrupts with Esc, typed while the turn before still waited for its last words,',
      line: '/hold',
      endKey: '\x1b',
      typedWhileTheTurnBeforeWaitsForItsLastWords: {
        line: `/write ${A_FILE_THE_TURN_BEFORE_WRITES}`,
        shows: `wrote ${A_FILE_THE_TURN_BEFORE_WRITES}`,
        waitsMs: A_TURN_WAITS_FOR_ITS_LAST_WORDS_MS
      },
      ended: 'What should Claude do instead?'
    },
    {
      how: 'the owner interrupts with Esc, typed while the turn before, which ran only a tool, still waited for its last words,',
      line: '/hold',
      endKey: '\x1b',
      typedWhileTheTurnBeforeWaitsForItsLastWords: {
        line: 'read my notes',
        shows: 'handled: read my notes'
      },
      ended: 'What should Claude do instead?'
    }
  ],
  // CODEX§39
  codex: [
    {
      how: 'a model error ends',
      lengthFile: 'fake-codex-busy-ms',
      line: '/stream-drops',
      ended: 'stream disconnected before completion'
    },
    // CODEX§25
    {
      how: 'the owner interrupts with Esc',
      line: 'hold',
      endKey: '\x1b',
      ended: 'Conversation interrupted'
    }
  ],
  // AGY§22
  agy: [
    {
      how: 'a model error ends',
      lengthFile: 'fake-agy-delay',
      line: '/speak-then-fail',
      ended: 'agent executor error'
    },
    // AGY§10 AGY§15
    {
      how: 'the owner interrupts with Esc',
      lengthFile: 'fake-agy-delay',
      lengthMs: A_TURN_ONLY_ESC_ENDS_MS,
      line: 'a long turn',
      endKey: '\x1b',
      ended: 'Interrupted · What should Antigravity'
    }
  ]
}

async function isCutShortThenCarriesOn(
  page: Page,
  env: E2EEnv,
  tabId: string,
  ws: string,
  home: string,
  cut: CutShort
): Promise<void> {
  const sessionId = (await sessionAsMainSeesIt(page, tabId))!.sessionId
  const row = wsRows(page, ws).first()
  const told = (): number => timesNoted(env, sessionId, TOLD_TO_ASK.told)
  const answered = (): number => timesNoted(env, sessionId, TOLD_TO_ASK.leftAlone)
  const isToldOnceMoreAndAnswers = async (toldBefore: number, answeredBefore: number) => {
    await expect.poll(told, { timeout: A_NUDGE_ARRIVES_WITHIN_MS }).toBeGreaterThan(toldBefore)
    await expect
      .poll(answered, { timeout: A_NUDGE_ARRIVES_WITHIN_MS })
      .toBeGreaterThan(answeredBefore)
  }

  await isToldOnceMoreAndAnswers(0, 0)
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })

  const lengthFile = cut.lengthFile && path.join(home, cut.lengthFile)
  if (lengthFile)
    fs.writeFileSync(lengthFile, cut.lengthMs ?? A_TURN_EVEN_A_REMOTE_ROW_SHOWS_WORKING_MS)

  const turnBefore = cut.typedWhileTheTurnBeforeWaitsForItsLastWords
  if (turnBefore) {
    await typeInto(page, tabId, `${turnBefore.line}\r`)
    await expect
      .poll(() => terminalText(page, tabId), { timeout: 30_000 })
      .toContain(turnBefore.shows)
  }
  await typeInto(page, tabId, `${cut.line}\r`)
  await expect(row).toHaveClass(/\bst-working\b/, { timeout: 30_000 })
  if (cut.endKey) await typeInto(page, tabId, cut.endKey)
  const shown = async (): Promise<string> =>
    `${await terminalText(page, tabId)}\n${(await page.locator('.toast').allTextContents()).join('\n')}`
  await expect.poll(shown, { timeout: 60_000 }).toContain(cut.ended)
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
  const toldWhenCutShort = told()
  const answeredWhenCutShort = answered()
  await new Promise((r) => setTimeout(r, LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS))
  expect(told()).toBe(toldWhenCutShort)

  if (lengthFile) fs.writeFileSync(lengthFile, A_SHORT_TURN_MS)
  await typeInto(page, tabId, 'carry on\r')
  await isToldOnceMoreAndAnswers(toldWhenCutShort, answeredWhenCutShort)
}

test.describe(() => {
  test.setTimeout(A_LOCAL_CASE_TAKES_MS)

  for (const backend of SESSION_BACKENDS)
    for (const cut of CUT_SHORT[backend])
      test(`a ${backend} session whose turn ${cut.how} is not told to ask, and is told again after its next turn ends as usual`, async ({
        env
      }) => {
        nudgesAfter(env)
        const turnBeforeWaitsMs = cut.typedWhileTheTurnBeforeWaitsForItsLastWords?.waitsMs
        if (turnBeforeWaitsMs) {
          test.setTimeout(A_LOCAL_CASE_TAKES_MS + TURNS_THAT_SIT_OUT_THAT_WAIT * turnBeforeWaitsMs)
          env.launchEnv.KOLOFT_TURN_TEXT_WAIT_MS = String(turnBeforeWaitsMs)
        }
        if (backend !== 'claude') installAgentFor(env, AGENT_NAME[backend], env.workspaces.a)
        const app = await launchApp(env)
        try {
          const page = await app.firstWindow()
          await waitBooted(page)
          const tabId = await startLocalTab(page, backend)
          await isCutShortThenCarriesOn(page, env, tabId, 'ws-a', env.home, cut)
        } finally {
          await quitAndClose(app)
        }
      })
})

test.describe(() => {
  test.describe.configure({ mode: 'parallel' })
  test.setTimeout(A_REMOTE_CASE_TAKES_MS)
  test.afterEach(({ env }) => killFakeRemote(env))

  for (const backend of SESSION_BACKENDS)
    for (const cut of CUT_SHORT[backend].filter(
      (c) => !c.typedWhileTheTurnBeforeWaitsForItsLastWords
    ))
      test(`a ${backend} session on another machine whose turn ${cut.how} is not told to ask, and is told again after its next turn ends as usual`, async ({
        env
      }) => {
        nudgesAfter(env)
        installOnTheMachine(env, backend)
        const { app, page } = await launchWithRemote(env)
        try {
          const tabId = await startRemoteTab(page, env, backend)
          await isCutShortThenCarriesOn(page, env, tabId, REMOTE_WS_NAME, machineHome(env), cut)
        } finally {
          await quitAndClose(app)
        }
      })
})

test.describe(() => {
  test.describe.configure({ mode: 'parallel' })
  test.setTimeout(A_REMOTE_CASE_TAKES_MS)
  test.afterEach(({ env }) => killFakeRemote(env))

  for (const backend of SESSION_BACKENDS)
    test(`a ${backend} session on another machine that finished a turn and is left alone is told there to ask the owner with its own question tool, and only once when it only answers with words`, async ({
      env
    }) => {
      nudgesAfter(env)
      installOnTheMachine(env, backend)
      const { app, page } = await launchWithRemote(env)
      try {
        const tabId = await startRemoteTab(page, env, backend)
        const sessionId = (await sessionAsMainSeesIt(page, tabId))!.sessionId
        await doesATurnThatEndsAsUsual(page, tabId)
        await toldOnceAndNotAgain(() => timesToldToAsk(backend, machineHome(env)), env, sessionId)
      } finally {
        await quitAndClose(app)
      }
    })

  for (const backend of SESSION_BACKENDS)
    test(`a ${backend} session on another machine that asks after a nudge, gets answered and only talks back is told to ask again, while pressing Esc on that question brings no further nudge until the owner speaks again`, async ({
      env
    }) => {
      nudgesAfter(env)
      installOnTheMachine(env, backend)
      const { app, page } = await launchWithRemote(env)
      try {
        asksWhenKoloftSpeaks(machineHome(env), backend)
        const tabId = await startRemoteTab(page, env, backend)
        await isNudgedAgainAfterAnAnswerButNotAfterEsc(
          page,
          env,
          tabId,
          REMOTE_WS_NAME,
          machineHome(env),
          backend
        )
      } finally {
        await quitAndClose(app)
      }
    })
})

const stillRunsThereAfterKoloftQuits = (backend: BackendId): boolean =>
  !agentManifest(backend).flags.itsSessionOnAnotherMachineRunsItsProgramOnThisMacToo

const EVERY_TAB_KIND: TabKind[] = [
  { backend: 'claude', remote: false, install: () => {} },
  ...EVERY_TAB_KIND_BUT_LOCAL_CLAUDE
]

const sessionAsMainSeesIt = async (page: Page, tabId: string) =>
  (await page.evaluate(() => window.api.sessions.list())).find((s) => s.tabId === tabId)

async function helperStartedBy(
  page: Page,
  starterTab: string,
  backend: BackendId
): Promise<string> {
  const helper = async () =>
    (await page.evaluate(() => window.api.sessions.list())).find(
      (s) => s.alive && s.tabId !== starterTab && s.backendId === backend
    )
  await expect
    .poll(() => terminalText(page, starterTab), { timeout: 90_000 })
    .toContain('took a peer message')
  await expect.poll(async () => (await helper())?.turnOver, { timeout: 60_000 }).toBe(true)
  return (await helper())!.tabId
}

const NOT_TOLD_WHILE_THE_OWNER_TURNED_IT_OFF = 'not told: owner-turned-what-is-next-asks-off'

async function turnsSessionsAskingWhatIsNext(page: Page, on: boolean): Promise<void> {
  const button = page.locator('.tb-ico[aria-label="Sessions ask what’s next"]')
  await expect(button).toHaveAttribute('aria-pressed', String(!on))
  await button.click()
  await expect(button).toHaveAttribute('aria-pressed', String(on))
  await expect
    .poll(() => page.evaluate(() => window.api.settings.get().then((s) => s.sessionsAskWhatIsNext)))
    .toBe(on)
}

test.describe(() => {
  test.describe.configure({ mode: 'parallel' })
  test.setTimeout(A_REMOTE_CASE_TAKES_MS)
  test.afterEach(({ env }) => killFakeRemote(env))

  for (const kind of EVERY_TAB_KIND)
    test(`a ${kindName(kind)} session that finishes a turn after the owner turned off sessions asking what’s next is not told to ask the owner, and once the owner turns it back on its next turn is told`, async ({
      env
    }) => {
      nudgesAfter(env)
      kind.install(env)
      seedSettings(env, { hintsOff: true })
      const home = kind.remote ? machineHome(env) : env.home
      const launched = kind.remote ? await launchWithRemote(env) : { app: await launchApp(env) }
      try {
        const page = 'page' in launched ? launched.page : await launched.app.firstWindow()
        if (!kind.remote) await waitBooted(page)
        await turnsSessionsAskingWhatIsNext(page, false)
        const tabId = kind.remote
          ? await startRemoteTab(page, env, kind.backend)
          : await startLocalTab(page, kind.backend)
        const sessionId = (await sessionAsMainSeesIt(page, tabId))!.sessionId
        const toldToAsk = (): number => timesNoted(env, sessionId, 'told to ask the owner')
        const notToldWhileOff = (): number =>
          timesNoted(env, sessionId, NOT_TOLD_WHILE_THE_OWNER_TURNED_IT_OFF)

        const notToldBeforeItsTurn = notToldWhileOff()
        await doesATurnThatEndsAsUsual(page, tabId)
        await expect
          .poll(notToldWhileOff, { timeout: A_NUDGE_ARRIVES_WITHIN_MS })
          .toBeGreaterThan(notToldBeforeItsTurn)
        await new Promise((r) =>
          setTimeout(r, LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS)
        )
        expect(toldToAsk()).toBe(0)
        expect(timesToldToAsk(kind.backend, home)).toBe(0)

        await turnsSessionsAskingWhatIsNext(page, true)
        await doesATurnThatEndsAsUsual(page, tabId)
        await expect.poll(toldToAsk, { timeout: A_NUDGE_ARRIVES_WITHIN_MS }).toBeGreaterThan(0)
        await expect
          .poll(() => timesToldToAsk(kind.backend, home), { timeout: A_NUDGE_ARRIVES_WITHIN_MS })
          .toBeGreaterThan(0)
      } finally {
        await quitAndClose(launched.app)
      }
    })
})

const A_STARTER_AND_ITS_HELPER_CASE_TAKES_MS = 360_000
const A_STARTER_AND_TWO_HELPERS_ACROSS_A_RESTART_TAKES_MS = 600_000
const A_HELPER_STARTS_WITHIN_MS = 90_000
const A_REOPENED_TAB_BINDS_WITHIN_MS = 90_000

async function helperStartedAfter(
  page: Page,
  known: string[],
  backend: BackendId
): Promise<string> {
  const helper = async () =>
    (await page.evaluate(() => window.api.sessions.list())).find(
      (s) => s.alive && !known.includes(s.tabId) && s.backendId === backend
    )
  await expect
    .poll(async () => (await helper())?.turnOver, { timeout: A_HELPER_STARTS_WITHIN_MS })
    .toBe(true)
  return (await helper())!.tabId
}

const isOpenAgain = async (page: Page, sessionId: string): Promise<boolean> =>
  (await page.evaluate(() => window.api.sessions.list())).some(
    (s) => s.alive && s.sessionId === sessionId
  )

test.describe(() => {
  test.describe.configure({ mode: 'parallel' })
  test.setTimeout(A_STARTER_AND_ITS_HELPER_CASE_TAKES_MS)
  test.afterEach(({ env }) => killFakeRemote(env))

  for (const kind of EVERY_TAB_KIND)
    test(`a ${kindName(kind)} session another session started, left alone after a turn the owner typed into it, is told to send its result to that session rather than to ask the owner, leaves the owner no red dot, and is told at most twice when it does not report`, async ({
      env
    }) => {
      nudgesAfter(env)
      kind.install(env)
      seedSettings(env, { hintsOff: true })
      const app = kind.remote ? (await launchWithRemote(env)).app : await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await ownerWatchesTheWindow(app, env)
        await startSessionIn(page, 'ws-a', kind.backend === 'claude' ? {} : { method: 'Claude' })
        const starterRow = wsRows(page, 'ws-a').first()
        await expect(starterRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        const starterTab = (await starterRow.getAttribute('data-tab-id'))!
        if (kind.remote) expect((await addRemoteWorkspace(page, env)).code).toBe('added')
        const where = kind.remote ? ` --workspace ${remoteKey(env)}` : ''
        expect(
          await koloftInSession(
            page,
            starterTab,
            `session new --backend ${kind.backend}${where} -- help me`
          )
        ).toBe('0')
        const helperTab = await helperStartedBy(page, starterTab, kind.backend)
        const starterSessionId = (await sessionAsMainSeesIt(page, starterTab))!.sessionId
        const helperSessionId = (await sessionAsMainSeesIt(page, helperTab))!.sessionId
        const home = kind.remote ? machineHome(env) : env.home

        await doesATurnThatEndsAsUsual(page, helperTab)
        await toldTwiceAndNotAgain(
          () => timesTold(kind.backend, home, { report: 'to-its-starter', starterSessionId }),
          env,
          helperSessionId,
          TOLD_TO_REPORT
        )
        await expect(starterRow).toHaveClass(/\bactive\b/)
        const noted = notedOf(env, helperSessionId)
        expect(noted('told to report to its starter')).toBe(true)
        expect(noted('not told: it-answered-a-nudge-without-reporting')).toBe(true)
        expect(noted('told to ask the owner')).toBe(false)
        expect(await markOfTab(page, helperTab)).toMatchObject({ kind: 'turn-done' })
        await expect(
          page.locator(`.ws .ws-tab[data-tab-id="${helperTab}"]`).locator(RED_DOT)
        ).toHaveCount(0)
      } finally {
        await quitAndClose(app)
      }
    })

  for (const kind of EVERY_TAB_KIND)
    test(`a ${kindName(kind)} session another session started that really sends its result back when told to report is not told a second time`, async ({
      env
    }) => {
      nudgesAfter(env)
      kind.install(env)
      seedSettings(env, { hintsOff: true })
      const app = kind.remote ? (await launchWithRemote(env)).app : await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await ownerWatchesTheWindow(app, env)
        await startSessionIn(page, 'ws-a', kind.backend === 'claude' ? {} : { method: 'Claude' })
        const starterRow = wsRows(page, 'ws-a').first()
        await expect(starterRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        const starterTab = (await starterRow.getAttribute('data-tab-id'))!
        if (kind.remote) expect((await addRemoteWorkspace(page, env)).code).toBe('added')
        const where = kind.remote ? ` --workspace ${remoteKey(env)}` : ''
        expect(
          await koloftInSession(
            page,
            starterTab,
            `session new --backend ${kind.backend}${where} -- help me`
          )
        ).toBe('0')
        const helperTab = await helperStartedBy(page, starterTab, kind.backend)
        const starterSessionId = (await sessionAsMainSeesIt(page, starterTab))!.sessionId
        const helperSessionId = (await sessionAsMainSeesIt(page, helperTab))!.sessionId
        const home = kind.remote ? machineHome(env) : env.home
        const reportCmd =
          kind.backend === 'claude'
            ? `/run koloft session send ${starterSessionId} all done`
            : `/koloft session send ${starterSessionId} all done`
        fs.writeFileSync(path.join(home, `fake-${kind.backend}-asks-when-koloft-speaks`), reportCmd)

        await doesATurnThatEndsAsUsual(page, helperTab)
        const told = (): number =>
          timesTold(kind.backend, home, { report: 'to-its-starter', starterSessionId })
        const noted = notedOf(env, helperSessionId)
        await expect
          .poll(() => noted('not told: it-reported-to-its-starter'), {
            timeout: A_NUDGE_ARRIVES_WITHIN_MS
          })
          .toBe(true)
        await new Promise((r) =>
          setTimeout(r, LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS)
        )
        expect(told()).toBeGreaterThan(0)
        expect(timesNoted(env, helperSessionId, 'told to report to its starter')).toBe(1)
      } finally {
        await quitAndClose(app)
      }
    })

  for (const kind of EVERY_TAB_KIND)
    test(`a ${kindName(kind)} session whose reply went to the session that started it is not told to ask while that session is open, and is told to ask the owner itself once that session's tab is closed`, async ({
      env
    }) => {
      nudgesAfter(env)
      kind.install(env)
      seedSettings(env, { hintsOff: true })
      const app = kind.remote ? (await launchWithRemote(env)).app : await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startSessionIn(page, 'ws-a', kind.backend === 'claude' ? {} : { method: 'Claude' })
        const starterRow = wsRows(page, 'ws-a').first()
        await expect(starterRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        const starterTab = (await starterRow.getAttribute('data-tab-id'))!
        if (kind.remote) expect((await addRemoteWorkspace(page, env)).code).toBe('added')
        const where = kind.remote ? ` --workspace ${remoteKey(env)}` : ''
        expect(
          await koloftInSession(
            page,
            starterTab,
            `session new --backend ${kind.backend}${where} -- help me`
          )
        ).toBe('0')
        const helperTab = await helperStartedBy(page, starterTab, kind.backend)
        const helperRow = page.locator(`.ws .ws-tab[data-tab-id="${helperTab}"]`)
        await expect(helperRow).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 60_000 })
        const helperSessionId = (await sessionAsMainSeesIt(page, helperTab))!.sessionId
        const notedOfTheHelper = notedOf(env, helperSessionId)
        const noted = (what: string) => (): boolean => notedOfTheHelper(what)
        await expect
          .poll(noted('not told: its-reply-went-to-its-open-starter'), {
            timeout: A_NUDGE_ARRIVES_WITHIN_MS
          })
          .toBe(true)
        expect(noted('told to ask the owner')()).toBe(false)

        await starterRow.click()
        await expect(starterRow).toHaveClass(/\bactive\b/)
        await closeActiveTab(app, page)
        await expect
          .poll(noted('told to ask the owner'), { timeout: A_NUDGE_ARRIVES_WITHIN_MS })
          .toBe(true)
        const home = kind.remote ? machineHome(env) : env.home
        await expect
          .poll(() => timesToldToAsk(kind.backend, home), { timeout: A_NUDGE_ARRIVES_WITHIN_MS })
          .toBeGreaterThan(0)
      } finally {
        await quitAndClose(app)
      }
    })

  for (const kind of EVERY_TAB_KIND)
    test(`a ${kindName(kind)} session another session started, whose reply was with that session when Koloft quit, is neither told to report again nor to ask the owner once Koloft reopens with both open, while one the owner had typed into and that stopped without reporting is told to report`, async ({
      env
    }) => {
      test.setTimeout(A_STARTER_AND_TWO_HELPERS_ACROSS_A_RESTART_TAKES_MS)
      kind.install(env)
      seedSettings(env, { hintsOff: true })
      const home = kind.remote ? machineHome(env) : env.home
      let starter = ''
      let replied = ''
      let typedInto = ''

      const first = kind.remote ? (await launchWithRemote(env)).app : await launchApp(env)
      try {
        const page = await first.firstWindow()
        await waitBooted(page)
        await startSessionIn(page, 'ws-a', kind.backend === 'claude' ? {} : { method: 'Claude' })
        const starterRow = wsRows(page, 'ws-a').first()
        await expect(starterRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        const starterTab = (await starterRow.getAttribute('data-tab-id'))!
        starter = (await sessionAsMainSeesIt(page, starterTab))!.sessionId
        if (kind.remote) expect((await addRemoteWorkspace(page, env)).code).toBe('added')
        const where = kind.remote ? ` --workspace ${remoteKey(env)}` : ''
        const startsAHelper = `session new --backend ${kind.backend}${where} -- help me`
        const saved = (): SavedPendingNudges => savedPendingNudges(env)

        expect(await koloftInSession(page, starterTab, startsAHelper)).toBe('0')
        const repliedTab = await helperStartedBy(page, starterTab, kind.backend)
        replied = (await sessionAsMainSeesIt(page, repliedTab))!.sessionId
        await expect
          .poll(() => saved().repliedToItsStarter, { timeout: A_NUDGE_ARRIVES_WITHIN_MS })
          .toContain(replied)
        await expect(starterRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })

        expect(await koloftInSession(page, starterTab, startsAHelper)).toBe('0')
        const typedIntoTab = await helperStartedAfter(page, [starterTab, repliedTab], kind.backend)
        typedInto = (await sessionAsMainSeesIt(page, typedIntoTab))!.sessionId
        await expect
          .poll(() => saved().repliedToItsStarter, { timeout: A_NUDGE_ARRIVES_WITHIN_MS })
          .toContain(typedInto)
        await doesATurnThatEndsAsUsual(page, typedIntoTab)
        await expect
          .poll(
            () =>
              saved().owed.includes(typedInto) && !saved().repliedToItsStarter.includes(typedInto),
            { timeout: A_NUDGE_ARRIVES_WITHIN_MS }
          )
          .toBe(true)
        expect(saved().owed).toContain(replied)
        expect(saved().repliedToItsStarter).toContain(replied)
      } finally {
        await quitAndClose(first)
      }

      for (const each of new Set([env.home, home]))
        fs.writeFileSync(path.join(each, 'fake-claude-resume-runs-no-turn'), '')
      const toldToReportBefore = timesNoted(env, replied, TOLD_TO_REPORT.told)
      const toldToAskBefore = timesNoted(env, replied, TOLD_TO_ASK.told)
      const leftAloneBefore = timesNoted(
        env,
        replied,
        'not told: its-reply-went-to-its-open-starter'
      )
      const typedIntoToldBefore = timesNoted(env, typedInto, TOLD_TO_REPORT.told)
      nudgesAfter(env)
      const second = kind.remote ? (await launchWithRemote(env)).app : await launchApp(env)
      try {
        const page = await second.firstWindow()
        await waitBooted(page)
        for (const reopened of [starter, replied, typedInto])
          await expect
            .poll(() => isOpenAgain(page, reopened), { timeout: A_REOPENED_TAB_BINDS_WITHIN_MS })
            .toBe(true)
        await expect
          .poll(() => timesNoted(env, replied, 'not told: its-reply-went-to-its-open-starter'), {
            timeout: A_NUDGE_ARRIVES_WITHIN_MS
          })
          .toBeGreaterThan(leftAloneBefore)
        await expect
          .poll(() => timesNoted(env, typedInto, TOLD_TO_REPORT.told), {
            timeout: A_NUDGE_ARRIVES_WITHIN_MS
          })
          .toBeGreaterThan(typedIntoToldBefore)
        await new Promise((r) =>
          setTimeout(r, LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS)
        )
        expect(timesNoted(env, replied, TOLD_TO_REPORT.told)).toBe(toldToReportBefore)
        expect(timesNoted(env, replied, TOLD_TO_ASK.told)).toBe(toldToAskBefore)
      } finally {
        await quitAndClose(second)
      }
    })
})

test.describe(() => {
  test.setTimeout(A_LOCAL_CASE_TAKES_MS)

  for (const backend of SESSION_BACKENDS)
    test(`a ${backend} session left with the question a nudge had it ask goes to sleep keeping its red dot and that question, and opening it has it ask again${backend === 'claude' ? ", while a session's own approval question beside it keeps it awake" : ''}`, async ({
      env
    }) => {
      nudgesAfter(env)
      sleepsSoonFromAQuestion(env, ASLEEP_ONLY_AFTER_ITS_NUDGE_MS)
      seedSettings(env, { hintsOff: true })
      asksWhenKoloftSpeaks(env.home, backend)
      fs.writeFileSync(path.join(env.home, 'fake-claude-resume-runs-no-turn'), '')
      if (backend !== 'claude') installAgentFor(env, AGENT_NAME[backend], env.workspaces.a)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const tabId = await startLocalTab(page, backend)
        await doesATurnThatEndsAsUsual(page, tabId)
        let ownAsk: ClaudeCall | undefined
        if (backend === 'claude') {
          await startSessionIn(page, 'ws-b')
          ownAsk = (await waitForCalls(env, 2))[1]
          const asking = (await wsRows(page, 'ws-b').first().getAttribute('data-tab-id'))!
          await typeInto(page, asking, '/bash echo hi\r')
        }
        await startSessionIn(page, 'ws-b')

        const sessionId = await asksTheQuestionOfANudge(page, tabId)
        await expect.poll(() => savedAsleep(env, sessionId), { timeout: 60_000 }).toBe(true)
        await stillAsksWithItsRedDot(page, 'ws-a', sessionId)
        if (ownAsk) {
          await page.waitForTimeout(ASLEEP_ONLY_AFTER_ITS_NUDGE_MS + LEFT_ALONE_FOR_MS)
          expect(processAlive(ownAsk.pid)).toBe(true)
        }
        await opensAndIsAskedAgain(page, env, 'ws-a', sessionId, () =>
          timesToldToAskAgain(backend, env.home)
        )
      } finally {
        await quitAndClose(app)
      }
    })

  for (const backend of SESSION_BACKENDS)
    test(`a ${backend} session left with a question of its own goes to sleep keeping its red dot and that question, and opening it hands it that question to ask again`, async ({
      env
    }) => {
      sleepsSoonFromAQuestion(env)
      seedSettings(env, { hintsOff: true })
      fs.writeFileSync(path.join(env.home, 'fake-claude-resume-runs-no-turn'), '')
      if (backend !== 'claude') installAgentFor(env, AGENT_NAME[backend], env.workspaces.a)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const tabId = await startLocalTab(page, backend)
        const { sessionId, question } = await asksItsOwnQuestion(page, tabId, backend)
        asksWhenKoloftSpeaks(env.home, backend)
        await startSessionIn(page, 'ws-b', backend === 'claude' ? {} : { method: 'Claude' })

        await expect.poll(() => savedAsleep(env, sessionId), { timeout: 60_000 }).toBe(true)
        await stillAsksItsOwnQuestion(page, 'ws-a', sessionId, question)
        await opensAndIsAskedAgain(page, env, 'ws-a', sessionId, () =>
          timesToldToAskAgain(backend, env.home)
        )
        expect(whatItWasTold(env.home, backend)).toContain(handedItsQuestion(backend, question))
      } finally {
        await quitAndClose(app)
      }
    })

  test('a session that was asking the question a nudge had it ask when Koloft quit comes back with its red dot and that question, and is asked again only once the owner opens it', async ({
    env
  }) => {
    nudgesAfter(env)
    seedSettings(env, { hintsOff: true })
    asksWhenKoloftSpeaks(env.home, 'claude')
    let sessionId = ''
    const first = await launchApp(env)
    try {
      const page = await first.firstWindow()
      await waitBooted(page)
      const tabId = await startLocalTab(page, 'claude')
      await doesATurnThatEndsAsUsual(page, tabId)
      await startSessionIn(page, 'ws-b')
      sessionId = await asksTheQuestionOfANudge(page, tabId)
    } finally {
      await quitAndClose(first)
    }

    fs.writeFileSync(path.join(env.home, 'fake-claude-resume-runs-no-turn'), '')
    const transcript = transcriptFile(env.home, readCalls(env)[0].cwd, sessionId)
    const askAgain = nudgeWords({ ask: 'again' }, agentManifest('claude').questionToolName)
    const told = (): number =>
      koloftMessagesIn(transcript).queued.filter((m) => m.includes(askAgain)).length
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect
        .poll(() => readCalls(env).filter((c) => resumedId(c) === sessionId).length, {
          timeout: 30_000
        })
        .toBe(1)
      await expect(wsRows(page, 'ws-a').first()).toHaveClass(/\bst-(waiting|idle)\b/, {
        timeout: 30_000
      })
      await stillAsksWithItsRedDot(page, 'ws-a', sessionId)
      await opensAndIsAskedAgain(page, env, 'ws-a', sessionId, told)
    } finally {
      await quitAndClose(app)
    }
  })

  test('a session whose tab is in front and still has a question of last run to ask is not told to ask it again when the owner, back at the Mac, types there at once: the question keeps its mark while the words sit unsent, and lets go once the owner sends them', async ({
    env
  }) => {
    await withItsQuestionOfLastRunInFrontAndTheOwnerAway(
      env,
      async ({ app, page, tabId, stillAsks, wasAsking }) => {
        await typesTheMomentTheWindowIsInFront(page, tabId, 'half a thought')
        await ownerWatchesTheWindow(app, env)
        await expect.poll(() => terminalText(page, tabId)).toContain('half a thought')
        await page.waitForTimeout(AN_ASK_AGAIN_WOULD_HAVE_BEEN_SENT_WITHIN_MS)
        expect(timesToldToAskAgain('claude', env.home)).toBe(0)
        await stillAsks()

        await typeInto(page, tabId, '\r')
        await expect.poll(wasAsking, { timeout: 30_000 }).toBeUndefined()
        expect(timesToldToAskAgain('claude', env.home)).toBe(0)
      }
    )
  })

  test('a session whose tab is in front and still has a question of last run to ask is not told to ask it again while the owner, back at the Mac, has a word open in an input method, and is told once the word is closed with nothing typed in that session', async ({
    env
  }) => {
    await withItsQuestionOfLastRunInFrontAndTheOwnerAway(env, async ({ app, page, stillAsks }) => {
      await theInputMethodSays(page, 'compositionstart')
      await ownerWatchesTheWindow(app, env)
      await theInputMethodSays(page, 'compositionupdate')
      await page.waitForTimeout(2 * LEFT_ALONE_FOR_MS)
      expect(timesToldToAskAgain('claude', env.home)).toBe(0)
      await stillAsks()

      await theInputMethodSays(page, 'compositionend')
      await expect
        .poll(() => timesToldToAskAgain('claude', env.home), { timeout: A_NUDGE_ARRIVES_WITHIN_MS })
        .toBe(1)
    })
  })
})

test.describe(() => {
  test.setTimeout(A_LOCAL_CASE_TAKES_MS)

  for (const backend of SESSION_BACKENDS.filter((b) => b !== 'claude'))
    test(`a ${backend} session that was asking a question of its own when Koloft quit comes back with its red dot, and only once the owner opens it is it handed that question and asks it again`, async ({
      env
    }) => {
      seedSettings(env, { hintsOff: true })
      asksWhenKoloftSpeaks(env.home, backend)
      installAgentFor(env, AGENT_NAME[backend], env.workspaces.a)
      let sessionId = ''
      let question = ''
      const first = await launchApp(env)
      try {
        const page = await first.firstWindow()
        await waitBooted(page)
        const tabId = await startLocalTab(page, backend)
        ;({ sessionId, question } = await asksItsOwnQuestion(page, tabId, backend))
        await startSessionIn(page, 'ws-b', { method: 'Claude' })
      } finally {
        await quitAndClose(first)
      }

      const told = (): number => timesToldToAskAgain(backend, env.home)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await expect
          .poll(async () => (await markOfSession(page, sessionId))?.wasAsking, { timeout: 60_000 })
          .toBe(true)
        await expect(wsRows(page, 'ws-a').first()).toHaveClass(/\bst-(waiting|idle)\b/, {
          timeout: 60_000
        })
        await opensAndIsAskedAgain(page, env, 'ws-a', sessionId, told)
        expect(whatItWasTold(env.home, backend)).toContain(handedItsQuestion(backend, question))
        expect((await markOfSession(page, sessionId))?.questionOfANudge).toBeUndefined()
      } finally {
        await quitAndClose(app)
      }
    })

  // CODEX§17
  for (const where of WHERE_THE_OWNER_IS)
    test(`a codex session cut off while it asked a question of its own, with a koloft session send waiting behind it, takes that message first when Koloft opens it again, nobody typing, and then is handed its question to ask ${where.owner} again`, async ({
      env
    }) => {
      installAgentFor(env, AGENT_NAME.codex, env.workspaces.a)
      await takesTheMessageThenIsHandedItsQuestion(env, where, {
        home: env.home,
        workspace: 'ws-a',
        launch: async () => {
          const app = await launchApp(env)
          const page = await app.firstWindow()
          await waitBooted(page)
          return { app, page }
        },
        startCodex: (page) => startLocalTab(page, 'codex')
      })
    })

  // ADR-0028 CC§13
  test('a claude session Koloft stopped while it asked a question of its own, with three koloft session sends waiting behind it, reads all three once Koloft opens it again, nobody typing, each once, in order, as words of the session that sent them and none flagged as not sent by Koloft, then is handed its question to ask the owner, whose tab in front it is, again, and after that reads what that session sends next', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    installAgentFor(env, AGENT_NAME.codex, env.workspaces.b)
    let asked!: { sessionId: string; question: string }
    let transcript = ''
    const first = await launchApp(env)
    try {
      const page = await first.firstWindow()
      await waitBooted(page)
      asked = await asksItsOwnQuestion(page, await startLocalTab(page, 'claude'), 'claude')
      transcript = transcriptFile(env.home, readCalls(env)[0].cwd, asked.sessionId)
      await startSessionIn(page, 'ws-b', { method: 'Codex' })
      const sender = await sessionThatSends(page, 'ws-b')
      for (const words of SENT_WHILE_IT_WAITED)
        await koloftSends(page, sender.tabId, asked.sessionId, words)
      await expect
        .poll(() => koloftMessagesIn(transcript).queued, { timeout: A_MESSAGE_GOES_IN_WITHIN_MS })
        .toEqual(asSaidBy(sender, SENT_WHILE_IT_WAITED))
      expect(koloftMessagesIn(transcript).read).toEqual([])
      await wsRows(page, 'ws-a').first().click()
      await expect(wsRows(page, 'ws-a').first()).toHaveClass(/\bactive\b/)
    } finally {
      await quitAndClose(first)
    }

    fs.writeFileSync(path.join(env.home, 'fake-claude-resume-runs-no-turn'), '')
    const read = (): string[] => koloftMessagesIn(transcript).read
    ownerIsAtTheMac(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const sender = await sessionThatSends(page, 'ws-b')
      const waitedThenItsQuestion = [
        ...asSaidBy(sender, SENT_WHILE_IT_WAITED),
        expect.stringContaining(
          nudgeWords(
            { ask: 'again', question: asked.question },
            agentManifest('claude').questionToolName
          )
        )
      ]
      await expect.poll(read, { timeout: A_NUDGE_ARRIVES_WITHIN_MS }).toEqual(waitedThenItsQuestion)
      await koloftSends(page, sender.tabId, asked.sessionId, SENT_ONCE_OPEN_AGAIN)
      await expect
        .poll(read, { timeout: A_MESSAGE_GOES_IN_WITHIN_MS })
        .toEqual([...waitedThenItsQuestion, ...asSaidBy(sender, [SENT_ONCE_OPEN_AGAIN])])
      expect(koloftMessagesIn(transcript).queued).toHaveLength(
        SENT_WHILE_IT_WAITED.length + read().length
      )
      expect(hookContextsIn(transcript).filter((c) => c.includes(NOT_SENT_BY_KOLOFT))).toEqual([])
    } finally {
      await quitAndClose(app)
    }
  })
})

test.describe(() => {
  test.describe.configure({ mode: 'parallel' })
  test.setTimeout(A_REMOTE_CASE_TAKES_MS)
  test.afterEach(({ env }) => killFakeRemote(env))

  for (const backend of SESSION_BACKENDS)
    test(`a ${backend} session on another machine left with the question a nudge had it ask goes to sleep there keeping its red dot and that question, and opening it has it ask again`, async ({
      env
    }) => {
      nudgesAfter(env)
      sleepsSoonFromAQuestion(env, ASLEEP_ONLY_AFTER_ITS_NUDGE_MS)
      installOnTheMachine(env, backend)
      const { app, page } = await launchWithRemote(env)
      try {
        asksWhenKoloftSpeaks(machineHome(env), backend)
        fs.writeFileSync(path.join(machineHome(env), 'fake-claude-resume-runs-no-turn'), '')
        const tabId = await startRemoteTab(page, env, backend)
        await doesATurnThatEndsAsUsual(page, tabId)
        await startSessionIn(page, 'ws-a', backend === 'claude' ? {} : { method: 'Claude' })
        await wsRows(page, 'ws-a').first().click()

        const sessionId = await asksTheQuestionOfANudge(page, tabId)
        await expect.poll(() => savedAsleep(env, sessionId), { timeout: 90_000 }).toBe(true)
        await stillAsksWithItsRedDot(page, REMOTE_WS_NAME, sessionId)
        await opensAndIsAskedAgain(page, env, REMOTE_WS_NAME, sessionId, () =>
          timesToldToAskAgain(backend, machineHome(env))
        )
      } finally {
        await quitAndClose(app)
      }
    })

  for (const backend of SESSION_BACKENDS)
    test(`a ${backend} session on another machine left with a question of its own goes to sleep there${backend === 'claude' ? ', once a background command it left running in the same turn has ended,' : ''} keeping its red dot and that question, reads as asleep and still asking in another session’s koloft session list, and opening it hands it that question to ask again`, async ({
      env
    }) => {
      sleepsSoonFromAQuestion(env)
      installOnTheMachine(env, backend)
      const { app, page } = await launchWithRemote(env)
      try {
        fs.writeFileSync(path.join(machineHome(env), 'fake-claude-resume-runs-no-turn'), '')
        const tabId = await startRemoteTab(page, env, backend)
        const leavesACommandRunning = backend === 'claude'
        fs.writeFileSync(
          path.join(machineHome(env), 'fake-claude-bg-ms'),
          String(A_COMMAND_OUTLASTING_THE_CASE_MS)
        )
        const asks = WHAT_IT_ASKS_WHEN_KOLOFT_SPEAKS[backend]
        const { sessionId, question } = await asksItsOwnQuestion(
          page,
          tabId,
          backend,
          leavesACommandRunning ? `/bg-shell ${asks}` : asks
        )
        asksWhenKoloftSpeaks(machineHome(env), backend)
        await startSessionIn(page, 'ws-a', backend === 'claude' ? {} : { method: 'Claude' })
        const front = wsRows(page, 'ws-a').first()
        await front.click()

        if (leavesACommandRunning)
          await staysAwakeUntilItsCommandEnds(page, machineHome(env), sessionId)
        await expect.poll(() => savedAsleep(env, sessionId), { timeout: 90_000 }).toBe(true)
        await stillAsksItsOwnQuestion(page, REMOTE_WS_NAME, sessionId, question)
        await isListedAsAsleepAndAsking(page, (await front.getAttribute('data-tab-id'))!, sessionId)
        await opensAndIsAskedAgain(page, env, REMOTE_WS_NAME, sessionId, () =>
          timesToldToAskAgain(backend, machineHome(env))
        )
        expect(whatItWasTold(machineHome(env), backend)).toContain(
          handedItsQuestion(backend, question)
        )
      } finally {
        await quitAndClose(app)
      }
    })

  for (const backend of SESSION_BACKENDS) {
    const keepsRunningThere = stillRunsThereAfterKoloftQuits(backend)
    test(`a ${backend} session on another machine that was asking a question of its own when Koloft quit ${keepsRunningThere ? 'shows as asking now once Koloft attaches again to it there, with no new notification, and is not handed it; once it died there while Koloft was closed' : 'has its app-server ended there by the quit, so'} it comes back with its red dot, and only once the owner opens it is it handed that question and asks it again`, async ({
      env
    }) => {
      installOnTheMachine(env, backend)
      const told = (): number => timesToldToAskAgain(backend, machineHome(env))
      let sessionId = ''
      const first = await launchWithRemote(env)
      try {
        const tabId = await startRemoteTab(first.page, env, backend)
        await typeInto(first.page, tabId, WHAT_IT_ASKS_WHEN_KOLOFT_SPEAKS[backend] + '\r')
        const mark = async () => (await pendingAttention(first.page)).find((e) => e.tabId === tabId)
        await expect
          .poll(async () => (await mark())?.questionInFull, { timeout: 90_000 })
          .toBeTruthy()
        sessionId = (await mark())!.sessionId!
        await startSessionIn(first.page, 'ws-a', backend === 'claude' ? {} : { method: 'Claude' })
      } finally {
        await quitAndClose(first.app)
      }

      if (keepsRunningThere) {
        const { app, page } = await launchWithRemote(env)
        try {
          const row = wsRows(page, REMOTE_WS_NAME).first()
          await expect(row).toHaveClass(/\bst-approval\b/, { timeout: 90_000 })
          ownerIsAtTheMac(env)
          await row.click()
          await page.waitForTimeout(LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS)
          expect(told()).toBe(0)
          await expect(row).toHaveClass(/\bst-approval\b/)
          await expect(row).not.toHaveClass(/\basked\b/)
          const asksNow = await markOfSession(page, sessionId)
          expect(asksNow?.kind).toBe('approval')
          expect(asksNow?.questionOfANudge).toBeUndefined()
          expect(
            (await osOutlets(app)).notifications.filter((n) =>
              n.body.startsWith(ATTENTION_REASON.approval)
            )
          ).toEqual([])
          await wsRows(page, 'ws-a').first().click()
        } finally {
          await quitAndClose(app)
        }
        killFakeRemote(env)
      }
      asksWhenKoloftSpeaks(machineHome(env), backend)
      fs.writeFileSync(path.join(machineHome(env), 'fake-claude-resume-runs-no-turn'), '')

      const { app, page } = await launchWithRemote(env)
      try {
        await expect
          .poll(async () => (await markOfSession(page, sessionId))?.wasAsking, { timeout: 60_000 })
          .toBe(true)
        await expect(wsRows(page, REMOTE_WS_NAME).first()).toHaveClass(/\bst-(waiting|idle)\b/, {
          timeout: 90_000
        })
        await opensAndIsAskedAgain(page, env, REMOTE_WS_NAME, sessionId, told)
      } finally {
        await quitAndClose(app)
      }
    })
  }

  // CODEX§17
  for (const where of WHERE_THE_OWNER_IS)
    test(`a codex session on another machine cut off while it asked a question of its own, with a koloft session send waiting behind it, takes that message first when Koloft opens it again, nobody typing, and then is handed its question to ask ${where.owner} again`, async ({
      env
    }) => {
      installOnTheMachine(env, 'codex')
      await takesTheMessageThenIsHandedItsQuestion(env, where, {
        home: machineHome(env),
        workspace: REMOTE_WS_NAME,
        launch: () => launchWithRemote(env),
        startCodex: (page) => startRemoteTab(page, env, 'codex')
      })
    })

  // ADR-0028 CC§13
  test('a claude session on another machine waiting for an approval, with three koloft session sends behind it, is handed none of them a second time while Koloft, open again, attaches to it there; once it was killed there while Koloft was closed, it reads them and a fourth sent in between when Koloft opens it again, each once, in order, none flagged as not sent by Koloft, and after them what it is sent next', async ({
    env
  }) => {
    test.setTimeout(A_REMOTE_CASE_WITH_THREE_LAUNCHES_TAKES_MS)
    installOnTheMachine(env, 'claude')
    let sessionId = ''
    let transcript = ''
    const fromSessions = (messages: string[]): string[] =>
      messages.filter((m) => m.startsWith('(From the session "'))
    const queued = (): string[] => fromSessions(koloftMessagesIn(transcript).queued)
    const read = (): string[] => fromSessions(koloftMessagesIn(transcript).read)

    const first = await launchWithRemote(env)
    try {
      const { page } = first
      const tabId = await startRemoteTab(page, env, 'claude')
      sessionId = (await sessionAsMainSeesIt(page, tabId))!.sessionId
      transcript = machineClaudeTranscript(env, sessionId)
      await startSessionIn(page, 'ws-a')
      const sender = await sessionThatSends(page, 'ws-a')
      await typeInto(page, tabId, '/bash make build\r')
      await expect(rowByTab(page, tabId)).toHaveClass(/\bst-approval\b/, { timeout: 60_000 })
      for (const words of SENT_WHILE_IT_WAITED)
        await koloftSends(page, sender.tabId, sessionId, words)
      await expect
        .poll(queued, { timeout: A_MESSAGE_GOES_IN_WITHIN_MS })
        .toEqual(asSaidBy(sender, SENT_WHILE_IT_WAITED))
    } finally {
      await quitAndClose(first.app)
    }

    for (const home of [env.home, machineHome(env)])
      fs.writeFileSync(path.join(home, 'fake-claude-resume-runs-no-turn'), '')
    const everyoneWaiting = [...SENT_WHILE_IT_WAITED, SENT_WHILE_ATTACHED]
    const attached = await launchWithRemote(env)
    try {
      const { page } = attached
      await expect(wsRows(page, REMOTE_WS_NAME).first()).toHaveClass(/\bst-approval\b/, {
        timeout: 90_000
      })
      const sender = await sessionThatSends(page, 'ws-a')
      await koloftSends(page, sender.tabId, sessionId, SENT_WHILE_ATTACHED)
      await expect
        .poll(() => queued().at(-1), { timeout: A_MESSAGE_GOES_IN_WITHIN_MS })
        .toContain(SENT_WHILE_ATTACHED)
      expect(queued()).toEqual(asSaidBy(sender, everyoneWaiting))
      expect(read()).toEqual([])
    } finally {
      await quitAndClose(attached.app)
    }
    killFakeRemote(env)

    const { app, page } = await launchWithRemote(env)
    try {
      await expect(wsRows(page, REMOTE_WS_NAME).first()).toHaveClass(
        /\bst-(working|waiting|idle)\b/,
        { timeout: 90_000 }
      )
      const sender = await sessionThatSends(page, 'ws-a')
      await expect
        .poll(read, { timeout: A_NUDGE_ARRIVES_WITHIN_MS })
        .toEqual(asSaidBy(sender, everyoneWaiting))
      await koloftSends(page, sender.tabId, sessionId, SENT_ONCE_OPEN_AGAIN)
      await expect
        .poll(read, { timeout: A_MESSAGE_GOES_IN_WITHIN_MS })
        .toEqual(asSaidBy(sender, [...everyoneWaiting, SENT_ONCE_OPEN_AGAIN]))
      expect(queued()).toEqual(
        asSaidBy(sender, [...everyoneWaiting, ...everyoneWaiting, SENT_ONCE_OPEN_AGAIN])
      )
      expect(hookContextsIn(transcript).filter((c) => c.includes(NOT_SENT_BY_KOLOFT))).toEqual([])
    } finally {
      await quitAndClose(app)
    }
  })

  for (const backend of SESSION_BACKENDS.filter(stillRunsThereAfterKoloftQuits))
    test(`a ${backend} session on another machine still showing the question a nudge had it ask when Koloft reopens asks it now, as the nudge's question still, and is not told to ask again`, async ({
      env
    }) => {
      nudgesAfter(env)
      installOnTheMachine(env, backend)
      const told = (): number => timesToldToAskAgain(backend, machineHome(env))
      let sessionId = ''
      const first = await launchWithRemote(env)
      try {
        asksWhenKoloftSpeaks(machineHome(env), backend)
        const tabId = await startRemoteTab(first.page, env, backend)
        await doesATurnThatEndsAsUsual(first.page, tabId)
        await startSessionIn(first.page, 'ws-a', backend === 'claude' ? {} : { method: 'Claude' })
        sessionId = await asksTheQuestionOfANudge(first.page, tabId)
      } finally {
        await quitAndClose(first.app)
      }

      const { app, page } = await launchWithRemote(env)
      try {
        const row = wsRows(page, REMOTE_WS_NAME).first()
        await expect(row).toHaveClass(/\bst-approval\b/, { timeout: 90_000 })
        ownerIsAtTheMac(env)
        await row.click()
        await expect
          .poll(async () => (await markOfSession(page, sessionId))?.kind, { timeout: 60_000 })
          .toBe('approval')
        await expect(row.locator(RED_DOT)).toHaveCount(1)
        await page.waitForTimeout(LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS)
        expect(told()).toBe(0)
        await expect(row).not.toHaveClass(/\basked\b/)
        expect(await markOfSession(page, sessionId)).toMatchObject({
          kind: 'approval',
          questionOfANudge: true
        })
      } finally {
        await quitAndClose(app)
      }
    })
})

const A_MESSAGE = 'a message for you'
const A_MESSAGE_GOES_IN_WITHIN_MS = 30_000

async function tookTheMessage(
  page: Page,
  tabId: string,
  home: string,
  backend: BackendId
): Promise<boolean> {
  if (backend === 'codex') {
    const wire = path.join(home, WHAT_EACH_AGENT_WAS_TOLD.codex)
    const text = fs.existsSync(wire) ? fs.readFileSync(wire, 'utf8') : ''
    return /Codex fixture answered: \(From the session [^\n]*a message for you/.test(text)
  }
  const shown = await terminalText(page, tabId)
  return shown.includes(
    backend === 'claude' ? 'took a peer message' : 'Answer to: (From the session'
  )
}

function timesNoted(env: E2EEnv, sessionId: string, what: string): number {
  const log = path.join(env.userData, 'nudges.log')
  const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n') : []
  return lines.filter((l) => l.includes(sessionId) && l.endsWith(what)).length
}

async function koloftSends(
  page: Page,
  from: string,
  sessionId: string,
  words = A_MESSAGE
): Promise<void> {
  expect(await koloftInSession(page, from, `session send ${sessionId} ${words}`)).toBe('0')
}

const SENT_WHILE_IT_WAITED = [
  'first while it waited',
  'second while it waited',
  'third while it waited'
]
const SENT_WHILE_ATTACHED = 'fourth while it still waited there'
const SENT_ONCE_OPEN_AGAIN = 'sent once it was open again'

interface Sender {
  tabId: string
  sessionId: string
}

async function sessionThatSends(page: Page, ws: string): Promise<Sender> {
  const row = wsRows(page, ws).first()
  await expect(row).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 60_000 })
  const tabId = (await row.getAttribute('data-tab-id'))!
  const { nativeSessionId, sessionId } = (await sessionAsMainSeesIt(page, tabId))!
  return { tabId, sessionId: nativeSessionId ?? sessionId }
}

const asSaidBy = (sender: Sender, words: string[]): unknown[] =>
  words.map((said) =>
    expect.stringMatching(
      new RegExp(`^\\(From the session ".+", id ${sender.sessionId}:\\) ${said}$`)
    )
  )

function messageSocketOf(home: string, sessionId: string): string {
  const registry = path.join(home, '.claude', 'sessions')
  const entry = fs
    .readdirSync(registry)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(registry, f), 'utf8')))
    .find((e) => e.sessionId === sessionId)
  return entry.messagingSocketPath
}

async function aMessageClosesTheNudgesQuestion(
  page: Page,
  env: E2EEnv,
  backend: BackendId,
  home: string,
  tabId: string,
  sends: (sessionId: string) => Promise<void>
): Promise<void> {
  const sessionId = await asksTheQuestionOfANudge(page, tabId)
  fs.rmSync(path.join(home, `fake-${backend}-asks-when-koloft-speaks`), { force: true })
  await sends(sessionId)
  await expect
    .poll(() => tookTheMessage(page, tabId, home, backend), {
      timeout: A_MESSAGE_GOES_IN_WITHIN_MS
    })
    .toBe(true)
  expect(timesNoted(env, sessionId, 'its question was closed for a message')).toBe(1)
  await expect
    .poll(() => timesNoted(env, sessionId, 'told to ask the owner'), {
      timeout: A_NUDGE_ARRIVES_WITHIN_MS
    })
    .toBe(2)
}

test.describe(() => {
  test.setTimeout(A_LOCAL_CASE_TAKES_MS)

  for (const backend of SESSION_BACKENDS)
    test(`a ${backend} session showing the question a nudge had it ask, sent a message by another session, has that question closed so the message goes in at once, and is told to ask again once that turn ends`, async ({
      env
    }) => {
      nudgesAfter(env)
      seedSettings(env, { hintsOff: true })
      asksWhenKoloftSpeaks(env.home, backend)
      if (backend !== 'claude') installAgentFor(env, AGENT_NAME[backend], env.workspaces.a)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const tabId = await startLocalTab(page, backend)
        await doesATurnThatEndsAsUsual(page, tabId)
        await aMessageClosesTheNudgesQuestion(
          page,
          env,
          backend,
          env.home,
          tabId,
          async (sessionId) => {
            await startSessionIn(page, 'ws-b')
            const from = (await wsRows(page, 'ws-b').first().getAttribute('data-tab-id'))!
            if (backend !== 'claude') return koloftSends(page, from, sessionId)
            const socket = messageSocketOf(env.home, sessionId)
            await typeInto(page, from, `/send-message uds:${socket} ${A_MESSAGE}\r`)
          }
        )
      } finally {
        await quitAndClose(app)
      }
    })
})

// ADR-0028 CC§13
test.describe(() => {
  test.setTimeout(A_LOCAL_CASE_TAKES_MS)

  test('a claude session that sent another one a message with SendMessage while that one waited for an approval is told once by Koloft, stopped and opened again, that it was never read, and the other one is handed nothing', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    const words = 'please check the changelog'
    const transcriptOf = (sessionId: string): string =>
      transcriptFile(
        env.home,
        readCalls(env).find((c) => c.sessionId === sessionId)!.cwd,
        sessionId
      )
    const arrivedAt = (sessionId: string): string[] =>
      fs
        .readFileSync(transcriptOf(sessionId), 'utf8')
        .split('\n')
        .filter((l) => l.includes('"operation":"enqueue"') && l.includes(words))
    let receiver!: Sender
    let sender!: Sender
    const first = await launchApp(env)
    try {
      const page = await first.firstWindow()
      await waitBooted(page)
      await startLocalTab(page, 'claude')
      receiver = await sessionThatSends(page, 'ws-a')
      await startSessionIn(page, 'ws-b')
      sender = await sessionThatSends(page, 'ws-b')
      await typeInto(page, receiver.tabId, '/bash make build\r')
      await expect(rowByTab(page, receiver.tabId)).toHaveClass(/\bst-approval\b/, {
        timeout: 60_000
      })
      const socket = messageSocketOf(env.home, receiver.sessionId)
      await typeInto(page, sender.tabId, `/send-message uds:${socket} ${words}\r`)
      await expect
        .poll(() => terminalText(page, sender.tabId), { timeout: A_MESSAGE_GOES_IN_WITHIN_MS })
        .toContain('sent to uds:')
      expect(arrivedAt(receiver.sessionId)).toHaveLength(1)
      await expect(rowByTab(page, receiver.tabId)).toHaveClass(/\bst-approval\b/)
    } finally {
      await quitAndClose(first)
    }

    fs.writeFileSync(path.join(env.home, 'fake-claude-resume-runs-no-turn'), '')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const told = (): string[] => koloftMessagesIn(transcriptOf(sender.sessionId)).read
      await expect.poll(told, { timeout: A_NUDGE_ARRIVES_WITHIN_MS }).not.toEqual([])
      await page.waitForTimeout(A_SECOND_HAND_OVER_WOULD_ARRIVE_WITHIN_MS)
      expect(told()).toEqual([
        expect.stringMatching(
          new RegExp(`^\\(From Koloft:\\) [\\s\\S]*never read[\\s\\S]*${words}`)
        )
      ])
      expect(
        hookContextsIn(transcriptOf(sender.sessionId)).filter((c) => c.includes(NOT_SENT_BY_KOLOFT))
      ).toEqual([])
      expect(arrivedAt(receiver.sessionId)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })
})

test.describe(() => {
  test.describe.configure({ mode: 'parallel' })
  test.setTimeout(A_REMOTE_CASE_TAKES_MS)
  test.afterEach(({ env }) => killFakeRemote(env))

  for (const backend of SESSION_BACKENDS)
    test(`a ${backend} session on another machine showing the question a nudge had it ask, sent a message by another session, has that question closed so the message goes in at once, and is told to ask again once that turn ends`, async ({
      env
    }) => {
      nudgesAfter(env)
      installOnTheMachine(env, backend)
      const { app, page } = await launchWithRemote(env)
      try {
        asksWhenKoloftSpeaks(machineHome(env), backend)
        const tabId = await startRemoteTab(page, env, backend)
        await doesATurnThatEndsAsUsual(page, tabId)
        await aMessageClosesTheNudgesQuestion(
          page,
          env,
          backend,
          machineHome(env),
          tabId,
          async (sessionId) => {
            await startSessionIn(page, 'ws-a', backend === 'claude' ? {} : { method: 'Claude' })
            const from = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
            await koloftSends(page, from, sessionId)
          }
        )
      } finally {
        await quitAndClose(app)
      }
    })
})

const A_WAKE_THEN_ASK_CASE_TAKES_MS = 300_000
const NO_NUDGE_BEFORE_SLEEP_MS = 600_000
const NO_SLEEP_AFTER_RESTART_MS = 600_000

interface SavedPendingNudges {
  owed: string[]
  repliedToItsStarter: string[]
}

function savedPendingNudges(env: E2EEnv): SavedPendingNudges {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(env.userData, 'pending-nudges.json'), 'utf8'))
    return {
      owed: Array.isArray(raw?.owed) ? raw.owed : [],
      repliedToItsStarter: Array.isArray(raw?.repliedToItsStarter) ? raw.repliedToItsStarter : []
    }
  } catch {
    return { owed: [], repliedToItsStarter: [] }
  }
}

test.describe(() => {
  test.describe.configure({ mode: 'parallel' })
  test.setTimeout(A_WAKE_THEN_ASK_CASE_TAKES_MS)
  test.afterEach(({ env }) => killFakeRemote(env))

  for (const kind of EVERY_TAB_KIND)
    test(`a ${kindName(kind)} session that finished without asking before going to sleep stays quiet across a Koloft restart while asleep, and is told to ask once woken, only once when it only answers with words`, async ({
      env
    }) => {
      kind.install(env)
      seedSettings(env, { hintsOff: true })
      const ws = kind.remote ? REMOTE_WS_NAME : 'ws-a'
      const otherWs = kind.remote ? 'ws-a' : 'ws-b'
      const home = kind.remote ? machineHome(env) : env.home
      let sessionId = ''

      nudgesAfter(env, NO_NUDGE_BEFORE_SLEEP_MS)
      sleepsSoonFromAQuestion(env)
      const first = kind.remote ? await launchWithRemote(env) : { app: await launchApp(env) }
      try {
        const page = 'page' in first ? first.page : await first.app.firstWindow()
        if (!kind.remote) await waitBooted(page)
        const tabId = kind.remote
          ? await startRemoteTab(page, env, kind.backend)
          : await startLocalTab(page, kind.backend)
        await doesATurnThatEndsAsUsual(page, tabId)
        await expect
          .poll(async () => (await sessionAsMainSeesIt(page, tabId))?.sessionId, {
            timeout: 60_000
          })
          .toBeTruthy()
        sessionId = (await sessionAsMainSeesIt(page, tabId))!.sessionId
        await expect
          .poll(() => savedPendingNudges(env).owed, { timeout: 60_000 })
          .toContain(sessionId)

        await startSessionIn(page, otherWs, kind.backend === 'claude' ? {} : { method: 'Claude' })
        const otherTab = (await wsRows(page, otherWs).first().getAttribute('data-tab-id'))!
        await typeInto(page, otherTab, '/need-approval\r')
        await expect(wsRows(page, otherWs).first()).toHaveClass(/\bst-approval\b/, {
          timeout: 30_000
        })
        await expect.poll(() => savedAsleep(env, sessionId), { timeout: 90_000 }).toBe(true)
        expect(timesToldToAsk(kind.backend, home)).toBe(0)
      } finally {
        await quitAndClose(first.app)
      }

      fs.writeFileSync(path.join(home, 'fake-claude-resume-runs-no-turn'), '')
      nudgesAfter(env)
      env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(NO_SLEEP_AFTER_RESTART_MS)
      const second = kind.remote ? await launchWithRemote(env) : { app: await launchApp(env) }
      try {
        const page = 'page' in second ? second.page : await second.app.firstWindow()
        if (!kind.remote) await waitBooted(page)
        const row = wsRows(page, ws).first()
        await expect(row).toHaveClass(/\bst-idle\b/, { timeout: 60_000 })
        await expect(row).not.toHaveClass(/\b(active|cold)\b/)
        await page.waitForTimeout(2 * LEFT_ALONE_FOR_MS)
        expect(timesToldToAsk(kind.backend, home)).toBe(0)
        expect(timesNoted(env, sessionId, 'told to ask the owner')).toBe(0)

        await row.click()
        await toldOnceAndNotAgain(() => timesToldToAsk(kind.backend, home), env, sessionId)
        expect(timesNoted(env, sessionId, 'woke without having asked')).toBe(1)
      } finally {
        await quitAndClose(second.app)
      }
    })
})

const rowByTab = (page: Page, tabId: string) => page.locator(`.ws .ws-tab[data-tab-id="${tabId}"]`)

test.describe(() => {
  test.setTimeout(A_LOCAL_CASE_TAKES_MS)

  test('a session waiting on another session stays awake past the idle-sleep clock, is told to ask once that session stops via Esc, and is not held again when that session later works', async ({
    env
  }) => {
    nudgesAfter(env)
    sleepsSoonFromAQuestion(env, ASLEEP_ONLY_AFTER_ITS_NUDGE_MS)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)

      await startSessionIn(page, 'ws-b')
      const rowB = wsRows(page, 'ws-b').first()
      await expect(rowB).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const tabB = (await rowB.getAttribute('data-tab-id'))!
      const sessionB = (await sessionAsMainSeesIt(page, tabB))!.sessionId

      await startSessionIn(page, 'ws-b')
      const tabC = (await wsRows(page, 'ws-b')
        .and(page.locator(`.ws-tab:not([data-tab-id="${tabB}"])`))
        .first()
        .getAttribute('data-tab-id'))!

      await typeInto(page, tabB, '/hold\r')
      await expect(rowByTab(page, tabB)).toHaveClass(/\bst-working\b/, { timeout: 30_000 })

      const tabA = await startLocalTab(page, 'claude')
      const sessionA = (await sessionAsMainSeesIt(page, tabA))!.sessionId
      const callA = (await waitForCalls(env, 3)).find((c) => c.sessionId === sessionA)!

      const socketB = messageSocketOf(env.home, sessionB)
      await typeInto(page, tabA, `/send-message uds:${socketB} please check this\r`)
      await expect
        .poll(() => notedOf(env, sessionA)('held: waits-on-other-work'), { timeout: 30_000 })
        .toBe(true)
      const beforeWait = timesNoted(env, sessionA, 'told to ask the owner')
      await rowByTab(page, tabC).click()
      await expect(rowByTab(page, tabA)).not.toHaveClass(/\bactive\b/)
      await expect(rowByTab(page, tabB)).not.toHaveClass(/\bactive\b/)
      await expect(rowByTab(page, tabA)).toHaveClass(/\bst-idle\b/, { timeout: 30_000 })

      await page.waitForTimeout(2 * ASLEEP_ONLY_AFTER_ITS_NUDGE_MS)
      expect(savedAsleep(env, sessionA)).toBe(false)
      expect(processAlive(callA.pid)).toBe(true)
      expect(timesNoted(env, sessionA, 'told to ask the owner')).toBe(beforeWait)

      await typeInto(page, tabB, '\x1b')
      await expect(rowByTab(page, tabB)).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      const beforeQuiet = timesNoted(env, sessionA, 'not told: it-answered-a-nudge-without-asking')
      await isToldOnceAndThenLeftAloneWithoutAsking(env, sessionA, beforeWait, beforeQuiet)

      await typeInto(page, tabB, '/hold\r')
      await expect(rowByTab(page, tabB)).toHaveClass(/\bst-working\b/, { timeout: 30_000 })
      const beforeSecond = timesNoted(env, sessionA, 'told to ask the owner')
      await doesATurnThatEndsAsUsual(page, tabA)
      await expect
        .poll(() => timesNoted(env, sessionA, 'told to ask the owner'), {
          timeout: A_NUDGE_ARRIVES_WITHIN_MS
        })
        .toBeGreaterThanOrEqual(beforeSecond + 1)
      await expect(rowByTab(page, tabB)).toHaveClass(/\bst-working\b/)
    } finally {
      await quitAndClose(app)
    }
  })

  test('a session whose target went to sleep while holding its waiting record is told to ask once that target sleeps and is not held again after that target wakes on a new tab id and starts working', async ({
    env
  }) => {
    nudgesAfter(env)
    sleepsSoonFromAQuestion(env, ASLEEP_ONLY_AFTER_ITS_NUDGE_MS)
    seedSettings(env, { hintsOff: true })
    fs.writeFileSync(path.join(env.home, 'fake-claude-resume-runs-no-turn'), '')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)

      await startSessionIn(page, 'ws-b')
      const rowB = wsRows(page, 'ws-b').first()
      await expect(rowB).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const tabB = (await rowB.getAttribute('data-tab-id'))!

      await startSessionIn(page, 'ws-b')
      const tabC = (await wsRows(page, 'ws-b')
        .and(page.locator(`.ws-tab:not([data-tab-id="${tabB}"])`))
        .first()
        .getAttribute('data-tab-id'))!

      await typeInto(page, tabB, '/hold\r')
      await expect(rowByTab(page, tabB)).toHaveClass(/\bst-working\b/, { timeout: 30_000 })

      const tabA = await startLocalTab(page, 'claude')
      const sessionA = (await sessionAsMainSeesIt(page, tabA))!.sessionId

      await rowByTab(page, tabB).click()
      await expect(rowByTab(page, tabB)).toHaveClass(/\bactive\b/)
      await typeInto(page, tabB, '\x1b')
      await expect(rowByTab(page, tabB)).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      const { sessionId: sessionB } = await asksItsOwnQuestion(page, tabB, 'claude')

      const socketB = messageSocketOf(env.home, sessionB)
      await typeInto(page, tabA, `/send-message uds:${socketB} check after ask\r`)
      await expect
        .poll(() => notedOf(env, sessionA)('held: waits-on-other-work'), { timeout: 30_000 })
        .toBe(true)
      const beforeWait = timesNoted(env, sessionA, 'told to ask the owner')
      const beforeQuiet = timesNoted(env, sessionA, 'not told: it-answered-a-nudge-without-asking')

      await rowByTab(page, tabC).click()
      await expect(rowByTab(page, tabA)).not.toHaveClass(/\bactive\b/)
      await expect(rowByTab(page, tabB)).not.toHaveClass(/\bactive\b/)

      await expect.poll(() => savedAsleep(env, sessionB), { timeout: 60_000 }).toBe(true)
      expect(savedAsleep(env, sessionA)).toBe(false)
      await isToldOnceAndThenLeftAloneWithoutAsking(env, sessionA, beforeWait, beforeQuiet)

      const onlyBHoldsWhenKoloftSpeaks = `fake-claude-asks-when-koloft-speaks-${sessionB}`
      fs.writeFileSync(path.join(env.home, onlyBHoldsWhenKoloftSpeaks), '/hold')
      ownerIsAtTheMac(env)
      await rowByTab(page, tabB).click()
      const wokenRowB = wsRows(page, 'ws-b').and(page.locator('.ws-tab.active')).first()
      await expect(wokenRowB).not.toHaveAttribute('data-tab-id', tabB, { timeout: 30_000 })
      await expect(wokenRowB).toHaveClass(/\bst-working\b/, { timeout: 30_000 })

      const beforeSecond = timesNoted(env, sessionA, 'told to ask the owner')
      await doesATurnThatEndsAsUsual(page, tabA)
      await expect
        .poll(() => timesNoted(env, sessionA, 'told to ask the owner'), {
          timeout: A_NUDGE_ARRIVES_WITHIN_MS
        })
        .toBeGreaterThanOrEqual(beforeSecond + 1)
      await expect(wokenRowB).toHaveClass(/\bst-working\b/)
    } finally {
      await quitAndClose(app)
    }
  })
})

const A_COMMAND_OUTLASTING_THE_CASE = 'sleep 600'
const WORK_IT_LEAVES_RUNNING: Record<BackendId, string> = {
  claude: '/bg-monitor 2.1.329',
  codex: `/bg ${A_COMMAND_OUTLASTING_THE_CASE}`,
  agy: `/bg ${A_COMMAND_OUTLASTING_THE_CASE}`
}
const A_QUIET_COMMAND_IS_NAMED_TO_ITS_SESSION_AFTER_MS = 1_000
const A_CASE_WITH_OTHER_WORK_TAKES_MS = 300_000
const AN_EARLIER_TURNS_NOTE_LANDS_WITHIN_MS = LEFT_ALONE_FOR_MS

async function endsTheWorkItLeftRunning(
  page: Page,
  tabId: string,
  backend: BackendId
): Promise<void> {
  if (backend === 'claude') return typeInto(page, tabId, '/loop-stop\r')
  await rowByTab(page, tabId).locator('button.ws-tab-parked[aria-label]').click()
  await page
    .locator('.tbu-pop.parked')
    .getByRole('button', { name: `Stop ${A_COMMAND_OUTLASTING_THE_CASE}` })
    .click()
}

const statusOf = async (page: Page, tabId: string) =>
  (await sessionAsMainSeesIt(page, tabId))?.status

const waitsOnWorkItLeft = async (page: Page, tabId: string): Promise<boolean> =>
  !!(await sessionAsMainSeesIt(page, tabId))?.background?.some(
    (b) => b.kind === 'monitor' || b.kind === 'waiter'
  )

async function launchFor(kind: TabKind, env: E2EEnv) {
  const app = kind.remote ? (await launchWithRemote(env)).app : await launchApp(env)
  return { app, page: await app.firstWindow() }
}

async function isHeldWhileTheOtherWorkRuns(
  page: Page,
  env: E2EEnv,
  tabId: string,
  sessionId: string
): Promise<number> {
  await expect.poll(() => statusOf(page, tabId), { timeout: 60_000 }).toBe('waiting')
  await page.waitForTimeout(AN_EARLIER_TURNS_NOTE_LANDS_WITHIN_MS)
  const heldBefore = timesNoted(env, sessionId, 'held: waits-on-other-work')
  const toldBefore = timesNoted(env, sessionId, 'told to ask the owner')
  await doesATurnThatEndsAsUsual(page, tabId)
  await expect
    .poll(() => timesNoted(env, sessionId, 'held: waits-on-other-work'), {
      timeout: A_NUDGE_ARRIVES_WITHIN_MS
    })
    .toBeGreaterThan(heldBefore)
  await new Promise((r) => setTimeout(r, LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS))
  expect(timesNoted(env, sessionId, 'told to ask the owner')).toBe(toldBefore)
  return toldBefore
}

const WHAT_A_HELPER_SENDS_BACK = 'the tests pass, sent back once'
const A_TURN_ONLY_ESC_ENDS: Record<BackendId, { line: string; lengthFile?: string }> = {
  claude: { line: '/hold' },
  // CODEX§25
  codex: { line: 'hold' },
  // AGY§10
  agy: { line: 'a long turn', lengthFile: 'fake-agy-delay' }
}
const WHAT_CODEX_SAID_BACK = '"direction":"server"'

const THE_HELPERS_TURN_REPLY_OPENS = 'Ran koloft session send'

function handedOver(backend: BackendId, home: string): string[] {
  const file = path.join(home, WHAT_EACH_AGENT_WAS_TOLD[backend])
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : []
  return lines.filter(
    (l) => l.includes(WHAT_A_HELPER_SENDS_BACK) && !l.includes(WHAT_CODEX_SAID_BACK)
  )
}

const everyNudgeOfAnEarlierTurnIsAnswered = (page: Page): Promise<void> =>
  page.waitForTimeout(LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS)

async function startsAClaudeHelperThatKeepsWorking(page: Page, tabId: string): Promise<string> {
  await expect.poll(() => statusOf(page, tabId), { timeout: 60_000 }).toBe('waiting')
  const tabsBefore = new Set(
    (await page.evaluate(() => window.api.sessions.list())).map((s) => s.tabId)
  )
  expect(await koloftInSession(page, tabId, 'session new --backend claude -- help me')).toBe('0')
  const newHelper = async () =>
    (await page.evaluate(() => window.api.sessions.list())).find(
      (s) => s.alive && s.backendId === 'claude' && !tabsBefore.has(s.tabId)
    )?.tabId
  await expect.poll(newHelper, { timeout: 90_000 }).toBeTruthy()
  const helperTab = (await newHelper())!
  await expect
    .poll(() => terminalText(page, helperTab), { timeout: 90_000 })
    .toContain('[fake-claude] handled: ')
  await expect
    .poll(async () => (await sessionAsMainSeesIt(page, helperTab))?.turnOver, {
      timeout: 90_000
    })
    .toBe(true)
  await typeInto(page, helperTab, '/hold\r')
  await expect.poll(() => statusOf(page, helperTab), { timeout: 60_000 }).toBe('working')
  return helperTab
}

async function isToldOnceItEnds(env: E2EEnv, sessionId: string, toldBefore: number) {
  await expect
    .poll(() => timesNoted(env, sessionId, 'told to ask the owner'), {
      timeout: A_NUDGE_ARRIVES_WITHIN_MS
    })
    .toBeGreaterThan(toldBefore)
}

test.describe(() => {
  test.describe.configure({ mode: 'parallel' })
  test.setTimeout(A_CASE_WITH_OTHER_WORK_TAKES_MS)
  test.afterEach(({ env }) => killFakeRemote(env))

  for (const kind of EVERY_TAB_KIND) {
    test(`a ${kindName(kind)} session whose turn ends while background work it left still runs is not told to ask the owner, and is told once that work ends`, async ({
      env
    }) => {
      nudgesAfter(env)
      env.launchEnv.KOLOFT_ONLY_WAITS_MS = String(A_QUIET_COMMAND_IS_NAMED_TO_ITS_SESSION_AFTER_MS)
      kind.install(env)
      seedSettings(env, { hintsOff: true })
      const { app, page } = await launchFor(kind, env)
      try {
        await waitBooted(page)
        const tabId = kind.remote
          ? await startRemoteTab(page, env, kind.backend)
          : await startLocalTab(page, kind.backend)
        const sessionId = (await sessionAsMainSeesIt(page, tabId))!.sessionId

        await typeInto(page, tabId, WORK_IT_LEAVES_RUNNING[kind.backend] + '\r')
        await expect.poll(() => waitsOnWorkItLeft(page, tabId), { timeout: 90_000 }).toBe(true)
        const toldBefore = await isHeldWhileTheOtherWorkRuns(page, env, tabId, sessionId)

        await endsTheWorkItLeftRunning(page, tabId, kind.backend)
        await expect.poll(() => waitsOnWorkItLeft(page, tabId), { timeout: 60_000 }).toBe(false)
        await isToldOnceItEnds(env, sessionId, toldBefore)
      } finally {
        await quitAndClose(app)
      }
    })

    test(`a ${kindName(kind)} session whose turn ends while the session it started still works the task it was started with is not held for it: it is told to ask the owner while that session works, is not told again while it works once it answers without asking, and is told once more once that session stops`, async ({
      env
    }) => {
      nudgesAfter(env)
      kind.install(env)
      seedSettings(env, { hintsOff: true })
      const { app, page } = await launchFor(kind, env)
      try {
        await waitBooted(page)
        const tabId = kind.remote
          ? await startRemoteTab(page, env, kind.backend)
          : await startLocalTab(page, kind.backend)
        const sessionId = (await sessionAsMainSeesIt(page, tabId))!.sessionId
        const home = kind.remote ? machineHome(env) : env.home
        await expect.poll(() => statusOf(page, tabId), { timeout: 60_000 }).toBe('waiting')
        const homes = [...new Set([env.home, home])]
        for (const where of homes)
          fs.writeFileSync(
            path.join(where, A_HELPERS_FIRST_TURN_RUNS_IN_PLACE_OF_ITS_TASK),
            '/hold'
          )

        expect(await koloftInSession(page, tabId, 'session new --backend claude -- help me')).toBe(
          '0'
        )
        const helper = page.locator(
          `.ws .ws-tab[data-tab-id="${tabId}"] + .ws-subtabs > .ws-tab[data-tab-id]`
        )
        await expect(helper).toHaveCount(1, { timeout: 90_000 })
        const helperTab = (await helper.getAttribute('data-tab-id'))!
        await expect.poll(() => statusOf(page, helperTab), { timeout: 90_000 }).toBe('working')
        for (const where of homes)
          fs.rmSync(path.join(where, A_HELPERS_FIRST_TURN_RUNS_IN_PLACE_OF_ITS_TASK), {
            force: true
          })

        await expect
          .poll(() => statusOf(page, tabId), { timeout: 60_000 })
          .toMatch(/^(waiting|idle)$/)
        await everyNudgeOfAnEarlierTurnIsAnswered(page)
        const toldBefore = timesNoted(env, sessionId, TOLD_TO_ASK.told)
        const quietBefore = timesNoted(env, sessionId, TOLD_TO_ASK.leftAlone)
        const heldBefore = timesNoted(env, sessionId, 'held: waits-on-other-work')
        await doesATurnThatEndsAsUsual(page, tabId)
        await expect
          .poll(() => timesNoted(env, sessionId, TOLD_TO_ASK.told), {
            timeout: A_NUDGE_ARRIVES_WITHIN_MS
          })
          .toBe(toldBefore + 1)
        await expect
          .poll(() => timesNoted(env, sessionId, 'held: waits-on-other-work'), {
            timeout: A_NUDGE_ARRIVES_WITHIN_MS
          })
          .toBeGreaterThan(heldBefore)
        await new Promise((r) =>
          setTimeout(r, LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS)
        )
        expect(timesNoted(env, sessionId, TOLD_TO_ASK.told)).toBe(toldBefore + 1)
        expect(timesNoted(env, sessionId, TOLD_TO_ASK.leftAlone)).toBe(quietBefore)
        expect(await statusOf(page, helperTab)).toBe('working')
        expect((await sessionAsMainSeesIt(page, helperTab))?.turnOver).not.toBe(true)

        await typeInto(page, helperTab, '\x1b')
        await expect.poll(() => statusOf(page, helperTab), { timeout: 60_000 }).not.toBe('working')
        await expect
          .poll(() => timesNoted(env, sessionId, TOLD_TO_ASK.told), {
            timeout: A_NUDGE_ARRIVES_WITHIN_MS
          })
          .toBeGreaterThanOrEqual(toldBefore + 2)
      } finally {
        await quitAndClose(app)
      }
    })

    test(`a ${kindName(kind)} session another session started, while that session is open, is still held while a session it started itself works: it is not told to report until that session stops`, async ({
      env
    }) => {
      test.setTimeout(A_STARTER_AND_ITS_HELPER_CASE_TAKES_MS)
      nudgesAfter(env)
      kind.install(env)
      seedSettings(env, { hintsOff: true })
      const { app, page } = await launchFor(kind, env)
      try {
        await waitBooted(page)
        await startSessionIn(page, 'ws-a', kind.backend === 'claude' ? {} : { method: 'Claude' })
        const starterRow = wsRows(page, 'ws-a').first()
        await expect(starterRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        const starterTab = (await starterRow.getAttribute('data-tab-id'))!
        if (kind.remote) expect((await addRemoteWorkspace(page, env)).code).toBe('added')
        const where = kind.remote ? ` --workspace ${remoteKey(env)}` : ''
        expect(
          await koloftInSession(
            page,
            starterTab,
            `session new --backend ${kind.backend}${where} -- help me`
          )
        ).toBe('0')
        const helperTab = await helperStartedBy(page, starterTab, kind.backend)
        const helperSessionId = (await sessionAsMainSeesIt(page, helperTab))!.sessionId
        const itsOwnHelperTab = await startsAClaudeHelperThatKeepsWorking(page, helperTab)

        await expect
          .poll(() => statusOf(page, helperTab), { timeout: 60_000 })
          .toMatch(/^(waiting|idle)$/)
        await everyNudgeOfAnEarlierTurnIsAnswered(page)
        const toldBefore = timesNoted(env, helperSessionId, TOLD_TO_REPORT.told)
        const heldBefore = timesNoted(env, helperSessionId, 'held: waits-on-other-work')
        await doesATurnThatEndsAsUsual(page, helperTab)
        await expect
          .poll(() => timesNoted(env, helperSessionId, 'held: waits-on-other-work'), {
            timeout: A_NUDGE_ARRIVES_WITHIN_MS
          })
          .toBeGreaterThan(heldBefore)
        await new Promise((r) =>
          setTimeout(r, LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS)
        )
        expect(timesNoted(env, helperSessionId, TOLD_TO_REPORT.told)).toBe(toldBefore)
        expect(await statusOf(page, itsOwnHelperTab)).toBe('working')

        await typeInto(page, itsOwnHelperTab, '\x1b')
        await expect
          .poll(() => statusOf(page, itsOwnHelperTab), { timeout: 60_000 })
          .not.toBe('working')
        await expect
          .poll(() => timesNoted(env, helperSessionId, TOLD_TO_REPORT.told), {
            timeout: A_NUDGE_ARRIVES_WITHIN_MS
          })
          .toBeGreaterThan(toldBefore)
      } finally {
        await quitAndClose(app)
      }
    })

    test(`a ${kindName(kind)} session busy with a turn of its own, whose helper sends it its result and then ends its turn, is handed that result once, and the helper's turn reply is not handed over after it`, async ({
      env
    }) => {
      kind.install(env)
      seedSettings(env, { hintsOff: true })
      const { app, page } = await launchFor(kind, env)
      try {
        await waitBooted(page)
        const tabId = kind.remote
          ? await startRemoteTab(page, env, kind.backend)
          : await startLocalTab(page, kind.backend)
        const starterSessionId = (await sessionAsMainSeesIt(page, tabId))!.sessionId
        const home = kind.remote ? machineHome(env) : env.home
        await expect.poll(() => statusOf(page, tabId), { timeout: 60_000 }).toBe('waiting')
        const homes = [...new Set([env.home, home])]
        const inEveryHome = (file: string, write?: string): void => {
          for (const where of homes)
            if (write === undefined) fs.rmSync(path.join(where, file), { force: true })
            else fs.writeFileSync(path.join(where, file), write)
        }
        const report = `/run koloft session send ${starterSessionId} ${WHAT_A_HELPER_SENDS_BACK}`
        inEveryHome(A_HELPERS_FIRST_TURN_RUNS_IN_PLACE_OF_ITS_TASK, `/later ${report}`)

        expect(await koloftInSession(page, tabId, 'session new --backend claude -- help me')).toBe(
          '0'
        )
        const helper = page.locator(
          `.ws .ws-tab[data-tab-id="${tabId}"] + .ws-subtabs > .ws-tab[data-tab-id]`
        )
        await expect(helper).toHaveCount(1, { timeout: 90_000 })
        const helperTab = (await helper.getAttribute('data-tab-id'))!
        await expect
          .poll(() => terminalText(page, helperTab), { timeout: 90_000 })
          .toContain('armed /run koloft')
        await expect
          .poll(async () => (await sessionAsMainSeesIt(page, helperTab))?.sessionId, {
            timeout: 60_000
          })
          .toBeTruthy()
        inEveryHome(A_HELPERS_FIRST_TURN_RUNS_IN_PLACE_OF_ITS_TASK)

        await expect.poll(() => statusOf(page, tabId), { timeout: 30_000 }).toBe('waiting')
        const busy = A_TURN_ONLY_ESC_ENDS[kind.backend]
        const length = busy.lengthFile && path.join(home, busy.lengthFile)
        if (length) fs.writeFileSync(length, A_TURN_ONLY_ESC_ENDS_MS)
        await typeInto(page, tabId, busy.line + '\r')
        await expect.poll(() => statusOf(page, tabId), { timeout: 30_000 }).toBe('working')

        inEveryHome(A_HELPERS_HELD_LINE_RUNS_ONCE_THIS_EXISTS, '')
        await expect
          .poll(() => terminalText(page, helperTab), { timeout: 60_000 })
          .toContain('ran koloft session send')
        inEveryHome(A_HELPERS_HELD_LINE_RUNS_ONCE_THIS_EXISTS)
        expect(await statusOf(page, tabId)).toBe('working')

        if (length) fs.rmSync(length)
        await typeInto(page, tabId, '\x1b')
        await expect
          .poll(() => handedOver(kind.backend, home).length, { timeout: 90_000 })
          .toBeGreaterThan(0)
        await expect.poll(() => statusOf(page, tabId), { timeout: 90_000 }).not.toBe('working')
        await page.waitForTimeout(A_SECOND_HAND_OVER_WOULD_ARRIVE_WITHIN_MS)
        const [theOnlyOne, ...more] = handedOver(kind.backend, home)
        expect(more).toEqual([])
        expect(theOnlyOne).not.toContain(THE_HELPERS_TURN_REPLY_OPENS)
      } finally {
        await quitAndClose(app)
      }
    })
  }
})

async function messagesAndWaitsOn(
  page: Page,
  env: E2EEnv,
  fromTab: string,
  fromSession: string,
  toSession: string,
  words = 'please check this'
): Promise<void> {
  expect(await koloftInSession(page, fromTab, `session send ${toSession} ${words}`)).toBe('0')
  await doesATurnThatEndsAsUsual(page, fromTab)
  await expect
    .poll(() => notedOf(env, fromSession)('held: waits-on-other-work'), {
      timeout: A_NUDGE_ARRIVES_WITHIN_MS
    })
    .toBe(true)
}

async function isToldOnceAndThenLeftAloneWithoutAsking(
  env: E2EEnv,
  sessionId: string,
  toldBefore: number,
  quietBefore: number
): Promise<void> {
  await expect
    .poll(() => timesNoted(env, sessionId, 'told to ask the owner'), {
      timeout: A_NUDGE_ARRIVES_WITHIN_MS
    })
    .toBeGreaterThanOrEqual(toldBefore + 1)
  await expect
    .poll(() => timesNoted(env, sessionId, 'not told: it-answered-a-nudge-without-asking'), {
      timeout: A_NUDGE_ARRIVES_WITHIN_MS
    })
    .toBe(quietBefore + 1)
}

const startClaudeIn = (page: Page, ws: string, kind: TabKind): Promise<void> =>
  startSessionIn(page, ws, kind.backend === 'claude' ? {} : { method: 'Claude' })

const A_REMOTE_TAB_STARTS_AND_ASKS_WITHIN_MS = 60_000

const A_MESSAGE_ONLY_ESC_ENDS: Record<
  BackendId,
  { busyFirst?: string; words: string; lengthFile?: string }
> = {
  // CC§13
  claude: { busyFirst: '/hold', words: 'please check this' },
  // CODEX§25
  codex: { words: 'please hold and check this' },
  // AGY§10
  agy: { words: 'please check this', lengthFile: 'fake-agy-delay' }
}

async function liveTabOf(page: Page, row: Locator, sessionId: string): Promise<string> {
  await row.click()
  const live = async () =>
    (await page.evaluate(() => window.api.sessions.list())).find(
      (s) => s.sessionId === sessionId && s.alive
    )?.tabId
  await expect.poll(live, { timeout: 60_000 }).toBeTruthy()
  return (await live())!
}

test.describe(() => {
  test.describe.configure({ mode: 'parallel' })
  test.setTimeout(A_REMOTE_CASE_TAKES_MS)
  test.afterEach(({ env }) => killFakeRemote(env))

  for (const kind of EVERY_TAB_KIND_BUT_LOCAL_CLAUDE)
    test(`a ${kindName(kind)} session that messaged another session stays awake past the idle-sleep clock while waiting on it, is told to ask once that session stops via Esc, and is not held again when that session later works`, async ({
      env
    }) => {
      nudgesAfter(env)
      sleepsSoonFromAQuestion(env)
      kind.install(env)
      seedSettings(env, { hintsOff: true })
      const home = kind.remote ? machineHome(env) : env.home
      const { app, page } = await launchFor(kind, env)
      try {
        await waitBooted(page)
        const wsB = kind.remote ? 'ws-a' : 'ws-b'
        await startClaudeIn(page, wsB, kind)
        const rowB = wsRows(page, wsB).first()
        await expect(rowB).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        const tabB = (await rowB.getAttribute('data-tab-id'))!
        const sessionB = (await sessionAsMainSeesIt(page, tabB))!.sessionId

        await startClaudeIn(page, 'ws-b', kind)
        const tabC = (await wsRows(page, 'ws-b')
          .and(page.locator(`.ws-tab:not([data-tab-id="${tabB}"])`))
          .first()
          .getAttribute('data-tab-id'))!

        await typeInto(page, tabB, '/hold\r')
        await expect(rowByTab(page, tabB)).toHaveClass(/\bst-working\b/, { timeout: 30_000 })

        const tabA = kind.remote
          ? await startRemoteTab(page, env, kind.backend)
          : await startLocalTab(page, kind.backend)
        const sessionA = (await sessionAsMainSeesIt(page, tabA))!.sessionId

        await messagesAndWaitsOn(page, env, tabA, sessionA, sessionB)
        const beforeWait = timesNoted(env, sessionA, 'told to ask the owner')
        const beforeQuiet = timesNoted(
          env,
          sessionA,
          'not told: it-answered-a-nudge-without-asking'
        )
        const toldThereBefore = timesToldToAsk(kind.backend, home)
        await rowByTab(page, tabC).click()
        await expect(rowByTab(page, tabA)).not.toHaveClass(/\bactive\b/)
        await expect(rowByTab(page, tabB)).not.toHaveClass(/\bactive\b/)
        await expect(rowByTab(page, tabA)).toHaveClass(/\bst-idle\b/, { timeout: 30_000 })

        await page.waitForTimeout(TWO_SLEEP_CYCLES_MS)
        expect(savedAsleep(env, sessionA)).toBe(false)
        expect(timesNoted(env, sessionA, 'told to ask the owner')).toBe(beforeWait)

        await typeInto(page, tabB, '\x1b')
        await expect(rowByTab(page, tabB)).toHaveClass(/\bst-(waiting|idle)\b/, {
          timeout: 30_000
        })
        await rowByTab(page, tabB).click()
        await isToldOnceAndThenLeftAloneWithoutAsking(env, sessionA, beforeWait, beforeQuiet)
        expect(timesToldToAsk(kind.backend, home)).toBeGreaterThan(toldThereBefore)

        await typeInto(page, tabB, '/hold\r')
        await expect(rowByTab(page, tabB)).toHaveClass(/\bst-working\b/, { timeout: 30_000 })
        const liveTabA = await liveTabOf(
          page,
          wsRows(page, kind.remote ? REMOTE_WS_NAME : 'ws-a').first(),
          sessionA
        )
        const beforeSecond = timesNoted(env, sessionA, 'told to ask the owner')
        await doesATurnThatEndsAsUsual(page, liveTabA)
        await isToldOnceItEnds(env, sessionA, beforeSecond)
        await expect(rowByTab(page, tabB)).toHaveClass(/\bst-working\b/)
      } finally {
        await quitAndClose(app)
      }
    })

  for (const kind of EVERY_TAB_KIND_BUT_LOCAL_CLAUDE)
    test(`a session that messaged a ${kindName(kind)} session while it worked stops waiting once Esc cuts that session's turn short, and is not held again when that session later works`, async ({
      env
    }) => {
      nudgesAfter(env)
      kind.install(env)
      seedSettings(env, { hintsOff: true })
      const home = kind.remote ? machineHome(env) : env.home
      const busy = A_TURN_ONLY_ESC_ENDS[kind.backend]
      const length = busy.lengthFile && path.join(home, busy.lengthFile)
      const { app, page } = await launchFor(kind, env)
      try {
        await waitBooted(page)
        const wsA = kind.remote ? 'ws-a' : 'ws-b'
        await startClaudeIn(page, wsA, kind)
        const rowA = wsRows(page, wsA).first()
        await expect(rowA).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        const tabA = (await rowA.getAttribute('data-tab-id'))!
        const sessionA = (await sessionAsMainSeesIt(page, tabA))!.sessionId

        const tabB = kind.remote
          ? await startRemoteTab(page, env, kind.backend)
          : await startLocalTab(page, kind.backend)
        const sessionB = (await sessionAsMainSeesIt(page, tabB))!.sessionId
        const worksUntilEsc = async (): Promise<void> => {
          if (length) fs.writeFileSync(length, A_TURN_ONLY_ESC_ENDS_MS)
          await typeInto(page, tabB, busy.line + '\r')
          await expect.poll(() => statusOf(page, tabB), { timeout: 60_000 }).toBe('working')
        }

        const message = A_MESSAGE_ONLY_ESC_ENDS[kind.backend]
        if (message.busyFirst) {
          await typeInto(page, tabB, message.busyFirst + '\r')
          await expect.poll(() => statusOf(page, tabB), { timeout: 60_000 }).toBe('working')
        }
        if (message.lengthFile)
          fs.writeFileSync(path.join(home, message.lengthFile), A_TURN_ONLY_ESC_ENDS_MS)
        await messagesAndWaitsOn(page, env, tabA, sessionA, sessionB, message.words)
        expect(await statusOf(page, tabB)).toBe('working')
        const beforeEsc = timesNoted(env, sessionA, 'told to ask the owner')
        const beforeQuiet = timesNoted(
          env,
          sessionA,
          'not told: it-answered-a-nudge-without-asking'
        )

        await typeInto(page, tabB, '\x1b')
        await expect.poll(() => statusOf(page, tabB), { timeout: 60_000 }).not.toBe('working')
        await isToldOnceAndThenLeftAloneWithoutAsking(env, sessionA, beforeEsc, beforeQuiet)

        await expect.poll(() => statusOf(page, tabB), { timeout: 60_000 }).toBe('waiting')
        await worksUntilEsc()
        const beforeSecond = timesNoted(env, sessionA, 'told to ask the owner')
        await doesATurnThatEndsAsUsual(page, tabA)
        await isToldOnceItEnds(env, sessionA, beforeSecond)
        expect(await statusOf(page, tabB)).toBe('working')
      } finally {
        await quitAndClose(app)
      }
    })

  for (const kind of EVERY_TAB_KIND_BUT_LOCAL_CLAUDE)
    test(`a session that messaged a ${kindName(kind)} session while it asked is told to ask once that session sleeps, and is not held again after that session wakes and starts working`, async ({
      env
    }) => {
      nudgesAfter(env)
      sleepsSoonFromAQuestion(env)
      env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(A_REMOTE_TAB_STARTS_AND_ASKS_WITHIN_MS)
      kind.install(env)
      seedSettings(env, { hintsOff: true })
      const home = kind.remote ? machineHome(env) : env.home
      const wsB = kind.remote ? REMOTE_WS_NAME : 'ws-a'
      const wakesTo = A_TURN_ONLY_ESC_ENDS[kind.backend]
      const { app, page } = await launchFor(kind, env)
      try {
        await waitBooted(page)
        for (const where of new Set([env.home, home]))
          fs.writeFileSync(path.join(where, 'fake-claude-resume-runs-no-turn'), '')
        const wsA = kind.remote ? 'ws-a' : 'ws-b'
        await startClaudeIn(page, wsA, kind)
        const rowA = wsRows(page, wsA).first()
        await expect(rowA).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        const tabA = (await rowA.getAttribute('data-tab-id'))!
        const sessionA = (await sessionAsMainSeesIt(page, tabA))!.sessionId

        const tabB = kind.remote
          ? await startRemoteTab(page, env, kind.backend)
          : await startLocalTab(page, kind.backend)
        const { sessionId: sessionB } = await asksItsOwnQuestion(page, tabB, kind.backend)

        await messagesAndWaitsOn(page, env, tabA, sessionA, sessionB)
        const beforeWait = timesNoted(env, sessionA, 'told to ask the owner')
        const beforeQuiet = timesNoted(
          env,
          sessionA,
          'not told: it-answered-a-nudge-without-asking'
        )
        await page.waitForTimeout(LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS)
        expect(savedAsleep(env, sessionB)).toBe(false)
        expect(timesNoted(env, sessionA, 'told to ask the owner')).toBe(beforeWait)

        await rowA.click()
        await expect(rowByTab(page, tabB)).not.toHaveClass(/\bactive\b/)
        await expect.poll(() => savedAsleep(env, sessionB), { timeout: 90_000 }).toBe(true)
        await isToldOnceAndThenLeftAloneWithoutAsking(env, sessionA, beforeWait, beforeQuiet)

        const length = wakesTo.lengthFile && path.join(home, wakesTo.lengthFile)
        if (length) fs.writeFileSync(length, A_TURN_ONLY_ESC_ENDS_MS)
        const asksFile = path.join(home, `fake-${kind.backend}-asks-when-koloft-speaks`)
        fs.writeFileSync(asksFile, wakesTo.line)
        const askedAgainBefore = timesToldToAskAgain(kind.backend, home)
        ownerIsAtTheMac(env)
        await rowByTab(page, tabB).click()
        await expect
          .poll(() => timesToldToAskAgain(kind.backend, home), { timeout: 60_000 })
          .toBeGreaterThan(askedAgainBefore)
        const wokenRowB = wsRows(page, wsB).first()
        await expect(wokenRowB).toHaveClass(/\bst-working\b/, { timeout: 60_000 })

        const liveTabA = await liveTabOf(page, rowA, sessionA)
        const beforeSecond = timesNoted(env, sessionA, 'told to ask the owner')
        await doesATurnThatEndsAsUsual(page, liveTabA)
        await isToldOnceItEnds(env, sessionA, beforeSecond)
        await expect(wokenRowB).toHaveClass(/\bst-working\b/)
      } finally {
        await quitAndClose(app)
      }
    })
})
