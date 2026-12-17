import { describe, expect, it } from 'vitest'
import { afterTheAccountsModelListsRead } from '@shared/defaultModels'
import type { InboxCardInput } from '@shared/inbox'

const efforts = ['low' as const]
const listWithDefault = (id: string) => [
  { id: 'gpt-6.2-sol', efforts },
  { id, efforts, isDefault: true as const }
]
const listMarking = (id: string) => [{ id, efforts, isDefault: true as const }]

const factsOf = (card: InboxCardInput | undefined): string[] =>
  (card?.blocks ?? []).flatMap((b) => (b.type === 'facts' ? b.items.map((i) => i.text) : []))

describe('telling the owner once when an agent’s default model changes', () => {
  it('a default not seen before posts one card with the old and the new model, each with its price, and is remembered', () => {
    const after = afterTheAccountsModelListsRead(
      'codex',
      ['gpt-6.1-sol', 'gpt-6.2-sol'],
      [listWithDefault('gpt-6.3-astra')]
    )
    expect(after?.seen).toEqual(['gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6.3-astra'])
    expect(after?.cards).toHaveLength(1)
    expect(after?.cards[0].title).toContain('gpt-6.3-astra')
    const [before, now] = factsOf(after?.cards[0])
    expect(before).toMatch(/gpt-6\.2-sol\b.*\$2\b.*\$0\.10\b.*\$10\b/)
    expect(now).toMatch(/gpt-6\.3-astra\b.*\$8\b.*\$0\.40\b.*\$40\b/)
  })

  it('defaults already seen, whichever account marks them, post nothing', () => {
    const seen = ['gpt-6.2-sol', 'gpt-6.3-astra']
    expect(
      afterTheAccountsModelListsRead('codex', seen, [
        listWithDefault('gpt-6.3-astra'),
        listMarking('gpt-6.2-sol')
      ])
    ).toBeUndefined()
  })

  it('the first default a fresh install reads is remembered with no card, since nothing changed for its owner', () => {
    expect(
      afterTheAccountsModelListsRead('codex', undefined, [listWithDefault('gpt-6.3-astra')])
    ).toEqual({ seen: ['gpt-6.3-astra'], cards: [] })
  })

  it('a fresh install whose accounts mark different defaults remembers every one of them with no card', () => {
    const after = afterTheAccountsModelListsRead('codex', undefined, [
      listMarking('gpt-6.2-sol'),
      listWithDefault('gpt-6.3-astra')
    ])
    expect(after?.cards).toEqual([])
    expect([...(after?.seen ?? [])].sort()).toEqual(['gpt-6.2-sol', 'gpt-6.3-astra'])
  })

  it('a list that marks no default changes nothing', () => {
    expect(
      afterTheAccountsModelListsRead('codex', [], [[{ id: 'gpt-6.2-sol', efforts }]])
    ).toBeUndefined()
  })

  it('when one account marks a new default and another an old one, one card names the new default against the last default seen', () => {
    const after = afterTheAccountsModelListsRead(
      'codex',
      ['gpt-6.1-sol', 'gpt-6.2-sol'],
      [listMarking('gpt-6.1-sol'), listWithDefault('gpt-6.3-astra')]
    )
    expect(after?.seen).toEqual(['gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6.3-astra'])
    expect(after?.cards).toHaveLength(1)
    expect(after?.cards[0].title).toContain('gpt-6.3-astra')
    const [before, now] = factsOf(after?.cards[0])
    expect(before).toMatch(/gpt-6\.2-sol\b/)
    expect(now).toMatch(/gpt-6\.3-astra\b/)
  })

  it('two accounts with two different new defaults post a card for each, both against the last default seen before this read', () => {
    const after = afterTheAccountsModelListsRead(
      'codex',
      ['gpt-6.2-sol'],
      [listWithDefault('gpt-6.3-astra'), listWithDefault('gpt-7-nova')]
    )
    expect([...(after?.seen ?? [])].sort()).toEqual(['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-7-nova'])
    expect(after?.cards).toHaveLength(2)
    const astra = after?.cards.find((c) => c.title.includes('gpt-6.3-astra'))
    const nova = after?.cards.find((c) => c.title.includes('gpt-7-nova'))
    for (const card of [astra, nova]) {
      const facts = factsOf(card)
      expect(facts).toHaveLength(2)
      expect(facts[0]).toMatch(/gpt-6\.2-sol\b/)
    }
    expect(factsOf(astra)[1]).toMatch(/gpt-6\.3-astra\b/)
    expect(factsOf(nova)[1]).toMatch(/gpt-7-nova\b/)
  })

  it('a new default marked by two accounts posts one card and is remembered once', () => {
    const after = afterTheAccountsModelListsRead(
      'codex',
      ['gpt-6.2-sol'],
      [listWithDefault('gpt-6.3-astra'), listMarking('gpt-6.3-astra')]
    )
    expect(after?.seen).toEqual(['gpt-6.2-sol', 'gpt-6.3-astra'])
    expect(after?.cards).toHaveLength(1)
  })

  it('a new default Koloft has no price for yet still gets its card, saying so', () => {
    const after = afterTheAccountsModelListsRead(
      'codex',
      ['gpt-6.2-sol'],
      [listWithDefault('gpt-7-nova')]
    )
    const [before, now] = factsOf(after?.cards[0])
    expect(before).toMatch(/gpt-6\.2-sol\b.*\$2\b/)
    expect(now).toMatch(/gpt-7-nova\b/)
    expect(now).not.toMatch(/\$/)
  })
})
