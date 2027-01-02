import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import os from 'os'
import type { GithubFixture } from '../../../src/core/gh'
import type { AgentName } from './p1'

export interface E2EEnv {
  home: string
  userData: string
  shimDir: string
  fakeBin: string
  keychainFile: string
  openCalls: string
  claudeCalls: string
  wrapperCalls: string
  scratchpadBase: string
  claudeDelayFile: string
  claudeNoStatusFile: string
  claudeExitFile: string
  claudeLazyFile: string
  downloadDir: string
  fileDialogFile: string
  gitCalls: string
  externalOpens: string
  workspaces: Record<string, string>
  extraArgs: string[]
  launchEnv: NodeJS.ProcessEnv
  cleanup(): void
}

const SPEC_OPT_IN_PANEL_EXPANDED_NOT_SHIPPED_DEFAULT = { defaultOpen: true }

// PLATFORM§11
const FAKE_MIC_AND_CAMERA_BEHIND_THE_PERMISSION_PROMPT = '--use-fake-device-for-media-stream'
// PLATFORM§85
const NO_HARDWARE_VIDEO_DECODE_WHOSE_VM_DRIVER_LEAKS = '--disable-accelerated-video-decode'
// PLATFORM§88
const DRAWN_IN_SRGB_WHATEVER_THE_DISPLAY_PROFILE = '--force-color-profile=srgb'

const NO_STOPPED_SESSION_IS_NUDGED_WITHIN_A_TEST_MS = 24 * 60 * 60 * 1000

const FAKE_CLAUDE_SRC = path.join(__dirname, '..', 'fixtures', 'fake-claude.js')

const UNPACKAGED_BUILD_APIKEY_SVC = 'koloft-dev-anthropic-api'
export const E2E_CLAUDE_ACCOUNT = 'e2e-key'
export const E2E_CLAUDE_ACCOUNT_KEY = 'sk-ant-api03-e2e-fixture'
export const E2E_CODEX_ACCOUNT = 'e2e-codex'
export const E2E_AGY_ACCOUNT = 'e2e-agy'
export const E2E_AGY_ACCOUNT_KEY = 'fake-gemini-key'
export const UNPACKAGED_BUILD_AGY_SVC = 'koloft-dev-agy-home'

export function seededAccount(
  name: string,
  kind: 'oauth' | 'apikey' | 'codex-home' | 'agy-home' = 'oauth'
): Record<string, unknown> {
  return { name, kind, enabled: true, fable: 'unknown', status: 'ok', addedAt: 1 }
}

function makeWorkspace(home: string, name: string, files: Record<string, string>): string {
  const dir = path.join(home, name)
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content)
  }
  return fs.realpathSync(dir)
}

export function setupE2EEnv(): E2EEnv {
  // CC§2
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-e2e-home-')))

  // PLATFORM§4
  const userData = path.join(home, 'userData')
  fs.mkdirSync(userData, { recursive: true })
  const shimDir = path.join(userData, 'shim')

  const fakeBin = path.join(home, 'fakebin')
  fs.mkdirSync(fakeBin, { recursive: true })
  const fakeClaude = path.join(fakeBin, 'claude')
  fs.copyFileSync(FAKE_CLAUDE_SRC, fakeClaude)
  fs.chmodSync(fakeClaude, 0o755)

  const openCalls = path.join(home, 'open-calls.txt')
  const externalOpens = path.join(home, 'external-opens.txt')
  const fakeOpen = path.join(fakeBin, 'open')
  fs.writeFileSync(
    fakeOpen,
    `#!/usr/bin/env bash\nprintf '%s\\n' "$@" >> "${openCalls}"\nexit 0\n`,
    {
      mode: 0o755
    }
  )
  fs.chmodSync(fakeOpen, 0o755)

  const keychainFile = path.join(home, 'keychain-fixture.json')
  fs.writeFileSync(
    keychainFile,
    JSON.stringify({
      [UNPACKAGED_BUILD_APIKEY_SVC]: { [E2E_CLAUDE_ACCOUNT]: E2E_CLAUDE_ACCOUNT_KEY }
    }),
    { mode: 0o600 }
  )
  fs.writeFileSync(
    path.join(userData, 'settings.json'),
    JSON.stringify({
      onboardingSeen: true,
      accounts: [seededAccount(E2E_CLAUDE_ACCOUNT, 'apikey')],
      assist: { backend: 'claude' },
      skipPermissionsAgreed: true
    })
  )
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
  const securityThatFindsNothing = `#!/bin/sh\nexit 44\n`
  fs.mkdirSync(shimDir, { recursive: true })
  // PLATFORM§2
  const dirsAheadOfRealSecurityInEitherPathShape = [fakeBin, shimDir]
  for (const dir of dirsAheadOfRealSecurityInEitherPathShape) {
    const f = path.join(dir, 'security')
    fs.writeFileSync(f, securityThatFindsNothing, { mode: 0o755 })
    fs.chmodSync(f, 0o755)
  }

  fs.mkdirSync(path.join(home, 'scratchpad-base'), { recursive: true })
  const scratchpadBase = fs.realpathSync(path.join(home, 'scratchpad-base'))

  fs.mkdirSync(path.join(home, 'downloads'), { recursive: true })
  const downloadDir = fs.realpathSync(path.join(home, 'downloads'))

  const fileDialogFile = path.join(home, 'file-dialog-answers')

  const roomyMachineNotTheDevMacsOwnLoad = path.join(home, 'machine-reading.json')
  fs.writeFileSync(roomyMachineNotTheDevMacsOwnLoad, JSON.stringify({ pressure: 1 }))

  const workspaces = {
    a: makeWorkspace(home, 'ws-a', {
      'README.md': '# Workspace A\n\nkoloft-e2e-alpha marker for ws-a.\n',
      'src/app.ts': 'export const answer = 42\n',
      'notes.xyz': 'not previewable\n',
      'docs/page.html':
        '<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<title>Koloft fixture page</title>\n' +
        '<link rel="stylesheet" href="page.css">\n</head>\n<body>\n' +
        '<h1 id="top">koloft-e2e-page-html</h1>\n' +
        '<a id="to-anchor" href="#section">jump to section</a>\n' +
        '<a id="to-external" href="http://example.invalid/external">external link</a>\n' +
        '<div style="height:1200px"></div>\n' +
        '<h2 id="section">koloft-e2e-anchor-target</h2>\n' +
        '</body>\n</html>\n',
      'docs/page.css': '#top { color: rgb(1, 2, 3); }\n'
    }),
    b: makeWorkspace(home, 'ws-b', {
      'README.md': '# Workspace B\n\nkoloft-e2e-bravo marker for ws-b.\n'
    })
  }

  fs.writeFileSync(
    path.join(userData, 'layout.json'),
    JSON.stringify({
      version: 6,
      workspaces: [{ path: workspaces.a }, { path: workspaces.b }],
      workbench: SPEC_OPT_IN_PANEL_EXPANDED_NOT_SHIPPED_DEFAULT,
      members: [],
      panels: {}
    })
  )

  const nodeDir = path.dirname(process.execPath)
  const inheritedEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !key.startsWith('KOLOFT_') &&
        !key.startsWith('ANTIGRAVITY_') &&
        !key.startsWith('CLAUDE_CODE_') &&
        !key.startsWith('ANTHROPIC_') &&
        !key.startsWith('CODEX_') &&
        !key.startsWith('PLAYWRIGHT_') &&
        !key.startsWith('PWTEST_') &&
        !key.startsWith('GIT_CONFIG_') &&
        !key.startsWith('TMUX') &&
        key !== 'ANT_ACCOUNT' &&
        key !== 'CLAUDECODE' &&
        key !== 'CLAUDE_EFFORT' &&
        key !== 'CLAUDE_JOB_DIR' &&
        key !== 'CLAUDE_PID' &&
        key !== 'AI_AGENT' &&
        key !== 'WSL_INTEROP' &&
        key !== 'WSL_DISTRO_NAME' &&
        key !== 'GEMINI_API_KEY' &&
        key !== 'ELECTRON_RENDERER_URL'
    )
  )
  const launchEnv: NodeJS.ProcessEnv = {
    ...inheritedEnv,
    HOME: home,
    PATH: `${fakeBin}:${nodeDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
    KOLOFT_CLAUDE_CMD: 'claude',
    KOLOFT_CODEX_CMD: 'codex-not-installed',
    KOLOFT_AGY_CMD: 'agy-not-installed',
    KOLOFT_KEYCHAIN_FILE: keychainFile,
    // CC§2
    KOLOFT_SCRATCHPAD_BASE: scratchpadBase,
    // PLATFORM§4
    KOLOFT_SUPPRESS_OS_OPEN: '1',
    KOLOFT_DOWNLOAD_DIR: downloadDir,
    KOLOFT_CDP_LOG: path.join(home, 'cdp-log.txt'),
    KOLOFT_EXTERNAL_OPENS_FILE: externalOpens,
    KOLOFT_FILE_DIALOG_FILE: fileDialogFile,
    KOLOFT_TEST_MACHINE_FILE: roomyMachineNotTheDevMacsOwnLoad,
    KOLOFT_TEST_PRESENCE_FILE: path.join(home, 'owner-presence'),
    KOLOFT_NUDGE_AFTER_MS: String(NO_STOPPED_SESSION_IS_NUDGED_WITHIN_A_TEST_MS),
    KOLOFT_TEST_BACKGROUND: '1',
    KOLOFT_DOM_RENDERER: '1'
  }

  return {
    home,
    userData,
    shimDir,
    fakeBin,
    keychainFile,
    openCalls,
    externalOpens,
    downloadDir,
    fileDialogFile,
    gitCalls: path.join(home, 'git-calls.txt'),
    extraArgs: [
      FAKE_MIC_AND_CAMERA_BEHIND_THE_PERMISSION_PROMPT,
      NO_HARDWARE_VIDEO_DECODE_WHOSE_VM_DRIVER_LEAKS,
      DRAWN_IN_SRGB_WHATEVER_THE_DISPLAY_PROFILE
    ],
    claudeCalls: path.join(home, 'fake-claude-calls.jsonl'),
    wrapperCalls: path.join(home, 'wrapper-calls.txt'),
    scratchpadBase,
    claudeDelayFile: path.join(home, 'fake-claude-delay'),
    claudeNoStatusFile: path.join(home, 'fake-claude-no-status'),
    claudeExitFile: path.join(home, 'fake-claude-exit'),
    claudeLazyFile: path.join(home, 'fake-claude-lazy'),
    workspaces,
    launchEnv,
    cleanup: () => {
      killEveryProcessNaming(home)
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    }
  }
}

function parentsByPid(): Map<number, number> {
  return new Map(
    execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .map((line) => line.trim().split(/\s+/).map(Number) as [number, number])
  )
}

function thisProcessAndItsParents(): Set<number> {
  const parentOf = parentsByPid()
  const chain = new Set<number>()
  for (let pid: number | undefined = process.pid; pid && !chain.has(pid); pid = parentOf.get(pid))
    chain.add(pid)
  return chain
}

export const asLiteralRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function processesNaming(pathFragment: string): number[] {
  const mine = thisProcessAndItsParents()
  try {
    return execFileSync('pgrep', ['-f', asLiteralRegex(pathFragment)], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .map(Number)
      .filter((pid) => pid && !mine.has(pid))
  } catch {
    return []
  }
}

function withWhatTheyStarted(pids: number[]): Set<number> {
  const all = new Set(pids)
  const parents = [...parentsByPid()]
  for (const parent of all) for (const [pid, ppid] of parents) if (ppid === parent) all.add(pid)
  return all
}

export function killEveryProcessNaming(pathFragment: string): void {
  for (const pid of withWhatTheyStarted(processesNaming(pathFragment))) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
}

export function addKeychainEntry(
  env: E2EEnv,
  service: string,
  account: string,
  secret: string
): void {
  const all = JSON.parse(fs.readFileSync(env.keychainFile, 'utf8')) as Record<
    string,
    Record<string, string>
  >
  all[service] = { ...all[service], [account]: secret }
  fs.writeFileSync(env.keychainFile, JSON.stringify(all))
}

export function seedNoClaudeAccountButStillSetUp(env: E2EEnv): void {
  seedSettings(env, { accounts: [seededAccount(E2E_CODEX_ACCOUNT, 'codex-home')] })
}

const A_TURN_WITHOUT_WORDS_ENDS_AFTER_MS = 5_000
const A_BUSY_MACHINE_IS_LATE_BY_AT_MOST_MS = 5_000

export const asleepOnlyAfterItsNudgeMs = (nudgeAfterMs: number): number =>
  A_TURN_WITHOUT_WORDS_ENDS_AFTER_MS + nudgeAfterMs + A_BUSY_MACHINE_IS_LATE_BY_AT_MOST_MS

export function seedSettings(env: E2EEnv, patch: Record<string, unknown>): void {
  const file = path.join(env.userData, 'settings.json')
  const current = fs.existsSync(file)
    ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>)
    : {}
  fs.writeFileSync(file, JSON.stringify({ ...current, ...patch }, null, 2))
}

// CC§9
export function seedClaudeTrust(env: E2EEnv, dirs: string[]): void {
  const projects = Object.fromEntries(
    dirs.map((dir) => [fs.realpathSync(dir), { hasTrustDialogAccepted: true }])
  )
  fs.writeFileSync(path.join(env.home, '.claude.json'), JSON.stringify({ projects }))
}

export function installCodexWithNoAccount(env: E2EEnv): void {
  const binary = path.join(env.fakeBin, 'codex')
  fs.symlinkSync(path.join(__dirname, '..', 'fixtures', 'fake-codex.js'), binary)
  env.launchEnv.KOLOFT_CODEX_CMD = binary
  env.launchEnv.CODEX_HOME = path.join(env.home, '.codex')
  fs.writeFileSync(path.join(env.home, '.zprofile'), `export PATH="${env.fakeBin}:$PATH"\n`)
}

export function installCodex(env: E2EEnv, authJson = '{}'): void {
  installCodexWithNoAccount(env)
  addCodexAccount(env, authJson)
}

export function codexTrustsWorkspaceA(env: E2EEnv): void {
  fs.mkdirSync(path.join(env.home, '.codex'), { recursive: true })
  fs.writeFileSync(
    path.join(env.home, '.codex', 'config.toml'),
    `[projects.${JSON.stringify(fs.realpathSync(env.workspaces.a))}]\ntrust_level = "trusted"\n`
  )
}

export function codexAsksTrustInAFolderNobodyAnsweredFor(env: E2EEnv): void {
  fs.writeFileSync(path.join(env.home, 'fake-codex-asks-trust'), '')
}

export function installAgyWithNoAccount(env: E2EEnv): void {
  const binary = path.join(env.fakeBin, 'agy')
  fs.symlinkSync(path.join(__dirname, '..', 'fixtures', 'fake-agy.js'), binary)
  env.launchEnv.KOLOFT_AGY_CMD = binary
}

export function installAgy(env: E2EEnv): void {
  installAgyWithNoAccount(env)
  addAgyAccount(env)
}

export function signInAgyWithGoogle(env: E2EEnv, name: string): void {
  const appDir = path.join(env.userData, 'agy-homes', name, 'antigravity-cli')
  fs.mkdirSync(path.join(appDir, 'cache'), { recursive: true })
  fs.writeFileSync(
    path.join(appDir, 'cache', 'onboarding.json'),
    JSON.stringify({ onboardingComplete: true })
  )
  fs.writeFileSync(path.join(appDir, 'antigravity-oauth-token'), '{}')
}

export function writeAgyWeeklyUsage(env: E2EEnv, remaining: number): string {
  const usage = path.join(env.home, 'fake-agy-usage.json')
  fs.writeFileSync(
    usage,
    JSON.stringify({
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: remaining,
              reset_time: new Date(Date.now() + 6 * 24 * 3600 * 1000).toISOString()
            }
          ]
        }
      ]
    })
  )
  return usage
}

// AGY§5 AGY§6
export function addAgyAccount(env: E2EEnv, name = E2E_AGY_ACCOUNT): void {
  const cache = path.join(env.userData, 'agy-homes', name, 'antigravity-cli', 'cache')
  fs.mkdirSync(cache, { recursive: true })
  fs.writeFileSync(
    path.join(cache, 'onboarding.json'),
    JSON.stringify({ onboardingComplete: true })
  )
  addKeychainEntry(env, UNPACKAGED_BUILD_AGY_SVC, name, E2E_AGY_ACCOUNT_KEY)
  const file = path.join(env.userData, 'settings.json')
  const current = JSON.parse(fs.readFileSync(file, 'utf8')) as { accounts?: unknown[] }
  seedSettings(env, {
    accounts: [...(current.accounts ?? []), seededAccount(name, 'agy-home')]
  })
}

export interface AgyCall {
  pid: number
  program: string
  argv: string[]
  cwd: string
  cols: number | null
  env: Record<string, string | boolean | undefined> & { GEMINI_API_KEY: boolean }
  geminiDir: string
}

export function agyCalls(env: E2EEnv, home = env.home): AgyCall[] {
  const file = path.join(home, 'fake-agy-calls.jsonl')
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as AgyCall)
}

export interface AgyApiCall {
  method: string
  body: unknown
  authorized: boolean
}

export function agyApiCalls(env: E2EEnv, home = env.home): AgyApiCall[] {
  const file = path.join(home, 'fake-agy-api.jsonl')
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as AgyApiCall)
}

export const readsTheModelList = (c: AgyCall): boolean =>
  c.argv.find((a) => !a.startsWith('-')) === 'models'

export const agySessionCalls = (env: E2EEnv): AgyCall[] =>
  agyCalls(env).filter(
    (c) => c.argv[0]?.startsWith('--gemini_dir=') && !c.argv.includes('-p') && !readsTheModelList(c)
  )

export function ownersGemini(env: E2EEnv): string {
  return path.join(env.home, '.gemini')
}

export function agyTranscriptOf(
  env: E2EEnv,
  conversationId: string,
  geminiDir = ownersGemini(env)
): string {
  const file = path.join(
    geminiDir,
    'antigravity-cli',
    'brain',
    conversationId,
    '.system_generated',
    'logs',
    'transcript.jsonl'
  )
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

// PLATFORM§59
export function memoryPressure(env: E2EEnv, pressure: 1 | 2 | 4): void {
  fs.writeFileSync(env.launchEnv.KOLOFT_TEST_MACHINE_FILE!, JSON.stringify({ pressure }))
}

export function koloftReadMemoryPressure(env: E2EEnv, pressure: 1 | 2 | 4): boolean {
  const log = path.join(env.userData, 'machine.log')
  if (!fs.existsSync(log)) return false
  const readings = fs.readFileSync(log, 'utf8').match(/memory pressure \d/g)
  return readings?.at(-1) === `memory pressure ${pressure}`
}

// AGY§4 AGY§5
export function trustInAgy(env: E2EEnv, dir: string): void {
  const app = path.join(ownersGemini(env), 'antigravity-cli')
  fs.mkdirSync(app, { recursive: true })
  fs.writeFileSync(
    path.join(app, 'settings.json'),
    JSON.stringify({ trustedWorkspaces: [fs.realpathSync(dir)] })
  )
}

export function installAgentFor(env: E2EEnv, agent: AgentName, ws: string): void {
  if (agent === 'Codex') installCodex(env)
  if (agent === 'Antigravity') {
    installAgy(env)
    trustInAgy(env, ws)
  }
}

export function addCodexAccount(env: E2EEnv, authJson: string): void {
  const accountHome = path.join(env.userData, 'codex-homes', E2E_CODEX_ACCOUNT)
  fs.mkdirSync(accountHome, { recursive: true })
  fs.writeFileSync(path.join(accountHome, 'auth.json'), authJson, { mode: 0o600 })
  const file = path.join(env.userData, 'settings.json')
  const current = JSON.parse(fs.readFileSync(file, 'utf8')) as { accounts?: unknown[] }
  seedSettings(env, {
    accounts: [...(current.accounts ?? []), seededAccount(E2E_CODEX_ACCOUNT, 'codex-home')]
  })
}

const NO_APPS_CONNECTED_IN_CHATGPT = 'features.apps = false\nfeatures.plugins = false\n'

// CODEX§15
export function installRealCodexWithNoConnectedApps(
  env: E2EEnv,
  codex: string,
  config: string
): void {
  const home = path.join(env.home, '.codex')
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(path.join(home, 'config.toml'), `${NO_APPS_CONNECTED_IN_CHATGPT}${config}`)
  const wrapper = path.join(env.fakeBin, 'codex')
  fs.writeFileSync(
    wrapper,
    `#!/bin/sh\n` +
      `if [ "$1" = "login" ] && [ "$2" != "status" ] && [ "$2" != "--device-auth" ]; then\n` +
      `  shift\n  exec '${codex}' login --device-auth "$@"\nfi\n` +
      `exec '${codex}' --disable apps --disable plugins "$@"\n`,
    { mode: 0o755 }
  )
  env.launchEnv.KOLOFT_CODEX_CMD = wrapper
  env.launchEnv.CODEX_HOME = home
}

const A_REFRESH_TOKEN_CODEX_CANNOT_SPEND = 'copied-without-its-refresh-token'

// CODEX§15 CODEX§16
export function installRealCodexOnACopiedLoginThatCannotRefresh(
  env: E2EEnv,
  codex: string,
  authJsonFile: string,
  config: string
): void {
  const login = JSON.parse(fs.readFileSync(authJsonFile, 'utf8')) as {
    tokens?: Record<string, unknown> | null
  }
  if (login.tokens) login.tokens.refresh_token = A_REFRESH_TOKEN_CODEX_CANNOT_SPEND
  installRealCodexWithNoConnectedApps(env, codex, config)
  addCodexAccount(env, JSON.stringify(login, null, 2))
}

export function codexMissingWhoseCheckAnswersOnlyWhenLetGo(env: E2EEnv): () => void {
  const gate = path.join(env.home, 'codex-check-may-answer')
  const binary = path.join(env.fakeBin, 'codex')
  fs.writeFileSync(binary, `#!/bin/sh\nwhile [ ! -f '${gate}' ]; do sleep 0.05; done\nexit 1\n`, {
    mode: 0o755
  })
  env.launchEnv.KOLOFT_CODEX_CMD = binary
  return () => fs.writeFileSync(gate, '')
}

export function setGuestLimit(env: E2EEnv, limit: number): void {
  env.launchEnv.KOLOFT_BROWSER_GUEST_LIMIT = String(limit)
}

export function setGithubFixture(env: E2EEnv, repos: GithubFixture): void {
  env.launchEnv.KOLOFT_GITHUB_FIXTURE = JSON.stringify(repos)
}

export interface FakeGhCheck {
  name: string
  bucket: 'pass' | 'fail' | 'pending' | 'skipping' | 'cancel'
  link: string
  workflow: string
}

export const GH_SIGNED_OUT = 4

export interface FakeGhItem {
  number: number
  title: string
  url: string
  updatedAt: string
  headRefName?: string
  isCrossRepository?: boolean
}

export function fakeGhEnvFile(env: E2EEnv): string {
  return path.join(env.home, 'fake-gh-env.txt')
}

export const GIT_ACCOUNT_KEYCHAIN_SERVICE = 'koloft-dev-git-github.com'

export function seedGitAccount(
  env: E2EEnv,
  login: string,
  token: string,
  picks: string[] = []
): void {
  addKeychainEntry(env, GIT_ACCOUNT_KEYCHAIN_SERVICE, login, token)
  const file = path.join(env.userData, 'settings.json')
  const current = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    gitAccounts?: unknown[]
    gitPicks?: unknown[]
  }
  const accounts = current.gitAccounts ?? []
  seedSettings(env, {
    gitAccounts: [
      ...accounts,
      {
        host: 'github.com',
        login,
        id: 4200 + accounts.length,
        name: login,
        default: accounts.length === 0,
        status: 'ok',
        addedAt: 1 + accounts.length
      }
    ],
    gitPicks: [
      ...(current.gitPicks ?? []),
      ...picks.map((ws) => ({
        repo: fs.realpathSync(path.join(ws, '.git')),
        host: 'github.com',
        login
      }))
    ]
  })
}

export function installFakeGh(
  env: E2EEnv,
  answer: {
    checks?: FakeGhCheck[]
    failedLog?: string
    exitCode?: number
    issues?: FakeGhItem[]
    prs?: FakeGhItem[]
    questionsGoTo?: string
  }
): void {
  const checks = path.join(env.home, 'fake-gh-checks.json')
  const log = path.join(env.home, 'fake-gh-log.txt')
  const issues = path.join(env.home, 'fake-gh-issues.json')
  const prs = path.join(env.home, 'fake-gh-prs.json')
  fs.writeFileSync(checks, JSON.stringify(answer.checks ?? []))
  fs.writeFileSync(log, answer.failedLog ?? '')
  fs.writeFileSync(issues, JSON.stringify(answer.issues ?? []))
  fs.writeFileSync(prs, JSON.stringify(answer.prs ?? []))
  fs.writeFileSync(
    path.join(env.fakeBin, 'gh'),
    `#!/bin/sh\n` +
      `printf '%s\\n' "$*" >> ${JSON.stringify(path.join(env.home, 'fake-gh-calls.txt'))}\n` +
      `printf 'GH_TOKEN=%s GH_ENTERPRISE_TOKEN=%s GH_HOST=%s args=%s\\n' "$GH_TOKEN" "$GH_ENTERPRISE_TOKEN" "$GH_HOST" "$*" >> ${JSON.stringify(fakeGhEnvFile(env))}\n` +
      (answer.exitCode
        ? `echo "To get started with GitHub CLI, please run:  gh auth login" >&2; exit ${answer.exitCode}\n`
        : '') +
      `case "$1 $2" in\n` +
      (answer.questionsGoTo
        ? `  "api graphql") exec curl -s -i --noproxy '*' -H "X-Token: $GH_TOKEN" --data-binary "$5" ${JSON.stringify(answer.questionsGoTo)};;\n`
        : '') +
      `  "pr checks") cat ${JSON.stringify(checks)}; exit 0;;\n` +
      `  "run view") cat ${JSON.stringify(log)}; exit 0;;\n` +
      `  "issue list") cat ${JSON.stringify(issues)}; exit 0;;\n` +
      `  "pr list") cat ${JSON.stringify(prs)}; exit 0;;\n` +
      `esac\n` +
      `echo "fake gh answers only pr checks, run view, issue list and pr list: $*" >&2\n` +
      `exit 1\n`,
    { mode: 0o755 }
  )
}

const REAL_GH = process.env.KOLOFT_SMOKE_GH ?? ''
export const HAVE_REAL_GH = fs.existsSync(REAL_GH)
export const NEEDS_REAL_GH =
  'set KOLOFT_SMOKE_GH (absolute path of a gh signed in to github.com; only its read-only `pr checks` and `run view` are let through)'

// PLATFORM§32
export function installRealGhThatOnlyReads(env: E2EEnv): void {
  fs.writeFileSync(
    path.join(env.fakeBin, 'gh'),
    `#!/bin/sh\n` +
      `case "$1 $2" in\n` +
      `  "pr checks"|"run view") HOME=${JSON.stringify(os.userInfo().homedir)} exec ${JSON.stringify(REAL_GH)} "$@";;\n` +
      `esac\n` +
      `echo "this gh only reads checks and logs: $*" >&2\n` +
      `exit 1\n`,
    { mode: 0o755 }
  )
}

export function writeGitIdentity(home: string): void {
  fs.writeFileSync(
    path.join(home, '.gitconfig'),
    '[user]\n\temail = e2e@koloft.test\n\tname = koloft-e2e\n'
  )
}

export function installGhForWorkspaceA(
  env: E2EEnv,
  prints: string,
  issueCreatePrints = prints
): string {
  setGithubFixture(env, { [env.workspaces.a]: { owner: 'acme', repo: 'app' } })
  const log = path.join(env.home, 'gh-calls.txt')
  fs.writeFileSync(
    path.join(env.fakeBin, 'gh'),
    `#!/bin/sh\necho "$*" >> ${JSON.stringify(log)}\n` +
      `if [ "$1 $2" = "issue create" ]; then echo '${issueCreatePrints}'; else echo '${prints}'; fi\n`,
    { mode: 0o755 }
  )
  return log
}

// PLATFORM§2
export function writeClaudeWrapper(env: E2EEnv, name = 'koloft-e2e-wrapper'): string {
  const file = path.join(env.fakeBin, name)
  fs.writeFileSync(
    file,
    `#!/usr/bin/env bash\n` +
      `printf '%s\\n' "$*" >> "${env.wrapperCalls}"\n` +
      `export PATH="${env.shimDir}:${env.fakeBin}:$PATH"\n` +
      `hash -r\n` +
      `exec claude "$@"\n`,
    { mode: 0o755 }
  )
  fs.chmodSync(file, 0o755)
  return name
}
