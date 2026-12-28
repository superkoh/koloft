import { afterEach, describe, expect, it, vi } from 'vitest'
import { accountModels } from '../../src/main/accountModels'
import type { ListedModel } from '../../src/shared/modelNames'
import type { AccountMeta, BackendId, CronEffort } from '../../src/shared/types'
import { meta } from './helpers/accounts'

const listed = (id: string, ...efforts: CronEffort[]): ListedModel => ({ id, efforts })

function owner(
  accounts: AccountMeta[],
  lists: Record<string, ListedModel[] | undefined | 'fails' | 'hangs' | Promise<ListedModel[]>>
) {
  const asked: string[] = []
  let now = 0
  const models = accountModels({
    accounts: () => accounts,
    read: async (backend: BackendId, account: string) => {
      asked.push(`${backend} ${account}`)
      const list = lists[account]
      if (list === 'fails') throw new Error('app-server gone')
      if (list === 'hangs') return new Promise<never>(() => {})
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

  it('are only what the new key has once an account’s key is replaced: the list of the old key is gone at once, the next look reads again within the same minute, and a read of the old key still under way brings nothing back', async () => {
    const oldKeys = [listed('gpt-6.1-sol', 'low')]
    const o = owner([meta({ name: 'work', kind: 'codex-home' })], { work: oldKeys })
    await o.models.choices('codex', true)
    o.models.forget('codex', 'work')
    expect(await o.models.choices('codex', false)).toEqual({ notListed: 'reading' })

    let oldKeyAnswers!: (list: ListedModel[]) => void
    o.lists.work = new Promise((resolve) => (oldKeyAnswers = resolve))
    const lookOnTheOldKey = o.models.choices('codex', true)
    o.models.forget('codex', 'work')
    o.lists.work = 'fails'
    oldKeyAnswers(oldKeys)
    await lookOnTheOldKey
    expect(await o.models.choices('codex', false)).toEqual({ notListed: 'reading' })
    expect(await o.models.ofOneAccount('codex', 'work')).toBeUndefined()

    o.lists.work = [listed('gpt-6-luna', 'low')]
    expect(labels(await o.models.choices('codex', true))).toEqual(['Luna'])
    expect(o.asked).toHaveLength(4)
  })

  it('give Codex’s codex-max and codex models a button each', async () => {
    const o = owner([meta({ name: 'work', kind: 'codex-home' })], {
      work: [listed('gpt-5.1-codex-max', 'low'), listed('gpt-5.3-codex', 'low')]
    })
    expect(labels(await o.models.choices('codex', true))).toEqual(['Codex', 'Codex Max'])
  })
})

const A_START_GIVES_UP_ON_A_READ_AFTER_MS = 5 * SECOND_MS

describe('the model list of each account a start checks its model against', () => {
  afterEach(() => vi.useRealTimers())

  it('is read for every account of the agent that is on and signed in, all at once, each kept apart', async () => {
    const o = owner(
      [
        meta({ name: 'a', kind: 'agy-home' }),
        meta({ name: 'b', kind: 'agy-home' }),
        meta({ name: 'off', kind: 'agy-home', enabled: false }),
        meta({ name: 'claude', kind: 'oauth' })
      ],
      {
        a: [listed('gemini-4-neon', 'low'), listed('claude-opus-5-5', 'low', 'high')],
        b: [listed('gemini-4-hydrogen', 'low')],
        off: [listed('claude-opus-9', 'low')]
      }
    )
    expect(await o.models.ofEachAccount('agy', false)).toEqual([
      {
        account: 'a',
        listed: [listed('gemini-4-neon', 'low'), listed('claude-opus-5-5', 'low', 'high')]
      },
      { account: 'b', listed: [listed('gemini-4-hydrogen', 'low')] }
    ])
    expect(o.asked.sort()).toEqual(['agy a', 'agy b'])
  })

  it('is the list read within the last minute, a picker’s read included, and read again after that', async () => {
    const o = owner([meta({ name: 'work', kind: 'codex-home' })], {
      work: [listed('gpt-6.1-sol', 'low')]
    })
    await o.models.choices('codex', true)
    o.later(30 * SECOND_MS)
    await o.models.ofEachAccount('codex', false)
    expect(o.asked).toEqual(['codex work'])
    o.later(MINUTE_MS)
    await o.models.ofEachAccount('codex', false)
    expect(o.asked).toEqual(['codex work', 'codex work'])
  })

  it('is the account’s last good list when a later read fails or lists nothing', async () => {
    const good = [listed('gemini-4-neon', 'low', 'high')]
    const o = owner([meta({ name: 'google', kind: 'agy-home' })], { google: good })
    await o.models.ofEachAccount('agy', false)
    o.lists.google = 'fails'
    o.later(MINUTE_MS)
    expect(await o.models.ofEachAccount('agy', false)).toEqual([
      { account: 'google', listed: good }
    ])
    o.lists.google = []
    o.later(MINUTE_MS)
    expect(await o.models.ofEachAccount('agy', false)).toEqual([
      { account: 'google', listed: good }
    ])
    expect(o.asked).toEqual(['agy google', 'agy google', 'agy google'])
  })

  it('is given up on after five seconds when a read hangs, for one account a session is opened again on as for all, the account’s last good list standing in, so one stuck account holds no start up longer', async () => {
    vi.useFakeTimers()
    const good = [listed('gpt-6.1-sol', 'low')]
    const o = owner(
      [meta({ name: 'stuck', kind: 'codex-home' }), meta({ name: 'never', kind: 'codex-home' })],
      { stuck: good, never: 'hangs' }
    )
    const first = o.models.ofEachAccount('codex', false)
    const theOneThatHangs = o.models.ofOneAccount('codex', 'never')
    await vi.advanceTimersByTimeAsync(A_START_GIVES_UP_ON_A_READ_AFTER_MS)
    expect(await theOneThatHangs).toBeUndefined()
    expect(await first).toEqual([
      { account: 'stuck', listed: good },
      { account: 'never', listed: undefined }
    ])

    o.lists.stuck = 'hangs'
    o.later(MINUTE_MS)
    let answered: unknown
    void o.models.ofEachAccount('codex', false).then((lists) => (answered = lists))
    await vi.advanceTimersByTimeAsync(A_START_GIVES_UP_ON_A_READ_AFTER_MS - 1)
    expect(answered).toBeUndefined()
    const theOneNowStuck = o.models.ofOneAccount('codex', 'stuck')
    await vi.advanceTimersByTimeAsync(1)
    expect(answered).toEqual([
      { account: 'stuck', listed: good },
      { account: 'never', listed: undefined }
    ])
    await vi.advanceTimersByTimeAsync(A_START_GIVES_UP_ON_A_READ_AFTER_MS)
    expect(await theOneNowStuck).toEqual(good)
  })

  it('is, for an Assist job, the list last read at once when some account has one, an account with none read in the background', async () => {
    vi.useFakeTimers()
    const good = [listed('gpt-6.1-sol', 'low')]
    const o = owner(
      [meta({ name: 'work', kind: 'codex-home' }), meta({ name: 'home', kind: 'codex-home' })],
      { work: good, home: 'hangs' }
    )
    const first = o.models.ofEachAccount('codex', false)
    await vi.advanceTimersByTimeAsync(A_START_GIVES_UP_ON_A_READ_AFTER_MS)
    await first
    o.lists.work = 'hangs'
    o.later(MINUTE_MS)
    o.asked.length = 0

    let answered: unknown
    void o.models.ofEachAccount('codex', true).then((lists) => (answered = lists))
    await vi.advanceTimersByTimeAsync(0)
    expect(answered).toEqual([
      { account: 'work', listed: good },
      { account: 'home', listed: undefined }
    ])
    expect(o.asked).toContain('codex home')
  })

  it('is, for an Assist job, read again in the background for every account, at most once a minute, so a later job goes by a list that changed', async () => {
    const before = [listed('gpt-6.1-sol', 'low')]
    const after = [listed('gpt-6.3-sol', 'low'), listed('gpt-6-luna', 'low')]
    const homeList = [listed('gpt-6.1-sol', 'low')]
    const o = owner(
      [meta({ name: 'work', kind: 'codex-home' }), meta({ name: 'home', kind: 'codex-home' })],
      { work: before, home: homeList }
    )
    await o.models.ofEachAccount('codex', false)
    o.lists.work = after
    o.lists.home = 'hangs'
    o.later(MINUTE_MS)
    o.asked.length = 0

    expect(await o.models.ofEachAccount('codex', true)).toEqual([
      { account: 'work', listed: before },
      { account: 'home', listed: homeList }
    ])
    expect(o.asked.sort()).toEqual(['codex home', 'codex work'])

    await new Promise((r) => setTimeout(r, 0))
    expect(await o.models.ofEachAccount('codex', true)).toEqual([
      { account: 'work', listed: after },
      { account: 'home', listed: homeList }
    ])
    expect(o.asked.sort()).toEqual(['codex home', 'codex work'])
  })

  it('is waited for, even for an Assist job, while no account has a list yet', async () => {
    const good = [listed('gpt-6.1-sol', 'low')]
    const o = owner([meta({ name: 'work', kind: 'codex-home' })], { work: good })
    expect(await o.models.ofEachAccount('codex', true)).toEqual([{ account: 'work', listed: good }])
  })

  it('is no list at all while no account is on and signed in', async () => {
    const o = owner([meta({ name: 'off', kind: 'codex-home', enabled: false })], {})
    expect(await o.models.ofEachAccount('codex', false)).toEqual([])
    expect(await o.models.ofEachAccount('codex', true)).toEqual([])
  })
})
