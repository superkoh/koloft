import { spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { NO_USABLE_ACCOUNT } from '@shared/accountUsage'
import type { SessionEvent } from '@shared/sessionEvent'
import { docsWritingOn } from '@plugins/docs-writing/api'
import { saidFile, seedHandedOverOwnerWords } from '../../../src/main/hookFiles'
import {
  leaveBesideFirstPrompt,
  writeConductorMarker
} from '../../../src/agents/claude/main/claudeHooks'
import type { StatuslinePaths } from '../../../src/main/statuslineParts'
import {
  writeStandingFiles,
  type StandingInstructions
} from '../../../src/main/standingInstructions'
import { AgySessions, type AgySessionDeps } from '../../../src/agents/agy/main/agySessions'
import { ClaudeBackend, type ClaudeBackendDeps } from '../../../src/agents/claude/main/backend'
import type { MachineAccount } from '../../../src/agents/claude/main/claudeLaunch'
import type { ClaudeProgram } from '../../../src/agents/claude/main/claudeProgram'
import { claudeProgramWithNoVersionList } from './claudeProgramWithNoVersionList'
import { CodexSessions, type CodexSessionDeps } from '../../../src/agents/codex/main/codexSessions'
import { SessionRuntime } from '../../../src/core/agent/sessionRuntime'
import { BackgroundFile } from '../../../src/main/backgroundFile'
import { GithubRepos } from '../../../src/main/githubRepos'
import type { RemoteTab } from '../../../src/main/host/host'
import { Hosts } from '../../../src/main/host/hosts'
import { localHost } from '../../../src/main/host/localHost'
import type { Machine } from '../../../src/main/host/machine'
import { signInThroughATabThatCanAskFirst, SshHost } from '../../../src/main/host/sshHost'
import { answerOf, type BytesResult } from '../../../src/main/remote/ssh'
import { tabPushed } from '../../../src/main/remote/launch'
import type { UpdateSwitches } from '../../../src/main/remote/gitAccounts'
import type { OwnCopyWanted } from '../../../src/main/remote/ownCopy'
import { keepSkillsIn } from '../../../src/main/agentPlugin'
import { startToolShimAsKoloftDoes as startToolShim } from './agentShims'
import { standInMachine, type MachineSaid } from './standInMachine'
import { worktreesOfOneAgent } from './worktreesOfOneAgent'
import { STORED_SESSIONS_UNWIRED } from './storedSessionsUnwired'
import { THE_OWNER_AGREED_TO_EVERY_PROJECT } from './projectSettingsAnswers'
import { NO_VERSION_LIST } from './noVersionList'

export const MACHINE = 'devbox'
export const MACHINE_PACKAGE = 'm-0000000000000000'
export const MACHINE_FOLDER = '/home/me/proj'
export const ON_THE_MACHINE = `ssh://${MACHINE}${MACHINE_FOLDER}`
export const LOGIN_PATH_ON_THE_MACHINE = '/opt/login-shell/bin:/home/linuxbrew/.linuxbrew/bin'

export interface World {
  home: string
  repo: string
  regDir: string
  userData: string
  controlDir: string
  instructionsOf?: (workspace: string) => string[]
  gone(): Promise<void>
}

export function makeWorld(): World {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-agent-tabs-')))
  const homeBefore = process.env.HOME
  process.env.HOME = home
  const world = {
    home,
    repo: path.join(home, 'repo'),
    regDir: path.join(home, 'hook-sessions'),
    userData: path.join(home, 'userData'),
    controlDir: path.join(home, 'ssh-control')
  }
  for (const dir of [world.repo, world.regDir, world.userData]) fs.mkdirSync(dir)
  return {
    ...world,
    gone: async () => {
      try {
        await BackgroundFile.whenAllWritten()
      } finally {
        process.env.HOME = homeBefore
        fs.rmSync(home, { recursive: true, force: true })
      }
    }
  }
}

const SESSION_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
const ONE_TIME_TOKEN = /(--csrf_token=|ANTIGRAVITY_SERVER_CSRF_TOKEN=')[0-9a-f]{48}/g
const TAB_PASS = /KOLOFT_TAB_PASS=[A-Za-z0-9_-]+/g
const TOOL_FOLDER_OF_ONE_TAB = /\d+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

export const sameOnEveryRun = (text: string, world: World): string =>
  text
    .replaceAll(world.home, '<home>')
    .replace(TOOL_FOLDER_OF_ONE_TAB, '<tool folder of this tab>')
    .replace(SESSION_ID, '<session id>')
    .replace(ONE_TIME_TOKEN, '$1<token>')
    .replace(TAB_PASS, 'KOLOFT_TAB_PASS=<pass>')

export function filesUnder(dir: string): string {
  if (!fs.existsSync(dir)) return ''
  return fs
    .readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .sort()
    .map((rel) => path.join(dir, rel))
    .filter((p) => fs.statSync(p).isFile())
    .map((p) => `=== file ${path.basename(p)} ===\n${fs.readFileSync(p, 'utf8')}`)
    .join('\n')
}

export const standInForKoloftsPrompt = (backend: string): string =>
  `<Koloft's "prompt" for ${backend}>`

type SshRun = (cmd: string, opts?: { timeoutMs?: number; input?: Buffer }) => Promise<BytesResult>

const SCRIPT_IT_CARRIES = / ([A-Za-z0-9+/]+={0,2})$/

function readableCommand(cmd: string, input?: Buffer): string {
  const script = SCRIPT_IT_CARRIES.exec(cmd)
  const text = script
    ? `${cmd.slice(0, script.index)} <base64 of the script below>\n${Buffer.from(script[1], 'base64').toString('utf8')}`
    : cmd
  return input ? `${text}\n--- its stdin ---\n${input.toString('utf8')}` : text
}

export function shellOnThisMacAsTheMachine(
  machineHome: () => string,
  loginShell: () => string,
  environmentSetBySshd: () => Record<string, string> = () => ({})
): SshRun {
  return (cmd, opts) =>
    new Promise((resolve) => {
      const c = spawn(loginShell(), ['-c', cmd], {
        env: { HOME: machineHome(), PATH: '/usr/bin:/bin', ...environmentSetBySshd() },
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe']
      })
      const out: Buffer[] = []
      let err = ''
      c.stdout.on('data', (d: Buffer) => out.push(d))
      c.stderr.on('data', (d: Buffer) => (err += String(d)))
      c.on('close', (code) =>
        resolve({ code, stdout: answerOf(cmd, Buffer.concat(out)), stderr: err })
      )
      c.stdin.on('error', () => {})
      c.stdin.end(opts?.input)
    })
}

export interface RecordedSsh {
  ran: string[]
  run: SshRun
}

export function recordingSsh(
  answer: (readable: string) => Partial<BytesResult> = () => ({})
): RecordedSsh {
  const ran: string[] = []
  return {
    ran,
    run: async (cmd, opts) => {
      const readable = readableCommand(cmd, opts?.input)
      ran.push(readable)
      return { code: 0, stdout: Buffer.from(''), stderr: '', ...answer(readable) }
    }
  }
}

export interface TabStarted {
  id: string
  typedLine?: string
  executable?: string
  argv?: string[]
  shell?: string
  cwd: string
  setupCommand?: string
  processEnv?: NodeJS.ProcessEnv
  extraEnv?: Record<string, string | undefined>
  envSetForThisTab?: Record<string, string>
}

interface PtyCreateArgs {
  id?: string
  launchCommand?: string | ((id: string) => string)
  koloftShim: boolean | { hookSettings(tabId: string): string | undefined }
  executable?: string
  argv?: string[]
  shell?: string
  cwd: string
  setupCommand?: string
  processEnv?: NodeJS.ProcessEnv
  extraEnv?: Record<string, string | undefined>
  envSetForThisTab?: Record<string, string>
}

export function recordingPty(tabId: string): { started: TabStarted[]; pty: unknown } {
  const started: TabStarted[] = []
  return {
    started,
    pty: {
      nextId: () => tabId,
      create: (args: PtyCreateArgs) => {
        const id = args.id ?? tabId
        const typedLine =
          typeof args.launchCommand === 'function' ? args.launchCommand(id) : args.launchCommand
        if (typeof args.koloftShim === 'object') args.koloftShim.hookSettings(id)
        started.push({
          id,
          typedLine,
          executable: args.executable,
          argv: args.argv,
          shell: args.shell,
          cwd: args.cwd,
          setupCommand: args.setupCommand,
          processEnv: args.processEnv,
          extraEnv: args.extraEnv,
          envSetForThisTab: args.envSetForThisTab
        })
        return { id, startedAt: 0, proc: { pid: undefined } }
      },
      get: () => undefined,
      pidOf: () => undefined,
      kill: () => {},
      on: () => {},
      write: () => {},
      type: async () => true,
      wakeReady: () => {},
      noteAgentFacts: () => {},
      clearResumeIntent: () => {}
    }
  }
}

export interface MachineSetup {
  run: SshRun
  alive?: () => ReadonlySet<string>
  firstHeartbeatDone?: () => Promise<void>
  pickAccount?: (launchKey: string, resumeSessionId?: string) => Promise<MachineAccount | undefined>
  noAccountMessage?: () => string
  ownCopy?: () => OwnCopyWanted | undefined
  loginPath?: () => Promise<string>
  updateSwitches?: (shellFiles: string) => () => Promise<UpdateSwitches>
  wasATabHere?: (tabId: string) => boolean
  agentTools?: boolean
  skipPermissions?: boolean
  browserControl?: boolean
  machinePackageName?: () => string
  hookSettings?: (
    tabId: string,
    machineDir: string,
    allowKoloft: boolean,
    playwrightServers: string[],
    mayMoveFiles: boolean
  ) => Record<string, unknown>
}

export function machineIn(world: World, name: string, m: MachineSetup): SshHost {
  return new SshHost(name, {
    moreSkillFoldersInTheHome: () => [],
    run: m.run,
    shell: () => ({ spawnCwd: '/' }),
    watch: () => {},
    unwatch: () => {},
    github: {},
    tabs: {
      userData: world.userData,
      controlDir: world.controlDir,
      machinePackage: () => ({
        dir: world.home,
        name: m.machinePackageName?.() ?? MACHINE_PACKAGE
      }),
      alive: m.alive ?? (() => new Set()),
      firstHeartbeatDone: m.firstHeartbeatDone ?? (async () => {}),
      loginPath: m.loginPath ?? (async () => ''),
      updateSwitches: m.updateSwitches ?? (() => async () => ({})),
      wasATabHere: m.wasATabHere ?? (() => false)
    }
  })
}

export interface ClaudeSetup {
  machine: MachineSetup
  program?: ClaudeProgram
  withPlugin?: boolean
  remoteTab?: RemoteTab
  workspaceOfEverySession?: string
  store?: ReturnType<ClaudeBackendDeps['store']>
  tracker?: Partial<ClaudeBackendDeps['tracker']>
  realTracker?: ClaudeBackendDeps['tracker']
  keptPickOf?: ClaudeBackendDeps['keptPickOf']
  events?: ClaudeBackendDeps['events']
  error?: ClaudeBackendDeps['error']
  tellFromKoloft?: ClaudeBackendDeps['tellFromKoloft']
  isKoloftsOwnSession?: ClaudeBackendDeps['isKoloftsOwnSession']
  hookSettings?: ClaudeBackendDeps['hookSettings']
  liveRegistryOn?: ClaudeBackendDeps['liveRegistryOn']
  messages?: ClaudeBackendDeps['messages']
  remoteTargets?: ClaudeBackendDeps['remoteTargets']
  machines?: Partial<ClaudeBackendDeps['machines']>
}

export function claudeBackendIn(world: World, pty: unknown, c: ClaudeSetup): ClaudeBackend {
  const program = c.program ?? claudeProgramWithNoVersionList(world.userData)
  const backend: ClaudeBackend = new ClaudeBackend({
    pty,
    tracker: c.realTracker ?? {
      track: () => {},
      movePick: () => {},
      setOwnPick: () => {},
      ranOnOf: () => undefined,
      bindSession: () => {},
      untrack: () => {},
      list: () => [],
      infoOf: () => undefined,
      remoteOf: () => c.remoteTab,
      lastPromptsPermissionModeOf: () => undefined,
      theNextStopEndsATurnReadAsHistory: () => {},
      itsStartIsFromBeforeThisRun: () => {},
      ...c.tracker
    },
    hosts: new Hosts(
      localHost(new GithubRepos(), { moreSkillFoldersEveryAccountReads: () => [] }),
      (machine) => machineIn(world, machine, c.machine)
    ),
    program,
    launchHere: {
      claudeIn: (folder: string) => program.forATabIn(folder),
      writeConductorMarker: (tabId: string, role: string) =>
        writeConductorMarker(world.regDir, tabId, role),
      handOverOwnerWords: (tabId: string, words: string) =>
        seedHandedOverOwnerWords(saidFile(world.regDir, tabId), words),
      leaveBesideFirstPrompt: (tabId: string, text: string) =>
        leaveBesideFirstPrompt(world.regDir, tabId, text),
      writeStandingFiles: (tabId: string, standing: StandingInstructions) =>
        writeStandingFiles(world.regDir, tabId, standing),
      koloftPrompt: () => standInForKoloftsPrompt('claude'),
      agentPlugin: () =>
        c.withPlugin === false ? undefined : path.join(world.home, 'koloft', 'agent-plugin'),
      docsPlugin: () => path.join(world.home, 'koloft', 'docs-plugin'),
      assistOf: () => undefined,
      pastedPicturesDir: () => path.join(world.userData, 'palette-pictures')
    },
    launchOnMachine: {
      realPath: (_machine: string, p: string) => p,
      settings: () => ({
        skipPermissions: c.machine.skipPermissions ?? false,
        browserControl: c.machine.browserControl ?? false
      }),
      agentTools: () => c.machine.agentTools ?? true,
      koloftPrompt: () => standInForKoloftsPrompt('claude'),
      docsWritingOn,
      pickAccount: c.machine.pickAccount ?? (async () => ({ env: {}, banner: '' })),
      noAccountMessage: c.machine.noAccountMessage ?? (() => NO_USABLE_ACCOUNT.claude),
      ownCopy: c.machine.ownCopy ?? (() => undefined),
      hookSettings: c.machine.hookSettings ?? (() => ({}))
    },
    store: () =>
      c.store ??
      (c.workspaceOfEverySession
        ? { workspaceOf: () => c.workspaceOfEverySession, isMember: () => true }
        : null),
    machines: {
      connected: () => false,
      alive: () => new Set(),
      pokeNow: () => {},
      newInTheMirrorSince: () => 0,
      sizeInTheMirrorBeforeThisRun: () => 0,
      mirrorPulledThisRun: () => true,
      hooksPulledFromNowOn: async () => true,
      ...c.machines
    },
    resumeProbes: { recorded: () => false, occupantOf: (dir: string) => backend.occupantOf(dir) },
    worktreesBeingPrepared: new Map(),
    userData: () => world.userData,
    remoteTargets: c.remoteTargets ?? (() => []),
    workspaceInstructions: async (workspace: string) => world.instructionsOf?.(workspace),
    setupLine: () => undefined,
    hookSettings: c.hookSettings ?? (() => undefined),
    playwrightMcp: async () => [],
    ptysChanged: () => {},
    events: c.events ?? (() => {}),
    sessionTheTabHeld: () => undefined,
    sessionRebound: () => {},
    error: c.error ?? (() => {}),
    tellFromKoloft: c.tellFromKoloft ?? (async () => false),
    isKoloftsOwnSession: c.isKoloftsOwnSession ?? (() => false),
    liveRegistryOn: c.liveRegistryOn,
    showsDialogsClosing: () => false,
    screenLines: async () => [],
    messages: c.messages,
    rowsChanged: () => {},
    keptPickOf: c.keptPickOf ?? (() => undefined)
  } as unknown as ClaudeBackendDeps)
  return backend
}

export interface WiredIntoTheApp {
  runtime?: SessionRuntime
  changed?: () => void
  pinnedWorkspaces?: () => string[]
  rereadRows?: () => void
  rootOf?: (dir: string) => string
}

export interface AgySetup extends WiredIntoTheApp {
  machine: MachineSetup
  testedVersions?: AgySessionDeps['testedVersions']
  pinnedMachines?: () => string[]
  agentTools?: boolean
  apiKey?: string
  signedInOnTheWeb?: boolean
  builtInStatusLine?: StatuslinePaths
  events?: (tabId: string, event: SessionEvent) => void
  runtime?: SessionRuntime
  error?: (message: string) => void
}

export function agySessionsIn(world: World, pty: unknown, a: AgySetup): AgySessions {
  const accountHome = path.join(world.home, 'agy-homes', 'work')
  const tools = path.join(world.home, 'tools')
  fs.mkdirSync(tools, { recursive: true })
  for (const tool of ['playwright-cli', 'gh']) fs.writeFileSync(path.join(tools, tool), '')
  const mirror = path.join(world.home, 'mirror-hooks')
  fs.mkdirSync(mirror, { recursive: true })
  if (a.signedInOnTheWeb) {
    const own = path.join(accountHome, 'antigravity-cli')
    fs.mkdirSync(path.join(own, 'cache'), { recursive: true })
    fs.writeFileSync(path.join(own, 'antigravity-oauth-token'), '{"token":"web-sign-in"}')
    fs.writeFileSync(path.join(own, 'cache', 'onboarding.json'), '{"done":true}')
  }
  const machines = new Map<string, SshHost>()
  const machine = (name: string): SshHost => {
    if (!machines.has(name)) machines.set(name, machineIn(world, name, a.machine))
    return machines.get(name)!
  }
  const alive = a.machine.alive ?? (() => new Set<string>())
  let sessions: AgySessions | undefined
  const deps: AgySessionDeps = {
    ...STORED_SESSIONS_UNWIRED,
    workspaceInstructions: async (workspace) => world.instructionsOf?.(workspace) ?? [],
    pty: pty as AgySessionDeps['pty'],
    runtime: a.runtime ?? new SessionRuntime(),
    projectInfo: (p) => ({
      root: p.startsWith('ssh://') ? ON_THE_MACHINE : (a.rootOf?.(p) ?? world.repo),
      treeRoot: p
    }),
    remoteDirExists: async () => true,
    worktreesOfEveryAgent: worktreesOfOneAgent(() => sessions!.store),
    changed: () => a.changed?.(),
    pinnedWorkspaces: () => a.pinnedWorkspaces?.() ?? [],
    rereadRows: () => a.rereadRows?.(),
    events: (tabId, event) => {
      a.events?.(tabId, event)
      sessions?.observe(tabId, event)
    },
    error: (message) => a.error?.(message),
    noAccountMessage: (backend) => NO_USABLE_ACCOUNT[backend],
    koloftPrompt: standInForKoloftsPrompt,
    hookRegDir: world.regDir,
    userData: world.userData,
    testedVersions: a.testedVersions ?? NO_VERSION_LIST,
    openShimRoot: path.join(world.home, 'agy-open'),
    scriptsDir: path.join(world.home, 'scripts'),
    ownersGemini: () => path.join(world.home, '.gemini'),
    accountNames: () => [],
    keepSkillsIn,
    docsWritingOn,
    pickHome: () => ({ account: 'work', home: accountHome }),
    apiKeyOf: async () => a.apiKey,
    keptPickOf: () => undefined,
    listedModels: async () => undefined,
    playwrightBin: tools,
    startToolShim,
    screenLines: async () => undefined,
    browserEndpoint: async () => '',
    builtInStatusLine: () => a.builtInStatusLine,
    skipPermissions: () => false,
    assistOf: () => undefined,
    agent: { enabled: () => a.agentTools ?? false, answer: () => {} },
    gitAccounts: { configEnv: (env) => env, ghWrapper: path.join(tools, 'gh') },
    remote: {
      machine,
      saidWhenTheMachineWantsAPasswordFirst: signInThroughATabThatCanAskFirst,
      hosts: () => a.pinnedMachines?.() ?? [MACHINE],
      keyed: (host, p) => `ssh://${host}${p}`,
      mirrorDir: () => mirror,
      mirrorGemini: () => path.join(world.home, 'mirror-gemini'),
      alive: () => alive(),
      connected: () => true,
      nextPull: async () => undefined,
      sizeInTheMirrorBeforeThisRun: () => 0,
      mirrorPulledThisRun: () => true,
      setupLine: () => undefined
    }
  }
  sessions = new AgySessions(path.join(world.home, 'agy-sessions.json'), deps)
  return sessions
}

export interface CodexSetup extends WiredIntoTheApp {
  screenLines?: CodexSessionDeps['screenLines']
  run(machine: string, readable: string): MachineSaid
  ranOnTheMachine: string[]
  realMachine?: (name: string) => Machine
  testedVersions?: CodexSessionDeps['testedVersions']
  agentTools?: boolean
  builtInStatusLine?: boolean
  browserEndpoint?: string
  events?: (tabId: string, event: SessionEvent) => void
  runtime?: SessionRuntime
  error?: (message: string) => void
}

export function codexSessionsIn(world: World, pty: unknown, c: CodexSetup): CodexSessions {
  const tabDirs = path.join(world.userData, 'remote', 'tabs')
  const sshArgs = (background: boolean): string[] =>
    [
      '-o',
      `ControlPath=${world.controlDir}/%C`,
      background ? '-o' : '',
      background ? 'BatchMode=yes' : ''
    ].filter(Boolean)
  const sessions: CodexSessions = new CodexSessions(path.join(world.home, 'sessions.json'), {
    ...STORED_SESSIONS_UNWIRED,
    workspaceInstructions: async (workspace) => world.instructionsOf?.(workspace) ?? [],
    pty: pty as CodexSessionDeps['pty'],
    runtime: c.runtime ?? new SessionRuntime(),
    projectInfo: (p) => ({
      root: p.startsWith('ssh://') ? ON_THE_MACHINE : (c.rootOf?.(p) ?? world.repo),
      treeRoot: p
    }),
    remoteDirExists: async () => true,
    worktreesOfEveryAgent: worktreesOfOneAgent(() => sessions.store),
    machine: {
      instance: 'table-instance',
      connected: () => true,
      machine: (name) =>
        c.realMachine?.(name) ??
        standInMachine(name, {
          run: (cmd) => {
            const readable = readableCommand(cmd)
            c.ranOnTheMachine.push(readable)
            return c.run(name, readable)
          },
          sshArgs,
          packageName: MACHINE_PACKAGE,
          tabFiles: (tabId) => {
            const dir = path.join(tabDirs, tabId)
            return {
              dir,
              pushedLine: () =>
                tabPushed({
                  host: name,
                  sshOptions: sshArgs(false),
                  machine: { dir: world.home, name: MACHINE_PACKAGE },
                  tabId,
                  tabDir: dir
                })
            }
          },
          loginPath: async () => LOGIN_PATH_ON_THE_MACHINE
        }),
      keyed: (machine, p) => `ssh://${machine}${p}`,
      mirrorDir: () => path.join(world.home, 'mirror-hooks'),
      nextPull: async () => {}
    },
    changed: () => c.changed?.(),
    pinnedWorkspaces: () => c.pinnedWorkspaces?.() ?? [],
    rereadRows: () => c.rereadRows?.(),
    events: (tabId, event) => c.events?.(tabId, event),
    error: (message) => c.error?.(message),
    noAccountMessage: (backend) => NO_USABLE_ACCOUNT[backend],
    koloftPrompt: standInForKoloftsPrompt,
    hookRegDir: world.regDir,
    pickHome: () => ({ account: 'work', home: path.join(world.home, 'codex-home') }),
    homeOf: () => undefined,
    assistOf: () => undefined,
    replyLanguageScript: () => '/koloft/codex-reply-language.sh',
    screenLines: c.screenLines ?? (async () => undefined),
    ...THE_OWNER_AGREED_TO_EVERY_PROJECT,
    builtInStatusLine: () => c.builtInStatusLine ?? true,
    browserEndpoint: async () => c.browserEndpoint ?? '',
    openShimRoot: path.join(world.home, 'codex-open'),
    userData: world.userData,
    testedVersions: c.testedVersions ?? NO_VERSION_LIST,
    playwrightBin: path.join(world.home, 'commands', 'bin'),
    startToolShim,
    docsSkillsFolder: () => '/koloft/docs-plugin/skills',
    docsWritingOn,
    agent: { enabled: () => c.agentTools ?? true, answer: () => {}, skillsFolder: () => undefined },
    gitAccounts: {
      configEnv: (env) => env,
      ghWrapper: path.join(world.home, 'shim', 'gh')
    }
  })
  return sessions
}
