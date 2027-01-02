import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { promisify } from 'util'
import { app } from 'electron'
import { seedRepo } from './helpers/gitShim'
import { folderGoneAfterTheFile } from './helpers/tempFolder'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-tab-launch-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

const codex = vi.hoisted(() => ({
  transports: [] as { sessionEnv?: Record<string, string>; configOverrides?: string[] }[]
}))
vi.mock('../../src/agents/codex/main/codexRuntime', async (importOriginal) => {
  const { cliThatNeedsNoUpdate } = await import('./helpers/cliRuntimeStandIn')
  return {
    ...(await importOriginal<object>()),
    codexOwnCopy: () =>
      cliThatNeedsNoUpdate(async () => ({
        binary: '/fixture/codex',
        env: {},
        version: '999.0.0',
        verified: true,
        isKoloftsCopy: false
      }))
  }
})
vi.mock('../../src/agents/codex/main/codexTransport', () => ({
  SERVER_PID_FILE: 'server.pid',
  createCodexTransport: async (options: (typeof codex.transports)[number]) => {
    codex.transports.push(options)
    return {
      url: 'unix:///test/rpc.sock',
      relayDir: '/test',
      kept: () => undefined,
      stop: async () => {},
      request: async () => ({})
    }
  },
  CodexRpc: class {
    request = async (method: string, params: { cwds?: string[] }) =>
      method === 'hooks/list'
        ? {
            data: (params.cwds ?? []).map((cwd) => ({
              cwd,
              hooks: [],
              warnings: [],
              errors: []
            }))
          }
        : { data: [], nextCursor: null }
    close = async () => {}
  }
}))

import { barePath } from '@shared/remoteKey'
import { NO_USABLE_ACCOUNT } from '@shared/accountUsage'
import { koloftPrompt } from '@plugins/sessions/api'
import { docsWritingOn } from '@plugins/docs-writing/api'
import { startToolShimAsKoloftDoes as startToolShim } from './helpers/agentShims'
import { saidFile, seedHandedOverOwnerWords } from '../../src/main/hookFiles'
import {
  leaveBesideFirstPrompt,
  writeConductorMarker
} from '../../src/agents/claude/main/claudeHooks'
import type { CreateTabOptions, LayoutV6 } from '@shared/types'
import { portOffset } from '@shared/worktreeName'
import { ARGS_ABOVE_THEIR_TOOLS_ON_THE_MACHINE } from '../../src/main/agentLift'
import { ClaudeBackend, type ClaudeBackendDeps } from '../../src/agents/claude/main/backend'
import { BackgroundFile } from '../../src/main/backgroundFile'
import { CodexSessions, type CodexSessionDeps } from '../../src/agents/codex/main/codexSessions'
import { GithubRepos } from '../../src/main/githubRepos'
import type { ClaudeLaunch } from '../../src/agents/claude/main/claudeLaunch'
import {
  ClaudeSessionStore,
  type ClaudeSessionStoreDeps
} from '../../src/agents/claude/main/claudeSessionStore'
import {
  WorkspaceManager,
  type WorkspaceManagerDeps
} from '../../src/plugins/sessions/main/workspaces'
import { butlersFolderClaim } from '@plugins/butler/api'
import { Hosts } from '../../src/main/host/hosts'
import { localHost } from '../../src/main/host/localHost'
import type { LaunchIdentity } from '../../src/main/launchPrompt'
import { writeStandingFiles, type StandingInstructions } from '../../src/main/standingInstructions'
import { SshHost } from '../../src/main/host/sshHost'
import { tabPushed } from '../../src/main/remote/launch'
import { standInMachine } from './helpers/standInMachine'
import { SessionRuntime } from '../../src/core/agent/sessionRuntime'
import type { TreeIo } from '../../src/main/sessionWorktrees'
import { worktreesOfOneAgent } from './helpers/worktreesOfOneAgent'
import { STORED_SESSIONS_UNWIRED } from './helpers/storedSessionsUnwired'
import { THE_OWNER_AGREED_TO_EVERY_PROJECT } from './helpers/projectSettingsAnswers'
import { NO_VERSION_LIST } from './helpers/noVersionList'
import { claudeProgramWithNoVersionList } from './helpers/claudeProgramWithNoVersionList'

folderGoneAfterTheFile(app.getPath('userData'))

const execFileAsync = promisify(execFile)
const TAB = 'pty-t1'
const MACHINE = 'devbox'
let home: string
let realHome: string | undefined
let repo: string
let regDir: string
let userData: string

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-tab-launch-')))
  realHome = process.env.HOME
  process.env.HOME = home
  repo = path.join(home, 'repo')
  regDir = path.join(home, 'hook-sessions')
  userData = path.join(home, 'userData')
  for (const dir of [repo, regDir, userData]) fs.mkdirSync(dir)
  codex.transports.length = 0
})

afterEach(async () => {
  process.env.HOME = realHome
  await BackgroundFile.whenAllWritten()
  fs.rmSync(home, { recursive: true, force: true })
})

function filesUnder(dir: string): string {
  if (!fs.existsSync(dir)) return ''
  return fs
    .readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((rel) => path.join(dir, rel))
    .filter((p) => fs.statSync(p).isFile())
    .map((p) => `${path.basename(p)}: ${fs.readFileSync(p, 'utf8')}`)
    .join('\n')
}

async function claudeTab(
  cwd: string,
  spec: Partial<CreateTabOptions>,
  withPlugin = true,
  assist?: LaunchIdentity,
  store: ClaudeBackendDeps['store'] = () => null,
  built?: (backend: ClaudeBackend) => void
): Promise<string> {
  let handed = ''
  let conductor: boolean | undefined
  let allowKoloft: boolean | undefined
  const program = claudeProgramWithNoVersionList(userData)
  const backend = new ClaudeBackend({
    pty: {
      create: (args: Parameters<ClaudeBackendDeps['pty']['create']>[0]) => {
        const command =
          typeof args.launchCommand === 'function' ? args.launchCommand(TAB) : args.launchCommand
        if (typeof args.koloftShim === 'object') args.koloftShim.hookSettings(TAB)
        handed = `${command}\n${JSON.stringify({
          conductor,
          allowKoloft,
          env: { ...args.extraEnv, ...args.envSetForThisTab }
        })}`
        return { id: TAB }
      }
    },
    tracker: {
      track: () => {},
      movePick: () => {},
      setOwnPick: () => {},
      list: () => [],
      infoOf: () => undefined,
      remoteOf: () => undefined
    },
    keptPickOf: () => undefined,
    hosts: new Hosts(
      localHost(new GithubRepos(), { moreSkillFoldersEveryAccountReads: () => [] }),
      (machine) =>
        new SshHost(machine, {
          moreSkillFoldersInTheHome: () => [],
          run: async () => ({ code: 0, stdout: Buffer.from(''), stderr: '' }),
          shell: () => ({ spawnCwd: '/' }),
          watch: () => {},
          unwatch: () => {},
          github: {},
          tabs: {
            userData,
            controlDir: path.join(home, 'ssh-control'),
            machinePackage: () => ({ dir: home, name: 'm-0000000000000000' }),
            alive: () => new Set(),
            firstHeartbeatDone: async () => {},
            loginPath: async () => '',
            updateSwitches: () => async () => ({}),
            wasATabHere: () => false
          }
        })
    ),
    program,
    launchHere: {
      claudeIn: (folder: string) => program.forATabIn(folder),
      writeConductorMarker: (tabId: string, role: string) =>
        writeConductorMarker(regDir, tabId, role),
      handOverOwnerWords: (tabId: string, words: string) =>
        seedHandedOverOwnerWords(saidFile(regDir, tabId), words),
      leaveBesideFirstPrompt: (tabId: string, text: string) =>
        leaveBesideFirstPrompt(regDir, tabId, text),
      writeStandingFiles: (tabId: string, standing: StandingInstructions) =>
        writeStandingFiles(regDir, tabId, standing),
      koloftPrompt: (quiet?: boolean) => koloftPrompt('claude', quiet),
      agentPlugin: () => (withPlugin ? '/koloft/agent-plugin' : undefined),
      docsPlugin: () => '/koloft/docs-plugin',
      assistOf: () => assist,
      pastedPicturesDir: () => path.join(userData, 'palette-pictures')
    },
    launchOnMachine: {
      realPath: (_machine: string, p: string) => p,
      settings: () => ({ skipPermissions: false }),
      agentTools: () => true,
      koloftPrompt: (quiet?: boolean) => koloftPrompt('claude', quiet),
      docsWritingOn,
      pickAccount: async () => ({ env: {}, banner: '' }),
      noAccountMessage: () => NO_USABLE_ACCOUNT.claude,
      ownCopy: () => undefined,
      hookSettings: () => ({})
    },
    store,
    machines: { connected: () => false, alive: () => new Set(), pokeNow: () => {} },
    resumeProbes: { recorded: () => false },
    worktreesBeingPrepared: new Map(),
    userData: () => userData,
    setupLine: () => undefined,
    hookSettings: (_tabId: string, allowsKoloft: boolean, isConductor: boolean) => {
      allowKoloft = allowsKoloft
      conductor = isConductor
      return undefined
    },
    playwrightMcp: async () => [],
    ptysChanged: () => {}
  } as unknown as ClaudeBackendDeps)
  built?.(backend)
  const r = await backend.create({ kind: 'claude', cwd, ...spec })
  if (!r.ok) throw new Error(`launch refused: ${r.code}`)
  return [handed, filesUnder(regDir), filesUnder(userData), ownFile('.claude.json')].join('\n')
}

const ownFile = (rel: string): string =>
  fs.existsSync(path.join(home, rel)) ? fs.readFileSync(path.join(home, rel), 'utf8') : ''

const MACHINE_LOGIN_PATH_FOLDERS = '/opt/login-shell/bin:/home/linuxbrew/.linuxbrew/bin'

const machineTreeIo: TreeIo = {
  git: async (dir, args) =>
    (await execFileAsync('git', ['-C', barePath(dir), ...args])).stdout.trimEnd(),
  exists: async (p) => fs.existsSync(barePath(p)),
  real: (p) => p,
  keyed: (listed) => `ssh://${MACHINE}${listed}`,
  machine: undefined
}

async function codexTab(cwd: string, spec: Partial<CreateTabOptions>): Promise<string> {
  if (spec.worktree) seedRepo(repo)
  const argv: string[][] = []
  const aboveItsTools: boolean[] = []
  const tabDirs = path.join(userData, 'tabs')
  const sessions: CodexSessions = new CodexSessions(path.join(home, 'sessions.json'), {
    ...STORED_SESSIONS_UNWIRED,
    pty: {
      nextId: () => TAB,
      create: (args: { argv: string[]; aboveItsTools?: boolean }) => {
        argv.push(args.argv)
        aboveItsTools.push(!!args.aboveItsTools)
        return { id: TAB }
      },
      kill: () => {},
      clearResumeIntent: () => {}
    } as unknown as CodexSessionDeps['pty'],
    runtime: new SessionRuntime(),
    projectInfo: (p) => ({ root: cwd, treeRoot: p }),
    remoteDirExists: async () => true,
    remoteTreeIo: () => machineTreeIo,
    worktreesOfEveryAgent: worktreesOfOneAgent(() => sessions.store),
    machine: {
      instance: 'table-instance',
      connected: () => true,
      machine: (name) =>
        standInMachine(name, {
          run: () => ({ code: 1 }),
          tabFiles: (tabId) => {
            const dir = path.join(tabDirs, tabId)
            const machine = { dir: home, name: 'm-0000000000000000' }
            return {
              dir,
              pushedLine: () =>
                tabPushed({ host: name, sshOptions: [], machine, tabId, tabDir: dir })
            }
          },
          loginPath: async () => MACHINE_LOGIN_PATH_FOLDERS
        }),
      keyed: (machine, p) => `ssh://${machine}${p}`,
      mirrorDir: () => tabDirs,
      nextPull: async () => {}
    },
    changed: () => {},
    pinnedWorkspaces: () => [],
    rereadRows: () => {},
    events: () => {},
    error: () => {},
    noAccountMessage: (backend) => NO_USABLE_ACCOUNT[backend],
    koloftPrompt,
    pickHome: () => ({ account: 'work', home: path.join(home, 'codex-home') }),
    homeOf: () => undefined,
    assistOf: () => undefined,
    replyLanguageScript: () => '/koloft/codex-reply-language.sh',
    screenLines: async () => undefined,
    ...THE_OWNER_AGREED_TO_EVERY_PROJECT,
    builtInStatusLine: () => true,
    browserEndpoint: async () => '',
    openShimRoot: path.join(home, 'codex-open'),
    userData: path.join(home, 'userData'),
    testedVersions: NO_VERSION_LIST,
    playwrightBin: path.join(home, 'commands', 'bin'),
    startToolShim,
    docsSkillsFolder: () => '/koloft/docs-plugin/skills',
    docsWritingOn,
    agent: { enabled: () => true, answer: () => {}, skillsFolder: () => undefined },
    gitAccounts: {
      configEnv: (env) => env,
      ghWrapper: path.join(home, 'shim', 'gh')
    }
  })
  try {
    await sessions.launch({ kind: 'codex', cwd, ...spec })
    const options = codex.transports[codex.transports.length - 1]
    const said = options.sessionEnv?.KOLOFT_CODEX_SAID
    return [
      JSON.stringify({ argv, aboveItsTools, options }),
      said && fs.existsSync(said) ? fs.readFileSync(said, 'utf8') : '',
      filesUnder(tabDirs),
      ownFile('codex-home/config.toml')
    ].join('\n')
  } finally {
    await sessions.stopAll()
  }
}

const KINDS = {
  'Claude Code on this Mac': (spec: Partial<CreateTabOptions>) => claudeTab(repo, spec),
  'Claude Code over SSH': (spec: Partial<CreateTabOptions>) =>
    claudeTab(`ssh://${MACHINE}${repo}`, spec),
  'Codex on this Mac': (spec: Partial<CreateTabOptions>) => codexTab(repo, spec),
  'Codex over SSH': (spec: Partial<CreateTabOptions>) => codexTab(`ssh://${MACHINE}${repo}`, spec)
}
type Kind = keyof typeof KINDS

type Landing = { handed: string[]; dropped?: string[] } | { takesNothing: string }

type LaunchFeature = Exclude<
  keyof ClaudeLaunch,
  | 'root'
  | 'cwd'
  | 'fallbackCwd'
  | 'resumeSessionId'
  | 'agentStartedUnder'
  | 'attachesTo'
  | 'workspaceParts'
  | 'scheduled'
>

const CONDUCTORS_RUN_ON_THIS_MAC: Landing = {
  takesNothing: 'a conductor always runs on this Mac, in a folder under Koloft’s data'
}

const CODEX_TAKES_NO_NAME: Landing = { takesNothing: 'Codex takes no session name when it starts' }

// CODEX§40
const CODEX_IS_NOT_TOLD_TO_ASK: Landing = {
  takesNothing: 'a Codex session is never told to end its turns asking'
}

// CODEX§17
const CODEX_IS_TOLD_ITS_HANDOVER_AS_ITS_ROLE: Landing = {
  takesNothing: 'a Codex session is told its handover as its role, never beside its first prompt'
}

const WORKTREE_OFFSET = String(portOffset('table-wt'))

const FEATURES: Record<
  LaunchFeature,
  { spec: Partial<CreateTabOptions>; marker: string; on: Record<Kind, Landing> }
> = {
  worktree: {
    spec: { worktree: 'table-wt' },
    marker: 'table-wt',
    on: {
      'Claude Code on this Mac': {
        handed: ['-w table-wt', `"KOLOFT_PORT_OFFSET":"${WORKTREE_OFFSET}"`]
      },
      'Claude Code over SSH': {
        handed: ['table-wt', `KOLOFT_PORT_OFFSET=${WORKTREE_OFFSET}`]
      },
      'Codex on this Mac': { handed: [`"KOLOFT_PORT_OFFSET":"${WORKTREE_OFFSET}"`] },
      'Codex over SSH': {
        handed: ['/.claude/worktrees/table-wt', `KOLOFT_PORT_OFFSET='${WORKTREE_OFFSET}'`]
      }
    }
  },
  model: {
    spec: { model: 'table-model' },
    marker: 'table-model',
    on: {
      'Claude Code on this Mac': { handed: ['--model table-model'] },
      'Claude Code over SSH': { handed: ["'--model' 'table-model'"] },
      'Codex on this Mac': { handed: ['"-m","table-model"'] },
      'Codex over SSH': { handed: ["'-m' 'table-model'"] }
    }
  },
  effort: {
    spec: { effort: 'xhigh' },
    marker: 'xhigh',
    on: {
      'Claude Code on this Mac': { handed: ['--effort xhigh'] },
      'Claude Code over SSH': { handed: ["'--effort' 'xhigh'"] },
      'Codex on this Mac': { handed: ['model_reasoning_effort=\\"xhigh\\"'] },
      'Codex over SSH': { handed: ['model_reasoning_effort=\\"xhigh\\"'] }
    }
  },
  permission: {
    spec: { permission: 'acceptEdits' },
    marker: 'acceptEdits',
    on: {
      'Claude Code on this Mac': { handed: ['--permission-mode acceptEdits'] },
      'Claude Code over SSH': { handed: ['--permission-mode', 'acceptEdits'] },
      'Codex on this Mac': { handed: ['"-a","on-request","-s","workspace-write"'] },
      'Codex over SSH': { handed: ["'-a' 'on-request' '-s' 'workspace-write'"] }
    }
  },
  firstPrompt: {
    spec: { firstPrompt: 'FIRST-PROMPT-TEXT' },
    marker: 'FIRST-PROMPT-TEXT',
    on: {
      'Claude Code on this Mac': { handed: ['"KOLOFT_FIRST_PROMPT":"FIRST-PROMPT-TEXT"'] },
      'Claude Code over SSH': { handed: [`${TAB}.first-000000: FIRST-PROMPT-TEXT`] },
      'Codex on this Mac': { handed: ['"FIRST-PROMPT-TEXT"'] },
      'Codex over SSH': { handed: ["'FIRST-PROMPT-TEXT'"] }
    }
  },
  besideFirstPrompt: {
    spec: { besideFirstPrompt: 'BESIDE-FIRST-TEXT' },
    marker: 'BESIDE-FIRST-TEXT',
    on: {
      'Claude Code on this Mac': { handed: [`${TAB}.beside-first: BESIDE-FIRST-TEXT`] },
      'Claude Code over SSH': { handed: [`${TAB}.beside-first: BESIDE-FIRST-TEXT`] },
      'Codex on this Mac': CODEX_IS_TOLD_ITS_HANDOVER_AS_ITS_ROLE,
      'Codex over SSH': CODEX_IS_TOLD_ITS_HANDOVER_AS_ITS_ROLE
    }
  },
  ownerWords: {
    spec: { ownerWords: 'OWNER-WORDS-TEXT' },
    marker: 'OWNER-WORDS-TEXT',
    on: {
      'Claude Code on this Mac': { handed: [`${TAB}.said: OWNER-WORDS-TEXT`] },
      'Claude Code over SSH': { handed: [`${TAB}.said: OWNER-WORDS-TEXT`] },
      'Codex on this Mac': { handed: ['OWNER-WORDS-TEXT'] },
      'Codex over SSH': { handed: [`printf '%s' 'OWNER-WORDS-TEXT' > "$S.said"`] }
    }
  },
  name: {
    spec: { name: 'TableName' },
    marker: 'TableName',
    on: {
      'Claude Code on this Mac': { handed: ['"KOLOFT_SESSION_NAME":"TableName"'] },
      'Claude Code over SSH': { handed: ["'--name' 'TableName'"] },
      'Codex on this Mac': CODEX_TAKES_NO_NAME,
      'Codex over SSH': CODEX_TAKES_NO_NAME
    }
  },
  role: {
    spec: { role: 'ROLE-TEXT' },
    marker: 'ROLE-TEXT',
    on: {
      'Claude Code on this Mac': { handed: [`${TAB}.conductor: `, 'ROLE-TEXT'] },
      'Claude Code over SSH': CONDUCTORS_RUN_ON_THIS_MAC,
      'Codex on this Mac': { handed: ['ROLE-TEXT'] },
      'Codex over SSH': { handed: ['ROLE-TEXT'] }
    }
  },
  ownerText: {
    spec: { ownerText: 'OWNER-TEXT' },
    marker: 'OWNER-TEXT',
    on: {
      'Claude Code on this Mac': { handed: ['"KOLOFT_OWNER_TEXT":"OWNER-TEXT"'] },
      'Claude Code over SSH': { handed: ['.owner.md', 'OWNER-TEXT'] },
      'Codex on this Mac': { handed: ['OWNER-TEXT'] },
      'Codex over SSH': { handed: ['OWNER-TEXT'] }
    }
  },
  conductor: {
    spec: { conductor: true },
    marker: '"conductor":true',
    on: {
      'Claude Code on this Mac': {
        handed: ['"conductor":true'],
        dropped: ['KOLOFT_AGENT_PROMPT']
      },
      'Claude Code over SSH': { handed: ['"conductor":true'] },
      'Codex on this Mac': {
        handed: [],
        dropped: ['HELPERS']
      },
      'Codex over SSH': CONDUCTORS_RUN_ON_THIS_MAC
    }
  },
  quietTurnEnds: {
    spec: { quietTurnEnds: true },
    marker: 'ENDING A TURN',
    on: {
      'Claude Code on this Mac': {
        handed: ['koloft-prompt-quiet-turn-ends.md'],
        dropped: ['koloft-prompt.md"']
      },
      'Claude Code over SSH': {
        handed: ['koloft-prompt-quiet-turn-ends.md'],
        dropped: ['koloft-prompt.md"']
      },
      'Codex on this Mac': CODEX_IS_NOT_TOLD_TO_ASK,
      'Codex over SSH': CODEX_IS_NOT_TOLD_TO_ASK
    }
  },
  trustFolder: {
    spec: { trustFolder: true },
    marker: 'trust',
    on: {
      'Claude Code on this Mac': { handed: ['"hasTrustDialogAccepted": true'] },
      'Claude Code over SSH': { handed: ['hasTrustDialogAccepted:true'] },
      'Codex on this Mac': { handed: ['trust_level = "trusted"'] },
      'Codex over SSH': { handed: ['trust_level = "trusted"'] }
    }
  }
}

describe('what each of the four kinds of session tab is handed for each launch feature, or why that kind takes nothing from it', () => {
  describe.each(Object.keys(KINDS) as Kind[])('%s', (kind) => {
    let plainLaunch: Promise<string> | undefined
    it.each(Object.keys(FEATURES) as LaunchFeature[])('%s', async (feature) => {
      const { spec, marker, on } = FEATURES[feature]
      const landing = on[kind]
      if ('takesNothing' in landing) {
        expect(await KINDS[kind](spec)).not.toContain(marker)
        return
      }
      plainLaunch ??= KINDS[kind]({})
      const plain = await plainLaunch
      const withFeature = await KINDS[kind](spec)
      for (const s of landing.handed) {
        expect(withFeature).toContain(s)
        expect(plain).not.toContain(s)
      }
      for (const s of landing.dropped ?? []) {
        expect(plain).toContain(s)
        expect(withFeature).not.toContain(s)
      }
    })
  })
})

// CC§18 ADR-0026
it("trusts Koloft's pasted-pictures folder and hands it to a Claude Code tab on this Mac whose first prompt names a picture there, and neither trusts nor hands a folder a picture line elsewhere names", async () => {
  const pictures = path.join(userData, 'palette-pictures')
  const elsewhere = path.join(home, 'elsewhere')
  for (const dir of [pictures, elsewhere]) fs.mkdirSync(dir)

  const other = await claudeTab(repo, { firstPrompt: `look\n\nPicture: ${elsewhere}/a.png` })
  expect(other).not.toContain('KOLOFT_PICTURE_FOLDER')
  expect(ownFile('.claude.json')).not.toContain('hasTrustDialogAccepted')

  const own = await claudeTab(repo, { firstPrompt: `look\n\nPicture: ${pictures}/a.png` })
  expect(own).toContain(`"KOLOFT_PICTURE_FOLDER":"${pictures}"`)
  expect(JSON.parse(ownFile('.claude.json')).projects).toEqual({
    [pictures]: { hasTrustDialogAccepted: true }
  })
})

// CC§23
it("hands a Claude Code butler resumed on this Mac the owner's instructions of today", async () => {
  const resumed = await claudeTab(repo, { resumeSessionId: 's1' }, true, {
    role: 'ROLE-TEXT',
    ownerText: 'TODAYS-OWNER-TEXT'
  })
  expect(resumed).toContain('"KOLOFT_OWNER_TEXT":"TODAYS-OWNER-TEXT"')
})

it("lets a Claude Code tab on this Mac run koloft without asking only when it brings Koloft's plugin", async () => {
  expect(await claudeTab(repo, {})).toContain('"allowKoloft":true')
  expect(await claudeTab(repo, {}, false)).toContain('"allowKoloft":false')
})

async function workspaceOfTheTab(
  cwd: string,
  pinned: string[],
  { butlerClaims = false, removedAfterStart = false, resumed = {} as Record<string, string> } = {}
): Promise<string | undefined> {
  const layout = {
    version: 6,
    workspaces: pinned.map((p) => ({ path: p })),
    workbench: { defaultOpen: false },
    members: [],
    panels: {}
  } as LayoutV6
  const workspaces = new WorkspaceManager({
    loadLayout: () => layout,
    ...(butlerClaims && { claimedFolder: butlersFolderClaim(userData) })
  } as unknown as WorkspaceManagerDeps)
  const listed = new ClaudeSessionStore({
    pinnedPaths: () => workspaces.pinnedPathList(),
    listedPaths: () => workspaces.listedPathList()
  } as unknown as ClaudeSessionStoreDeps)
  let backend: ClaudeBackend | undefined
  const store = {
    workspaceOf: (id: string) => resumed[id],
    isListedWorkspace: (folder: string) => listed.isListedWorkspace(folder),
    isMember: () => false,
    launchStarted: () => {}
  } as unknown as ClaudeSessionStore
  await claudeTab(
    cwd,
    { resumeSessionId: Object.keys(resumed)[0] },
    true,
    undefined,
    () => store,
    (b) => (backend = b)
  )
  if (removedAfterStart) layout.workspaces.length = 0
  return backend!.workspaceOfTab(TAB)
}

it('knows the pinned workspace a Claude Code tab was started in, here and over SSH, or the workspace of the session it resumes, before any session list places it, and no workspace for a folder that is not one or once that workspace is removed', async () => {
  const remote = `ssh://${MACHINE}${repo}`
  const sub = path.join(repo, 'sub')
  fs.mkdirSync(sub)
  expect(await workspaceOfTheTab(repo, [repo])).toBe(repo)
  expect(await workspaceOfTheTab(remote, [remote])).toBe(remote)
  expect(await workspaceOfTheTab(repo, [])).toBeUndefined()
  expect(await workspaceOfTheTab(repo, [repo], { removedAfterStart: true })).toBeUndefined()
  expect(await workspaceOfTheTab(sub, [repo], { resumed: { s1: repo } })).toBe(repo)
})

it("knows the butler's own folder as the workspace of a Claude Code tab started there, though it is not pinned, before any session list places it, and still no workspace for a folder neither pinned nor the butler's", async () => {
  const butlers = butlersFolderClaim(userData).path
  const elsewhere = path.join(home, 'elsewhere')
  for (const dir of [butlers, elsewhere]) fs.mkdirSync(dir, { recursive: true })
  expect(await workspaceOfTheTab(butlers, [repo], { butlerClaims: true })).toBe(butlers)
  expect(await workspaceOfTheTab(elsewhere, [repo], { butlerClaims: true })).toBeUndefined()
})

it('tells a Claude Code tab on this Mac to wrap every frame in synchronized output and scroll by region, and leaves one over SSH (inside tmux, where the switch does nothing) as it was', async () => {
  const local = await claudeTab(repo, {})
  expect(local).toContain('"CLAUDE_CODE_FORCE_SYNC_OUTPUT":"1"')
  expect(local).toContain('"CLAUDE_CODE_DECSTBM":"1"')
  const remote = await claudeTab(`ssh://${MACHINE}${repo}`, {})
  expect(remote).not.toContain('CLAUDE_CODE_FORCE_SYNC_OUTPUT')
  expect(remote).not.toContain('CLAUDE_CODE_DECSTBM')
})

it('starts the agent program above its tools wherever that program runs — Claude Code here and on the machine of a remote tab, and the Codex screen of a tab here or over SSH — and never the ssh that carries a tab to another machine, nor the Codex server behind a tab', async () => {
  const lift = '/usr/sbin/taskpolicy'
  expect(await claudeTab(repo, {})).toContain(`exec ${lift} -a claude`)
  const claudeThere = await claudeTab(`ssh://${MACHINE}${repo}`, {})
  expect(claudeThere.split('\n')[0]).not.toContain(lift)
  expect(claudeThere).toContain(ARGS_ABOVE_THEIR_TOOLS_ON_THE_MACHINE)
  const codexHere = await codexTab(repo, {})
  expect(codexHere).toContain(`"${lift}","-a","/fixture/codex","--remote"`)
  expect(codexHere.split(lift)).toHaveLength(2)
  const codexThere = await codexTab(`ssh://${MACHINE}${repo}`, {})
  expect(codexThere).toContain('"aboveItsTools":[false]')
  expect(codexThere).toContain(`clear; exec '${lift}' '-a' '/fixture/codex'`)
  expect(codexThere.split(lift)).toHaveLength(2)
})

it("hands a Claude Code tab on this Mac the koloft-docs plugin with agent tools on and off, and Koloft's plugin only with them on", async () => {
  const docs = '"KOLOFT_DOCS_PLUGIN":"/koloft/docs-plugin"'
  expect(await claudeTab(repo, {})).toContain(docs)
  const off = await claudeTab(repo, {}, false)
  expect(off).toContain(docs)
  expect(off).not.toContain('KOLOFT_AGENT_PLUGIN')
})

// PLATFORM§33
it("writes the machine's login-shell PATH into the start script of a Codex tab over SSH", async () => {
  expect(await codexTab(`ssh://${MACHINE}${repo}`, {})).toContain(
    `PATH="$PATH":'${MACHINE_LOGIN_PATH_FOLDERS}'`
  )
})
