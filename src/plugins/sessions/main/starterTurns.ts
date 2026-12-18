export class StarterTurns {
  private forItsStarter = new Set<string>()
  private reported = new Map<string, Set<object>>()

  starterSpoke(tab: string): void {
    this.forItsStarter.add(tab)
  }

  reportedToItsStarter(tab: string): object {
    const mark = {}
    let marks = this.reported.get(tab)
    if (!marks) {
      marks = new Set()
      this.reported.set(tab, marks)
    }
    marks.add(mark)
    return mark
  }

  unreport(mark: object): void {
    for (const [tab, marks] of this.reported) {
      if (!marks.delete(mark)) continue
      if (marks.size === 0) this.reported.delete(tab)
      return
    }
  }

  ownerTookOver(tab: string): void {
    this.forget(tab)
  }

  turnEnded(tab: string): { forItsStarter: boolean; reported: boolean } {
    const reported = (this.reported.get(tab)?.size ?? 0) > 0
    this.reported.delete(tab)
    if (reported) this.forItsStarter.add(tab)
    return { forItsStarter: this.forItsStarter.has(tab), reported }
  }

  isForItsStarter(tab: string): boolean {
    return this.forItsStarter.has(tab) || (this.reported.get(tab)?.size ?? 0) > 0
  }

  moved(oldTab: string, newTab: string): void {
    if (this.forItsStarter.delete(oldTab)) this.forItsStarter.add(newTab)
    const marks = this.reported.get(oldTab)
    if (marks) {
      this.reported.delete(oldTab)
      this.reported.set(newTab, marks)
    }
  }

  forget(tab: string): void {
    this.forItsStarter.delete(tab)
    this.reported.delete(tab)
  }
}
