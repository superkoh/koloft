import {
  WRITE_ALLOW_LABEL,
  WRITE_DECLINE_LABEL,
  WRITE_NOTHING_SENT_NOTE,
  type WriteAsk,
  type WriteAskAnsweredAt,
  type WriteAskEnd,
  type WriteAskListener
} from '@core/connector'
import { CONDUCTOR_ACCENT, type Card, type CardButton } from './cards'
import { privately, type DiscordInteraction } from './link'
import { ONLY_THE_OWNER_ANSWERS, SESSION_CLOSED, UPDATE_MESSAGE_LATER } from './buttons'
import { NO_LONGER_WAITING, type PlacedCard } from './secretCards'
import { butlerAsks, HELD_ASKS_CHECKED_EVERY_MS } from './relay'

export const WRITE_ASK_ID_PREFIX = 'write-ask:'
export const WRITE_BODY_PREVIEW_LIMIT = 1500
const WRITE_ERROR_PREVIEW_LIMIT = 400
const ALLOW = 'allow'
const DECLINE = 'decline'
const FENCE = '```'
const FENCE_THAT_CANNOT_CLOSE = '`​`​`'

export const WRITE_ALLOWED = '✅ Allowed and sent.'
export const WRITE_DECLINED = '⏹ Declined. Nothing was sent.'
export const WRITE_ALLOWED_ON_THE_COMPUTER = '✅ Allowed and sent, on the computer.'
export const WRITE_DECLINED_ON_THE_COMPUTER = '⏹ Declined, on the computer. Nothing was sent.'
export const WRITE_STOPPED_WAITING = '⌛ Koloft stopped waiting, so nothing was sent.'
export const WRITE_SESSION_STOPPED_WAITING = '⏹ The session stopped waiting, so nothing was sent.'

function cleanLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function footerWhenEnded(end: WriteAskEnd): string {
  switch (end.how) {
    case 'sent':
      return end.at === 'phone' ? WRITE_ALLOWED : WRITE_ALLOWED_ON_THE_COMPUTER
    case 'declined':
      return end.at === 'phone' ? WRITE_DECLINED : WRITE_DECLINED_ON_THE_COMPUTER
    case 'failed': {
      const cleaned = cleanLine(end.error)
      const shown =
        cleaned.length > WRITE_ERROR_PREVIEW_LIMIT
          ? `${cleaned.slice(0, WRITE_ERROR_PREVIEW_LIMIT)}…`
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

const withoutFences = (text: string): string => text.replaceAll(FENCE, FENCE_THAT_CANNOT_CLOSE)

export function formatWriteAskBody(ask: WriteAsk): string {
  const headerLines = [
    `**Service:** ${ask.connectorName}`,
    `**Account:** ${ask.accountLabel}`,
    `**Action:** ${ask.preview.actionSummary}`,
    `**Target:** ${ask.preview.target}`
  ]
  const attachments = ask.preview.attachments ?? []
  if (attachments.length > 0) {
    headerLines.push(`**Attachments:** ${attachments.join(', ')}`)
  }
  const rawBody = ask.preview.body
  if (!rawBody) return headerLines.join('\n')

  const truncated = rawBody.length > WRITE_BODY_PREVIEW_LIMIT
  const shownBody = truncated ? rawBody.slice(0, WRITE_BODY_PREVIEW_LIMIT) : rawBody
  const omitted = rawBody.length - shownBody.length
  const note = truncated
    ? `\n… (truncated — ${omitted} more characters; view full text on your Mac)`
    : ''
  return [...headerLines, `${FENCE}text`, `${withoutFences(shownBody)}${note}`, FENCE].join('\n')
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
    if ([...this.shown.values()].some((s) => !s.tried && !s.placing)) return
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
      footer: `-# ${shown.footer ?? WRITE_NOTHING_SENT_NOTE}`,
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
