import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AttentionEvent } from '../../../../src/shared/types'
import {
  AwayRooms,
  CARD_CHECKED_AGAIN_MS,
  CARD_WAITED_AT_MOST_MS,
  stoppedWithNoRoom,
  type AwayRoomsDeps
} from '../../../../src/plugins/discord/main/awayRooms'

const LEFT_AT = 1_000

function made(over: Partial<AwayRoomsDeps> = {}): {
  awayRooms: AwayRooms
  marks: AttentionEvent[]
  opened: string[]
  lobby: string[]
} {
  const marks: AttentionEvent[] = []
  const opened: string[] = []
  const lobby: string[] = []
  const awayRooms = new AwayRooms({
    away: () => true,
    lastHandsAt: () => LEFT_AT,
    reachable: () => true,
    marks: () => marks,
    butlerSide: () => false,
    inRoom: (tabId) => opened.includes(tabId),
    askCardOnDiscord: () => undefined,
    openRoom: async (tabId) => void opened.push(tabId),
    sayInLobby: (text) => void lobby.push(text),
    nameOf: (mark) => `session ${mark.tabId}`,
    now: () => Date.now(),
    ...over
  })
  return { awayRooms, marks, opened, lobby }
}

const mark = (over: Partial<AttentionEvent> = {}): AttentionEvent => ({
  tabId: 't1',
  kind: 'approval',
  at: LEFT_AT + 1,
  ...over
})

describe('what reaches the phone of an owner who is away, with no butler woken', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
  })
  afterEach(() => vi.useRealTimers())

  it('a session that asks the owner, or whose turn failed, gets a room of its own, once', () => {
    for (const news of [
      mark(),
      mark({ kind: 'turn-failed' }),
      mark({ kind: 'turn-done', wasAsking: true })
    ]) {
      const { awayRooms, marks, opened, lobby } = made()
      marks.push(news)
      awayRooms.marked()
      awayRooms.marked()
      expect(opened).toEqual(['t1'])
      expect(lobby).toEqual([])
    }
  })

  it('a turn that only finished sends nothing', () => {
    const { awayRooms, marks, opened, lobby } = made()
    marks.push(mark({ kind: 'turn-done' }))
    awayRooms.marked()
    expect(opened).toEqual([])
    expect(lobby).toEqual([])
  })

  it('a session that stopped unexpectedly is one line in the butler’s channel, and no room', () => {
    const { awayRooms, marks, opened, lobby } = made()
    marks.push(mark({ kind: 'exited' }))
    awayRooms.marked()
    awayRooms.marked()
    expect(opened).toEqual([])
    expect(lobby).toEqual([stoppedWithNoRoom('session t1')])
  })

  it('nothing is sent while the owner is at the Mac or Discord is not reachable, nor for what happened before the owner left', () => {
    for (const over of [{ away: () => false }, { reachable: () => false }] as const) {
      const { awayRooms, marks, opened } = made(over)
      marks.push(mark())
      awayRooms.marked()
      expect(opened).toEqual([])
    }
    const { awayRooms, marks, opened } = made()
    marks.push(mark({ at: LEFT_AT }))
    awayRooms.marked()
    expect(opened).toEqual([])
  })

  it('the butler’s side, a session that has a room, and an ask whose card is already on Discord are left alone', () => {
    const leftAlone: Partial<AwayRoomsDeps>[] = [
      { butlerSide: () => true },
      { inRoom: () => true },
      { askCardOnDiscord: () => 'posted' }
    ]
    for (const over of leftAlone) {
      const { awayRooms, marks, opened } = made(over)
      marks.push(mark())
      awayRooms.marked()
      expect(opened).toEqual([])
    }
  })

  it('an ask whose card is on its way to Discord is looked at again, and gets no room once the card is there', () => {
    let card: 'posting' | 'posted' = 'posting'
    const { awayRooms, marks, opened } = made({ askCardOnDiscord: () => card })
    marks.push(mark())
    awayRooms.marked()
    expect(opened).toEqual([])
    card = 'posted'
    vi.advanceTimersByTime(CARD_CHECKED_AGAIN_MS)
    expect(opened).toEqual([])
  })

  it('an ask whose card never arrives gets a room after the longest wait', () => {
    const { awayRooms, marks, opened } = made({ askCardOnDiscord: () => 'posting' })
    marks.push(mark())
    awayRooms.marked()
    vi.advanceTimersByTime(CARD_WAITED_AT_MOST_MS - CARD_CHECKED_AGAIN_MS)
    expect(opened).toEqual([])
    vi.advanceTimersByTime(CARD_CHECKED_AGAIN_MS)
    expect(opened).toEqual(['t1'])
  })

  it('a room that could not be opened is not tried again for the same ask', async () => {
    let tries = 0
    const { awayRooms, marks } = made({
      openRoom: async () => {
        tries++
        throw new Error('Discord said no')
      }
    })
    marks.push(mark())
    awayRooms.marked()
    await Promise.resolve()
    awayRooms.marked()
    expect(tries).toBe(1)
  })
})
