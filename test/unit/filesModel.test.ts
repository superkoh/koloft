// @vitest-environment jsdom
import { beforeEach, describe, it, expect } from 'vitest'
import {
  bookmarksKey,
  bringWhatWasKeptForMovedFolders,
  expandedKey,
  loadFlag,
  loadList,
  recentKey,
  relOf,
  saveFlag,
  saveList,
  showIgnoredKey
} from '../../src/renderer/src/components/filesModel'

beforeEach(() => localStorage.clear())

describe('A-05: show-ignored flag storage', () => {
  it('keys on the checkout root, so two worktrees remember separately', () => {
    expect(showIgnoredKey('/a/koloft')).toBe('koloft.ft.showIgnored:/a/koloft')
    expect(showIgnoredKey('/a/koloft/wt/x')).not.toBe(showIgnoredKey('/a/koloft'))
  })

  it('is off when nothing was ever saved', () => {
    expect(loadFlag(showIgnoredKey('/a/koloft'))).toBe(false)
  })

  it('round-trips both ways', () => {
    const key = showIgnoredKey('/a/koloft')
    saveFlag(key, true)
    expect(loadFlag(key)).toBe(true)
    saveFlag(key, false)
    expect(loadFlag(key)).toBe(false)
  })

  it('reads junk as off rather than throwing', () => {
    const key = showIgnoredKey('/a/koloft')
    localStorage.setItem(key, 'yes')
    expect(loadFlag(key)).toBe(false)
  })
})

describe('what the Files tab keeps, after its workspace moved to a new home folder', () => {
  const FROM = '/Users/alice/app'
  const TO = '/Users/bob/app'
  const NEIGHBOUR = '/Users/alice/app-two'
  const WORKTREE = '/.claude/worktrees/fix'
  const itMoved = (): void => bringWhatWasKeptForMovedFolders({ [FROM]: TO })

  it('bookmarks, recent files, open folders and "show ignored" are there at the new path, for its worktrees too, and a folder that did not move keeps its own', () => {
    for (const root of [FROM, NEIGHBOUR]) {
      saveList(bookmarksKey(root), [`${root}/README.md`, '/etc/hosts'])
      saveList(recentKey(root), [`${root}/src/a.ts`])
      saveList(expandedKey(root), [`${root}/src`])
      saveFlag(showIgnoredKey(root), true)
    }
    saveList(recentKey(FROM + WORKTREE), [`${FROM}${WORKTREE}/b.ts`])

    itMoved()
    itMoved()

    for (const root of [TO, NEIGHBOUR]) {
      expect(loadList(bookmarksKey(root))).toEqual([`${root}/README.md`, '/etc/hosts'])
      expect(loadList(recentKey(root))).toEqual([`${root}/src/a.ts`])
      expect(loadList(expandedKey(root))).toEqual([`${root}/src`])
      expect(loadFlag(showIgnoredKey(root))).toBe(true)
    }
    expect(loadList(recentKey(TO + WORKTREE))).toEqual([`${TO}${WORKTREE}/b.ts`])
  })

  it('the lists of both paths are joined, those of the new path first and each entry once, and the "show ignored" choice made at the new path stays', () => {
    saveList(bookmarksKey(FROM), [`${FROM}/old.md`, `${FROM}/both.md`])
    saveList(recentKey(FROM), [`${FROM}/old.ts`])
    saveList(expandedKey(FROM), [`${FROM}/src`])
    saveFlag(showIgnoredKey(FROM), true)
    saveList(bookmarksKey(TO), [`${TO}/both.md`, `${TO}/new.md`])
    saveList(recentKey(TO), [`${TO}/new.ts`])
    saveList(expandedKey(TO), [])
    saveFlag(showIgnoredKey(TO), false)

    itMoved()
    itMoved()

    expect(loadList(bookmarksKey(TO))).toEqual([`${TO}/both.md`, `${TO}/new.md`, `${TO}/old.md`])
    expect(loadList(recentKey(TO))).toEqual([`${TO}/new.ts`, `${TO}/old.ts`])
    expect(loadList(expandedKey(TO))).toEqual([`${TO}/src`])
    expect(loadFlag(showIgnoredKey(TO))).toBe(false)
  })
})

describe('relOf (how a path is spelt on screen)', () => {
  it('measures a file inside the workspace from its root', () => {
    expect(relOf('/w/ws-a/apps/api/.env', '/w/ws-a')).toBe('apps/api/.env')
  })

  it('leaves a file outside the workspace absolute', () => {
    expect(relOf('/elsewhere/notes.txt', '/w/ws-a')).toBe('/elsewhere/notes.txt')
  })

  it('does not treat a sibling directory as a parent', () => {
    expect(relOf('/w/ws-a/x.txt', '/w/ws')).toBe('/w/ws-a/x.txt')
  })

  it('answers the path unchanged with no root to measure against', () => {
    expect(relOf('/w/ws-a/x.txt', null)).toBe('/w/ws-a/x.txt')
  })

  it('answers the root itself unchanged — callers lean on this', () => {
    expect(relOf('/w/ws-a', '/w/ws-a')).toBe('/w/ws-a')
  })
})
