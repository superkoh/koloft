interface Held {
  sessionId: string
  since: number
}

export class SessionsHeldByTabs {
  private readonly tabs = new Map<string, { ids: string[]; held: Held[] }>()

  constructor(private readonly tabIdsOf: (tabId: string) => string[]) {}

  bound(tabId: string, sessionId: string): void {
    const held = this.tabs.get(tabId)?.held ?? []
    if (held.at(-1)?.sessionId !== sessionId) held.push({ sessionId, since: Date.now() })
    this.tabs.set(tabId, { ids: this.tabIdsOf(tabId), held })
  }

  carriedOn(from: string, to: string): void {
    for (const { held } of this.tabs.values())
      for (const one of held) if (one.sessionId === from) one.sessionId = to
  }

  heldAt(tabId: string, when: number): string | undefined {
    const held = [...this.tabs]
      .filter(([now, { ids }]) => [...ids, ...this.tabIdsOf(now)].includes(tabId))
      .flatMap(([, tab]) => tab.held)
    return (held.findLast(({ since }) => since <= when) ?? held[0])?.sessionId
  }
}
