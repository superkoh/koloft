import { describe, expect, it } from 'vitest'
import {
  afterTheAccountsModelListsRead,
  type DefaultsSeenOnEachAccount
} from '@shared/defaultModels'
import type { InboxCardInput } from '@shared/inbox'
import type { ListOfAnAccount } from '@shared/modelCheck'
import { DEFAULT_SETTINGS, sanitizeLoadedSettings } from '@shared/settingsOps'
import { Inbox, type InboxHost } from '../../src/plugins/inbox/main/inbox'

const efforts = ['low' as const]

const marking = (account: string, id: string): ListOfAnAccount => ({
  account,
  listed: [
    { id: 'gpt-6-luna', efforts },
    { id, efforts, isDefault: true }
  ]
})

type Read = ReturnType<typeof afterTheAccountsModelListsRead>

const cardsOf = (after: Read): InboxCardInput[] => after?.cards ?? []
const seenAfter = (
  before: DefaultsSeenOnEachAccount | undefined,
  after: Read
): DefaultsSeenOnEachAccount | undefined => after?.seen ?? before

const factsOf = (card: InboxCardInput | undefined): string[] =>
  (card?.blocks ?? []).flatMap((b) => (b.type === 'facts' ? b.items.map((i) => i.text) : []))

const textOf = (card: InboxCardInput | undefined): string =>
  (card?.blocks ?? []).flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n')

const SOL_PRICED = /gpt-6\.2-sol\b.*\$2\b.*\$0\.10\b.*\$10\b/
const ASTRA_PRICED = /gpt-6\.3-astra\b.*\$8\b.*\$0\.40\b.*\$40\b/

describe('telling the owner once when a Codex account marks a default model it never marked before', () => {
  it('an account that marks a new default posts one card: its title names the new model, Before is that account’s last default and Now the new one, each priced in, cached and out per million tokens, the text names the account, and its link opens Settings ▸ Sessions ▸ Default model at the Codex row', () => {
    const seen = { team: ['gpt-6.1-sol', 'gpt-6.2-sol'] }
    const after = afterTheAccountsModelListsRead('codex', seen, [marking('team', 'gpt-6.3-astra')])
    expect(seenAfter(seen, after)).toEqual({
      team: ['gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6.3-astra']
    })
    const cards = cardsOf(after)
    expect(cards).toHaveLength(1)
    expect(cards[0].title).toBe("Codex's default model is now gpt-6.3-astra")
    const [before, now, ...more] = factsOf(cards[0])
    expect(before).toMatch(/^Before:/)
    expect(before).toMatch(SOL_PRICED)
    expect(now).toMatch(/^Now:/)
    expect(now).toMatch(ASTRA_PRICED)
    expect(more).toEqual([])
    expect(textOf(cards[0])).toContain('team')
    expect(cards[0].links).toEqual([
      {
        label: 'Pick a default model',
        to: { type: 'model-setting', setting: { at: 'koloft', backend: 'codex' } }
      }
    ])
  })

  it('Before is the moving account’s own last default, not another account’s, and the card names only the account that moved', () => {
    const seen = { team: ['gpt-6.1-sol'], solo: ['gpt-6.2-sol'] }
    const after = afterTheAccountsModelListsRead('codex', seen, [
      marking('team', 'gpt-6.3-astra'),
      marking('solo', 'gpt-6.2-sol')
    ])
    const cards = cardsOf(after)
    expect(cards).toHaveLength(1)
    const [before, now] = factsOf(cards[0])
    expect(before).toMatch(/gpt-6\.1-sol\b/)
    expect(before).not.toMatch(/gpt-6\.2-sol/)
    expect(now).toMatch(/gpt-6\.3-astra\b/)
    expect(textOf(cards[0])).toContain('team')
    expect(textOf(cards[0])).not.toContain('solo')
    expect(seenAfter(seen, after)).toEqual({
      team: ['gpt-6.1-sol', 'gpt-6.3-astra'],
      solo: ['gpt-6.2-sol']
    })
  })

  it('an account that moves to a default only another account had marked still gets its card, since it never marked that default itself', () => {
    const seen = { team: ['gpt-6.2-sol', 'gpt-6.3-astra'], solo: ['gpt-6.2-sol'] }
    const after = afterTheAccountsModelListsRead('codex', seen, [
      marking('team', 'gpt-6.3-astra'),
      marking('solo', 'gpt-6.3-astra')
    ])
    const cards = cardsOf(after)
    expect(cards).toHaveLength(1)
    expect(cards[0].title).toContain('gpt-6.3-astra')
    expect(factsOf(cards[0])[0]).toMatch(SOL_PRICED)
    expect(textOf(cards[0])).toContain('solo')
    expect(textOf(cards[0])).not.toContain('team')
  })

  it('an account read for the first time is remembered with no card, whether it is the only account or one added beside accounts already known', () => {
    const alone = afterTheAccountsModelListsRead('codex', undefined, [
      marking('team', 'gpt-6.3-astra')
    ])
    expect(cardsOf(alone)).toEqual([])
    expect(seenAfter(undefined, alone)).toEqual({ team: ['gpt-6.3-astra'] })

    const seen = { team: ['gpt-6.2-sol'] }
    const beside = afterTheAccountsModelListsRead('codex', seen, [
      marking('team', 'gpt-6.2-sol'),
      marking('solo', 'gpt-6.3-astra')
    ])
    expect(cardsOf(beside)).toEqual([])
    expect(seenAfter(seen, beside)).toEqual({
      team: ['gpt-6.2-sol'],
      solo: ['gpt-6.3-astra']
    })
  })

  it('a fresh install whose accounts mark different defaults on their first read posts no card', () => {
    const after = afterTheAccountsModelListsRead(
      'codex',
      DEFAULT_SETTINGS.defaultModelsSeen.codex,
      [marking('team', 'gpt-6.2-sol'), marking('solo', 'gpt-6.3-astra')]
    )
    expect(cardsOf(after)).toEqual([])
  })

  it('two accounts whose defaults differ from each other, neither of them changing, post no card and change nothing remembered', () => {
    const seen = { team: ['gpt-6.2-sol'], solo: ['gpt-6.3-astra'] }
    for (let i = 0; i < 2; i++) {
      const after = afterTheAccountsModelListsRead('codex', seen, [
        marking('team', 'gpt-6.2-sol'),
        marking('solo', 'gpt-6.3-astra')
      ])
      expect(cardsOf(after)).toEqual([])
      expect(seenAfter(seen, after)).toEqual(seen)
    }
  })

  it('two accounts that both move to the same new default post one card naming both', () => {
    const seen = { team: ['gpt-6.2-sol'], solo: ['gpt-6.2-sol'] }
    const after = afterTheAccountsModelListsRead('codex', seen, [
      marking('team', 'gpt-6.3-astra'),
      marking('solo', 'gpt-6.3-astra')
    ])
    const cards = cardsOf(after)
    expect(cards).toHaveLength(1)
    expect(cards[0].title).toContain('gpt-6.3-astra')
    expect(textOf(cards[0])).toContain('team')
    expect(textOf(cards[0])).toContain('solo')
    expect(seenAfter(seen, after)).toEqual({
      team: ['gpt-6.2-sol', 'gpt-6.3-astra'],
      solo: ['gpt-6.2-sol', 'gpt-6.3-astra']
    })
  })

  it('two accounts that move to two different new defaults post a card for each, each against that account’s own last default', () => {
    const seen = { team: ['gpt-6.2-sol'], solo: ['gpt-6.1-sol'] }
    const cards = cardsOf(
      afterTheAccountsModelListsRead('codex', seen, [
        marking('team', 'gpt-6.3-astra'),
        marking('solo', 'gpt-7-nova')
      ])
    )
    expect(cards).toHaveLength(2)
    const astra = cards.find((c) => c.title.includes('gpt-6.3-astra'))
    const nova = cards.find((c) => c.title.includes('gpt-7-nova'))
    expect(factsOf(astra)[0]).toMatch(/gpt-6\.2-sol\b/)
    expect(textOf(astra)).toContain('team')
    expect(factsOf(nova)[0]).toMatch(/gpt-6\.1-sol\b/)
    expect(textOf(nova)).toContain('solo')
  })

  it('an account going back to a default it marked before posts no card', () => {
    const seen = { team: ['gpt-6.2-sol', 'gpt-6.3-astra'] }
    const after = afterTheAccountsModelListsRead('codex', seen, [marking('team', 'gpt-6.2-sol')])
    expect(cardsOf(after)).toEqual([])
    expect(seenAfter(seen, after)).toEqual(seen)
  })

  it('a list that marks no default, or an account whose list could not be read, posts no card and leaves that account unremembered', () => {
    const seen = { team: ['gpt-6.2-sol'] }
    const after = afterTheAccountsModelListsRead('codex', seen, [
      { account: 'team', listed: [{ id: 'gpt-6.3-astra', efforts }] },
      { account: 'solo', listed: undefined },
      { account: 'other', listed: [{ id: 'gpt-6.3-astra', efforts }] }
    ])
    expect(cardsOf(after)).toEqual([])
    expect(seenAfter(seen, after)).toEqual(seen)
  })

  it('a new default Koloft has no price for yet still gets its card, saying its price is not known', () => {
    const cards = cardsOf(
      afterTheAccountsModelListsRead('codex', { team: ['gpt-6.2-sol'] }, [
        marking('team', 'gpt-7-nova')
      ])
    )
    expect(cards).toHaveLength(1)
    const [before, now] = factsOf(cards[0])
    expect(before).toMatch(SOL_PRICED)
    expect(now).toMatch(/gpt-7-nova\b/)
    expect(now).toContain('price not known to Koloft yet')
    expect(now).not.toMatch(/\$/)
  })
})

describe('the default-model card in the Inbox', () => {
  function inboxHost(): InboxHost {
    return {
      now: () => 1_000_000,
      startSession: async () => ({ ok: true, sessionRef: 'tab-1', title: 'New session' }),
      notifyHighCard: () => {},
      changed: () => {}
    }
  }

  it('once dismissed, the card for a model never comes back, not even after a restart when another account moves to that model', () => {
    const inbox = new Inbox(inboxHost(), null)
    const koloft = inbox.register({ id: 'koloft', name: 'Koloft' })
    const seen = { team: ['gpt-6.2-sol'], solo: ['gpt-6.2-sol'] }

    const first = afterTheAccountsModelListsRead('codex', seen, [
      marking('team', 'gpt-6.3-astra'),
      marking('solo', 'gpt-6.2-sol')
    ])
    expect(cardsOf(first)).toHaveLength(1)
    const posted = koloft.post(cardsOf(first)[0])
    expect(posted.status).toBe('created')
    if (posted.status !== 'created') return
    inbox.dismiss(posted.id)
    expect(inbox.snapshot().cards.filter((c) => c.state !== 'closed')).toEqual([])

    const reopened = new Inbox(inboxHost(), inbox.savedState())
    const koloftAgain = reopened.register({ id: 'koloft', name: 'Koloft' })
    const later = afterTheAccountsModelListsRead('codex', seenAfter(seen, first), [
      marking('team', 'gpt-6.3-astra'),
      marking('solo', 'gpt-6.3-astra')
    ])
    expect(cardsOf(later)).toHaveLength(1)
    expect(koloftAgain.post(cardsOf(later)[0]).status).toBe('settled')
    expect(reopened.snapshot().cards.filter((c) => c.state !== 'closed')).toEqual([])
  })
})

describe('an owner upgrading from a Koloft that kept no record of default models', () => {
  const account = (name: string, kind: string) => ({ name, kind, enabled: true, addedAt: 1 })

  it('is told once about gpt-6.3-astra on a Codex account they already had, against gpt-6.2-sol with both prices, and told nothing about one still on gpt-6.1-sol or one added after the upgrade', () => {
    const upgraded = sanitizeLoadedSettings({
      accounts: [account('team', 'codex-home'), account('solo', 'codex-home')]
    })
    const seen = upgraded.defaultModelsSeen.codex
    const after = afterTheAccountsModelListsRead('codex', seen, [
      marking('team', 'gpt-6.3-astra'),
      marking('solo', 'gpt-6.1-sol'),
      marking('added-later', 'gpt-6.3-astra')
    ])
    const cards = cardsOf(after)
    expect(cards).toHaveLength(1)
    expect(cards[0].title).toBe("Codex's default model is now gpt-6.3-astra")
    const [before, now] = factsOf(cards[0])
    expect(before).toMatch(SOL_PRICED)
    expect(now).toMatch(ASTRA_PRICED)
    expect(textOf(cards[0])).toContain('team')
    expect(textOf(cards[0])).not.toContain('solo')
    expect(textOf(cards[0])).not.toContain('added-later')
  })

  it('is told nothing on a Codex account still on gpt-6.2-sol', () => {
    const upgraded = sanitizeLoadedSettings({ accounts: [account('team', 'codex-home')] })
    const after = afterTheAccountsModelListsRead('codex', upgraded.defaultModelsSeen.codex, [
      marking('team', 'gpt-6.2-sol')
    ])
    expect(cardsOf(after)).toEqual([])
  })

  it('with no Codex account at the upgrade, is told nothing about the first Codex account added after it', () => {
    const upgraded = sanitizeLoadedSettings({ accounts: [account('me', 'oauth')] })
    const after = afterTheAccountsModelListsRead('codex', upgraded.defaultModelsSeen.codex, [
      marking('team', 'gpt-6.3-astra')
    ])
    expect(cardsOf(after)).toEqual([])
  })
})
