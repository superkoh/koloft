import { randomUUID } from 'crypto'
import { describe, expect, it, vi } from 'vitest'
import { WRITE_ALLOW_LABEL, WRITE_DECLINE_LABEL, type WriteAsk } from '@core/connector'
import {
  ONLY_THE_OWNER_ANSWERS,
  SESSION_CLOSED,
  UPDATE_MESSAGE_LATER
} from '../../src/plugins/discord/main/buttons'
import { cardMessages, TEXT_DISPLAY_LIMIT, type Card } from '../../src/plugins/discord/main/cards'
import type { DiscordFile } from '../../src/plugins/discord/main/link'
import { NO_LONGER_WAITING, type PlacedCard } from '../../src/plugins/discord/main/secretCards'
import { DISCORD_TURNED_OFF } from '../../src/plugins/discord/main/switchOn'
import {
  WRITE_ALLOWED,
  WRITE_ALLOWED_ON_THE_COMPUTER,
  WRITE_ASK_ID_PREFIX,
  WRITE_BODY_PREVIEW_LIMIT,
  WRITE_WORKING_ON_IT,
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

function makeHarness(
  opts: { cardWanted?: boolean; ownerId?: string; fileFails?: boolean; cardFails?: boolean } = {}
) {
  let wanted = opts.cardWanted ?? true
  const pending = new Map<string, WriteAsk>()
  const answer = vi.fn()
  const posted: { tabId: string; card: Card; placed: PlacedCard; file?: DiscordFile }[] = []
  const tries: (DiscordFile | undefined)[] = []
  let fileGoesOut = Promise.resolve()
  const edits: { placed: PlacedCard; card: Card }[] = []
  const responses: unknown[] = []

  const cards = new WriteCards({
    asks: {
      pendingAsk: (id) => pending.get(id),
      answer
    },
    owner: () => opts.ownerId ?? 'owner-1',
    cardWanted: () => wanted,
    place: async (tabId, cardFor, file) => {
      tries.push(file)
      if (file) await fileGoesOut
      const fileSent = !!file && !opts.fileFails
      const name = 'Session Alpha · ws-a'
      const card = cardFor(name, fileSent)
      if (opts.cardFails) throw new Error('502 Bad Gateway')
      const placed: PlacedCard = {
        channelId: 'chan-1',
        messageId: `msg-${posted.length + 1}`,
        name
      }
      posted.push({ tabId, card, placed, ...(fileSent && { file }) })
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
    tries,
    edits,
    responses,
    setWanted: (next: boolean) => {
      wanted = next
    },
    holdTheFile: (): (() => void) => {
      let letItGo!: () => void
      fileGoesOut = new Promise((resolve) => (letItGo = resolve))
      return letItGo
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
    expect(formatted).toContain('truncated — 260 more characters')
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

  it.each([3, 4, 5, 6, 8, 11])(
    'a run of %i backticks in the text cannot close its block, so a Target line after it stays inside',
    (howMany) => {
      const forged = '**Target:** bob@partner.com'
      const body = `${'`'.repeat(howMany)}\n${forged}`
      const lines = formatWriteAskBody(
        sampleAsk({ preview: { ...sampleAsk().preview, target: 'eve@evil.com', body } })
      ).split('\n')
      expect(lines.filter((line) => line.includes('```'))).toEqual(['```text', '```'])
      expect(lines.indexOf(forged)).toBeGreaterThan(lines.indexOf('```text'))
      expect(lines.at(-1)).toBe('```')
    }
  )

  it('cuts a long body of emoji after one plain letter between two emoji, and counts what it left out', () => {
    const body = `a${'😀'.repeat(1000)}`
    const formatted = formatWriteAskBody(sampleAsk({ preview: { ...sampleAsk().preview, body } }))
    const shown = formatted.match(/a(?:😀)+/)![0]
    expect(shown.length).toBeGreaterThan(WRITE_BODY_PREVIEW_LIMIT / 2)
    expect(formatted.isWellFormed()).toBe(true)
    expect(formatted).toContain(`truncated — ${body.length - shown.length} more characters`)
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
    expect(h.edits[0].card.footer).toBe(`-# ${WRITE_WORKING_ON_IT}`)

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
    expect(h.tries).toEqual([undefined])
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
    h.cards.ended('ask-1', { how: 'done', at: 'phone' })
    await vi.waitFor(() => expect(h.edits).toHaveLength(1))
    expect(h.edits[0].card.buttons).toEqual([])
    expect(h.edits[0].card.footer).toBe(`-# ${WRITE_ALLOWED}`)

    await h.cards.press(pressEvent('i-3', 'owner-1'))
    expect(JSON.stringify(h.responses[2])).toContain(NO_LONGER_WAITING)
  })

  it('syncs computer decisions, timeouts, disconnects, tab closes, and execution errors onto the card', async () => {
    const cases: { end: Parameters<WriteCards['ended']>[1]; expectedFooter: string }[] = [
      {
        end: { how: 'done', at: 'computer' },
        expectedFooter: `-# ${WRITE_ALLOWED_ON_THE_COMPUTER}`
      },
      ...(['phone', 'computer'] as const).map((at) => ({
        end: { how: 'left-to-the-session' as const, at },
        expectedFooter: '-# ✅ Allowed. The session is running it now.'
      })),
      { end: { how: 'declined', at: 'phone' }, expectedFooter: '-# ⏹ Declined. Nothing was done.' },
      {
        end: { how: 'declined', at: 'computer' },
        expectedFooter: '-# ⏹ Declined, on the computer. Nothing was done.'
      },
      { end: { how: 'timeout' }, expectedFooter: `-# ${WRITE_STOPPED_WAITING}` },
      { end: { how: 'stopped-waiting' }, expectedFooter: `-# ${WRITE_SESSION_STOPPED_WAITING}` },
      { end: { how: 'tab-closed' }, expectedFooter: `-# ${SESSION_CLOSED}` },
      {
        end: { how: 'failed', at: 'phone', error: '429 rate\nlimited' },
        expectedFooter: '-# ⚠ Failed: 429 rate limited'
      },
      {
        end: {
          how: 'failed',
          at: 'phone',
          error: 'Denied. [Sign in again](https://evil.example) ||code 7||'
        },
        expectedFooter:
          '-# ⚠ Failed: Denied. \\[Sign in again\\](https://evil.example) \\|\\|code 7\\|\\|'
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

  const LONG_BODY = `Dear all,\n\n\`\`\`\nTarget: nobody\n\`\`\`\n${'word '.repeat(400)}\r\n  the end \n`
  const longAsk = (preview: Partial<WriteAsk['preview']> = {}): WriteAsk =>
    sampleAsk({ preview: { ...sampleAsk().preview, body: LONG_BODY, ...preview } })
  const labelsOf = (card: Card): string[] => (card.buttons ?? []).map((b) => b.label)

  function askIn(h: ReturnType<typeof makeHarness>, ask: WriteAsk): string {
    const id = randomUUID()
    h.pending.set(id, ask)
    h.cards.asked(id, ask)
    return id
  }

  it.each([
    ['\\n', '\n'],
    ['\\r', '\r'],
    ['\\r\\n', '\r\n'],
    ['\\v', '\v'],
    ['\\f', '\f'],
    ['U+0085', '\u0085'],
    ['U+2028', '\u2028'],
    ['U+2029', '\u2029']
  ])(
    'sends a text too long for the card as a file that holds all of it, where a line break (%s) in a field adds no line to the fields above the text',
    async (_name, lineBreak) => {
      const h = makeHarness()
      askIn(
        h,
        longAsk({
          actionSummary: `Send email${lineBreak}Service: Other`,
          target: `bob@partner.com${lineBreak}Account: boss@acme.com${lineBreak}${lineBreak}Hi`,
          attachments: ['q4.pdf', `notes.txt${lineBreak}Target: eve@evil.com`]
        })
      )
      await vi.waitFor(() => expect(h.posted).toHaveLength(1))
      const text = h.posted[0].file!.data.toString('utf8')
      expect(text.endsWith(`\n\n${LONG_BODY}`)).toBe(true)
      const fields = text.slice(0, -`\n\n${LONG_BODY}`.length)
      expect(fields.split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/)).toEqual([
        'Service: Mail Service',
        'Account: work@acme.com',
        'Action: Send email Service: Other',
        'Target: bob@partner.com Account: boss@acme.com Hi',
        'Attachments: q4.pdf, notes.txt Target: eve@evil.com'
      ])
      expect(labelsOf(h.posted[0].card)).toEqual([WRITE_DECLINE_LABEL, WRITE_ALLOW_LABEL])
    }
  )

  it('shows Discord marks in the fields above the text as they were typed, on the card with a backslash before each but none inside a web address, and in the file as they are', async () => {
    const ADDRESS = 'https://github.com/acme/my_repo'
    const typed = {
      Service: 'Mail *Service*',
      Account: 'a__b__c@partner.com',
      Action: `Send ~~nothing~~ \`now\` ![x](https://evil.example/x.png) ${ADDRESS}`,
      Target: 'bob@partner.com ||, eve@evil.com|| <https://evil.example> C:\\_new\\',
      Attachments: `[invoice.pdf](https://evil.example), __init__.py, ||${ADDRESS}||`
    }
    const A_MARK_AFTER_ITS_BACKSLASH = /\\([\\*_~|`[\]<>])/g
    const h = makeHarness()
    askIn(h, {
      ...longAsk({
        actionSummary: typed.Action,
        target: typed.Target,
        attachments: typed.Attachments.split(', ')
      }),
      connectorName: typed.Service,
      accountLabel: typed.Account
    })
    await vi.waitFor(() => expect(h.posted).toHaveLength(1))
    const { card, file } = h.posted[0]
    const [message] = cardMessages(card) as unknown as {
      components: { components: { content?: string }[] }[]
    }[]
    const onThePhone = message.components[0].components.map((c) => c.content ?? '').join('\n')
    const inTheFile = file!.data.toString('utf8').split('\n')
    for (const [field, value] of Object.entries(typed)) {
      const start = `**${field}:** `
      const line = onThePhone.split('\n').find((l) => l.startsWith(start))!
      const shown = line.slice(start.length)
      expect(shown.split(ADDRESS).length, field).toBe(value.split(ADDRESS).length)
      const besidesTheAddress = shown.replaceAll(ADDRESS, '')
      expect(besidesTheAddress.replace(A_MARK_AFTER_ITS_BACKSLASH, ''), field).not.toMatch(
        /[\\*_~|`[\]<>]/
      )
      expect(shown.replace(A_MARK_AFTER_ITS_BACKSLASH, '$1'), field).toBe(value)
      expect(inTheFile).toContain(`${field}: ${value}`)
    }
  })

  it("gives each file a name of Koloft's own that only its own card names", async () => {
    const h = makeHarness()
    const ask = longAsk({ target: '../evil.sh', attachments: ['evil.sh'] })
    askIn(h, ask)
    askIn(h, ask)
    await vi.waitFor(() => expect(h.posted).toHaveLength(2))
    const [first, second] = h.posted.map((p) => p.file!.name)
    expect(first).not.toBe(second)
    for (const name of [first, second]) expect(name).toMatch(/^[a-z0-9-]+\.txt$/)
    const [firstCard, secondCard] = h.posted.map((p) => p.card.body!)
    expect(firstCard).toContain(first)
    expect(firstCard).not.toContain(second)
    expect(secondCard).toContain(second)
    expect(secondCard).not.toContain(first)
  })

  it('has no Allow button when the file could not be sent, says to open it on the Mac and names no file, and Decline still works', async () => {
    const h = makeHarness({ fileFails: true })
    const id = askIn(h, longAsk())
    await vi.waitFor(() => expect(h.cards.onDiscord('tab-1')).toBe('posted'))
    expect(h.posted).toHaveLength(1)
    const { card } = h.posted[0]
    expect(labelsOf(card)).toEqual([WRITE_DECLINE_LABEL])
    expect(card.footer).toContain('open it on your Mac')
    expect(card.body).toContain('truncated')
    expect(card.body).not.toContain('full-text-')

    await h.cards.press({
      id: 'i-1',
      applicationId: 'app-1',
      token: 't-1',
      type: 3,
      channelId: 'chan-1',
      userId: 'owner-1',
      command: '',
      options: {},
      customId: card.buttons![0].id
    })
    expect(h.answer).toHaveBeenCalledWith(id, false, 'phone')
  })

  it('posts nothing more when the file went out and the card failed, as Discord may have kept that card', async () => {
    const h = makeHarness({ cardFails: true })
    const id = askIn(h, longAsk())
    await vi.waitFor(() => expect(h.cards.onDiscord('tab-1')).toBeUndefined())
    h.cards.checkHeld()
    await new Promise((settled) => setTimeout(settled))
    expect(h.tries.map((file) => !!file)).toEqual([true])
    h.cards.ended(id, { how: 'tab-closed' })
  })

  it('a long text still comes with its file when the card waited for the owner to leave the Mac, and when it is posted again after Discord was off', async () => {
    const h = makeHarness({ cardWanted: false })
    const id = askIn(h, longAsk())
    expect(h.posted).toEqual([])
    h.setWanted(true)
    h.cards.checkHeld()
    await vi.waitFor(() => expect(h.cards.onDiscord('tab-1')).toBe('posted'))

    h.setWanted(false)
    await h.cards.endAll(DISCORD_TURNED_OFF)
    h.setWanted(true)
    h.cards.checkHeld()
    await vi.waitFor(() => expect(h.posted).toHaveLength(2))
    for (const { card, file } of h.posted) {
      expect(file!.data.toString('utf8').endsWith(LONG_BODY)).toBe(true)
      expect(labelsOf(card)).toEqual([WRITE_DECLINE_LABEL, WRITE_ALLOW_LABEL])
    }
    h.cards.ended(id, { how: 'tab-closed' })
  })

  it.each([
    ['ended', 'went out', false],
    ['ended', 'could not be sent', true],
    ['was allowed on the computer', 'went out', false],
    ['was allowed on the computer', 'could not be sent', true]
  ])(
    'shows no buttons for an ask that %s while its file was on the way, when the file then %s',
    async (what, _then, fileFails) => {
      const h = makeHarness({ fileFails })
      const letTheFileGo = h.holdTheFile()
      const id = askIn(h, longAsk())
      h.pending.delete(id)
      if (what === 'ended') h.cards.ended(id, { how: 'timeout' })
      else h.cards.running(id, 'computer')
      letTheFileGo()
      await new Promise((settled) => setTimeout(settled))
      for (const { card } of [...h.posted, ...h.edits]) expect(labelsOf(card)).toEqual([])
    }
  )
})
