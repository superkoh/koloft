// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest'
import type { DirEntry, PreviewItem, SessionInfo } from '../../src/shared/types'
import type { BrowseViewProps } from '../../src/renderer/src/components/BrowseView'

const ROOT = '/ws'
const ROW_PX = 26
const VIEW_PX = 20 * ROW_PX
const FILES = 3000
const SUB = `${ROOT}/sub`
const SUB_AT = 120
const INNER = `${SUB}/inner.txt`
const PAGE = 500

const fileName = (i: number): string => `f${String(i).padStart(4, '0')}.txt`
const filePath = (i: number): string => `${ROOT}/${fileName(i)}`

const bigListing: DirEntry[] = Array.from({ length: FILES }, (_, i) => ({
  name: fileName(i),
  path: filePath(i),
  isDir: false
}))
bigListing.splice(SUB_AT, 0, { name: 'sub', path: SUB, isDir: true })

const SMALL = '/small'
const SMALL_FILES = 150

const listings: Record<string, DirEntry[]> = {
  [ROOT]: bigListing,
  [SUB]: [{ name: 'inner.txt', path: INNER, isDir: false }],
  [SMALL]: Array.from({ length: SMALL_FILES }, (_, i) => ({
    name: fileName(i),
    path: `${SMALL}/${fileName(i)}`,
    isDir: false
  }))
}

const listDir = vi.fn(async (dir: string) => listings[dir] ?? [])
const fsApi = {
  listDir,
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

const { render, cleanup, fireEvent, waitFor } = await import('@testing-library/react')
const { BrowseView } = await import('../../src/renderer/src/components/BrowseView')

function contentTop(el: Element, body: Element): number {
  let y = 0
  for (const n of body.querySelectorAll('*')) {
    if (n === el) return y
    if (n.classList.contains('ft-node')) y += ROW_PX
    else if (
      n.parentElement?.classList.contains('bv-run') &&
      n instanceof HTMLElement &&
      n.style.height
    )
      y += parseFloat(n.style.height)
  }
  return y
}

beforeAll(() => {
  ;(globalThis as unknown as { CSS: unknown }).CSS = {
    escape: (s: string) => s.replace(/["\\]/g, '\\$&')
  }
  globalThis.ResizeObserver = class {
    observe(): void {}
    disconnect(): void {}
    unobserve(): void {}
  }
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains('bv-body') ? VIEW_PX : 0
    }
  })
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains('ft-node') ? ROW_PX : 0
    }
  })
  Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value(this: HTMLElement) {
      const body = this.classList.contains('bv-body') ? null : this.closest('.bv-body')
      const top = body ? contentTop(this, body) - body.scrollTop : 0
      const height = this.classList.contains('bv-body') ? VIEW_PX : ROW_PX
      return {
        top,
        bottom: top + height,
        left: 0,
        right: 0,
        width: 0,
        height,
        x: 0,
        y: top,
        toJSON: () => ({})
      }
    }
  })
  Element.prototype.scrollIntoView = function (this: Element) {
    const body = this.closest<HTMLElement>('.bv-body')
    if (!body) return
    const top = contentTop(this, body)
    if (top < body.scrollTop) body.scrollTop = top
    else if (top + ROW_PX > body.scrollTop + VIEW_PX) body.scrollTop = top + ROW_PX - VIEW_PX
    else return
    body.dispatchEvent(new Event('scroll'))
  }
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  listDir.mockClear()
})

function showBrowse(props: Partial<BrowseViewProps> = {}) {
  const all: BrowseViewProps = {
    root: ROOT,
    session: null,
    git: {},
    numstat: {},
    current: null,
    searchOpen: false,
    searchFocusNonce: 0,
    onCloseSearch: () => {},
    recents: [],
    bookmarks: [],
    onOpen: vi.fn(),
    onEdit: () => {},
    newFileDir: null,
    onNewFileDone: () => {},
    onContextMenu: () => {},
    sideWidth: 240,
    refreshNonce: 0,
    ...props
  }
  const r = render(<BrowseView {...all} />)
  const body = (): HTMLElement => r.container.querySelector<HTMLElement>('.bv-body')!
  return {
    ...r,
    all,
    body,
    rerenderWith: (more: Partial<BrowseViewProps>) => r.rerender(<BrowseView {...all} {...more} />)
  }
}

const drawnRows = (body: HTMLElement): number => body.querySelectorAll('.ft-node').length
const rowOf = (body: HTMLElement, path: string): HTMLElement | null =>
  body.querySelector<HTMLElement>(`.ft-node[data-row-id="tree:${path}"]`)
const moreRow = (body: HTMLElement): HTMLElement | null =>
  body.querySelector<HTMLElement>('.ft-node[data-kind="more"]')
const listedTop = (path: string): number =>
  (1 + bigListing.findIndex((e) => e.path === path)) * ROW_PX

function inSight(body: HTMLElement, row: HTMLElement): boolean {
  const top = contentTop(row, body)
  return top >= body.scrollTop && top + ROW_PX <= body.scrollTop + VIEW_PX
}

function scrollTo(body: HTMLElement, y: number): void {
  body.scrollTop = y
  fireEvent.scroll(body)
}

function press(body: HTMLElement, key: string, times = 1): void {
  for (let i = 0; i < times; i++) fireEvent.keyDown(body, { key })
}

async function firstPageListed(body: HTMLElement): Promise<void> {
  await waitFor(() => expect(moreRow(body)).not.toBeNull())
}

function pageAllOpen(body: HTMLElement): void {
  for (let more = moreRow(body); more; more = moreRow(body)) fireEvent.click(more)
}

function runHeight(body: HTMLElement): number {
  let px = 0
  for (const run of body.querySelectorAll('.bv-run'))
    for (const child of run.children)
      px +=
        child.matches('.ft-node') || child.querySelector('.ft-node')
          ? ROW_PX
          : parseFloat((child as HTMLElement).style.height || '0')
  return px
}

describe('Browse in a folder of thousands of files', () => {
  it('paged all the way open, keeps only about a screenful of rows in the page, and the scroll length still holds every row', async () => {
    const { body } = showBrowse()
    await firstPageListed(body())
    expect(moreRow(body())!.textContent).toBe(
      `Show ${PAGE} more · ${bigListing.length - PAGE} not shown`
    )
    pageAllOpen(body())
    expect(moreRow(body())).toBeNull()
    expect(drawnRows(body())).toBeGreaterThan(1)
    expect(drawnRows(body())).toBeLessThan(150)
    expect(runHeight(body())).toBe(bigListing.length * ROW_PX)
  })

  it('scrolling down draws the rows that come into sight and lets go of the ones scrolled past', async () => {
    const { body } = showBrowse()
    await firstPageListed(body())
    pageAllOpen(body())
    expect(rowOf(body(), filePath(0))).not.toBeNull()
    expect(rowOf(body(), filePath(2000))).toBeNull()
    scrollTo(body(), listedTop(filePath(2000)))
    const row = rowOf(body(), filePath(2000))
    expect(row).not.toBeNull()
    expect(inSight(body(), row!)).toBe(true)
    expect(rowOf(body(), filePath(0))).toBeNull()
    expect(drawnRows(body())).toBeLessThan(150)
  })

  it('ArrowDown and ArrowUp move the highlight row by row past the drawn rows, and the highlighted row is drawn and scrolled into sight', async () => {
    const { body } = showBrowse()
    await firstPageListed(body())
    pageAllOpen(body())
    body().focus()
    press(body(), 'ArrowDown')
    expect(body().querySelector('.ft-node.kbd-focus')).toBe(rowOf(body(), ROOT))
    expect(rowOf(body(), filePath(99))).toBeNull()

    press(body(), 'ArrowDown', 100)
    const down = rowOf(body(), filePath(99))
    expect(down).not.toBeNull()
    expect(down!.classList.contains('kbd-focus')).toBe(true)
    expect(body().querySelectorAll('.ft-node.kbd-focus')).toHaveLength(1)
    expect(inSight(body(), down!)).toBe(true)
    expect(rowOf(body(), filePath(0))).toBeNull()

    press(body(), 'ArrowUp', 99)
    const up = rowOf(body(), filePath(0))
    expect(up).not.toBeNull()
    expect(up!.classList.contains('kbd-focus')).toBe(true)
    expect(inSight(body(), up!)).toBe(true)
  })

  it('Enter opens the highlighted file even after the tree was scrolled away from it', async () => {
    const { body, all } = showBrowse()
    await firstPageListed(body())
    pageAllOpen(body())
    body().focus()
    press(body(), 'ArrowDown', 101)
    expect(rowOf(body(), filePath(99))!.classList.contains('kbd-focus')).toBe(true)
    scrollTo(body(), listedTop(filePath(2500)))
    expect(rowOf(body(), filePath(99))).toBeNull()
    press(body(), 'Enter')
    expect(all.onOpen).toHaveBeenCalledWith(filePath(99))
  })

  it('ArrowRight opens and ArrowLeft closes a folder row reached with the keys past the drawn rows', async () => {
    const { body } = showBrowse()
    await firstPageListed(body())
    pageAllOpen(body())
    body().focus()
    press(body(), 'ArrowDown', SUB_AT + 2)
    const folder = rowOf(body(), SUB)
    expect(folder).not.toBeNull()
    expect(folder!.classList.contains('kbd-focus')).toBe(true)
    expect(folder!.classList.contains('open')).toBe(false)

    press(body(), 'ArrowRight')
    await waitFor(() => expect(rowOf(body(), INNER)).not.toBeNull())
    expect(listDir).toHaveBeenCalledWith(SUB, expect.anything())
    expect(rowOf(body(), SUB)!.classList.contains('open')).toBe(true)

    press(body(), 'ArrowLeft')
    expect(rowOf(body(), SUB)!.classList.contains('open')).toBe(false)
    expect(rowOf(body(), INNER)).toBeNull()
  })

  it('a file opened far down the folder is drawn, marked active and scrolled into sight', async () => {
    const { body, rerenderWith } = showBrowse()
    await firstPageListed(body())
    pageAllOpen(body())
    expect(rowOf(body(), filePath(2750))).toBeNull()
    rerenderWith({ current: filePath(2750) })
    await waitFor(() => expect(rowOf(body(), filePath(2750))).not.toBeNull())
    const row = rowOf(body(), filePath(2750))!
    expect(row.classList.contains('active')).toBe(true)
    expect(inSight(body(), row)).toBe(true)
  })

  it('a file past the first page that is open shows in the tree, marked active and in sight, without paging the rest open', async () => {
    const { body } = showBrowse({ current: filePath(1100) })
    await waitFor(() => expect(rowOf(body(), filePath(1100))).not.toBeNull())
    const row = rowOf(body(), filePath(1100))!
    expect(row.classList.contains('active')).toBe(true)
    expect(inSight(body(), row)).toBe(true)
    expect(moreRow(body())!.textContent).toBe(
      `Show ${PAGE} more · ${bigListing.length - PAGE - 1} not shown`
    )
  })

  it('a drawn row far down still carries its git letter, its +/− counts, the dot of a file being written now, and a folder its written-here count', async () => {
    const written: PreviewItem = { src: INNER, label: 'inner.txt', access: 'wrote' }
    const session = {
      status: 'working',
      lastWritten: filePath(2600),
      files: [written]
    } as unknown as SessionInfo
    const { body } = showBrowse({
      git: { [filePath(2400)]: 'modified' },
      numstat: { [filePath(2400)]: { added: 3, removed: 1 } },
      session
    })
    await firstPageListed(body())
    pageAllOpen(body())

    scrollTo(body(), listedTop(filePath(2400)))
    const changed = rowOf(body(), filePath(2400))!
    expect(changed.querySelector('.ft-gbadge')!.textContent).toBe('M')
    expect(changed.querySelector('.ft-delta .add')!.textContent).toBe('+3')
    expect(changed.querySelector('.ft-delta .del')!.textContent).toBe('−1')

    scrollTo(body(), listedTop(filePath(2600)))
    expect(rowOf(body(), filePath(2600))!.querySelector('.ft-pulse')).not.toBeNull()

    scrollTo(body(), listedTop(SUB))
    expect(rowOf(body(), SUB)!.querySelector('.ft-dir-agg')!.textContent).toBe('●1')
  })
})

describe('Browse in a folder of a normal size', () => {
  it('keeps every row of the folder in the page', async () => {
    const { body } = showBrowse({ root: SMALL })
    await waitFor(() =>
      expect(rowOf(body(), `${SMALL}/${fileName(SMALL_FILES - 1)}`)).not.toBeNull()
    )
    expect(drawnRows(body())).toBe(SMALL_FILES + 1)
  })
})
