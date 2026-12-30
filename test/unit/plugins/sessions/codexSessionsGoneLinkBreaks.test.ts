import { execFileSync } from 'child_process'
import { describe, expect, it } from 'vitest'
import {
  repo,
  savedOnAMachineWhoseLinkBreaks,
  sessions,
  useCodexSessions
} from '../../helpers/codexSessions'
import { barePath } from '@shared/remoteKey'
import { EVERY_STRETCH_IN_PARTS, EVERY_STRETCH_TAKES_UP_TO_MS } from '../../helpers/anotherMachine'

useCodexSessions()

describe('CodexSessions', () => {
  const EACH_BRANCH = [
    { branch: 'its branch lives', startsFrom: 'the work on its branch' },
    { branch: 'its branch is gone too', startsFrom: 'where the main checkout is' }
  ]

  it.each(EACH_BRANCH.flatMap((of) => EVERY_STRETCH_IN_PARTS.map((part) => ({ ...of, ...part }))))(
    'a session on another machine whose worktree folder is gone, whose worktree Koloft has no record of, while $branch, is never said by a click to have lost its folder, $fails to that machine cannot connect: a call that fails while Koloft looks for the folder and its branch says the machine cannot be reached, and the next click makes the folder again from $startsFrom and starts in it (the shared stored-sessions resume, so Antigravity too)',
    async ({ branch, startsFrom, early, stretches }) => {
      const { worktreePath, heldAtEachStart, resumeBy, inEveryStretchOfCallsThatFails } =
        await savedOnAMachineWhoseLinkBreaks(false)
      const tree = barePath(worktreePath)
      const git = (...args: string[]) =>
        execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
          encoding: 'utf8'
        }).trim()
      git('commit', '-q', '--allow-empty', '-m', 'where the main checkout is')
      git('-C', tree, 'commit', '-q', '--allow-empty', '-m', 'the work on its branch')
      const goesAway = () => {
        git('worktree', 'remove', '--force', tree)
        if (branch === 'its branch is gone too') git('branch', '-D', 'worktree-half')
        sessions.worktrees.records.forgetUnusedAt(worktreePath)
      }
      goesAway()
      const click = () => resumeBy('a click')

      const answers = await inEveryStretchOfCallsThatFails(
        click,
        async () => {
          expect(await click()).toMatchObject({ ok: true, cwd: worktreePath })
          expect(git('-C', tree, 'branch', '--show-current')).toBe('worktree-half')
          expect(git('-C', tree, 'log', '-1', '--format=%s')).toBe(startsFrom)
          goesAway()
        },
        stretches
      )
      expect(heldAtEachStart).toEqual(
        heldAtEachStart.map(() => expect.arrayContaining(['.git', '.env']))
      )
      if (early) expect(answers).toContainEqual({ action: 'unavailable', reason: 'unreachable' })
      expect(answers).not.toContainEqual({ action: 'unavailable', reason: 'no-cwd' })
    },
    EVERY_STRETCH_TAKES_UP_TO_MS
  )
})
