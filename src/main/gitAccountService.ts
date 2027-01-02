import { execFile } from 'child_process'
import { randomUUID } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { barePath, formatRemoteKey, parseRemoteKey } from '@shared/remoteKey'
import type {
  AccountStatus,
  GitAccount,
  GitAccountRemoveResult,
  GitAccountSuggestion,
  GitAccountView,
  GitLoginProgress,
  GitLoginStart,
  GitMachine,
  GitPlatform,
  GitRepoPick,
  GitTokenAdd,
  GitTokenAddResult,
  WorkspaceGitAccount,
  WorkspaceGitSsh
} from '@shared/types'
import {
  GITHUB_DOT_COM,
  GIT_LOGIN_RE,
  gitAccountId,
  gitAccountUrl,
  gitHostOf,
  gitPlatformName,
  gitSignIn,
  gitSshKeysPage,
  isGhPlatform
} from '@shared/gitAccountOps'
import { gitTokenDelete, gitTokenRead, gitTokenWrite } from './accounts'
import {
  dismissSuggestion,
  listGitMachines,
  listGitAccounts,
  listGitPicks,
  listLeftoverKeys,
  removeGitAccount,
  setDefaultGitAccount,
  setGitPick,
  setGitPickSshKey,
  setLeftoverKeys,
  suggestionDismissed,
  upsertGitAccount
} from './gitAccounts'
import { accountKey, GitAccountChecks, type AccountHealth } from './gitAccountChecks'
import { suggestFor } from './gitAccountSuggest'
import { GitAuthRequests, type GitAuthRequest, type GitCredential } from './gitAuthRequests'
import {
  GITHUB_URL,
  apiTargetOf,
  credentialUrlOf,
  gitAccountsDir,
  gitConfigEnv,
  rewriteConfigText,
  sshKeyComment,
  sshKeyConfigText,
  sshKeyPath,
  withoutConfigEntries,
  writeGitAccountConfigs
} from './gitConfigFile'
import { loginFromSshGreeting, SSH_SAFE_OPTIONS, sshSetting } from './gitClues'
import {
  httpsTurnedAway,
  REMOTE_URLS,
  remoteUrlsOf,
  rewriteRulesFor,
  type HttpsTurnedAway,
  type RepoRemotes
} from './gitSshRemotes'
import { GH_TOKEN_VARIABLES, NO_SIGN_IN_FOR_OTHER_SERVERS } from './gitCredentialScripts'
import { CredentialManager, type GcmAccount, type GcmSignIn } from './gitCredentialManager'
import { GitRepoKeys } from './gitRepoKey'
import {
  GitMachineAccounts,
  keyOnMachine,
  throughTempStore,
  type MachineRun,
  type SshKeyMade
} from './gitMachineAccounts'
import type { UpdateSwitches } from './remote/gitAccounts'
import type { GhResult } from '@core/gh'
import type { GitRunResult } from './gitSteps'
import { problemOf } from './remote/ssh'
import type { PushAccess } from './githubApi'
import { identify, missingScopeOn, pushAccessOn, type Identity } from './gitPlatformApi'
import { GithubLogin } from './githubLogin'

const CLUE_COMMAND_KILL_MS = 10_000
const REQUEST_DIR = /^koloft-git-(\d+)-/
const SSH_KEY_REFUSED = /Permission denied \(publickey/
const PICKED_WITHOUT_ASKING: GitAccountSuggestion['kind'][] = [
  'use',
  'only-one-can-push',
  'default-can-push'
]

// PLATFORM§49
function ghReadsGhTokenFor(host: string): boolean {
  return host === 'github.com' || host.endsWith('.ghe.com')
}

export function newGitRequestDir(): string {
  return `/tmp/koloft-git-${process.pid}-${randomUUID()}`
}

export function sweepStaleGitRequestDirs(alive: (pid: number) => boolean): void {
  let names: string[] = []
  try {
    names = fs.readdirSync('/tmp')
  } catch {
    return
  }
  for (const n of names) {
    const pid = Number(REQUEST_DIR.exec(n)?.[1])
    if (pid && pid !== process.pid && !alive(pid))
      fs.rmSync(path.join('/tmp', n), { recursive: true, force: true })
  }
}

function runForClue(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string }
): Promise<GitRunResult> {
  return new Promise((resolve) => {
    const child = execFile(
      cmd,
      args,
      { cwd: opts.cwd, env: opts.env, timeout: CLUE_COMMAND_KILL_MS },
      (err, stdout, stderr) => {
        const code = (err as { code?: unknown } | null)?.code
        resolve({
          code: !err ? 0 : typeof code === 'number' ? code : null,
          stdout: String(stdout),
          stderr: String(stderr)
        })
      }
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(opts.input ?? '')
  })
}

function readText(p: string): string | null {
  try {
    return fs.readFileSync(p, 'utf8')
  } catch {
    return null
  }
}

function identityFailure(platform: GitPlatform, me: Identity & { ok: false }): string {
  const who = gitPlatformName(platform)
  if (me.error === 'offline')
    return `${who} could not be reached to read the new account. Check the connection and try again.`
  if (me.error === 'expired') return `${who} did not accept the new sign-in. Try again.`
  return `${who} did not say which account signed in. Try again.`
}

function signedInAsAnother(login: string, again?: string): string | null {
  if (!again || login.toLowerCase() === again.toLowerCase()) return null
  return `You signed in as ${login}. This account is ${again}. Nothing was changed.`
}

interface OrgCheck {
  id: string
  wsPath: string
  blocked?: { org: string; sso?: true }
}

export interface GitAccountServiceDeps {
  userData: string
  requestDir: string
  gitHelper: string
  ghBin: string | undefined
  gcmBin: string | undefined
  gcmNamespacePrefix: string
  baseEnv(): Promise<NodeJS.ProcessEnv>
  repoOf(wsPath: string): Promise<{ owner: string; name: string } | null>
  openInBrowser(url: string): void
  progress(p: GitLoginProgress): void
  accountsChanged(views: GitAccountView[]): void
  picksChanged(): void
  runOnMachine: MachineRun
}

type Scope = Pick<GitMachine, 'accounts' | 'picks'>

function setupFailedOn(machine: string): string {
  return `Koloft could not set the account up on ${machine}.`
}

interface SigningFor {
  machine?: string
  again?: string
}

interface GcmRun {
  run: GcmSignIn
  account: GcmAccount
  machine?: string
  url?: string
}

export class GitAccountService {
  private keys: GitRepoKeys
  private readonly master: string
  private scopes = new Map<string | undefined, Scope>()
  private onMachine: GitMachineAccounts
  private signingFor: SigningFor = {}
  private checkingMachine: object | null = null
  private machineTurns = new Map<string, Promise<unknown>>()
  private settingUpOn = new Set<string>()
  private offline = new Set<string>()
  private removing = new Set<string>()
  private found = new Map<string, GitAccountSuggestion>()
  private orgChecks = new Map<string, OrgCheck>()
  private remotes = new Map<string, RepoRemotes>()
  private sshHosts = new Map<string, Promise<string | null>>()
  private scanned = new Map<string, string>()
  private httpsRefused = new Map<string, HttpsTurnedAway>()
  private publicKeys = new Map<string, string>()
  private requests: GitAuthRequests
  private checks: GitAccountChecks
  private login: GithubLogin
  private gcm: CredentialManager
  private gcmRun: GcmRun | null = null
  private loginEnv: NodeJS.ProcessEnv = { ...process.env }

  constructor(private d: GitAccountServiceDeps) {
    this.onMachine = new GitMachineAccounts(d.runOnMachine)
    this.keys = new GitRepoKeys(undefined, async (machine, paths) =>
      this.accountsIn(machine).length
        ? this.onMachine.repoKeys(machine, paths)
        : paths.map(() => null)
    )
    this.master = this.reload()
    this.gcm = new CredentialManager({
      bin: d.gcmBin,
      stateDir: path.join(gitAccountsDir(d.userData), 'gcm'),
      env: () => this.loginEnv
    })
    this.checks = new GitAccountChecks({
      accounts: (machine) => this.accountsIn(machine),
      machines: () => [...this.scopes.keys()].filter((m) => m !== undefined),
      health: (a) => this.health(a),
      healthOnMachine: async (machine, accounts) => {
        const syncOwed = listLeftoverKeys(machine).length > 0 && !this.settingUpOn.has(machine)
        if (!syncOwed || (await this.syncMachine(machine)))
          return this.onMachine.health(machine, accounts)
        const left = listLeftoverKeys(machine)
        const inStep = (a: GitAccount): boolean => !left.includes(keyOnMachine(a))
        const settled = accounts.filter(inStep)
        const unsettled = accounts.filter((a) => !inStep(a))
        return new Map([
          ...(await this.onMachine.health(machine, settled)),
          ...(await this.onMachine.health(machine, unsettled, false))
        ])
      },
      setStatus: (id, status, machine) => this.setStatus(id, status, machine),
      setOffline: (id, offline, machine) => {
        const key = accountKey(id, machine)
        if (offline === this.offline.has(key)) return
        if (offline) this.offline.add(key)
        else this.offline.delete(key)
        this.accountsChanged()
      }
    })
    this.requests = new GitAuthRequests({
      credential: (req) => this.credential(req),
      ghToken: (id) => this.ghToken(id),
      rejected: (id) => this.rejected(id)
    })
    this.login = new GithubLogin({
      ghBin: d.ghBin,
      userData: d.userData,
      openInBrowser: d.openInBrowser,
      progress: d.progress,
      signedIn: (url, token) =>
        this.signedIn(url === GITHUB_DOT_COM ? 'github' : 'ghes', url, { token }, this.signingFor)
    })
  }

  private signInStoreRoot(): string {
    return path.join(gitAccountsDir(this.d.userData), 'machine-sign-in')
  }

  start(): void {
    fs.rmSync(this.signInStoreRoot(), { recursive: true, force: true })
    fs.mkdirSync(this.d.requestDir, { recursive: true, mode: 0o700 })
    this.requests.watch(this.d.requestDir)
    this.accountsChanged()
    this.checks.start()
    void this.d.baseEnv().then((env) => (this.loginEnv = env))
  }

  stop(): void {
    this.login.cancel()
    this.loginCancel()
    // PLATFORM§69
    fs.rmSync(this.d.requestDir, { recursive: true, force: true, maxRetries: 3 })
  }

  // ADR-0033
  configEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return gitConfigEnv(env, this.master)
  }

  private reload(): string {
    this.scopes = new Map([
      [undefined, { accounts: listGitAccounts(), picks: listGitPicks() }],
      ...Object.entries(listGitMachines()).map(([m, { accounts, picks }]): [string, Scope] => [
        m,
        { accounts, picks: picks.map((p) => ({ ...p, repo: formatRemoteKey(m, p.repo) })) }
      ])
    ])
    const texts = new Map<string, string>()
    for (const p of this.picksIn()) {
      const rules = this.remotes.get(p.repo)?.rules
      if (p.sshKey) texts.set(p.repo, sshKeyConfigText(this.keyPath(p.account)))
      else if (rules) texts.set(p.repo, rewriteConfigText(rules))
    }
    return writeGitAccountConfigs(
      gitAccountsDir(this.d.userData),
      this.picksIn(),
      this.accountsIn(),
      this.d.gitHelper,
      texts
    )
  }

  private keyPath(id: string): string {
    return sshKeyPath(gitAccountsDir(this.d.userData), id)
  }

  private machineOf(repo: string | null): string | undefined {
    return repo ? parseRemoteKey(repo)?.host : undefined
  }

  private accountsIn(machine?: string): GitAccount[] {
    return this.scopes.get(machine)?.accounts ?? []
  }

  private picksIn(machine?: string): GitRepoPick[] {
    return this.scopes.get(machine)?.picks ?? []
  }

  private pickOf(repo: string | null): GitRepoPick | undefined {
    return this.picksIn(this.machineOf(repo)).find((p) => p.repo === repo)
  }

  private pickFor(repo: string | null): GitAccount | undefined {
    return this.account(this.pickOf(repo)?.account, this.machineOf(repo))
  }

  private async sshHostname(
    dest: string,
    port: string | undefined,
    sshG: (args: string[]) => Promise<GitRunResult>,
    machine = ''
  ): Promise<string | null> {
    const key = `${machine} ${dest} ${port ?? ''}`
    let known = this.sshHosts.get(key)
    if (!known) {
      known = sshG(['-G', ...(port ? ['-p', port] : []), dest]).then((g) => {
        const host = (g.code === 0 && sshSetting(g.stdout, 'hostname')) || null
        if (!host) this.sshHosts.delete(key)
        return host
      })
      this.sshHosts.set(key, known)
    }
    return known
  }

  // PLATFORM§53 ADR-0035
  private async scanRemotes(repo: string, env: NodeJS.ProcessEnv): Promise<boolean> {
    const a = this.pickFor(repo)
    if (!a) return false
    const config = await fs.promises.stat(path.join(repo, 'config')).catch(() => null)
    const stamp = `${a.id} ${config?.mtimeMs}`
    if (this.scanned.get(repo) === stamp) return false
    const listed = await runForClue('git', ['-C', repo, 'config', '--get-regexp', REMOTE_URLS], {
      env: withoutConfigEntries(env)
    })
    const found = await rewriteRulesFor(a, remoteUrlsOf(listed.stdout), (dest, port) =>
      this.sshHostname(dest, port, (args) => runForClue('ssh', args, { env }))
    )
    if (this.pickFor(repo)?.id !== a.id) return false
    this.scanned.set(repo, stamp)
    this.remotes.set(repo, found)
    return true
  }

  fetchFailed(wsPath: string, stderr: string): void {
    const repo = this.keys.known(wsPath)
    if (repo) void this.fetchRefused(repo, stderr)
  }

  // ADR-0035
  private async fetchRefused(repo: string, stderr: string): Promise<void> {
    const a = this.pickFor(repo)
    const sshKey = this.pickOf(repo)?.sshKey
    if (sshKey === 'works' && SSH_KEY_REFUSED.test(stderr)) await this.checkKey(repo)
    if (!a || sshKey) return
    const turned = httpsTurnedAway(stderr, a.platform)
    if (!turned || !(await this.sshRemoteOf(repo, a))) return
    const { publicKey } = await this.sshKey(a, this.machineOf(repo), false)
    const pick = this.pickOf(repo)
    if (pick?.account !== a.id || pick.sshKey) return
    if (publicKey !== undefined) {
      await this.useKey(repo, publicKey)
      return
    }
    if (this.httpsRefused.get(repo) === turned) return
    this.httpsRefused.set(repo, turned)
    this.d.picksChanged()
  }

  private async sshRemoteOf(repo: string, a: GitAccount): Promise<RepoRemotes['ssh']> {
    const machine = this.machineOf(repo)
    if (!machine) return this.remotes.get(repo)?.ssh
    const listed = await this.onMachine.remoteUrlsOfEach(machine, [barePath(repo)])
    return listed ? (await this.remotesOn(machine, a, listed[0])).ssh : undefined
  }

  private async sshKey(
    a: GitAccount,
    machine: string | undefined,
    make: boolean
  ): Promise<SshKeyMade> {
    if (machine)
      return this.inTurn(machine, async () =>
        this.account(a.id, machine) ? this.onMachine.sshKey(machine, a, make) : {}
      )
    const key = this.keyPath(a.id)
    if (!fs.existsSync(key)) {
      if (!make) return {}
      fs.mkdirSync(path.dirname(key), { recursive: true, mode: 0o700 })
      const made = await runForClue(
        'ssh-keygen',
        ['-q', '-t', 'ed25519', '-N', '', '-C', sshKeyComment(a), '-f', key],
        {}
      )
      if (made.code !== 0) return { problem: problemOf(made) }
    }
    return { publicKey: this.publicKeyOf(a.id) }
  }

  async makeSshKey(wsPath: string): Promise<string | undefined> {
    const repo = await this.keys.resolve(wsPath)
    const a = this.pickFor(repo)
    if (!repo || !a) return undefined
    const machine = this.machineOf(repo)
    const { publicKey, problem } = await this.sshKey(a, machine, true)
    if (problem) return `Koloft could not make an SSH key on ${machine ?? 'this Mac'} (${problem}).`
    if (publicKey !== undefined && this.pickFor(repo)?.id === a.id)
      return this.useKey(repo, publicKey)
    return undefined
  }

  // ADR-0035
  private async useKey(repo: string, publicKey: string): Promise<string | undefined> {
    const machine = this.machineOf(repo)
    setGitPickSshKey(
      barePath(repo),
      { sshKey: 'unchecked', ...(machine && { publicKeyOnMachine: publicKey }) },
      machine
    )
    this.httpsRefused.delete(repo)
    this.changed()
    return this.checkKey(repo)
  }

  async checkSshKey(wsPath: string): Promise<string | undefined> {
    const repo = await this.keys.resolve(wsPath)
    return repo ? this.checkKey(repo) : undefined
  }

  // PLATFORM§48 PLATFORM§53
  private async checkKey(repo: string): Promise<string | undefined> {
    const a = this.pickFor(repo)
    if (!a) return undefined
    const machine = this.machineOf(repo)
    const notChecked = (why: string): string => {
      this.d.picksChanged()
      return `Koloft could not check the SSH key on ${machine ?? 'this Mac'} (${why}).`
    }
    const { publicKey, problem } = await this.sshKey(a, machine, false)
    if (problem) return notChecked(problem)
    if (machine && publicKey === undefined) return this.keyIsGone(repo, a, machine)
    if (machine && !(await this.syncMachine(machine))) return notChecked('no answer from it')
    const ssh = await this.sshRemoteOf(repo, a)
    const key = machine ? await this.onMachine.sshKeyPath(machine, a) : this.keyPath(a.id)
    if (!ssh || !key) return notChecked('found no SSH remote of the repository to check it with')
    const hello = await this.greetWithKey(key, ssh, machine)
    const theLinkFailed = machine && hello.code !== 0
    if (theLinkFailed) return notChecked(problemOf(hello))
    const login = loginFromSshGreeting(hello)
    if (!login && !SSH_KEY_REFUSED.test(hello.stderr))
      return notChecked(hello.stderr.trim().split('\n').at(-1) || 'no answer from the git server')
    if (!this.usesKeyOf(repo, a)) return undefined
    setGitPickSshKey(
      barePath(repo),
      {
        sshKey: login?.toLowerCase() === a.login.toLowerCase() ? 'works' : 'not-taken',
        ...(machine && { publicKeyOnMachine: publicKey })
      },
      machine
    )
    this.changed()
    return undefined
  }

  private usesKeyOf(repo: string, a: GitAccount): boolean {
    const pick = this.pickOf(repo)
    return pick?.account === a.id && !!pick.sshKey
  }

  private async keyIsGone(repo: string, a: GitAccount, machine: string): Promise<undefined> {
    if (!this.usesKeyOf(repo, a)) return
    setGitPick(barePath(repo), a.id, machine)
    this.httpsRefused.set(repo, 'forbidden')
    await this.changedOn(machine)
  }

  private async greetWithKey(
    key: string,
    ssh: NonNullable<RepoRemotes['ssh']>,
    machine: string | undefined
  ): Promise<GitRunResult> {
    const args = [
      ...SSH_SAFE_OPTIONS,
      '-i',
      key,
      '-o',
      'IdentitiesOnly=yes',
      ...(ssh.port ? ['-p', ssh.port] : []),
      ssh.dest
    ]
    if (machine) return this.onMachine.sshGreeting(machine, args)
    return runForClue('ssh', args, { env: await this.d.baseEnv() })
  }

  private publicKeyOf(id: string): string {
    const known = this.publicKeys.get(id) ?? readText(`${this.keyPath(id)}.pub`)?.trim()
    if (known) this.publicKeys.set(id, known)
    return known ?? ''
  }

  private sshView(repo: string, a: GitAccount): WorkspaceGitSsh | undefined {
    const { sshKey: state, publicKeyOnMachine } = this.pickOf(repo) ?? {}
    if (state && state !== 'works') {
      return {
        kind: 'key',
        publicKey: this.machineOf(repo) ? (publicKeyOnMachine ?? '') : this.publicKeyOf(a.id),
        keysPage: gitSshKeysPage(a),
        notTakenYet: state === 'not-taken'
      }
    }
    const turned = this.httpsRefused.get(repo)
    return turned && { kind: 'https-refused', sshOnly: turned === 'ssh-only' }
  }

  private account(id: string | undefined, machine?: string): GitAccount | undefined {
    return this.accountsIn(machine).find((a) => a.id === id)
  }

  private async secret(a: GitAccount): Promise<GitCredential | null> {
    if (a.gcmNamespace) {
      const cred = await this.gcm.get(a)
      return cred && a.platform === 'gitea' ? { ...cred, username: a.login } : cred
    }
    const token = await gitTokenRead(a.host, a.login)
    return token ? { username: a.login, password: token } : null
  }

  private async token(a: GitAccount): Promise<string | null> {
    return (await this.secret(a))?.password ?? null
  }

  // PLATFORM§46
  private async credential(req: GitAuthRequest): Promise<GitCredential | null> {
    const a = this.account(req.account)
    if (!a) return null
    const server = new URL(credentialUrlOf(a))
    if (req.host.toLowerCase() !== server.host || `${req.protocol}:` !== server.protocol)
      return null
    return this.secret(a)
  }

  private async ghToken(id: string): Promise<string | null> {
    const a = this.account(id)
    return a && isGhPlatform(a.platform) ? this.token(a) : null
  }

  private rejected(id: string): void {
    const a = this.account(id)
    if (a?.platform === 'other') this.setStatus(id, 'expired')
    else if (a) void this.checks.checkOne(id)
  }

  private async health(a: GitAccount): Promise<AccountHealth> {
    if (a.platform === 'other') return 'unknown'
    const { cred, answered } = a.gcmNamespace
      ? await this.gcm.look(a)
      : { cred: await this.secret(a), answered: false }
    const token = cred?.password
    if (!token && !answered) return 'unknown'
    const me = await identify(apiTargetOf(a), token ?? '')
    if (this.removing.has(a.id)) return 'unknown'
    if (me.ok) return token ? 'ok' : 'unknown'
    if (me.error === 'failed') return 'unknown'
    return me.error
  }

  async refreshRepoKeys(workspaces: string[]): Promise<void> {
    const env = await this.d.baseEnv()
    const [, scanned] = await Promise.all([
      this.keys.refresh(workspaces),
      Promise.all(this.picksIn().map((p) => this.scanRemotes(p.repo, env)))
    ])
    if (scanned.includes(true)) this.reload()
    this.accountsChanged()
  }

  async mayBeUsedIn(wsPath: string, foldersInside: string[]): Promise<void> {
    if (await this.keys.holds(wsPath, foldersInside)) this.accountsChanged()
  }

  views(): GitAccountView[] {
    const usedBy = (a: GitAccount, machine?: string): string[] => [
      ...new Set(
        this.picksIn(machine)
          .filter((p) => p.account === a.id)
          .flatMap((p) => this.keys.workspacesOf(p.repo))
      )
    ]
    return [...this.scopes].flatMap(([machine, s]) =>
      s.accounts.map((a) => ({
        ...a,
        usedBy: usedBy(a, machine),
        ...(machine && { machine }),
        ...(this.offline.has(accountKey(a.id, machine)) && { checkError: 'offline' as const })
      }))
    )
  }

  private accountsChanged(): void {
    this.d.accountsChanged(this.views())
  }

  changed(): void {
    this.reload()
    this.found.clear()
    this.accountsChanged()
    this.d.picksChanged()
  }

  private async changedOn(machine: string): Promise<void> {
    this.reload()
    await this.syncMachine(machine)
    this.changed()
  }

  private setStatus(id: string, status: AccountStatus, machine?: string): void {
    const a = this.account(id, machine)
    if (!a) return
    const { expiredAt = Date.now(), ...rest } = a
    upsertGitAccount({ ...rest, status, ...(status === 'expired' && { expiredAt }) }, machine)
    this.changed()
  }

  pickableOnMachine(wsPath: string): boolean {
    const machine = this.machineOf(wsPath)
    return !!machine && this.accountsIn(machine).length > 0
  }

  pickedAccount(root: string): string | undefined {
    const repo = this.keys.known(root)
    const id = this.pickFor(repo)?.id
    return id && accountKey(id, this.machineOf(repo))
  }

  workspaceAccount(wsPath: string): WorkspaceGitAccount | undefined {
    const repo = this.keys.known(wsPath)
    const a = this.pickFor(repo)
    if (!repo || !a) return undefined
    const check = this.orgChecks.get(repo)
    const ssh = this.sshView(repo, a)
    return {
      id: a.id,
      login: a.login,
      host: a.host,
      platform: a.platform,
      ...(a.author && { author: a.author }),
      status: a.status,
      sharedWith: this.keys.workspacesOf(repo).filter((p) => p !== wsPath),
      ...(check?.blocked &&
        check.id === a.id && {
          pushBlockedByOrg: check.blocked.org,
          ...(check.blocked.sso && { pushNeedsSso: true })
        }),
      ...(ssh && { ssh })
    }
  }

  async accountOf(root: string): Promise<GitAccount | undefined> {
    return this.pickFor(await this.keys.resolve(root))
  }

  // PLATFORM§49
  async ghEnvOf(id: string): Promise<NodeJS.ProcessEnv | undefined> {
    const token = await this.ghToken(id)
    if (!token) return undefined
    const { host } = this.account(id)!
    const env: NodeJS.ProcessEnv = { ...process.env }
    for (const k of GH_TOKEN_VARIABLES) delete env[k]
    const [itsOwn, otherServers] = ghReadsGhTokenFor(host)
      ? ['GH_TOKEN', 'GH_ENTERPRISE_TOKEN']
      : ['GH_ENTERPRISE_TOKEN', 'GH_TOKEN']
    return { ...env, [itsOwn]: token, [otherServers]: NO_SIGN_IN_FOR_OTHER_SERVERS, GH_HOST: host }
  }

  async ghEnv(root: string): Promise<NodeJS.ProcessEnv | undefined> {
    const a = await this.accountOf(root)
    return a?.platform === 'github' ? this.ghEnvOf(a.id) : undefined
  }

  // ADR-0036
  async machineGh(root: string, args: string[], cwd = barePath(root)): Promise<GhResult | null> {
    const at = parseRemoteKey(root)
    const a = at && (await this.accountOf(root))
    if (!at || !a || !isGhPlatform(a.platform)) return null
    return this.onMachine.gh(at.host, at.path, args, cwd)
  }

  // PLATFORM§33
  machineLoginPath(machine: string): Promise<string> {
    return this.onMachine.loginPath(machine)
  }

  machineUpdateSwitches(
    machine: string,
    shellFiles: string | undefined
  ): () => Promise<UpdateSwitches> {
    return this.onMachine.updateSwitches(machine, shellFiles)
  }

  private newAccount(
    platform: GitPlatform,
    url: string,
    me: { login: string; author?: GitAccount['author'] },
    secret: { token: string } | { gcmNamespace: string },
    machine?: string
  ): { account: GitAccount; before: GitAccount | undefined } {
    const host = gitHostOf(url)
    const id = gitAccountId(host, me.login)
    const before = this.account(id, machine)
    return {
      before,
      account: {
        id,
        platform,
        url,
        host,
        login: me.login,
        ...(me.author && { author: me.author }),
        ...('gcmNamespace' in secret && { gcmNamespace: secret.gcmNamespace }),
        default: false,
        status: 'ok',
        addedAt: before?.addedAt ?? Date.now()
      }
    }
  }

  private async save(
    platform: GitPlatform,
    url: string,
    me: { login: string; author?: GitAccount['author'] },
    secret: { token: string } | { gcmNamespace: string }
  ): Promise<GitAccount> {
    const { account, before } = this.newAccount(platform, url, me, secret)
    if ('token' in secret) {
      if (!(await gitTokenWrite(account.host, me.login, secret.token)))
        throw new Error('keychain write failed')
    }
    upsertGitAccount(account)
    if (before?.gcmNamespace && before.gcmNamespace !== account.gcmNamespace)
      void this.gcm.erase(before)
    if (before && !before.gcmNamespace && 'gcmNamespace' in secret)
      void gitTokenDelete(before.host, before.login)
    this.checks.signedIn(account.id)
    this.changed()
    this.askOrgsAgain(account)
    return account
  }

  // ADR-0036
  private async saveOnMachine(
    machine: string,
    platform: GitPlatform,
    url: string,
    me: { login: string; author?: GitAccount['author'] },
    secret: { token: string } | { gcmNamespace: string; store: string }
  ): Promise<void> {
    const { account } = this.newAccount(platform, url, me, secret, machine)
    await this.checks.whileSavingSignIn(account.id, machine, () =>
      this.inTurn(machine, () => {
        this.settingUpOn.add(machine)
        return this.putOnMachine(machine, account, secret).finally(() =>
          this.settingUpOn.delete(machine)
        )
      })
    )
    this.askOrgsAgain(account, machine)
  }

  private async putOnMachine(
    machine: string,
    account: GitAccount,
    secret: { token: string } | { store: string }
  ): Promise<void> {
    const before = this.account(account.id, machine)
    const key = keyOnMachine(account)
    const keyBefore = before && keyOnMachine(before)
    setLeftoverKeys(machine, [
      ...new Set([...listLeftoverKeys(machine), key, ...(keyBefore ? [keyBefore] : [])])
    ])
    this.reload()
    const others = this.accountsIn(machine).filter((a) => a.id !== account.id)
    const sync = (): Promise<boolean> => this.syncMachineNow(machine, [...others, account])
    const send = (): Promise<boolean> =>
      'token' in secret
        ? this.onMachine.writeToken(machine, account, secret.token)
        : this.onMachine.moveGcmStore(machine, secret.store)
    const overwritesTheKeyBefore = key === keyBefore
    const setUp = overwritesTheKeyBefore
      ? (await sync()) && (await send())
      : (await send()) && (await sync())
    if (
      !setUp ||
      (account.gcmNamespace && !(await this.onMachine.helperAnswers(machine, account)))
    ) {
      void this.syncMachine(machine)
      throw new Error('machine setup failed')
    }
    upsertGitAccount(account, machine)
    this.changed()
    await this.forgetLeftovers(machine)
  }

  private async forgetLeftovers(machine: string): Promise<void> {
    const inUse = this.accountsIn(machine).map(keyOnMachine)
    const left = listLeftoverKeys(machine)
    const unused = left.filter((k) => !inUse.includes(k))
    if (unused.length && !(await this.onMachine.forget(machine, unused)).ok) return
    if (left.length) setLeftoverKeys(machine, [])
  }

  private async syncAndForgetLeftovers(machine: string): Promise<boolean> {
    const synced = await this.syncMachineNow(machine)
    if (synced) await this.forgetLeftovers(machine)
    return synced
  }

  private async signedIn(
    platform: GitPlatform,
    url: string,
    secret: { token: string } | { gcmNamespace: string; cred: GitCredential; store?: string },
    { machine, again }: SigningFor
  ): Promise<{ ok: true; login: string } | { ok: false; message: string }> {
    const token = 'token' in secret ? secret.token : secret.cred.password
    const me = await identify(apiTargetOf({ platform, url }), token)
    if (!me.ok) return { ok: false, message: identityFailure(platform, me) }
    const another = signedInAsAnother(me.login, again)
    if (another) return { ok: false, message: another }
    const kept =
      'token' in secret ? secret : { gcmNamespace: secret.gcmNamespace, store: secret.store ?? '' }
    try {
      if (machine) await this.saveOnMachine(machine, platform, url, me, kept)
      else await this.save(platform, url, me, kept)
    } catch {
      return {
        ok: false,
        message: machine ? setupFailedOn(machine) : 'Koloft could not save the account.'
      }
    }
    return { ok: true, login: me.login }
  }

  async loginStart(
    platform: GitPlatform,
    raw: string,
    machine?: string,
    again?: string
  ): Promise<GitLoginStart> {
    if (this.gcmRun || this.login.running || this.checkingMachine)
      return { ok: false, error: 'busy' }
    const url = gitAccountUrl(platform, raw)
    const how = url && gitSignIn(platform, url)
    if (!url || !how || how === 'token') return { ok: false, error: 'bad-url' }
    if (how === 'browser' && !this.gcm.available()) return { ok: false, error: 'no-gcm' }
    if (machine) {
      const check = {}
      this.checkingMachine = check
      let cancelled = false
      const ready = await this.onMachine.ready(machine, how === 'browser').finally(() => {
        cancelled = this.checkingMachine !== check
        if (!cancelled) this.checkingMachine = null
      })
      if (cancelled) return { ok: false, error: 'busy' }
      if (!ready.ok) return ready
    }
    this.signingFor = { machine, again }
    if (how === 'gh') return this.login.start(url)
    return this.gcmLogin(platform, url, this.signingFor)
  }

  // PLATFORM§50 ADR-0034 ADR-0036
  private gcmLogin(platform: GitPlatform, url: string, signingFor: SigningFor): GitLoginStart {
    const { machine } = signingFor
    const namespace = `${this.d.gcmNamespacePrefix}-${randomUUID()}`
    const account = { platform, url, gcmNamespace: namespace }
    this.d.progress({ phase: 'browser' })
    const g = { account, machine } as GcmRun
    this.gcmRun = g
    const signIn = async (store?: string): Promise<void> => {
      g.run = this.gcm.signIn(
        account,
        (opened) => {
          g.url = opened
          if (this.gcmRun === g) this.d.progress({ phase: 'browser', url: opened })
        },
        store
      )
      const r = await g.run.done
      if (this.gcmRun !== g) return
      const fail = (message: string): void => {
        this.gcmRun = null
        if (!machine) void this.gcm.erase(account)
        this.d.progress({ phase: 'failed', message })
      }
      if ('error' in r) return fail(`Sign-in did not finish${r.error ? `: ${r.error}` : '.'}`)
      const saved = await this.signedIn(
        platform,
        url,
        { gcmNamespace: namespace, cred: r, store },
        signingFor
      )
      if (this.gcmRun !== g) return
      if (!saved.ok) return fail(saved.message)
      this.gcmRun = null
      this.d.progress({ phase: 'saved', login: saved.login })
    }
    void (machine ? throughTempStore(this.signInStoreRoot(), signIn) : signIn())
    return { ok: true }
  }

  loginCancel(): void {
    this.login.cancel()
    this.checkingMachine = null
    const g = this.gcmRun
    if (!g) return
    this.gcmRun = null
    g.run.cancel()
    if (!g.machine) void g.run.done.then(() => this.gcm.erase(g.account))
  }

  loginBrowser(): void {
    if (this.gcmRun?.url) this.d.openInBrowser(this.gcmRun.url)
    else this.login.openInBrowser()
  }

  checkAll(): void {
    void this.checks.checkAll()
  }

  async addToken(add: GitTokenAdd): Promise<GitTokenAddResult> {
    const url = gitAccountUrl(add.platform, add.url)
    if (!url) return { ok: false, error: 'bad-url' }
    if (add.machine) {
      const ready = await this.onMachine.ready(add.machine, false)
      if (!ready.ok) return ready.error === 'machine' ? ready : { ok: false, error: 'failed' }
    }
    let me: { login: string; author?: GitAccount['author'] }
    let scope: string | undefined
    if (add.platform === 'other') {
      const login = add.username?.trim() ?? ''
      if (!GIT_LOGIN_RE.test(login)) return { ok: false, error: 'rejected' }
      me = { login }
    } else {
      const found = await identify(apiTargetOf({ platform: add.platform, url }), add.token)
      if (!found.ok)
        return { ok: false, error: found.error === 'expired' ? 'rejected' : found.error }
      scope = missingScopeOn(add.platform, found.scopes)
      me = found
    }
    const another = signedInAsAnother(me.login, add.again)
    if (another) return { ok: false, error: 'other-account', message: another }
    if (scope) return { ok: false, error: 'missing-scope', scope }
    try {
      if (add.machine)
        await this.saveOnMachine(add.machine, add.platform, url, me, { token: add.token })
      else await this.save(add.platform, url, me, { token: add.token })
    } catch {
      return add.machine
        ? { ok: false, error: 'machine', message: setupFailedOn(add.machine) }
        : { ok: false, error: 'failed' }
    }
    return { ok: true, login: me.login }
  }

  private async removeOnMachine(id: string, machine: string): Promise<GitAccountRemoveResult> {
    const a = this.account(id, machine)
    if (!a) return { ok: true }
    const forgot = await this.onMachine.forgetAccount(machine, a)
    if (!forgot.ok) return forgot
    removeGitAccount(id, machine)
    this.reload()
    await this.syncAndForgetLeftovers(machine)
    this.changed()
    return forgot
  }

  async remove(id: string, machine?: string, anyway = false): Promise<GitAccountRemoveResult> {
    const a = this.account(id, machine)
    if (!a) return { ok: true }
    if (machine && anyway) {
      removeGitAccount(a.id, machine)
      this.changed()
      return { ok: true }
    }
    if (machine) return this.inTurn(machine, () => this.removeOnMachine(id, machine))
    this.removing.add(a.id)
    const erase = a.gcmNamespace ? this.gcm.erase(a) : gitTokenDelete(a.host, a.login)
    if (!(await erase.finally(() => this.removing.delete(a.id))))
      return { ok: false, problem: 'the Keychain did not delete its token' }
    for (const f of [this.keyPath(a.id), `${this.keyPath(a.id)}.pub`]) fs.rmSync(f, { force: true })
    this.publicKeys.delete(a.id)
    removeGitAccount(a.id)
    this.offline.delete(a.id)
    this.changed()
    return { ok: true }
  }

  makeDefault(id: string, machine?: string): void {
    setDefaultGitAccount(id, machine)
    this.reload()
    this.accountsChanged()
  }

  private inTurn<T>(machine: string, job: () => Promise<T>): Promise<T> {
    const turn = (this.machineTurns.get(machine) ?? Promise.resolve()).then(job)
    this.machineTurns.set(
      machine,
      turn.catch(() => {})
    )
    return turn
  }

  private syncMachine(machine: string): Promise<boolean> {
    return this.inTurn(machine, () => this.syncAndForgetLeftovers(machine)).catch(() => false)
  }

  private remotesOn(machine: string, a: GitAccount, listed: string): Promise<RepoRemotes> {
    return rewriteRulesFor(a, remoteUrlsOf(listed), (dest, port) =>
      this.sshHostname(dest, port, (args) => this.onMachine.clueSsh(machine, args), machine)
    )
  }

  // PLATFORM§53 ADR-0035 ADR-0036
  private async syncMachineNow(
    machine: string,
    accounts = this.accountsIn(machine)
  ): Promise<boolean> {
    const picks = this.picksIn(machine).map((p) => ({ ...p, repo: barePath(p.repo) }))
    const listed = await this.onMachine.remoteUrlsOfEach(
      machine,
      picks.map((p) => p.repo)
    )
    if (!listed) return false
    const texts = new Map(
      await Promise.all(
        picks.map(async (p, i): Promise<[string, string]> => {
          const a = accounts.find((x) => x.id === p.account)
          const key = a && p.sshKey && (await this.onMachine.sshKeyPath(machine, a))
          if (key) return [p.repo, sshKeyConfigText(key)]
          const found = a && (await this.remotesOn(machine, a, listed[i]))
          return [p.repo, found ? rewriteConfigText(found.rules) : '']
        })
      )
    )
    return this.onMachine.sync(machine, accounts, picks, texts)
  }

  checkOne(id: string): Promise<void> {
    return this.checks.checkOne(id)
  }

  async whyItCannotUse(
    wsPath: string,
    id: string
  ): Promise<'not-signed-in' | 'no-repository' | undefined> {
    if (!this.account(id, this.machineOf(wsPath))) return 'not-signed-in'
    return (await this.keys.resolve(wsPath)) ? undefined : 'no-repository'
  }

  async pick(wsPath: string, id: string | null): Promise<void> {
    const repo = await this.keys.resolve(wsPath)
    if (!repo) return
    const machine = this.machineOf(repo)
    setGitPick(barePath(repo), id, machine)
    this.keys.set(wsPath, repo)
    this.orgChecks.delete(repo)
    this.httpsRefused.delete(repo)
    const account = this.account(id ?? undefined, machine)
    const checkOrg = (): void => {
      if (account && isGhPlatform(account.platform))
        void this.checkOrgAccess(wsPath, repo, account, machine)
    }
    if (machine) {
      await this.changedOn(machine)
      return checkOrg()
    }
    this.remotes.set(repo, { rules: [] })
    this.scanned.delete(repo)
    this.changed()
    checkOrg()
    if (await this.scanRemotes(repo, await this.d.baseEnv())) this.reload()
  }

  private async pushAccess(
    accounts: GitAccount[],
    repoPath: string,
    machine?: string
  ): Promise<PushAccess[] | null> {
    if (machine) return this.onMachine.pushAccess(machine, accounts, repoPath)
    return Promise.all(
      accounts.map(async (a): Promise<PushAccess> => {
        const token = await this.token(a)
        return token ? pushAccessOn(apiTargetOf(a), token, repoPath) : { kind: 'none' }
      })
    )
  }

  private async checkOrgAccess(
    wsPath: string,
    repo: string,
    account: GitAccount,
    machine?: string
  ): Promise<void> {
    const check: OrgCheck = { id: account.id, wsPath }
    this.orgChecks.set(repo, check)
    const where = await this.d.repoOf(wsPath)
    if (!where) return
    const found = await this.pushAccess([account], `${where.owner}/${where.name}`, machine)
    const access = found?.[0]
    if (access?.kind !== 'org-blocked' || this.orgChecks.get(repo) !== check) return
    check.blocked = access
    this.d.picksChanged()
  }

  private askOrgsAgain(account: GitAccount, machine?: string): void {
    for (const [repo, { id, wsPath }] of [...this.orgChecks])
      if (id === account.id && this.machineOf(repo) === machine)
        void this.checkOrgAccess(wsPath, repo, account, machine)
    this.d.picksChanged()
  }

  private async suggestNow(wsPath: string, network: boolean): Promise<GitAccountSuggestion> {
    const env = await this.d.baseEnv()
    return suggestFor(
      wsPath,
      { network },
      {
        git: (cwd, args, opts) => runForClue('git', args, { cwd, ...opts }),
        ssh: (args) => runForClue('ssh', args, { env }),
        readFile: async (p) => readText(p),
        home: os.homedir(),
        env,
        githubUrl: GITHUB_URL,
        accounts: () => this.accountsIn(),
        serverOf: credentialUrlOf,
        pushAccess: (accounts, repoPath) => this.pushAccess(accounts, repoPath)
      }
    )
  }

  // ADR-0036
  private async suggestOnMachine(
    machine: string,
    dir: string,
    network: boolean
  ): Promise<GitAccountSuggestion> {
    const facts = await this.onMachine.factsFor(machine)
    if (!facts) return { kind: 'off' }
    const clues = await this.onMachine.cluesIn(machine, dir)
    return suggestFor(
      dir,
      { network, sshGreeting: facts.timeout },
      {
        ...clues,
        home: facts.home,
        githubUrl: GITHUB_URL,
        accounts: () => this.accountsIn(machine),
        serverOf: credentialUrlOf,
        pushAccess: (accounts, repoPath) => this.pushAccess(accounts, repoPath, machine)
      }
    )
  }

  async suggest(wsPath: string, network: boolean): Promise<GitAccountSuggestion> {
    const repo = await this.keys.resolve(wsPath)
    if (!repo) return { kind: 'off' }
    const machine = this.machineOf(repo)
    const dismissed = suggestionDismissed(barePath(repo), machine)
    const cached = this.found.get(wsPath)
    const ask = network && !dismissed
    const dir = parseRemoteKey(wsPath)
    const s =
      !network && cached
        ? cached
        : machine && dir
          ? await this.suggestOnMachine(machine, dir.path, ask)
          : await this.suggestNow(wsPath, ask)
    if (s !== cached && (!network || s.kind !== 'none')) this.found.set(wsPath, s)
    return dismissed && s.kind !== 'off' ? { kind: 'none', host: s.host } : s
  }

  async dismiss(wsPath: string): Promise<void> {
    const repo = await this.keys.resolve(wsPath)
    if (repo) dismissSuggestion(barePath(repo), this.machineOf(repo))
  }

  async autoPickNewWorkspace(wsPath: string): Promise<void> {
    const machine = this.machineOf(wsPath)
    if (this.accountsIn(machine).length === 0) return
    const repo = await this.keys.resolve(wsPath)
    if (!repo || this.pickFor(repo)) return
    const s = await this.suggest(wsPath, true)
    if (!PICKED_WITHOUT_ASKING.includes(s.kind) || !('login' in s)) return
    const account = this.account(gitAccountId(s.host, s.login), machine)
    if (account) await this.pick(wsPath, account.id)
  }
}
