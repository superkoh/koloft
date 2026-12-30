import http from 'http'
import type { AddressInfo } from 'net'
import type { GhResult } from '../../../src/core/gh'

export interface Person {
  login: string
  name?: string
  isBot?: true
}

export interface Said {
  by: Person
  at: number
  text: string
  verdict?: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED'
  begunAt?: number
  notSentYet?: true
}

export type Happened = { by: Person; at: number } & (
  | { what: 'reopened' }
  | { what: 'assigned' | 'asked for a review'; whom: string }
  | { what: 'asked for a review'; team: string }
)

interface OnGithub {
  repo: string
  number: number
  title: string
  text: string
  by: Person
  createdAt: number
  updatedAt: number
  closed: boolean
  assignees: string[]
  comments: Said[]
  happened: Happened[]
}

export interface Issue extends OnGithub {
  kind: 'issue'
}

export interface Pull extends OnGithub {
  kind: 'pull'
  merged: boolean
  branch: string
  fromFork?: string
  asks: string[]
  asksTeams: string[]
  reviews: Said[]
  closes: string[]
}

type Thing = Issue | Pull
type Made<T extends Thing> = Partial<Omit<T, 'kind' | 'repo' | 'number'>> & { by: Person }

export interface GithubAnswer {
  status: number
  headers: Record<string, string>
  body: string
}

interface GithubError {
  message: string
  type?: string
  path?: (string | number)[]
  extensions?: Record<string, string>
}

interface Asked {
  as: string
  name: string
  args: Record<string, unknown>
  fields?: Selection[]
}
type Selection = Asked | { on: string; fields: Selection[] }

type Node = Record<string, unknown>
type Lookup = (args: Record<string, unknown>) => unknown

class NotGiven {
  constructor(
    readonly type: 'NOT_FOUND' | 'FORBIDDEN',
    readonly message: string
  ) {}
}

const MOST_IN_ONE_PAGE = 100
const PLENTY_LEFT = { 'X-Ratelimit-Remaining': '4980', 'X-Ratelimit-Reset': '1' }

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()
const time = (at: number): string => new Date(at).toISOString().replace(/\.\d+Z$/, 'Z')

function questionIn(text: string): Selection[] {
  const tokens = text.match(/\.\.\.|[A-Za-z_]\w*|"(?:[^"\\]|\\.)*"|-?\d+|[{}()[\]:]/g) ?? []
  let at = 0
  const next = (): string => {
    if (at >= tokens.length) throw new Error('The question to GitHub ends too early.')
    return tokens[at++]
  }
  const comes = (token: string): boolean => tokens[at] === token && !!++at
  const until = <T>(end: string, read: () => T): T[] => {
    const all: T[] = []
    while (!comes(end)) all.push(read())
    return all
  }
  const value = (): unknown => {
    const token = next()
    if (token === '[') return until(']', value)
    if (token.startsWith('"')) return JSON.parse(token)
    if (/^-?\d/.test(token)) return Number(token)
    return token === 'true' || token === 'false' ? token === 'true' : token
  }
  const argument = (): [string, unknown] => {
    const name = next()
    next()
    return [name, value()]
  }
  const selection = (): Selection => {
    if (comes('...')) {
      next()
      const on = next()
      next()
      return { on, fields: until('}', selection) }
    }
    const as = next()
    const name = comes(':') ? next() : as
    const args = comes('(') ? Object.fromEntries(until(')', argument)) : {}
    return { as, name, args, ...(comes('{') && { fields: until('}', selection) }) }
  }
  comes('query')
  if (!comes('{'))
    throw new Error('This is not a question, so it could change something on GitHub.')
  return until('}', selection)
}

const namesIn = (fields: Selection[]): string[] =>
  fields.flatMap((f) => [...('name' in f ? [f.name] : []), ...namesIn(f.fields ?? [])])

function answerTo(
  fields: Selection[],
  node: Node,
  errors: GithubError[],
  path: (string | number)[]
): Node {
  const said: Node = {}
  const give = (value: unknown, sub: Selection[] | undefined, at: (string | number)[]): unknown => {
    if (value instanceof NotGiven) {
      errors.push({ type: value.type, path: at, message: value.message })
      return null
    }
    if (Array.isArray(value)) return value.map((one, i) => give(one, sub, [...at, i]))
    if (value === null || typeof value !== 'object') return value
    if (!sub) throw new Error(`The question names no fields of ${at.join('.')}.`)
    return answerTo(sub, value as Node, errors, at)
  }
  for (const field of fields) {
    if ('on' in field) {
      if (field.on === node.__typename)
        Object.assign(said, answerTo(field.fields, node, errors, path))
      continue
    }
    if (!(field.name in node))
      throw new Error(
        `The made-up GitHub has no field ${field.name} on ${String(node.__typename)}.`
      )
    const known = node[field.name]
    const value = typeof known === 'function' ? (known as Lookup)(field.args) : known
    said[field.as] = give(value, field.fields, [...path, field.as])
  }
  return said
}

const whoNode = ({ login, name, isBot }: Person): Node =>
  isBot ? { __typename: 'Bot', login } : { __typename: 'User', login, name: name ?? null }

const list =
  <T>(all: T[], node: (one: T) => Node): Lookup =>
  ({ first, last }) => {
    if (typeof first !== 'number' && typeof last !== 'number')
      throw new Error('GitHub wants to know how many of a list to give.')
    const some = typeof last === 'number' ? all.slice(-last) : all.slice(0, first as number)
    return { __typename: 'Connection', nodes: some.map(node) }
  }

const saidNode = ({ by, at, text, verdict, begunAt, notSentYet }: Said): Node => ({
  __typename: verdict ? 'PullRequestReview' : 'IssueComment',
  createdAt: time(begunAt ?? at),
  bodyText: text,
  author: whoNode(by),
  ...(verdict && {
    state: notSentYet ? 'PENDING' : verdict,
    submittedAt: notSentYet ? null : time(at)
  })
})

const EVENT = {
  reopened: { type: 'ReopenedEvent', askedAs: 'REOPENED_EVENT', whom: undefined },
  assigned: { type: 'AssignedEvent', askedAs: 'ASSIGNED_EVENT', whom: 'assignee' },
  'asked for a review': {
    type: 'ReviewRequestedEvent',
    askedAs: 'REVIEW_REQUESTED_EVENT',
    whom: 'requestedReviewer'
  }
}

function eventNode(event: Happened): Node {
  const { type, whom } = EVENT[event.what]
  const asked =
    'team' in event
      ? { __typename: 'Team', slug: event.team }
      : 'whom' in event
        ? whoNode({ login: event.whom })
        : null
  return {
    __typename: type,
    createdAt: time(event.at),
    actor: whoNode(event.by),
    ...(whom && { [whom]: asked })
  }
}

export class GithubServer {
  readonly things: Thing[] = []
  readonly archived = new Set<string>()
  readonly doesNotKnow = new Set<string>()
  readonly mayNotBeRead = new Set<string>()
  readonly deletedPeople = new Set<string>()
  private readonly oldNames = new Map<string, string>()
  answersInstead?: (question: string) => GithubAnswer | undefined

  constructor(readonly host = 'github.com') {}

  issue(repo: string, number: number, made: Made<Issue>): Issue {
    return this.add({ kind: 'issue', repo, number, ...this.usual('Issue', number, made), ...made })
  }

  pull(repo: string, number: number, made: Made<Pull>): Pull {
    return this.add({
      kind: 'pull',
      repo,
      number,
      ...this.usual('Pull request', number, made),
      merged: false,
      branch: `branch-${number}`,
      asks: [],
      asksTeams: [],
      reviews: [],
      closes: [],
      ...made
    })
  }

  rename(repo: string, to: string): void {
    this.oldNames.set(repo.toLowerCase(), to)
    for (const thing of this.things) if (sameName(thing.repo, repo)) thing.repo = to
  }

  someoneTakesTheOldName(repo: string): void {
    this.oldNames.delete(repo.toLowerCase())
  }

  private usual(what: string, number: number, { createdAt = Date.now() }: Partial<OnGithub>) {
    return {
      title: `${what} ${number}`,
      text: `What is wrong in ${number}`,
      createdAt,
      updatedAt: createdAt,
      closed: false,
      assignees: [],
      comments: [],
      happened: []
    }
  }

  private add<T extends Thing>(thing: T): T {
    this.things.push(thing)
    return thing
  }

  idOf({ repo, number }: Thing): string {
    return `${this.host}/${repo}#${number}`
  }

  urlOf({ kind, repo, number }: Thing): string {
    return `https://${this.host}/${repo}/${kind === 'issue' ? 'issues' : 'pull'}/${number}`
  }

  private repoNode(repo: string, viewer: string): Node {
    return {
      __typename: 'Repository',
      nameWithOwner: repo,
      isArchived: this.archived.has(repo),
      issueOrPullRequest: ({ number }: Record<string, unknown>) => {
        const thing = this.things.find((t) => sameName(t.repo, repo) && t.number === number)
        return thing
          ? this.shown(thing, viewer)
          : new NotGiven(
              'NOT_FOUND',
              `Could not resolve to an issue or pull request with the number of ${String(number)}.`
            )
      }
    }
  }

  private shown(thing: Thing, viewer: string): Node | NotGiven {
    return this.mayNotBeRead.has(this.idOf(thing))
      ? new NotGiven('FORBIDDEN', 'Resource protected by organization SAML enforcement.')
      : this.nodeOf(thing, viewer)
  }

  private nodeOf(thing: Thing, viewer: string): Node {
    const { kind, repo, number, title, text, by, createdAt, updatedAt, closed } = thing
    const node: Node = {
      __typename: kind === 'issue' ? 'Issue' : 'PullRequest',
      url: this.urlOf(thing),
      number,
      title,
      bodyText: text,
      closed,
      createdAt: time(createdAt),
      updatedAt: time(updatedAt),
      author: whoNode(by),
      repository: this.repoNode(repo, viewer),
      assignees: list(thing.assignees, (login) => whoNode({ login })),
      comments: list(thing.comments, saidNode),
      timelineItems: ({ itemTypes, ...howMany }: Record<string, unknown>) =>
        list(
          thing.happened.filter(
            ({ what }) => !Array.isArray(itemTypes) || itemTypes.includes(EVENT[what].askedAs)
          ),
          eventNode
        )(howMany)
    }
    if (thing.kind === 'issue')
      return {
        ...node,
        closedByPullRequestsReferences: list(
          this.things.filter(
            (t): t is Pull => t.kind === 'pull' && t.closes.includes(`${repo}#${number}`)
          ),
          (pull) => this.nodeOf(pull, viewer)
        )
      }
    const isMine = ({ by }: Said): boolean => sameName(by.login, viewer)
    const mine = thing.reviews.filter((r) => isMine(r) && !r.notSentYet).at(-1)
    return {
      ...node,
      merged: thing.merged,
      headRefName: thing.branch,
      isCrossRepository: !!thing.fromFork,
      headRepository: this.repoNode(thing.fromFork ?? repo, viewer),
      reviews: ({ states, ...howMany }: Record<string, unknown>) =>
        list(
          thing.reviews
            .filter((r) => !r.notSentYet || isMine(r))
            .map(saidNode)
            .filter(({ state }) => !Array.isArray(states) || states.includes(state)),
          (review) => review
        )(howMany),
      viewerLatestReview: mine ? saidNode(mine) : null,
      reviewRequests: list(
        [
          ...thing.asks.map((login) =>
            this.deletedPeople.has(login)
              ? new NotGiven(
                  'NOT_FOUND',
                  `Could not resolve to a User with the login of '${login}'.`
                )
              : whoNode({ login })
          ),
          ...thing.asksTeams.map((slug) => ({ __typename: 'Team', slug }))
        ],
        (requestedReviewer) => ({ __typename: 'ReviewRequest', requestedReviewer })
      )
    }
  }

  private isFoundBy(thing: Thing, word: string, viewer: string): boolean {
    if (word.startsWith('-')) return !this.isFoundBy(thing, word.slice(1), viewer)
    const [, key, value] = /^([a-z-]+):(.+)$/.exec(word) ?? []
    const who = value === '@me' ? viewer : value
    switch (key === 'is' || key === 'archived' ? word : key) {
      case 'is:issue':
        return thing.kind === 'issue'
      case 'is:pr':
        return thing.kind === 'pull'
      case 'is:open':
        return !thing.closed
      case 'archived:false':
        return !this.archived.has(thing.repo)
      case 'author':
        return !thing.by.isBot && sameName(thing.by.login, who)
      case 'assignee':
        return thing.assignees.some((login) => sameName(login, who))
      case 'repo':
        return sameName(thing.repo, value)
      case 'user-review-requested':
        return thing.kind === 'pull' && thing.asks.some((login) => sameName(login, who))
      case 'review-requested':
        return (
          thing.kind === 'pull' &&
          (thing.asksTeams.length > 0 || thing.asks.some((login) => sameName(login, who)))
        )
      case 'created':
        if (value.startsWith('<')) return thing.createdAt < Date.parse(value.slice(1))
        break
      case 'sort':
        if (value === 'updated-desc') return true
        break
    }
    throw new Error(`The made-up GitHub does not know the search word ${word}.`)
  }

  private search(viewer: string, { query, first, after }: Record<string, unknown>): Node {
    if (typeof first !== 'number' || first > MOST_IN_ONE_PAGE)
      throw new Error('GitHub gives at most 100 in one page.')
    const words = String(query).split(' ').filter(Boolean)
    const widenEachOther = words.filter((w) => w.startsWith('repo:'))
    const narrow = words.filter((w) => !widenEachOther.includes(w))
    const found = this.things.filter(
      (t) =>
        narrow.every((w) => this.isFoundBy(t, w, viewer)) &&
        (!widenEachOther.length || widenEachOther.some((w) => this.isFoundBy(t, w, viewer)))
    )
    if (words.includes('sort:updated-desc')) found.sort((a, b) => b.updatedAt - a.updatedAt)
    const from = after ? Number(String(after).replace('after-', '')) : 0
    const page = found.slice(from, from + first)
    const end = from + page.length
    return {
      __typename: 'SearchResultItemConnection',
      pageInfo: {
        __typename: 'PageInfo',
        hasNextPage: end < found.length,
        endCursor: page.length ? `after-${end}` : null
      },
      nodes: page.map((t) => this.shown(t, viewer))
    }
  }

  // PLATFORM§32
  answer(viewer: string, question: string): GithubAnswer {
    const instead = this.answersInstead?.(question)
    if (instead) return instead
    const asked = questionIn(question)
    const fieldName = namesIn(asked).find((name) => this.doesNotKnow.has(name))
    if (fieldName)
      return answers(null, [
        {
          message: `Field '${fieldName}' doesn't exist on type 'Issue'`,
          extensions: { code: 'undefinedField', typeName: 'Issue', fieldName }
        }
      ])
    const errors: GithubError[] = []
    const data = answerTo(
      asked,
      {
        __typename: 'Query',
        search: (args: Record<string, unknown>) => this.search(viewer, args),
        repository: ({ owner, name }: Record<string, unknown>) => {
          const asked = `${owner}/${name}`
          const now = this.oldNames.get(asked.toLowerCase()) ?? asked
          const repo = this.things.find((t) => sameName(t.repo, now))?.repo
          return repo
            ? this.repoNode(repo, viewer)
            : new NotGiven(
                'NOT_FOUND',
                `Could not resolve to a Repository with the name '${asked}'.`
              )
        }
      },
      errors,
      []
    )
    return answers(data, errors)
  }
}

export function answers(
  data: Node | null,
  errors: GithubError[] = [],
  { status = 200, headers = PLENTY_LEFT as Record<string, string> } = {}
): GithubAnswer {
  return {
    status,
    headers,
    body: JSON.stringify({ ...(data && { data }), ...(errors.length && { errors }) })
  }
}

// PLATFORM§32
export function asGhPrintsIt({ status, headers, body }: GithubAnswer): GhResult {
  const head = [
    `HTTP/2.0 ${status}`,
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`)
  ]
  const { errors, message }: { errors?: GithubError[]; message?: string } = body
    ? (JSON.parse(body) as object)
    : {}
  const failed = status >= 400 || !!errors
  const words = errors?.map((e) => e.message).join('\n') ?? `${message ?? ''} (HTTP ${status})`
  return {
    code: failed ? 1 : 0,
    stdout: `${head.map((line) => `${line}\r\n`).join('')}\r\n${body}`,
    stderr: failed ? `gh: ${words}\n` : '',
    missing: false
  }
}

const QUESTION = 'query='

export function questionOf(ghArgs: string[]): string {
  const [api, graphql, include, flag, given = '', ...more] = ghArgs
  const isOnlyAQuestion =
    `${api} ${graphql} ${include} ${flag}` === 'api graphql --include -f' &&
    given.startsWith(QUESTION) &&
    !more.length
  if (!isOnlyAQuestion)
    throw new Error(`This gh command may do more than read: ${ghArgs.join(' ')}`)
  return given.slice(QUESTION.length)
}

export async function reachableForTheFakeGh(
  server: GithubServer,
  loginOfToken: Record<string, string>
): Promise<{ url: string; close(): Promise<void> }> {
  const reachable = http.createServer((req, res) => {
    let asked = ''
    req.on('data', (some) => (asked += some))
    req.on('end', () => {
      const viewer = loginOfToken[String(req.headers['x-token'])]
      const { status, headers, body } = viewer
        ? server.answer(viewer, asked.slice(QUESTION.length))
        : { status: 401, headers: {}, body: '{"message":"Bad credentials"}' }
      res.writeHead(status, headers).end(body)
    })
  })
  await new Promise<void>((listening) => reachable.listen(0, '127.0.0.1', listening))
  return {
    url: `http://127.0.0.1:${(reachable.address() as AddressInfo).port}`,
    close: () =>
      new Promise<void>((closed) => {
        reachable.close(() => closed())
        reachable.closeAllConnections()
      })
  }
}
