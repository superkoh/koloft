import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-backend-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import {
  ClaudeBackend,
  rebuildWorktree,
  type ClaudeBackendDeps
} from '../../../../src/agents/claude/main/backend'
import { GIT_CALL_TIMEOUT_MS, localHost } from '../../../../src/main/host/localHost'
import { GithubRepos } from '../../../../src/main/githubRepos'
import {
  gitOnPath,
  gitWhoseNextWorktreeAddIsStoppedMidCheckout,
  realGit,
  restorePath,
  seedRepo
} from '../../helpers/gitShim'
import {
  machineIn,
  makeWorld,
  shellOnThisMacAsTheMachine,
  type World
} from '../../helpers/agentTabs'
import type { Host } from '../../../../src/main/host/host'
import type { SshHost } from '../../../../src/main/host/sshHost'
import { mirrorHookDir } from '../../../../src/main/remote/paths'
import { saidFile, seedOwnerWords } from '../../../../src/main/hookFiles'
import { START_IN_STATUS_LOG } from '../../../../src/agents/claude/main/claudeHooks'
import { SessionBackends, type LeftTheMachine } from '../../../../src/core/agent/sessionBackends'
import { lifecycle } from '../../helpers/sessionBackendStub'
import { A_SESSION_LEAVES_THE_MACHINE_WITHIN_MS } from '../../../../src/core/agent/leavesTheMachine'
import { markAttached } from '../../../../src/main/tabIds'
function fakeTracker(): ClaudeBackendDeps['tracker'] {
  const tracked = new Map<string, { sessionId: string }>()
  return {
    track: (tabId: string) => void tracked.set(tabId, { sessionId: '' }),
    infoOf: (tabId: string) => tracked.get(tabId),
    bindSession: (tabId: string, _transcript: string, sessionId: string) => {
      const t = tracked.get(tabId)
      if (t) t.sessionId = sessionId
    },
    remoteOf: () => undefined,
    list: () => []
  } as unknown as ClaudeBackendDeps['tracker']
}

const NOTES_LONG_SETTLED_BEFORE_THE_WATCH_MS = 1500
const tabId = 'pty-x-1'
const sessionId = '3c4ac765-c402-4d6d-88ac-dca81e2a35f1'

function backendWithDirs(): {
  backend: ClaudeBackend
  events: unknown[]
  agentExits(): void
  writeHookStart(): void
  writeTurn(): void
  writePrompt(): void
  writeShimRegistration(): void
  watch(): void
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-backend-dirs-'))
  const shimRegDir = path.join(root, 'sessions')
  const hookRegDir = path.join(root, 'hook-sessions')
  fs.mkdirSync(shimRegDir)
  fs.mkdirSync(hookRegDir)
  const events: unknown[] = []
  const pty = { alive: true }
  const backend = new ClaudeBackend({
    pty: { get: () => pty, pidOf: () => 4242, clearResumeIntent: () => {} },
    tracker: fakeTracker(),
    store: () => null,
    events: (id: string, event: unknown) => events.push([id, event])
  } as unknown as ClaudeBackendDeps)
  const statusLog = path.join(hookRegDir, `${tabId}.status.jsonl`)
  const logLine = (report: object): void =>
    fs.appendFileSync(statusLog, `${JSON.stringify({ tabId, sessionId, ...report })}\n`)
  return {
    backend,
    events,
    agentExits: () => {
      pty.alive = false
      backend.onPtyExit(tabId, true)
    },
    writeHookStart: () => {
      const note = { event: 'start', source: 'startup', cwd: root, [START_IN_STATUS_LOG]: true }
      fs.writeFileSync(
        path.join(hookRegDir, `${tabId}.json`),
        JSON.stringify({ tabId, sessionId, ...note })
      )
      logLine(note)
    },
    writeTurn: () => {
      logLine({ event: 'prompt' })
      logLine({ event: 'stop' })
    },
    writePrompt: () => logLine({ event: 'prompt' }),
    writeShimRegistration: () =>
      fs.writeFileSync(
        path.join(shimRegDir, `${sessionId}.json`),
        JSON.stringify({ tabId, regId: sessionId, sessionId, cwd: root, pid: 4242 })
      ),
    watch: () => {
      backend.watchShimRegistrations(shimRegDir)
      backend.watchLocalHooks(hookRegDir)
    }
  }
}

const MACHINE_TABS = {
  'pty-a': { host: 'devbox', tmuxName: 'k-sa' },
  'pty-b': { host: 'devbox', tmuxName: 'k-sb' },
  'pty-c': { host: 'otherbox', tmuxName: 'k-sc' }
} as Record<string, { host: string; tmuxName: string }>

function machineBackend(attachedToARunningClaude: string[] = []): {
  boundTo: Map<string, string>
  binds: [string, string][]
  events: unknown[]
  appendLog(name: string, lines: unknown[]): void
} {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-backend-machine-'))
  const boundTo = new Map(Object.keys(MACHINE_TABS).map((id) => [id, `sid-of-${id}`]))
  const binds: [string, string][] = []
  const events: unknown[] = []
  for (const id of attachedToARunningClaude) markAttached(id, true)
  const backend = new ClaudeBackend({
    pty: {
      get: (id: string) => (MACHINE_TABS[id] ? { alive: true } : undefined),
      clearResumeIntent: () => {}
    },
    tracker: {
      infoOf: (id: string) => (boundTo.has(id) ? { sessionId: boundTo.get(id) } : undefined),
      bindSession: (id: string, _transcript: string, sid: string) => {
        boundTo.set(id, sid)
        binds.push([id, sid])
      },
      remoteOf: (id: string) => MACHINE_TABS[id],
      setRemoteTmuxName: () => {},
      list: () => Object.keys(MACHINE_TABS).map((tabId) => ({ tabId, alive: true }))
    },
    remoteTargets: () => [{ host: 'devbox', paths: [] }],
    sessionRebound: () => {},
    store: () => ({
      onSessionStart: () => {},
      onSessionBound: () => {},
      dropOwnership: () => {}
    }),
    userData: () => userData,
    events: (id: string, event: unknown) => events.push([id, event])
  } as unknown as ClaudeBackendDeps)
  backend.watchRemoteHookMirrors()
  const mirrorDir = mirrorHookDir(userData, 'devbox')
  return {
    boundTo,
    binds,
    events,
    appendLog: (name, lines) =>
      fs.appendFileSync(
        path.join(mirrorDir, name),
        lines.map((l) => `${JSON.stringify(l)}\n`).join('')
      )
  }
}

describe('ClaudeBackend: the hook mirror of a session on a remote machine', () => {
  afterEach(() => {
    for (const id of Object.keys(MACHINE_TABS)) markAttached(id, false)
  })

  // CC§1
  it("does not bind a tab again to the session it already runs when a mirrored status log is read from its start again, as after a restart, yet still follows that session's /clear", async () => {
    const m = machineBackend(['pty-a'])
    m.appendLog('pty-gone.status.jsonl', [
      {
        tabId: 'pty-gone',
        event: 'start',
        source: 'startup',
        sessionId: 'sid-of-pty-a',
        tmux: 'k-sa'
      },
      { tabId: 'pty-gone', event: 'start', source: 'clear', sessionId: 'sid-new', tmux: 'k-sa' }
    ])
    await vi.waitFor(() => expect(m.boundTo.get('pty-a')).toBe('sid-new'), { timeout: 5000 })
    expect(m.binds).toEqual([['pty-a', 'sid-new']])
  })

  it('takes what another tab id reported under its tmux name only when it attached to the claude still running there; a tab that started claude afresh under that name leaves the dead claude’s question and /clear alone', async () => {
    const m = machineBackend(['pty-a'])
    const askedThenCleared = (tmux: string): unknown[] => [
      { tabId: 'pty-gone', event: 'ask', sessionId: `sid-of-pty-${tmux.slice(-1)}`, tmux },
      { tabId: 'pty-gone', event: 'start', source: 'clear', sessionId: `${tmux}-new`, tmux }
    ]
    m.appendLog('pty-gone.status.jsonl', [...askedThenCleared('k-sb'), ...askedThenCleared('k-sa')])
    await vi.waitFor(() => expect(m.boundTo.get('pty-a')).toBe('k-sa-new'), { timeout: 5000 })
    expect(m.boundTo.get('pty-b')).toBe('sid-of-pty-b')
    expect((m.events as [string, unknown][]).filter(([id]) => id === 'pty-b')).toEqual([])
  })

  it('says a /clear started the tab over, so a room follows it even when its first turn came in the same pull; a resume does not', async () => {
    const m = machineBackend()
    m.appendLog('pty-a.status.jsonl', [
      { tabId: 'pty-a', event: 'start', source: 'clear', sessionId: 'sid-new', tmux: 'k-sa' },
      { tabId: 'pty-a', event: 'start', source: 'resume', sessionId: 'sid-old', tmux: 'k-sa' }
    ])
    await vi.waitFor(() => expect(m.boundTo.get('pty-a')).toBe('sid-old'), { timeout: 5000 })
    expect(m.events).toEqual([
      ['pty-a', { type: 'bound', key: 'sid-new', startedOver: true }],
      ['pty-a', { type: 'bound', key: 'sid-old' }]
    ])
  })
})

// ADR-0031
describe('ClaudeBackend: the owner’s words its hooks quote', () => {
  it('quotes them from the hook folder for a tab on this Mac and from the machine’s mirror for a remote one, and still answers, with no words, for a tab that has none or no tab at all, so nobody looks further', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-backend-quotes-'))
    const regDir = path.join(root, 'hook-sessions')
    fs.mkdirSync(regDir)
    const backend = new ClaudeBackend({
      tracker: { ...fakeTracker(), remoteOf: (id: string) => MACHINE_TABS[id] },
      userData: () => root
    } as unknown as ClaudeBackendDeps)
    backend.watchLocalHooks(regDir)
    const mirrorDir = mirrorHookDir(root, 'devbox')
    fs.mkdirSync(mirrorDir, { recursive: true })
    seedOwnerWords(saidFile(regDir, 'pty-here'), '先把侧栏修好')
    seedOwnerWords(saidFile(mirrorDir, 'pty-a'), '再改一下')

    expect(backend.ownerWordsItQuotes('pty-here')).toEqual({ words: '先把侧栏修好' })
    expect(backend.ownerWordsItQuotes('pty-a')).toEqual({ words: '再改一下' })
    expect(backend.ownerWordsItQuotes('pty-quiet')).toEqual({ words: undefined })
    expect(backend.ownerWordsItQuotes(undefined)).toEqual({ words: undefined })
  })
})

describe('waiting for a Claude Code session to leave its machine before its folder is tidied (#22)', () => {
  function machine(): {
    gone: (host: string, sessionId: string) => Promise<LeftTheMachine>
    sync: { connected: boolean; alive: Set<string>; pokes: string[] }
  } {
    const sync = { connected: true, alive: new Set(['sid-1']), pokes: [] as string[] }
    const backends = new SessionBackends(lifecycle())
    backends.register(
      new ClaudeBackend({
        machines: { connected: () => sync.connected, alive: () => sync.alive }
      } as unknown as ClaudeBackendDeps)
    )
    const reach = {
      poke: (host: string) => void sync.pokes.push(host),
      connected: () => sync.connected
    }
    return {
      gone: (host, sessionId) => backends.waitGoneFromTheMachine(host, sessionId, reach),
      sync
    }
  }

  it('asks the machine at once, and answers "gone" as soon as the session leaves its list', async () => {
    vi.useFakeTimers()
    try {
      const m = machine()
      const answer = m.gone('devbox', 'sid-1')
      expect(m.sync.pokes).toEqual(['devbox'])
      await vi.advanceTimersByTimeAsync(2_000)
      m.sync.alive.delete('sid-1')
      await vi.advanceTimersByTimeAsync(1_000)
      await expect(answer).resolves.toBe('gone')
    } finally {
      vi.useRealTimers()
    }
  })

  it('answers "alive" when the session is still there after ten seconds, and "unreachable" when the machine never answered', async () => {
    vi.useFakeTimers()
    try {
      const alive = machine()
      const stillThere = alive.gone('devbox', 'sid-1')
      const down = machine()
      down.sync.connected = false
      down.sync.alive.clear()
      const neverAnswered = down.gone('devbox', 'sid-1')
      await vi.advanceTimersByTimeAsync(A_SESSION_LEAVES_THE_MACHINE_WITHIN_MS + 1_000)
      await expect(stillThere).resolves.toBe('alive')
      await expect(neverAnswered).resolves.toBe('unreachable')
    } finally {
      vi.useRealTimers()
    }
  })
})

const PAST_A_STATUS_LOG_POLL_MS = 1500

describe('ClaudeBackend: a local tab binds once both of its start notes are on disk', () => {
  it("binds the session when claude's SessionStart is read before the shim's registration of the tab", async () => {
    const t = backendWithDirs()
    t.watch()
    t.writeHookStart()
    await new Promise((r) => setTimeout(r, 300))
    expect(t.events).toEqual([])
    t.writeShimRegistration()
    await vi.waitFor(() => expect(t.events).toEqual([[tabId, { type: 'bound', key: sessionId }]]))
  })

  // CC§1
  it('applies a start written to both files once, and a first turn read before the tab is registered only after it, in the order claude wrote them', async () => {
    const t = backendWithDirs()
    t.watch()
    t.writeHookStart()
    t.writeTurn()
    await new Promise((r) => setTimeout(r, PAST_A_STATUS_LOG_POLL_MS))
    expect(t.events).toEqual([])
    t.writeShimRegistration()
    const inOrder = [
      [tabId, { type: 'bound', key: sessionId }],
      [tabId, { type: 'prompt' }],
      [tabId, { type: 'stop', reported: undefined }]
    ]
    await vi.waitFor(() => expect(t.events).toEqual(inOrder))
    t.writePrompt()
    await vi.waitFor(() => expect(t.events).toEqual([...inOrder, [tabId, { type: 'prompt' }]]))
  })

  it('reports a tab whose claude died without an end report as exited, and takes no turn from status lines read after that, which would turn its exited mark back into a finished turn', async () => {
    const t = backendWithDirs()
    t.watch()
    t.writeShimRegistration()
    t.writeHookStart()
    t.writeTurn()
    await vi.waitFor(() => expect(t.events).toHaveLength(3), { timeout: 5000 })
    t.agentExits()
    const exited = [tabId, { type: 'exited', clean: false, sessionId }]
    expect(t.events.slice(3)).toEqual([exited])
    t.writeHookStart()
    t.writeTurn()
    await new Promise((r) => setTimeout(r, PAST_A_STATUS_LOG_POLL_MS))
    expect(t.events.slice(3)).toEqual([exited])
  })

  // PLATFORM§28
  it('binds the session when the folder watch never reports either note', async () => {
    const t = backendWithDirs()
    t.writeShimRegistration()
    t.writeHookStart()
    await new Promise((r) => setTimeout(r, NOTES_LONG_SETTLED_BEFORE_THE_WATCH_MS))
    t.watch()
    await vi.waitFor(() => expect(t.events).toEqual([[tabId, { type: 'bound', key: sessionId }]]), {
      timeout: 5000
    })
  })
})

describe('ClaudeBackend: resuming a session on a remote machine into a worktree another Claude Code tab there works in', () => {
  const SID = '0d7c1f40-1a5e-4b8e-9a51-6f0d2c3e4b5a'
  const TREE = '/srv/repo/.claude/worktrees/w1'

  function planWith(other: { cwd: string; treeRoot: string; alive: boolean }) {
    const backend: ClaudeBackend = new ClaudeBackend({
      tracker: {
        list: () => [
          {
            tabId: 'other-tab',
            sessionId: 'other-session',
            title: 'Other session at work',
            remote: { host: 'lab' },
            ...other
          }
        ],
        remoteOf: () => undefined
      },
      resumeProbes: { occupantOf: (dir: string) => backend.occupantOf(dir) },
      store: () => ({
        findRow: (id: string) =>
          id === SID
            ? {
                id: SID,
                cwd: TREE,
                worktreeState: {
                  worktreePath: TREE,
                  worktreeName: 'w1',
                  originalCwd: '/srv/repo',
                  worktreeBranch: 'worktree-w1'
                }
              }
            : undefined,
        workspaceOf: () => 'ssh://lab/srv/repo',
        bucketDirOf: () => undefined
      }),
      hosts: {
        of: () => ({
          dirExists: async () => true,
          keyed: (p: string) => `ssh://lab${p}`
        }),
        machineOf: () => ({ name: 'lab', sh: async () => ({ code: 0, stdout: Buffer.from('') }) })
      },
      machines: { connected: () => true, alive: () => new Set() }
    } as unknown as ClaudeBackendDeps)
    return backend.resumePlan(SID)
  }

  it('asks where to resume while that tab works in the worktree, also after it moved into a subfolder of it, and not once its tab has exited', async () => {
    await expect(planWith({ cwd: TREE, treeRoot: TREE, alive: true })).resolves.toMatchObject({
      action: 'dialog',
      occupiedBy: 'Other session at work'
    })
    await expect(
      planWith({ cwd: `${TREE}/src`, treeRoot: TREE, alive: true })
    ).resolves.toMatchObject({ action: 'dialog', occupiedBy: 'Other session at work' })
    await expect(
      planWith({ cwd: `${TREE}/src`, treeRoot: TREE, alive: false })
    ).resolves.toMatchObject({ action: 'direct' })
  })
})

// CC§11
describe('ClaudeBackend: resuming a remote session that a claude Koloft did not start still runs on the machine', () => {
  const SID = '5a2e9c10-3b4d-4f6e-8a7b-1c2d3e4f5a6b'
  const startedOutsideKoloft = `${JSON.stringify({ sessionId: SID, procStart: '157478034' })}\u0000157478034\u0000`

  function planWith(machine: { connected: boolean; koloftsTmuxLives: boolean }) {
    const asked = vi.fn(async () => ({ code: 0, stdout: Buffer.from(startedOutsideKoloft) }))
    const backend = new ClaudeBackend({
      tracker: { list: () => [], remoteOf: () => undefined },
      store: () => ({
        findRow: (id: string) => (id === SID ? { id: SID, cwd: '/srv/repo' } : undefined),
        workspaceOf: () => 'ssh://lab/srv/repo'
      }),
      hosts: {
        of: () => ({ keyed: (p: string) => `ssh://lab${p}` }),
        machineOf: () => ({ name: 'lab', sh: asked })
      },
      machines: {
        connected: () => machine.connected,
        alive: () => new Set(machine.koloftsTmuxLives ? [SID] : [])
      }
    } as unknown as ClaudeBackendDeps)
    return { plan: backend.resumePlan(SID), asked }
  }

  it('is refused as still running, as on this Mac', async () => {
    await expect(planWith({ connected: true, koloftsTmuxLives: false }).plan).resolves.toEqual({
      action: 'unavailable',
      reason: 'running'
    })
  })

  it('resumes into Koloft’s own tmux for it when that still runs there, without asking the machine', async () => {
    const { plan, asked } = planWith({ connected: true, koloftsTmuxLives: true })
    await expect(plan).resolves.toMatchObject({ action: 'direct' })
    expect(asked).not.toHaveBeenCalled()
  })

  it('does not wait on a machine Koloft is not connected to, whose resume fails on its own', async () => {
    const { plan, asked } = planWith({ connected: false, koloftsTmuxLives: false })
    await expect(plan).resolves.toMatchObject({ action: 'direct' })
    expect(asked).not.toHaveBeenCalled()
  })
})

describe('ClaudeBackend: Force Close of a session still running on a machine with no tab', () => {
  const SID = '7b1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f'

  function backendWhoseMachineEnds(problem: string | undefined | Error) {
    const end = vi.fn(async (_name: string, _tabId?: string) => {
      if (problem instanceof Error) throw problem
      return problem
    })
    const error = vi.fn()
    const backend = new ClaudeBackend({
      store: () => ({ findRow: () => undefined }),
      hosts: { machine: () => ({ name: 'devbox', tmux: { end } }) },
      machines: { pokeNow: () => {} },
      error
    } as unknown as ClaudeBackendDeps)
    return { backend, end, error }
  }

  it('when the machine will not stop it, shows the owner why, naming the machine and the problem, and answers that the owner was told', async () => {
    const { backend, end, error } = backendWhoseMachineEnds('ssh exited with 255')

    const told = await backend.endOnTheMachine('devbox', SID)

    expect(told).toBe(true)
    expect(end.mock.calls[0][0]).toBe(`k-${SID}`)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('on devbox: ssh exited with 255'))
  })

  it('when it stops there, shows the owner nothing and answers that nobody was told anything', async () => {
    const { backend, end, error } = backendWhoseMachineEnds(undefined)

    const told = await backend.endOnTheMachine('devbox', SID)

    expect(told).toBe(false)
    expect(end.mock.calls[0][0]).toBe(`k-${SID}`)
    expect(error).not.toHaveBeenCalled()
  })

  it('when reaching the machine fails, shows the owner that failure and answers that the owner was told', async () => {
    const { backend, error } = backendWhoseMachineEnds(
      new Error('ssh: connect to host devbox: Connection refused')
    )

    const told = await backend.endOnTheMachine('devbox', SID)

    expect(told).toBe(true)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Connection refused'))
  })
})

describe('ClaudeBackend: the resume check before a restart', () => {
  it('takes a transcript the session list already found without listing every project folder, and asks the tracker once that file is gone', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-backend-listed-'))
    const listed = path.join(dir, `${sessionId}.jsonl`)
    fs.writeFileSync(listed, '{}\n')
    const swept: string[] = []
    const backend = new ClaudeBackend({
      tracker: {
        transcriptExists: (key: string) => {
          swept.push(key)
          return true
        }
      },
      store: () => ({
        transcriptFileOf: (key: string) => (key === sessionId ? listed : undefined)
      })
    } as unknown as ClaudeBackendDeps)
    const listedFolders = vi.spyOn(fs, 'readdirSync')

    expect(backend.transcriptExists(sessionId)).toBe(true)
    expect(swept).toEqual([])
    expect(listedFolders).not.toHaveBeenCalled()

    fs.rmSync(listed)
    expect(backend.transcriptExists(sessionId)).toBe(true)
    expect(swept).toEqual([sessionId])
    listedFolders.mockRestore()
  })
})

const CHECKOUT_OF_A_BIG_REPO_MS = GIT_CALL_TIMEOUT_MS + 500

describe('ClaudeBackend: rebuilding a missing worktree on resume', () => {
  it(
    'rebuilds the worktree of a repository whose checkout takes longer than a quick git call is given',
    async () => {
      const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-rebuild-')))
      const root = path.join(tmp, 'repo')
      seedRepo(root)
      gitOnPath(
        tmp,
        `#!/bin/sh\ncase " $* " in *" worktree add "*) "${realGit()}" "$@" || exit $?; exec sleep ${CHECKOUT_OF_A_BIG_REPO_MS / 1000} ;; esac\nexec "${realGit()}" "$@"\n`
      )
      const worktreePath = path.join(root, '.claude', 'worktrees', 'wt')
      try {
        const rebuilt = await rebuildWorktree(
          { worktreePath, branch: 'worktree-wt', baseRef: 'main' },
          localHost(new GithubRepos({}), {} as never),
          undefined
        )
        expect(rebuilt).toBe(true)
        expect(fs.existsSync(worktreePath)).toBe(true)
      } finally {
        restorePath()
        fs.rmSync(tmp, { recursive: true, force: true })
      }
    },
    CHECKOUT_OF_A_BIG_REPO_MS * 3
  )
})

const REMOTE_MACHINE = 'devbox'

describe.each([
  {
    where: 'on this Mac',
    reach: (): { host: Host; machine: SshHost | undefined } => ({
      host: localHost(new GithubRepos({}), {} as never),
      machine: undefined
    })
  },
  {
    where: 'on another machine over ssh',
    reach: (world: World): { host: Host; machine: SshHost | undefined } => {
      const loginShell = path.join(world.home, 'login-shell')
      fs.writeFileSync(
        loginShell,
        `#!/bin/sh\nPATH="${path.join(world.home, 'bin')}:$PATH"\nexport PATH\nexec /bin/sh "$@"\n`,
        { mode: 0o755 }
      )
      const machine = machineIn(world, REMOTE_MACHINE, {
        run: shellOnThisMacAsTheMachine(
          () => world.home,
          () => loginShell
        )
      })
      return { host: machine, machine }
    }
  }
])('ClaudeBackend: a rebuild of a missing worktree that fails, $where', ({ reach }) => {
  let world: World
  let worktreePath: string
  const rebuild = (): Promise<boolean> => {
    const { host, machine } = reach(world)
    return rebuildWorktree({ worktreePath, branch: 'worktree-wt', baseRef: 'main' }, host, machine)
  }

  beforeEach(() => {
    world = makeWorld()
    seedRepo(world.repo)
    worktreePath = path.join(world.repo, '.claude', 'worktrees', 'wt')
  })

  afterEach(async () => {
    restorePath()
    await world.gone()
  })

  it('leaves no folder behind when git worktree add was stopped before its checkout ended, so the next rebuild makes the worktree', async () => {
    const stopped = gitWhoseNextWorktreeAddIsStoppedMidCheckout(world.home, worktreePath)

    expect(await rebuild()).toBe(false)
    expect(fs.existsSync(stopped)).toBe(true)
    expect(fs.existsSync(worktreePath)).toBe(false)

    expect(await rebuild()).toBe(true)
    expect(fs.existsSync(path.join(worktreePath, '.git'))).toBe(true)
    expect(fs.readFileSync(path.join(worktreePath, 'tracked.txt'), 'utf8')).toBe('tracked\n')
  })

  it('leaves a folder git found already at the path, made by someone else and with no .git in it, alone with what is in it', async () => {
    const theirs = path.join(worktreePath, 'someone-elses.txt')
    fs.mkdirSync(worktreePath, { recursive: true })
    fs.writeFileSync(theirs, 'not made by Koloft\n')

    expect(await rebuild()).toBe(false)
    expect(fs.readFileSync(theirs, 'utf8')).toBe('not made by Koloft\n')
  })

  it('leaves a folder that has a .git in it, and the files in it, alone', async () => {
    execFileSync('git', [
      '-C',
      world.repo,
      'worktree',
      'add',
      '-q',
      '-b',
      'worktree-wt',
      worktreePath
    ])
    const unsaved = path.join(worktreePath, 'unsaved.txt')
    fs.writeFileSync(unsaved, 'work nobody committed\n')

    expect(await rebuild()).toBe(false)
    expect(fs.existsSync(path.join(worktreePath, '.git'))).toBe(true)
    expect(fs.readFileSync(unsaved, 'utf8')).toBe('work nobody committed\n')
  })
})
