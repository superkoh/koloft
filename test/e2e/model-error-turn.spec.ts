import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import {
  test,
  expect,
  expectNoToastAtAnyMomentOfAWindow,
  launchApp,
  pendingAttention,
  quitAndClose
} from './helpers/app'
import { codexRows, fakeCodexLog, startCodex, type CodexWireLine } from './helpers/codex'
import { installAgy, installCodex, trustInAgy, type E2EEnv } from './helpers/env'
import {
  agyConversationOnceFirstTurnEnded,
  centerTerm,
  newSessionInWith,
  runIn,
  terminalText,
  waitBooted,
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
const CODEX_STREAM_CUT =
  'stream disconnected before completion: Transport error: network error: error decoding response body'
const AGY_EXECUTOR_ERROR = 'agent executor error'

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

async function attentionOn(page: Page, tabId: string): Promise<boolean> {
  return (await pendingAttention(page)).some((e) => e.tabId === tabId)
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
  test(`a ${where}Codex turn whose reply stream drops stays working while Codex retries, with no toast; once the retries run out it tells the error, takes the row to waiting with its attention mark, and the next turn works as usual`, async ({
    env
  }) => {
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
      await expect.poll(() => attentionOn(page, tabId)).toBe(false)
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
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout })
      await expect.poll(() => attentionOn(page, tabId), { timeout }).toBe(true)

      await runIn(page, centerTerm(page), '/busy')
      await expect(row).toHaveClass(/\bst-working\b/, { timeout })
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 2 * timeout })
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
  test(`${remote ? 'a remote' : 'an'} Antigravity turn that a model server error ends takes its row from working to waiting with its attention mark, and the next turn works as usual`, async ({
    env
  }) => {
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

      await runIn(page, centerTerm(page), '/fail')
      await expect(row).toHaveClass(/\bst-working\b/, { timeout })
      await expect.poll(() => attentionOn(page, tabId)).toBe(false)
      await expect.poll(() => terminalText(page, tabId), { timeout }).toContain(AGY_EXECUTOR_ERROR)
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout })
      await expect.poll(() => attentionOn(page, tabId), { timeout }).toBe(true)

      await runIn(page, centerTerm(page), '/busy')
      await expect(row).toHaveClass(/\bst-working\b/, { timeout })
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 2 * timeout })
    } finally {
      await quitAndClose(app)
    }
  })
}
