import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EmptiedInputBox, THE_BOX_SHOWS_A_KEY_WITHIN_MS } from '../../src/main/emptiedInputBox'

type Screen = () => Promise<string | undefined>

function screenLater(): { read: Screen; shows: (draft: string | undefined) => void } {
  let shows: (draft: string | undefined) => void = () => {}
  const reading = new Promise<string | undefined>((resolve) => (shows = resolve))
  return { read: () => reading, shows }
}

function ownerAtTabs() {
  const typedAt = new Map<string, number>()
  const screens = new Map<string, Screen>()
  const looked: string[] = []
  const box = new EmptiedInputBox((tab) => {
    looked.push(tab)
    return (screens.get(tab) ?? (async () => undefined))()
  })
  return {
    box,
    looked,
    typesWords: (tab: string) => typedAt.set(tab, Date.now()),
    pressesAnotherKey: (tab: string) => box.lookSoon(tab),
    screenShows: (tab: string, draft: string | undefined) => screens.set(tab, async () => draft),
    screenFailsToRead: (tab: string) =>
      screens.set(tab, async () => {
        throw new Error('screen unreadable')
      }),
    screenAnswersLater: (tab: string) => {
      const later = screenLater()
      screens.set(tab, later.read)
      return later.shows
    },
    hasUnsentWords: (tab: string) => (typedAt.get(tab) ?? 0) > box.seenAt(tab)
  }
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('words the owner typed and then erased', () => {
  it('stop counting as unsent once the box reads empty, only after the screen has had time to show the key', async () => {
    const o = ownerAtTabs()
    o.screenShows('t1', '')
    o.typesWords('t1')
    await wait(20)
    o.pressesAnotherKey('t1')

    await wait(THE_BOX_SHOWS_A_KEY_WITHIN_MS - 1)
    expect(o.looked).toEqual([])
    expect(o.hasUnsentWords('t1')).toBe(true)

    await wait(1)
    expect(o.looked).toEqual(['t1'])
    expect(o.hasUnsentWords('t1')).toBe(false)
  })

  it('still count as unsent while the box on screen still holds words', async () => {
    const o = ownerAtTabs()
    o.screenShows('t1', 'hel')
    o.typesWords('t1')
    await wait(20)
    o.pressesAnotherKey('t1')
    await wait(THE_BOX_SHOWS_A_KEY_WITHIN_MS * 2)
    expect(o.looked).toEqual(['t1'])
    expect(o.hasUnsentWords('t1')).toBe(true)
  })

  it('still count as unsent when the box cannot be found on screen, as when a dialog covers it', async () => {
    const o = ownerAtTabs()
    o.screenShows('t1', undefined)
    o.typesWords('t1')
    await wait(20)
    o.pressesAnotherKey('t1')
    await wait(THE_BOX_SHOWS_A_KEY_WITHIN_MS * 2)
    expect(o.looked).toEqual(['t1'])
    expect(o.hasUnsentWords('t1')).toBe(true)
  })

  it('still count as unsent when the screen cannot be read at all', async () => {
    const o = ownerAtTabs()
    o.screenFailsToRead('t1')
    o.typesWords('t1')
    await wait(20)
    o.pressesAnotherKey('t1')
    await wait(THE_BOX_SHOWS_A_KEY_WITHIN_MS * 2)
    expect(o.looked).toEqual(['t1'])
    expect(o.hasUnsentWords('t1')).toBe(true)
  })
})

describe('words typed again around the look', () => {
  it('words typed while the screen is being read still count as unsent, though the read comes back empty', async () => {
    const o = ownerAtTabs()
    const screenShows = o.screenAnswersLater('t1')
    o.typesWords('t1')
    await wait(20)
    o.pressesAnotherKey('t1')
    await wait(THE_BOX_SHOWS_A_KEY_WITHIN_MS)
    expect(o.looked).toEqual(['t1'])

    await wait(5)
    o.typesWords('t1')
    screenShows('')
    await wait(0)
    expect(o.hasUnsentWords('t1')).toBe(true)
  })

  it('words typed after the key but just before the look still count as unsent, though the screen has not drawn them yet', async () => {
    const o = ownerAtTabs()
    o.screenShows('t1', '')
    o.typesWords('t1')
    await wait(20)
    o.pressesAnotherKey('t1')
    await wait(THE_BOX_SHOWS_A_KEY_WITHIN_MS - 1)
    o.typesWords('t1')
    await wait(1)
    expect(o.looked).toEqual(['t1'])
    expect(o.hasUnsentWords('t1')).toBe(true)
  })
})

describe('when the box is looked at', () => {
  it('several keys in a row lead to one look, after the last of them', async () => {
    const o = ownerAtTabs()
    o.screenShows('t1', '')
    o.typesWords('t1')
    await wait(20)
    o.pressesAnotherKey('t1')
    await wait(THE_BOX_SHOWS_A_KEY_WITHIN_MS / 2)
    o.pressesAnotherKey('t1')
    await wait(THE_BOX_SHOWS_A_KEY_WITHIN_MS / 2)
    o.pressesAnotherKey('t1')

    await wait(THE_BOX_SHOWS_A_KEY_WITHIN_MS - 1)
    expect(o.looked).toEqual([])
    await wait(1)
    expect(o.looked).toEqual(['t1'])
    await wait(THE_BOX_SHOWS_A_KEY_WITHIN_MS * 4)
    expect(o.looked).toEqual(['t1'])
  })

  it('a key in one tab does not hold back the look in another tab', async () => {
    const o = ownerAtTabs()
    o.screenShows('a', '')
    o.screenShows('b', '')
    o.typesWords('a')
    o.typesWords('b')
    await wait(20)
    o.pressesAnotherKey('a')
    await wait(THE_BOX_SHOWS_A_KEY_WITHIN_MS / 2)
    o.pressesAnotherKey('b')
    await wait(THE_BOX_SHOWS_A_KEY_WITHIN_MS)
    expect(o.looked.sort()).toEqual(['a', 'b'])
    expect(o.hasUnsentWords('a')).toBe(false)
    expect(o.hasUnsentWords('b')).toBe(false)
  })
})

describe('a closed tab', () => {
  it('forgets that its box was seen empty', async () => {
    const o = ownerAtTabs()
    o.screenShows('t1', '')
    o.typesWords('t1')
    await wait(20)
    o.pressesAnotherKey('t1')
    await wait(THE_BOX_SHOWS_A_KEY_WITHIN_MS)
    expect(o.box.seenAt('t1')).toBeGreaterThan(0)

    o.box.forget('t1')
    expect(o.box.seenAt('t1')).toBe(0)
  })

  it('is not looked at once it has closed', async () => {
    const o = ownerAtTabs()
    o.screenShows('t1', '')
    o.typesWords('t1')
    await wait(20)
    o.pressesAnotherKey('t1')
    o.box.forget('t1')
    await wait(THE_BOX_SHOWS_A_KEY_WITHIN_MS * 2)
    expect(o.looked).toEqual([])
    expect(o.box.seenAt('t1')).toBe(0)
  })

  it('keeps nothing from a look that was still reading its screen when it closed', async () => {
    const o = ownerAtTabs()
    const screenShows = o.screenAnswersLater('t1')
    o.typesWords('t1')
    await wait(20)
    o.pressesAnotherKey('t1')
    await wait(THE_BOX_SHOWS_A_KEY_WITHIN_MS)
    expect(o.looked).toEqual(['t1'])

    o.box.forget('t1')
    screenShows('')
    await wait(0)
    expect(o.box.seenAt('t1')).toBe(0)
  })
})
