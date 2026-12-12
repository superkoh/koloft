import { describe, it, expect } from 'vitest'
// @ts-expect-error
import * as untyped from '../../scripts/e2e/vm.mjs'

const { copiesOfGoneWorktrees } = untyped as {
  copiesOfGoneWorktrees: (input: {
    folder: string
    listed: string
    inUse: string
    existsHere: (p: string) => boolean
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
