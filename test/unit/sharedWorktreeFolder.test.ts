import fs from 'fs'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  directory,
  git,
  repo,
  sharedFolder,
  SIDES,
  useSharedWorktreeFolder
} from './helpers/sharedWorktreeFolder'
import { TreeRemovals } from '../../src/main/treeRemovals'
import { localGitOut } from '../../src/main/host/localHost'
import { removeTree } from '../../src/plugins/sessions/main/sessionClose'
import { preparedKeyOf, removingTheWorktree } from '../../src/main/worktreesBeingPrepared'
import { barePath } from '../../src/shared/remoteKey'
import { machineHost } from './helpers/anotherMachine'
import { gitOnPath, realGit, recordArgv, restorePath } from './helpers/gitShim'

const LONG_ENOUGH_TO_TAKE_A_FOLDER_MS = 1000
const ROUNDS = 4

useSharedWorktreeFolder()

describe.each(SIDES)('a new Claude Code session in an existing worktree folder, $where', (side) => {
  it('counts as working there from its start until its tab ends, before Koloft knows the tab, so a close does not remove the folder under it', async () => {
    const s = sharedFolder(side)
    git('worktree', 'add', '-q', '-b', 'worktree-foo', s.tree)
    expect(s.claudeOccupant()).toBeNull()
    const starting = s.claudeStartsInTheFolder()
    expect(s.claudeOccupant()).not.toBeNull()
    await expect(starting).resolves.toMatchObject({ ok: true })
    expect(s.claudeOccupant()).not.toBeNull()
    s.claudeTabExits()
    expect(s.claudeOccupant()).toBeNull()
  })
})

describe.each(SIDES)('a Claude Code session resumed into its worktree, $where', (side) => {
  function withTheFolder(unboundIn?: string): ReturnType<typeof sharedFolder> {
    const s = sharedFolder(side, unboundIn)
    git('worktree', 'add', '-q', '-b', 'worktree-foo', s.tree)
    return s
  }

  it.each([
    { which: 'that last ran in the folder', unboundIn: undefined, clicked: false },
    { which: 'with no worktree record', unboundIn: '.', clicked: false },
    {
      which: 'started with -w, whose resume starts in the main folder',
      unboundIn: undefined,
      clicked: true
    }
  ])(
    'one $which counts as working there as it launches and until its tab ends, before Koloft knows the session in the tab',
    async ({ unboundIn, clicked }) => {
      const s = withTheFolder(unboundIn)
      await expect(clicked ? s.claudeClicked() : s.claudeResumes()).resolves.toMatchObject({
        ok: true
      })
      expect(s.launched).toEqual([
        expect.objectContaining({
          cwd: side.at(clicked ? path.dirname(path.dirname(path.dirname(s.tree))) : s.tree),
          treeOccupant: expect.any(String)
        })
      ])
      expect(s.claudeOccupant()).not.toBeNull()
      s.claudeTabExits()
      expect(s.claudeOccupant()).toBeNull()
    }
  )

  it('counts as working there from the moment the resume is asked for, while Koloft still looks at the folder', async () => {
    const s = withTheFolder()
    const resuming = s.claudeResumes()
    const occupantRightAway = s.claudeOccupant()
    await expect(resuming).resolves.toMatchObject({ ok: true })
    expect(occupantRightAway).not.toBeNull()
  })

  it('no longer counts as working there once its start failed', async () => {
    const s = withTheFolder()
    s.claudeStartsFail()
    await expect(s.claudeResumes()).resolves.toMatchObject({ ok: false })
    expect(s.launched).toEqual([expect.objectContaining({ treeOccupant: expect.any(String) })])
    expect(s.claudeOccupant()).toBeNull()
  })

  it('does not count as working there when it is resumed from the main folder into a new worktree of another name', async () => {
    const s = withTheFolder()
    await expect(s.claudeResumesRenamed('foo-2', side.at(repo))).resolves.toMatchObject({
      ok: true
    })
    expect(s.launched).toEqual([expect.objectContaining({ worktree: 'foo-2', treeOccupant: null })])
    expect(s.claudeOccupant()).toBeNull()
  })
})

describe.each(SIDES)(
  'a new Claude Code session in a worktree folder that is gone, $where',
  (side) => {
    it('is refused with the words the other agents use, and Claude Code is not started anywhere', async () => {
      const s = sharedFolder(side)
      git('worktree', 'add', '-q', '-b', 'worktree-foo', s.tree)
      await expect(s.claudeStartsInTheFolder()).resolves.toMatchObject({ ok: true })
      git('worktree', 'remove', '--force', s.tree)
      await expect(s.claudeStartsInTheFolder()).rejects.toThrow('The session folder is missing.')
      expect(s.launched).toHaveLength(1)
    })
  }
)

it('a new Claude Code session in a worktree on a machine Koloft cannot reach says why, not that the folder is missing', async () => {
  vi.spyOn(machineHost, 'dirExistsOrThrow').mockRejectedValue(new Error('ssh: connect refused'))
  const s = sharedFolder(SIDES[1])
  git('worktree', 'add', '-q', '-b', 'worktree-foo', s.tree)
  await expect(s.claudeStartsInTheFolder()).rejects.toThrow('ssh: connect refused')
  expect(s.launched).toEqual([])
})

describe.each(SIDES)(
  'a new Claude Code session in a worktree name only another agent still records, $where',
  (side) => {
    it('is refused with the sentence the other agents use, and Claude Code is not started on that name', async () => {
      const s = sharedFolder(side)
      const made = await s.theirs.create(side.at(repo), 'foo')
      git('worktree', 'remove', '--force', barePath(made.worktreePath))
      git('branch', '-D', 'worktree-foo')
      await expect(s.claudeStartsIn('foo')).rejects.toThrow(
        'This worktree name has a recovery record; recover it or choose a different name'
      )
      expect(s.launched).toEqual([])
      await expect(s.claudeStartsIn('bar')).resolves.toMatchObject({ ok: true })
      expect(s.launched).toEqual([expect.objectContaining({ worktree: 'bar' })])
    })

    it('is refused with the words the other agents use while any agent prepares or removes that folder', async () => {
      const s = sharedFolder(side)
      let done = (): void => {}
      const tree = side.at(path.join(fs.realpathSync(repo), '.claude', 'worktrees', 'foo'))
      s.preparing.set(preparedKeyOf(tree), new Promise<void>((r) => (done = r)))
      await expect(s.claudeStartsIn('foo')).rejects.toThrow(
        'Worktree preparation is already in progress'
      )
      done()
      expect(s.launched).toEqual([])
    })

    it('is refused the same way when the workspace is a subfolder of the repository', async () => {
      const s = sharedFolder(side)
      const made = await s.theirs.create(side.at(repo), 'foo')
      git('worktree', 'remove', '--force', barePath(made.worktreePath))
      git('branch', '-D', 'worktree-foo')
      fs.mkdirSync(path.join(repo, 'app'))
      await expect(s.claudeStartsIn('foo', path.join(repo, 'app'))).rejects.toThrow(
        'This worktree name has a recovery record; recover it or choose a different name'
      )
      expect(s.launched).toEqual([])
    })

    it('a Claude Code resume into a new worktree of that name is refused the same way', async () => {
      const s = sharedFolder(side)
      git('worktree', 'add', '-q', '-b', 'worktree-foo', s.tree)
      const made = await s.theirs.create(side.at(repo), 'foo-2')
      git('worktree', 'remove', '--force', barePath(made.worktreePath))
      git('branch', '-D', 'worktree-foo-2')
      await expect(s.claudeResumesRenamed('foo-2')).resolves.toEqual({
        ok: false,
        code: 'backend',
        message: 'This worktree name has a recovery record; recover it or choose a different name'
      })
      expect(s.launched).toEqual([])
      await expect(s.claudeResumesRenamed('foo-3')).resolves.toMatchObject({ ok: true })
      expect(s.launched).toEqual([expect.objectContaining({ worktree: 'foo-3' })])
    })
  }
)

async function onTheListBefore(
  preparing: Map<string, Promise<unknown>>,
  first: Promise<unknown>
): Promise<boolean> {
  let settled = false
  void first.finally(() => (settled = true))
  while (!preparing.size && !settled) await new Promise((r) => setImmediate(r))
  return preparing.size > 0
}

describe.each(SIDES)(
  'Claude Code and another agent rebuilding one missing worktree, $where',
  (side) => {
    afterEach(restorePath)

    function countingWorktreesMade(): () => number {
      const log = path.join(directory, 'git-calls')
      gitOnPath(directory, `#!/bin/sh\n${recordArgv(log)}exec "${realGit()}" "$@"\n`)
      return () =>
        fs
          .readFileSync(log, 'utf8')
          .split('\n')
          .filter((argv) => argv.includes('worktree\tadd')).length
    }

    async function missingFolder(): Promise<{
      s: ReturnType<typeof sharedFolder>
      id: string
      at: string
    }> {
      const s = sharedFolder(side)
      const made = await s.theirs.create(side.at(repo), 'foo')
      git('worktree', 'remove', '--force', barePath(made.worktreePath))
      return { s, id: made.id, at: made.worktreePath }
    }

    function bothEndInTheFolder(
      s: ReturnType<typeof sharedFolder>,
      at: string,
      claude: PromiseSettledResult<unknown>,
      other: PromiseSettledResult<unknown>
    ): void {
      expect(other).toMatchObject({ status: 'fulfilled', value: { state: 'ready' } })
      expect(claude).toMatchObject({ status: 'fulfilled', value: { ok: true } })
      expect(s.theirs.records.at(at)).toMatchObject({ state: 'ready' })
      expect(s.launched).toEqual([expect.objectContaining({ folderThere: true })])
      expect(fs.existsSync(path.join(s.tree, 'file.txt'))).toBe(true)
      expect(s.preparing.size).toBe(0)
    }

    it('when both start at the same moment, both resume in the folder and the other agent records it ready, not failed', async () => {
      for (let round = 0; round < ROUNDS; round++) {
        const { s, id, at } = await missingFolder()
        const [other, claude] = await Promise.allSettled([s.theirs.rebuild(id), s.claudeResumes()])
        bothEndInTheFolder(s, at, claude, other)
        git('worktree', 'remove', '--force', s.tree)
        git('branch', '-D', 'worktree-foo')
      }
    }, 30_000)

    it('when the other agent is already rebuilding it, Claude Code waits and resumes in the folder that agent made, without removing or making it again', async () => {
      const { s, id, at } = await missingFolder()
      const worktreesMade = countingWorktreesMade()
      const other = s.theirs.rebuild(id)
      expect(await onTheListBefore(s.preparing, other)).toBe(true)
      const claude = s.claudeResumes()
      bothEndInTheFolder(s, at, ...(await Promise.allSettled([claude, other])))
      expect(worktreesMade()).toBe(1)
    })

    it('when Claude Code is already rebuilding it, the other agent waits and takes the folder Claude Code made, recording it ready', async () => {
      const { s, id, at } = await missingFolder()
      const worktreesMade = countingWorktreesMade()
      const claude = s.claudeResumes()
      expect(await onTheListBefore(s.preparing, claude)).toBe(true)
      const other = s.theirs.rebuild(id)
      bothEndInTheFolder(s, at, ...(await Promise.allSettled([claude, other])))
      expect(worktreesMade()).toBe(1)
    })
  }
)

describe.each(SIDES)(
  'resuming a Claude Code session into its worktree while another agent works there, $where',
  (side) => {
    it('asks where to resume, naming that session, and resumes straight in once nobody works there', async () => {
      let atWork: string | null = 'A Codex session at work'
      const s = sharedFolder(side, undefined, (dir) => (dir === side.at(s.tree) ? atWork : null))
      git('worktree', 'add', '-q', '-b', 'worktree-foo', s.tree)
      await expect(s.claudePlan()).resolves.toMatchObject({
        action: 'dialog',
        occupiedBy: 'A Codex session at work'
      })
      atWork = null
      await expect(s.claudePlan()).resolves.toMatchObject({ action: 'direct' })
    })

    it('offers a new worktree name no agent keeps a recovery record for, and resuming there is not refused', async () => {
      const s = sharedFolder(side, undefined, (dir) =>
        dir === side.at(s.tree) ? 'A Codex session at work' : null
      )
      git('worktree', 'add', '-q', '-b', 'worktree-foo', s.tree)
      const made = await s.theirs.create(side.at(repo), 'foo-2')
      git('worktree', 'remove', '--force', barePath(made.worktreePath))
      git('branch', '-D', 'worktree-foo-2')
      const plan = await s.claudePlan()
      expect(plan).toMatchObject({ action: 'dialog', renamedName: 'foo-3' })
      await expect(
        s.claudeResumesRenamed((plan as { renamedName: string }).renamedName)
      ).resolves.toMatchObject({ ok: true })
    })
  }
)

describe('a session closed for good while another agent wants its worktree, on this Mac', () => {
  const side = SIDES[0]

  async function whileTheCloseRemovesIt<T>(
    s: ReturnType<typeof sharedFolder>,
    meanwhile: () => Promise<T>
  ): Promise<PromiseSettledResult<T>> {
    let release = (): void => {}
    const removalHeld = new Promise<void>((r) => (release = r))
    let reached = (): void => {}
    const removalReached = new Promise<void>((r) => (reached = r))
    const closing = removingTheWorktree(
      { preparing: s.preparing, treeRemovals: new TreeRemovals() },
      s.tree,
      async () => {
        reached()
        await removalHeld
        return removeTree(localGitOut, {
          root: repo,
          treeRoot: s.tree,
          worktreeName: 'foo',
          branches: []
        })
      }
    )
    await removalReached
    const other = meanwhile()
    await Promise.race([
      other.catch(() => undefined),
      new Promise((r) => setTimeout(r, LONG_ENOUGH_TO_TAKE_A_FOLDER_MS))
    ])
    release()
    await closing
    const [settled] = await Promise.allSettled([other])
    return settled
  }

  it('another agent that starts a session in the folder while the close removes it waits, and is refused instead of taking a folder that is then deleted', async () => {
    const s = sharedFolder(side)
    const made = await s.theirs.create(side.at(repo), 'foo')
    const taking = await whileTheCloseRemovesIt(s, () =>
      s.theirs.adopt(side.at(repo), made.worktreePath)
    )
    expect(taking).toMatchObject({
      status: 'rejected',
      reason: new Error('The checkout is not a worktree of this repository')
    })
    expect(fs.existsSync(s.tree)).toBe(false)
  })

  it('a new Claude Code session started in the folder while the close removes it waits for the removal, and is refused instead of starting in a folder that is then deleted', async () => {
    const s = sharedFolder(side)
    await s.theirs.create(side.at(repo), 'foo')
    const started = await whileTheCloseRemovesIt(s, s.claudeStartsInTheFolder)
    expect(started).toMatchObject({
      status: 'rejected',
      reason: new Error('The session folder is missing.')
    })
    expect(s.launched).toEqual([])
  })

  it('a Claude Code resume into the folder while the close removes it waits for the removal, then makes the folder again and starts in it', async () => {
    const s = sharedFolder(side)
    await s.theirs.create(side.at(repo), 'foo')
    const resumed = await whileTheCloseRemovesIt(s, s.claudeResumes)
    expect(resumed).toMatchObject({ status: 'fulfilled', value: { ok: true } })
    expect(s.launched).toEqual([expect.objectContaining({ folderThere: true })])
    expect(fs.existsSync(path.join(s.tree, 'file.txt'))).toBe(true)
  })

  it('a Claude Code resume of a session with no worktree record, last in a subfolder of the folder, waits for the removal and does not start in the deleted folder', async () => {
    const s = sharedFolder(side, 'src')
    await s.theirs.create(side.at(repo), 'foo')
    fs.mkdirSync(path.join(s.tree, 'src'))
    const resumed = await whileTheCloseRemovesIt(s, s.claudeResumes)
    expect(resumed).toMatchObject({
      status: 'fulfilled',
      value: { ok: false, code: 'cwd-missing' }
    })
    expect(s.launched).toEqual([])
  })
})
