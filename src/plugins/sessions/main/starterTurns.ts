export class StarterTurns {
  private forItsStarter = new Set<string>()
  private reported = new Map<string, object>()

  starterSpoke(tab: string): void {
    this.forItsStarter.add(tab)
  }

  reportedToItsStarter(tab: string): { mark: object; wasForItsStarter: boolean } {
    const wasForItsStarter = this.forItsStarter.has(tab)
    const mark = {}
    this.forItsStarter.add(tab)
    this.reported.set(tab, mark)
    return { mark, wasForItsStarter }
  }

  unreport({ mark, wasForItsStarter }: { mark: object; wasForItsStarter: boolean }): void {
    for (const [tab, current] of this.reported) {
      if (current !== mark) continue
      this.reported.delete(tab)
      if (!wasForItsStarter) this.forItsStarter.delete(tab)
    }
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
    if (this.forItsStarter.delete(oldTab)) this.forItsStarter.add(newTab)
    const mark = this.reported.get(oldTab)
    if (mark !== undefined) {
      this.reported.delete(oldTab)
      this.reported.set(newTab, mark)
    }
  }

  forget(tab: string): void {
    this.forItsStarter.delete(tab)
    this.reported.delete(tab)
  }
}
