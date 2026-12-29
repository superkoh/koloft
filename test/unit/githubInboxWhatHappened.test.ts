import { describe, expect, it } from 'vitest'
import { FeedSlowDown } from '@core/inboxLine'
import type { GithubInboxSettings } from '../../src/plugins/github/shared/settings'
import {
  answers,
  type GithubAnswer,
  type GithubServer,
  type Issue,
  type Pull
} from '../e2e/helpers/githubWorld'
import { account } from './helpers/githubPlugin'
import {
  BOT,
  COMPANY_SERVER,
  DANA,
  DAY,
  HOUR,
  KIM,
  NOW,
  SAM,
  SAM_AT_HOME,
  SAMS_ACCOUNT,
  ago,
  inboxOfGithub,
  type InboxOfGithub,
  type Sidebar
} from './helpers/githubInbox'

const SHOP = 'acme/shop'
const LAST_WEEK = ago(7 * DAY)

describe('whether someone else did something to a thing', () => {
  it.each<[string, boolean, (pull: Pull) => void]>([
    [
      'a person writes a comment',
      true,
      (p) => p.comments.push({ by: DANA, at: ago(HOUR), text: 'Any news?' })
    ],
    [
      'a person reviews it without a word',
      true,
      (p) => p.reviews.push({ by: KIM, at: ago(HOUR), text: '', verdict: 'APPROVED' })
    ],
    [
      'a person sends a review begun long before',
      true,
      (p) =>
        p.reviews.push({
          by: KIM,
          begunAt: LAST_WEEK,
          at: ago(HOUR),
          text: '',
          verdict: 'COMMENTED'
        })
    ],
    [
      'a person reopens it',
      true,
      (p) => p.happened.push({ what: 'reopened', by: DANA, at: ago(HOUR) })
    ],
    [
      'a person assigns it to me',
      true,
      (p) => p.happened.push({ what: 'assigned', whom: SAM.login, by: DANA, at: ago(HOUR) })
    ],
    [
      'a person asks me for a review again',
      true,
      (p) =>
        p.happened.push({ what: 'asked for a review', whom: SAM.login, by: DANA, at: ago(HOUR) })
    ],
    [
      'a person assigns it to somebody else',
      false,
      (p) => p.happened.push({ what: 'assigned', whom: KIM.login, by: DANA, at: ago(HOUR) })
    ],
    [
      'a person asks somebody else and a team for a review',
      false,
      (p) =>
        p.happened.push(
          { what: 'asked for a review', whom: KIM.login, by: DANA, at: ago(HOUR) },
          { what: 'asked for a review', team: 'checkout', by: DANA, at: ago(HOUR) }
        )
    ],
    [
      'I assign it to myself',
      false,
      (p) => p.happened.push({ what: 'assigned', whom: SAM.login, by: SAM, at: ago(HOUR) })
    ],
    [
      'my other account asks me for a review',
      false,
      (p) =>
        p.happened.push({
          what: 'asked for a review',
          whom: SAM.login,
          by: SAM_AT_HOME,
          at: ago(HOUR)
        })
    ],
    [
      'a bot assigns it to me',
      false,
      (p) => p.happened.push({ what: 'assigned', whom: SAM.login, by: BOT, at: ago(HOUR) })
    ],
    [
      'I begin a review and do not send it yet',
      false,
      (p) =>
        p.reviews.push({
          by: SAM,
          at: ago(HOUR),
          text: 'Not sure about this',
          verdict: 'COMMENTED',
          notSentYet: true
        })
    ],
    [
      'a bot writes a comment',
      false,
      (p) => p.comments.push({ by: BOT, at: ago(HOUR), text: 'All checks have passed' })
    ],
    [
      'I write a comment',
      false,
      (p) => p.comments.push({ by: SAM, at: ago(HOUR), text: 'I am on it' })
    ],
    [
      'my other account reviews it',
      false,
      (p) => p.reviews.push({ by: SAM_AT_HOME, at: ago(HOUR), text: 'Fine', verdict: 'COMMENTED' })
    ],
    ['I reopen it', false, (p) => p.happened.push({ what: 'reopened', by: SAM, at: ago(HOUR) })],
    ['new code is pushed, a check ends or a label changes', false, () => {}]
  ])('%s: %s', async (_what, counts, happens) => {
    const inbox = inboxOfGithub({ known: [SAMS_ACCOUNT, account(SAM_AT_HOME.login)] })
    const pull = inbox.github.pull(SHOP, 398, {
      by: DANA,
      asks: [SAM.login],
      createdAt: LAST_WEEK,
      comments: [{ by: KIM, at: LAST_WEEK + HOUR, text: 'Looks good' }]
    })
    const [before] = await inbox.look()
    happens(pull)
    pull.updatedAt = ago(HOUR)
    const [after] = await inbox.look()
    expect(after.at).toBeGreaterThan(before.at)
    expect(after.othersAt > before.othersAt).toBe(counts)
  })

  it('an issue a person assigns to me counts from then, not from the day it was opened', async () => {
    const inbox = inboxOfGithub()
    inbox.github.issue(SHOP, 412, {
      by: DANA,
      assignees: [SAM.login],
      createdAt: LAST_WEEK,
      happened: [{ what: 'assigned', whom: SAM.login, by: DANA, at: ago(HOUR) }]
    })
    expect((await inbox.look()).map((t) => t.othersAt)).toEqual([ago(HOUR)])
  })
})

describe('why a thing left GitHub’s list', () => {
  interface World {
    assigned: Issue
    toReview: Pull
    mine: Pull
  }

  async function threeThingsInTheLine() {
    const sidebar: Sidebar = {
      '/work/shop': 'github.com/Acme/Shop',
      '/work/till': 'github.com/acme/till'
    }
    const inbox = inboxOfGithub({ sidebar })
    const { github } = inbox
    const world: World = {
      assigned: github.issue(SHOP, 412, { by: DANA, assignees: [SAM.login], createdAt: LAST_WEEK }),
      toReview: github.pull(SHOP, 398, { by: DANA, asks: [SAM.login], createdAt: LAST_WEEK }),
      mine: github.pull(SHOP, 405, { by: SAM, createdAt: LAST_WEEK })
    }
    expect(await inbox.look()).toHaveLength(3)
    return { inbox, sidebar, world, idOf: (which: keyof World) => github.idOf(world[which]) }
  }

  it.each<[string, keyof World, (world: World) => void, string]>([
    [
      'was merged',
      'mine',
      ({ mine }) => Object.assign(mine, { closed: true, merged: true }),
      'Merged'
    ],
    ['was closed', 'assigned', ({ assigned }) => void (assigned.closed = true), 'Closed'],
    [
      'got my review',
      'toReview',
      ({ toReview }) => {
        toReview.asks = []
        toReview.reviews.push({ by: SAM, at: NOW, text: 'Good', verdict: 'APPROVED' })
      },
      'You reviewed it'
    ],
    [
      'went to somebody else',
      'assigned',
      ({ assigned }) => void (assigned.assignees = [KIM.login]),
      'No longer assigned to you'
    ]
  ])('one that %s says so', async (_what, which, happens, why) => {
    const { inbox, world, idOf } = await threeThingsInTheLine()
    happens(world)
    expect(await inbox.goneBecause([idOf(which)])).toEqual({ [idOf(which)]: why })
  })

  describe('one that came in because I was asked and would fit another kind too', () => {
    const MINE = `${SAM.login}/till`
    const takenOff = (thing: Issue | Pull): void => {
      thing.assignees = [KIM.login]
      if (thing.kind === 'pull') thing.asks = [KIM.login]
    }
    const asked = { assignees: [SAM.login], asks: [SAM.login] }

    it.each<[string, string, (github: GithubServer) => Issue | Pull]>([
      [
        'an issue I opened myself and am taken off',
        'No longer assigned to you',
        (g) => g.issue(SHOP, 1, { by: SAM, assignees: asked.assignees })
      ],
      [
        'an issue of somebody else on my own repository that I am taken off',
        'No longer assigned to you',
        (g) => g.issue(MINE, 2, { by: DANA, assignees: asked.assignees })
      ],
      [
        'a pull request on my own repository that asks somebody else in my place',
        'Your review is no longer asked for',
        (g) => g.pull(MINE, 3, { by: DANA, asks: asked.asks })
      ]
    ])('%s, that kind switched off: it says "%s"', async (_what, why, made) => {
      const inbox = inboxOfGithub({
        settings: { issuesIOpened: false, issuesOthersOpened: false, pullsOthersOpened: false }
      })
      const thing = made(inbox.github)
      const [{ id }] = await inbox.look()
      takenOff(thing)
      expect(await inbox.goneBecause([id])).toEqual({ [id]: why })
    })

    it('that kind switched on: it stays', async () => {
      const inbox = inboxOfGithub()
      const issue = inbox.github.issue(MINE, 2, { by: DANA, assignees: asked.assignees })
      const [{ id }] = await inbox.look()
      takenOff(issue)
      expect(await inbox.goneBecause([id])).toEqual({})
    })
  })

  it.each<[string, Partial<GithubInboxSettings>, keyof World]>([
    ['Issues assigned to me is switched off', { issuesAssigned: false }, 'assigned'],
    ['Pull requests that ask for my review is switched off', { pullsToReview: false }, 'toReview'],
    ['my own pull requests are set to never', { myPullsAfterHours: 'never' }, 'mine']
  ])('%s: its things leave without a word', async (_what, change, which) => {
    const { inbox, idOf } = await threeThingsInTheLine()
    Object.assign(inbox.settings, change)
    expect(await inbox.goneBecause([idOf(which)])).toEqual({ [idOf(which)]: null })
  })

  it.each<[string, (inbox: InboxOfGithub, sidebar: Sidebar) => void]>([
    [
      'its repository is switched off',
      ({ settings }) => void (settings.repositoriesOff = ['github.com/acme/shop'])
    ],
    [
      'the workspace of its repository is taken off the sidebar',
      (_inbox, sidebar) => void delete sidebar['/work/shop']
    ]
  ])(
    '%s: all its things leave without a word, one closed since too, those of another repository stay, and once that is undone they are back',
    async (_which, leavesOutTheShop) => {
      const { inbox, sidebar, world, idOf } = await threeThingsInTheLine()
      const till = inbox.github.idOf(
        inbox.github.issue('acme/till', 7, { by: DANA, assignees: [SAM.login] })
      )
      const waiting = [idOf('toReview'), idOf('mine')]
      world.assigned.closed = true
      const before = { settings: { ...inbox.settings }, sidebar: { ...sidebar } }
      leavesOutTheShop(inbox, sidebar)
      expect((await inbox.look()).map((t) => t.id)).toEqual([till])
      expect(await inbox.goneBecause([idOf('assigned'), ...waiting, till])).toEqual({
        [idOf('assigned')]: null,
        [idOf('toReview')]: null,
        [idOf('mine')]: null
      })

      Object.assign(inbox.settings, before.settings)
      Object.assign(sidebar, before.sidebar)
      expect((await inbox.look()).map((t) => t.id).sort()).toEqual([...waiting, till].sort())
    }
  )

  it('one that still waits but was not among the 200 of this look stays, one that asks for my review again after I gave one too', async () => {
    const { inbox, world, idOf } = await threeThingsInTheLine()
    world.toReview.reviews.push({
      by: SAM,
      at: LAST_WEEK,
      text: 'No',
      verdict: 'CHANGES_REQUESTED'
    })
    const ids = [idOf('assigned'), idOf('toReview'), idOf('mine')]
    expect(await inbox.goneBecause(ids)).toEqual({})
  })

  it('one that still waits stays, though somebody else asked for a review in it is not on GitHub any more', async () => {
    const { inbox, world, idOf } = await threeThingsInTheLine()
    world.toReview.asks.unshift(KIM.login)
    inbox.github.deletedPeople.add(KIM.login)
    expect(await inbox.goneBecause([idOf('toReview'), idOf('assigned')])).toEqual({})
  })

  it('one GitHub cannot find any more leaves without a word, and the others asked about with it still say why they left, however many there are', async () => {
    const inbox = inboxOfGithub({
      sidebar: { '/work/shop': `github.com/${SHOP}`, '/work/gone': 'github.com/acme/gone' }
    })
    await inbox.look()
    const closed = Array.from({ length: 120 }, (_, i) =>
      inbox.github.idOf(inbox.github.issue(SHOP, i + 1, { by: DANA, closed: true }))
    )
    const ids = ['github.com/acme/gone#7', ...closed, 'github.com/acme/shop#999']
    expect(await inbox.goneBecause(ids)).toEqual({
      ...Object.fromEntries(closed.map((id) => [id, 'Closed'])),
      'github.com/acme/gone#7': null,
      'github.com/acme/shop#999': null
    })
  })

  it('after its repository got another name, which the clone does not know yet, the old card leaves without a word and the thing comes in with its workspace, so it has one card', async () => {
    const inbox = inboxOfGithub({
      sidebar: { '/work/shop': `github.com/${SHOP}`, '/work/till': 'github.com/acme/till' }
    })
    const waits = { by: DANA, assignees: [SAM.login], createdAt: LAST_WEEK }
    inbox.github.issue(SHOP, 412, waits)
    inbox.github.issue('acme/till', 7, waits)
    const before = (await inbox.look()).map((t) => t.id)
    inbox.github.rename(SHOP, 'acme/store')
    const after = (await inbox.look()).map((t) => [t.id, t.workspaces])
    expect(Object.fromEntries(after)).toEqual({
      'github.com/acme/store#412': ['/work/shop'],
      'github.com/acme/till#7': ['/work/till']
    })
    expect(await inbox.goneBecause(before)).toEqual({ 'github.com/acme/shop#412': null })
  })
})

describe('an answer of GitHub that is not a full answer', () => {
  const withOneThing = () => {
    const inbox = inboxOfGithub()
    const id = inbox.github.idOf(
      inbox.github.issue(SHOP, 412, { by: DANA, assignees: [SAM.login] })
    )
    return { inbox, id }
  }

  const NOTHING_FOUND = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }
  const halfAnAnswer = (question: string): GithubAnswer => {
    const asked = [...question.matchAll(/(\w+): (search|repository)\(/g)]
    return answers(
      Object.fromEntries(asked.map(([, as, of]) => [as, of === 'search' ? NOTHING_FOUND : null])),
      [{ message: 'Something went wrong while executing your query.', path: [asked[0][1]] }]
    )
  }

  const oneMissing =
    (type: string) =>
    (question: string): GithubAnswer => {
      const { data } = JSON.parse(halfAnAnswer(question).body) as {
        data: Record<string, typeof NOTHING_FOUND | null>
      }
      const [as] = Object.keys(data)
      const isALook = !!data[as]
      if (isALook) data[as] = { ...NOTHING_FOUND, nodes: [null] as never[] }
      const path = isALook ? [as, 'nodes', 0] : [as, 'item']
      return answers(data, [{ type, message: 'This one was not given.', path }])
    }

  it('one thing the account may not read stops nothing: the others come in and say why they left, and that one stays as it was', async () => {
    const { inbox, id } = withOneThing()
    const till = inbox.github.issue('acme/till', 7, { by: DANA, assignees: [SAM.login] })
    expect(await inbox.look()).toHaveLength(2)
    inbox.github.mayNotBeRead.add(id)
    expect((await inbox.look()).map((t) => t.id)).toEqual([inbox.github.idOf(till)])
    till.closed = true
    expect(await inbox.goneBecause([id, inbox.github.idOf(till)])).toEqual({
      [inbox.github.idOf(till)]: 'Closed'
    })
  })

  it('a whole search the account may not read fails the look', async () => {
    const { inbox } = withOneThing()
    inbox.github.answersInstead = (question) => {
      if (!question.includes('search(')) return undefined
      const [as, ...others] = [...question.matchAll(/(\w+): search\(/g)].map(([, name]) => name)
      const data = Object.fromEntries(others.map((name) => [name, NOTHING_FOUND]))
      return answers({ ...data, [as]: null }, [
        { type: 'FORBIDDEN', message: 'Resource not accessible.', path: [as] }
      ])
    }
    await expect(inbox.look()).rejects.toThrow()
  })

  it.each<[string, (question: string) => GithubAnswer]>([
    ['an error beside an answer that looks empty', halfAnAnswer],
    ['one thing left out for any other reason', oneMissing('INTERNAL')],
    ['a server that is down', () => ({ status: 502, headers: {}, body: '' })],
    [
      'a sign-in that is not taken any more',
      () => ({ status: 401, headers: {}, body: '{"message":"Bad credentials"}' })
    ]
  ])('%s: the look and the ask why things left both fail', async (_what, instead) => {
    const { inbox, id } = withOneThing()
    inbox.github.answersInstead = instead
    await expect(inbox.look()).rejects.not.toBeInstanceOf(FeedSlowDown)
    await expect(inbox.goneBecause([id])).rejects.not.toBeInstanceOf(FeedSlowDown)
  })

  const SECONDARY = 'You have exceeded a secondary rate limit.'
  it.each<[string, GithubAnswer, number | undefined]>([
    [
      'a used-up limit waits until the time GitHub names',
      answers(null, [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }], {
        headers: {
          'X-Ratelimit-Remaining': '0',
          'X-Ratelimit-Reset': String((NOW + 25 * 60_000) / 1000)
        }
      }),
      25 * 60_000
    ],
    [
      'too many questions at once waits the seconds GitHub says',
      {
        status: 403,
        headers: { 'Retry-After': '90' },
        body: JSON.stringify({ message: SECONDARY })
      },
      90_000
    ],
    [
      'the same said in an answer that looks fine waits as long',
      answers(null, [{ message: SECONDARY }], { headers: { 'Retry-After': '60' } }),
      60_000
    ],
    [
      'one that names no time leaves the wait to Koloft',
      { status: 403, headers: {}, body: JSON.stringify({ message: SECONDARY }) },
      undefined
    ]
  ])('asked to slow down: %s', async (_what, answer, retryAfterMs) => {
    const { inbox, id } = withOneThing()
    inbox.github.answersInstead = () => answer
    const slowDown = expect.objectContaining({ constructor: FeedSlowDown, retryAfterMs })
    await expect(inbox.look()).rejects.toEqual(slowDown)
    await expect(inbox.goneBecause([id])).rejects.toEqual(slowDown)
  })

  it('an older company server that does not know which pull request closes an issue is asked with that once; its things come in, no issue steps aside there, and github.com is asked as before', async () => {
    const atWork = account(SAM.login, { host: COMPANY_SERVER })
    const inbox = inboxOfGithub({ known: [SAMS_ACCOUNT, atWork] })
    const field = 'closedByPullRequestsReferences'
    inbox.company.doesNotKnow.add(field)
    for (const server of [inbox.github, inbox.company]) {
      server.issue(SHOP, 412, { by: DANA, assignees: [SAM.login] })
      server.pull(SHOP, 398, { by: DANA, closes: [`${SHOP}#412`] })
    }
    const closers = async (who: typeof atWork): Promise<string[][]> =>
      (await inbox.look(who)).map((t) => (t.takenCareOfBy ?? []).map((p) => p.id))

    expect(await closers(atWork)).toEqual([[]])
    expect(await closers(atWork)).toEqual([[]])
    expect(await closers(SAMS_ACCOUNT)).toEqual([['github.com/acme/shop#398']])
    const askedWithIt = inbox.asked.filter((a) => a.question.includes(field)).map((a) => a.host)
    expect(askedWithIt).toEqual([COMPANY_SERVER, 'github.com'])
  })

  it('two accounts on one such server, looked at at the same time: both bring their things in', async () => {
    const accounts = [SAM.login, SAM_AT_HOME.login].map((login) =>
      account(login, { host: COMPANY_SERVER })
    )
    const inbox = inboxOfGithub({ known: accounts })
    inbox.company.doesNotKnow.add('closedByPullRequestsReferences')
    inbox.company.issue(SHOP, 1, { by: DANA, assignees: [SAM.login] })
    inbox.company.issue(SHOP, 2, { by: DANA, assignees: [SAM_AT_HOME.login] })
    const looks = await Promise.all(accounts.map((who) => inbox.look(who)))
    expect(looks.map((things) => things.map((t) => t.id))).toEqual([
      [`${COMPANY_SERVER}/acme/shop#1`],
      [`${COMPANY_SERVER}/acme/shop#2`]
    ])
  })
})
