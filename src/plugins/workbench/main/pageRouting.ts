import fs from 'fs'
import {
  clipboard,
  Menu,
  session,
  type BaseWindow,
  type BrowserWindow,
  type HandlerDetails,
  type IpcMainEvent,
  type WebContents
} from 'electron'
import {
  BROWSER_PARTITION,
  type BrowserOpenRequest,
  type BrowserOverlayOpen,
  type OpenRequest
} from '@shared/types'
import { madeInsideAPage, routeFor, schemeOf } from '@shared/browserRoute'
import { guestMenuItems } from './pageRules'
import { awaitGuestFor } from './extensionManager'
import { openSignInWindow, type PopupWindowOptions } from './signInWindow'
import { closeOnceItStarted, watchItsStart, type PopupTabs } from './popupTabs'
import type { WebPages } from './webPages'
import { CHANNELS } from '../shared/ipc'

export interface PageRoutingDeps {
  push(channel: string, ...args: unknown[]): boolean
  pages: WebPages
  popupTabs: PopupTabs
  openFile(request: OpenRequest): void
  openExternally(url: string): void
  driverOf(guestId: number): string | null
  drivenFromAnotherMachine(guestId: number): boolean
  openAsDrivingAgentsTab(guestId: number, url: string): boolean
  openPopupForItsDriver(
    guestId: number,
    url: string,
    popup: number
  ): Promise<'shown' | 'refused' | 'nobody-drives'>
  handsOn(event: unknown, input: { type: string }): void
  mainWindow(): BrowserWindow | null
  showMainWindow(win: BrowserWindow): void
  showSignInWindows: boolean
}

const BLANK_PAGE = 'about:blank'
const POPUP_WINDOW_FEATURES = /(^|[\s,])(popup|(inner)?width|(inner)?height)\s*(=|,|$)/i

// PLATFORM§8
function aPageMayOpen(url: string, opener: string): boolean {
  const scheme = schemeOf(url)
  if (scheme === 'http:' || scheme === 'https:' || madeInsideAPage(url)) return true
  return scheme === schemeOf(opener) && scheme !== 'data:' && routeFor(url, 'user').target === url
}

export class PageRouting {
  // PLATFORM§6
  private pendingOverlayOpens: BrowserOverlayOpen[] = []
  private overlayListening = false
  private pageOfSignInWindow = new Map<BaseWindow, WebContents>()
  private openedAgainAsOrdinaryTabs = new Set<number>()
  private reportsNotShownYet = new WeakSet<WebContents>()

  constructor(private d: PageRoutingDeps) {}

  sendOverlayOpen(url: string, presentation: 'now' | 'background'): void {
    this.pendingOverlayOpens.push({ url, presentation })
    this.flushOverlayOpens()
  }

  overlayReady(): void {
    this.overlayListening = true
    this.flushOverlayOpens()
  }

  private flushOverlayOpens(): void {
    if (!this.overlayListening) return
    while (this.pendingOverlayOpens.length) {
      if (!this.d.push(CHANNELS.overlayOpen, this.pendingOverlayOpens[0])) return
      this.pendingOverlayOpens.shift()
    }
  }

  overlayListenerLost(): void {
    this.overlayListening = false
  }

  routeGuestPopup(url: string, page: WebContents): void {
    const from = this.d.pages.tabPageBehind(page)
    if (this.d.pages.isOverlay(from)) {
      const decision = routeFor(url, 'user')
      if (decision.dest === 'browser') this.sendOverlayOpen(decision.target, 'now')
      else if (decision.dest === 'system') this.d.openExternally(decision.target)
      else this.d.push(CHANNELS.blockedScheme, url)
      return
    }
    const decision = routeFor(url, 'user')
    if (decision.dest !== 'browser' && this.d.drivenFromAnotherMachine(from.id)) return
    if (decision.dest === 'browser' && this.d.openAsDrivingAgentsTab(from.id, decision.target))
      return
    const tabId = this.d.pages.tabOwning(from)
    if (!tabId) return
    if (decision.dest === 'browser') {
      const payload: BrowserOpenRequest = { tabId, url: decision.target, source: 'user' }
      this.d.push(CHANNELS.pageOpen, payload)
    } else if (decision.dest === 'preview' && fs.existsSync(decision.target)) {
      const payload: OpenRequest = { tabId, path: decision.target, source: 'user' }
      this.d.openFile(payload)
    } else if (decision.dest === 'system') {
      this.d.openExternally(decision.target)
    } else {
      this.d.push(CHANNELS.blockedScheme, url)
    }
  }

  async openExtensionTab(url: string): Promise<WebContents | null> {
    const tabId = this.d.pages.activeTab()
    if (!tabId) return null
    const decision = routeFor(url, 'user')
    const extensionPage = /^chrome-extension:\/\//i.test(url)
    if (!extensionPage && decision.dest !== 'browser') return null
    const target = extensionPage ? url : decision.target
    const payload: BrowserOpenRequest = { tabId, url: target, source: 'user' }
    if (!this.d.push(CHANNELS.pageOpen, payload)) return null
    return awaitGuestFor(target)
  }

  openBackground(e: IpcMainEvent, url: unknown): void {
    if (e.sender.session !== session.fromPartition(BROWSER_PARTITION)) return
    if (typeof url !== 'string' || !url) return
    const from = this.d.pages.tabPageBehind(e.sender)
    if (this.d.pages.isOverlay(from)) {
      this.routeGuestPopup(url.slice(0, 4096), from)
      return
    }
    const decision = routeFor(url.slice(0, 4096), 'user')
    if (decision.dest !== 'browser') {
      this.routeGuestPopup(url, from)
      return
    }
    if (this.d.openAsDrivingAgentsTab(from.id, decision.target)) return
    const tabId = this.d.pages.tabOwning(from)
    if (!tabId) return
    const payload: BrowserOpenRequest = { tabId, url: decision.target, source: 'agent' }
    this.d.push(CHANNELS.pageOpen, payload)
  }

  // PLATFORM§12
  linkBlocked(e: IpcMainEvent, url: unknown): void {
    if (e.sender.session !== session.fromPartition(BROWSER_PARTITION)) return
    if (typeof url !== 'string' || !url) return
    this.d.push(CHANNELS.blockedScheme, url.slice(0, 2048))
  }

  keptBySignInWindow(
    from: BaseWindow | undefined,
    key: 'closes-it' | 'acts-on-its-page' | 'acts-on-the-app'
  ): boolean {
    if (!from || !this.pageOfSignInWindow.has(from)) return false
    if (key === 'closes-it') from.close()
    if (key !== 'acts-on-the-app') return true
    const main = this.d.mainWindow()
    if (main && !main.isDestroyed()) this.d.showMainWindow(main)
    return false
  }

  signInWindowOpeners(): WebContents[] {
    return [...this.pageOfSignInWindow.values()]
  }

  private adoptSignInWindow(win: BrowserWindow, popup: WebContents, opener: WebContents): void {
    this.pageOfSignInWindow.set(win, opener)
    popup.on('input-event', this.d.handsOn)
    const host = this.d.mainWindow()
    const close = (): void => {
      if (!win.isDestroyed()) win.close()
    }
    opener.once('destroyed', close)
    host?.once('closed', close)
    win.once('closed', () => {
      this.pageOfSignInWindow.delete(win)
      opener.removeListener('destroyed', close)
      host?.removeListener('closed', close)
    })
    this.d.pages.popupOpened(popup, opener)
  }

  // PLATFORM§8
  private becomesATab(popup: WebContents, opener: WebContents, details: HandlerDetails): void {
    const { url, postBody, disposition } = details
    watchItsStart(popup)
    if (!popup.opener && !postBody && !madeInsideAPage(url)) {
      this.openedAgainAsOrdinaryTabs.add(popup.id)
      closeOnceItStarted(popup)
      if (url !== BLANK_PAGE) this.routeGuestPopup(url, opener)
      return
    }
    const inTheBackground =
      madeInsideAPage(url) && !popup.opener && disposition === 'background-tab'
    if (madeInsideAPage(url)) {
      this.reportsNotShownYet.add(popup)
      popup.once('did-navigate', () => this.reportsNotShownYet.delete(popup))
    }
    this.d.pages.popupOpenedAsTab(popup, opener)
    this.d.popupTabs.adopt(popup, opener.id)
    const from = this.d.pages.tabPageBehind(opener)
    const showItsTab = (address: string): void => {
      const tabId = this.d.pages.ownerOf(popup) ?? this.d.pages.tabOwning(from)
      if (!tabId) return closeOnceItStarted(popup)
      const payload: BrowserOpenRequest = {
        tabId,
        url: address,
        source: inTheBackground ? 'agent' : 'user',
        popup: popup.id
      }
      if (!this.d.push(CHANNELS.pageOpen, payload)) closeOnceItStarted(popup)
    }
    void this.d.openPopupForItsDriver(from.id, url, popup.id).then((went) => {
      if (popup.isDestroyed() || went === 'shown') return
      if (went === 'refused') return closeOnceItStarted(popup)
      if (inTheBackground && this.reportsNotShownYet.has(popup))
        popup.once('did-navigate', () => showItsTab(url))
      else showItsTab(url)
      if (inTheBackground) return
      // PLATFORM§8
      popup.on('did-start-navigation', ({ url: address, isMainFrame, initiator }) => {
        const byAnotherPage = isMainFrame && !!initiator && initiator.top !== popup.mainFrame
        if (byAnotherPage && !opener.isDestroyed() && this.d.pages.takeGesture(opener))
          showItsTab(address)
      })
    })
  }

  downloadStartedFrom(page: WebContents): void {
    if (this.reportsNotShownYet.has(page)) closeOnceItStarted(page)
  }

  mayNotLoad(guestId: number | undefined): boolean {
    return guestId !== undefined && this.openedAgainAsOrdinaryTabs.has(guestId)
  }

  private sendsItsAddressToTheOverlay(popup: WebContents, opener: WebContents): void {
    this.d.pages.popupOpened(popup, opener)
    popup.on('will-navigate', (e) => e.preventDefault())
    popup.once('will-navigate', ({ url }) => {
      this.routeGuestPopup(url, opener)
      setImmediate(() => {
        if (!popup.isDestroyed()) popup.close()
      })
    })
  }

  private opensAsSignInWindow(
    from: WebContents,
    { url, disposition, features }: HandlerDetails
  ): boolean {
    return (
      disposition === 'new-window' &&
      POPUP_WINDOW_FEATURES.test(features) &&
      (url === BLANK_PAGE || /^https?:/i.test(url)) &&
      !this.d.pages.isOverlay(from) &&
      this.d.driverOf(from.id) === null &&
      !this.d.drivenFromAnotherMachine(from.id) &&
      this.d.pages.takeGesture(from)
    )
  }

  watchPopups(): void {
    this.d.pages.onEveryWebPage((contents) => {
      contents.setWindowOpenHandler((details) => {
        if (contents.session !== session.fromPartition(BROWSER_PARTITION)) return { action: 'deny' }
        // PLATFORM§8
        if (this.opensAsSignInWindow(contents, details)) {
          return {
            action: 'allow',
            createWindow: (options) => {
              const { host, page } = openSignInWindow(options, this.d.showSignInWindows)
              this.adoptSignInWindow(host, page, contents)
              return page
            }
          }
        }
        const inTheOverlay = this.d.pages.isOverlay(contents)
        // PLATFORM§8
        if (
          details.url === BLANK_PAGE ||
          (!inTheOverlay && aPageMayOpen(details.url, contents.getURL()))
        ) {
          return {
            action: 'allow',
            outlivesOpener: !inTheOverlay,
            overrideBrowserWindowOptions: { webPreferences: { plugins: true } },
            createWindow: ({ webContents: popup }: PopupWindowOptions) => {
              if (inTheOverlay) this.sendsItsAddressToTheOverlay(popup!, contents)
              else this.becomesATab(popup!, contents, details)
              return popup!
            }
          }
        }
        this.routeGuestPopup(details.url, contents)
        return { action: 'deny' }
      })
    })
  }

  watchContextMenu(): void {
    this.d.pages.onEveryWebPage((contents) => {
      contents.on('context-menu', (_event, params) => {
        if (contents.session !== session.fromPartition(BROWSER_PARTITION)) return
        const items = guestMenuItems({ ...params, inTheOverlay: this.d.pages.isOverlay(contents) })
        if (!items.length) return
        Menu.buildFromTemplate(
          items.map((item) => ({
            label: item.label,
            click: () => {
              if (item.action === 'copy-link') clipboard.writeText(item.target)
              else if (item.action !== 'open-link') contents.downloadURL(item.target)
              else if (!madeInsideAPage(item.target)) this.routeGuestPopup(item.target, contents)
              else
                void params.frame
                  ?.executeJavaScript(
                    `Object.assign(document.createElement('a'), { href: ${JSON.stringify(item.target)}, target: '_blank' }).click()`,
                    true
                  )
                  .catch(() => {})
            }
          }))
        ).popup()
      })
    })
  }
}
