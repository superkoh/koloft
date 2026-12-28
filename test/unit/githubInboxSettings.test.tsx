// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { registerSettings } from '@core/settings'
import { PLUGINS } from '@plugins/list'
import { PLUGIN_SETTINGS } from '@plugins/settings'
import { gitAccountId } from '@shared/gitAccountOps'
import type { GitAccountView, Settings } from '@shared/types'
import { GithubInboxSettingsBlock } from '../../src/plugins/github/renderer/inboxSettings'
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

let saved: GithubInboxSettings[]
let tellAccounts: (all: GitAccountView[]) => void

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
  it('shows a switch for each GitHub account of this Mac, all off at first, every kind of thing with the choice it ships with, and says that an account signed in only on another machine has to be signed in here', () => {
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
    expect(picked('Repositories')).toBe('All')
    expect(screen.queryByRole('textbox')).toBeNull()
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

  it('Repositories: Only these and All except these share one list, typed one per line in a box with the name of the choice, and saved when the box is left, not while typing', () => {
    const pick = (choice: string): void =>
      void fireEvent.click(within(choices('Repositories')).getByText(choice))
    const box = (name: string): HTMLTextAreaElement => screen.getByRole('textbox', { name })
    const onlyThese = { ...DEFAULT_GITHUB_INBOX, repositories: 'only-listed' }
    const listedRepositories = ['acme/shop', `${COMPANY_SERVER}/acme/till`]

    pick('Only these')
    expect(saved).toEqual([onlyThese])
    act(() => box('Only these').focus())
    fireEvent.change(box('Only these'), {
      target: { value: ` acme/shop \n\n${COMPANY_SERVER}/acme/till\n` }
    })
    expect(saved).toHaveLength(1)
    act(() => box('Only these').blur())
    expect(saved.slice(1)).toEqual([{ ...onlyThese, listedRepositories }])

    pick('All except these')
    expect(box('All except these').value).toBe(listedRepositories.join('\n'))
    pick('All')
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(saved.slice(2)).toEqual([
      { ...DEFAULT_GITHUB_INBOX, listedRepositories, repositories: 'all-but-listed' },
      { ...DEFAULT_GITHUB_INBOX, listedRepositories }
    ])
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
        repositories: 'some',
        listedRepositories: ['acme/shop', 7, null],
        issuesAssigned: 'no',
        issuesIOpened: true,
        myPullsAfterHours: 'soon',
        openedByBots: 1
      })
    ).toEqual({
      ...DEFAULT_GITHUB_INBOX,
      accounts: ['github.com/sam-work'],
      listedRepositories: ['acme/shop'],
      issuesIOpened: true
    })
    const chosen = {
      ...DEFAULT_GITHUB_INBOX,
      everyMin: 60,
      repositories: 'only-listed',
      myPullsAfterHours: 'never'
    }
    expect(read(chosen)).toEqual(chosen)
  })
})
