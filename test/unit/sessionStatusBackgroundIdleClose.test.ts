import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-run-state-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import {
  IDLE_MS,
  IDLE_CLOSE_MS,
  MACHINE_ANSWER_TRUSTED_MS,
  SCAN_MS,
  runtimeOf,
  projectsRoot,
  newTracker,
  sleep,
  status,
  makeWorkspace,
  writeJsonl,
  appendJsonl,
  monitorAckRec,
  initialLines,
  waitFor,
  SID,
  bindCaughtUp,
  machineShell,
  tabWithACommand,
  commandUseRec,
  parked,
  stageAllClear,
  recordAutoCloses,
  idleSession,
  waitForClose,
  expectStays,
  useRunStateTrackers
} from './helpers/sessionStatusBackground'
import type { ToolShellOnMachine } from '../../src/agents/claude/main/machineToolShells'

useRunStateTrackers()

// CC§12
describe('auto-closing an idle session: every reason to keep it is read fresh at close time, and one still there only postpones', () => {
  it('closes an idle session nothing is holding — once', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    stageAllClear(tracker)
    const closes = await idleSession(tracker, 'tabA1', cwd)
    await waitForClose(closes, 'tabA1')
    await sleep(IDLE_CLOSE_MS + 300)
    expect(closes).toEqual(['tabA1'])
  }, 15_000)

  it('never closes a session that has never said anything (no status at all)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    stageAllClear(tracker)
    const closes = recordAutoCloses(tracker)
    tracker.track('tabA2', cwd)
    await sleep(IDLE_MS + IDLE_CLOSE_MS * 2 + 300)
    expect(closes).toEqual([])
  }, 10_000)

  it('never closes the tab the user is looking at', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    stageAllClear(tracker)
    runtimeOf(tracker).activeTabId = () => 'tabA3'
    const closes = await idleSession(tracker, 'tabA3', cwd)
    await expectStays(closes)
  }, 10_000)

  // CC§8
  it('never closes a session that has a wakeup scheduled (a /loop between ticks), and closes it once the loop is done', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    stageAllClear(tracker)
    const closes = recordAutoCloses(tracker)
    await bindCaughtUp(tracker, 'tabA9', cwd, initialLines(cwd))
    tracker.setSessionCrons('tabA9', [
      { id: '8044b6e3', schedule: '4 15 * * *', recurring: false, prompt: '/loop' }
    ])
    await waitFor(tracker, (s) => s.tabId === 'tabA9' && s.status === 'idle', 5000)
    await expectStays(closes)
    tracker.setSessionCrons('tabA9', [])
    await waitForClose(closes, 'tabA9')
  }, 20_000)

  // CC§9
  it('never closes a session whose programs are still running on their own', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    stageAllClear(tracker)
    tracker.leftBehind = (sid) => sid === SID
    const closes = await idleSession(tracker, 'tabA10', cwd)
    await expectStays(closes)
  }, 10_000)

  it('closes an idle remote session whose machine has told of no command of its own, though this Mac cannot see its processes', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    stageAllClear(tracker)
    tracker.inspect = async () => null
    const closes = recordAutoCloses(tracker)
    tracker.track('tabA4', cwd, { host: 'devbox', projectsRoot, tmuxName: 'k-' + SID })
    const file = writeJsonl(cwd, SID, initialLines(cwd))
    tracker.bindSession('tabA4', file, SID, cwd)
    await waitFor(tracker, (s) => s.tabId === 'tabA4' && s.status === 'idle', 5000)
    await waitForClose(closes, 'tabA4')
  }, 10_000)

  it('never closes a session holding something parked (a Monitor badge)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    stageAllClear(tracker)
    const closes = recordAutoCloses(tracker)
    const file = await bindCaughtUp(tracker, 'tabA5', cwd, initialLines(cwd))
    tracker.setStatus('tabA5', 'working')
    appendJsonl(file, [
      commandUseRec('toolu_mon', cwd, 'tail -f /tmp/bot.log', 'Monitor'),
      monitorAckRec('toolu_mon', cwd)
    ])
    await tracker.reportTurnEnd('tabA5', [{ id: 'mtoolu_mon', type: 'shell' }])
    await waitFor(tracker, (s) => s.tabId === 'tabA5' && s.status === 'idle', 5000)
    await expectStays(closes)
    expect(parked(tracker, 'tabA5')).toBeDefined()
  }, 10_000)

  it('holds a tab with an unsaved edit at the first window, and closes it at the next', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    stageAllClear(tracker)
    let dirty = new Set(['tabA6'])
    runtimeOf(tracker).heldTabs = () => dirty
    const closes = await idleSession(tracker, 'tabA6', cwd)
    await expectStays(closes)

    dirty = new Set<string>()
    await waitForClose(closes, 'tabA6')
  }, 15_000)

  it('never closes a tab whose approval is still unanswered, and closes it once answered', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    stageAllClear(tracker)
    let unanswered = true
    runtimeOf(tracker).needsUser = () => unanswered
    const closes = await idleSession(tracker, 'tabA12', cwd)
    await expectStays(closes)

    unanswered = false
    await waitForClose(closes, 'tabA12')
  }, 15_000)

  it('restarts the clock while it is being typed into, and closes once that stops', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    stageAllClear(tracker)
    const closes = await idleSession(tracker, 'tabA7', cwd)
    const typing = setInterval(() => runtimeOf(tracker).noteActivity('tabA7'), IDLE_CLOSE_MS / 2)
    await expectStays(closes)
    clearInterval(typing)
    await waitForClose(closes, 'tabA7')
  }, 15_000)

  // CC§8
  it.each(['this Mac', 'another machine'] as const)(
    'never closes a session on %s that asks a question while a command it started in the same turn still runs, nor once Koloft can no longer look, however long, and closes it once the command is seen to have ended',
    async (where) => {
      const tab = where === 'this Mac' ? 'tabA8' : 'tabA13'
      let seen: ToolShellOnMachine[] | null = [machineShell('btoolu_r')]
      const { tracker, stop } = await tabWithACommand(tab, where, () => seen)
      try {
        const { inspect } = tracker
        stageAllClear(tracker)
        tracker.inspect = inspect
        const closes = recordAutoCloses(tracker)
        await sleep(SCAN_MS * 2)
        tracker.setStatus(tab, 'approval')
        await expectStays(closes)

        seen = null
        await sleep(MACHINE_ANSWER_TRUSTED_MS)
        await expectStays(closes)
        expect(status(tracker, tab)).toBe('approval')

        seen = []
        await waitForClose(closes, tab)
      } finally {
        stop()
      }
    },
    20_000
  )

  it('refuses when it is typed into while the process table is still being read', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    stageAllClear(tracker)
    let finishLook: () => void = () => {}
    let lookStarted: () => void = () => {}
    const looking = new Promise<void>((r) => (lookStarted = r))
    tracker.inspect = async () => {
      lookStarted()
      await new Promise<void>((r) => (finishLook = r))
      return { at: Date.now(), shells: new Map() }
    }
    const closes = await idleSession(tracker, 'tabA11', cwd)
    await looking
    runtimeOf(tracker).noteActivity('tabA11')
    finishLook()
    await expectStays(closes)
  }, 10_000)

  it('drops the pending close the moment the session goes back to work', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    stageAllClear(tracker)
    const closes = await idleSession(tracker, 'tabA10', cwd)
    tracker.setStatus('tabA10', 'working')
    await expectStays(closes)
  }, 10_000)
})
