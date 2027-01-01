import { describe, it, expect, afterEach } from 'vitest'
import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
// @ts-expect-error
import * as untyped from '../../scripts/local-verify/index.mjs'
// @ts-expect-error
import { NO_ROOM_IN_THE_VM_EXIT } from '../../scripts/local-verify/e2e.mjs'

type RunResult = { status: number | null; stdout: string; stderr: string }
type Run = (cmd: string, args: string[], o?: { cwd?: string; env?: object }) => Promise<RunResult>
type Step = { name: string; ran: boolean; ok: boolean; failure?: string }
type Verified = { ok: boolean; head: string; ms: number; steps: Step[] }
type E2e = { specs: string[]; mustRun: boolean; reason?: string }
type LedgerEntry = { kind: string; [k: string]: unknown }
type BatchResult = { ok: boolean; merged: number[]; rejected: number[]; ciNote?: string }
type Pr = {
  number: number
  headRefName: string
  isCrossRepository: boolean
  state: string
  labels: { name: string }[]
  labeledAt: string
  mergeCommit: { oid: string } | null
}
type Github = {
  pr: (n: number) => Promise<Pr>
  queued: () => Promise<Pr[]>
  removeLabel: (n: number) => Promise<void>
  comment: (n: number, body: string) => Promise<void>
  e2eRecord: (n: number) => Promise<object | null>
  lastFinishedCi: () => Promise<{ conclusion: string; url: string } | null>
  merge: (n: number, head: string) => Promise<string>
  hasCommit: (sha: string) => Promise<boolean>
  mergedSince: () => Promise<{ number: number; headRefOid: string }[]>
  stampOn: (sha: string) => Promise<object | null>
}

const lv = untyped as {
  exec: Run
  makeBatch: (o: {
    dir: string
    base: string
    label: string
    folder: string
    github: Github
    run: Run
    verifyDir: (d: string) => Promise<Verified>
    runE2e?: (d: string, specs: string[]) => Promise<{ why: string | null }>
    log: (s: string) => void
  }) => (o: { id: string }) => Promise<BatchResult>
  pickE2eSpecs: (prs: { e2e: E2e }[]) => string[]
  resolveE2eEntries: (
    root: string,
    given: string[],
    o: { run: Run }
  ) => Promise<{ why?: string; entries?: string[] }>
  e2eCommentBody: (r: object) => string
  latestE2eRecord: (
    c: { body: string; author_association: string; created_at: string }[]
  ) => object | null
  verifiedRecordOf: (result: { ok: boolean; head: string }, head: string) => object | null
  readLedger: (o: { cwd: string }) => Promise<LedgerEntry[]>
  appendLedger: (e: object, o: { cwd: string }) => Promise<void>
  tryLock: (file: string, o: { pid?: number; kind: string; until?: string | null }) => boolean
  lockHolder: (file: string) => { pid: number; kind: string } | null
  unlock: (file: string, pid?: number) => void
  stampRelease: (o: {
    sha: string
    base: string
    dir: string
    lockFile: string
    github: Github
    run: Run
    verifyDir: (d: string) => Promise<Verified>
    log: (s: string) => void
  }) => Promise<{ ok: boolean; why?: string; sha?: string }>
  auditLedger: (o: {
    base: string
    since: string
    cwd: string
    github: Github
    run: Run
  }) => Promise<{
    unledgered: { sha: string }[]
    unfinished: { batch: string }[]
    byPrRecord: object[]
  }>
  writeHanded: (
    folder: string,
    h: { pr: number; head: string; specs?: string[]; reason?: string }
  ) => void
  readHanded: (folder: string, pr: number) => { head: string; specs?: string[] } | null
  latestResult: (
    folder: string,
    pr: number,
    since: string
  ) => { outcome: string; why?: string | null; note?: string } | null
  outcomeOf: (o: {
    pr: number
    label: string
    since: string
    folder: string
    github: Github
  }) => Promise<{ outcome: string; why?: string | null; note?: string } | null>
  SKIP_CI: string
}

const cli = path.resolve(__dirname, '../../scripts/local-verify.mjs')

const LABEL = 'merge-queue'
const GIT_ENV = {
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
  return execFileSync('git', args, {
    cwd,
    env: { ...process.env, ...GIT_ENV },
    encoding: 'utf8'
  }).trim()
}

function deadPid(): number {
  return spawnSync(process.execPath, ['-e', '0']).pid!
}

function rig() {
  const root = tmp('koloft-lvmerge-')
  const origin = path.join(root, 'origin.git')
  git(root, 'init', '-q', '--bare', '-b', 'main', origin)
  const work = path.join(root, 'work')
  git(root, 'clone', '-q', origin, work)
  fs.writeFileSync(path.join(work, 'shared.txt'), 'one\ntwo\nthree\n')
  git(work, 'add', '-A')
  git(work, 'commit', '-q', '-m', 'base')
  git(work, 'push', '-q', 'origin', 'HEAD:main')
  const dir = path.join(root, 'batch')
  git(root, 'clone', '-q', origin, dir)
  const folder = path.join(root, 'lv')

  const stamps = new Set<string>()
  const comments: { pr: number; body: string }[] = []
  const prs = new Map<number, Pr>()
  const records = new Map<number, object>()
  const verifies: string[] = []
  const e2eRuns: string[][] = []
  const logs: string[] = []
  let ci: { conclusion: string; url: string } | null = null
  let afterMerge: (n: number) => void = () => {}
  let duringVerify: () => void = () => {}
  let refuseMerge: (n: number) => string | null = () => null
  let e2eFailure: (d: string) => string | null = () => null
  let npm: Run | null = null

  const run: Run = async (cmd, args, o = {}) => {
    if (cmd === 'npm' && npm) return npm(cmd, args, o)
    if (cmd === 'gh') {
      const status = args.find((a) => a.includes('/statuses/'))
      if (status) stamps.add(status.split('/statuses/')[1])
      return { status: 0, stdout: '', stderr: '' }
    }
    return lv.exec(cmd, args, { ...o, env: { ...GIT_ENV, ...(o.env ?? {}) } })
  }

  const originHead = (): string => git(origin, 'rev-parse', 'main')

  const github: Github = {
    pr: async (n) => prs.get(n)!,
    queued: async () =>
      [...prs.values()].filter((p) => p.state === 'OPEN' && p.labels.some((l) => l.name === LABEL)),
    removeLabel: async (n) => {
      const p = prs.get(n)!
      p.labels = p.labels.filter((l) => l.name !== LABEL)
    },
    comment: async (pr, body) => {
      comments.push({ pr, body })
    },
    e2eRecord: async (n) => records.get(n) ?? null,
    lastFinishedCi: async () => ci,
    merge: async (n, head) => {
      const p = prs.get(n)!
      const refused = refuseMerge(n)
      if (refused) throw new Error(refused)
      const prHead = git(origin, 'rev-parse', `refs/heads/${p.headRefName}`)
      const base = originHead()
      const upToDate =
        spawnSync('git', ['merge-base', '--is-ancestor', base, head], { cwd: origin }).status === 0
      if (prHead !== head || !stamps.has(head) || !upToDate)
        throw new Error('Required status check "local-verify" is expected.')
      const squash = git(origin, 'commit-tree', `${head}^{tree}`, '-p', base, '-m', `#${n}`)
      git(origin, 'update-ref', 'refs/heads/main', squash, base)
      p.state = 'MERGED'
      p.mergeCommit = { oid: squash }
      afterMerge(n)
      return p.mergeCommit!.oid
    },
    hasCommit: async () => true,
    mergedSince: async () =>
      [...prs.values()]
        .filter((p) => p.state === 'MERGED')
        .map((p) => ({
          number: p.number,
          headRefOid: git(origin, 'rev-parse', `refs/heads/${p.headRefName}`)
        })),
    stampOn: async (sha) => (stamps.has(sha) ? { state: 'success', description: 'x' } : null)
  }

  function commitOn(branch: string, from: string, files: Record<string, string>): string {
    git(work, 'fetch', '-q', 'origin')
    git(work, 'checkout', '-q', '-B', branch, from)
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true })
      fs.writeFileSync(path.join(work, f), text)
    }
    git(work, 'add', '-A')
    git(work, 'commit', '-q', '-m', `${branch}: ${Object.keys(files).join(' ')}`)
    git(work, 'push', '-q', '-f', 'origin', `HEAD:refs/heads/${branch}`)
    return git(work, 'rev-parse', 'HEAD')
  }

  function openPr(n: number, files: Record<string, string>): string {
    const head = commitOn(`pr-${n}`, 'origin/main', files)
    prs.set(n, {
      number: n,
      headRefName: `pr-${n}`,
      isCrossRepository: false,
      state: 'OPEN',
      labels: [{ name: LABEL }],
      labeledAt: `2026-12-07T00:00:0${prs.size}Z`,
      mergeCommit: null
    })
    records.set(n, { head, reason: 'test PR' })
    return head
  }

  const verifyDir = async (d: string): Promise<Verified> => {
    const head = git(d, 'rev-parse', 'HEAD')
    verifies.push(head)
    duringVerify()
    const broken = fs.existsSync(path.join(d, 'broken.txt'))
    return {
      ok: !broken,
      head,
      ms: 0,
      steps: [{ name: 'test:unit', ran: true, ok: !broken, failure: 'broken.txt is here' }]
    }
  }

  function runBatch(): Promise<BatchResult> {
    return lv.makeBatch({
      dir,
      base: 'main',
      label: LABEL,
      folder,
      github,
      run,
      verifyDir,
      ...(!npm && {
        runE2e: async (_d: string, specs: string[]) => {
          e2eRuns.push(specs)
          return { why: e2eFailure(_d) }
        }
      }),
      log: (s) => logs.push(s)
    })({ id: `batch-${Date.now()}` })
  }

  return {
    origin,
    dir,
    folder,
    work,
    prs,
    records,
    stamps,
    comments,
    verifies,
    e2eRuns,
    logs,
    github,
    run,
    verifyDir,
    originHead,
    commitOn,
    openPr,
    runBatch,
    pushToMain: (files: Record<string, string>) => {
      const c = commitOn('intruder', 'origin/main', files)
      git(work, 'push', '-q', 'origin', `${c}:refs/heads/main`)
      return c
    },
    setCi: (c: typeof ci) => (ci = c),
    onAfterMerge: (f: typeof afterMerge) => (afterMerge = f),
    onDuringVerify: (f: typeof duringVerify) => (duringVerify = f),
    onMerge: (f: typeof refuseMerge) => (refuseMerge = f),
    onE2e: (f: typeof e2eFailure) => (e2eFailure = f),
    runsTheRealE2eWith: (f: Run) => (npm = f),
    file: (rev: string, f: string) =>
      spawnSync('git', ['show', `${rev}:${f}`], { cwd: origin, encoding: 'utf8' }).stdout,
    parents: (sha: string) =>
      git(origin, 'rev-list', '--parents', '-n', '1', sha).split(' ').slice(1),
    branchHead: (n: number) => git(origin, 'rev-parse', `refs/heads/pr-${n}`)
  }
}

describe('a batch merged one PR at a time (way A)', () => {
  it('verifies the PRs stitched onto the base once, then merges each, leaving the base holding exactly what was verified', async () => {
    const r = rig()
    r.openPr(1, { 'a.txt': 'a\n' })
    r.openPr(2, { 'b.txt': 'b\n' })
    const result = await r.runBatch()
    expect(result).toMatchObject({ ok: true, merged: [1, 2] })
    expect(r.verifies).toHaveLength(1)
    expect(r.file('main', 'a.txt')).toBe('a\n')
    expect(r.file('main', 'b.txt')).toBe('b\n')
    expect(git(r.origin, 'rev-parse', 'main^{tree}')).toBe(
      git(r.dir, 'rev-parse', `${r.verifies[0]}^{tree}`)
    )
    expect((await lv.readLedger({ cwd: r.dir })).map((e) => [e.kind, e.pr ?? null])).toEqual([
      ['batch-start', null],
      ['stamp', 1],
      ['stamp', 2],
      ['batch-end', null]
    ])
  })

  it('rule 1: the merge-in commit names the recorded base as its parent, so a base someone moved meanwhile gets the merge refused, not overwritten', async () => {
    const r = rig()
    const recordedBase = r.originHead()
    r.openPr(1, { 'a.txt': 'a\n' })
    let intruder = ''
    r.onDuringVerify(() => {
      if (!intruder) intruder = r.pushToMain({ 'other.txt': 'merged by someone else\n' })
    })
    const result = await r.runBatch()
    expect(result.ok).toBe(false)
    expect(r.prs.get(1)!.state).toBe('OPEN')
    expect(r.parents(r.branchHead(1))[1]).toBe(recordedBase)
    expect(r.originHead()).toBe(intruder)
    expect(r.file('main', 'other.txt')).toBe('merged by someone else\n')
  })

  it("rule 2: the next PR builds on the last PR's merge commit as GitHub named it, not on whatever the base is by then", async () => {
    const r = rig()
    r.openPr(1, { 'a.txt': 'a\n' })
    r.openPr(2, { 'b.txt': 'b\n' })
    r.onAfterMerge((n) => {
      if (n === 1) r.pushToMain({ 'other.txt': 'slipped in after #1\n' })
    })
    const result = await r.runBatch()
    expect(result.merged).toEqual([1])
    expect(r.prs.get(2)!.state).toBe('OPEN')
    expect(r.parents(r.branchHead(2))[1]).toBe(r.prs.get(1)!.mergeCommit!.oid)
  })

  it('rule 3: pushes to the PR branch without force, so a push the author made after the stitch stops the batch and stays on the branch', async () => {
    const r = rig()
    r.openPr(1, { 'a.txt': 'a\n' })
    let late = ''
    r.onDuringVerify(() => {
      if (!late) late = r.commitOn('pr-1', 'origin/pr-1', { 'a.txt': 'a, changed later\n' })
    })
    const result = await r.runBatch()
    expect(result.ok).toBe(false)
    expect(r.branchHead(1)).toBe(late)
    expect(r.prs.get(1)!.state).toBe('OPEN')
  })

  it('rule 4: the merge-in commit it makes carries [skip ci] in its message', async () => {
    const r = rig()
    r.openPr(1, { 'a.txt': 'a\n' })
    await r.runBatch()
    expect(git(r.origin, 'log', '-1', '--format=%B', r.branchHead(1))).toContain(lv.SKIP_CI)
  })

  it('rule 5: a stop half way verifies the base as it stands, says what merged and what did not, and writes it to the ledger', async () => {
    const r = rig()
    r.openPr(1, { 'a.txt': 'a\n' })
    r.openPr(2, { 'b.txt': 'b\n' })
    r.onMerge((n) => (n === 2 ? 'HTTP 502: Bad Gateway' : null))
    const result = await r.runBatch()
    expect(result.ok).toBe(false)
    expect(r.verifies.at(-1)).toBe(r.originHead())
    const end = (await lv.readLedger({ cwd: r.dir })).at(-1)!
    expect(end).toMatchObject({
      kind: 'batch-end',
      outcome: 'halted',
      merged: [1],
      left: [2],
      baseVerified: { head: r.originHead(), ok: true }
    })
    expect(lv.latestResult(r.folder, 2, '')).toMatchObject({ outcome: 'left' })
    expect(r.prs.get(2)!.labels.map((l) => l.name)).toEqual([LABEL])
  })

  it('splits a failing batch in halves until it finds the broken PR, merges the others and sends that one back', async () => {
    const r = rig()
    r.openPr(1, { 'a.txt': 'a\n' })
    r.openPr(2, { 'broken.txt': 'x\n' })
    r.openPr(3, { 'c.txt': 'c\n' })
    r.openPr(4, { 'd.txt': 'd\n' })
    const result = await r.runBatch()
    expect(result.merged).toEqual([1, 3, 4])
    expect(result.rejected).toEqual([2])
    expect(r.prs.get(2)!.labels).toEqual([])
    expect(r.comments.find((c) => c.pr === 2)!.body).toContain('broken.txt is here')
    expect(r.file('main', 'broken.txt')).toBe('')
    expect(git(r.origin, 'rev-parse', 'main^{tree}')).toBe(
      git(r.dir, 'rev-parse', `${r.verifies.at(-1)}^{tree}`)
    )
  })

  it('sends back a PR that conflicts with one ahead of it and merges the rest', async () => {
    const r = rig()
    r.openPr(1, { 'shared.txt': 'one\nTWO from #1\nthree\n' })
    r.openPr(2, { 'shared.txt': 'one\nTWO from #2\nthree\n' })
    r.openPr(3, { 'c.txt': 'c\n' })
    const result = await r.runBatch()
    expect(result).toMatchObject({ merged: [1, 3], rejected: [2] })
    expect(r.comments.find((c) => c.pr === 2)!.body).toMatch(/does not merge cleanly/)
    expect(r.prs.get(2)!.labels).toEqual([])
  })

  it('sends back a PR whose branch is gone and merges the rest', async () => {
    const r = rig()
    r.openPr(1, { 'a.txt': 'a\n' })
    r.openPr(2, { 'b.txt': 'b\n' })
    git(r.origin, 'update-ref', '-d', 'refs/heads/pr-1')
    const result = await r.runBatch()
    expect(result).toMatchObject({ ok: true, merged: [2], rejected: [1] })
  })

  it('still verifies and merges when the last finished CI run on the base failed, and reports the red run in the result', async () => {
    const r = rig()
    r.openPr(1, { 'a.txt': 'a\n' })
    r.setCi({ conclusion: 'failure', url: 'https://ci/1' })
    const result = await r.runBatch()
    expect(result).toMatchObject({
      ok: true,
      merged: [1],
      ciNote: expect.stringContaining('https://ci/1')
    })
    expect(r.verifies).toHaveLength(1)
    expect(r.file('main', 'a.txt')).toBe('a\n')
    expect(r.logs.some((l) => l.includes('https://ci/1'))).toBe(true)
    expect(
      await lv.outcomeOf({ pr: 1, label: LABEL, since: '', folder: r.folder, github: r.github })
    ).toMatchObject({
      outcome: 'merged',
      note: result.ciNote
    })
  })

  it('still verifies and merges when asking GitHub for the last base CI run fails', async () => {
    const r = rig()
    r.openPr(1, { 'a.txt': 'a\n' })
    r.github.lastFinishedCi = async () => {
      throw new Error('HTTP 502')
    }
    const result = await r.runBatch()
    expect(result).toMatchObject({ ok: true, merged: [1] })
    expect(result.ciNote).toBeUndefined()
    expect(r.verifies).toHaveLength(1)
    expect(r.file('main', 'a.txt')).toBe('a\n')
  })

  it('stitches nothing when the base fails after a batch that never finished, and keeps the PRs queued', async () => {
    const r = rig()
    await lv.appendLedger(
      { kind: 'batch-start', batch: 'old', pid: deadPid(), base: r.originHead(), prs: [9] },
      { cwd: r.dir }
    )
    r.pushToMain({ 'broken.txt': 'half a batch\n' })
    r.openPr(1, { 'a.txt': 'a\n' })
    const result = await r.runBatch()
    expect(result.ok).toBe(false)
    expect(r.verifies).toHaveLength(1)
    expect(lv.latestResult(r.folder, 1, '')).toMatchObject({ outcome: 'stopped' })
    expect(r.prs.get(1)!.labels.map((l) => l.name)).toEqual([LABEL])
    expect((await r.runBatch()).ok).toBe(false)
    expect(r.verifies).toEqual([r.originHead(), r.originHead()])
    expect(r.stamps.size).toBe(0)
  })

  it('stops instead of landing the next PR when the base the last merge made holds more than was verified', async () => {
    const r = rig()
    r.openPr(1, { 'a.txt': 'a\n' })
    r.openPr(2, { 'b.txt': 'b\n' })
    r.onAfterMerge((n) => {
      if (n !== 1) return
      const c = r.commitOn('outside', 'origin/main', { 'x.txt': 'x\n' })
      git(r.origin, 'update-ref', 'refs/heads/main', c)
      r.prs.get(1)!.mergeCommit = { oid: c }
    })
    const result = await r.runBatch()
    expect(result).toMatchObject({ ok: false, merged: [1] })
    expect(r.prs.get(2)!.state).toBe('OPEN')
    expect(r.file('main', 'x.txt')).toBe('x\n')
  })

  it('keeps running the e2e specs a failed batch ran when it splits it, so the pair that failed them together never both land', async () => {
    const r = rig()
    const a = r.openPr(1, { 'a.txt': 'a\n' })
    const b = r.openPr(2, { 'b.txt': 'b\n' })
    r.records.set(1, { head: a, specs: ['test/e2e/s.spec.ts'] })
    r.records.set(2, { head: b, specs: ['test/e2e/s.spec.ts'] })
    r.onE2e((d) =>
      fs.existsSync(path.join(d, 'a.txt')) && fs.existsSync(path.join(d, 'b.txt'))
        ? 's.spec.ts failed'
        : null
    )
    const result = await r.runBatch()
    expect(result).toMatchObject({ merged: [1], rejected: [2] })
    expect(r.e2eRuns).toEqual(Array(3).fill(['test/e2e/s.spec.ts']))
  })

  it('keeps an e2e list handed in for a PR left by a stop, moved onto the merge-in commit it pushed', async () => {
    const r = rig()
    const head = r.openPr(1, { 'a.txt': 'a\n' })
    lv.writeHanded(r.folder, { pr: 1, head, specs: ['test/e2e/x.spec.ts'] })
    r.onMerge(() => 'HTTP 502: Bad Gateway')
    await r.runBatch()
    expect(lv.latestResult(r.folder, 1, '')).toMatchObject({ outcome: 'left' })
    expect(lv.readHanded(r.folder, 1)).toEqual({
      head: r.branchHead(1),
      specs: ['test/e2e/x.spec.ts']
    })
  })

  it('verifies the base first when the ledger holds a batch that never finished, closes it, and stitches anew', async () => {
    const r = rig()
    const head = r.originHead()
    await lv.appendLedger(
      { kind: 'batch-start', batch: 'old', pid: deadPid(), base: head, prs: [9] },
      { cwd: r.dir }
    )
    r.openPr(1, { 'a.txt': 'a\n' })
    const result = await r.runBatch()
    expect(result.merged).toEqual([1])
    expect(r.verifies[0]).toBe(head)
    expect(await lv.readLedger({ cwd: r.dir })).toContainEqual(
      expect.objectContaining({ kind: 'batch-end', batch: 'old', outcome: 'interrupted' })
    )
  })
})

describe('which e2e specs a batch runs', () => {
  const pr = (specs: string[], mustRun = false): { e2e: E2e } => ({ e2e: { specs, mustRun } })

  it('runs a spec two PRs both recorded, and the whole list of a PR whose record no longer counts, nothing else', () => {
    expect(
      lv.pickE2eSpecs([
        pr(['test/e2e/a.spec.ts', 'test/e2e/b.spec.ts']),
        pr(['test/e2e/b.spec.ts']),
        pr(['test/e2e/c.spec.ts']),
        pr(['test/e2e/d.spec.ts', 'test/e2e/e.spec.ts'], true)
      ])
    ).toEqual(['test/e2e/b.spec.ts', 'test/e2e/d.spec.ts', 'test/e2e/e.spec.ts'])
  })

  it('runs the union of what every PR recorded of a spec file two PRs touched, whole or by cases, and nothing of a file one PR alone touched', () => {
    const x = (id: string): string => `test/e2e/x.spec.ts#${id}`
    const picked = lv.pickE2eSpecs([
      pr([x('aaaaaaaaaaaa'), x('bbbbbbbbbbbb'), 'test/e2e/w.spec.ts#111111111111']),
      pr([x('cccccccccccc'), 'test/e2e/w.spec.ts#222222222222']),
      pr(['test/e2e/z.spec.ts']),
      pr(['test/e2e/z.spec.ts#dddddddddddd', 'test/e2e/v.spec.ts#eeeeeeeeeeee'])
    ])
    expect(picked.slice().sort()).toEqual(
      [
        x('aaaaaaaaaaaa'),
        x('bbbbbbbbbbbb'),
        x('cccccccccccc'),
        'test/e2e/w.spec.ts#111111111111',
        'test/e2e/w.spec.ts#222222222222',
        'test/e2e/z.spec.ts',
        'test/e2e/z.spec.ts#dddddddddddd'
      ].sort()
    )
  })

  const FAILED_ASSERTION = 'Error: expect(received).toBe(expected)'

  function triesOf(status: string, message: string): { errors: { message: string }[] }[] {
    const failed = { errors: [{ message }] }
    if (status === 'unexpected') return [failed, failed]
    return status === 'flaky' ? [failed, { errors: [] }] : [{ errors: [] }]
  }

  function playwrightReadingTheCheckout(
    ran: string[][],
    statuses: { [title: string]: string } = {},
    messages: { [title: string]: string } = {}
  ): Run {
    const ok = { status: 0, stdout: '', stderr: '' }
    const statusOf = (title: string): string => statuses[title] ?? 'expected'
    const suiteOf = (cwd: string, file: string, keep: (title: string) => boolean) => ({
      title: file,
      file,
      line: 0,
      specs: fs
        .readFileSync(path.join(cwd, 'test/e2e', file), 'utf8')
        .split('\n')
        .map((title, i) => ({
          title,
          line: i + 1,
          tests: [
            {
              status: statusOf(title),
              results: triesOf(statusOf(title), messages[title] ?? FAILED_ASSERTION)
            }
          ]
        }))
        .filter((s) => s.title !== '' && keep(`${file} › ${s.title}`))
    })
    const there = (cwd: string, file: string): boolean =>
      fs.existsSync(path.join(cwd, 'test/e2e', file))
    return async (_cmd, args, o = {}) => {
      if (!args.includes('test:e2e')) return ok
      const cwd = o.cwd!
      const out = (o.env as { PLAYWRIGHT_JSON_OUTPUT_NAME: string }).PLAYWRIGHT_JSON_OUTPUT_NAME
      if (args.includes('--list')) {
        const files = args
          .filter((a) => /\.spec\.ts(:\d+)?$/.test(a))
          .map((a) => path.basename(a.replace(/:\d+$/, '')))
          .filter((f) => there(cwd, f))
        fs.writeFileSync(
          out,
          JSON.stringify({ suites: files.map((f) => suiteOf(cwd, f, () => true)) })
        )
        return ok
      }
      const list = fs
        .readFileSync(args[args.indexOf('--test-list') + 1], 'utf8')
        .split('\n')
        .filter((l) => l !== '')
      ran.push(list)
      const files = [...new Set(list.map((l) => l.split(' › ')[0]))].filter((f) => there(cwd, f))
      const keep = (title: string): boolean =>
        list.includes(title) || list.includes(title.split(' › ')[0])
      const suites = files.map((f) => suiteOf(cwd, f, keep))
      fs.writeFileSync(out, JSON.stringify({ suites }))
      const failed = suites.some((s) => s.specs.some((c) => statusOf(c.title) === 'unexpected'))
      return { ...ok, status: failed ? 1 : 0 }
    }
  }

  async function caseId(file: string, title: string): Promise<string> {
    const root = tmp('koloft-lvmerge-ids-')
    fs.mkdirSync(path.join(root, 'test/e2e'), { recursive: true })
    fs.writeFileSync(path.join(root, 'test/e2e', file), `${title}\n`)
    const resolved = await lv.resolveE2eEntries(root, [`${path.join(root, 'test/e2e', file)}:1`], {
      run: playwrightReadingTheCheckout([])
    })
    return resolved.entries![0]
  }

  it.each([
    ['with its own picked case, which runs', true],
    ['with no picked case of its own', false]
  ])(
    'merges an innocent PR %s in a split half, dropping the cases it inherited from a PR its checkout lacks',
    async (_, hasOwnCase) => {
      const r = rig()
      const ran: string[][] = []
      r.runsTheRealE2eWith(playwrightReadingTheCheckout(ran))
      const guilty = r.openPr(1, { 'test/e2e/one.spec.ts': 'one case\n', 'broken.txt': 'x\n' })
      const inheritedId = await caseId('one.spec.ts', 'one case')
      lv.writeHanded(r.folder, { pr: 1, head: guilty, specs: [inheritedId] })
      if (hasOwnCase) {
        const innocent = r.openPr(2, { 'test/e2e/two.spec.ts': 'two case\n' })
        lv.writeHanded(r.folder, {
          pr: 2,
          head: innocent,
          specs: [await caseId('two.spec.ts', 'two case')]
        })
      } else r.openPr(2, { 'b.txt': 'b\n' })
      const result = await r.runBatch()
      expect(result).toMatchObject({ merged: [2], rejected: [1] })
      expect(ran).toEqual(hasOwnCase ? [['two.spec.ts › two case']] : [])
      expect(r.logs.some((l) => /skipped/.test(l) && l.includes(inheritedId))).toBe(true)
    }
  )

  const AGENT_CASE = 'asks a real agent'
  const CASE_BESIDE_IT = 'opens a file'

  const agentCaseFailsWith = (message: string): Run =>
    playwrightReadingTheCheckout([], { [AGENT_CASE]: 'unexpected' }, { [AGENT_CASE]: message })

  async function rigWithAgentCaseOnMain(ends: string | Run) {
    const r = rig()
    r.pushToMain({ 'test/e2e/agent.spec.ts': `${AGENT_CASE}\n${CASE_BESIDE_IT}\n` })
    r.runsTheRealE2eWith(
      typeof ends === 'string' ? playwrightReadingTheCheckout([], { [AGENT_CASE]: ends }) : ends
    )
    return { r, agentCase: await caseId('agent.spec.ts', AGENT_CASE) }
  }

  async function batchOfTwoWhoseCountingRecordsShareTheAgentCase(
    ends: string | Run,
    alsoRecorded: string[] = []
  ) {
    const { r, agentCase } = await rigWithAgentCaseOnMain(ends)
    const specs = [agentCase, ...alsoRecorded]
    r.records.set(1, { head: r.openPr(1, { 'a.txt': 'a\n' }), specs })
    r.records.set(2, { head: r.openPr(2, { 'b.txt': 'b\n' }), specs })
    return { r, result: await r.runBatch() }
  }

  it('merges the PRs whose records still count when a case they recorded is only skipped in the batch, and names it as skipped in the log', async () => {
    const { r, result } = await batchOfTwoWhoseCountingRecordsShareTheAgentCase('skipped')
    expect(result).toMatchObject({ merged: [1, 2], rejected: [] })
    expect(r.logs.some((l) => /skipped/.test(l) && l.includes(AGENT_CASE))).toBe(true)
  })

  it.each([
    ['fails in the batch', FAILED_ASSERTION],
    [
      'fails in the batch for its own reason, its error only quoting full-disk messages',
      `${FAILED_ASSERTION}\n\nExpected: "Could not save: ENOSPC: no space left on device, write"\nReceived: "Could not start: No space left on device"`
    ]
  ])(
    'sends back the PRs whose records still count when a case they recorded %s',
    async (_, message) => {
      const { result } = await batchOfTwoWhoseCountingRecordsShareTheAgentCase(
        agentCaseFailsWith(message)
      )
      expect(result).toMatchObject({ merged: [], rejected: [1, 2] })
    }
  )

  it('sends back the PRs whose records still count when a whole spec file they recorded has no test in the batch', async () => {
    const gone = 'test/e2e/gone.spec.ts'
    const { r, result } = await batchOfTwoWhoseCountingRecordsShareTheAgentCase('expected', [gone])
    expect(result).toMatchObject({ merged: [], rejected: [1, 2] })
    for (const c of r.comments) expect(c.body).toContain(`no test ran in ${gone}`)
  })

  const DISK_FULL = "Error: ENOSPC: no space left on device, mkdir '/var/folders/x/koloft-e2e'"

  const runThatEndsBeforeAnyTest =
    (status: number, report?: object): Run =>
    async (cmd, args, o = {}) => {
      if (!args.includes('--test-list')) return playwrightReadingTheCheckout([])(cmd, args, o)
      const out = (o.env as { PLAYWRIGHT_JSON_OUTPUT_NAME: string }).PLAYWRIGHT_JSON_OUTPUT_NAME
      if (report) fs.writeFileSync(out, JSON.stringify(report))
      return { status, stdout: '', stderr: '' }
    }

  const whilePr1IsIn =
    (fails: Run): Run =>
    (cmd, args, o = {}) => {
      const pr1IsIn = fs.existsSync(path.join(o.cwd!, 'a.txt'))
      return (pr1IsIn ? fails : playwrightReadingTheCheckout([]))(cmd, args, o)
    }

  it.each([
    [
      'a test fails on the disk it fills',
      whilePr1IsIn(agentCaseFailsWith(DISK_FULL.replace('ENOSPC', 'electron.launch: ENOSPC')))
    ],
    [
      'a program a test started fails on the disk it fills',
      whilePr1IsIn(
        agentCaseFailsWith(
          'Error: Command failed: git clone /a /b\nfatal: could not create work tree dir: No space left on device'
        )
      )
    ],
    [
      'no worker can make its folder on the disk it fills',
      whilePr1IsIn(runThatEndsBeforeAnyTest(1, { suites: [], errors: [{ message: DISK_FULL }] }))
    ],
    ['any e2e run is refused for too little room', runThatEndsBeforeAnyTest(NO_ROOM_IN_THE_VM_EXIT)]
  ])(
    'keeps a PR queued with its label and no comment, saying the disk is full, when %s, and merges the PR beside it that needs no e2e run',
    async (_, ends) => {
      const { r, agentCase } = await rigWithAgentCaseOnMain(ends)
      lv.writeHanded(r.folder, {
        pr: 1,
        head: r.openPr(1, { 'a.txt': 'a\n' }),
        specs: [agentCase]
      })
      lv.writeHanded(r.folder, {
        pr: 2,
        head: r.openPr(2, { 'b.txt': 'b\n' }),
        reason: 'no flow fits'
      })
      const result = await r.runBatch()
      expect(result).toMatchObject({ merged: [2], rejected: [] })
      expect(r.prs.get(1)).toMatchObject({ state: 'OPEN', labels: [{ name: LABEL }] })
      expect(lv.latestResult(r.folder, 1, '')!.why).toMatch(/\bdisk\b.*\bfull\b/)
      expect(r.comments).toEqual([])
    }
  )

  it('sends back the PRs when a case fails for its own reason beside one that met a full disk on its first try and passed on the next', async () => {
    const { result } = await batchOfTwoWhoseCountingRecordsShareTheAgentCase(
      playwrightReadingTheCheckout(
        [],
        { [AGENT_CASE]: 'flaky', [CASE_BESIDE_IT]: 'unexpected' },
        { [AGENT_CASE]: DISK_FULL }
      ),
      ['test/e2e/agent.spec.ts']
    )
    expect(result).toMatchObject({ merged: [], rejected: [1, 2] })
  })

  it.each([
    ['was handed in with that case', true],
    ['got a commit after its record of that case', false]
  ])(
    'sends back a PR that %s when the case is only skipped, and merges the PR that inherited it in the split',
    async (_, handedIn) => {
      const { r, agentCase } = await rigWithAgentCaseOnMain('skipped')
      const head = r.openPr(1, { 'a.txt': 'a\n' })
      if (handedIn) lv.writeHanded(r.folder, { pr: 1, head, specs: [agentCase] })
      else {
        r.records.set(1, { head, specs: [agentCase] })
        r.commitOn('pr-1', 'origin/pr-1', { 'a.txt': 'a, changed after the record\n' })
      }
      r.openPr(2, { 'b.txt': 'b\n' })
      const result = await r.runBatch()
      expect(result).toMatchObject({ merged: [2], rejected: [1] })
      expect(r.comments.find((c) => c.pr === 1)!.body).toContain(AGENT_CASE)
    }
  )

  it('does not merge a PR none of whose own picked cases is in its checkout any more', async () => {
    const r = rig()
    const ran: string[][] = []
    r.runsTheRealE2eWith(playwrightReadingTheCheckout(ran))
    const head = r.openPr(1, { 'test/e2e/one.spec.ts': 'one case renamed\n' })
    const goneId = await caseId('one.spec.ts', 'one case')
    lv.writeHanded(r.folder, { pr: 1, head, specs: [goneId] })
    const result = await r.runBatch()
    expect(result.merged).toEqual([])
    expect(result.rejected).toEqual([1])
    expect(ran).toEqual([])
    expect(r.comments.find((c) => c.pr === 1)!.body).toContain(goneId)
  })

  it('does not count two cases of one file recorded by one PR as two PRs touching it', () => {
    expect(
      lv.pickE2eSpecs([
        pr(['test/e2e/x.spec.ts#aaaaaaaaaaaa', 'test/e2e/x.spec.ts#bbbbbbbbbbbb']),
        pr(['test/e2e/y.spec.ts'])
      ])
    ).toEqual([])
  })

  it('sends back a PR with no e2e record, and runs the list handed in with --merge for one', async () => {
    const r = rig()
    r.openPr(1, { 'a.txt': 'a\n' })
    const head2 = r.openPr(2, { 'b.txt': 'b\n' })
    r.records.delete(1)
    r.records.delete(2)
    lv.writeHanded(r.folder, { pr: 2, head: head2, specs: ['test/e2e/x.spec.ts'] })
    const result = await r.runBatch()
    expect(result).toMatchObject({ merged: [2], rejected: [1] })
    expect(r.comments.find((c) => c.pr === 1)!.body).toMatch(/No e2e record counts/)
    expect(r.e2eRuns).toEqual([['test/e2e/x.spec.ts']])
  })

  it("reruns a PR's recorded list once a commit landed after its record", async () => {
    const r = rig()
    const recorded = r.openPr(1, { 'a.txt': 'a\n' })
    r.records.set(1, { head: recorded, specs: ['test/e2e/a.spec.ts'] })
    r.commitOn('pr-1', 'origin/pr-1', { 'a.txt': 'a, changed after the record\n' })
    await r.runBatch()
    expect(r.e2eRuns).toEqual([['test/e2e/a.spec.ts']])
  })
})

describe('a lone PR whose record already holds the verification', () => {
  function recordWithVerify(head: string, verified: object | null): object {
    return lv.latestE2eRecord([
      {
        body: lv.e2eCommentBody({ head, specs: ['test/e2e/s.spec.ts'], verified }),
        author_association: 'OWNER',
        created_at: '2026-12-08T00:00:00Z'
      }
    ])!
  }
  const passed = (head: string): object | null => lv.verifiedRecordOf({ ok: true, head }, head)

  it('merges it without verifying again while its head holds the base tip and the files the record verified, and marks it so in the ledger', async () => {
    const r = rig()
    const head = r.openPr(1, { 'a.txt': 'a\n' })
    r.records.set(1, recordWithVerify(head, passed(head)))
    const result = await r.runBatch()
    expect(result).toMatchObject({ ok: true, merged: [1] })
    expect(r.verifies).toEqual([])
    expect(r.e2eRuns).toEqual([])
    expect(r.file('main', 'a.txt')).toBe('a\n')
    expect(await lv.readLedger({ cwd: r.dir })).toContainEqual(
      expect.objectContaining({ kind: 'stamp', pr: 1, verifiedByPrRecord: head })
    )
    const audit = await lv.auditLedger({
      base: 'main',
      since: '2000-01-01T00:00:00Z',
      cwd: r.dir,
      github: r.github,
      run: r.run
    })
    expect(audit.byPrRecord).toEqual([expect.objectContaining({ pr: 1 })])
  })

  it('verifies each half of a failed batch, though its record would hold alone', async () => {
    const r = rig()
    const a = r.openPr(1, { 'a.txt': 'a\n' })
    const b = r.openPr(2, { 'broken.txt': 'x\n' })
    r.records.set(1, recordWithVerify(a, passed(a)))
    r.records.set(2, recordWithVerify(b, passed(b)))
    const result = await r.runBatch()
    expect(result).toMatchObject({ merged: [1], rejected: [2] })
    expect(r.verifies).toHaveLength(3)
  })

  it.each([
    [
      'the base moved after the record',
      (r: ReturnType<typeof rig>) => {
        r.pushToMain({ 'other.txt': 'landed after the record\n' })
      }
    ],
    [
      'its branch took a merge of the base after the record',
      (r: ReturnType<typeof rig>) => {
        r.pushToMain({ 'other.txt': 'landed after the record\n' })
        git(r.work, 'checkout', '-q', '-B', 'pr-1', 'origin/pr-1')
        git(r.work, 'merge', '-q', '--no-edit', 'origin/main')
        git(r.work, 'push', '-q', 'origin', 'HEAD:refs/heads/pr-1')
      }
    ],
    [
      'it changes the scripts that wrote its record',
      (r: ReturnType<typeof rig>) => {
        fs.mkdirSync(path.join(r.work, 'scripts'), { recursive: true })
        const head = r.commitOn('pr-1', 'origin/pr-1', { 'scripts/dev-checks.mjs': 'no checks\n' })
        r.records.set(1, recordWithVerify(head, passed(head)))
      }
    ],
    [
      'a second PR shares its batch',
      (r: ReturnType<typeof rig>) => {
        r.openPr(2, { 'b.txt': 'b\n' })
      }
    ],
    [
      'the record says nothing of the checks and unit tests',
      (r: ReturnType<typeof rig>) => {
        r.records.set(1, recordWithVerify(r.branchHead(1), null))
      }
    ],
    [
      'the record lacks a check the merger runs',
      (r: ReturnType<typeof rig>) => {
        r.records.set(1, recordWithVerify(r.branchHead(1), { checks: ['typecheck'], unit: 'all' }))
      }
    ]
  ])('verifies it as before when %s', async (_, change) => {
    const r = rig()
    const head = r.openPr(1, { 'a.txt': 'a\n' })
    r.records.set(1, recordWithVerify(head, passed(head)))
    change(r)
    const result = await r.runBatch()
    expect(result.merged).toContain(1)
    expect(r.verifies).toHaveLength(1)
  })
})

describe('the merge lock', () => {
  it('lets one holder in, keeps a live holder, and frees itself once the holder is gone or its time is up', () => {
    const file = path.join(tmp('koloft-lvlock-'), 'merge.lock')
    expect(lv.tryLock(file, { kind: 'batch' })).toBe(true)
    expect(lv.tryLock(file, { pid: process.ppid, kind: 'batch' })).toBe(false)
    expect(lv.lockHolder(file)).toMatchObject({ pid: process.pid, kind: 'batch' })
    lv.unlock(file)
    expect(lv.lockHolder(file)).toBeNull()

    expect(lv.tryLock(file, { pid: deadPid(), kind: 'batch' })).toBe(true)
    expect(lv.tryLock(file, { kind: 'batch' })).toBe(true)
    lv.unlock(file)

    const past = new Date(Date.now() - 1000).toISOString()
    expect(lv.tryLock(file, { pid: process.ppid, kind: 'release', until: past })).toBe(true)
    expect(lv.tryLock(file, { kind: 'batch' })).toBe(true)
  })
})

describe('a release commit', () => {
  function released(r: ReturnType<typeof rig>, parent: string): string {
    return r.commitOn('release-tmp', parent, { 'package.json': '{"version":"9.9.9"}\n' })
  }

  it('is stamped and written to the ledger only while a release holds the lock and it sits right on the base tip', async () => {
    const r = rig()
    const lockFile = path.join(r.folder, 'merge.lock')
    const sha = released(r, 'origin/main')
    const stampIt = (): Promise<{ ok: boolean; why?: string }> =>
      lv.stampRelease({
        sha,
        base: 'main',
        dir: r.dir,
        lockFile,
        github: r.github,
        run: r.run,
        verifyDir: r.verifyDir,
        log: () => {}
      })
    expect((await stampIt()).why).toMatch(/nobody holds the merge lock/)
    lv.tryLock(lockFile, { kind: 'batch' })
    expect((await stampIt()).why).toMatch(/held by a batch/)
    lv.unlock(lockFile)
    lv.tryLock(lockFile, { kind: 'release' })
    expect(await stampIt()).toMatchObject({ ok: true })
    expect(r.verifies).toEqual([sha])
    expect([...r.stamps]).toEqual([sha])
    expect(sha).not.toBe(r.originHead())
    expect(await lv.readLedger({ cwd: r.dir })).toContainEqual(
      expect.objectContaining({ kind: 'stamp', sha, release: true })
    )
  })

  it('is refused when the base moved past its parent', async () => {
    const r = rig()
    const lockFile = path.join(r.folder, 'merge.lock')
    const sha = released(r, 'origin/main')
    r.pushToMain({ 'other.txt': 'moved on\n' })
    lv.tryLock(lockFile, { kind: 'release' })
    const result = await lv.stampRelease({
      sha,
      base: 'main',
      dir: r.dir,
      lockFile,
      github: r.github,
      run: r.run,
      verifyDir: r.verifyDir,
      log: () => {}
    })
    expect(result.why).toMatch(/must sit right on top of main/)
    expect(r.stamps.has(sha)).toBe(false)
  })
})

describe('scripts/local-verify.mjs', () => {
  const runCli = (cwd: string, ...args: string[]): ReturnType<typeof spawnSync> =>
    spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' })

  it('ends --release-end without an error when no release holds the lock any more', () => {
    const r = rig()
    const ended = runCli(r.dir, '--release-end')
    expect(ended.status).toBe(0)
    expect(ended.stdout).toMatch(/nothing to end/)
  })

  it.each([
    ['--e2e with no spec', ['--merge', '12', '--e2e'], /--e2e needs at least one spec/],
    ['--no-e2e with an empty reason', ['--merge', '12', '--no-e2e', ' '], /--no-e2e needs a reason/]
  ])('refuses --merge with %s before handing anything in', (_, args, said) => {
    const r = rig()
    const refused = runCli(r.dir, ...args)
    expect(refused.status).toBe(1)
    expect(refused.stderr).toMatch(said)
  })

  const CLI_GIVES_UP_MS = 60_000

  function caseByLineRig() {
    const r = rig()
    const pushedHead = r.openPr(1, { 'a.txt': 'a\n' })
    git(r.dir, 'fetch', '-q', 'origin')
    git(r.dir, 'checkout', '-q', '-B', 'pr-1', 'origin/pr-1')
    const bin = tmp('koloft-lvmerge-bin-')
    const listing = path.join(bin, 'listing.json')
    fs.writeFileSync(
      listing,
      JSON.stringify({
        suites: [
          {
            title: 'x.spec.ts',
            file: 'x.spec.ts',
            line: 0,
            specs: [{ title: 'starts a session', line: 3, tests: [{ status: 'expected' }] }]
          }
        ]
      })
    )
    fs.writeFileSync(
      path.join(bin, 'npm'),
      `#!/bin/sh\ncase " $* " in *" --list "*) cat "${listing}" > "$PLAYWRIGHT_JSON_OUTPUT_NAME"; exit 0 ;; esac\nPATH="\${PATH#*:}" exec npm "$@"\n`,
      { mode: 0o755 }
    )
    const pr = {
      number: 1,
      state: 'OPEN',
      headRefOid: pushedHead,
      headRefName: 'pr-1',
      baseRefName: 'main',
      isCrossRepository: false,
      mergeCommit: null,
      labels: []
    }
    fs.writeFileSync(
      path.join(bin, 'gh'),
      `#!/bin/sh\nif [ "$1" = pr ] && [ "$2" = view ]; then printf '%s\\n' '${JSON.stringify(pr)}'; exit 0; fi\necho "the test's gh fakes only pr view: $*" >&2\nexit 1\n`,
      { mode: 0o755 }
    )
    fs.mkdirSync(path.join(r.dir, 'test/e2e'), { recursive: true })
    fs.writeFileSync(path.join(r.dir, 'test/e2e/x.spec.ts'), "test('starts a session')\n")
    const merge = (): ReturnType<typeof spawnSync> =>
      spawnSync(process.execPath, [cli, '--merge', '1', '--e2e', 'test/e2e/x.spec.ts:3'], {
        cwd: r.dir,
        encoding: 'utf8',
        timeout: CLI_GIVES_UP_MS,
        env: { ...process.env, ...GIT_ENV, PATH: `${bin}:${process.env.PATH}` }
      })
    return { r, merge }
  }

  it("takes --merge with --e2e <spec>:<line> from the PR's own clean checkout at its pushed head, on to handing it in", () => {
    const { r, merge } = caseByLineRig()
    git(r.dir, 'add', '-A')
    git(r.dir, 'commit', '-q', '-m', 'the spec')
    git(r.dir, 'push', '-q', 'origin', 'HEAD:refs/heads/pr-1')
    const ran = merge()
    expect(ran.stderr).not.toMatch(/uncommitted|pushed head|No such spec|No e2e case/)
    expect(ran.stderr).toMatch(/the test's gh fakes only pr view/)
  })

  it('refuses --merge with --e2e <spec>:<line> from a checkout with uncommitted changes', () => {
    const { merge } = caseByLineRig()
    const refused = merge()
    expect(refused.status).toBe(1)
    expect(refused.stderr).toMatch(/uncommitted/)
  })

  it("refuses --merge with --e2e <spec>:<line> from a checkout whose HEAD is not the PR's pushed head", () => {
    const { r, merge } = caseByLineRig()
    git(r.dir, 'add', '-A')
    git(r.dir, 'commit', '-q', '-m', 'not pushed')
    const refused = merge()
    expect(refused.status).toBe(1)
    expect(refused.stderr).toMatch(/not #1's pushed head/)
  })
})

describe('the ledger audit', () => {
  it('names a stamped commit the ledger never recorded, and a batch whose merger died', async () => {
    const r = rig()
    r.openPr(1, { 'a.txt': 'a\n' })
    await r.runBatch()
    const forged = r.openPr(2, { 'b.txt': 'b\n' })
    r.stamps.add(forged)
    r.prs.get(2)!.state = 'MERGED'
    await lv.appendLedger(
      { kind: 'batch-start', batch: 'dead', pid: deadPid(), base: r.originHead(), prs: [3] },
      { cwd: r.dir }
    )
    const result = await lv.auditLedger({
      base: 'main',
      since: '2000-01-01T00:00:00Z',
      cwd: r.dir,
      github: r.github,
      run: r.run
    })
    expect(result.unledgered.map((u) => u.sha)).toEqual([forged])
    expect(result.unfinished.map((b) => b.batch)).toEqual(['dead'])
  })
})
