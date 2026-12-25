import { WebContentsView, type BrowserWindow, type WebContents } from 'electron'
import type { PopupShown, PopupState } from '@shared/types'
import type { Box } from './guestTap'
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
const PICTURE_QUALITY = 85
const SIZE_UNTIL_ITS_TAB_IS_LAID_OUT = { x: 0, y: 0, width: 1000, height: 700 }

const PAGE_CALLS_PASSED_ON = new Set([
  'focus',
  'reload',
  'stop',
  'setZoomFactor',
  'stopFindInPage',
  'executeJavaScript'
])

const startOf = new WeakMap<WebContents, Promise<void>>()

export function watchItsStart(popup: WebContents): void {
  startOf.set(popup, new Promise((resolve) => popup.once('did-start-navigation', () => resolve())))
}

// PLATFORM§8
export function closeOnceItStarted(popup: WebContents): void {
  void startOf.get(popup)?.then(() => {
    if (!popup.isDestroyed()) popup.close()
  })
}

// PLATFORM§8
export class PopupTabs {
  private tabs = new Map<number, PopupTab>()

  constructor(private d: PopupTabsDeps) {}

  adopt(page: WebContents, opener: number): void {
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
        canForward: page.navigationHistory.canGoForward(),
        opener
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

  private place({ view, page }: PopupTab, box: Box, asked: PopupShown): void {
    const shown = box.width && box.height ? asked : 'off-screen'
    const win = this.d.mainWindow()
    if (!win || win.isDestroyed()) return
    const zoom = win.webContents.getZoomFactor()
    const [windowWidth, windowHeight] = win.getContentSize()
    const { x, y } =
      shown === 'under-something'
        ? { x: windowWidth - KEEPS_THE_KEYS_PX, y: windowHeight - KEEPS_THE_KEYS_PX }
        : { x: Math.round(box.x * zoom), y: Math.round(box.y * zoom) }
    if (shown !== 'off-screen')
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
    if (PAGE_CALLS_PASSED_ON.has(String(what)))
      return await (page as unknown as Record<string, (...a: unknown[]) => unknown>)[String(what)](
        ...args
      )
    const calls: Record<string, (...a: never[]) => unknown> = {
      report: tab.report,
      place: (box: Box, shown: PopupShown) => this.place(tab, box, shown),
      picture: () =>
        page.capturePage().then(
          (picture) =>
            `data:image/jpeg;base64,${picture.toJPEG(PICTURE_QUALITY).toString('base64')}`,
          () => null
        ),
      giveKoloftTheKeys: () => this.giveKoloftTheKeys(page),
      close: () => closeOnceItStarted(page),
      loadURL: (url: string) => void page.loadURL(url).catch(() => {}),
      goBack: () => page.navigationHistory.goBack(),
      goForward: () => page.navigationHistory.goForward(),
      findInPage: (text: string, options?: Electron.FindInPageOptions) =>
        void page.findInPage(text, options)
    }
    return await calls[String(what)]?.(...(args as never[]))
  }
}
