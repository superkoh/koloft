import { describe, it, expect } from 'vitest'
import path from 'path'
import {
  MachineOutOfReach,
  occupantName,
  planResume,
  rebuildRefused,
  worktreeHomeRoot,
  worktreeNameAround,
  type ResumeProbes
} from '../../src/main/resumePlan'
import { PLACEHOLDER_TITLES, type SessionRow, type WorktreeStateMeta } from '@shared/types'
import { formatRemoteKey } from '@shared/remoteKey'

const REPO = '/repo'
const WT = '/repo/.claude/worktrees/session-tab'

const binding: WorktreeStateMeta = {
  originalCwd: REPO,
  worktreePath: WT,
  worktreeName: 'session-tab',
  worktreeBranch: 'worktree-session-tab',
  originalHeadCommit: 'abc1234'
}

function row(over: Partial<SessionRow> = {}): SessionRow {
  return {
    id: 's1',
    backendId: 'claude',
    host: 'local',
    title: 'a session',
    worktree: 'session-tab',
    cwd: REPO,
    running: false,
    invalidCwd: false,
    mtime: 1,
    ...over
  }
}

function probes(over: Partial<ResumeProbes> = {}): ResumeProbes {
  return {
    dirExists: (p) => p === REPO || p === WT,
    halfMade: async () => false,
    occupantOf: () => null,
    branchExists: async () => true,
    headAt: async () => 'head9876',
    ...over
  }
}

describe('planResume: sessions with no worktree binding', () => {
  it('reports not-found when no row carries the id', async () => {
    expect(await planResume(undefined, probes())).toEqual({
      action: 'unavailable',
      reason: 'not-found'
    })
  })

  it('resumes directly in the recorded cwd', async () => {
    expect(await planResume(row(), probes())).toEqual({ action: 'direct', cwd: REPO })
  })

  it('is unavailable when the recorded cwd is a plain dir that is gone', async () => {
    expect(await planResume(row({ cwd: '/gone' }), probes())).toEqual({
      action: 'unavailable',
      reason: 'no-cwd'
    })
  })
})

describe('planResume: unbound session whose cwd WAS a claude worktree (§4 left box)', () => {
  const inWorktree = row({ cwd: WT, worktree: 'session-tab' })
  const gone = { dirExists: (p: string) => p === REPO }

  it('rebuilds at the recorded path, on the branch the worktree name derives', async () => {
    expect(await planResume(inWorktree, probes(gone))).toEqual({
      action: 'rebuild',
      worktreeName: 'session-tab',
      worktreePath: WT,
      branch: 'worktree-session-tab',
      baseRef: 'worktree-session-tab',
      resumeCwd: WT
    })
  })

  it("bases the rebuild on the repo's head when that branch is gone too", async () => {
    const plan = await planResume(inWorktree, probes({ ...gone, branchExists: async () => false }))
    expect(plan).toMatchObject({
      action: 'rebuild',
      branch: 'worktree-session-tab',
      baseRef: 'head9876'
    })
  })

  it('rebuilds it on another machine too, where the recorded folder carries the machine’s name', async () => {
    const repo = formatRemoteKey('devbox', REPO)
    const tree = formatRemoteKey('devbox', WT)
    const branchAskedIn: string[] = []
    const plan = await planResume(
      row({ cwd: tree, worktree: 'session-tab', host: 'ssh' }),
      probes({
        dirExists: (p) => p === repo,
        branchExists: async (at) => {
          branchAskedIn.push(at)
          return false
        }
      })
    )
    expect(plan).toEqual({
      action: 'rebuild',
      worktreeName: 'session-tab',
      worktreePath: tree,
      branch: 'worktree-session-tab',
      baseRef: 'head9876',
      resumeCwd: tree
    })
    expect(branchAskedIn).toEqual([repo])
  })

  it('stays unavailable when the repo can supply no baseline at all', async () => {
    const plan = await planResume(
      inWorktree,
      probes({ ...gone, branchExists: async () => false, headAt: async () => null })
    )
    expect(plan).toEqual({ action: 'unavailable', reason: 'no-cwd' })
  })
})

const occupied = {
  occupantOf: () => 'Refactor sessions',
  branchExists: async (_repo: string, branch: string) => branch === 'worktree-session-tab'
}

describe('planResume: bound session whose worktree still exists', () => {
  const bound = row({ worktreeState: binding })

  // CC§3
  it('resumes silently from originalCwd, never the worktree (claude re-enters it), when nobody else is in it', async () => {
    expect(await planResume(bound, probes())).toEqual({ action: 'direct', cwd: REPO })
  })

  it('opens the dialog when another running session works in the worktree (D9)', async () => {
    expect(await planResume(bound, probes(occupied))).toEqual({
      action: 'dialog',
      worktreePath: WT,
      worktreeName: 'session-tab',
      occupiedBy: 'Refactor sessions',
      resumeCwd: REPO,
      renamedName: 'session-tab-2'
    })
  })

  it('picks the first free renamed worktree name', async () => {
    const taken = new Set([WT, REPO, WT + '-2', WT + '-3'])
    const plan = await planResume(bound, probes({ ...occupied, dirExists: (p) => taken.has(p) }))
    expect(plan).toMatchObject({ renamedName: 'session-tab-4' })
  })

  it('skips a renamed name whose removed worktree still has a recovery record', async () => {
    const plan = await planResume(
      bound,
      probes({ ...occupied, recorded: (p) => p === WT + '-2' || p === WT + '-3' })
    )
    expect(plan).toMatchObject({ renamedName: 'session-tab-4' })
  })

  // CC§3
  it('skips a renamed name whose folder is gone but whose branch is left', async () => {
    const left = new Set(['worktree-session-tab', 'worktree-session-tab-2'])
    const plan = await planResume(
      bound,
      probes({ ...occupied, branchExists: async (_repo, branch) => left.has(branch) })
    )
    expect(plan).toMatchObject({ renamedName: 'session-tab-3' })
  })

  it('still opens the dialog, offering no renamed worktree, when every numbered name is taken', async () => {
    expect(await planResume(bound, probes({ ...occupied, dirExists: () => true }))).toEqual({
      action: 'dialog',
      worktreePath: WT,
      worktreeName: 'session-tab',
      occupiedBy: 'Refactor sessions',
      resumeCwd: REPO
    })
  })
})

describe('planResume: bound session whose worktree is gone (rebuild)', () => {
  const bound = row({ worktreeState: binding })
  const gone = { dirExists: (p: string) => p === REPO }

  it('checks out the surviving branch at the recorded path', async () => {
    expect(await planResume(bound, probes(gone))).toEqual({
      action: 'rebuild',
      worktreeName: 'session-tab',
      worktreePath: WT,
      branch: 'worktree-session-tab',
      baseRef: 'worktree-session-tab',
      resumeCwd: REPO
    })
  })

  it('falls back to the recorded head commit when the branch is gone too', async () => {
    const plan = await planResume(bound, probes({ ...gone, branchExists: async () => false }))
    expect(plan).toMatchObject({ action: 'rebuild', baseRef: 'abc1234' })
  })
})

describe('planResume: a session whose folder has no working .git of its own', () => {
  const noGitOfItsOwn = { halfMade: async () => true }
  const rebuiltAtItsPath = {
    action: 'rebuild',
    worktreePath: WT,
    branch: 'worktree-session-tab',
    baseRef: 'worktree-session-tab'
  }

  it.each([
    { what: 'its recorded worktree', session: row({ worktreeState: binding }) },
    { what: 'a .claude/worktrees folder it recorded no worktree for', session: row({ cwd: WT }) }
  ])('rebuilds $what as if it were gone, on its branch', async ({ session }) => {
    expect(await planResume(session, probes(noGitOfItsOwn))).toMatchObject(rebuiltAtItsPath)
  })

  // CC§3
  it('resumes directly in a .claude/worktrees folder with no worktree-<name> branch, which another version-control tool made', async () => {
    const plan = await planResume(
      row({ cwd: WT }),
      probes({ ...noGitOfItsOwn, branchExists: async () => false })
    )
    expect(plan).toEqual({ action: 'direct', cwd: WT })
  })

  it('resumes directly in a folder outside .claude/worktrees', async () => {
    expect(await planResume(row(), probes(noGitOfItsOwn))).toEqual({ action: 'direct', cwd: REPO })
  })
})

describe('planResume: the resume start follows the transcript slug (§1✎)', () => {
  const bound = row({ worktreeState: binding })

  it('starts a root-slug transcript at the original cwd (claude re-enters itself)', async () => {
    expect(await planResume(bound, probes(), REPO)).toEqual({ action: 'direct', cwd: REPO })
  })

  it('starts a worktree-slug transcript in the worktree itself', async () => {
    expect(await planResume(bound, probes(), WT)).toEqual({ action: 'direct', cwd: WT })
  })

  it('carries that start into the dialog and the rebuild alike', async () => {
    const dialog = await planResume(bound, probes(occupied), WT)
    expect(dialog).toMatchObject({ action: 'dialog', resumeCwd: WT })
    const rebuild = await planResume(bound, probes({ dirExists: (p) => p === REPO }), WT)
    expect(rebuild).toMatchObject({ action: 'rebuild', resumeCwd: WT })
  })

  it('falls back to the original cwd for any other bucket (unknown included)', async () => {
    expect(await planResume(bound, probes(), '/repo/.claude/worktrees/other')).toMatchObject({
      cwd: REPO
    })
    expect(await planResume(bound, probes())).toMatchObject({ cwd: REPO })
  })
})

describe('planResume: the machine a remote session lives on cannot be reached (its folder probe fails)', () => {
  const unreachable = { action: 'unavailable', reason: 'unreachable' }
  const sshFailed = async (): Promise<never> => {
    throw new MachineOutOfReach('ssh: connect to host lab port 22: Connection refused')
  }
  const onTheMachine = (p: string): string => formatRemoteKey('lab', p)

  it('says unreachable, not that the folder is gone, when the folder probe fails', async () => {
    expect(
      await planResume(row({ cwd: onTheMachine('/gone') }), probes({ dirExists: sshFailed }))
    ).toEqual(unreachable)
  })

  it('says unreachable rather than rebuilding a worktree it could not look at', async () => {
    expect(
      await planResume(
        row({ cwd: onTheMachine(WT), worktree: 'session-tab' }),
        probes({ dirExists: sshFailed })
      )
    ).toEqual(unreachable)
    expect(
      await planResume(
        row({ cwd: onTheMachine(REPO), worktreeState: binding }),
        probes({ dirExists: sshFailed })
      )
    ).toEqual(unreachable)
  })

  it('only the machine being out of reach reads as unreachable: any other probe error is passed on as an error', async () => {
    const lookupBroke = (): string | null => {
      throw new TypeError('occupant lookup broke')
    }
    await expect(
      planResume(
        row({ cwd: onTheMachine(REPO), worktreeState: binding }),
        probes({ occupantOf: lookupBroke })
      )
    ).rejects.toThrow('occupant lookup broke')
  })
})

describe('worktreeHomeRoot', () => {
  it('derives the repo root of a claude worktree checkout', () => {
    expect(worktreeHomeRoot(WT)).toBe(REPO)
    expect(worktreeHomeRoot(path.join('/a/b', '.claude', 'worktrees', 'x'))).toBe('/a/b')
  })

  it('names the repo root of a checkout on another machine as a folder of that machine', () => {
    expect(worktreeHomeRoot(formatRemoteKey('lab', WT))).toBe(formatRemoteKey('lab', REPO))
  })

  it('refuses any path that is not one level under a .claude/worktrees home', () => {
    expect(worktreeHomeRoot('/repo/src/thing')).toBeNull()
    expect(worktreeHomeRoot('/repo/.claude/worktrees/x/nested')).toBeNull()
    expect(worktreeHomeRoot('relative/.claude/worktrees/x')).toBeNull()
    expect(worktreeHomeRoot(formatRemoteKey('lab', `${WT}/nested`))).toBeNull()
  })
})

describe('the reason a worktree could not be rebuilt', () => {
  const reasonOf = (said: string): string | undefined => rebuildRefused(new Error(said)).reason

  it.each([
    {
      which: 'the progress line of git',
      before: "Preparing worktree (checking out 'worktree-wt')\n",
      kept: "fatal: '/repo/wt' is a missing but locked worktree;\nuse 'add -f -f' to override",
      shown: "fatal: '/repo/wt' is a missing but locked worktree; use 'add -f -f' to override"
    },
    {
      which: 'the line Node puts before what git said',
      before: 'Command failed: git -C /repo rev-parse HEAD\n',
      kept: 'error: object file is empty\nfatal: bad object HEAD',
      shown: 'error: object file is empty fatal: bad object HEAD'
    }
  ])('is every error line git printed, on one line, without $which', ({ before, kept, shown }) => {
    expect(reasonOf(`${before}${kept}\n`)).toBe(shown)
  })

  it('is the whole text on one line when git printed no error line, and nothing at all when there is no text', () => {
    expect(reasonOf('The recorded repository has changed\nNot a  fatal: line')).toBe(
      'The recorded repository has changed Not a fatal: line'
    )
    expect(reasonOf('')).toBeUndefined()
  })

  it('is cut at 400 characters, counted from the error line, and then ends in …', () => {
    const long = `fatal: ${'x'.repeat(500)}`
    expect(reasonOf(`Preparing worktree\n${long}`)).toBe(`${long.slice(0, 400)}…`)
  })
})

describe('occupantName', () => {
  it('falls back to the session id for every backend placeholder title', () => {
    for (const placeholder of Object.values(PLACEHOLDER_TITLES)) {
      expect(occupantName({ title: placeholder, sessionId: 'sess-1' })).toBe('sess-1')
    }
    expect(occupantName({ title: 'Real title', sessionId: 'sess-1' })).toBe('Real title')
  })
})

describe('worktreeNameAround', () => {
  it('names the worktree a folder sits in, from its top or from deeper down', () => {
    expect(worktreeNameAround(WT)).toBe('session-tab')
    expect(worktreeNameAround(path.join(WT, 'src', 'deep'))).toBe('session-tab')
  })

  it('names nothing for a folder outside any .claude/worktrees home', () => {
    expect(worktreeNameAround(REPO)).toBeUndefined()
    expect(worktreeNameAround('/repo/.claude/worktrees')).toBeUndefined()
  })
})
