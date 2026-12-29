import type { GitFileStatus } from '@shared/types'
import { movedPath } from '@shared/movedRow'

export type FilesTab = 'changes' | 'browse'

export interface ChangeFilters {
  status: GitFileStatus | 'all'
  owner: 'all' | 'session'
  type: 'all' | 'docs' | 'code'
}

export const DEFAULT_FILTERS: ChangeFilters = { status: 'all', owner: 'all', type: 'all' }

export function isDocPath(path: string): boolean {
  return /\.(md|markdown|html?|mdx)$/i.test(path)
}

export type FilesMenu =
  | { kind: 'base' }
  | { kind: 'filter' }
  | { kind: 'context'; path: string; rel: string; isDir: boolean; x: number; y: number }

export const GIT_LETTER: Record<GitFileStatus, string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  untracked: 'U',
  renamed: 'R',
  conflict: '!'
}

export function relOf(path: string, root: string | null): string {
  return root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path
}

export function splitPath(path: string, root: string | null): { dir: string; name: string } {
  const rel = relOf(path, root)
  const cut = rel.lastIndexOf('/')
  return cut < 0 ? { dir: '', name: rel } : { dir: rel.slice(0, cut + 1), name: rel.slice(cut + 1) }
}

export const RECENT_CAP = 12

export function loadList<T = string>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T[]) : []
  } catch {
    return []
  }
}

export function saveList(key: string, v: readonly unknown[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(v))
  } catch {}
}

export function loadFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

export function saveFlag(key: string, v: boolean): void {
  try {
    localStorage.setItem(key, v ? '1' : '0')
  } catch {}
}

export const expandedKey = (root: string): string => 'koloft.ft.expanded:' + root
export const bookmarksKey = (root: string): string => 'koloft.ft.bookmarks:' + root
export const recentKey = (root: string): string => 'koloft.ft.recent:' + root
export const showIgnoredKey = (root: string): string => 'koloft.ft.showIgnored:' + root

const KEPT_FOR_A_FOLDER = /^(koloft\.ft\.\w+:)(.+)$/

export function bringWhatWasKeptForMovedFolders(moved: Record<string, string>): void {
  for (const [from, to] of Object.entries(moved))
    for (const key of Object.keys(localStorage)) {
      const [, what, root] = KEPT_FOR_A_FOLDER.exec(key) ?? []
      const movedRoot = root && movedPath(root, { from, to })
      if (movedRoot === root) continue
      try {
        const kept = JSON.parse(localStorage.getItem(key)!, (_, value: unknown) =>
          typeof value === 'string' ? movedPath(value, { from, to }) : value
        )
        const present = JSON.parse(localStorage.getItem(what + movedRoot) ?? 'null')
        const both = Array.isArray(present) ? [...new Set([...present, ...kept])] : present
        localStorage.setItem(what + movedRoot, JSON.stringify(both ?? kept))
        localStorage.removeItem(key)
      } catch {}
    }
}

export function pushRecent(list: readonly string[], path: string): string[] {
  return [path, ...list.filter((p) => p !== path)].slice(0, RECENT_CAP)
}
