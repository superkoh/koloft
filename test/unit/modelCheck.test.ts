import { describe, expect, it } from 'vitest'
import {
  checkModel,
  withTheEffortItsModelNames,
  type ListOfAnAccount
} from '../../src/shared/modelCheck'
import { pickByLayers } from '../../src/shared/sessionDefaults'
import { effortsFor } from '../../src/shared/cronModels'
import { CRON_EFFORTS } from '../../src/shared/efforts'
import type { ListedModel } from '../../src/shared/modelNames'
import type { CronEffort, OwnPick } from '../../src/shared/types'

const LMH: CronEffort[] = ['low', 'medium', 'high']

const on = (account: string, ...listed: ListedModel[]): ListOfAnAccount => ({ account, listed })
const unread = (account: string): ListOfAnAccount => ({ account, listed: undefined })
const model = (id: string, efforts: CronEffort[] = LMH): ListedModel => ({ id, efforts })

describe('the model a session, a scheduled run, the butler or an Assist job starts on, checked against each account’s list', () => {
  it('starts Claude on the model asked, whatever the lists say, as Claude lists no models', () => {
    expect(checkModel('claude', { model: 'fable', effort: 'high' }, [])).toEqual({
      ok: true,
      pick: { model: 'fable', effort: 'high' },
      onAccounts: {}
    })
    expect(checkModel('claude', { model: 'opus' }, [on('work', model('sonnet'))])).toMatchObject({
      ok: true,
      pick: { model: 'opus' }
    })
  })

  it('starts with no model named when none is asked, at the thinking asked, which the agent itself then judges', () => {
    expect(checkModel('agy', { effort: 'medium' }, [unread('work')])).toEqual({
      ok: true,
      pick: { effort: 'medium' },
      onAccounts: {}
    })
  })

  it('turns a Codex or Antigravity short name into the newest model of it the account lists', () => {
    expect(
      checkModel('codex', { model: 'sol', effort: 'low' }, [
        on('work', model('gpt-6-sol'), model('gpt-6.1-sol'))
      ])
    ).toEqual({
      ok: true,
      pick: { model: 'gpt-6.1-sol', effort: 'low' },
      onAccounts: { work: 'gpt-6.1-sol' }
    })
    expect(
      checkModel('agy', { model: 'claude-opus', effort: 'medium' }, [
        on(
          'google',
          model('claude-opus-5-5'),
          model('claude-opus-6'),
          model('claude-sonnet-6'),
          model('gemini-4-hydrogen')
        )
      ])
    ).toMatchObject({ ok: true, pick: { model: 'claude-opus-6', effort: 'medium' } })
  })

  it('takes up a new version of a model saved with its version by itself', () => {
    expect(
      checkModel('agy', { model: 'gemini-4-carbon', effort: 'low' }, [
        on('google', model('gemini-4.1-carbon'))
      ])
    ).toMatchObject({ ok: true, pick: { model: 'gemini-4.1-carbon', effort: 'low' } })
    expect(
      checkModel('codex', { model: 'gpt-6.1-sol', effort: 'high' }, [
        on('work', model('gpt-6.1-sol'), model('gpt-6.3-sol'))
      ])
    ).toMatchObject({ ok: true, pick: { model: 'gpt-6.3-sol', effort: 'high' } })
  })

  it('finds a model saved with its thinking level in its name', () => {
    expect(
      checkModel('agy', { model: 'gemini-4-argon-low', effort: 'low' }, [
        on('google', model('gemini-4-argon'))
      ])
    ).toMatchObject({ ok: true, pick: { model: 'gemini-4-argon', effort: 'low' } })
  })

  it('starts nothing at a thinking level the model of no account takes, never dropping it or taking another', () => {
    expect(
      checkModel('agy', { model: 'hydrogen', effort: 'medium' }, [
        on('google', model('gemini-4-hydrogen', ['low', 'high']))
      ])
    ).toEqual({ ok: false, why: 'no account takes the effort', label: 'Hydrogen' })
  })

  describe('a model named for this session', () => {
    it('starts a full id an account lists as that very id, not the newest of its family', () => {
      const lists = [on('work', model('gpt-6.1-sol'), model('gpt-6.3-sol'))]
      expect(checkModel('codex', { model: 'gpt-6.1-sol' }, lists, true)).toEqual({
        ok: true,
        pick: { model: 'gpt-6.1-sol' },
        onAccounts: { work: 'gpt-6.1-sol' }
      })
    })

    it('starts a full id an account lists as that very id even when another account lists only a newer version of its family', () => {
      const checked = checkModel(
        'codex',
        { model: 'gpt-6.1-sol' },
        [on('work', model('gpt-6.1-sol')), on('home', model('gpt-6.3-sol'))],
        true
      )
      expect(checked).toMatchObject({ ok: true, pick: { model: 'gpt-6.1-sol' } })
      expect(checked.ok && checked.onAccounts).toEqual({ work: 'gpt-6.1-sol' })
    })

    it('starts nothing for an id that names one version no read list has, never taking a newer version of its family', () => {
      expect(
        checkModel(
          'codex',
          { model: 'gpt-6-sol' },
          [on('work', model('gpt-6.1-sol')), on('home', model('gpt-6.3-sol'))],
          true
        )
      ).toMatchObject({ ok: false, why: 'no account has it' })
    })

    // AGY§21
    it('starts an Antigravity id with its thinking level on the very version it names, not a newer one', () => {
      expect(
        checkModel(
          'agy',
          { model: 'gemini-4-neon-high' },
          [on('google', model('gemini-4-neon'), model('gemini-4.1-neon'))],
          true
        )
      ).toEqual({
        ok: true,
        pick: { model: 'gemini-4-neon', effort: 'high' },
        onAccounts: { google: 'gemini-4-neon' }
      })
    })

    it('still turns a family name into the newest version an account lists', () => {
      const lists = [on('work', model('gpt-6.1-sol'), model('gpt-6.3-sol'))]
      expect(checkModel('codex', { model: 'sol' }, lists, true)).toMatchObject({
        ok: true,
        pick: { model: 'gpt-6.3-sol' }
      })
    })

    it('starts a full Claude id as it is, though Claude lists no models', () => {
      expect(checkModel('claude', { model: 'claude-opus-5-5' }, [], true)).toMatchObject({
        ok: true,
        pick: { model: 'claude-opus-5-5' }
      })
    })
  })

  // AGY§21
  describe('an Antigravity id that carries its thinking level', () => {
    it('runs that model at that level', () => {
      for (const namedAsIs of [false, true])
        expect(
          checkModel(
            'agy',
            { model: 'gemini-4-neon-high' },
            [on('google', model('gemini-4-neon'))],
            namedAsIs
          )
        ).toEqual({
          ok: true,
          pick: { model: 'gemini-4-neon', effort: 'high' },
          onAccounts: { google: 'gemini-4-neon' }
        })
    })

    it('keeps the level its id names over a default level a later layer sets', () => {
      const layers: OwnPick[] = [{ model: 'gemini-4-neon-high' }, { effort: 'low' }]
      const asked = pickByLayers(layers.map((l) => withTheEffortItsModelNames('agy', l))) ?? {}
      expect(checkModel('agy', asked, [on('google', model('gemini-4-neon'))], true)).toEqual({
        ok: true,
        pick: { model: 'gemini-4-neon', effort: 'high' },
        onAccounts: { google: 'gemini-4-neon' }
      })
    })

    it('reads no level from the end of an id when the agent’s own table says its model takes every level, so a later layer’s level still counts', () => {
      expect(effortsFor('codex', 'gpt-6-sol-max').length).toBeGreaterThan(1)
      expect(withTheEffortItsModelNames('codex', { model: 'gpt-6-sol-max' })).toEqual({
        model: 'gpt-6-sol-max'
      })
      const layers: OwnPick[] = [{ model: 'gpt-6-sol-max' }, { effort: 'low' }]
      expect(pickByLayers(layers.map((l) => withTheEffortItsModelNames('codex', l)))).toEqual({
        model: 'gpt-6-sol-max',
        effort: 'low'
      })
    })

    it('starts nothing when no account’s model takes that level', () => {
      expect(
        checkModel('agy', { model: 'gemini-4-hydrogen-xhigh' }, [
          on('google', model('gemini-4-hydrogen'))
        ])
      ).toEqual({ ok: false, why: 'no account takes the effort', label: 'Hydrogen' })
    })
  })

  describe('a model no account that was read lists', () => {
    it.each([
      ['agy', 'neon', 'Neon'],
      ['agy', 'carbon', 'Carbon'],
      ['agy', 'gemini-4-neon', 'Neon'],
      ['agy', 'flash', 'Flash'],
      ['agy', 'gemini-4-argon-low', 'Argon'],
      ['agy', 'gemini-4-neon-high', 'Neon'],
      ['codex', 'gpt-7-nova', 'Nova'],
      ['codex', 'sol', 'Sol']
    ] as const)(
      '%s %s does not start, never on another model in its place, and is named %s',
      (backend, asked, label) => {
        const hydrogenOrLuna = backend === 'agy' ? 'gemini-4-hydrogen' : 'gpt-6-luna'
        expect(
          checkModel(backend, { model: asked, effort: 'low' }, [
            on('work', model(hydrogenOrLuna)),
            on('home', model(hydrogenOrLuna))
          ])
        ).toEqual({ ok: false, why: 'no account has it', label })
      }
    )
  })

  describe('several accounts', () => {
    it('runs a short name on each account’s own newest id of it, and names only the accounts that list it', () => {
      expect(
        checkModel('codex', { model: 'sol' }, [
          on('work', model('gpt-6.1-sol'), model('gpt-6-luna')),
          on('home', model('gpt-6.3-sol')),
          on('team', model('gpt-6-luna'))
        ])
      ).toEqual({
        ok: true,
        pick: { model: 'gpt-6.3-sol' },
        onAccounts: { work: 'gpt-6.1-sol', home: 'gpt-6.3-sol' }
      })
    })

    it('starts a model only one account lists, on that account alone', () => {
      expect(
        checkModel('agy', { model: 'neon', effort: 'high' }, [
          on('a', model('gemini-4-hydrogen')),
          on('b', model('gemini-4-neon'), model('gemini-4-hydrogen'))
        ])
      ).toEqual({
        ok: true,
        pick: { model: 'gemini-4-neon', effort: 'high' },
        onAccounts: { b: 'gemini-4-neon' }
      })
    })

    it('starts at the thinking level asked only on the accounts whose model takes it', () => {
      const lists = [
        on('a', model('gpt-6.3-sol', ['low', 'medium', 'high', 'xhigh'])),
        on('b', model('gpt-6.1-sol', ['low', 'high']))
      ]
      expect(checkModel('codex', { model: 'sol', effort: 'high' }, lists)).toEqual({
        ok: true,
        pick: { model: 'gpt-6.3-sol', effort: 'high' },
        onAccounts: { a: 'gpt-6.3-sol', b: 'gpt-6.1-sol' }
      })
      expect(checkModel('codex', { model: 'sol', effort: 'xhigh' }, lists)).toEqual({
        ok: true,
        pick: { model: 'gpt-6.3-sol', effort: 'xhigh' },
        onAccounts: { a: 'gpt-6.3-sol' }
      })
    })

    it('starts on an account that lists it even when another account’s list could not be read', () => {
      expect(
        checkModel('codex', { model: 'sol' }, [unread('a'), on('b', model('gpt-6.1-sol'))])
      ).toEqual({ ok: true, pick: { model: 'gpt-6.1-sol' }, onAccounts: { b: 'gpt-6.1-sol' } })
    })
  })

  describe('an account whose list could not be read, which counts as not read rather than as not having it', () => {
    it('refuses a short name, as it cannot tell which version to run', () => {
      for (const lists of [
        [unread('a')],
        [on('a'), unread('b')],
        [on('a', model('gpt-6-luna')), unread('b')]
      ])
        expect(checkModel('codex', { model: 'sol' }, lists)).toEqual({
          ok: false,
          why: 'lists not read',
          label: 'Sol'
        })
    })

    it('starts a full model id as it is, on the accounts whose list could not be read', () => {
      expect(
        checkModel('agy', { model: 'gemini-4-neon', effort: 'medium' }, [
          on('a', model('gemini-4-hydrogen')),
          unread('b'),
          on('c')
        ])
      ).toEqual({
        ok: true,
        pick: { model: 'gemini-4-neon', effort: 'medium' },
        onAccounts: { b: 'gemini-4-neon', c: 'gemini-4-neon' }
      })
      expect(checkModel('codex', { model: 'gpt-6.1-sol' }, [unread('a')])).toEqual({
        ok: true,
        pick: { model: 'gpt-6.1-sol' },
        onAccounts: { a: 'gpt-6.1-sol' }
      })
    })

    it('starts a full id with no family word, which names one version, as it is', () => {
      expect(checkModel('codex', { model: 'gpt-5.5', effort: 'high' }, [unread('a')])).toEqual({
        ok: true,
        pick: { model: 'gpt-5.5', effort: 'high' },
        onAccounts: { a: 'gpt-5.5' }
      })
      expect(
        checkModel('codex', { model: 'gpt-5.5' }, [on('a', model('gpt-6-luna')), unread('b')])
      ).toEqual({ ok: true, pick: { model: 'gpt-5.5' }, onAccounts: { b: 'gpt-5.5' } })
    })

    // AGY§21
    it('starts nothing at a thinking level the agent’s own table says the named model does not take, though no read list says so', () => {
      const notTaken = CRON_EFFORTS.find(
        (e) => !effortsFor('agy', 'gemini-4-hydrogen').includes(e)
      )!
      const taken = effortsFor('agy', 'gemini-4-hydrogen')[0]
      expect(notTaken).toBeDefined()
      for (const lists of [[unread('google')], []])
        expect(
          checkModel('agy', { model: 'gemini-4-hydrogen', effort: notTaken }, lists, true),
          JSON.stringify(lists)
        ).toEqual({ ok: false, why: 'no account takes the effort', label: 'Hydrogen' })
      expect(
        checkModel('agy', { model: 'gemini-4-hydrogen', effort: taken }, [unread('google')], true)
      ).toEqual({
        ok: true,
        pick: { model: 'gemini-4-hydrogen', effort: taken },
        onAccounts: { google: 'gemini-4-hydrogen' }
      })
    })

    it('starts a full id on the unread accounts alone when the accounts that list it do not take the thinking level asked', () => {
      expect(
        checkModel('codex', { model: 'gpt-6.1-sol', effort: 'xhigh' }, [
          on('a', model('gpt-6.1-sol', ['low', 'high'])),
          unread('b')
        ])
      ).toEqual({
        ok: true,
        pick: { model: 'gpt-6.1-sol', effort: 'xhigh' },
        onAccounts: { b: 'gpt-6.1-sol' }
      })
    })

    it('refuses a short name as lists not read, not as no account taking the level, when the accounts that list it do not take that level', () => {
      expect(
        checkModel('codex', { model: 'sol', effort: 'xhigh' }, [
          on('a', model('gpt-6.1-sol', ['low', 'high'])),
          unread('b')
        ])
      ).toEqual({ ok: false, why: 'lists not read', label: 'Sol' })
    })
  })
})
