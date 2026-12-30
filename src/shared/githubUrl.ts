import { isGhPlatform } from './gitAccountOps'
import type { GitAccount } from './types'

export interface GithubRepo {
  owner: string
  repo: string
}

function isGithubHost(host: string): boolean {
  const h = host.toLowerCase()
  return h === 'github.com' || h === 'www.github.com'
}

function ownerRepoOf(pathname: string): GithubRepo | null {
  const parts = pathname
    .replace(/\.git$/i, '')
    .split('/')
    .filter((s) => s !== '')
  if (parts.length !== 2) return null
  return { owner: parts[0], repo: parts[1] }
}

export function parseGithubRemote(url: string): GithubRepo | null {
  const raw = url.trim()
  if (!raw) return null
  if (!raw.includes('://')) {
    const m = /^(?:[^@/]+@)?([^/:]+):(.+)$/.exec(raw)
    if (!m || !isGithubHost(m[1])) return null
    return ownerRepoOf(m[2])
  }
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return null
  }
  if (!isGithubHost(u.hostname)) return null
  return ownerRepoOf(decodeURIComponent(u.pathname))
}

export const ORIGIN = 'origin'
const WHAT_THE_ORIGINAL_OF_A_FORK_IS_CALLED = 'upstream'

export type AccountOnAServer = Pick<GitAccount, 'platform' | 'host' | 'login'>

export interface RemoteOfAClone {
  name: string
  url: string
  repo: string | null
}

export function whichMayBeItsOwn(
  remotes: RemoteOfAClone[],
  pushDefault: string | undefined,
  accounts: AccountOnAServer[]
): RemoteOfAClone[] {
  const origin = remotes.find(({ name }) => name === ORIGIN)
  if (origin) return [origin]
  const isUnder = (places: string[], { repo }: RemoteOfAClone): boolean =>
    places.some((place) => repo?.toLowerCase().startsWith(`${place.toLowerCase()}/`))
  const onGithub = accounts.filter(({ platform }) => isGhPlatform(platform))
  const mine = onGithub.map(({ host, login }) => `${serverNamed(host)}/${login}`)
  const githubServers = ['github.com', ...onGithub.map(({ host }) => serverNamed(host))]
  const allAreRead = remotes.every(({ repo }) => repo)
  const clues: ((remote: RemoteOfAClone) => boolean)[] = [
    (remote) => isUnder(mine, remote),
    ({ name }) => name === pushDefault,
    ({ name }) => name !== WHAT_THE_ORIGINAL_OF_A_FORK_IS_CALLED,
    (remote) => allAreRead && isUnder(githubServers, remote)
  ]
  let left = remotes
  for (const fits of clues) {
    const fitting = left.filter(fits)
    if (fitting.length) left = fitting
  }
  const [first, ...others] = left
  const isTheSame = ({ repo }: RemoteOfAClone): boolean =>
    !!repo && repo.toLowerCase() === first.repo?.toLowerCase()
  return others.every(isTheSame) ? left.slice(0, 1) : left
}

export const REMOTES_OF_A_CLONE = [
  'config',
  '--get-regexp',
  '^remote\\.(.*\\.(url|gh-resolved)|pushdefault)$'
]

export function pickRemoteUrl(configOut: string, accounts: AccountOnAServer[]): string | null {
  const urls = new Map<string, string>()
  let pushDefault: string | undefined
  for (const line of configOut.split('\n')) {
    const sp = line.indexOf(' ')
    if (sp < 0) continue
    const key = line.slice(0, sp)
    const value = line.slice(sp + 1).trim()
    if (key === 'remote.pushdefault') pushDefault = value
    const m = /^remote\.(.+)\.url$/.exec(key)
    if (m && value && !urls.has(m[1])) urls.set(m[1], value)
  }
  const remotes = [...urls].map(([name, url]) => {
    const onGithub = parseGithubRemote(url)
    return { name, url, repo: onGithub && `github.com/${onGithub.owner}/${onGithub.repo}` }
  })
  const [its, ...others] = whichMayBeItsOwn(remotes, pushDefault, accounts)
  return its && !others.length ? its.url : null
}

export function prNumbersByBranch(lsRemoteOut: string): Map<string, number> {
  const heads: [string, string][] = []
  const pulls = new Map<string, number>()
  for (const line of lsRemoteOut.split('\n')) {
    const tab = line.indexOf('\t')
    if (tab < 0) continue
    const sha = line.slice(0, tab).trim()
    const ref = line.slice(tab + 1).trim()
    if (ref.startsWith('refs/heads/')) {
      heads.push([ref.slice('refs/heads/'.length), sha])
      continue
    }
    const m = /^refs\/pull\/(\d+)\/head$/.exec(ref)
    if (!m) continue
    const n = parseInt(m[1], 10)
    const cur = pulls.get(sha)
    if (cur === undefined || n > cur) pulls.set(sha, n)
  }
  const out = new Map<string, number>()
  for (const [branch, sha] of heads) {
    const n = pulls.get(sha)
    if (n !== undefined) out.set(branch, n)
  }
  return out
}

export function repoUrlOf(r: GithubRepo): string {
  return `https://github.com/${r.owner}/${r.repo}`
}

const GITHUB_UNDER_ANOTHER_NAME = new Set(['www.github.com', 'ssh.github.com'])

export function serverNamed(host: string): string {
  const server = host.toLowerCase()
  return GITHUB_UNDER_ANOTHER_NAME.has(server) ? 'github.com' : server
}

export function thingIdOf(issueOrPullUrl: string): string | undefined {
  const [, host, repo, number] =
    /^https?:\/\/([^/]+)\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)/.exec(issueOrPullUrl) ?? []
  return host && `${serverNamed(host)}/${repo}#${number}`
}

export function pullsUrlOf(r: GithubRepo): string {
  return `${repoUrlOf(r)}/pulls`
}

export function compareUrlOf(repoUrl: string, branch: string): string {
  return `${repoUrl}/compare/${branch.split('/').map(encodeURIComponent).join('/')}?expand=1`
}

// PLATFORM§32
export function loginUrlFor(target: string): string {
  let back = ''
  try {
    const u = new URL(target)
    back = u.pathname + u.search
  } catch {
    return 'https://github.com/login'
  }
  return `https://github.com/login?return_to=${encodeURIComponent(back)}`
}
