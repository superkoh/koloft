import type { BackgroundItem } from '@shared/types'
import { envMs, type SessionRuntime, type Turn } from '@core/agent/sessionRuntime'

export const ONLY_WAITS_AFTER_MS = envMs('KOLOFT_ONLY_WAITS_MS', 30 * 60_000)
export const A_KEPT_COMMAND_WORKS_FOR_MS_AFTER_IT_PRINTS = 2 * 60_000
export const LONG_OPEN_COMMANDS_LOOKED_AT_EVERY_MS = 5_000

interface Clock {
  seenAt: number
  printedAt?: number
}

interface Tab {
  given: BackgroundItem[]
  clocks: Map<string, Clock>
  endedAt?: number
}

export const wholeMinutes = (ms: number): number => Math.floor(ms / 60_000) * 60_000

const timed = (item: BackgroundItem): boolean => item.kind === 'command' && item.state !== 'waiting'

export class LongOpenCommands {
  private tabs = new Map<string, Tab>()
  private timer?: ReturnType<typeof setInterval>

  constructor(
    private runtime: Pick<SessionRuntime, 'wasToldToCheck'>,
    private publish: (tabId: string, items: BackgroundItem[]) => void,
    private now: () => number = Date.now
  ) {}

  given(tabId: string, items: BackgroundItem[]): void {
    const tab = this.tab(tabId)
    tab.given = items
    const live = new Set(items.filter(timed).map((item) => item.id))
    for (const id of tab.clocks.keys()) if (!live.has(id)) tab.clocks.delete(id)
    for (const id of live) if (!tab.clocks.has(id)) tab.clocks.set(id, { seenAt: this.now() })
    this.show(tabId, tab)
  }

  turn(tabId: string, turn: Turn): void {
    const tab = this.tab(tabId)
    if ((tab.endedAt !== undefined) === (turn === 'ended')) return
    tab.endedAt = turn === 'ended' ? this.now() : undefined
    this.show(tabId, tab)
  }

  printed(tabId: string, ids: readonly string[]): void {
    const tab = this.tabs.get(tabId)
    if (!tab) return
    for (const id of ids) {
      const clock = tab.clocks.get(id)
      if (clock) clock.printedAt = this.now()
    }
    this.show(tabId, tab)
  }

  forget(tabId: string): void {
    this.tabs.delete(tabId)
  }

  look(): void {
    let counting = false
    for (const [tabId, tab] of this.tabs)
      if (this.counts(tab)) {
        counting = true
        this.show(tabId, tab)
      }
    if (!counting) this.stopLooking()
  }

  private counts(tab: Tab): boolean {
    return tab.endedAt !== undefined && tab.clocks.size > 0
  }

  private tab(tabId: string): Tab {
    let tab = this.tabs.get(tabId)
    if (!tab) {
      tab = { given: [], clocks: new Map() }
      this.tabs.set(tabId, tab)
    }
    return tab
  }

  private show(tabId: string, tab: Tab): void {
    const now = this.now()
    this.publish(
      tabId,
      tab.given.map((item) => {
        const clock = tab.clocks.get(item.id)
        if (!clock) return item
        const printedLately =
          clock.printedAt !== undefined &&
          now - clock.printedAt < A_KEPT_COMMAND_WORKS_FOR_MS_AFTER_IT_PRINTS
        if (this.runtime.wasToldToCheck(tabId, item.id))
          return printedLately
            ? { ...item, state: 'working' }
            : {
                id: item.id,
                kind: 'waiter',
                label: item.label,
                state: 'waiting',
                ageMs: wholeMinutes(now - clock.seenAt),
                ...(item.stoppable && { stoppable: true })
              }
        if (tab.endedAt === undefined) return item
        const openFrom = Math.max(clock.seenAt, tab.endedAt)
        const quietFrom = Math.max(openFrom, clock.printedAt ?? 0)
        return now - quietFrom < ONLY_WAITS_AFTER_MS
          ? item
          : { ...item, ageMs: wholeMinutes(now - openFrom) }
      })
    )
    if (this.counts(tab)) this.keepLooking()
  }

  private keepLooking(): void {
    if (this.timer) return
    this.timer = setInterval(() => this.look(), LONG_OPEN_COMMANDS_LOOKED_AT_EVERY_MS)
    this.timer.unref()
  }

  private stopLooking(): void {
    clearInterval(this.timer)
    this.timer = undefined
  }
}
