import { describe, it, expect, vi } from 'vitest'
import path from 'path'
import type {
  ToolShellOnMachine,
  ToolShellsOnMachine
} from '../../src/agents/claude/main/machineToolShells'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-run-state-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import {
  HOLD_MS,
  SILENCE_MS,
  SCAN_MS,
  RESUME_MS,
  TEAMMATE_QUIET_MS,
  PROCS_SCAN_MS,
  ROOM_FOR_A_SCAN_LATE_UNDER_LOAD_MS,
  MACHINE_ANSWER_TRUSTED_MS,
  type SessionTracker,
  sessionEventFromHook,
  runtimeOf,
  projectsRoot,
  newTracker,
  sleep,
  makeWorkspace,
  writeJsonl,
  appendJsonl,
  writeSubagentJsonl,
  agentTaskId,
  spawnRec,
  shellAckRec,
  shellEndedRec,
  taskStopRec,
  attachNotifRec,
  interruptRec,
  subagentRec,
  initialLines,
  status,
  waitFor,
  SID,
  bindCaughtUp,
  machineSaid,
  machineShell,
  stageProcs,
  commandUseRec,
  writeTeammateJsonl,
  parked,
  useRunStateTrackers,
  ONLY_WAITS_MS,
  SERVER_QUIET_MS
} from './helpers/sessionStatusBackground'

useRunStateTrackers()

// CC§8
describe('run-state from the typed task list: each task judged by what it is, and what is parked shows as a badge, not the dot', () => {
  it('a running background subagent is listed by the description its Agent call gave', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL7', cwd, initialLines(cwd))
    tracker.setStatus('tabL7', 'working')
    appendJsonl(file, [
      commandUseRec('toolu_ag', cwd, { description: 'Review the diff' }, 'Agent'),
      spawnRec('toolu_ag', cwd)
    ])
    await tracker.reportTurnEnd('tabL7', [{ id: 'atoolu_ag', type: 'subagent' }])
    expect(status(tracker, 'tabL7')).toBe('working')
    expect(parked(tracker, 'tabL7')).toEqual([
      { id: 'atoolu_ag', kind: 'agent', label: 'Review the diff', state: 'working' }
    ])
  })

  it('a reported shell is trusted when the OS cannot be asked (no pid wired)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabL5', cwd, initialLines(cwd))
    tracker.setStatus('tabL5', 'working')
    await tracker.reportTurnEnd('tabL5', [{ id: 'bunknown', type: 'shell' }])
    expect(status(tracker, 'tabL5')).toBe('working')
  })

  it("a remote session's reported shell is trusted: this Mac cannot see the machine", async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    tracker.track('tabL5R', cwd, {
      host: 'devbox',
      projectsRoot,
      tmuxName: 'k-' + SID
    })
    const file = writeJsonl(cwd, SID, initialLines(cwd))
    tracker.bindSession('tabL5R', file, SID, cwd)
    await waitFor(tracker, (s) => s.tabId === 'tabL5R' && s.title === 'do some work')
    stageProcs(tracker, {})
    tracker.setStatus('tabL5R', 'working')
    await tracker.reportTurnEnd('tabL5R', [{ id: 'bremote', type: 'shell' }])
    expect(status(tracker, 'tabL5R')).toBe('working')
  })

  it('teammates work while a transcript of theirs grows, and are parked idle once quiet', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabL6', cwd, initialLines(cwd))
    stageProcs(tracker, {})
    writeTeammateJsonl(cwd, SID, 'tm1', [subagentRec(Date.now())])
    await sleep(SCAN_MS + 150)
    tracker.setStatus('tabL6', 'working')
    await tracker.reportTurnEnd('tabL6', [
      { id: 'ttm1', type: 'teammate' },
      { id: 'ttm2', type: 'teammate' }
    ])
    expect(status(tracker, 'tabL6')).toBe('working')
    await waitFor(tracker, (s) => s.tabId === 'tabL6' && s.status === 'waiting', 6000)
    expect(parked(tracker, 'tabL6')).toEqual([
      { id: 'teammates', kind: 'teammate', label: '2 idle', state: 'waiting' }
    ])
  }, 10_000)

  it('a tool call in flight (a shell the list does not name) holds a quiet teammate as working', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabL18', cwd, initialLines(cwd))
    stageProcs(tracker, { bfg: { ageMs: 0 } })
    tracker.setStatus('tabL18', 'working')
    await tracker.reportTurnEnd('tabL18', [{ id: 'ttm1', type: 'teammate' }])
    expect(status(tracker, 'tabL18')).toBe('working')
    await sleep(TEAMMATE_QUIET_MS + SCAN_MS + 100)
    expect(status(tracker, 'tabL18')).toBe('working')
    stageProcs(tracker, {})
    await waitFor(tracker, (s) => s.tabId === 'tabL18' && s.status === 'waiting', 6000)
    expect(parked(tracker, 'tabL18')).toEqual([
      { id: 'teammates', kind: 'teammate', label: '1 idle', state: 'waiting' }
    ])
  }, 10_000)

  it('a tool call in flight holds a quiet subagent as working past the silence cap, and the dot rests once that call ends', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabL18a', cwd, initialLines(cwd))
    writeSubagentJsonl(cwd, SID, 'agent-a1.jsonl', [subagentRec(Date.now())])
    stageProcs(tracker, { bfg: { ageMs: 0 } })
    tracker.setStatus('tabL18a', 'working')
    await tracker.reportTurnEnd('tabL18a', [{ id: 'a1', type: 'subagent' }])
    await sleep(SILENCE_MS + SCAN_MS + 200)
    expect(status(tracker, 'tabL18a')).toBe('working')
    expect(parked(tracker, 'tabL18a')).toEqual([
      { id: 'a1', kind: 'agent', label: 'subagent', state: 'working' }
    ])
    stageProcs(tracker, {})
    await waitFor(tracker, (s) => s.tabId === 'tabL18a' && s.status === 'waiting', 6000)
    expect(parked(tracker, 'tabL18a')).toBeUndefined()
  }, 12_000)

  it("on a remote tab, a tool call in flight the machine's heartbeat reports for this session holds a quiet subagent as working past the silence cap, even when the machine cannot list programs (no ps), and the dot rests once the machine no longer reports it", async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    tracker.track('tabL18r', cwd, { host: 'devbox', projectsRoot, tmuxName: 'k-' + SID })
    const file = writeJsonl(cwd, SID, initialLines(cwd))
    tracker.bindSession('tabL18r', file, SID, cwd)
    await waitFor(tracker, (s) => s.tabId === 'tabL18r' && s.title === 'do some work')
    writeSubagentJsonl(cwd, SID, 'agent-a1.jsonl', [subagentRec(Date.now())])
    tracker.toolShellsOnMachineSaid(
      'devbox',
      machineSaid([machineShell('bfg'), machineShell('bzz', {}, 'another-session')], false),
      Date.now()
    )
    tracker.setStatus('tabL18r', 'working')
    await tracker.reportTurnEnd('tabL18r', [{ id: 'a1', type: 'subagent' }])
    await sleep(SILENCE_MS + SCAN_MS + 200)
    expect(status(tracker, 'tabL18r')).toBe('working')
    tracker.toolShellsOnMachineSaid(
      'devbox',
      machineSaid([machineShell('bzz', {}, 'another-session')], false),
      Date.now()
    )
    await waitFor(tracker, (s) => s.tabId === 'tabL18r' && s.status === 'waiting', 6000)
    expect(parked(tracker, 'tabL18r')).toBeUndefined()
  }, 12_000)

  async function remoteTabWithAShell(tabId: string, command: string): Promise<SessionTracker> {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    tracker.track(tabId, cwd, { host: 'devbox', projectsRoot, tmuxName: 'k-' + SID })
    const file = writeJsonl(cwd, SID, initialLines(cwd))
    tracker.bindSession(tabId, file, SID, cwd)
    await waitFor(tracker, (s) => s.tabId === tabId && s.title === 'do some work')
    appendJsonl(file, [commandUseRec('toolu_r', cwd, command), shellAckRec('toolu_r', cwd)])
    return tracker
  }

  function heartbeats(tracker: SessionTracker, says: () => ToolShellsOnMachine | null): () => void {
    const beat = setInterval(
      () => tracker.toolShellsOnMachineSaid('devbox', says(), Date.now()),
      PROCS_SCAN_MS / 2
    )
    return () => clearInterval(beat)
  }

  function claudeWrites(tracker: SessionTracker, tabId: string, line: unknown): void {
    appendJsonl(tracker.infoOf(tabId)!.jsonlPath!, [line])
  }

  it("on a remote tab, a reported shell the machine's heartbeat keeps finding holds working past the silence cap, a heartbeat taken before the turn ended does not end it, and the dot rests once Claude says it ended", async () => {
    const tracker = await remoteTabWithAShell('tabR1', 'npm test')
    tracker.toolShellsOnMachineSaid('devbox', machineSaid([]), Date.now())
    await sleep(5)
    tracker.setStatus('tabR1', 'working')
    await tracker.reportTurnEnd('tabR1', [{ id: 'btoolu_r', type: 'shell' }])
    expect(status(tracker, 'tabR1')).toBe('working')
    let running = true
    const stop = heartbeats(tracker, () => machineSaid(running ? [machineShell('btoolu_r')] : []))
    try {
      await sleep(SILENCE_MS + SCAN_MS * 2 + 200)
      expect(status(tracker, 'tabR1')).toBe('working')
      expect(parked(tracker, 'tabR1')).toEqual([
        { id: 'btoolu_r', kind: 'command', label: 'npm test', state: 'working', stoppable: true }
      ])
      running = false
      claudeWrites(tracker, 'tabR1', shellEndedRec('toolu_r'))
      await waitFor(tracker, (s) => s.tabId === 'tabR1' && s.status === 'waiting', 6000)
      expect(parked(tracker, 'tabR1')).toBeUndefined()
    } finally {
      stop()
    }
  }, 12_000)

  it('on a remote tab, a reported shell that listens on a port and has gone quiet is a server: parked, and the turn-end lands, as on a local tab', async () => {
    const tracker = await remoteTabWithAShell('tabR2', 'python3 -m http.server 4179')
    const stop = heartbeats(tracker, () =>
      machineSaid([machineShell('btoolu_r', { listening: true, cpuMsByPid: new Map([[1, 100]]) })])
    )
    try {
      await sleep(PROCS_SCAN_MS)
      tracker.setStatus('tabR2', 'working')
      await tracker.reportTurnEnd('tabR2', [{ id: 'btoolu_r', type: 'shell' }])
      expect(status(tracker, 'tabR2')).toBe('working')
      await waitFor(tracker, (s) => s.tabId === 'tabR2' && s.status === 'waiting', 6000)
      expect(parked(tracker, 'tabR2')).toEqual([
        {
          id: 'btoolu_r',
          kind: 'server',
          stoppable: true,
          label: 'python3 -m http.server 4179',
          state: 'waiting',
          ageMs: 0
        }
      ])
    } finally {
      stop()
    }
  }, 12_000)

  it('on a remote tab, a reported shell quiet past the only-waiting mark holds the turn until the session is told to check it, then is parked as waiting, as on a local tab, and stays parked through a spell the machine cannot be reached and after it answers again', async () => {
    const tracker = await remoteTabWithAShell('tabR4', 'until [ -f done ]; do sleep 15; done')
    let reachable = true
    const stop = heartbeats(tracker, () =>
      reachable ? machineSaid([machineShell('btoolu_r')]) : null
    )
    try {
      await sleep(PROCS_SCAN_MS)
      tracker.setStatus('tabR4', 'working')
      await tracker.reportTurnEnd('tabR4', [{ id: 'btoolu_r', type: 'shell' }])
      await sleep(ONLY_WAITS_MS + SERVER_QUIET_MS * 2 + SCAN_MS * 2)
      expect(status(tracker, 'tabR4')).toBe('working')
      expect(parked(tracker, 'tabR4')).toEqual([
        {
          id: 'btoolu_r',
          kind: 'command',
          stoppable: true,
          label: 'until [ -f done ]; do sleep 15; done',
          state: 'working',
          quietMs: 0
        }
      ])
      runtimeOf(tracker).toldToCheck('tabR4', ['btoolu_r'])
      await waitFor(tracker, (s) => s.tabId === 'tabR4' && s.status === 'waiting', SILENCE_MS)
      expect(parked(tracker, 'tabR4')).toEqual([
        {
          id: 'btoolu_r',
          kind: 'waiter',
          stoppable: true,
          label: 'until [ -f done ]; do sleep 15; done',
          state: 'waiting',
          quietMs: 0
        }
      ])
      const keptWaiting = [
        {
          id: 'btoolu_r',
          kind: 'waiter',
          label: 'until [ -f done ]; do sleep 15; done',
          state: 'waiting'
        }
      ]
      reachable = false
      await sleep(MACHINE_ANSWER_TRUSTED_MS + SCAN_MS * 2)
      expect(status(tracker, 'tabR4')).not.toBe('working')
      expect(parked(tracker, 'tabR4')).toEqual(keptWaiting)
      reachable = true
      await sleep(SERVER_QUIET_MS + SCAN_MS * 2)
      expect(status(tracker, 'tabR4')).not.toBe('working')
      expect(parked(tracker, 'tabR4')).toMatchObject([
        { id: 'btoolu_r', kind: 'waiter', stoppable: true }
      ])
    } finally {
      stop()
    }
  }, 30_000)

  it("on a remote tab, heartbeats that could not reach the machine keep the machine's last answer, even past the silence cap, and only once that answer is too old to trust is a reported shell held no longer than the silence cap, as before the machine could be asked", async () => {
    const tracker = await remoteTabWithAShell('tabR3', 'npm test')
    tracker.toolShellsOnMachineSaid('devbox', machineSaid([machineShell('btoolu_r')]), Date.now())
    const answeredAt = Date.now()
    const stop = heartbeats(tracker, () => null)
    try {
      tracker.setStatus('tabR3', 'working')
      await tracker.reportTurnEnd('tabR3', [{ id: 'btoolu_r', type: 'shell' }])
      await sleep(SILENCE_MS + SCAN_MS * 2 + 200)
      expect(status(tracker, 'tabR3')).toBe('working')
      await waitFor(
        tracker,
        (s) => s.tabId === 'tabR3' && s.status === 'waiting',
        MACHINE_ANSWER_TRUSTED_MS + SCAN_MS * 4
      )
      expect(Date.now() - answeredAt).toBeGreaterThanOrEqual(MACHINE_ANSWER_TRUSTED_MS)
    } finally {
      stop()
    }
  }, 12_000)

  it('on a remote tab Koloft attached to again after a restart, a task the last turn before it listed and the machine still finds running holds the tab as working, as the stop that listed it did', async () => {
    const tracker = await remoteTabWithAShell('tabRA1', 'npm test')
    const stop = heartbeats(tracker, () => machineSaid([machineShell('btoolu_r')]))
    try {
      await sleep(PROCS_SCAN_MS)
      await tracker.rememberTasksItsLastTurnLeft('tabRA1', [{ id: 'btoolu_r', type: 'shell' }])
      expect(status(tracker, 'tabRA1')).toBe('working')
      expect(parked(tracker, 'tabRA1')).toEqual([
        { id: 'btoolu_r', kind: 'command', label: 'npm test', state: 'working', stoppable: true }
      ])
    } finally {
      stop()
    }
  })

  it('on a remote tab Koloft attached to again after a restart, a task the last turn before it listed that Claude has since said ended does not hold the tab', async () => {
    const tracker = await remoteTabWithAShell('tabRA2', 'npm test')
    claudeWrites(tracker, 'tabRA2', shellEndedRec('toolu_r'))
    tracker.toolShellsOnMachineSaid('devbox', machineSaid([]), Date.now())
    await tracker.rememberTasksItsLastTurnLeft('tabRA2', [{ id: 'btoolu_r', type: 'shell' }])
    expect(status(tracker, 'tabRA2')).toBe('waiting')
    expect(parked(tracker, 'tabRA2')).toBeUndefined()
  })

  const BUILD_THEN_EXEC_TO_A_FILE = 'npm run build && exec node run.mjs > run.log 2>&1'
  const LEFT_BY_THE_TURN = [{ id: 'btoolu_r', type: 'shell' }]

  async function tabWithACommand(
    tabId: string,
    where: 'this Mac' | 'another machine',
    shellsSeen: () => ToolShellOnMachine[] | null
  ): Promise<{ tracker: SessionTracker; stop: () => void }> {
    if (where === 'another machine') {
      const tracker = await remoteTabWithAShell(tabId, BUILD_THEN_EXEC_TO_A_FILE)
      const stop = heartbeats(tracker, () => {
        const seen = shellsSeen()
        return seen && machineSaid(seen)
      })
      await sleep(PROCS_SCAN_MS)
      return { tracker, stop }
    }
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, tabId, cwd, initialLines(cwd))
    appendJsonl(file, [
      commandUseRec('toolu_r', cwd, BUILD_THEN_EXEC_TO_A_FILE),
      shellAckRec('toolu_r', cwd)
    ])
    tracker.pidOf = () => 4242
    tracker.inspect = async (_, isOurs) => {
      const seen = shellsSeen()?.filter(({ output }) => isOurs(output))
      if (!seen) return null
      const shells = seen.map(
        ({ output, ...sh }) => [path.basename(output, '.output'), sh] as const
      )
      return { at: Date.now(), shells: new Map(shells) }
    }
    return { tracker, stop: () => {} }
  }

  it('on this Mac, a quiet command the session was told to check and kept holds the turn that ends while the processes cannot be read, and is parked again once they can', async () => {
    let readable = true
    const { tracker } = await tabWithACommand('tabKeptBlind', 'this Mac', () =>
      readable ? [machineShell('btoolu_r')] : null
    )
    tracker.setStatus('tabKeptBlind', 'working')
    await tracker.reportTurnEnd('tabKeptBlind', LEFT_BY_THE_TURN)
    runtimeOf(tracker).toldToCheck('tabKeptBlind', ['btoolu_r'])
    await waitFor(tracker, (s) => s.tabId === 'tabKeptBlind' && s.status === 'waiting', 6000)
    readable = false
    tracker.setStatus('tabKeptBlind', 'working')
    await tracker.reportTurnEnd('tabKeptBlind', LEFT_BY_THE_TURN)
    expect(status(tracker, 'tabKeptBlind')).toBe('working')
    readable = true
    await waitFor(tracker, (s) => s.tabId === 'tabKeptBlind' && s.status === 'waiting', 6000)
    expect(parked(tracker, 'tabKeptBlind')).toMatchObject([{ id: 'btoolu_r', kind: 'waiter' }])
  }, 15_000)

  for (const where of ['this Mac', 'another machine'] as const) {
    it.each([
      [
        'killed in its /tasks menu, with no turn after',
        (tracker: SessionTracker, tabId: string) =>
          claudeWrites(tracker, tabId, shellEndedRec('toolu_r', 'killed')),
        'k'
      ],
      [
        'stopped by its own TaskStop, which sends no notification',
        (tracker: SessionTracker, tabId: string) =>
          claudeWrites(tracker, tabId, taskStopRec('toolu_r', '/ws', BUILD_THEN_EXEC_TO_A_FILE)),
        's'
      ],
      [
        'stopped by the TaskStop of a helper, which only the transcript of the helper tells',
        (tracker: SessionTracker, tabId: string) =>
          writeSubagentJsonl(tracker.infoOf(tabId)!.cwd, SID, 'agent-helper.jsonl', [
            taskStopRec('toolu_r', '/ws', BUILD_THEN_EXEC_TO_A_FILE)
          ]),
        'h'
      ]
    ])(
      `on ${where}, a command that sends its output to a file with exec, so that no process shows it any more, holds working past the silence cap, listed as running, until Claude says it was %s`,
      async (_, claudeSaysSo, id) => {
        const tabId = `tabX${where}${id}`
        let building = true
        const { tracker, stop } = await tabWithACommand(tabId, where, () =>
          building ? [machineShell('btoolu_r')] : []
        )
        try {
          tracker.setStatus(tabId, 'working')
          await tracker.reportTurnEnd(tabId, LEFT_BY_THE_TURN)
          const edges: string[] = []
          runtimeOf(tracker).on('status', (e: { next: string }) => edges.push(e.next))
          building = false
          await sleep(SILENCE_MS + SCAN_MS * 4)
          expect(edges).toEqual([])
          expect(status(tracker, tabId)).toBe('working')
          expect(parked(tracker, tabId)).toEqual([
            {
              id: 'btoolu_r',
              kind: 'command',
              label: BUILD_THEN_EXEC_TO_A_FILE,
              state: 'working'
            }
          ])
          claudeSaysSo(tracker, tabId)
          await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'waiting', SILENCE_MS)
          expect(parked(tracker, tabId)).toBeUndefined()
        } finally {
          stop()
        }
      },
      12_000
    )

    // CC§8
    it(`on ${where}, a command that outlives a /clear goes on as before once the new conversation's Stop lists it, though it writes into the old session's folder: working under its command, then parked as a server Koloft can stop, until the new transcript says it ended; one the Stop does not list is not this tab's`, async () => {
      const tabId = `tabClear${where}`
      let serves = false
      const { tracker, stop } = await tabWithACommand(tabId, where, () => [
        machineShell('btoolu_r', { pid: 77, listening: serves }),
        machineShell('bunlisted')
      ])
      try {
        await tracker.reportTurnEnd(tabId, LEFT_BY_THE_TURN)
        const { cwd } = tracker.infoOf(tabId)!
        const newSid = '33333333-3333-4333-8333-333333333333'
        tracker.bindSession(
          tabId,
          writeJsonl(cwd, newSid, initialLines(cwd)),
          newSid,
          cwd,
          '',
          'clear'
        )
        tracker.setStatus(tabId, 'working')
        await tracker.reportTurnEnd(tabId, LEFT_BY_THE_TURN)
        await sleep(SCAN_MS * 2)
        expect(status(tracker, tabId)).toBe('working')
        const item = { id: 'btoolu_r', label: BUILD_THEN_EXEC_TO_A_FILE, stoppable: true }
        expect(parked(tracker, tabId)).toMatchObject([{ ...item, kind: 'command' }])
        serves = true
        await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'waiting', 6000)
        expect(parked(tracker, tabId)).toMatchObject([{ ...item, kind: 'server' }])
        expect(tracker.shellOfTask(tabId, 'btoolu_r')).toBe(77)
        expect(tracker.shellOfTask(tabId, 'bunlisted')).toBeUndefined()
        claudeWrites(tracker, tabId, shellEndedRec('toolu_r'))
        await waitFor(tracker, (s) => s.tabId === tabId && !s.background, 6000)
      } finally {
        stop()
      }
    }, 15_000)

    it(`on ${where}, a command the session was told to check and kept stays parked as waiting once its process can no longer be found, until Claude says it ended`, async () => {
      const tabId = `tabKept${where}`
      let waiting = true
      const { tracker, stop } = await tabWithACommand(tabId, where, () =>
        waiting ? [machineShell('btoolu_r')] : []
      )
      try {
        tracker.setStatus(tabId, 'working')
        await tracker.reportTurnEnd(tabId, LEFT_BY_THE_TURN)
        runtimeOf(tracker).toldToCheck(tabId, ['btoolu_r'])
        await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'waiting', 6000)
        waiting = false
        await sleep(SCAN_MS * 2)
        const keptWaiting = [{ id: 'btoolu_r', kind: 'waiter', state: 'waiting' }]
        expect(parked(tracker, tabId)).toMatchObject(keptWaiting)
        tracker.setStatus(tabId, 'working')
        await tracker.reportTurnEnd(tabId, LEFT_BY_THE_TURN)
        expect(status(tracker, tabId)).toBe('waiting')
        expect(parked(tracker, tabId)).toMatchObject(keptWaiting)
        claudeWrites(tracker, tabId, shellEndedRec('toolu_r'))
        await waitFor(tracker, (s) => s.tabId === tabId && !s.background, 6000)
      } finally {
        stop()
      }
    }, 15_000)

    it(`on ${where}, a command the session was told to check, that went back to work, stays on working through one look at the processes that fails and once its process can no longer be found, until Claude says it ended`, async () => {
      const tabId = `tabKeptWorks${where}`
      let phase: 'quiet' | 'works' | 'unseen' | 'gone' = 'quiet'
      let cpuMs = 0
      const { tracker, stop } = await tabWithACommand(tabId, where, () => {
        if (phase === 'unseen') return null
        if (phase === 'works') cpuMs += 1_000
        return phase === 'gone'
          ? []
          : [machineShell('btoolu_r', { cpuMsByPid: new Map([[1, cpuMs]]) })]
      })
      try {
        tracker.setStatus(tabId, 'working')
        await tracker.reportTurnEnd(tabId, LEFT_BY_THE_TURN)
        runtimeOf(tracker).toldToCheck(tabId, ['btoolu_r'])
        await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'waiting', 6000)
        phase = 'works'
        await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'working', 6000)
        const edges: string[] = []
        runtimeOf(tracker).on('status', (e: { next: string }) => edges.push(e.next))
        phase = 'unseen'
        await sleep(SCAN_MS * 2)
        expect(edges).toEqual([])
        phase = 'gone'
        await sleep(SILENCE_MS + SCAN_MS * 2)
        expect(edges).toEqual([])
        expect(parked(tracker, tabId)).toMatchObject([
          { id: 'btoolu_r', kind: 'command', state: 'working' }
        ])
        claudeWrites(tracker, tabId, shellEndedRec('toolu_r'))
        await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'waiting', 6000)
      } finally {
        stop()
      }
    }, 20_000)

    it.each([
      ['no process shows', () => []],
      ['its process shows', () => [machineShell('btoolu_r')]]
    ])(
      `on ${where}, past the silence cap, one look at the processes that fails does not rest a tab whose command %s; a long time without a look does, and the first look after it brings back working and the command`,
      async (what, seen) => {
        const tabId = `tabBlind${where}${what}`
        let looksThatFail = 0
        const { tracker, stop } = await tabWithACommand(tabId, where, () =>
          looksThatFail-- > 0 ? null : seen()
        )
        try {
          tracker.setStatus(tabId, 'working')
          await tracker.reportTurnEnd(tabId, LEFT_BY_THE_TURN)
          const edges: string[] = []
          runtimeOf(tracker).on('status', (e: { next: string }) => edges.push(e.next))
          await sleep(SILENCE_MS + SCAN_MS * 2)
          looksThatFail = 1
          await sleep(SCAN_MS * 3)
          expect(edges).toEqual([])
          looksThatFail = Infinity
          await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'waiting', 8000)
          looksThatFail = 0
          await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'working', 4000)
          expect(parked(tracker, tabId)).toMatchObject([
            { id: 'btoolu_r', kind: 'command', state: 'working' }
          ])
        } finally {
          stop()
        }
      },
      20_000
    )

    it(`on ${where}, a tab rested by a long time without a look at the processes stays at rest once they can be seen again when Claude said meanwhile that the command ended`, async () => {
      const tabId = `tabBlindEnded${where}`
      let blind = false
      const { tracker, stop } = await tabWithACommand(tabId, where, () => (blind ? null : []))
      try {
        tracker.setStatus(tabId, 'working')
        await tracker.reportTurnEnd(tabId, LEFT_BY_THE_TURN)
        blind = true
        await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'waiting', 8000)
        claudeWrites(tracker, tabId, shellEndedRec('toolu_r'))
        const edges: string[] = []
        runtimeOf(tracker).on('status', (e: { next: string }) => edges.push(e.next))
        blind = false
        await sleep(SCAN_MS * 4)
        expect(edges).not.toContain('working')
        expect(parked(tracker, tabId)).toBeUndefined()
      } finally {
        stop()
      }
    }, 15_000)

    it(`on ${where}, a parked server that ends does not bring the tab back to working in the moment before Claude says it ended`, async () => {
      const tabId = `tabServerEnds${where}`
      let up = true
      const { tracker, stop } = await tabWithACommand(tabId, where, () =>
        up ? [machineShell('btoolu_r', { listening: true })] : []
      )
      try {
        tracker.setStatus(tabId, 'working')
        await tracker.reportTurnEnd(tabId, LEFT_BY_THE_TURN)
        await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'waiting', 6000)
        const edges: string[] = []
        runtimeOf(tracker).on('status', (e: { next: string }) => edges.push(e.next))
        up = false
        await sleep(SCAN_MS * 2)
        claudeWrites(tracker, tabId, shellEndedRec('toolu_r', 'killed'))
        await waitFor(tracker, (s) => s.tabId === tabId && !s.background, 6000)
        expect(edges).not.toContain('working')
      } finally {
        stop()
      }
    }, 15_000)

    it(`on ${where}, a Stop whose list still names a command Claude already said ended does not hold the tab`, async () => {
      const tabId = `tabLate${where}`
      const { tracker, stop } = await tabWithACommand(tabId, where, () => [])
      try {
        tracker.setStatus(tabId, 'working')
        claudeWrites(tracker, tabId, shellEndedRec('toolu_r'))
        await tracker.reportTurnEnd(tabId, LEFT_BY_THE_TURN)
        expect(status(tracker, tabId)).toBe('waiting')
        expect(parked(tracker, tabId)).toBeUndefined()
      } finally {
        stop()
      }
    })

    it(`on ${where}, a Stop press that stopped nothing, the command having just replaced itself with exec, does not rest the tab: it stays listed as running`, async () => {
      const tabId = `tabMissed${where}`
      let building = true
      const { tracker, stop } = await tabWithACommand(tabId, where, () =>
        building ? [machineShell('btoolu_r')] : []
      )
      try {
        tracker.setStatus(tabId, 'working')
        await tracker.reportTurnEnd(tabId, LEFT_BY_THE_TURN)
        await sleep(HOLD_MS + SCAN_MS * 2)
        const edges: string[] = []
        runtimeOf(tracker).on('status', (e: { next: string }) => edges.push(e.next))
        building = false
        tracker.shellGone(tabId, 'btoolu_r', false)
        await sleep(SCAN_MS * 4)
        expect(edges).toEqual([])
        expect(parked(tracker, tabId)).toMatchObject([{ id: 'btoolu_r', state: 'working' }])
      } finally {
        stop()
      }
    }, 12_000)

    it(`on ${where}, a command Koloft itself stopped is gone from the tab at once and stays gone, though Claude has not said yet that it ended`, async () => {
      const tabId = `tabStop${where}`
      let running = true
      const { tracker, stop } = await tabWithACommand(tabId, where, () =>
        running ? [machineShell('btoolu_r')] : []
      )
      try {
        tracker.setStatus(tabId, 'working')
        await tracker.reportTurnEnd(tabId, LEFT_BY_THE_TURN)
        await sleep(HOLD_MS + SCAN_MS * 2)
        expect(status(tracker, tabId)).toBe('working')
        const edges: string[] = []
        runtimeOf(tracker).on('status', (e: { next: string }) => edges.push(e.next))
        running = false
        tracker.shellGone(tabId, 'btoolu_r', true)
        expect(status(tracker, tabId)).toBe('waiting')
        expect(parked(tracker, tabId)).toBeUndefined()
        await sleep(SCAN_MS * 4)
        expect(edges).not.toContain('working')
        expect(parked(tracker, tabId)).toBeUndefined()
      } finally {
        stop()
      }
    }, 12_000)
  }

  it('on a remote tab Koloft attached to again after a restart, a turn that starts while the tasks the last turn before it listed are looked at stays running', async () => {
    const tracker = await remoteTabWithAShell('tabRA3', 'npm test')
    const remembering = tracker.rememberTasksItsLastTurnLeft('tabRA3', [
      { id: 'd1', type: 'dream' }
    ])
    tracker.receive('tabRA3', sessionEventFromHook('prompt')!)
    await remembering
    expect(status(tracker, 'tabRA3')).toBe('working')
  })

  it('a fresh teammate spawn counts as activity before its transcript exists', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL7', cwd, initialLines(cwd))
    stageProcs(tracker, {})
    tracker.setStatus('tabL7', 'working')
    appendJsonl(file, [spawnRec('toolu_tm', cwd, 'teammate_spawned')])
    await tracker.reportTurnEnd('tabL7', [{ id: 'tnew', type: 'teammate' }])
    expect(status(tracker, 'tabL7')).toBe('working')
  })

  it('a subagent or a cloud session on the list holds working until the next report drops it', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabL8', cwd, initialLines(cwd))
    stageProcs(tracker, {})
    tracker.setStatus('tabL8', 'working')
    await tracker.reportTurnEnd('tabL8', [{ id: 'a1', type: 'subagent' }])
    expect(status(tracker, 'tabL8')).toBe('working')
    await tracker.reportTurnEnd('tabL8', [])
    expect(status(tracker, 'tabL8')).toBe('waiting')
    tracker.setStatus('tabL8', 'working')
    await tracker.reportTurnEnd('tabL8', [{ id: 'c1', type: 'cloud-session' }])
    expect(status(tracker, 'tabL8')).toBe('working')
    await tracker.reportTurnEnd('tabL8', [])
    expect(status(tracker, 'tabL8')).toBe('waiting')
  })

  it('housekeeping task types (dream, auto-mode scan, MCP watchers) are neither work nor a badge', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabL9', cwd, initialLines(cwd))
    tracker.setStatus('tabL9', 'working')
    await tracker.reportTurnEnd('tabL9', [
      { id: 'd1', type: 'dream' },
      { id: 's1', type: 'auto-mode-scan' },
      { id: 'w1', type: 'monitor' },
      { id: 'm2', type: 'monitor' },
      { id: 's2', type: 'monitor' }
    ])
    expect(status(tracker, 'tabL9')).toBe('waiting')
    expect(parked(tracker, 'tabL9')).toBeUndefined()
  })

  it('an idle nudge re-judges the reported list, so a live listed shell keeps it working', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabL10', cwd, initialLines(cwd))
    tracker.setStatus('tabL10', 'working')
    stageProcs(tracker, { bpre: { ageMs: 0 } })
    await tracker.reportTurnEnd('tabL10', [{ id: 'bpre', type: 'shell' }])
    expect(status(tracker, 'tabL10')).toBe('working')
    await tracker.reportTurnEnd('tabL10')
    expect(status(tracker, 'tabL10')).toBe('working')
  })

  it('an idle nudge cannot be held by a spawn ack the list has since replaced with an idle teammate', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL11', cwd, initialLines(cwd))
    stageProcs(tracker, {})
    tracker.setStatus('tabL11', 'working')
    appendJsonl(file, [spawnRec('toolu_mate', cwd, 'teammate_spawned')])
    await sleep(SCAN_MS + 150)
    await sleep(TEAMMATE_QUIET_MS + ROOM_FOR_A_SCAN_LATE_UNDER_LOAD_MS)
    await tracker.reportTurnEnd('tabL11', [{ id: 'tmate', type: 'teammate' }])
    expect(status(tracker, 'tabL11')).toBe('waiting')
    tracker.setStatus('tabL11', 'working')
    await tracker.reportTurnEnd('tabL11')
    expect(status(tracker, 'tabL11')).toBe('waiting')
  })

  it('a terminal task-notification retires its task from the reported list', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL12', cwd, initialLines(cwd))
    stageProcs(tracker, {})
    tracker.setStatus('tabL12', 'working')
    await tracker.reportTurnEnd('tabL12', [{ id: agentTaskId('x1'), type: 'subagent' }])
    expect(status(tracker, 'tabL12')).toBe('working')
    appendJsonl(file, [attachNotifRec('x1', cwd)])
    await waitFor(tracker, (s) => s.tabId === 'tabL12' && s.status === 'waiting', 6000)
  }, 10_000)

  it('a spawn acked after the report joins the list, so an Esc is judged on it', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL13', cwd, initialLines(cwd))
    stageProcs(tracker, {})
    tracker.setStatus('tabL13', 'working')
    await tracker.reportTurnEnd('tabL13', [])
    expect(status(tracker, 'tabL13')).toBe('waiting')
    tracker.setStatus('tabL13', 'working')
    stageProcs(tracker, { btoolu_esc: { ageMs: 0 } })
    appendJsonl(file, [
      commandUseRec('toolu_esc', cwd, 'npm run build'),
      shellAckRec('toolu_esc', cwd),
      interruptRec(cwd)
    ])
    await sleep(SCAN_MS + 200)
    expect(status(tracker, 'tabL13')).toBe('working')
    stageProcs(tracker, {})
    appendJsonl(file, [shellEndedRec('toolu_esc')])
    await waitFor(tracker, (s) => s.tabId === 'tabL13' && s.status === 'waiting', 6000)
  }, 10_000)

  it('a session boundary (/clear, /resume) drops the previous list and its badge', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL14', cwd, initialLines(cwd))
    tracker.setStatus('tabL14', 'working')
    stageProcs(tracker, { bsrv: { listening: true } })
    await tracker.reportTurnEnd('tabL14', [{ id: 'bsrv', type: 'shell' }])
    await waitFor(tracker, (s) => s.tabId === 'tabL14' && !!s.background, 6000)
    tracker.bindSession('tabL14', file, SID, cwd, '', 'clear')
    expect(parked(tracker, 'tabL14')).toBeUndefined()
    expect(status(tracker, 'tabL14')).toBe('waiting')
  }, 10_000)

  it("an Esc judges the shells of the interrupted turn on a FRESH OS view, not the previous turn's", async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL15', cwd, initialLines(cwd))
    tracker.setStatus('tabL15', 'working')
    stageProcs(tracker, { bold: { ageMs: 0 } })
    await tracker.reportTurnEnd('tabL15', [{ id: 'bold', type: 'shell' }])
    expect(status(tracker, 'tabL15')).toBe('working')
    await tracker.reportTurnEnd('tabL15', [])
    expect(status(tracker, 'tabL15')).toBe('waiting')
    tracker.setStatus('tabL15', 'working')
    stageProcs(tracker, { btoolu_new: { ageMs: 0 } })
    appendJsonl(file, [
      commandUseRec('toolu_new', cwd, 'npm run e2e'),
      shellAckRec('toolu_new', cwd),
      interruptRec(cwd)
    ])
    await sleep(SCAN_MS + 200)
    expect(status(tracker, 'tabL15')).toBe('working')
    expect(parked(tracker, 'tabL15')).toEqual([
      { id: 'btoolu_new', kind: 'command', label: 'npm run e2e', state: 'working', stoppable: true }
    ])
    stageProcs(tracker, {})
    appendJsonl(file, [shellEndedRec('toolu_new')])
    await waitFor(tracker, (s) => s.tabId === 'tabL15' && s.status === 'waiting', 6000)
  }, 10_000)
})

// CC§1
describe('a compaction the owner asked for', () => {
  const hook = (event: string) => sessionEventFromHook(event)!

  it('shows the session working while it compacts, then back to how it was', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabK1', cwd, initialLines(cwd))
    tracker.setStatus('tabK1', 'waiting')
    tracker.receive('tabK1', hook('compacting'))
    expect(status(tracker, 'tabK1')).toBe('working')
    tracker.receive('tabK1', hook('compacted'))
    expect(status(tracker, 'tabK1')).toBe('waiting')
  })

  it('a turn that starts before the compaction ends is not undone by it', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabK2', cwd, initialLines(cwd))
    tracker.setStatus('tabK2', 'waiting')
    tracker.receive('tabK2', hook('compacting'))
    tracker.receive('tabK2', hook('prompt'))
    tracker.receive('tabK2', hook('compacted'))
    expect(status(tracker, 'tabK2')).toBe('working')
  })

  it('neither the "/compact" line nor the summary Claude writes into the transcript is a new prompt, so neither can outlast the compaction as working', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabK4', cwd, initialLines(cwd))
    tracker.setStatus('tabK4', 'waiting')
    appendJsonl(file, [{ type: 'user', message: { role: 'user', content: '/compact' }, cwd }])
    await sleep(RESUME_MS * 2)
    expect(status(tracker, 'tabK4')).toBe('waiting')
    tracker.receive('tabK4', hook('compacting'))
    tracker.receive('tabK4', hook('compacted'))
    expect(status(tracker, 'tabK4')).toBe('waiting')
    appendJsonl(file, [
      {
        type: 'user',
        isCompactSummary: true,
        message: { role: 'user', content: 'This session is being continued from a previous …' },
        cwd
      }
    ])
    await sleep(RESUME_MS * 2)
    expect(status(tracker, 'tabK4')).toBe('waiting')
    appendJsonl(file, [
      {
        type: 'user',
        message: { role: 'user', content: 'a typed prompt' },
        origin: { kind: 'human' },
        cwd
      }
    ])
    await waitFor(tracker, (s) => s.tabId === 'tabK4' && s.status === 'working')
  })

  it('Claude compacting a finished session on its own, even twice over, moves no status and ends no turn', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabK5', cwd, initialLines(cwd))
    tracker.setStatus('tabK5', 'waiting')
    const edges: string[] = []
    runtimeOf(tracker).on('status', (e: { next: string }) => edges.push(`status ${e.next}`))
    runtimeOf(tracker).on('turn-over', (e: { over: boolean }) => edges.push(`over ${e.over}`))
    tracker.receive('tabK5', { type: 'compacting', trigger: 'auto' })
    tracker.receive('tabK5', { type: 'compacting', trigger: 'auto' })
    tracker.receive('tabK5', hook('compacted'))
    expect(status(tracker, 'tabK5')).toBe('waiting')
    expect(edges).toEqual([])
  })

  it('a session held working by background work after its turn is held again once the compaction ends', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabK6', cwd, initialLines(cwd))
    tracker.setStatus('tabK6', 'working')
    await tracker.reportTurnEnd('tabK6', [{ id: 'bunknown', type: 'shell' }])
    expect(runtimeOf(tracker).isHeldByBackground('tabK6')).toBe(true)
    tracker.receive('tabK6', hook('compacting'))
    tracker.receive('tabK6', hook('compacted'))
    expect(runtimeOf(tracker).isHeldByBackground('tabK6')).toBe(true)
  })

  it('a dialog and transcript lines during the compaction do not keep the session working once it ends', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabK8', cwd, initialLines(cwd))
    tracker.setStatus('tabK8', 'waiting')
    tracker.receive('tabK8', hook('compacting'))
    runtimeOf(tracker).showDialog('tabK8', true)
    expect(status(tracker, 'tabK8')).toBe('approval')
    appendJsonl(file, [
      {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'x' }] },
        cwd
      }
    ])
    await sleep(RESUME_MS * 2)
    runtimeOf(tracker).showDialog('tabK8', false)
    tracker.receive('tabK8', hook('compacted'))
    expect(status(tracker, 'tabK8')).toBe('waiting')
  })

  it('a second compacting before the first one ends still returns the session to how it was before both', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabK7', cwd, initialLines(cwd))
    tracker.setStatus('tabK7', 'waiting')
    tracker.receive('tabK7', hook('compacting'))
    tracker.receive('tabK7', hook('compacting'))
    tracker.receive('tabK7', hook('compacted'))
    expect(status(tracker, 'tabK7')).toBe('waiting')
  })

  it('a compaction in the middle of a turn leaves it working', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabK3', cwd, initialLines(cwd))
    tracker.setStatus('tabK3', 'working')
    tracker.receive('tabK3', hook('compacting'))
    tracker.receive('tabK3', hook('compacted'))
    expect(status(tracker, 'tabK3')).toBe('working')
  })
})

describe('what the rest of the app is told about a run state', () => {
  it('whoever hears a status change finds the new status already on the session’s row', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabT1', cwd, initialLines(cwd))
    const onTheRowWhenHeard: (string | undefined)[] = []
    runtimeOf(tracker).on('status', (e: { tabId: string }) => {
      if (e.tabId === 'tabT1') onTheRowWhenHeard.push(status(tracker, 'tabT1'))
    })
    tracker.setStatus('tabT1', 'working')
    tracker.setStatus('tabT1', 'waiting')
    expect(onTheRowWhenHeard).toEqual(['working', 'waiting'])
  })
})
