import {
  WRITE_ALLOW_LABEL,
  WRITE_DECLINE_LABEL,
  WRITE_NOTHING_DONE_NOTE,
  type WriteAsk,
  type WriteAskAnsweredAt,
  type WriteAskEnd,
  type WriteAskListener
} from '@core/connector'
import { CONDUCTOR_ACCENT, TEXT_DISPLAY_LIMIT, type Card, type CardButton } from './cards'
import { privately, type DiscordInteraction } from './link'
import { ONLY_THE_OWNER_ANSWERS, SESSION_CLOSED, UPDATE_MESSAGE_LATER } from './buttons'
import { NO_LONGER_WAITING, type PlacedCard } from './secretCards'
import { butlerAsks, HELD_ASKS_CHECKED_EVERY_MS } from './relay'

export const WRITE_ASK_ID_PREFIX = 'write-ask:'
export const WRITE_BODY_PREVIEW_LIMIT = 1500
const WRITE_ERROR_PREVIEW_LIMIT = 220
const CARD_HEADER_AND_FOOTER_RESERVE = 600
const FENCE_AND_NOTE_OVERHEAD = 120
const ALLOW = 'allow'
const DECLINE = 'decline'
const FENCE = '```'
const FENCE_THAT_CANNOT_CLOSE = '`​`​`'

export const WRITE_SENDING = '⏳ Sending…'
export const WRITE_SENDING_ON_THE_COMPUTER = '⏳ Sending (allowed on the computer)…'
export const WRITE_ALLOWED = '✅ Allowed and sent.'
export const WRITE_ALLOWED_THE_SESSION_RUNS_IT = '✅ Allowed. The session is running it now.'
export const WRITE_DECLINED = '⏹ Declined. Nothing was done.'
export const WRITE_ALLOWED_ON_THE_COMPUTER = '✅ Allowed and sent, on the computer.'
export const WRITE_DECLINED_ON_THE_COMPUTER = '⏹ Declined, on the computer. Nothing was done.'
export const WRITE_STOPPED_WAITING = '⌛ Koloft stopped waiting, so nothing was sent.'
export const WRITE_SESSION_STOPPED_WAITING = '⏹ The session stopped waiting, so nothing was sent.'

function cleanLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

function sliceSafe(text: string, limit: number): string {
  if (text.length <= limit) return text
  if (limit <= 0) return ''
  return isHighSurrogate(text.charCodeAt(limit - 1))
    ? text.slice(0, limit - 1)
    : text.slice(0, limit)
}

const withoutFences = (text: string): string => text.replaceAll(FENCE, FENCE_THAT_CANNOT_CLOSE)

const sanitizeHeaderField = (text: string): string => withoutFences(cleanLine(text))

function footerWhenEnded(end: WriteAskEnd): string {
  switch (end.how) {
    case 'sent':
      return end.at === 'phone' ? WRITE_ALLOWED : WRITE_ALLOWED_ON_THE_COMPUTER
    case 'left-to-the-session':
      return WRITE_ALLOWED_THE_SESSION_RUNS_IT
    case 'declined':
      return end.at === 'phone' ? WRITE_DECLINED : WRITE_DECLINED_ON_THE_COMPUTER
    case 'failed': {
      const cleaned = cleanLine(end.error)
      const shown =
        cleaned.length > WRITE_ERROR_PREVIEW_LIMIT
          ? `${sliceSafe(cleaned, WRITE_ERROR_PREVIEW_LIMIT)}…`
          : cleaned
      return `⚠ Failed: ${shown}`
    }
    case 'timeout':
      return WRITE_STOPPED_WAITING
    case 'tab-closed':
      return SESSION_CLOSED
    case 'stopped-waiting':
      return WRITE_SESSION_STOPPED_WAITING
  }
}

function clipBodyToBudget(rawBody: string, budget: number): { shownRaw: string; escaped: string } {
  if (budget <= 0) return { shownRaw: '', escaped: '' }
  let lo = 0
  let hi = Math.min(rawBody.length, budget)
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    const candidate = sliceSafe(rawBody, mid)
    if (withoutFences(candidate).length <= budget) lo = candidate.length
    else hi = mid - 1
  }
  const shownRaw = sliceSafe(rawBody, lo)
  return { shownRaw, escaped: withoutFences(shownRaw) }
}

export function formatWriteAskBody(ask: WriteAsk): string {
  const headerLines = [
    `**Service:** ${sanitizeHeaderField(ask.connectorName)}`,
    `**Account:** ${sanitizeHeaderField(ask.accountLabel)}`,
    `**Action:** ${sanitizeHeaderField(ask.preview.actionSummary)}`,
    `**Target:** ${sanitizeHeaderField(ask.preview.target)}`
  ]
  const attachments = (ask.preview.attachments ?? []).map(sanitizeHeaderField)
  if (attachments.length > 0) {
    headerLines.push(`**Attachments:** ${attachments.join(', ')}`)
  }
  const headerBlock = headerLines.join('\n')
  const rawBody = ask.preview.body
  if (!rawBody) return headerBlock

  const cardBodyBudget = TEXT_DISPLAY_LIMIT - CARD_HEADER_AND_FOOTER_RESERVE
  const maxBodyChars = Math.min(
    WRITE_BODY_PREVIEW_LIMIT,
    Math.max(0, cardBodyBudget - headerBlock.length - FENCE_AND_NOTE_OVERHEAD)
  )
  const escapedFull = withoutFences(rawBody)
  if (rawBody.length <= maxBodyChars && escapedFull.length <= maxBodyChars) {
    return `${headerBlock}\n${FENCE}text\n${escapedFull}\n${FENCE}`
  }

  if (maxBodyChars <= 0) {
    return `${headerBlock}\n… (truncated — ${rawBody.length} more characters; view full text on your Mac)`
  }

  const { shownRaw, escaped } = clipBodyToBudget(rawBody, maxBodyChars)
  const omitted = rawBody.length - shownRaw.length
  const note = `\n… (truncated — ${omitted} more characters; view full text on your Mac)`
  return `${headerBlock}\n${FENCE}text\n${escaped}${note}\n${FENCE}`
}

export interface WriteCardDeps {
  asks: {
    pendingAsk(id: string): WriteAsk | undefined
    answer(id: string, allowed: boolean, at: WriteAskAnsweredAt): void
  }
  owner(): string | undefined
  cardWanted(tabId: string): boolean
  place(tabId: string, card: (name: string) => Card): Promise<PlacedCard | undefined>
  edit(placed: PlacedCard, card: Card): Promise<void>
  respond(i: DiscordInteraction, body: unknown): Promise<unknown>
}

interface Shown {
  ask: WriteAsk
  tried?: boolean
  placing?: boolean
  placed?: PlacedCard
  footer?: string
}

export class WriteCards implements WriteAskListener {
  private readonly shown = new Map<string, Shown>()
  private heldCheck: ReturnType<typeof setInterval> | undefined

  constructor(private readonly d: WriteCardDeps) {}

  asked(id: string, ask: WriteAsk): void {
    this.shown.set(id, { ask })
    this.post(id)
  }

  running(id: string, at: WriteAskAnsweredAt): void {
    const shown = this.shown.get(id)
    if (!shown) return
    shown.footer = at === 'phone' ? WRITE_SENDING : WRITE_SENDING_ON_THE_COMPUTER
    if (!shown.placed && !shown.placing) {
      shown.tried = true
    }
    this.stopHeldCheckIfIdle()
    if (shown.placed) void this.editCard(shown)
  }

  ended(id: string, end: WriteAskEnd): void {
    const shown = this.shown.get(id)
    if (!shown) return
    this.shown.delete(id)
    this.stopHeldCheckIfIdle()
    shown.footer = footerWhenEnded(end)
    if (shown.placed) void this.editCard(shown)
  }

  async endAll(footer: string): Promise<void> {
    const all = [...this.shown]
    this.shown.clear()
    this.stopHeldCheckIfIdle()
    await Promise.all(
      all.map(([id, ended]) => {
        if (this.d.asks.pendingAsk(id)) {
          this.shown.set(id, { ask: ended.ask })
          this.post(id)
        }
        ended.footer = footer
        return ended.placed ? this.editCard(ended) : undefined
      })
    )
  }

  onDiscord(tabId: string): 'posted' | 'posting' | undefined {
    const mine = [...this.shown].flatMap(([id, s]) => (this.tabOf(id, s) === tabId ? [s] : []))
    if (mine.some((s) => s.placed)) return 'posted'
    const onItsWay = (s: Shown): boolean => !!s.placing || (!s.tried && this.d.cardWanted(tabId))
    return mine.some(onItsWay) ? 'posting' : undefined
  }

  private tabOf(id: string, shown: Shown): string {
    return (this.d.asks.pendingAsk(id) ?? shown.ask).tabId
  }

  private stopHeldCheckIfIdle(): void {
    const hasHeld = [...this.shown].some(
      ([id, s]) => !s.tried && !s.placing && !!this.d.asks.pendingAsk(id)
    )
    if (hasHeld) return
    if (this.heldCheck !== undefined) {
      clearInterval(this.heldCheck)
      this.heldCheck = undefined
    }
  }

  checkHeld(): void {
    for (const id of [...this.shown.keys()]) this.post(id)
    this.stopHeldCheckIfIdle()
  }

  private post(id: string): void {
    const shown = this.shown.get(id)
    if (!shown || shown.placing || shown.tried) return
    if (!this.d.asks.pendingAsk(id)) {
      shown.tried = true
      this.stopHeldCheckIfIdle()
      return
    }
    const tabId = this.tabOf(id, shown)
    if (!this.d.cardWanted(tabId)) {
      this.heldCheck ??= setInterval(() => this.checkHeld(), HELD_ASKS_CHECKED_EVERY_MS).unref()
      return
    }
    shown.placing = true
    void this.d
      .place(tabId, (name) => this.cardOf(id, shown, name))
      .catch(() => undefined)
      .then((placed) => {
        shown.placing = false
        shown.tried = true
        shown.placed = placed
        this.stopHeldCheckIfIdle()
        if (placed && shown.footer) void this.editCard(shown)
      })
  }

  async press(i: DiscordInteraction): Promise<void> {
    if (i.userId !== this.d.owner()) {
      await this.d.respond(i, privately(ONLY_THE_OWNER_ANSWERS))
      return
    }
    const [id, choice] = (i.customId ?? '').slice(WRITE_ASK_ID_PREFIX.length).split(':')
    if (!this.d.asks.pendingAsk(id)) {
      await this.d.respond(i, privately(NO_LONGER_WAITING))
      return
    }
    this.d.asks.answer(id, choice === ALLOW, 'phone')
    await this.d.respond(i, { type: UPDATE_MESSAGE_LATER })
  }

  private cardOf(id: string, shown: Shown, name: string): Card {
    const button = (label: string, style: CardButton['style'], choice: string): CardButton => ({
      label,
      style,
      id: `${WRITE_ASK_ID_PREFIX}${id}:${choice}`
    })
    return {
      accent: CONDUCTOR_ACCENT,
      header: butlerAsks(name),
      body: formatWriteAskBody(shown.ask),
      footer: `-# ${shown.footer ?? WRITE_NOTHING_DONE_NOTE}`,
      buttons: shown.footer
        ? []
        : [
            button(WRITE_DECLINE_LABEL, 'secondary', DECLINE),
            button(WRITE_ALLOW_LABEL, 'success', ALLOW)
          ]
    }
  }

  private editCard(shown: Shown): Promise<void> {
    const placed = shown.placed!
    return this.d.edit(placed, this.cardOf('', shown, placed.name)).catch(() => undefined)
  }
}
