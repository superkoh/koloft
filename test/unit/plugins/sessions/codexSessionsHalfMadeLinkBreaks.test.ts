import { describe, expect, it } from 'vitest'
import {
  repo,
  savedOnAMachineWhoseLinkBreaks,
  sessions,
  useCodexSessions
} from '../../helpers/codexSessions'
import { barePath } from '@shared/remoteKey'
import { UNREACHABLE_NOTICE } from '@shared/types'
import {
  HALF_MADE_SHAPES,
  leaveHalfMade,
  NO_GIT_FILE_BUT_STILL_LISTED
} from '../../helpers/halfMadeWorktree'
import { EVERY_STRETCH_TAKES_UP_TO_MS } from '../../helpers/anotherMachine'

useCodexSessions()

describe('CodexSessions', () => {
  it.each([
    { how: 'a click', shape: NO_GIT_FILE_BUT_STILL_LISTED, recorded: true },
    { how: 'a resume with no mode', shape: HALF_MADE_SHAPES[0], recorded: true },
    { how: 'a click', shape: HALF_MADE_SHAPES[0], recorded: false },
    { how: 'a resume with no mode', shape: HALF_MADE_SHAPES[1], recorded: false }
  ] as const)(
    'a session on another machine whose worktree folder is half made, $shape, never starts in it by $how before it is whole, whichever call to that machine fails to connect, or whichever two in a row: the owner is told the machine did not answer, and the next resume starts it in the folder made whole (the shared stored-sessions resume, so Antigravity too; Koloft has a record of the worktree: $recorded)',
    async ({ how, shape, recorded }) => {
      const { worktreePath, heldAtEachStart, resumeBy, inEveryStretchOfCallsThatFails } =
        await savedOnAMachineWhoseLinkBreaks(recorded)
      const half = leaveHalfMade(repo, barePath(worktreePath), shape)
      const resume = () => resumeBy(how)

      const answers = await inEveryStretchOfCallsThatFails(resume, async () => {
        expect(await resume()).toMatchObject({ ok: true, cwd: worktreePath })
        half.expectFinishedInPlace({ branch: 'worktree-half' })
        half.leaveHalfMadeAgain()
        if (!recorded) sessions.worktrees.records.forgetUnusedAt(worktreePath)
      })
      expect(heldAtEachStart).toEqual(
        heldAtEachStart.map(() => expect.arrayContaining(['.git', 'missing.txt', 'folder', '.env']))
      )
      expect(answers).toContainEqual({ ok: false, code: 'backend', message: UNREACHABLE_NOTICE })
      if (how === 'a click')
        expect(answers).toContainEqual({ action: 'unavailable', reason: 'unreachable' })
    },
    EVERY_STRETCH_TAKES_UP_TO_MS
  )
})
