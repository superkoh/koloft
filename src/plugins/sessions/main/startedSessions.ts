import { PrivateRecordFile } from '@core/privateFile'

type ParentBySession = Record<string, string>

const ROW_MOVED_UP = 'under:'
const REMOVED = 'removed:'
const isRowPlace = (key: string): boolean => key.startsWith(ROW_MOVED_UP) || key.startsWith(REMOVED)

export class StartedSessions {
  private parentOfWaitingTab = new Map<string, string>()
  private sessionOfTab = new Map<string, string>()
  private sessionATabStartsOver = new Map<string, string>()
  private readonly parentOf: PrivateRecordFile<string>

  constructor(file: () => string) {
    this.parentOf = new PrivateRecordFile(file)
  }

  started(childTabId: string, parentSessionId: string): void {
    this.parentOfWaitingTab.set(childTabId, parentSessionId)
  }

  moved(oldTabId: string, newTabId: string): void {
    const startedOver = this.sessionOfTab.get(oldTabId) ?? this.sessionATabStartsOver.get(oldTabId)
    if (startedOver !== undefined && !this.sessionOfTab.has(newTabId))
      this.sessionATabStartsOver.set(newTabId, startedOver)
    this.sessionATabStartsOver.delete(oldTabId)
    const parent = this.parentOfWaitingTab.get(oldTabId)
    if (parent === undefined) return
    this.parentOfWaitingTab.delete(oldTabId)
    this.parentOfWaitingTab.set(newTabId, parent)
  }

  bound(tabId: string, sessionId: string, branched = false): void {
    const parents = this.parents()
    let changed = false
    const startedOver = this.sessionATabStartsOver.get(tabId)
    this.sessionATabStartsOver.delete(tabId)
    const previous = this.sessionOfTab.get(tabId) ?? startedOver
    this.sessionOfTab.set(tabId, sessionId)
    if (previous && previous !== sessionId) {
      for (const [child, parent] of Object.entries(parents)) {
        if (parent !== previous || isRowPlace(child)) continue
        parents[child] = sessionId
        changed = true
      }
      if (parents[previous]) {
        parents[sessionId] = parents[previous]
        if (!branched && previous !== startedOver) delete parents[previous]
        changed = true
      }
      if (previous === startedOver) {
        parents[REMOVED + previous] = sessionId
        const movedUpUnder = parents[ROW_MOVED_UP + previous]
        if (movedUpUnder) parents[ROW_MOVED_UP + sessionId] = movedUpUnder
        changed = true
      }
    }
    if (parents[REMOVED + sessionId]) {
      delete parents[REMOVED + sessionId]
      changed = true
    }
    const parent = this.parentOfWaitingTab.get(tabId)
    if (parent) {
      parents[sessionId] = parent
      this.parentOfWaitingTab.delete(tabId)
      changed = true
    }
    if (changed) this.save()
  }

  lastIn(tabId: string): string | undefined {
    return this.sessionOfTab.get(tabId)
  }

  startedBy(target: { sessionId: string; tabId?: string }, caller: { sessionId: string }): boolean {
    return this.startersOf(target).some((starter) => {
      const seen = new Set<string>()
      for (let at: string | undefined = starter; at && !seen.has(at); at = this.parentOfRow(at)) {
        if (at === caller.sessionId) return true
        seen.add(at)
      }
      return false
    })
  }

  startersOf(target: { sessionId: string; tabId?: string }): string[] {
    return [target.sessionId, target.tabId].flatMap((rowId) => {
      const parent = rowId === undefined ? undefined : this.parentOfRow(rowId)
      return parent === undefined ? [] : [parent]
    })
  }

  parentOfRow(rowId: string): string | undefined {
    const parents = this.parents()
    if (Object.hasOwn(parents, rowId)) return parents[rowId]
    const waiting = this.parentOfWaitingTab.get(rowId)
    if (waiting) return waiting
    const boundSession = this.sessionOfTab.get(rowId) ?? this.sessionATabStartsOver.get(rowId)
    return boundSession && Object.hasOwn(parents, boundSession) ? parents[boundSession] : undefined
  }

  aboveInTheList(rowId: string): string | undefined {
    const sessionId = this.sessionATabStartsOver.get(rowId) ?? rowId
    return this.parentOfRow(rowId) ?? this.parents()[ROW_MOVED_UP + sessionId]
  }

  tabStartingOver(sessionId: string): string | undefined {
    for (const [tabId, startedOver] of this.sessionATabStartsOver)
      if (startedOver === sessionId) return tabId
    return undefined
  }

  tabsStartingOver(): string[] {
    return [...this.sessionATabStartsOver.keys()]
  }

  aboveWhenRemoved(sessionId: string): string | undefined {
    return this.parents()[REMOVED + sessionId]
  }

  carriedOn(from: string, to: string): void {
    const parents = this.parents()
    let changed = false
    for (const [key, above] of Object.entries(parents)) {
      if (above !== from || !isRowPlace(key)) continue
      parents[key] = to
      changed = true
    }
    if (parents[ROW_MOVED_UP + from]) {
      parents[ROW_MOVED_UP + to] = parents[ROW_MOVED_UP + from]
      delete parents[ROW_MOVED_UP + from]
      changed = true
    }
    if (changed) this.save()
  }

  forget(sessionId: string, rowAbove?: string): void {
    const parents = this.parents()
    const grandparent = parents[sessionId]
    let changed = Object.hasOwn(parents, sessionId)
    delete parents[sessionId]
    for (const [child, parent] of Object.entries(parents)) {
      if (parent !== sessionId || isRowPlace(child)) continue
      if (grandparent !== undefined) parents[child] = grandparent
      else {
        delete parents[child]
        if (rowAbove !== undefined) parents[ROW_MOVED_UP + child] = rowAbove
      }
      changed = true
    }
    if (rowAbove !== undefined) {
      delete parents[ROW_MOVED_UP + sessionId]
      parents[REMOVED + sessionId] = rowAbove
      changed = true
    }
    if (changed) this.save()
  }

  private parents(): ParentBySession {
    return this.parentOf.get()
  }

  private save(): void {
    this.parentOf.save()
  }
}
