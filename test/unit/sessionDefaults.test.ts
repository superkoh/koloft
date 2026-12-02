import { describe, expect, it } from 'vitest'
import type { CronEffort, SessionDefaults } from '../../src/shared/types'
import { cronPickFor, ownPickModels, takesOwnDefaults } from '../../src/shared/sessionDefaults'
import {
  aFamilyNameTakesOtherEffortsThanItsModel,
  familyEfforts,
  needsTheAccountsModels,
  resolveOwnPick
} from '../../src/shared/sessionPicks'
import { ofEachAgent } from '../../src/core/agent/registry'
import {
  A_FOLDER_WITH_NO_REPOSITORY_IS_ASKED_AGAIN_AFTER_MS,
  projectDefaults,
  SET_ONCE_CONNECTED
} from '../../src/main/projectDefaults'

const LMH: CronEffort[] = ['low', 'medium', 'high']

describe('which launches take the workspace’s own model and thinking', () => {
  it('only a fresh launch that names neither: a resume, or one an agent gave a model or an effort, keeps what it has', () => {
    expect(takesOwnDefaults({})).toBe(true)
    expect(takesOwnDefaults({ resumeSessionId: 's1' })).toBe(false)
    expect(takesOwnDefaults({ model: 'opus' })).toBe(false)
    expect(takesOwnDefaults({ effort: 'low' })).toBe(false)
  })

  it('a scheduled job set to Default takes the workspace’s pick for that part only, and keeps what it set itself', () => {
    const defaults: SessionDefaults = { picks: { codex: { model: 'sol', effort: 'high' } } }
    expect(cronPickFor('codex', {}, defaults)).toEqual({ model: 'sol', effort: 'high' })
    expect(cronPickFor('codex', { model: 'gpt-6-luna' }, defaults)).toEqual({
      model: 'gpt-6-luna',
      effort: 'high'
    })
    expect(cronPickFor('claude', {}, defaults)).toBeUndefined()
    expect(cronPickFor('codex', { model: 'x', effort: 'low' }, defaults)).toBeUndefined()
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
    const listed = [{ id: 'gemini-4-argon', efforts: ['low', 'high'] as CronEffort[] }]
    expect(resolveOwnPick('agy', { model: 'argon', effort: 'medium' }, listed)).toEqual({
      pick: { model: 'gemini-4-argon' }
    })
    expect(resolveOwnPick('agy', { effort: 'medium' }, undefined)).toEqual({ pick: {} })
  })

  it('starts Carbon on Argon when the account has no Carbon, and says so', () => {
    const listed = [{ id: 'gemini-4-argon', efforts: LMH }]
    expect(resolveOwnPick('agy', { model: 'carbon', effort: 'high' }, listed)).toEqual({
      pick: { model: 'gemini-4-argon', effort: 'high' },
      note: 'This account has no carbon model, so it runs on gemini-4-argon.'
    })
  })

  it('starts Neon on Argon when the account has no Neon, at Argon’s highest level when it lacks the one asked, and says so', () => {
    const argonOnly = [{ id: 'gemini-4-argon', efforts: LMH }]
    expect(resolveOwnPick('agy', { model: 'neon', effort: 'medium' }, argonOnly)).toEqual({
      pick: { model: 'gemini-4-argon', effort: 'medium' },
      note: 'This account has no neon model, so it runs on gemini-4-argon.'
    })
    expect(resolveOwnPick('agy', { model: 'neon', effort: 'xhigh' }, argonOnly)).toEqual({
      pick: { model: 'gemini-4-argon', effort: 'high' },
      note: 'This account has no neon model, so it runs on gemini-4-argon at high.'
    })
    const both = [{ id: 'gemini-4-neon', efforts: [...LMH, 'xhigh'] as CronEffort[] }, ...argonOnly]
    expect(resolveOwnPick('agy', { model: 'neon', effort: 'xhigh' }, both)).toEqual({
      pick: { model: 'gemini-4-neon', effort: 'xhigh' }
    })
  })

  it('starts Neon on Argon when the account’s models cannot be read, as not every account has Neon', () => {
    expect(resolveOwnPick('agy', { model: 'neon', effort: 'medium' }, undefined)).toEqual({
      pick: { model: 'gemini-4-argon', effort: 'medium' },
      note: "Koloft could not read this account's models, so it runs on gemini-4-argon."
    })
    expect(resolveOwnPick('agy', { model: 'neon', effort: 'xhigh' }, undefined)).toEqual({
      pick: { model: 'gemini-4-argon', effort: 'high' },
      note: "Koloft could not read this account's models, so it runs on gemini-4-argon at high."
    })
  })

  it('keeps an Argon pick saved before Neon took the normal tier on Argon', () => {
    const listed = [
      { id: 'gemini-4-neon', efforts: LMH },
      { id: 'gemini-4-argon', efforts: LMH }
    ]
    expect(resolveOwnPick('agy', { model: 'argon', effort: 'medium' }, listed)).toEqual({
      pick: { model: 'gemini-4-argon', effort: 'medium' }
    })
    expect(ownPickModels('agy').map((m) => m.id)).toContain('argon')
  })

  it('passes a full model name the owner typed straight through', () => {
    expect(resolveOwnPick('codex', { model: 'gpt-7-nova' }, [])).toEqual({
      pick: { model: 'gpt-7-nova' }
    })
  })

  describe('a scheduled job’s or Assist’s Carbon or Neon button, which names the model in full', () => {
    const NEON = { id: 'gemini-4-neon', efforts: [...LMH, 'xhigh'] as CronEffort[] }
    const ARGON = { id: 'gemini-4-argon', efforts: LMH }
    const CARBON = { id: 'gemini-4-carbon', efforts: LMH }

    it('runs on that model when the account lists it', () => {
      expect(
        resolveOwnPick('agy', { model: 'gemini-4-carbon', effort: 'medium' }, [CARBON, NEON, ARGON])
      ).toEqual({ pick: { model: 'gemini-4-carbon', effort: 'medium' } })
    })

    it('runs Carbon on Neon, then Argon, and Neon on Argon, when the account lacks it, and says so', () => {
      expect(
        resolveOwnPick('agy', { model: 'gemini-4-carbon', effort: 'high' }, [NEON, ARGON])
      ).toEqual({
        pick: { model: 'gemini-4-neon', effort: 'high' },
        note: 'This account has no gemini-4-carbon model, so it runs on gemini-4-neon.'
      })
      expect(resolveOwnPick('agy', { model: 'gemini-4-carbon', effort: 'high' }, [ARGON])).toEqual({
        pick: { model: 'gemini-4-argon', effort: 'high' },
        note: 'This account has no gemini-4-carbon model, so it runs on gemini-4-argon.'
      })
      expect(resolveOwnPick('agy', { model: 'gemini-4-neon', effort: 'low' }, [ARGON])).toEqual({
        pick: { model: 'gemini-4-argon', effort: 'low' },
        note: 'This account has no gemini-4-neon model, so it runs on gemini-4-argon.'
      })
    })

    it('says so too when the account only has a newer model of that family', () => {
      const newer = { id: 'gemini-4.1-carbon', efforts: LMH }
      expect(resolveOwnPick('agy', { model: 'gemini-4-carbon', effort: 'low' }, [newer])).toEqual({
        pick: { model: 'gemini-4.1-carbon', effort: 'low' },
        note: 'This account has no gemini-4-carbon model, so it runs on gemini-4.1-carbon.'
      })
    })

    it('runs on Argon when the account’s models cannot be read, never on the Carbon or Neon it could not see', () => {
      for (const model of ['gemini-4-carbon', 'gemini-4-neon'])
        expect(resolveOwnPick('agy', { model, effort: 'medium' }, undefined)).toEqual({
          pick: { model: 'gemini-4-argon', effort: 'medium' },
          note: "Koloft could not read this account's models, so it runs on gemini-4-argon."
        })
    })

    it('starts the model it falls back to at the highest thinking level it takes, and says which', () => {
      expect(resolveOwnPick('agy', { model: 'gemini-4-neon', effort: 'xhigh' }, [ARGON])).toEqual({
        pick: { model: 'gemini-4-argon', effort: 'high' },
        note: 'This account has no gemini-4-neon model, so it runs on gemini-4-argon at high.'
      })
    })

    it('leaves a button every account has, and so needs no list, as it is', () => {
      expect(needsTheAccountsModels('agy', 'gemini-4-carbon')).toBe(true)
      expect(needsTheAccountsModels('agy', 'gemini-4-argon')).toBe(false)
      expect(needsTheAccountsModels('codex', 'gpt-6-astra')).toBe(false)
      expect(resolveOwnPick('agy', { model: 'gemini-3.1-pro', effort: 'high' }, [ARGON])).toEqual({
        pick: { model: 'gemini-3.1-pro', effort: 'high' }
      })
    })
  })

  it('offers each Antigravity family the thinking levels of the model it would run on', () => {
    expect(familyEfforts('agy', [{ id: 'gemini-4-argon', efforts: LMH }])).toEqual({
      neon: LMH,
      carbon: LMH,
      argon: LMH
    })
  })

  it('reads an agent’s family thinking levels from its accounts only when a family name takes other levels than the model it runs on — today Antigravity alone', () => {
    expect(ofEachAgent(aFamilyNameTakesOtherEffortsThanItsModel)).toEqual({
      claude: false,
      codex: false,
      agy: true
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
