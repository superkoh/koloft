import { describe, it, expect } from 'vitest'
import { DiscordLink, type DiscordLinkDeps } from '../../../../src/plugins/discord/main/link'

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

describe('DiscordLink once stopped', () => {
  it('archiving a thread or adding the owner to it fails as a rejected promise, so a caller’s .catch takes it', async () => {
    const link = stoppedLink()
    let archive: Promise<unknown> | undefined
    let add: Promise<unknown> | undefined
    expect(() => (archive = link.archiveThread('t1'))).not.toThrow()
    expect(() => (add = link.addToThread('t1', 'owner'))).not.toThrow()
    await expect(archive).rejects.toThrow('Discord is not connected.')
    await expect(add).rejects.toThrow('Discord is not connected.')
  })
})
