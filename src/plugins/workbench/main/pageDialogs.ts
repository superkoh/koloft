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
    return this.modalPages().includes(page.id)
  }

  private dropWhenGone(page: WebContents, pending: Map<string, unknown>, id: string): () => void {
    const gone = (): void => {
      pending.delete(id)
    }
    page.once('destroyed', gone)
    return () => page.removeListener('destroyed', gone)
  }

  // PLATFORM§12
  watchSignIns(): void {
    app.on('login', (event, contents, details, authInfo, callback) => {
      if (contents.session !== session.fromPartition(BROWSER_PARTITION)) return
      const prompt = authPromptFor(details, authInfo, this.dialogUpOn(contents))
      if (!prompt) return
      event.preventDefault()
      const id = crypto.randomUUID()
      const stopWatching = this.dropWhenGone(contents, this.pendingAuth, id)
      this.pendingAuth.set(id, {
        page: contents.id,
        respond: (username, password) => {
          stopWatching()
          callback(username, password)
        }
      })
      const payload: BrowserAuthChallenge = {
        id,
        kind: 'auth',
        ...prompt,
        guestId: contents.id,
        overlay: this.d.isOverlay(contents)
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
    const stopWatching = this.dropWhenGone(e.sender, this.pendingJsDialogs, id)
    this.pendingJsDialogs.set(id, {
      page: e.sender.id,
      respond: (answer) => {
        stopWatching()
        e.returnValue = answer
      }
    })
    const payload: BrowserJsDialog = {
      id,
      ...dialog,
      guestId: e.sender.id,
      overlay: this.d.isOverlay(e.sender)
    }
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
