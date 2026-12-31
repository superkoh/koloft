import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AttentionEvent } from '../../../../src/shared/types'
import {
  AwayRooms,
  CARD_WAITED_AT_MOST_MS,
  LOOKED_AGAIN_AFTER_MS,
  ROOM_TRIED_AT_MOST,
  stoppedWithNoRoom,
  waitsAtTheMac,
  type AwayRoomsDeps
} from '../../../../src/plugins/discord/main/awayRooms'

const LEFT_AT = 1_000

function made(over: Partial<AwayRoomsDeps> = {}): {
  awayRooms: AwayRooms
  marks: AttentionEvent[]
  opened: string[]
  lobby: string[]
  looked(): void
} {
  const marks: AttentionEvent[] = []
  const opened: string[] = []
  const lobby: string[] = []
  vi.setSystemTime(0)
  const awayRooms = new AwayRooms({
    away: () => true,
    lastHandsAt: () => LEFT_AT,
    reachable: () => true,
    marks: () => marks,
    butlerSide: () => false,
    inRoom: (tabId) => opened.includes(tabId),
    asksInItsOwnDialog: () => true,
    askCardOnDiscord: () => undefined,
    openRoom: async (tabId) => void opened.push(tabId),
    sayInLobby: (text) => void lobby.push(text),
    nameOf: (mark) => `session ${mark.tabId}`,
    now: () => Date.now(),
    lookedAgainAfterMs: LOOKED_AGAIN_AFTER_MS,
    ...over
  })
  const looked = (): void => {
    awayRooms.marked()
    vi.advanceTimersByTime(LOOKED_AGAIN_AFTER_MS)
  }
  return { awayRooms, marks, opened, lobby, looked }
}

const mark = (over: Partial<AttentionEvent> = {}): AttentionEvent => ({
  tabId: 't1',
  kind: 'approval',
  at: LEFT_AT + 1,
  ...over
})

describe('what reaches the phone of an owner who is away, with no butler woken', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('a session that still asks the owner a moment later, or whose turn failed, gets a room of its own, once', () => {
    for (const news of [
      mark(),
      mark({ kind: 'turn-failed' }),
      mark({ kind: 'turn-done', wasAsking: true })
    ]) {
      const { awayRooms, marks, opened, lobby, looked } = made()
      marks.push(news)
      awayRooms.marked()
      expect(opened).toEqual([])
      looked()
      looked()
      expect(opened).toEqual(['t1'])
      expect(lobby).toEqual([])
    }
  })

  it('a question answered before Koloft looks again opens no room', () => {
    const { awayRooms, marks, opened } = made()
    marks.push(mark())
    awayRooms.marked()
    marks.length = 0
    vi.advanceTimersByTime(LOOKED_AGAIN_AFTER_MS)
    expect(opened).toEqual([])
  })

  it('a turn that only finished sends nothing', () => {
    const { marks, opened, lobby, looked } = made()
    marks.push(mark({ kind: 'turn-done' }))
    looked()
    expect(opened).toEqual([])
    expect(lobby).toEqual([])
  })

  it('a session with no room that stopped unexpectedly is one line in the butler’s channel; several that stopped within the same moment, though marked one after another, are one line naming each; one that had a room, which said so itself, is none', () => {
    const { marks, opened, lobby, looked } = made()
    marks.push(mark({ kind: 'exited' }))
    looked()
    looked()
    expect(opened).toEqual([])
    expect(lobby).toEqual([stoppedWithNoRoom(['session t1'])])

    const several = made()
    for (const tabId of ['t1', 't2', 't3']) {
      several.marks.push(mark({ tabId, kind: 'exited' }))
      several.awayRooms.marked()
      vi.advanceTimersByTime(1)
    }
    several.looked()
    several.looked()
    expect(several.lobby).toEqual([
      '⚠ 3 sessions stopped unexpectedly: **session t1**, **session t2**, **session t3**.'
    ])

    let roomed = true
    const had = made({ inRoom: () => roomed })
    had.awayRooms.tabExited('t1')
    roomed = false
    had.marks.push(mark({ kind: 'exited' }))
    had.looked()
    expect(had.lobby).toEqual([])
  })

  it('what waits on the owner outside the agent’s own dialog, with no card on Discord, is one line in the butler’s channel with what it asked', () => {
    const { marks, opened, lobby, looked } = made({ asksInItsOwnDialog: () => false })
    marks.push(mark({ asked: 'a page wants the camera' }))
    looked()
    expect(opened).toEqual([])
    expect(lobby).toEqual([waitsAtTheMac('session t1', 'a page wants the camera')])
  })

  it('nothing is sent while the owner is at the Mac or Discord is not reachable, nor for what happened before the owner left', () => {
    for (const over of [{ away: () => false }, { reachable: () => false }] as const) {
      const { marks, opened, looked } = made(over)
      marks.push(mark())
      looked()
      expect(opened).toEqual([])
    }
    const { marks, opened, looked } = made()
    marks.push(mark({ at: LEFT_AT }))
    looked()
    expect(opened).toEqual([])
  })

  it('the butler’s side, a session that has a room, and an ask whose card is already on Discord are left alone', () => {
    const leftAlone: Partial<AwayRoomsDeps>[] = [
      { butlerSide: () => true },
      { inRoom: () => true },
      { askCardOnDiscord: () => 'posted' }
    ]
    for (const over of leftAlone) {
      const { marks, opened, lobby, looked } = made(over)
      marks.push(mark())
      looked()
      expect(opened).toEqual([])
      expect(lobby).toEqual([])
    }
  })

  it('an ask whose card is on its way to Discord is looked at again, and gets no room once the card is there', () => {
    let card: 'posting' | 'posted' = 'posting'
    const { marks, opened, looked } = made({ askCardOnDiscord: () => card })
    marks.push(mark())
    looked()
    expect(opened).toEqual([])
    card = 'posted'
    vi.advanceTimersByTime(LOOKED_AGAIN_AFTER_MS)
    expect(opened).toEqual([])
  })

  it('an ask whose card never arrives gets a room after the longest wait', () => {
    const { marks, opened, looked } = made({ askCardOnDiscord: () => 'posting' })
    marks.push(mark())
    looked()
    vi.advanceTimersByTime(CARD_WAITED_AT_MOST_MS - 2 * LOOKED_AGAIN_AFTER_MS)
    expect(opened).toEqual([])
    vi.advanceTimersByTime(LOOKED_AGAIN_AFTER_MS)
    expect(opened).toEqual(['t1'])
  })

  it('a room that could not be opened is tried again when Koloft next looks, a few times at most, and then it is one line in the butler’s channel', async () => {
    let tries = 0
    const { marks, lobby, looked } = made({
      openRoom: async () => {
        tries++
        throw new Error('Discord said no')
      }
    })
    marks.push(mark({ asked: 'Which plan?' }))
    for (let look = 0; look < ROOM_TRIED_AT_MOST + 2; look++) {
      looked()
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(tries).toBe(ROOM_TRIED_AT_MOST)
    expect(lobby).toEqual([waitsAtTheMac('session t1', 'Which plan?')])
  })

  it('each session gets its own moment before Koloft acts: one that asks just before Koloft looks at another is left for the next look', () => {
    const { awayRooms, marks, opened } = made()
    marks.push(mark())
    awayRooms.marked()
    vi.advanceTimersByTime(LOOKED_AGAIN_AFTER_MS - 1)
    marks.push(mark({ tabId: 't2' }))
    awayRooms.marked()
    vi.advanceTimersByTime(1)
    expect(opened).toEqual(['t1'])
    vi.advanceTimersByTime(LOOKED_AGAIN_AFTER_MS)
    expect(opened).toEqual(['t1', 't2'])
  })

  it('a session told of for a page that waits still gets a room when it then asks in its own dialog', () => {
    let ownDialog = false
    const { marks, opened, lobby, looked } = made({ asksInItsOwnDialog: () => ownDialog })
    marks.push(mark())
    looked()
    expect(lobby).toHaveLength(1)
    ownDialog = true
    looked()
    expect(opened).toEqual(['t1'])
  })
})
