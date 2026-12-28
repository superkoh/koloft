import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { worktreeNameTaken, type GitOut } from '@core/worktree'
import { firstFreeName, isValidWorktreeName } from '@shared/worktreeName'

const git: GitOut = async (dir, args) => {
  try {
    return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' })
  } catch {
    return null
  }
}

function repo(): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-taken-')))
  const run = (...args: string[]): void => void execFileSync('git', args, { cwd: root })
  run('init', '-q', '-b', 'main')
  run('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one')
  run('worktree', 'add', '-q', '-b', 'worktree-left', '.claude/worktrees/left')
  fs.rmSync(path.join(root, '.claude/worktrees/left'), { recursive: true })
  run('worktree', 'prune')
  for (const name of ['renamed', 'renamed-locked']) {
    run('worktree', 'add', '-q', '-b', `worktree-${name}`, `.claude/worktrees/${name}`)
    run('branch', '-m', `worktree-${name}`, `fix/${name}`)
    if (name === 'renamed-locked') run('worktree', 'lock', `.claude/worktrees/${name}`)
    fs.rmSync(path.join(root, '.claude/worktrees', name), { recursive: true })
  }
  fs.mkdirSync(path.join(root, '.claude/worktrees/plain-folder'), { recursive: true })
  return root
}

describe('worktreeNameTaken (the one check every launch path asks before it picks a worktree name)', () => {
  // CC§3 PLATFORM§30
  it('counts a name taken by its folder, by a branch left after its folder was removed, by a gone folder git holds locked though its branch was renamed, or by a record or a folder being prepared, and nothing else', async () => {
    const root = repo()
    const held = `${root}/.claude/worktrees/recorded`
    const probes = {
      git,
      held: (tree: string) => tree === held,
      dirExists: (dir: string) => fs.existsSync(dir)
    }
    const taken = async (name: string) => worktreeNameTaken(probes, root, name)
    try {
      expect(await taken('left')).toBe(true)
      expect(await taken('plain-folder')).toBe(true)
      expect(await taken('renamed-locked')).toBe(true)
      expect(await taken('recorded')).toBe(true)
      expect(await taken('renamed')).toBe(false)
      expect(await taken('fresh')).toBe(false)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('firstFreeName', () => {
  it('numbers a taken name -2, -3 … and shortens a long one so the numbered name stays a valid worktree name', async () => {
    const taken = new Set(['a', 'a-2'])
    expect(await firstFreeName('a', (n) => taken.has(n))).toBe('a-3')
    const long = 'x'.repeat(63)
    const shortened = `${'x'.repeat(62)}-2`
    expect(await firstFreeName(long, (n) => n === long)).toBe(shortened)
    expect(isValidWorktreeName(shortened)).toBe(true)
  })

  it('gives the last numbered copy, -99, when it alone is free, and refuses with one line naming the wished name when that is taken too', async () => {
    expect(await firstFreeName('a', (n) => n !== 'a-99')).toBe('a-99')
    await expect(firstFreeName('a', () => true)).rejects.toThrow(/^No free .*"a".*$/)
  })
})
