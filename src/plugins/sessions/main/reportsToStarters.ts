interface StarterTab {
  sessionId: string
  tabId: string
}

interface Reports {
  starter: StarterTab
  sent: number
  taken: number
}

export class ReportsToStarters {
  private byHelperTab = new Map<string, Reports>()

  sent(helperTab: string, starter: StarterTab): void {
    const r = this.byHelperTab.get(helperTab)
    const kept = r?.starter.sessionId === starter.sessionId ? r : { starter, sent: 0, taken: 0 }
    kept.starter = starter
    kept.sent++
    this.byHelperTab.set(helperTab, kept)
  }

  taken(helperTab: string, starterSessionId: string): void {
    const r = this.byHelperTab.get(helperTab)
    if (r?.starter.sessionId === starterSessionId && r.taken < r.sent) r.taken++
  }

  tabOfAStarterThatTookThemAll(helperTab: string, starterSessionId: string): string | undefined {
    const r = this.byHelperTab.get(helperTab)
    return r?.starter.sessionId === starterSessionId && r.taken === r.sent
      ? r.starter.tabId
      : undefined
  }

  moved(oldTab: string, newTab: string): void {
    const at = (tab: string): string => (tab === oldTab ? newTab : tab)
    for (const [helperTab, r] of [...this.byHelperTab]) {
      this.byHelperTab.delete(helperTab)
      this.byHelperTab.set(at(helperTab), {
        ...r,
        starter: { ...r.starter, tabId: at(r.starter.tabId) }
      })
    }
  }

  forget(helperTab: string): void {
    this.byHelperTab.delete(helperTab)
  }
}
