import { describe, it, expect } from 'vitest'
import {
  A_NUDGE_THAT_DID_NOT_ARRIVE_IS_SENT_THIS_MANY_TIMES,
  A_TOLD_SESSION_STARTS_ITS_TURN_WITHIN_MS,
  NUDGED_AFTER_QUIET_MS,
  StoppedNudge,
  nudgeWords,
  type Nudge,
  type StoppedSession
} from '../../../../src/plugins/sessions/main/stoppedNudge'
import type { SessionStatus } from '../../../../src/shared/types'

const QUIET = NUDGED_AFTER_QUIET_MS
const ASK_THE_OWNER: Nudge = { ask: 'the-owner' }
const A_NORMAL_TURN = {}

function world() {
  const state = {
    now: 1_000,
    status: new Map<string, SessionStatus | undefined>([['t1', 'waiting']]),
    unsentWords: false,
    enterPressedAt: undefined as number | undefined,
    waitsOnAnother: false,
    stopped: {
      koloftsOwn: false,
      closesItselfWhenDone: false,
      replyWentElsewhere: false,
      openStarter: undefined,
      itsStarterIsGone: false
    } as StoppedSession,
    takesWhatItIsTold: true
  }
  const told: [string, Nudge][] = []
  const noted: string[] = []
  const nudge = new StoppedNudge({
    now: () => state.now,
    quietMs: QUIET,
    statusOf: (tabId) => state.status.get(tabId),
    ownerHasUnsentWords: () => state.unsentWords,
    ownerPressedEnterAt: () => state.enterPressedAt,
    waitsOnAnother: () => state.waitsOnAnother,
    stopped: () => state.stopped,
    tell: async (tabId, n) => {
      told.push([tabId, n])
      return state.takesWhatItIsTold
    },
    note: (_tabId, what) => void noted.push(what)
  })
  const after = (ms: number): void => {
    state.now += ms
    nudge.check()
  }
  const stoppedQuietly = (tabId = 't1'): void => {
    nudge.turnStarted(tabId)
    nudge.turnEnded(tabId, A_NORMAL_TURN)
  }
  const theTellAnswered = async (): Promise<void> => {
    await Promise.resolve()
    await Promise.resolve()
  }
  return { state, told, noted, nudge, after, stoppedQuietly, theTellAnswered }
}

describe('StoppedNudge — a session that stopped and is left alone is told to ask', () => {
  it('a session that finished a turn and is left alone for a few seconds is told to ask the owner, once, and not a moment sooner, whether or not the owner is looking at it', () => {
    const { told, after, stoppedQuietly } = world()
    stoppedQuietly()
    after(QUIET - 1)
    expect(told).toEqual([])
    after(1)
    expect(told).toEqual([['t1', ASK_THE_OWNER]])
    after(10 * QUIET)
    expect(told).toHaveLength(1)
  })

  it('a session whose turn failed or was interrupted is never told, and neither is one Koloft saw no turn end of', () => {
    for (const cutShort of ['failed', 'interrupted'] as const) {
      const { told, nudge, after } = world()
      nudge.turnStarted('t1')
      nudge.turnEnded('t1', { cutShort })
      after(10 * QUIET)
      expect(told).toEqual([])
    }
    const { told, nudge, after } = world()
    nudge.turnStarted('t1')
    after(10 * QUIET)
    expect(told).toEqual([])
  })

  it('the wait is counted from zero again after the owner had unsent words in its box, it waited on other work, it was asking, or it was working', () => {
    for (const hold of [
      (s: ReturnType<typeof world>['state']) => {
        s.unsentWords = true
        return () => (s.unsentWords = false)
      },
      (s: ReturnType<typeof world>['state']) => {
        s.waitsOnAnother = true
        return () => (s.waitsOnAnother = false)
      },
      (s: ReturnType<typeof world>['state']) => {
        s.status.set('t1', 'approval')
        return () => s.status.set('t1', 'waiting')
      },
      (s: ReturnType<typeof world>['state']) => {
        s.status.set('t1', 'working')
        return () => s.status.set('t1', 'waiting')
      }
    ]) {
      const { state, told, after, stoppedQuietly } = world()
      stoppedQuietly()
      after(QUIET - 1)
      const letGo = hold(state)
      after(5 * QUIET)
      expect(told).toEqual([])
      letGo()
      after(QUIET - 1)
      expect(told).toEqual([])
      after(1)
      expect(told).toHaveLength(1)
    }
  })

  it('a session whose helper stopped without waking it is counted from the moment it waits on nothing, though its own turn ended long before', () => {
    const { state, told, after, stoppedQuietly } = world()
    state.waitsOnAnother = true
    stoppedQuietly()
    after(20 * QUIET)
    state.waitsOnAnother = false
    after(QUIET)
    expect(told).toEqual([['t1', ASK_THE_OWNER]])
  })

  it('someone writing to it, so that a new turn starts, calls the count off', () => {
    const { told, nudge, after, stoppedQuietly } = world()
    stoppedQuietly()
    after(QUIET - 1)
    nudge.turnStarted('t1')
    after(10 * QUIET)
    expect(told).toEqual([])
  })

  it('Koloft’s own session, a scheduled run that closes itself and one whose reply went to someone else are not told for as long as they are that, and are told the moment they no longer are', () => {
    for (const notTold of [
      { koloftsOwn: true },
      { closesItselfWhenDone: true },
      { replyWentElsewhere: true }
    ]) {
      const { state, told, after, stoppedQuietly } = world()
      stoppedQuietly()
      after(QUIET - 1)
      Object.assign(state.stopped, notTold)
      after(1)
      after(10 * QUIET)
      expect(told).toEqual([])
      for (const key of Object.keys(notTold)) Object.assign(state.stopped, { [key]: false })
      after(0)
      expect(told).toEqual([['t1', ASK_THE_OWNER]])
    }
  })

  it('a session whose reply went to the session that started it asks the owner itself once that session is gone', () => {
    const { state, told, after, stoppedQuietly } = world()
    state.stopped.replyWentElsewhere = true
    stoppedQuietly()
    after(10 * QUIET)
    expect(told).toEqual([])
    state.stopped.itsStarterIsGone = true
    after(0)
    expect(told).toEqual([['t1', ASK_THE_OWNER]])
  })

  it('the wait is counted from the owner’s last Enter in its tab, so a message whose turn Koloft has not heard of yet is not run over', () => {
    const { state, told, after, stoppedQuietly } = world()
    stoppedQuietly()
    after(QUIET - 1)
    state.enterPressedAt = state.now
    after(QUIET - 1)
    expect(told).toEqual([])
    after(1)
    expect(told).toHaveLength(1)
  })

  it('a nudge that did not arrive is sent again after the same wait, three times at most', async () => {
    const { state, told, after, stoppedQuietly, theTellAnswered } = world()
    state.takesWhatItIsTold = false
    stoppedQuietly()
    for (let sent = 1; sent <= A_NUDGE_THAT_DID_NOT_ARRIVE_IS_SENT_THIS_MANY_TIMES; sent++) {
      after(QUIET - 1)
      expect(told).toHaveLength(sent - 1)
      after(1)
      expect(told).toHaveLength(sent)
      await theTellAnswered()
    }
    after(10 * QUIET)
    expect(told).toHaveLength(A_NUDGE_THAT_DID_NOT_ARRIVE_IS_SENT_THIS_MANY_TIMES)
  })

  it('why a stopped session was told, held back or not told is noted once each time it changes', () => {
    const { state, noted, after, stoppedQuietly } = world()
    stoppedQuietly()
    state.unsentWords = true
    after(1)
    after(1)
    state.unsentWords = false
    state.stopped.koloftsOwn = true
    after(QUIET)
    after(QUIET)
    state.stopped.koloftsOwn = false
    after(0)
    expect(noted).toEqual([
      'held: owner-has-unsent-words',
      'not told: koloft-own-session',
      'told to ask the owner'
    ])
  })

  it('a session another open session started is told to report to that session instead of asking the owner', () => {
    const { state, told, after, stoppedQuietly } = world()
    state.stopped.openStarter = 'starter-id'
    stoppedQuietly()
    after(QUIET)
    expect(told).toEqual([['t1', { report: 'to-its-starter', starterSessionId: 'starter-id' }]])
  })

  it('a session told to report is not told a second time, even when sending the report needed an approval and a command', () => {
    const { state, told, nudge, after, stoppedQuietly } = world()
    state.stopped.openStarter = 'starter-id'
    stoppedQuietly()
    after(QUIET)
    nudge.turnStarted('t1')
    nudge.asked('t1')
    nudge.didSomething('t1')
    nudge.turnEnded('t1', A_NORMAL_TURN)
    after(10 * QUIET)
    expect(told).toHaveLength(1)

    nudge.turnStarted('t1')
    nudge.turnEnded('t1', A_NORMAL_TURN)
    after(QUIET)
    expect(told).toHaveLength(2)
  })

  it('a nudged turn that went and worked instead of asking is a reply like any other, and is told again once it stops', () => {
    const { told, nudge, after, stoppedQuietly } = world()
    stoppedQuietly()
    after(QUIET)
    nudge.turnStarted('t1')
    nudge.didSomething('t1')
    expect(nudge.onlyAnswersANudge('t1')).toBe(false)
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: false })
    after(QUIET)
    expect(told).toHaveLength(2)
  })

  it('a session told to report that ran a command to send it only answered the nudge', () => {
    const { state, nudge, after, stoppedQuietly } = world()
    state.stopped.openStarter = 'starter-id'
    stoppedQuietly()
    after(QUIET)
    nudge.turnStarted('t1')
    nudge.didSomething('t1')
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: true })
  })

  it('a session that rested so long that its row went idle is told like one still waiting', () => {
    const { state, told, after, stoppedQuietly } = world()
    stoppedQuietly()
    state.waitsOnAnother = true
    after(5 * QUIET)
    state.status.set('t1', 'idle')
    state.waitsOnAnother = false
    after(0)
    after(QUIET)
    expect(told).toHaveLength(1)
  })

  it('a tab that went away while its wait ran is dropped', () => {
    const { state, told, after, stoppedQuietly } = world()
    stoppedQuietly()
    state.status.set('t1', undefined)
    after(QUIET)
    state.status.set('t1', 'waiting')
    after(QUIET)
    expect(told).toEqual([])
  })
})

describe('what a stopped session is told', () => {
  it('to ask the owner with the question tool its own agent has, in the owner’s language, with no closing or deleting option first', () => {
    const words = nudgeWords(ASK_THE_OWNER, 'ask_the_person')
    expect(words).toContain('Ask the owner what comes next with ask_the_person')
    expect(words).toContain("in the owner's language")
    expect(words).toContain('Never put closing or deleting as the first option')
  })

  it('a session another session started is told how to reach that session, and is not sent to the owner', () => {
    const words = nudgeWords(
      { report: 'to-its-starter', starterSessionId: 'starter-id' },
      'ask_the_person'
    )
    expect(words).toContain('koloft session send starter-id')
    expect(words).not.toContain('ask_the_person')
  })
})

describe('StoppedNudge — the turn a nudge starts', () => {
  function nudged() {
    const w = world()
    w.stoppedQuietly()
    w.after(QUIET)
    w.nudge.turnStarted('t1')
    return w
  }

  it('a nudged turn in which the session asks nothing only answered the nudge: its end says so, and it is never told again', () => {
    const { told, nudge, after } = nudged()
    expect(nudge.inANudgedTurn('t1')).toBe(true)
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: true })
    after(10 * QUIET)
    expect(told).toHaveLength(1)
  })

  it('a nudged turn in which the session asked and then did something is a turn like any other: its reply counts, and left alone again it is told again', () => {
    const { told, nudge, after } = nudged()
    nudge.asked('t1')
    nudge.didSomething('t1')
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: false })
    expect(nudge.willNudge('t1')).toBe(true)
    after(QUIET)
    expect(told).toHaveLength(2)
  })

  it('a nudged turn in which the session asked and then only talked, as when the owner said to leave it, counts as a reply but is not told again until a new turn starts', () => {
    const { told, nudge, after } = nudged()
    nudge.asked('t1')
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: false })
    expect(nudge.willNudge('t1')).toBe(false)
    after(10 * QUIET)
    expect(told).toHaveLength(1)

    nudge.turnStarted('t1')
    nudge.turnEnded('t1', A_NORMAL_TURN)
    after(QUIET)
    expect(told).toHaveLength(2)
  })

  it('what the session did before it asked is not work on the answer, and neither is what it did before a second question', () => {
    const first = nudged()
    first.nudge.didSomething('t1')
    first.nudge.asked('t1')
    first.nudge.turnEnded('t1', A_NORMAL_TURN)
    first.after(10 * QUIET)
    expect(first.told).toHaveLength(1)

    const second = nudged()
    second.nudge.asked('t1')
    second.nudge.didSomething('t1')
    second.nudge.asked('t1')
    second.nudge.turnEnded('t1', A_NORMAL_TURN)
    second.after(10 * QUIET)
    expect(second.told).toHaveLength(1)
  })

  it('an agent that says it started working again once its question was answered has started no new turn: the turn is still the nudge’s', () => {
    const { state, told, nudge, after } = nudged()
    nudge.asked('t1')
    state.status.set('t1', 'approval')
    nudge.turnStarted('t1')
    state.status.set('t1', 'waiting')
    expect(nudge.inANudgedTurn('t1')).toBe(true)
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: false })
    after(10 * QUIET)
    expect(told).toHaveLength(1)
  })

  it('work that is only heard of after the turn ended, as from another machine, still counts when the wait is up', () => {
    const { told, nudge, after } = nudged()
    nudge.asked('t1')
    nudge.turnEnded('t1', A_NORMAL_TURN)
    nudge.didSomething('t1')
    after(QUIET)
    expect(told).toHaveLength(2)
  })

  it('an ordinary turn in which the session asked and then only talked is told as usual', () => {
    const w = world()
    w.nudge.turnStarted('t1')
    w.nudge.asked('t1')
    w.nudge.turnEnded('t1', A_NORMAL_TURN)
    w.after(QUIET)
    expect(w.told).toHaveLength(1)
  })

  it('a question from the turn before does not count for the nudged turn', () => {
    const w = world()
    w.nudge.turnStarted('t1')
    w.nudge.asked('t1')
    w.nudge.turnEnded('t1', A_NORMAL_TURN)
    w.after(QUIET)
    w.nudge.turnStarted('t1')
    expect(w.nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: true })
  })

  it('the next turn someone else starts is an ordinary one again', () => {
    const { nudge } = nudged()
    nudge.turnEnded('t1', A_NORMAL_TURN)
    nudge.turnStarted('t1')
    expect(nudge.inANudgedTurn('t1')).toBe(false)
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: false })
  })

  it('a turn that starts long after the nudge was sent is not the nudge’s', () => {
    const w = world()
    w.stoppedQuietly()
    w.after(QUIET)
    w.state.now += A_TOLD_SESSION_STARTS_ITS_TURN_WITHIN_MS + 1
    w.nudge.turnStarted('t1')
    expect(w.nudge.inANudgedTurn('t1')).toBe(false)
  })

  it('a turn that ends right after the nudge with no start seen is still the nudge’s, so a session that never asks is not told in a loop', () => {
    const { told, nudge, after, stoppedQuietly } = world()
    stoppedQuietly()
    after(QUIET)
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: true })
    after(10 * QUIET)
    expect(told).toHaveLength(1)
  })

  it('a turn that starts after the owner pressed Enter in the tab is the owner’s, however soon after the nudge', () => {
    const w = world()
    w.stoppedQuietly()
    w.after(QUIET)
    w.state.enterPressedAt = w.state.now
    w.nudge.turnStarted('t1')
    expect(w.nudge.inANudgedTurn('t1')).toBe(false)
  })

  it('a nudge the session did not take starts no nudged turn', async () => {
    const { state, nudge, after, stoppedQuietly } = world()
    state.takesWhatItIsTold = false
    stoppedQuietly()
    after(QUIET)
    await Promise.resolve()
    await Promise.resolve()
    nudge.turnStarted('t1')
    expect(nudge.inANudgedTurn('t1')).toBe(false)
  })
})

describe('StoppedNudge — who else may hold back for it', () => {
  it('a session is about to be asked while its wait runs toward a nudge and just after it was told, and not when it will not be told or was never counted', () => {
    const { state, nudge, after, stoppedQuietly } = world()
    expect(nudge.willNudge('t1')).toBe(false)
    stoppedQuietly()
    expect(nudge.willNudge('t1')).toBe(true)
    state.stopped.koloftsOwn = true
    expect(nudge.willNudge('t1')).toBe(false)
    state.stopped.koloftsOwn = false
    after(QUIET)
    expect(nudge.willNudge('t1')).toBe(true)
    nudge.turnStarted('t1')
    expect(nudge.willNudge('t1')).toBe(false)
  })

  it('a session whose wait is held back, as by words the owner left unsent in its box, is not about to be asked', () => {
    const { state, nudge, stoppedQuietly } = world()
    stoppedQuietly()
    state.unsentWords = true
    expect(nudge.willNudge('t1')).toBe(false)
    state.unsentWords = false
    expect(nudge.willNudge('t1')).toBe(true)
  })

  it("only the first question of a turn the nudge started is the nudge's question: one asked in the owner's own turn, or after the owner answered it, is not", () => {
    const { state, nudge, after, stoppedQuietly } = world()
    nudge.turnStarted('t1')
    nudge.asked('t1')
    expect(nudge.asksForANudge('t1')).toBe(false)

    stoppedQuietly()
    after(QUIET)
    nudge.turnStarted('t1')
    state.status.set('t1', 'approval')
    nudge.asked('t1')
    expect(nudge.asksForANudge('t1')).toBe(true)

    nudge.turnStarted('t1')
    expect(nudge.asksForANudge('t1')).toBe(true)
    state.status.set('t1', 'working')
    nudge.asked('t1')
    expect(nudge.asksForANudge('t1')).toBe(false)
  })

  it('a question already showing before Koloft saw any turn of the tab is not known to be or not be the nudge’s', () => {
    const { nudge } = world()
    nudge.asked('t1')
    expect(nudge.asksForANudge('t1')).toBeUndefined()
  })

  it('a session Koloft closed the question of is told to ask it again, and the question it then asks is again the nudge’s', () => {
    const { state, told, nudge } = world()
    nudge.askAgain('t1')
    expect(told).toEqual([['t1', { ask: 'again' }]])
    nudge.turnStarted('t1')
    state.status.set('t1', 'approval')
    nudge.asked('t1')
    expect(nudge.asksForANudge('t1')).toBe(true)
    expect(nudgeWords({ ask: 'again' }, 'its_question_tool')).toContain('its_question_tool')
  })

  it('a session told to ask again a question of its own is handed the question Koloft kept, as its own record may not hold it, and the question it then asks is not the nudge’s', () => {
    const { state, told, nudge } = world()
    nudge.askAgain('t1', { question: 'Ship it?\n- Yes\n- No', itsOwn: true })
    expect(told).toEqual([['t1', { ask: 'again', question: 'Ship it?\n- Yes\n- No' }]])
    nudge.turnStarted('t1')
    state.status.set('t1', 'approval')
    nudge.asked('t1')
    expect(nudge.asksForANudge('t1')).toBe(false)
    const words = nudgeWords({ ask: 'again', question: 'Ship it?\n- Yes\n- No' }, 'its_tool')
    expect(words).toContain(nudgeWords({ ask: 'again' }, 'its_tool'))
    expect(words).toContain('Ship it?\n- Yes\n- No')
  })

  it('a forgotten tab is neither counted nor remembered as nudged', () => {
    const { told, nudge, after, stoppedQuietly } = world()
    stoppedQuietly()
    after(QUIET)
    nudge.turnStarted('t1')
    nudge.forget('t1')
    expect(nudge.inANudgedTurn('t1')).toBe(false)
    after(10 * QUIET)
    expect(told).toHaveLength(1)
  })
})
