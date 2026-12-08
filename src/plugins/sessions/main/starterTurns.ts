export class StarterTurns {
  private forItsStarter = new Set<string>()
  private reported = new Set<string>()
  private starterOpensTheNextTurn = new Set<string>()

  starterSpoke(tab: string, duringATurn: boolean): void {
    this.forItsStarter.add(tab)
    if (!duringATurn) this.starterOpensTheNextTurn.add(tab)
  }

  reportedToItsStarter(tab: string): void {
    this.forItsStarter.add(tab)
    this.reported.add(tab)
  }

  prompted(tab: string): void {
    this.reported.delete(tab)
    if (!this.starterOpensTheNextTurn.delete(tab)) this.forItsStarter.delete(tab)
  }

  turnEnded(tab: string): { forItsStarter: boolean; reported: boolean } {
    return { forItsStarter: this.forItsStarter.has(tab), reported: this.reported.delete(tab) }
  }

  isForItsStarter(tab: string): boolean {
    return this.forItsStarter.has(tab)
  }

  private everyNote(): Set<string>[] {
    return [this.forItsStarter, this.reported, this.starterOpensTheNextTurn]
  }

  moved(oldTab: string, newTab: string): void {
    for (const tabs of this.everyNote()) if (tabs.delete(oldTab)) tabs.add(newTab)
  }

  forget(tab: string): void {
    for (const tabs of this.everyNote()) tabs.delete(tab)
  }
}
