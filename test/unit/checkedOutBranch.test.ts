import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkedOutBranchOf, repoOfFolder } from '../../src/main/checkedOutBranch'
import { THIS_MAC } from '../../src/main/sessionWorktrees'

let tmp = ''

const SSH_CONFIG_ALIASES = {
  work: 'github.com',
  'github-work': 'github.com',
  'github.com-work': 'github.com',
  'github-over-443': 'ssh.github.com',
  forge: 'git.acme.dev'
}

function putAFakeSshFirstOnPath(): void {
  const bin = path.join(tmp, 'bin')
  fs.mkdirSync(bin)
  const aliases = Object.entries(SSH_CONFIG_ALIASES)
    .map(([alias, server]) => `  ${alias}) server=${server} ;;`)
    .join('\n')
  fs.writeFileSync(
    path.join(bin, 'ssh'),
    `#!/bin/sh
[ "$1" = -G ] || exit 255
shift
[ "$1" = -- ] && shift
server=\${1#ssh://}
server=\${server#*@}
server=\${server%%:*}
case $server in
${aliases}
esac
printf 'user git\\nhostname %s\\nport 22\\n' "$server"
`,
    { mode: 0o755 }
  )
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`)
}

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.email=t@koloft.test', '-c', 'user.name=t', ...args], {
    cwd,
    stdio: 'pipe'
  })
}

function gitStopsOnAConflict(cwd: string, ...args: string[]): void {
  expect(() => git(cwd, ...args)).toThrow()
}

function commit(dir: string, text: string): void {
  fs.writeFileSync(path.join(dir, 'file.txt'), text)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', text)
}

function repoOn(branch: string, remote?: string, remoteName = 'origin'): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'repo-'))
  git(dir, 'init', '-q', '-b', 'main')
  commit(dir, 'first')
  if (branch !== 'main') git(dir, 'checkout', '-q', '-b', branch)
  if (remote) git(dir, 'remote', 'add', remoteName, remote)
  return dir
}

const inLowerCase = (found: Awaited<ReturnType<typeof checkedOutBranchOf>>) =>
  found && { ...found, repo: found.repo.toLowerCase() }

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'checked-out-branch-'))
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  putAFakeSshFirstOnPath()
})

afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('which branch of which repository a folder has checked out', () => {
  it.each([
    'https://github.com/acme/shop.git',
    'https://github.com/acme/shop/',
    'https://someone:secret@github.com/acme/shop.git',
    'https://GitHub.com/Acme/Shop',
    'https://www.github.com/acme/shop',
    'git@github.com:acme/shop.git',
    'ssh://git@github.com/acme/shop.git',
    'ssh://git@ssh.github.com:443/acme/shop.git',
    'work:acme/shop.git',
    'git@github-work:acme/shop.git',
    'ssh://git@github-work/acme/shop.git',
    'git@github-over-443:acme/shop.git',
    'git@github.com-work:acme/shop.git'
  ])('a remote written %s is github.com/acme/shop', async (remote) => {
    expect(inLowerCase(await checkedOutBranchOf(repoOn('fix/login', remote), THIS_MAC))).toEqual({
      repo: 'github.com/acme/shop',
      name: 'fix/login'
    })
  })

  it.each([
    'https://git.acme.dev/acme/shop.git',
    'ssh://git@git.acme.dev:2222/acme/shop.git',
    'git@forge:acme/shop.git'
  ])(
    'acme/shop on a company server, written %s, is that server’s repository, not GitHub’s',
    async (remote) => {
      expect(await checkedOutBranchOf(repoOn('fix/login', remote), THIS_MAC)).toEqual({
        repo: 'git.acme.dev/acme/shop',
        name: 'fix/login'
      })
    }
  )

  it('a repository whose only remote is not called origin is known by that remote', async () => {
    const dir = repoOn('fix/login', 'git@github.com:acme/shop.git', 'gh')
    expect(await checkedOutBranchOf(dir, THIS_MAC)).toEqual({
      repo: 'github.com/acme/shop',
      name: 'fix/login'
    })
  })

  it.each(['--merge', '--apply'])(
    'in the middle of a rebase (%s) a folder and a linked worktree are still on the branch being rebased',
    async (kind) => {
      const root = repoOn('main', 'https://github.com/acme/shop.git')
      const tree = path.join(tmp, `tree${kind}`)
      git(root, 'worktree', 'add', '-q', '-b', 'fix/in-a-tree', tree)
      commit(tree, 'the worktree says')
      git(root, 'checkout', '-q', '-b', 'fix/in-the-root')
      commit(root, 'the root says')
      git(root, 'branch', '-f', 'moved-on', 'main')
      const other = path.join(tmp, `other${kind}`)
      git(root, 'worktree', 'add', '-q', other, 'moved-on')
      commit(other, 'someone else says')

      for (const [dir, name] of [
        [root, 'fix/in-the-root'],
        [tree, 'fix/in-a-tree']
      ]) {
        gitStopsOnAConflict(dir, 'rebase', kind, 'moved-on')
        expect(await checkedOutBranchOf(dir, THIS_MAC)).toEqual({
          repo: 'github.com/acme/shop',
          name
        })
      }
    }
  )

  const SHOP = 'https://github.com/acme/shop.git'
  const FORK = 'https://github.com/dana-lee/shop.git'
  const IN_THE_SHOP = 'github.com/acme/shop'
  const IN_THE_FORK = 'github.com/dana-lee/shop'

  function atAnAddress(dir: string, remote: string, address: string, doing: () => void): void {
    const server = path.join(tmp, `server-of-${remote}`)
    if (!fs.existsSync(server)) git(tmp, 'init', '-q', '--bare', '-b', 'main', server)
    git(dir, 'remote', 'set-url', remote, server)
    doing()
    git(dir, 'remote', 'set-url', remote, address)
  }

  const push = (dir: string, remote: string, address: string, ...args: string[]): void =>
    atAnAddress(dir, remote, address, () => git(dir, 'push', '-q', ...args))

  function theOwnersClone(): string {
    const dir = repoOn('main', SHOP)
    push(dir, 'origin', SHOP, '-u', 'origin', 'main')
    git(dir, 'remote', 'set-head', 'origin', 'main')
    return dir
  }

  const branchConfig = (dir: string, branch: string, config: Record<string, string>): void => {
    for (const [key, value] of Object.entries(config))
      git(dir, 'config', `branch.${branch}.${key}`, value)
  }

  it.each<[string, (dir: string) => void, { repo: string; name: string }]>([
    [
      'pushed under another name is on that name',
      (dir) => {
        git(dir, 'checkout', '-q', '-b', 'mine')
        push(dir, 'origin', SHOP, '-u', 'origin', 'mine:fix/login')
      },
      { repo: IN_THE_SHOP, name: 'fix/login' }
    ],
    [
      'pushed to the owner’s fork is on the fork’s branch',
      (dir) => {
        git(dir, 'checkout', '-q', '-b', 'fix/login')
        git(dir, 'remote', 'add', 'fork', FORK)
        push(dir, 'fork', FORK, '-u', 'fork', 'fix/login')
      },
      { repo: IN_THE_FORK, name: 'fix/login' }
    ],
    [
      'that follows the main branch and is pushed to a fork, where every push goes, is on the fork’s branch',
      (dir) => {
        git(dir, 'remote', 'add', 'fork', FORK)
        git(dir, 'config', 'remote.pushDefault', 'fork')
        git(dir, 'checkout', '-q', '-b', 'fix/login', '--track', 'origin/main')
        push(dir, 'fork', FORK, 'fork', 'fix/login')
      },
      { repo: IN_THE_FORK, name: 'fix/login' }
    ],
    [
      'that gh checked out from a fork it may push to is on the fork’s branch',
      (dir) => {
        git(dir, 'checkout', '-q', '-b', 'fix/login')
        branchConfig(dir, 'fix/login', {
          remote: FORK,
          pushRemote: FORK,
          merge: 'refs/heads/fix/login'
        })
      },
      { repo: IN_THE_FORK, name: 'fix/login' }
    ],
    [
      'that gh checked out from the main branch of a fork, and so named after its owner, is on the fork’s main branch',
      (dir) => {
        git(dir, 'checkout', '-q', '-b', 'dana-lee/main')
        branchConfig(dir, 'dana-lee/main', {
          remote: FORK,
          pushRemote: FORK,
          merge: 'refs/heads/main'
        })
      },
      { repo: IN_THE_FORK, name: 'main' }
    ],
    [
      'that gh checked out from a fork it may not push to is on that pull request',
      (dir) => {
        git(dir, 'checkout', '-q', '-b', 'fix/login')
        branchConfig(dir, 'fix/login', {
          remote: 'origin',
          pushRemote: 'origin',
          merge: 'refs/pull/398/head'
        })
      },
      { repo: IN_THE_SHOP, name: 'pr-398' }
    ],
    [
      'that only follows another branch of this computer is on its own name',
      (dir) => git(dir, 'checkout', '-q', '--track', '-b', 'fix/login', 'main'),
      { repo: IN_THE_SHOP, name: 'fix/login' }
    ]
  ])('a branch %s', async (_, make, where) => {
    const dir = theOwnersClone()
    make(dir)
    expect(await checkedOutBranchOf(dir, THIS_MAC)).toEqual(where)
  })

  it.each([
    ['a clone, which knows the main branch of its server', theOwnersClone],
    [
      'a repository made on this computer and pushed later, which does not',
      () => {
        const dir = repoOn('main', SHOP)
        push(dir, 'origin', SHOP, '-u', 'origin', 'main')
        return dir
      }
    ]
  ])(
    'a new branch that only follows the main branch is not on main, in %s',
    async (_, repository) => {
      const tree = path.join(tmp, 'new-tree')
      git(repository(), 'worktree', 'add', '-q', '-b', 'fix/login', tree, 'origin/main')
      expect(await checkedOutBranchOf(tree, THIS_MAC)).toEqual({
        repo: IN_THE_SHOP,
        name: 'fix/login'
      })
    }
  )

  it('a new branch cut from someone’s pull request branch is its own branch, also once renamed, until it is pushed under another name', async () => {
    const root = theOwnersClone()
    git(root, 'branch', 'feature-x')
    push(root, 'origin', SHOP, 'origin', 'feature-x')
    const tree = path.join(tmp, 'new-tree')
    git(root, 'worktree', 'add', '-q', '-b', 'my-fix', tree, 'origin/feature-x')
    expect(await checkedOutBranchOf(tree, THIS_MAC)).toEqual({ repo: IN_THE_SHOP, name: 'my-fix' })

    git(tree, 'branch', '-m', 'better-fix')
    expect(await checkedOutBranchOf(tree, THIS_MAC)).toEqual({
      repo: IN_THE_SHOP,
      name: 'better-fix'
    })

    push(tree, 'origin', SHOP, '-u', 'origin', 'better-fix:fix/logout')
    expect(await checkedOutBranchOf(tree, THIS_MAC)).toEqual({
      repo: IN_THE_SHOP,
      name: 'fix/logout'
    })
  })

  it('a folder on no branch, with no remote, that is no repository, or that is gone is on nothing', async () => {
    const detached = repoOn('fix/login', 'https://github.com/acme/shop.git')
    git(detached, 'checkout', '-q', '--detach')
    const plain = path.join(tmp, 'plain')
    fs.mkdirSync(plain)
    for (const dir of [detached, repoOn('fix/login'), plain, path.join(tmp, 'gone')])
      expect(await checkedOutBranchOf(dir, THIS_MAC), dir).toBeNull()
  })
})

describe('which repository a folder holds', () => {
  it.each([
    ['https://github.com/acme/shop.git', 'github.com/acme/shop'],
    ['git@github-work:acme/shop.git', 'github.com/acme/shop'],
    ['git@forge:acme/shop.git', 'git.acme.dev/acme/shop']
  ])('with the remote %s it is %s, on any branch and on none', async (remote, repo) => {
    const dir = repoOn('fix/login', remote)
    git(dir, 'remote', 'add', 'fork', 'https://github.com/dana-lee/shop.git')
    git(dir, 'config', 'remote.pushDefault', 'fork')
    expect(await repoOfFolder(dir, THIS_MAC)).toBe(repo)
    git(dir, 'checkout', '-q', '--detach')
    expect(await repoOfFolder(dir, THIS_MAC)).toBe(repo)
  })

  it('without a remote, or gone, it holds none; when its machine does not answer that is not known', async () => {
    for (const dir of [repoOn('main'), path.join(tmp, 'gone')])
      expect(await repoOfFolder(dir, THIS_MAC), dir).toBeNull()
    expect(await repoOfFolder(tmp, { ...THIS_MAC, runScript: async () => null })).toBeUndefined()
  })
})
