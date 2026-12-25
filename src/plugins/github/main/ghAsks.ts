import { slug } from '@core/gh'
import { parseGithubRemote } from '@shared/githubUrl'
import { readGhArgs, type GhArgs } from './ghArgs'

export type FolderRepo = 'set-default' | 'first-remote'

type Where = { target: string } | { repoOfTheFolder: FolderRepo }

export type GhAsk = { action: string } & Where

const YOUR_ACCOUNT = 'your GitHub account'
const NAMED_IN_A_VARIABLE = 'named in a variable of the query'
const IDS_SHOWN = 5
const DELETES = new Set(['delete', 'remove'])
const ADDS_OR_DELETES = new Set(['add', 'delete'])

const organization = (org: string): string => `the ${org} organization`

function named(verb: string, kind: string, name: string | undefined): string {
  if (name) return `${verb} the ${kind} ${name}`
  return `${verb} ${kind.startsWith('SSH') ? 'an' : 'a'} ${kind}`
}

// PLATFORM§32
function repoFlagOrFolder(args: GhArgs, repoOfTheFolder: FolderRepo = 'set-default'): Where {
  const repo = args.value('repo')
  return repo ? { target: repo } : { repoOfTheFolder }
}

// PLATFORM§32
const repoWordOrFolder = (repo: string | undefined): Where =>
  repo ? { target: repo } : { repoOfTheFolder: 'set-default' }

function visibilityAsk(visibility: string | undefined, where: Where): GhAsk {
  return {
    action: visibility ? `Make the repository ${visibility}` : 'Change who can see the repository',
    ...where
  }
}

const inEnvironment = (action: string, env: string | undefined): string =>
  env ? `${action} in the environment ${env}` : action

function secretOrVariableAsk(args: GhArgs, forTheUser: boolean): GhAsk | undefined {
  const [kind, sub, word] = args.words
  const sets = sub === 'set'
  if (!sets && !DELETES.has(sub)) return undefined
  const name = word?.split('=')[0]
  const file = args.value('env-file')
  const action =
    sets && !name && file && file !== '-'
      ? `Set the ${kind}s in ${file}`
      : named(sets ? 'Set' : 'Delete', kind, name)
  const org = args.value('org')
  return {
    action: inEnvironment(action, args.value('env')),
    ...(org
      ? { target: organization(org) }
      : forTheUser
        ? { target: YOUR_ACCOUNT }
        : repoFlagOrFolder(args, 'first-remote'))
  }
}

function keyAsk(
  kind: string,
  sub: string,
  word: string | undefined,
  args: GhArgs,
  where: Where
): GhAsk | undefined {
  if (!ADDS_OR_DELETES.has(sub)) return undefined
  return {
    action:
      sub === 'add' ? named('Add', kind, args.value('title') ?? word) : named('Delete', kind, word),
    ...where
  }
}

function issueAsk(word: string | undefined, args: GhArgs): GhAsk {
  const [, repo, number] = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/issues\/(\d+)/.exec(word ?? '') ?? []
  const shown = number ?? word?.replace(/^#/, '')
  return {
    action: shown ? `Delete issue #${shown}` : 'Delete an issue',
    ...(repo ? { target: repo } : repoFlagOrFolder(args))
  }
}

function commandAsk(args: GhArgs, forTheUser: boolean): GhAsk | undefined {
  const [group, sub = '', word, nextWord] = args.words
  switch (group) {
    case 'repo':
      if (sub === 'delete') return { action: 'Delete the repository', ...repoWordOrFolder(word) }
      if (sub === 'edit' && args.values('visibility').length)
        return visibilityAsk(args.value('visibility'), repoWordOrFolder(word))
      if (sub === 'deploy-key')
        return keyAsk('deploy key', word ?? '', nextWord, args, repoFlagOrFolder(args))
      return undefined
    case 'secret':
    case 'variable':
      return secretOrVariableAsk(args, forTheUser)
    case 'ssh-key':
      return keyAsk('SSH key', sub, word, args, { target: YOUR_ACCOUNT })
    case 'gpg-key':
      return keyAsk('GPG key', sub, word, args, { target: YOUR_ACCOUNT })
    case 'issue':
      return sub === 'delete' ? issueAsk(word, args) : undefined
    case 'release':
      if (sub === 'delete')
        return { action: named('Delete', 'release', word), ...repoFlagOrFolder(args) }
      if (sub === 'delete-asset')
        return {
          action: `${named('Delete', 'file', nextWord)} from the release ${word ?? ''}`.trimEnd(),
          ...repoFlagOrFolder(args)
        }
      return undefined
    case 'project': {
      if (sub !== 'delete') return undefined
      const owner = args.value('owner')
      return {
        action: named('Delete', 'project board', word),
        target: owner && owner !== '@me' ? owner : YOUR_ACCOUNT
      }
    }
    default:
      return undefined
  }
}

const OWNER_AND_NAME_FILLED_IN_BY_GH = /^(\{owner\}|:owner)\/(\{repo\}|:repo)$/

// PLATFORM§32
function apiRepo(address: string, args: GhArgs): Where {
  const [, id] = /^repositories\/(.+)$/.exec(address) ?? []
  if (id) return { target: `the repository with GitHub id ${id}` }
  const ownerSlashName = address.slice('repos/'.length)
  return OWNER_AND_NAME_FILLED_IN_BY_GH.test(ownerSlashName)
    ? repoFlagOrFolder(args)
    : { target: ownerSlashName }
}

const REPO = /^(repos\/[^/]+\/[^/]+|repositories\/[^/]+)$/
const SECRET_OR_VARIABLE =
  /^(?:(repos\/[^/]+\/[^/]+|repositories\/[^/]+)|orgs\/([^/]+)|user)\/(?:actions|agents|codespaces|dependabot|environments\/([^/]+))\/(secret|variable)s(?:\/([^/]+)(\/.+)?)?$/
const ACCOUNT_KEY = /^user\/(keys|gpg_keys|ssh_signing_keys)(?:\/([^/]+))?$/
const DEPLOY_KEY = /^(repos\/[^/]+\/[^/]+|repositories\/[^/]+)\/keys(?:\/([^/]+))?$/
const RELEASE = /^(repos\/[^/]+\/[^/]+|repositories\/[^/]+)\/releases\/(assets\/)?([^/]+)$/

// PLATFORM§32
function endpointPath(endpoint: string): string {
  return endpoint
    .replace(/^https?:\/\/[^/]+\/(api\/v3\/)?/, '')
    .replace(/\?.*$/, '')
    .replace(/^\/|\/$/g, '')
}

function graphqlAsk(fields: Map<string, string>): GhAsk | undefined {
  const query = fields.get('query') ?? ''
  const deletes = [...query.matchAll(/\bdelete(Issue|ProjectV2)\s*\(([^)]*)/g)]
  const issues = deletes.filter(([, kind]) => kind === 'Issue').length
  const boards = deletes.length - issues
  if (deletes.length === 0) return undefined
  const what = [
    issues === 1 ? 'an issue' : issues && `${issues} issues`,
    boards === 1 ? 'a project board' : boards && `${boards} project boards`
  ].filter(Boolean)
  const ids = deletes
    .flatMap(([, , input]) => /\b(?:issueId|projectId)\s*:\s*"([^"]+)"/.exec(input)?.[1] ?? [])
    .slice(0, IDS_SHOWN)
  const more = deletes.length - ids.length
  return {
    action: `Delete ${what.join(' and ')}`,
    target: ids.length
      ? `GitHub id ${ids.join(', ')}${more > 0 ? ` and ${more} more` : ''}`
      : NAMED_IN_A_VARIABLE
  }
}

function apiAsk(args: GhArgs): GhAsk | undefined {
  const fields = new Map(
    [...args.values('raw-field'), ...args.values('field')].map((field): [string, string] => {
      const at = field.indexOf('=')
      return at < 0 ? [field, ''] : [field.slice(0, at), field.slice(at + 1)]
    })
  )
  const path = endpointPath(args.words[1] ?? '')
  if (path === 'graphql') return graphqlAsk(fields)

  const sendsABody = fields.size > 0 || args.value('input') !== undefined
  const method = (args.value('method') ?? (sendsABody ? 'POST' : 'GET')).toUpperCase()
  if (method === 'GET' || method === 'HEAD') return undefined
  const deletes = method === 'DELETE'

  const repo = REPO.exec(path)
  if (repo && deletes) return { action: 'Delete the repository', ...apiRepo(repo[1], args) }
  if (repo && fields.has('visibility'))
    return visibilityAsk(fields.get('visibility'), apiRepo(repo[1], args))
  if (repo && fields.has('private'))
    return visibilityAsk(
      fields.get('private') === 'false' ? 'public' : 'private',
      apiRepo(repo[1], args)
    )

  const setting = SECRET_OR_VARIABLE.exec(path)
  if (setting) {
    const [, repoAddress, org, env, kind, name, whoMayUseIt] = setting
    const verb = whoMayUseIt ? 'Change who can use' : deletes ? 'Delete' : 'Set'
    return {
      action: inEnvironment(named(verb, kind, name ?? fields.get('name')), env),
      ...(repoAddress
        ? apiRepo(repoAddress, args)
        : { target: org ? organization(org) : YOUR_ACCOUNT })
    }
  }

  const verb = deletes ? 'Delete' : 'Add'
  const accountKey = ACCOUNT_KEY.exec(path)
  if (accountKey)
    return {
      action: named(verb, accountKey[1] === 'gpg_keys' ? 'GPG key' : 'SSH key', accountKey[2]),
      target: YOUR_ACCOUNT
    }
  const deployKey = DEPLOY_KEY.exec(path)
  if (deployKey)
    return { action: named(verb, 'deploy key', deployKey[2]), ...apiRepo(deployKey[1], args) }

  const release = RELEASE.exec(path)
  if (release && deletes)
    return {
      action: `Delete the ${release[2] ? 'release file' : 'release'} with GitHub id ${release[3]}`,
      ...apiRepo(release[1], args)
    }
  return undefined
}

export function ghAskOf(args: readonly string[]): GhAsk | undefined {
  const read = readGhArgs(args)
  if (args.includes('--help') || (args.includes('-h') && read.words[1] !== 'edit')) return undefined
  if (read.words[0] === 'api') return apiAsk(read)
  return commandAsk(
    read,
    args.some((arg) => arg === '--user' || /^-u/.test(arg))
  )
}

const TAKES_A_VALUE = new Set(['secret', 'variable'])

export function setsAValueKoloftCannotCarry(args: readonly string[]): boolean {
  const read = readGhArgs(args)
  const file = read.value('env-file')
  return (
    TAKES_A_VALUE.has(read.words[0]) &&
    read.words[1] === 'set' &&
    (file === undefined || file === '-')
  )
}

const OWNER_AND_NAME_ON_ANY_HOST = /^(?:[a-z+]+:\/\/[^/]+\/|[^/]+:)([^/]+\/[^/]+?)(?:\.git)?\/?$/

export function ownerSlashNameOnAnyHost(url: string): string | undefined {
  return OWNER_AND_NAME_ON_ANY_HOST.exec(url)?.[1]
}

const GITHUB_SERVER = 'github.com'

function serverOf(url: string): string {
  const [, server = ''] = /^(?:[a-z+]+:\/\/)?(?:[^@/]*@)?([^/:]+)/.exec(url) ?? []
  return server.toLowerCase()
}

function mayBeOn(server: string, url: string): boolean {
  const its = serverOf(url)
  const isAnSshAlias = !its.includes('.')
  return its === server || isAnSshAlias
}

const REMOTE_NAMES_GH_TRIES_FIRST = ['upstream', 'github', 'origin']

export const REMOTES_GH_READS = ['config', '--get-regexp', '^remote\\..*\\.(url|gh-resolved)$']

// PLATFORM§32
export function repoGhActsOn(
  configOut: string,
  by: FolderRepo,
  server = GITHUB_SERVER
): string | undefined {
  const remotes = new Map<string, { url?: string; resolved?: string }>()
  for (const line of configOut.split('\n')) {
    const [, name, key, value] = /^remote\.(.+)\.(url|gh-resolved) (.+)$/.exec(line) ?? []
    if (!name) continue
    const remote = remotes.get(name) ?? {}
    if (key === 'url') remote.url ??= value.trim()
    else remote.resolved = value.trim()
    remotes.set(name, remote)
  }
  const place = (name: string): number => {
    const at = REMOTE_NAMES_GH_TRIES_FIRST.indexOf(name.toLowerCase())
    return at < 0 ? REMOTE_NAMES_GH_TRIES_FIRST.length : at
  }
  const inOrder = [...remotes]
    .filter(([, remote]) => remote.url)
    .sort(([a], [b]) => place(a) - place(b) || (a < b ? -1 : 1))
    .map(([, remote]) => remote)
    .filter((remote) => server === GITHUB_SERVER || mayBeOn(server, remote.url!))
  const resolved = by === 'set-default' ? inOrder.find((r) => r.resolved) : undefined
  if (resolved && resolved.resolved !== 'base') return resolved.resolved
  const url = (resolved ?? inOrder[0])?.url
  if (!url) return undefined
  const repo = parseGithubRemote(url)
  if (repo) return slug(repo)
  const isOnServer = (u: string): boolean =>
    server === GITHUB_SERVER ? !!parseGithubRemote(u) : serverOf(u) === server
  const unclear = !isOnServer(url) && inOrder.some((remote) => isOnServer(remote.url!))
  return unclear ? undefined : ownerSlashNameOnAnyHost(url)
}
