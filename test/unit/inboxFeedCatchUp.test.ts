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
  const awayFor = async (all: OneAccount, ms: number, news = 25): Promise<Koloft> => {
    all.koloft.quit()
    await pass(ms)
    all.mail.arriveMany(news, 'while-away')
    const again = all.mac.openKoloft()
    await pass(UNTIL_THE_FIRST_LOOK)
    return again
  }
  const dismissLeftOut = (koloft: Koloft | null): void => {
    for (const { id } of koloft?.leftOut() ?? []) koloft?.inbox.dismiss(id)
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

  it.each([
    ['leaves 5 more out: a card tells about those 5', 25, [expect.stringMatching(/\b5\b/)]],
    ['leaves nothing more out: no such card comes back', 15, []]
  ])(
    'the owner dismisses the last such card while the catch-up runs, and it %s',
    async (_, news, titles) => {
      const all = await beforeTheFirstLook()
      await letInAndLook(all)
      all.mac.outside.onDescribe = (id) => {
        if (id === 'while-away-10') dismissLeftOut(all.mac.lockHeldBy)
      }
      const again = await awayFor(all, DAY + HOUR, news)
      await nextLook()
      expect(again.done().filter((c) => /left out/.test(c.title))).toHaveLength(1)
      expect(again.leftOut().map((c) => c.title)).toEqual(titles)
    }
  )

  const cannotBeReadYet = (all: OneAccount, broken: string): void => {
    all.mac.outside.onDescribe = (id) => {
      if (id === broken) throw new Error('it cannot be read yet')
    }
  }

  it('the owner dismisses it between two looks of one catch-up: the next one tells about the one thing left out since', async () => {
    const all = await beforeTheFirstLook()
    await letInAndLook(all)
    cannotBeReadYet(all, 'while-away-3')
    const again = await awayFor(all, DAY + HOUR)
    dismissLeftOut(again)

    await nextLook()
    expect(again.openAbout('while-away-3')).toEqual([])
    expect(again.leftOut()).toMatchObject([{ title: expect.stringMatching(/^1\b/) }])
  })

  it('the owner dismisses it between two looks of one catch-up that leaves nothing more out: it does not come back', async () => {
    const all = await beforeTheFirstLook()
    await letInAndLook(all)
    all.mail.othersMove('mail-1')
    cannotBeReadYet(all, 'mail-1')
    const again = await awayFor(all, DAY + HOUR)
    expect(again.leftOut()).toHaveLength(1)
    dismissLeftOut(again)

    const triesBefore = all.mac.outside.described.filter((id) => id === 'mail-1').length
    await nextLook()
    all.mac.outside.works()
    await nextLook()
    expect(all.mac.outside.described.filter((id) => id === 'mail-1').length).toBe(triesBefore + 2)
    expect(again.leftOut()).toEqual([])
  })
})

describe('a thing left out by one catch-up gets news and is left out again by a later one', () => {
  const COUNTED_BEFORE = 'mail-25'

  const leftOutAgain = async (
    all: OneAccount,
    whileItRuns: (koloft: Koloft) => void = () => {}
  ): Promise<Koloft> => {
    all.koloft.quit()
    await pass(DAY)
    all.mail.othersMove(COUNTED_BEFORE)
    await pass(HOUR)
    all.mail.arriveMany(25, 'while-away')
    const again = all.mac.openKoloft()
    all.mac.outside.onDescribe = (id) => {
      if (id === 'while-away-10') whileItRuns(again)
    }
    await pass(UNTIL_THE_FIRST_LOOK)
    await nextLook()
    expect(again.openAbout(COUNTED_BEFORE)).toEqual([])
    return again
  }
  const dismissLeftOut = (koloft: Koloft): void => koloft.inbox.dismiss(koloft.leftOut()[0].id)

  it('while the card still waits: only the 5 things not counted before are added to its 10', async () => {
    const all = await beforeTheFirstLook()
    await letInAndLook(all)
    const again = await leftOutAgain(all)
    expect(again.leftOut()).toMatchObject([{ title: expect.stringMatching(/\b15\b/) }])
  })

  it('also when it had come in and was dismissed in between', async () => {
    const all = await beforeTheFirstLook()
    await letInAndLook(all)
    all.mail.othersMove(COUNTED_BEFORE)
    await nextLook()
    all.koloft.dismiss(COUNTED_BEFORE)
    const again = await leftOutAgain(all)
    expect(again.leftOut()).toMatchObject([{ title: expect.stringMatching(/\b15\b/) }])
  })

  it('after the owner dismissed the card: the new one counts that thing and the 5 others', async () => {
    const all = await beforeTheFirstLook()
    await letInAndLook(all)
    dismissLeftOut(all.koloft)
    const again = await leftOutAgain(all)
    expect(again.leftOut()).toMatchObject([{ title: expect.stringMatching(/^6\b/) }])
  })

  it('and the owner dismisses the card while the later one runs: the new one counts that thing and the 5 others', async () => {
    const all = await beforeTheFirstLook()
    await letInAndLook(all)
    const again = await leftOutAgain(all, dismissLeftOut)
    expect(again.leftOut()).toMatchObject([{ title: expect.stringMatching(/^6\b/) }])
  })
})

describe('an account turned off and on again starts a new catch-up', () => {
  const offAndOn = async ({ koloft, work }: OneAccount): Promise<void> => {
    koloft.keepOut(work)
    koloft.bridge.setInbox(work, { on: true })
    await pass(0)
  }

  it('of 30 waiting cards the newest 20 come back, and 10 are counted as left out', async () => {
    const all = await koloftWithOneAccount()
    const ids = all.mail.arriveMany(30)
    await nextLook()
    expect(thingsIn(all.koloft)).toHaveLength(30)

    await offAndOn(all)
    await nextLook()
    expect(thingsIn(all.koloft).sort()).toEqual(titlesOf(ids.slice(0, 20)).sort())
    expect(all.koloft.leftOut()).toMatchObject([{ title: expect.stringMatching(/\b10\b/) }])
  })

  it('the AI is asked at most 60 times, and what it was not asked about is counted as left out', async () => {
    const all = await koloftWithOneAccount({ wish: 'No ads' })
    all.mac.ai.answer = () => refuse('No ads')
    all.mail.arriveMany(100)
    await nextLook()
    const askedBefore = all.mac.ai.asked.length
    expect(askedBefore).toBe(100)

    await offAndOn(all)
    await nextLook()
    expect(all.mac.ai.asked).toHaveLength(askedBefore + 60)
    expect(all.koloft.needsYou()).toMatchObject([{ title: expect.stringMatching(/\b40\b/) }])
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
