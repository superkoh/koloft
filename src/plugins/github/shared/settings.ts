import { setting, type SettingKeys } from '@core/settings'
import { isRecord, stringsIn } from '@shared/workbenchState'

export const LOOKS_EVERY_MIN = [1, 5, 15, 60] as const
export const MY_PULLS_AFTER_HOURS = [0, 24, 72] as const
export const WAYS_TO_LIST = ['only-listed', 'all-but-listed'] as const
export type WayToList = (typeof WAYS_TO_LIST)[number]

export interface GithubInboxSettings {
  accounts: string[]
  everyMin: (typeof LOOKS_EVERY_MIN)[number]
  repositories: 'all' | WayToList
  repositoryLists: Record<WayToList, string[]>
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
  repositoryLists: { 'only-listed': [], 'all-but-listed': [] },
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
  const lists = isRecord(saved.repositoryLists) ? saved.repositoryLists : {}
  const d = DEFAULT_GITHUB_INBOX
  const isOn = (key: keyof GithubInboxSettings): boolean =>
    oneOf([true, false], saved[key], d[key] === true)
  return {
    accounts: [...new Set(stringsIn(saved.accounts))],
    everyMin: oneOf(LOOKS_EVERY_MIN, saved.everyMin, d.everyMin),
    repositories: oneOf(['all', ...WAYS_TO_LIST], saved.repositories, d.repositories),
    repositoryLists: {
      'only-listed': stringsIn(lists['only-listed']),
      'all-but-listed': stringsIn(lists['all-but-listed'])
    },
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
