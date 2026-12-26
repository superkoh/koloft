import { describe, it, expect, vi } from 'vitest'
import type { SessionStatus } from '@shared/types'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-run-state-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import {
  SILENCE_MS,
  SCAN_MS,
  SERVER_QUIET_MS,
  PROCS_SCAN_MS,
  JOB_PAUSE_MS,
  IDLE_MS,
  runtimeOf,
  newTracker,
  sleep,
  makeWorkspace,
  appendJsonl,
  shellAckRec,
  shellEndedRec,
  monitorAckRec,
  initialLines,
  status,
  waitFor,
  SID,
  bindCaughtUp,
  stageProcs,
  commandUseRec,
  parked,
  useRunStateTrackers,
  ONLY_WAITS_MS,
  type SessionTracker
} from './helpers/sessionStatusBackground'

useRunStateTrackers()

// CC§8
describe('run-state from the typed task list: each task judged by what it is, and what is parked shows as a badge, not the dot', () => {
  it('parses the hook list; an empty string is an empty list, no string is no list', async () => {
    const { parseReportedTasks } = await import('../../src/agents/claude/main/sessionTracker')
    expect(parseReportedTasks('b0167powo:shell,t6fdjbjat:teammate')).toEqual([
      { id: 'b0167powo', type: 'shell' },
      { id: 't6fdjbjat', type: 'teammate' }
    ])
    expect(parseReportedTasks('')).toEqual([])
    expect(parseReportedTasks(undefined)).toBeUndefined()
    expect(parseReportedTasks(3)).toBeUndefined()
  })

  it('a reported Monitor is parked, not work: the turn-end lands waiting', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL1', cwd, initialLines(cwd))
    tracker.setStatus('tabL1', 'working')
    appendJsonl(file, [
      commandUseRec('toolu_mon', cwd, 'tail -f /tmp/bot.log', 'Monitor'),
      monitorAckRec('toolu_mon', cwd)
    ])
    await tracker.reportTurnEnd('tabL1', [{ id: 'mtoolu_mon', type: 'shell' }])
    expect(status(tracker, 'tabL1')).toBe('waiting')
    expect(parked(tracker, 'tabL1')).toEqual([
      { id: 'mtoolu_mon', kind: 'monitor', label: 'tail -f /tmp/bot.log', state: 'waiting' }
    ])
  })

  it('a wakeup claude scheduled for itself (a /loop or CronCreate) is parked as its schedule and prompt, one-shot or recurring, is kept through a new conversation in the tab, and goes once a turn-end lists none', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL9', cwd, initialLines(cwd))
    tracker.setStatus('tabL9', 'working')
    tracker.setSessionCrons('tabL9', [
      {
        id: '8044b6e3',
        schedule: '4 15 * * *',
        recurring: false,
        prompt: '/loop check\n the build'
      },
      { id: 'a1b2c3d4', schedule: '*/5 * * * *', recurring: true, prompt: 'ping' }
    ])
    await tracker.reportTurnEnd('tabL9', [])
    expect(status(tracker, 'tabL9')).toBe('waiting')
    expect(parked(tracker, 'tabL9')).toEqual([
      {
        id: 'cron-8044b6e3',
        kind: 'monitor',
        label: 'Once (4 15 * * *): /loop check the build',
        state: 'waiting'
      },
      { id: 'cron-a1b2c3d4', kind: 'monitor', label: 'Cron (*/5 * * * *): ping', state: 'waiting' }
    ])
    tracker.bindSession('tabL9', file, SID, cwd, '', 'clear')
    expect(parked(tracker, 'tabL9')).toHaveLength(2)
    tracker.setSessionCrons('tabL9', [])
    expect(parked(tracker, 'tabL9')).toBeUndefined()
  })

  it('since 2.1.329 a Monitor script is reported as type monitor under its b id: parked with its label, the turn-end lands waiting', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL1n', cwd, initialLines(cwd))
    tracker.setStatus('tabL1n', 'working')
    appendJsonl(file, [
      commandUseRec('toolu_mon2', cwd, 'tail -f /tmp/bot.log', 'Monitor'),
      monitorAckRec('toolu_mon2', cwd, 'b8qhp2tne')
    ])
    await tracker.reportTurnEnd('tabL1n', [{ id: 'b8qhp2tne', type: 'monitor' }])
    expect(status(tracker, 'tabL1n')).toBe('waiting')
    expect(parked(tracker, 'tabL1n')).toEqual([
      { id: 'b8qhp2tne', kind: 'monitor', label: 'tail -f /tmp/bot.log', state: 'waiting' }
    ])
  })

  it('a type monitor Koloft already knows as a Monitor is parked whatever its id starts with', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL1k', cwd, initialLines(cwd))
    tracker.setStatus('tabL1k', 'working')
    appendJsonl(file, [
      commandUseRec('toolu_mon3', cwd, 'watch.sh', 'Monitor'),
      monitorAckRec('toolu_mon3', cwd)
    ])
    await tracker.reportTurnEnd('tabL1k', [{ id: 'mtoolu_mon3', type: 'monitor' }])
    expect(status(tracker, 'tabL1k')).toBe('waiting')
    expect(parked(tracker, 'tabL1k')).toEqual([
      { id: 'mtoolu_mon3', kind: 'monitor', label: 'watch.sh', state: 'waiting' }
    ])
  })

  it('a type monitor under a b id is parked even when its spawn was never seen, labelled by its id', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabL1u', cwd, initialLines(cwd))
    tracker.setStatus('tabL1u', 'working')
    await tracker.reportTurnEnd('tabL1u', [{ id: 'b8qhp2tne', type: 'monitor' }])
    expect(status(tracker, 'tabL1u')).toBe('waiting')
    expect(parked(tracker, 'tabL1u')).toEqual([
      { id: 'b8qhp2tne', kind: 'monitor', label: 'b8qhp2tne', state: 'waiting' }
    ])
  })

  it('a reported shell holds working and is listed as running while a tool shell holds its output file, and both clear once Claude says it ended', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL2', cwd, initialLines(cwd))
    tracker.setStatus('tabL2', 'working')
    appendJsonl(file, [commandUseRec('toolu_sh', cwd, 'npm test'), shellAckRec('toolu_sh', cwd)])
    stageProcs(tracker, { btoolu_sh: { ageMs: 0 } })
    await tracker.reportTurnEnd('tabL2', [{ id: 'btoolu_sh', type: 'shell' }])
    expect(status(tracker, 'tabL2')).toBe('working')
    expect(runtimeOf(tracker).turnOver('tabL2')).toBe(true)
    expect(parked(tracker, 'tabL2')).toEqual([
      { id: 'btoolu_sh', kind: 'command', label: 'npm test', state: 'working', stoppable: true }
    ])
    stageProcs(tracker, {})
    appendJsonl(file, [shellEndedRec('toolu_sh')])
    await waitFor(tracker, (s) => s.tabId === 'tabL2' && s.status === 'waiting', 6000)
    expect(parked(tracker, 'tabL2')).toBeUndefined()
  }, 10_000)

  it('a reported shell that listens on a port and has gone quiet is a server: parked, and the turn-end lands', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL3', cwd, initialLines(cwd))
    tracker.setStatus('tabL3', 'working')
    appendJsonl(file, [
      commandUseRec('toolu_srv', cwd, 'python3 -m http.server 4179'),
      shellAckRec('toolu_srv', cwd)
    ])
    stageProcs(tracker, { btoolu_srv: { listening: true, cpuMs: 100 } })
    await tracker.reportTurnEnd('tabL3', [{ id: 'btoolu_srv', type: 'shell' }])
    expect(status(tracker, 'tabL3')).toBe('working')
    await waitFor(tracker, (s) => s.tabId === 'tabL3' && s.status === 'waiting', 6000)
    expect(parked(tracker, 'tabL3')).toEqual([
      {
        id: 'btoolu_srv',
        kind: 'server',
        stoppable: true,
        label: 'python3 -m http.server 4179',
        state: 'waiting',
        ageMs: 0
      }
    ])
  }, 10_000)

  it('a listening shell still burning CPU is work, not a server (a test run with its own web server)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL4', cwd, initialLines(cwd))
    tracker.setStatus('tabL4', 'working')
    appendJsonl(file, [
      commandUseRec('toolu_e2e', cwd, 'npx playwright test'),
      shellAckRec('toolu_e2e', cwd)
    ])
    let cpuMs = 0
    tracker.pidOf = () => 4242
    tracker.inspect = async () => ({
      at: Date.now(),
      shells: new Map([
        [
          'btoolu_e2e',
          {
            pid: 1,
            ageMs: 0,
            listening: true,
            cpuMsByPid: new Map([[1, (cpuMs += 60_000)]]),
            outputBytes: 0
          }
        ]
      ])
    })
    await tracker.reportTurnEnd('tabL4', [{ id: 'btoolu_e2e', type: 'shell' }])
    await sleep(SERVER_QUIET_MS * 4 + SCAN_MS * 2)
    expect(status(tracker, 'tabL4')).toBe('working')
    expect(parked(tracker, 'tabL4')).toEqual([
      {
        id: 'btoolu_e2e',
        kind: 'command',
        label: 'npx playwright test',
        state: 'working',
        stoppable: true
      }
    ])
  }, 10_000)

  it('a listening shell whose programs keep exiting and being replaced is work: the CPU an exited one used still counts (an e2e run relaunching its app for each test)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL5', cwd, initialLines(cwd))
    tracker.setStatus('tabL5', 'working')
    appendJsonl(file, [
      commandUseRec('toolu_relaunch', cwd, 'npx playwright test'),
      shellAckRec('toolu_relaunch', cwd)
    ])
    const runnerPid = 1
    let scan = 0
    tracker.pidOf = () => 4242
    tracker.inspect = async () => {
      scan++
      const cpuMsByPid = new Map([
        [runnerPid, 100],
        [100 + scan, 2_000]
      ])
      return {
        at: Date.now(),
        shells: new Map([
          ['btoolu_relaunch', { pid: 1, ageMs: 0, listening: true, cpuMsByPid, outputBytes: 0 }]
        ])
      }
    }
    await tracker.reportTurnEnd('tabL5', [{ id: 'btoolu_relaunch', type: 'shell' }])
    await sleep(SERVER_QUIET_MS * 4 + SCAN_MS * 2)
    expect(status(tracker, 'tabL5')).toBe('working')
    expect(parked(tracker, 'tabL5')).toEqual([
      {
        id: 'btoolu_relaunch',
        kind: 'command',
        label: 'npx playwright test',
        state: 'working',
        stoppable: true
      }
    ])
  }, 10_000)

  it('a listening shell that keeps printing is work even while its CPU is low (an e2e run waiting inside a test)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL7', cwd, initialLines(cwd))
    tracker.setStatus('tabL7', 'working')
    appendJsonl(file, [
      commandUseRec('toolu_printing', cwd, 'npx playwright test'),
      shellAckRec('toolu_printing', cwd)
    ])
    let outputBytes = 0
    tracker.pidOf = () => 4242
    tracker.inspect = async () => ({
      at: Date.now(),
      shells: new Map([
        [
          'btoolu_printing',
          {
            pid: 1,
            ageMs: 0,
            listening: true,
            cpuMsByPid: new Map([[1, 100]]),
            outputBytes: (outputBytes += 80)
          }
        ]
      ])
    })
    await tracker.reportTurnEnd('tabL7', [{ id: 'btoolu_printing', type: 'shell' }])
    await sleep(SERVER_QUIET_MS * 4 + SCAN_MS * 2)
    expect(status(tracker, 'tabL7')).toBe('working')
    expect(parked(tracker, 'tabL7')).toEqual([
      {
        id: 'btoolu_printing',
        kind: 'command',
        label: 'npx playwright test',
        state: 'working',
        stoppable: true
      }
    ])
  }, 10_000)

  it('a shell seen starting programs again and again since it first listened is work through a quiet pause longer than the quiet window, even when nothing listens between its programs, and reads as a server only once the pause outlasts the longest a job takes (an e2e run relaunching its app per test, waiting inside one test, its output sent to a file)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL10', cwd, initialLines(cwd))
    tracker.setStatus('tabL10', 'working')
    appendJsonl(file, [
      commandUseRec('toolu_job', cwd, 'npx playwright test > e2e.txt 2>&1'),
      shellAckRec('toolu_job', cwd)
    ])
    const cpuMsByPid = new Map([[1, 100]])
    let starting = true
    let scan = 0
    tracker.pidOf = () => 4242
    tracker.inspect = async () => {
      scan++
      const betweenTests = starting && scan % 2 === 0
      if (starting && !betweenTests) cpuMsByPid.set(100 + scan, 2_000)
      return {
        at: Date.now(),
        shells: new Map([
          [
            'btoolu_job',
            {
              pid: 1,
              ageMs: 0,
              listening: !betweenTests,
              cpuMsByPid: new Map(cpuMsByPid),
              outputBytes: 0
            }
          ]
        ])
      }
    }
    await tracker.reportTurnEnd('tabL10', [{ id: 'btoolu_job', type: 'shell' }])
    const SCANS_GIVING_FOUR_PROGRAM_STARTS_EACH_RIGHT_AFTER_NOTHING_LISTENED = 9
    while (scan < SCANS_GIVING_FOUR_PROGRAM_STARTS_EACH_RIGHT_AFTER_NOTHING_LISTENED)
      await sleep(PROCS_SCAN_MS)
    starting = false
    await sleep(SERVER_QUIET_MS * 4 + SCAN_MS * 2)
    expect(status(tracker, 'tabL10')).toBe('working')
    expect(parked(tracker, 'tabL10')).toEqual([
      {
        id: 'btoolu_job',
        kind: 'command',
        stoppable: true,
        label: 'npx playwright test > e2e.txt 2>&1',
        state: 'working'
      }
    ])
    await waitFor(tracker, (s) => s.tabId === 'tabL10' && s.status === 'waiting', JOB_PAUSE_MS * 2)
    expect(parked(tracker, 'tabL10')).toEqual([
      {
        id: 'btoolu_job',
        kind: 'server',
        stoppable: true,
        label: 'npx playwright test > e2e.txt 2>&1',
        state: 'waiting',
        ageMs: 0
      }
    ])
  }, 20_000)

  it('a shell already parked as a server brings the tab back to working once it starts programs again and again, and only for that: CPU or output alone neither brings it back nor keeps it working once the starts stop (a test run beside a server that sat quiet before its tests began)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL15', cwd, initialLines(cwd))
    tracker.setStatus('tabL15', 'working')
    appendJsonl(file, [
      commandUseRec('toolu_late', cwd, 'npm run serve-then-test'),
      shellAckRec('toolu_late', cwd)
    ])
    const edges: SessionStatus[] = []
    runtimeOf(tracker).on('status', (e: { next: SessionStatus }) => edges.push(e.next))
    const cpuMsByPid = new Map([[1, 100]])
    let phase: 'quiet' | 'served' | 'testing' = 'quiet'
    let outputBytes = 0
    let scan = 0
    tracker.pidOf = () => 4242
    tracker.inspect = async () => {
      scan++
      if (phase === 'served') {
        cpuMsByPid.set(1, cpuMsByPid.get(1)! + 60_000)
        outputBytes += 100
      }
      if (phase === 'testing') cpuMsByPid.set(100 + scan, 10)
      return {
        at: Date.now(),
        shells: new Map([
          [
            'btoolu_late',
            { pid: 1, ageMs: 0, listening: true, cpuMsByPid: new Map(cpuMsByPid), outputBytes }
          ]
        ])
      }
    }
    await tracker.reportTurnEnd('tabL15', [{ id: 'btoolu_late', type: 'shell' }])
    await waitFor(tracker, (s) => s.tabId === 'tabL15' && s.status === 'idle', IDLE_MS * 3)
    phase = 'served'
    await sleep(SERVER_QUIET_MS * 5 + SCAN_MS * 2)
    expect(status(tracker, 'tabL15')).toBe('idle')
    expect(edges).toEqual(['waiting', 'idle'])
    phase = 'testing'
    await waitFor(tracker, (s) => s.tabId === 'tabL15' && s.status === 'working', SCAN_MS * 8)
    expect(parked(tracker, 'tabL15')).toEqual([
      {
        id: 'btoolu_late',
        kind: 'command',
        label: 'npm run serve-then-test',
        state: 'working',
        stoppable: true
      }
    ])
    phase = 'served'
    await waitFor(
      tracker,
      (s) => s.tabId === 'tabL15' && s.status === 'waiting',
      JOB_PAUSE_MS + SCAN_MS * 8
    )
    expect(edges).toEqual(['waiting', 'idle', 'working', 'waiting'])
    expect(parked(tracker, 'tabL15')).toEqual([
      {
        id: 'btoolu_late',
        kind: 'server',
        stoppable: true,
        label: 'npm run serve-then-test',
        state: 'waiting',
        ageMs: 0
      }
    ])
  }, 30_000)

  it('program starts seen before the process table became unreadable never bring a resting tab back to working', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL14', cwd, initialLines(cwd))
    tracker.setStatus('tabL14', 'working')
    appendJsonl(file, [
      commandUseRec('toolu_blind', cwd, 'npm run serve-then-test'),
      shellAckRec('toolu_blind', cwd)
    ])
    const edges: SessionStatus[] = []
    runtimeOf(tracker).on('status', (e: { next: SessionStatus }) => edges.push(e.next))
    const cpuMsByPid = new Map([[1, 100]])
    let phase: 'quiet' | 'testing' | 'unreadable' = 'quiet'
    let scan = 0
    tracker.pidOf = () => 4242
    tracker.inspect = async () => {
      scan++
      if (phase === 'unreadable') return null
      if (phase === 'testing') cpuMsByPid.set(100 + scan, 10)
      return {
        at: Date.now(),
        shells: new Map([
          [
            'btoolu_blind',
            { pid: 1, ageMs: 0, listening: true, cpuMsByPid: new Map(cpuMsByPid), outputBytes: 0 }
          ]
        ])
      }
    }
    await tracker.reportTurnEnd('tabL14', [{ id: 'btoolu_blind', type: 'shell' }])
    await waitFor(tracker, (s) => s.tabId === 'tabL14' && s.status === 'waiting', SCAN_MS * 8)
    phase = 'testing'
    await waitFor(tracker, (s) => s.tabId === 'tabL14' && s.status === 'working', SCAN_MS * 8)
    phase = 'unreadable'
    await waitFor(tracker, (s) => s.tabId === 'tabL14' && s.status === 'waiting', SILENCE_MS * 3)
    await sleep(IDLE_MS + SILENCE_MS)
    expect(edges).toEqual(['waiting', 'working', 'waiting', 'idle'])
  }, 20_000)

  it('a server that restarts its program after each of two edits (a dev server reloading) is parked as soon as it goes quiet again', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL12', cwd, initialLines(cwd))
    tracker.setStatus('tabL12', 'working')
    appendJsonl(file, [
      commandUseRec('toolu_reload', cwd, 'node --watch server.js'),
      shellAckRec('toolu_reload', cwd)
    ])
    const cpuMsByPid = new Map([
      [1, 100],
      [2, 100]
    ])
    let child = 2
    let outputBytes = 20
    let scan = 0
    tracker.pidOf = () => 4242
    tracker.inspect = async () => {
      scan++
      if (scan === 3 || scan === 5) {
        cpuMsByPid.delete(child)
        cpuMsByPid.set(++child, 2_000)
        outputBytes += 40
      }
      return {
        at: Date.now(),
        shells: new Map([
          [
            'btoolu_reload',
            { pid: 1, ageMs: 0, listening: true, cpuMsByPid: new Map(cpuMsByPid), outputBytes }
          ]
        ])
      }
    }
    await tracker.reportTurnEnd('tabL12', [{ id: 'btoolu_reload', type: 'shell' }])
    await waitFor(
      tracker,
      (s) => s.tabId === 'tabL12' && s.status === 'waiting',
      JOB_PAUSE_MS - SCAN_MS * 2
    )
    expect(parked(tracker, 'tabL12')).toEqual([
      {
        id: 'btoolu_reload',
        kind: 'server',
        stoppable: true,
        label: 'node --watch server.js',
        state: 'waiting',
        ageMs: 0
      }
    ])
  }, 10_000)

  it('programs a server started before it listened (its build) do not hold it: it is parked as soon as it goes quiet', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL11', cwd, initialLines(cwd))
    tracker.setStatus('tabL11', 'working')
    appendJsonl(file, [
      commandUseRec('toolu_bserve', cwd, 'npm run build && npm run preview'),
      shellAckRec('toolu_bserve', cwd)
    ])
    const cpuMsByPid = new Map([[1, 100]])
    let listening = false
    let scan = 0
    tracker.pidOf = () => 4242
    tracker.inspect = async () => {
      if (!listening) cpuMsByPid.set(100 + ++scan, 10)
      return {
        at: Date.now(),
        shells: new Map([
          [
            'btoolu_bserve',
            { pid: 1, ageMs: 0, listening, cpuMsByPid: new Map(cpuMsByPid), outputBytes: 0 }
          ]
        ])
      }
    }
    await tracker.reportTurnEnd('tabL11', [{ id: 'btoolu_bserve', type: 'shell' }])
    await sleep(SERVER_QUIET_MS * 2)
    cpuMsByPid.set(999, 10)
    listening = true
    await waitFor(
      tracker,
      (s) => s.tabId === 'tabL11' && s.status === 'waiting',
      JOB_PAUSE_MS - SCAN_MS * 2
    )
    expect(parked(tracker, 'tabL11')).toEqual([
      {
        id: 'btoolu_bserve',
        kind: 'server',
        stoppable: true,
        label: 'npm run build && npm run preview',
        state: 'waiting',
        ageMs: 0
      }
    ])
  }, 10_000)

  const WAIT_LOOP = 'until ! pgrep -f vitest; do sleep 5; done'

  async function aCommandThatListensOnNothing(
    tabId: string,
    spendsCpu: () => boolean
  ): Promise<SessionTracker> {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, tabId, cwd, initialLines(cwd))
    tracker.setStatus(tabId, 'working')
    appendJsonl(file, [commandUseRec('toolu_wait', cwd, WAIT_LOOP), shellAckRec('toolu_wait', cwd)])
    let cpuMs = 0
    tracker.pidOf = () => 4242
    tracker.inspect = async () => {
      if (spendsCpu()) cpuMs += 1_000
      return {
        at: Date.now(),
        shells: new Map([
          [
            'btoolu_wait',
            {
              pid: 1,
              ageMs: 5 * 3600_000,
              listening: false,
              cpuMsByPid: new Map([[1, cpuMs]]),
              outputBytes: 0
            }
          ]
        ])
      }
    }
    await tracker.reportTurnEnd(tabId, [{ id: 'btoolu_wait', type: 'shell' }])
    return tracker
  }

  const PAST_THE_ONLY_WAITING_MARK_MS = ONLY_WAITS_MS + SERVER_QUIET_MS * 2 + SCAN_MS * 2

  it('a long job that listens on nothing is work however old it is while it spends CPU', async () => {
    const tracker = await aCommandThatListensOnNothing('tabL6', () => true)
    await sleep(PAST_THE_ONLY_WAITING_MARK_MS)
    expect(status(tracker, 'tabL6')).toBe('working')
    expect(parked(tracker, 'tabL6')).toEqual([
      { id: 'btoolu_wait', kind: 'command', label: WAIT_LOOP, state: 'working', stoppable: true }
    ])
  }, 20_000)

  it('a stretch the session worked through with nobody looking at its commands counts as one quiet window at most, not as all the time it lasted', async () => {
    const tracker = await aCommandThatListensOnNothing('tabL6g', () => false)
    await sleep(SCAN_MS * 2)
    const pidOf = tracker.pidOf
    tracker.pidOf = () => undefined
    await sleep(ONLY_WAITS_MS + SERVER_QUIET_MS)
    tracker.pidOf = pidOf
    await sleep(SERVER_QUIET_MS + SCAN_MS * 2)
    expect(parked(tracker, 'tabL6g')).toEqual([
      { id: 'btoolu_wait', kind: 'command', label: WAIT_LOOP, state: 'working', stoppable: true }
    ])
  }, 20_000)

  it('a command that listens on nothing and stays quiet past the only-waiting mark still holds the turn, marked as only waiting, until the session is told to check it', async () => {
    const tracker = await aCommandThatListensOnNothing('tabL6q', () => false)
    await sleep(PAST_THE_ONLY_WAITING_MARK_MS)
    expect(status(tracker, 'tabL6q')).toBe('working')
    expect(parked(tracker, 'tabL6q')).toEqual([
      {
        id: 'btoolu_wait',
        kind: 'command',
        label: WAIT_LOOP,
        state: 'working',
        quietMs: 0,
        stoppable: true
      }
    ])
  }, 20_000)

  it('once the session was told to check it, a command still only waiting is parked as waiting and the turn-end lands; spending CPU again makes it work again', async () => {
    let spends = false
    const tracker = await aCommandThatListensOnNothing('tabL6t', () => spends)
    await sleep(PAST_THE_ONLY_WAITING_MARK_MS)
    runtimeOf(tracker).toldToCheck('tabL6t', ['btoolu_wait'])
    await waitFor(tracker, (s) => s.tabId === 'tabL6t' && s.status === 'waiting', SILENCE_MS)
    expect(parked(tracker, 'tabL6t')).toEqual([
      {
        id: 'btoolu_wait',
        kind: 'waiter',
        label: WAIT_LOOP,
        state: 'waiting',
        quietMs: 0,
        stoppable: true
      }
    ])
    spends = true
    await waitFor(tracker, (s) => s.tabId === 'tabL6t' && s.status === 'working', SILENCE_MS)
    expect(parked(tracker, 'tabL6t')).toEqual([
      { id: 'btoolu_wait', kind: 'command', label: WAIT_LOOP, state: 'working', stoppable: true }
    ])
  }, 20_000)

  it('a command told to check that worked and went quiet again is parked again with no second telling', async () => {
    let spends = false
    const tracker = await aCommandThatListensOnNothing('tabL6r', () => spends)
    await sleep(PAST_THE_ONLY_WAITING_MARK_MS)
    runtimeOf(tracker).toldToCheck('tabL6r', ['btoolu_wait'])
    await waitFor(tracker, (s) => s.tabId === 'tabL6r' && s.status === 'waiting', SILENCE_MS)
    spends = true
    await waitFor(tracker, (s) => s.tabId === 'tabL6r' && s.status === 'working', SILENCE_MS)
    spends = false
    await waitFor(
      tracker,
      (s) => s.tabId === 'tabL6r' && s.status === 'waiting',
      PAST_THE_ONLY_WAITING_MARK_MS + SILENCE_MS
    )
    expect(parked(tracker, 'tabL6r')).toEqual([
      {
        id: 'btoolu_wait',
        kind: 'waiter',
        label: WAIT_LOOP,
        state: 'waiting',
        quietMs: 0,
        stoppable: true
      }
    ])
  }, 25_000)
})
