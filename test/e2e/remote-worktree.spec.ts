import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import { test, expect, quitAndClose } from './helpers/app'
import type { E2EEnv } from './helpers/env'
import { SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import type { BackendId, SessionInfo } from '../../src/shared/types'
import { portOffset } from '../../src/shared/worktreeName'
import {
  closeRefusedSinceGitCannotReadItsFolder,
  installOnTheMachine,
  koloftInSession,
  koloftRunIn,
  onTheMachine,
  startRemoteTab
} from './helpers/remoteTab'
import {
  addRemoteWorkspace,
  breakConnection,
  breakLinkOnCallsNaming,
  healConnection,
  installFakeRemote,
  itsFirstMessageIsInThere,
  killFakeRemote,
  launchWithRemote,
  liveTmuxSessions,
  machineHome,
  REMOTE_WS_NAME,
  remoteDir,
  sshCommands
} from './helpers/remote'
import {
  closeActiveTab,
  expectOldBranchCheckedOutWithItsCommit,
  FAKE_SESSION_TITLE,
  gitInit,
  gitRepoWithAnIncludedEnv,
  gitWorktreeAdd,
  howTheAgentLeftItsFolder,
  INCLUDED_ENV,
  openWorktreeSession,
  resumedId,
  startSessionIn,
  terminalText,
  typedWorktreeNameReopensItsOldBranch,
  waitForCalls,
  worktreeBranchLeftWithACommit,
  worktreesGitMakesFromNowOn,
  wsGroup,
  wsMenuTexts,
  wsRows
} from './helpers/p1'
import { claudeStatusLineDrawnAgainAfterItsFolderIsRemoved } from './helpers/statusline'

const NAMES_THE_KIDS_FOLDER = '.claude/worktrees/kid'
const EVERY_CALL_UNTIL_HEALED = 1_000

test.afterEach(({ env }) => killFakeRemote(env))

const remoteConnectionDot = (page: Page): Locator =>
  page.locator('.ws-head', { hasText: REMOTE_WS_NAME }).locator('.ws-conn')

const kidBranch = (env: E2EEnv): string =>
  execFileSync(
    'git',
    ['-C', remoteDir(env), 'branch', '--list', 'worktree-kid', '--format=%(refname:short)'],
    { encoding: 'utf8' }
  ).trim()

async function endedKidOnTheMachine(
  page: Page,
  env: E2EEnv,
  backend: BackendId
): Promise<{ kid: SessionInfo; kidRow: Locator; tree: string; closerTab: string }> {
  const parentTab = await startRemoteTab(page, env, backend)
  expect(await koloftInSession(page, parentTab, 'session new -w kid --name kid -- hello')).toBe('0')
  const kidRow = wsGroup(page, REMOTE_WS_NAME).locator(
    `.ws-tab[data-tab-id="${parentTab}"] + .ws-subtabs > .ws-tab`
  )
  await expect(kidRow).toHaveClass(/\bst-waiting\b/, { timeout: 90_000 })
  await itsFirstMessageIsInThere(env, backend, 'hello')
  const kidTab = (await kidRow.getAttribute('data-tab-id'))!
  const kid = (await page.evaluate(() => window.api.sessions.list())).find(
    (s) => s.tabId === kidTab
  )!
  const tree = path.join(remoteDir(env), '.claude', 'worktrees', 'kid')
  expect(fs.statSync(tree).isDirectory()).toBe(true)
  fs.writeFileSync(path.join(tree, 'left-behind.txt'), 'not committed')

  await page.evaluate((tab) => window.api.terminal.kill(tab), kidTab)
  await expect(kidRow).toHaveClass(/\bcold\b/, { timeout: 90_000 })

  await startSessionIn(page, 'ws-a')
  const closerTab = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
  return { kid, kidRow, tree, closerTab }
}

test.describe('worktree sessions in a remote workspace, driven by the machine’s own git answer', () => {
  test('E-RW-14: a remote git folder offers New worktree session, and creating one runs `-w` on the machine', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installFakeRemote(env)
    gitInit(remoteDir(env))
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)

      await expect
        .poll(async () => (await wsMenuTexts(page, REMOTE_WS_NAME)).join(' | '), {
          timeout: 60_000
        })
        .toContain('New worktree session')

      const dlg = await openWorktreeSession(page, REMOTE_WS_NAME)
      await dlg.getByRole('textbox').click()
      await page.keyboard.type('featr')
      await page.keyboard.press('Enter')
      await expect(dlg).toHaveCount(0)

      const row = wsRows(page, REMOTE_WS_NAME).filter({ hasText: FAKE_SESSION_TITLE })
      await expect(row).toHaveCount(1, { timeout: 120_000 })
      await expect(row.locator('.ws-tab-sub')).toHaveText('featr')

      const [call] = await waitForCalls(env, 1, 60_000)
      expect(call.cwd).toBe(remoteDir(env))
      expect(call.argv.join(' ')).toContain('-w featr')
      expect(call.portOffset).toBe(String(portOffset('featr')))

      const wtDir = path.join(remoteDir(env), '.claude', 'worktrees', 'featr')
      expect(fs.statSync(wtDir).isDirectory()).toBe(true)
      await expect.poll(() => liveTmuxSessions(env).length, { timeout: 30_000 }).toBe(1)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-15: C8 lists the machine’s existing worktree and opens it with no -w', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installFakeRemote(env)
    gitInit(remoteDir(env))
    const wtDir = gitWorktreeAdd(remoteDir(env), 'oldwt')
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await expect
        .poll(async () => (await wsMenuTexts(page, REMOTE_WS_NAME)).join(' | '), {
          timeout: 60_000
        })
        .toContain('New worktree session')

      const dlg = await openWorktreeSession(page, REMOTE_WS_NAME)
      const listRow = dlg.locator('.cb-row', {
        has: page.locator('.wt-name', { hasText: 'oldwt' })
      })
      await expect(listRow).toHaveCount(1, { timeout: 20_000 })
      await listRow.click()
      await expect(dlg).toHaveCount(0)

      const row = wsRows(page, REMOTE_WS_NAME).filter({ hasText: FAKE_SESSION_TITLE })
      await expect(row).toHaveCount(1, { timeout: 120_000 })

      const [call] = await waitForCalls(env, 1, 60_000)
      expect(fs.realpathSync(call.cwd)).toBe(fs.realpathSync(wtDir))
      expect(call.argv).not.toContain('-w')
      expect(call.portOffset).toBe(String(portOffset('oldwt')))
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-17: a cold worktree row resumes in the worktree directory on the machine, not the workspace root', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installFakeRemote(env)
    gitInit(remoteDir(env))
    const wtDir = gitWorktreeAdd(remoteDir(env), 'oldwt')
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await expect
        .poll(async () => (await wsMenuTexts(page, REMOTE_WS_NAME)).join(' | '), {
          timeout: 60_000
        })
        .toContain('New worktree session')

      const dlg = await openWorktreeSession(page, REMOTE_WS_NAME)
      const listRow = dlg.locator('.cb-row', {
        has: page.locator('.wt-name', { hasText: 'oldwt' })
      })
      await expect(listRow).toHaveCount(1, { timeout: 20_000 })
      await listRow.click()
      await expect(dlg).toHaveCount(0)

      const row = wsRows(page, REMOTE_WS_NAME).filter({ hasText: FAKE_SESSION_TITLE })
      await expect(row).toHaveCount(1, { timeout: 120_000 })
      const [first] = await waitForCalls(env, 1, 60_000)

      await closeActiveTab(app, page)
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 90_000 })

      await row.click()

      const calls = await waitForCalls(env, 2, 90_000)
      const resume = calls[calls.length - 1]
      expect(resumedId(resume)).toBe(first.sessionId)
      expect(resume.argv).not.toContain('-w')
      expect(fs.realpathSync(resume.cwd)).toBe(fs.realpathSync(wtDir))
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-21: a cold worktree row whose worktree is gone from the machine rebuilds it there with git, with the ignored files .worktreeinclude lists copied in there, before resuming, from the folder that holds its transcript', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installFakeRemote(env)
    gitRepoWithAnIncludedEnv(remoteDir(env))
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await expect
        .poll(async () => (await wsMenuTexts(page, REMOTE_WS_NAME)).join(' | '), {
          timeout: 60_000
        })
        .toContain('New worktree session')
      const dlg = await openWorktreeSession(page, REMOTE_WS_NAME)
      await dlg.getByRole('textbox').click()
      await page.keyboard.type('gone')
      await page.keyboard.press('Enter')
      await expect(dlg).toHaveCount(0)

      const row = wsRows(page, REMOTE_WS_NAME).filter({ hasText: FAKE_SESSION_TITLE })
      await expect(row).toHaveCount(1, { timeout: 120_000 })
      await expect(row).toHaveClass(/st-waiting|st-idle/, { timeout: 60_000 })
      const [first] = await waitForCalls(env, 1, 60_000)
      const wtDir = path.join(remoteDir(env), '.claude', 'worktrees', 'gone')

      await closeActiveTab(app, page)
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 90_000 })
      execFileSync('git', ['-C', remoteDir(env), 'worktree', 'remove', '--force', wtDir])
      expect(fs.existsSync(wtDir)).toBe(false)
      const madeByGit = worktreesGitMakesFromNowOn(remoteDir(env))

      await row.click()

      const calls = await waitForCalls(env, 2, 90_000)
      const resume = calls[calls.length - 1]
      expect(resumedId(resume)).toBe(first.sessionId)
      expect(resume.argv).not.toContain('-w')
      expect(madeByGit()).toEqual([fs.realpathSync(wtDir)])
      expect(fs.statSync(wtDir).isDirectory()).toBe(true)
      expect(
        execFileSync('git', ['-C', wtDir, 'branch', '--show-current'], { encoding: 'utf8' })
      ).toBe('worktree-gone\n')
      expect(fs.readFileSync(path.join(wtDir, '.env'), 'utf8')).toBe(INCLUDED_ENV)
      expect(fs.realpathSync(resume.cwd)).toBe(fs.realpathSync(remoteDir(env)))
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-22: restarting a running worktree session whose worktree is gone from the machine rebuilds it there with git and resumes the same session, in place', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installFakeRemote(env)
    gitInit(remoteDir(env))
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await expect
        .poll(async () => (await wsMenuTexts(page, REMOTE_WS_NAME)).join(' | '), {
          timeout: 60_000
        })
        .toContain('New worktree session')
      const dlg = await openWorktreeSession(page, REMOTE_WS_NAME)
      await dlg.getByRole('textbox').click()
      await page.keyboard.type('gone')
      await page.keyboard.press('Enter')
      await expect(dlg).toHaveCount(0)

      const row = wsRows(page, REMOTE_WS_NAME).filter({ hasText: FAKE_SESSION_TITLE })
      await expect(row).toHaveCount(1, { timeout: 120_000 })
      await expect(row).toHaveClass(/st-waiting|st-idle/, { timeout: 60_000 })
      const [first] = await waitForCalls(env, 1, 60_000)
      const wtDir = path.join(remoteDir(env), '.claude', 'worktrees', 'gone')

      execFileSync('git', ['-C', remoteDir(env), 'worktree', 'remove', '--force', '--force', wtDir])
      expect(fs.existsSync(wtDir)).toBe(false)
      const madeByGit = worktreesGitMakesFromNowOn(remoteDir(env))
      await app.evaluate(({ Menu }) =>
        Menu.getApplicationMenu()?.getMenuItemById('restart-session')?.click()
      )

      const calls = await waitForCalls(env, 2, 90_000)
      const resume = calls[calls.length - 1]
      expect(resumedId(resume)).toBe(first.sessionId)
      expect(resume.argv).not.toContain('-w')
      expect(madeByGit()).toEqual([fs.realpathSync(wtDir)])
      expect(
        execFileSync('git', ['-C', wtDir, 'branch', '--show-current'], { encoding: 'utf8' })
      ).toBe('worktree-gone\n')
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveCount(1)
    } finally {
      await quitAndClose(app)
    }
  })

  // CC§6
  test('a remote Claude worktree session whose folder is removed from the machine while it runs still gets its status line drawn there on the next prompt', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installFakeRemote(env)
    gitInit(remoteDir(env))
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await expect
        .poll(async () => (await wsMenuTexts(page, REMOTE_WS_NAME)).join(' | '), {
          timeout: 60_000
        })
        .toContain('New worktree session')
      const dlg = await openWorktreeSession(page, REMOTE_WS_NAME)
      await dlg.getByRole('textbox').fill('gone-tree')
      await page.keyboard.press('Enter')
      await expect(dlg).toHaveCount(0)
      await waitForCalls(env, 1, 60_000)
      await claudeStatusLineDrawnAgainAfterItsFolderIsRemoved(
        page,
        path.join(machineHome(env), 'fake-claude-statusline.out'),
        path.join(remoteDir(env), '.claude', 'worktrees', 'gone-tree')
      )
      expect(await waitForCalls(env, 1)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })

  for (const backend of SESSION_BACKENDS)
    test(`koloft session close from a session on this Mac closes an ended ${backend} worktree session on the machine for good: it refuses while Koloft cannot reach the machine, and while that worktree holds a file not committed, naming it, then removes its row and its worktree folder and branch there`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      installFakeRemote(env)
      installOnTheMachine(env, backend)
      gitInit(remoteDir(env))
      const { app, page } = await launchWithRemote(env)
      try {
        const { kid, kidRow, tree, closerTab } = await endedKidOnTheMachine(page, env, backend)
        const connectionDot = remoteConnectionDot(page)
        breakConnection(env)
        await expect(connectionDot).not.toHaveClass(/\bon\b/, { timeout: 60_000 })
        expect(await koloftInSession(page, closerTab, `session close ${kid.sessionId}`)).toBe('1')
        expect(await terminalText(page, closerTab)).toContain('Koloft cannot reach')
        expect(fs.existsSync(tree)).toBe(true)
        healConnection(env)
        await expect(connectionDot).toHaveClass(/\bon\b/, { timeout: 60_000 })

        expect(await koloftInSession(page, closerTab, `session close ${kid.sessionId}`)).toBe('1')
        expect(await terminalText(page, closerTab)).toContain('left-behind.txt')
        await expect(kidRow).toHaveCount(1)
        expect(fs.existsSync(tree)).toBe(true)

        execFileSync('git', ['-C', tree, 'clean', '-fdq'])
        expect(
          execFileSync('git', ['-C', tree, 'status', '--porcelain'], { encoding: 'utf8' })
        ).toBe('')
        expect(kidBranch(env)).toBe('worktree-kid')
        expect(await koloftInSession(page, closerTab, `session close ${kid.sessionId}`)).toBe('0')
        await expect.poll(() => fs.existsSync(tree), { timeout: 60_000 }).toBe(false)
        await expect.poll(() => kidBranch(env), { timeout: 30_000 }).toBe('')
        expect(sshCommands(env).some((c) => c.includes("'worktree' 'remove'"))).toBe(true)
        await expect(kidRow).toHaveCount(0, { timeout: 30_000 })
        await expect(wsRows(page, REMOTE_WS_NAME)).toHaveCount(1)
      } finally {
        await quitAndClose(app)
      }
    })

  for (const backend of SESSION_BACKENDS)
    test(`koloft session close of an ended ${backend} worktree session on the machine refuses while the .git file in its folder leads nowhere, saying git could not read it and never to commit; once that folder was removed there with git it closes nothing while the link breaks as Koloft looks for the folder, then takes the row and the leftover branch away`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      installFakeRemote(env)
      installOnTheMachine(env, backend)
      gitInit(remoteDir(env))
      const { app, page } = await launchWithRemote(env)
      try {
        const { kid, kidRow, tree, closerTab } = await endedKidOnTheMachine(page, env, backend)
        const dotGit = path.join(tree, '.git')
        const leadsToTheRepo = fs.readFileSync(dotGit, 'utf8')
        fs.writeFileSync(dotGit, 'gitdir: /nowhere\n')
        await closeRefusedSinceGitCannotReadItsFolder(page, closerTab, kid.sessionId, 'kid')
        await expect(kidRow).toHaveCount(1)
        expect(fs.existsSync(tree)).toBe(true)
        fs.writeFileSync(dotGit, leadsToTheRepo)

        execFileSync('git', [
          '-C',
          remoteDir(env),
          'worktree',
          'remove',
          '--force',
          '--force',
          tree
        ])
        breakLinkOnCallsNaming(env, NAMES_THE_KIDS_FOLDER, 1, EVERY_CALL_UNTIL_HEALED)
        const cut = await koloftRunIn(page, closerTab, `session close ${kid.sessionId}`)
        expect(cut.exit).toBe('1')
        expect(cut.said).toMatch(/Connectionrefused|Koloftcannotreach/)
        await expect(kidRow).toHaveCount(1)
        expect(kidBranch(env)).toBe('worktree-kid')
        healConnection(env)
        await expect(remoteConnectionDot(page)).toHaveClass(/\bon\b/, { timeout: 60_000 })

        await expect
          .poll(() => koloftInSession(page, closerTab, `session close ${kid.sessionId}`), {
            timeout: 90_000
          })
          .toBe('0')
        await expect(kidRow).toHaveCount(0, { timeout: 30_000 })
        await expect.poll(() => kidBranch(env), { timeout: 30_000 }).toBe('')
        await expect(wsRows(page, REMOTE_WS_NAME)).toHaveCount(1)
      } finally {
        await quitAndClose(app)
      }
    })

  // CC§3 PLATFORM§30
  for (const backend of SESSION_BACKENDS) {
    const folder = howTheAgentLeftItsFolder(backend)
    test(`typing in C8 the name of a worktree on the machine whose folder is gone, ${folder}, but whose branch is still there starts ${backend} in that folder there, made again on its old branch with the commit left there, and a toast says the worktree is back`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      installFakeRemote(env)
      installOnTheMachine(env, backend)
      gitInit(remoteDir(env))
      const work = worktreeBranchLeftWithACommit(remoteDir(env), 'left', folder)
      const { app, page } = await launchWithRemote(env)
      try {
        await addRemoteWorkspace(page, env)
        await expect
          .poll(async () => (await wsMenuTexts(page, REMOTE_WS_NAME)).join(' | '), {
            timeout: 60_000
          })
          .toContain('New worktree session')
        await typedWorktreeNameReopensItsOldBranch(page, REMOTE_WS_NAME, 'left', backend)
        if (backend !== 'claude') await onTheMachine(backend).bound?.(page)
        await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/\bst-waiting\b/, {
          timeout: 120_000
        })
        const [session] = await page.evaluate(() => window.api.sessions.list())
        expect(session.backendId).toBe(backend)
        expect(session.host).toBe('ssh')
        expect(session.cwd).toMatch(/\/\.claude\/worktrees\/left$/)
        expectOldBranchCheckedOutWithItsCommit(remoteDir(env), 'left', work)
      } finally {
        await quitAndClose(app)
      }
    })
  }

  // CC§3
  for (const backend of SESSION_BACKENDS)
    test(`when branch worktree-kid was left behind on the machine with a commit on it after its folder was removed, a remote ${backend} session's koloft session new -w kid opens the child in worktree kid-2 there on branch worktree-kid-2 and leaves that branch and its commit as they were`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      installFakeRemote(env)
      installOnTheMachine(env, backend)
      gitInit(remoteDir(env))
      const work = worktreeBranchLeftWithACommit(remoteDir(env), 'kid')
      const { app, page } = await launchWithRemote(env)
      try {
        const parentTab = await startRemoteTab(page, env, backend)
        expect(
          await koloftInSession(page, parentTab, 'session new -w kid --name kid -- hello')
        ).toBe('0')
        const kidRow = wsGroup(page, REMOTE_WS_NAME).locator(
          `.ws-tab[data-tab-id="${parentTab}"] + .ws-subtabs > .ws-tab`
        )
        await expect(kidRow).toHaveClass(/\bst-waiting\b/, { timeout: 90_000 })
        const kidTab = (await kidRow.getAttribute('data-tab-id'))!
        const kid = (await page.evaluate(() => window.api.sessions.list())).find(
          (s) => s.tabId === kidTab
        )
        expect(kid?.backendId).toBe(backend)
        expect(kid?.cwd).toMatch(/\/\.claude\/worktrees\/kid-2$/)
        const worktrees = path.join(remoteDir(env), '.claude', 'worktrees')
        expect(
          execFileSync('git', ['-C', path.join(worktrees, 'kid-2'), 'branch', '--show-current'], {
            encoding: 'utf8'
          })
        ).toBe('worktree-kid-2\n')
        expect(fs.existsSync(path.join(worktrees, 'kid'))).toBe(false)
        expect(
          execFileSync('git', ['-C', remoteDir(env), 'rev-parse', 'worktree-kid'], {
            encoding: 'utf8'
          })
        ).toBe(work)
      } finally {
        await quitAndClose(app)
      }
    })
})
