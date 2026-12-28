import { describe, it, expect } from 'vitest'
import { PreviewProblems } from '../../src/main/previewProblems'

function startRead(problems: PreviewProblems, file: string) {
  let load!: (data: string) => void
  let fail!: (error: Error) => void
  const answer = new Promise<string>((resolve, reject) => {
    load = resolve
    fail = reject
  })
  const result = problems.watch(file, () => answer)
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
  it('an older read that answers after a newer one changes nothing, whether it fails or loads', async () => {
    const problems = new PreviewProblems()

    const olderFails = startRead(problems, '/a.pdf')
    const newerLoads = startRead(problems, '/a.pdf')
    await newerLoads.loads()
    await olderFails.failsWith('KOLOFT_GONE')
    expect(problems.of('/a.pdf')).toBeNull()

    const olderLoads = startRead(problems, '/a.pdf')
    const newerFails = startRead(problems, '/a.pdf')
    await newerFails.failsWith('KOLOFT_UNREACHABLE')
    await olderLoads.loads()
    expect(problems.of('/a.pdf')).toBe('unreachable')
  })

  it('an older read counts while the newer one is still loading, and the reason goes once the newer one loads', async () => {
    const problems = new PreviewProblems()
    const older = startRead(problems, '/a.pdf')
    const newer = startRead(problems, '/a.pdf')

    await older.failsWith('KOLOFT_GONE')
    expect(problems.of('/a.pdf')).toBe('missing')

    await newer.loads()
    expect(problems.of('/a.pdf')).toBeNull()
  })

  it('a later read of another file neither hides nor clears the reason of this one', async () => {
    const problems = new PreviewProblems()
    const pdf = startRead(problems, '/a.pdf')
    const picture = startRead(problems, '/b.png')

    await picture.loads()
    await pdf.failsWith('KOLOFT_GONE')
    expect(problems.of('/a.pdf')).toBe('missing')
    expect(problems.of('/b.png')).toBeNull()

    await startRead(problems, '/b.png').loads()
    expect(problems.of('/a.pdf')).toBe('missing')
  })
})
