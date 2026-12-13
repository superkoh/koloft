import { isAFinishedTurn, type AttentionEvent } from '@shared/types'

export const CARD_CHECKED_AGAIN_MS = 5_000
export const CARD_WAITED_AT_MOST_MS = 60_000

export const stoppedWithNoRoom = (name: string): string => `⚠ **${name}** stopped unexpectedly.`

export interface AwayRoomsDeps {
  away(): boolean
  lastHandsAt(): number
  reachable(): boolean
  marks(): AttentionEvent[]
  butlerSide(tabId: string): boolean
  inRoom(tabId: string): boolean
  askCardOnDiscord(tabId: string): 'posted' | 'posting' | undefined
  openRoom(tabId: string): Promise<unknown>
  sayInLobby(text: string): void
  nameOf(mark: AttentionEvent): string
  now(): number
}

const markId = (m: AttentionEvent): string => `${m.tabId}:${m.at}`

export class AwayRooms {
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly startedAt: number
  private told = new Set<string>()
  private waitingSince = new Map<string, number>()

  constructor(private readonly d: AwayRoomsDeps) {
    this.startedAt = d.now()
  }

  forget(tabId: string): void {
    for (const id of this.told) if (id.startsWith(`${tabId}:`)) this.told.delete(id)
    for (const id of this.waitingSince.keys())
      if (id.startsWith(`${tabId}:`)) this.waitingSince.delete(id)
  }

  private cardStillOnItsWay(m: AttentionEvent): boolean {
    if (m.kind !== 'approval' || this.d.askCardOnDiscord(m.tabId) !== 'posting') return false
    const id = markId(m)
    const since = this.waitingSince.get(id) ?? this.d.now()
    this.waitingSince.set(id, since)
    return this.d.now() - since < CARD_WAITED_AT_MOST_MS
  }

  marked(): void {
    if (!this.d.away() || !this.d.reachable()) return
    const since = Math.max(this.d.lastHandsAt(), this.startedAt)
    const needTheOwner = this.d
      .marks()
      .filter(
        (m) =>
          m.at > since &&
          !this.told.has(markId(m)) &&
          !isAFinishedTurn(m) &&
          !this.d.butlerSide(m.tabId) &&
          !this.d.inRoom(m.tabId) &&
          !(m.kind === 'approval' && this.d.askCardOnDiscord(m.tabId) === 'posted')
      )
    let waits = false
    for (const m of needTheOwner) {
      if (this.cardStillOnItsWay(m)) {
        waits = true
        continue
      }
      this.told.add(markId(m))
      this.waitingSince.delete(markId(m))
      if (m.kind === 'exited') this.d.sayInLobby(stoppedWithNoRoom(this.d.nameOf(m)))
      else void this.d.openRoom(m.tabId).catch(() => undefined)
    }
    if (!waits || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.marked()
    }, CARD_CHECKED_AGAIN_MS)
  }
}
