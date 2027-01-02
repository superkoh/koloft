import { describe, expect, it, vi } from 'vitest'
import {
  CronRunner,
  RUNS_LEFT_WAITING_AT_MOST,
  worktreeNameFor,
  type CarryOn,
  type LaunchRequest,
  type LaunchResult,
  type RunnerDeps
} from '../../../../src/plugins/scheduled-tasks/main/cronRunner'
import {
  AGENT_NO_LONGER_SUPPORTED_NOTE,
  sanitizeCron
} from '../../../../src/plugins/scheduled-tasks/main/cronStore'
import { TICK_MS, WAKE_DELAY_MS } from '../../../../src/plugins/scheduled-tasks/main/cronScheduler'
import type { TidyResult } from '../../../../src/core/worktree'
import {
  askOnlyWhatTheOwnerMustDecide,
  histText,
  histWhen,
  lastRunOf
} from '../../../../src/shared/cronHistory'
import { slugOf } from '../../../../src/shared/cronNames'
import { isValidWorktreeName } from '../../../../src/shared/worktreeName'
import { SESSION_BACKENDS, turnedOffLine } from '../../../../src/shared/sessionBackend'
import { CONNECTION_FULL_NOTICE } from '../../../../src/shared/types'
import { Inbox } from '../../../../src/plugins/inbox/main/inbox'
import type { HighCardNotice } from '../../../../src/plugins/inbox/api'
import type { LaunchNotice } from '../../../../src/shared/pickAgain'
import type { Turn } from '../../../../src/shared/turns'
import type {
  BackendId,
  CronJob,
  CronSaveInput,
  CronState,
  HistoryLine,
  LiveRun,
  SessionStatus
} from '../../../../src/shared/types'

const ACCOUNT_CHECK_REASON = 'the reason the account check gave'
const T0 = new Date(2026, 8, 2, 10, 0, 0, 0).getTime()
const SEC = 1000
const MIN = 60 * SEC

function at(h: number, m: number, s = 0, dayOffset = 0): number {
  return new Date(2026, 8, 2 + dayOffset, h, m, s, 0).getTime()
}

function makeJob(over: Partial<CronJob> = {}): CronJob {
  return {
    id: 'j1',
    workspacePath: '/ws/a',
    name: 'Nightly report',
    task: '/koloft.release-dmg patch',
    schedule: { kind: 'daily', at: '10:00' },
    permission: 'same',
    enabled: true,
    createdAt: T0 - 24 * 60 * MIN,
    history: [],
    ...over
  }
}

type ResumeEvent = 'before the first tick' | 'after the first tick' | 'never'

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

function makeHarness(
  jobs: CronJob[],
  over: Partial<RunnerDeps> = {},
  notes: Record<string, string> = {}
): {
  runner: CronRunner
  deps: RunnerDeps
  jobs: CronJob[]
  flags: {
    ready: boolean
    dir: boolean
    git: boolean
    account: boolean
    pinned: boolean
    folders: string[]
    branches: string[] | null
    busy: boolean
    parked: string[]
    turnUnderWay: boolean
    left: string[]
    startedOpen: number
    turnsEndWithTheirMoment: boolean
    quitting: boolean
    inUse: string[]
    ticksSlowedTo: number
    screen: string[] | undefined
  }
  tidied: Map<string, TidyResult>
  tidyRun: ReturnType<typeof vi.fn>
  toasts: string[]
  notices: LaunchNotice[]
  launches: LaunchRequest[]
  states: CronState[]
  killedTabs: string[]
  launch: ReturnType<typeof vi.fn>
  killTab: ReturnType<typeof vi.fn>
  closeForGood: ReturnType<typeof vi.fn>
  tellToCarryOn: ReturnType<typeof vi.fn>
  tellItDidNothing: ReturnType<typeof vi.fn>
  notify: ReturnType<typeof vi.fn>
  inbox: Inbox
  highNotices: HighCardNotice[]
  save: ReturnType<typeof vi.fn>
  worktreeNameTaken: ReturnType<typeof vi.fn>
  setClock: (t: number) => void
  tick: (t?: number) => Promise<void>
  fireTimers: (t: number) => Promise<void>
  sleepUntil: (t: number, resumeEvent?: ResumeEvent) => Promise<void>
  runTickAt: (t: number) => Promise<void>
  loadedAgain: () => CronJob[]
  turnEnded: (tabId: string, how?: Partial<Turn>, endedAfterTheNextBegan?: true) => void
} {
  let clock = T0
  let nextId = 1
  const timeouts = new Map<number, { at: number; ms?: undefined; cb: () => void }>()
  const intervals = new Map<number, { at: number; ms: number; cb: () => void }>()
  const flags = {
    ready: true,
    dir: true,
    git: true,
    account: true,
    pinned: true,
    folders: [] as string[],
    branches: null as string[] | null,
    busy: false,
    parked: [] as string[],
    turnUnderWay: false,
    left: [] as string[],
    startedOpen: 0,
    turnsEndWithTheirMoment: true,
    quitting: false,
    inUse: [] as string[],
    ticksSlowedTo: 0,
    screen: undefined as string[] | undefined
  }
  const tidied = new Map<string, TidyResult>()
  const tidyRun = vi.fn(
    async (_root: string, name: string): Promise<TidyResult> =>
      tidied.get(name) ?? { removed: false, kept: [] }
  )
  const toasts: string[] = []
  const notices: LaunchNotice[] = []
  const launches: LaunchRequest[] = []
  const states: CronState[] = []
  const killedTabs: string[] = []

  const launch = vi.fn((req: LaunchRequest): LaunchResult => {
    launches.push(req)
    return { ok: true, tabId: `tab-${launches.length}` }
  })
  const killTab = vi.fn()
  const closeForGood = vi.fn(async () => {})
  const tellToCarryOn = vi.fn(async (): Promise<CarryOn> => 'told')
  const tellItDidNothing = vi.fn(async () => true)
  const notify = vi.fn()
  const highNotices: HighCardNotice[] = []
  const inbox = new Inbox({
    now: () => clock,
    startSession: async () => ({ ok: true, sessionRef: 's-new', title: 'New' }),
    notifyHighCard: (notice) => highNotices.push(notice),
    changed: () => {}
  })
  const asSaved = (all: CronJob[]): string => JSON.stringify({ version: 1, jobs: all })
  let file = asSaved(jobs)
  const save = vi.fn((all: CronJob[]) => {
    file = asSaved(all)
  })
  const worktreeNameTaken = vi.fn(async () => false)

  const deps: RunnerDeps = {
    now: () => clock,
    bootTime: T0,
    store: { load: () => ({ jobs, notes }), save },
    dirExists: () => flags.dir,
    isPinned: () => flags.pinned,
    gitDirExists: () => flags.git,
    worktreeNameTaken,
    listRunFolders: () => flags.folders,
    runLeftovers: async () => ({ folders: flags.folders, branched: flags.branches }),
    tidyRun,
    foldersInUse: () => new Set(flags.inUse),
    quitting: () => flags.quitting,
    turnedOff: () => null,
    noUsableAccount: () => (flags.account ? null : ACCOUNT_CHECK_REASON),
    trusted: () => true,
    ready: () => flags.ready,
    endpointAccountWithModelOf: () => undefined,
    launch,
    screenSinceItsLaunch: () => flags.screen,
    killTab,
    stillWorking: async () => flags.busy,
    parkedWork: () => flags.parked,
    whatIsLeft: async () => flags.left,
    sessionsItStartedOpen: async () => flags.startedOpen,
    closeForGood,
    tellToCarryOn,
    tellItDidNothing,
    turnUnderWay: () => flags.turnUnderWay,
    toast: (t: string) => {
      toasts.push(t)
    },
    notice: (n: LaunchNotice) => {
      notices.push(n)
    },
    notify,
    inbox,
    push: (s: CronState) => {
      states.push(s)
    },
    killed: (id: string) => {
      killedTabs.push(id)
    },
    bindDeadlineMs: 5 * MIN,
    closeRecheckMs: 1 * MIN,
    setInterval: ((cb: () => void, ms: number) => {
      const id = nextId++
      intervals.set(id, { at: clock + ms, ms, cb })
      return id
    }) as unknown as typeof setInterval,
    clearInterval: ((id: number) => {
      intervals.delete(id)
    }) as unknown as typeof clearInterval,
    setTimeout: ((cb: () => void, ms: number) => {
      const id = nextId++
      timeouts.set(id, { at: clock + ms, cb })
      return id
    }) as unknown as typeof setTimeout,
    clearTimeout: ((id: number) => {
      timeouts.delete(id)
    }) as unknown as typeof clearTimeout,
    ...over
  }

  const runner = new CronRunner(deps)
  const turnEnded = (tabId: string, how: Partial<Turn> = {}, endedAfterTheNextBegan?: true): void =>
    runner.onTurnEnded({
      tabId,
      turn: { said: [], reply: 'Done.', at: clock, ...how },
      onlyAnsweredANudge: false,
      endedAfterTheNextBegan
    })
  const onStatus = runner.onStatus.bind(runner)
  runner.onStatus = (tabId, prev, next) => {
    onStatus(tabId, prev, next)
    if (!flags.turnsEndWithTheirMoment || next !== 'waiting') return
    if (prev === 'working' || prev === 'approval') turnEnded(tabId, { usedATool: true })
  }
  let everStarted = false
  const start = runner.start.bind(runner)
  runner.start = () => {
    everStarted = true
    start()
  }
  function startWithEveryTimeSoFarChecked(): void {
    for (const job of jobs) job.timesCheckedUntil ??= clock
    runner.start()
  }
  async function runTickAt(t: number): Promise<void> {
    clock = t
    for (const i of intervals.values()) {
      i.at = clock + i.ms
      i.cb()
    }
    await flush()
  }
  async function tick(t = clock): Promise<void> {
    const lastTick = Math.max(...[...intervals.values()].map((i) => i.at - i.ms))
    const wouldReadAsASleep = t - lastTick > 2 * TICK_MS
    const ticksThatOutlastTheHoldAfterAWake = Math.ceil(WAKE_DELAY_MS / TICK_MS)
    const ticksBefore = wouldReadAsASleep ? ticksThatOutlastTheHoldAfterAWake : 0
    for (let i = ticksBefore; i >= 0; i--) await runTickAt(t - i * TICK_MS)
  }
  async function fireTimers(t: number): Promise<void> {
    if (!everStarted) startWithEveryTimeSoFarChecked()
    for (;;) {
      const [overdueLongest] = [...timeouts, ...intervals].sort(([, a], [, b]) => a.at - b.at)
      if (!overdueLongest || overdueLongest[1].at > t) break
      const [id, timer] = overdueLongest
      clock = Math.max(clock, timer.at)
      if (timer.ms) timer.at = clock + Math.max(timer.ms, flags.ticksSlowedTo)
      else timeouts.delete(id)
      timer.cb()
      await flush()
    }
    clock = t
    await flush()
  }
  return {
    runner,
    turnEnded,
    deps,
    jobs,
    flags,
    tidied,
    tidyRun,
    toasts,
    notices,
    launches,
    states,
    killedTabs,
    launch,
    killTab,
    closeForGood,
    tellToCarryOn,
    tellItDidNothing,
    notify,
    inbox,
    highNotices,
    save,
    worktreeNameTaken,
    setClock: (t: number) => {
      clock = t
    },
    tick,
    runTickAt,
    fireTimers,
    async sleepUntil(t: number, resumeEvent = 'before the first tick'): Promise<void> {
      clock = t
      if (resumeEvent === 'before the first tick') runner.onResume()
      await fireTimers(t)
      if (resumeEvent === 'after the first tick') runner.onResume()
    },
    loadedAgain: () => sanitizeCron(JSON.parse(file), []).jobs
  }
}

const HOURLY: Partial<CronJob> = { schedule: { kind: 'every', n: 1, unit: 'hours' } }
const RUNS_STILL_WAIT = `${RUNS_LEFT_WAITING_AT_MOST} runs are still waiting on work they left`

async function leaveRunsWaiting(h: ReturnType<typeof makeHarness>): Promise<void> {
  h.flags.parked = ['monitor · tail -f bot.log']
  for (let i = 1; i <= RUNS_LEFT_WAITING_AT_MOST; i++) {
    expect(await h.runner.runNow('j1')).toEqual({ ok: true })
    h.runner.onBound(`tab-${i}`, `sess-${i}`)
    h.runner.onStatus(`tab-${i}`, 'working', 'waiting')
    await flush()
  }
  h.notify.mockClear()
  h.toasts.length = 0
}

describe('worktreeNameFor (BB-E03: two runs never share a folder)', () => {
  const DUE = at(21, 0)
  const BASE = 'nightly-report-260902-2100'

  it('takes the plain name when nothing holds it', async () => {
    const taken = vi.fn(async () => false)
    expect(await worktreeNameFor(makeJob(), DUE, taken)).toBe(BASE)
  })

  it('steps to -2 when the folder was removed by hand but its branch survives', async () => {
    const taken = vi.fn(async (n: string) => n === BASE)
    expect(await worktreeNameFor(makeJob(), DUE, taken)).toBe(`${BASE}-2`)
  })

  it('falls back to four random hex characters once -2 … -99 are all taken', async () => {
    const taken = vi.fn(async (n: string) => n === BASE || /-\d{1,2}$/.test(n))
    const name = await worktreeNameFor(makeJob(), DUE, taken)
    expect(name).toMatch(new RegExp(`^${BASE}-[0-9a-f]{4}$`))
    expect(isValidWorktreeName(name)).toBe(true)
  })

  it('cuts a very long job name down to a name git will take', async () => {
    const name = 'Nightly release build for the whole team and everyone else, every night!!'
    expect(name.length).toBeGreaterThan(64)
    const taken = vi.fn(async () => false)
    const out = await worktreeNameFor(makeJob({ name }), DUE, taken)
    expect(slugOf(name)).toHaveLength(48)
    expect(out).toBe(`${slugOf(name)}-260902-2100`)
    expect(out).toHaveLength(60)
    expect(isValidWorktreeName(out)).toBe(true)
  })

  it('keeps the hex fallback inside the 64-character limit by cutting the slug, never the date stamp', async () => {
    const name = 'Nightly release build for the whole team and everyone else, every night!!'
    const base = `${slugOf(name)}-260902-2100`
    const taken = vi.fn(async (n: string) => n === base || /-\d{1,2}$/.test(n))
    const out = await worktreeNameFor(makeJob({ name }), DUE, taken)
    expect(out).toHaveLength(64)
    expect(out).toMatch(/-260902-2100-[0-9a-f]{4}$/)
    expect(isValidWorktreeName(out)).toBe(true)
  })
})

describe('CronRunner — starting one run', () => {
  it('launches a due job with its task as the first prompt and its name as the session name', async () => {
    const h = makeHarness([makeJob()])
    h.runner.start()
    await h.tick(at(10, 0, 20))
    expect(h.launches).toEqual([
      {
        jobId: 'j1',
        backend: 'claude',
        cwd: '/ws/a',
        worktree: 'nightly-report-260902-1000',
        model: undefined,
        permission: 'default',
        firstPrompt: '/koloft.release-dmg patch',
        name: 'Nightly report',
        manual: false
      }
    ])
    expect(h.toasts).toEqual(['⏰ Nightly report started'])
    expect(h.runner.state().live).toEqual([
      {
        jobId: 'j1',
        tabId: 'tab-1',
        worktree: 'nightly-report-260902-1000',
        state: 'launching',
        startedAt: at(10, 0, 20),
        dueAt: T0
      }
    ])
  })

  it('steps past a name the shared worktree-name check calls taken', async () => {
    const h = makeHarness([makeJob()], {
      worktreeNameTaken: async (_root: string, name: string) =>
        name === 'nightly-report-260902-1000'
    })
    h.runner.start()
    await h.tick(at(10, 0, 20))
    expect(h.launches.map((l) => l.worktree)).toEqual(['nightly-report-260902-1000-2'])
  })

  it('BB-E03: steps past a name a History line still names, though Koloft tidied its folder, branch and record away, so that run’s row never resumes into a new run', async () => {
    const h = makeHarness([
      makeJob({
        history: [
          { dueAt: T0, state: 'closed', worktree: 'nightly-report-260902-1000', removed: true }
        ]
      })
    ])
    await h.runner.runNow('j1')
    expect(h.launches.map((l) => l.worktree)).toEqual(['nightly-report-260902-1000-2'])
  })

  it("a run opens its first message with when its agent's last run that started a session was due and that session's own id, never on a run with none before it or a task that opens with a slash command or a Codex $skill; a \"Close it\" run's ends by telling it to ask with its own question tool only what the owner must decide, when its agent is known to follow that, but not one that opens with a command", async () => {
    const TASK = 'Look at the issues'
    const lastLine = (id: string): RegExp =>
      new RegExp(
        `^Last run of this task: 2026-09-01T10:00[+-]\\d\\d:\\d\\d, session ${id}\\.\\n\\n${TASK}$`
      )
    const history: CronJob['history'] = [
      { dueAt: at(9, 0), state: 'failed', note: 'no usable account' },
      { dueAt: at(10, 0, 0, -1), state: 'finished', sessionId: 's-last' },
      { dueAt: at(10, 0, 0, -2), state: 'closed', sessionId: 's-older' }
    ]
    const switchedToCodex: CronJob['history'] = [
      { dueAt: at(10, 0, 0, -1), state: 'closed', sessionId: 'codex:%2Fhome%2Fcodex:019a-thread' },
      ...history.slice(1)
    ]
    const h = makeHarness([
      makeJob({ task: TASK, history }),
      makeJob({ id: 'j2', task: TASK, history: [history[0]] }),
      makeJob({ id: 'j3', history }),
      makeJob({ id: 'j4', task: TASK, backend: 'codex', history: switchedToCodex }),
      makeJob({ id: 'j5', task: TASK, backend: 'codex', history }),
      makeJob({
        id: 'j6',
        task: '$release-notes patch',
        backend: 'codex',
        history: switchedToCodex
      }),
      makeJob({ id: 'j7', task: TASK, history, autoClose: true }),
      makeJob({ id: 'j8', task: TASK, backend: 'agy', autoClose: true }),
      makeJob({ id: 'j9', autoClose: true }),
      makeJob({ id: 'j10', task: TASK, backend: 'codex', autoClose: true })
    ])
    for (const id of ['j1', 'j2', 'j3', 'j4', 'j5', 'j6', 'j7', 'j8', 'j9', 'j10'])
      await h.runner.runNow(id)
    expect(h.launches[0].firstPrompt).toMatch(lastLine('s-last'))
    expect(h.launches[1].firstPrompt).toBe(TASK)
    expect(h.launches[2].firstPrompt).toBe('/koloft.release-dmg patch')
    expect(h.launches[3].firstPrompt).toMatch(lastLine('019a-thread'))
    expect(h.launches[4].firstPrompt).toBe(TASK)
    expect(h.launches[5].firstPrompt).toBe('$release-notes patch')
    const closesItself = (tool: string): string => `\n\n${askOnlyWhatTheOwnerMustDecide(tool)}`
    expect(h.launches[6].firstPrompt).toMatch(
      new RegExp(`^Last run of this task: .*, session s-last\\.\\n\\n${TASK}\\n\\n`)
    )
    expect(h.launches[6].firstPrompt.endsWith(closesItself('AskUserQuestion'))).toBe(true)
    expect(h.launches[7].firstPrompt).toBe(`${TASK}${closesItself('ask_question')}`)
    expect(h.launches[8].firstPrompt).toBe('/koloft.release-dmg patch')
    expect(h.launches[9].firstPrompt).toBe(TASK)
  })

  it('BB-E22: a folder whose .git is not a directory runs in place, with no worktree', async () => {
    const h = makeHarness([makeJob()])
    h.flags.git = false
    await h.runner.runNow('j1')
    expect(h.launches).toHaveLength(1)
    expect(h.launches[0].worktree).toBeUndefined()
    expect(h.launches[0].cwd).toBe('/ws/a')
    expect(h.worktreeNameTaken).not.toHaveBeenCalled()
  })

  it('a due exactly five minutes old is on time and runs at its own time; a millisecond later it is written missed and runs as due now', async () => {
    for (const [age, dueAt, history] of [
      [5 * MIN, T0, []],
      [5 * MIN + 1, T0 + 5 * MIN + 1, [{ dueAt: T0, state: 'missed' }]]
    ] as Array<[number, number, CronJob['history']]>) {
      const h = makeHarness([makeJob()])
      h.runner.start()
      await h.tick(T0 + age)
      expect(h.runner.state().live, String(age)).toMatchObject([{ dueAt }])
      expect(h.jobs[0].history, String(age)).toEqual(history)
    }
  })

  it('runs a switched-off job when the person presses Run now', async () => {
    const h = makeHarness([makeJob({ enabled: false })])
    expect(await h.runner.runNow('j1')).toEqual({ ok: true })
    expect(h.launch).toHaveBeenCalledTimes(1)
  })

  it('answers unknown-job for an id that is not there', async () => {
    const h = makeHarness([makeJob()])
    expect(await h.runner.runNow('nope')).toEqual({ ok: false, reason: 'unknown-job' })
    expect(h.launch).not.toHaveBeenCalled()
  })
})

describe('CronRunner — reasons a run does not start', () => {
  it('writes which folder is missing and never launches', async () => {
    const h = makeHarness([makeJob()])
    h.flags.dir = false
    expect(await h.runner.runNow('j1')).toEqual({
      ok: false,
      reason: 'folder-missing',
      why: 'the folder is missing: /ws/a'
    })
    expect(h.launch).not.toHaveBeenCalled()
    expect(h.jobs[0].history).toEqual([
      { dueAt: T0, state: 'failed', note: 'the folder is missing: /ws/a', manual: true }
    ])
    expect(h.toasts).toEqual(['⏰ Nightly report could not start: the folder is missing: /ws/a'])
    expect(h.save).toHaveBeenCalled()
  })

  it('passes the account check’s own reason to the history, a notice that opens the account settings, and the caller, and never launches', async () => {
    const h = makeHarness([makeJob()])
    h.flags.account = false
    expect(await h.runner.runNow('j1')).toEqual({
      ok: false,
      reason: 'no-account',
      why: ACCOUNT_CHECK_REASON
    })
    expect(h.launch).not.toHaveBeenCalled()
    expect(h.jobs[0].history[0]).toEqual({
      dueAt: T0,
      state: 'failed',
      note: ACCOUNT_CHECK_REASON,
      manual: true
    })
    expect(h.notices).toEqual([
      {
        text: `⏰ Nightly report could not start: ${ACCOUNT_CHECK_REASON}`,
        opens: { at: 'accounts' }
      }
    ])
    expect(h.toasts).toEqual([])
  })

  it('refuses a job whose agent is turned off in Settings ▸ Sessions, a job saved with no agent counting as Claude, and says so in the history, the toast and the reply', async () => {
    const turnedOff = (b: BackendId): string | null => (b === 'claude' ? turnedOffLine(b) : null)
    const h = makeHarness([makeJob(), makeJob({ id: 'j2', backend: 'codex' })], { turnedOff })
    expect(await h.runner.runNow('j1')).toEqual({
      ok: false,
      reason: 'turned-off',
      why: 'Claude is turned off in Settings ▸ Sessions'
    })
    expect(h.jobs[0].history[0]).toEqual({
      dueAt: T0,
      state: 'failed',
      note: 'Claude is turned off in Settings ▸ Sessions',
      manual: true
    })
    expect(h.toasts).toEqual([
      '⏰ Nightly report could not start: Claude is turned off in Settings ▸ Sessions'
    ])
    expect(h.launch).not.toHaveBeenCalled()
    expect(await h.runner.runNow('j2')).toEqual({ ok: true })
    expect(h.launches.map((l) => l.backend)).toEqual(['codex'])
  })

  it.each<{ how: string; refused: LaunchResult; note: string; why: string }>([
    {
      how: 'gives no reason',
      refused: { ok: false },
      note: 'Codex exited before it started',
      why: 'Codex exited before it started'
    },
    {
      how: 'is refused by git',
      refused: {
        ok: false,
        why: "Preparing worktree (new branch 'worktree-nightly-report-260902-1000')\nfatal: cannot lock ref 'refs/heads/worktree-nightly-report-260902-1000': Permission denied\n"
      },
      note: "Codex did not start: fatal: cannot lock ref 'refs/heads/worktree-nightly-report-260902-1000': Permission denied",
      why: "fatal: cannot lock ref 'refs/heads/worktree-nightly-report-260902-1000': Permission denied"
    }
  ])(
    'a session that could not even be made is written as failed, never skipped, and one that $how says so in the history, the toast and the reply',
    async ({ refused, note, why }) => {
      const h = makeHarness([makeJob({ backend: 'codex' })], { launch: vi.fn(() => refused) })
      expect(await h.runner.runNow('j1')).toEqual({ ok: false, reason: 'failed', why })
      expect(h.jobs[0].history[0]).toEqual({ dueAt: T0, state: 'failed', note, manual: true })
      expect(h.toasts).toEqual([`⏰ Nightly report could not start: ${note}`])
      expect(h.runner.state().live).toEqual([])
    }
  )
})

describe('CronRunner — #1357: a scheduled refusal that keeps holding folds into one History line', () => {
  const couldNotStart = (toasts: string[]): string[] =>
    toasts.filter((t) => t.includes('could not start'))

  it('an hourly job whose agent is switched off writes one line that counts every due from the first to the latest, toasts once, and its Inbox card counts on — for every agent, in a local and an SSH workspace', async () => {
    for (const backend of SESSION_BACKENDS) {
      for (const workspacePath of ['/ws/a', 'ssh://devbox/home/me/app']) {
        const why = turnedOffLine(backend)
        const turnedOff = (b: BackendId): string | null => (b === backend ? why : null)
        const h = makeHarness([makeJob({ ...HOURLY, backend, workspacePath })], {
          bootTime: at(10, 30),
          turnedOff
        })
        h.runner.start()
        await h.tick(at(11, 0, 20))
        await h.tick(at(12, 0, 20))
        await h.tick(at(13, 0, 20))

        const where = `${backend} in ${workspacePath}`
        expect(h.launch, where).not.toHaveBeenCalled()
        expect(h.jobs[0].history, where).toEqual([
          { dueAt: at(11, 0), state: 'failed', note: why, count: 3, until: at(13, 0) }
        ])
        expect(histText(h.jobs[0].history[0]), where).toBe(`Could not start 3 times — ${why}`)
        expect(histWhen(h.jobs[0].history[0], new Date(at(13, 30))), where).toBe(
          'today 11:00 → today 13:00'
        )
        expect(h.toasts, where).toEqual([`⏰ Nightly report could not start: ${why}`])
        const cards = h.inbox.all().filter((c) => c.state === 'needs-you')
        expect(cards, where).toHaveLength(1)
        expect(cards[0].title, where).toBe('Scheduled task “Nightly report” could not start')
        expect(cards[0].blocks, where).toEqual([
          { type: 'text', text: `Failed 3 times in a row: ${why}.` }
        ])
      }
    }
  })

  it('folds each reason that keeps a job from starting: the folder is missing, the agent is no longer supported, no usable account', async () => {
    const cases: {
      name: string
      job?: Partial<CronJob>
      dir?: false
      account?: false
      why: string
    }[] = [
      { name: 'folder-missing', dir: false, why: 'the folder is missing: /ws/a' },
      {
        name: 'unsupported-agent',
        job: { backend: 'retired-agent' as BackendId },
        why: AGENT_NO_LONGER_SUPPORTED_NOTE
      },
      { name: 'no-account', account: false, why: ACCOUNT_CHECK_REASON }
    ]
    for (const c of cases) {
      const h = makeHarness([makeJob({ ...HOURLY, ...c.job })], { bootTime: at(10, 30) })
      if (c.dir === false) h.flags.dir = false
      if (c.account === false) h.flags.account = false
      h.runner.start()
      await h.tick(at(11, 0, 20))
      await h.tick(at(12, 0, 20))
      expect(h.jobs[0].history, c.name).toEqual([
        { dueAt: at(11, 0), state: 'failed', note: c.why, count: 2, until: at(12, 0) }
      ])
      expect(h.toasts, c.name).toEqual([`⏰ Nightly report could not start: ${c.why}`])
    }
  })

  it('a refusal for a different reason starts a new line with its own toast, and so does going back to the first reason', async () => {
    let off: string | null = turnedOffLine('claude')
    const h = makeHarness([makeJob(HOURLY)], { bootTime: at(10, 30), turnedOff: () => off })
    h.runner.start()
    await h.tick(at(11, 0, 20))
    await h.tick(at(12, 0, 20))
    off = null
    h.flags.account = false
    await h.tick(at(13, 0, 20))
    off = turnedOffLine('claude')
    await h.tick(at(14, 0, 20))

    expect(h.jobs[0].history).toEqual([
      { dueAt: at(14, 0), state: 'failed', note: turnedOffLine('claude') },
      { dueAt: at(13, 0), state: 'failed', note: ACCOUNT_CHECK_REASON },
      {
        dueAt: at(11, 0),
        state: 'failed',
        note: turnedOffLine('claude'),
        count: 2,
        until: at(12, 0)
      }
    ])
    expect(h.toasts).toEqual([
      `⏰ Nightly report could not start: ${turnedOffLine('claude')}`,
      `⏰ Nightly report could not start: ${ACCOUNT_CHECK_REASON}`,
      `⏰ Nightly report could not start: ${turnedOffLine('claude')}`
    ])
  })

  it('a refused Run now gets its own line and toast every time, never folds into a scheduled line, and no scheduled refusal folds into it', async () => {
    const why = turnedOffLine('claude')
    const h = makeHarness([makeJob(HOURLY)], { bootTime: at(9, 30), turnedOff: () => why })
    h.runner.start()
    await h.runner.runNow('j1')
    h.setClock(at(10, 1))
    await h.runner.runNow('j1')
    expect(h.jobs[0].history).toEqual([
      { dueAt: at(10, 1), state: 'failed', note: why, manual: true },
      { dueAt: at(10, 0), state: 'failed', note: why, manual: true }
    ])
    expect(h.toasts).toHaveLength(2)

    await h.tick(at(11, 0, 20))
    await h.tick(at(12, 0, 20))
    expect(h.jobs[0].history[0]).toEqual({
      dueAt: at(11, 0),
      state: 'failed',
      note: why,
      count: 2,
      until: at(12, 0)
    })
    expect(h.toasts).toHaveLength(3)

    h.setClock(at(12, 30))
    await h.runner.runNow('j1')
    await h.tick(at(13, 0, 20))
    expect(h.jobs[0].history.slice(0, 3)).toEqual([
      { dueAt: at(13, 0), state: 'failed', note: why },
      { dueAt: at(12, 30), state: 'failed', note: why, manual: true },
      { dueAt: at(11, 0), state: 'failed', note: why, count: 2, until: at(12, 0) }
    ])
    expect(h.toasts).toEqual(Array(5).fill(`⏰ Nightly report could not start: ${why}`))
  })

  it('a refusal after a run that started since the newest failed line, and is still open, starts a new line', async () => {
    const h = makeHarness([makeJob({ ...HOURLY, autoClose: true })], { bootTime: at(10, 30) })
    h.flags.account = false
    h.runner.start()
    await h.tick(at(11, 0, 20))

    h.flags.account = true
    h.flags.startedOpen = 1
    await h.tick(at(12, 0, 20))
    expect(h.launch).toHaveBeenCalledTimes(1)
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    await h.fireTimers(at(12, 2))
    expect(h.runner.state().live.map((l) => l.tabId)).toEqual(['tab-1'])

    h.flags.account = false
    await h.tick(at(13, 0, 20))
    expect(h.launch).toHaveBeenCalledTimes(1)
    expect(h.jobs[0].history).toEqual([
      { dueAt: at(13, 0), state: 'failed', note: ACCOUNT_CHECK_REASON },
      { dueAt: at(11, 0), state: 'failed', note: ACCOUNT_CHECK_REASON }
    ])
    expect(couldNotStart(h.toasts)).toEqual([
      `⏰ Nightly report could not start: ${ACCOUNT_CHECK_REASON}`,
      `⏰ Nightly report could not start: ${ACCOUNT_CHECK_REASON}`
    ])
  })

  it('a refusal while a launched run that never started still waits on its trust check starts a new line and toast above the "did not start" line, which is on record before the check settles and gets the trust hint once it does', async () => {
    let resolveTrust!: (trusted: boolean) => void
    const h = makeHarness([makeJob(HOURLY)], {
      bootTime: at(10, 30),
      bindDeadlineMs: 5 * SEC,
      trusted: () => new Promise<boolean>((r) => (resolveTrust = r))
    })
    h.flags.account = false
    h.runner.start()
    await h.tick(at(11, 0, 20))

    h.flags.account = true
    await h.tick(at(12, 0, 20))
    expect(h.launch).toHaveBeenCalledTimes(1)
    await h.fireTimers(at(12, 0, 25))
    expect(h.runner.state().live).toEqual([])
    const notes = (): unknown[] => h.loadedAgain()[0].history.map((l) => [l.dueAt, l.note, l.count])
    expect(notes()).toEqual([
      [at(12, 0), 'Claude did not start within 5 seconds', undefined],
      [at(11, 0), ACCOUNT_CHECK_REASON, undefined]
    ])

    h.flags.account = false
    await h.tick(at(13, 0, 20))
    expect(h.launch).toHaveBeenCalledTimes(1)
    expect(couldNotStart(h.toasts)).toEqual(
      Array(2).fill(`⏰ Nightly report could not start: ${ACCOUNT_CHECK_REASON}`)
    )

    resolveTrust(false)
    await flush()
    expect(notes()).toEqual([
      [at(13, 0), ACCOUNT_CHECK_REASON, undefined],
      [
        at(12, 0),
        'Claude did not start within 5 seconds — Koloft cannot see that Claude trusts this folder; start one session here first',
        undefined
      ],
      [at(11, 0), ACCOUNT_CHECK_REASON, undefined]
    ])
    expect(couldNotStart(h.toasts)).toEqual([
      `⏰ Nightly report could not start: ${ACCOUNT_CHECK_REASON}`,
      `⏰ Nightly report could not start: ${ACCOUNT_CHECK_REASON}`,
      '⏰ Nightly report could not start: Claude did not start within 5 seconds'
    ])
  })

  it.each<{ how: string; trusted: RunnerDeps['trusted'] }>([
    {
      how: 'rejects, as on a remote Antigravity machine whose link broke',
      trusted: () => Promise.reject(new Error('ssh: connection to devbox closed'))
    },
    {
      how: 'throws at once, as when the agent is no longer there to ask',
      trusted: () => {
        throw new Error('the agent is no longer available')
      }
    }
  ])(
    'a run that never started whose trust check $how gets the plain "did not start" line, toast and card, and later refusals still fold into one line',
    async ({ trusted }) => {
      const h = makeHarness(
        [makeJob({ ...HOURLY, backend: 'agy', workspacePath: 'ssh://devbox/home/me/app' })],
        { bootTime: at(10, 30), bindDeadlineMs: 5 * SEC, trusted }
      )
      h.runner.start()
      await h.tick(at(11, 0, 20))
      expect(h.launch).toHaveBeenCalledTimes(1)
      await h.fireTimers(at(11, 0, 25))
      await flush()

      expect(h.runner.state().live).toEqual([])
      expect(h.jobs[0].history).toEqual([
        expect.objectContaining({
          dueAt: at(11, 0),
          state: 'failed',
          note: 'Antigravity did not start within 5 seconds'
        })
      ])
      expect(couldNotStart(h.toasts)).toEqual([
        '⏰ Nightly report could not start: Antigravity did not start within 5 seconds'
      ])
      const open = (): ReturnType<Inbox['all']> =>
        h.inbox.all().filter((c) => c.state === 'needs-you')
      expect(open()).toHaveLength(1)
      expect(open()[0].key).toBe(`failed:j1:${at(11, 0)}`)
      expect(open()[0].blocks).toEqual([
        { type: 'text', text: 'Antigravity did not start within 5 seconds' }
      ])

      h.flags.account = false
      await h.tick(at(12, 0, 20))
      await h.tick(at(13, 0, 20))
      expect(h.launch).toHaveBeenCalledTimes(1)
      expect(h.jobs[0].history[0]).toEqual({
        dueAt: at(12, 0),
        state: 'failed',
        note: ACCOUNT_CHECK_REASON,
        count: 2,
        until: at(13, 0)
      })
      expect(h.jobs[0].history).toHaveLength(2)
      expect(couldNotStart(h.toasts)).toEqual([
        '⏰ Nightly report could not start: Antigravity did not start within 5 seconds',
        `⏰ Nightly report could not start: ${ACCOUNT_CHECK_REASON}`
      ])
    }
  )

  it('editing a task that stays on withdraws its open card as "Task changed", so the next refusal for the same reason starts a new line, toast and card, and later ones fold into that line', async () => {
    const OFF = turnedOffLine('claude')
    const h = makeHarness([makeJob(HOURLY)], { bootTime: at(10, 30), turnedOff: () => OFF })
    h.runner.start()
    await h.tick(at(11, 0, 20))
    await h.tick(at(12, 0, 20))
    const open = (): ReturnType<Inbox['all']> =>
      h.inbox.all().filter((c) => c.state === 'needs-you')
    expect(open()[0].blocks).toEqual([{ type: 'text', text: `Failed 2 times in a row: ${OFF}.` }])

    h.setClock(at(12, 30))
    const saved = h.runner.save({
      id: 'j1',
      workspacePath: '/ws/b',
      name: 'Nightly report',
      task: '/koloft.release-dmg patch',
      schedule: { kind: 'every', n: 1, unit: 'hours' },
      permission: 'same',
      enabled: true
    })
    expect(saved.ok).toBe(true)
    expect(open()).toHaveLength(0)
    expect(h.inbox.all()[0]).toMatchObject({
      state: 'closed',
      outcome: 'withdrawn',
      status: 'Task changed'
    })

    await h.tick(at(12, 30, 10))
    await h.tick(at(13, 0, 20))
    expect(h.jobs[0].history.slice(0, 2)).toEqual([
      { dueAt: at(13, 0), state: 'failed', note: OFF },
      { dueAt: at(11, 0), state: 'failed', note: OFF, count: 2, until: at(12, 0) }
    ])
    expect(h.toasts).toEqual(Array(2).fill(`⏰ Nightly report could not start: ${OFF}`))
    expect(open()).toHaveLength(1)
    expect(open()[0].key).toBe(`failed:j1:${at(13, 0)}`)
    expect(open()[0].blocks).toEqual([{ type: 'text', text: OFF }])

    await h.tick(at(14, 0, 20))
    expect(h.jobs[0].history).toEqual([
      { dueAt: at(13, 0), state: 'failed', note: OFF, count: 2, until: at(14, 0) },
      { dueAt: at(11, 0), state: 'failed', note: OFF, count: 2, until: at(12, 0) }
    ])
    expect(h.toasts).toHaveLength(2)
    expect(open()).toHaveLength(1)
    expect(open()[0].blocks).toEqual([{ type: 'text', text: `Failed 2 times in a row: ${OFF}.` }])
  })

  it('a launch that fails once Koloft tries to start the agent never folds and is never folded into: a refused launch call and a tab whose agent exits before it starts each get their own line and toast, in a git folder or not', async () => {
    const EXITED = 'Claude exited before it started'
    for (const git of [true, false]) {
      const where = git ? 'git folder' : 'plain folder'
      const h = makeHarness([makeJob(HOURLY)], { bootTime: at(10, 30) })
      h.flags.git = git
      h.runner.start()
      await h.tick(at(11, 0, 20))
      h.runner.onPtyExit(`tab-${h.launches.length}`)
      h.launch.mockImplementationOnce(() => ({ ok: false }))
      await h.tick(at(12, 0, 20))
      h.launch.mockImplementationOnce(() => ({ ok: false }))
      await h.tick(at(13, 0, 20))
      await h.tick(at(14, 0, 20))
      h.runner.onPtyExit(`tab-${h.launches.length}`)

      expect(
        h.jobs[0].history.map((l) => [l.dueAt, l.state, l.note, l.count]),
        where
      ).toEqual([
        [at(14, 0), 'failed', EXITED, undefined],
        [at(13, 0), 'failed', EXITED, undefined],
        [at(12, 0), 'failed', EXITED, undefined],
        [at(11, 0), 'failed', EXITED, undefined]
      ])
      expect(
        h.jobs[0].history.map((l) => l.worktree !== undefined),
        where
      ).toEqual([git, false, false, git])
      expect(couldNotStart(h.toasts), where).toEqual(
        Array(4).fill(`⏰ Nightly report could not start: ${EXITED}`)
      )
    }
  })
})

describe('CronRunner — BB-E01 overlap: a run that is still open', () => {
  it('skips the second due and folds the third into the same line, answering every button press', async () => {
    const h = makeHarness([makeJob()])
    await h.runner.runNow('j1')
    h.setClock(T0 + 1 * MIN)
    expect(await h.runner.runNow('j1')).toEqual({ ok: false, reason: 'skipped' })
    expect(h.jobs[0].history).toEqual([
      { dueAt: T0 + 1 * MIN, state: 'skipped', count: 1, manual: true }
    ])
    expect(h.toasts).toEqual([
      '⏰ Nightly report started',
      '⏰ Nightly report skipped: the last run is still open'
    ])

    h.setClock(T0 + 2 * MIN)
    await h.runner.runNow('j1')
    expect(h.jobs[0].history).toEqual([
      { dueAt: T0 + 1 * MIN, state: 'skipped', count: 2, until: T0 + 2 * MIN, manual: true }
    ])
    expect(h.toasts).toHaveLength(3)
    expect(h.toasts[2]).toBe('⏰ Nightly report skipped: the last run is still open')
    expect(h.launch).toHaveBeenCalledTimes(1)
  })

  it('starts a new skip row for a new run, even when the last run left its skips on top', async () => {
    const written = [
      { dueAt: at(10, 0), state: 'closed' },
      { dueAt: at(10, 10), state: 'skipped', count: 2, until: at(10, 20) }
    ]
    const reloaded = sanitizeCron(
      { version: 1, jobs: [makeJob({ history: written as CronJob['history'] })] },
      ['/ws/a']
    ).jobs[0]
    expect(reloaded.history[0].state).toBe('skipped')

    const h = makeHarness([reloaded])
    h.setClock(at(11, 0))
    await h.runner.runNow('j1')
    h.setClock(at(11, 10))
    await h.runner.runNow('j1')
    expect(reloaded.history).toEqual([
      { dueAt: at(11, 10), state: 'skipped', count: 1, manual: true },
      { dueAt: at(10, 10), state: 'skipped', count: 2, until: at(10, 20) },
      { dueAt: at(10, 0), state: 'closed' }
    ])
  })

  it('says nothing when the CLOCK folds a skip nobody asked for', async () => {
    const jobs = [makeJob({ schedule: { kind: 'every', n: 10, unit: 'minutes' } })]
    const h = makeHarness(jobs, { bootTime: at(9, 59) })
    h.setClock(at(9, 59))
    h.runner.start()
    await h.tick(at(10, 0, 20))
    expect(h.launch).toHaveBeenCalledTimes(1)

    await h.tick(at(10, 10, 20))
    await h.tick(at(10, 20, 20))
    expect(jobs[0].history).toEqual([
      { dueAt: at(10, 10), state: 'skipped', count: 2, until: at(10, 20) }
    ])
    expect(h.toasts).toEqual([
      '⏰ Nightly report started',
      '⏰ Nightly report skipped: the last run is still open'
    ])
  })
})

describe('CronRunner — BB-E24: two fires in one launch start one run', () => {
  it('drops the second arrival silently, and skips only once the run is really there', async () => {
    let settle: (r: LaunchResult) => void = () => {}
    const calls: LaunchRequest[] = []
    const launch = vi.fn((req: LaunchRequest) => {
      calls.push(req)
      return new Promise<LaunchResult>((r) => {
        settle = r
      })
    })
    const h = makeHarness([makeJob()], { launch })
    h.runner.start()
    await h.tick(at(10, 0, 20))
    expect(launch).toHaveBeenCalledTimes(1)

    h.setClock(at(10, 0, 25))
    await h.runner.runNow('j1')
    expect(launch).toHaveBeenCalledTimes(1)
    expect(h.jobs[0].history).toEqual([])
    expect(h.toasts).toEqual([])

    settle({ ok: true, tabId: 'tab-1' })
    await flush()
    expect(h.toasts).toEqual(['⏰ Nightly report started'])

    h.setClock(at(10, 0, 40))
    await h.runner.runNow('j1')
    expect(launch).toHaveBeenCalledTimes(1)
    expect(h.jobs[0].history).toEqual([
      { dueAt: at(10, 0, 40), state: 'skipped', count: 1, manual: true }
    ])
    expect(h.toasts).toEqual([
      '⏰ Nightly report started',
      '⏰ Nightly report skipped: the last run is still open'
    ])
  })
})

describe('CronRunner — BB-E11: a due that arrives with no window', () => {
  it('waits for the window, says nothing meanwhile, and starts it at its own time once the window is back inside five minutes', async () => {
    const h = makeHarness([makeJob()])
    h.flags.ready = false
    h.runner.start()
    await h.tick(at(10, 0, 20))
    expect(h.launch).not.toHaveBeenCalled()
    expect(h.jobs[0].history).toEqual([])

    h.flags.ready = true
    await h.tick(at(10, 0, 50))
    await h.tick(at(10, 1, 10))
    expect(h.runner.state().live).toMatchObject([{ dueAt: T0 }])
    expect(h.launch).toHaveBeenCalledTimes(1)
    expect(h.jobs[0].history).toEqual([])
  })

  it('writes every due the window was away for in one missed row and starts one run, when it comes back too late for all of them', async () => {
    const jobs = [makeJob({ schedule: { kind: 'every', n: 1, unit: 'hours' } })]
    const h = makeHarness(jobs, { bootTime: at(9, 59) })
    h.setClock(at(9, 59))
    h.flags.ready = false
    h.runner.start()
    await h.tick(at(10, 0, 20))
    await h.tick(at(11, 0, 20))
    await h.tick(at(12, 0, 20))

    h.flags.ready = true
    await h.tick(at(12, 6))
    expect(h.launch).toHaveBeenCalledTimes(1)
    expect(jobs[0].history).toEqual([
      { dueAt: at(10, 0), state: 'missed', count: 3, until: at(12, 0) }
    ])
  })

  it('a job switched off while its due waits for the window never starts', async () => {
    const h = makeHarness([makeJob()])
    h.flags.ready = false
    h.runner.start()
    await h.tick(at(10, 0, 20))

    h.setClock(at(10, 0, 30))
    h.runner.save({
      id: 'j1',
      workspacePath: '/ws/a',
      name: 'Nightly report',
      task: '/koloft.release-dmg patch',
      schedule: { kind: 'daily', at: '10:00' },
      permission: 'same',
      enabled: false
    })

    h.flags.ready = true
    await h.tick(at(10, 0, 50))
    expect(h.launch).not.toHaveBeenCalled()
    expect(h.jobs[0].history).toEqual([])
  })

  it('answers not-ready to Run now, writes nothing, and never holds the press for later', async () => {
    const h = makeHarness([makeJob({ schedule: { kind: 'daily', at: '21:00' } })])
    h.flags.ready = false
    h.runner.start()
    expect(await h.runner.runNow('j1')).toEqual({ ok: false, reason: 'not-ready' })
    expect(h.launch).not.toHaveBeenCalled()
    expect(h.jobs[0].history).toEqual([])
    expect(h.toasts).toEqual([])
    h.flags.ready = true
    h.runner.onRendererReady()
    await h.tick(at(10, 0, 20))
    expect(h.launch).not.toHaveBeenCalled()
  })
})

describe('CronRunner — BB-E26: the first tick after the Mac wakes waits 30 seconds', () => {
  it('ignores ticks for half a minute, then starts the fresh due at its own time, and the old one as missed and due now', async () => {
    const jobs = [
      makeJob({ id: 'a', name: 'Report A', schedule: { kind: 'daily', at: '09:58' } }),
      makeJob({ id: 'b', name: 'Report B', schedule: { kind: 'daily', at: '09:54' } })
    ]
    const h = makeHarness(jobs, { bootTime: at(20, 0, 0, -1) })
    h.setClock(at(20, 0, 0, -1))
    h.runner.start()

    await h.sleepUntil(at(10, 0, 5))
    await h.fireTimers(at(10, 0, 34))
    expect(h.launch).not.toHaveBeenCalled()
    expect(jobs[0].history).toEqual([])
    expect(jobs[1].history).toEqual([])

    await h.fireTimers(at(10, 0, 45))
    expect(h.runner.state().live).toMatchObject([
      { jobId: 'a', dueAt: at(9, 58) },
      { jobId: 'b', dueAt: at(10, 0, 45) }
    ])
    expect(jobs[0].history).toEqual([])
    expect(jobs[1].history).toEqual([{ dueAt: at(9, 54), state: 'missed' }])
  })

  it('folds a whole sleep into one missed row and one run, with no more writes of the file than one missed time takes', async () => {
    const wake = at(10, 5, 10)
    async function sleptThrough(from: number): Promise<{ line: unknown; writes: number }> {
      const h = makeHarness([
        makeJob({ schedule: { kind: 'every', n: 10, unit: 'minutes' }, timesCheckedUntil: from })
      ])
      h.setClock(from)
      h.runner.start()
      await h.sleepUntil(wake)
      await h.fireTimers(wake + 1 * MIN)
      expect(h.launch).toHaveBeenCalledTimes(1)
      expect(h.jobs[0].history).toHaveLength(1)
      return { line: h.jobs[0].history[0], writes: h.save.mock.calls.length }
    }
    const one = await sleptThrough(at(9, 59))
    const many = await sleptThrough(at(19, 59, 0, -1))
    expect(one.line).toEqual({ dueAt: at(10, 0), state: 'missed' })
    expect(many.line).toEqual({
      dueAt: at(20, 0, 0, -1),
      state: 'missed',
      count: 85,
      until: at(10, 0)
    })
    expect(many.writes).toBe(one.writes)
  })

  it('waits the same half minute when the resume event comes after the first tick, or never', async () => {
    const wake = at(12, 0)
    for (const resumeEvent of ['after the first tick', 'never'] as const) {
      const h = makeHarness([makeJob({ schedule: { kind: 'daily', at: '11:58' } })])
      h.runner.start()
      await h.sleepUntil(wake, resumeEvent)
      await h.fireTimers(wake + WAKE_DELAY_MS)
      expect(h.launch, resumeEvent).not.toHaveBeenCalled()
      await h.fireTimers(wake + 2 * TICK_MS)
      expect(h.launch, resumeEvent).toHaveBeenCalledTimes(1)
    }
  })

  it('a second sleep with one tick after the first is a wake too: nothing starts at its first tick, and a run that is still starting is not stopped by its overdue deadline', async () => {
    const h = makeHarness([
      makeJob({ schedule: { kind: 'daily', at: '12:30' } }),
      makeJob({ id: 'starting', schedule: { kind: 'daily', at: '21:00' } })
    ])
    h.runner.start()
    await h.runner.runNow('starting')
    await h.sleepUntil(at(12, 0), 'never')
    await h.sleepUntil(at(13, 0), 'never')
    await h.fireTimers(at(13, 0, 30))
    expect(h.killTab).not.toHaveBeenCalled()
    expect(h.launches.map((l) => l.jobId)).toEqual(['starting'])
    await h.fireTimers(at(13, 0, 40))
    expect(h.launches.map((l) => l.jobId)).toEqual(['starting', 'j1'])
  })

  it('a resume event heard while the clock was ahead does not hold jobs back once the clock is right', async () => {
    const h = makeHarness([makeJob({ schedule: { kind: 'daily', at: '11:00' } })])
    h.setClock(at(10, 30, 0, 3))
    h.runner.start()
    h.runner.onResume()
    h.setClock(at(10, 30))
    await h.tick()
    await h.fireTimers(at(11, 1))
    expect(h.runner.state().live).toMatchObject([{ dueAt: at(11, 0) }])
  })

  it('a look for the folder that a sleep cut in half starts nothing at the wake', async () => {
    let found: (there: boolean) => void = () => {}
    const h = makeHarness([makeJob()], {
      dirExists: () => new Promise<boolean>((r) => (found = r))
    })
    h.runner.start()
    await h.fireTimers(at(10, 0, 20))
    h.setClock(at(12, 0))
    found(true)
    await flush()
    expect(h.launch).not.toHaveBeenCalled()
    expect(h.jobs[0].history).toEqual([])
  })

  it('jobs still start while macOS slows the ticks of a hidden app: only the first tick that comes late holds back', async () => {
    const h = makeHarness([makeJob({ schedule: { kind: 'daily', at: '10:02' } })])
    h.runner.start()
    await h.runTickAt(at(10, 1))
    await h.runTickAt(at(10, 2))
    expect(h.runner.state().live).toMatchObject([{ dueAt: at(10, 2) }])
  })

  it('while macOS slows the ticks to one a minute, a machine that does not answer is still given up, and a run that never starts is still stopped', async () => {
    const h = makeHarness(
      [
        makeJob({ id: 'away', workspacePath: 'ssh://devbox/home/me/app' }),
        makeJob({ id: 'never-starts', schedule: { kind: 'daily', at: '21:00' } })
      ],
      {
        dirExists: async (p) => {
          if (p.startsWith('ssh://')) throw new Error('ssh: timed out')
          return true
        }
      }
    )
    h.flags.ticksSlowedTo = 1 * MIN
    h.runner.start()
    await h.fireTimers(at(10, 5))
    await h.runner.runNow('never-starts')
    await h.fireTimers(at(10, 10))
    expect(h.jobs[0].history[0]).toMatchObject({
      state: 'failed',
      note: 'devbox cannot be reached: ssh: timed out'
    })
    expect(h.killTab).toHaveBeenCalledTimes(1)
    expect(h.jobs[1].history).toMatchObject([
      { state: 'failed', note: 'Claude did not start within 5 minutes' }
    ])
  })
})

describe('CronRunner — BB-E23: an edit or a switch re-arms from now', () => {
  it('replays nothing after the job is switched off and on again', async () => {
    const jobs = [makeJob({ schedule: { kind: 'every', n: 1, unit: 'minutes' } })]
    const h = makeHarness(jobs)
    h.runner.start()

    h.setClock(at(15, 0, 0))
    h.runner.setEnabled('j1', false)
    h.runner.setEnabled('j1', true)

    await h.tick(at(15, 0, 10))
    expect(h.launch).not.toHaveBeenCalled()
    expect(jobs[0].history).toEqual([])

    await h.tick(at(15, 1, 10))
    expect(h.launch).toHaveBeenCalledTimes(1)
    expect(jobs[0].history).toEqual([])
  })

  it('replays nothing after the schedule is edited', async () => {
    const jobs = [makeJob({ schedule: { kind: 'daily', at: '21:00' } })]
    const h = makeHarness(jobs)
    h.runner.start()

    h.setClock(at(10, 0, 30))
    const res = h.runner.save({
      id: 'j1',
      workspacePath: '/ws/a',
      name: 'Nightly report',
      task: '/koloft.release-dmg patch',
      schedule: { kind: 'every', n: 1, unit: 'minutes' },
      permission: 'same',
      enabled: true
    })
    expect(res.ok).toBe(true)

    await h.tick(at(10, 0, 40))
    expect(h.launch).not.toHaveBeenCalled()

    await h.tick(at(10, 1, 10))
    expect(h.launch).toHaveBeenCalledTimes(1)
    expect(jobs[0].history).toEqual([])
  })

  it('a new job starts at its next time, and not for one that passed before it was added', async () => {
    const h = makeHarness([])
    h.runner.start()
    const { id: _new, createdAt: _now, history: _none, ...input } = makeJob()
    h.setClock(at(10, 2))
    expect(h.runner.save(input).ok).toBe(true)
    await h.tick(at(10, 2, 20))
    expect(h.launch).not.toHaveBeenCalled()

    await h.tick(at(10, 0, 20, 1))
    expect(h.runner.state().live).toMatchObject([{ dueAt: at(10, 0, 0, 1) }])
    expect(h.runner.state().jobs[0].history).toEqual([])
  })
})

describe('CronRunner — #3605: a time that passed while Koloft was closed or the Mac was asleep', () => {
  it('the first start of a job saved by an older Koloft runs nothing for times long past, and from then on the days Koloft is closed are made up by one run, for every agent, in a local and an SSH workspace', async () => {
    for (const backend of SESSION_BACKENDS) {
      for (const workspacePath of ['/ws/a', 'ssh://devbox/home/me/app']) {
        const where = `${backend} in ${workspacePath}`
        const daily = makeJob({ backend, workspacePath, schedule: { kind: 'daily', at: '08:00' } })
        const before = makeHarness([daily])
        before.runner.start()
        await before.fireTimers(at(10, 1))
        expect(before.launch, where).not.toHaveBeenCalled()
        expect(before.jobs[0].history, where).toEqual([])
        before.runner.stop()

        const jobs = before.loadedAgain()
        const opened = at(9, 0, 0, 2)
        const after = makeHarness(jobs, { bootTime: opened })
        after.setClock(opened)
        after.runner.start()
        await after.fireTimers(at(9, 1, 0, 2))
        expect(
          after.launches.map((l) => l.backend),
          where
        ).toEqual([backend])
        expect(jobs[0].history, where).toEqual([
          { dueAt: at(8, 0, 0, 1), state: 'missed', count: 2, until: at(8, 0, 0, 2) }
        ])
      }
    }
  })

  it('several jobs that are late, by a missed time or by a wait after each run that ran out long ago, start one after another, a tick apart, and hold back no job that is on time', async () => {
    const missed = (id: string): CronJob =>
      makeJob({ id, schedule: { kind: 'daily', at: '08:00' }, timesCheckedUntil: at(9, 0, 0, -1) })
    const waited = (id: string, waitFrom: number): CronJob =>
      makeJob({ id, schedule: { kind: 'after', n: 30, unit: 'minutes' }, waitFrom })
    const h = makeHarness([
      missed('missed-1'),
      missed('missed-2'),
      waited('waited-1', at(8, 0)),
      waited('waited-2', at(8, 0)),
      makeJob({ id: 'on-time' }),
      waited('just-waited', at(9, 30))
    ])
    h.runner.start()
    const startedOnEachTick: string[][] = []
    for (let i = 1; i <= 4; i++) {
      const before = h.launches.length
      await h.fireTimers(T0 + i * TICK_MS)
      startedOnEachTick.push(h.launches.slice(before).map((l) => l.jobId))
    }
    expect(startedOnEachTick).toEqual([
      ['missed-1', 'on-time', 'just-waited'],
      ['missed-2'],
      ['waited-1'],
      ['waited-2']
    ])
  })

  it('an after-each-run job held by three runs left waiting on work they left never keeps a missed job from starting', async () => {
    const h = makeHarness([
      makeJob({
        id: 'held',
        schedule: { kind: 'after', n: 30, unit: 'minutes' },
        waitFrom: at(8, 0),
        autoClose: true
      }),
      makeJob({
        id: 'missed',
        schedule: { kind: 'daily', at: '08:00' },
        timesCheckedUntil: at(9, 0, 0, -1)
      })
    ])
    h.flags.parked = ['monitor · tail -f bot.log']
    for (let i = 1; i <= RUNS_LEFT_WAITING_AT_MOST; i++) {
      await h.runner.runNow('held')
      h.runner.onBound(`tab-${i}`, `sess-${i}`)
      h.runner.onStatus(`tab-${i}`, 'working', 'waiting')
      await flush()
    }
    h.jobs[0].waitFrom = at(8, 0)
    h.runner.start()
    await h.fireTimers(at(10, 0, 20))
    expect(h.launches.slice(RUNS_LEFT_WAITING_AT_MOST).map((l) => l.jobId)).toEqual(['missed'])
  })

  describe('Koloft goes away while the run is still being started', () => {
    const MISSED: Partial<CronJob>[] = [
      { schedule: { kind: 'daily', at: '08:00' }, timesCheckedUntil: at(9, 0, 0, -1) },
      { schedule: { kind: 'once', date: '2026-09-02', at: '08:00' }, timesCheckedUntil: at(7, 0) }
    ]
    const asEditedByTheOwner = ({ history: _, createdAt: _c, ...job }: CronJob): CronSaveInput => ({
      ...job,
      task: 'Another task'
    })

    async function startsOnTheNextStart(jobs: CronJob[]): Promise<number> {
      const next = makeHarness(jobs, { bootTime: at(10, 30) })
      next.setClock(at(10, 30))
      next.runner.start()
      await next.fireTimers(at(10, 31))
      return next.launches.filter((l) => l.jobId === 'j1').length
    }

    async function beingStarted(over: Partial<CronJob>): Promise<{
      h: ReturnType<typeof makeHarness>
      launchEnds: (r: LaunchResult) => Promise<void>
    }> {
      let settle: (r: LaunchResult) => void = () => {}
      const launch = vi.fn(() => new Promise<LaunchResult>((r) => (settle = r)))
      const off = makeJob({ id: 'another', enabled: false })
      const h = makeHarness([makeJob(over), off], { launch })
      h.runner.start()
      await h.fireTimers(at(10, 0, 20))
      expect(launch).toHaveBeenCalledTimes(1)
      return {
        h,
        launchEnds: async (r) => {
          settle(r)
          await flush()
        }
      }
    }

    it.each(MISSED)(
      '$schedule.kind: the saved file still owes the run, whatever else is saved meanwhile, and no longer once the start has come to something',
      async (over) => {
        for (const end of [{ ok: true, tabId: 'tab-1' }, { ok: false }] as LaunchResult[]) {
          const { h, launchEnds } = await beingStarted(over)
          h.runner.delete('another')
          expect(h.save).toHaveBeenCalled()
          h.runner.quitSweep()
          expect(await startsOnTheNextStart(h.loadedAgain())).toBe(1)

          await launchEnds(end)
          expect(h.loadedAgain()[0].history.map((l) => l.state)).toEqual([
            end.ok ? 'ended' : 'failed',
            'missed'
          ])
          expect(await startsOnTheNextStart(h.loadedAgain())).toBe(0)
        }
      }
    )

    it.each(MISSED)(
      '$schedule.kind: what the owner changed or switched off meanwhile is saved as they left it, and is not made up',
      async (over) => {
        for (const [act, kept] of [
          [(h) => h.runner.setEnabled('j1', false), { enabled: false }],
          [(h) => h.runner.save(asEditedByTheOwner(h.jobs[0])), { task: 'Another task' }]
        ] as [(h: ReturnType<typeof makeHarness>) => void, Partial<CronJob>][]) {
          const { h, launchEnds } = await beingStarted(over)
          act(h)
          expect(h.loadedAgain()[0]).toMatchObject(kept)
          expect(await startsOnTheNextStart(h.loadedAgain())).toBe(0)
          await launchEnds({ ok: true, tabId: 'tab-1' })
          expect(h.loadedAgain()[0]).toMatchObject(kept)
        }
      }
    )

    it('a start that fails because Koloft is quitting leaves the run owed, with no failed line, toast or card, whether it fails before or after the quit writes its file', async () => {
      for (const over of [...MISSED, { schedule: { kind: 'daily', at: '10:00' } as const }]) {
        for (const failsBeforeTheFile of [true, false]) {
          const { h, launchEnds } = await beingStarted(over)
          h.flags.quitting = true
          if (failsBeforeTheFile) await launchEnds({ ok: false })
          h.runner.quitSweep()
          if (!failsBeforeTheFile) await launchEnds({ ok: false })
          expect(h.loadedAgain()[0].history).toEqual([])
          expect(h.jobs[0].history.map((l) => l.state)).not.toContain('failed')
          expect(h.toasts).toEqual([])
          expect(h.highNotices).toEqual([])
          expect(
            await startsOnTheNextStart(h.loadedAgain()),
            `${JSON.stringify(over.schedule)}, before the file: ${failsBeforeTheFile}`
          ).toBe(1)
        }
      }
    })

    it('the saved file keeps every older line and every run of the job that is still open, and only the new missed line waits', async () => {
      const older = { dueAt: at(8, 0, 0, -1), state: 'finished' } as const
      const h = makeHarness([
        makeJob({ ...MISSED[0], autoClose: true, history: [older] }),
        makeJob({ id: 'another', enabled: false })
      ])
      h.flags.startedOpen = 1
      await h.runner.runNow('j1')
      h.runner.onBound('tab-1', 's1')
      h.runner.onStatus('tab-1', 'working', 'waiting')
      await flush()
      h.launch.mockImplementation(() => new Promise<LaunchResult>(() => {}))
      h.runner.start()
      await h.fireTimers(at(10, 0, 20))
      expect(h.launch).toHaveBeenCalledTimes(2)
      expect(h.jobs[0].history.map((l) => l.state)).toContain('missed')

      const kept = [{ dueAt: T0, sessionId: 's1', liveState: 'done' }, older]
      h.runner.delete('another')
      expect(h.loadedAgain()[0].history).toMatchObject(kept)
      h.runner.quitSweep()
      expect(h.loadedAgain()[0].history).toMatchObject(kept)
    })
  })

  it('once Koloft is quitting nothing new starts, also when it began to quit while Koloft looked at the folder or checked it for git, and the next start makes the run up', async () => {
    for (const quitBegins of ['before the tick', 'dirExists', 'gitDirExists'] as const) {
      const h = makeHarness([makeJob()])
      h.runner.start()
      if (quitBegins === 'before the tick') h.flags.quitting = true
      else h.deps[quitBegins] = async () => (h.flags.quitting = true)
      await h.fireTimers(at(10, 1))
      expect(h.flags.quitting).toBe(true)
      expect(h.launch, quitBegins).not.toHaveBeenCalled()
      h.runner.quitSweep()

      const next = makeHarness(h.loadedAgain(), { bootTime: at(10, 30) })
      next.setClock(at(10, 30))
      next.runner.start()
      await next.fireTimers(at(10, 31))
      expect(next.launch, quitBegins).toHaveBeenCalledTimes(1)
    }
  })

  it('once a clock that was days ahead is put right, a job runs at its next real time, seconds later, also when Koloft was started again in between', async () => {
    const justBefore = at(9, 59, 50)
    for (const startedAgain of [false, true]) {
      const h = makeHarness([makeJob()])
      h.setClock(at(9, 0))
      h.runner.start()
      await h.sleepUntil(at(10, 0, 0, 3), 'never')
      await h.fireTimers(at(10, 1, 0, 3))
      expect(h.launch).toHaveBeenCalledTimes(1)
      h.runner.onPtyExit('tab-1')

      const right = startedAgain ? makeHarness(h.loadedAgain(), { bootTime: justBefore }) : h
      right.launches.length = 0
      right.setClock(justBefore)
      if (startedAgain) right.runner.start()
      else await right.tick()
      await right.fireTimers(at(10, 1))
      expect(right.runner.state().live, `started again: ${startedAgain}`).toMatchObject([
        { dueAt: at(10, 0) }
      ])
      expect(right.launches).toHaveLength(1)
    }
  })

  it('a clock set back by a few minutes does not run the same time twice', async () => {
    const h = makeHarness([makeJob()])
    h.runner.start()
    await h.fireTimers(at(10, 0, 20))
    h.runner.onPtyExit('tab-1')
    h.setClock(at(9, 57))
    await h.tick()
    await h.fireTimers(at(10, 2))
    expect(h.launch).toHaveBeenCalledTimes(1)
  })

  it('the first start of a job saved by an older Koloft does not run a time again that its history has a line for', async () => {
    for (const line of [
      { dueAt: at(10, 0), state: 'finished' },
      { dueAt: at(10, 0, 0, -1), state: 'failed', count: 2, until: at(10, 0) }
    ] as CronJob['history']) {
      const h = makeHarness([makeJob({ history: [line] })], { bootTime: at(10, 3) })
      h.setClock(at(10, 3))
      h.runner.start()
      await h.fireTimers(at(10, 6))
      expect(h.launch, line.state).not.toHaveBeenCalled()
      expect(h.jobs[0].history).toEqual([line])
    }
  })

  describe('back just before the next set time', () => {
    const missedYesterday = (): CronJob =>
      makeJob({
        workspacePath: 'ssh://devbox/home/me/app',
        timesCheckedUntil: at(9, 0, 0, -1)
      })

    it('the set time finds the catch-up run open and is skipped', async () => {
      const h = makeHarness([missedYesterday()], { bootTime: at(9, 59) })
      h.setClock(at(9, 59))
      h.runner.start()
      await h.fireTimers(at(10, 0, 40))
      expect(h.launch).toHaveBeenCalledTimes(1)
      expect(h.jobs[0].history).toMatchObject([
        { dueAt: at(10, 0), state: 'skipped' },
        { dueAt: at(10, 0, 0, -1), state: 'missed' }
      ])
    })

    it('one run starts when the set time comes while the catch-up is still being started', async () => {
      let started: (r: LaunchResult) => void = () => {}
      const launch = vi.fn(() => new Promise<LaunchResult>((r) => (started = r)))
      const h = makeHarness([missedYesterday()], { bootTime: at(9, 59), launch })
      h.setClock(at(9, 59))
      h.runner.start()
      await h.fireTimers(at(10, 0, 20))
      started({ ok: true, tabId: 'tab-1' })
      await flush()
      await h.fireTimers(at(10, 1))
      expect(launch).toHaveBeenCalledTimes(1)
      expect(h.jobs[0].history[0]).toMatchObject({ dueAt: at(10, 0), state: 'skipped' })
    })

    it('one run starts, as the one of the set time, when that comes while the machine is still looking for the folder, which it is asked once', async () => {
      let found: (there: boolean) => void = () => {}
      const dirExists = vi.fn(() => new Promise<boolean>((r) => (found = r)))
      const h = makeHarness([missedYesterday()], { bootTime: at(9, 59), dirExists })
      h.setClock(at(9, 59))
      h.runner.start()
      await h.fireTimers(at(10, 0, 20))
      expect(dirExists).toHaveBeenCalledTimes(1)
      found(true)
      await flush()
      await h.fireTimers(at(10, 1))
      expect(h.launch).toHaveBeenCalledTimes(1)
      expect(h.runner.state().live).toMatchObject([{ dueAt: at(10, 0) }])
      expect(h.jobs[0].history).toEqual([{ dueAt: at(10, 0, 0, -1), state: 'missed' }])
    })
  })

  it.each([
    { sleep: 'a long sleep', asleep: at(10, 0, 40), awake: at(12, 0) },
    {
      sleep: 'a long sleep whose wake finds the start deadline overdue before the tick',
      asleep: at(10, 4, 55),
      awake: at(12, 0)
    },
    { sleep: 'a sleep of 55 seconds', asleep: at(10, 4, 20), awake: at(10, 5, 15) },
    {
      sleep: 'a long sleep that falls while its screen is read at the start deadline',
      asleep: at(10, 5),
      awake: at(12, 0)
    },
    {
      sleep: 'a long sleep whose wake finds that screen read before the tick',
      asleep: at(10, 5),
      awake: at(12, 0),
      screenFirst: true
    }
  ])(
    'a run cut by $sleep as it started gets its whole time to start again after the wake, and is stopped only when that is over too',
    async ({ asleep, awake, screenFirst }) => {
      let screenIsRead = (_screen: string[]): void => {}
      const h = makeHarness([makeJob({ schedule: { kind: 'daily', at: '21:00' } })], {
        screenSinceItsLaunch: () => new Promise((r) => (screenIsRead = r))
      })
      h.runner.start()
      await h.runner.runNow('j1')
      await h.fireTimers(asleep)

      if (screenFirst) {
        h.setClock(awake)
        screenIsRead([])
        await flush()
      }
      await h.sleepUntil(awake)
      screenIsRead([])
      await h.fireTimers(awake + 5 * MIN - 1 * SEC)
      expect(h.killTab).not.toHaveBeenCalled()
      expect(h.runner.state().live).toMatchObject([{ state: 'launching' }])

      await h.fireTimers(awake + 5 * MIN)
      screenIsRead([])
      await flush()
      expect(h.killTab).toHaveBeenCalledTimes(1)
      expect(h.jobs[0].history).toMatchObject([
        { state: 'failed', note: 'Claude did not start within 5 minutes and said nothing' }
      ])
    }
  )
})

describe('CronRunner — a due in a workspace on a machine that does not answer', () => {
  const REMOTE: Partial<CronJob> = { workspacePath: 'ssh://devbox/home/me/app' }
  const UNREACHABLE = 'devbox cannot be reached: ssh: connect to host devbox port 22: timed out'

  const QUESTIONS = ['dirExists', 'gitDirExists'] as const

  function onAMachine(
    job: Partial<CronJob> = {},
    leavesUnanswered: (typeof QUESTIONS)[number] = 'dirExists',
    why = 'ssh: connect to host devbox port 22: timed out'
  ): ReturnType<typeof makeHarness> & { machine: { answers: boolean } } {
    const machine = { answers: false }
    const h = makeHarness([makeJob({ ...REMOTE, ...job })])
    const itsAnswer = h.deps[leavesUnanswered]
    h.deps[leavesUnanswered] = async (dir) => {
      if (!machine.answers) throw new Error(why)
      return itsAnswer(dir)
    }
    h.runner.start()
    return { ...h, machine }
  }

  it.each(QUESTIONS)(
    'waits without a word while %s gets no answer, and starts at its own time, in its own worktree, once the machine answers, for every agent',
    async (question) => {
      for (const backend of SESSION_BACKENDS) {
        const h = onAMachine({ backend }, question)
        await h.fireTimers(at(10, 3))
        expect(h.launch, backend).not.toHaveBeenCalled()
        expect(h.jobs[0].history, backend).toEqual([])
        expect(h.toasts, backend).toEqual([])

        h.machine.answers = true
        await h.fireTimers(at(10, 3, 20))
        expect(h.launches, backend).toMatchObject([
          { backend, worktree: 'nightly-report-260902-1000' }
        ])
        expect(h.runner.state().live, backend).toMatchObject([{ dueAt: T0 }])
        expect(h.jobs[0].history, backend).toEqual([])
      }
    }
  )

  it.each(QUESTIONS)(
    'gives up after three minutes without an answer to %s, once, and its line and its Inbox card say the machine cannot be reached; a one-time job and one that runs a while after each run do the same',
    async (question) => {
      for (const schedule of [
        { kind: 'daily', at: '10:00' },
        { kind: 'once', date: '2026-09-02', at: '10:00' },
        { kind: 'after', n: 1, unit: 'hours' }
      ] as CronJob['schedule'][]) {
        const h = onAMachine({ schedule }, question)
        await h.fireTimers(at(10, 10))
        expect(h.launch, schedule.kind).not.toHaveBeenCalled()
        expect(h.jobs[0].history, schedule.kind).toEqual([
          { dueAt: expect.any(Number), state: 'failed', note: UNREACHABLE }
        ])
        expect(h.inbox.all(), schedule.kind).toMatchObject([
          { state: 'needs-you', blocks: [{ type: 'text', text: UNREACHABLE }] }
        ])
      }
    }
  )

  it.each(QUESTIONS)(
    'when %s gets no answer because the shared connection to the machine is full, it waits as long, and then the line, its Inbox card and a Run now say that too many tabs share one connection, never that the machine cannot be reached',
    async (question) => {
      const h = onAMachine({}, question, CONNECTION_FULL_NOTICE)
      const saysFull = `devbox: ${CONNECTION_FULL_NOTICE}`
      await h.fireTimers(at(10, 2))
      expect(h.jobs[0].history).toEqual([])
      await h.fireTimers(at(10, 10))
      expect(h.jobs[0].history).toEqual([{ dueAt: T0, state: 'failed', note: saysFull }])
      expect(h.inbox.all()).toMatchObject([
        { state: 'needs-you', blocks: [{ type: 'text', text: saysFull }] }
      ])
      expect(await h.runner.runNow('j1')).toMatchObject({ ok: false, why: saysFull })
    }
  )

  it('a sleep in the middle of the wait starts the wait over', async () => {
    const h = onAMachine()
    await h.fireTimers(at(10, 2))
    await h.sleepUntil(at(12, 0))
    await h.fireTimers(at(12, 3))
    expect(h.jobs[0].history).toEqual([])

    h.machine.answers = true
    await h.fireTimers(at(12, 3, 20))
    expect(h.launch).toHaveBeenCalledTimes(1)
    expect(h.jobs[0].history).toEqual([{ dueAt: T0, state: 'missed' }])
  })

  it('a wait that began while the clock was ahead still ends after three minutes once the clock is right', async () => {
    const h = onAMachine({ schedule: { kind: 'daily', at: '11:00' } })
    await h.sleepUntil(at(11, 0, 0, 1), 'never')
    await h.fireTimers(at(11, 1, 0, 1))
    h.setClock(at(10, 59))
    await h.tick()
    await h.fireTimers(at(11, 2, 59))
    expect(h.jobs[0].history).toEqual([])
    await h.fireTimers(at(11, 3, 20))
    expect(h.jobs[0].history).toMatchObject([
      { dueAt: at(11, 0), state: 'failed', note: UNREACHABLE }
    ])
  })

  const gaveUp = ({ history }: CronJob): boolean =>
    history.some((l) => l.state === 'failed' && !l.manual)

  it('the wait counts from the start of this outage: a machine that answered in between starts it afresh', async () => {
    const machine = { answers: false }
    const missed = (id: string): CronJob =>
      makeJob({
        ...REMOTE,
        id,
        schedule: { kind: 'daily', at: '08:00' },
        timesCheckedUntil: at(9, 0, 0, -1)
      })
    const h = makeHarness([missed('first'), missed('second')], {
      dirExists: async () => {
        if (!machine.answers) throw new Error('ssh: timed out')
        return true
      }
    })
    h.runner.start()
    await h.fireTimers(at(10, 2))
    machine.answers = true
    await h.fireTimers(at(10, 2, 20))
    expect(h.launches.map((l) => l.jobId)).toEqual(['first'])

    machine.answers = false
    await h.fireTimers(at(10, 5, 20))
    expect(gaveUp(h.jobs[1])).toBe(false)
    await h.fireTimers(at(10, 5, 40))
    expect(gaveUp(h.jobs[1])).toBe(true)
  })

  it('a Run now in the middle of the wait starts it afresh', async () => {
    const h = onAMachine()
    await h.fireTimers(at(10, 2))
    await h.runner.runNow('j1')
    await h.fireTimers(at(10, 5))
    expect(gaveUp(h.jobs[0])).toBe(false)
    await h.fireTimers(at(10, 5, 20))
    expect(gaveUp(h.jobs[0])).toBe(true)
  })

  it('a folder the machine says is gone is missing at once, with no wait, and the line names the folder and the machine', async () => {
    const h = onAMachine()
    h.machine.answers = true
    h.flags.dir = false
    await h.fireTimers(at(10, 0, 20))
    expect(h.jobs[0].history).toEqual([
      { dueAt: T0, state: 'failed', note: 'the folder is missing: /home/me/app on devbox' }
    ])
  })

  it.each(QUESTIONS)(
    'Run now does not wait for an answer to %s: it says at once that the machine cannot be reached',
    async (question) => {
      const h = onAMachine({ schedule: { kind: 'daily', at: '21:00' } }, question)
      expect(await h.runner.runNow('j1')).toEqual({
        ok: false,
        reason: 'unreachable',
        why: UNREACHABLE
      })
      expect(h.jobs[0].history).toEqual([
        { dueAt: T0, state: 'failed', note: UNREACHABLE, manual: true }
      ])
      expect(h.toasts).toEqual([`⏰ Nightly report could not start: ${UNREACHABLE}`])
    }
  )
})

describe('CronRunner — a live run growing up', () => {
  async function started(): Promise<ReturnType<typeof makeHarness>> {
    const h = makeHarness([makeJob()])
    await h.runner.runNow('j1')
    return h
  }

  it('binding clears the deadline and turns launching into running', async () => {
    const h = await started()
    h.runner.onBound('tab-1', 'sess-1')
    expect(h.runner.state().live[0]).toMatchObject({ state: 'running', sessionId: 'sess-1' })
    await h.fireTimers(T0 + 5 * MIN)
    expect(h.killTab).not.toHaveBeenCalled()
    expect(h.jobs[0].history).toEqual([])
  })

  it('a job that names a model, landing on an endpoint account that pins its own, says so on its History line; a job with no model never does', async () => {
    const endpointAccountWithModelOf = (): string => 'glm'
    for (const [model, note] of [
      ['opus', 'model set by the endpoint account glm'],
      [undefined, undefined]
    ] as const) {
      const h = makeHarness([makeJob(model ? { model } : {})], { endpointAccountWithModelOf })
      await h.runner.runNow('j1')
      h.runner.onBound('tab-1', 'sess-1')
      h.runner.onPtyExit('tab-1')
      expect(h.jobs[0].history[0]?.note, String(model)).toBe(note)
    }
  })

  it('working → waiting means the turn ended', async () => {
    const h = await started()
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    expect(h.runner.state().live[0].state).toBe('done')
  })

  it('approval → waiting also means the turn ended', async () => {
    const h = await started()
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'approval', 'waiting')
    expect(h.runner.state().live[0].state).toBe('done')
  })

  it('waiting → waiting changes nothing', async () => {
    const h = await started()
    h.runner.onBound('tab-1', 'sess-1')
    const before = h.states.length
    h.runner.onStatus('tab-1', 'waiting', 'waiting')
    expect(h.runner.state().live[0].state).toBe('running')
    expect(h.states).toHaveLength(before)
  })

  it('cannot finish a run that has not started yet, even when a status edge beats SessionStart', async () => {
    const h = makeHarness([makeJob()], { bindDeadlineMs: 5 * SEC })
    await h.runner.runNow('j1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    expect(h.runner.state().live[0].state).toBe('launching')
    await h.fireTimers(T0 + 5 * SEC)
    expect(h.killTab).toHaveBeenCalledTimes(1)
    expect(h.jobs[0].history[0]).toMatchObject({
      state: 'failed',
      note: 'Claude did not start within 5 seconds'
    })
  })

  it('a new turn after done goes back to running', async () => {
    const h = await started()
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    h.runner.onStatus('tab-1', 'waiting', 'working')
    expect(h.runner.state().live[0].state).toBe('running')
  })

  it('a pty exit after the run was working is closed, with its folder and its session written down', async () => {
    const h = await started()
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    h.runner.onPtyExit('tab-1')
    expect(h.jobs[0].history).toEqual([
      {
        dueAt: T0,
        state: 'closed',
        worktree: 'nightly-report-260902-1000',
        manual: true,
        sessionId: 'sess-1'
      }
    ])
    expect(h.runner.state().live).toEqual([])
  })

  it.each([
    [{ exitCode: 1 }, 'exited (code 1)'],
    [{ exitCode: 0, signal: 9 }, 'killed (signal 9)']
  ])(
    'an agent that quits on its own after the run started is written as quit with how it ended, never as closed by you (%o)',
    async (how, note) => {
      const h = await started()
      h.runner.onBound('tab-1', 'sess-1')
      h.runner.onPtyExit('tab-1', undefined, { ...how, unexpected: true })
      expect(h.jobs[0].history).toEqual([
        {
          dueAt: T0,
          state: 'quit',
          note,
          worktree: 'nightly-report-260902-1000',
          manual: true,
          sessionId: 'sess-1'
        }
      ])
      expect(h.runner.state().live).toEqual([])
    }
  )

  const ENDS_OF_A_LEFT_OPEN_RUN: {
    how: string
    statuses: SessionStatus[]
    turnFails?: true
    closedByTheOwner?: true
    words: string
  }[] = [
    { how: 'finished', statuses: ['waiting'], words: 'Done — went to sleep' },
    {
      how: 'finished, was told to ask what comes next and sleeps with that question open',
      statuses: ['waiting', 'working', 'approval'],
      words: 'Done — went to sleep'
    },
    {
      how: 'asked in the middle of its task, was answered and finished',
      statuses: ['approval', 'working', 'waiting'],
      words: 'Done — went to sleep'
    },
    {
      how: 'asked in the middle of its task and got no answer',
      statuses: ['approval'],
      words: 'Went to sleep'
    },
    { how: 'never started its first turn', statuses: [], words: 'Went to sleep' },
    {
      how: 'had its turn fail',
      statuses: ['waiting'],
      turnFails: true,
      words: 'Went to sleep'
    },
    {
      how: 'finished and was closed by the owner while awake',
      statuses: ['waiting'],
      closedByTheOwner: true,
      words: 'Closed by you'
    }
  ]
  it.each(ENDS_OF_A_LEFT_OPEN_RUN)(
    'a run left open that $how reads "$words" in History once its tab is asleep or closed, also after a restart, and the next due time starts a run instead of being skipped',
    async ({ statuses, turnFails, closedByTheOwner, words }) => {
      const hourly = makeJob({ schedule: { kind: 'every', n: 1, unit: 'hours' } })
      const h = makeHarness([hourly], {
        bootTime: at(10, 30),
        failedTurn: () => (turnFails ? 'API Error: 429 rate limit' : undefined)
      })
      h.runner.start()
      await h.tick(at(11, 0, 20))
      h.runner.onBound('tab-1', 'sess-1')
      let prev: SessionStatus = 'working'
      for (const next of statuses) {
        h.runner.onStatus('tab-1', prev, next)
        prev = next
      }
      h.runner.onPtyExit('tab-1', undefined, { exitCode: 0, asleep: !closedByTheOwner })

      const [afterRestart] = sanitizeCron({ version: 1, jobs: h.jobs }, ['/ws/a']).jobs
      expect(h.jobs[0].history.map(histText)).toEqual([words])
      expect(afterRestart.history.map(histText)).toEqual([words])

      await h.tick(at(12, 0, 20))
      expect(h.launches).toHaveLength(2)
      expect(h.jobs[0].history.map(histText)).toEqual([words])
    }
  )

  const DIED_ON_AN_ERROR = [
    '',
    'node:internal/modules/run_main:128',
    "Error: EACCES: permission denied, open '/home/me/.config/x'",
    '    at Object.openSync (node:fs:573:18)',
    'Error: a later one'
  ]
  it.each<{
    how: string
    backend: BackendId
    exit?: Parameters<CronRunner['onPtyExit']>[2]
    screen?: string[]
    note: string
  }>([
    {
      how: 'was closed by hand',
      backend: 'claude',
      screen: DIED_ON_AN_ERROR,
      note: 'Claude exited before it started'
    },
    {
      how: 'exited normally',
      backend: 'claude',
      exit: { exitCode: 0 },
      screen: DIED_ON_AN_ERROR,
      note: 'Claude exited before it started'
    },
    {
      how: 'exited on an error',
      backend: 'claude',
      exit: { exitCode: 7, unexpected: true },
      screen: DIED_ON_AN_ERROR,
      note: "Claude exited (code 7) before it started: Error: EACCES: permission denied, open '/home/me/.config/x'"
    },
    {
      how: 'exited on an error that Koloft’s own line only points at',
      backend: 'codex',
      exit: { exitCode: 255, unexpected: true },
      screen: [
        '[Koloft] Codex could not be found, fetching it',
        'ssh: connect to host devbox port 22: Operation timed out',
        '[Koloft] could not connect or push files — see the error above'
      ],
      note: 'Codex exited (code 255) before it started: ssh: connect to host devbox port 22: Operation timed out'
    },
    {
      how: 'got no account from Koloft',
      backend: 'claude',
      exit: { exitCode: 78, unexpected: true },
      screen: ['koloft: picking an account took too long. Try again.'],
      note: 'Claude exited (code 78) before it started: koloft: picking an account took too long. Try again.'
    },
    {
      how: 'died under a warning and above the goodbyes of tmux and ssh',
      backend: 'claude',
      exit: { exitCode: 137, unexpected: true },
      screen: [
        'bash: warning: setlocale: LC_ALL: cannot change locale (C.UTF-8)',
        'zsh: killed     claude',
        '[exited]',
        'Shared connection to devbox closed.'
      ],
      note: 'Claude exited (code 137) before it started: zsh: killed claude'
    },
    {
      how: 'was cut off by its machine',
      backend: 'agy',
      exit: { exitCode: 255, unexpected: true },
      screen: ['Connection to devbox closed by remote host.', 'Connection to devbox closed.'],
      note: 'Antigravity exited (code 255) before it started: Connection to devbox closed by remote host.'
    },
    {
      how: 'exited on an error whose first line is only a heading',
      backend: 'codex',
      exit: { exitCode: 101, unexpected: true },
      screen: [
        "thread 'main' panicked at src/main.rs:5:",
        'called `Option::unwrap()` on a `None` value',
        'note: run with `RUST_BACKTRACE=1` to display a backtrace'
      ],
      note: "Codex exited (code 101) before it started: thread 'main' panicked at src/main.rs:5: called `Option::unwrap()` on a `None` value"
    },
    {
      how: 'was killed with no screen to read',
      backend: 'agy',
      exit: { exitCode: 0, signal: 9, unexpected: true },
      note: 'Antigravity was killed (signal 9) before it started'
    }
  ])(
    'a run whose tab $how before it ever bound reads "$note"',
    async ({ backend, exit, screen, note }) => {
      const h = makeHarness([makeJob({ backend })])
      h.flags.screen = screen
      await h.runner.runNow('j1')
      h.runner.onPtyExit('tab-1', undefined, exit)
      expect(h.jobs[0].history[0]).toMatchObject({ state: 'failed', note })
      expect(h.toasts).toEqual([
        '⏰ Nightly report started',
        `⏰ Nightly report could not start: ${note}`
      ])
      await h.runner.runNow('j1')
      expect(h.launch).toHaveBeenCalledTimes(2)
    }
  )

  it.each([
    { secret: 'a Claude account token', is: `sk-ant-oat01-${'Ab3_'.repeat(20)}` },
    { secret: 'the first letters of a key', is: 'sk-ant-abc' },
    { secret: 'a tab pass', is: '0a1b2c3d'.repeat(8) },
    { secret: 'an API key in two parts', is: `${'0a1b2c3d'.repeat(4)}.QwErTyUiOp123456` },
    { secret: 'a base64 key', is: `Ab3+/${'Cd4/'.repeat(9)}==` },
    { secret: 'an address with a login', is: 'https://me:hunter@example.com/x', leaks: 'hunter' },
    { secret: 'a login header', is: 'Authorization: Basic bWU6aHVudGVy', leaks: 'bWU6aHVudGVy' },
    { secret: 'a key given as an option', is: '--api-key hunter', leaks: 'hunter' },
    { secret: 'a quoted value', is: 'token: "correct horse battery"', leaks: 'horse' },
    { secret: 'a value with & in it', is: 'PASS=correct&horse', leaks: 'horse' },
    { secret: 'any cookie of a header', is: 'Cookie: theme=dark; sid=hunter', leaks: 'hunter' },
    { secret: 'the answer to a question', is: 'password for me: hunter', leaks: 'hunter' },
    { secret: 'a value in escaped JSON', is: String.raw`{\"token\":\"hunter\"}`, leaks: 'hunter' }
  ])(
    'the error of a run that could not start never carries $secret into the saved file, a toast or a card',
    async ({ is, leaks }) => {
      const h = makeHarness([makeJob()], { bootTime: T0 - 1 * MIN })
      h.flags.screen = [`Error: refused ${is}`]
      h.runner.start()
      await h.tick(at(10, 0, 20))
      h.runner.onPtyExit('tab-1', undefined, { exitCode: 1, unexpected: true })
      await flush()

      expect(h.loadedAgain()[0].history[0].note).toMatch(/: Error: refused .*…/)
      const told = JSON.stringify([h.loadedAgain(), h.toasts, h.inbox.all(), h.highNotices])
      expect(h.inbox.all()).toHaveLength(1)
      for (const part of leaks ? [leaks] : is.split(/[./]+/)) expect(told).not.toContain(part)
    }
  )

  it('with "Close it" on, a finished run that would lose nothing closes for good and writes "finished" once; the next due starts instead of being skipped', async () => {
    const h = makeHarness([makeJob({ autoClose: true })])
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    h.runner.onPtyExit('tab-1')

    expect(h.closeForGood.mock.calls).toEqual([['tab-1', '/ws/a', 'nightly-report-260902-1000']])
    expect(h.killTab).not.toHaveBeenCalled()
    expect(h.jobs[0].history).toEqual([
      {
        dueAt: T0,
        state: 'finished',
        worktree: 'nightly-report-260902-1000',
        manual: true,
        sessionId: 'sess-1'
      }
    ])
    expect(h.runner.state().live).toEqual([])
    expect(h.toasts.at(-1)).toBe('⏰ Nightly report finished and closed')

    expect(await h.runner.runNow('j1')).toEqual({ ok: true })
  })

  type Harness = ReturnType<typeof makeHarness>
  const USED_NO_TOOL: Partial<Turn> = {}
  async function inItsFirstTurn(
    job: Partial<CronJob> = { autoClose: true },
    over: Partial<RunnerDeps> = {}
  ): Promise<Harness> {
    const h = makeHarness([makeJob(job)], over)
    h.flags.turnsEndWithTheirMoment = false
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    return h
  }
  async function itsTurnEnds(h: Harness, how: Partial<Turn>, before: SessionStatus = 'working') {
    h.runner.onStatus('tab-1', before, 'waiting')
    h.turnEnded('tab-1', how)
    await flush()
  }

  it.each(['before', 'after'])(
    'with "Close it" on, a run whose first turn used no tool is told so once and left open, and closes when its next turn ends, though that one used no tool either; its turn is heard to end %s its state changes',
    async (heard) => {
      const h = await inItsFirstTurn()
      if (heard === 'before') h.turnEnded('tab-1', USED_NO_TOOL)
      await flush()
      expect(h.tellItDidNothing).not.toHaveBeenCalled()
      h.runner.onStatus('tab-1', 'working', 'waiting')
      await flush()
      if (heard === 'after') h.turnEnded('tab-1', USED_NO_TOOL)
      await flush()
      expect(h.tellItDidNothing.mock.calls).toEqual([['tab-1']])
      expect(h.closeForGood).not.toHaveBeenCalled()

      h.runner.onStatus('tab-1', 'waiting', 'working')
      await h.fireTimers(T0 + 1 * MIN)
      expect(h.closeForGood).not.toHaveBeenCalled()

      await itsTurnEnds(h, USED_NO_TOOL)
      expect(h.closeForGood).toHaveBeenCalledTimes(1)
      expect(h.tellItDidNothing).toHaveBeenCalledTimes(1)
    }
  )

  it('with "Close it" on, a run told that its first turn used no tool, or that Koloft could not tell, is looked at afresh at the next check: kept open by what is there by then, and closed once nothing is', async () => {
    for (const over of [
      {},
      { tellItDidNothing: async () => false },
      { tellItDidNothing: async () => Promise.reject(new Error('gone')) }
    ]) {
      const h = await inItsFirstTurn({ autoClose: true }, over)
      await itsTurnEnds(h, USED_NO_TOOL)
      expect(h.closeForGood).not.toHaveBeenCalled()

      h.flags.left = ['Changes not committed:\n?? report.md']
      await h.fireTimers(T0 + 1 * MIN)
      expect(h.closeForGood).not.toHaveBeenCalled()
      expect(h.toasts.at(-1)).toContain('Changes not committed')

      h.flags.left = []
      await h.fireTimers(T0 + 2 * MIN)
      expect(h.closeForGood).toHaveBeenCalledTimes(1)
    }
  })

  it('with "Close it" on, a run whose first turn used a tool, was stopped by the owner or asked the owner something is told nothing and closes as soon as that turn ends', async () => {
    const usedATool = await inItsFirstTurn()
    await itsTurnEnds(usedATool, { usedATool: true })
    const stopped = await inItsFirstTurn()
    await itsTurnEnds(stopped, { cutShort: 'interrupted' })
    const asked = await inItsFirstTurn()
    asked.runner.onStatus('tab-1', 'working', 'approval')
    await itsTurnEnds(asked, USED_NO_TOOL, 'approval')
    for (const h of [usedATool, stopped, asked]) {
      expect(h.tellItDidNothing).not.toHaveBeenCalled()
      expect(h.closeForGood).toHaveBeenCalledTimes(1)
    }
  })

  it('with "Close it" on, a run whose first turn is never heard to end, as when the owner stops Claude with Esc, is told nothing and closes at the next check', async () => {
    const h = await inItsFirstTurn()
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    expect(h.closeForGood).not.toHaveBeenCalled()
    await h.fireTimers(T0 + 1 * MIN)
    expect(h.closeForGood).toHaveBeenCalledTimes(1)
    expect(h.tellItDidNothing).not.toHaveBeenCalled()
  })

  it('with "Close it" on, a run whose second turn began before Koloft could tell it anything is told nothing, and closes when that turn ends', async () => {
    const promptedAfterEsc = await inItsFirstTurn()
    promptedAfterEsc.runner.onStatus('tab-1', 'working', 'waiting')
    promptedAfterEsc.runner.onStatus('tab-1', 'waiting', 'working')
    const heardLate = await inItsFirstTurn()
    heardLate.turnEnded('tab-1', USED_NO_TOOL, true)
    for (const h of [promptedAfterEsc, heardLate]) {
      h.turnEnded('tab-1', USED_NO_TOOL)
      h.runner.onStatus('tab-1', 'working', 'waiting')
      await flush()
      expect(h.tellItDidNothing).not.toHaveBeenCalled()
      expect(h.closeForGood).toHaveBeenCalledTimes(1)
    }
  })

  it('a run not set to "Close it" whose first turn used no tool is told nothing and stays open', async () => {
    const h = await inItsFirstTurn({})
    await itsTurnEnds(h, USED_NO_TOOL)
    await h.fireTimers(T0 + 1 * MIN)
    expect(h.tellItDidNothing).not.toHaveBeenCalled()
    expect(h.closeForGood).not.toHaveBeenCalled()
  })

  it('with "Close it" on, the update sent as the turn ends already says the run is closing, before Koloft has looked at its folder', async () => {
    const h = makeHarness([makeJob({ autoClose: true })])
    h.flags.left = ['Changes not committed:\n?? report.md']
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')

    expect(lastRunOf(h.jobs[0], h.states.at(-1)!.live, new Date(T0))?.words).toBe('done — closing')
  })

  it('a run that finished before "Close it" was switched on is not being closed, so it still says it waits for you', async () => {
    const h = makeHarness([makeJob()])
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    h.jobs[0].autoClose = true

    expect(lastRunOf(h.jobs[0], h.runner.state().live, new Date(T0))?.words).toBe(
      'done — waiting for you'
    )
  })

  it('a run whose "Close it" was switched off at its next check, then on again, is no longer being closed, so it says it waits for you', async () => {
    const h = makeHarness([makeJob({ autoClose: true })])
    h.flags.busy = true
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    delete h.jobs[0].autoClose
    await h.fireTimers(T0 + 1 * MIN)
    h.jobs[0].autoClose = true

    expect(lastRunOf(h.jobs[0], h.runner.state().live, new Date(T0))?.words).toBe(
      'done — waiting for you'
    )
  })

  it('with "Close it" on, a finished run still working in the background stays open without a word, and closes at a later check once that work is over', async () => {
    const h = makeHarness([makeJob({ autoClose: true })])
    h.flags.busy = true
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    await h.fireTimers(T0 + 1 * MIN)

    expect(h.closeForGood).not.toHaveBeenCalled()
    expect(h.runner.state().live[0]).toMatchObject({
      state: 'done',
      closing: 'after-background-work'
    })
    expect(h.runner.state().live[0].kept).toBeUndefined()
    expect(h.notify).not.toHaveBeenCalled()

    h.flags.busy = false
    await h.fireTimers(T0 + 2 * MIN)
    expect(h.closeForGood).toHaveBeenCalledTimes(1)
    expect(h.jobs[0].history[0].state).toBe('finished')
  })

  it('with "Close it" on, a finished run whose check of its folder or of the sessions it started fails stays open without a word and reads as before, and closes at a later check once the check works', async () => {
    for (const failing of ['whatIsLeft', 'sessionsItStartedOpen'] as const) {
      let fails = true
      const h = makeHarness([makeJob({ autoClose: true })], {
        [failing]: async () => {
          if (fails) throw new Error('index.lock exists')
          return failing === 'whatIsLeft' ? [] : 0
        }
      })
      await h.runner.runNow('j1')
      h.runner.onBound('tab-1', 'sess-1')
      h.runner.onStatus('tab-1', 'working', 'waiting')
      await flush()
      await h.fireTimers(T0 + 1 * MIN)

      expect(h.closeForGood, failing).not.toHaveBeenCalled()
      expect(lastRunOf(h.jobs[0], h.runner.state().live, new Date(T0))?.words, failing).toBe(
        'done — closing'
      )
      expect(h.notify, failing).not.toHaveBeenCalled()

      fails = false
      await h.fireTimers(T0 + 2 * MIN)
      expect(h.closeForGood, failing).toHaveBeenCalledTimes(1)
      expect(h.jobs[0].history[0].state, failing).toBe('finished')
    }
  })

  it('with "Close it" on, a finished run whose end-of-run check fails three times in a row says once that it was not closed and why, and still closes once the check works', async () => {
    let fails = 0
    const h = makeHarness([makeJob({ autoClose: true })], {
      whatIsLeft: async () => {
        if (fails) throw new Error(`index.lock exists (${fails++})\nfatal: more detail`)
        return []
      }
    })
    h.flags.busy = true
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    expect(lastRunOf(h.jobs[0], h.runner.state().live, new Date(T0))?.words).toBe(
      'done — still finishing'
    )

    h.flags.busy = false
    fails = 1
    await h.fireTimers(T0 + 1 * MIN)
    await h.fireTimers(T0 + 2 * MIN)
    expect(h.notify).not.toHaveBeenCalled()
    expect(h.runner.whyNotClosed('tab-1')).toBeUndefined()

    await h.fireTimers(T0 + 3 * MIN)
    const why = 'could not check whether it can close — index.lock exists (3)'
    expect(h.closeForGood).not.toHaveBeenCalled()
    expect(h.notify.mock.calls).toEqual([['Nightly report', `Finished, but not closed — ${why}`]])
    expect(h.toasts.at(-1)).toBe(`⏰ Nightly report finished but was not closed: ${why}`)
    expect(h.runner.whyNotClosed('tab-1')).toBe(why)

    await h.fireTimers(T0 + 4 * MIN)
    await h.fireTimers(T0 + 5 * MIN)
    expect(h.notify).toHaveBeenCalledTimes(1)

    fails = 0
    await h.fireTimers(T0 + 6 * MIN)
    expect(h.closeForGood).toHaveBeenCalledTimes(1)
    expect(h.jobs[0].history[0].state).toBe('finished')
  })

  it('with "Close it" on, a run held by sessions it started whose check fails three times in a row says why once, even across another turn, stays counted as held by them, and reads so again, without a new word, once the check works', async () => {
    let fails = false
    const h = makeHarness([makeJob({ autoClose: true })], {
      sessionsItStartedOpen: async () => {
        if (fails) throw new Error('could not reach the host')
        return h.flags.startedOpen
      }
    })
    h.flags.startedOpen = 2
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    expect(h.notify).toHaveBeenCalledTimes(1)

    fails = true
    for (const minute of [1, 2, 3]) await h.fireTimers(T0 + minute * MIN)
    const why = 'could not check whether it can close — could not reach the host'
    expect(h.notify).toHaveBeenCalledTimes(2)
    expect(h.runner.whyNotClosed('tab-1')).toBe(why)
    expect(h.runner.state().live[0]).toMatchObject({
      closing: 'after-sessions-it-started',
      sessionsItStartedOpen: 2,
      letTheNextRunGo: true
    })

    h.runner.onStatus('tab-1', 'waiting', 'working')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    for (const minute of [4, 5]) await h.fireTimers(T0 + minute * MIN)
    expect(h.runner.whyNotClosed('tab-1')).toBe(why)
    expect(h.notify).toHaveBeenCalledTimes(2)

    fails = false
    await h.fireTimers(T0 + 6 * MIN)
    expect(lastRunOf(h.jobs[0], h.runner.state().live, new Date(T0))?.words).toBe(
      'done — 2 sessions it started are still open'
    )
    expect(h.runner.whyNotClosed('tab-1')).toBe('2 sessions it started are still open')
    expect(h.notify).toHaveBeenCalledTimes(2)
  })

  it('with "Close it" on, a failed end-of-run check counts from zero again after one that worked or after the run works again', async () => {
    for (const between of ['a check that works', 'a new turn'] as const) {
      let fails = true
      const h = makeHarness([makeJob({ autoClose: true })], {
        whatIsLeft: async () => {
          if (fails) throw new Error('index.lock exists')
          return h.flags.left
        }
      })
      await h.runner.runNow('j1')
      h.runner.onBound('tab-1', 'sess-1')
      h.runner.onStatus('tab-1', 'working', 'waiting')
      await flush()
      await h.fireTimers(T0 + 1 * MIN)

      let failsAgainFrom = T0 + 1 * MIN
      if (between === 'a check that works') {
        fails = false
        h.flags.left = ['Changes not committed:\n?? report.md']
        await h.fireTimers(T0 + 2 * MIN)
        failsAgainFrom = T0 + 3 * MIN
        fails = true
        h.flags.left = []
        h.notify.mockClear()
        await h.fireTimers(failsAgainFrom)
      } else {
        h.runner.onStatus('tab-1', 'waiting', 'working')
        h.runner.onStatus('tab-1', 'working', 'waiting')
        await flush()
      }
      await h.fireTimers(failsAgainFrom + MIN)
      expect(h.notify, between).not.toHaveBeenCalled()
      await h.fireTimers(failsAgainFrom + 2 * MIN)
      expect(h.notify, between).toHaveBeenCalledTimes(1)
    }
  })

  it('with "Close it" on, a run held by sessions it started still reads how many hold it while a later check of them fails, and closes once the check works and none is left', async () => {
    let fails = false
    const h = makeHarness([makeJob({ autoClose: true })], {
      sessionsItStartedOpen: async () => {
        if (fails) throw new Error('could not reach the host')
        return h.flags.startedOpen
      }
    })
    h.flags.startedOpen = 2
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()

    fails = true
    await h.fireTimers(T0 + 1 * MIN)
    expect(lastRunOf(h.jobs[0], h.runner.state().live, new Date(T0))?.words).toBe(
      'done — 2 sessions it started are still open'
    )

    fails = false
    h.flags.startedOpen = 0
    await h.fireTimers(T0 + 2 * MIN)
    expect(h.closeForGood).toHaveBeenCalledTimes(1)
  })

  it('with "Close it" on, a finished run that would lose work stays open, says what is left once, and closes at a later check once nothing is left', async () => {
    const h = makeHarness([makeJob({ autoClose: true })])
    h.flags.left = ['Changes not committed:\n?? report.md']
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    await h.fireTimers(T0 + 1 * MIN)

    expect(h.closeForGood).not.toHaveBeenCalled()
    expect(h.runner.state().live[0]).toMatchObject({
      state: 'done',
      kept: 'Changes not committed'
    })
    expect(h.notify.mock.calls).toEqual([
      ['Nightly report', 'Finished, but not closed — Changes not committed']
    ])
    expect(h.toasts.at(-1)).toBe(
      '⏰ Nightly report finished but was not closed: Changes not committed'
    )

    h.flags.left = []
    await h.fireTimers(T0 + 2 * MIN)
    expect(h.closeForGood).toHaveBeenCalledTimes(1)
    expect(h.runner.state().live).toEqual([])
  })

  it('with "Close it" on, a finished run held only by sessions it started stays open, says once why, lets the next run start, stays named on the last-run line as an earlier run, and closes for good once the last of them is closed', async () => {
    const h = makeHarness([makeJob({ autoClose: true })])
    h.flags.startedOpen = 2
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    h.flags.startedOpen = 1
    await h.fireTimers(T0 + 1 * MIN)

    expect(h.closeForGood).not.toHaveBeenCalled()
    expect(lastRunOf(h.jobs[0], h.runner.state().live, new Date(T0))?.words).toBe(
      'done — 1 session it started is still open'
    )
    expect(h.notify.mock.calls).toEqual([
      ['Nightly report', 'Finished, but not closed — 2 sessions it started are still open']
    ])
    expect(h.toasts.filter((t) => t.includes('not closed'))).toEqual([
      '⏰ Nightly report finished but was not closed: 2 sessions it started are still open'
    ])

    expect(await h.runner.runNow('j1')).toEqual({ ok: true })
    h.runner.onBound('tab-2', 'sess-2')
    const card = (): string => {
      const last = lastRunOf(h.jobs[0], h.runner.state().live, new Date(T0))
      return `${last?.words} · ${last?.earlier?.lead}${last?.earlier?.words}`
    }
    expect(card()).toBe(
      'working · earlier run today 10:00 · done — 1 session it started is still open'
    )
    h.flags.startedOpen = 0
    h.runner.onStatus('tab-2', 'working', 'waiting')
    await flush()
    expect(h.runner.state().live.map((l) => l.tabId)).toEqual(['tab-1'])
    expect(card()).toBe(
      'done — closed itself · earlier run today 10:00 · done — 1 session it started is still open'
    )

    await h.fireTimers(T0 + 3 * MIN)
    expect(h.closeForGood.mock.calls.map(([tab]) => tab)).toEqual(['tab-2', 'tab-1'])
    expect(h.jobs[0].history.map((l) => [l.state, l.sessionId])).toEqual([
      ['finished', 'sess-2'],
      ['finished', 'sess-1']
    ])
    expect(h.runner.state().live).toEqual([])
  })

  describe('with "Close it" on, a new turn that begins and ends while Koloft still looks at the folder after the turn before', () => {
    async function runWithSlowLooksAtItsFolder(): Promise<{
      h: Harness
      looks: { slow: boolean }
      turnEnds: () => Promise<void>
      everyLookIsOver: () => Promise<void>
      card: () => string | undefined
    }> {
      const looks = { slow: true }
      const underWay: (() => void)[] = []
      const h: Harness = makeHarness([makeJob({ autoClose: true })], {
        whatIsLeft: async () => {
          const asItWasWhenTheLookBegan = h.flags.left
          if (looks.slow) await new Promise<void>((over) => underWay.push(over))
          return asItWasWhenTheLookBegan
        }
      })
      await h.runner.runNow('j1')
      h.runner.onBound('tab-1', 'sess-1')
      return {
        h,
        looks,
        turnEnds: async () => {
          h.runner.onStatus('tab-1', 'working', 'waiting')
          await flush()
        },
        everyLookIsOver: async () => {
          expect(underWay).not.toEqual([])
          looks.slow = false
          for (const over of underWay.splice(0)) {
            over()
            await flush()
          }
        },
        card: () => lastRunOf(h.jobs[0], h.runner.state().live, new Date(T0))?.words
      }
    }

    it('leaves the run open while the session it started is, and the run closes once that session is closed', async () => {
      const { h, turnEnds, everyLookIsOver, card } = await runWithSlowLooksAtItsFolder()
      h.flags.startedOpen = 1
      await turnEnds()
      h.runner.onStatus('tab-1', 'waiting', 'working')
      await turnEnds()
      await everyLookIsOver()
      await h.fireTimers(T0 + 1 * MIN)

      expect(card()).toBe('done — 1 session it started is still open')
      expect(h.closeForGood).not.toHaveBeenCalled()

      h.flags.startedOpen = 0
      await h.fireTimers(T0 + 2 * MIN)
      expect(h.closeForGood).toHaveBeenCalledTimes(1)
    })

    it('leaves the run open when that turn started a session, though the one it had started before was closed', async () => {
      const { h, looks, turnEnds, everyLookIsOver, card } = await runWithSlowLooksAtItsFolder()
      looks.slow = false
      h.flags.startedOpen = 1
      await turnEnds()
      looks.slow = true
      h.flags.startedOpen = 0
      await h.fireTimers(T0 + 1 * MIN)

      h.runner.onStatus('tab-1', 'waiting', 'working')
      h.flags.startedOpen = 1
      await turnEnds()
      await everyLookIsOver()
      await h.fireTimers(T0 + 2 * MIN)

      expect(card()).toBe('done — 1 session it started is still open')
      expect(h.closeForGood).not.toHaveBeenCalled()
    })

    it('leaves the run open when that turn left work not committed', async () => {
      const { h, turnEnds, everyLookIsOver, card } = await runWithSlowLooksAtItsFolder()
      await turnEnds()
      h.runner.onStatus('tab-1', 'waiting', 'working')
      h.flags.left = ['Changes not committed:\n?? report.md']
      await turnEnds()
      await everyLookIsOver()
      await h.fireTimers(T0 + 1 * MIN)

      expect(card()).toBe('done — waiting for you')
      expect(h.runner.whyNotClosed('tab-1')).toBe('Changes not committed')
      expect(h.closeForGood).not.toHaveBeenCalled()
    })
  })

  it('with "Close it" on, a finished run whose background holds only work that waits stays open, says once what it waits on, lets the next run start, and closes for good once that work is gone', async () => {
    const h = makeHarness([makeJob({ autoClose: true })])
    h.flags.busy = true
    h.flags.parked = ['monitor · tail -f bot.log']
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    await h.fireTimers(T0 + 1 * MIN)

    expect(h.closeForGood).not.toHaveBeenCalled()
    expect(lastRunOf(h.jobs[0], h.runner.state().live, new Date(T0))?.words).toBe(
      'done — still waiting on monitor · tail -f bot.log'
    )
    expect(h.notify.mock.calls).toEqual([
      ['Nightly report', 'Finished, but not closed — still waiting on monitor · tail -f bot.log']
    ])
    expect(await h.runner.runNow('j1')).toEqual({ ok: true })
    h.runner.onBound('tab-2', 'sess-2')

    h.flags.parked = ['monitor · tail -f bot.log', 'server · npm run dev']
    await h.fireTimers(T0 + 2 * MIN)
    expect(h.runner.state().live.find((l) => l.tabId === 'tab-1')).toMatchObject({
      closing: 'after-parked-work',
      waitsOn: 'monitor · tail -f bot.log and 1 more'
    })
    expect(h.notify).toHaveBeenCalledTimes(1)

    h.flags.parked = []
    h.flags.busy = false
    await h.fireTimers(T0 + 3 * MIN)
    expect(h.closeForGood.mock.calls.map(([tab]) => tab)).toEqual(['tab-1'])
    expect(h.jobs[0].history[0]).toMatchObject({ state: 'finished', sessionId: 'sess-1' })
  })

  it(`with "Close it" on, once ${RUNS_LEFT_WAITING_AT_MOST} runs of a job are left waiting on work they left, every later tick is skipped and told to the owner, each time; one of them ending lets the next run start again`, async () => {
    const h = makeHarness([makeJob({ autoClose: true })])
    h.flags.parked = ['monitor · tail -f bot.log']
    for (let i = 1; i <= RUNS_LEFT_WAITING_AT_MOST; i++) {
      expect(await h.runner.runNow('j1')).toEqual({ ok: true })
      h.runner.onBound(`tab-${i}`, `sess-${i}`)
      h.runner.onStatus(`tab-${i}`, 'working', 'waiting')
      await flush()
    }
    h.notify.mockClear()

    expect(await h.runner.runNow('j1')).toEqual({ ok: false, reason: 'skipped' })
    expect(await h.runner.runNow('j1')).toEqual({ ok: false, reason: 'skipped' })
    const skipped = `Skipped — ${RUNS_LEFT_WAITING_AT_MOST} runs are still waiting on work they left`
    expect(h.notify.mock.calls).toEqual([
      ['Nightly report', skipped],
      ['Nightly report', skipped]
    ])
    expect(histText(h.jobs[0].history[0])).toBe(
      `Skipped 2 times — ${RUNS_LEFT_WAITING_AT_MOST} runs are still waiting on work they left`
    )

    h.runner.onPtyExit('tab-1')
    expect(await h.runner.runNow('j1')).toEqual({ ok: true })
  })

  it(`a "Close it" job that runs every hour counts each hour it was due in one History line while ${RUNS_LEFT_WAITING_AT_MOST} runs are left waiting on work they left, and tells the owner once`, async () => {
    const h = makeHarness([makeJob({ ...HOURLY, timesCheckedUntil: T0, autoClose: true })])
    h.runner.start()
    await leaveRunsWaiting(h)

    await h.tick(at(11, 0, 20))
    await h.tick(at(12, 0, 20))
    await h.tick(at(13, 0, 20))
    expect(h.jobs[0].history).toEqual([
      {
        dueAt: at(11, 0),
        state: 'skipped',
        count: 3,
        until: at(13, 0),
        runsStillWaiting: RUNS_LEFT_WAITING_AT_MOST
      }
    ])
    expect(h.toasts).toEqual([`⏰ Nightly report skipped: ${RUNS_STILL_WAIT}`])
    expect(h.notify.mock.calls).toEqual([['Nightly report', `Skipped — ${RUNS_STILL_WAIT}`]])
  })

  it.each([
    {
      kind: 'an after-each-run job',
      job: { schedule: { kind: 'after', n: 60, unit: 'minutes' }, waitFrom: T0 },
      anHourLater: { count: 3, until: at(11, 1) }
    },
    {
      kind: 'an hourly job',
      job: { ...HOURLY, timesCheckedUntil: T0 },
      anHourLater: { count: 4, until: at(12, 0) }
    }
  ] satisfies { kind: string; job: Partial<CronJob>; anHourLater: Partial<HistoryLine> }[])(
    `"Run now" on $kind with "Close it" on, while ${RUNS_LEFT_WAITING_AT_MOST} runs are left waiting on work they left, counts on the one line of its skips and is told each time; the line is marked manual only until the job is also skipped by itself, which is not told again`,
    async ({ job, anHourLater }) => {
      const h = makeHarness([makeJob({ ...job, autoClose: true })])
      const line = {
        dueAt: at(10, 10),
        state: 'skipped',
        runsStillWaiting: RUNS_LEFT_WAITING_AT_MOST
      }
      h.runner.start()
      await leaveRunsWaiting(h)

      h.setClock(at(10, 10))
      expect(await h.runner.runNow('j1')).toEqual({ ok: false, reason: 'skipped' })
      expect(h.jobs[0].history).toEqual([{ ...line, count: 1, manual: true }])
      await h.tick(at(11, 0, 20))
      expect(h.jobs[0].history).toEqual([{ ...line, count: 2, until: expect.any(Number) }])
      expect(h.notify).toHaveBeenCalledTimes(1)

      h.setClock(at(11, 1))
      expect(await h.runner.runNow('j1')).toEqual({ ok: false, reason: 'skipped' })
      await h.tick(at(12, 0, 20))
      expect(h.jobs[0].history).toEqual([{ ...line, ...anHourLater }])
      expect(h.toasts).toEqual(Array(2).fill(`⏰ Nightly report skipped: ${RUNS_STILL_WAIT}`))
      expect(h.notify.mock.calls).toEqual(
        Array(2).fill(['Nightly report', `Skipped — ${RUNS_STILL_WAIT}`])
      )
    }
  )

  it('with "Close it" on, a finished run that left work waiting and a session it started still open names the open session first, as the one the owner may have to close', async () => {
    const h = makeHarness([makeJob({ autoClose: true })])
    h.flags.parked = ['monitor · tail -f bot.log']
    h.flags.startedOpen = 1
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()

    expect(h.notify.mock.calls).toEqual([
      ['Nightly report', 'Finished, but not closed — 1 session it started is still open']
    ])
    h.flags.startedOpen = 0
    await h.fireTimers(T0 + 1 * MIN)
    expect(lastRunOf(h.jobs[0], h.runner.state().live, new Date(T0))?.words).toBe(
      'done — still waiting on monitor · tail -f bot.log'
    )
    expect(h.notify).toHaveBeenCalledTimes(1)
  })

  it('a run still working stays the last run when a later tick was skipped, missed or could not start, as those ticks never ran', () => {
    const working: LiveRun = {
      jobId: 'j1',
      tabId: 'tab-1',
      state: 'running',
      startedAt: at(9, 0),
      dueAt: at(9, 0)
    }
    for (const state of ['skipped', 'missed', 'failed'] as const) {
      const job = makeJob({
        schedule: { kind: 'every', n: 1, unit: 'hours' },
        history: [
          { dueAt: at(10, 0), state },
          { dueAt: at(8, 0), state: 'finished' }
        ]
      })
      const last = lastRunOf(job, [working], new Date(at(10, 5)))
      expect([last?.lead, last?.words, last?.earlier]).toEqual([
        'last run today 09:00 · ',
        'working',
        null
      ])
    }
  })

  it('the run that started last is the last run, though an earlier run that closed after it started has its line below a later skipped tick', () => {
    const job = makeJob({
      schedule: { kind: 'every', n: 1, unit: 'hours' },
      history: [
        { dueAt: at(11, 0), state: 'skipped' },
        { dueAt: at(9, 0), until: at(10, 30), state: 'closed' }
      ]
    })
    const working: LiveRun = {
      jobId: 'j1',
      tabId: 'tab-2',
      state: 'running',
      startedAt: at(10, 0),
      dueAt: at(10, 0)
    }
    const last = lastRunOf(job, [working], new Date(at(11, 5)))
    expect([last?.lead, last?.words, last?.earlier]).toEqual([
      'last run today 10:00 · ',
      'working',
      null
    ])
  })

  it('a run that ended after a later run started is not the last run, so an open run that started between them stays an earlier run', () => {
    const job = makeJob({
      autoClose: true,
      history: [
        { dueAt: at(10, 0), until: at(10, 5), state: 'finished' },
        { dueAt: at(9, 0), until: at(10, 30), state: 'closed' }
      ]
    })
    const heldBySessionsItStarted: LiveRun = {
      jobId: 'j1',
      tabId: 'tab-2',
      state: 'done',
      startedAt: at(9, 30),
      dueAt: at(9, 30),
      letTheNextRunGo: true,
      closing: 'after-sessions-it-started',
      sessionsItStartedOpen: 1
    }
    const last = lastRunOf(job, [heldBySessionsItStarted], new Date(at(11, 0)))
    expect([last?.lead, last?.words, last?.earlier?.lead]).toEqual([
      'last run today 10:05 · ',
      'done — closed itself',
      'earlier run today 09:30 · '
    ])
  })

  it('the last-run line counts the earlier runs still held open by sessions they started once there are two or more, and names the newest of them', async () => {
    const h = makeHarness([makeJob({ autoClose: true })])
    h.flags.startedOpen = 1
    for (const n of [1, 2]) {
      h.setClock(T0 + n * MIN)
      await h.runner.runNow('j1')
      h.runner.onBound(`tab-${n}`, `sess-${n}`)
      h.runner.onStatus(`tab-${n}`, 'working', 'waiting')
      await flush()
    }
    h.setClock(T0 + 3 * MIN)
    await h.runner.runNow('j1')
    h.runner.onBound('tab-3', 'sess-3')

    const last = lastRunOf(h.jobs[0], h.runner.state().live, new Date(T0))
    expect([last?.words, last?.earlier?.lead, last?.earlier?.words]).toEqual([
      'working',
      '2 earlier runs still open, newest today 10:02 · ',
      'done — 1 session it started is still open'
    ])
  })

  it('with "Close it" on, a finished run held by work it would lose or by its own background work still holds the next run, whether or not sessions it started are open too', async () => {
    const h = makeHarness([makeJob({ autoClose: true })])
    h.flags.left = ['Changes not committed:\n?? report.md']
    h.flags.startedOpen = 1
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    expect(await h.runner.runNow('j1')).toEqual({ ok: false, reason: 'skipped' })

    h.flags.left = []
    h.flags.busy = true
    await h.fireTimers(T0 + 1 * MIN)
    expect(await h.runner.runNow('j1')).toEqual({ ok: false, reason: 'skipped' })

    h.flags.busy = false
    await h.fireTimers(T0 + 2 * MIN)
    expect(await h.runner.runNow('j1')).toEqual({ ok: true })
    expect(h.closeForGood).not.toHaveBeenCalled()
  })

  it('with "Close it" on, a run kept open that starts a new turn drops its note and its pending check', async () => {
    const h = makeHarness([makeJob({ autoClose: true })])
    h.flags.left = ['Changes not committed:\n?? report.md']
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    h.runner.onStatus('tab-1', 'waiting', 'working')
    h.flags.left = []
    await h.fireTimers(T0 + 5 * MIN)

    expect(h.runner.state().live[0].state).toBe('running')
    expect(h.runner.state().live[0].kept).toBeUndefined()
    expect(h.closeForGood).not.toHaveBeenCalled()
  })

  it('with "Close it" on, whyNotClosed says what holds a finished run open once Koloft finds it cannot close, stays undefined while it is still running, checking, or finishing background work, and clears again on a new turn', async () => {
    const h = makeHarness([makeJob({ autoClose: true })])
    h.flags.busy = true
    await h.runner.runNow('j1')
    expect(h.runner.holdsOpenRunThatClosesItself('tab-1')).toBe(false)
    expect(h.runner.whyNotClosed('tab-1')).toBeUndefined()

    h.runner.onBound('tab-1', 'sess-1')
    expect(h.runner.holdsOpenRunThatClosesItself('tab-1')).toBe(true)
    expect(h.runner.whyNotClosed('tab-1')).toBeUndefined()

    h.runner.onStatus('tab-1', 'working', 'waiting')
    expect(h.runner.whyNotClosed('tab-1')).toBeUndefined()
    await flush()
    expect(h.runner.holdsOpenRunThatClosesItself('tab-1')).toBe(true)
    expect(h.runner.whyNotClosed('tab-1')).toBeUndefined()

    h.flags.busy = false
    h.flags.left = [
      'Changes not committed:\n?? report.md',
      'Commits on no other branch and no remote branch:\nabc1234 draft'
    ]
    await h.fireTimers(T0 + 1 * MIN)
    expect(h.runner.holdsOpenRunThatClosesItself('tab-1')).toBe(true)
    expect(h.runner.whyNotClosed('tab-1')).toBe(
      'Changes not committed; Commits on no other branch and no remote branch'
    )

    h.flags.busy = true
    await h.fireTimers(T0 + 2 * MIN)
    expect(h.runner.whyNotClosed('tab-1')).toBeUndefined()
    h.flags.busy = false

    h.runner.onStatus('tab-1', 'waiting', 'working')
    expect(h.runner.whyNotClosed('tab-1')).toBeUndefined()

    h.flags.left = []
    h.flags.startedOpen = 2
    h.runner.onStatus('tab-1', 'working', 'waiting')
    expect(h.runner.whyNotClosed('tab-1')).toBeUndefined()
    await flush()
    expect(h.runner.holdsOpenRunThatClosesItself('tab-1')).toBe(true)
    expect(h.runner.whyNotClosed('tab-1')).toBe('2 sessions it started are still open')

    h.runner.onStatus('tab-1', 'waiting', 'working')
    h.flags.startedOpen = 0
    h.runner.onStatus('tab-1', 'working', 'waiting')
    expect(h.runner.whyNotClosed('tab-1')).toBeUndefined()
    await flush()
    expect(h.closeForGood).toHaveBeenCalledTimes(1)
  })

  it('with "Close it" on, whyNotClosed names parked work and drops once autoClose is switched off', async () => {
    const h = makeHarness([makeJob({ autoClose: true })])
    h.flags.parked = ['server · npm run dev']
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    expect(h.runner.whyNotClosed('tab-1')).toBe('still waiting on server · npm run dev')

    delete h.jobs[0].autoClose
    expect(h.runner.holdsOpenRunThatClosesItself('tab-1')).toBe(false)
    expect(h.runner.whyNotClosed('tab-1')).toBeUndefined()
  })

  it('with "Close it" on, a run kept open that runs another turn and stops with the same reason does not toast or notify again, and only notifies again when the reason changes', async () => {
    const h = makeHarness([makeJob({ autoClose: true })])
    h.flags.left = ['Changes not committed:\n?? report.md']
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.toasts.filter((t) => t.includes('not closed'))).toHaveLength(1)

    h.runner.onStatus('tab-1', 'waiting', 'working')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    expect(h.runner.whyNotClosed('tab-1')).toBe('Changes not committed')
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.toasts.filter((t) => t.includes('not closed'))).toHaveLength(1)

    h.flags.left = ['Commits on no other branch and no remote branch:\nabc1234 draft']
    h.runner.onStatus('tab-1', 'waiting', 'working')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    expect(h.notify.mock.calls).toEqual([
      ['Nightly report', 'Finished, but not closed — Changes not committed'],
      [
        'Nightly report',
        'Finished, but not closed — Commits on no other branch and no remote branch'
      ]
    ])
  })

  it('with "Close it" on, whyNotClosed stays undefined while the end-of-run check failed and waits to retry', async () => {
    let fails = true
    const h = makeHarness([makeJob({ autoClose: true })], {
      whatIsLeft: async () => {
        if (fails) throw new Error('index.lock exists')
        return ['Commits on no other branch and no remote branch:\nabc1234 draft']
      }
    })
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    expect(h.runner.whyNotClosed('tab-1')).toBeUndefined()

    fails = false
    await h.fireTimers(T0 + 1 * MIN)
    expect(h.runner.whyNotClosed('tab-1')).toBe('Commits on no other branch and no remote branch')
  })

  it('with "Close it" on, a run waiting for permission stays open', async () => {
    const h = makeHarness([makeJob({ autoClose: true })])
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'approval')
    expect(h.killTab).not.toHaveBeenCalled()
    expect(h.runner.state().live[0].state).toBe('running')
  })

  it('ignores events for a tab it does not own', async () => {
    const h = await started()
    const before = h.states.length
    h.runner.onBound('other', 's')
    h.runner.onStatus('other', 'working', 'waiting')
    h.runner.onPtyExit('other')
    expect(h.states).toHaveLength(before)
    expect(h.jobs[0].history).toEqual([])
  })
})

describe('CronRunner — BB-N02: the runner never writes into a session', () => {
  it('has no write path; with the run left open when done, kills only the run that never started, and says so once', async () => {
    const h = makeHarness([makeJob()], { bindDeadlineMs: 5 * SEC })
    expect(Object.keys(h.deps).filter((k) => /write/i.test(k))).toEqual([])

    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 's1')
    h.runner.onStatus('tab-1', 'idle', 'working')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    h.runner.onPtyExit('tab-1')

    h.setClock(T0 + 1 * MIN)
    await h.runner.runNow('j1')
    h.runner.onBound('tab-2', 's2')
    h.runner.onStatus('tab-2', 'working', 'approval')
    h.runner.onPtyExit('tab-2')

    h.setClock(T0 + 2 * MIN)
    await h.runner.runNow('j1')
    await h.fireTimers(T0 + 2 * MIN + 5 * SEC)

    expect(h.killTab.mock.calls).toEqual([['tab-3']])
    expect(h.killedTabs).toEqual(['tab-3'])
    expect(h.notify).not.toHaveBeenCalled()
    expect(h.jobs[0].history[0]).toMatchObject({
      state: 'failed',
      note: 'Claude did not start within 5 seconds'
    })
    expect(h.toasts.at(-1)).toBe(
      '⏰ Nightly report could not start: Claude did not start within 5 seconds'
    )
    expect(h.runner.state().live).toEqual([])
  })

  // CC§9
  it.each<{ shows: string; screen: string[]; what: string }>([
    {
      shows: 'a trust question',
      screen: [
        '────────────────────────────────────────',
        ' Accessing workspace:',
        '',
        ' /ws/a',
        '',
        ' Quick safety check: Is this a project you created or one you trust?',
        '',
        ' ❯ 1. Yes, I trust this folder',
        '   2. No, exit',
        '',
        ' Enter to confirm · Esc to cancel'
      ],
      what: 'Claude did not start within 5 seconds; its screen said “Quick safety check: Is this a project you created or one you trust?”'
    },
    {
      shows: 'a sign-in menu',
      screen: [
        'koloft: → work · 5h 20%',
        '│ Select login method:                   │',
        '│ ❯ 1. Claude account with subscription  │',
        '│   2. Anthropic Console account         │',
        '│   3. I cannot sign in                  │'
      ],
      what: 'Claude did not start within 5 seconds; its screen said “Select login method:”'
    },
    {
      shows: 'a prompt that opens like a key hint',
      screen: ["Enter passphrase for key '/home/me/.ssh/id_ed25519':"],
      what: "Claude did not start within 5 seconds; its screen said “Enter passphrase for key '/home/me/.ssh/id_ed25519':”"
    },
    {
      shows: 'an error below an older heading',
      screen: [
        'Accessing workspace:',
        ' /ws/a',
        'API Error: Connection refused',
        'Retrying in 5 s'
      ],
      what: 'Claude did not start within 5 seconds; its screen said “API Error: Connection refused”'
    },
    {
      shows: 'something that is no question',
      screen: ['Fetching settings', '⠋ Connecting…', '', '? for shortcuts'],
      what: 'Claude did not start within 5 seconds; its screen said “Connecting…”'
    },
    {
      shows: 'only the line Koloft prints about the account',
      screen: ['koloft: probe failed, round-robin → work', ''],
      what: 'Claude did not start within 5 seconds and said nothing'
    }
  ])(
    'a run whose screen shows $shows at the start deadline says so in its row and toast, and only the row names the untrusted folder',
    async ({ screen, what }) => {
      const h = makeHarness([makeJob()], { bindDeadlineMs: 5 * SEC, trusted: () => false })
      h.flags.screen = screen
      await h.runner.runNow('j1')
      await h.fireTimers(T0 + 5 * SEC)

      expect(h.jobs[0].history[0]).toMatchObject({
        state: 'failed',
        note: `${what} — Koloft cannot see that Claude trusts this folder; start one session here first`
      })
      expect(h.toasts.at(-1)).toBe(`⏰ Nightly report could not start: ${what}`)
      expect(h.notify).not.toHaveBeenCalled()
    }
  )

  it('a run that starts while Koloft reads its screen at the start deadline is not stopped', async () => {
    let screenIsRead!: (screen: string[]) => void
    const h = makeHarness([makeJob()], {
      bindDeadlineMs: 5 * SEC,
      screenSinceItsLaunch: () => new Promise((r) => (screenIsRead = r))
    })
    await h.runner.runNow('j1')
    await h.fireTimers(T0 + 5 * SEC)
    h.runner.onBound('tab-1', 'sess-1')
    screenIsRead(['Connecting…'])
    await flush()

    expect(h.killTab).not.toHaveBeenCalled()
    expect(h.runner.state().live).toMatchObject([{ tabId: 'tab-1', state: 'running' }])
    expect(h.jobs[0].history).toEqual([])
  })
})

describe('CronRunner — a Codex job', () => {
  // CODEX§14
  it("launches on Codex with the permission it saved, checks Codex's own trust, and names Codex when it does not start", async () => {
    const trusted = vi.fn(() => false)
    const noUsableAccount = vi.fn(() => null)
    const h = makeHarness([makeJob({ backend: 'codex', permission: 'acceptEdits' })], {
      bindDeadlineMs: 5 * SEC,
      trusted,
      noUsableAccount
    })
    await h.runner.runNow('j1')
    expect(h.launches[0]).toMatchObject({ backend: 'codex', permission: 'acceptEdits' })
    expect(noUsableAccount).toHaveBeenCalledWith('codex')
    await h.fireTimers(T0 + 5 * SEC)
    expect(trusted).toHaveBeenCalledWith('/ws/a', 'codex')
    expect(h.jobs[0].history[0]).toMatchObject({
      state: 'failed',
      note: 'Codex did not start within 5 seconds — Koloft cannot see that Codex trusts this folder; start one session here first'
    })
  })

  it('keeps the Codex choice through a save, and refuses an agent not on the list with the no-longer-supported note instead of saving it as Claude', () => {
    const h = makeHarness([])
    const input = {
      workspacePath: '/ws/a',
      name: 'Nightly',
      task: 'report',
      schedule: { kind: 'daily', at: '10:00' },
      permission: 'same',
      enabled: true
    } as const
    const codex = h.runner.save({ ...input, backend: 'codex' })
    expect(codex.ok && codex.job.backend).toBe('codex')
    const odd = h.runner.save({ ...input, backend: 'gemini' as never })
    expect(odd).toEqual({ ok: false, errors: [AGENT_NO_LONGER_SUPPORTED_NOTE] })
  })
})

describe('CronRunner — quitting', () => {
  it('ends every open run, notes whether it was mid-turn, empties the live list, and lets the pty exits fall silent', async () => {
    const h = makeHarness([makeJob()])
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 's1')

    h.runner.quitSweep()
    expect(h.jobs[0].history).toEqual([
      {
        dueAt: T0,
        state: 'ended',
        worktree: 'nightly-report-260902-1000',
        manual: true,
        sessionId: 's1',
        liveState: 'running'
      }
    ])
    expect(h.runner.state().live).toEqual([])

    h.runner.onPtyExit('tab-1')
    expect(h.jobs[0].history).toHaveLength(1)
  })

  it('ends a run whose process Koloft stops while it quits, instead of reading it as closed by you', async () => {
    const h = makeHarness([makeJob()])
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 's1')
    h.flags.quitting = true
    h.runner.onPtyExit('tab-1')
    h.runner.quitSweep()
    expect(h.jobs[0].history).toEqual([
      expect.objectContaining({ state: 'ended', sessionId: 's1', liveState: 'running' })
    ])
  })

  it('disarms the deadline of a run it just ended, so shutdown kills no tab and writes no second line', async () => {
    const h = makeHarness([makeJob()], { bindDeadlineMs: 5 * SEC })
    await h.runner.runNow('j1')
    h.runner.quitSweep()
    await h.fireTimers(T0 + 1 * MIN)
    expect(h.killTab).not.toHaveBeenCalled()
    expect(h.jobs[0].history).toHaveLength(1)
    expect(h.jobs[0].history[0].state).toBe('ended')
  })

  async function relaunchedAfterQuittingOnARun(
    job: CronJob,
    { turnOverBeforeQuit = false } = {}
  ): Promise<ReturnType<typeof makeHarness>> {
    const before = makeHarness([job])
    before.flags.left = ['Changes not committed']
    await before.runner.runNow('j1')
    before.runner.onBound('tab-1', 's1')
    if (turnOverBeforeQuit) before.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    before.runner.quitSweep()
    const onDisk = JSON.parse(JSON.stringify({ version: 1, jobs: before.jobs }))
    return makeHarness(sanitizeCron(onDisk, ['/ws/a']).jobs)
  }

  it('counts a run it ended as open while the relaunch reopens its tab, takes it back the moment its tab is reopened, and closing it writes one closed line', async () => {
    const h = await relaunchedAfterQuittingOnARun(makeJob())
    h.runner.expectReopened(['s1', 's-not-a-run'])
    h.setClock(T0 + 1 * MIN)
    expect(await h.runner.runNow('j1')).toEqual({ ok: false, reason: 'skipped' })
    expect(h.launch).not.toHaveBeenCalled()

    h.runner.reopenedIn('s-not-a-run', 'tab-other')
    expect(h.runner.state().live).toEqual([])

    h.setClock(T0 + 2 * MIN)
    h.runner.reopenedIn('s1', 'tab-back')
    expect(h.runner.state().live).toEqual([
      {
        jobId: 'j1',
        tabId: 'tab-back',
        state: 'running',
        startedAt: T0 + 2 * MIN,
        dueAt: T0,
        worktree: 'nightly-report-260902-1000',
        manual: true,
        sessionId: 's1'
      }
    ])
    expect(h.jobs[0].history).toEqual([
      { dueAt: T0 + 1 * MIN, state: 'skipped', count: 1, manual: true }
    ])

    h.setClock(T0 + 3 * MIN)
    expect(await h.runner.runNow('j1')).toEqual({ ok: false, reason: 'skipped' })
    expect(h.launch).not.toHaveBeenCalled()

    h.runner.onPtyExit('tab-back')
    expect(h.jobs[0].history[0]).toEqual({
      dueAt: T0,
      state: 'closed',
      worktree: 'nightly-report-260902-1000',
      manual: true,
      sessionId: 's1'
    })
  })

  it('with "Close it" on, a run the relaunch took back in the middle of its work is told once to carry on, no status change closes it before the telling is over, and once it is over with nothing at work it closes at the next check', async () => {
    const h = await relaunchedAfterQuittingOnARun(makeJob({ autoClose: true }))
    let tellingOver: (told: CarryOn) => void = () => {}
    h.tellToCarryOn.mockImplementation(() => new Promise<CarryOn>((done) => (tellingOver = done)))
    h.runner.expectReopened(['s1'])
    h.runner.reopenedIn('s1', 'tab-back')
    h.runner.onBound('tab-back', 's1')
    h.runner.onStatus('tab-back', undefined, 'waiting')
    h.runner.onStatus('tab-back', 'waiting', 'working')
    h.runner.onStatus('tab-back', 'working', 'waiting')
    await h.fireTimers(T0 + 1 * MIN)
    expect(h.closeForGood).not.toHaveBeenCalled()
    expect(h.tellToCarryOn.mock.calls).toEqual([['tab-back']])

    tellingOver('told')
    await flush()
    expect(h.closeForGood).not.toHaveBeenCalled()
    await h.fireTimers(T0 + 2 * MIN)
    expect(h.closeForGood).toHaveBeenCalledTimes(1)
  })

  it('with "Close it" on, a run the relaunch took back in the middle of its work stays open while it still works after the telling, whether or not the word reached it, and closes at a later check once it is idle', async () => {
    for (const telling of [
      async (): Promise<CarryOn> => 'told',
      async (): Promise<CarryOn> => 'undelivered',
      async (): Promise<CarryOn> => Promise.reject(new Error('gone'))
    ]) {
      const h = await relaunchedAfterQuittingOnARun(makeJob({ autoClose: true }))
      h.tellToCarryOn.mockImplementation(telling)
      h.flags.busy = true
      h.runner.expectReopened(['s1'])
      h.runner.reopenedIn('s1', 'tab-back')
      await flush()
      await h.fireTimers(T0 + 1 * MIN)
      expect(h.closeForGood).not.toHaveBeenCalled()

      h.flags.busy = false
      await h.fireTimers(T0 + 2 * MIN)
      expect(h.closeForGood).toHaveBeenCalledTimes(1)
    }
  })

  it('with "Close it" on, a run whose carry-on turn is under way when the telling ends reads working, and closes once that turn ends', async () => {
    const h = await relaunchedAfterQuittingOnARun(makeJob({ autoClose: true }))
    h.flags.turnUnderWay = true
    h.runner.expectReopened(['s1'])
    h.runner.reopenedIn('s1', 'tab-back')
    await flush()
    expect(h.runner.state().live[0].state).toBe('running')

    h.runner.onStatus('tab-back', 'working', 'waiting')
    await flush()
    expect(h.closeForGood).toHaveBeenCalledTimes(1)
  })

  it('with "Close it" on, a run the word to carry on could not reach is handled as finished, even while its status still reads working from before the restart', async () => {
    const h = await relaunchedAfterQuittingOnARun(makeJob({ autoClose: true }))
    h.tellToCarryOn.mockImplementation(async (): Promise<CarryOn> => 'undelivered')
    h.flags.turnUnderWay = true
    h.runner.expectReopened(['s1'])
    h.runner.reopenedIn('s1', 'tab-back')
    await flush()
    await h.fireTimers(T0 + 1 * MIN)
    expect(h.closeForGood).toHaveBeenCalledTimes(1)
  })

  it('with "Close it" on, a run whose agent lived through the restart is left to end its turn on its own, and a first "waiting" with no turn before it is no end', async () => {
    const h = await relaunchedAfterQuittingOnARun(makeJob({ autoClose: true }))
    h.tellToCarryOn.mockImplementation(async (): Promise<CarryOn> => 'outlived')
    h.runner.expectReopened(['s1'])
    h.runner.reopenedIn('s1', 'tab-back')
    h.runner.onStatus('tab-back', undefined, 'waiting')
    await flush()
    await h.fireTimers(T0 + 1 * MIN)
    expect(h.runner.state().live[0].state).toBe('running')
    expect(h.closeForGood).not.toHaveBeenCalled()

    h.runner.onStatus('tab-back', 'working', 'waiting')
    await flush()
    expect(h.closeForGood).toHaveBeenCalledTimes(1)
  })

  it.each<{ seen: string; told: CarryOn; itsTurnIsSeenToEnd: boolean }>([
    { seen: 'known the moment it is back', told: 'ran-on', itsTurnIsSeenToEnd: false },
    {
      seen: 'seen while Koloft still decides',
      told: 'outlived',
      itsTurnIsSeenToEnd: true
    }
  ])(
    'with "Close it" on, a run whose session ran on while Koloft was gone and whose turn ended meanwhile, $seen, is done and closes at the next check, and with another turn under way goes on until that one ends',
    async ({ told, itsTurnIsSeenToEnd }) => {
      const reopened = async (
        turnUnderWay: boolean
      ): Promise<Awaited<ReturnType<typeof relaunchedAfterQuittingOnARun>>> => {
        const h = await relaunchedAfterQuittingOnARun(makeJob({ autoClose: true }))
        h.tellToCarryOn.mockImplementation(async () => told)
        h.flags.turnUnderWay = turnUnderWay
        h.runner.expectReopened(['s1'])
        h.runner.reopenedIn('s1', 'tab-back')
        if (itsTurnIsSeenToEnd) h.runner.onStatus('tab-back', 'working', 'waiting')
        if (itsTurnIsSeenToEnd && turnUnderWay) h.runner.onStatus('tab-back', 'waiting', 'working')
        await flush()
        return h
      }
      const ended = await reopened(false)
      expect(ended.runner.state().live[0].state).toBe('done')
      expect(ended.closeForGood).not.toHaveBeenCalled()
      await ended.fireTimers(T0 + 1 * MIN)
      expect(ended.closeForGood).toHaveBeenCalledTimes(1)

      const stillWorking = await reopened(true)
      await stillWorking.fireTimers(T0 + 1 * MIN)
      expect(stillWorking.runner.state().live[0].state).toBe('running')
      expect(stillWorking.closeForGood).not.toHaveBeenCalled()
      stillWorking.runner.onStatus('tab-back', 'working', 'waiting')
      await flush()
      expect(stillWorking.closeForGood).toHaveBeenCalledTimes(1)
    }
  )

  it('has each open run on disk, at work or done, as a quit would leave it, so the next Koloft takes it back after a crash too, while History here has no line of it yet', async () => {
    const h = makeHarness([makeJob()])
    const onDisk = (): CronJob[] => structuredClone(h.save.mock.lastCall![0])
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 's1')
    await flush()
    expect(onDisk()[0].history).toMatchObject([{ sessionId: 's1', liveState: 'running' }])

    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    const leftByACrash = onDisk()
    expect(leftByACrash[0].history).toMatchObject([{ sessionId: 's1', liveState: 'done' }])
    expect(h.runner.state().jobs[0].history).toEqual([])

    h.runner.quitSweep()
    expect(leftByACrash).toEqual(onDisk())
  })

  it('a run that had finished and sat asking what comes next when Koloft quit, its agent running on, still reads "Done — went to sleep" once it sleeps after the relaunch', async () => {
    const before = makeHarness([makeJob()])
    await before.runner.runNow('j1')
    before.runner.onBound('tab-1', 's1')
    before.runner.onStatus('tab-1', 'working', 'waiting')
    before.runner.onStatus('tab-1', 'waiting', 'working')
    before.runner.onStatus('tab-1', 'working', 'approval')
    before.runner.quitSweep()
    const onDisk = JSON.parse(JSON.stringify({ version: 1, jobs: before.jobs }))

    const h = makeHarness(sanitizeCron(onDisk, ['/ws/a']).jobs)
    h.tellToCarryOn.mockImplementation(async (): Promise<CarryOn> => 'outlived')
    h.flags.turnUnderWay = true
    h.runner.expectReopened(['s1'])
    h.runner.reopenedIn('s1', 'tab-back')
    await flush()
    h.runner.onPtyExit('tab-back', undefined, { exitCode: 0, asleep: true })
    expect(h.jobs[0].history.map(histText)).toEqual(['Done — went to sleep'])
  })

  // ADR-0062
  it('a run Koloft left as it started, before its session was known, goes on in the tab that ran on: its session is taken for it, no other run starts meanwhile, and with "Close it" on it closes once done', async () => {
    const before = makeHarness([makeJob({ autoClose: true })])
    await before.runner.runNow('j1')
    before.runner.quitSweep()
    const onDisk = JSON.parse(JSON.stringify({ version: 1, jobs: before.jobs }))
    const h = makeHarness(sanitizeCron(onDisk, ['/ws/a']).jobs)
    h.runner.startingTabIsBack('tab-of-the-owner')
    expect(h.runner.state().live).toEqual([])

    h.runner.startingTabIsBack('tab-1')
    expect(h.runner.state().live).toMatchObject([{ tabId: 'tab-1', state: 'launching' }])
    expect(h.jobs[0].history).toEqual([])
    expect(await h.runner.runNow('j1')).toEqual({ ok: false, reason: 'skipped' })
    expect(h.launch).not.toHaveBeenCalled()

    h.runner.onBound('tab-1', 's1')
    expect(h.runner.state().live).toMatchObject([{ sessionId: 's1', state: 'running' }])
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    expect(h.closeForGood).toHaveBeenCalledTimes(1)
  })

  it('with "Close it" on, a run Koloft left as it started, whose first turn then ends without a tool, is told so and left open, as a run started now is', async () => {
    const before = makeHarness([makeJob({ autoClose: true })])
    await before.runner.runNow('j1')
    before.runner.quitSweep()
    const onDisk = JSON.parse(JSON.stringify({ version: 1, jobs: before.jobs }))
    const h = makeHarness(sanitizeCron(onDisk, ['/ws/a']).jobs)
    h.flags.turnsEndWithTheirMoment = false
    h.runner.startingTabIsBack('tab-1')
    h.runner.onBound('tab-1', 's1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    h.turnEnded('tab-1')
    await flush()
    expect(h.tellItDidNothing.mock.calls).toEqual([['tab-1']])
    expect(h.closeForGood).not.toHaveBeenCalled()
  })

  it('never tells a run to carry on whose turn had ended before the quit', async () => {
    const finished = await relaunchedAfterQuittingOnARun(makeJob(), { turnOverBeforeQuit: true })
    finished.runner.expectReopened(['s1'])
    finished.runner.reopenedIn('s1', 'tab-back')
    finished.runner.onBound('tab-back', 's1')
    expect(finished.tellToCarryOn).not.toHaveBeenCalled()
  })

  it('takes nothing back when its session is opened again some other way than the relaunch reopening its tab', async () => {
    const h = await relaunchedAfterQuittingOnARun(makeJob())
    h.runner.reopenedIn('s1', 'tab-by-hand')
    h.runner.onBound('tab-by-hand', 's1')
    expect(h.runner.state().live).toEqual([])
    expect(h.jobs[0].history[0].state).toBe('ended')
  })

  it('stops waiting for a run the relaunch could not reopen, so the next due starts', async () => {
    const h = await relaunchedAfterQuittingOnARun(makeJob())
    h.runner.expectReopened(['s1'])
    h.runner.reopenedIn('s1', undefined)
    h.setClock(T0 + 1 * MIN)
    expect(await h.runner.runNow('j1')).toEqual({ ok: true })
  })

  it('once the reopening is over, a run it did not take back loses its mark, so no later relaunch takes it back', async () => {
    const h = await relaunchedAfterQuittingOnARun(makeJob())
    h.runner.expectReopened(['s1'])
    h.runner.reopeningOver()
    expect(h.jobs[0].history[0]).not.toHaveProperty('liveState')
    h.setClock(T0 + 1 * MIN)
    expect(await h.runner.runNow('j1')).toEqual({ ok: true })

    h.runner.expectReopened(['s1'])
    h.runner.reopenedIn('s1', 'tab-later')
    expect(h.runner.state().live.map((r) => r.tabId)).toEqual(['tab-1'])
  })

  it('a run whose tab waits for its machine as the reopening ends is still that task’s run, holding the next one, and is taken back once the tab is', async () => {
    const h = await relaunchedAfterQuittingOnARun(makeJob())
    h.runner.expectReopened(['s1'])
    h.runner.reopeningOver(new Set(['s1']))
    h.setClock(T0 + 1 * MIN)
    expect(await h.runner.runNow('j1')).toEqual({ ok: false, reason: 'skipped' })
    h.runner.reopenedIn('s1', 'tab-back')
    expect(h.runner.state().live).toMatchObject([{ tabId: 'tab-back', sessionId: 's1' }])
  })

  it('a run whose agent went on to another conversation while Koloft was closed is that task’s run under the conversation its tab holds now, also after one more relaunch', async () => {
    const h = await relaunchedAfterQuittingOnARun(makeJob())
    h.runner.expectReopened(['s1'])
    h.runner.reopenedIn('s1', 'tab-back', 's2')
    expect(h.runner.state().live).toMatchObject([{ tabId: 'tab-back', sessionId: 's2' }])
    h.runner.quitSweep()
    const onDisk = JSON.parse(JSON.stringify({ version: 1, jobs: h.jobs }))
    const next = makeHarness(sanitizeCron(onDisk, ['/ws/a']).jobs)
    next.runner.expectReopened(['s2'])
    next.runner.reopenedIn('s2', 'tab-later')
    expect(next.runner.state().live).toMatchObject([{ tabId: 'tab-later', sessionId: 's2' }])
  })

  it('with "Close it" on, a reopened run whose turn had ended closes for good at the next check once it would lose nothing', async () => {
    const h = await relaunchedAfterQuittingOnARun(makeJob({ autoClose: true }), {
      turnOverBeforeQuit: true
    })
    h.runner.expectReopened(['s1'])
    h.runner.reopenedIn('s1', 'tab-back')
    h.runner.onBound('tab-back', 's1')
    await flush()
    expect(h.closeForGood).not.toHaveBeenCalled()

    await h.fireTimers(T0 + 1 * MIN)
    expect(h.closeForGood).toHaveBeenCalledWith('tab-back', '/ws/a', 'nightly-report-260902-1000')
    expect(h.jobs[0].history[0].state).toBe('finished')
    expect(h.runner.state().live).toEqual([])
  })

  async function relaunchedAfterQuittingOnARunHeldBySessionsItStarted(
    open: number,
    { workingAgainAtQuit = false } = {}
  ): Promise<ReturnType<typeof makeHarness>> {
    const before = makeHarness([makeJob({ autoClose: true })])
    before.flags.startedOpen = open
    await before.runner.runNow('j1')
    before.runner.onBound('tab-1', 's1')
    before.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    if (workingAgainAtQuit) before.runner.onStatus('tab-1', 'waiting', 'working')
    before.runner.quitSweep()
    const onDisk = JSON.parse(JSON.stringify({ version: 1, jobs: before.jobs }))
    const h = makeHarness(sanitizeCron(onDisk, ['/ws/a']).jobs)
    h.flags.startedOpen = open
    return h
  }

  it('with "Close it" on, a run held only by sessions it started is still held after a relaunch: it does not hold the next run while its tab is reopened or after, and is not announced again', async () => {
    const h = await relaunchedAfterQuittingOnARunHeldBySessionsItStarted(1)
    h.runner.expectReopened(['s1'])
    h.setClock(T0 + 1 * MIN)
    expect(await h.runner.runNow('j1')).toEqual({ ok: true })
    h.runner.onBound('tab-1', 's2')

    h.runner.reopenedIn('s1', 'tab-back')
    await h.fireTimers(T0 + 3 * MIN)
    expect(h.notify).not.toHaveBeenCalled()
    expect(h.runner.state().live.find((l) => l.tabId === 'tab-back')).toMatchObject({
      closing: 'after-sessions-it-started',
      letTheNextRunGo: true
    })
  })

  it('with "Close it" on, a run held only by sessions it started reads how many still hold it the moment the relaunch reopens its tab, and closes at a later check once none is left', async () => {
    const h = await relaunchedAfterQuittingOnARunHeldBySessionsItStarted(2)
    h.runner.expectReopened(['s1'])
    h.runner.reopenedIn('s1', 'tab-back')
    expect(h.runner.state().live[0]).toMatchObject({
      closing: 'after-sessions-it-started',
      sessionsItStartedOpen: 2
    })

    h.flags.startedOpen = 0
    await h.fireTimers(T0 + 1 * MIN)
    expect(h.closeForGood).toHaveBeenCalledWith('tab-back', '/ws/a', 'nightly-report-260902-1000')
  })

  it('with "Close it" on, a run held by sessions it started that Koloft quit on while it worked again reads how many still hold it the moment the telling to carry on is over', async () => {
    const h = await relaunchedAfterQuittingOnARunHeldBySessionsItStarted(2, {
      workingAgainAtQuit: true
    })
    h.tellToCarryOn.mockImplementation(async (): Promise<CarryOn> => 'undelivered')
    h.runner.expectReopened(['s1'])
    h.runner.reopenedIn('s1', 'tab-back')
    await flush()
    expect(h.runner.state().live[0]).toMatchObject({
      state: 'done',
      closing: 'after-sessions-it-started',
      sessionsItStartedOpen: 2
    })
  })

  it('a run that let the next run go, ended by a quit, writes its line below the lines of newer runs, and keeps it in a full History', async () => {
    const h = makeHarness([makeJob({ autoClose: true })])
    h.flags.startedOpen = 1
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    const newer = Array.from({ length: 100 }, (_, i) => ({
      dueAt: T0 + (100 - i) * MIN,
      state: 'missed' as const
    }))
    h.jobs[0].history.push(...newer)

    h.runner.quitSweep()
    expect(h.jobs[0].history).toHaveLength(100)
    expect(h.jobs[0].history[0]).toEqual(newer[0])
    expect(h.jobs[0].history[99]).toMatchObject({ state: 'ended', sessionId: 'sess-1' })
  })

  it('with "Close it" on, a reopened run the quit cut off mid-turn stays open while it is being told to carry on, and stays marked mid-turn through another quit meanwhile', async () => {
    const h = await relaunchedAfterQuittingOnARun(makeJob({ autoClose: true }))
    h.tellToCarryOn.mockImplementation(() => new Promise<CarryOn>(() => {}))
    h.runner.expectReopened(['s1'])
    h.runner.reopenedIn('s1', 'tab-back')
    h.runner.onBound('tab-back', 's1')
    await flush()
    expect(h.closeForGood).not.toHaveBeenCalled()

    h.runner.quitSweep()
    expect(h.jobs[0].history[0]).toMatchObject({ state: 'ended', liveState: 'running' })
  })

  it('a quit drops the mark of a run an earlier relaunch never took back, and keeps the mark of one still being reopened', async () => {
    const h = await relaunchedAfterQuittingOnARun(makeJob())
    h.jobs[0].history.push({ ...h.jobs[0].history[0], dueAt: T0 - MIN, sessionId: 's-older' })
    h.runner.expectReopened(['s1', 's-older'])
    h.runner.reopenedIn('s-older', undefined)
    h.runner.quitSweep()
    expect(h.jobs[0].history.map((l) => [l.sessionId, l.liveState])).toEqual([
      ['s1', 'running'],
      ['s-older', undefined]
    ])
  })

  it('skips a due that was already on its way when the relaunch began reopening the run', async () => {
    let folderChecked: (yes: boolean) => void = () => {}
    const before = await relaunchedAfterQuittingOnARun(makeJob())
    const h = makeHarness(before.jobs, {
      dirExists: () => new Promise<boolean>((resolve) => (folderChecked = resolve))
    })
    const due = h.runner.runNow('j1')
    h.runner.expectReopened(['s1'])
    folderChecked(true)
    expect(await due).toEqual({ ok: false, reason: 'skipped' })
    expect(h.launch).not.toHaveBeenCalled()
  })

  it('an after-each-run job whose wait ran out starts nothing and writes no skip while the relaunch reopens its run, and starts once that run could not come back', async () => {
    const h = await relaunchedAfterQuittingOnARun(
      makeJob({ schedule: { kind: 'after', n: 30, unit: 'minutes' } })
    )
    h.runner.expectReopened(['s1'])
    h.runner.start()
    await h.tick(at(10, 31))
    expect(h.launches).toHaveLength(0)
    expect(h.jobs[0].history.map((l) => l.state)).toEqual(['ended'])

    h.runner.reopenedIn('s1', undefined)
    await h.tick(at(10, 32))
    expect(h.launches).toHaveLength(1)
  })

  it('stops the tick and the deadline timers', async () => {
    const h = makeHarness([makeJob()], { bindDeadlineMs: 5 * SEC })
    h.runner.start()
    await h.runner.runNow('j1')
    h.runner.stop()
    await h.tick(at(10, 5, 0))
    await h.fireTimers(at(10, 5, 0))
    expect(h.killTab).not.toHaveBeenCalled()
    expect(h.launch).toHaveBeenCalledTimes(1)
  })
})

describe('CronRunner — #22: Koloft tidies a run’s folder once nothing uses it', () => {
  const RUN = 'nightly-report-260902-1000'
  const OLD = 'nightly-report-260901-1000'
  const OLDER = 'nightly-report-260831-1000'
  const folderOf = (name: string): string => `/ws/a/.claude/worktrees/${name}`
  const REMOVED: TidyResult = { removed: true, kept: [] }
  const DAY = 24 * 60 * MIN

  it('a run you close loses its folder, and its line says "folder removed"', async () => {
    const h = makeHarness([makeJob()])
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.tidied.set(RUN, REMOVED)
    h.runner.onPtyExit('tab-1', { treeRoot: folderOf(RUN), sessionId: 'sess-1' })
    await flush()
    expect(h.tidyRun.mock.calls).toEqual([['/ws/a', RUN, 'sess-1']])
    expect(h.jobs[0].history[0]).toMatchObject({ state: 'closed', removed: true })
  })

  it('a bound run’s folder is the run’s own to tidy while it runs and once its History line names it, so the tab’s close leaves it alone; a run that never bound is not claimed', async () => {
    const h = makeHarness([makeJob()])
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    expect(h.runner.tidiesFolder(folderOf(RUN))).toBe(true)
    h.tidied.set(RUN, REMOVED)
    h.runner.onPtyExit('tab-1', { treeRoot: folderOf(RUN), sessionId: 'sess-1' })
    expect(h.runner.tidiesFolder(folderOf(RUN))).toBe(true)
    await flush()
    expect(h.jobs[0].history[0]).toMatchObject({ removed: true })

    const unbound = makeHarness([makeJob()])
    await unbound.runner.runNow('j1')
    expect(unbound.runner.tidiesFolder(folderOf(RUN))).toBe(false)
    unbound.runner.onPtyExit('tab-1', { treeRoot: folderOf(RUN) })
    expect(unbound.runner.tidiesFolder(folderOf(RUN))).toBe(false)
  })

  it('a folder that would lose work stays and its line says why; once a later sweep removes it, the reason goes', async () => {
    const h = makeHarness([makeJob()])
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.tidied.set(RUN, { removed: false, kept: ['Changes not committed:\n?? report.md'] })
    h.runner.onPtyExit('tab-1', { treeRoot: folderOf(RUN), sessionId: 'sess-1' })
    await flush()
    expect(h.jobs[0].history[0].kept).toBe('Changes not committed')
    expect(h.jobs[0].history[0].removed).toBeUndefined()

    h.tidied.set(RUN, REMOVED)
    h.runner.sweepLeftFolders()
    await flush()
    expect(h.jobs[0].history[0].kept).toBeUndefined()
    expect(h.jobs[0].history[0].removed).toBe(true)
  })

  it('a run the start deadline killed is swept when its tab’s process is gone, though it never bound to a folder; a folder that was never made gets no word', async () => {
    const h = makeHarness([makeJob()], { bindDeadlineMs: 5 * SEC })
    await h.runner.runNow('j1')
    await h.fireTimers(T0 + 5 * SEC)
    expect(h.tidyRun).not.toHaveBeenCalled()

    h.runner.onPtyExit('tab-1', { treeRoot: '/ws/a' })
    await flush()
    expect(h.tidyRun.mock.calls).toEqual([['/ws/a', RUN, undefined]])
    expect(h.jobs[0].history).toEqual([
      {
        dueAt: T0,
        state: 'failed',
        note: 'Claude did not start within 5 seconds',
        worktree: RUN,
        manual: true
      }
    ])
  })

  it('sweeps nothing while Koloft quits, though the run still gets its line', async () => {
    const h = makeHarness([makeJob()])
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.flags.quitting = true
    h.runner.onPtyExit('tab-1', { treeRoot: folderOf(RUN), sessionId: 'sess-1' })
    await flush()
    expect(h.tidyRun).not.toHaveBeenCalled()
    h.runner.quitSweep()
    expect(h.jobs[0].history[0].state).toBe('ended')
  })

  it('the start sweep leaves a folder in use alone without a word, never touches an open run’s folder, and removes a folder no History line names without a word', async () => {
    const ended = { dueAt: T0 - DAY, state: 'ended' as const, worktree: OLD }
    const h = makeHarness([makeJob({ history: [{ ...ended }] })])
    await h.runner.runNow('j1')
    h.flags.folders = [RUN, OLD, OLDER]
    h.flags.inUse = [folderOf(OLD)]
    h.tidied.set(OLDER, REMOVED)
    const saves = h.save.mock.calls.length
    h.runner.sweepLeftFolders()
    await flush()
    expect(h.tidyRun.mock.calls.map((c) => c[1])).toEqual([OLDER])
    expect(h.jobs[0].history).toEqual([ended])
    expect(h.save.mock.calls).toHaveLength(saves)
  })

  it('a line whose folder and branch are both gone is not tidied again, unless it still shows a reason', async () => {
    const LEFT_BRANCH = 'nightly-report-260830-1000'
    const h = makeHarness([
      makeJob({
        history: [
          { dueAt: T0 - DAY, state: 'ended', worktree: OLD, removed: true },
          { dueAt: T0 - 2 * DAY, state: 'ended', worktree: OLDER, kept: 'machine unreachable' },
          { dueAt: T0 - 3 * DAY, state: 'ended', worktree: LEFT_BRANCH }
        ]
      })
    ])
    h.flags.branches = [LEFT_BRANCH]
    h.runner.sweepLeftFolders()
    await flush()
    expect(h.tidyRun.mock.calls.map((c) => c[1])).toEqual([OLDER, LEFT_BRANCH])
  })

  it('closing a resumed row in a run folder sweeps that job and writes its session onto the line; a tab in a folder of no job sweeps nothing', async () => {
    const h = makeHarness([
      makeJob({ history: [{ dueAt: T0 - DAY, state: 'ended', worktree: OLD }] })
    ])
    h.runner.onPtyExit('tab-8', { treeRoot: folderOf('my-feature'), sessionId: 'sess-8' })
    await flush()
    expect(h.tidyRun).not.toHaveBeenCalled()

    h.tidied.set(OLD, REMOVED)
    h.runner.onPtyExit('tab-9', { treeRoot: folderOf(OLD), sessionId: 'sess-old' })
    await flush()
    expect(h.tidyRun.mock.calls).toEqual([['/ws/a', OLD, 'sess-old']])
    expect(h.jobs[0].history).toEqual([
      { dueAt: T0 - DAY, state: 'ended', worktree: OLD, sessionId: 'sess-old', removed: true }
    ])
  })

  it('with "Close it" on, the tab that closing for good kills never sweeps the folder being removed', async () => {
    let finish = (): void => {}
    const closeForGood = vi.fn(
      () =>
        new Promise<void>((r) => {
          finish = r
        })
    )
    const h = makeHarness([makeJob({ autoClose: true })], { closeForGood })
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 'sess-1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    expect(closeForGood).toHaveBeenCalledTimes(1)

    h.flags.folders = [RUN]
    h.runner.onPtyExit('tab-1', { treeRoot: folderOf(RUN), sessionId: 'sess-1' })
    await flush()
    expect(h.tidyRun).not.toHaveBeenCalled()
    finish()
    await flush()
    expect(h.jobs[0].history[0]).toEqual({
      dueAt: T0,
      state: 'finished',
      worktree: RUN,
      manual: true,
      sessionId: 'sess-1'
    })
  })

  describe('a run whose agent quits after it started keeps its tab (#1277)', () => {
    const left = { treeRoot: folderOf(RUN), sessionId: 'sess-1' }
    const crash = { exitCode: 1, unexpected: true as const }

    async function crashedRun(): Promise<ReturnType<typeof makeHarness>> {
      const h = makeHarness([makeJob()])
      h.runner.onRendererReady()
      await h.runner.runNow('j1')
      h.runner.onBound('tab-1', 'sess-1')
      h.tidied.set(RUN, REMOVED)
      h.flags.folders = [RUN]
      expect(h.runner.runStartedIn('tab-1')).toBe(true)
      h.runner.onPtyExit('tab-1', left, crash)
      await flush()
      return h
    }

    it('keeps its folder while the kept tab is open, through any later sweep, and tidies it with the usual rules once the tab is closed', async () => {
      const h = await crashedRun()
      expect(h.tidyRun).not.toHaveBeenCalled()
      expect(h.jobs[0].history[0]).toMatchObject({ state: 'quit', worktree: RUN })
      expect(h.jobs[0].history[0].removed).toBeUndefined()

      h.runner.sweepLeftFolders()
      await flush()
      expect(h.tidyRun).not.toHaveBeenCalled()

      h.runner.tabClosed('tab-1', false)
      await flush()
      expect(h.tidyRun.mock.calls).toEqual([['/ws/a', RUN, 'sess-1']])
      expect(h.jobs[0].history[0]).toMatchObject({ state: 'quit', removed: true })
    })

    it('a run that quits before it started is on record and its folder tidied at once, and the reason its screen gives later joins that line', async () => {
      let screenIsRead!: (screen: string[]) => void
      const h = makeHarness([makeJob()], {
        screenSinceItsLaunch: () => new Promise((r) => (screenIsRead = r))
      })
      await h.runner.runNow('j1')
      h.tidied.set(RUN, REMOVED)
      h.flags.folders = [RUN]
      expect(h.runner.runStartedIn('tab-1')).toBe(false)
      h.runner.onPtyExit('tab-1', { treeRoot: folderOf(RUN) }, crash)
      await flush()
      expect(h.tidyRun.mock.calls).toEqual([['/ws/a', RUN, undefined]])
      const onRecord = { state: 'failed', worktree: RUN, removed: true }
      const what = 'Claude exited (code 1) before it started'
      expect(h.loadedAgain()[0].history).toMatchObject([{ ...onRecord, note: what }])

      screenIsRead(['Error: no such file'])
      await flush()
      expect(h.loadedAgain()[0].history).toMatchObject([
        { ...onRecord, note: `${what}: Error: no such file` }
      ])
    })

    it('after ⇧⌘R resumes the session in the kept tab, closing it waits for that session’s process to end before the folder goes, and a second crash keeps it again', async () => {
      const h = await crashedRun()
      h.runner.tabMoved('tab-1', 'tab-2')
      h.runner.tabClosed('tab-1', false)
      await flush()
      expect(h.tidyRun).not.toHaveBeenCalled()

      h.runner.onPtyExit('tab-2', left, crash)
      await flush()
      expect(h.tidyRun).not.toHaveBeenCalled()

      h.runner.tabClosed('tab-2', true)
      await flush()
      expect(h.tidyRun).not.toHaveBeenCalled()
      h.runner.onPtyExit('tab-2', left, { exitCode: 0 })
      await flush()
      expect(h.tidyRun.mock.calls).toEqual([['/ws/a', RUN, 'sess-1']])
      expect(h.jobs[0].history).toHaveLength(1)
    })

    it('a run whose process dies before its session begins never started, so it holds nothing', async () => {
      const h = makeHarness([makeJob()])
      h.runner.onRendererReady()
      await h.runner.runNow('j1')
      h.tidied.set(RUN, REMOVED)
      h.flags.folders = [RUN]
      expect(h.runner.runStartedIn('tab-1')).toBe(false)
      h.runner.onPtyExit('tab-1', { treeRoot: folderOf(RUN) }, crash)
      await flush()
      expect(h.tidyRun.mock.calls).toEqual([['/ws/a', RUN, undefined]])
    })

    it('with no window to keep a tab in, a crash holds nothing and the folder is tidied at once', async () => {
      const h = makeHarness([makeJob()])
      h.runner.onRendererReady()
      h.runner.onRendererTeardown(() => false)
      await h.runner.runNow('j1')
      h.runner.onBound('tab-1', 'sess-1')
      h.tidied.set(RUN, REMOVED)
      h.runner.onPtyExit('tab-1', left, crash)
      await flush()
      expect(h.tidyRun.mock.calls).toEqual([['/ws/a', RUN, 'sess-1']])
    })

    it('a resumed session closed while it runs, whose job is deleted before it ends, still has its folder tidied when it ends', async () => {
      const h = await crashedRun()
      h.runner.tabMoved('tab-1', 'tab-2')
      h.runner.tabClosed('tab-2', true)
      h.runner.delete('j1')
      await flush()
      expect(h.tidyRun).not.toHaveBeenCalled()
      h.runner.onPtyExit('tab-2', {}, { exitCode: 0 })
      await flush()
      expect(h.tidyRun.mock.calls).toEqual([['/ws/a', RUN, 'sess-1']])
    })

    it('⇧⌘R again on the resumed session keeps the hold, so a later crash of the new session still keeps the folder', async () => {
      const h = await crashedRun()
      h.runner.tabMoved('tab-1', 'tab-2')
      h.runner.onPtyExit('tab-2', undefined, { exitCode: 0 })
      h.runner.tabMoved('tab-2', 'tab-3')
      h.runner.onPtyExit('tab-3', left, crash)
      await flush()
      expect(h.tidyRun).not.toHaveBeenCalled()

      h.runner.tabClosed('tab-3', false)
      await flush()
      expect(h.tidyRun.mock.calls).toEqual([['/ws/a', RUN, 'sess-1']])
    })

    it('closing the kept tab of a job deleted meanwhile still tidies its folder, though no job or line names it any more', async () => {
      const h = await crashedRun()
      h.runner.delete('j1')
      h.runner.tabClosed('tab-1', false)
      await flush()
      expect(h.tidyRun.mock.calls).toEqual([['/ws/a', RUN, 'sess-1']])
    })

    it('a window that closes or reloads lets go of every kept tab whose process is gone, and keeps the hold of one still running', async () => {
      const h = await crashedRun()
      h.runner.onRendererTeardown(() => true)
      await flush()
      expect(h.tidyRun).not.toHaveBeenCalled()

      h.runner.onRendererTeardown(() => false)
      await flush()
      expect(h.tidyRun.mock.calls).toEqual([['/ws/a', RUN, 'sess-1']])
    })
  })

  describe('in a remote workspace', () => {
    const REMOTE = 'ssh://devbox/home/me/app'
    const A = 'nightly-report-260901-1000'
    const B = 'nightly-report-260831-1000'
    const NO_ID = 'nightly-report-260830-1000'
    function remoteJob(): CronJob {
      return makeJob({
        workspacePath: REMOTE,
        history: [
          { dueAt: T0 - DAY, state: 'closed', worktree: A, sessionId: 'sa' },
          { dueAt: T0 - 2 * DAY, state: 'closed', worktree: B, sessionId: 'sb' },
          { dueAt: T0 - 3 * DAY, state: 'closed', worktree: NO_ID }
        ]
      })
    }

    it('sweeps only folders a History line ties to a session, never the listing, and says when claude still runs there', async () => {
      const h = makeHarness([remoteJob()])
      h.flags.folders = ['nightly-report-260829-1000']
      h.tidied.set(A, { removed: false, kept: ['still running on the machine'] })
      h.tidied.set(B, REMOVED)
      h.runner.sweepLeftFolders()
      await flush()
      expect(h.tidyRun.mock.calls).toEqual([
        [REMOTE, A, 'sa'],
        [REMOTE, B, 'sb']
      ])
      expect(h.jobs[0].history.map((l) => [l.kept, l.removed])).toEqual([
        ['still running on the machine', undefined],
        [undefined, true],
        [undefined, undefined]
      ])
    })

    it('one "machine unreachable" ends the job’s sweep and marks its other folders the same', async () => {
      const h = makeHarness([remoteJob()])
      h.tidied.set(A, { removed: false, kept: ['machine unreachable'], unreachable: true })
      h.runner.sweepLeftFolders()
      await flush()
      expect(h.tidyRun.mock.calls).toEqual([[REMOTE, A, 'sa']])
      expect(h.jobs[0].history.map((l) => l.kept)).toEqual([
        'machine unreachable',
        'machine unreachable',
        undefined
      ])
    })
  })
})

describe('CronRunner — the history stays short', () => {
  it('keeps the newest hundred lines and drops the rest', async () => {
    const h = makeHarness([makeJob()])
    h.flags.dir = false
    for (let i = 0; i < 105; i++) {
      h.setClock(T0 + i * MIN)
      await h.runner.runNow('j1')
    }
    expect(h.jobs[0].history).toHaveLength(100)
    expect(h.jobs[0].history[0].dueAt).toBe(T0 + 104 * MIN)
    expect(h.jobs[0].history[99].dueAt).toBe(T0 + 5 * MIN)
  })
})

describe('CronRunner.save — the same rules the form uses', () => {
  const BASE: CronSaveInput = {
    workspacePath: '/ws/a',
    name: 'Nightly report',
    task: '/koloft.release-dmg patch',
    schedule: { kind: 'daily', at: '21:00' },
    permission: 'same',
    enabled: true
  }

  const bad: Array<[string, Partial<CronSaveInput>, string]> = [
    ['an empty name', { name: '   ' }, 'Give the job a name.'],
    [
      'a name starting with a dash, which claude would read as a flag',
      { name: '-force' },
      'The name cannot start with a dash.'
    ],
    ['a name that is only dashes', { name: '-!!!' }, 'The name cannot start with a dash.'],
    [
      'a name with no letter or digit',
      { name: '!!!' },
      'Use at least one letter or digit in the name.'
    ],
    ['a name over 80 characters', { name: 'x'.repeat(81) }, 'Keep the name under 80 characters.'],
    ['an empty task', { task: '  ' }, 'Say what to run.'],
    ['a task starting with a dash', { task: '-rf /' }, 'The text cannot start with a dash.'],
    [
      'a task over 4096 characters',
      { task: 'x'.repeat(4097) },
      'Keep the text under 4096 characters.'
    ],
    [
      'a workspace path that is not absolute',
      { workspacePath: 'ws-a' },
      'The workspace path is not valid.'
    ],
    [
      'no days picked',
      { schedule: { kind: 'weekly', days: [], at: '09:00' } },
      'Pick at least one day.'
    ],
    [
      'a time that is not HH:MM',
      { schedule: { kind: 'daily', at: '9:00' } },
      'Use a time like 09:00.'
    ],
    [
      'a repeat out of range',
      { schedule: { kind: 'every', n: 900, unit: 'minutes' } },
      'Use a whole number from 1 to 720 minutes or 1 to 24 hours.'
    ],
    [
      'a model with a space in it',
      { model: 'gpt 4' },
      'Use letters, digits, dots, colons, dashes or underscores.'
    ]
  ]

  for (const [what, over, message] of bad) {
    it(`refuses ${what} in plain words`, () => {
      const h = makeHarness([])
      expect(h.runner.save({ ...BASE, ...over })).toEqual({ ok: false, errors: [message] })
      expect(h.save).not.toHaveBeenCalled()
      expect(h.runner.state().jobs).toEqual([])
    })
  }

  it('refuses a workspace path that is not pinned, since the loader would drop it after a restart', () => {
    const h = makeHarness([])
    h.flags.pinned = false
    expect(h.runner.save(BASE)).toEqual({ ok: false, errors: ['The workspace path is not valid.'] })
    expect(h.save).not.toHaveBeenCalled()
  })

  it("writes a job at the loader's own length limits that the loader gives back exactly as it was, history and all", async () => {
    const h = makeHarness([])
    const res = h.runner.save({
      ...BASE,
      name: 'N'.repeat(80),
      task: '/x'.padEnd(4096, 'y'),
      schedule: { kind: 'weekly', days: [1, 3, 5], at: '21:00' },
      model: 'opus',
      permission: 'skipAll',
      autoClose: true
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return

    h.flags.dir = false
    await h.runner.runNow(res.job.id)
    const saved = h.runner.state().jobs

    const onDisk = JSON.parse(JSON.stringify({ version: 1, jobs: saved }))
    const back = sanitizeCron(onDisk, ['/ws/a'])
    expect(back.jobs).toEqual(saved)
    expect(back.notes).toEqual({})
  })

  it('gives a new job an id, a birthday and an empty history', () => {
    const h = makeHarness([])
    const res = h.runner.save(BASE)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.job.id).toMatch(/[0-9a-f-]{36}/)
    expect(res.job.createdAt).toBe(T0)
    expect(res.job.history).toEqual([])
    expect(h.save).toHaveBeenCalledTimes(1)
  })

  it('keeps the history and the birthday when an existing job is edited', () => {
    const old = makeJob({ history: [{ dueAt: T0 - MIN, state: 'closed' }] })
    const h = makeHarness([old])
    const res = h.runner.save({ ...BASE, id: 'j1', name: 'Morning report', model: 'opus' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.job.name).toBe('Morning report')
    expect(res.job.model).toBe('opus')
    expect(res.job.createdAt).toBe(old.createdAt)
    expect(res.job.history).toEqual([{ dueAt: T0 - MIN, state: 'closed' }])
    expect(h.runner.state().jobs).toHaveLength(1)
  })

  it('drops a model that was there before when the edit leaves it out', () => {
    const h = makeHarness([makeJob({ model: 'opus' })])
    const res = h.runner.save({ ...BASE, id: 'j1' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect('model' in res.job).toBe(false)
  })

  it('keeps a thinking effort and "Close it" on save and drops them when the edit leaves them out', () => {
    const h = makeHarness([])
    const saved = h.runner.save({ ...BASE, id: 'j1', effort: 'high', autoClose: true })
    expect(saved.ok && saved.job.effort).toBe('high')
    expect(saved.ok && saved.job.autoClose).toBe(true)
    const again = h.runner.save({ ...BASE, id: 'j1' })
    expect(again.ok && 'effort' in again.job).toBe(false)
    expect(again.ok && 'autoClose' in again.job).toBe(false)
  })

  it('saves an Antigravity job with the thinking level it was given, never dropping one its model may not take', () => {
    const h = makeHarness([])
    const pro = h.runner.save({ ...BASE, backend: 'agy', effort: 'medium' })
    expect(pro.ok && pro.job.effort).toBe('medium')
    const flash = h.runner.save({
      ...BASE,
      backend: 'agy',
      model: 'gemini-3.6-flash',
      effort: 'medium'
    })
    expect(flash.ok && flash.job.effort).toBe('medium')
    const named = h.runner.save({
      ...BASE,
      backend: 'agy',
      model: 'gemini-3.1-pro-high',
      effort: 'high'
    })
    expect(named.ok && named.job.effort).toBe('high')
  })

  it('asks to start an Antigravity job at the thinking level it was saved with, leaving the check against the accounts’ lists to the start', async () => {
    const h = makeHarness([makeJob({ backend: 'agy', effort: 'xhigh' })])
    await h.runner.runNow('j1')
    expect(h.launches).toHaveLength(1)
    expect(h.launches[0].effort).toBe('xhigh')
  })

  it('trims the name and the task before it saves them', () => {
    const h = makeHarness([])
    const res = h.runner.save({ ...BASE, name: '  Nightly report \n', task: '  hello  ' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.job.name).toBe('Nightly report')
    expect(res.job.task).toBe('hello')
  })
})

describe('CronRunner — switching off, deleting, and losing a workspace', () => {
  it('switching a job off leaves it in the list but off', () => {
    const h = makeHarness([makeJob()])
    h.runner.setEnabled('j1', false)
    expect(h.runner.state().jobs[0].enabled).toBe(false)
    expect(h.save).toHaveBeenCalledTimes(1)
  })

  it('deleting a job leaves its open run alone, and throws away its ending', async () => {
    const job = makeJob()
    const h = makeHarness([job])
    await h.runner.runNow('j1')
    h.runner.delete('j1')
    expect(h.runner.state().jobs).toEqual([])
    expect(h.runner.state().live).toHaveLength(1)

    h.runner.onPtyExit('tab-1')
    expect(h.runner.state().live).toEqual([])
    expect(job.history).toEqual([])
  })

  it('does nothing more for a job that was deleted, or whose workspace was removed', async () => {
    const a = makeJob({ id: 'a', name: 'Job A', workspacePath: '/ws/a' })
    const b = makeJob({ id: 'b', name: 'Job B', workspacePath: '/ws/b' })
    const h = makeHarness([a, b])
    h.flags.ready = false
    h.runner.start()
    await h.tick(at(10, 0, 20))

    h.runner.delete('a')
    h.runner.removeWorkspace('/ws/b')

    h.flags.ready = true
    h.setClock(at(10, 0, 50))
    h.runner.onRendererReady()
    await flush()
    await h.tick(at(10, 1, 10))

    expect(h.launch).not.toHaveBeenCalled()
    expect(h.toasts).toEqual([])
    expect(a.history).toEqual([])
    expect(b.history).toEqual([])
  })

  it('never lets the deadline kill a run whose job has gone away', async () => {
    const a = makeJob({ id: 'a', name: 'Job A', workspacePath: '/ws/a' })
    const b = makeJob({ id: 'b', name: 'Job B', workspacePath: '/ws/b' })
    const h = makeHarness([a, b], { bindDeadlineMs: 5 * SEC })
    await h.runner.runNow('a')
    await h.runner.runNow('b')
    h.runner.delete('a')
    h.runner.removeWorkspace('/ws/b')

    await h.fireTimers(T0 + 1 * MIN)
    expect(h.killTab).not.toHaveBeenCalled()
    expect(h.notify).not.toHaveBeenCalled()
    expect(h.runner.state().live).toHaveLength(2)
  })

  it('removing a workspace drops only that workspace’s jobs', () => {
    const a = makeJob({ id: 'a', workspacePath: '/ws/a' })
    const b = makeJob({ id: 'b', workspacePath: '/ws/b' })
    const h = makeHarness([a, b])
    expect(h.runner.jobCountFor('/ws/a')).toBe(1)
    h.runner.removeWorkspace('/ws/a')
    expect(h.runner.state().jobs.map((j) => j.id)).toEqual(['b'])
    expect(h.runner.jobCountFor('/ws/a')).toBe(0)
    expect(h.save).toHaveBeenCalledTimes(1)
  })
})

describe('CronRunner — a workspace that moved to a new home folder', () => {
  const MOVED = { from: '/ws/alice', to: '/ws/bob' }

  it('its tasks run next at their next normal time, in the new folder, with the card about the missing folder gone, and moving again changes nothing', async () => {
    const theirs = makeJob({ id: 'theirs', workspacePath: '/ws/alice' })
    const other = makeJob({ id: 'other', workspacePath: '/ws/a', enabled: false })
    const h = makeHarness([theirs, other])
    h.runner.start()
    h.flags.dir = false
    await h.tick(at(10, 0, 20))
    await h.tick(at(10, 0, 20, 1))
    const cards = (): number => h.inbox.all().filter((c) => c.state === 'needs-you').length
    expect(cards()).toBe(1)
    h.flags.dir = true

    h.setClock(at(12, 0, 0, 1))
    h.runner.moveWorkspace(MOVED)
    h.runner.moveWorkspace(MOVED)

    expect(cards()).toBe(0)
    expect(h.loadedAgain().map((j) => [j.id, j.workspacePath, j.enabled])).toEqual([
      ['theirs', '/ws/bob', true],
      ['other', '/ws/a', false]
    ])
    await h.tick(at(9, 59, 0, 2))
    expect(h.launches).toEqual([])
    await h.tick(at(10, 0, 20, 2))
    expect(h.launches).toMatchObject([{ jobId: 'theirs', cwd: '/ws/bob' }])
  })

  it.each<[string, CronJob['schedule'], CronJob['history'], boolean]>([
    [
      'every hour is written missed for each time that passed',
      { kind: 'every', n: 1, unit: 'hours' },
      [{ dueAt: at(9, 0), state: 'missed', count: 2, until: at(10, 0) }],
      true
    ],
    [
      'every day is written missed',
      { kind: 'daily', at: '10:00' },
      [{ dueAt: at(10, 0), state: 'missed' }],
      true
    ],
    [
      'a while after each run, which has no set time to miss, waits again',
      { kind: 'after', n: 30, unit: 'minutes' },
      [],
      true
    ],
    [
      'once is written missed and is off',
      { kind: 'once', date: '2026-09-02', at: '10:00' },
      [{ dueAt: at(10, 0), state: 'missed' }],
      false
    ]
  ])(
    'when its folder was gone and Koloft closed until three minutes after its time, a task that runs %s, and does not run now',
    async (_when, schedule, history, enabled) => {
      const checked = at(8, 30)
      const h = makeHarness([
        makeJob({
          workspacePath: '/ws/alice',
          schedule,
          timesCheckedUntil: checked,
          waitFrom: checked
        })
      ])
      h.setClock(at(10, 3))
      h.runner.start()
      h.runner.moveWorkspace(MOVED)
      await h.tick(at(10, 3, 20))
      expect(h.launches).toEqual([])
      expect(h.loadedAgain()).toMatchObject([{ history, enabled }])
    }
  )

  it('a task the user had already made again at the new path does not run twice: the one that comes over is switched off, and nothing of it is lost', async () => {
    const line = { dueAt: at(10, 0, 0, -1), state: 'missed' as const }
    const h = makeHarness([
      makeJob({ id: 'old', workspacePath: '/ws/alice', history: [line] }),
      makeJob({ id: 'only-old', name: 'Weekly tidy', workspacePath: '/ws/alice' }),
      makeJob({ id: 'made-again', workspacePath: '/ws/bob' })
    ])
    h.setClock(at(9, 0))
    h.runner.start()
    h.runner.moveWorkspace(MOVED)
    h.runner.moveWorkspace(MOVED)

    await h.tick(at(10, 0, 20))
    expect(h.launches.map((l) => l.jobId).sort()).toEqual(['made-again', 'only-old'])
    expect(h.loadedAgain().find((j) => j.id === 'old')).toMatchObject({
      workspacePath: '/ws/bob',
      enabled: false,
      history: [line]
    })
  })

  it.each<[string, Partial<CronJob>]>([
    ['is switched off', {}],
    [
      'ran once and is done',
      { schedule: { kind: 'once', date: '2026-09-01', at: '10:00' }, leftTheList: true }
    ]
  ])(
    'a task goes on running after it comes over when the one of the same name at the new path %s',
    async (_how, over) => {
      const h = makeHarness([
        makeJob({ id: 'old', workspacePath: '/ws/alice' }),
        makeJob({ id: 'not-running', workspacePath: '/ws/bob', enabled: false, ...over })
      ])
      h.setClock(at(9, 0))
      h.runner.start()
      h.runner.moveWorkspace(MOVED)

      await h.tick(at(10, 0, 20))
      expect(h.launches).toMatchObject([{ jobId: 'old', cwd: '/ws/bob' }])
    }
  )
})

describe('CronRunner — the state it hands the dialog', () => {
  it('counts run folders per job for a git workspace only', async () => {
    const h = makeHarness([makeJob()])
    h.flags.folders = ['a', 'b', 'c']
    expect(h.runner.state().folders).toEqual({ j1: 3 })
    h.flags.git = false
    expect(h.runner.state().folders).toEqual({})
  })

  it('counts the folders again after the deadline kills a run', async () => {
    const h = makeHarness([makeJob()], { bindDeadlineMs: 5 * SEC })
    h.flags.folders = ['a']
    await h.runner.runNow('j1')
    h.flags.folders = ['a', 'b']
    await h.fireTimers(T0 + 5 * SEC)
    expect(h.states.at(-1)?.folders).toEqual({ j1: 2 })
  })

  it('keeps the last run-folder count while a slow host counts again, then sends the new count', async () => {
    const hostAnswers = (): Promise<void> => new Promise((r) => setImmediate(r))
    let onDisk = ['a', 'b', 'c']
    const h = makeHarness([makeJob()], {
      gitDirExists: async () => true,
      listRunFolders: async () => onDisk
    })
    await hostAnswers()
    expect(h.runner.state().folders).toEqual({ j1: 3 })
    onDisk = ['a', 'b', 'c', 'd']
    expect(h.runner.state().folders).toEqual({ j1: 3 })
    await hostAnswers()
    expect(h.states.at(-1)?.folders).toEqual({ j1: 4 })
  })

  it('a machine that does not answer keeps the last run-folder count of its job, and the other jobs are counted again', async () => {
    const machine = { answers: true }
    const remote = makeJob({ id: 'remote', workspacePath: 'ssh://devbox/home/me/app' })
    const h = makeHarness([remote, makeJob({ id: 'local' })], {
      gitDirExists: async (root) => {
        if (root === remote.workspacePath && !machine.answers) throw new Error('ssh: timed out')
        return true
      }
    })
    h.flags.folders = ['a']
    await flush()
    machine.answers = false
    h.flags.folders = ['a', 'b']
    h.runner.state()
    await flush()
    expect(h.states.at(-1)?.folders).toEqual({ remote: 1, local: 2 })

    machine.answers = true
    h.runner.state()
    await flush()
    expect(h.states.at(-1)?.folders).toEqual({ remote: 2, local: 2 })
  })

  it('carries the loader’s complaint through to the dialog until the job is saved again', () => {
    const h = makeHarness([makeJob()], {}, { j1: 'The saved model was not valid and was ignored.' })
    expect(h.runner.state().notes).toEqual({
      j1: 'The saved model was not valid and was ignored.'
    })
    h.runner.save({
      id: 'j1',
      workspacePath: '/ws/a',
      name: 'Nightly report',
      task: 'hello',
      schedule: { kind: 'daily', at: '21:00' },
      permission: 'same',
      enabled: true
    })
    expect(h.runner.state().notes).toEqual({})
  })
})

describe('CronRunner — a job that runs once', () => {
  const once = (at: string, date = '2026-09-02'): Partial<CronJob> => ({
    schedule: { kind: 'once', date, at }
  })

  it('runs at its time, turns itself off, and never runs again', async () => {
    const h = makeHarness([makeJob(once('10:05'))])
    h.runner.start()
    await h.tick(at(10, 4))
    expect(h.launches).toHaveLength(0)
    await h.tick(at(10, 5, 10))
    expect(h.launches).toHaveLength(1)
    expect(h.jobs[0].enabled).toBe(false)
    h.runner.onPtyExit('tab-1')
    await h.tick(at(10, 6))
    expect(h.launches).toHaveLength(1)
  })

  it('a time that came while Koloft was closed is written missed and runs once late, and leaves the list once its session starts', async () => {
    const h = makeHarness([makeJob({ ...once('09:30'), timesCheckedUntil: at(9, 0) })])
    h.runner.start()
    await h.fireTimers(at(10, 1))
    expect(h.launches).toHaveLength(1)
    expect(h.jobs[0].history).toEqual([{ dueAt: at(9, 30), state: 'missed' }])
    expect(h.jobs[0]).toMatchObject({ enabled: false })
    expect(h.jobs[0].leftTheList).toBeUndefined()
    h.runner.onBound('tab-1', 's1')
    expect(h.jobs[0].leftTheList).toBe(true)
  })

  it('a time still ahead when the job was saved, or when Koloft was first updated, runs late once the Mac moves to a time zone where it is already over', async () => {
    const zoneOfThisRun = process.env.TZ
    for (const savedBy of ['the owner', 'an older Koloft']) {
      const h = makeHarness([makeJob(once('10:05'))])
      h.runner.start()
      if (savedBy === 'the owner') {
        const { history: _, createdAt: _c, ...job } = h.jobs[0]
        expect(h.runner.save({ ...job, ...once('10:06') }).ok).toBe(true)
      }
      try {
        process.env.TZ = 'Pacific/Kiritimati'
        await h.fireTimers(T0 + 1 * MIN)
      } finally {
        if (zoneOfThisRun === undefined) delete process.env.TZ
        else process.env.TZ = zoneOfThisRun
      }
      expect(h.launch, savedBy).toHaveBeenCalledTimes(1)
      expect(h.jobs[0].history, savedBy).toMatchObject([{ state: 'missed' }])
    }
  })

  it('a time that was over when an older Koloft was still in use is written missed, not run, and the job turns itself off', async () => {
    const h = makeHarness([makeJob(once('09:30'))])
    h.runner.start()
    await h.fireTimers(at(10, 1))
    expect(h.launches).toHaveLength(0)
    expect(h.jobs[0].history).toEqual([{ dueAt: at(9, 30), state: 'missed' }])
    expect(h.jobs[0].enabled).toBe(false)
  })

  it('a time that came while a Run now run was still open is skipped, and the job turns itself off', async () => {
    const h = makeHarness([makeJob(once('10:05'))])
    h.runner.start()
    await h.runner.runNow('j1')
    await h.tick(at(10, 5, 10))
    expect(h.launches).toHaveLength(1)
    expect(h.jobs[0].history[0]).toMatchObject({ dueAt: at(10, 5), state: 'skipped' })
    expect(h.jobs[0].enabled).toBe(false)
  })

  it('cannot be switched back on once its time has passed', () => {
    const h = makeHarness([makeJob({ ...once('09:00'), enabled: false })])
    h.runner.setEnabled('j1', true)
    expect(h.jobs[0].enabled).toBe(false)
  })

  it('cannot be saved with a time that has already passed, or a day that does not exist', () => {
    const h = makeHarness([])
    const input = (date: string, at: string): CronSaveInput => ({
      workspacePath: '/ws/a',
      name: 'Once',
      task: 'hello',
      schedule: { kind: 'once', date, at },
      permission: 'same',
      enabled: true
    })
    expect(h.runner.save(input('2026-09-02', '10:00'))).toEqual({
      ok: false,
      errors: ['Pick a time that has not passed yet.']
    })
    expect(h.runner.save(input('2026-02-30', '10:00'))).toEqual({
      ok: false,
      errors: ['Use a date like 2026-10-25.']
    })
    expect(h.runner.save(input('2026-09-02', '10:01')).ok).toBe(true)
  })

  it('a once job whose time has passed can still be renamed, as long as its time is left alone', () => {
    const h = makeHarness([makeJob({ ...once('09:00'), enabled: false })])
    const { id, workspacePath, task, schedule, permission } = h.jobs[0]
    const r = h.runner.save({
      id,
      workspacePath,
      name: 'Renamed',
      task,
      schedule,
      permission,
      enabled: false
    })
    expect(r.ok).toBe(true)
    expect(h.jobs[0]).toMatchObject({ name: 'Renamed', enabled: false })
  })

  describe('leaves the job list once its run at its time has started a session', () => {
    const isListed = (jobs: CronJob[]): boolean => !jobs[0].leftTheList
    const listed = (h: ReturnType<typeof makeHarness>): boolean => isListed(h.runner.state().jobs)

    async function dueRunStarted(
      over: Partial<CronJob> = {}
    ): Promise<ReturnType<typeof makeHarness>> {
      const h = makeHarness([makeJob({ ...once('10:05'), ...over })])
      h.runner.start()
      await h.tick(at(10, 5, 10))
      expect(h.launches).toHaveLength(1)
      return h
    }

    it.each([
      ['set to close itself', true],
      ['set to stay open', false]
    ])(
      'a run %s: the job is on the list until the session starts and gone from then on, also once the run is over',
      async (_what, autoClose) => {
        const h = await dueRunStarted(autoClose ? { autoClose } : {})
        expect(listed(h)).toBe(true)
        h.runner.onBound('tab-1', 's1')
        expect(listed(h)).toBe(false)
        h.runner.onStatus('tab-1', 'working', 'waiting')
        await flush()
        expect(h.closeForGood).toHaveBeenCalledTimes(autoClose ? 1 : 0)
        expect(listed(h)).toBe(false)
        h.runner.onPtyExit('tab-1')
        expect(h.runner.state().live).toEqual([])
        expect(listed(h)).toBe(false)
        expect(isListed(h.loadedAgain())).toBe(false)
      }
    )

    it('a run whose turn then fails does not bring the job back', async () => {
      const h = await dueRunStarted()
      h.runner.onBound('tab-1', 's1')
      h.runner.onTurnFailed('tab-1', 'API Error: 429 rate limit')
      expect(h.runner.state().live[0].state).toBe('failed')
      expect(listed(h)).toBe(false)
    })

    it('a Koloft killed in the middle of the run finds the job off the list and the run in its history when it starts again', async () => {
      const h = await dueRunStarted()
      h.runner.onBound('tab-1', 's1')
      const [job] = h.loadedAgain()
      expect(job.history).toMatchObject([{ dueAt: at(10, 5), sessionId: 's1' }])
      expect(isListed([job])).toBe(false)
    })

    it('a Mac that moved to a time zone further west after the run does not bring the job back', async () => {
      const zoneOfThisRun = process.env.TZ
      const h = await dueRunStarted()
      h.runner.onBound('tab-1', 's1')
      h.runner.onPtyExit('tab-1')
      try {
        process.env.TZ = 'Pacific/Pago_Pago'
        expect(listed(h)).toBe(false)
        expect(isListed(h.loadedAgain())).toBe(false)
      } finally {
        if (zoneOfThisRun === undefined) delete process.env.TZ
        else process.env.TZ = zoneOfThisRun
      }
    })

    it('a time that was missed, that could not start, or that was skipped keeps the job on the list, and a Run now after it whose session starts takes it off', async () => {
      const missed = makeHarness([makeJob(once('09:30'))])
      missed.runner.start()
      await missed.tick(at(10, 0, 20))

      const refused = makeHarness([makeJob(once('10:05'))])
      refused.flags.account = false
      refused.runner.start()
      await refused.tick(at(10, 5, 10))
      refused.flags.account = true

      const neverBound = await dueRunStarted()
      await neverBound.fireTimers(at(10, 11))

      const skipped = makeHarness([makeJob(once('10:05'))])
      skipped.runner.start()
      await skipped.runner.runNow('j1')
      skipped.runner.onBound('tab-1', 's-early')
      await skipped.tick(at(10, 5, 10))
      skipped.runner.onPtyExit('tab-1')

      for (const [state, h] of [
        ['missed', missed],
        ['failed', refused],
        ['failed', neverBound],
        ['skipped', skipped]
      ] as const) {
        expect(h.jobs[0].history.map((l) => l.state)).toContain(state)
        expect(listed(h), state).toBe(true)
        h.setClock(at(10, 20))
        expect(await h.runner.runNow('j1'), state).toEqual({ ok: true })
        expect(listed(h), state).toBe(true)
        h.runner.onBound(`tab-${h.launches.length}`, 's-by-hand')
        expect(listed(h), state).toBe(false)
      }
    })

    it('a run that could not start keeps the job on the list even once the owner opened a session of their own in its folder and closed it, also after Koloft starts again', async () => {
      const h = await dueRunStarted()
      await h.fireTimers(at(10, 11))
      const [failed] = h.jobs[0].history
      expect(failed).toMatchObject({ state: 'failed', worktree: expect.any(String) })
      h.runner.onPtyExit('tab-owner', {
        treeRoot: `/ws/a/.claude/worktrees/${failed.worktree}`,
        sessionId: 's-owner'
      })
      expect(h.jobs[0].history).toMatchObject([{ state: 'failed', sessionId: 's-owner' }])
      expect(listed(h)).toBe(true)
      expect(isListed(h.loadedAgain())).toBe(true)
    })

    it('Run now before its time leaves the job on the list, and it still runs at its time', async () => {
      const h = makeHarness([makeJob(once('10:05'))])
      h.runner.start()
      await h.runner.runNow('j1')
      h.runner.onBound('tab-1', 's-early')
      expect(listed(h)).toBe(true)
      h.runner.onPtyExit('tab-1')
      expect(listed(h)).toBe(true)
      await h.tick(at(10, 5, 10))
      expect(h.launches).toHaveLength(2)
      h.runner.onBound('tab-2', 's1')
      expect(listed(h)).toBe(false)
    })

    it('a new time brings the job back, and it stays when that time is then missed, until the late run starts a session', async () => {
      const h = await dueRunStarted()
      h.runner.onBound('tab-1', 's1')
      h.runner.onPtyExit('tab-1')
      const { id, workspacePath, name, task, permission } = h.jobs[0]
      const saved = h.runner.save({
        id,
        workspacePath,
        name,
        task,
        permission,
        ...once('10:30'),
        enabled: false
      } as CronSaveInput)
      expect(saved.ok).toBe(true)
      expect(h.jobs[0].enabled).toBe(true)
      expect(listed(h)).toBe(true)
      await h.tick(at(11, 0))
      expect(h.jobs[0].history[0]).toMatchObject({ dueAt: at(10, 30), state: 'missed' })
      expect(listed(h)).toBe(true)
      h.runner.onBound('tab-2', 's2')
      expect(listed(h)).toBe(false)
    })

    it('one-time jobs that ran before the upgrade are off the list as soon as they load, however many, and every one keeps its history', () => {
      const ran = Array.from({ length: 120 }, (_, i) =>
        makeJob({
          id: `old-${i}`,
          ...once('09:00'),
          enabled: false,
          history: [{ dueAt: at(9, 0), state: 'finished', sessionId: `s-${i}` }]
        })
      )
      const { jobs } = sanitizeCron({ version: 1, jobs: ran }, ['/ws/a'])
      expect(jobs.map((j) => j.history)).toEqual(ran.map((j) => j.history))
      expect(jobs.filter((j) => isListed([j]))).toEqual([])
    })
  })
})

describe('CronRunner — a job that runs again a while after each run ends', () => {
  const after = (minutes: number, waitFrom = T0): Partial<CronJob> => ({
    schedule: { kind: 'after', n: minutes, unit: 'minutes' },
    waitFrom
  })

  it('waits from when the last run’s tab is gone, never runs while one is open, and never writes skipped', async () => {
    const h = makeHarness([makeJob(after(30))])
    h.runner.start()
    await h.tick(at(10, 29))
    expect(h.launches).toHaveLength(0)
    await h.tick(at(10, 30))
    expect(h.launches).toHaveLength(1)
    await h.tick(at(12, 0))
    expect(h.launches).toHaveLength(1)
    expect(h.jobs[0].history).toEqual([])
    h.setClock(at(12, 10))
    h.runner.onPtyExit('tab-1')
    await h.tick(at(12, 39))
    expect(h.launches).toHaveLength(1)
    await h.tick(at(12, 40))
    expect(h.launches).toHaveLength(2)
  })

  it('a "Close it" run held open only by sessions it started starts the wait when its turn ends; a later turn of it, say one a session it started hands back, neither holds the next run nor starts the wait again, and nor does its closing', async () => {
    const h = makeHarness([makeJob({ ...after(30), autoClose: true })])
    h.flags.startedOpen = 1
    h.runner.start()
    await h.tick(at(10, 30))
    h.runner.onBound('tab-1', 's1')
    h.setClock(at(10, 40))
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    h.setClock(at(10, 50))
    h.runner.onStatus('tab-1', 'waiting', 'working')
    h.setClock(at(10, 55))
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    expect(h.notify).toHaveBeenCalledTimes(1)
    h.runner.onStatus('tab-1', 'waiting', 'working')
    await h.tick(at(11, 9))
    expect(h.launches).toHaveLength(1)
    await h.tick(at(11, 10))
    expect(h.launches).toHaveLength(2)
    h.runner.onBound('tab-2', 's2')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()

    h.flags.startedOpen = 0
    await h.fireTimers(at(11, 15))
    expect(h.closeForGood).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.jobs[0].waitFrom).toBe(at(10, 40))
  })

  it(`a "Close it" job with ${RUNS_LEFT_WAITING_AT_MOST} runs left waiting on work they left is recorded and told once, with nothing more counted or saved on later ticks, starts on the next tick once one of them ends, and is recorded and told once again when a later run makes ${RUNS_LEFT_WAITING_AT_MOST} wait once more`, async () => {
    const h = makeHarness([makeJob({ ...after(30), autoClose: true })])
    h.runner.start()
    await leaveRunsWaiting(h)
    const skips = (): HistoryLine[] => h.jobs[0].history.filter((l) => l.state === 'skipped')
    const skippedAt = (dueAt: number): HistoryLine => ({
      dueAt,
      state: 'skipped',
      count: 1,
      runsStillWaiting: RUNS_LEFT_WAITING_AT_MOST
    })
    const skipToasts = (): string[] => h.toasts.filter((t) => t.includes('skipped'))
    const skipNotes = (): unknown[] =>
      h.notify.mock.calls.filter(([, body]) => body.startsWith('Skipped'))

    await h.tick(at(10, 30))
    h.save.mockClear()
    await h.tick(at(10, 30, 20))
    await h.tick(at(10, 31))
    await h.tick(at(11, 30))
    expect(h.save).not.toHaveBeenCalled()
    expect(skips()).toEqual([skippedAt(at(10, 30))])
    expect(skipToasts()).toHaveLength(1)
    expect(skipNotes()).toHaveLength(1)
    expect(h.launches).toHaveLength(RUNS_LEFT_WAITING_AT_MOST)

    h.runner.onPtyExit('tab-1')
    await h.tick(at(11, 30, 20))
    expect(h.launches).toHaveLength(RUNS_LEFT_WAITING_AT_MOST + 1)

    const next = `tab-${RUNS_LEFT_WAITING_AT_MOST + 1}`
    h.runner.onBound(next, 'sess-next')
    h.setClock(at(11, 40))
    h.runner.onStatus(next, 'working', 'waiting')
    await flush()
    await h.tick(at(12, 10))
    await h.tick(at(12, 10, 20))
    await h.tick(at(12, 40))
    expect(skips()).toEqual([skippedAt(at(12, 10)), skippedAt(at(10, 30))])
    expect(skipToasts()).toHaveLength(2)
    expect(skipNotes()).toHaveLength(2)
    expect(h.launches).toHaveLength(RUNS_LEFT_WAITING_AT_MOST + 1)
  })

  it(`a "Close it" job whose ${RUNS_LEFT_WAITING_AT_MOST} waiting runs were already told about is recorded and told once more when one of them stops waiting, a "Run now" run starts and closes itself meanwhile, and that one then waits again`, async () => {
    const byHand = `tab-${RUNS_LEFT_WAITING_AT_MOST + 1}`
    let openSessionsOfTheFirst = 0
    const h = makeHarness([makeJob({ ...after(30), autoClose: true })], {
      parkedWork: (tabId) => (tabId === byHand ? [] : ['monitor · tail -f bot.log']),
      sessionsItStartedOpen: async (tabId) => (tabId === 'tab-1' ? openSessionsOfTheFirst : 0)
    })
    const turnOf = async (tabId: string): Promise<void> => {
      h.runner.onStatus(tabId, 'waiting', 'working')
      h.runner.onStatus(tabId, 'working', 'waiting')
      await flush()
    }
    h.runner.start()
    await leaveRunsWaiting(h)
    await h.tick(at(10, 30))
    expect(h.notify).toHaveBeenCalledTimes(1)

    h.setClock(at(10, 40))
    openSessionsOfTheFirst = 1
    await turnOf('tab-1')
    expect(await h.runner.runNow('j1')).toEqual({ ok: true })
    h.runner.onBound(byHand, 'sess-by-hand')
    await turnOf(byHand)
    expect(h.closeForGood.mock.calls.map(([tab]) => tab)).toEqual([byHand])
    openSessionsOfTheFirst = 0
    await turnOf('tab-1')

    await h.tick(at(11, 10))
    await h.tick(at(11, 10, 20))
    await h.tick(at(11, 40))
    const skipped = { state: 'skipped', count: 1, runsStillWaiting: RUNS_LEFT_WAITING_AT_MOST }
    expect(h.jobs[0].history).toEqual([
      { ...skipped, dueAt: at(11, 10) },
      expect.objectContaining({ state: 'finished', dueAt: at(10, 40), manual: true }),
      { ...skipped, dueAt: at(10, 30) }
    ])
    expect(h.toasts.filter((t) => t.includes('skipped'))).toHaveLength(2)
    expect(h.notify.mock.calls).toEqual(
      Array(2).fill(['Nightly report', `Skipped — ${RUNS_STILL_WAIT}`])
    )
    expect(h.launches).toHaveLength(RUNS_LEFT_WAITING_AT_MOST + 1)
  })

  it('a run that could not start waits the whole time again before the next try, and the next try for the same reason folds into its line', async () => {
    const h = makeHarness([makeJob(after(30))])
    h.flags.dir = false
    h.runner.start()
    await h.tick(at(10, 30))
    await h.tick(at(10, 31))
    expect(h.jobs[0].history).toEqual([
      { dueAt: at(10, 30), state: 'failed', note: 'the folder is missing: /ws/a' }
    ])
    await h.tick(at(10, 59))
    expect(h.jobs[0].history[0].count).toBeUndefined()
    await h.tick(at(11, 0))
    expect(h.jobs[0].history).toEqual([
      {
        dueAt: at(10, 30),
        state: 'failed',
        note: 'the folder is missing: /ws/a',
        count: 2,
        until: at(11, 0)
      }
    ])
    expect(h.toasts).toEqual(['⏰ Nightly report could not start: the folder is missing: /ws/a'])
  })

  it('a wait that ran out while Koloft was closed runs as soon as it is back, and is never missed', async () => {
    const h = makeHarness([makeJob(after(30, T0 - 3 * 60 * MIN))])
    h.runner.start()
    await h.tick(at(10, 0, 20))
    expect(h.launches).toHaveLength(1)
    expect(h.jobs[0].history).toEqual([])
  })

  it('with no window it is not held: it runs on the first tick once the window is back, however late, and is never missed', async () => {
    const h = makeHarness([makeJob(after(30))])
    h.flags.ready = false
    h.runner.start()
    await h.tick(at(10, 30))
    h.runner.onRendererReady()
    expect(h.launches).toHaveLength(0)
    h.flags.ready = true
    await h.tick(at(10, 50))
    expect(h.launches).toHaveLength(1)
    expect(h.jobs[0].history).toEqual([])
  })

  it('saving it or switching it on starts the wait again from that moment', async () => {
    const h = makeHarness([makeJob({ ...after(30), enabled: false })])
    h.runner.start()
    h.setClock(at(11, 0))
    h.runner.setEnabled('j1', true)
    await h.tick(at(11, 29))
    expect(h.launches).toHaveLength(0)
    h.runner.save({ ...h.jobs[0], workspacePath: '/ws/a', enabled: true })
    await h.tick(at(11, 30))
    expect(h.launches).toHaveLength(0)
    await h.tick(at(11, 59))
    expect(h.launches).toHaveLength(1)
  })

  it('a run Koloft quits on ends the moment Koloft quits', async () => {
    const h = makeHarness([makeJob(after(30))])
    await h.runner.runNow('j1')
    h.setClock(at(10, 15))
    h.runner.quitSweep()
    expect(h.jobs[0].waitFrom).toBe(at(10, 15))
  })

  it('the loader keeps when its wait started, and a job that never wrote one waits from its birthday', async () => {
    const base = { workspacePath: '/ws/a', name: 'Gap', task: 'go', permission: 'same' }
    const { jobs } = sanitizeCron(
      {
        version: 1,
        jobs: [
          {
            ...base,
            id: 'a',
            schedule: after(30).schedule,
            enabled: true,
            createdAt: T0 - 60 * MIN,
            waitFrom: T0
          },
          {
            ...base,
            id: 'b',
            schedule: after(30).schedule,
            enabled: true,
            createdAt: T0 - 60 * MIN
          }
        ]
      },
      []
    )
    const h = makeHarness(jobs)
    h.runner.start()
    await h.tick(at(10, 0, 20))
    expect(h.launches.map((l) => l.jobId)).toEqual(['b'])
  })
})

describe('CronRunner — a run whose turn stops on an error', () => {
  it('a "Close it" run that fails on an error is not closed, is not nudged, keeps its failed state across restart, and closes if a later turn succeeds', async () => {
    let failedReason: string | undefined = 'API Error: 429 rate limit'
    const h = makeHarness([makeJob({ autoClose: true })], {
      failedTurn: () => failedReason
    })
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 's1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()

    expect(h.closeForGood).not.toHaveBeenCalled()
    expect(h.runner.state().live).toEqual([
      expect.objectContaining({
        tabId: 'tab-1',
        state: 'failed',
        error: 'API Error: 429 rate limit'
      })
    ])
    expect(h.runner.whyNotClosed('tab-1')).toBeUndefined()
    expect(h.toasts.at(-1)).toBe(
      '⏰ Nightly report stopped on an error and was not closed: API Error: 429 rate limit'
    )

    h.runner.quitSweep()
    const reloaded = sanitizeCron({ version: 1, jobs: h.jobs }, ['/ws/a'])
    expect(reloaded.jobs[0].history[0]).toMatchObject({
      state: 'ended',
      liveState: 'failed',
      error: 'API Error: 429 rate limit'
    })
    const h2 = makeHarness(reloaded.jobs, { failedTurn: () => failedReason })
    h2.runner.expectReopened(['s1'])
    h2.runner.reopenedIn('s1', 'tab-2')
    await h2.fireTimers(T0 + 5 * MIN)
    expect(h2.closeForGood).not.toHaveBeenCalled()
    expect(h2.tellToCarryOn).not.toHaveBeenCalled()
    expect(h2.runner.state().live[0]).toMatchObject({
      tabId: 'tab-2',
      state: 'failed',
      error: 'API Error: 429 rate limit'
    })

    failedReason = undefined
    h2.runner.onStatus('tab-2', 'waiting', 'working')
    expect(h2.runner.state().live[0]).toMatchObject({ tabId: 'tab-2', state: 'running' })
    expect(h2.runner.state().live[0].error).toBeUndefined()
    h2.runner.onStatus('tab-2', 'working', 'waiting')
    await flush()
    expect(h2.closeForGood).toHaveBeenCalledTimes(1)
  })

  it('a late onTurnFailed aborts an in-flight auto-close check instead of closing the run as finished', async () => {
    let resolveLeft!: (left: string[]) => void
    const h = makeHarness([makeJob({ autoClose: true })], {
      whatIsLeft: () => new Promise<string[]>((r) => (resolveLeft = r))
    })
    await h.runner.runNow('j1')
    h.runner.onBound('tab-1', 's1')
    h.runner.onStatus('tab-1', 'working', 'waiting')
    await flush()
    h.runner.onTurnFailed('tab-1', 'stream disconnected')
    resolveLeft([])
    await flush()
    expect(h.closeForGood).not.toHaveBeenCalled()
    expect(h.runner.state().live[0]).toMatchObject({
      tabId: 'tab-1',
      state: 'failed',
      error: 'stream disconnected'
    })
  })

  it.each<{ turn: string; outcome: CarryOn }>([
    { turn: 'carry-on turn', outcome: 'told' },
    { turn: 'turn that ran on in an agent the restart did not stop', outcome: 'outlived' }
  ])(
    'after a restart, a "Close it" $turn that fails before tellToCarryOn resolves becomes failed instead of closing as finished',
    async ({ outcome }) => {
      let finishCarryOn!: (outcome: CarryOn) => void
      let failedReason: string | undefined
      const h = makeHarness([makeJob({ autoClose: true })])
      await h.runner.runNow('j1')
      h.runner.onBound('tab-1', 's1')
      h.runner.quitSweep()
      const reloaded = sanitizeCron({ version: 1, jobs: h.jobs }, ['/ws/a'])

      const h2 = makeHarness(reloaded.jobs, {
        tellToCarryOn: () => new Promise((r) => (finishCarryOn = r)),
        turnUnderWay: () => false,
        failedTurn: () => failedReason
      })
      h2.runner.expectReopened(['s1'])
      h2.runner.reopenedIn('s1', 'tab-2')
      failedReason = 'API Error: 429 rate limit'
      h2.runner.onStatus('tab-2', 'working', 'waiting')
      finishCarryOn(outcome)
      await flush()
      await h2.fireTimers(T0 + 5 * MIN)

      expect(h2.closeForGood).not.toHaveBeenCalled()
      expect(h2.runner.state().live[0]).toMatchObject({
        tabId: 'tab-2',
        state: 'failed',
        error: 'API Error: 429 rate limit'
      })
    }
  )
})

describe('CronRunner — Inbox cards', () => {
  it('posts a High card with zero action buttons for each of the 5 scheduled fail reasons, adding an accounts settings link only for no-account', async () => {
    const cases: {
      name: string
      job?: Partial<CronJob>
      over?: Partial<RunnerDeps>
      flags?: Partial<{ dir: boolean; account: boolean }>
      launchFails?: boolean
      expectedText: string
      expectAccountLink: boolean
      expectMachine?: string
    }[] = [
      {
        name: 'folder-missing',
        flags: { dir: false },
        expectedText: 'the folder is missing: /ws/a',
        expectAccountLink: false
      },
      {
        name: 'unsupported-agent',
        job: { backend: 'retired-agent' as BackendId },
        expectedText: AGENT_NO_LONGER_SUPPORTED_NOTE,
        expectAccountLink: false
      },
      {
        name: 'turned-off',
        over: { turnedOff: () => 'Claude is turned off in Settings ▸ Sessions' },
        expectedText: 'Claude is turned off in Settings ▸ Sessions',
        expectAccountLink: false
      },
      {
        name: 'no-account',
        flags: { account: false },
        expectedText: ACCOUNT_CHECK_REASON,
        expectAccountLink: true
      },
      {
        name: 'launch-failed-remote',
        job: { workspacePath: 'ssh://buildbox/srv/app' },
        launchFails: true,
        expectedText: 'Claude exited before it started',
        expectAccountLink: false,
        expectMachine: 'buildbox'
      }
    ]

    for (const c of cases) {
      const h = makeHarness(
        [makeJob({ schedule: { kind: 'every', n: 10, unit: 'minutes' }, ...c.job })],
        { bootTime: T0 + 6 * MIN, ...c.over }
      )
      if (c.flags?.dir === false) h.flags.dir = false
      if (c.flags?.account === false) h.flags.account = false
      if (c.launchFails) h.launch.mockImplementationOnce(() => ({ ok: false }))
      h.runner.start()
      await h.tick(T0 + 10 * MIN)

      const cards = h.inbox.all()
      expect(cards, c.name).toHaveLength(1)
      expect(cards[0], c.name).toMatchObject({
        source: 'scheduled-tasks',
        sourceName: 'Scheduled tasks',
        key: `failed:j1:${T0 + 10 * MIN}`,
        level: 'high',
        state: 'needs-you',
        title: 'Scheduled task “Nightly report” could not start',
        actions: [],
        where: c.expectMachine ? { workspace: 'app', machine: c.expectMachine } : { workspace: 'a' }
      })
      expect(cards[0].blocks).toEqual([{ type: 'text', text: c.expectedText }])
      expect(cards[0].links).toEqual(
        c.expectAccountLink
          ? [{ label: 'Open account settings', to: { type: 'settings', pane: 'accounts' } }]
          : []
      )
      expect(h.highNotices, c.name).toHaveLength(1)
    }
  })

  it('posts a High card on scheduled bind deadline without calling d.notify, and on closeOut while launching', async () => {
    const h = makeHarness([makeJob({ schedule: { kind: 'every', n: 10, unit: 'minutes' } })], {
      bootTime: T0 + 6 * MIN,
      bindDeadlineMs: 5 * SEC,
      trusted: () => false
    })
    h.runner.start()
    await h.tick(T0 + 10 * MIN)
    expect(h.inbox.all()).toHaveLength(0)

    await h.fireTimers(T0 + 10 * MIN + 5 * SEC)
    expect(h.notify).not.toHaveBeenCalled()
    expect(h.toasts.at(-1)).toBe(
      '⏰ Nightly report could not start: Claude did not start within 5 seconds'
    )
    expect(h.inbox.all()).toHaveLength(1)
    expect(h.inbox.all()[0]).toMatchObject({
      key: `failed:j1:${T0 + 10 * MIN}`,
      level: 'high',
      state: 'needs-you'
    })
    expect(h.inbox.all()[0].blocks[0]).toEqual({
      type: 'text',
      text: 'Claude did not start within 5 seconds — Koloft cannot see that Claude trusts this folder; start one session here first'
    })

    h.inbox.dismiss(h.inbox.all()[0].id)
    await h.tick(T0 + 20 * MIN)
    h.runner.onPtyExit('tab-2')
    const open = h.inbox.all().filter((c) => c.state === 'needs-you')
    expect(open).toHaveLength(1)
    expect(open[0]).toMatchObject({
      key: `failed:j1:${T0 + 20 * MIN}`,
      level: 'high',
      blocks: [{ type: 'text', text: 'Claude exited before it started' }]
    })
  })

  it('never posts a card for manual runNow failures (fail, bind deadline, or exit while launching)', async () => {
    const h = makeHarness([makeJob()], { bindDeadlineMs: 5 * SEC })
    h.flags.dir = false
    await h.runner.runNow('j1')
    expect(h.inbox.all()).toHaveLength(0)

    h.flags.dir = true
    await h.runner.runNow('j1')
    await h.fireTimers(T0 + 5 * SEC)
    expect(h.inbox.all()).toHaveLength(0)

    await h.runner.runNow('j1')
    h.runner.onPtyExit('tab-2')
    expect(h.inbox.all()).toHaveLength(0)
  })

  it('puts up no card for missed or skipped times', async () => {
    const h = makeHarness(
      [makeJob({ schedule: { kind: 'every', n: 10, unit: 'minutes' }, autoClose: true })],
      { bootTime: T0 + 6 * MIN }
    )
    h.runner.start()
    await h.tick(T0 + 26 * MIN)
    h.runner.onBound('tab-1', 's1')
    await h.tick(T0 + 30 * MIN)
    await h.tick(T0 + 40 * MIN)
    h.flags.parked = ['waiting']
    for (let i = 0; i < RUNS_LEFT_WAITING_AT_MOST; i++) {
      h.runner.onStatus(`tab-${i + 1}`, 'working', 'waiting')
      await flush()
      if (i < RUNS_LEFT_WAITING_AT_MOST - 1) {
        await h.tick(T0 + (50 + i * 10) * MIN)
        h.runner.onBound(`tab-${i + 2}`, `s${i + 2}`)
      }
    }
    await h.tick(T0 + 70 * MIN)
    expect(h.jobs[0].history.map((l) => l.state)).toEqual(['skipped', 'skipped', 'missed'])
    expect(h.inbox.all()).toEqual([])
  })

  it('a missed card an older Koloft put up leaves once a run of its job starts, or the job is turned off', async () => {
    const cases: { status: string; act: (h: ReturnType<typeof makeHarness>) => void }[] = [
      { status: 'Started', act: (h) => h.runner.onBound('tab-1', 's1') },
      { status: 'Task turned off', act: (h) => h.runner.setEnabled('j1', false) }
    ]
    for (const { status, act } of cases) {
      const h = makeHarness([makeJob()])
      h.inbox.register({ id: 'scheduled-tasks', name: 'Scheduled tasks' }).post({
        key: `missed:j1:${at(10, 0, 0, -1)}`,
        title: 'Missed scheduled task “Nightly report”',
        level: 'normal',
        happenedAt: at(10, 0, 0, -1),
        where: { workspace: 'a' },
        blocks: [{ type: 'text', text: 'Missed at 10:00 while Koloft was closed or asleep.' }],
        actions: [],
        links: []
      })
      h.runner.start()
      await h.tick(at(10, 0, 20))
      expect(h.inbox.all(), status).toMatchObject([{ state: 'needs-you' }])
      act(h)
      expect(h.inbox.all(), status).toMatchObject([
        { state: 'closed', outcome: 'withdrawn', status }
      ])
    }
  })

  it('merges consecutive failures in place without re-notifying High, mints a fresh key after Dismiss, and survives restart, as the History line they fold into does', async () => {
    const h = makeHarness([makeJob({ schedule: { kind: 'every', n: 10, unit: 'minutes' } })], {
      bootTime: T0 + 6 * MIN
    })
    h.flags.account = false
    h.runner.start()

    await h.tick(T0 + 10 * MIN)
    expect(h.inbox.all()).toHaveLength(1)
    expect(h.inbox.all()[0].key).toBe(`failed:j1:${T0 + 10 * MIN}`)
    expect(h.highNotices).toHaveLength(1)

    await h.tick(T0 + 20 * MIN)
    expect(h.inbox.all()).toHaveLength(1)
    expect(h.inbox.all()[0].key).toBe(`failed:j1:${T0 + 10 * MIN}`)
    expect(h.inbox.all()[0].blocks).toEqual([
      { type: 'text', text: `Failed 2 times in a row: ${ACCOUNT_CHECK_REASON}.` }
    ])
    expect(h.highNotices).toHaveLength(1)
    expect(h.jobs[0].history).toEqual([
      {
        dueAt: T0 + 10 * MIN,
        state: 'failed',
        note: ACCOUNT_CHECK_REASON,
        count: 2,
        until: T0 + 20 * MIN
      }
    ])
    expect(h.toasts).toEqual([`⏰ Nightly report could not start: ${ACCOUNT_CHECK_REASON}`])

    let restartedClock = T0 + 26 * MIN
    const restoredNotices: HighCardNotice[] = []
    const restoredInbox = new Inbox(
      {
        now: () => restartedClock,
        startSession: async () => ({ ok: true, sessionRef: 's-new', title: 'New' }),
        notifyHighCard: (notice) => restoredNotices.push(notice),
        changed: () => {}
      },
      h.inbox.savedState()
    )
    const reloaded = sanitizeCron({ version: 1, jobs: h.jobs }, ['/ws/a'])
    const h2 = makeHarness(reloaded.jobs, {
      bootTime: T0 + 26 * MIN,
      inbox: restoredInbox
    })
    h2.setClock(restartedClock)
    h2.flags.account = false
    h2.runner.start()
    restartedClock = T0 + 30 * MIN
    await h2.tick(T0 + 30 * MIN)

    const openAfterRestart = restoredInbox.all().filter((c) => c.state === 'needs-you')
    expect(openAfterRestart).toHaveLength(1)
    expect(openAfterRestart[0].key).toBe(`failed:j1:${T0 + 10 * MIN}`)
    expect(openAfterRestart[0].blocks).toEqual([
      { type: 'text', text: `Failed 3 times in a row: ${ACCOUNT_CHECK_REASON}.` }
    ])
    expect(restoredNotices).toHaveLength(0)
    expect(h2.jobs[0].history).toEqual([
      {
        dueAt: T0 + 10 * MIN,
        state: 'failed',
        note: ACCOUNT_CHECK_REASON,
        count: 3,
        until: T0 + 30 * MIN
      }
    ])
    expect(h2.toasts).toEqual([])

    restoredInbox.dismiss(openAfterRestart[0].id)
    restartedClock = T0 + 40 * MIN
    await h2.tick(T0 + 40 * MIN)

    const afterDismiss = restoredInbox.all().filter((c) => c.state === 'needs-you')
    expect(afterDismiss).toHaveLength(1)
    expect(afterDismiss[0].key).toBe(`failed:j1:${T0 + 40 * MIN}`)
    expect(afterDismiss[0].blocks).toEqual([{ type: 'text', text: ACCOUNT_CHECK_REASON }])
    expect(restoredNotices).toHaveLength(1)
  })

  it('after Dismiss the next refusal starts a new History line with its own toast, and the card it posts keeps its own count through a restart', async () => {
    const h = makeHarness([makeJob({ schedule: { kind: 'every', n: 10, unit: 'minutes' } })], {
      bootTime: T0 + 6 * MIN
    })
    h.flags.account = false
    h.runner.start()
    await h.tick(T0 + 10 * MIN)
    await h.tick(T0 + 20 * MIN)
    h.inbox.dismiss(h.inbox.all()[0].id)
    await h.tick(T0 + 30 * MIN)
    await h.tick(T0 + 40 * MIN)
    const beforeRestart = h.inbox.all().filter((c) => c.state === 'needs-you')
    expect(beforeRestart).toHaveLength(1)
    expect(beforeRestart[0].key).toBe(`failed:j1:${T0 + 30 * MIN}`)
    expect(beforeRestart[0].blocks).toEqual([
      { type: 'text', text: `Failed 2 times in a row: ${ACCOUNT_CHECK_REASON}.` }
    ])
    expect(h.jobs[0].history).toEqual([
      {
        dueAt: T0 + 30 * MIN,
        state: 'failed',
        note: ACCOUNT_CHECK_REASON,
        count: 2,
        until: T0 + 40 * MIN
      },
      {
        dueAt: T0 + 10 * MIN,
        state: 'failed',
        note: ACCOUNT_CHECK_REASON,
        count: 2,
        until: T0 + 20 * MIN
      }
    ])
    expect(h.toasts).toEqual(
      Array(2).fill(`⏰ Nightly report could not start: ${ACCOUNT_CHECK_REASON}`)
    )

    let restartedClock = T0 + 46 * MIN
    const restoredInbox = new Inbox(
      {
        now: () => restartedClock,
        startSession: async () => ({ ok: true, sessionRef: 's-new', title: 'New' }),
        notifyHighCard: () => {},
        changed: () => {}
      },
      h.inbox.savedState()
    )
    const reloaded = sanitizeCron({ version: 1, jobs: h.jobs }, ['/ws/a'])
    const h2 = makeHarness(reloaded.jobs, {
      bootTime: T0 + 46 * MIN,
      inbox: restoredInbox
    })
    h2.setClock(restartedClock)
    h2.flags.account = false
    h2.runner.start()
    restartedClock = T0 + 50 * MIN
    await h2.tick(T0 + 50 * MIN)

    const afterRestart = restoredInbox.all().filter((c) => c.state === 'needs-you')
    expect(afterRestart).toHaveLength(1)
    expect(afterRestart[0].key).toBe(`failed:j1:${T0 + 30 * MIN}`)
    expect(afterRestart[0].blocks).toEqual([
      { type: 'text', text: `Failed 3 times in a row: ${ACCOUNT_CHECK_REASON}.` }
    ])
  })

  it('never withdraws cards on launch, and withdraws them on onBound, setEnabled(false), delete, and removeWorkspace', async () => {
    const h = makeHarness([makeJob({ schedule: { kind: 'every', n: 10, unit: 'minutes' } })], {
      bootTime: T0 + 6 * MIN
    })
    h.flags.account = false
    h.runner.start()
    await h.tick(T0 + 10 * MIN)
    expect(h.inbox.all().filter((c) => c.state === 'needs-you')).toHaveLength(1)

    h.flags.account = true
    await h.tick(T0 + 20 * MIN)
    expect(h.launches).toHaveLength(1)
    expect(h.inbox.all().filter((c) => c.state === 'needs-you')).toHaveLength(1)

    h.runner.onBound('tab-1', 's1')
    expect(h.inbox.all().filter((c) => c.state === 'needs-you')).toHaveLength(0)
    expect(h.inbox.all()[0]).toMatchObject({
      state: 'closed',
      outcome: 'withdrawn',
      status: 'Started'
    })

    const withdrawCases: { label: string; act: (runner: CronRunner) => void; status: string }[] = [
      {
        label: 'setEnabled(false)',
        act: (r) => r.setEnabled('j1', false),
        status: 'Task turned off'
      },
      { label: 'delete', act: (r) => r.delete('j1'), status: 'Task deleted' },
      {
        label: 'removeWorkspace',
        act: (r) => r.removeWorkspace('/ws/a'),
        status: 'Workspace removed'
      }
    ]

    for (const c of withdrawCases) {
      const hCase = makeHarness(
        [makeJob({ schedule: { kind: 'every', n: 10, unit: 'minutes' } })],
        { bootTime: T0 + 6 * MIN }
      )
      hCase.flags.dir = false
      hCase.runner.start()
      await hCase.tick(T0 + 10 * MIN)
      expect(
        hCase.inbox.all().filter((card) => card.state === 'needs-you'),
        c.label
      ).toHaveLength(1)
      c.act(hCase.runner)
      expect(
        hCase.inbox.all().filter((card) => card.state === 'needs-you'),
        c.label
      ).toHaveLength(0)
      expect(hCase.inbox.all()[0], c.label).toMatchObject({
        state: 'closed',
        outcome: 'withdrawn',
        status: c.status
      })
    }
  })

  it('does not post a ghost High card when an async bind-deadline trust check finishes after the task was disabled, deleted, or superseded by a bound run', async () => {
    const cases: {
      name: string
      settleBeforeTrust: (h: ReturnType<typeof makeHarness>) => Promise<void> | void
    }[] = [
      { name: 'disabled', settleBeforeTrust: (h) => h.runner.setEnabled('j1', false) },
      { name: 'deleted', settleBeforeTrust: (h) => h.runner.delete('j1') },
      {
        name: 'superseded-by-bound',
        settleBeforeTrust: async (h) => {
          await h.runner.runNow('j1')
          h.runner.onBound('tab-2', 's2')
        }
      }
    ]
    for (const c of cases) {
      let resolveTrust!: (trusted: boolean) => void
      const h = makeHarness([makeJob({ schedule: { kind: 'every', n: 10, unit: 'minutes' } })], {
        bootTime: T0 + 6 * MIN,
        bindDeadlineMs: 5 * SEC,
        trusted: () => new Promise<boolean>((r) => (resolveTrust = r))
      })
      h.runner.start()
      await h.tick(T0 + 10 * MIN)
      await h.fireTimers(T0 + 10 * MIN + 5 * SEC)
      await c.settleBeforeTrust(h)
      await flush()
      resolveTrust(false)
      await flush()
      expect(
        h.inbox.all().filter((card) => card.state === 'needs-you'),
        c.name
      ).toHaveLength(0)
    }
  })
})

describe('CronRunner — a run whose model no account can run', () => {
  const EVERY_TEN_MINUTES = { schedule: { kind: 'every', n: 10, unit: 'minutes' } } as const

  const refusedBy = (refused: LaunchNotice) => vi.fn((): LaunchResult => ({ ok: false, refused }))

  const LAYERS: LaunchNotice[] = [
    {
      text: 'No Codex account has Sol (set in: this task)',
      opens: { at: 'task', workspace: '/ws/a', jobId: 'j1' }
    },
    {
      text: 'No Codex account has Sol (set in: workspace a)',
      opens: { at: 'workspace', workspace: '/ws/a', backend: 'codex' }
    },
    {
      text: 'No Codex account has Sol (set in: Koloft settings)',
      opens: { at: 'koloft', backend: 'codex' }
    }
  ]

  it.each(LAYERS)(
    'writes the real reason in place of "exited before it started", in its history and on its card, with a Pick again link to the layer that set the model ($opens.at)',
    async (refused) => {
      const h = makeHarness([makeJob({ backend: 'codex', ...EVERY_TEN_MINUTES })], {
        bootTime: T0 + 6 * MIN,
        launch: refusedBy(refused)
      })
      h.runner.start()
      await h.tick(T0 + 10 * MIN)

      expect(h.jobs[0].history[0]).toMatchObject({ state: 'failed', note: refused.text })
      const cards = h.inbox.all()
      expect(cards).toHaveLength(1)
      expect(cards[0]).toMatchObject({
        title: 'Scheduled task “Nightly report” could not start',
        level: 'high',
        actions: []
      })
      expect(cards[0].blocks).toEqual([{ type: 'text', text: refused.text }])
      expect(cards[0].links).toEqual([
        { label: 'Pick again', to: { type: 'model-setting', setting: refused.opens } }
      ])
      expect(JSON.stringify(cards[0])).not.toContain('exited before it started')
    }
  )

  it('links the card to the account settings when the accounts’ model lists could not be read', async () => {
    const refused: LaunchNotice = {
      text: 'Couldn’t read the Codex accounts’ model lists, so Koloft can’t tell which Sol to run',
      opens: { at: 'accounts' }
    }
    const h = makeHarness([makeJob({ backend: 'codex', ...EVERY_TEN_MINUTES })], {
      bootTime: T0 + 6 * MIN,
      launch: refusedBy(refused)
    })
    h.runner.start()
    await h.tick(T0 + 10 * MIN)

    expect(h.jobs[0].history[0]).toMatchObject({ state: 'failed', note: refused.text })
    expect(h.inbox.all()[0].links).toEqual([
      { label: 'Open account settings', to: { type: 'settings', pane: 'accounts' } }
    ])
  })

  it('merges failures in a row into one card that keeps its reason and its Pick again link', async () => {
    const refused = LAYERS[0]
    const h = makeHarness([makeJob({ backend: 'codex', ...EVERY_TEN_MINUTES })], {
      bootTime: T0 + 6 * MIN,
      launch: refusedBy(refused)
    })
    h.runner.start()
    await h.tick(T0 + 10 * MIN)
    await h.tick(T0 + 20 * MIN)

    const open = h.inbox.all().filter((c) => c.state === 'needs-you')
    expect(open).toHaveLength(1)
    expect(open[0].key).toBe(`failed:j1:${T0 + 10 * MIN}`)
    expect(open[0].blocks).toEqual([
      { type: 'text', text: `Failed 2 times in a row: ${refused.text}.` }
    ])
    expect(open[0].links).toEqual([
      { label: 'Pick again', to: { type: 'model-setting', setting: refused.opens } }
    ])
    expect(h.highNotices).toHaveLength(1)
  })

  it('#1357: the same model refusal at every due folds into one History line with its count and time range and toasts once, while its card counts every one; each Run now refused for it still gets its own line and its own notice', async () => {
    const refused = LAYERS[0]
    const h = makeHarness([makeJob({ backend: 'codex', ...EVERY_TEN_MINUTES })], {
      bootTime: T0 + 6 * MIN,
      launch: refusedBy(refused)
    })
    h.runner.start()
    await h.tick(T0 + 10 * MIN)
    await h.tick(T0 + 20 * MIN)
    await h.tick(T0 + 30 * MIN)

    const folded = {
      dueAt: T0 + 10 * MIN,
      state: 'failed',
      note: refused.text,
      count: 3,
      until: T0 + 30 * MIN
    }
    expect(h.jobs[0].history).toEqual([folded])
    expect(histText(h.jobs[0].history[0])).toBe(`Could not start 3 times — ${refused.text}`)
    expect(histWhen(h.jobs[0].history[0], new Date(T0 + 31 * MIN))).toBe(
      'today 10:10 → today 10:30'
    )
    expect(h.toasts).toEqual([`⏰ Nightly report could not start: ${refused.text}`])
    const open = (): ReturnType<Inbox['all']> =>
      h.inbox.all().filter((c) => c.state === 'needs-you')
    expect(open()).toHaveLength(1)
    expect(open()[0].blocks).toEqual([
      { type: 'text', text: `Failed 3 times in a row: ${refused.text}.` }
    ])
    expect(h.highNotices).toHaveLength(1)

    h.setClock(T0 + 31 * MIN)
    expect(await h.runner.runNow('j1')).toEqual({ ok: false, reason: 'model', why: refused.text })
    h.setClock(T0 + 32 * MIN)
    expect(await h.runner.runNow('j1')).toEqual({ ok: false, reason: 'model', why: refused.text })

    expect(h.jobs[0].history).toEqual([
      { dueAt: T0 + 32 * MIN, state: 'failed', note: refused.text, manual: true },
      { dueAt: T0 + 31 * MIN, state: 'failed', note: refused.text, manual: true },
      folded
    ])
    expect(h.notices).toEqual([
      { text: expect.stringContaining(refused.text), opens: refused.opens },
      { text: expect.stringContaining(refused.text), opens: refused.opens }
    ])
    expect(h.toasts).toHaveLength(1)
    expect(open()[0].blocks).toEqual([
      { type: 'text', text: `Failed 3 times in a row: ${refused.text}.` }
    ])
  })

  it('shows a run started by hand as a notice that opens the setting, not as a toast, posts no card, and gives the caller the real reason', async () => {
    const refused = LAYERS[1]
    const h = makeHarness([makeJob({ backend: 'codex' })], { launch: refusedBy(refused) })

    expect(await h.runner.runNow('j1')).toEqual({ ok: false, reason: 'model', why: refused.text })
    expect(h.jobs[0].history[0]).toEqual({
      dueAt: T0,
      state: 'failed',
      note: refused.text,
      manual: true
    })
    expect(h.notices).toEqual([
      { text: expect.stringContaining(refused.text), opens: refused.opens }
    ])
    expect(h.toasts.filter((t) => t.includes(refused.text))).toEqual([])
    expect(h.inbox.all()).toHaveLength(0)
  })
})
