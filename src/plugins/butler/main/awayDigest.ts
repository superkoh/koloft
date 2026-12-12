import { isAFinishedTurn, type AttentionEvent, type AttentionKind } from '@shared/types'
import { composePrompt } from '@core/prompt'
import { FROM_KOLOFT } from '@plugins/sessions/api'

export const DIGEST_GATHERS_MS = 30_000
export const CARD_WAITED_AT_MOST_MS = 60_000
export const BUTLER_CHECKED_AGAIN_MS = 5_000
export const ITEMS_PER_DIGEST = 10
const REPLY_CHARS_QUOTED = 300
const PEER_MESSAGE_END = '</cross-session-message>'

export interface DigestItem {
  kind: AttentionKind
  title?: string
  sessionId?: string
  workspace?: string
  asks?: string
  error?: string
  reply?: string
}

export interface AwayDigestDeps {
  away(): boolean
  lastHandsAt(): number
  reachable(): boolean
  marks(): AttentionEvent[]
  butlerSide(tabId: string): boolean
  inRoom(tabId: string): boolean
  askCardOnDiscord(tabId: string): 'posted' | 'posting' | undefined
  touchedBeforeLeaving(): string[]
  aboutToAsk(tabId: string): boolean
  sessionOf(mark: AttentionEvent): Omit<DigestItem, 'kind' | 'asks' | 'error' | 'reply'>
  butlerBusy(): boolean
  tell(text: string): Promise<boolean>
  now(): number
  gatherMs: number
}

const HAPPENED: Record<AttentionKind, string> = {
  'turn-done': 'finished its turn and waits',
  'turn-failed': 'stopped on an error',
  approval: 'waits for an answer or an approval',
  exited: 'stopped unexpectedly'
}

export function quoteOf(text: string, chars: number): string {
  const line = text.replaceAll(PEER_MESSAGE_END, '').replace(/\s+/g, ' ').trim()
  return line.length > chars ? `${line.slice(0, chars)}…` : line
}

function digestLine(item: DigestItem, n: number): string {
  const where = [
    item.sessionId && `session ${item.sessionId}`,
    item.workspace && `workspace ${item.workspace}`
  ].filter(Boolean)
  const who = `${n}. "${item.title ?? 'A session'}"${where.length ? ` (${where.join(', ')})` : ''}`
  const reply = item.reply && quoteOf(item.reply, REPLY_CHARS_QUOTED)
  if (item.kind === 'exited') return `${who} ${HAPPENED.exited}.`
  if (item.kind === 'turn-failed') {
    const error = item.error && quoteOf(item.error, REPLY_CHARS_QUOTED)
    return `${who} ${HAPPENED['turn-failed']}${error ? `: "${error}"` : ''}.`
  }
  if (item.kind === 'turn-done')
    return `${who} ${HAPPENED['turn-done']}${reply ? `; it said: "${reply}"` : ''}.`
  const asks = item.asks && quoteOf(item.asks, REPLY_CHARS_QUOTED)
  return `${who} ${asks ? `asks the owner: "${asks}"` : HAPPENED.approval}${reply ? `; before that it said: "${reply}"` : ''}.`
}

function touchedLine(titles: string[]): string {
  return titles.length
    ? ` Before leaving, the owner worked at the Mac with ${titles.map((t) => `"${t}"`).join(', ')}.`
    : ''
}

export function digestText(items: DigestItem[], touched: string[] = []): string {
  const shown = items.slice(0, ITEMS_PER_DIGEST)
  const more = items.length - shown.length
  const rest = more > 0 ? ` And ${more} more${composePrompt('away-digest-more')}.` : ''
  return `${FROM_KOLOFT}The owner is away from Koloft, and these sessions changed since they last used it: ${shown.map((item, i) => digestLine(item, i + 1)).join(' ')}${rest}${touchedLine(touched)} What you reply to this goes nowhere. If any of it needs the owner, tell them on Discord with koloft discord send -- "<what to say>"; if none of it does, do nothing.`
}

export class AwayDigest {
  private timer: ReturnType<typeof setTimeout> | undefined
  private handedUpTo: number
  private telling = false
  private waitingSince: number | undefined
  private lastReply = new Map<string, string>()
  private handedOff = new Set<string>()

  constructor(private readonly d: AwayDigestDeps) {
    this.handedUpTo = d.now()
  }

  turnEnded(tabId: string, reply: string, handedOff: boolean): void {
    this.lastReply.set(tabId, reply)
    if (handedOff) this.handedOff.add(tabId)
    else this.handedOff.delete(tabId)
  }

  prompted(tabId: string): void {
    this.lastReply.delete(tabId)
    this.handedOff.delete(tabId)
  }

  forget(tabId: string): void {
    this.prompted(tabId)
  }

  marked(): void {
    if (this.timer || !this.d.away() || !this.d.reachable()) return
    this.later(this.d.gatherMs)
  }

  private itemOf(m: AttentionEvent): DigestItem {
    return {
      ...this.d.sessionOf(m),
      kind: m.kind,
      asks: m.asked,
      error: m.error,
      reply: this.lastReply.get(m.tabId)
    }
  }

  private handedOffOrAboutToAsk(m: AttentionEvent): boolean {
    return isAFinishedTurn(m) && (this.handedOff.has(m.tabId) || this.d.aboutToAsk(m.tabId))
  }

  private later(ms: number): void {
    this.timer = setTimeout(() => this.hand(), ms)
  }

  private hand(): void {
    this.timer = undefined
    const since = Math.max(this.d.lastHandsAt(), this.handedUpTo)
    const fresh = this.d
      .marks()
      .filter(
        (m) =>
          m.at > since &&
          !this.d.butlerSide(m.tabId) &&
          !this.handedOffOrAboutToAsk(m) &&
          !(m.kind !== 'exited' && this.d.inRoom(m.tabId)) &&
          !(m.kind === 'approval' && this.d.askCardOnDiscord(m.tabId) === 'posted')
      )
    if (!fresh.length || !this.d.away() || !this.d.reachable()) {
      this.waitingSince = undefined
      return
    }
    const now = this.d.now()
    this.waitingSince ??= now
    const notSettled = fresh.some(
      (m) => m.kind === 'approval' && this.d.askCardOnDiscord(m.tabId) === 'posting'
    )
    if (
      (notSettled && now - this.waitingSince < CARD_WAITED_AT_MOST_MS) ||
      this.telling ||
      this.d.butlerBusy()
    )
      return this.later(BUTLER_CHECKED_AGAIN_MS)
    this.waitingSince = undefined
    const before = this.handedUpTo
    this.handedUpTo = Math.max(...fresh.map((m) => m.at))
    this.telling = true
    const items = fresh.map((m) => this.itemOf(m))
    void this.d.tell(digestText(items, this.d.touchedBeforeLeaving())).then((told) => {
      this.telling = false
      if (!told) this.handedUpTo = before
    })
  }
}
