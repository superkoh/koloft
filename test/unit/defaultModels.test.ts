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

const cardOn = (cards: InboxCardInput[], account: string): InboxCardInput | undefined =>
  cards.find((c) => textOf(c).includes(account))

const SOL_PRICED = /gpt-6\.2-sol\b.*\$2\b.*\$0\.10\b.*\$10\b/
const ASTRA_PRICED = /gpt-6\.3-astra\b.*\$8\b.*\$0\.40\b.*\$40\b/

describe('telling the owner when a Codex account’s default model is not the one it showed last', () => {
  it('an account that shows a new default posts one card: its title names the new model, Before is the model that account showed last and Now the new one, each priced in, cached and out per million tokens, the text names the account, and its link opens Settings ▸ Sessions ▸ Default model at the Codex row; the account then holds only the default it just showed', () => {
    const seen = { team: ['gpt-6.2-sol'] }
    const after = afterTheAccountsModelListsRead('codex', seen, [marking('team', 'gpt-6.3-astra')])
    expect(seenAfter(seen, after)).toEqual({ team: ['gpt-6.3-astra'] })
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
      team: ['gpt-6.3-astra'],
      solo: ['gpt-6.2-sol']
    })
  })

  it('an account that moves to a default another account already shows still gets its card, since it never showed that default itself', () => {
    const seen = { team: ['gpt-6.3-astra'], solo: ['gpt-6.2-sol'] }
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

  it('two accounts that move to the same new default in one read post a card each, each naming only its own account and its own Before', () => {
    const seen = { team: ['gpt-6.2-sol'], solo: ['gpt-6.1-sol'] }
    const after = afterTheAccountsModelListsRead('codex', seen, [
      marking('team', 'gpt-6.3-astra'),
      marking('solo', 'gpt-6.3-astra')
    ])
    const cards = cardsOf(after)
    expect(cards).toHaveLength(2)
    const team = cardOn(cards, 'team')
    const solo = cardOn(cards, 'solo')
    expect(team?.title).toContain('gpt-6.3-astra')
    expect(solo?.title).toContain('gpt-6.3-astra')
    expect(textOf(team)).not.toContain('solo')
    expect(textOf(solo)).not.toContain('team')
    expect(factsOf(team)[0]).toMatch(/gpt-6\.2-sol\b/)
    expect(factsOf(solo)[0]).toMatch(/gpt-6\.1-sol\b/)
    expect(seenAfter(seen, after)).toEqual({
      team: ['gpt-6.3-astra'],
      solo: ['gpt-6.3-astra']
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

  it('an account whose default goes away and then back is told both times, Before being the model it showed last each time', () => {
    let seen: DefaultsSeenOnEachAccount | undefined = { team: ['gpt-6.2-sol'] }

    const away = afterTheAccountsModelListsRead('codex', seen, [marking('team', 'gpt-6.3-astra')])
    expect(cardsOf(away)).toHaveLength(1)
    expect(factsOf(cardsOf(away)[0])).toEqual([
      expect.stringMatching(/^Before: gpt-6\.2-sol\b/),
      expect.stringMatching(/^Now: gpt-6\.3-astra\b/)
    ])
    seen = seenAfter(seen, away)

    const back = afterTheAccountsModelListsRead('codex', seen, [marking('team', 'gpt-6.2-sol')])
    expect(cardsOf(back)).toHaveLength(1)
    expect(cardsOf(back)[0].title).toBe("Codex's default model is now gpt-6.2-sol")
    expect(factsOf(cardsOf(back)[0])).toEqual([
      expect.stringMatching(/^Before: gpt-6\.3-astra\b/),
      expect.stringMatching(/^Now: gpt-6\.2-sol\b/)
    ])
    expect(seenAfter(seen, back)).toEqual({ team: ['gpt-6.2-sol'] })
  })

  it('a list that marks no default, or an account whose list could not be read, posts no card and leaves that account as it was', () => {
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

describe('the default-model cards in the Inbox', () => {
  function inboxHost(): InboxHost {
    return {
      now: () => 1_000_000,
      startSession: async () => ({ ok: true, sessionRef: 'tab-1', title: 'New session' }),
      notifyHighCard: () => {},
      changed: () => {}
    }
  }

  const openCards = (inbox: Inbox) => inbox.snapshot().cards.filter((c) => c.state !== 'closed')

  it('a card still open for one account stays as it is when another account moves to the same model in a later read: both are open, each naming its own account', () => {
    const inbox = new Inbox(inboxHost(), null)
    const koloft = inbox.register({ id: 'koloft', name: 'Koloft' })
    const seen = { team: ['gpt-6.2-sol'], solo: ['gpt-6.1-sol'] }

    const first = afterTheAccountsModelListsRead('codex', seen, [
      marking('team', 'gpt-6.3-astra'),
      marking('solo', 'gpt-6.1-sol')
    ])
    expect(cardsOf(first)).toHaveLength(1)
    expect(koloft.post(cardsOf(first)[0]).status).toBe('created')

    const later = afterTheAccountsModelListsRead('codex', seenAfter(seen, first), [
      marking('team', 'gpt-6.3-astra'),
      marking('solo', 'gpt-6.3-astra')
    ])
    expect(cardsOf(later)).toHaveLength(1)
    expect(koloft.post(cardsOf(later)[0]).status).toBe('created')

    const open = openCards(inbox)
    expect(open).toHaveLength(2)
    const texts = open.map((c) => textOf(c))
    expect(texts.filter((t) => t.includes('team') && !t.includes('solo'))).toHaveLength(1)
    expect(texts.filter((t) => t.includes('solo') && !t.includes('team'))).toHaveLength(1)
    const soloCard = open.find((c) => textOf(c).includes('solo'))
    expect(factsOf(soloCard)[0]).toMatch(/gpt-6\.1-sol\b/)
  })

  it('a dismissed card for one account does not stop another account’s card for the same model, even after a restart, and the dismissed account is not told again while its default stays', () => {
    const inbox = new Inbox(inboxHost(), null)
    const koloft = inbox.register({ id: 'koloft', name: 'Koloft' })
    const seen = { team: ['gpt-6.2-sol'], solo: ['gpt-6.2-sol'] }

    const first = afterTheAccountsModelListsRead('codex', seen, [
      marking('team', 'gpt-6.3-astra'),
      marking('solo', 'gpt-6.2-sol')
    ])
    const posted = koloft.post(cardsOf(first)[0])
    expect(posted.status).toBe('created')
    if (posted.status !== 'created') return
    inbox.dismiss(posted.id)
    expect(openCards(inbox)).toEqual([])

    const reopened = new Inbox(inboxHost(), inbox.savedState())
    const koloftAgain = reopened.register({ id: 'koloft', name: 'Koloft' })
    const later = afterTheAccountsModelListsRead('codex', seenAfter(seen, first), [
      marking('team', 'gpt-6.3-astra'),
      marking('solo', 'gpt-6.3-astra')
    ])
    const cards = cardsOf(later)
    expect(cards).toHaveLength(1)
    expect(textOf(cards[0])).toContain('solo')
    expect(textOf(cards[0])).not.toContain('team')
    expect(koloftAgain.post(cards[0]).status).toBe('created')
    expect(openCards(reopened)).toHaveLength(1)
  })
})

describe('an owner upgrading from a Koloft that kept no record of default models', () => {
  const account = (name: string, kind: string) => ({ name, kind, enabled: true, addedAt: 1 })

  it('is told once about gpt-6.3-astra on a Codex account they already had, against gpt-6.2-sol with both prices, and told nothing about one still on gpt-6.1-sol or one added after the upgrade; each then holds only the default it showed', () => {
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
    expect(seenAfter(seen, after)).toEqual({
      team: ['gpt-6.3-astra'],
      solo: ['gpt-6.1-sol'],
      'added-later': ['gpt-6.3-astra']
    })
  })

  it('is told nothing on a Codex account still on gpt-6.2-sol, which then holds only gpt-6.2-sol', () => {
    const upgraded = sanitizeLoadedSettings({ accounts: [account('team', 'codex-home')] })
    const seen = upgraded.defaultModelsSeen.codex
    const after = afterTheAccountsModelListsRead('codex', seen, [marking('team', 'gpt-6.2-sol')])
    expect(cardsOf(after)).toEqual([])
    expect(seenAfter(seen, after)).toEqual({ team: ['gpt-6.2-sol'] })
  })

  it('is told nothing on a Codex account first read on gpt-6.1-sol, and told when it later moves to gpt-6.2-sol, Before being gpt-6.1-sol', () => {
    const upgraded = sanitizeLoadedSettings({ accounts: [account('team', 'codex-home')] })
    const seen = upgraded.defaultModelsSeen.codex
    const first = afterTheAccountsModelListsRead('codex', seen, [marking('team', 'gpt-6.1-sol')])
    expect(cardsOf(first)).toEqual([])

    const later = afterTheAccountsModelListsRead('codex', seenAfter(seen, first), [
      marking('team', 'gpt-6.2-sol')
    ])
    const cards = cardsOf(later)
    expect(cards).toHaveLength(1)
    expect(cards[0].title).toBe("Codex's default model is now gpt-6.2-sol")
    const [before, now] = factsOf(cards[0])
    expect(before).toMatch(/^Before: gpt-6\.1-sol\b/)
    expect(now).toMatch(SOL_PRICED)
  })

  it('with no Codex account at the upgrade, is told nothing about the first Codex account added after it', () => {
    const upgraded = sanitizeLoadedSettings({ accounts: [account('me', 'oauth')] })
    const after = afterTheAccountsModelListsRead('codex', upgraded.defaultModelsSeen.codex, [
      marking('team', 'gpt-6.3-astra')
    ])
    expect(cardsOf(after)).toEqual([])
  })
})
