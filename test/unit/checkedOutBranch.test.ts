import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as asked from '../../src/main/checkedOutBranch'
import { THIS_MAC, type ScriptRunner } from '../../src/main/sessionWorktrees'

const ACCOUNTS: asked.AccountOnAServer[] = [
  { platform: 'github', host: 'github.com', login: 'sam-work' },
  { platform: 'github', host: 'github.com', login: 'sam-home' },
  { platform: 'ghes', host: 'git.acme.com', login: 'sam-work' },
  { platform: 'gitlab', host: 'gitlab.com', login: 'sam-lab' }
]
const checkedOutBranchOf = (dir: string, machine: ScriptRunner) =>
  asked.checkedOutBranchOf(dir, machine, ACCOUNTS)
const repositoriesInFolder = (dir: string, machine: ScriptRunner) =>
  asked.repositoriesInFolder(dir, machine, ACCOUNTS)

let tmp = ''

const SSH_CONFIG_ALIASES = {
  work: 'github.com',
  'github-work': 'github.com',
  'github.com-work': 'github.com',
  'github-over-443': 'ssh.github.com',
  forge: 'git.acme.dev',
  'git.acme.com': '10.0.0.5'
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

function repoOn(branch: string, remote?: string): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'repo-'))
  git(dir, 'init', '-q', '-b', 'main')
  commit(dir, 'first')
  if (branch !== 'main') git(dir, 'checkout', '-q', '-b', branch)
  if (remote) git(dir, 'remote', 'add', 'origin', remote)
  return dir
}

function cloneOf(remotes: Record<string, string>, pushDefault?: string): string {
  const dir = repoOn('fix/login')
  for (const [name, url] of Object.entries(remotes)) git(dir, 'remote', 'add', name, url)
  if (pushDefault) git(dir, 'config', 'remote.pushDefault', pushDefault)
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
    'git@github.com-work:acme/shop.git',
    'git@github.com:/acme/shop.git',
    'work:/acme/shop.git'
  ])('a remote written %s is github.com/acme/shop', async (remote) => {
    expect(inLowerCase(await checkedOutBranchOf(repoOn('fix/login', remote), THIS_MAC))).toEqual({
      repo: 'github.com/acme/shop',
      name: 'fix/login'
    })
  })

  it.each([
    ['https://git.acme.dev/acme/shop.git', 'git.acme.dev'],
    ['ssh://git@git.acme.dev:2222/acme/shop.git', 'git.acme.dev'],
    ['git@forge:acme/shop.git', 'git.acme.dev'],
    ['git@git.acme.com:acme/shop.git', 'git.acme.com'],
    ['ssh://git@git.acme.com:2222/acme/shop.git', 'git.acme.com']
  ])(
    'acme/shop on a company server, written %s, is a repository of %s, not of GitHub, nor of the address the SSH settings send it to',
    async (remote, server) => {
      expect(await checkedOutBranchOf(repoOn('fix/login', remote), THIS_MAC)).toEqual({
        repo: `${server}/acme/shop`,
        name: 'fix/login'
      })
    }
  )

  it.each<[string, Record<string, string>, string | undefined]>([
    [
      'its only remote, whatever it is called',
      { upstream: 'git@github.com:acme/shop.git' },
      'github.com/acme/shop'
    ],
    [
      'my own copy among several',
      {
        mine: 'git@github.com:sam-work/shop.git',
        acme: 'https://github.com/acme/shop.git'
      },
      'github.com/sam-work/shop'
    ],
    [
      'none of several that are not mine',
      { kim: 'https://github.com/kim-fox/shop.git', lee: 'https://github.com/lee-ray/shop.git' },
      undefined
    ]
  ])(
    'a branch that was never pushed, in a repository with no remote called origin, is known by %s',
    async (_, remotes, repo) => {
      expect(await checkedOutBranchOf(cloneOf(remotes), THIS_MAC)).toEqual(
        repo ? { repo, name: 'fix/login' } : null
      )
    }
  )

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
        commit(dir, 'give the login branch: a name')
        push(dir, 'origin', SHOP, '-u', 'origin', 'mine:fix/login')
      },
      { repo: IN_THE_SHOP, name: 'fix/login' }
    ],
    [
      'whose work was moved onto the newest main branch and then pushed under another name is on that name',
      (dir) => {
        git(dir, 'checkout', '-q', '-b', 'mine')
        git(dir, 'commit', '-q', '--allow-empty', '-m', 'my own work')
        git(dir, 'checkout', '-q', 'main')
        commit(dir, 'main moved on')
        git(dir, 'checkout', '-q', 'mine')
        git(dir, 'rebase', '-q', 'main')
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

    commit(tree, 'my own work')
    push(tree, 'origin', SHOP, '-u', 'origin', 'better-fix:fix/logout')
    expect(await checkedOutBranchOf(tree, THIS_MAC)).toEqual({
      repo: IN_THE_SHOP,
      name: 'fix/logout'
    })
  })

  function somebodyPushes(dir: string, branch: string, text: string): void {
    const theirs = fs.mkdtempSync(path.join(tmp, 'theirs-'))
    git(theirs, 'clone', '-q', path.join(tmp, 'server-of-origin'), '.')
    git(theirs, 'checkout', '-q', '-B', branch)
    commit(theirs, text)
    git(theirs, 'push', '-q', 'origin', branch)
    atAnAddress(dir, 'origin', SHOP, () => git(dir, 'fetch', '-q'))
  }

  const pullsWhatTheOwnerPushedOnDevelop = (dir: string): void => {
    git(dir, 'checkout', '-q', '-b', 'fix/login', '--track', 'origin/develop')
    git(dir, 'checkout', '-q', 'develop')
    commit(dir, 'one more from the owner')
    push(dir, 'origin', SHOP, 'origin', 'develop')
    git(dir, 'checkout', '-q', 'fix/login')
    atAnAddress(dir, 'origin', SHOP, () => git(dir, 'pull', '-q', '--ff-only'))
  }

  it.each<[string, (dir: string) => void]>([
    [
      'checkout --track',
      (dir) => git(dir, 'checkout', '-q', '-b', 'fix/login', '--track', 'origin/develop')
    ],
    ['switch', (dir) => git(dir, 'switch', '-q', '-c', 'fix/login', 'origin/develop')],
    [
      'branch',
      (dir) => {
        git(dir, 'branch', '-q', 'fix/login', 'origin/develop')
        git(dir, 'checkout', '-q', 'fix/login')
      }
    ],
    [
      'the local develop, told later what to follow',
      (dir) => {
        git(dir, 'checkout', '-q', '-b', 'fix/login', 'develop')
        git(dir, 'branch', '-q', '--set-upstream-to', 'origin/develop')
      }
    ],
    ['checkout, then a pull of what the owner pushed on develop', pullsWhatTheOwnerPushedOnDevelop],
    [
      'checkout, then a reset to it',
      (dir) => {
        git(dir, 'checkout', '-q', '-b', 'fix/login', '--track', 'origin/main')
        git(dir, 'branch', '-q', '--set-upstream-to', 'origin/develop')
        git(dir, 'reset', '-q', '--hard', 'origin/develop')
      }
    ]
  ])(
    'new work cut from a shared branch the owner pushed to before, by %s, is not on that branch',
    async (_, cut) => {
      const dir = theOwnersClone()
      git(dir, 'checkout', '-q', '-b', 'develop')
      commit(dir, 'from the owner')
      push(dir, 'origin', SHOP, '-u', 'origin', 'develop')
      cut(dir)
      const itsOwn = { repo: IN_THE_SHOP, name: 'fix/login' }
      expect(await checkedOutBranchOf(dir, THIS_MAC), 'nothing done yet').toEqual(itsOwn)
      commit(dir, 'new work')
      expect(await checkedOutBranchOf(dir, THIS_MAC), 'with work of its own').toEqual(itsOwn)
      branchConfig(dir, 'fix/login', { pushRemote: 'origin' })
      expect(await checkedOutBranchOf(dir, THIS_MAC), 'with a pushRemote').toEqual(itsOwn)
    }
  )

  it('new work in a worktree cut from a shared branch that others push to is not on that branch', async () => {
    const root = theOwnersClone()
    somebodyPushes(root, 'develop', 'from somebody else')
    const tree = path.join(tmp, 'new-tree')
    git(root, 'worktree', 'add', '-q', '-b', 'fix/login', tree, 'origin/develop')
    commit(tree, 'new work')
    branchConfig(root, 'fix/login', { pushRemote: 'origin' })
    expect(await checkedOutBranchOf(tree, THIS_MAC)).toEqual({
      repo: IN_THE_SHOP,
      name: 'fix/login'
    })
  })

  it.each<[string, (dir: string) => string, string]>([
    [
      'a branch checked out from the shop',
      (dir) => {
        somebodyPushes(dir, 'fix/login', 'from somebody else')
        git(dir, 'checkout', '-q', 'fix/login')
        return dir
      },
      'fix/login'
    ],
    [
      'a pull request that Koloft checked out',
      (dir) => {
        git(path.join(tmp, 'server-of-origin'), 'update-ref', 'refs/pull/398/head', 'main')
        atAnAddress(dir, 'origin', SHOP, () =>
          git(dir, 'fetch', '-q', 'origin', 'pull/398/head:pr-398')
        )
        const tree = path.join(tmp, 'pr-398')
        git(dir, 'worktree', 'add', '-q', tree, 'pr-398')
        return tree
      },
      'pr-398'
    ]
  ])(
    'where every push goes to a fork, %s is the shop’s until it is pushed to the fork',
    async (_, checkOut, name) => {
      const root = theOwnersClone()
      git(root, 'remote', 'add', 'fork', FORK)
      git(root, 'config', 'remote.pushDefault', 'fork')
      const dir = checkOut(root)
      commit(dir, 'work of the owner')
      expect(await checkedOutBranchOf(dir, THIS_MAC)).toEqual({ repo: IN_THE_SHOP, name })

      push(dir, 'fork', FORK, 'fork', name)
      expect(await checkedOutBranchOf(dir, THIS_MAC)).toEqual({ repo: IN_THE_FORK, name })
    }
  )

  it('a folder on no branch, with no remote, that is no repository, or that is gone is on nothing', async () => {
    const detached = repoOn('fix/login', 'https://github.com/acme/shop.git')
    git(detached, 'checkout', '-q', '--detach')
    const plain = path.join(tmp, 'plain')
    fs.mkdirSync(plain)
    for (const dir of [detached, repoOn('fix/login'), plain, path.join(tmp, 'gone')])
      expect(await checkedOutBranchOf(dir, THIS_MAC), dir).toBeNull()
  })
})

describe('which repositories a folder holds', () => {
  const itself = (repo: string | null) => [{ folder: '', repo }]

  it.each([
    ['https://github.com/acme/shop.git', 'github.com/acme/shop'],
    ['git@github-work:acme/shop.git', 'github.com/acme/shop'],
    ['git@forge:acme/shop.git', 'git.acme.dev/acme/shop']
  ])('with the remote %s it is %s, on any branch and on none', async (remote, repo) => {
    const dir = repoOn('fix/login', remote)
    git(dir, 'remote', 'add', 'fork', 'https://github.com/sam-work/shop.git')
    git(dir, 'config', 'remote.pushDefault', 'fork')
    expect(await repositoriesInFolder(dir, THIS_MAC)).toEqual(itself(repo))
    git(dir, 'checkout', '-q', '--detach')
    expect(await repositoriesInFolder(dir, THIS_MAC)).toEqual(itself(repo))
  })

  const MINE = 'git@github.com:Sam-Work/shop.git'
  const MINE_TOO = 'https://github.com/sam-home/shop.git'
  const KIMS = 'https://github.com/kim-fox/shop.git'
  const LEES = 'https://github.com/lee-ray/shop.git'
  const THE_ORIGINAL = 'https://github.com/acme/shop.git'
  const ON_HEROKU = 'https://git.heroku.com/shop.git'
  const ON_GITLAB = 'https://gitlab.com/sam-lab/shop.git'

  it.each<[string, Record<string, string>, string | undefined, string]>([
    [
      'my own copy, though pushes go to another one',
      { kim: KIMS, mine: MINE, upstream: THE_ORIGINAL },
      'kim',
      'github.com/Sam-Work/shop'
    ],
    [
      'my own copy on the company server, not one whose owner is only called like me at the start',
      {
        me: 'git@git.acme.com:sam-work/shop.git',
        team: 'git@git.acme.com:sam-work-team/shop.git'
      },
      undefined,
      'git.acme.com/sam-work/shop'
    ],
    [
      'of two copies of mine the one pushes go to',
      { home: MINE_TOO, work: MINE },
      'home',
      'github.com/sam-home/shop'
    ],
    [
      'with none of mine, the one pushes go to',
      { kim: KIMS, lee: LEES, upstream: THE_ORIGINAL },
      'lee',
      'github.com/lee-ray/shop'
    ],
    [
      'my own copy, also where it is the one called upstream',
      { heroku: ON_HEROKU, kim: KIMS, upstream: MINE },
      undefined,
      'github.com/Sam-Work/shop'
    ],
    [
      'the original, where pushes go to it',
      { kim: KIMS, upstream: THE_ORIGINAL },
      'upstream',
      'github.com/acme/shop'
    ],
    [
      'with no other clue, the one that is not called upstream',
      { kim: KIMS, upstream: THE_ORIGINAL },
      undefined,
      'github.com/kim-fox/shop'
    ],
    [
      'the one on GitHub, though I am signed in to the other server too',
      { hub: THE_ORIGINAL, lab: ON_GITLAB },
      undefined,
      'github.com/acme/shop'
    ],
    [
      'the one on GitHub, though pushes go elsewhere',
      { heroku: ON_HEROKU, kim: KIMS },
      'heroku',
      'github.com/kim-fox/shop'
    ],
    [
      'the one on the company’s GitHub server, not the one on a server Koloft knows nothing of',
      { company: 'git@git.acme.com:acme/shop.git', other: 'git@forge:acme/shop.git' },
      undefined,
      'git.acme.com/acme/shop'
    ],
    [
      'the one repository that two remotes both lead to',
      { https: THE_ORIGINAL, ssh: 'git@github-work:Acme/shop.git' },
      undefined,
      'github.com/acme/shop'
    ]
  ])(
    'one with several remotes and none called origin is %s',
    async (_, remotes, pushDefault, repo) => {
      expect(await repositoriesInFolder(cloneOf(remotes, pushDefault), THIS_MAC)).toEqual(
        itself(repo)
      )
    }
  )

  it.each<[string, Record<string, string>, string | undefined, string[]]>([
    [
      'two copies of others beside the original',
      { kim: KIMS, lee: LEES, upstream: THE_ORIGINAL },
      undefined,
      ['github.com/acme/shop', 'github.com/kim-fox/shop', 'github.com/lee-ray/shop']
    ],
    [
      'on GitHub only the original, though pushes go to Heroku',
      { heroku: ON_HEROKU, upstream: THE_ORIGINAL },
      'heroku',
      ['git.heroku.com/shop', 'github.com/acme/shop']
    ],
    [
      'on GitHub only the original, and a backup in a folder',
      { backup: '/Volumes/backup/shop.git', upstream: THE_ORIGINAL },
      undefined,
      ['github.com/acme/shop']
    ],
    [
      'on GitHub only the original, and my own copy on GitLab',
      { lab: ON_GITLAB, upstream: THE_ORIGINAL },
      undefined,
      ['github.com/acme/shop', 'gitlab.com/sam-lab/shop']
    ]
  ])(
    'one with several remotes and none called origin, %s, cannot be told: it has no name, and says which it may be',
    async (_, remotes, pushDefault, mayBeOneOf) => {
      const [its, ...others] = (await repositoriesInFolder(
        cloneOf(remotes, pushDefault),
        THIS_MAC
      ))!
      expect(others).toEqual([])
      expect(its).toMatchObject({ folder: '', repo: null })
      expect([...its.mayBeOneOf!].sort()).toEqual(mayBeOneOf)
    }
  )

  it('one whose origin is a folder on this computer is a repository without a name, though another remote is my own copy', async () => {
    const dir = cloneOf({ origin: '/srv/git/shop.git', mine: MINE })
    expect(await repositoriesInFolder(dir, THIS_MAC)).toEqual(itself(null))
  })

  const madeIn = (outer: string, name: string, remote?: string): string => {
    const dir = path.join(outer, name)
    fs.mkdirSync(outer, { recursive: true })
    fs.renameSync(repoOn('main', remote), dir)
    return dir
  }

  it('one that has no remote is a repository without a name, and one that is no repository holds none', async () => {
    const plain = path.join(tmp, 'plain')
    fs.mkdirSync(plain)
    expect(await repositoriesInFolder(repoOn('main'), THIS_MAC)).toEqual(itself(null))
    expect(await repositoriesInFolder(plain, THIS_MAC)).toEqual([])
  })

  it('one that is no repository itself holds each repository directly inside it, a hidden one and a linked worktree too, not one that lies deeper; it is asked in one go, and one inside that cannot be told does not keep the others from being told', async () => {
    const all = path.join(tmp, 'all of acme')
    const shop = madeIn(all, 'shop', 'https://github.com/acme/shop.git')
    madeIn(all, '.github', 'git@github-work:acme/.github.git')
    madeIn(all, 'the till', 'git@forge:acme/till.git')
    madeIn(all, 'only here')
    madeIn(path.join(all, 'archive'), 'old-shop', 'https://github.com/acme/old-shop.git')
    git(shop, 'worktree', 'add', '-q', '-b', 'fix/login', path.join(all, 'shop-login'))
    const lost = repoOn('main', 'https://github.com/acme/lost.git')
    git(lost, 'worktree', 'add', '-q', '-b', 'fix/lost', path.join(all, 'lost-tree'))
    fs.rmSync(lost, { recursive: true })
    fs.writeFileSync(path.join(all, 'notes.md'), 'a file')

    const runScript = vi.fn(THIS_MAC.runScript)
    const found = await repositoriesInFolder(all, { runScript })
    expect(Object.fromEntries(found!.map(({ folder, repo }) => [folder, repo]))).toStrictEqual({
      shop: 'github.com/acme/shop',
      '.github': 'github.com/acme/.github',
      'the till': 'git.acme.dev/acme/till',
      'only here': null,
      'shop-login': 'github.com/acme/shop',
      'lost-tree': undefined
    })
    expect(runScript).toHaveBeenCalledTimes(1)
  })

  it('one that is a repository itself holds only that one, with a remote or without, whatever lies inside it', async () => {
    for (const [remote, repo] of [
      ['https://github.com/acme/shop.git', 'github.com/acme/shop'],
      [undefined, null]
    ] as const) {
      const dir = repoOn('main', remote)
      madeIn(dir, 'vendored', 'https://github.com/acme/till.git')
      expect(await repositoriesInFolder(dir, THIS_MAC)).toEqual(itself(repo))
    }
  })

  const onlyOnPath = (program: string, text: string): void => {
    const bin = path.join(tmp, 'only-these')
    fs.mkdirSync(bin)
    fs.symlinkSync('/bin/sh', path.join(bin, 'sh'))
    fs.writeFileSync(path.join(bin, program), text, { mode: 0o755 })
    vi.stubEnv('PATH', bin)
  }

  it.each<[string, (dir: string) => string | void]>([
    ['it is gone, as on an unplugged disk', (dir) => fs.rmSync(dir, { recursive: true })],
    [
      'it is a worktree whose main repository is gone',
      (dir) => {
        const tree = path.join(tmp, 'tree')
        git(dir, 'worktree', 'add', '-q', '-b', 'fix/login', tree)
        fs.rmSync(dir, { recursive: true })
        return tree
      }
    ],
    [
      'git refuses it, as somebody else owns it',
      () => vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1')
    ],
    ['git is missing', () => onlyOnPath('no-git', '')],
    [
      'git is broken',
      () =>
        onlyOnPath(
          'git',
          '#!/bin/sh\necho "xcrun: error: invalid active developer path" >&2\nexit 1\n'
        )
    ]
  ])('when %s, which one it holds is not known', async (_why, happens) => {
    const dir = repoOn('main', 'https://github.com/acme/shop.git')
    expect(await repositoriesInFolder(dir, THIS_MAC)).toEqual(itself('github.com/acme/shop'))
    const asked = happens(dir) ?? dir
    expect(await repositoriesInFolder(asked, THIS_MAC)).toBeUndefined()
  })

  it('when its machine does not answer, that is not known', async () => {
    expect(await repositoriesInFolder(tmp, { runScript: async () => null })).toBeUndefined()
  })
})
