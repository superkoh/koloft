import fs from 'fs'
import path from 'path'
import type { Page } from '@playwright/test'
import { agentManifest } from '../../src/core/agent/registry'
import { nudgeWords } from '../../src/plugins/sessions/main/stoppedNudge'
import { SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import type { BackendId } from '../../src/shared/types'
import {
  test,
  expect,
  launchApp,
  osOutlets,
  ownerWatchesTheWindow,
  pendingAttention,
  quitAndClose
} from './helpers/app'
import { installAgentFor, type E2EEnv } from './helpers/env'
import {
  agyConversationOnceFirstTurnEnded,
  centerTerm,
  newSessionInWith,
  runIn,
  startSessionIn,
  terminalText,
  waitBooted,
  wsRows,
  type AgentName
} from './helpers/p1'
import { agyReady, killFakeRemote, launchWithRemote, machineHome } from './helpers/remote'
import { installOnTheMachine, startRemoteTab } from './helpers/remoteTab'

const LEFT_ALONE_FOR_MS = 3_000
const LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS = 5 * LEFT_ALONE_FOR_MS
const A_NUDGE_ARRIVES_WITHIN_MS = 60_000
const A_LOCAL_CASE_TAKES_MS = 150_000
const A_REMOTE_CASE_TAKES_MS = 240_000
const A_SHORT_TURN_MS = '500'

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

const toldToAskUpToItsFirstQuote = (backend: BackendId): string =>
  nudgeWords({ ask: 'the-owner' }, agentManifest(backend).questionToolName).split(
    A_QUOTE_IS_ESCAPED_IN_WHAT_AN_AGENT_LOGS
  )[0]

function timesToldToAsk(backend: BackendId, home: string): number {
  const file = path.join(home, WHAT_EACH_AGENT_WAS_TOLD[backend])
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  return text.split(toldToAskUpToItsFirstQuote(backend)).length - 1
}

function nudgesAfter(env: E2EEnv, ms = LEFT_ALONE_FOR_MS): void {
  env.launchEnv.KOLOFT_NUDGE_AFTER_MS = String(ms)
}

const typeInto = (page: Page, tabId: string, keys: string): Promise<void> =>
  page.evaluate(([id, k]) => window.api.terminal.write(id, k), [tabId, keys])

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

async function toldOnceAndNotAgain(told: () => number): Promise<void> {
  await expect.poll(told, { timeout: A_NUDGE_ARRIVES_WITHIN_MS }).toBeGreaterThan(0)
  await new Promise((r) => setTimeout(r, LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS))
  const afterTheNudgedTurn = told()
  await new Promise((r) => setTimeout(r, LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS))
  expect(told()).toBe(afterTheNudgedTurn)
}

const doesATurnThatEndsAsUsual = (page: Page, tabId: string): Promise<void> =>
  typeInto(page, tabId, 'say hello\r')

test.describe(() => {
  test.setTimeout(A_LOCAL_CASE_TAKES_MS)

  for (const backend of SESSION_BACKENDS)
    test(`a ${backend} session that finished a turn and is left alone is told to ask the owner with its own question tool; the turn in which it only answers that with words brings no second nudge`, async ({
      env
    }) => {
      nudgesAfter(env)
      if (backend !== 'claude') installAgentFor(env, AGENT_NAME[backend], env.workspaces.a)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const tabId = await startLocalTab(page, backend)
        await doesATurnThatEndsAsUsual(page, tabId)
        await toldOnceAndNotAgain(() => timesToldToAsk(backend, env.home))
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

  test('a session the owner is looking at is not told, and is told once they have been away from it for the quiet time', async ({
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
      await expect(wsRows(page, 'ws-a').first()).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      await new Promise((r) =>
        setTimeout(r, LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS)
      )
      expect(timesToldToAsk('claude', env.home)).toBe(0)
      fs.writeFileSync(env.launchEnv.KOLOFT_TEST_PRESENCE_FILE!, 'idle')
      await expect
        .poll(() => timesToldToAsk('claude', env.home), { timeout: A_NUDGE_ARRIVES_WITHIN_MS })
        .toBe(1)
    } finally {
      await quitAndClose(app)
    }
  })

  const CUT_SHORT: Record<
    BackendId,
    { how: string; lengthFile: string; line: string; endKey?: string; ended: string }[]
  > = {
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
        lengthFile: 'fake-claude-busy-ms',
        line: '/hold',
        endKey: '\x1b',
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
      }
    ],
    // AGY§22
    agy: [
      {
        how: 'a model error ends',
        lengthFile: 'fake-agy-busy-ms',
        line: '/fail',
        ended: 'agent executor error'
      }
    ]
  }

  for (const backend of SESSION_BACKENDS)
    for (const cut of CUT_SHORT[backend])
      test(`a ${backend} session whose turn ${cut.how} is not told to ask, and is told again after its next turn ends as usual`, async ({
        env
      }) => {
        nudgesAfter(env)
        if (backend !== 'claude') installAgentFor(env, AGENT_NAME[backend], env.workspaces.a)
        const app = await launchApp(env)
        try {
          const page = await app.firstWindow()
          await waitBooted(page)
          const tabId = await startLocalTab(page, backend)
          const row = wsRows(page, 'ws-a').first()
          const told = (): number => timesToldToAsk(backend, env.home)
          fs.writeFileSync(path.join(env.home, cut.lengthFile), A_SHORT_TURN_MS)

          await typeInto(page, tabId, `${cut.line}\r`)
          if (cut.endKey) {
            await expect(row).toHaveClass(/\bst-working\b/, { timeout: 30_000 })
            await typeInto(page, tabId, cut.endKey)
          }
          const shown = async (): Promise<string> =>
            `${await terminalText(page, tabId)}\n${(await page.locator('.toast').allTextContents()).join('\n')}`
          await expect.poll(shown, { timeout: 60_000 }).toContain(cut.ended)
          await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
          const whenItWasCutShort = told()
          await new Promise((r) =>
            setTimeout(r, LONG_ENOUGH_FOR_A_NUDGED_TURN_AND_THREE_MORE_NUDGES_MS)
          )
          expect(told()).toBe(whenItWasCutShort)

          await typeInto(page, tabId, 'carry on\r')
          await expect
            .poll(told, { timeout: A_NUDGE_ARRIVES_WITHIN_MS })
            .toBeGreaterThan(whenItWasCutShort)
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
    test(`a ${backend} session on another machine that finished a turn and is left alone is told there to ask the owner with its own question tool, and not a second time after it only answers with words`, async ({
      env
    }) => {
      nudgesAfter(env)
      installOnTheMachine(env, backend)
      const { app, page } = await launchWithRemote(env)
      try {
        const tabId = await startRemoteTab(page, env, backend)
        await doesATurnThatEndsAsUsual(page, tabId)
        await toldOnceAndNotAgain(() => timesToldToAsk(backend, machineHome(env)))
      } finally {
        await quitAndClose(app)
      }
    })
})
