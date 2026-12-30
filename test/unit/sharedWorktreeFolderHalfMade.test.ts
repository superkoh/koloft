import fs from 'fs'
import path from 'path'
import { setTimeout as sleep } from 'timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLAUDE_WITH_NO_RECORD,
  directory,
  git,
  halfMadeFooOn,
  HOW_RESUMED,
  IN_USE_AND_RESUMED_THERE,
  lastRanInWithNoRecord,
  repo,
  RESUMES,
  sharedFolder,
  SIDES,
  useSharedWorktreeFolder,
  WHOLE_AT_LAUNCH,
  type HowResumed
} from './helpers/sharedWorktreeFolder'
import { barePath } from '../../src/shared/remoteKey'
import { A_FOLDER_BEING_PREPARED } from '../../src/core/agent/worktreeRecords'
import { THIS_MAC } from '../../src/main/sessionWorktrees'
import { restorePath } from './helpers/gitShim'
import {
  filesIn,
  gitHeldAsItWritesAFile,
  gitIn,
  gitStoppedDuringARefill,
  HALF_MADE_SHAPES,
  KILLS_BEFORE_IT_COULD_TIDY_UP,
  NO_GIT_FILE_BUT_STILL_LISTED,
  STOPS_OF_A_REFILL,
  type HalfMadeShape
} from './helpers/halfMadeWorktree'

useSharedWorktreeFolder()

const BOUND_RESUMES: { how: HowResumed }[] = [
  { how: 'a click on a Claude Code row' },
  { how: 'another agent, from its record' },
  { how: IN_USE_AND_RESUMED_THERE }
]

const SAID_WHEN: Record<string, string> = {
  'git stops once it registered it': "Preparing worktree (checking out 'worktree-foo')",
  'git stops with some files back': 'The files missing from the worktree could not be put back',
  'git and its script are killed': 'No answer came back while the worktree was being made'
}

const WHAT_STOPS_IT: { why: string; says(): string; stop(tree: string): () => void }[] = [
  {
    why: 'its branch is checked out elsewhere',
    says: () =>
      `fatal: 'worktree-foo' is already used by worktree at '${fs.realpathSync(directory)}/elsewhere'`,
    stop: () => {
      const elsewhere = path.join(directory, 'elsewhere')
      git('worktree', 'add', '-q', elsewhere, 'worktree-foo')
      return () => void git('worktree', 'remove', '--force', elsewhere)
    }
  },
  {
    why: 'a file is where a folder goes',
    says: () => "fatal: cannot create directory at 'folder': File exists",
    stop: (tree) => {
      const inTheWay = path.join(tree, 'folder')
      fs.writeFileSync(inTheWay, 'a file of the session\n')
      return () => {
        expect(fs.readFileSync(inTheWay, 'utf8')).toBe('a file of the session\n')
        fs.rmSync(inTheWay)
      }
    }
  },
  ...STOPS_OF_A_REFILL.map((moment) => ({
    why: moment.why,
    says: () => SAID_WHEN[moment.why],
    stop: (tree: string) => {
      const stopped = gitStoppedDuringARefill(directory, repo, tree, moment)
      return () => {
        expect(fs.existsSync(stopped)).toBe(true)
        restorePath()
      }
    }
  }))
]

describe.each(SIDES)('a worktree folder an interrupted rebuild left half made, $where', (side) => {
  afterEach(restorePath)

  const onThisSide = SIDES.indexOf(side)
  const oneOf = <T>(all: readonly T[], i = 0): T => all[(i + onThisSide) % all.length]
  const halfMadeFoo = (
    shape: HalfMadeShape,
    how: HowResumed,
    more?: Parameters<typeof halfMadeFooOn>[3]
  ): ReturnType<typeof halfMadeFooOn> => halfMadeFooOn(side, shape, how, more)

  const agentStarts = (how: HowResumed): unknown[] =>
    how.includes('Claude Code') ? [WHOLE_AT_LAUNCH] : []

  it.each(HOW_RESUMED.map((how, i) => ({ how, shape: oneOf(HALF_MADE_SHAPES, i) })))(
    '$shape, is made whole again in place, before the agent starts, by $how: every file in it stays as it is, only the missing ones and the .worktreeinclude ones of the main checkout come back, on the branch of the session',
    async ({ how, shape }) => {
      const { s, half, resume } = await halfMadeFoo(shape, how)
      expect(await resume()).toMatchObject({ ok: true })
      half.expectFinishedInPlace({ branch: 'worktree-foo' })
      expect(s.launched).toEqual(agentStarts(how))
    }
  )

  it.each([oneOf(BOUND_RESUMES)])(
    'in a repository whose .git files hold relative paths, is made whole again in place by $how',
    async ({ how }) => {
      const { half, resume } = await halfMadeFoo(HALF_MADE_SHAPES[1], how, { relativePaths: true })
      expect(await resume()).toMatchObject({ ok: true })
      half.expectFinishedInPlace({ branch: 'worktree-foo' })
    }
  )

  it.each([oneOf(BOUND_RESUMES, 1)])(
    'whose branch is gone too, gets that branch again from the recorded base commit, not from where the main checkout is now, by $how',
    async ({ how }) => {
      const { base, half, resume } = await halfMadeFoo(HALF_MADE_SHAPES[0], how)
      git('branch', '-D', 'worktree-foo')
      expect(await resume()).toMatchObject({ ok: true })
      half.expectFinishedInPlace({ branch: 'worktree-foo', head: base })
    }
  )

  it('recorded on no branch, is made whole again on no branch at the recorded commit', async () => {
    const { base, half, resume } = await halfMadeFoo(
      HALF_MADE_SHAPES[0],
      'another agent, from its record',
      { recordedOnNoBranch: true }
    )
    expect(await resume()).toMatchObject({ ok: true })
    half.expectFinishedInPlace({ branch: '', head: base })
  })

  it.each(
    WHAT_STOPS_IT.map((stopper, i) => ({
      ...stopper,
      ...oneOf(BOUND_RESUMES, i),
      shape: HALF_MADE_SHAPES[Math.floor(i / 2) % 2]
    }))
  )(
    '$shape, is not made whole by $how when $why: the owner is told it could not be rebuilt and what the step that failed said, nothing in the folder is lost and nothing is left beside it, and once that is over the next resume finishes it',
    async ({ how, says, stop, shape }) => {
      const { s, tree, half, resume } = await halfMadeFoo(shape, how)
      const over = stop(tree)

      expect(await resume()).toMatchObject({
        ok: false,
        code: 'rebuild-failed',
        reason: says()
      })
      expect(s.launched).toEqual([])
      over()
      half.expectStillHalfMade()

      expect(await resume()).toMatchObject({ ok: true })
      half.expectFinishedInPlace({ branch: 'worktree-foo' })
      expect(s.launched).toEqual(agentStarts(how))
    }
  )

  it.each(
    KILLS_BEFORE_IT_COULD_TIDY_UP.filter(
      (moment) => side.machine || !moment.onlyOnAnotherMachine
    ).map((moment, i) => ({
      ...moment,
      ...oneOf(BOUND_RESUMES, i),
      shape: oneOf(HALF_MADE_SHAPES, i)
    }))
  )(
    '$shape, whose rebuild was killed $killed, before it could tidy up after itself, is finished by the next resume with nothing extra left, by $how',
    async ({ how, kill, shape }) => {
      const { tree, half, resume } = await halfMadeFoo(shape, how)
      const wasKilled = kill(directory, repo, tree)
      expect(await resume()).toMatchObject({ ok: false, code: 'rebuild-failed' })
      expect(fs.existsSync(wasKilled)).toBe(true)
      restorePath()
      expect(await resume()).toMatchObject({ ok: true })
      half.expectFinishedInPlace({ branch: 'worktree-foo' })
    }
  )

  it.each([oneOf(BOUND_RESUMES)])(
    'whose .worktreeinclude file cannot be read in the main checkout, is made whole and resumed in without it by $how, and only the log of Koloft says so',
    async ({ how }) => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { s, tree, half, resume } = await halfMadeFoo(HALF_MADE_SHAPES[0], how)
      fs.chmodSync(path.join(repo, '.env'), 0o000)
      expect(await resume()).toMatchObject({ ok: true })
      half.expectItsCommittedFilesBackInPlace({ branch: 'worktree-foo' })
      expect(fs.existsSync(path.join(tree, '.env'))).toBe(false)
      expect(s.launched).toHaveLength(agentStarts(how).length)
      expect(logged.mock.calls.map((said) => said.join(' '))).toEqual([
        expect.stringMatching(/\.worktreeinclude.*foo/s)
      ])
    }
  )

  // PLATFORM§30
  it.each([oneOf(BOUND_RESUMES)])(
    'with no .git in it while git still lists the worktree, is made whole again in place by $how',
    async ({ how }) => {
      const { half, resume } = await halfMadeFoo(NO_GIT_FILE_BUT_STILL_LISTED, how)
      expect(await resume()).toMatchObject({ ok: true })
      half.expectFinishedInPlace({ branch: 'worktree-foo' })
    }
  )

  it.each([oneOf(HALF_MADE_SHAPES)])(
    '%s, still refuses a new worktree of its name, and nothing in it changes',
    async (shape) => {
      const { s, tree } = await halfMadeFoo(shape, HOW_RESUMED[0])
      git('branch', '-D', 'worktree-foo')
      s.theirs.records.forgetUnusedAt(side.at(tree))
      const before = filesIn(tree)
      await expect(s.theirs.create(side.at(repo), 'foo')).rejects.toThrow(
        'Worktree directory already exists'
      )
      expect(filesIn(tree)).toEqual(before)
      expect(git('branch', '--list', 'worktree-foo')).toBe('')
    }
  )
})

describe('a worktree folder git needs more than an hour to make again, on this Mac', () => {
  const AN_HOUR_MS = 60 * 60_000
  const A_LIMIT_ON_THE_SCRIPT_THE_FAKE_CLOCK_CANNOT_REACH_IS_CUT_TO_MS = 500
  const A_RESUME_THAT_DOES_NOT_WAIT_ANSWERS_WITHIN_MS = 1000

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  })
  afterEach(() => void vi.useRealTimers())

  it.each(
    (['half made', 'gone'] as const).flatMap((folder) => [
      { folder, how: BOUND_RESUMES[0].how, secondSays: [] },
      {
        folder,
        how: BOUND_RESUMES[1].how,
        secondSays: [expect.objectContaining({ ok: false, message: A_FOLDER_BEING_PREPARED })]
      }
    ])
  )(
    '$folder: neither the resume that began it nor a second one gives up, starts a second git or starts the agent in the unfinished folder; once git is done the agent starts in the whole folder, by $how',
    async ({ folder, how, secondSays }) => {
      const { s, tree, half, resume } = await halfMadeFooOn(SIDES[0], HALF_MADE_SHAPES[0], how)
      if (folder === 'gone') fs.rmSync(tree, { recursive: true })
      const { gitsHeld, letGo } = gitHeldAsItWritesAFile(directory, repo)
      const { runScript } = THIS_MAC
      vi.spyOn(THIS_MAC, 'runScript').mockImplementation((script, args, timeoutMs) =>
        runScript(
          script,
          args,
          timeoutMs && A_LIMIT_ON_THE_SCRIPT_THE_FAKE_CLOCK_CANNOT_REACH_IS_CUT_TO_MS
        )
      )
      const said: { first: unknown[]; second: unknown[] } = { first: [], second: [] }
      const first = resume().then((answer) => void said.first.push(answer))
      await vi.waitFor(() => expect(gitsHeld()).toHaveLength(1), { timeout: 10_000 })
      const theGit = gitsHeld()

      vi.advanceTimersByTime(AN_HOUR_MS)
      const second = resume().then((answer) => void said.second.push(answer))
      await sleep(A_RESUME_THAT_DOES_NOT_WAIT_ANSWERS_WITHIN_MS)
      expect(said).toEqual({ first: [], second: secondSays })
      expect(s.launched).toEqual([])
      expect(gitsHeld()).toEqual(theGit)

      letGo()
      await Promise.all([first, second])
      expect(said.first).toEqual([expect.objectContaining({ ok: true })])
      if (folder === 'gone') half.expectMadeAnew({ branch: 'worktree-foo' })
      else half.expectFinishedInPlace({ branch: 'worktree-foo' })
      expect(s.launched.length > 0).toBe(how.includes('Claude Code'))
      for (const launch of s.launched) expect(launch).toEqual(WHOLE_AT_LAUNCH)
    }
  )
})

describe.each(SIDES)('a folder that is no half-made worktree, $where', (side) => {
  it.each(
    HOW_RESUMED.filter((how) => how !== IN_USE_AND_RESUMED_THERE).map((how, i) => ({
      how,
      paths: i % 2 ? 'relative' : 'absolute'
    }))
  )(
    'a whole worktree whose .git file holds $paths paths is left as the session left it, a file it deleted included, by $how',
    async ({ how, paths }) => {
      git('config', 'worktree.useRelativePaths', String(paths === 'relative'))
      const s = sharedFolder(side, lastRanInWithNoRecord(how))
      const made = await s.theirs.create(side.at(repo), 'foo')
      const tree = barePath(made.worktreePath)
      fs.rmSync(path.join(tree, 'file.txt'))
      fs.writeFileSync(path.join(tree, 'new.txt'), 'written by the session\n')
      const before = filesIn(tree)
      expect(await RESUMES[how](s, made.id, made.worktreePath)).toMatchObject({ ok: true })
      expect(filesIn(tree)).toEqual(before)
      expect(gitIn(tree, 'branch', '--show-current')).toBe('worktree-foo')
    }
  )

  it.each(
    CLAUDE_WITH_NO_RECORD.flatMap((how) => [
      { how, root: 'a git repository' },
      { how, root: 'no git repository' }
    ])
  )(
    'one a hook of another version-control tool made under .claude/worktrees of a root that is $root, with no .git and no worktree-<name> branch, is where the session starts again directly, unchanged, by $how',
    async ({ how, root }) => {
      const s = sharedFolder(side, lastRanInWithNoRecord(how))
      const dotGit = path.join(repo, '.git')
      if (root === 'no git repository') fs.rmSync(dotGit, { recursive: true })
      fs.mkdirSync(s.tree, { recursive: true })
      fs.writeFileSync(path.join(s.tree, 'work.txt'), 'kept by the other tool\n')
      expect(await RESUMES[how](s, '', side.at(s.tree))).toMatchObject({ ok: true })
      expect(s.launched.map((l) => barePath(l.cwd))).toEqual([s.tree])
      expect(filesIn(s.tree)).toEqual({ 'work.txt': 'kept by the other tool\n' })
      expect(fs.existsSync(path.join(dotGit, 'worktrees'))).toBe(false)
    }
  )
})

it.each(CLAUDE_WITH_NO_RECORD)(
  'a Claude Code session on another machine whose worktree folder is completely gone still starts, for the machine to put it in the workspace folder, and no worktree is made, by %s',
  async (how) => {
    const s = sharedFolder(SIDES[1], lastRanInWithNoRecord(how))
    git('worktree', 'add', '-q', '-b', 'worktree-foo', s.tree)
    git('worktree', 'remove', '--force', s.tree)
    expect(await RESUMES[how](s, '', SIDES[1].at(s.tree))).toMatchObject({ ok: true })
    expect(s.launched).toEqual([expect.objectContaining({ folderThere: false })])
    expect(fs.existsSync(s.tree)).toBe(false)
  }
)
