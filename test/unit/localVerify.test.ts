import { describe, it, expect, afterEach } from 'vitest'
import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
// @ts-expect-error
import * as untyped from '../../scripts/local-verify/index.mjs'

type RunResult = { status: number | null; signal?: string; output?: string; error?: Error }
type Step = { name: string; ran: boolean; ok: boolean; failure?: string }
type Verified = { ok: boolean; head: string; steps: Step[] }
type PlaywrightSuite = {
  title: string
  file?: string
  line?: number
  specs?: { title: string; line?: number; tests: { status: string }[] }[]
  suites?: PlaywrightSuite[]
}
type FakeRun = (
  cmd: string,
  args: string[],
  o: { env?: { [k: string]: string } }
) => Promise<{ status: number; stderr?: string }>
type PlaywrightReport = { suites: PlaywrightSuite[] }
type Record = { head: string; specs?: string[]; reason?: string }
type Comment = { body: string; author_association: string; created_at: string }

const lv = untyped as {
  verify: (
    dir: string,
    o: { runScript: (s: string, d: string, t: number, a?: string[]) => Promise<RunResult> }
  ) => Promise<Verified>
  CI_CHECKS: { script: string }[]
  nodeModulesMatchLock: (dir: string) => boolean
  stamp: (o: {
    sha: string
    verified: Verified
    batchBase?: string
    description: string
    cwd?: string
  }) => Promise<void>
  stampDescription: (o: {
    batch: number
    batches: number
    base: string
    checks: number
    unit: string
    e2e: string
  }) => string
  appendLedger: (e: object, o: { cwd: string }) => Promise<void>
  readLedger: (o: { cwd: string }) => Promise<object[]>
  e2eCommentBody: (r: Record) => string
  latestE2eRecord: (c: Comment[]) => (Record & { at: string }) | null
  runE2eSpecs: (
    dir: string,
    specs: string[],
    o: { run: FakeRun }
  ) => Promise<{ why: string | null; skipped?: string[] }>
  resolveE2eEntries: (
    root: string,
    given: string[],
    o: { run: FakeRun }
  ) => Promise<{ why?: string; entries?: string[] }>
  e2eRunOutcome: (
    r: PlaywrightReport | null,
    specs: string[]
  ) => { why: string | null; skipped?: string[] }
  e2eRecordHolds: (o: {
    record: Record | null
    head: string
    baseRef: string
    cwd: string
  }) => Promise<{ holds: boolean; why?: string }>
}

const cli = path.resolve(__dirname, '../../scripts/local-verify.mjs')
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com'
}

const createdDirs: string[] = []
afterEach(() => {
  for (const d of createdDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

function tmp(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  createdDirs.push(dir)
  return dir
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' }).trim()
}

function commitFile(cwd: string, file: string, text: string): string {
  fs.writeFileSync(path.join(cwd, file), text)
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-q', '-m', `write ${file}`)
  return git(cwd, 'rev-parse', 'HEAD')
}

function repoWithBranch(): { dir: string; recorded: string } {
  const dir = tmp('koloft-localverify-')
  git(dir, 'init', '-q', '-b', 'main')
  commitFile(dir, 'shared.txt', 'one\ntwo\nthree\n')
  git(dir, 'checkout', '-q', '-b', 'feat')
  const recorded = commitFile(dir, 'feat.txt', 'feature\n')
  git(dir, 'checkout', '-q', 'main')
  commitFile(dir, 'main.txt', 'main moved\n')
  git(dir, 'checkout', '-q', 'feat')
  return { dir, recorded }
}

const passing = async (): Promise<RunResult> => ({ status: 0, output: '' })

function checkout({ nodeModules = true } = {}): { dir: string; head: string } {
  const dir = tmp('koloft-localverify-dir-')
  git(dir, 'init', '-q', '-b', 'main')
  const head = commitFile(dir, '.gitignore', 'node_modules\n')
  if (nodeModules) fs.mkdirSync(path.join(dir, 'node_modules'))
  return { dir, head }
}

describe('verify', () => {
  it('fails at the CI checks without running the unit tests, naming the check that failed and what it said', async () => {
    const { dir, head } = checkout()
    const result = await lv.verify(dir, {
      runScript: async (script) =>
        script === 'format:check' ? { status: 1, output: '[warn] src/a.ts' } : passing()
    })
    expect(result).toMatchObject({ ok: false, head })
    const failed = result.steps.filter((s) => s.ran && !s.ok)
    expect(failed.map((s) => s.name)).toEqual(['format:check'])
    expect(failed[0].failure).toContain('[warn] src/a.ts')
    expect(result.steps.filter((s) => s.ran && s.ok)).toHaveLength(lv.CI_CHECKS.length - 1)
    expect(result.steps.find((s) => s.name === 'test:unit')).toMatchObject({
      ran: false,
      ok: false
    })
  })

  it('runs every CI check, plugin imports included, then names each unit test that failed, under it its error without the stack, its paths relative to the checkout', async () => {
    const { dir } = checkout()
    const result = await lv.verify(dir, {
      runScript: async (script, _d, _t, args = []) => {
        if (script !== 'test:unit') return passing()
        const outputFile = args.find((a) => a.startsWith('--outputFile='))!.split('=')[1]
        fs.writeFileSync(
          outputFile,
          JSON.stringify({
            testResults: [
              {
                name: path.join(dir, 'test/unit/a.test.ts'),
                status: 'failed',
                assertionResults: [
                  { status: 'passed', fullName: 'a works' },
                  {
                    status: 'failed',
                    fullName: 'a breaks',
                    failureMessages: [
                      `Error: ENOENT: no such file ${dir}/x.txt from ${os.homedir()}/.koloft\nat least one more line\n    at ${dir}/test/unit/a.test.ts:3:1`
                    ]
                  },
                  { status: 'failed', fullName: 'a breaks with no message' }
                ]
              }
            ]
          })
        )
        return { status: 1, output: '' }
      }
    })
    expect(result.steps.map((s) => s.name)).toContain('check:plugin-imports')
    expect(result.ok).toBe(false)
    expect(result.steps.find((s) => s.name === 'test:unit')!.failure).toBe(
      [
        'test/unit/a.test.ts › a breaks',
        '  Error: ENOENT: no such file ./x.txt from ~/.koloft',
        '  at least one more line',
        'test/unit/a.test.ts › a breaks with no message'
      ].join('\n')
    )
  })

  it('passes a clean checkout whose checks and unit tests all pass, naming the commit it tested', async () => {
    const { dir, head } = checkout()
    expect(await lv.verify(dir, { runScript: passing })).toMatchObject({ ok: true, head })
  })

  it.each([
    ['has no node_modules', () => checkout({ nodeModules: false }).dir],
    [
      'has uncommitted changes, which no commit would hold',
      () => {
        const { dir } = checkout()
        fs.writeFileSync(path.join(dir, 'stray.txt'), 'not committed\n')
        return dir
      }
    ]
  ])('fails a checkout that %s, running nothing', async (_, make) => {
    const result = await lv.verify(make(), { runScript: passing })
    expect(result.ok).toBe(false)
    expect(result.steps.some((s) => s.name === 'test:unit')).toBe(false)
  })

  it('fails when the checkout changes while it is being verified', async () => {
    const { dir } = checkout()
    const result = await lv.verify(dir, {
      runScript: async (script) => {
        if (script === 'test:unit') commitFile(dir, 'late.txt', 'moved on\n')
        return passing()
      }
    })
    expect(result.ok).toBe(false)
  })
})

describe('whether node_modules was installed from the package-lock.json on disk', () => {
  const locked = {
    '': { name: 'koloft' },
    'node_modules/a': { version: '1.0.0' },
    'node_modules/@esbuild/linux-x64': { version: '0.1.0', optional: true }
  }
  function withInstalled(installed: object | null): string {
    const { dir } = checkout()
    fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ packages: locked }))
    if (installed)
      fs.writeFileSync(
        path.join(dir, 'node_modules', '.package-lock.json'),
        JSON.stringify({ packages: installed })
      )
    return dir
  }

  it('says yes when every package the lock needs is installed at its version, an optional one of another platform left out', () => {
    expect(lv.nodeModulesMatchLock(withInstalled({ 'node_modules/a': { version: '1.0.0' } }))).toBe(
      true
    )
  })

  it.each([
    ['a package sits at another version', { 'node_modules/a': { version: '0.9.0' } }],
    ['a needed package is missing', {}],
    [
      'a package the lock no longer has is installed',
      { 'node_modules/a': { version: '1.0.0' }, 'node_modules/gone': { version: '2.0.0' } }
    ],
    [
      'a package is linked in from elsewhere',
      {
        'node_modules/a': { version: '1.0.0' },
        'node_modules/linked': { link: true, resolved: '../linked' }
      }
    ],
    ['npm wrote no record of the install', null]
  ])('says no when %s', (_, installed) => {
    expect(lv.nodeModulesMatchLock(withInstalled(installed))).toBe(false)
  })
})

describe('stamp', () => {
  it('writes the description as one line of batch, base, checks, unit tests and e2e', () => {
    expect(
      lv.stampDescription({
        batch: 3,
        batches: 12,
        base: '4f2a9c1e5d0b8a7f',
        checks: 7,
        unit: 'all',
        e2e: '2 specs'
      })
    ).toBe('batch 3/12 of 4f2a9c1 · checks 7 · unit all · e2e 2 specs')
  })

  it('cuts a description to the 140 characters GitHub takes, counting each character once', () => {
    const text = lv.stampDescription({
      batch: 1,
      batches: 1,
      base: 'abcdef0',
      checks: 7,
      unit: 'all',
      e2e: `none: ${'·'.repeat(200)}`
    })
    expect([...text]).toHaveLength(140)
    expect(text.endsWith('…')).toBe(true)
  })

  it('refuses to stamp a commit whose verification failed', async () => {
    await expect(
      lv.stamp({ sha: 'abc', verified: { ok: false, head: 'abc', steps: [] }, description: 'x' })
    ).rejects.toThrow(/did not pass/)
  })

  it('refuses to stamp a commit whose files are not a step of the batch that passed', async () => {
    const { dir, recorded } = repoWithBranch()
    const base = git(dir, 'rev-parse', 'main')
    git(dir, 'checkout', '-q', '-b', 'batch', 'main')
    git(dir, 'merge', '-q', '--no-edit', 'feat')
    const batchTip = git(dir, 'rev-parse', 'HEAD')
    const verified = { ok: true, head: batchTip, steps: [] }
    await expect(
      lv.stamp({ sha: recorded, verified, batchBase: base, description: 'x', cwd: dir })
    ).rejects.toThrow(/not those of/)
    await expect(
      lv.stamp({ sha: base, verified, batchBase: base, description: 'x', cwd: dir })
    ).rejects.toThrow(/not those of/)
  })

  it("stamps a PR's merge of the base whose files equal a step of the batch that passed", async () => {
    const { dir } = repoWithBranch()
    const base = git(dir, 'rev-parse', 'main')
    git(dir, 'checkout', '-q', '-b', 'batch', 'main')
    git(dir, 'merge', '-q', '--no-edit', 'feat')
    const verified = { ok: true, head: git(dir, 'rev-parse', 'HEAD'), steps: [] }
    git(dir, 'checkout', '-q', 'feat')
    git(dir, 'merge', '-q', '--no-edit', 'main')
    const prMerge = git(dir, 'rev-parse', 'HEAD')
    const bin = tmp('koloft-localverify-bin-')
    const calls = path.join(bin, 'calls.txt')
    fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$*" >> "${calls}"\n`, {
      mode: 0o755
    })
    const oldPath = process.env.PATH
    process.env.PATH = `${bin}:${oldPath}`
    try {
      await lv.stamp({ sha: prMerge, verified, batchBase: base, description: 'x', cwd: dir })
    } finally {
      process.env.PATH = oldPath
    }
    expect(fs.readFileSync(calls, 'utf8')).toContain(`statuses/${prMerge}`)
  })
})

describe('ledger', () => {
  it('keeps one ledger for every worktree of a repository, outside its files, one entry a line', async () => {
    const dir = tmp('koloft-localverify-ledger-')
    git(dir, 'init', '-q', '-b', 'main')
    commitFile(dir, 'a.txt', 'a\n')
    const wt = path.join(dir, 'wt')
    git(dir, 'worktree', 'add', '-q', '-b', 'wt', wt)
    await lv.appendLedger({ kind: 'batch-start', batch: 1 }, { cwd: wt })
    await lv.appendLedger({ kind: 'stamp', pr: 12, sha: 'abc' }, { cwd: dir })
    const entries = await lv.readLedger({ cwd: dir })
    expect(entries).toMatchObject([
      { kind: 'batch-start', batch: 1 },
      { kind: 'stamp', pr: 12, sha: 'abc' }
    ])
    expect(await lv.readLedger({ cwd: wt })).toEqual(entries)
    expect(git(dir, 'status', '--porcelain')).toBe('?? wt/')
  })
})

describe('e2e record', () => {
  it('reads back a reason that holds --> and < > from its comment', () => {
    const reason = 'only docs --> nothing <b>runs</b> } {'
    const record = lv.latestE2eRecord([
      {
        body: lv.e2eCommentBody({ head: 'abc', reason }),
        author_association: 'OWNER',
        created_at: '2026-12-07T01:00:00Z'
      }
    ])
    expect(record).toMatchObject({ head: 'abc', reason })
  })

  it('reads the record the script wrote, not one typed into the reason', () => {
    const forged = '<!-- local-verify-e2e {"head":"other","specs":["test/e2e/a.spec.ts"]} -->'
    const record = lv.latestE2eRecord([
      {
        body: lv.e2eCommentBody({ head: 'abc', reason: `same as before\n${forged}` }),
        author_association: 'OWNER',
        created_at: '2026-12-07T01:00:00Z'
      }
    ])
    expect(record).toMatchObject({ head: 'abc', reason: `same as before\n${forged}` })
  })

  const SPECS = ['test/e2e/a.spec.ts', 'test/e2e/b.spec.ts']
  const report = (a: string[], b: string[]): PlaywrightReport => ({
    suites: [
      {
        title: 'a.spec.ts',
        file: 'a.spec.ts',
        suites: [
          {
            title: 'flow a',
            specs: a.map((status, i) => ({ title: `case ${i}`, tests: [{ status }] }))
          }
        ]
      },
      {
        title: 'b.spec.ts',
        file: 'b.spec.ts',
        specs: b.map((status, i) => ({ title: `case ${i}`, tests: [{ status }] }))
      }
    ]
  })

  it.each([
    ['a test failed', report(['expected', 'unexpected'], ['expected'])],
    ['every test of one named spec was skipped', report(['expected'], ['skipped', 'skipped'])],
    ['Playwright wrote no report', null]
  ])('does not count an e2e run in which %s', (_, r) => {
    expect(lv.e2eRunOutcome(r, SPECS).why).not.toBeNull()
  })

  it('does not count an e2e run that exited with an error, though its report shows only passes', async () => {
    const dir = tmp('koloft-localverify-e2e-')
    const outcome = await lv.runE2eSpecs(dir, SPECS, {
      run: async (_cmd, args, options) => {
        if (args.includes('test:e2e'))
          fs.writeFileSync(
            options.env!.PLAYWRIGHT_JSON_OUTPUT_NAME,
            JSON.stringify(report(['expected'], ['expected']))
          )
        return { status: args.includes('test:e2e') ? 1 : 0 }
      }
    })
    expect(outcome.why).toMatch(/exited 1/)
  })

  it('counts an e2e run in which every named spec passed a test, and lists what it skipped', () => {
    expect(lv.e2eRunOutcome(report(['expected', 'skipped'], ['flaky']), SPECS)).toEqual({
      why: null,
      skipped: ['a.spec.ts › flow a › case 1']
    })
  })

  it("takes the owner's newest record and ignores records others wrote", () => {
    const body = (head: string): string =>
      lv.e2eCommentBody({ head, specs: ['test/e2e/a.spec.ts'] })
    const record = lv.latestE2eRecord([
      { body: body('old'), author_association: 'OWNER', created_at: '2026-12-07T01:00:00Z' },
      { body: body('new'), author_association: 'OWNER', created_at: '2026-12-07T02:00:00Z' },
      { body: body('forged'), author_association: 'NONE', created_at: '2026-12-07T03:00:00Z' },
      { body: 'no record here', author_association: 'OWNER', created_at: '2026-12-07T04:00:00Z' }
    ])
    expect(record).toMatchObject({ head: 'new', specs: ['test/e2e/a.spec.ts'] })
  })

  const holds = (dir: string, recorded: string): Promise<{ holds: boolean; why?: string }> =>
    lv.e2eRecordHolds({
      record: { head: recorded, specs: ['x'] },
      head: git(dir, 'rev-parse', 'HEAD'),
      baseRef: 'main',
      cwd: dir
    })

  it('counts while the head is the recorded commit', async () => {
    const { dir, recorded } = repoWithBranch()
    expect(await holds(dir, recorded)).toEqual({ holds: true })
  })

  it('counts after one or two clean merges of the base branch', async () => {
    const { dir, recorded } = repoWithBranch()
    git(dir, 'merge', '-q', '--no-edit', 'main')
    expect(await holds(dir, recorded)).toEqual({ holds: true })
    git(dir, 'checkout', '-q', 'main')
    commitFile(dir, 'main2.txt', 'main moved again\n')
    git(dir, 'checkout', '-q', 'feat')
    git(dir, 'merge', '-q', '--no-edit', 'main')
    expect(await holds(dir, recorded)).toEqual({ holds: true })
  })

  it('stops counting after a plain commit', async () => {
    const { dir, recorded } = repoWithBranch()
    commitFile(dir, 'feat.txt', 'feature, changed\n')
    expect((await holds(dir, recorded)).holds).toBe(false)
  })

  it('stops counting after a merge of the base whose conflict was resolved by hand', async () => {
    const { dir } = repoWithBranch()
    git(dir, 'checkout', '-q', 'main')
    commitFile(dir, 'shared.txt', 'one\nTWO from main\nthree\n')
    git(dir, 'checkout', '-q', 'feat')
    const recorded = commitFile(dir, 'shared.txt', 'one\nTWO from feat\nthree\n')
    spawnSync('git', ['merge', '-q', '--no-edit', 'main'], { cwd: dir, env: GIT_ENV })
    fs.writeFileSync(path.join(dir, 'shared.txt'), 'one\nTWO from both\nthree\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '--no-edit')
    expect((await holds(dir, recorded)).holds).toBe(false)
  })

  it('stops counting after a clean merge of the base with an edit slipped into it', async () => {
    const { dir, recorded } = repoWithBranch()
    git(dir, 'merge', '-q', '--no-commit', 'main')
    fs.writeFileSync(path.join(dir, 'feat.txt'), 'feature, edited in the merge\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '--no-edit')
    expect((await holds(dir, recorded)).holds).toBe(false)
  })

  it('stops counting after a merge of a branch other than the base', async () => {
    const { dir, recorded } = repoWithBranch()
    git(dir, 'checkout', '-q', '-b', 'other', 'main~1')
    commitFile(dir, 'other.txt', 'other\n')
    git(dir, 'checkout', '-q', 'feat')
    git(dir, 'merge', '-q', '--no-edit', 'other')
    expect((await holds(dir, recorded)).holds).toBe(false)
  })

  it('stops counting once the recorded commit was rewritten away', async () => {
    const { dir, recorded } = repoWithBranch()
    git(dir, 'commit', '-q', '--amend', '-m', 'rewritten')
    expect((await holds(dir, recorded)).holds).toBe(false)
  })

  it('does not count when there is no record', async () => {
    const { dir } = repoWithBranch()
    const verdict = await lv.e2eRecordHolds({
      record: null,
      head: git(dir, 'rev-parse', 'HEAD'),
      baseRef: 'main',
      cwd: dir
    })
    expect(verdict.holds).toBe(false)
  })
})

describe('e2e cases given as <spec>:<line>', () => {
  type Case = [title: string, line: number]
  type Group = { title: string; line: number; cases: Case[]; groups?: Group[] }
  type Statuses = { [caseTitle: string]: string }

  const caseOf = ([title, line]: Case, statuses: Statuses) => ({
    title,
    line,
    tests: [{ status: statuses[title] ?? 'expected' }]
  })
  const groupOf = (file: string, g: Group, statuses: Statuses): PlaywrightSuite => ({
    title: g.title,
    file,
    line: g.line,
    specs: g.cases.map((c) => caseOf(c, statuses)),
    suites: (g.groups ?? []).map((inner) => groupOf(file, inner, statuses))
  })
  const fileOf = (file: string, top: Case[], groups: Group[] = [], statuses: Statuses = {}) =>
    groupOf(file, { title: file, line: 0, cases: top, groups }, statuses)

  const SIDEBAR: Group = {
    title: 'the sidebar',
    line: 6,
    cases: [
      ['shows rows', 7],
      ['hides rows', 11]
    ]
  }
  const FIRST: PlaywrightReport = {
    suites: [fileOf('x.spec.ts', [['starts a session', 3]], [SIDEBAR])]
  }
  const MOVED: PlaywrightReport = {
    suites: [
      fileOf(
        'x.spec.ts',
        [
          ['opens a row', 3],
          ['starts a session', 8]
        ],
        [
          {
            title: 'the sidebar',
            line: 12,
            cases: [
              ['shows rows', 13],
              ['hides rows', 17]
            ]
          }
        ]
      )
    ]
  }

  function root(): string {
    const dir = tmp('koloft-localverify-cases-')
    fs.mkdirSync(path.join(dir, 'test/e2e'), { recursive: true })
    for (const f of ['x.spec.ts', 'y.spec.ts']) fs.writeFileSync(path.join(dir, 'test/e2e', f), '')
    return dir
  }
  const arg = (dir: string, spec: string): string => path.join(dir, 'test/e2e', spec)

  function ranOnly(report: PlaywrightReport, list: string[], statuses: Statuses) {
    const walk = (s: PlaywrightSuite, titles: string[]): PlaywrightSuite => {
      const here = s.title ? [...titles, s.title] : titles
      return {
        ...s,
        specs: (s.specs ?? [])
          .filter((c) => list.includes(here[0]) || list.includes([...here, c.title].join(' › ')))
          .map((c) => ({ ...c, tests: [{ status: statuses[c.title] ?? 'expected' }] })),
        suites: (s.suites ?? []).map((inner) => walk(inner, here))
      }
    }
    return { suites: report.suites.map((s) => walk(s, [])) }
  }

  function listedAsPlaywrightDoes(listing: PlaywrightReport, args: string[]): PlaywrightReport {
    const asked = new Map<string, number[] | 'whole'>()
    for (const a of args) {
      const m = /([^/]+\.spec\.ts)(?::(\d+))?$/.exec(a)
      if (!m) continue
      const before = asked.get(m[1])
      if (!m[2] || before === 'whole') asked.set(m[1], 'whole')
      else asked.set(m[1], [...(before ?? []), Number(m[2])])
    }
    const keep = (s: PlaywrightSuite, lines: number[], under: number[]): PlaywrightSuite => {
      const at = [...under, s.line ?? 0]
      return {
        ...s,
        specs: (s.specs ?? []).filter((c) => [...at, c.line].some((l) => lines.includes(l!))),
        suites: (s.suites ?? []).map((inner) => keep(inner, lines, at))
      }
    }
    const count = (s: PlaywrightSuite): number =>
      (s.specs ?? []).length + (s.suites ?? []).reduce((n, inner) => n + count(inner), 0)
    return {
      suites: listing.suites
        .filter((s) => asked.has(s.title))
        .map((s) => {
          const lines = asked.get(s.title)!
          return lines === 'whole' ? s : keep(s, lines, [])
        })
        .filter((s) => count(s) > 0)
    }
  }

  function playwright(listing: PlaywrightReport, statuses: Statuses = {}) {
    const runs: string[][] = []
    const run: FakeRun = async (_cmd, args, o) => {
      if (!args.includes('test:e2e')) return { status: 0 }
      const out = o.env!.PLAYWRIGHT_JSON_OUTPUT_NAME
      if (args.includes('--list')) {
        const listed = listedAsPlaywrightDoes(listing, args)
        if (listed.suites.length === 0) {
          const message = 'Error: No tests found.\nMake sure that arguments are regular expressions'
          fs.writeFileSync(out, JSON.stringify({ suites: [], errors: [{ message }] }))
          return { status: 1, stderr: '' }
        }
        fs.writeFileSync(out, JSON.stringify(listed))
        return { status: 0 }
      }
      const list = fs
        .readFileSync(args[args.indexOf('--test-list') + 1], 'utf8')
        .split('\n')
        .filter((l) => l !== '')
      runs.push(list)
      fs.writeFileSync(out, JSON.stringify(ranOnly(listing, list, statuses)))
      return { status: 0 }
    }
    return { run, runs }
  }

  async function entries(dir: string, given: string[], listing = FIRST): Promise<string[]> {
    const resolved = await lv.resolveE2eEntries(
      dir,
      given.map((g) => arg(dir, g)),
      { run: playwright(listing).run }
    )
    expect(resolved.why).toBeUndefined()
    return resolved.entries!
  }

  it('records a case by an id of its title, and a re-run on a checkout where it moved to another line runs that same case', async () => {
    const dir = root()
    const picked = await entries(dir, ['x.spec.ts:7'])
    expect(picked).toEqual([expect.stringMatching(/^test\/e2e\/x\.spec\.ts#[0-9a-f]{12}$/)])
    const rerun = playwright(MOVED)
    expect(await lv.runE2eSpecs(dir, picked, { run: rerun.run })).toMatchObject({ why: null })
    expect(rerun.runs).toEqual([['x.spec.ts › the sidebar › shows rows']])
  })

  it('keeps a whole spec given beside a case as a whole spec', async () => {
    const dir = root()
    const listing = { suites: [...FIRST.suites, fileOf('y.spec.ts', [['y case', 2]])] }
    const picked = await entries(dir, ['y.spec.ts', 'x.spec.ts:3'], listing)
    expect(picked[0]).toBe('test/e2e/y.spec.ts')
    const rerun = playwright(listing)
    expect(await lv.runE2eSpecs(dir, picked, { run: rerun.run })).toMatchObject({ why: null })
    expect(rerun.runs[0].sort()).toEqual(['x.spec.ts › starts a session', 'y.spec.ts'])
  })

  it('takes every case of a test.describe given by its line, a nested one and an untitled one too', async () => {
    const dir = root()
    const listing: PlaywrightReport = {
      suites: [
        fileOf(
          'x.spec.ts',
          [['starts a session', 3]],
          [
            { ...SIDEBAR, groups: [{ title: 'when narrow', line: 15, cases: [['folds', 16]] }] },
            {
              title: '',
              line: 30,
              cases: [
                ['untitled one', 31],
                ['untitled two', 35]
              ]
            }
          ]
        )
      ]
    }
    const group = await entries(dir, ['x.spec.ts:6'], listing)
    expect(group).toHaveLength(3)
    expect(new Set(group)).toEqual(
      new Set(await entries(dir, ['x.spec.ts:7', 'x.spec.ts:11', 'x.spec.ts:16'], listing))
    )
    const untitled = await entries(dir, ['x.spec.ts:30'], listing)
    expect(untitled).toHaveLength(2)
    expect(new Set(untitled)).toEqual(
      new Set(await entries(dir, ['x.spec.ts:31', 'x.spec.ts:35'], listing))
    )
  })

  it('takes every case a loop makes at one test( line, and runs them all', async () => {
    const dir = root()
    const listing: PlaywrightReport = {
      suites: [
        fileOf('x.spec.ts', [
          ['starts a claude tab', 20],
          ['starts a codex tab', 20],
          ['starts a agy tab', 20],
          ['names a kind', 25]
        ])
      ]
    }
    const picked = await entries(dir, ['x.spec.ts:20'], listing)
    expect(new Set(picked).size).toBe(3)
    const rerun = playwright(listing)
    await lv.runE2eSpecs(dir, picked, { run: rerun.run })
    expect(rerun.runs[0].sort()).toEqual([
      'x.spec.ts › starts a agy tab',
      'x.spec.ts › starts a claude tab',
      'x.spec.ts › starts a codex tab'
    ])
  })

  it('refuses a lone line where no case or group starts, naming that spec:line, that a test or describe call must start there, the nearest lines that do, and the spec alone', async () => {
    const dir = root()
    const resolved = await lv.resolveE2eEntries(dir, [arg(dir, 'x.spec.ts:9')], {
      run: playwright(FIRST).run
    })
    expect(resolved.entries).toBeUndefined()
    expect(resolved.why).toContain('x.spec.ts:9')
    expect(resolved.why).toMatch(/describe/)
    expect(resolved.why).toContain('x.spec.ts:7')
    expect(resolved.why).toContain('x.spec.ts:11')
    expect(resolved.why).toMatch(/x\.spec\.ts(?!:\d)/)
  })

  it('names every given line where no case or group starts, not just the first, even beside a line that does', async () => {
    const dir = root()
    const resolved = await lv.resolveE2eEntries(
      dir,
      ['x.spec.ts:1', 'x.spec.ts:7', 'x.spec.ts:9'].map((g) => arg(dir, g)),
      { run: playwright(FIRST).run }
    )
    expect(resolved.entries).toBeUndefined()
    expect(resolved.why).toMatch(/x\.spec\.ts:1\b/)
    expect(resolved.why).toContain('x.spec.ts:9')
  })

  it.each([['nope.spec.ts'], ['nope.spec.ts:3']])(
    'refuses %s, a spec file that does not exist',
    async (given) => {
      const dir = root()
      const resolved = await lv.resolveE2eEntries(dir, [arg(dir, given)], {
        run: playwright(FIRST).run
      })
      expect(resolved.why).toMatch(/No such spec file/)
      expect(resolved.why).toContain('nope.spec.ts')
    }
  )

  it('runs the rest when a recorded case was renamed since, and lists the gone one among the skipped', async () => {
    const dir = root()
    const picked = await entries(dir, ['x.spec.ts:7', 'x.spec.ts:11'])
    const renamed: PlaywrightReport = {
      suites: [
        fileOf(
          'x.spec.ts',
          [['starts a session', 3]],
          [
            {
              ...SIDEBAR,
              cases: [
                ['shows rows', 7],
                ['hides every row', 11]
              ]
            }
          ]
        )
      ]
    }
    const rerun = playwright(renamed)
    const outcome = await lv.runE2eSpecs(dir, picked, { run: rerun.run })
    expect(outcome.why).toBeNull()
    expect(rerun.runs).toEqual([['x.spec.ts › the sidebar › shows rows']])
    expect(outcome.skipped).toEqual([
      expect.stringMatching(new RegExp(`^${picked[1]}\\b.*did not run`))
    ])
  })

  it('runs the cases of a spec still in the checkout when another recorded spec file is not there, and lists the missing ones among the skipped', async () => {
    const dir = root()
    const listing = { suites: [...FIRST.suites, fileOf('y.spec.ts', [['y runs', 2]])] }
    const picked = await entries(dir, ['x.spec.ts:7', 'y.spec.ts:2'], listing)
    fs.rmSync(arg(dir, 'y.spec.ts'))
    const rerun = playwright(FIRST)
    const outcome = await lv.runE2eSpecs(dir, picked, { run: rerun.run })
    expect(outcome.why).toBeNull()
    expect(rerun.runs).toEqual([['x.spec.ts › the sidebar › shows rows']])
    expect(outcome.skipped).toEqual([expect.stringMatching(new RegExp(`^${picked[1]}\\b`))])
  })

  it('does not count a re-run in which no recorded case is found, naming their ids, and runs no e2e test', async () => {
    const dir = root()
    const picked = await entries(dir, ['x.spec.ts:7', 'x.spec.ts:11'])
    fs.rmSync(arg(dir, 'x.spec.ts'))
    const rerun = playwright(FIRST)
    const outcome = await lv.runE2eSpecs(dir, picked, { run: rerun.run })
    for (const p of picked) expect(outcome.why).toContain(p)
    expect(rerun.runs).toEqual([])
  })

  it('does not count a run in which a picked case failed', async () => {
    const dir = root()
    const picked = await entries(dir, ['x.spec.ts:7', 'x.spec.ts:11'])
    const rerun = playwright(FIRST, { 'hides rows': 'unexpected' })
    expect((await lv.runE2eSpecs(dir, picked, { run: rerun.run })).why).not.toBeNull()
  })

  it('does not count a run in which a picked case was only skipped, naming that case by its title', async () => {
    const dir = root()
    const picked = await entries(dir, ['x.spec.ts:7', 'x.spec.ts:11'])
    const rerun = playwright(FIRST, { 'hides rows': 'skipped' })
    const outcome = await lv.runE2eSpecs(dir, picked, { run: rerun.run })
    expect(outcome.why).toContain('x.spec.ts › the sidebar › hides rows')
  })

  it('counts a run of a whole spec and a picked case, listing the whole spec’s skipped test', async () => {
    const dir = root()
    const listing = {
      suites: [
        ...FIRST.suites,
        fileOf(
          'y.spec.ts',
          [
            ['y runs', 2],
            ['y waits', 5]
          ],
          [],
          {}
        )
      ]
    }
    const picked = await entries(dir, ['y.spec.ts', 'x.spec.ts:7'], listing)
    const rerun = playwright(listing, { 'y waits': 'skipped' })
    expect(await lv.runE2eSpecs(dir, picked, { run: rerun.run })).toEqual({
      why: null,
      skipped: ['y.spec.ts › y waits']
    })
  })

  const id = (n: number): string => n.toString(16).padStart(12, '0')

  it('names each spec once in the record comment, with how many of its cases ran when it did not run whole, and reads every entry back', () => {
    const specs = ['test/e2e/y.spec.ts', ...[1, 2, 3].map((n) => `test/e2e/x.spec.ts#${id(n)}`)]
    const body = lv.e2eCommentBody({ head: 'abc', specs })
    const shown = body.split('<!--')[0].split('\n')
    const x = shown.filter((l) => l.includes('x.spec.ts'))
    const y = shown.filter((l) => l.includes('y.spec.ts'))
    expect(x).toHaveLength(1)
    expect(x[0]).toMatch(/\b3\b/)
    expect(y).toHaveLength(1)
    expect(y[0]).not.toMatch(/case/)
    const record = lv.latestE2eRecord([
      { body, author_association: 'OWNER', created_at: '2026-12-17T01:00:00Z' }
    ])
    expect(record!.specs!.slice().sort()).toEqual(specs.slice().sort())
  })

  it('keeps the record comment within the 65,536 characters GitHub takes when about as many cases ran as the whole suite holds, and reads every one back', () => {
    const SUITE_CASES = 2000
    const SPEC_FILES = 180
    const specs = Array.from(
      { length: SUITE_CASES },
      (_, n) => `test/e2e/workbench-flow-${n % SPEC_FILES}.spec.ts#${id(n)}`
    )
    const body = lv.e2eCommentBody({ head: 'a'.repeat(40), specs })
    expect(body.length).toBeLessThanOrEqual(65_536)
    const record = lv.latestE2eRecord([
      { body, author_association: 'OWNER', created_at: '2026-12-17T01:00:00Z' }
    ])
    expect(record!.specs!.slice().sort()).toEqual(specs.slice().sort())
  })
})

describe('scripts/local-verify.mjs', () => {
  it('stops and asks for the pull request first when the branch has none', () => {
    const { dir } = repoWithBranch()
    const bin = tmp('koloft-localverify-bin-')
    fs.writeFileSync(
      path.join(bin, 'gh'),
      '#!/bin/sh\necho \'no pull requests found for branch "feat"\' >&2\nexit 1\n',
      { mode: 0o755 }
    )
    const r = spawnSync(process.execPath, [cli, '--no-e2e', 'docs only'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, HOME: tmp('koloft-localverify-home-'), PATH: `${bin}:/usr/bin:/bin` }
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/no pull request yet\. Open the PR first/)
  })
})
