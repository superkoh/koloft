import { describe, it, expect } from 'vitest'
// @ts-expect-error
import * as untyped from '../../scripts/e2e/vm.mjs'

type OtherRun = { workers?: number; waitingSince?: number | null }

const { testsAtOnce, shareOfTheVm, waitsAhead, workersAsked } = untyped as {
  testsAtOnce: (size: { cpus: number; memoryMb: number }) => number
  shareOfTheVm: (input: {
    oneRun: number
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

describe('what share of the test VM a run takes as it starts, with other runs in it', () => {
  const ONE_RUN = 8
  const share = (tests: number, taken: number, asked: number | null = null): number =>
    shareOfTheVm({ oneRun: ONE_RUN, asked, tests, taken })

  it('alone in the VM, a run takes one run’s worth, or as many as it has tests, and at least one', () => {
    expect(share(MANY_TESTS, 0)).toBe(ONE_RUN)
    expect(share(3, 0)).toBe(3)
    expect(share(0, 0)).toBe(1)
  })

  it('with others in the VM, a run takes what is left of one and a half runs’ worth, up to what it wants', () => {
    expect(share(MANY_TESTS, 8)).toBe(4)
    expect(share(MANY_TESTS, 6)).toBe(6)
    expect(share(5, 6)).toBe(5)
  })

  it('a third run waits once the runs in the VM hold one and a half runs’ worth', () => {
    expect(share(MANY_TESTS, 12)).toBe(WAIT)
    expect(share(1, 12)).toBe(WAIT)
  })

  it('a run waits when what is left is less than half of one run’s worth, unless all its tests fit in it', () => {
    expect(share(MANY_TESTS, 9)).toBe(WAIT)
    expect(share(3, 9)).toBe(3)
    expect(share(2, 9)).toBe(2)
    expect(share(4, 9)).toBe(WAIT)
  })

  it('rounds the limit for all runs down and the half run’s worth up', () => {
    const shareOfThree = (tests: number, taken: number): number =>
      shareOfTheVm({ oneRun: 3, asked: null, tests, taken })
    expect(shareOfThree(MANY_TESTS, 2)).toBe(2)
    expect(shareOfThree(MANY_TESTS, 3)).toBe(WAIT)
    expect(shareOfThree(1, 3)).toBe(1)
    expect(shareOfThree(MANY_TESTS, 4)).toBe(WAIT)
  })
})

describe('a run whose person passed --workers N', () => {
  const ONE_RUN = 8
  const share = (asked: number, taken: number): number =>
    shareOfTheVm({ oneRun: ONE_RUN, asked, tests: MANY_TESTS, taken })

  it('alone in the VM gets exactly N, even above the limit for all runs, and whatever its number of tests', () => {
    expect(share(20, 0)).toBe(20)
    expect(share(2, 0)).toBe(2)
    expect(shareOfTheVm({ oneRun: ONE_RUN, asked: 6, tests: 1, taken: 0 })).toBe(6)
  })

  it('with others in the VM gets N only when N is free, and otherwise waits', () => {
    expect(share(4, 8)).toBe(4)
    expect(share(5, 8)).toBe(WAIT)
    expect(share(1, 11)).toBe(1)
  })

  it('counts against the limit for runs that come after it', () => {
    expect(shareOfTheVm({ oneRun: ONE_RUN, asked: null, tests: MANY_TESTS, taken: 20 })).toBe(WAIT)
    expect(shareOfTheVm({ oneRun: ONE_RUN, asked: null, tests: MANY_TESTS, taken: 10 })).toBe(WAIT)
    expect(shareOfTheVm({ oneRun: ONE_RUN, asked: null, tests: 2, taken: 10 })).toBe(2)
  })
})

describe('runs waiting for room in the test VM are served first come, first served', () => {
  const ONE_RUN = 8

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
    expect(
      shareOfTheVm({
        oneRun: ONE_RUN,
        asked: null,
        tests: MANY_TESTS,
        taken: 0,
        someoneWaitsAhead: true
      })
    ).toBe(WAIT)
    expect(
      shareOfTheVm({ oneRun: ONE_RUN, asked: null, tests: 2, taken: 9, someoneWaitsAhead: true })
    ).toBe(WAIT)
    expect(
      shareOfTheVm({
        oneRun: ONE_RUN,
        asked: 1,
        tests: MANY_TESTS,
        taken: 8,
        someoneWaitsAhead: true
      })
    ).toBe(WAIT)
  })

  it('a large run that waits is not passed by a later small run that would fit', () => {
    const held = [{ workers: 9 }]
    const largeWaitsSince = 100
    expect(shareOfTheVm({ oneRun: ONE_RUN, asked: null, tests: MANY_TESTS, taken: 9 })).toBe(WAIT)
    const others = [...held, { waitingSince: largeWaitsSince }]
    expect(
      shareOfTheVm({
        oneRun: ONE_RUN,
        asked: null,
        tests: 2,
        taken: 9,
        someoneWaitsAhead: waitsAhead(null, others)
      })
    ).toBe(WAIT)
    expect(
      shareOfTheVm({
        oneRun: ONE_RUN,
        asked: null,
        tests: MANY_TESTS,
        taken: 0,
        someoneWaitsAhead: waitsAhead(largeWaitsSince, [{ waitingSince: 200 }])
      })
    ).toBe(ONE_RUN)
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
