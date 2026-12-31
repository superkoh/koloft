import { execFileSync } from 'node:child_process'
import type { AgentReply } from '../../../src/core/command'
import { Commands } from '../../../src/core/commands'
import type { WriteAsk, WriteAskEnd } from '../../../src/core/connector'
import { GH_SIGNED_OUT, type GhResult } from '../../../src/core/gh'
import { isUnderAnyRoot } from '../../../src/core/isUnderAnyRoot'
import { WriteAsks } from '../../../src/main/connectors'
import { accountKey } from '../../../src/main/gitAccountChecks'
import { GithubRepos } from '../../../src/main/githubRepos'
import { startGithubMain, type GithubMain } from '../../../src/plugins/github/main/githubMain'
import type { GithubInboxDeps } from '../../../src/plugins/github/main/inbox/source'
import { DEFAULT_GITHUB_INBOX } from '../../../src/plugins/github/shared/settings'
import { PLUGINS } from '../../../src/plugins/list'
import { gitAccountId } from '../../../src/shared/gitAccountOps'
import { formatRemoteKey, parseRemoteKey } from '../../../src/shared/remoteKey'
import type { GitAccountView, SessionInfo } from '../../../src/shared/types'

export const MACHINE = 'box'
export const ON_A_MACHINE = {
  workspace: formatRemoteKey(MACHINE, '/srv/app'),
  cwd: '/srv/app/sub'
}
const silent = { stdout: '', stderr: '' }
export const KEY_NOT_READABLE_THERE: GhResult = { ...silent, code: GH_SIGNED_OUT, missing: false }
export const NO_GH_THERE: GhResult = { ...silent, code: 127, missing: true }
export const ACCOUNT_GONE_THERE = null

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
  })

export function account(login: string, over: Partial<GitAccountView> = {}): GitAccountView {
  const host = over.host ?? 'github.com'
  return {
    id: gitAccountId(host, login),
    platform: host === 'github.com' ? 'github' : 'ghes',
    url: `https://${host}`,
    host,
    login,
    default: false,
    status: 'ok',
    addedAt: 1,
    usedBy: [],
    ...over
  }
}

export interface Accounts {
  known: GitAccountView[]
  picked: Record<string, GitAccountView>
  keyNotReadable: Set<string>
}

export interface Setup {
  cwd?: string
  workspace?: string
  butler?: boolean
  pinned?: string[]
  login?: string
  known?: GitAccountView[]
  picked?: Record<string, GitAccountView>
  repositoriesWithNoPick?: string[]
  keyNotReadable?: GitAccountView[]
  owner?: 'allows' | 'declines' | 'says nothing'
  findsTheAccountMs?: number
  whileItWaits?: (accounts: Accounts) => void
  gh?: { ok: boolean; out: string }
  machineAnswers?: GhResult | null
  inbox?: Partial<GithubInboxDeps>
}

export interface GhRun {
  on: 'this Mac' | 'a machine'
  where: string
  args: string[]
  signedInAs?: string
}

export interface KoloftWithGithub extends Pick<
  GithubMain,
  'inboxSource' | 'inboxRepositories' | 'workspacesRescanned'
> {
  call(verb: string, args: string[]): Promise<AgentReply>
  dialogs: WriteAsk[]
  ends: WriteAskEnd[]
  ran: GhRun[]
  foldersGitReadIn: string[]
}

export function koloftWithGithub(setup: Setup & { cwd: string }): KoloftWithGithub {
  const { cwd, workspace = setup.cwd } = setup
  const only = setup.login ? account(setup.login, { default: true }) : undefined
  const accounts: Accounts = {
    known: setup.known ?? (only ? [only] : []),
    picked: setup.picked ?? (only ? { [workspace]: only } : {}),
    keyNotReadable: new Set(setup.keyNotReadable?.map((a) => a.id))
  }
  const pickedIn = (folder: string): GitAccountView | undefined => {
    const [itsRepository] = [
      ...Object.keys(accounts.picked),
      ...(setup.repositoriesWithNoPick ?? [])
    ]
      .filter((repository) => isUnderAnyRoot(folder, [repository]))
      .sort((a, b) => b.length - a.length)
    return accounts.picked[itsRepository]
  }
  const said = setup.gh ?? { ok: true, out: 'done' }
  const dialogs: WriteAsk[] = []
  const ends: WriteAskEnd[] = []
  const ran: GhRun[] = []
  const foldersGitReadIn: string[] = []

  const writeAsks = new WriteAsks({
    show: () => {},
    owner: { waitsOnTheOwner: () => {}, ownerAnswered: () => {} }
  })
  writeAsks.listen({
    asked: (id, ask) => {
      dialogs.push(ask)
      setup.whileItWaits?.(accounts)
      if (setup.owner === 'says nothing') return
      setTimeout(() => writeAsks.answer(id, setup.owner !== 'declines'))
    },
    running: () => {},
    ended: (_id, end) => ends.push(end)
  })

  const repos = new GithubRepos({
    accounts: () => accounts.known,
    git: async (where, args) => {
      foldersGitReadIn.push(where)
      try {
        return git(parseRemoteKey(where)?.path ?? where, ...args)
      } catch {
        return null
      }
    }
  })
  const commands = new Commands(PLUGINS)
  const { inboxSource, inboxRepositories, workspacesRescanned } = startGithubMain({
    commands,
    push: () => true,
    repos: () => repos,
    pinnedWorkspaces: async () => [],
    restampRows: () => {},
    browserCookies: async () => [],
    accounts: {
      ready: async () => {
        if (setup.findsTheAccountMs)
          await new Promise((found) => setTimeout(found, setup.findsTheAccountMs))
      },
      picked: (where) => {
        const a = pickedIn(where)
        return a && accountKey(a.id, a.machine)
      },
      of: async (where) => pickedIn(where),
      mayBeUsedIn: async () => {},
      all: () => accounts.known,
      ghEnvOf: async (id) => {
        const a = accounts.known.find((known) => known.id === id && !known.machine)
        return a && !accounts.keyNotReadable.has(id)
          ? { GH_TOKEN: a.login, GH_HOST: a.host }
          : undefined
      },
      machineGh: async (where, args, runsIn) => {
        const a = pickedIn(where)
        if (!a) return null
        if (setup.machineAnswers !== undefined) return setup.machineAnswers
        ran.push({
          on: 'a machine',
          where: formatRemoteKey(parseRemoteKey(where)!.host, runsIn),
          args,
          signedInAs: a.login
        })
        return said.ok
          ? { code: 0, stdout: said.out, stderr: '', missing: false }
          : { code: 1, stdout: '', stderr: said.out, missing: false }
      }
    },
    ghOnThisMac: async (args, env, where) => {
      ran.push({ on: 'this Mac', where, args, signedInAs: env.GH_TOKEN })
      return said
    },
    inbox: {
      settings: () => DEFAULT_GITHUB_INBOX,
      gh: async () => ({ ...silent, code: 1, missing: false }),
      checkAccount: async () => {},
      whyItCannotUse: async () => 'not-signed-in',
      pick: async () => {},
      repositoriesIn: async () => [],
      switchedOffAreNow: () => {},
      savedRepositories: { load: () => ({}), save: () => {} },
      lookNow: () => {},
      ...setup.inbox
    },
    confirmExternalWrite: writeAsks.confirm,
    butlerSide: () => setup.butler ?? false,
    workspaceOfTab: () => workspace,
    pinnedPaths: () => setup.pinned ?? []
  })
  const session = { title: 'Fix login' } as SessionInfo
  return {
    call: (verb, args) => commands.dispatch(verb, args, { tabId: 'tab-1', cwd, session }),
    dialogs,
    ends,
    ran,
    foldersGitReadIn,
    inboxSource,
    inboxRepositories,
    workspacesRescanned
  }
}
