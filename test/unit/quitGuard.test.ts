import { beforeEach, describe, expect, it } from 'vitest'
import {
  approve,
  approveAndRun,
  declineQuit,
  ownerChoseToStopAll,
  QUIT_ANSWER_GRACE_MS,
  quitDecision,
  quitsForAnUpdate,
  reset,
  sessionsRunOnAfterThisQuit,
  setQuitAsk,
  withApproval
} from '../../src/main/quitGuard'

beforeEach(() => declineQuit())

describe('B-26: quitDecision: before-quit cannot wait for an answer, so a quit is block, ask, remember the answer, quit again', () => {
  it('asks on the first ⌘Q — nothing has been approved yet', () => {
    expect(quitDecision(1000)).toBe('ask')
  })

  it('waits, rather than asking twice, while the first question is unanswered', () => {
    expect(quitDecision(1000)).toBe('ask')
    expect(quitDecision(1200)).toBe('wait')
    expect(quitDecision(1400)).toBe('wait')
  })

  it('honours an approval given BEFORE the question was ever asked, which is how the e2e suite closes the app without hanging', () => {
    approve(false)
    expect(quitDecision(1000)).toBe('allow')
  })

  it('allows the quit once the renderer has approved it, and keeps allowing', () => {
    expect(quitDecision(1000)).toBe('ask')
    approve(false)
    expect(quitDecision(1100)).toBe('allow')
    expect(quitDecision(1200)).toBe('allow')
  })

  it('lets a quit through once the grace window has run out, as one nobody answered, not as an approved one', () => {
    expect(quitDecision(1000)).toBe('ask')
    expect(quitDecision(1000 + QUIT_ANSWER_GRACE_MS - 1)).toBe('wait')
    expect(quitDecision(1000 + QUIT_ANSWER_GRACE_MS)).toBe('nobody-answered')
  })

  it('starts asking from scratch after a reset, deadline and all: once the dialog is up the silence deadline stops running against the user', () => {
    expect(quitDecision(1000)).toBe('ask')
    reset()
    expect(quitDecision(1000 + QUIT_ANSWER_GRACE_MS * 2)).toBe('ask')
  })

  it('forgets an approval on reset — a cancelled quit must be asked about again', () => {
    approve(false)
    reset()
    expect(quitDecision(1000)).toBe('ask')
  })

  it('spends the approval: a quit that was allowed and then vetoed later asks again on the next quit', () => {
    quitDecision(1000)
    approve(false)
    expect(quitDecision(1100)).toBe('allow')
    reset()
    expect(quitDecision(1200)).toBe('ask')
  })
})

describe('B-26: withApproval: the updater bundle swap and Restart relaunch skip before-quit, so neither acts before the unsaved answer', () => {
  const ran: string[] = []
  const act = (): void => void ran.push('did it')

  beforeEach(() => {
    ran.length = 0
    setQuitAsk(() => true)
  })

  it('acts at once when there is no renderer to ask — nothing can be unsaved', () => {
    setQuitAsk(() => false)
    expect(withApproval(act, 1000)).toBe('ran')
    expect(ran).toEqual(['did it'])
  })

  it('acts at once when the quit is already approved', () => {
    approve(false)
    expect(withApproval(act, 1000)).toBe('ran')
    expect(ran).toEqual(['did it'])
  })

  it('waits for the answer, then acts on approval — and not the plain quit instead', () => {
    const fallback = (): void => void ran.push('plain quit')
    expect(withApproval(act, 1000)).toBe('waiting')
    expect(ran).toEqual([])
    approveAndRun(fallback, false)
    expect(ran).toEqual(['did it'])
  })

  it('never acts when the user cancels, and does not act on a LATER quit either', () => {
    const fallback = (): void => void ran.push('plain quit')
    expect(withApproval(act, 1000)).toBe('waiting')
    declineQuit()
    expect(ran).toEqual([])
    expect(quitDecision(2000)).toBe('ask')
    approveAndRun(fallback, false)
    expect(ran).toEqual(['plain quit'])
  })

  it('unwinds the caller on a cancel — the installer must not stay latched', () => {
    withApproval(act, 1000, () => void ran.push('unwound'))
    declineQuit()
    expect(ran).toEqual(['unwound'])
  })

  it('does not unwind once the action has gone ahead', () => {
    withApproval(act, 1000, () => void ran.push('unwound'))
    approveAndRun(() => {}, false)
    declineQuit()
    expect(ran).toEqual(['did it'])
  })

  it('falls back to the plain quit when nothing was waiting', () => {
    const fallback = (): void => void ran.push('plain quit')
    approveAndRun(fallback, false)
    expect(ran).toEqual(['plain quit'])
  })
})

describe('whether the sessions on this Mac run on after the quit', () => {
  const quitAnd = (): void => {}

  it('is what the owner answered, and a cancelled quit leaves no answer for the next one', () => {
    approveAndRun(quitAnd, true)
    expect(sessionsRunOnAfterThisQuit()).toBe(true)
    declineQuit()
    expect(sessionsRunOnAfterThisQuit()).toBe(false)
    approveAndRun(quitAnd, false)
    expect(sessionsRunOnAfterThisQuit()).toBe(false)
  })

  it('the owner chose to stop them all only by answering so: not by a quit that asked nothing, one answered “Keep running & quit”, an update’s restart, or a “Stop all & quit” that was then called off', () => {
    expect(ownerChoseToStopAll()).toBe(false)
    for (const [answer, choseIt] of [
      [undefined, false],
      [true, false],
      [false, true]
    ] as const) {
      approveAndRun(quitAnd, answer)
      expect(ownerChoseToStopAll()).toBe(choseIt)
      declineQuit()
      expect(ownerChoseToStopAll()).toBe(false)
    }
    setQuitAsk(() => true)
    withApproval(quitAnd, 1000)
    approveAndRun(quitAnd, false)
    expect(ownerChoseToStopAll()).toBe(false)
  })

  it("is yes for an update's restart, with a window to ask about unsaved files or without one, and the window is told it is an update so it asks nothing else; an update the owner called off keeps nothing running at the next quit", () => {
    let knownAsAnUpdateWhenAsked = false
    setQuitAsk(() => {
      knownAsAnUpdateWhenAsked = quitsForAnUpdate()
      return true
    })
    withApproval(quitAnd, 1000)
    expect(knownAsAnUpdateWhenAsked).toBe(true)
    declineQuit()
    approveAndRun(quitAnd, false)
    expect(sessionsRunOnAfterThisQuit()).toBe(false)

    declineQuit()
    withApproval(quitAnd, 1000)
    approveAndRun(quitAnd, false)
    expect(sessionsRunOnAfterThisQuit()).toBe(true)

    declineQuit()
    setQuitAsk(() => false)
    withApproval(quitAnd, 1000)
    expect(sessionsRunOnAfterThisQuit()).toBe(true)
  })
})
