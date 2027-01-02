import { execFileSync } from 'child_process'
import { randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import {
  installCodex,
  installFakeGh,
  seedSettings,
  setGithubFixture,
  type E2EEnv
} from './helpers/env'
import {
  boundSessionId,
  centerTerm,
  dialogPrimary,
  gitInit,
  gitRepoWithAnIncludedEnv,
  INCLUDED_ENV,
  killSession,
  menuItemTexts,
  openMenu,
  openWorktreeSession,
  readCalls,
  sendShortcut,
  runIn,
  sessionThingsOnDisk,
  switchToRow,
  transcriptFile,
  untilTheRowHoldsANewSession,
  waitBooted,
  waitForCalls,
  waitStartupTurnOver,
  wsRows,
  type ClaudeCall,
  type SavedOnThings
} from './helpers/p1'
import { typeIn } from './helpers/remoteTab'
import { waitForSessionRow } from './helpers/blackbox'
import { codexCalls } from './helpers/codex'
import { answerCard, skipAsksQuestion, YES_DONT_ASK } from './helpers/skipAsks'
import {
  addRemoteWorkspace,
  installFakeRemote,
  killFakeRemote,
  launchWithRemote,
  REMOTE_WS_NAME,
  remoteDir,
  remoteKey
} from './helpers/remote'

const A_FOLDER_IS_ASKED_AND_SAVED_WELL_WITHIN_MS = 3_000

test.afterEach(({ env }) => killFakeRemote(env))

const ISSUE = {
  number: 218,
  title: 'Start a session from an issue',
  url: 'https://github.com/acme/app/issues/218',
  updatedAt: '2026-10-09T00:00:00Z'
}
const PR_ON_A_WORKTREE = {
  number: 329,
  title: 'Fix the restart',
  url: 'https://github.com/acme/app/pull/329',
  updatedAt: '2026-10-08T00:00:00Z',
  headRefName: 'fix/restart',
  isCrossRepository: false
}
const PR_ONLY_ON_GITHUB = {
  number: 330,
  title: 'Retry the payment',
  url: 'https://github.com/acme/app/pull/330',
  updatedAt: '2026-10-07T00:00:00Z',
  headRefName: 'feat/payment-retry',
  isCrossRepository: false
}

function feedGithub(env: E2EEnv, root: string): void {
  setGithubFixture(env, { [root]: { owner: 'acme', repo: 'app' } })
  installFakeGh(env, { issues: [ISSUE], prs: [PR_ON_A_WORKTREE, PR_ONLY_ON_GITHUB] })
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.email=e2e@koloft.test', '-c', 'user.name=koloft-e2e', ...args],
    { cwd, encoding: 'utf8' }
  ).trim()
}

function pushPrOnlyOnGithub(env: E2EEnv, ws: string): string {
  const origin = path.join(env.home, 'origin.git')
  git(env.home, 'init', '-q', '--bare', origin)
  git(ws, 'remote', 'add', 'origin', origin)
  git(ws, 'commit', '-q', '--allow-empty', '-m', 'the pull request')
  git(ws, 'push', '-q', 'origin', `HEAD:refs/pull/${PR_ONLY_ON_GITHUB.number}/head`)
  const prHead = git(ws, 'rev-parse', 'HEAD')
  git(ws, 'reset', '-q', '--hard', 'HEAD~1')
  return prHead
}

function itemRow(dlg: Locator, n: number): Locator {
  return dlg.locator('.gh-items .cb-row', { hasText: `#${n} ` })
}

async function pickWithKeys(page: Page, dlg: Locator, n: number): Promise<void> {
  await expect(itemRow(dlg, n)).toBeVisible({ timeout: 15_000 })
  await dlg.getByRole('textbox').click()
  await page.keyboard.type(`#${n}`)
  await page.keyboard.press('ArrowDown')
  await expect(itemRow(dlg, n)).toHaveClass(/\bhot\b/)
}

function textAfterDashes(call: ClaudeCall): string {
  return call.argv[call.argv.indexOf('--') + 1] ?? ''
}

function nameOf(call: ClaudeCall): string | undefined {
  const i = call.argv.indexOf('--name')
  return i >= 0 ? call.argv[i + 1] : undefined
}

function expectIssueMessage(text: string): void {
  expect(text.split('\n').slice(0, 2)).toEqual([`#218 ${ISSUE.title}`, ISSUE.url])
  expect(text).toContain('gh issue view 218 --comments')
}

test.describe('starting a worktree session from a GitHub issue or pull request (#218)', () => {
  test('local Claude: an issue makes issue-<n> with its title as the name and its title and link as the first message, and picking it again opens that worktree and sends the message again', async ({
    env
  }) => {
    test.setTimeout(180_000)
    gitInit(env.workspaces.a)
    feedGithub(env, env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)

      let dlg = await openWorktreeSession(page, 'ws-a')
      await expect(dlg.locator('.gh-items .cb-hd').first()).toHaveText('Open issues · acme/app')
      await expect(dlg.locator('.gh-items .cb-hd').nth(1)).toHaveText('Open pull requests')
      await expect(itemRow(dlg, 218).locator('.wt-name')).toHaveText(`#218 ${ISSUE.title}`)
      await expect(itemRow(dlg, 329).locator('.note')).toHaveText('branch fix/restart')

      await pickWithKeys(page, dlg, 218)
      await expect(dlg.getByText('Only letters, digits, . _ -')).toHaveCount(0)
      await expect(itemRow(dlg, 329)).toHaveClass(/\bdim\b/)
      await expect(dialogPrimary(dlg)).toContainText('Create from #218')
      await expect(dlg.locator('.field-hint').first()).toContainText(
        "Create a worktree named issue-218 from the repo root, and send #218's title and link as the first message."
      )
      await page.keyboard.press('Enter')
      await expect(dlg).toHaveCount(0)

      const [first] = await waitForCalls(env, 1)
      expect(first.argv.join(' ')).toContain('-w issue-218')
      expect(nameOf(first)).toBe(`#218 ${ISSUE.title}`)
      expectIssueMessage(textAfterDashes(first))
      await waitForSessionRow(page, 'ws-a', 'issue-218')

      dlg = await openWorktreeSession(page, 'ws-a')
      await pickWithKeys(page, dlg, 218)
      await expect(dialogPrimary(dlg)).toContainText('Open issue-218 for #218')
      await page.keyboard.press('Enter')
      await expect(dlg).toHaveCount(0)

      const calls = await waitForCalls(env, 2)
      const again = calls[1]
      expect(again.argv).not.toContain('-w')
      expect(fs.realpathSync(again.cwd)).toBe(
        fs.realpathSync(path.join(env.workspaces.a, '.claude', 'worktrees', 'issue-218'))
      )
      expectIssueMessage(textAfterDashes(again))
    } finally {
      await quitAndClose(app)
    }
  })

  test('local Claude: a session from an issue is saved as started for it; after a restart of Koloft it is still on it and on its own folder’s branch, whatever repository inside its agent moves to, and the session its crash is handed to is on the issue too; /clear there gives it to the new session, a conversation picked with /resume does not get it, and a session closed for good leaves nothing saved', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const ws = env.workspaces.a
    gitRepoWithAnIncludedEnv(ws)
    feedGithub(env, ws)
    const saved = (sessionId: string): SavedOnThings | undefined =>
      sessionThingsOnDisk(env)[`claude:${sessionId}`]
    const theIssue = 'github.com/acme/app#218'
    const within = { timeout: 30_000 }

    const first = await launchApp(env)
    let started = ''
    try {
      const page = await first.firstWindow()
      await waitBooted(page)
      const dlg = await openWorktreeSession(page, 'ws-a')
      await pickWithKeys(page, dlg, 218)
      await page.keyboard.press('Enter')
      started = (await waitForCalls(env, 1))[0].sessionId
      await expect.poll(() => saved(started)?.startedFor, within).toBe(theIssue)
      await waitStartupTurnOver(page, 'ws-a', ISSUE.title)
    } finally {
      await quitAndClose(first)
    }

    const repo = 'git.acme.test/acme/app'
    git(ws, 'remote', 'add', 'origin', `https://${repo}.git`)
    const tree = fs.realpathSync(path.join(ws, '.claude', 'worktrees', 'issue-218'))
    const repoInside = path.join(tree, 'vendor', 'lib')
    fs.mkdirSync(repoInside, { recursive: true })
    gitInit(repoInside)
    git(repoInside, 'checkout', '-q', '-b', 'inside')
    git(repoInside, 'remote', 'add', 'origin', 'https://git.acme.test/acme/lib.git')

    fs.writeFileSync(path.join(env.home, 'fake-claude-resume-runs-no-turn'), '')
    const again = await launchApp(env)
    try {
      const page = await again.firstWindow()
      await waitBooted(page)
      const foldersOf = (tabId: string): Promise<{ own?: string; agentIsIn?: string }> =>
        page.evaluate(
          (id) =>
            window.api.sessions.list().then((all) => {
              const s = all.find((one) => one.tabId === id)
              return { own: s?.treeRoot, agentIsIn: s?.cwd }
            }),
          tabId
        )
      const rowOf = (tabId: string): Locator =>
        wsRows(page, 'ws-a').and(page.locator(`[data-tab-id="${tabId}"]`))
      const restored = wsRows(page, 'ws-a').and(page.locator('[data-tab-id]')).first()
      await expect(restored).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const restoredTab = (await restored.getAttribute('data-tab-id'))!
      expect(await boundSessionId(page, restoredTab)).toBe(started)
      const onIssueAndTree = {
        startedFor: theIssue,
        branch: { repo, name: git(tree, 'symbolic-ref', '--short', 'HEAD') }
      }
      await expect.poll(async () => (await foldersOf(restoredTab)).own, within).toBe(tree)
      await expect.poll(() => saved(started), within).toEqual(onIssueAndTree)

      fs.appendFileSync(
        transcriptFile(env.home, fs.realpathSync(ws), started),
        JSON.stringify({ type: 'progress', sessionId: started, cwd: repoInside }) + '\n'
      )
      await expect
        .poll(() => foldersOf(restoredTab), within)
        .toEqual({ own: tree, agentIsIn: repoInside })
      await page.waitForTimeout(A_FOLDER_IS_ASKED_AND_SAVED_WELL_WITHIN_MS)
      expect(saved(started)).toEqual(onIssueAndTree)

      killSession((await waitForCalls(env, 2))[1].pid, env)
      await expect(rowOf(restoredTab).locator('.ws-tab-sub')).toContainText(/killed|exited/, within)
      await openMenu(page, rowOf(restoredTab))
      await page.locator('.menu .mi', { hasText: 'Hand to a new session' }).click()
      const handedTo = (await waitForCalls(env, 3))[2].sessionId
      const onIssueAndRoot = {
        startedFor: theIssue,
        branch: { repo, name: git(ws, 'symbolic-ref', '--short', 'HEAD') }
      }
      await expect.poll(() => saved(handedTo), within).toEqual(onIssueAndRoot)

      const handed = wsRows(page, 'ws-a').filter({ hasText: 'Pick up' })
      await expect(handed).toHaveClass(/\bst-waiting\b/, within)
      const tabId = (await handed.getAttribute('data-tab-id'))!
      await switchToRow(page, rowOf(tabId))
      await typeIn(page, tabId, '/clear\r')
      await untilTheRowHoldsANewSession(page, rowOf(tabId), handedTo)
      const cleared = (await boundSessionId(page, tabId))!
      await expect.poll(() => saved(cleared), within).toEqual(onIssueAndRoot)

      const picked = randomUUID()
      await typeIn(page, tabId, `/resume ${picked}\r`)
      await expect.poll(() => boundSessionId(page, tabId), within).toBe(picked)
      await typeIn(page, tabId, 'carry on\r')
      await expect.poll(() => saved(picked), within).toEqual({ branch: onIssueAndRoot.branch })
      await expect(rowOf(tabId)).toContainText('carry on', within)

      await sendShortcut(again, 'shortcut:close-session')
      await page
        .locator('.modal', { hasText: 'Close session for good?' })
        .getByRole('button', { name: 'Close for good' })
        .click(within)
      await expect.poll(() => saved(picked), within).toBeUndefined()
      expect(saved(cleared)?.startedFor).toBe(theIssue)
    } finally {
      await quitAndClose(again)
    }
  })

  test('turning GitHub off in Settings ▸ Connectors while the New worktree session dialog shows its issues takes the list away and leaves the dialog working; opened again, it lists none and asks gh for none', async ({
    env
  }) => {
    test.setTimeout(180_000)
    gitInit(env.workspaces.a)
    feedGithub(env, env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      const windowErrors: string[] = []
      page.on('pageerror', (error) => windowErrors.push(error.message))
      await waitBooted(page)

      const ghCalls = path.join(env.home, 'fake-gh-calls.txt')
      const listsAsked = /issue list|pr list/
      let dlg = await openWorktreeSession(page, 'ws-a')
      await expect(itemRow(dlg, 218)).toBeVisible({ timeout: 15_000 })
      expect(fs.readFileSync(ghCalls, 'utf8')).toMatch(listsAsked)
      await sendShortcut(app, 'shortcut:open-settings')
      await page.locator('.set-ni', { hasText: 'Connectors' }).click()
      await page.getByRole('switch', { name: 'GitHub', exact: true }).setChecked(false)
      await expect(dlg).toHaveCount(1)
      await page.locator('.set-x').click()
      await expect(page.locator('.set-ni')).toHaveCount(0)
      await expect(dlg.locator('.gh-items')).toHaveCount(0)
      const createsWhatIsTyped = async (): Promise<void> => {
        await dlg.getByRole('textbox').fill('g15-off')
        await expect(dialogPrimary(dlg)).toBeEnabled({ timeout: 15_000 })
      }
      await createsWhatIsTyped()
      await dlg.locator('.modal-foot button', { hasText: 'Cancel' }).click()
      await expect(dlg).toHaveCount(0)

      fs.rmSync(ghCalls, { force: true })
      dlg = await openWorktreeSession(page, 'ws-a')
      await createsWhatIsTyped()
      await expect(dlg.getByText('Loading issues and pull requests…')).toHaveCount(0)
      await expect(dlg.locator('.gh-items')).toHaveCount(0)
      expect(fs.existsSync(ghCalls) ? fs.readFileSync(ghCalls, 'utf8') : '').not.toMatch(listsAsked)
      expect(windowErrors).toEqual([])
    } finally {
      await quitAndClose(app)
    }
  })

  test("local Claude: a pull request opens the worktree already on its branch; one whose branch is only on GitHub gets pr-<n>, fetched from the pull request's head, with the .worktreeinclude files copied in", async ({
    env
  }) => {
    test.setTimeout(180_000)
    const ws = env.workspaces.a
    gitRepoWithAnIncludedEnv(ws)
    const onBranch = path.join(ws, '.claude', 'worktrees', 'fix-190')
    git(ws, 'worktree', 'add', '-q', '-b', 'fix/restart', onBranch)
    const prHead = pushPrOnlyOnGithub(env, ws)
    feedGithub(env, ws)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)

      let dlg = await openWorktreeSession(page, 'ws-a')
      await pickWithKeys(page, dlg, 329)
      await expect(dialogPrimary(dlg)).toContainText('Open fix-190 for #329')
      await expect(dlg.locator('.field-hint').first()).toContainText(
        "it is already on #329's branch fix/restart"
      )
      await page.keyboard.press('Enter')
      await expect(dlg).toHaveCount(0)
      const [onIt] = await waitForCalls(env, 1)
      expect(fs.realpathSync(onIt.cwd)).toBe(fs.realpathSync(onBranch))
      expect(onIt.argv).not.toContain('-w')
      expect(nameOf(onIt)).toBe(`#329 ${PR_ON_A_WORKTREE.title}`)
      expect(textAfterDashes(onIt)).toContain('gh pr view 329 --comments')
      await waitForSessionRow(page, 'ws-a', 'fix-190')

      dlg = await openWorktreeSession(page, 'ws-a')
      await pickWithKeys(page, dlg, 330)
      await expect(dialogPrimary(dlg)).toContainText('Create from #330')
      await page.keyboard.press('Enter')
      await expect(dlg).toHaveCount(0)
      const calls = await waitForCalls(env, 2)
      const made = path.join(ws, '.claude', 'worktrees', 'pr-330')
      expect(fs.realpathSync(calls[1].cwd)).toBe(fs.realpathSync(made))
      expect(calls[1].argv).not.toContain('-w')
      expect(git(made, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feat/payment-retry')
      expect(git(made, 'rev-parse', 'HEAD')).toBe(prHead)
      expect(fs.readFileSync(path.join(made, '.env'), 'utf8')).toBe(INCLUDED_ENV)
      await waitForSessionRow(page, 'ws-a', 'pr-330')
    } finally {
      await quitAndClose(app)
    }
  })

  test('local Codex: an issue makes the same issue-<n> worktree and gets the same first message, with no title flag; after a /fork both conversations are saved as started for the issue', async ({
    env
  }) => {
    test.setTimeout(180_000)
    installCodex(env)
    gitInit(env.workspaces.a)
    feedGithub(env, env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const dlg = await openWorktreeSession(page, 'ws-a')
      await pickWithKeys(page, dlg, 218)
      await expect(dlg.locator('.modal-foot button[data-default="true"]')).toHaveText(
        'Create from #218 · Claude⏎'
      )
      await expect(dlg.getByRole('button', { name: 'Pick an agent' })).toBeVisible()
      await page.keyboard.press('Shift+Enter')
      await expect(dlg).toHaveCount(0)

      await expect.poll(() => codexCalls(env).length, { timeout: 40_000 }).toBe(1)
      const [call] = codexCalls(env)
      expect(fs.realpathSync(call.cwd)).toBe(
        fs.realpathSync(path.join(env.workspaces.a, '.claude', 'worktrees', 'issue-218'))
      )
      expect(call.argv).not.toContain('--name')
      expectIssueMessage(call.argv[call.argv.length - 1])
      expect(readCalls(env)).toHaveLength(0)

      const startedFor = (): (string | undefined)[] =>
        Object.values(sessionThingsOnDisk(env)).map((saved) => saved.startedFor)
      await expect(wsRows(page, 'ws-a').first()).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      await expect.poll(startedFor).toEqual(['github.com/acme/app#218'])
      await runIn(page, centerTerm(page), '/fork')
      await expect.poll(() => codexCalls(env)[1]?.method).toBe('thread/fork')
      await expect
        .poll(startedFor, { timeout: 30_000 })
        .toEqual(['github.com/acme/app#218', 'github.com/acme/app#218'])
    } finally {
      await quitAndClose(app)
    }
  })

  test("local Codex: a pull request whose branch is only on GitHub gets the same pr-<n> worktree, fetched from the pull request's head, and the same first message; the question about skipping permission asks comes before that worktree is made, and Esc there makes none", async ({
    env
  }) => {
    test.setTimeout(180_000)
    installCodex(env)
    const ws = env.workspaces.a
    gitInit(ws)
    const prHead = pushPrOnlyOnGithub(env, ws)
    feedGithub(env, ws)
    seedSettings(env, { skipPermissionsAgreed: false })
    const made = path.join(ws, '.claude', 'worktrees', 'pr-330')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const dlg = await openWorktreeSession(page, 'ws-a')
      await pickWithKeys(page, dlg, 330)
      await expect(dlg.locator('.modal-foot button[data-default="true"]')).toHaveText(
        'Create from #330 · Claude⏎'
      )
      await expect(dlg.getByRole('button', { name: 'Pick an agent' })).toBeVisible()
      await page.keyboard.press('Shift+Enter')
      await expect(skipAsksQuestion(page)).toBeVisible({ timeout: 30_000 })
      await page.keyboard.press('Escape')
      await expect(skipAsksQuestion(page)).toHaveCount(0)
      await expect(dlg.getByRole('textbox')).toBeFocused()
      expect(fs.existsSync(made)).toBe(false)

      await page.keyboard.press('Shift+Enter')
      await answerCard(skipAsksQuestion(page), YES_DONT_ASK).click()
      await expect(dlg).toHaveCount(0)

      await expect.poll(() => codexCalls(env).length, { timeout: 40_000 }).toBe(1)
      const [call] = codexCalls(env)
      expect(fs.realpathSync(call.cwd)).toBe(fs.realpathSync(made))
      expect(git(made, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feat/payment-retry')
      expect(git(made, 'rev-parse', 'HEAD')).toBe(prHead)
      expect(call.argv[call.argv.length - 1]).toContain('gh pr view 330 --comments')
      expect(readCalls(env)).toHaveLength(0)
      await waitForSessionRow(page, 'ws-a', 'pr-330')
    } finally {
      await quitAndClose(app)
    }
  })

  test('remote Claude: an issue runs `-w issue-<n>` on the machine with its title as the name and its title and link as the first message', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installFakeRemote(env)
    gitInit(remoteDir(env))
    feedGithub(env, remoteKey(env))
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await expect
        .poll(
          async () => {
            await openMenu(page, page.locator('.ws-head', { hasText: REMOTE_WS_NAME }))
            const items = await menuItemTexts(page)
            await page.keyboard.press('Escape')
            return items.join(' | ')
          },
          { timeout: 60_000 }
        )
        .toContain('New worktree session')

      const dlg = await openWorktreeSession(page, REMOTE_WS_NAME)
      await expect(dlg.locator('.gh-items .cb-hd').first()).toHaveText('Open issues · acme/app')
      await pickWithKeys(page, dlg, 218)
      await expect(dialogPrimary(dlg)).toContainText('Create from #218')
      await page.keyboard.press('Enter')
      await expect(dlg).toHaveCount(0)

      const [call] = await waitForCalls(env, 1, 60_000)
      expect(call.cwd).toBe(remoteDir(env))
      expect(call.argv.join(' ')).toContain('-w issue-218')
      expect(nameOf(call)).toBe(`#218 ${ISSUE.title}`)
      const firstPrompt = (): string => readCalls(env)[0].firstPrompt ?? ''
      await expect.poll(firstPrompt, { timeout: 60_000 }).not.toBe('')
      expectIssueMessage(firstPrompt())
    } finally {
      await quitAndClose(app)
    }
  })
})
