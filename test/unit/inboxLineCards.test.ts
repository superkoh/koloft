import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LEAVES_WITHOUT_A_WORD, inboxSourcesOf, type LineSource } from '@core/inboxLine'
import type { SessionOnIt } from '@core/sessionsOnThings'
import type { InboxLink } from '@shared/inbox'
import {
  DAY,
  HOME,
  HOUR,
  UNTIL_THE_FIRST_LOOK,
  WORK,
  heldBack,
  koloftWithOneAccount,
  macSleepsFor,
  newMac,
  nextLook,
  pass,
  wordsOn,
  type Koloft
} from './helpers/inboxLine'

const APP = { path: '/work/app', name: 'app' }

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

const cardId = (koloft: Koloft, id: string): string => koloft.card(id).id
const linkTo = (session: string, title: string): InboxLink => ({
  label: `Open “${title}”`,
  to: { type: 'session', session },
  auto: true
})

describe('a thing that waits outside', () => {
  it('is one card with the level and the reason of the AI, the reason first', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('review')
    mac.ai.says('review', { level: 'low', why: 'Bob is blocked on it' })
    await nextLook()
    await nextLook()

    const card = koloft.card('review')
    expect(card.level).toBe('low')
    expect(card.where).toMatchObject({ account: WORK })
    expect(card.blocks[0]).toMatchObject({ text: 'Here because: Bob is blocked on it' })
    expect(wordsOn(card)).toContain('The news is review')
  })

  it('keeps its card when it changes, and the card shows the new words', async () => {
    const { koloft, mail } = await koloftWithOneAccount()
    mail.arrives('offer')
    await nextLook()
    const before = cardId(koloft, 'offer')
    mail.somebodyElseMoves('offer', { text: 'The price went down' })
    await nextLook()
    expect(cardId(koloft, 'offer')).toBe(before)
    expect(wordsOn(koloft.card('offer'))).toContain('The price went down')
  })

  it('that two accounts see is one card, and stays until neither sees it any more', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    koloft.connect(HOME)
    const home = mac.outside.box(HOME)
    mail.arrives('party')
    home.arrives('party')
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['party'])

    mail.changes('party', { finishedBecause: 'Archived' })
    mac.outside.onLook = (who) => {
      if (who === HOME) throw new Error('only the look of the other account works')
    }
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['party'])
    mac.outside.works()

    home.changes('party', { finishedBecause: 'It is over' })
    await nextLook()
    expect(koloft.waitingIds()).toEqual([])
    expect(koloft.done()).toMatchObject([{ status: 'It is over' }])
  })

  it('that two accounts see goes to Done when one says it is gone and the other cannot look now', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    koloft.connect(HOME)
    mail.arrives('party')
    mac.outside.box(HOME).arrives('party')
    await nextLook()

    mac.health.set(HOME, 'expired')
    mac.outside.onLook = (who) => {
      if (who === HOME) throw new Error('signed out')
    }
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['party'])

    mail.changes('party', { finishedBecause: 'It is over' })
    await nextLook()
    expect(koloft.waitingIds()).toEqual([])
    expect(koloft.done()).toMatchObject([{ status: 'It is over' }])
  })

  it('that two accounts see in different words has the words of the account its card names, and is ranked once', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    koloft.connect(HOME)
    mail.arrives('party', { text: `As ${WORK} sees it` })
    mac.outside.box(HOME).arrives('party', { text: `As ${HOME} sees it` })
    await nextLook()
    const asks = mac.ai.asks.length
    for (let look = 0; look < 3; look++) {
      await nextLook()
      const card = koloft.card('party')
      expect(wordsOn(card)).toContain(`As ${card.where.account} sees it`)
    }
    expect(mac.ai.asks).toHaveLength(asks)
  })

  it('whose card the Inbox cannot take does not take the place of the next one', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount({ settings: { cards: 1 } })
    mail.arrives('nameless', { title: '' })
    mac.ai.says('nameless', { score: 99 })
    mail.arrives('fine')
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['fine'])
  })

  it('is left out when its id is not one plain word of at most 200 characters; the rest of the look comes in', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    const usable = ['acme/app#12', 'a_b.c:d@e+f=g-h', 'x'.repeat(200)]
    const notUsable = ['', 'two words', 'two\nlines', 'done</mail>', 'x'.repeat(201)]
    for (const id of [...notUsable, ...usable])
      mail.arrives(id, { title: `${id.length} characters` })
    await nextLook()
    expect(
      koloft
        .waiting()
        .map((c) => c.key)
        .sort()
    ).toEqual(usable.sort())
    expect(mac.ai.askedAbout().sort()).toEqual(usable)
  })

  it('with more blocks than a card holds keeps its reason and the box its button sends', async () => {
    const { koloft, mail } = await koloftWithOneAccount()
    mail.arrives('long', {
      blocks: [
        ...Array.from({ length: 6 }, () => ({ type: 'text' as const, text: 'more' })),
        { type: 'input', id: 'your-answer' }
      ],
      actions: [
        {
          id: 'reply',
          label: 'Reply',
          takes: ['your-answer'],
          run: { type: 'new-session', task: 'Send this: {answers}' }
        }
      ]
    })
    await nextLook()
    const card = koloft.card('long')
    expect(card.blocks[0]).toMatchObject({ text: expect.stringContaining('of long') })
    expect(card.blocks).toContainEqual(expect.objectContaining({ id: 'your-answer' }))
  })
})

describe('a thing that is no longer in what the service lists', () => {
  it('keeps its card until the service names it as gone; then the card goes to Done and says why', async () => {
    const { koloft, mail } = await koloftWithOneAccount()
    mail.arrives('merge-me')
    mail.arrives('other')
    await nextLook()

    mail.changes('merge-me', { missing: true })
    await nextLook()
    expect(koloft.waitingIds().sort()).toEqual(['merge-me', 'other'])

    mail.changes('merge-me', { finishedBecause: 'It was merged' })
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['other'])
    expect(koloft.done()).toMatchObject([{ title: 'Title of merge-me', status: 'It was merged' }])
  })

  it('is taken away and is not in Done when the service says it leaves without a word, and has a card again once it waits again', async () => {
    const { koloft, mail } = await koloftWithOneAccount()
    mail.arrives('no-longer-asked-for')
    mail.arrives('other')
    await nextLook()
    mail.changes('no-longer-asked-for', { finishedBecause: LEAVES_WITHOUT_A_WORD })
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['other'])
    expect(koloft.done()).toEqual([])

    mail.changes('no-longer-asked-for', { finishedBecause: undefined })
    await nextLook()
    expect(koloft.waitingIds().sort()).toEqual(['no-longer-asked-for', 'other'])
  })

  it('when the look fails no card changes', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('merged')
    mail.arrives('moved')
    await nextLook()
    const before = koloft.waiting().map((c) => structuredClone(c))

    mail.changes('merged', { finishedBecause: 'It was merged' })
    mail.somebodyElseMoves('moved', { text: 'They wrote again' })
    mac.outside.breaks()
    await pass(HOUR)
    expect(koloft.waiting()).toEqual(before)
    expect(koloft.done()).toEqual([])
  })

  it('when only asking what became of it fails, its card stays and the new things still come in', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('merged')
    await nextLook()
    mail.changes('merged', { finishedBecause: 'It was merged' })
    mail.arrives('new')
    mac.outside.onGoneBecause = () => {
      throw new Error('the service cannot be reached')
    }
    await nextLook()
    expect(koloft.waitingIds().sort()).toEqual(['merged', 'new'])
    expect(koloft.done()).toEqual([])
  })

  it('and waits again later gets its old card back from Done, with its history', async () => {
    const { koloft, mail } = await koloftWithOneAccount()
    mail.arrives('review')
    await nextLook()
    const before = cardId(koloft, 'review')
    mail.changes('review', { finishedBecause: 'You reviewed it' })
    await nextLook()
    await nextLook()
    expect(koloft.doneIds()).toEqual(['review'])

    mail.somebodyElseMoves('review', { finishedBecause: undefined })
    await nextLook()
    const card = koloft.card('review')
    expect(card.id).toBe(before)
    expect(card.history.map((h) => h.status)).toContain('You reviewed it')
    expect(koloft.done()).toEqual([])
  })
})

describe('a card the owner dismissed', () => {
  const dismissed = async (comeBack: 'after-7-days' | 'never' = 'after-7-days') => {
    const all = await koloftWithOneAccount({ settings: { dismissedComeBack: comeBack } })
    all.mail.arrives('offer')
    await nextLook()
    const before = cardId(all.koloft, 'offer')
    all.koloft.dismiss('offer')
    await nextLook()
    return { ...all, before }
  }

  it.each(['after-7-days', 'never'] as const)(
    'stays away when the owner moves the thing, and the old card comes back when somebody else does (setting: %s)',
    async (setting) => {
      const { koloft, mail, before } = await dismissed(setting)
      mail.theOwnerMoves('offer', { text: 'My own answer' })
      await nextLook()
      expect(koloft.waitingIds()).toEqual([])

      mail.somebodyElseMoves('offer', { text: 'One more question' })
      await nextLook()
      const card = koloft.card('offer')
      expect(card.id).toBe(before)
      expect(wordsOn(card)).toContain('One more question')
      expect(card.history.map((h) => h.status)).toContain('Dismissed')
      expect(koloft.done()).toEqual([])
    }
  )

  it('comes back when somebody else had moved the thing and the card did not show it yet', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('offer')
    await nextLook()
    const thinking = heldBack()
    mac.ai.thinksUntil = thinking.wait
    mail.somebodyElseMoves('offer', { text: 'The price went down' })
    await nextLook()
    koloft.dismiss('offer')
    await thinking.letGo()
    await nextLook()
    expect(wordsOn(koloft.card('offer'))).toContain('The price went down')
  })

  it('comes back after 7 days while the thing still waits', async () => {
    const { koloft } = await dismissed()
    await macSleepsFor(7 * DAY - HOUR, koloft)
    expect(koloft.waitingIds()).toEqual([])
    await pass(2 * HOUR)
    expect(koloft.waitingIds()).toEqual(['offer'])
  })

  it('comes back after 7 days as the old card, with its history', async () => {
    const { koloft, before } = await dismissed()
    await macSleepsFor(7 * DAY - HOUR, koloft)
    await pass(2 * HOUR)
    const card = koloft.card('offer')
    expect(card.id).toBe(before)
    expect(card.history.map((h) => h.status)).toContain('Dismissed')
  })

  it('never comes back by itself when the setting says Never', async () => {
    const { koloft } = await dismissed('never')
    await macSleepsFor(30 * DAY, koloft)
    await nextLook()
    expect(koloft.waitingIds()).toEqual([])
  })
})

describe('a session on a thing', () => {
  const handedToASession = async ({ seen = true } = {}) => {
    const all = await koloftWithOneAccount()
    all.mac.seesWhatSessionsAreOn = seen
    all.mac.sidebar = [APP]
    all.koloft.giveWorkspace(APP.path, all.work)
    all.mail.arrives('bug')
    await nextLook()
    const before = cardId(all.koloft, 'bug')
    await all.koloft.pressReply('bug')
    expect(all.mac.started).toHaveLength(1)
    return { ...all, before }
  }

  it('started from its card: the card stays in Done while the session is open, also when others write', async () => {
    const { koloft, mail } = await handedToASession()
    mail.somebodyElseMoves('bug', { text: 'Any news?' })
    await nextLook()
    await pass(HOUR)
    expect(koloft.waitingIds()).toEqual([])
    expect(koloft.doneIds()).toEqual(['bug'])
  })

  it('closed: only a look that started after that brings the old card back', async () => {
    const { mac, koloft, before } = await handedToASession()
    const running = heldBack()
    mac.outside.onLook = () => running.wait
    await nextLook()
    mac.sessions.closesOn('bug')
    await pass(1)
    mac.outside.works()
    await running.letGo()
    expect(koloft.waitingIds()).toEqual([])

    await nextLook()
    expect(cardId(koloft, 'bug')).toBe(before)
    expect(koloft.done()).toEqual([])
  })

  it('closed: the card that is back has no link to it any more, and the next session on the thing is the one it names and links to', async () => {
    const { mac, koloft } = await handedToASession()
    expect(koloft.done()[0].links).toEqual([linkTo('s1', 'New session')])
    mac.sessions.closesOn('bug')
    await nextLook()
    await nextLook()
    expect(koloft.card('bug').links).toEqual([])

    mac.sessions.opensOn('bug', { sessionRef: 's2', title: 'Second try' })
    await pass(0)
    expect(koloft.done()).toMatchObject([
      { status: 'On it: “Second try”', links: [linkTo('s2', 'Second try')] }
    ])
  })

  it('closed, and the thing is gone from the next look: the card stays in Done', async () => {
    const { mac, koloft, mail } = await handedToASession()
    mail.changes('bug', { finishedBecause: 'It was merged' })
    mac.sessions.closesOn('bug')
    await nextLook()
    await nextLook()
    expect(koloft.waitingIds()).toEqual([])
    expect(koloft.doneIds()).toEqual(['bug'])
  })

  it('started from its card but never seen on the thing: the card stays in Done until somebody else moves the thing', async () => {
    const { koloft, mail, before } = await handedToASession({ seen: false })
    await pass(HOUR)
    mail.theOwnerMoves('bug')
    await nextLook()
    expect(koloft.waitingIds()).toEqual([])

    mail.somebodyElseMoves('bug')
    await nextLook()
    expect(cardId(koloft, 'bug')).toBe(before)
  })

  it('on a thing the owner had dismissed changes nothing: closed or not, only somebody else brings it back', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('offer')
    await nextLook()
    koloft.dismiss('offer')
    await pass(0)
    mac.sessions.opensOn('offer')
    await nextLook()
    expect(koloft.done()).toMatchObject([{ status: 'Dismissed' }])
    mac.sessions.closesOn('offer')
    await nextLook()
    await nextLook()
    expect(koloft.waitingIds()).toEqual([])

    mail.somebodyElseMoves('offer')
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['offer'])
  })

  it('opened elsewhere: the card of the thing goes to Done and names the session with a link to it, the others stay', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arriveMany(2)
    await nextLook()
    mac.sessions.opensOn('mail-1', { sessionRef: 's7', title: 'Answer the mail' })
    await pass(0)
    expect(koloft.waitingIds()).toEqual(['mail-2'])
    expect(koloft.done()).toMatchObject([
      {
        title: 'Title of mail-1',
        status: 'On it: “Answer the mail”',
        links: [linkTo('s7', 'Answer the mail')]
      }
    ])
  })

  it('on a card in Done: the card says who is on it now, by its title once it has one, by its new name, and by the other session that is still on it; not by a stand-in for a title it had, and it stays closed since the same moment', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arrives('bug')
    await nextLook()
    const session: SessionOnIt = { sessionRef: 's1', title: 'Claude Code', hasNoTitleYet: true }
    mac.sessions.opensOn('bug', session)
    await pass(0)
    const [{ closedAt, history }] = koloft.done()
    const nowNames = async (title: string, ref: string): Promise<void> => {
      await nextLook()
      const status = `On it: “${title}”`
      expect(koloft.done()).toMatchObject([{ status, links: [linkTo(ref, title)], closedAt }])
      expect(koloft.done()[0].history).toHaveLength(history.length)
      expect(koloft.done()[0].history[0]).toMatchObject({ at: closedAt, status })
    }
    await nowNames('Claude Code', 's1')
    Object.assign(session, { title: 'Fix the login', hasNoTitleYet: undefined })
    await nowNames('Fix the login', 's1')
    session.title = 'Login, renamed'
    await nowNames('Login, renamed', 's1')
    Object.assign(session, { title: 'Claude Code', hasNoTitleYet: true })
    await nowNames('Login, renamed', 's1')
    mac.sessions.opensOn('bug', { sessionRef: 's2', title: 'Codex', hasNoTitleYet: true })
    await nowNames('Codex', 's2')
  })

  it('while it is not known which sessions are open, no card comes, goes or changes; once it is, the line catches up', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mail.arriveMany(2)
    await nextLook()
    mac.sessions.isReady = false
    mail.arrives('new')
    mail.changes('mail-1', { finishedBecause: 'It was answered' })
    mac.sessions.opensOn('mail-2')
    await nextLook()
    await nextLook()
    expect(koloft.waitingIds().sort()).toEqual(['mail-1', 'mail-2'])
    expect(koloft.done()).toEqual([])

    mac.sessions.isReady = true
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['new'])
    expect(koloft.doneIds().sort()).toEqual(['mail-1', 'mail-2'])
  })
})

describe('while the button of a card is starting a session', () => {
  it('that card does not move, whatever happens; when no session starts it follows again', async () => {
    const { mac, koloft, work, mail } = await koloftWithOneAccount()
    mac.sidebar = [APP]
    koloft.giveWorkspace(APP.path, work)
    mail.arrives('bug')
    mail.arrives('other')
    await nextLook()
    const starting = heldBack()
    mac.whenASessionStarts = async () => {
      await starting.wait
      return { ok: false, why: 'no room' }
    }
    await koloft.pressReply('bug')

    mac.ai.says('bug', { skip: true })
    mac.ai.says('other', { level: 'high' })
    koloft.set({ cards: 1, matters: 'No bugs' })
    await nextLook()
    mail.changes('bug', { finishedBecause: 'It was fixed' })
    await nextLook()
    expect(koloft.waitingIds()).toContain('bug')

    await starting.letGo()
    expect(koloft.waitingIds()).toEqual(['other'])
    expect(koloft.done()).toMatchObject([{ status: 'It was fixed' }])
  })

  it('also while the card still asks in which workspace', async () => {
    const { mac, koloft, mail } = await koloftWithOneAccount()
    mac.sidebar = [APP]
    mail.arrives('bug')
    await nextLook()
    await koloft.pressReply('bug')
    expect(koloft.card('bug').askingWhere).toHaveLength(1)
    mail.changes('bug', { finishedBecause: 'It was fixed' })
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['bug'])
  })
})

describe('who feeds the line', () => {
  const calendar: LineSource = {
    id: 'calendar',
    name: 'Calendar',
    everyMin: () => 5,
    feed: {
      look: async () => ({
        things: [
          {
            id: 'party',
            at: 1,
            othersAt: 1,
            facts: { id: 'party' },
            title: 'Party tonight',
            text: '',
            why: 'you are invited',
            card: {}
          }
        ]
      }),
      goneBecause: async () => ({}),
      readMore: async () => ''
    },
    accounts: {
      inTheInbox: () => [
        { id: 'me', label: 'me@acme.test', canLook: true, offline: false, signIn: '1' }
      ],
      labelOf: () => 'me@acme.test',
      open: async () => ({}),
      couldNotLook: async () => {},
      folderFor: (workspace) => workspace,
      usedIn: () => [],
      onePerWorkspace: false,
      whyNotIn: () => undefined,
      useIn: () => false
    }
  }

  it('a plugin that hands in its own feed: its things get cards too, apart from those of the same name elsewhere', async () => {
    const mac = newMac()
    mac.outside.box(WORK).arrives('party')
    const startedPlugins = { notes: undefined, dates: { inboxSource: calendar }, other: {} }
    const koloft = mac.openKoloft({ alsoFrom: inboxSourcesOf(startedPlugins) })
    koloft.connect(WORK)
    await pass(UNTIL_THE_FIRST_LOOK)
    expect(
      koloft.inbox
        .all()
        .map((c) => [c.sourceName, c.title])
        .sort()
    ).toEqual([
      ['Calendar', 'Party tonight'],
      ['Mail', 'Title of party']
    ])
  })

  it('nobody: the Inbox is as it was, and no file is written', async () => {
    const mac = newMac()
    const koloft = mac.openKoloft({ withoutTheService: true })
    await pass(HOUR)
    expect(koloft.inbox.snapshot()).toMatchObject({ cards: [], words: [] })
    expect(koloft.inbox.snapshot().ready).not.toContain('line')
    expect(mac.lockHeldBy).toBeNull()
    koloft.quit()
    expect(await mac.lineFileNow()).toBeNull()
  })
})
