process.env.TZ = 'UTC'

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FeedSlowDown } from '@core/inboxLine'
import {
  A_SETTING_OF_THE_SERVICE,
  DAY,
  HOME,
  MINUTE,
  SECOND,
  WORK,
  heldBack,
  koloftWithOneAccount,
  macSleepsFor,
  nextLook,
  pass,
  type Mac
} from './helpers/inboxLine'

const ONE_TICK = 15 * SECOND
const UNTIL_IT_IS_SAID = 10 * MINUTE + ONE_TICK
const A_LONG_PAUSE = 30 * MINUTE

const neverAnswers = (): Promise<void> => new Promise(() => {})

const notCheckedSince = (since: string, who = ''): { above: string } => ({
  above: `Could not check Mail${who && ` for ${who}`} since ${since}, so new things may be missing`
})

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('a service that cannot be checked', () => {
  it.each<[string, string, (mac: Mac) => void]>([
    [
      'there is no internet',
      '09:05',
      (mac) => {
        mac.health.set(WORK, 'offline')
        mac.outside.breaks()
      }
    ],
    ['it answers with an error', '09:05', (mac) => mac.outside.breaks()],
    ['it never answers', '09:06', (mac) => (mac.outside.onLook = neverAnswers)],
    ['it asks Koloft to slow down', '09:05', (mac) => mac.outside.slowsDown(A_LONG_PAUSE)]
  ])(
    '%s: after 10 minutes one line says since when, without a card or a sound, and it goes away after a look that works',
    async (_, since, goesWrong) => {
      const { mac, koloft } = await koloftWithOneAccount()
      goesWrong(mac)
      await pass(14 * MINUTE)
      expect(koloft.lines()).toEqual([])
      await pass(2 * MINUTE + ONE_TICK)
      expect(koloft.lines()).toEqual([notCheckedSince(since)])
      expect(koloft.inbox.all()).toEqual([])
      expect(mac.rang).toEqual([])

      mac.health.set(WORK, 'ok')
      mac.outside.works()
      await pass(A_LONG_PAUSE)
      expect(koloft.lines()).toEqual([])
    }
  )

  describe('it asks Koloft to slow down while more is read about a thing of a look that worked', () => {
    const pausedRightAfterALook = (
      looksEveryMin: number
    ): ReturnType<typeof koloftWithOneAccount> =>
      koloftWithOneAccount({
        before: (mac, mail) => {
          mac.looksEveryMin = looksEveryMin
          mac.outside.onReadMore = () => {
            throw new FeedSlowDown(A_LONG_PAUSE)
          }
          mac.ai.onAsk = async ({ things, readMore }) => {
            await readMore([...things.keys()][0]).catch(() => {})
          }
          mail.arrives('see-below')
        }
      })

    it('the 10 minutes start when the next look was due and could not be done, and the line goes away after a look that works', async () => {
      const { mac, koloft } = await pausedRightAfterALook(5)
      await pass(14 * MINUTE)
      expect(koloft.lines()).toEqual([])
      await pass(MINUTE + ONE_TICK)
      expect(koloft.lines()).toEqual([notCheckedSince('09:05')])
      expect(mac.outside.looks).toHaveLength(1)

      await pass(A_LONG_PAUSE - 15 * MINUTE)
      expect(mac.outside.looks).toHaveLength(2)
      expect(koloft.lines()).toEqual([])
    })

    it('there is no line when the pause is over before the next look is due', async () => {
      const { mac, koloft } = await pausedRightAfterALook(60)
      await pass(A_LONG_PAUSE - MINUTE)
      expect(koloft.lines()).toEqual([])
      await pass(A_LONG_PAUSE)
      expect(koloft.lines()).toEqual([])
      expect(mac.outside.looks).toHaveLength(1)
    })
  })

  describe('it hands over its things, and only asking what became of a missing one goes wrong', () => {
    it('there is no line, however rare the looks are and however long it lasts, as new things do come in', async () => {
      const { mac, koloft, mail } = await koloftWithOneAccount({
        before: (mac, mail) => {
          mac.looksEveryMin = 60
          mail.arrives('missing')
        }
      })
      mail.changes('missing', { missing: true })
      mac.outside.onGoneBecause = () => {
        throw new Error('the service cannot be reached')
      }
      for (const id of ['first', 'second', 'third']) {
        mail.arrives(id)
        await pass(59 * MINUTE)
        expect(koloft.lines()).toEqual([])
        await pass(MINUTE + ONE_TICK)
        expect(koloft.waitingIds()).toContain(id)
        expect(koloft.lines()).toEqual([])
      }
    })

    it('there is a line once it asks Koloft to slow down and the next look was held back for 10 minutes', async () => {
      const { mac, koloft, mail } = await koloftWithOneAccount({
        before: (_, mail) => mail.arrives('missing')
      })
      mail.changes('missing', { missing: true })
      mac.outside.onGoneBecause = () => {
        throw new FeedSlowDown(A_LONG_PAUSE)
      }
      await pass(19 * MINUTE)
      expect(koloft.lines()).toEqual([])
      await pass(MINUTE + ONE_TICK)
      expect(koloft.lines()).toEqual([notCheckedSince('09:10')])

      mac.outside.works()
      await pass(A_LONG_PAUSE - 15 * MINUTE)
      expect(koloft.lines()).toEqual([])
    })
  })

  it('with several accounts the line names the one that fails; when all fail it names none and has the earliest time', async () => {
    const { mac, koloft } = await koloftWithOneAccount()
    koloft.connect(HOME)
    const failing = new Set([WORK])
    mac.outside.onLook = (who) => {
      if (failing.has(who)) throw new Error('the service cannot be reached')
    }
    await pass(5 * MINUTE + UNTIL_IT_IS_SAID)
    expect(koloft.lines()).toEqual([notCheckedSince('09:05', WORK)])

    failing.add(HOME)
    await nextLook()
    expect(koloft.lines()).toEqual([notCheckedSince('09:05', WORK)])
    await pass(UNTIL_IT_IS_SAID)
    expect(koloft.lines()).toEqual([notCheckedSince('09:05')])

    failing.delete(WORK)
    await nextLook()
    expect(koloft.lines()).toEqual([notCheckedSince('09:20', HOME)])
  })

  it('the line goes away at once when the account is turned off, and the 10 minutes start over when it is on again', async () => {
    const { mac, koloft } = await koloftWithOneAccount()
    mac.outside.breaks()
    await pass(5 * MINUTE + UNTIL_IT_IS_SAID)
    expect(koloft.lines()).toHaveLength(1)

    koloft.turnTheService(false)
    await pass(0)
    expect(koloft.lines()).toEqual([])

    koloft.turnTheService(true)
    await pass(9 * MINUTE)
    expect(koloft.lines()).toEqual([])
    await pass(MINUTE + ONE_TICK)
    expect(koloft.lines()).toEqual([notCheckedSince('09:15')])
  })

  it('while the AI is still ranking the line comes and goes too, above the one that counts what is not ranked yet', async () => {
    const { mac, koloft } = await koloftWithOneAccount({
      before: (mac, mail) => {
        mac.ai.thinksUntil = neverAnswers()
        mail.arriveMany(3)
      }
    })
    const notRanked = { above: '3 new things not ranked yet' }
    mac.outside.breaks()
    await pass(5 * MINUTE + UNTIL_IT_IS_SAID)
    expect(koloft.lines()).toEqual([notCheckedSince('09:05'), notRanked])

    mac.outside.works()
    await nextLook()
    expect(koloft.lines()).toEqual([notRanked])
  })

  it('a look Koloft stopped itself neither starts the 10 minutes nor ends them', async () => {
    const { mac, koloft } = await koloftWithOneAccount()
    const theNextLookIsStoppedAndThen = async (
      theOneAfterIt: () => Promise<void> | void
    ): Promise<void> => {
      const running = heldBack()
      const lookingBefore = mac.outside.lookingNow
      mac.outside.onLook = () => running.wait
      await pass(5 * MINUTE)
      expect(mac.outside.lookingNow).toBe(lookingBefore + 1)
      mac.outside.onLook = theOneAfterIt
      koloft.savesSettings(A_SETTING_OF_THE_SERVICE)
      await running.letGo()
    }

    await theNextLookIsStoppedAndThen(neverAnswers)
    await pass(MINUTE)
    await theNextLookIsStoppedAndThen(() => {
      throw new Error('the service cannot be reached')
    })
    await pass(5 * MINUTE + ONE_TICK)
    expect(koloft.lines()).toEqual([notCheckedSince('09:06')])
  })

  it('the line also says the day once the first failure was not today', async () => {
    const { mac, koloft } = await koloftWithOneAccount()
    mac.outside.breaks()
    await nextLook()
    await macSleepsFor(DAY, koloft)
    expect(koloft.lines()).toEqual([notCheckedSince('yesterday 09:05')])
    await macSleepsFor(2 * DAY, koloft)
    expect(koloft.lines()).toEqual([notCheckedSince('Tue 09:05')])
  })
})
