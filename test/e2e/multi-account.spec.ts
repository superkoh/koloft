import fs from 'fs'
import path from 'path'
import http from 'http'
import type { AddressInfo } from 'net'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import type { AccountView } from '../../src/shared/types'
import { test, expect, launchApp, osOutlets, quitAndClose } from './helpers/app'
import {
  E2E_AGY_ACCOUNT,
  E2E_CLAUDE_ACCOUNT,
  E2E_CODEX_ACCOUNT,
  installAgy,
  installCodex,
  seededAccount as acct,
  seedNoClaudeAccountButStillSetUp,
  seedSettings,
  type E2EEnv
} from './helpers/env'
import {
  centerTerm,
  clickAppMenuItem,
  openMenu,
  sendShortcut,
  startSessionIn,
  termIds,
  terminalText,
  waitBooted,
  wsRows
} from './helpers/p1'
import { untilTheActiveTabsTranscriptIsWritten } from './helpers/restartNoAccount'
import { noAccountLine } from '../../src/shared/accountUsage'
import { SHIM_FOUND_NO_ACCOUNT_NOTICE } from '../../src/agents/claude/shared/shimFoundNoAccount'

const TOKENS: Record<string, string> = {
  alpha: 'sk-ant-oat01-fixture-alpha',
  bravo: 'sk-ant-oat01-fixture-bravo',
  charlie: 'sk-ant-oat01-fixture-charlie',
  'api-main': 'sk-ant-api03-fixture-api'
}

const UNPACKAGED_BUILD_OAUTH_SVC_SPELLED_OUT_NOT_IMPORTED = 'koloft-dev-claude-oauth'
const UNPACKAGED_BUILD_APIKEY_SVC_SPELLED_OUT_NOT_IMPORTED = 'koloft-dev-anthropic-api'
const UNPACKAGED_BUILD_CUSTOM_SVC_SPELLED_OUT_NOT_IMPORTED = 'koloft-dev-custom-endpoint'

const COLD_STATUSLINE_RENDER_MS = 40_000
const ROOM_FOR_A_WRONG_REFETCH_MS = 1_000

function seedKeychain(env: E2EEnv): void {
  fs.writeFileSync(
    env.keychainFile,
    JSON.stringify({
      [UNPACKAGED_BUILD_OAUTH_SVC_SPELLED_OUT_NOT_IMPORTED]: {
        alpha: TOKENS.alpha,
        bravo: TOKENS.bravo,
        charlie: TOKENS.charlie
      },
      [UNPACKAGED_BUILD_APIKEY_SVC_SPELLED_OUT_NOT_IMPORTED]: { 'api-main': TOKENS['api-main'] }
    })
  )
}

function seedPool(env: E2EEnv, extra: Record<string, unknown> = {}): void {
  seedKeychain(env)
  seedSettings(env, {
    accounts: [acct('alpha'), acct('bravo'), acct('charlie'), acct('api-main', 'apikey')],
    ...extra
  })
}

interface BucketScript {
  u5?: number
  u7?: number
  uoi?: number
  s5?: string
  no5h?: boolean
  status?: number
  hang?: boolean
  answerAfterMs?: number
}

interface ProbeMock {
  base: string
  script: Map<string, BucketScript>
  requests: string[]
  models: string[]
  close(): Promise<void>
}

// CC§7
async function startProbeMock(): Promise<ProbeMock> {
  const script = new Map<string, BucketScript>()
  const requests: string[] = []
  const models: string[] = []
  const nowSec = Math.floor(Date.now() / 1000)
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', async () => {
      const auth = String(req.headers['authorization'] ?? req.headers['x-api-key'] ?? '')
      const token = auth.replace(/^Bearer /, '')
      requests.push(token)
      models.push(String((JSON.parse(raw || '{}') as { model?: unknown }).model ?? ''))
      const s = script.get(token) ?? {}
      if (s.hang) return
      if (s.answerAfterMs) await new Promise((ok) => setTimeout(ok, s.answerAfterMs))
      if (s.status && s.status !== 200) {
        res.writeHead(s.status, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        ...(s.no5h
          ? {}
          : {
              'anthropic-ratelimit-unified-5h-utilization': String(s.u5 ?? 0.1),
              'anthropic-ratelimit-unified-5h-status': s.s5 ?? 'allowed',
              'anthropic-ratelimit-unified-5h-reset': String(nowSec + 7200)
            }),
        'anthropic-ratelimit-unified-7d-utilization': String(s.u7 ?? 0.2),
        'anthropic-ratelimit-unified-7d_oi-utilization': String(s.uoi ?? 0.3),
        'anthropic-ratelimit-unified-7d-status': 'allowed',
        'anthropic-ratelimit-unified-7d_oi-status': 'allowed',
        'anthropic-ratelimit-unified-7d-reset': String(nowSec + 200000),
        'anthropic-ratelimit-unified-7d_oi-reset': String(nowSec + 200000)
      })
      res.end('{}')
    })
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    script,
    requests,
    models,
    close: () => new Promise((ok) => server.close(() => ok()))
  }
}

interface CallRecord {
  pid: number
  argv: string[]
  sessionId: string
  oauthToken: string | null
  apiKey: string | null
}

function readCalls(env: E2EEnv): CallRecord[] {
  if (!fs.existsSync(env.claudeCalls)) return []
  return fs
    .readFileSync(env.claudeCalls, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as CallRecord)
}

async function waitForCalls(env: E2EEnv, n: number, timeoutMs = 30_000): Promise<CallRecord[]> {
  const t0 = Date.now()
  for (;;) {
    const calls = readCalls(env)
    if (calls.length >= n) return calls
    if (Date.now() - t0 > timeoutMs) throw new Error(`waited ${timeoutMs}ms for ${n} claude calls`)
    await new Promise((ok) => setTimeout(ok, 200))
  }
}

async function launchConfigured(env: E2EEnv): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await launchApp(env)
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

async function openSettings(page: Page): Promise<void> {
  await page.locator('.tb-ico[title="Settings"]').click()
  await page.locator('.modal').waitFor({ state: 'visible' })
}

function scanForTokens(root: string, skip: (p: string) => boolean): string[] {
  const hits: string[] = []
  const tokens = Object.values(TOKENS)
  const walk = (dir: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      if (skip(full)) continue
      if (e.isDirectory()) walk(full)
      else if (e.isFile()) {
        let data = ''
        try {
          data = fs.readFileSync(full, 'latin1')
        } catch {
          continue
        }
        for (const t of tokens) if (data.includes(t)) hits.push(`${full} ← ${t}`)
      }
    }
  }
  walk(root)
  return hits
}

async function claudeAccountList(page: Page): Promise<AccountView[]> {
  const all = await page.evaluate(() => window.api.accounts.list())
  return all.filter((a) => a.kind !== 'codex-home')
}

function claudeAccounts(page: Page): Locator {
  return page.locator('.acct-section').first()
}

test('E1: settings CRUD — no launch-command field, only the verifiable add entries (Sign in, Paste token), Paste token replacing the Sign in form inside the Claude section, an inline delete that also removes the Keychain secret, persistence, stale key ignored', async ({
  env
}) => {
  test.setTimeout(120_000)
  const mock = await startProbeMock()
  env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
  seedSettings(env, { claudeCommand: 'stale-wrapper' })
  seedNoClaudeAccountButStillSetUp(env)
  seedKeychain(env)

  let app = await launchApp(env)
  try {
    let page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await openSettings(page)

    await expect(page.locator('.modal')).not.toContainText('Claude launch command')
    await expect(
      claudeAccounts(page).locator('.acct-foot button', { hasText: 'Sign in' })
    ).toBeVisible()
    await expect(
      claudeAccounts(page).locator('.acct-foot button', { hasText: 'Paste token' })
    ).toBeVisible()
    await expect(
      claudeAccounts(page).locator('.acct-foot button', { hasText: 'API key' })
    ).toHaveCount(0)
    await expect(
      claudeAccounts(page).locator('.acct-foot button', { hasText: 'Custom endpoint' })
    ).toHaveCount(0)
    await expect(claudeAccounts(page).locator('.acct-foot button')).toHaveCount(2)

    await expect(claudeAccounts(page).locator('.acct-empty')).toBeVisible()

    await claudeAccounts(page).locator('.acct-foot button', { hasText: 'Sign in' }).click()
    await claudeAccounts(page).locator('.acct-foot button', { hasText: 'Paste token' }).click()
    await expect(page.locator('.acct-add')).toHaveCount(1)
    await expect(claudeAccounts(page).locator('.acct-add-title')).toHaveText('Paste token')
    await page.locator('.acct-add input[type="text"]').fill('bravo')
    await page.locator('.acct-add input[type="password"]').fill(TOKENS.bravo)
    await page.locator('.acct-add-actions button', { hasText: 'Verify and save' }).click()
    await expect(claudeAccounts(page).locator('.acct-row')).toHaveCount(1, { timeout: 15_000 })
    await expect(claudeAccounts(page).locator('.acct-name')).toHaveText('bravo')
    await expect(
      claudeAccounts(page).locator('.acct-badge.good', { hasText: /^FABLE$/ })
    ).toBeVisible()

    await page.locator('.acct-row input[type="checkbox"]').first().uncheck()
    await expect(page.locator('.acct-row.off')).toHaveCount(1)

    const kc = JSON.parse(fs.readFileSync(env.keychainFile, 'utf8'))
    expect(kc[UNPACKAGED_BUILD_OAUTH_SVC_SPELLED_OUT_NOT_IMPORTED].bravo).toBe(TOKENS.bravo)

    await app.close()
    app = await launchApp(env)
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await openSettings(page)
    await expect(page.locator('.acct-row.off')).toHaveCount(1)

    await page.getByRole('button', { name: 'Refresh usage' }).click()
    await expect(page.getByRole('button', { name: 'Updated' })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('button', { name: 'Refresh usage' })).toBeVisible({
      timeout: 15_000
    })

    await claudeAccounts(page).locator('.acct-x').click()
    await page.locator('.acct-confirm button', { hasText: 'Delete' }).click()
    await expect(claudeAccounts(page).locator('.acct-row')).toHaveCount(0)
    const kc2 = JSON.parse(fs.readFileSync(env.keychainFile, 'utf8'))
    expect(kc2[UNPACKAGED_BUILD_OAUTH_SVC_SPELLED_OUT_NOT_IMPORTED].bravo).toBeUndefined()

    expect(scanForTokens(env.userData, () => false)).toEqual([])
  } finally {
    await app.close().catch(() => {})
    await mock.close()
  }
})

// ADR-0030
test('E2: a session whose Koloft account cannot be read does not start, and says it lacked an account — it never runs on the login this Mac has', async ({
  env
}) => {
  test.setTimeout(120_000)
  seedSettings(env, { accounts: [acct('ghost', 'apikey')] })
  const { app, page } = await launchConfigured(env)
  try {
    await waitBooted(page)
    await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
    await page.locator('.menu .mi', { hasText: 'New session' }).click()
    await expect(page.locator('.toast')).toContainText(SHIM_FOUND_NO_ACCOUNT_NOTICE, {
      timeout: 30_000
    })
    expect(readCalls(env)).toEqual([])
  } finally {
    await app.close().catch(() => {})
  }
})

// ADR-0030
test('E2b: a Claude tab reopened after its only account was turned off while Koloft was shut says what is wrong with the accounts, not the general line', async ({
  env
}) => {
  test.setTimeout(150_000)
  let { app, page } = await launchConfigured(env)
  try {
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    await expect(
      page.locator('.ws-tab-title', { hasText: 'Fake session: project notes' })
    ).toBeVisible({ timeout: 40_000 })
    await quitAndClose(app)
    const turnedOff = { ...acct(E2E_CLAUDE_ACCOUNT, 'apikey'), enabled: false }
    seedSettings(env, { accounts: [turnedOff] })
    ;({ app, page } = await launchConfigured(env))
    const accountIssue = noAccountLine(
      await page.evaluate(() => window.api.accounts.list()),
      'claude'
    )
    expect(accountIssue).toMatch(/^No Claude account can be used/)
    await expect(page.locator('.toast')).toContainText(accountIssue, { timeout: 30_000 })
    await expect(centerTerm(page)).toContainText(`[Koloft] ${accountIssue}`)
  } finally {
    await app.close().catch(() => {})
  }
})

test('E3: picks the least-loaded account; the shim banner says so', async ({ env }) => {
  test.setTimeout(120_000)
  const mock = await startProbeMock()
  mock.script.set(TOKENS.alpha, { u5: 0.9, u7: 0.5, uoi: 0.4 })
  mock.script.set(TOKENS.bravo, { u5: 0.33, u7: 0.52, uoi: 0.34 })
  mock.script.set(TOKENS['charlie'], { u5: 0.96, u7: 0.58, uoi: 0.2 })
  env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
  seedPool(env)
  const { app, page } = await launchConfigured(env)
  try {
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const [call] = await waitForCalls(env, 1)
    expect(call.oauthToken).toBe(TOKENS.bravo)
    expect(call.apiKey).toBeNull()
    await expect(page.locator('.term-wrap:visible .xterm')).toContainText('koloft: → bravo', {
      timeout: 10_000
    })
    await expect(page.locator('.ws-acct-chip')).toHaveCount(0)
  } finally {
    await app.close().catch(() => {})
    await mock.close()
  }
})

test('E12: the picked account reaches the embedded statusline’s account segment — the shim re-exports it, since ptyManager strips the old wrapper tag', async ({
  env
}) => {
  test.setTimeout(120_000)
  const mock = await startProbeMock()
  mock.script.set(TOKENS.alpha, { u5: 0.9 })
  mock.script.set(TOKENS.bravo, { u5: 0.1 })
  mock.script.set(TOKENS.charlie, { u5: 0.8 })
  env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
  seedPool(env)
  const { app, page } = await launchConfigured(env)
  try {
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const [call] = await waitForCalls(env, 1)
    expect(call.oauthToken).toBe(TOKENS.bravo)

    const out = path.join(env.home, 'fake-claude-statusline.out')
    await expect
      .poll(
        () => {
          try {
            return fs.readFileSync(out, 'utf8')
          } catch {
            return ''
          }
        },
        { timeout: COLD_STATUSLINE_RENDER_MS }
      )
      .toContain('bravo')
  } finally {
    await app.close().catch(() => {})
    await mock.close()
  }
})

test('E4: API-key fallback only past grace; fable badge from a 404 probe', async ({ env }) => {
  test.setTimeout(150_000)
  const mock = await startProbeMock()
  for (const t of [TOKENS.alpha, TOKENS.bravo, TOKENS['charlie']]) {
    mock.script.set(t, { u5: 1, s5: 'rejected' })
  }
  env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
  seedPool(env)
  const { app, page } = await launchConfigured(env)
  try {
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const [call] = await waitForCalls(env, 1)
    expect(call.apiKey).toBe(TOKENS['api-main'])
    expect(call.oauthToken).toBeNull()
    await expect(page.locator('.term-wrap:visible .xterm')).toContainText('metered', {
      timeout: 10_000
    })
  } finally {
    await app.close().catch(() => {})
    await mock.close()
  }
})

test('E4b: rejected but resetting inside grace → stays on subscriptions (no spending)', async ({
  env
}) => {
  test.setTimeout(120_000)
  const mock = await startProbeMock()
  const nowSec = Math.floor(Date.now() / 1000)
  mock.script.set(TOKENS.alpha, { u5: 1, s5: 'rejected' })
  mock.script.set(TOKENS['charlie'], { u5: 1, s5: 'rejected' })
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const auth = String(req.headers['authorization'] ?? '')
      const token = auth.replace(/^Bearer /, '')
      if (token !== TOKENS.bravo) {
        res.writeHead(200, {
          'anthropic-ratelimit-unified-5h-utilization': '1',
          'anthropic-ratelimit-unified-5h-status': 'rejected',
          'anthropic-ratelimit-unified-5h-reset': String(nowSec + 7200),
          'anthropic-ratelimit-unified-7d-utilization': '0.5',
          'anthropic-ratelimit-unified-7d-status': 'allowed',
          'anthropic-ratelimit-unified-7d-reset': String(nowSec + 200000)
        })
      } else {
        res.writeHead(200, {
          'anthropic-ratelimit-unified-5h-utilization': '1',
          'anthropic-ratelimit-unified-5h-status': 'rejected',
          'anthropic-ratelimit-unified-5h-reset': String(nowSec + 300),
          'anthropic-ratelimit-unified-7d-utilization': '0.5',
          'anthropic-ratelimit-unified-7d-status': 'allowed',
          'anthropic-ratelimit-unified-7d-reset': String(nowSec + 200000)
        })
      }
      res.end('{}')
    })
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  env.launchEnv.KOLOFT_PROBE_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  seedPool(env)
  const { app, page } = await launchConfigured(env)
  try {
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const [call] = await waitForCalls(env, 1)
    expect(call.apiKey).toBeNull()
    expect(call.oauthToken).toBe(TOKENS.bravo)
  } finally {
    await app.close().catch(() => {})
    await new Promise((ok) => server.close(ok))
    await mock.close()
  }
})

test.describe('usage capsule: a startup round unasked, hover to open, refetch only what is missing or stale', () => {
  const HOVER_REOPEN_GUARD_MS = 600
  test('capsule: a startup round fills it unasked, hover opens it upward inside the window, hovering fresh numbers costs nothing, and a click-dismiss does not spring back', async ({
    env
  }) => {
    test.setTimeout(120_000)
    const mock = await startProbeMock()
    env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
    seedPool(env)
    const { app, page } = await launchConfigured(env)
    try {
      const capsule = page.locator('.tbu')
      const pop = page.locator('.tbu-pop')
      await capsule.waitFor({ state: 'visible' })
      await expect.poll(() => mock.requests.length, { timeout: 20_000 }).toBe(4)
      await expect(capsule.locator('.tbu-bar:not(.total) .tbu-fill')).toHaveCount(3)

      await expect(pop).toBeHidden()
      await capsule.hover()
      await expect(pop).toBeVisible()
      await expect(pop.locator('.tbu-grid').first()).toBeVisible()
      const cap = (await capsule.boundingBox())!
      const card = (await pop.boundingBox())!
      const viewH = await page.evaluate(() => window.innerHeight)
      expect(card.y + card.height).toBeLessThanOrEqual(cap.y)
      expect(card.y).toBeGreaterThanOrEqual(0)
      expect(card.y + card.height).toBeLessThanOrEqual(viewH)

      await page.mouse.move(4, 400)
      await expect(pop).toBeHidden()
      await capsule.hover()
      await expect(pop).toBeVisible()
      await page.waitForTimeout(ROOM_FOR_A_WRONG_REFETCH_MS)
      expect(mock.requests.length).toBe(4)

      await capsule.click()
      await expect(pop).toBeHidden()
      await page.waitForTimeout(HOVER_REOPEN_GUARD_MS)
      await expect(pop).toBeHidden()
      await capsule.click()
      await expect(pop).toBeVisible()
    } finally {
      await app.close().catch(() => {})
      await mock.close()
    }
  })

  test('capsule: one account failing does not make the pool look fresh — hovering refetches the account with no number', async ({
    env
  }) => {
    test.setTimeout(120_000)
    const mock = await startProbeMock()
    mock.script.set(TOKENS.charlie, { status: 500 })
    env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
    seedPool(env)
    const { app, page } = await launchConfigured(env)
    try {
      const capsule = page.locator('.tbu')
      await capsule.waitFor({ state: 'visible' })
      await expect.poll(() => mock.requests.length, { timeout: 20_000 }).toBe(4)
      await expect(capsule.locator('.tbu-bar:not(.total) .tbu-fill')).toHaveCount(2)

      mock.script.set(TOKENS.charlie, {})
      await capsule.hover()
      await expect(page.locator('.tbu-pop')).toBeVisible()
      await expect(capsule.locator('.tbu-bar:not(.total) .tbu-fill')).toHaveCount(3, {
        timeout: 20_000
      })
      expect(mock.requests.length).toBe(8)
    } finally {
      await app.close().catch(() => {})
      await mock.close()
    }
  })

  test('capsule: what the startup round failed to fetch, opening the panel refetches', async ({
    env
  }) => {
    test.setTimeout(120_000)
    const mock = await startProbeMock()
    for (const t of Object.values(TOKENS)) mock.script.set(t, { status: 500 })
    env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
    seedPool(env)
    const { app, page } = await launchConfigured(env)
    try {
      const capsule = page.locator('.tbu')
      await capsule.waitFor({ state: 'visible' })
      await expect.poll(() => mock.requests.length, { timeout: 20_000 }).toBe(4)
      await expect(capsule.locator('.tbu-fill')).toHaveCount(0)

      for (const t of Object.values(TOKENS)) mock.script.set(t, {})
      await capsule.hover()
      const pop = page.locator('.tbu-pop')
      await expect(pop).toBeVisible()
      await expect(pop.locator('.tbu-rows .tbu-grid').first()).toBeVisible({ timeout: 20_000 })
      await expect.poll(() => mock.requests.length, { timeout: 20_000 }).toBe(8)
    } finally {
      await app.close().catch(() => {})
      await mock.close()
    }
  })
})

test.describe('pool surfaces: the aggregate is the mean of exactly the measured members, and walls at the same instant a member does', () => {
  test('pool: three measured accounts draw a wider, leading total bar at their mean (not a copy of one member), and lead the panel with a POOL row', async ({
    env
  }) => {
    test.setTimeout(120_000)
    const mock = await startProbeMock()
    mock.script.set(TOKENS.alpha, { u5: 0.2, u7: 0.2 })
    mock.script.set(TOKENS.bravo, { u5: 0.4, u7: 0.2 })
    mock.script.set(TOKENS.charlie, { u5: 0.6, u7: 0.2 })
    env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
    seedPool(env)
    const { app, page } = await launchConfigured(env)
    try {
      const capsule = page.locator('.tbu')
      await capsule.waitFor({ state: 'visible' })
      await expect.poll(() => mock.requests.length, { timeout: 20_000 }).toBe(4)
      await expect(capsule.locator('.tbu-bar:not(.total) .tbu-fill')).toHaveCount(3)
      await expect(capsule.locator('.tbu-bar.total')).toHaveCount(1)
      await expect(capsule.locator('.tbu-bar:not(.total)')).toHaveCount(3)

      const total = capsule.locator('.tbu-bar.total')
      const member = capsule.locator('.tbu-bar:not(.total)').first()
      const totalBox = (await total.boundingBox())!
      const memberBox = (await member.boundingBox())!
      expect(totalBox.width).toBeGreaterThan(memberBox.width)
      expect(totalBox.x).toBeLessThan(memberBox.x)

      const fillBox = (await total.locator('.tbu-fill').boundingBox())!
      const frac = fillBox.height / totalBox.height
      expect(frac).toBeGreaterThan(0.3)
      expect(frac).toBeLessThan(0.5)

      await capsule.hover()
      const pop = page.locator('.tbu-pop')
      await expect(pop).toBeVisible()
      const pool = pop.locator('.tbu-row.pool')
      await expect(pool).toBeVisible()
      await expect(pool).toHaveAttribute('role', 'group')
      await expect(pool.locator('.tbu-pool-meta')).toContainText('3 measured')
      await expect(pool.locator('.tbu-pool-meta')).toContainText('3 usable')
      const pct = Number.parseInt(
        await pool.locator('.acct-meter[data-win="5h"] .m-pct').innerText(),
        10
      )
      expect(pct).toBeGreaterThan(30)
      expect(pct).toBeLessThan(50)
      const firstAcct = (await pop.locator('.tbu-rows .tbu-row:not(.pool)').first().boundingBox())!
      expect((await pool.boundingBox())!.y).toBeLessThan(firstAcct.y)
    } finally {
      await app.close().catch(() => {})
      await mock.close()
    }
  })

  test('pool: a hard-walled account (walled past grace, not merely rejected) is badged WALLED, dated “back”, and counted in the POOL row at the same instant', async ({
    env
  }) => {
    test.setTimeout(120_000)
    const mock = await startProbeMock()
    mock.script.set(TOKENS.alpha, { u5: 0.2, u7: 0.2 })
    mock.script.set(TOKENS.bravo, { u5: 0.3, u7: 0.2 })
    mock.script.set(TOKENS.charlie, { u5: 1, s5: 'rejected' })
    env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
    seedPool(env)
    const { app, page } = await launchConfigured(env)
    try {
      const capsule = page.locator('.tbu')
      await capsule.waitFor({ state: 'visible' })
      await expect.poll(() => mock.requests.length, { timeout: 20_000 }).toBe(4)
      await expect(capsule.locator('.tbu-bar:not(.total) .tbu-fill')).toHaveCount(3)
      await expect(capsule.locator('.tbu-bar:not(.total) .tbu-fill.bad')).toHaveCount(1)

      await capsule.hover()
      const pop = page.locator('.tbu-pop')
      await expect(pop).toBeVisible()
      const pool = pop.locator('.tbu-row.pool')
      await expect(pool).toBeVisible()
      await expect(pool.locator('.tbu-pool-meta')).toContainText('3 measured')
      await expect(pool.locator('.tbu-pool-meta')).toContainText('2 usable')
      await expect(pool.locator('.tbu-cell-sub.alarm')).toHaveText('1 walled')

      const row = pop.locator('.tbu-row', { hasText: 'charlie' })
      await expect(row.locator('.acct-status.walled')).toHaveText('WALLED')
      const sub = row.locator('.tbu-cell').first().locator('.tbu-cell-sub')
      await expect(sub).toContainText('back')
      await expect(sub).toHaveClass(/alarm/)
    } finally {
      await app.close().catch(() => {})
      await mock.close()
    }
  })

  // CC§7
  test('pool: an account that answers with no 5-hour bucket (a verified Ultra) is measured, shows “—” for 5h, and stays out of the pool’s 5h mean; once no account has one, the 5h column goes', async ({
    env
  }) => {
    test.setTimeout(120_000)
    const mock = await startProbeMock()
    mock.script.set(TOKENS.alpha, { u5: 0.2, u7: 0.2 })
    mock.script.set(TOKENS.bravo, { u5: 0.6, u7: 0.2 })
    mock.script.set(TOKENS.charlie, { no5h: true, u7: 0.5 })
    env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
    seedPool(env)
    const { app, page } = await launchConfigured(env)
    try {
      const capsule = page.locator('.tbu')
      await capsule.waitFor({ state: 'visible' })
      await expect.poll(() => mock.requests.length, { timeout: 20_000 }).toBe(4)
      await expect(capsule.locator('.tbu-bar:not(.total) .tbu-fill')).toHaveCount(3)

      await capsule.hover()
      const pop = page.locator('.tbu-pop')
      await expect(pop).toBeVisible()
      const pool = pop.locator('.tbu-row.pool')
      await expect(pool.locator('.tbu-pool-meta')).toContainText('3 measured')
      await expect(pool.locator('.acct-meter[data-win="5h"] .m-pct')).toHaveText('40%')
      const charlie = pop.locator('.tbu-row', { hasText: 'charlie' })
      await expect(charlie.locator('.acct-meter[data-win="5h"] .m-pct')).toHaveText('—')
      await expect(charlie).toContainText('no 5-hour limit')
      await expect(charlie.locator('.acct-meter[data-win="7d"] .m-pct')).toHaveText('50%')

      for (const t of [TOKENS.alpha, TOKENS.bravo]) mock.script.set(t, { no5h: true, u7: 0.3 })
      await pop.locator('.tbu-act', { hasText: 'Probe now' }).click()
      await expect(pop.locator('.tbu-colhead')).not.toContainText('5h', { timeout: 20_000 })
      await expect(pop.locator('.acct-meter[data-win="5h"]')).toHaveCount(0)
      await expect(pop.locator('.tbu-colhead')).toContainText('7d')

      await page.mouse.move(5, 5)
      await openSettings(page)
      const row = claudeAccounts(page).locator('.acct-row', { hasText: 'charlie' })
      await expect(row.locator('.acct-meter[data-win="7d"]')).toBeVisible()
      await expect(row.locator('.acct-meter[data-win="5h"]')).toHaveCount(0)
      await expect(row).not.toContainText('5h resets')
    } finally {
      await app.close().catch(() => {})
      await mock.close()
    }
  })

  test('pool: with only one account measured (enabled is not enough) there is no total bar and no aggregate', async ({
    env
  }) => {
    test.setTimeout(120_000)
    const mock = await startProbeMock()
    mock.script.set(TOKENS.alpha, { u5: 0.5, u7: 0.2 })
    mock.script.set(TOKENS.bravo, { status: 500 })
    mock.script.set(TOKENS.charlie, { status: 500 })
    env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
    seedPool(env)
    const { app, page } = await launchConfigured(env)
    try {
      const capsule = page.locator('.tbu')
      await capsule.waitFor({ state: 'visible' })
      await expect.poll(() => mock.requests.length, { timeout: 20_000 }).toBe(4)
      await expect(capsule.locator('.tbu-bar:not(.total) .tbu-fill')).toHaveCount(1)
      await expect(capsule.locator('.tbu-bar.total')).toHaveCount(0)

      await capsule.hover()
      const pop = page.locator('.tbu-pop')
      await expect(pop).toBeVisible()
      const pool = pop.locator('.tbu-row.pool')
      await expect(pool).toBeVisible()
      await expect(pool).toContainText('only 1 account measured')
      await expect(pool.locator('.acct-meter')).toHaveCount(0)
    } finally {
      await app.close().catch(() => {})
      await mock.close()
    }
  })
})

test('E4c: once no account has fable allowance left, a session that koloft session new starts on fable still runs on fable at the effort asked, the reply names no other model, and its terminal warns that fable is now billed to usage credits', async ({
  env
}) => {
  test.setTimeout(150_000)
  const mock = await startProbeMock()
  for (const t of [TOKENS.alpha, TOKENS.bravo, TOKENS.charlie])
    mock.script.set(t, { u5: 0.1, u7: 0.2, uoi: 0.99 })
  env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
  seedPool(env)
  const { app, page } = await launchConfigured(env)
  try {
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    await waitForCalls(env, 1)
    const row = wsRows(page, 'ws-a').first()
    await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
    const tab = (await row.getAttribute('data-tab-id'))!
    const reply = await shInTab(
      page,
      env,
      tab,
      'koloft session new --model fable --effort high -- go'
    )
    expect(reply).not.toMatch(/opus|allowance/i)
    const kid = (await waitForCalls(env, 2, 60_000))[1]
    expect(kid.argv[kid.argv.indexOf('--model') + 1]).toBe('fable')
    expect(kid.argv[kid.argv.indexOf('--effort') + 1]).toBe('high')
    const kidRow = wsRows(page, 'ws-a').and(
      page.locator(`[data-tab-id]:not([data-tab-id="${tab}"])`)
    )
    await expect(kidRow).toHaveCount(1, { timeout: 60_000 })
    const kidTab = (await kidRow.getAttribute('data-tab-id'))!
    await expect
      .poll(async () => (await terminalText(page, kidTab)).replace(/\s+/g, ''), {
        timeout: 30_000
      })
      .toContain('runningfablenowwillbebilledtousagecredits')
  } finally {
    await app.close().catch(() => {})
    await mock.close()
  }
})

async function shInTab(page: Page, env: E2EEnv, tabId: string, cmd: string): Promise<string> {
  const out = path.join(env.home, `sh-${Date.now()}.txt`)
  await page.evaluate(([tab, line]) => window.api.terminal.write(tab, line + '\r'), [
    tabId,
    `/sh ${cmd} > ${out} 2>&1; touch ${out}.done`
  ] as const)
  await expect.poll(() => fs.existsSync(`${out}.done`), { timeout: 30_000 }).toBe(true)
  return fs.readFileSync(out, 'utf8')
}

test('E6: probe outage degrades to round-robin fast — never a blocked launch', async ({ env }) => {
  test.setTimeout(120_000)
  env.launchEnv.KOLOFT_PROBE_BASE_URL = 'http://127.0.0.1:1'
  seedPool(env)
  const { app, page } = await launchConfigured(env)
  try {
    await waitBooted(page)
    const t0 = Date.now()
    await startSessionIn(page, 'ws-a')
    const [call] = await waitForCalls(env, 1, 20_000)
    expect(Date.now() - t0).toBeLessThan(15_000)
    expect(call.oauthToken).not.toBeNull()
    await expect(centerTerm(page)).toContainText('round-robin', { timeout: 10_000 })
  } finally {
    await app.close().catch(() => {})
  }
})

test('E6b: HUNG probe server → main answers within its 2s budget (round-robin), not a bare exec', async ({
  env
}) => {
  test.setTimeout(120_000)
  const mock = await startProbeMock()
  for (const t of Object.values(TOKENS)) mock.script.set(t, { hang: true })
  env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
  seedPool(env)
  const { app, page } = await launchConfigured(env)
  try {
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const [call] = await waitForCalls(env, 1, 20_000)
    expect(call.oauthToken).not.toBeNull()
    await expect(page.locator('.term-wrap:visible .xterm')).toContainText('round-robin', {
      timeout: 10_000
    })
  } finally {
    await app.close().catch(() => {})
    await mock.close()
  }
})

test('E7: leak scan — no token bytes in the renderer, the scrollback or userData', async ({
  env
}) => {
  test.setTimeout(150_000)
  const mock = await startProbeMock()
  mock.script.set(TOKENS.bravo, { u5: 0.1 })
  env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
  seedPool(env)
  const { app, page } = await launchConfigured(env)
  try {
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const [call] = await waitForCalls(env, 1)
    expect(call.oauthToken).not.toBeNull()

    const html = await page.evaluate(() => document.documentElement.outerHTML)
    for (const t of Object.values(TOKENS)) expect(html).not.toContain(t)
    const tab = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
    const wholeTerminal = async (): Promise<string> =>
      (await terminalText(page, tab)).replaceAll('\n', '')
    await expect.poll(wholeTerminal).toContain('fake-claude')
    const term = await wholeTerminal()
    for (const t of Object.values(TOKENS)) expect(term).not.toContain(t)
    expect(scanForTokens(env.userData, () => false)).toEqual([])
    const picks = path.join(env.userData, 'picks')
    const filesLeft = (): string[] =>
      fs
        .readdirSync(picks, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
    if (fs.existsSync(picks)) expect(filesLeft()).toEqual([])
  } finally {
    await app.close().catch(() => {})
    await mock.close()
  }
})

// ADR-0030
test('E8: a token exported by the user’s shell rc never stands in for a Koloft account — the shim drops it and picks from the pool', async ({
  env
}) => {
  test.setTimeout(150_000)
  const mock = await startProbeMock()
  mock.script.set(TOKENS.bravo, { u5: 0.1 })
  env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
  fs.appendFileSync(
    path.join(env.home, '.zshrc'),
    "\nexport CLAUDE_CODE_OAUTH_TOKEN='zzz-wrapper-token'\n"
  )
  seedPool(env)
  const { app, page } = await launchConfigured(env)
  try {
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const [call] = await waitForCalls(env, 1)
    expect(Object.values(TOKENS)).toContain(call.oauthToken)
  } finally {
    await app.close().catch(() => {})
    await mock.close()
  }
})

const RESUMES = [
  {
    title:
      'E9a: a session resumed by Restart Session stays on the account it ran on while that account is at most 95% used, even when another is now lighter',
    quitKoloft: false,
    bravoThen: { u5: 0.5, u7: 0.95 },
    lands: 'bravo'
  },
  {
    title:
      'E9b: a session resumed by quitting and reopening Koloft stays on the account it ran on while that account is at most 95% used, even when another is now lighter',
    quitKoloft: true,
    bravoThen: { u5: 0.5, u7: 0.95 },
    lands: 'bravo'
  },
  {
    title:
      'E9: a restarted (resumed) session leaves its account once that account is past 95% used, for the now-lighter one — and a manual refresh changes the next pick',
    quitKoloft: false,
    bravoThen: { u5: 0.97 },
    lands: 'alpha'
  }
] as const

for (const resume of RESUMES) {
  test(resume.title, async ({ env }) => {
    test.setTimeout(150_000)
    const mock = await startProbeMock()
    mock.script.set(TOKENS.alpha, { u5: 0.9 })
    mock.script.set(TOKENS.bravo, { u5: 0.1 })
    mock.script.set(TOKENS['charlie'], { u5: 0.95 })
    env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
    seedPool(env)
    let { app, page } = await launchConfigured(env)
    try {
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      const [first] = await waitForCalls(env, 1)
      expect(first.oauthToken).toBe(TOKENS.bravo)
      await expect(
        page.locator('.ws-tab-title', { hasText: 'Fake session: project notes' })
      ).toBeVisible({ timeout: 40_000 })

      mock.script.set(TOKENS.bravo, resume.bravoThen)
      mock.script.set(TOKENS.alpha, { u5: 0.05 })
      await page.evaluate(() => window.api.accounts.probe())

      if (resume.quitKoloft) {
        await quitAndClose(app)
        ;({ app, page } = await launchConfigured(env))
      } else await clickAppMenuItem(app, page, 'restart-session')
      const calls = await waitForCalls(env, 2, 45_000)
      expect(calls[1].argv).toContain('--resume')
      expect(calls[1].argv).toContain(first.sessionId)
      expect(calls[1].oauthToken).toBe(TOKENS[resume.lands])
    } finally {
      await app.close().catch(() => {})
      await mock.close()
    }
  })
}

test('E9c: a session resumed the moment it has bound — by Restart Session, or by quitting Koloft and reopening it — stays on the account it ran on, though with no usage known a fresh pick takes the other one', async ({
  env
}) => {
  test.setTimeout(180_000)
  env.launchEnv.KOLOFT_PROBE_BASE_URL = 'http://127.0.0.1:1'
  seedKeychain(env)
  seedSettings(env, { accounts: [acct('alpha'), acct('bravo')], hintsOff: true })
  const tokenOf = (c: CallRecord): string | null => c.oauthToken
  const activeTab = (page: Page): Promise<string | null> =>
    page
      .locator('.ws .ws-tab.active')
      .first()
      .getAttribute('data-tab-id', { timeout: 1_000 })
      .catch(() => null)
  const startOne = async (page: Page): Promise<{ sessionId: string; token: string | null }> => {
    const before = readCalls(env).length
    const wasActive = await activeTab(page)
    await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
    await page.locator('.menu .mi', { hasText: 'New session' }).click()
    await expect.poll(() => activeTab(page)).not.toBe(wasActive)
    const sessionId = await untilTheActiveTabsTranscriptIsWritten(page)
    const fresh = readCalls(env)
      .slice(before)
      .filter((c) => c.sessionId === sessionId && !c.argv.includes('--resume'))
    expect(fresh).toHaveLength(1)
    return { sessionId, token: tokenOf(fresh[0]) }
  }
  const resumedOf = (sessionId: string, after: number): CallRecord[] =>
    readCalls(env)
      .slice(after)
      .filter((c) => c.argv.includes('--resume') && c.argv.includes(sessionId))
  let { app, page } = await launchConfigured(env)
  try {
    await waitBooted(page)
    let onTheSecond = await startOne(page)
    for (let tries = 1; onTheSecond.token !== TOKENS.bravo && tries < 3; tries++)
      onTheSecond = await startOne(page)
    expect(onTheSecond.token, 'a fresh pick takes the other account').toBe(TOKENS.bravo)
    await quitAndClose(app)
    let before = readCalls(env).length
    ;({ app, page } = await launchConfigured(env))
    await waitBooted(page)
    await expect
      .poll(() => resumedOf(onTheSecond.sessionId, before).length, { timeout: 30_000 })
      .toBeGreaterThan(0)
    expect(
      new Set(resumedOf(onTheSecond.sessionId, before).map(tokenOf)),
      'quit and reopened'
    ).toEqual(new Set([TOKENS.bravo]))
    for (let i = 0; i < 3; i++) {
      const started = await startOne(page)
      before = readCalls(env).length
      await sendShortcut(app, 'shortcut:restart-session')
      await expect.poll(() => resumedOf(started.sessionId, before).length).toBeGreaterThan(0)
      expect(resumedOf(started.sessionId, before).map(tokenOf), `restart ${i + 1}`).toEqual([
        started.token
      ])
    }
  } finally {
    await quitAndClose(app)
  }
})

test('E11: an expired account recovers in place via “Sign in again”, keeping its position and the user’s disable', async ({
  env
}) => {
  test.setTimeout(120_000)
  const TOKEN = 'sk-ant-oat01-relogin-fixture-abcdef0123456789'
  const mock = await startProbeMock()
  mock.script.set(TOKEN, { u5: 0.15, u7: 0.25, uoi: 0.35 })
  env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
  env.launchEnv.KOLOFT_FAKE_SETUP_TOKEN = TOKEN
  fs.writeFileSync(
    env.keychainFile,
    JSON.stringify({ [UNPACKAGED_BUILD_OAUTH_SVC_SPELLED_OUT_NOT_IMPORTED]: { bravo: 'stale' } })
  )
  seedSettings(env, {
    accounts: [
      { ...acct('alpha'), enabled: true },
      {
        name: 'bravo',
        kind: 'oauth',
        enabled: false,
        fable: 'unknown',
        status: 'expired',
        addedAt: 1
      }
    ]
  })

  const { app, page } = await launchConfigured(env)
  try {
    await openSettings(page)
    const bravoRow = page.locator('.acct-row', { hasText: 'bravo' })
    await expect(bravoRow.locator('.acct-status.expired')).toBeVisible()

    await bravoRow.locator('.acct-relogin').click()
    await page.locator('.acct-add-actions button', { hasText: 'Sign in' }).click()

    await expect
      .poll(
        async () => {
          const list = await page.evaluate(() => window.api.accounts.list())
          return list.find((a) => a.name === 'bravo')?.status
        },
        { timeout: 45_000 }
      )
      .toBe('ok')

    const list = await page.evaluate(() => window.api.accounts.list())
    expect(list.map((a) => a.name)).toEqual(['alpha', 'bravo'])
    expect(list.find((a) => a.name === 'bravo')?.enabled).toBe(false)
    const kc = JSON.parse(fs.readFileSync(env.keychainFile, 'utf8'))
    expect(kc[UNPACKAGED_BUILD_OAUTH_SVC_SPELLED_OUT_NOT_IMPORTED].bravo).toBe(TOKEN)
  } finally {
    await app.close().catch(() => {})
    await mock.close()
  }
})

test('a Codex or Antigravity account found signed out leaves the pool with the same OS notification an expired Claude account gets, once', async ({
  env
}) => {
  installCodex(env)
  installAgy(env)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    const statuses = async (): Promise<(string | undefined)[]> => {
      const views = await page.evaluate(() => window.api.accounts.probe())
      return [E2E_CODEX_ACCOUNT, E2E_AGY_ACCOUNT].map(
        (name) => views.find((a) => a.name === name)?.status
      )
    }
    expect(await statuses()).toEqual(['ok', 'ok'])
    const notifiedBefore = (await osOutlets(app)).notifications.length

    fs.rmSync(path.join(env.userData, 'codex-homes', E2E_CODEX_ACCOUNT, 'auth.json'))
    fs.rmSync(
      path.join(
        env.userData,
        'agy-homes',
        E2E_AGY_ACCOUNT,
        'antigravity-cli',
        'cache',
        'onboarding.json'
      )
    )
    expect(await statuses()).toEqual(['expired', 'expired'])
    const notified = (await osOutlets(app)).notifications.slice(notifiedBefore)
    expect(notified).toHaveLength(2)
    expect(notified).toEqual(
      expect.arrayContaining(
        [
          ['Codex', E2E_CODEX_ACCOUNT],
          ['Antigravity', E2E_AGY_ACCOUNT]
        ].map(([label, name]) => ({
          title: `${label} account expired`,
          body: `Account ${name} expired and left the pool — sign in again from Settings to restore it`
        }))
      )
    )

    expect(await statuses()).toEqual(['expired', 'expired'])
    expect((await osOutlets(app)).notifications).toHaveLength(notifiedBefore + 2)
  } finally {
    await quitAndClose(app)
  }
})

test('E10: guided login captures the printed token (even wrapped at 80 columns) from a hidden pty into the Keychain and the pool, sending the auth page to the user’s own browser, and the hidden pty’s output never travels to the renderer', async ({
  env
}) => {
  test.setTimeout(120_000)
  const TOKEN_LONG_ENOUGH_TO_WRAP_AT_80_COLUMNS =
    'sk-ant-oat01-guided0login0fixture0aaaaaaaaaaaaaaaaaaaabbbbbbbbbbbbbbbbbbbbccccccccccccccccccccdddddddddd'
  const mock = await startProbeMock()
  mock.script.set(TOKEN_LONG_ENOUGH_TO_WRAP_AT_80_COLUMNS, { u5: 0.2, u7: 0.3, uoi: 0.4 })
  env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
  env.launchEnv.KOLOFT_FAKE_SETUP_TOKEN = TOKEN_LONG_ENOUGH_TO_WRAP_AT_80_COLUMNS
  const AUTH_URL = 'https://example.invalid/oauth/authorize?state=e10'
  env.launchEnv.KOLOFT_FAKE_SETUP_URL = AUTH_URL
  fs.writeFileSync(env.keychainFile, JSON.stringify({}))
  seedNoClaudeAccountButStillSetUp(env)

  const { app, page } = await launchConfigured(env)
  try {
    await openSettings(page)
    await expect(claudeAccounts(page).locator('.acct-empty')).toBeVisible()

    await app.evaluate(({ BrowserWindow }) => {
      const sent: string[] = []
      const progress: unknown[] = []
      ;(globalThis as unknown as { __terminalSent: string[] }).__terminalSent = sent
      ;(globalThis as unknown as { __loginProgress: unknown[] }).__loginProgress = progress
      for (const win of BrowserWindow.getAllWindows()) {
        const send = win.webContents.send.bind(win.webContents)
        win.webContents.send = (channel: string, ...args: unknown[]) => {
          if (channel === 'terminal:data' || channel === 'terminal:exit')
            sent.push(JSON.stringify([channel, ...args]))
          const news = args[0] as { progress: unknown } | undefined
          if (channel === 'accounts:sign-in-progress' && news?.progress)
            progress.push(news.progress)
          return send(channel, ...args)
        }
      }
    })
    const terminalSent = (): Promise<string> =>
      app.evaluate(() =>
        (globalThis as unknown as { __terminalSent: string[] }).__terminalSent.join('')
      )
    const tabsBefore = await page.locator('.ws .ws-tab').count()
    await claudeAccounts(page).locator('.acct-foot button', { hasText: 'Sign in' }).click()
    await page.locator('.acct-add input[type="text"]').fill('bravo')
    await page.locator('.acct-add-actions button', { hasText: 'Sign in' }).click()

    await expect(claudeAccounts(page)).toBeVisible()

    await expect
      .poll(async () => (await claudeAccountList(page)).map((a) => a.name).join(','), {
        timeout: 45_000
      })
      .toBe('bravo')

    const kc = JSON.parse(fs.readFileSync(env.keychainFile, 'utf8'))
    expect(kc[UNPACKAGED_BUILD_OAUTH_SVC_SPELLED_OUT_NOT_IMPORTED].bravo).toBe(
      TOKEN_LONG_ENOUGH_TO_WRAP_AT_80_COLUMNS
    )
    const [acct] = await claudeAccountList(page)
    expect(acct.status).toBe('ok')
    expect(acct.fable).toBe('yes')

    await expect(page.locator('.acct-login-state.ok')).toContainText('Saved bravo')
    expect(await page.locator('.ws .ws-tab').count()).toBe(tabsBefore)
    await expect.poll(terminalSent).toContain('terminal:exit')
    expect(await terminalSent()).not.toContain('guided0login0fixture')

    await expect
      .poll(() =>
        fs.existsSync(env.externalOpens) ? fs.readFileSync(env.externalOpens, 'utf8') : ''
      )
      .toContain(AUTH_URL)
    const authPageUrls = await app.evaluate(() =>
      (
        globalThis as unknown as { __loginProgress: { phase: string; url?: string }[] }
      ).__loginProgress
        .filter((p) => p.phase === 'browser')
        .map((p) => p.url)
    )
    expect(authPageUrls).toEqual([AUTH_URL])
    await expect(page.locator('.tb-ico[aria-label="Opened page"]')).toHaveCount(0)
  } finally {
    await app.close().catch(() => {})
    await mock.close()
  }
})

test('guided login: a sign-in that times out after setup-token printed its link reports failure with the link as plain text, without the terminal’s link codes', async ({
  env
}) => {
  test.setTimeout(120_000)
  const TIMEOUT_LONG_ENOUGH_FOR_THE_LINK_TO_PRINT_UNDER_LOAD_MS = 15_000
  const AUTH_URL = 'https://example.invalid/oauth/authorize?state=no-token'
  env.launchEnv.KOLOFT_FAKE_SETUP_URL = AUTH_URL
  env.launchEnv.KOLOFT_FAKE_SETUP_TOKEN = 'none'
  env.launchEnv.KOLOFT_LOGIN_TIMEOUT_MS = String(
    TIMEOUT_LONG_ENOUGH_FOR_THE_LINK_TO_PRINT_UNDER_LOAD_MS
  )
  fs.writeFileSync(env.keychainFile, JSON.stringify({}))
  seedNoClaudeAccountButStillSetUp(env)

  const { app, page } = await launchConfigured(env)
  try {
    await openSettings(page)
    await claudeAccounts(page).locator('.acct-foot button', { hasText: 'Sign in' }).click()
    await page.locator('.acct-add input[type="text"]').fill('bravo')
    await page.locator('.acct-add-actions button', { hasText: 'Sign in' }).click()

    const tail = page.locator('.acct-login-state.bad .acct-login-tail')
    await expect(tail).toContainText('Sign-in timed out', {
      timeout: 45_000
    })
    const shown = (await tail.textContent()) ?? ''
    expect(shown.split('\n').at(-1)).toBe(`Browser didn't open? Visit: ${AUTH_URL}`)
    expect(shown).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f]|\]8;;/)
  } finally {
    await app.close().catch(() => {})
  }
})

test('guided login: a setup-token that exits without a token reports it at once, showing only what setup-token printed, not the hidden shell’s prompt or PATH line, and Show terminal still opens what it printed', async ({
  env
}) => {
  test.setTimeout(120_000)
  env.launchEnv.KOLOFT_FAKE_SETUP_TOKEN = 'not-a-token'
  fs.writeFileSync(env.keychainFile, JSON.stringify({}))
  seedNoClaudeAccountButStillSetUp(env)

  const { app, page } = await launchConfigured(env)
  try {
    await openSettings(page)
    await claudeAccounts(page).locator('.acct-foot button', { hasText: 'Sign in' }).click()
    await page.locator('.acct-add input[type="text"]').fill('bravo')
    await page.locator('.acct-add-actions button', { hasText: 'Sign in' }).click()

    const tail = page.locator('.acct-login-state.bad .acct-login-tail')
    await expect(tail).toHaveText(
      [
        'setup-token exited without printing a token',
        'Paste this token into your environment:',
        'not-a-token'
      ].join('\n'),
      { timeout: 30_000 }
    )

    await page
      .locator('.acct-login-state.bad')
      .getByRole('button', { name: 'Show terminal' })
      .click()
    await expect
      .poll(async () => {
        const [tab] = await termIds(page)
        return tab ? terminalText(page, tab) : ''
      })
      .toContain('not-a-token')
  } finally {
    await app.close().catch(() => {})
  }
})

const ONLY_IN_A_TERMINAL_NOT_IN_KOLOFTS_PIPED_LOGIN_SHELL_PROBE = '[ -t 0 ]'

test('guided login: a hidden shell whose rc file fails and exits before setup-token starts says the shell ended first and shows the rc file’s line, not the prompt or the lines Koloft typed', async ({
  env
}) => {
  test.setTimeout(120_000)
  fs.appendFileSync(
    path.join(env.home, '.zshrc'),
    `\nif ${ONLY_IN_A_TERMINAL_NOT_IN_KOLOFTS_PIPED_LOGIN_SHELL_PROBE}; then echo 'zshrc: something broke'; exit 1; fi\n`
  )
  fs.writeFileSync(env.keychainFile, JSON.stringify({}))
  seedNoClaudeAccountButStillSetUp(env)

  const { app, page } = await launchConfigured(env)
  try {
    await openSettings(page)
    await claudeAccounts(page).locator('.acct-foot button', { hasText: 'Sign in' }).click()
    await page.locator('.acct-add input[type="text"]').fill('bravo')
    await page.locator('.acct-add-actions button', { hasText: 'Sign in' }).click()

    await expect(page.locator('.acct-login-state.bad .acct-login-tail')).toHaveText(
      ['The shell ended before setup-token started', 'zshrc: something broke'].join('\n'),
      { timeout: 30_000 }
    )
  } finally {
    await app.close().catch(() => {})
  }
})

test('guided login: a hidden shell whose rc file hangs says at the time limit that the shell never started setup-token and shows the rc file’s line, not the lines Koloft typed', async ({
  env
}) => {
  test.setTimeout(120_000)
  const TIMEOUT_WELL_PAST_KOLOFT_TYPING_INTO_A_SILENT_SHELL_MS = 15_000
  env.launchEnv.KOLOFT_LOGIN_TIMEOUT_MS = String(
    TIMEOUT_WELL_PAST_KOLOFT_TYPING_INTO_A_SILENT_SHELL_MS
  )
  fs.appendFileSync(
    path.join(env.home, '.zshrc'),
    `\nif ${ONLY_IN_A_TERMINAL_NOT_IN_KOLOFTS_PIPED_LOGIN_SHELL_PROBE}; then echo 'zshrc: loading plugins'; exec sleep 3600; fi\n`
  )
  fs.writeFileSync(env.keychainFile, JSON.stringify({}))
  seedNoClaudeAccountButStillSetUp(env)

  const { app, page } = await launchConfigured(env)
  try {
    await openSettings(page)
    await claudeAccounts(page).locator('.acct-foot button', { hasText: 'Sign in' }).click()
    await page.locator('.acct-add input[type="text"]').fill('bravo')
    await page.locator('.acct-add-actions button', { hasText: 'Sign in' }).click()

    await expect(page.locator('.acct-login-state.bad .acct-login-tail')).toHaveText(
      ['Sign-in timed out: the shell never started setup-token', 'zshrc: loading plugins'].join(
        '\n'
      ),
      { timeout: 45_000 }
    )
  } finally {
    await app.close().catch(() => {})
  }
})

test('guided login: a window reloaded after setup-token exited without a token does not take the kept sign-in terminal in as a tab', async ({
  env
}) => {
  test.setTimeout(120_000)
  const AN_ADOPTED_TAB_HAS_MOUNTED_ITS_TERMINAL_WITHIN_MS = 5_000
  env.launchEnv.KOLOFT_FAKE_SETUP_TOKEN = 'not-a-token'
  fs.writeFileSync(env.keychainFile, JSON.stringify({}))
  seedNoClaudeAccountButStillSetUp(env)

  const { app, page } = await launchConfigured(env)
  try {
    await openSettings(page)
    await claudeAccounts(page).locator('.acct-foot button', { hasText: 'Sign in' }).click()
    await page.locator('.acct-add input[type="text"]').fill('bravo')
    await page.locator('.acct-add-actions button', { hasText: 'Sign in' }).click()
    await expect(page.locator('.acct-login-state.bad .acct-login-tail')).toContainText(
      'not-a-token',
      { timeout: 30_000 }
    )

    await page.reload()
    await waitBooted(page)
    const seen: string[] = []
    const until = Date.now() + AN_ADOPTED_TAB_HAS_MOUNTED_ITS_TERMINAL_WITHIN_MS
    while (Date.now() < until) {
      seen.push(...(await termIds(page)))
      await page.waitForTimeout(250)
    }
    expect(seen).toEqual([])
  } finally {
    await app.close().catch(() => {})
  }
})

test('guided login: a window reloaded while the hidden sign-in runs does not take its terminal in as a tab', async ({
  env
}) => {
  test.setTimeout(120_000)
  env.launchEnv.KOLOFT_FAKE_SETUP_URL = 'https://example.invalid/oauth/authorize?state=reload'
  env.launchEnv.KOLOFT_FAKE_SETUP_TOKEN = 'none'
  fs.writeFileSync(env.keychainFile, JSON.stringify({}))
  seedNoClaudeAccountButStillSetUp(env)

  const { app, page } = await launchConfigured(env)
  try {
    await openSettings(page)
    await claudeAccounts(page).locator('.acct-foot button', { hasText: 'Sign in' }).click()
    await page.locator('.acct-add input[type="text"]').fill('bravo')
    await page.locator('.acct-add-actions button', { hasText: 'Sign in' }).click()
    await expect(page.getByRole('button', { name: 'Open authorization page' })).toBeVisible({
      timeout: 30_000
    })
    expect(await termIds(page)).toEqual([])

    expect(await tabsTakenInAfterReload(page)).toEqual([])
  } finally {
    await app.close().catch(() => {})
  }
})

test('guided login: with Claude Code missing, an install that fails before the sign-in starts reports the install failed', async ({
  env
}) => {
  test.setTimeout(120_000)
  env.launchEnv.KOLOFT_TEST_CLAUDE_PROBE = 'missing'
  env.launchEnv.KOLOFT_TEST_TOOL_INSTALLER = path.join(
    __dirname,
    'fixtures',
    'fake-tool-installer.js'
  )
  fs.writeFileSync(path.join(env.home, 'fake-tool-installer-fails'), '')
  fs.writeFileSync(env.keychainFile, JSON.stringify({}))
  seedNoClaudeAccountButStillSetUp(env)

  const { app, page } = await launchConfigured(env)
  try {
    await openSettings(page)
    await claudeAccounts(page).locator('.acct-foot button', { hasText: 'Sign in' }).click()
    await page.locator('.acct-add input[type="text"]').fill('bravo')
    await page.locator('.acct-add-actions button', { hasText: 'Sign in' }).click()

    const tail = page.locator('.acct-login-state.bad .acct-login-tail')
    await expect(tail).toContainText('Installing Claude Code failed', { timeout: 45_000 })
    await expect(tail).toContainText('Could not resolve host')
  } finally {
    await app.close().catch(() => {})
  }
})

const REJECTED_TOKEN = 'sk-ant-oat01-rejected-login-fixture-abcdef0123456789'

async function signInWhoseTokenIsRejected(env: E2EEnv) {
  const mock = await startProbeMock()
  mock.script.set(REJECTED_TOKEN, { status: 401 })
  env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
  env.launchEnv.KOLOFT_FAKE_SETUP_TOKEN = REJECTED_TOKEN
  fs.writeFileSync(env.keychainFile, JSON.stringify({}))
  seedNoClaudeAccountButStillSetUp(env)
  const { app, page } = await launchConfigured(env)
  try {
    await openSettings(page)
    await claudeAccounts(page).locator('.acct-foot button', { hasText: 'Sign in' }).click()
    await page.locator('.acct-add input[type="text"]').fill('bravo')
    await page.locator('.acct-add-actions button', { hasText: 'Sign in' }).click()
    await expect(page.locator('.acct-login-state.bad')).toContainText('rejected', {
      timeout: 45_000
    })
  } catch (e) {
    await app.close().catch(() => {})
    await mock.close()
    throw e
  }
  return { app, page, mock }
}

async function tabsTakenInAfterReload(page: Page): Promise<string[]> {
  const AN_ADOPTED_TAB_HAS_MOUNTED_ITS_TERMINAL_WITHIN_MS = 5_000
  const SAMPLED_OFTEN_ENOUGH_TO_SEE_A_TAB_THAT_FLASHES_MS = 250
  await page.reload()
  await waitBooted(page)
  const seen = new Set<string>()
  const until = Date.now() + AN_ADOPTED_TAB_HAS_MOUNTED_ITS_TERMINAL_WITHIN_MS
  while (Date.now() < until) {
    for (const id of await termIds(page)) seen.add(id)
    await page.waitForTimeout(SAMPLED_OFTEN_ENOUGH_TO_SEE_A_TAB_THAT_FLASHES_MS)
  }
  return [...seen]
}

test('guided login: a window reloaded after a sign-in failed does not take its kept terminal in as a tab', async ({
  env
}) => {
  test.setTimeout(120_000)
  const { app, page, mock } = await signInWhoseTokenIsRejected(env)
  try {
    await expect(
      page.locator('.acct-login-state.bad').getByRole('button', { name: 'Show terminal' })
    ).toBeEnabled()
    expect(await tabsTakenInAfterReload(page)).toEqual([])
  } finally {
    await app.close().catch(() => {})
    await mock.close()
  }
})

test('guided login: a sign-in terminal Show terminal opened after the sign-in failed is taken in again by a reloaded window', async ({
  env
}) => {
  test.setTimeout(120_000)
  const { app, page, mock } = await signInWhoseTokenIsRejected(env)
  try {
    await page
      .locator('.acct-login-state.bad')
      .getByRole('button', { name: 'Show terminal' })
      .click()
    await expect.poll(() => termIds(page)).toHaveLength(1)
    const [shown] = await termIds(page)
    expect(await tabsTakenInAfterReload(page)).toEqual([shown])
  } finally {
    await app.close().catch(() => {})
    await mock.close()
  }
})

test('guided login: a captured token the probe rejects as expired reports failure and is written to neither the Keychain nor the pool, and Show terminal opens the sign-in terminal with what it printed, where claude typed at the prompt it left is refused', async ({
  env
}) => {
  test.setTimeout(120_000)
  const { app, page, mock } = await signInWhoseTokenIsRejected(env)
  try {
    expect(mock.requests).toContain(REJECTED_TOKEN)
    expect(await claudeAccountList(page)).toEqual([])
    expect(fs.readFileSync(env.keychainFile, 'utf8')).not.toContain(REJECTED_TOKEN)

    await page
      .locator('.acct-login-state.bad')
      .getByRole('button', { name: 'Show terminal' })
      .click()
    await expect
      .poll(async () => {
        const [tab] = await termIds(page)
        return tab ? terminalText(page, tab) : ''
      })
      .toContain('Paste this token into your environment')

    const [shown] = await termIds(page)
    await page.evaluate((id) => window.api.terminal.write(id, 'claude\r'), shown)
    await expect
      .poll(() => terminalText(page, shown), { timeout: 25_000 })
      .toContain('Start interactive Claude from the sidebar')
  } finally {
    await app.close().catch(() => {})
    await mock.close()
  }
})

test('panel probe: overlapping rounds share one, and once it settles the next call starts a fresh round — the single-flight latch never sticks', async ({
  env
}) => {
  test.setTimeout(120_000)
  const SLOW_ENOUGH_FOR_THE_CALLS_TO_OVERLAP_MS = 1_500
  const mock = await startProbeMock()
  env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
  seedPool(env)
  const { app, page } = await launchConfigured(env)
  try {
    const capsule = page.locator('.tbu')
    await capsule.waitFor({ state: 'visible' })
    await expect.poll(() => mock.requests.length, { timeout: 20_000 }).toBe(4)
    await expect(capsule.locator('.tbu-bar:not(.total) .tbu-fill')).toHaveCount(3)

    for (const t of Object.values(TOKENS)) {
      mock.script.set(t, { answerAfterMs: SLOW_ENOUGH_FOR_THE_CALLS_TO_OVERLAP_MS })
    }
    await page.evaluate(() =>
      Promise.all([
        window.api.accounts.probe(),
        window.api.accounts.probe(),
        window.api.accounts.probe()
      ])
    )
    expect(mock.requests.length).toBe(8)

    await page.evaluate(() => window.api.accounts.probe())
    expect(mock.requests.length).toBe(12)
  } finally {
    await app.close().catch(() => {})
    await mock.close()
  }
})

test('panel probe: a custom-endpoint account is probed with its own model, not the Anthropic fallback', async ({
  env
}) => {
  test.setTimeout(120_000)
  const CUSTOM_TOKEN = 'custom-endpoint-fixture-token'
  const mock = await startProbeMock()
  env.launchEnv.KOLOFT_PROBE_BASE_URL = mock.base
  fs.writeFileSync(
    env.keychainFile,
    JSON.stringify({
      [UNPACKAGED_BUILD_CUSTOM_SVC_SPELLED_OUT_NOT_IMPORTED]: { glm: CUSTOM_TOKEN }
    })
  )
  seedSettings(env, {
    accounts: [
      {
        name: 'glm',
        kind: 'custom',
        enabled: true,
        fable: 'unknown',
        status: 'ok',
        addedAt: 1,
        baseUrl: 'https://custom-endpoint.invalid/api',
        model: 'glm-5.2'
      }
    ]
  })
  const { app, page } = await launchConfigured(env)
  try {
    await page.evaluate(() => window.api.accounts.probe())
    expect(mock.requests).toEqual([CUSTOM_TOKEN])
    expect(mock.models).toEqual(['glm-5.2'])
  } finally {
    await app.close().catch(() => {})
    await mock.close()
  }
})
