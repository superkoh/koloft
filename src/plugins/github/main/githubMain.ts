import {
  answered,
  fail,
  GH_ASK_EXIT_NOT_ALLOWED,
  GH_ASK_VERB,
  GH_VERB,
  refused,
  type AgentCaller,
  type AgentVerb,
  type Parsed
} from '@core/command'
import type { Commands } from '@core/commands'
import {
  accountExpiredMessage,
  formatAccountsList,
  resolveConnectorAccount,
  WRITE_DECLINED_REFUSAL,
  type AccountToChoose,
  type ConfirmExternalWrite,
  type ExternalWriteRequest
} from '@core/connector'
import { GH_SIGNED_OUT, type GhResult } from '@core/gh'
import { isUnderAnyRoot } from '@core/isUnderAnyRoot'
import { pluginStateOf } from '@core/switches'
import { within } from '@core/within'
import { gitPlatformName, isGhPlatform } from '@shared/gitAccountOps'
import { pickRemote, serverNamed } from '@shared/githubUrl'
import { barePath, formatRemoteKey, parseRemoteKey } from '@shared/remoteKey'
import type { GitAccount, GitAccountView } from '@shared/types'
import { plugin } from '../plugin'
import { GithubCountsSweep, githubCountsData } from './countsSweep'
import {
  ghAskOf,
  ownerSlashNameOnAnyHost,
  REMOTES_GH_READS,
  repoGhActsOn,
  type GhAsk
} from './ghAsks'
import { whatIsNamed, type Named } from './ghNamed'
import { GITHUB_HOST } from '../shared/accountLabel'
import { CHANNELS } from '../shared/ipc'
import { githubInbox, type GithubInbox, type GithubInboxDeps } from './inbox/source'
import { registerGithubCommand, type GhNotRun, type GhRan } from './ghVerb'
import { githubLookups, type GithubLookup, type RepoSource } from './lookup'

export const NO_ACCOUNT_PICKED =
  'koloft: gh did not run: no GitHub account is picked for this workspace. Ask the owner to rest the pointer on this workspace in the sidebar and pick one under Account in the card that opens; Settings ▸ Connectors ▸ Git accounts is where a new one is added. The card has no Account for a folder that is not a git repository with a remote: if it holds several, run koloft gh inside one of them, or name one with --repo.'

export function notAGithubAccount(a: GitAccount): string {
  return `koloft: gh did not run: this repository does not use a GitHub account. The one picked for it is ${a.login} on ${gitPlatformName(a.platform)}.`
}

export function keyNotReadable(login: string, from = 'from the Keychain'): string {
  return `koloft: gh did not run: the key of the GitHub account "${login}" could not be read ${from}. Ask the owner to reconnect it in Settings ▸ Connectors.`
}

export function noGhOnMachine(machine: string): string {
  return `koloft: gh did not run: gh is not installed on ${machine}.`
}

export function noAccountOnServer(host: string): string {
  return `koloft: gh did not run: Koloft has no GitHub account for ${host} on this Mac. Ask the owner to add one in Settings ▸ Connectors ▸ Git accounts.`
}

export function notItsServer(host: string, account: string): string {
  return `koloft: gh did not run: the command names ${host}, and the GitHub account ${account} is not for that server.`
}

export const THIS_MACS_OWN_SIGN_IN = "this Mac's own gh sign-in"
export const THE_MACHINES_OWN_SIGN_IN = "the machine's own gh sign-in"
export const TURNED_OFF_WHILE_WAITING =
  'GitHub was turned off in Settings ▸ Connectors while this waited for the owner. Nothing was done.'
export const ACCOUNT_CHANGED_WHILE_WAITING =
  'The GitHub account of this workspace changed while this waited for the owner. Nothing was done.'
export const REPOSITORY_CHANGED_WHILE_WAITING =
  'The repository this folder points at changed while this waited for the owner. Nothing was done.'
export const REPOSITORY_NOT_READ =
  'koloft: gh did not run: Koloft could not read which repository this folder points at. Nothing was done. Name the repository in the command, or run it again.'

const SWEEP_AT_ONCE_ON_TURNING_ON_MS = 0
const LOOK_AGAIN_WITHIN_MS = 3_000

export interface GithubMainDeps {
  commands: Commands
  push(channel: string, ...args: unknown[]): boolean
  repos(wsPath: string): RepoSource
  pinnedWorkspaces(): Promise<{ path: string; missing: boolean }[]>
  restampRows(): void
  browserCookies(domain: string): Promise<{ name: string; value: string }[]>
  accounts: {
    ready(): Promise<void>
    picked(root: string): string | undefined
    mayBeUsedIn(workspace: string, foldersInside: string[]): Promise<void>
    of(root: string): Promise<GitAccount | undefined>
    all(): GitAccountView[]
    ghEnvOf(id: string): Promise<NodeJS.ProcessEnv | undefined>
    machineGh(root: string, args: string[], cwd: string): Promise<GhResult | null>
  }
  inbox: GithubInboxDeps
  ghOnThisMac(args: string[], env: NodeJS.ProcessEnv, cwd: string): Promise<GhRan>
  confirmExternalWrite: ConfirmExternalWrite
  butlerSide(tabId: string): boolean
  workspaceOfTab(tabId: string): string | undefined
  pinnedPaths(): string[]
}

interface GhToRun {
  account: GhAccount
  folder: string
  run(): Promise<GhRan | GhNotRun>
}

type GhAccount = AccountToChoose & { host: string }

interface Target {
  shown: string
  changesWithTheRepository: string | undefined
}

const accountShown = ({ label, host }: Pick<GhAccount, 'label' | 'host'>): string =>
  host === GITHUB_HOST ? label : `${label} (${host})`

export interface GithubMain {
  inboxSource: GithubInbox['source']
  inboxRepositories: GithubInbox['repositories']
  workspacesRescanned(): void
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

  const workspaceOf = (tabId: string): string | undefined =>
    d.butlerSide(tabId) ? undefined : d.workspaceOfTab(tabId)

  const ghAccount = (a: GitAccount & Pick<GitAccountView, 'checkError'>): GhAccount => ({
    id: a.id,
    host: a.host,
    connectorId: plugin.id,
    label: a.login,
    isDefault: a.default,
    status: a.status,
    offline: a.checkError === 'offline'
  })

  const accountsForTheButler = (): GhAccount[] =>
    d.accounts
      .all()
      .filter((a) => !a.machine && isGhPlatform(a.platform))
      .sort((a, b) => Number(b.platform === 'github') - Number(a.platform === 'github'))
      .map(ghAccount)

  const repoOfWorkspace = async (wsPath: string): Promise<string | undefined> => {
    const repos = d.repos(wsPath)
    const remote = pickRemote((await repos.git(wsPath, REMOTES_GH_READS)) ?? '')
    if (remote) return ownerSlashNameOnAnyHost(remote.url)
    const { amongSeveral } = await repos.placeOf(wsPath, false)
    return amongSeveral?.own?.split('/').slice(1).join('/')
  }

  const foldersInside = (
    workspace: string,
    { slug, hosts }: Named,
    holdsTheAgent: (folder: string) => boolean = () => false
  ): string[] => {
    if (!slug) return []
    const [server = GITHUB_HOST] = hosts.map(serverNamed)
    const itsOwnFirst = (isIt: (name: string) => boolean): string[] => {
      const folders = inbox.foldersOf(workspace, isIt)
      return [...folders.filter(holdsTheAgent), ...folders]
    }
    const onThatServer = itsOwnFirst((name) => name === `${server}/${slug}`)
    const onAnyServer = hosts.length ? [] : itsOwnFirst((name) => name.endsWith(`/${slug}`))
    return [...new Set([...onThatServer, ...onAnyServer])].filter((folder) => folder !== workspace)
  }

  const accountOfRepo = async (
    repo: string,
    hosts: string[],
    accounts: GhAccount[]
  ): Promise<GhAccount | undefined> => {
    const pickedIn = (folder: string): GhAccount | undefined =>
      accounts.find((a) => a.id === d.accounts.picked(folder))
    const pickedInside = (ws: string): GhAccount | undefined =>
      foldersInside(ws, { slug: repo, hosts }).map(pickedIn).find(Boolean)
    const found = await Promise.all(
      d.pinnedPaths().map(async (ws) => {
        const inside = pickedInside(ws)
        const account = inside ?? pickedIn(ws)
        if (!account || inside) return account
        return (await repoOfWorkspace(ws))?.toLowerCase() === repo ? account : undefined
      })
    )
    const known = found.find((a) => a?.host === GITHUB_HOST) ?? found.find(Boolean)
    if (known || accounts.length < 2) return known
    const clonedSince = d
      .pinnedPaths()
      .filter((ws) => !parseRemoteKey(ws))
      .map(async (ws) => {
        await within(inbox.askAgain(ws), LOOK_AGAIN_WITHIN_MS, 'it gave no answer')
        return pickedInside(ws) ?? Promise.reject(new Error('it holds no such clone'))
      })
    return Promise.any(clonedSince).catch(() => undefined)
  }

  const butlersAccount = async (
    args: string[],
    accountRef: string | undefined
  ): Promise<Parsed<GhAccount>> => {
    const all = accountsForTheButler()
    const named = accountRef === undefined ? whatIsNamed(args) : undefined
    const host = named?.hosts[0]
    const repo = named?.slug
    const accounts = host ? all.filter((a) => a.host === host) : all
    if (host && accounts.length === 0) return fail(noAccountOnServer(host))
    return resolveConnectorAccount({
      connectorId: plugin.id,
      connectorName: plugin.name,
      verb: GH_VERB,
      accountRef,
      accounts,
      guessedAccount: repo ? await accountOfRepo(repo, named.hosts, accounts) : undefined
    })
  }

  const pickedAccount = async (folder: string | undefined): Promise<Parsed<GhAccount>> => {
    const a = folder && (await d.accounts.of(folder))
    if (!a) return fail(NO_ACCOUNT_PICKED)
    return isGhPlatform(a.platform) ? { ok: true, value: ghAccount(a) } : fail(notAGithubAccount(a))
  }

  const folderWithAnAccount = async (
    folders: string[],
    workspace: string | undefined,
    args: string[],
    cwd: string
  ): Promise<string | undefined> => {
    const named = whatIsNamed(args)
    const holdsTheAgent = (folder: string): boolean => isUnderAnyRoot(cwd, [barePath(folder)])
    const insideWithOne = async (): Promise<string | undefined> => {
      const inside = workspace ? foldersInside(workspace, named, holdsTheAgent) : []
      for (const folder of inside) {
        const account = await d.accounts.of(folder)
        if (account && isGhPlatform(account.platform)) return folder
      }
      return undefined
    }
    const found = await insideWithOne()
    if (found) return found
    for (const folder of folders) if (await d.accounts.of(folder)) return folder
    if (!workspace || !named.slug) return undefined
    await inbox.askAgain(workspace)
    return insideWithOne()
  }

  // ADR-0036
  const ghOnItsMachine = async (
    { host: machine }: { host: string },
    account: GhAccount,
    folder: string,
    args: string[],
    cwd: string
  ): Promise<GhRan | GhNotRun> => {
    const ran = await d.accounts.machineGh(folder, args, cwd)
    if (!ran) return { notRun: NO_ACCOUNT_PICKED }
    if (ran.missing) return { notRun: noGhOnMachine(machine) }
    if (ran.code === GH_SIGNED_OUT && !ran.stderr.trim())
      return { notRun: keyNotReadable(accountShown(account), `on ${machine}`) }
    return ran.code === 0
      ? { ok: true, out: ran.stdout }
      : { ok: false, out: ran.stderr.trim() || ran.stdout }
  }

  const ghFor = async (
    args: string[],
    accountRef: string | undefined,
    { tabId, cwd }: AgentCaller
  ): Promise<Parsed<GhToRun>> => {
    await d.accounts.ready()
    const workspace = workspaceOf(tabId)
    const remote = workspace && parseRemoteKey(workspace)
    const inside = !!workspace && isUnderAnyRoot(cwd, [barePath(workspace)])
    const onMachine = remote && (inside ? formatRemoteKey(remote.host, cwd) : workspace)
    const folders = onMachine
      ? [onMachine]
      : [...(inside ? [cwd] : []), ...(workspace ? [workspace] : [])]
    const isButler = d.butlerSide(tabId)
    const signedInFor = isButler
      ? undefined
      : await folderWithAnAccount(folders, workspace, args, cwd)
    const found = isButler
      ? await butlersAccount(args, accountRef)
      : await pickedAccount(signedInFor)
    if (!found.ok) return found
    const account = found.value
    const other = whatIsNamed(args).hosts.find((host) => host !== account.host)
    if (other) return fail(notItsServer(other, accountShown(account)))
    if (account.status === 'expired')
      return fail(accountExpiredMessage(plugin.name, accountShown(account)))
    if (remote && onMachine && signedInFor)
      return {
        ok: true,
        value: {
          account,
          folder: onMachine,
          run: () => ghOnItsMachine(remote, account, signedInFor, args, barePath(onMachine))
        }
      }
    const env = await d.accounts.ghEnvOf(account.id)
    if (!env) return fail(keyNotReadable(accountShown(account)))
    return {
      ok: true,
      value: { account, folder: cwd, run: () => d.ghOnThisMac(args, env, cwd) }
    }
  }

  const targetOf = async (ask: GhAsk, folder: string, host?: string): Promise<Target> => {
    if ('target' in ask) return { shown: ask.target, changesWithTheRepository: ask.target }
    const remotes = (await d.repos(folder).git(folder, REMOTES_GH_READS)) ?? undefined
    const repo = repoGhActsOn(remotes ?? '', ask.repoOfTheFolder, host)
    return { shown: repo ?? barePath(folder), changesWithTheRepository: repo ?? remotes }
  }

  const requestFor = (
    ask: GhAsk,
    account: string,
    target: Target,
    caller: AgentCaller,
    commandStartedAt: number
  ): ExternalWriteRequest => ({
    connector: { id: plugin.id, name: plugin.name },
    account: { label: account },
    preview: {
      accountLabel: account,
      actionSummary: ask.action,
      target: target.shown,
      body: ''
    },
    caller,
    commandStartedAt
  })

  const runOnceAllowed = async (
    ask: GhAsk,
    args: string[],
    accountRef: string | undefined,
    caller: AgentCaller
  ): Promise<GhRan | GhNotRun> => {
    const startedAt = Date.now()
    const asked = await ghFor(args, accountRef, caller)
    if (!asked.ok) return { notRun: asked.error }
    const { account, folder } = asked.value
    const target = await targetOf(ask, folder, account.host)
    if (target.changesWithTheRepository === undefined) return { notRun: REPOSITORY_NOT_READ }
    let notRun: string | undefined
    const stop = (why: string): { ok: false; text: string } => {
      notRun = why
      return { ok: false, text: why }
    }
    const outcome = await d.confirmExternalWrite(
      requestFor(ask, accountShown(account), target, caller, startedAt),
      async () => {
        if (!pluginStateOf(plugin.id).on) return stop(TURNED_OFF_WHILE_WAITING)
        const now = await ghFor(args, accountRef, caller)
        if (!now.ok) return stop(now.error)
        if (now.value.account.id !== account.id) return stop(ACCOUNT_CHANGED_WHILE_WAITING)
        const targetNow = await targetOf(ask, now.value.folder, account.host)
        if (targetNow.changesWithTheRepository === undefined) return stop(REPOSITORY_NOT_READ)
        if (targetNow.changesWithTheRepository !== target.changesWithTheRepository)
          return stop(REPOSITORY_CHANGED_WHILE_WAITING)
        const ran = await now.value.run()
        return 'notRun' in ran ? stop(ran.notRun) : { ok: ran.ok, text: ran.out }
      }
    )
    if (outcome.decision !== 'approved') return { notRun: WRITE_DECLINED_REFUSAL }
    if (notRun) return { notRun }
    return { ok: outcome.result.ok, out: outcome.result.text }
  }

  registerGithubCommand(d.commands, {
    isButler: d.butlerSide,
    accountsList: () => formatAccountsList(plugin.name, accountsForTheButler()),
    run: async (args, accountRef, caller) => {
      const gh = await ghFor(args, accountRef, caller)
      return gh.ok ? gh.value.run() : { notRun: gh.error }
    },
    runOnceAllowed
  })

  const askForPlainGh: AgentVerb = async (args, caller) => {
    const startedAt = Date.now()
    const ask = pluginStateOf(plugin.id).on ? ghAskOf(args) : undefined
    if (!ask) return answered('')
    await d.accounts.ready()
    const remote = parseRemoteKey(workspaceOf(caller.tabId) ?? '')
    const folder = remote ? formatRemoteKey(remote.host, caller.cwd) : caller.cwd
    const picked = await d.accounts.of(folder)
    const account = picked && isGhPlatform(picked.platform) ? ghAccount(picked) : undefined
    const ownSignIn = remote ? THE_MACHINES_OWN_SIGN_IN : THIS_MACS_OWN_SIGN_IN
    const shown = account ? accountShown(account) : ownSignIn
    const { decision } = await d.confirmExternalWrite(
      requestFor(ask, shown, await targetOf(ask, folder, account?.host), caller, startedAt)
    )
    return decision === 'approved'
      ? answered('')
      : refused(WRITE_DECLINED_REFUSAL, GH_ASK_EXIT_NOT_ALLOWED)
  }
  d.commands.register({ [GH_ASK_VERB]: askForPlainGh })

  const inbox = githubInbox({
    ...d.inbox,
    pinnedPaths: d.pinnedPaths,
    repositoriesChanged: (repositories) => d.push(CHANNELS.inboxRepositories, repositories),
    accounts: d.accounts
  })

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
    inboxSource: inbox.source,
    inboxRepositories: inbox.repositories,
    workspacesRescanned: () => void inbox.workspacesRescanned(),
    lookup,
    rowData: (wsPath) => githubCountsData(counts.get(wsPath)),
    sweepNow: () => void counts.sweep(),
    followSwitch
  }
}
