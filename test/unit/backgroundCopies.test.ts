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

import { PLAN_READY, type InBackground } from '@shared/types'
import type { SessionEvent } from '@shared/sessionEvent'
import { BackgroundCopies } from '../../src/agents/claude/main/backgroundCopies'
import { processStartUtc } from '../../src/agents/claude/main/claudeSessionRegistry'
import { claudeHeartbeat } from '../../src/agents/claude/main/machineTmp'
import { envOutsideATab } from './helpers/envOutsideATab'

const WINDOW = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
const COPY = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb'
const COPY_AFTER_CLEAR = 'cccccccc-3333-4333-8333-cccccccccccc'
const OTHER = 'dddddddd-4444-4444-8444-dddddddddddd'
const JOB = '1a2b3c4d'
const OTHER_JOB = '5e6f7a8b'
const TAB = 'pty-copy'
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

interface Job {
  pid: number
  procStart: string
  jobId: string
  sessionId: string
  kind: string
  status: string
  parent?: string
  needs?: string
}

function writeJob(job: Job): void {
  const { parent, needs, ...entry } = job
  fs.mkdirSync(claudeFile('sessions'), { recursive: true })
  fs.mkdirSync(claudeFile('jobs', job.jobId), { recursive: true })
  fs.writeFileSync(
    claudeFile('jobs', job.jobId, 'state.json'),
    JSON.stringify({ state: 'running', forkParentSessionId: parent, needs }, null, 2)
  )
  fs.writeFileSync(
    claudeFile('sessions', `${job.pid}.json`),
    JSON.stringify({ ...entry, cwd: '/repo', name: '⑂ try it' })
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
    parent: WINDOW,
    ...more
  }
  writeJob(job)
  return job
}

const stopped = (job: Job): void => fs.rmSync(claudeFile('sessions', `${job.pid}.json`))

function koloft() {
  const tabs = new Map<string, string>()
  const told: [string, SessionEvent][] = []
  const adopted = new Set<string>()
  const startedOver = vi.fn((tabId: string, sessionId: string) => {
    for (const [session, tab] of tabs) if (tab === tabId) tabs.delete(session)
    tabs.set(sessionId, tabId)
  })
  const worksIn = vi.fn()
  const changed = vi.fn()
  const copies = new BackgroundCopies({
    mayShow: (sessionId, parentId) => [sessionId, parentId].includes(WINDOW),
    adopt: (ids) => ids.forEach((id) => adopted.add(id)),
    tabOf: (sessionId) => tabs.get(sessionId),
    titleOf: () => '⑂ try it',
    tell: (tabId, event) => told.push([tabId, event]),
    worksIn,
    startedOver,
    changed
  })
  return { copies, tabs, told, adopted, startedOver, worksIn, changed }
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
  it('are each shown under the session they came from; a conversation moved to the background with ← or /background, a tab of its own, one whose process is gone or is another program by now, and a copy of a session Koloft does not list are not', async () => {
    await aCopy()
    await aCopy({ jobId: 'b0', sessionId: 'moved-with-the-arrow', parent: undefined })
    await aCopy({ jobId: 'b1', sessionId: 'in-a-window', kind: 'interactive' })
    await aCopy({ jobId: 'b2', sessionId: 'pid-reused', procStart: A_START_THE_PID_NEVER_HAD })
    await aCopy({ jobId: 'b3', sessionId: 'not-from-koloft', parent: OTHER })
    const dead = spawn('true')
    await new Promise((gone) => dead.on('exit', gone))
    await aCopy({ jobId: 'b4', sessionId: 'killed', pid: dead.pid, procStart: 'x' })
    const { copies, adopted } = koloft()

    await look(copies)

    expect([...adopted]).toEqual([COPY])
    expect(copies.rowOf(COPY)).toEqual({ parentId: WINDOW, inBackground: { status: 'working' } })
    for (const id of ['moved-with-the-arrow', 'in-a-window', 'pid-reused', 'killed'])
      expect(copies.rowOf(id)).toEqual({})
    expect(copies.rowOf('not-from-koloft')).toEqual({})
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

  it('/clear typed in one gives it a new session under the same parent: the tab open on it follows it there, and the old session no longer counts as running', async () => {
    const copy = await aCopy({ status: 'idle' })
    const { copies, tabs, startedOver } = koloft()
    tabs.set(COPY, TAB)
    await look(copies)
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

describe('a look that could not see the copies', () => {
  let copies: BackgroundCopies
  beforeEach(() => ({ copies } = koloft()))

  it('leaves the row as it last was when the machine did not answer, or was caught in the middle of writing a file', async () => {
    const copy = await aCopy({ status: 'waiting', needs: 'approve plan' })
    copies.heardFromMachine(MACHINE, machineReports())
    const before = copies.rowOf(COPY)
    expect(before.inBackground?.status).toBe('approval')

    copies.heardFromMachine(MACHINE, null)
    expect(copies.rowOf(COPY)).toEqual(before)

    const file = claudeFile('sessions', `${copy.pid}.json`)
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').slice(0, -3))
    const said = machineReports()
    expect(said.join('\n')).toContain(COPY)
    copies.heardFromMachine(MACHINE, said)
    expect(copies.rowOf(COPY)).toEqual(before)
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
