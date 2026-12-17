import { describe, it, expect } from 'vitest'
// @ts-expect-error
import * as untyped from '../../scripts/e2e/vm.mjs'

const { testsAtOnce, shareOfTheVm } = untyped as {
  testsAtOnce: (size: { cpus: number; memoryMb: number }) => number
  shareOfTheVm: (input: {
    oneRun: number
    asked: number | null
    tests: number
    taken: number
  }) => number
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
