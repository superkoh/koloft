import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { execFileSync, spawn, spawnSync } from 'child_process'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { expect, launchApp, pendingAttention } from './app'
import { seedSettings, type E2EEnv } from './env'
import { assertFixtureDir } from './fixtureGuard'
import { runGit } from './gitFixture'
import { CH } from '../../../src/shared/ipcChannels'
import { BACKEND_LABEL } from '../../../src/shared/sessionBackend'
import { processAlive } from './processAlive'
export { processAlive }
import type {
  BackendAvailability,
  BackendId,
  ButlerSession,
  DiscordSettings,
  SessionWorkbenchState
} from '../../../src/shared/types'

const REPO_ROOT = path.join(__dirname, '..', '..', '..')
export const SCREEN_DIR = path.join(REPO_ROOT, 'test-results', 'p1-screens')

export async function snap(page: Page, caseId: string): Promise<string> {
  fs.mkdirSync(SCREEN_DIR, { recursive: true })
  const file = path.join(SCREEN_DIR, `${caseId}.png`)
  await page.screenshot({ path: file })
  return file
}

export function toolFolderOfTheOneTab(env: E2EEnv, backend: BackendId): string {
  if (backend === 'claude') return path.join(env.userData, 'shim')
  const root = path.join(env.userData, `${backend}-open`)
  const folders = fs.readdirSync(root)
  expect(folders).toHaveLength(1)
  return path.join(root, folders[0])
}

export interface ClaudeCall {
  pid: number
  program: string
  argv: string[]
  cwd: string
  effectiveCwd?: string
  sessionId: string
  firstPrompt?: string | null
  ts: number
  cols?: number | null
  oauthToken: string | null
  disable1mContext?: string | null
  cdpEndpoint?: string | null
  playwrightMcpEndpoint?: string | null
  playwrightCliSession?: string | null
  portOffset: string | null
  termProgram?: string | null
  forceSyncOutput?: string | null
  decstbm?: string | null
}

export function readCalls(env: E2EEnv): ClaudeCall[] {
  const conductors = path.join(env.userData, 'conductors')
  return readAllCalls(env).filter((c) => path.dirname(c.cwd) !== conductors)
}

export function handedFromKoloft(env: E2EEnv): string[] {
  const file = path.join(env.home, 'fake-claude-peer.jsonl')
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => (JSON.parse(l) as { message: { content: string } }).message.content)
    .filter((m) => m.includes('(From Koloft:) '))
}

function linesOf<T>(file: string): T[] {
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as T]
      } catch {
        return []
      }
    })
}

// ADR-0071
export function readAllCalls(env: E2EEnv): ClaudeCall[] {
  const typed = linesOf<Pick<ClaudeCall, 'pid' | 'firstPrompt'>>(
    path.join(path.dirname(env.claudeCalls), 'fake-claude-typed-first-prompts.jsonl')
  )
  return linesOf<ClaudeCall>(env.claudeCalls).map((call) => ({
    ...call,
    firstPrompt: call.firstPrompt ?? typed.find((t) => t.pid === call.pid)?.firstPrompt
  }))
}

export async function waitForCalls(
  env: E2EEnv,
  count: number,
  timeout = 40_000,
  keep: (call: ClaudeCall) => boolean = () => true
): Promise<ClaudeCall[]> {
  const calls = (): ClaudeCall[] => readCalls(env).filter(keep)
  await expect.poll(() => calls().length, { timeout }).toBeGreaterThanOrEqual(count)
  return calls()
}

export async function waitForAllCalls(
  env: E2EEnv,
  count: number,
  timeout = 40_000
): Promise<ClaudeCall[]> {
  await expect.poll(() => readAllCalls(env).length, { timeout }).toBeGreaterThanOrEqual(count)
  return readAllCalls(env)
}

export function butlerSessionOnDisk(env: E2EEnv): ButlerSession | undefined {
  return settingsOnDisk(env).butlerSession as ButlerSession | undefined
}

export function discordOnDisk(env: E2EEnv): DiscordSettings {
  return (settingsOnDisk(env).discord as DiscordSettings | undefined) ?? {}
}

export async function waitConductorStarted(env: E2EEnv, timeout: number): Promise<void> {
  const bound = (): number => butlerSessionOnDisk(env)?.sessionIds.length ?? 0
  await expect.poll(bound, { timeout }).toBeGreaterThan(0)
}

export function resumedId(call: ClaudeCall): string | undefined {
  const i = call.argv.indexOf('--resume')
  return i >= 0 ? call.argv[i + 1] : undefined
}

export function appendedPrompt({ argv }: Pick<ClaudeCall, 'argv'>): string | undefined {
  const i = argv.indexOf('--append-system-prompt')
  return i >= 0 ? argv[i + 1] : undefined
}

export function killSession(pid: number, env: E2EEnv, signal: NodeJS.Signals = 'SIGKILL'): void {
  const res = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' })
  const cmd = res.status === 0 ? res.stdout.trim() : ''
  if (!cmd) return
  // PLATFORM§3
  if (!cmd.includes(env.home)) {
    throw new Error(
      `refusing to ${signal} pid ${pid}: it is not this test's session any more ` +
        `(recycled pid). Running instead: ${cmd.slice(0, 160)}`
    )
  }
  process.kill(pid, signal)
}

export function gitInit(dir: string): void {
  assertFixtureDir('gitInit', dir)
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync(
    'git',
    [
      '-c',
      'user.email=e2e@koloft.test',
      '-c',
      'user.name=koloft-e2e',
      'commit',
      '--allow-empty',
      '-q',
      '-m',
      'init'
    ],
    { cwd: dir }
  )
}

export interface InterruptedWorktree {
  resourceId: string
  cwd: string
  baseline: string
  saved(): { resources: Record<string, { state: string }>; members: object }
}

export function seedWorktreeInterruptedBeforeAnySessionBound(
  env: E2EEnv,
  storeFile: string,
  name: string
): InterruptedWorktree {
  const ws = env.workspaces.a
  const resourceId = crypto.randomUUID()
  const cwd = path.join(ws, '.claude', 'worktrees', name)
  const baseline = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ws, encoding: 'utf8' }).trim()
  const file = path.join(env.userData, storeFile)
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      members: {},
      resources: {
        [resourceId]: {
          id: resourceId,
          originalCwd: ws,
          worktreePath: cwd,
          worktreeName: name,
          worktreeBranch: 'worktree-' + name,
          originalHeadCommit: baseline,
          state: 'creating',
          managed: true
        }
      }
    })
  )
  execFileSync(
    'git',
    [
      '-c',
      'user.email=e2e@koloft.test',
      '-c',
      'user.name=koloft-e2e',
      'commit',
      '--allow-empty',
      '-qm',
      'Advance main'
    ],
    { cwd: ws }
  )
  return { resourceId, cwd, baseline, saved: () => JSON.parse(fs.readFileSync(file, 'utf8')) }
}

export function gitCommitAll(dir: string): void {
  assertFixtureDir('gitCommitAll', dir)
  execFileSync('git', ['add', '-A'], { cwd: dir })
  execFileSync(
    'git',
    [
      '-c',
      'user.email=e2e@koloft.test',
      '-c',
      'user.name=koloft-e2e',
      'commit',
      '-q',
      '-m',
      'fixture'
    ],
    { cwd: dir }
  )
}

export const INCLUDED_ENV = 'PORT=3000\n'

// CC§3
export function gitRepoWithAnIncludedEnv(dir: string): void {
  gitInit(dir)
  fs.writeFileSync(path.join(dir, '.gitignore'), 'NOTES.md\n.env\n')
  fs.writeFileSync(path.join(dir, '.worktreeinclude'), '.env\n')
  gitCommitAll(dir)
  fs.writeFileSync(path.join(dir, '.env'), INCLUDED_ENV)
}

// CC§3
export function gitWorktreeAdd(repo: string, name: string): string {
  assertFixtureDir('gitWorktreeAdd', repo)
  const wt = path.join(repo, '.claude', 'worktrees', name)
  fs.mkdirSync(path.dirname(wt), { recursive: true })
  execFileSync('git', ['worktree', 'add', '-q', wt, '-b', `worktree-${name}`], { cwd: repo })
  return fs.realpathSync(wt)
}

export function worktreesGitMakesFromNowOn(repo: string): () => string[] {
  assertFixtureDir('worktreesGitMakesFromNowOn', repo)
  const made = path.join(repo, '.git', 'worktrees-made')
  fs.mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true })
  fs.writeFileSync(
    path.join(repo, '.git', 'hooks', 'post-checkout'),
    `#!/bin/sh
head_before=$1
case "$head_before" in *[!0]*) ;; *) pwd -P >> "${made}" ;; esac
`,
    { mode: 0o755 }
  )
  return () =>
    fs.existsSync(made) ? fs.readFileSync(made, 'utf8').split('\n').filter(Boolean) : []
}

const LEFT_WORK_FILE = 'left-work.txt'
export type FolderGone = 'removed with git' | 'deleted while git holds it locked'

// CC§3
export const howTheAgentLeftItsFolder = (backend: BackendId): FolderGone =>
  backend === 'claude' ? 'deleted while git holds it locked' : 'removed with git'

export function worktreeBranchLeftWithACommit(
  repo: string,
  name: string,
  folder: FolderGone = 'removed with git'
): string {
  const wt = gitWorktreeAdd(repo, name)
  fs.writeFileSync(path.join(wt, LEFT_WORK_FILE), 'work left on the branch')
  gitCommitAll(wt)
  if (folder === 'removed with git') runGit(repo, 'worktree', 'remove', '--force', wt)
  else {
    runGit(repo, 'worktree', 'lock', wt)
    fs.rmSync(wt, { recursive: true })
  }
  return runGit(repo, 'rev-parse', `worktree-${name}`)
}

export async function typedWorktreeNameReopensItsOldBranch(
  page: Page,
  wsName: string,
  name: string,
  backend: BackendId
): Promise<void> {
  const dlg = await openWorktreeSession(page, wsName)
  await dlg.getByRole('textbox', { name: 'Worktree', exact: true }).fill(name)
  await expect(
    dlg.locator('.field-hint', { hasText: `Create a worktree named ${name}` })
  ).toBeVisible()
  await Promise.all([
    expect(
      page.locator('.toast .toast-msg', {
        hasText: `Worktree ${name} is back on its old branch worktree-${name}`
      })
    ).toBeVisible({ timeout: 60_000 }),
    chooseBackend(page, backend === 'claude' ? 'default' : (BACKEND_LABEL[backend] as AgentName))
  ])
}

export function expectOldBranchCheckedOutWithItsCommit(
  repo: string,
  name: string,
  work: string
): void {
  const tree = path.join(repo, '.claude', 'worktrees', name)
  expect(runGit(tree, 'branch', '--show-current')).toBe(`worktree-${name}\n`)
  expect(runGit(tree, 'rev-parse', 'HEAD')).toBe(work)
  expect(fs.existsSync(path.join(tree, LEFT_WORK_FILE))).toBe(true)
}

// CC§2
export function encodeCwd(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-')
}

export function transcriptFile(home: string, cwd: string, sessionId: string): string {
  return path.join(home, '.claude', 'projects', encodeCwd(cwd), `${sessionId}.jsonl`)
}

// CC§17
export function hookContextsIn(transcript: string): string[] {
  if (!fs.existsSync(transcript)) return []
  return fs
    .readFileSync(transcript, 'utf8')
    .split('\n')
    .flatMap((l) => {
      try {
        const r = JSON.parse(l) as { attachment?: { type: string; content: string[] } }
        return r.attachment?.type === 'hook_additional_context' ? [r.attachment.content[0]] : []
      } catch {
        return []
      }
    })
}

const KOLOFTS_ENVELOPE =
  /<cross-session-message [^>]*>\n([\s\S]*)\n\(Koloft message \S+\)\n<\/cross-session-message>/

// CC§13
export function koloftMessagesIn(transcript: string): { queued: string[]; read: string[] } {
  const queued: string[] = []
  const read: string[] = []
  if (!fs.existsSync(transcript)) return { queued, read }
  for (const line of fs.readFileSync(transcript, 'utf8').split('\n').filter(Boolean)) {
    const r = JSON.parse(line) as {
      operation?: string
      content?: string
      origin?: { kind: string }
      message?: { content: string }
    }
    if (r.operation === 'enqueue') queued.push(KOLOFTS_ENVELOPE.exec(r.content!)?.[1] ?? '')
    if (r.origin?.kind === 'peer') read.push(KOLOFTS_ENVELOPE.exec(r.message!.content)?.[1] ?? '')
  }
  return { queued, read }
}

// CC§11
export function messagingSocketIn(home: string, sessionId: string): string | undefined {
  const dir = path.join(home, '.claude', 'sessions')
  if (!fs.existsSync(dir)) return undefined
  for (const name of fs.readdirSync(dir)) {
    try {
      const entry = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as {
        sessionId: string
        messagingSocketPath: string
      }
      if (entry.sessionId === sessionId) return entry.messagingSocketPath
    } catch {}
  }
  return undefined
}

// CC§5
export function continuedInOf(transcript: string): string | undefined {
  const last = fs.readFileSync(transcript, 'utf8').trimEnd().split('\n').pop() ?? ''
  return last.includes('continued-in') ? JSON.parse(last).continuedInSessionId : undefined
}

export function boundSessionId(page: Page, tabId: string | null): Promise<string | undefined> {
  return page.evaluate(
    (id) => window.api.sessions.list().then((all) => all.find((s) => s.tabId === id)?.sessionId),
    tabId
  )
}

const KOLOFT_ENDS_WITHIN_MS = 30_000

export async function crashesAndOpensAgain(
  app: ElectronApplication,
  env: E2EEnv,
  meanwhile: () => Promise<void> = async () => {}
): Promise<{ app: ElectronApplication; page: Page }> {
  const pid = app.process().pid!
  process.kill(pid, 'SIGKILL')
  await expect.poll(() => processAlive(pid), { timeout: KOLOFT_ENDS_WITHIN_MS }).toBe(false)
  await meanwhile()
  const next = await launchApp(env)
  const page = await next.firstWindow()
  await waitBooted(page)
  return { app: next, page }
}

export async function sessionInRow(page: Page, row: Locator): Promise<string | undefined> {
  return boundSessionId(page, await row.getAttribute('data-tab-id'))
}

export async function nativeIdInRow(page: Page, row: Locator): Promise<string | undefined> {
  const tabId = await row.getAttribute('data-tab-id')
  return page.evaluate(
    (id) =>
      window.api.sessions.list().then((all) => all.find((s) => s.tabId === id)?.nativeSessionId),
    tabId
  )
}

export async function untilTheRowHoldsANewSession(
  page: Page,
  row: Locator,
  old: string | undefined,
  timeout = 30_000
): Promise<void> {
  expect(old).toBeTruthy()
  await expect
    .poll(
      async () => {
        const now = await sessionInRow(page, row)
        return now !== undefined && now !== old
      },
      { timeout }
    )
    .toBe(true)
}

export async function agyConversationOnceFirstTurnEnded(
  page: Page,
  tabId?: string,
  timeout = 30_000
): Promise<{ tabId: string; id: string }> {
  let found: { tabId: string; id: string } | undefined
  await expect
    .poll(
      async () => {
        const all = await page.evaluate(() => window.api.sessions.list())
        const s = all.find(
          (x) =>
            x.backendId === 'agy' &&
            x.alive &&
            (tabId === undefined || x.tabId === tabId) &&
            x.usage &&
            x.nativeSessionId
        )
        found = s && { tabId: s.tabId, id: s.nativeSessionId! }
        return !!found
      },
      { timeout }
    )
    .toBe(true)
  return found!
}

export async function koloftSessionCommandFromAClaudeTabReadsAgysScreen(
  page: Page,
  env: E2EEnv,
  agy: { tabId: string; id: string },
  agysTranscript: () => string
): Promise<void> {
  await startSessionIn(page, 'ws-a', { method: 'Claude' })
  const ran = (command: string): RegExp =>
    new RegExp(`\\(From Koloft:\\) ⌨️ \\*\\*[^*]+\\*\\* ran ${command}:\\n\`\`\`\\n`)

  await runIn(page, centerTerm(page), `/koloft session command ${agy.id} /help`)
  await expect
    .poll(() => handedFromKoloft(env), { timeout: 60_000 })
    .toContainEqual(
      expect.stringMatching(
        new RegExp(`${ran('/help').source}[\\s\\S]*Conversation: ${agy.id}\\n[\\s\\S]*\`\`\``)
      )
    )

  await runIn(page, centerTerm(page), `/koloft session command ${agy.id} /stauts`)
  await expect
    .poll(() => handedFromKoloft(env), { timeout: 60_000 })
    .toContainEqual(
      expect.stringMatching(
        new RegExp(`${ran('/stauts').source}[\\s\\S]*> Unknown command: /stauts\\n[\\s\\S]*\`\`\``)
      )
    )
  expect(handedFromKoloft(env).join('\n')).not.toMatch(/printed nothing|pressed Esc/)

  await page.evaluate(
    ([tab, line]) => window.api.terminal.write(tab, line + '\r'),
    [agy.tabId, 'after the refusal']
  )
  await expect.poll(agysTranscript, { timeout: 30_000 }).toContain('Answer to: after the refusal')
  expect(agysTranscript()).not.toContain('stauts')
}

export interface SeedOptions {
  id?: string
  summary?: string
  owned?: boolean
  bare?: boolean
  cwd?: string
  worktreeState?: {
    worktreeName: string
    worktreePath: string
    originalCwd: string
    // CC§3
    worktreeBranch?: string
    originalHeadCommit?: string
  }
  timestamp?: number
  mtime?: number
  root?: string
}

function seedOwnership(env: E2EEnv, id: string): void {
  const file = path.join(env.userData, 'layout.json')
  const layout = fs.existsSync(file)
    ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>)
    : { version: 6, workspaces: [], workbench: { defaultOpen: true }, members: [], panels: {} }
  const panels = (layout.panels ?? {}) as Record<string, unknown>
  panels[id] = { open: true, tabs: [] }
  layout.panels = panels
  layout.members = withMember(layout.members, id)
  fs.writeFileSync(file, JSON.stringify(layout, null, 2))
}

export function withMember(members: unknown, id: string): string[] {
  const list = Array.isArray(members) ? (members as string[]) : []
  return list.includes(id) ? list : [...list, id]
}

// PLATFORM§59
export function mainThreadPriority(pid: number): number {
  const [head, mainThread] = execFileSync('ps', ['-M', '-p', String(pid)], { encoding: 'utf8' })
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
  return parseInt(mainThread[head.indexOf('PRI')], 10)
}

// CC§11
export function runClaudeElsewhere(env: E2EEnv, sessionId: string, home = env.home): () => void {
  const other = spawn('sleep', ['600'], { stdio: 'ignore' })
  const pid = other.pid
  if (!pid) throw new Error('could not start the stand-in claude process')
  const procStart = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }
  })
    .toString()
    .trim()
  const registry = path.join(home, '.claude', 'sessions')
  fs.mkdirSync(registry, { recursive: true })
  fs.writeFileSync(
    path.join(registry, `${pid}.json`),
    JSON.stringify({ pid, sessionId, procStart })
  )
  return () => other.kill()
}

export function seedJsonl(env: E2EEnv, bucketDir: string, opts: SeedOptions = {}): string {
  const dir = path.join(
    opts.root ?? path.join(env.home, '.claude', 'projects'),
    encodeCwd(bucketDir)
  )
  fs.mkdirSync(dir, { recursive: true })
  const id = opts.id ?? crypto.randomUUID()
  const cwd = opts.cwd ?? bucketDir
  const ts = new Date(opts.timestamp ?? Date.now()).toISOString()
  const lines: unknown[] = []
  if (opts.worktreeState) {
    const w = opts.worktreeState
    lines.push({
      type: 'worktree-state',
      // CC§2
      worktreeSession: {
        originalCwd: w.originalCwd,
        preEnterOriginalCwd: w.originalCwd,
        worktreePath: w.worktreePath,
        worktreeName: w.worktreeName,
        worktreeBranch: w.worktreeBranch ?? `worktree-${w.worktreeName}`,
        originalBranch: 'main',
        originalHeadCommit: w.originalHeadCommit ?? '0'.repeat(40),
        sessionId: id
      }
    })
  }
  if (!opts.bare && opts.summary) {
    // CC§2
    lines.push({ type: 'ai-title', aiTitle: opts.summary })
    lines.push({ type: 'summary', summary: opts.summary })
  }
  if (opts.bare) {
    lines.push({
      type: 'assistant',
      timestamp: ts,
      cwd,
      message: { role: 'assistant', content: [{ type: 'text', text: 'seeded turn' }] }
    })
  } else {
    lines.push({
      type: 'user',
      timestamp: ts,
      cwd,
      message: { role: 'user', content: opts.summary ?? 'seeded prompt' }
    })
  }
  const file = path.join(dir, `${id}.jsonl`)
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  if (opts.mtime) fs.utimesSync(file, new Date(opts.mtime), new Date(opts.mtime))
  if (opts.owned !== false) seedOwnership(env, id)
  return id
}

export async function sendShortcut(app: ElectronApplication, channel: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }, ch) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send(ch)
  }, channel)
}

const A_CLOSED_TAB_GOES_OR_ASKS_TO_CONFIRM_WITHIN_MS = 30_000

export async function closeActiveTab(app: ElectronApplication, page: Page): Promise<void> {
  const active = page.locator('.ws .ws-tab.active').first()
  await active.click()
  const tabId = await active.getAttribute('data-tab-id')
  if (!tabId) throw new Error('the active row has no open tab to close')
  const tab = page.locator(`.ws .ws-tab.active[data-tab-id="${tabId}"]`)
  const confirm = page.locator('.modal', { hasText: 'Close running session?' })
  await sendShortcut(app, 'shortcut:close-tab')
  await expect
    .poll(async () => (await confirm.isVisible()) || (await tab.count()) === 0, {
      message: `closing tab ${tabId} neither closed it nor asked "Close running session?"`,
      timeout: A_CLOSED_TAB_GOES_OR_ASKS_TO_CONFIRM_WITHIN_MS
    })
    .toBe(true)
  if (!(await confirm.isVisible())) return
  await confirm
    .locator('button', { hasText: /^Close$/ })
    .first()
    .click()
  await expect(tab).toHaveCount(0, { timeout: A_CLOSED_TAB_GOES_OR_ASKS_TO_CONFIRM_WITHIN_MS })
}

export async function clickAppMenuItem(
  app: ElectronApplication,
  page: Page,
  id: string
): Promise<void> {
  await page.waitForFunction(
    () =>
      (window as unknown as { __koloftShortcutsReady?: boolean }).__koloftShortcutsReady === true,
    undefined,
    { timeout: 20_000 }
  )
  await app.evaluate(({ Menu }, mid) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(mid)
    if (!item) throw new Error(`no application-menu item with id "${mid}"`)
    item.click()
  }, id)
}

export async function addWorkspace(
  page: Page,
  dir: string
): Promise<{ code: string; path?: string }> {
  return page.evaluate(
    (p) => window.api.workspace.add(p) as Promise<{ code: string; path?: string }>,
    dir
  )
}

export async function workspaceNames(page: Page): Promise<string[]> {
  return page.locator('.ws-head .ws-name').allTextContents()
}

export interface LayoutOnDisk {
  version?: number
  workspaces?: { path: string }[]
  workbench?: { defaultOpen: boolean }
  members?: string[]
  panels?: Record<string, SessionWorkbenchState>
  globalTerminal?: { visible: boolean; tabs: { title: string; cwd: string }[] }
  [key: string]: unknown
}

export function layoutOnDisk(env: E2EEnv): LayoutOnDisk {
  return JSON.parse(fs.readFileSync(path.join(env.userData, 'layout.json'), 'utf8')) as LayoutOnDisk
}

export interface SavedOnThings {
  startedFor?: string
  branch?: { repo: string; name: string }
}

export function sessionThingsOnDisk(env: E2EEnv): Record<string, SavedOnThings> {
  const file = path.join(env.userData, 'session-things.json')
  return fs.existsSync(file)
    ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, SavedOnThings>)
    : {}
}

export function settingsOnDisk(env: E2EEnv): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(env.userData, 'settings.json'), 'utf8')) as Record<
    string,
    unknown
  >
}

export function notesIsland(page: Page): Locator {
  return page.locator('.isl-notes')
}

export function notesGutter(page: Page): Locator {
  return page.locator('.gutter-h:has(+ .isl-notes)')
}

export function notesArea(page: Page): Locator {
  return notesIsland(page).locator('.ed-area')
}

export function notesPath(env: E2EEnv, wsPath: string): string {
  return path.join(env.userData, 'notes', encodeCwd(wsPath), 'notes.md')
}

export function notesOnDisk(env: E2EEnv, wsPath: string): string | null {
  const file = notesPath(env, wsPath)
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
}

export function seedGlobalTerm(
  env: E2EEnv,
  state: { visible: boolean; tabs: { title: string; cwd: string }[] }
): void {
  const file = path.join(env.userData, 'layout.json')
  const layout = fs.existsSync(file)
    ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>)
    : { version: 6, workspaces: [], workbench: { defaultOpen: true }, members: [], panels: {} }
  layout.globalTerminal = state
  fs.writeFileSync(file, JSON.stringify(layout, null, 2))
}

export const FAKE_SESSION_TITLE = 'Fake session: project notes'
export const FAKE_CODEX_SESSION_TITLE = 'Codex fixture session'

export function setNextSessionTitle(env: E2EEnv, title: string): void {
  fs.writeFileSync(path.join(env.home, 'fake-claude-next-title'), title)
}

export function wsGroup(page: Page, wsName: string): Locator {
  return page.locator('.ws').filter({ has: page.locator('.ws-head', { hasText: wsName }) })
}

export function butlerRow(page: Page): Locator {
  return page.locator('.isl-butler > .ws-tab')
}

export function butlerHelperRows(page: Page): Locator {
  return page.locator('.isl-butler .ws-subtabs > .ws-tab')
}

export async function landsOnTheButler(page: Page): Promise<void> {
  await expect(butlerRow(page)).toHaveClass(/\bactive\b/, { timeout: 60_000 })
}

export async function showsTheFolderPage(page: Page, wsName: string): Promise<void> {
  await expect(page.locator('.w-empty .big')).toHaveText(wsName)
}

export async function landsOnTheWorkspaceRow(page: Page, wsName: string): Promise<void> {
  await expect(page.locator('.ws-head', { hasText: wsName })).toHaveClass(/\bactive\b/, {
    timeout: 60_000
  })
  await expect(page.locator('.w-empty .big')).toHaveText(wsName)
  await expect(butlerRow(page)).not.toHaveClass(/\bactive\b/)
}

export function wsRows(page: Page, wsName: string): Locator {
  return wsGroup(page, wsName).locator('.ws-tab')
}

export function oneStillRunning(scope: Page | Locator): Locator {
  return scope.locator('.ws-tab-parked.bg-run', { hasText: /^↻ 1$/ })
}

export function outputOfTheOneBackgroundCommand(home: string): string {
  const root = path.join(home, '.claude-tmp')
  const outputs = fs.readdirSync(root).flatMap((sid) => {
    const tasks = path.join(root, sid, 'tasks')
    return fs.readdirSync(tasks).map((file) => path.join(tasks, file))
  })
  expect(outputs).toHaveLength(1)
  return outputs[0]
}

export function pidsStillWritingTheBackgroundCommand(home: string): string {
  const output = outputOfTheOneBackgroundCommand(home)
  return spawnSync('lsof', ['-t', output], { encoding: 'utf8' }).stdout.trim()
}

export function auxIcon(page: Page, which: 'Preview' | 'Workbench' | 'Terminal'): Locator {
  return page.locator(`.aux-ico[aria-label="${which}"]`)
}

export function pickerDialog(page: Page): Locator {
  return page.locator('.modal.wspicker')
}

export function worktreeDialog(page: Page): Locator {
  return page.locator('.modal.worktreesess')
}

export function dialogPrimary(dlg: Locator): Locator {
  return dlg.locator('.modal-foot .btn-primary:not([aria-haspopup])')
}

export type AgentName = 'Claude' | 'Codex' | 'Antigravity'

export function agentRow(page: Page, method: AgentName): Locator {
  return page
    .getByRole('listbox', { name: 'Agents' })
    .getByRole('option')
    .filter({ hasText: new RegExp(`^\\d?${method}`) })
}

export async function pickAgent(page: Page, from: Locator, method: AgentName): Promise<void> {
  await from.getByRole('button', { name: 'Pick an agent' }).click()
  await agentRow(page, method).click()
}

export async function chooseBackend(page: Page, which: 'default' | AgentName): Promise<void> {
  const dialog = page.locator('.modal.wspicker, .modal.worktreesess')
  if (which === 'default') {
    const start = dialog.locator('.modal-foot button[data-default="true"]')
    await expect(start).toBeEnabled()
    await start.click()
  } else await pickAgent(page, dialog, which)
  await expect(dialog).toHaveCount(0)
}

export async function newSessionInWith(
  page: Page,
  wsName: string,
  method: AgentName
): Promise<void> {
  await openMenu(page, page.locator('.ws-head', { hasText: wsName }))
  await page.locator('.menu .mi', { hasText: `New ${method} session` }).click()
}

export async function pressNewSession(
  page: Page,
  wsName: string,
  method?: AgentName
): Promise<void> {
  await openMenu(page, page.locator('.ws-head', { hasText: wsName }))
  const items = page.locator('.menu .mi')
  await (
    method
      ? items.filter({ hasText: `New ${method} session` })
      : items.filter({ has: page.locator('.k', { hasText: /^⌘N$/ }) })
  ).click()
}

export async function openPicker(app: ElectronApplication, page: Page): Promise<Locator> {
  await clickAppMenuItem(app, page, 'new-session')
  const dlg = pickerDialog(page)
  await expect(dlg).toBeVisible({ timeout: 15_000 })
  return dlg
}

export async function openWorktreeSession(page: Page, wsName: string): Promise<Locator> {
  await openMenu(page, page.locator('.ws-head', { hasText: wsName }))
  await page.locator('.menu .mi', { hasText: 'New worktree session' }).click()
  const dlg = worktreeDialog(page)
  await expect(dlg).toBeVisible({ timeout: 15_000 })
  return dlg
}

export async function startSessionIn(
  page: Page,
  wsName: string,
  opts: { remote?: boolean; method?: AgentName } = {}
): Promise<void> {
  const rows = wsRows(page, wsName)
  const before = await rows.count()
  const titledBefore = await rows.filter({ hasText: FAKE_SESSION_TITLE }).count()
  await pressNewSession(page, wsName, opts.method)
  await expect(rows).toHaveCount(before + 1, { timeout: 30_000 })
  await expect(page.locator('.modal')).toHaveCount(0)
  await expect(page.locator('.ws .ws-tab.st-pending')).toHaveCount(0, { timeout: 60_000 })
  if (opts.remote) {
    await expect(rows.filter({ hasText: FAKE_SESSION_TITLE })).toHaveCount(titledBefore + 1, {
      timeout: 60_000
    })
    return
  }
  await expect(page.locator('.w-empty'), 'the new session is on screen').toHaveCount(0, {
    timeout: 30_000
  })
  await expect(page.locator(SESSION_BOUND_ICON)).toHaveAttribute('aria-disabled', 'false', {
    timeout: 30_000
  })
}

export async function waitStartupTurnOver(
  page: Page,
  wsName: string,
  title = FAKE_SESSION_TITLE
): Promise<void> {
  const titled = wsRows(page, wsName).filter({ hasText: title })
  const tiedToItsTab = titled.and(page.locator('[data-tab-id]'))
  const tabId = await tiedToItsTab.getAttribute('data-tab-id', { timeout: 60_000 })
  await expect
    .poll(async () => (await pendingAttention(page)).some((e) => e.tabId === tabId), {
      timeout: 60_000
    })
    .toBe(true)
  await expect(titled).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
}

export const FAKE_STARTUP_REPLY = 'Creating NOTES.md.'
export const REPLY_HANDED_OVER_BUT_IT_ECHOES_A_TAG = 'Could not deliver to Alfred'
export const A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS = 60_000
const PAST_THE_5_S_KOLOFT_WAITS_FOR_THE_LAST_WORDS_OF_A_TURN_ENDED_ON_A_TOOL_CALL_MS = 7000

function mirroredOnThisMac(mirrorProjects: string, sessionId: string): string {
  if (!fs.existsSync(mirrorProjects)) return ''
  const file = fs
    .readdirSync(mirrorProjects)
    .map((dir) => path.join(mirrorProjects, dir, `${sessionId}.jsonl`))
    .find((f) => fs.existsSync(f))
  return file ? fs.readFileSync(file, 'utf8') : ''
}

export const waitRemoteFakeClaudeStartupTurnsEnded = (
  page: Page,
  mirrorProjects: string,
  sessionIds: string[]
): Promise<void> =>
  waitRemoteFakeClaudeTurnsEnded(page, mirrorProjects, sessionIds, FAKE_STARTUP_REPLY)

export async function waitRemoteFakeClaudeTurnsEnded(
  page: Page,
  mirrorProjects: string,
  sessionIds: string[],
  reply: string
): Promise<void> {
  for (const sessionId of sessionIds)
    await expect
      .poll(() => mirroredOnThisMac(mirrorProjects, sessionId), {
        timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS
      })
      .toContain(reply)
  await page.waitForTimeout(
    PAST_THE_5_S_KOLOFT_WAITS_FOR_THE_LAST_WORDS_OF_A_TURN_ENDED_ON_A_TOOL_CALL_MS
  )
}

const SESSION_BOUND_ICON = '.aux-ico[aria-label="Workbench"]'

export async function holdAnimationFramesLikeABusyMachine(page: Page): Promise<void> {
  await page.evaluate(() => {
    const realRequest = window.requestAnimationFrame.bind(window)
    const realCancel = window.cancelAnimationFrame.bind(window)
    const held = new Map<number, FrameRequestCallback>()
    let nextHeldId = -1
    window.requestAnimationFrame = (cb: FrameRequestCallback): number => {
      const id = nextHeldId--
      held.set(id, cb)
      return id
    }
    window.cancelAnimationFrame = (id: number): void => {
      if (!held.delete(id)) realCancel(id)
    }
    ;(window as unknown as { __releaseHeldFrames: () => void }).__releaseHeldFrames = () => {
      window.requestAnimationFrame = realRequest
      window.cancelAnimationFrame = realCancel
      const now = performance.now()
      const due = [...held.values()]
      held.clear()
      for (const cb of due) {
        try {
          cb(now)
        } catch {}
      }
    }
  })
}

export async function releaseHeldFrames(page: Page): Promise<void> {
  await page.evaluate(() =>
    (window as unknown as { __releaseHeldFrames: () => void }).__releaseHeldFrames()
  )
}

export function focusOwner(page: Page): Promise<string> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    if (!el) return 'none'
    if (el.closest('.w-empty')) return 'welcome'
    if (el.closest('.term-island')) return 'tui'
    if (el.closest('.wb-col')) return 'panel'
    return el.tagName.toLowerCase()
  })
}

export function centerTerm(page: Page): Locator {
  return page.locator('.term-island .term-wrap:visible .xterm')
}

export function shownCenterTerm(
  page: Page
): Promise<{ id: string; cols: number; rows: number; left: number } | undefined> {
  return page.evaluate(() => {
    const terms = (
      window as unknown as {
        __koloftTerms?: Record<string, { cols: number; rows: number; element?: HTMLElement }>
      }
    ).__koloftTerms
    for (const [id, t] of Object.entries(terms ?? {})) {
      const wrap = t.element?.closest<HTMLElement>('.term-island .term-wrap')
      if (wrap && wrap.style.display !== 'none' && wrap.style.visibility !== 'hidden') {
        const left = wrap.querySelector('.term')!.getBoundingClientRect().left
        return { id, cols: t.cols, rows: t.rows, left: Math.round(left) }
      }
    }
    return undefined
  })
}

export async function setWindowWidth(app: ElectronApplication, width: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, w) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setSize(w, win.getSize()[1])
  }, width)
}

export async function growWindowHeightBy(app: ElectronApplication, delta: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, d) => {
    const win = BrowserWindow.getAllWindows()[0]
    const [width, height] = win.getSize()
    win.setSize(width, height + d)
  }, delta)
}

export async function launchWithWebGL(
  env: E2EEnv
): Promise<{ app: ElectronApplication; page: Page }> {
  delete env.launchEnv.KOLOFT_DOM_RENDERER
  seedSettings(env, { hintsOff: true })
  const app = await launchApp(env)
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await waitBooted(page)
  return { app, page }
}

// PLATFORM§20
export async function wipeGlyphTexturesTheWayTheGpuLosesThem(
  page: Page,
  id: string
): Promise<void> {
  await page.evaluate((id) => {
    const t = (window as unknown as { __koloftTerms: Record<string, any> }).__koloftTerms[id]
    const renderer = t._core._renderService._renderer.value
    const gl = renderer._gl as WebGL2RenderingContext
    renderer._glyphRenderer.value._atlasTextures.forEach(
      (tex: { texture: WebGLTexture }, unit: number) => {
        gl.activeTexture(gl.TEXTURE0 + unit)
        gl.bindTexture(gl.TEXTURE_2D, tex.texture)
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          1,
          1,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          new Uint8Array(4)
        )
      }
    )
    t.refresh(0, t.rows - 1)
  }, id)
}

export async function writeTo(page: Page, tabId: string, text: string): Promise<void> {
  await page.evaluate(
    ({ id, text }) =>
      new Promise<void>((done) => {
        const t = (
          window as unknown as {
            __koloftTerms: Record<string, { write(s: string, cb: () => void): void }>
          }
        ).__koloftTerms[id]
        t.write(text, done)
      }),
    { id: tabId, text }
  )
}

export async function recordInputSentTo(
  app: ElectronApplication,
  tabId: string
): Promise<() => Promise<string>> {
  type Main = typeof globalThis & { __inputSent: string[] }
  await app.evaluate(
    ({ ipcMain }, [channel, id]) => {
      const main = globalThis as Main
      main.__inputSent = []
      ipcMain.on(channel, (_e, tab: string, input: string) => {
        if (tab === id) main.__inputSent.push(input)
      })
    },
    [CH.terminal.write, tabId] as const
  )
  return () => app.evaluate(() => (globalThis as Main).__inputSent.join(''))
}

export function rowTitled(page: Page, title: string): Locator {
  return page
    .locator('.ws .ws-tab')
    .filter({ has: page.locator('.ws-tab-title', { hasText: title }) })
}

export async function switchToRow(page: Page, row: Locator): Promise<void> {
  await row.click()
  await expect(row).toHaveClass(/\bactive\b/)
  await expect(page.locator('.terminals > .empty')).toHaveCount(0)
}

export async function runIn(page: Page, term: Locator, cmd: string): Promise<void> {
  await term.click()
  await page.keyboard.type(cmd)
  await page.keyboard.press('Enter')
}

// CC§5
export const goBackFromTheListToTheConversation = (page: Page): Promise<void> =>
  runIn(page, centerTerm(page), '')

export const TWO_LINE_PROMPT = 'first line\nsecond line'

export async function sendTwoLinesJoinedByShiftEnter(page: Page, term: Locator): Promise<void> {
  const [first, second] = TWO_LINE_PROMPT.split('\n')
  await term.click()
  await page.keyboard.type(first)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type(second)
  await page.keyboard.press('Enter')
}

export const ERASED_BY_COMMAND_BACKSPACE = 'dropped words'
export const KEPT_AFTER_COMMAND_BACKSPACE = 'kept words'

export async function sendALineErasedByCommandBackspaceThenAnother(
  page: Page,
  term: Locator,
  kept = KEPT_AFTER_COMMAND_BACKSPACE
): Promise<void> {
  await term.click()
  await page.keyboard.type(ERASED_BY_COMMAND_BACKSPACE)
  await page.keyboard.press('Meta+Backspace')
  await page.keyboard.type(kept)
  await page.keyboard.press('Enter')
}

const BETWEEN_SAMPLES_MS = 100
const SAMPLES_WHILE_THE_CHECK_IS_OUT = 5

export async function expectNoCodexWhileTheCheckIsOutNorAfter(
  page: Page,
  letTheCheckAnswer: () => void,
  codexShown: () => Promise<number>,
  what: string
): Promise<void> {
  let answer: BackendAvailability[] | undefined
  const answered = page
    .evaluate(() => window.api.sessions.backends())
    .then((list) => (answer = list))
  const samples: number[] = []
  while (!answer) {
    samples.push(await codexShown())
    if (samples.length === SAMPLES_WHILE_THE_CHECK_IS_OUT) letTheCheckAnswer()
    await Promise.race([answered, page.waitForTimeout(BETWEEN_SAMPLES_MS)])
  }
  samples.push(await codexShown())
  expect(answer.find((b) => b.id === 'codex')?.available).toBe(false)
  expect(samples.filter((n) => n > 0).length, `samples with ${what}`).toBe(0)
}

export async function agyQuotaUsed(page: Page): Promise<number | undefined> {
  return (await page.evaluate(() => window.api.accounts.probe())).find((a) => a.kind === 'agy-home')
    ?.quota?.[0]?.used
}

export async function codexAccountsWithLimits(page: Page): Promise<number> {
  return (await page.evaluate(() => window.api.accounts.probe())).filter(
    (a) => a.kind === 'codex-home' && a.limits
  ).length
}

export async function waitBooted(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      (window as unknown as { __koloftShortcutsReady?: boolean }).__koloftShortcutsReady === true,
    undefined,
    { timeout: 20_000 }
  )
  await page.waitForFunction(
    () => (window as unknown as { __koloftRowsReady?: boolean }).__koloftRowsReady === true,
    undefined,
    { timeout: 20_000 }
  )
}

export const listeningPortsOf = (page: Page, tabId: string): Promise<number[] | undefined> =>
  page.evaluate((t) => window.api.sessions.ports(t), tabId).then((l) => l?.map((p) => p.port))

export function agentShell(
  page: Page,
  tabId: string,
  stepTimeoutMs: number,
  typed: (command: string) => string = (command) => `/sh ${command}`
): (command: string) => Promise<string> {
  let steps = 0
  return async (command) => {
    steps += 1
    await page.evaluate(
      ([id, line]) => window.api.terminal.write(id, line),
      [tabId, `${typed(command)}\r`]
    )
    await expect
      .poll(async () => (await terminalText(page, tabId)).split('sh exit=').length - 1, {
        timeout: stepTimeoutMs
      })
      .toBe(steps)
    return terminalText(page, tabId)
  }
}

export function terminalText(page: Page, tabId: string): Promise<string> {
  return page.evaluate((id) => {
    const term = (
      window as unknown as {
        __koloftTerms?: Record<
          string,
          {
            buffer: {
              active: {
                length: number
                getLine(i: number): { translateToString(trim?: boolean): string } | undefined
              }
            }
          }
        >
      }
    ).__koloftTerms?.[id]
    if (!term) return ''
    const b = term.buffer.active
    const out: string[] = []
    for (let i = 0; i < b.length; i++) out.push(b.getLine(i)?.translateToString(true) ?? '')
    return out.join('\n')
  }, tabId)
}

export function termIds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const butler = document.querySelector('.isl-butler > .ws-tab')?.getAttribute('data-tab-id')
    return Object.keys(
      (window as unknown as { __koloftTerms?: Record<string, unknown> }).__koloftTerms ?? {}
    ).filter((id) => id !== butler)
  })
}

const TERMINAL_QUIET_ONCE_UNCHANGED_FOR_MS = 700

export async function openSessionTerminal(app: ElectronApplication, page: Page): Promise<Locator> {
  await page.waitForFunction(
    () =>
      (window as unknown as { __koloftShortcutsReady?: boolean }).__koloftShortcutsReady === true,
    undefined,
    { timeout: 20_000 }
  )
  const hasItem = await app.evaluate(
    ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('new-terminal-tab') != null
  )
  if (!hasItem) throw new Error('no application-menu item with id "new-terminal-tab"')
  await expect
    .poll(
      () =>
        app.evaluate(
          ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('new-terminal-tab')?.enabled
        ),
      { timeout: 30_000 }
    )
    .toBe(true)
  const before = await page.locator('.wb-panel .wb-term').count()
  await sendShortcut(app, 'shortcut:new-terminal-tab')
  await expect(page.locator('.wb-panel .wb-term')).toHaveCount(before + 1, { timeout: 40_000 })
  await expect(panelTerm(page)).toBeVisible({ timeout: 40_000 })

  // PLATFORM§21
  const term = panelTerm(page)
  const ptyId = await page.locator('.wb-panel .wb-term:visible').getAttribute('data-pty')
  if (!ptyId) throw new Error('the visible terminal tab carries no data-pty')

  await waitTerminalQuiet(page, ptyId)
  return term
}

export async function waitTerminalQuiet(page: Page, tabId: string): Promise<void> {
  let last = ''
  let stableSince = 0
  await expect
    .poll(
      async () => {
        const now = (await terminalText(page, tabId)).trim()
        if (now !== last || now === '') {
          last = now
          stableSince = Date.now()
          return false
        }
        return Date.now() - stableSince >= TERMINAL_QUIET_ONCE_UNCHANGED_FOR_MS
      },
      { intervals: [200], timeout: 40_000 }
    )
    .toBe(true)
}

export function panelTerm(page: Page): Locator {
  return page.locator('.wb-panel .wb-term:visible .xterm')
}

export async function panelShellPid(page: Page, marker: string): Promise<number> {
  await runIn(page, panelTerm(page), `echo ${marker}_$$`)
  let pid = 0
  await expect
    .poll(
      async () => {
        const text = await panelTerm(page).innerText()
        const m = text.match(new RegExp(`${marker}_(\\d+)`))
        pid = m ? Number(m[1]) : 0
        return pid
      },
      { timeout: 25_000 }
    )
    .toBeGreaterThan(0)
  return pid
}

export function litIsland(page: Page): Promise<'tui' | 'panel' | 'both' | 'none'> {
  return page.evaluate(() => {
    const probe = document.createElement('div')
    probe.style.borderTopColor = 'var(--accent-line)'
    probe.style.display = 'none'
    document.body.appendChild(probe)
    const accentAsComputedBorder = getComputedStyle(probe).borderTopColor.replace(/\s+/g, '')
    probe.remove()

    // PLATFORM§24
    const lit = (sel: string): boolean => {
      const el = document.querySelector(sel) as HTMLElement | null
      return (
        !!el && getComputedStyle(el).borderTopColor.replace(/\s+/g, '') === accentAsComputedBorder
      )
    }
    const tui = lit('.island.term-island')
    const panel = lit('.island.wb-col:not(.off)')
    if (tui && panel) return 'both' as const
    if (tui) return 'tui' as const
    if (panel) return 'panel' as const
    return 'none' as const
  })
}

export function islandBorderColors(
  page: Page
): Promise<{ tui: string; panel: string; accent: string }> {
  return page.evaluate(() => {
    const flat = (c: string): string => c.replace(/\s+/g, '')
    const colorOf = (sel: string): string => {
      const el = document.querySelector(sel) as HTMLElement | null
      return el ? flat(getComputedStyle(el).borderTopColor) : ''
    }
    return {
      tui: colorOf('.island.term-island'),
      panel: colorOf('.island.wb-col:not(.off)'),
      // PLATFORM§24
      accent: (() => {
        const probe = document.createElement('div')
        probe.style.borderTopColor = 'var(--accent-line)'
        probe.style.display = 'none'
        document.body.appendChild(probe)
        const v = flat(getComputedStyle(probe).borderTopColor)
        probe.remove()
        return v
      })()
    }
  })
}

const scrollIntoViewBeforeTheClickSoTheListsScrollEventCannotCloseTheMenu = (
  target: Locator
): Promise<void> => target.scrollIntoViewIfNeeded()

export async function openMenu(page: Page, target: Locator): Promise<Locator> {
  await scrollIntoViewBeforeTheClickSoTheListsScrollEventCannotCloseTheMenu(target)
  await target.click({ button: 'right' })
  const menu = page.locator('.menu')
  await expect(menu).toBeVisible()
  return menu
}

export const ONE_SESSION_WILL_BE_CLOSED = '1 running session will be closed'

const A_MACHINE_CONNECTS_IN_THE_BACKGROUND_MS = 45_000
const ITS_ROWS_COME_THROUGH_THE_MIRROR_MS = 60_000

export async function machineAndItsOneRowShown(page: Page, wsName: string): Promise<void> {
  await expect(wsGroup(page, wsName).locator('.ws-conn')).toHaveClass(/\bon\b/, {
    timeout: A_MACHINE_CONNECTS_IN_THE_BACKGROUND_MS
  })
  await expect(wsRows(page, wsName)).toHaveCount(1, {
    timeout: ITS_ROWS_COME_THROUGH_THE_MIRROR_MS
  })
}

export async function removeWorkspaceConfirming(
  page: Page,
  wsName: string,
  dialogSays: string
): Promise<void> {
  const head = page.locator('.ws-head', { hasText: wsName })
  await openMenu(page, head)
  await page.locator('.menu .mi.danger', { hasText: 'Remove workspace' }).click()
  const dialog = page.locator('.modal')
  await expect(dialog).toContainText(dialogSays)
  await dialog.locator('.btn-primary').first().click()
  await expect(head).toHaveCount(0, { timeout: 30_000 })
}

export async function forceCloseItsOneRowWithNoTab(page: Page, wsName: string): Promise<void> {
  await openMenu(page, wsRows(page, wsName))
  await page.locator('.menu .mi', { hasText: /^Close$/ }).click()
  await page.locator('.modal', { hasText: 'Session unreachable' }).locator('.btn-primary').click()
}

export async function menuItemTexts(page: Page): Promise<string[]> {
  const texts = await page.locator('.menu .mi:not(.head)').allTextContents()
  return texts.map((t) => t.replace(/\s+/g, ' ').trim())
}

export const ENDED_ROW_NOTE = /· (exited \(code \d+\)|killed( \(signal \d+\))?)$/

export const ENDED_FROM_OUTSIDE = 'Ended by something outside Koloft'

export const endedBar = (page: Page): Locator =>
  page.getByRole('status').filter({ has: page.locator('.acct-status', { hasText: /^Ended$/ }) })

export const NO_KEY_PRESSED_LATELY_MS = 6000

export async function closeKeptTab(page: Page, row: Locator): Promise<void> {
  await expect(row.locator('.ws-tab-sub')).toHaveText(ENDED_ROW_NOTE, { timeout: 40_000 })
  await openMenu(page, row)
  await page.locator('.menu .mi', { hasText: /^Close(?! for good)/ }).click()
  await expect(row.locator('.ws-tab-sub', { hasText: ENDED_ROW_NOTE })).toHaveCount(0, {
    timeout: 20_000
  })
  await expect(row.and(page.locator('.ws-tab:not(.cold)'))).toHaveCount(0, { timeout: 20_000 })
}

export async function closeMenu(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(page.locator('.menu')).toHaveCount(0)
}

export async function wsMenuTexts(page: Page, wsName: string): Promise<string[]> {
  await openMenu(page, page.locator('.ws-head', { hasText: wsName }))
  const items = await menuItemTexts(page)
  await closeMenu(page)
  return items
}

export async function restoreOffered(page: Page, wsName: string): Promise<boolean> {
  await openMenu(page, page.locator('.ws-head', { hasText: wsName }))
  const greyed = await page.locator('.menu .mi.disabled', { hasText: 'Restore session' }).count()
  await closeMenu(page)
  return greyed === 0
}

export function gitMark(page: Page, wsName: string): Locator {
  return page.locator('.ws-head', { hasText: wsName }).locator(':scope > .ws-git')
}

export async function openGitPanel(page: Page, wsName: string): Promise<Locator> {
  const mark = gitMark(page, wsName)
  await expect(
    mark,
    'the mark drops its plain tooltip once it has a panel to open'
  ).toHaveAttribute('title', '', { timeout: 30_000 })
  await mark.hover()
  const panel = page.locator('.tbu-pop.fx')
  await expect(panel).toBeVisible()
  return panel
}

export async function fetchNowInGitPanel(page: Page, wsName: string): Promise<void> {
  const panel = await openGitPanel(page, wsName)
  await panel.locator('.tbu-act', { hasText: 'Fetch now' }).click()
  await page.mouse.move(1, 1)
  await expect(panel).toHaveCount(0)
}

export async function turnOffSessionsAskingWhatIsNext(page: Page): Promise<void> {
  const button = page.locator('.tb-ico[aria-label="Sessions ask what’s next"]')
  await button.click()
  await expect(button).toHaveAttribute('aria-pressed', 'false')
  await expect
    .poll(() => page.evaluate(() => window.api.settings.get().then((s) => s.sessionsAskWhatIsNext)))
    .toBe(false)
}
