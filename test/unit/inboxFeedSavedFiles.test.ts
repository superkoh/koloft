import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DAY,
  HOUR,
  MINUTE,
  UNTIL_THE_FIRST_LOOK,
  heldBack,
  keep,
  koloftWithOneAccount,
  nextLook,
  pass,
  refuse,
  titlesOf,
  wordsOn,
  type FilesAtOneMoment,
  type Koloft,
  type Mac
} from './helpers/inboxFeeds'

const NO_LATER_THAN_A_LOCK_TRY = MINUTE + UNTIL_THE_FIRST_LOOK

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('T12: two Kolofts share one data folder', () => {
  it('only one looks; when it quits the other takes over with every waiting card and no question asked twice', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount({ wish: 'No ads' })
    mac.ai.answer = (id) => (id === 'ad' ? refuse('No ads') : keep())
    const other = mac.openKoloft()
    await pass(NO_LATER_THAN_A_LOCK_TRY)
    const looksOfBoth = mac.outside.looks.length

    for (const id of ['offer', 'question', 'ad']) mail.arrives(id)
    await nextLook()
    expect(mac.outside.looks).toHaveLength(looksOfBoth + 1)
    expect(koloft.openTitles()).toEqual(titlesOf(['offer', 'question']))
    expect(other.needsYou()).toEqual([])

    koloft.quit()
    await pass(NO_LATER_THAN_A_LOCK_TRY)
    expect(other.openTitles().sort()).toEqual(titlesOf(['offer', 'question']))
    expect(mac.ai.askedAbout().filter((id) => id === 'ad')).toHaveLength(1)

    mail.arrives('later')
    await nextLook()
    expect(other.openAbout('later')).toHaveLength(1)
  })

  it('the first one quits before its first look at an account is complete: none of its cards is lost', async () => {
    const { mac, koloft, work, mail } = await koloftWithOneAccount({ on: false })
    mail.arriveMany(30)
    mail.get('mail-5').unreadable = true
    const looking = heldBack()
    mac.outside.onLook = () => looking.wait
    koloft.letIn(work)
    const other = mac.openKoloft()
    await looking.letGo()
    const placed = koloft.openTitles().filter((t) => t.startsWith('Title of '))
    expect(placed).toHaveLength(20)

    koloft.quit()
    await pass(NO_LATER_THAN_A_LOCK_TRY)
    expect(other.openTitles()).toEqual(expect.arrayContaining(placed))
  })

  it('the one that does not look leaves the notes of the other alone when its settings change', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('offer')
    mail.arrives('dismissed')
    await nextLook()
    koloft.dismiss('dismissed')
    await nextLook()
    const other = mac.openKoloft()
    await pass(UNTIL_THE_FIRST_LOOK)
    const notes = mac.ledgerText()
    other.turnTheService(false)
    expect(mac.ledgerText()).toBe(notes)
  })
})

describe('T15: Koloft crashes between placing a card and saving', () => {
  const everyMixOfFiles = (history: FilesAtOneMoment[]): FilesAtOneMoment[] =>
    history.flatMap(({ ledger }, now) =>
      history.slice(0, now + 1).map(({ inbox }) => ({ inbox, ledger }))
    )

  const recordFrom = (mac: Mac): void => {
    mac.recordsTheFiles = true
    mac.noteTheFiles()
    mac.outside.onLook = () => mac.noteTheFiles()
    mac.outside.onDescribe = () => mac.noteTheFiles()
  }

  const crashedAtEveryPoint = async (
    mac: Mac,
    running: Koloft,
    check: (reopened: Koloft) => void
  ): Promise<void> => {
    mac.noteTheFiles()
    mac.recordsTheFiles = false
    mac.outside.works()
    running.quit()
    const mixes = everyMixOfFiles(mac.history)
    expect(mixes.length).toBeGreaterThan(5)
    for (const files of mixes) {
      mac.putBack(files)
      const reopened = mac.openKoloft()
      await pass(UNTIL_THE_FIRST_LOOK)
      await nextLook()
      check(reopened)
      reopened.quit()
    }
  }

  it('new things: each has exactly one card after the restart', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    recordFrom(mac)
    const ids = ['one', 'two', 'three', 'four']
    for (const id of ids) mail.arrives(id)
    await nextLook()
    await crashedAtEveryPoint(mac, koloft, (reopened) =>
      expect(reopened.openTitles().sort()).toEqual(titlesOf(ids).sort())
    )
  })

  it('somebody moves a thing the owner dismissed and one that still waits: one card each', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('dismissed')
    mail.arrives('waiting')
    await nextLook()
    koloft.dismiss('dismissed')
    await nextLook()
    recordFrom(mac)
    mail.othersMove('dismissed', { text: 'They wrote again' })
    mail.othersMove('waiting', { text: 'They wrote again' })
    await nextLook()
    await crashedAtEveryPoint(mac, koloft, (reopened) => {
      expect(reopened.openTitles().sort()).toEqual(titlesOf(['dismissed', 'waiting']))
      expect(wordsOn(reopened.card('dismissed'))).toContain('They wrote again')
    })
  })

  it('a thing finished outside: its card is put away, the other one stays', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('finished')
    mail.arrives('waiting')
    await nextLook()
    recordFrom(mac)
    mail.isFinished('finished', 'It was answered')
    await nextLook()
    await crashedAtEveryPoint(mac, koloft, (reopened) => {
      expect(reopened.openTitles()).toEqual(titlesOf(['waiting']))
      expect(reopened.done()).toMatchObject([{ status: 'It was answered' }])
    })
  })

  it('a thing the owner dismissed does not come back once that was saved', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('dismissed')
    await nextLook()
    const notesFromBefore = mac.ledgerText()
    koloft.dismiss('dismissed')
    const files = { inbox: mac.savedInbox(), ledger: notesFromBefore }
    koloft.quit()

    mac.putBack(files)
    const reopened = mac.openKoloft()
    await pass(UNTIL_THE_FIRST_LOOK)
    expect(reopened.needsYou()).toEqual([])
  })

  it('in the middle of the first look, with cards lost: still the newest 20 and a card for the other 10', async () => {
    const { mac, koloft, work, mail } = await koloftWithOneAccount({ on: false })
    const ids = mail.arriveMany(30)
    const files: FilesAtOneMoment = { inbox: null, ledger: null }
    mac.outside.onDescribe = (id) => {
      if (id === 'mail-4') files.inbox = mac.savedInbox()
      if (id === 'mail-11') {
        files.ledger = mac.ledgerText()
        koloft.quit()
      }
    }
    koloft.letIn(work)
    await pass(0)
    mac.outside.works()

    mac.putBack(files)
    const reopened = mac.openKoloft()
    await pass(UNTIL_THE_FIRST_LOOK)
    await nextLook()
    expect(
      reopened
        .openTitles()
        .filter((t) => t.startsWith('Title of '))
        .sort()
    ).toEqual(titlesOf(ids.slice(0, 20)).sort())
    expect(reopened.leftOut()).toMatchObject([{ title: expect.stringMatching(/\b10\b/) }])
  })

  it('the notes are lost altogether: a thing whose card still waits gets no second card', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('offer')
    await nextLook()
    koloft.quit()
    mac.putBack({ inbox: mac.savedInbox(), ledger: null })
    const reopened = mac.openKoloft()
    await pass(UNTIL_THE_FIRST_LOOK)
    expect(reopened.openTitles()).toEqual(titlesOf(['offer']))
  })
})

describe('the notes Koloft keeps about each account', () => {
  it('hold no title, no text and no fact of what came from outside, whatever became of it', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount({ wish: 'No ads' })
    mac.ai.answer = (id) => (id === 'ad' ? refuse('No ads') : keep('No ads', 'low'))
    const outsidersWords = { title: 'TITLE-7', text: 'TEXT-7', facts: { from: 'FACT-7' } }
    mail.arrives('ad', { ...outsidersWords, text: 'TEXT-7 The news is ad;' })
    for (const id of ['waiting', 'dismissed', 'finished']) mail.arrives(id, outsidersWords)
    mail.arrives('broken', { ...outsidersWords, unreadable: true })
    await nextLook()
    koloft.inbox.dismiss(koloft.needsYou()[0].id)
    mail.isFinished('finished', 'REASON-7')
    await nextLook()

    const notes = mac.ledgerText()
    expect(notes).toContain('waiting')
    expect(notes).not.toMatch(/(TITLE|TEXT|FACT|REASON)-7/)
  })

  it('hold at most 2,000 things of one account, and never let go of one whose card waits', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount({ on: false })
    mail.arrives('waits-for-long', { ago: 6 * DAY })
    koloft.letIn(koloft.accounts.listAccounts()[0].id)
    await pass(0)
    for (let i = 1; i <= 2_100; i++) mail.arrives(`mail-${i}`, { ago: i * 1_000 })
    koloft.quit()
    await pass(DAY + HOUR)

    const again = mac.openKoloft()
    await pass(UNTIL_THE_FIRST_LOOK)
    expect(again.needsYou()).toHaveLength(22)
    const [account] = Object.values(
      JSON.parse(mac.ledgerText() ?? '{}').accounts as Record<string, { things: object }>
    )
    expect(Object.keys(account.things).length).toBeLessThanOrEqual(2_000)

    mail.othersMove('waits-for-long', { text: 'They wrote again' })
    await nextLook()
    expect(wordsOn(again.card('waits-for-long'))).toContain('They wrote again')
    expect(again.needsYou()).toHaveLength(22)
  })
})
