import fs from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { installAgy, installCodex, trustInAgy, type E2EEnv } from './helpers/env'
import {
  butlerRow,
  newSessionInWith,
  readAllCalls,
  termIds,
  waitBooted,
  wsRows,
  type ClaudeCall
} from './helpers/p1'
import { fakeCodexLog } from './helpers/codex'
import {
  OTHER_AGENTS_ON_THE_MACHINE,
  REMOTE_WS_NAME,
  addRemoteWorkspace,
  killFakeRemote,
  launchWithRemote,
  machineCodexLog,
  remoteKey
} from './helpers/remote'
import { connectAccountFromSettings, setupFolder, useTestConnector } from './helpers/connectorSetup'
import { workspaceConnectorsPromptLine, type ConnectorStoreFile } from '../../src/core/connector'
import { TEST_CONNECTOR_ID, TEST_CONNECTOR_VERB } from '../../src/main/connectors/testConnector'

test.afterEach(({ env }) => killFakeRemote(env))

type LogLine = Record<string, unknown>

const TOLD = workspaceConnectorsPromptLine([{ name: 'Test Service', verb: TEST_CONNECTOR_VERB }])!
const TOLD_START = 'Connectors assigned to this workspace'

const ONE_ACCOUNT: ConnectorStoreFile = {
  version: 1,
  accounts: [
    {
      id: 'acc-work',
      connectorId: TEST_CONNECTOR_ID,
      identityKey: 'work@acme.test',
      label: 'work@acme.test',
      status: 'ok',
      offline: false,
      authEpoch: 1,
      createdAt: 1,
      updatedAt: 1
    }
  ],
  bindings: {}
}

async function assign(page: Page, workspace: string, accountId: string): Promise<void> {
  expect(
    await page.evaluate(([ws, id, acc]) => window.api.connectors.assignAccount(ws, id, acc, true), [
      workspace,
      TEST_CONNECTOR_ID,
      accountId
    ] as const)
  ).toBe(true)
}

const assignNone = (page: Page, workspace: string): Promise<void> =>
  page.evaluate(([ws, id]) => window.api.connectors.assignNoAccount(ws, id), [
    workspace,
    TEST_CONNECTOR_ID
  ] as const)

const promptOf = (call: ClaudeCall): string => call.argv.join('\n')

async function claudeIn(env: E2EEnv, page: Page, wsName: string): Promise<ClaudeCall> {
  const before = readAllCalls(env).length
  await newSessionInWith(page, wsName, 'Claude')
  await expect.poll(() => readAllCalls(env).length, { timeout: 60_000 }).toBe(before + 1)
  return readAllCalls(env)[before]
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

const agyStarts = (log: LogLine[]): string[] =>
  log.filter((r) => r.event === 'SessionStart').map((r) => String(r.systemMessage))

async function firstWordsUntilHeard(
  page: Page,
  tabId: string,
  heard: () => string[],
  before: number
): Promise<string> {
  await expect
    .poll(
      async () => {
        if (heard().length > before) return true
        await page.evaluate((t) => window.api.terminal.write(t, 'first words\r'), tabId)
        return heard().length > before
      },
      { timeout: 60_000, intervals: [3000] }
    )
    .toBe(true)
  return heard()[before]
}

test.describe('A workspace with a connector account assigned tells every session started in it the connector’s name and its koloft command', () => {
  test('on this Mac, Claude Code, Codex and Antigravity in ws-a are told; ws-b, with none assigned, is not; the setup tab is not, and Alfred is not even with an account assigned to its own folder; once ws-a’s assignment is removed a new session there is not told', async ({
    env
  }) => {
    test.setTimeout(300_000)
    useTestConnector(env, ONE_ACCOUNT)
    installCodex(env)
    installAgy(env)
    for (const ws of [env.workspaces.a, env.workspaces.b]) trustInAgy(env, ws)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await assign(page, env.workspaces.a, 'acc-work')

      expect(promptOf(await claudeIn(env, page, 'ws-a'))).toContain(TOLD)
      expect(promptOf(await claudeIn(env, page, 'ws-b'))).not.toContain(TOLD_START)

      const codexTold = (ws: string): string[] =>
        codexInstructions(
          fakeCodexLog<LogLine>(env, 'fake-codex-server-calls.jsonl'),
          fs.realpathSync(ws)
        )
      await newSessionInWith(page, 'ws-a', 'Codex')
      await expect
        .poll(() => codexTold(env.workspaces.a).length, { timeout: 60_000 })
        .toBeGreaterThan(0)
      for (const said of codexTold(env.workspaces.a)) expect(said).toContain(TOLD)

      const agyTold = (): string[] =>
        agyStarts(fakeCodexLog<LogLine>(env, 'fake-agy-injected.jsonl'))
      await expect.poll(async () => (await termIds(page)).length, { timeout: 60_000 }).toBe(3)
      const tabsBefore = await termIds(page)
      await newSessionInWith(page, 'ws-a', 'Antigravity')
      await expect
        .poll(async () => (await termIds(page)).filter((id) => !tabsBefore.includes(id)), {
          timeout: 60_000
        })
        .toHaveLength(1)
      const [agyTab] = (await termIds(page)).filter((id) => !tabsBefore.includes(id))
      expect(await firstWordsUntilHeard(page, agyTab, agyTold, 0)).toContain(TOLD)

      await connectAccountFromSettings(page)
      const setupLaunch = readAllCalls(env).find((c) =>
        c.cwd.endsWith(path.relative(env.userData, setupFolder(env)))
      )!
      expect(promptOf(setupLaunch)).not.toContain(TOLD_START)

      await assign(page, path.join(env.userData, 'conductors', 'global'), 'acc-work')
      const beforeButler = readAllCalls(env).length
      await butlerRow(page).click()
      await expect.poll(() => readAllCalls(env).length, { timeout: 60_000 }).toBe(beforeButler + 1)
      expect(promptOf(readAllCalls(env)[beforeButler])).not.toContain(TOLD_START)

      await assignNone(page, env.workspaces.a)
      expect(promptOf(await claudeIn(env, page, 'ws-a'))).not.toContain(TOLD_START)
    } finally {
      await quitAndClose(app)
    }
  })

  test('on a remote workspace, Claude Code, Codex and Antigravity are told; once its assignment is removed a new session there is not', async ({
    env
  }) => {
    test.setTimeout(480_000)
    useTestConnector(env, ONE_ACCOUNT)
    for (const agent of OTHER_AGENTS_ON_THE_MACHINE) agent.install(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await assign(page, remoteKey(env), 'acc-work')

      expect(promptOf(await claudeIn(env, page, REMOTE_WS_NAME))).toContain(TOLD)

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
      const codex = (): string[] =>
        codexInstructions(machineCodexLog<LogLine>(env, 'fake-codex-server-calls.jsonl'))
      const agy = (): string[] =>
        agyStarts(machineCodexLog<LogLine>(env, 'fake-agy-injected.jsonl'))
      await expect.poll(() => codex().length, { timeout: 60_000 }).toBe(1)
      expect(codex()[0]).toContain(TOLD)
      await expect.poll(() => agy().length, { timeout: 60_000 }).toBe(1)
      expect(agy()[0]).toContain(TOLD)

      await assignNone(page, remoteKey(env))
      expect(promptOf(await claudeIn(env, page, REMOTE_WS_NAME))).not.toContain(TOLD_START)
    } finally {
      await quitAndClose(app)
    }
  })
})
