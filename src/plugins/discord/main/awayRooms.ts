import { isAFinishedTurn, type AttentionEvent } from '@shared/types'

export const LOOKED_AGAIN_AFTER_MS = 5_000
export const CARD_WAITED_AT_MOST_MS = 60_000
export const ROOM_TRIED_AT_MOST = 3
const ASKED_WORDS_QUOTED = 300

export function quoteOf(text: string, chars: number): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > chars ? `${line.slice(0, chars)}…` : line
}

export const stoppedWithNoRoom = (names: string[]): string =>
  names.length === 1
    ? `⚠ **${names[0]}** stopped unexpectedly.`
    : `⚠ ${names.length} sessions stopped unexpectedly: ${names.map((n) => `**${n}**`).join(', ')}.`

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

export class AwayRooms {
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly startedAt: number
  private told = new Set<string>()
  private firstSeenAt = new Map<string, number>()
  private roomTries = new Map<string, number>()
  private exitedWithARoom = new Set<string>()

  constructor(private readonly d: AwayRoomsDeps) {
    this.startedAt = d.now()
  }

  tabExited(tabId: string): void {
    if (this.d.inRoom(tabId)) this.exitedWithARoom.add(tabId)
  }

  private idOf(m: AttentionEvent): string {
    const what =
      m.kind === 'approval' && this.d.asksInItsOwnDialog(m.tabId) ? 'its-own-dialog' : m.kind
    return `${m.tabId}:${m.at}:${what}`
  }

  private needTheOwner(): AttentionEvent[] {
    if (!this.d.away() || !this.d.reachable()) return []
    const since = Math.max(this.d.lastHandsAt(), this.startedAt)
    const marks = this.d.marks()
    const pending = new Set(marks.map((m) => this.idOf(m)))
    for (const known of [this.told, this.firstSeenAt, this.roomTries])
      for (const id of [...known.keys()]) if (!pending.has(id)) known.delete(id)
    const fresh = marks.filter(
      (m) =>
        m.at > since &&
        !this.told.has(this.idOf(m)) &&
        !isAFinishedTurn(m) &&
        !this.d.butlerSide(m.tabId) &&
        !this.d.inRoom(m.tabId)
    )
    for (const m of fresh)
      if (!this.firstSeenAt.has(this.idOf(m))) this.firstSeenAt.set(this.idOf(m), this.d.now())
    return fresh
  }

  marked(): void {
    if (this.timer || !this.needTheOwner().length) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.look()
    }, this.d.lookedAgainAfterMs)
  }

  private seenFor(m: AttentionEvent): number {
    const now = this.d.now()
    return now - (this.firstSeenAt.get(this.idOf(m)) ?? now)
  }

  private look(): void {
    let waits = false
    const stopped: string[] = []
    const marks = this.needTheOwner()
    const isNew = (m: AttentionEvent): boolean => this.seenFor(m) < this.d.lookedAgainAfterMs
    const moreEndedJustNow = marks.some((m) => m.kind === 'exited' && isNew(m))
    for (const m of marks) {
      const id = this.idOf(m)
      const card = m.kind === 'approval' ? this.d.askCardOnDiscord(m.tabId) : undefined
      const cardOnItsWay = card === 'posting' && this.seenFor(m) < CARD_WAITED_AT_MOST_MS
      if (isNew(m) || cardOnItsWay || (m.kind === 'exited' && moreEndedJustNow)) {
        waits = true
        continue
      }
      this.told.add(id)
      if (card === 'posted') continue
      if (m.kind === 'exited') {
        if (!this.exitedWithARoom.delete(m.tabId)) stopped.push(this.d.nameOf(m))
      } else if (m.kind === 'approval' && !this.d.asksInItsOwnDialog(m.tabId))
        this.d.sayInLobby(waitsAtTheMac(this.d.nameOf(m), m.asked))
      else this.openItsRoom(m, id)
    }
    if (stopped.length) this.d.sayInLobby(stoppedWithNoRoom(stopped))
    if (waits) this.marked()
  }

  private openItsRoom(m: AttentionEvent, id: string): void {
    const tries = (this.roomTries.get(id) ?? 0) + 1
    this.roomTries.set(id, tries)
    void this.d.openRoom(m.tabId).catch(() => {
      if (tries < ROOM_TRIED_AT_MOST) this.told.delete(id)
      else this.d.sayInLobby(waitsAtTheMac(this.d.nameOf(m), m.asked))
    })
  }
}
