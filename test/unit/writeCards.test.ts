import { describe, expect, it, vi } from 'vitest'
import { WRITE_ALLOW_LABEL, WRITE_DECLINE_LABEL, type WriteAsk } from '@core/connector'
import {
  ONLY_THE_OWNER_ANSWERS,
  SESSION_CLOSED,
  UPDATE_MESSAGE_LATER
} from '../../src/plugins/discord/main/buttons'
import { cardMessages, TEXT_DISPLAY_LIMIT, type Card } from '../../src/plugins/discord/main/cards'
import { NO_LONGER_WAITING, type PlacedCard } from '../../src/plugins/discord/main/secretCards'
import { DISCORD_TURNED_OFF } from '../../src/plugins/discord/main/switchOn'
import {
  WRITE_ALLOWED,
  WRITE_ALLOWED_ON_THE_COMPUTER,
  WRITE_ASK_ID_PREFIX,
  WRITE_BODY_PREVIEW_LIMIT,
  WRITE_DECLINED,
  WRITE_DECLINED_ON_THE_COMPUTER,
  WRITE_SENDING,
  WRITE_SESSION_STOPPED_WAITING,
  WRITE_STOPPED_WAITING,
  WriteCards,
  formatWriteAskBody
} from '../../src/plugins/discord/main/writeCards'

function sampleAsk(overrides: Partial<WriteAsk> = {}): WriteAsk {
  return {
    tabId: 'tab-1',
    connectorId: 'mail-svc',
    connectorName: 'Mail Service',
    accountLabel: 'work@acme.com',
    by: 'Session Alpha',
    preview: {
      accountLabel: 'work@acme.com',
      actionSummary: 'Send email to bob@partner.com',
      target: 'To: bob@partner.com · Subject: Q4 update',
      body: 'Hi Bob, here is the Q4 update.',
      attachments: ['q4.pdf', 'notes.txt']
    },
    ...overrides
  }
}

function makeHarness(opts: { cardWanted?: boolean; ownerId?: string } = {}) {
  let wanted = opts.cardWanted ?? true
  const pending = new Map<string, WriteAsk>()
  const answer = vi.fn()
  const posted: { tabId: string; card: Card; placed: PlacedCard }[] = []
  const edits: { placed: PlacedCard; card: Card }[] = []
  const responses: unknown[] = []

  const cards = new WriteCards({
    asks: {
      pendingAsk: (id) => pending.get(id),
      answer
    },
    owner: () => opts.ownerId ?? 'owner-1',
    cardWanted: () => wanted,
    place: async (tabId, cardFor) => {
      const name = 'Session Alpha · ws-a'
      const card = cardFor(name)
      const placed: PlacedCard = {
        channelId: 'chan-1',
        messageId: `msg-${posted.length + 1}`,
        name
      }
      posted.push({ tabId, card, placed })
      return placed
    },
    edit: async (placed, card) => {
      edits.push({ placed, card })
    },
    respond: async (_i, body) => {
      responses.push(body)
    }
  })

  return {
    cards,
    pending,
    answer,
    posted,
    edits,
    responses,
    setWanted: (next: boolean) => {
      wanted = next
    }
  }
}

describe('Discord WriteCards', () => {
  it('truncates long bodies while preserving service, account, action, target, and attachments', () => {
    const longBody = 'x'.repeat(WRITE_BODY_PREVIEW_LIMIT + 250) + '\n```end```'
    const ask = sampleAsk({
      accountLabel: 'very-important-account@company.example.com',
      preview: {
        accountLabel: 'very-important-account@company.example.com',
        actionSummary: 'Publish release announcement to public channel',
        target: '#announcements (public · 420 members)',
        body: longBody,
        attachments: ['release-v2.zip', 'changelog.md']
      }
    })

    const formatted = formatWriteAskBody(ask)
    expect(formatted).toContain('**Service:** Mail Service')
    expect(formatted).toContain('**Account:** very-important-account@company.example.com')
    expect(formatted).toContain('**Action:** Publish release announcement to public channel')
    expect(formatted).toContain('**Target:** #announcements (public · 420 members)')
    expect(formatted).toContain('**Attachments:** release-v2.zip, changelog.md')
    expect(formatted).toContain('truncated — 260 more characters; view full text on your Mac')
    expect(formatted.length).toBeLessThan(2500)
  })

  it('escapes triple backticks in both metadata and body and stays within one Discord card message', () => {
    const ask = sampleAsk({
      preview: {
        accountLabel: 'work@acme.com',
        actionSummary: 'Post snippet\n```evil',
        target: `#dev · ${'recipient@example.com, '.repeat(40)}`,
        body: '```js\nconsole.log(1)\n```\n'.repeat(120),
        attachments: ['a.pdf', 'b```c.txt']
      }
    })
    const formatted = formatWriteAskBody(ask)
    expect(formatted.match(/```/g)).toHaveLength(2)
    expect(formatted).toContain('**Target:** #dev ·')

    const messages = cardMessages({
      accent: 0x99aab5,
      header: '❓ **Session Alpha · ws-a** is waiting for you.',
      body: formatted,
      footer: `-# ⚠ Failed: ${'E'.repeat(220)}…`
    })
    expect(messages).toHaveLength(1)
    const renderedLength = JSON.stringify(messages[0]).length
    expect(renderedLength).toBeLessThan(TEXT_DISPLAY_LIMIT + 400)
  })

  it('updates posted card immediately on running and never posts a fresh card once running', async () => {
    const h = makeHarness()
    const ask = sampleAsk()
    h.pending.set('ask-run', ask)
    h.cards.asked('ask-run', ask)
    await vi.waitFor(() => expect(h.posted).toHaveLength(1))

    h.pending.delete('ask-run')
    h.cards.running('ask-run', 'phone')
    await vi.waitFor(() => expect(h.edits).toHaveLength(1))
    expect(h.edits[0].card.buttons).toEqual([])
    expect(h.edits[0].card.footer).toBe(`-# ${WRITE_SENDING}`)

    const held = makeHarness({ cardWanted: false })
    held.pending.set('ask-held', ask)
    held.cards.asked('ask-held', ask)
    held.pending.delete('ask-held')
    held.cards.running('ask-held', 'computer')
    held.setWanted(true)
    held.cards.checkHeld()
    await Promise.resolve()
    expect(held.posted).toHaveLength(0)
  })

  it('holds posting while the owner is at the Mac and posts once the owner goes away', async () => {
    const h = makeHarness({ cardWanted: false })
    const ask = sampleAsk()
    h.pending.set('ask-1', ask)

    h.cards.asked('ask-1', ask)
    await Promise.resolve()
    expect(h.posted).toHaveLength(0)
    expect(h.cards.onDiscord('tab-1')).toBeUndefined()

    h.setWanted(true)
    h.cards.checkHeld()
    await vi.waitFor(() => expect(h.cards.onDiscord('tab-1')).toBe('posted'))
    expect(h.posted).toHaveLength(1)
    expect(h.posted[0].card.footer).toBe('-# Nothing is done until you allow it.')
    expect(h.posted[0].card.buttons).toEqual([
      { label: WRITE_DECLINE_LABEL, style: 'secondary', id: `${WRITE_ASK_ID_PREFIX}ask-1:decline` },
      { label: WRITE_ALLOW_LABEL, style: 'success', id: `${WRITE_ASK_ID_PREFIX}ask-1:allow` }
    ])
    h.cards.ended('ask-1', { how: 'declined', at: 'computer' })
  })

  it('handles Allow and Decline button presses from the owner and updates the card', async () => {
    const h = makeHarness()
    const ask1 = sampleAsk()
    h.pending.set('ask-1', ask1)
    h.cards.asked('ask-1', ask1)
    await vi.waitFor(() => expect(h.posted).toHaveLength(1))

    const pressEvent = (id: string, userId: string) => ({
      id,
      applicationId: 'app-1',
      token: `t-${id}`,
      type: 3,
      channelId: 'chan-1',
      userId,
      command: '',
      options: {},
      customId: `${WRITE_ASK_ID_PREFIX}ask-1:allow`
    })

    await h.cards.press(pressEvent('i-1', 'stranger'))
    expect(h.answer).not.toHaveBeenCalled()
    expect(JSON.stringify(h.responses[0])).toContain(ONLY_THE_OWNER_ANSWERS)

    await h.cards.press(pressEvent('i-2', 'owner-1'))
    expect(h.answer).toHaveBeenCalledWith('ask-1', true, 'phone')
    expect(h.responses[1]).toEqual({ type: UPDATE_MESSAGE_LATER })

    h.pending.delete('ask-1')
    h.cards.ended('ask-1', { how: 'sent', at: 'phone' })
    await vi.waitFor(() => expect(h.edits).toHaveLength(1))
    expect(h.edits[0].card.buttons).toEqual([])
    expect(h.edits[0].card.footer).toBe(`-# ${WRITE_ALLOWED}`)

    await h.cards.press(pressEvent('i-3', 'owner-1'))
    expect(JSON.stringify(h.responses[2])).toContain(NO_LONGER_WAITING)
  })

  it('syncs computer decisions, timeouts, disconnects, tab closes, and execution errors onto the card', async () => {
    const cases: { end: Parameters<WriteCards['ended']>[1]; expectedFooter: string }[] = [
      {
        end: { how: 'sent', at: 'computer' },
        expectedFooter: `-# ${WRITE_ALLOWED_ON_THE_COMPUTER}`
      },
      ...(['phone', 'computer'] as const).map((at) => ({
        end: { how: 'left-to-the-session' as const, at },
        expectedFooter: '-# ✅ Allowed. The session is running it now.'
      })),
      { end: { how: 'declined', at: 'phone' }, expectedFooter: `-# ${WRITE_DECLINED}` },
      {
        end: { how: 'declined', at: 'computer' },
        expectedFooter: `-# ${WRITE_DECLINED_ON_THE_COMPUTER}`
      },
      { end: { how: 'timeout' }, expectedFooter: `-# ${WRITE_STOPPED_WAITING}` },
      { end: { how: 'stopped-waiting' }, expectedFooter: `-# ${WRITE_SESSION_STOPPED_WAITING}` },
      { end: { how: 'tab-closed' }, expectedFooter: `-# ${SESSION_CLOSED}` },
      {
        end: { how: 'failed', at: 'phone', error: '429 rate\nlimited' },
        expectedFooter: '-# ⚠ Failed: 429 rate limited'
      }
    ]

    for (const [idx, c] of cases.entries()) {
      const h = makeHarness()
      const id = `ask-${idx}`
      const ask = sampleAsk()
      h.pending.set(id, ask)
      h.cards.asked(id, ask)
      await vi.waitFor(() => expect(h.posted).toHaveLength(1))

      h.pending.delete(id)
      h.cards.ended(id, c.end)
      await vi.waitFor(() => expect(h.edits).toHaveLength(1))
      expect(h.edits[0].card.buttons).toEqual([])
      expect(h.edits[0].card.footer).toBe(c.expectedFooter)
    }
  })

  it('disables buttons on all posted cards when Discord is turned off', async () => {
    const h = makeHarness()
    const ask = sampleAsk()
    h.pending.set('ask-1', ask)
    h.cards.asked('ask-1', ask)
    await vi.waitFor(() => expect(h.posted).toHaveLength(1))

    h.setWanted(false)
    await h.cards.endAll(DISCORD_TURNED_OFF)
    expect(h.edits).toHaveLength(1)
    expect(h.edits[0].card.buttons).toEqual([])
    expect(h.edits[0].card.footer).toBe(`-# ${DISCORD_TURNED_OFF}`)
    h.cards.ended('ask-1', { how: 'tab-closed' })
  })
})
