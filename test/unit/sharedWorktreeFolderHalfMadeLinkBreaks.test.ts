import { afterEach, describe, expect, it } from 'vitest'
import {
  CLAUDE_WITH_NO_RECORD,
  directory,
  git,
  halfMadeFooOn,
  HOW_RESUMED,
  IN_USE_AND_RESUMED_THERE,
  onAMachineWhoseLinkBreaks,
  repo,
  useSharedWorktreeFolder,
  WHOLE_AT_LAUNCH
} from './helpers/sharedWorktreeFolder'
import { UNREACHABLE_NOTICE } from '../../src/shared/types'
import { EVERY_STRETCH_TAKES_UP_TO_MS } from './helpers/anotherMachine'
import { gitThatDoesNotSpeakEnglish, restorePath } from './helpers/gitShim'
import { filesIn, HALF_MADE_SHAPES, NO_GIT_FILE_BUT_STILL_LISTED } from './helpers/halfMadeWorktree'

useSharedWorktreeFolder()

describe('a worktree folder on another machine whose git does not speak English, while some calls to that machine fail to connect', () => {
  afterEach(restorePath)

  it.each([
    { how: 'a click on a Claude Code row', shape: HALF_MADE_SHAPES[0] },
    { how: 'a Claude Code resume with no mode', shape: HALF_MADE_SHAPES[1] },
    { how: IN_USE_AND_RESUMED_THERE, shape: NO_GIT_FILE_BUT_STILL_LISTED },
    { how: CLAUDE_WITH_NO_RECORD[0], shape: HALF_MADE_SHAPES[1] },
    { how: CLAUDE_WITH_NO_RECORD[1], shape: HALF_MADE_SHAPES[0] },
    { how: 'another agent, from its record', shape: HALF_MADE_SHAPES[0] },
    { how: 'another agent, with no record', shape: HALF_MADE_SHAPES[1] }
  ] as const)(
    'half made, $shape, loses nothing by $how whichever call fails, or whichever two in a row: Claude Code starts in it only once it is whole, or the owner is told the machine did not answer, or, once the rebuild was asked for, that the connection was lost and to resume the session again to go on, and the next resume puts back in place only the missing files of the branch of the session and the .worktreeinclude ones',
    async ({ how, shape }) => {
      const machine = onAMachineWhoseLinkBreaks()
      const { s, half, resume } = await halfMadeFooOn(machine.side, shape, how)
      gitThatDoesNotSpeakEnglish(directory)
      const answers = await machine.inEveryStretchOfCallsThatFails(resume, async () => {
        expect(await resume()).toMatchObject({ ok: true })
        half.expectFinishedInPlace({ branch: 'worktree-foo' })
        expect(s.launched).toEqual(s.launched.map(() => WHOLE_AT_LAUNCH))
        half.leaveHalfMadeAgain()
      })
      expect(answers).toContainEqual(
        expect.objectContaining({ ok: false, message: UNREACHABLE_NOTICE })
      )
      expect(answers).toContainEqual(
        expect.objectContaining({
          ok: false,
          code: 'rebuild-failed',
          reason: expect.stringMatching(
            /connection to this machine was lost.*resume the session again to go on/
          )
        })
      )
    },
    EVERY_STRETCH_TAKES_UP_TO_MS
  )

  it('half made, is refused to a new worktree of its name though every earlier look said that name was free, and nothing in it changes', async () => {
    const machine = onAMachineWhoseLinkBreaks()
    const { s, tree } = await halfMadeFooOn(machine.side, HALF_MADE_SHAPES[0], HOW_RESUMED[0])
    git('branch', '-D', 'worktree-foo')
    s.theirs.records.forgetUnusedAt(machine.side.at(tree))
    const before = filesIn(tree)
    gitThatDoesNotSpeakEnglish(directory)
    machine.lookAsIfFoldersWereGone()
    const [created] = await Promise.allSettled([s.theirs.create(machine.side.at(repo), 'foo')])
    expect(filesIn(tree)).toEqual(before)
    expect(created).toMatchObject({
      status: 'rejected',
      reason: new Error('Worktree directory already exists')
    })
  })
})
