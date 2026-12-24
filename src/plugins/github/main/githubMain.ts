import {
  answered,
  GH_ASK_EXIT_NOT_ALLOWED,
  GH_ASK_VERB,
  refused,
  type AgentCaller,
  type AgentVerb
} from '@core/command'
import type { Commands } from '@core/commands'
import {
  WRITE_DECLINED_REFUSAL,
  type ConfirmExternalWrite,
  type ExternalWriteRequest
} from '@core/connector'
import { slug, type GhResult } from '@core/gh'
import { isUnderAnyRoot } from '@core/isUnderAnyRoot'
import { pluginStateOf } from '@core/switches'
import { parseGithubRemote } from '@shared/githubUrl'
import { formatRemoteKey, parseRemoteKey } from '@shared/remoteKey'
import { plugin } from '../plugin'
import { GithubCountsSweep, githubCountsData } from './countsSweep'
import { ghAskOf, REMOTES_GH_READS, remoteGhActsOn, type GhAsk } from './ghAsks'
import { registerGithubCommand, repoFlagOf, type GhRan } from './ghVerb'
import { githubLookups, type GithubLookup, type RepoSource } from './lookup'

const NO_GITHUB_ACCOUNT_ON_THE_MACHINE =
  'Koloft has picked no GitHub account for this workspace on its machine; pick one in Settings ▸ Accounts ▸ Git, or run gh there yourself.'

export const THIS_MACS_OWN_SIGN_IN = "this Mac's own gh sign-in"
export const THE_MACHINES_OWN_SIGN_IN = "the machine's own gh sign-in"
export const TURNED_OFF_WHILE_WAITING =
  'GitHub was turned off in Settings ▸ Connectors while this waited for the owner. Nothing was done.'
export const ACCOUNT_CHANGED_WHILE_WAITING =
  'The GitHub account of this workspace changed while this waited for the owner. Nothing was done.'

const SWEEP_AT_ONCE_ON_TURNING_ON_MS = 0

export interface GhSignIn {
  login?: string
  env?: NodeJS.ProcessEnv
}

export interface GithubMainDeps {
  commands: Commands
  repos(wsPath: string): RepoSource
  pinnedWorkspaces(): Promise<{ path: string; missing: boolean }[]>
  restampRows(): void
  browserCookies(domain: string): Promise<{ name: string; value: string }[]>
  accounts: {
    ready(): Promise<void>
    picked(root: string): string | undefined
    ghSignIn(root: string): Promise<GhSignIn>
    ghSignInForRepo(repo: string | undefined, pinned: string[]): Promise<GhSignIn>
    ghLoginOfFolder(root: string): Promise<string | undefined>
    machineGh(root: string, args: string[]): Promise<GhResult | null>
  }
  ghOnThisMac(args: string[], env: NodeJS.ProcessEnv | undefined, cwd: string): Promise<GhRan>
  confirmExternalWrite: ConfirmExternalWrite
  butlerSide(tabId: string): boolean
  workspaceOfTab(tabId: string): string | undefined
  pinnedPaths(): string[]
}

export interface GithubMain {
  lookup(root: string): GithubLookup
  rowData(wsPath: string): Readonly<Record<string, unknown>> | undefined
  sweepNow(): void
  followSwitch(): void
}

// PLATFORM§32
async function signedInOnTheWorkbenchBrowser(d: GithubMainDeps): Promise<boolean> {
  try {
    const jar = await d.browserCookies('github.com')
    return jar.some(
      (c) => (c.name === 'logged_in' && c.value === 'yes') || c.name === 'user_session'
    )
  } catch {
    return false
  }
}

export function startGithubMain(d: GithubMainDeps): GithubMain {
  const lookups = githubLookups({
    // PLATFORM§1
    countedAs: (root) => d.accounts.picked(root),
    signedIn: () => signedInOnTheWorkbenchBrowser(d)
  })
  const lookup = (root: string): GithubLookup => lookups(d.repos(root))
  const counts = new GithubCountsSweep({
    workspaces: d.pinnedWorkspaces,
    openCounts: (wsPath) => lookup(wsPath).openCounts(wsPath),
    onChange: d.restampRows
  })

  const machineOf = (tabId: string): { workspace: string; host: string; path: string } | null => {
    const workspace = d.butlerSide(tabId) ? undefined : d.workspaceOfTab(tabId)
    const remote = workspace && parseRemoteKey(workspace)
    return remote ? { workspace: workspace!, ...remote } : null
  }

  // PLATFORM§1 ADR-0036
  const ghFor = async (
    args: string[],
    tabId: string,
    cwd: string
  ): Promise<{ account?: string; folder: string; run(): Promise<GhRan> }> => {
    await d.accounts.ready()
    const machine = machineOf(tabId)
    if (machine) {
      const folder = isUnderAnyRoot(cwd, [machine.path])
        ? formatRemoteKey(machine.host, cwd)
        : machine.workspace
      return {
        account: await d.accounts.ghLoginOfFolder(folder),
        folder,
        run: async () => {
          const ran = await d.accounts.machineGh(folder, args)
          if (!ran) return { ok: false, out: NO_GITHUB_ACCOUNT_ON_THE_MACHINE }
          return ran.code === 0
            ? { ok: true, out: ran.stdout }
            : { ok: false, out: ran.stderr.trim() || ran.stdout }
        }
      }
    }
    const workspace = d.butlerSide(tabId) ? undefined : d.workspaceOfTab(tabId)
    const { login, env } = workspace
      ? await d.accounts.ghSignIn(workspace)
      : await d.accounts.ghSignInForRepo(repoFlagOf(args), d.pinnedPaths())
    return {
      account: login ?? THIS_MACS_OWN_SIGN_IN,
      folder: cwd,
      run: () => d.ghOnThisMac(args, env, cwd)
    }
  }

  const targetOf = async (ask: GhAsk, folder: string): Promise<string> => {
    if ('target' in ask) return ask.target
    const config = await d.repos(folder).git(folder, REMOTES_GH_READS)
    const remote = remoteGhActsOn(config ?? '', ask.repoOfTheFolder)
    if (remote && 'ownerSlashName' in remote) return remote.ownerSlashName
    const repo = remote && parseGithubRemote(remote.url)
    return repo ? slug(repo) : (parseRemoteKey(folder)?.path ?? folder)
  }

  const requestFor = async (
    ask: GhAsk,
    account: string,
    folder: string,
    caller: AgentCaller
  ): Promise<ExternalWriteRequest> => ({
    connector: { id: plugin.id, name: plugin.name },
    account: { label: account },
    preview: {
      accountLabel: account,
      actionSummary: ask.action,
      target: await targetOf(ask, folder),
      body: ''
    },
    caller
  })

  registerGithubCommand(d.commands, {
    writesInEnglishOnly: d.butlerSide,
    run: async (args, tabId, cwd) => (await ghFor(args, tabId, cwd)).run(),
    runOnceAllowed: async (ask, args, caller) => {
      const { account, folder } = await ghFor(args, caller.tabId, caller.cwd)
      if (!account) return { ok: false, out: NO_GITHUB_ACCOUNT_ON_THE_MACHINE }
      const outcome = await d.confirmExternalWrite(
        await requestFor(ask, account, folder, caller),
        async () => {
          if (!pluginStateOf(plugin.id).on) return { ok: false, text: TURNED_OFF_WHILE_WAITING }
          const now = await ghFor(args, caller.tabId, caller.cwd)
          if (now.account !== account) return { ok: false, text: ACCOUNT_CHANGED_WHILE_WAITING }
          const { ok, out } = await now.run()
          return { ok, text: out }
        }
      )
      if (outcome.decision !== 'approved') return 'not-allowed'
      return { ok: outcome.result.ok, out: outcome.result.text }
    }
  })

  const askForPlainGh: AgentVerb = async (args, caller) => {
    const ask = pluginStateOf(plugin.id).on ? ghAskOf(args) : undefined
    if (!ask) return answered('')
    await d.accounts.ready()
    const machine = machineOf(caller.tabId)
    const folder = machine ? formatRemoteKey(machine.host, caller.cwd) : caller.cwd
    const account =
      (await d.accounts.ghLoginOfFolder(folder)) ??
      (machine ? THE_MACHINES_OWN_SIGN_IN : THIS_MACS_OWN_SIGN_IN)
    const { decision } = await d.confirmExternalWrite(
      { ...(await requestFor(ask, account, folder, caller)), theSessionRunsIt: true },
      async () => ({ ok: true, text: '' })
    )
    return decision === 'approved'
      ? answered('')
      : refused(WRITE_DECLINED_REFUSAL, GH_ASK_EXIT_NOT_ALLOWED)
  }
  d.commands.register({ [GH_ASK_VERB]: askForPlainGh })

  let running: boolean | undefined
  const followSwitch = (): void => {
    const on = pluginStateOf(plugin.id).on
    if (on === running) return
    const first = running === undefined
    running = on
    if (on) counts.start(first ? undefined : SWEEP_AT_ONCE_ON_TURNING_ON_MS)
    else counts.stop()
  }

  return {
    lookup,
    rowData: (wsPath) => githubCountsData(counts.get(wsPath)),
    sweepNow: () => void counts.sweep(),
    followSwitch
  }
}
