import { describe, expect, it } from 'vitest'
import { accountModels } from '../../src/main/accountModels'
import type { ListedModel } from '../../src/shared/modelNames'
import { resolveOwnPick } from '../../src/shared/sessionPicks'
import type { AccountMeta, BackendId, CronEffort } from '../../src/shared/types'
import { meta } from './helpers/accounts'

const listed = (id: string, ...efforts: CronEffort[]): ListedModel => ({ id, efforts })

function owner(
  accounts: AccountMeta[],
  lists: Record<string, ListedModel[] | undefined | 'fails'>
) {
  const asked: string[] = []
  let now = 0
  const models = accountModels({
    accounts: () => accounts,
    read: async (backend: BackendId, account: string) => {
      asked.push(`${backend} ${account}`)
      const list = lists[account]
      if (list === 'fails') throw new Error('app-server gone')
      return list
    },
    now: () => now
  })
  const later = (ms: number): void => {
    now += ms
  }
  return { models, asked, lists, accounts, later }
}

const SECOND_MS = 1000
const MINUTE_MS = 60 * SECOND_MS
const HOUR_MS = 60 * MINUTE_MS

const labels = (choices: Awaited<ReturnType<ReturnType<typeof accountModels>['choices']>>) =>
  'models' in choices ? choices.models.map((m) => m.label).sort() : choices

describe('the models a picker offers for an agent that lists them', () => {
  it('are every model of the Codex accounts that are on and signed in, together, by short name; an account switched off, needing sign-in, or of another agent is never asked', async () => {
    const o = owner(
      [
        meta({ name: 'work', kind: 'codex-home' }),
        meta({ name: 'home', kind: 'codex-home' }),
        meta({ name: 'off', kind: 'codex-home', enabled: false }),
        meta({ name: 'expired', kind: 'codex-home', status: 'expired' }),
        meta({ name: 'claude', kind: 'oauth' })
      ],
      {
        work: [listed('gpt-6.1-sol', 'low', 'high'), listed('gpt-6-luna', 'low')],
        home: [listed('gpt-6.3-sol', 'medium', 'xhigh'), listed('gpt-6-astra', 'high')],
        off: [listed('gpt-9-terra', 'low')],
        expired: [listed('gpt-9-nova', 'low')]
      }
    )
    expect(labels(await o.models.choices('codex', true))).toEqual(['Astra', 'Luna', 'Sol'])
    expect(o.asked.sort()).toEqual(['codex home', 'codex work'])
  })

  it('name an Antigravity account’s Gemini models and the other makers’ models it can run without a version', async () => {
    const o = owner([meta({ name: 'google', kind: 'agy-home' })], {
      google: [
        listed('gemini-4-neon', 'low'),
        listed('gemini-4-hydrogen', 'low'),
        listed('claude-opus-5-5', 'low'),
        listed('claude-sonnet-5-5', 'low')
      ]
    })
    expect(labels(await o.models.choices('agy', true))).toEqual([
      'Claude Opus',
      'Claude Sonnet',
      'Hydrogen',
      'Neon'
    ])
  })

  it('say there is no account when none of the agent’s accounts is on and signed in, and read nothing', async () => {
    const o = owner(
      [
        meta({ name: 'off', kind: 'agy-home', enabled: false }),
        meta({ name: 'expired', kind: 'agy-home', status: 'expired' })
      ],
      {}
    )
    expect(await o.models.choices('agy', true)).toEqual({ notListed: 'no account' })
    expect(await o.models.choices('agy', false)).toEqual({ notListed: 'no account' })
    expect(o.asked).toEqual([])
  })

  it('say they could not be read when every account’s read fails or lists nothing', async () => {
    const o = owner(
      [meta({ name: 'broken', kind: 'codex-home' }), meta({ name: 'empty', kind: 'codex-home' })],
      { broken: 'fails', empty: [] }
    )
    expect(await o.models.choices('codex', true)).toEqual({ notListed: 'not read' })
  })

  it('are still being read when the picker opens before any list was read, and are the last list read at once after that', async () => {
    const o = owner([meta({ name: 'work', kind: 'codex-home' })], {
      work: [listed('gpt-6.1-sol', 'low')]
    })
    expect(await o.models.choices('codex', false)).toEqual({ notListed: 'reading' })
    await o.models.choices('codex', true)
    expect(labels(await o.models.choices('codex', false))).toEqual(['Sol'])
  })

  it('leave out the models of an account switched off after its list was read', async () => {
    const o = owner(
      [meta({ name: 'work', kind: 'codex-home' }), meta({ name: 'home', kind: 'codex-home' })],
      { work: [listed('gpt-6.1-sol', 'low')], home: [listed('gpt-6-astra', 'low')] }
    )
    await o.models.choices('codex', true)
    o.accounts[1] = meta({ name: 'home', kind: 'codex-home', enabled: false })
    expect(labels(await o.models.choices('codex', false))).toEqual(['Sol'])
    expect(labels(await o.models.choices('codex', true))).toEqual(['Sol'])
  })

  it('read an account again at once after a read that failed, and show what the new read found', async () => {
    const o = owner([meta({ name: 'work', kind: 'codex-home' })], { work: 'fails' })
    expect(await o.models.choices('codex', true)).toEqual({ notListed: 'not read' })
    o.lists.work = [listed('gpt-6.1-sol', 'low')]
    expect(labels(await o.models.choices('codex', true))).toEqual(['Sol'])
    expect(o.asked).toEqual(['codex work', 'codex work'])
  })

  it('are read once for pickers opened within a minute, and read again in the background by a picker opened over a minute after', async () => {
    const o = owner([meta({ name: 'work', kind: 'codex-home' })], {
      work: [listed('gpt-6.1-sol', 'low')]
    })
    await o.models.choices('codex', true)
    o.later(30 * SECOND_MS)
    await o.models.choices('codex', true)
    expect(o.asked).toEqual(['codex work'])
    o.lists.work = [listed('gpt-6.1-sol', 'low'), listed('gpt-6-luna', 'low')]
    o.later(MINUTE_MS)
    expect(labels(await o.models.choices('codex', false))).toEqual(['Sol'])
    expect(labels(await o.models.choices('codex', true))).toEqual(['Luna', 'Sol'])
    expect(o.asked).toEqual(['codex work', 'codex work'])
  })

  it('give Codex’s codex-max and codex models a button each', async () => {
    const o = owner([meta({ name: 'work', kind: 'codex-home' })], {
      work: [listed('gpt-5.1-codex-max', 'low'), listed('gpt-5.3-codex', 'low')]
    })
    expect(labels(await o.models.choices('codex', true))).toEqual(['Codex', 'Codex Max'])
  })
})

describe('the models a session start goes by', () => {
  it('are every model of every account on and signed in, so a short name only one of them lists starts on that account’s newest model of it', async () => {
    const o = owner(
      [
        meta({ name: 'a', kind: 'agy-home' }),
        meta({ name: 'b', kind: 'agy-home' }),
        meta({ name: 'off', kind: 'agy-home', enabled: false })
      ],
      {
        a: [listed('gemini-4-neon', 'low'), listed('claude-opus-5-5', 'low', 'high')],
        b: [listed('gemini-4-neon', 'low'), listed('gemini-4-hydrogen', 'low')],
        off: [listed('claude-opus-9', 'low')]
      }
    )
    const listedOnAll = await o.models.ofEveryAccount('agy')
    expect(o.asked.sort()).toEqual(['agy a', 'agy b'])
    expect(resolveOwnPick('agy', { model: 'claude-opus', effort: 'high' }, listedOnAll)).toEqual({
      pick: { model: 'claude-opus-5-5', effort: 'high' }
    })
    expect(o.models.lastReadOfEveryAccount('agy')?.map((m) => m.id)).toContain('claude-opus-5-5')
  })

  it('are the lists read within the last hour, a picker’s read included, and read again after that', async () => {
    const o = owner([meta({ name: 'work', kind: 'codex-home' })], {
      work: [listed('gpt-6.1-sol', 'low')]
    })
    await o.models.choices('codex', true)
    o.later(30 * MINUTE_MS)
    await o.models.ofEveryAccount('codex')
    expect(o.asked).toEqual(['codex work'])
    o.later(HOUR_MS)
    await o.models.ofEveryAccount('codex')
    expect(o.asked).toEqual(['codex work', 'codex work'])
  })

  it('keep the lists last read well when a later read fails, so a saved short name still becomes a full model id', async () => {
    const o = owner([meta({ name: 'google', kind: 'agy-home' })], {
      google: [listed('gemini-4-neon', 'low', 'high'), listed('claude-opus-5-5', 'low')]
    })
    await o.models.ofEveryAccount('agy')
    o.lists.google = 'fails'
    o.later(HOUR_MS)
    expect(await o.models.ofEveryAccount('agy')).toBeUndefined()
    expect(o.asked).toEqual(['agy google', 'agy google'])
    const lastRead = o.models.lastReadOfEveryAccount('agy')
    expect(resolveOwnPick('agy', { model: 'neon', effort: 'high' }, lastRead).pick).toEqual({
      model: 'gemini-4-neon',
      effort: 'high'
    })
    expect(resolveOwnPick('agy', { model: 'claude-opus' }, lastRead).pick.model).toBe(
      'claude-opus-5-5'
    )
  })

  it('are nothing while no account is on and signed in', async () => {
    const o = owner([meta({ name: 'off', kind: 'codex-home', enabled: false })], {})
    expect(await o.models.ofEveryAccount('codex')).toBeUndefined()
    expect(o.models.lastReadOfEveryAccount('codex')).toBeUndefined()
  })
})
