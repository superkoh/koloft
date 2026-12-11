import type { BackgroundItem } from '@shared/types'
import { envMs, type SessionRuntime, type Turn } from '@core/agent/sessionRuntime'

export const OPEN_PAST_ITS_TURN_MS = envMs('KOLOFT_ONLY_WAITS_MS', 30 * 60_000)
export const A_KEPT_COMMAND_WORKS_FOR_MS_AFTER_IT_PRINTS = 2 * 60_000
export const LONG_OPEN_COMMANDS_LOOKED_AT_EVERY_MS = 5_000

interface Clock {
  seenAt: number
  openFrom?: number
  quietFrom?: number
  printedAt?: number
}

interface Tab {
  given: BackgroundItem[]
  clocks: Map<string, Clock>
  turnEnded: boolean
}

const wholeMinutes = (ms: number): number => Math.floor(ms / 60_000) * 60_000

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
    const now = this.now()
    const live = new Set(items.filter(timed).map((item) => item.id))
    for (const id of tab.clocks.keys()) if (!live.has(id)) tab.clocks.delete(id)
    for (const id of live)
      if (!tab.clocks.has(id))
        tab.clocks.set(id, {
          seenAt: now,
          openFrom: tab.turnEnded ? now : undefined,
          quietFrom: tab.turnEnded ? now : undefined
        })
    this.show(tabId, tab)
  }

  turn(tabId: string, turn: Turn): void {
    const tab = this.tab(tabId)
    if (tab.turnEnded === (turn === 'ended')) return
    tab.turnEnded = turn === 'ended'
    const now = this.now()
    for (const clock of tab.clocks.values())
      clock.openFrom = clock.quietFrom = tab.turnEnded ? now : undefined
    this.show(tabId, tab)
  }

  printed(tabId: string, ids: readonly string[]): void {
    const tab = this.tabs.get(tabId)
    if (!tab) return
    const now = this.now()
    for (const id of ids) {
      const clock = tab.clocks.get(id)
      if (!clock) continue
      clock.printedAt = now
      if (tab.turnEnded) clock.quietFrom = now
    }
    this.show(tabId, tab)
  }

  forget(tabId: string): void {
    this.tabs.delete(tabId)
  }

  look(): void {
    for (const [tabId, tab] of this.tabs) if (tab.clocks.size) this.show(tabId, tab)
    if (![...this.tabs.values()].some((tab) => tab.clocks.size)) this.stopLooking()
  }

  private tab(tabId: string): Tab {
    let tab = this.tabs.get(tabId)
    if (!tab) {
      tab = { given: [], clocks: new Map(), turnEnded: false }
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
        const kept = this.runtime.wasToldToCheck(tabId, item.id)
        const printedLately =
          clock.printedAt !== undefined &&
          now - clock.printedAt < A_KEPT_COMMAND_WORKS_FOR_MS_AFTER_IT_PRINTS
        if (kept && !printedLately)
          return {
            id: item.id,
            kind: 'waiter',
            label: item.label,
            state: 'waiting',
            ageMs: wholeMinutes(now - clock.seenAt)
          }
        if (kept) return { ...item, state: 'working' }
        if (clock.quietFrom === undefined || clock.openFrom === undefined) return item
        return now - clock.quietFrom < OPEN_PAST_ITS_TURN_MS
          ? item
          : { ...item, ageMs: wholeMinutes(now - clock.openFrom) }
      })
    )
    if (tab.clocks.size) this.keepLooking()
  }

  private keepLooking(): void {
    this.timer ??= setInterval(() => this.look(), LONG_OPEN_COMMANDS_LOOKED_AT_EVERY_MS)
    this.timer.unref?.()
  }

  private stopLooking(): void {
    clearInterval(this.timer)
    this.timer = undefined
  }
}
