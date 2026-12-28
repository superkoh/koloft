import { GITHUB_HOST } from '../../shared/accountLabel'
import type { GithubInboxSettings } from '../../shared/settings'
import { HOUR_MS, type Kind, type StillWaits, type StillWaitsNode, type Who } from './queries'

export interface Owner {
  login: string
  isOwn(login: string): boolean
  isInTheInbox(login: string): boolean
}

export const isBot = (who: Who | null): boolean => who?.__typename === 'Bot'

export const sameLogin = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

const withItsServer = (repository: string): string =>
  repository.split('/').length === 2 ? `${GITHUB_HOST}/${repository}` : repository

export function isOnAChosenRepository(
  thingId: string,
  { repositories, listedRepositories }: GithubInboxSettings
): boolean {
  if (repositories === 'all') return true
  const its = thingId.slice(0, thingId.lastIndexOf('#')).toLowerCase()
  const isListed = listedRepositories.some((name) => withItsServer(name).toLowerCase() === its)
  return isListed === (repositories === 'only-listed')
}

export type MyPull = 'comes-in' | 'comes-in-later' | 'never'

export function myPullNow(
  createdAt: string,
  { myPullsAfterHours: after }: GithubInboxSettings,
  now: number
): MyPull {
  if (after === 'never') return 'never'
  return now - Date.parse(createdAt) >= after * HOUR_MS ? 'comes-in' : 'comes-in-later'
}

interface Known {
  __typename: 'Issue' | 'PullRequest'
  createdAt: string
  author: Who | null
}

interface Relation {
  assigned: boolean
  toReview: boolean
  onMyRepository: boolean
}

export function kindNow(
  { __typename, createdAt, author }: Known,
  { assigned, toReview, onMyRepository }: Relation,
  owner: Owner,
  s: GithubInboxSettings,
  now: number
): Kind | undefined {
  const mine = !!author && owner.isOwn(author.login)
  if (!s.openedByBots && isBot(author)) return undefined
  if (__typename === 'Issue') {
    if (s.issuesAssigned && assigned) return 'issue-assigned'
    if (mine) return s.issuesIOpened ? 'issue-i-opened' : undefined
    return s.issuesOthersOpened && onMyRepository ? 'issue-others-opened' : undefined
  }
  if (mine) return myPullNow(createdAt, s, now) === 'comes-in' ? 'my-pull' : undefined
  if (s.pullsToReview && toReview) return 'pull-to-review'
  return s.pullsOthersOpened && onMyRepository ? 'pull-others-opened' : undefined
}

const EVERYTHING_ON: Partial<GithubInboxSettings> = {
  issuesAssigned: true,
  issuesOthersOpened: true,
  issuesIOpened: true,
  pullsOthersOpened: true,
  pullsToReview: true,
  myPullsAfterHours: 0,
  openedByBots: true
}

const relationOf = (item: StillWaitsNode, login: string, onMyRepository: boolean): Relation => ({
  assigned: !!item.assignees?.nodes.some((who) => who && sameLogin(who.login, login)),
  toReview: !!item.reviewRequests?.nodes.some((asked) => {
    const who = asked?.requestedReviewer?.login
    return !!who && sameLogin(who, login)
  }),
  onMyRepository
})

export function whyItLeft(
  { isArchived, item }: StillWaits & { item: StillWaitsNode },
  onMyRepository: boolean,
  owner: Owner,
  s: GithubInboxSettings,
  now: number,
  cameInAs: Kind | undefined
): string | null | undefined {
  if (item.merged) return 'Merged'
  if (item.closed) return 'Closed'
  if (isArchived) return null
  const relation = relationOf(item, owner.login, onMyRepository)
  if (kindNow(item, relation, owner, s, now)) return undefined
  const notAskedAnyMore =
    (cameInAs === 'issue-assigned' && !relation.assigned) ||
    (cameInAs === 'pull-to-review' && !relation.toReview)
  if (!notAskedAnyMore && kindNow(item, relation, owner, { ...s, ...EVERYTHING_ON }, now))
    return null
  if (item.__typename === 'Issue') return 'No longer assigned to you'
  return item.viewerLatestReview ? 'You reviewed it' : 'Your review is no longer asked for'
}
