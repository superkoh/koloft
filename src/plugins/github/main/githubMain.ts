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
import { slug, type GhResult } from '@core/gh'
import { isUnderAnyRoot } from '@core/isUnderAnyRoot'
import { pluginStateOf } from '@core/switches'
import { gitPlatformName, isGhPlatform } from '@shared/gitAccountOps'
import { barePath, formatRemoteKey, parseRemoteKey } from '@shared/remoteKey'
import type { GitAccount, GitAccountView } from '@shared/types'
import { plugin } from '../plugin'
import { GithubCountsSweep, githubCountsData } from './countsSweep'
import { readGhArgs } from './ghArgs'
import { ghAskOf, REMOTES_GH_READS, repoGhActsOn, type GhAsk } from './ghAsks'
import { registerGithubCommand, repoFlagOf, type GhNotRun, type GhRan } from './ghVerb'
import { githubLookups, type GithubLookup, type RepoSource } from './lookup'

export const NO_ACCOUNT_PICKED =
  'koloft: gh did not run: no GitHub account is picked for this workspace. Ask the owner to rest the pointer on this workspace in the sidebar and pick one under Account in the card that opens; Settings ▸ Connectors ▸ Git accounts is where a new one is added. The card has no Account for a folder that is not a git repository with a remote, so koloft gh cannot run there.'

export function notAGithubAccount(a: GitAccount): string {
  return `koloft: gh did not run: this repository does not use a GitHub account. The one picked for it is ${a.login} on ${gitPlatformName(a.platform)}.`
}

export function keyNotReadable(login: string): string {
  return `koloft: gh did not run: the key of the GitHub account "${login}" could not be read from the Keychain. Ask the owner to reconnect it in Settings ▸ Connectors.`
}

export function noAccountOnServer(host: string): string {
  return `koloft: gh did not run: Koloft has no GitHub account for ${host} on this Mac. Ask the owner to add one in Settings ▸ Connectors ▸ Git accounts.`
}

export const THIS_MACS_OWN_SIGN_IN = "this Mac's own gh sign-in"
export const THE_MACHINES_OWN_SIGN_IN = "the machine's own gh sign-in"
export const TURNED_OFF_WHILE_WAITING =
  'GitHub was turned off in Settings ▸ Connectors while this waited for the owner. Nothing was done.'
export const ACCOUNT_CHANGED_WHILE_WAITING =
  'The GitHub account of this workspace changed while this waited for the owner. Nothing was done.'

const GITHUB_HOST = 'github.com'
const SWEEP_AT_ONCE_ON_TURNING_ON_MS = 0

export interface GithubMainDeps {
  commands: Commands
  repos(wsPath: string): RepoSource
  pinnedWorkspaces(): Promise<{ path: string; missing: boolean }[]>
  restampRows(): void
  browserCookies(domain: string): Promise<{ name: string; value: string }[]>
  accounts: {
    ready(): Promise<void>
    picked(root: string): string | undefined
    of(root: string): Promise<GitAccount | undefined>
    all(): GitAccountView[]
    ghEnvOf(id: string): Promise<NodeJS.ProcessEnv | undefined>
    machineGh(root: string, args: string[]): Promise<GhResult | null>
  }
  ghOnThisMac(args: string[], env: NodeJS.ProcessEnv, cwd: string): Promise<GhRan>
  confirmExternalWrite: ConfirmExternalWrite
  butlerSide(tabId: string): boolean
  workspaceOfTab(tabId: string): string | undefined
  pinnedPaths(): string[]
}

interface GhToRun {
  account: GhAccount
  folder: string
  run(): Promise<GhRan>
}

type GhAccount = AccountToChoose & { host: string }

interface Named {
  slug?: string
  host?: string
}

const SITES_OF_ONE_SERVER = /^(www|gist)\./

// PLATFORM§32
function whatIsNamed(args: string[]): Named {
  const { words, value } = readGhArgs(args)
  if (words[0] === 'api') return { host: value('hostname')?.toLowerCase() }
  const [, , subject = ''] = words
  const named = repoFlagOf(args) ?? (/^https?:/.test(subject) ? subject : '')
  const parts = named
    .toLowerCase()
    .replace(/^([a-z]+:\/\/)?([^/@]*@)?/, '')
    .replace(/(\.git)?\/?$/, '')
    .split('/')
  const host = parts.length > 2 ? parts.shift()?.replace(SITES_OF_ONE_SERVER, '') : undefined
  const [owner, name] = parts
  return { host, slug: name && `${owner}/${name}` }
}

const accountShown = ({ label, host }: Pick<GhAccount, 'label' | 'host'>): string =>
  host === GITHUB_HOST ? label : `${label} (${host})`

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
    const onGithub = await repos.repoFor(wsPath)
    if (onGithub) return slug(onGithub)
    return repoGhActsOn((await repos.git(wsPath, REMOTES_GH_READS)) ?? '', 'first-remote')
  }

  const accountOfRepo = async (
    repo: string,
    accounts: GhAccount[]
  ): Promise<GhAccount | undefined> => {
    const picked = d.pinnedPaths().flatMap((ws) => {
      const account = accounts.find((a) => a.id === d.accounts.picked(ws))
      return account ? [{ ws, account }] : []
    })
    const repos = await Promise.all(picked.map(({ ws }) => repoOfWorkspace(ws)))
    const found = picked.flatMap(({ account }, i) =>
      repos[i]?.toLowerCase() === repo ? [account] : []
    )
    return found.find((a) => a.host === GITHUB_HOST) ?? found[0]
  }

  const butlersAccount = async (
    args: string[],
    accountRef: string | undefined
  ): Promise<Parsed<GhAccount>> => {
    const all = accountsForTheButler()
    const { slug: repo, host } = accountRef === undefined ? whatIsNamed(args) : {}
    const accounts = host ? all.filter((a) => a.host === host) : all
    if (host && accounts.length === 0) return fail(noAccountOnServer(host))
    return resolveConnectorAccount({
      connectorId: plugin.id,
      connectorName: plugin.name,
      verb: GH_VERB,
      isButler: true,
      workspaceKey: '',
      accountRef,
      accounts,
      bindings: {},
      guessedAccount: repo ? await accountOfRepo(repo, accounts) : undefined
    })
  }

  const pickedAccount = async (folder: string | undefined): Promise<Parsed<GhAccount>> => {
    const a = folder && (await d.accounts.of(folder))
    if (!a) return fail(NO_ACCOUNT_PICKED)
    return isGhPlatform(a.platform) ? { ok: true, value: ghAccount(a) } : fail(notAGithubAccount(a))
  }

  // ADR-0036
  const ghOnItsMachine = async (folder: string, args: string[]): Promise<GhRan> => {
    const ran = await d.accounts.machineGh(folder, args)
    if (!ran) return { ok: false, out: NO_ACCOUNT_PICKED }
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
    const itsFolder =
      remote && isUnderAnyRoot(cwd, [remote.path]) ? formatRemoteKey(remote.host, cwd) : workspace
    const found = d.butlerSide(tabId)
      ? await butlersAccount(args, accountRef)
      : await pickedAccount(itsFolder)
    if (!found.ok) return found
    const account = found.value
    if (account.status === 'expired')
      return fail(accountExpiredMessage(plugin.name, accountShown(account)))
    if (remote && itsFolder)
      return {
        ok: true,
        value: { account, folder: itsFolder, run: () => ghOnItsMachine(itsFolder, args) }
      }
    const env = await d.accounts.ghEnvOf(account.id)
    if (!env) return fail(keyNotReadable(accountShown(account)))
    return {
      ok: true,
      value: { account, folder: cwd, run: () => d.ghOnThisMac(args, env, cwd) }
    }
  }

  const targetOf = async (ask: GhAsk, folder: string): Promise<string> => {
    if ('target' in ask) return ask.target
    const config = await d.repos(folder).git(folder, REMOTES_GH_READS)
    return repoGhActsOn(config ?? '', ask.repoOfTheFolder) ?? barePath(folder)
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

  const runOnceAllowed = async (
    ask: GhAsk,
    args: string[],
    accountRef: string | undefined,
    caller: AgentCaller
  ): Promise<GhRan | GhNotRun> => {
    const asked = await ghFor(args, accountRef, caller)
    if (!asked.ok) return { notRun: asked.error }
    const { account, folder } = asked.value
    let notRun: string | undefined
    const stop = (why: string): { ok: false; text: string } => {
      notRun = why
      return { ok: false, text: why }
    }
    const outcome = await d.confirmExternalWrite(
      await requestFor(ask, accountShown(account), folder, caller),
      async () => {
        if (!pluginStateOf(plugin.id).on) return stop(TURNED_OFF_WHILE_WAITING)
        const now = await ghFor(args, accountRef, caller)
        if (!now.ok) return stop(now.error)
        if (now.value.account.id !== account.id) return stop(ACCOUNT_CHANGED_WHILE_WAITING)
        const { ok, out } = await now.value.run()
        return { ok, text: out }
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
    const ask = pluginStateOf(plugin.id).on ? ghAskOf(args) : undefined
    if (!ask) return answered('')
    await d.accounts.ready()
    const remote = parseRemoteKey(workspaceOf(caller.tabId) ?? '')
    const folder = remote ? formatRemoteKey(remote.host, caller.cwd) : caller.cwd
    const picked = await d.accounts.of(folder)
    const account =
      picked && isGhPlatform(picked.platform)
        ? accountShown(ghAccount(picked))
        : remote
          ? THE_MACHINES_OWN_SIGN_IN
          : THIS_MACS_OWN_SIGN_IN
    const { decision } = await d.confirmExternalWrite(
      await requestFor(ask, account, folder, caller)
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
