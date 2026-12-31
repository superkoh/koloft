import { describe, expect, it } from 'vitest'
import type { FakeMailbox, FakeMailState } from '../../../e2e/helpers/fakeGmail'
import { ADDRESS } from '../../helpers/gmailWorld'
import {
  DANA,
  HOME_ADDRESS,
  IN_BETWEEN,
  NOTHING_NEEDED,
  gmailInbox,
  sessionJob,
  timePasses,
  type GmailInbox
} from '../../helpers/gmailInbox'
import { DAY, HOUR } from '../../helpers/inboxLine'

const ASKED = 'Can you send 40 boxes by Friday?'

async function aCardThatWaits(): Promise<{
  inbox: GmailInbox
  mailbox: FakeMailbox & { accountId: string }
  id: string
}> {
  let id = ''
  const { inbox, mailbox } = await gmailInbox({
    before: (inbox, mailbox) => {
      inbox.aiSays('Price', sessionJob('Answer Dana'))
      id = inbox.theyWrite(mailbox, ASKED, { ago: HOUR })
    }
  })
  expect(inbox.buttonsOnTheCard()).toEqual(['Answer Dana'])
  return { inbox, mailbox, id }
}

describe.each(IN_BETWEEN)('%s', (when) => {
  it('the owner answered and nothing is owed: the card goes to Done as "You answered it", and is back when they write again and something is needed', async () => {
    const { inbox, mailbox } = await aCardThatWaits()
    const { id } = inbox.card()
    inbox.aiSays('Price', NOTHING_NEEDED)
    await inbox.happens(when, () => inbox.theOwnerWrites(mailbox, 'They left this morning.'))
    expect(inbox.waitingTitles()).toEqual([])
    expect(inbox.done()).toEqual([{ title: 'Price', status: 'You answered it' }])

    await inbox.happens(when, () => inbox.theyWrite(mailbox, 'Thanks!'))
    expect(inbox.waitingTitles()).toEqual([])
    expect(inbox.done()).toHaveLength(1)

    inbox.aiSays('Price', sessionJob('Send the invoice'))
    await inbox.happens(when, () => inbox.theyWrite(mailbox, 'Where is the invoice?'))
    expect(inbox.card().id).toBe(id)
    expect(inbox.buttonsOnTheCard()).toEqual(['Send the invoice'])
    expect(inbox.done()).toEqual([])
  })

  it.each<[string, string[]]>([
    ['a draft', []],
    ['a draft that is in the inbox too', ['\\Inbox']]
  ])(
    'the owner only wrote %s: the card does not move and the AI is not asked again',
    async (_, labels) => {
      const { inbox, mailbox } = await aCardThatWaits()
      const before = structuredClone(inbox.card())
      const asked = inbox.timesAsked()
      inbox.aiSays('Price', NOTHING_NEEDED)
      for (const text of ['Hello Dana, I', 'Hello Dana, I think we can'])
        await inbox.happens(when, () =>
          inbox.theOwnerWrites(mailbox, text, { folder: 'drafts', labels })
        )
      expect(inbox.card()).toEqual(before)
      expect(inbox.timesAsked()).toBe(asked)
    }
  )

  it('the owner answered with a promise: the card stays, with the new reason and the new button', async () => {
    const { inbox, mailbox } = await aCardThatWaits()
    const { id } = inbox.card()
    inbox.aiSays('Price', sessionJob('Send the price list'))
    await inbox.happens(when, () => inbox.theOwnerWrites(mailbox, 'I will send you the prices.'))
    expect(inbox.card().id).toBe(id)
    expect(inbox.buttonsOnTheCard()).toEqual(['Send the price list'])
    expect(inbox.wordsOnTheCard()).toContain('the reason for Send the price list')
    expect(inbox.wordsOnTheCard()).not.toContain('the reason for Answer Dana')
    expect(inbox.done()).toEqual([])
  })

  it.each<[string, Partial<FakeMailState> | 'gone for good']>([
    ['archived, or snoozed', { labels: [] }],
    ['deleted', { in: 'trash', labels: [] }],
    ['deleted for good', 'gone for good'],
    ['marked as spam', { in: 'spam', labels: [] }]
  ])(
    'the mail is %s: the card goes to Done as "No longer in your inbox", and is back when a new mail brings it back',
    async (_, state) => {
      const { inbox, mailbox, id } = await aCardThatWaits()
      await inbox.happens(when, () =>
        state === 'gone for good' ? mailbox.takeOut(id) : mailbox.nowIs(id, state)
      )
      expect(inbox.waitingTitles()).toEqual([])
      expect(inbox.done()).toEqual([{ title: 'Price', status: 'No longer in your inbox' }])
      await inbox.nextLook()
      expect(inbox.waitingTitles()).toEqual([])

      await inbox.happens(when, () => inbox.theyWrite(mailbox, 'Any news about the boxes?'))
      expect(inbox.wordsOnTheCard()).toContain('Any news about the boxes?')
      expect(inbox.done()).toEqual([])
    }
  )

  it('the owner answered with a promise and then archived the mail: the card goes to Done as "No longer in your inbox"', async () => {
    const { inbox, mailbox, id } = await aCardThatWaits()
    await inbox.happens(when, () => inbox.theOwnerWrites(mailbox, 'I will send you the prices.'))
    await inbox.happens(when, () => mailbox.nowIs(id, { labels: [] }))
    expect(inbox.waitingTitles()).toEqual([])
    expect(inbox.done()).toEqual([{ title: 'Price', status: 'No longer in your inbox' }])
  })

  it.each<[string, Partial<FakeMailState>]>([
    ['archived', { labels: [] }],
    ['deleted', { in: 'trash', labels: [] }]
  ])(
    'the new mail is %s and one of 90 days ago stays in the inbox: the card goes to Done as "No longer in your inbox"',
    async (_, state) => {
      const { inbox, mailbox, id } = await aCardThatWaits()
      inbox.theyWrite(mailbox, 'Hello', { ago: 90 * DAY })
      await inbox.happens(when, () => mailbox.nowIs(id, state))
      expect(inbox.waitingTitles()).toEqual([])
      expect(inbox.done()).toEqual([{ title: 'Price', status: 'No longer in your inbox' }])
    }
  )

  it('one of two mails is archived: the card stays', async () => {
    const { inbox, mailbox, id } = await aCardThatWaits()
    await inbox.happens(when, () => inbox.theyWrite(mailbox, 'Or 50?'))
    await inbox.happens(when, () => mailbox.nowIs(id, { labels: [] }))
    expect(inbox.waitingTitles()).toEqual(['Price'])
  })

  it('they say never mind: the card goes to Done as "Nothing left to do"', async () => {
    const { inbox, mailbox } = await aCardThatWaits()
    inbox.aiSays('Price', NOTHING_NEEDED)
    await inbox.happens(when, () => inbox.theyWrite(mailbox, 'Never mind, we found some.'))
    expect(inbox.waitingTitles()).toEqual([])
    expect(inbox.done()).toEqual([{ title: 'Price', status: 'Nothing left to do' }])
  })

  it.each<[string, string[], (inbox: GmailInbox, mailbox: FakeMailbox, id: string) => unknown]>([
    ['is still in the inbox and open: the card is back', ['Price'], () => {}],
    [
      'was answered in the session and nothing is owed: it stays in Done',
      [],
      (inbox, mailbox) => {
        inbox.aiSays('Price', NOTHING_NEEDED)
        inbox.theOwnerWrites(mailbox, 'They left this morning.')
      }
    ],
    [
      'was archived in the session: it stays in Done',
      [],
      (_inbox, mailbox, id) => mailbox.nowIs(id, { labels: [] })
    ]
  ])(
    'the button was pressed: the card is in Done while the session is open; the session closes and the mail %s',
    async (_, waiting, inTheSession) => {
      const { inbox, mailbox, id } = await aCardThatWaits()
      const { endsTheSession } = await inbox.press()
      expect(inbox.waitingTitles()).toEqual([])
      expect(inbox.done()).toHaveLength(1)
      await inbox.happens(when, () => {})
      expect(inbox.waitingTitles()).toEqual([])

      await inTheSession(inbox, mailbox, id)
      await inbox.happens(when, endsTheSession)
      await inbox.nextLook()
      expect(inbox.waitingTitles()).toEqual(waiting)
      expect(inbox.done()).toHaveLength(waiting.length ? 0 : 1)
    }
  )

  it('the owner dismissed the card: their own answer does not bring it back, the next mail of the other one does', async () => {
    const { inbox, mailbox } = await aCardThatWaits()
    inbox.dismiss()
    await inbox.happens(when, () => inbox.theOwnerWrites(mailbox, 'I will look tomorrow.'))
    expect(inbox.waitingTitles()).toEqual([])
    expect(inbox.done()).toHaveLength(1)
    await inbox.happens(when, () => inbox.theyWrite(mailbox, 'Any news?'))
    expect(inbox.waitingTitles()).toEqual(['Price'])
  })

  it('the owner dismissed the card and nobody else writes: it is not back after 7 days, only once they write', async () => {
    const { inbox, mailbox } = await aCardThatWaits()
    inbox.dismiss()
    await inbox.happens(when, () => timePasses(7 * DAY))
    expect(inbox.waitingTitles()).toEqual([])
    await inbox.happens(when, () => inbox.theyWrite(mailbox, 'Any news?'))
    expect(inbox.waitingTitles()).toEqual(['Price'])
  })

  it('the owner only read the mail, starred it and gave it a label: the card does not move and the AI is not asked again', async () => {
    const { inbox, mailbox, id } = await aCardThatWaits()
    const before = structuredClone(inbox.card())
    const asked = inbox.timesAsked()
    inbox.aiSays('Price', NOTHING_NEEDED)
    await inbox.happens(when, () =>
      mailbox.nowIs(id, { flags: ['\\Seen', '\\Flagged'], labels: ['\\Inbox', 'Orders'] })
    )
    expect(inbox.card()).toEqual(before)
    expect(inbox.timesAsked()).toBe(asked)
  })

  it('a conversation the owner started gets no card, and the AI is not asked, until somebody answers', async () => {
    const { inbox, mailbox } = await gmailInbox()
    await inbox.happens(when, () => {
      inbox.theOwnerWrites(mailbox, 'Do you still sell boxes?', { subject: 'Boxes' })
      inbox.theOwnerWrites(mailbox, 'Note to myself: buy boxes', {
        subject: 'Note',
        thread: '77',
        to: ADDRESS,
        labels: ['\\Inbox']
      })
    })
    expect(inbox.waitingTitles()).toEqual([])
    expect(inbox.timesAsked()).toBe(0)
    await inbox.happens(when, () =>
      inbox.theyWrite(mailbox, 'Yes. How many?', { subject: 'Re: Boxes' })
    )
    expect(inbox.waitingTitles()).toEqual(['Boxes'])
  })
})

it('the same mails give the same words and facts at each look, days later and after a restart, so the AI is asked about them once', async () => {
  const { inbox, mailbox } = await gmailInbox({
    before: (inbox, mailbox) => {
      inbox.theyWrite(mailbox, ASKED, { ago: 3 * DAY })
      inbox.theOwnerWrites(mailbox, 'How large?', { ago: 2 * DAY, from: 'Shop <shop@acme.test>' })
      inbox.theyWrite(mailbox, 'Dana is ill. I take over.', {
        ago: DAY,
        from: 'Kim Fox <kim@example.org>',
        to: 'shop@acme.test',
        cc: DANA,
        body: {
          type: 'multipart/alternative',
          parts: [
            { type: 'text/plain', text: 'Dana is ill.' },
            { type: 'text/html', text: '<p>Dana is ill. I take over.</p>' }
          ]
        }
      })
    }
  })
  expect(inbox.timesAsked()).toBe(1)
  const before = structuredClone(inbox.card())
  await inbox.nextLook()
  timePasses(2 * DAY)
  await inbox.nextLook()
  for (let restarts = 1; restarts <= 2; restarts++) {
    await inbox.restart()
    await inbox.nextLook()
  }
  expect(mailbox.commands.filter((c) => c === 'LOGOUT')).toHaveLength(7)
  expect(inbox.card()).toEqual(before)
  expect(inbox.timesAsked()).toBe(1)
})

it('the AI hears what the owner dismissed in one mailbox when mail comes into another, with who sent it, and no more once the first one is turned off', async () => {
  const { inbox, mailbox } = await aCardThatWaits()
  const home = inbox.connect(HOME_ADDRESS)
  inbox.turnOn(home)
  inbox.dismiss()
  inbox.theyWrite(home, 'Do you need boxes?', { subject: 'Boxes', thread: '77' })
  await inbox.nextLook()
  expect(inbox.mac.ai.asks.at(-1)!.dismissed).toMatchObject([{ from: 'Dana Lee', title: 'Price' }])

  inbox.turnOff(mailbox)
  inbox.theyWrite(home, 'Do you need paper?', { subject: 'Paper', thread: '78' })
  await inbox.nextLook()
  expect(inbox.mac.ai.asks.at(-1)).toMatchObject({ ids: ['Paper'], dismissed: [] })
})
