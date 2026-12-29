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
  writeSubagentJsonl,
  writeTeammateJsonl,
  agentTaskId,
  spawnRec,
  queueNotifRec,
  interruptRec,
  toolResultRec,
  promptRec,
  helperSaidRec,
  monitorAckRec,
  initialLines,
  waitFor,
  SID,
  bindCaughtUp,
  machineShell,
  machineSaid,
  heartbeats,
  tabWithACommand,
  commandUseRec,
  parked,
  stageAllClear,
  stageProcs,
  recordAutoCloses,
  idleSession,
  waitForClose,
  expectStays,
  useRunStateTrackers,
  type SessionTracker
} from './helpers/sessionStatusBackground'
import type { ToolShellOnMachine } from '../../src/agents/claude/main/machineToolShells'

const SILENCE_FAR_LONGER_THAN_A_CLOSE_TAKES_MS = 4000

useRunStateTrackers(SILENCE_FAR_LONGER_THAN_A_CLOSE_TAKES_MS)

type Where = 'this Mac' | 'another machine'
type Who = 'helper agent' | 'teammate' | 'workflow agent'

const HELPER = 'toolu_helper'
const WORKFLOW_TASK = 'w' + HELPER
const REPORTED_AS = {
  'helper agent': 'subagent',
  teammate: 'teammate',
  'workflow agent': 'workflow'
}

// CC§8
function launches(who: Who, cwd: string): { tool: string; ack: unknown } {
  if (who === 'teammate') return { tool: 'Agent', ack: spawnRec(HELPER, cwd, 'teammate_spawned') }
  if (who === 'helper agent')
    return { tool: 'Agent', ack: spawnRec(HELPER, cwd, 'async_launched', { isAsync: true }) }
  const workflow = { agentId: undefined, taskId: WORKFLOW_TASK, taskType: 'local_workflow' }
  return {
    tool: 'Workflow',
    ack: spawnRec(HELPER, cwd, 'async_launched', { ...workflow, runId: 'wf_1' })
  }
}

const startsACommand = (): unknown =>
  helperSaidRec('tool_use', {
    type: 'tool_use',
    id: 'toolu_a',
    name: 'Bash',
    input: { command: 'npm test' }
  })

// CC§8
const LAST_LINE = {
  finishes: () => helperSaidRec('end_turn', { type: 'text', text: 'All green.' }),
  'has its model call fail for good': () =>
    helperSaidRec(
      'stop_sequence',
      { type: 'text', text: 'API Error: 529 Overloaded' },
      { isApiErrorMessage: true }
    ),
  'is stopped': (cwd: string) => interruptRec(cwd),
  'says nothing after a tool result': () => null,
  'says nothing after it starts a command': startsACommand
}

async function asksWhileAHelperWorks(
  tab: string,
  where: Where,
  who: Who,
  startedIn: 'the same turn' | 'an earlier turn' = 'the same turn'
): Promise<{
  tracker: SessionTracker
  closes: string[]
  cutOff: (off: boolean) => void
  itsCommandRuns: (runs: boolean) => void
  helperEnds: (how: keyof typeof LAST_LINE, told?: string) => number
  stop: () => void
}> {
  const cwd = makeWorkspace()
  const tracker = newTracker()
  stageAllClear(tracker)
  const closes = recordAutoCloses(tracker)
  const remote = where === 'another machine'
  let unreachable = false
  let commands: ToolShellOnMachine[] = []
  const stopBeats = remote
    ? heartbeats(tracker, () => (unreachable ? null : machineSaid(commands)))
    : () => {}
  const main = await bindCaughtUp(tracker, tab, cwd, initialLines(cwd), remote)
  tracker.setStatus(tab, 'working')
  const { tool, ack } = launches(who, cwd)
  const launch = commandUseRec(HELPER, cwd, { description: 'Run the suite' }, tool)
  const question = commandUseRec('toolu_ask', cwd, { questions: [] }, 'AskUserQuestion')
  const writesAndIsRead = async (lines: unknown[], aiTitle: string): Promise<void> => {
    appendJsonl(main, [...lines, { type: 'ai-title', aiTitle, sessionId: SID }])
    await waitFor(tracker, (s) => s.tabId === tab && s.title === aiTitle)
    await sleep(SCAN_MS * 2)
  }
  const prompt = promptRec(cwd, 'Run the suite', 'prompt-helper')
  const step = (): unknown[] => [startsACommand(), toolResultRec(cwd, 'prompt-helper')]
  writeSubagentJsonl(cwd, SID, 'agent-aended.jsonl', [prompt, LAST_LINE.finishes()])
  const file =
    who === 'teammate'
      ? writeTeammateJsonl(cwd, SID, agentTaskId(HELPER), [prompt, ...step()])
      : writeSubagentJsonl(
          cwd,
          SID,
          `agent-${agentTaskId(HELPER)}.jsonl`,
          [prompt, ...step()],
          who === 'workflow agent' ? 'workflows/wf_1' : ''
        )
  let lastLineAt = Date.now()
  const says = (lines: unknown[]): void => {
    lastLineAt = Date.now()
    appendJsonl(file, lines)
  }
  const working = setInterval(() => says(step()), SCAN_MS)
  if (startedIn === 'the same turn') await writesAndIsRead([launch, question, ack], 'Suite')
  else {
    await writesAndIsRead([launch, ack], 'Suite')
    await tracker.reportTurnEnd(tab, [{ id: agentTaskId(HELPER), type: REPORTED_AS[who] }])
    tracker.setStatus(tab, 'working')
    await writesAndIsRead([promptRec(cwd, 'And the docs?', 'prompt-later'), question], 'Docs')
  }
  tracker.setStatus(tab, 'approval')
  return {
    tracker,
    closes,
    cutOff: (off) => {
      unreachable = off
      if (off) clearInterval(working)
    },
    itsCommandRuns: (runs) => {
      commands = runs ? [machineShell('bhelpers')] : []
      stageProcs(tracker, runs ? { bhelpers: {} } : {})
    },
    helperEnds: (how, told) => {
      clearInterval(working)
      const last = LAST_LINE[how](cwd)
      if (last) says([last])
      const taskId = who === 'workflow agent' ? WORKFLOW_TASK : agentTaskId(HELPER)
      if (told) appendJsonl(main, [queueNotifRec(HELPER, 'enqueue', told, taskId)])
      return lastLineAt
    },
    stop: () => {
      clearInterval(working)
      stopBeats()
    }
  }
}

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

  // CC§8
  it.each([
    ['this Mac', 'helper agent', 'finishes', 'completed'],
    ['another machine', 'helper agent', 'finishes', 'completed'],
    ['this Mac', 'helper agent', 'has its model call fail for good', 'failed'],
    ['this Mac', 'helper agent', 'is stopped', 'killed'],
    ['this Mac', 'teammate', 'finishes', undefined],
    ['another machine', 'workflow agent', 'finishes', 'completed']
  ] as const)(
    'never closes a session on %s that asks a question while its %s still works, and closes it soon after that one %s',
    async (where, who, how, told) => {
      const tab = `${where} ${who} ${how}`
      const { tracker, closes, helperEnds, stop } = await asksWhileAHelperWorks(tab, where, who)
      try {
        await expectStays(closes)
        expect(status(tracker, tab)).toBe('approval')

        const endedAt = helperEnds(how, told)
        await waitForClose(closes, tab)
        expect(Date.now() - endedAt).toBeLessThan(SILENCE_FAR_LONGER_THAN_A_CLOSE_TAKES_MS)
      } finally {
        stop()
      }
    },
    20_000
  )

  // CC§8
  it.each([
    ['this Mac', 'says nothing after a tool result'],
    ['another machine', 'says nothing after it starts a command']
  ] as const)(
    'closes a session on %s that asks a question when its helper %s, but only once that silence counts as hung',
    async (where, how) => {
      const tab = `${where} ${how}`
      const { closes, helperEnds, stop } = await asksWhileAHelperWorks(tab, where, 'helper agent')
      try {
        const silentSince = helperEnds(how)
        await waitForClose(closes, tab)
        expect(Date.now() - silentSince).toBeGreaterThanOrEqual(
          SILENCE_FAR_LONGER_THAN_A_CLOSE_TAKES_MS
        )
      } finally {
        stop()
      }
    },
    20_000
  )

  // CC§8
  it('never closes a session that asks a question once its machine cannot be reached and its helper was last seen at work, and closes it once the machine is back and the helper has finished', async () => {
    const tab = 'tabCutOff'
    const { tracker, closes, cutOff, helperEnds, stop } = await asksWhileAHelperWorks(
      tab,
      'another machine',
      'helper agent'
    )
    try {
      cutOff(true)
      await sleep(Math.max(SILENCE_FAR_LONGER_THAN_A_CLOSE_TAKES_MS, MACHINE_ANSWER_TRUSTED_MS))
      await expectStays(closes)
      await expect(tracker.workStillRunning(tab)).rejects.toThrow('cannot reach devbox')

      helperEnds('finishes', 'completed')
      cutOff(false)
      await waitForClose(closes, tab)
    } finally {
      stop()
    }
  }, 20_000)

  // CC§8
  it.each([
    ['this Mac', 'helper agent', 'says nothing after a tool result'],
    ['another machine', 'helper agent', 'says nothing after a tool result'],
    ['this Mac', 'teammate', 'finishes'],
    ['another machine', 'teammate', 'finishes']
  ] as const)(
    'keeps a session on %s, and the badge of its %s from an earlier turn, while that one works behind a question, and drops both once it %s and no command of its own runs',
    async (where, who, how) => {
      const tab = `earlier turn ${where} ${who}`
      const { tracker, closes, itsCommandRuns, helperEnds, stop } = await asksWhileAHelperWorks(
        tab,
        where,
        who,
        'an earlier turn'
      )
      const badgeOfWork = [expect.objectContaining({ kind: 'agent', state: 'working' })]
      try {
        await expectStays(closes)
        expect(parked(tracker, tab)).toEqual(badgeOfWork)

        itsCommandRuns(true)
        helperEnds(how)
        await sleep(SILENCE_FAR_LONGER_THAN_A_CLOSE_TAKES_MS)
        await expectStays(closes)
        expect(parked(tracker, tab)).toEqual(badgeOfWork)

        itsCommandRuns(false)
        await waitForClose(closes, tab)
        expect(parked(tracker, tab)).toBeUndefined()
        expect(status(tracker, tab)).toBe('approval')
      } finally {
        stop()
      }
    },
    25_000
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
