import { describe, it, expect } from 'vitest'
import {
  DiscordLink,
  type DiscordInteraction,
  type DiscordLinkDeps
} from '../../../../src/plugins/discord/main/link'

function stoppedLink(): DiscordLink {
  const deps: DiscordLinkDeps = {
    apiUrl: null,
    readToken: async () => null,
    takeLock: () => true,
    releaseLock: () => undefined,
    owner: () => undefined,
    foundAppOwner: () => undefined,
    push: () => undefined,
    onMessage: () => undefined,
    onInteraction: () => undefined,
    onReady: () => undefined,
    postFailed: () => undefined
  }
  const link = new DiscordLink(deps)
  link.stop()
  return link
}

const PRESS: DiscordInteraction = {
  id: 'i1',
  applicationId: 'a1',
  token: 'tok',
  type: 3,
  channelId: 'c1',
  userId: 'owner',
  command: '',
  options: {}
}

describe('DiscordLink once stopped', () => {
  it('a call that only sends something to Discord fails as a rejected promise, so a caller’s .catch takes it', async () => {
    const link = stoppedLink()
    const calls: [string, () => Promise<unknown>][] = [
      ['archiveThread', () => link.archiveThread('t1')],
      ['addToThread', () => link.addToThread('t1', 'owner')],
      ['respond', () => link.respond(PRESS, {})],
      ['followUp', () => link.followUp(PRESS, 'hi')],
      ['react', () => link.react('c1', 'm1', '✅', true)]
    ]
    for (const [name, call] of calls) {
      let sent: Promise<unknown> | undefined
      expect(() => (sent = call()), name).not.toThrow()
      await expect(sent, name).rejects.toThrow('Discord is not connected.')
    }
  })
})
