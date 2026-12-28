import { app, webContents, type WebContents } from 'electron'
import { isWorkspaceWorkbenchKey, workspaceOfWorkbenchKey } from '@shared/workbenchState'
import { madeInsideAPage } from '@shared/browserRoute'
import { parseRemoteKey } from '@shared/remoteKey'
import { gestureFresh } from './pageRules'

const A_NEW_PAGE_REPORTS_ITS_TAB_WITHIN_MS = 3000
const CHROMIUM_USER_ACTIVATION_INPUTS = new Set(['mouseDown', 'keyDown'])

export interface WebPagesDeps {
  activeTab(): string | null
  machineOfTab(tabId: string): string | undefined
  popupSharesForwards(popupId: number, openerId: number): void
}

function hasNoAddressOfItsOwn(url: string): boolean {
  return ['', 'about:blank'].includes(url) || madeInsideAPage(url)
}

export class WebPages {
  private watchers: ((contents: WebContents) => void)[] = []
  private owners = new WeakMap<WebContents, string>()
  private ownerWaiters = new Map<number, ((owner: string | null) => void)[]>()
  private overlay = new Set<number>()
  private gestures = new WeakMap<WebContents, number>()
  private openers = new WeakMap<WebContents, WebContents>()
  private openedFrom = new Map<number, string>()
  private popups = new Set<WebContents>()
  private popupTabs = new Set<WebContents>()

  constructor(private d: WebPagesDeps) {}

  start(): void {
    app.on('web-contents-created', (_e, contents) => {
      if (!this.isTabPage(contents)) return
      for (const w of this.watchers) w(contents)
    })
  }

  activeTab(): string | null {
    return this.d.activeTab()
  }

  onEveryWebPage(watch: (contents: WebContents) => void): void {
    this.watchers.push(watch)
  }

  onEveryTabPage(watch: (contents: WebContents) => void): void {
    this.onEveryWebPage((contents) => {
      if (this.isTabPage(contents)) watch(contents)
    })
  }

  isTabPage(page: WebContents): boolean {
    return page.getType() === 'webview' || this.popupTabs.has(page)
  }

  popupOpened(popup: WebContents, opener: WebContents): void {
    const popupId = popup.id
    this.openers.set(popup, opener)
    this.d.popupSharesForwards(popupId, opener.id)
    const from = opener.getURL()
    this.openedFrom.set(
      popupId,
      hasNoAddressOfItsOwn(from) ? (this.openedFrom.get(opener.id) ?? from) : from
    )
    this.popups.add(popup)
    popup.once('destroyed', () => {
      this.popups.delete(popup)
      this.openedFrom.delete(popupId)
    })
    void this.reportedOwner(opener.id).then((owner) => {
      if (owner) this.recordOwner(popupId, owner)
    })
    for (const w of this.watchers) w(popup)
  }

  popupOpenedAsTab(popup: WebContents, opener: WebContents): void {
    this.popupTabs.add(popup)
    popup.once('destroyed', () => this.popupTabs.delete(popup))
    this.popupOpened(popup, opener)
  }

  tabPageBehind(page: WebContents): WebContents {
    const opener = this.popupTabs.has(page) ? undefined : this.openers.get(page)
    return opener ? this.tabPageBehind(opener) : page
  }

  private firstOpener(page: WebContents): WebContents {
    const opener = this.openers.get(page)
    return opener ? this.firstOpener(opener) : page
  }

  // PLATFORM§8
  pagesThatReachEachOther(guestId: number): number[] {
    const page = webContents.fromId(guestId)
    if (!page) return [guestId]
    const first = this.firstOpener(page)
    const popups = [...this.popups].filter((popup) => this.firstOpener(popup) === first)
    return [...new Set([page, first, ...popups])].filter((p) => !p.isDestroyed()).map((p) => p.id)
  }

  pagesTiedToAPopupTab(): number[] {
    return [...this.popupTabs].flatMap((popup) => {
      const opener = this.openers.get(popup)
      if (opener && !opener.isDestroyed()) return [popup.id, opener.id]
      return hasNoAddressOfItsOwn(popup.getURL()) ? [popup.id] : []
    })
  }

  addressItWasOpenedFrom(guestId: number): string | undefined {
    return this.openedFrom.get(guestId)
  }

  ownerOf(page: WebContents): string | undefined {
    return this.owners.get(page)
  }

  tabOwning(page: WebContents): string | null {
    return this.owners.get(page) ?? this.activeTab()
  }

  pagesOf(tabId: string): WebContents[] {
    return webContents
      .getAllWebContents()
      .filter((wc) => !wc.isDestroyed() && this.owners.get(wc) === tabId)
  }

  reportedOwner(guestId: number): Promise<string | null> {
    const guest = webContents.fromId(guestId)
    if (!guest || this.overlay.has(guestId)) return Promise.resolve(null)
    const known = this.owners.get(guest)
    if (known) return Promise.resolve(known)
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const left = (this.ownerWaiters.get(guestId) ?? []).filter((w) => w !== answer)
        if (left.length) this.ownerWaiters.set(guestId, left)
        else this.ownerWaiters.delete(guestId)
        resolve(this.owners.get(guest) ?? null)
      }, A_NEW_PAGE_REPORTS_ITS_TAB_WITHIN_MS)
      const answer = (owner: string | null): void => {
        clearTimeout(timer)
        resolve(owner)
      }
      this.ownerWaiters.set(guestId, [...(this.ownerWaiters.get(guestId) ?? []), answer])
    })
  }

  recordOwner(guestId: number, owner: string): void {
    const guest = webContents.fromId(guestId)
    if (guest) this.owners.set(guest, owner)
    for (const resolve of this.ownerWaiters.get(guestId) ?? []) resolve(owner)
    this.ownerWaiters.delete(guestId)
  }

  tabMoved(oldTabId: string, newTabId: string): void {
    for (const wc of webContents.getAllWebContents())
      if (this.owners.get(wc) === oldTabId) this.owners.set(wc, newTabId)
  }

  machineOfOwner(owner: string): string | undefined {
    return isWorkspaceWorkbenchKey(owner)
      ? parseRemoteKey(workspaceOfWorkbenchKey(owner))?.host
      : this.d.machineOfTab(owner)
  }

  pageGone(guestId: number): void {
    this.ownerWaiters.delete(guestId)
  }

  overlayReported(guestId: unknown, on: unknown): void {
    if (typeof guestId !== 'number') return
    if (on) this.overlay.add(guestId)
    else this.overlay.delete(guestId)
    if (!on) return
    for (const resolve of this.ownerWaiters.get(guestId) ?? []) resolve(null)
    this.ownerWaiters.delete(guestId)
  }

  isOverlay(contents: WebContents): boolean {
    return this.overlay.has(this.tabPageBehind(contents).id)
  }

  watchGestures(): void {
    this.onEveryWebPage((contents) => {
      contents.on('input-event', (_ev, input) => {
        if (CHROMIUM_USER_ACTIVATION_INPUTS.has(input.type)) {
          this.gestures.set(contents, Date.now())
        }
      })
    })
  }

  takeGesture(contents: WebContents): boolean {
    const fresh = gestureFresh(this.gestures.get(contents), Date.now())
    this.gestures.delete(contents)
    return fresh
  }
}
