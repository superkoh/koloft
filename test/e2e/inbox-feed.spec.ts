import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { codexCalls } from './helpers/codex'
import { useTestConnector } from './helpers/connectorSetup'
import { agySessionCalls, installAgentFor, type E2EEnv } from './helpers/env'
import { readCalls, waitBooted, wsRows, type AgentName } from './helpers/p1'
import type { ConnectorStoreFile, FeedCard, FeedItem } from '../../src/core/connector'
import { TEST_CONNECTOR_ID } from '../../src/main/connectors/testConnector'
import { BACKEND_LABEL, SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import type { BackendId } from '../../src/shared/types'

const ACCOUNT_ID = 'acc-work'
const ACCOUNT = 'work@acme.test'
const LOOKS_EVERY_TICK_MS = '100'
const A_FEED_MINUTE_TAKES_MS = '50'
const NEWS_SHOWS_WITHIN_MS = 25_000
const A_STARTED_AGENT_LOGS_ITS_LAUNCH_WITHIN_MS = 90_000
const A_CASE_THAT_STARTS_EVERY_AGENT_TAKES_MS = 240_000

type OutsideThing = FeedItem & FeedCard & { settled?: string }

const LAUNCH_FOLDERS: Record<BackendId, (env: E2EEnv) => string[]> = {
  claude: (env) => readCalls(env).map((c) => c.cwd),
  codex: (env) => codexCalls(env).map((c) => c.effectiveCwd),
  agy: (env) => agySessionCalls(env).map((c) => c.cwd)
}

const titleOf = (from: string): string => `Mail from ${from}`
const taskOf = (from: string): string => `Write a reply to thread-${from}.`

function mailFrom(from: string, backend: BackendId = 'claude'): OutsideThing {
  return {
    id: `thread-${from}`,
    othersMark: '1',
    anyMark: '1',
    at: Date.now(),
    why: 'it was sent straight to you',
    level: 'normal',
    card: {
      title: titleOf(from),
      blocks: [{ type: 'quote', who: from, text: 'Can you look at this today?' }],
      actions: [
        {
          id: 'reply',
          label: 'Write a reply',
          style: 'main',
          run: { type: 'new-session', name: `Reply to ${from}`, task: taskOf(from), backend }
        }
      ]
    },
    facts: { from: `${from}@acme.test` },
    forJudge: 'Can you look at this today?'
  }
}

const feedFile = (env: E2EEnv): string => path.join(env.home, 'connector-feed.json')

function happensOutside(env: E2EEnv, items: OutsideThing[]): void {
  fs.writeFileSync(feedFile(env), JSON.stringify({ [ACCOUNT]: { items } }))
}

function seedAccountThatGoesIntoTheInbox(env: E2EEnv): void {
  useTestConnector(env, {
    version: 1,
    accounts: [
      {
        id: ACCOUNT_ID,
        connectorId: TEST_CONNECTOR_ID,
        identityKey: ACCOUNT,
        label: ACCOUNT,
        isDefault: true,
        status: 'ok',
        offline: false,
        authEpoch: 1,
        createdAt: 1,
        updatedAt: 1,
        inbox: { on: true, wish: '' }
      }
    ],
    bindings: {}
  })
  env.launchEnv.KOLOFT_TEST_CONNECTOR_FEED_FILE = feedFile(env)
  env.launchEnv.KOLOFT_CONNECTOR_FEED_TICK_MS = LOOKS_EVERY_TICK_MS
  env.launchEnv.KOLOFT_CONNECTOR_FEED_FIRST_LOOK_MS = LOOKS_EVERY_TICK_MS
  env.launchEnv.KOLOFT_CONNECTOR_FEED_MINUTE_MS = A_FEED_MINUTE_TAKES_MS
}

const accountUsedIn = (env: E2EEnv, workspace: string): string | undefined =>
  (
    JSON.parse(
      fs.readFileSync(path.join(env.userData, 'connectors.json'), 'utf8')
    ) as ConnectorStoreFile
  ).bindings[fs.realpathSync(workspace)]?.[TEST_CONNECTOR_ID]

const inboxCard = (page: Page, from: string): Locator =>
  page.locator('.inbox-page .ibx-item', {
    has: page.locator('.ibx-what', { hasText: titleOf(from) })
  })

const showTab = (page: Page, tab: 'needs-you' | 'closed'): Promise<void> =>
  page.locator(`.ibx-seg button[data-tab="${tab}"]`).click()

const goesIntoTheInbox = (page: Page, on: boolean): Promise<boolean> =>
  page.evaluate(([id, on]) => window.api.connectors.setInbox(id, { on }), [ACCOUNT_ID, on] as const)

test('news from an account comes into the Inbox and says why; its button asks which workspace while none uses the account, the picked one starts the session and with the tick uses the account from then on, so the next cards start there without asking, on Claude Code, Codex and Antigravity', async ({
  env
}) => {
  test.setTimeout(A_CASE_THAT_STARTS_EVERY_AGENT_TAKES_MS)
  seedAccountThatGoesIntoTheInbox(env)
  for (const backend of SESSION_BACKENDS)
    installAgentFor(env, BACKEND_LABEL[backend] as AgentName, env.workspaces.b)
  happensOutside(env, [mailFrom('ann')])

  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await page.locator('.ibx-entry').click()

    const ann = inboxCard(page, 'ann')
    await expect(ann).toBeVisible({ timeout: NEWS_SHOWS_WITHIN_MS })
    await ann.locator('.ibx-what').click()
    await expect(ann).toContainText('Here because it was sent straight to you')

    await ann.getByRole('button', { name: 'Write a reply' }).click()
    await expect(ann).toContainText('Start the session in which workspace?')
    const places = ann.locator('.ibx-places')
    await expect(places.getByRole('button')).toHaveText(['ws-a', 'ws-b'])
    await places.getByRole('button', { name: 'ws-b', exact: true }).click()
    await ann.getByRole('button', { name: `Always use ${ACCOUNT} in ws-b` }).click()
    expect(accountUsedIn(env, env.workspaces.b)).toBeUndefined()
    await ann.getByRole('button', { name: 'Start', exact: true }).click()

    const startedInWsB = async (backend: BackendId): Promise<void> => {
      await expect
        .poll(() => LAUNCH_FOLDERS[backend](env).map((dir) => fs.realpathSync(dir)), {
          timeout: A_STARTED_AGENT_LOGS_ITS_LAUNCH_WITHIN_MS
        })
        .toEqual([fs.realpathSync(env.workspaces.b)])
    }
    await startedInWsB('claude')
    expect(readCalls(env)[0].firstPrompt).toContain(taskOf('ann'))
    await expect(ann).toHaveCount(0)
    await expect(wsRows(page, 'ws-b')).toHaveCount(1)
    expect(accountUsedIn(env, env.workspaces.b)).toBe(ACCOUNT_ID)
    expect(accountUsedIn(env, env.workspaces.a)).toBeUndefined()

    const others = SESSION_BACKENDS.filter((backend) => backend !== 'claude')
    happensOutside(env, [
      mailFrom('ann'),
      ...others.map((backend) => mailFrom(`the-${backend}-mail`, backend))
    ])
    for (const backend of others) {
      const card = inboxCard(page, `the-${backend}-mail`)
      await expect(card).toBeVisible({ timeout: NEWS_SHOWS_WITHIN_MS })
      await card.getByRole('button', { name: 'Write a reply' }).click()
      await startedInWsB(backend)
      await expect(card).toHaveCount(0)
    }

    await showTab(page, 'closed')
    await expect(inboxCard(page, 'ann').locator('.ibx-dstat')).toContainText(
      'Handed to “Reply to ann”'
    )
  } finally {
    await quitAndClose(app)
  }
})

test('a thing finished outside goes to Done with its reason; turning the account off for the Inbox takes its open card away without putting it in Done, and turning it on brings that card back', async ({
  env
}) => {
  seedAccountThatGoesIntoTheInbox(env)
  const ann = mailFrom('ann')
  const bob = mailFrom('bob')
  happensOutside(env, [ann, bob])

  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await page.locator('.ibx-entry').click()
    await expect(inboxCard(page, 'ann')).toBeVisible({ timeout: NEWS_SHOWS_WITHIN_MS })
    await expect(inboxCard(page, 'bob')).toBeVisible({ timeout: NEWS_SHOWS_WITHIN_MS })

    happensOutside(env, [
      { ...ann, othersMark: '2', anyMark: '2', settled: 'Answered in Mail' },
      bob
    ])
    await expect(inboxCard(page, 'ann')).toHaveCount(0, { timeout: NEWS_SHOWS_WITHIN_MS })
    await expect(inboxCard(page, 'bob')).toBeVisible()

    expect(await goesIntoTheInbox(page, false)).toBe(true)
    await expect(inboxCard(page, 'bob')).toHaveCount(0, { timeout: NEWS_SHOWS_WITHIN_MS })
    await showTab(page, 'closed')
    await expect(inboxCard(page, 'ann').locator('.ibx-dstat')).toContainText('Answered in Mail')
    await expect(inboxCard(page, 'bob')).toHaveCount(0)

    await showTab(page, 'needs-you')
    expect(await goesIntoTheInbox(page, true)).toBe(true)
    await expect(inboxCard(page, 'bob')).toBeVisible({ timeout: NEWS_SHOWS_WITHIN_MS })
    await expect(inboxCard(page, 'ann')).toHaveCount(0)
  } finally {
    await quitAndClose(app)
  }
})
