import { describe, expect, it } from 'vitest'
import type { LineThing } from '@core/inboxLine'
import type { GithubInboxSettings } from '../../src/plugins/github/shared/settings'
import type { GithubServer, Person } from '../e2e/helpers/githubWorld'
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

  it.each<[string, Partial<GithubInboxSettings>, string[]]>([
    [
      'All, with a list left from before: every repository',
      { repositories: 'all', listedRepositories: ['acme/shop'] },
      ['github.com/Acme/Shop', 'github.com/acme/shop-admin', `${COMPANY_SERVER}/Acme/Shop`]
    ],
    [
      'Only these, with a name typed in other letters: that one on github.com',
      { repositories: 'only-listed', listedRepositories: ['acme/SHOP'] },
      ['github.com/Acme/Shop']
    ],
    [
      'Only these, with the address of the company server first: that one there',
      { repositories: 'only-listed', listedRepositories: ['Git.Acme.test/acme/shop'] },
      [`${COMPANY_SERVER}/Acme/Shop`]
    ],
    ['Only these, with an empty list: none', { repositories: 'only-listed' }, []],
    [
      'All except these: every other one, that of the same name on the company server too',
      { repositories: 'all-but-listed', listedRepositories: ['acme/SHOP'] },
      ['github.com/acme/shop-admin', `${COMPANY_SERVER}/Acme/Shop`]
    ],
    [
      'All except these, with the address of the company server first: every one but that',
      { repositories: 'all-but-listed', listedRepositories: ['Git.Acme.test/acme/shop'] },
      ['github.com/Acme/Shop', 'github.com/acme/shop-admin']
    ]
  ])(
    'Repositories set to %s, and from those only what the switches let in',
    async (_what, settings, repositories) => {
      const atWork = account(SAM.login, { host: COMPANY_SERVER })
      const inbox = inboxOfGithub({ known: [SAMS_ACCOUNT, atWork], settings })
      const repositoriesOn = [
        [inbox.github, 'Acme/Shop'],
        [inbox.github, 'acme/shop-admin'],
        [inbox.company, 'Acme/Shop']
      ] as const
      for (const [server, repository] of repositoriesOn) {
        server.issue(repository, 1, { by: DANA, assignees: [SAM.login] })
        server.issue(repository, 2, { by: SAM })
      }
      const seen = [...(await inbox.look()), ...(await inbox.look(atWork))]
      expect(byName(seen.map(({ id }) => id))).toEqual(byName(repositories.map((r) => `${r}#1`)))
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

  it.each<[string, { on: string; by: Person }, Partial<GithubInboxSettings>]>([
    ['bots', { on: MINE, by: BOT }, {}],
    [
      'people on a repository that is left out',
      { on: 'sam-work/noisy', by: KIM },
      { repositories: 'all-but-listed', listedRepositories: ['sam-work/noisy'] }
    ]
  ])(
    'what does not come in takes none of those places: with far fewer than 200 things, an old pull request of a person comes in behind 250 newer ones of %s',
    async (_whose, { on, by }, settings) => {
      const inbox = inboxOfGithub({ settings })
      const minutesAgo = (n: number) => ({ createdAt: ago(9 * DAY), updatedAt: ago(n * 60_000) })
      for (let n = 1; n <= 5; n++)
        inbox.github.issue(OTHERS, 500 + n, {
          by: DANA,
          assignees: [SAM.login],
          ...minutesAgo(n)
        })
      for (let n = 1; n <= 110; n++) inbox.github.issue(MINE, n, { by: DANA, ...minutesAgo(n) })
      for (let n = 1; n <= 250; n++) inbox.github.pull(on, 1000 + n, { by, ...minutesAgo(200 + n) })
      inbox.github.pull(MINE, 5000, { by: DANA, ...minutesAgo(5000) })
      const seen = (await inbox.look()).map(numberOf)
      expect(seen).toContain(5000)
      expect(seen).toHaveLength(116)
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
