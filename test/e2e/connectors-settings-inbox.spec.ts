import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import type { Locator, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { addKeychainEntry, seedSettings, type E2EEnv } from './helpers/env'
import { closeSettings, openConnectorsPane, openSettings } from './helpers/extensions'
import { startFakeForge } from './helpers/fakeForge'
import { startIn } from './helpers/instructions'
import {
  agentShell,
  gitInit,
  openMenu,
  sendShortcut,
  startSessionIn,
  terminalText,
  waitBooted,
  wsRows
} from './helpers/p1'
import {
  OTHER_AGENTS_ON_THE_MACHINE,
  REMOTE_WS_NAME,
  addRemoteWorkspace,
  killFakeRemote,
  launchWithRemote,
  remoteKey
} from './helpers/remote'
import { koloftInSession } from './helpers/remoteTab'
import { noWorkspaceAccountMessage, type ConnectorStoreFile } from '../../src/core/connector'
import { TEST_CONNECTOR_ID } from '../../src/main/connectors/testConnector'
import { SESSION_BACKENDS } from '../../src/shared/sessionBackend'

const STEP_TIMEOUT_MS = 25_000

function inboxCard(page: Page, title: string | RegExp): Locator {
  return page.locator('.inbox-page .ibx-item', {
    has: page.locator('.ibx-what', { hasText: title })
  })
}

async function openInbox(page: Page): Promise<void> {
  await page.locator('.ibx-entry').click()
  await expect(page.locator('.inbox-page')).toBeVisible()
}

function readConnectorStore(env: E2EEnv): ConnectorStoreFile {
  return JSON.parse(
    fs.readFileSync(path.join(env.userData, 'connectors.json'), 'utf8')
  ) as ConnectorStoreFile
}

function seedTestConnectorAsAnOlderKoloftSavedIt(
  env: E2EEnv,
  healthFile: string,
  oneAccountOf: Record<string, string>
): void {
  const store = {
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
      },
      {
        id: 'acc-personal',
        connectorId: TEST_CONNECTOR_ID,
        identityKey: 'personal@acme.test',
        label: 'personal@acme.test',
        isDefault: false,
        status: 'ok',
        offline: false,
        authEpoch: 1,
        createdAt: 2,
        updatedAt: 2
      }
    ],
    bindings: Object.fromEntries(
      Object.entries(oneAccountOf).map(([workspace, accountId]) => [
        workspace,
        { [TEST_CONNECTOR_ID]: accountId }
      ])
    )
  }
  fs.mkdirSync(env.userData, { recursive: true })
  fs.writeFileSync(path.join(env.userData, 'connectors.json'), JSON.stringify(store, null, 2))
  env.launchEnv.KOLOFT_TEST_CONNECTOR = '1'
  env.launchEnv.KOLOFT_TEST_CONNECTOR_HEALTH_FILE = healthFile
  env.launchEnv.KOLOFT_CONNECTOR_FIRST_CHECK_MS = '150'
  env.launchEnv.KOLOFT_CONNECTOR_CHECK_GAP_MS = '0'
}

async function openWorkspaceConnectors(page: Page, wsName: string): Promise<Locator> {
  await openMenu(page, page.locator('.ws-head', { hasText: wsName }))
  await page.locator('.menu .mi', { hasText: 'Connectors…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Workspace connectors' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function closeWorkspaceConnectors(dialog: Locator): Promise<void> {
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(dialog).toHaveCount(0)
}

const litIn = (dialog: Locator): Locator => dialog.getByRole('button', { pressed: true })

const saidIn = async (page: Page, tab: string): Promise<string> =>
  (await terminalText(page, tab)).replace(/\s+/g, '')

test.describe('Settings ▸ Connectors, Git platform preservation, and expired-account Inbox cards', () => {
  test.afterEach(({ env }) => killFakeRemote(env))

  test('Accounts links to Connectors, Plugins hides GitHub, all 7 Git platforms stay available, and turning GitHub off keeps terminal git push/pull working', async ({
    env
  }) => {
    const forge = await startFakeForge('gitea')
    const token = 'gitea_connectors_e2e_token'
    forge.addUser(token, { login: 'bob' })
    const host = new URL(forge.url).host

    fs.writeFileSync(path.join(env.workspaces.a, '.gitignore'), 'NOTES.md\n')
    gitInit(env.workspaces.a)
    execFileSync('git', ['remote', 'add', 'origin', `${forge.url}/acme/app.git`], {
      cwd: env.workspaces.a
    })
    const repoGit = fs.realpathSync(path.join(env.workspaces.a, '.git'))

    addKeychainEntry(env, `koloft-dev-git-${host}`, 'bob', token)
    seedSettings(env, {
      hintsOff: true,
      gitAutoFetch: false,
      gitAccounts: [
        {
          platform: 'gitea',
          url: forge.url,
          login: 'bob',
          default: true,
          status: 'ok',
          addedAt: 1
        }
      ],
      gitPicks: [{ repo: repoGit, account: `${host}/bob` }]
    })

    const app = await launchApp(env)
    const page = await app.firstWindow()
    try {
      await waitBooted(page)

      await openSettings(page)
      const main = page.locator('.set-main')
      await expect(main.locator('.set-ph h3')).toHaveText('Accounts')
      await expect(main.locator('.set-grp', { hasText: /^Git accounts$/ })).toHaveCount(0)
      await main.getByRole('button', { name: 'Open Connectors', exact: true }).click()
      await expect(page.locator('.set-ni.on')).toHaveText('Connectors')
      await expect(main.locator('.set-ph h3')).toHaveText('Connectors')

      await main.getByRole('button', { name: 'Add account', exact: true }).click()
      for (const platform of [
        'GitHub',
        'GitHub Enterprise',
        'GitLab',
        'Bitbucket',
        'Azure DevOps',
        'Gitea / Forgejo / Codeberg',
        'Other server'
      ]) {
        await expect(main.getByRole('button', { name: platform, exact: true })).toBeVisible()
      }
      await main.getByRole('button', { name: 'Cancel', exact: true }).click()

      await expect(main).toContainText(
        'Terminal git push/pull and other Git platforms keep working when this is off.'
      )
      await main.getByRole('switch', { name: 'GitHub', exact: true }).uncheck()
      await page.locator('.set-ni', { hasText: 'Plugins' }).click()
      await expect(main.getByRole('switch', { name: 'GitHub', exact: true })).toHaveCount(0)
      await closeSettings(page)

      await sendShortcut(app, 'shortcut:command-palette')
      const palette = page.locator('.modal.palette')
      await expect(palette.getByRole('textbox', { name: 'Ask or jump' })).toBeFocused()
      await page.keyboard.type('connectors')
      await page.keyboard.press('ArrowDown')
      await expect(palette.locator('.cb-row.hot')).toHaveText('Settings ▸ Connectors')
      await page.keyboard.press('Enter')
      await expect(page.locator('.set-main .set-ph h3')).toHaveText('Connectors')
      await closeSettings(page)

      await startSessionIn(page, 'ws-a')
      const tabId = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
      const shell = agentShell(page, tabId, STEP_TIMEOUT_MS)
      const out = (await shell('git ls-remote origin')).replace(/\n/g, '')
      expect(out).toContain('refs/heads/main')
      expect(forge.hits.map((h) => h.basic).filter(Boolean)).toContainEqual({
        username: 'bob',
        password: token
      })
    } finally {
      await quitAndClose(app)
      await forge.close()
    }
  })

  test('generic connector offline never posts, expired posts High card linking to Settings ▸ Connectors, reconnect withdraws and bumps authEpoch so a second expiry, found at once when the service refuses the sign-in of a read from a session, posts again, a workspace keeps the account an older Koloft saved for it and gets a second one beside it, its session names one of the two and no longer has to once the other account is removed, which also withdraws its card, and removing the workspace clears its accounts', async ({
    env
  }) => {
    const healthFile = path.join(env.home, 'connector-health.json')
    fs.writeFileSync(healthFile, JSON.stringify({ 'acc-work': 'offline', 'acc-personal': 'ok' }))
    const wsAReal = fs.realpathSync(env.workspaces.a)
    seedTestConnectorAsAnOlderKoloftSavedIt(env, healthFile, { [wsAReal]: 'acc-work' })
    seedSettings(env, { hintsOff: true })

    const app = await launchApp(env)
    const page = await app.firstWindow()
    try {
      await waitBooted(page)

      let main = await openConnectorsPane(page)
      const workRow = main.locator('.acct-row', {
        has: page.locator('.acct-name', { hasText: /^work@acme\.test$/ })
      })
      await expect(workRow.locator('.acct-status', { hasText: 'OFFLINE' })).toBeVisible({
        timeout: STEP_TIMEOUT_MS
      })
      await expect(workRow.locator('.acct-status', { hasText: 'EXPIRED' })).toHaveCount(0)
      await closeSettings(page)

      await openInbox(page)
      await expect(inboxCard(page, /Test Service account expired/)).toHaveCount(0)

      fs.writeFileSync(healthFile, JSON.stringify({ 'acc-work': 'expired', 'acc-personal': 'ok' }))
      await page.evaluate(() => window.api.connectors.check())

      const firstCard = inboxCard(page, 'Test Service account expired: work@acme.test')
      await expect(firstCard).toBeVisible({ timeout: STEP_TIMEOUT_MS })
      await expect(firstCard.locator('.ibx-lvp')).toHaveText('High')
      await firstCard.locator('.ibx-link', { hasText: 'Open Connectors' }).click()

      await expect(page.locator('.set-ni.on')).toHaveText('Connectors')
      await expect(workRow.locator('.acct-status', { hasText: 'EXPIRED' })).toBeVisible({
        timeout: STEP_TIMEOUT_MS
      })
      await closeSettings(page)

      fs.writeFileSync(healthFile, JSON.stringify({ 'acc-work': 'ok', 'acc-personal': 'ok' }))
      await page.evaluate(() => window.api.connectors.check())

      await expect(firstCard).toHaveCount(0, { timeout: STEP_TIMEOUT_MS })
      await expect
        .poll(() => readConnectorStore(env).accounts.find((a) => a.id === 'acc-work')?.authEpoch)
        .toBe(2)

      await startSessionIn(page, 'ws-a')
      const tab = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
      const statusOfWork = (): string | undefined =>
        readConnectorStore(env).accounts.find((a) => a.id === 'acc-work')?.status
      expect(await koloftInSession(page, tab, 'test-connector read')).toBe('0')
      fs.writeFileSync(healthFile, JSON.stringify({ 'acc-work': 'expired', 'acc-personal': 'ok' }))
      expect(statusOfWork()).toBe('ok')
      expect(await koloftInSession(page, tab, 'test-connector read')).toBe('1')
      expect(await saidIn(page, tab)).toContain('TestServicerefusedthesign-in.')
      await expect.poll(statusOfWork).toBe('expired')

      await openInbox(page)
      const secondCard = inboxCard(page, 'Test Service account expired: work@acme.test')
      await expect(secondCard).toBeVisible({ timeout: STEP_TIMEOUT_MS })

      const accountsOfWsA = (): string[] | undefined =>
        readConnectorStore(env).bindings[wsAReal]?.[TEST_CONNECTOR_ID]
      const dialog = await openWorkspaceConnectors(page, 'ws-a')
      await expect(litIn(dialog)).toHaveText(['work@acme.test (expired)'])
      await dialog.getByRole('button', { name: 'personal@acme.test', exact: true }).click()
      await expect(litIn(dialog)).toHaveText(['work@acme.test (expired)', 'personal@acme.test'])
      await expect.poll(accountsOfWsA).toEqual(['acc-work', 'acc-personal'])
      await closeWorkspaceConnectors(dialog)

      expect(await koloftInSession(page, tab, 'test-connector read')).toBe('1')
      const refusal = await saidIn(page, tab)
      expect(refusal).toContain('work@acme.test(id:acc-work,expired)')
      expect(refusal).toContain('personal@acme.test(id:acc-personal,ok)')
      const readsAsPersonal = async (): Promise<number> =>
        (await saidIn(page, tab)).split('Readaspersonal@acme.test').length - 1
      expect(await readsAsPersonal()).toBe(0)
      expect(
        await koloftInSession(page, tab, 'test-connector --account personal@acme.test read')
      ).toBe('0')
      expect(await readsAsPersonal()).toBe(1)

      await expect(secondCard).toBeVisible()

      main = await openConnectorsPane(page)
      const personalRow = main.locator('.acct-row', {
        has: page.locator('.acct-name', { hasText: /^personal@acme\.test$/ })
      })
      for (const row of [workRow, personalRow]) {
        await expect(row.locator('.acct-note')).toHaveText('Used by 1 workspace')
        await expect(row.getByText('DEFAULT', { exact: true })).toHaveCount(0)
        await expect(row.getByRole('button', { name: 'Make default' })).toHaveCount(0)
      }

      await workRow.getByRole('button', { name: 'Remove work@acme.test', exact: true }).click()
      await workRow.getByRole('button', { name: 'Remove', exact: true }).click()
      await expect(workRow).toHaveCount(0)
      await closeSettings(page)

      await expect(secondCard).toHaveCount(0, { timeout: STEP_TIMEOUT_MS })
      expect(accountsOfWsA()).toEqual(['acc-personal'])
      expect(await koloftInSession(page, tab, 'test-connector read')).toBe('0')
      expect(await readsAsPersonal()).toBe(2)

      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi', { hasText: 'Remove workspace' }).click()
      await page.locator('.modal').getByRole('button', { name: 'Close & remove' }).click()
      await expect.poll(() => readConnectorStore(env).bindings[wsAReal]).toBeUndefined()
    } finally {
      await quitAndClose(app)
    }
  })

  test("a second account lit in a remote workspace row's Connectors… is kept beside the first under that workspace's ssh:// key, and a Claude Code, Codex or Antigravity session on the machine that reads through the connector is told both when it names none, and reads as the one it names; None takes both away, for the open session too", async ({
    env
  }) => {
    test.setTimeout(400_000)
    const healthFile = path.join(env.home, 'connector-health.json')
    fs.writeFileSync(healthFile, JSON.stringify({ 'acc-work': 'ok', 'acc-personal': 'ok' }))
    seedTestConnectorAsAnOlderKoloftSavedIt(env, healthFile, { [remoteKey(env)]: 'acc-work' })
    seedSettings(env, { hintsOff: true })
    for (const agent of OTHER_AGENTS_ON_THE_MACHINE) agent.install(env)

    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const accountsOnTheMachine = (): string[] | undefined =>
        readConnectorStore(env).bindings[remoteKey(env)]?.[TEST_CONNECTOR_ID]
      let dialog = await openWorkspaceConnectors(page, REMOTE_WS_NAME)
      await expect(litIn(dialog)).toHaveText(['work@acme.test'])
      await dialog.getByRole('button', { name: 'personal@acme.test', exact: true }).click()
      await expect(litIn(dialog)).toHaveText(['work@acme.test', 'personal@acme.test'])
      await expect.poll(accountsOnTheMachine).toEqual(['acc-work', 'acc-personal'])
      await closeWorkspaceConnectors(dialog)

      let tab = ''
      for (const backend of SESSION_BACKENDS) {
        tab = await startIn(page, REMOTE_WS_NAME, backend)
        await expect(
          wsRows(page, REMOTE_WS_NAME).and(page.locator(`[data-tab-id="${tab}"]`))
        ).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        expect(await koloftInSession(page, tab, 'test-connector read'), backend).toBe('1')
        const refusal = await saidIn(page, tab)
        expect(refusal, backend).toContain('work@acme.test(id:acc-work,ok)')
        expect(refusal, backend).toContain('personal@acme.test(id:acc-personal,ok)')
        for (const label of ['work@acme.test', 'personal@acme.test']) {
          const readsAsIt = `test-connector --account ${label} read`
          expect(await koloftInSession(page, tab, readsAsIt), backend).toBe('0')
          expect(await terminalText(page, tab), backend).toContain(`Read as ${label}`)
        }
      }

      dialog = await openWorkspaceConnectors(page, REMOTE_WS_NAME)
      await dialog.getByRole('button', { name: 'None', exact: true }).click()
      await expect(litIn(dialog)).toHaveText(['None'])
      await expect.poll(accountsOnTheMachine).toBeUndefined()
      await closeWorkspaceConnectors(dialog)
      expect(await koloftInSession(page, tab, 'test-connector read')).toBe('1')
      expect(await saidIn(page, tab)).toContain(
        noWorkspaceAccountMessage('Test Service').replace(/\s+/g, '')
      )
    } finally {
      await quitAndClose(app)
    }
  })
})
