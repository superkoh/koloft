import fs from 'fs'
import path from 'path'
import { formatRemoteKey } from '@shared/remoteKey'
import type { GitAccount, GitAccountRemoveResult, GitRepoPick } from '@shared/types'
import type { AccountHealth } from './gitAccountChecks'
import {
  accountConfigText,
  apiTargetOf,
  fileNameOf,
  gitAccountFiles,
  sshKeyComment
} from './gitConfigFile'
import type { PushAccess } from './githubApi'
import { healthSaidBy, pushAccessSaidBy, pushAccessUrl, whoAmIUrl } from './gitPlatformApi'
import type { GhResult } from '@core/gh'
import { problemOf, SSH_LINK_BROKE_EXIT, sshLinkBroke, type RunResult } from './remote/ssh'
import {
  ASK_PLATFORMS,
  ASK_THE_LOGIN_SHELL,
  CLUE_ALL,
  CLUE_ENV_STEP,
  CLUE_FILE_STEP,
  CLUE_GIT,
  CLUE_READ_WITHOUT_TOKENS,
  CLUE_SSH,
  FORGET_SECRETS,
  HELPER_ANSWERS,
  INCLUDE_IF_FIRST_GIT,
  INSTALL_GCM,
  MACHINE_GH,
  MACHINE_PREFLIGHT,
  MACHINE_SSH_KEY,
  RECEIVE_FILES,
  REMOTE_URLS_LINE_TAG,
  REMOTE_URLS_OF_EACH,
  REPO_KEYS,
  REPO_KEYS_LINE_TAG,
  SSH_GREETING,
  SYNC_FILES,
  clueKey,
  fileLines,
  gcmDownload,
  machineGhMissing,
  machineHelperScript,
  machinePaths,
  parseAnswers,
  parseClueAll,
  parseClueEnv,
  parseLoginShell,
  parsePreflight,
  type LoginShellSays,
  type MachineAnswer,
  type MachineFacts
} from './remote/gitAccounts'
import type { GitRunResult } from './gitSteps'
import type { SuggestDeps } from './gitAccountSuggest'

const GCM_INSTALL_TIMEOUT_MS = 5 * 60_000
const MACHINE_STEP_TIMEOUT_MS = 30_000
const LOGIN_PATH_KEPT_MS = 30 * 60_000
const FAILED_LOGIN_SHELL_ASK_KEPT_MS = 60_000
const PUBLIC_KEY_LINE = /^ssh-ed25519 \S+.*$/m

export type MachineRun = (
  machine: string,
  script: string,
  args?: string[],
  opts?: { input?: string; timeoutMs?: number }
) => Promise<RunResult>

export type MachineReady =
  { ok: true } | { ok: false; error: 'machine'; message: string } | { ok: false; error: 'no-gcm' }

export async function throughTempStore<T>(
  root: string,
  job: (dir: string) => Promise<T>
): Promise<T> {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 })
  const dir = fs.mkdtempSync(path.join(root, 'store-'))
  try {
    return await job(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function filesUnder(dir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>()
  for (const rel of fs.readdirSync(dir, { recursive: true }) as string[]) {
    const full = path.join(dir, rel)
    if (fs.statSync(full).isFile()) out.set(rel, fs.readFileSync(full))
  }
  return out
}

function healthOf(a: GitAccount, { hadToken, reply }: MachineAnswer): AccountHealth {
  if (!hadToken && !a.gcmNamespace) return 'unknown'
  if (!reply) return 'offline'
  const said = healthSaidBy(a.platform, reply)
  return said === 'ok' && !hadToken ? 'unknown' : said
}

export function keyOnMachine(a: GitAccount): string {
  return a.gcmNamespace ? `gcm-store/${a.gcmNamespace}` : `secrets/${fileNameOf(a.id)}`
}

function sshKeyOnMachine(a: GitAccount): string {
  return `ssh/${fileNameOf(a.id)}`
}

export interface SshKeyMade {
  publicKey?: string
  problem?: string
}

interface AskOfTheLoginShell {
  shellFiles?: string
  nth: number
  begunAt: number
}

interface RunningAsk extends AskOfTheLoginShell {
  says: Promise<LoginShellSays | undefined>
}

interface KeptSwitches {
  shellFiles?: string
  switches: Record<string, string>
  fromAsk: number
}

interface AskWithNoAnswer {
  shellFiles?: string
  askAgainAt: number
}

export class GitMachineAccounts {
  private facts = new Map<string, MachineFacts>()
  private loginPaths = new Map<string, { until: number; path: Promise<string> }>()
  private runningAsks = new Map<string, RunningAsk>()
  private keptSwitches = new Map<string, KeptSwitches>()
  private asksWithNoAnswer = new Map<string, AskWithNoAnswer>()
  private asksBegun = 0

  constructor(private run: MachineRun) {}

  async factsFor(machine: string): Promise<MachineFacts | undefined> {
    if (!this.facts.has(machine)) await this.ready(machine, false)
    return this.facts.get(machine)
  }

  async ready(machine: string, needGcm: boolean): Promise<MachineReady> {
    const r = await this.run(machine, MACHINE_PREFLIGHT, [], { timeoutMs: MACHINE_STEP_TIMEOUT_MS })
    const facts = r.code === 0 ? parsePreflight(r.stdout) : null
    if (!facts)
      return {
        ok: false,
        error: 'machine',
        message: `Koloft could not reach ${machine} (${problemOf(r)}).`
      }
    this.facts.set(machine, facts)
    const need = `${INCLUDE_IF_FIRST_GIT[0]}.${INCLUDE_IF_FIRST_GIT[1]}`
    if (!facts.git)
      return {
        ok: false,
        error: 'machine',
        message: `${machine} has no git. Install git there, then add the account again.`
      }
    if (facts.gitTooOld)
      return {
        ok: false,
        error: 'machine',
        message: `git on ${machine} is ${facts.git}; git accounts need git ${need} or newer there. Update git on ${machine}, then add the account again.`
      }
    if (!needGcm || facts.gcm) return { ok: true }
    const download = facts.gcmAsset && gcmDownload(facts.gcmAsset)
    if (!download) return { ok: false, error: 'no-gcm' }
    if (!facts.fetch)
      return {
        ok: false,
        error: 'machine',
        message: `${machine} has neither curl nor wget, so Koloft cannot fetch the sign-in tool there. Install one of them on ${machine}, then add the account again.`
      }
    const installed = await this.run(machine, INSTALL_GCM, [download.url, download.sha256], {
      timeoutMs: GCM_INSTALL_TIMEOUT_MS
    })
    if (installed.code !== 0) return { ok: false, error: 'no-gcm' }
    this.facts.set(machine, { ...facts, gcm: true })
    return { ok: true }
  }

  async writeToken(machine: string, a: GitAccount, token: string): Promise<boolean> {
    const lines = fileLines(new Map([[fileNameOf(a.id), token]]))
    const r = await this.run(machine, RECEIVE_FILES, ['secrets'], {
      input: lines,
      timeoutMs: MACHINE_STEP_TIMEOUT_MS
    })
    return r.code === 0
  }

  // PLATFORM§55 ADR-0036
  async moveGcmStore(machine: string, dir: string): Promise<boolean> {
    const files = filesUnder(dir)
    fs.rmSync(dir, { recursive: true, force: true })
    if (!files.size) return false
    const r = await this.run(machine, RECEIVE_FILES, ['gcm-store'], {
      input: fileLines(files),
      timeoutMs: MACHINE_STEP_TIMEOUT_MS
    })
    return r.code === 0
  }

  async helperAnswers(machine: string, a: GitAccount): Promise<boolean> {
    const r = await this.run(machine, HELPER_ANSWERS, [`accounts/${fileNameOf(a.id)}.sh`, a.id], {
      timeoutMs: MACHINE_STEP_TIMEOUT_MS
    })
    return r.code === 0
  }

  // ADR-0036
  private async askPlatforms(
    machine: string,
    asks: { account: GitAccount; url: string }[]
  ): Promise<MachineAnswer[] | 'offline' | 'unknown'> {
    const args = asks.flatMap(({ account: a, url }) => [
      `accounts/${fileNameOf(a.id)}.sh`,
      a.id,
      a.platform === 'azure' ? 'basic' : 'bearer',
      url
    ])
    const r = await this.run(machine, ASK_PLATFORMS, args, { timeoutMs: MACHINE_STEP_TIMEOUT_MS })
    if (sshLinkBroke(r)) return 'offline'
    const answers = r.code === 0 ? parseAnswers(r.stdout) : []
    return answers.length === asks.length ? answers : 'unknown'
  }

  async health(
    machine: string,
    accounts: GitAccount[],
    inStep = true
  ): Promise<Map<string, AccountHealth>> {
    const asks = accounts.flatMap((account) => {
      const url = whoAmIUrl(apiTargetOf(account))
      return url ? [{ account, url }] : []
    })
    if (!asks.length) return new Map()
    const answers = inStep ? await this.askPlatforms(machine, asks) : 'offline'
    return new Map(
      asks.map(({ account }, i) => [
        account.id,
        typeof answers === 'string' ? answers : healthOf(account, answers[i])
      ])
    )
  }

  async pushAccess(
    machine: string,
    accounts: GitAccount[],
    repoPath: string
  ): Promise<PushAccess[] | null> {
    const asks = accounts.flatMap((account) => {
      const url = pushAccessUrl(apiTargetOf(account), repoPath)
      return url ? [{ account, url }] : []
    })
    const answers = asks.length ? await this.askPlatforms(machine, asks) : []
    if (typeof answers === 'string') return null
    const said = new Map(asks.map(({ account }, i) => [account.id, answers[i]]))
    const accesses = accounts.map((a): PushAccess => {
      const answer = said.get(a.id)
      if (!answer?.hadToken) return { kind: 'none' }
      return answer.reply
        ? pushAccessSaidBy(a.platform, answer.reply, repoPath)
        : { kind: 'offline' }
    })
    return accesses.some((x) => x.kind === 'offline') ? null : accesses
  }

  async forgetAccount(machine: string, a: GitAccount): Promise<GitAccountRemoveResult> {
    const ssh = sshKeyOnMachine(a)
    return this.forget(machine, [keyOnMachine(a), ssh, `${ssh}.pub`])
  }

  // ADR-0036
  async sshKey(machine: string, a: GitAccount, make: boolean): Promise<SshKeyMade> {
    const r = await this.run(
      machine,
      MACHINE_SSH_KEY,
      [sshKeyOnMachine(a), make ? sshKeyComment(a) : ''],
      { timeoutMs: MACHINE_STEP_TIMEOUT_MS }
    )
    if (r.code !== 0) return { problem: problemOf(r) }
    return { publicKey: PUBLIC_KEY_LINE.exec(r.stdout)?.[0] }
  }

  async sshKeyPath(machine: string, a: GitAccount): Promise<string | undefined> {
    const facts = await this.factsFor(machine)
    return facts && `${machinePaths(facts.home, fileNameOf).dir}/${sshKeyOnMachine(a)}`
  }

  async sshGreeting(machine: string, args: string[]): Promise<GitRunResult | null> {
    const r = await this.run(machine, SSH_GREETING, args, { timeoutMs: MACHINE_STEP_TIMEOUT_MS })
    const theMachineRanIt = r.code === 0
    return theMachineRanIt ? r : null
  }

  async forget(machine: string, keys: string[]): Promise<GitAccountRemoveResult> {
    const r = await this.run(machine, FORGET_SECRETS, keys)
    return r.code === 0 ? { ok: true } : { ok: false, problem: problemOf(r) }
  }

  async sync(
    machine: string,
    accounts: GitAccount[],
    picks: GitRepoPick[],
    pickTexts: Map<string, string>
  ): Promise<boolean> {
    const facts = await this.factsFor(machine)
    if (!facts) return false
    const p = machinePaths(facts.home, fileNameOf)
    const files = gitAccountFiles(
      p.dir,
      picks,
      accounts,
      (a) => accountConfigText(a, p.helper(a), true),
      pickTexts
    )
    const rel = (f: string): string => f.slice(p.dir.length + 1)
    const out = new Map<string, string>()
    for (const [file, text] of files.accounts) out.set(rel(file), text)
    for (const a of accounts) out.set(rel(p.helper(a)), machineHelperScript(a, p))
    for (const [file, text] of files.picks) out.set(rel(file), text ?? '')
    out.set(rel(files.master[0]), files.master[1])
    const r = await this.run(machine, SYNC_FILES, [], {
      input: fileLines(out),
      timeoutMs: MACHINE_STEP_TIMEOUT_MS
    })
    return r.code === 0
  }

  async repoKeys(machine: string, paths: string[]): Promise<(string | null)[]> {
    if (!paths.length) return []
    const r = await this.run(machine, REPO_KEYS, paths)
    const lines = r.stdout
      .split('\n')
      .filter((l) => l.startsWith(REPO_KEYS_LINE_TAG))
      .map((l) => l.slice(REPO_KEYS_LINE_TAG.length).replace(/\r$/, ''))
    if (r.code !== 0 || lines.length !== paths.length) return paths.map(() => null)
    return lines.map((real) => (real.startsWith('/') ? formatRemoteKey(machine, real) : null))
  }

  async remoteUrlsOfEach(machine: string, repos: string[]): Promise<string[] | null> {
    if (!repos.length) return []
    const r = await this.run(machine, REMOTE_URLS_OF_EACH, repos)
    const lines = r.stdout
      .split('\n')
      .filter((l) => l.startsWith(REMOTE_URLS_LINE_TAG))
      .map((l) => Buffer.from(l.slice(REMOTE_URLS_LINE_TAG.length).trim(), 'base64').toString())
    return r.code === 0 && lines.length === repos.length ? lines : null
  }

  private knownLoginPath(machine: string): Promise<string> | undefined {
    const known = this.loginPaths.get(machine)
    return known && Date.now() < known.until ? known.path : undefined
  }

  // PLATFORM§33
  private askLoginShell(machine: string, shellFiles?: string): Promise<LoginShellSays | undefined> {
    const running = this.runningAsks.get(machine)
    if (running && (shellFiles === undefined || running.shellFiles === shellFiles))
      return running.says
    const ask = { shellFiles, nth: ++this.asksBegun, begunAt: Date.now() }
    const says = this.run(machine, ASK_THE_LOGIN_SHELL, [], {
      timeoutMs: MACHINE_STEP_TIMEOUT_MS
    }).then(
      (r) => this.keepWhatItSaid(machine, ask, r),
      () => this.keepWhatItSaid(machine, ask)
    )
    this.runningAsks.set(machine, { ...ask, says })
    return says
  }

  private keepWhatItSaid(
    machine: string,
    { shellFiles, nth, begunAt }: AskOfTheLoginShell,
    r?: RunResult
  ): LoginShellSays | undefined {
    const says = r?.code === 0 ? parseLoginShell(r.stdout) : undefined
    const switches = says?.updateSwitches
    const kept = this.keptSwitches.get(machine) ?? { switches: {}, fromAsk: 0 }
    const theseFiles = shellFiles ?? kept.shellFiles
    if (switches && nth > kept.fromAsk)
      this.keptSwitches.set(machine, { shellFiles: theseFiles, switches, fromAsk: nth })
    const aNewerOneBegan = this.runningAsks.get(machine)?.nth !== nth
    if (aNewerOneBegan) return says
    this.runningAsks.delete(machine)
    if (switches) return says
    this.asksWithNoAnswer.set(machine, {
      shellFiles,
      askAgainAt: begunAt + FAILED_LOGIN_SHELL_ASK_KEPT_MS
    })
    const theShellHadItsTime = r && r.code !== SSH_LINK_BROKE_EXIT
    if (theShellHadItsTime) this.keptSwitches.set(machine, { ...kept, shellFiles: theseFiles })
    return says
  }

  loginPath(machine: string): Promise<string> {
    const known = this.knownLoginPath(machine)
    if (known) return known
    const asked = Date.now()
    const path = this.askLoginShell(machine).then((says) => {
      if (!says) kept.until = asked + FAILED_LOGIN_SHELL_ASK_KEPT_MS
      return says?.path ?? ''
    })
    const kept = { until: asked + LOGIN_PATH_KEPT_MS, path }
    this.loginPaths.set(machine, kept)
    return path
  }

  // ADR-0066
  updateSwitches(machine: string, shellFiles?: string): () => Promise<Record<string, string>> {
    const kept = (): KeptSwitches | undefined => this.keptSwitches.get(machine)
    const noAnswer = this.asksWithNoAnswer.get(machine)
    const gaveNoneJustNow =
      noAnswer?.shellFiles === shellFiles && Date.now() < (noAnswer?.askAgainAt ?? 0)
    const answered = gaveNoneJustNow ? undefined : this.askLoginShell(machine, shellFiles)
    return async () => {
      const knownForTheseFiles =
        kept() && (shellFiles === undefined || kept()?.shellFiles === shellFiles)
      if (!knownForTheseFiles) await answered
      return kept()?.switches ?? {}
    }
  }

  async gh(machine: string, repoDir: string, args: string[], cwd: string): Promise<GhResult> {
    const ghWith = (loginPath: string): Promise<RunResult> =>
      this.run(machine, MACHINE_GH, [repoDir, cwd, loginPath, ...args], {
        timeoutMs: MACHINE_STEP_TIMEOUT_MS
      })
    const done = (r: RunResult): GhResult => ({ ...r, missing: machineGhMissing(r.code) })
    const known = this.knownLoginPath(machine)
    const r = await ghWith(known ? await known : '')
    if (known || !machineGhMissing(r.code)) return done(r)
    const loginPath = await this.loginPath(machine)
    return done(loginPath ? await ghWith(loginPath) : r)
  }

  async clueGit(
    machine: string,
    cwd: string,
    args: string[],
    input?: string
  ): Promise<GitRunResult> {
    return this.run(machine, CLUE_GIT, [cwd, ...args], { input })
  }

  async clueSsh(machine: string, args: string[]): Promise<GitRunResult> {
    return this.run(machine, CLUE_SSH, args, { timeoutMs: MACHINE_STEP_TIMEOUT_MS })
  }

  async clueFile(machine: string, file: string): Promise<string | null> {
    const r = await this.run(machine, CLUE_READ_WITHOUT_TOKENS, [file])
    return r.code === 0 ? r.stdout : null
  }

  async cluesIn(machine: string, dir: string): Promise<MachineClues> {
    const r = await this.run(machine, CLUE_ALL, [dir], { timeoutMs: MACHINE_STEP_TIMEOUT_MS })
    const answers = parseClueAll(r.stdout)
    const answered = (words: string[], input?: string): GitRunResult | undefined =>
      answers.get(clueKey(words, input))
    const env = answered([CLUE_ENV_STEP])
    return {
      env: env ? parseClueEnv(env.stdout) : {},
      git: async (cwd, args, { input }) =>
        (cwd === dir ? answered(['git', ...args], input) : undefined) ??
        this.clueGit(machine, cwd, args, input),
      ssh: async (args) => answered(['ssh', ...args]) ?? this.clueSsh(machine, args),
      readFile: async (file) => {
        const read = answered([CLUE_FILE_STEP, file])
        if (!read) return this.clueFile(machine, file)
        return read.code === 0 ? read.stdout : null
      }
    }
  }
}

export type MachineClues = Pick<SuggestDeps, 'env' | 'git' | 'ssh' | 'readFile'>
