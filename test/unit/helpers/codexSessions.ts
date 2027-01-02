import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, vi } from 'vitest'
import { BackgroundFile } from '../../../src/main/backgroundFile'
import { CodexSessions, type CodexSessionDeps } from '../../../src/agents/codex/main/codexSessions'
import { storedBackend } from '../../../src/agents/kit/main/stored'
import { codexSessionKey } from '../../../src/agents/codex/main/codexSessionKey'
import type {
  CodexProcessOptions,
  CodexTransportOptions
} from '../../../src/agents/codex/main/codexTransport'
import { HAS_CODEX_HOME_CMD } from '../../../src/agents/codex/main/codexMachine'
import { SessionRuntime } from '../../../src/core/agent/sessionRuntime'
import {
  CODEX_QUESTIONS_REACH_THE_OWNER_HOOK,
  CODEX_REPLY_LANGUAGE_HOOKS,
  CODEX_SHELL_WRITES_HOOKS
} from '../../../src/agents/codex/main/codexHooks'
import {
  dirExistsSync,
  gitProbes,
  MachineOutOfReach,
  worktreeNameAround,
  type ResumeProbes
} from '../../../src/main/resumePlan'
import { isAHalfMadeWorktree, type TreeIo } from '../../../src/main/sessionWorktrees'
import { localGitOut } from '../../../src/main/host/localHost'
import { MIN_CODEX_VERSION } from '../../../src/agents/codex/shared/codexMinimum'
import { barePath, keyedOn } from '@shared/remoteKey'
import { NO_USABLE_ACCOUNT } from '@shared/accountUsage'
import { koloftPrompt } from '@plugins/sessions/api'
import { docsWritingOn } from '../../../src/plugins/docs-writing/api'
import { startToolShimAsKoloftDoes as startToolShim } from './agentShims'
import { standInMachine, type StandInSetup } from './standInMachine'
import { worktreesOfOneAgent } from './worktreesOfOneAgent'
import { seedRepo } from './gitShim'
import { commitIncludeRules } from './halfMadeWorktree'
import { anotherMachineWhoseLinkBreaks, MACHINE as LAB } from './anotherMachine'
import { STORED_SESSIONS_UNWIRED } from './storedSessionsUnwired'
import { THE_OWNER_AGREED_TO_EVERY_PROJECT } from './projectSettingsAnswers'
import { NO_VERSION_LIST } from './noVersionList'

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  request: vi.fn(),
  close: vi.fn(),
  runtime: vi.fn(),
  rpcHomes: [] as (string | undefined)[],
  rpcOptions: [] as CodexProcessOptions[],
  crashLeftoverMarkers: [] as string[]
}))
vi.mock('../../../src/agents/codex/main/codexLeftovers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/agents/codex/main/codexLeftovers')>()),
  endCodexAppServersLeftByACrash: async (marker: string) => {
    mocks.crashLeftoverMarkers.push(marker)
  }
}))
vi.mock('../../../src/agents/codex/main/codexTrust', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/agents/codex/main/codexTrust')>()),
  trustCodexFolder: vi.fn()
}))
vi.mock('../../../src/agents/codex/main/codexRuntime', async (importOriginal) => {
  const { cliThatNeedsNoUpdate } = await import('./cliRuntimeStandIn')
  return {
    ...(await importOriginal<object>()),
    codexOwnCopy: () => cliThatNeedsNoUpdate(mocks.runtime)
  }
})
vi.mock('../../../src/agents/codex/main/codexTransport', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../src/agents/codex/main/codexTransport')>()
  const real = actual.CodexRpc
  return {
    DEFAULT_MAX_FRAME: actual.DEFAULT_MAX_FRAME,
    SERVER_PID_FILE: actual.SERVER_PID_FILE,
    CodexRefused: actual.CodexRefused,
    exitedWith: actual.exitedWith,
    createCodexTransport: mocks.create,
    CodexRpc: class {
      private home?: string
      private initialized = Promise.resolve()
      constructor(options: CodexProcessOptions) {
        this.home = options.env?.CODEX_HOME
        mocks.rpcHomes.push(this.home)
        mocks.rpcOptions.push(options)
      }
      private send = (method: string, params: unknown) => mocks.request(method, params, this.home)
      request = real.prototype.request
      loadThreadIntoThisHome = real.prototype.loadThreadIntoThisHome
      close = mocks.close
    }
  }
})

export { mocks }

export const ON_DISK: ResumeProbes = {
  dirExists: dirExistsSync,
  halfMade: (tree) => isAHalfMadeWorktree(tree),
  occupantOf: () => null,
  ...gitProbes(localGitOut)
}

export const A = '11111111-1111-4111-8111-111111111111'
export let directory: string
let realHome: string | undefined
export let repo: string
export let other: string
export let sessions: CodexSessions
export let deps: CodexSessionDeps
export let transports: {
  options: CodexTransportOptions
  stop: ReturnType<typeof vi.fn>
  request: ReturnType<typeof vi.fn>
  answer: ReturnType<typeof vi.fn>
  letHeldFramesGo: ReturnType<typeof vi.fn>
}[]

export const theSessionsAreNow = (made: CodexSessions): void => void (sessions = made)

export const HOOK_HASH = 'sha256:' + 'f'.repeat(64)

export const REPLY_LANGUAGE_LISTED = [
  ...CODEX_REPLY_LANGUAGE_HOOKS,
  ...CODEX_SHELL_WRITES_HOOKS,
  CODEX_QUESTIONS_REACH_THE_OWNER_HOOK
].map(({ event, command }, i) => ({
  key: `/<session-flags>/config.toml:${event}:${i}:0`,
  eventName: event.charAt(0).toLowerCase() + event.slice(1),
  command
}))

export function hookListing(trustStatus: string, listed = REPLY_LANGUAGE_LISTED) {
  return {
    data: [
      {
        cwd: repo,
        hooks: listed.map((hook) => ({
          ...hook,
          source: 'sessionFlags',
          currentHash: HOOK_HASH,
          trustStatus
        })),
        warnings: [],
        errors: []
      }
    ]
  }
}

export const historyOrTrustedHooks = async (method: string) =>
  method === 'hooks/list' ? hookListing('trusted') : { data: [], nextCursor: null }

export type MachineDeps = NonNullable<CodexSessionDeps['machine']>

export function fakeMachine(
  standIn: StandInSetup = {},
  connected: (machine: string) => boolean = () => true
): MachineDeps {
  return {
    instance: 'test',
    connected,
    machine: (name) =>
      standInMachine(name, {
        tabFiles: (tabId) => ({ dir: path.join(directory, 'tabs', tabId), pushedLine: () => '' }),
        ...standIn
      }),
    keyed: (machine, onMachineFile) => keyedOn(machine, onMachineFile)!,
    mirrorDir: () => directory,
    nextPull: async () => {}
  }
}

export function useCodexSessions(): void {
  beforeEach(() => {
    vi.clearAllMocks()
    directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-sessions-')))
    realHome = process.env.HOME
    process.env.HOME = directory
    repo = path.join(directory, 'repo')
    other = path.join(directory, 'other')
    fs.mkdirSync(repo)
    fs.mkdirSync(other)
    transports = []
    mocks.rpcHomes.length = 0
    mocks.rpcOptions.length = 0
    mocks.crashLeftoverMarkers.length = 0
    mocks.create.mockImplementation(async (options: CodexTransportOptions) => {
      const stop = vi.fn(async () => {})
      const request = vi.fn(async () => ({}))
      const answer = vi.fn()
      const letHeldFramesGo = vi.fn()
      transports.push({ options, stop, request, answer, letHeldFramesGo })
      return {
        url: 'unix:///test/rpc.sock',
        relayDir: '/test',
        kept: () => undefined,
        stop,
        request,
        answer,
        letHeldFramesGo
      }
    })
    mocks.request.mockImplementation(historyOrTrustedHooks)
    mocks.close.mockResolvedValue(undefined)
    mocks.runtime.mockResolvedValue({
      binary: '/fixture/codex',
      env: {},
      version: MIN_CODEX_VERSION,
      verified: true
    })
    let tab = 0
    deps = {
      ...STORED_SESSIONS_UNWIRED,
      pty: {
        nextId: vi.fn(() => 'pty-reserved'),
        create: vi.fn(() => ({ id: `pty-${++tab}` })),
        get: vi.fn(() => undefined),
        kill: vi.fn(),
        write: vi.fn(),
        clearResumeIntent: vi.fn(),
        wakeReady: vi.fn()
      } as unknown as CodexSessionDeps['pty'],
      runtime: new SessionRuntime(),
      projectInfo: (p) => ({ root: p.startsWith(repo) ? repo : other, treeRoot: p }),
      worktreesOfEveryAgent: worktreesOfOneAgent(() => sessions.store),
      changed: vi.fn(),
      pinnedWorkspaces: () => [],
      rereadRows: () => {},
      events: vi.fn((tabId, event) => sessions.observe(tabId, event)),
      error: vi.fn(),
      noAccountMessage: (backend) => NO_USABLE_ACCOUNT[backend],
      koloftPrompt,
      pickHome: vi.fn(() => ({ account: 'work', home: '/homes/work' })),
      homeOf: vi.fn(() => undefined),
      assistOf: () => undefined,
      replyLanguageScript: () => '/koloft/codex-reply-language.sh',
      screenLines: async () => undefined,
      ...THE_OWNER_AGREED_TO_EVERY_PROJECT,
      builtInStatusLine: vi.fn(() => true),
      browserEndpoint: vi.fn(async () => ''),
      openShimRoot: path.join(directory, 'codex-open'),
      userData: path.join(directory, 'userData'),
      testedVersions: NO_VERSION_LIST,
      playwrightBin: path.join(directory, 'commands', 'bin'),
      startToolShim,
      docsSkillsFolder: () => '/koloft/docs-plugin/skills',
      docsWritingOn,
      agent: { enabled: () => false, answer: vi.fn(), skillsFolder: () => '/koloft/plugin/skills' },
      gitAccounts: {
        configEnv: (env) => env,
        ghWrapper: path.join(directory, 'shim', 'gh')
      }
    }
    sessions = new CodexSessions(path.join(directory, 'sessions.json'), deps)
    vi.spyOn(sessions['program'], 'availability').mockResolvedValue({
      id: 'codex',
      available: true
    })
  })

  afterEach(async () => {
    vi.useRealTimers()
    await sessions.stopAll()
    vi.restoreAllMocks()
    process.env.HOME = realHome
    await BackgroundFile.whenAllWritten()
    fs.rmSync(directory, { recursive: true, force: true })
  })
}

export async function aSavedSessionInAWorktreeOnAnotherMachine(
  io: () => TreeIo,
  dirExists: (dir: string) => Promise<boolean>,
  run: StandInSetup['run'],
  recorded = true
): Promise<{ key: string; worktreePath: string }> {
  seedRepo(repo)
  commitIncludeRules(repo)
  deps.machine = fakeMachine({ run }, () => false)
  deps.remoteTreeIo = io
  deps.remoteDirExists = dirExists
  sessions = new CodexSessions(path.join(directory, 'sessions-there.json'), deps)
  const workspace = keyedOn(LAB, repo)!
  deps.projectInfo = (dir) => ({
    root: workspace,
    treeRoot: dir,
    worktreeName: worktreeNameAround(barePath(dir))
  })
  const { id, worktreePath } = await sessions.worktrees.create(workspace, 'half')
  const key = codexSessionKey(A, LAB)
  sessions.store.upsertMember({
    id: A,
    key,
    workspacePath: workspace,
    cwd: worktreePath,
    title: 'Saved',
    createdAt: 1,
    updatedAt: 1,
    worktreeResourceId: recorded ? id : undefined
  })
  if (!recorded) sessions.worktrees.records.forgetUnusedAt(worktreePath)
  return { key, worktreePath }
}

export async function savedOnAMachineWhoseLinkBreaks(recorded: boolean) {
  const { io, host, machine, inEveryStretchOfCallsThatFails } = anotherMachineWhoseLinkBreaks()
  const saved = await aSavedSessionInAWorktreeOnAnotherMachine(
    () => io,
    host.dirExistsOrThrow,
    (command) => ({ code: command === HAS_CODEX_HOME_CMD ? 1 : 0 }),
    recorded
  )
  const probesThere: ResumeProbes = {
    dirExists: (dir) =>
      host.dirExistsOrThrow(dir).catch((error: Error) => {
        throw new MachineOutOfReach(error.message)
      }),
    halfMade: (dir) => isAHalfMadeWorktree(dir, machine),
    occupantOf: () => null,
    ...gitProbes(host.gitOut)
  }
  const backend = storedBackend(
    sessions,
    ON_DISK,
    { runningElsewhere: async () => false } as never,
    () => false,
    () => probesThere
  )
  const { key, worktreePath } = saved
  const heldAtEachStart: string[][] = []
  let tabs = 0
  vi.mocked(deps.pty.nextId).mockImplementation(() => `pty-there-${++tabs}`)
  vi.mocked(deps.pty.create).mockImplementation((options) => {
    heldAtEachStart.push(fs.readdirSync(barePath(worktreePath)))
    return { id: options.id } as ReturnType<typeof deps.pty.create>
  })
  const resumeBy = async (how: 'a click' | 'a resume with no mode') => {
    let mode: 'rebuild' | 'direct' | undefined
    if (how === 'a click') {
      const plan = await backend.resumePlan(key)
      if (plan.action !== 'rebuild' && plan.action !== 'direct') return plan
      mode = plan.action
    }
    const resumed = await backend.resume({ sessionId: key, cwd: worktreePath, mode })
    if (resumed.ok) await sessions.stop(resumed.id)
    return resumed
  }
  return { worktreePath, heldAtEachStart, resumeBy, inEveryStretchOfCallsThatFails }
}
