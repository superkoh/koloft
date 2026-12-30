import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HOUR,
  MINUTE,
  UNTIL_THE_FIRST_LOOK,
  heldBack,
  koloftWithOneAccount,
  nextLook,
  pass,
  reopen
} from './helpers/inboxLine'

const NO_LATER_THAN_A_LOCK_TRY = MINUTE + UNTIL_THE_FIRST_LOOK

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('Koloft quits', () => {
  it('right after the owner dismissed a card: the next start still knows it, and what brings it back', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('dismissed')
    mail.arrives('waiting')
    await nextLook()
    const looks = mac.outside.looks.length
    const { id } = koloft.card('dismissed')
    koloft.dismiss('dismissed')
    koloft.quit()

    const again = await reopen(mac)
    expect(mac.outside.looks.length).toBeGreaterThan(looks)
    expect(again.waitingIds()).toEqual(['waiting'])

    mail.somebodyElseMoves('dismissed')
    await nextLook()
    expect(again.card('dismissed').id).toBe(id)
  })

  it.each(['the service is being asked', 'the AI is thinking'])(
    'while %s: no card comes in after that, and the next start brings it',
    async (when) => {
      const { mac, koloft, mail } = await koloftWithOneAccount()
      const running = heldBack()
      if (when === 'the AI is thinking') mac.ai.thinksUntil = running.wait
      else mac.outside.onLook = () => running.wait
      mail.arrives('offer')
      await nextLook()
      koloft.quit()
      await running.letGo()
      expect(koloft.waitingIds()).toEqual([])
      mac.outside.works()
      expect((await reopen(mac)).waitingIds()).toEqual(['offer'])
    }
  )

  it('settings saved after it stopped looking start no look, no AI and take no lock', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('offer')
    await nextLook()
    const looks = mac.outside.looks.length
    const asks = mac.ai.asks.length
    koloft.quit()
    koloft.set({ matters: 'No ads' })
    koloft.macWakes()
    await pass(HOUR)
    expect(mac.lockHeldBy).toBeNull()
    expect(mac.outside.looks).toHaveLength(looks)
    expect(mac.ai.asks).toHaveLength(asks)
  })
})

it('2,000 things the owner dismissed do not keep a new one out', async () => {
  const { mac, koloft, mail } = await koloftWithOneAccount()
  mail.arrives('dismissed')
  await nextLook()
  koloft.dismiss('dismissed')
  koloft.quit()
  const saved = JSON.parse((await mac.lineFileNow())!)
  const [[key, thing]] = Object.entries<object>(saved.things)
  for (let i = 1; i < 2_000; i++) saved.things[`${key}-${i}`] = { ...thing, id: `dismissed-${i}` }
  mac.putTheLineFileBack(JSON.stringify(saved))

  mail.arrives('new', { at: Date.now() - HOUR })
  expect((await reopen(mac)).waitingIds()).toEqual(['new'])
})

it('a card an older Koloft closed with “A session is on it” and no link shows as it was while that session is open, and comes back once it is closed', async () => {
  const { mac, koloft, mail } = await koloftWithOneAccount()
  mail.arrives('bug')
  await nextLook()
  mac.sessions.opensOn('bug')
  await pass(0)
  koloft.quit()
  const saved = JSON.parse(mac.savedInbox!)
  const asItWasSaved = { status: 'A session is on it', links: [] }
  Object.assign(saved.cards[0], asItWasSaved)
  mac.savedInbox = JSON.stringify(saved)

  const again = await reopen(mac)
  await nextLook()
  expect(again.done()).toMatchObject([asItWasSaved])
  mac.sessions.closesOn('bug')
  await nextLook()
  await nextLook()
  expect(again.waitingIds()).toEqual(['bug'])
})

describe('two Koloft windows on the same data', () => {
  it('only one looks and posts; when it quits the other takes over what was dealt with and what was ranked', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    const other = mac.openKoloft()
    await pass(NO_LATER_THAN_A_LOCK_TRY)
    const looksOfBoth = mac.outside.looks.length

    mail.arrives('offer')
    mail.arrives('dismissed')
    await nextLook()
    expect(mac.outside.looks).toHaveLength(looksOfBoth + 1)
    expect(koloft.waitingIds().sort()).toEqual(['dismissed', 'offer'])
    expect(other.waitingIds()).toEqual([])

    koloft.dismiss('dismissed')
    koloft.quit()
    await pass(NO_LATER_THAN_A_LOCK_TRY)
    expect(other.waitingIds()).toEqual(['offer'])
    expect(mac.ai.askedAbout()).toHaveLength(2)
  })

  it('the one that does not look leaves the saved line alone when its settings change', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('offer')
    await nextLook()
    const other = await reopen(mac)
    const saved = await mac.lineFileNow()
    other.turnTheService(false)
    expect(await mac.lineFileNow()).toBe(saved)
    expect(koloft.waitingIds()).toEqual(['offer'])
  })
})

describe('Koloft crashed before the line was saved', () => {
  it('a dismissed card does not come back once the Inbox had saved that, and what waited has one card', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    const lineBefore = await mac.lineFileNow()
    mail.arrives('dismissed')
    mail.arrives('waiting')
    await nextLook()
    koloft.dismiss('dismissed')
    koloft.quit()

    for (const line of [lineBefore, null]) {
      mac.putTheLineFileBack(line)
      const again = await reopen(mac)
      await nextLook()
      expect(again.waitingIds()).toEqual(['waiting'])
      expect(again.doneIds()).toEqual(['dismissed'])
      again.quit()
    }
  })
})
