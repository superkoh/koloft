import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import {
  agyConversationOnceFirstTurnEnded,
  centerTerm,
  FAKE_SESSION_TITLE,
  gitInit,
  gitRepoWithAnIncludedEnv,
  INCLUDED_ENV,
  newSessionInWith,
  openWorktreeSession,
  picksFor,
  resumedId,
  runIn,
  sendShortcut,
  waitBooted,
  waitForCalls,
  wsGroup,
  wsRows,
  type AgentName
} from './helpers/p1'
import { agySessionCalls, installAgentFor, seedSettings, type E2EEnv } from './helpers/env'
import { codexCalls } from './helpers/codex'
import { koloftInSession } from './helpers/remoteTab'
import { BACKEND_LABEL, SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import type { BackendId } from '../../src/shared/types'
import { portOffset } from '../../src/shared/worktreeName'

function lastAgentLaunchCwd(env: E2EEnv, backend: BackendId): string | undefined {
  return backend === 'codex' ? codexCalls(env).at(-1)?.cwd : agySessionCalls(env).at(-1)?.cwd
}

// CC§9 ADR-0026
test.describe('the first session in a newly added repo is a worktree session', () => {
  test('in a repo Claude was never trusted in, the worktree session starts and the repo is trusted from then on', async ({
    env
  }) => {
    test.setTimeout(120_000)
    gitInit(env.workspaces.a)
    const claudeJson = path.join(env.home, '.claude.json')
    fs.writeFileSync(claudeJson, JSON.stringify({ numStartups: 1, projects: {} }))

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      const dlg = await openWorktreeSession(page, 'ws-a')
      await dlg.getByRole('textbox').click()
      await page.keyboard.type('feat1')
      await page.keyboard.press('Enter')
      await expect(dlg).toHaveCount(0)

      const row = page.locator('.ws .ws-tab', { hasText: FAKE_SESSION_TITLE })
      await expect.poll(async () => row.isVisible(), { timeout: 30_000 }).toBe(true)
      await expect(row.locator('.ws-tab-sub')).toHaveText('feat1')

      const doc = JSON.parse(fs.readFileSync(claudeJson, 'utf8'))
      expect(doc.numStartups).toBe(1)
      expect(doc.projects[fs.realpathSync(env.workspaces.a)]).toEqual({
        hasTrustDialogAccepted: true
      })
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('a worktree session runs with its worktree’s port offset, and when Koloft rebuilds the deleted worktree it copies in the ignored files .worktreeinclude lists', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const ws = env.workspaces.a
    gitRepoWithAnIncludedEnv(ws)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const dlg = await openWorktreeSession(page, 'ws-a')
      await dlg.getByRole('textbox').click()
      await page.keyboard.type('feat2')
      await page.keyboard.press('Enter')
      await expect(dlg).toHaveCount(0)

      const row = page.locator('.ws .ws-tab', { hasText: FAKE_SESSION_TITLE })
      await expect(row).toHaveClass(/st-waiting|st-idle/, { timeout: 60_000 })
      const [first] = await waitForCalls(env, 1)
      expect(first.portOffset).toBe(String(portOffset('feat2')))

      await row.click()
      await sendShortcut(app, 'shortcut:close-tab')
      const confirm = page.locator('.modal', { hasText: 'Close running session?' })
      if (await confirm.isVisible({ timeout: 4000 }).catch(() => false)) {
        await confirm
          .locator('.btn-primary, button', { hasText: /^Close$/ })
          .first()
          .click()
      }
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 60_000 })
      const wtDir = path.join(ws, '.claude', 'worktrees', 'feat2')
      execFileSync('git', ['-C', ws, 'worktree', 'remove', '--force', '--force', wtDir])
      expect(fs.existsSync(wtDir)).toBe(false)

      await row.click()
      const calls = await waitForCalls(env, 2, 60_000)
      expect(resumedId(calls[calls.length - 1])).toBe(first.sessionId)
      expect(fs.readFileSync(path.join(wtDir, '.env'), 'utf8')).toBe(INCLUDED_ENV)
    } finally {
      await quitAndClose(app)
    }
  })
})

test.describe('a session on this Mac starts a child in a worktree of its own with koloft session new -w', () => {
  for (const backend of SESSION_BACKENDS.filter((b) => b !== 'claude'))
    test(`a ${backend} session's koloft session new -w kid opens a ${backend} child under its row that runs in a new worktree on branch worktree-kid`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      const ws = env.workspaces.a
      gitInit(ws)
      installAgentFor(env, BACKEND_LABEL[backend] as AgentName, ws)
      seedSettings(env, { hintsOff: true })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const parentRow = wsRows(page, 'ws-a').first()
        await newSessionInWith(page, 'ws-a', BACKEND_LABEL[backend] as AgentName)
        if (backend === 'agy') {
          await expect.poll(() => agySessionCalls(env).length, { timeout: 60_000 }).toBe(1)
          await runIn(page, centerTerm(page), 'warm up')
          await agyConversationOnceFirstTurnEnded(page)
        }
        await expect(parentRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        const parentTab = (await parentRow.getAttribute('data-tab-id'))!

        expect(
          await koloftInSession(
            page,
            parentTab,
            `session new ${picksFor(backend)} -w kid --name kid -- hello`
          )
        ).toBe('0')
        const kidRow = wsGroup(page, 'ws-a').locator(
          `.ws-tab[data-tab-id="${parentTab}"] + .ws-subtabs > .ws-tab`
        )
        await expect(kidRow).toHaveClass(/\bst-waiting\b/, { timeout: 90_000 })
        const kidTab = (await kidRow.getAttribute('data-tab-id'))!
        const kid = (await page.evaluate(() => window.api.sessions.list())).find(
          (s) => s.tabId === kidTab
        )!
        const tree = path.join(ws, '.claude', 'worktrees', 'kid')
        expect(kid.backendId).toBe(backend)
        expect(fs.realpathSync(kid.cwd)).toBe(fs.realpathSync(tree))
        expect(fs.realpathSync(lastAgentLaunchCwd(env, backend)!)).toBe(fs.realpathSync(tree))
        expect(
          execFileSync('git', ['-C', tree, 'branch', '--show-current'], { encoding: 'utf8' })
        ).toBe('worktree-kid\n')
      } finally {
        await quitAndClose(app)
      }
    })
})
