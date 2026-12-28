import { describe, it, expect } from 'vitest'
// @ts-expect-error
import * as untyped from '../../scripts/e2e/vm.mjs'

const { copiesOfGoneWorktrees, idleCopies, foldersTheGuestOwns } = untyped as {
  foldersTheGuestOwns: (cwd: string, mainRoot: string) => string[]
  copiesOfGoneWorktrees: (input: {
    folder: string
    listed: string
    inUse: string
    existsHere: (p: string) => boolean
  }) => string[]
  idleCopies: (input: {
    folder: string
    oldestFirst: string
    inUse: string
    leased: string[]
  }) => string[]
}

const FOLDER = '/repo/.claude/worktrees'
const stillOnThisMac = new Set([`${FOLDER}/kept`])

function picked(listed: string[], inUse: string[]): string[] {
  return copiesOfGoneWorktrees({
    folder: FOLDER,
    listed: listed.join('\n') + '\n',
    inUse: inUse.join('\n'),
    existsHere: (p) => stillOnThisMac.has(p)
  })
}

describe('which copies in the test VM are removed before a copy', () => {
  it('removes a copy of a worktree gone from this Mac that no process in the VM uses', () => {
    expect(picked(['gone'], [])).toEqual([`${FOLDER}/gone`])
  })

  it('keeps a copy of a worktree still on this Mac', () => {
    expect(picked(['kept'], [])).toEqual([])
  })

  it('keeps a gone copy that a process in the VM runs from, names in its command line, or holds as its folder', () => {
    expect(picked(['gone'], [`n${FOLDER}/gone`])).toEqual([])
    expect(picked(['gone'], [`${FOLDER}/gone/node_modules/electron/dist/Electron --x`])).toEqual([])
    expect(picked(['gone'], [`rsync --server . ${FOLDER}/gone x`])).toEqual([])
    expect(picked(['gone'], [`zsh -c "cd '${FOLDER}/gone' && x"`])).toEqual([])
  })

  it('does not take a copy whose name starts another one for that one in use', () => {
    expect(picked(['issue-1', 'issue-14'], [`n${FOLDER}/issue-14`])).toEqual([`${FOLDER}/issue-1`])
    expect(picked(['issue-1', 'issue-14'], [`n${FOLDER}/issue-1`])).toEqual([`${FOLDER}/issue-14`])
  })
})

describe('which folders of a copy the test VM hands to its login user', () => {
  const MAIN = '/Users/x/Projects/koloft'
  const owned = (cwd: string, mainRoot: string): string[] =>
    [...foldersTheGuestOwns(cwd, mainRoot)].sort()

  it('hands over every folder from below the main checkout down to a worktree copy, so the main copy can still write into .claude', () => {
    expect(owned(`${MAIN}/.claude/worktrees/feat`, MAIN)).toEqual([
      `${MAIN}/.claude`,
      `${MAIN}/.claude/worktrees`,
      `${MAIN}/.claude/worktrees/feat`
    ])
  })

  it('never hands over a folder above the main checkout, nor the main checkout when a worktree is the copy', () => {
    const folders = owned(`${MAIN}/.claude/worktrees/feat`, MAIN)
    expect(folders).not.toContain(MAIN)
    expect(folders).not.toContain('/Users/x/Projects')
    expect(folders.every((f) => f.startsWith(`${MAIN}/`))).toBe(true)
  })

  it('hands over the main checkout itself when it is the copy', () => {
    expect(owned(MAIN, MAIN)).toEqual([MAIN])
  })

  it('hands over only its own folder for a worktree that does not sit under the main checkout', () => {
    expect(owned('/Users/x/elsewhere/feat', MAIN)).toEqual(['/Users/x/elsewhere/feat'])
  })

  it('does not take a sibling folder whose name starts with the main checkout name for a folder under it', () => {
    expect(owned(`${MAIN}-other/.claude/worktrees/feat`, MAIN)).toEqual([
      `${MAIN}-other/.claude/worktrees/feat`
    ])
  })

  it('hands over only the folder itself when it is not in a checkout', () => {
    expect(owned('/Users/x/scratch/thing', '')).toEqual(['/Users/x/scratch/thing'])
  })
})

describe('which copies in the test VM are removed when it has too little room', () => {
  const idle = (oldestFirst: string[], inUse: string[], leased: string[] = []): string[] =>
    idleCopies({
      folder: FOLDER,
      oldestFirst: oldestFirst.join('\n') + '\n',
      inUse: inUse.join('\n'),
      leased
    })

  it('offers the copies of worktrees still on this Mac, in the oldest-first order it is given', () => {
    expect(idle(['kept', 'b', 'a'], [])).toEqual([`${FOLDER}/kept`, `${FOLDER}/b`, `${FOLDER}/a`])
  })

  it('never offers a copy that a live e2e run holds, from before its copy until its results are fetched, nor a folder above it', () => {
    expect(idle(['a', 'mine', 'b'], [], [`${FOLDER}/mine`])).toEqual([`${FOLDER}/a`, `${FOLDER}/b`])
    expect(idle(['a', 'feat'], [], [`${FOLDER}/feat/x`])).toEqual([`${FOLDER}/a`])
    expect(idle(['issue-1', 'issue-14'], [], [`${FOLDER}/issue-14`])).toEqual([`${FOLDER}/issue-1`])
  })

  it('never offers a copy a process in the VM uses, even one whose name starts another', () => {
    expect(idle(['issue-1', 'issue-14'], [`n${FOLDER}/issue-14`])).toEqual([`${FOLDER}/issue-1`])
    expect(idle(['issue-1', 'issue-14'], [`${FOLDER}/issue-1/node_modules/.bin/x`])).toEqual([
      `${FOLDER}/issue-14`
    ])
  })
})
