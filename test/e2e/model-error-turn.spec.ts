import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import { MODEL_AT_CAPACITY, type AttentionEvent } from '../../src/shared/types'
import {
  test,
  expect,
  expectNoToastAtAnyMomentOfAWindow,
  launchApp,
  osOutlets,
  pendingAttention,
  quitAndClose
} from './helpers/app'
import {
  codexCalls,
  codexRows,
  fakeCodexLog,
  startCodex,
  type CodexWireLine
} from './helpers/codex'
import {
  agySessionCalls,
  asLiteralRegex,
  installAgy,
  installCodex,
  seedSettings,
  trustInAgy,
  type E2EEnv
} from './helpers/env'
import {
  agyConversationOnceFirstTurnEnded,
  centerTerm,
  newSessionInWith,
  processAlive,
  runIn,
  setNextSessionTitle,
  startSessionIn,
  terminalText,
  waitBooted,
  waitForCalls,
  wsRows
} from './helpers/p1'
import {
  addRemoteWorkspace,
  agyReady,
  boundRemoteSession,
  codexServerAlive,
  installCodexOnFakeRemote,
  installFakeRemote,
  installRemoteAgy,
  itsFirstTurnHasEndedOnItsRow,
  killFakeRemote,
  killLines,
  liveTmuxSessions,
  machineCodexLog,
  machineHome,
  REMOTE_WS_NAME,
  tmuxName
} from './helpers/remote'
import { EVERY_TAB_KIND_BUT_LOCAL_CLAUDE, kindName, type TabKind } from './helpers/remoteTab'
import { FAILING_TURN, holdTheFailingTurn } from './helpers/failingTurn'
import type { BackendId } from '../../src/shared/types'

const CODEX_RETRIES_BEFORE_IT_FAILS = 2
const A_RETRIED_TURN_OUTLASTS_A_NO_TOAST_WINDOW_AFTER_EACH_RETRY_MS = 12_000
const A_LOCAL_TURN_SHOWS_WORKING_BEFORE_IT_ENDS_MS = 3_000
const A_TURN_OUTLASTS_A_REMOTE_ROW_PULL_MS = 12_000
const A_BUSY_MODEL_TURN_SHOWS_ITS_LINE_BEFORE_IT_ANSWERS_MS = 12_000
const A_BUSY_MODEL_TURN_OUTLASTS_A_REMOTE_ROW_PULL_MS = 30_000
const A_REMOTE_CASE_STARTS_ITS_TAB_AND_HOLDS_ITS_TURNS_WITHIN_MS = 240_000
const A_LOCAL_CASE_STARTS_THREE_TABS_AND_WAITS_OUT_A_SLEEP_WITHIN_MS = 120_000
const A_FAILING_TURN_OUTLASTS_TWO_LOCAL_STARTS_MS = 15_000
const A_REMOTE_FAILING_TURN_OUTLASTS_A_ROW_PULL_AND_TWO_LOCAL_STARTS_MS = 30_000
const AGY_EXECUTOR_ERROR = 'agent executor error'
const WAITING_TO_IDLE_MS = 1_000
const IDLE_TO_SLEEP_MS = 3_000
const PAST_SLEEP_WINDOW_MS = 4_500
const PAST_A_REMOTE_SLEEP_WINDOW_MS = 15_000

test.afterEach(({ env }) => killFakeRemote(env))

function agentHome(env: E2EEnv, remote: boolean): string {
  return remote ? machineHome(env) : env.home
}

function retriedStreamDrops(env: E2EEnv, remote: boolean): number {
  const wire = remote
    ? machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')
    : fakeCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')
  return wire.filter(({ direction, frame }) => {
    const f = frame as { method?: string; params?: { willRetry?: boolean } }
    return direction === 'server' && f.method === 'error' && f.params?.willRetry === true
  }).length
}

async function attentionOf(page: Page, tabId: string): Promise<AttentionEvent | undefined> {
  return (await pendingAttention(page)).find((e) => e.tabId === tabId)
}

async function expectFailedRow(
  page: Page,
  row: Locator,
  tabId: string,
  reasonPart: string,
  timeout: number
): Promise<void> {
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout })
  await expect(row).toHaveClass(/\bfailed\b/, { timeout })
  await expect(row.locator('.ws-tab-act')).toContainText('turn failed:', { timeout })
  await expect(row.locator('.ws-tab-act')).toContainText(reasonPart, { timeout })
  await expect
    .poll(() => attentionOf(page, tabId), { timeout })
    .toMatchObject({ tabId, kind: 'turn-failed', error: expect.stringContaining(reasonPart) })
}

async function startClaudeTab(page: Page, env: E2EEnv, remote: boolean): Promise<Locator> {
  if (remote) {
    await addRemoteWorkspace(page, env)
    await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
    const row = wsRows(page, REMOTE_WS_NAME).first()
    await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
    return row
  }
  await startSessionIn(page, 'ws-a')
  const row = wsRows(page, 'ws-a').first()
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 25_000 })
  return row
}

for (const remote of [false, true]) {
  const where = remote ? 'remote ' : ''
  const timeout = remote ? 60_000 : 15_000

  // CC§34
  test(`a ${where}Claude turn that hits a rate limit marks the row turn-failed with its error reason, and the next turn clears it`, async ({
    env
  }) => {
    if (remote) test.setTimeout(A_REMOTE_CASE_STARTS_ITS_TAB_AND_HOLDS_ITS_TURNS_WITHIN_MS)
    if (remote) installFakeRemote(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const row = await startClaudeTab(page, env, remote)
      const tabId = (await row.getAttribute('data-tab-id'))!
      const held = String(
        remote ? A_TURN_OUTLASTS_A_REMOTE_ROW_PULL_MS : A_LOCAL_TURN_SHOWS_WORKING_BEFORE_IT_ENDS_MS
      )
      fs.writeFileSync(path.join(agentHome(env, remote), 'fake-claude-busy-ms'), held)

      await runIn(page, centerTerm(page), '/rate-limited')
      await expect(row).toHaveClass(/\bst-working\b/, { timeout })
      await expect.poll(() => attentionOf(page, tabId)).toBeUndefined()
      await expect
        .poll(() => terminalText(page, tabId), { timeout })
        .toContain(FAILING_TURN.claude.reason)
      await expectFailedRow(page, row, tabId, FAILING_TURN.claude.reason, timeout)

      await runIn(page, centerTerm(page), '/busy')
      await expect(row).toHaveClass(/\bst-working\b/, { timeout })
      await expect(row).not.toHaveClass(/\bfailed\b/, { timeout })
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 2 * timeout })
      await expect(row).not.toHaveClass(/\bfailed\b/)
    } finally {
      await quitAndClose(app)
    }
  })
}

async function startCodexTab(page: Page, env: E2EEnv, remote: boolean): Promise<Locator> {
  if (!remote) {
    await startCodex(page, env)
    return codexRows(page).first()
  }
  await addRemoteWorkspace(page, env)
  await newSessionInWith(page, REMOTE_WS_NAME, 'Codex')
  const row = wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'Codex fixture session' })
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
  return row
}

for (const remote of [false, true]) {
  const where = remote ? 'remote ' : ''
  const timeout = remote ? 60_000 : 15_000

  // CODEX§39
  test(`a ${where}Codex turn whose reply stream drops stays working while Codex retries, with no toast; once the retries run out it marks the row turn-failed with its error reason, and the next turn clears it`, async ({
    env
  }) => {
    if (remote) test.setTimeout(A_REMOTE_CASE_STARTS_ITS_TAB_AND_HOLDS_ITS_TURNS_WITHIN_MS)
    if (remote) {
      installFakeRemote(env)
      installCodexOnFakeRemote(env)
    } else installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const row = await startCodexTab(page, env, remote)
      const tabId = (await row.getAttribute('data-tab-id'))!
      fs.writeFileSync(
        path.join(agentHome(env, remote), 'fake-codex-busy-ms'),
        String(A_RETRIED_TURN_OUTLASTS_A_NO_TOAST_WINDOW_AFTER_EACH_RETRY_MS)
      )

      await runIn(page, centerTerm(page), '/stream-drops')
      await expect(row).toHaveClass(/\bst-working\b/, { timeout })
      await expect.poll(() => attentionOf(page, tabId)).toBeUndefined()
      for (let retry = 1; retry <= CODEX_RETRIES_BEFORE_IT_FAILS; retry++) {
        await expect
          .poll(() => retriedStreamDrops(env, remote), { timeout })
          .toBeGreaterThanOrEqual(retry)
        await expectNoToastAtAnyMomentOfAWindow(page)
        await expect(row).toHaveClass(/\bst-working\b/)
        await expect(
          row.getByRole('button', { name: 'Status unavailable', exact: true })
        ).toHaveCount(0)
      }

      await expect(page.locator('.toast', { hasText: FAILING_TURN.codex.reason })).toBeVisible({
        timeout
      })
      await expectFailedRow(page, row, tabId, FAILING_TURN.codex.reason, timeout)

      await runIn(page, centerTerm(page), '/busy')
      await expect(row).toHaveClass(/\bst-working\b/, { timeout })
      await expect(row).not.toHaveClass(/\bfailed\b/, { timeout })
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 2 * timeout })
      await expect(row).not.toHaveClass(/\bfailed\b/)
    } finally {
      await quitAndClose(app)
    }
  })
}

const KINDS_THAT_SAY_THE_MODEL_IS_BUSY = EVERY_TAB_KIND_BUT_LOCAL_CLAUDE.filter(
  ({ backend }) => backend !== 'claude'
)

for (const kind of KINDS_THAT_SAY_THE_MODEL_IS_BUSY) {
  const { backend, remote } = kind
  const timeout = remote ? 60_000 : 15_000

  // CODEX§45 AGY§22
  test(`a ${kindName(kind)} turn waiting on a model at capacity says so on its row and in a toast, and the row line goes once the turn answers`, async ({
    env
  }) => {
    if (remote) test.setTimeout(A_REMOTE_CASE_STARTS_ITS_TAB_AND_HOLDS_ITS_TURNS_WITHIN_MS)
    if (remote) installFakeRemote(env)
    kind.install(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const row = await (backend === 'agy' ? startAgyTab : startCodexTab)(page, env, remote)
      fs.writeFileSync(
        path.join(agentHome(env, remote), `fake-${backend}-busy-ms`),
        String(
          remote
            ? A_BUSY_MODEL_TURN_OUTLASTS_A_REMOTE_ROW_PULL_MS
            : A_BUSY_MODEL_TURN_SHOWS_ITS_LINE_BEFORE_IT_ANSWERS_MS
        )
      )

      await runIn(page, centerTerm(page), '/model-busy')
      await expect(page.locator('.toast', { hasText: MODEL_AT_CAPACITY })).toBeVisible({
        timeout
      })
      await expect(row.locator('.ws-tab-act')).toHaveText(MODEL_AT_CAPACITY, { timeout })
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 2 * timeout })
      await expect(row.locator('.ws-tab-act', { hasText: MODEL_AT_CAPACITY })).toHaveCount(0)
      await expect(row).not.toHaveClass(/\bfailed\b/)
    } finally {
      await quitAndClose(app)
    }
  })
}

async function startAgyTab(page: Page, env: E2EEnv, remote: boolean): Promise<Locator> {
  if (remote) await addRemoteWorkspace(page, env)
  await newSessionInWith(page, remote ? REMOTE_WS_NAME : 'ws-a', 'Antigravity')
  await agyReady(page)
  await runIn(page, centerTerm(page), 'first words')
  let tabId: string
  if (remote) {
    tabId = (await boundRemoteSession(page, 'agy')).tabId
    await itsFirstTurnHasEndedOnItsRow(page, tabId)
  } else tabId = (await agyConversationOnceFirstTurnEnded(page)).tabId
  const row = page.locator(`.ws .ws-tab[data-tab-id="${tabId}"]`)
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
  return row
}

for (const remote of [false, true]) {
  const timeout = remote ? 60_000 : 15_000

  // AGY§22
  test(`${remote ? 'a remote' : 'an'} Antigravity turn that a model server error ends marks the row turn-failed with its error reason, and the next turn clears it`, async ({
    env
  }) => {
    if (remote) test.setTimeout(A_REMOTE_CASE_STARTS_ITS_TAB_AND_HOLDS_ITS_TURNS_WITHIN_MS)
    if (remote) installFakeRemote(env)
    installAgy(env)
    if (remote) installRemoteAgy(env)
    else trustInAgy(env, env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const row = await startAgyTab(page, env, remote)
      const tabId = (await row.getAttribute('data-tab-id'))!
      const held = String(
        remote ? A_TURN_OUTLASTS_A_REMOTE_ROW_PULL_MS : A_LOCAL_TURN_SHOWS_WORKING_BEFORE_IT_ENDS_MS
      )
      fs.writeFileSync(path.join(agentHome(env, remote), 'fake-agy-delay'), held)
      fs.writeFileSync(path.join(agentHome(env, remote), 'fake-agy-busy-ms'), held)

      await runIn(page, centerTerm(page), '/speak-then-fail')
      await expect(row).toHaveClass(/\bst-working\b/, { timeout })
      await expect.poll(() => attentionOf(page, tabId)).toBeUndefined()
      await expect.poll(() => terminalText(page, tabId), { timeout }).toContain(AGY_EXECUTOR_ERROR)
      await expectFailedRow(page, row, tabId, FAILING_TURN.agy.reason, timeout)

      await runIn(page, centerTerm(page), '/busy')
      await expect(row).toHaveClass(/\bst-working\b/, { timeout })
      await expect(row).not.toHaveClass(/\bfailed\b/, { timeout })
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 2 * timeout })
      await expect(row).not.toHaveClass(/\bfailed\b/)
    } finally {
      await quitAndClose(app)
    }
  })
}

const tabIdOf = async (row: Locator): Promise<string> => (await row.getAttribute('data-tab-id'))!

function remoteTabAwake(env: E2EEnv, sessionId: string): () => boolean {
  return () =>
    killLines(env, sessionId).length === 0 && liveTmuxSessions(env).includes(tmuxName(sessionId))
}

const FAILING_TURN_OF: Record<
  BackendId,
  (typeof FAILING_TURN)[BackendId] & {
    start: (
      page: Page,
      env: E2EEnv,
      remote: boolean
    ) => Promise<{ tabId: string; awake: () => boolean }>
  }
> = {
  claude: {
    ...FAILING_TURN.claude,
    start: async (page, env, remote) => {
      if (!remote) setNextSessionTitle(env, 'Failed A')
      const tabId = await tabIdOf(await startClaudeTab(page, env, remote))
      const [call] = await waitForCalls(env, 1)
      return {
        tabId,
        awake: remote ? remoteTabAwake(env, call.sessionId) : () => processAlive(call.pid)
      }
    }
  },
  codex: {
    ...FAILING_TURN.codex,
    start: async (page, env, remote) => {
      const tabId = await tabIdOf(await startCodexTab(page, env, remote))
      if (remote) return { tabId, awake: () => codexServerAlive(env, tabId) }
      const [call] = codexCalls(env)
      return { tabId, awake: () => processAlive(call.pid) }
    }
  },
  agy: {
    ...FAILING_TURN.agy,
    start: async (page, env, remote) => {
      const tabId = await tabIdOf(await startAgyTab(page, env, remote))
      if (remote)
        return { tabId, awake: remoteTabAwake(env, (await boundRemoteSession(page, 'agy')).id) }
      const [call] = agySessionCalls(env)
      return { tabId, awake: () => processAlive(call.pid) }
    }
  }
}

const EVERY_TAB_KIND: TabKind[] = [
  { backend: 'claude', remote: false, install: () => {} },
  ...EVERY_TAB_KIND_BUT_LOCAL_CLAUDE
]

for (const kind of EVERY_TAB_KIND) {
  const failing = FAILING_TURN_OF[kind.backend]
  const timeout = kind.remote ? 60_000 : 25_000

  test(`a background ${kindName(kind)} session whose turn stops on an error notifies with the failure reason, stays awake while an ordinary idle tab sleeps, and creates no Inbox card`, async ({
    env
  }) => {
    test.setTimeout(
      kind.remote
        ? A_REMOTE_CASE_STARTS_ITS_TAB_AND_HOLDS_ITS_TURNS_WITHIN_MS
        : A_LOCAL_CASE_STARTS_THREE_TABS_AND_WAITS_OUT_A_SLEEP_WITHIN_MS
    )
    env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
    env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
    if (kind.remote) installFakeRemote(env)
    kind.install(env)
    seedSettings(env, { hintsOff: true, notifyTurnDone: false })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)

      const failed = await failing.start(page, env, kind.remote)
      const failedRow = page.locator(`.ws .ws-tab[data-tab-id="${failed.tabId}"]`)
      const held = kind.remote
        ? A_REMOTE_FAILING_TURN_OUTLASTS_A_ROW_PULL_AND_TWO_LOCAL_STARTS_MS
        : A_FAILING_TURN_OUTLASTS_TWO_LOCAL_STARTS_MS
      holdTheFailingTurn(kind.backend, agentHome(env, kind.remote), held)
      await runIn(page, centerTerm(page), failing.line)
      await expect(failedRow).toHaveClass(/\bst-working\b/, { timeout })

      const claude = kind.backend === 'claude' ? {} : { method: 'Claude' as const }
      const claudeLaunchesBefore = (await waitForCalls(env, 0)).length
      await startSessionIn(page, 'ws-b', claude)
      const idle = (await waitForCalls(env, claudeLaunchesBefore + 1))[claudeLaunchesBefore]
      await startSessionIn(page, 'ws-a', claude)
      expect(await attentionOf(page, failed.tabId)).toBeUndefined()

      await expectFailedRow(page, failedRow, failed.tabId, failing.reason, timeout)
      await expect(failedRow.locator('.ws-tab-unread.just-done')).toHaveCount(1)
      await expect
        .poll(async () => (await osOutlets(app)).notifications, { timeout: 15_000 })
        .toContainEqual({
          title: (await failedRow.locator('.ws-tab-title').textContent())!,
          body: expect.stringMatching(
            new RegExp(`turn failed: .*${asLiteralRegex(failing.reason)}`)
          )
        })

      await expect.poll(() => processAlive(idle.pid), { timeout: 30_000 }).toBe(false)
      await page.waitForTimeout(kind.remote ? PAST_A_REMOTE_SLEEP_WINDOW_MS : PAST_SLEEP_WINDOW_MS)
      expect(failed.awake()).toBe(true)
      await expect(failedRow).toHaveClass(/\bfailed\b/)

      await page.locator('.ibx-entry').click()
      await expect(page.locator('.inbox-page')).toBeVisible()
      await expect(page.locator('.inbox-page .ibx-item')).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })
}
