import { isAFinishedTurn, type AttentionEvent } from '@shared/types'

export const LOOKED_AGAIN_AFTER_MS = 5_000
export const CARD_WAITED_AT_MOST_MS = 60_000
const ASKED_WORDS_QUOTED = 300

export function quoteOf(text: string, chars: number): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > chars ? `${line.slice(0, chars)}…` : line
}

export const stoppedWithNoRoom = (name: string): string => `⚠ **${name}** stopped unexpectedly.`

export const waitsAtTheMac = (name: string, asked: string | undefined): string =>
  `⏳ **${name}** waits for you at the Mac${asked ? `: ${quoteOf(asked, ASKED_WORDS_QUOTED)}` : '.'}`

export interface AwayRoomsDeps {
  away(): boolean
  lastHandsAt(): number
  reachable(): boolean
  marks(): AttentionEvent[]
  butlerSide(tabId: string): boolean
  inRoom(tabId: string): boolean
  asksInItsOwnDialog(tabId: string): boolean
  askCardOnDiscord(tabId: string): 'posted' | 'posting' | undefined
  openRoom(tabId: string): Promise<unknown>
  sayInLobby(text: string): void
  nameOf(mark: AttentionEvent): string
  now(): number
  lookedAgainAfterMs: number
}

const markId = (m: AttentionEvent): string => `${m.tabId}:${m.at}`

export class AwayRooms {
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly startedAt: number
  private told = new Set<string>()
  private waitingSince = new Map<string, number>()
  private exitedWithARoom = new Set<string>()

  constructor(private readonly d: AwayRoomsDeps) {
    this.startedAt = d.now()
  }

  tabExited(tabId: string): void {
    if (this.d.inRoom(tabId)) this.exitedWithARoom.add(tabId)
  }

  private needTheOwner(): AttentionEvent[] {
    if (!this.d.away() || !this.d.reachable()) return []
    const since = Math.max(this.d.lastHandsAt(), this.startedAt)
    const marks = this.d.marks()
    const pending = new Set(marks.map(markId))
    for (const id of this.told) if (!pending.has(id)) this.told.delete(id)
    for (const id of this.waitingSince.keys()) if (!pending.has(id)) this.waitingSince.delete(id)
    return marks.filter(
      (m) =>
        m.at > since &&
        !this.told.has(markId(m)) &&
        !isAFinishedTurn(m) &&
        !this.d.butlerSide(m.tabId) &&
        !this.d.inRoom(m.tabId)
    )
  }

  private cardStillOnItsWay(m: AttentionEvent): boolean {
    const id = markId(m)
    const since = this.waitingSince.get(id) ?? this.d.now()
    this.waitingSince.set(id, since)
    return this.d.now() - since < CARD_WAITED_AT_MOST_MS
  }

  marked(): void {
    if (this.timer || !this.needTheOwner().length) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.look()
    }, this.d.lookedAgainAfterMs)
  }

  private look(): void {
    let waits = false
    for (const m of this.needTheOwner()) {
      const id = markId(m)
      const card = m.kind === 'approval' ? this.d.askCardOnDiscord(m.tabId) : undefined
      if (card === 'posting' && this.cardStillOnItsWay(m)) {
        waits = true
        continue
      }
      this.told.add(id)
      if (card === 'posted') continue
      if (m.kind === 'exited') {
        if (!this.exitedWithARoom.delete(m.tabId))
          this.d.sayInLobby(stoppedWithNoRoom(this.d.nameOf(m)))
      } else if (m.kind === 'approval' && !this.d.asksInItsOwnDialog(m.tabId))
        this.d.sayInLobby(waitsAtTheMac(this.d.nameOf(m), m.asked))
      else void this.d.openRoom(m.tabId).catch(() => void this.told.delete(id))
    }
    if (waits) this.marked()
  }
}
