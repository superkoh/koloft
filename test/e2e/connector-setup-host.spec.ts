import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose, triggerRestart } from './helpers/app'
import { installAgy, installCodex, seedSettings, trustInAgy, type E2EEnv } from './helpers/env'
import { fakeCodexLog } from './helpers/codex'
import { closeSettings, openConnectorsPane } from './helpers/extensions'
import {
  centerTerm,
  newSessionInWith,
  readAllCalls,
  runIn,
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
  machineCodexLog,
  remoteKey
} from './helpers/remote'
import { CONNECTOR_SETUP_ONLY_REFUSAL, type ConnectorStoreFile } from '../../src/core/connector'
import { TEST_CONNECTOR_ID } from '../../src/main/connectors/testConnector'

test.afterEach(({ env }) => killFakeRemote(env))

const STEP_TIMEOUT_MS = 30_000
const ASSIGNED_LINE = 'Connectors assigned to this workspace: Test Service (koloft test-connector)'

type LogLine = Record<string, unknown>

interface LocalServer {
  url: string
  hits: string[]
  close(): Promise<void>
}

async function serve(handler: http.RequestListener): Promise<LocalServer> {
  const hits: string[] = []
  const server = http.createServer((req, res) => {
    hits.push(req.url ?? '/')
    handler(req, res)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    hits,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
  }
}

function svcKeyOf(env: E2EEnv): string {
  return Object.keys(readKeychain(env)).find((svc) =>
    svc.endsWith(`-connector-${TEST_CONNECTOR_ID}`)
  )!
}

function keychainHolds(env: E2EEnv, secret: string): boolean {
  if (!fs.existsSync(env.keychainFile)) return false
  const svc = svcKeyOf(env)
  return !!svc && Object.values(readKeychain(env)[svc] ?? {}).some((v) => v.includes(secret))
}

async function startSetupTab(page: Page): Promise<string> {
  const main = await openConnectorsPane(page)
  await main.getByRole('button', { name: 'Connect account', exact: true }).click()
  await expect(page.locator('.connector-setup-bar')).toBeVisible({ timeout: STEP_TIMEOUT_MS })
  const tabId = await page.evaluate(
    async () => (await window.api.connectors.listSetupSessions())[0]?.tabId ?? ''
  )
  expect(tabId).toBeTruthy()
  await expect
    .poll(() => unwrappedTerminalText(page, tabId), { timeout: STEP_TIMEOUT_MS })
    .toContain('[fake-claude] session')
  return tabId
}

async function assignTestAccount(page: Page, workspace: string): Promise<void> {
  const saved = await page.evaluate(
    (connectorId) =>
      window.api.connectors.submitSecret({
        connectorId,
        mode: 'add',
        rawSecret: 'test-key:p1@acme.test:p1-token'
      }),
    TEST_CONNECTOR_ID
  )
  expect(saved.ok).toBe(true)
  if (!saved.ok) return
  expect(
    await page.evaluate(
      ([ws, connectorId, accountId]) =>
        window.api.connectors.setBinding(ws, connectorId, accountId),
      [workspace, TEST_CONNECTOR_ID, saved.accountId] as const
    )
  ).toBe(true)
}

function codexInstructions(log: LogLine[], cwd?: string): string[] {
  return log
    .filter((s) => !cwd || s.cwd === cwd)
    .flatMap((s) =>
      (s.argv as string[])
        .filter((a) => a.startsWith('developer_instructions='))
        .map((a) => JSON.parse(a.slice('developer_instructions='.length)) as string)
    )
}

function agyStarts(log: LogLine[]): string[] {
  return log.filter((r) => r.event === 'SessionStart').map((r) => String(r.systemMessage))
}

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

test.describe('The two other ways a setup tab takes a key without the AI seeing it', () => {
  test('capture reads the key off the Workbench page, reloads that page, and saves the key in the Keychain; the session sees only the account', async ({
    env
  }) => {
    const secret = 'page-captured-secret-303'
    const site = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end(
        `<!doctype html><title>Token</title><div data-test-secret>test-key:erin@acme.test:${secret}</div>`
      )
    })
    env.launchEnv.KOLOFT_TEST_CONNECTOR = '1'
    seedSettings(env, { hintsOff: true, pluginsOn: { butler: false } })
    const app = await launchApp(env)
    const page = await app.firstWindow()
    try {
      await waitBooted(page)
      const tabId = await startSetupTab(page)
      await runKoloftInTab(page, tabId, `open ${site.url}/test-connector-token`)
      await expect.poll(() => site.hits.length, { timeout: STEP_TIMEOUT_MS }).toBe(1)

      await runKoloftInTab(page, tabId, 'connector-setup capture')
      await expect
        .poll(() => unwrappedTerminalText(page, tabId), { timeout: STEP_TIMEOUT_MS })
        .toContain('Saved Test Service credential for erin@acme.test')
      expect(site.hits.length).toBeGreaterThanOrEqual(2)
      expect(keychainHolds(env, secret)).toBe(true)
      expect(await unwrappedTerminalText(page, tabId)).not.toContain(secret)
      expect(collectTranscriptText(env.home)).not.toContain(secret)
      await expect(page.locator('.connector-setup-bar')).toContainText('erin@acme.test')
    } finally {
      await quitAndClose(app)
      await site.close()
    }
  })

  test('oauth opens the sign-in page in the Workbench, takes the code on a one-time localhost callback, and saves the key in the Keychain; the session sees only the account', async ({
    env
  }) => {
    const secret = 'oauth-callback-secret-404'
    const provider = await serve((req, res) => {
      const asked = new URL(req.url ?? '/', 'http://127.0.0.1')
      const back = new URL(asked.searchParams.get('redirect_uri') ?? 'http://127.0.0.1/')
      back.searchParams.set('state', asked.searchParams.get('state') ?? '')
      back.searchParams.set('code', `code:frank@acme.test:${secret}`)
      res.writeHead(302, { Location: back.toString() })
      res.end()
    })
    env.launchEnv.KOLOFT_TEST_CONNECTOR = '1'
    env.launchEnv.KOLOFT_TEST_CONNECTOR_OAUTH_URL = `${provider.url}/authorize`
    seedSettings(env, { hintsOff: true, pluginsOn: { butler: false } })
    const app = await launchApp(env)
    const page = await app.firstWindow()
    try {
      await waitBooted(page)
      const tabId = await startSetupTab(page)
      await runKoloftInTab(page, tabId, 'connector-setup oauth')
      await expect
        .poll(() => unwrappedTerminalText(page, tabId), { timeout: STEP_TIMEOUT_MS })
        .toContain('Saved Test Service credential for frank@acme.test')
      expect(provider.hits.some((h) => h.startsWith('/authorize?'))).toBe(true)
      expect(keychainHolds(env, secret)).toBe(true)
      expect(await unwrappedTerminalText(page, tabId)).not.toContain(secret)
      expect(collectTranscriptText(env.home)).not.toContain(secret)
    } finally {
      await quitAndClose(app)
      await provider.close()
    }
  })
})

test.describe('Every kind of session tab is told which connectors its workspace has (probe P1)', () => {
  test('on this Mac, an Antigravity and a Codex session in a workspace with an assigned connector are told its name and command, and a Codex session in a workspace without is not', async ({
    env
  }) => {
    test.setTimeout(240_000)
    env.launchEnv.KOLOFT_TEST_CONNECTOR = '1'
    seedSettings(env, { hintsOff: true, pluginsOn: { butler: false } })
    installCodex(env)
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    const app = await launchApp(env)
    const page = await app.firstWindow()
    try {
      await waitBooted(page)
      await assignTestAccount(page, env.workspaces.a)

      const starts = (): string[] =>
        agyStarts(fakeCodexLog<LogLine>(env, 'fake-agy-injected.jsonl'))
      await newSessionInWith(page, path.basename(env.workspaces.a), 'Antigravity')
      await expect(wsRows(page, path.basename(env.workspaces.a)).first()).toHaveAttribute(
        'data-tab-id',
        /.+/,
        { timeout: 60_000 }
      )
      await expect
        .poll(
          async () => {
            if (starts().length === 0) await runIn(page, centerTerm(page), 'first words')
            return starts().length
          },
          { timeout: 60_000, intervals: [3000] }
        )
        .toBeGreaterThan(0)
      expect(starts()[0]).toContain(ASSIGNED_LINE)

      const told = (ws: string): string[] =>
        codexInstructions(
          fakeCodexLog<LogLine>(env, 'fake-codex-server-calls.jsonl'),
          fs.realpathSync(ws)
        )
      for (const ws of [env.workspaces.a, env.workspaces.b]) {
        await newSessionInWith(page, path.basename(ws), 'Codex')
        await expect.poll(() => told(ws).length, { timeout: 60_000 }).toBeGreaterThan(0)
      }
      for (const text of told(env.workspaces.a)) expect(text).toContain(ASSIGNED_LINE)
      for (const text of told(env.workspaces.b)) expect(text).not.toContain(ASSIGNED_LINE)
    } finally {
      await quitAndClose(app)
    }
  })

  test('on a remote workspace with an assigned connector, a Claude Code, Codex and Antigravity session are each told its name and command', async ({
    env
  }) => {
    test.setTimeout(480_000)
    env.launchEnv.KOLOFT_TEST_CONNECTOR = '1'
    seedSettings(env, { hintsOff: true, pluginsOn: { butler: false } })
    for (const agent of OTHER_AGENTS_ON_THE_MACHINE) agent.install(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await assignTestAccount(page, remoteKey(env))

      const before = readAllCalls(env).length
      await newSessionInWith(page, REMOTE_WS_NAME, 'Claude')
      await expect.poll(() => readAllCalls(env).length, { timeout: 60_000 }).toBe(before + 1)
      expect(readAllCalls(env)[before].argv.join(' ')).toContain(ASSIGNED_LINE)

      const rows = wsRows(page, REMOTE_WS_NAME)
      for (const [i, agent] of OTHER_AGENTS_ON_THE_MACHINE.entries()) {
        await newSessionInWith(page, REMOTE_WS_NAME, agent.label)
        await agent.bound?.(page)
        await expect(rows).toHaveCount(i + 2, { timeout: 60_000 })
        const pending = rows.and(page.locator('.st-pending'))
        await expect
          .poll(
            async () => {
              const tab = await pending
                .first()
                .getAttribute('data-tab-id', { timeout: 1000 })
                .catch(() => null)
              if (!tab) return 0
              await page.evaluate((t) => window.api.terminal.write(t, 'first words\r'), tab)
              return pending.count()
            },
            { message: `${agent.label} binds`, timeout: 90_000, intervals: [3000] }
          )
          .toBe(0)
      }
      await expect
        .poll(
          () =>
            codexInstructions(machineCodexLog<LogLine>(env, 'fake-codex-server-calls.jsonl'))
              .length,
          { timeout: 60_000 }
        )
        .toBe(1)
      expect(
        codexInstructions(machineCodexLog<LogLine>(env, 'fake-codex-server-calls.jsonl'))[0]
      ).toContain(ASSIGNED_LINE)
      const agy = agyStarts(machineCodexLog<LogLine>(env, 'fake-agy-injected.jsonl'))
      expect(agy).toHaveLength(1)
      expect(agy[0]).toContain(ASSIGNED_LINE)
    } finally {
      await quitAndClose(app)
    }
  })
})
test.describe('A setup tab across Restart Session', () => {
  test('after Restart Session the setup tab keeps its banner, and connector-setup still answers in the restarted tab', async ({
    env
  }) => {
    env.launchEnv.KOLOFT_TEST_CONNECTOR = '1'
    seedSettings(env, { hintsOff: true, pluginsOn: { butler: false } })
    const app = await launchApp(env)
    const page = await app.firstWindow()
    try {
      await waitBooted(page)
      const firstTabId = await startSetupTab(page)
      let previous = -1
      await expect
        .poll(
          () => {
            const size = collectTranscriptText(env.home).length
            const settled = size > 0 && size === previous
            previous = size
            return settled
          },
          { timeout: STEP_TIMEOUT_MS, intervals: [400] }
        )
        .toBe(true)

      await triggerRestart(app)
      let restartedTabId = ''
      await expect
        .poll(
          async () => {
            const list = await page.evaluate(() => window.api.connectors.listSetupSessions())
            restartedTabId = list[0]?.tabId ?? ''
            return restartedTabId && restartedTabId !== firstTabId
          },
          { timeout: STEP_TIMEOUT_MS }
        )
        .toBe(true)
      await expect(page.locator('.connector-setup-bar')).toContainText('Connect Test Service')

      await runKoloftInTab(page, restartedTabId, 'connector-setup status')
      await expect
        .poll(() => unwrappedTerminalText(page, restartedTabId), { timeout: STEP_TIMEOUT_MS })
        .toContain('Setup status: in progress')
    } finally {
      await quitAndClose(app)
    }
  })
})
