import type { GhResult } from '@core/gh'
import type { LineAccounts, LineSource } from '@core/inboxLine'
import { pluginStateOf } from '@core/switches'
import { isGhPlatform } from '@shared/gitAccountOps'
import { parseRemoteKey } from '@shared/remoteKey'
import type { GitAccountView } from '@shared/types'
import { plugin } from '../../plugin'
import { accountLabel, GITHUB_HOST } from '../../shared/accountLabel'
import type { RepositoriesOfWorkspaces } from '../../shared/inboxRepositories'
import type { GithubInboxSettings } from '../../shared/settings'
import { githubFeed, repositoryOf, type GithubFeedContext } from './feed'
import { sameLogin } from './whatComesIn'
import {
  workspaceRepositories,
  type WorkspaceRepositories,
  type WorkspaceRepositoriesDeps
} from './workspaceRepositories'

const GITHUB_SENDS_NOTIFICATIONS_FROM = 'notifications@github.com'

// GMAIL§6
const sendsMailFrom = (host: string): string =>
  host === GITHUB_HOST ? GITHUB_SENDS_NOTIFICATIONS_FROM : `@${new URL(`https://${host}`).hostname}`

export interface GithubInboxDeps {
  settings(): GithubInboxSettings
  gh(args: string[], env: NodeJS.ProcessEnv): Promise<GhResult>
  checkAccount(id: string): Promise<void>
  whyItCannotUse(
    workspace: string,
    accountId: string
  ): Promise<'not-signed-in' | 'no-repository' | undefined>
  pick(workspace: string, accountId: string): Promise<void>
  repositoriesIn: WorkspaceRepositoriesDeps['repositoriesIn']
  switchedOffAreNow: WorkspaceRepositoriesDeps['switchedOffAreNow']
  savedRepositories: Pick<WorkspaceRepositoriesDeps, 'load' | 'save'>
  lookNow(): void
}

interface SourceDeps extends GithubInboxDeps {
  pinnedPaths(): string[]
  repositoriesChanged(repositories: RepositoriesOfWorkspaces): void
  accounts: {
    ready(): Promise<void>
    picked(root: string): string | undefined
    mayBeUsedIn: WorkspaceRepositoriesDeps['accountsMayBeUsedIn']
    all(): GitAccountView[]
    ghEnvOf(id: string): Promise<NodeJS.ProcessEnv | undefined>
  }
}

export interface GithubInbox {
  source: LineSource<GithubFeedContext>
  repositories(): Promise<RepositoriesOfWorkspaces>
  workspacesRescanned(): Promise<void>
  foldersOf: WorkspaceRepositories['foldersOf']
  askAgain: WorkspaceRepositories['askAgain']
}

export function githubInbox(d: SourceDeps): GithubInbox {
  const everyAccount = (): GitAccountView[] =>
    d.accounts.all().filter((a) => isGhPlatform(a.platform))
  const onThisMac = (): GitAccountView[] => everyAccount().filter((a) => !a.machine)
  const accountOf = (id: string): GitAccountView | undefined => onThisMac().find((a) => a.id === id)
  const turnedOn = (): GitAccountView[] =>
    pluginStateOf(plugin.id).on
      ? onThisMac().filter((a) => d.settings().accounts.includes(a.id))
      : []
  const isOffline = (id: string): boolean => accountOf(id)?.checkError === 'offline'

  const repositories = workspaceRepositories({
    ...d.savedRepositories,
    pinnedPaths: d.pinnedPaths,
    repositoriesIn: d.repositoriesIn,
    accountsMayBeUsedIn: d.accounts.mayBeUsedIn,
    off: () => d.settings().repositoriesOff,
    switchedOffAreNow: d.switchedOffAreNow,
    changed: d.repositoriesChanged
  })
  let lookedWith = repositories.inWorkspaces()
  const workspacesRescanned = async (): Promise<void> => {
    if (!pluginStateOf(plugin.id).on) return
    await repositories.askNewOnes()
    if (!turnedOn().length) return
    const now = repositories.inWorkspaces()
    if (now === lookedWith) return
    lookedWith = now
    d.lookNow()
  }

  const accounts: LineAccounts<GithubFeedContext> = {
    inTheInbox: () =>
      turnedOn().map((a) => ({
        id: a.id,
        label: accountLabel(a),
        canLook: a.status !== 'expired',
        offline: isOffline(a.id),
        signIn: String(a.addedAt)
      })),
    labelOf: (id) => {
      const account = d.accounts.all().find((a) => a.id === id)
      return account && accountLabel(account)
    },
    open: async (id) => {
      await d.accounts.ready()
      if (isOffline(id)) await d.checkAccount(id)
      const account = accountOf(id)
      if (!account || isOffline(id)) return null
      const env = await d.accounts.ghEnvOf(id)
      if (!env) throw new Error('no saved sign-in')
      const { host, login } = account
      const isOneOf = (some: GitAccountView[], who: string): boolean =>
        some.some((a) => a.host === host && sameLogin(a.login, who))
      return {
        host,
        gh: (args) => d.gh(args, env),
        owner: {
          login,
          isOwn: (who) => isOneOf(everyAccount(), who),
          isInTheInbox: (who) => isOneOf(turnedOn(), who)
        }
      }
    },
    couldNotLook: (id) => d.checkAccount(id),
    folderFor: (workspace, thingId) =>
      repositories.foldersOf(workspace, (name) => name === repositoryOf(thingId))[0] ?? workspace,
    usedIn: (folder) => {
      const picked = d.accounts.picked(folder)
      if (!picked) return []
      const machine = parseRemoteKey(folder)?.host
      return [machine ? picked.slice(`${machine} `.length) : picked]
    },
    onePerWorkspace: true,
    whyNotIn: async (folder, id) => {
      const why = await d.whyItCannotUse(folder, id)
      if (why === 'no-repository') return 'Koloft found no git repository there'
      const where = parseRemoteKey(folder)?.host ?? 'this Mac'
      return why && `${accountOf(id)?.login ?? 'This account'} is not signed in on ${where}`
    },
    useIn: async (folder, id) => {
      if (await d.whyItCannotUse(folder, id)) return false
      await d.pick(folder, id)
      return true
    }
  }

  return {
    source: {
      id: plugin.id,
      name: plugin.name,
      settingKeys: plugin.settings?.keys,
      sendsMailFrom: () =>
        turnedOn().length
          ? [...new Set([GITHUB_HOST, ...onThisMac().map(({ host }) => host)])].map(sendsMailFrom)
          : [],
      everyMin: () => d.settings().everyMin,
      accounts,
      feed: githubFeed({ settings: d.settings, repositories })
    },
    repositories: async () => {
      await repositories.askAll()
      return repositories.shown()
    },
    workspacesRescanned,
    foldersOf: repositories.foldersOf,
    askAgain: repositories.askAgain
  }
}
