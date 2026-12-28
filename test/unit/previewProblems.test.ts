import { describe, it, expect } from 'vitest'
import { PreviewProblems } from '../../src/main/previewProblems'

function startRead(problems: PreviewProblems, view: string) {
  let load!: (data: string) => void
  let fail!: (error: Error) => void
  const answer = new Promise<string>((resolve, reject) => {
    load = resolve
    fail = reject
  })
  const result = problems.watch(view, () => answer)
  return {
    loads: async () => {
      load('bytes')
      await expect(result).resolves.toBe('bytes')
    },
    failsWith: async (code: string) => {
      const error = new Error(code)
      fail(error)
      await expect(result).rejects.toBe(error)
    }
  }
}

describe('why a Workbench picture or PDF cannot be shown', () => {
  it('an older read that answers after a newer one in the same view changes nothing, whether it fails or loads', async () => {
    const problems = new PreviewProblems()

    const olderFails = startRead(problems, '1')
    const newerLoads = startRead(problems, '1')
    await newerLoads.loads()
    await olderFails.failsWith('KOLOFT_GONE')
    expect(problems.of('1')).toBeNull()

    const olderLoads = startRead(problems, '1')
    const newerFails = startRead(problems, '1')
    await newerFails.failsWith('KOLOFT_UNREACHABLE')
    await olderLoads.loads()
    expect(problems.of('1')).toBe('unreachable')
  })

  it('an older read counts while the newer one is still loading, and the reason goes once the newer one loads', async () => {
    const problems = new PreviewProblems()
    const older = startRead(problems, '1')
    const newer = startRead(problems, '1')

    await older.failsWith('KOLOFT_GONE')
    expect(problems.of('1')).toBe('missing')

    await newer.loads()
    expect(problems.of('1')).toBeNull()
  })

  it('one file open in two places: a failure in one never covers the other, and a load in one never hides or clears the reason in the other', async () => {
    const problems = new PreviewProblems()

    const here = startRead(problems, 'here')
    const there = startRead(problems, 'there')
    await there.loads()
    await here.failsWith('KOLOFT_GONE')
    expect(problems.of('here')).toBe('missing')
    expect(problems.of('there')).toBeNull()

    await startRead(problems, 'there').loads()
    expect(problems.of('here')).toBe('missing')

    await startRead(problems, 'here').loads()
    await startRead(problems, 'there').failsWith('KOLOFT_UNREACHABLE')
    expect(problems.of('here')).toBeNull()
    expect(problems.of('there')).toBe('unreachable')
  })
})
