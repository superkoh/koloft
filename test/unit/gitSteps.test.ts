import { describe, it, expect, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { tempFolderGoneAfterTheTest } from './helpers/tempFolder'
import { execFileSync } from 'child_process'
import {
  addPrWorktree,
  commitAll,
  pushBranch,
  readReadiness,
  type GitRun
} from '../../src/main/gitSteps'
import { localGitRun } from '../../src/main/host/localHost'

const ID = ['-c', 'user.email=unit@koloft.test', '-c', 'user.name=koloft-unit']

let origin: string
let repo: string
let run: GitRun

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', [...ID, ...args], { cwd: dir, encoding: 'utf8' }).trim()
}

beforeEach(() => {
  const tmp = fs.realpathSync(tempFolderGoneAfterTheTest('koloft-steps-'))
  origin = path.join(tmp, 'origin.git')
  repo = path.join(tmp, 'repo')
  git(tmp, 'init', '-q', '--bare', origin)
  git(tmp, 'init', '-q', '-b', 'main', repo)
  git(repo, 'config', 'user.email', 'unit@koloft.test')
  git(repo, 'config', 'user.name', 'koloft-unit')
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'init')
  git(repo, 'remote', 'add', 'origin', origin)
  git(repo, 'switch', '-q', '-c', 'feature/login')
  run = (args, network) => localGitRun(repo, args, network)
})

describe('Commit…', () => {
  it('commits every change in the checkout, new and deleted files included, under the typed message', async () => {
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n')
    fs.writeFileSync(path.join(repo, 'new.txt'), 'new\n')
    expect(await commitAll(run, '  Fix the login form  ')).toEqual({ ok: true })
    expect(git(repo, 'status', '--porcelain')).toBe('')
    expect(git(repo, 'log', '-1', '--format=%s')).toBe('Fix the login form')
    expect(git(repo, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual([
      'a.txt',
      'new.txt'
    ])
  })

  it("leaves Koloft's session worktrees out of the commit when the project does not ignore them", async () => {
    git(repo, 'worktree', 'add', '-q', path.join(repo, '.claude/worktrees/fix'), '-b', 'wt-fix')
    fs.writeFileSync(path.join(repo, 'main-change.txt'), 'main\n')
    expect(await commitAll(run, 'Main change')).toEqual({ ok: true })
    expect(git(repo, 'show', '--name-only', '--format=', 'HEAD')).toBe('main-change.txt')
  })

  it('refuses an empty message without touching git', async () => {
    fs.writeFileSync(path.join(repo, 'new.txt'), 'new\n')
    expect(await commitAll(run, '   ')).toEqual({
      ok: false,
      reason: 'Write a commit message first.'
    })
    expect(git(repo, 'status', '--porcelain')).toBe('?? new.txt')
  })

  it("says git's own words when there is nothing to commit", async () => {
    expect(await commitAll(run, 'nothing here')).toEqual({
      ok: false,
      reason: 'nothing to commit, working tree clean'
    })
  })
})

describe('a worktree for a pull request', () => {
  const branchOf = (dir: string): string => git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')

  it('checks out a branch this repo already has into .claude/worktrees/pr-<n>, fetching nothing', async () => {
    git(repo, 'branch', 'fix/login-copy')
    git(repo, 'remote', 'set-url', 'origin', path.join(path.dirname(origin), 'missing.git'))
    const r = await addPrWorktree(run, 'origin', 7, 'fix/login-copy')
    const dir = path.join(repo, '.claude', 'worktrees', 'pr-7')
    expect(r).toEqual({ ok: true, dir })
    expect(branchOf(dir)).toBe('fix/login-copy')
  })

  it("fetches the pull request's head into its branch when this repo does not have the branch", async () => {
    fs.writeFileSync(path.join(repo, 'a.txt'), 'from the pull request\n')
    git(repo, 'commit', '-q', '-am', 'pr work')
    git(repo, 'push', '-q', 'origin', 'HEAD:refs/pull/9/head')
    const prHead = git(repo, 'rev-parse', 'HEAD')
    git(repo, 'reset', '-q', '--hard', 'HEAD~1')
    const r = await addPrWorktree(run, 'origin', 9, 'someone/feature')
    expect(r.ok).toBe(true)
    const dir = path.join(repo, '.claude', 'worktrees', 'pr-9')
    expect(branchOf(dir)).toBe('someone/feature')
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(prHead)
  })

  it("names git's error and makes no worktree when GitHub has no such pull request", async () => {
    const r = await addPrWorktree(run, 'origin', 404, 'gone/branch')
    expect(r.ok).toBe(false)
    expect(!r.ok && r.reason).toMatch(/pull\/404\/head/)
    expect(fs.existsSync(path.join(repo, '.claude', 'worktrees', 'pr-404'))).toBe(false)
  })
})

describe('Push', () => {
  it('pushes the branch to origin under its own name and sets it as the upstream', async () => {
    expect(await pushBranch(run, 'origin')).toEqual({ ok: true })
    expect(git(origin, 'rev-parse', 'refs/heads/feature/login')).toBe(
      git(repo, 'rev-parse', 'HEAD')
    )
    expect(git(repo, 'rev-parse', '--abbrev-ref', '@{u}')).toBe('origin/feature/login')
    expect(await pushBranch(run, 'origin')).toEqual({ ok: true })
  })

  it("names git's error when origin refuses", async () => {
    git(repo, 'remote', 'set-url', 'origin', path.join(path.dirname(origin), 'missing.git'))
    const r = await pushBranch(run, 'origin')
    expect(r.ok).toBe(false)
    expect(!r.ok && r.reason).toMatch(/^fatal: /)
  })
})

describe('what the Workbench git menu asks git when it opens', () => {
  it('says the branch as it is now, whether there is anything to commit and whether origin is there to push to', async () => {
    expect(await readReadiness(run, 'origin')).toEqual({
      head: { branch: 'feature/login' },
      commitable: false,
      pushRemote: 'origin'
    })
    git(repo, 'checkout', '-q', '--detach')
    expect(await readReadiness(run, 'origin')).toMatchObject({ head: { detached: true } })
  })

  it('counts a new file as something to commit, as git add -A does, even where git status is set to hide new files', async () => {
    git(repo, 'config', 'status.showUntrackedFiles', 'no')
    fs.writeFileSync(path.join(repo, 'new.txt'), 'new\n')
    expect(await readReadiness(run, 'origin')).toMatchObject({ commitable: true })
  })

  it('reads a checkout whose only new folder is a Koloft session worktree as nothing to commit, as Commit… leaves it out', async () => {
    git(repo, 'worktree', 'add', '-q', path.join(repo, '.claude/worktrees/fix'), '-b', 'wt-fix')
    expect(await readReadiness(run, 'origin')).toMatchObject({ commitable: false })
  })

  it('reads a repo whose only remote is not named origin as nowhere to push', async () => {
    git(repo, 'remote', 'rename', 'origin', 'upstream')
    expect(await readReadiness(run, 'origin')).toMatchObject({ pushRemote: null })
  })

  it('answers nothing outside a git repository', async () => {
    const plain = fs.realpathSync(tempFolderGoneAfterTheTest('koloft-plain-'))
    expect(await readReadiness((args) => localGitRun(plain, args), 'origin')).toBeNull()
  })
})
