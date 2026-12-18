import { PrivateRecordFile } from '@core/privateFile'

export class StarterTurns {
  private forItsStarter = new Set<string>()
  private reported = new Map<string, Set<object>>()
  private keptUnder = new Map<string, string>()
  private readonly kept: PrivateRecordFile<true>

  constructor(
    file: () => string,
    private readonly sessionOf: (tab: string) => string | undefined
  ) {
    this.kept = new PrivateRecordFile(file)
  }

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
    const forItsStarter = this.forItsStarterNow(tab)
    if (forItsStarter) this.keep(tab)
    return { forItsStarter, reported }
  }

  isForItsStarter(tab: string): boolean {
    return this.forItsStarterNow(tab) || (this.reported.get(tab)?.size ?? 0) > 0
  }

  moved(oldTab: string, newTab: string): void {
    if (this.forItsStarter.delete(oldTab)) this.forItsStarter.add(newTab)
    const marks = this.reported.get(oldTab)
    if (marks) {
      this.reported.delete(oldTab)
      this.reported.set(newTab, marks)
    }
    const session = this.keptUnder.get(oldTab)
    if (session === undefined) return
    this.keptUnder.delete(oldTab)
    this.keptUnder.set(newTab, session)
  }

  forget(tab: string): void {
    this.forItsStarter.delete(tab)
    this.reported.delete(tab)
    const session = this.keptUnder.get(tab) ?? this.sessionOf(tab)
    this.keptUnder.delete(tab)
    if (session) this.kept.forget(session)
  }

  private forItsStarterNow(tab: string): boolean {
    if (this.forItsStarter.has(tab)) return true
    const session = this.sessionOf(tab)
    if (!session || !Object.hasOwn(this.kept.get(), session)) return false
    this.forItsStarter.add(tab)
    this.keptUnder.set(tab, session)
    return true
  }

  private keep(tab: string): void {
    const session = this.sessionOf(tab)
    if (!session) return
    const record = this.kept.get()
    const before = this.keptUnder.get(tab)
    if (before === session && Object.hasOwn(record, session)) return
    if (before !== undefined && before !== session) delete record[before]
    record[session] = true
    this.keptUnder.set(tab, session)
    this.kept.save()
  }
}
