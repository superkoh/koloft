import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  A_SETTING_OF_THE_SERVICE,
  HOUR,
  MINUTE,
  SECOND,
  UNTIL_THE_FIRST_LOOK,
  UNTIL_THE_NEXT_LOOK,
  heldBack,
  koloftWithOneAccount,
  newMac,
  nextLook,
  pass,
  type Mac,
  type OneAccount
} from './helpers/inboxLine'

const ONE_TICK = 15 * SECOND

const gapsInMinutes = (mac: Mac): number[] =>
  mac.outside.looks.slice(1).map(({ at }, i) => Math.round((at - mac.outside.looks[i].at) / MINUTE))

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('when an account is looked at', () => {
  it('about 5 seconds after Koloft opens, then every 5 minutes', async () => {
    const { mac } = await koloftWithOneAccount()
    expect(mac.outside.looks).toHaveLength(1)
    await pass(17 * MINUTE)
    expect(gapsInMinutes(mac)).toEqual([5, 5, 5])
  })

  it('at once when the Mac wakes up', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    await pass(MINUTE)
    mail.arrives('while-asleep')
    koloft.macWakes()
    await pass(0)
    expect(mac.outside.looks).toHaveLength(2)
    expect(koloft.waitingIds()).toEqual(['while-asleep'])
  })

  it('at once when the owner changes a setting of the service, whose cards then follow it, and not for any other setting', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('offer')
    await nextLook()
    const looks = mac.outside.looks.length
    mail.arrives('new')
    koloft.savesSettings('theme', 'inbox')
    await pass(0)
    expect(mac.outside.looks).toHaveLength(looks)

    koloft.savesSettings('theme', A_SETTING_OF_THE_SERVICE)
    await pass(0)
    expect(mac.outside.looks).toHaveLength(looks + 1)
    expect(koloft.waitingIds().sort()).toEqual(['new', 'offer'])

    mac.serviceOn = false
    koloft.savesSettings(A_SETTING_OF_THE_SERVICE)
    await pass(0)
    expect(koloft.waitingIds()).toEqual([])
    expect(koloft.done()).toEqual([])
  })

  it('never twice at the same time, also when the Mac wakes in the middle of a slow look', async () => {
    const { mac, koloft } = await koloftWithOneAccount()
    const slow = heldBack()
    mac.outside.onLook = () => slow.wait
    await nextLook()
    koloft.macWakes()
    await pass(ONE_TICK)
    expect(mac.outside.lookingNow).toBe(1)
    expect(mac.outside.looks).toHaveLength(2)
  })
})

describe('an account whose sign-in expired is signed in again', () => {
  const signInExpiresFor = async (ms: number, { mac, koloft, work }: OneAccount): Promise<void> => {
    koloft.theSignInNowIs('expired', work)
    const looks = mac.outside.looks.length
    await pass(ms)
    expect(mac.outside.looks).toHaveLength(looks)
    koloft.theSignInNowIs('ok', work)
  }

  it('it is looked at right away, however rarely the owner wants to check for news', async () => {
    const all = await koloftWithOneAccount({ before: (mac) => (mac.looksEveryMin = 60) })
    await pass(10 * MINUTE)
    all.mail.arrives('while-signed-out')
    await signInExpiresFor(10 * MINUTE, all)
    await pass(ONE_TICK)
    expect(all.koloft.waitingIds()).toEqual(['while-signed-out'])
    await pass(59 * MINUTE)
    expect(all.mac.outside.looks).toHaveLength(2)
  })

  it('a service that asked for a pause is still left alone until it is over', async () => {
    const all = await koloftWithOneAccount()
    all.mac.outside.slowsDown(90 * MINUTE)
    await nextLook()
    all.mac.outside.works()
    await signInExpiresFor(10 * MINUTE, all)
    await pass(79 * MINUTE)
    expect(all.mac.outside.looks).toHaveLength(2)
    await pass(2 * MINUTE)
    expect(gapsInMinutes(all.mac)).toEqual([5, 90])
  })
})

describe('the service asks Koloft to slow down', () => {
  it('waits twice as long each time, at most an hour, and goes back to 5 minutes after one good look', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mac.outside.slowsDown()
    await pass(5 * HOUR)
    expect(gapsInMinutes(mac).slice(0, 6)).toEqual([5, 10, 20, 40, 60, 60])

    mac.outside.works()
    mail.arrives('offer')
    await pass(HOUR + ONE_TICK)
    expect(koloft.waitingIds()).toEqual(['offer'])
    await pass(10 * MINUTE)
    expect(gapsInMinutes(mac).slice(-2)).toEqual([5, 5])
    expect(koloft.inbox.all()).toHaveLength(1)
  })

  it('waits as long as the service asks when it names a time, also when the Mac wakes meanwhile', async () => {
    const { mac, koloft } = await koloftWithOneAccount()
    mac.outside.slowsDown(90 * MINUTE)
    await nextLook()
    mac.outside.works()
    await pass(MINUTE)
    koloft.macWakes()
    await pass(88 * MINUTE)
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
    for (const who of everybody) koloft.connect(who)
    const slow = heldBack()
    mac.outside.onLook = () => slow.wait
    await pass(UNTIL_THE_FIRST_LOOK + ONE_TICK)
    expect(mac.outside.lookingNow).toBe(2)

    await slow.letGo()
    expect(mac.outside.looks.map(({ who }) => who).sort()).toEqual(everybody)
    expect(mac.outside.mostAtOnce).toBe(2)
  })

  it('two that never answer do not keep the others from being looked at', async () => {
    const mac = newMac()
    const koloft = mac.openKoloft()
    const stuck = ['stuck-1@acme.test', 'stuck-2@acme.test']
    const others = ['c@acme.test', 'd@acme.test']
    for (const who of [...stuck, ...others]) koloft.connect(who)
    mac.outside.onLook = (who) => (stuck.includes(who) ? new Promise(() => {}) : undefined)
    await pass(UNTIL_THE_FIRST_LOOK)

    for (const round of ['first', 'second', 'third']) {
      for (const who of others) mac.outside.box(who).arrives(`${round}:${who}`)
      await pass(UNTIL_THE_NEXT_LOOK + 2 * MINUTE)
      for (const who of others) expect(koloft.waitingIds()).toContain(`${round}:${who}`)
    }
  })
})
