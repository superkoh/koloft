import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import {
  loginUrlFor,
  parseGithubRemote,
  pickRemoteUrl,
  prNumbersByBranch,
  pullsUrlOf,
  REMOTES_OF_A_CLONE,
  repoUrlOf,
  thingIdOf,
  type AccountOnAServer
} from '@shared/githubUrl'

describe('parseGithubRemote', () => {
  it('reads the four spellings git accepts', () => {
    const want = { owner: 'acme', repo: 'widgets' }
    expect(parseGithubRemote('git@github.com:acme/widgets.git')).toEqual(want)
    expect(parseGithubRemote('https://github.com/acme/widgets.git')).toEqual(want)
    expect(parseGithubRemote('ssh://git@github.com/acme/widgets')).toEqual(want)
    expect(parseGithubRemote('git://github.com/acme/widgets')).toEqual(want)
  })

  it('ignores a trailing slash, a missing .git and the host case', () => {
    const want = { owner: 'acme', repo: 'widgets' }
    expect(parseGithubRemote('https://GitHub.com/acme/widgets/')).toEqual(want)
    expect(parseGithubRemote('https://www.github.com/acme/widgets')).toEqual(want)
    expect(parseGithubRemote('git@GITHUB.COM:acme/widgets.git')).toEqual(want)
  })

  it('refuses anything that is not github.com', () => {
    expect(parseGithubRemote('git@gitlab.com:acme/widgets.git')).toBeNull()
    expect(parseGithubRemote('https://github.example.com/acme/widgets.git')).toBeNull()
    expect(parseGithubRemote('https://github.com.evil.test/acme/widgets')).toBeNull()
    expect(parseGithubRemote('/srv/git/widgets.git')).toBeNull()
    expect(parseGithubRemote('')).toBeNull()
  })

  it('refuses a path that is not exactly owner/repo', () => {
    expect(parseGithubRemote('https://github.com/superkoh')).toBeNull()
    expect(parseGithubRemote('https://github.com/acme/widgets/tree/main')).toBeNull()
  })
})

describe('pickRemoteUrl', () => {
  const ME: AccountOnAServer[] = [{ platform: 'github', host: 'github.com', login: 'sam-work' }]
  const MINE = 'git@github.com:Sam-Work/shop.git'
  const KIMS = 'https://github.com/kim-fox/shop.git'
  const LEES = 'https://github.com/lee-ray/shop.git'
  const THE_ORIGINAL = 'git@github.com:acme/shop.git'

  let clone: string
  beforeEach(() => {
    clone = fs.mkdtempSync(path.join(os.tmpdir(), 'pick-remote-url-'))
    git('init', '-q')
  })
  afterEach(() => fs.rmSync(clone, { recursive: true, force: true }))
  const git = (...args: string[]): string =>
    execFileSync('git', args, {
      cwd: clone,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
    })

  it.each<[string, Record<string, string>, string | undefined, string | null]>([
    [
      'origin, though another is my own copy and pushes go there',
      { mine: MINE, origin: THE_ORIGINAL },
      'mine',
      THE_ORIGINAL
    ],
    ['the only one, whatever it is called', { 'my.remote': THE_ORIGINAL }, undefined, THE_ORIGINAL],
    [
      'my own copy, though pushes go to another one',
      { kim: KIMS, mine: MINE, upstream: THE_ORIGINAL },
      'kim',
      MINE
    ],
    ['the one pushes go to', { kim: KIMS, lee: LEES, upstream: THE_ORIGINAL }, 'lee', LEES],
    ['the one not called upstream', { kim: KIMS, upstream: THE_ORIGINAL }, undefined, KIMS],
    [
      'none of several that nothing tells apart',
      { kim: KIMS, lee: LEES, upstream: THE_ORIGINAL },
      undefined,
      null
    ]
  ])('of the remotes of a clone picks %s', (_, remotes, pushDefault, url) => {
    for (const [name, its] of Object.entries(remotes)) git('remote', 'add', name, its)
    if (pushDefault) git('config', 'remote.pushDefault', pushDefault)
    expect(pickRemoteUrl(git(...REMOTES_OF_A_CLONE), ME)).toBe(url)
  })

  it('picks none of a clone without a remote', () => {
    expect(pickRemoteUrl('', ME)).toBeNull()
  })
})

describe('prNumbersByBranch', () => {
  const SHA_A = '1111111111111111111111111111111111111111'
  const SHA_B = '2222222222222222222222222222222222222222'
  const out = [
    `${SHA_A}\trefs/heads/feature`,
    `${SHA_B}\trefs/heads/main`,
    `${SHA_A}\trefs/pull/265/head`,
    `${SHA_B}\trefs/pull/12/head`,
    `${SHA_A}\trefs/pull/265/merge`
  ].join('\n')

  it('matches a branch to its pull request by commit, never reading a merge ref as a branch', () => {
    const m = prNumbersByBranch(out)
    expect(m.get('feature')).toBe(265)
    expect(m.get('main')).toBe(12)
  })

  it('says nothing about a branch that is not on the remote', () => {
    expect(prNumbersByBranch(out).get('never-pushed')).toBeUndefined()
    expect(prNumbersByBranch('').size).toBe(0)
  })

  it('takes the highest number when one commit has several', () => {
    const many = [
      `${SHA_A}\trefs/heads/feature`,
      `${SHA_A}\trefs/pull/9/head`,
      `${SHA_A}\trefs/pull/265/head`,
      `${SHA_A}\trefs/pull/77/head`
    ].join('\n')
    expect(prNumbersByBranch(many).get('feature')).toBe(265)
  })

  it('reads a branch name that has slashes in it', () => {
    const slashed = [`${SHA_A}\trefs/heads/user/fix/login`, `${SHA_A}\trefs/pull/3/head`].join('\n')
    expect(prNumbersByBranch(slashed).get('user/fix/login')).toBe(3)
  })
})

describe('urls', () => {
  const r = { owner: 'acme', repo: 'widgets' }

  it('an issue and a pull request are known by server, repository and number, wherever in their page the address points', () => {
    for (const server of ['github.com', 'www.github.com'])
      expect(thingIdOf(`https://${server}/acme/widgets/issues/12`)).toBe(
        'github.com/acme/widgets#12'
      )
    expect(thingIdOf('https://github.com/acme/widgets/pull/265/files#diff-1')).toBe(
      'github.com/acme/widgets#265'
    )
    expect(thingIdOf('https://git.acme.dev/acme/widgets/issues/12#issuecomment-9')).toBe(
      'git.acme.dev/acme/widgets#12'
    )
    expect(thingIdOf('https://github.com/acme/widgets/pulls')).toBeUndefined()
  })

  it('builds the repository and pull-request-list addresses', () => {
    expect(repoUrlOf(r)).toBe('https://github.com/acme/widgets')
    expect(pullsUrlOf(r)).toBe('https://github.com/acme/widgets/pulls')
  })

  // PLATFORM§32
  it('wraps a target into the login page', () => {
    expect(loginUrlFor('https://github.com/acme/widgets/pull/265')).toBe(
      'https://github.com/login?return_to=%2Facme%2Fwidgets%2Fpull%2F265'
    )
    expect(loginUrlFor('https://github.com/acme/widgets/pulls?q=is%3Aopen')).toBe(
      'https://github.com/login?return_to=%2Facme%2Fwidgets%2Fpulls%3Fq%3Dis%253Aopen'
    )
  })
})
