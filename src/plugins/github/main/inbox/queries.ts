import type { GithubInboxSettings } from '../../shared/settings'
import type { WhereToSearch } from './chosenRepositories'

export const CLOSING_PULLS_FIELD = 'closedByPullRequestsReferences'

export const HOUR_MS = 3_600_000

export type Kind =
  | 'issue-assigned'
  | 'issue-others-opened'
  | 'issue-i-opened'
  | 'pull-to-review'
  | 'pull-others-opened'
  | 'my-pull'

export interface Who {
  __typename: string
  login: string
  name?: string | null
}

interface Said {
  createdAt: string
  bodyText: string
  author: Who | null
}

export interface Happened {
  createdAt: string
  actor: Who | null
  asked?: { login?: string } | null
}

interface Reviewed extends Said {
  state: string
}

interface List<T> {
  nodes: (T | null)[]
}

interface Repo {
  nameWithOwner: string
}

interface Opened {
  url: string
  number: number
  closed: boolean
  createdAt: string
  repository: Repo
  author: Who | null
}

export interface ClosingPullNode extends Opened {
  headRefName: string
  isCrossRepository: boolean
  headRepository: Repo | null
}

export interface ItemNode extends Opened {
  __typename: 'Issue' | 'PullRequest'
  title: string
  bodyText: string
  updatedAt: string
  comments: List<Said>
  events: List<Happened>
  closedByPullRequestsReferences?: List<ClosingPullNode> | null
}

export interface PullNode extends ItemNode, ClosingPullNode {
  __typename: 'PullRequest'
  reviews: List<Reviewed> | null
}

export interface Page {
  pageInfo: { hasNextPage: boolean; endCursor: string | null }
  nodes: (ItemNode | PullNode | Record<string, never> | null)[]
}

const WHO = '{ __typename login ... on User { name } }'
const SAID = `createdAt bodyText author ${WHO}`

const HEAD_OF_A_PULL = 'headRefName isCrossRepository headRepository { nameWithOwner }'

const ITEM = `__typename url number title bodyText closed createdAt updatedAt
author ${WHO}
repository { nameWithOwner }
comments(last: 5) { nodes { ${SAID} } }
`

const REVIEWS = (last: number): string =>
  `reviews(last: ${last}, states: [APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED]) {
  nodes { state createdAt: submittedAt bodyText author ${WHO} }
}`

const EVENTS_OF_AN_ISSUE = `
  ... on ReopenedEvent { createdAt actor ${WHO} }
  ... on AssignedEvent { createdAt actor ${WHO} asked: assignee { ... on User { login } } }`

const EVENTS_OF_A_PULL = `${EVENTS_OF_AN_ISSUE}
  ... on ReviewRequestedEvent {
    createdAt actor ${WHO} asked: requestedReviewer { ... on User { login } }
  }`

const CLOSING_PULLS = `${CLOSING_PULLS_FIELD}(first: 10) {
  nodes { url number closed createdAt repository { nameWithOwner } author ${WHO} ${HEAD_OF_A_PULL} }
}`

const nodesOf = (knowsClosingPulls: boolean): string => `
... on Issue {
  ${ITEM} ${knowsClosingPulls ? CLOSING_PULLS : ''}
  events: timelineItems(last: 10, itemTypes: [REOPENED_EVENT, ASSIGNED_EVENT]) {
    nodes { ${EVENTS_OF_AN_ISSUE} }
  }
}
... on PullRequest {
  ${ITEM} ${HEAD_OF_A_PULL} ${REVIEWS(5)}
  events: timelineItems(
    last: 10, itemTypes: [REOPENED_EVENT, ASSIGNED_EVENT, REVIEW_REQUESTED_EVENT]
  ) { nodes { ${EVENTS_OF_A_PULL} } }
}`

export function searchesFor(
  s: GithubInboxSettings,
  { everywhere, onMine }: WhereToSearch,
  now: number
): SearchPage[] {
  const after = s.myPullsAfterHours
  const openedBefore =
    after === 'never' || after === 0
      ? ''
      : ` created:<${new Date(now - after * HOUR_MS).toISOString().replace(/\.\d+Z$/, 'Z')}`
  const searches: [Kind, boolean, string, string | null][] = [
    ['issue-assigned', s.issuesAssigned, 'is:issue assignee:@me', everywhere],
    ['issue-others-opened', s.issuesOthersOpened, 'is:issue -author:@me', onMine],
    ['issue-i-opened', s.issuesIOpened, 'is:issue author:@me', everywhere],
    ['pull-to-review', s.pullsToReview, 'is:pr user-review-requested:@me', everywhere],
    ['pull-others-opened', s.pullsOthersOpened, 'is:pr -author:@me', onMine],
    ['my-pull', after !== 'never', `is:pr author:@me${openedBefore}`, everywhere]
  ]
  return searches.flatMap(([kind, on, what, where]) =>
    on && where !== null ? { kind, search: what + where } : []
  )
}

export interface SearchPage {
  kind: Kind
  search: string
  after?: string
}

export const aliasOf = (kind: Kind): string => kind.replaceAll('-', '_')

export function lookQuery(
  pages: SearchPage[],
  perPage: number,
  knowsClosingPulls: boolean
): string {
  const asked = pages.map(({ kind, search, after }) => {
    const words = JSON.stringify(`is:open archived:false ${search} sort:updated-desc`)
    const from = after ? `, after: ${JSON.stringify(after)}` : ''
    return `${aliasOf(kind)}: search(type: ISSUE, first: ${perPage}, query: ${words}${from}) {
  pageInfo { hasNextPage endCursor }
  nodes { ${nodesOf(knowsClosingPulls)} }
}`
  })
  return `query { ${asked.join('\n')} }`
}

export interface ItemAddress {
  owner: string
  name: string
  number: number
}

const itemQuery = ({ owner, name, number }: ItemAddress, fields: string): string =>
  `repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {
  isArchived
  item: issueOrPullRequest(number: ${number}) { ${fields} }
}`

const STILL_WAITS = `
... on Issue {
  __typename url closed createdAt author ${WHO} assignees(first: 20) { nodes { login } }
}
... on PullRequest {
  __typename url closed merged createdAt author ${WHO}
  reviewRequests(first: 50) { nodes { requestedReviewer { ... on User { login } } } }
  viewerLatestReview { state }
}`

export interface StillWaitsNode {
  __typename: 'Issue' | 'PullRequest'
  url: string
  closed: boolean
  merged?: boolean
  createdAt: string
  author: Who | null
  assignees?: List<{ login: string }>
  reviewRequests?: List<{ requestedReviewer: { login?: string } | null }> | null
  viewerLatestReview?: { state: string } | null
}

export interface StillWaits {
  isArchived: boolean
  item: StillWaitsNode | null
}

export const stillWaitsQuery = (items: ItemAddress[]): string =>
  `query { ${items.map((item, i) => `i${i}: ${itemQuery(item, STILL_WAITS)}`).join('\n')} }`

const MORE = `bodyText comments(last: 20) { nodes { ${SAID} } }`

export interface MoreNode {
  bodyText: string
  comments: List<Said>
  reviews?: List<Reviewed> | null
}

export const readMoreQuery = (item: ItemAddress): string =>
  `query { repo: ${itemQuery(
    item,
    `... on Issue { ${MORE} }
... on PullRequest { ${MORE} ${REVIEWS(20)} }`
  )} }`

export type { Reviewed, Said }
