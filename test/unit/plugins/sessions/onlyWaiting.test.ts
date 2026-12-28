import { describe, it, expect } from 'vitest'
import {
  OnlyWaiting,
  TOLD_AGAIN_AFTER_A_FAILED_TELL_MS,
  TRIES_BEFORE_IT_GIVES_UP
} from '../../../../src/plugins/sessions/main/onlyWaiting'
import type { BackgroundItem } from '../../../../src/shared/types'

const waits = (id: string, quietMs = 30 * 60_000): BackgroundItem => ({
  id,
  kind: 'command',
  label: `until [ -f ${id} ]; do sleep 15; done`,
  state: 'working',
  quietMs
})
const busy = (id: string): BackgroundItem => ({
  id,
  kind: 'command',
  label: 'npm test',
  state: 'working'
})

function world(background: BackgroundItem[]) {
  const state = {
    now: 1_000,
    background,
    held: true,
    turnOver: true,
    unsentWords: false,
    messageOnItsWay: false,
    takesWhatItIsTold: true
  }
  const told: [string, string][] = []
  const toldToCheck = new Set<string>()
  let answer: () => void = () => {}
  const onlyWaiting = new OnlyWaiting({
    now: () => state.now,
    tabs: () => [{ tabId: 't1', background: state.background }],
    heldOnlyByItsBackground: () => state.held,
    turnOverAndNotAsking: () => state.turnOver,
    ownerHasUnsentWords: () => state.unsentWords,
    aMessageIsOnItsWay: () => state.messageOnItsWay,
    wasToldToCheck: (tabId, id) => toldToCheck.has(`${tabId}:${id}`),
    toldToCheck: (tabId, ids) => ids.forEach((id) => toldToCheck.add(`${tabId}:${id}`)),
    tell: (tabId, text) => {
      told.push([tabId, text])
      return new Promise((r) => (answer = () => r(state.takesWhatItIsTold)))
    },
    note: () => {}
  })
  const theTellAnswered = async (): Promise<void> => {
    answer()
    await new Promise((r) => setTimeout(r, 0))
  }
  return { state, told, toldToCheck, onlyWaiting, theTellAnswered }
}

describe('OnlyWaiting — a session held only by commands that just wait is told, once, to check them', () => {
  it('names each command that only waits, and none that works, in one message that says how long the most recent of them has been quiet', async () => {
    const { told, onlyWaiting, theTellAnswered } = world([
      waits('b1', 13 * 3600_000),
      busy('b2'),
      waits('b3', 42 * 60_000)
    ])
    onlyWaiting.check()
    await theTellAnswered()
    expect(told).toHaveLength(1)
    expect(told[0][1]).toContain('- b1 · until [ -f b1 ]; do sleep 15; done')
    expect(told[0][1]).toContain('- b3 · until [ -f b3 ]; do sleep 15; done')
    expect(told[0][1]).not.toContain('b2')
    expect(told[0][1]).toContain('printed nothing for 42 minutes')
  })

  it('tells each command once: not again while the telling is on its way, nor after it arrived', async () => {
    const { told, toldToCheck, onlyWaiting, theTellAnswered } = world([waits('b1')])
    onlyWaiting.check()
    onlyWaiting.check()
    expect(told).toHaveLength(1)
    await theTellAnswered()
    expect([...toldToCheck]).toEqual(['t1:b1'])
    onlyWaiting.check()
    expect(told).toHaveLength(1)
  })

  it('a command that only began waiting later gets its own telling', async () => {
    const w = world([waits('b1')])
    w.onlyWaiting.check()
    await w.theTellAnswered()
    w.state.background = [waits('b1'), waits('b4')]
    w.onlyWaiting.check()
    expect(w.told).toHaveLength(2)
    expect(w.told[1][1]).toContain('- b4 ·')
    expect(w.told[1][1]).not.toContain('- b1 ·')
  })

  it('waits while the session works or asks, while the owner has words unsent, or while another message is on its way; then tells', () => {
    const { state, told, onlyWaiting } = world([waits('b1')])
    state.held = false
    onlyWaiting.check()
    state.held = true
    state.unsentWords = true
    onlyWaiting.check()
    state.unsentWords = false
    state.messageOnItsWay = true
    onlyWaiting.check()
    expect(told).toEqual([])
    state.messageOnItsWay = false
    onlyWaiting.check()
    expect(told).toHaveLength(1)
  })

  it('a telling that did not arrive leaves the command untold, and it is tried again only after a long pause, not at every check', async () => {
    const { state, told, toldToCheck, onlyWaiting, theTellAnswered } = world([waits('b1')])
    state.takesWhatItIsTold = false
    onlyWaiting.check()
    await theTellAnswered()
    expect(toldToCheck.size).toBe(0)
    state.takesWhatItIsTold = true
    state.now += TOLD_AGAIN_AFTER_A_FAILED_TELL_MS - 1
    onlyWaiting.check()
    expect(told).toHaveLength(1)
    state.now += 1
    onlyWaiting.check()
    await theTellAnswered()
    expect(told).toHaveLength(2)
    expect([...toldToCheck]).toEqual(['t1:b1'])
  })

  it('gives up on a tab after its telling failed a few times, until that tab ends', async () => {
    const { state, told, onlyWaiting, theTellAnswered } = world([waits('b1')])
    state.takesWhatItIsTold = false
    for (let i = 0; i < TRIES_BEFORE_IT_GIVES_UP; i++) {
      onlyWaiting.check()
      await theTellAnswered()
      state.now += TOLD_AGAIN_AFTER_A_FAILED_TELL_MS
    }
    expect(told).toHaveLength(TRIES_BEFORE_IT_GIVES_UP)
    state.now += 10 * TOLD_AGAIN_AFTER_A_FAILED_TELL_MS
    onlyWaiting.check()
    expect(told).toHaveLength(TRIES_BEFORE_IT_GIVES_UP)
    onlyWaiting.forget('t1')
    onlyWaiting.check()
    expect(told).toHaveLength(TRIES_BEFORE_IT_GIVES_UP + 1)
  })

  it('a quiet command is named only while it alone holds the session working, even once the turn is over', () => {
    const { state, told, onlyWaiting } = world([waits('b1')])
    state.held = false
    onlyWaiting.check()
    expect(told).toHaveLength(0)
  })

  it('a command known only to be open long after its turn, its state unknown, is named once the turn is over and nothing is asked, with how long it has run past the turn, never as quiet', async () => {
    const { state, told, onlyWaiting } = world([
      { id: 'c1', kind: 'command', label: 'sleep 9999', state: 'unknown', ageMs: 47 * 60_000 },
      { id: 'c2', kind: 'command', label: 'npm test', state: 'unknown' }
    ])
    state.held = false
    state.turnOver = false
    onlyWaiting.check()
    expect(told).toHaveLength(0)
    state.turnOver = true
    onlyWaiting.check()
    expect(told).toHaveLength(1)
    expect(told[0][1]).toContain('still running 47 minutes after your turn ended')
    expect(told[0][1]).toContain('- c1 · sleep 9999')
    expect(told[0][1]).not.toContain('c2')
    expect(told[0][1]).not.toContain('CPU')
  })

  it.each([
    ['open long after the turn', { state: 'unknown', ageMs: 47 * 60_000 }],
    ['quiet for long', { state: 'working', quietMs: 47 * 60_000 }]
  ] as const)(
    'a command %s that a conversation the tab left started is never named, as the one on screen knows nothing of it; one of its own beside it still is',
    (_how, long) => {
      const command = { kind: 'command', label: 'npm run dev', ...long } as const
      const left = { ...command, id: 'left', ofALeftConversation: true }
      const { state, told, onlyWaiting } = world([left])
      onlyWaiting.check()
      expect(told).toEqual([])
      state.background = [left, { ...command, id: 'own' }]
      onlyWaiting.check()
      expect(told).toHaveLength(1)
      expect(told[0][1]).toContain('- own ·')
      expect(told[0][1]).not.toContain('- left ·')
    }
  )

  it('a command written over several lines is named on one line', async () => {
    const { told, onlyWaiting } = world([
      { ...waits('b1'), label: 'until grep -q done log; do\n  sleep 30\ndone' }
    ])
    onlyWaiting.check()
    expect(told[0][1]).toContain('- b1 · until grep -q done log; do sleep 30 done\n')
  })
})
