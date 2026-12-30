import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AtACommand, FakeMailbox } from '../../../e2e/helpers/fakeGmail'
import { DANA, SAM, ago, inboxOfGithub } from '../../helpers/githubInbox'
import { HOME_ADDRESS, NOTHING_NEEDED, NOW, gmailInbox, until } from '../../helpers/gmailInbox'
import { DAY, HOUR, MINUTE, SECOND, pass } from '../../helpers/inboxLine'

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('a look that does not finish', () => {
  const [LISTS, OPENS, SEARCHES, FETCHES] = ['LIST', 'EXAMINE', 'SEARCH', 'FETCH']
  const HEADS = 0
  const TEXTS = 1

  it.each<[string, string, AtACommand, number?]>([
    ['Gmail refuses to list the folders', LISTS, 'says no'],
    ['Gmail refuses to open the folder', OPENS, 'says no'],
    ['the line breaks at the first search', SEARCHES, 'hangs up'],
    ['Gmail refuses the first search', SEARCHES, 'says no'],
    ['the line breaks at the second search', SEARCHES, 'hangs up', 1],
    ['Gmail refuses the second search', SEARCHES, 'says no', 1],
    ['the line breaks before it is told which mails', FETCHES, 'hangs up', HEADS],
    ['Gmail refuses to tell which mails', FETCHES, 'says no', HEADS],
    ['the line breaks among the mails', FETCHES, 'does half of it and hangs up', HEADS],
    ['Gmail stops among the mails', FETCHES, 'does half of it and says no', HEADS],
    ['the line breaks before the texts', FETCHES, 'hangs up', TEXTS],
    ['Gmail refuses the texts', FETCHES, 'says no', TEXTS],
    ['the line breaks among the texts', FETCHES, 'does half of it and hangs up', TEXTS],
    ['Gmail stops among the texts', FETCHES, 'does half of it and says no', TEXTS]
  ])(
    'as %s: no card comes, changes or leaves and the AI is not asked; the next look brings it all',
    async (_, verb, then, skipping) => {
      const { inbox, mailbox } = await gmailInbox({
        before: (inbox, mailbox) => {
          inbox.theyWrite(mailbox, 'Can you send 40?', { ago: DAY })
          inbox.theyWrite(mailbox, 'Hello', { ago: DAY, subject: 'Leaves', thread: '1' })
        }
      })
      const before = structuredClone(inbox.waiting())
      expect(before).toHaveLength(2)
      const asked = inbox.timesAsked()

      const [leaves] = mailbox.idsIn('inbox').slice(-1)
      mailbox.nowIs(leaves, { labels: [] })
      inbox.theyWrite(mailbox, 'Or 50?')
      inbox.theyWrite(mailbox, 'Hello', { subject: 'New', thread: '2' })
      mailbox.atNext(verb, then, skipping)
      await inbox.nextLook()
      expect(inbox.waiting()).toEqual(before)
      expect(inbox.done()).toEqual([])
      expect(inbox.timesAsked()).toBe(asked)
      await until(() => inbox.fake.connections() === 0)

      await inbox.nextLook()
      expect(inbox.waitingTitles()).toEqual(['New', 'Price'])
      expect(inbox.wordsOnTheCard()).toContain('Or 50?')
      expect(inbox.done()).toEqual([{ title: 'Leaves', status: 'No longer in your inbox' }])
    }
  )

  it('as the line breaks at the very first one: the one after it still rings for nothing', async () => {
    const { inbox } = await gmailInbox({
      before: (inbox, mailbox) => {
        for (const n of [1, 2, 3]) {
          inbox.aiSays(`Outage ${n}`, { level: 'high' })
          inbox.theyWrite(mailbox, 'Help', {
            subject: `Outage ${n}`,
            thread: `${n}`,
            ago: n * HOUR
          })
        }
        mailbox.atNext('FETCH', 'does half of it and hangs up', TEXTS)
      }
    })
    expect(inbox.waitingTitles()).toEqual([])
    await inbox.nextLook()
    expect(inbox.waitingTitles()).toHaveLength(3)
    expect(inbox.mac.rang).toEqual([])
  })

  it('as the line breaks after 500 of 700 mails were listed, at the very first look: the next one asks only for the others, and brings all without a ring', async () => {
    const listed = (mailbox: FakeMailbox): number[] =>
      mailbox.commands.flatMap((command) => {
        const [, uids] = /^UID FETCH (\S+) .*ENVELOPE/.exec(command) ?? []
        return (uids?.split(',') ?? []).flatMap((range) => {
          const [from, to = from] = range.split(':').map(Number)
          return Array.from({ length: to - from + 1 }, (_, i) => from + i)
        })
      })
    const { inbox, mailbox } = await gmailInbox({
      before: (inbox, mailbox) => {
        inbox.aiSays('Price', { level: 'high' })
        for (let i = 1; i <= 700; i++)
          inbox.theyWrite(mailbox, 'Hello', {
            ago: i * MINUTE,
            ...(i % 2 && { subject: 'Boxes', thread: '1' })
          })
        mailbox.atNext('FETCH', 'hangs up', 1)
      }
    })
    expect(inbox.waitingTitles()).toEqual([])
    expect(listed(mailbox)).toHaveLength(700)

    mailbox.commands.length = 0
    await inbox.nextLook()
    expect(listed(mailbox)).toHaveLength(200)
    expect(inbox.waitingTitles()).toEqual(['Boxes', 'Price'])
    expect(inbox.mac.rang).toEqual([])
  })

  it('as the mailbox is turned off in the middle: nothing comes in, and the connection is closed', async () => {
    const { inbox, mailbox } = await gmailInbox()
    inbox.theyWrite(mailbox, 'Can you send 40?')
    mailbox.atNext('FETCH', () => inbox.turnOff(mailbox))
    await inbox.nextLook()
    expect(inbox.waitingTitles()).toEqual([])
    expect(inbox.timesAsked()).toBe(0)
    await until(() => inbox.fake.connections() === 0)
  })

  it('as a mail goes away between its subject and its text: the AI is not asked about a mail without its words, and the next look goes on without it', async () => {
    const { inbox, mailbox } = await gmailInbox()
    inbox.theyWrite(mailbox, 'Can you send 40?')
    const goes = inbox.theyWrite(mailbox, 'Hello', { subject: 'Goes away', thread: '1' })
    mailbox.atNext('FETCH', () => mailbox.takeOut(goes), TEXTS)
    await inbox.nextLook()
    await inbox.nextLook()
    expect(inbox.waitingTitles()).toEqual(['Price'])
    expect(inbox.told.map(({ title }) => title)).toEqual(['Price'])
  })

  it('as Gmail stops while Koloft makes sure about a mail it no longer finds: the card stays until a look can tell', async () => {
    const { inbox, mailbox } = await gmailInbox({
      before: (inbox, mailbox) => void inbox.theyWrite(mailbox, 'Hello', { ago: DAY })
    })
    const [id] = mailbox.idsIn('inbox')
    mailbox.nowIs(id, { labels: [] })
    const AFTER_BOTH_SEARCHES_OF_THE_LOOK = 2
    mailbox.atNext('SEARCH', 'hangs up', AFTER_BOTH_SEARCHES_OF_THE_LOOK)
    await inbox.nextLook()
    expect(inbox.waitingTitles()).toEqual(['Price'])
    expect(inbox.done()).toEqual([])
    await inbox.nextLook()
    expect(inbox.done()).toEqual([{ title: 'Price', status: 'No longer in your inbox' }])
  })
})

it('a mail that is not found, and back in the inbox when Koloft makes sure, keeps its card', async () => {
  const { inbox, mailbox } = await gmailInbox({
    before: (inbox, mailbox) => void inbox.theyWrite(mailbox, 'Hello', { ago: DAY })
  })
  const [id] = mailbox.idsIn('inbox')
  mailbox.nowIs(id, { labels: [] })
  mailbox.atNext('LOGOUT', () => mailbox.nowIs(id, { labels: ['\\Inbox'] }))
  await inbox.nextLook()
  expect(inbox.waitingTitles()).toEqual(['Price'])
  expect(inbox.done()).toEqual([])
})

describe('the connections of a look', () => {
  it('are one, closed at the end, and one more only when a mail is no longer found', async () => {
    const { inbox, mailbox } = await gmailInbox({
      before: (inbox, mailbox) => {
        inbox.theyWrite(mailbox, 'Hello', { ago: DAY })
        inbox.theyWrite(mailbox, 'Hello', { ago: DAY, subject: 'Other', thread: '1' })
      }
    })
    const { opened, most } = inbox.fake
    const openedBy = async (change: () => unknown): Promise<number> => {
      const before = opened.imap
      await change()
      await inbox.nextLook()
      await until(() => inbox.fake.connections() === 0)
      return opened.imap - before
    }
    expect(opened.imap).toBe(1)
    expect(await openedBy(() => {})).toBe(1)
    expect(await openedBy(() => inbox.theyWrite(mailbox, 'And?'))).toBe(1)
    inbox.aiSays('Price', NOTHING_NEEDED)
    expect(await openedBy(() => inbox.theOwnerWrites(mailbox, 'Done'))).toBe(1)
    const both = mailbox.idsIn('inbox')
    expect(await openedBy(() => both.forEach((id) => mailbox.nowIs(id, { labels: [] })))).toBe(2)
    expect(await openedBy(() => {})).toBe(1)
    expect(most.signedInAtOnce).toBe(1)
  })
})

it('two mailboxes that Gmail keeps waiting do not hold back GitHub: only one of them is looked at at a time, and the second gets its turn', async () => {
  const { github, source } = inboxOfGithub()
  const issue = (number: number, title: string): void =>
    void github.issue('acme/shop', number, {
      by: DANA,
      assignees: [SAM.login],
      title,
      createdAt: ago(DAY)
    })
  issue(1, 'First')
  let atHome!: FakeMailbox
  const { inbox, mailbox } = await gmailInbox({
    alsoFrom: [source],
    theFirstLookEnds: false,
    before: (inbox, mailbox) => {
      const second = inbox.connect(HOME_ADDRESS)
      atHome = second
      inbox.turnOn(second)
      inbox.theyWrite(second, 'Hello', { subject: 'At home', ago: HOUR })
      mailbox.atNext('SEARCH', 'says nothing')
    }
  })
  await until(() => inbox.waitingTitles().includes('First'))
  await until(() => mailbox.commands.some((c) => c.includes('SEARCH')))

  issue(2, 'Second')
  await pass(MINUTE)
  inbox.koloft.macWakes()
  await until(() => inbox.waitingTitles().includes('Second'))
  expect(atHome.commands).toEqual([])
  expect(mailbox.commands.filter((c) => c.includes('SEARCH'))).toHaveLength(1)

  await until(() => inbox.fake.opened.imap > 1, SECOND)
  await until(() => inbox.waitingTitles().includes('At home'))
  expect(Date.now() - NOW).toBeLessThan(6 * MINUTE)
})

describe('Gmail hides All Mail from mail programs', () => {
  it('the look fails, no card leaves, and the page of the settings is told which mailbox it is, until Gmail shows it again', async () => {
    const { inbox, mailbox } = await gmailInbox({
      before: (inbox, mailbox) => {
        inbox.theyWrite(mailbox, 'Hello', { ago: DAY })
        const atHome = inbox.connect(HOME_ADDRESS)
        inbox.turnOn(atHome)
      }
    })
    expect(inbox.allMailHiddenAsThePageAsks()).toEqual([])
    const [id] = mailbox.idsIn('inbox')
    mailbox.nowIs(id, { labels: [] })
    mailbox.hide('mail')
    await inbox.nextLook()
    expect(inbox.waitingTitles()).toEqual(['Price'])
    expect(inbox.done()).toEqual([])
    expect(inbox.toldThePage).toEqual([[mailbox.accountId]])
    expect(inbox.allMailHiddenAsThePageAsks()).toEqual([mailbox.accountId])

    await inbox.restart()
    expect(inbox.waitingTitles()).toEqual(['Price'])
    expect(inbox.allMailHiddenAsThePageAsks()).toEqual([mailbox.accountId])

    mailbox.show('mail')
    await inbox.nextLook()
    expect(inbox.done()).toEqual([{ title: 'Price', status: 'No longer in your inbox' }])
    expect(inbox.toldThePage.at(-1)).toEqual([])
    expect(inbox.allMailHiddenAsThePageAsks()).toEqual([])
  })
})
