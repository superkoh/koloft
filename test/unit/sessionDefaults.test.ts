import { describe, expect, it } from 'vitest'
import type { CronEffort, SessionDefaults } from '../../src/shared/types'
import { cronPickFor, ownPickModels, takesOwnDefaults } from '../../src/shared/sessionDefaults'
import {
  aFamilyNameTakesOtherEffortsThanItsModel,
  aNamedModelToCheck,
  effortsOfAPick,
  familyEfforts,
  needsTheAccountsModels,
  resolveOwnPick,
  resolvePick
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
    expect(resolveOwnPick('claude', { model: 'fable', effort: 'high' }, undefined, true)).toEqual({
      pick: { model: 'fable', effort: 'high' }
    })
    expect(needsTheAccountsModels('claude', 'fable')).toBe(false)
    expect(aNamedModelToCheck('claude', 'fable', true)).toBe(false)
  })

  it('turns a Codex or Antigravity family into the newest model of it the account lists', () => {
    const listed = [
      { id: 'gpt-6-sol', efforts: LMH },
      { id: 'gpt-6.1-sol', efforts: LMH }
    ]
    expect(resolveOwnPick('codex', { model: 'sol', effort: 'low' }, listed, true)).toEqual({
      pick: { model: 'gpt-6.1-sol', effort: 'low' }
    })
  })

  it('drops a thinking level the model does not take and starts anyway', () => {
    const listed = [{ id: 'gemini-4-hydrogen', efforts: ['low', 'high'] as CronEffort[] }]
    expect(resolveOwnPick('agy', { model: 'hydrogen', effort: 'medium' }, listed, true)).toEqual({
      pick: { model: 'gemini-4-hydrogen' }
    })
    expect(resolveOwnPick('agy', { effort: 'medium' }, undefined, true)).toEqual({ pick: {} })
  })

  it('starts Carbon on Hydrogen when the account has neither Carbon nor Neon, and says so', () => {
    const listed = [{ id: 'gemini-4-hydrogen', efforts: LMH }]
    expect(resolveOwnPick('agy', { model: 'carbon', effort: 'high' }, listed, true)).toEqual({
      pick: { model: 'gemini-4-hydrogen', effort: 'high' },
      note: 'This account has no carbon model, so it runs on gemini-4-hydrogen.'
    })
  })

  it('starts Neon on Hydrogen when the account has no Neon, at Hydrogen’s highest level when it lacks the one asked, and says so', () => {
    const hydrogenOnly = [{ id: 'gemini-4-hydrogen', efforts: LMH }]
    expect(resolveOwnPick('agy', { model: 'neon', effort: 'medium' }, hydrogenOnly, true)).toEqual({
      pick: { model: 'gemini-4-hydrogen', effort: 'medium' },
      note: 'This account has no neon model, so it runs on gemini-4-hydrogen.'
    })
    expect(resolveOwnPick('agy', { model: 'neon', effort: 'xhigh' }, hydrogenOnly, true)).toEqual({
      pick: { model: 'gemini-4-hydrogen', effort: 'high' },
      note: 'This account has no neon model, so it runs on gemini-4-hydrogen at high.'
    })
    const both = [
      { id: 'gemini-4-neon', efforts: [...LMH, 'xhigh'] as CronEffort[] },
      ...hydrogenOnly
    ]
    expect(resolveOwnPick('agy', { model: 'neon', effort: 'xhigh' }, both, true)).toEqual({
      pick: { model: 'gemini-4-neon', effort: 'xhigh' }
    })
  })

  it('starts Neon on Hydrogen when the account’s models cannot be read, as not every account has Neon', () => {
    expect(resolveOwnPick('agy', { model: 'neon', effort: 'medium' }, undefined, true)).toEqual({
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
      'gemini-3.8-flash-low',
      'gemini-3.1-pro'
    ])
      expect(resolveOwnPick('agy', { model, effort: 'low' }, signedIn, true)).toEqual({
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
    expect(resolveOwnPick('agy', { model: 'flash', effort: 'low' }, apiKey, true)).toEqual({
      pick: { model: 'gemini-3.8-flash', effort: 'low' }
    })
    expect(resolveOwnPick('agy', { model: 'gemini-3.8-flash-low' }, apiKey, true)).toEqual({
      pick: { model: 'gemini-3.8-flash-low' }
    })
    expect(resolveOwnPick('codex', { model: 'mistral' }, [], true)).toEqual({
      pick: { model: 'mistral' }
    })
  })

  it('passes a full model name the owner typed straight through while the account’s models cannot be read', () => {
    for (const listed of [[], undefined])
      expect(resolveOwnPick('codex', { model: 'gpt-7-nova' }, listed, true)).toEqual({
        pick: { model: 'gpt-7-nova' }
      })
    for (const listed of [[], undefined])
      expect(
        resolveOwnPick('codex', { model: 'gpt-6-astra', effort: 'high' }, listed, true)
      ).toEqual({ pick: { model: 'gpt-6-astra', effort: 'high' } })
  })

  it('launches a full model id Koloft does not know as it is even when the account’s list lacks it, as the list leaves out hidden and custom models an account still runs', () => {
    const codexListed = [
      { id: 'gpt-6.1-sol', efforts: LMH },
      { id: 'gpt-6-luna', efforts: LMH }
    ]
    for (const model of ['gpt-6.3-astra', 'gpt-7-nova', 'gpt-5.6-sol', 'llama3']) {
      expect(aNamedModelToCheck('codex', model, true)).toBe(false)
      expect(resolveOwnPick('codex', { model, effort: 'high' }, codexListed, true)).toEqual({
        pick: { model, effort: 'high' }
      })
    }
    const model = 'gemini-pro-orchestrator-neon'
    expect(aNamedModelToCheck('agy', model, true)).toBe(false)
    expect(
      resolveOwnPick(
        'agy',
        { model, effort: 'high' },
        [{ id: 'gemini-4-hydrogen', efforts: LMH }],
        true
      )
    ).toEqual({ pick: { model, effort: 'high' } })
  })

  describe('a model Koloft names in full that the owner saved, checked against the models the account lists', () => {
    const SOL = { id: 'gpt-6.1-sol', efforts: LMH }
    const NEWER_SOL = { id: 'gpt-6.2-sol', efforts: LMH }
    const LUNA = { id: 'gpt-6-luna', efforts: LMH }

    it('runs a Codex model the account lacks on the newest model of its family, and says so', () => {
      const astra = { id: 'gpt-6.3-astra', efforts: LMH }
      expect(
        resolveOwnPick('codex', { model: 'gpt-6-astra', effort: 'high' }, [SOL, astra, LUNA], true)
      ).toEqual({
        pick: { model: 'gpt-6.3-astra', effort: 'high' },
        note: 'This account has no gpt-6-astra model, so it runs on gpt-6.3-astra.'
      })
    })

    it('runs a Codex model on the newest Sol when the account lacks its whole family, as an Astra family pick does, and says so', () => {
      expect(aNamedModelToCheck('codex', 'gpt-6-astra', true)).toBe(true)
      expect(
        resolveOwnPick(
          'codex',
          { model: 'gpt-6-astra', effort: 'high' },
          [SOL, NEWER_SOL, LUNA],
          true
        )
      ).toEqual({
        pick: { model: 'gpt-6.2-sol', effort: 'high' },
        note: 'This account has no gpt-6-astra model, so it runs on gpt-6.2-sol.'
      })
    })

    it('launches a Codex model the account lists as it is, its thinking level too, with no note', () => {
      const astra = { id: 'gpt-6-astra', efforts: LMH }
      for (const effort of ['medium', 'max'] as const)
        expect(
          resolveOwnPick('codex', { model: 'gpt-6-astra', effort }, [SOL, astra, LUNA], true)
        ).toEqual({ pick: { model: 'gpt-6-astra', effort } })
    })

    it('never cuts a Codex model id that ends in a thinking level word, as Codex’s table gives no id only that one level', () => {
      const endsInHigh = { id: 'gpt-6-astra-high', efforts: LMH }
      expect(
        resolveOwnPick('codex', { model: 'gpt-6-astra-high', effort: 'low' }, [endsInHigh], true)
      ).toEqual({ pick: { model: 'gpt-6-astra-high', effort: 'low' } })
    })

    // AGY§21
    describe('an Antigravity id that carries its thinking level', () => {
      const CARBON = { id: 'gemini-4-carbon', efforts: LMH }
      const NEON = { id: 'gemini-4-neon', efforts: [...LMH, 'xhigh'] as CronEffort[] }
      const HYDROGEN = { id: 'gemini-4-hydrogen', efforts: LMH }

      it('launches as it is on an account whose model takes that level, the level in the id winning over a separate one', () => {
        for (const effort of [undefined, 'low'] as const)
          expect(
            resolveOwnPick(
              'agy',
              { model: 'gemini-4-carbon-high', ...(effort && { effort }) },
              [CARBON, NEON, HYDROGEN],
              true
            )
          ).toEqual({ pick: { model: 'gemini-4-carbon-high' } })
      })

      it('runs on the fallback model at the level in the id when the account lacks the model, and says so', () => {
        expect(
          resolveOwnPick(
            'agy',
            { model: 'gemini-4-carbon-high', effort: 'low' },
            [NEON, HYDROGEN],
            true
          )
        ).toEqual({
          pick: { model: 'gemini-4-neon', effort: 'high' },
          note: 'This account has no gemini-4-carbon-high model, so it runs on gemini-4-neon.'
        })
      })

      it('steps the level down to the highest the fallback model takes, and says which', () => {
        expect(resolveOwnPick('agy', { model: 'gemini-4-neon-xhigh' }, [HYDROGEN], true)).toEqual({
          pick: { model: 'gemini-4-hydrogen', effort: 'high' },
          note: 'This account has no gemini-4-neon-xhigh model, so it runs on gemini-4-hydrogen at high.'
        })
      })

      it('runs on the model itself at the highest level it takes when it does not take the one in the id, and says so', () => {
        expect(
          resolveOwnPick('agy', { model: 'gemini-4-carbon-xhigh' }, [CARBON, NEON, HYDROGEN], true)
        ).toEqual({
          pick: { model: 'gemini-4-carbon', effort: 'high' },
          note: 'This account has no gemini-4-carbon-xhigh model, so it runs on gemini-4-carbon at high.'
        })
      })
    })

    it('leaves a model from Assist’s own table unchecked and waits for no list, so Assist’s own rerun can fall back, while the same model the owner set is checked', () => {
      const lunaOnly = [LUNA]
      const withNewerSol = [NEWER_SOL, LUNA]
      expect(needsTheAccountsModels('codex', 'gpt-6.1-sol')).toBe(false)
      expect(aNamedModelToCheck('codex', 'gpt-6.1-sol', false)).toBe(false)
      expect(
        resolveOwnPick('codex', { model: 'gpt-6.1-sol', effort: 'low' }, lunaOnly, false)
      ).toEqual({ pick: { model: 'gpt-6.1-sol', effort: 'low' } })
      expect(aNamedModelToCheck('codex', 'gpt-6.1-sol', true)).toBe(true)
      expect(
        resolveOwnPick('codex', { model: 'gpt-6.1-sol', effort: 'low' }, withNewerSol, true)
      ).toEqual({
        pick: { model: 'gpt-6.2-sol', effort: 'low' },
        note: 'This account has no gpt-6.1-sol model, so it runs on gpt-6.2-sol.'
      })
    })
  })

  describe('a scheduled job’s or Assist’s Carbon or Neon button, which names the model in full', () => {
    const NEON = { id: 'gemini-4-neon', efforts: [...LMH, 'xhigh'] as CronEffort[] }
    const HYDROGEN = { id: 'gemini-4-hydrogen', efforts: LMH }
    const CARBON = { id: 'gemini-4-carbon', efforts: LMH }

    it('runs on that model when the account lists it', () => {
      expect(
        resolveOwnPick(
          'agy',
          { model: 'gemini-4-carbon', effort: 'medium' },
          [CARBON, NEON, HYDROGEN],
          true
        )
      ).toEqual({ pick: { model: 'gemini-4-carbon', effort: 'medium' } })
    })

    it('runs Carbon on Neon, then Hydrogen, and Neon on Hydrogen, when the account lacks it, and says so', () => {
      expect(
        resolveOwnPick('agy', { model: 'gemini-4-carbon', effort: 'high' }, [NEON, HYDROGEN], true)
      ).toEqual({
        pick: { model: 'gemini-4-neon', effort: 'high' },
        note: 'This account has no gemini-4-carbon model, so it runs on gemini-4-neon.'
      })
      expect(
        resolveOwnPick('agy', { model: 'gemini-4-carbon', effort: 'high' }, [HYDROGEN], true)
      ).toEqual({
        pick: { model: 'gemini-4-hydrogen', effort: 'high' },
        note: 'This account has no gemini-4-carbon model, so it runs on gemini-4-hydrogen.'
      })
      expect(
        resolveOwnPick('agy', { model: 'gemini-4-neon', effort: 'low' }, [HYDROGEN], true)
      ).toEqual({
        pick: { model: 'gemini-4-hydrogen', effort: 'low' },
        note: 'This account has no gemini-4-neon model, so it runs on gemini-4-hydrogen.'
      })
    })

    it('says so too when the account only has a newer model of that family', () => {
      const newer = { id: 'gemini-4.1-carbon', efforts: LMH }
      expect(
        resolveOwnPick('agy', { model: 'gemini-4-carbon', effort: 'low' }, [newer], true)
      ).toEqual({
        pick: { model: 'gemini-4.1-carbon', effort: 'low' },
        note: 'This account has no gemini-4-carbon model, so it runs on gemini-4.1-carbon.'
      })
    })

    it('runs on Hydrogen when the account’s models cannot be read, never on the Carbon or Neon it could not see', () => {
      for (const model of ['gemini-4-carbon', 'gemini-4-neon'])
        expect(resolveOwnPick('agy', { model, effort: 'medium' }, undefined, true)).toEqual({
          pick: { model: 'gemini-4-hydrogen', effort: 'medium' },
          note: "Koloft could not read this account's models, so it runs on gemini-4-hydrogen."
        })
    })

    it('starts the model it falls back to at the highest thinking level it takes, and says which', () => {
      expect(
        resolveOwnPick('agy', { model: 'gemini-4-neon', effort: 'xhigh' }, [HYDROGEN], true)
      ).toEqual({
        pick: { model: 'gemini-4-hydrogen', effort: 'high' },
        note: 'This account has no gemini-4-neon model, so it runs on gemini-4-hydrogen at high.'
      })
    })

    it('waits for the account’s models before launching only a family, or a model not every account has, its level in the id aside; a named model every account has, or one newly checked, waits for no list', () => {
      expect(needsTheAccountsModels('codex', 'sol')).toBe(true)
      expect(needsTheAccountsModels('agy', 'gemini-4-carbon')).toBe(true)
      expect(needsTheAccountsModels('agy', 'gemini-4-carbon-high')).toBe(true)
      expect(needsTheAccountsModels('agy', 'gemini-4-hydrogen')).toBe(false)
      expect(needsTheAccountsModels('codex', 'gpt-6-astra')).toBe(false)
    })

    it('leaves a button every account has, and so needs no list, as it is, the owner’s pick and Assist’s own table alike, even when the list read lacks it, and checks one not every account has', () => {
      const SOL = { id: 'gpt-6.1-sol', efforts: LMH }
      for (const fromTheOwner of [true, false]) {
        expect(aNamedModelToCheck('agy', 'gemini-4-hydrogen', fromTheOwner)).toBe(false)
        expect(aNamedModelToCheck('codex', 'gpt-6-luna', fromTheOwner)).toBe(false)
        expect(
          resolveOwnPick(
            'agy',
            { model: 'gemini-4-hydrogen', effort: 'high' },
            [NEON],
            fromTheOwner
          )
        ).toEqual({ pick: { model: 'gemini-4-hydrogen', effort: 'high' } })
        expect(
          resolveOwnPick('codex', { model: 'gpt-6-luna', effort: 'low' }, [SOL], fromTheOwner)
        ).toEqual({ pick: { model: 'gpt-6-luna', effort: 'low' } })
      }
      expect(aNamedModelToCheck('codex', 'gpt-6-astra', false)).toBe(false)
      expect(
        resolveOwnPick('agy', { model: 'gemini-4-carbon', effort: 'high' }, [NEON, HYDROGEN], false)
      ).toEqual({
        pick: { model: 'gemini-4-neon', effort: 'high' },
        note: 'This account has no gemini-4-carbon model, so it runs on gemini-4-neon.'
      })
    })
  })

  it('offers each Antigravity family the thinking levels of the model it would run on', () => {
    expect(familyEfforts('agy', [{ id: 'gemini-4-hydrogen', efforts: LMH }])).toEqual({
      hydrogen: LMH,
      neon: LMH,
      carbon: LMH
    })
  })

  it('offers each Antigravity family its own thinking levels while the account’s models cannot be read', () => {
    expect(familyEfforts('agy', undefined)).toEqual({
      hydrogen: [...LMH, 'xhigh'],
      neon: [...LMH, 'xhigh'],
      carbon: LMH
    })
  })

  it('a typed model named like a property every object has, such as constructor, gets the agent’s own thinking levels, not that property', () => {
    const byFamily = { agy: familyEfforts('agy', undefined) }
    for (const typed of ['constructor', 'toString', '__proto__']) {
      expect(effortsOfAPick(byFamily, 'agy', typed)).toEqual(['low', 'high'])
    }
    expect(effortsOfAPick(byFamily, 'agy', 'carbon')).toEqual(LMH)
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

  it('still finds what was set for a folder once it gets a GitHub repository with none of its own, and keeps it under the repository from the next save on', async () => {
    const forFolder: SessionDefaults = { picks: {}, rules: 'Use sonnet.' }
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
    await moved.store.write('/work/app', (was) => was && { ...was, rules: 'Use opus.' })
    expect(moved.saved()).toEqual({ 'octo/app': { picks: {}, rules: 'Use opus.' } })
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
