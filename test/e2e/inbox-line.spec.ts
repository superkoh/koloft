import fs from 'node:fs'
import path from 'node:path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { test, expect, launchApp, osOutlets, quitAndClose } from './helpers/app'
import { codexCalls, fakeCodexLog } from './helpers/codex'
import { useTestConnector } from './helpers/connectorSetup'
import { agySessionCalls, installAgentFor, seedSettings, type E2EEnv } from './helpers/env'
import { closeSettings, openSettings, settingsNavItems } from './helpers/extensions'
import {
  centerTerm,
  readCalls,
  rowTitled,
  runIn,
  sendShortcut,
  sessionInRow,
  untilTheRowHoldsANewSession,
  waitBooted,
  wsRows,
  type AgentName
} from './helpers/p1'
import type { ConnectorStoreFile } from '../../src/core/connector'
import type { LineThing } from '../../src/core/inboxLine'
import { TEST_CONNECTOR_ID } from '../../src/main/connectors/testConnector'
import type { InboxLevel } from '../../src/shared/inbox'
import { BACKEND_LABEL, SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import type { BackendId } from '../../src/shared/types'

const ACCOUNT_ID = 'acc-work'
const ACCOUNT = 'work@acme.test'
const LOOKS_EVERY_TICK_MS = '100'
const A_LINE_MINUTE_TAKES_MS = '50'
const SHOWS_WITHIN_MS = 25_000
const A_STARTED_AGENT_LOGS_ITS_LAUNCH_WITHIN_MS = 90_000
const AN_AGENT_IS_DONE_WITHIN_MS = 60_000
const A_CASE_THAT_STARTS_ONE_AGENT_TAKES_MS = 150_000
const A_CASE_THAT_STARTS_EVERY_AGENT_TAKES_MS = 240_000
const MINUTE_MS = 60_000

type OutsideThing = LineThing & { gone?: string }

interface Rank {
  score: number
  level?: InboxLevel
  why?: string
  skip?: boolean
  do?: string
  by?: 'session' | 'owner'
  where?: string
}

const LAUNCH_FOLDERS: Record<BackendId, (env: E2EEnv) => string[]> = {
  claude: (env) => readCalls(env).map((c) => c.cwd),
  codex: (env) => codexCalls(env).map((c) => c.effectiveCwd),
  agy: (env) => agySessionCalls(env).map((c) => c.cwd)
}

const titleOf = (from: string): string => `Mail from ${from}`
const taskOf = (from: string): string => `Write a reply to thread-${from}.`

function mailFrom(
  from: string,
  minutesAgo: number,
  backend: BackendId = 'claude',
  startedFor?: string
): OutsideThing {
  const at = Date.now() - minutesAgo * MINUTE_MS
  return {
    id: `thread-${from}`,
    othersAt: at,
    at,
    facts: { from: `${from}@acme.test` },
    title: titleOf(from),
    text: 'Can you look at this today?',
    why: 'it was sent straight to you',
    card: {
      blocks: [{ type: 'quote', who: from, text: 'Can you look at this today?' }],
      actions: [
        {
          id: 'reply',
          label: 'Write a reply',
          style: 'main',
          run: {
            type: 'new-session',
            name: `Reply to ${from}`,
            task: taskOf(from),
            backend,
            startedFor
          }
        }
      ]
    }
  }
}

const feedFile = (env: E2EEnv): string => path.join(env.home, 'connector-feed.json')

function waitsOutside(env: E2EEnv, things: OutsideThing[]): void {
  fs.writeFileSync(feedFile(env), JSON.stringify({ [ACCOUNT]: { things } }))
}

const theServiceIsDown = (env: E2EEnv): void =>
  fs.writeFileSync(feedFile(env), JSON.stringify({ [ACCOUNT]: { things: [], broken: true } }))

const theAiAnswers = (env: E2EEnv, answer: string): void =>
  fs.writeFileSync(path.join(env.home, 'fake-claude-assist-reply'), answer)

function theAiRanks(env: E2EEnv, asked: [OutsideThing, Rank][]): void {
  const inTheOrderTheyAreAsked = [...asked].sort(([a], [b]) => b.at - a.at)
  const things = inTheOrderTheyAreAsked.map(([, rank], i) => ({
    id: `t${i + 1}`,
    level: 'normal',
    skip: false,
    why: 'it waits for you',
    ...rank
  }))
  theAiAnswers(env, JSON.stringify({ things }))
}

const wordsTheAiRankedBy = (env: E2EEnv): string[] =>
  fakeCodexLog<{ argv: string[] }>(env, 'fake-claude-print-calls.jsonl')
    .flatMap((call) => call.argv)
    .flatMap((arg) => /<owner-words>\n(.*)\n<\/owner-words>/.exec(arg)?.[1] ?? [])

function seedAccount(
  env: E2EEnv,
  inbox: { cards?: number } = {},
  bindings: ConnectorStoreFile['bindings'] = {}
): void {
  useTestConnector(env, {
    version: 1,
    accounts: [
      {
        id: ACCOUNT_ID,
        connectorId: TEST_CONNECTOR_ID,
        identityKey: ACCOUNT,
        label: ACCOUNT,
        status: 'ok',
        offline: false,
        authEpoch: 1,
        createdAt: 1,
        updatedAt: 1
      }
    ],
    bindings
  })
  seedSettings(env, { inbox })
  env.launchEnv.KOLOFT_TEST_CONNECTOR_FEED_FILE = feedFile(env)
  env.launchEnv.KOLOFT_INBOX_LINE_TICK_MS = LOOKS_EVERY_TICK_MS
  env.launchEnv.KOLOFT_INBOX_LINE_FIRST_LOOK_MS = LOOKS_EVERY_TICK_MS
  env.launchEnv.KOLOFT_INBOX_LINE_MINUTE_MS = A_LINE_MINUTE_TAKES_MS
}

const accountsUsedIn = (env: E2EEnv, workspace: string): string[] | undefined =>
  (
    JSON.parse(
      fs.readFileSync(path.join(env.userData, 'connectors.json'), 'utf8')
    ) as ConnectorStoreFile
  ).bindings[fs.realpathSync(workspace)]?.[TEST_CONNECTOR_ID]

async function openInbox(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow()
  await waitBooted(page)
  await page.locator('.ibx-entry').click()
  await expect(page.locator('.inbox-page')).toBeVisible()
  return page
}

const inboxCard = (page: Page, from: string): Locator =>
  page.locator('.inbox-page .ibx-item', {
    has: page.locator('.ibx-what', { hasText: titleOf(from) })
  })

const lineNote = (page: Page): Locator => page.locator('.inbox-page .ibx-list > .ibx-note')

async function expectCards(page: Page, from: string[]): Promise<void> {
  await expect(page.locator('.inbox-page .ibx-item .ibx-what')).toHaveText(from.map(titleOf), {
    timeout: SHOWS_WITHIN_MS
  })
}

const showTab = (page: Page, tab: 'needs-you' | 'closed'): Promise<void> =>
  page.locator(`.ibx-seg button[data-tab="${tab}"]`).click()

async function openPalette(app: ElectronApplication, page: Page): Promise<Locator> {
  await sendShortcut(app, 'shortcut:command-palette')
  const box = page.locator('.modal.palette').getByRole('textbox', { name: 'Ask or jump' })
  await expect(box).toBeFocused()
  return box
}

const paletteRows = (page: Page): Locator => page.locator('.modal.palette .cb-row')

test('what waits for the owner at a service stands in one line: the most important things are the Inbox, sorted, the rest waits behind; a more important one that comes in pushes the last one out without a trace in Done and rings; one finished outside goes to Done with the reason, and the next in line takes its place', async ({
  env
}) => {
  seedAccount(env, { cards: 2 })
  const ann = mailFrom('ann', 30)
  const bob = mailFrom('bob', 20)
  const cat = mailFrom('cat', 10)
  theAiRanks(env, [
    [ann, { score: 90, level: 'high', why: 'a customer cannot pay' }],
    [bob, { score: 60 }],
    [cat, { score: 40 }]
  ])
  waitsOutside(env, [cat, bob, ann])

  const app = await launchApp(env)
  try {
    const page = await openInbox(app)
    await expectCards(page, ['ann', 'bob'])
    await expect(lineNote(page)).toContainText(['1 more thing waits behind these 2'])
    await expect(inboxCard(page, 'ann')).toContainText('Here because: a customer cannot pay')

    const dan = mailFrom('dan', 0)
    theAiRanks(env, [[dan, { score: 99, level: 'high' }]])
    waitsOutside(env, [cat, bob, ann, dan])
    await expectCards(page, ['dan', 'ann'])
    await expect(lineNote(page)).toContainText(['2 more things wait behind these 2'])
    await expect
      .poll(async () => (await osOutlets(app)).notifications.map((n) => n.title))
      .toEqual([titleOf('dan')])

    waitsOutside(env, [cat, bob, { ...ann, gone: 'Answered in Mail' }, dan])
    await expectCards(page, ['dan', 'bob'])
    await expect(lineNote(page)).toContainText(['1 more thing waits behind these 2'])
    await showTab(page, 'closed')
    await expectCards(page, ['ann'])
    await expect(inboxCard(page, 'ann').locator('.ibx-dstat')).toContainText('Answered in Mail')
  } finally {
    await quitAndClose(app)
  }
})

test('a card dismissed right before Koloft quits stays away after the next start, and the same card comes back once someone else adds something', async ({
  env
}) => {
  seedAccount(env)
  const ann = mailFrom('ann', 20)
  const bob = mailFrom('bob', 10)
  theAiRanks(env, [
    [ann, { score: 80 }],
    [bob, { score: 60 }]
  ])
  waitsOutside(env, [ann, bob])

  let app = await launchApp(env)
  try {
    let page = await openInbox(app)
    await expectCards(page, ['ann', 'bob'])
    const sameCard = (await inboxCard(page, 'ann').getAttribute('data-cid'))!
    await inboxCard(page, 'ann').locator('.ibx-dismiss').click()
    await expect(inboxCard(page, 'ann')).toHaveCount(0)
    await app.close()

    const cat = mailFrom('cat', 0)
    theAiRanks(env, [[cat, { score: 40 }]])
    waitsOutside(env, [ann, bob, cat])
    app = await launchApp(env)
    page = await openInbox(app)
    await expectCards(page, ['bob', 'cat'])
    await showTab(page, 'closed')
    await expectCards(page, ['ann'])
    await showTab(page, 'needs-you')

    const now = Date.now()
    theAiRanks(env, [[ann, { score: 80 }]])
    waitsOutside(env, [
      { ...ann, at: now, othersAt: now, newestComments: 'ann: any news?' },
      bob,
      cat
    ])
    await expectCards(page, ['ann', 'bob', 'cat'])
    await expect(inboxCard(page, 'ann')).toHaveAttribute('data-cid', sameCard)
  } finally {
    await quitAndClose(app)
  }
})

test('while the AI gives no usable answer the Inbox says how many new things are not ranked yet and shows no card for them, not "All clear." either; cards ranked before stay, and once it answers they all come in', async ({
  env
}) => {
  seedAccount(env)
  const ann = mailFrom('ann', 20)
  const bob = mailFrom('bob', 10)
  theAiAnswers(env, 'I cannot help with that.')
  waitsOutside(env, [ann, bob])

  const app = await launchApp(env)
  try {
    const page = await openInbox(app)
    await expect(lineNote(page)).toContainText(['2 new things not ranked yet'], {
      timeout: SHOWS_WITHIN_MS
    })
    await expect
      .poll(() => wordsTheAiRankedBy(env).length, { timeout: SHOWS_WITHIN_MS })
      .toBeGreaterThan(2)
    await expect(page.locator('.inbox-page .ibx-item')).toHaveCount(0)
    await expect(page.getByText('All clear.')).toHaveCount(0)

    theAiRanks(env, [
      [ann, { score: 80 }],
      [bob, { score: 60 }]
    ])
    await expectCards(page, ['ann', 'bob'])
    await expect(lineNote(page)).toHaveCount(0)

    theAiAnswers(env, 'I cannot help with that.')
    waitsOutside(env, [ann, bob, mailFrom('cat', 0)])
    await expect(lineNote(page)).toContainText(['1 new thing not ranked yet'], {
      timeout: SHOWS_WITHIN_MS
    })
    await expectCards(page, ['ann', 'bob'])
  } finally {
    await quitAndClose(app)
  }
})

test('while a service cannot be checked the Inbox says since when, not "All clear."; once it can be checked again the line goes away by itself', async ({
  env
}) => {
  seedAccount(env)
  theServiceIsDown(env)

  const app = await launchApp(env)
  try {
    const page = await openInbox(app)
    await expect(lineNote(page)).toHaveText(
      [/Could not check Test Service since .*\d\d:\d\d, so new things may be missing$/],
      { timeout: SHOWS_WITHIN_MS }
    )
    await expect(page.getByText('All clear.')).toHaveCount(0)
    await expect(page.locator('.inbox-page .ibx-item')).toHaveCount(0)

    waitsOutside(env, [])
    await expect(page.getByText('All clear.')).toBeVisible({ timeout: SHOWS_WITHIN_MS })
    await expect(lineNote(page)).toHaveCount(0)
  } finally {
    await quitAndClose(app)
  }
})

test('⌘P opens Settings ▸ Inbox: fewer cards leaves only the most important one, and words about what matters rank the whole line again and leave out what they say to skip; nothing of that goes to Done', async ({
  env
}) => {
  seedAccount(env)
  const ann = mailFrom('ann', 30)
  const bob = mailFrom('bob', 20)
  const cat = mailFrom('cat', 10)
  theAiRanks(env, [
    [ann, { score: 80 }],
    [bob, { score: 60 }],
    [cat, { score: 40 }]
  ])
  waitsOutside(env, [ann, bob, cat])
  const words = 'Bob before all others, nothing from Cat'

  const app = await launchApp(env)
  try {
    const page = await openInbox(app)
    await expectCards(page, ['ann', 'bob', 'cat'])
    await expect(lineNote(page)).toHaveCount(0)

    await (await openPalette(app, page)).fill('what matters')
    await page.keyboard.press('ArrowDown')
    await expect(paletteRows(page).and(page.locator('.hot'))).toHaveText('Settings ▸ Inbox')
    await page.keyboard.press('Enter')
    const settings = page.locator('.set-main')
    await expect(settings.locator('.set-ph h3')).toHaveText('Inbox')
    const howMany = settings.getByRole('textbox', { name: 'Cards in the Inbox' })
    await expect(howMany).toHaveValue('50')
    await howMany.fill('1')
    await howMany.press('Enter')
    await expectCards(page, ['ann'])
    await expect(lineNote(page)).toContainText(['2 more things wait behind this one'])

    theAiRanks(env, [
      [ann, { score: 50 }],
      [bob, { score: 95 }],
      [cat, { score: 40, skip: true }]
    ])
    await settings.getByRole('textbox', { name: 'What matters to you' }).fill(words)
    await closeSettings(page)
    await expectCards(page, ['bob'])
    await expect(lineNote(page)).toContainText(['1 more thing waits behind this one'])
    expect(wordsTheAiRankedBy(env).at(-1)).toBe(words)
    await showTab(page, 'closed')
    await expect(page.getByText('Nothing finished in the last 7 days.')).toBeVisible()
    await expectCards(page, [])
  } finally {
    await quitAndClose(app)
  }
})

test('while no service feeds the Inbox its page is in Settings all the same, and ⌘P finds it', async ({
  app,
  page
}) => {
  await waitBooted(page)
  await openSettings(page)
  expect(await settingsNavItems(page)).toContain('Inbox')
  await closeSettings(page)

  const box = await openPalette(app, page)
  await box.fill('what matters')
  await expect(paletteRows(page).filter({ hasText: 'Settings ▸ Inbox' })).toBeVisible()
})

test('a card’s button asks which workspace while none uses the account; the picked one starts the session and with the tick uses the account from then on, so the next cards start there without asking, on Claude Code, Codex and Antigravity; each card goes to Done with its session and stays there until someone else moves the thing; the card of another thing that session is for goes to Done too, names the session and links to its tab; after a /clear in that tab the links of both cards still lead to it', async ({
  env
}) => {
  test.setTimeout(A_CASE_THAT_STARTS_EVERY_AGENT_TAKES_MS)
  seedAccount(env)
  seedSettings(env, { hintsOff: true })
  for (const backend of SESSION_BACKENDS)
    installAgentFor(env, BACKEND_LABEL[backend] as AgentName, env.workspaces.b)
  const mailOf = (backend: BackendId): string => `the-${backend}-mail`
  const invoiceOf = (backend: BackendId): string => `the-${backend}-invoice`
  const invoices = SESSION_BACKENDS.map((backend, i) => mailFrom(invoiceOf(backend), 10 + i))
  const mails = SESSION_BACKENDS.map((backend, i) =>
    mailFrom(mailOf(backend), i, backend, invoices[i].id)
  )
  theAiRanks(
    env,
    [...mails, ...invoices].map((mail) => [mail, { score: 50 }])
  )
  waitsOutside(env, [...mails, ...invoices])

  const app = await launchApp(env)
  try {
    const page = await openInbox(app)
    const startedInWsB = async (backend: BackendId): Promise<void> => {
      await expect
        .poll(() => LAUNCH_FOLDERS[backend](env).map((dir) => fs.realpathSync(dir)), {
          timeout: A_STARTED_AGENT_LOGS_ITS_LAUNCH_WITHIN_MS
        })
        .toEqual([fs.realpathSync(env.workspaces.b)])
    }

    const first = inboxCard(page, mailOf('claude'))
    await expect(first).toBeVisible({ timeout: SHOWS_WITHIN_MS })
    await first.getByRole('button', { name: 'Write a reply' }).click()
    await expect(first).toContainText('Start the session in which workspace?')
    const places = first.locator('.ibx-places')
    await expect(places.getByRole('button')).toHaveText(['ws-a', 'ws-b'])
    await places.getByRole('button', { name: 'ws-b', exact: true }).click()
    await first.getByRole('button', { name: `Always use ${ACCOUNT} in ws-b` }).click()
    expect(accountsUsedIn(env, env.workspaces.b)).toBeUndefined()
    await first.getByRole('button', { name: 'Start', exact: true }).click()
    await startedInWsB('claude')
    expect(readCalls(env)[0].firstPrompt).toContain(taskOf(mailOf('claude')))
    await expect(first).toHaveCount(0)
    await expect(wsRows(page, 'ws-b')).toHaveCount(1)
    expect(accountsUsedIn(env, env.workspaces.b)).toEqual([ACCOUNT_ID])
    expect(accountsUsedIn(env, env.workspaces.a)).toBeUndefined()

    for (const backend of SESSION_BACKENDS.filter((b) => b !== 'claude')) {
      const card = inboxCard(page, mailOf(backend))
      await card.getByRole('button', { name: 'Write a reply' }).click()
      await startedInWsB(backend)
      await expect(card).toHaveCount(0)
    }

    const seenByALaterLook = mailFrom('ann', 0)
    theAiRanks(env, [[seenByALaterLook, { score: 50 }]])
    waitsOutside(env, [...mails, ...invoices, seenByALaterLook])
    await expectCards(page, ['ann'])
    await showTab(page, 'closed')
    for (const backend of SESSION_BACKENDS)
      await expect(inboxCard(page, mailOf(backend)).locator('.ibx-dstat')).toContainText(
        `Handed to “Reply to ${mailOf(backend)}”`
      )

    const nameOf = (backend: BackendId): string => `Reply to ${mailOf(backend)}`
    const pressTheLinkOf = async (from: string, backend: BackendId): Promise<void> => {
      await inboxCard(page, from)
        .getByRole('button', { name: `Open “${nameOf(backend)}”` })
        .click()
      await expect(page.locator('.inbox-page')).toHaveCount(0)
    }
    const backToDone = async (): Promise<void> => {
      await page.locator('.ibx-entry').click()
      await showTab(page, 'closed')
    }
    const rowOfItsTab = new Map<BackendId, Locator>()
    for (const backend of SESSION_BACKENDS) {
      await expect(inboxCard(page, invoiceOf(backend)).locator('.ibx-dstat')).toContainText(
        `On it: “${nameOf(backend)}”`
      )
      const tabId = await rowTitled(page, nameOf(backend)).getAttribute('data-tab-id')
      const row = page.locator(`.ws .ws-tab[data-tab-id="${tabId}"]`)
      rowOfItsTab.set(backend, row)
      await pressTheLinkOf(invoiceOf(backend), backend)
      await expect(row).toHaveClass(/\bactive\b/)

      await expect(row).toHaveClass(/\bst-waiting\b/, {
        timeout: AN_AGENT_IS_DONE_WITHIN_MS
      })
      const beforeTheClear = await sessionInRow(page, row)
      await runIn(page, centerTerm(page), '/clear')
      const idComesWithTheFirstTurn = backend === 'agy'
      if (idComesWithTheFirstTurn) await runIn(page, centerTerm(page), 'Next topic')
      await untilTheRowHoldsANewSession(page, row, beforeTheClear, AN_AGENT_IS_DONE_WITHIN_MS)
      await backToDone()
    }
    for (const cardOf of [mailOf, invoiceOf])
      for (const backend of SESSION_BACKENDS) {
        await pressTheLinkOf(cardOf(backend), backend)
        await expect(rowOfItsTab.get(backend)!).toHaveClass(/\bactive\b/)
        await backToDone()
      }

    const now = Date.now()
    const [moved, ...untouched] = mails
    waitsOutside(env, [
      { ...moved, at: now, othersAt: now },
      ...untouched,
      ...invoices,
      seenByALaterLook
    ])
    await showTab(page, 'needs-you')
    await expect(inboxCard(page, mailOf(SESSION_BACKENDS[0]))).toBeVisible({
      timeout: SHOWS_WITHIN_MS
    })
    await expect(page.locator('.inbox-page .ibx-item')).toHaveCount(2)
  } finally {
    await quitAndClose(app)
  }
})

test('mails the AI writes a job for: one that only the owner can deal with has its link and Dismiss but no button for a job; another has the button the AI wrote and says where it starts, ▾ asks with that workspace picked, Cancel brings the card back, and one press starts the session there with the fixed task', async ({
  env
}) => {
  test.setTimeout(A_CASE_THAT_STARTS_ONE_AGENT_TAKES_MS)
  seedAccount(
    env,
    {},
    { [fs.realpathSync(env.workspaces.b)]: { [TEST_CONNECTOR_ID]: [ACCOUNT_ID] } }
  )
  const task = 'Read the whole conversation first. Then do what the button says.'
  const sign: OutsideThing = {
    ...mailFrom('ann', 20),
    asksForAJob: { task },
    card: {
      links: [{ label: 'Open the mail', to: { type: 'browser', url: 'https://mail.test/ann' } }]
    }
  }
  const fix: OutsideThing = { ...mailFrom('bob', 10), asksForAJob: { task } }
  theAiRanks(env, [
    [sign, { score: 80, do: 'Sign the contract', by: 'owner', where: '' }],
    [fix, { score: 60, do: 'Fix the checkout', by: 'session', where: 'w2' }]
  ])
  waitsOutside(env, [sign, fix])

  const app = await launchApp(env)
  try {
    const page = await openInbox(app)
    await expectCards(page, ['ann', 'bob'])
    await expect(inboxCard(page, 'ann').locator('.ibx-acts').getByRole('button')).toHaveText([
      'Open the mail ›',
      'Dismiss'
    ])

    const card = inboxCard(page, 'bob')
    const buttons = card.locator('.ibx-acts').getByRole('button')
    const itsButtons = ['Starts in ws-b ▾', 'Fix the checkout']
    await expect(buttons).toHaveText(itsButtons)
    await buttons.first().click()
    await expect(card).toContainText('Start the session in which workspace?')
    const places = card.locator('.ibx-places').getByRole('button')
    await expect(places).toHaveText(['ws-b', 'ws-a'])
    await expect(places.and(page.locator('.on'))).toHaveText(['ws-b'])
    await card.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(places).toHaveCount(0)
    await expect(buttons).toHaveText(itsButtons)
    expect(readCalls(env)).toEqual([])

    await buttons.last().click()
    await expect
      .poll(() => LAUNCH_FOLDERS.claude(env).map((dir) => fs.realpathSync(dir)), {
        timeout: A_STARTED_AGENT_LOGS_ITS_LAUNCH_WITHIN_MS
      })
      .toEqual([fs.realpathSync(env.workspaces.b)])
    expect(readCalls(env)[0].firstPrompt).toContain(task)
    await expectCards(page, ['ann'])
    await expect(wsRows(page, 'ws-b')).toHaveCount(1)
  } finally {
    await quitAndClose(app)
  }
})
