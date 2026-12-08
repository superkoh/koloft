export class StarterTurns {
  private forItsStarter = new Set<string>()
  private reported = new Set<string>()

  starterSpoke(tab: string): void {
    this.forItsStarter.add(tab)
  }

  reportedToItsStarter(tab: string): void {
    this.forItsStarter.add(tab)
    this.reported.add(tab)
  }

  ownerTookOver(tab: string): void {
    this.forget(tab)
  }

  turnEnded(tab: string): { forItsStarter: boolean; reported: boolean } {
    return { forItsStarter: this.forItsStarter.has(tab), reported: this.reported.delete(tab) }
  }

  isForItsStarter(tab: string): boolean {
    return this.forItsStarter.has(tab)
  }

  moved(oldTab: string, newTab: string): void {
    for (const tabs of [this.forItsStarter, this.reported])
      if (tabs.delete(oldTab)) tabs.add(newTab)
  }

  forget(tab: string): void {
    this.forItsStarter.delete(tab)
    this.reported.delete(tab)
  }
}
