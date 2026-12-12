import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import type { AttentionEvent } from '../../src/shared/types'
import {
  test,
  expect,
  expectNoToastAtAnyMomentOfAWindow,
  launchApp,
  osOutlets,
  pendingAttention,
  quitAndClose
} from './helpers/app'
import { codexRows, fakeCodexLog, startCodex, type CodexWireLine } from './helpers/codex'
import { installAgy, installCodex, seedSettings, trustInAgy, type E2EEnv } from './helpers/env'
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
  installCodexOnFakeRemote,
  installFakeRemote,
  installRemoteAgy,
  itsFirstTurnHasEndedOnItsRow,
  killFakeRemote,
  machineCodexLog,
  machineHome,
  REMOTE_WS_NAME
} from './helpers/remote'

const CODEX_RETRIES_BEFORE_IT_FAILS = 2
const A_RETRIED_TURN_OUTLASTS_A_NO_TOAST_WINDOW_AFTER_EACH_RETRY_MS = 12_000
const A_LOCAL_TURN_SHOWS_WORKING_BEFORE_IT_ENDS_MS = 3_000
const A_TURN_OUTLASTS_A_REMOTE_ROW_PULL_MS = 12_000
const A_REMOTE_CASE_STARTS_ITS_TAB_AND_HOLDS_ITS_TURNS_WITHIN_MS = 240_000
const CLAUDE_RATE_LIMITED = 'API Error: Request rejected (429)'
const CODEX_STREAM_CUT =
  'stream disconnected before completion: Transport error: network error: error decoding response body'
const AGY_EXECUTOR_ERROR = 'agent executor error'
const WAITING_TO_IDLE_MS = 1_000
const IDLE_TO_SLEEP_MS = 3_000
const PAST_SLEEP_WINDOW_MS = 4_500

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
      await expect.poll(() => terminalText(page, tabId), { timeout }).toContain(CLAUDE_RATE_LIMITED)
      await expectFailedRow(page, row, tabId, CLAUDE_RATE_LIMITED, timeout)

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

      await expect(page.locator('.toast', { hasText: CODEX_STREAM_CUT })).toBeVisible({ timeout })
      await expectFailedRow(page, row, tabId, CODEX_STREAM_CUT, timeout)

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
      await expectFailedRow(page, row, tabId, 'Error 500', timeout)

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

test('a background session whose turn stops on an error notifies with the failure reason, stays awake while an ordinary idle tab sleeps, and creates no Inbox card', async ({
  env
}) => {
  test.setTimeout(120_000)
  env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
  env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
  seedSettings(env, { hintsOff: true, notifyTurnDone: false })
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    const row = (title: string): Locator => page.locator('.ws .ws-tab', { hasText: title })

    setNextSessionTitle(env, 'Failed A')
    await startSessionIn(page, 'ws-a')
    const [failedCall] = await waitForCalls(env, 1)
    const failedTabId = (await row('Failed A').getAttribute('data-tab-id'))!

    setNextSessionTitle(env, 'Idle B')
    await startSessionIn(page, 'ws-b')
    const [, idleCall] = await waitForCalls(env, 2)

    setNextSessionTitle(env, 'Active C')
    await startSessionIn(page, 'ws-a')
    await waitForCalls(env, 3)

    fs.writeFileSync(path.join(env.home, 'fake-claude-busy-ms'), '1000')
    await page.evaluate((id) => window.api.terminal.write(id, '/rate-limited\r'), failedTabId)
    await expectFailedRow(page, row('Failed A'), failedTabId, CLAUDE_RATE_LIMITED, 25_000)
    await expect(row('Failed A').locator('.ws-tab-unread.just-done')).toHaveCount(1)

    await expect
      .poll(async () => (await osOutlets(app)).notifications, { timeout: 15_000 })
      .toContainEqual({
        title: 'Failed A',
        body: expect.stringContaining(`turn failed: ${CLAUDE_RATE_LIMITED}`)
      })

    await expect.poll(() => processAlive(idleCall.pid), { timeout: 30_000 }).toBe(false)
    await page.waitForTimeout(PAST_SLEEP_WINDOW_MS)
    expect(processAlive(failedCall.pid)).toBe(true)
    expect(await terminalText(page, failedTabId)).toContain(CLAUDE_RATE_LIMITED)

    await page.locator('.ibx-entry').click()
    await expect(page.locator('.inbox-page')).toBeVisible()
    await expect(page.locator('.inbox-page .ibx-item')).toHaveCount(0)
  } finally {
    await quitAndClose(app)
  }
})
