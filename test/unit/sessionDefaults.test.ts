import { describe, expect, it } from 'vitest'
import type { CronEffort, OwnPick, SessionDefaults } from '../../src/shared/types'
import { pickByLayers, takesOwnDefaults } from '../../src/shared/sessionDefaults'
import { resolveOwnPick, resolvePick } from '../../src/shared/sessionPicks'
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

describe('the model and thinking a session the owner starts runs on', () => {
  it('starts Claude on fable even with no fable allowance left: the owner picked it', () => {
    expect(resolveOwnPick('claude', { model: 'fable', effort: 'high' }, undefined)).toEqual({
      pick: { model: 'fable', effort: 'high' }
    })
  })

  it('turns a Codex or Antigravity family into the newest model of it the account lists', () => {
    const listed = [
      { id: 'gpt-6-sol', efforts: LMH },
      { id: 'gpt-6.1-sol', efforts: LMH }
    ]
    expect(resolveOwnPick('codex', { model: 'sol', effort: 'low' }, listed)).toEqual({
      pick: { model: 'gpt-6.1-sol', effort: 'low' }
    })
  })

  it('drops a thinking level the model does not take and starts anyway', () => {
    const listed = [{ id: 'gemini-4-hydrogen', efforts: ['low', 'high'] as CronEffort[] }]
    expect(resolveOwnPick('agy', { model: 'hydrogen', effort: 'medium' }, listed)).toEqual({
      pick: { model: 'gemini-4-hydrogen' }
    })
    expect(resolveOwnPick('agy', { effort: 'medium' }, undefined)).toEqual({ pick: {} })
  })

  it('starts Carbon on Hydrogen when the account has neither Carbon nor Neon, and says so', () => {
    const listed = [{ id: 'gemini-4-hydrogen', efforts: LMH }]
    expect(resolveOwnPick('agy', { model: 'carbon', effort: 'high' }, listed)).toEqual({
      pick: { model: 'gemini-4-hydrogen', effort: 'high' },
      note: 'This account has no carbon model, so it runs on gemini-4-hydrogen.'
    })
  })

  it('starts Neon on Hydrogen when the account has no Neon, at Hydrogen’s highest level when it lacks the one asked, and says so', () => {
    const hydrogenOnly = [{ id: 'gemini-4-hydrogen', efforts: LMH }]
    expect(resolveOwnPick('agy', { model: 'neon', effort: 'medium' }, hydrogenOnly)).toEqual({
      pick: { model: 'gemini-4-hydrogen', effort: 'medium' },
      note: 'This account has no neon model, so it runs on gemini-4-hydrogen.'
    })
    expect(resolveOwnPick('agy', { model: 'neon', effort: 'xhigh' }, hydrogenOnly)).toEqual({
      pick: { model: 'gemini-4-hydrogen', effort: 'high' },
      note: 'This account has no neon model, so it runs on gemini-4-hydrogen at high.'
    })
    const both = [
      { id: 'gemini-4-neon', efforts: [...LMH, 'xhigh'] as CronEffort[] },
      ...hydrogenOnly
    ]
    expect(resolveOwnPick('agy', { model: 'neon', effort: 'xhigh' }, both)).toEqual({
      pick: { model: 'gemini-4-neon', effort: 'xhigh' }
    })
  })

  it('starts Neon on Hydrogen when the account’s models cannot be read, as not every account has Neon', () => {
    expect(resolveOwnPick('agy', { model: 'neon', effort: 'medium' }, undefined)).toEqual({
      pick: { model: 'gemini-4-hydrogen', effort: 'medium' },
      note: "Koloft could not read this account's models, so it runs on gemini-4-hydrogen."
    })
  })

  // AGY§21
  it('starts a model or family saved before a signed-in account stopped listing it on Hydrogen, saying so, and on it where the account still lists it', () => {
    const signedIn = [{ id: 'gemini-4-hydrogen', efforts: LMH }]
    for (const model of [
      'flash',
      'argon',
      'gemini-4-argon',
      'gemini-4-argon-low',
      'gemini-3.8-flash',
      'gemini-3.1-pro'
    ])
      expect(resolveOwnPick('agy', { model, effort: 'low' }, signedIn)).toEqual({
        pick: { model: 'gemini-4-hydrogen', effort: 'low' },
        note: `This account has no ${model} model, so it runs on gemini-4-hydrogen.`
      })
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
    const apiKey = [...signedIn, { id: 'gemini-3.8-flash', efforts: LMH }]
    expect(resolveOwnPick('agy', { model: 'flash', effort: 'low' }, apiKey)).toEqual({
      pick: { model: 'gemini-3.8-flash', effort: 'low' }
    })
    expect(resolveOwnPick('codex', { model: 'mistral' }, [])).toEqual({
      pick: { model: 'mistral' }
    })
  })

  it('passes a full model name the owner typed straight through', () => {
    expect(resolveOwnPick('codex', { model: 'gpt-7-nova' }, [])).toEqual({
      pick: { model: 'gpt-7-nova' }
    })
    expect(
      resolveOwnPick('codex', { model: 'gpt-7-nova' }, [{ id: 'gpt-6.1-sol', efforts: LMH }])
    ).toEqual({ pick: { model: 'gpt-7-nova' } })
  })

  describe('a scheduled job’s or Assist’s Carbon or Neon button, which names the model in full', () => {
    const NEON = { id: 'gemini-4-neon', efforts: [...LMH, 'xhigh'] as CronEffort[] }
    const HYDROGEN = { id: 'gemini-4-hydrogen', efforts: LMH }
    const CARBON = { id: 'gemini-4-carbon', efforts: LMH }

    it('runs on that model when the account lists it', () => {
      expect(
        resolveOwnPick('agy', { model: 'gemini-4-carbon', effort: 'medium' }, [
          CARBON,
          NEON,
          HYDROGEN
        ])
      ).toEqual({ pick: { model: 'gemini-4-carbon', effort: 'medium' } })
    })

    it('runs Carbon on Neon, then Hydrogen, and Neon on Hydrogen, when the account lacks it, and says so', () => {
      expect(
        resolveOwnPick('agy', { model: 'gemini-4-carbon', effort: 'high' }, [NEON, HYDROGEN])
      ).toEqual({
        pick: { model: 'gemini-4-neon', effort: 'high' },
        note: 'This account has no gemini-4-carbon model, so it runs on gemini-4-neon.'
      })
      expect(
        resolveOwnPick('agy', { model: 'gemini-4-carbon', effort: 'high' }, [HYDROGEN])
      ).toEqual({
        pick: { model: 'gemini-4-hydrogen', effort: 'high' },
        note: 'This account has no gemini-4-carbon model, so it runs on gemini-4-hydrogen.'
      })
      expect(resolveOwnPick('agy', { model: 'gemini-4-neon', effort: 'low' }, [HYDROGEN])).toEqual({
        pick: { model: 'gemini-4-hydrogen', effort: 'low' },
        note: 'This account has no gemini-4-neon model, so it runs on gemini-4-hydrogen.'
      })
    })

    it('runs a name saved with its version on the newest model of that short name the account lists, without a word, so a new version is taken up by itself', () => {
      const newer = { id: 'gemini-4.1-carbon', efforts: LMH }
      expect(resolveOwnPick('agy', { model: 'gemini-4-carbon', effort: 'low' }, [newer])).toEqual({
        pick: { model: 'gemini-4.1-carbon', effort: 'low' }
      })
      const sols = [
        { id: 'gpt-6.1-sol', efforts: LMH },
        { id: 'gpt-6.3-sol', efforts: LMH }
      ]
      expect(resolveOwnPick('codex', { model: 'gpt-6.1-sol', effort: 'high' }, sols)).toEqual({
        pick: { model: 'gpt-6.3-sol', effort: 'high' }
      })
    })

    it('starts Antigravity’s Claude Opus button on the newest claude-opus model the account lists', () => {
      const listed = [
        { id: 'claude-opus-5-5', efforts: LMH },
        { id: 'claude-opus-6', efforts: LMH },
        { id: 'claude-sonnet-6', efforts: LMH },
        HYDROGEN
      ]
      expect(resolveOwnPick('agy', { model: 'claude-opus', effort: 'medium' }, listed)).toEqual({
        pick: { model: 'claude-opus-6', effort: 'medium' }
      })
    })

    it('runs on Hydrogen when the account’s models cannot be read, never on the Carbon or Neon it could not see', () => {
      for (const model of ['gemini-4-carbon', 'gemini-4-neon'])
        expect(resolveOwnPick('agy', { model, effort: 'medium' }, undefined)).toEqual({
          pick: { model: 'gemini-4-hydrogen', effort: 'medium' },
          note: "Koloft could not read this account's models, so it runs on gemini-4-hydrogen."
        })
    })

    it('starts the model it falls back to at the highest thinking level it takes, and says which', () => {
      expect(
        resolveOwnPick('agy', { model: 'gemini-4-neon', effort: 'xhigh' }, [HYDROGEN])
      ).toEqual({
        pick: { model: 'gemini-4-hydrogen', effort: 'high' },
        note: 'This account has no gemini-4-neon model, so it runs on gemini-4-hydrogen at high.'
      })
    })

    it('starts a model every account has as it is, also while the account’s models cannot be read', () => {
      expect(
        resolveOwnPick('agy', { model: 'gemini-4-hydrogen', effort: 'high' }, undefined)
      ).toEqual({
        pick: { model: 'gemini-4-hydrogen', effort: 'high' }
      })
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
