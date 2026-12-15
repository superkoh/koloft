import type { Page } from '@playwright/test'
import { SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import type { BackendId } from '../../src/shared/types'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { installAgentFor } from './helpers/env'
import {
  agyConversationOnceFirstTurnEnded,
  centerTerm,
  newSessionInWith,
  runIn,
  startSessionIn,
  waitBooted,
  wsRows
} from './helpers/p1'
import { REMOTE_WS_NAME, agyReady, killFakeRemote, launchWithRemote } from './helpers/remote'
import { installOnTheMachine, koloftInSession, startRemoteTab } from './helpers/remoteTab'

const A_CARD_SHOWS_WITHIN_MS = 30_000
const A_LOCAL_AGENT_CASE_TAKES_MS = 150_000
const A_REMOTE_AGENT_CASE_TAKES_MS = 240_000

async function startLocalTab(
  page: Page,
  agent: 'Claude' | 'Codex' | 'Antigravity'
): Promise<string> {
  if (agent === 'Claude') {
    await startSessionIn(page, 'ws-a')
    const row = wsRows(page, 'ws-a').first()
    await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
    return (await row.getAttribute('data-tab-id'))!
  }
  const row = wsRows(page, 'ws-a').first()
  await newSessionInWith(page, 'ws-a', agent)
  if (agent === 'Antigravity') {
    await agyReady(page)
    await runIn(page, centerTerm(page), 'warm up')
    await agyConversationOnceFirstTurnEnded(page)
  }
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
  return (await row.getAttribute('data-tab-id'))!
}

const CARD_V1 = JSON.stringify({
  title: 'Pull request 8 is ready to merge',
  level: 'high',
  actions: [
    {
      id: 'merge',
      label: 'Merge it',
      style: 'main',
      run: { type: 'new-session', name: 'Merge PR 8', task: 'Merge pull request 8.' }
    }
  ]
})

const CARD_V2 = JSON.stringify({
  title: 'Pull request 8 updated',
  level: 'normal'
})

function inboxCard(page: Page, title: string) {
  return page.locator('.inbox-page .ibx-item', {
    has: page.locator('.ibx-what', { hasText: title })
  })
}

async function exerciseInboxCommands(page: Page, tabId: string, wsName: string): Promise<void> {
  expect(await koloftInSession(page, tabId, `inbox post pr-8 -- '${CARD_V1}'`)).toBe('0')
  expect(await koloftInSession(page, tabId, `inbox post pr-9 -- '${CARD_V2}'`)).toBe('0')
  expect(await koloftInSession(page, tabId, `inbox list needs-you`)).toBe('0')
  expect(await koloftInSession(page, tabId, `inbox move pr-8 in-progress`)).not.toBe('0')

  await page.locator('.ibx-entry').click()
  const pr8 = inboxCard(page, 'Pull request 8 is ready to merge')
  await expect(pr8.locator('.ibx-lvp')).toHaveText('High', { timeout: A_CARD_SHOWS_WITHIN_MS })

  const rowsBefore = await wsRows(page, wsName).count()
  await pr8.locator('.ibx-btn', { hasText: 'Merge it' }).click()
  await expect(pr8).toHaveCount(0, { timeout: A_CARD_SHOWS_WITHIN_MS })
  await expect(wsRows(page, wsName)).toHaveCount(rowsBefore + 1, {
    timeout: A_CARD_SHOWS_WITHIN_MS
  })

  await page.locator('.ibx-seg button[data-tab="closed"]').click()
  await expect(
    inboxCard(page, 'Pull request 8 is ready to merge').locator('.ibx-dstat')
  ).toContainText('Handed to “Merge PR 8”')

  expect(await koloftInSession(page, tabId, `inbox close pr-9 -- "Done elsewhere"`)).toBe('0')
  await expect(inboxCard(page, 'Pull request 8 updated').locator('.ibx-dstat')).toContainText(
    'Done elsewhere',
    { timeout: A_CARD_SHOWS_WITHIN_MS }
  )

  expect(await koloftInSession(page, tabId, `inbox delete pr-9`)).toBe('0')
  await expect(inboxCard(page, 'Pull request 8 updated')).toHaveCount(0, {
    timeout: A_CARD_SHOWS_WITHIN_MS
  })
}

test.describe(() => {
  test.setTimeout(A_LOCAL_AGENT_CASE_TAKES_MS)

  for (const [agent, backend] of [
    ['Claude', 'claude'],
    ['Codex', 'codex'],
    ['Antigravity', 'agy']
  ] as const)
    test(`a local ${backend} session uses koloft inbox post/list/close/delete, rejects legacy move, and pressing a card button starts a new session immediately`, async ({
      env
    }) => {
      if (agent !== 'Claude') installAgentFor(env, agent, env.workspaces.a)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const tabId = await startLocalTab(page, agent)
        await exerciseInboxCommands(page, tabId, 'ws-a')
      } finally {
        await quitAndClose(app)
      }
    })
})

test.describe(() => {
  test.describe.configure({ mode: 'parallel' })
  test.setTimeout(A_REMOTE_AGENT_CASE_TAKES_MS)
  test.afterEach(({ env }) => killFakeRemote(env))

  for (const backend of SESSION_BACKENDS as readonly BackendId[])
    test(`a remote ${backend} session uses koloft inbox post/list/close/delete, rejects legacy move, and pressing a card button starts a new session in that remote workspace`, async ({
      env
    }) => {
      installOnTheMachine(env, backend)
      const { app, page } = await launchWithRemote(env)
      try {
        const tabId = await startRemoteTab(page, env, backend)
        await exerciseInboxCommands(page, tabId, REMOTE_WS_NAME)
      } finally {
        await quitAndClose(app)
      }
    })
})
