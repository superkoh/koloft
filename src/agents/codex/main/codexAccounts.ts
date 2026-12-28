import fs from 'fs'
import path from 'path'
import { AUTO_PROBE_MS, FAILED_READ_RETRY_MS, launchLine } from '@shared/accountUsage'
import type {
  AccountView,
  WindowLimits,
  LimitWindow,
  ModelOnAccounts,
  SignInCommand
} from '@shared/types'
import { NO_SUCH_ACTION, type AgentAccounts } from '@core/agent/agentsMain'
import { USE_A_SAVED_RESET, type CodexResetOutcome } from '../shared/savedResets'
import { CODEX_NOT_INSTALLED } from '../shared/codexMinimum'
import { HomeAccountPicker, accountsWithItsModel } from '../../kit/main/homeAccountPicker'
import { setUpAccountFolder, shareFolderOrLeaveItAsItWas } from '../../kit/main/accountFolder'
import { agent } from '../agent'
import {
  addHomeKey,
  answerOfTerminalPick,
  terminalPickOf,
  type HomeAccountsDeps
} from '../../kit/main/homeAccounts'
import { readJson } from '../../../main/jsonDrops'
import { joinProjectTables } from './codexTrust'
import type { CodexSessions } from './codexSessions'
import type { ListedModel } from '@shared/sessionPicks'

const CODEX_HOMES = 'codex-homes'

function codexHomesRoot(userData: string): string {
  return path.join(userData, CODEX_HOMES)
}

export function codexHomeOf(userData: string, name: string): string {
  return path.join(codexHomesRoot(userData), name)
}

export const CODEX_ENV_THAT_SIGNS_IN_AS_ANOTHER_ACCOUNT: readonly string[] = [
  'CODEX_API_KEY',
  'OPENAI_API_KEY'
]

// CODEX§15
const codexLoginFile = (userData: string, name: string): string =>
  path.join(codexHomeOf(userData, name), 'auth.json')

export const codexKeyOnDisk = (userData: string, name: string): boolean =>
  readJson(codexLoginFile(userData, name)).auth_mode === 'apikey'

export function codexHomes(userData: string): string[] {
  try {
    return fs
      .readdirSync(codexHomesRoot(userData), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => path.join(codexHomesRoot(userData), e.name))
  } catch {
    return []
  }
}

const FOLDERS_EVERY_HOME_SHARES = [
  'sessions',
  'archived_sessions',
  'skills',
  'rules',
  'generated_images'
]
// CODEX§17
const FOLDERS_SHARED_WHEN_THEY_CAN_BE = ['agents', 'themes']
const OWNER_FILES_EVERY_HOME_READS = ['AGENTS.md']
const SPLIT_CONFIG_KEPT_AS = 'config.toml.before-shared'

function newerThan(a: string, b: string): boolean {
  const there = fs.statSync(b, { throwIfNoEntry: false })
  return !there || fs.statSync(a).mtimeMs > there.mtimeMs
}

function moveFilesKeepingTheNewer(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true, mode: 0o700 })
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name)
    const target = path.join(to, entry.name)
    if (entry.isDirectory()) moveFilesKeepingTheNewer(source, target)
    else if (newerThan(source, target)) fs.renameSync(source, target)
  }
}

function shareFolder(own: string, shared: string): void {
  fs.mkdirSync(shared, { recursive: true, mode: 0o700 })
  const existing = fs.lstatSync(own, { throwIfNoEntry: false })
  if (existing?.isSymbolicLink()) return
  if (existing) {
    moveFilesKeepingTheNewer(own, shared)
    fs.rmSync(own, { recursive: true, force: true })
  }
  fs.symlinkSync(shared, own)
}

// CODEX§15
export function prepareCodexHome(home: string, sharedConfig: string): void {
  setUpAccountFolder(agent.name, home, () => linkCodexHome(home, sharedConfig))
}

function linkCodexHome(home: string, sharedConfig: string): void {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  const sharedHome = path.dirname(sharedConfig)
  for (const folder of FOLDERS_EVERY_HOME_SHARES)
    shareFolder(path.join(home, folder), path.join(sharedHome, folder))
  for (const folder of FOLDERS_SHARED_WHEN_THEY_CAN_BE)
    shareFolderOrLeaveItAsItWas(path.join(home, folder), path.join(sharedHome, folder))
  for (const file of OWNER_FILES_EVERY_HOME_READS) {
    const theirs = path.join(sharedHome, file)
    const own = path.join(home, file)
    if (fs.existsSync(theirs) && !fs.lstatSync(own, { throwIfNoEntry: false }))
      fs.symlinkSync(theirs, own)
  }
  const config = path.join(home, 'config.toml')
  const existing = fs.lstatSync(config, { throwIfNoEntry: false })
  if (existing?.isSymbolicLink()) return
  if (existing) {
    joinProjectTables(sharedConfig, fs.readFileSync(config, 'utf8'))
    fs.renameSync(config, path.join(home, SPLIT_CONFIG_KEPT_AS))
  }
  fs.mkdirSync(path.dirname(sharedConfig), { recursive: true, mode: 0o700 })
  fs.writeFileSync(sharedConfig, '', { flag: 'a', mode: 0o600 })
  fs.symlinkSync(sharedConfig, config)
}

function limitWindow(value: unknown): LimitWindow | undefined {
  if (!value || typeof value !== 'object') return undefined
  const w = value as Record<string, unknown>
  if (typeof w.usedPercent !== 'number' || typeof w.windowDurationMins !== 'number')
    return undefined
  return {
    minutes: w.windowDurationMins,
    used: w.usedPercent / 100,
    resetsAt: typeof w.resetsAt === 'number' ? w.resetsAt : 0
  }
}

// CODEX§15
export function limitsFrom(reply: unknown, at: number): WindowLimits | undefined {
  const r = reply as {
    rateLimits?: Record<string, unknown>
    rateLimitResetCredits?: unknown
  } | null
  const limits = r?.rateLimits
  if (!limits) return undefined
  const windows = [limitWindow(limits.primary), limitWindow(limits.secondary)].filter(
    (w): w is LimitWindow => !!w
  )
  const credits = creditsFrom(limits.credits)
  const resets = resetsFrom(r.rateLimitResetCredits)
  return {
    windows: windows.sort((a, b) => a.minutes - b.minutes),
    at,
    ...(limits.rateLimitReachedType != null && { reached: true }),
    ...(credits && { credits }),
    ...(resets && { resets })
  }
}

function creditsFrom(value: unknown): WindowLimits['credits'] {
  if (!value || typeof value !== 'object') return undefined
  const c = value as Record<string, unknown>
  const balance = typeof c.balance === 'string' ? Number(c.balance) : NaN
  if (c.unlimited === true) return { unlimited: true }
  return Number.isFinite(balance) ? { unlimited: false, balance } : undefined
}

function resetsFrom(value: unknown): WindowLimits['resets'] {
  if (!value || typeof value !== 'object') return undefined
  const s = value as { availableCount?: unknown; credits?: unknown }
  if (typeof s.availableCount !== 'number') return undefined
  const expiries = (Array.isArray(s.credits) ? s.credits : [])
    .filter((c) => c?.status === 'available' && typeof c.expiresAt === 'number')
    .map((c) => c.expiresAt as number)
  return {
    available: s.availableCount,
    ...(expiries.length > 0 && { firstExpiresAt: Math.min(...expiries) })
  }
}

export interface CodexHomeAccountsDeps extends HomeAccountsDeps {
  codexSharedConfig(): string
  codexSessions(): CodexSessions | null
}

export function codexHomeAccounts(deps: CodexHomeAccountsDeps) {
  const {
    app,
    accountViews,
    allLimitedNotice,
    codexSharedConfig,
    findAccount,
    foldHomeSignIn,
    listAccounts,
    pushHomeAccount,
    savedHomeUsageOf,
    usageViews,
    viewKey
  } = deps
  const codexPicker = new HomeAccountPicker('codex-home', savedHomeUsageOf, (name) =>
    prepareCodexHome(codexHomeOf(app.getPath('userData'), name), codexSharedConfig())
  )
  const codexReadTriedAt = new Map<string, number>()

  // CODEX§15
  function pickCodexHome(
    resumeSessionId?: string,
    onAccounts?: ModelOnAccounts
  ): { account: string; home: string; banner: string; notice?: string } | undefined {
    const codexSessions = deps.codexSessions()
    const sessionAccounts = deps.sessionAccounts()
    const views = accountViews()
    const picked = codexPicker.pick(
      views,
      sessionAccounts?.of('codex', resumeSessionId)?.name,
      codexSessions?.launchedSessions(),
      undefined,
      accountsWithItsModel(onAccounts)
    )
    if (!picked) return undefined
    const stale = (a: AccountView): boolean =>
      a.probeError
        ? Date.now() - (codexReadTriedAt.get(a.name) ?? 0) > FAILED_READ_RETRY_MS
        : !a.apiKey && (!a.limits || Date.now() - a.limits.at > AUTO_PROBE_MS)
    const due = views.filter((a) => a.kind === 'codex-home' && a.enabled && stale(a))
    if (due.length > 0) void probeCodexAccounts(new Set(due.map((a) => a.name)))
    return {
      account: picked.name,
      home: codexHomeOf(app.getPath('userData'), picked.name),
      banner: launchLine(picked, Date.now()),
      notice: allLimitedNotice(picked, 'codex', views)
    }
  }

  async function probeCodexAccount(name: string): Promise<void> {
    const codexSessions = deps.codexSessions()
    const acct = findAccount(name, 'codex-home')
    if (!acct || !codexSessions) return
    codexReadTriedAt.set(name, Date.now())
    const key = viewKey(name, 'codex-home')
    try {
      const r = await codexSessions.readAccount(codexHomeOf(app.getPath('userData'), name))
      foldHomeSignIn(name, 'codex-home', r.signedIn)
      usageViews.set(
        key,
        r.apiKey
          ? { apiKey: true }
          : {
              limits:
                (r.signedIn && limitsFrom(r.limits, Date.now())) || usageViews.get(key)?.limits
            }
      )
    } catch {
      codexReadTriedAt.set(name, Date.now())
      const availability = await codexSessions.availability().catch(() => undefined)
      const missing =
        availability?.available === false && availability.reason === CODEX_NOT_INSTALLED
      usageViews.set(key, {
        ...usageViews.get(key),
        probeError: missing ? 'program-missing' : 'network'
      })
    }
    pushHomeAccount(name, 'codex-home')
  }

  async function codexUseReset(name: string): Promise<CodexResetOutcome> {
    const codexSessions = deps.codexSessions()
    if (!findAccount(name, 'codex-home') || !codexSessions) return 'failed'
    const outcome = await codexSessions
      .useResetCredit(codexHomeOf(app.getPath('userData'), name))
      .catch((): CodexResetOutcome => 'failed')
    await probeCodexAccount(name)
    return outcome
  }

  let codexProbeRound: Promise<void> | null = null

  function probeCodexAccounts(only?: Set<string>): Promise<void> {
    codexProbeRound ??= Promise.all(
      listAccounts()
        .filter((a) => a.kind === 'codex-home' && a.enabled && (!only || only.has(a.name)))
        .map((a) =>
          probeCodexAccount(a.name).catch((err) =>
            console.error(`[koloft] could not probe the Codex account ${a.name}:`, err)
          )
        )
    ).then(() => {
      codexProbeRound = null
    })
    return codexProbeRound
  }

  async function probeHomeAccount(name: string): Promise<void> {
    const codexSessions = deps.codexSessions()
    await codexSessions?.rereadSignIn(codexHomeOf(app.getPath('userData'), name))
    await probeCodexAccount(name)
  }

  // CODEX§15
  async function storeHomeKey(name: string, key: string): Promise<void> {
    const codexSessions = deps.codexSessions()
    if (!codexSessions) throw new Error('Codex is not set up.')
    const home = codexHomeOf(app.getPath('userData'), name)
    prepareCodexHome(home, codexSharedConfig())
    await codexSessions.storeApiKey(home, key)
  }

  // CODEX§14
  async function listedModelsOf(account: string): Promise<ListedModel[] | undefined> {
    return deps.codexSessions()?.listedModels(codexHomeOf(app.getPath('userData'), account))
  }

  // CODEX§15
  async function homeLogin(name: string): Promise<SignInCommand> {
    const codexSessions = deps.codexSessions()
    const codex = await codexSessions?.availabilityForATab()
    const home = codexHomeOf(app.getPath('userData'), name)
    prepareCodexHome(home, codexSharedConfig())
    const whyItCannotRun =
      codex && !codex.available && codex.reason !== CODEX_NOT_INSTALLED && codex.reason
    return {
      ...(whyItCannotRun
        ? { binary: '/bin/echo', args: [whyItCannotRun] }
        : { binary: codex?.available ? codexSessions?.cliBinary : undefined }),
      env: { CODEX_HOME: home },
      envThatWouldSignItInAsAnotherAccount: CODEX_ENV_THAT_SIGNS_IN_AS_ANOTHER_ACCOUNT
    }
  }

  function deleteStoredKey(name: string): void {
    const userData = app.getPath('userData')
    if (!codexKeyOnDisk(userData, name)) return
    fs.rmSync(codexLoginFile(userData, name))
    void deps.codexSessions()?.rereadSignIn(codexHomeOf(userData, name))
  }

  async function homeLoginOfANewAccount(name: string): Promise<SignInCommand> {
    deleteStoredKey(name)
    return homeLogin(name)
  }

  return {
    pickCodexHome,
    listedModelsOf,
    probeCodexAccounts,
    accounts: {
      act: async (_kind, name, action) =>
        action === USE_A_SAVED_RESET ? codexUseReset(name) : NO_SUCH_ACTION,
      signIn: (_kind, name, again) =>
        deps.signInInATab('codex-home', name, again, {
          homeLogin: again ? homeLogin : homeLoginOfANewAccount,
          probeHomeAccount
        }),
      cancelSignIn: () => {},
      pickForThisStart: () => answerOfTerminalPick('codex', () => terminalPickOf(pickCodexHome())),
      takeWhyAStartFoundNoAccount: () => undefined,
      probeAll: probeCodexAccounts,
      addSecret: (_kind, name, secret) =>
        addHomeKey('codex-home', name, secret, { storeHomeKey, probeHomeAccount }, deps),
      forget: (_kind, name) => deleteStoredKey(name),
      folderSaysItRunsOnAKey: (_kind, name) => codexKeyOnDisk(app.getPath('userData'), name)
    } satisfies AgentAccounts
  }
}
