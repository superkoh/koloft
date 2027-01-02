import { execFile as execFileCb } from 'child_process'
import { promisify } from 'util'
import {
  ghJsonArray,
  slug,
  type Gh,
  type GhResult,
  type GithubFixture,
  type RepoPlace
} from '@core/gh'
import { parseGithubRemote, pickRemote, type GithubRepo } from '@shared/githubUrl'
import { remotesOfAClone, type AccountOnAServer } from './checkedOutBranch'
import type { RepoOfAFolder } from './projectDefaults'
import { THIS_MAC, type ScriptRunner } from './sessionWorktrees'
import { credentialGuardEnv, FETCH_TIMEOUT_MS, LOCAL_TIMEOUT_MS } from './gitFreshness'

const execFile = promisify(execFileCb)
const TTL_MS = 5 * 60_000
const MAX_BUFFER = 16 * 1024 * 1024
const MERGED_PULLS_IN_ONE_PAGE = 100

export function parseGithubFixture(raw: string | undefined): GithubFixture | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw)
    return v && typeof v === 'object' ? (v as GithubFixture) : null
  } catch {
    return null
  }
}

const USUAL_REMOTE = 'origin'

const NOWHERE: RepoPlace = { repo: null, remote: USUAL_REMOTE, mayBePushedTo: false }
const MAY_BE_ONE_OF_SEVERAL: RepoPlace = { ...NOWHERE, amongSeveral: { own: null, repos: null } }

const loginsOf = (accounts: AccountOnAServer[]): string =>
  JSON.stringify(accounts.map(({ host, login }) => [host, login]))

function onGithub(repository: string): GithubRepo | null {
  const [server, owner, repo, ...more] = repository.split('/')
  return server === 'github.com' && repo && !more.length ? { owner, repo } : null
}

export interface GithubReposOptions {
  machine?: ScriptRunner
  accounts?: () => AccountOnAServer[]
  fixture?: GithubFixture | null
  gitBin?: string
  git?: (root: string, args: string[], network: boolean) => Promise<string | null>
  gh?: (args: string[], root: string) => Promise<GhResult>
  now?: () => number
}

interface PlaceLook {
  at: number
  place: RepoPlace
  accounts?: string
  gotNoAnswer?: true
}

// PLATFORM§1
export class GithubRepos {
  private places = new Map<string, PlaceLook>()
  readonly fixture: GithubFixture | null
  private gitBin: string

  constructor(private opts: GithubReposOptions = {}) {
    this.fixture = opts.fixture ?? null
    this.gitBin = opts.gitBin ?? 'git'
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now()
  }

  async ownerSlashName(root: string, fresh = false): Promise<string | null> {
    const repo = this.fixture ? this.fixture[root] : await this.repoOf(root, fresh)
    return repo ? slug(repo) : null
  }

  async ownerSlashNameOrThrow(root: string): Promise<string | null> {
    const repo = this.fixture ? this.fixture[root] : (await this.placeOrThrow(root)).repo
    return repo ? slug(repo) : null
  }

  async ownerSlashNameWhoeverIsSignedInOrThrow(root: string): Promise<string | null> {
    if (this.fixture) return this.ownerSlashName(root)
    const { repo, amongSeveral } = await this.placeOrThrow(root)
    return repo && !amongSeveral ? slug(repo) : null
  }

  async repoOfAFolder(root: string, fresh: boolean): Promise<RepoOfAFolder> {
    if (this.fixture) return { repo: await this.ownerSlashName(root) }
    const { repo, mayBePushedTo, amongSeveral } = await this.placeOf(root, fresh)
    const slugOf = (repository: string): string[] => {
      const its = onGithub(repository)
      return its ? [slug(its)] : []
    }
    return {
      repo: repo && slug(repo),
      ...(amongSeveral && {
        oneOf: amongSeveral.repos && amongSeveral.repos.flatMap(slugOf),
        isSurelyTheOwners: mayBePushedTo
      })
    }
  }

  async repoOf(root: string, force: boolean): Promise<GithubRepo | null> {
    return (await this.placeOf(root, force)).repo
  }

  async pushRemote(root: string): Promise<string> {
    const { remote, mayBePushedTo } = await this.placeOf(root, true)
    return mayBePushedTo ? remote : USUAL_REMOTE
  }

  async placeOf(root: string, force: boolean): Promise<RepoPlace> {
    const kept = this.keptLook(root)
    if (kept && !force) return kept.place
    return this.lookOrThrow(root).catch(() => this.placeWithNoAnswer(root))
  }

  private async placeOrThrow(root: string): Promise<RepoPlace> {
    const kept = this.keptLook(root)
    return kept && !kept.gotNoAnswer ? kept.place : this.lookOrThrow(root)
  }

  private keptLook(root: string): PlaceLook | undefined {
    const look = this.places.get(root)
    const isStillTrue =
      look &&
      this.now() - look.at < TTL_MS &&
      (look.accounts === undefined || look.accounts === loginsOf(this.accounts()))
    return isStillTrue ? look : undefined
  }

  private accounts(): AccountOnAServer[] {
    return this.opts.accounts?.() ?? []
  }

  private placeWithNoAnswer(root: string): RepoPlace {
    const before = this.places.get(root)
    return before && !before.place.amongSeveral ? NOWHERE : MAY_BE_ONE_OF_SEVERAL
  }

  private async lookOrThrow(root: string): Promise<RepoPlace> {
    try {
      const out = await this.gitOrThrow(root, ['config', '--get-regexp', '^remote\\..*\\.url'])
      const remote = pickRemote(out ?? '')
      if (remote || !out) {
        const place = remote
          ? { repo: parseGithubRemote(remote.url), remote: remote.name, mayBePushedTo: true }
          : NOWHERE
        this.places.set(root, { at: this.now(), place })
        return place
      }
      const accounts = this.accounts()
      const place = await this.placeAmongSeveralOrThrow(root, accounts)
      this.places.set(root, { at: this.now(), place, accounts: loginsOf(accounts) })
      return place
    } catch (error) {
      if (!this.keptLook(root)) {
        const place = this.placeWithNoAnswer(root)
        this.places.set(root, { at: this.now(), place, gotNoAnswer: true })
      }
      throw error
    }
  }

  private async placeAmongSeveralOrThrow(
    root: string,
    accounts: AccountOnAServer[]
  ): Promise<RepoPlace> {
    const said = await remotesOfAClone(root, this.opts.machine ?? THIS_MAC, accounts)
    if (!said) throw new Error('git gave no answer')
    if (!said.own) return { ...NOWHERE, amongSeveral: { own: null, repos: said.repos } }
    const { name, repo, mayBePushedTo } = said.own
    return {
      repo: onGithub(repo),
      remote: name,
      mayBePushedTo,
      amongSeveral: { own: repo, repos: said.repos }
    }
  }

  async repoFor(root: string): Promise<GithubRepo | null> {
    if (!this.fixture) return this.repoOf(root, false)
    const f = this.fixture[root]
    return f ? { owner: f.owner, repo: f.repo } : null
  }

  ghFor(root: string): Gh | null {
    const gh = this.opts.gh
    return gh ? (args) => gh(args, root) : null
  }

  async ghOfRepo(root: string): Promise<{ repo: GithubRepo; gh: Gh } | null> {
    const repo = await this.repoFor(root)
    const gh = this.ghFor(root)
    return repo && gh ? { repo, gh } : null
  }

  async mergedHeads(root: string, branch: string): Promise<string[] | null> {
    const heads = await this.mergedHeadsByBranch(root, ['--head', branch])
    return heads && (heads.get(branch) ?? [])
  }

  // PLATFORM§32
  async mergedHeadsByBranch(
    root: string,
    by = ['--limit', String(MERGED_PULLS_IN_ONE_PAGE)]
  ): Promise<Map<string, string[]> | null> {
    const repo = await this.ownerSlashNameOrThrow(root).catch(() => undefined)
    if (repo === undefined) return null
    if (repo === null) return new Map()
    const gh = this.ghFor(root)
    if (!gh) return null
    const r = await gh([
      'pr',
      'list',
      '--repo',
      repo,
      '--state',
      'merged',
      ...by,
      '--json',
      'headRefName,headRefOid'
    ])
    const prs = r.code === 0 ? ghJsonArray(r.stdout) : null
    if (!prs) return null
    const heads = new Map<string, string[]>()
    for (const p of prs)
      if (typeof p?.headRefName === 'string' && typeof p?.headRefOid === 'string')
        heads.set(p.headRefName, [...(heads.get(p.headRefName) ?? []), p.headRefOid])
    return heads
  }

  git(root: string, args: string[], remote = false): Promise<string | null> {
    return this.gitOrThrow(root, args, remote).catch(() => null)
  }

  private async gitOrThrow(root: string, args: string[], remote = false): Promise<string | null> {
    if (this.opts.git) return this.opts.git(root, args, remote)
    try {
      const { stdout } = await execFile(this.gitBin, ['-C', root, ...args], {
        timeout: remote ? FETCH_TIMEOUT_MS : LOCAL_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER,
        env: remote
          ? credentialGuardEnv({ ...process.env, GIT_OPTIONAL_LOCKS: '0' })
          : { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
      })
      return stdout
    } catch (error) {
      const gitAnswered = typeof (error as { code?: unknown }).code === 'number'
      if (gitAnswered) return null
      throw new Error('git gave no answer')
    }
  }
}
