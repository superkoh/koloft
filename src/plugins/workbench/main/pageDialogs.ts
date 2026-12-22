import crypto from 'crypto'
import { app, session, type IpcMainEvent, type WebContents } from 'electron'
import {
  BROWSER_PARTITION,
  type BrowserAuthChallenge,
  type BrowserDialogAnswer,
  type BrowserJsDialog
} from '@shared/types'
import { authPromptFor, certHostOf, certTrusted, jsDialogFor } from './pageRules'
import { CHANNELS } from '../shared/ipc'

export interface PageDialogsDeps {
  push(channel: string, ...args: unknown[]): boolean
  isOverlay(page: WebContents): boolean
  ownerOf(page: WebContents): string | undefined
  tabPageBehind(page: WebContents): WebContents
}

export class PageDialogs {
  // ADR-0009
  private trustedCertHosts = new Set<string>()
  private pendingAuth = new Map<
    string,
    { page: number; respond: (username?: string, password?: string) => void }
  >()
  private pendingJsDialogs = new Map<
    string,
    { page: number; respond: (answer: BrowserDialogAnswer) => void }
  >()

  constructor(private d: PageDialogsDeps) {}

  modalPages(): number[] {
    return [...this.pendingAuth.values(), ...this.pendingJsDialogs.values()].map((p) => p.page)
  }

  private dialogUpOn(page: WebContents): boolean {
    return this.modalPages().includes(this.d.tabPageBehind(page).id)
  }

  private dropWhenGone(
    page: WebContents,
    pending: Map<string, unknown>,
    id: string,
    unblockThePage: () => void
  ): () => void {
    const stopWatching = (): void => {
      page.off('destroyed', drop)
      page.off('did-start-navigation', onNavigate)
    }
    const drop = (): void => {
      stopWatching()
      if (!pending.delete(id)) return
      if (!page.isDestroyed()) unblockThePage()
      this.d.push(CHANNELS.dialogGone, id)
    }
    const onNavigate = (details: { isMainFrame: boolean; isSameDocument: boolean }): void => {
      if (details.isMainFrame && !details.isSameDocument) drop()
    }
    page.once('destroyed', drop)
    page.on('did-start-navigation', onNavigate)
    return stopWatching
  }

  private shownWhere(page: WebContents): { guestId: number; overlay: boolean; onPage: boolean } {
    const drawnOn = this.d.tabPageBehind(page)
    const overlay = this.d.isOverlay(drawnOn)
    return { guestId: drawnOn.id, overlay, onPage: !overlay && !!this.d.ownerOf(drawnOn) }
  }

  // PLATFORM§12
  watchSignIns(): void {
    app.on('login', (event, contents, details, authInfo, callback) => {
      if (contents.session !== session.fromPartition(BROWSER_PARTITION)) return
      const prompt = authPromptFor(details, authInfo, this.dialogUpOn(contents))
      if (!prompt) return
      event.preventDefault()
      const id = crypto.randomUUID()
      const stopWatching = this.dropWhenGone(contents, this.pendingAuth, id, () => {})
      this.pendingAuth.set(id, {
        page: this.d.tabPageBehind(contents).id,
        respond: (username, password) => {
          stopWatching()
          callback(username, password)
        }
      })
      const payload: BrowserAuthChallenge = {
        id,
        kind: 'auth',
        ...prompt,
        ...this.shownWhere(contents)
      }
      this.d.push(CHANNELS.authChallenge, payload)
    })
  }

  // PLATFORM§12
  watchCertificates(): void {
    app.on('certificate-error', (event, contents, url, _error, _cert, callback) => {
      if (contents.session !== session.fromPartition(BROWSER_PARTITION)) return
      event.preventDefault()
      callback(certTrusted(this.trustedCertHosts, certHostOf(url)))
    })
  }

  certProceed(url: unknown): void {
    const host = certHostOf(typeof url === 'string' ? url : '')
    if (!host) return
    this.trustedCertHosts.add(host)
  }

  // PLATFORM§12
  async clearSiteData(): Promise<void> {
    const ses = session.fromPartition(BROWSER_PARTITION)
    this.trustedCertHosts.clear()
    await ses.clearData()
    await ses.clearAuthCache()
    await ses.closeAllConnections()
  }

  authAnswer(id: string, answer: BrowserDialogAnswer): void {
    const respond = this.pendingAuth.get(id)?.respond
    if (!respond) return
    this.pendingAuth.delete(id)
    if (answer?.ok && typeof answer.username === 'string') {
      respond(answer.username, answer.password ?? '')
    } else respond()
  }

  jsDialog(
    e: IpcMainEvent,
    request: { kind?: unknown; message?: unknown; defaultValue?: unknown }
  ): void {
    const cancel = { ok: false } satisfies BrowserDialogAnswer
    if (e.sender.session !== session.fromPartition(BROWSER_PARTITION)) {
      e.returnValue = cancel
      return
    }
    const dialog = jsDialogFor(request ?? {}, e.senderFrame?.url ?? '', this.dialogUpOn(e.sender))
    if (!dialog) {
      e.returnValue = cancel
      return
    }
    const id = crypto.randomUUID()
    const stopWatching = this.dropWhenGone(e.sender, this.pendingJsDialogs, id, () => {
      e.returnValue = cancel
    })
    this.pendingJsDialogs.set(id, {
      page: this.d.tabPageBehind(e.sender).id,
      respond: (answer) => {
        stopWatching()
        e.returnValue = answer
      }
    })
    const payload: BrowserJsDialog = { id, ...dialog, ...this.shownWhere(e.sender) }
    this.d.push(CHANNELS.jsDialog, payload)
  }

  jsDialogAnswer(id: string, answer: BrowserDialogAnswer): void {
    const respond = this.pendingJsDialogs.get(id)?.respond
    if (!respond) return
    this.pendingJsDialogs.delete(id)
    respond(
      answer?.ok
        ? { ok: true, value: typeof answer.value === 'string' ? answer.value : '' }
        : { ok: false }
    )
  }
}
