import { describe, expect, it } from 'vitest'
import { afterAModelListRead } from '@shared/defaultModels'
import type { InboxCardInput } from '@shared/inbox'

const efforts = ['low' as const]
const listWithDefault = (id: string) => [
  { id: 'gpt-6.2-sol', efforts },
  { id, efforts, isDefault: true as const }
]

const factsOf = (card: InboxCardInput | undefined): string[] =>
  (card?.blocks ?? []).flatMap((b) => (b.type === 'facts' ? b.items.map((i) => i.text) : []))

describe('telling the owner once when an agent’s default model changes', () => {
  it('a default not seen before posts one card with the old and the new model, each with its price, and is remembered', () => {
    const after = afterAModelListRead(
      'codex',
      ['gpt-6.1-sol', 'gpt-6.2-sol'],
      listWithDefault('gpt-6.3-astra')
    )
    expect(after?.seen).toEqual(['gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6.3-astra'])
    expect(after?.card?.title).toContain('gpt-6.3-astra')
    const [before, now] = factsOf(after?.card)
    expect(before).toMatch(/gpt-6\.2-sol\b.*\$2\b.*\$0\.10\b.*\$10\b/)
    expect(now).toMatch(/gpt-6\.3-astra\b.*\$8\b.*\$0\.40\b.*\$40\b/)
  })

  it('a default already seen, by any account, posts nothing', () => {
    const seen = ['gpt-6.2-sol', 'gpt-6.3-astra']
    expect(afterAModelListRead('codex', seen, listWithDefault('gpt-6.3-astra'))).toBeUndefined()
    expect(
      afterAModelListRead('codex', seen, [{ id: 'gpt-6.2-sol', efforts, isDefault: true }])
    ).toBeUndefined()
  })

  it('the first default a fresh install reads is remembered with no card, since nothing changed for its owner', () => {
    expect(afterAModelListRead('codex', undefined, listWithDefault('gpt-6.3-astra'))).toEqual({
      seen: ['gpt-6.3-astra']
    })
  })

  it('a list that marks no default changes nothing', () => {
    expect(afterAModelListRead('codex', [], [{ id: 'gpt-6.2-sol', efforts }])).toBeUndefined()
  })

  it('a new default Koloft has no price for yet still gets its card, saying so', () => {
    const after = afterAModelListRead('codex', ['gpt-6.2-sol'], listWithDefault('gpt-7-nova'))
    const [before, now] = factsOf(after?.card)
    expect(before).toMatch(/gpt-6\.2-sol\b.*\$2\b/)
    expect(now).toMatch(/gpt-7-nova\b/)
    expect(now).not.toMatch(/\$/)
  })
})
