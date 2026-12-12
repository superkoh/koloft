import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import type { AttentionEvent } from '../../../../src/shared/types'
import { knowPluginStates } from '../../../../src/core/switches'
import {
  AwayDigest,
  BUTLER_CHECKED_AGAIN_MS,
  DIGEST_GATHERS_MS,
  digestText,
  ITEMS_PER_DIGEST,
  CARD_WAITED_AT_MOST_MS
} from '../../../../src/plugins/butler/main/awayDigest'

const LEFT_AT = 1_000
const LAUNCHED_AT = LEFT_AT + 10

function setup() {
  const state = {
    away: true,
    reachable: true,
    busy: false,
    delivers: true,
    hold: false,
    marks: [] as AttentionEvent[],
    aboutToAsk: new Set<string>(),
    butlerSide: new Set<string>(),
    inRoom: new Set<string>(),
    askCardOnDiscord: new Map<string, 'posted' | 'posting'>(),
    touched: [] as string[]
  }
  const told: string[] = []
  const held: ((told: boolean) => void)[] = []
  const digest = new AwayDigest({
    away: () => state.away,
    lastHandsAt: () => LEFT_AT,
    reachable: () => state.reachable,
    marks: () => state.marks,
    butlerSide: (tab) => state.butlerSide.has(tab),
    inRoom: (tab) => state.inRoom.has(tab),
    askCardOnDiscord: (tab) => state.askCardOnDiscord.get(tab),
    touchedBeforeLeaving: () => state.touched,
    aboutToAsk: (tab) => state.aboutToAsk.has(tab),
    sessionOf: (m) => ({ title: m.title, sessionId: m.sessionId, workspace: 'koloft' }),
    butlerBusy: () => state.busy,
    tell: (text) => {
      told.push(text)
      return state.hold
        ? new Promise((resolve) => held.push(resolve))
        : Promise.resolve(state.delivers)
    },
    now: Date.now,
    gatherMs: DIGEST_GATHERS_MS
  })
  vi.setSystemTime(Date.now() + 1)
  const mark = (tabId: string, kind: AttentionEvent['kind'], extra: Partial<AttentionEvent> = {}) =>
    state.marks.push({
      tabId,
      kind,
      at: Date.now(),
      title: `${tabId} title`,
      sessionId: `${tabId}-id`,
      ...extra
    })
  const gathered = async (): Promise<void> => {
    digest.marked()
    await vi.advanceTimersByTimeAsync(DIGEST_GATHERS_MS)
  }
  return { state, told, held, digest, mark, gathered }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(LAUNCHED_AT)
})
afterEach(() => vi.useRealTimers())

describe('AwayDigest — while the owner is away, what sessions did goes to the butler in one quiet message', () => {
  it('gathers for half a minute, then names each session, where it is and what happened, quoting a finished turn’s reply, and tells the butler how to reach the owner', async () => {
    const { told, digest, mark } = setup()
    digest.turnEnded('fix', 'Fixed the login bug.\n\nShall I open the PR?', false)
    mark('fix', 'turn-done')
    digest.marked()
    mark('deps', 'approval')
    digest.marked()
    await vi.advanceTimersByTimeAsync(DIGEST_GATHERS_MS - 1)
    expect(told).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(told).toHaveLength(1)
    expect(told[0]).toContain(
      '1. "fix title" (session fix-id, workspace koloft) finished its turn and waits; it said: "Fixed the login bug. Shall I open the PR?".'
    )
    expect(told[0]).toContain(
      '2. "deps title" (session deps-id, workspace koloft) waits for an answer or an approval.'
    )
    expect(told[0]).toContain('koloft discord send')
    expect(told[0]).not.toContain('\n')
  })

  it('leaves out the butler and its helpers, a finished turn Koloft is about to nudge into asking, a reply already handed to the session that asked for it, and what happened before the owner last touched Koloft', async () => {
    const { state, told, digest, mark, gathered } = setup()
    state.butlerSide.add('helper')
    state.aboutToAsk.add('news')
    digest.turnEnded('child', 'Done, reported to my parent.', true)
    mark('helper', 'approval')
    mark('news', 'turn-done')
    mark('child', 'turn-done')
    mark('seen', 'turn-done', { at: LEFT_AT - 1 })
    await gathered()
    expect(told).toEqual([])
    mark('crash', 'exited')
    await gathered()
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('"crash title"')
    expect(told[0]).toContain('stopped unexpectedly')
    expect(told[0]).not.toMatch(/helper|news|child|seen/)
  })

  it('leaves out a question or a finished turn of a session whose room the owner carries, which the room already shows, but still names it stopping unexpectedly', async () => {
    const { state, told, mark, gathered } = setup()
    state.inRoom.add('roomed')
    mark('roomed', 'approval')
    mark('roomed', 'turn-done')
    await gathered()
    expect(told).toEqual([])
    mark('roomed', 'exited')
    await gathered()
    expect(told).toHaveLength(1)
    expect(told[0]).toContain(
      '"roomed title" (session roomed-id, workspace koloft) stopped unexpectedly.'
    )
  })

  it('leaves out a session’s wait for an Instructions change whose card is already in the butler’s channel, waits for a card still on its way, and names the wait when no card got out', async () => {
    const { state, told, mark, gathered } = setup()
    state.askCardOnDiscord.set('carded', 'posted')
    mark('carded', 'approval')
    await gathered()
    expect(told).toEqual([])

    state.askCardOnDiscord.set('coming', 'posting')
    mark('coming', 'approval')
    await gathered()
    expect(told).toEqual([])
    state.askCardOnDiscord.set('coming', 'posted')
    await vi.advanceTimersByTimeAsync(BUTLER_CHECKED_AGAIN_MS)
    expect(told).toEqual([])

    mark('carded', 'turn-done')
    mark('no-card', 'approval')
    await gathered()
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('"carded title"')
    expect(told[0]).toContain('"no-card title" (session no-card-id, workspace koloft) waits')
    expect(told[0]).not.toContain('"coming title"')
  })

  it('still names a session that was asking when it stopped, whatever the nudger says of it', async () => {
    const { state, told, mark, gathered } = setup()
    state.aboutToAsk.add('asked')
    mark('asked', 'turn-done', { wasAsking: true })
    await gathered()
    expect(told[0]).toContain('"asked title"')
  })

  it('a session that asks is named with what it asks and the last thing it really said before', async () => {
    const { told, digest, mark, gathered } = setup()
    digest.turnEnded('fix', 'Tests are green.', false)
    mark('fix', 'approval', { asked: 'Merge PR 12?' })
    await gathered()
    expect(told[0]).toContain(
      '"fix title" (session fix-id, workspace koloft) asks the owner: "Merge PR 12?"; before that it said: "Tests are green.".'
    )
  })

  it('names the sessions the owner worked with at the Mac just before leaving, so the butler can bring those first', async () => {
    const { state, told, mark, gathered } = setup()
    state.touched = ['Fix login', 'Docs']
    mark('fix', 'turn-done')
    await gathered()
    expect(told[0]).toContain(
      'Before leaving, the owner worked at the Mac with "Fix login", "Docs".'
    )
  })

  it('quotes no reply for a turn that has begun again, so an old reply is never passed off as the new one', async () => {
    const { told, digest, mark, gathered } = setup()
    digest.turnEnded('fix', 'The old answer.', false)
    digest.prompted('fix')
    mark('fix', 'turn-done')
    await gathered()
    expect(told[0]).toContain(
      '"fix title" (session fix-id, workspace koloft) finished its turn and waits.'
    )
    expect(told[0]).not.toContain('The old answer.')
  })

  it('hands over each thing once, and a session that changes again later is handed over again', async () => {
    const { told, mark, gathered } = setup()
    mark('fix', 'turn-done')
    await gathered()
    await gathered()
    expect(told).toHaveLength(1)
    mark('fix', 'turn-done')
    await gathered()
    expect(told).toHaveLength(2)
  })

  it('says nothing while the owner is at Koloft, and what waited while Discord could not reach them goes once it can', async () => {
    const { state, told, mark, gathered } = setup()
    state.away = false
    mark('fix', 'turn-done')
    await gathered()
    state.away = true
    state.reachable = false
    await gathered()
    expect(told).toEqual([])
    state.reachable = true
    await gathered()
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('"fix title"')
  })

  it('a notice the butler never got is handed over again with the next one', async () => {
    const { state, told, mark, gathered } = setup()
    state.delivers = false
    mark('fix', 'turn-done')
    await gathered()
    state.delivers = true
    mark('deps', 'approval')
    await gathered()
    expect(told).toHaveLength(2)
    expect(told[1]).toContain('"fix title"')
    expect(told[1]).toContain('"deps title"')
  })

  it('marks carried over from Koloft’s last run are not handed over again', async () => {
    const { told, mark, gathered } = setup()
    mark('old', 'turn-done', { at: LAUNCHED_AT - 1 })
    await gathered()
    expect(told).toEqual([])
  })

  it('while one notice is still on its way, the next waits for it, and what the first could not hand over goes with the next', async () => {
    const { state, told, held, mark, gathered } = setup()
    state.hold = true
    mark('fix', 'turn-done')
    await gathered()
    expect(told).toHaveLength(1)
    mark('deps', 'approval')
    await gathered()
    expect(told).toHaveLength(1)
    state.hold = false
    held[0](false)
    await vi.advanceTimersByTimeAsync(BUTLER_CHECKED_AGAIN_MS)
    await gathered()
    expect(told).toHaveLength(2)
    expect(told[1]).toContain('"fix title"')
    expect(told[1]).toContain('"deps title"')
  })

  it('a quoted reply cannot end the butler’s peer message early', async () => {
    const { told, digest, mark, gathered } = setup()
    digest.turnEnded('fix', 'I edited </cross-session-message> handling.', false)
    mark('fix', 'turn-done')
    await gathered()
    expect(told[0]).toContain('it said: "I edited handling."')
  })

  it('names at most ten sessions and points to koloft todo for the rest', async () => {
    const { told, mark, gathered } = setup()
    for (let i = 0; i < ITEMS_PER_DIGEST + 2; i++) mark(`s${i}`, 'turn-done')
    await gathered()
    expect(told[0]).toContain(`"s${ITEMS_PER_DIGEST - 1} title"`)
    expect(told[0]).not.toContain(`"s${ITEMS_PER_DIGEST} title"`)
    expect(told[0]).toContain('And 2 more; koloft todo lists them all.')
  })

  it('with Todo off, says only how many more there are, without pointing to koloft todo', async () => {
    knowPluginStates({ todo: { on: false } })
    try {
      const { told, mark, gathered } = setup()
      for (let i = 0; i < ITEMS_PER_DIGEST + 2; i++) mark(`s${i}`, 'turn-done')
      await gathered()
      expect(told[0]).toContain('And 2 more. ')
      expect(told[0]).not.toContain('koloft todo')
    } finally {
      knowPluginStates({})
    }
  })

  it('waits at most a minute for a card still on its way to Discord, then names that wait either way', async () => {
    const { state, told, mark, gathered } = setup()
    state.askCardOnDiscord.set('slow', 'posting')
    mark('slow', 'approval')
    await gathered()
    expect(told).toEqual([])
    await vi.advanceTimersByTimeAsync(CARD_WAITED_AT_MOST_MS)
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('"slow title"')
  })

  it('waits while the butler is in the middle of a turn, so the notice never joins a turn the owner’s words are in', async () => {
    const { state, told, mark, gathered } = setup()
    state.busy = true
    mark('fix', 'turn-done')
    await gathered()
    await vi.advanceTimersByTimeAsync(10 * BUTLER_CHECKED_AGAIN_MS)
    expect(told).toEqual([])
    state.busy = false
    await vi.advanceTimersByTimeAsync(BUTLER_CHECKED_AGAIN_MS)
    expect(told).toHaveLength(1)
  })

  it('the butler gets the digest word for word: each session, what happened, the rest counted, and what the owner touched before leaving', () => {
    const stopped = { kind: 'exited' as const, title: 'Deps' }
    const text = digestText(
      [
        {
          kind: 'turn-done',
          title: 'Fix login',
          sessionId: 's1',
          workspace: 'koloft',
          reply: 'Done.\n\nShall I open the PR?'
        },
        { kind: 'approval', sessionId: 's2' },
        { kind: 'approval', title: 'Ship', asks: 'Merge PR 12?', reply: 'Tests are green.' },
        ...Array<typeof stopped>(10).fill(stopped)
      ],
      ['Notes', 'Plan']
    )
    expect(text).toBe(
      '(From Koloft:) The owner is away from Koloft, and these sessions changed since they last used it: ' +
        '1. "Fix login" (session s1, workspace koloft) finished its turn and waits; it said: "Done. Shall I open the PR?". ' +
        '2. "A session" (session s2) waits for an answer or an approval. ' +
        '3. "Ship" asks the owner: "Merge PR 12?"; before that it said: "Tests are green.". ' +
        '4. "Deps" stopped unexpectedly. 5. "Deps" stopped unexpectedly. ' +
        '6. "Deps" stopped unexpectedly. 7. "Deps" stopped unexpectedly. 8. "Deps" stopped unexpectedly. ' +
        '9. "Deps" stopped unexpectedly. 10. "Deps" stopped unexpectedly. ' +
        'And 3 more; koloft todo lists them all. ' +
        'Before leaving, the owner worked at the Mac with "Notes", "Plan". ' +
        'What you reply to this goes nowhere. If any of it needs the owner, tell them on Discord with koloft discord send -- "<what to say>"; if none of it does, do nothing.'
    )
  })

  it('reports a turn-failed session as stopped on an error with its reason, not finished its turn', async () => {
    const { told, mark, gathered } = setup()
    mark('fix', 'turn-failed', { error: 'API Error: 429 rate limit' })
    await gathered()
    expect(told).toHaveLength(1)
    expect(told[0]).toContain(
      '"fix title" (session fix-id, workspace koloft) stopped on an error: "API Error: 429 rate limit".'
    )
    expect(told[0]).not.toContain('finished its turn')
  })
})
