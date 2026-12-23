import fs from 'fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DAY,
  HOUR,
  MINUTE,
  keep,
  koloftWithOneAccount,
  nextLook,
  pass,
  saysNotCheckedAgainstTheWords,
  titlesOf,
  wordsOn,
  type Mac,
  type Mailbox
} from './helpers/inboxFeeds'

const FULL = 200

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('T1: an account that is not let into the Inbox', () => {
  it('is never looked at, brings no card and costs no AI, until the owner turns it on', async () => {
    const { mac, koloft, work, mail } = await koloftWithOneAccount({
      on: false,
      wish: 'only bills'
    })
    koloft.bridge.setInbox(work, { on: false, wish: 'only bills' })
    mail.arrives('offer')
    await pass(HOUR)

    expect(mac.outside.looks).toEqual([])
    expect(mac.ai.asked).toEqual([])
    expect(koloft.needsYou()).toEqual([])

    koloft.letIn(work)
    await pass(0)
    expect(koloft.openTitles()).toEqual(titlesOf(['offer']))
  })
})

describe('a new thing outside', () => {
  it('becomes one card with the level and the reason the service gave, the reason first', async () => {
    const { koloft, mail } = await koloftWithOneAccount()
    mail.arrives('review', { level: 'high', why: 'you were asked to review it' })
    await nextLook()
    await nextLook()

    const card = koloft.card('review')
    expect(card.level).toBe('high')
    expect(card.blocks[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('you were asked to review it')
    })
    expect(wordsOn(card)).toContain('The news is review;')
  })
})

describe('T2: something moves while its card still waits', () => {
  it.each(['somebody else', 'the owner'] as const)(
    'updates that same card when %s moved it',
    async (who) => {
      const { koloft, mail } = await koloftWithOneAccount()
      mail.arrives('offer')
      await nextLook()
      const before = koloft.card('offer')

      const change = { text: 'The price went down' }
      if (who === 'the owner') mail.theOwnerMoves('offer', change)
      else mail.othersMove('offer', change)
      await nextLook()

      const after = koloft.card('offer')
      expect(after.id).toBe(before.id)
      expect(koloft.needsYou()).toHaveLength(1)
      expect(wordsOn(after)).toContain('The price went down')
      expect(after.blocks[0]).toMatchObject({
        text: expect.stringContaining(mail.get('offer').why)
      })
    }
  )

  it('brings a new card when the owner dismisses it while its update is being read', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('offer')
    await nextLook()

    mail.othersMove('offer', { text: 'The price went down' })
    mac.outside.onDescribe = () => koloft.dismiss('offer')
    await nextLook()
    mac.outside.works()
    expect(koloft.openTitles()).toEqual([])

    await nextLook()
    expect(wordsOn(koloft.card('offer'))).toContain('The price went down')
    expect(koloft.done()).toHaveLength(1)
  })
})

describe('T3: something moves after its card went to Done', () => {
  const waysToDone = {
    'dismissed by the owner': async ({ koloft }) => koloft.dismiss('offer'),
    'handed to a session': async ({ koloft, work }) => {
      koloft.giveWorkspace('/work/app', work)
      koloft.handToASession('offer')
      await pass(0)
    },
    'put away because it was finished outside': async ({ mail }) => {
      mail.isFinished('offer', 'It was answered')
      await nextLook()
      mail.get('offer').doneBecause = undefined
    }
  } satisfies Record<
    string,
    (all: Awaited<ReturnType<typeof koloftWithOneAccount>>) => Promise<void>
  >

  it.each(Object.entries(waysToDone))(
    '%s: a move of the owner brings nothing, a move of somebody else brings a new card',
    async (_, goesToDone) => {
      const all = await koloftWithOneAccount()
      const { mac, koloft, mail } = all
      mac.sidebar = [{ path: '/work/app', name: 'app' }]
      mail.arrives('offer')
      await nextLook()
      await goesToDone(all)
      expect(koloft.openTitles()).toEqual([])
      expect(koloft.done()).toHaveLength(1)

      mail.theOwnerMoves('offer')
      await nextLook()
      expect(koloft.openTitles()).toEqual([])

      mail.othersMove('offer', { text: 'One more question' })
      await nextLook()
      expect(wordsOn(koloft.card('offer'))).toContain('One more question')
      expect(koloft.done()).toHaveLength(1)
    }
  )

  it('an old thing Koloft never saw brings no card when only the owner moves it', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('from-last-month', { ago: 30 * DAY })
    await nextLook()

    mail.theOwnerMoves('from-last-month')
    mail.arrives('new-one')
    await nextLook()
    await nextLook()
    expect(koloft.openTitles()).toEqual(titlesOf(['new-one']))

    mail.othersMove('from-last-month')
    await nextLook()
    expect(koloft.openAbout('from-last-month')).toHaveLength(1)
    expect(mac.outside.described).toEqual(['new-one', 'from-last-month'])
  })
})

describe('T4: something is finished outside', () => {
  it('its card goes to Done and says why, the others stay', async () => {
    const { koloft, mail } = await koloftWithOneAccount()
    mail.arrives('merge-me')
    mail.arrives('other')
    await nextLook()

    mail.isFinished('merge-me', 'It was merged')
    await nextLook()

    expect(koloft.openTitles()).toEqual(titlesOf(['other']))
    const [done] = koloft.done()
    expect(done).toMatchObject({ title: 'Title of merge-me', status: 'It was merged' })
  })
})

const WAITING = 5
const ROUND_EVERY = 10 * MINUTE

const fullInbox = async (): Promise<Awaited<ReturnType<typeof koloftWithOneAccount>>> => {
  const all = await koloftWithOneAccount({ tickMs: ROUND_EVERY })
  all.koloft.lookEvery(60)
  await pass(HOUR)
  for (let i = 1; i <= FULL + WAITING; i++) all.mail.arrives(`mail-${i}`)
  await pass(HOUR + ROUND_EVERY)
  expect(all.koloft.needsYou()).toHaveLength(FULL)
  return all
}

describe('T14: 200 cards already wait for the owner', () => {
  const openIds = (koloft: { openTitles(): string[] }): string[] =>
    koloft.openTitles().map((t) => t.replace('Title of ', ''))

  it('new things wait, and each comes in as the owner makes room, even after more than a day', async () => {
    const { koloft, mail } = await fullInbox()
    const inFirst = new Set(openIds(koloft))
    const waiting = [...mail.things.keys()].filter((id) => !inFirst.has(id))

    await pass(DAY + 3 * HOUR)
    expect(koloft.needsYou()).toHaveLength(FULL)

    for (const id of [...inFirst].slice(0, 2)) koloft.dismiss(id)
    await pass(HOUR + ROUND_EVERY)
    expect(koloft.needsYou()).toHaveLength(FULL)

    for (const id of [...inFirst].slice(2, 10)) koloft.dismiss(id)
    await pass(HOUR + ROUND_EVERY)
    expect(koloft.needsYou()).toHaveLength(FULL - 5)
    for (const id of waiting) expect(koloft.openAbout(id)).toHaveLength(1)
    expect(koloft.leftOut()).toEqual([])
  })

  it('the cards already there are still updated and still put away', async () => {
    const { koloft, mail } = await fullInbox()
    const [first, second] = openIds(koloft)

    mail.othersMove(first, { text: 'They wrote again' })
    mail.isFinished(second, 'It was answered')
    await pass(HOUR + ROUND_EVERY)

    expect(wordsOn(koloft.card(first))).toContain('They wrote again')
    expect(koloft.openAbout(second)).toEqual([])
    expect(koloft.done()).toMatchObject([
      { title: `Title of ${second}`, status: 'It was answered' }
    ])
  })
})

describe('a look that finds nothing new', () => {
  it('does not write the notes once per thing it knows', async () => {
    const { mac, koloft } = await fullInbox()
    const looks = mac.outside.looks.length
    const writing = vi.spyOn(fs, 'writeFileSync')
    await pass(HOUR + ROUND_EVERY)
    const ofTheNotes = writing.mock.calls.filter(([file]) =>
      String(file).startsWith(mac.ledgerFile)
    )
    writing.mockRestore()

    expect(mac.outside.looks).toHaveLength(looks + 1)
    expect(koloft.needsYou()).toHaveLength(FULL)
    const A_HANDFUL = 5
    expect(ofTheNotes.length).toBeLessThanOrEqual(A_HANDFUL)
  })
})

describe('T16: one thing that cannot be read', () => {
  it('does not hold up the things after it, and gets its card once it can be read', async () => {
    const { koloft, mail } = await koloftWithOneAccount()
    mail.arrives('older', { ago: MINUTE })
    mail.arrives('broken', { unreadable: true })
    await nextLook()
    expect(koloft.openTitles()).toEqual(titlesOf(['older']))

    mail.get('broken').unreadable = false
    await nextLook()
    expect(koloft.openTitles()).toEqual(titlesOf(['older', 'broken']))
  })

  it('counts as not readable when it takes longer than 20 seconds', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('older', { ago: MINUTE })
    mail.arrives('stuck')
    mac.outside.onDescribe = (id) => (id === 'stuck' ? new Promise(() => {}) : undefined)
    await nextLook()
    await pass(21_000)
    expect(koloft.openTitles()).toEqual(titlesOf(['older']))
  })

  const lookWhileOthersCanBeRead = async (mail: Mailbox, rounds: number): Promise<void> => {
    for (let round = 0; round < rounds; round++) {
      mail.arrives(`fine-${mail.things.size}`)
      await nextLook()
    }
  }
  const timesAskedFor = (mac: Mac, id: string): number =>
    mac.outside.described.filter((d) => d === id).length

  it('is given up after three rounds in which others could be read, and comes in when somebody moves it again', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('broken', { unreadable: true })
    await lookWhileOthersCanBeRead(mail, 6)
    expect(timesAskedFor(mac, 'broken')).toBe(3)
    expect(koloft.needsYou()).toHaveLength(6)

    mail.othersMove('broken', { unreadable: false })
    await nextLook()
    expect(koloft.openAbout('broken')).toHaveLength(1)
  })

  it('keeps the card it already had when the news on it is given up', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('offer')
    await nextLook()
    mail.othersMove('offer', { unreadable: true })
    await lookWhileOthersCanBeRead(mail, 6)
    expect(timesAskedFor(mac, 'offer')).toBe(1 + 3)
    expect(koloft.openAbout('offer')).toHaveLength(1)
  })

  it('rounds in which nothing could be read do not count toward the three', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('broken', { unreadable: true })
    for (let round = 0; round < 5; round++) await nextLook()
    await lookWhileOthersCanBeRead(mail, 2)
    expect(timesAskedFor(mac, 'broken')).toBe(7)

    mail.get('broken').unreadable = false
    await nextLook()
    expect(koloft.openAbout('broken')).toHaveLength(1)
  })

  it.each([1, 4])(
    'when the service can hand out nothing for two hours, %i new things still get their cards after it',
    async (count) => {
      const { mac, koloft, mail } = await koloftWithOneAccount()
      mac.outside.onDescribe = () => {
        throw new Error('the service lists its news but does not hand them out')
      }
      const ids = mail.arriveMany(count)
      await pass(2 * HOUR)
      expect(koloft.needsYou()).toEqual([])

      mac.outside.works()
      await nextLook()
      expect(koloft.openTitles().sort()).toEqual(titlesOf(ids))
    }
  )

  it('two things that can never be read, with no other news, are asked for during a day and then no more', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    for (const id of ['gone-1', 'gone-2']) mail.arrives(id, { unreadable: true })
    await pass(23 * HOUR)
    const afterMostOfADay = mac.outside.described.length
    await pass(30 * MINUTE)
    expect(mac.outside.described.length).toBeGreaterThan(afterMostOfADay)

    await pass(HOUR)
    const afterADay = mac.outside.described.length
    const looks = mac.outside.looks.length
    await pass(2 * HOUR)
    expect(mac.outside.looks.length).toBeGreaterThan(looks)
    expect(mac.outside.described).toHaveLength(afterADay)
    expect(koloft.needsYou()).toEqual([])
  })

  it.each<[string, (mail: Mailbox) => Promise<void>]>([
    ['twice while others could be read', (mail) => lookWhileOthersCanBeRead(mail, 2)],
    ['for most of a day', () => pass(20 * HOUR)]
  ])(
    'that failed %s, was read, and fails as long again is not given up: the count starts from zero',
    async (_, failsForAWhile) => {
      const { koloft, mail } = await koloftWithOneAccount()
      mail.arrives('shaky', { unreadable: true })
      await failsForAWhile(mail)
      mail.get('shaky').unreadable = false
      await nextLook()
      expect(koloft.openAbout('shaky')).toHaveLength(1)

      mail.othersMove('shaky', { unreadable: true, text: 'They wrote again' })
      await failsForAWhile(mail)
      mail.get('shaky').unreadable = false
      await nextLook()
      expect(wordsOn(koloft.card('shaky'))).toContain('They wrote again')
    }
  )

  it('a card the Inbox cannot take does not hold up the others either', async () => {
    const { koloft, mail } = await koloftWithOneAccount()
    mail.arrives('older', { ago: MINUTE })
    mail.arrives('nameless', { title: '' })
    await nextLook()
    expect(koloft.openTitles()).toEqual(titlesOf(['older']))
  })
})

it.each([4, 7])(
  'a service hands %i blocks for a card: it comes in with its reason, whether or not the AI answered',
  async (count) => {
    const { mac, koloft, mail } = await koloftWithOneAccount({ wish: 'only bills' })
    const besidesItsText = Array.from({ length: count - 1 }, () => ({
      type: 'text' as const,
      text: 'more'
    }))
    mac.ai.answer = () => null
    mail.arrives('unanswered', { blocks: besidesItsText })
    await nextLook()
    mac.ai.answer = () => keep('bills')
    mail.arrives('answered', { blocks: besidesItsText })
    await nextLook()

    expect(koloft.openTitles()).toEqual(titlesOf(['unanswered', 'answered']))
    expect(saysNotCheckedAgainstTheWords(koloft.card('unanswered'))).toBe(true)
    expect(wordsOn(koloft.card('unanswered'))).toContain(mail.get('unanswered').why)
    expect(wordsOn(koloft.card('answered'))).toContain('bills')
  }
)

it.each([
  ['answered', keep('bills')],
  ['did not answer', null]
])(
  'a service hands more blocks than fit and its button takes the last one, an input: both are on the card when the AI %s',
  async (_, answer) => {
    const { mac, koloft, mail } = await koloftWithOneAccount({ wish: 'only bills' })
    mac.ai.answer = () => answer
    mail.arrives('long', {
      blocks: [
        ...Array.from({ length: 6 }, () => ({ type: 'text' as const, text: 'more' })),
        { type: 'input', id: 'your-answer' }
      ],
      actions: [
        {
          id: 'reply',
          label: 'Reply',
          takes: ['your-answer'],
          run: { type: 'new-session', task: 'Send this: {answers}' }
        }
      ]
    })
    await nextLook()

    const card = koloft.card('long')
    expect(card.blocks).toContainEqual(expect.objectContaining({ id: 'your-answer' }))
    expect(card.actions).toMatchObject([{ id: 'reply', takes: ['your-answer'] }])
    expect(saysNotCheckedAgainstTheWords(card)).toBe(answer === null)
  }
)
