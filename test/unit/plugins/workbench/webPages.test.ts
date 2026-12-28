import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'

const pages = new Map<number, WebContents>()

vi.mock('electron', () => ({
  app: { on: () => undefined },
  webContents: {
    fromId: (id: number) => pages.get(id),
    getAllWebContents: () => [...pages.values()]
  }
}))

const { WebPages } = await import('../../../../src/plugins/workbench/main/webPages')

function aPage(
  id: number,
  type: 'webview' | 'window',
  url = 'about:blank'
): WebContents & { close(): void } {
  const onDestroyed: (() => void)[] = []
  let destroyed = false
  const page = {
    id,
    getType: () => type,
    getURL: () => url,
    isDestroyed: () => destroyed,
    once: (_event: string, fn: () => void) => void onDestroyed.push(fn),
    close: () => {
      destroyed = true
      pages.delete(id)
      for (const fn of onDestroyed) fn()
    }
  } as unknown as WebContents & { close(): void }
  pages.set(id, page)
  return page
}

const OPENER = 1
const FIRST_POPUP = 2
const SECOND_POPUP = 3
const POPUP_OF_THE_FIRST_POPUP = 4
const UNRELATED = 5

describe('which pages can read each other because one opened the other', () => {
  let web: InstanceType<typeof WebPages>
  const reachedFrom = (id: number): number[] => web.pagesThatReachEachOther(id).sort()

  beforeEach(() => {
    pages.clear()
    web = new WebPages({
      activeTab: () => null,
      machineOfTab: () => undefined,
      popupSharesForwards: () => undefined
    })
  })

  it('a page, the popup tabs it opened and the ones those opened are one family, whichever of them is asked; closing the first page leaves its popups one family, and a page nobody opened stands alone', () => {
    const opener = aPage(OPENER, 'webview')
    const first = aPage(FIRST_POPUP, 'window')
    aPage(UNRELATED, 'webview')
    web.popupOpenedAsTab(first, opener)
    web.popupOpenedAsTab(aPage(SECOND_POPUP, 'window'), opener)
    web.popupOpenedAsTab(aPage(POPUP_OF_THE_FIRST_POPUP, 'window'), first)

    const family = [OPENER, FIRST_POPUP, SECOND_POPUP, POPUP_OF_THE_FIRST_POPUP]
    for (const id of family) expect(reachedFrom(id), `asked of ${id}`).toEqual(family)
    expect(reachedFrom(UNRELATED)).toEqual([UNRELATED])

    opener.close()
    expect(reachedFrom(SECOND_POPUP)).toEqual(family.slice(1))
  })

  it('a sign-in window is one of the family of the page that opened it, and of a popup tab it opened itself', () => {
    const opener = aPage(OPENER, 'webview')
    const signInWindow = aPage(FIRST_POPUP, 'window')
    web.popupOpened(signInWindow, opener)
    web.popupOpenedAsTab(aPage(SECOND_POPUP, 'window'), signInWindow)

    const family = [OPENER, FIRST_POPUP, SECOND_POPUP]
    for (const id of family) expect(reachedFrom(id), `asked of ${id}`).toEqual(family)
  })

  it('a popup is remembered with the address of the page that opened it, also once that page is closed, and a popup of a report or of an empty popup with the address that one was opened from', () => {
    const ADDRESS = 'http://localhost:3000/shop'
    const opener = aPage(OPENER, 'webview', ADDRESS)
    const report = aPage(FIRST_POPUP, 'window', 'blob:null/0b8a3c52-9d1f')
    const empty = aPage(SECOND_POPUP, 'window')
    web.popupOpenedAsTab(report, opener)
    web.popupOpenedAsTab(empty, report)
    web.popupOpenedAsTab(aPage(POPUP_OF_THE_FIRST_POPUP, 'window'), empty)
    opener.close()
    report.close()

    for (const popup of [SECOND_POPUP, POPUP_OF_THE_FIRST_POPUP])
      expect(web.addressItWasOpenedFrom(popup), `asked of ${popup}`).toBe(ADDRESS)
  })
})
