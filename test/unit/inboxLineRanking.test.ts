import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FeedSlowDown } from '@core/inboxLine'
import {
  A_SETTING_OF_THE_SERVICE,
  HOME,
  DAY,
  HOUR,
  MINUTE,
  NOT_RANKED,
  WORK,
  heldBack,
  koloftWithOneAccount,
  nextLook,
  pass,
  passFromLookToLook,
  reopen,
  wordsOn,
  type Koloft,
  type Mac,
  type OneAccount,
  type Thing
} from './helpers/inboxLine'

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

const RANKED_FROM_AS_SAVED_BEFORE_JOBS = '99d8b7695378a379dc2cdcf075f930a7'
const MORE_THINGS_THAN_ARE_KEPT = 2_100
const LONGER_THAN_ANY_WAIT_BEFORE_ASKING_AGAIN = 2 * DAY
const A_JOB: Partial<Thing> = { asksForAJob: { task: 'Do what the button says' } }

const scoredInTurn = (mac: Mac, ids: string[]): void =>
  ids.forEach((id, i) => mac.ai.says(id, { score: 90 - i }))

const putThreeCardsOfKoloftIn = (koloft: Koloft): void => {
  const own = koloft.inbox.register({ id: 'koloft', name: 'Koloft' })
  for (const key of ['a', 'b', 'c']) own.post({ key, title: key, level: 'low' })
}

describe('what the AI is asked about', () => {
  it('a thing once, however often it is seen, also after Koloft restarts', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arriveMany(2)
    await nextLook()
    await nextLook()
    koloft.quit()
    const again = await reopen(mac)
    await nextLook()
    expect(mac.ai.askedAbout()).toEqual(['mail-1', 'mail-2'])
    expect(again.waitingIds()).toHaveLength(2)
  })

  it('a thing without a job not again after an upgrade from the version that knew no jobs', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount({ settings: { matters: 'Bills' } })
    mail.arrives('review', {
      text: `A long text ${'x'.repeat(600)}`,
      comments: `Ann: a long comment ${'y'.repeat(600)}`,
      facts: { kind: 'review asked of you' }
    })
    await nextLook()
    koloft.quit()
    const saved = JSON.parse((await mac.lineFileNow())!)
    const [thing] = Object.values<{ ranking: { rankedFrom: string } }>(saved.things)
    thing.ranking.rankedFrom = RANKED_FROM_AS_SAVED_BEFORE_JOBS
    mac.putTheLineFileBack(JSON.stringify(saved))
    const again = await reopen(mac)
    await nextLook()
    expect(mac.ai.askedAbout()).toEqual(['review'])
    expect(again.waitingIds()).toEqual(['review'])
  })

  it('however many things a service hands over, each of them once; those it no longer hands over are forgotten', async () => {
    const { mac, mail } = await koloftWithOneAccount()
    const ids = mail.arriveMany(MORE_THINGS_THAN_ARE_KEPT)
    await nextLook()
    await nextLook()
    await nextLook()
    expect(mac.ai.askedAbout()).toHaveLength(ids.length)

    for (const id of ids) mail.changes(id, { missing: true })
    await nextLook()
    const { things } = JSON.parse((await mac.lineFileNow())!)
    expect(Object.keys(things).length).toBeLessThan(ids.length)
  })

  it.each([
    ['its title', { title: 'Another title' }, true],
    ['its text', { text: 'Another text' }, true],
    ['what people commented', { comments: 'Ann: please hurry' }, true],
    ['its checked facts', { facts: { kind: 'issue assigned to you' } }, true],
    ['only when it last moved', {}, false]
  ])('a thing again when what changed is %s', async (_, change, askedAgain) => {
    const { mac, mail } = await koloftWithOneAccount()
    mail.arrives('review')
    mail.arrives('other')
    await nextLook()
    const before = mac.ai.asks.length
    mail.somebodyElseMoves('review', change)
    await nextLook()
    expect(mac.ai.asks.slice(before).map((ask) => ask.ids)).toEqual(askedAgain ? [['review']] : [])
  })

  it('the whole line when the words of the owner change', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount({ settings: { cards: 1 } })
    mail.arriveMany(3)
    await nextLook()
    const before = mac.ai.asks.length
    koloft.set({ matters: 'Only bills' })
    await pass(0)
    const since = mac.ai.asks.slice(before)
    expect(since.map((ask) => ask.matters)).toEqual(['Only bills'])
    expect(since[0].ids.sort()).toEqual(['mail-1', 'mail-2', 'mail-3'])
  })

  it('at most 10 things in one ask and two asks at once', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    const thinking = heldBack()
    mac.ai.thinksUntil = thinking.wait
    mail.arriveMany(35)
    await nextLook()
    expect(mac.ai.asks).toHaveLength(2)
    await thinking.letGo()
    expect(mac.ai.asks.map((ask) => ask.ids.length)).toEqual([10, 10, 10, 5])
    expect(mac.ai.mostAtOnce).toBe(2)
    expect(koloft.waiting()).toHaveLength(35)
  })

  it('more of a thing comes from the service, through an account that sees it', async () => {
    const { mac, koloft } = await koloftWithOneAccount()
    koloft.connect(HOME)
    mac.outside.box(HOME).arrives('see-below')
    let more = ''
    mac.ai.onAsk = async ({ things, readMore }) => {
      more = await readMore([...things.keys()][0])
    }
    await nextLook()
    expect(more).toBe('All of see-below')
    expect(mac.outside.readMoreOf).toEqual([`see-below as ${HOME}`])
  })

  it('more of a thing two accounts see comes through the one that can look now, not the one whose sign-in expired', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    koloft.connect(HOME)
    const home = mac.outside.box(HOME)
    mail.arrives('see-below')
    home.arrives('see-below')
    await nextLook()
    mac.health.set(WORK, 'expired')
    mac.outside.onLook = (who) => {
      if (who === WORK) throw new Error('signed out')
    }
    await nextLook()
    mac.ai.onAsk = async ({ things, readMore }) => {
      await readMore([...things.keys()][0])
    }
    home.changes('see-below', { text: 'see above' })
    await nextLook()
    expect(mac.outside.readMoreOf).toEqual([`see-below as ${HOME}`])
  })

  it('a service that asks to slow down while more is read is left alone as long as it says', async () => {
    const { mac, mail } = await koloftWithOneAccount()
    mac.outside.onReadMore = () => {
      throw new FeedSlowDown(30 * MINUTE)
    }
    mac.ai.onAsk = async ({ things, readMore }) => {
      await readMore([...things.keys()][0]).catch(() => {})
    }
    mail.arrives('see-below')
    await nextLook()
    const looks = mac.outside.looks.length
    await pass(29 * MINUTE)
    expect(mac.outside.looks).toHaveLength(looks)
    await pass(2 * MINUTE)
    expect(mac.outside.looks).toHaveLength(looks + 1)
  })

  it('the owner writes other words while the AI is thinking: that answer is thrown away and the new words decide', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    const thinking = heldBack()
    mac.ai.thinksUntil = thinking.wait
    mac.ai.says('question', { level: 'high' })
    mail.arrives('question')
    await nextLook()
    mac.ai.says('question', { skip: true })
    koloft.set({ matters: 'No questions' })
    await thinking.letGo()
    expect(mac.ai.asks.map((ask) => ask.matters)).toEqual(['', 'No questions'])
    expect(koloft.waitingIds()).toEqual([])
    expect(mac.rang).toEqual([])
  })
})

describe('the AI cannot rank', () => {
  it('on a first look there is only the line above; the things come in once it can', async () => {
    const { mac, koloft } = await koloftWithOneAccount({
      before: (mac, mail) => {
        mac.ai.isOut = true
        mail.arriveMany(3)
      }
    })
    expect(koloft.waitingIds()).toEqual([])
    expect(koloft.lines()).toEqual([{ above: '3 new things not ranked yet' }])

    mac.ai.isOut = false
    await nextLook()
    expect(koloft.waitingIds()).toHaveLength(3)
    expect(koloft.lines()).toEqual([])
  })

  it('the cards already ranked keep their place, and the line above counts only the new things', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('ranked')
    mac.ai.says('ranked', { level: 'low', why: 'it is small' })
    await nextLook()

    mac.ai.isOut = true
    mail.somebodyElseMoves('ranked', { text: 'They wrote again' })
    mail.arrives('new')
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['ranked'])
    expect(koloft.card('ranked')).toMatchObject({ level: 'low' })
    expect(wordsOn(koloft.card('ranked'))).toContain('it is small')
    expect(koloft.lines()).toEqual([{ above: '1 new thing not ranked yet' }])
  })

  it('it is asked again at every look for as long as it is out, so things come in soon after it is back', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mac.ai.isOut = true
    mail.arrives('new')
    await pass(3 * HOUR)
    const looks = mac.outside.looks.length
    const asks = mac.ai.asks.length
    await pass(HOUR)
    expect(mac.ai.asks.length - asks).toBe(mac.outside.looks.length - looks)

    mac.ai.isOut = false
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['new'])
  })

  it('Koloft stops asking after two answers in a row without anything usable, until the next round', async () => {
    const TWO_AND_ONE_ALREADY_ON_ITS_WAY = 3
    const { mac, koloft, mail } = await koloftWithOneAccount()
    for (const id of mail.arriveMany(100)) mac.ai.says(id, NOT_RANKED)
    await nextLook()
    const asks = mac.ai.asks.length
    expect(asks).toBeLessThanOrEqual(TWO_AND_ONE_ALREADY_ON_ITS_WAY)
    expect(koloft.lines()).toEqual([{ above: '100 new things not ranked yet' }])

    await nextLook()
    expect(mac.ai.asks.length).toBeGreaterThan(asks)
  })

  it('many new things: an older one is still ranked in the next round', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('older', { at: Date.now() - HOUR })
    for (const id of mail.arriveMany(40)) mac.ai.says(id, NOT_RANKED)
    await nextLook()
    expect(mac.ai.askedAbout()).not.toContain('older')
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['older'])
  })

  it.each<[string, Partial<Thing>, Partial<Thing>]>([
    ['a new thing with a job goes before many without one', A_JOB, {}],
    ['a new thing without a job goes before many with one', {}, A_JOB]
  ])('many things, whenever it is asked: %s', async (_, itsKind, theirKind) => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    for (const id of mail.arriveMany(40)) {
      mail.changes(id, theirKind)
      mac.ai.says(id, NOT_RANKED)
    }
    await pass(HOUR)
    mac.outside.breaks()
    await pass(LONGER_THAN_ANY_WAIT_BEFORE_ASKING_AGAIN)
    mac.outside.works()
    mail.arrives('new', itsKind)
    const before = mac.ai.asks.length
    await nextLook()
    expect(mac.ai.asks[before].ids).toEqual(['new'])
    expect(mac.ai.asks.length).toBeGreaterThan(before + 1)
    expect(koloft.waitingIds()).toEqual(['new'])
  })

  it('one thing: the others come in, and only that one is asked about again, not at the next look but within the hour', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arriveMany(3)
    mac.ai.says('mail-2', NOT_RANKED)
    await nextLook()
    expect(koloft.waitingIds().sort()).toEqual(['mail-1', 'mail-3'])
    expect(koloft.lines()).toEqual([{ above: '1 new thing not ranked yet' }])

    mac.ai.says('mail-2', {})
    const before = mac.ai.asks.length
    await nextLook()
    expect(mac.ai.asks).toHaveLength(before)
    await pass(HOUR)
    expect(mac.ai.asks.slice(before).map((ask) => ask.ids)).toEqual([['mail-2']])
    expect(koloft.waitingIds()).toHaveLength(3)
  })

  it('one thing, whatever it is asked: the waits before it is asked about again grow longer and longer', async () => {
    const { mac, mail } = await koloftWithOneAccount()
    mail.arrives('odd')
    mac.ai.says('odd', NOT_RANKED)
    await passFromLookToLook(2 * DAY)
    const waits = mac.ai.asks.slice(1).map(({ at }, i) => at - mac.ai.asks[i].at)
    expect(waits.length).toBeGreaterThan(3)
    expect(waits.length).toBeLessThan(12)
    expect(waits).toEqual([...waits].sort((a, b) => a - b))
    expect(waits.at(-1)).toBeGreaterThan(8 * waits[0])
  })

  it.each<[string, (all: OneAccount) => void]>([
    ['its text changes', ({ mail }) => mail.somebodyElseMoves('odd', { text: 'Said clearly now' })],
    [
      'the owner writes other words about what matters',
      ({ koloft }) => koloft.set({ matters: 'Everything odd' })
    ]
  ])('one thing for a day: it is asked about at once when %s', async (_, changes) => {
    const all = await koloftWithOneAccount()
    const { mac, koloft, mail } = all
    mail.arrives('odd')
    mac.ai.says('odd', NOT_RANKED)
    await passFromLookToLook(DAY)
    mac.ai.says('odd', {})
    await nextLook()
    expect(koloft.waitingIds()).toEqual([])

    changes(all)
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['odd'])
  })
})

describe('the cards in the Inbox', () => {
  it('are the most important ones, in that order, and the line below counts those that wait but not the skipped ones', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount({ settings: { cards: 2 } })
    mail.arriveMany(5)
    scoredInTurn(mac, ['mail-4', 'mail-2', 'mail-1', 'mail-5'])
    mac.ai.says('mail-3', { score: 100, skip: true })
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['mail-4', 'mail-2'])
    expect(koloft.lines()).toEqual([{ below: '2 more things wait behind these 2' }])
  })

  it('a more important thing comes: the least important card leaves, and is not in Done', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount({ settings: { cards: 2 } })
    scoredInTurn(mac, mail.arriveMany(2))
    await nextLook()
    mail.arrives('urgent')
    mac.ai.says('urgent', { score: 99 })
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['urgent', 'mail-1'])
    expect(koloft.done()).toEqual([])
    expect(koloft.lines()).toEqual([{ below: '1 more thing waits behind these 2' }])
  })

  it('one that holds an answer half typed keeps its place when more important things come, and gives it up once the owner left it', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount({ settings: { cards: 2 } })
    scoredInTurn(mac, mail.arriveMany(2))
    await nextLook()
    const { id } = koloft.card('mail-2')
    koloft.ownerIsAnswering('mail-2')
    for (const urgent of ['urgent-1', 'urgent-2']) {
      mail.arrives(urgent)
      mac.ai.says(urgent, { score: 99 })
    }
    await nextLook()
    await nextLook()
    expect(koloft.card('mail-2').id).toBe(id)
    expect(koloft.waitingIds()).toHaveLength(2)

    koloft.ownerIsAnswering()
    await pass(0)
    expect(koloft.waitingIds().sort()).toEqual(['urgent-1', 'urgent-2'])
    expect(koloft.done()).toEqual([])
  })

  it('one whose session could not be started keeps its place when more important things come, so the owner can try again', async () => {
    const { mac, koloft, work, mail } = await koloftWithOneAccount({ settings: { cards: 1 } })
    mac.sidebar = [{ path: '/work/app', name: 'app' }]
    koloft.giveWorkspace('/work/app', work)
    mail.arrives('bug')
    await nextLook()
    mac.whenASessionStarts = async () => ({ ok: false, why: 'No usable account' })
    await koloft.pressReply('bug')
    mail.arrives('urgent')
    mac.ai.says('urgent', { score: 99 })
    await nextLook()
    expect(koloft.card('bug').note).toMatchObject({ text: 'No usable account', retry: true })
  })

  it('follow the number in Settings at once, down and up again, without asking the AI', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    scoredInTurn(mac, mail.arriveMany(3))
    await nextLook()
    const asks = mac.ai.asks.length
    koloft.set({ cards: 1 })
    await pass(0)
    expect(koloft.waitingIds()).toEqual(['mail-1'])
    expect(koloft.done()).toEqual([])

    koloft.set({ cards: 3 })
    await pass(0)
    expect(koloft.waitingIds()).toEqual(['mail-1', 'mail-2', 'mail-3'])
    expect(mac.ai.asks).toHaveLength(asks)
  })

  it('a card the new words of the owner say to skip leaves, and is not in Done', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('ad')
    mail.arrives('question')
    await nextLook()
    mac.ai.says('ad', { skip: true })
    koloft.set({ matters: 'No ads' })
    await pass(0)
    expect(koloft.waitingIds()).toEqual(['question'])
    expect(koloft.done()).toEqual([])
  })

  it('cards of Koloft itself take places and are never pushed out', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount({ settings: { cards: 5 } })
    putThreeCardsOfKoloftIn(koloft)
    scoredInTurn(mac, mail.arriveMany(4))
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['mail-1', 'mail-2'])
    expect(koloft.lines()).toEqual([{ below: '2 more things wait behind these 5' }])

    koloft.set({ cards: 1 })
    await pass(0)
    expect(koloft.waitingIds()).toEqual([])
    expect(koloft.inbox.all()).toHaveLength(3)
  })

  it('a place the owner frees is filled at once by the next thing', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount({ settings: { cards: 2 } })
    scoredInTurn(mac, mail.arriveMany(3))
    await nextLook()
    koloft.dismiss('mail-1')
    await pass(0)
    expect(koloft.waitingIds()).toEqual(['mail-2', 'mail-3'])
  })

  it('every High is in, also past the number in Settings', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount({ settings: { cards: 2 } })
    for (const id of mail.arriveMany(3)) mac.ai.says(id, { level: 'high' })
    mail.arrives('ordinary')
    await nextLook()
    expect(koloft.waitingIds().sort()).toEqual(['mail-1', 'mail-2', 'mail-3'])
    expect(koloft.lines()).toEqual([{ below: '1 more thing waits behind these 3' }])
  })
})

describe('the High notice', () => {
  it('does not come for the first look at an account, also when the AI could only rank it later', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount({
      before: (mac, mail) => {
        mail.arrives('ranked-at-once')
        mail.arrives('ranked-later')
        mac.ai.says('ranked-at-once', { level: 'high' })
        mac.ai.says('ranked-later', NOT_RANKED)
      }
    })
    mac.ai.says('ranked-later', { level: 'high' })
    await pass(HOUR)
    expect(koloft.waiting().map((c) => c.level)).toEqual(['high', 'high'])
    expect(mac.rang).toEqual([])

    mail.arrives('later')
    mac.ai.says('later', { level: 'high' })
    await nextLook()
    expect(mac.rang).toEqual(['Title of later'])
  })

  it.each([
    ['nothing else going on', false],
    ['a look already running', true]
  ])(
    'does not come for the old things that a changed setting of the service brings in, with %s; for a later one it does',
    async (_, aLookIsRunning) => {
      const { mac, koloft, mail } = await koloftWithOneAccount()
      const running = heldBack()
      if (aLookIsRunning) {
        mac.outside.onLook = () => running.wait
        await nextLook()
        expect(mac.outside.lookingNow).toBe(1)
      }
      mac.ai.says('opened-long-ago', { level: 'high' })
      koloft.savesSettings(A_SETTING_OF_THE_SERVICE)
      mac.outside.onLook = () => mail.arrives('opened-long-ago')
      await running.letGo()
      await nextLook()
      expect(koloft.card('opened-long-ago').level).toBe('high')
      expect(mac.rang).toEqual([])

      mail.arrives('later')
      mac.ai.says('later', { level: 'high' })
      await nextLook()
      expect(mac.rang).toEqual(['Title of later'])
    }
  )

  it('never comes for a thing its service calls never High, whatever the AI says', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('my-own-pull-request', { neverHigh: true })
    mac.ai.says('my-own-pull-request', { level: 'high' })
    await nextLook()
    expect(koloft.card('my-own-pull-request').level).toBe('normal')
    expect(mac.rang).toEqual([])
  })

  it('does not come for a thing its service calls old when it first comes in, also when the AI could only rank it later; it does for news that makes it High', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    for (const id of ['ranked-at-once', 'ranked-later', 'wish']) mail.arrives(id, { old: true })
    mac.ai.says('ranked-at-once', { level: 'high' })
    mac.ai.says('ranked-later', NOT_RANKED)
    await nextLook()
    mac.ai.says('ranked-later', { level: 'high' })
    await pass(HOUR)
    expect(koloft.waiting().map((c) => c.level)).toEqual(['high', 'high', 'normal'])
    expect(mac.rang).toEqual([])

    mac.ai.says('wish', { level: 'high' })
    mail.somebodyElseMoves('wish', { text: 'Nobody can pay', old: undefined })
    await nextLook()
    expect(mac.rang).toEqual(['Title of wish'])
  })

  it('comes when a thing of the first look becomes High afterwards', async () => {
    const { mac, mail } = await koloftWithOneAccount({
      before: (_, mail) => mail.arrives('outage')
    })
    mac.ai.says('outage', { level: 'high' })
    mail.somebodyElseMoves('outage', { text: 'Nobody can pay' })
    await nextLook()
    expect(mac.rang).toEqual(['Title of outage'])
  })

  const outageThatRang = async () => {
    const all = await koloftWithOneAccount()
    all.mail.arrives('outage')
    all.mac.ai.says('outage', { level: 'high' })
    await nextLook()
    expect(all.mac.rang).toEqual(['Title of outage'])
    return all
  }

  it('comes once: not again for more news, a level that goes down and up, or a card that left and came back', async () => {
    const { mac, koloft, mail } = await outageThatRang()
    mail.somebodyElseMoves('outage', { text: 'Still down' })
    await nextLook()
    for (const said of [
      { level: 'normal' },
      { level: 'high' },
      { skip: true },
      { level: 'high' }
    ] as const) {
      mac.ai.says('outage', said)
      mail.somebodyElseMoves('outage', { text: `Now ${JSON.stringify(said)} ${Date.now()}` })
      await nextLook()
    }
    expect(koloft.card('outage').level).toBe('high')
    expect(mac.rang).toHaveLength(1)
  })

  it('does not come again because Koloft restarts', async () => {
    const { mac, koloft } = await outageThatRang()
    koloft.quit()
    const again = await reopen(mac)
    await nextLook()
    expect(again.waitingIds()).toEqual(['outage'])
    expect(mac.rang).toHaveLength(1)
  })

  it('comes again when the thing comes back after the owner dismissed it', async () => {
    const { mac, koloft, mail } = await outageThatRang()
    koloft.dismiss('outage')
    await pass(HOUR)
    expect(mac.rang).toHaveLength(1)
    mail.somebodyElseMoves('outage')
    await nextLook()
    expect(mac.rang).toHaveLength(2)
  })
})
