import fs from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { seedSettings, type E2EEnv } from './helpers/env'
import { closeSettings, openConnectorsPane } from './helpers/extensions'
import { startSessionIn, terminalText, waitBooted, wsRows } from './helpers/p1'
import { CONNECTOR_SETUP_ONLY_REFUSAL, type ConnectorStoreFile } from '../../src/core/connector'
import { TEST_CONNECTOR_ID } from '../../src/main/connectors/testConnector'

const STEP_TIMEOUT_MS = 30_000

function readKeychain(env: E2EEnv): Record<string, Record<string, string>> {
  return JSON.parse(fs.readFileSync(env.keychainFile, 'utf8')) as Record<
    string,
    Record<string, string>
  >
}

function readConnectorStore(env: E2EEnv): ConnectorStoreFile {
  return JSON.parse(
    fs.readFileSync(path.join(env.userData, 'connectors.json'), 'utf8')
  ) as ConnectorStoreFile
}

function collectTranscriptText(home: string): string {
  const root = path.join(home, '.claude')
  if (!fs.existsSync(root)) return ''
  const chunks: string[] = []
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.jsonl')) chunks.push(fs.readFileSync(full, 'utf8'))
    }
  }
  walk(root)
  return chunks.join('\n')
}

async function unwrappedTerminalText(page: Page, tabId: string): Promise<string> {
  return (await terminalText(page, tabId)).replace(/\r?\n/g, '')
}

async function runKoloftInTab(page: Page, tabId: string, args: string): Promise<void> {
  await page.evaluate(
    ([id, line]) => {
      window.api.terminal.write(id, `${line}\r`)
    },
    [tabId, `/koloft ${args}`]
  )
}

test.describe('Connector guided setup host, secure secret capture, reconnect guard, and workspace prompt', () => {
  test('shows no-AI fallback without opening an empty tab and allows direct secure paste into Keychain', async ({
    env
  }) => {
    env.launchEnv.KOLOFT_TEST_CONNECTOR = '1'
    seedSettings(env, {
      hintsOff: true,
      accounts: [],
      pluginsOn: { butler: false }
    })

    const app = await launchApp(env)
    const page = await app.firstWindow()
    try {
      await waitBooted(page)
      const main = await openConnectorsPane(page)
      await main.getByRole('button', { name: 'Connect account', exact: true }).click()

      await expect(
        main.getByText(/Sign in to an AI assistant in Settings ▸ Accounts first/)
      ).toBeVisible({ timeout: STEP_TIMEOUT_MS })
      await expect(page.locator('.connector-setup-bar')).toHaveCount(0)

      await main.getByRole('button', { name: 'Paste or import key', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Connect Test Service' })
      await expect(dialog).toBeVisible()
      const secretToken = 'direct-paste-secret-101'
      await dialog
        .locator('input[type="password"]')
        .fill(`test-key:direct@acme.test:${secretToken}`)
      await dialog.getByRole('button', { name: 'Save key', exact: true }).click()
      await expect(dialog).toHaveCount(0)

      await expect(main.locator('.acct-name', { hasText: /^direct@acme\.test$/ })).toBeVisible({
        timeout: STEP_TIMEOUT_MS
      })

      const storeRaw = fs.readFileSync(path.join(env.userData, 'connectors.json'), 'utf8')
      expect(storeRaw).not.toContain(secretToken)
      const store = JSON.parse(storeRaw) as ConnectorStoreFile
      const acct = store.accounts.find((a) => a.identityKey === 'direct@acme.test')
      expect(acct).toBeTruthy()
      const keychain = readKeychain(env)
      const svcEntries = Object.entries(keychain).find(([svc]) =>
        svc.endsWith(`-connector-${TEST_CONNECTOR_ID}`)
      )
      expect(svcEntries?.[1]?.[acct!.id]).toContain(secretToken)
    } finally {
      await quitAndClose(app)
    }
  })

  test('runs independent setup tab without butler, captures via secure modal with zero transcript leak, closes via banner, enforces reconnect identityKey, and injects per-workspace prompt', async ({
    env
  }) => {
    const healthFile = path.join(env.home, 'connector-health.json')
    fs.writeFileSync(healthFile, JSON.stringify({ '*': 'ok' }))
    env.launchEnv.KOLOFT_TEST_CONNECTOR = '1'
    env.launchEnv.KOLOFT_TEST_CONNECTOR_HEALTH_FILE = healthFile
    env.launchEnv.KOLOFT_CONNECTOR_FIRST_CHECK_MS = '60000'
    env.launchEnv.KOLOFT_CONNECTOR_CHECK_GAP_MS = '0'
    seedSettings(env, {
      hintsOff: true,
      pluginsOn: { butler: false }
    })

    const app = await launchApp(env)
    const page = await app.firstWindow()
    try {
      await waitBooted(page)

      await startSessionIn(page, 'ws-a')
      const normalTabId = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
      await runKoloftInTab(page, normalTabId, 'connector-setup status')
      await expect
        .poll(() => unwrappedTerminalText(page, normalTabId), { timeout: STEP_TIMEOUT_MS })
        .toContain(CONNECTOR_SETUP_ONLY_REFUSAL)

      const main = await openConnectorsPane(page)
      await main.getByRole('button', { name: 'Connect account', exact: true }).click()

      const setupBar = page.locator('.connector-setup-bar')
      await expect(setupBar).toBeVisible({ timeout: STEP_TIMEOUT_MS })
      await expect(setupBar).toContainText('Connect Test Service')

      const setupTabId = await page.evaluate(async () => {
        const list = await window.api.connectors.listSetupSessions()
        return list[0]?.tabId ?? ''
      })
      expect(setupTabId).toBeTruthy()

      await expect
        .poll(() => unwrappedTerminalText(page, setupTabId), { timeout: STEP_TIMEOUT_MS })
        .toContain('[fake-claude] session')

      await runKoloftInTab(page, setupTabId, 'connector-setup ask-paste')
      const pasteDialog = page.getByRole('dialog', { name: 'Connect Test Service' })
      await expect(pasteDialog).toBeVisible({ timeout: STEP_TIMEOUT_MS })

      const initialSecret = 'guided-secret-alpha-909'
      await pasteDialog
        .locator('input[type="password"]')
        .fill(`test-key:alice@acme.test:${initialSecret}`)
      await pasteDialog.getByRole('button', { name: 'Save key', exact: true }).click()
      await expect(pasteDialog).toHaveCount(0, { timeout: STEP_TIMEOUT_MS })

      await expect(setupBar).toContainText('Connected', { timeout: STEP_TIMEOUT_MS })
      await expect(setupBar).toContainText('alice@acme.test')
      await expect
        .poll(() => unwrappedTerminalText(page, setupTabId), { timeout: STEP_TIMEOUT_MS })
        .toContain('Saved Test Service credential for alice@acme.test')

      const setupTermText = await unwrappedTerminalText(page, setupTabId)
      expect(setupTermText).not.toContain(initialSecret)
      expect(collectTranscriptText(env.home)).not.toContain(initialSecret)

      const storeRawAfterAdd = fs.readFileSync(path.join(env.userData, 'connectors.json'), 'utf8')
      expect(storeRawAfterAdd).not.toContain(initialSecret)
      const alice = (JSON.parse(storeRawAfterAdd) as ConnectorStoreFile).accounts.find(
        (a) => a.identityKey === 'alice@acme.test'
      )!
      expect(alice).toBeTruthy()

      const keychainAfterAdd = readKeychain(env)
      const svcKey = Object.keys(keychainAfterAdd).find((svc) =>
        svc.endsWith(`-connector-${TEST_CONNECTOR_ID}`)
      )!
      expect(keychainAfterAdd[svcKey][alice.id]).toContain(initialSecret)

      await setupBar.getByRole('button', { name: 'Close setup tab', exact: true }).click()
      await expect(setupBar).toHaveCount(0, { timeout: STEP_TIMEOUT_MS })
      await expect
        .poll(() => page.evaluate(() => window.api.connectors.listSetupSessions()), {
          timeout: STEP_TIMEOUT_MS
        })
        .toEqual([])

      fs.writeFileSync(healthFile, JSON.stringify({ [alice.id]: 'expired' }))
      await page.evaluate(() => window.api.connectors.check())

      const paneAfterExpire = await openConnectorsPane(page)
      const aliceRow = paneAfterExpire.locator('.acct-row', {
        has: page.locator('.acct-name', { hasText: /^alice@acme\.test$/ })
      })
      await expect(aliceRow.locator('.acct-status', { hasText: 'EXPIRED' })).toBeVisible({
        timeout: STEP_TIMEOUT_MS
      })
      await aliceRow.getByRole('button', { name: 'Reconnect', exact: true }).click()

      await expect(setupBar).toBeVisible({ timeout: STEP_TIMEOUT_MS })
      await expect(setupBar).toContainText('Reconnect alice@acme.test')
      const reconnectTabId = await page.evaluate(async () => {
        const list = await window.api.connectors.listSetupSessions()
        return list.find((s) => s.mode === 'reconnect')?.tabId ?? ''
      })
      expect(reconnectTabId).toBeTruthy()

      await expect
        .poll(() => unwrappedTerminalText(page, reconnectTabId), { timeout: STEP_TIMEOUT_MS })
        .toContain('[fake-claude] session')

      await runKoloftInTab(page, reconnectTabId, 'connector-setup ask-paste')
      const reconnectDialog = page.getByRole('dialog', { name: 'Reconnect alice@acme.test' })
      await expect(reconnectDialog).toBeVisible({ timeout: STEP_TIMEOUT_MS })

      const wrongSecret = 'wrong-account-secret-404'
      await reconnectDialog
        .locator('input[type="password"]')
        .fill(`test-key:bob@acme.test:${wrongSecret}`)
      await reconnectDialog.getByRole('button', { name: 'Save key', exact: true }).click()
      await expect(reconnectDialog.getByRole('alert')).toContainText(
        'You signed in as bob@acme.test, expected alice@acme.test.',
        { timeout: STEP_TIMEOUT_MS }
      )
      expect(readKeychain(env)[svcKey][alice.id]).toContain(initialSecret)
      expect(readKeychain(env)[svcKey][alice.id]).not.toContain(wrongSecret)

      const renewedSecret = 'renewed-secret-beta-202'
      await reconnectDialog
        .locator('input[type="password"]')
        .fill(`test-key:alice@acme.test:${renewedSecret}`)
      await reconnectDialog.getByRole('button', { name: 'Save key', exact: true }).click()
      await expect(reconnectDialog).toHaveCount(0, { timeout: STEP_TIMEOUT_MS })

      await expect(setupBar).toContainText('Connected', { timeout: STEP_TIMEOUT_MS })
      await expect.poll(() => readKeychain(env)[svcKey][alice.id]).toContain(renewedSecret)
      await expect
        .poll(() => readConnectorStore(env).accounts.find((a) => a.id === alice.id)?.authEpoch)
        .toBe(2)
      expect(readConnectorStore(env).accounts.find((a) => a.id === alice.id)?.status).toBe('ok')
      expect(await unwrappedTerminalText(page, reconnectTabId)).not.toContain(renewedSecret)
      expect(collectTranscriptText(env.home)).not.toContain(renewedSecret)

      await setupBar.getByRole('button', { name: 'Close setup tab', exact: true }).click()
      await expect(setupBar).toHaveCount(0, { timeout: STEP_TIMEOUT_MS })

      await page.evaluate(
        ([wsA, connectorId, accountId]) =>
          window.api.connectors.setBinding(wsA, connectorId, accountId),
        [env.workspaces.a, TEST_CONNECTOR_ID, alice.id]
      )
      const callsBefore = fs
        .readFileSync(env.claudeCalls, 'utf8')
        .split('\n')
        .filter(Boolean).length

      await startSessionIn(page, 'ws-a')
      await startSessionIn(page, 'ws-b')

      await expect
        .poll(() => fs.readFileSync(env.claudeCalls, 'utf8').split('\n').filter(Boolean).length, {
          timeout: STEP_TIMEOUT_MS
        })
        .toBeGreaterThanOrEqual(callsBefore + 2)

      const recentCalls = fs
        .readFileSync(env.claudeCalls, 'utf8')
        .split('\n')
        .filter(Boolean)
        .slice(callsBefore)
        .map((line) => JSON.parse(line) as { cwd: string; argv: string[] })
      const wsAReal = fs.realpathSync(env.workspaces.a)
      const wsBReal = fs.realpathSync(env.workspaces.b)
      const wsACall = recentCalls.find((c) => fs.realpathSync(c.cwd) === wsAReal)
      const wsBCall = recentCalls.find((c) => fs.realpathSync(c.cwd) === wsBReal)
      expect(wsACall?.argv.join(' ')).toContain(
        'Connectors assigned to this workspace: Test Service (koloft test-connector)'
      )
      expect(wsBCall?.argv.join(' ') ?? '').not.toContain('Connectors assigned to this workspace:')

      const finalPane = await openConnectorsPane(page)
      await expect(finalPane.locator('.acct-name', { hasText: /^alice@acme\.test$/ })).toBeVisible()
      await closeSettings(page)
    } finally {
      await quitAndClose(app)
    }
  })
})
