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
import { parseGithubRemote, pickRemoteUrl, type GithubRepo } from '@shared/githubUrl'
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

const REMOTE_URLS_AND_A_KEY_EVERY_REPOSITORY_HAS =
  '^(remote\\..*\\.url|core\\.repositoryformatversion)$'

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

// PLATFORM§1
export class GithubRepos {
  private places = new Map<string, { at: number; place: RepoPlace; accounts?: string }>()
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
    const known = this.places.get(root)
    const accounts = this.opts.accounts?.() ?? []
    const accountsNow = JSON.stringify(accounts.map(({ host, login }) => [host, login]))
    const isStillTrue =
      known &&
      this.now() - known.at < TTL_MS &&
      (known.accounts === undefined || known.accounts === accountsNow)
    if (isStillTrue && !force) return known.place
    const out = await this.git(root, [
      'config',
      '--get-regexp',
      REMOTE_URLS_AND_A_KEY_EVERY_REPOSITORY_HAS
    ])
    if (out === null && known) return known.place.amongSeveral ? MAY_BE_ONE_OF_SEVERAL : NOWHERE
    const url = pickRemoteUrl(out ?? '')
    const hasRemotes = /^remote\./m.test(out ?? '')
    if (url || !hasRemotes) {
      const place = url
        ? { repo: parseGithubRemote(url), remote: USUAL_REMOTE, mayBePushedTo: true }
        : out === null
          ? MAY_BE_ONE_OF_SEVERAL
          : NOWHERE
      this.places.set(root, { at: this.now(), place })
      return place
    }
    const place = await this.placeAmongSeveral(root, accounts)
    if (place.amongSeveral?.repos)
      this.places.set(root, { at: this.now(), place, accounts: accountsNow })
    return place
  }

  private async placeAmongSeveral(root: string, accounts: AccountOnAServer[]): Promise<RepoPlace> {
    const said = await remotesOfAClone(root, this.opts.machine ?? THIS_MAC, accounts)
    if (!said) return MAY_BE_ONE_OF_SEVERAL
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
    const repo = await this.repoFor(root)
    if (!repo) return new Map()
    const gh = this.ghFor(root)
    if (!gh) return null
    const r = await gh([
      'pr',
      'list',
      '--repo',
      slug(repo),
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

  async git(root: string, args: string[], remote = false): Promise<string | null> {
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
    } catch {
      return null
    }
  }
}
