import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'child_process'
import { randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import { app } from 'electron'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-claude-launch-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

const homeOfThisMac = await vi.hoisted(async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  return (process.env.HOME = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-claude-home-')))
})

afterAll(() => {
  for (const dir of [app.getPath('userData'), homeOfThisMac])
    fs.rmSync(dir, { recursive: true, force: true })
})

import { encodeCwd } from '@shared/cwdKey'
import { formatRemoteKey } from '@shared/remoteKey'
import type { CreateTabOptions } from '@shared/types'
import { accountEnv } from '../../src/agents/claude/main/claudeAccountEnv'
import { ClaudeBackend, machineHookSettings } from '../../src/agents/claude/main/backend'
import { writeTabHookSettings } from '../../src/agents/claude/main/claudeHooks'
import { machineClaudeArgs } from '../../src/agents/claude/main/claudeLaunch'
import { processStartUtc } from '../../src/agents/claude/main/claudeSessionRegistry'
import { claudeHeartbeat } from '../../src/agents/claude/main/machineTmp'
import type { ClaudeSessionInfo } from '../../src/agents/claude/main/claudeSessionInfo'
import type { ClaudeProgram } from '../../src/agents/claude/main/claudeProgram'
import { crossSessionLine } from '../../src/agents/claude/main/crossSessionMessage'
import type { LaunchedSession } from '../../src/main/accountPicker'
import { AccountPicker } from '../../src/agents/claude/main/claudeAccountPicker'
import { REMOTE_ENV_LINES } from '../../src/main/remote/install'
import { mirrorHookDir, tabPackageDir } from '../../src/main/remote/paths'
import { BROWSER_RELAY_FILE } from '../../src/main/remote/browserRelay'
import { mirrorProjectsRoot } from '../../src/agents/claude/main/claudeMirror'
import type { BytesResult } from '../../src/main/remote/ssh'
import { BackgroundFile } from '../../src/main/backgroundFile'
import { SessionOwnPicks } from '../../src/main/sessionOwnPicks'
import { markAttached } from '../../src/main/tabIds'
import { remoteWrapperScript, setupStatusline, statusLineSetting } from '../../src/main/statusline'
import { meta, NOW_MS, NOW_S, usage } from './helpers/accounts'
import {
  claudeBackendIn,
  MACHINE,
  MACHINE_FOLDER,
  MACHINE_PACKAGE,
  makeWorld,
  ON_THE_MACHINE,
  recordingPty,
  recordingSsh,
  shellOnThisMacAsTheMachine,
  type ClaudeSetup,
  type MachineSetup,
  type TabStarted,
  type World
} from './helpers/agentTabs'
import { trackerWiredAsTheAppWiresIt } from './helpers/claudeRunState'
import {
  modelTold,
  replyFrom as reply,
  skillPermissions,
  skillTurnThatCallsATool,
  skillTyped,
  toolAnswered,
  turnOpenedBy,
  userRecord as prompt
} from './helpers/skillTurn'

const TAB = 'pty-t1'
let world: World
let loginShell = '/bin/sh'

beforeEach(() => {
  world = makeWorld()
})

afterEach(() => world.gone())

const claudeOn = (
  machine: Partial<MachineSetup> = {},
  tracker: ClaudeSetup['tracker'] = {}
): ReturnType<typeof claudeBackendIn> =>
  claudeBackendIn(world, recordingPty(TAB).pty, {
    machine: { run: recordingSsh().run, ...machine },
    tracker
  })

const startedThere = async (
  backend: ReturnType<typeof claudeBackendIn>,
  spec: Partial<CreateTabOptions> = {}
): Promise<string> => {
  const made = await backend.create({ kind: 'claude', cwd: ON_THE_MACHINE, tabId: TAB, ...spec })
  if (!made.ok) throw new Error(`launch refused: ${made.code}`)
  return made.id
}

const theLineThatStartsClaudeIn = (tabId: string): string => {
  const script = path.join(tabPackageDir(world.userData, tabId), `${tabId}.sh`)
  return /^ *set -- claude .*$/m.exec(fs.readFileSync(script, 'utf8'))![0]
}

const putNodeOnMachine = (): void => {
  const node = path.join(world.home, '.koloft', 'node', 'bin')
  fs.mkdirSync(node, { recursive: true })
  fs.symlinkSync(process.execPath, path.join(node, 'node'))
}

describe.each(['/bin/sh', '/bin/tcsh'])(
  "whether Claude Code trusts a folder on another machine, read from Claude Code's own file there, when the login shell there is %s",
  (shell) => {
    let repo: string
    const git = (...args: string[]): string =>
      execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
    const asTheMachine = shellOnThisMacAsTheMachine(
      () => world.home,
      () => loginShell
    )
    const onAMachineWithNoNodeOnItsPath = (
      cmd: string,
      opts?: { input?: Buffer }
    ): Promise<BytesResult> => {
      const at = cmd.lastIndexOf(' ') + 1
      const body = Buffer.from(cmd.slice(at), 'base64').toString('utf8')
      expect(body).toContain(REMOTE_ENV_LINES)
      const noNode = body.replace(
        REMOTE_ENV_LINES,
        `${REMOTE_ENV_LINES}\nexport PATH=/usr/bin:/bin`
      )
      return asTheMachine(cmd.slice(0, at) + Buffer.from(noNode).toString('base64'), opts)
    }
    const trusts = (dir: string, run = asTheMachine): Promise<boolean> =>
      claudeOn({ run }).trustsFolder(formatRemoteKey(MACHINE, dir))
    const trustedInClaudeJson = (dir: string): void =>
      fs.writeFileSync(
        path.join(world.home, '.claude.json'),
        JSON.stringify({ projects: { [dir]: { hasTrustDialogAccepted: true } } }, null, 2)
      )

    beforeEach(() => {
      loginShell = shell
      repo = world.repo
      fs.mkdirSync(path.join(repo, 'sub'))
      git('init', '-q')
      git(
        '-c',
        'user.email=t@t',
        '-c',
        'user.name=t',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'init'
      )
    })
    afterEach(() => (loginShell = '/bin/sh'))

    // CC§9
    it("reads a folder in the machine's .claude.json, and one under it, as trusted", async () => {
      putNodeOnMachine()
      fs.writeFileSync(path.join(world.home, '.claude.json'), '{"numStartups":3}\n')
      expect(await trusts(repo)).toBe(false)
      trustedInClaudeJson(repo)
      expect(await trusts(path.join(repo, 'sub'))).toBe(true)
    })

    // CC§9
    it('on a machine with no node, where Koloft cannot read the trust, a folder reads as not trusted, so a scheduled run is never let through on a guess', async () => {
      trustedInClaudeJson(repo)
      expect(await trusts(repo, onAMachineWithNoNodeOnItsPath)).toBe(false)
    })

    // CC§9
    it("stops looking up at the top of the machine's git repo: a repo in a trusted folder is not trusted, a worktree of a trusted repo is", async () => {
      putNodeOnMachine()
      fs.mkdirSync(path.join(world.home, 'plain'))
      trustedInClaudeJson(world.home)

      expect(await trusts(path.join(world.home, 'plain'))).toBe(true)
      expect(await trusts(path.join(repo, 'sub'))).toBe(false)

      trustedInClaudeJson(repo)
      git('worktree', 'add', '-q', '-b', 'worktree-w', path.join(repo, '.claude', 'worktrees', 'w'))
      expect(await trusts(path.join(repo, '.claude', 'worktrees', 'w'))).toBe(true)
    })

    // CC§9
    it('on the machine too, a submodule or a worktree whose main repo is gone, under a trusted repo, is not trusted: a .git file with no readable commondir is its own top', async () => {
      putNodeOnMachine()
      const submodule = path.join(repo, 'sub')
      fs.mkdirSync(path.join(repo, '.git', 'modules', 'sub'), { recursive: true })
      fs.writeFileSync(path.join(submodule, '.git'), 'gitdir: ../.git/modules/sub\n')
      const orphan = path.join(repo, 'orphan')
      fs.mkdirSync(orphan)
      fs.writeFileSync(
        path.join(orphan, '.git'),
        `gitdir: ${path.join(world.home, 'gone', '.git')}\n`
      )
      trustedInClaudeJson(repo)

      expect(await trusts(submodule)).toBe(false)
      expect(await trusts(orphan)).toBe(false)
    })
  }
)

it('a folder on another machine is not called untrusted by Claude Code when that machine cannot be reached', async () => {
  const unreachable = async (): Promise<BytesResult> => ({
    code: 255,
    stdout: Buffer.alloc(0),
    stderr: 'ssh: connect to host devbox port 22: Operation timed out'
  })
  expect(await claudeOn({ run: unreachable }).trustsFolder(ON_THE_MACHINE)).toBe(true)
})

describe('what a remote launch hands claude', () => {
  const root = ON_THE_MACHINE

  // CC§9
  it('carries the model, effort, permission and name a local launch carries, but not its first prompt, which everyone on that machine could read in the process list', () => {
    expect(
      machineClaudeArgs(
        {
          root,
          worktree: 'nightly-1',
          model: 'sonnet',
          effort: 'high',
          permission: 'acceptEdits',
          name: 'Nightly report',
          firstPrompt: '/daily-report'
        },
        'sid1',
        true
      )
    ).toEqual({
      ok: true,
      args: [
        '--session-id',
        'sid1',
        '-w',
        'nightly-1',
        '--model',
        'sonnet',
        '--effort',
        'high',
        '--permission-mode',
        'acceptEdits',
        '--name',
        'Nightly report'
      ]
    })
  })

  // CC§18
  it('a first prompt whose picture sits in any other folder than Koloft’s own on the machine hands claude no --add-dir, as claude would stop on its question about that folder', () => {
    const firstPrompt =
      'fix it\n\nPicture: /Users/me/Library/Application Support/Koloft/palette-pictures/a.png'
    expect(machineClaudeArgs({ root, firstPrompt }, 'sid1', false)).toEqual({
      ok: true,
      pictures: undefined,
      args: ['--session-id', 'sid1']
    })
  })

  it('a first prompt that names a pasted picture also hands claude the picture’s folder on the machine with --add-dir', () => {
    const firstPrompt = 'fix it\n\nPicture: /home/me/.koloft/element-picks/a.png'
    expect(machineClaudeArgs({ root, firstPrompt }, 'sid1', false)).toEqual({
      ok: true,
      pictures: '/home/me/.koloft/element-picks',
      args: ['--session-id', 'sid1', '--add-dir', '/home/me/.koloft/element-picks']
    })
  })

  it('asks as a session you start does when the job keeps the usual permission, and a resume carries no name or prompt', () => {
    expect(machineClaudeArgs({ root, permission: 'default' }, 'sid1', true)).toEqual({
      ok: true,
      args: ['--session-id', 'sid1', '--dangerously-skip-permissions']
    })
    expect(machineClaudeArgs({ root, permission: 'default' }, 'sid1', false)).toEqual({
      ok: true,
      args: ['--session-id', 'sid1']
    })
    expect(
      machineClaudeArgs(
        { root, resumeSessionId: 'old1', name: 'n', firstPrompt: 'x' },
        'sid1',
        false
      )
    ).toEqual({ ok: true, args: ['--resume', 'old1'] })
  })
})

describe('a Claude Code session started on another machine', () => {
  const scriptOf = (tabId: string): string =>
    fs.readFileSync(path.join(tabPackageDir(world.userData, tabId), `${tabId}.sh`), 'utf8')

  it('two started at once land on two accounts, as two on this Mac do', async () => {
    const accounts = ['a', 'b'].map((name) => meta({ name }))
    const sessions: LaunchedSession[] = []
    const picker = new AccountPicker({
      listAccounts: () => accounts,
      fablePriority: () => false,
      readSecret: async () => null,
      probe: async () => ({ ok: false, error: 'network' }),
      onProbeOutcome: () => {},
      launchedSessions: () => sessions,
      recordPick: (tabId, account) => sessions.push({ tabId, account }),
      now: () => NOW_MS
    })
    accounts.forEach((a, i) =>
      picker.cacheUsage(
        'oauth',
        a.name,
        usage({ u5: 0.3, u7: 0.4, r5: NOW_S + 36_000, r7: NOW_S + (i + 1) * 86_400 })
      )
    )
    const handed: string[] = []
    const backend = claudeOn({
      pickAccount: async (launchKey) => {
        const res = await picker.pick(launchKey)
        if (!res.account) return undefined
        handed.push(res.account)
        return { env: {}, banner: '' }
      }
    })
    await Promise.all([
      startedThere(backend, { tabId: 'pty-a' }),
      startedThere(backend, { tabId: 'pty-b' })
    ])
    expect(handed.sort()).toEqual(['a', 'b'])
  })

  it('a --model asked of it yields to a custom endpoint account that pins its own model, and stays on any other account', async () => {
    const scriptOnAnAccountWith = async (env: Record<string, string>): Promise<string> => {
      const backend = claudeOn({ pickAccount: async () => ({ env, banner: '' }) })
      return scriptOf(await startedThere(backend, { model: 'opus' }))
    }
    expect(await scriptOnAnAccountWith({ ANTHROPIC_MODEL: 'glm-5.2' })).not.toContain('--model')
    expect(await scriptOnAnAccountWith({})).toMatch(/'--model' 'opus'|--model opus/)
  })

  // CC§7
  it('is held to the Claude Code that keeps a saved Anthropic key to itself on a custom gateway account only, never on a subscription or an Anthropic API key', async () => {
    const scriptOnAnAccountWith = async (env: Record<string, string>): Promise<string> =>
      scriptOf(await startedThere(claudeOn({ pickAccount: async () => ({ env, banner: '' }) }), {}))
    const token = 'made-up'
    expect(
      await scriptOnAnAccountWith(
        accountEnv('custom', 'glm', token, { baseUrl: 'https://gateway.test' })
      )
    ).toContain('2.1.353')
    expect(await scriptOnAnAccountWith(accountEnv('oauth', 'bravo', token))).not.toContain(
      '2.1.353'
    )
    expect(await scriptOnAnAccountWith(accountEnv('apikey', 'main', token))).not.toContain(
      '2.1.353'
    )
  })

  // ADR-0028
  it('is known to skip permission checks from its own permission or else from Settings, so a message the owner sends it can claim its real class', async () => {
    const classOf = async (
      skipPermissions: boolean,
      permission?: 'bypass' | 'default'
    ): Promise<string> => {
      const backend = claudeOn({ skipPermissions })
      return backend.permissionClass(await startedThere(backend, { permission }))
    }
    expect(await classOf(true)).toBe('bypass')
    expect(await classOf(true, 'default')).toBe('bypass')
    expect(await classOf(false)).toBe('prompting')
    expect(await classOf(false, 'bypass')).toBe('bypass')
  })

  describe('with Playwright MCP servers the owner set up on that machine', () => {
    const PLAYWRIGHT = { command: 'npx', args: ['-y', '@playwright/mcp@latest'] }
    const inAFile = (mcpServers: object): string => JSON.stringify({ mcpServers }, null, 2)
    let ownersFiles: Record<string, string>
    let folder: string

    beforeEach(() => {
      putNodeOnMachine()
      folder = path.join(world.repo, 'app')
      fs.mkdirSync(folder)
      execFileSync('git', ['-C', world.repo, 'init', '-q'])
      ownersFiles = {
        [path.join(world.home, '.claude.json')]: JSON.stringify({
          oauthAccount: { token: 'SECRET-sign-in' },
          mcpServers: {
            playwright: { ...PLAYWRIGHT, env: { PROXY_PASSWORD: 'SECRET-own-env' } },
            tracker: {
              command: 'tracker-mcp',
              args: ['--token', 'SECRET-arg'],
              env: { TRACKER_TOKEN: 'SECRET-env' }
            },
            hosted: {
              type: 'http',
              url: 'https://mcp.example/?key=SECRET-url',
              headers: { Authorization: 'Bearer SECRET-header' }
            }
          },
          projects: {
            [world.repo]: { mcpServers: { inThisProject: PLAYWRIGHT } },
            [path.join(world.home, 'other')]: { mcpServers: { inAnother: PLAYWRIGHT } }
          }
        }),
        [path.join(world.repo, '.mcp.json')]: inAFile({
          above: PLAYWRIGHT,
          shared: { command: 'shared-mcp', env: { SHARED_TOKEN: 'SECRET-shared' } }
        }),
        [path.join(folder, '.mcp.json')]: inAFile({ here: { command: '/opt/bin/playwright-mcp' } })
      }
      for (const [file, text] of Object.entries(ownersFiles)) fs.writeFileSync(file, text)
    })

    const start = async (
      browserControl: boolean,
      answered: (r: BytesResult) => BytesResult = (r) => r
    ): Promise<{ allowed: string[]; cameToThisMac: string }> => {
      let allowed: string[] | undefined
      let cameToThisMac = ''
      const there = shellOnThisMacAsTheMachine(
        () => world.home,
        () => loginShell
      )
      const backend = claudeOn({
        browserControl,
        run: async (cmd, opts) => {
          const r = await there(cmd, opts)
          cameToThisMac += r.stdout.toString('utf8') + r.stderr
          return r.stdout.includes('@playwright/mcp') ? answered(r) : r
        },
        hookSettings: (_tabId, _dir, _allowKoloft, servers) => {
          allowed = servers
          return {}
        }
      })
      await startedThere(backend, { cwd: formatRemoteKey(MACHINE, folder) })
      return { allowed: allowed!, cameToThisMac }
    }

    // ADR-0048 ADR-0064
    it('and browser control on, is let use each one its folder reaches there without asking — in ~/.claude.json for every folder or for this project, in a .mcp.json in the folder or above it — and no other project’s; the owner’s files stay as they were and no secret in them comes to this Mac', async () => {
      const { allowed, cameToThisMac } = await start(true)
      expect([...allowed].sort()).toEqual(['above', 'here', 'inThisProject', 'playwright'])
      expect(scriptOf(TAB)).toContain(BROWSER_RELAY_FILE)
      expect(cameToThisMac).toContain('@playwright/mcp')
      expect(cameToThisMac).not.toContain('SECRET')
      for (const [file, text] of Object.entries(ownersFiles))
        expect(fs.readFileSync(file, 'utf8')).toBe(text)
    })

    it.each<{ how: string; answered: (r: BytesResult) => BytesResult }>([
      {
        how: 'cut off halfway',
        answered: (r) => ({ ...r, stdout: r.stdout.subarray(0, r.stdout.length / 2) })
      },
      {
        how: 'no list at all',
        answered: (r) => ({ ...r, stdout: Buffer.from('Welcome back!\n') })
      },
      { how: 'missing, as when none came in time', answered: (r) => ({ ...r, code: 255 }) }
    ])(
      'and the machine’s answer about them is $how, still starts, with the way to the Workbench browser and none let use without asking',
      async ({ answered }) => {
        const { allowed, cameToThisMac } = await start(true, answered)
        expect(cameToThisMac).toContain('@playwright/mcp')
        expect(allowed).toEqual([])
        expect(scriptOf(TAB)).toContain(BROWSER_RELAY_FILE)
      }
    )

    // ADR-0064
    it('and browser control off, gets no way to the Workbench browser for them and is let use none without asking', async () => {
      expect((await start(false)).allowed).toEqual([])
      expect(scriptOf(TAB)).not.toContain(BROWSER_RELAY_FILE)
    })
  })

  it('has its first prompt only in files its user alone can read, not in its start script, its account file or the line typed into the tab; a resumed one has none at all', async () => {
    const FIRST_PROMPT = 'do not show this to others'
    const launchedWith = async (spec: Partial<CreateTabOptions>) => {
      const { started, pty } = recordingPty(TAB)
      const pickAccount = async () => ({ env: { ANT_ACCOUNT: 'work' }, banner: '' })
      const backend = claudeBackendIn(world, pty, {
        machine: { run: recordingSsh().run, pickAccount }
      })
      await startedThere(backend, { firstPrompt: FIRST_PROMPT, ...spec })
      const dir = tabPackageDir(world.userData, TAB)
      const files = fs.readdirSync(dir).map((name) => path.join(dir, name))
      return {
        typedLine: started[0].typedLine,
        files: files.map((file) => path.basename(file)),
        holdingIt: files.filter((file) => fs.readFileSync(file, 'utf8').includes(FIRST_PROMPT))
      }
    }

    const fresh = await launchedWith({})
    expect(fresh.files).toEqual(expect.arrayContaining([`${TAB}.sh`, `${TAB}.env`]))
    expect(fresh.typedLine).not.toContain(FIRST_PROMPT)
    expect(fresh.holdingIt.map((file) => path.basename(file))).toEqual([`${TAB}.first-000000`])
    expect(fs.statSync(fresh.holdingIt[0]).mode & 0o777).toBe(0o600)

    fs.rmSync(tabPackageDir(world.userData, TAB), { recursive: true })
    const resumed = await launchedWith({ resumeSessionId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' })
    expect(resumed.typedLine).not.toContain(FIRST_PROMPT)
    expect(resumed.holdingIt).toEqual([])
    expect(scriptOf(TAB)).not.toContain('.first-')
  })

  it('resumed after its tmux ended, its account is picked with its own id, so it can stay on the account it ran on', async () => {
    const ended = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    const pickAccount = vi.fn(async () => ({ env: {}, banner: '' }))
    await startedThere(claudeOn({ pickAccount }), { resumeSessionId: ended })
    expect(pickAccount).toHaveBeenCalledWith(`launch-${ended}`, ended)
  })

  it("a new one is followed as a tab of that machine: in its folder there, under the tmux session named for its session, its transcripts looked for in this Mac's copy of that machine's; the account picked for the launch becomes the tab's, and what an earlier tab of the same id reported from that machine is forgotten", async () => {
    const track = vi.fn()
    const movePick = vi.fn()
    const reportOfAnEarlierTab = path.join(mirrorHookDir(world.userData, MACHINE), `${TAB}.json`)
    fs.mkdirSync(path.dirname(reportOfAnEarlierTab), { recursive: true })
    fs.writeFileSync(reportOfAnEarlierTab, '{}')
    const tabId = await startedThere(claudeOn({}, { track, movePick }))
    expect(track).toHaveBeenCalledWith(tabId, MACHINE_FOLDER, {
      host: MACHINE,
      projectsRoot: mirrorProjectsRoot(world.userData, MACHINE),
      tmuxName: expect.stringMatching(/^k-[0-9a-f-]{36}$/)
    })
    const sessionId = (track.mock.calls[0][2] as { tmuxName: string }).tmuxName.slice('k-'.length)
    expect(movePick).toHaveBeenCalledWith(`launch-${sessionId}`, tabId)
    expect(fs.existsSync(reportOfAnEarlierTab)).toBe(false)
  })

  it('one still running there, attached to again, is bound to its session at once, in its folder there, and no account is moved to the tab', async () => {
    const stillRunning = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    const bindSession = vi.fn()
    const movePick = vi.fn()
    const backend = claudeOn({ alive: () => new Set([stillRunning]) }, { bindSession, movePick })
    const tabId = await startedThere(backend, { resumeSessionId: stillRunning })
    expect(bindSession).toHaveBeenCalledWith(tabId, '', stillRunning, MACHINE_FOLDER)
    expect(movePick).not.toHaveBeenCalled()
  })
})

// CC§5
describe.each([
  { where: 'on this Mac', machine: false },
  { where: 'on another machine', machine: true }
])(
  'a session that runs in the background, such as a copy made with /fork, whose row is opened $where',
  ({ machine }) => {
    const COPY = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb'
    const WINDOW = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
    const JOB = '1a2b3c4d'
    const TAB_OF_THE_LAST_RUN = 'pty-gone'
    const COULD_NOT_LIST = { code: 255, stdout: Buffer.from(''), stderr: '' }
    const LISTS_OR_STOPS_A_CLAUDE = /\.claude\/sessions|claude stop/
    const ASKS_IF_HALF_MADE = /is_no_worktree "\$1"/
    let copy: ChildProcess
    let program: string
    let stopsAsked: string

    const claudeFile = (...parts: string[]): string =>
      path.join(machine ? world.home : homeOfThisMac, '.claude', ...parts)
    const registryFile = (): string => claudeFile('sessions', `${copy.pid}.json`)
    const report = (): string => {
      return execFileSync('/bin/sh', ['-c', claudeHeartbeat.shell], {
        env: { HOME: world.home, PATH: '/usr/bin:/bin' },
        encoding: 'utf8'
      })
    }

    beforeEach(async () => {
      copy = spawn('sleep', ['120'], { stdio: 'ignore' })
      program = path.join(world.home, 'claude-bin')
      stopsAsked = path.join(world.home, 'stops-asked')
      fs.mkdirSync(program)
      fs.mkdirSync(claudeFile('sessions'), { recursive: true })
      fs.mkdirSync(claudeFile('jobs', JOB), { recursive: true })
      fs.writeFileSync(
        claudeFile('jobs', JOB, 'state.json'),
        JSON.stringify({ forkParentSessionId: WINDOW })
      )
      fs.writeFileSync(
        registryFile(),
        JSON.stringify({
          pid: copy.pid,
          procStart: await processStartUtc(copy.pid!),
          sessionId: COPY,
          kind: 'bg',
          jobId: JOB,
          cwd: machine ? MACHINE_FOLDER : world.repo,
          status: 'idle'
        })
      )
      claudeStops(`echo "$*" >> '${stopsAsked}'; rm '${registryFile()}'`)
    })

    afterEach(() => {
      copy.kill('SIGKILL')
      fs.rmSync(claudeFile('sessions'), { recursive: true, force: true })
      fs.rmSync(claudeFile('jobs'), { recursive: true, force: true })
    })

    const claudeStops = (does: string): void =>
      fs.writeFileSync(path.join(program, 'claude'), `#!/bin/sh\n${does}\n`, { mode: 0o755 })

    const itsEntryNowSays = (more: object): void => {
      const entry = JSON.parse(fs.readFileSync(registryFile(), 'utf8'))
      fs.writeFileSync(registryFile(), JSON.stringify({ ...entry, ...more }))
    }
    const wasMovedToTheBackgroundInstead = (): void =>
      fs.writeFileSync(claudeFile('jobs', JOB, 'state.json'), JSON.stringify({ state: 'running' }))

    function koloft({
      connected = true,
      lists = true,
      row = {},
      alive,
      realTracker,
      events
    }: {
      connected?: boolean
      lists?: boolean
      row?: object
      alive?: MachineSetup['alive']
      realTracker?: ClaudeSetup['realTracker']
      events?: ClaudeSetup['events']
    } = {}) {
      const overSsh = recordingSsh((ran) => (ASKS_IF_HALF_MADE.test(ran) ? { code: 1 } : {}))
      const asTheMachine = shellOnThisMacAsTheMachine(
        () => world.home,
        () => '/bin/sh'
      )
      const { started, pty } = recordingPty(TAB)
      let shown: string | undefined
      const bindSession = vi.fn()
      const setStatus = vi.fn()
      const pickAccount = vi.fn(async () => ({ env: {}, banner: '' }))
      const cwd = machine ? MACHINE_FOLDER : world.repo
      const workspace = machine ? ON_THE_MACHINE : world.repo
      const backend = claudeBackendIn(
        world,
        Object.assign(pty as object, {
          shimDir: program,
          get: (id: string) => (id === TAB_OF_THE_LAST_RUN ? undefined : { alive: true })
        }),
        {
          machine: {
            alive,
            run: (cmd, opts) => {
              const script = Buffer.from(cmd.slice(cmd.lastIndexOf(' ') + 1), 'base64').toString()
              if (!LISTS_OR_STOPS_A_CLAUDE.test(script)) return overSsh.run(cmd, opts)
              return lists ? asTheMachine(cmd, opts) : Promise.resolve(COULD_NOT_LIST)
            },
            loginPath: async () => program,
            pickAccount
          },
          tracker: {
            bindSession,
            setStatus,
            aliveTabFor: (id) => (id === shown ? TAB : null),
            infoOf: () => (shown ? ({ sessionId: shown } as ClaudeSessionInfo) : undefined)
          },
          realTracker,
          events,
          remoteTargets: () => [{ host: MACHINE, paths: [] }],
          machines: { connected: () => connected, ...(alive && { alive }) },
          store: {
            workspaceOf: () => workspace,
            findRow: (id: string) =>
              id === COPY ? { id, cwd, title: '⑂ try it', ...row } : undefined,
            isMember: () => true,
            isListedWorkspace: () => true,
            bucketDirOf: () => undefined,
            onSessionBound: () => {},
            adopt: () => {},
            archiveSession: () => true,
            transcriptFileOf: () => undefined
          } as unknown as ClaudeSetup['store']
        }
      )
      const opened = async (
        sessionId = COPY,
        agentStartedUnder?: string,
        permission?: 'bypass'
      ): Promise<string> => {
        const asked = { sessionId, cwd: workspace, agentStartedUnder, permission }
        expect(await backend.resume(asked)).toMatchObject({ ok: true })
        if (!machine) return started.at(-1)!.typedLine!
        return theLineThatStartsClaudeIn(TAB)
      }
      const shows = (sessionId: string): void => void (shown = sessionId)
      const look = async (): Promise<void> => {
        if (machine) backend.copies.heardFromMachine(MACHINE, report().split('\n'))
        else await backend.copies.lookHere()
      }
      return { backend, started, opened, shows, look, bindSession, setStatus, pickAccount, cwd }
    }

    const ATTACHES = new RegExp(`attach'? '?${JOB}`)
    const STARTS_IT_AGAIN = new RegExp(`--resume'? '?${COPY}`)

    it('is joined with claude attach while it runs, on another machine with the settings of the tab that joins it, never started a second time: its tab is on that session at once and picks no account; once it was stopped it is resumed as any session', async () => {
      const { backend, opened, bindSession, pickAccount, cwd } = koloft()
      expect(await backend.resumePlan(COPY)).toEqual({ action: 'direct', cwd })
      const joins = await opened()
      expect(joins).toMatch(ATTACHES)
      expect(joins).not.toContain('--resume')
      if (machine) {
        expect(joins).toMatch(/claude --settings "\$settings" .*attach/)
        expect(fs.readdirSync(tabPackageDir(world.userData, TAB))).toContain(`${TAB}.json`)
      }
      expect(bindSession).toHaveBeenCalledWith(TAB, '', COPY, cwd)
      expect(pickAccount).not.toHaveBeenCalled()

      fs.rmSync(registryFile())
      const resumes = await opened()
      expect(resumes).toMatch(STARTS_IT_AGAIN)
      expect(resumes).not.toMatch(ATTACHES)
    })

    it('that a /clear gave a new session is followed by the tab open on it, and is still joined, not started again, when that session is opened', async () => {
      const AFTER_CLEAR = 'cccccccc-3333-4333-8333-cccccccccccc'
      const { opened, bindSession, shows, look } = koloft()
      await look()
      await opened()
      shows(COPY)
      itsEntryNowSays({ sessionId: AFTER_CLEAR })
      await look()
      expect(bindSession.mock.calls.at(-1)?.slice(0, 3)).toEqual([TAB, '', AFTER_CLEAR])
      expect(await opened(AFTER_CLEAR)).toMatch(ATTACHES)
    })

    it('that was not made with /fork but moved to the background with ← or /background shows what it does in the tab that joined it, until that tab is closed', async () => {
      wasMovedToTheBackgroundInstead()
      const { backend, opened, shows, look, setStatus } = koloft()
      await look()
      expect(backend.copies.running(COPY)).toBeUndefined()
      expect(await opened()).toMatch(ATTACHES)
      shows(COPY)
      itsEntryNowSays({ status: 'busy' })
      await look()
      expect(setStatus).toHaveBeenLastCalledWith(TAB, 'working')

      backend.onPtyExit(TAB, false)
      await look()
      expect(backend.copies.running(COPY)).toBeUndefined()
    })

    it.runIf(machine)(
      'that was moved with ← or /background and whose window is still open there has each turn reported once in the tab that joined it after Koloft restarted, though the log of the tab it was moved from names that turn too',
      async () => {
        wasMovedToTheBackgroundInstead()
        const realTracker = trackerWiredAsTheAppWiresIt()
        onTestFinished(() => {
          realTracker.untrack(TAB)
          markAttached(TAB, false)
        })
        const turns: [string, string][] = []
        const { backend, opened, look } = koloft({
          alive: () => new Set([COPY]),
          realTracker,
          events: (tab, { type }) => {
            if (type === 'prompt' || type === 'stop') turns.push([tab, type])
          }
        })
        const ANOTHER_TAB = 'pty-t2'
        const logs = mirrorHookDir(world.userData, MACHINE)
        fs.mkdirSync(logs, { recursive: true })
        const logged = (tabId: string, event: string): void =>
          fs.appendFileSync(
            path.join(logs, `${tabId}.status.jsonl`),
            `${JSON.stringify({ tabId, event, sessionId: COPY, tmux: '' })}\n`
          )
        const turnsOf = (tab: string): string[] =>
          turns.filter(([id]) => id === tab).map(([, type]) => type)
        await look()
        expect(await opened()).toMatch(ATTACHES)
        await look()
        backend.watchRemoteHookMirrors()
        for (const [status, event] of [
          ['busy', 'prompt'],
          ['idle', 'stop']
        ]) {
          itsEntryNowSays({ status })
          await look()
          logged(TAB_OF_THE_LAST_RUN, event)
          logged(ANOTHER_TAB, event)
          await vi.waitFor(() => expect(turnsOf(ANOTHER_TAB)).toContain(event), { timeout: 5000 })
        }
        expect(turnsOf(TAB)).toEqual(['prompt', 'stop'])
      }
    )

    const settingsOf = (tab: string): object => ({
      respawnFlags: ['--settings', `/home/me/.koloft/hooks/${tab}.interrupt.json`]
    })
    it.runIf(machine).each([
      {
        opened: 'that was moved with ← out of the tab Koloft brings back after a restart',
        state: settingsOf(TAB_OF_THE_LAST_RUN),
        broughtBack: TAB_OF_THE_LAST_RUN,
        joins: 'its window, not through the job',
        joinsTheJob: false
      },
      {
        opened: 'that was moved with ← out of another tab than the one Koloft brings back',
        state: settingsOf('pty-other'),
        broughtBack: TAB_OF_THE_LAST_RUN,
        joins: 'the job',
        joinsTheJob: true
      },
      {
        opened: 'that was moved with ← and whose row the owner opens',
        state: settingsOf(TAB_OF_THE_LAST_RUN),
        broughtBack: undefined,
        joins: 'the job',
        joinsTheJob: true
      },
      {
        opened: 'made with /fork in the tab Koloft brings back',
        state: { ...settingsOf(TAB_OF_THE_LAST_RUN), forkParentSessionId: WINDOW },
        broughtBack: TAB_OF_THE_LAST_RUN,
        joins: 'the job',
        joinsTheJob: true
      },
      {
        opened: 'typed as a task in the list ← opens in the tab Koloft brings back',
        state: {
          ...settingsOf(TAB_OF_THE_LAST_RUN),
          template: 'claude',
          originCwd: MACHINE_FOLDER
        },
        broughtBack: TAB_OF_THE_LAST_RUN,
        joins: 'the job',
        joinsTheJob: true
      }
    ])('$opened is joined through $joins', async ({ state, broughtBack, joinsTheJob }) => {
      fs.writeFileSync(claudeFile('jobs', JOB, 'state.json'), JSON.stringify(state))
      const { opened, look } = koloft({ alive: () => new Set([COPY]) })
      onTestFinished(() => markAttached(TAB, false))
      await look()
      expect(ATTACHES.test(await opened(COPY, broughtBack))).toBe(joinsTheJob)
    })

    it.each([
      { job: 'a copy made with /fork', moved: false },
      { job: 'a conversation moved with ← or /background that no tab joined', moved: true }
    ])(
      'keeps the worktree it works in occupied, under its title, with no tab open, and only until Koloft has stopped it: $job',
      async ({ moved }) => {
        if (moved) wasMovedToTheBackgroundInstead()
        const tree = '.claude/worktrees/try'
        itsEntryNowSays({ cwd: `${machine ? MACHINE_FOLDER : world.repo}/${tree}/src` })
        const { backend, look } = koloft()
        const workspace = machine ? ON_THE_MACHINE : world.repo
        await look()
        expect(backend.occupantOf(`${workspace}/${tree}`)).toBe('⑂ try it')
        expect(backend.occupantOf(workspace)).toBeNull()

        claudeStops('exit 1')
        await backend.stopInBackground(COPY)
        expect(backend.occupantOf(`${workspace}/${tree}`)).toBe('⑂ try it')
        claudeStops(`rm '${registryFile()}'`)
        await backend.stopInBackground(COPY)
        expect(backend.occupantOf(`${workspace}/${tree}`)).toBeNull()
      }
    )

    it.runIf(machine)(
      'is not taken for another session in its own worktree when it was moved with ← or /background and no tab joined it: it is opened and joined at once, with no question',
      async () => {
        wasMovedToTheBackgroundInstead()
        const tree = `${MACHINE_FOLDER}/.claude/worktrees/try`
        itsEntryNowSays({ cwd: tree })
        const { backend, opened, look } = koloft({
          row: {
            cwd: tree,
            worktreeState: {
              worktreePath: tree,
              worktreeName: 'try',
              worktreeBranch: 'worktree-try',
              originalCwd: MACHINE_FOLDER,
              originalHeadCommit: 'abc'
            }
          }
        })
        await look()
        expect(await backend.resumePlan(COPY)).toEqual({ action: 'direct', cwd: tree })
        expect(await opened()).toMatch(ATTACHES)
      }
    )

    it.each([
      { tab: 'the tab that joined it', broughtBack: undefined, beforeAnyPrompt: 'prompting' },
      ...(machine
        ? [
            {
              tab: 'the tab it was moved out of with ←, brought back after a restart,',
              broughtBack: TAB_OF_THE_LAST_RUN,
              beforeAnyPrompt: 'bypass'
            }
          ]
        : [])
    ])(
      'gives $tab the permission class of the last prompt in its transcript, and $beforeAnyPrompt before there is one, when that tab was started with bypass',
      async ({ broughtBack, beforeAnyPrompt }) => {
        const realTracker = trackerWiredAsTheAppWiresIt()
        onTestFinished(() => realTracker.untrack(TAB))
        const projects = machine
          ? mirrorProjectsRoot(world.userData, MACHINE)
          : claudeFile('projects')
        const folder = path.join(projects, encodeCwd(machine ? MACHINE_FOLDER : world.repo))
        const transcript = path.join(folder, `${COPY}.jsonl`)
        const prompted = (permissionMode: string): void =>
          fs.appendFileSync(
            transcript,
            `${JSON.stringify({ ...prompt('go on'), permissionMode })}\n`
          )
        fs.mkdirSync(folder, { recursive: true })
        if (broughtBack)
          fs.writeFileSync(
            claudeFile('jobs', JOB, 'state.json'),
            JSON.stringify(settingsOf(broughtBack))
          )
        const { backend, opened, look } = koloft({ realTracker, alive: () => new Set([COPY]) })
        onTestFinished(() => markAttached(TAB, false))
        await look()
        await opened(COPY, broughtBack, 'bypass')
        expect(backend.permissionClass(TAB)).toBe(beforeAnyPrompt)
        for (const [mode, itsClass] of [
          ['default', 'prompting'],
          ['bypassPermissions', 'bypass'],
          ['acceptEdits', 'prompting']
        ]) {
          prompted(mode)
          await vi.waitFor(() => expect(backend.permissionClass(TAB)).toBe(itsClass), {
            timeout: 5000
          })
        }
      }
    )

    it.runIf(!machine)(
      'is joined from the folder of its workspace when its own folder is gone',
      async () => {
        const { backend, opened, started } = koloft({
          row: { cwd: path.join(world.repo, '.claude', 'worktrees', 'gone') }
        })
        expect(await backend.resumePlan(COPY)).toEqual({ action: 'direct', cwd: world.repo })
        expect(await opened()).toMatch(ATTACHES)
        expect(started.at(-1)!.cwd).toBe(world.repo)
      }
    )

    it('is ended by Stop with claude stop and its job, and its row stops running in the background at once; when claude cannot, it still runs there, and then or when it no longer runs the owner is told so; its row still sits under the session it came from once Koloft was started again, and moves up under the outer one once that session is archived', async () => {
      const { backend, look } = koloft()
      await look()
      claudeStops('exit 1')
      expect(await backend.stopInBackground(COPY)).toBe('Koloft could not stop this session.')
      expect(backend.copies.rowOf(COPY).inBackground).toEqual({ status: 'waiting' })
      claudeStops(`echo "$*" >> '${stopsAsked}'; rm '${registryFile()}'`)
      expect(await backend.stopInBackground(COPY)).toBeNull()
      expect(backend.copies.rowOf(COPY).inBackground).toBeUndefined()
      expect(fs.readFileSync(stopsAsked, 'utf8')).toBe(`stop ${JOB}\n`)
      expect(await backend.stopInBackground(COPY)).toBe(
        'This session no longer runs in the background.'
      )
      expect(fs.readFileSync(stopsAsked, 'utf8')).toBe(`stop ${JOB}\n`)
      expect(koloft().backend.copies.rowOf(COPY)).toEqual({ parentId: WINDOW })

      fs.writeFileSync(
        path.join(world.userData, 'background-copies.json'),
        JSON.stringify({ [COPY]: WINDOW, [WINDOW]: 'outer-session' })
      )
      const again = koloft().backend
      again.archive(WINDOW)
      expect(again.copies.rowOf(COPY)).toEqual({ parentId: 'outer-session' })
    })

    it.runIf(machine).each([
      { has: 'no claude of the person’s', oneOfTheirs: false },
      { has: 'an old one of the person’s that does not know the job', oneOfTheirs: true }
    ])(
      'is ended by Stop with the newest copy Koloft put there, on a machine with $has',
      async ({ oneOfTheirs }) => {
        const { backend, look } = koloft()
        await look()
        const stopsIt = path.join(program, 'claude')
        const put = (folder: string, does: (file: string) => void): void => {
          fs.mkdirSync(path.join(world.home, folder), { recursive: true })
          does(path.join(world.home, folder, 'claude'))
        }
        const doesNotKnowIt = (file: string): void =>
          fs.writeFileSync(file, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
        put('.koloft/claude-cli/9.5.10', (file) => fs.renameSync(stopsIt, file))
        put('.koloft/claude-cli/9.5.9', doesNotKnowIt)
        if (oneOfTheirs) doesNotKnowIt(stopsIt)
        expect(await backend.stopInBackground(COPY)).toBeNull()
        expect(fs.readFileSync(stopsAsked, 'utf8')).toBe(`stop ${JOB}\n`)
      }
    )

    it.runIf(machine).each([
      {
        when: 'Koloft has heard nothing from that machine yet, as right after it starts',
        heard: false,
        lists: true
      },
      {
        when: 'the last look at that machine failed and it will not list its sessions now, but Koloft knows of the copy',
        heard: true,
        lists: false
      }
    ])('is joined and never started a second time when $when', async ({ heard, lists }) => {
      const { backend, opened } = koloft({ connected: false, lists })
      if (heard) backend.copies.heardFromMachine(MACHINE, report().split('\n'))
      expect(!!backend.copies.running(COPY)).toBe(heard)
      expect(await opened()).toMatch(ATTACHES)
    })
  }
)

// CC§3
describe.each([
  { where: 'on this Mac', machine: false },
  { where: 'on another machine', machine: true }
])('a Claude Code conversation opened again $where', ({ machine }) => {
  const READS_CLAUDES_OWN_FILES = /\.claude\b[\s\S]*\bprojects\b/
  const PAST_THE_FIRST_READ_FROM_THE_END = 'x'.repeat(200 * 1024)
  const claudeFolder = (): string => path.join(machine ? world.home : homeOfThisMac, '.claude')
  const transcriptIn = (projects: string, sessionId: string): string => {
    const folder = path.join(projects, machine ? encodeCwd(MACHINE_FOLDER) : '-work')
    fs.mkdirSync(folder, { recursive: true })
    return path.join(folder, `${sessionId}.jsonl`)
  }
  const write = (file: string, records: object[]): void =>
    fs.writeFileSync(file, records.map((r) => `${JSON.stringify(r)}\n`).join(''))
  const conversation = (records: object[]): string => {
    const sessionId = randomUUID()
    write(transcriptIn(path.join(claudeFolder(), 'projects'), sessionId), records)
    if (machine)
      write(transcriptIn(mirrorProjectsRoot(world.userData, MACHINE), sessionId), [
        reply('claude-fable-5-1')
      ])
    return sessionId
  }
  const claudesFilesReadThere = (): MachineSetup['run'] => {
    const overSsh = recordingSsh()
    const inItsShell = shellOnThisMacAsTheMachine(
      () => world.home,
      () => loginShell
    )
    return (cmd, opts) => {
      const script = Buffer.from(cmd.slice(cmd.lastIndexOf(' ') + 1), 'base64').toString('utf8')
      return (READS_CLAUDES_OWN_FILES.test(script) ? inItsShell : overSsh.run)(cmd, opts)
    }
  }
  const lineThatStarted = (started: TabStarted[], tab = TAB): string =>
    machine ? theLineThatStartsClaudeIn(tab) : started.at(-1)!.typedLine!
  const withClaudesSettings = async (
    settings: object,
    during: () => Promise<void>
  ): Promise<void> => {
    fs.mkdirSync(claudeFolder(), { recursive: true })
    const file = path.join(claudeFolder(), 'settings.json')
    fs.writeFileSync(file, JSON.stringify(settings, null, 2))
    try {
      await during()
    } finally {
      fs.rmSync(file)
    }
  }
  const modelNamedFor = async (
    sessionId: string,
    asked: { model?: string } = {},
    setup: Pick<ClaudeSetup, 'program' | 'keptPickOf'> = {}
  ): Promise<string> => {
    const { started, pty } = recordingPty(TAB)
    const cwd = machine ? ON_THE_MACHINE : world.repo
    const backend = claudeBackendIn(world, pty, {
      machine: { run: claudesFilesReadThere() },
      ...setup
    })
    expect(await backend.resume({ sessionId, cwd, ...asked })).toMatchObject({ ok: true })
    const line = lineThatStarted(started)
    expect(line).toMatch(new RegExp(`--resume'? '?${sessionId}`))
    return /--model'? '?([\w.-]+)/.exec(line)?.[1] ?? 'no model'
  }

  it.each([
    {
      ran: 'last answered by an old Opus, after an earlier part on Sonnet and before a helper’s reply, a made-up one and a long tool result',
      records: [
        reply('claude-sonnet-5-6'),
        reply('claude-opus-5-5'),
        ...Array.from({ length: 5 }, () => reply('claude-haiku-5-5', { isSidechain: true })),
        reply('<synthetic>'),
        prompt(PAST_THE_FIRST_READ_FROM_THE_END)
      ],
      named: 'opus'
    },
    {
      ran: 'the owner moved from Opus to Sonnet',
      records: [reply('claude-opus-5-6'), prompt('go on'), reply('claude-sonnet-5')],
      named: 'sonnet'
    },
    {
      ran: 'on a Haiku whose name ends in its date',
      records: [reply('claude-haiku-4-5-20251001')],
      named: 'haiku'
    },
    {
      ran: 'on a model of a custom endpoint, of no family Koloft knows',
      records: [reply('claude-opus-5-5'), reply('gw-model-x')],
      named: 'no model'
    },
    { ran: 'that has no reply yet', records: [prompt('hello')], named: 'no model' },
    {
      ran: 'on Opus whose last turn was a long skill that names Haiku and starts a helper',
      records: [
        prompt('hello'),
        modelTold('claude-opus-5-6'),
        reply('claude-opus-5-6'),
        ...skillTurnThatCallsATool(
          { skillsModel: 'claude-haiku-5-5', helpersTask: 'Read the log.' },
          PAST_THE_FIRST_READ_FROM_THE_END
        )
      ],
      named: 'opus'
    },
    {
      ran: 'on Opus that was compacted in the middle of a last turn whose skill names Haiku',
      records: [
        prompt('hello'),
        reply('claude-opus-5-6'),
        ...skillTurnThatCallsATool({ skillsModel: 'claude-haiku-5-5' }),
        prompt('This session is being continued from a previous conversation.', {
          isCompactSummary: true,
          turnOrigin: 'scheduled'
        }),
        reply('claude-haiku-5-5')
      ],
      named: 'opus'
    },
    {
      ran: 'on Opus whose very first message was a skill that names Haiku',
      records: skillTurnThatCallsATool({
        skillsModel: 'claude-haiku-5-5',
        sessionsModelToldFirst: 'claude-opus-5-6'
      }),
      named: 'opus'
    },
    {
      ran: 'moved from Opus to Sonnet just before a last turn whose skill names Haiku',
      records: [
        prompt('hello'),
        reply('claude-opus-5-6'),
        ...skillTurnThatCallsATool({
          skillsModel: 'claude-haiku-5-5',
          sessionsModelToldFirst: 'claude-sonnet-5-6'
        })
      ],
      named: 'sonnet'
    },
    {
      ran: 'moved from Opus to Sonnet, which answered, after a turn whose skill names Haiku',
      records: [
        prompt('hello'),
        reply('claude-opus-5-6'),
        ...skillTurnThatCallsATool({ skillsModel: 'claude-haiku-5-5' }),
        prompt('go on'),
        modelTold('claude-sonnet-5-6'),
        reply('claude-sonnet-5-6')
      ],
      named: 'sonnet'
    },
    {
      ran: 'on Opus whose skill turn, naming Haiku, was followed by a message from another session that Sonnet answered',
      records: [
        prompt('hello'),
        reply('claude-opus-5-6'),
        ...skillTurnThatCallsATool({ skillsModel: 'claude-haiku-5-5' }),
        turnOpenedBy('peer'),
        modelTold('claude-sonnet-5-6'),
        reply('claude-sonnet-5-6')
      ],
      named: 'sonnet'
    },
    {
      ran: 'moved from Sonnet to Opus, which in its last turn ran by itself a skill that names Haiku',
      records: [
        prompt('hello'),
        reply('claude-sonnet-5-6'),
        prompt('go on'),
        modelTold('claude-opus-5-6'),
        reply('claude-opus-5-6'),
        toolAnswered('Launching skill: hk'),
        prompt('Do what the skill says.', { isMeta: true }),
        skillPermissions('claude-haiku-5-5'),
        reply('claude-opus-5-6')
      ],
      named: 'opus'
    },
    {
      ran: 'on Fable whose refused turn, a skill that names no model, was finished by Opus 4.8',
      records: [
        ...skillTyped({ sessionsModelToldFirst: 'claude-fable-5-2' }),
        reply('claude-opus-4-8')
      ],
      named: 'opus'
    }
  ])('one $ran names $named', async ({ records, named }) => {
    expect(await modelNamedFor(conversation(records))).toBe(named)
  })

  const theCopyRunsIt = (): ClaudeProgram => {
    const binary = path.join(world.home, 'the copy')
    fs.writeFileSync(binary, 'models: "claude-opus-5-5","claude-sonnet-5-6"\n')
    return {
      forATabIn: async () => ({ koloftsCopy: { binary } })
    } as unknown as ClaudeProgram
  }

  // CC§44
  it.runIf(!machine).each([
    { ran: 'an Opus the copy knows', model: 'claude-opus-5-5', named: 'opus' },
    { ran: 'an Opus newer than the copy', model: 'claude-opus-7', named: 'claude-opus-7' },
    {
      ran: 'a model newer than the copy, of a family Koloft does not know either',
      model: 'claude-saga-1',
      named: 'claude-saga-1'
    },
    {
      ran: 'a gateway’s claude-sonnet-4-5-thinking',
      model: 'claude-sonnet-4-5-thinking',
      named: 'no model'
    },
    {
      ran: 'a gateway’s claude-sonnet-5-proxy',
      model: 'claude-sonnet-5-proxy',
      named: 'no model'
    }
  ])(
    'one last answered by $ran names $named when Koloft’s own copy of Claude Code runs it',
    async ({ model, named }) => {
      const sessionId = conversation([reply(model)])
      expect(await modelNamedFor(sessionId, {}, { program: theCopyRunsIt() })).toBe(named)
    }
  )

  // CC§44
  it.runIf(!machine).each([
    { pick: 'opus', named: 'claude-opus-7' },
    { pick: 'sonnet', named: 'sonnet' },
    { pick: 'claude-opus-5-5', named: 'opus' }
  ])(
    'one last answered by an Opus newer than Koloft’s own copy, with $pick picked in it, names $named when the copy runs it',
    async ({ pick, named }) => {
      const sessionId = conversation([reply('claude-opus-7')])
      const setup = { program: theCopyRunsIt(), keptPickOf: () => ({ model: pick }) }
      expect(await modelNamedFor(sessionId, {}, setup)).toBe(named)
    }
  )

  it('keeps the model its caller names', async () => {
    expect(await modelNamedFor(conversation([reply('claude-opus-5-5')]), { model: 'haiku' })).toBe(
      'haiku'
    )
  })

  it.each([
    { inSettings: 'opusplan', named: 'no model' },
    { inSettings: 'claude-opus-5-5', named: 'no model' },
    { inSettings: 'opus', named: 'opus' }
  ])(
    'one that ran on Opus, while Claude Code’s own settings there say $inSettings, names $named',
    async ({ inSettings, named }) => {
      const sessionId = conversation([reply('claude-opus-5-5')])
      await withClaudesSettings({ model: inSettings }, async () =>
        expect(await modelNamedFor(sessionId)).toBe(named)
      )
    }
  )

  it('still starts, naming no model, when its file cannot be read', async () => {
    const sessionId = randomUUID()
    fs.mkdirSync(transcriptIn(path.join(claudeFolder(), 'projects'), sessionId))
    expect(await modelNamedFor(sessionId)).toBe('no model')
  })

  describe('with what Koloft remembers of it', () => {
    let remembered: string
    beforeEach(() => (remembered = path.join(world.home, 'session-own-picks.json')))

    const lastLineSoFar = (): { type: string; customTitle: string } => ({
      type: 'custom-title',
      customTitle: `the last line written so far (${randomUUID()})`
    })
    const printed = (words: string): object =>
      prompt(`<local-command-stdout>${words}</local-command-stdout>`)
    const EFFORT_MEDIUM = printed(
      'Set effort level to medium (saved as your default for new sessions): Balanced'
    )
    const EFFORT_HIGH = printed(
      'Set effort level to high (saved as your default for new sessions): Comprehensive'
    )
    const EFFORT_MAX = printed('Set effort level to max (this session only): Maximum capability')
    const EFFORT_AUTO = printed('Effort level set to auto')
    const MODEL_SONNET = printed(
      'Set model to `Sonnet 5.6` and saved as your default for new sessions'
    )
    const HAIKU_AT_MEDIUM = printed(
      'Set model to `Haiku 5.5` for this session only with `medium` effort'
    )
    const OPUS_PLAN = printed(
      'Set model to `Opus in plan mode, else Sonnet` and saved as your default for new sessions'
    )
    const OPUS_ANSWERED = [prompt('hello'), reply('claude-opus-5-6')]

    const BETWEEN_TWO_THINGS_A_PERSON_DOES_S = 60
    const FROM_A_COMMAND_TO_ITS_STATUS_LINE_S = 0.35
    const LONG_ENOUGH_AGO_FOR_ALL_OF_IT_S = 3600
    let clockS: number
    const EARLY_IN_A_SECOND = 0.1
    beforeEach(
      () =>
        (clockS =
          Math.floor(Date.now() / 1000) - LONG_ENOUGH_AGO_FOR_ALL_OF_IT_S + EARLY_IN_A_SECOND)
    )

    interface StatusLineRun {
      shows: string
      model: string
      afterS: number
    }
    const statusLineShows = (shows: string, more: Partial<StatusLineRun> = {}): StatusLineRun => ({
      shows,
      model: 'claude-opus-5-6',
      afterS: BETWEEN_TWO_THINGS_A_PERSON_DOES_S,
      ...more
    })
    const afterACommandShows = (shows: string): StatusLineRun =>
      statusLineShows(shows, { afterS: FROM_A_COMMAND_TO_ITS_STATUS_LINE_S })
    const readLate = (record: object, typedAgoS: number): object => ({ ...record, typedAgoS })
    const isStatusLineRun = (moment: object): moment is StatusLineRun => 'shows' in moment
    const recordNow = (moment: object): object => {
      const { typedAgoS, ...record } = moment as { typedAgoS?: number }
      if (typedAgoS === undefined) clockS += BETWEEN_TWO_THINGS_A_PERSON_DOES_S
      return { timestamp: new Date((clockS - (typedAgoS ?? 0)) * 1000).toISOString(), ...record }
    }

    const commandOf = (settings: { statusLine?: unknown }): string =>
      (settings.statusLine as { command: string }).command
    const statusLineCommands = new Map<string, string>()
    const settingsOnThisMac = (tabId: string): string => {
      const paths = {
        hookScript: path.join(world.home, 'hook.sh'),
        settingsDir: world.userData,
        regDir: world.regDir,
        userData: world.userData
      }
      const file = writeTabHookSettings(paths, tabId, statusLineSetting(setupStatusline()))
      statusLineCommands.set(tabId, commandOf(JSON.parse(fs.readFileSync(file, 'utf8'))))
      return file
    }
    const settingsOnTheMachine = (
      tabId: string,
      machineDir: string,
      allowKoloft: boolean
    ): Record<string, unknown> => {
      const installed = (file: string, text: string): void => {
        const full = path.join(world.home, '.koloft', file)
        fs.mkdirSync(path.dirname(full), { recursive: true })
        fs.writeFileSync(full, text, { mode: 0o755 })
      }
      installed(`${MACHINE_PACKAGE}/statusline/run.sh`, remoteWrapperScript())
      installed(`${MACHINE_PACKAGE}/statusline/ccstatusline.js`, 'process.exit(0)\n')
      installed('node/bin/node', `#!/bin/sh\nexec '${process.execPath}' "$@"\n`)
      const settings = machineHookSettings(tabId, machineDir, true, allowKoloft)
      statusLineCommands.set(tabId, commandOf(settings))
      return settings
    }

    const hookFolderClaudeWritesIn = (): string =>
      machine ? path.join(world.home, '.koloft', 'hook-sessions') : world.regDir
    const logLineAfterAllThatWasShown = (tabId: string, sessionId: string): void => {
      const name = `${tabId}.status.jsonl`
      const log = path.join(hookFolderClaudeWritesIn(), name)
      const line = { tabId, event: 'prompt', sessionId, tmux: machine ? `k-${sessionId}` : '' }
      fs.appendFileSync(log, `${JSON.stringify(line)}\n`)
      if (!machine) return
      const mirror = mirrorHookDir(world.userData, MACHINE)
      fs.mkdirSync(mirror, { recursive: true })
      fs.copyFileSync(log, path.join(mirror, name))
    }
    const claudeRunsItsStatusLine = (
      tabId: string,
      sessionId: string,
      run: StatusLineRun
    ): void => {
      clockS += run.afterS
      const bin = path.join(world.home, 'bin')
      fs.mkdirSync(bin, { recursive: true })
      fs.mkdirSync(hookFolderClaudeWritesIn(), { recursive: true })
      const fake = (name: string, body: string): void =>
        fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
      fake('date', `[ "$1" = +%s ] && exec echo ${Math.floor(clockS)}; exec /bin/date "$@"`)
      fake('tmux', `echo 'k-${sessionId}'`)
      const drawn = spawnSync('/bin/sh', ['-c', statusLineCommands.get(tabId)!], {
        input: `${JSON.stringify({
          session_id: sessionId,
          cwd: world.repo,
          model: { id: run.model, display_name: run.model },
          effort: { level: run.shows }
        })}\n`,
        env: {
          HOME: world.home,
          PATH: `${bin}:/usr/bin:/bin`,
          ...(machine && {
            KOLOFT_TMUX_FOLLOW: '1',
            TMUX: '/tmp/tmux-0/koloft,1,0',
            TMUX_PANE: '%0'
          })
        }
      })
      expect(drawn.status, `the status line run wrote: ${drawn.stderr}`).toBe(0)
    }

    const projectsTheTrackerReads = (): string =>
      machine ? mirrorProjectsRoot(world.userData, MACHINE) : path.join(claudeFolder(), 'projects')
    const written = (sessionId: string, records: object[]): void => {
      const lines = records.map((r) => `${JSON.stringify(r)}\n`).join('')
      const places = new Set([path.join(claudeFolder(), 'projects'), projectsTheTrackerReads()])
      for (const projects of places) fs.appendFileSync(transcriptIn(projects, sessionId), lines)
    }

    type Conversation = { sessionId: string; source: string; records: object[] }
    const koloftStarted = (
      stillRunning: ReadonlySet<string> = new Set(),
      tab = TAB
    ): {
      open: (launch: Partial<CreateTabOptions>, conversations?: Conversation[]) => Promise<string[]>
      hasReadUpTo: (last: { customTitle: string }) => Promise<void>
      hasHeardTheLog: () => Promise<void>
      tabEnds: () => void
      quit: () => Promise<void>
    } => {
      const tracker = trackerWiredAsTheAppWiresIt()
      const picks = new SessionOwnPicks(remembered)
      tracker.on('update', (all) =>
        picks.note(all.map((s) => ({ ...s, backendId: 'claude' as const })))
      )
      const { started, pty } = recordingPty(tab)
      const cwd = machine ? ON_THE_MACHINE : world.repo
      let quitted = false
      let promptsHeard = 0
      const livePty = {
        ...(pty as object),
        get: (id: string) =>
          id === tab && started.length && !quitted ? { alive: true } : undefined
      }
      const backend = claudeBackendIn(world, livePty, {
        machine: {
          run: claudesFilesReadThere(),
          alive: () => stillRunning,
          hookSettings: settingsOnTheMachine
        },
        realTracker: tracker,
        keptPickOf: (sessionId) => picks.of('claude', sessionId),
        ...(!machine && { hookSettings: settingsOnThisMac }),
        remoteTargets: () => (machine ? [{ host: MACHINE, paths: [] }] : []),
        events: (_tabId, event) => void (event.type === 'prompt' && promptsHeard++)
      })
      if (machine) backend.watchRemoteHookMirrors()
      else backend.watchLocalHooks(world.regDir)
      const hearsOfAPrompt = (heardBefore: number): Promise<void> =>
        vi.waitFor(() => expect(promptsHeard).toBeGreaterThan(heardBefore), { timeout: 5000 })
      const everythingNoted = async (): Promise<void> => {
        tracker.updateSoon()
        await new Promise((r) => tracker.once('update', r))
      }
      const hasReadUpTo = ({ customTitle }: { customTitle: string }): Promise<void> =>
        vi.waitFor(() => expect(tracker.list()[0].title).toBe(customTitle), { timeout: 5000 })
      return {
        open: async (launch, conversations = []) => {
          const anEarlierSessionHadThisTab = tracker.list().length > 0
          const made = await backend.create({ kind: 'claude', cwd, tabId: tab, ...launch })
          expect(made).toMatchObject({ ok: true })
          if (anEarlierSessionHadThisTab) await everythingNoted()
          if (!machine) tracker.track(tab, cwd)
          for (const { sessionId, source, records } of conversations) {
            const transcript = transcriptIn(projectsTheTrackerReads(), sessionId)
            tracker.bindSession(tab, transcript, sessionId, world.repo, '', source)
            const readUpTo = async (told: object[]): Promise<void> => {
              const last = lastLineSoFar()
              written(sessionId, [...told, last])
              await hasReadUpTo(last)
            }
            const toldNotReadYet: object[] = []
            for (const moment of records) {
              if (!isStatusLineRun(moment)) {
                toldNotReadYet.push(recordNow(moment))
                continue
              }
              if (toldNotReadYet.length) await readUpTo(toldNotReadYet.splice(0))
              claudeRunsItsStatusLine(tab, sessionId, moment)
              const heardBefore = promptsHeard
              logLineAfterAllThatWasShown(tab, sessionId)
              await hearsOfAPrompt(heardBefore)
            }
            await readUpTo(toldNotReadYet)
          }
          return [...lineThatStarted(started, tab).matchAll(/--(model|effort)'? '?([\w.-]+)/g)].map(
            ([, flag, value]) => `${flag} ${value}`
          )
        },
        hasReadUpTo,
        hasHeardTheLog: () => hearsOfAPrompt(0),
        tabEnds: () => tracker.setAlive(tab, false),
        quit: async () => {
          await everythingNoted()
          tracker.untrack(tab)
          quitted = true
          picks.flushSync()
          await BackgroundFile.whenAllWritten()
        }
      }
    }

    const oneRunOfKoloft = async (
      launch: Partial<CreateTabOptions>,
      conversations: Conversation[] = [],
      stillRunning?: ReadonlySet<string>
    ): Promise<string[]> => {
      const koloft = koloftStarted(stillRunning)
      const named = await koloft.open(launch, conversations)
      await koloft.quit()
      return named
    }

    const openedAgainAfter = async (
      launch: Partial<CreateTabOptions>,
      records: object[]
    ): Promise<string[]> => {
      const sessionId = randomUUID()
      await oneRunOfKoloft(launch, [{ sessionId, source: 'startup', records }])
      return oneRunOfKoloft({ resumeSessionId: sessionId })
    }

    it.each<{
      was: string
      launch?: Partial<CreateTabOptions>
      records: object[]
      named: string[]
    }>([
      {
        was: 'opened at high names high',
        launch: { effort: 'high' },
        records: OPUS_ANSWERED,
        named: ['model opus', 'effort high']
      },
      {
        was: 'opened at low and set to high with /effort names high, with no message sent since',
        launch: { effort: 'low' },
        records: [...OPUS_ANSWERED, EFFORT_HIGH],
        named: ['model opus', 'effort high']
      },
      {
        was: 'set to high and then to max for that session alone names max',
        records: [EFFORT_HIGH, ...OPUS_ANSWERED, EFFORT_MAX],
        named: ['model opus', 'effort max']
      },
      {
        was: 'opened at high and set to auto names no level',
        launch: { effort: 'high' },
        records: [...OPUS_ANSWERED, EFFORT_AUTO],
        named: ['model opus']
      },
      {
        was: 'opened with nothing named and never changed names no level, though its status line shows the default',
        records: [statusLineShows('medium'), ...OPUS_ANSWERED, statusLineShows('medium')],
        named: ['model opus']
      },
      {
        was: 'opened with nothing named and moved to high with the keys names high, with nothing said since',
        records: [...OPUS_ANSWERED, statusLineShows('medium'), statusLineShows('high')],
        named: ['model opus', 'effort high']
      },
      {
        was: 'opened at high and moved with the keys up to xhigh and down to low names low',
        launch: { effort: 'high' },
        records: [
          ...OPUS_ANSWERED,
          ...['high', 'xhigh', 'low'].map((level) => statusLineShows(level))
        ],
        named: ['model opus', 'effort low']
      },
      {
        was: 'set to high with /effort and then moved to xhigh with the keys names xhigh',
        records: [
          ...OPUS_ANSWERED,
          statusLineShows('medium'),
          EFFORT_HIGH,
          afterACommandShows('high'),
          statusLineShows('xhigh')
        ],
        named: ['model opus', 'effort xhigh']
      },
      {
        was: 'set to medium with /effort and then moved to high with the keys names high, though Koloft reads the /effort only after both',
        records: [
          ...OPUS_ANSWERED,
          statusLineShows('low'),
          afterACommandShows('medium'),
          statusLineShows('high'),
          readLate(EFFORT_MEDIUM, BETWEEN_TWO_THINGS_A_PERSON_DOES_S)
        ],
        named: ['model opus', 'effort high']
      },
      {
        was: 'moved to high with the keys and then set to auto names no level, though its status line then shows the default',
        records: [
          ...OPUS_ANSWERED,
          statusLineShows('medium'),
          statusLineShows('high'),
          EFFORT_AUTO,
          afterACommandShows('medium')
        ],
        named: ['model opus']
      },
      {
        was: 'opened at high and set to auto names no level, though Koloft reads of that only after its status line showed the default',
        launch: { effort: 'high' },
        records: [
          ...OPUS_ANSWERED,
          statusLineShows('high'),
          afterACommandShows('medium'),
          readLate(EFFORT_AUTO, FROM_A_COMMAND_TO_ITS_STATUS_LINE_S)
        ],
        named: ['model opus']
      },
      {
        was: 'set to auto and later moved to low with the keys names low',
        launch: { effort: 'high' },
        records: [
          ...OPUS_ANSWERED,
          statusLineShows('high'),
          EFFORT_AUTO,
          afterACommandShows('medium'),
          statusLineShows('low')
        ],
        named: ['model opus', 'effort low']
      },
      {
        was: 'set to auto and moved to high with the keys a second and a half later names high',
        launch: { effort: 'high' },
        records: [
          ...OPUS_ANSWERED,
          statusLineShows('high'),
          EFFORT_AUTO,
          afterACommandShows('medium'),
          statusLineShows('high', { afterS: 1.5 - FROM_A_COMMAND_TO_ITS_STATUS_LINE_S })
        ],
        named: ['model opus', 'effort high']
      },
      {
        was: 'set to auto and moved to high with the keys a second and a half later names high, though Koloft reads of the auto only after both',
        launch: { effort: 'high' },
        records: [
          ...OPUS_ANSWERED,
          statusLineShows('high'),
          afterACommandShows('medium'),
          statusLineShows('high', { afterS: 1.5 - FROM_A_COMMAND_TO_ITS_STATUS_LINE_S }),
          readLate(EFFORT_AUTO, 1.5)
        ],
        named: ['model opus', 'effort high']
      },
      {
        was: 'moved with /model to Sonnet, whose default level is another one, names Sonnet and no level',
        records: [
          ...OPUS_ANSWERED,
          statusLineShows('medium'),
          MODEL_SONNET,
          statusLineShows('high', { model: 'claude-sonnet-5-6', afterS: 0.1 })
        ],
        named: ['model sonnet']
      },
      {
        was: 'opened at medium whose last turn ran a skill that raised the level for itself names medium',
        launch: { effort: 'medium' },
        records: [
          ...OPUS_ANSWERED,
          statusLineShows('medium'),
          prompt('/deep-review'),
          { ...reply('claude-opus-5-6'), effort: 'xhigh', perTurnEffort: 'xhigh' },
          statusLineShows('medium')
        ],
        named: ['model opus', 'effort medium']
      },
      {
        was: 'moved in the /model picker to Haiku at medium names both, with no reply from Haiku yet',
        launch: { effort: 'high' },
        records: [...OPUS_ANSWERED, HAIKU_AT_MEDIUM],
        named: ['model haiku', 'effort medium']
      },
      {
        was: 'moved with /model to Haiku before its first message names Haiku',
        records: [HAIKU_AT_MEDIUM],
        named: ['model haiku', 'effort medium']
      },
      {
        was: 'moved with /model to Sonnet in the middle of a turn Opus then finished names Sonnet',
        records: [...OPUS_ANSWERED, MODEL_SONNET, reply('claude-opus-5-6')],
        named: ['model sonnet']
      },
      {
        was: 'moved with /model to Sonnet, which answered, and then answered by Opus names Opus',
        records: [MODEL_SONNET, reply('claude-sonnet-5-6'), ...OPUS_ANSWERED],
        named: ['model opus']
      },
      {
        was: 'moved with /model to Sonnet and then to Opus in plan mode, before any reply, names the model of its last reply',
        records: [...OPUS_ANSWERED, MODEL_SONNET, OPUS_PLAN],
        named: ['model opus']
      },
      {
        was: 'moved with /model to Sonnet after a turn whose skill names Haiku, with no reply since, names Sonnet',
        records: [
          ...OPUS_ANSWERED,
          ...skillTurnThatCallsATool({ skillsModel: 'claude-haiku-5-5' }),
          MODEL_SONNET
        ],
        named: ['model sonnet']
      },
      {
        was: 'opened with Haiku named and closed before its first reply names Haiku',
        launch: { model: 'haiku' },
        records: [prompt('hello')],
        named: ['model haiku']
      }
    ])('one $was', async ({ launch = {}, records, named }) => {
      expect(await openedAgainAfter(launch, records)).toEqual(named)
    })

    it('one opened at high names high each time it is opened again, and after a /clear in its tab the new conversation does too', async () => {
      const [first, cleared] = [randomUUID(), randomUUID()]
      const answered = { records: OPUS_ANSWERED }
      await oneRunOfKoloft({ effort: 'high' }, [
        { sessionId: first, source: 'startup', ...answered }
      ])
      const named = ['model opus', 'effort high']
      expect(
        await oneRunOfKoloft({ resumeSessionId: first }, [
          { sessionId: first, source: 'resume', ...answered },
          { sessionId: cleared, source: 'clear', ...answered }
        ])
      ).toEqual(named)
      expect(await oneRunOfKoloft({ resumeSessionId: cleared })).toEqual(named)
    })

    it.each(['opusplan', 'claude-opus-5-5'])(
      'one moved with /model to Sonnet names no model while Claude Code’s own settings there say %s',
      (inSettings) =>
        withClaudesSettings({ model: inSettings }, async () => {
          expect(await openedAgainAfter({}, [...OPUS_ANSWERED, MODEL_SONNET])).toEqual([])
        })
    )

    it('one moved with /model to Haiku names Haiku even when its file cannot be read', async () => {
      const resumeSessionId = randomUUID()
      const records = [...OPUS_ANSWERED, HAIKU_AT_MEDIUM]
      await oneRunOfKoloft({}, [{ sessionId: resumeSessionId, source: 'startup', records }])
      const file = transcriptIn(path.join(claudeFolder(), 'projects'), resumeSessionId)
      fs.rmSync(file)
      fs.mkdirSync(file)
      expect(await oneRunOfKoloft({ resumeSessionId })).toEqual(['model haiku', 'effort medium'])
    })

    it('one Koloft has no record of names no level, though its transcript has a /effort', async () => {
      const sessionId = randomUUID()
      written(sessionId, [EFFORT_HIGH, ...OPUS_ANSWERED])
      expect(await oneRunOfKoloft({ resumeSessionId: sessionId })).toEqual(['model opus'])
    })

    it('one moved with /model to Sonnet and then opened with Haiku named names Haiku the next time, with no reply from it yet', async () => {
      const resumeSessionId = randomUUID()
      await oneRunOfKoloft({}, [
        {
          sessionId: resumeSessionId,
          source: 'startup',
          records: [...OPUS_ANSWERED, MODEL_SONNET]
        }
      ])
      expect(
        await oneRunOfKoloft({ resumeSessionId, model: 'haiku' }, [
          { sessionId: resumeSessionId, source: 'resume', records: [] }
        ])
      ).toEqual(['model haiku'])
      expect(await oneRunOfKoloft({ resumeSessionId })).toEqual(['model haiku'])
    })

    it.each([
      { set: 'after its tab was bound names max', msFromNow: 60_000, level: 'max' },
      {
        set: 'before its tab was bound names the level it was opened with',
        msFromNow: -60_000,
        level: 'low'
      }
    ])(
      'one whose /effort max is read together with its old history, but was typed $set',
      async ({ msFromNow, level }) => {
        const resumeSessionId = randomUUID()
        const timestamp = new Date(Date.now() + msFromNow).toISOString()
        written(resumeSessionId, [...OPUS_ANSWERED, { ...EFFORT_MAX, timestamp }])
        await oneRunOfKoloft({ resumeSessionId, effort: 'low' }, [
          { sessionId: resumeSessionId, source: 'resume', records: [] }
        ])
        expect(await oneRunOfKoloft({ resumeSessionId })).toEqual(['model opus', `effort ${level}`])
      }
    )

    it('one opened at high still names high after its tab ended and another session was started in that tab', async () => {
      const [earlier, later] = [randomUUID(), randomUUID()]
      const koloft = koloftStarted()
      await koloft.open({ effort: 'high' }, [
        { sessionId: earlier, source: 'startup', records: OPUS_ANSWERED }
      ])
      koloft.tabEnds()
      await koloft.open({}, [{ sessionId: later, source: 'startup', records: OPUS_ANSWERED }])
      await koloft.quit()
      expect(await oneRunOfKoloft({ resumeSessionId: earlier })).toEqual([
        'model opus',
        'effort high'
      ])
    })

    it('one opened with /resume in a tab whose level was moved to high with the keys names high, not the level its own history was set to by another tab after that key press', async () => {
      const [movedWithTheKeys, openedWithResume] = [randomUUID(), randomUUID()]
      const setByAnotherTab = { timestamp: new Date(Date.now() - 60_000).toISOString() }
      written(openedWithResume, [...OPUS_ANSWERED, { ...EFFORT_MEDIUM, ...setByAnotherTab }])
      await oneRunOfKoloft({}, [
        {
          sessionId: movedWithTheKeys,
          source: 'startup',
          records: [...OPUS_ANSWERED, statusLineShows('low'), statusLineShows('high')]
        },
        { sessionId: openedWithResume, source: 'resume', records: [] }
      ])
      expect(await oneRunOfKoloft({ resumeSessionId: openedWithResume })).toEqual([
        'model opus',
        'effort high'
      ])
    })

    it.runIf(!machine)(
      'one started in a tab an earlier one was moved with the keys in names no level, when only its status line shows another one',
      async () => {
        const [earlier, later] = [randomUUID(), randomUUID()]
        await oneRunOfKoloft({}, [
          {
            sessionId: earlier,
            source: 'startup',
            records: [...OPUS_ANSWERED, statusLineShows('medium'), statusLineShows('high')]
          }
        ])
        await oneRunOfKoloft({}, [
          {
            sessionId: later,
            source: 'startup',
            records: [...OPUS_ANSWERED, statusLineShows('medium')]
          }
        ])
        expect(await oneRunOfKoloft({ resumeSessionId: later })).toEqual(['model opus'])
      }
    )

    describe.runIf(machine).each([
      { readFirst: 'what was said in it', logFirst: false },
      { readFirst: 'the levels its status line reported', logFirst: true }
    ])('that ran on there while Koloft was closed, $readFirst read first,', ({ logFirst }) => {
      const TAB_THAT_TOOK_IT_BACK = 'pty-t2'
      afterEach(() => markAttached(TAB_THAT_TOOK_IT_BACK, false))

      const takenBack = async (resumeSessionId: string): Promise<void> => {
        const last = lastLineSoFar()
        written(resumeSessionId, [last])
        const transcript = transcriptIn(projectsTheTrackerReads(), resumeSessionId)
        const whole = fs.readFileSync(transcript, 'utf8')
        const noWholeLineYet = whole.slice(0, 1)
        fs.writeFileSync(transcript, noWholeLineYet)
        fs.rmSync(mirrorHookDir(world.userData, MACHINE), { recursive: true, force: true })
        const koloft = koloftStarted(new Set([resumeSessionId]), TAB_THAT_TOOK_IT_BACK)
        await koloft.open({ resumeSessionId })
        const readsWhatWasSaid = (): Promise<void> => {
          fs.appendFileSync(transcript, whole.slice(noWholeLineYet.length))
          return koloft.hasReadUpTo(last)
        }
        const readsTheLog = (): Promise<void> => {
          logLineAfterAllThatWasShown(TAB, resumeSessionId)
          return koloft.hasHeardTheLog()
        }
        if (logFirst) await readsTheLog()
        await readsWhatWasSaid()
        if (!logFirst) await readsTheLog()
        await koloft.quit()
      }

      it.each<{
        was: string
        beforeTheQuit: object[]
        whileClosed: object[]
        named: string[]
      }>([
        {
          was: 'and was moved to high with the keys then names high',
          beforeTheQuit: [statusLineShows('medium')],
          whileClosed: [statusLineShows('high')],
          named: ['model opus', 'effort high']
        },
        {
          was: 'and was set to auto before that names no level, though its status line showed the default right after',
          beforeTheQuit: [
            statusLineShows('medium'),
            statusLineShows('high'),
            EFFORT_AUTO,
            afterACommandShows('medium')
          ],
          whileClosed: [],
          named: ['model opus']
        },
        {
          was: 'and was moved to high with the keys and then set to auto names no level',
          beforeTheQuit: [statusLineShows('medium')],
          whileClosed: [statusLineShows('high'), EFFORT_AUTO, afterACommandShows('medium')],
          named: ['model opus']
        },
        {
          was: 'and was moved to high with the keys and then in the /model picker to Haiku at medium before that names Haiku and medium',
          beforeTheQuit: [
            statusLineShows('medium'),
            statusLineShows('high'),
            HAIKU_AT_MEDIUM,
            { ...afterACommandShows('medium'), model: 'claude-haiku-5-5' }
          ],
          whileClosed: [],
          named: ['model haiku', 'effort medium']
        }
      ])('$was', async ({ beforeTheQuit, whileClosed, named }) => {
        const resumeSessionId = randomUUID()
        await oneRunOfKoloft({}, [
          {
            sessionId: resumeSessionId,
            source: 'startup',
            records: [...OPUS_ANSWERED, ...beforeTheQuit]
          }
        ])
        for (const moment of whileClosed)
          if (isStatusLineRun(moment)) claudeRunsItsStatusLine(TAB, resumeSessionId, moment)
          else written(resumeSessionId, [recordNow(moment)])
        await takenBack(resumeSessionId)
        expect(await oneRunOfKoloft({ resumeSessionId })).toEqual(named)
      })
    })

    it.runIf(machine)(
      'one still running there, attached to again with another model and level named, keeps the ones it runs on for the next time it is opened',
      async () => {
        const resumeSessionId = randomUUID()
        await oneRunOfKoloft({}, [
          {
            sessionId: resumeSessionId,
            source: 'startup',
            records: [...OPUS_ANSWERED, HAIKU_AT_MEDIUM]
          }
        ])
        await oneRunOfKoloft(
          { resumeSessionId, model: 'sonnet', effort: 'low' },
          [],
          new Set([resumeSessionId])
        )
        expect(await oneRunOfKoloft({ resumeSessionId })).toEqual(['model haiku', 'effort medium'])
      }
    )
  })
})

// CC§17
describe.each([
  { where: 'on this Mac', remote: false },
  { where: 'over SSH', remote: true }
])(
  'a Claude Code helper $where started on a task whose command may begin no turn',
  ({ remote }) => {
    const HANDOVER = 'Koloft started you because the session "planner" asked it to.'
    const SESSION = 'd2d2d2d2-0000-4000-8000-000000000001'
    const TASK = '/nosuch do X\n\nthen "Y"'
    const A_TURN_MAY_SHOW_FOR_MS = 10_000
    const WELL_BEFORE_THAT_MS = 8_000
    const A_FIRST_PROMPT_HOLDS_MESSAGES_FOR_MS = 30_000
    const WAITS_FOR_AN_HOUR_MS = 3_600_000
    const LONG_PROMPT = 'Fix the side bar. '.repeat(1000)
    const HELD = { commands: true, messages: true }
    const LET_IN = { commands: false, messages: false }

    const warning = (content: string): object => ({
      type: 'system',
      subtype: 'informational',
      level: 'warning',
      content
    })
    const REFUSED = [warning('Unknown command: /nosuch'), warning('Args from unknown skill: do X')]
    const ranLocally = (content: string): object => ({
      type: 'system',
      subtype: 'local_command',
      content
    })

    beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
    afterEach(() => vi.useRealTimers())

    const helperStartedWith = async (
      launch: Partial<CreateTabOptions>,
      { socketShowsAfterMs = 0 } = {}
    ): Promise<{
      writes: (...records: object[]) => Promise<void>
      beginsATurn: () => Promise<void>
      itsSessionStarts: () => Promise<void>
      anotherSessionSends: (text: string, withinMs?: number) => Promise<unknown>
      holdsWhatWouldReachItsBox: () => Promise<{ commands: boolean; messages: boolean }>
      sent: string[]
    }> => {
      const sent: string[] = []
      const waitingUntilReady = new Set<() => void>()
      const whenReady = (_tabId: string, ready: () => boolean, ms: number): Promise<boolean> =>
        new Promise((resolve) => {
          waitingUntilReady.add(() => ready() && resolve(true))
          setTimeout(() => resolve(ready()), ms)
        })
      let promptsHeard = 0
      let startsHeard = 0
      const tracker = trackerWiredAsTheAppWiresIt()
      const { pty } = recordingPty(TAB)
      const socketShows = socketShowsAfterMs
        ? new Promise((shown) => setTimeout(shown, socketShowsAfterMs))
        : Promise.resolve()
      const socketOf = async (sessionId: string): Promise<string> => {
        await socketShows
        return `socket of ${sessionId}`
      }
      const backend = claudeBackendIn(
        world,
        {
          ...(pty as object),
          get: (id: string) => (id === TAB ? { alive: true } : undefined),
          whenReady,
          wakeReady: () => {
            for (const lookAgain of waitingUntilReady) lookAgain()
          }
        },
        {
          machine: { run: recordingSsh().run },
          realTracker: tracker,
          remoteTargets: () => (remote ? [{ host: MACHINE, paths: [] }] : []),
          events: (_tabId, event) => {
            if (event.type === 'prompt') promptsHeard++
            if (event.type === 'bound') startsHeard++
          },
          messages: {
            writeLineInTurn: async (receiver, line) => {
              expect(receiver).toBe(`${remote ? `${MACHINE}:` : ''}socket of ${SESSION}`)
              sent.push(line)
            },
            remoteControlDir: world.controlDir,
            sessionOfTab: (tabId) => tracker.infoOf(tabId),
            liveClaudeRegistryOn: async () => '',
            whenMessagingSocket: socketOf,
            whenMessagingSocketOnMachine: socketOf,
            noteKoloftSent: async () => {},
            handedOverAgain: () => {},
            mayNotHaveArrived: () => {}
          }
        }
      )
      tracker.on('command-ran-locally-or-unknown', ({ tabId }) =>
        backend.sendItsTaskAgainUnlessATurnBegan(tabId)
      )
      if (remote) backend.watchRemoteHookMirrors()
      else backend.watchLocalHooks(world.regDir)
      const cwd = remote ? ON_THE_MACHINE : world.repo
      const made = await backend.create({ kind: 'claude', cwd, tabId: TAB, ...launch })
      expect(made).toMatchObject({ ok: true })
      if (!remote) tracker.track(TAB, cwd)
      const projects = remote
        ? path.join(mirrorProjectsRoot(world.userData, MACHINE), encodeCwd(MACHINE_FOLDER))
        : path.join(world.home, 'projects')
      fs.mkdirSync(projects, { recursive: true })
      const transcript = path.join(projects, `${SESSION}.jsonl`)
      let written = 0
      const writes = async (...records: object[]): Promise<void> => {
        const customTitle = `everything up to ${++written}`
        const timestamp = new Date().toISOString()
        fs.appendFileSync(
          transcript,
          [...records, { type: 'custom-title', customTitle }]
            .map((r) => `${JSON.stringify({ timestamp, ...r })}\n`)
            .join('')
        )
        const boundOnceItsFirstRecordsAreInTheTranscript = written === 1
        if (boundOnceItsFirstRecordsAreInTheTranscript)
          tracker.bindSession(TAB, transcript, SESSION, world.repo, '', 'startup')
        await vi.waitFor(() => expect(tracker.list()[0].title).toBe(customTitle), { timeout: 5000 })
      }
      const reports = (file: string, report: object): void => {
        const hooks = remote ? mirrorHookDir(world.userData, MACHINE) : world.regDir
        fs.mkdirSync(hooks, { recursive: true })
        const line = JSON.stringify({ tabId: TAB, sessionId: SESSION, tmux: '', ...report })
        fs.appendFileSync(path.join(hooks, file), `${line}\n`)
      }
      return {
        sent,
        writes,
        itsSessionStarts: async () => {
          const start = { event: 'start', source: 'startup', cwd: world.repo, transcript }
          reports(`${TAB}.status.jsonl`, start)
          reports(`${TAB}.json`, start)
          await vi.waitFor(() => expect(startsHeard).toBeGreaterThan(0), { timeout: 5000 })
        },
        holdsWhatWouldReachItsBox: async () => ({
          commands: !backend.queueDrained(TAB),
          messages: await backend.mightNotTakeAMessageNow(TAB, async () => true)
        }),
        anotherSessionSends: (text, withinMs = A_TURN_MAY_SHOW_FOR_MS) =>
          backend.send(TAB, {
            text,
            senderPermission: 'prompting',
            koloftWroteTheOpening: false,
            sentBy: 'lead',
            until: Date.now() + withinMs
          }),
        beginsATurn: async () => {
          reports(`${TAB}.status.jsonl`, { event: 'prompt' })
          await vi.waitFor(() => expect(promptsHeard).toBe(1), { timeout: 5000 })
        }
      }
    }
    const helperGiven = (task: string): ReturnType<typeof helperStartedWith> =>
      helperStartedWith(ClaudeBackend.prototype.handOverLaunch(HANDOVER, task))
    const asASessionMessage = (task: string): string =>
      crossSessionLine('prompting', task, `first-task-${TAB}`)

    it.each([
      { began: 'a command it does not know', task: TASK, left: REFUSED },
      {
        began: 'one it does not know and guesses another for',
        task: '/foo is broken, fix it',
        left: [warning('Unknown command: /foo. Did you mean /loop?')]
      },
      {
        began: 'one that only ran locally and printed nothing',
        task: '/built-in-of-a-later-build tidy the notes',
        left: [ranLocally('<local-command-stdout></local-command-stdout>')]
      },
      {
        began: 'a skill only the model may start',
        task: '/house-rules check the sidebar',
        left: [
          prompt(
            '<local-command-stdout>This skill can only be invoked by Claude</local-command-stdout>'
          )
        ]
      },
      {
        began: 'one that only ran locally and failed',
        task: '/built-in-of-a-later-build fails, find out why',
        left: [ranLocally('<local-command-stderr>Error: it failed</local-command-stderr>')]
      }
    ])(
      'is sent its whole task again, word for word and once, as a session message, 10 s after $began left its record and no turn began, and not again for a later one',
      async ({ task, left }) => {
        const helper = await helperGiven(task)
        await helper.writes(...left)
        await vi.advanceTimersByTimeAsync(WELL_BEFORE_THAT_MS)
        expect(helper.sent).toEqual([])
        await vi.advanceTimersByTimeAsync(A_TURN_MAY_SHOW_FOR_MS)
        expect(helper.sent).toEqual([asASessionMessage(task)])
        await helper.writes(...left)
        await vi.advanceTimersByTimeAsync(A_TURN_MAY_SHOW_FOR_MS)
        expect(helper.sent).toHaveLength(1)
      }
    )

    it.each([
      { order: 'before its record', recordFirst: false },
      { order: 'up to 10 s after its record', recordFirst: true }
    ])(
      'is not sent its task again when the turn its command began reaches Koloft $order, nor when a command typed there later begins none',
      async ({ recordFirst }) => {
        const record = ranLocally('<local-command-stdout>Enabled plan mode</local-command-stdout>')
        const helper = await helperGiven('/plan fix the side bar')
        if (recordFirst) {
          await helper.writes(record)
          await vi.advanceTimersByTimeAsync(WELL_BEFORE_THAT_MS)
          await helper.beginsATurn()
        } else {
          await helper.beginsATurn()
          await helper.writes(record)
        }
        await vi.advanceTimersByTimeAsync(A_TURN_MAY_SHOW_FOR_MS)
        await helper.writes(...REFUSED)
        await vi.advanceTimersByTimeAsync(A_TURN_MAY_SHOW_FOR_MS)
        expect(helper.sent).toEqual([])
      }
    )

    // ADR-0071
    it.each([
      { until: 'its first prompt begins a turn', begins: true },
      { until: 'the time its sender gave is over, if that comes first', begins: false }
    ])(
      `a message another session sends right after its start ${remote ? 'waits until $until' : 'goes in at once and does not wait until $until'}`,
      async ({ begins }) => {
        const helper = await helperStartedWith({ firstPrompt: 'Fix the side bar' })
        await helper.writes()
        const sending = helper.anotherSessionSends('and the changelog')
        await vi.advanceTimersByTimeAsync(WELL_BEFORE_THAT_MS)
        expect(helper.sent).toHaveLength(remote ? 0 : 1)
        if (begins) await helper.beginsATurn()
        else await vi.advanceTimersByTimeAsync(A_TURN_MAY_SHOW_FOR_MS - WELL_BEFORE_THAT_MS)
        await sending
        expect(helper.sent).toEqual([expect.stringContaining('and the changelog')])
        if (!begins) return
        await helper.anotherSessionSends('and the tests')
        expect(helper.sent).toHaveLength(2)
      }
    )

    // ADR-0071
    it.each<{
      ends: string
      firstPrompt?: string
      end: (helper: Awaited<ReturnType<typeof helperStartedWith>>) => Promise<unknown>
    }>([
      { ends: 'begins a turn', end: (helper) => helper.beginsATurn() },
      {
        ends: 'turns out to be a command it does not know',
        end: (helper) => helper.writes(...REFUSED)
      },
      {
        ends: 'has begun no turn in the 30 s after its session started, and 2 ms more for each character',
        firstPrompt: LONG_PROMPT,
        end: async (helper) => {
          await helper.itsSessionStarts()
          const holdsForMs = A_FIRST_PROMPT_HOLDS_MESSAGES_FOR_MS + 2 * LONG_PROMPT.length
          await vi.advanceTimersByTimeAsync(holdsForMs - 1000)
          expect(await helper.holdsWhatWouldReachItsBox()).toEqual(remote ? HELD : LET_IN)
          await vi.advanceTimersByTimeAsync(1000)
        }
      }
    ])(
      remote
        ? 'has Koloft type no command into its box and tell a sender its message may wait, however long a question holds its start, and lets that message in the moment its first prompt $ends'
        : 'never has a command of Koloft’s or a message held back, before or after its first prompt $ends',
      async ({ end, firstPrompt = TASK }) => {
        const helper = await helperStartedWith({ firstPrompt })
        await helper.writes()
        const sending = helper.anotherSessionSends('and the changelog', WAITS_FOR_AN_HOUR_MS)
        await vi.advanceTimersByTimeAsync(2 * A_FIRST_PROMPT_HOLDS_MESSAGES_FOR_MS)
        expect(await helper.holdsWhatWouldReachItsBox()).toEqual(remote ? HELD : LET_IN)
        expect(helper.sent).toHaveLength(remote ? 0 : 1)
        await end(helper)
        expect(await helper.holdsWhatWouldReachItsBox()).toEqual(LET_IN)
        await sending
        expect(helper.sent).toEqual([expect.stringContaining('and the changelog')])
      }
    )

    // ADR-0071
    it.runIf(remote)(
      'a message another session sends while a question holds its start for longer than 30 s still waits, once it takes messages, until its first prompt begins a turn',
      async () => {
        const socketShowsAfterMs = A_FIRST_PROMPT_HOLDS_MESSAGES_FOR_MS + 10_000
        const helper = await helperStartedWith(
          { firstPrompt: 'Fix the side bar' },
          { socketShowsAfterMs }
        )
        await helper.writes()
        const sending = helper.anotherSessionSends('and the changelog', 2 * socketShowsAfterMs)
        await vi.advanceTimersByTimeAsync(socketShowsAfterMs + WELL_BEFORE_THAT_MS)
        expect(helper.sent).toEqual([])
        await helper.beginsATurn()
        await sending
        expect(helper.sent).toEqual([expect.stringContaining('and the changelog')])
      }
    )

    it.each([
      { started: 'a helper whose task starts with no command', launch: 'Run /nosuch do X' },
      { started: 'a session nobody handed over to', launch: { firstPrompt: TASK } }
    ])('$started is sent nothing when a command there begins no turn', async ({ launch }) => {
      const helper =
        typeof launch === 'string' ? await helperGiven(launch) : await helperStartedWith(launch)
      await helper.writes(...REFUSED)
      await vi.advanceTimersByTimeAsync(A_TURN_MAY_SHOW_FOR_MS)
      expect(helper.sent).toEqual([])
    })
  }
)
