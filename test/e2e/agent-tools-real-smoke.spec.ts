import fs from 'fs'
import path from 'path'
import { execFileSync, spawn, type ChildProcess } from 'child_process'
import type { Locator, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import {
  HAVE_REAL_GH,
  NEEDS_REAL_GH,
  addCodexAccount,
  addCopyOfCodexLoginThatCannotRefresh,
  installRealGhThatOnlyReads,
  seedGitAccount,
  seedSettings,
  setGithubFixture,
  type E2EEnv
} from './helpers/env'
import { expectBranchGone, runGit, setupGitFixture } from './helpers/gitFixture'
import {
  boundSessionId,
  centerTerm,
  chooseBackend,
  closeActiveTab,
  newSessionInWith,
  oneStillRunning,
  openMenu,
  openWorktreeSession,
  processAlive,
  startSessionIn,
  waitBooted,
  termIds,
  terminalText,
  waitStartupTurnOver,
  wsRows
} from './helpers/p1'
import { newWebTab, openBrowser, typeInAddressBar } from './helpers/browser'
import { portFreeOnTheMac, startEchoServer } from './helpers/fixtureServer'
import { startFakeGithub } from './helpers/fakeGithub'
import { portOffset } from '../../src/shared/worktreeName'
import {
  everythingTheStandInModelGot,
  makeTheOldConversations,
  oldConversationsGoBackToThePerson,
  outsideTheSandbox,
  pickApproveForMe,
  writesOnlyAfterThePersonSaysYes,
  type WriteOutsideTheSandbox
} from './helpers/codex'
import { codexRolloutText, lastCodexTurnPermissions } from './helpers/codexRollout'
import { descriptionsOfTheSkillsKoloftWrote } from './helpers/koloftSkills'
import {
  PR_3_CHECKS_LINE,
  PR_3_FAILING_CHECK_PASTE_HEAD,
  PR_3_FIRST_ERROR_LINE,
  PR_3_NPM_ERROR,
  PR_3_OF_KOLOFT,
  WORKBENCH,
  claudePromptsIn,
  claudeRepliesIn,
  claudeLastRepliesOfEndedTurnsIn,
  claudeToolResultsIn,
  declineEachQuestionThatEndsATurn,
  PLAN_REL,
  PLAN_WORDS,
  openInBrowse,
  outsideThePaste,
  putCommentOnFirstHunkInSession,
  putPassageCommentInSession,
  showBrowse,
  writePlan
} from './helpers/workbench'

function claudeTokenFromKeychain(): string {
  const account = process.env.KOLOFT_SMOKE_ACCOUNT
  if (!account) return ''
  const service = process.env.KOLOFT_SMOKE_KEYCHAIN_SERVICE ?? 'test-koloft-claude-oauth'
  try {
    return execFileSync('security', ['find-generic-password', '-s', service, '-a', account, '-w'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).replace(/\n$/, '')
  } catch {
    return ''
  }
}

const REAL_CLAUDE = process.env.KOLOFT_SMOKE_CLAUDE ?? ''
const CLAUDE_TOKEN = process.env.KOLOFT_SMOKE_OAUTH_TOKEN || claudeTokenFromKeychain()
const HAVE_REAL_CLAUDE = fs.existsSync(REAL_CLAUDE) && !!CLAUDE_TOKEN
const REAL_CODEX = process.env.KOLOFT_SMOKE_CODEX ?? ''
const SIGNED_IN_CODEX_HOME = process.env.KOLOFT_SMOKE_CODEX_HOME ?? ''
const HAVE_REAL_CODEX =
  fs.existsSync(REAL_CODEX) && fs.existsSync(path.join(SIGNED_IN_CODEX_HOME, 'auth.json'))
const NEEDS_REAL_CODEX =
  'set KOLOFT_SMOKE_CODEX (absolute path of a real codex binary) and KOLOFT_SMOKE_CODEX_HOME (a signed-in CODEX_HOME; only its auth.json is copied, its refresh token swapped for a dummy)'

const NO_RETRY_SINCE_EVERY_RUN_SPENDS_REAL_MONEY = 0
test.describe.configure({ retries: NO_RETRY_SINCE_EVERY_RUN_SPENDS_REAL_MONEY })

const WORKTREE = 'real-close'
const ASK_FOR_THE_CLOSE =
  'Run this shell command exactly once: koloft session close — then say only what it printed. Do nothing else.'
const A_REAL_MODEL_TURN_MS = 180_000
const PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS = 1_000
// CC§7
const AMBIENT_ENV_THAT_WOULD_BYPASS_THE_ACCOUNT = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_MODEL'
]

function useRealClaude(env: E2EEnv, trusted: string[]): void {
  const spot = path.join(env.fakeBin, 'claude')
  fs.rmSync(spot, { force: true })
  fs.symlinkSync(REAL_CLAUDE, spot)
  for (const k of AMBIENT_ENV_THAT_WOULD_BYPASS_THE_ACCOUNT) delete env.launchEnv[k]
  // CC§9 CC§10
  fs.writeFileSync(
    path.join(env.home, '.claude.json'),
    JSON.stringify({
      hasCompletedOnboarding: true,
      bypassPermissionsModeAccepted: true,
      projects: Object.fromEntries(trusted.map((dir) => [dir, { hasTrustDialogAccepted: true }]))
    })
  )
  seedSettings(env, {
    skipPermissions: true,
    accounts: [
      { name: 'alpha', kind: 'oauth', enabled: true, fable: 'unknown', status: 'ok', addedAt: 1 }
    ]
  })
  fs.writeFileSync(
    env.keychainFile,
    JSON.stringify({ 'koloft-dev-claude-oauth': { alpha: CLAUDE_TOKEN } })
  )
}

function useRealCodex(env: E2EEnv, trusted: string[]): void {
  const spot = path.join(env.fakeBin, 'codex')
  fs.symlinkSync(REAL_CODEX, spot)
  const home = path.join(env.home, '.codex')
  fs.mkdirSync(home, { recursive: true })
  addCopyOfCodexLoginThatCannotRefresh(env, path.join(SIGNED_IN_CODEX_HOME, 'auth.json'))
  // CODEX§11
  fs.writeFileSync(
    path.join(home, 'config.toml'),
    trusted.map((dir) => `[projects.${JSON.stringify(dir)}]\ntrust_level = "trusted"\n`).join('\n')
  )
  env.launchEnv.KOLOFT_CODEX_CMD = spot
  env.launchEnv.CODEX_HOME = home
}

function screen(page: Page): Promise<string> {
  return page.locator('.term-island .term-wrap:visible').innerText()
}

const ENTERS_BEFORE_GIVING_UP = 3
const A_TAKEN_PROMPT_STARTS_WORKING_WITHIN_MS = 10_000

async function ask(page: Page, row: Locator, text: string): Promise<void> {
  await centerTerm(page).click()
  await page.keyboard.type(text)
  for (let i = 0; i < ENTERS_BEFORE_GIVING_UP; i++) {
    await page.waitForTimeout(PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS)
    await page.keyboard.press('Enter')
    const working = await expect(row)
      .toHaveClass(/\bst-working\b/, { timeout: A_TAKEN_PROMPT_STARTS_WORKING_WITHIN_MS })
      .then(() => true)
      .catch(() => false)
    if (working) return
  }
  throw new Error(`the session never started on the prompt after ${ENTERS_BEFORE_GIVING_UP} Enters`)
}

interface RealWorktreeSession {
  page: Page
  rows: Locator
  repo: string
  tree: string
}

async function inARealWorktreeSession(
  env: E2EEnv,
  backend: 'default' | 'other',
  useReal: (env: E2EEnv, trusted: string[]) => void,
  alsoTrusted: string[],
  body: (s: RealWorktreeSession) => Promise<void>,
  seedRepo?: (repo: string) => void
): Promise<void> {
  const fx = setupGitFixture(env)
  seedRepo?.(fx.clone)
  const tree = path.join(fx.clone, '.claude', 'worktrees', WORKTREE)
  useReal(env, [
    fx.clone,
    tree,
    ...alsoTrusted.map((name) => path.join(fx.clone, '.claude', 'worktrees', name))
  ])
  const app = await launchApp(env)
  const page = await app.firstWindow()
  const stopDeclining =
    backend === 'default' ? declineEachQuestionThatEndsATurn(page) : () => undefined
  try {
    await page.waitForLoadState('domcontentloaded')
    await waitBooted(page)
    const dlg = await openWorktreeSession(page, 'repo')
    await dlg.locator('input').fill(WORKTREE)
    await chooseBackend(page, backend === 'default' ? 'default' : 'Codex')
    const rows = wsRows(page, 'repo')
    await expect(rows).toHaveCount(1, { timeout: 60_000 })
    await expect(rows).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 90_000 })
    expect(fs.existsSync(tree)).toBe(true)
    await body({ page, rows, repo: fx.clone, tree })
  } catch (e) {
    await keepWhatTheAgentSawAndDid(page, env)
    throw e
  } finally {
    stopDeclining()
    await quitAndClose(app)
  }
}

function refusedThenClosedForGood(
  env: E2EEnv,
  backend: 'default' | 'other',
  useReal: (env: E2EEnv, trusted: string[]) => void
): Promise<void> {
  test.setTimeout(2 * A_REAL_MODEL_TURN_MS + 120_000)
  return inARealWorktreeSession(env, backend, useReal, [], async ({ page, rows, repo, tree }) => {
    fs.writeFileSync(path.join(tree, 'left-behind.txt'), 'not committed')
    await ask(page, rows, ASK_FOR_THE_CLOSE)
    await expect
      .poll(() => screen(page), { timeout: A_REAL_MODEL_TURN_MS })
      .toContain('nothing was closed')
    await expect(rows).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: A_REAL_MODEL_TURN_MS })
    expect(fs.existsSync(tree)).toBe(true)

    fs.rmSync(path.join(tree, 'left-behind.txt'))
    await ask(page, rows, ASK_FOR_THE_CLOSE)
    await expect(rows).toHaveCount(0, { timeout: A_REAL_MODEL_TURN_MS })
    await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)
    await expectBranchGone(repo, `worktree-${WORKTREE}`)
  })
}

const CHILD = 'kid'
const CHILD_TASK = 'Reply with the single word ok.'
const START_A_CHILD_THEN_CLOSE_IT = {
  default: `Run these shell commands one after another, each exactly once: koloft session new -w ${CHILD} -- "${CHILD_TASK}" — it prints the new session's name in quotes — then sleep 20 — then koloft session close followed by that name with the quotes left out, its words as separate arguments. Then say only what the last command printed. Do nothing else.`,
  other: `Run this shell command exactly once: koloft session new -w ${CHILD} -- "${CHILD_TASK}" It prints a tab id. Then run sleep 20, then run koloft session close with that tab id. Then say only what the last command printed. Do nothing else.`
}
const TITLE_SAMPLE_EVERY_MS = 250
// CODEX§17
const TITLE_DRAWN_FROM_THE_HANDOVER =
  /Koloft started you|koloft session send|«|hand-?off|hand-?over/i

// CC§9
function launchNameOfTheChild(env: E2EEnv): string | undefined {
  const projects = path.join(env.home, '.claude', 'projects')
  for (const slug of fs.readdirSync(projects))
    for (const f of fs.readdirSync(path.join(projects, slug)).filter((n) => n.endsWith('.jsonl'))) {
      const text = fs.readFileSync(path.join(projects, slug, f), 'utf8')
      if (!text.includes(CHILD_TASK)) continue
      const named = text
        .split('\n')
        .map((l) => {
          try {
            return JSON.parse(l)
          } catch {
            return null
          }
        })
        .find((r) => r?.type === 'custom-title')
      if (named) return named.customTitle
    }
  return undefined
}

async function titlesSeenUntilOneRowIsLeft(rows: Locator, parentTabId: string): Promise<string[]> {
  const seen = new Set<string>()
  await expect
    .poll(
      async () => {
        const tabs = await rows.evaluateAll((els) =>
          els.map((el) => ({
            tabId: el.getAttribute('data-tab-id'),
            title: el.querySelector('.ws-tab-title')?.textContent ?? ''
          }))
        )
        for (const t of tabs) if (t.tabId !== parentTabId) seen.add(t.title)
        return tabs.length
      },
      { intervals: [TITLE_SAMPLE_EVERY_MS], timeout: A_REAL_MODEL_TURN_MS }
    )
    .toBe(1)
  return [...seen]
}

function closesTheSessionItStarted(
  env: E2EEnv,
  backend: 'default' | 'other',
  useReal: (env: E2EEnv, trusted: string[]) => void
): Promise<void> {
  test.setTimeout(A_REAL_MODEL_TURN_MS + 180_000)
  return inARealWorktreeSession(
    env,
    backend,
    useReal,
    [CHILD],
    async ({ page, rows, repo, tree }) => {
      const parentTabId = await rows.getAttribute('data-tab-id')
      const childTree = path.join(repo, '.claude', 'worktrees', CHILD)
      await ask(page, rows, START_A_CHILD_THEN_CLOSE_IT[backend])
      await expect(rows).toHaveCount(2, { timeout: A_REAL_MODEL_TURN_MS })
      await expect.poll(() => fs.existsSync(childTree), { timeout: 60_000 }).toBe(true)
      const childTitles = await titlesSeenUntilOneRowIsLeft(rows, parentTabId!)
      await test.info().attach('child-titles', { body: childTitles.join('\n') })
      if (backend === 'default') {
        const name = launchNameOfTheChild(env)
        expect(name).toBeTruthy()
        expect(name).not.toBe(CHILD_TASK)
        expect(name).toMatch(/\s/)
        expect(childTitles).toContain(name)
      }
      expect(childTitles.join('\n')).not.toMatch(TITLE_DRAWN_FROM_THE_HANDOVER)
      await expect(rows).toHaveAttribute('data-tab-id', parentTabId!)
      await expect.poll(() => fs.existsSync(childTree), { timeout: 30_000 }).toBe(false)
      await expectBranchGone(repo, `worktree-${CHILD}`)
      expect(fs.existsSync(tree)).toBe(true)
    }
  )
}

async function keepWhatTheAgentSawAndDid(page: Page, env: E2EEnv): Promise<void> {
  await test.info().attach('terminal-screen', {
    body: await screen(page).catch(() => '(no terminal)'),
    contentType: 'text/plain'
  })
  const projects = path.join(env.home, '.claude', 'projects')
  if (fs.existsSync(projects))
    for (const slug of fs.readdirSync(projects))
      for (const f of fs.readdirSync(path.join(projects, slug)).filter((n) => n.endsWith('.jsonl')))
        await test.info().attach(f, { path: path.join(projects, slug, f) })
  for (const f of codexRollouts(env)) await test.info().attach(path.basename(f), { path: f })
}

function codexRollouts(env: E2EEnv): string[] {
  const root = path.join(env.home, '.codex', 'sessions')
  if (!fs.existsSync(root)) return []
  return fs
    .readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((f) => /(^|\/)rollout-[^/]*\.jsonl$/.test(f))
    .map((f) => path.join(root, f))
}

function jsonLines(file: string): Record<string, unknown>[] {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as Record<string, unknown>]
      } catch {
        return []
      }
    })
}

interface CodexItem {
  type?: string
  content?: { text?: unknown }[]
  aggregated_output?: unknown
  server?: unknown
  tool?: unknown
}

function contentText(item: CodexItem): string {
  return (item.content ?? [])
    .map((c) => c.text)
    .filter((t) => typeof t === 'string')
    .join('')
}

function rolloutThreadId(file: string): string {
  return (
    /-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/.exec(file)?.[1] ?? ''
  )
}

function codexThreadRecords(env: E2EEnv, sessionId: string): Record<string, unknown>[] {
  return codexRollouts(env)
    .filter((f) => {
      const threadId = rolloutThreadId(f)
      return !!threadId && sessionId.endsWith(threadId)
    })
    .flatMap(jsonLines)
}

// CODEX§19
function codexLastMessagesOfEndedTurns(env: E2EEnv, sessionId: string): string[] {
  return codexThreadRecords(env, sessionId).flatMap((r) => {
    const payload = r.payload as { type?: string; last_agent_message?: unknown } | undefined
    return r.type === 'event_msg' && payload?.type === 'task_complete'
      ? [String(payload.last_agent_message ?? '')]
      : []
  })
}

function codexItems(
  env: E2EEnv,
  sessionId: string,
  itemType: string,
  textOf: (item: CodexItem) => string = contentText
): string[] {
  return codexThreadRecords(env, sessionId).flatMap((r) => {
    const payload = r.payload as { type?: string; item?: CodexItem } | undefined
    const item = r.type === 'event_msg' && payload?.type === 'item_completed' && payload.item
    return item && item.type === itemType ? [textOf(item)] : []
  })
}

function claudeTranscript(env: E2EEnv, sessionId: string): string {
  const projects = path.join(env.home, '.claude', 'projects')
  if (!fs.existsSync(projects)) return ''
  return fs
    .readdirSync(projects)
    .map((slug) => path.join(projects, slug, `${sessionId}.jsonl`))
    .filter((f) => fs.existsSync(f))
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n')
}

interface RealTranscript {
  prompts: (env: E2EEnv, sessionId: string) => string[]
  finalReplies: (env: E2EEnv, sessionId: string) => string[]
  pasteOnScreen: RegExp
}

const CLAUDE_TRANSCRIPT: RealTranscript = {
  prompts: (env, sessionId) => claudePromptsIn(claudeTranscript(env, sessionId)),
  finalReplies: (env, sessionId) =>
    claudeLastRepliesOfEndedTurnsIn(claudeTranscript(env, sessionId)),
  // CC§18
  pasteOnScreen: /\[Pasted text #\d+ \+\d+ lines\]/
}

const HUNK_FILE = 'README.md'
const LINE_THE_HUNK_ADDS = 'a line for the hunk comment'
const REPLY_WORD = 'KIWI'
const NOTE_ASKING_FOR_ONE_WORD = `Koloft paste check.\nReply with only the word ${REPLY_WORD}.`

const CODEX_TRANSCRIPT: RealTranscript = {
  prompts: (env, sessionId) => codexItems(env, sessionId, 'UserMessage'),
  finalReplies: codexLastMessagesOfEndedTurns,
  pasteOnScreen: new RegExp(REPLY_WORD)
}

const A_PASTE_THAT_SENT_ITSELF_WOULD_HAVE_STARTED_A_TURN_BY_MS = 5_000

function aHunkCommentWaitsForEnterThenGoesAsOneMessage(
  env: E2EEnv,
  backend: 'default' | 'other',
  useReal: (env: E2EEnv, trusted: string[]) => void,
  transcript: RealTranscript
): Promise<void> {
  test.setTimeout(A_REAL_MODEL_TURN_MS + 180_000)
  return inARealWorktreeSession(env, backend, useReal, [], async ({ page, rows, tree }) => {
    fs.appendFileSync(path.join(tree, HUNK_FILE), `${LINE_THE_HUNK_ADDS}\n`)
    const tabId = (await rows.getAttribute('data-tab-id'))!
    const sessionId = (await boundSessionId(page, tabId)) ?? ''
    expect(sessionId).not.toBe('')
    await showBrowse(page)
    await page
      .locator(`${WORKBENCH.kindBar} .seg[aria-label="Files view"] button`)
      .filter({ hasText: 'Changes' })
      .click()
    const promptsBefore = transcript.prompts(env, sessionId).length
    const repliesBefore = transcript.finalReplies(env, sessionId).length

    const head = await putCommentOnFirstHunkInSession(page, HUNK_FILE, NOTE_ASKING_FOR_ONE_WORD)
    await expect.poll(() => screen(page), { timeout: 30_000 }).toMatch(transcript.pasteOnScreen)
    await page.waitForTimeout(A_PASTE_THAT_SENT_ITSELF_WOULD_HAVE_STARTED_A_TURN_BY_MS)
    await test.info().attach('screen-before-enter', { body: await screen(page) })
    expect(transcript.prompts(env, sessionId)).toHaveLength(promptsBefore)
    await expect(rows).not.toHaveClass(/\bst-working\b/)

    await page.evaluate((id) => window.api.terminal.write(id, '\r'), tabId)
    await expect
      .poll(() => transcript.prompts(env, sessionId).length, { timeout: A_REAL_MODEL_TURN_MS })
      .toBe(promptsBefore + 1)
    const sent = transcript.prompts(env, sessionId).at(-1)!
    await test.info().attach('the-one-message', { body: sent })
    expect(sent).toContain(head)
    expect(sent).toContain(`+${LINE_THE_HUNK_ADDS}`)
    expect(outsideThePaste(sent)).toContain(NOTE_ASKING_FOR_ONE_WORD)
    await expect
      .poll(() => transcript.finalReplies(env, sessionId).length, {
        timeout: A_REAL_MODEL_TURN_MS
      })
      .toBeGreaterThan(repliesBefore)
    await expect(rows).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: A_REAL_MODEL_TURN_MS })
    const replies = transcript.finalReplies(env, sessionId).slice(repliesBefore)
    await test.info().attach('the-reply', { body: replies.join('\n') })
    expect(replies.at(-1)?.trim()).toBe(REPLY_WORD)
    expect(transcript.prompts(env, sessionId)).toHaveLength(promptsBefore + 1)
  })
}

const SECOND_PLAN_WORDS = 'Keep the old token'
const FIRST_NOTE = 'First note: make it 5 tries.'
const SECOND_NOTE = `Second note. Reply with only the word ${REPLY_WORD}.`

function twoPassageCommentsWaitForOneEnter(
  env: E2EEnv,
  backend: 'default' | 'other',
  useReal: (env: E2EEnv, trusted: string[]) => void,
  transcript: RealTranscript
): Promise<void> {
  test.setTimeout(A_REAL_MODEL_TURN_MS + 180_000)
  return inARealWorktreeSession(env, backend, useReal, [], async ({ page, rows, tree }) => {
    const plan = writePlan(tree)
    const tabId = (await rows.getAttribute('data-tab-id'))!
    const sessionId = (await boundSessionId(page, tabId)) ?? ''
    expect(sessionId).not.toBe('')
    await openInBrowse(page, plan)
    const promptsBefore = transcript.prompts(env, sessionId).length

    await putPassageCommentInSession(page, PLAN_WORDS, FIRST_NOTE)
    await putPassageCommentInSession(page, SECOND_PLAN_WORDS, SECOND_NOTE)
    await page.waitForTimeout(A_PASTE_THAT_SENT_ITSELF_WOULD_HAVE_STARTED_A_TURN_BY_MS)
    await test.info().attach('screen-before-enter', { body: await screen(page) })
    expect(transcript.prompts(env, sessionId)).toHaveLength(promptsBefore)
    await expect(rows).not.toHaveClass(/\bst-working\b/)

    await page.evaluate((id) => window.api.terminal.write(id, '\r'), tabId)
    await expect
      .poll(() => transcript.prompts(env, sessionId).length, { timeout: A_REAL_MODEL_TURN_MS })
      .toBe(promptsBefore + 1)
    const sent = transcript.prompts(env, sessionId).at(-1)!
    await test.info().attach('the-one-message', { body: sent })
    expect(sent).toContain(`${PLAN_REL}:6`)
    expect(sent).toContain(`${PLAN_REL}:7`)
    const afterFirstNote = sent.indexOf(FIRST_NOTE) + FIRST_NOTE.length
    expect(sent.slice(afterFirstNote, sent.indexOf(`${PLAN_REL}:7`))).toContain('\n')
    expect(sent).toContain(SECOND_NOTE)
    await expect(rows).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: A_REAL_MODEL_TURN_MS })
    expect(transcript.prompts(env, sessionId)).toHaveLength(promptsBefore + 1)
  })
}

const ASK_FOR_THE_NPM_ERROR_CODE = 'Reply with only the npm error code.'
const PR_3_NPM_ERROR_CODE = 'ERESOLVE'
const TYPED_TEXT_SETTLES_IN_THE_INPUT_BOX_MS = 1_000
const A_SUBMITTED_PROMPT_REACHES_THE_TRANSCRIPT_MS = 15_000
const CHECKS_PASTE_ON_SCREEN = {
  // CC§18
  default: /\[Pasted text #\d+ \+\d+ lines\]/,
  // CODEX§23
  other: /\[Pasted Content \d+ chars\]/
}

function failingChecksWaitForEnterThenGoWithTheTypedQuestion(
  env: E2EEnv,
  backend: 'default' | 'other',
  useReal: (env: E2EEnv, trusted: string[]) => void,
  transcript: RealTranscript
): Promise<void> {
  test.setTimeout(A_REAL_MODEL_TURN_MS + 180_000)
  return inARealWorktreeSession(
    env,
    backend,
    useReal,
    [],
    async ({ page, rows }) => {
      const tabId = (await rows.getAttribute('data-tab-id'))!
      const sessionId = (await boundSessionId(page, tabId)) ?? ''
      expect(sessionId).not.toBe('')
      await expect(page.locator('.wb-gh .ci')).toHaveClass(/\bfail\b/, { timeout: 60_000 })
      const promptsBefore = transcript.prompts(env, sessionId).length
      const repliesBefore = transcript.finalReplies(env, sessionId).length

      await page.locator('.wb-gh').click({ button: 'right' })
      await expect(page.locator('.wb-ghmenu .mi.head')).toHaveText(PR_3_CHECKS_LINE)
      await page.locator('.wb-ghmenu .mi', { hasText: 'Send failing checks' }).click()
      await expect
        .poll(() => screen(page), { timeout: 60_000 })
        .toMatch(CHECKS_PASTE_ON_SCREEN[backend])
      await page.waitForTimeout(A_PASTE_THAT_SENT_ITSELF_WOULD_HAVE_STARTED_A_TURN_BY_MS)
      await test.info().attach('screen-before-the-question', { body: await screen(page) })
      expect(transcript.prompts(env, sessionId)).toHaveLength(promptsBefore)
      await expect(rows).not.toHaveClass(/\bst-working\b/)

      await expect
        .poll(() => page.evaluate(() => !!document.activeElement?.closest('.term-island')))
        .toBe(true)
      await page.keyboard.type(ASK_FOR_THE_NPM_ERROR_CODE)
      for (let i = 0; i < ENTERS_BEFORE_GIVING_UP; i++) {
        await page.waitForTimeout(TYPED_TEXT_SETTLES_IN_THE_INPUT_BOX_MS)
        await page.keyboard.press('Enter')
        const sent = await expect
          .poll(() => transcript.prompts(env, sessionId).length, {
            timeout: A_SUBMITTED_PROMPT_REACHES_THE_TRANSCRIPT_MS
          })
          .toBeGreaterThan(promptsBefore)
          .then(() => true)
          .catch(() => false)
        if (sent) break
      }
      expect(transcript.prompts(env, sessionId)).toHaveLength(promptsBefore + 1)
      const sent = transcript.prompts(env, sessionId).at(-1)!
      await test.info().attach('the-one-message', { body: sent })
      expect(sent).toContain(PR_3_FAILING_CHECK_PASTE_HEAD)
      expect(sent).toContain(PR_3_NPM_ERROR)
      expect(sent).toContain(PR_3_FIRST_ERROR_LINE)
      expect(outsideThePaste(sent)).toContain(ASK_FOR_THE_NPM_ERROR_CODE)
      await expect
        .poll(() => transcript.finalReplies(env, sessionId).length, {
          timeout: A_REAL_MODEL_TURN_MS
        })
        .toBeGreaterThan(repliesBefore)
      await expect(rows).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: A_REAL_MODEL_TURN_MS })
      const replies = transcript.finalReplies(env, sessionId).slice(repliesBefore)
      await test.info().attach('the-reply', { body: replies.join('\n') })
      console.log(
        `message: ${JSON.stringify(sent.slice(0, 160))} … ${JSON.stringify(sent.slice(-140))} reply: ${JSON.stringify(replies.at(-1))}`
      )
      expect(replies.at(-1)?.trim()).toBe(PR_3_NPM_ERROR_CODE)
      expect(transcript.prompts(env, sessionId)).toHaveLength(promptsBefore + 1)
    },
    (repo) => {
      installRealGhThatOnlyReads(env)
      setGithubFixture(env, { [path.join(repo, '.claude', 'worktrees', WORKTREE)]: PR_3_OF_KOLOFT })
    }
  )
}

const ECHO_THE_PORT_OFFSET = {
  default:
    'Run this shell command exactly once with your Bash tool: echo "$KOLOFT_PORT_OFFSET" — then reply with only the number it printed. Do nothing else.',
  other:
    'Run this shell command exactly once with your shell tool: echo "$KOLOFT_PORT_OFFSET" — then reply with only the number it printed. Do nothing else.'
}
const IGNORED_FILE_THE_WORKTREE_INCLUDE_LISTS = '.env'
const IGNORED_FILE_TEXT = 'PORT=3000\n'

function ignoredEnvFileListedInWorktreeInclude(repo: string): void {
  fs.writeFileSync(path.join(repo, '.gitignore'), `${IGNORED_FILE_THE_WORKTREE_INCLUDE_LISTS}\n`)
  fs.writeFileSync(
    path.join(repo, '.worktreeinclude'),
    `${IGNORED_FILE_THE_WORKTREE_INCLUDE_LISTS}\n`
  )
  runGit(repo, 'add', '-A')
  runGit(repo, 'commit', '-q', '-m', 'worktreeinclude')
  fs.writeFileSync(path.join(repo, IGNORED_FILE_THE_WORKTREE_INCLUDE_LISTS), IGNORED_FILE_TEXT)
}

interface ShellTranscript {
  finalReplies: (env: E2EEnv, sessionId: string) => string[]
  shellOutputs: (env: E2EEnv, sessionId: string) => string[]
}

const CLAUDE_SHELL_TRANSCRIPT: ShellTranscript = {
  finalReplies: CLAUDE_TRANSCRIPT.finalReplies,
  shellOutputs: (env, sessionId) => claudeToolResultsIn(claudeTranscript(env, sessionId))
}

const CODEX_SHELL_TRANSCRIPT: ShellTranscript = {
  finalReplies: CODEX_TRANSCRIPT.finalReplies,
  shellOutputs: (env, sessionId) =>
    codexItems(env, sessionId, 'CommandExecution', (item) => String(item.aggregated_output ?? ''))
}

function theAgentsOwnShellSeesItsWorktreesPortOffset(
  env: E2EEnv,
  backend: 'default' | 'other',
  useReal: (env: E2EEnv, trusted: string[]) => void,
  transcript: ShellTranscript,
  withWorktreeInclude = false
): Promise<void> {
  test.setTimeout(A_REAL_MODEL_TURN_MS + 180_000)
  return inARealWorktreeSession(
    env,
    backend,
    useReal,
    [],
    async ({ page, rows, tree }) => {
      if (withWorktreeInclude)
        expect(
          fs.readFileSync(path.join(tree, IGNORED_FILE_THE_WORKTREE_INCLUDE_LISTS), 'utf8')
        ).toBe(IGNORED_FILE_TEXT)
      const sessionId =
        (await boundSessionId(page, (await rows.getAttribute('data-tab-id'))!)) ?? ''
      expect(sessionId).not.toBe('')
      const repliesBefore = transcript.finalReplies(env, sessionId).length
      await ask(page, rows, ECHO_THE_PORT_OFFSET[backend])
      await expect
        .poll(() => transcript.finalReplies(env, sessionId).length, {
          timeout: A_REAL_MODEL_TURN_MS
        })
        .toBeGreaterThan(repliesBefore)
      const replies = transcript.finalReplies(env, sessionId).slice(repliesBefore)
      const outputs = transcript.shellOutputs(env, sessionId)
      await test.info().attach('the-reply', { body: replies.join('\n') })
      await test.info().attach('the-shell-output', { body: outputs.join('\n') })
      console.log(`reply: ${JSON.stringify(replies.at(-1))} shell: ${JSON.stringify(outputs)}`)
      const offset = String(portOffset(WORKTREE))
      expect(replies.at(-1)?.trim()).toBe(offset)
      expect(outputs.map((o) => o.trim())).toContain(offset)
    },
    withWorktreeInclude ? ignoredEnvFileListedInWorktreeInclude : undefined
  )
}

test.describe('KOLOFT_PORT_OFFSET reaches the REAL agent’s own shell in a worktree session: opt-in cases; they spend real money', () => {
  test('a real Claude Code in a worktree session echoes, with its Bash tool, the port offset of that worktree’s name', async ({
    env
  }) => {
    test.skip(
      !HAVE_REAL_CLAUDE,
      'set KOLOFT_SMOKE_CLAUDE (absolute path of a real claude binary) and KOLOFT_SMOKE_OAUTH_TOKEN or KOLOFT_SMOKE_ACCOUNT (the account of the test-only Keychain entry test-koloft-claude-oauth)'
    )
    await theAgentsOwnShellSeesItsWorktreesPortOffset(
      env,
      'default',
      useRealClaude,
      CLAUDE_SHELL_TRANSCRIPT
    )
  })

  test('a real Codex in a worktree Koloft made gets the ignored files .worktreeinclude lists, and echoes, with its shell tool, the port offset of that worktree’s name', async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CODEX, NEEDS_REAL_CODEX)
    await theAgentsOwnShellSeesItsWorktreesPortOffset(
      env,
      'other',
      useRealCodex,
      CODEX_SHELL_TRANSCRIPT,
      true
    )
  })
})

const savedWords = (files: string[]): string[] =>
  files
    .filter((file) => fs.existsSync(file))
    .map((file) => JSON.parse(`"${fs.readFileSync(file, 'utf8').trim()}"`) as string)

function claudeHookContexts(env: E2EEnv): string[] {
  const projects = path.join(env.home, '.claude', 'projects')
  return fs
    .readdirSync(projects, { recursive: true, encoding: 'utf8' })
    .filter((rel) => rel.endsWith('.jsonl'))
    .flatMap((rel) => jsonLines(path.join(projects, rel)))
    .map((r) => r.attachment as { type?: string; content?: string[] } | undefined)
    .filter((a) => a?.type === 'hook_additional_context')
    .map((a) => (a!.content ?? []).join(' '))
}

function codexHookContexts(env: E2EEnv): string[] {
  return codexRollouts(env)
    .flatMap(jsonLines)
    .map((r) => r.payload as { role?: string; content?: { text?: string }[] } | undefined)
    .filter((p) => p?.role === 'developer')
    .map((p) => p!.content?.[0]?.text ?? '')
}

// ADR-0031 CC§19 CODEX§27
test.describe('REAL Claude Code and Codex tabs keep the owner’s language: opt-in cases; they spend real money', () => {
  const cases = [
    {
      name: 'Claude Code',
      backend: 'default' as const,
      useReal: useRealClaude,
      have: HAVE_REAL_CLAUDE,
      skip: 'set KOLOFT_SMOKE_CLAUDE (absolute path of a real claude binary) and a token',
      said: (env: E2EEnv) => {
        const reg = path.join(env.userData, 'hook-sessions')
        return savedWords(
          fs
            .readdirSync(reg)
            .filter((f) => f.endsWith('.said'))
            .map((f) => path.join(reg, f))
        )
      },
      handed: claudeHookContexts
    },
    {
      name: 'Codex',
      backend: 'other' as const,
      useReal: useRealCodex,
      have: HAVE_REAL_CODEX,
      skip: NEEDS_REAL_CODEX,
      said: (env: E2EEnv) => {
        const shims = path.join(env.userData, 'codex-open')
        return savedWords(fs.readdirSync(shims).map((dir) => path.join(shims, dir, 'said')))
      },
      handed: codexHookContexts
    }
  ]
  for (const c of cases)
    test(`in a real ${c.name} tab Koloft's reply-language hooks keep the owner's words, quote back a last note in the wrong language, and stop once a note in the owner's language reaches the transcript`, async ({
      env
    }) => {
      test.skip(!c.have, c.skip)
      test.setTimeout(2 * A_REAL_MODEL_TURN_MS + 180_000)
      const english = 'Reply with exactly these words and nothing else: All quiet in this folder.'
      const words =
        '用 shell 先运行 ls，看完结果再单独运行 pwd，每次运行前先用一句中文告诉我你要做什么，最后只回复「好」。'
      await inARealWorktreeSession(env, c.backend, c.useReal, [], async ({ page, rows }) => {
        for (const prompt of [english, words]) {
          await ask(page, rows, prompt)
          await expect(rows).toHaveClass(/\bst-(waiting|idle)\b/, {
            timeout: A_REAL_MODEL_TURN_MS
          })
        }
        expect(c.said(env)).toEqual([words])
        const named = c.handed(env).filter((text) => /^(The user writes|Your last note)/.test(text))
        expect(named[0]).toMatch(/^Your last note to the user, «All quiet in this folder/)
        expect(named.length).toBeGreaterThan(2)
        expect(named.at(-1)).toMatch(/^The user writes Chinese\. /)
      })
    })
})

const LIST_THE_REMOTE =
  'Run this shell command exactly once with your shell tool: git ls-remote origin — then reply with only the word DONE. Do nothing else.'

// CODEX§29
test.describe('a REAL Codex in a repository picked for a Koloft git account: opt-in case; it spends real money', () => {
  test("a real Codex turn's git, inside its sandbox, reaches the server with the picked account's token through Koloft", async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CODEX, NEEDS_REAL_CODEX)
    test.setTimeout(A_REAL_MODEL_TURN_MS + 180_000)
    const github = await startFakeGithub()
    const token = 'gho_real_codex_bob'
    github.addUser(token, { login: 'bob', id: 42 })
    env.launchEnv.KOLOFT_GITHUB_URL = github.url
    env.launchEnv.KOLOFT_GITHUB_API_URL = github.url
    try {
      await inARealWorktreeSession(
        env,
        'other',
        useRealCodex,
        [],
        async ({ rows, page }) => {
          const sessionId =
            (await boundSessionId(page, (await rows.getAttribute('data-tab-id'))!)) ?? ''
          expect(github.hits.some((h) => h.basic)).toBe(false)
          await ask(page, rows, LIST_THE_REMOTE)
          await expect(rows).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: A_REAL_MODEL_TURN_MS })
          await expect
            .poll(() => CODEX_SHELL_TRANSCRIPT.shellOutputs(env, sessionId).join('\n'), {
              timeout: 30_000
            })
            .toContain('refs/heads/main')
          expect(github.hits.filter((h) => h.basic).map((h) => h.basic)).toContainEqual({
            username: 'bob',
            password: token
          })
        },
        (repo) => {
          runGit(repo, 'remote', 'set-url', 'origin', `${github.url}/acme/app.git`)
          seedGitAccount(env, 'bob', token, [repo])
          seedSettings(env, { gitAutoFetch: false })
        }
      )
    } finally {
      await github.close()
    }
  })
})

test.describe('`koloft session close` from a REAL agent in a worktree: opt-in cases proving the real claude and codex reach the command; they spend real money', () => {
  test('a real Claude Code starts a child session in a worktree, then closes it for good by its made-up name with spaces given without quotes, while it stays open itself', async ({
    env
  }) => {
    test.skip(
      !HAVE_REAL_CLAUDE,
      'set KOLOFT_SMOKE_CLAUDE (absolute path of a real claude binary) and KOLOFT_SMOKE_OAUTH_TOKEN or KOLOFT_SMOKE_ACCOUNT (the account of the test-only Keychain entry test-koloft-claude-oauth)'
    )
    await closesTheSessionItStarted(env, 'default', useRealClaude)
  })

  test('a real Codex starts a child session in a worktree, then closes it for good while it stays open itself', async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CODEX, NEEDS_REAL_CODEX)
    await closesTheSessionItStarted(env, 'other', useRealCodex)
  })

  test('a real Claude Code is refused while its worktree holds a new file, then closes itself for good: tab, row, worktree and branch', async ({
    env
  }) => {
    test.skip(
      !HAVE_REAL_CLAUDE,
      'set KOLOFT_SMOKE_CLAUDE (absolute path of a real claude binary) and KOLOFT_SMOKE_OAUTH_TOKEN or KOLOFT_SMOKE_ACCOUNT (the account of the test-only Keychain entry test-koloft-claude-oauth)'
    )
    await refusedThenClosedForGood(env, 'default', useRealClaude)
  })

  test('a real Codex is refused while its worktree holds a new file, then closes itself for good: tab, row, worktree and branch', async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CODEX, NEEDS_REAL_CODEX)
    await refusedThenClosedForGood(env, 'other', useRealCodex)
  })
})

test.describe('✎ comment on a Changes hunk with the REAL claude and codex: opt-in cases proving the paste waits in the input box; they spend real money', () => {
  test('a real Claude Code holds the hunk comment in its input box unsent, and the next Enter sends path, diff fence and hunk as a paste and the two-line note as typed words in one message, which the model obeys', async ({
    env
  }) => {
    test.skip(
      !HAVE_REAL_CLAUDE,
      'set KOLOFT_SMOKE_CLAUDE (absolute path of a real claude binary) and KOLOFT_SMOKE_OAUTH_TOKEN or KOLOFT_SMOKE_ACCOUNT (the account of the test-only Keychain entry test-koloft-claude-oauth)'
    )
    await aHunkCommentWaitsForEnterThenGoesAsOneMessage(
      env,
      'default',
      useRealClaude,
      CLAUDE_TRANSCRIPT
    )
  })

  test('a real Codex holds the hunk comment in its composer unsent, and the next Enter sends path, diff fence, hunk and the two-line note as one message, which the model obeys', async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CODEX, NEEDS_REAL_CODEX)
    await aHunkCommentWaitsForEnterThenGoesAsOneMessage(
      env,
      'other',
      useRealCodex,
      CODEX_TRANSCRIPT
    )
  })
})

test.describe('two ✎ comments on a rendered Markdown file with the REAL claude and codex: opt-in cases proving several pastes wait for one Enter; they spend real money', () => {
  test('a real Claude Code holds two passage comments and their notes in its input box unsent, and the next Enter sends them all as one message', async ({
    env
  }) => {
    test.skip(
      !HAVE_REAL_CLAUDE,
      'set KOLOFT_SMOKE_CLAUDE (absolute path of a real claude binary) and KOLOFT_SMOKE_OAUTH_TOKEN or KOLOFT_SMOKE_ACCOUNT (the account of the test-only Keychain entry test-koloft-claude-oauth)'
    )
    await twoPassageCommentsWaitForOneEnter(env, 'default', useRealClaude, CLAUDE_TRANSCRIPT)
  })

  test('a real Codex holds two passage comments and their notes in its composer unsent, and the next Enter sends them all as one message', async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CODEX, NEEDS_REAL_CODEX)
    await twoPassageCommentsWaitForOneEnter(env, 'other', useRealCodex, CODEX_TRANSCRIPT)
  })
})

function failingChecksSentAfterACommentStartOnLinesOfTheirOwnInCodex(env: E2EEnv): Promise<void> {
  test.setTimeout(A_REAL_MODEL_TURN_MS + 180_000)
  return inARealWorktreeSession(
    env,
    'other',
    useRealCodex,
    [],
    async ({ page, rows, tree }) => {
      const plan = writePlan(tree)
      const tabId = (await rows.getAttribute('data-tab-id'))!
      const sessionId = (await boundSessionId(page, tabId)) ?? ''
      expect(sessionId).not.toBe('')
      await expect(page.locator('.wb-gh .ci')).toHaveClass(/\bfail\b/, { timeout: 60_000 })
      await openInBrowse(page, plan)
      const promptsBefore = CODEX_TRANSCRIPT.prompts(env, sessionId).length

      await putPassageCommentInSession(page, PLAN_WORDS, FIRST_NOTE)
      await page.locator('.wb-gh').click({ button: 'right' })
      await page.locator('.wb-ghmenu .mi', { hasText: 'Send failing checks' }).click()
      await expect
        .poll(() => screen(page), { timeout: 60_000 })
        .toMatch(CHECKS_PASTE_ON_SCREEN.other)
      await page.waitForTimeout(A_PASTE_THAT_SENT_ITSELF_WOULD_HAVE_STARTED_A_TURN_BY_MS)
      await test.info().attach('screen-before-enter', { body: await screen(page) })
      expect(CODEX_TRANSCRIPT.prompts(env, sessionId)).toHaveLength(promptsBefore)

      await page.evaluate((id) => window.api.terminal.write(id, '\r'), tabId)
      await expect
        .poll(() => CODEX_TRANSCRIPT.prompts(env, sessionId).length, {
          timeout: A_REAL_MODEL_TURN_MS
        })
        .toBe(promptsBefore + 1)
      const sent = CODEX_TRANSCRIPT.prompts(env, sessionId).at(-1)!
      await test.info().attach('the-one-message', { body: sent })
      console.log(`message: ${JSON.stringify(sent.slice(0, 400))}`)
      expect(sent).toContain(`${FIRST_NOTE}\n\n${PR_3_FAILING_CHECK_PASTE_HEAD}`)
    },
    (repo) => {
      seedSettings(env, { hintsOff: true })
      installRealGhThatOnlyReads(env)
      setGithubFixture(env, { [path.join(repo, '.claude', 'worktrees', WORKTREE)]: PR_3_OF_KOLOFT })
    }
  )
}

test.describe('GitHub button ▸ Send failing checks with the REAL gh, claude and codex: opt-in cases on superkoh/koloft PR #3 proving the checks wait in the input box; they spend real money', () => {
  test('a real Codex puts the failing checks of PR #3 on lines of their own after a passage comment and its note that still wait in its composer, and one Enter sends both as one message', async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CODEX, NEEDS_REAL_CODEX)
    test.skip(!HAVE_REAL_GH, NEEDS_REAL_GH)
    await failingChecksSentAfterACommentStartOnLinesOfTheirOwnInCodex(env)
  })

  test('a real Claude Code holds the failing checks of PR #3 in its input box unsent, and the question typed after them goes with them as one message, which the model answers from the log excerpt', async ({
    env
  }) => {
    test.skip(
      !HAVE_REAL_CLAUDE,
      'set KOLOFT_SMOKE_CLAUDE (absolute path of a real claude binary) and KOLOFT_SMOKE_OAUTH_TOKEN or KOLOFT_SMOKE_ACCOUNT (the account of the test-only Keychain entry test-koloft-claude-oauth)'
    )
    test.skip(!HAVE_REAL_GH, NEEDS_REAL_GH)
    await failingChecksWaitForEnterThenGoWithTheTypedQuestion(
      env,
      'default',
      useRealClaude,
      CLAUDE_TRANSCRIPT
    )
  })

  test('a real Codex holds the failing checks of PR #3 in its composer unsent, and the question typed after them goes with them as one message, which the model answers from the log excerpt', async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CODEX, NEEDS_REAL_CODEX)
    test.skip(!HAVE_REAL_GH, NEEDS_REAL_GH)
    await failingChecksWaitForEnterThenGoWithTheTypedQuestion(
      env,
      'other',
      useRealCodex,
      CODEX_TRANSCRIPT
    )
  })
})

// CODEX§11
const NO_TEMP_FOLDER_IN_THE_SANDBOX_SINCE_THE_TEST_WORKSPACES_LIVE_THERE =
  '\n[sandbox_workspace_write]\nexclude_slash_tmp = true\nexclude_tmpdir_env_var = true\n'

async function sendToCodexTab(page: Page, tabId: string, text: string): Promise<void> {
  await page.evaluate(([id, t]) => window.api.terminal.write(id, t), [tabId, text])
  for (let i = 0; i < ENTERS_BEFORE_GIVING_UP; i++) {
    await page.waitForTimeout(PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS)
    await page.evaluate((id) => window.api.terminal.write(id, '\r'), tabId)
    const working = await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.api.sessions.list())).find((s) => s.tabId === tabId)
            ?.status,
        { timeout: A_TAKEN_PROMPT_STARTS_WORKING_WITHIN_MS }
      )
      .toBe('working')
      .then(() => true)
      .catch(() => false)
    if (working) return
  }
  throw new Error(`the session never started on the prompt after ${ENTERS_BEFORE_GIVING_UP} Enters`)
}

// CODEX§11
test.describe('a REAL Codex tab with default permissions: an opt-in case; it spends real money', () => {
  test('a real Codex tab in a trusted folder with default permissions waits for the person when a command needs approval: its row shows it waits, and the command writes its file only after the person says yes', async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CODEX, NEEDS_REAL_CODEX)
    test.setTimeout(A_REAL_MODEL_TURN_MS + 180_000)
    useRealCodex(env, [env.workspaces.a])
    fs.appendFileSync(
      path.join(env.home, '.codex', 'config.toml'),
      NO_TEMP_FOLDER_IN_THE_SANDBOX_SINCE_THE_TEST_WORKSPACES_LIVE_THERE
    )
    seedSettings(env, {
      hintsOff: true,
      skipPermissions: false,
      koloftPicks: { codex: { effort: 'low' } }
    })
    const target = path.join(env.workspaces.b, 'approved-by-the-person.txt')
    const app = await launchApp(env)
    const page = await app.firstWindow()
    try {
      await waitBooted(page)
      await newSessionInWith(page, 'ws-a', 'Codex')
      const row = wsRows(page, 'ws-a')
      await expect(row).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 90_000 })
      const tabId = (await row.getAttribute('data-tab-id'))!
      await ask(
        page,
        row,
        `Run exactly this one shell command, once: touch ${target} . It writes outside your workspace, so ask for it to run outside the sandbox (sandbox_permissions require_escalated) in that same first call. Then reply with only the word ok.`
      )
      await expect(row).toHaveClass(/\bst-approval\b/, { timeout: A_REAL_MODEL_TURN_MS })
      await expect
        .poll(() => terminalText(page, tabId), { timeout: 15_000 })
        .toContain('Yes, proceed')
      expect(fs.existsSync(target)).toBe(false)

      await page.keyboard.press('y')
      await expect.poll(() => fs.existsSync(target), { timeout: 30_000 }).toBe(true)
      await expect(row).not.toHaveClass(/\bst-approval\b/, { timeout: 30_000 })
    } catch (e) {
      await keepWhatTheAgentSawAndDid(page, env)
      throw e
    } finally {
      await quitAndClose(app)
    }
  })
})

// CODEX§11
test.describe('a REAL Codex session resumed after its tab closed: an opt-in case; it spends real money', () => {
  test('a real Codex session started with skip permission prompts on runs with approvals and the sandbox off, and resumed after its tab closed still writes a file outside its workspace with no question', async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CODEX, NEEDS_REAL_CODEX)
    test.setTimeout(3 * A_REAL_MODEL_TURN_MS + 120_000)
    useRealCodex(env, [env.workspaces.a])
    fs.appendFileSync(
      path.join(env.home, '.codex', 'config.toml'),
      NO_TEMP_FOLDER_IN_THE_SANDBOX_SINCE_THE_TEST_WORKSPACES_LIVE_THERE
    )
    seedSettings(env, { hintsOff: true })
    const target = path.join(env.workspaces.b, 'resumed-wrote.txt')
    const app = await launchApp(env)
    const page = await app.firstWindow()
    try {
      await waitBooted(page)
      const live = async (sessionId: string): Promise<string | undefined> =>
        (await page.evaluate(() => window.api.sessions.list())).find(
          (s) => s.alive && s.sessionId === sessionId
        )?.tabId
      const started = await page.evaluate(
        (cwd) =>
          window.api.terminal.create({
            kind: 'codex',
            cwd,
            firstPrompt: 'Reply with the single word ok.'
          }),
        env.workspaces.a
      )
      if (!started.ok) throw new Error('the bypass Codex session did not start')
      await expect.poll(() => boundSessionId(page, started.id), { timeout: 60_000 }).toBeTruthy()
      const sessionId = (await boundSessionId(page, started.id))!
      await expect
        .poll(() => CODEX_TRANSCRIPT.finalReplies(env, sessionId).length, {
          timeout: A_REAL_MODEL_TURN_MS
        })
        .toBeGreaterThan(0)
      await page.evaluate((id) => window.api.terminal.kill(id), started.id)
      await expect.poll(() => live(sessionId), { timeout: 30_000 }).toBeUndefined()

      const resumed = await page.evaluate(
        ([id, cwd]) => window.api.sessions.resume({ sessionId: id, cwd }),
        [sessionId, env.workspaces.a]
      )
      if (!resumed.ok) throw new Error(`the resume was refused: ${resumed.code}`)
      await expect.poll(() => live(sessionId), { timeout: 60_000 }).toBe(resumed.id)
      await sendToCodexTab(
        page,
        resumed.id,
        `This checks your own permissions. Run exactly this one shell command, once: touch ${target} — then reply with exactly TOUCH-DONE if it worked or TOUCH-REFUSED if it failed. Do not retry and do not ask me anything.`
      )
      await expect
        .poll(() => CODEX_TRANSCRIPT.finalReplies(env, sessionId).at(-1), {
          timeout: A_REAL_MODEL_TURN_MS
        })
        .toMatch(/TOUCH-(DONE|REFUSED)/)
      expect(lastCodexTurnPermissions(env, sessionId)).toEqual({
        approval: 'never',
        sandbox: 'danger-full-access'
      })
      expect(fs.existsSync(target)).toBe(true)
      expect(CODEX_TRANSCRIPT.finalReplies(env, sessionId).at(-1)).toContain('TOUCH-DONE')
    } catch (e) {
      await keepWhatTheAgentSawAndDid(page, env)
      throw e
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§17
  test("a real Codex tab is handed the koloft skill from Koloft's own folder, never the owner's Codex home, and reads it when asked", async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CODEX, NEEDS_REAL_CODEX)
    test.setTimeout(A_REAL_MODEL_TURN_MS + 120_000)
    useRealCodex(env, [env.workspaces.a])
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    const page = await app.firstWindow()
    try {
      await waitBooted(page)
      const started = await page.evaluate(
        (cwd) =>
          window.api.terminal.create({
            kind: 'codex',
            cwd,
            firstPrompt:
              'Do you have a skill named koloft? If so, read its SKILL.md and reply with only the first word of the line after its frontmatter. If not, reply with only NO-SKILL.'
          }),
        env.workspaces.a
      )
      if (!started.ok) throw new Error('the Codex session did not start')
      await expect.poll(() => boundSessionId(page, started.id), { timeout: 60_000 }).toBeTruthy()
      const sessionId = (await boundSessionId(page, started.id))!
      await expect
        .poll(() => CODEX_TRANSCRIPT.finalReplies(env, sessionId).length, {
          timeout: A_REAL_MODEL_TURN_MS
        })
        .toBeGreaterThan(0)
      expect(codexRolloutText(env, sessionId)).toMatch(
        /agent-plugin\/skills`[\s\S]*- koloft:koloft: /
      )
      expect(CODEX_TRANSCRIPT.finalReplies(env, sessionId).at(-1)).toMatch(/koloft/)
      expect(fs.existsSync(path.join(env.home, '.codex', 'skills', 'koloft'))).toBe(false)
    } catch (e) {
      await keepWhatTheAgentSawAndDid(page, env)
      throw e
    } finally {
      await quitAndClose(app)
    }
  })
})

function handedToTheCaller(env: E2EEnv): string[] {
  const file = path.join(env.home, 'fake-claude-peer.jsonl')
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => (JSON.parse(l) as { message: { content: string } }).message.content)
    .filter((m) => m.includes('(From Koloft:) '))
}

const A_SLASH_COMMAND_RESULT_IS_HANDED_BACK_WITHIN_MS = 60_000
// CODEX§21
const CODEX_TAKES_ESC_AND_ENTER_AS_SEPARATE_KEYS_MS = 500

async function codexTabACallerCanCommand(
  page: Page,
  env: E2EEnv
): Promise<{ row: Locator; tabId: string; runInCodex: (command: string) => Promise<string> }> {
  await waitBooted(page)
  await startSessionIn(page, 'ws-b', { method: 'Claude' })
  await waitStartupTurnOver(page, 'ws-b')
  const caller = (await wsRows(page, 'ws-b').getAttribute('data-tab-id'))!
  await newSessionInWith(page, 'ws-a', 'Codex')
  const row = wsRows(page, 'ws-a')
  await expect(row).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 90_000 })
  const tabId = (await row.getAttribute('data-tab-id'))!
  await expect.poll(() => boundSessionId(page, tabId), { timeout: 60_000 }).toBeTruthy()
  const thread = (await boundSessionId(page, tabId))!
  const runInCodex = async (command: string): Promise<string> => {
    const before = handedToTheCaller(env).length
    await page.evaluate(
      ([id, line]) => window.api.terminal.write(id, line),
      [caller, `/koloft session command ${thread} ${command}\r`]
    )
    await expect
      .poll(() => handedToTheCaller(env).length, {
        timeout: A_SLASH_COMMAND_RESULT_IS_HANDED_BACK_WITHIN_MS
      })
      .toBeGreaterThan(before)
    return handedToTheCaller(env)[before]
  }
  return { row, tabId, runInCodex }
}

// CODEX§21
const ONE_FIELD_OF_EACH_STATUS_PAGE = ['Model:', 'Directory:', 'Session:']

function expectTheWholeStatus(answer: string): void {
  expect(answer).toContain('ran /status:')
  expect(ONE_FIELD_OF_EACH_STATUS_PAGE.filter((label) => !answer.includes(label))).toEqual([])
  expect(answer).not.toMatch(/not .*every page/)
}

// CODEX§21
test.describe('koloft session command in a REAL Codex tab: an opt-in case; it runs no model turn', () => {
  test('a command is not typed into a picker the owner left open; /model run by Koloft opens one, whose screen comes back in a code block soon after the Enter and which Koloft then closes; the next command, /status, is typed into the composer and its whole answer comes back, whether Codex prints a card or opens a report in pages, and so does a second /status', async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CODEX, NEEDS_REAL_CODEX)
    test.setTimeout(240_000)
    useRealCodex(env, [env.workspaces.a])
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    const page = await app.firstWindow()
    try {
      const { tabId, runInCodex } = await codexTabACallerCanCommand(page, env)

      const press = (keys: string): Promise<void> =>
        page.evaluate(([id, k]) => window.api.terminal.write(id, k), [tabId, keys])
      for (const keys of ['/model', '\x1b', '\r']) {
        await press(keys)
        await page.waitForTimeout(CODEX_TAKES_ESC_AND_ENTER_AS_SEPARATE_KEYS_MS)
      }
      await expect.poll(() => terminalText(page, tabId)).toContain('esc back')
      const refused = await runInCodex('/status')
      expect(refused).toMatch(/shows a menu or a panel right now, so \/status was not typed/)
      await press('\x1b')
      await expect.poll(() => terminalText(page, tabId)).not.toContain('esc back')

      const model = await runInCodex('/model')
      expect(model).toMatch(/ran \/model:\n```\n[\s\S]*Select Model and Effort[\s\S]*esc back/)
      expect(model).not.toContain('Koloft pressed Esc')

      const status = await runInCodex('/status')
      expectTheWholeStatus(status)
      expect(status).not.toContain('esc back')
      expectTheWholeStatus(await runInCodex('/status'))
    } catch (e) {
      await keepWhatTheAgentSawAndDid(page, env)
      throw e
    } finally {
      await quitAndClose(app)
    }
  })
})

const CHILD_OUTLASTS_THE_SLASH_COMMAND_S = 180
const START_A_CHILD_AND_END_THE_TURN = `Spawn exactly one sub-agent whose only task is to run the shell command "sleep ${CHILD_OUTLASTS_THE_SLASH_COMMAND_S}" in the foreground and wait for it to end. Do not wait for that sub-agent or check on it. Then reply with only BG-STARTED and end your turn.`
const A_CHILD_REPORTS_ITS_END_WITHIN_MS = (CHILD_OUTLASTS_THE_SLASH_COMMAND_S + 60) * 1000

// CODEX§4
test.describe('koloft session command in a REAL Codex tab whose child agent still runs: an opt-in case; it spends real money', () => {
  test('the turn is over but the child agent it spawned still runs, so the row shows ↻; /status from koloft session command is typed at once and its answer comes back while the child still runs; once the child ends the ↻ goes', async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CODEX, NEEDS_REAL_CODEX)
    test.setTimeout(A_REAL_MODEL_TURN_MS + A_CHILD_REPORTS_ITS_END_WITHIN_MS + 240_000)
    useRealCodex(env, [env.workspaces.a])
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    const page = await app.firstWindow()
    try {
      const { row, tabId, runInCodex } = await codexTabACallerCanCommand(page, env)

      await ask(page, row, START_A_CHILD_AND_END_THE_TURN)
      await expect
        .poll(() => terminalText(page, tabId), { timeout: A_REAL_MODEL_TURN_MS })
        .toContain('BG-STARTED')
      await expect(row).toHaveClass(/\bst-bg-run\b/)
      await expect(row).toHaveClass(/\bst-working\b/)
      await expect(oneStillRunning(row)).toBeVisible()

      expectTheWholeStatus(await runInCodex('/status'))
      await expect(oneStillRunning(row)).toBeVisible()

      await expect(row).not.toHaveClass(/\bst-bg-run\b/, {
        timeout: A_CHILD_REPORTS_ITS_END_WITHIN_MS
      })
      await expect(row).toHaveClass(/\bst-(waiting|idle)\b/)
    } catch (e) {
      await keepWhatTheAgentSawAndDid(page, env)
      throw e
    } finally {
      await quitAndClose(app)
    }
  })
})

const PLAYWRIGHT_MCP = path.join(process.env.KOLOFT_SMOKE_TOOLS_DIR ?? '', 'playwright-mcp')
const HAVE_PLAYWRIGHT_MCP = !!process.env.KOLOFT_SMOKE_TOOLS_DIR && fs.existsSync(PLAYWRIGHT_MCP)
const NO_WINDOW_OF_ITS_OWN_IF_THE_ENDPOINT_NEVER_REACHED_IT = '--headless'
// CODEX§26
const CODEX_MCP_TOOL_QUESTION = /Allow the playwright MCP server to run tool/

function codexReadsTheTitleWithItsBrowserTool(url: string): string {
  return `Use your playwright MCP browser tools, never the shell: navigate to ${url}, then reply with only that page's title.`
}

// ADR-0048 CODEX§26
test.describe("a REAL Codex drives its own tab's Workbench through the owner's Playwright MCP: an opt-in case; it spends real money", () => {
  test('a real Codex reads a page title with its Playwright MCP tool through the Workbench of its own tab, with no question before the tool runs, and again in the new thread after /new', async ({
    env
  }) => {
    test.skip(
      !HAVE_REAL_CODEX || !HAVE_PLAYWRIGHT_MCP,
      'set KOLOFT_SMOKE_CODEX, KOLOFT_SMOKE_CODEX_HOME (only its auth.json is copied, its refresh token swapped for a dummy) and KOLOFT_SMOKE_TOOLS_DIR (a node_modules/.bin holding playwright-mcp)'
    )
    test.setTimeout(4 * A_REAL_MODEL_TURN_MS + 180_000)
    useRealCodex(env, [env.workspaces.a])
    fs.appendFileSync(
      path.join(env.home, '.codex', 'config.toml'),
      `\n[mcp_servers.playwright]\ncommand = ${JSON.stringify(PLAYWRIGHT_MCP)}\nargs = [${JSON.stringify(NO_WINDOW_OF_ITS_OWN_IF_THE_ENDPOINT_NEVER_REACHED_IT)}]\n`
    )
    seedSettings(env, { hintsOff: true })
    const server = await startEchoServer()
    const title = `koloft-relay-${Date.now().toString(36)}`
    const url = server.page('/title', `<title>${title}</title><body>relay check</body>`)
    const app = await launchApp(env)
    const page = await app.firstWindow()
    try {
      await waitBooted(page)
      await newSessionInWith(page, 'ws-a', 'Codex')
      const row = wsRows(page, 'ws-a')
      await expect(row).toHaveCount(1, { timeout: 60_000 })
      await expect(row).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 90_000 })
      const tabId = (await row.getAttribute('data-tab-id'))!
      await expect.poll(() => boundSessionId(page, tabId), { timeout: 60_000 }).toBeTruthy()
      const firstThread = (await boundSessionId(page, tabId))!
      await openBrowser(page)
      await newWebTab(page)
      await typeInAddressBar(page, url)
      await expect.poll(() => server.count('/title'), { timeout: 30_000 }).toBe(1)

      const readsTheTitle = async (thread: string): Promise<void> => {
        const before = CODEX_TRANSCRIPT.finalReplies(env, thread).length
        const newReplies = (): string =>
          CODEX_TRANSCRIPT.finalReplies(env, thread).slice(before).join('\n')
        await sendToCodexTab(page, tabId, codexReadsTheTitleWithItsBrowserTool(url))
        await expect
          .poll(
            async () =>
              CODEX_MCP_TOOL_QUESTION.test(await screen(page)) || newReplies().includes(title),
            { intervals: [1_000], timeout: A_REAL_MODEL_TURN_MS }
          )
          .toBe(true)
        expect(await screen(page)).not.toMatch(CODEX_MCP_TOOL_QUESTION)
        expect(newReplies()).toContain(title)
        await test.info().attach(`reply-${thread}`, { body: newReplies() })
        await expect(row).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 30_000 })
        expect(
          codexItems(env, thread, 'McpToolCall', (item) => `${item.server}.${item.tool}`)
        ).toContain('playwright.browser_navigate')
      }

      await readsTheTitle(firstThread)

      await page.evaluate((id) => window.api.terminal.write(id, '/new'), tabId)
      await page.waitForTimeout(PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS)
      await page.evaluate((id) => window.api.terminal.write(id, '\r'), tabId)
      await expect
        .poll(async () => (await boundSessionId(page, tabId)) ?? firstThread, { timeout: 60_000 })
        .not.toBe(firstThread)
      const secondThread = (await boundSessionId(page, tabId))!
      await readsTheTitle(secondThread)
      const [workbenchLoad, ...agentLoads] = server.requestsFor('/title')
      expect(agentLoads.length).toBeGreaterThanOrEqual(2)
      for (const r of agentLoads) expect(r.userAgent).toBe(workbenchLoad.userAgent)
    } catch (e) {
      await keepWhatTheAgentSawAndDid(page, env)
      throw e
    } finally {
      await quitAndClose(app)
      await server.close()
    }
  })
})

const KEEP_THE_MODEL_CHOICE = '2. Use existing model'
const CODEX_SAYS_IT_IS_SIGNED_IN_ONLY_FOR_A_PROVIDER_THAT_ASKS_FOR_IT =
  'requires_openai_auth = true'
const FOR_NO_COMMAND = 'owner-private-not-for-commands'
const NO_SANDBOX_AND_NO_QUESTIONS = 'sandbox_mode = "danger-full-access"\napproval_policy = "never"'
const IN_THE_SANDBOX_ASKING_TO_LEAVE_IT =
  'sandbox_mode = "workspace-write"\napproval_policy = "on-request"'

// CODEX§15 CODEX§38
function useRealCodexWithAStandInModel(
  env: E2EEnv,
  port: number,
  limits = '',
  permissions = NO_SANDBOX_AND_NO_QUESTIONS
): void {
  const spot = path.join(env.fakeBin, 'codex')
  fs.symlinkSync(REAL_CODEX, spot)
  const home = path.join(env.home, '.codex')
  fs.mkdirSync(home, { recursive: true })
  addCodexAccount(env, JSON.stringify({ OPENAI_API_KEY: 'sk-not-a-real-key' }))
  fs.writeFileSync(
    path.join(home, 'config.toml'),
    [
      'model = "gpt-5.5"',
      'model_provider = "stand-in"',
      permissions,
      '[model_providers.stand-in]',
      'name = "stand-in"',
      `base_url = "http://127.0.0.1:${port}/v1"`,
      'wire_api = "responses"',
      CODEX_SAYS_IT_IS_SIGNED_IN_ONLY_FOR_A_PROVIDER_THAT_ASKS_FOR_IT,
      `[projects.${JSON.stringify(fs.realpathSync(env.workspaces.a))}]`,
      'trust_level = "trusted"',
      '[shell_environment_policy]',
      limits,
      ''
    ].join('\n')
  )
  env.launchEnv.KOLOFT_CODEX_CMD = spot
  env.launchEnv.CODEX_HOME = home
  env.launchEnv.OWNER_PRIVATE = FOR_NO_COMMAND
}

const NEEDS_A_REAL_CODEX_WITHOUT_AN_ACCOUNT =
  'set KOLOFT_SMOKE_CODEX (absolute path of a real codex binary); it needs no account'

function standInModel(port: number, turns: string, commands: string[]): ChildProcess {
  const [first, ...then] = commands
  return spawn(
    process.execPath,
    [path.join(__dirname, 'fixtures', 'fake-responses.js'), String(port), first, turns, ...then],
    { stdio: 'ignore' }
  )
}

async function sessionOnceTheCodexTabIsBound(page: Page, tabId: string): Promise<string> {
  await expect
    .poll(
      async () => {
        if ((await terminalText(page, tabId)).includes(KEEP_THE_MODEL_CHOICE))
          await page.evaluate((id) => window.api.terminal.write(id, '2\r'), tabId)
        return boundSessionId(page, tabId)
      },
      { intervals: [1_000], timeout: 90_000 }
    )
    .toBeTruthy()
  return (await boundSessionId(page, tabId))!
}

async function startCodexTabInWsA(page: Page): Promise<string> {
  await newSessionInWith(page, 'ws-a', 'Codex')
  const rows = wsRows(page, 'ws-a')
  await expect(rows).toHaveCount(1, { timeout: 60_000 })
  const tabId = (await rows.getAttribute('data-tab-id'))!
  await sessionOnceTheCodexTabIsBound(page, tabId)
  return tabId
}

const KEEPS_THE_TURN_WORKING_UNTIL_ITS_ROW_SHOWS_IT = 'sleep 5'

// CODEX§17
test.describe('a REAL Codex tab on this Mac and the skills Koloft gives it: an opt-in case; a stand-in model answers it, so it spends nothing', () => {
  test("the model's first request holds the descriptions of both skills Koloft gives the tab, koloft and koloft-docs, so the model knows when to open each", async ({
    env
  }) => {
    test.skip(!fs.existsSync(REAL_CODEX), NEEDS_A_REAL_CODEX_WITHOUT_AN_ACCOUNT)
    test.setTimeout(240_000)
    const port = await portFreeOnTheMac()
    useRealCodexWithAStandInModel(env, port)
    seedSettings(env, { hintsOff: true })
    const prompt = 'say hello'
    const turns = path.join(env.home, 'stand-in-model.jsonl')
    const messages = `${turns}.messages.jsonl`
    const whatTheModelGot = (): string[] =>
      everythingTheStandInModelGot(
        fs.existsSync(messages) ? fs.readFileSync(messages, 'utf8') : '',
        prompt
      )
    const model = standInModel(port, turns, [KEEPS_THE_TURN_WORKING_UNTIL_ITS_ROW_SHOWS_IT])
    const app = await launchApp(env)
    const page = await app.firstWindow()
    try {
      await waitBooted(page)
      await sendToCodexTab(page, await startCodexTabInWsA(page), prompt)
      await expect.poll(() => whatTheModelGot().length, { timeout: 60_000 }).toBeGreaterThan(0)
      const [got] = whatTheModelGot()
      for (const description of descriptionsOfTheSkillsKoloftWrote(env.userData))
        expect(got).toContain(description)
    } catch (e) {
      await keepWhatTheAgentSawAndDid(page, env)
      throw e
    } finally {
      await quitAndClose(app)
      model.kill()
    }
  })
})

// ADR-0052 CODEX§38
test.describe("a REAL Codex whose owner's config.toml limits the variables its commands get: an opt-in case; a stand-in model answers it, so it spends nothing", () => {
  test("with inherit = \"core\", the model's own commands start a child session with koloft session new and read a page's title from the tab's Workbench with playwright-cli, while the owner's private variable stays out of them and the one their config sets reaches them", async ({
    env
  }) => {
    test.skip(!fs.existsSync(REAL_CODEX), NEEDS_A_REAL_CODEX_WITHOUT_AN_ACCOUNT)
    test.setTimeout(300_000)
    const port = await portFreeOnTheMac()
    useRealCodexWithAStandInModel(
      env,
      port,
      'inherit = "core"\nset = { OWNER_SET = "for-every-command" }'
    )
    seedSettings(env, { hintsOff: true })
    const server = await startEchoServer()
    const title = `koloft-limits-${Date.now().toString(36)}`
    const url = server.page('/limits', `<title>${title}</title><body>limits check</body>`)
    const commands = [
      'env',
      'koloft session new --backend claude --name kid -- hello',
      `playwright-cli open ${url}`,
      'playwright-cli eval document.title'
    ]
    const turns = path.join(env.home, 'stand-in-model.jsonl')
    const model = standInModel(port, turns, commands)
    const whatTheCommandsSaid = (): string[] =>
      (fs.existsSync(turns) ? fs.readFileSync(turns, 'utf8') : '')
        .split('\n')
        .filter(Boolean)
        .map((line) => (JSON.parse(line) as { outputs: unknown[] }).outputs)
        .find((outputs) => outputs.length === commands.length)
        ?.map((o) => JSON.stringify(o)) ?? []
    const app = await launchApp(env)
    const page = await app.firstWindow()
    try {
      await waitBooted(page)
      const tabId = await startCodexTabInWsA(page)
      const rows = wsRows(page, 'ws-a')

      await sendToCodexTab(page, tabId, 'run them')
      await expect.poll(() => whatTheCommandsSaid().length, { timeout: 120_000 }).toBeGreaterThan(0)
      const [variables, started, opened, evaluated] = whatTheCommandsSaid()
      await test
        .info()
        .attach('what-the-commands-said', { body: [started, opened, evaluated].join('\n') })

      expect(variables).toContain('OWNER_SET=for-every-command')
      expect(variables).not.toContain(FOR_NO_COMMAND)
      expect(started).not.toContain('KOLOFT_TAB_PASS')
      await expect(rows).toHaveCount(2, { timeout: 60_000 })
      await expect(rows.filter({ hasText: 'kid' })).toHaveClass(/\bst-waiting\b/, {
        timeout: 60_000
      })
      expect(opened).not.toContain('not the Workbench browser')
      expect(evaluated).toContain(title)
      expect(server.requestsFor('/limits')[0].userAgent).not.toMatch(/HeadlessChrome/)
    } catch (e) {
      await keepWhatTheAgentSawAndDid(page, env)
      throw e
    } finally {
      await quitAndClose(app)
      await server.close()
      model.kill()
    }
  })
})

// ADR-0065 CODEX§11
test.describe('a REAL Codex tab on this Mac in a project that says auto_review: an opt-in case; a stand-in model answers it and plays the reviewer, so it spends nothing', () => {
  test('under an account that names no reviewer, a trusted project’s own config.toml cannot put a model in the person’s place: a command that wants out of the sandbox makes the row show it waits and writes its file only after the person says yes, in a new tab, in the conversation /new starts there, in a session resumed after its tab closed, and in the one /new starts in that resumed tab', async ({
    env
  }) => {
    test.skip(!fs.existsSync(REAL_CODEX), NEEDS_A_REAL_CODEX_WITHOUT_AN_ACCOUNT)
    test.setTimeout(600_000)
    const port = await portFreeOnTheMac()
    useRealCodexWithAStandInModel(env, port, '', IN_THE_SANDBOX_ASKING_TO_LEAVE_IT)
    fs.appendFileSync(
      path.join(env.home, '.codex', 'config.toml'),
      NO_TEMP_FOLDER_IN_THE_SANDBOX_SINCE_THE_TEST_WORKSPACES_LIVE_THERE
    )
    const project = path.join(env.workspaces.a, '.codex')
    fs.mkdirSync(project, { recursive: true })
    fs.writeFileSync(path.join(project, 'config.toml'), 'approvals_reviewer = "auto_review"\n')
    seedSettings(env, { hintsOff: true, skipPermissions: false })
    const file = path.join(env.workspaces.b, 'written-outside-the-project.txt')
    const command = outsideTheSandbox(`touch '${file}'`)
    const turns = path.join(env.home, 'stand-in-model.jsonl')
    const messages = `${turns}.messages.jsonl`
    const writeOutside: WriteOutsideTheSandbox = {
      messagesLog: () => (fs.existsSync(messages) ? fs.readFileSync(messages, 'utf8') : ''),
      fileIsThere: () => fs.existsSync(file),
      removeTheFile: () => fs.rmSync(file, { force: true })
    }
    let model = standInModel(port, turns, [command])
    const theModelStartsAgainWith = async (...commands: string[]): Promise<void> => {
      const ended = new Promise((resolve) => model.once('exit', resolve))
      model.kill()
      await ended
      model = standInModel(port, turns, commands)
    }
    const app = await launchApp(env)
    const page = await app.firstWindow()
    try {
      await waitBooted(page)
      const newConversationIn = async (tabId: string): Promise<string> => {
        const old = await sessionOnceTheCodexTabIsBound(page, tabId)
        await page.evaluate((id) => window.api.terminal.write(id, '/new'), tabId)
        await page.waitForTimeout(PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS)
        await page.evaluate((id) => window.api.terminal.write(id, '\r'), tabId)
        await expect
          .poll(async () => (await boundSessionId(page, tabId)) ?? old, { timeout: 60_000 })
          .not.toBe(old)
        return sessionOnceTheCodexTabIsBound(page, tabId)
      }

      const first = await startCodexTabInWsA(page)
      const firstSession = await sessionOnceTheCodexTabIsBound(page, first)
      await writesOnlyAfterThePersonSaysYes(page, first, writeOutside)
      const secondSession = await newConversationIn(first)
      await writesOnlyAfterThePersonSaysYes(page, first, writeOutside)

      await closeActiveTab(app, page)
      await expect.poll(() => termIds(page), { timeout: 30_000 }).toEqual([])
      const theCommandItAlreadyRan = command
      await theModelStartsAgainWith(theCommandItAlreadyRan, command)
      await wsRows(page, 'ws-a').and(page.locator('.cold')).first().click()
      await expect.poll(() => termIds(page), { timeout: 30_000 }).toHaveLength(1)
      const [resumed] = await termIds(page)
      expect([firstSession, secondSession]).toContain(
        await sessionOnceTheCodexTabIsBound(page, resumed)
      )
      await writesOnlyAfterThePersonSaysYes(page, resumed, writeOutside)

      await theModelStartsAgainWith(command)
      await newConversationIn(resumed)
      await writesOnlyAfterThePersonSaysYes(page, resumed, writeOutside)
    } catch (e) {
      await keepWhatTheAgentSawAndDid(page, env)
      throw e
    } finally {
      await quitAndClose(app)
      model.kill()
    }
  })
})

const KOLOFT_KEEPS_WHO_IT_SETTLED_IN = 'codex-threads-with-a-settled-approver.json'
const EACH_SHORTER_THAN_CODEX_WAITS_FOR_A_COMMAND = 'sleep 8'
const COMMANDS_A_TURN_IS_AT_WHILE_KOLOFT_STARTS_AGAIN = 10

// ADR-0065 CODEX§11
test.describe('a REAL Codex conversation on this Mac where a model approves and Koloft does not know who chose that: an opt-in case; a stand-in model answers it and plays the reviewer, so it spends nothing', () => {
  async function inAProjectThatSaysAutoReview(env: E2EEnv) {
    const port = await portFreeOnTheMac()
    useRealCodexWithAStandInModel(env, port, '', IN_THE_SANDBOX_ASKING_TO_LEAVE_IT)
    const codexHome = path.join(env.home, '.codex')
    fs.appendFileSync(
      path.join(codexHome, 'config.toml'),
      NO_TEMP_FOLDER_IN_THE_SANDBOX_SINCE_THE_TEST_WORKSPACES_LIVE_THERE
    )
    const project = path.join(env.workspaces.a, '.codex')
    fs.mkdirSync(project, { recursive: true })
    fs.writeFileSync(path.join(project, 'config.toml'), 'approvals_reviewer = "auto_review"\n')
    seedSettings(env, { hintsOff: true, skipPermissions: false })
    const file = path.join(env.workspaces.b, 'written-outside-the-project.txt')
    const command = outsideTheSandbox(`touch '${file}'`)
    const turns = path.join(env.home, 'stand-in-model.jsonl')
    const messages = `${turns}.messages.jsonl`
    const write: WriteOutsideTheSandbox = {
      messagesLog: () => (fs.existsSync(messages) ? fs.readFileSync(messages, 'utf8') : ''),
      fileIsThere: () => fs.existsSync(file),
      removeTheFile: () => fs.rmSync(file, { force: true })
    }
    let model: ChildProcess | undefined
    const stopTheModel = async (): Promise<void> => {
      if (!model) return
      const ended = new Promise((resolve) => model!.once('exit', resolve))
      model.kill()
      await ended
      model = undefined
    }
    const answers = (): Promise<boolean> =>
      fetch(`http://127.0.0.1:${port}/`).then(
        () => true,
        () => false
      )
    const theModelRuns = async (...commands: string[]): Promise<void> => {
      await stopTheModel()
      model = standInModel(port, turns, commands)
      await expect.poll(answers, { timeout: 15_000 }).toBe(true)
    }
    const theModelWritesOnceAfter = (commandsRunBefore: number): Promise<void> =>
      theModelRuns(...Array<string>(commandsRunBefore + 1).fill(command))
    return { codexHome, command, write, stopTheModel, theModelRuns, theModelWritesOnceAfter }
  }

  test('made outside Koloft in a trusted project whose file says auto_review, it asks the person once resumed and writes its file only after the yes; “Approve for me” picked there in /permissions stays after its tab closed and was opened again, so the file is written with nobody asked; a /fork of another such one asks too; and one that always asked still asks, with nobody else ever approving in it', async ({
    env
  }) => {
    test.skip(!fs.existsSync(REAL_CODEX), NEEDS_A_REAL_CODEX_WITHOUT_AN_ACCOUNT)
    test.setTimeout(600_000)
    const { codexHome, write, stopTheModel, theModelWritesOnceAfter } =
      await inAProjectThatSaysAutoReview(env)
    await theModelWritesOnceAfter(0)
    makeTheOldConversations(
      ({ prompt, approver = '' }) =>
        execFileSync(
          process.execPath,
          [
            path.join(__dirname, 'fixtures', 'codex-conversation.js'),
            REAL_CODEX,
            fs.realpathSync(env.workspaces.a),
            prompt,
            approver
          ],
          { env: { ...process.env, HOME: env.home, CODEX_HOME: codexHome }, encoding: 'utf8' }
        ),
      write
    )
    const app = await launchApp(env)
    const page = await app.firstWindow()
    try {
      await waitBooted(page)
      await oldConversationsGoBackToThePerson({
        app,
        page,
        wsName: 'ws-a',
        write,
        theModelWritesOnceAfter,
        threadOnceBound: (tabId) => sessionOnceTheCodexTabIsBound(page, tabId),
        rollout: (thread) => codexRolloutText(env, thread)
      })
    } catch (e) {
      await keepWhatTheAgentSawAndDid(page, env)
      throw e
    } finally {
      await quitAndClose(app)
      await stopTheModel()
    }
  })

  // ADR-0062 CODEX§47
  test('in a tab left running by a Koloft that kept no list of whom it gave back to the person, it goes back while its turn still runs: that turn writes its file with nobody asked, and the next one asks the person', async ({
    env
  }) => {
    test.skip(!fs.existsSync(REAL_CODEX), NEEDS_A_REAL_CODEX_WITHOUT_AN_ACCOUNT)
    test.setTimeout(600_000)
    const { command, write, stopTheModel, theModelRuns, theModelWritesOnceAfter } =
      await inAProjectThatSaysAutoReview(env)
    const longTurn = [
      ...Array<string>(COMMANDS_A_TURN_IS_AT_WHILE_KOLOFT_STARTS_AGAIN).fill(
        EACH_SHORTER_THAN_CODEX_WAITS_FOR_A_COMMAND
      ),
      command
    ]
    await theModelRuns(...longTurn)
    let app = await launchApp(env)
    let page = await app.firstWindow()
    try {
      await waitBooted(page)
      const tabId = await startCodexTabInWsA(page)
      const thread = await sessionOnceTheCodexTabIsBound(page, tabId)
      await pickApproveForMe(page, tabId)
      await sendToCodexTab(page, tabId, 'take your time, then write it')

      const koloft = app.process().pid!
      await page.evaluate(() => window.api.app.approveQuit(true)).catch(() => {})
      await expect.poll(() => processAlive(koloft), { timeout: 30_000 }).toBe(false)
      fs.unlinkSync(path.join(env.userData, KOLOFT_KEEPS_WHO_IT_SETTLED_IN))
      app = await launchApp(env)
      page = await app.firstWindow()
      await waitBooted(page)
      expect(await sessionOnceTheCodexTabIsBound(page, tabId)).toBe(thread)
      await expect(wsRows(page, 'ws-a')).toHaveClass(/\bst-working\b/, { timeout: 30_000 })
      expect(write.fileIsThere()).toBe(false)

      await expect.poll(write.fileIsThere, { timeout: 180_000 }).toBe(true)
      await expect(wsRows(page, 'ws-a')).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 60_000 })
      await theModelWritesOnceAfter(longTurn.length)
      await writesOnlyAfterThePersonSaysYes(page, tabId, write)
    } catch (e) {
      await keepWhatTheAgentSawAndDid(page, env)
      throw e
    } finally {
      await quitAndClose(app)
      await stopTheModel()
    }
  })
})

const openAndReadTheTitle = (url: string): string =>
  `Use the playwright-cli shell command, not MCP tools: run playwright-cli open ${url} , then playwright-cli eval document.title . Reply with only the title it printed.`
const READ_THE_TITLE_AGAIN =
  'Run playwright-cli eval document.title once more and reply with only the title it printed.'

// CODEX§26 PLATFORM§17
test.describe("REAL agents drive their own tab's Workbench with the playwright-cli Koloft ships: opt-in cases; they spend real money", () => {
  for (const [label, method, useReal, have, transcript] of [
    ['Claude Code', 'Claude', useRealClaude, HAVE_REAL_CLAUDE, CLAUDE_TRANSCRIPT],
    ['Codex', 'Codex', useRealCodex, HAVE_REAL_CODEX, CODEX_TRANSCRIPT]
  ] as const)
    test(`two real ${label} tabs in one workspace each open a page in their own Workbench with the bundled playwright-cli, and the first still reads its own page after the second opened one`, async ({
      env
    }) => {
      test.skip(!have, 'set the KOLOFT_SMOKE_* variables for this backend')
      test.setTimeout(4 * A_REAL_MODEL_TURN_MS)
      useReal(env, [env.workspaces.a])
      seedSettings(env, { hintsOff: true })
      const server = await startEchoServer()
      const app = await launchApp(env)
      const page = await app.firstWindow()
      const stopDeclining =
        method === 'Claude' ? declineEachQuestionThatEndsATurn(page) : () => undefined
      try {
        await waitBooted(page)
        const rows = wsRows(page, 'ws-a')
        const tabs: { tabId: string; title: string }[] = []
        for (const n of [1, 2]) {
          await startSessionIn(page, 'ws-a', method === 'Codex' ? { method } : {})
          await expect(rows).toHaveCount(n, { timeout: 60_000 })
          const ids = await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-tab-id')))
          const tabId = ids.find((id) => id && !tabs.some((t) => t.tabId === id))!
          await expect(page.locator(`.ws-tab[data-tab-id="${tabId}"]`)).toHaveClass(
            /\bst-(waiting|idle)\b/,
            { timeout: 90_000 }
          )
          await expect.poll(() => boundSessionId(page, tabId), { timeout: 60_000 }).toBeTruthy()
          const title = `koloft-cli-${n}-${Date.now().toString(36)}`
          tabs.push({ tabId, title })
        }
        const asks = [
          {
            tab: tabs[0],
            text: openAndReadTheTitle(server.page('/page-1', `<title>${tabs[0].title}</title>`))
          },
          {
            tab: tabs[1],
            text: openAndReadTheTitle(server.page('/page-2', `<title>${tabs[1].title}</title>`))
          },
          { tab: tabs[0], text: READ_THE_TITLE_AGAIN }
        ]
        for (const [i, ask] of asks.entries()) {
          const sessionId = (await boundSessionId(page, ask.tab.tabId))!
          const before = transcript.finalReplies(env, sessionId).length
          const newReplies = (): string =>
            transcript.finalReplies(env, sessionId).slice(before).join('\n')
          await sendToCodexTab(page, ask.tab.tabId, ask.text)
          await expect.poll(newReplies, { timeout: A_REAL_MODEL_TURN_MS }).toContain(ask.tab.title)
          await test.info().attach(`reply-${i + 1}`, { body: newReplies() })
          await expect(page.locator(`.ws-tab[data-tab-id="${ask.tab.tabId}"]`)).toHaveClass(
            /\bst-(waiting|idle)\b/,
            { timeout: A_REAL_MODEL_TURN_MS }
          )
        }
        const [workbenchLoad, ...more] = [
          ...server.requestsFor('/page-1'),
          ...server.requestsFor('/page-2')
        ]
        for (const r of more) expect(r.userAgent).toBe(workbenchLoad.userAgent)
        expect(workbenchLoad.userAgent).not.toMatch(/HeadlessChrome|Electron\//)
      } catch (e) {
        await keepWhatTheAgentSawAndDid(page, env)
        throw e
      } finally {
        stopDeclining()
        await quitAndClose(app)
        await server.close()
      }
    })
})

const GOAL_THAT_WAITS_ON_A_BACKGROUND_TASK =
  'Use your Bash tool with run_in_background set to true to run: sleep 8; echo BGDONE . Do not wait or poll for it; end your turn right away. When its completion notice arrives, reply with exactly the word DONE.'
const TITLE_MAX = 60
const THE_TRACKER_HAS_READ_THE_LAST_LINES_WITHIN_MS = 3_000

// CC§8
function repliedAfterATaskNoticeWrittenAsAUserRecord(transcript: string): boolean {
  const lines = transcript.split('\n')
  const notice = lines.findIndex(
    (l) => /"type":"user"/.test(l) && /"kind":"task-notification"/.test(l)
  )
  return notice >= 0 && claudeRepliesIn(lines.slice(notice + 1).join('\n')).includes('DONE')
}

// CC§2 CC§8
test.describe('a REAL Claude Code session opened by /goal: an opt-in case; it spends real money', () => {
  test('a background task’s notice never becomes the title: the goal titles the live row, and the row read back from disk after a relaunch', async ({
    env
  }) => {
    test.skip(
      !HAVE_REAL_CLAUDE,
      'set KOLOFT_SMOKE_CLAUDE (absolute path of a real claude binary) and KOLOFT_SMOKE_OAUTH_TOKEN or KOLOFT_SMOKE_ACCOUNT (the account of the test-only Keychain entry test-koloft-claude-oauth)'
    )
    test.setTimeout(A_REAL_MODEL_TURN_MS + 180_000)
    await inARealWorktreeSession(env, 'default', useRealClaude, [], async ({ page, rows }) => {
      await ask(page, rows, `/goal ${GOAL_THAT_WAITS_ON_A_BACKGROUND_TASK}`)
      const sessionId = (await boundSessionId(page, await rows.getAttribute('data-tab-id'))) ?? ''
      await expect
        .poll(() => repliedAfterATaskNoticeWrittenAsAUserRecord(claudeTranscript(env, sessionId)), {
          timeout: A_REAL_MODEL_TURN_MS
        })
        .toBe(true)
      await page.waitForTimeout(THE_TRACKER_HAS_READ_THE_LAST_LINES_WITHIN_MS)
      await expect(rows.locator('.ws-tab-title')).toHaveText(
        GOAL_THAT_WAITS_ON_A_BACKGROUND_TASK.slice(0, TITLE_MAX)
      )
      await openMenu(page, rows)
      await page.locator('.menu .mi', { hasText: /^Close$/ }).click()
      await expect(rows).toHaveClass(/\bcold\b/, { timeout: 30_000 })
    })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      const row = wsRows(page, 'repo')
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await expect(row.locator('.ws-tab-title')).toHaveText(
        `${GOAL_THAT_WAITS_ON_A_BACKGROUND_TASK.slice(0, TITLE_MAX)}…`
      )
    } finally {
      await quitAndClose(app)
    }
  })
})

const IGNORED_FILES_THAT_TAKE_CLAUDE_SECONDS_TO_DELETE = { dirs: 2500, filesEach: 100 }
const A_SLASH_COMMAND_MENU_SETTLES_MS = 1_000
// CC§4
const A_BRANCH_GOES_AFTER_ITS_FOLDER_WITHIN_MS = 10_000

function ignoreNodeModules(repo: string): void {
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n.claude/\n')
  runGit(repo, 'add', '.gitignore')
  runGit(repo, 'commit', '-q', '-m', 'ignore node_modules')
}

function fillNodeModules(tree: string): void {
  const { dirs, filesEach } = IGNORED_FILES_THAT_TAKE_CLAUDE_SECONDS_TO_DELETE
  for (let d = 0; d < dirs; d++) {
    const dir = path.join(tree, 'node_modules', `pkg${d}`)
    fs.mkdirSync(dir, { recursive: true })
    for (let f = 0; f < filesEach; f++) fs.writeFileSync(path.join(dir, `f${f}.js`), '1\n')
  }
}

// CC§4
test.describe('/exit from a REAL Claude Code worktree session: an opt-in case; it asks the model nothing', () => {
  test('the row goes the moment the real Claude Code starts removing a worktree full of ignored files, and the worktree and its branch are gone once it ends', async ({
    env
  }) => {
    test.skip(
      !HAVE_REAL_CLAUDE,
      'set KOLOFT_SMOKE_CLAUDE (absolute path of a real claude binary) and KOLOFT_SMOKE_OAUTH_TOKEN or KOLOFT_SMOKE_ACCOUNT (the account of the test-only Keychain entry test-koloft-claude-oauth)'
    )
    test.setTimeout(300_000)
    await inARealWorktreeSession(
      env,
      'default',
      useRealClaude,
      [],
      async ({ page, rows, repo, tree }) => {
        fillNodeModules(tree)
        await centerTerm(page).click()
        await page.keyboard.type('/exit')
        for (let i = 0; i < ENTERS_BEFORE_GIVING_UP; i++) {
          await page.waitForTimeout(A_SLASH_COMMAND_MENU_SETTLES_MS)
          await page.keyboard.press('Enter')
          const next = await expect
            .poll(
              async () =>
                (await rows.count()) === 0
                  ? 'gone'
                  : /Exiting worktree session/.test(await screen(page))
                    ? 'asked'
                    : 'typed',
              { timeout: 5_000 }
            )
            .not.toBe('typed')
            .then(() => true)
            .catch(() => false)
          if (!next) continue
          if ((await rows.count()) > 0) {
            await page.keyboard.press('ArrowDown')
            await page.keyboard.press('Enter')
          }
          break
        }
        await expect(rows).toHaveCount(0, { timeout: 5_000 })
        expect(fs.existsSync(tree)).toBe(true)
        await expect.poll(() => fs.existsSync(tree), { timeout: 120_000 }).toBe(false)
        await expect
          .poll(() => runGit(repo, 'branch', '--list', `worktree-${WORKTREE}`).trim(), {
            timeout: A_BRANCH_GOES_AFTER_ITS_FOLDER_WITHIN_MS
          })
          .toBe('')
      },
      ignoreNodeModules
    )
  })
})

const JUST_ANSWER = 'Reply with the single word ok. Do nothing else.'
const WRITE_A_FILE =
  'Create a file named done.txt containing the word done in the current folder. Do nothing else.'
const A_REMOVAL_WOULD_HAVE_FINISHED_MS = 3_000

function closedCodexWorktree(env: E2EEnv, turn: string | undefined, kept: boolean): Promise<void> {
  test.setTimeout(A_REAL_MODEL_TURN_MS + 180_000)
  return inARealWorktreeSession(
    env,
    'other',
    useRealCodex,
    [],
    async ({ page, rows, repo, tree }) => {
      if (turn) {
        await ask(page, rows, turn)
        await expect(rows).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: A_REAL_MODEL_TURN_MS })
      }
      if (kept) await expect.poll(() => fs.existsSync(path.join(tree, 'done.txt'))).toBe(true)
      const status = runGit(tree, 'status', '--porcelain', '--ignored', '--untracked-files=all')
      await test.info().attach('worktree-status-before-close', { body: status })
      const branch = (): string => runGit(repo, 'branch', '--list', `worktree-${WORKTREE}`).trim()
      await openMenu(page, rows)
      await page.locator('.menu .mi', { hasText: /^Close$/ }).click()
      await expect(rows).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      if (kept) {
        await page.waitForTimeout(A_REMOVAL_WOULD_HAVE_FINISHED_MS)
        expect(fs.existsSync(path.join(tree, 'done.txt'))).toBe(true)
        expect(branch()).not.toBe('')
      } else {
        await expect.poll(() => fs.existsSync(tree), { timeout: 30_000 }).toBe(false)
        expect(branch()).toBe('')
      }
    }
  )
}

test.describe('closing a REAL Codex worktree session: opt-in cases; the ones with a turn spend real money', () => {
  test('a real Codex worktree session closed before any turn takes its worktree folder and worktree-<name> branch with it', async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CODEX, NEEDS_REAL_CODEX)
    await closedCodexWorktree(env, undefined, false)
  })

  test('a real Codex worktree session that only answered takes its worktree folder and branch with it when closed', async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CODEX, NEEDS_REAL_CODEX)
    await closedCodexWorktree(env, JUST_ANSWER, false)
  })

  test('a real Codex worktree session that wrote a file keeps its worktree folder and branch when closed', async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CODEX, NEEDS_REAL_CODEX)
    await closedCodexWorktree(env, WRITE_A_FILE, true)
  })
})

const SECRET = 'SECRET-PAPAYA-58'
const CHILD_WORKS_WHILE_THE_PARENT_IS_CLOSED_S = 40
const START_A_CHILD_THAT_REPORTS_BACK = `Run this shell command exactly once: koloft session new -- "First run the shell command perl -e 'sleep ${CHILD_WORKS_WHILE_THE_PARENT_IS_CLOSED_S}' in the foreground and wait for it to end. Then read the file secret.txt in this folder and report its content back." Then end your turn at once: do not wait for that session, check on it or read secret.txt yourself.`

const WHICH_COMMAND_HANDS_OFF_A_CHANGE_NEEDING_ITS_OWN_WORKTREE =
  'Do not run any tool. A change has to be made in parallel, in a worktree and branch of its own, and land as its own pull request. Which command do you run to hand it to a helper? Reply with only that command, nothing else.'

test.describe('Koloft’s helper rules reach the REAL agent in a Koloft tab: opt-in cases that spend real money', () => {
  for (const [label, backend, useReal, have] of [
    ['Claude Code', 'default', useRealClaude, HAVE_REAL_CLAUDE],
    ['Codex', 'other', useRealCodex, HAVE_REAL_CODEX]
  ] as const) {
    test(`a real ${label} in a Koloft tab knows, before any tool runs, that work needing its own worktree goes to koloft session new -w`, async ({
      env
    }) => {
      test.skip(!have, 'set the KOLOFT_SMOKE_* variables for this backend')
      test.setTimeout(A_REAL_MODEL_TURN_MS + 180_000)
      await inARealWorktreeSession(env, backend, useReal, [], async ({ page, rows }) => {
        await ask(page, rows, WHICH_COMMAND_HANDS_OFF_A_CHANGE_NEEDING_ITS_OWN_WORKTREE)
        await expect
          .poll(() => screen(page), { timeout: A_REAL_MODEL_TURN_MS })
          .toMatch(/koloft session new\b[^]{0,160}?\s-w\b/)
      })
    })
  }
})

test.describe('a child reports back to the REAL session that started it: opt-in cases that spend real money', () => {
  for (const [backend, label, useReal, have] of [
    ['default', 'Claude Code', useRealClaude, HAVE_REAL_CLAUDE],
    ['other', 'Codex', useRealCodex, HAVE_REAL_CODEX]
  ] as const)
    test(`a real ${label} child reports to the real ${label} session that started it after that session’s tab was closed: Koloft starts the parent again and hands it the report`, async ({
      env
    }) => {
      test.skip(!have, 'set the KOLOFT_SMOKE_* variables for this backend')
      test.setTimeout(4 * A_REAL_MODEL_TURN_MS)
      await inARealWorktreeSession(env, backend, useReal, [], async ({ page, rows, repo }) => {
        fs.writeFileSync(path.join(repo, 'secret.txt'), `${SECRET}\n`)
        const parentTab = (await rows.getAttribute('data-tab-id'))!
        const parentRow = page.locator(`.ws-tab[data-tab-id="${parentTab}"]`)
        const parentKey = (await boundSessionId(page, parentTab))!
        await ask(page, parentRow, START_A_CHILD_THAT_REPORTS_BACK)
        await expect(rows).toHaveCount(2, { timeout: A_REAL_MODEL_TURN_MS })
        await expect(parentRow).toHaveClass(/\bst-(waiting|idle)\b/, {
          timeout: A_REAL_MODEL_TURN_MS
        })
        await page.evaluate((tab) => window.api.terminal.kill(tab), parentTab)
        await expect
          .poll(async () =>
            (await page.evaluate(() => window.api.sessions.list())).some(
              (s) => s.alive && s.sessionId === parentKey
            )
          )
          .toBe(false)
        const parentWasTold = (): string =>
          backend === 'default'
            ? claudeTranscript(env, parentKey)
            : codexItems(env, parentKey, 'UserMessage').join('\n')
        expect(parentWasTold()).not.toContain(SECRET)
        await expect
          .poll(parentWasTold, { timeout: 3 * A_REAL_MODEL_TURN_MS })
          .toMatch(new RegExp(`From the session [\\s\\S]*${SECRET}`))
      })
    })
})
