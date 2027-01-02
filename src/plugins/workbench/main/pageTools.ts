import crypto from 'crypto'
import { clipboard, session, webContents, type WebContents } from 'electron'
import { BROWSER_PARTITION, type PageSpot, type PageWords } from '@shared/types'
import { pagePathOf } from '@shared/browserRoute'
import { isWebPagePath } from '@shared/preview'
import { guestShortcut } from '@shared/shortcutDispatch'
import { CH } from '@shared/ipcChannels'
import { within } from '@core/within'
import { pickElement, pickText, stopPick } from './elementPick'
import { mutedWhileHidden } from './mutedWhileHidden'
import type { WebPages } from './webPages'
import { CHANNELS } from '../shared/ipc'

const DEFAULT_BROWSER_GUEST_LIMIT = 12

export interface PageToolsDeps {
  push(channel: string, ...args: unknown[]): boolean
  pages: WebPages
  machineOfTab(tabId: string): string | undefined
  savePickOn(machine: string, name: string, png: Buffer): Promise<string>
  savePickOnThisMac(png: Buffer): Promise<string>
  handsOn(event: unknown, input: { type: string }): void
  underTest: boolean
}

const A_PAGE_TELLS_ITS_WORDS_WITHIN_MS = 5000
const A_PAUSE_IN_THE_MUSIC_LASTS_AT_MOST_MS = 60_000

export class PageTools {
  private mutedWhileHidden = mutedWhileHidden<WebContents>()
  private silentSince = new WeakMap<WebContents, number>()
  private loadedFrom = new WeakMap<WebContents, string>()

  constructor(private d: PageToolsDeps) {}

  guestLimit(): number {
    const injected = Number(process.env.KOLOFT_BROWSER_GUEST_LIMIT)
    return Number.isInteger(injected) && injected > 0 ? injected : DEFAULT_BROWSER_GUEST_LIMIT
  }

  windowHidden(): void {
    this.mutedWhileHidden.hide(
      webContents.getAllWebContents().filter((page) => this.d.pages.isTabPage(page))
    )
  }

  windowShown(): void {
    for (const page of this.mutedWhileHidden.show())
      this.d.push(CHANNELS.audioState, {
        guestId: page.id,
        audible: page.isCurrentlyAudible(),
        muted: false
      })
  }

  watchMuteWhileHidden(): void {
    this.d.pages.onEveryTabPage((contents) => this.mutedWhileHidden.opened(contents))
  }

  // PLATFORM§12
  watchUnload(): void {
    this.d.pages.onEveryWebPage((contents) => {
      contents.on('will-prevent-unload', (event) => {
        if (contents.session !== session.fromPartition(BROWSER_PARTITION)) return
        event.preventDefault()
      })
    })
  }

  // PLATFORM§8
  muteUnderTest(): void {
    if (!this.d.underTest) return
    this.d.pages.onEveryWebPage((contents) => {
      contents.setAudioMuted(true)
    })
  }

  watchFullscreen(): void {
    this.d.pages.onEveryTabPage((contents) => {
      const guestId = contents.id
      let pageFullscreen = false
      const left = (): void => {
        if (!pageFullscreen) return
        pageFullscreen = false
        this.d.push(CHANNELS.fullscreen, { guestId, on: false })
      }
      // PLATFORM§7
      contents.on('input-event', (_event, input) => {
        if (!pageFullscreen || input.type !== 'rawKeyDown') return
        if ((input as { key?: string }).key !== 'Escape') return
        contents.executeJavaScript('document.exitFullscreen?.()').catch(() => {})
      })
      contents.on('enter-html-full-screen', () => {
        if (contents.session !== session.fromPartition(BROWSER_PARTITION)) return
        pageFullscreen = true
        this.d.push(CHANNELS.fullscreen, { guestId, on: true })
      })
      contents.on('leave-html-full-screen', () => {
        if (contents.session !== session.fromPartition(BROWSER_PARTITION)) return
        left()
      })
      // PLATFORM§8
      contents.on('render-process-gone', left)
      contents.once('destroyed', left)
    })
  }

  // PLATFORM§13
  soundedLately(page: WebContents): boolean {
    const since = this.silentSince.get(page) ?? -Infinity
    return page.isCurrentlyAudible() || Date.now() - since < A_PAUSE_IN_THE_MUSIC_LASTS_AT_MOST_MS
  }

  watchAudio(): void {
    this.d.pages.onEveryTabPage((contents) => {
      contents.on('audio-state-changed', (event) => {
        if (!event.audible) this.silentSince.set(contents, Date.now())
        if (contents.session !== session.fromPartition(BROWSER_PARTITION)) return
        this.d.push(CHANNELS.audioState, {
          guestId: contents.id,
          audible: event.audible,
          muted: contents.isAudioMuted()
        })
      })
    })
  }

  watchKeys(): void {
    const sendGuestCommand = (cmd: ReturnType<typeof guestShortcut>): void => {
      if (!cmd) return
      if (cmd === 'find') this.d.push(CH.shortcut.find)
      else if (cmd === 'cycle-next' || cmd === 'cycle-prev') {
        this.d.push(CH.shortcut.workbench, cmd)
      } else this.d.push(CH.shortcut.browser, cmd)
    }
    // PLATFORM§12
    const pdfKeepsItsNativeFind = (
      cmd: ReturnType<typeof guestShortcut>,
      contents: WebContents
    ): boolean => cmd === 'find' && /\.pdf(?:[?#]|$)/i.test(contents.getURL())
    // PLATFORM§7
    this.d.pages.onEveryTabPage((contents) => {
      contents.on('input-event', this.d.handsOn)
      contents.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown') return
        if (!(input.meta || input.control)) return
        const cmd = guestShortcut(input)
        if (pdfKeepsItsNativeFind(cmd, contents)) return
        if (cmd) {
          event.preventDefault()
          sendGuestCommand(cmd)
        }
      })
      // PLATFORM§7
      contents.on('input-event', (_event, input) => {
        if (input.type !== 'rawKeyDown') return
        const mods = input.modifiers ?? []
        const cmd = guestShortcut({
          key: (input as { key?: string }).key ?? '',
          meta: mods.includes('meta') || mods.includes('command') || mods.includes('cmd'),
          control: mods.includes('control') || mods.includes('ctrl'),
          shift: mods.includes('shift'),
          alt: mods.includes('alt')
        })
        if (pdfKeepsItsNativeFind(cmd, contents)) return
        if (cmd) sendGuestCommand(cmd)
      })
    })
  }

  devtools(id: unknown): void {
    const guest = this.tabPage(id)
    if (!guest) return
    if (guest.isDevToolsOpened()) guest.closeDevTools()
    else guest.openDevTools({ mode: 'detach', activate: !this.d.underTest })
  }

  private tabPage(id: unknown): WebContents | null {
    const guest = typeof id === 'number' ? webContents.fromId(id) : undefined
    if (!guest || !this.d.pages.isTabPage(guest)) return null
    return guest.session === session.fromPartition(BROWSER_PARTITION) ? guest : null
  }

  // PLATFORM§108
  watchLoadedAddresses(): void {
    this.d.pages.onEveryTabPage((contents) => {
      contents.on('did-navigate', (_event, url) => this.loadedFrom.set(contents, url))
    })
  }

  private htmlFileIn(page: WebContents): string | null {
    const path = pagePathOf(this.loadedFrom.get(page) ?? '')
    return path && isWebPagePath(path) ? path : null
  }

  selectionEnds(page: WebContents, end: PageSpot | null): void {
    this.d.push(CHANNELS.selectionEnd, {
      guestId: page.id,
      end: this.htmlFileIn(page) ? end : null
    })
  }

  async selectedWords(id: unknown): Promise<(PageWords & { path: string }) | null> {
    const guest = this.tabPage(id)
    if (!guest || !this.htmlFileIn(guest)) return null
    // PLATFORM§108
    const told = new Promise<PageWords | null>((resolve) => {
      guest.mainFrame.ipc.once(CHANNELS.selectedWordsRead, (_e, read) => resolve(read))
      guest.mainFrame.send(CHANNELS.readSelectedWords)
    })
    const words = await within(told, A_PAGE_TELLS_ITS_WORDS_WITHIN_MS, 'the page did not answer')
    const path = this.htmlFileIn(guest)
    return words && path ? { ...words, path } : null
  }

  async pick(id: unknown, tabId: unknown): Promise<string | null> {
    const guest = this.tabPage(id)
    if (!guest || typeof tabId !== 'string') return null
    const picked = await pickElement(guest)
    if (!picked) return null
    if (picked.pictureFailed)
      this.d.push(
        CH.toast.show,
        `The picture of the element could not be taken: ${picked.pictureFailed}`
      )
    const machine = this.d.machineOfTab(tabId)
    const picture = picked.png
      ? await (
          machine
            ? this.d.savePickOn(machine, `${crypto.randomUUID()}.png`, picked.png)
            : this.d.savePickOnThisMac(picked.png)
        ).catch((error) => {
          const why = error instanceof Error ? error.message : String(error)
          this.d.push(
            CH.toast.show,
            machine
              ? `The picture of the element could not be copied to ${machine}: ${why}`
              : `The picture of the element could not be saved: ${why}`
          )
          return null
        })
      : null
    return pickText(picked, picture)
  }

  pickStop(id: unknown): void {
    if (typeof id === 'number') stopPick(id)
  }

  setMuted(guestId: unknown, muted: unknown): void {
    if (typeof guestId !== 'number') return
    const contents = webContents.fromId(guestId)
    if (!contents || contents.session !== session.fromPartition(BROWSER_PARTITION)) return
    contents.setAudioMuted(muted === true)
  }

  copyText(text: unknown): void {
    if (typeof text !== 'string' || !text) return
    clipboard.writeText(text.slice(0, 8192))
  }
}
