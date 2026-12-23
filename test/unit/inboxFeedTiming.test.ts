import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HOUR,
  MINUTE,
  SECOND,
  UNTIL_THE_FIRST_LOOK,
  UNTIL_THE_NEXT_LOOK,
  WORK,
  heldBack,
  koloftWithOneAccount,
  newMac,
  nextLook,
  pass,
  titlesOf,
  type Mac
} from './helpers/inboxFeeds'

const ONE_TICK = 15 * SECOND

const gapsInMinutes = (mac: Mac): number[] =>
  mac.outside.looks
    .map(({ at }) => at)
    .slice(1)
    .map((at, i) => Math.round((at - mac.outside.looks[i].at) / MINUTE))

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('when an account is looked at', () => {
  it('about 5 seconds after Koloft opens, then every 5 minutes until the owner picks another pace', async () => {
    const { mac, koloft } = await koloftWithOneAccount()
    expect(mac.outside.looks).toHaveLength(1)
    await pass(17 * MINUTE)
    expect(gapsInMinutes(mac)).toEqual([5, 5, 5])

    koloft.lookEvery(60)
    await pass(2 * HOUR + ONE_TICK)
    expect(gapsInMinutes(mac)).toEqual([5, 5, 5, 60, 60])
  })

  it('at once when the Mac wakes up', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    await pass(MINUTE)
    mail.arrives('while-asleep')
    koloft.macWakes()
    await pass(0)
    expect(mac.outside.looks).toHaveLength(2)
    expect(koloft.openTitles()).toEqual(titlesOf(['while-asleep']))
  })
})

describe('the service says Koloft looks too often', () => {
  it('waits twice as long each time, at most an hour, and goes back to the pace of the owner after one good look', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mac.outside.slowsDown()
    await pass(5 * HOUR)
    expect(gapsInMinutes(mac).slice(0, 6)).toEqual([5, 10, 20, 40, 60, 60])

    mac.outside.works()
    mail.arrives('offer')
    await pass(HOUR + ONE_TICK)
    expect(koloft.openTitles()).toEqual(titlesOf(['offer']))
    await pass(10 * MINUTE)
    expect(gapsInMinutes(mac).slice(-2)).toEqual([5, 5])
    expect(koloft.inbox.all()).toHaveLength(1)
  })

  it('waits as long as the service asks when it names a time', async () => {
    const { mac } = await koloftWithOneAccount()
    mac.outside.slowsDown(90 * MINUTE)
    await nextLook()
    mac.outside.works()
    await pass(89 * MINUTE)
    expect(mac.outside.looks).toHaveLength(2)
    await pass(2 * MINUTE)
    expect(gapsInMinutes(mac)).toEqual([5, 90])
  })
})

describe('several accounts', () => {
  it('at most two are looked at at once, and the third gets its turn', async () => {
    const mac = newMac()
    const koloft = mac.openKoloft()
    const everybody = ['a@acme.test', 'b@acme.test', 'c@acme.test']
    for (const who of everybody) koloft.letIn(koloft.connect(who))
    const slow = heldBack()
    mac.outside.onLook = () => slow.wait
    await pass(UNTIL_THE_FIRST_LOOK + ONE_TICK)
    expect(mac.outside.lookingNow).toHaveLength(2)

    await slow.letGo()
    expect(mac.outside.looks.map(({ who }) => who).sort()).toEqual(everybody)
    expect(mac.outside.mostAtOnce).toBe(2)
  })

  it('two accounts that are slow at every look do not keep the others from being looked at', async () => {
    const mac = newMac()
    const koloft = mac.openKoloft()
    koloft.lookEvery(1)
    const slow = ['slow-1@acme.test', 'slow-2@acme.test']
    const others = ['c@acme.test', 'd@acme.test']
    for (const who of [...slow, ...others]) koloft.letIn(koloft.connect(who))
    mac.outside.onLook = (who) => (slow.includes(who) ? new Promise(() => {}) : undefined)
    await pass(UNTIL_THE_FIRST_LOOK)

    for (const news of ['first', 'second', 'third']) {
      for (const who of others) mac.outside.box(who).arrives(`${news}-${who}`)
      await pass(5 * MINUTE)
      for (const who of others) expect(koloft.openAbout(`${news}-${who}`)).toHaveLength(1)
    }
  })

  it('a service that lists news but hangs on each: the others still get their looks, and nothing is lost', async () => {
    const mac = newMac()
    const koloft = mac.openKoloft()
    const hanging = ['a@acme.test', 'b@acme.test']
    for (const who of [...hanging, WORK]) koloft.letIn(koloft.connect(who))
    await pass(UNTIL_THE_FIRST_LOOK)

    mac.outside.onDescribe = (id) => (id.startsWith('stuck') ? new Promise(() => {}) : undefined)
    for (const who of hanging) mac.outside.box(who).arriveMany(20, `stuck-${who}`)
    await pass(5 * MINUTE)
    mac.outside.box(WORK).arrives('quick')
    const TWO_ROUNDS_OF_ABOUT_A_MINUTE = 2 * MINUTE + 2 * ONE_TICK
    await pass(TWO_ROUNDS_OF_ABOUT_A_MINUTE)
    expect(koloft.openTitles()).toEqual(titlesOf(['quick']))

    await pass(HOUR)
    mac.outside.works()
    await pass(2 * UNTIL_THE_NEXT_LOOK)
    expect(koloft.needsYou()).toHaveLength(2 * 20 + 1)
  })

  it('one account never has two looks running, even when one takes longer than its pace', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    koloft.lookEvery(1)
    mac.outside.onDescribe = () => new Promise((resolve) => setTimeout(resolve, 19 * SECOND))
    mail.arriveMany(5)
    await pass(MINUTE)
    const looks = mac.outside.looks.length
    expect(mac.outside.described).toHaveLength(1)

    await pass(80 * SECOND)
    koloft.macWakes()
    await pass(0)
    expect(mac.outside.looks).toHaveLength(looks)
    expect(mac.outside.described).toHaveLength(5)

    await pass(MINUTE)
    expect(mac.outside.looks.length).toBeGreaterThan(looks)
    expect(koloft.needsYou()).toHaveLength(5)
  })

  it('the same thing in two accounts is two cards, each naming its account', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    koloft.letIn(koloft.connect('home@acme.test'))
    mail.arrives('party')
    mac.outside.box('home@acme.test').arrives('party')
    await nextLook()
    expect(
      koloft
        .openAbout('party')
        .map((c) => c.where.account)
        .sort()
    ).toEqual(['home@acme.test', WORK])
  })
})
