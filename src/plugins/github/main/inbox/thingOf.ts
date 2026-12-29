import type { LineThing, TakesCareOfIt } from '@core/inboxLine'
import type { CheckedOut } from '@core/sessionsOnThings'
import { serverNamed, thingIdOf } from '@shared/githubUrl'
import type { InboxAction, InboxRun } from '@shared/inbox'
import { plugin } from '../../plugin'
import { GITHUB_HOST } from '../../shared/accountLabel'
import type { GithubInboxSettings } from '../../shared/settings'
import { checkedOutBranch } from '../openItems'
import { isOnAChosenRepository } from './chosenRepositories'
import { HOUR_MS } from './queries'
import type {
  ClosingPullNode,
  ItemNode,
  Kind,
  MoreNode,
  PullNode,
  Reviewed,
  Said,
  Who
} from './queries'
import { isBot, myPullNow, type Owner } from './whatComesIn'

const MINUTE_MS = 60_000
const DAY_MS = 24 * HOUR_MS
const LOOKS_UNTIL_EVERY_ACCOUNT_SAW_IT = 2
const SOMEONE_WHO_LEFT_GITHUB = 'ghost'

const KIND_FOR_THE_AI: Record<Kind, string> = {
  'issue-assigned': 'issue assigned to you',
  'issue-others-opened': 'issue opened by someone else on your repository',
  'issue-i-opened': 'issue you opened',
  'pull-to-review': 'pull request that asks for your review',
  'pull-others-opened': 'pull request opened by someone else on your repository',
  'my-pull': 'your own pull request, no session on it'
}

const loginOf = (who: Who | null): string => who?.login ?? SOMEONE_WHO_LEFT_GITHUB
const nameOf = (who: Who | null): string => who?.name || loginOf(who)

const isPull = (item: ItemNode | PullNode): item is PullNode => item.__typename === 'PullRequest'

const newestFirst = (a: Said, b: Said): number => Date.parse(b.createdAt) - Date.parse(a.createdAt)

const REVIEW_SAYS: Record<string, string> = {
  APPROVED: 'approved it',
  CHANGES_REQUESTED: 'asked for changes'
}

function saidLine(said: Said | Reviewed, owner: Owner): string {
  const login = loginOf(said.author)
  const who = owner.isOwn(login) ? 'you' : login
  const verdict = 'state' in said ? REVIEW_SAYS[said.state] : undefined
  const words = [verdict, said.bodyText.trim()].filter(Boolean).join(': ')
  const day = said.createdAt.slice(0, 16).replace('T', ' ')
  return words && `${who} (${day} UTC): ${words}`
}

const present = <T>(list: { nodes: (T | null)[] } | null | undefined): T[] =>
  (list?.nodes ?? []).filter((node): node is T => node !== null)

const allSaid = ({ comments, reviews }: Pick<PullNode, 'comments' | 'reviews'>): Said[] =>
  [...present(comments), ...present(reviews)]
    .filter(({ author }) => !isBot(author))
    .sort(newestFirst)

export const wordsOf = (more: MoreNode, owner: Owner): string =>
  [
    more.bodyText.slice(0, 2_000),
    ...allSaid({ comments: more.comments, reviews: more.reviews ?? null }).map((said) =>
      saidLine(said, owner)
    )
  ]
    .filter(Boolean)
    .join('\n\n')

function othersAt(item: ItemNode | PullNode, owner: Owner): number {
  const isSomeoneElse = (who: Who | null): boolean => !isBot(who) && !owner.isOwn(loginOf(who))
  const moves = [
    ...allSaid({ comments: item.comments, reviews: isPull(item) ? item.reviews : null }).map(
      ({ author, createdAt }) => ({ who: author, at: createdAt })
    ),
    ...present(item.events)
      .filter(({ asked }) => asked === undefined || (!!asked?.login && owner.isOwn(asked.login)))
      .map(({ actor, createdAt }) => ({ who: actor, at: createdAt }))
  ].filter(({ who }) => isSomeoneElse(who))
  return Math.max(...[item.createdAt, ...moves.map((m) => m.at)].map((at) => Date.parse(at)))
}

function howLongAgo(at: string, now: number): string {
  const ms = Math.max(0, now - Date.parse(at))
  const [n, unit] =
    ms >= DAY_MS ? [Math.floor(ms / DAY_MS), 'day'] : [Math.floor(ms / HOUR_MS), 'hour']
  if (!n) return 'just now'
  return `${n} ${unit}${n === 1 ? '' : 's'} ago`
}

function whyOf(kind: Kind, { author, createdAt }: ItemNode, now: number): string {
  switch (kind) {
    case 'issue-assigned':
      return 'it is assigned to you'
    case 'issue-i-opened':
      return 'you opened it'
    case 'issue-others-opened':
    case 'pull-others-opened':
      return `${nameOf(author)} opened it on your repository`
    case 'pull-to-review':
      return `${nameOf(author)} asked for your review`
    case 'my-pull':
      return `you opened it ${howLongAgo(createdAt, now)} and no session is on it`
  }
}

type Button = Omit<InboxAction, 'run'> & Pick<InboxRun, 'task'>

function buttonFor(kind: Kind, item: ItemNode): Button {
  const { url, number, repository } = item
  const its = `${number} of ${repository.nameWithOwner}: ${url}`
  switch (kind) {
    case 'issue-assigned':
    case 'issue-others-opened':
    case 'issue-i-opened':
      return {
        id: 'work',
        label: 'Work on it',
        task: `Work on issue ${its}\nFirst read it and its comments yourself (gh issue view ${url} --comments).`
      }
    case 'pull-to-review':
    case 'pull-others-opened':
      return {
        id: 'review',
        label: 'Review it',
        task: `Review pull request ${its}\nFirst read it, its comments and its changes yourself (gh pr view ${url} --comments, gh pr diff ${url}). Tell the owner what you found before you post anything on GitHub.`
      }
    case 'my-pull':
      return {
        id: 'finish',
        label: 'Finish it',
        task: `Finish the owner's pull request ${its}\nFirst read it, its comments, reviews and checks yourself (gh pr view ${url} --comments, gh pr checks ${url}), then do what is still missing.`
      }
  }
}

const serverOf = (url: string): string => serverNamed(new URL(url).host)

const repoKey = (url: string, { nameWithOwner }: { nameWithOwner: string }): string =>
  `${serverOf(url)}/${nameWithOwner}`

function branchesOf(pull: ClosingPullNode): CheckedOut[] {
  const { url, repository, headRepository, headRefName, isCrossRepository } = pull
  return [
    { repo: repoKey(url, repository), name: checkedOutBranch(pull) },
    ...(isCrossRepository && headRepository
      ? [{ repo: repoKey(url, headRepository), name: headRefName }]
      : [])
  ]
}

function whoTakesCareOf(
  item: ItemNode,
  owner: Owner,
  s: GithubInboxSettings,
  now: number
): TakesCareOfIt[] {
  const untilItsAccountHasLooked = now - LOOKS_UNTIL_EVERY_ACCOUNT_SAW_IT * s.everyMin * MINUTE_MS
  return present(item.closedByPullRequestsReferences)
    .filter(({ closed }) => !closed)
    .flatMap((pull) => {
      const id = thingIdOf(pull.url)
      const waitsItsHours =
        !!id &&
        isOnAChosenRepository(id, s) &&
        !!pull.author &&
        owner.isInTheInbox(pull.author.login) &&
        myPullNow(pull.createdAt, s, untilItsAccountHasLooked) === 'comes-in-later'
      return id
        ? {
            id,
            branches: branchesOf(pull),
            name: `Pull request ${pull.number}`,
            ...(waitsItsHours && { joinsTheLineLater: true as const })
          }
        : []
    })
}

function workspacesFor(
  item: ItemNode | PullNode,
  workspacesOn: ThingContext['workspacesOn']
): string[] {
  const { url, repository } = item
  const its = workspacesOn(repoKey(url, repository))
  if (its.length || !isPull(item) || !item.headRepository) return its
  return workspacesOn(repoKey(url, item.headRepository))
}

export interface ThingContext {
  owner: Owner
  settings: GithubInboxSettings
  now: number
  workspacesOn(repo: string): string[]
}

export function thingOf(
  item: ItemNode | PullNode,
  kind: Kind,
  { owner, settings, now, workspacesOn }: ThingContext
): LineThing | undefined {
  const id = thingIdOf(item.url)
  if (!id) return undefined
  const { task, ...button } = buttonFor(kind, item)
  const server = serverOf(item.url)
  const repo = repoKey(item.url, item.repository)
  const by = loginOf(item.author)
  const mine = owner.isOwn(by)
  const text = item.bodyText.trim()
  const said = allSaid({ comments: item.comments, reviews: isPull(item) ? item.reviews : null })
    .map((one) => saidLine(one, owner))
    .filter(Boolean)
  return {
    id,
    at: Date.parse(item.updatedAt),
    othersAt: othersAt(item, owner),
    facts: {
      kind: KIND_FOR_THE_AI[kind],
      repository: server === GITHUB_HOST ? item.repository.nameWithOwner : repo,
      written_by: mine ? 'you' : by
    },
    title: item.title,
    text,
    ...(mine && isPull(item) && { neverHigh: true }),
    ...(said.length && { newestComments: said.join('\n') }),
    why: whyOf(kind, item, now),
    workspaces: workspacesFor(item, workspacesOn),
    ...(isPull(item)
      ? { branches: branchesOf(item) }
      : { takenCareOfBy: whoTakesCareOf(item, owner, settings, now) }),
    card: {
      where: { repository: item.repository.nameWithOwner },
      item: `${isPull(item) ? 'pull request' : 'issue'} ${item.number}`,
      ...(text && { blocks: [{ type: 'quote', who: mine ? 'You' : nameOf(item.author), text }] }),
      actions: [{ ...button, style: 'main', run: { type: 'new-session', task, startedFor: id } }],
      links: [{ label: `Open on ${plugin.name}`, to: { type: 'browser', url: item.url } }]
    }
  }
}
