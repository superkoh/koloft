import type { OpensSignInsWithoutATab, SignInWithoutATab } from './agentServices'

export class SignInsWithoutATab implements OpensSignInsWithoutATab {
  private terminals = new Set<string>()
  private signingIn = new Map<string, SignInWithoutATab>()
  private shown = new Set<string>()

  opened(tabId: string, signIn: SignInWithoutATab): void {
    this.terminals.add(tabId)
    this.signingIn.set(tabId, signIn)
  }

  done(tabId: string): void {
    this.signingIn.delete(tabId)
  }

  said(tabId: string, data: string): void {
    this.signingIn.get(tabId)?.said(data)
  }

  isOne(tabId: string): boolean {
    return this.terminals.has(tabId)
  }

  rememberShown(isShown: (tabId: string) => boolean): void {
    this.shown = new Set([...this.terminals].filter(isShown))
  }

  staysHiddenOnReload(tabId: string): boolean {
    return this.signingIn.has(tabId) || (this.terminals.has(tabId) && !this.shown.has(tabId))
  }

  terminalEnded(tabId: string): boolean {
    this.shown.delete(tabId)
    return this.terminals.delete(tabId)
  }

  endedBeforeItWasDone(tabId: string): void {
    this.signingIn.get(tabId)?.endedBeforeItWasDone()
  }
}
