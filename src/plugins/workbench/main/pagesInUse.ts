import { webContents, type WebContents } from 'electron'
import type { BrowserPagesInUse } from '@shared/types'
import type { WebPages } from './webPages'

export interface PageHeldElsewhere {
  tabId: string
  guestId?: number
}

export interface PagesInUseDeps {
  pages: WebPages
  held(): number[]
  modalPages(): number[]
  signInWindowOpeners(): WebContents[]
  heldElsewhere(): PageHeldElsewhere[]
  ownerDriven(owner: string): boolean
  drivenFromAnotherMachine(guestId: number): boolean
  windowOnScreen(): boolean
  soundedLately(page: WebContents): boolean
  holdsAnEdit(page: WebContents): boolean
}

export function pagesInUse(d: PagesInUseDeps): BrowserPagesInUse {
  const guestIds = new Set<number>([
    ...d.held(),
    ...d.modalPages(),
    ...d.pages.pagesTiedToAPopupTab()
  ])
  const owners = new Set<string>()
  const keepOwnerOf = (page: WebContents): void => {
    guestIds.add(page.id)
    const owner = d.pages.ownerOf(page)
    if (owner) owners.add(owner)
  }
  for (const opener of d.signInWindowOpeners()) if (!opener.isDestroyed()) keepOwnerOf(opener)
  for (const ask of d.heldElsewhere()) {
    owners.add(ask.tabId)
    if (ask.guestId !== undefined) guestIds.add(ask.guestId)
  }
  for (const page of webContents.getAllWebContents()) {
    if (page.isDestroyed() || !d.pages.isTabPage(page)) continue
    const owner = d.pages.ownerOf(page)
    if (owner && d.ownerDriven(owner)) owners.add(owner)
    if (
      page.isLoading() ||
      page.debugger.isAttached() ||
      page.isDevToolsOpened() ||
      d.soundedLately(page) ||
      d.holdsAnEdit(page) ||
      d.drivenFromAnotherMachine(page.id)
    )
      guestIds.add(page.id)
  }
  return {
    guestIds: [...guestIds],
    owners: [...owners],
    windowOnScreen: d.windowOnScreen()
  }
}
