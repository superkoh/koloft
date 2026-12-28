import { execFileSync, spawn, spawnSync, type ChildProcess } from 'child_process'
import fs from 'fs'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { finishAfterKoloftQuits } from '../../src/agents/claude/main/claudeWorktreeExit'
import { HANGUP_GRACE_MS } from '../../src/main/terminals/wire'
import { seedRepo } from './helpers/gitShim'
import { tempFolderGoneAfterTheTest } from './helpers/tempFolder'

const TEMP_PREFIX = 'koloft-exit-finish-'
const PATH_WITHOUT_LSOF = '/usr/bin:/bin'
const OPENED_FROM_THE_DOCK = { LANG: undefined, LC_ALL: undefined, LC_CTYPE: undefined }
const UTF8_LOGIN = { LC_ALL: 'en_US.UTF-8' }
const OUTLASTS_THE_TEST_SECONDS = 180
const HELPER_ENDS_ON_A_BUSY_MACHINE_WITHIN = { timeout: 90_000, interval: 100 }
const TEST_TIMEOUT_MS = 120_000

const EVERYTHING = { folder: true, unsavedFile: true, record: true, branch: true }
const NOTHING = { folder: false, unsavedFile: false, record: false, branch: false }

type Env = Record<string, string | undefined>

interface Worktree {
  base: string
  repo: string
  tree: string
}

const sleepers: ChildProcess[] = []

afterEach(() => {
  for (const sleeper of sleepers.splice(0)) sleeper.kill('SIGKILL')
  for (const pid of helpersNaming(TEMP_PREFIX)) process.kill(-pid, 'SIGKILL')
})

function processWorkingIn(folder: string, seconds = OUTLASTS_THE_TEST_SECONDS): ChildProcess {
  const sleeper = spawn('/bin/sleep', [String(seconds)], { cwd: folder, stdio: 'ignore' })
  sleepers.push(sleeper)
  return sleeper
}

function endedClaude(): number {
  return spawnSync('/usr/bin/true').pid
}

function git(repo: string, ...args: string[]): string {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe' })
}

function addTree(repo: string, name: string): string {
  const tree = path.join(repo, '.claude', 'worktrees', name)
  git(repo, 'worktree', 'add', '-q', '-b', `worktree-${name}`, tree)
  return tree
}

function lockedWorktreeWithUnsavedWork(
  name = 'fix',
  { repoFolder = 'repo', throughASymlink = false } = {}
): Worktree {
  const base = tempFolderGoneAfterTheTest(TEMP_PREFIX)
  const real = path.join(base, 'disk', repoFolder)
  fs.mkdirSync(real, { recursive: true })
  seedRepo(real)
  if (throughASymlink) fs.symlinkSync(path.join(base, 'disk'), path.join(base, 'link'))
  const repo = throughASymlink ? path.join(base, 'link', repoFolder) : real
  const tree = addTree(repo, name)
  fs.mkdirSync(path.join(tree, 'src'))
  fs.writeFileSync(path.join(tree, 'src', 'unsaved.txt'), 'not committed\n')
  git(repo, 'worktree', 'lock', tree)
  return { base, repo, tree }
}

function whatIsLeft({ repo, tree }: Pick<Worktree, 'repo' | 'tree'>): typeof EVERYTHING {
  const ref = `refs/heads/worktree-${path.basename(tree)}`
  return {
    folder: fs.existsSync(tree),
    unsavedFile: fs.existsSync(path.join(tree, 'src', 'unsaved.txt')),
    record: git(repo, 'worktree', 'list', '--porcelain').split('\n').includes(`branch ${ref}`),
    branch: git(repo, 'for-each-ref', '--format=%(refname)').split('\n').includes(ref)
  }
}

function helpersNaming(text: string): number[] {
  return execFileSync('/bin/ps', ['-axww', '-o', 'pid=,ppid=,args='], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
    .split('\n')
    .filter((line) => line.includes(text))
    .map((line) => line.trim().split(/\s+/, 2).map(Number))
    .filter(([, parent]) => parent === process.pid)
    .map(([pid]) => pid)
}

function koloftQuits(claudePid: number, { tree }: Worktree, env: Env = {}): void {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
  try {
    finishAfterKoloftQuits(claudePid, tree)
  } finally {
    vi.unstubAllEnvs()
  }
}

function everythingGoes(worktree: Worktree): Promise<void> {
  return vi.waitFor(
    () => expect(whatIsLeft(worktree)).toEqual(NOTHING),
    HELPER_ENDS_ON_A_BUSY_MACHINE_WITHIN
  )
}

async function leftOnceTheHelperEnded(
  worktree: Worktree,
  env: Env = {}
): Promise<typeof EVERYTHING> {
  koloftQuits(endedClaude(), worktree, env)
  await vi.waitFor(
    () => expect(helpersNaming(worktree.base)).toEqual([]),
    HELPER_ENDS_ON_A_BUSY_MACHINE_WITHIN
  )
  return whatIsLeft(worktree)
}

function pathWithAnLsofThatPrintsNothing(base: string): string {
  const bin = path.join(base, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'lsof'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  return `${bin}:${process.env.PATH}`
}

describe.runIf(process.platform === 'darwin')(
  'finishing the worktree removal Claude Code was in when Koloft quit',
  () => {
    it(
      'waits for that Claude to end, then removes the locked folder with its unsaved files, its record and its branch, whoever works in the main checkout or in a neighbour whose name starts the same',
      async () => {
        const claudeStillEnding = lockedWorktreeWithUnsavedWork('修复', {
          repoFolder: '我的 项目',
          throughASymlink: true
        })
        const claude = processWorkingIn(claudeStillEnding.repo)
        const claudeEnded = lockedWorktreeWithUnsavedWork()
        const neighbours = [claudeStillEnding, claudeEnded].map(({ repo, tree }) => ({
          repo,
          tree: addTree(repo, `${path.basename(tree)}-2`)
        }))
        for (const { repo, tree } of neighbours) {
          processWorkingIn(tree)
          processWorkingIn(repo)
        }

        koloftQuits(claude.pid!, claudeStillEnding, OPENED_FROM_THE_DOCK)
        koloftQuits(endedClaude(), claudeEnded)
        await everythingGoes(claudeEnded)
        expect(whatIsLeft(claudeStillEnding)).toEqual(EVERYTHING)

        claude.kill('SIGKILL')
        await everythingGoes(claudeStillEnding)
        for (const neighbour of neighbours)
          expect(whatIsLeft(neighbour)).toMatchObject({ folder: true, record: true, branch: true })
      },
      TEST_TIMEOUT_MS
    )

    it(
      'removes the record and the branch when the folder is already gone',
      async () => {
        const worktree = lockedWorktreeWithUnsavedWork()
        fs.rmSync(worktree.tree, { recursive: true })
        expect(whatIsLeft(worktree)).toMatchObject({ folder: false, record: true, branch: true })
        koloftQuits(endedClaude(), worktree)
        await everythingGoes(worktree)
      },
      TEST_TIMEOUT_MS
    )

    // PLATFORM§3
    it(
      'removes nothing while another process works in the worktree or a folder inside it, nor when lsof cannot tell, but does remove once a shell there has ended that took all the time Koloft gives its terminals',
      async () => {
        const nonEnglish = { repoFolder: '我的 项目' }
        const atItsRoot = lockedWorktreeWithUnsavedWork()
        const insideFromTheDock = lockedWorktreeWithUnsavedWork('修复', {
          ...nonEnglish,
          throughASymlink: true
        })
        const insideInUtf8 = lockedWorktreeWithUnsavedWork('修复', nonEnglish)
        const lsofMissing = lockedWorktreeWithUnsavedWork()
        const lsofSilent = lockedWorktreeWithUnsavedWork()
        const slowShell = lockedWorktreeWithUnsavedWork()
        processWorkingIn(atItsRoot.tree)
        processWorkingIn(path.join(insideFromTheDock.tree, 'src'))
        processWorkingIn(path.join(insideInUtf8.tree, 'src'))
        processWorkingIn(slowShell.tree, HANGUP_GRACE_MS / 1000)

        const [atRoot, fromTheDock, inUtf8, missing, silent, shellEnded] = await Promise.all([
          leftOnceTheHelperEnded(atItsRoot),
          leftOnceTheHelperEnded(insideFromTheDock, OPENED_FROM_THE_DOCK),
          leftOnceTheHelperEnded(insideInUtf8, UTF8_LOGIN),
          leftOnceTheHelperEnded(lsofMissing, { PATH: PATH_WITHOUT_LSOF }),
          leftOnceTheHelperEnded(lsofSilent, {
            PATH: pathWithAnLsofThatPrintsNothing(lsofSilent.base)
          }),
          leftOnceTheHelperEnded(slowShell)
        ])
        expect({ atRoot, fromTheDock, inUtf8, missing, silent, shellEnded }).toEqual({
          atRoot: EVERYTHING,
          fromTheDock: EVERYTHING,
          inUtf8: EVERYTHING,
          missing: EVERYTHING,
          silent: EVERYTHING,
          shellEnded: NOTHING
        })
      },
      TEST_TIMEOUT_MS
    )
  }
)
