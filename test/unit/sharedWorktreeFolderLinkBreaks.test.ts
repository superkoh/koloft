import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'
import {
  CLAUDE_WITH_NO_RECORD,
  git,
  onAMachineWhoseLinkBreaks,
  repo,
  RESUMES,
  sharedFolder,
  useSharedWorktreeFolder
} from './helpers/sharedWorktreeFolder'
import { barePath } from '../../src/shared/remoteKey'
import { EVERY_STRETCH_TAKES_UP_TO_MS } from './helpers/anotherMachine'
import { commitIncludeRules, filesIn, gitIn } from './helpers/halfMadeWorktree'

useSharedWorktreeFolder()

it.each(CLAUDE_WITH_NO_RECORD)(
  'a Claude Code session on another machine that last ran in no worktree folder resumes there with no question asked of the machine about it, by %s',
  async (how) => {
    const machine = onAMachineWhoseLinkBreaks()
    const inTheWorkspaceFolder = '../../..'
    const s = sharedFolder(machine.side, inTheWorkspaceFolder)
    expect(await RESUMES[how](s, '', '')).toMatchObject({ ok: true })
    expect(s.launched.map((l) => barePath(l.cwd))).toEqual([fs.realpathSync(repo)])
    expect(machine.callsMadeSoFar()).toBe(0)
  }
)

describe('a worktree folder on another machine whose git does not speak English, while some calls to that machine fail to connect', () => {
  it.each([
    'a click on a Claude Code row',
    'another agent, from its record',
    'another agent, with no record'
  ] as const)(
    'gone, is made again by %s with the .worktreeinclude files in it, whichever call fails, or whichever two in a row',
    async (how) => {
      commitIncludeRules(repo)
      const machine = onAMachineWhoseLinkBreaks()
      const s = sharedFolder(machine.side)
      const made = await s.theirs.create(machine.side.at(repo), 'foo')
      const tree = barePath(made.worktreePath)
      const goesAway = (): string => git('worktree', 'remove', '--force', tree)
      goesAway()
      const resume = (): Promise<unknown> => RESUMES[how](s, made.id, made.worktreePath)
      await machine.inEveryStretchOfCallsThatFails(resume, async () => {
        expect(await resume()).toMatchObject({ ok: true })
        expect(filesIn(tree)).toMatchObject({ 'file.txt': 'initial\n', '.env': 'PORT=3000\n' })
        goesAway()
      })
    },
    EVERY_STRETCH_TAKES_UP_TO_MS
  )

  it.each([
    'a click on a Claude Code row',
    'a Claude Code resume with no mode',
    'another agent, from its record'
  ] as const)(
    'a whole worktree that every earlier look said was not there is where the session resumes, and nothing in it changes, a file git ignores included, by %s',
    async (how) => {
      commitIncludeRules(repo)
      const machine = onAMachineWhoseLinkBreaks()
      const s = sharedFolder(machine.side)
      const made = await s.theirs.create(machine.side.at(repo), 'foo')
      const tree = barePath(made.worktreePath)
      fs.writeFileSync(path.join(tree, 'ignored.log'), 'only here\n')
      const before = filesIn(tree)
      machine.lookAsIfFoldersWereGone()
      expect(await RESUMES[how](s, made.id, made.worktreePath)).toMatchObject({ ok: true })
      expect(filesIn(tree)).toEqual(before)
      expect(gitIn(tree, 'branch', '--show-current')).toBe('worktree-foo')
    }
  )
})
