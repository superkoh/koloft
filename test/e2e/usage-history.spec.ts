import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { DatabaseSync } from 'node:sqlite'
import type { Locator, Page } from '@playwright/test'
import type { CachedUsageFile } from '../../src/core/agent/usage'
import type { BackendId, UsageRecord } from '../../src/shared/types'
import { expect, launchApp, MAIN_ENTRY, test, quitAndClose } from './helpers/app'
import { installAgy, seedSettings, type E2EEnv } from './helpers/env'
import { openSettings } from './helpers/extensions'
import {
  centerTerm,
  encodeCwd,
  newSessionInWith,
  runIn,
  seedJsonl,
  waitBooted,
  wsRows
} from './helpers/p1'
import {
  addRemoteWorkspace,
  agyReady,
  installCodexOnFakeRemote,
  installRemoteAgy,
  killFakeRemote,
  launchWithRemote,
  machineHome,
  remoteDir,
  remoteKey,
  REMOTE_WS_NAME
} from './helpers/remote'

const CLAUDE_TITLE = 'Seeded usage session'

function appendLines(file: string, lines: unknown[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
}

function dateDir(now: Date): string[] {
  const p2 = (n: number): string => String(n).padStart(2, '0')
  return [String(now.getFullYear()), p2(now.getMonth() + 1), p2(now.getDate())]
}

function seedClaude(
  env: E2EEnv,
  folder: string,
  now: Date,
  inputTokens: number,
  seed: { summary?: string; owned?: boolean }
): void {
  const id = seedJsonl(env, folder, seed)
  appendLines(path.join(env.home, '.claude', 'projects', encodeCwd(folder), `${id}.jsonl`), [
    {
      type: 'assistant',
      sessionId: id,
      requestId: `req-${id}`,
      timestamp: now.toISOString(),
      message: {
        id: `msg-${id}`,
        model: 'claude-opus-5-5',
        usage: { input_tokens: inputTokens, output_tokens: inputTokens / 10 }
      }
    }
  ])
}

function seedCodex(codexHome: string, cwd: string, now: Date, model = 'gpt-5.5'): string {
  const thread = crypto.randomUUID()
  const file = path.join(
    codexHome,
    'sessions',
    ...dateDir(now),
    `rollout-2026-10-22T00-00-00-${thread}.jsonl`
  )
  const ts = now.toISOString()
  appendLines(file, [
    { timestamp: ts, type: 'session_meta', payload: { id: thread, cwd } },
    { timestamp: ts, type: 'turn_context', payload: { turn_id: 't1', model } },
    {
      timestamp: ts,
      type: 'token_usage_record',
      payload: {
        turn_id: 't1',
        response_id: 'r1',
        usage: { input_tokens: 400_000, cached_input_tokens: 0, output_tokens: 0 }
      }
    }
  ])
  return file
}

function protobufString(field: number, inner: Buffer): Buffer {
  return Buffer.concat([varint((field << 3) | 2), varint(inner.length), inner])
}

function varint(n: number): Buffer {
  const out: number[] = []
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80)
    n >>>= 7
  }
  out.push(n)
  return Buffer.from(out)
}

function seedAntigravity(env: E2EEnv, now: Date): { id: string; transcript: string; db: string } {
  const id = crypto.randomUUID()
  const app = path.join(env.home, '.gemini', 'antigravity-cli')
  const transcript = path.join(app, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl')
  appendLines(transcript, [
    { type: 'USER_INPUT', created_at: now.toISOString(), content: 'hi' },
    {
      type: 'PLANNER_RESPONSE',
      created_at: now.toISOString(),
      content: 'hello',
      input_tokens: 500_000,
      output_tokens: 0,
      cache_read_tokens: 0
    }
  ])
  fs.mkdirSync(path.join(app, 'conversations'), { recursive: true })
  const file = path.join(app, 'conversations', `${id}.db`)
  const db = new DatabaseSync(file)
  db.exec('create table gen_metadata (idx integer primary key, data blob)')
  db.exec('create table executor_metadata (idx integer primary key, data blob)')
  const model = protobufString(1, protobufString(19, Buffer.from('gemini-3.1-pro')))
  db.prepare('insert into gen_metadata (idx, data) values (?, ?)').run(0, model)
  db.close()
  return { id, transcript, db: file }
}

function cachedByAnOlderKoloft(
  of: { file: string; backend: BackendId; sessionId?: string; db?: string },
  record: Pick<UsageRecord, 'sessionId' | 'model' | 'inTok'>,
  now: Date
): CachedUsageFile {
  const { mtimeMs, size } = fs.statSync(of.file)
  const noOtherTokens = { outTok: 0, cacheReadTok: 0, cacheWriteTok: 0, cacheWrite1hTok: 0 }
  const day = dateDir(now).join('-')
  return {
    ...of,
    workspace: '',
    mtimeMs,
    size,
    records: [{ ...record, ...noOtherTokens, day, surchargeUsd: 0 }]
  }
}

test('Settings ▸ Usage counts Claude Code, Codex and Antigravity sessions from their own files, priced per model, what was spent in a folder that is no workspace under Other', async ({
  env
}) => {
  test.setTimeout(120_000)
  const now = new Date()
  seedClaude(env, env.workspaces.a, now, 1_000_000, { summary: CLAUDE_TITLE })
  const noWorkspace = path.join(env.home, 'no-workspace')
  fs.mkdirSync(noWorkspace)
  seedClaude(env, noWorkspace, now, 500_000, { owned: false })
  seedCodex(path.join(env.home, '.codex'), env.workspaces.a, now)
  seedAntigravity(env, now)

  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await openSettings(page)
    await page.locator('.set-ni', { hasText: 'Usage' }).click()

    const total = page.locator('.costs-sum .n').first()
    await expect(total).toHaveText('$12.0', { timeout: 30_000 })
    await expect(page.locator('.costs-sum .n').nth(1)).toHaveText('4')
    await expect(page.locator('.costs-col.today')).toHaveAttribute('aria-label', /\$12\.0$/)

    const rows = page.locator('.costs-row')
    await page.locator('.costs-head button', { hasText: 'Workspace' }).click()
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(0).locator('.t')).toHaveText('ws-a2 sessions')
    await expect(rows.nth(0).locator('.c')).toHaveText('$8.00')
    await expect(rows.nth(1).locator('.t')).toHaveText('Other2 sessions')
    await expect(rows.nth(1).locator('.c')).toHaveText('$4.00')

    await page.locator('.costs-head button', { hasText: 'Model' }).click()
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toContainText('claude-opus-5-5')
    await expect(rows.nth(0).locator('.c')).toHaveText('$9.00')
    await expect(rows.nth(1)).toContainText('gpt-5.5')
    await expect(rows.nth(1).locator('.acct-badge')).toHaveText('CODEX')
    await expect(rows.nth(1).locator('.c')).toHaveText('$2.00')
    await expect(rows.nth(2)).toContainText('gemini-3.1-pro')
    await expect(rows.nth(2).locator('.acct-badge')).toHaveText('ANTIGRAVITY')
    await expect(rows.nth(2).locator('.c')).toHaveText('$1.00')

    await page.locator('.costs-head button', { hasText: 'Session' }).click()
    const claude = page.locator('.costs-row', { hasText: CLAUDE_TITLE })
    await expect(claude).toContainText('ws-a · claude-opus-5-5 · 1 day')
    await expect(claude.locator('.tk')).toHaveText('1.10M')
  } finally {
    await quitAndClose(app)
  }
})

test('Settings ▸ Usage, updated from a Koloft that knew no long-context price, gives an old Codex session its right cost though its file never changed, and an Antigravity session whose conversation db is gone keeps its cost', async ({
  env
}) => {
  test.setTimeout(120_000)
  const now = new Date()
  const rollout = seedCodex(path.join(env.home, '.codex'), env.workspaces.a, now, 'gpt-6.1-sol')
  const agy = seedAntigravity(env, now)
  fs.rmSync(agy.db)
  const cacheFile = path.join(env.userData, 'usage-cache-4.json')
  const savedCache = (): Record<string, CachedUsageFile> =>
    JSON.parse(fs.readFileSync(cacheFile, 'utf8'))
  const tooCheap = cachedByAnOlderKoloft(
    { file: rollout, backend: 'codex' },
    { sessionId: 'old-codex', model: 'gpt-6.1-sol', inTok: 400_000 },
    now
  )
  const onlyTheCacheKnowsItsModel = cachedByAnOlderKoloft(
    { file: agy.transcript, backend: 'agy', sessionId: agy.id, db: agy.db },
    { sessionId: agy.id, model: 'gemini-3.1-pro', inTok: 500_000 },
    now
  )
  fs.writeFileSync(
    cacheFile,
    JSON.stringify({ [rollout]: tooCheap, [agy.transcript]: onlyTheCacheKnowsItsModel })
  )

  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await openSettings(page)
    await page.locator('.set-ni', { hasText: 'Usage' }).click()

    const hashOfTheShippedScanner = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(path.dirname(MAIN_ENTRY), 'usageScanWorker.js')))
      .digest('hex')
    await expect
      .poll(() => savedCache()[rollout].scannedBy, { timeout: 30_000 })
      .toBe(hashOfTheShippedScanner)
    expect(savedCache()[agy.transcript].records).toEqual(onlyTheCacheKnowsItsModel.records)

    await expect(page.locator('.costs-sum .n').first()).toHaveText('$2.60')
    await page.locator('.costs-head button', { hasText: 'Model' }).click()
    const costOf = (model: string): Locator =>
      page.locator('.costs-row', { hasText: model }).locator('.c')
    await expect(costOf('gpt-6.1-sol')).toHaveText('$1.60')
    await expect(costOf('gemini-3.1-pro')).toHaveText('$1.00')
  } finally {
    await quitAndClose(app)
  }
})

test.describe('remote usage', () => {
  test.afterEach(({ env }) => killFakeRemote(env))

  test("Settings ▸ Usage counts a remote Codex session from the machine's own rollout, under the ssh workspace with an SSH badge", async ({
    env
  }) => {
    test.setTimeout(180_000)
    installCodexOnFakeRemote(env)
    const { app, page } = await launchWithRemote(env)
    try {
      seedCodex(
        path.join(machineHome(env), '.koloft', 'codex-home'),
        fs.realpathSync(remoteDir(env)),
        new Date()
      )
      await addRemoteWorkspace(page, env)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Codex')
      await expect(
        wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'Codex fixture session' })
      ).toHaveClass(/st-waiting/, { timeout: 60_000 })

      const row = await remoteUsageRow(page, env, 'Workspace')
      await expect(row.locator('.acct-badge')).toHaveText('SSH')
      await expect(row.locator('.c')).toHaveText('$2.00')
    } finally {
      await quitAndClose(app)
    }
  })

  test("Settings ▸ Usage counts a remote Antigravity session from the machine's transcript, priced by the model in its conversation db, its row under the ssh workspace with ANTIGRAVITY and SSH badges", async ({
    env
  }) => {
    test.setTimeout(240_000)
    installAgy(env)
    installRemoteAgy(env)
    seedSettings(env, { hintsOff: true })
    const { app, page } = await launchWithRemote(env)
    try {
      fs.writeFileSync(path.join(machineHome(env), 'fake-agy-input-tokens'), '100000')
      await addRemoteWorkspace(page, env)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'remote words')
      await expect(wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'remote words' })).toHaveClass(
        /st-waiting/,
        { timeout: 60_000 }
      )

      const row = await remoteUsageRow(page, env, 'Session')
      await expect(row).toContainText('gemini-3.1-pro')
      await expect(row.locator('.acct-badge')).toHaveText(['ANTIGRAVITY', 'SSH'])
      await expect(row.locator('.c')).toHaveText('$0.20')
    } finally {
      await quitAndClose(app)
    }
  })
})

async function remoteUsageRow(
  page: Page,
  env: E2EEnv,
  by: 'Workspace' | 'Session'
): Promise<Locator> {
  await openSettings(page)
  await page.locator('.set-ni', { hasText: 'Usage' }).click()
  await page.locator('.costs-head button', { hasText: by }).click()
  const row = page.locator('.costs-row', { hasText: remoteKey(env) })
  await expect
    .poll(
      async () => {
        await page.evaluate(() => window.api.usage.read())
        return row.count()
      },
      { timeout: 60_000 }
    )
    .toBe(1)
  return row
}
