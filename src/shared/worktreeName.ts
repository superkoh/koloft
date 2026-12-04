export function isValidWorktreeName(name: string): boolean {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(name)) return false
  if (name.startsWith('.') || name.endsWith('.')) return false
  if (name.includes('..') || name.endsWith('.lock')) return false
  if (name.startsWith('-')) return false
  return true
}

export const NEW_WORKTREE_NAME_MAX_CHARS = 30

// CC§3
export const SESSION_WORKTREES_FOLDER = '.claude/worktrees'

export function isUsableNewWorktreeName(name: string): boolean {
  return isValidWorktreeName(name) && name.toLowerCase() !== 'main'
}

export function newWorktreeNameFrom(written: string): string | null {
  const name = written
    .trim()
    .toLowerCase()
    .replace(/_+/g, '-')
    .slice(0, NEW_WORKTREE_NAME_MAX_CHARS)
    .replace(/-+$/, '')
  return isUsableNewWorktreeName(name) ? name : null
}

import { fnv1a32 } from './fnv1a'

const PORT_OFFSETS = 99

export function portOffset(worktreeName: string): number {
  return (fnv1a32(worktreeName) % PORT_OFFSETS) + 1
}
