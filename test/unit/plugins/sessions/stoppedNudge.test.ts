import { describe, it, expect } from 'vitest'
import {
  A_TOLD_SESSION_STARTS_ITS_TURN_WITHIN_MS,
  NUDGED_AFTER_QUIET_MS,
  StoppedNudge,
  nudgeWords,
  type Nudge,
  type StoppedSession
} from '../../../../src/plugins/sessions/main/stoppedNudge'
import type { SessionStatus } from '../../../../src/shared/types'
import { PLAN_IS_IN_ITS_SESSION, type PendingAsk } from '../../../../src/core/agent/ask'
import { codexQuestionOf } from '../../../../src/agents/codex/main/codexAsk'
import { SHOW_PLAN_AGAIN } from '../../../../src/plugins/sessions/shared/nudgeWords'

const QUIET = NUDGED_AFTER_QUIET_MS
const ASK_THE_OWNER: Nudge = { ask: 'the-owner' }
const A_NORMAL_TURN = {}

function world({ lastRunOwed = [] as string[], lastRunRepliedToItsStarter = [] as string[] } = {}) {
  const state = {
    now: 1_000,
    status: new Map<string, SessionStatus | undefined>([['t1', 'waiting']]),
    sessionId: new Map<string, string>(),
    alreadyAsking: false,
    owed: [...lastRunOwed],
    repliedToItsStarter: [...lastRunRepliedToItsStarter],
    unsentWords: false,
    promptSentAt: undefined as number | undefined,
    koloftSpokeAt: undefined as number | undefined,
    waitsOnAnother: false,
    waitsOnAnyOtherWork: false,
    messageOnItsWay: false,
    stopped: {
      koloftsOwn: false,
      closesItselfWhenDone: false,
      replyWentElsewhere: false,
      replyWentToItsOpenStarter: false,
      openStarter: undefined,
      itsStarterMayStillHaveATab: false,
      ownerTurnedWhatIsNextAsksOff: false
    } as StoppedSession,
    takesWhatItIsTold: true
  }
  const told: [string, Nudge][] = []
  const noted: string[] = []
  const nudge = new StoppedNudge(
    {
      now: () => state.now,
      quietMs: QUIET,
      statusOf: (tabId) => state.status.get(tabId),
      sessionIdOf: (tabId) => state.sessionId.get(tabId),
      alreadyAsking: () => state.alreadyAsking,
      onOwedChanged: (ids, repliedToItsStarter) => {
        state.owed = ids
        state.repliedToItsStarter = repliedToItsStarter
      },
      ownerHasUnsentWords: () => state.unsentWords,
      ownerSentAPromptAt: () => state.promptSentAt,
      koloftSpokeToItAt: () => state.koloftSpokeAt,
      aMessageIsOnItsWay: () => state.messageOnItsWay,
      waitsOnAnother: () => state.waitsOnAnother,
      waitsOnAnyOtherWork: () => state.waitsOnAnyOtherWork,
      stopped: () => state.stopped,
      tell: async (tabId, n) => {
        told.push([tabId, n])
        return state.takesWhatItIsTold
      },
      note: (_tabId, what) => void noted.push(what)
    },
    lastRunOwed,
    lastRunRepliedToItsStarter
  )
  const after = (ms: number): void => {
    state.now += ms
    nudge.check()
  }
  const stoppedQuietly = (tabId = 't1'): void => {
    nudge.turnStarted(tabId)
    nudge.turnEnded(tabId, A_NORMAL_TURN)
  }
  let questionsAsked = 0
  const askedAQuestion = (id = `q${++questionsAsked}`): boolean | undefined => {
    nudge.dialogOpened('t1')
    return nudge.dialogShows('t1', question(id))
  }
  const theTellAnswered = async (): Promise<void> => {
    await Promise.resolve()
    await Promise.resolve()
  }
  return { state, told, noted, nudge, after, stoppedQuietly, askedAQuestion, theTellAnswered }
}

const REPORT_TO_ITS_STARTER: Nudge = { report: 'to-its-starter', starterSessionId: 'starter-id' }

function restartedFrom(
  before: ReturnType<typeof world>,
  tabId: string,
  sessionId: string
): ReturnType<typeof world> {
  const restarted = world({
    lastRunOwed: before.state.owed,
    lastRunRepliedToItsStarter: before.state.repliedToItsStarter
  })
  restarted.state.sessionId.set(tabId, sessionId)
  restarted.state.status.set(tabId, 'waiting')
  restarted.state.stopped.openStarter = 'starter-id'
  restarted.state.stopped.itsStarterMayStillHaveATab = true
  restarted.nudge.sessionBound(tabId, sessionId)
  return restarted
}

const question = (text: string, id = text): PendingAsk => ({
  id,
  what: {
    kind: 'questions',
    questions: [{ question: text, options: [], takesOwnWords: true, picksSeveral: false }]
  }
})
const PERMISSION_BOX: PendingAsk = { id: 'p', what: { kind: 'approval', command: 'rm -rf build' } }
const TOOL_APPROVAL: PendingAsk = {
  id: 'm',
  what: {
    kind: 'questions',
    ...codexQuestionOf('mcpServer/elicitation/request', {
      mode: 'form',
      message: 'Allow the probe MCP server to run tool "ping"?',
      _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session', 'always'] },
      requestedSchema: { type: 'object', properties: {} }
    })!
  }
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

  it('the wait is counted from zero again after the owner had unsent words in its box, a message from another session was on its way to it, it waited on a background watch of its own, it was asking, or it was working', () => {
    for (const hold of [
      (s: ReturnType<typeof world>['state']) => {
        s.unsentWords = true
        return () => (s.unsentWords = false)
      },
      (s: ReturnType<typeof world>['state']) => {
        s.messageOnItsWay = true
        return () => (s.messageOnItsWay = false)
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

  it('a session whose own background watch ended without waking it is counted from the moment it waits on nothing, though its own turn ended long before', () => {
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

  it('the end of a turn heard only after the next turn started does not start the count, so a next turn the owner stops with Esc, which brings no end of its own, is not told', () => {
    const { told, nudge, after } = world()
    nudge.turnStarted('t1')
    nudge.turnStarted('t1')
    nudge.turnEnded('t1', A_NORMAL_TURN, true)
    after(10 * QUIET)
    expect(told).toEqual([])
  })

  it('whether it is told is decided by what it is when the wait is up, not when it stopped, and not again later: not Koloft’s own session, not one whose reply went to someone else', () => {
    for (const notTold of [{ koloftsOwn: true }, { replyWentElsewhere: true }]) {
      const { state, told, after, stoppedQuietly } = world()
      stoppedQuietly()
      after(QUIET - 1)
      Object.assign(state.stopped, notTold)
      after(1)
      for (const key of Object.keys(notTold)) Object.assign(state.stopped, { [key]: false })
      after(10 * QUIET)
      expect(told).toEqual([])
    }
    const { state, told, after, stoppedQuietly } = world()
    state.stopped.koloftsOwn = true
    stoppedQuietly()
    after(QUIET - 1)
    state.stopped.koloftsOwn = false
    after(1)
    expect(told).toEqual([['t1', ASK_THE_OWNER]])
  })

  it('a scheduled run that closes itself is not told while it is closing or waiting on background work, and is told to ask the owner about what holds it open once Koloft finds it cannot close', () => {
    const { state, told, noted, after, stoppedQuietly } = world()
    state.stopped.closesItselfWhenDone = true
    stoppedQuietly()
    after(QUIET)
    after(5 * QUIET)
    expect(told).toEqual([])
    expect(noted).toEqual(['not told: closes-itself-when-done'])

    state.stopped.closesItselfWhenDone = false
    state.stopped.notClosedBecause = 'Changes not committed'
    after(QUIET)
    expect(told).toEqual([['t1', { ask: 'about-not-closing', why: 'Changes not committed' }]])
    expect(noted).toEqual([
      'not told: closes-itself-when-done',
      'told to ask the owner about not closing: Changes not committed'
    ])
    after(5 * QUIET)
    expect(told).toHaveLength(1)
  })

  it('a scheduled run that closes itself and leaves while waiting is never told', () => {
    const { state, told, after, stoppedQuietly } = world()
    state.stopped.closesItselfWhenDone = true
    stoppedQuietly()
    after(3 * QUIET)
    state.status.set('t1', undefined)
    after(QUIET)
    expect(told).toEqual([])
  })

  it('a scheduled run held open that answered the not-closing nudge without asking is not told again; its next turn of its own that stops quietly asks what comes next instead of the same reason, and once it asks, the next quiet wait asks what comes next again', () => {
    const { state, told, noted, nudge, after, stoppedQuietly, askedAQuestion } = world()
    state.stopped.notClosedBecause = '1 session it started is still open'
    stoppedQuietly()
    after(QUIET)
    expect(told).toEqual([
      ['t1', { ask: 'about-not-closing', why: '1 session it started is still open' }]
    ])

    nudge.turnStarted('t1')
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: true })
    after(10 * QUIET)
    expect(told).toHaveLength(1)
    expect(noted).toContain('not told: it-answered-a-nudge-without-asking')

    nudge.turnStarted('t1')
    nudge.turnEnded('t1', A_NORMAL_TURN)
    after(QUIET)
    expect(told[1]).toEqual(['t1', ASK_THE_OWNER])

    nudge.turnStarted('t1')
    expect(askedAQuestion()).toBe(true)
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: false })
    after(QUIET)
    expect(told[2]).toEqual(['t1', ASK_THE_OWNER])
    expect(told).toHaveLength(3)
  })

  it('a scheduled run held open is not asked about the same reason again after doing more work: it asks what comes next instead, and asks about not closing again only if the reason changes or the first nudge did not arrive', async () => {
    const { state, told, nudge, after, stoppedQuietly, theTellAnswered, askedAQuestion } = world()
    state.stopped.notClosedBecause = 'Changes not committed'
    state.takesWhatItIsTold = false
    stoppedQuietly()
    after(QUIET)
    await theTellAnswered()
    expect(told).toEqual([['t1', { ask: 'about-not-closing', why: 'Changes not committed' }]])

    state.takesWhatItIsTold = true
    stoppedQuietly()
    after(QUIET)
    await theTellAnswered()
    expect(told).toHaveLength(2)
    expect(told[1]).toEqual(['t1', { ask: 'about-not-closing', why: 'Changes not committed' }])

    nudge.turnStarted('t1')
    askedAQuestion()
    nudge.didSomething('t1')
    nudge.turnEnded('t1', A_NORMAL_TURN)
    after(QUIET)
    expect(told[2]).toEqual(['t1', ASK_THE_OWNER])

    state.stopped.notClosedBecause = 'Commits on no other branch and no remote branch'
    nudge.turnStarted('t1')
    askedAQuestion()
    nudge.didSomething('t1')
    nudge.turnEnded('t1', A_NORMAL_TURN)
    after(QUIET)
    expect(told[3]).toEqual([
      't1',
      { ask: 'about-not-closing', why: 'Commits on no other branch and no remote branch' }
    ])
  })

  it('a hold that starts while a closing run is checked once per wait restarts the full wait once the hold ends', () => {
    const { state, told, after, stoppedQuietly } = world()
    state.stopped.closesItselfWhenDone = true
    stoppedQuietly()
    after(QUIET)
    state.stopped.closesItselfWhenDone = false
    state.stopped.notClosedBecause = 'Changes not committed'
    state.unsentWords = true
    after(QUIET)
    const A_LOOK_MS = QUIET / 12
    for (let looks = 0; looks < 4; looks++) after(A_LOOK_MS)
    state.unsentWords = false
    for (let looks = 0; looks < 11; looks++) after(A_LOOK_MS)
    expect(told).toEqual([])
    after(A_LOOK_MS)
    expect(told).toEqual([['t1', { ask: 'about-not-closing', why: 'Changes not committed' }]])
  })

  it('a session whose reply went to the session that started it is not told while that session is open, and asks the owner itself within one wait of that session being gone', () => {
    const { state, told, after, stoppedQuietly } = world()
    state.stopped.replyWentToItsOpenStarter = true
    stoppedQuietly()
    after(10 * QUIET)
    expect(told).toEqual([])
    state.stopped.replyWentToItsOpenStarter = false
    after(QUIET)
    expect(told).toEqual([['t1', ASK_THE_OWNER]])
  })

  it('a hold that ends starts the whole wait over, however often the session is looked at', () => {
    const { state, told, after, stoppedQuietly } = world()
    stoppedQuietly()
    state.waitsOnAnother = true
    const A_LOOK_MS = QUIET / 12
    for (let looks = 0; looks < 30; looks++) after(A_LOOK_MS)
    state.waitsOnAnother = false
    for (let looks = 0; looks < 11; looks++) after(A_LOOK_MS)
    expect(told).toEqual([])
    after(A_LOOK_MS)
    expect(told).toHaveLength(1)
  })

  it('the wait is counted from the last time the owner sent it a prompt or Koloft typed a message into it, so a message whose turn Koloft has not heard of yet is not run over', () => {
    for (const messaged of ['promptSentAt', 'koloftSpokeAt'] as const) {
      const { state, told, after, stoppedQuietly } = world()
      stoppedQuietly()
      after(QUIET - 1)
      state[messaged] = state.now
      after(QUIET - 1)
      expect(told).toEqual([])
      after(1)
      expect(told).toHaveLength(1)
    }
  })

  it('why a stopped session was told, held back or not told is noted once each time it changes, and so is a nudge that did not arrive', async () => {
    const { state, noted, after, stoppedQuietly, theTellAnswered } = world()
    state.takesWhatItIsTold = false
    stoppedQuietly()
    state.unsentWords = true
    after(QUIET)
    after(QUIET)
    state.unsentWords = false
    state.stopped.replyWentToItsOpenStarter = true
    after(QUIET)
    after(QUIET)
    state.stopped.replyWentToItsOpenStarter = false
    after(QUIET)
    await theTellAnswered()
    expect(noted).toEqual([
      'held: owner-has-unsent-words',
      'not told: its-reply-went-to-its-open-starter',
      'told to ask the owner',
      'the nudge did not arrive'
    ])
  })

  it('a session another open session started is told to report to that session instead of asking the owner', () => {
    const { state, told, after, stoppedQuietly } = world()
    state.stopped.openStarter = 'starter-id'
    stoppedQuietly()
    after(QUIET)
    expect(told).toEqual([['t1', { report: 'to-its-starter', starterSessionId: 'starter-id' }]])
  })

  it('a session told to report is not told a second time once it really sent its result to its starter, even when sending needed an approval and a command', () => {
    const { state, told, noted, nudge, after, stoppedQuietly } = world()
    state.stopped.openStarter = 'starter-id'
    stoppedQuietly()
    after(QUIET)
    nudge.turnStarted('t1')
    nudge.dialogOpened('t1')
    state.status.set('t1', 'approval')
    nudge.turnStarted('t1')
    state.status.set('t1', 'waiting')
    nudge.didSomething('t1')
    nudge.reportedToStarter('t1')
    nudge.turnEnded('t1', A_NORMAL_TURN)
    after(10 * QUIET)
    expect(told).toHaveLength(1)
    expect(noted).toContain('not told: it-reported-to-its-starter')

    nudge.turnStarted('t1')
    nudge.turnEnded('t1', A_NORMAL_TURN)
    after(QUIET)
    expect(told).toHaveLength(2)
  })

  it('a session told to report that ends without really sending to its starter is told once more, at most twice, and stops once it reports or fails a second time', () => {
    const neverReports = world()
    neverReports.state.stopped.openStarter = 'starter-id'
    neverReports.stoppedQuietly()
    neverReports.after(QUIET)
    expect(neverReports.told).toHaveLength(1)

    neverReports.nudge.turnStarted('t1')
    neverReports.nudge.didSomething('t1')
    expect(neverReports.nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: true })
    neverReports.after(QUIET - 1)
    expect(neverReports.told).toHaveLength(1)
    neverReports.after(1)
    expect(neverReports.told).toHaveLength(2)

    neverReports.nudge.turnStarted('t1')
    expect(neverReports.nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: true })
    neverReports.after(10 * QUIET)
    expect(neverReports.told).toHaveLength(2)
    expect(neverReports.noted).toContain('not told: it-answered-a-nudge-without-reporting')

    const reportsOnSecond = world()
    reportsOnSecond.state.stopped.openStarter = 'starter-id'
    reportsOnSecond.stoppedQuietly()
    reportsOnSecond.after(QUIET)
    reportsOnSecond.nudge.turnStarted('t1')
    reportsOnSecond.nudge.turnEnded('t1', A_NORMAL_TURN)
    reportsOnSecond.after(QUIET)
    expect(reportsOnSecond.told).toHaveLength(2)
    reportsOnSecond.nudge.turnStarted('t1')
    reportsOnSecond.nudge.reportedToStarter('t1')
    reportsOnSecond.nudge.turnEnded('t1', A_NORMAL_TURN)
    reportsOnSecond.after(10 * QUIET)
    expect(reportsOnSecond.told).toHaveLength(2)
    expect(reportsOnSecond.noted).toContain('not told: it-reported-to-its-starter')
  })

  it('a report heard before the nudged turn start arrives, as from a remote session, still counts as reported', () => {
    const { state, told, noted, nudge, after, stoppedQuietly } = world()
    state.stopped.openStarter = 'starter-id'
    stoppedQuietly()
    after(QUIET)
    nudge.reportedToStarter('t1')
    nudge.turnStarted('t1')
    nudge.turnEnded('t1', A_NORMAL_TURN)
    after(10 * QUIET)
    expect(told).toHaveLength(1)
    expect(noted).toContain('not told: it-reported-to-its-starter')
  })

  it('a nudged turn that did work instead of asking, such as a helper’s report folded into it, while nothing else runs, is a turn like any other and is told again once it stops', () => {
    const { told, nudge, after, stoppedQuietly } = world()
    stoppedQuietly()
    after(QUIET)
    nudge.turnStarted('t1')
    nudge.didSomething('t1')
    nudge.turnEnded('t1', A_NORMAL_TURN)
    after(QUIET - 1)
    expect(told).toHaveLength(1)
    after(1)
    expect(told).toEqual([
      ['t1', ASK_THE_OWNER],
      ['t1', ASK_THE_OWNER]
    ])
  })

  it('a nudged turn that ends without asking while other work it waits on still runs, such as a session it started, is held while that work runs, worked in the turn or not, and is told once more once that work stops', () => {
    for (const worked of [false, true]) {
      const { state, told, noted, nudge, after, stoppedQuietly } = world()
      stoppedQuietly()
      after(QUIET)
      nudge.turnStarted('t1')
      if (worked) nudge.didSomething('t1')
      state.waitsOnAnyOtherWork = true
      nudge.turnEnded('t1', A_NORMAL_TURN)
      after(10 * QUIET)
      expect(told).toHaveLength(1)
      expect(noted).toContain('held: waits-on-other-work')

      state.waitsOnAnyOtherWork = false
      after(QUIET - 1)
      expect(told).toHaveLength(1)
      after(1)
      expect(told).toEqual([
        ['t1', ASK_THE_OWNER],
        ['t1', ASK_THE_OWNER]
      ])
    }
  })

  it('a session that chose to wait on other work after a nudge and then starts a turn of its own is no longer held by that choice: left alone after it, it is told though the other work still runs', () => {
    const { state, told, nudge, after, stoppedQuietly } = world()
    stoppedQuietly()
    after(QUIET)
    nudge.turnStarted('t1')
    state.waitsOnAnyOtherWork = true
    nudge.turnEnded('t1', A_NORMAL_TURN)
    after(10 * QUIET)
    expect(told).toHaveLength(1)

    nudge.turnStarted('t1')
    nudge.turnEnded('t1', A_NORMAL_TURN)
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

describe('StoppedNudge — the owner turned off sessions asking what’s next', () => {
  it('a session left alone after a turn is not told to ask the owner while the switch is off, whether it was off when the session stopped or turned off while its wait ran, and is not told later either; turned back on, its next turn is told as before', () => {
    for (const turnedOff of ['before it stopped', 'while its wait ran'] as const) {
      const { state, told, after, stoppedQuietly } = world()
      if (turnedOff === 'before it stopped') state.stopped.ownerTurnedWhatIsNextAsksOff = true
      stoppedQuietly()
      after(QUIET - 1)
      state.stopped.ownerTurnedWhatIsNextAsksOff = true
      after(1)
      after(10 * QUIET)
      expect(told).toEqual([])

      state.stopped.ownerTurnedWhatIsNextAsksOff = false
      after(10 * QUIET)
      expect(told).toEqual([])

      stoppedQuietly()
      after(QUIET)
      expect(told).toEqual([['t1', ASK_THE_OWNER]])
    }
  })

  it('a session owed a nudge, from before a Koloft restart or from a tab that went away in this run, is not told once woken while the switch is off, and is no longer owed', () => {
    const restarted = world({ lastRunOwed: ['sid-1'] })
    restarted.state.stopped.ownerTurnedWhatIsNextAsksOff = true
    restarted.state.sessionId.set('t2', 'sid-1')
    restarted.state.status.set('t2', 'waiting')
    restarted.nudge.sessionBound('t2', 'sid-1')
    restarted.after(10 * QUIET)
    expect(restarted.told).toEqual([])
    expect(restarted.state.owed).toEqual([])

    const { state, told, nudge, after, stoppedQuietly } = world()
    state.sessionId.set('t1', 'sid-1')
    stoppedQuietly('t1')
    state.status.delete('t1')
    nudge.forget('t1')
    expect(state.owed).toEqual(['sid-1'])
    state.stopped.ownerTurnedWhatIsNextAsksOff = true
    state.sessionId.set('t2', 'sid-1')
    state.status.set('t2', 'waiting')
    nudge.sessionBound('t2', 'sid-1')
    after(10 * QUIET)
    expect(told).toEqual([])
    expect(state.owed).toEqual([])
  })

  it('with the switch off, a session another open session started is still told to report to that session', () => {
    const { state, told, after, stoppedQuietly } = world()
    state.stopped.ownerTurnedWhatIsNextAsksOff = true
    state.stopped.openStarter = 'starter-id'
    stoppedQuietly()
    after(QUIET)
    expect(told).toEqual([['t1', { report: 'to-its-starter', starterSessionId: 'starter-id' }]])
  })

  it('with the switch off, Koloft still has a session ask again the question or show again the plan the owner asked to see again', () => {
    const { state, told, nudge } = world()
    state.stopped.ownerTurnedWhatIsNextAsksOff = true
    nudge.askAgain('t1', { kind: 'questions', question: 'Ship it?\n- Yes\n- No', itsOwn: true })
    nudge.askAgain('t1', { kind: 'plan', plan: '1. Migrate DB' })
    expect(told).toEqual([
      ['t1', { ask: 'again', question: 'Ship it?\n- Yes\n- No' }],
      ['t1', { ask: 'show-plan-again', plan: '1. Migrate DB' }]
    ])
  })

  it('with the switch off, a scheduled run held open is still told to ask the owner about what keeps it from closing, and again once the reason changes', () => {
    const { state, told, nudge, after, stoppedQuietly, askedAQuestion } = world()
    state.stopped.ownerTurnedWhatIsNextAsksOff = true
    state.stopped.notClosedBecause = 'Changes not committed'
    stoppedQuietly()
    after(QUIET)
    expect(told).toEqual([['t1', { ask: 'about-not-closing', why: 'Changes not committed' }]])

    state.stopped.notClosedBecause = 'Commits on no other branch and no remote branch'
    nudge.turnStarted('t1')
    askedAQuestion()
    nudge.didSomething('t1')
    nudge.turnEnded('t1', A_NORMAL_TURN)
    after(QUIET)
    expect(told).toEqual([
      ['t1', { ask: 'about-not-closing', why: 'Changes not committed' }],
      ['t1', { ask: 'about-not-closing', why: 'Commits on no other branch and no remote branch' }]
    ])
  })

  it('with the switch off, a scheduled run held open that was told why it cannot close, and later stops again for the same reason, is not told to ask the owner what comes next', () => {
    const { state, told, nudge, after, stoppedQuietly, askedAQuestion } = world()
    state.stopped.ownerTurnedWhatIsNextAsksOff = true
    state.stopped.notClosedBecause = 'Changes not committed'
    stoppedQuietly()
    after(QUIET)
    expect(told).toEqual([['t1', { ask: 'about-not-closing', why: 'Changes not committed' }]])

    nudge.turnStarted('t1')
    askedAQuestion()
    nudge.didSomething('t1')
    nudge.turnEnded('t1', A_NORMAL_TURN)
    after(10 * QUIET)
    expect(told).toEqual([['t1', { ask: 'about-not-closing', why: 'Changes not committed' }]])
  })
})

describe('what a stopped session is told', () => {
  it('to first decide whether the owner needs to hear from it: ask nothing only when the owner said they will come back once something is done or it only waits on work it started; ask for a go-ahead it stopped for; ask now about what waits on the owner’s decision, such as a pull request ready to merge, even while other work runs; otherwise ask what comes next, with the question tool its own agent has, in the owner’s language, with no closing or deleting option first', () => {
    const words = nudgeWords(ASK_THE_OWNER, 'ask_the_person')
    expect(words).toContain('First decide whether the owner needs to hear from you now')
    expect(words).toContain(
      'Ask nothing, and end with one short line, only when the owner said they will come back to you once something is done'
    )
    expect(words).toContain(
      'or when you only wait on work you started (another session, a background command) and nothing needs the owner'
    )
    expect(words).toContain(
      "If you stopped for the owner's go-ahead, ask for it with ask_the_person"
    )
    expect(words).toContain('a pull request ready to merge')
    expect(words).toContain(
      'ask about it now with ask_the_person, even while other work still runs'
    )
    expect(words).toContain('Otherwise ask the owner what comes next with ask_the_person')
    expect(words).toContain("Ask in the owner's language")
    expect(words).toContain('Never put closing or deleting as the first option')
  })

  it('a scheduled run held open is told what keeps it from closing, to tell the owner and ask what to do with its own question tool, in the owner’s language, without putting deleting or discarding work first', () => {
    const words = nudgeWords(
      { ask: 'about-not-closing', why: 'Changes not committed' },
      'ask_the_person'
    )
    expect(words).toContain('Changes not committed')
    expect(words).toContain('ask_the_person')
    expect(words).toContain("in the owner's language")
    expect(words).toContain('never put deleting or discarding work as the first option')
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

  it('a nudged turn in which the session neither asks nor works only answered the nudge, as when it decided the owner will come back to it: it is not told again, not even a second time', () => {
    const { told, noted, nudge, after } = nudged()
    expect(nudge.onlyAnswersANudge('t1')).toBe(true)
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: true })
    after(10 * QUIET)
    expect(told).toEqual([['t1', ASK_THE_OWNER]])
    expect(noted).toContain('not told: it-answered-a-nudge-without-asking')
  })

  it('a session that only answered a nudge is told again once a later turn of its own stops quietly, and again only once per such turn', () => {
    const { told, nudge, after, askedAQuestion } = nudged()
    nudge.turnEnded('t1', A_NORMAL_TURN)
    after(10 * QUIET)
    expect(told).toHaveLength(1)

    nudge.turnStarted('t1')
    nudge.turnEnded('t1', A_NORMAL_TURN)
    after(QUIET)
    expect(told).toHaveLength(2)

    nudge.turnStarted('t1')
    askedAQuestion()
    nudge.turnEnded('t1', A_NORMAL_TURN)
    after(QUIET)
    expect(told).toHaveLength(3)

    nudge.turnStarted('t1')
    nudge.turnEnded('t1', A_NORMAL_TURN)
    after(10 * QUIET)
    expect(told).toHaveLength(3)
  })

  it('a nudged turn in which the session asked and then did something is a turn like any other: its reply counts, and left alone again it is told again', () => {
    const { told, nudge, after, askedAQuestion } = nudged()
    askedAQuestion('the question')
    nudge.didSomething('t1')
    nudge.dialogShows('t1', question('the question'))
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: false })
    after(QUIET)
    expect(told).toHaveLength(2)
  })

  it('a nudged turn in which the session asked and then only talked counts as a reply and is told to ask again as usual, while one interrupted with Esc is not told', () => {
    const { told, nudge, after, askedAQuestion } = nudged()
    askedAQuestion()
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: false })
    after(QUIET)
    expect(told).toHaveLength(2)

    const cancelled = nudged()
    cancelled.askedAQuestion()
    cancelled.nudge.turnEnded('t1', { cutShort: 'interrupted' })
    cancelled.after(10 * QUIET)
    expect(cancelled.told).toHaveLength(1)
  })

  it('a session whose nudge’s question Koloft closed for a message that then never came is told to ask again after a wait, whether or not Koloft heard its turn end before or after giving up', () => {
    for (const [beforeGiveUp, afterGiveUp] of [
      [() => {}, () => {}],
      [(n: StoppedNudge) => n.turnEnded('t1', { cutShort: 'interrupted' }), () => {}],
      [() => {}, (n: StoppedNudge) => n.turnEnded('t1', { cutShort: 'interrupted' })]
    ] as const) {
      const { told, nudge, after, askedAQuestion } = nudged()
      askedAQuestion()
      nudge.questionClosedForAMessage('t1')
      beforeGiveUp(nudge)
      nudge.leftWithoutItsQuestion('t1')
      afterGiveUp(nudge)
      after(QUIET - 1)
      expect(told).toHaveLength(1)
      after(1)
      expect(told).toEqual([
        ['t1', ASK_THE_OWNER],
        ['t1', ASK_THE_OWNER]
      ])
    }
  })

  it('a Koloft-closed question whose turnEnded arrived first never swallows the owner pressing Esc on a later question', () => {
    const { told, nudge, after, askedAQuestion } = nudged()
    askedAQuestion()
    nudge.turnEnded('t1', { cutShort: 'interrupted' })
    nudge.questionClosedForAMessage('t1')
    nudge.leftWithoutItsQuestion('t1')
    after(QUIET)
    expect(told).toHaveLength(2)

    nudge.turnStarted('t1')
    askedAQuestion()
    nudge.turnEnded('t1', { cutShort: 'interrupted' })
    after(10 * QUIET)
    expect(told).toHaveLength(2)
  })

  it('a nudged turn whose question Koloft closed for a message, and that then goes on with that message and only talks, is no longer the nudge’s: left alone it is told again', () => {
    const { told, nudge, after, askedAQuestion } = nudged()
    askedAQuestion()
    nudge.questionClosedForAMessage('t1')
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: false })
    after(QUIET)
    expect(told).toHaveLength(2)
  })

  it('an agent that says it started working again once its question was answered has started no new turn: the turn is still the nudge’s', () => {
    const { state, told, nudge, after, askedAQuestion } = nudged()
    askedAQuestion('Q')
    state.status.set('t1', 'approval')
    nudge.turnStarted('t1')
    state.status.set('t1', 'waiting')
    expect(nudge.dialogShows('t1', question('Q'))).toBe(true)
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: false })
    after(QUIET)
    expect(told).toHaveLength(2)
  })

  it('an ordinary turn in which the session asked and then only talked is told as usual', () => {
    const w = world()
    w.nudge.turnStarted('t1')
    w.askedAQuestion()
    w.nudge.turnEnded('t1', A_NORMAL_TURN)
    w.after(QUIET)
    expect(w.told).toHaveLength(1)
  })

  it('a question from the turn before does not count for the nudged turn', () => {
    const w = world()
    w.nudge.turnStarted('t1')
    w.askedAQuestion()
    w.nudge.turnEnded('t1', A_NORMAL_TURN)
    w.after(QUIET)
    w.nudge.turnStarted('t1')
    expect(w.nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: true })
  })

  it('the next turn someone else starts is an ordinary one again', () => {
    const { nudge } = nudged()
    nudge.turnEnded('t1', A_NORMAL_TURN)
    nudge.turnStarted('t1')
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: false })
  })

  it('a turn that starts long after the nudge was sent is not the nudge’s', () => {
    const w = world()
    w.stoppedQuietly()
    w.after(QUIET)
    w.state.now += A_TOLD_SESSION_STARTS_ITS_TURN_WITHIN_MS + 1
    w.nudge.turnStarted('t1')
    expect(w.nudge.onlyAnswersANudge('t1')).toBe(false)
  })

  it('a turn that ends right after the nudge with no start seen is still the nudge’s, so a session that does not ask is told once and not in a loop', () => {
    const { told, nudge, after, stoppedQuietly } = world()
    stoppedQuietly()
    after(QUIET)
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: true })
    after(10 * QUIET)
    expect(told).toHaveLength(1)
  })

  it('a turn that starts after the owner sent a prompt of their own in the tab is the owner’s, however soon after the nudge', () => {
    const w = world()
    w.stoppedQuietly()
    w.after(QUIET)
    w.state.promptSentAt = w.state.now
    w.nudge.turnStarted('t1')
    expect(w.nudge.onlyAnswersANudge('t1')).toBe(false)
  })

  it('a nudge the session did not take starts no nudged turn', async () => {
    const { state, nudge, after, stoppedQuietly } = world()
    state.takesWhatItIsTold = false
    stoppedQuietly()
    after(QUIET)
    await Promise.resolve()
    await Promise.resolve()
    nudge.turnStarted('t1')
    expect(nudge.onlyAnswersANudge('t1')).toBe(false)
  })
})

describe('StoppedNudge — which question is the nudge’s', () => {
  it("only the first question of a turn the nudge started is the nudge's question: one asked in the owner's own turn, or after the owner answered it, is not", () => {
    const { state, nudge, after, stoppedQuietly, askedAQuestion } = world()
    nudge.turnStarted('t1')
    expect(askedAQuestion()).toBe(false)

    stoppedQuietly()
    after(QUIET)
    nudge.turnStarted('t1')
    state.status.set('t1', 'approval')
    expect(askedAQuestion('the nudge’s')).toBe(true)

    nudge.turnStarted('t1')
    expect(nudge.dialogShows('t1', question('the nudge’s'))).toBe(true)
    state.status.set('t1', 'working')
    expect(askedAQuestion()).toBe(false)
  })

  it.each([
    ['a permission box', PERMISSION_BOX],
    ["a tool's approval, which reaches Koloft as a question,", TOOL_APPROVAL]
  ])(
    "%s the nudged turn shows before its question is not the nudge's question and does not use it up, whether it closes first or is replaced by the question, and the question stays the nudge's however often it is looked at",
    (_name, box) => {
      for (const closesFirst of [true, false]) {
        const { nudge, after, stoppedQuietly } = world()
        stoppedQuietly()
        after(QUIET)
        nudge.turnStarted('t1')
        nudge.dialogOpened('t1')
        expect(nudge.dialogShows('t1', box)).toBe(false)
        if (closesFirst) {
          nudge.dialogClosed('t1')
          nudge.dialogOpened('t1')
        }
        expect(nudge.dialogShows('t1', question('Q'))).toBe(true)
        expect(nudge.dialogShows('t1', question('Q'))).toBe(true)
      }
    }
  )

  it("the nudge's open question does not count again when it comes back under another id, as Claude's does once its hook holds it, or after a permission box shown over it, while a new question in the same dialog does, and is not the nudge's", () => {
    const { nudge, after, stoppedQuietly, askedAQuestion } = world()
    stoppedQuietly()
    after(QUIET)
    nudge.turnStarted('t1')
    expect(askedAQuestion('Q')).toBe(true)
    expect(nudge.dialogShows('t1', question('Q', 'its id once a hook holds it'))).toBe(true)
    expect(nudge.dialogShows('t1', PERMISSION_BOX)).toBe(false)
    expect(nudge.dialogShows('t1', question('Q'))).toBe(true)
    expect(nudge.dialogShows('t1', question('Q2'))).toBe(false)
  })

  it("the same question asked again in a later dialog of the nudged turn, after the first was answered, is not the nudge's", () => {
    const { nudge, after, stoppedQuietly, askedAQuestion } = world()
    stoppedQuietly()
    after(QUIET)
    nudge.turnStarted('t1')
    expect(askedAQuestion('Q')).toBe(true)
    nudge.dialogClosed('t1')
    expect(askedAQuestion('Q')).toBe(false)
  })

  it('a question read while Koloft knows of no open dialog is not known to be or not be the nudge’s yet, and is counted once its dialog opens', () => {
    const { nudge, after, stoppedQuietly, askedAQuestion } = world()
    stoppedQuietly()
    after(QUIET)
    nudge.turnStarted('t1')
    nudge.dialogOpened('t1')
    nudge.dialogShows('t1', PERMISSION_BOX)
    nudge.dialogClosed('t1')
    expect(nudge.dialogShows('t1', question('Q'))).toBeUndefined()
    expect(askedAQuestion('Q')).toBe(true)
  })

  it("a dialog that closed before Koloft could read what it asked may have been a question, so the next question of that nudged turn is not taken for the nudge's", () => {
    const { nudge, after, stoppedQuietly, askedAQuestion } = world()
    stoppedQuietly()
    after(QUIET)
    nudge.turnStarted('t1')
    nudge.dialogOpened('t1')
    nudge.dialogClosed('t1')
    expect(askedAQuestion()).toBe(false)
  })

  it('a question already showing before Koloft saw any turn of the tab, or in a turn that began before Koloft opened, is not known to be or not be the nudge’s; one asked in a later turn is known not to be', () => {
    const beganBeforeKoloftOpened = true
    expect(world().askedAQuestion()).toBeUndefined()

    const { nudge, askedAQuestion } = world()
    nudge.turnStarted('t1', beganBeforeKoloftOpened)
    expect(askedAQuestion()).toBeUndefined()
    nudge.dialogClosed('t1')
    nudge.turnStarted('t1')
    expect(askedAQuestion()).toBe(false)
  })

  it('a session Koloft closed the question of is told to ask it again, and the question it then asks is again the nudge’s', () => {
    const { state, told, nudge, askedAQuestion } = world()
    nudge.askAgain('t1')
    expect(told).toEqual([['t1', { ask: 'again' }]])
    nudge.turnStarted('t1')
    state.status.set('t1', 'approval')
    expect(askedAQuestion()).toBe(true)
    expect(nudgeWords({ ask: 'again' }, 'its_question_tool')).toContain('its_question_tool')
  })

  it('a session told to ask again a question of its own is handed the question Koloft kept, as its own record may not hold it, and the question it then asks is not the nudge’s', () => {
    const { state, told, nudge, askedAQuestion } = world()
    nudge.askAgain('t1', { kind: 'questions', question: 'Ship it?\n- Yes\n- No', itsOwn: true })
    expect(told).toEqual([['t1', { ask: 'again', question: 'Ship it?\n- Yes\n- No' }]])
    nudge.turnStarted('t1')
    state.status.set('t1', 'approval')
    expect(askedAQuestion()).toBe(false)
    const words = nudgeWords({ ask: 'again', question: 'Ship it?\n- Yes\n- No' }, 'its_tool')
    expect(words).toContain(nudgeWords({ ask: 'again' }, 'its_tool'))
    expect(words).toContain('Ship it?\n- Yes\n- No')
  })

  it('a session told to ask its closed question again that ends without asking is not switched to a generic next-step nudge', () => {
    const { told, nudge, after } = world()
    nudge.askAgain('t1', { kind: 'questions', question: 'Ship it?\n- Yes\n- No', itsOwn: true })
    nudge.turnStarted('t1')
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: true })
    after(10 * QUIET)
    expect(told).toEqual([['t1', { ask: 'again', question: 'Ship it?\n- Yes\n- No' }]])
  })

  it('a session told to show its closed plan again gets the plan text unless it is only the placeholder, and ending without showing it does not trigger a generic nudge', () => {
    const { told, nudge, after } = world()
    nudge.askAgain('t1', { kind: 'plan', plan: '1. Migrate DB\n2. Run tests' })
    expect(told).toEqual([['t1', { ask: 'show-plan-again', plan: '1. Migrate DB\n2. Run tests' }]])

    const wordsWithPlan = nudgeWords(
      { ask: 'show-plan-again', plan: '1. Migrate DB\n2. Run tests' },
      'its_tool'
    )
    expect(wordsWithPlan).toContain(SHOW_PLAN_AGAIN)
    expect(wordsWithPlan).toContain('1. Migrate DB\n2. Run tests')

    const wordsPlaceholder = nudgeWords(
      { ask: 'show-plan-again', plan: PLAN_IS_IN_ITS_SESSION },
      'its_tool'
    )
    expect(wordsPlaceholder).toBe(SHOW_PLAN_AGAIN)

    nudge.turnStarted('t1')
    expect(nudge.turnEnded('t1', A_NORMAL_TURN)).toEqual({ onlyAnsweredANudge: true })
    after(10 * QUIET)
    expect(told).toHaveLength(1)
  })

  it('a forgotten tab is neither counted nor remembered as nudged', () => {
    const { told, nudge, after, stoppedQuietly } = world()
    stoppedQuietly()
    after(QUIET)
    nudge.turnStarted('t1')
    nudge.forget('t1')
    expect(nudge.onlyAnswersANudge('t1')).toBe(false)
    after(10 * QUIET)
    expect(told).toHaveLength(1)
  })
})

describe('StoppedNudge — a session that slept or survived a restart without having asked asks once woken', () => {
  it('stays quiet while its tab is gone and asks once woken under a new tab, including across a Koloft restart', () => {
    const { state, told, nudge, after, stoppedQuietly } = world()
    state.sessionId.set('t1', 'sid-1')
    stoppedQuietly('t1')
    expect(state.owed).toEqual(['sid-1'])

    state.status.delete('t1')
    nudge.forget('t1')
    after(10 * QUIET)
    expect(told).toEqual([])
    expect(state.owed).toEqual(['sid-1'])

    const restarted = world({ lastRunOwed: state.owed })
    restarted.after(10 * QUIET)
    expect(restarted.told).toEqual([])

    restarted.state.sessionId.set('t2', 'sid-1')
    restarted.state.status.set('t2', 'waiting')
    restarted.nudge.sessionBound('t2', 'sid-1')
    restarted.after(QUIET - 1)
    expect(restarted.told).toEqual([])
    restarted.after(1)
    expect(restarted.told).toEqual([['t2', ASK_THE_OWNER]])

    restarted.nudge.turnStarted('t2')
    restarted.nudge.turnEnded('t2', A_NORMAL_TURN)
    expect(restarted.state.owed).toEqual([])
    restarted.after(10 * QUIET)
    expect(restarted.told).toHaveLength(1)
  })

  it('a helper whose reply was already with its open starter is, after a Koloft restart and again after the next, neither told to report nor to ask the owner while that starter is open, and asks the owner itself within one wait of the starter being gone', () => {
    const first = world()
    first.state.sessionId.set('t1', 'helper-id')
    first.state.stopped.openStarter = 'starter-id'
    first.state.stopped.itsStarterMayStillHaveATab = true
    first.state.stopped.replyWentToItsOpenStarter = true
    first.stoppedQuietly('t1')
    first.nudge.settleOwed('t1')
    first.after(QUIET)
    expect(first.told).toEqual([])
    expect(first.state.owed).toEqual(['helper-id'])
    expect(first.state.repliedToItsStarter).toEqual(['helper-id'])

    const second = restartedFrom(first, 't2', 'helper-id')
    for (let wait = 0; wait < 10; wait++) second.after(QUIET)
    expect(second.told).toEqual([])
    expect(second.noted).toContain('not told: its-reply-went-to-its-open-starter')
    expect(second.noted).not.toContain('told to report to its starter')

    second.state.sessionId.set('t3', 'other-id')
    second.state.status.set('t3', 'waiting')
    second.stoppedQuietly('t3')
    expect(second.state.owed).toEqual(['helper-id', 'other-id'])

    const third = restartedFrom(second, 't4', 'helper-id')
    for (let wait = 0; wait < 10; wait++) third.after(QUIET)
    expect(third.told).toEqual([])

    third.state.stopped.openStarter = undefined
    for (let wait = 0; wait < 10; wait++) third.after(QUIET)
    expect(third.told).toEqual([])

    third.state.stopped.itsStarterMayStillHaveATab = false
    third.after(QUIET)
    expect(third.told).toEqual([['t4', ASK_THE_OWNER]])
  })

  it('a helper whose reply was with its starter, whose starter comes back asleep or is still being reopened after a Koloft restart, is neither told to report nor to ask the owner until that starter has no tab for good, and then asks the owner itself', () => {
    const first = world()
    first.state.sessionId.set('t1', 'helper-id')
    first.state.stopped.openStarter = 'starter-id'
    first.state.stopped.itsStarterMayStillHaveATab = true
    first.state.stopped.replyWentToItsOpenStarter = true
    first.stoppedQuietly('t1')
    first.nudge.settleOwed('t1')

    const restarted = restartedFrom(first, 't2', 'helper-id')
    restarted.state.stopped.openStarter = undefined
    for (let wait = 0; wait < 10; wait++) restarted.after(QUIET)
    expect(restarted.told).toEqual([])

    restarted.state.stopped.itsStarterMayStillHaveATab = false
    restarted.after(QUIET)
    expect(restarted.told).toEqual([['t2', ASK_THE_OWNER]])
  })

  it('a helper the owner typed into that stopped without reporting is still told to report to its starter after a Koloft restart, and so is one whose reply was with its starter until the owner typed into it after a restart, across the next restart', () => {
    const typedBefore = world()
    typedBefore.state.sessionId.set('t1', 'helper-id')
    typedBefore.state.stopped.openStarter = 'starter-id'
    typedBefore.state.stopped.itsStarterMayStillHaveATab = true
    typedBefore.state.stopped.replyWentToItsOpenStarter = true
    typedBefore.stoppedQuietly('t1')
    typedBefore.nudge.settleOwed('t1')
    expect(typedBefore.state.repliedToItsStarter).toEqual(['helper-id'])
    typedBefore.state.stopped.replyWentToItsOpenStarter = false
    typedBefore.stoppedQuietly('t1')
    typedBefore.nudge.settleOwed('t1')
    expect(typedBefore.told).toEqual([])
    expect(typedBefore.state.owed).toEqual(['helper-id'])
    expect(typedBefore.state.repliedToItsStarter).toEqual([])

    const afterIt = restartedFrom(typedBefore, 't2', 'helper-id')
    afterIt.after(QUIET)
    expect(afterIt.told).toEqual([['t2', REPORT_TO_ITS_STARTER]])

    const replied = world()
    replied.state.sessionId.set('t1', 'helper-id')
    replied.state.stopped.openStarter = 'starter-id'
    replied.state.stopped.itsStarterMayStillHaveATab = true
    replied.state.stopped.replyWentToItsOpenStarter = true
    replied.stoppedQuietly('t1')
    replied.nudge.settleOwed('t1')

    const typedAfter = restartedFrom(replied, 't2', 'helper-id')
    typedAfter.after(QUIET)
    expect(typedAfter.told).toEqual([])
    typedAfter.stoppedQuietly('t2')
    typedAfter.nudge.settleOwed('t2')
    expect(typedAfter.state.owed).toEqual(['helper-id'])
    expect(typedAfter.state.repliedToItsStarter).toEqual([])

    const next = restartedFrom(typedAfter, 't3', 'helper-id')
    next.after(QUIET)
    expect(next.told).toEqual([['t3', REPORT_TO_ITS_STARTER]])
  })

  it('still picks up a woken session when its waiting status arrives after bound', () => {
    const { state, told, nudge, after } = world({ lastRunOwed: ['sid-1'] })
    state.sessionId.set('t2', 'sid-1')
    state.status.delete('t2')
    nudge.sessionBound('t2', 'sid-1')
    after(10 * QUIET)
    expect(told).toEqual([])

    state.status.set('t2', 'waiting')
    nudge.becameQuiet('t2')
    after(QUIET)
    expect(told).toEqual([['t2', ASK_THE_OWNER]])
  })

  it('keeps the owed nudge if the nudge turn is interrupted by a restart before asking or ending', () => {
    const { state, nudge, after, stoppedQuietly } = world()
    state.sessionId.set('t1', 'sid-1')
    stoppedQuietly('t1')
    after(QUIET)
    nudge.turnStarted('t1')
    expect(state.owed).toEqual(['sid-1'])

    const restarted = world({ lastRunOwed: state.owed })
    restarted.state.sessionId.set('t2', 'sid-1')
    restarted.state.status.set('t2', 'waiting')
    restarted.nudge.sessionBound('t2', 'sid-1')
    restarted.after(QUIET)
    expect(restarted.told).toEqual([['t2', ASK_THE_OWNER]])
  })

  it('does not owe a nudge when the session already asked, was cut short, only answered a nudge, was routed elsewhere, or started over', () => {
    const asked = world()
    asked.state.sessionId.set('t1', 'sid-1')
    asked.stoppedQuietly('t1')
    asked.askedAQuestion()
    expect(asked.state.owed).toEqual([])

    for (const cutShort of ['interrupted', 'failed'] as const) {
      const cut = world()
      cut.state.sessionId.set('t1', 'sid-1')
      cut.nudge.turnStarted('t1')
      cut.nudge.turnEnded('t1', { cutShort })
      expect(cut.state.owed).toEqual([])
    }

    const routed = world()
    routed.state.sessionId.set('t1', 'sid-1')
    routed.state.stopped.replyWentElsewhere = true
    routed.stoppedQuietly('t1')
    routed.nudge.settleOwed('t1')
    expect(routed.state.owed).toEqual([])

    const cleared = world()
    cleared.state.sessionId.set('t1', 'sid-1')
    cleared.stoppedQuietly('t1')
    cleared.state.sessionId.set('t1', 'sid-2')
    cleared.nudge.forget('t1', true)
    expect(cleared.state.owed).toEqual([])
  })

  it('a live tab whose nudge failed or never started a turn is not nudged again on idle or same-session rebind', async () => {
    const { state, told, noted, nudge, after, stoppedQuietly, theTellAnswered } = world()
    state.sessionId.set('t1', 'sid-1')
    state.takesWhatItIsTold = false
    stoppedQuietly('t1')
    after(QUIET)
    await theTellAnswered()
    expect(told).toHaveLength(1)

    state.status.set('t1', 'idle')
    nudge.becameQuiet('t1')
    nudge.sessionBound('t1', 'sid-1')
    after(10 * QUIET)
    expect(told).toHaveLength(1)
    expect(noted).not.toContain('woke without having asked')
  })

  it('switching a tab to another session drops the old owed session, resets prior nudge state, and resumes an owed target session', () => {
    const { state, told, nudge, after, stoppedQuietly } = world({ lastRunOwed: ['sid-3'] })
    state.sessionId.set('t1', 'sid-1')
    stoppedQuietly('t1')
    after(QUIET)
    nudge.turnStarted('t1')
    nudge.turnEnded('t1', A_NORMAL_TURN)
    expect(told).toHaveLength(1)

    state.sessionId.set('t1', 'sid-2')
    nudge.sessionBound('t1', 'sid-2')
    expect(state.owed).toEqual(['sid-3'])
    after(10 * QUIET)
    expect(told).toHaveLength(1)

    state.sessionId.set('t1', 'sid-3')
    nudge.sessionBound('t1', 'sid-3')
    after(QUIET)
    expect(told).toHaveLength(2)
  })

  it('a woken tab whose status becomes readable without a status event is picked up on check', () => {
    const { state, told, nudge, after } = world({ lastRunOwed: ['sid-1'] })
    state.sessionId.set('t2', 'sid-1')
    state.status.delete('t2')
    nudge.sessionBound('t2', 'sid-1')
    state.status.set('t2', 'idle')
    after(0)
    after(QUIET)
    expect(told).toEqual([['t2', ASK_THE_OWNER]])
  })

  it('does not nudge on wake when the session already has an ask, is not eligible, or the owner took over while asleep', () => {
    const already = world({ lastRunOwed: ['sid-1'] })
    already.state.sessionId.set('t2', 'sid-1')
    already.state.status.set('t2', 'waiting')
    already.state.alreadyAsking = true
    already.nudge.sessionBound('t2', 'sid-1')
    already.after(10 * QUIET)
    expect(already.told).toEqual([])
    expect(already.state.owed).toEqual([])

    const ineligible = world({ lastRunOwed: ['sid-3'] })
    ineligible.state.sessionId.set('t2', 'sid-3')
    ineligible.state.status.set('t2', 'waiting')
    ineligible.state.stopped.koloftsOwn = true
    ineligible.nudge.sessionBound('t2', 'sid-3')
    ineligible.after(10 * QUIET)
    expect(ineligible.told).toEqual([])
    expect(ineligible.state.owed).toEqual([])
    expect(ineligible.noted).not.toContain('woke without having asked')

    const typed = world({ lastRunOwed: ['sid-2'] })
    typed.state.sessionId.set('t2', 'sid-2')
    typed.state.status.set('t2', 'waiting')
    typed.nudge.sessionBound('t2', 'sid-2')
    typed.nudge.ownerTookOver('t2', 'sid-2')
    typed.after(10 * QUIET)
    expect(typed.told).toEqual([])
    expect(typed.state.owed).toEqual([])
  })

  it('drops owed sessions that are archived or gone from disk since last run, keeping new ones from this run', () => {
    const { state, nudge, stoppedQuietly } = world({ lastRunOwed: ['old-gone', 'old-here'] })
    state.sessionId.set('t1', 'new-here')
    stoppedQuietly('t1')
    nudge.forgetLastRunGone((id) => id === 'old-here')
    expect(state.owed).toEqual(['old-here', 'new-here'])
    nudge.forgetSession('old-here')
    expect(state.owed).toEqual(['new-here'])
  })

  it('a self-closing run keeps its owed nudge until it closes for good, so sleeping while held open still wakes to ask', () => {
    const closed = world()
    closed.state.sessionId.set('t1', 'sid-closed')
    closed.state.stopped.closesItselfWhenDone = true
    closed.stoppedQuietly('t1')
    closed.nudge.settleOwed('t1')
    expect(closed.state.owed).toEqual(['sid-closed'])
    closed.nudge.forget('t1', true)
    expect(closed.state.owed).toEqual([])

    const heldOpen = world()
    heldOpen.state.sessionId.set('t1', 'sid-held')
    heldOpen.state.stopped.closesItselfWhenDone = true
    heldOpen.stoppedQuietly('t1')
    heldOpen.nudge.settleOwed('t1')
    heldOpen.state.stopped.closesItselfWhenDone = false
    heldOpen.state.stopped.notClosedBecause = 'Changes not committed'
    heldOpen.state.status.delete('t1')
    heldOpen.nudge.forget('t1')
    expect(heldOpen.state.owed).toEqual(['sid-held'])

    const woken = world({ lastRunOwed: heldOpen.state.owed })
    woken.state.sessionId.set('t2', 'sid-held')
    woken.state.status.set('t2', 'waiting')
    woken.nudge.sessionBound('t2', 'sid-held')
    woken.after(QUIET)
    expect(woken.told).toEqual([['t2', ASK_THE_OWNER]])
  })

  it('a tab that was held waiting on other work is kept awake until the turn its nudge starts, while an ordinary quiet tab is not before its nudge', () => {
    const w = world()
    w.stoppedQuietly('t1')
    expect(w.nudge.keptAwakeForItsNudge('t1')).toBe(false)
    w.state.waitsOnAnother = true
    w.after(1_000)
    expect(w.nudge.keptAwakeForItsNudge('t1')).toBe(true)
    w.state.waitsOnAnother = false
    w.after(QUIET - 1_000)
    expect(w.nudge.keptAwakeForItsNudge('t1')).toBe(true)
    w.after(1_000)
    expect(w.told).toEqual([['t1', ASK_THE_OWNER]])
    expect(w.nudge.keptAwakeForItsNudge('t1')).toBe(true)
    w.nudge.turnStarted('t1')
    expect(w.nudge.keptAwakeForItsNudge('t1')).toBe(false)
  })

  it('a told tab whose nudged turn never starts is no longer kept awake once a told session would have started it and its nudge is no longer being delivered, while a message on its way to a tab that was not told does not keep it awake', () => {
    const w = world()
    w.stoppedQuietly('t1')
    w.state.messageOnItsWay = true
    expect(w.nudge.keptAwakeForItsNudge('t1')).toBe(false)
    w.state.messageOnItsWay = false
    w.after(QUIET)
    expect(w.told).toEqual([['t1', ASK_THE_OWNER]])
    expect(w.nudge.keptAwakeForItsNudge('t1')).toBe(true)
    w.state.messageOnItsWay = true
    w.state.now += A_TOLD_SESSION_STARTS_ITS_TURN_WITHIN_MS + 1
    expect(w.nudge.keptAwakeForItsNudge('t1')).toBe(true)
    w.state.messageOnItsWay = false
    expect(w.nudge.keptAwakeForItsNudge('t1')).toBe(false)
  })
})
