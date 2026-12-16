import { describe, expect, it } from 'vitest'
import type { CronEffort, OwnPick, SessionDefaults } from '../../src/shared/types'
import { pickByLayers, takesOwnDefaults } from '../../src/shared/sessionDefaults'
import { resolvePick } from '../../src/shared/sessionPicks'
import {
  A_FOLDER_WITH_NO_REPOSITORY_IS_ASKED_AGAIN_AFTER_MS,
  projectDefaults,
  SET_ONCE_CONNECTED
} from '../../src/main/projectDefaults'

const LMH: CronEffort[] = ['low', 'medium', 'high']

describe('which launches take a model and thinking by layers — a task’s own, the workspace’s, Koloft’s — and from which layer', () => {
  it('only a fresh launch that names neither: a resume, or one an agent gave a model or an effort, keeps what it has', () => {
    expect(takesOwnDefaults({})).toBe(true)
    expect(takesOwnDefaults({ resumeSessionId: 's1' })).toBe(false)
    expect(takesOwnDefaults({ model: 'opus' })).toBe(false)
    expect(takesOwnDefaults({ effort: 'low' })).toBe(false)
  })

  it('takes the model from the first layer that sets one and the thinking from the first that sets one, so a layer that sets only the model leaves the thinking to the next one down', () => {
    const task: OwnPick = { model: 'fable' }
    const workspace: OwnPick = { model: 'sonnet' }
    const koloft: OwnPick = { model: 'opus', effort: 'high' }
    expect(pickByLayers([task, workspace, koloft])).toEqual({ model: 'fable', effort: 'high' })
    expect(pickByLayers([{}, workspace, koloft])).toEqual({ model: 'sonnet', effort: 'high' })
    expect(pickByLayers([undefined, undefined, koloft])).toEqual(koloft)
    expect(pickByLayers([{ effort: 'low' }, workspace, koloft])).toEqual({
      model: 'sonnet',
      effort: 'low'
    })
  })

  it('names nothing when no layer sets a model or a thinking, so the agent starts on its own', () => {
    expect(pickByLayers([{}, undefined, {}])).toBeUndefined()
    expect(pickByLayers([])).toBeUndefined()
  })
})

describe('a model an agent names for a sub-session it starts', () => {
  // AGY§21
  it('still runs a model a signed-in account stopped listing on Hydrogen, saying so', () => {
    const signedIn = [{ id: 'gemini-4-hydrogen', efforts: LMH }]
    expect(
      resolvePick(
        'agy',
        { model: 'flash', effort: 'low' },
        { standInForTheStrongestModel: null, listed: signedIn }
      )
    ).toEqual({
      ok: true,
      pick: { model: 'gemini-4-hydrogen', effort: 'low' },
      note: 'This account has no flash model, so it runs on gemini-4-hydrogen.'
    })
  })
})

describe('where a workspace’s session defaults are kept', () => {
  const keeper = (repo: string | null, reachable = true) => {
    let saved: Record<string, SessionDefaults> = {}
    const store = projectDefaults({
      rootOf: (dir) => dir.replace(/\/\.claude\/worktrees\/.*$/, ''),
      reachable: async () => {
        if (!reachable) throw new Error('down')
      },
      repoOf: async () => repo,
      saved: () => saved,
      save: (all) => {
        saved = all
      },
      now: () => 0
    })
    return { store, saved: () => saved }
  }

  it('under the GitHub repository, so a worktree of it finds what was set for the workspace', async () => {
    const { store, saved } = keeper('octo/app')
    await store.write('/work/app', () => ({ picks: { claude: { model: 'opus' } } }))
    expect(Object.keys(saved())).toEqual(['octo/app'])
    expect(await store.of('/work/app/.claude/worktrees/fix')).toEqual({
      picks: { claude: { model: 'opus' } }
    })
  })

  it('under the folder when it is on no GitHub repository, and an empty save removes it', async () => {
    const { store, saved } = keeper(null)
    await store.write('/work/notes', () => ({ picks: {}, rules: 'Use sonnet.' }))
    expect(saved()).toEqual({ '/work/notes': { picks: {}, rules: 'Use sonnet.' } })
    await store.write('/work/notes', () => undefined)
    expect(saved()).toEqual({})
  })

  it('asks git afresh, at most once in a while per folder, when the lookup it kept says no repository, so a lookup that failed for a moment does not hide what was saved', async () => {
    let lookups: string[] = []
    let now = 0
    const saved: Record<string, SessionDefaults> = {
      'octo/app': { picks: { codex: { model: 'sol' } } }
    }
    const store = projectDefaults({
      rootOf: (dir) => dir,
      reachable: async () => {},
      repoOf: async (root, fresh) => {
        lookups = [...lookups, `${fresh ? 'fresh' : 'kept'} ${root}`]
        return fresh && root === '/work/app' ? 'octo/app' : null
      },
      saved: () => saved,
      save: () => {},
      now: () => now
    })
    expect(await store.of('/work/app')).toEqual({ picks: { codex: { model: 'sol' } } })
    expect(await store.of('/work/app')).toEqual({ picks: { codex: { model: 'sol' } } })
    expect(await store.of('/work/notes')).toBeUndefined()
    expect(await store.of('/work/notes')).toBeUndefined()
    expect(lookups).toEqual([
      'kept /work/app',
      'fresh /work/app',
      'kept /work/app',
      'kept /work/notes',
      'fresh /work/notes',
      'kept /work/notes'
    ])
    lookups = []
    now = A_FOLDER_WITH_NO_REPOSITORY_IS_ASKED_AGAIN_AFTER_MS
    await store.of('/work/notes')
    expect(lookups).toEqual(['kept /work/notes', 'fresh /work/notes'])
  })

  it('still finds what was set for a folder once it gets a GitHub repository with none of its own, and keeps it under the repository from the next save on', async () => {
    const forFolder: SessionDefaults = { picks: { claude: { model: 'sonnet' } } }
    const forRepo: SessionDefaults = { picks: { claude: { model: 'opus' } } }
    const keeperOf = (before: Record<string, SessionDefaults>) => {
      let saved = before
      const store = projectDefaults({
        rootOf: (dir) => dir.replace(/\/\.claude\/worktrees\/.*$/, ''),
        reachable: async () => {},
        repoOf: async () => 'octo/app',
        saved: () => saved,
        save: (all) => {
          saved = all
        },
        now: () => 0
      })
      return { store, saved: () => saved }
    }

    const moved = keeperOf({ '/work/app': forFolder })
    expect(await moved.store.of('/work/app/.claude/worktrees/fix')).toEqual(forFolder)
    expect(await moved.store.read('/work/app')).toEqual(forFolder)
    await moved.store.write(
      '/work/app',
      (was) => was && { ...was, picks: { claude: { model: 'opus' } } }
    )
    expect(moved.saved()).toEqual({ 'octo/app': { picks: { claude: { model: 'opus' } } } })
    await moved.store.write('/work/app', () => undefined)
    expect(moved.saved()).toEqual({})

    const both = keeperOf({ '/work/app': forFolder, 'octo/app': forRepo })
    expect(await both.store.of('/work/app')).toEqual(forRepo)
    expect(await both.store.read('/work/app')).toEqual(forRepo)
    await both.store.write('/work/app', (was) => was)
    expect(both.saved()).toEqual({ '/work/app': forFolder, 'octo/app': forRepo })
  })

  it('asks nothing at all while no workspace has defaults', async () => {
    let lookups = 0
    const store = projectDefaults({
      rootOf: (dir) => dir,
      reachable: async () => {},
      repoOf: async () => {
        lookups++
        return null
      },
      saved: () => ({}),
      save: () => {},
      now: () => 0
    })
    expect(await store.of('/work/app')).toBeUndefined()
    expect(lookups).toBe(0)
  })

  it('refuses to read or save while the machine cannot be reached, so nothing lands under the folder of a repository', async () => {
    const { store, saved } = keeper(null, false)
    await expect(store.read('ssh://box/srv/api')).rejects.toThrow(SET_ONCE_CONNECTED)
    await expect(
      store.write('ssh://box/srv/api', () => ({ picks: { claude: { effort: 'low' } } }))
    ).rejects.toThrow(SET_ONCE_CONNECTED)
    expect(saved()).toEqual({})
  })
})
