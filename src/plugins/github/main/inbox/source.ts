import type { GhResult } from '@core/gh'
import type { LineAccounts, LineSource } from '@core/inboxLine'
import { pluginStateOf } from '@core/switches'
import { isGhPlatform } from '@shared/gitAccountOps'
import { parseRemoteKey } from '@shared/remoteKey'
import type { GitAccountView } from '@shared/types'
import { plugin } from '../../plugin'
import type { GithubInboxSettings } from '../../shared/settings'
import { githubFeed, type GithubFeedContext } from './feed'
import { sameLogin } from './whatComesIn'

const GITHUB_DOT_COM = 'github.com'

export interface GithubInboxDeps {
  settings(): GithubInboxSettings
  gh(args: string[], env: NodeJS.ProcessEnv): Promise<GhResult>
  checkAccount(id: string): Promise<void>
  canPick(workspace: string, accountId: string): boolean
  pick(workspace: string, accountId: string): Promise<void>
  repoOf(workspace: string): Promise<string | null | undefined>
}

interface SourceDeps extends GithubInboxDeps {
  pinnedPaths(): string[]
  accounts: {
    ready(): Promise<void>
    picked(root: string): string | undefined
    all(): GitAccountView[]
    ghEnvOf(id: string): Promise<NodeJS.ProcessEnv | undefined>
  }
}

const labelOf = ({ login, host }: GitAccountView): string =>
  host === GITHUB_DOT_COM ? login : `${login} (${host})`

export function githubInboxSource(d: SourceDeps): LineSource<GithubFeedContext> {
  const everyAccount = (): GitAccountView[] =>
    d.accounts.all().filter((a) => isGhPlatform(a.platform))
  const onThisMac = (): GitAccountView[] => everyAccount().filter((a) => !a.machine)
  const accountOf = (id: string): GitAccountView | undefined => onThisMac().find((a) => a.id === id)
  const turnedOn = (): GitAccountView[] =>
    pluginStateOf(plugin.id).on
      ? onThisMac().filter((a) => d.settings().accounts.includes(a.id))
      : []
  const isOffline = (id: string): boolean => accountOf(id)?.checkError === 'offline'

  const lastKnownRepo = new Map<string, string>()
  const workspacesByRepo = async (): Promise<Map<string, string[]>> => {
    const byRepo = new Map<string, string[]>()
    await Promise.all(
      d.pinnedPaths().map(async (workspace) => {
        const repo = await d.repoOf(workspace)
        if (repo) lastKnownRepo.set(workspace, repo.toLowerCase())
        else if (repo === null) lastKnownRepo.delete(workspace)
      })
    )
    for (const workspace of d.pinnedPaths()) {
      const repo = lastKnownRepo.get(workspace)
      if (repo) byRepo.set(repo, [...(byRepo.get(repo) ?? []), workspace])
    }
    return byRepo
  }

  const accounts: LineAccounts<GithubFeedContext> = {
    inTheInbox: () =>
      turnedOn().map((a) => ({
        id: a.id,
        label: labelOf(a),
        canLook: a.status !== 'expired',
        offline: isOffline(a.id),
        signIn: String(a.addedAt)
      })),
    labelOf: (id) => {
      const account = accountOf(id)
      return account && labelOf(account)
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
    usedIn: (workspace) => {
      const picked = d.accounts.picked(workspace)
      const machine = parseRemoteKey(workspace)?.host
      return machine ? picked?.slice(`${machine} `.length) : picked
    },
    whyNotIn: (workspace, id) => {
      if (d.canPick(workspace, id)) return undefined
      const machine = parseRemoteKey(workspace)?.host
      return machine
        ? `${accountOf(id)?.login ?? 'This account'} is not signed in on ${machine}`
        : 'This folder is not a git repository'
    },
    useIn: async (workspace, id) => {
      if (!d.canPick(workspace, id)) return false
      await d.pick(workspace, id)
      return true
    }
  }

  return {
    id: plugin.id,
    name: plugin.name,
    settingKeys: plugin.settings?.keys,
    everyMin: () => d.settings().everyMin,
    accounts,
    feed: githubFeed({ settings: d.settings, workspacesByRepo })
  }
}
