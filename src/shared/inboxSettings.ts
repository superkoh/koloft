export const INBOX_LINE_SOURCE = { id: 'line', name: 'Inbox' } as const

export const INBOX_MATTERS_MAX_CHARS = 2_000
export const INBOX_CARDS_MOST = 200

export interface InboxSettings {
  matters: string
  cards: number
  dismissedComeBack: 'after-7-days' | 'never'
}

export const DEFAULT_INBOX_SETTINGS: InboxSettings = {
  matters: '',
  cards: 50,
  dismissedComeBack: 'after-7-days'
}

export function cleanInboxCards(
  raw: unknown,
  otherwise: number = DEFAULT_INBOX_SETTINGS.cards
): number {
  const n = Math.round(Number(raw))
  return n >= 1 ? Math.min(INBOX_CARDS_MOST, n) : otherwise
}

export function cleanInboxSettings(raw: unknown): InboxSettings {
  const { matters, cards, dismissedComeBack } = (
    raw && typeof raw === 'object' ? raw : {}
  ) as Record<string, unknown>
  return {
    matters: typeof matters === 'string' ? matters.trim().slice(0, INBOX_MATTERS_MAX_CHARS) : '',
    cards: cleanInboxCards(cards),
    dismissedComeBack: dismissedComeBack === 'never' ? 'never' : 'after-7-days'
  }
}
