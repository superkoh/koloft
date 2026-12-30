// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { registerSettings } from '@core/settings'
import { PLUGINS } from '@plugins/list'
import { PLUGIN_SETTINGS } from '@plugins/settings'
import { gitAccountId } from '@shared/gitAccountOps'
import type { GitAccountView, Settings } from '@shared/types'
import { GithubInboxSettingsBlock } from '../../src/plugins/github/renderer/inboxSettings'
import type {
  InboxRepository,
  RepositoriesOfWorkspaces
} from '../../src/plugins/github/shared/inboxRepositories'
import {
  DEFAULT_GITHUB_INBOX,
  type GithubInboxSettings
} from '../../src/plugins/github/shared/settings'
import { useStore } from '../../src/renderer/src/store'

const COMPANY_SERVER = 'git.acme.test'

function signedIn(login: string, host: string, more: Partial<GitAccountView> = {}): GitAccountView {
  return {
    id: gitAccountId(host, login),
    platform: host === 'github.com' ? 'github' : 'ghes',
    url: `https://${host}`,
    host,
    login,
    default: false,
    status: 'ok',
    addedAt: 1,
    usedBy: [],
    ...more
  }
}

const ACCOUNTS = [
  signedIn('sam-work', 'github.com'),
  signedIn('sam-work', COMPANY_SERVER),
  signedIn('sam-there', 'github.com', { machine: 'box' }),
  signedIn('sam-lab', 'gitlab.com', { platform: 'gitlab' })
]
const PUBLIC = 'sam-work'
const COMPANY = `sam-work (${COMPANY_SERVER})`

const RENAMED = 'github.com/acme/shop-as-the-clone-calls-it'
const REPOSITORIES: InboxRepository[] = [
  { name: 'github.com/Acme/Shop', names: ['github.com/acme/shop', RENAMED] },
  { name: 'github.com/sam-work/notes', names: ['github.com/sam-work/notes'] },
  { name: `${COMPANY_SERVER}/acme/shop`, names: [`${COMPANY_SERVER}/acme/shop`] },
  { name: 'gitlab.com/acme/shop', names: ['gitlab.com/acme/shop'] }
]
const CANNOT_BE_TOLD = [
  { place: 'vendor-kit', mayBeOneOf: ['gitlab.com/lee-ray/kit', 'github.com/kim-fox/kit'] },
  {
    place: 'all/till',
    mayBeOneOf: [`${COMPANY_SERVER}/kim-fox/till`, `${COMPANY_SERVER}/lee-ray/till`]
  },
  { place: 'lab-kit', mayBeOneOf: ['gitlab.com/kim-fox/kit', 'gitlab.com/lee-ray/kit'] }
]
const [SHOP, NOTES, SHOP_AT_WORK] = ['Acme/Shop', 'sam-work/notes', `${COMPANY_SERVER}/acme/shop`]

let saved: GithubInboxSettings[]
let tellAccounts: (all: GitAccountView[]) => void
let tellRepositories: (all: RepositoriesOfWorkspaces) => void

beforeEach(async () => {
  saved = []
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      settings: {
        set: async ({ githubInbox }: Partial<Settings>) => void saved.push(githubInbox!)
      },
      gitAccounts: {
        list: async () => ACCOUNTS,
        onUpdate: (listener: typeof tellAccounts) => {
          tellAccounts = listener
          return () => {}
        }
      },
      github: {
        inboxRepositories: async () => ({ listed: REPOSITORIES, cannotBeTold: CANNOT_BE_TOLD }),
        onInboxRepositories: (listener: typeof tellRepositories) => {
          tellRepositories = listener
          return () => {}
        }
      }
    }
  })
  useStore.setState({
    settings: { ...useStore.getState().settings, githubInbox: DEFAULT_GITHUB_INBOX }
  })
  await act(async () => void render(<GithubInboxSettingsBlock />))
})

afterEach(cleanup)

const switches = (): Record<string, boolean> =>
  Object.fromEntries(
    screen
      .getAllByRole<HTMLInputElement>('switch')
      .map((s) => [s.getAttribute('aria-label')!, s.checked])
  )
const press = (name: string): void => void fireEvent.click(screen.getByRole('switch', { name }))
const choices = (of: string): HTMLElement => screen.getByRole('group', { name: of })
const picked = (of: string): string | null =>
  within(choices(of)).getByRole('button', { pressed: true }).textContent

describe('GitHub in Settings ▸ Inbox', () => {
  it('shows a switch for each GitHub account of this Mac, all off at first, every kind of thing with the choice it ships with, no repositories while no account is on, and says that an account signed in only on another machine has to be signed in here', () => {
    expect(switches()).toEqual({
      [PUBLIC]: false,
      [COMPANY]: false,
      'Issues assigned to me': true,
      'Issues others open on my repositories': true,
      'Issues I opened': false,
      'Pull requests others open on my repositories': true,
      'Pull requests that ask for my review': true,
      'Things opened by bots': false
    })
    expect(picked('Check for news every')).toBe('5 min')
    expect(picked('My own pull requests')).toBe('After 24 h')
    expect(screen.queryByText('Repositories')).toBeNull()
    expect(
      screen.getByText(/signed in only on a remote machine.*Sign in to it on\s+this Mac/)
    ).toBeTruthy()
  })

  it('turning accounts on and off saves which are on, by who they are, and leaves the rest alone', () => {
    press(COMPANY)
    press(PUBLIC)
    press(COMPANY)
    const [company, both, publicOnly] = saved
    expect(company).toEqual({
      ...DEFAULT_GITHUB_INBOX,
      accounts: [`${COMPANY_SERVER}/sam-work`]
    })
    expect([...both.accounts].sort()).toEqual(['git.acme.test/sam-work', 'github.com/sam-work'])
    expect(publicOnly.accounts).toEqual(['github.com/sam-work'])
    expect(switches()).toMatchObject({ [PUBLIC]: true, [COMPANY]: false })
  })

  it.each<[string, () => void, Partial<GithubInboxSettings>]>([
    ['Issues assigned to me', () => press('Issues assigned to me'), { issuesAssigned: false }],
    [
      'Issues others open on my repositories',
      () => press('Issues others open on my repositories'),
      { issuesOthersOpened: false }
    ],
    ['Issues I opened', () => press('Issues I opened'), { issuesIOpened: true }],
    [
      'Pull requests others open on my repositories',
      () => press('Pull requests others open on my repositories'),
      { pullsOthersOpened: false }
    ],
    [
      'Pull requests that ask for my review',
      () => press('Pull requests that ask for my review'),
      { pullsToReview: false }
    ],
    ['Things opened by bots', () => press('Things opened by bots'), { openedByBots: true }],
    [
      'My own pull requests, right away',
      () => fireEvent.click(within(choices('My own pull requests')).getByText('Right away')),
      { myPullsAfterHours: 0 }
    ],
    [
      'My own pull requests, never',
      () => fireEvent.click(within(choices('My own pull requests')).getByText('Never')),
      { myPullsAfterHours: 'never' }
    ],
    [
      'Check for news every 15 min',
      () => fireEvent.click(within(choices('Check for news every')).getByText('15 min')),
      { everyMin: 15 }
    ]
  ])('%s: a click saves that and nothing else', (_what, click, change) => {
    click()
    expect(saved).toEqual([{ ...DEFAULT_GITHUB_INBOX, ...change }])
  })

  describe('Repositories', () => {
    const turnOn = async (...accounts: string[]): Promise<void> => {
      for (const name of accounts) await act(async () => press(name))
      saved = []
    }
    const shown = (): Record<string, boolean> =>
      Object.fromEntries(
        within(choices('Repositories'))
          .getAllByRole<HTMLInputElement>('switch')
          .map((s) => [s.getAttribute('aria-label')!, s.checked])
      )
    const off = (): string[] => useStore.getState().settings.githubInbox.repositoriesOff

    it.each<[string, string[], string[]]>([
      ['github.com, as owner/name', [PUBLIC], [SHOP, NOTES]],
      ['the company server, with the server first', [COMPANY], [SHOP_AT_WORK]],
      ['both, each written its own way', [PUBLIC, COMPANY], [SHOP, NOTES, SHOP_AT_WORK]]
    ])(
      'shows those of my workspaces on the servers where an account is on, all switched on: %s',
      async (_what, accounts, names) => {
        await turnOn(...accounts)
        expect(shown()).toEqual(Object.fromEntries(names.map((name) => [name, true])))
      }
    )

    it('a switch turns off that one alone, under every name it goes by, and on again; one of the same name on the company server is another one', async () => {
      await turnOn(PUBLIC, COMPANY)
      press(SHOP_AT_WORK)
      press(SHOP)
      expect(shown()).toEqual({ [SHOP]: false, [NOTES]: true, [SHOP_AT_WORK]: false })
      expect([...off()].sort()).toEqual(
        [RENAMED, 'github.com/acme/shop', `${COMPANY_SERVER}/acme/shop`].sort()
      )
      press(SHOP)
      expect(shown()).toEqual({ [SHOP]: true, [NOTES]: true, [SHOP_AT_WORK]: false })
      expect(saved.at(-1)).toEqual({
        ...DEFAULT_GITHUB_INBOX,
        accounts: saved.at(-1)!.accounts,
        repositoriesOff: [`${COMPANY_SERVER}/acme/shop`]
      })
    })

    it('one turned off under the name it had before is shown off', async () => {
      await turnOn(PUBLIC)
      act(() =>
        useStore.setState(({ settings }) => ({
          settings: {
            ...settings,
            githubInbox: { ...settings.githubInbox, repositoriesOff: [RENAMED] }
          }
        }))
      )
      expect(shown()).toEqual({ [SHOP]: false, [NOTES]: true })
    })

    const IT_HAS =
      'It has several remotes, and Koloft cannot tell which one is yours. Name that one origin: git remote rename <its name> origin'

    it.each<[string, string[], string]>([
      ['github.com', [PUBLIC], `Not in the list: vendor-kit. ${IT_HAS}`],
      ['the company server', [COMPANY], `Not in the list: all/till. ${IT_HAS}`],
      [
        'both',
        [PUBLIC, COMPANY],
        `Not in the list: vendor-kit, all/till. ${IT_HAS.replace('It', 'Each')}`
      ]
    ])(
      'names each clone that cannot be told and may be on a server where an account is on, and how to help, as long as there is one: %s',
      async (_what, accounts, says) => {
        const note = (): string | null | undefined =>
          screen.queryByText(/^Not in the list/)?.textContent
        await turnOn(...accounts)
        expect(note()).toBe(says)
        act(() => tellRepositories({ listed: REPOSITORIES, cannotBeTold: [] }))
        expect(note()).toBeUndefined()
      }
    )

    it('follows the workspaces while the page is open, and says so when none of them has a repository for an account that is on', async () => {
      await turnOn(PUBLIC)
      act(() => tellRepositories({ listed: REPOSITORIES.slice(1), cannotBeTold: [] }))
      expect(shown()).toEqual({ [NOTES]: true })
      act(() => tellRepositories({ listed: REPOSITORIES.slice(2), cannotBeTold: [] }))
      expect(screen.queryByRole('group', { name: 'Repositories' })).toBeNull()
      expect(screen.getByText(/None of your workspaces has a GitHub repository/)).toBeTruthy()
    })
  })

  it('an account signed in while the page is open shows up, off', () => {
    act(() => tellAccounts([...ACCOUNTS, signedIn('sam-home', 'github.com')]))
    expect(switches()).toMatchObject({ 'sam-home': false })
  })
})

describe('what was saved about GitHub in the Inbox', () => {
  const read = (githubInbox: unknown): unknown =>
    registerSettings(PLUGINS, PLUGIN_SETTINGS).clean({ githubInbox }).githubInbox

  it('nothing saved, or something broken, reads as shipped, with every account off; what is still good is kept', () => {
    expect(read(undefined)).toEqual(DEFAULT_GITHUB_INBOX)
    expect(DEFAULT_GITHUB_INBOX.accounts).toEqual([])
    for (const broken of [null, 'on', 7, []]) expect(read(broken)).toEqual(DEFAULT_GITHUB_INBOX)
    expect(
      read({
        accounts: ['github.com/sam-work', 7, null, 'github.com/sam-work'],
        everyMin: 2,
        repositoriesOff: ['github.com/acme/shop', 7, null, 'github.com/acme/shop'],
        issuesAssigned: 'no',
        issuesIOpened: true,
        myPullsAfterHours: 'soon',
        openedByBots: 1
      })
    ).toEqual({
      ...DEFAULT_GITHUB_INBOX,
      accounts: ['github.com/sam-work'],
      repositoriesOff: ['github.com/acme/shop'],
      issuesIOpened: true
    })
    const chosen = {
      ...DEFAULT_GITHUB_INBOX,
      everyMin: 60,
      repositoriesOff: ['github.com/acme/shop', 'github.com/acme/till'],
      myPullsAfterHours: 'never'
    }
    expect(read(chosen)).toEqual(chosen)
  })
})
