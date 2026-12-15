import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Locator, Page } from '@playwright/test'
import {
  test,
  expect,
  clickOsNotification,
  launchApp,
  osOutlets,
  quitAndClose
} from './helpers/app'
import { E2E_CLAUDE_ACCOUNT, addKeychainEntry, seedSettings, type E2EEnv } from './helpers/env'
import { closeSettings, openConnectorsPane } from './helpers/extensions'
import { browserSurface, guestByUrl, newWebTab, typeInAddressBar } from './helpers/browser'
import { startFakeDiscord } from './helpers/fakeDiscord'
import {
  shownCenterTerm,
  startSessionIn,
  switchToRow,
  terminalText,
  termIds,
  waitBooted,
  waitConductorStarted,
  wsRows
} from './helpers/p1'
import {
  SETUP_STEP_MS,
  clickConnectAccountAgain,
  connectAccountFromSettings,
  koloftIn,
  setupBanner,
  setupLaunches,
  setupTabIds,
  startSetupFrom,
  typeInTab,
  useTestConnector,
  whatTheTabAsksTheOwner
} from './helpers/connectorSetup'
import { connectorKeyAskSummary } from '../../src/main/connectors/connectorSetupHost'
import { attentionReason } from '../../src/shared/types'
import {
  CONNECTOR_SETUP_ONLY_REFUSAL,
  NO_AI_ACCOUNT_SETUP_MESSAGE,
  connectorPasteModalTitle,
  reconnectIdentityMismatchMessage,
  type ConnectorStoreFile
} from '../../src/core/connector'
import { TEST_CONNECTOR_ID } from '../../src/main/connectors/testConnector'
import { connectorKeychainService } from '../../src/shared/types'

test.setTimeout(240_000)

const E2E_APP_NAME = 'koloft-dev'
const SERVICE = 'Test Service'
const ADD_TITLE = connectorPasteModalTitle(SERVICE, 'add')
const KEY_ASK = connectorKeyAskSummary(SERVICE)
const ASKING_REASON = attentionReason({ kind: 'approval' })
const DISCORD_CHANNEL = '222'
const KOLOFT_LOOKS_AGAIN_AFTER_MS = 500
const BUTLER_STARTS_MS = 90_000

const secretMarker = (what: string): string =>
  `${what}${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
const testKey = (identity: string, secret: string): string => `test-key:${identity}:${secret}`
const squeezed = (text: string): string => text.replace(/\s+/g, '')

const connectorStore = (env: E2EEnv): ConnectorStoreFile =>
  JSON.parse(fs.readFileSync(path.join(env.userData, 'connectors.json'), 'utf8'))
const keychain = (env: E2EEnv): string => fs.readFileSync(env.keychainFile, 'utf8')

const everyLaunchTheAgentsGot = (env: E2EEnv): string =>
  [env.claudeCalls, path.join(env.home, 'fake-claude-print-calls.jsonl')]
    .filter((f) => fs.existsSync(f))
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n')

async function expectNoAgentWasHandedIt(page: Page, env: E2EEnv, secret: string): Promise<void> {
  const ids = await termIds(page)
  const everyScreenWithEveryKoloftReply = await Promise.all(ids.map((id) => terminalText(page, id)))
  expect(squeezed(everyScreenWithEveryKoloftReply.join('\n'))).not.toContain(secret)
  expect(everyLaunchTheAgentsGot(env)).not.toContain(secret)
  expect(fs.readFileSync(path.join(env.userData, 'connectors.json'), 'utf8')).not.toContain(secret)
}

const pasteDialog = (page: Page, name: string = ADD_TITLE): Locator =>
  page.getByRole('dialog', { name })

async function dialogSitsOverTab(dialog: Locator, tabId: string): Promise<boolean> {
  return dialog.evaluate((d, t) => {
    const terms = (window as unknown as { __koloftTerms: Record<string, { element?: Element }> })
      .__koloftTerms
    const wrap = terms[t]?.element?.closest('.term-wrap')
    return !!wrap && wrap.contains(d)
  }, tabId)
}

async function waitForTheSetupTabsWorkbenchToOpenLikeAnySessions(
  page: Page,
  setupTab: string
): Promise<void> {
  await expect
    .poll(async () => (await shownCenterTerm(page))?.id, { timeout: SETUP_STEP_MS })
    .toBe(setupTab)
  await expect(page.locator('.wb-col:not(.off)')).toHaveCount(1, { timeout: SETUP_STEP_MS })
  await expect(browserSurface(page)).toBeVisible()
}

async function submitKey(dialog: Locator, key: string): Promise<void> {
  await dialog.locator('input[type="password"]').fill(key)
  await dialog.getByRole('button', { name: 'Save key' }).click()
}

function serve(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(handler)
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections()
            server.close(() => done())
          })
      })
    })
  })
}

test.describe('Connecting an outside service account through a setup tab, with the key never shown to an AI', () => {
  test('Connect account opens a setup tab with its banner; only that tab may run connector-setup; its paste dialog sits over its own terminal, refuses a wrong key keeping the keys in the field, saves the right one to the Keychain, and the agent hears only the account; Close setup tab ends it', async ({
    env
  }) => {
    useTestConnector(env)
    const secret = secretMarker('PASTEDKEY')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      const plainTab = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
      const refusal = await koloftIn(page, plainTab, 'connector-setup status')
      expect(squeezed(refusal)).toContain(squeezed(CONNECTOR_SETUP_ONLY_REFUSAL))
      expect(refusal).toContain('koloft exit=1')

      const setupTab = await connectAccountFromSettings(page)
      await expect(setupBanner(page)).toContainText(ADD_TITLE)
      expect(await koloftIn(page, setupTab, 'connector-setup status')).toContain('koloft exit=0')

      await typeInTab(page, setupTab, '/koloft connector-setup ask-paste')
      const dialog = pasteDialog(page)
      await expect(dialog).toBeVisible({ timeout: SETUP_STEP_MS })
      expect(await dialogSitsOverTab(dialog, setupTab)).toBe(true)
      const field = dialog.locator('input[type="password"]')
      await expect(field).toBeFocused()

      await submitKey(dialog, 'not-a-test-key')
      await expect(dialog.getByRole('alert')).toBeVisible({ timeout: SETUP_STEP_MS })
      await expect(dialog).toBeVisible()
      await expect(field).toBeFocused()
      expect(keychain(env)).not.toContain('not-a-test-key')

      await submitKey(dialog, testKey('alice@acme.test', secret))
      await expect(dialog).toHaveCount(0, { timeout: SETUP_STEP_MS })
      await expect
        .poll(() => terminalText(page, setupTab), { timeout: SETUP_STEP_MS })
        .toMatch(/alice@acme\.test[\s\S]*koloft exit=0/)
      expect(keychain(env)).toContain(secret)
      expect(connectorStore(env).accounts.map((a) => a.label)).toEqual(['alice@acme.test'])
      await expect(setupBanner(page)).toContainText('alice@acme.test')
      expect(await koloftIn(page, setupTab, 'connector-setup done')).toContain('koloft exit=0')
      await expectNoAgentWasHandedIt(page, env, secret)

      await setupBanner(page).getByRole('button', { name: 'Close setup tab' }).click()
      await expect.poll(() => termIds(page), { timeout: SETUP_STEP_MS }).not.toContain(setupTab)
      expect(await setupTabIds(page)).toEqual([])
      await expect(setupBanner(page)).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('the paste dialog leaves the keys in a web page field the owner is typing in and takes them once the owner clicks it; cancelling tells the agent; asked while the owner looks at another session, it never shows over that session', async ({
    env
  }) => {
    useTestConnector(env)
    const form = path.join(env.workspaces.a, 'form.html')
    fs.writeFileSync(form, '<input id="q">')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      const plainTab = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
      const setupTab = await connectAccountFromSettings(page)

      await waitForTheSetupTabsWorkbenchToOpenLikeAnySessions(page, setupTab)
      await newWebTab(page)
      await typeInAddressBar(page, `file://${form}`)
      const guest = await guestByUrl(app, 'form.html')
      await guest.locator('#q').click({ timeout: 20_000 })
      const keysAt = (): Promise<string | undefined> =>
        page.evaluate(() => document.activeElement?.tagName)
      await expect.poll(keysAt).toBe('WEBVIEW')

      await typeInTab(page, setupTab, '/koloft connector-setup ask-paste')
      const dialog = pasteDialog(page)
      await expect(dialog).toBeVisible({ timeout: SETUP_STEP_MS })
      expect(await keysAt()).toBe('WEBVIEW')
      await dialog.locator('.field-hint').first().click()
      await expect(dialog.locator('input[type="password"]')).toBeFocused()

      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(dialog).toHaveCount(0)
      await expect
        .poll(() => terminalText(page, setupTab), { timeout: SETUP_STEP_MS })
        .toMatch(/koloft: cancelled[\s\S]*koloft exit=1/)

      await switchToRow(page, page.locator(`[data-tab-id="${plainTab}"]`))
      await expect(setupBanner(page)).toHaveCount(0)
      await typeInTab(page, setupTab, '/koloft connector-setup ask-paste')
      await expect
        .poll(() => page.evaluate(() => window.api.connectors.listPasteAsks()), {
          timeout: SETUP_STEP_MS
        })
        .toHaveLength(1)
      const mounted = page.locator(`[role="dialog"][aria-label="${ADD_TITLE}"]`)
      await expect(mounted).toBeAttached({ timeout: SETUP_STEP_MS })
      await expect(mounted).toBeHidden()
      expect(await dialogSitsOverTab(mounted, setupTab)).toBe(true)
      const overPlain = await page.evaluate((t) => {
        const terms = (
          window as unknown as { __koloftTerms: Record<string, { element?: Element }> }
        ).__koloftTerms
        const wrap = terms[t]?.element?.closest('.term-wrap')
        return !!wrap?.querySelector('.modal-backdrop.in-session')
      }, plainTab)
      expect(overPlain).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })

  test('while the owner is away looking at another session, the setup agent asking for the key makes the setup tab wait on the owner like any ask: the mark says to paste the key in Koloft’s box, a notification and a Discord line follow; Connect account again brings the setup tab and its box to the front without a second tab, and so does the notification; the wait and its notification end when the setup tab is closed, and the wait ends when the box is cancelled', async ({
    env
  }) => {
    useTestConnector(env)
    seedSettings(env, {
      discord: {
        userId: '555',
        userName: 'letian',
        channel: { guildId: '111', channelId: DISCORD_CHANNEL, name: 'koloft-all' }
      }
    })
    env.launchEnv.KOLOFT_AWAY_LOOK_MS = String(KOLOFT_LOOKS_AGAIN_AFTER_MS)
    const fake = await startFakeDiscord(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(() => fake.identifies).toBe(1)
      await waitConductorStarted(env, BUTLER_STARTS_MS)
      await startSessionIn(page, 'ws-a')
      const plainRow = wsRows(page, 'ws-a').first()
      const setupTab = await connectAccountFromSettings(page)
      await switchToRow(page, plainRow)
      await expect(setupBanner(page)).toHaveCount(0)
      expect(await whatTheTabAsksTheOwner(page, setupTab)).toEqual([])
      const shownBefore = (await osOutlets(app)).notifications.length
      const askNotifications = async (): Promise<{ title: string; body: string }[]> =>
        (await osOutlets(app)).notifications
          .slice(shownBefore)
          .filter((n) => n.body.startsWith(ASKING_REASON))

      await typeInTab(page, setupTab, '/koloft connector-setup ask-paste')
      await expect
        .poll(() => whatTheTabAsksTheOwner(page, setupTab), { timeout: SETUP_STEP_MS })
        .toEqual([KEY_ASK])
      await expect.poll(askNotifications, { timeout: SETUP_STEP_MS }).toHaveLength(1)
      await expect.poll(async () => (await osOutlets(app)).dockBadge).toBe('1')
      await expect
        .poll(() => fake.posted.filter((p) => p.content.includes(KEY_ASK)).length, {
          timeout: SETUP_STEP_MS
        })
        .toBeGreaterThan(0)
      const stillInTheCenter = async (): Promise<unknown[]> =>
        (await osOutlets(app)).inNotificationCenter.filter((n) => n.body.startsWith(ASKING_REASON))
      expect(await stillInTheCenter()).toHaveLength(1)

      await clickConnectAccountAgain(page)
      await expect(setupBanner(page)).toBeVisible({ timeout: SETUP_STEP_MS })
      await expect(pasteDialog(page)).toBeVisible()
      expect(await dialogSitsOverTab(pasteDialog(page), setupTab)).toBe(true)
      expect(await setupTabIds(page)).toEqual([setupTab])
      expect(setupLaunches(env)).toHaveLength(1)

      await setupBanner(page).getByRole('button', { name: 'Cancel' }).click()
      await expect.poll(() => termIds(page), { timeout: SETUP_STEP_MS }).not.toContain(setupTab)
      await expect.poll(() => whatTheTabAsksTheOwner(page, setupTab)).toEqual([])
      await expect.poll(stillInTheCenter).toEqual([])
      await expect.poll(async () => (await osOutlets(app)).dockBadge).toBe('')

      const secondTab = await connectAccountFromSettings(page)
      expect(secondTab).not.toBe(setupTab)
      await switchToRow(page, plainRow)
      await expect(setupBanner(page)).toHaveCount(0)
      await typeInTab(page, secondTab, '/koloft connector-setup ask-paste')
      await expect
        .poll(() => whatTheTabAsksTheOwner(page, secondTab), { timeout: SETUP_STEP_MS })
        .toEqual([KEY_ASK])
      await expect.poll(askNotifications, { timeout: SETUP_STEP_MS }).toHaveLength(2)
      const [, second] = await askNotifications()

      expect(await clickOsNotification(app, second.title)).toBe(true)
      await expect(setupBanner(page)).toBeVisible({ timeout: SETUP_STEP_MS })
      const dialog = pasteDialog(page)
      await expect(dialog).toBeVisible()
      expect(await dialogSitsOverTab(dialog, secondTab)).toBe(true)

      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect
        .poll(() => terminalText(page, secondTab), { timeout: SETUP_STEP_MS })
        .toMatch(/koloft: cancelled[\s\S]*koloft exit=1/)
      await expect.poll(() => whatTheTabAsksTheOwner(page, secondTab)).toEqual([])
      await expect.poll(async () => (await osOutlets(app)).dockBadge).toBe('')
    } finally {
      await quitAndClose(app)
      await fake.close()
    }
  })

  test('capture reads the key off the setup tab’s own Workbench page, reloads the page and saves the key to the Keychain; the agent hears only the account', async ({
    env
  }) => {
    useTestConnector(env)
    const secret = secretMarker('PAGEKEY')
    let pageLoads = 0
    const site = await serve((req, res) => {
      if (!req.url?.startsWith('/test-connector-token')) return void res.writeHead(404).end()
      pageLoads++
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end(
        `<h1>Your key</h1><code data-test-secret>${testKey('carol@acme.test', secret)}</code>`
      )
    })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const setupTab = await connectAccountFromSettings(page)
      expect(await koloftIn(page, setupTab, `open ${site.url}/test-connector-token`)).toContain(
        'koloft exit=0'
      )
      await expect.poll(() => pageLoads, { timeout: SETUP_STEP_MS }).toBe(1)

      const reply = await koloftIn(page, setupTab, 'connector-setup capture')
      expect(reply).toContain('carol@acme.test')
      expect(reply).toContain('koloft exit=0')
      await expect.poll(() => pageLoads, { timeout: SETUP_STEP_MS }).toBeGreaterThanOrEqual(2)
      expect(keychain(env)).toContain(secret)
      await expect(setupBanner(page)).toContainText('carol@acme.test')
      await expectNoAgentWasHandedIt(page, env, secret)
    } finally {
      await quitAndClose(app)
      await site.close()
    }
  })

  test('oauth opens the provider’s sign-in page in the setup tab; the provider sends the owner back to Koloft’s one-time localhost address, which exchanges the code, saves the key and says Connected; the agent hears only the account', async ({
    env
  }) => {
    useTestConnector(env)
    const secret = secretMarker('OAUTHKEY')
    const provider = await serve((req, res) => {
      const at = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (at.pathname !== '/authorize') return void res.writeHead(404).end()
      const back = new URL(at.searchParams.get('redirect_uri')!)
      back.searchParams.set('state', at.searchParams.get('state')!)
      back.searchParams.set('code', `code:dave@acme.test:${secret}`)
      res.writeHead(302, { Location: back.toString() }).end()
    })
    env.launchEnv.KOLOFT_TEST_CONNECTOR_OAUTH_URL = `${provider.url}/authorize`
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const setupTab = await connectAccountFromSettings(page)

      const reply = await koloftIn(page, setupTab, 'connector-setup oauth')
      expect(reply).toContain('dave@acme.test')
      expect(reply).toContain('koloft exit=0')
      const back = await guestByUrl(app, /127\.0\.0\.1:\d+\/callback/)
      await expect(back.locator('h2')).toHaveText('Connected')
      expect(keychain(env)).toContain(secret)
      await expect(setupBanner(page)).toContainText('dave@acme.test')
      await expectNoAgentWasHandedIt(page, env, secret)
    } finally {
      await quitAndClose(app)
      await provider.close()
    }
  })

  test('Reconnect on an expired account: a key of another account is refused and the old key, status and Inbox card stay; the same account’s key is saved, the account turns OK and its card is withdrawn', async ({
    env
  }) => {
    useTestConnector(env, {
      version: 1,
      accounts: [
        {
          id: 'acc-work',
          connectorId: TEST_CONNECTOR_ID,
          identityKey: 'work@acme.test',
          label: 'work@acme.test',
          isDefault: true,
          status: 'ok',
          offline: false,
          authEpoch: 1,
          createdAt: 1,
          updatedAt: 1
        }
      ],
      bindings: {}
    })
    const healthFile = path.join(env.home, 'connector-health.json')
    fs.writeFileSync(healthFile, JSON.stringify({ 'acc-work': 'expired' }))
    env.launchEnv.KOLOFT_TEST_CONNECTOR_HEALTH_FILE = healthFile
    env.launchEnv.KOLOFT_CONNECTOR_FIRST_CHECK_MS = '150'
    env.launchEnv.KOLOFT_CONNECTOR_CHECK_GAP_MS = '0'
    const oldToken = secretMarker('OLDKEY')
    addKeychainEntry(
      env,
      connectorKeychainService(E2E_APP_NAME, TEST_CONNECTOR_ID),
      'acc-work',
      JSON.stringify({ identityKey: 'work@acme.test', token: oldToken })
    )
    const fresh = secretMarker('FRESHKEY')
    const wrong = secretMarker('WRONGKEY')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect
        .poll(() => connectorStore(env).accounts[0].status, { timeout: SETUP_STEP_MS })
        .toBe('expired')
      const cardState = async (): Promise<string[]> =>
        (await page.evaluate(() => window.api.inbox.list())).cards
          .filter((c) => c.key.startsWith(`${TEST_CONNECTOR_ID}:acc-work:`))
          .map((c) => c.state)
      await expect.poll(cardState, { timeout: SETUP_STEP_MS }).toEqual(['needs-you'])

      const pane = await openConnectorsPane(page)
      const row = pane.locator('.acct-row', {
        has: page.locator('.acct-name', { hasText: /^work@acme\.test$/ })
      })
      await expect(row.locator('.acct-status.expired')).toBeVisible({ timeout: SETUP_STEP_MS })
      const setupTab = await startSetupFrom(
        page,
        row.getByRole('button', { name: 'Reconnect', exact: true })
      )
      await expect(setupBanner(page)).toContainText('work@acme.test')

      await typeInTab(page, setupTab, '/koloft connector-setup ask-paste')
      const dialog = pasteDialog(
        page,
        connectorPasteModalTitle(SERVICE, 'reconnect', 'work@acme.test')
      )
      await expect(dialog).toBeVisible({ timeout: SETUP_STEP_MS })
      await submitKey(dialog, testKey('other@acme.test', wrong))
      await expect(dialog.getByRole('alert')).toHaveText(
        reconnectIdentityMismatchMessage('other@acme.test', 'work@acme.test'),
        { timeout: SETUP_STEP_MS }
      )
      await expect(dialog).toBeVisible()
      expect(keychain(env)).toContain(oldToken)
      expect(keychain(env)).not.toContain(wrong)
      expect(connectorStore(env).accounts).toMatchObject([
        { id: 'acc-work', status: 'expired', authEpoch: 1 }
      ])
      expect(await cardState()).toEqual(['needs-you'])

      fs.writeFileSync(healthFile, JSON.stringify({}))
      await submitKey(dialog, testKey('work@acme.test', fresh))
      await expect(dialog).toHaveCount(0, { timeout: SETUP_STEP_MS })
      await expect.poll(() => keychain(env)).toContain(fresh)
      expect(keychain(env)).not.toContain(oldToken)
      expect(connectorStore(env).accounts).toMatchObject([
        { id: 'acc-work', status: 'ok', authEpoch: 2 }
      ])
      await expect.poll(cardState, { timeout: SETUP_STEP_MS }).not.toContain('needs-you')
      await expectNoAgentWasHandedIt(page, env, fresh)
      await expectNoAgentWasHandedIt(page, env, wrong)
    } finally {
      await quitAndClose(app)
    }
  })

  test('with no AI agent signed in, Connect account opens no tab: the owner reads that they should sign in or paste the key, and Paste or import key saves it straight to the Keychain', async ({
    env
  }) => {
    useTestConnector(env)
    const secret = secretMarker('NOAIKEY')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await page.evaluate(
        (name) => window.api.accounts.toggle(name, 'apikey', false),
        E2E_CLAUDE_ACCOUNT
      )
      const termsBefore = await termIds(page)
      const pane = await openConnectorsPane(page)
      await pane.getByRole('button', { name: 'Connect account', exact: true }).click()
      await expect(pane.getByRole('alert')).toContainText(NO_AI_ACCOUNT_SETUP_MESSAGE, {
        timeout: SETUP_STEP_MS
      })
      await expect(pane.getByRole('button', { name: 'Open Accounts' })).toBeVisible()
      expect(await setupTabIds(page)).toEqual([])
      expect(await termIds(page)).toEqual(termsBefore)

      await pane.getByRole('button', { name: 'Paste or import key' }).click()
      const dialog = pasteDialog(page)
      await submitKey(dialog, testKey('erin@acme.test', secret))
      await expect(dialog).toHaveCount(0, { timeout: SETUP_STEP_MS })
      expect(keychain(env)).toContain(secret)
      await expect(pane.locator('.acct-name', { hasText: /^erin@acme\.test$/ })).toBeVisible({
        timeout: SETUP_STEP_MS
      })
      await closeSettings(page)
    } finally {
      await quitAndClose(app)
    }
  })
})
