import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionsHeldByTabs } from '../../src/main/sessionsHeldByTabs'

const TAB = 'pty-window'
const TAB_TAKEN_BACK = 'pty-taken-back'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function aMomentLater(): number {
  vi.advanceTimersByTime(1000)
  return Date.now()
}

function koloft() {
  const earlierIds = new Map<string, string[]>()
  const held = new SessionsHeldByTabs((tabId) => [tabId, ...(earlierIds.get(tabId) ?? [])])
  return { held, earlierIds }
}

// CC§5
describe('the session a tab held when a task was typed in its list, asked for only later', () => {
  it('is the one of that moment though the tab went to another session by /resume or /branch since, and the next one for a task typed after that', () => {
    const { held } = koloft()
    held.bound(TAB, 'sid-typed-in')
    const typed = aMomentLater()
    aMomentLater()
    held.bound(TAB, 'sid-branch')
    const typedInTheBranch = aMomentLater()
    aMomentLater()
    held.bound(TAB, 'sid-resumed')

    expect(held.heldAt(TAB, typed)).toBe('sid-typed-in')
    expect(held.heldAt(TAB, typedInTheBranch)).toBe('sid-branch')
    expect(held.heldAt(TAB, aMomentLater())).toBe('sid-resumed')
    expect(held.heldAt('pty-unknown', typed)).toBeUndefined()
  })

  it('is the new id once that session went on under one, by /clear or moved with ←, also when the tab had left it by then', () => {
    const { held } = koloft()
    held.bound(TAB, 'sid-typed-in')
    const typed = aMomentLater()
    aMomentLater()
    held.carriedOn('sid-typed-in', 'sid-after-clear')
    held.bound(TAB, 'sid-after-clear')
    expect(held.heldAt(TAB, typed)).toBe('sid-after-clear')

    aMomentLater()
    held.bound(TAB, 'sid-resumed')
    held.carriedOn('sid-after-clear', 'sid-moved')
    expect(held.heldAt(TAB, typed)).toBe('sid-moved')
  })

  it('is found by the tab id the task names after the tab was taken back under a new one and closed, and is the one of that moment, whether the task was typed before the tab was taken back or after', () => {
    const { held, earlierIds } = koloft()
    held.bound(TAB, 'sid-first')
    const typedBeforeItWasTakenBack = aMomentLater()
    aMomentLater()
    held.bound(TAB, 'sid-before')
    aMomentLater()
    earlierIds.set(TAB_TAKEN_BACK, [TAB])
    held.bound(TAB_TAKEN_BACK, 'sid-before')
    aMomentLater()
    held.bound(TAB_TAKEN_BACK, 'sid-last')
    const typed = aMomentLater()
    earlierIds.delete(TAB_TAKEN_BACK)

    expect(held.heldAt(TAB, typedBeforeItWasTakenBack)).toBe('sid-first')
    expect(held.heldAt(TAB, typed)).toBe('sid-last')
  })

  it('is the first one Koloft saw there for a task typed before Koloft was started again', () => {
    const { held } = koloft()
    const typed = Date.now()
    aMomentLater()
    held.bound(TAB, 'sid-typed-in')
    aMomentLater()
    held.bound(TAB, 'sid-resumed')
    expect(held.heldAt(TAB, typed)).toBe('sid-typed-in')
  })
})
