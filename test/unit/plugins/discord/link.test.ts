import { describe, it, expect } from 'vitest'
import http from 'http'
import type { AddressInfo } from 'net'
import {
  DiscordLink,
  type DiscordInteraction,
  type DiscordLinkDeps
} from '../../../../src/plugins/discord/main/link'
import { cardMessages } from '../../../../src/plugins/discord/main/cards'

function deps(): DiscordLinkDeps {
  return {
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
}

function stoppedLink(): DiscordLink {
  const link = new DiscordLink(deps())
  link.stop()
  return link
}

async function linkTo(server: http.Server): Promise<DiscordLink> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const link = new DiscordLink({
    ...deps(),
    apiUrl: `http://127.0.0.1:${port}`,
    readToken: async () => 'token'
  })
  await link.connect()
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

describe('DiscordLink: a card longer than one message', () => {
  it('that fails part-way deletes the parts already posted, then fails, so no part is left without its buttons and end', async () => {
    const posted: string[] = []
    const deleted: string[] = []
    const server = http.createServer((req, res) => {
      const reply = (status: number, body?: unknown): void => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(body === undefined ? undefined : JSON.stringify(body))
      }
      const url = req.url ?? ''
      if (url.endsWith('/users/@me')) return reply(200, { id: 'bot', username: 'bot' })
      if (url.endsWith('/oauth2/applications/@me')) return reply(200, { id: 'app', flags: 1 << 19 })
      if (req.method === 'POST' && url.endsWith('/channels/100/messages')) {
        if (posted.length === 2) return reply(403, { message: 'Missing Access', code: 50001 })
        posted.push(`m${posted.length + 1}`)
        return reply(200, { id: posted.at(-1) })
      }
      if (req.method === 'DELETE' && url.includes('/channels/100/messages/')) {
        deleted.push(url.split('/').at(-1) ?? '')
        return reply(204)
      }
      reply(404, { message: 'Unknown' })
    })
    const link = await linkTo(server)
    try {
      const card = { accent: 0, header: 'Long', body: 'word '.repeat(2000), buttons: [] }
      expect(cardMessages(card).length).toBeGreaterThan(2)
      await expect(link.card('100', card)).rejects.toThrow()
      expect(posted).toEqual(['m1', 'm2'])
      await expect.poll(() => [...deleted].sort()).toEqual(['m1', 'm2'])
    } finally {
      link.stop()
      server.closeAllConnections()
      await new Promise((r) => server.close(r))
    }
  })
})
