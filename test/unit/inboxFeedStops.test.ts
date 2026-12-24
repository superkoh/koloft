import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DAY,
  HOUR,
  MINUTE,
  SECOND,
  UNTIL_THE_FIRST_LOOK,
  WORK,
  heldBack,
  keep,
  koloftWithOneAccount,
  nextLook,
  pass,
  refuse,
  titlesOf,
  wordsOn,
  type Koloft,
  type OneAccount
} from './helpers/inboxFeeds'

const ABOUT_A_MINUTE = MINUTE + 15 * SECOND

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

type OnAgain = () => Promise<void>

const waysToStop: Record<string, (all: OneAccount) => Promise<OnAgain>> = {
  'the owner keeps the account out': async ({ koloft, work }) => {
    koloft.keepOut(work)
    return async () => koloft.letIn(work, koloft.accounts.inboxSetting(work).wish)
  },
  'the owner turns the whole service off': async ({ koloft }) => {
    koloft.turnTheService(false)
    return async () => koloft.turnTheService(true)
  },
  'the owner removes the account and connects the same one again': async ({ koloft, work }) => {
    const { wish } = koloft.accounts.inboxSetting(work)
    await koloft.bridge.removeAccount(work)
    return async () => koloft.letIn(koloft.connect(WORK), wish)
  }
}

describe('T9: the owner stops an account', () => {
  it.each(Object.entries(waysToStop))(
    '%s: waiting cards go without a trace in Done, and what was neither handled nor refused comes back',
    async (_, stop) => {
      const all = await koloftWithOneAccount({ wish: 'No ads' })
      const { mac, koloft, mail } = all
      mac.ai.answer = (id) => (id === 'ad' ? refuse('No ads') : keep())
      for (const id of ['waiting', 'dismissed', 'finished', 'ad']) mail.arrives(id)
      await nextLook()
      koloft.dismiss('dismissed')
      mail.isFinished('finished', 'It was answered')
      await nextLook()
      const inDone = koloft.done().map((c) => c.title)
      expect(inDone.sort()).toEqual(titlesOf(['dismissed', 'finished']))

      const onAgain = await stop(all)
      await nextLook()
      expect(koloft.needsYou()).toEqual([])
      expect(
        koloft
          .done()
          .map((c) => c.title)
          .sort()
      ).toEqual(inDone)

      await onAgain()
      await pass(0)
      await nextLook()
      expect(koloft.openTitles()).toEqual(titlesOf(['waiting']))

      mail.othersMove('dismissed')
      await nextLook()
      expect(koloft.openTitles().sort()).toEqual(titlesOf(['dismissed', 'waiting']))
    }
  )

  it('what was left out the first time gets its turn when the account is let in again', async () => {
    const { koloft, work, mail } = await koloftWithOneAccount({ on: false })
    const ids = mail.arriveMany(25)
    koloft.letIn(work)
    await pass(0)
    for (const id of ids.slice(0, 20)) koloft.dismiss(id)
    koloft.keepOut(work)
    expect(koloft.needsYou()).toEqual([])
    koloft.letIn(work)
    await pass(0)
    expect(koloft.openTitles().sort()).toEqual(titlesOf(ids.slice(20)).sort())
  })

  it('let in again with other words: what the old words kept out is judged again, what was handled is not', async () => {
    const { mac, koloft, work, mail } = await koloftWithOneAccount({ wish: 'No ads' })
    mac.ai.answer = (id) => (id === 'ad' ? refuse('No ads') : keep())
    for (const id of ['ad', 'dismissed', 'waiting']) mail.arrives(id)
    await nextLook()
    koloft.dismiss('dismissed')
    koloft.keepOut(work)
    const askedBefore = mac.ai.asked.length

    mac.ai.answer = (id) => (id === 'waiting' ? refuse('Only ads') : keep('Only ads'))
    koloft.letIn(work, 'Only ads')
    await pass(0)
    expect(koloft.openTitles()).toEqual(titlesOf(['ad']))
    expect(mac.ai.askedAbout().slice(askedBefore).sort()).toEqual(['ad', 'waiting'])
  })

  it('stopping one account leaves the cards of the other alone', async () => {
    const { mac, koloft, work, mail } = await koloftWithOneAccount()
    koloft.letIn(koloft.connect('home@acme.test'))
    mail.arrives('from-work')
    mac.outside.box('home@acme.test').arrives('from-home')
    await nextLook()
    koloft.keepOut(work)
    expect(koloft.openTitles()).toEqual(titlesOf(['from-home']))
  })

  it('a service turned off while Koloft was closed: its waiting cards go when Koloft opens', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('waiting')
    mail.arrives('dismissed')
    await nextLook()
    koloft.dismiss('dismissed')
    koloft.quit()

    mac.serviceOn = false
    const again = mac.openKoloft()
    const looks = mac.outside.looks.length
    await pass(UNTIL_THE_FIRST_LOOK)
    expect(again.needsYou()).toEqual([])
    expect(again.done().map((c) => c.title)).toEqual(titlesOf(['dismissed']))
    expect(mac.outside.looks).toHaveLength(looks)

    again.turnTheService(true)
    await pass(0)
    expect(again.openTitles()).toEqual(titlesOf(['waiting']))
  })

  it('words saved while Koloft quits, after it stopped looking, count from the next launch: until then no look, no AI and no lock', async () => {
    const { mac, koloft, work, mail } = await koloftWithOneAccount()
    const looks = mac.outside.looks.length
    koloft.quit()
    mail.arrives('ad')
    await nextLook()
    koloft.bridge.setInbox(work, { wish: 'No ads' })
    await nextLook()
    expect(mac.lockHeldBy).toBeNull()
    expect(mac.outside.looks).toHaveLength(looks)
    expect(mac.ai.asked).toEqual([])

    mac.ai.answer = () => refuse('No ads')
    const again = mac.openKoloft()
    await pass(UNTIL_THE_FIRST_LOOK)
    expect(mac.ai.askedAbout()).toEqual(['ad'])
    expect(again.needsYou()).toEqual([])
  })
})

describe('T10: the account or the network stops working by itself', () => {
  it('sign-in expired: the cards stay as they are, and it is looked at again right after reconnecting', async () => {
    const { mac, koloft, work, mail } = await koloftWithOneAccount()
    mail.arrives('offer')
    await nextLook()

    mac.health.set(WORK, 'expired')
    mac.outside.breaks()
    mail.othersMove('offer', { text: 'The price went down' })
    await nextLook()
    const looks = mac.outside.looks.length
    await pass(HOUR)
    expect(mac.outside.looks).toHaveLength(looks)
    expect(wordsOn(koloft.card('offer'))).toContain('The news is offer;')
    expect(koloft.inbox.all().filter((c) => c.source === 'connectors')).toMatchObject([
      { level: 'high', state: 'needs-you' }
    ])

    mac.health.set(WORK, 'ok')
    mac.outside.works()
    koloft.bridge.reconnectAccount(work)
    await pass(0)
    expect(wordsOn(koloft.card('offer'))).toContain('The price went down')
  })

  it('a check that finds an expired sign-in working again also brings a look at once', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mac.health.set(WORK, 'expired')
    mac.outside.breaks()
    await nextLook()
    mac.health.set(WORK, 'ok')
    mac.outside.works()
    mail.arrives('offer')
    const looks = mac.outside.looks.length

    const nextCheckIsDue = 6 * HOUR
    await pass(nextCheckIsDue)
    expect(mac.outside.looks.length).toBeGreaterThan(looks)
    expect(koloft.openTitles()).toEqual(titlesOf(['offer']))
  })

  it('offline: cards stay, nothing is reported, and within one interval after the network is back they follow again', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('offer')
    await nextLook()

    mac.health.set(WORK, 'offline')
    mac.outside.breaks()
    mail.othersMove('offer', { text: 'The price went down' })
    mail.arrives('second')
    await pass(3 * HOUR)
    expect(koloft.openTitles()).toEqual(titlesOf(['offer']))
    expect(koloft.done()).toEqual([])
    expect(koloft.inbox.all()).toHaveLength(1)

    mac.health.set(WORK, 'ok')
    mac.outside.works()
    await nextLook()
    expect(wordsOn(koloft.card('offer'))).toContain('The price went down')
    expect(koloft.openAbout('second')).toHaveLength(1)
  })

  it.each<[string, (koloft: Koloft) => Promise<void>]>([
    [
      'the Mac wakes',
      async (koloft) => {
        await pass(10 * MINUTE)
        koloft.macWakes()
      }
    ],
    ['the look comes due', () => pass(HOUR)]
  ])(
    '%s without a network: about a minute after it is back the account is looked at, also at a pace of 60 minutes',
    async (_, looksOffline) => {
      const { mac, koloft, mail } = await koloftWithOneAccount()
      koloft.lookEvery(60)
      mac.health.set(WORK, 'offline')
      mac.outside.breaks()
      await looksOffline(koloft)
      mail.arrives('offer')
      await pass(20 * MINUTE)
      expect(koloft.needsYou()).toEqual([])

      mac.health.set(WORK, 'ok')
      mac.outside.works()
      await pass(ABOUT_A_MINUTE)
      expect(koloft.openTitles()).toEqual(titlesOf(['offer']))
    }
  )

  it.each<[string, () => null]>([
    ['is not there', () => null],
    [
      'fails to open',
      () => {
        throw new Error('the Keychain is locked')
      }
    ]
  ])(
    'the saved sign-in %s: the service is not asked, and nothing that happened meanwhile is lost',
    async (_, cannotRead) => {
      const { mac, koloft, mail } = await koloftWithOneAccount()
      mail.arrives('offer')
      await nextLook()
      const looks = mac.outside.looks.length

      mac.readsASignIn = cannotRead
      mail.othersMove('offer', { text: 'The price went down' })
      mail.arrives('second')
      await pass(2 * HOUR)
      expect(mac.outside.looks).toHaveLength(looks)
      expect(koloft.openTitles()).toEqual(titlesOf(['offer']))

      mac.readsASignIn = undefined
      await nextLook()
      expect(wordsOn(koloft.card('offer'))).toContain('The price went down')
      expect(koloft.openAbout('second')).toHaveLength(1)
    }
  )

  it('the service itself fails: nothing is lost and nothing is reported', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('offer')
    await nextLook()
    mac.outside.breaks()
    mail.arrives('second')
    await pass(HOUR)
    expect(koloft.inbox.all()).toHaveLength(1)

    mac.outside.works()
    await nextLook()
    expect(koloft.openTitles()).toEqual(titlesOf(['offer', 'second']))
  })

  it('a look that never answers is dropped after 60 seconds and tried again', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('offer')
    mac.outside.onLook = () => new Promise(() => {})
    await nextLook()
    await pass(MINUTE)
    mac.outside.works()
    await nextLook()
    expect(koloft.openTitles()).toEqual(titlesOf(['offer']))
  })
})

describe('T11: the owner changes the settings while a look is running', () => {
  const changes: Record<string, (all: OneAccount) => unknown> = {
    'keeps the account out': ({ koloft, work }) => koloft.keepOut(work),
    'turns the service off': ({ koloft }) => koloft.turnTheService(false),
    'removes the account': ({ koloft, work }) => koloft.bridge.removeAccount(work)
  }
  const moments: Record<string, (all: OneAccount, wait: () => Promise<void>) => void> = {
    'the service is being asked': ({ mac }, wait) => {
      mac.outside.onLook = wait
    },
    'one thing is being read': ({ mac }, wait) => {
      mac.outside.onDescribe = wait
    },
    'the AI is thinking': ({ mac }, wait) => {
      mac.ai.answer = async () => {
        await wait()
        return keep()
      }
    }
  }

  it.each(
    Object.keys(changes).flatMap((change) => Object.keys(moments).map((when) => [change, when]))
  )('%s while %s: no card comes in any more', async (change, when) => {
    const all = await koloftWithOneAccount({ wish: 'No ads' })
    const running = heldBack()
    moments[when](all, () => running.wait)
    all.mail.arriveMany(3)
    await nextLook()

    await changes[change](all)
    await running.letGo()
    await nextLook()
    expect(all.koloft.needsYou()).toEqual([])
    expect(all.koloft.done()).toEqual([])
  })

  it('writes other words while the AI is thinking: that answer is thrown away and the new words decide', async () => {
    const { mac, koloft, work, mail } = await koloftWithOneAccount({ wish: 'No ads' })
    const thinking = heldBack()
    mac.ai.answer = async () => {
      await thinking.wait
      return keep('No ads', 'high')
    }
    mail.arrives('question')
    await nextLook()

    koloft.bridge.setInbox(work, { wish: 'Only bills' })
    mac.ai.answer = () => refuse('Only bills')
    await thinking.letGo()
    await nextLook()
    expect(koloft.needsYou()).toEqual([])
    expect(mac.highNotices).toEqual([])
    expect(mac.ai.asked.map((job) => job.system.includes('Only bills'))).toEqual([false, true])
  })

  it('keeps the account out and lets it in again before the look ends: every thing has one card', async () => {
    const { mac, koloft, work, mail } = await koloftWithOneAccount()
    const running = heldBack()
    mac.outside.onDescribe = () => running.wait
    mail.arriveMany(3)
    await nextLook()
    koloft.keepOut(work)
    koloft.letIn(work)
    mac.outside.works()
    await running.letGo()
    await nextLook()
    expect(koloft.openTitles().sort()).toEqual(titlesOf(['mail-1', 'mail-2', 'mail-3']))
  })
})

it('an account that was off for long starts from the last 7 days again', async () => {
  const { koloft, work, mail } = await koloftWithOneAccount()
  mail.arrives('waiting')
  await nextLook()
  koloft.keepOut(work)
  await pass(8 * DAY)
  mail.arrives('fresh', { ago: 6 * DAY })
  koloft.letIn(work)
  await pass(0)
  expect(koloft.openTitles()).toEqual(titlesOf(['fresh']))
})
