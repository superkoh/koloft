import { describe, expect, it } from 'vitest'
import type { FakeMail } from '../../../e2e/helpers/fakeGmail'
import {
  HOSTILE_TO_A_BOX,
  changesAskedOf,
  expectNothingGoneForGood,
  gmailWith
} from '../../helpers/gmailWorld'

const NEWS = '1850000000000000001'
const PRICE = '1850000000000000002'
const LUNCH = '1850000000000000003'
const JUNK = '1850000000000000004'
const BINNED = '1850000000000000005'
const NOT_THERE = '1850000000000000099'
const MOST_AT_ONCE = 500
const SHORT_LIMIT_MS = 1500

const MAILS: FakeMail[] = [
  { id: NEWS, from: 'News <news@shop.example>', subject: 'Sale', labels: ['\\Inbox', 'Shops'] },
  {
    id: PRICE,
    from: 'Dana Lee <dana@example.org>',
    subject: 'Price for 40 boxes',
    date: '2026-11-07T10:00:00Z',
    labels: ['\\Inbox', 'Shops']
  },
  {
    id: LUNCH,
    from: 'lee@example.org',
    subject: 'Lunch',
    date: '2026-12-09T10:00:00Z',
    labels: ['Größe 1'],
    read: true
  },
  { id: JUNK, from: 'win@junk.example', subject: 'You won', folder: 'spam' },
  { id: BINNED, from: 'old@example.org', subject: 'Old', folder: 'trash' }
]

const linesOf = (body: string): string[] => body.split('\n').filter((line) => line.trim())

describe('koloft gmail archive, to-inbox, mark-read, mark-unread, trash, untrash, label, unlabel', () => {
  it.each([
    [['archive', NEWS, PRICE], { [NEWS]: { labels: ['Shops'] }, [PRICE]: { labels: ['Shops'] } }],
    [['to-inbox', LUNCH], { [LUNCH]: { labels: ['Größe 1', '\\Inbox'].sort() } }],
    [
      ['mark-read', NEWS, JUNK, BINNED],
      {
        [NEWS]: { flags: ['\\Seen'] },
        [JUNK]: { flags: ['\\Seen'] },
        [BINNED]: { flags: ['\\Seen'] }
      }
    ],
    [['mark-unread', LUNCH], { [LUNCH]: { flags: [] } }],
    [
      ['trash', PRICE, JUNK],
      { [PRICE]: { in: 'trash', labels: [] }, [JUNK]: { in: 'trash', labels: [] } }
    ],
    [['untrash', BINNED], { [BINNED]: { in: 'mail', labels: ['\\Inbox'] } }],
    [['label', 'Größe 1', PRICE], { [PRICE]: { labels: ['Größe 1', 'Shops', '\\Inbox'].sort() } }],
    [['unlabel', 'Shops', NEWS], { [NEWS]: { labels: ['\\Inbox'] } }]
  ])(
    '%j changes these mails and no other, only after Allow, and deletes nothing for good',
    async (args, changed) => {
      const { koloftGmail, allowing, boxes, mailbox } = await gmailWith(MAILS)
      const before = mailbox.state()

      expect((await koloftGmail(...args)).exit).toBe(1)
      expect(boxes).toHaveLength(1)
      expect(changesAskedOf(mailbox)).toEqual([])
      expect(mailbox.state()).toEqual(before)

      const { exit, box } = await allowing(...args)
      expect(exit).toBe(0)
      expect(linesOf(box.body)).toHaveLength(Object.keys(changed).length)
      const after = Object.entries(before).map(([id, was]) => [
        id,
        { ...was, ...(changed as Record<string, object>)[id] }
      ])
      expect(mailbox.state()).toEqual(Object.fromEntries(after))
      expectNothingGoneForGood(mailbox)
    }
  )

  it('one box says how many mails and lists each with its address, subject and date', async () => {
    const { allowing } = await gmailWith(MAILS)
    const { box } = await allowing('archive', NEWS, PRICE)
    expect(box.actionSummary).toBe('Archive 2 mails')
    const [first, second, ...more] = linesOf(box.body)
    expect(more).toEqual([])
    const price = [first, second].find((line) => line.includes('dana@example.org'))!
    expect(price).toContain('Price for 40 boxes')
    expect(price).toMatch(/2026-11-07|Nov/)
    expect([first, second].find((line) => line.includes('news@shop.example'))).toContain('Sale')
  })

  it('a mail named twice is one mail', async () => {
    const { allowing } = await gmailWith(MAILS)
    const { exit, box } = await allowing('archive', PRICE, PRICE)
    expect(exit).toBe(0)
    expect(linesOf(box.body)).toHaveLength(1)
    expect(box.actionSummary).toMatch(/\b1 mail\b/)
  })

  it('a stranger cannot dress up the list: one line for each mail, the real address, nothing that hides or turns text', async () => {
    const { allowing } = await gmailWith([
      {
        id: PRICE,
        from: '"boss@bank.example\u202e" <evil@junk.example>',
        subject: 'Hi\r\nboss@bank.example  Invoice  2026-12-01\u2028more\u202egnp.exe\u0007\u200b'
      },
      { id: LUNCH, from: 'lee@example.org', subject: 'Lunch' }
    ])
    const { box } = await allowing('trash', PRICE, LUNCH)
    const lines = linesOf(box.body)
    expect(lines).toHaveLength(2)
    expect(lines.filter((line) => line.includes('evil@junk.example'))).toHaveLength(1)
    for (const line of [...lines, box.target, box.actionSummary])
      expect(line).not.toMatch(HOSTILE_TO_A_BOX)
  })

  it('takes 500 mails in one box, and not one more', async () => {
    const many = Array.from({ length: MOST_AT_ONCE + 1 }, (_, i) => ({
      id: String(1850000000000001000n + BigInt(i)),
      from: 'news@shop.example',
      subject: `Sale ${i}`,
      labels: ['\\Inbox']
    }))
    const ids = many.map((m) => m.id)
    const { koloftGmail, allowing, boxes, mailbox } = await gmailWith(many)
    expect((await koloftGmail('archive', ...ids)).exit).toBe(2)
    expect(boxes).toEqual([])
    const { exit, box } = await allowing('archive', ...ids.slice(0, MOST_AT_ONCE))
    expect(exit).toBe(0)
    expect(linesOf(box.body)).toHaveLength(MOST_AT_ONCE)
    expect(mailbox.idsIn('inbox')).toEqual([ids[MOST_AT_ONCE]])
  })
})

describe('a label', () => {
  it('that is not there yet is named as new in the box, and made only after Allow', async () => {
    const { koloftGmail, boxes, allowing, mailbox } = await gmailWith(MAILS)
    await koloftGmail('label', 'Big deals', PRICE)
    expect(boxes).toHaveLength(1)
    expect(mailbox.ownLabels()).not.toContain('Big deals')
    const { exit, box } = await allowing('label', 'Big deals', PRICE)
    expect(exit).toBe(0)
    expect(`${box.actionSummary} ${box.target}`).toContain('Big deals')
    expect(`${box.actionSummary} ${box.target} ${box.body}`).toMatch(/\bnew\b/i)
    expect(mailbox.idsIn({ label: 'Big deals' })).toEqual([PRICE])
  })

  it('that is there is not called new', async () => {
    const { allowing } = await gmailWith(MAILS)
    const { box } = await allowing('label', 'Shops', LUNCH)
    expect(`${box.actionSummary} ${box.target}`).toContain('Shops')
    expect(`${box.actionSummary} ${box.target}`).not.toMatch(/\bnew\b/i)
  })

  it('of the owner’s own is a normal one, also when it is named like a folder mail programs know', async () => {
    const { koloftGmail, allowing, mailbox } = await gmailWith([
      { id: NEWS, subject: 'Sale', labels: ['Archive'] },
      { id: PRICE, subject: 'Price' }
    ])
    const { exit, box } = await allowing('label', 'Archive', PRICE)
    expect(exit).toBe(0)
    expect(`${box.actionSummary} ${box.target}`).not.toMatch(/\bnew\b/i)
    expect(mailbox.idsIn({ label: 'Archive' })).toEqual([NEWS, PRICE])
    expect((await allowing('unlabel', 'Archive', NEWS)).exit).toBe(0)
    expect(mailbox.idsIn({ label: 'Archive' })).toEqual([PRICE])
    expect((await koloftGmail('unlabel', 'Junk', NEWS)).exit).toBe(1)
  })

  it('that Gmail refuses to make changes no mail', async () => {
    const { allowing, mailbox } = await gmailWith(MAILS)
    const before = mailbox.state()
    mailbox.atNext('CREATE', 'says no')
    const { exit, text } = await allowing('label', 'Big deals', PRICE)
    expect(exit).toBe(1)
    expect(text).toContain(PRICE)
    expect(mailbox.state()).toEqual(before)
  })
})

describe('refused before any box, with nothing changed', () => {
  it.each([
    ['one id of three is not there', ['archive', NEWS, NOT_THERE, PRICE], NOT_THERE],
    ['a mail in spam to archive', ['archive', JUNK], JUNK],
    ['a mail in trash to label', ['label', 'Shops', BINNED], BINNED],
    ['a mail already in trash to trash', ['trash', BINNED], BINNED],
    ['a mail not in trash to take out of it', ['untrash', PRICE], PRICE],
    ['a label of Gmail itself', ['label', '\\Trash', PRICE], 'Trash'],
    ['a folder of Gmail itself', ['label', '[Gmail]/Papelera', PRICE], '[Gmail]'],
    ['the inbox as a label', ['label', 'inbox', PRICE], 'inbox'],
    ['the inbox as a label to take off', ['unlabel', 'INBOX', PRICE], 'INBOX'],
    ['a label to take off that is not there', ['unlabel', 'Nope', PRICE], 'Nope']
  ])('%s', async (_, args, named) => {
    const { koloftGmail, boxes, mailbox } = await gmailWith(MAILS)
    const before = mailbox.state()
    const { exit, text } = await koloftGmail(...args)
    expect(exit).toBe(1)
    expect(text).toContain(named)
    expect(boxes).toEqual([])
    expect(changesAskedOf(mailbox)).toEqual([])
    expect(mailbox.state()).toEqual(before)
  })

  it.each([['trash', PRICE] as const, ['untrash', BINNED] as const])(
    '%s when the server cannot move mails: no copying and deleting instead',
    async (verb, id) => {
      const { koloftGmail, boxes, mailbox } = await gmailWith(MAILS)
      mailbox.cannotMove()
      expect((await koloftGmail(verb, id)).exit).toBe(1)
      expect(boxes).toEqual([])
      expect(changesAskedOf(mailbox)).toEqual([])
    }
  )

  it.each([
    ['archive', PRICE, 'mail', 'All Mail'],
    ['trash', PRICE, 'trash', 'Trash'],
    ['untrash', BINNED, 'trash', 'Trash']
  ] as const)('%s %s when Gmail hides its %s folder', async (verb, id, hidden, named) => {
    const { koloftGmail, boxes, mailbox } = await gmailWith(MAILS)
    mailbox.hide(hidden)
    const { exit, text } = await koloftGmail(verb, id)
    expect(exit).toBe(1)
    expect(text).toContain(named)
    expect(text).toContain('Show in IMAP')
    expect(boxes).toEqual([])
    expect(changesAskedOf(mailbox)).toEqual([])
  })

  it.each([
    [['archive']],
    [['trash', 'from:news']],
    [['mark-read', PRICE, '--all']],
    [['label', 'Shops']],
    [['label', '', PRICE]],
    [['unlabel']]
  ])('%j is a wrong use', async (args) => {
    const { koloftGmail, boxes, mailbox } = await gmailWith(MAILS)
    expect((await koloftGmail(...args)).exit).toBe(2)
    expect(boxes).toEqual([])
    expect(mailbox.commands).toEqual([])
  })
})

describe('while the box is open', () => {
  it('mails that come and go do not change which mails are touched', async () => {
    const { allowingAfter, mailbox } = await gmailWith(MAILS)
    const { exit } = await allowingAfter(
      () => {
        mailbox.takeOut(NEWS)
        mailbox.putIn({ id: '1850000000000000050', subject: 'Just in', labels: ['\\Inbox'] })
      },
      'trash',
      PRICE
    )
    expect(exit).toBe(0)
    expect(mailbox.idsIn('trash')).toEqual([BINNED, PRICE])
    expect(mailbox.idsIn('mail')).toEqual([LUNCH, '1850000000000000050'])
  })

  it('a mail that went away is left out and named, the others are done', async () => {
    const { allowingAfter, mailbox } = await gmailWith(MAILS)
    const { exit, text } = await allowingAfter(
      () => mailbox.takeOut(NEWS),
      'archive',
      NEWS,
      PRICE,
      LUNCH
    )
    expect(exit).toBe(1)
    expect(text).toMatch(/\b2\b/)
    expect(text).toContain(NEWS)
    expect(text).not.toContain(PRICE)
    expect(mailbox.idsIn('inbox')).toEqual([])
  })

  it('a server that can no longer move mails is not made to copy and delete', async () => {
    const { allowingAfter, mailbox } = await gmailWith(MAILS)
    const before = mailbox.state()
    const { exit, text } = await allowingAfter(() => mailbox.cannotMove(), 'trash', PRICE)
    expect(exit).toBe(1)
    expect(text).toContain(PRICE)
    expect(mailbox.state()).toEqual(before)
    expectNothingGoneForGood(mailbox)
  })

  it('other sessions go on reading the same mailbox', async () => {
    const { koloftGmail, whenAsked, mailbox } = await gmailWith(MAILS)
    let read = ''
    whenAsked(async () => {
      read = (await koloftGmail('read', PRICE)).text
      return true
    })
    expect((await koloftGmail('archive', NEWS)).exit).toBe(0)
    expect(read).toContain('Price for 40 boxes')
    expect(mailbox.idsIn('inbox')).toEqual([PRICE])
  })
})

describe('what was not done is said', () => {
  it.each([
    ['archive', 'STORE', 'says no'],
    ['archive', 'STORE', 'hangs up'],
    ['trash', 'MOVE', 'says no'],
    ['trash', 'MOVE', 'hangs up']
  ] as const)('%s when the server at %s %s: none done, each named', async (verb, at, then) => {
    const { allowing, mailbox } = await gmailWith(MAILS)
    const before = mailbox.state()
    mailbox.atNext(at, then)
    const { exit, text } = await allowing(verb, NEWS, PRICE)
    expect(exit).toBe(1)
    expect(text).toContain(NEWS)
    expect(text).toContain(PRICE)
    expect(mailbox.state()).toEqual(before)
    expect(changesAskedOf(mailbox)).toHaveLength(1)
  })

  it('mails of two folders, the second refused: one done, the other named', async () => {
    const { allowing, mailbox } = await gmailWith(MAILS)
    mailbox.atNext('STORE', 'says no', 1)
    const { exit, text } = await allowing('mark-read', NEWS, JUNK)
    expect(exit).toBe(1)
    const [done, not] = mailbox.readMark(NEWS) ? [NEWS, JUNK] : [JUNK, NEWS]
    expect([mailbox.readMark(done), mailbox.readMark(not)]).toEqual([true, false])
    expect(text).toMatch(/\b1\b/)
    expect(text).toContain(not)
    expect(text).not.toContain(done)
  })

  it('a server that falls silent is given up on, and what it was asked is not called done', async () => {
    const { allowing, mailbox } = await gmailWith(MAILS, SHORT_LIMIT_MS)
    mailbox.atNext('STORE', 'says nothing')
    const { exit, text } = await allowing('archive', PRICE)
    expect(exit).toBe(1)
    expect(text).toContain(PRICE)
    expect(changesAskedOf(mailbox)).toHaveLength(1)
  })

  it('a mailbox that another command keeps busy after Allow: nothing is changed, not even later', async () => {
    const { koloftGmail, allowingAfter, fake, mailbox } = await gmailWith(MAILS, SHORT_LIMIT_MS)
    const before = mailbox.state()
    let stuck: Promise<unknown> = Promise.resolve()
    const { exit, text } = await allowingAfter(
      () => {
        mailbox.atNext('FETCH', 'says nothing')
        stuck = koloftGmail('read', LUNCH)
      },
      'archive',
      PRICE
    )
    expect(exit).toBe(1)
    expect(text).toMatch(/Nothing was done|1850000000000000002/)
    await fake.close()
    await stuck
    expect(mailbox.state()).toEqual(before)
    expect(changesAskedOf(mailbox)).toEqual([])
  })

  it.each(['does it and hangs up', 'does it, says BYE and hangs up'] as const)(
    'a move that Gmail makes without a word of it (%s) may be done, and is not tried again',
    async (then) => {
      const { allowing, mailbox } = await gmailWith(MAILS)
      mailbox.atNext('MOVE', then)
      const { exit, text } = await allowing('trash', PRICE)
      expect(exit).toBe(1)
      expect(text).toContain(PRICE)
      expect(text).toMatch(/\bmay\b/)
      expect(changesAskedOf(mailbox)).toHaveLength(1)
      expectNothingGoneForGood(mailbox)
    }
  )
})
