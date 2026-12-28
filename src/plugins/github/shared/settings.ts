import { setting, type SettingKeys } from '@core/settings'
import { isRecord, stringsIn } from '@shared/workbenchState'

export const LOOKS_EVERY_MIN = [1, 5, 15, 60] as const
export const MY_PULLS_AFTER_HOURS = [0, 24, 72] as const
export const WHICH_REPOSITORIES = ['all', 'only-listed', 'all-but-listed'] as const

export interface GithubInboxSettings {
  accounts: string[]
  everyMin: (typeof LOOKS_EVERY_MIN)[number]
  repositories: (typeof WHICH_REPOSITORIES)[number]
  listedRepositories: string[]
  issuesAssigned: boolean
  issuesOthersOpened: boolean
  issuesIOpened: boolean
  pullsOthersOpened: boolean
  pullsToReview: boolean
  myPullsAfterHours: (typeof MY_PULLS_AFTER_HOURS)[number] | 'never'
  openedByBots: boolean
}

export const DEFAULT_GITHUB_INBOX: GithubInboxSettings = {
  accounts: [],
  everyMin: 5,
  repositories: 'all',
  listedRepositories: [],
  issuesAssigned: true,
  issuesOthersOpened: true,
  issuesIOpened: false,
  pullsOthersOpened: true,
  pullsToReview: true,
  myPullsAfterHours: 24,
  openedByBots: false
}

const oneOf = <T>(allowed: readonly T[], raw: unknown, otherwise: T): T =>
  allowed.find((value) => value === raw) ?? otherwise

function cleanGithubInbox(raw: unknown): GithubInboxSettings {
  const saved = isRecord(raw) ? raw : {}
  const d = DEFAULT_GITHUB_INBOX
  const isOn = (key: keyof GithubInboxSettings): boolean =>
    oneOf([true, false], saved[key], d[key] === true)
  return {
    accounts: [...new Set(stringsIn(saved.accounts))],
    everyMin: oneOf(LOOKS_EVERY_MIN, saved.everyMin, d.everyMin),
    repositories: oneOf(WHICH_REPOSITORIES, saved.repositories, d.repositories),
    listedRepositories: stringsIn(saved.listedRepositories),
    issuesAssigned: isOn('issuesAssigned'),
    issuesOthersOpened: isOn('issuesOthersOpened'),
    issuesIOpened: isOn('issuesIOpened'),
    pullsOthersOpened: isOn('pullsOthersOpened'),
    pullsToReview: isOn('pullsToReview'),
    myPullsAfterHours: oneOf(
      [...MY_PULLS_AFTER_HOURS, 'never'],
      saved.myPullsAfterHours,
      d.myPullsAfterHours
    ),
    openedByBots: isOn('openedByBots')
  }
}

export const SETTINGS = {
  githubInbox: setting<GithubInboxSettings>({
    default: DEFAULT_GITHUB_INBOX,
    clean: cleanGithubInbox,
    keptOnReset: true
  })
} satisfies SettingKeys
