import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionRuntime, type TurnOverEdge } from '../../../../src/core/agent/sessionRuntime'

const runtime = new SessionRuntime()
const TAB = 'tab-1'

afterEach(() => runtime.forget(TAB))

describe('a session has finished all its work only once its turn ended and nothing it started still runs', () => {
  it('a plain finished turn is finished', async () => {
    runtime.recordTurn(TAB, 'ended')
    expect(await runtime.stillWorking(TAB)).toBe(false)
  })

  it('a session that stopped to ask a question is not finished, and shows as needing the owner like an approval', async () => {
    runtime.recordTurn(TAB, 'input')
    expect(await runtime.stillWorking(TAB)).toBe(true)
    expect(runtime.statusOf(TAB)).toBe('approval')
  })

  it('a finished turn with background work still listed is not finished, until the list drains', async () => {
    runtime.recordTurn(TAB, 'ended')
    runtime.setBackground(TAB, [
      { id: 's1', kind: 'server', label: 'npm run dev', state: 'waiting' }
    ])
    expect(await runtime.stillWorking(TAB)).toBe(true)
    runtime.setBackground(TAB, [])
    expect(await runtime.stillWorking(TAB)).toBe(false)
  })

  it('what a finished turn left behind is parked only while every item of it waits: one at work, one of unknown state, or a turn not over yet parks nothing', () => {
    const server = { id: 's1', kind: 'server', label: 'npm run dev', state: 'waiting' } as const
    const monitor = {
      id: 'm1',
      kind: 'monitor',
      label: 'tail -f bot.log',
      state: 'waiting'
    } as const
    runtime.recordTurn(TAB, 'ended')
    expect(runtime.parkedWork(TAB)).toEqual([])
    runtime.setBackground(TAB, [server, monitor])
    expect(runtime.parkedWork(TAB)).toEqual([server, monitor])
    for (const state of ['working', 'unknown'] as const) {
      runtime.setBackground(TAB, [server, { id: 'c1', kind: 'command', label: 'npm test', state }])
      expect(runtime.parkedWork(TAB), state).toEqual([])
    }
    runtime.setBackground(TAB, [server])
    runtime.recordTurn(TAB, 'ended', true)
    expect(runtime.parkedWork(TAB)).toEqual([])
    runtime.recordTurn(TAB, 'input')
    expect(runtime.parkedWork(TAB)).toEqual([])
    runtime.showDialog(TAB, true)
    runtime.recordTurn(TAB, 'ended')
    expect(runtime.parkedWork(TAB)).toEqual([])
  })

  it('a helper agent known to have finished is nothing to wait for: alone it leaves the session finished, and beside a server only the server is parked; a teammate at rest, or a helper not known to have finished, is still waited for, the helper without keeping the session awake', async () => {
    const helper = {
      id: 'a1',
      kind: 'agent',
      label: 'Agent 1',
      state: 'waiting',
      letsTheSessionSleep: true,
      finished: true
    } as const
    const server = { id: 's1', kind: 'server', label: 'npm run dev', state: 'waiting' } as const
    const teammate = { id: 't1', kind: 'teammate', label: 'reviewer', state: 'waiting' } as const
    runtime.recordTurn(TAB, 'ended')
    runtime.setBackground(TAB, [helper])
    expect(runtime.parkedWork(TAB)).toEqual([])
    expect(await runtime.stillWorking(TAB)).toBe(false)
    for (const waitedFor of [server, teammate]) {
      runtime.setBackground(TAB, [helper, waitedFor])
      expect(runtime.parkedWork(TAB)).toEqual([waitedFor])
      expect(await runtime.stillWorking(TAB)).toBe(true)
    }
    const unfinished = { ...helper, id: 'a2', finished: undefined }
    runtime.setBackground(TAB, [helper, unfinished])
    expect(runtime.parkedWork(TAB)).toEqual([unfinished])
    expect(await runtime.stillWorking(TAB)).toBe(false)
  })

  it('a finished turn with a wakeup scheduled is not finished', async () => {
    runtime.recordTurn(TAB, 'ended')
    runtime.setWakeupPending(TAB, true)
    expect(await runtime.stillWorking(TAB)).toBe(true)
  })

  it('a finished turn whose check for running work fails is called neither finished nor still working: a scheduled run gets the failure and its reason, to tell the owner', async () => {
    const checked = new SessionRuntime()
    checked.workStillRunning = async () => {
      throw new Error('ps failed')
    }
    checked.recordTurn(TAB, 'ended')
    await expect(checked.stillWorking(TAB)).rejects.toThrow('ps failed')
    checked.forget(TAB)
  })
})

describe('a session takes typing once its turn is over, whatever background work it left running', () => {
  it('a turn that ended with background work running still shows working, yet its turn is over and that edge is told', () => {
    const edges: boolean[] = []
    const listen = ({ tabId, over }: TurnOverEdge): void => {
      if (tabId === TAB) edges.push(over)
    }
    runtime.on('turn-over', listen)
    runtime.recordTurn(TAB, 'working')
    expect(runtime.turnOver(TAB)).toBe(false)
    runtime.recordTurn(TAB, 'ended', true)
    expect(runtime.statusOf(TAB)).toBe('working')
    expect(runtime.turnOver(TAB)).toBe(true)
    runtime.recordTurn(TAB, 'ended')
    expect(edges).toEqual([true])
    runtime.off('turn-over', listen)
  })

  it('a manual compaction restores heldByBackground when it finishes, and an idle auto-compaction is ignored', () => {
    runtime.recordTurn(TAB, 'ended')
    runtime.recordCompaction(TAB, { type: 'compacting', trigger: 'auto' })
    expect(runtime.statusOf(TAB)).toBe('waiting')

    runtime.recordTurn(TAB, 'ended', true)
    expect(runtime.statusOf(TAB)).toBe('working')
    runtime.recordCompaction(TAB, { type: 'compacting' })
    expect(runtime.statusOf(TAB)).toBe('working')
    runtime.recordCompaction(TAB, { type: 'compacted' })
    expect(runtime.statusOf(TAB)).toBe('working')
    expect(runtime.turnOver(TAB)).toBe(true)
  })
})

describe('a session left asking goes to sleep only when what it asks need not keep it awake', () => {
  const HALF_AN_HOUR_AND_A_BIT_MS = 31 * 60_000
  afterEach(() => vi.useRealTimers())

  it('a question that keeps its tab awake holds it there however long it waits, and one that need not lets it sleep after the usual half hour, the second notify of the same question keeping the clock', async () => {
    vi.useFakeTimers()
    const asking = new SessionRuntime()
    let keepsItAwake = true
    asking.needsUser = () => keepsItAwake
    const slept: string[] = []
    asking.on('auto-close', ({ tabId }) => slept.push(tabId))
    asking.recordTurn(TAB, 'input')
    await vi.advanceTimersByTimeAsync(3 * HALF_AN_HOUR_AND_A_BIT_MS)
    expect(slept).toEqual([])

    keepsItAwake = false
    asking.recordTurn(TAB, 'input')
    await vi.advanceTimersByTimeAsync(HALF_AN_HOUR_AND_A_BIT_MS)
    expect(slept).toEqual([TAB])
    asking.forget(TAB)
  })

  it('a same-status update while the half-hour check still asks whether work runs does not put the sleep off by another half hour', async () => {
    vi.useFakeTimers()
    const asking = new SessionRuntime()
    let answer: (running: boolean) => void = () => {}
    asking.workStillRunning = () => new Promise((resolve) => (answer = resolve))
    const slept: string[] = []
    asking.on('auto-close', ({ tabId }) => slept.push(tabId))
    asking.recordTurn(TAB, 'input')
    await vi.advanceTimersByTimeAsync(HALF_AN_HOUR_AND_A_BIT_MS)
    asking.showDialog(TAB, false)
    answer(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(slept).toEqual([TAB])
    asking.forget(TAB)
  })

  it('background work listed while the half-hour check still asks whether work runs keeps the tab awake', async () => {
    vi.useFakeTimers()
    const asking = new SessionRuntime()
    let answer: (running: boolean) => void = () => {}
    asking.workStillRunning = () => new Promise((resolve) => (answer = resolve))
    const slept: string[] = []
    asking.on('auto-close', ({ tabId }) => slept.push(tabId))
    asking.recordTurn(TAB, 'input')
    await vi.advanceTimersByTimeAsync(HALF_AN_HOUR_AND_A_BIT_MS)
    asking.setBackground(TAB, [{ id: 'srv', kind: 'server', label: 'dev', state: 'waiting' }])
    answer(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(slept).toEqual([])
    asking.forget(TAB)
  })

  it('a half-hour check that fails to learn whether work runs tries again a half hour later, so the tab still goes to sleep', async () => {
    vi.useFakeTimers()
    const asking = new SessionRuntime()
    let checks = 0
    asking.workStillRunning = async () => {
      if (checks++ === 0) throw new Error('ps failed')
      return false
    }
    const slept: string[] = []
    asking.on('auto-close', ({ tabId }) => slept.push(tabId))
    asking.recordTurn(TAB, 'input')
    await vi.advanceTimersByTimeAsync(HALF_AN_HOUR_AND_A_BIT_MS)
    expect(slept).toEqual([])
    await vi.advanceTimersByTimeAsync(HALF_AN_HOUR_AND_A_BIT_MS)
    expect(slept).toEqual([TAB])
    asking.forget(TAB)
  })

  it('a session whose turn stopped on an error does not auto-sleep, keeps its error across idle updates, and sleeps again once a later turn succeeds', async () => {
    vi.useFakeTimers()
    const rt = new SessionRuntime()
    const slept: string[] = []
    rt.on('auto-close', ({ tabId }) => slept.push(tabId))
    rt.recordTurn(TAB, 'working')
    rt.recordTurn(TAB, 'ended', false, '429 rate limit')
    expect(rt.failedTurn(TAB)).toBe('429 rate limit')

    rt.recordTurn(TAB, 'ended')
    expect(rt.failedTurn(TAB)).toBe('429 rate limit')

    await vi.advanceTimersByTimeAsync(3 * HALF_AN_HOUR_AND_A_BIT_MS)
    expect(slept).toEqual([])

    rt.recordTurn(TAB, 'working')
    expect(rt.failedTurn(TAB)).toBeUndefined()
    rt.recordTurn(TAB, 'ended')
    await vi.advanceTimersByTimeAsync(2 * HALF_AN_HOUR_AND_A_BIT_MS)
    expect(slept).toEqual([TAB])
    rt.forget(TAB)
  })
})
