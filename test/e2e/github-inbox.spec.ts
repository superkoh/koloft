import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { test, expect, everyDialogAndToastFromNowOn, launchApp, quitAndClose } from './helpers/app'
import { installFakeGh, seedSettings, setGithubFixture, type E2EEnv } from './helpers/env'
import { EXT, closeSettings, openSettings } from './helpers/extensions'
import { BOB_TOKEN, addAccount, cloneOf, withFakeGithubFor } from './helpers/githubAccounts'
import { GithubServer, reachableForTheFakeGh, type Person } from './helpers/githubWorld'
import {
  centerTerm,
  closeActiveTab,
  gitInit,
  readCalls,
  runIn,
  sessionInRow,
  shownCenterTerm,
  startSessionIn,
  switchToRow,
  untilTheRowHoldsANewSession,
  waitBooted,
  wsRows
} from './helpers/p1'

const BOB: Person = { login: 'bob' }
const DANA: Person = { login: 'dana-lee', name: 'Dana Lee' }
const SHOP = 'bob/shop'
const TILL = 'acme/till'
const DAY_MS = 86_400_000
const LOOKS_EVERY_TICK_MS = '100'
const A_LINE_MINUTE_TAKES_MS = '50'
const SHOWS_WITHIN_MS = 25_000
const A_STARTED_SESSION_LOGS_ITS_LAUNCH_WITHIN_MS = 60_000
const A_SESSION_IS_READY_WITHIN_MS = 60_000
const A_CASE_THAT_OPENS_THREE_SESSIONS_TAKES_MS = 180_000
const MOST_THINGS_IN_ONE_ASK = 10

function theAiFindsEverythingOrdinary(env: E2EEnv): void {
  const things = Array.from({ length: MOST_THINGS_IN_ONE_ASK }, (_, i) => ({
    id: `t${i + 1}`,
    score: 50,
    level: 'normal',
    skip: false,
    why: 'it waits for you'
  }))
  fs.writeFileSync(path.join(env.home, 'fake-claude-assist-reply'), JSON.stringify({ things }))
}

async function openInbox(page: Page): Promise<void> {
  await page.locator('.ibx-entry').click()
  await expect(page.locator('.inbox-page')).toBeVisible()
}

async function withBobOnGithub(
  env: E2EEnv,
  world: GithubServer,
  body: (page: Page, app: ElectronApplication) => Promise<void>,
  alsoCloned: Record<string, string> = {}
): Promise<void> {
  const signIns = await withFakeGithubFor(env)
  const questions = await reachableForTheFakeGh(world, { [BOB_TOKEN]: BOB.login })
  try {
    cloneOf(`https://github.com/${SHOP}.git`, env.workspaces.b)
    for (const [repository, workspace] of Object.entries(alsoCloned)) {
      fs.mkdirSync(workspace, { recursive: true })
      cloneOf(`https://github.com/${repository}.git`, workspace)
    }
    addAccount(env, signIns, BOB.login, BOB_TOKEN, [env.workspaces.b])
    setGithubFixture(env, { [env.workspaces.b]: { owner: 'bob', repo: 'shop' } })
    installFakeGh(env, { questionsGoTo: questions.url })
    theAiFindsEverythingOrdinary(env)
    seedSettings(env, { hintsOff: true })
    env.launchEnv.KOLOFT_INBOX_LINE_TICK_MS = LOOKS_EVERY_TICK_MS
    env.launchEnv.KOLOFT_INBOX_LINE_FIRST_LOOK_MS = LOOKS_EVERY_TICK_MS
    env.launchEnv.KOLOFT_INBOX_LINE_MINUTE_MS = A_LINE_MINUTE_TAKES_MS
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await openInbox(page)
      await body(page, app)
    } finally {
      await quitAndClose(app)
    }
  } finally {
    await Promise.all([questions.close(), signIns.close()])
  }
}

function cloneWithRemotes(dir: string, remotes: Record<string, string>): void {
  fs.mkdirSync(dir, { recursive: true })
  gitInit(dir)
  for (const [name, repository] of Object.entries(remotes))
    execFileSync('git', ['remote', 'add', name, `https://github.com/${repository}.git`], {
      cwd: dir
    })
}

const bobIsInTheInbox = (env: E2EEnv): void =>
  seedSettings(env, { githubInbox: { accounts: ['github.com/bob'] } })

const cards = (page: Page): Locator => page.locator('.inbox-page .ibx-item')
const card = (page: Page, title: string): Locator =>
  cards(page).filter({ has: page.locator('.ibx-what', { hasText: title }) })

async function expectCards(page: Page, titles: string[]): Promise<void> {
  await expect
    .poll(async () => (await cards(page).locator('.ibx-what').allTextContents()).sort(), {
      timeout: SHOWS_WITHIN_MS
    })
    .toEqual([...titles].sort())
}

const showTab = (page: Page, tab: 'needs-you' | 'closed'): Promise<void> =>
  page.locator(`.ibx-seg button[data-tab="${tab}"]`).click()

async function openInboxSettings(page: Page): Promise<Locator> {
  await openSettings(page)
  await page.locator(EXT.nav, { hasText: 'Inbox' }).click()
  return page.locator('.set-main')
}

async function turnInTheInbox(page: Page, name: string, { on }: { on: boolean }): Promise<void> {
  const its = (await openInboxSettings(page)).getByRole('switch', { name, exact: true })
  await expect(its).toBeChecked({ checked: !on })
  await its.setChecked(on)
  await closeSettings(page)
}

test('once a GitHub account is turned on in Settings ▸ Inbox, an issue assigned to me, a pull request that asks for my review and my own old pull request are cards with a button each; “Work on it” starts a session in the workspace of that repository with the number and the address of the issue, and the card goes to Done; an issue assigned to me in a repository no workspace has stays out', async ({
  env
}) => {
  const world = new GithubServer()
  const issue = world.issue(SHOP, 412, {
    by: DANA,
    title: 'The total is wrong',
    assignees: [BOB.login]
  })
  world.pull(SHOP, 398, { by: DANA, title: 'Show the tax', asks: [BOB.login] })
  world.issue(TILL, 7, { by: DANA, title: 'No workspace has this', assignees: [BOB.login] })
  world.pull(SHOP, 405, {
    by: BOB,
    title: 'Round the total',
    createdAt: Date.now() - 3 * DAY_MS
  })

  await withBobOnGithub(env, world, async (page) => {
    await turnInTheInbox(page, 'bob', { on: true })
    await expectCards(page, ['The total is wrong', 'Show the tax', 'Round the total'])
    for (const [title, where, button] of [
      ['The total is wrong', 'bob/shop · issue 412', 'Work on it'],
      ['Show the tax', 'bob/shop · pull request 398', 'Review it'],
      ['Round the total', 'bob/shop · pull request 405', 'Finish it']
    ]) {
      await expect(card(page, title)).toContainText(where)
      await expect(card(page, title).getByRole('button', { name: button })).toBeVisible()
    }

    await card(page, 'The total is wrong').getByRole('button', { name: 'Work on it' }).click()
    await expect
      .poll(() => readCalls(env).map((call) => fs.realpathSync(call.cwd)), {
        timeout: A_STARTED_SESSION_LOGS_ITS_LAUNCH_WITHIN_MS
      })
      .toEqual([fs.realpathSync(env.workspaces.b)])
    const [{ firstPrompt }] = readCalls(env)
    expect(firstPrompt).toContain('412')
    expect(firstPrompt).toContain(world.urlOf(issue))
    await expect(wsRows(page, 'ws-b')).toHaveCount(1)
    await expectCards(page, ['Show the tax', 'Round the total'])
    await showTab(page, 'closed')
    await expectCards(page, ['The total is wrong'])
    await expect(card(page, 'The total is wrong').locator('.ibx-dstat')).toContainText('Handed to')
  })
})

test('an issue whose session I closed is back in Needs you; once I open that session again from the sidebar the card goes to Done by itself, names the session as I renamed it and has a link that shows its tab, after a /clear in that tab too', async ({
  env
}) => {
  test.setTimeout(A_CASE_THAT_OPENS_THREE_SESSIONS_TAKES_MS)
  const world = new GithubServer()
  world.issue(SHOP, 412, { by: DANA, title: 'The total is wrong', assignees: [BOB.login] })
  bobIsInTheInbox(env)

  await withBobOnGithub(env, world, async (page, app) => {
    const issue = card(page, 'The total is wrong')
    const itsSession = wsRows(page, 'ws-b')
    const isReady = (): Promise<void> =>
      expect(itsSession).toHaveClass(/\bst-waiting\b/, { timeout: A_SESSION_IS_READY_WITHIN_MS })
    await expectCards(page, ['The total is wrong'])
    await issue.getByRole('button', { name: 'Work on it' }).click()
    await isReady()
    await switchToRow(page, itsSession)
    await runIn(page, centerTerm(page), '/rename Fix the total')
    await expect(itsSession.locator('.ws-tab-title')).toHaveText('Fix the total', {
      timeout: SHOWS_WITHIN_MS
    })
    await closeActiveTab(app, page)
    await expect(itsSession).toHaveClass(/\bcold\b/, { timeout: SHOWS_WITHIN_MS })
    await openInbox(page)
    await expectCards(page, ['The total is wrong'])

    await itsSession.click()
    await isReady()
    await startSessionIn(page, 'ws-a')
    await expect(itsSession).not.toHaveClass(/\bactive\b/)
    await openInbox(page)
    await expectCards(page, [])
    await showTab(page, 'closed')
    await expectCards(page, ['The total is wrong'])
    await expect(issue.locator('.ibx-dstat')).toContainText('On it: “Fix the total”')
    const itsTab = await itsSession.getAttribute('data-tab-id')
    const pressItsLink = async (): Promise<void> => {
      await issue.getByRole('button', { name: 'Open “Fix the total”' }).click()
      await expect(page.locator('.inbox-page')).toHaveCount(0)
      await expect(itsSession).toHaveClass(/\bactive\b/)
      await expect.poll(async () => (await shownCenterTerm(page))?.id).toBe(itsTab)
    }
    await pressItsLink()

    const beforeTheClear = await sessionInRow(page, itsSession)
    await runIn(page, centerTerm(page), '/clear')
    await untilTheRowHoldsANewSession(page, itsSession, beforeTheClear)
    await switchToRow(page, wsRows(page, 'ws-a'))
    await expect(itsSession).not.toHaveClass(/\bactive\b/)
    await openInbox(page)
    await showTab(page, 'closed')
    const shownSince = await everyDialogAndToastFromNowOn(page)
    await pressItsLink()
    expect(await shownSince()).toEqual([])
  })
})

test('an issue steps aside for the open pull request that will close it, and its card in Done says so; once that pull request is closed without merging, the issue is back', async ({
  env
}) => {
  const world = new GithubServer()
  world.issue(SHOP, 412, { by: DANA, title: 'The total is wrong', assignees: [BOB.login] })
  bobIsInTheInbox(env)

  await withBobOnGithub(env, world, async (page) => {
    await expectCards(page, ['The total is wrong'])

    const pull = world.pull(SHOP, 398, {
      by: DANA,
      title: 'Add up in cents',
      closes: [`${SHOP}#412`]
    })
    await expectCards(page, ['Add up in cents'])
    await showTab(page, 'closed')
    await expectCards(page, ['The total is wrong'])
    await expect(card(page, 'The total is wrong').locator('.ibx-dstat')).toContainText(
      'Pull request 398 takes care of it'
    )

    pull.closed = true
    pull.updatedAt = Date.now()
    await expectCards(page, ['Add up in cents'])
    await expect(card(page, 'Add up in cents').locator('.ibx-dstat')).toContainText('Closed')
    await showTab(page, 'needs-you')
    await expectCards(page, ['The total is wrong'])
  })
})

test('a repository switched off in Settings ▸ Inbox takes its cards away, those of my other workspace stay, and switched on it brings them back; turning the account off takes all away, and none of them goes to Done', async ({
  env
}) => {
  const world = new GithubServer()
  world.issue(SHOP, 412, { by: DANA, title: 'The total is wrong', assignees: [BOB.login] })
  world.issue(SHOP, 413, { by: DANA, title: 'The receipt is empty' })
  world.issue(TILL, 7, { by: DANA, title: 'The till is slow', assignees: [BOB.login] })
  bobIsInTheInbox(env)

  const all = ['The total is wrong', 'The receipt is empty', 'The till is slow']
  const nothingIsInDone = async (page: Page): Promise<void> => {
    await showTab(page, 'closed')
    await expect(page.getByText('Nothing finished in the last 7 days.')).toBeVisible()
    await showTab(page, 'needs-you')
  }

  await withBobOnGithub(
    env,
    world,
    async (page) => {
      await expectCards(page, all)
      await turnInTheInbox(page, SHOP, { on: false })
      await expectCards(page, ['The till is slow'])
      await nothingIsInDone(page)
      await turnInTheInbox(page, SHOP, { on: true })
      await expectCards(page, all)

      await turnInTheInbox(page, 'bob', { on: false })
      await expectCards(page, [])
      await nothingIsInDone(page)
    },
    { [TILL]: env.workspaces.a }
  )
})

test('a workspace folder that holds two repositories side by side, one of them a clone of my own copy with no remote called origin: each has its own switch in Settings ▸ Inbox, and one switched off takes its cards away; nothing of the original of my copy comes in, and a third clone that cannot be told is named under the list; “Work on it” on a card of the other asks once which account to use there, and starts the session in the workspace folder, told which folder inside it is about; the next card of that repository starts at once', async ({
  env
}) => {
  const STORE = 'acme/store'
  const MY_TILL = 'bob/till'
  const world = new GithubServer()
  world.issue(STORE, 11, { by: DANA, title: 'The shelf is empty', assignees: [BOB.login] })
  world.issue(STORE, 12, { by: DANA, title: 'The door sticks', assignees: [BOB.login] })
  world.issue(MY_TILL, 7, { by: DANA, title: 'The till is slow', assignees: [BOB.login] })
  world.issue(TILL, 8, { by: DANA, title: 'The first till is slow', assignees: [BOB.login] })
  cloneWithRemotes(path.join(env.workspaces.a, 'till'), { bob: MY_TILL, upstream: TILL })
  cloneWithRemotes(path.join(env.workspaces.a, 'kit'), { dana: 'dana-lee/kit', kim: 'kim-fox/kit' })
  bobIsInTheInbox(env)
  const startedIn = (): string[] => readCalls(env).map((call) => fs.realpathSync(call.cwd))
  const outer = fs.realpathSync(env.workspaces.a)

  await withBobOnGithub(
    env,
    world,
    async (page) => {
      await expectCards(page, ['The shelf is empty', 'The door sticks', 'The till is slow'])
      await expect(await openInboxSettings(page)).toContainText(
        'Not in the list: ws-a/kit. It has several remotes'
      )
      await closeSettings(page)
      await turnInTheInbox(page, MY_TILL, { on: false })
      await expectCards(page, ['The shelf is empty', 'The door sticks'])
      await turnInTheInbox(page, STORE, { on: false })
      await expectCards(page, [])
      await turnInTheInbox(page, STORE, { on: true })
      await expectCards(page, ['The shelf is empty', 'The door sticks'])

      const shelf = card(page, 'The shelf is empty')
      await shelf.getByRole('button', { name: 'Work on it' }).click()
      await expect(shelf).toContainText('Start the session in which workspace?')
      await expect(shelf.locator('.ibx-places').getByRole('button')).toHaveText(['ws-a'])
      await shelf.getByRole('button', { name: 'Always use bob in ws-a/store' }).click()
      expect(startedIn()).toEqual([])
      await shelf.getByRole('button', { name: 'Start', exact: true }).click()
      await expect
        .poll(startedIn, { timeout: A_STARTED_SESSION_LOGS_ITS_LAUNCH_WITHIN_MS })
        .toEqual([outer])
      const [{ firstPrompt }] = readCalls(env)
      expect(firstPrompt).toContain('11')
      expect(firstPrompt).toContain('folder store')
      await expect(wsRows(page, 'ws-a')).toHaveCount(1)
      await expectCards(page, ['The door sticks'])

      await card(page, 'The door sticks').getByRole('button', { name: 'Work on it' }).click()
      await expect
        .poll(startedIn, { timeout: A_STARTED_SESSION_LOGS_ITS_LAUNCH_WITHIN_MS })
        .toEqual([outer, outer])
    },
    { [STORE]: path.join(env.workspaces.a, 'store') }
  )
})
