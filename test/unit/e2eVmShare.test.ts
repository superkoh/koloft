import { describe, it, expect } from 'vitest'
// @ts-expect-error
import * as untyped from '../../scripts/e2e/vm.mjs'

type VmSize = { cpus: number; memoryMb: number }
type OtherRun = { workers?: number; waitingSince?: number | null }
type RunRecord = OtherRun & { pid: number; since: string; copy: string }

const { testsAtOnce, allRunsAtOnce, shareOfTheVm, waitsAhead, workersAsked, testsHeldBy } =
  untyped as {
    testsHeldBy: (run: RunRecord) => number
    testsAtOnce: (size: VmSize) => number
    allRunsAtOnce: (size: VmSize) => number
    shareOfTheVm: (input: {
      oneRun: number
      allRuns: number
      asked: number | null
      tests: number
      taken: number
      someoneWaitsAhead?: boolean
    }) => number
    waitsAhead: (myWaitSince: number | null, others: OtherRun[]) => boolean
    workersAsked: (asked: string | null, cpus: number) => number | null
  }

const GB = 1024
const MANY_TESTS = 500
const WAIT = 0
const ONE_RUN = 8
const ALL_RUNS = 12

describe('how many e2e tests one run in the test VM runs at a time, from the size of the VM', () => {
  it('runs one test per two CPUs, rounded to the nearest whole number', () => {
    expect(testsAtOnce({ cpus: 15, memoryMb: 24 * GB })).toBe(8)
    expect(testsAtOnce({ cpus: 4, memoryMb: 64 * GB })).toBe(2)
    expect(testsAtOnce({ cpus: 13, memoryMb: 64 * GB })).toBe(7)
  })

  it('never runs more than the memory allows, one test per 2048 MB', () => {
    expect(testsAtOnce({ cpus: 16, memoryMb: 8 * GB })).toBe(4)
    expect(testsAtOnce({ cpus: 16, memoryMb: 8 * GB - 1 })).toBe(3)
  })

  it('never runs fewer than one test at a time, however small the VM', () => {
    expect(testsAtOnce({ cpus: 1, memoryMb: 512 })).toBe(1)
    expect(testsAtOnce({ cpus: 8, memoryMb: 1000 })).toBe(1)
  })
})

describe('how many e2e tests all runs in the test VM together run at a time', () => {
  it('is one and a half runs’ worth, rounded down', () => {
    expect(allRunsAtOnce({ cpus: 15, memoryMb: 24 * GB })).toBe(ALL_RUNS)
    expect(allRunsAtOnce({ cpus: 15, memoryMb: 64 * GB })).toBe(ALL_RUNS)
    expect(allRunsAtOnce({ cpus: 5, memoryMb: 64 * GB })).toBe(4)
  })

  it('is never more than the memory allows, one test per 2048 MB', () => {
    expect(allRunsAtOnce({ cpus: 4, memoryMb: 4 * GB })).toBe(2)
    expect(allRunsAtOnce({ cpus: 16, memoryMb: 20 * GB })).toBe(10)
  })

  it('is never fewer than one, however small the VM', () => {
    expect(allRunsAtOnce({ cpus: 1, memoryMb: 512 })).toBe(1)
  })
})

describe('what share of the test VM a run takes as it starts, with other runs in it', () => {
  const share = (tests: number, taken: number): number =>
    shareOfTheVm({ oneRun: ONE_RUN, allRuns: ALL_RUNS, asked: null, tests, taken })

  it('alone in the VM, a run takes one run’s worth, or as many as it has tests, and at least one', () => {
    expect(share(MANY_TESTS, 0)).toBe(ONE_RUN)
    expect(share(3, 0)).toBe(3)
    expect(share(0, 0)).toBe(1)
  })

  it('with others in the VM, a run takes what is left of all runs’ room, up to what it wants', () => {
    expect(share(MANY_TESTS, 8)).toBe(4)
    expect(share(MANY_TESTS, 6)).toBe(6)
    expect(share(5, 6)).toBe(5)
  })

  it('a third run waits once the runs in the VM hold all runs’ room', () => {
    expect(share(MANY_TESTS, 12)).toBe(WAIT)
    expect(share(1, 12)).toBe(WAIT)
  })

  it('a run waits when what is left is less than half of one run’s worth, unless all its tests fit in it', () => {
    expect(share(MANY_TESTS, 9)).toBe(WAIT)
    expect(share(3, 9)).toBe(3)
    expect(share(2, 9)).toBe(2)
    expect(share(4, 9)).toBe(WAIT)
  })

  it('rounds the half run’s worth up', () => {
    const shareOfThree = (tests: number, taken: number): number =>
      shareOfTheVm({ oneRun: 3, allRuns: 4, asked: null, tests, taken })
    expect(shareOfThree(MANY_TESTS, 2)).toBe(2)
    expect(shareOfThree(MANY_TESTS, 3)).toBe(WAIT)
    expect(shareOfThree(1, 3)).toBe(1)
    expect(shareOfThree(MANY_TESTS, 4)).toBe(WAIT)
  })

  it('in a VM whose memory holds all runs to one run’s worth, a second run waits', () => {
    const small = { cpus: 4, memoryMb: 4 * GB }
    const oneRun = testsAtOnce(small)
    const allRuns = allRunsAtOnce(small)
    expect(shareOfTheVm({ oneRun, allRuns, asked: null, tests: MANY_TESTS, taken: 0 })).toBe(2)
    expect(shareOfTheVm({ oneRun, allRuns, asked: null, tests: MANY_TESTS, taken: 2 })).toBe(WAIT)
  })
})

describe('a run whose person passed --workers N', () => {
  const share = (asked: number, taken: number, tests = MANY_TESTS): number =>
    shareOfTheVm({ oneRun: ONE_RUN, allRuns: ALL_RUNS, asked, tests, taken })
  const shareOfAnyRun = (tests: number, taken: number): number =>
    shareOfTheVm({ oneRun: ONE_RUN, allRuns: ALL_RUNS, asked: null, tests, taken })

  it('alone in the VM gets exactly N, even above the limit for all runs, and whatever its number of tests', () => {
    expect(share(20, 0)).toBe(20)
    expect(share(2, 0)).toBe(2)
    expect(share(6, 0, 1)).toBe(6)
  })

  it('with others in the VM gets N only when N is free, and otherwise waits', () => {
    expect(share(4, 8)).toBe(4)
    expect(share(5, 8)).toBe(WAIT)
    expect(share(1, 11)).toBe(1)
  })

  it('counts against the limit for runs that come after it', () => {
    expect(shareOfAnyRun(MANY_TESTS, 20)).toBe(WAIT)
    expect(shareOfAnyRun(MANY_TESTS, 10)).toBe(WAIT)
    expect(shareOfAnyRun(2, 10)).toBe(2)
  })
})

describe('runs waiting for room in the test VM are served first come, first served', () => {
  const share = (input: {
    asked?: number | null
    tests: number
    taken: number
    someoneWaitsAhead?: boolean
  }): number => shareOfTheVm({ oneRun: ONE_RUN, allRuns: ALL_RUNS, asked: null, ...input })

  it('a run not yet waiting is behind any run already waiting', () => {
    expect(waitsAhead(null, [{ workers: 8 }, { waitingSince: 100 }])).toBe(true)
  })

  it('a waiting run is behind a run that started waiting before it, and ahead of one that started after', () => {
    expect(waitsAhead(200, [{ waitingSince: 100 }])).toBe(true)
    expect(waitsAhead(200, [{ waitingSince: 300 }])).toBe(false)
    expect(waitsAhead(200, [{ workers: 4 }, { waitingSince: 300 }])).toBe(false)
  })

  it('no one is ahead when no other run in the VM is waiting', () => {
    expect(waitsAhead(null, [])).toBe(false)
    expect(waitsAhead(null, [{ workers: 8 }, { workers: 4, waitingSince: null }])).toBe(false)
    expect(waitsAhead(200, [{ workers: 8 }])).toBe(false)
  })

  it('a run with someone waiting ahead of it gets nothing, even when there is room it could use', () => {
    expect(share({ tests: MANY_TESTS, taken: 0, someoneWaitsAhead: true })).toBe(WAIT)
    expect(share({ tests: 2, taken: 9, someoneWaitsAhead: true })).toBe(WAIT)
    expect(share({ asked: 1, tests: MANY_TESTS, taken: 8, someoneWaitsAhead: true })).toBe(WAIT)
  })

  it('a large run that waits is not passed by a later small run that would fit', () => {
    const largeWaitsSince = 100
    expect(share({ tests: MANY_TESTS, taken: 9 })).toBe(WAIT)
    const others = [{ workers: 9 }, { waitingSince: largeWaitsSince }]
    expect(share({ tests: 2, taken: 9, someoneWaitsAhead: waitsAhead(null, others) })).toBe(WAIT)
    expect(
      share({
        tests: MANY_TESTS,
        taken: 0,
        someoneWaitsAhead: waitsAhead(largeWaitsSince, [{ waitingSince: 200 }])
      })
    ).toBe(ONE_RUN)
  })
})

describe('how many tests another run in the test VM holds against the limit for all runs', () => {
  const record = { pid: 4242, since: '2026-12-17T00:00:00.000Z', copy: '/repo/.claude/worktrees/x' }
  const OLDER_ENTRY_TESTS_AT_ONCE = 4

  it('a run from the older entry, whose record has no count, holds the 4 tests it always runs at once', () => {
    expect(testsHeldBy(record)).toBe(OLDER_ENTRY_TESTS_AT_ONCE)
  })

  it('a run from the new entry holds what its record says, 0 while it copies or after its VM half ended', () => {
    expect(testsHeldBy({ ...record, workers: 8 })).toBe(8)
    expect(testsHeldBy({ ...record, workers: 0 })).toBe(0)
  })

  it('a run waiting for room holds nothing', () => {
    expect(testsHeldBy({ ...record, workers: 0, waitingSince: 123 })).toBe(0)
  })

  it('a new run beside an older-entry run in a 15-CPU, 24 GB VM takes the 8 left of the limit of 12, and a third run then waits', () => {
    const size = { cpus: 15, memoryMb: 24 * GB }
    const shareBeside = (others: RunRecord[]): number =>
      shareOfTheVm({
        oneRun: testsAtOnce(size),
        allRuns: allRunsAtOnce(size),
        asked: null,
        tests: MANY_TESTS,
        taken: others.reduce((sum, run) => sum + testsHeldBy(run), 0)
      })
    expect(shareBeside([record])).toBe(8)
    expect(shareBeside([record, { ...record, workers: 8 }])).toBe(WAIT)
  })
})

describe('the --workers a person passes, read for the test VM', () => {
  it('is null when not given', () => {
    expect(workersAsked(null, 15)).toBeNull()
  })

  it('a whole number stays that number', () => {
    expect(workersAsked('3', 15)).toBe(3)
    expect(workersAsked('20', 4)).toBe(20)
  })

  it('a percentage is that share of the VM’s CPUs, rounded down, and never fewer than one', () => {
    expect(workersAsked('50%', 15)).toBe(7)
    expect(workersAsked('100%', 8)).toBe(8)
    expect(workersAsked('1%', 4)).toBe(1)
  })
})
