import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkedOutBranchOf } from '../../src/main/checkedOutBranch'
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

  it('a folder on no branch, with no remote, that is no repository, or that is gone is on nothing', async () => {
    const detached = repoOn('fix/login', 'https://github.com/acme/shop.git')
    git(detached, 'checkout', '-q', '--detach')
    const plain = path.join(tmp, 'plain')
    fs.mkdirSync(plain)
    for (const dir of [detached, repoOn('fix/login'), plain, path.join(tmp, 'gone')])
      expect(await checkedOutBranchOf(dir, THIS_MAC), dir).toBeNull()
  })
})
