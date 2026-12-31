import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawnSync } from 'child_process'
import { launchMode, RemoteSync, type RemoteTarget } from '../../src/main/remote/sync'
import { HOOKS_CHANGED } from '../../src/main/remote/install'
import { A_COPY_IS_STOPPED_AFTER_MS, type RunResult } from '../../src/main/remote/ssh'
import { claudeRecordsFolder } from '../../src/agents/claude/main/claudeMirror'
import { encodeCwd } from '../../src/shared/cwdKey'

let runs: string[]
let rsyncs: string[]
let rsyncFlags: string[][]
let runsFull: string[]
let answers: (() => Promise<RunResult>)[]
let changes: string[]
let lefts: string[]
let answerWhenQueueEmpty: (() => Promise<RunResult>) | undefined
let rsyncAnswer: RunResult
let rsyncGate: Promise<void>
let hookPullGate: Promise<void>
let target: RemoteTarget
let sync: RemoteSync
let bellSaid: string[]
let bellSilent: string[]
interface Bell {
  says: (line: string) => void
  ring: () => void
  end: () => void
  stopped: boolean
}
let bells: Bell[]
const liveBells = (): Bell[] => bells.filter((b) => !b.stopped)

const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: '' })

const scriptSent = (cmd: string): string =>
  Buffer.from(cmd.split(' ').pop() ?? '', 'base64').toString('utf8')

function make(): RemoteSync {
  return new RemoteSync({
    run: (host, cmd) => {
      runs.push(`${host} ${cmd.slice(0, 20)}`)
      runsFull.push(cmd)
      const next = answers.shift() ?? answerWhenQueueEmpty
      return next ? next() : Promise.resolve(ok(''))
    },
    rsync: (host, remoteDir, localDir, extra) => {
      rsyncs.push(`${host} ${remoteDir}`)
      rsyncFlags.push(extra)
      const gate = remoteDir === '.koloft/hook-sessions' ? hookPullGate : rsyncGate
      return gate.then(() => rsyncAnswer)
    },
    listen: (_host, _cmd, onLine, onEnd) => {
      const bell: Bell = {
        says: onLine,
        ring: () => onLine(HOOKS_CHANGED),
        end: () => {
          bell.stopped = true
          onEnd()
        },
        stopped: false
      }
      bells.push(bell)
      return () => {
        bell.stopped = true
      }
    },
    targets: () => [target],
    heartbeatPieces: () => [],
    onChange: (host) => changes.push(host),
    onLeft: (host, ids) => lefts.push(`${host}:${ids.join(',')}`),
    onBellSaid: (host, line) => bellSaid.push(`${host}: ${line}`),
    onBellSilent: (host) => bellSilent.push(host)
  })
}

async function tick(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
}

beforeEach(() => {
  vi.useFakeTimers()
  runs = []
  rsyncs = []
  rsyncFlags = []
  runsFull = []
  answers = []
  answerWhenQueueEmpty = undefined
  rsyncAnswer = ok('')
  rsyncGate = Promise.resolve()
  hookPullGate = Promise.resolve()
  changes = []
  lefts = []
  bellSaid = []
  bellSilent = []
  bells = []
  target = {
    host: 'devbox',
    byWorkspace: [claudeRecordsFolder('/ud/remote/devbox')],
    mirrorHookDir: '/ud/remote/devbox/hook-sessions',
    paths: ['/home/koh/api'],
    hasTabs: true,
    agentTabs: true,
    busy: true
  }
  sync = make()
})

afterEach(() => {
  sync.stop()
  vi.useRealTimers()
})

// CC§2
it('U-HB-1: turns the tmux name list into the alive set (an empty list is an answer, not a failure) and mirrors both folders, worktree slugs included', async () => {
  answers.push(() => Promise.resolve(ok('k-aaa\nk-bbb\n')))
  sync.start()
  await tick(1)
  expect([...sync.alive('devbox')].sort()).toEqual(['aaa', 'bbb'])
  expect(sync.connected('devbox')).toBe(true)
  expect(rsyncs).toEqual(['devbox .claude/projects', 'devbox .koloft/hook-sessions'])
  expect(changes).toEqual(['devbox'])

  answers.push(() => Promise.resolve(ok('')))
  await tick(2000)
  expect([...sync.alive('devbox')]).toEqual([])
  expect(sync.connected('devbox')).toBe(true)
})

it("keeps the machine's git answer (asked every 20s, kept while out of touch) and reports a change in it", async () => {
  const asked = (cmd: string): boolean => scriptSent(cmd).includes('/home/koh/api')
  let wt = ['/home/koh/api']
  answerWhenQueueEmpty = () => {
    const cmd = runsFull[runsFull.length - 1]
    const git = asked(cmd)
      ? '== /home/koh/api\ngit\n' + wt.map((d) => `worktree ${d}\n\n`).join('')
      : ''
    return Promise.resolve(ok('k-aaa\n' + git))
  }
  sync.start()
  await tick(1)
  expect(sync.gitInfo('devbox', '/home/koh/api')).toEqual({
    isGit: true,
    worktrees: [{ dir: '/home/koh/api' }]
  })
  expect(sync.gitInfo('devbox', '/srv/www')).toBeUndefined()
  expect(changes).toEqual(['devbox'])

  wt = ['/home/koh/api', '/home/koh/api--wt']
  await tick(2000)
  expect(asked(runsFull[runsFull.length - 1])).toBe(false)
  expect(sync.gitInfo('devbox', '/home/koh/api')?.worktrees.length).toBe(1)
  await tick(18_000)
  expect(sync.gitInfo('devbox', '/home/koh/api')?.worktrees.length).toBe(2)
  expect(changes).toEqual(['devbox', 'devbox'])

  await tick(20_000)
  expect(changes.length).toBe(2)

  answerWhenQueueEmpty = () => Promise.resolve({ code: 255, stdout: '', stderr: 'down' })
  await tick(20_000)
  expect(sync.gitInfo('devbox', '/home/koh/api')?.worktrees.length).toBe(2)
})

it('asked for its git answer now, a machine answers in a round at once, not after the 20s nor after that round copies a changed folder, and copies no unchanged folder again; one out of touch answers at once from what it kept', async () => {
  target = { ...target, busy: false, hasTabs: false }
  const asked = (cmd: string): boolean => scriptSent(cmd).includes('/home/koh/api')
  let wt = ['/home/koh/api']
  let transcripts = '1 10'
  let down = false
  answerWhenQueueEmpty = () => {
    if (down) return Promise.resolve({ code: 255, stdout: '', stderr: 'down' })
    const cmd = runsFull[runsFull.length - 1]
    const git = asked(cmd)
      ? '== /home/koh/api\ngit\n' + wt.map((d) => `worktree ${d}\n\n`).join('')
      : ''
    return Promise.resolve(ok(`transcripts ${transcripts}\nhooks 7 70\nk-aaa\n` + git))
  }
  sync.start()
  await tick(1)
  wt = ['/home/koh/api', '/home/koh/api--wt']
  transcripts = '2 11'
  let copyEnds = (): void => {}
  rsyncGate = new Promise((done) => (copyEnds = done))
  const copied = rsyncs.length

  let answered = false
  void sync.gitNow('devbox').then(() => (answered = true))
  await tick(1)
  expect(answered).toBe(true)
  expect(sync.gitInfo('devbox', '/home/koh/api')?.worktrees.length).toBe(2)
  expect(rsyncs.slice(copied)).toEqual(['devbox .claude/projects'])
  copyEnds()
  await tick(1)

  down = true
  sync.pokeNow('devbox')
  await tick(1)
  expect(sync.connected('devbox')).toBe(false)
  const ran = runs.length
  await sync.gitNow('devbox')
  expect(runs.length).toBe(ran)
  expect(sync.gitInfo('devbox', '/home/koh/api')?.worktrees.length).toBe(2)
})

it('a wait for the git answer asked while a round still copies folders ends within a few seconds, answered from what Koloft kept', async () => {
  sync.start()
  await tick(1)
  answerWhenQueueEmpty = () => Promise.resolve(ok('transcripts 9 99\nhooks 7 70\nk-aaa\n'))
  rsyncGate = new Promise(() => {})
  await tick(2000)
  let answered = false
  void sync.gitNow('devbox').then(() => (answered = true))
  await tick(2000)
  expect(answered).toBe(false)
  await tick(1000)
  expect(answered).toBe(true)
})

it('a wait for the git answer ends when the machine is no longer pinned, or when the sync stops in the middle of a round', async () => {
  let pinned = [target]
  sync.stop()
  sync = new RemoteSync({
    run: () => Promise.resolve(ok('k-aaa\n')),
    rsync: () => Promise.resolve(ok('')),
    listen: () => () => {},
    targets: () => pinned,
    heartbeatPieces: () => [],
    onChange: () => {}
  })
  sync.start()
  await tick(1)
  pinned = []
  let unpinnedAnswered = false
  void sync.gitNow('devbox').then(() => (unpinnedAnswered = true))
  await tick(3000)
  expect(unpinnedAnswered).toBe(true)

  sync.stop()
  sync = make()
  sync.start()
  await tick(1)
  answers.push(() => new Promise<RunResult>(() => {}))
  await tick(2000)
  let stoppedAnswered = false
  void sync.gitNow('devbox').then(() => (stoppedAnswered = true))
  sync.stop()
  await tick(1)
  expect(stoppedAnswered).toBe(true)
})

it("hands on each agent's lines of the machine's heartbeat, stamped with when that heartbeat was asked, and that it cannot tell once the heartbeat fails", async () => {
  const said: [readonly string[] | null, number][] = []
  sync = new RemoteSync({
    run: () => (answers.shift() ?? answerWhenQueueEmpty!)(),
    rsync: () => Promise.resolve(rsyncAnswer),
    targets: () => [target],
    heartbeatPieces: () => [
      { id: 'claude', shell: ':', shellAfterTheShellTabs: ':', linesStartWith: ['late '] }
    ],
    onChange: () => {},
    onHeartbeat: (_host, saidByAgent, at) =>
      said.push([saidByAgent && (saidByAgent.get('claude') ?? []), at]),
    listen: () => () => {}
  })
  let askedAt = 0
  answers.push(() => {
    askedAt = Date.now()
    return new Promise((resolve) => setTimeout(() => resolve(ok('k-aaa\nlate 4242\n')), 500))
  })
  answerWhenQueueEmpty = () => Promise.resolve({ code: 255, stdout: '', stderr: 'down' })
  sync.start()
  await tick(501)
  expect(said).toEqual([[['late 4242'], askedAt]])
  await tick(2000)
  expect(said.at(-1)?.[0]).toBeNull()
})

// AGY§29
it('says what is new in the mirror appeared on the machine after the round before the last one that pulled it began, skipping a failed heartbeat and a round whose pull failed', async () => {
  const pullFails = { code: 12, stdout: '', stderr: 'rsync error' }
  const asked: number[] = []
  const answered = (): Promise<RunResult> => {
    asked.push(Date.now())
    rsyncAnswer = asked.length === 2 ? pullFails : ok('')
    return Promise.resolve(ok(''))
  }
  answers.push(answered, () => Promise.resolve({ code: 255, stdout: '', stderr: 'down' }))
  answerWhenQueueEmpty = answered
  sync.start()
  await tick(1)
  expect(sync.newInTheMirrorSince('devbox')).toBe(0)
  while (asked.length < 3) await tick(100)
  await tick(1)
  expect(runs).toHaveLength(4)
  expect(sync.newInTheMirrorSince('devbox')).toBe(asked[0])
})

// AGY§29 PLATFORM§34
for (const code of [23, 24])
  it(`a round whose hook pull exits ${code}, which counts as pulled, leaves what is new in the mirror dated from the last round whose pull copied everything, and the next such round moves it on`, async () => {
    const asked: number[] = []
    answerWhenQueueEmpty = () => {
      asked.push(Date.now())
      rsyncAnswer =
        asked.length === 2 ? { code, stdout: '', stderr: 'some files vanished' } : ok('')
      return Promise.resolve(ok(''))
    }
    const afterRound = async (n: number): Promise<void> => {
      while (asked.length < n) await tick(100)
      await tick(1)
    }
    sync.start()
    await afterRound(2)
    expect(sync.mirrorPulledThisRun('devbox')).toBe(true)
    await afterRound(3)
    expect(sync.newInTheMirrorSince('devbox')).toBe(asked[0])
    await afterRound(4)
    expect(sync.newInTheMirrorSince('devbox')).toBe(asked[2])
  })

it('says the same while the hook pull that brings the lines in is still running as once it is over', async () => {
  const asked: number[] = []
  answerWhenQueueEmpty = () => (asked.push(Date.now()), Promise.resolve(ok('')))
  let letTheHookPullEnd = (): void => {}
  sync.start()
  await tick(1)
  expect(asked).toHaveLength(1)
  hookPullGate = new Promise((done) => (letTheHookPullEnd = done))
  const hookPulls = (): number => rsyncs.filter((r) => r.endsWith('.koloft/hook-sessions')).length
  for (let waited = 0; waited < 50 && hookPulls() < 2; waited++) await tick(100)
  expect(hookPulls()).toBe(2)
  expect(asked).toHaveLength(2)
  expect(sync.newInTheMirrorSince('devbox')).toBe(asked[0])
  letTheHookPullEnd()
  await tick(1)
  expect(sync.newInTheMirrorSince('devbox')).toBe(asked[0])
})

it('keeps the lines each agent asked the heartbeat for, never as a tmux session, until the next answered heartbeat, through a failed one, and forgets them once the machine is no longer a target', async () => {
  let pinned = [target]
  sync = new RemoteSync({
    run: () => (answers.shift() ?? answerWhenQueueEmpty!)(),
    rsync: () => Promise.resolve(rsyncAnswer),
    targets: () => pinned,
    heartbeatPieces: () => [
      {
        id: 'claude',
        shell: 'echo "tmp /x"',
        shellAfterTheShellTabs: ':',
        linesStartWith: ['tmp ']
      },
      {
        id: 'codex',
        shell: 'echo "home /h"',
        shellAfterTheShellTabs: ':',
        linesStartWith: ['home ']
      }
    ],
    onChange: () => {},
    listen: () => () => {}
  })
  answers.push(
    () => Promise.resolve(ok('tmp /x\nhome /h\nk-aaa\n')),
    () => Promise.resolve({ code: 255, stdout: '', stderr: 'down' }),
    () => Promise.resolve(ok('k-aaa\n'))
  )
  answerWhenQueueEmpty = () => Promise.resolve(ok('k-aaa\n'))
  sync.start()
  await tick(1)
  expect(sync.heartbeatSaid('devbox', 'claude')).toEqual(['tmp /x'])
  expect(sync.heartbeatSaid('devbox', 'codex')).toEqual(['home /h'])
  expect(sync.heartbeatSaid('devbox', 'agy')).toEqual([])
  expect([...sync.alive('devbox')]).toEqual(['aaa'])
  await tick(2000)
  expect(sync.connected('devbox')).toBe(false)
  expect(sync.heartbeatSaid('devbox', 'claude')).toEqual(['tmp /x'])
  await tick(2000)
  expect(sync.connected('devbox')).toBe(true)
  expect(sync.heartbeatSaid('devbox', 'claude')).toEqual([])
  answers.push(() => Promise.resolve(ok('tmp /y\n')))
  sync.pokeNow('devbox')
  await tick(1)
  expect(sync.heartbeatSaid('devbox', 'claude')).toEqual(['tmp /y'])
  pinned = []
  await tick(2000)
  expect(sync.heartbeatSaid('devbox', 'claude')).toEqual([])
})

// CC§2
it('pulls the slug of the path the machine resolved, not the one that was pinned', async () => {
  answerWhenQueueEmpty = () =>
    Promise.resolve(
      ok('k-aaa\n== /home/koh/api\nreal /mnt/disk2/api\ngit\nworktree /mnt/disk2/api\n\n')
    )
  sync.start()
  await tick(1)
  expect(rsyncFlags[0]).toContain('--include=/-mnt-disk2-api*/')
  expect(rsyncFlags[0]).not.toContain('--include=/-home-koh-api*/')

  await tick(2000)
  expect(rsyncFlags[2]).toContain('--include=/-mnt-disk2-api*/')
})

function copiedByRealRsync(flags: string[], filesOnTheMachine: string[]): string[] {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-mirror-'))
  try {
    const src = path.join(root, 'src')
    for (const f of filesOnTheMachine) {
      fs.mkdirSync(path.dirname(path.join(src, f)), { recursive: true })
      fs.writeFileSync(path.join(src, f), 'x')
    }
    const dst = path.join(root, 'dst')
    const r = spawnSync('rsync', ['-a', ...flags, `${src}/`, `${dst}/`], { encoding: 'utf8' })
    expect(r.stderr).toBe('')
    return fs
      .readdirSync(dst, { recursive: true, encoding: 'utf8' })
      .filter((f) => fs.statSync(path.join(dst, f)).isFile())
      .sort()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

// CC§2 PLATFORM§34
it("mirrors the workspace's transcripts, their title files and each session's own folder (subagent transcripts), and nothing of other projects", async () => {
  sync.start()
  await tick(1)
  expect(
    copiedByRealRsync(rsyncFlags[0], [
      '-home-koh-api/s1.jsonl',
      '-home-koh-api/s1.title',
      '-home-koh-api/notes.txt',
      '-home-koh-api/s1/subagents/agent-a.jsonl',
      '-home-koh-api--wt/s2.jsonl',
      '-srv-www/s3.jsonl',
      '-srv-www/s3/subagents/agent-b.jsonl'
    ])
  ).toEqual([
    '-home-koh-api--wt/s2.jsonl',
    '-home-koh-api/s1.jsonl',
    '-home-koh-api/s1.title',
    '-home-koh-api/s1/subagents/agent-a.jsonl'
  ])
})

const CLAUDE_CODE_CUTS_A_FOLDER_NAME_TO_ITS_FIRST_CHARS = 200
const folderClaudeCodeWritesFor = (cwd: string, suffixItAdds: string): string =>
  `${encodeCwd(cwd).slice(0, CLAUDE_CODE_CUTS_A_FOLDER_NAME_TO_ITS_FIRST_CHARS)}-${suffixItAdds}`
const LONG_WORKSPACE = `/home/koh/${'a-very-long-folder-name-'.repeat(9)}api`
const OTHER_LONG_PROJECT = `/home/koh/${'another-long-folder-name-'.repeat(9)}web`

// CC§2 PLATFORM§34
it('mirrors the transcripts of a workspace whose Claude Code folder name was cut to its first 200 characters plus a suffix, and of its worktrees, beside a short workspace, and nothing of other projects', async () => {
  expect(encodeCwd(LONG_WORKSPACE).length).toBeGreaterThan(
    CLAUDE_CODE_CUTS_A_FOLDER_NAME_TO_ITS_FIRST_CHARS
  )
  target = { ...target, paths: ['/home/koh/api', LONG_WORKSPACE] }
  sync.start()
  await tick(1)
  const long = folderClaudeCodeWritesFor(LONG_WORKSPACE, 'ezjn6r')
  const longWorktree = folderClaudeCodeWritesFor(
    `${LONG_WORKSPACE}/.claude/worktrees/fix`,
    '1r7vc7'
  )
  const otherLong = folderClaudeCodeWritesFor(OTHER_LONG_PROJECT, 'q8w2zx')
  expect(
    copiedByRealRsync(rsyncFlags[0], [
      `${long}/s1.jsonl`,
      `${long}/s1.title`,
      `${long}/s1/subagents/agent-a.jsonl`,
      `${longWorktree}/s2.jsonl`,
      '-home-koh-api/s3.jsonl',
      '-home-koh-api--claude-worktrees-wt/s4.jsonl',
      '-srv-www/s5.jsonl',
      `${otherLong}/s6.jsonl`
    ])
  ).toEqual(
    [
      `${long}/s1.jsonl`,
      `${long}/s1.title`,
      `${long}/s1/subagents/agent-a.jsonl`,
      `${longWorktree}/s2.jsonl`,
      '-home-koh-api/s3.jsonl',
      '-home-koh-api--claude-worktrees-wt/s4.jsonl'
    ].sort()
  )
})

it('asks about every folder pinned on the machine, and again at once after a poke', async () => {
  target = { ...target, paths: ['/home/koh/api', '/srv/www'] }
  sync.start()
  await tick(1)
  expect(scriptSent(runsFull[0])).toContain("'/home/koh/api' '/srv/www'")
  await tick(2000)
  expect(scriptSent(runsFull[1])).not.toContain('/srv/www')
  sync.pokeNow('devbox')
  await tick(1)
  expect(scriptSent(runsFull[2])).toContain('/srv/www')
})

it('U-HB-2: keeps the previous alive set when a round fails, only greys the dot and copies nothing', async () => {
  answers.push(() => Promise.resolve(ok('k-aaa\n')))
  sync.start()
  await tick(1)
  expect([...sync.alive('devbox')]).toEqual(['aaa'])

  answers.push(() => Promise.resolve({ code: 255, stdout: '', stderr: 'broken pipe' }))
  await tick(2000)
  expect([...sync.alive('devbox')]).toEqual(['aaa'])
  expect(sync.connected('devbox')).toBe(false)
  expect(rsyncs.length).toBe(2)
})

it("says why a machine is out of touch in ssh's own words, and forgets it once a round gets through", async () => {
  answers.push(() =>
    Promise.resolve({
      code: 255,
      stdout: '',
      stderr: 'ssh: connect to host devbox port 22: Connection refused\n'
    })
  )
  sync.start()
  await tick(1)
  expect(sync.problem('devbox')).toBe('ssh: connect to host devbox port 22: Connection refused')
  expect(changes).toEqual(['devbox'])

  answers.push(() => Promise.resolve(ok('')))
  await tick(2000)
  expect(sync.connected('devbox')).toBe(true)
  expect(sync.problem('devbox')).toBeUndefined()
  expect(changes).toEqual(['devbox', 'devbox'])
})

it('a machine that answers but whose sessions fail to copy says so, with the dot still on', async () => {
  sync.stop()
  sync = new RemoteSync({
    run: () => Promise.resolve(ok('')),
    rsync: () =>
      Promise.resolve({ code: 1, stdout: '', stderr: 'rsync(1): error: unexpected tag 103\n' }),
    targets: () => [target],
    heartbeatPieces: () => [],
    listen: () => () => {},
    onChange: (host) => changes.push(host)
  })
  sync.start()
  await tick(1)
  expect(sync.connected('devbox')).toBe(true)
  expect(sync.problem('devbox')).toMatch(/prints text when it starts/)
})

it('waits longer between tries the longer a machine stays out of reach, up to a minute, and a poke tries at once', async () => {
  answerWhenQueueEmpty = () => Promise.resolve({ code: 255, stdout: '', stderr: 'down' })
  sync.start()
  await tick(1)
  const triesWithin = async (ms: number): Promise<number> => {
    const before = runs.length
    await tick(ms)
    return runs.length - before
  }
  expect(await triesWithin(2000 + 4000 + 8000)).toBe(3)
  expect(await triesWithin(16_000 + 32_000 + 60_000 + 60_000)).toBe(4)
  sync.pokeNow('devbox')
  expect(await triesWithin(1)).toBe(1)
  expect(await triesWithin(2000)).toBe(1)
})

it('reports a session that left the tmux list only from a heartbeat that answered, never from a failed one', async () => {
  answers.push(() => Promise.resolve(ok('k-aaa\nk-bbb\n')))
  sync.start()
  await tick(1)
  expect(lefts).toEqual([])

  answers.push(() => Promise.resolve({ code: 255, stdout: '', stderr: 'broken pipe' }))
  await tick(2000)
  expect(lefts).toEqual([])

  answers.push(() => Promise.resolve(ok('k-bbb\n')))
  await tick(2000)
  expect(lefts).toEqual(['devbox:aaa'])

  answers.push(() => Promise.resolve(ok('k-bbb\n')))
  await tick(2000)
  expect(lefts).toEqual(['devbox:aaa'])
})

it("U-HB-3: greys the dot when ssh's own timeout kills the command (code null)", async () => {
  answers.push(() => Promise.resolve(ok('k-aaa\n')))
  sync.start()
  await tick(1)
  let settle = (): void => {}
  answers.push(
    () =>
      new Promise<RunResult>((res) => (settle = () => res({ code: null, stdout: '', stderr: '' })))
  )
  await tick(2000)
  expect(sync.connected('devbox')).toBe(true)
  settle()
  await tick(1)
  expect(sync.connected('devbox')).toBe(false)
  expect([...sync.alive('devbox')]).toEqual(['aaa'])
})

it('U-HB-3: polls every 2s while a session on the machine works or waits for approval, still for 30s after it stops, then every 5s while a tab there is open, and every 20s with none', async () => {
  sync.start()
  await tick(1)
  const working = runs.length
  await tick(6000)
  expect(runs.length - working).toBe(3)

  target = { ...target, busy: false }
  const stopped = runs.length
  await tick(30_000)
  expect(runs.length - stopped).toBe(15)
  const idleStart = runs.length
  await tick(10_000)
  expect(runs.length - idleStart).toBe(2)

  target = { ...target, hasTabs: false }
  await tick(5000)
  const noTabs = runs.length
  await tick(40_000)
  expect(runs.length - noTabs).toBe(2)
})

it('asks an idle machine at once when the person types into one of its tabs, then every 2s for 30s; typing between 2s rounds adds none', async () => {
  target = { ...target, busy: false }
  sync.start()
  await tick(1)
  await tick(40_000)
  const idle = runs.length
  sync.typedInto('devbox')
  await tick(1)
  expect(runs.length).toBe(idle + 1)
  sync.typedInto('devbox')
  await tick(1000)
  sync.typedInto('devbox')
  await tick(1000)
  expect(runs.length).toBe(idle + 2)
  await tick(30_000)
  const after = runs.length
  await tick(5000)
  expect(runs.length - after).toBe(1)
})

it('while a session on the machine works or was just typed into, a hook landing there starts a round at once (rounds kept 0.3 s apart), through one bell per machine that goes once the machine falls quiet, drops off or has no agent tab; a ring alone never keeps it going', async () => {
  answerWhenQueueEmpty = () => Promise.resolve(ok('k-aaa\n'))
  sync.start()
  await tick(1)
  expect(liveBells()).toHaveLength(1)
  await tick(1000)

  const before = runs.length
  liveBells()[0].ring()
  await tick(1)
  expect(runs.length).toBe(before + 1)
  expect(rsyncs.slice(-2)).toEqual(['devbox .claude/projects', 'devbox .koloft/hook-sessions'])
  liveBells()[0].ring()
  await tick(1)
  expect(runs.length).toBe(before + 1)
  await tick(500)
  expect(runs.length).toBe(before + 2)

  liveBells()[0].end()
  await tick(2000)
  expect(liveBells()).toHaveLength(0)
  await tick(60_000)
  expect(liveBells()).toHaveLength(1)

  answerWhenQueueEmpty = () => Promise.resolve({ code: 255, stdout: '', stderr: 'down' })
  await tick(2000)
  expect(liveBells()).toHaveLength(0)
  answerWhenQueueEmpty = () => Promise.resolve(ok('k-aaa\n'))
  sync.pokeNow('devbox')
  await tick(1)
  expect(liveBells()).toHaveLength(1)

  target = { ...target, busy: false }
  await tick(20_000)
  liveBells()[0].ring()
  await tick(12_000)
  expect(liveBells()).toHaveLength(0)
  sync.typedInto('devbox')
  await tick(5000)
  expect(liveBells()).toHaveLength(1)

  target = { ...target, agentTabs: false }
  await tick(2000)
  expect(liveBells()).toHaveLength(0)
  const roundsBefore = runs.length
  while (runs.length === roundsBefore) await tick(10)
  const afterSilenced = runs.length
  bells[bells.length - 1].ring()
  await tick(500)
  expect(runs.length).toBe(afterSilenced)
})

it('hands on a request the open line to the machine says, at once and whole, while the round under way is still stuck copying the session files and has not come to the hook folder', async () => {
  let transcripts = '1 10'
  answerWhenQueueEmpty = () =>
    Promise.resolve(ok(`transcripts ${transcripts}\nhooks 7 70\nk-aaa\n`))
  sync.start()
  await tick(1)
  transcripts = '2 11'
  rsyncGate = new Promise(() => {})
  const copied = rsyncs.length
  await tick(2000)
  expect(rsyncs.slice(copied)).toEqual(['devbox .claude/projects'])

  liveBells()[0].says('request req-r1.json pty-a e30= - -')
  liveBells()[0].ring()
  expect(bellSaid).toEqual(['devbox: request req-r1.json pty-a e30= - -'])
  await tick(5000)
  expect(rsyncs.slice(copied)).toEqual(['devbox .claude/projects'])
  expect(bellSilent).toEqual([])
})

const HEARTBEAT_RAN_OUT_OF_TIME: RunResult = { code: null, stdout: '', stderr: '' }
const LINK_BROKE: RunResult = { code: 255, stdout: '', stderr: 'broken pipe' }
const LONGER_THAN_A_MACHINE_STAYS_FAST_MS = 60_000

it.each([
  ['come through', ok('')],
  ['fail another way', { code: 23, stdout: '', stderr: 'rsync error' }],
  [
    'are refused by a full connection',
    {
      code: 255,
      stdout: '',
      stderr: 'mux_client_request_session: session request failed: Session open refused by peer'
    }
  ]
])(
  'keeps the one open line to a machine that went quiet while its copies run out of time, and closes it, saying so, once they %s',
  async (_how, copiesNow) => {
    sync.start()
    await tick(1)
    const line = liveBells()[0]
    target = { ...target, busy: false }
    rsyncAnswer = { code: null, stdout: '', stderr: '' }
    await tick(LONGER_THAN_A_MACHINE_STAYS_FAST_MS)
    expect(liveBells()).toEqual([line])
    expect(bells).toHaveLength(1)
    expect(bellSilent).toEqual([])

    rsyncAnswer = copiesNow
    await tick(10_000)
    expect(liveBells()).toEqual([])
    expect(bellSilent).toEqual(['devbox'])
  }
)

it('keeps the open line across a heartbeat that ran out of time, still handing on what it says, and closes it, saying so, once the link broke, or once no agent tab is left there', async () => {
  const roundAnswers = async (answer: RunResult): Promise<void> => {
    answerWhenQueueEmpty = () => Promise.resolve(answer)
    sync.pokeNow('devbox')
    await tick(1)
  }
  sync.start()
  await tick(1)
  const line = liveBells()[0]
  await roundAnswers(HEARTBEAT_RAN_OUT_OF_TIME)
  expect(sync.connected('devbox')).toBe(false)
  expect(liveBells()).toEqual([line])
  line.says('request-taken-back req-r1.json')
  expect(bellSaid).toEqual(['devbox: request-taken-back req-r1.json'])
  expect(bellSilent).toEqual([])

  await roundAnswers(LINK_BROKE)
  expect(liveBells()).toEqual([])
  expect(bellSilent).toEqual(['devbox'])

  await roundAnswers(ok('k-aaa\n'))
  expect(liveBells()).toHaveLength(1)
  target = { ...target, agentTabs: false }
  await roundAnswers(HEARTBEAT_RAN_OUT_OF_TIME)
  expect(liveBells()).toEqual([])
  expect(bellSilent).toEqual(['devbox', 'devbox'])
})

it('says that the open line fell silent when it ends on its own, and when the sync stops', async () => {
  sync.start()
  await tick(1)
  liveBells()[0].end()
  expect(bellSilent).toEqual(['devbox'])
  sync.pokeNow('devbox')
  await tick(1)
  expect(liveBells()).toHaveLength(1)
  sync.stop()
  expect(bellSilent).toEqual(['devbox', 'devbox'])
})

it('pulls a folder only when the heartbeat shows its files changed, and again after a failed pull or a poke', async () => {
  let transcripts = '1 10'
  let hooks = '7 70'
  answerWhenQueueEmpty = () =>
    Promise.resolve(ok(`transcripts ${transcripts}\nhooks ${hooks}\nk-aaa\n`))
  const pulledInRound = async (): Promise<string[]> => {
    const before = rsyncs.length
    await tick(2000)
    return rsyncs.slice(before)
  }
  sync.start()
  await tick(1)
  expect(rsyncs).toEqual(['devbox .claude/projects', 'devbox .koloft/hook-sessions'])
  expect(await pulledInRound()).toEqual([])

  hooks = '8 71'
  expect(await pulledInRound()).toEqual(['devbox .koloft/hook-sessions'])
  transcripts = '2 11'
  expect(await pulledInRound()).toEqual(['devbox .claude/projects'])

  transcripts = '3 12'
  rsyncAnswer = { code: 23, stdout: '', stderr: 'rsync error: some files could not be transferred' }
  expect(await pulledInRound()).toEqual(['devbox .claude/projects'])
  rsyncAnswer = ok('')
  expect(await pulledInRound()).toEqual(['devbox .claude/projects'])
  expect(await pulledInRound()).toEqual([])

  sync.pokeNow('devbox')
  await tick(1)
  expect(rsyncs.slice(-2)).toEqual(['devbox .claude/projects', 'devbox .koloft/hook-sessions'])
})

describe('while old transcripts too big for one copy are still coming over', () => {
  const RAN_OUT_OF_TIME: RunResult = { code: null, stdout: '', stderr: '' }
  const LINK_DROPPED: RunResult = { code: 255, stdout: '', stderr: 'broken pipe' }
  const OLD = '-home-koh-api/0-old.jsonl'
  const OPEN = '-home-koh-api/open.jsonl'
  let roundBeganAt: number
  let statesWaited: number[]

  function startCopyingWith(
    copy: (brings: string[], timeoutMs: number) => Promise<RunResult>
  ): void {
    statesWaited = []
    sync = new RemoteSync({
      run: () => {
        roundBeganAt = Date.now()
        return Promise.resolve(ok('k-open\n'))
      },
      rsync: (_host, remoteDir, _localDir, flags, timeoutMs) =>
        remoteDir === '.koloft/hook-sessions'
          ? Promise.resolve(ok(''))
          : copy(copiedByRealRsync(flags, [OLD, OPEN]), timeoutMs),
      listen: () => () => {},
      targets: () => [target],
      heartbeatPieces: () => [],
      onChange: () => {},
      onHooksPulled: () => statesWaited.push(Date.now() - roundBeganAt)
    })
    sync.start()
  }

  // PLATFORM§34
  it('a dropped ssh link leaves the open sessions first in the next round, whether it cut the copy of the old ones or of the open ones, and one that cut the open ones ends the copying of that folder for the round', async () => {
    let copies: string[][] = []
    let openEnds = ok('')
    let oldEnd = RAN_OUT_OF_TIME
    const copiesOfTheRoundWithin = async (ms: number): Promise<string[][]> => {
      copies = []
      await tick(ms)
      return copies
    }
    startCopyingWith((brings) => {
      copies.push(brings)
      return Promise.resolve(brings.includes(OLD) ? oldEnd : openEnds)
    })
    expect(await copiesOfTheRoundWithin(1)).toEqual([[OLD, OPEN]])
    oldEnd = LINK_DROPPED
    expect(await copiesOfTheRoundWithin(2000)).toEqual([[OPEN], [OLD, OPEN]])
    openEnds = LINK_DROPPED
    expect(await copiesOfTheRoundWithin(2000)).toEqual([[OPEN]])
    openEnds = ok('')
    expect(await copiesOfTheRoundWithin(2000)).toEqual([[OPEN], [OLD, OPEN]])
  })

  // PLATFORM§34
  it('session states, which come with the hook folder, wait for no more than the time limit of one copy in a round, whatever share of it the open sessions’ own files took, and the old ones get what is left of it', async () => {
    let openFilesTakeMs = Infinity
    let oldOnesCopiedForMs = 0
    const copyTaking = async (ms: number, timeoutMs: number): Promise<RunResult> => {
      await new Promise((done) => setTimeout(done, Math.min(ms, timeoutMs)))
      return ms <= timeoutMs ? ok('') : RAN_OUT_OF_TIME
    }
    const oldOnesCopiedInRound = async (n: number): Promise<number> => {
      oldOnesCopiedForMs = 0
      for (let i = 0; i < 40 && statesWaited.length < n; i++) await tick(1000)
      expect(statesWaited).toHaveLength(n)
      expect(statesWaited[n - 1]).toBeLessThanOrEqual(A_COPY_IS_STOPPED_AFTER_MS)
      return oldOnesCopiedForMs
    }
    startCopyingWith(async (brings, timeoutMs) => {
      if (!brings.includes(OLD)) return copyTaking(openFilesTakeMs, timeoutMs)
      const began = Date.now()
      const ended = await copyTaking(Infinity, timeoutMs)
      oldOnesCopiedForMs = Date.now() - began
      return ended
    })
    expect(await oldOnesCopiedInRound(1)).toBe(A_COPY_IS_STOPPED_AFTER_MS)
    expect(await oldOnesCopiedInRound(2)).toBe(0)
    openFilesTakeMs = A_COPY_IS_STOPPED_AFTER_MS * 0.75
    expect(await oldOnesCopiedInRound(3)).toBe(A_COPY_IS_STOPPED_AFTER_MS * 0.25)
  })
})

it('copies no folder the machine says holds no files, so a machine that never ran a Claude Code session shows no sync problem', async () => {
  target.extraPulls = [{ from: '.gemini/brain', to: '/ud/remote/devbox/brain', flags: [] }]
  answerWhenQueueEmpty = () => Promise.resolve(ok('transcripts \nhooks 7 70\nextra \nk-aaa\n'))
  sync.start()
  await tick(1)
  await tick(2000)
  expect(rsyncs).toEqual(['devbox .koloft/hook-sessions'])
  expect(sync.problem('devbox')).toBeUndefined()
})

// PLATFORM§34
it('usage history too big for one copy holds up no round: while it copies, each round still asks the machine, brings the session states over and hands them on, one usage folder copies at a time and none twice, and one cut off goes on with the next round and shows no sync problem', async () => {
  sync.stop()
  const usage = ['.koloft/codex-home/sessions', '.koloft/codex-home/archived_sessions']
  let asked = 0
  let handedOn = 0
  const usageCopies: string[] = []
  let endTheCopy = (_answer: RunResult): void => {}
  const cutOff: RunResult = { code: null, stdout: '', stderr: 'timed out' }
  sync = new RemoteSync({
    run: () => {
      asked++
      return Promise.resolve(
        ok(`transcripts 1 10\nhooks ${asked} 70\nextra 5 50\nextra 6 60\nk-aaa\n`)
      )
    },
    rsync: (_host, remoteDir) => {
      if (!usage.includes(remoteDir)) return Promise.resolve(ok(''))
      usageCopies.push(remoteDir)
      return new Promise((done) => (endTheCopy = done))
    },
    listen: () => () => {},
    targets: () => [target],
    heartbeatPieces: () => [],
    onChange: () => {},
    onHooksPulled: () => handedOn++
  })
  target.extraPulls = usage.map((from) => ({ from, to: '/ud/x', flags: [], holdsUpNoRound: true }))
  sync.start()
  await tick(1)
  expect([asked, handedOn]).toEqual([1, 1])
  await tick(6000)
  expect([asked, handedOn]).toEqual([4, 4])
  expect(usageCopies).toEqual([usage[0]])

  endTheCopy(cutOff)
  await tick(1)
  expect(usageCopies).toEqual(usage)
  endTheCopy(ok(''))
  await tick(2000)
  expect(usageCopies).toEqual([...usage, usage[0]])
  expect(sync.problem('devbox')).toBeUndefined()
  endTheCopy(ok(''))
  await tick(4000)
  expect(usageCopies).toHaveLength(3)
  expect(handedOn).toBe(asked)
})

it('pulls an extra folder (agy’s brain) only when its own stamp changed, with the flags it was given', async () => {
  target.extraPulls = [{ from: '.gemini/brain', to: '/ud/remote/devbox/brain', flags: ['-m'] }]
  let brain = '5 50'
  answerWhenQueueEmpty = () =>
    Promise.resolve(ok(`transcripts 1 10\nhooks 7 70\nextra ${brain}\nk-aaa\n`))
  const pulledInRound = async (): Promise<string[]> => {
    const before = rsyncs.length
    await tick(2000)
    return rsyncs.slice(before)
  }
  sync.start()
  await tick(1)
  expect(rsyncs).toEqual([
    'devbox .claude/projects',
    'devbox .gemini/brain',
    'devbox .koloft/hook-sessions'
  ])
  expect(rsyncFlags[1]).toEqual(['-m'])
  expect(scriptSent(runsFull[0])).toContain("'1' '.gemini/brain'")
  expect(await pulledInRound()).toEqual([])

  brain = '6 51'
  expect(await pulledInRound()).toEqual(['devbox .gemini/brain'])
})

it('copies the extra folders two at a time beside the transcripts, the hooks only once the transcripts are in, and follows the copies once all have ended, a copy that threw included and tried again next round', async () => {
  sync.stop()
  const started: string[] = []
  const finish = new Map<string, () => void>()
  const followed: string[] = []
  sync = new RemoteSync({
    run: () =>
      Promise.resolve(
        ok('transcripts 1 10\nhooks 7 70\nextra 5 50\nextra 6 60\nextra 8 80\nk-aaa\n')
      ),
    rsync: (_host, remoteDir) => {
      started.push(remoteDir)
      return new Promise((done, fail) =>
        finish.set(remoteDir, () =>
          remoteDir === '.extra/sessions' ? fail(new Error('EACCES: mkdir')) : done(ok(''))
        )
      )
    },
    listen: () => () => {},
    targets: () => [target],
    heartbeatPieces: () => [],
    onChange: () => {},
    onHooksPulled: (host) => followed.push(host)
  })
  target.extraPulls = [
    { from: '.gemini/brain', to: '/ud/remote/devbox/brain', flags: [] },
    { from: '.extra/sessions', to: '/ud/remote/devbox/extra', flags: [] },
    { from: '.codex/sessions', to: '/ud/remote/devbox/codex', flags: [] }
  ]
  sync.start()
  await tick(1)
  expect(started).toEqual(['.claude/projects', '.gemini/brain', '.extra/sessions'])

  finish.get('.extra/sessions')?.()
  await tick(1)
  expect(started.at(-1)).toBe('.codex/sessions')

  finish.get('.claude/projects')?.()
  await tick(1)
  expect(started.at(-1)).toBe('.koloft/hook-sessions')

  finish.get('.koloft/hook-sessions')?.()
  finish.get('.gemini/brain')?.()
  await tick(1)
  expect(followed).toEqual([])

  finish.get('.codex/sessions')?.()
  await tick(1)
  expect(followed).toEqual(['devbox'])
  expect(sync.problem('devbox')).toContain('EACCES')

  const before = started.length
  await tick(2000)
  expect(started.slice(before)).toEqual(['.extra/sessions'])
})

// PLATFORM§34
describe('once a copy is refused by a full ssh master', () => {
  const LONGER_THAN_TWO_ROUNDS_MS = 5000
  const USAGE = '.koloft/codex-home/sessions'
  let started: string[]
  let inFlight: number
  let mostAtOnce: number
  let usageTakesMs: number

  beforeEach(() => {
    sync.stop()
    started = []
    inFlight = 0
    mostAtOnce = 0
    let round = 0
    let refused = false
    sync = new RemoteSync({
      run: () => {
        round++
        return Promise.resolve(
          ok(
            `transcripts ${round} 10\nhooks ${round} 70\nextra ${round} 50\nextra ${round} 60\nextra ${round} 80\nk-aaa\n`
          )
        )
      },
      rsync: (_host, remoteDir) => {
        started.push(remoteDir)
        mostAtOnce = Math.max(mostAtOnce, ++inFlight)
        const answer: RunResult = refused
          ? ok('')
          : {
              code: 255,
              stdout: '',
              stderr:
                'mux_client_request_session: session request failed: Session open refused by peer\npuser@devbox: Permission denied (password).\n'
            }
        refused = true
        return new Promise((done) =>
          setTimeout(
            () => {
              inFlight--
              done(answer)
            },
            remoteDir === USAGE ? usageTakesMs : 50
          )
        )
      },
      listen: () => () => {},
      targets: () => [target],
      heartbeatPieces: () => [],
      onChange: () => {},
      onHooksPulled: () => started.push('states handed on')
    })
    target.extraPulls = [
      { from: '.gemini/brain', to: '/ud/remote/devbox/brain', flags: [] },
      { from: USAGE, to: '/ud/remote/devbox/usage', flags: [], holdsUpNoRound: true },
      { from: '.codex/sessions', to: '/ud/remote/devbox/codex', flags: [] }
    ]
  })

  it('that machine copies one folder at a time from the next round on: the transcripts, then the hooks, then each extra folder, and usage history only once the session states were handed on, with the next round waiting for it', async () => {
    usageTakesMs = 50
    sync.start()
    await tick(500)
    expect(mostAtOnce).toBe(4)

    started.length = 0
    mostAtOnce = 0
    usageTakesMs = LONGER_THAN_TWO_ROUNDS_MS
    await tick(2500)
    const oneRound = [
      '.claude/projects',
      '.koloft/hook-sessions',
      '.gemini/brain',
      '.codex/sessions',
      'states handed on',
      USAGE
    ]
    expect(started).toEqual(oneRound)
    await tick(LONGER_THAN_TWO_ROUNDS_MS + 2500)
    expect(started).toEqual([...oneRound, ...oneRound])
    expect(mostAtOnce).toBe(1)
  })

  it('nothing copies there beside usage history that was still copying when that happened', async () => {
    usageTakesMs = LONGER_THAN_TWO_ROUNDS_MS
    sync.start()
    await tick(500)
    expect(inFlight).toBe(1)
    mostAtOnce = inFlight
    await tick(LONGER_THAN_TWO_ROUNDS_MS + 2500)
    expect(mostAtOnce).toBe(1)
  })
})

it('pulls the transcripts again when the pinned path resolves to another folder, even if the stamp matches', async () => {
  let real = '/home/koh/api'
  answerWhenQueueEmpty = () =>
    Promise.resolve(ok(`transcripts 1 10\nhooks 7 70\n== /home/koh/api\nreal ${real}\n`))
  sync.start()
  await tick(1)
  await tick(2000)
  const before = rsyncFlags.length
  real = '/mnt/disk2/api'
  await tick(18_000)
  const pulled = rsyncFlags.slice(before).find((f) => f.includes('--include=/-mnt-disk2-api*/'))
  expect(pulled).toBeDefined()
})

it('stops polling a machine that is no longer pinned', async () => {
  let pinned = [target]
  sync.stop()
  sync = new RemoteSync({
    run: (host) => {
      runs.push(host)
      return Promise.resolve(ok('k-aaa\n'))
    },
    rsync: () => Promise.resolve(ok('')),
    listen: () => () => {},
    targets: () => pinned,
    heartbeatPieces: () => [],
    onChange: () => {}
  })
  sync.start()
  await tick(1)
  expect(runs.length).toBeGreaterThan(0)
  pinned = []
  await tick(3000)
  const after = runs.length
  await tick(10_000)
  expect(runs.length).toBe(after)
  expect(sync.connected('devbox')).toBe(false)
})

it('a wait for the next pull ends only after a round that started after it, since a round already under way may have copied the files before', async () => {
  sync.start()
  await tick(1)
  let release = (): void => {}
  answers.push(() => new Promise<RunResult>((res) => (release = () => res(ok('')))))
  await tick(2000)
  let done = false
  void sync.nextPullDone('devbox').then(() => (done = true))
  release()
  await tick(1)
  expect(done).toBe(false)
  await tick(2000)
  expect(done).toBe(true)
})

describe('asked to bring in what a machine’s hooks wrote up to now', () => {
  const DOWN: RunResult = { code: 255, stdout: '', stderr: 'down' }
  const asked = (): { said?: boolean } => {
    const answer: { said?: boolean } = {}
    void sync.hooksPulledFromNowOn('devbox').then((said) => (answer.said = said))
    return answer
  }

  it('an idle machine is asked at once, and it says yes once the hook files are copied, or when they have not changed', async () => {
    target = { ...target, busy: false, hasTabs: false }
    let hooks = '7 70'
    answerWhenQueueEmpty = () => Promise.resolve(ok(`transcripts 1 10\nhooks ${hooks}\nk-aaa\n`))
    sync.start()
    await tick(1)
    const unchanged = asked()
    await tick(1)
    expect(unchanged.said).toBe(true)

    hooks = '8 80'
    let copied = (): void => {}
    hookPullGate = new Promise((done) => (copied = done))
    const changed = asked()
    await tick(500)
    expect(changed.said).toBeUndefined()
    copied()
    await tick(1)
    expect(changed.said).toBe(true)
  })

  it.each([
    ['yes when the round after it copies them', ok(''), true],
    ['no when the round after it does not reach the machine', DOWN, false]
  ])('a round already under way does not count: it says %s', async (_what, next, said) => {
    sync.start()
    await tick(1)
    let underWayEnds = (): void => {}
    let nextEnds = (): void => {}
    answers.push(
      () => new Promise<RunResult>((done) => (underWayEnds = () => done(ok('')))),
      () => new Promise<RunResult>((done) => (nextEnds = () => done(next)))
    )
    await tick(2000)
    const answer = asked()
    await tick(100)
    underWayEnds()
    await tick(100)
    expect(answer.said).toBeUndefined()
    nextEnds()
    await tick(1)
    expect(answer.said).toBe(said)
  })

  it('it says no when the machine answers but its hook files cannot be copied', async () => {
    sync.start()
    await tick(1)
    rsyncAnswer = { code: 12, stdout: '', stderr: 'rsync error' }
    const answer = asked()
    await tick(1)
    expect(answer.said).toBe(false)
  })

  it('it says no after 10 seconds without the files', async () => {
    sync.start()
    await tick(1)
    hookPullGate = new Promise(() => {})
    const answer = asked()
    await tick(9_900)
    expect(answer.said).toBeUndefined()
    await tick(200)
    expect(answer.said).toBe(false)
  })
})

it('a watched path is stamped on every heartbeat: the first stamp is only the baseline, a changed one fires once, and an unwatched path is no longer asked', async () => {
  const file = '/home/koh/api/notes.md'
  let stamp = '1.0 3'
  answerWhenQueueEmpty = () => {
    const asked = scriptSent(runsFull[runsFull.length - 1]).includes(file)
    return Promise.resolve(ok(asked ? `stamp ${stamp}\nk-aaa\n` : 'k-aaa\n'))
  }
  const seen: string[] = []
  sync.watch('devbox', file, (s) => seen.push(s))
  sync.start()
  await tick(1)
  await tick(2000)
  expect(seen).toEqual([])

  stamp = '2.0 4'
  await tick(2000)
  expect(seen).toEqual(['2.0 4'])
  await tick(2000)
  expect(seen).toEqual(['2.0 4'])

  stamp = ''
  await tick(2000)
  expect(seen).toEqual(['2.0 4', ''])

  sync.unwatch('devbox', file)
  await tick(2000)
  expect(scriptSent(runsFull[runsFull.length - 1])).not.toContain(file)
})

describe('a path watched again', () => {
  const dir = '/home/koh/api/src'
  let stamp = '1.0 3'
  const seen: string[] = []
  const watch = (keep: boolean): void => sync.watch('devbox', dir, (s) => seen.push(s), keep)
  beforeEach(() => {
    stamp = '1.0 3'
    seen.length = 0
    answerWhenQueueEmpty = () => {
      const asked = scriptSent(runsFull[runsFull.length - 1]).includes(dir)
      return Promise.resolve(ok(asked ? `stamp ${stamp}\nk-aaa\n` : 'k-aaa\n'))
    }
  })

  it('by a watcher that keeps its stamp reports a change once when the stamp moved while unwatched, and nothing when it did not', async () => {
    watch(true)
    sync.start()
    await tick(1)
    sync.unwatch('devbox', dir)
    await tick(2000)
    watch(true)
    await tick(2000)
    expect(seen).toEqual([])
    sync.unwatch('devbox', dir)

    stamp = '2.0 4'
    await tick(2000)
    watch(true)
    await tick(2000)
    expect(seen).toEqual(['2.0 4'])
    await tick(2000)
    expect(seen).toEqual(['2.0 4'])
  })

  it('by a watcher that keeps its stamp reports a change once even when it was unwatched before its first stamp', async () => {
    watch(true)
    sync.unwatch('devbox', dir)
    sync.start()
    await tick(1)
    watch(true)
    await tick(2000)
    expect(seen).toEqual(['1.0 3'])
  })

  it('by a watcher that keeps its stamp still reports a change made while unwatched when a plain watcher of the same path came back first', async () => {
    watch(true)
    sync.start()
    await tick(1)
    sync.unwatch('devbox', dir)
    stamp = '2.0 4'
    await tick(2000)
    watch(false)
    await tick(2000)
    watch(true)
    await tick(2000)
    expect(seen).toEqual(['2.0 4'])
  })

  it('by a watcher that keeps its stamp asks an idle machine at once, not at its next idle round', async () => {
    target = { ...target, busy: false, hasTabs: false }
    watch(true)
    sync.start()
    await tick(1)
    sync.unwatch('devbox', dir)
    stamp = '2.0 4'
    await tick(60_000)
    const idle = runs.length
    watch(true)
    await tick(1)
    expect(runs.length).toBe(idle + 1)
    expect(seen).toEqual(['2.0 4'])
  })

  it('by a plain watcher takes its first stamp as the baseline, whatever moved while it was unwatched', async () => {
    watch(false)
    sync.start()
    await tick(1)
    sync.unwatch('devbox', dir)
    stamp = '2.0 4'
    await tick(2000)
    watch(false)
    await tick(2000)
    expect(seen).toEqual([])
  })
})

it('unwatchAll drops every watched path at once, however many times each was watched, so a reloaded window leaves none stamped', async () => {
  const file = '/home/koh/api/notes.md'
  const dir = '/home/koh/api/src'
  sync.watch('devbox', file, () => {})
  sync.watch('devbox', file, () => {})
  sync.watch('devbox', dir, () => {})
  sync.start()
  await tick(1)
  expect(scriptSent(runsFull[runsFull.length - 1])).toContain(dir)

  sync.unwatchAll()
  await tick(2000)
  const sent = scriptSent(runsFull[runsFull.length - 1])
  expect(sent).not.toContain(file)
  expect(sent).not.toContain(dir)
})

it("the wait for a machine's first heartbeat ends when that first round ends, answered or not, and later waits end at once without a round of their own", async () => {
  let answer = (): void => {}
  answers.push(
    () =>
      new Promise<RunResult>(
        (res) => (answer = () => res({ code: 255, stdout: '', stderr: 'down' }))
      )
  )
  sync.start()
  await tick(1)
  let done = false
  void sync.firstRoundDone('devbox').then(() => (done = true))
  await tick(1)
  expect(done).toBe(false)
  answer()
  await tick(1)
  expect(done).toBe(true)
  const before = runs.length
  await sync.firstRoundDone('devbox')
  expect(runs.length).toBe(before)
})

it('a wait for the first round ends when the sync stops before that round runs, so a launch waiting on it is not stuck', async () => {
  let done = false
  void sync.firstRoundDone('devbox').then(() => (done = true))
  sync.stop()
  await tick(1)
  expect(runs).toEqual([])
  expect(done).toBe(true)
})

describe('the hook mirror as Koloft found it before its first pull of this run', () => {
  let mirror: string
  let log: string
  let hookPull: RunResult
  let hooksPulled: string[]
  const pullExits = (code: number): RunResult => ({ code, stdout: '', stderr: 'rsync error' })

  beforeEach(() => {
    hooksPulled = []
    sync.stop()
    mirror = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-sync-mirror-'))
    log = path.join(mirror, 'pty-a.status.jsonl')
    fs.writeFileSync(log, '{"event":"prompt"}\n')
    target.mirrorHookDir = mirror
    hookPull = ok('')
    sync = new RemoteSync({
      run: () => Promise.resolve(ok('')),
      rsync: (_host, remoteDir) =>
        Promise.resolve(remoteDir === '.koloft/hook-sessions' ? hookPull : ok('')),
      listen: () => () => {},
      targets: () => [target],
      heartbeatPieces: () => [],
      onChange: () => {},
      onHooksPulled: (host) => hooksPulled.push(host)
    })
  })

  afterEach(() => {
    fs.rmSync(mirror, { recursive: true, force: true })
  })

  it('remembers the size of each mirrored file as it was before the first pull, not what any pull of this run brought in, and a file the mirror did not hold then as empty', async () => {
    const heldAtTheQuit = fs.statSync(log).size
    sync.start()
    await tick(1)
    fs.appendFileSync(log, '{"event":"stop"}\n')
    fs.writeFileSync(path.join(mirror, 'pty-b.status.jsonl'), '{"event":"prompt"}\n')
    await tick(2000)
    expect(sync.sizeInTheMirrorBeforeThisRun(log)).toBe(heldAtTheQuit)
    expect(sync.sizeInTheMirrorBeforeThisRun(path.join(mirror, 'pty-b.status.jsonl'))).toBe(0)
  })

  it('counts a file as come to the mirror this run only once a round noted what the mirror held, and never one it held then, pulled again or not', async () => {
    const [before, since] = ['req-before.json', 'req-since.json'].map((f) => path.join(mirror, f))
    fs.writeFileSync(before, '{}')
    expect(sync.cameToTheMirrorThisRun('devbox', since)).toBe(false)
    sync.start()
    await tick(1)
    for (const file of [before, since]) fs.writeFileSync(file, '{"argv":["help"]}')
    await tick(2000)
    expect(sync.cameToTheMirrorThisRun('devbox', before)).toBe(false)
    expect(sync.cameToTheMirrorThisRun('devbox', since)).toBe(true)
  })

  for (const code of [12, 255])
    it(`says the mirror was pulled this run only once a pull of the hook folder ran, not while the machine answers its heartbeat and that pull fails with exit ${code}`, async () => {
      hookPull = pullExits(code)
      sync.start()
      await tick(1)
      expect(sync.connected('devbox')).toBe(true)
      expect(sync.mirrorPulledThisRun('devbox')).toBe(false)
      expect(hooksPulled).toEqual([])
      const heldAtTheQuit = fs.statSync(log).size
      fs.appendFileSync(log, '{"event":"stop"}\n')
      hookPull = ok('')
      await tick(2000)
      expect(sync.mirrorPulledThisRun('devbox')).toBe(true)
      expect(hooksPulled).toContain('devbox')
      expect(sync.sizeInTheMirrorBeforeThisRun(log)).toBe(heldAtTheQuit)
    })

  // PLATFORM§34
  for (const code of [23, 24])
    it(`says the mirror was pulled this run when the pull of the hook folder exits ${code}, having copied every file but one it could not read or that vanished`, async () => {
      hookPull = pullExits(code)
      sync.start()
      await tick(1)
      expect(sync.mirrorPulledThisRun('devbox')).toBe(true)
      expect(hooksPulled).toEqual(['devbox'])
    })
})

describe('pokeNow', () => {
  it('runs a round at once instead of waiting out the interval', async () => {
    target = { ...target, busy: false }
    sync.start()
    await tick(1)
    const before = runs.length
    sync.pokeNow('devbox')
    await tick(1)
    expect(runs.length).toBe(before + 1)
  })
})

describe('launchMode: attaching to a gone session kills the tab, and a kill Koloft only asked for is no proof the session ended', () => {
  it('attaches only to a session the machine itself reported', () => {
    const alive = new Set(['aaa'])
    const none = new Set<string>()
    expect(launchMode({ alive, killed: none, sessionId: 'aaa' })).toBe('attach')
    expect(launchMode({ alive, killed: none, sessionId: 'bbb' })).toBe('start')
  })

  it('starts a session Koloft just killed, however stale the alive set is (⇧⌘R kills and relaunches in one breath)', () => {
    expect(
      launchMode({ alive: new Set(['aaa']), killed: new Set(['aaa']), sessionId: 'aaa' })
    ).toBe('start')
  })

  it('E-RW-12: leaves the observed set alone, so a kill that never landed (⌘W with ssh down) cannot cool a row', async () => {
    answers.push(() => Promise.resolve(ok('k-aaa\n')))
    sync.start()
    await tick(1)
    answers.push(() => Promise.resolve({ code: 255, stdout: '', stderr: 'no route to host' }))
    await tick(2000)
    expect([...sync.alive('devbox')]).toEqual(['aaa'])
    expect(sync.connected('devbox')).toBe(false)
  })
})
