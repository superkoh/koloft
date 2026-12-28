import { readGhArgs } from './ghArgs'
import { flagValuesOf, repoFlagOf } from './ghVerb'

interface Address {
  host?: string
  slug?: string
}

export interface Named {
  slug?: string
  hosts: string[]
}

const REPOSITORY = /^(?:([a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?)\/)?([^/\s]+\/[^/\s]+)$/
const GIT_ADDRESS = /^(?:ssh:\/\/)?[^/@\s]+@([^/:\s]+)(?::\d+)?[:/]([^/\s]+\/[^/\s]+)$/
const ISSUE_OR_PULL_REQUEST_PAGE = /^\/([^/]+\/[^/]+)\/(?:pull|issues|discussions)\/\d+/
const REPOSITORY_PAGE = /^\/([^/]+\/[^/]+?)(?:\.git)?\/?$/
const REPO_COMMANDS_NAMING_NO_REPOSITORY_IN_WORDS = new Set(['autolink', 'deploy-key'])

const NAMES_NO_PAGE = new Set(['list', 'ls', 'status', 'create', 'new'])
const ENDS_IT = new Set(['close', 'reopen'])
const COMMENT_FLAGS = ['--comment', '-c']

function pagesIn(args: string[], sub: string, words: string[]): (Address | undefined)[] {
  if (NAMES_NO_PAGE.has(sub)) return []
  const comments = ENDS_IT.has(sub)
    ? COMMENT_FLAGS.flatMap((flag) => flagValuesOf(args, flag, flag))
    : []
  return words
    .filter((w) => !comments.includes(w))
    .map((w) => pageAddress(w, ISSUE_OR_PULL_REQUEST_PAGE))
}

function serverAnswering(host: string): string {
  return host.replace(/^.*\.(github\.com|[^.]+\.ghe\.com)$/, '$1')
}

function pageAddress(word: string, page: RegExp): Address | undefined {
  if (!/^https?:\/\//i.test(word) || !URL.canParse(word)) return undefined
  const { host, pathname } = new URL(word)
  const [, slug] = page.exec(pathname) ?? []
  return slug ? { host, slug: slug.toLowerCase() } : undefined
}

function repositoryAddress(word: string): Address | undefined {
  const page = pageAddress(word, REPOSITORY_PAGE)
  if (page) return page
  const plain = word.toLowerCase().replace(/\.git$/, '')
  const [, host, slug] = GIT_ADDRESS.exec(plain) ?? REPOSITORY.exec(plain) ?? []
  return slug ? { host, slug } : undefined
}

function addressesIn(args: string[]): (Address | undefined)[] {
  const { words, value } = readGhArgs(args)
  const [group, sub, ...rest] = words
  const byHostname = flagValuesOf(args, '--hostname', '--hostname').map((h) => ({
    host: h.toLowerCase()
  }))
  if (group === 'api')
    return [
      ...byHostname,
      ...words
        .slice(1)
        .filter((w) => /^https?:\/\//i.test(w) && URL.canParse(w))
        .map((w) => ({ host: new URL(w).host }))
    ]
  const byFlag = [value('repo'), repoFlagOf(args)].map((r) => r && repositoryAddress(r))
  const byWord =
    group === 'repo' && !REPO_COMMANDS_NAMING_NO_REPOSITORY_IN_WORDS.has(sub)
      ? rest.map(repositoryAddress)
      : ['pr', 'issue', 'discussion'].includes(group)
        ? pagesIn(args, sub, rest)
        : []
  return [...byHostname, ...byFlag.map((a) => a || undefined), ...byWord]
}

// PLATFORM§32
export function whatIsNamed(args: string[]): Named {
  const found = addressesIn(args).filter((a) => a !== undefined)
  return {
    slug: found.find((a) => a.slug)?.slug,
    hosts: [...new Set(found.flatMap((a) => (a.host ? [serverAnswering(a.host)] : [])))]
  }
}
