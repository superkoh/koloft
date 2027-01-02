import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BackgroundFile } from '../../src/main/backgroundFile'
import { SessionStore, sessionKeyOn } from '../../src/agents/kit/main/sessionStore'
import { SESSION_BACKENDS } from '@shared/sessionBackend'
import {
  SessionWorktrees,
  type WorktreesOfEveryAgent
} from '../../src/agents/kit/main/sessionWorktrees'
import { worktreesOfOneAgent } from './helpers/worktreesOfOneAgent'
import {
  gitThatWaitsAfterItsNextWorktreeAdd,
  gitWhoseNextWorktreeAddIsStoppedMidCheckout,
  restorePath,
  someoneElseMakesTheFolderJustBeforeGitCall
} from './helpers/gitShim'
import {
  MACHINE,
  machineHost,
  machineIo,
  machineThatAnswers,
  SHARED_CONNECTION_IS_FULL
} from './helpers/anotherMachine'
import { CONNECTION_FULL_NOTICE, UNREACHABLE_NOTICE } from '../../src/shared/types'
import { filesIn, leaveHalfMade, NO_GIT_FILE_BUT_STILL_LISTED } from './helpers/halfMadeWorktree'
import { isGone, reopenLeftWorktree, type TreeIo } from '../../src/main/sessionWorktrees'
import { barePath, formatRemoteKey } from '../../src/shared/remoteKey'

const storeKey = sessionKeyOn(SESSION_BACKENDS[0], 'Test')

const alone = (): WorktreesOfEveryAgent => worktreesOfOneAgent(() => store)

const SIDES = [
  {
    where: 'on this Mac',
    make: (s = store, every = alone()) => new SessionWorktrees(s, every),
    at: (p: string) => p,
    machine: undefined
  },
  {
    where: 'on another machine over ssh',
    make: (s = store, every = alone()) => new SessionWorktrees(s, every, () => machineIo),
    at: (p: string) => formatRemoteKey(MACHINE, p),
    machine: machineThatAnswers
  }
]

let directory: string
let repo: string
let store: SessionStore
let worktrees: SessionWorktrees

function git(...args: string[]): string {
  return execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

beforeEach(() => {
  directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-session-worktrees-')))
  repo = path.join(directory, 'repo with spaces')
  fs.mkdirSync(repo)
  git('init', '--initial-branch=main')
  git('config', 'user.name', 'Worktree test')
  git('config', 'user.email', 'test@example.invalid')
  fs.writeFileSync(path.join(repo, 'file.txt'), 'initial\n')
  git('add', 'file.txt')
  git('commit', '-m', 'Initial')
  store = new SessionStore(path.join(directory, 'sessions.json'), storeKey)
  worktrees = new SessionWorktrees(store, alone())
})

afterEach(async () => {
  vi.restoreAllMocks()
  await BackgroundFile.whenAllWritten()
  fs.rmSync(directory, { recursive: true, force: true })
})

describe('SessionWorktrees', () => {
  it('records ownership before creating a worktree, and adopts it without losing dirty changes', async () => {
    const save = store.putResource.bind(store)
    const states: string[] = []
    vi.spyOn(store, 'putResource').mockImplementation((resource) => {
      if (resource.state === 'creating') expect(fs.existsSync(resource.worktreePath)).toBe(false)
      states.push(resource.state)
      save(resource)
    })
    const resource = await worktrees.create(repo, 'one')
    expect(states).toEqual(['creating', 'ready'])
    expect(resource.worktreeBranch).toBe('worktree-one')
    fs.writeFileSync(path.join(resource.worktreePath, 'file.txt'), 'unfinished edit\n')
    const adopted = await worktrees.adopt(repo, resource.worktreePath)
    expect(adopted.id).toBe(resource.id)
    expect(fs.readFileSync(path.join(resource.worktreePath, 'file.txt'), 'utf8')).toBe(
      'unfinished edit\n'
    )
    expect(store.listResources()).toHaveLength(1)
  })

  it('does not create a checkout if saving its intent fails', async () => {
    vi.spyOn(store, 'putResource').mockImplementation(() => {
      throw new Error('disk full')
    })
    await expect(worktrees.create(repo, 'blocked')).rejects.toThrow('disk full')
    expect(fs.existsSync(path.join(repo, '.claude/worktrees/blocked'))).toBe(false)
    expect(git('branch', '--list', 'worktree-blocked')).toBe('')
  })

  it('rebuilds a manually deleted checkout on the surviving branch, preserving its commits', async () => {
    const resource = await worktrees.create(repo, 'one')
    fs.writeFileSync(path.join(resource.worktreePath, 'new.txt'), 'committed')
    git('-C', resource.worktreePath, 'add', 'new.txt')
    git('-C', resource.worktreePath, 'commit', '-m', 'Worktree change')
    const latest = git('-C', resource.worktreePath, 'rev-parse', 'HEAD')
    fs.rmSync(resource.worktreePath, { recursive: true })
    const rebuilt = await worktrees.rebuild(resource.id)
    expect(git('-C', rebuilt.worktreePath, 'rev-parse', 'HEAD')).toBe(latest)
    expect(fs.readFileSync(path.join(rebuilt.worktreePath, 'new.txt'), 'utf8')).toBe('committed')
  })

  it('rebuilds at the recorded baseline when both checkout and branch were removed', async () => {
    const resource = await worktrees.create(repo, 'one')
    git('worktree', 'remove', resource.worktreePath)
    git('branch', '-D', resource.worktreeBranch!)
    fs.writeFileSync(path.join(repo, 'later.txt'), 'later')
    git('add', 'later.txt')
    git('commit', '-m', 'Later main')
    const rebuilt = await worktrees.rebuild(resource.id)
    expect(git('-C', rebuilt.worktreePath, 'rev-parse', 'HEAD')).toBe(resource.originalHeadCommit)
    expect(fs.existsSync(path.join(rebuilt.worktreePath, 'later.txt'))).toBe(false)
  })

  it('creates a renamed recovery checkout without changing the old checkout', async () => {
    const resource = await worktrees.create(repo, 'one')
    fs.writeFileSync(path.join(resource.worktreePath, 'file.txt'), 'keep this dirty edit')
    const renamed = await worktrees.prepareRenamed(resource.id, 'two')
    expect(renamed.id).not.toBe(resource.id)
    expect(renamed.worktreeBranch).toBe('worktree-two')
    expect(fs.readFileSync(path.join(resource.worktreePath, 'file.txt'), 'utf8')).toBe(
      'keep this dirty edit'
    )
    expect(store.listResources()).toHaveLength(2)
  })

  it('recovers a worktree that moved to another branch in place, and remembers that branch for later rebuilds', async () => {
    const resource = await worktrees.create(repo, 'one')
    git('-C', resource.worktreePath, 'switch', '-c', 'pr-branch')
    const recovered = await worktrees.rebuild(resource.id)
    expect(recovered.id).toBe(resource.id)
    expect(recovered.worktreeBranch).toBe('pr-branch')
    expect(git('-C', resource.worktreePath, 'branch', '--show-current')).toBe('pr-branch')
    fs.rmSync(resource.worktreePath, { recursive: true })
    const rebuilt = await worktrees.rebuild(resource.id)
    expect(git('-C', rebuilt.worktreePath, 'branch', '--show-current')).toBe('pr-branch')
  })

  it('a worktree name stays recorded after its folder and branch are gone, so no new worktree takes it', async () => {
    const resource = await worktrees.create(repo, 'one')
    git('worktree', 'remove', resource.worktreePath)
    git('branch', '-D', 'worktree-one')
    await expect(worktrees.create(repo, 'one')).rejects.toThrow('recovery record')
  })

  it('refuses a locked missing worktree without modifying it', async () => {
    const resource = await worktrees.create(repo, 'one')
    git('worktree', 'lock', resource.worktreePath)
    fs.rmSync(resource.worktreePath, { recursive: true })
    await expect(worktrees.rebuild(resource.id)).rejects.toThrow('locked')
    expect(git('worktree', 'list', '--porcelain')).toContain('locked')
    expect(store.getResource(resource.id)?.state).toBe('failed')
  })

  it('adopts an existing detached checkout without changing its branch or files', async () => {
    const checkout = path.join(directory, 'outside namespace')
    git('worktree', 'add', '--detach', checkout, 'HEAD')
    fs.writeFileSync(path.join(checkout, 'file.txt'), 'dirty detached checkout')
    const adopted = await worktrees.adopt(repo, checkout)
    expect(adopted.managed).toBe(false)
    expect(adopted.worktreeBranch).toBeNull()
    expect(fs.readFileSync(path.join(checkout, 'file.txt'), 'utf8')).toBe('dirty detached checkout')
  })

  it('rejects invalid names and name collisions without touching an existing checkout', async () => {
    await expect(worktrees.create(repo, '../escape')).rejects.toThrow('Invalid worktree name')
    const resource = await worktrees.create(repo, 'one')
    await expect(worktrees.create(repo, 'one')).rejects.toThrow('already exists')
    expect(fs.existsSync(path.join(resource.worktreePath, 'file.txt'))).toBe(true)
    expect(store.listResources()).toHaveLength(1)
  })
})

describe.each(SIDES)(
  'two agents, each with its own records, and one worktree folder $where',
  (side) => {
    let otherStore: SessionStore
    let everyAgent: WorktreesOfEveryAgent
    let mine: SessionWorktrees
    let other: SessionWorktrees
    const files = (p: string): string => path.join(barePath(p), 'file.txt')
    const states = (): string[] =>
      [...store.listResources(), ...otherStore.listResources()].map((r) => r.state)

    beforeEach(() => {
      otherStore = new SessionStore(path.join(directory, 'other-sessions.json'), storeKey)
      everyAgent = {
        recorded: (dir: string) =>
          [store, otherStore].some((s) => s.listResources().some((r) => r.worktreePath === dir)),
        preparing: new Map<string, Promise<unknown>>()
      }
      mine = side.make(store, everyAgent)
      other = side.make(otherStore, everyAgent)
    })

    it('a name the other agent still has a recovery record of is refused, and nothing is made or recorded', async () => {
      const theirs = await other.create(side.at(repo), 'foo')
      git('worktree', 'remove', barePath(theirs.worktreePath))
      git('branch', '-D', 'worktree-foo')
      await expect(mine.create(side.at(repo), 'foo')).rejects.toThrow(
        'This worktree name has a recovery record; recover it or choose a different name'
      )
      expect(store.listResources()).toEqual([])
      expect(fs.existsSync(barePath(theirs.worktreePath))).toBe(false)
      expect(git('branch', '--list', 'worktree-foo')).toBe('')
      expect(otherStore.listResources()).toEqual([theirs])
    })

    it('when both agents rebuild the folder they both recorded at once, one builds it, the other waits for it and takes the folder, and no record is marked failed', async () => {
      const theirs = await other.create(side.at(repo), 'foo')
      const ours = await mine.adopt(side.at(repo), theirs.worktreePath)
      fs.rmSync(barePath(theirs.worktreePath), { recursive: true })
      const [a, b] = await Promise.all([mine.rebuild(ours.id), other.rebuild(theirs.id)])
      expect([a.worktreePath, b.worktreePath]).toEqual([theirs.worktreePath, theirs.worktreePath])
      expect(fs.existsSync(files(theirs.worktreePath))).toBe(true)
      expect(states()).toEqual(['ready', 'ready'])
    })
  }
)

describe.each(SIDES)(
  'a git worktree add stopped before its checkout ended, in a workspace $where',
  (side) => {
    const treeOf = (name: string): string => path.join(repo, '.claude', 'worktrees', name)

    beforeEach(() => {
      worktrees = side.make()
    })

    afterEach(() => {
      restorePath()
    })

    it('a rebuild leaves no folder behind and keeps the branch with its commits, so the next rebuild makes the worktree', async () => {
      const resource = await worktrees.create(side.at(repo), 'one')
      const tree = barePath(resource.worktreePath)
      fs.writeFileSync(path.join(tree, 'new.txt'), 'committed')
      git('-C', tree, 'add', 'new.txt')
      git('-C', tree, 'commit', '-m', 'Worktree change')
      const latest = git('-C', tree, 'rev-parse', 'HEAD')
      fs.rmSync(tree, { recursive: true })
      const stopped = gitWhoseNextWorktreeAddIsStoppedMidCheckout(directory, tree)

      await expect(worktrees.rebuild(resource.id)).rejects.toThrow()
      expect(fs.existsSync(stopped)).toBe(true)
      expect(fs.existsSync(tree)).toBe(false)
      expect(git('rev-parse', 'refs/heads/worktree-one')).toBe(latest)

      const rebuilt = await worktrees.rebuild(resource.id)
      expect(rebuilt.state).toBe('ready')
      expect(git('-C', tree, 'rev-parse', 'HEAD')).toBe(latest)
      expect(fs.readFileSync(path.join(tree, 'new.txt'), 'utf8')).toBe('committed')
    })

    it('a new worktree leaves no folder behind and keeps its branch and its recovery record, and recovering that record makes the worktree on that branch', async () => {
      const stopped = gitWhoseNextWorktreeAddIsStoppedMidCheckout(directory, treeOf('one'))

      await expect(worktrees.create(side.at(repo), 'one')).rejects.toThrow()
      expect(fs.existsSync(stopped)).toBe(true)
      expect(fs.existsSync(treeOf('one'))).toBe(false)
      expect(git('branch', '--list', '--format=%(refname:short)', 'worktree-one')).toBe(
        'worktree-one'
      )
      const [record] = store.listResources()
      expect(record.state).toBe('failed')

      const recovered = await worktrees.rebuild(record.id)
      expect(recovered.state).toBe('ready')
      expect(git('-C', treeOf('one'), 'branch', '--show-current')).toBe('worktree-one')
      expect(fs.readFileSync(path.join(treeOf('one'), 'file.txt'), 'utf8')).toBe('initial\n')
    })

    it('a new worktree started from another worktree that has commits of its own leaves no folder behind and that other worktree, its branch and its commits untouched, and recovering the new one makes it at those commits', async () => {
      const first = await worktrees.create(side.at(repo), 'one')
      const firstTree = barePath(first.worktreePath)
      fs.writeFileSync(path.join(firstTree, 'new.txt'), 'committed')
      git('-C', firstTree, 'add', 'new.txt')
      git('-C', firstTree, 'commit', '-m', 'Worktree change')
      const latest = git('-C', firstTree, 'rev-parse', 'HEAD')
      const stopped = gitWhoseNextWorktreeAddIsStoppedMidCheckout(directory, treeOf('two'))

      await expect(worktrees.prepareRenamed(first.id, 'two')).rejects.toThrow()
      expect(fs.existsSync(stopped)).toBe(true)
      expect(fs.existsSync(treeOf('two'))).toBe(false)
      expect(git('rev-parse', 'refs/heads/worktree-one')).toBe(latest)
      expect(git('-C', firstTree, 'rev-parse', 'HEAD')).toBe(latest)
      expect(fs.readFileSync(path.join(firstTree, 'new.txt'), 'utf8')).toBe('committed')

      const record = store.listResources().find((r) => r.worktreeName === 'two')!
      await worktrees.rebuild(record.id)
      expect(git('-C', treeOf('two'), 'branch', '--show-current')).toBe('worktree-two')
      expect(git('-C', treeOf('two'), 'rev-parse', 'HEAD')).toBe(latest)
    })
  }
)

describe.each(SIDES)(
  'a folder someone else makes, with a file in it, where a worktree is being made, $where',
  (side) => {
    afterEach(restorePath)

    const treeOf = (name: string): string => path.join(repo, '.claude', 'worktrees', name)

    it.each([
      {
        making: 'a new worktree',
        begin: async (name: string) => () => worktrees.create(side.at(repo), name)
      },
      {
        making: 'a missing worktree again',
        begin: async (name: string) => {
          const { id } = await worktrees.create(side.at(repo), name)
          fs.rmSync(treeOf(name), { recursive: true })
          return () => worktrees.rebuild(id)
        }
      }
    ])(
      'is never deleted and its file stays as it is at whichever moment of making $making it appears, and the making is refused unless it made that very folder a worktree',
      async ({ begin }) => {
        worktrees = side.make()
        const theirFile = { name: 'theirs.txt', text: 'only copy' }
        let refused = 0
        for (let nth = 1, appeared = true; appeared; nth++) {
          const tree = treeOf(`round-${nth}`)
          const make = await begin(`round-${nth}`)
          const itAppeared = someoneElseMakesTheFolderJustBeforeGitCall(
            directory,
            tree,
            nth,
            theirFile
          )
          const [ended] = await Promise.allSettled([make()])
          restorePath()
          appeared = itAppeared()
          if (!appeared) {
            expect(ended.status).toBe('fulfilled')
          } else if (ended.status === 'fulfilled') {
            expect(filesIn(tree)).toMatchObject({ [theirFile.name]: theirFile.text })
            expect(git('-C', tree, 'rev-parse', '--show-toplevel')).toBe(tree)
          } else {
            expect(filesIn(tree)).toEqual({ [theirFile.name]: theirFile.text })
            refused++
          }
        }
        expect(refused).toBeGreaterThan(0)
      }
    )
  }
)

const LONG_ENOUGH_TO_ADOPT_A_FOLDER_MS = 1000
const GIT_ADDS_A_WORKTREE_WITHIN_MS = 15_000

// PLATFORM§33
describe('a folder on another machine that looks half made and of which Koloft has no record, as a Codex or Antigravity session there starts again', () => {
  const [refusedLine] = SHARED_CONNECTION_IS_FULL.stderr.split('\n')

  const looksHalfMadeWhenGitSays = (said: { code: number; stderr: string }): Promise<boolean> => {
    const tree = path.join(repo, '.claude', 'worktrees', 'half')
    fs.mkdirSync(tree, { recursive: true })
    const io: TreeIo = {
      ...machineIo,
      git: async () => {
        throw Object.assign(new Error(said.stderr), { code: said.code })
      }
    }
    return new SessionWorktrees(store, alone(), () => io).halfMadeWithNoRecord(
      formatRemoteKey(MACHINE, tree)
    )
  }

  it('says that too many tabs share one connection when that one is full as git is asked for its branch, and that the machine cannot be reached only when it is out of reach', async () => {
    await expect(looksHalfMadeWhenGitSays(SHARED_CONNECTION_IS_FULL)).rejects.toThrow(
      CONNECTION_FULL_NOTICE
    )
    await expect(
      looksHalfMadeWhenGitSays({ code: 255, stderr: 'ssh: connect to host lab: timed out' })
    ).rejects.toThrow(UNREACHABLE_NOTICE)
  })

  it('takes what git answers over a login of its own, after the full connection refused the question, as its answer', async () => {
    const stderr = `${refusedLine}\nfatal: not a git repository`
    expect(await looksHalfMadeWhenGitSays({ code: 128, stderr })).toBe(false)
  })
})

describe('while one agent is still making a worktree folder over ssh, after its git worktree add', () => {
  afterEach(restorePath)

  async function caughtAfterAdd(thenEndsWith?: { code: number; saying: string }) {
    const otherStore = new SessionStore(path.join(directory, 'other-sessions.json'), storeKey)
    const everyAgent: WorktreesOfEveryAgent = { recorded: () => true, preparing: new Map() }
    const at = formatRemoteKey(MACHINE, repo)
    const theirs = await new SessionWorktrees(
      otherStore,
      worktreesOfOneAgent(() => otherStore),
      () => machineIo
    ).create(at, 'foo')
    const ours = await new SessionWorktrees(store, alone(), () => machineIo).adopt(
      at,
      theirs.worktreePath
    )
    fs.rmSync(barePath(theirs.worktreePath), { recursive: true })
    const { added, finish } = gitThatWaitsAfterItsNextWorktreeAdd(directory, thenEndsWith)
    const order: string[] = []
    const building = new SessionWorktrees(otherStore, everyAgent, () => machineIo)
      .rebuild(theirs.id)
      .finally(() => order.push('built'))
    await vi.waitFor(() => expect(fs.existsSync(added)).toBe(true), GIT_ADDS_A_WORKTREE_WITHIN_MS)
    const mine = new SessionWorktrees(store, everyAgent, () => machineIo)
    return { at, ours, mine, building, order, finish }
  }

  it('another agent rebuilding its record of the same folder waits until the folder is done, then takes it', async () => {
    const { ours, mine, building, order, finish } = await caughtAfterAdd()
    const waiting = mine.rebuild(ours.id).finally(() => order.push('waited'))
    await new Promise((resolve) => setTimeout(resolve, LONG_ENOUGH_TO_ADOPT_A_FOLDER_MS))
    finish()
    await Promise.all([building, waiting])
    expect(order).toEqual(['built', 'waited'])
    expect(store.getResource(ours.id)?.state).toBe('ready')
  })

  it('when that making fails, the agent waiting on it fails too and does not take the half-made folder', async () => {
    const { ours, mine, building, finish } = await caughtAfterAdd({
      code: 1,
      saying: 'The post-checkout hook failed'
    })
    const waiting = mine.rebuild(ours.id)
    finish()
    await expect(building).rejects.toThrow('The post-checkout hook failed')
    await expect(waiting).rejects.toThrow('The post-checkout hook failed')
  })

  it('another agent making a new worktree of that name is told the making is in progress', async () => {
    const { at, mine, building, finish } = await caughtAfterAdd()
    await expect(mine.create(at, 'foo')).rejects.toThrow(
      'Worktree preparation is already in progress'
    )
    finish()
    await building
  })
})

it('one agent asked twice at once to rebuild the same record builds it once and refuses the second ask', async () => {
  const resource = await worktrees.create(repo, 'one')
  fs.rmSync(resource.worktreePath, { recursive: true })
  const [first, second] = await Promise.allSettled([
    worktrees.rebuild(resource.id),
    worktrees.rebuild(resource.id)
  ])
  expect(first.status).toBe('fulfilled')
  expect(String((second as PromiseRejectedResult).reason)).toContain(
    'Worktree preparation is already in progress'
  )
  expect(store.getResource(resource.id)?.state).toBe('ready')
})

it('an agent that found the folder missing just before another agent finished rebuilding it takes the folder, and no record is marked failed', async () => {
  const otherStore = new SessionStore(path.join(directory, 'other-sessions.json'), storeKey)
  const everyAgent: WorktreesOfEveryAgent = {
    recorded: () => true,
    preparing: new Map<string, Promise<unknown>>()
  }
  let otherDone!: () => void
  const afterOther = new Promise<void>((resolve) => (otherDone = resolve))
  let firstLook = true
  const lateIo: TreeIo = {
    ...machineIo,
    exists: async (p) => {
      const there = await machineIo.exists(p)
      if (firstLook) {
        firstLook = false
        await afterOther
      }
      return there
    }
  }
  const at = formatRemoteKey(MACHINE, repo)
  const other = new SessionWorktrees(otherStore, everyAgent, () => machineIo)
  const theirs = await new SessionWorktrees(
    otherStore,
    worktreesOfOneAgent(() => otherStore),
    () => machineIo
  ).create(at, 'foo')
  const mine = new SessionWorktrees(store, everyAgent, () => lateIo)
  const ours = await new SessionWorktrees(store, alone(), () => machineIo).adopt(
    at,
    theirs.worktreePath
  )
  fs.rmSync(barePath(theirs.worktreePath), { recursive: true })
  const late = mine.rebuild(ours.id)
  await other.rebuild(theirs.id)
  otherDone()
  await late
  expect(fs.existsSync(path.join(barePath(theirs.worktreePath), 'file.txt'))).toBe(true)
  expect([...store.listResources(), ...otherStore.listResources()].map((r) => r.state)).toEqual([
    'ready',
    'ready'
  ])
})

it.each(SIDES)(
  'a folder $where is gone only when nothing can hide it: not while it is there, nor while a folder above it cannot be searched, there or not',
  async ({ at, machine }) => {
    const above = path.join(repo, '.claude', 'worktrees')
    const tree = path.join(above, "it's one")
    const gone = (): Promise<boolean> => isGone(at(tree), machine)
    const goneWhileNobodyMaySearch = async (folder: string): Promise<boolean> => {
      fs.chmodSync(folder, 0o000)
      try {
        return await gone()
      } finally {
        fs.chmodSync(folder, 0o755)
      }
    }
    fs.mkdirSync(tree, { recursive: true })
    expect(await gone()).toBe(false)
    expect(await goneWhileNobodyMaySearch(tree)).toBe(false)
    expect(await goneWhileNobodyMaySearch(above)).toBe(false)
    expect(await goneWhileNobodyMaySearch(path.dirname(above))).toBe(false)
    fs.rmdirSync(tree)
    expect(await goneWhileNobodyMaySearch(above)).toBe(false)
    expect(await gone()).toBe(true)
    fs.rmSync(path.dirname(above), { recursive: true })
    expect(await gone()).toBe(true)
  }
)

it.each([{ code: 255 }, { code: null }])(
  'a machine that cannot be asked (ssh exit code $code) never says a folder is gone: asking it fails',
  async ({ code }) => {
    const unreachable = {
      sh: async () => ({ code, stdout: Buffer.from(''), stderr: 'ssh: connect refused' })
    }
    await expect(isGone(formatRemoteKey(MACHINE, repo), unreachable)).rejects.toThrow(
      'connect refused'
    )
  }
)

const linkToRepo = (): string => path.join(directory, 'link to repo')
const THROUGH_A_LINK = {
  ...SIDES[1],
  where: 'on another machine over ssh, reached through a link',
  at: (p: string) => SIDES[1].at(p.replace(repo, linkToRepo()))
}

// CC§3 PLATFORM§30
describe.each([...SIDES, THROUGH_A_LINK])(
  'reopening the worktree left whose folder is gone, in a workspace $where',
  (side) => {
    let tree: string
    const inTree = (...args: string[]): string => git('-C', tree, ...args)
    const commit = (dir: string, file: string): string => {
      fs.writeFileSync(path.join(dir, file), 'committed')
      git('-C', dir, 'add', file)
      git('-C', dir, 'commit', '-m', `Add ${file}`)
      return git('-C', dir, 'rev-parse', 'HEAD')
    }
    const deletedWhileLocked = (): void => {
      git('worktree', 'lock', tree)
      fs.rmSync(tree, { recursive: true })
    }
    const allOnOriginsDefaultBranch = (): void => {
      git('update-ref', 'refs/remotes/origin/main', 'worktree-left')
      git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    }
    const branches = (): string[] => git('branch', '--format=%(refname:short)').split('\n').sort()
    const reopen = (
      name = 'left',
      machine: Parameters<typeof reopenLeftWorktree>[3] = side.machine
    ) =>
      reopenLeftWorktree(
        { git: machineHost.gitOut, dirExists: machineHost.dirExistsOrThrow, held: () => false },
        side.at(repo),
        name,
        machine
      )

    beforeEach(() => {
      fs.symlinkSync(repo, linkToRepo())
      tree = path.join(repo, '.claude', 'worktrees', 'left')
      git('worktree', 'add', '-b', 'worktree-left', tree)
    })

    it.each([
      { was: 'on its own branch worktree-left', then: () => {} },
      {
        was: 'on fix/abc, both with commits',
        then: () => inTree('switch', '-c', 'fix/abc'),
        branch: 'fix/abc'
      },
      {
        was: 'on fix/abc with no commit of its own',
        then: () => inTree('switch', '-c', 'fix/abc', 'main')
      },
      {
        was: 'stopped in the middle of a rebase',
        then: () => {
          fs.writeFileSync(path.join(repo, 'left-work.txt'), 'a conflict')
          git('add', 'left-work.txt')
          git('commit', '-m', 'The same file on main')
          expect(() => inTree('rebase', 'main')).toThrow()
        }
      },
      {
        was: 'at the commit a detached main is at',
        then: (work: string) => git('checkout', '--detach', work)
      },
      { was: 'and now typed as Left', then: () => {}, name: 'Left' }
    ])(
      'a folder deleted while git held it locked, $was, is there again under its own name, on the branch that holds its work',
      async ({ then, name, branch = 'worktree-left' }) => {
        const work = commit(tree, 'left-work.txt')
        then(work)
        deletedWhileLocked()
        commit(repo, 'later.txt')
        expect(await reopen(name)).toEqual({ tree: side.at(tree), branch })
        expect(inTree('branch', '--show-current')).toBe(branch)
        expect(inTree('rev-parse', 'HEAD')).toBe(work)
        expect(inTree('status', '--porcelain')).toBe('')
      }
    )

    it.each([
      { left: 'all on the main checkout’s branch too' },
      {
        left: 'all on origin’s default branch too',
        leave: () => {
          commit(tree, 'merged.txt')
          allOnOriginsDefaultBranch()
        }
      },
      {
        left: 'all on main too, as are fix/abc’s',
        leave: () => inTree('switch', '-c', 'fix/abc'),
        kept: ['fix/abc']
      }
    ])(
      'worktree-left whose commits are $left is not reopened: it alone is deleted, and the name makes a new worktree at the current commit',
      async ({ leave, kept = [] }) => {
        leave?.()
        deletedWhileLocked()
        const now = commit(repo, 'later.txt')
        expect(await reopen()).toBeUndefined()
        expect(branches()).toEqual([...kept, 'main'])
        await side.make().create(side.at(repo), 'left')
        expect(inTree('rev-parse', 'HEAD')).toBe(now)
      }
    )

    it('a commit no branch holds is refused each time, with how to keep it, and git’s record of it stays', async () => {
      inTree('switch', '--detach')
      const work = commit(tree, 'left-work.txt').slice(0, 7)
      deletedWhileLocked()
      const before = [git('worktree', 'list', '--porcelain'), branches()]
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(reopen()).rejects.toThrow(
          new RegExp(`on commit ${work}, .*"git branch <new name> ${work}"`)
        )
        expect([git('worktree', 'list', '--porcelain'), branches()]).toEqual(before)
      }
      expect(fs.existsSync(tree)).toBe(false)
    })

    it.each([
      { why: 'the command failed', code: 1, says: 'No answer came back' },
      { why: 'the connection was lost', code: 255, says: 'The connection to this machine was lost' }
    ])(
      'when making the folder got no answer as $why, that is what is said, and the next try still finds the renamed branch it was on',
      async ({ code, says }) => {
        git('branch', '-m', 'worktree-left', 'fix/abc')
        commit(tree, 'left-work.txt')
        deletedWhileLocked()
        const noAnswer = {
          ...machineThatAnswers,
          sh: async () => ({ code, stdout: Buffer.from(''), stderr: '' })
        }
        await expect(reopen('left', noAnswer)).rejects.toThrow(says)
        expect(await reopen()).toEqual({ tree: side.at(tree), branch: 'fix/abc' })
      }
    )

    it.each([
      { its: 'with commits of its own', arrange: () => {} },
      { its: 'with no commit of its own', arrange: allOnOriginsDefaultBranch }
    ])(
      'a folder whose making was interrupted is finished in place on its branch, $its, and nothing in it is lost',
      async ({ arrange }) => {
        const halfMade = leaveHalfMade(repo, tree, NO_GIT_FILE_BUT_STILL_LISTED)
        arrange()
        expect(await reopen()).toEqual({ tree: side.at(tree), branch: 'worktree-left' })
        halfMade.expectItsCommittedFilesBackInPlace({ branch: 'worktree-left' })
      }
    )

    it('a branch another worktree has checked out is refused with git’s reason; it stays at its commit though it has none of its own, and no folder is made', async () => {
      const elsewhere = path.join(directory, 'elsewhere')
      git('worktree', 'remove', tree)
      git('worktree', 'add', elsewhere, 'worktree-left')
      const before = git('rev-parse', 'worktree-left')
      commit(repo, 'later.txt')
      await expect(reopen()).rejects.toThrow(
        /'worktree-left' is already (used by worktree|checked out) at/
      )
      expect(git('rev-parse', 'worktree-left')).toBe(before)
      expect(git('-C', elsewhere, 'status', '--porcelain', '--branch')).toBe('## worktree-left')
      expect(fs.existsSync(tree)).toBe(false)
    })

    it('does nothing while the folder is there, and nothing when no such branch is left', async () => {
      const before = git('rev-parse', 'worktree-left')
      commit(repo, 'later.txt')
      fs.writeFileSync(path.join(tree, 'file.txt'), 'unfinished edit')
      expect(await reopen()).toBeUndefined()
      expect(git('rev-parse', 'worktree-left')).toBe(before)
      expect(fs.readFileSync(path.join(tree, 'file.txt'), 'utf8')).toBe('unfinished edit')

      git('worktree', 'remove', '--force', tree)
      git('branch', '-D', 'worktree-left')
      expect(await reopen()).toBeUndefined()
      expect(fs.existsSync(tree)).toBe(false)
      expect(git('branch', '--list', 'worktree-left')).toBe('')
    })

    it.each([
      { left: 'that is there', arrange: () => git('worktree', 'lock', tree), held: false },
      { left: 'gone but held by another agent', arrange: () => deletedWhileLocked(), held: true }
    ])(
      'typing Left where names keep their case never touches the worktree left $left',
      async ({ arrange, held }) => {
        arrange()
        const state = () => [
          git('worktree', 'list', '--porcelain'),
          branches(),
          fs.existsSync(path.join(tree, 'file.txt'))
        ]
        const before = state()
        const dirExists = async (dir: string): Promise<boolean> => {
          const { dir: parent, base } = path.parse(barePath(dir))
          return fs.existsSync(parent) && fs.readdirSync(parent).includes(base)
        }
        const reopened = reopenLeftWorktree(
          { git: machineHost.gitOut, dirExists, held: (at) => held && at === side.at(tree) },
          side.at(repo),
          'Left',
          side.machine
        )
        expect(await reopened).toBeUndefined()
        expect(state()).toEqual(before)
      }
    )
  }
)

describe.each(SIDES)('the files .worktreeinclude lists, in a workspace $where', (side) => {
  beforeEach(() => {
    worktrees = side.make()
  })

  it('copies into a new or rebuilt checkout exactly the files .worktreeinclude lists that git ignores, never a link', async () => {
    const write = (rel: string, text: string): void => {
      fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
      fs.writeFileSync(path.join(repo, rel), text)
    }
    write('.gitignore', '.env\nsecrets/\nbuild/\nlink.env\n')
    write('.worktreeinclude', '.env\nsecrets/\nnotes.txt\nlink.env\n')
    git('add', '.gitignore', '.worktreeinclude')
    git('commit', '-m', 'Ignore rules')
    write('.env', 'PORT=3000\n')
    write('secrets/key.txt', 'k')
    write('build/out.js', 'built')
    write('notes.txt', 'untracked, not ignored')
    fs.symlinkSync('.env', path.join(repo, 'link.env'))
    const copied = (worktreePath: string): string[] =>
      ['.env', 'secrets/key.txt', 'build/out.js', 'notes.txt', 'link.env'].filter((rel) =>
        fs.existsSync(path.join(barePath(worktreePath), rel))
      )

    const resource = await worktrees.create(side.at(repo), 'one')
    const tree = barePath(resource.worktreePath)
    expect(copied(resource.worktreePath)).toEqual(['.env', 'secrets/key.txt'])
    expect(fs.readFileSync(path.join(tree, '.env'), 'utf8')).toBe('PORT=3000\n')

    fs.rmSync(tree, { recursive: true })
    const rebuilt = await worktrees.rebuild(resource.id)
    expect(copied(rebuilt.worktreePath)).toEqual(['.env', 'secrets/key.txt'])
  })

  it('calls a worktree untouched only while it is a Koloft-made one on its own worktree-<name> branch at the commit it was made from, with no change, no new file and no ignored file, in an ignored folder too, but unchanged copies from the main checkout', async () => {
    fs.writeFileSync(path.join(repo, '.gitignore'), '.env\nsecrets/\nbuild/\n')
    fs.writeFileSync(path.join(repo, '.worktreeinclude'), '.env\nsecrets/\n')
    git('add', '.gitignore', '.worktreeinclude')
    git('commit', '-m', 'Ignore rules')
    fs.writeFileSync(path.join(repo, '.env'), 'PORT=3000\n')
    fs.mkdirSync(path.join(repo, 'secrets'))
    fs.writeFileSync(path.join(repo, 'secrets', 'key.txt'), 'k')
    let n = 0
    const untouchedAfter = async (touch: (tree: string) => void): Promise<boolean> => {
      const resource = await worktrees.create(side.at(repo), `case-${++n}`)
      touch(barePath(resource.worktreePath))
      return worktrees.untouched(resource)
    }
    const inTree = (tree: string, ...args: string[]): string => git('-C', tree, ...args)

    expect(await untouchedAfter(() => {})).toBe(true)
    expect(
      await untouchedAfter((tree) => fs.writeFileSync(path.join(tree, 'file.txt'), 'edit\n'))
    ).toBe(false)
    expect(
      await untouchedAfter((tree) => fs.writeFileSync(path.join(tree, 'new.txt'), 'new\n'))
    ).toBe(false)
    expect(
      await untouchedAfter((tree) => fs.writeFileSync(path.join(tree, '.env'), 'PORT=4000\n'))
    ).toBe(false)
    expect(
      await untouchedAfter((tree) => fs.writeFileSync(path.join(tree, 'secrets', 'key.txt'), 'K'))
    ).toBe(false)
    expect(
      await untouchedAfter((tree) => fs.writeFileSync(path.join(tree, 'secrets', 'extra.txt'), 'e'))
    ).toBe(false)
    expect(
      await untouchedAfter((tree) => {
        fs.mkdirSync(path.join(tree, 'build'))
        fs.writeFileSync(path.join(tree, 'build', 'out.js'), 'built')
      })
    ).toBe(false)
    expect(
      await untouchedAfter((tree) => {
        fs.writeFileSync(path.join(tree, 'new.txt'), 'new\n')
        inTree(tree, 'add', 'new.txt')
        inTree(tree, 'commit', '-m', 'Worktree change')
      })
    ).toBe(false)
    expect(await untouchedAfter((tree) => inTree(tree, 'switch', '-c', 'pr-branch'))).toBe(false)

    const checkout = path.join(directory, 'adopted')
    git('worktree', 'add', '-b', 'worktree-adopted', checkout)
    expect(await worktrees.untouched(await worktrees.adopt(side.at(repo), side.at(checkout)))).toBe(
      false
    )
  })
})
