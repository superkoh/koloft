import { onTestFinished, vi } from 'vitest'
import type { LineThing, WhyItIsGone } from '../../../src/core/inboxLine'
import { THE_FOLDER_ITSELF, type RepositoryInFolder } from '../../../src/core/repositoryInFolder'
import type { AgentReply } from '../../../src/core/command'
import type { GithubMain } from '../../../src/plugins/github/main/githubMain'
import {
  DEFAULT_GITHUB_INBOX,
  type GithubInboxSettings
} from '../../../src/plugins/github/shared/settings'
import type {
  CloneThatCannotBeTold,
  InboxRepository
} from '../../../src/plugins/github/shared/inboxRepositories'
import type { InboxRun } from '../../../src/shared/inbox'
import type { GitAccountView } from '../../../src/shared/types'
import { asGhPrintsIt, GithubServer, questionOf, type Person } from '../../e2e/helpers/githubWorld'
import { account, koloftWithGithub, type Setup } from './githubPlugin'

export const HOUR = 3_600_000
export const DAY = 24 * HOUR
export const NOW = Date.UTC(2026, 11, 1, 9)
export const ago = (ms: number): number => NOW - ms

export const SAM: Person = { login: 'sam-work', name: 'Sam Lake' }
export const SAM_AT_HOME: Person = { login: 'sam-home' }
export const DANA: Person = { login: 'dana-lee', name: 'Dana Lee' }
export const KIM: Person = { login: 'kim-fox' }
export const BOT: Person = { login: 'renovate', isBot: true }

export const COMPANY_SERVER = 'git.acme.test'

export interface InboxOfGithub {
  github: GithubServer
  company: GithubServer
  settings: GithubInboxSettings
  source: GithubMain['inboxSource']
  asked: { host: string; as: string; question: string }[]
  repositories(): Promise<InboxRepository[]>
  cannotBeTold(): Promise<CloneThatCannotBeTold[]>
  workspacesRescanned(): void
  koloftGh(...args: string[]): Promise<AgentReply>
  look(who?: GitAccountView): Promise<LineThing[]>
  goneBecause(ids: string[], who?: GitAccountView): Promise<Record<string, WhyItIsGone>>
  readMore(id: string): Promise<string>
}

export const NO_REPOSITORY = null
export const CANNOT_ANSWER_NOW = undefined
type MayBeOneOf = string[]
type Holds = string | MayBeOneOf | typeof NO_REPOSITORY | typeof CANNOT_ANSWER_NOW
type FoldersInside = Record<string, Holds>
export type Sidebar = Record<string, Holds | FoldersInside>

function repositoriesOf(entry: Holds | FoldersInside): RepositoryInFolder[] | undefined {
  if (entry === CANNOT_ANSWER_NOW) return undefined
  if (entry === NO_REPOSITORY) return []
  if (typeof entry === 'string' || Array.isArray(entry))
    return repositoriesOf({ [THE_FOLDER_ITSELF]: entry })
  return Object.entries(entry).map(([folder, holds]) =>
    Array.isArray(holds) ? { folder, repo: null, mayBeOneOf: holds } : { folder, repo: holds }
  )
}

export interface GivenInbox extends Pick<
  Setup,
  'known' | 'picked' | 'keyNotReadable' | 'inbox' | 'workspace'
> {
  settings?: Partial<GithubInboxSettings>
  sidebar?: Sidebar
}

export const SAMS_ACCOUNT = account(SAM.login)

export function inboxOfGithub(given: GivenInbox = {}): InboxOfGithub {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  onTestFinished(() => void vi.useRealTimers())
  const github = new GithubServer()
  const company = new GithubServer(COMPANY_SERVER)
  const settings = {
    ...DEFAULT_GITHUB_INBOX,
    accounts: (given.known ?? [SAMS_ACCOUNT]).map((a) => a.id),
    ...given.settings
  }
  const asked: InboxOfGithub['asked'] = []
  const everyRepositoryHasAWorkspace = (): Sidebar =>
    Object.fromEntries(
      [github, company]
        .flatMap(({ host, things }) => things.map(({ repo }) => `${host}/${repo}`))
        .map((repository) => [`/work/${repository}`, repository])
    )
  const sidebar = (): Sidebar => given.sidebar ?? everyRepositoryHasAWorkspace()
  const {
    inboxSource: source,
    inboxRepositories,
    workspacesRescanned,
    call
  } = koloftWithGithub({
    cwd: '/work',
    workspace: given.workspace,
    known: given.known ?? [SAMS_ACCOUNT],
    picked: given.picked ?? {},
    keyNotReadable: given.keyNotReadable,
    get pinned() {
      return Object.keys(sidebar())
    },
    inbox: {
      settings: () => settings,
      switchedOffAreNow: (repositoriesOff) => void Object.assign(settings, { repositoriesOff }),
      repositoriesIn: async (workspace) => repositoriesOf(sidebar()[workspace]),
      gh: async (args, env) => {
        const question = questionOf(args)
        const [host, as] = [env.GH_HOST!, env.GH_TOKEN!]
        asked.push({ host, as, question })
        const server = [github, company].find((s) => s.host === host)!
        return asGhPrintsIt(server.answer(as, question))
      },
      ...given.inbox
    }
  })
  const open = async (who = SAMS_ACCOUNT) =>
    (await source.accounts.open(who.id, new AbortController().signal, []))!
  return {
    github,
    company,
    settings,
    source,
    asked,
    repositories: async () => (await inboxRepositories()).listed,
    cannotBeTold: async () => (await inboxRepositories()).cannotBeTold,
    workspacesRescanned,
    koloftGh: (...args) => call('gh', args),
    look: async (who) => (await source.feed.look(await open(who))).things,
    goneBecause: async (ids, who) => source.feed.goneBecause(await open(who), ids),
    readMore: async (id) => source.feed.readMore(await open(), id)
  }
}

export function buttonOn({ card }: LineThing): InboxRun & { label: string } {
  const [button, ...more] = card.actions ?? []
  if (!button || more.length) throw new Error('A card about GitHub has exactly one button.')
  return { ...button.run, label: button.label }
}

export const buttonsByNumber = (things: LineThing[]): Record<string, string> =>
  Object.fromEntries(things.map((t) => [t.id.split('#')[1], buttonOn(t).label]))
