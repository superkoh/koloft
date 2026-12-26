import type { InboxFeed, WhyItIsGone } from '@core/inboxLine'
import type { GithubInboxSettings } from '../../shared/settings'
import { askGithub, FieldNotKnown, type AskGh } from './askGithub'
import {
  aliasOf,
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
  type SearchPage,
  type StillWaits
} from './queries'
import { thingOf, wordsOf } from './thingOf'
import { kindNow, sameLogin, whyItLeft, type Owner } from './whatComesIn'

export const THINGS_PER_ACCOUNT = 200
const PER_PAGE = 100
const PAGES_PER_SEARCH = THINGS_PER_ACCOUNT / PER_PAGE
const ITEMS_IN_ONE_ASK = 50

export interface GithubFeedContext {
  gh: AskGh
  host: string
  owner: Owner
}

export interface GithubFeedDeps {
  settings(): GithubInboxSettings
  workspacesByRepo(): Promise<Map<string, string[]>>
}

type Item = ItemNode | PullNode

const isItem = (node: Page['nodes'][number]): node is Item => !!node && 'url' in node

const newestFirst = (a: Item, b: Item): number => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)

export function addressOf(thingId: string): ItemAddress | undefined {
  const [, owner, name, number] = /^[^/]+\/([^/]+)\/([^#]+)#(\d+)$/.exec(thingId) ?? []
  return number ? { owner, name, number: Number(number) } : undefined
}

const isOnItsOwnersRepository = ({ owner: its }: ItemAddress, owner: Owner): boolean =>
  sameLogin(its, owner.login)

class Found {
  readonly items = new Map<string, { item: Item; kinds: Set<Kind> }>()

  take(kind: Kind, page: Page): Item[] {
    const items = page.nodes.filter(isItem).filter(({ closed }) => !closed)
    for (const item of items) {
      const known = this.items.get(item.url)
      if (known) known.kinds.add(kind)
      else this.items.set(item.url, { item, kinds: new Set([kind]) })
    }
    return items
  }

  newerThan(at: number): number {
    return [...this.items.values()].filter(({ item }) => Date.parse(item.updatedAt) > at).length
  }
}

export function githubFeed({
  settings,
  workspacesByRepo
}: GithubFeedDeps): InboxFeed<GithubFeedContext> {
  const doNotKnowClosingPulls = new Set<string>()

  const askPages = async (
    { gh, host }: GithubFeedContext,
    pages: SearchPage[]
  ): Promise<Record<string, unknown>> => {
    try {
      return await askGithub(gh, lookQuery(pages, PER_PAGE, !doNotKnowClosingPulls.has(host)))
    } catch (error) {
      const older = error instanceof FieldNotKnown && error.field === CLOSING_PULLS_FIELD
      if (!older || doNotKnowClosingPulls.has(host)) throw error
      doNotKnowClosingPulls.add(host)
      return askGithub(gh, lookQuery(pages, PER_PAGE, false))
    }
  }

  const findAll = async (ctx: GithubFeedContext, s: GithubInboxSettings): Promise<Found> => {
    const found = new Found()
    let pages = Object.entries(searchesFor(s, Date.now())).map(([kind, search]): SearchPage => ({
      kind: kind as Kind,
      search
    }))
    for (let nth = 0; nth < PAGES_PER_SEARCH && pages.length; nth++) {
      const data = await askPages(ctx, pages)
      const next: (SearchPage & { oldest: number })[] = []
      for (const asked of pages) {
        const page = data[aliasOf(asked.kind)] as Page
        const items = found.take(asked.kind, page)
        const { hasNextPage, endCursor } = page.pageInfo
        const oldest = Math.min(...items.map((item) => Date.parse(item.updatedAt)))
        if (hasNextPage && endCursor) next.push({ ...asked, after: endCursor, oldest })
      }
      pages = next
        .filter(({ oldest }) => found.newerThan(oldest) < THINGS_PER_ACCOUNT)
        .map(({ oldest: _, ...page }) => page)
    }
    return found
  }

  return {
    look: async (ctx) => {
      const s = settings()
      const [found, workspaces] = await Promise.all([findAll(ctx, s), workspacesByRepo()])
      const now = Date.now()
      const things = [...found.items.values()]
        .flatMap(({ item, kinds }) => {
          const relation = {
            assigned: kinds.has('issue-assigned'),
            toReview: kinds.has('pull-to-review'),
            onMyRepository: kinds.has('issue-others-opened') || kinds.has('pull-others-opened')
          }
          const kind = kindNow(item, relation, ctx.owner, s, now)
          return kind ? { item, kind } : []
        })
        .sort((a, b) => newestFirst(a.item, b.item))
        .slice(0, THINGS_PER_ACCOUNT)
        .flatMap(
          ({ item, kind }) =>
            thingOf(item, kind, {
              owner: ctx.owner,
              settings: s,
              now,
              workspacesOn: (repo) => workspaces.get(repo.toLowerCase()) ?? []
            }) ?? []
        )
      return { things }
    },

    goneBecause: async ({ gh, owner }, ids) => {
      const s = settings()
      const asked = ids.flatMap((id) => {
        const address = addressOf(id)
        return address ? { id, address } : []
      })
      const gone: Record<string, WhyItIsGone> = {}
      for (let from = 0; from < asked.length; from += ITEMS_IN_ONE_ASK) {
        const some = asked.slice(from, from + ITEMS_IN_ONE_ASK)
        const query = stillWaitsQuery(some.map(({ address }) => address))
        const data = await askGithub(gh, query, { someMayBeMissing: true })
        some.forEach(({ id, address }, i) => {
          const now = data[`i${i}`] as StillWaits | null
          if (!now?.item) return
          const onMine = isOnItsOwnersRepository(address, owner)
          const why = whyItLeft({ ...now, item: now.item }, onMine, owner, s, Date.now())
          if (why !== undefined) gone[id] = why
        })
      }
      return gone
    },

    readMore: async ({ gh, owner }, id) => {
      const address = addressOf(id)
      if (!address) throw new Error('GitHub has no such thing.')
      const { repo } = await askGithub(gh, readMoreQuery(address))
      const { item } = repo as { item: MoreNode }
      return wordsOf(item, owner)
    }
  }
}
