import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { ConnectorVerifyResult } from '@core/connector'
import { gmailConnector } from '@plugins/gmail/main/connector'
import type { FakeGmail } from '../../../e2e/helpers/fakeGmail'
import { ADDRESS, KEY, fakeGmailForThisTest, gmailWith } from '../../helpers/gmailWorld'

const TOO_MANY_ON_IMAP = '[ALERT] Too many simultaneous connections. (Failure)'
const TOO_MANY_ON_SMTP = '454 4.7.0 Too many login attempts, please try again later. x - gsmtp'
const WEB_FIRST_ON_IMAP =
  '[WEBALERT https://accounts.example.com/signin] Web login required. (Failure)'
const WEB_FIRST_ON_SMTP =
  '534 5.7.14 Please log in with your web browser and then try again. x - gsmtp'
const LONGER_THAN_KOLOFT_WAITS_FOR_A_FIRST_WORD_MS = 25_000

const connect = (fake: FakeGmail, key: string, address: string): Promise<ConnectorVerifyResult> =>
  gmailConnector(fake.servers).setup!.verifyIdentity(key, address)

async function errorOf(answer: Promise<ConnectorVerifyResult>): Promise<string> {
  const got = await answer
  expect(got.ok).toBe(false)
  expect(got).not.toHaveProperty('secretPayload')
  const { error } = got as Extract<ConnectorVerifyResult, { ok: false }>
  expect(error).not.toContain(KEY)
  return error
}

async function whileTimeRunsOn<T>(fake: FakeGmail, work: () => Promise<T>): Promise<T> {
  await vi.waitFor(() => expect(fake.connections()).toBe(0))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => void vi.useRealTimers())
  const done = work()
  while (fake.connections() === 0) await new Promise((next) => setImmediate(next))
  await vi.advanceTimersByTimeAsync(LONGER_THAN_KOLOFT_WAITS_FOR_A_FIRST_WORD_MS)
  return done
}

describe('connecting a Gmail mailbox', () => {
  it('signs in to the reading and the sending server, with the letters as Google shows them, and names the account by its address', async () => {
    const fake = await fakeGmailForThisTest()
    fake.addMailbox(ADDRESS, KEY)
    const got = await connect(fake, ' abcd efgh ijkl mnop\n', ' Sam.Shop@Example.com ')
    expect(got).toMatchObject({ ok: true, identity: { identityKey: ADDRESS, label: ADDRESS } })
    expect(fake.signIns).toHaveLength(2)
    for (const server of ['imap', 'smtp'])
      expect(fake.signIns).toContainEqual({ server, address: ADDRESS, key: KEY, let: 'in' })
  })

  it.each([
    ['a key Google does not know', 'qrstuvwxyzabcdef', ADDRESS],
    ['an address with a typo', KEY, 'sam.shpo@example.com']
  ])(
    '%s: the owner reads that Google refused it and that nothing was saved',
    async (_, key, who) => {
      const fake = await fakeGmailForThisTest()
      fake.addMailbox(ADDRESS, KEY)
      const error = await errorOf(connect(fake, key, who))
      expect(error).toMatch(/Google refused/)
      expect(error).toMatch(/Nothing was saved/)
    }
  )

  it('a key that only the sending server refuses does not connect the mailbox', async () => {
    const fake = await fakeGmailForThisTest()
    fake.addMailbox(ADDRESS, KEY)
    fake.signInAnswer(null, '535 5.7.8 Username and Password not accepted. x - gsmtp')
    expect(await errorOf(connect(fake, KEY, ADDRESS))).toMatch(/Google refused/)
  })

  it.each([
    ['the normal password', 'Hunter2!', ADDRESS],
    ['15 letters', KEY.slice(1), ADDRESS],
    ['digits among the letters', 'abcdefgh12345678', ADDRESS],
    ['half an address', KEY, 'sam.shop']
  ])('%s is refused on the spot, and Google is not asked', async (_, key, who) => {
    const fake = await fakeGmailForThisTest()
    const error = await errorOf(connect(fake, key, who))
    expect(error).not.toContain(key)
    expect(fake.signIns).toEqual([])
    expect(fake.connections()).toBe(0)
  })

  it.each([
    ['too many sign-ins', TOO_MANY_ON_IMAP, TOO_MANY_ON_SMTP],
    ['a web sign-in on the reading server', WEB_FIRST_ON_IMAP, null],
    ['a web sign-in on the sending server', null, WEB_FIRST_ON_SMTP]
  ])(
    'when Google asks for %s, says to try again and then to sign in with a browser',
    async (_, imap, smtp) => {
      const fake = await fakeGmailForThisTest()
      fake.addMailbox(ADDRESS, KEY)
      fake.signInAnswer(imap, smtp)
      const error = await errorOf(connect(fake, KEY, ADDRESS))
      expect(error).not.toMatch(/refused/)
      expect(error).toMatch(/Try again.*sign in to Gmail in your browser.*Nothing was saved/)
    }
  )

  it('no connection and a server that says nothing are not blamed on the key', async () => {
    const gone = await fakeGmailForThisTest()
    await gone.close()
    const unreachable = await errorOf(connect(gone, KEY, ADDRESS))
    expect(unreachable).toMatch(/could not reach Gmail/)

    const mute = await fakeGmailForThisTest()
    mute.saysNothing()
    const silent = await errorOf(whileTimeRunsOn(mute, () => connect(mute, KEY, ADDRESS)))
    expect(silent).toMatch(/could not reach Gmail/)

    for (const error of [unreachable, silent]) {
      expect(error).not.toMatch(/refused/)
      expect(error).toMatch(/Nothing was saved/)
    }
  })
})

describe('checking a connected mailbox', () => {
  it('is ok while the key works and expired as soon as Google refuses it', async () => {
    const { fake, health } = await gmailWith([])
    expect(await health()).toBe('ok')
    fake.addMailbox(ADDRESS, 'anewkeyfromgoogl')
    expect(await health()).toBe('expired')
  })

  it('is neither expired nor offline when Google says there are too many sign-ins', async () => {
    const { fake, health } = await gmailWith([])
    fake.signInAnswer(TOO_MANY_ON_IMAP)
    expect(await health()).toBe('unknown')
  })

  it('is offline without a connection, and when the server never says a word', async () => {
    const mute = await gmailWith([])
    mute.fake.saysNothing()
    expect(await whileTimeRunsOn(mute.fake, mute.health)).toBe('offline')
    vi.useRealTimers()
    const gone = await gmailWith([])
    await gone.fake.close()
    expect(await gone.health()).toBe('offline')
  })
})
