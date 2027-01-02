import fs from 'fs'
import path from 'path'
import type { Page } from '@playwright/test'
import {
  test,
  expect,
  launchApp,
  ownerMovesTheMouseInTheWindowStillInFront,
  pendingAttention,
  quitAndClose
} from './helpers/app'
import {
  agyApiCalls,
  agySessionCalls,
  installAgy,
  seedSettings,
  trustInAgy,
  type E2EEnv
} from './helpers/env'
import { expectBranchGone, runGit } from './helpers/gitFixture'
import { AN_ASK_AGAIN_WOULD_HAVE_BEEN_SENT_WITHIN_MS } from './helpers/handOver'
import {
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
  terminalText,
  waitBooted,
  wsRows
} from './helpers/p1'
import {
  REMOTE_HOST,
  addRemoteWorkspace,
  agyReady,
  installFakeRemote,
  killFakeRemote,
  machineHome,
  machineAgyApiCalls,
  machineAgyGotToldByItsUser
} from './helpers/remote'
import { EVERY_KIND_OF_TAB, aliveSessions } from './helpers/sessionKinds'
import { identityOf } from '../../src/shared/sessionBackend'
import { SHOW_PLAN_AGAIN } from '../../src/plugins/sessions/shared/nudgeWords'

const MESSAGE_DELIVERED_MS = 90_000
const EXIT_CASE_MS = 240_000
const EXIT_SEEN_MS = 60_000

const HOW_TO_START_AGAIN = '[Koloft] ⇧⌘R starts it again'

const fileText = (file: string): string =>
  fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''

const squeezed = (text: string): string => text.replace(/\s+/g, '')

const WHAT_EACH_KIND_HEARD: Record<string, (env: E2EEnv) => string> = {
  'local Claude Code': (env) =>
    fileText(path.join(env.home, 'fake-claude-peer.jsonl')) + JSON.stringify(readCalls(env)),
  'local Codex': (env) => fileText(path.join(env.home, 'fake-codex-wire.jsonl')),
  'local Antigravity': (env) =>
    JSON.stringify(agyApiCalls(env)) + JSON.stringify(agySessionCalls(env)),
  'remote Claude Code': (env) =>
    fileText(path.join(machineHome(env), 'fake-claude-peer.jsonl')) +
    JSON.stringify(readCalls(env)),
  'remote Codex': (env) => fileText(path.join(machineHome(env), 'fake-codex-wire.jsonl')),
  'remote Antigravity': (env) =>
    JSON.stringify(machineAgyApiCalls(env)) + machineAgyGotToldByItsUser(env).join('\n')
}

const KINDS_THAT_ALSO_WAIT_FOR_THE_RING = new Set([
  'local Codex',
  'local Antigravity',
  'remote Codex'
])

const KINDS = EVERY_KIND_OF_TAB.map((kind) => ({
  ...kind,
  start: async (page: Page, env: E2EEnv) => {
    await kind.start(page, env)
    if (KINDS_THAT_ALSO_WAIT_FOR_THE_RING.has(kind.name))
      await expect.poll(() => pendingAttention(page), { timeout: 10_000 }).toHaveLength(1)
  },
  heard: WHAT_EACH_KIND_HEARD[kind.name]
}))

test.describe('unexpected-exit sidebar context menu', () => {
  test.describe.configure({ mode: 'parallel' })
  test.setTimeout(EXIT_CASE_MS)
  test.afterEach(({ env }) => killFakeRemote(env))

  for (const kind of KINDS)
    test(`${kind.name}: unexpected exit shows the 4-item menu with ⌘W beside Close for good, and a tip saying ⌘W closes it for good; its last screen says once, right under how the session ended, that ⇧⌘R starts it again; Start again carries on without that line, and Hand to a new session starts the same backend in the same workspace and clears the exit mark`, async ({
      env
    }) => {
      seedSettings(env, { hintsOff: true })
      kind.install(env)
      if (kind.remote) installFakeRemote(env)
      const { ws } = kind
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
          timeout: EXIT_SEEN_MS
        })
        await expect
          .poll(async () => (await pendingAttention(page)).some((e) => e.kind === 'exited'), {
            timeout: EXIT_SEEN_MS
          })
          .toBe(true)
        await expect
          .poll(async () => (await page.evaluate(() => window.api.inbox.list())).cards.length)
          .toBe(0)

        const [stopped] = await termIds(page)
        await row.click()
        await expect
          .poll(() => terminalText(page, stopped), { timeout: EXIT_SEEN_MS })
          .toMatch(
            /^\[Koloft\] Ended by something outside Koloft \(.+\)\n\[Koloft\] ⇧⌘R starts it again$/m
          )

        await page.mouse.move(0, 0)
        await expect(row).toHaveAttribute('title', /⌘W closes it for good$/)
        await openMenu(page, row)
        expect(await menuItemTexts(page)).toEqual([
          'Start again⇧⌘R',
          'Hand to a new session',
          'Close',
          'Close for good⌘W'
        ])
        expect(await termIds(page)).toEqual([stopped])
        expect(kind.launches(env)).toHaveLength(1)
        expect((await terminalText(page, stopped)).split(HOW_TO_START_AGAIN)).toHaveLength(2)
        await page.locator('.menu .mi', { hasText: /^Start again/ }).click()

        await expect
          .poll(() => squeezed(kind.heard(env)), { timeout: MESSAGE_DELIVERED_MS })
          .toContain(squeezed('Carry on where you left off'))
        await expect(row).toHaveClass(/st-waiting|st-idle|st-working/, { timeout: 60_000 })
        await expect.poll(() => kind.launches(env).length).toBe(2)
        await expect.poll(() => termIds(page)).not.toContain(stopped)
        const [runningAgain] = await termIds(page)
        await expect.poll(() => terminalText(page, runningAgain)).toMatch(/\S/)
        expect(await terminalText(page, runningAgain)).not.toContain(HOW_TO_START_AGAIN)

        killSession(kind.launches(env)[1].pid, env)
        await expect(row.locator('.ws-tab-sub')).toContainText(/killed|exited/, {
          timeout: EXIT_SEEN_MS
        })
        await expect
          .poll(async () => (await pendingAttention(page)).some((e) => e.kind === 'exited'), {
            timeout: EXIT_SEEN_MS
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

const RED_DOT = '.ws-tab-unread:not(.just-done)'
const PLAN_REASK_AGENTS = [
  {
    name: 'Claude Code',
    waitsAgain:
      'asked for again after a restart only once the owner, away with its tab in front, moves the mouse there again, and then once',
    koloftAsksAgain: true,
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
    waitsAgain:
      'waits again once the tab opens after restart, as agy shows it by itself, so Koloft does not ask for it once the owner moves the mouse there again',
    koloftAsksAgain: false,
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
    // CC§42 AGY§40
    test(`${agent.name}: a plan waiting on the owner is kept in attention as planInFull and ${agent.waitsAgain}`, async ({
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
        const row = wsRows(page, 'ws-a').first()
        if (agent.koloftAsksAgain) {
          await expect(row).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 30_000 })
          await expect(row).toHaveClass(/\bactive\b/)
          await page.waitForTimeout(AN_ASK_AGAIN_WOULD_HAVE_BEEN_SENT_WITHIN_MS)
          await expect(row).toHaveClass(/\bst-(waiting|idle)\b/)
          await expect(row.locator(RED_DOT)).toHaveCount(1)
          expect((await pendingAttention(page)).find((e) => e.planInFull)).toMatchObject({
            wasAsking: true,
            planInFull: expect.stringContaining(agent.plan)
          })
          expect(agent.told(env)).not.toContain(SHOW_PLAN_AGAIN)
        } else await expect(row).toHaveClass(/\bst-approval\b/, { timeout: 30_000 })
        await ownerMovesTheMouseInTheWindowStillInFront(app, page, env)
        if (agent.koloftAsksAgain) {
          await expect
            .poll(() => agent.told(env), { timeout: MESSAGE_DELIVERED_MS })
            .toContain(SHOW_PLAN_AGAIN)
          expect(agent.told(env)).toContain(agent.plan)
        }
        await expect(row).toHaveClass(/\bst-approval\b/, { timeout: 30_000 })
        if (agent.koloftAsksAgain) expect(agent.told(env).split(SHOW_PLAN_AGAIN).length - 1).toBe(1)
        else {
          await expect
            .poll(
              async () =>
                (await pendingAttention(page)).find((e) => e.kind === 'approval')?.planInFull,
              { timeout: 15_000 }
            )
            .toContain(agent.plan)
          expect(agent.told(env)).not.toContain(SHOW_PLAN_AGAIN)
        }
      } finally {
        await quitAndClose(app)
      }
    })
})
