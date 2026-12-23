import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FeedSlowDown } from '@core/connector'
import {
  DAY,
  HOUR,
  MINUTE,
  UNTIL_THE_FIRST_LOOK,
  keep,
  koloftWithOneAccount,
  nextLook,
  pass,
  refuse,
  titlesOf,
  type Koloft,
  type OneAccount
} from './helpers/inboxFeeds'

const FROM_A_WEEK = 30

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

const beforeTheFirstLook = async (wish?: string): Promise<OneAccount & { ids: string[] }> => {
  const all = await koloftWithOneAccount({ on: false })
  const ids = all.mail.arriveMany(FROM_A_WEEK)
  all.koloft.bridge.setInbox(all.work, { on: false, wish })
  return { ...all, ids }
}

const letInAndLook = async ({ koloft, work }: OneAccount): Promise<void> => {
  koloft.bridge.setInbox(work, { on: true })
  await pass(0)
}

const thingsIn = (koloft: Koloft): string[] =>
  koloft.openTitles().filter((t) => t.startsWith('Title of '))

const reopen = async ({ mac, koloft }: OneAccount): Promise<Koloft> => {
  koloft.quit()
  const again = mac.openKoloft()
  await pass(UNTIL_THE_FIRST_LOOK)
  return again
}

describe('T8: the first look at an account with 30 things from the last week', () => {
  it('brings the newest 20 and one Low card that says 10 older were left out', async () => {
    const all = await beforeTheFirstLook()
    await letInAndLook(all)
    await nextLook()

    expect(thingsIn(all.koloft).sort()).toEqual(titlesOf(all.ids.slice(0, 20)).sort())
    expect(all.koloft.leftOut()).toMatchObject([
      { level: 'low', title: expect.stringMatching(/\b10\b/) }
    ])
    expect(all.koloft.needsYou()).toHaveLength(21)
  })

  it('leaves alone what last moved more than 7 days ago', async () => {
    const all = await koloftWithOneAccount({ on: false })
    all.mail.arrives('six-days', { ago: 6 * DAY })
    all.mail.arrives('eight-days', { ago: 8 * DAY })
    await letInAndLook(all)
    await nextLook()
    expect(all.koloft.openTitles()).toEqual(titlesOf(['six-days']))
  })

  it('asks the AI only until 20 are in', async () => {
    const all = await beforeTheFirstLook('No ads')
    await letInAndLook(all)
    expect(all.mac.ai.askedAbout()).toEqual(all.ids.slice(0, 20))
    expect(all.koloft.leftOut()).toMatchObject([{ title: expect.stringMatching(/\b10\b/) }])
  })

  it('news the AI refuses takes none of the 20 places', async () => {
    const all = await beforeTheFirstLook('No ads')
    const ads = all.ids.slice(0, 8)
    all.mac.ai.answer = (id) => (ads.includes(id) ? refuse('No ads') : keep())
    await letInAndLook(all)
    expect(thingsIn(all.koloft).sort()).toEqual(titlesOf(all.ids.slice(8, 28)).sort())
    expect(all.koloft.leftOut()).toMatchObject([{ title: expect.stringMatching(/\b2\b/) }])
  })

  it('stops asking the AI at 60, and what it was never asked about counts as left out', async () => {
    const all = await koloftWithOneAccount({ on: false })
    all.koloft.bridge.setInbox(all.work, { wish: 'No ads' })
    all.mail.arriveMany(100)
    all.mac.ai.answer = () => refuse('No ads')
    await letInAndLook(all)
    await nextLook()
    expect(all.mac.ai.asked).toHaveLength(60)
    expect(all.koloft.needsYou()).toMatchObject([{ title: expect.stringMatching(/\b40\b/) }])
  })

  it('goes on counting after Koloft quit in the middle: still 20 cards and 10 left out', async () => {
    const all = await beforeTheFirstLook()
    all.mac.outside.onDescribe = (id) => {
      if (id === 'mail-9') all.koloft.quit()
    }
    await letInAndLook(all)
    expect(thingsIn(all.koloft)).toHaveLength(8)
    all.mac.outside.works()

    const again = await reopen(all)
    expect(thingsIn(again).sort()).toEqual(titlesOf(all.ids.slice(0, 20)).sort())
    expect(again.leftOut()).toMatchObject([{ title: expect.stringMatching(/\b10\b/) }])
  })

  it('goes on counting after the service asked for a pause in the middle', async () => {
    const all = await beforeTheFirstLook()
    all.mac.outside.onDescribe = (id) => {
      if (id === 'mail-9') throw new FeedSlowDown(10 * MINUTE)
    }
    await letInAndLook(all)
    expect(thingsIn(all.koloft)).toHaveLength(8)
    all.mac.outside.works()
    await pass(11 * MINUTE)
    expect(thingsIn(all.koloft).sort()).toEqual(titlesOf(all.ids.slice(0, 20)).sort())
    expect(all.koloft.leftOut()).toMatchObject([{ title: expect.stringMatching(/\b10\b/) }])
  })

  it('a thing that was left out comes in when somebody else moves it, not when the owner does', async () => {
    const all = await beforeTheFirstLook()
    await letInAndLook(all)
    all.mail.theOwnerMoves('mail-29')
    all.mail.othersMove('mail-30')
    await nextLook()
    expect(all.koloft.openAbout('mail-30')).toHaveLength(1)
    expect(all.koloft.openAbout('mail-29')).toEqual([])
    expect(thingsIn(all.koloft)).toHaveLength(21)
  })

  it('new things that arrive before it is done come in on top of the 20', async () => {
    const all = await beforeTheFirstLook()
    all.mac.outside.onDescribe = (id) => {
      if (id === 'mail-9') all.koloft.quit()
    }
    await letInAndLook(all)
    all.mac.outside.works()
    await pass(HOUR)
    for (const id of ['new-1', 'new-2', 'new-3']) all.mail.arrives(id)

    const again = await reopen(all)
    await nextLook()
    expect(thingsIn(again)).toHaveLength(23)
    for (const id of ['new-1', 'new-2', 'new-3']) expect(again.openAbout(id)).toHaveLength(1)
    expect(again.leftOut()).toMatchObject([{ title: expect.stringMatching(/\b10\b/) }])
  })
})

describe('after more than a day without a look', () => {
  const awayFor = async (all: OneAccount, ms: number): Promise<Koloft> => {
    all.koloft.quit()
    await pass(ms)
    all.mail.arriveMany(25, 'while-away')
    const again = all.mac.openKoloft()
    await pass(UNTIL_THE_FIRST_LOOK)
    return again
  }

  it('at most 20 come in again and the rest is counted; after less than a day all come in', async () => {
    const longAway = await awayFor(await koloftWithOneAccount(), DAY + HOUR)
    expect(thingsIn(longAway)).toHaveLength(20)
    expect(longAway.leftOut()).toMatchObject([{ title: expect.stringMatching(/\b5\b/) }])
    longAway.quit()

    const shortAway = await awayFor(await koloftWithOneAccount(), DAY - HOUR)
    expect(thingsIn(shortAway)).toHaveLength(25)
    expect(shortAway.leftOut()).toEqual([])
  })

  it('T17: the card that counts what was left out comes back after the owner dismissed the last one', async () => {
    const all = await beforeTheFirstLook()
    await letInAndLook(all)
    all.koloft.inbox.dismiss(all.koloft.leftOut()[0].id)
    await nextLook()
    expect(all.koloft.leftOut()).toEqual([])

    const again = await awayFor(all, DAY + HOUR)
    expect(again.leftOut()).toMatchObject([{ title: expect.stringMatching(/\b5\b/) }])
  })

  it('the card that counts what was left out still waits: it now says the total of both, and no second one comes', async () => {
    const all = await beforeTheFirstLook()
    await letInAndLook(all)

    const again = await awayFor(all, DAY + HOUR)
    expect(again.leftOut()).toMatchObject([{ title: expect.stringMatching(/\b15\b/) }])
    await nextLook()
    expect(again.leftOut()).toMatchObject([{ title: expect.stringMatching(/\b15\b/) }])
  })

  it('that total counts each thing once when the later catch-up takes several looks', async () => {
    const all = await beforeTheFirstLook()
    await letInAndLook(all)
    let broken = true
    all.mac.outside.onDescribe = (id) => {
      if (broken && id === 'while-away-3') throw new Error('it cannot be read yet')
    }

    const again = await awayFor(all, DAY + HOUR)
    expect(again.leftOut()).toMatchObject([{ title: expect.stringMatching(/\b14\b/) }])
    broken = false
    await nextLook()
    await nextLook()
    expect(again.leftOut()).toMatchObject([{ title: expect.stringMatching(/\b15\b/) }])
  })
})

it('an ordinary look has no limit of 20 cards or 60 questions', async () => {
  const { mac, koloft, mail } = await koloftWithOneAccount({ wish: 'No ads' })
  await pass(10 * MINUTE)
  for (let i = 1; i <= 70; i++) mail.arrives(`mail-${i}`)
  await nextLook()
  expect(koloft.needsYou()).toHaveLength(70)
  expect(mac.ai.asked).toHaveLength(70)
})
