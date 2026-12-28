import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserCdpOp } from '../../../../src/shared/types'

vi.mock('../../../../src/plugins/browser-control/main/cdpRelay', () => ({
  guestDrivenFromAnotherMachine: () => false,
  openForMachine: async () => undefined,
  sessionDrivingGuest: () => null
}))

const { CdpOps } = await import('../../../../src/plugins/browser-control/main/cdpOps')

function ops(
  answer?: (op: BrowserCdpOp) => object,
  windowOpen = true
): InstanceType<typeof CdpOps> {
  const made: InstanceType<typeof CdpOps> = new CdpOps({
    push: (_channel, op) => {
      const o = op as BrowserCdpOp
      if (answer) queueMicrotask(() => made.done({ opId: o.opId, ...answer(o) }))
      return windowOpen
    },
    sessionForTab: () => null,
    anotherLiveKoloftOwns: () => false,
    relayListensOn: () => {},
    addressThatOutlivesKoloft: () => ({ path: '' }),
    cameThroughAForward: () => false,
    addressItWasOpenedFrom: () => undefined,
    pagesThatReachEachOther: (guestId) => [guestId]
  })
  return made
}

afterEach(() => {
  vi.useRealTimers()
})

describe('what an agent driving a page hears when a tab operation fails, pinned so that moving it changes no character', () => {
  it('the window gives no answer within the budget', async () => {
    vi.useFakeTimers()
    const result = ops().op('mount', 's1', { targetId: 't1' })
    await vi.runAllTimersAsync()
    expect((await result).error).toBe('the Koloft window did not answer')
  })

  it('the window could not mount the tab and gave no reason', async () => {
    await expect(ops(() => ({ ok: false })).relay.mount('s1', 't1')).rejects.toThrow(
      /^could not open that tab$/
    )
  })

  it('the window could not create a tab and gave no reason', async () => {
    await expect(
      ops(() => ({ ok: false })).relay.create('s1', 'https://a.example/')
    ).rejects.toThrow(/^could not create a tab$/)
  })
})

describe('a tab operation fails at once, not after the budget, when the window cannot answer', () => {
  it('the window is closed when the operation is sent', async () => {
    vi.useFakeTimers()
    const result = ops(undefined, false).op('mount', 's1', { targetId: 't1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
    expect(await result).toMatchObject({ ok: false, error: 'could not reach the Koloft window' })
  })

  it('the window closes, or its new page comes up after a reload, while operations wait for an answer', async () => {
    vi.useFakeTimers()
    const made = ops()
    const results = [made.op('mount', 's1', { targetId: 't1' }), made.op('stage', 's2')]
    made.windowGone()
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
    for (const r of await Promise.all(results))
      expect(r).toMatchObject({ ok: false, error: 'the Koloft window closed or reloaded' })
  })
})
