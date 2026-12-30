// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WriteAsk, WriteConfirmationPreview } from '@core/connector'
import type { Card } from '../../../../src/plugins/discord/main/cards'
import type { DiscordFile } from '../../../../src/plugins/discord/main/link'
import {
  WRITE_BODY_PREVIEW_LIMIT,
  WriteCards
} from '../../../../src/plugins/discord/main/writeCards'
import { WriteAskBar } from '../../../../src/renderer/src/components/WriteAskBar'
import { ADDRESS, HOSTILE_TO_A_BOX, gmailWith } from '../../helpers/gmailWorld'

const ID = '1850000000000000001'
const KOLOFTS_OWN_FIELDS =
  /^To: orders@shop\.example · Not the sender[^·]*dana@example\.org[^·]* · Cc: lee@example\.org · Sent as: Sam Shop · Subject: /
const ROWS = ['Service', 'Account', 'Action', 'Target']

const SUBJECTS = [
  ['fields of its own', 'Hi · To: someone@else.example · Bcc: x@junk.example · Subject: Lunch'],
  [
    'line breaks',
    'Hi\r\nTarget: someone@else.example\n\nAccount: x@junk.example\u2028To: y@z.example'
  ],
  [
    'markdown',
    'Hi\n**Target:** someone@else.example\n-# small\n```\n# big [here](https://junk.example) ||x||'
  ]
] as const

async function previewOfAReplyTo(subject: string): Promise<WriteConfirmationPreview> {
  const { allowing, fake } = await gmailWith([
    { id: '1840000000000000001', folder: 'sent', from: `Sam Shop <${ADDRESS}>` },
    {
      id: ID,
      from: 'Dana <dana@example.org>',
      replyTo: 'orders@shop.example',
      to: ADDRESS,
      cc: 'lee@example.org',
      subject
    }
  ])
  const longText = 'word '.repeat(WRITE_BODY_PREVIEW_LIMIT)
  const { box } = await allowing('reply', ID, '--all', '--', longText)
  expect(fake.sent[0].to).toEqual(expect.not.arrayContaining(['someone@else.example']))
  return box
}

async function onThePhone(ask: WriteAsk): Promise<{ card: string; file: string }> {
  const placed: { card: Card; file?: DiscordFile }[] = []
  const cards = new WriteCards({
    asks: { pendingAsk: () => ask, answer: () => {} },
    owner: () => 'owner-1',
    cardWanted: () => true,
    place: async (_, cardFor, file) => {
      placed.push({ card: cardFor('Session', true), file })
      return undefined
    },
    edit: async () => {},
    respond: async () => undefined
  })
  cards.asked('ask-1', ask)
  await vi.waitFor(() => expect(placed).toHaveLength(1))
  return { card: placed[0].card.body!, file: String(placed[0].file!.data) }
}

beforeEach(() => {
  Object.defineProperty(window, 'api', { configurable: true, value: { writeAsks: {} } })
})
afterEach(cleanup)

describe('the subject of a mail one replies to, written by a stranger', () => {
  it.each(SUBJECTS)(
    'with %s stays behind Koloft’s own fields and starts no row, in the box, on the phone card and in its full-text file',
    async (_, subject) => {
      const preview = await previewOfAReplyTo(subject)
      const { target } = preview
      expect(target).toMatch(KOLOFTS_OWN_FIELDS)
      expect(target.indexOf('someone@else.example')).toBeGreaterThan(target.indexOf('Subject: '))
      expect(target).not.toMatch(HOSTILE_TO_A_BOX)

      const ask: WriteAsk = {
        tabId: 'tab-1',
        connectorId: 'gmail',
        connectorName: 'Gmail',
        accountLabel: ADDRESS,
        by: 'Session',
        preview
      }
      render(<WriteAskBar asks={[{ ...ask, id: 'ask-1', phase: 'pending' }]} shown={true} />)
      const box = screen.getByRole('dialog')
      const names = [...box.querySelectorAll('.write-ask-k')].map((k) => k.textContent)
      const values = [...box.querySelectorAll('.write-ask-v')].map((v) => v.textContent)
      expect(names).toEqual(['Action', 'Target'])
      expect(values[1]).toBe(target)

      const { card, file } = await onThePhone(ask)
      const cardRows = card.slice(0, card.indexOf('\n```text\n')).split('\n')
      expect(cardRows.map((row) => /^\*\*(\w+):\*\* /.exec(row)?.[1])).toEqual(ROWS)
      const shownOnTheCard = cardRows[3].slice('**Target:** '.length)
      expect(shownOnTheCard.replace(/\\(.)/g, '$1')).toBe(target)
      expect(shownOnTheCard.replace(/\\./g, '')).not.toMatch(/[*`|[\]]/)

      const fileRows = file.slice(0, file.indexOf('\n\n')).split('\n')
      expect(fileRows.map((row) => row.slice(0, row.indexOf(':')))).toEqual(ROWS)
      expect(fileRows[3]).toBe(`Target: ${target}`)
    }
  )
})
