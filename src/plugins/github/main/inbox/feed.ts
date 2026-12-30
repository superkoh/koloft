import { LEAVES_WITHOUT_A_WORD, type InboxFeed, type WhyItIsGone } from '@core/inboxLine'
import { serverNamed, thingIdOf } from '@shared/githubUrl'
import type { GithubInboxSettings } from '../../shared/settings'
import { askGithub, FieldNotKnown, type Answered, type AskGh } from './askGithub'
import {
  aliasOf,
  calledNowQuery,
  CLOSING_PULLS_FIELD,
  lookQuery,
  readMoreQuery,
  searchesFor,
  stillWaitsQuery,
  type ItemAddress,
  type ItemNode,
  type Kind,
  type MoreNode,
  type Page,
  type PullNode,
  type RepositoryAddress,
  type SearchPage,
  type StillWaits
} from './queries'
import { thingOf, wordsOf } from './thingOf'
import { kindNow, sameLogin, whyItLeft, type Owner } from './whatComesIn'
import type { WorkspaceRepositories, WorkspaceRepository } from './workspaceRepositories'

export const THINGS_PER_ACCOUNT = 200
const PER_PAGE = 100
const PAGES_PER_SEARCH_WHEN_BOTS_FILL_THEM = 5
const ITEMS_IN_ONE_ASK = 50

export interface GithubFeedContext {
  gh: AskGh
  host: string
  owner: Owner
}

export interface GithubFeedDeps {
  settings(): GithubInboxSettings
  repositories: WorkspaceRepositories
}

type Item = ItemNode | PullNode

const isItem = (node: Page['nodes'][number]): node is Item => !!node && 'url' in node

const newestFirst = (a: Item, b: Item): number => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)

function ownerAndName(repository: string): RepositoryAddress {
  const [, owner, name] = repository.split('/')
  return { owner, name }
}

export function addressOf(thingId: string): ItemAddress | undefined {
  const [, owner, name, number] = /^[^/]+\/([^/]+)\/([^#]+)#(\d+)$/.exec(thingId) ?? []
  return number ? { owner, name, number: Number(number) } : undefined
}

export const repositoryOf = (thingId: string): string =>
  thingId.slice(0, thingId.lastIndexOf('#')).toLowerCase()

const isOnItsOwnersRepository = ({ owner: its }: RepositoryAddress, owner: Owner): boolean =>
  sameLogin(its, owner.login)

interface Wanted {
  item: Item
  kind: Kind
}

class Found {
  private readonly items = new Map<string, { item: Item; kinds: Set<Kind> }>()

  constructor(
    private readonly owner: Owner,
    private readonly settings: GithubInboxSettings,
    private readonly now: number
  ) {}

  take(kind: Kind, page: Page): Item[] {
    const items = page.nodes.filter(isItem).filter(({ closed }) => !closed)
    for (const item of items) {
      const known = this.items.get(item.url)
      if (known) known.kinds.add(kind)
      else this.items.set(item.url, { item, kinds: new Set([kind]) })
    }
    return items
  }

  wanted(): Wanted[] {
    return [...this.items.values()].flatMap(({ item, kinds }) => {
      const relation = {
        assigned: kinds.has('issue-assigned'),
        toReview: kinds.has('pull-to-review'),
        onMyRepository: kinds.has('issue-others-opened') || kinds.has('pull-others-opened')
      }
      const kind = kindNow(item, relation, this.owner, this.settings, this.now)
      return kind ? { item, kind } : []
    })
  }
}

export function githubFeed({
  settings,
  repositories
}: GithubFeedDeps): InboxFeed<GithubFeedContext> {
  const doNotKnowClosingPulls = new Set<string>()
  const cameInAs = new Map<string, Kind>()

  const askPages = async (
    { gh, host }: GithubFeedContext,
    pages: SearchPage[]
  ): Promise<Answered['data']> => {
    const asksForClosingPulls = !doNotKnowClosingPulls.has(host)
    try {
      return (await askGithub(gh, lookQuery(pages, PER_PAGE, asksForClosingPulls))).data
    } catch (error) {
      const older = error instanceof FieldNotKnown && error.field === CLOSING_PULLS_FIELD
      if (!older || !asksForClosingPulls) throw error
      doNotKnowClosingPulls.add(host)
      return (await askGithub(gh, lookQuery(pages, PER_PAGE, false))).data
    }
  }

  const askWhatTheyAreCalledNow = async ({ gh, host }: GithubFeedContext): Promise<void> => {
    const server = serverNamed(host)
    const names = repositories.namesOn(server)
    const now = new Map<string, string>()
    for (let from = 0; from < names.length; from += ITEMS_IN_ONE_ASK) {
      const some = names.slice(from, from + ITEMS_IN_ONE_ASK)
      const { data } = await askGithub(gh, calledNowQuery(some.map(ownerAndName)))
      some.forEach((name, i) => {
        const its = data[`r${i}`] as { nameWithOwner: string } | null
        if (its) now.set(name, `${server}/${its.nameWithOwner}`)
      })
    }
    repositories.areNowCalled(now)
  }

  const thoseOn = (): Map<string, WorkspaceRepository> =>
    new Map(repositories.list().flatMap((its) => (its.isOn ? [[its.name.toLowerCase(), its]] : [])))

  const findAll = async (
    ctx: GithubFeedContext,
    s: GithubInboxSettings,
    on: ReadonlyMap<string, WorkspaceRepository>,
    now: number
  ): Promise<Wanted[]> => {
    const found = new Found(ctx.owner, s, now)
    const searchable = [...on.keys()]
      .filter((name) => name.startsWith(`${serverNamed(ctx.host)}/`))
      .map(ownerAndName)
    const mine = searchable.filter((its) => isOnItsOwnersRepository(its, ctx.owner))
    let pages = searchesFor(s, { all: searchable, mine }, now)
    for (let nth = 0; nth < PAGES_PER_SEARCH_WHEN_BOTS_FILL_THEM && pages.length; nth++) {
      const data = await askPages(ctx, pages)
      const next: (SearchPage & { oldest: number })[] = []
      for (const asked of pages) {
        const page = data[aliasOf(asked.kind)] as Page | null
        if (!page) throw new Error('GitHub did not answer one of the searches.')
        const items = found.take(asked.kind, page)
        const { hasNextPage, endCursor } = page.pageInfo
        const oldest = Math.min(...items.map((item) => Date.parse(item.updatedAt)))
        if (hasNextPage && endCursor) next.push({ ...asked, after: endCursor, oldest })
      }
      const movedAt = found.wanted().map(({ item }) => Date.parse(item.updatedAt))
      pages = next
        .filter(({ oldest }) => movedAt.filter((at) => at > oldest).length < THINGS_PER_ACCOUNT)
        .map(({ oldest: _, ...page }) => page)
    }
    return found.wanted()
  }

  return {
    look: async (ctx) => {
      const s = settings()
      const now = Date.now()
      await repositories.askAll()
      await askWhatTheyAreCalledNow(ctx)
      const on = thoseOn()
      const things = (await findAll(ctx, s, on, now))
        .sort((a, b) => newestFirst(a.item, b.item))
        .slice(0, THINGS_PER_ACCOUNT)
        .flatMap(({ item, kind }) => {
          const thing = thingOf(item, kind, {
            owner: ctx.owner,
            settings: s,
            now,
            repositoryOn: (repo) => on.get(repo.toLowerCase())
          })
          if (thing) cameInAs.set(thing.id, kind)
          return thing ?? []
        })
      return { things }
    },

    goneBecause: async ({ gh, owner }, ids) => {
      const s = settings()
      const on = thoseOn()
      const gone: Record<string, WhyItIsGone> = {}
      const asked = ids.flatMap((id) => {
        if (!on.has(repositoryOf(id))) gone[id] = LEAVES_WITHOUT_A_WORD
        const address = addressOf(id)
        return address && !(id in gone) ? { id, address } : []
      })
      for (let from = 0; from < asked.length; from += ITEMS_IN_ONE_ASK) {
        const some = asked.slice(from, from + ITEMS_IN_ONE_ASK)
        const query = stillWaitsQuery(some.map(({ address }) => address))
        const { data, notFound } = await askGithub(gh, query)
        some.forEach(({ id, address }, i) => {
          const now = data[`i${i}`] as StillWaits | null
          const hasAnotherAddress = !!now?.item && thingIdOf(now.item.url) !== id
          const isNotFound = !now?.item && notFound.has(`i${i}`)
          if (isNotFound || hasAnotherAddress) gone[id] = LEAVES_WITHOUT_A_WORD
          if (!now?.item || hasAnotherAddress) return
          const onMine = isOnItsOwnersRepository(address, owner)
          const why = whyItLeft(
            { ...now, item: now.item },
            onMine,
            owner,
            s,
            Date.now(),
            cameInAs.get(id)
          )
          if (why !== undefined) gone[id] = why
        })
      }
      return gone
    },

    readMore: async ({ gh, owner }, id) => {
      const address = addressOf(id)
      if (!address) throw new Error('GitHub has no such thing.')
      const { data } = await askGithub(gh, readMoreQuery(address))
      const { item } = (data.repo ?? {}) as { item?: MoreNode | null }
      if (!item) throw new Error('GitHub does not show this thing any more.')
      return wordsOf(item, owner)
    }
  }
}
