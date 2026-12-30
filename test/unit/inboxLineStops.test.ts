import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HOME,
  HOUR,
  MINUTE,
  SECOND,
  WORK,
  heldBack,
  koloftWithOneAccount,
  nextLook,
  pass,
  reopen,
  wordsOn,
  type OneAccount
} from './helpers/inboxLine'

const ABOUT_A_MINUTE = MINUTE + 15 * SECOND

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

type OnAgain = () => void

const waysToStop: Record<string, (all: OneAccount) => Promise<OnAgain>> = {
  'turns the whole service off': async ({ koloft }) => {
    koloft.turnTheService(false)
    return () => koloft.turnTheService(true)
  },
  'removes the account and connects the same one again': async ({ koloft, work }) => {
    await koloft.bridge.removeAccount(work)
    return () => koloft.connect(WORK)
  }
}

describe('the owner stops an account', () => {
  it.each(Object.entries(waysToStop))(
    '%s: its cards leave without a trace in Done; on again, what waits comes back without ringing and what was dismissed does not',
    async (_, stop) => {
      const all = await koloftWithOneAccount()
      const { mac, koloft, mail } = all
      mac.ai.says('waiting', { level: 'high' })
      for (const id of ['waiting', 'dismissed', 'finished']) mail.arrives(id)
      await nextLook()
      koloft.dismiss('dismissed')
      mail.changes('finished', { finishedBecause: 'It was answered' })
      await nextLook()
      expect(koloft.doneIds().sort()).toEqual(['dismissed', 'finished'])
      expect(mac.rang).toHaveLength(1)

      const onAgain = await stop(all)
      await nextLook()
      expect(koloft.waitingIds()).toEqual([])
      expect(koloft.doneIds().sort()).toEqual(['dismissed', 'finished'])

      onAgain()
      await nextLook()
      expect(koloft.waitingIds()).toEqual(['waiting'])
      expect(mac.rang).toHaveLength(1)

      mail.somebodyElseMoves('dismissed')
      await nextLook()
      expect(koloft.waitingIds().sort()).toEqual(['dismissed', 'waiting'])
    }
  )

  it('one of two: only the things no other account sees leave', async () => {
    const { mac, koloft, work, mail } = await koloftWithOneAccount()
    koloft.connect(HOME)
    mail.arrives('only-work')
    mail.arrives('both')
    mac.outside.box(HOME).arrives('both')
    await nextLook()
    await koloft.bridge.removeAccount(work)
    await pass(0)
    expect(koloft.waitingIds()).toEqual(['both'])
    expect(koloft.card('both').where).toMatchObject({ account: HOME })
    expect(koloft.done()).toEqual([])
  })

  it('a service turned off while Koloft was closed: its cards leave when Koloft opens, and it is not asked', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('waiting')
    mail.arrives('dismissed')
    await nextLook()
    koloft.dismiss('dismissed')
    koloft.quit()

    mac.serviceOn = false
    const looks = mac.outside.looks.length
    const again = await reopen(mac)
    expect(again.waitingIds()).toEqual([])
    expect(again.doneIds()).toEqual(['dismissed'])
    expect(mac.outside.looks).toHaveLength(looks)

    again.turnTheService(true)
    await pass(0)
    expect(again.waitingIds()).toEqual(['waiting'])
  })

  it('while the AI is still ranking: the cards that are there leave at once', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('waiting')
    await nextLook()
    mac.ai.thinksUntil = new Promise(() => {})
    mail.arrives('new')
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['waiting'])
    koloft.turnTheService(false)
    await pass(0)
    expect(koloft.waitingIds()).toEqual([])
    expect(koloft.done()).toEqual([])
  })

  const moments: Record<string, (all: OneAccount, wait: Promise<void>) => void> = {
    'the service is being asked': ({ mac }, wait) => {
      mac.outside.onLook = () => wait
    },
    'the AI is thinking': ({ mac }, wait) => {
      mac.ai.thinksUntil = wait
    }
  }

  it.each(
    Object.keys(waysToStop).flatMap((way) => Object.keys(moments).map((when) => [way, when]))
  )('%s while %s: no card comes in any more', async (way, when) => {
    const all = await koloftWithOneAccount()
    const running = heldBack()
    moments[when](all, running.wait)
    all.mail.arriveMany(3)
    await nextLook()

    await waysToStop[way](all)
    await running.letGo()
    await nextLook()
    expect(all.koloft.waitingIds()).toEqual([])
    expect(all.koloft.done()).toEqual([])
  })
})

describe('an account stops working by itself', () => {
  it('sign-in expired: the cards stay, it is not looked at, no line says it could not be checked, and right after signing in again it is', async () => {
    const { mac, koloft, work, mail } = await koloftWithOneAccount()
    mail.arrives('offer')
    await nextLook()

    mac.health.set(WORK, 'expired')
    mac.outside.breaks()
    mail.somebodyElseMoves('offer', { text: 'The price went down' })
    await nextLook()
    const looks = mac.outside.looks.length
    await pass(HOUR)
    expect(mac.outside.looks).toHaveLength(looks)
    expect(koloft.waitingIds()).toEqual(['offer'])
    expect(koloft.lines()).toEqual([])

    mac.health.set(WORK, 'ok')
    mac.outside.works()
    koloft.bridge.reconnectAccount(work)
    await pass(0)
    expect(wordsOn(koloft.card('offer'))).toContain('The price went down')
  })

  it('offline: the cards stay, no card reports it, and about a minute after the network is back they follow again', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('offer')
    await nextLook()

    mac.health.set(WORK, 'offline')
    mac.outside.breaks()
    mail.arrives('second')
    await pass(3 * HOUR)
    expect(koloft.waitingIds()).toEqual(['offer'])
    expect(koloft.inbox.all()).toHaveLength(1)

    mac.health.set(WORK, 'ok')
    mac.outside.works()
    await pass(ABOUT_A_MINUTE)
    expect(koloft.waitingIds().sort()).toEqual(['offer', 'second'])
  })

  it.each<[string, () => null]>([
    ['is not there', () => null],
    [
      'fails to open',
      () => {
        throw new Error('the Keychain is locked')
      }
    ]
  ])(
    'the saved sign-in %s: the service is not asked, the cards stay, and it goes on once it can be read',
    async (_, cannotRead) => {
      const { mac, koloft, mail } = await koloftWithOneAccount()
      mail.arrives('offer')
      await nextLook()
      const looks = mac.outside.looks.length

      mac.readsASignIn = cannotRead
      mail.arrives('second')
      await pass(HOUR)
      expect(mac.outside.looks).toHaveLength(looks)
      expect(koloft.waitingIds()).toEqual(['offer'])

      mac.readsASignIn = undefined
      await nextLook()
      expect(koloft.waitingIds().sort()).toEqual(['offer', 'second'])
    }
  )

  it('a look that never answers is dropped after a minute and tried again', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('offer')
    mac.outside.onLook = () => new Promise(() => {})
    await nextLook()
    await pass(MINUTE)
    mac.outside.works()
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['offer'])
  })

  it('a look of a service that named its own longer limit may take that long, and is dropped only after it', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount({
      before: (mac) => (mac.aLookMayTakeMs = 4 * MINUTE)
    })
    const looksFor = (ms: number): void => {
      mac.outside.onLook = () => new Promise((done) => setTimeout(done, ms))
    }
    mail.arrives('slow')
    looksFor(3 * MINUTE)
    await nextLook()
    await pass(3 * MINUTE)
    expect(koloft.waitingIds()).toEqual(['slow'])

    mail.arrives('too-slow')
    looksFor(5 * MINUTE)
    await nextLook()
    await pass(5 * MINUTE)
    expect(koloft.waitingIds()).toEqual(['slow'])
  })
})
