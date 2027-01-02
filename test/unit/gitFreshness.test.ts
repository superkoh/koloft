import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import http from 'http'
import type { AddressInfo } from 'net'
import { execFileSync } from 'child_process'
import { GitFreshnessEngine, LocalRunner, type FreshnessRunner } from '../../src/main/gitFreshness'
import { sshKeyConfigText } from '../../src/main/gitConfigFile'
import { parseRemoteKey } from '@shared/remoteKey'
import type { WorkspaceFreshness } from '@shared/types'

let tmp: string
let origin: string
let work: string
let publisherClone: string
let realPath: string

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
}

function commit(repo: string, name: string): void {
  fs.writeFileSync(path.join(repo, name), name + '\n')
  git(repo, 'add', name)
  git(repo, 'commit', '-q', '-m', name)
}

beforeEach(() => {
  realPath = process.env.PATH ?? ''
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-fresh-')))
  const seed = path.join(tmp, 'seed')
  execFileSync('git', ['init', '-q', '-b', 'main', seed])
  git(seed, 'config', 'user.email', 't@t.com')
  git(seed, 'config', 'user.name', 't')
  commit(seed, 'a.txt')
  origin = path.join(tmp, 'origin.git')
  execFileSync('git', ['clone', '-q', '--bare', seed, origin])
  work = path.join(tmp, 'work')
  execFileSync('git', ['clone', '-q', origin, work])
  git(work, 'config', 'user.email', 't@t.com')
  git(work, 'config', 'user.name', 't')
  publisherClone = path.join(tmp, 'publisherClone')
  execFileSync('git', ['clone', '-q', origin, publisherClone])
  git(publisherClone, 'config', 'user.email', 't@t.com')
  git(publisherClone, 'config', 'user.name', 't')
})

afterEach(() => {
  process.env.PATH = realPath
  fs.rmSync(tmp, { recursive: true, force: true })
})

function publish(n: number): void {
  for (let i = 0; i < n; i++) commit(publisherClone, `up${i}.txt`)
  git(publisherClone, 'push', '-q', 'origin', 'main')
}

interface Harness {
  engine: GitFreshnessEngine
  changed: string[]
  moved: string[]
  setNow(ms: number): void
}

function harness(
  opts: {
    autoFetch?: () => boolean
    autoPull?: () => boolean
    busy?: (wsPath: string) => boolean
    toast?: (text: string) => void
    paths?: string[]
    missing?: string[]
    gitBin?: string
    fetchTimeoutMs?: number
    machine?: (host: string) => FreshnessRunner | null
  } = {}
): Harness {
  const changed: string[] = []
  const moved: string[] = []
  let now = 1_700_000_000_000
  const local = new LocalRunner(opts.gitBin)
  const engine = new GitFreshnessEngine(
    {
      workspaces: async () =>
        (opts.paths ?? [work]).map((p) => ({
          path: p,
          missing: opts.missing ? opts.missing.includes(p) : !fs.existsSync(p)
        })),
      autoFetch: opts.autoFetch ?? ((): boolean => true),
      autoPull: opts.autoPull,
      busy: opts.busy,
      toast: opts.toast,
      onChange: (p) => changed.push(p),
      onDefaultMoved: (m) => moved.push(`${m.wsPath} ${m.defRef} ${m.from}..${m.to}`),
      runner: (p) => {
        const key = parseRemoteKey(p)
        return key ? (opts.machine?.(key.host) ?? null) : local
      },
      now: () => now
    },
    { fetchTimeoutMs: opts.fetchTimeoutMs }
  )
  return { engine, changed, moved, setNow: (ms) => (now = ms) }
}

function loggingGitBin(
  name: string,
  opts: { slowRevListOnceFlag?: string } = {}
): { bin: string; log: string } {
  const bin = path.join(tmp, name)
  const log = path.join(tmp, name + '.log')
  const slow = opts.slowRevListOnceFlag
    ? `case " $* " in *" rev-list "*) if [ -f '${opts.slowRevListOnceFlag}' ]; then rm -f '${opts.slowRevListOnceFlag}'; sleep 1; fi;; esac\n`
    : ''
  fs.writeFileSync(bin, `#!/bin/sh\necho "$*" >> '${log}'\n${slow}exec git "$@"\n`, { mode: 0o755 })
  return { bin, log }
}

function loggingGitOnPath(name: string): string {
  const dir = path.join(tmp, name + '-bin')
  fs.mkdirSync(dir, { recursive: true })
  const log = path.join(tmp, name + '.log')
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  fs.writeFileSync(
    path.join(dir, 'git'),
    `#!/bin/sh\necho "$*" >> '${log}'\nexec '${real}' "$@"\n`,
    {
      mode: 0o755
    }
  )
  process.env.PATH = `${dir}:${realPath}`
  return log
}

function logLines(log: string): string[] {
  if (!fs.existsSync(log)) return []
  return fs
    .readFileSync(log, 'utf8')
    .split('\n')
    .filter((l) => l !== '')
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function neverAnsweringExtRemote(
  name: string,
  repo: string = work
): { pidFile: string; childFile: string } {
  const pidFile = path.join(tmp, name + '.pid')
  const childFile = path.join(tmp, name + '.child')
  const script = path.join(tmp, name + '.sh')
  fs.writeFileSync(
    script,
    `#!/bin/sh\necho $$ > '${pidFile}'\nsleep 30 &\necho $! > '${childFile}'\nwait\n`,
    { mode: 0o755 }
  )
  git(repo, 'config', 'protocol.ext.allow', 'always')
  git(repo, 'remote', 'set-url', 'origin', `ext::${script}`)
  return { pidFile, childFile }
}

function hangingClones(n: number): string[] {
  const paths: string[] = []
  for (let i = 0; i < n; i++) {
    const p = path.join(tmp, `slow${i}`)
    execFileSync('git', ['clone', '-q', origin, p])
    neverAnsweringExtRemote(`slow${i}`, p)
    paths.push(p)
  }
  return paths
}

function fetchLines(log: string): string[] {
  return logLines(log).filter((l) => l.includes(' fetch '))
}

async function waitFor(cond: () => boolean, ms = 3_000): Promise<boolean> {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (cond()) return true
    await new Promise((r) => setTimeout(r, 50))
  }
  return cond()
}

function f(v: WorkspaceFreshness | null | undefined): WorkspaceFreshness {
  if (!v) throw new Error('expected a freshness measurement')
  return v
}

describe('Tier-1 + Tier-2 measurement', () => {
  it('counts behind only after a fetch moves the tracking ref', async () => {
    const h = harness()
    publish(2)
    await h.engine.refreshLocal([work])
    expect(f(h.engine.get(work)).behind).toBe(0)

    const after = f(await h.engine.fetchNow(work))
    expect(after.state).toBe('ok')
    expect(after.behind).toBe(2)
    expect(after.ahead).toBe(0)
    expect(after.branch).toBe('main')
    expect(after.defRef).toBe('origin/main')
    expect(after.onDefault).toBe(true)
    expect(after.dirty).toBe(false)
    expect(after.head).toBe(git(work, 'rev-parse', 'HEAD').trim())
    expect(after.fetchedAt).not.toBeNull()
    expect(h.changed).toContain(work)
  })

  it('reports local commits as ahead, and a modified tracked file as dirty', async () => {
    const h = harness()
    publish(1)
    commit(work, 'mine.txt')
    fs.writeFileSync(path.join(work, 'a.txt'), 'edited\n')
    const v = f(await h.engine.fetchNow(work))
    expect(v.ahead).toBe(1)
    expect(v.behind).toBe(1)
    expect(v.dirty).toBe(true)
  })

  it('ignores untracked files when judging dirty', async () => {
    const h = harness()
    fs.writeFileSync(path.join(work, 'scratch.txt'), 'x\n')
    expect(f(await h.engine.fetchNow(work)).dirty).toBe(false)
  })

  it('falls through a dangling origin/HEAD to the verified chain', async () => {
    const h = harness()
    git(work, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/master')
    const v = f(await h.engine.fetchNow(work))
    expect(v.state).toBe('ok')
    expect(v.defRef).toBe('origin/main')
  })

  it('is state none when only a bare local default resolves (no remote)', async () => {
    const solo = path.join(tmp, 'solo')
    execFileSync('git', ['init', '-q', '-b', 'main', solo])
    git(solo, 'config', 'user.email', 't@t.com')
    git(solo, 'config', 'user.name', 't')
    commit(solo, 'a.txt')
    const h = harness({ paths: [solo] })
    const v = f(await h.engine.fetchNow(solo))
    expect(v.state).toBe('none')
    expect(v.behind).toBe(0)
  })

  it('a repo that gains an origin later gets its badge: a bare local default is never remembered', async () => {
    const solo = path.join(tmp, 'solo')
    execFileSync('git', ['clone', '-q', origin, solo])
    git(solo, 'remote', 'remove', 'origin')
    const h = harness({ paths: [solo] })
    expect(f(await h.engine.fetchNow(solo)).state).toBe('none')

    git(solo, 'remote', 'add', 'origin', origin)
    git(solo, 'fetch', '-q', 'origin')
    const v = f(await h.engine.fetchNow(solo))
    expect(v.state).toBe('ok')
    expect(v.defRef).toBe('origin/main')
  })

  it('is state none on a detached HEAD', async () => {
    const h = harness()
    git(work, 'checkout', '-q', '--detach', 'HEAD')
    expect(f(await h.engine.fetchNow(work)).state).toBe('none')
  })

  it('flags a non-default branch as not onDefault but still measures it', async () => {
    const h = harness()
    publish(2)
    git(work, 'checkout', '-q', '-b', 'fix-auth')
    const v = f(await h.engine.fetchNow(work))
    expect(v.branch).toBe('fix-auth')
    expect(v.onDefault).toBe(false)
    expect(v.behind).toBe(2)
  })

  it('keeps the previous counts and turns error when the remote is unreachable', async () => {
    const h = harness()
    publish(2)
    await h.engine.fetchNow(work)
    git(work, 'remote', 'set-url', 'origin', path.join(tmp, 'does-not-exist.git'))
    const v = f(await h.engine.fetchNow(work))
    expect(v.state).toBe('error')
    expect(v.behind).toBe(2)
    expect(v.lastAttemptAt).not.toBeNull()
  })

  it('a fetch that moves origin’s default branch reports where it moved from and to; the first measure, and a fetch that brings nothing, report no move', async () => {
    const h = harness()
    await h.engine.fetchNow(work)
    const before = git(work, 'rev-parse', 'origin/main').trim()
    h.setNow(1_700_000_100_000)
    await h.engine.fetchNow(work)
    expect(h.moved).toEqual([])

    publish(2)
    h.setNow(1_700_000_200_000)
    await h.engine.fetchNow(work)
    const after = git(work, 'rev-parse', 'origin/main').trim()
    expect(h.moved).toEqual([`${work} origin/main ${before}..${after}`])
  })

  it('reports nothing at all for a directory that is not a repo', async () => {
    const plain = path.join(tmp, 'plain')
    fs.mkdirSync(plain)
    const h = harness({ paths: [plain] })
    expect(await h.engine.fetchNow(plain)).toBeNull()
    expect(h.engine.get(plain)).toBeUndefined()
  })
})

describe('pull', () => {
  it('fast-forwards and reports the commit count with short shas', async () => {
    const h = harness()
    publish(2)
    const before = f(await h.engine.fetchNow(work))
    const from = before.head
    const res = await h.engine.pull(work, { branch: before.branch, head: before.head })
    expect(res).toEqual({
      ok: true,
      summary: {
        count: 2,
        from: from.slice(0, 7),
        to: git(work, 'rev-parse', 'HEAD').trim().slice(0, 7)
      }
    })
    const after = f(h.engine.get(work))
    expect(after.behind).toBe(0)
    expect(after.state).toBe('ok')
  })

  it('refuses when HEAD moved under the renderer judgement (TOCTOU)', async () => {
    const h = harness()
    publish(1)
    const before = f(await h.engine.fetchNow(work))
    const res = await h.engine.pull(work, { branch: before.branch, head: 'f'.repeat(40) })
    expect(res).toEqual({ ok: false, reason: 'state changed' })
    expect(git(work, 'rev-parse', 'HEAD').trim()).toBe(before.head)
  })

  it('refuses a diverged branch before it ever execs a pull', async () => {
    const h = harness()
    publish(1)
    commit(work, 'mine.txt')
    const before = f(await h.engine.fetchNow(work))
    expect(before.ahead).toBe(1)
    const res = await h.engine.pull(work, { branch: before.branch, head: before.head })
    expect(res).toEqual({ ok: false, reason: 'state changed' })
  })

  it('refuses a dirty tree', async () => {
    const h = harness()
    publish(1)
    const before = f(await h.engine.fetchNow(work))
    fs.writeFileSync(path.join(work, 'a.txt'), 'edited\n')
    const res = await h.engine.pull(work, { branch: before.branch, head: before.head })
    expect(res).toEqual({ ok: false, reason: 'state changed' })
  })

  it('refuses off the default branch', async () => {
    const h = harness()
    publish(1)
    git(work, 'checkout', '-q', '-b', 'fix-auth')
    const before = f(await h.engine.fetchNow(work))
    const res = await h.engine.pull(work, { branch: before.branch, head: before.head })
    expect(res).toEqual({ ok: false, reason: 'state changed' })
  })

  // PLATFORM§30
  it("surfaces git's own last error line when the pull itself fails, e.g. an untracked file in the way", async () => {
    const h = harness()
    commit(publisherClone, 'clash.txt')
    git(publisherClone, 'push', '-q', 'origin', 'main')
    fs.writeFileSync(path.join(work, 'clash.txt'), 'local\n')
    const before = f(await h.engine.fetchNow(work))
    expect(before.dirty).toBe(false)
    const res = await h.engine.pull(work, { branch: before.branch, head: before.head })
    expect(res.ok).toBe(false)
    if (res.ok) throw new Error('unreachable')
    expect(res.reason).toMatch(/^(fatal|error):/)
    expect(res.reason).toMatch(/clash\.txt|untracked|overwritten/i)
  })
})

describe('sweep throttle, backoff and the gitAutoFetch switch', () => {
  const T0 = 1_700_000_000_000

  it('fetches at most once per 60s per workspace', async () => {
    const h = harness()
    h.setNow(T0)
    await h.engine.sweep()
    expect(f(h.engine.get(work)).lastAttemptAt).toBe(T0)

    h.setNow(T0 + 30_000)
    await h.engine.sweep()
    expect(f(h.engine.get(work)).lastAttemptAt).toBe(T0)

    h.setNow(T0 + 61_000)
    await h.engine.sweep()
    expect(f(h.engine.get(work)).lastAttemptAt).toBe(T0 + 61_000)
  })

  it('a manual fetch ignores the throttle', async () => {
    const h = harness()
    h.setNow(T0)
    await h.engine.sweep()
    h.setNow(T0 + 1_000)
    await h.engine.fetchNow(work)
    expect(f(h.engine.get(work)).lastAttemptAt).toBe(T0 + 1_000)
  })

  it('backs off automatic fetches after three consecutive failures', async () => {
    const h = harness()
    git(work, 'remote', 'set-url', 'origin', path.join(tmp, 'does-not-exist.git'))
    let t = T0
    for (let i = 0; i < 3; i++) {
      h.setNow(t)
      await h.engine.sweep()
      t += 61_000
    }
    const lastTry = f(h.engine.get(work)).lastAttemptAt
    h.setNow(t)
    await h.engine.sweep()
    expect(f(h.engine.get(work)).lastAttemptAt).toBe(lastTry)

    h.setNow(t + 1_000)
    await h.engine.fetchNow(work)
    expect(f(h.engine.get(work)).lastAttemptAt).toBe(t + 1_000)
  })

  it('gitAutoFetch=false stops sweeps but never the manual entry', async () => {
    const h = harness({ autoFetch: () => false })
    h.setNow(T0)
    await h.engine.sweep()
    expect(h.engine.get(work)).toBeUndefined()
    await h.engine.fetchNow(work)
    expect(f(h.engine.get(work)).lastAttemptAt).toBe(T0)
  })

  it('gitAutoPull fast-forwards a clean default branch right after the sweep fetches it, and says so', async () => {
    const toasts: string[] = []
    const h = harness({ autoPull: () => true, toast: (t) => toasts.push(t) })
    publish(2)
    await h.engine.sweep()
    expect(f(h.engine.get(work)).behind).toBe(0)
    expect(git(work, 'rev-parse', 'HEAD')).toBe(git(work, 'rev-parse', 'origin/main'))
    expect(toasts).toEqual([expect.stringMatching(/^work · main: fast-forwarded 2 commits/)])
  })

  it.each([
    ['a session there is mid-task', { autoPull: (): boolean => true, busy: (): boolean => true }],
    ['the switch is off', { autoPull: (): boolean => false }]
  ])('gitAutoPull leaves the checkout alone when %s', async (_, opts) => {
    publish(2)
    const h = harness(opts)
    await h.engine.sweep()
    expect(f(h.engine.get(work)).behind).toBe(2)
  })

  it('skips a workspace whose directory is gone', async () => {
    const gone = path.join(tmp, 'gone')
    const h = harness({ paths: [gone] })
    await h.engine.sweep()
    expect(h.engine.get(gone)).toBeUndefined()
  })

  it('rate-limits the Tier-1 piggyback (a rescan fires every 250ms while an agent writes)', async () => {
    const h = harness()
    publish(2)
    h.setNow(T0)
    await h.engine.fetchNow(work)
    expect(f(h.engine.get(work)).behind).toBe(2)

    git(work, 'merge', '-q', '--ff-only', 'origin/main')
    h.setNow(T0 + 5_000)
    await h.engine.refreshLocal([work])
    expect(f(h.engine.get(work)).behind).toBe(2)

    h.setNow(T0 + 11_000)
    await h.engine.refreshLocal([work])
    expect(f(h.engine.get(work)).behind).toBe(0)
  })

  it('joins an in-flight fetch instead of spawning a second git', async () => {
    const h = harness()
    publish(1)
    const [a, b] = await Promise.all([h.engine.fetchNow(work), h.engine.fetchNow(work)])
    expect(a).toBe(b)
  })
})

describe('linked worktrees and submodules', () => {
  it('flags a linked worktree on the default branch, and refuses to pull it', async () => {
    git(work, 'checkout', '-q', '-b', 'side')
    const wt = path.join(tmp, 'wt')
    git(work, 'worktree', 'add', '-q', wt, 'main')
    publish(2)
    const h = harness({ paths: [wt] })
    const v = f(await h.engine.fetchNow(wt))
    expect(v.linked).toBe(true)
    expect(v.onDefault).toBe(true)
    expect(v.behind).toBe(2)
    const res = await h.engine.pull(wt, { branch: v.branch, head: v.head })
    expect(res).toEqual({ ok: false, reason: 'state changed' })
  })

  it('a main checkout is not linked', async () => {
    const h = harness()
    expect(f(await h.engine.fetchNow(work)).linked).toBe(false)
  })

  it('reports a .gitmodules at the root', async () => {
    const h = harness()
    expect(f(await h.engine.fetchNow(work)).hasSubmodules).toBe(false)
    fs.writeFileSync(path.join(work, '.gitmodules'), '[submodule "x"]\n')
    h.setNow(1_700_000_100_000)
    expect(f(await h.engine.fetchNow(work)).hasSubmodules).toBe(true)
  })
})

describe('fetch health', () => {
  const T0 = 1_700_000_000_000

  it('survives a local re-measure (so the offline UI stays reachable) and clears only on a successful fetch', async () => {
    const h = harness()
    publish(2)
    h.setNow(T0)
    await h.engine.fetchNow(work)
    const good = git(work, 'remote', 'get-url', 'origin').trim()
    git(work, 'remote', 'set-url', 'origin', path.join(tmp, 'does-not-exist.git'))
    h.setNow(T0 + 61_000)
    expect(f(await h.engine.fetchNow(work)).state).toBe('error')

    h.setNow(T0 + 120_000)
    await h.engine.refreshLocal([work])
    expect(f(h.engine.get(work)).state).toBe('error')

    git(work, 'remote', 'set-url', 'origin', good)
    h.setNow(T0 + 180_000)
    expect(f(await h.engine.fetchNow(work)).state).toBe('ok')
  })

  it('a fetch landing during a local measure is not overwritten by it', async () => {
    const flag = path.join(tmp, 'slow-rev-list')
    fs.writeFileSync(flag, '')
    const w = loggingGitBin('git-slow', { slowRevListOnceFlag: flag })
    const h = harness({ gitBin: w.bin })
    publish(2)
    const local = h.engine.refreshLocal([work])
    await new Promise((r) => setTimeout(r, 300))
    const fetched = f(await h.engine.fetchNow(work))
    expect(fetched.behind).toBe(2)
    await local
    const after = f(h.engine.get(work))
    expect(after.behind).toBe(2)
    expect(after.fetchedAt).toBe(fetched.fetchedAt)
  })
})

describe('the local floor and the missing filter', () => {
  const T0 = 1_700_000_000_000

  it('honors the floor for a path that measures nothing at all', async () => {
    const plain = path.join(tmp, 'plain')
    fs.mkdirSync(plain)
    const w = loggingGitBin('git-count')
    const h = harness({ paths: [plain], gitBin: w.bin })
    h.setNow(T0)
    await h.engine.refreshLocal([plain])
    h.setNow(T0 + 5_000)
    await h.engine.refreshLocal([plain])
    expect(logLines(w.log).length).toBe(1)
  })

  it('never measures a workspace whose directory is gone', async () => {
    const gone = path.join(tmp, 'gone')
    const w = loggingGitBin('git-gone')
    const h = harness({ paths: [gone], missing: [gone], gitBin: w.bin })
    await h.engine.refreshLocal([gone])
    expect(logLines(w.log)).toEqual([])
  })
})

describe('git missing from PATH', () => {
  it('latches on the first ENOENT and never spawns again', async () => {
    const bin = path.join(tmp, 'no-such-git')
    const log = bin + '.log'
    const h = harness({ gitBin: bin })
    expect(await h.engine.fetchNow(work)).toBeNull()
    expect(h.engine.get(work)).toBeUndefined()

    fs.writeFileSync(bin, `#!/bin/sh\necho "$*" >> '${log}'\nexec git "$@"\n`, { mode: 0o755 })
    expect(await h.engine.fetchNow(work)).toBeNull()
    await h.engine.refreshLocal([work])
    await h.engine.sweep()
    expect((await h.engine.pull(work, { branch: 'main', head: 'a'.repeat(40) })).ok).toBe(false)
    expect(logLines(log)).toEqual([])
    expect(h.engine.get(work)).toBeUndefined()
  })
})

describe('network safety', () => {
  // PLATFORM§30
  it('never lets git ask for credentials, however the repo is configured: fails fast, never runs core.askpass', async () => {
    const marker = path.join(tmp, 'askpass-called')
    const askpass = path.join(tmp, 'askpass.sh')
    fs.writeFileSync(askpass, `#!/bin/sh\necho called > '${marker}'\necho hunter2\n`, {
      mode: 0o755
    })
    const server = http.createServer((_req, res) => {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="koloft"' })
      res.end('nope')
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as AddressInfo).port
    try {
      git(work, 'config', 'credential.helper', '')
      git(work, 'config', 'core.askpass', askpass)
      git(work, 'remote', 'set-url', 'origin', `http://127.0.0.1:${port}/x.git`)
      const h = harness({ fetchTimeoutMs: 8_000 })
      const t = Date.now()
      expect(f(await h.engine.fetchNow(work)).state).toBe('error')
      expect(Date.now() - t).toBeLessThan(6_000)
      expect(fs.existsSync(marker)).toBe(false)
    } finally {
      server.close()
    }
  })

  // PLATFORM§27
  it('times out a hung fetch and takes its whole process group with it', async () => {
    const r = neverAnsweringExtRemote('hang')
    const h = harness({ fetchTimeoutMs: 1_500 })
    const t = Date.now()
    expect(f(await h.engine.fetchNow(work)).state).toBe('error')
    expect(Date.now() - t).toBeLessThan(8_000)
    expect(await waitFor(() => fs.existsSync(r.childFile))).toBe(true)
    const helper = Number(fs.readFileSync(r.pidFile, 'utf8').trim())
    const child = Number(fs.readFileSync(r.childFile, 'utf8').trim())
    expect(await waitFor(() => !alive(helper) && !alive(child))).toBe(true)
  })

  it('stop() kills a fetch still in flight (before-quit)', async () => {
    const r = neverAnsweringExtRemote('quit')
    const h = harness({ fetchTimeoutMs: 30_000 })
    const p = h.engine.fetchNow(work)
    expect(await waitFor(() => fs.existsSync(r.childFile))).toBe(true)
    const helper = Number(fs.readFileSync(r.pidFile, 'utf8').trim())
    const child = Number(fs.readFileSync(r.childFile, 'utf8').trim())
    h.engine.stop()
    expect(await waitFor(() => !alive(helper) && !alive(child))).toBe(true)
    await p
  })
})

describe('an origin reached over ssh', () => {
  const NO_KEY = 'no key'

  beforeEach(() => {
    vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    vi.stubEnv('GIT_CONFIG_COUNT', '0')
    vi.stubEnv('GIT_SSH_COMMAND', undefined)
  })

  afterEach(() => vi.unstubAllEnvs())

  const overSsh = (repo: string): string => `ssh://git@host.invalid${repo}`

  function sshFirstOnPathThatServesOnly(keyOfRepo: Record<string, string>): string {
    const dir = path.join(tmp, 'ssh-bin')
    const log = path.join(tmp, 'ssh.log')
    fs.mkdirSync(dir)
    fs.writeFileSync(
      path.join(dir, 'ssh'),
      `#!/bin/sh
key='${NO_KEY}'
asks='may ask'
while getopts i:o: option; do
  case $option$OPTARG in
    i*) key=$OPTARG ;;
    oBatchMode=yes) asks='never asks' ;;
  esac
done
shift $((OPTIND - 1))
echo "$key, $asks" >> '${log}'
case "$2 $key" in
${Object.entries(keyOfRepo)
  .map(([repo, key]) => `  "git-upload-pack '${repo}' ${key}") exec git shell -c "$2" ;;`)
  .join('\n')}
esac
echo 'Permission denied (publickey).' >&2
exit 255
`,
      { mode: 0o755 }
    )
    process.env.PATH = `${dir}:${realPath}`
    return log
  }

  it.each([
    {
      signsInWith: 'the repository’s own ssh command',
      repoKey: 'Application Support/repo key',
      environmentKey: undefined,
      served: 'Application Support/repo key'
    },
    {
      signsInWith: 'plain ssh when it sets none',
      repoKey: undefined,
      environmentKey: undefined,
      served: undefined
    },
    {
      signsInWith: 'GIT_SSH_COMMAND where both are set',
      repoKey: 'repo key',
      environmentKey: 'environment-key',
      served: 'environment-key'
    }
  ])(
    'the fetch signs in with $signsInWith, and never stops to ask',
    async ({ repoKey, environmentKey, served }) => {
      const at = (key: string): string => path.join(tmp, key)
      const expected = served ? at(served) : NO_KEY
      const log = sshFirstOnPathThatServesOnly({ [origin]: expected })
      vi.stubEnv('GIT_SSH_COMMAND', environmentKey && `ssh -i ${at(environmentKey)}`)
      if (repoKey) {
        const asKoloftWritesIt = path.join(tmp, 'account.gitconfig')
        fs.writeFileSync(asKoloftWritesIt, sshKeyConfigText(at(repoKey)))
        git(work, 'config', 'include.path', asKoloftWritesIt)
      }
      git(work, 'remote', 'set-url', 'origin', overSsh(origin))
      publish(1)

      const fetched = f(await harness().engine.fetchNow(work))
      expect(logLines(log)).toEqual([`${expected}, never asks`])
      expect(fetched).toMatchObject({ state: 'ok', behind: 1 })
    }
  )

  it('a submodule that a fetched commit moves is fetched too, with its own sign-in and not the one of its parent', async () => {
    const seed = path.join(tmp, 'seed')
    const libOrigin = path.join(tmp, 'lib.git')
    const lib = path.join(work, 'lib')
    execFileSync('git', ['clone', '-q', '--bare', seed, libOrigin])
    git(work, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', libOrigin, 'lib')
    git(work, 'commit', '-q', '-m', 'add lib')
    git(work, 'push', '-q', 'origin', 'main')

    commit(seed, 'new-in-lib.txt')
    git(seed, 'push', '-q', libOrigin, 'main')
    const moved = git(seed, 'rev-parse', 'HEAD').trim()
    git(publisherClone, 'pull', '-q', '--ff-only')
    git(publisherClone, 'update-index', '--cacheinfo', `160000,${moved},lib`)
    git(publisherClone, 'commit', '-q', '-m', 'move lib')
    git(publisherClone, 'push', '-q', 'origin', 'main')

    sshFirstOnPathThatServesOnly({ [origin]: '/parent-key', [libOrigin]: NO_KEY })
    git(work, 'config', 'core.sshCommand', 'ssh -i /parent-key')
    git(work, 'remote', 'set-url', 'origin', overSsh(origin))
    git(lib, 'remote', 'set-url', 'origin', overSsh(libOrigin))

    expect(f(await harness().engine.fetchNow(work))).toMatchObject({ state: 'ok', behind: 1 })
    expect(git(lib, 'rev-list', '--all')).toContain(moved)
  })

  it('an ssh command of the repository that takes only the host and the command is given no option', async () => {
    const script = path.join(tmp, 'host-and-command-only')
    fs.writeFileSync(script, '#!/bin/sh\n[ $# = 2 ] && exec git shell -c "$2"\nexit 255\n', {
      mode: 0o755
    })
    git(work, 'config', 'core.sshCommand', script)
    git(work, 'config', 'ssh.variant', 'simple')
    git(work, 'remote', 'set-url', 'origin', overSsh(origin))
    publish(1)
    expect(f(await harness().engine.fetchNow(work))).toMatchObject({ state: 'ok', behind: 1 })
  })
})

describe('stop() closes the door on new work (before-quit)', () => {
  it('a sweep and a pull still reading the repo at stop() never start their fetch or pull', async () => {
    const w = loggingGitBin('git-stop')
    const h = harness({ paths: [publisherClone], gitBin: w.bin })
    const head = git(work, 'rev-parse', 'HEAD').trim()

    const running = [h.engine.sweep(), h.engine.pull(work, { branch: 'main', head })]
    const firstReadsSpawned = new Promise((r) => setImmediate(r))
    await firstReadsSpawned
    h.engine.stop()
    await Promise.all(running)
    const lines = logLines(w.log)
    expect(lines.filter((l) => / (fetch|pull) /.test(l))).toEqual([])
    expect(lines.filter((l) => l.includes(' --abbrev-ref '))).toHaveLength(2)
  })

  it('refuses the manual entries after stop()', async () => {
    const w = loggingGitBin('git-after-stop')
    const h = harness({ gitBin: w.bin })
    h.engine.stop()
    expect(await h.engine.fetchNow(work)).toBeNull()
    expect((await h.engine.pull(work, { branch: 'main', head: 'a'.repeat(40) })).ok).toBe(false)
    await h.engine.sweep()
    expect(fetchLines(w.log)).toEqual([])
  })
})

describe('unmeasurable pins are throttled like every other path', () => {
  const T0 = 1_700_000_000_000

  it('does not re-probe a non-repo pin on every sweep', async () => {
    const plain = path.join(tmp, 'plain')
    fs.mkdirSync(plain)
    const w = loggingGitBin('git-null-sweep')
    const h = harness({ paths: [plain], gitBin: w.bin })
    h.setNow(T0)
    await h.engine.sweep()
    const first = logLines(w.log).length
    expect(first).toBeGreaterThan(0)

    h.setNow(T0 + 5_000)
    await h.engine.sweep()
    expect(logLines(w.log).length).toBe(first)

    h.setNow(T0 + 61_000)
    await h.engine.sweep()
    expect(logLines(w.log).length).toBeGreaterThan(first)
  })

  it('backs a permanently unmeasurable pin off after the same three strikes', async () => {
    const plain = path.join(tmp, 'plain')
    fs.mkdirSync(plain)
    const w = loggingGitBin('git-null-backoff')
    const h = harness({ paths: [plain], gitBin: w.bin })
    let t = T0
    for (let i = 0; i < 3; i++) {
      h.setNow(t)
      await h.engine.sweep()
      t += 61_000
    }
    const struck = logLines(w.log).length
    h.setNow(t)
    await h.engine.sweep()
    expect(logLines(w.log).length).toBe(struck)
  })
})

describe('sweep concurrency', () => {
  it('runs a slow round with bounded concurrency, not strictly serially', async () => {
    const paths = hangingClones(4)
    const h = harness({ paths, fetchTimeoutMs: 1_500 })
    const t = Date.now()
    await h.engine.sweep()
    const ms = Date.now() - t
    expect(ms).toBeGreaterThan(1_400)
    expect(ms).toBeLessThan(5_000)
  }, 30_000)
})

describe('default-ref memo', () => {
  const T0 = 1_700_000_000_000

  it('verifies the remembered ref instead of re-deriving it every measure', async () => {
    const log = loggingGitOnPath('defref')
    const h = harness()
    h.setNow(T0)
    await h.engine.fetchNow(work)
    const cold = logLines(log).length
    expect(logLines(log).filter((l) => l.includes('symbolic-ref')).length).toBe(1)

    h.setNow(T0 + 61_000)
    await h.engine.fetchNow(work)
    const warm = logLines(log).length - cold
    expect(logLines(log).filter((l) => l.includes('symbolic-ref')).length).toBe(1)
    expect(warm).toBeLessThan(cold)
  })

  it('re-derives once the remembered ref stops resolving', async () => {
    const h = harness()
    expect(f(await h.engine.fetchNow(work)).defRef).toBe('origin/main')
    git(work, 'branch', '-m', '-q', 'main', 'master')
    git(work, 'update-ref', 'refs/remotes/origin/master', 'refs/remotes/origin/main')
    git(work, 'update-ref', '-d', 'refs/remotes/origin/main')
    h.setNow(1_700_000_100_000)
    expect(f(await h.engine.fetchNow(work)).defRef).toBe('origin/master')
  })
})

describe('remote workspaces', () => {
  const REMOTE = 'ssh://devbox/x'

  function machineRunner(asked: string[], fail?: Error): FreshnessRunner {
    return {
      measure: async (root, fetchTimeoutMs) => {
        asked.push(`${root}${fetchTimeoutMs === null ? '' : ' +fetch'}`)
        if (fail) throw fail
        return {
          snapshot: {
            branch: 'main',
            head: 'a'.repeat(40),
            defRef: 'origin/main',
            linked: false,
            hasSubmodules: false,
            tracking: {
              fetched: true,
              fetchHeadAt: null,
              ahead: 0,
              behind: 2,
              dirty: false,
              defHead: 'b'.repeat(40)
            }
          },
          enoent: false
        }
      },
      pull: async () => {
        throw new Error('not asked')
      }
    }
  }

  it('U-FRESH-1: a remote key is swept only while its machine is connected, never on a mirror round, and the local pins beside it are measured either way', async () => {
    const w = loggingGitBin('git-remote-filter')
    const asked: string[] = []
    let connected = false
    const h = harness({
      paths: [work, REMOTE],
      missing: [],
      gitBin: w.bin,
      machine: (host) => (host === 'devbox' && connected ? machineRunner(asked) : null)
    })
    await h.engine.sweep()
    await h.engine.refreshLocal([work, REMOTE])
    expect(asked).toEqual([])
    expect(h.engine.get(REMOTE)).toBeUndefined()
    const lines = logLines(w.log).join('\n')
    expect(lines).not.toContain('ssh://')
    expect(lines).toContain(work)

    connected = true
    await h.engine.machineUp('devbox')
    expect(asked).toEqual([`${REMOTE} +fetch`])
    expect(f(h.engine.get(REMOTE))).toMatchObject({ state: 'ok', behind: 2, onDefault: true })

    await h.engine.refreshLocal([REMOTE])
    expect(asked).toHaveLength(1)
  })

  it('a fetch asked for while the machine is away keeps the last result and never delays the fetch on reconnect', async () => {
    const asked: string[] = []
    let connected = true
    const h = harness({
      paths: [REMOTE],
      missing: [],
      machine: () => (connected ? machineRunner(asked) : null)
    })
    const start = 1_700_000_000_000
    await h.engine.machineUp('devbox')
    expect(asked).toEqual([`${REMOTE} +fetch`])

    connected = false
    h.setNow(start + 2 * 60_000)
    expect(f(await h.engine.fetchNow(REMOTE))).toMatchObject({ state: 'ok', behind: 2 })
    expect(asked).toHaveLength(1)

    connected = true
    h.setNow(start + 2 * 60_000 + 30_000)
    await h.engine.machineUp('devbox')
    expect(asked).toEqual([`${REMOTE} +fetch`, `${REMOTE} +fetch`])
  })

  it('a window-focus or wake-up sweep fetches only the local pins, never over ssh', async () => {
    const w = loggingGitBin('git-local-sweep')
    const asked: string[] = []
    const h = harness({
      paths: [work, REMOTE],
      missing: [],
      gitBin: w.bin,
      machine: () => machineRunner(asked)
    })
    await h.engine.sweep({ host: null })
    expect(asked).toEqual([])
    expect(fetchLines(w.log).join('\n')).toContain(work)

    await h.engine.sweep()
    expect(asked).toEqual([`${REMOTE} +fetch`])
  })

  it('gitAutoPull never pulls a remote workspace by itself, however far behind it is', async () => {
    const asked: string[] = []
    const h = harness({
      paths: [REMOTE],
      missing: [],
      autoPull: () => true,
      machine: () => machineRunner(asked)
    })
    await h.engine.sweep()
    expect(asked).toEqual([`${REMOTE} +fetch`])
    expect(f(h.engine.get(REMOTE)).behind).toBe(2)
  })

  it('a machine whose git is missing never stops the local badges', async () => {
    const asked: string[] = []
    const gitMissing = Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' })
    const h = harness({
      paths: [work, REMOTE],
      missing: [],
      machine: () => machineRunner(asked, gitMissing)
    })
    publish(1)
    await h.engine.sweep()
    expect(asked).toEqual([`${REMOTE} +fetch`])
    expect(f(await h.engine.fetchNow(work)).behind).toBe(1)
  })
})
