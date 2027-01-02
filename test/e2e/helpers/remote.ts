import { execFileSync, spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Page } from '@playwright/test'
import { expect, launchApp } from './app'
import {
  agyApiCalls,
  agyCalls,
  agyTranscriptOf,
  installAgy,
  installCodex,
  killEveryProcessNaming,
  type AgyApiCall,
  type AgyCall,
  type E2EEnv
} from './env'
import {
  type AgentName,
  centerTerm,
  encodeCwd,
  hookContextsIn,
  killSession,
  processAlive,
  readAllCalls,
  runIn,
  terminalText,
  termIds,
  transcriptFile,
  waitBooted
} from './p1'
import { CODEX_HOOK_OUTPUT_LOG, codexPromptContexts, type CodexHookOutput } from './codex'
import {
  PLAYWRIGHT_CLI_JS_UNDER_ITS_FOLDER,
  PLAYWRIGHT_CLI_UNDER_KOLOFT_HOME
} from '../../../src/main/remote/playwrightCli'
import { REMOTE_LAST_LOOK_FILE } from '../../../src/main/remote/paths'
import { TAB_ID_ENV, TAB_PASS_ENV } from '../../../src/main/tabPass'
import type { BackendId } from '../../../src/shared/types'
import type { AgentHeartbeat } from '../../../src/core/agent/agentsMain'
import { identityOf } from '../../../src/shared/sessionBackend'

export const REMOTE_HOST = 'devbox'

export function machineHome(env: E2EEnv): string {
  return path.join(env.home, 'fake-ssh', 'machine')
}

export function remoteDir(env: E2EEnv): string {
  return path.join(machineHome(env), 'proj')
}

export function remoteKey(env: E2EEnv): string {
  return `ssh://${REMOTE_HOST}${remoteDir(env)}`
}

export const REMOTE_WS_NAME = 'proj'

export function stateDir(env: E2EEnv): string {
  return path.join(env.home, 'fake-ssh')
}

export function mirrorProjectsRoot(env: E2EEnv): string {
  return path.join(env.userData, 'remote', REMOTE_HOST, 'projects')
}

export function mirrorProjectDir(env: E2EEnv): string {
  return path.join(mirrorProjectsRoot(env), encodeCwd(remoteDir(env)))
}

export interface SshCall {
  argv: string[]
  phase: 'start' | 'held' | 'end'
  exit?: number
  cols?: number | null
  ts: number
}

export function sshCalls(env: E2EEnv): SshCall[] {
  const file = path.join(stateDir(env), 'log')
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as SshCall]
      } catch {
        return []
      }
    })
}

const SCRIPT_SENT_AS_BASE64 =
  /^(?:echo [a-z-]+; )?sh -c '(?:echo [a-z-]+; )?eval "\$\(printf %s "\$0" \| base64 -d\)"' ([A-Za-z0-9+/=]+)$/

export function remoteCommandText(argv: string[]): string {
  const sent = argv[argv.length - 1] ?? ''
  const encoded = SCRIPT_SENT_AS_BASE64.exec(sent)
  return encoded ? Buffer.from(encoded[1], 'base64').toString('utf8') : sent
}

export function sshCommands(env: E2EEnv, phase: SshCall['phase'] = 'start'): string[] {
  return sshCalls(env)
    .filter((c) => c.phase === phase)
    .map((c) => remoteCommandText(c.argv))
}

export function heartbeatsAnsweredAsking(env: E2EEnv, piece: AgentHeartbeat): number {
  return sshCommands(env, 'end').filter((c) => c.includes(piece.shell)).length
}

export function tabScriptAttaches(env: E2EEnv): number {
  return sshCommands(env).filter((c) => /tabs\/[^"]+\.sh"?\s+attach/.test(c)).length
}

export function tmuxName(id: string): string {
  return `k-${id}`
}

export function killLines(env: E2EEnv, id: string): string[] {
  return sshCommands(env).filter((c) => c.includes(`kill-session -t ${tmuxName(id)}`))
}

export function rsyncCalls(env: E2EEnv): string[][] {
  const file = path.join(stateDir(env), 'rsync-log')
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [(JSON.parse(l) as { argv: string[] }).argv]
      } catch {
        return []
      }
    })
}

export function codexServerAlive(env: E2EEnv, tabId: string): boolean {
  return execFileSync('ps', ['-eo', 'command='], { encoding: 'utf8' })
    .split('\n')
    .some(
      (line) => line.includes('--listen') && line.includes(machineHome(env)) && line.includes(tabId)
    )
}

export function liveTmuxSessions(env: E2EEnv): string[] {
  const dir = path.join(stateDir(env), 'alive')
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter((name) => {
    try {
      process.kill(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')).pid as number, 0)
      return true
    } catch {
      return false
    }
  })
}

export function breakConnection(env: E2EEnv): void {
  fs.writeFileSync(path.join(stateDir(env), 'hb-fail'), '')
}

export function breakLinkOnCallsNaming(
  env: E2EEnv,
  text: string,
  from: number,
  long: number
): void {
  fs.rmSync(path.join(stateDir(env), 'link-breaks-counted'), { force: true })
  fs.writeFileSync(
    path.join(stateDir(env), 'link-breaks'),
    JSON.stringify({ onCallsNaming: text, from, long })
  )
}

export function linksBrokenSoFar(env: E2EEnv): number {
  const counted = path.join(stateDir(env), 'link-breaks-counted')
  return fs.existsSync(counted) ? fs.statSync(counted).size : 0
}

export function holdCallsNamingAllOf(env: E2EEnv, ...calls: string[][]): void {
  fs.writeFileSync(path.join(stateDir(env), 'calls-held'), JSON.stringify(calls))
}

export function holdNoCallBesidesThoseAlreadyHeld(env: E2EEnv): void {
  holdCallsNamingAllOf(env)
}

export function letHeldCallsThrough(env: E2EEnv): void {
  fs.rmSync(path.join(stateDir(env), 'calls-held'), { force: true })
}

export function everyHeartbeatTakes(env: E2EEnv, takeMs: number): void {
  fs.writeFileSync(
    path.join(stateDir(env), 'slow-calls'),
    JSON.stringify({ onCallsNaming: REMOTE_LAST_LOOK_FILE, takeMs })
  )
}

export function makeConnectingHang(env: E2EEnv): void {
  fs.writeFileSync(path.join(stateDir(env), 'connecting-hangs'), '')
}

export function letNewConnectionsThrough(env: E2EEnv): void {
  fs.rmSync(path.join(stateDir(env), 'connecting-hangs'), { force: true })
}

export function aHeartbeatHangsConnecting(env: E2EEnv): boolean {
  return sshCommands(env, 'held').some((c) => c.includes(REMOTE_LAST_LOOK_FILE))
}

export function aHeldTabScriptIsOver(env: E2EEnv): boolean {
  return fs.existsSync(path.join(stateDir(env), 'held-tab-script-over'))
}

export function dropTabLinkWhileItsSessionDies(env: E2EEnv, pid: number): void {
  fs.writeFileSync(path.join(stateDir(env), 'tab-link-drop'), '')
  killSession(pid, env)
}

export function tmuxClientsOf(tmuxName: string): number[] {
  const lines = execFileSync('ps', ['-eo', 'pid=,command='], { encoding: 'utf8' }).split('\n')
  const named = new RegExp(`fake-tmux\\.js .*-[st] ${tmuxName}(\\s|$)`)
  return lines.filter((l) => named.test(l)).map((l) => Number(l.trim().split(/\s+/)[0]))
}

const tmuxOnTheMachine = (env: E2EEnv): string =>
  path.join(machineHome(env), '.local', 'bin', 'tmux')

const asSshRunsIt = (env: E2EEnv): NodeJS.ProcessEnv => ({
  ...process.env,
  KOLOFT_FAKE_SSH_STATE: stateDir(env)
})

export function aTmuxClientStaysAttached(env: E2EEnv, tmuxName: string): () => void {
  const client = spawn(tmuxOnTheMachine(env), ['-L', 'koloft', 'attach', '-t', tmuxName], {
    env: asSshRunsIt(env),
    stdio: ['pipe', 'ignore', 'ignore']
  })
  return () => void client.kill('SIGKILL')
}

export function tabTheTmuxSessionIsIn(env: E2EEnv, tmuxName: string): string {
  const args = ['-L', 'koloft', 'show-environment', '-t', tmuxName, TAB_ID_ENV]
  const said = execFileSync(tmuxOnTheMachine(env), args, {
    env: asSshRunsIt(env),
    encoding: 'utf8'
  })
  return said.trim().slice(TAB_ID_ENV.length + 1)
}

export function anotherKoloftTakesTheTmuxSession(env: E2EEnv, tmuxName: string): () => void {
  const keys = path.join(stateDir(env), 'keys-of-another-koloft')
  const its = { [TAB_ID_ENV]: 'pty-of-another-koloft', [TAB_PASS_ENV]: '9'.repeat(64) }
  fs.writeFileSync(
    keys,
    Object.entries(its)
      .map(([name, value]) => `set-environment -t ${tmuxName} ${name} ${value}\n`)
      .join('')
  )
  execFileSync(tmuxOnTheMachine(env), ['-L', 'koloft', 'source-file', keys], {
    env: asSshRunsIt(env)
  })
  return aTmuxClientStaysAttached(env, tmuxName)
}

export function dropTabLinkWhileItsSessionLives(env: E2EEnv, tmuxName: string): void {
  fs.writeFileSync(path.join(stateDir(env), 'tab-link-drop'), '')
  for (const pid of tmuxClientsOf(tmuxName)) process.kill(pid, 'SIGKILL')
}

export function tmuxClientsOnTheMachine(env: E2EEnv): number[] {
  const clients = path.join(stateDir(env), 'tmux-clients')
  if (!fs.existsSync(clients)) return []
  return fs
    .readdirSync(clients)
    .map((name) => Number(name.split('.').at(-1)))
    .filter(processAlive)
}

export function anotherKoloftAttachesToEverySession(env: E2EEnv): void {
  for (const pid of tmuxClientsOnTheMachine(env)) process.kill(pid, 'SIGUSR2')
}

export function holdMirrorPullsBack(env: E2EEnv): void {
  fs.writeFileSync(path.join(stateDir(env), 'mirror-hold'), '')
}

export function makeCopiesHang(env: E2EEnv): void {
  fs.writeFileSync(path.join(stateDir(env), 'copies-hang'), '')
}

export function letCopiesThrough(env: E2EEnv): void {
  fs.rmSync(path.join(stateDir(env), 'copies-hang'), { force: true })
}

export function copiesOfTheSessionFilesStarted(env: E2EEnv): number {
  return rsyncCalls(env).filter((argv) => argv.some((a) => a.endsWith(':.claude/projects/'))).length
}

export function theMachineWantsAPassword(
  env: E2EEnv,
  thePersonTypes: 'a wrong one' | 'the right one'
): void {
  fs.writeFileSync(path.join(stateDir(env), 'wants-a-password'), thePersonTypes)
}

export function healConnection(env: E2EEnv): void {
  for (const broken of ['hb-fail', 'link-breaks'])
    fs.rmSync(path.join(stateDir(env), broken), { force: true })
}

export function setNextRemoteSessionTitle(env: E2EEnv, title: string): void {
  fs.writeFileSync(path.join(machineHome(env), 'fake-claude-next-title'), title)
}

export function remoteStatuslineOut(env: E2EEnv): string | null {
  const f = path.join(machineHome(env), 'fake-claude-statusline.out')
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null
}

export async function addRemoteWorkspace(
  page: Page,
  env: E2EEnv
): Promise<{ code: string; path?: string }> {
  return page.evaluate(
    (p) => window.api.workspace.add(p) as Promise<{ code: string; path?: string }>,
    remoteKey(env)
  )
}

export function seedRemoteWorkspace(env: E2EEnv): void {
  const file = path.join(env.userData, 'layout.json')
  const layout = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    workspaces: { path: string }[]
  }
  layout.workspaces.push({ path: remoteKey(env) })
  fs.writeFileSync(file, JSON.stringify(layout, null, 2))
}

export function writeExec(file: string, body: string): void {
  fs.writeFileSync(file, body, { mode: 0o755 })
  fs.chmodSync(file, 0o755)
}

export function installFakeRemote(env: E2EEnv): void {
  const state = stateDir(env)
  const machine = machineHome(env)
  // PLATFORM§35
  const binAheadOfHomebrewTmuxOnRemotePathLine = path.join(machine, '.local', 'bin')
  for (const d of [
    state,
    binAheadOfHomebrewTmuxOnRemotePathLine,
    machine,
    remoteDir(env),
    path.join(machine, '.koloft')
  ]) {
    fs.mkdirSync(d, { recursive: true })
  }

  const nodeBin = process.execPath
  const nodeDir = path.dirname(nodeBin)

  fs.writeFileSync(
    path.join(state, 'config.json'),
    JSON.stringify({
      machine,
      bin: binAheadOfHomebrewTmuxOnRemotePathLine,
      nodeDir,
      log: path.join(state, 'log'),
      rsyncLog: path.join(state, 'rsync-log'),
      claudeCalls: env.claudeCalls,
      scratchpadBase: env.scratchpadBase
    })
  )

  const fixtures = path.join(__dirname, '..', 'fixtures')
  const shim = (script: string): string =>
    `#!/bin/sh\nexec ${JSON.stringify(nodeBin)} ${JSON.stringify(path.join(fixtures, script))} "$@"\n`

  // PLATFORM§2
  for (const dir of [env.fakeBin, env.shimDir]) {
    writeExec(path.join(dir, 'ssh'), shim('fake-ssh.js'))
    writeExec(path.join(dir, 'rsync'), shim('fake-rsync.js'))
  }
  writeExec(path.join(binAheadOfHomebrewTmuxOnRemotePathLine, 'tmux'), shim('fake-tmux.js'))
  writeExec(path.join(binAheadOfHomebrewTmuxOnRemotePathLine, 'rsync'), shim('fake-rsync.js'))
  fs.copyFileSync(
    path.join(fixtures, 'fake-claude.js'),
    path.join(binAheadOfHomebrewTmuxOnRemotePathLine, 'claude')
  )
  fs.chmodSync(path.join(binAheadOfHomebrewTmuxOnRemotePathLine, 'claude'), 0o755)

  const nodeWhereEnsureShLooksSoItNeverReachesForCurlOrSudo = path.join(
    machine,
    '.koloft',
    'node',
    'bin'
  )
  fs.mkdirSync(nodeWhereEnsureShLooksSoItNeverReachesForCurlOrSudo, { recursive: true })
  writeExec(
    path.join(nodeWhereEnsureShLooksSoItNeverReachesForCurlOrSudo, 'node'),
    `#!/bin/sh\nexec ${JSON.stringify(nodeBin)} "$@"\n`
  )
  const playwrightCliTheWrapperFindsSoItNeverReachesForNpm = path.dirname(
    path.join(
      machine,
      '.koloft',
      PLAYWRIGHT_CLI_UNDER_KOLOFT_HOME,
      PLAYWRIGHT_CLI_JS_UNDER_ITS_FOLDER
    )
  )
  fs.mkdirSync(path.dirname(playwrightCliTheWrapperFindsSoItNeverReachesForNpm), {
    recursive: true
  })
  // PLATFORM§62
  fs.rmSync(playwrightCliTheWrapperFindsSoItNeverReachesForNpm, { force: true, recursive: true })
  fs.symlinkSync(
    path.dirname(require.resolve('@playwright/cli/package.json')),
    playwrightCliTheWrapperFindsSoItNeverReachesForNpm
  )

  env.launchEnv.KOLOFT_FAKE_SSH_STATE = state
}

// AGY§3 AGY§5
export function installRemoteAgy(env: E2EEnv): void {
  const bin = path.join(machineHome(env), '.local', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.copyFileSync(path.join(__dirname, '..', 'fixtures', 'fake-agy.js'), path.join(bin, 'agy'))
  fs.chmodSync(path.join(bin, 'agy'), 0o755)
  const settings = path.join(machineHome(env), '.gemini', 'antigravity-cli', 'settings.json')
  fs.mkdirSync(path.dirname(settings), { recursive: true })
  fs.writeFileSync(settings, JSON.stringify({ trustedWorkspaces: [remoteDir(env)] }))
}

export function machineAgyCalls(env: E2EEnv): AgyCall[] {
  return agyCalls(env, machineHome(env)).filter(
    (c) => !c.argv.includes('-p') && !c.argv.includes('--version')
  )
}

export function machineAgyGotToldByItsUser(env: E2EEnv): string[] {
  const gemini = path.join(machineHome(env), '.gemini')
  const brain = path.join(gemini, 'antigravity-cli', 'brain')
  if (!fs.existsSync(brain)) return []
  return fs.readdirSync(brain).flatMap((id) =>
    agyTranscriptOf(env, id, gemini)
      .split('\n')
      .filter((line) => line.includes('"type":"USER_INPUT"'))
      .map((line) => (JSON.parse(line) as { content: string }).content)
      .map((said) => /<USER_REQUEST>\n([\s\S]*?)\n<\/USER_REQUEST>/.exec(said)?.[1] ?? said)
  )
}

// ADR-0071
export async function itsFirstMessageIsInThere(
  env: E2EEnv,
  backend: BackendId,
  message: string
): Promise<void> {
  if (backend === 'codex') return
  const got = (): (string | null | undefined)[] =>
    backend === 'claude'
      ? readAllCalls(env).map((c) => c.firstPrompt)
      : machineAgyGotToldByItsUser(env)
  await expect
    .poll(() => got().some((text) => text?.includes(message)), { timeout: 60_000 })
    .toBe(true)
}

// ADR-0071
export function noCommandLineOnTheMachineHolds(env: E2EEnv, message: string): void {
  const tmux = fs.readFileSync(path.join(stateDir(env), 'tmux-log'), 'utf8').split('\n')
  const agents = [
    ...readAllCalls(env).filter((c) => c.cwd.startsWith(machineHome(env))),
    ...agyCalls(env, machineHome(env))
  ]
  const ran = [
    ...sshCommands(env),
    ...tmux.filter(Boolean).map((argv) => (JSON.parse(argv) as string[]).join(' ')),
    ...agents.map((c) => c.argv.join(' '))
  ]
  expect(agents).not.toEqual([])
  expect(ran.some((line) => line.includes('new-session'))).toBe(true)
  const words = message.split('\n').filter(Boolean)
  expect(ran.filter((line) => words.some((w) => line.includes(w)))).toEqual([])
}

export function machineAgyApiCalls(env: E2EEnv): AgyApiCall[] {
  return agyApiCalls(env, machineHome(env))
}

export async function agyReady(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        for (const id of await termIds(page))
          if ((await terminalText(page, id)).includes('Antigravity CLI')) return true
        return false
      },
      { timeout: 90_000 }
    )
    .toBe(true)
}

export const itsFirstTurnHasEndedOnItsRow = (page: Page, tabId: string): Promise<void> =>
  expect(page.locator(`.ws .ws-tab[data-tab-id="${tabId}"] .ws-tab-unread`)).toHaveCount(1, {
    timeout: 60_000
  })

export async function boundRemoteSession(
  page: Page,
  backend: BackendId,
  host = REMOTE_HOST
): Promise<{ tabId: string; id: string }> {
  let found: { tabId: string; id: string } | undefined
  await expect
    .poll(
      async () => {
        const all = await page.evaluate(() => window.api.sessions.list())
        const s = all.find(
          (x) =>
            x.backendId === backend &&
            identityOf(x.sessionId)?.sourceId === host &&
            x.alive &&
            x.nativeSessionId
        )
        found = s && { tabId: s.tabId, id: s.nativeSessionId! }
        return !!found
      },
      { timeout: 60_000 }
    )
    .toBe(true)
  return found!
}

export const MAC_CODEX_ACCESS_TOKEN = 'mac-access-token-for-the-machine'

export function installCodexOnFakeRemote(env: E2EEnv): void {
  installCodex(
    env,
    JSON.stringify({ tokens: { access_token: MAC_CODEX_ACCESS_TOKEN, account_id: 'mac-account' } })
  )
  const bin = path.join(machineHome(env), '.local', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  writeExec(
    path.join(bin, 'codex'),
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(__dirname, '..', 'fixtures', 'fake-codex.js'))} "$@"\n`
  )
}

export function machineCodexLog<T>(env: E2EEnv, name: string): T[] {
  const file = path.join(machineHome(env), name)
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as T]
      } catch {
        return []
      }
    })
}

export function machineClaudeTranscript(env: E2EEnv, sessionId: string): string {
  return transcriptFile(machineHome(env), fs.realpathSync(remoteDir(env)), sessionId)
}

export function promptContextsOnTheMachine(
  env: E2EEnv,
  backend: Exclude<BackendId, 'agy'>,
  claudeSessionId: string
): string[] {
  return backend === 'codex'
    ? codexPromptContexts(machineCodexLog<CodexHookOutput>(env, CODEX_HOOK_OUTPUT_LOG))
    : hookContextsIn(machineClaudeTranscript(env, claudeSessionId))
}

export type OtherAgentName = Exclude<AgentName, 'Claude'>

export const OTHER_AGENTS_ON_THE_MACHINE: {
  label: OtherAgentName
  install: (env: E2EEnv) => void
  bound?: (page: Page) => Promise<unknown>
}[] = [
  { label: 'Codex', install: installCodexOnFakeRemote },
  {
    label: 'Antigravity',
    install: (env) => {
      installAgy(env)
      installRemoteAgy(env)
    },
    bound: async (page) => {
      await agyReady(page)
      await runIn(page, centerTerm(page), 'first words')
      const bound = await boundRemoteSession(page, 'agy')
      await itsFirstTurnHasEndedOnItsRow(page, bound.tabId)
      return bound
    }
  }
]

export function dropTmuxPassthrough(env: E2EEnv): void {
  fs.writeFileSync(path.join(stateDir(env), 'no-passthrough'), '')
}

export async function launchWithRemote(
  env: E2EEnv
): Promise<{ app: ElectronApplication; page: Page }> {
  installFakeRemote(env)
  const app = await launchApp(env)
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await waitBooted(page)
  return { app, page }
}

export function killFakeRemote(env: E2EEnv): void {
  killEveryProcessNaming(stateDir(env))
}
