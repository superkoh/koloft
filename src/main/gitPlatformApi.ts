import type { GitAuthor, GitPlatform } from '@shared/types'
import { githubNoreply, isGhPlatform } from '@shared/gitAccountOps'
import type { AccountHealth } from './gitAccountChecks'
import {
  API_TIMEOUT_MS,
  GITHUB_API_URL,
  pushAccess,
  pushAccessSaid,
  repoRoute,
  unreachable,
  whoami,
  type PushAccess
} from './githubApi'

const GITLAB_DEVELOPER_ACCESS = 30
const AZURE_SIGN_IN_PAGE = 203
const GITEA_NOREPLY_WITH_ID_SINCE: [number, number] = [1, 26]
export const BITBUCKET_API_URL = process.env.KOLOFT_BITBUCKET_API_URL || 'https://api.bitbucket.org'

export interface GitTarget {
  platform: GitPlatform
  url: string
}

export type Identity =
  | { ok: true; login: string; author?: GitAuthor; scopes: string[] | null }
  | { ok: false; error: 'expired' | 'offline' | 'failed' }

const EXPIRED: Identity = { ok: false, error: 'expired' }
const FAILED: Identity = { ok: false, error: 'failed' }

class Http {
  constructor(
    readonly status: number,
    readonly body: unknown
  ) {}
}

async function getJson(url: string, headers: Record<string, string>): Promise<Http> {
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'Koloft', ...headers },
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
    redirect: 'manual'
  })
  let body: unknown = null
  try {
    body = await res.json()
  } catch {}
  return new Http(res.status, body)
}

function field(body: unknown, ...keys: string[]): unknown {
  let at: unknown = body
  for (const k of keys)
    at = at && typeof at === 'object' ? (at as Record<string, unknown>)[k] : undefined
  return at
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const bearer = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` })
const hostname = (url: string): string => new URL(url).hostname

async function azureGet(url: string, token: string): Promise<Http> {
  const r = await getJson(url, {
    Authorization: `Basic ${Buffer.from(`:${token}`).toString('base64')}`,
    'X-TFS-FedAuthRedirect': 'Suppress'
  })
  return r.status === AZURE_SIGN_IN_PAGE ? new Http(401, r.body) : r
}

export function githubApiBase(t: GitTarget): string {
  return t.platform === 'github' ? GITHUB_API_URL : `${t.url}/api/v3`
}

export function whoAmIUrl(t: GitTarget): string | null {
  switch (t.platform) {
    case 'github':
    case 'ghes':
      return `${githubApiBase(t)}/user`
    case 'gitlab':
      return `${t.url}/api/v4/user`
    case 'gitea':
      return `${t.url}/api/v1/user`
    case 'bitbucket':
      return `${BITBUCKET_API_URL}/2.0/user`
    case 'azure':
      return `${t.url}/_apis/connectionData`
    case 'other':
      return null
  }
}

function loginIn(platform: GitPlatform, body: unknown): string {
  if (platform === 'gitlab' || platform === 'bitbucket') return str(field(body, 'username'))
  if (platform !== 'azure') return str(field(body, 'login'))
  return (
    str(field(body, 'authenticatedUser', 'properties', 'Account', '$value')) ||
    str(field(body, 'authenticatedUser', 'providerDisplayName'))
  )
}

export function healthSaidBy(
  platform: GitPlatform,
  whoAmI: { status: number; body: unknown }
): AccountHealth {
  if (whoAmI.status === 401) return 'expired'
  if (platform === 'azure' && whoAmI.status === AZURE_SIGN_IN_PAGE) return 'expired'
  return whoAmI.status === 200 && loginIn(platform, whoAmI.body) ? 'ok' : 'unknown'
}

function versionAtLeast(version: string, [major, minor]: [number, number]): boolean {
  const m = /(\d+)\.(\d+)/.exec(version.split('gitea-').pop()!)
  if (!m) return false
  const [a, b] = [Number(m[1]), Number(m[2])]
  return a > major || (a === major && b >= minor)
}

// PLATFORM§32 PLATFORM§51
async function whoAt(t: GitTarget, token: string): Promise<Identity> {
  const who = whoAmIUrl(t) ?? ''
  switch (t.platform) {
    case 'github':
    case 'ghes': {
      const me = await whoami(token, githubApiBase(t))
      if (!me.ok) return me
      return {
        ok: true,
        login: me.login,
        scopes: me.scopes,
        ...(t.platform === 'github' && {
          author: { name: me.name, email: githubNoreply(me.id, me.login) }
        })
      }
    }
    case 'gitlab': {
      const r = await getJson(who, bearer(token))
      if (r.status === 401) return EXPIRED
      const login = loginIn(t.platform, r.body)
      const id = field(r.body, 'id')
      if (r.status !== 200 || !login || typeof id !== 'number') return FAILED
      const scopes = await getJson(`${t.url}/api/v4/personal_access_tokens/self`, bearer(token))
      const list = field(scopes.body, 'scopes')
      return {
        ok: true,
        login,
        scopes: scopes.status === 200 && Array.isArray(list) ? list.map(str) : null,
        author: {
          name: str(field(r.body, 'name')) || login,
          email:
            str(field(r.body, 'commit_email')) || `${id}-${login}@users.noreply.${hostname(t.url)}`
        }
      }
    }
    case 'gitea': {
      const r = await getJson(who, bearer(token))
      if (r.status === 401) return EXPIRED
      const login = loginIn(t.platform, r.body)
      const id = field(r.body, 'id')
      if (r.status !== 200 || !login || typeof id !== 'number') return FAILED
      const v = await getJson(`${t.url}/api/v1/version`, {})
      const withId = versionAtLeast(str(field(v.body, 'version')), GITEA_NOREPLY_WITH_ID_SINCE)
      return {
        ok: true,
        login,
        scopes: null,
        author: {
          name: str(field(r.body, 'full_name')) || login,
          email: `${withId ? `${id}+` : ''}${login}@noreply.${hostname(t.url)}`
        }
      }
    }
    case 'bitbucket': {
      const r = await getJson(who, bearer(token))
      if (r.status === 401) return EXPIRED
      const login = loginIn(t.platform, r.body)
      if (r.status !== 200 || !login) return FAILED
      const emails = await getJson(`${BITBUCKET_API_URL}/2.0/user/emails`, bearer(token))
      const list = field(emails.body, 'values')
      const primary = Array.isArray(list)
        ? list.find((e) => field(e, 'is_primary') === true)
        : undefined
      const email = str(field(primary, 'email'))
      return {
        ok: true,
        login,
        scopes: null,
        ...(email && { author: { name: str(field(r.body, 'display_name')) || login, email } })
      }
    }
    case 'azure': {
      const r = await azureGet(who, token)
      if (r.status === 401) return EXPIRED
      const login = loginIn(t.platform, r.body)
      if (r.status !== 200 || !login) return FAILED
      return { ok: true, login, scopes: null }
    }
    case 'other':
      return FAILED
  }
}

export async function identify(t: GitTarget, token: string): Promise<Identity> {
  try {
    return await whoAt(t, token)
  } catch (e) {
    return { ok: false, error: unreachable(e) ? 'offline' : 'failed' }
  }
}

const SCOPES_NEEDED: Partial<Record<GitPlatform, string[]>> = {
  github: ['repo', 'read:org'],
  ghes: ['repo', 'read:org'],
  gitlab: ['write_repository', 'read_api']
}

export function missingScopeOn(platform: GitPlatform, scopes: string[] | null): string | undefined {
  if (scopes === null && platform === 'gitlab') return undefined
  return SCOPES_NEEDED[platform]?.find((s) => !(scopes ?? []).includes(s))
}

export function pushAccessUrl(t: GitTarget, repoPath: string): string | null {
  const parts = repoPath.split('/')
  switch (t.platform) {
    case 'github':
    case 'ghes':
      return parts.length === 2 ? `${githubApiBase(t)}${repoRoute(parts[0], parts[1])}` : null
    case 'gitlab':
      return `${t.url}/api/v4/projects/${encodeURIComponent(repoPath)}`
    case 'gitea':
      return parts.length === 2
        ? `${t.url}/api/v1/repos/${parts.map(encodeURIComponent).join('/')}`
        : null
    case 'bitbucket': {
      const q = encodeURIComponent(`repository.full_name="${repoPath}"`)
      return parts.length === 2
        ? `${BITBUCKET_API_URL}/2.0/user/permissions/repositories?q=${q}`
        : null
    }
    case 'azure': {
      if (parts.indexOf('_git') !== 2 || parts.length !== 4) return null
      const [org, project, , repo] = parts.map(encodeURIComponent)
      return `${new URL(t.url).origin}/${org}/${project}/_apis/git/repositories/${repo}?api-version=7.1`
    }
    case 'other':
      return null
  }
}

function allowsPush(platform: GitPlatform, body: unknown): boolean {
  switch (platform) {
    case 'gitlab':
      return ['project_access', 'group_access'].some((k) => {
        const level = field(body, 'permissions', k, 'access_level')
        return typeof level === 'number' && level >= GITLAB_DEVELOPER_ACCESS
      })
    case 'bitbucket': {
      const values = field(body, 'values')
      const permission = Array.isArray(values) ? str(field(values[0], 'permission')) : ''
      return permission === 'write' || permission === 'admin'
    }
    case 'azure':
      return true
    default:
      return field(body, 'permissions', 'push') === true
  }
}

export function pushAccessSaidBy(
  platform: GitPlatform,
  { status, body }: { status: number; body: unknown },
  repoPath: string
): PushAccess {
  if (isGhPlatform(platform)) return pushAccessSaid(status, body, repoPath.split('/')[0])
  if (status === 401 || (platform === 'azure' && status === AZURE_SIGN_IN_PAGE))
    return { kind: 'expired' }
  if (status === 404 || status === 403) return { kind: 'none' }
  if (status !== 200) return { kind: 'offline' }
  return { kind: 'push', allowed: allowsPush(platform, body) }
}

async function pushAt(t: GitTarget, token: string, repoPath: string): Promise<PushAccess> {
  if (t.platform === 'other') return { kind: 'offline' }
  const url = pushAccessUrl(t, repoPath)
  if (!url) return { kind: 'none' }
  if (isGhPlatform(t.platform)) {
    const [owner, repo] = repoPath.split('/')
    return pushAccess(token, owner, repo, githubApiBase(t))
  }
  const reply = await (t.platform === 'azure' ? azureGet(url, token) : getJson(url, bearer(token)))
  return pushAccessSaidBy(t.platform, reply, repoPath)
}

// PLATFORM§51
export async function pushAccessOn(
  t: GitTarget,
  token: string,
  repoPath: string
): Promise<PushAccess> {
  try {
    return await pushAt(t, token, repoPath)
  } catch {
    return { kind: 'offline' }
  }
}
