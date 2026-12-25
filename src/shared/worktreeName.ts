const WORKTREE_NAME_MAX_CHARS = 64
const LAST_NUMBERED_COPY = 99

export function isValidWorktreeName(name: string): boolean {
  if (!new RegExp(`^[A-Za-z0-9._-]{1,${WORKTREE_NAME_MAX_CHARS}}$`).test(name)) return false
  if (name.startsWith('.') || name.endsWith('.')) return false
  if (name.includes('..') || name.endsWith('.lock')) return false
  if (name.startsWith('-')) return false
  return true
}

export const NEW_WORKTREE_NAME_MAX_CHARS = 30

export async function firstFreeNameIfAny(
  name: string,
  taken: (name: string) => boolean | Promise<boolean>
): Promise<string | undefined> {
  if (!(await taken(name))) return name
  const numbered = (n: number): string =>
    `${name.slice(0, WORKTREE_NAME_MAX_CHARS - `-${n}`.length).replace(/\.+$/, '')}-${n}`
  let n = 2
  while (n <= LAST_NUMBERED_COPY && (await taken(numbered(n)))) n++
  return n <= LAST_NUMBERED_COPY ? numbered(n) : undefined
}

export async function firstFreeName(
  name: string,
  taken: (name: string) => boolean | Promise<boolean>
): Promise<string> {
  const free = await firstFreeNameIfAny(name, taken)
  if (free) return free
  throw new Error(
    `No free worktree name is left for "${name}": it and its copies up to -${LAST_NUMBERED_COPY} are all taken.`
  )
}

// CC§3
export const SESSION_WORKTREES_FOLDER = '.claude/worktrees'

function isUsableNewWorktreeName(name: string): boolean {
  return isValidWorktreeName(name) && name !== 'main'
}

export function newWorktreeNameFrom(written: string): string | null {
  const name = written
    .trim()
    .toLowerCase()
    .replace(/_+/g, '-')
    .replace(/^[-.]+/, '')
    .slice(0, NEW_WORKTREE_NAME_MAX_CHARS)
    .replace(/[-.]+$/, '')
  return isUsableNewWorktreeName(name) ? name : null
}

import { fnv1a32 } from './fnv1a'

const PORT_OFFSETS = 99

export function portOffset(worktreeName: string): number {
  return (fnv1a32(worktreeName) % PORT_OFFSETS) + 1
}
