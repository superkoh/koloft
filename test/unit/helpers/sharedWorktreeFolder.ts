import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { afterEach, beforeEach, expect, vi } from 'vitest'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-shared-worktree-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import { app } from 'electron'
import { BackgroundFile } from '../../../src/main/backgroundFile'
import { SessionStore, sessionKeyOn } from '../../../src/agents/kit/main/sessionStore'
import { SESSION_BACKENDS } from '@shared/sessionBackend'
import {
  SessionWorktrees,
  type WorktreesOfEveryAgent
} from '../../../src/agents/kit/main/sessionWorktrees'
import { isAHalfMadeWorktree } from '../../../src/main/sessionWorktrees'
import { worktreeRecordsOfEveryAgent } from '../../../src/core/agent/worktreeRecords'
import { localGitOut, localHost } from '../../../src/main/host/localHost'
import { GithubRepos } from '../../../src/main/githubRepos'
import { dirExistsSync, gitProbes, rebuildRefused } from '../../../src/main/resumePlan'
import { ClaudeBackend, type ClaudeBackendDeps } from '../../../src/agents/claude/main/backend'
import { LIVE_CLAUDES_WITH_THEIR_START_ON_A_MACHINE_SH } from '../../../src/agents/claude/main/claudeSessionRegistry'
import { barePath, formatRemoteKey } from '../../../src/shared/remoteKey'
import type { BackendId } from '../../../src/shared/types'
import {
  anotherMachineWhoseLinkBreaks,
  MACHINE,
  machineHost,
  machineIo,
  machineThatAnswers
} from './anotherMachine'
import {
  commitIncludeRules,
  gitIn,
  leaveHalfMade,
  type HalfMadeShape,
  type HalfMadeWorktree
} from './halfMadeWorktree'
import { folderGoneAfterTheFile } from './tempFolder'

const storeKey = sessionKeyOn(SESSION_BACKENDS[0], 'Test')

const SID = '5b0c7a52-3f1e-4d2a-9c8b-7e6f5d4c3b2a'
const OTHER = 'other-agent' as unknown as BackendId

export const SIDES = [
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

export function onAMachineWhoseLinkBreaks() {
  const { io, host, machine, ...link } = anotherMachineWhoseLinkBreaks()
  const side: Side = { ...SIDES[1], io: () => io, host: () => host, machine }
  return { side, ...link }
}

export let directory: string
export let repo: string

export function git(...args: string[]): string {
  return execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

export function useSharedWorktreeFolder(): void {
  folderGoneAfterTheFile(app.getPath('userData'))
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
}

export function sharedFolder(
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

export const WHOLE_AT_LAUNCH = expect.objectContaining({
  treeHeld: expect.arrayContaining(['.git', 'missing.txt', 'folder', '.env'])
})

export type HowResumed =
  | 'a click on a Claude Code row'
  | 'a Claude Code resume with no mode'
  | '"resume here" on a busy Claude Code row'
  | 'a click on a Claude Code row with no record of its worktree'
  | 'a Claude Code resume with no mode and no record of its worktree'
  | 'another agent, from its record'
  | 'another agent, with no record'
export const RESUMES: Record<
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
export const HOW_RESUMED = Object.keys(RESUMES) as HowResumed[]
export const IN_USE_AND_RESUMED_THERE: HowResumed = '"resume here" on a busy Claude Code row'
export const CLAUDE_WITH_NO_RECORD = [
  'a click on a Claude Code row with no record of its worktree',
  'a Claude Code resume with no mode and no record of its worktree'
] as const satisfies HowResumed[]
export const lastRanInWithNoRecord = (how: HowResumed): string | undefined =>
  CLAUDE_WITH_NO_RECORD.some((claude) => claude === how) ? '.' : undefined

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

export async function halfMadeFooOn(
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
