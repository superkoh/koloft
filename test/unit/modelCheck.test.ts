import { describe, expect, it } from 'vitest'
import { checkModel, type ListOfAnAccount } from '../../src/shared/modelCheck'
import type { ListedModel } from '../../src/shared/modelNames'
import type { CronEffort } from '../../src/shared/types'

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

  it('starts with no model named when none is asked', () => {
    expect(checkModel('agy', { effort: 'medium' }, [unread('work')])).toEqual({
      ok: true,
      pick: {},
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

  it('drops a thinking level the model does not take and starts anyway', () => {
    expect(
      checkModel('agy', { model: 'hydrogen', effort: 'medium' }, [
        on('google', model('gemini-4-hydrogen', ['low', 'high']))
      ])
    ).toEqual({
      ok: true,
      pick: { model: 'gemini-4-hydrogen' },
      onAccounts: { google: 'gemini-4-hydrogen' }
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

    it('keeps a thinking level only when every account’s model takes it', () => {
      const lists = [
        on('a', model('gpt-6.1-sol', ['low', 'high'])),
        on('b', model('gpt-6.3-sol', ['low', 'medium', 'high', 'xhigh']))
      ]
      expect(checkModel('codex', { model: 'sol', effort: 'high' }, lists)).toMatchObject({
        ok: true,
        pick: { model: 'gpt-6.3-sol', effort: 'high' }
      })
      expect(checkModel('codex', { model: 'sol', effort: 'xhigh' }, lists)).toEqual({
        ok: true,
        pick: { model: 'gpt-6.3-sol' },
        onAccounts: { a: 'gpt-6.1-sol', b: 'gpt-6.3-sol' }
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
  })
})
