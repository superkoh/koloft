import { describe, it, expect } from 'vitest'
import { toChannel } from '../../../../src/plugins/discord/main/slash'
import { accentOf, CONDUCTOR_ACCENT } from '../../../../src/plugins/discord/main/cards'

describe('a slash command run from Discord', () => {
  it('hands on its result card for the tab the command ran in, in the butler’s colour for the butler and in the session’s own colour for any other', () => {
    const handedOn: unknown[] = []
    const to = toChannel('222', () => ({
      say: () => undefined,
      commandResult: (tab, channelId, card) => void handedOn.push([tab, channelId, card.accent])
    }))
    to.result({ target: { name: 'Alfred', tabId: 't1', overseer: true }, header: 'h', body: 'b' })
    to.result({
      target: { name: 'fix-login', tabId: 't2', overseer: false },
      header: 'h',
      body: 'b'
    })
    expect(handedOn).toEqual([
      ['t1', '222', CONDUCTOR_ACCENT],
      ['t2', '222', accentOf('fix-login')]
    ])
  })
})
