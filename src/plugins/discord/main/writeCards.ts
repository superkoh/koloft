import {
  WRITE_ALLOW_LABEL,
  WRITE_DECLINE_LABEL,
  WRITE_NOTHING_DONE_NOTE,
  WRITE_WORKING,
  type WriteAsk,
  type WriteAskAnsweredAt,
  type WriteAskEnd,
  type WriteAskListener
} from '@core/connector'
import { CONDUCTOR_ACCENT, TEXT_DISPLAY_LIMIT, type Card, type CardButton } from './cards'
import { privately, type DiscordFile, type DiscordInteraction } from './link'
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

export const WRITE_WORKING_ON_IT = `⏳ ${WRITE_WORKING}`
export const WRITE_WORKING_ALLOWED_ON_THE_COMPUTER = '⏳ Working (allowed on the computer)…'
export const WRITE_ALLOWED = '✅ Allowed and done.'
export const WRITE_ALLOWED_THE_SESSION_RUNS_IT = '✅ Allowed. The session is running it now.'
export const WRITE_DECLINED = '⏹ Declined. Nothing was done.'
export const WRITE_ALLOWED_ON_THE_COMPUTER = '✅ Allowed and done, on the computer.'
export const WRITE_DECLINED_ON_THE_COMPUTER = '⏹ Declined, on the computer. Nothing was done.'
export const WRITE_STOPPED_WAITING = '⌛ Koloft stopped waiting, so nothing was done.'
export const WRITE_SESSION_STOPPED_WAITING = '⏹ The session stopped waiting, so nothing was done.'
export const WRITE_ONLY_THE_MAC_CAN_ALLOW =
  'Too long to show here, and Koloft could not send it as a file: open it on your Mac to allow it.'

function cleanLine(text: string): string {
  return text.replace(/[\s\u0085]+/g, ' ').trim()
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

function footerWhenEnded(end: WriteAskEnd): string {
  switch (end.how) {
    case 'done':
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
  let lo = 0
  let hi = Math.min(rawBody.length, budget)
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (withoutFences(sliceSafe(rawBody, mid)).length <= budget) lo = mid
    else hi = mid - 1
  }
  const shownRaw = sliceSafe(rawBody, lo)
  return { shownRaw, escaped: withoutFences(shownRaw) }
}

function headerRows({ connectorName, accountLabel, preview }: WriteAsk): [string, string][] {
  const attachments = (preview.attachments ?? []).map(cleanLine)
  return [
    ['Service', cleanLine(connectorName)],
    ['Account', cleanLine(accountLabel)],
    ['Action', cleanLine(preview.actionSummary)],
    ['Target', cleanLine(preview.target)],
    ...(attachments.length > 0
      ? [['Attachments', attachments.join(', ')] satisfies [string, string]]
      : [])
  ]
}

function cutToOneCard(ask: WriteAsk): { header: string; shown: string; omitted: number } {
  const header = headerRows(ask)
    .map(([name, value]) => `**${name}:** ${withoutFences(value)}`)
    .join('\n')
  const budget = Math.min(
    WRITE_BODY_PREVIEW_LIMIT,
    Math.max(
      0,
      TEXT_DISPLAY_LIMIT - CARD_HEADER_AND_FOOTER_RESERVE - header.length - FENCE_AND_NOTE_OVERHEAD
    )
  )
  const { shownRaw, escaped } = clipBodyToBudget(ask.preview.body, budget)
  return { header, shown: escaped, omitted: ask.preview.body.length - shownRaw.length }
}

const fitsOnACard = (ask: WriteAsk): boolean => cutToOneCard(ask).omitted === 0

export function formatWriteAskBody(ask: WriteAsk, fullTextIn?: string): string {
  const { header, shown, omitted } = cutToOneCard(ask)
  const whereTheRestIs = fullTextIn
    ? `the full text is in ${fullTextIn} above`
    : 'open it on your Mac'
  const note = omitted ? `\n… (truncated — ${omitted} more characters; ${whereTheRestIs})` : ''
  return shown ? `${header}\n${FENCE}text\n${shown}${note}\n${FENCE}` : `${header}${note}`
}

const fullTextName = (id: string): string => `full-text-${id.slice(0, 8)}.txt`

function fullTextFile(id: string, ask: WriteAsk): DiscordFile {
  const header = headerRows(ask).map(([name, value]) => `${name}: ${value}`)
  return {
    name: fullTextName(id),
    data: Buffer.from([...header, '', ask.preview.body].join('\n'))
  }
}

export interface WriteCardDeps {
  asks: {
    pendingAsk(id: string): WriteAsk | undefined
    answer(id: string, allowed: boolean, at: WriteAskAnsweredAt): void
  }
  owner(): string | undefined
  cardWanted(tabId: string): boolean
  place(
    tabId: string,
    card: (name: string) => Card,
    files?: DiscordFile[]
  ): Promise<PlacedCard | undefined>
  edit(placed: PlacedCard, card: Card): Promise<void>
  respond(i: DiscordInteraction, body: unknown): Promise<unknown>
}

interface Shown {
  ask: WriteAsk
  tried?: boolean
  placing?: boolean
  placed?: PlacedCard
  fullTextIn?: string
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
    shown.footer = at === 'phone' ? WRITE_WORKING_ON_IT : WRITE_WORKING_ALLOWED_ON_THE_COMPUTER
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
    void this.placeWithItsFullText(id, tabId, shown).then((placed) => {
      shown.placing = false
      shown.tried = true
      shown.placed = placed
      this.stopHeldCheckIfIdle()
      if (placed && shown.footer) void this.editCard(shown)
    })
  }

  private async placeWithItsFullText(
    id: string,
    tabId: string,
    shown: Shown
  ): Promise<PlacedCard | undefined> {
    const place = (files?: DiscordFile[]): Promise<PlacedCard | undefined> =>
      this.d.place(tabId, (name) => this.cardOf(id, shown, name), files).catch(() => undefined)
    if (fitsOnACard(shown.ask)) return place()
    shown.fullTextIn = fullTextName(id)
    const placed = await place([fullTextFile(id, shown.ask)])
    if (placed || shown.footer) return placed
    shown.fullTextIn = undefined
    return place()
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
    const allReadableHere = !!shown.fullTextIn || fitsOnACard(shown.ask)
    const note = allReadableHere ? WRITE_NOTHING_DONE_NOTE : WRITE_ONLY_THE_MAC_CAN_ALLOW
    return {
      accent: CONDUCTOR_ACCENT,
      header: butlerAsks(name),
      body: formatWriteAskBody(shown.ask, shown.fullTextIn),
      footer: `-# ${shown.footer ?? note}`,
      buttons: shown.footer
        ? []
        : [
            button(WRITE_DECLINE_LABEL, 'secondary', DECLINE),
            ...(allReadableHere ? [button(WRITE_ALLOW_LABEL, 'success', ALLOW)] : [])
          ]
    }
  }

  private editCard(shown: Shown): Promise<void> {
    const placed = shown.placed!
    return this.d.edit(placed, this.cardOf('', shown, placed.name)).catch(() => undefined)
  }
}
