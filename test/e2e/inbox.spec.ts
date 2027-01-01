import fs from 'fs'
import path from 'path'
import type { Page } from '@playwright/test'
import {
  test,
  expect,
  clickOsNotification,
  launchApp,
  osOutlets,
  ownerWatchesTheWindow,
  quitAndClose
} from './helpers/app'
import { installCodex, seedSettings, type E2EEnv } from './helpers/env'
import { FAKE_BOT_ID, startFakeDiscord } from './helpers/fakeDiscord'
import { codexCalls, codexPromptsSent, fakeCodexLog, type CodexWireLine } from './helpers/codex'
import {
  centerTerm,
  FAKE_STARTUP_REPLY,
  readCalls,
  runIn,
  startSessionIn,
  terminalText,
  waitBooted,
  waitConductorStarted,
  waitForCalls,
  wsRows
} from './helpers/p1'
import {
  REMOTE_WS_NAME,
  addRemoteWorkspace,
  installFakeRemote,
  killFakeRemote
} from './helpers/remote'

const ONE_TURN_AND_SOME_MS = 10_000
const NEW_SESSION_STARTS_MS = 30_000
const A_WOKEN_BUTLER_TYPES_OR_POSTS_WITHIN_MS = 2_000

function inboxCard(page: Page, title: string | RegExp) {
  return page.locator('.inbox-page .ibx-item', {
    has: page.locator('.ibx-what', { hasText: title })
  })
}

async function openInbox(page: Page): Promise<void> {
  await page.locator('.ibx-entry').click()
  await expect(page.locator('.inbox-page')).toBeVisible()
}

async function showDone(page: Page): Promise<void> {
  await page.locator('.ibx-seg button[data-tab="closed"]').click()
}

test('two-state Inbox: posting a card with koloft inbox post, pressing its button starts a new session immediately with no undo delay, moves it to Done with an Open link, and respects reduced motion', async ({
  page,
  env
}, testInfo) => {
  await waitBooted(page)
  await startSessionIn(page, 'ws-a')
  const row = wsRows(page, 'ws-a').first()
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 15_000 })
  const tabId = (await row.getAttribute('data-tab-id')) as string

  const card = JSON.stringify({
    title: 'Pull request 8 is ready to merge',
    level: 'high',
    blocks: [
      { type: 'quote', who: 'Reviewer', text: 'DO NOT COPY INTO PROMPT' },
      { type: 'input', id: 'note', placeholder: 'Anything to add?' }
    ],
    actions: [
      {
        id: 'merge',
        label: 'Merge it',
        style: 'main',
        takes: ['note'],
        run: {
          type: 'new-session',
          name: 'Merge PR 8',
          task: 'Merge PR 8. Owner note: {answer:note}'
        }
      }
    ]
  })

  await runIn(page, centerTerm(page), `/koloft inbox post pr-8 -- '${card}'`)
  await expect
    .poll(() => terminalText(page, tabId), { timeout: 15_000 })
    .toContain('Added card pr-8.')
  await expect(page.locator('.ibx-entry .ibx-count')).toHaveText('1')
  await expect(page.locator('.ibx-entry .ws-tab-sub')).toHaveText('1 needs you · 1 high')

  await runIn(
    page,
    centerTerm(page),
    `/koloft inbox post below -- '{"title":"The card below","level":"low"}'`
  )
  await expect
    .poll(() => terminalText(page, tabId), { timeout: 15_000 })
    .toContain('Added card below.')

  await openInbox(page)
  await expect(page.locator('.ibx-seg button')).toHaveCount(2)
  await expect(page.locator('.ibx-seg button[data-tab="in-progress"]')).toHaveCount(0)
  await expect(page.locator('.inbox-page .ibx-dots')).toHaveCount(0)

  const shown = inboxCard(page, 'Pull request 8 is ready to merge')
  await expect(shown.locator('.ibx-lvp')).toHaveText('High')
  await expect(shown.locator('.ibx-dismiss')).toBeVisible()
  await expect(inboxCard(page, 'The card below')).toBeVisible()

  const orb = page.locator('.inbox-page .ibx-top .ibx-orb')
  const edge = shown.locator('.ibx-focus-edge')
  const turning = (): Promise<number[]> =>
    Promise.all(
      [orb, edge].map((part) => part.evaluate((el) => el.getAnimations({ subtree: true }).length))
    )
  expect(await turning()).toEqual([1, 1])
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect.poll(turning).toEqual([0, 0])

  await shown.locator('.ibx-input').fill('squash please')
  await page.screenshot({ path: testInfo.outputPath('inbox-page.png') })
  await shown.locator('.ibx-btn', { hasText: 'Merge it' }).click()
  await expect(page.locator('.ibx-undo')).toHaveCount(0)

  const calls = await waitForCalls(env, 2, NEW_SESSION_STARTS_MS)
  const prompt = calls[1].firstPrompt ?? calls[1].argv.join(' ')
  expect(prompt).toContain('Merge PR 8. Owner note: «squash please»')
  expect(prompt).not.toContain('DO NOT COPY INTO PROMPT')
  expect(prompt).not.toContain('koloft inbox move')

  await expect(shown).toHaveCount(0)
  await showDone(page)
  const doneRow = inboxCard(page, 'Pull request 8 is ready to merge')
  await expect(doneRow.locator('.ibx-dstat')).toContainText('Handed to “Merge PR 8”')
  const openLink = doneRow.locator('.ibx-link', { hasText: /Open “Merge PR 8”/ })
  await expect(openLink).toBeVisible()
  await openLink.click()
  await expect(page.locator('.inbox-page')).toHaveCount(0)
  await expect(
    wsRows(page, 'ws-a').filter({ has: page.locator('.ws-tab-title', { hasText: 'Merge PR 8' }) })
  ).toHaveClass(/\bactive\b/, { timeout: 15_000 })
})

test('settings link opens the requested Settings pane, and Dismiss in the card header moves a card straight to Done', async ({
  page
}) => {
  await waitBooted(page)
  await startSessionIn(page, 'ws-a')
  const row = wsRows(page, 'ws-a').first()
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 15_000 })
  const tabId = (await row.getAttribute('data-tab-id')) as string

  const card = JSON.stringify({
    title: 'Account needs attention',
    level: 'high',
    links: [{ label: 'Open account settings', to: { type: 'settings', pane: 'accounts' } }]
  })
  await runIn(page, centerTerm(page), `/koloft inbox post acct-1 -- '${card}'`)
  await expect
    .poll(() => terminalText(page, tabId), { timeout: 15_000 })
    .toContain('Added card acct-1.')

  await openInbox(page)
  const shown = inboxCard(page, 'Account needs attention')
  await shown.locator('.ibx-link', { hasText: 'Open account settings' }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await expect(settings).toBeVisible()
  await expect(settings.getByRole('tab', { selected: true })).toHaveText('Accounts')
  await page.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)

  await shown.locator('.ibx-dismiss').click()
  await expect(shown).toHaveCount(0)
  await showDone(page)
  await expect(inboxCard(page, 'Account needs attention').locator('.ibx-dstat')).toContainText(
    'Dismissed'
  )
})

test('Inbox menus (More ▾, Sort and Source) close on Escape and outside click', async ({
  page
}) => {
  await waitBooted(page)
  await startSessionIn(page, 'ws-a')
  const row = wsRows(page, 'ws-a').first()
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 15_000 })
  const tabId = (await row.getAttribute('data-tab-id')) as string

  const run = (task: string) => ({ type: 'new-session', task })
  const card = JSON.stringify({
    title: 'Pull request 9 has four actions',
    level: 'normal',
    actions: [
      { id: 'a1', label: 'Merge', style: 'main', run: run('Merge') },
      { id: 'a2', label: 'Rebase', run: run('Rebase') },
      { id: 'a3', label: 'Comment', run: run('Comment') },
      { id: 'a4', label: 'Close', run: run('Close') }
    ]
  })
  await runIn(page, centerTerm(page), `/koloft inbox post pr-9 -- '${card}'`)
  await expect
    .poll(() => terminalText(page, tabId), { timeout: 15_000 })
    .toContain('Added card pr-9.')
  await runIn(
    page,
    centerTerm(page),
    `/koloft inbox post pr-10 -- '{"title":"Pull request 10","level":"low"}'`
  )
  await expect
    .poll(() => terminalText(page, tabId), { timeout: 15_000 })
    .toContain('Added card pr-10.')

  await openInbox(page)
  const shown = inboxCard(page, 'Pull request 9 has four actions')
  const opened = page.locator('.inbox-page .ibx-menu, .inbox-page .ibx-pop')

  for (const trigger of [
    shown.locator('.ibx-btn', { hasText: 'More' }),
    page.locator('.ibx-pill', { hasText: 'Sort' }),
    page.locator('.ibx-pill', { hasText: 'Source' })
  ]) {
    await trigger.click()
    await expect(opened).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(opened).toHaveCount(0)
  }

  await shown.locator('.ibx-btn', { hasText: 'More' }).click()
  await expect(opened).toHaveCount(1)
  await inboxCard(page, 'Pull request 10').locator('.ibx-btn', { hasText: 'Open' }).click()
  await expect(opened).toHaveCount(0)
})

test('a button that fails to start a session leaves the card in Needs you with a red error bar, keeps the owner’s typed input, and retries cleanly', async ({
  env
}) => {
  seedSettings(env, {
    hintsOff: true,
    sessionMethods: {
      defaultBackend: 'claude',
      enabled: { claude: true, codex: false, agy: false }
    }
  })
  installCodex(env)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const row = wsRows(page, 'ws-a').first()
    await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 15_000 })
    const tabId = (await row.getAttribute('data-tab-id')) as string

    const card = JSON.stringify({
      title: 'Run with Codex',
      level: 'high',
      blocks: [{ type: 'input', id: 'note', placeholder: 'Extra instruction' }],
      actions: [
        {
          id: 'run',
          label: 'Start Codex',
          style: 'main',
          takes: ['note'],
          run: { type: 'new-session', backend: 'codex', task: 'Do it: {answer:note}' }
        }
      ]
    })
    await runIn(page, centerTerm(page), `/koloft inbox post codex-task -- '${card}'`)
    await expect
      .poll(() => terminalText(page, tabId), { timeout: 15_000 })
      .toContain('Added card codex-task.')

    await openInbox(page)
    const shown = inboxCard(page, 'Run with Codex')
    await shown.locator('.ibx-input').fill('keep my note')
    await shown.locator('.ibx-btn', { hasText: 'Start Codex' }).click()
    await expect(shown.locator('.ibx-note.failed')).toBeVisible({ timeout: 10_000 })
    await expect(shown.locator('.ibx-input')).toHaveValue('keep my note')

    await page.evaluate(() =>
      window.api.settings.set({
        sessionMethods: {
          defaultBackend: 'claude',
          enabled: { claude: true, codex: true, agy: false }
        }
      })
    )
    await shown.locator('.ibx-note.failed button', { hasText: 'Try again' }).click()
    await expect.poll(() => codexCalls(env).length, { timeout: NEW_SESSION_STARTS_MS }).toBe(1)
    await expect(shown).toHaveCount(0)
    await showDone(page)
    await expect(inboxCard(page, 'Run with Codex').locator('.ibx-dstat')).toContainText(
      'Handed to “Codex”'
    )
  } finally {
    await quitAndClose(app)
  }
})

test('a card button with no backend specified uses the owner’s default agent from Settings (X8), and the words typed above it, digits too, reach that session after the button’s own task', async ({
  env
}) => {
  installCodex(env)
  seedSettings(env, {
    hintsOff: true,
    sessionMethods: {
      defaultBackend: 'codex',
      enabled: { claude: true, codex: true, agy: false }
    }
  })
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await startSessionIn(page, 'ws-a', { method: 'Claude' })
    const row = wsRows(page, 'ws-a').first()
    await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 15_000 })
    const tabId = (await row.getAttribute('data-tab-id')) as string

    const card = JSON.stringify({
      title: 'Follow up with default tool',
      level: 'normal',
      actions: [
        {
          id: 'go',
          label: 'Run follow-up',
          style: 'main',
          run: { type: 'new-session', task: 'Follow up now' }
        }
      ]
    })
    await runIn(page, centerTerm(page), `/koloft inbox post def-1 -- '${card}'`)
    await expect
      .poll(() => terminalText(page, tabId), { timeout: 15_000 })
      .toContain('Added card def-1.')

    const claudeBefore = readCalls(env).length
    await openInbox(page)
    const shown = inboxCard(page, 'Follow up with default tool')
    const words = 'check 1 more time, then 2 more'
    const box = shown.getByPlaceholder('Anything to add? (optional)')
    await box.pressSequentially(words)
    await expect(box).toHaveValue(words)
    await shown.locator('.ibx-btn', { hasText: 'Run follow-up' }).click()
    await expect.poll(() => codexCalls(env).length, { timeout: NEW_SESSION_STARTS_MS }).toBe(1)
    await expect
      .poll(() => codexPromptsSent(fakeCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')), {
        timeout: NEW_SESSION_STARTS_MS
      })
      .toEqual([expect.stringMatching(new RegExp(`Follow up now[\\s\\S]*${words}`))])
    expect(readCalls(env).length).toBe(claudeBefore)
  } finally {
    await quitAndClose(app)
  }
})

test('the sidebar Inbox edge stays still while nothing new arrives, turns once when a card comes in, then rests again — and a reload with that card still waiting does not turn it', async ({
  app,
  page,
  env
}) => {
  const entry = page.locator('.ibx-entry')
  const turning = (): Promise<number> =>
    entry.evaluate(
      (el) =>
        el.getAnimations({ subtree: true }).filter((a) => !(a instanceof CSSTransition)).length
    )
  await waitBooted(page)
  await ownerWatchesTheWindow(app, env)
  await startSessionIn(page, 'ws-a')
  const row = wsRows(page, 'ws-a').first()
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 15_000 })
  const tabId = (await row.getAttribute('data-tab-id')) as string
  expect(await turning()).toBe(0)

  await runIn(
    page,
    centerTerm(page),
    `/koloft inbox post new-one -- '{"title":"Look at this","level":"normal"}'`
  )
  await expect.poll(() => terminalText(page, tabId), { timeout: 15_000 }).toContain('Added card')
  await expect(page.locator('.ibx-entry .ibx-count')).toHaveText('1')
  await expect.poll(turning).toBe(1)
  await expect.poll(turning, { timeout: ONE_TURN_AND_SOME_MS }).toBe(0)

  await page.reload()
  await waitBooted(page)
  await expect(page.locator('.ibx-entry .ibx-count')).toHaveText('1')
  expect(await turning()).toBe(0)
})

test('a session on another machine posts a card with koloft inbox, tagged with that machine', async ({
  env
}) => {
  installFakeRemote(env)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await addRemoteWorkspace(page, env)
    await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
    const row = wsRows(page, REMOTE_WS_NAME).first()
    await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
    const card = JSON.stringify({ title: 'Built on the machine', level: 'low' })
    await runIn(page, centerTerm(page), `/koloft inbox post built -- '${card}'`)
    await openInbox(page)
    const shown = inboxCard(page, 'Built on the machine')
    await expect(shown.locator('.ibx-lvp')).toHaveText('Low', { timeout: 30_000 })
    await expect(shown.locator('.ibx-tag')).toContainText(/Koloft · \S+ · \S+/)
    await expect(page.locator('.ibx-entry .ibx-count')).toHaveCount(0)
  } finally {
    killFakeRemote(env)
    await quitAndClose(app)
  }
})

test('migrates a v1 inbox.json to v2 on launch: drops legacy session-signal and in-progress cards, closes legacy session-action cards on update, and keeps new-session cards', async ({
  env
}) => {
  const now = Date.now()
  fs.mkdirSync(env.userData, { recursive: true })
  fs.writeFileSync(
    path.join(env.userData, 'inbox.json'),
    JSON.stringify({
      cards: [
        {
          id: 'c1',
          source: 'koloft',
          sourceName: 'Koloft',
          key: 'ask:s1:1',
          postedBy: null,
          title: 'Legacy ask card',
          level: 'high',
          state: 'needs-you',
          createdAt: now - 1000,
          stateSince: now - 1000,
          blocks: [],
          actions: [],
          links: []
        },
        {
          id: 'c2',
          source: 'koloft',
          sourceName: 'Koloft',
          key: 'prog-1',
          postedBy: 's1',
          title: 'Legacy in-progress card',
          level: 'normal',
          state: 'in-progress',
          createdAt: now - 1000,
          stateSince: now - 1000,
          blocks: [],
          actions: [],
          links: []
        },
        {
          id: 'c3',
          source: 'koloft',
          sourceName: 'Koloft',
          key: 'sess-btn',
          postedBy: 's1',
          title: 'Legacy session button card',
          level: 'normal',
          state: 'needs-you',
          createdAt: now - 1000,
          stateSince: now - 1000,
          blocks: [],
          actions: [
            { id: 'go', label: 'Send', run: { type: 'session', session: 'card', message: 'hi' } }
          ],
          links: []
        },
        {
          id: 'c4',
          source: 'koloft',
          sourceName: 'Koloft',
          key: 'keep-me',
          postedBy: 's1',
          title: 'Kept new-session card',
          level: 'normal',
          state: 'needs-you',
          createdAt: now - 1000,
          stateSince: now - 1000,
          blocks: [],
          actions: [
            {
              id: 'go',
              label: 'Start',
              run: { type: 'new-session', workspace: env.workspaces.a, task: 'Run it' }
            }
          ],
          links: []
        }
      ]
    })
  )
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await openInbox(page)
    await expect(inboxCard(page, 'Kept new-session card')).toBeVisible()
    await expect(inboxCard(page, 'Legacy ask card')).toHaveCount(0)
    await expect(inboxCard(page, 'Legacy in-progress card')).toHaveCount(0)
    await expect(inboxCard(page, 'Legacy session button card')).toHaveCount(0)

    await showDone(page)
    await expect(inboxCard(page, 'Legacy session button card').locator('.ibx-dstat')).toContainText(
      'Closed on update'
    )
  } finally {
    await quitAndClose(app)
  }
})

test('High card notifications route by focus, click opens and focuses the exact card, Dock badge counts only open High cards, and dismissing retracts stale notifications', async ({
  app,
  page,
  env
}) => {
  await waitBooted(page)
  await startSessionIn(page, 'ws-a')
  const row = wsRows(page, 'ws-a').first()
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 15_000 })
  const tabId = (await row.getAttribute('data-tab-id')) as string

  await runIn(
    page,
    centerTerm(page),
    `/koloft inbox post norm-1 -- '{"title":"Routine update","level":"normal"}'`
  )
  await expect
    .poll(() => terminalText(page, tabId), { timeout: 15_000 })
    .toContain('Added card norm-1.')
  expect((await osOutlets(app)).notifications.some((n) => n.title === 'Routine update')).toBe(false)
  expect((await osOutlets(app)).dockBadge).toBe('')

  await runIn(
    page,
    centerTerm(page),
    `/koloft inbox post high-1 -- '{"title":"First urgent item","level":"high"}'`
  )
  await expect
    .poll(() => terminalText(page, tabId), { timeout: 15_000 })
    .toContain('Added card high-1.')

  await runIn(
    page,
    centerTerm(page),
    `/koloft inbox post high-2 -- '{"title":"Second urgent item","level":"high"}'`
  )
  await expect
    .poll(() => terminalText(page, tabId), { timeout: 15_000 })
    .toContain('Added card high-2.')

  await expect.poll(async () => (await osOutlets(app)).dockBadge, { timeout: 10_000 }).toBe('2')
  const outletsAfterTwo = await osOutlets(app)
  expect(
    outletsAfterTwo.notifications.some(
      (n) => n.title === 'Second urgent item' && n.body === 'Koloft · ws-a'
    )
  ).toBe(true)

  await runIn(
    page,
    centerTerm(page),
    `/koloft inbox post high-drop -- '{"title":"Temporary alert","level":"high"}'`
  )
  await expect.poll(async () => (await osOutlets(app)).dockBadge, { timeout: 10_000 }).toBe('3')
  expect(
    (await osOutlets(app)).inNotificationCenter.some((n) => n.title === 'Temporary alert')
  ).toBe(true)
  await runIn(
    page,
    centerTerm(page),
    `/koloft inbox post high-drop -- '{"title":"Temporary alert","level":"normal"}'`
  )
  await expect.poll(async () => (await osOutlets(app)).dockBadge, { timeout: 10_000 }).toBe('2')
  expect(
    (await osOutlets(app)).inNotificationCenter.some((n) => n.title === 'Temporary alert')
  ).toBe(false)

  expect(await page.locator('.inbox-page').count()).toBe(0)
  expect(await clickOsNotification(app, 'Second urgent item')).toBe(true)
  await expect(page.locator('.inbox-page')).toBeVisible({ timeout: 10_000 })
  await expect(inboxCard(page, 'Second urgent item')).toHaveClass(/\bfocus\b/, { timeout: 10_000 })

  await inboxCard(page, 'First urgent item').locator('.ibx-dismiss').click()
  await expect.poll(async () => (await osOutlets(app)).dockBadge, { timeout: 10_000 }).toBe('1')
  expect(
    (await osOutlets(app)).inNotificationCenter.some((n) => n.title === 'First urgent item')
  ).toBe(false)

  await ownerWatchesTheWindow(app, env)
  await row.click()
  await expect(page.locator('.inbox-page')).toHaveCount(0)
  await expect(centerTerm(page)).toBeVisible()
  const notifCountBeforeFocused = (await osOutlets(app)).notifications.length
  await runIn(
    page,
    centerTerm(page),
    `/koloft inbox post high-3 -- '{"title":"Focused urgent item","level":"high"}'`
  )
  await expect
    .poll(() => terminalText(page, tabId), { timeout: 15_000 })
    .toContain('Added card high-3.')
  await expect.poll(async () => (await osOutlets(app)).dockBadge, { timeout: 10_000 }).toBe('2')
  expect((await osOutlets(app)).notifications.length).toBe(notifCountBeforeFocused)
})

test('a scheduled task that could not start puts up a High card, which leaves once a run of it starts; one that missed its time runs by itself and puts up none', async ({
  env
}) => {
  test.setTimeout(150_000)
  fs.mkdirSync(env.userData, { recursive: true })
  const HOUR = 60 * 60_000
  const past = new Date(Date.now() - 2 * HOUR)
  const missedHHMM = `${String(past.getHours()).padStart(2, '0')}:${String(past.getMinutes()).padStart(2, '0')}`
  seedSettings(env, {
    hintsOff: true,
    sessionMethods: {
      defaultBackend: 'claude',
      enabled: { claude: false, codex: true, agy: false }
    }
  })
  installCodex(env)
  fs.writeFileSync(
    path.join(env.userData, 'cron.json'),
    JSON.stringify({
      version: 1,
      jobs: [
        {
          id: 'job-fail',
          workspacePath: env.workspaces.a,
          name: 'Nightly check',
          task: 'Run nightly checks',
          backend: 'claude',
          schedule: { kind: 'after', n: 1, unit: 'minutes' },
          waitFrom: Date.now() - 5 * 60_000,
          permission: 'same',
          enabled: true,
          createdAt: Date.now() - 10 * 60_000,
          history: []
        },
        {
          id: 'job-miss',
          workspacePath: env.workspaces.a,
          name: 'Morning sync',
          task: 'Sync morning updates',
          backend: 'codex',
          schedule: { kind: 'daily', at: missedHHMM },
          permission: 'same',
          enabled: true,
          createdAt: Date.now() - 24 * HOUR,
          timesCheckedUntil: Date.now() - 3 * HOUR,
          history: []
        }
      ]
    })
  )

  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await openInbox(page)

    const failCard = inboxCard(page, 'Scheduled task “Nightly check” could not start')
    await expect(failCard).toBeVisible({ timeout: 30_000 })
    await expect(failCard.locator('.ibx-lvp')).toHaveText('High')
    await expect.poll(() => codexCalls(env).length, { timeout: NEW_SESSION_STARTS_MS }).toBe(1)
    await expect(inboxCard(page, /Morning sync/)).toHaveCount(0)
    await expect.poll(async () => (await osOutlets(app)).dockBadge, { timeout: 10_000 }).toBe('1')
    expect(
      (await osOutlets(app)).notifications.some(
        (n) =>
          n.title === 'Scheduled task “Nightly check” could not start' &&
          n.body === 'Scheduled tasks · ws-a'
      )
    ).toBe(true)

    await page.evaluate(() =>
      window.api.settings.set({
        sessionMethods: {
          defaultBackend: 'claude',
          enabled: { claude: true, codex: true, agy: false }
        }
      })
    )

    await page.evaluate(() => window.api.cron.runNow('job-fail'))
    await waitForCalls(env, 1, NEW_SESSION_STARTS_MS)
    await expect(failCard).toHaveCount(0, { timeout: 20_000 })
    await expect.poll(async () => (await osOutlets(app)).dockBadge, { timeout: 10_000 }).toBe('')
    expect(
      (await osOutlets(app)).inNotificationCenter.some(
        (n) => n.title === 'Scheduled task “Nightly check” could not start'
      )
    ).toBe(false)

    await showDone(page)
    await expect(
      inboxCard(page, 'Scheduled task “Nightly check” could not start').locator('.ibx-dstat')
    ).toContainText('Started')
  } finally {
    await quitAndClose(app)
  }
})

test('when the owner is away, a High Inbox card posts a buttonless alert card to the Discord butler channel without waking the butler', async ({
  env
}) => {
  test.setTimeout(120_000)
  const CHANNEL = '222'
  seedSettings(env, {
    hintsOff: true,
    assist: { backend: 'claude' },
    discord: {
      userId: '555',
      userName: 'letian',
      channel: { guildId: '111', channelId: CHANNEL, name: 'koloft-all' }
    }
  })
  const fake = await startFakeDiscord(env)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await expect.poll(() => fake.identifies, { timeout: 20_000 }).toBe(1)
    await waitConductorStarted(env, 60_000)
    await expect
      .poll(() => fake.posted.map((p) => [p.channelId, p.content]), { timeout: 30_000 })
      .toEqual([[CHANNEL, FAKE_STARTUP_REPLY]])
    const typedBeforeTheAlert = fake.typing.length

    await startSessionIn(page, 'ws-a')
    const row = wsRows(page, 'ws-a').first()
    await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 15_000 })
    const tabId = (await row.getAttribute('data-tab-id')) as string

    await runIn(
      page,
      centerTerm(page),
      `/koloft inbox post quiet-norm -- '{"title":"Low key update","level":"normal"}'`
    )
    await expect
      .poll(() => terminalText(page, tabId), { timeout: 15_000 })
      .toContain('Added card quiet-norm.')

    await runIn(
      page,
      centerTerm(page),
      `/koloft inbox post urgent-disc -- '{"title":"Deploy blocked on review","level":"high"}'`
    )
    await expect
      .poll(() => terminalText(page, tabId), { timeout: 15_000 })
      .toContain('Added card urgent-disc.')

    await expect
      .poll(
        () =>
          fake.posted.filter(
            (p) =>
              p.channelId === CHANNEL &&
              p.card === true &&
              p.content.includes('**Inbox · High** · Koloft')
          ).length,
        { timeout: 15_000 }
      )
      .toBe(1)

    const alert = fake.posted.find(
      (p) =>
        p.channelId === CHANNEL &&
        p.card === true &&
        p.content.includes('**Inbox · High** · Koloft')
    )!
    expect(alert.buttons).toEqual([])
    expect(alert.content).toContain('Deploy blocked on review')
    expect(alert.content).toContain('ws-a')

    fake.say({ id: FAKE_BOT_ID, username: 'koloft-bot', bot: true }, alert.content, {
      channelId: CHANNEL
    })
    await page.waitForTimeout(A_WOKEN_BUTLER_TYPES_OR_POSTS_WITHIN_MS)
    expect(fake.posted.map((p) => p.content)).toEqual([FAKE_STARTUP_REPLY, alert.content])
    expect(fake.typing.length).toBe(typedBeforeTheAlert)
  } finally {
    await quitAndClose(app)
    await fake.close()
  }
})
