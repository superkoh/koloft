// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest'
import type { FilesBodyProps } from '../../src/renderer/src/components/FilesView'
import type { BaseChoice, GitChanges } from '../../src/shared/types'

const REPO = '/repo'
const SUBFOLDER = `${REPO}/docs`
const GUIDE = `${SUBFOLDER}/guide.md`
const FRESH = `${SUBFOLDER}/fresh.md`

const changes: GitChanges = {
  base: 'abc',
  head: { branch: 'work' },
  status: { [GUIDE]: 'modified', [FRESH]: 'untracked' },
  numstat: { [GUIDE]: { added: 1, removed: 0 }, [FRESH]: { added: 1, removed: 0 } },
  missing: false
}

type WholeDiff = Awaited<ReturnType<typeof window.api.fs.gitDiff>>
type OneFileDiff = Awaited<ReturnType<typeof window.api.fs.gitFileDiff>>

const guideDiff = (line: string): WholeDiff => ({
  text: [
    'diff --git a/docs/guide.md b/docs/guide.md',
    'index 1111111..2222222 100644',
    '--- a/docs/guide.md',
    '+++ b/docs/guide.md',
    '@@ -1 +1,2 @@',
    ' # guide',
    `+${line}`,
    ''
  ].join('\n'),
  truncated: false,
  notRepo: false,
  toplevel: REPO
})
const freshDiff = (...lines: string[]): OneFileDiff => ({
  text: [
    'diff --git a/docs/fresh.md b/docs/fresh.md',
    'new file mode 100644',
    'index 0000000..3333333',
    '--- /dev/null',
    '+++ b/docs/fresh.md',
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
    ''
  ].join('\n'),
  truncated: false
})

const changesAgainst = async (_dir: string, choice: BaseChoice): Promise<GitChanges> =>
  choice === 'head' ? { ...changes, base: 'def' } : changes
const gitChanges = vi.fn(changesAgainst)
const gitDiff = vi.fn<(dir: string) => Promise<WholeDiff>>()
const gitFileDiff = vi.fn<(path: string) => Promise<OneFileDiff>>()
const fsApi = {
  gitChanges,
  gitDiff,
  gitFileDiff,
  gitHeadLog: async () => null,
  listDir: async () => [],
  watchDir: async () => true,
  unwatchDir: () => {},
  onDirChange: () => () => {},
  onFileChange: () => () => {},
  watchFile: () => {},
  unwatchFile: () => {},
  dirExists: async () => true
}

function anyApi(): unknown {
  return new Proxy(function () {}, {
    get: (_t, k) => (k === 'then' ? undefined : k === 'home' ? '/home' : anyApi()),
    apply: () =>
      Object.assign(() => {}, {
        then: (ok?: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
          Promise.resolve(null).then(ok, bad)
      })
  })
}
const api = anyApi() as Record<string, unknown>
;(window as unknown as { api: unknown }).api = new Proxy(api, {
  get: (t, k) => (k === 'fs' ? fsApi : t[k as string])
})

const { act, render, cleanup, fireEvent, screen, waitFor } = await import('@testing-library/react')
const { FilesBar, FilesBody, useFilesController } =
  await import('../../src/renderer/src/components/FilesView')
const { useStore } = await import('../../src/renderer/src/store')
const { useGitChangeSet } = await import('../../src/renderer/src/components/gitChangeSet')

beforeAll(() => {
  ;(globalThis as unknown as { CSS: unknown }).CSS = {
    escape: (s: string) => s.replace(/["\\]/g, '\\$&')
  }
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
  const everythingIsInView = new DOMRect(0, 0, 100, 100)
  HTMLElement.prototype.getBoundingClientRect = () => everythingIsInView
  Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
      const above = this.previousElementSibling
      return above instanceof HTMLElement ? above.offsetTop + Number(above.dataset.rows ?? 0) : 0
    }
  })
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  gitChanges.mockReset().mockImplementation(changesAgainst)
  gitDiff.mockReset()
  gitFileDiff.mockReset()
})

const noop = (): void => {}
const commentTo = { blocked: null, put: async () => true } as unknown as FilesBodyProps['commentTo']

function FilesTab({
  root,
  session = 'one',
  panelOpen = true
}: {
  root: string
  session?: string
  panelOpen?: boolean
}) {
  const c = useFilesController(session, root)
  const { git, numstat, base, rootMissing, firstReadFailed, reread } = useGitChangeSet(
    root,
    panelOpen,
    c.baseChoice,
    c.refreshNonce
  )
  return (
    <>
      <FilesBar
        c={c}
        changedCount={Object.keys(git).length}
        full={false}
        onToggleFull={noop}
        sessionOwned
      />
      <button
        onClick={() => {
          c.setView('changes')
          c.scrollToFile('docs/guide.md')
        }}
      >
        Back to source
      </button>
      <FilesBody
        c={c}
        root={root}
        rootMissing={rootMissing}
        session={null}
        git={git}
        numstat={numstat}
        base={base}
        firstReadFailed={firstReadFailed}
        onReread={reread}
        active={panelOpen}
        onBody={noop}
        onOpenWeb={noop}
        onSplit={noop}
        onEdit={noop}
        onZoomImage={noop}
        zoom={null}
        onCloseZoom={noop}
        commentTo={commentTo}
      />
    </>
  )
}

const addedLines = (path: string): (string | null)[] =>
  [
    ...document.querySelectorAll(`.cv-blk[data-abs="${path}"] .idiff-row.idiff-add .idiff-code`)
  ].map((el) => el.textContent)
const onScreen = (): Record<string, (string | null)[]> => ({
  guide: addedLines(GUIDE),
  fresh: addedLines(FRESH)
})
const blocksLoading = (): number => screen.queryAllByText('Loading…').length

const gitAnswers = (guideLine: string, freshLine: string): void => {
  gitDiff.mockResolvedValue(guideDiff(guideLine))
  gitFileDiff.mockResolvedValue(freshDiff(freshLine))
}
const gitHasNotAnsweredYet = (): ((guideLine: string, freshLine: string) => void) => {
  let answer: (d: WholeDiff) => void = noop
  gitDiff.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
  return (guideLine, freshLine) => {
    gitFileDiff.mockResolvedValue(freshDiff(freshLine))
    answer(guideDiff(guideLine))
  }
}
const showBrowse = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
  expect(document.querySelector('.cv-blk')).toBeNull()
}
const showChanges = (): void => {
  fireEvent.click(screen.getByRole('button', { name: /^Changes/ }))
}
const changedFilesCounted = async (): Promise<void> => {
  await screen.findByRole('button', { name: 'Changes2' })
}

async function openChanges() {
  gitAnswers('guide before', 'fresh before')
  const view = render(<FilesTab root={REPO} />)
  await waitFor(() =>
    expect(onScreen()).toEqual({ guide: ['guide before'], fresh: ['fresh before'] })
  )
  return view
}

describe('switching the Files tab from Browse back to Changes', () => {
  it('shows the diffs that were on screen at once, of tracked and of new files, before git has answered', async () => {
    await openChanges()
    showBrowse()
    gitHasNotAnsweredYet()
    showChanges()
    expect(onScreen()).toEqual({ guide: ['guide before'], fresh: ['fresh before'] })
    expect(blocksLoading()).toBe(0)
  })

  it('shows what changed meanwhile once git has answered, even when no file’s counts changed', async () => {
    await openChanges()
    showBrowse()
    const answer = gitHasNotAnsweredYet()
    showChanges()
    answer('guide after', 'fresh after')
    await waitFor(() =>
      expect(onScreen()).toEqual({ guide: ['guide after'], fresh: ['fresh after'] })
    )
  })

  it('never shows a diff read for another workspace, nor an old one after coming back from that workspace', async () => {
    const { rerender } = await openChanges()
    showBrowse()
    gitHasNotAnsweredYet()

    for (const root of [SUBFOLDER, REPO]) {
      rerender(<FilesTab root={root} />)
      await changedFilesCounted()
      showChanges()
      expect(onScreen()).toEqual({ guide: [], fresh: [] })
      expect(blocksLoading()).toBe(2)
      showBrowse()
    }
  })

  it('shows no diff from before the panel was closed, once it is open again', async () => {
    const { rerender } = await openChanges()
    showBrowse()
    gitHasNotAnsweredYet()
    rerender(<FilesTab root={REPO} panelOpen={false} />)
    rerender(<FilesTab root={REPO} />)
    await changedFilesCounted()
    showChanges()
    expect(onScreen()).toEqual({ guide: [], fresh: [] })
    expect(blocksLoading()).toBe(2)
  })

  it('never shows a diff against one base in a session of the same workspace that compares with another', async () => {
    useStore.getState().setChangesBase('compares with HEAD', 'head')
    const { rerender } = await openChanges()
    showBrowse()
    gitHasNotAnsweredYet()
    let listAnswers = noop
    gitChanges.mockImplementation(
      (dir, choice) =>
        new Promise((resolve) => (listAnswers = () => resolve(changesAgainst(dir, choice))))
    )

    rerender(<FilesTab root={REPO} session="compares with HEAD" />)
    screen.getByRole('button', { name: /^vs HEAD/ })
    expect(onScreen()).toEqual({ guide: [], fresh: [] })
    await act(async () => listAnswers())
    expect(onScreen()).toEqual({ guide: [], fresh: [] })
    expect(blocksLoading()).toBe(2)
  })

  it.each([
    ['fails', () => Promise.reject(new Error('git failed'))],
    ['comes back empty', async () => ({ text: '', truncated: false })]
  ])(
    'shows a new file whose diff %s this time as one never read, and its old diff stays gone at the next switch back',
    async (_how, noDiff) => {
      const freshBlock = (): string =>
        document.querySelector(`.cv-blk[data-abs="${FRESH}"]`)?.textContent ?? ''
      const guideIsShownWithoutFresh = (): Promise<void> =>
        waitFor(() => {
          expect(onScreen()).toEqual({ guide: ['guide before'], fresh: [] })
          expect(blocksLoading()).toBe(0)
        })
      gitAnswers('guide before', '')
      gitFileDiff.mockImplementation(noDiff)
      render(<FilesTab root={REPO} />)
      await guideIsShownWithoutFresh()
      const neverRead = freshBlock()
      cleanup()

      await openChanges()
      showBrowse()
      gitFileDiff.mockImplementation(noDiff)
      showChanges()
      await guideIsShownWithoutFresh()
      expect(freshBlock()).toBe(neverRead)

      showBrowse()
      gitHasNotAnsweredYet()
      showChanges()
      expect(onScreen()).toEqual({ guide: ['guide before'], fresh: [] })
    }
  )

  describe('to go to one file, below another whose diff was on screen', () => {
    const wholeDiff = (...freshLines: string[]): WholeDiff => ({
      ...guideDiff('guide'),
      text: freshDiff(...freshLines).text + guideDiff('guide').text
    })
    const leaveChangesForBrowse = async (): Promise<void> => {
      gitChanges.mockResolvedValue({
        ...changes,
        status: { [GUIDE]: 'modified', [FRESH]: 'added' }
      })
      gitDiff.mockResolvedValue(wholeDiff('one'))
      render(<FilesTab root={REPO} />)
      await waitFor(() => expect(onScreen()).toEqual({ guide: ['guide'], fresh: ['one'] }))
      showBrowse()
    }
    const scrolledTo = (): number => document.querySelector('.cv-stream')!.scrollTop
    const topOfTheGuide = (): number =>
      document.querySelector<HTMLElement>(`.cv-blk[data-abs="${GUIDE}"]`)!.offsetTop

    it('stops at that file where git’s new answer puts it, also when the diff above it grew', async () => {
      await leaveChangesForBrowse()
      gitDiff.mockResolvedValue(wholeDiff('one', 'two', 'three'))
      fireEvent.click(screen.getByRole('button', { name: 'Back to source' }))
      await waitFor(() => expect(addedLines(FRESH)).toEqual(['one', 'two', 'three']))
      expect(topOfTheGuide()).toBe(3)
      expect(scrolledTo()).toBe(3)
    })

    it('stops at that file also when git fails to answer', async () => {
      await leaveChangesForBrowse()
      gitDiff.mockRejectedValue(new Error('git failed'))
      fireEvent.click(screen.getByRole('button', { name: 'Back to source' }))
      await screen.findByRole('button', { name: 'Retry' })
      expect(topOfTheGuide()).toBe(1)
      expect(scrolledTo()).toBe(1)
    })

    it.each([
      ['turns the wheel', (over: Element) => fireEvent.wheel(over)],
      ['presses the mouse', (over: Element) => fireEvent.pointerDown(over)]
    ])(
      'stays where the person went, once git answers, when the person %s over the diffs before that',
      async (_what, takeOver) => {
        await leaveChangesForBrowse()
        let answer: (d: WholeDiff) => void = noop
        gitDiff.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
        fireEvent.click(screen.getByRole('button', { name: 'Back to source' }))
        expect(scrolledTo()).toBe(topOfTheGuide())

        const whereThePersonGoes = 2
        takeOver(document.querySelector('.cv-stream .idiff-row')!)
        document.querySelector('.cv-stream')!.scrollTop = whereThePersonGoes
        answer(wholeDiff('one', 'two', 'three'))
        await waitFor(() => expect(addedLines(FRESH)).toEqual(['one', 'two', 'three']))
        expect(scrolledTo()).toBe(whereThePersonGoes)
      }
    )
  })
})
