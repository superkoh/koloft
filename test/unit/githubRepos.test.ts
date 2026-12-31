import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { GH_SIGNED_OUT, type Gh, type GhResult } from '../../src/core/gh'
import { GithubRepos } from '../../src/main/githubRepos'

const SHA = '1111111111111111111111111111111111111111'
const root = '/work/widgets'

function make(opts: { gh?: Gh; remote?: string } = {}): GithubRepos {
  const remote = opts.remote ?? 'remote.origin.url git@github.com:acme/widgets.git\n'
  return new GithubRepos({
    git: async (_root, args) => (args.includes('--get-regexp') ? remote : null),
    ...(opts.gh && { gh: (args) => opts.gh!(args) })
  })
}

describe('GithubRepos.mergedHeads', () => {
  const ghAnswering =
    (r: Partial<GhResult>, asked: string[][] = []): Gh =>
    async (args) => {
      asked.push(args)
      return { code: 0, stdout: '[]', stderr: '', missing: false, ...r }
    }

  it('names the head commit of each merged pull request from the branch', async () => {
    const asked: string[][] = []
    const gh = ghAnswering(
      {
        stdout: JSON.stringify([
          { headRefName: 'fix/login', headRefOid: SHA },
          { headRefName: 'fix/login', headRefOid: 7 }
        ])
      },
      asked
    )
    expect(await make({ gh }).mergedHeads(root, 'fix/login')).toEqual([SHA])
    expect(asked).toEqual([
      [
        'pr',
        'list',
        '--repo',
        'acme/widgets',
        '--state',
        'merged',
        '--head',
        'fix/login',
        '--json',
        'headRefName,headRefOid'
      ]
    ])
  })

  it('a repository not on GitHub has no merged pull request, and gh is never asked', async () => {
    const asked: string[][] = []
    const gitlab = 'remote.origin.url git@gitlab.com:acme/widgets.git\n'
    expect(
      await make({ gh: ghAnswering({}, asked), remote: gitlab }).mergedHeads(root, 'x')
    ).toEqual([])
    expect(asked).toHaveLength(0)
  })

  it('a gh that fails or is missing cannot say', async () => {
    const heads = (r: Partial<GhResult>): Promise<string[] | null> =>
      make({ gh: ghAnswering(r) }).mergedHeads(root, 'x')
    expect(await heads({ code: GH_SIGNED_OUT, stdout: '' })).toBeNull()
    expect(await heads({ code: null, missing: true, stdout: '' })).toBeNull()
  })

  it('by branch: one list of the repository’s merged pull requests names each branch’s head commits; a failed gh cannot say', async () => {
    const asked: string[][] = []
    const gh = ghAnswering(
      {
        stdout: JSON.stringify([
          { headRefName: 'fix/login', headRefOid: SHA },
          { headRefName: 'fix/login', headRefOid: 'b'.repeat(40) },
          { headRefName: 'docs', headRefOid: 7 }
        ])
      },
      asked
    )
    expect(await make({ gh }).mergedHeadsByBranch(root)).toEqual(
      new Map([['fix/login', [SHA, 'b'.repeat(40)]]])
    )
    expect(asked).toHaveLength(1)
    expect(asked[0]).toEqual(
      expect.arrayContaining(['--state', 'merged', '--repo', 'acme/widgets'])
    )
    expect(
      await make({ gh: ghAnswering({ code: GH_SIGNED_OUT, stdout: '' }) }).mergedHeadsByBranch(root)
    ).toBeNull()
  })
})

describe('GithubRepos when git gives no answer', () => {
  const FIVE_MINUTES = 5 * 60_000
  const ghWithNoPulls = async (): Promise<GhResult> => ({
    code: 0,
    stdout: '[]',
    stderr: '',
    missing: false
  })

  function silentAtFirst() {
    const at = { now: 0, asked: 0, silent: true }
    const repos = new GithubRepos({
      now: () => at.now,
      gh: ghWithNoPulls,
      git: async () => {
        at.asked++
        if (at.silent) throw new Error('Operation timed out')
        return 'remote.origin.url git@github.com:acme/widgets.git\n'
      }
    })
    return { at, repos }
  }

  it('callers that only want the repository get none and do not ask git again for 5 minutes, unless forced', async () => {
    const { at, repos } = silentAtFirst()
    expect(await repos.ownerSlashName(root)).toBeNull()
    at.now = FIVE_MINUTES - 1
    expect(await repos.ownerSlashName(root)).toBeNull()
    expect(await repos.repoOf(root, false)).toBeNull()
    expect(await repos.ghOfRepo(root)).toBeNull()
    expect(at.asked).toBe(1)

    expect(await repos.repoOf(root, true)).toBeNull()
    expect(await repos.ownerSlashName(root, true)).toBeNull()
    expect(at.asked).toBe(3)

    at.silent = false
    at.now += FIVE_MINUTES
    expect(await repos.ownerSlashName(root)).toBe('acme/widgets')
  })

  it('the look that must tell "could not ask" from "no repository", and the one for merged pull requests, ask afresh each time, and their first answer is there for the other callers too', async () => {
    const look = (repos: GithubRepos) => repos.ownerSlashNameOrThrow(root)
    const merged = (repos: GithubRepos) => repos.mergedHeads(root, 'x')
    for (const [ask, answer] of [
      [look, 'acme/widgets'],
      [merged, []]
    ] as const) {
      const { at, repos } = silentAtFirst()
      expect(await repos.ownerSlashName(root)).toBeNull()
      expect(await merged(repos)).toBeNull()
      await expect(look(repos)).rejects.toThrow('Operation timed out')
      expect(at.asked).toBe(3)

      at.silent = false
      expect(await ask(repos)).toEqual(answer)
      expect(await repos.ownerSlashName(root)).toBe('acme/widgets')
      expect(await repos.ghOfRepo(root)).toMatchObject({ repo: { owner: 'acme', repo: 'widgets' } })
      expect(at.asked).toBe(4)
    }
  })

  it('after a forced look at a known repository fails, the next look that must tell "could not ask" from "no repository" and the other callers agree again as soon as git answers', async () => {
    const { at, repos } = silentAtFirst()
    at.silent = false
    expect(await repos.ownerSlashName(root)).toBe('acme/widgets')
    at.silent = true
    expect(await repos.repoOf(root, true)).toBeNull()

    at.silent = false
    expect(await repos.ownerSlashNameOrThrow(root)).toBe('acme/widgets')
    expect(await repos.ghOfRepo(root)).toMatchObject({ repo: { owner: 'acme', repo: 'widgets' } })
  })

  it('on this Mac, a git that could not run is no answer, while one that finds no remote is', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-githubrepos-'))
    try {
      execFileSync('git', ['init', '-q', dir])
      const cannotRun = new GithubRepos({ gitBin: path.join(dir, 'gone'), gh: ghWithNoPulls })
      expect(await cannotRun.mergedHeads(dir, 'x')).toBeNull()
      await expect(cannotRun.ownerSlashNameOrThrow(dir)).rejects.toThrow()
      expect(await new GithubRepos().ownerSlashNameOrThrow(dir)).toBeNull()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
