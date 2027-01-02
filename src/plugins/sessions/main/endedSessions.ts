export class EndedSessions {
  private readonly tabOfSession = new Map<string, string>()

  endedUnexpectedly(sessionId: string, tabId: string): void {
    this.tabOfSession.set(sessionId, tabId)
  }

  tabOf(sessionId: string): string | undefined {
    return this.tabOfSession.get(sessionId)
  }

  sessionIds(): string[] {
    return [...this.tabOfSession.keys()]
  }

  moved(oldTabId: string, newTabId: string): void {
    for (const [sessionId, itsTab] of this.tabOfSession)
      if (itsTab === oldTabId) this.tabOfSession.set(sessionId, newTabId)
  }

  runsAgain(sessionId: string): void {
    this.tabOfSession.delete(sessionId)
  }

  tabClosed(tabId: string): void {
    for (const [sessionId, itsTab] of this.tabOfSession)
      if (itsTab === tabId) this.tabOfSession.delete(sessionId)
  }
}
