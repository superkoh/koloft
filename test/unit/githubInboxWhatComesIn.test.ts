import { describe, expect, it } from 'vitest'
import type { LineThing } from '@core/inboxLine'
import type { GithubInboxSettings } from '../../src/plugins/github/shared/settings'
import type { GithubServer } from '../e2e/helpers/githubWorld'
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
  buttonsByNumber,
  inboxOfGithub,
  type InboxOfGithub
} from './helpers/githubInbox'

const OTHERS = 'acme/shop'
const MINE = 'sam-work/notes'
const MOST_FOR_ONE_ACCOUNT = 200

const WHAT_IS_ON_GITHUB: Record<string, (g: GithubServer) => unknown> = {
  'an issue assigned to me': (g) => g.issue(OTHERS, 1, { by: DANA, assignees: [SAM.login] }),
  'an issue I opened, assigned to me': (g) =>
    g.issue(OTHERS, 2, { by: SAM, assignees: [SAM.login] }),
  'an issue Dana opened on my repository': (g) => g.issue(MINE, 3, { by: DANA }),
  'an issue I opened': (g) => g.issue(OTHERS, 4, { by: SAM }),
  'an issue Dana opened somewhere else': (g) => g.issue(OTHERS, 5, { by: DANA }),
  'a pull request Dana opened on my repository': (g) => g.pull(MINE, 6, { by: DANA }),
  'a pull request that asks for my review': (g) =>
    g.pull(OTHERS, 7, { by: DANA, asks: [SAM.login] }),
  "a pull request that asks for my team's review": (g) =>
    g.pull(OTHERS, 8, { by: DANA, asksTeams: ['cashiers'] }),
  'my pull request, open for 25 hours': (g) =>
    g.pull(OTHERS, 9, { by: SAM, createdAt: ago(25 * HOUR) }),
  'my pull request, open for 23 hours': (g) =>
    g.pull(OTHERS, 10, { by: SAM, createdAt: ago(23 * HOUR) }),
  "a bot's issue on my repository": (g) => g.issue(MINE, 11, { by: BOT }),
  "a bot's issue assigned to me": (g) => g.issue(OTHERS, 12, { by: BOT, assignees: [SAM.login] }),
  "a bot's pull request on my repository": (g) => g.pull(MINE, 13, { by: BOT }),
  "a bot's pull request that asks for my review": (g) =>
    g.pull(OTHERS, 14, { by: BOT, asks: [SAM.login] }),
  'a closed issue assigned to me': (g) =>
    g.issue(OTHERS, 15, { by: DANA, assignees: [SAM.login], closed: true }),
  'an issue assigned to me on a repository nobody can change any more': (g) => {
    g.archived.add('acme/old')
    g.issue('acme/old', 16, { by: DANA, assignees: [SAM.login] })
  }
}
const NAMES = Object.keys(WHAT_IS_ON_GITHUB)

const IN_BY_DEFAULT = [
  'an issue assigned to me',
  'an issue I opened, assigned to me',
  'an issue Dana opened on my repository',
  'a pull request Dana opened on my repository',
  'a pull request that asks for my review',
  'my pull request, open for 25 hours'
]

function everyThingOnGithub(settings: Partial<GithubInboxSettings> = {}): InboxOfGithub {
  const inbox = inboxOfGithub({ settings })
  for (const put of Object.values(WHAT_IS_ON_GITHUB)) put(inbox.github)
  return inbox
}

const numberOf = (thing: LineThing): number => Number(thing.id.split('#')[1])
const byName = (names: string[]): string[] => [...names].sort()
const namesOf = (things: LineThing[]): string[] =>
  byName(things.map((thing) => NAMES[numberOf(thing) - 1]))

describe('what GitHub puts in the line', () => {
  it('as shipped: what is assigned to me, what others open on my own repositories, reviews asked of me by name and my own pull requests after a day; nothing I opened, nothing of a bot, no review asked of a team', async () => {
    expect(namesOf(await everyThingOnGithub().look())).toEqual(byName(IN_BY_DEFAULT))
  })

  it.each<[string, Partial<GithubInboxSettings>, { out?: string[]; in?: string[] }]>([
    [
      'Issues assigned to me, off',
      { issuesAssigned: false },
      { out: ['an issue assigned to me', 'an issue I opened, assigned to me'] }
    ],
    [
      'Issues others open on my repositories, off',
      { issuesOthersOpened: false },
      { out: ['an issue Dana opened on my repository'] }
    ],
    ['Issues I opened, on', { issuesIOpened: true }, { in: ['an issue I opened'] }],
    [
      'Pull requests others open on my repositories, off',
      { pullsOthersOpened: false },
      { out: ['a pull request Dana opened on my repository'] }
    ],
    [
      'Pull requests that ask for my review, off',
      { pullsToReview: false },
      { out: ['a pull request that asks for my review'] }
    ],
    [
      'Things opened by bots, on',
      { openedByBots: true },
      { in: NAMES.filter((name) => name.startsWith("a bot's")) }
    ]
  ])('%s: changes that and nothing else', async (_switch, settings, change) => {
    const expected = IN_BY_DEFAULT.filter((name) => !change.out?.includes(name))
    expect(namesOf(await everyThingOnGithub(settings).look())).toEqual(
      byName([...expected, ...(change.in ?? [])])
    )
  })

  it.each<[GithubInboxSettings['myPullsAfterHours'], number[]]>([
    [0, [1, 2, 3]],
    [24, [2, 3]],
    [72, [3]],
    ['never', []]
  ])(
    'my own pull requests open for a minute, 30 and 100 hours, set to come in after %s hours: %j come in',
    async (myPullsAfterHours, comeIn) => {
      const inbox = inboxOfGithub({ settings: { myPullsAfterHours } })
      ;[HOUR / 60, 30 * HOUR, 100 * HOUR].forEach((open, i) =>
        inbox.github.pull(OTHERS, i + 1, { by: SAM, createdAt: ago(open) })
      )
      expect((await inbox.look()).map(numberOf).sort()).toEqual(comeIn)
    }
  )

  const SHOP_AT_WORK = `${COMPANY_SERVER}/Acme/Shop`
  const [SHOP, SHOP_ADMIN, NOTES] = ['Acme/Shop', 'acme/shop-admin', MINE].map(
    (repository) => `github.com/${repository}`
  )

  it.each<[string, GithubInboxSettings['repositories'], string[], string[]]>([
    [
      'All, with lists left from before: every repository',
      'all',
      ['acme/shop'],
      [SHOP, SHOP_ADMIN, NOTES, SHOP_AT_WORK]
    ],
    [
      'Only these, a name typed in other letters and one GitHub does not know: the first, on github.com',
      'only-listed',
      ['acme/SHOP', 'acme/never-was'],
      [SHOP]
    ],
    ['Only these, my own one: that one', 'only-listed', ['Sam-Work/Notes'], [NOTES]],
    [
      'Only these, with the address of the company server first: that one there',
      'only-listed',
      ['Git.Acme.test/acme/shop'],
      [SHOP_AT_WORK]
    ],
    [
      'Only these, pasted as web addresses: those',
      'only-listed',
      [
        'https://github.com/Acme/Shop.git',
        'https://www.github.com/acme/shop-admin/',
        `https://${COMPANY_SERVER}/acme/shop`
      ],
      [SHOP, SHOP_ADMIN, SHOP_AT_WORK]
    ],
    ['Only these, with an empty list: none', 'only-listed', [], []],
    [
      'All except these: every other one, that of the same name on the company server too',
      'all-but-listed',
      ['acme/SHOP', 'https://github.com/sam-work/notes'],
      [SHOP_ADMIN, SHOP_AT_WORK]
    ],
    [
      'All except these, with the address of the company server first: every one but that',
      'all-but-listed',
      ['Git.Acme.test/acme/shop'],
      [SHOP, SHOP_ADMIN, NOTES]
    ]
  ])(
    'Repositories set to %s, and from those only what the switches let in',
    async (_what, repositories, typed, comeIn) => {
      const theOtherList = ['acme/shop-admin']
      const atWork = account(SAM.login, { host: COMPANY_SERVER })
      const inbox = inboxOfGithub({
        known: [SAMS_ACCOUNT, atWork],
        settings: {
          repositories,
          repositoryLists: {
            'only-listed': theOtherList,
            'all-but-listed': theOtherList,
            ...(repositories !== 'all' && { [repositories]: typed })
          }
        }
      })
      const ofOthers = [
        [inbox.github, 'Acme/Shop'],
        [inbox.github, 'acme/shop-admin'],
        [inbox.company, 'Acme/Shop']
      ] as const
      for (const [server, repository] of ofOthers) {
        server.issue(repository, 1, { by: DANA, assignees: [SAM.login] })
        server.issue(repository, 2, { by: DANA })
      }
      inbox.github.issue(MINE, 1, { by: DANA })
      inbox.github.issue(MINE, 2, { by: SAM })
      const seen = [...(await inbox.look()), ...(await inbox.look(atWork))]
      expect(byName(seen.map(({ id }) => id))).toEqual(byName(comeIn.map((r) => `${r}#1`)))
    }
  )

  it('my other account is me, not somebody else, though it is not on in the Inbox: its issue on my repository stays out, and its pull request that asks for my review is one of my own', async () => {
    const inbox = inboxOfGithub({ known: [SAMS_ACCOUNT, account(SAM_AT_HOME.login)] })
    inbox.settings.accounts = [SAMS_ACCOUNT.id]
    inbox.github.issue(MINE, 1, { by: SAM_AT_HOME })
    inbox.github.pull(MINE, 2, {
      by: SAM_AT_HOME,
      asks: [SAM.login],
      createdAt: ago(HOUR)
    })
    inbox.github.pull(MINE, 3, {
      by: SAM_AT_HOME,
      asks: [SAM.login],
      createdAt: ago(3 * DAY)
    })
    inbox.github.issue(MINE, 4, { by: KIM })
    expect(buttonsByNumber(await inbox.look())).toEqual({ 3: 'Finish it', 4: 'Work on it' })
  })

  it('an issue two of my accounts see has one name; the same owner, repository and number on two servers are two things, each started in the workspace of its own server', async () => {
    const atHome = account(SAM_AT_HOME.login)
    const atWork = account(SAM.login, { host: COMPANY_SERVER })
    const inbox = inboxOfGithub({
      known: [SAMS_ACCOUNT, atHome, atWork],
      sidebar: {
        '/work/public-shop': 'github.com/Acme/Shop',
        '/work/company-shop': `${COMPANY_SERVER}/acme/shop`,
        '/work/other': 'github.com/acme/other'
      }
    })
    for (const server of [inbox.github, inbox.company])
      server.issue(OTHERS, 12, { by: DANA, assignees: [SAM.login, SAM_AT_HOME.login] })

    const seen = await Promise.all([SAMS_ACCOUNT, atHome, atWork].map((who) => inbox.look(who)))
    expect(seen.flat().map(({ id, workspaces }) => ({ id, workspaces }))).toEqual([
      { id: 'github.com/acme/shop#12', workspaces: ['/work/public-shop'] },
      { id: 'github.com/acme/shop#12', workspaces: ['/work/public-shop'] },
      { id: `${COMPANY_SERVER}/acme/shop#12`, workspaces: ['/work/company-shop'] }
    ])
  })

  it('one account brings at most 200 things, those something happened to last, whatever kind they are; one found two ways takes one place', async () => {
    const inbox = inboxOfGithub()
    for (let n = 1; n <= 450; n++) {
      const made = { by: DANA, createdAt: ago(9 * DAY), updatedAt: NOW - n * 60_000 }
      if (n % 3 === 0) inbox.github.issue(MINE, n, made)
      else if (n % 3 === 1)
        inbox.github.issue(n % 2 ? MINE : OTHERS, n, { ...made, assignees: [SAM.login] })
      else inbox.github.pull(OTHERS, n, { ...made, asks: [SAM.login] })
    }
    const seen = (await inbox.look()).map(numberOf)
    expect(seen.sort((a, b) => a - b)).toEqual(
      Array.from({ length: MOST_FOR_ONE_ACCOUNT }, (_, i) => i + 1)
    )
  })

  it('what bots open takes none of those places: with far fewer than 200 things, an old pull request of a person comes in behind 250 newer ones of bots', async () => {
    const inbox = inboxOfGithub()
    const minutesAgo = (n: number) => ({ createdAt: ago(9 * DAY), updatedAt: ago(n * 60_000) })
    for (let n = 1; n <= 5; n++)
      inbox.github.issue(OTHERS, 500 + n, {
        by: DANA,
        assignees: [SAM.login],
        ...minutesAgo(n)
      })
    for (let n = 1; n <= 110; n++) inbox.github.issue(MINE, n, { by: DANA, ...minutesAgo(n) })
    for (let n = 1; n <= 250; n++)
      inbox.github.pull(MINE, 1000 + n, { by: BOT, ...minutesAgo(200 + n) })
    inbox.github.pull(MINE, 5000, { by: DANA, ...minutesAgo(5000) })
    const seen = (await inbox.look()).map(numberOf)
    expect(seen).toContain(5000)
    expect(seen).toHaveLength(116)
  })

  it.each<[string, GithubInboxSettings['repositories'], string[]]>([
    ['Only these, the quiet ones', 'only-listed', ['acme/quiet', 'sam-work/quiet']],
    ['All except these, the busy ones', 'all-but-listed', ['acme/busy', 'sam-work/busy']]
  ])(
    '%s: an old issue assigned to me and an old pull request on my own repository come in behind 600 newer ones on each busy repository, of which GitHub sends none',
    async (_what, repositories, typed) => {
      const inbox = inboxOfGithub()
      Object.assign(inbox.settings, {
        repositories,
        repositoryLists: { ...inbox.settings.repositoryLists, [repositories]: typed }
      })
      const put = (repository: 'quiet' | 'busy', n: number): void => {
        const made = { by: DANA, createdAt: ago(9 * DAY), updatedAt: ago(n * 60_000) }
        inbox.github.issue(`acme/${repository}`, n, { ...made, assignees: [SAM.login] })
        inbox.github.pull(`sam-work/${repository}`, n, made)
      }
      for (let n = 1; n <= 600; n++) put('busy', n)
      put('quiet', 700)
      expect(byName((await inbox.look()).map(({ id }) => id))).toEqual([
        'github.com/acme/quiet#700',
        'github.com/sam-work/quiet#700'
      ])
      const sent = inbox.asked.map(({ as, question }) => inbox.github.answer(as, question).body)
      expect(sent.join()).toContain('/quiet/')
      expect(sent.join()).not.toContain('/busy/')
    }
  )

  it('a repository full of what bots opened is read five pages deep at most, and what was found by then comes in', async () => {
    const inbox = inboxOfGithub()
    inbox.github.pull(MINE, 1, { by: DANA, createdAt: ago(9 * DAY), updatedAt: ago(1) })
    for (let n = 2; n <= 800; n++)
      inbox.github.pull(MINE, n, { by: BOT, createdAt: ago(9 * DAY), updatedAt: ago(n) })
    expect((await inbox.look()).map(numberOf)).toEqual([1])
    expect(inbox.asked).toHaveLength(5)
  })
})
