import fs from 'fs'
import path from 'path'
import { test, expect, everyDialogAndToastFromNowOn, launchApp, quitAndClose } from './helpers/app'
import {
  agyConversationOnceFirstTurnEnded,
  centerTerm,
  expectOldBranchCheckedOutWithItsCommit,
  FAKE_SESSION_TITLE,
  gitInit,
  gitRepoWithAnIncludedEnv,
  handedFromKoloft,
  howTheAgentLeftItsFolder,
  INCLUDED_ENV,
  newSessionInWith,
  openWorktreeSession,
  pickAgent,
  readCalls,
  resumedId,
  runIn,
  startSessionIn,
  closeActiveTab,
  terminalText,
  typedWorktreeNameReopensItsOldBranch,
  waitBooted,
  waitForCalls,
  wsGroup,
  worktreeBranchLeftWithACommit,
  wsRows,
  type AgentName
} from './helpers/p1'
import {
  agySessionCalls,
  codexAsksTrustInAFolderNobodyAnsweredFor,
  installAgentFor,
  seedSettings,
  type E2EEnv
} from './helpers/env'
import { expectBranchGone, runGit } from './helpers/gitFixture'
import { codexCalls, startCodex } from './helpers/codex'
import { closeRefusedSinceGitCannotReadItsFolder, koloftInSession } from './helpers/remoteTab'
import type { Page } from '@playwright/test'
import { BACKEND_LABEL, SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import type { BackendId } from '../../src/shared/types'
import { portOffset } from '../../src/shared/worktreeName'

const same = (a: string, b: string): boolean => fs.realpathSync(a) === fs.realpathSync(b)

const AGENTS_BUT_CLAUDE: Record<
  Exclude<BackendId, 'claude'>,
  {
    asksTrustWhereNobodyAnswered: (env: E2EEnv) => void
    startIn: (page: Page, env: E2EEnv) => Promise<void>
    launchedIn: (env: E2EEnv, dir: string) => boolean
  }
> = {
  codex: {
    asksTrustWhereNobodyAnswered: codexAsksTrustInAFolderNobodyAnsweredFor,
    startIn: async (page, env) => void (await startCodex(page, env)),
    launchedIn: (env, dir) =>
      codexCalls(env).some((c) => same(c.cwd, dir) && same(c.effectiveCwd, dir))
  },
  agy: {
    asksTrustWhereNobodyAnswered: () => {},
    startIn: async (page, env) => {
      await newSessionInWith(page, 'ws-a', 'Antigravity')
      await expect.poll(() => agySessionCalls(env).length, { timeout: 60_000 }).toBe(1)
      await runIn(page, centerTerm(page), 'warm up')
      await agyConversationOnceFirstTurnEnded(page)
    },
    launchedIn: (env, dir) => agySessionCalls(env).some((c) => same(c.cwd, dir))
  }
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
      await expect(row).toHaveClass(/\bactive\b/)
      await closeActiveTab(app, page)
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 60_000 })
      const wtDir = path.join(ws, '.claude', 'worktrees', 'feat2')
      runGit(ws, 'worktree', 'remove', '--force', '--force', wtDir)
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

// CC§3 PLATFORM§30
test.describe('typing in C8 the name of a worktree whose folder is gone but whose branch is still there', () => {
  for (const backend of SESSION_BACKENDS) {
    const folder = howTheAgentLeftItsFolder(backend)
    test(`with the folder ${folder}, ${backend} starts in that folder, made again on its old branch with the commit left there, past any trust question, and a toast says the worktree is back`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      const ws = env.workspaces.a
      gitInit(ws)
      const work = worktreeBranchLeftWithACommit(ws, 'left', folder)
      installAgentFor(env, BACKEND_LABEL[backend] as AgentName, ws)
      if (backend !== 'claude') AGENTS_BUT_CLAUDE[backend].asksTrustWhereNobodyAnswered(env)
      seedSettings(env, { hintsOff: true })
      const tree = path.join(ws, '.claude', 'worktrees', 'left')
      const startedInTheTree = (): boolean =>
        backend === 'claude'
          ? readCalls(env).some((c) => same(c.cwd, tree) && !c.argv.includes('-w'))
          : AGENTS_BUT_CLAUDE[backend].launchedIn(env, tree)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await typedWorktreeNameReopensItsOldBranch(page, 'ws-a', 'left', backend)
        await expect.poll(startedInTheTree, { timeout: 60_000 }).toBe(true)
        if (backend === 'agy') await runIn(page, centerTerm(page), 'warm up')
        await expect(wsRows(page, 'ws-a')).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        const [session] = await page.evaluate(() => window.api.sessions.list())
        expect(session.backendId).toBe(backend)
        expect(same(session.cwd, tree)).toBe(true)
        expectOldBranchCheckedOutWithItsCommit(ws, 'left', work)
      } finally {
        await quitAndClose(app)
      }
    })
  }

  test('when Codex fails to start after its worktree was made again, C8 stays open with the reason, and starting it once more from there runs it in that same folder with the commit still in it', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const ws = env.workspaces.a
    gitInit(ws)
    const work = worktreeBranchLeftWithACommit(ws, 'left')
    installAgentFor(env, 'Codex', ws)
    seedSettings(env, { hintsOff: true })
    const failsToStart = path.join(env.home, 'fake-codex-server-fails-to-start')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const dlg = await openWorktreeSession(page, 'ws-a')
      await dlg.getByRole('textbox').fill('left')
      fs.writeFileSync(failsToStart, '')
      await pickAgent(page, dlg, 'Codex')
      await expect(dlg.getByRole('alert')).toContainText('Codex app-server exited as it started')
      expectOldBranchCheckedOutWithItsCommit(ws, 'left', work)
      expect(codexCalls(env)).toEqual([])

      fs.rmSync(failsToStart)
      await pickAgent(page, dlg, 'Codex')
      await expect(dlg).toHaveCount(0)
      const tree = path.join(ws, '.claude', 'worktrees', 'left')
      await expect.poll(() => AGENTS_BUT_CLAUDE.codex.launchedIn(env, tree)).toBe(true)
      await expect(wsRows(page, 'ws-a')).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      expectOldBranchCheckedOutWithItsCommit(ws, 'left', work)
    } finally {
      await quitAndClose(app)
    }
  })

  test('when another worktree has that branch checked out, C8 stays open with git’s reason, and no session starts', async ({
    env
  }) => {
    const ws = env.workspaces.a
    gitInit(ws)
    worktreeBranchLeftWithACommit(ws, 'left')
    runGit(ws, 'worktree', 'add', '-q', path.join(env.home, 'elsewhere'), 'worktree-left')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const dlg = await openWorktreeSession(page, 'ws-a')
      await dlg.getByRole('textbox').fill('left')
      await page.keyboard.press('Enter')
      await expect(dlg.getByRole('alert')).toContainText(
        /'worktree-left' is already (used by worktree|checked out) at/
      )
      await expect(wsRows(page, 'ws-a')).toHaveCount(0)
      expect(readCalls(env)).toEqual([])
    } finally {
      await quitAndClose(app)
    }
  })
})

test.describe('a session on this Mac starts a child in a worktree of its own with koloft session new -w', () => {
  // CC§3
  test('when branch worktree-kid was left behind with a commit on it after its folder was removed, a claude session’s koloft session new -w kid opens the child in worktree kid-2 and leaves that branch and its commit as they were', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const ws = env.workspaces.a
    gitInit(ws)
    const work = worktreeBranchLeftWithACommit(ws, 'kid')
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const dlg = await openWorktreeSession(page, 'ws-a')
      await dlg.getByRole('textbox').click()
      await page.keyboard.type('parent')
      await page.keyboard.press('Enter')
      const parentRow = wsRows(page, 'ws-a').first()
      await expect(parentRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const parentTab = (await parentRow.getAttribute('data-tab-id'))!

      expect(await koloftInSession(page, parentTab, 'session new -w kid --name kid -- hello')).toBe(
        '0'
      )
      const kidTree = path.join(ws, '.claude', 'worktrees', 'kid-2')
      await expect.poll(() => fs.existsSync(kidTree), { timeout: 60_000 }).toBe(true)
      const calls = await waitForCalls(env, 2, 60_000)
      expect(calls.some((c) => !!c.effectiveCwd && same(c.effectiveCwd, kidTree))).toBe(true)
      expect(fs.existsSync(path.join(ws, '.claude', 'worktrees', 'kid'))).toBe(false)
      expect(runGit(ws, 'rev-parse', 'worktree-kid')).toBe(work)
    } finally {
      await quitAndClose(app)
    }
  })

  for (const backend of SESSION_BACKENDS) {
    const removedWithGit = howTheAgentLeftItsFolder(backend) === 'removed with git'
    const onceItIsGone = removedWithGit
      ? 'removed with git it takes the row and the leftover branch away'
      : 'deleted by hand it takes the row away and leaves the branch git still has registered, telling the owner and the session that started it so'
    test(`koloft session close of an ended ${backend} session in a worktree refuses while the .git file in its folder leads nowhere, and while nobody may open that folder, saying git could not read it and never to commit; once the folder was ${onceItIsGone}`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      const ws = env.workspaces.a
      const tree = path.join(ws, '.claude', 'worktrees', 'kid')
      gitInit(ws)
      installAgentFor(env, BACKEND_LABEL[backend] as AgentName, ws)
      seedSettings(env, { hintsOff: true })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const parentRow = wsRows(page, 'ws-a').first()
        if (backend === 'claude') await startSessionIn(page, 'ws-a')
        else await AGENTS_BUT_CLAUDE[backend].startIn(page, env)
        await expect(parentRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        const parentTab = (await parentRow.getAttribute('data-tab-id'))!
        expect(
          await koloftInSession(page, parentTab, 'session new -w kid --name kid -- hello')
        ).toBe('0')
        const kidRow = wsGroup(page, 'ws-a').locator(
          `.ws-tab[data-tab-id="${parentTab}"] + .ws-subtabs > .ws-tab`
        )
        await expect(kidRow).toHaveClass(/\bst-waiting\b/, { timeout: 90_000 })
        const kidTab = (await kidRow.getAttribute('data-tab-id'))!
        const kid = (await page.evaluate(() => window.api.sessions.list())).find(
          (s) => s.tabId === kidTab
        )!
        fs.writeFileSync(path.join(tree, 'draft.md'), 'keeps Koloft from tidying the folder')
        expect(await koloftInSession(page, parentTab, `session stop ${kid.sessionId}`)).toBe('0')
        await expect(kidRow).toHaveClass(/\bcold\b/, { timeout: 30_000 })

        const refused = (): Promise<void> =>
          closeRefusedSinceGitCannotReadItsFolder(page, parentTab, kid.sessionId, 'kid')
        const dotGit = path.join(tree, '.git')
        const leadsToTheRepo = fs.readFileSync(dotGit, 'utf8')
        fs.writeFileSync(dotGit, 'gitdir: /nowhere\n')
        await refused()
        fs.writeFileSync(dotGit, leadsToTheRepo)
        fs.chmodSync(tree, 0o000)
        await refused()
        fs.chmodSync(tree, 0o755)
        await expect(kidRow).toHaveCount(1)

        if (removedWithGit) runGit(ws, 'worktree', 'remove', '--force', '--force', tree)
        else fs.rmSync(tree, { recursive: true })
        const shown = await everyDialogAndToastFromNowOn(page)
        expect(await koloftInSession(page, parentTab, `session close ${kid.sessionId}`)).toBe('0')
        await expect(wsRows(page, 'ws-a')).toHaveCount(1, { timeout: 30_000 })
        await expect(parentRow).toHaveAttribute('data-tab-id', parentTab)
        if (removedWithGit) return await expectBranchGone(ws, 'worktree-kid')
        const saysTheBranchStaysAndWhy = /branch worktree-kid[^]*could not delete/
        await expect
          .poll(async () => (await shown()).join('\n'), { timeout: 30_000 })
          .toMatch(saysTheBranchStaysAndWhy)
        await expect
          .poll(() => handedFromKoloft(env).join('\n'), { timeout: 60_000 })
          .toMatch(saysTheBranchStaysAndWhy)
        expect(runGit(ws, 'branch', '--list', 'worktree-kid')).toContain('worktree-kid')
      } finally {
        if (fs.existsSync(tree)) fs.chmodSync(tree, 0o755)
        await quitAndClose(app)
      }
    })
  }

  for (const backend of SESSION_BACKENDS.filter((b) => b !== 'claude')) {
    const agent = AGENTS_BUT_CLAUDE[backend]
    test(`a ${backend} session's koloft session new -w kid opens a ${backend} child under its row that runs in a new worktree on branch worktree-kid, past the agent's trust question there, and koloft session close kid refuses while that worktree holds a file not committed, then removes the child, its worktree and its branch`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      const ws = env.workspaces.a
      gitInit(ws)
      installAgentFor(env, BACKEND_LABEL[backend] as AgentName, ws)
      agent.asksTrustWhereNobodyAnswered(env)
      seedSettings(env, { hintsOff: true })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const parentRow = wsRows(page, 'ws-a').first()
        await agent.startIn(page, env)
        await expect(parentRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        const parentTab = (await parentRow.getAttribute('data-tab-id'))!

        expect(
          await koloftInSession(page, parentTab, 'session new -w kid --name kid -- hello')
        ).toBe('0')
        const kidRow = wsGroup(page, 'ws-a').locator(
          `.ws-tab[data-tab-id="${parentTab}"] + .ws-subtabs > .ws-tab`
        )
        await expect(kidRow).toHaveClass(/\bst-waiting\b/, { timeout: 90_000 })
        const kidTab = (await kidRow.getAttribute('data-tab-id'))!
        const kid = (await page.evaluate(() => window.api.sessions.list())).find(
          (s) => s.tabId === kidTab
        )
        const tree = path.join(ws, '.claude', 'worktrees', 'kid')
        expect(kid?.backendId).toBe(backend)
        expect(same(kid!.cwd, tree)).toBe(true)
        expect(agent.launchedIn(env, tree)).toBe(true)
        expect(runGit(tree, 'branch', '--show-current')).toBe('worktree-kid\n')

        fs.writeFileSync(path.join(tree, 'left-behind.txt'), 'not committed')
        expect(await koloftInSession(page, parentTab, `session close ${kidTab}`)).toBe('1')
        expect((await terminalText(page, parentTab)).replace(/\s/g, '')).toContain(
          'left-behind.txt'
        )
        await expect(kidRow).toHaveCount(1)

        fs.rmSync(path.join(tree, 'left-behind.txt'))
        expect(await koloftInSession(page, parentTab, 'session close kid')).toBe('0')
        await expect(wsRows(page, 'ws-a')).toHaveCount(1, { timeout: 30_000 })
        await expect(parentRow).toHaveAttribute('data-tab-id', parentTab)
        await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)
        await expectBranchGone(ws, 'worktree-kid')
      } finally {
        await quitAndClose(app)
      }
    })

    // CC§3
    test(`when branch worktree-kid was left behind with a commit on it after its folder was removed, a ${backend} session's koloft session new -w kid opens the child in worktree kid-2 on branch worktree-kid-2 and leaves that branch and its commit as they were`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      const ws = env.workspaces.a
      gitInit(ws)
      const work = worktreeBranchLeftWithACommit(ws, 'kid')
      installAgentFor(env, BACKEND_LABEL[backend] as AgentName, ws)
      agent.asksTrustWhereNobodyAnswered(env)
      seedSettings(env, { hintsOff: true })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const parentRow = wsRows(page, 'ws-a').first()
        await agent.startIn(page, env)
        await expect(parentRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        const parentTab = (await parentRow.getAttribute('data-tab-id'))!

        expect(
          await koloftInSession(page, parentTab, 'session new -w kid --name kid -- hello')
        ).toBe('0')
        const kidRow = wsGroup(page, 'ws-a').locator(
          `.ws-tab[data-tab-id="${parentTab}"] + .ws-subtabs > .ws-tab`
        )
        await expect(kidRow).toHaveClass(/\bst-waiting\b/, { timeout: 90_000 })
        const kidTab = (await kidRow.getAttribute('data-tab-id'))!
        const kid = (await page.evaluate(() => window.api.sessions.list())).find(
          (s) => s.tabId === kidTab
        )
        const kidTree = path.join(ws, '.claude', 'worktrees', 'kid-2')
        expect(kid?.backendId).toBe(backend)
        expect(same(kid!.cwd, kidTree)).toBe(true)
        expect(agent.launchedIn(env, kidTree)).toBe(true)
        expect(runGit(kidTree, 'branch', '--show-current')).toBe('worktree-kid-2\n')
        expect(fs.existsSync(path.join(ws, '.claude', 'worktrees', 'kid'))).toBe(false)
        expect(runGit(ws, 'rev-parse', 'worktree-kid')).toBe(work)
      } finally {
        await quitAndClose(app)
      }
    })
  }
})
