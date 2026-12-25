import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-shared-worktree-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import { BackgroundFile } from '../../src/main/backgroundFile'
import { SessionStore, sessionKeyOn } from '../../src/agents/kit/main/sessionStore'
import { SESSION_BACKENDS } from '@shared/sessionBackend'
import {
  SessionWorktrees,
  type WorktreesOfEveryAgent
} from '../../src/agents/kit/main/sessionWorktrees'
import { isAHalfMadeWorktree } from '../../src/main/sessionWorktrees'
import { worktreeRecordsOfEveryAgent } from '../../src/core/agent/worktreeRecords'
import { TreeRemovals } from '../../src/main/treeRemovals'
import { localGitOut, localHost } from '../../src/main/host/localHost'
import { GithubRepos } from '../../src/main/githubRepos'
import { removeTree } from '../../src/plugins/sessions/main/sessionClose'
import { preparedKeyOf, removingTheWorktree } from '../../src/main/worktreesBeingPrepared'
import { dirExistsSync, gitProbes, rebuildRefused } from '../../src/main/resumePlan'
import { ClaudeBackend, type ClaudeBackendDeps } from '../../src/agents/claude/main/backend'
import { LIVE_CLAUDES_WITH_THEIR_START_ON_A_MACHINE_SH } from '../../src/agents/claude/main/claudeSessionRegistry'
import { barePath, formatRemoteKey } from '../../src/shared/remoteKey'
import { UNREACHABLE_NOTICE, type BackendId } from '../../src/shared/types'
import {
  anotherMachineWhoseLinkBreaks,
  EVERY_STRETCH_TAKES_UP_TO_MS,
  MACHINE,
  machineHost,
  machineIo,
  machineThatAnswers
} from './helpers/anotherMachine'
import {
  gitOnPath,
  gitThatDoesNotSpeakEnglish,
  realGit,
  recordArgv,
  restorePath
} from './helpers/gitShim'
import {
  commitIncludeRules,
  filesIn,
  gitIn,
  gitStoppedDuringARefill,
  HALF_MADE_SHAPES,
  KILLS_BEFORE_IT_COULD_TIDY_UP,
  leaveHalfMade,
  NO_GIT_FILE_BUT_STILL_LISTED,
  STOPS_OF_A_REFILL,
  type HalfMadeShape,
  type HalfMadeWorktree
} from './helpers/halfMadeWorktree'

const storeKey = sessionKeyOn(SESSION_BACKENDS[0], 'Test')

const SID = '5b0c7a52-3f1e-4d2a-9c8b-7e6f5d4c3b2a'
const OTHER = 'other-agent' as unknown as BackendId
const LONG_ENOUGH_TO_TAKE_A_FOLDER_MS = 1000
const ROUNDS = 4

const SIDES = [
  {
    where: 'on this Mac',
    io: undefined,
    at: (p: string) => p,
    workspaceOf: (repo: string) => repo,
    host: () => localHost(new GithubRepos({}), {} as never),
    machine: undefined
  },
  {
    where: 'on another machine over ssh',
    io: () => machineIo,
    at: (p: string) => formatRemoteKey(MACHINE, p),
    workspaceOf: (repo: string) => formatRemoteKey(MACHINE, repo),
    host: () => machineHost,
    machine: machineThatAnswers
  }
]

type Side = (typeof SIDES)[number]

function onAMachineWhoseLinkBreaks() {
  const { io, host, machine, ...link } = anotherMachineWhoseLinkBreaks()
  const side: Side = { ...SIDES[1], io: () => io, host: () => host, machine }
  return { side, ...link }
}

let directory: string
let repo: string

function git(...args: string[]): string {
  return execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-shared-worktree-'))
  repo = path.join(directory, 'repo')
  fs.mkdirSync(repo)
  git('init', '--initial-branch=main')
  git('config', 'user.name', 'Worktree test')
  git('config', 'user.email', 'test@example.invalid')
  fs.writeFileSync(path.join(repo, 'file.txt'), 'initial\n')
  git('add', 'file.txt')
  git('commit', '-m', 'Initial')
})

afterEach(async () => {
  vi.restoreAllMocks()
  await BackgroundFile.whenAllWritten()
  fs.rmSync(directory, { recursive: true, force: true })
})

function sharedFolder(
  side: Side,
  unboundIn?: string,
  anotherAgentIn: (dir: string) => string | null = () => null,
  recordedBase?: string
) {
  const store = new SessionStore(
    path.join(directory, `other-sessions-${Math.random()}.json`),
    storeKey
  )
  const preparing = new Map<string, Promise<unknown>>()
  let theirs: SessionWorktrees
  const records = worktreeRecordsOfEveryAgent(() => [
    { id: OTHER, worktreeRecords: theirs.records }
  ])
  const everyAgent: WorktreesOfEveryAgent = { recorded: (dir) => records.recorded(dir), preparing }
  theirs = new SessionWorktrees(store, everyAgent, side.io)
  const claudeRepo = side.io ? fs.realpathSync(repo) : repo
  const tree = path.join(claudeRepo, '.claude', 'worktrees', 'foo')
  const launched: {
    cwd: string
    folderThere: boolean
    treeHeld: string[]
    treeOccupant: string | null
    worktree?: string
  }[] = []
  let startsFail = false
  const tabs = ClaudeBackend.prototype as unknown as {
    createTab(spec: { cwd: string; worktree?: string }): Promise<unknown>
  }
  vi.spyOn(tabs, 'createTab').mockImplementation(async (spec) => {
    launched.push({
      cwd: spec.cwd,
      folderThere: fs.existsSync(barePath(spec.cwd ?? '')),
      treeHeld: fs.existsSync(tree) ? fs.readdirSync(tree) : [],
      treeOccupant: claude.occupantOf(side.at(tree)),
      worktree: spec.worktree
    })
    if (startsFail) return { ok: false, code: 'no-account' }
    return { ok: true, id: 'claude-tab', cwd: spec.cwd }
  })
  const aMachineTabIsTrackedBeforeItsSessionIsKnown = (): { sessionId: string } | undefined =>
    side.machine && launched.length ? { sessionId: '' } : undefined
  const host = side.host()
  const claude: ClaudeBackend = new ClaudeBackend({
    tracker: {
      list: () => [],
      remoteOf: () => undefined,
      infoOf: aMachineTabIsTrackedBeforeItsSessionIsKnown
    },
    store: () => ({
      findRow: (id: string) =>
        id !== SID
          ? undefined
          : unboundIn
            ? { id: SID, cwd: path.join(tree, unboundIn) }
            : {
                id: SID,
                cwd: tree,
                worktreeState: {
                  worktreePath: tree,
                  worktreeName: 'foo',
                  originalCwd: claudeRepo,
                  worktreeBranch: 'worktree-foo',
                  originalHeadCommit: recordedBase ?? git('rev-parse', 'HEAD')
                }
              },
      workspaceOf: () => side.workspaceOf(claudeRepo),
      bucketDirOf: () => undefined
    }),
    hosts: {
      of: () => host,
      machineOf: () =>
        side.machine && {
          ...side.machine,
          name: MACHINE,
          sh: async (script: string, args: string[]) =>
            script === LIVE_CLAUDES_WITH_THEIR_START_ON_A_MACHINE_SH
              ? { code: 0, stdout: Buffer.from(''), stderr: '' }
              : side.machine.sh(script, args)
        }
    },
    machines: { connected: () => true, alive: () => new Set() },
    resumeProbes: {
      dirExists: dirExistsSync,
      halfMade: (dir: string) => isAHalfMadeWorktree(dir),
      occupantOf: (dir: string) => claude.occupantOf(dir) ?? anotherAgentIn(dir),
      recorded: (dir: string) => records.recorded(dir),
      ...gitProbes(localGitOut)
    },
    worktreesBeingPrepared: preparing
  } as unknown as ClaudeBackendDeps)
  return {
    theirs,
    preparing,
    tree,
    launched,
    claudePlan: () => claude.resumePlan(SID),
    claudeResumes: () =>
      claude.resume({ sessionId: SID, cwd: side.at(path.join(tree, unboundIn ?? '')) }),
    claudeClicked: async () => {
      const plan = await claude.resumePlan(SID)
      if (plan.action !== 'rebuild' && plan.action !== 'direct') return plan
      const cwd = plan.action === 'rebuild' ? plan.resumeCwd : plan.cwd
      return claude.resume({ sessionId: SID, cwd, mode: plan.action })
    },
    claudeResumesHereAfterAsking: async () => {
      const plan = await claude.resumePlan(SID)
      if (plan.action !== 'dialog') return plan
      return claude.resume({ sessionId: SID, cwd: plan.resumeCwd, mode: 'direct' })
    },
    claudeResumesRenamed: (worktree: string, cwd = side.at(tree)) =>
      claude.resume({ sessionId: SID, cwd, mode: 'renamed', worktree }),
    claudeStartsIn: (worktree: string, workspace = claudeRepo) =>
      claude.create({ kind: 'claude', cwd: side.at(workspace), worktree }),
    claudeStartsInTheFolder: () => claude.create({ kind: 'claude', cwd: side.at(tree) }),
    claudeOccupant: () => claude.occupantOf(side.at(tree)),
    claudeTabExits: () => claude.onPtyExit('claude-tab', false),
    claudeStartsFail: () => void (startsFail = true)
  }
}

describe.each(SIDES)('a new Claude Code session in an existing worktree folder, $where', (side) => {
  it('counts as working there from its start until its tab ends, before Koloft knows the tab, so a close does not remove the folder under it', async () => {
    const s = sharedFolder(side)
    git('worktree', 'add', '-q', '-b', 'worktree-foo', s.tree)
    expect(s.claudeOccupant()).toBeNull()
    const starting = s.claudeStartsInTheFolder()
    expect(s.claudeOccupant()).not.toBeNull()
    await expect(starting).resolves.toMatchObject({ ok: true })
    expect(s.claudeOccupant()).not.toBeNull()
    s.claudeTabExits()
    expect(s.claudeOccupant()).toBeNull()
  })
})

describe.each(SIDES)('a Claude Code session resumed into its worktree, $where', (side) => {
  function withTheFolder(unboundIn?: string): ReturnType<typeof sharedFolder> {
    const s = sharedFolder(side, unboundIn)
    git('worktree', 'add', '-q', '-b', 'worktree-foo', s.tree)
    return s
  }

  it.each([
    { which: 'that last ran in the folder', unboundIn: undefined, clicked: false },
    { which: 'with no worktree record', unboundIn: '.', clicked: false },
    {
      which: 'started with -w, whose resume starts in the main folder',
      unboundIn: undefined,
      clicked: true
    }
  ])(
    'one $which counts as working there as it launches and until its tab ends, before Koloft knows the session in the tab',
    async ({ unboundIn, clicked }) => {
      const s = withTheFolder(unboundIn)
      await expect(clicked ? s.claudeClicked() : s.claudeResumes()).resolves.toMatchObject({
        ok: true
      })
      expect(s.launched).toEqual([
        expect.objectContaining({
          cwd: side.at(clicked ? path.dirname(path.dirname(path.dirname(s.tree))) : s.tree),
          treeOccupant: expect.any(String)
        })
      ])
      expect(s.claudeOccupant()).not.toBeNull()
      s.claudeTabExits()
      expect(s.claudeOccupant()).toBeNull()
    }
  )

  it('counts as working there from the moment the resume is asked for, while Koloft still looks at the folder', async () => {
    const s = withTheFolder()
    const resuming = s.claudeResumes()
    const occupantRightAway = s.claudeOccupant()
    await expect(resuming).resolves.toMatchObject({ ok: true })
    expect(occupantRightAway).not.toBeNull()
  })

  it('no longer counts as working there once its start failed', async () => {
    const s = withTheFolder()
    s.claudeStartsFail()
    await expect(s.claudeResumes()).resolves.toMatchObject({ ok: false })
    expect(s.launched).toEqual([expect.objectContaining({ treeOccupant: expect.any(String) })])
    expect(s.claudeOccupant()).toBeNull()
  })

  it('does not count as working there when it is resumed from the main folder into a new worktree of another name', async () => {
    const s = withTheFolder()
    await expect(s.claudeResumesRenamed('foo-2', side.at(repo))).resolves.toMatchObject({
      ok: true
    })
    expect(s.launched).toEqual([expect.objectContaining({ worktree: 'foo-2', treeOccupant: null })])
    expect(s.claudeOccupant()).toBeNull()
  })
})

describe.each(SIDES)(
  'a new Claude Code session in a worktree folder that is gone, $where',
  (side) => {
    it('is refused with the words the other agents use, and Claude Code is not started anywhere', async () => {
      const s = sharedFolder(side)
      git('worktree', 'add', '-q', '-b', 'worktree-foo', s.tree)
      await expect(s.claudeStartsInTheFolder()).resolves.toMatchObject({ ok: true })
      git('worktree', 'remove', '--force', s.tree)
      await expect(s.claudeStartsInTheFolder()).rejects.toThrow('The session folder is missing.')
      expect(s.launched).toHaveLength(1)
    })
  }
)

it('a new Claude Code session in a worktree on a machine Koloft cannot reach says why, not that the folder is missing', async () => {
  vi.spyOn(machineHost, 'dirExistsOrThrow').mockRejectedValue(new Error('ssh: connect refused'))
  const s = sharedFolder(SIDES[1])
  git('worktree', 'add', '-q', '-b', 'worktree-foo', s.tree)
  await expect(s.claudeStartsInTheFolder()).rejects.toThrow('ssh: connect refused')
  expect(s.launched).toEqual([])
})

describe.each(SIDES)(
  'a new Claude Code session in a worktree name only another agent still records, $where',
  (side) => {
    it('is refused with the sentence the other agents use, and Claude Code is not started on that name', async () => {
      const s = sharedFolder(side)
      const made = await s.theirs.create(side.at(repo), 'foo')
      git('worktree', 'remove', '--force', barePath(made.worktreePath))
      git('branch', '-D', 'worktree-foo')
      await expect(s.claudeStartsIn('foo')).rejects.toThrow(
        'This worktree name has a recovery record; recover it or choose a different name'
      )
      expect(s.launched).toEqual([])
      await expect(s.claudeStartsIn('bar')).resolves.toMatchObject({ ok: true })
      expect(s.launched).toEqual([expect.objectContaining({ worktree: 'bar' })])
    })

    it('is refused with the words the other agents use while any agent prepares or removes that folder', async () => {
      const s = sharedFolder(side)
      let done = (): void => {}
      const tree = side.at(path.join(fs.realpathSync(repo), '.claude', 'worktrees', 'foo'))
      s.preparing.set(preparedKeyOf(tree), new Promise<void>((r) => (done = r)))
      await expect(s.claudeStartsIn('foo')).rejects.toThrow(
        'Worktree preparation is already in progress'
      )
      done()
      expect(s.launched).toEqual([])
    })

    it('is refused the same way when the workspace is a subfolder of the repository', async () => {
      const s = sharedFolder(side)
      const made = await s.theirs.create(side.at(repo), 'foo')
      git('worktree', 'remove', '--force', barePath(made.worktreePath))
      git('branch', '-D', 'worktree-foo')
      fs.mkdirSync(path.join(repo, 'app'))
      await expect(s.claudeStartsIn('foo', path.join(repo, 'app'))).rejects.toThrow(
        'This worktree name has a recovery record; recover it or choose a different name'
      )
      expect(s.launched).toEqual([])
    })

    it('a Claude Code resume into a new worktree of that name is refused the same way', async () => {
      const s = sharedFolder(side)
      git('worktree', 'add', '-q', '-b', 'worktree-foo', s.tree)
      const made = await s.theirs.create(side.at(repo), 'foo-2')
      git('worktree', 'remove', '--force', barePath(made.worktreePath))
      git('branch', '-D', 'worktree-foo-2')
      await expect(s.claudeResumesRenamed('foo-2')).resolves.toEqual({
        ok: false,
        code: 'backend',
        message: 'This worktree name has a recovery record; recover it or choose a different name'
      })
      expect(s.launched).toEqual([])
      await expect(s.claudeResumesRenamed('foo-3')).resolves.toMatchObject({ ok: true })
      expect(s.launched).toEqual([expect.objectContaining({ worktree: 'foo-3' })])
    })
  }
)

async function onTheListBefore(
  preparing: Map<string, Promise<unknown>>,
  first: Promise<unknown>
): Promise<boolean> {
  let settled = false
  void first.finally(() => (settled = true))
  while (!preparing.size && !settled) await new Promise((r) => setImmediate(r))
  return preparing.size > 0
}

describe.each(SIDES)(
  'Claude Code and another agent rebuilding one missing worktree, $where',
  (side) => {
    afterEach(restorePath)

    function countingWorktreesMade(): () => number {
      const log = path.join(directory, 'git-calls')
      gitOnPath(directory, `#!/bin/sh\n${recordArgv(log)}exec "${realGit()}" "$@"\n`)
      return () =>
        fs
          .readFileSync(log, 'utf8')
          .split('\n')
          .filter((argv) => argv.includes('worktree\tadd')).length
    }

    async function missingFolder(): Promise<{
      s: ReturnType<typeof sharedFolder>
      id: string
      at: string
    }> {
      const s = sharedFolder(side)
      const made = await s.theirs.create(side.at(repo), 'foo')
      git('worktree', 'remove', '--force', barePath(made.worktreePath))
      return { s, id: made.id, at: made.worktreePath }
    }

    function bothEndInTheFolder(
      s: ReturnType<typeof sharedFolder>,
      at: string,
      claude: PromiseSettledResult<unknown>,
      other: PromiseSettledResult<unknown>
    ): void {
      expect(other).toMatchObject({ status: 'fulfilled', value: { state: 'ready' } })
      expect(claude).toMatchObject({ status: 'fulfilled', value: { ok: true } })
      expect(s.theirs.records.at(at)).toMatchObject({ state: 'ready' })
      expect(s.launched).toEqual([expect.objectContaining({ folderThere: true })])
      expect(fs.existsSync(path.join(s.tree, 'file.txt'))).toBe(true)
      expect(s.preparing.size).toBe(0)
    }

    it('when both start at the same moment, both resume in the folder and the other agent records it ready, not failed', async () => {
      for (let round = 0; round < ROUNDS; round++) {
        const { s, id, at } = await missingFolder()
        const [other, claude] = await Promise.allSettled([s.theirs.rebuild(id), s.claudeResumes()])
        bothEndInTheFolder(s, at, claude, other)
        git('worktree', 'remove', '--force', s.tree)
        git('branch', '-D', 'worktree-foo')
      }
    }, 30_000)

    it('when the other agent is already rebuilding it, Claude Code waits and resumes in the folder that agent made, without removing or making it again', async () => {
      const { s, id, at } = await missingFolder()
      const worktreesMade = countingWorktreesMade()
      const other = s.theirs.rebuild(id)
      expect(await onTheListBefore(s.preparing, other)).toBe(true)
      const claude = s.claudeResumes()
      bothEndInTheFolder(s, at, ...(await Promise.allSettled([claude, other])))
      expect(worktreesMade()).toBe(1)
    })

    it('when Claude Code is already rebuilding it, the other agent waits and takes the folder Claude Code made, recording it ready', async () => {
      const { s, id, at } = await missingFolder()
      const worktreesMade = countingWorktreesMade()
      const claude = s.claudeResumes()
      expect(await onTheListBefore(s.preparing, claude)).toBe(true)
      const other = s.theirs.rebuild(id)
      bothEndInTheFolder(s, at, ...(await Promise.allSettled([claude, other])))
      expect(worktreesMade()).toBe(1)
    })
  }
)

describe.each(SIDES)(
  'resuming a Claude Code session into its worktree while another agent works there, $where',
  (side) => {
    it('asks where to resume, naming that session, and resumes straight in once nobody works there', async () => {
      let atWork: string | null = 'A Codex session at work'
      const s = sharedFolder(side, undefined, (dir) => (dir === side.at(s.tree) ? atWork : null))
      git('worktree', 'add', '-q', '-b', 'worktree-foo', s.tree)
      await expect(s.claudePlan()).resolves.toMatchObject({
        action: 'dialog',
        occupiedBy: 'A Codex session at work'
      })
      atWork = null
      await expect(s.claudePlan()).resolves.toMatchObject({ action: 'direct' })
    })

    it('offers a new worktree name no agent keeps a recovery record for, and resuming there is not refused', async () => {
      const s = sharedFolder(side, undefined, (dir) =>
        dir === side.at(s.tree) ? 'A Codex session at work' : null
      )
      git('worktree', 'add', '-q', '-b', 'worktree-foo', s.tree)
      const made = await s.theirs.create(side.at(repo), 'foo-2')
      git('worktree', 'remove', '--force', barePath(made.worktreePath))
      git('branch', '-D', 'worktree-foo-2')
      const plan = await s.claudePlan()
      expect(plan).toMatchObject({ action: 'dialog', renamedName: 'foo-3' })
      await expect(
        s.claudeResumesRenamed((plan as { renamedName: string }).renamedName)
      ).resolves.toMatchObject({ ok: true })
    })
  }
)

describe('a session closed for good while another agent wants its worktree, on this Mac', () => {
  const side = SIDES[0]

  async function whileTheCloseRemovesIt<T>(
    s: ReturnType<typeof sharedFolder>,
    meanwhile: () => Promise<T>
  ): Promise<PromiseSettledResult<T>> {
    let release = (): void => {}
    const removalHeld = new Promise<void>((r) => (release = r))
    let reached = (): void => {}
    const removalReached = new Promise<void>((r) => (reached = r))
    const closing = removingTheWorktree(
      { preparing: s.preparing, treeRemovals: new TreeRemovals() },
      s.tree,
      async () => {
        reached()
        await removalHeld
        return removeTree(localGitOut, {
          root: repo,
          treeRoot: s.tree,
          worktreeName: 'foo',
          branches: []
        })
      }
    )
    await removalReached
    const other = meanwhile()
    await Promise.race([
      other.catch(() => undefined),
      new Promise((r) => setTimeout(r, LONG_ENOUGH_TO_TAKE_A_FOLDER_MS))
    ])
    release()
    await closing
    const [settled] = await Promise.allSettled([other])
    return settled
  }

  it('another agent that starts a session in the folder while the close removes it waits, and is refused instead of taking a folder that is then deleted', async () => {
    const s = sharedFolder(side)
    const made = await s.theirs.create(side.at(repo), 'foo')
    const taking = await whileTheCloseRemovesIt(s, () =>
      s.theirs.adopt(side.at(repo), made.worktreePath)
    )
    expect(taking).toMatchObject({
      status: 'rejected',
      reason: new Error('The checkout is not a worktree of this repository')
    })
    expect(fs.existsSync(s.tree)).toBe(false)
  })

  it('a new Claude Code session started in the folder while the close removes it waits for the removal, and is refused instead of starting in a folder that is then deleted', async () => {
    const s = sharedFolder(side)
    await s.theirs.create(side.at(repo), 'foo')
    const started = await whileTheCloseRemovesIt(s, s.claudeStartsInTheFolder)
    expect(started).toMatchObject({
      status: 'rejected',
      reason: new Error('The session folder is missing.')
    })
    expect(s.launched).toEqual([])
  })

  it('a Claude Code resume into the folder while the close removes it waits for the removal, then makes the folder again and starts in it', async () => {
    const s = sharedFolder(side)
    await s.theirs.create(side.at(repo), 'foo')
    const resumed = await whileTheCloseRemovesIt(s, s.claudeResumes)
    expect(resumed).toMatchObject({ status: 'fulfilled', value: { ok: true } })
    expect(s.launched).toEqual([expect.objectContaining({ folderThere: true })])
    expect(fs.existsSync(path.join(s.tree, 'file.txt'))).toBe(true)
  })

  it('a Claude Code resume of a session with no worktree record, last in a subfolder of the folder, waits for the removal and does not start in the deleted folder', async () => {
    const s = sharedFolder(side, 'src')
    await s.theirs.create(side.at(repo), 'foo')
    fs.mkdirSync(path.join(s.tree, 'src'))
    const resumed = await whileTheCloseRemovesIt(s, s.claudeResumes)
    expect(resumed).toMatchObject({
      status: 'fulfilled',
      value: { ok: false, code: 'cwd-missing' }
    })
    expect(s.launched).toEqual([])
  })
})

const WHOLE_AT_LAUNCH = expect.objectContaining({
  treeHeld: expect.arrayContaining(['.git', 'missing.txt', 'folder', '.env'])
})

type HowResumed =
  | 'a click on a Claude Code row'
  | 'a Claude Code resume with no mode'
  | '"resume here" on a busy Claude Code row'
  | 'a click on a Claude Code row with no record of its worktree'
  | 'a Claude Code resume with no mode and no record of its worktree'
  | 'another agent, from its record'
  | 'another agent, with no record'
const RESUMES: Record<
  HowResumed,
  (s: ReturnType<typeof sharedFolder>, id: string, at: string) => Promise<unknown>
> = {
  'a click on a Claude Code row': (s) => s.claudeClicked(),
  'a Claude Code resume with no mode': (s) => s.claudeResumes(),
  '"resume here" on a busy Claude Code row': (s) => s.claudeResumesHereAfterAsking(),
  'a click on a Claude Code row with no record of its worktree': (s) => s.claudeClicked(),
  'a Claude Code resume with no mode and no record of its worktree': (s) => s.claudeResumes(),
  'another agent, from its record': (s, id) => rebuiltOrNot(s.theirs.rebuild(id)),
  'another agent, with no record': (s, _id, at) => {
    s.theirs.records.forgetUnusedAt(at)
    return rebuiltOrNot(s.theirs.recover(at))
  }
}
const HOW_RESUMED = Object.keys(RESUMES) as HowResumed[]
const IN_USE_AND_RESUMED_THERE: HowResumed = '"resume here" on a busy Claude Code row'
const CLAUDE_WITH_NO_RECORD = [
  'a click on a Claude Code row with no record of its worktree',
  'a Claude Code resume with no mode and no record of its worktree'
] as const satisfies HowResumed[]
const lastRanInWithNoRecord = (how: HowResumed): string | undefined =>
  CLAUDE_WITH_NO_RECORD.some((claude) => claude === how) ? '.' : undefined

const BOUND_RESUMES: { how: HowResumed }[] = [
  { how: 'a click on a Claude Code row' },
  { how: 'another agent, from its record' },
  { how: IN_USE_AND_RESUMED_THERE }
]

const SAID_WHEN: Record<string, string> = {
  'git stops once it registered it': "Preparing worktree (checking out 'worktree-foo')",
  'git stops with some files back': 'The files missing from the worktree could not be put back',
  'git and its script are killed': 'No answer came back while the worktree was being made'
}

const WHAT_STOPS_IT: { why: string; says(): string; stop(tree: string): () => void }[] = [
  {
    why: 'its branch is checked out elsewhere',
    says: () =>
      `fatal: 'worktree-foo' is already used by worktree at '${fs.realpathSync(directory)}/elsewhere'`,
    stop: () => {
      const elsewhere = path.join(directory, 'elsewhere')
      git('worktree', 'add', '-q', elsewhere, 'worktree-foo')
      return () => void git('worktree', 'remove', '--force', elsewhere)
    }
  },
  {
    why: 'a file is where a folder goes',
    says: () => "fatal: cannot create directory at 'folder': File exists",
    stop: (tree) => {
      const inTheWay = path.join(tree, 'folder')
      fs.writeFileSync(inTheWay, 'a file of the session\n')
      return () => {
        expect(fs.readFileSync(inTheWay, 'utf8')).toBe('a file of the session\n')
        fs.rmSync(inTheWay)
      }
    }
  },
  ...STOPS_OF_A_REFILL.map((moment) => ({
    why: moment.why,
    says: () => SAID_WHEN[moment.why],
    stop: (tree: string) => {
      const stopped = gitStoppedDuringARefill(directory, repo, tree, moment)
      return () => {
        expect(fs.existsSync(stopped)).toBe(true)
        restorePath()
      }
    }
  }))
]

function rebuiltOrNot(rebuilding: Promise<unknown>): Promise<unknown> {
  return rebuilding.then(
    () => ({ ok: true }),
    (error: Error) => ({
      ok: false,
      code: 'rebuild-failed',
      message: error.message,
      reason: rebuildRefused(error).reason
    })
  )
}

async function halfMadeFooOn(
  side: Side,
  shape: HalfMadeShape,
  how: HowResumed,
  more: { recordedOnNoBranch?: boolean; relativePaths?: boolean } = {}
): Promise<{
  s: ReturnType<typeof sharedFolder>
  tree: string
  base: string
  half: HalfMadeWorktree
  resume: () => Promise<unknown>
}> {
  commitIncludeRules(repo)
  if (more.relativePaths) git('config', 'worktree.useRelativePaths', 'true')
  const base = git('rev-parse', 'HEAD')
  const inUse = how === IN_USE_AND_RESUMED_THERE ? 'A Codex session at work' : null
  const s = sharedFolder(side, lastRanInWithNoRecord(how), () => inUse, base)
  const made = await s.theirs.create(side.at(repo), 'foo')
  const tree = barePath(made.worktreePath)
  if (more.recordedOnNoBranch) {
    gitIn(tree, 'checkout', '-q', '--detach')
    await s.theirs.adopt(side.at(repo), made.worktreePath)
  }
  git('commit', '--allow-empty', '-m', 'The main checkout moved on')
  const half = leaveHalfMade(repo, tree, shape)
  return { s, tree, base, half, resume: () => RESUMES[how](s, made.id, made.worktreePath) }
}

describe.each(SIDES)('a worktree folder an interrupted rebuild left half made, $where', (side) => {
  afterEach(restorePath)

  const onThisSide = SIDES.indexOf(side)
  const oneOf = <T>(all: readonly T[], i = 0): T => all[(i + onThisSide) % all.length]
  const halfMadeFoo = (
    shape: HalfMadeShape,
    how: HowResumed,
    more?: Parameters<typeof halfMadeFooOn>[3]
  ): ReturnType<typeof halfMadeFooOn> => halfMadeFooOn(side, shape, how, more)

  const agentStarts = (how: HowResumed): unknown[] =>
    how.includes('Claude Code') ? [WHOLE_AT_LAUNCH] : []

  it.each(HOW_RESUMED.map((how, i) => ({ how, shape: oneOf(HALF_MADE_SHAPES, i) })))(
    '$shape, is made whole again in place, before the agent starts, by $how: every file in it stays as it is, only the missing ones and the .worktreeinclude ones of the main checkout come back, on the branch of the session',
    async ({ how, shape }) => {
      const { s, half, resume } = await halfMadeFoo(shape, how)
      expect(await resume()).toMatchObject({ ok: true })
      half.expectFinishedInPlace({ branch: 'worktree-foo' })
      expect(s.launched).toEqual(agentStarts(how))
    }
  )

  it.each([oneOf(BOUND_RESUMES)])(
    'in a repository whose .git files hold relative paths, is made whole again in place by $how',
    async ({ how }) => {
      const { half, resume } = await halfMadeFoo(HALF_MADE_SHAPES[1], how, { relativePaths: true })
      expect(await resume()).toMatchObject({ ok: true })
      half.expectFinishedInPlace({ branch: 'worktree-foo' })
    }
  )

  it.each([oneOf(BOUND_RESUMES, 1)])(
    'whose branch is gone too, gets that branch again from the recorded base commit, not from where the main checkout is now, by $how',
    async ({ how }) => {
      const { base, half, resume } = await halfMadeFoo(HALF_MADE_SHAPES[0], how)
      git('branch', '-D', 'worktree-foo')
      expect(await resume()).toMatchObject({ ok: true })
      half.expectFinishedInPlace({ branch: 'worktree-foo', head: base })
    }
  )

  it('recorded on no branch, is made whole again on no branch at the recorded commit', async () => {
    const { base, half, resume } = await halfMadeFoo(
      HALF_MADE_SHAPES[0],
      'another agent, from its record',
      { recordedOnNoBranch: true }
    )
    expect(await resume()).toMatchObject({ ok: true })
    half.expectFinishedInPlace({ branch: '', head: base })
  })

  it.each(
    WHAT_STOPS_IT.map((stopper, i) => ({
      ...stopper,
      ...oneOf(BOUND_RESUMES, i),
      shape: HALF_MADE_SHAPES[Math.floor(i / 2) % 2]
    }))
  )(
    '$shape, is not made whole by $how when $why: the owner is told it could not be rebuilt and what the step that failed said, nothing in the folder is lost and nothing is left beside it, and once that is over the next resume finishes it',
    async ({ how, says, stop, shape }) => {
      const { s, tree, half, resume } = await halfMadeFoo(shape, how)
      const over = stop(tree)

      expect(await resume()).toMatchObject({
        ok: false,
        code: 'rebuild-failed',
        reason: says()
      })
      expect(s.launched).toEqual([])
      over()
      half.expectStillHalfMade()

      expect(await resume()).toMatchObject({ ok: true })
      half.expectFinishedInPlace({ branch: 'worktree-foo' })
      expect(s.launched).toEqual(agentStarts(how))
    }
  )

  it.each(
    KILLS_BEFORE_IT_COULD_TIDY_UP.filter(
      (moment) => side.machine || !moment.onlyOnAnotherMachine
    ).map((moment, i) => ({
      ...moment,
      ...oneOf(BOUND_RESUMES, i),
      shape: oneOf(HALF_MADE_SHAPES, i)
    }))
  )(
    '$shape, whose rebuild was killed $killed, before it could tidy up after itself, is finished by the next resume with nothing extra left, by $how',
    async ({ how, kill, shape }) => {
      const { tree, half, resume } = await halfMadeFoo(shape, how)
      const wasKilled = kill(directory, repo, tree)
      expect(await resume()).toMatchObject({ ok: false, code: 'rebuild-failed' })
      expect(fs.existsSync(wasKilled)).toBe(true)
      restorePath()
      expect(await resume()).toMatchObject({ ok: true })
      half.expectFinishedInPlace({ branch: 'worktree-foo' })
    }
  )

  it.each([oneOf(BOUND_RESUMES)])(
    'whose .worktreeinclude file cannot be read in the main checkout, is made whole and resumed in without it by $how, and only the log of Koloft says so',
    async ({ how }) => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { s, tree, half, resume } = await halfMadeFoo(HALF_MADE_SHAPES[0], how)
      fs.chmodSync(path.join(repo, '.env'), 0o000)
      expect(await resume()).toMatchObject({ ok: true })
      half.expectItsCommittedFilesBackInPlace({ branch: 'worktree-foo' })
      expect(fs.existsSync(path.join(tree, '.env'))).toBe(false)
      expect(s.launched).toHaveLength(agentStarts(how).length)
      expect(logged.mock.calls.map((said) => said.join(' '))).toEqual([
        expect.stringMatching(/\.worktreeinclude.*foo/s)
      ])
    }
  )

  // PLATFORM§30
  it.each([oneOf(BOUND_RESUMES)])(
    'with no .git in it while git still lists the worktree, is made whole again in place by $how',
    async ({ how }) => {
      const { half, resume } = await halfMadeFoo(NO_GIT_FILE_BUT_STILL_LISTED, how)
      expect(await resume()).toMatchObject({ ok: true })
      half.expectFinishedInPlace({ branch: 'worktree-foo' })
    }
  )

  it.each([oneOf(HALF_MADE_SHAPES)])(
    '%s, still refuses a new worktree of its name, and nothing in it changes',
    async (shape) => {
      const { s, tree } = await halfMadeFoo(shape, HOW_RESUMED[0])
      git('branch', '-D', 'worktree-foo')
      s.theirs.records.forgetUnusedAt(side.at(tree))
      const before = filesIn(tree)
      await expect(s.theirs.create(side.at(repo), 'foo')).rejects.toThrow(
        'Worktree directory already exists'
      )
      expect(filesIn(tree)).toEqual(before)
      expect(git('branch', '--list', 'worktree-foo')).toBe('')
    }
  )
})

describe.each(SIDES)('a folder that is no half-made worktree, $where', (side) => {
  it.each(
    HOW_RESUMED.filter((how) => how !== IN_USE_AND_RESUMED_THERE).map((how, i) => ({
      how,
      paths: i % 2 ? 'relative' : 'absolute'
    }))
  )(
    'a whole worktree whose .git file holds $paths paths is left as the session left it, a file it deleted included, by $how',
    async ({ how, paths }) => {
      git('config', 'worktree.useRelativePaths', String(paths === 'relative'))
      const s = sharedFolder(side, lastRanInWithNoRecord(how))
      const made = await s.theirs.create(side.at(repo), 'foo')
      const tree = barePath(made.worktreePath)
      fs.rmSync(path.join(tree, 'file.txt'))
      fs.writeFileSync(path.join(tree, 'new.txt'), 'written by the session\n')
      const before = filesIn(tree)
      expect(await RESUMES[how](s, made.id, made.worktreePath)).toMatchObject({ ok: true })
      expect(filesIn(tree)).toEqual(before)
      expect(gitIn(tree, 'branch', '--show-current')).toBe('worktree-foo')
    }
  )

  it.each(
    CLAUDE_WITH_NO_RECORD.flatMap((how) => [
      { how, root: 'a git repository' },
      { how, root: 'no git repository' }
    ])
  )(
    'one a hook of another version-control tool made under .claude/worktrees of a root that is $root, with no .git and no worktree-<name> branch, is where the session starts again directly, unchanged, by $how',
    async ({ how, root }) => {
      const s = sharedFolder(side, lastRanInWithNoRecord(how))
      const dotGit = path.join(repo, '.git')
      if (root === 'no git repository') fs.rmSync(dotGit, { recursive: true })
      fs.mkdirSync(s.tree, { recursive: true })
      fs.writeFileSync(path.join(s.tree, 'work.txt'), 'kept by the other tool\n')
      expect(await RESUMES[how](s, '', side.at(s.tree))).toMatchObject({ ok: true })
      expect(s.launched.map((l) => barePath(l.cwd))).toEqual([s.tree])
      expect(filesIn(s.tree)).toEqual({ 'work.txt': 'kept by the other tool\n' })
      expect(fs.existsSync(path.join(dotGit, 'worktrees'))).toBe(false)
    }
  )
})

it.each(CLAUDE_WITH_NO_RECORD)(
  'a Claude Code session on another machine whose worktree folder is completely gone still starts, for the machine to put it in the workspace folder, and no worktree is made, by %s',
  async (how) => {
    const s = sharedFolder(SIDES[1], lastRanInWithNoRecord(how))
    git('worktree', 'add', '-q', '-b', 'worktree-foo', s.tree)
    git('worktree', 'remove', '--force', s.tree)
    expect(await RESUMES[how](s, '', SIDES[1].at(s.tree))).toMatchObject({ ok: true })
    expect(s.launched).toEqual([expect.objectContaining({ folderThere: false })])
    expect(fs.existsSync(s.tree)).toBe(false)
  }
)

it.each(CLAUDE_WITH_NO_RECORD)(
  'a Claude Code session on another machine that last ran in no worktree folder resumes there with no question asked of the machine about it, by %s',
  async (how) => {
    const machine = onAMachineWhoseLinkBreaks()
    const inTheWorkspaceFolder = '../../..'
    const s = sharedFolder(machine.side, inTheWorkspaceFolder)
    expect(await RESUMES[how](s, '', '')).toMatchObject({ ok: true })
    expect(s.launched.map((l) => barePath(l.cwd))).toEqual([fs.realpathSync(repo)])
    expect(machine.callsMadeSoFar()).toBe(0)
  }
)

describe('a worktree folder on another machine whose git does not speak English, while some calls to that machine fail to connect', () => {
  afterEach(restorePath)

  it.each([
    { how: 'a click on a Claude Code row', shape: HALF_MADE_SHAPES[0] },
    { how: 'a Claude Code resume with no mode', shape: HALF_MADE_SHAPES[1] },
    { how: IN_USE_AND_RESUMED_THERE, shape: NO_GIT_FILE_BUT_STILL_LISTED },
    { how: CLAUDE_WITH_NO_RECORD[0], shape: HALF_MADE_SHAPES[1] },
    { how: CLAUDE_WITH_NO_RECORD[1], shape: HALF_MADE_SHAPES[0] },
    { how: 'another agent, from its record', shape: HALF_MADE_SHAPES[0] },
    { how: 'another agent, with no record', shape: HALF_MADE_SHAPES[1] }
  ] as const)(
    'half made, $shape, loses nothing by $how whichever call fails, or whichever two in a row: Claude Code starts in it only once it is whole, or the owner is told the machine did not answer, and the next resume puts back in place only the missing files of the branch of the session and the .worktreeinclude ones',
    async ({ how, shape }) => {
      const machine = onAMachineWhoseLinkBreaks()
      const { s, half, resume } = await halfMadeFooOn(machine.side, shape, how)
      gitThatDoesNotSpeakEnglish(directory)
      const answers = await machine.inEveryStretchOfCallsThatFails(resume, async () => {
        expect(await resume()).toMatchObject({ ok: true })
        half.expectFinishedInPlace({ branch: 'worktree-foo' })
        expect(s.launched).toEqual(s.launched.map(() => WHOLE_AT_LAUNCH))
        half.leaveHalfMadeAgain()
      })
      expect(answers).toContainEqual(
        expect.objectContaining({ ok: false, message: UNREACHABLE_NOTICE })
      )
    },
    EVERY_STRETCH_TAKES_UP_TO_MS
  )

  it.each([
    'a click on a Claude Code row',
    'another agent, from its record',
    'another agent, with no record'
  ] as const)(
    'gone, is made again by %s with the .worktreeinclude files in it, whichever call fails, or whichever two in a row',
    async (how) => {
      commitIncludeRules(repo)
      const machine = onAMachineWhoseLinkBreaks()
      const s = sharedFolder(machine.side)
      const made = await s.theirs.create(machine.side.at(repo), 'foo')
      const tree = barePath(made.worktreePath)
      const goesAway = (): string => git('worktree', 'remove', '--force', tree)
      goesAway()
      const resume = (): Promise<unknown> => RESUMES[how](s, made.id, made.worktreePath)
      await machine.inEveryStretchOfCallsThatFails(resume, async () => {
        expect(await resume()).toMatchObject({ ok: true })
        expect(filesIn(tree)).toMatchObject({ 'file.txt': 'initial\n', '.env': 'PORT=3000\n' })
        goesAway()
      })
    },
    EVERY_STRETCH_TAKES_UP_TO_MS
  )

  it('half made, is refused to a new worktree of its name though every earlier look said that name was free, and nothing in it changes', async () => {
    const machine = onAMachineWhoseLinkBreaks()
    const { s, tree } = await halfMadeFooOn(machine.side, HALF_MADE_SHAPES[0], HOW_RESUMED[0])
    git('branch', '-D', 'worktree-foo')
    s.theirs.records.forgetUnusedAt(machine.side.at(tree))
    const before = filesIn(tree)
    gitThatDoesNotSpeakEnglish(directory)
    machine.lookAsIfFoldersWereGone()
    const [created] = await Promise.allSettled([s.theirs.create(machine.side.at(repo), 'foo')])
    expect(filesIn(tree)).toEqual(before)
    expect(created).toMatchObject({
      status: 'rejected',
      reason: new Error('Worktree directory already exists')
    })
  })

  it.each([
    'a click on a Claude Code row',
    'a Claude Code resume with no mode',
    'another agent, from its record'
  ] as const)(
    'a whole worktree that every earlier look said was not there is where the session resumes, and nothing in it changes, a file git ignores included, by %s',
    async (how) => {
      commitIncludeRules(repo)
      const machine = onAMachineWhoseLinkBreaks()
      const s = sharedFolder(machine.side)
      const made = await s.theirs.create(machine.side.at(repo), 'foo')
      const tree = barePath(made.worktreePath)
      fs.writeFileSync(path.join(tree, 'ignored.log'), 'only here\n')
      const before = filesIn(tree)
      machine.lookAsIfFoldersWereGone()
      expect(await RESUMES[how](s, made.id, made.worktreePath)).toMatchObject({ ok: true })
      expect(filesIn(tree)).toEqual(before)
      expect(gitIn(tree, 'branch', '--show-current')).toBe('worktree-foo')
    }
  )
})
