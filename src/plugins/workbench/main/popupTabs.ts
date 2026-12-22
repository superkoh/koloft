import { WebContentsView, type BrowserWindow, type WebContents } from 'electron'
import type { PopupBox, PopupShown, PopupState } from '@shared/types'
import { CHANNELS } from '../shared/ipc'

export interface PopupTabsDeps {
  push(channel: string, ...args: unknown[]): boolean
  mainWindow(): BrowserWindow | null
}

interface PopupTab {
  view: WebContentsView
  page: WebContents
  report(): void
}

const KEEPS_THE_KEYS_PX = 1
const SIZE_UNTIL_ITS_TAB_IS_LAID_OUT = { x: 0, y: 0, width: 1000, height: 700 }

// PLATFORM§8
export class PopupTabs {
  private tabs = new Map<number, PopupTab>()

  constructor(private d: PopupTabsDeps) {}

  adopt(page: WebContents): void {
    const guestId = page.id
    const view = new WebContentsView({ webContents: page })
    view.setBounds(SIZE_UNTIL_ITS_TAB_IS_LAID_OUT)
    let shownUrl = ''
    let failure: object | null = null
    const tell = (type: string, detail: object = {}): void => {
      const state: PopupState = {
        url: page.getURL() || 'about:blank',
        loading: page.isLoading(),
        canBack: page.navigationHistory.canGoBack(),
        canForward: page.navigationHistory.canGoForward()
      }
      this.d.push(CHANNELS.popupEvent, { guestId, type, detail, state })
    }
    const tellLoading = (): void =>
      tell(page.isLoading() ? 'did-start-loading' : 'did-stop-loading')
    this.tabs.set(guestId, {
      view,
      page,
      report: () => {
        tell('did-attach')
        if (shownUrl) tell('did-navigate', { url: shownUrl })
        if (page.getTitle()) tell('page-title-updated', { title: page.getTitle() })
        if (failure) tell('did-fail-load', failure)
        if (page.isCrashed()) tell('render-process-gone')
        tellLoading()
      }
    })
    page.on('did-start-loading', tellLoading)
    page.on('did-stop-loading', tellLoading)
    page.on('did-navigate', (_e, url) => {
      shownUrl = url
      failure = null
      tell('did-navigate', { url })
    })
    page.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (isMainFrame) shownUrl = url
      tell('did-navigate-in-page', { url, isMainFrame })
    })
    page.on('page-title-updated', (_e, title) => tell('page-title-updated', { title }))
    page.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
      const detail = { errorCode, errorDescription, validatedURL, isMainFrame }
      if (isMainFrame) failure = detail
      tell('did-fail-load', detail)
    })
    page.on('render-process-gone', () => tell('render-process-gone'))
    page.on('found-in-page', (_e, result) => tell('found-in-page', { result }))
    page.on('focus', () => tell('popup-focus'))
    page.on('blur', () => tell('popup-blur'))
    page.once('destroyed', () => {
      this.tabs.delete(guestId)
      const win = this.d.mainWindow()
      if (win && !win.isDestroyed()) win.contentView.removeChildView(view)
      this.d.push(CHANNELS.popupEvent, { guestId, type: 'close' })
    })
  }

  closeAll(): void {
    for (const { page } of this.tabs.values()) page.close()
  }

  private giveKoloftTheKeys(page: WebContents): void {
    if (page.isFocused()) this.d.mainWindow()?.webContents.focus()
  }

  private place({ view, page }: PopupTab, box: PopupBox, shown: PopupShown): void {
    const win = this.d.mainWindow()
    if (!win || win.isDestroyed()) return
    const zoom = win.webContents.getZoomFactor()
    const [windowWidth, windowHeight] = win.getContentSize()
    const { x, y } =
      shown === 'under-something'
        ? { x: windowWidth - KEEPS_THE_KEYS_PX, y: windowHeight - KEEPS_THE_KEYS_PX }
        : { x: Math.round(box.x * zoom), y: Math.round(box.y * zoom) }
    if (box.width && box.height)
      view.setBounds({
        x,
        y,
        width: Math.round(box.width * zoom),
        height: Math.round(box.height * zoom)
      })
    const inTheWindow = win.contentView.children.includes(view)
    if (shown !== 'off-screen') {
      if (!inTheWindow) win.contentView.addChildView(view)
    } else if (inTheWindow) {
      this.giveKoloftTheKeys(page)
      win.contentView.removeChildView(view)
    }
  }

  async call(guestId: unknown, what: unknown, ...args: unknown[]): Promise<unknown> {
    const tab = this.tabs.get(Number(guestId))
    if (!tab) {
      if (what === 'report') this.d.push(CHANNELS.popupEvent, { guestId, type: 'close' })
      return undefined
    }
    const { page } = tab
    const history = page.navigationHistory
    const calls: Record<string, (...a: never[]) => unknown> = {
      report: tab.report,
      place: (box: PopupBox, shown: PopupShown) => this.place(tab, box, shown),
      picture: () =>
        page.capturePage().then(
          (picture) => picture.toDataURL(),
          () => null
        ),
      giveKoloftTheKeys: () => this.giveKoloftTheKeys(page),
      focus: () => page.focus(),
      close: () => page.close(),
      loadURL: (url: string) => void page.loadURL(url).catch(() => {}),
      reload: () => page.reload(),
      stop: () => page.stop(),
      goBack: () => history.goBack(),
      goForward: () => history.goForward(),
      setZoomFactor: (factor: number) => page.setZoomFactor(factor),
      findInPage: (text: string, options?: Electron.FindInPageOptions) =>
        void page.findInPage(text, options),
      stopFindInPage: (action: 'clearSelection' | 'keepSelection' | 'activateSelection') =>
        page.stopFindInPage(action),
      executeJavaScript: (code: string) => page.executeJavaScript(code)
    }
    return await calls[String(what)]?.(...(args as never[]))
  }
}
