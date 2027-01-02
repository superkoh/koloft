import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localGitOut } from '../../../../src/main/host/localHost'
import { isGone, projectInfoToCloseOnThisMac } from '../../../../src/main/sessionWorktrees'
import {
  closingTree,
  removeTree,
  tidyBranchesOfAGoneTree,
  tidyTree,
  leftText,
  whatIsLeft,
  type ClosingTree
} from '../../../../src/plugins/sessions/main/sessionClose'
import type { GitOut } from '../../../../src/core/worktree'
import { CONNECTION_FULL_NOTICE } from '../../../../src/shared/types'
import { SHARED_CONNECTION_IS_FULL } from '../../helpers/anotherMachine'
import { standInMachine } from '../../helpers/standInMachine'

let directory: string
let repo: string
let tree: string

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

function commit(cwd: string, file: string, text: string): void {
  fs.writeFileSync(path.join(cwd, file), text)
  git(cwd, 'add', file)
  git(cwd, 'commit', '-m', file)
}

const textLeft = async (...args: Parameters<typeof whatIsLeft>): Promise<string[]> =>
  leftText(await whatIsLeft(...args))

const run = (): { root: string; treeRoot: string; worktreeName: string } => ({
  root: repo,
  treeRoot: tree,
  worktreeName: 'run-1'
})

const closingOnThisMac = (dir: string): Promise<ClosingTree | null> =>
  closingTree(localGitOut, projectInfoToCloseOnThisMac(dir), isGone)

async function treeOf(dir: string): Promise<ClosingTree> {
  const found = await closingOnThisMac(dir)
  if (!found) throw new Error(`${dir} is not a worktree`)
  return found
}

function branches(): string[] {
  return git(repo, 'branch', '--format=%(refname:short)').split('\n').sort()
}

beforeEach(() => {
  directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-session-close-')))
  const origin = path.join(directory, 'origin.git')
  repo = path.join(directory, 'repo')
  git(directory, 'init', '--bare', '--initial-branch=main', origin)
  fs.mkdirSync(repo)
  git(repo, 'init', '--initial-branch=main')
  git(repo, 'config', 'user.name', 'Close test')
  git(repo, 'config', 'user.email', 'test@example.invalid')
  commit(repo, '.gitignore', 'node_modules/\n.claude/\n')
  git(repo, 'remote', 'add', 'origin', origin)
  git(repo, 'push', '-q', 'origin', 'main')
  tree = path.join(repo, '.claude', 'worktrees', 'run-1')
  git(repo, 'worktree', 'add', '-q', '-b', 'worktree-run-1', tree)
  git(repo, 'worktree', 'lock', tree)
  fs.mkdirSync(path.join(tree, 'node_modules'))
  fs.writeFileSync(path.join(tree, 'node_modules', 'dep.js'), 'ignored')
})

afterEach(async () => {
  await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('closing a session that runs in its own worktree', () => {
  it('a locked worktree holding only ignored files, with every commit pushed, loses nothing and is removed with its branches', async () => {
    git(tree, 'switch', '-q', '-c', 'fix/1-thing')
    commit(tree, 'fix.txt', 'fixed')
    git(tree, 'push', '-q', 'origin', 'fix/1-thing')
    const closing = await treeOf(tree)
    expect(closing.branches.sort()).toEqual(['fix/1-thing', 'worktree-run-1'])
    expect(await textLeft(localGitOut, closing)).toEqual([])
    expect(await removeTree(localGitOut, closing)).toBeNull()
    expect(fs.existsSync(tree)).toBe(false)
    expect(branches()).toEqual(['main'])
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain('run-1')
  })

  it('a worktree git cannot delete is reported in git’s own words with the commands that finish it by hand, after which the session closes', async () => {
    const readOnly = path.join(tree, 'node_modules', 'read-only')
    fs.mkdirSync(readOnly)
    fs.writeFileSync(path.join(readOnly, 'pkg.js'), 'ignored')
    fs.chmodSync(readOnly, 0o555)
    const problem = await removeTree(localGitOut, await treeOf(tree))
    expect(problem).toContain(`failed to delete '${tree}': Permission denied`)

    expect(await closingOnThisMac(tree)).not.toBeNull()
    const byHand = problem?.match(/run: (.*)/)?.[1] ?? ''
    execFileSync('/bin/sh', ['-c', byHand])
    expect(fs.existsSync(tree)).toBe(false)
    expect(branches()).toEqual(['main'])
    expect((await treeOf(tree)).folderGone).toBe(true)
  })

  it('a worktree git refuses to remove to keep a new file is reported in git’s words with no command that would delete it', async () => {
    fs.writeFileSync(path.join(tree, 'new.txt'), 'written after the check')
    const problem = await removeTree(localGitOut, await treeOf(tree))
    expect(problem).toContain('contains modified or untracked files')
    expect(problem).not.toContain('rm -rf')
    expect(fs.existsSync(path.join(tree, 'new.txt'))).toBe(true)
  })

  it('a commit another local branch also holds loses nothing, though no remote has it', async () => {
    commit(tree, 'merged.txt', 'merged into main, never pushed')
    git(repo, 'merge', '-q', '--ff-only', 'worktree-run-1')
    expect(await textLeft(localGitOut, await treeOf(tree))).toEqual([])
  })

  it('names an uncommitted change and a new file, and a commit that is on no other branch and no remote branch', async () => {
    commit(tree, 'local.txt', 'never pushed')
    fs.writeFileSync(path.join(tree, '.gitignore'), 'changed\n')
    fs.writeFileSync(path.join(tree, 'new.txt'), 'untracked')
    const left = await textLeft(localGitOut, await treeOf(tree))
    expect(left).toHaveLength(2)
    expect(left[0]).toContain('.gitignore')
    expect(left[0]).toContain('new.txt')
    expect(left[1]).toContain('local.txt')
  })

  it('counts a commit left on the worktree branch after switching to another branch', async () => {
    commit(tree, 'stray.txt', 'on worktree-run-1 only')
    git(tree, 'switch', '-q', '--detach', 'main')
    const left = await textLeft(localGitOut, await treeOf(tree))
    expect(left.join('\n')).toContain('stray.txt')
  })

  describe('after its pull request was squash-merged and the pruned fetch dropped the deleted remote branch', () => {
    function squashMergedAndPruned(): string {
      commit(tree, 'feat.txt', 'one')
      commit(tree, 'feat.txt', 'two')
      git(tree, 'push', '-q', 'origin', 'worktree-run-1')
      const tip = git(tree, 'rev-parse', 'HEAD')
      git(repo, 'merge', '-q', '--squash', 'worktree-run-1')
      git(repo, 'commit', '-q', '-m', 'feat (#1)')
      git(repo, 'push', '-q', 'origin', 'main')
      git(repo, 'push', '-q', 'origin', '--delete', 'worktree-run-1')
      git(tree, 'fetch', '-q', '--prune')
      return tip
    }

    it('loses nothing when GitHub has a merged pull request whose head is the branch tip, whatever other heads this repo never saw', async () => {
      const tip = squashMergedAndPruned()
      const asked: string[] = []
      const merged = async (_dir: string, branch: string): Promise<string[]> => {
        asked.push(branch)
        return branch === 'worktree-run-1' ? ['f'.repeat(40), tip] : []
      }
      expect(await textLeft(localGitOut, await treeOf(tree), merged)).toEqual([])
      expect(asked).toEqual(['worktree-run-1'])
    })

    it('still names a commit made after the merge, which no pull request holds', async () => {
      const tip = squashMergedAndPruned()
      commit(tree, 'after.txt', 'after the merge')
      const left = await textLeft(localGitOut, await treeOf(tree), async () => [tip])
      expect(left).toHaveLength(1)
      expect(left[0]).toContain('after.txt')
      expect(left[0]).not.toContain('feat.txt')
    })

    it('keeps the worktree when GitHub cannot be asked, and says pushing would only bring the deleted branch back', async () => {
      squashMergedAndPruned()
      const left = await textLeft(localGitOut, await treeOf(tree), async () => null)
      expect(left).toHaveLength(1)
      expect(left[0]).toContain('feat.txt')
      expect(left[0]).toContain('pushing would only bring back the branch GitHub deleted')
    })
  })

  it('the full text of what is left, pinned so that moving it changes no character', async () => {
    commit(tree, 'local.txt', 'never pushed')
    fs.writeFileSync(path.join(tree, 'new.txt'), 'untracked')
    const masked = (left: string[]) =>
      left
        .join('\n---\n')
        .replaceAll(directory, '<dir>')
        .replace(/^[0-9a-f]{7,} /gm, '<sha> ')
    const noLog: GitOut = (dir, args, ...rest) =>
      args[0] === 'log' ? Promise.resolve(null) : localGitOut(dir, args, ...rest)
    const lines = [
      masked(await textLeft(localGitOut, await treeOf(tree))),
      masked(await textLeft(localGitOut, await treeOf(tree), async () => null)),
      masked(await textLeft(noLog, await treeOf(tree))),
      masked(await textLeft(localGitOut, { ...(await treeOf(tree)), gitFileGone: true }))
    ]
    await expect(lines.join('\n===\n') + '\n').toMatchFileSnapshot('./session-close-text/left.txt')
  })

  it('a session in the repository itself has no worktree to remove', async () => {
    expect(await closingOnThisMac(repo)).toBeNull()
  })

  it('a session in a repository of its own inside a worktree folder has no worktree to remove: that worktree is not its own', async () => {
    fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), 'vendor/\n')
    const clone = path.join(tree, 'vendor', 'lib')
    git(repo, 'clone', '-q', path.join(directory, 'origin.git'), clone)
    expect(await closingOnThisMac(clone)).toBeNull()
  })

  it.each([
    ['empty', () => {}],
    ['holding a file', () => fs.writeFileSync(path.join(tree, 'left.log'), 'left')]
  ])(
    'a leftover folder, %s, at the path of a worktree git already dropped does not stop the close, and is no worktree to remove',
    async (_what, fill) => {
      git(repo, 'worktree', 'remove', '--force', '--force', tree)
      fs.mkdirSync(tree)
      fill()
      expect(await closingOnThisMac(tree)).toBeNull()
    }
  )

  it('a worktree under a folder nobody may search stops the close, as it may still be there: git could not read it', async () => {
    const above = path.dirname(tree)
    fs.chmodSync(above, 0o000)
    try {
      expect(await textLeft(localGitOut, await treeOf(tree))).toEqual([
        `git could not read ${tree}.`
      ])
    } finally {
      fs.chmodSync(above, 0o755)
    }
  })

  it('a whole project folder out of reach stops the close on a machine, as git can no longer read the repository the worktree belongs to', async () => {
    fs.renameSync(repo, path.join(directory, 'disk not mounted'))
    const closing = (await closingTree(localGitOut, run(), isGone))!
    expect(await textLeft(localGitOut, closing)).toEqual([`git could not read ${tree}.`])
    expect((await tidyTree(localGitOut, run(), isGone)).kept).toEqual([
      `git could not read ${tree}.`
    ])
  })

  it('a session on this Mac whose whole project folder is gone still closes, with no worktree to remove', async () => {
    fs.rmSync(repo, { recursive: true })
    expect(await closingOnThisMac(tree)).toBeNull()
  })

  const ON_ANOTHER_BRANCH = ['checkout', '-q', '-b', 'fix/1-thing']
  const ON_NO_BRANCH = ['checkout', '-q', '--detach']
  const treeThroughALink = (): string => {
    const link = path.join(directory, 'link to repo')
    fs.symlinkSync(repo, link)
    return path.join(link, '.claude', 'worktrees', 'run-1')
  }

  it.each([
    ['on another branch', '', ON_ANOTHER_BRANCH, ['fix/1-thing'], () => tree],
    ['on no branch', '', ON_NO_BRANCH, [], () => tree],
    [
      'on another branch',
      ' of a project reached through a link',
      ON_ANOTHER_BRANCH,
      ['fix/1-thing'],
      treeThroughALink
    ],
    ['on no branch', ' of a project reached through a link', ON_NO_BRANCH, [], treeThroughALink]
  ])(
    'commits made %s in a worktree%s whose folder was deleted without telling git are listed as what stays, and nothing that holds them is deleted',
    async (_where, _reached, checkout, itsBranch, asItsSessionNamesIt) => {
      git(tree, ...checkout)
      commit(tree, 'only-here.txt', 'never pushed')
      const tip = git(tree, 'rev-parse', 'HEAD')
      fs.rmSync(tree, { recursive: true })
      const closing = await treeOf(asItsSessionNamesIt())
      expect(await textLeft(localGitOut, closing)).toEqual([])
      const { removed, kept } = await tidyBranchesOfAGoneTree(localGitOut, closing)
      expect(removed).toBe(false)
      expect(kept.join('\n')).toContain('only-here.txt')
      expect(branches()).toEqual([...itsBranch, 'main', 'worktree-run-1'])
      expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(tip)
    }
  )

  it('a worktree git already dropped does not stop the close in a project folder that holds a bare repository and its worktrees', async () => {
    git(repo, 'worktree', 'remove', '--force', '--force', tree)
    fs.renameSync(path.join(repo, '.git'), path.join(repo, '.bare'))
    fs.writeFileSync(path.join(repo, '.git'), 'gitdir: ./.bare\n')
    git(repo, 'config', 'core.bare', 'true')
    expect(await tidyTree(localGitOut, run(), isGone)).toEqual({ removed: true, kept: [] })
    expect(branches()).toEqual(['main'])
  })

  const anotherWorktree = (): string => {
    const other = path.join(directory, 'other')
    git(repo, 'worktree', 'add', '-q', '--detach', other)
    return other
  }

  it.each([
    [
      'a folder inside the repository',
      () => {
        const folder = path.join(repo, 'packages')
        fs.mkdirSync(folder)
        return folder
      }
    ],
    ['another worktree of the repository', anotherWorktree],
    [
      'another worktree of the repository, reached through a link',
      () => {
        const link = path.join(directory, 'link to other')
        fs.symlinkSync(anotherWorktree(), link)
        return link
      }
    ]
  ])(
    'a gone worktree of a workspace that is %s is never taken for the repository’s own worktree of the same name',
    async (_workspace, makeWorkspace) => {
      git(tree, 'checkout', '-q', '--detach')
      commit(tree, 'only-here.txt', 'never pushed')
      git(repo, 'branch', '-D', 'worktree-run-1')
      fs.rmSync(tree, { recursive: true })
      const root = makeWorkspace()
      const treeRoot = path.join(root, '.claude', 'worktrees', 'run-1')
      expect(
        await tidyTree(localGitOut, { root, treeRoot, worktreeName: 'run-1' }, isGone)
      ).toEqual({ removed: false, kept: [] })
    }
  )

  describe.each([
    {
      question: 'its list of worktrees',
      asks: (args: string[]) => args[0] === 'worktree' && args[1] === 'list',
      leaveCommitsAndNoFolder: () => {
        git(tree, 'checkout', '-q', '--detach')
        commit(tree, 'only-here.txt', 'never pushed')
        fs.rmSync(tree, { recursive: true })
      }
    },
    {
      question: 'whether the branch is there',
      asks: (args: string[]) => args.some((a) => a.endsWith('worktree-run-1')),
      leaveCommitsAndNoFolder: () => {
        commit(tree, 'only-here.txt', 'never pushed')
        git(repo, 'worktree', 'remove', '--force', '--force', tree)
      }
    }
  ])(
    'a worktree whose folder is gone, when git once gives no answer to $question',
    ({ asks, leaveCommitsAndNoFolder }) => {
      let unanswered: number
      const givesNoAnswerOnce: GitOut = async (dir, args, ...more) =>
        asks(args) && unanswered++ === 0 ? null : localGitOut(dir, args, ...more)

      beforeEach(() => {
        unanswered = 0
        leaveCommitsAndNoFolder()
      })

      it('stops the close: git could not read it', async () => {
        const closing = (await closingTree(givesNoAnswerOnce, run(), isGone))!
        expect(unanswered).toBeGreaterThan(0)
        expect(closing.folderGone).toBeUndefined()
        expect(await textLeft(givesNoAnswerOnce, closing)).toEqual([`git could not read ${tree}.`])
      })

      it('is not tidied away, nor said to be', async () => {
        const { removed, kept } = await tidyTree(givesNoAnswerOnce, run(), isGone)
        expect(unanswered).toBeGreaterThan(0)
        expect(branches()).toEqual(['main', 'worktree-run-1'])
        expect(removed).toBe(false)
        expect(kept).not.toEqual([])
      })
    }
  )

  it.each([
    ['with git worktree move', (to: string) => void git(repo, 'worktree', 'move', tree, to)],
    ['with a plain mv git was not told about', (to: string) => fs.renameSync(tree, to)]
  ])(
    'a worktree moved elsewhere %s leaves nothing that stops the close, and stays whole there: its branch, named as kept, its files, and git still works in it',
    async (_how, move) => {
      git(repo, 'worktree', 'unlock', tree)
      fs.writeFileSync(path.join(tree, 'draft.md'), 'not committed')
      const moved = path.join(directory, 'moved')
      move(moved)
      const closing = await treeOf(tree)
      expect(await textLeft(localGitOut, closing)).toEqual([])
      const { removed, kept } = await tidyBranchesOfAGoneTree(localGitOut, closing)
      expect(removed).toBe(false)
      expect(kept.join('\n')).toContain('worktree-run-1')
      expect(git(moved, 'branch', '--show-current')).toBe('worktree-run-1')
      expect(git(moved, 'log', '--format=%s')).toBe('.gitignore')
      expect(git(moved, 'status', '--porcelain')).toBe('?? draft.md')
    }
  )
})

describe('tidying a scheduled run’s folder (#22)', () => {
  function removeFolderKeepingBranch(): void {
    git(repo, 'worktree', 'unlock', tree)
    git(repo, 'worktree', 'remove', '--force', tree)
  }

  it('removes a clean, locked folder and its branch', async () => {
    expect(await tidyTree(localGitOut, run(), isGone)).toEqual({ removed: true, kept: [] })
    expect(fs.existsSync(tree)).toBe(false)
    expect(branches()).toEqual(['main'])
  })

  it('keeps a folder with an uncommitted file, and says so', async () => {
    fs.writeFileSync(path.join(tree, 'report.md'), 'draft')
    const r = await tidyTree(localGitOut, run(), isGone)
    expect(r.removed).toBe(false)
    expect(r.kept[0]).toMatch(/^Changes not committed:\n.*report\.md/)
    expect(fs.existsSync(tree)).toBe(true)
  })

  function removalCutOffHalfWay(): void {
    fs.rmSync(path.join(tree, 'node_modules'), { recursive: true })
    fs.rmSync(path.join(tree, '.gitignore'))
  }

  it('removes a folder whose removal was cut off half way, as its only changes are deleted files and HEAD still holds them (#696)', async () => {
    removalCutOffHalfWay()
    expect(await tidyTree(localGitOut, run(), isGone)).toEqual({ removed: true, kept: [] })
    expect(fs.existsSync(tree)).toBe(false)
    expect(branches()).toEqual(['main'])
  })

  it('keeps a half-deleted folder that also holds a new file, and names both', async () => {
    removalCutOffHalfWay()
    fs.writeFileSync(path.join(tree, 'report.md'), 'draft')
    const r = await tidyTree(localGitOut, run(), isGone)
    expect(r.removed).toBe(false)
    expect(r.kept).toEqual(['Changes not committed:\n D .gitignore\n?? report.md'])
    expect(fs.existsSync(tree)).toBe(true)
  })

  it('removes a folder whose removal was cut off after its .git file went, though git there reads the parent checkout (#1012)', async () => {
    removalCutOffHalfWay()
    fs.rmSync(path.join(tree, '.git'))
    fs.writeFileSync(path.join(repo, 'parent-draft.md'), 'not the run’s')
    expect(await tidyTree(localGitOut, run(), isGone)).toEqual({ removed: true, kept: [] })
    expect(fs.existsSync(tree)).toBe(false)
    expect(branches()).toEqual(['main'])
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain('run-1')
  })

  it('keeps a folder whose .git file and registration are both gone, naming neither the parent’s changes nor its branch', async () => {
    removalCutOffHalfWay()
    fs.rmSync(path.join(tree, '.git'))
    fs.rmSync(path.join(repo, '.git', 'worktrees', 'run-1'), { recursive: true })
    fs.writeFileSync(path.join(repo, 'parent-draft.md'), 'not the run’s')
    expect(await tidyTree(localGitOut, run(), isGone)).toEqual({
      removed: false,
      kept: [`git could not read ${tree}: its .git file is gone.`]
    })
    expect(fs.existsSync(tree)).toBe(true)
    expect(branches()).toEqual(['main', 'worktree-run-1'])
  })

  it('names the run’s own deleted files, not the parent’s, when closing a run whose .git file went', async () => {
    removalCutOffHalfWay()
    fs.rmSync(path.join(tree, '.git'))
    fs.writeFileSync(path.join(repo, 'parent-draft.md'), 'not the run’s')
    const closing = await closingTree(localGitOut, run(), isGone)
    expect(closing?.branches).toEqual(['worktree-run-1'])
    expect(await textLeft(localGitOut, closing!)).toEqual(['Changes not committed:\n D .gitignore'])
  })

  it('still names a deleted file when a session is closed, outside the tidy', async () => {
    removalCutOffHalfWay()
    const left = await textLeft(localGitOut, await treeOf(tree))
    expect(left).toEqual(['Changes not committed:\n D .gitignore'])
  })

  it('deletes the branch a folder removed by hand left behind', async () => {
    removeFolderKeepingBranch()
    expect(await tidyTree(localGitOut, run(), isGone)).toEqual({ removed: true, kept: [] })
    expect(branches()).toEqual(['main'])
  })

  it('keeps the branch a folder removed by hand left behind when it holds a commit no other branch has, so the row can still rebuild the run', async () => {
    commit(tree, 'only-here.txt', 'never pushed')
    removeFolderKeepingBranch()
    const r = await tidyTree(localGitOut, run(), isGone)
    expect(r.removed).toBe(false)
    expect(r.kept[0]).toContain('only-here.txt')
    expect(branches()).toEqual(['main', 'worktree-run-1'])
  })

  it('deletes the branch a folder removed by hand left behind when a merged pull request holds its commits', async () => {
    commit(tree, 'squashed.txt', 'merged on GitHub as one commit')
    const tip = git(tree, 'rev-parse', 'HEAD')
    removeFolderKeepingBranch()
    const merged = async (): Promise<string[]> => [tip]
    expect(await tidyTree(localGitOut, run(), isGone, merged)).toEqual({
      removed: true,
      kept: []
    })
    expect(branches()).toEqual(['main'])
  })

  it('keeps everything and names the problem when the machine cannot be asked: one out of reach is said to be so, and one whose shared connection is full is said to have too many tabs on it, never to be out of reach', async () => {
    const unreachable = async (): Promise<boolean> => {
      throw new Error('ssh: connect to host devbox port 22: Connection refused')
    }
    expect(await tidyTree(localGitOut, run(), unreachable)).toEqual({
      removed: false,
      kept: ['machine unreachable: ssh: connect to host devbox port 22: Connection refused'],
      unreachable: true
    })
    const full = standInMachine('devbox', { run: () => SHARED_CONNECTION_IS_FULL })
    expect(await tidyTree(localGitOut, run(), (dir) => isGone(dir, full))).toEqual({
      removed: false,
      kept: [CONNECTION_FULL_NOTICE],
      unreachable: true
    })
    expect(fs.existsSync(tree)).toBe(true)
  })

  it('reads "removed" when git fails because another remover took the folder first', async () => {
    const anotherRemoverWins: GitOut = async (dir, args, timeoutMs) => {
      if (args[0] === 'worktree' && args[1] === 'remove') {
        fs.rmSync(tree, { recursive: true, force: true })
        return null
      }
      return localGitOut(dir, args, timeoutMs)
    }
    expect(await tidyTree(anotherRemoverWins, run(), isGone)).toEqual({ removed: true, kept: [] })
  })
})
