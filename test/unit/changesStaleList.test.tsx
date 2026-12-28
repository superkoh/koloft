// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest'
import { useRef } from 'react'
import type { ChangesRead } from '../../src/renderer/src/components/ChangesView'
import type { GitChanges } from '../../src/shared/types'

const ROOT = '/repo'
const README = `${ROOT}/README.md`
const README_DIFF = [
  'diff --git a/README.md b/README.md',
  'index 1111111..2222222 100644',
  '--- a/README.md',
  '+++ b/README.md',
  '@@ -1 +1,2 @@',
  ' # readme',
  '+one more line',
  ''
].join('\n')

const clean: GitChanges = {
  base: 'abc',
  head: { branch: 'work' },
  status: {},
  numstat: {},
  missing: false
}
const readmeChanged: GitChanges = {
  ...clean,
  status: { [README]: 'modified' },
  numstat: { [README]: { added: 1, removed: 0 } }
}

let dirChanged: (root: string) => void = () => {}
const gitChanges = vi.fn<() => Promise<GitChanges>>()
const readmeDiff = async () => ({
  text: README_DIFF,
  truncated: false,
  notRepo: false,
  toplevel: ROOT
})
const gitDiff = vi.fn(readmeDiff)
;(window as unknown as { api: unknown }).api = {
  fs: {
    gitChanges,
    gitDiff,
    gitFileDiff: async () => ({ text: '', truncated: false }),
    gitFileDiffFull: async () => ({ text: '', truncated: false }),
    gitHeadLog: async () => null,
    watchDir: async () => true,
    unwatchDir: () => {},
    watchFile: () => {},
    unwatchFile: () => {},
    onFileChange: () => () => {},
    onDirChange: (cb: typeof dirChanged) => {
      dirChanged = cb
      return () => {}
    }
  }
}

const { render, cleanup, act, screen, waitFor } = await import('@testing-library/react')
const { ChangesView } = await import('../../src/renderer/src/components/ChangesView')
const { useGitChangeSet } = await import('../../src/renderer/src/components/gitChangeSet')
const { DEFAULT_FILTERS } = await import('../../src/renderer/src/components/filesModel')

beforeAll(() => {
  globalThis.IntersectionObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof IntersectionObserver
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
})

afterEach(() => {
  cleanup()
  gitChanges.mockReset()
  gitDiff.mockReset().mockImplementation(readmeDiff)
})

const noop = (): void => {}

function Changes() {
  const lastRead = useRef<ChangesRead | null>(null)
  const { git, numstat, base, firstReadFailed, reread } = useGitChangeSet(
    ROOT,
    true,
    'merge-base',
    0
  )
  return (
    <ChangesView
      root={ROOT}
      base={base}
      firstReadFailed={firstReadFailed}
      onReread={reread}
      git={git}
      numstat={numstat}
      filters={DEFAULT_FILTERS}
      session={null}
      refreshNonce={0}
      anchor={null}
      active
      onOpenWeb={noop}
      sideWidth={200}
      onSplit={noop}
      onContextMenu={noop}
      onScrollRequest={noop}
      commentTo={{ blocked: null, put: async () => true } as never}
      streamRef={{ current: null }}
      lastRead={lastRead}
    />
  )
}

const listed = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('.cv-blk')].map((el) => el.dataset.path ?? '')
const settle = (): Promise<void> =>
  act(async () => void (await new Promise((r) => setTimeout(r, 50))))

describe('Changes when the file watcher is late or busy', () => {
  it('a file edited after the list was read shows once the diff names it, with no word from the watcher', async () => {
    gitChanges.mockResolvedValueOnce(clean).mockResolvedValue(readmeChanged)
    render(<Changes />)
    await waitFor(() => expect(listed()).toEqual(['README.md']))
  })

  it('a file the diff names but git never lists costs one more read of the list, not one more at every later change', async () => {
    const other = `${ROOT}/other.md`
    const otherWithLines = (added: number): GitChanges => ({
      ...clean,
      status: { [other]: 'modified' },
      numstat: { [other]: { added, removed: 0 } }
    })
    gitChanges.mockResolvedValue(otherWithLines(1))
    render(<Changes />)
    await waitFor(() => expect(gitChanges).toHaveBeenCalledTimes(2))
    await settle()
    expect(gitChanges).toHaveBeenCalledTimes(2)

    const diffsSoFar = gitDiff.mock.calls.length
    gitChanges.mockResolvedValue(otherWithLines(2))
    await act(async () => dirChanged(ROOT))
    await waitFor(() => expect(gitDiff.mock.calls.length).toBeGreaterThan(diffsSoFar))
    await settle()
    expect(gitChanges).toHaveBeenCalledTimes(3)
  })

  it('the list shows while changes keep coming faster than git answers', async () => {
    const answers: ((r: GitChanges) => void)[] = []
    gitChanges.mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
    render(<Changes />)
    await act(async () => dirChanged(ROOT))
    expect(answers).toHaveLength(2)
    await act(async () => answers[0](readmeChanged))
    expect(listed()).toEqual(['README.md'])
    expect(screen.queryByText('Reading the change set…')).toBeNull()
  })

  it('a file’s diff shows while changes keep coming faster than git reads the diff, and an older diff that comes last is dropped', async () => {
    const withLines = (added: number): GitChanges => ({
      ...readmeChanged,
      numstat: { [README]: { added, removed: 0 } }
    })
    const answerWith = (line: string): Awaited<ReturnType<typeof gitDiff>> => ({
      text: README_DIFF.replace('one more line', line),
      truncated: false,
      notRepo: false,
      toplevel: ROOT
    })
    const diffs: ((r: Awaited<ReturnType<typeof gitDiff>>) => void)[] = []
    gitDiff.mockImplementation(() => new Promise((resolve) => diffs.push(resolve)))
    const hunks = (): string => document.querySelector('.cv-stream')?.textContent ?? ''
    for (const added of [1, 2, 3]) {
      gitChanges.mockResolvedValue(withLines(added))
      if (added === 1) render(<Changes />)
      else await act(async () => dirChanged(ROOT))
      await waitFor(() => expect(diffs).toHaveLength(added))
    }
    await act(async () => diffs[1](answerWith('second answer')))
    expect(hunks()).toContain('second answer')
    await act(async () => diffs[0](answerWith('first answer')))
    expect(hunks()).toContain('second answer')
    await act(async () => diffs[2](answerWith('third answer')))
    expect(hunks()).toContain('third answer')
  })

  it('an answer that arrives after a newer one is dropped', async () => {
    const answers: ((r: GitChanges) => void)[] = []
    gitChanges.mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
    render(<Changes />)
    await act(async () => dirChanged(ROOT))
    await act(async () => answers[1](readmeChanged))
    await act(async () => answers[0](clean))
    await settle()
    expect(listed()).toEqual(['README.md'])
  })
})
