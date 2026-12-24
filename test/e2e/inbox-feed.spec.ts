import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { codexCalls } from './helpers/codex'
import { useTestConnector } from './helpers/connectorSetup'
import { agySessionCalls, installAgentFor, type E2EEnv } from './helpers/env'
import { closeSettings, openConnectorsPane } from './helpers/extensions'
import { readCalls, waitBooted, wsRows, type AgentName } from './helpers/p1'
import type {
  AccountInboxSetting,
  ConnectorStoreFile,
  FeedCard,
  FeedItem
} from '../../src/core/connector'
import { TEST_CONNECTOR_ID } from '../../src/main/connectors/testConnector'
import { BACKEND_LABEL, SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import type { BackendId } from '../../src/shared/types'

const ACCOUNT_ID = 'acc-work'
const ACCOUNT = 'work@acme.test'
const LOOKS_EVERY_TICK_MS = '100'
const A_FEED_MINUTE_TAKES_MS = '50'
const NEWS_SHOWS_WITHIN_MS = 25_000
const READ_AFTER_THE_NEWER_ONE_MS = 60_000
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

function seedAccount(env: E2EEnv, inbox?: AccountInboxSetting): void {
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
        ...(inbox && { inbox })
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

const showInInbox = (pane: Locator): Locator =>
  pane.getByRole('switch', { name: `Show in Inbox: ${ACCOUNT}`, exact: true })

async function flipShowInInbox(page: Page, on: boolean): Promise<void> {
  const flip = showInInbox(await openConnectorsPane(page))
  await expect(flip).toBeChecked({ checked: !on })
  await flip.click()
  await expect(flip).toBeChecked({ checked: on })
  await closeSettings(page)
}

function theAiSorts(
  env: E2EEnv,
  verdicts: Record<string, { keep: boolean; because: string }>
): void {
  fs.writeFileSync(
    path.join(env.home, 'fake-claude-assist-replies.json'),
    JSON.stringify(
      Object.fromEntries(
        Object.entries(verdicts).map(([about, verdict]) => [about, JSON.stringify(verdict)])
      )
    )
  )
}

const newsTheAiWasAskedAbout = (env: E2EEnv): string[] =>
  [
    ...fs
      .readFileSync(path.join(env.home, 'fake-claude-assist-asked.txt'), 'utf8')
      .matchAll(/"from": "(\w+)@acme\.test"/g)
  ].map(([, from]) => from)

const wordsTheAiSortedBy = (env: E2EEnv): string[] =>
  fs
    .readFileSync(path.join(env.home, 'fake-claude-print-calls.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .flatMap((line) => (JSON.parse(line) as { argv: string[] }).argv)
    .flatMap((arg) => /<owner-words>\n(.*)\n<\/owner-words>/.exec(arg)?.[1] ?? [])

async function recordEveryCardShown(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const shown = new Set<string>()
    const look = (): void => {
      for (const title of document.querySelectorAll('.inbox-page .ibx-what'))
        shown.add(title.textContent ?? '')
    }
    look()
    new MutationObserver(look).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true
    })
    ;(window as unknown as { everyCardShown: Set<string> }).everyCardShown = shown
  })
  return () =>
    page.evaluate(() => [...(window as unknown as { everyCardShown: Set<string> }).everyCardShown])
}

test('news from an account comes into the Inbox and says why; its button asks which workspace while none uses the account, the picked one starts the session and with the tick uses the account from then on, so the next cards start there without asking, on Claude Code, Codex and Antigravity', async ({
  env
}) => {
  test.setTimeout(A_CASE_THAT_STARTS_EVERY_AGENT_TAKES_MS)
  seedAccount(env, { on: true, wish: '' })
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

test('an account is off for the Inbox at first, and turning on Show in Inbox in Settings ▸ Connectors brings its news in; a thing finished outside goes to Done with its reason; turning the switch off takes the open card away without putting it in Done, and turning it on brings that card back', async ({
  env
}) => {
  seedAccount(env)
  const ann = mailFrom('ann')
  const bob = mailFrom('bob')
  happensOutside(env, [ann, bob])

  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await page.locator('.ibx-entry').click()
    await flipShowInInbox(page, true)
    await expect(inboxCard(page, 'ann')).toBeVisible({ timeout: NEWS_SHOWS_WITHIN_MS })
    await expect(inboxCard(page, 'bob')).toBeVisible({ timeout: NEWS_SHOWS_WITHIN_MS })

    happensOutside(env, [
      { ...ann, othersMark: '2', anyMark: '2', settled: 'Answered in Mail' },
      bob
    ])
    await expect(inboxCard(page, 'ann')).toHaveCount(0, { timeout: NEWS_SHOWS_WITHIN_MS })
    await expect(inboxCard(page, 'bob')).toBeVisible()

    await flipShowInInbox(page, false)
    await expect(inboxCard(page, 'bob')).toHaveCount(0, { timeout: NEWS_SHOWS_WITHIN_MS })
    await showTab(page, 'closed')
    await expect(inboxCard(page, 'ann').locator('.ibx-dstat')).toContainText('Answered in Mail')
    await expect(inboxCard(page, 'bob')).toHaveCount(0)

    await showTab(page, 'needs-you')
    await flipShowInInbox(page, true)
    await expect(inboxCard(page, 'bob')).toBeVisible({ timeout: NEWS_SHOWS_WITHIN_MS })
    await expect(inboxCard(page, 'ann')).toHaveCount(0)
  } finally {
    await quitAndClose(app)
  }
})

test('Check for news every stands at 5 min until the owner picks another; the pick, and the words written for an account while Show in Inbox is off, outlive closing Settings with Esc and a restart, and no AI is asked meanwhile; new words typed right before the click that turns the account on already sort its very first cards, so what does not fit never shows up', async ({
  env
}) => {
  seedAccount(env)
  const fits = { ...mailFrom('ann'), at: Date.now() - READ_AFTER_THE_NEWER_ONE_MS }
  const doesNotFit = mailFrom('bob')
  happensOutside(env, [fits, doesNotFit])
  theAiSorts(env, {
    'ann@acme.test': { keep: true, because: 'Only mail from Ann' },
    'bob@acme.test': { keep: false, because: 'Only mail from Ann' }
  })
  const minutesIn = (pane: Locator): Locator =>
    pane.getByRole('group', { name: 'Check Test Service for news every' }).getByRole('button')
  const pickedIn = (pane: Locator): Locator =>
    minutesIn(pane).and(pane.locator('[aria-pressed="true"]'))
  const wordsIn = (pane: Locator): Locator =>
    pane.getByRole('textbox', { name: `What you want from ${ACCOUNT}`, exact: true })
  const showsWhatTheOwnerChoseWhileOff = async (pane: Locator): Promise<void> => {
    await expect(pickedIn(pane)).toHaveText(['15 min'])
    await expect(showInInbox(pane)).not.toBeChecked()
    await expect(wordsIn(pane)).toHaveValue('Only mail from Bob')
  }

  let app = await launchApp(env)
  try {
    let page = await app.firstWindow()
    await waitBooted(page)
    let pane = await openConnectorsPane(page)
    await expect(minutesIn(pane)).toHaveText(['1 min', '5 min', '15 min', '60 min'])
    await expect(pickedIn(pane)).toHaveText(['5 min'])
    await minutesIn(pane).filter({ hasText: '15 min' }).click()
    await expect(pickedIn(pane)).toHaveText(['15 min'])
    await expect(showInInbox(pane)).not.toBeChecked()
    await wordsIn(pane).click()
    await page.keyboard.type('Only mail from Bob')
    await closeSettings(page)

    pane = await openConnectorsPane(page)
    await showsWhatTheOwnerChoseWhileOff(pane)
    await closeSettings(page)
    await app.close()

    app = await launchApp(env)
    page = await app.firstWindow()
    await waitBooted(page)
    await page.locator('.ibx-entry').click()
    await expect(page.locator('.inbox-page')).toBeVisible()
    const everyCardShownSoFar = await recordEveryCardShown(page)
    pane = await openConnectorsPane(page)
    await showsWhatTheOwnerChoseWhileOff(pane)
    await wordsIn(pane).fill('Only mail from Ann')
    await showInInbox(pane).click()
    await expect(showInInbox(pane)).toBeChecked()
    await closeSettings(page)

    const ann = inboxCard(page, 'ann')
    await expect(ann).toBeVisible({ timeout: NEWS_SHOWS_WITHIN_MS })
    await ann.locator('.ibx-what').click()
    await expect(ann).toContainText('it fits your words: “Only mail from Ann”')
    expect(await everyCardShownSoFar()).toEqual([titleOf('ann')])
    expect(newsTheAiWasAskedAbout(env)).toEqual(['bob', 'ann'])
    expect(wordsTheAiSortedBy(env)).toEqual(['Only mail from Ann', 'Only mail from Ann'])
  } finally {
    await quitAndClose(app)
  }
})
