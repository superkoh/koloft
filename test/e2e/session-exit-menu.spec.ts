import fs from 'fs'
import path from 'path'
import type { Page } from '@playwright/test'
import { test, expect, launchApp, pendingAttention, quitAndClose } from './helpers/app'
import {
  agyApiCalls,
  agySessionCalls,
  installAgentFor,
  installAgy,
  installCodex,
  seedSettings,
  trustInAgy,
  type E2EEnv
} from './helpers/env'
import { codexCalls, startCodex } from './helpers/codex'
import { expectBranchGone, runGit } from './helpers/gitFixture'
import {
  agyConversationOnceFirstTurnEnded,
  centerTerm,
  gitInit,
  killSession,
  menuItemTexts,
  newSessionInWith,
  openMenu,
  openWorktreeSession,
  readCalls,
  runIn,
  startSessionIn,
  termIds,
  waitBooted,
  wsRows
} from './helpers/p1'
import {
  OTHER_AGENTS_ON_THE_MACHINE,
  REMOTE_HOST,
  REMOTE_WS_NAME,
  addRemoteWorkspace,
  agyReady,
  installCodexOnFakeRemote,
  installFakeRemote,
  installRemoteAgy,
  killFakeRemote,
  machineHome,
  machineAgyApiCalls,
  machineAgyCalls
} from './helpers/remote'
import type { BackendId } from '../../src/shared/types'
import { identityOf } from '../../src/shared/sessionBackend'
import { SHOW_PLAN_AGAIN } from '../../src/plugins/sessions/shared/nudgeWords'

const MESSAGE_DELIVERED_MS = 90_000
const EXIT_CASE_MS = 240_000
const EXIT_SEEN_ON_A_REMOTE_TMUX_LIST_MS = 60_000

const fileText = (file: string): string =>
  fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''

const squeezed = (text: string): string => text.replace(/\s+/g, '')

const remoteAgy = OTHER_AGENTS_ON_THE_MACHINE.find((a) => a.label === 'Antigravity')!

interface ExitMenuKind {
  name: string
  backend: BackendId
  remote: boolean
  install: (env: E2EEnv) => void
  start: (page: Page, env: E2EEnv) => Promise<void>
  launches: (env: E2EEnv) => { pid: number; cwd: string }[]
  heard: (env: E2EEnv) => string
}

const KINDS: ExitMenuKind[] = [
  {
    name: 'local Claude Code',
    backend: 'claude',
    remote: false,
    install: () => {},
    start: async (page) => {
      await startSessionIn(page, 'ws-a')
      await expect(wsRows(page, 'ws-a').first()).toHaveClass(/st-waiting/, { timeout: 30_000 })
    },
    launches: readCalls,
    heard: (env) =>
      fileText(path.join(env.home, 'fake-claude-peer.jsonl')) + JSON.stringify(readCalls(env))
  },
  {
    name: 'local Codex',
    backend: 'codex',
    remote: false,
    install: (env) => installCodex(env),
    start: async (page, env) => {
      await startCodex(page, env)
      await expect.poll(() => pendingAttention(page), { timeout: 10_000 }).toHaveLength(1)
    },
    launches: codexCalls,
    heard: (env) => fileText(path.join(env.home, 'fake-codex-wire.jsonl'))
  },
  {
    name: 'local Antigravity',
    backend: 'agy',
    remote: false,
    install: (env) => installAgentFor(env, 'Antigravity', env.workspaces.a),
    start: async (page, env) => {
      await newSessionInWith(page, 'ws-a', 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'first words')
      await expect(wsRows(page, 'ws-a').first()).toHaveClass(/st-waiting/, { timeout: 30_000 })
      await agyConversationOnceFirstTurnEnded(page)
      await expect.poll(() => agySessionCalls(env).length).toBe(1)
    },
    launches: agySessionCalls,
    heard: (env) => JSON.stringify(agyApiCalls(env)) + JSON.stringify(agySessionCalls(env))
  },
  {
    name: 'remote Claude Code',
    backend: 'claude',
    remote: true,
    install: () => {},
    start: async (page) => {
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      await expect(wsRows(page, REMOTE_WS_NAME).first()).toHaveClass(/st-waiting/, {
        timeout: 60_000
      })
    },
    launches: readCalls,
    heard: (env) =>
      fileText(path.join(machineHome(env), 'fake-claude-peer.jsonl')) +
      JSON.stringify(readCalls(env))
  },
  {
    name: 'remote Codex',
    backend: 'codex',
    remote: true,
    install: installCodexOnFakeRemote,
    start: async (page) => {
      await newSessionInWith(page, REMOTE_WS_NAME, 'Codex')
      await expect(wsRows(page, REMOTE_WS_NAME).first()).toHaveClass(/st-waiting/, {
        timeout: 60_000
      })
      await expect.poll(() => pendingAttention(page), { timeout: 10_000 }).toHaveLength(1)
    },
    launches: codexCalls,
    heard: (env) => fileText(path.join(machineHome(env), 'fake-codex-wire.jsonl'))
  },
  {
    name: 'remote Antigravity',
    backend: 'agy',
    remote: true,
    install: (env) => {
      installAgy(env)
      installRemoteAgy(env)
    },
    start: async (page) => {
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await remoteAgy.bound!(page)
    },
    launches: machineAgyCalls,
    heard: (env) => JSON.stringify(machineAgyApiCalls(env)) + JSON.stringify(machineAgyCalls(env))
  }
]

async function aliveSessions(page: Page) {
  return (await page.evaluate(() => window.api.sessions.list())).filter((s) => s.alive)
}

test.describe('unexpected-exit sidebar context menu', () => {
  test.describe.configure({ mode: 'parallel' })
  test.setTimeout(EXIT_CASE_MS)
  test.afterEach(({ env }) => killFakeRemote(env))

  for (const kind of KINDS)
    test(`${kind.name}: unexpected exit shows the 4-item menu; Start again carries on, and Hand to a new session starts the same backend in the same workspace and clears the exit mark`, async ({
      env
    }) => {
      seedSettings(env, { hintsOff: true })
      kind.install(env)
      if (kind.remote) installFakeRemote(env)
      const ws = kind.remote ? REMOTE_WS_NAME : 'ws-a'
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        if (kind.remote) await addRemoteWorkspace(page, env)
        await kind.start(page, env)
        await expect.poll(() => kind.launches(env).length).toBe(1)

        const row = wsRows(page, ws).first()
        killSession(kind.launches(env)[0].pid, env)
        await expect(row.locator('.ws-tab-sub')).toContainText(/killed|exited/, {
          timeout: EXIT_SEEN_ON_A_REMOTE_TMUX_LIST_MS
        })
        await expect
          .poll(async () => (await pendingAttention(page)).some((e) => e.kind === 'exited'), {
            timeout: EXIT_SEEN_ON_A_REMOTE_TMUX_LIST_MS
          })
          .toBe(true)
        await expect
          .poll(async () => (await page.evaluate(() => window.api.inbox.list())).cards.length)
          .toBe(0)

        await openMenu(page, row)
        expect(await menuItemTexts(page)).toEqual([
          'Start again⇧⌘R',
          'Hand to a new session',
          'Close⌘W',
          'Close for good'
        ])
        await page.locator('.menu .mi', { hasText: /^Start again/ }).click()

        await expect
          .poll(() => squeezed(kind.heard(env)), { timeout: MESSAGE_DELIVERED_MS })
          .toContain(squeezed('Carry on where you left off'))
        await expect(row).toHaveClass(/st-waiting|st-idle|st-working/, { timeout: 60_000 })
        await expect.poll(() => kind.launches(env).length).toBe(2)

        killSession(kind.launches(env)[1].pid, env)
        await expect(row.locator('.ws-tab-sub')).toContainText(/killed|exited/, {
          timeout: EXIT_SEEN_ON_A_REMOTE_TMUX_LIST_MS
        })
        await expect
          .poll(async () => (await pendingAttention(page)).some((e) => e.kind === 'exited'), {
            timeout: EXIT_SEEN_ON_A_REMOTE_TMUX_LIST_MS
          })
          .toBe(true)
        await expect
          .poll(async () => (await page.evaluate(() => window.api.inbox.list())).cards.length)
          .toBe(0)

        await openMenu(page, row)
        await page.locator('.menu .mi', { hasText: 'Hand to a new session' }).click()

        await expect
          .poll(() => squeezed(kind.heard(env)), { timeout: MESSAGE_DELIVERED_MS })
          .toContain(squeezed('Pick up the work of the session'))
        await expect
          .poll(async () => (await pendingAttention(page)).some((e) => e.kind === 'exited'), {
            timeout: 15_000
          })
          .toBe(false)
        const handed = wsRows(page, ws).filter({
          has: page.locator('.ws-tab-title', { hasText: /^Pick up “.+”$/ })
        })
        await expect(handed).toHaveCount(1, { timeout: MESSAGE_DELIVERED_MS })
        await expect(handed).toHaveClass(/\bactive\b/)
        await expect
          .poll(async () => (await aliveSessions(page)).map((s) => s.backendId), {
            timeout: MESSAGE_DELIVERED_MS
          })
          .toEqual([kind.backend])
        const [started] = await aliveSessions(page)
        if (kind.remote)
          expect(started.remote?.host ?? identityOf(started.sessionId)?.sourceId).toBe(REMOTE_HOST)
        else expect(kind.launches(env)[2].cwd).toBe(env.workspaces.a)
      } finally {
        await quitAndClose(app)
      }
    })

  test('Close for good on an unexpectedly ended worktree session uses FullCloseDialog without restarting the agent: blocks on dirty files, then removes row and worktree once clean', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    gitInit(env.workspaces.a)
    fs.writeFileSync(path.join(env.workspaces.a, '.gitignore'), 'NOTES.md\n')
    runGit(env.workspaces.a, 'add', '.gitignore')
    runGit(env.workspaces.a, 'commit', '-m', 'ignore fixture notes')
    const wt = path.join(env.workspaces.a, '.claude', 'worktrees', 'crashed-wt')
    const dirtyFile = path.join(wt, 'uncommitted.txt')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const dlg = await openWorktreeSession(page, 'ws-a')
      await dlg.getByRole('textbox').click()
      await page.keyboard.type('crashed-wt')
      await page.keyboard.press('Enter')
      await expect(dlg).toHaveCount(0)

      const row = wsRows(page, 'ws-a').first()
      await expect(row.locator('.ws-tab-sub')).toHaveText('crashed-wt', { timeout: 60_000 })
      await expect(row).toHaveClass(/st-waiting|st-idle/, { timeout: 60_000 })
      await expect.poll(() => readCalls(env).length).toBe(1)
      const [first] = readCalls(env)
      const tabId = (await row.getAttribute('data-tab-id')) as string

      fs.writeFileSync(dirtyFile, 'still open\n')
      killSession(first.pid, env)
      await expect(row.locator('.ws-tab-sub')).toContainText(/killed|exited/, { timeout: 30_000 })

      await openMenu(page, row)
      await page.locator('.menu .mi.danger', { hasText: 'Close for good' }).click()
      const modal = page.locator('.lifecycle-modal')
      await expect(modal).toBeVisible()
      await expect(modal.locator('.close-left')).toHaveCount(1, { timeout: 15_000 })
      await expect(modal.getByRole('button', { name: 'Close tab only' })).toBeVisible()
      await modal.getByRole('button', { name: 'Cancel' }).click()
      await expect(modal).toHaveCount(0)
      expect(readCalls(env)).toHaveLength(1)

      fs.rmSync(dirtyFile)
      await openMenu(page, row)
      await page.locator('.menu .mi.danger', { hasText: 'Close for good' }).click()
      await expect(modal).toBeVisible()
      const confirmBtn = modal.getByRole('button', { name: 'Close for good' })
      await expect(confirmBtn).toBeEnabled({ timeout: 15_000 })
      await confirmBtn.click()

      await expect(row).toHaveCount(0, { timeout: 30_000 })
      await expect.poll(() => termIds(page)).not.toContain(tabId)
      await expect.poll(() => fs.existsSync(wt), { timeout: 30_000 }).toBe(false)
      await expectBranchGone(env.workspaces.a, 'worktree-crashed-wt')
      expect(readCalls(env)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })
})

const PLAN_REASK_AGENTS = [
  {
    name: 'Claude Code',
    install: (): void => {},
    ask: async (page: Page) => {
      await startSessionIn(page, 'ws-a')
      await expect(wsRows(page, 'ws-a').first()).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      await runIn(page, centerTerm(page), '/plan Ship the exit menu')
    },
    beforeRelaunch: (env: E2EEnv): void =>
      fs.writeFileSync(path.join(env.home, 'fake-claude-resume-runs-no-turn'), ''),
    plan: 'Ship the exit menu',
    told: (env: E2EEnv) => fileText(path.join(env.home, 'fake-claude-peer.jsonl'))
  },
  {
    name: 'Antigravity',
    install: (env: E2EEnv): void => {
      installAgy(env)
      trustInAgy(env, env.workspaces.a)
    },
    ask: async (page: Page) => {
      await newSessionInWith(page, 'ws-a', 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), '/plan')
    },
    plan: '1. Do the thing.',
    told: (env: E2EEnv) => JSON.stringify(agyApiCalls(env))
  }
]

test.describe('re-asking a closed plan approval after Koloft restarts', () => {
  test.setTimeout(EXIT_CASE_MS)

  for (const agent of PLAN_REASK_AGENTS)
    test(`${agent.name}: a plan waiting on the owner is kept in attention as planInFull and re-asked once the tab opens after restart`, async ({
      env
    }) => {
      seedSettings(env, { hintsOff: true })
      agent.install(env)
      let app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await agent.ask(page)
        await expect(wsRows(page, 'ws-a').first()).toHaveClass(/\bst-approval\b/, {
          timeout: 30_000
        })
        await expect
          .poll(async () => (await pendingAttention(page)).find((e) => e.planInFull)?.planInFull, {
            timeout: 15_000
          })
          .toContain(agent.plan)
      } finally {
        await quitAndClose(app)
      }

      agent.beforeRelaunch?.(env)

      app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await expect
          .poll(() => agent.told(env), { timeout: MESSAGE_DELIVERED_MS })
          .toContain(SHOW_PLAN_AGAIN)
        expect(agent.told(env)).toContain(agent.plan)
        await expect(wsRows(page, 'ws-a').first()).toHaveClass(/\bst-approval\b/, {
          timeout: 30_000
        })
      } finally {
        await quitAndClose(app)
      }
    })
})
