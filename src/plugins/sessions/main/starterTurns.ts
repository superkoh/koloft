export class StarterTurns {
  private forItsStarter = new Set<string>()
  private reported = new Set<string>()
  private starterSaysNext = new Set<string>()

  starterSpoke(tab: string, duringATurn: boolean): void {
    if (duringATurn) this.forItsStarter.add(tab)
    else this.starterSaysNext.add(tab)
  }

  starterDidNotSpeak(tab: string): void {
    this.starterSaysNext.delete(tab)
  }

  reportedToItsStarter(tab: string): void {
    this.forItsStarter.add(tab)
    this.reported.add(tab)
  }

  prompted(tab: string, duringATurn: boolean, aMessageJoinsTheTurn: boolean): void {
    if (duringATurn) {
      if (aMessageJoinsTheTurn && this.starterSaysNext.delete(tab)) this.forItsStarter.add(tab)
      return
    }
    this.reported.delete(tab)
    if (this.starterSaysNext.delete(tab)) this.forItsStarter.add(tab)
    else this.forItsStarter.delete(tab)
  }

  turnEnded(tab: string): { forItsStarter: boolean; reported: boolean } {
    return { forItsStarter: this.forItsStarter.has(tab), reported: this.reported.delete(tab) }
  }

  isForItsStarter(tab: string): boolean {
    return this.forItsStarter.has(tab)
  }

  private everyNote(): Set<string>[] {
    return [this.forItsStarter, this.reported, this.starterSaysNext]
  }

  moved(oldTab: string, newTab: string): void {
    for (const tabs of this.everyNote()) if (tabs.delete(oldTab)) tabs.add(newTab)
  }

  forget(tab: string): void {
    for (const tabs of this.everyNote()) tabs.delete(tab)
  }
}
