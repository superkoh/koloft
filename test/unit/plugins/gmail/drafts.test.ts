import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'
import type { FakeMail, FakeMailbox } from '../../../e2e/helpers/fakeGmail'
import { mailIn, withoutHeader } from '../../../e2e/helpers/fakeMail'
import {
  ADDRESS,
  NOBODY_CAN_SEE,
  SHAPED_BY_WHAT_IS_UNSEEN,
  changesAskedOf,
  expectNothingGoneForGood,
  gmailWith
} from '../../helpers/gmailWorld'

const DRAFT_ID = '1850000000000000001'
const MAIL_ID = '1850000000000000002'
const DANA = 'dana@example.org'
const LEE = 'lee@example.org'
const QUIET = 'quiet@example.org'
const A_MINUTE_MS = 60_000

const DRAFT: FakeMail = {
  id: DRAFT_ID,
  folder: 'drafts',
  from: `Sam <${ADDRESS}>`,
  to: `Dana <${DANA}>`,
  cc: LEE,
  bcc: QUIET,
  subject: 'Offer',
  body: {
    type: 'multipart/mixed',
    parts: [
      { type: 'text/html', text: '<p>Forty <b>boxes</b>.</p>' },
      { type: 'text/csv', filename: 'boxes.csv', text: 'boxes;40\r\n', encoding: 'base64' },
      {
        type: 'image/png',
        filename: 'logo.png',
        disposition: 'inline',
        text: 'png',
        encoding: 'base64'
      }
    ]
  }
}
const MAIL: FakeMail = {
  id: MAIL_ID,
  from: `Dana <${DANA}>`,
  subject: 'Price',
  messageId: '<price@example.org>'
}

const theOnlyDraft = (mailbox: FakeMailbox): string => {
  const drafts = mailbox.idsIn('drafts')
  expect(drafts).toHaveLength(1)
  return drafts[0]
}
const withCrlf = (bytes: Buffer): string =>
  bytes.toString('latin1').replace(/\r?\n/g, '\r\n').trimEnd()

describe('koloft gmail draft', () => {
  it('saves only after Allow, keeps Bcc, sends nothing, and gives an id that send-draft takes', async () => {
    const { koloftGmail, allowing, boxes, folder, fake, mailbox } = await gmailWith([])
    const file = path.join(folder, 'boxes.csv')
    fs.writeFileSync(file, 'boxes;40')
    const args = [
      ...['draft', '--to', DANA, '--bcc', QUIET, '--subject', 'Offer', '--attach', file],
      ...['--', 'Forty boxes.']
    ]
    expect((await koloftGmail(...args)).exit).toBe(1)
    expect(boxes).toHaveLength(1)
    expect(changesAskedOf(mailbox)).toEqual([])

    const saved = await allowing(...args)
    expect(saved.exit).toBe(0)
    expect(saved.box.target).toBe(`To: ${DANA} · Bcc: ${QUIET} · Subject: Offer`)
    expect(saved.box.attachments).toHaveLength(1)
    const id = theOnlyDraft(mailbox)
    expect(saved.text).toContain(id)
    const draft = mailIn(mailbox.bytesOf(id))
    expect(draft.header('Bcc')).toBe(QUIET)
    expect(draft.text.trimEnd()).toBe(saved.box.body.trimEnd())
    expect(draft.files[0].bytes.toString()).toBe('boxes;40')
    expect(fake.smtpCommands).toEqual([])

    expect((await allowing('send-draft', id)).exit).toBe(0)
    expect(fake.sent).toHaveLength(1)
    expect(fake.sent[0].to).toEqual([DANA, QUIET])
    expect(mailbox.state()[id].in).toBe('trash')
    expectNothingGoneForGood(mailbox)
  })

  it('of a reply goes to the sender and stays in the conversation', async () => {
    const { allowing, fake, mailbox } = await gmailWith([MAIL])
    const { exit, box } = await allowing('draft', '--reply', MAIL_ID, '--', 'Fine.')
    expect(exit).toBe(0)
    expect(box.target).toContain(`To: ${DANA}`)
    const draft = mailIn(mailbox.bytesOf(theOnlyDraft(mailbox)))
    expect(draft.header('To')).toBe(DANA)
    expect(draft.header('Subject')).toBe('Re: Price')
    expect(draft.header('In-Reply-To')).toBe('<price@example.org>')
    expect(fake.sent).toEqual([])
  })

  it('is refused before any box when Gmail hides the drafts', async () => {
    const { koloftGmail, boxes, mailbox } = await gmailWith([])
    mailbox.hide('drafts')
    const { exit, text } = await koloftGmail('draft', '--to', DANA, '--subject', 'Hi', '--', 'Hi')
    expect(exit).toBe(1)
    expect(text).toContain('Show in IMAP')
    expect(boxes).toEqual([])
  })

  it('that Gmail does not take is not called saved', async () => {
    const { allowing, mailbox } = await gmailWith([])
    mailbox.atNext('APPEND', 'says no')
    const { exit, text } = await allowing('draft', '--to', DANA, '--subject', 'Hi', '--', 'Hi')
    expect(exit).toBe(1)
    expect(text).toContain('Nothing was saved')
    expect(mailbox.idsIn('drafts')).toEqual([])
    expect(changesAskedOf(mailbox)).toHaveLength(1)
  })

  it.each(['does it and hangs up', 'does it, says BYE and hangs up'] as const)(
    'that Gmail has whole without saying so (%s) may have been saved, and is not saved again',
    async (then) => {
      const { allowing, mailbox } = await gmailWith([])
      mailbox.atNext('APPEND', then)
      const { exit, text } = await allowing('draft', '--to', DANA, '--subject', 'Hi', '--', 'Hi')
      expect(exit).toBe(1)
      expect(text).toContain('may have been saved')
      expect(text).not.toContain('Nothing was')
      theOnlyDraft(mailbox)
      expect(changesAskedOf(mailbox)).toHaveLength(1)
    }
  )
})

describe('koloft gmail send-draft', () => {
  it('shows all recipients, the text and every file, sends the draft itself without Bcc and dated now, then puts it in the trash', async () => {
    const { koloftGmail, allowing, fake, mailbox } = await gmailWith([DRAFT, MAIL])
    const original = mailbox.bytesOf(DRAFT_ID)
    expect((await koloftGmail('send-draft', DRAFT_ID)).exit).toBe(1)
    expect(fake.sent).toEqual([])
    expect(changesAskedOf(mailbox)).toEqual([])

    const { exit, box } = await allowing('send-draft', DRAFT_ID)
    expect(exit).toBe(0)
    expect(box.target).toBe(
      `To: ${DANA} · Cc: ${LEE} · Bcc: ${QUIET} · Sent as: Sam · Subject: Offer`
    )
    expect(box.body).toContain('Forty boxes.')
    expect(box.body).not.toContain('<b>')
    expect(box.attachments!.map((a) => a.split(' (')[0])).toEqual(['boxes.csv', 'logo.png'])
    expect(fake.sent).toHaveLength(1)
    const [{ to, bytes }] = fake.sent
    expect(to).toEqual([DANA, LEE, QUIET])
    const apartFrom = (mail: Buffer, names: string[]): string =>
      withCrlf(names.reduce(withoutHeader, mail))
    const NEW_ONES = ['Date', 'Message-ID']
    expect(apartFrom(bytes, NEW_ONES)).toBe(apartFrom(original, ['Bcc', ...NEW_ONES]))
    const sent = mailIn(bytes)
    for (const name of NEW_ONES) expect(sent.headerNames.filter((n) => n === name)).toEqual([name])
    expect(Math.abs(Date.now() - Date.parse(sent.header('Date')!))).toBeLessThan(A_MINUTE_MS)
    expect(sent.header('Message-ID')).toMatch(/^<[^<>\s@]+@[^<>\s@]+>$/)
    expect(sent.header('Message-ID')).not.toBe(mailIn(original).header('Message-ID'))
    expect(bytes.includes(QUIET)).toBe(false)
    expect(mailbox.state()[DRAFT_ID].in).toBe('trash')
    expect(mailbox.state()[MAIL_ID].in).toBe('mail')
    expectNothingGoneForGood(mailbox)
  })

  it.each([
    [
      'its text changed',
      (m: FakeMailbox) => m.change(DRAFT_ID, { body: { type: 'text/plain', text: 'Fifty boxes.' } })
    ],
    [
      'its hidden recipients changed',
      (m: FakeMailbox) => m.change(DRAFT_ID, { bcc: 'x@junk.example' })
    ],
    ['it went away', (m: FakeMailbox) => m.takeOut(DRAFT_ID)]
  ])('sends nothing when %s while the box was open', async (_, meanwhile) => {
    const { allowingAfter, fake, mailbox } = await gmailWith([DRAFT])
    const { exit, text } = await allowingAfter(() => meanwhile(mailbox), 'send-draft', DRAFT_ID)
    expect(exit).toBe(1)
    expect(text).toContain('Nothing was sent')
    expect(fake.sent).toEqual([])
    expect(mailbox.idsIn('trash')).toEqual([])
  })

  it('names where answers go when that is not the sender', async () => {
    const elsewhere = await gmailWith([{ ...DRAFT, replyTo: `"Sam ${ADDRESS}" <x@junk.example>` }])
    const { box } = await elsewhere.allowing('send-draft', DRAFT_ID)
    expect(box.target).toMatch(/ · Answers go to: x@junk\.example · Subject: Offer$/)
    const toTheSender = await gmailWith([{ ...DRAFT, replyTo: ADDRESS }])
    expect((await toTheSender.allowing('send-draft', DRAFT_ID)).box.target).not.toContain('Answers')
  })

  it('says that it was sent and that the draft is still there when the draft cannot be moved', async () => {
    const { allowing, fake, mailbox } = await gmailWith([DRAFT])
    mailbox.atNext('MOVE', 'says no')
    const { exit, text } = await allowing('send-draft', DRAFT_ID)
    expect(exit).toBe(1)
    expect(fake.sent).toHaveLength(1)
    expect(text).toMatch(/\bsent\b/i)
    expect(text).toMatch(/\bdraft\b/i)
    expect(text).not.toMatch(/Nothing was sent|may have been sent/)
    expect(theOnlyDraft(mailbox)).toBe(DRAFT_ID)
    expectNothingGoneForGood(mailbox)
  })

  it('says that a draft may have been sent when Gmail gives no answer, and does not send it again', async () => {
    const { allowing, fake, mailbox } = await gmailWith([DRAFT])
    fake.atNextWholeMail('takes it and hangs up')
    const { exit, text } = await allowing('send-draft', DRAFT_ID)
    expect(exit).toBe(1)
    expect(text).toContain('may have been sent')
    expect(text).toContain('Sent')
    expect(fake.sent).toHaveLength(1)
    expectNothingGoneForGood(mailbox)
  })

  it('that Gmail refuses for some of its people goes to the trash, and says who got it and who did not', async () => {
    const { allowing, fake, mailbox } = await gmailWith([DRAFT])
    fake.refusesRecipient(LEE)
    const { exit, text } = await allowing('send-draft', DRAFT_ID)
    expect(exit).toBe(1)
    expect(fake.sent.map(({ to }) => to)).toEqual([[DANA, QUIET]])
    expect(text).not.toContain('Nothing was sent')
    const [got, not] = text.split(/\brefused\b/)
    for (const address of [DANA, QUIET]) expect(got).toContain(address)
    expect(got).not.toContain(LEE)
    expect(not).toContain(LEE)
    expect(mailbox.state()[DRAFT_ID].in).toBe('trash')
    expectNothingGoneForGood(mailbox)
  })

  it('leaves a draft that was not sent where it is', async () => {
    const { allowing, fake, mailbox } = await gmailWith([DRAFT])
    fake.atNextWholeMail({ says: '552 5.7.0 Blocked' })
    const { exit, text } = await allowing('send-draft', DRAFT_ID)
    expect(exit).toBe(1)
    expect(text).toContain('Nothing was sent')
    expect(theOnlyDraft(mailbox)).toBe(DRAFT_ID)
  })

  it.each([
    ['a mail that is no draft', MAIL_ID, () => {}],
    ['an id that is not there', '1850000000000000099', () => {}],
    [
      'a draft to nobody',
      DRAFT_ID,
      (m: FakeMailbox) => m.change(DRAFT_ID, { to: undefined, cc: undefined, bcc: undefined })
    ],
    [
      'a draft to an address that the mail would not keep as it is',
      DRAFT_ID,
      (m: FakeMailbox) => m.change(DRAFT_ID, { cc: 'le..e@example.org' })
    ],
    ['a draft the server could not move afterwards', DRAFT_ID, (m: FakeMailbox) => m.cannotMove()]
  ])('refuses %s before any box', async (_, id, before) => {
    const { koloftGmail, boxes, fake, mailbox } = await gmailWith([DRAFT, MAIL])
    before(mailbox)
    expect((await koloftGmail('send-draft', id)).exit).toBe(1)
    expect(boxes).toEqual([])
    expect(fake.sent).toEqual([])
  })
})

describe('a draft that would show the owner less than it sends', () => {
  const says = (more: Partial<FakeMail>, text = 'Forty boxes.'): FakeMail => ({
    ...DRAFT,
    body: { type: 'text/plain', text },
    ...more
  })

  it.each([
    ['its text with a zero-width space', says({}, 'Forty\u200b boxes.')],
    ['its text with a turned part', says({}, 'Pay \u202e002,1\u202c now.')],
    ['its text with a control character', says({}, 'Forty\u0007 boxes.')],
    ...NOBODY_CAN_SEE.map(([what, text]): [string, FakeMail] => [
      `its text with ${what}`,
      says({}, text)
    ]),
    ['its subject with a soft hyphen', says({ subject: 'Of\u00adfer' })],
    ['its subject with a zero-width space', says({ subject: 'Of\u200bfer' })],
    ['its subject with a turned part', says({ subject: 'Offer \u202efdp.exe' })],
    ['the sender’s name with a zero-width space', says({ from: `Sa\u200bm <${ADDRESS}>` })],
    ['the sender’s name with a turned part', says({ from: `\u202emaS <${ADDRESS}>` })],
    [
      'a file’s name with a turned part',
      says({
        body: {
          type: 'multipart/mixed',
          parts: [
            { type: 'text/plain', text: 'Forty boxes.' },
            {
              type: 'application/pdf',
              filename: 'offer\u202efdp.exe',
              text: 'x',
              encoding: 'base64'
            }
          ]
        }
      })
    ]
  ])('is refused before any box: %s', async (_, draft) => {
    const { koloftGmail, boxes, fake, mailbox } = await gmailWith([draft])
    const { exit, text } = await koloftGmail('send-draft', DRAFT_ID)
    expect(exit).toBe(1)
    expect(text).toContain('Nothing was sent')
    expect(boxes).toEqual([])
    expect(fake.smtpCommands).toEqual([])
    expect(theOnlyDraft(mailbox)).toBe(DRAFT_ID)
  })

  it('is not one where the unseen gives an emoji or a letter its shape', async () => {
    const shaped = SHAPED_BY_WHAT_IS_UNSEEN
    const { allowing, fake } = await gmailWith([
      says({ subject: `Offer ${shaped}`, from: `Sam ${shaped} <${ADDRESS}>` }, `Hi ${shaped}`)
    ])
    const { exit, box } = await allowing('send-draft', DRAFT_ID)
    expect(exit).toBe(0)
    expect(box.body).toContain(shaped)
    expect(mailIn(fake.sent[0].bytes).text).toContain(shaped)
  })
})

describe('an HTML draft', () => {
  const saying = (html: string): FakeMail => ({
    ...DRAFT,
    body: { type: 'text/html', text: `<p>Forty boxes.</p>${html}` }
  })

  it.each([
    ['<noscript>Pay twice.</noscript>'],
    ['<template>Pay twice.</template>'],
    ['<title>Pay twice.</title>'],
    ['<style>p::after { content: " Pay twice." }</style>'],
    ['<!--[if mso]><p>Pay twice.</p><![endif]-->'],
    ['<![CDATA[Pay twice.]]>'],
    ['<!--Pay $40.-->'],
    ['<!--p{color:red}-->'],
    [`<ul style="list-style: '$9 '"><li>boxes</li></ul>`],
    ['<div style="display: flex"><b style="order: 2">40</b><b>1</b></div>'],
    ['<b style="position: absolute; left: 0">40</b><b>1</b>'],
    ['<b style="position: fixed; left: 0">40</b><b>1</b>'],
    ['<b style="position: relative; left: 9em">40</b><b>1</b>'],
    ['<ol start="40"><li>boxes</li></ol>'],
    ['<ol style="counter-reset: list-item 39"><li>boxes</li></ol>'],
    ['<div style="display: flex"><b style="-webkit-order: 2">40</b><b>1</b></div>'],
    ['<div style="display: -webkit-box; -webkit-box-direction: reverse"><b>40</b><b>1</b></div>'],
    ['<ol reversed><li>one</li><li>two</li></ol>'],
    ['<ol><li value="40">boxes</li></ol>'],
    ['<span style="display:none;display:block">-</span>5'],
    ['<span style="display:none;display:block">$!</span>5'],
    ['<form action="https://junk.example"><input value="Pay twice."></form>'],
    ['<input value="Pay twice.">'],
    ['<button>Pay twice.</button>'],
    ['<textarea>Pay twice.</textarea>'],
    ['<iframe src="https://junk.example"></iframe>'],
    ['<svg><text>Pay twice.</text></svg>'],
    ['<video src="https://junk.example/v.mp4"></video>'],
    ['<object data="https://junk.example"></object>'],
    ['<table background="https://junk.example/p.png"><tr><td>x</td></tr></table>'],
    ['<div style="background-image: URL(https://junk.example/p.png)">x</div>'],
    ['<div style="background: u\\72l(https://junk.example/p.png)">x</div>'],
    ['<bdo dir="rtl">002,1$</bdo>'],
    ['<span style="unicode-bidi: bidi-override; direction: rtl">002,1$</span>'],
    ['<span style="transform: scaleX(-1)">002,1$</span>'],
    ['<s>$40</s> $30'],
    ['<del>$40</del> $30'],
    ['<span style="text-decoration: line-through">$40</span> $30'],
    ['<base href="https://junk.example/"><a href="/x">here</a>'],
    ['<area href="https://junk.example" alt="x">'],
    ['<meta http-equiv="refresh" content="0; url=https://junk.example">'],
    ['<link rel="stylesheet" href="https://junk.example/x.css">'],
    ['<frame src="https://junk.example">'],
    [
      '<picture><source srcset="https://junk.example/p.png"><img src="https://pic.example/l.png"></picture>'
    ],
    ['<img src="https://pic.example/l.png" srcset="https://junk.example/p.png 2x">'],
    ['<img alt="Our logo" src="data:image/png;base64,iVBORw0KGgo=">'],
    ['<div style="display: flex; flex-direction: row-reverse"><b>40</b><b>1</b></div>'],
    [
      '<a href="https://shop.example/x">Shop<table><tr><td><a href="https://junk.example/x">here</a></td></tr></table></a>'
    ]
  ])('is refused before any box when it holds what words cannot tell: %s', async (html) => {
    const { koloftGmail, boxes, fake, mailbox } = await gmailWith([saying(html)])
    const { exit, text } = await koloftGmail('send-draft', DRAFT_ID)
    expect(exit).toBe(1)
    expect(text).toContain('Nothing was sent')
    expect(boxes).toEqual([])
    expect(fake.smtpCommands).toEqual([])
    expect(theOnlyDraft(mailbox)).toBe(DRAFT_ID)
  })

  it('as Gmail and common mail programs write it opens the box and is sent', async () => {
    const html = [
      '<html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"></head><body><!--StartFragment-->',
      '<div dir="ltr">Forty <b>boxes</b>.<br><a href="https://shop.example/x">Our shop</a>',
      '<ul><li>Red</li></ul><ol start="1"><li>Blue</li></ol><div dir="rtl">שלום</div><img src="cid:logo" alt="Our logo"></div>',
      '<div class="gmail_quote"><blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">How many?</blockquote></div>',
      '<div style="display:flex;justify-content:center;width:fit-content"><span style="text-transform:none;background-image:initial">Pasted.</span></div>',
      '<section><dl><dt><label><tt>Typed.</tt></label></dt></dl></section>',
      '</body></html>'
    ].join('\r\n')
    const { allowing, fake } = await gmailWith([
      { ...DRAFT, body: { type: 'text/html', text: html, encoding: 'base64' } }
    ])
    const { exit, box } = await allowing('send-draft', DRAFT_ID)
    expect(exit).toBe(0)
    for (const told of [
      'Forty boxes.',
      'https://shop.example/x',
      'Red',
      'Blue',
      'שלום',
      'How many?',
      'Pasted.',
      'Typed.'
    ])
      expect(box.body).toContain(told)
    expect(box.body).toContain('[picture Our logo cid:logo]')
    expect(fake.sent).toHaveLength(1)
  })

  const WITH_ADDRESSES =
    '<style></style><img alt="Our logo" src="https://pic.example/l.png"><p><a href="https://shop.example/x">here</a> and <a href="//evil.example/x">there</a></p>'

  it('shows where each picture and each link comes from', async () => {
    const { allowing } = await gmailWith([saying(WITH_ADDRESSES)])
    const { exit, box } = await allowing('send-draft', DRAFT_ID)
    expect(exit).toBe(0)
    expect(box.body).toContain('Forty boxes.')
    expect(box.body).toContain('[picture Our logo https://pic.example/l.png]')
    expect(box.body).toMatch(/here \(https:\/\/shop\.example\/x\)/)
    expect(box.body).toMatch(/there \(\/\/evil\.example\/x\)/)
  })

  it('is a matter of sending only: reading such a mail goes on as before', async () => {
    const { koloftGmail } = await gmailWith([
      { ...saying(`<style>p { color: red }</style>${WITH_ADDRESSES}`), folder: 'mail' }
    ])
    const { exit, text } = await koloftGmail('read', DRAFT_ID)
    expect(exit).toBe(0)
    expect(text).toContain('Forty boxes.')
    expect(text).toContain('Our logo')
    expect(text).not.toMatch(/pic\.example|evil\.example|left out/)
  })
})

describe('a draft with a plain and an HTML version', () => {
  const SHOP = 'https://shop.example/boxes'
  const HTML = `<p>Forty <b>boxes</b> from <a href="${SHOP}">our shop</a>.</p><p>Sam</p>`
  const inTwoVersions = (plain: string, html = HTML): FakeMail => ({
    ...DRAFT,
    body: {
      type: 'multipart/alternative',
      parts: [
        { type: 'text/plain', text: plain },
        { type: 'text/html', text: html, encoding: 'quoted-printable' }
      ]
    }
  })
  const timesIn = (text: string, words: string): number => text.split(words).length - 1

  it.each([
    ['bold and a link', `Forty *boxes* from our shop <${SHOP}>.\r\n\r\nSam\r\n`, HTML],
    [
      'a quote',
      `Forty boxes from our shop.\r\n\r\n> Is that\r\n> fine?\r\n>> Yes.`,
      '<p>Forty boxes from our shop.</p><blockquote>Is that fine?<blockquote>Yes.</blockquote></blockquote>'
    ]
  ])('that say the same shows the text once: %s', async (_, plain, html) => {
    const { allowing, fake } = await gmailWith([inTwoVersions(plain, html)])
    const { exit, box } = await allowing('send-draft', DRAFT_ID)
    expect(exit).toBe(0)
    expect(timesIn(box.body, 'Forty')).toBe(1)
    expect(timesIn(box.body, 'our shop')).toBe(1)
    expect(fake.sent).toHaveLength(1)
  })

  it.each([
    ['another number', `Fifty *boxes* from our shop <${SHOP}>.\r\n\r\nSam`, 'Fifty'],
    [
      'more text',
      `Forty *boxes* from our shop <${SHOP}>.\r\n\r\nSam\r\nPay to account 77.`,
      'Pay to account 77.'
    ],
    [
      'another link',
      'Forty *boxes* from our shop <https://junk.example/pay>.\r\n\r\nSam',
      'https://junk.example/pay'
    ]
  ])('that differ by %s shows both', async (_, plain, onlyInPlain) => {
    const { allowing } = await gmailWith([inTwoVersions(plain)])
    const { box } = await allowing('send-draft', DRAFT_ID)
    expect(box.body).toContain(onlyInPlain)
    expect(timesIn(box.body, 'our shop')).toBe(2)
  })

  it.each([
    ['the currency', 'The price is $40 a box.', 'The price is €40 a box.'],
    ['a minus', 'The change is -5 boxes.', 'The change is 5 boxes.'],
    ['where the decimal point is', 'It weighs 1.25 kg.', 'It weighs 12.5 kg.'],
    ['brackets, as for a loss', 'The result is (500).', 'The result is 500.'],
    ['less or more', 'Only if < 10 boxes.', 'Only if > 10 boxes.']
  ])('that differ only in %s shows both', async (_, plain, html) => {
    const { allowing } = await gmailWith([
      inTwoVersions(plain, `<p>${html.replaceAll('>', '&gt;')}</p>`)
    ])
    const { box } = await allowing('send-draft', DRAFT_ID)
    expect(box.body).toContain(plain)
    expect(box.body).toContain(html)
  })
})

describe('how many one mail can go to', () => {
  const MOST = 100
  const people = (n: number, group: string): string[] =>
    Array.from({ length: n }, (_, i) => `${group}${i}@example.org`)
  const groupsOf = (all: number): { to: string[]; cc: string[]; bcc: string[] } => ({
    to: people(all - 60, 'to'),
    cc: people(30, 'cc'),
    bcc: people(30, 'bcc')
  })
  const flagsFor = (all: number): string[] =>
    Object.entries(groupsOf(all)).flatMap(([group, them]) => [`--${group}`, them.join(',')])
  const draftFor = (all: number): FakeMail => {
    const { to, cc, bcc } = groupsOf(all)
    return { ...DRAFT, to: to.join(', '), cc: cc.join(', '), bcc: bcc.join(', ') }
  }
  const REST = ['--subject', 'Offer', '--', 'Forty boxes.']

  it.each([
    ['send', (all: number) => ['send', ...flagsFor(all), ...REST]],
    ['draft', (all: number) => ['draft', ...flagsFor(all), ...REST]],
    ['send-draft', () => ['send-draft', DRAFT_ID]]
  ])('%s takes 100 in To, Cc and Bcc together, and refuses 101 before any box', async (_, args) => {
    const tooMany = await gmailWith([draftFor(MOST + 1)])
    const refused = await tooMany.koloftGmail(...args(MOST + 1))
    expect(refused.exit).not.toBe(0)
    expect(refused.text).toContain('100')
    expect(tooMany.boxes).toEqual([])
    expect(tooMany.fake.smtpCommands).toEqual([])
    expect(changesAskedOf(tooMany.mailbox)).toEqual([])

    const { allowing, fake } = await gmailWith([draftFor(MOST)])
    expect((await allowing(...args(MOST))).exit).toBe(0)
    for (const { to } of fake.sent) expect(to).toHaveLength(MOST)
  })
})
