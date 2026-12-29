import { afterAll, afterEach, beforeEach, expect, vi } from 'vitest'
import { spawn } from 'child_process'
import fs from 'fs'
import path from 'path'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.realpathSync(nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-git-expired-')))
  return { app: { getPath: () => base, getName: () => 'koloft', isPackaged: false } }
})

import { forge, github, gitlabBitbucketAndAzure, type CodeServer } from './gitAccountServers'
import { app } from 'electron'
import { gitTokenWrite } from '../../../src/main/accounts'
import { BackgroundFile } from '../../../src/main/backgroundFile'
import { ExpiredGitAccountCards } from '../../../src/main/expiredGitAccountCards'
import { GitAccountChecks } from '../../../src/main/gitAccountChecks'
import { GitAccountService, type GitAccountServiceDeps } from '../../../src/main/gitAccountService'
import { fileNameOf } from '../../../src/main/gitConfigFile'
import type { MachineRun } from '../../../src/main/gitMachineAccounts'
import { REMOTE_GIT_DIR, remoteShCommand } from '../../../src/main/remote/install'
import { rereadSettingsOnNextLoad } from '../../../src/main/settings'
import { Inbox } from '../../../src/plugins/inbox/main/inbox'
import type { SavedInbox } from '../../../src/plugins/inbox/main/inboxFile'
import { gitAccountId, gitHostOf } from '../../../src/shared/gitAccountOps'
import type { InboxCard } from '../../../src/shared/inbox'
import type {
  GitAccount,
  GitAccountView,
  GitLoginProgress,
  GitPlatform
} from '../../../src/shared/types'

export const MACHINE = 'devbox'
export const OLD_SECRET = 'the-secret-that-stopped-working'
const FIXTURES = path.join(__dirname, '..', '..', 'e2e', 'fixtures')
const FAKE_GCM = path.join(FIXTURES, 'fake-gcm.js')
const FAKE_GH_LOGIN = path.join(FIXTURES, 'fake-gh-login.js')
const GCM_CREDENTIAL = 'fake-gcm-credential.json'
export const SIGN_IN_FINISHES_WITHIN_MS = 10_000

export const userData = app.getPath('userData')
export const world = path.join(userData, 'world')
const keychainFile = path.join(world, 'keychain.json')
export const machineHome = path.join(world, 'machine-home')
const machineGitDir = path.join(machineHome, REMOTE_GIT_DIR)
const signInStores = path.join(userData, 'git-accounts', 'machine-sign-in')
const TEST_ENV = {
  KOLOFT_TEST_BACKGROUND: '1',
  KOLOFT_KEYCHAIN_FILE: keychainFile,
  KOLOFT_TEST_GCM: FAKE_GCM,
  KOLOFT_FAKE_GCM_HOME: world,
  KOLOFT_TEST_GH_LOGIN: FAKE_GH_LOGIN,
  KOLOFT_FAKE_GH_LOGIN_HOME: world
}

export const runOnMachine: MachineRun = (_machine, script, args = [], opts = {}) =>
  new Promise((done) => {
    const child = spawn('sh', ['-c', remoteShCommand(script, args)], {
      env: { PATH: '/usr/bin:/bin', HOME: machineHome, GIT_CONFIG_NOSYSTEM: '1' },
      cwd: machineHome
    })
    const said = { stdout: '', stderr: '' }
    child.stdout.on('data', (d) => (said.stdout += d))
    child.stderr.on('data', (d) => (said.stderr += d))
    child.on('close', (code) => done({ code, ...said }))
    child.stdin.on('error', () => {})
    child.stdin.end(opts.input ?? '')
  })

export function account(
  platform: GitPlatform,
  url: string,
  over: Partial<GitAccount> = {}
): GitAccount {
  const login = over.login ?? 'dave'
  const host = gitHostOf(url)
  return {
    id: gitAccountId(host, login),
    platform,
    url,
    host,
    login,
    default: true,
    status: 'ok',
    addedAt: 1,
    ...over
  }
}

export interface RunningKoloft {
  service: GitAccountService
  inbox: Inbox
  requestDir: string
  highNotices: string[]
  progress: GitLoginProgress[]
  listsShown: GitAccountView[][]
  lastWordsOfClosedCards(): string[]
  sidebarNowHasWorkspacesOn(machines: string[]): void
}

let launches = 0
let machinesInSidebar = [MACHINE]
export const sidebarStartsWithWorkspacesOn = (machines: string[]): void =>
  void (machinesInSidebar = machines)

export function launchKoloft(
  savedInbox: SavedInbox | null = null,
  over: Partial<GitAccountServiceDeps> = {}
): RunningKoloft {
  const highNotices: string[] = []
  const progress: GitLoginProgress[] = []
  const listsShown: GitAccountView[][] = []
  const lastWords = new Map<string, string>()
  const requestDir = path.join(world, `requests-${++launches}`)
  const inbox = new Inbox(
    {
      now: () => Date.now(),
      startSession: async () => ({ ok: false, why: 'unused' }),
      notifyHighCard: (notice) => highNotices.push(notice.title),
      changed: () => {
        for (const c of inbox.all()) if (c.state === 'closed') lastWords.set(c.id, c.status)
      }
    },
    savedInbox
  )
  const cards = new ExpiredGitAccountCards(inbox)
  const service = new GitAccountService({
    userData,
    requestDir,
    gitHelper: '/usr/bin/true',
    ghBin: undefined,
    gcmBin: undefined,
    gcmNamespacePrefix: 'koloft-test',
    baseEnv: async () => process.env,
    repoOf: async () => null,
    openInBrowser: () => {},
    progress: (p) => progress.push(p),
    accountsChanged: (views) => {
      listsShown.push(views)
      cards.follow(views, machinesInSidebar)
    },
    picksChanged: () => {},
    runOnMachine,
    ...over
  })
  service.start()
  return {
    service,
    inbox,
    requestDir,
    highNotices,
    progress,
    listsShown,
    lastWordsOfClosedCards: () => [...lastWords.values()],
    sidebarNowHasWorkspacesOn: (machines) => {
      machinesInSidebar = machines
      cards.follow(service.views(), machinesInSidebar)
    }
  }
}

export async function restartKoloft(
  before: RunningKoloft,
  over: Partial<GitAccountServiceDeps> = {}
): Promise<RunningKoloft> {
  before.service.stop()
  await BackgroundFile.whenAllWritten()
  rereadSettingsOnNextLoad()
  return launchKoloft(JSON.parse(JSON.stringify(before.inbox.savedState())) as SavedInbox, over)
}

export const openCards = (k: RunningKoloft): InboxCard[] =>
  k.inbox.all().filter((c) => c.state !== 'closed')
export const openCardIds = (k: RunningKoloft): string[] => openCards(k).map((c) => c.id)

export const passTime = (ms: number): unknown => vi.setSystemTime(Date.now() + ms)

export function eachCaseHasAFreshMacAndMachine(): void {
  const savedEnv = Object.fromEntries(Object.keys(TEST_ENV).map((k) => [k, process.env[k]]))

  beforeEach(async () => {
    Object.assign(process.env, TEST_ENV)
    machinesInSidebar = [MACHINE]
    await BackgroundFile.whenAllWritten()
    fs.rmSync(path.join(userData, 'settings.json'), { force: true })
    rereadSettingsOnNextLoad()
    fs.rmSync(world, { recursive: true, force: true })
    fs.mkdirSync(machineHome, { recursive: true })
    vi.spyOn(GitAccountChecks.prototype, 'start').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    for (const [k, v] of Object.entries(savedEnv))
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
  })

  afterAll(async () => {
    await BackgroundFile.whenAllWritten()
    fs.rmSync(userData, { recursive: true, force: true })
    await Promise.all([github, forge, gitlabBitbucketAndAzure].map((s) => s.close()))
  })
}

export type EndOfSignIn = { saved: true } | { message: string }

export interface WayToSignIn {
  way: string
  platform: GitPlatform
  url: string
  gcm?: boolean
  inPlaceOf?: WayToSignIn
  server?: CodeServer
  signIn(
    k: RunningKoloft,
    who: { login: string; again?: string; machine?: string; secret?: string; commitName?: string }
  ): Promise<EndOfSignIn>
}

async function finishedInBrowser(
  k: RunningKoloft,
  start: () => ReturnType<GitAccountService['loginStart']>
): Promise<EndOfSignIn> {
  const before = k.progress.length
  const started = await start()
  if (!started.ok) return { message: 'message' in started ? started.message : started.error }
  return endOfSignIn(k, before)
}

export async function endOfSignIn(k: RunningKoloft, before: number): Promise<EndOfSignIn> {
  const end = await vi.waitFor(() => {
    const p = k.progress.slice(before).find((x) => x.phase === 'saved' || x.phase === 'failed')
    expect(p).toBeDefined()
    return p!
  }, SIGN_IN_FINISHES_WITHIN_MS)
  return end.phase === 'failed' ? { message: end.message } : { saved: true }
}

export async function pasted(
  k: RunningKoloft,
  add: Parameters<GitAccountService['addToken']>[0]
): Promise<EndOfSignIn> {
  const r = await k.service.addToken(add)
  if (r.ok) return { saved: true }
  return { message: 'message' in r ? r.message : r.error }
}

export const secretOf = (login: string): string => `new-secret-of-${login}`

const pastedToken = (platform: GitPlatform, url: string, server: CodeServer): WayToSignIn => ({
  way: 'a pasted token',
  platform,
  url,
  server,
  signIn: (k, { login, again, machine, secret = secretOf(login), commitName }) => {
    server.addUser(secret, { login, name: commitName })
    return pasted(k, {
      platform,
      url,
      token: secret,
      ...(machine && { machine }),
      ...(again && { again })
    })
  }
})

export function approveInTheBrowser(secret: string): void {
  fs.writeFileSync(
    path.join(world, 'approve-gcm-login'),
    JSON.stringify({ username: 'OAUTH_USER', password: secret })
  )
}

const gcmBrowser = (platform: GitPlatform, url: string, server: CodeServer): WayToSignIn => ({
  way: "Git Credential Manager's browser flow",
  platform,
  url,
  server,
  gcm: true,
  signIn: (k, { login, again, machine, secret = secretOf(login), commitName }) => {
    server.addUser(secret, { login, name: commitName })
    approveInTheBrowser(secret)
    return finishedInBrowser(k, () => k.service.loginStart(platform, url, machine, again))
  }
})

export const SIGN_IN_TO: Record<GitPlatform, WayToSignIn> = {
  github: {
    way: "GitHub's browser code flow",
    platform: 'github',
    url: 'https://github.com',
    server: github,
    signIn: (k, { login, again, machine, secret = secretOf(login), commitName }) => {
      github.addUser(secret, { login, name: commitName })
      process.env.KOLOFT_FAKE_GH_LOGIN_TOKEN = secret
      fs.writeFileSync(path.join(world, 'approve-gh-login'), '')
      return finishedInBrowser(k, () => k.service.loginStart('github', '', machine, again))
    }
  },
  gitea: gcmBrowser('gitea', forge.url, forge),
  ghes: pastedToken('ghes', github.url, github),
  other: {
    way: '"other server" username and token',
    platform: 'other',
    url: 'https://git.example.com',
    signIn: (k, { login, again, machine, secret = secretOf(login) }) =>
      pasted(k, {
        platform: 'other',
        url: 'https://git.example.com',
        token: secret,
        username: login,
        ...(machine && { machine }),
        ...(again && { again })
      })
  },
  gitlab: pastedToken('gitlab', gitlabBitbucketAndAzure.url, gitlabBitbucketAndAzure),
  bitbucket: gcmBrowser('bitbucket', 'https://bitbucket.org', gitlabBitbucketAndAzure),
  azure: pastedToken('azure', `${gitlabBitbucketAndAzure.url}/acme`, gitlabBitbucketAndAzure)
}

export const A_BROWSER_SIGN_IN_AND_A_TOKEN = [SIGN_IN_TO.gitea, SIGN_IN_TO.gitlab]

export const A_TOKEN_IN_PLACE_OF_A_BROWSER_SIGN_IN: WayToSignIn = {
  ...pastedToken('gitea', forge.url, forge),
  way: 'a pasted token in place of a browser sign-in',
  inPlaceOf: SIGN_IN_TO.gitea
}

export const EACH_WAY_ONCE = [
  SIGN_IN_TO.github,
  SIGN_IN_TO.gitea,
  SIGN_IN_TO.ghes,
  SIGN_IN_TO.other
]

export const machineGcm = path.join(machineHome, '.koloft', 'gcm', 'git-credential-manager')

export function installGcmOnTheMachine(): void {
  fs.mkdirSync(path.dirname(machineGcm), { recursive: true })
  fs.writeFileSync(machineGcm, `#!/bin/sh\nexec '${process.execPath}' '${FAKE_GCM}' "$@"\n`, {
    mode: 0o755
  })
}

export async function keepOldSecret(a: GitAccount, machine: string | undefined): Promise<void> {
  if (!a.gcmNamespace && !machine) {
    await gitTokenWrite(a.host, a.login, OLD_SECRET)
    return
  }
  const file = a.gcmNamespace
    ? path.join(machine ? machineGitDir : world, 'gcm-store', a.gcmNamespace, GCM_CREDENTIAL)
    : path.join(machineGitDir, 'secrets', fileNameOf(a.id))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(
    file,
    a.gcmNamespace ? JSON.stringify({ username: 'OAUTH_USER', password: OLD_SECRET }) : OLD_SECRET
  )
}

export function filesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  return (fs.readdirSync(dir, { recursive: true }) as string[])
    .map((name) => path.join(dir, name))
    .filter((file) => fs.statSync(file).isFile())
}

export function secretsKept(): Record<string, string> {
  return Object.fromEntries(
    [
      ...(fs.existsSync(keychainFile) ? [keychainFile] : []),
      ...[
        path.join(world, 'gcm-store'),
        path.join(machineGitDir, 'gcm-store'),
        path.join(machineGitDir, 'secrets'),
        signInStores
      ].flatMap(filesUnder)
    ].map((file) => [file, fs.readFileSync(file, 'utf8')])
  )
}
