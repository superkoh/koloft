import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import path from 'path'

const home = await vi.hoisted(async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  return (process.env.HOME = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-bg-copies-')))
})

vi.mock('electron', () => ({ app: { getPath: () => home } }))

import { PLAN_READY, type InBackground } from '@shared/types'
import type { SessionEvent } from '@shared/sessionEvent'
import {
  BackgroundCopies,
  settingsFilesNamedByJobs
} from '../../src/agents/claude/main/backgroundCopies'
import {
  FOR_KOLOFTS_COPY,
  WITH_THE_INTERRUPT_HOOK
} from '../../src/agents/claude/shared/interruptHookSettings'
import { processStartUtc } from '../../src/agents/claude/main/claudeSessionRegistry'
import { claudeHeartbeat } from '../../src/agents/claude/main/machineTmp'
import { setupHooks } from '../../src/plugins/sessions/main/hooks'
import { envOutsideATab } from './helpers/envOutsideATab'

const WINDOW = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
const COPY = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb'
const COPY_AFTER_CLEAR = 'cccccccc-3333-4333-8333-cccccccccccc'
const OTHER = 'dddddddd-4444-4444-8444-dddddddddddd'
const JOB = '1a2b3c4d'
const OTHER_JOB = '5e6f7a8b'
const TAB = 'pty-copy'
const ANOTHER_WINDOW = 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee'
const TASK = 'ffffffff-6666-4666-8666-ffffffffffff'
const TAB_OF_THE_WINDOW = 'pty-window'
const TAB_OF_THE_OTHER_WINDOW = 'pty-other-window'
const MACHINE = 'devbox'
const A_START_THE_PID_NEVER_HAD = 'Mon Sep 21 08:00:00 2026'

const claudeFile = (...parts: string[]): string => path.join(home, '.claude', ...parts)
const processes: ChildProcess[] = []

function aProcess(): number {
  const child = spawn('sleep', ['120'], { stdio: 'ignore' })
  processes.push(child)
  return child.pid!
}

afterEach(() => {
  for (const child of processes.splice(0)) child.kill('SIGKILL')
  fs.rmSync(claudeFile(), { recursive: true, force: true })
})

afterAll(() => fs.rmSync(home, { recursive: true, force: true }))

// CC§5
const itsFlags = (settings: string): object => ({
  interactiveLineage: true,
  respawnFlags: ['--permission-mode', 'default', '--settings', settings]
})
const TYPED_AT = '2026-09-21T08:00:00.123Z'
const typedIn = (tabId: string, suffix = '.json', intent = 'run the tests'): object => ({
  template: 'claude',
  originCwd: '/repo',
  createdAt: TYPED_AT,
  intent,
  ...itsFlags(`/hooks/${tabId}${suffix}`)
})
const MOVED = {
  template: 'bg',
  movedFromSessionId: WINDOW,
  ...itsFlags(`/hooks/${TAB_OF_THE_WINDOW}.json`)
}
const MOVED_AFTER_IT_ENTERED_A_WORKTREE = { ...MOVED, originCwd: '/repo' }
const FORKED = { template: 'bg', forkParentSessionId: WINDOW }
const AN_UNUSED_SPARE_HAS_NO_JOB_FILE = null

interface Job {
  pid: number
  procStart: string
  jobId: string
  sessionId: string
  kind: string
  status?: string
  from: object | null
  spare?: boolean
  name?: string
  needs?: string
  promptedAt?: number
  statusUpdatedAt?: number
}

function writeJob(job: Job): void {
  const { from, needs, ...entry } = job
  fs.mkdirSync(claudeFile('sessions'), { recursive: true })
  fs.mkdirSync(claudeFile('jobs', job.jobId), { recursive: true })
  if (from)
    fs.writeFileSync(
      claudeFile('jobs', job.jobId, 'state.json'),
      JSON.stringify({ state: 'running', ...from, needs }, null, 2)
    )
  fs.writeFileSync(
    claudeFile('sessions', `${job.pid}.json`),
    JSON.stringify({ cwd: '/repo', name: '⑂ try it', ...entry })
  )
}

async function aCopy(more: Partial<Job> = {}): Promise<Job> {
  const pid = more.pid ?? aProcess()
  const job = {
    pid,
    procStart: (await processStartUtc(pid))!,
    jobId: JOB,
    sessionId: COPY,
    kind: 'bg',
    status: 'busy',
    from: FORKED,
    ...more
  }
  writeJob(job)
  return job
}

const stopped = (job: Job): void => fs.rmSync(claudeFile('sessions', `${job.pid}.json`))

function koloft() {
  const listed = new Set([WINDOW, ANOTHER_WINDOW])
  const sessionIn = new Map([
    [TAB_OF_THE_WINDOW, WINDOW],
    [TAB_OF_THE_OTHER_WINDOW, ANOTHER_WINDOW]
  ])
  const sessionInTab = vi.fn((tabId: string, _when: number) => sessionIn.get(tabId))
  const joinedJobs = new Set<string>()
  const tabs = new Map<string, string>()
  const told: [string, SessionEvent][] = []
  const adopted = new Set<string>()
  const startedOver = vi.fn((tabId: string, sessionId: string) => {
    for (const [session, tab] of tabs) if (tab === tabId) tabs.delete(session)
    tabs.set(sessionId, tabId)
  })
  const worksIn = vi.fn()
  const restsIn = vi.fn()
  const changed = vi.fn()
  const copies = new BackgroundCopies({
    parentsFile: () => claudeFile('koloft-parents.json'),
    sessionInTab,
    mayShow: (sessionId, parentId) => listed.has(sessionId) || listed.has(parentId),
    joined: (jobId) => joinedJobs.has(jobId),
    adopt: (ids) => ids.forEach((id) => adopted.add(id)),
    tabOf: (sessionId) => tabs.get(sessionId),
    titleOf: (sessionId) => (sessionId === TASK ? undefined : '⑂ try it'),
    tell: (tabId, event) => told.push([tabId, event]),
    worksIn,
    restsIn,
    startedOver,
    changed
  })
  return {
    copies,
    listed,
    sessionIn,
    sessionInTab,
    joinedJobs,
    tabs,
    told,
    adopted,
    startedOver,
    worksIn,
    restsIn,
    changed
  }
}

const machineReports = (): string[] =>
  execFileSync('/bin/sh', ['-c', claudeHeartbeat.shell], {
    env: { ...envOutsideATab(), HOME: home },
    encoding: 'utf8'
  })
    .split('\n')
    .filter((line) => claudeHeartbeat.linesStartWith.some((start) => line.startsWith(start)))

const PLACES = {
  'on this computer': (copies: BackgroundCopies) => copies.lookHere(),
  'on a machine over SSH, from what its regular report prints there': async (
    copies: BackgroundCopies
  ) => copies.heardFromMachine(MACHINE, machineReports())
}

describe.each(Object.entries(PLACES))('the copies /fork made that still run, %s', (_, look) => {
  it('are each shown under the session they came from; a conversation moved to the background with ← or /background, also after it entered a worktree, a tab of its own, one whose process is gone or is another program by now, and a copy of a session Koloft does not list are not; the tab a conversation was moved in is known', async () => {
    await aCopy()
    await aCopy({ jobId: 'b0', sessionId: 'moved-with-the-arrow', from: MOVED })
    await aCopy({
      jobId: 'b5',
      sessionId: 'moved-from-a-worktree',
      from: MOVED_AFTER_IT_ENTERED_A_WORKTREE
    })
    await aCopy({ jobId: 'b1', sessionId: 'in-a-window', kind: 'interactive' })
    await aCopy({ jobId: 'b2', sessionId: 'pid-reused', procStart: A_START_THE_PID_NEVER_HAD })
    await aCopy({ jobId: 'b3', sessionId: 'not-from-koloft', from: { forkParentSessionId: OTHER } })
    const dead = spawn('true')
    await new Promise((gone) => dead.on('exit', gone))
    await aCopy({ jobId: 'b4', sessionId: 'killed', pid: dead.pid, procStart: 'x' })
    const { copies, adopted } = koloft()

    await look(copies)

    expect([...adopted]).toEqual([COPY])
    expect(copies.rowOf(COPY)).toEqual({ parentId: WINDOW, inBackground: { status: 'working' } })
    const moved = ['moved-with-the-arrow', 'moved-from-a-worktree']
    for (const id of [...moved, 'in-a-window', 'pid-reused', 'killed'])
      expect(copies.rowOf(id)).toEqual({})
    for (const id of moved) expect(copies.tabItMovedIn(id)).toBe(TAB_OF_THE_WINDOW)
    expect(copies.tabItMovedIn(COPY)).toBeUndefined()
    expect(copies.rowOf('not-from-koloft')).toEqual({})
  })

  it('a task typed in the list ← opens, also one for an agent by name, is shown under the session the tab it was typed in held at that moment, with two tabs open in one folder, and under the copy or task a tab shows when it was typed there; the spare process it runs in is shown only once it has begun the task, never as a finished turn, and its first question is told with the words typed, a long prompt cut like a row’s title; a task started outside Koloft, or typed in a tab Koloft does not know, is never shown', async () => {
    const spare = await aCopy({
      sessionId: TASK,
      status: 'idle',
      from: AN_UNUSED_SPARE_HAS_NO_JOB_FILE,
      spare: true,
      name: JOB
    })
    const taskOf = (jobId: string, sessionId: string, from: object): Promise<Job> =>
      aCopy({ jobId, sessionId, from })
    await taskOf('c1', 'in-the-other-tab', {
      ...typedIn(TAB_OF_THE_OTHER_WINDOW),
      template: 'helperx'
    })
    await taskOf('c2', 'claude --bg', { template: 'bg', respawnFlags: [] })
    await taskOf('c3', 'in-a-plain-list', {
      template: 'claude',
      originCwd: '/repo',
      interactiveLineage: true,
      respawnFlags: ['--agent', 'claude']
    })
    await taskOf('c4', 'with-the-owners-own-settings', typedIn('settings'))
    const { copies, sessionIn, sessionInTab, adopted, listed, told } = koloft()

    await look(copies)
    expect([...adopted]).toEqual(['in-the-other-tab'])
    expect(sessionInTab).toHaveBeenCalledWith(TAB_OF_THE_OTHER_WINDOW, Date.parse(TYPED_AT))
    expect(copies.rowOf(TASK)).toEqual({})
    expect(copies.rowOf('in-the-other-tab').parentId).toBe(ANOTHER_WINDOW)

    const itsFirst60Characters = 'Run the whole test suite and tell me which of the cases fail'
    const took = typedIn(
      TAB_OF_THE_WINDOW,
      WITH_THE_INTERRUPT_HOOK,
      `${itsFirst60Characters}, then fix them one by one`
    )
    writeJob({ ...spare, from: took })
    await look(copies)
    expect(copies.rowOf(TASK)).toEqual({})

    writeJob({
      ...spare,
      spare: undefined,
      status: 'waiting',
      needs: 'approve Bash: ls',
      from: took
    })
    await look(copies)
    expect(copies.rowOf(TASK)).toEqual({
      parentId: WINDOW,
      inBackground: { status: 'approval', asks: 'Bash: ls' }
    })
    expect(told.filter(([sessionId]) => sessionId === TASK)).toEqual([
      [
        TASK,
        {
          type: 'unseen-turn',
          key: TASK,
          title: `${itsFirst60Characters}…`,
          turn: 'approval',
          asked: 'Bash: ls'
        }
      ]
    ])

    listed.add(TASK)
    sessionIn.set(TAB, TASK)
    await taskOf('c5', 'typed-where-the-task-is-shown', typedIn(TAB))
    await look(copies)
    expect(copies.rowOf('typed-where-the-task-is-shown').parentId).toBe(TASK)
    expect([...adopted]).toEqual(['in-the-other-tab', TASK, 'typed-where-the-task-is-shown'])
  })

  it('a copy and a task go on under their session when its tab goes on under a new id or to another session, when the task gets a new session by /clear, and once Koloft was started again, though they no longer run and the tab is gone', async () => {
    const copy = await aCopy()
    const task = await aCopy({
      jobId: OTHER_JOB,
      sessionId: TASK,
      from: typedIn(TAB_OF_THE_WINDOW)
    })
    const { copies, sessionIn } = koloft()
    await look(copies)
    const WINDOW_AFTER_CLEAR = 'window-after-clear'
    copies.carriedOn(WINDOW, WINDOW_AFTER_CLEAR)
    sessionIn.set(TAB_OF_THE_WINDOW, ANOTHER_WINDOW)
    await look(copies)
    expect(copies.rowOf(COPY).parentId).toBe(WINDOW_AFTER_CLEAR)
    expect(copies.rowOf(TASK).parentId).toBe(WINDOW_AFTER_CLEAR)

    const TASK_AFTER_CLEAR = 'task-after-clear'
    writeJob({ ...task, sessionId: TASK_AFTER_CLEAR })
    stopped(copy)
    await look(copies)
    expect(copies.rowOf(TASK_AFTER_CLEAR).parentId).toBe(WINDOW_AFTER_CLEAR)

    const again = koloft()
    again.sessionIn.clear()
    const row = { parentId: WINDOW_AFTER_CLEAR, inBackground: undefined }
    expect(again.copies.rowOf(COPY)).toEqual(row)
    again.listed.add(TASK_AFTER_CLEAR)
    await look(again.copies)
    expect(again.copies.rowOf(TASK_AFTER_CLEAR)).toEqual({
      ...row,
      inBackground: { status: 'working' }
    })
    again.copies.carriedOn(COPY, COPY_AFTER_CLEAR)
    expect(again.copies.rowOf(COPY_AFTER_CLEAR).parentId).toBe(WINDOW_AFTER_CLEAR)
  })

  it('a task typed where another task is shown moves up under the outer session when the one between is archived, also once Koloft was started again; when the outermost session is archived, the task that still runs keeps its state, and names no other session, at the next look and once Koloft was started again and no longer knows the tab', async () => {
    const between = await aCopy({ sessionId: TASK, from: typedIn(TAB_OF_THE_WINDOW) })
    const { copies, sessionIn, listed } = koloft()
    await look(copies)
    listed.add(TASK)
    sessionIn.set(TAB, TASK)
    await aCopy({ jobId: OTHER_JOB, sessionId: OTHER, from: typedIn(TAB) })
    await look(copies)
    expect(copies.rowOf(OTHER).parentId).toBe(TASK)

    stopped(between)
    copies.forget(TASK)
    await look(copies)
    expect(copies.rowOf(OTHER).parentId).toBe(WINDOW)

    const startedAgain = (): ReturnType<typeof koloft> => {
      const again = koloft()
      again.sessionIn.clear()
      again.listed.delete(WINDOW)
      again.listed.add(OTHER)
      return again
    }
    const again = startedAgain()
    expect(again.copies.rowOf(OTHER).parentId).toBe(WINDOW)
    again.copies.forget(WINDOW)
    for (const { copies: now } of [again, startedAgain()]) {
      await look(now)
      expect(now.rowOf(OTHER)).toEqual({
        parentId: WINDOW,
        inBackground: { status: 'working' }
      })
    }
  })

  it.each<{ when: string; says: Partial<Job>; row: InBackground }>([
    {
      when: 'works, with no question left over from before',
      says: { status: 'busy', needs: 'approve Bash: old' },
      row: { status: 'working' }
    },
    { when: 'rests', says: { status: 'idle' }, row: { status: 'waiting' } },
    {
      when: 'was made with no words after /fork',
      says: { status: 'idle', needs: 'send a prompt to start' },
      row: { status: 'waiting', asks: 'Waits for its first message' }
    },
    {
      when: 'waits for a yes to a command',
      says: { status: 'waiting', needs: 'approve Bash: npm test' },
      row: { status: 'approval', asks: 'Bash: npm test' }
    },
    {
      when: 'waits for an answer',
      says: { status: 'waiting', needs: 'answer: Which colour? (Red · Blue)' },
      row: { status: 'approval', asks: 'Which colour? (Red · Blue)' }
    },
    {
      when: 'waits for a yes to its plan',
      says: { status: 'waiting', needs: 'approve plan' },
      row: { status: 'approval', asks: PLAN_READY }
    }
  ])('say so for one that $when', async ({ says, row }) => {
    await aCopy(says)
    const { copies } = koloft()
    await look(copies)
    expect(copies.rowOf(COPY).inBackground).toEqual(row)
  })

  it('stop being shown as running once stopped, though the file of the job stays, and still sit under the session they came from', async () => {
    const copy = await aCopy()
    const { copies, changed } = koloft()
    await look(copies)
    stopped(copy)
    changed.mockClear()
    await look(copies)
    expect(fs.existsSync(claudeFile('jobs', JOB, 'state.json'))).toBe(true)
    expect(copies.running(COPY)).toBeUndefined()
    expect(copies.rowOf(COPY)).toEqual({ parentId: WINDOW, inBackground: undefined })
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('raise, with no tab open, a question with what it asks, the end of a turn and the end of the copy, once each; one found resting at the first look, or just made and never written to, raises nothing', async () => {
    const copy = await aCopy({ status: 'idle' })
    const { copies, told } = koloft()
    await look(copies)
    await aCopy({
      jobId: OTHER_JOB,
      sessionId: OTHER,
      status: 'idle',
      needs: 'send a prompt to start'
    })
    await look(copies)
    expect(told).toEqual([])

    for (const now of [
      { status: 'busy' },
      { status: 'waiting', needs: 'approve Bash: npm test' },
      { status: 'waiting', needs: 'approve Bash: npm test' },
      { status: 'busy' },
      { status: 'idle' },
      { status: 'idle' }
    ]) {
      writeJob({ ...copy, needs: undefined, ...now })
      await look(copies)
    }
    stopped(copy)
    await look(copies)

    const turn = { type: 'unseen-turn', key: COPY, title: '⑂ try it' }
    expect(told).toEqual([
      [COPY, { ...turn, turn: 'working', asked: undefined }],
      [COPY, { ...turn, turn: 'approval', asked: 'Bash: npm test' }],
      [COPY, { ...turn, turn: 'working', asked: undefined }],
      [COPY, { ...turn, turn: 'ended', asked: undefined }],
      [COPY, { type: 'unseen-turn', key: COPY, turn: 'gone' }]
    ])
  })

  it('give the tab open on one its state, as an attached screen reports nothing itself, and mark nothing as unseen', async () => {
    const copy = await aCopy({ status: 'idle' })
    const { copies, tabs, told } = koloft()
    tabs.set(COPY, TAB)
    await look(copies)
    for (const now of [
      { status: 'busy' },
      { status: 'waiting', needs: 'approve plan' },
      { status: 'busy' },
      { status: 'idle' }
    ]) {
      writeJob({ ...copy, ...now })
      await look(copies)
    }
    expect(told).toEqual([
      [TAB, { type: 'prompt' }],
      [TAB, { type: 'notify', need: 'approval' }],
      [TAB, { type: 'stop' }]
    ])
  })

  it('/clear typed in one gives it a new session under the same parent: the tab open on it follows it there and the old session no longer counts as running, even when Koloft lists neither the new session nor the parent any more', async () => {
    const copy = await aCopy({ status: 'idle' })
    const { copies, listed, tabs, startedOver } = koloft()
    tabs.set(COPY, TAB)
    await look(copies)
    listed.clear()
    writeJob({ ...copy, sessionId: COPY_AFTER_CLEAR })
    await look(copies)
    expect(startedOver).toHaveBeenCalledExactlyOnceWith(TAB, COPY_AFTER_CLEAR)
    expect(copies.running(COPY)).toBeUndefined()
    expect(copies.rowOf(COPY_AFTER_CLEAR)).toEqual({
      parentId: WINDOW,
      inBackground: { status: 'waiting' }
    })
  })
})

describe.each(Object.entries(PLACES))('what happened between two looks, %s', (_, look) => {
  const RESTED = { status: 'idle', promptedAt: 1000, statusUpdatedAt: 2000 }
  const ANOTHER_TURN_ENDED = { status: 'idle', promptedAt: 3000, statusUpdatedAt: 4000 }
  const ASKS = { status: 'waiting', needs: 'approve Bash: npm test', promptedAt: 5000 }
  const THEN = [
    ANOTHER_TURN_ENDED,
    ANOTHER_TURN_ENDED,
    { ...ASKS, statusUpdatedAt: 6000 },
    { ...ASKS, statusUpdatedAt: 7000 },
    { ...ASKS, statusUpdatedAt: 7000 }
  ]

  it.each([
    {
      shownBy: 'with no tab open',
      tab: undefined,
      hears: [
        [COPY, expect.objectContaining({ turn: 'ended' })],
        [COPY, expect.objectContaining({ turn: 'approval', asked: 'Bash: npm test' })],
        [COPY, expect.objectContaining({ turn: 'approval', asked: 'Bash: npm test' })]
      ]
    },
    {
      shownBy: 'in the tab open on it',
      tab: TAB,
      hears: [
        [TAB, { type: 'prompt' }],
        [TAB, { type: 'stop' }],
        [TAB, { type: 'notify', need: 'approval' }],
        [TAB, { type: 'notify', need: 'approval' }]
      ]
    }
  ])(
    'a whole turn of a copy is still reported, and so is the same question asked a second time, $shownBy; a copy that did nothing reports nothing',
    async ({ tab, hears }) => {
      const copy = await aCopy(RESTED)
      const { copies, tabs, told } = koloft()
      if (tab) tabs.set(COPY, tab)
      await look(copies)
      for (const now of THEN) {
        writeJob({ ...copy, ...now })
        await look(copies)
      }
      expect(told).toEqual(hears)
    }
  )

  it.each([
    {
      turn: 'one Koloft saw begin',
      before: { status: 'busy', promptedAt: 3000 },
      hears: [[TAB, { type: 'stop' }]]
    },
    {
      turn: 'one that began and ended since the last look',
      before: RESTED,
      hears: [
        [TAB, { type: 'prompt' }],
        [TAB, { type: 'stop' }]
      ]
    }
  ])(
    'a turn that ended while a tab was being opened on the copy is told to that tab: $turn',
    async ({ before, hears }) => {
      const copy = await aCopy(before)
      const { copies, tabs, told } = koloft()
      await look(copies)
      told.length = 0
      tabs.set(COPY, TAB)
      writeJob({ ...copy, ...ANOTHER_TURN_ENDED })
      await look(copies)
      expect(told).toEqual(hears)
    }
  )

  it.each([
    { does: 'rests', now: RESTED, as: 'waiting' },
    { does: 'waits for a yes', now: { ...ASKS, statusUpdatedAt: 6000 }, as: 'approval' }
  ])(
    'a tab left showing work while its copy $does is set right at the next look, though nothing about the copy changed; one whose copy works is left alone',
    async ({ now, as }) => {
      const copy = await aCopy({ status: 'busy', promptedAt: 1000 })
      const { copies, tabs, restsIn } = koloft()
      tabs.set(COPY, TAB)
      await look(copies)
      await look(copies)
      expect(restsIn).not.toHaveBeenCalled()

      writeJob({ ...copy, ...now })
      await look(copies)
      await look(copies)
      expect(restsIn).toHaveBeenCalledExactlyOnceWith(TAB, as)
    }
  )

  it.each(['busy', undefined])(
    'a /fork with no words, first seen while it starts with status %s, raises no mark of a finished turn once it waits for its first message',
    async (status) => {
      const { copies, told } = koloft()
      await look(copies)
      const copy = await aCopy({ status, promptedAt: 1000 })
      await look(copies)
      writeJob({ ...copy, status: 'idle', needs: 'send a prompt to start' })
      await look(copies)
      expect(copies.rowOf(COPY).inBackground).toEqual({
        status: 'waiting',
        asks: 'Waits for its first message'
      })
      expect(told).toEqual([[COPY, expect.objectContaining({ turn: 'working' })]])
    }
  )

  it('a copy that had already finished when Koloft first came to list the session it was made from raises no mark; the next turn it finishes does', async () => {
    const copy = await aCopy(RESTED)
    const { copies, listed, told } = koloft()
    listed.clear()
    await look(copies)
    expect(copies.rowOf(COPY)).toEqual({})

    listed.add(WINDOW)
    await look(copies)
    expect(copies.rowOf(COPY).inBackground).toEqual({ status: 'waiting' })
    expect(told).toEqual([])

    writeJob({ ...copy, ...ANOTHER_TURN_ENDED })
    await look(copies)
    expect(told).toEqual([[COPY, expect.objectContaining({ turn: 'ended' })]])
  })
})

describe.each(Object.entries(PLACES))(
  'a conversation moved to the background with ← or /background, %s',
  (_, look) => {
    it('gives its state to the Koloft tab that joined it, and its row runs in the background only while that tab is open on it', async () => {
      const moved = await aCopy({ from: MOVED, status: 'idle' })
      const { copies, joinedJobs, tabs, told, worksIn } = koloft()
      await look(copies)
      expect(copies.rowOf(COPY)).toEqual({})

      joinedJobs.add(JOB)
      tabs.set(COPY, TAB)
      await look(copies)
      for (const now of [
        { status: 'busy', row: { status: 'working' } },
        {
          status: 'waiting',
          needs: 'approve Bash: npm test',
          row: { status: 'approval', asks: 'Bash: npm test' }
        },
        { status: 'busy', row: { status: 'working' } },
        { status: 'idle', row: { status: 'waiting' } }
      ]) {
        const { row, ...says } = now
        writeJob({ ...moved, ...says })
        await look(copies)
        expect(copies.rowOf(COPY)).toEqual({ inBackground: row })
      }
      expect(told).toEqual([
        [TAB, { type: 'prompt' }],
        [TAB, { type: 'notify', need: 'approval' }],
        [TAB, { type: 'stop' }]
      ])
      expect(worksIn).toHaveBeenCalledExactlyOnceWith(TAB)

      joinedJobs.clear()
      tabs.clear()
      await look(copies)
      expect(copies.rowOf(COPY)).toEqual({})
    })
  }
)

describe('a look that could not see the copies', () => {
  let copies: BackgroundCopies
  beforeEach(() => ({ copies } = koloft()))

  it('leaves the row as it last was when the machine did not answer, or was caught in the middle of writing its file, while the other copies there are kept up to date', async () => {
    const copy = await aCopy({ status: 'waiting', needs: 'approve plan' })
    const another = await aCopy({ jobId: OTHER_JOB, sessionId: OTHER })
    copies.heardFromMachine(MACHINE, machineReports())
    const before = copies.rowOf(COPY)
    expect(before.inBackground?.status).toBe('approval')

    copies.heardFromMachine(MACHINE, null)
    expect(copies.rowOf(COPY)).toEqual(before)

    const file = claudeFile('sessions', `${copy.pid}.json`)
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').slice(0, -3))
    writeJob({ ...another, status: 'idle' })
    const said = machineReports()
    expect(said.join('\n')).toContain(COPY)
    copies.heardFromMachine(MACHINE, said)
    expect(copies.rowOf(COPY)).toEqual(before)
    expect(copies.rowOf(OTHER).inBackground).toEqual({ status: 'waiting' })
  })

  it('leaves the row on this computer as it last was while a file is half written, and drops it once the process is gone', async () => {
    const copy = await aCopy()
    await copies.lookHere()
    fs.writeFileSync(claudeFile('sessions', `${copy.pid}.json`), '{"pid":')
    await copies.lookHere()
    expect(copies.rowOf(COPY).inBackground).toEqual({ status: 'working' })
    const child = processes.splice(0)[0]
    child.kill('SIGKILL')
    await new Promise((gone) => child.on('exit', gone))
    await copies.lookHere()
    expect(copies.rowOf(COPY).inBackground).toBeUndefined()
  })
})

// CC§5
it('the settings file a stopped background session is started again from stays through each start of Koloft, however old, while Claude Code still has the job of that session, also beside a job file cut off half way; it goes at the next start once the job is gone, as does an old one no job ever named', async () => {
  const koloftStarts = (): string => setupHooks(() => false, settingsFilesNamedByJobs()).settingsDir
  const settingsDir = koloftStarts()
  const left = (): string[] => fs.readdirSync(settingsDir).sort()
  const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000)
  const anOldFile = (name: string): string => {
    const file = path.join(settingsDir, name)
    fs.writeFileSync(file, '{}')
    fs.utimesSync(file, twoDaysAgo, twoDaysAgo)
    return file
  }
  const OF_THE_MOVED = 'pty-moved.json'
  const OF_THE_COPY = `pty-forked${WITH_THE_INTERRUPT_HOOK}`
  const OF_THE_TASK = `pty-listed${FOR_KOLOFTS_COPY}${WITH_THE_INTERRUPT_HOOK}`
  for (const [jobId, from, settings] of [
    ['d1', MOVED, OF_THE_MOVED],
    ['d2', FORKED, OF_THE_COPY],
    ['d3', typedIn('pty-listed'), OF_THE_TASK]
  ] as const)
    stopped(await aCopy({ jobId, from: { ...from, ...itsFlags(anOldFile(settings)) } }))
  anOldFile('pty-no-job.json')
  fs.mkdirSync(claudeFile('jobs', 'd0'))
  fs.writeFileSync(claudeFile('jobs', 'd0', 'state.json'), '{"respawnFlags":["--sett')

  koloftStarts()
  koloftStarts()
  expect(left()).toEqual([OF_THE_COPY, OF_THE_TASK, OF_THE_MOVED].sort())

  fs.rmSync(claudeFile('jobs', 'd1'), { recursive: true })
  koloftStarts()
  expect(left()).toEqual([OF_THE_COPY, OF_THE_TASK].sort())
})
