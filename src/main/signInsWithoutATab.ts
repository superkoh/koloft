export interface SignInWithoutATab {
  said(data: string): void
  endedBeforeItWasDone(): void
}

export interface OpensSignInsWithoutATab {
  opened(tabId: string, signIn: SignInWithoutATab): void
  done(tabId: string): void
}

export class SignInsWithoutATab implements OpensSignInsWithoutATab {
  private terminals = new Set<string>()
  private signingIn = new Map<string, SignInWithoutATab>()

  opened(tabId: string, signIn: SignInWithoutATab): void {
    this.terminals.add(tabId)
    this.signingIn.set(tabId, signIn)
  }

  done(tabId: string): void {
    this.signingIn.delete(tabId)
  }

  said(tabId: string, data: string): void {
    if (this.signingIn.size) this.signingIn.get(tabId)?.said(data)
  }

  isOne(tabId: string): boolean {
    return this.terminals.has(tabId)
  }

  isSigningIn(tabId: string): boolean {
    return this.signingIn.has(tabId)
  }

  terminalEnded(tabId: string): boolean {
    return this.terminals.delete(tabId)
  }

  endedBeforeItWasDone(tabId: string): void {
    this.signingIn.get(tabId)?.endedBeforeItWasDone()
  }
}
