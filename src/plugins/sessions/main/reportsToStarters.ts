interface Reports {
  starter: string
  sent: number
  taken: number
  sentTo?: string
}

export class ReportsToStarters {
  private byHelperTab = new Map<string, Reports>()

  sent(helperTab: string, starter: string, starterTab: string): void {
    const r = this.of(helperTab, starter)
    r.sent++
    r.sentTo = starterTab
  }

  sentTo(helperTab: string): string | undefined {
    return this.byHelperTab.get(helperTab)?.sentTo
  }

  taken(helperTab: string, starter: string, helperIsMidTurn: boolean): void {
    const r = this.byHelperTab.get(helperTab)
    const awaited = r?.starter === starter && r.taken < r.sent
    if (awaited || helperIsMidTurn) this.of(helperTab, starter).taken++
  }

  starterTookThemAll(helperTab: string, starter: string): boolean {
    const r = this.byHelperTab.get(helperTab)
    return r?.starter === starter && r.taken >= r.sent
  }

  moved(oldTab: string, newTab: string): void {
    const r = this.byHelperTab.get(oldTab)
    if (!r) return
    this.byHelperTab.delete(oldTab)
    this.byHelperTab.set(newTab, r)
  }

  forget(helperTab: string): void {
    this.byHelperTab.delete(helperTab)
  }

  private of(helperTab: string, starter: string): Reports {
    const r = this.byHelperTab.get(helperTab)
    const kept = r?.starter === starter ? r : { starter, sent: 0, taken: 0 }
    this.byHelperTab.set(helperTab, kept)
    return kept
  }
}
