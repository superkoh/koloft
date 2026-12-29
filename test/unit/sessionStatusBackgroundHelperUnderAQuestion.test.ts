import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import path from 'path'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-run-state-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import {
  SCAN_MS,
  SID,
  SECOND_SID,
  newTracker,
  runtimeOf,
  sleep,
  status,
  makeWorkspace,
  appendJsonl,
  claudeWrites,
  writeSubagentJsonl,
  writeTeammateJsonl,
  goesOnInAnotherConversation,
  agentTaskId,
  spawnRec,
  queueNotifRec,
  interruptRec,
  toolResultRec,
  promptRec,
  helperSaidRec,
  commandUseRec,
  initialLines,
  waitFor,
  bindCaughtUp,
  machineShell,
  machineSaid,
  heartbeats,
  parked,
  stageAllClear,
  stageProcs,
  recordAutoCloses,
  waitForClose,
  expectStays,
  useRunStateTrackers,
  type SessionTracker
} from './helpers/sessionStatusBackground'
import type { ToolShellOnMachine } from '../../src/agents/claude/main/machineToolShells'

const SILENCE_FAR_LONGER_THAN_A_CLOSE_TAKES_MS = 4500
const HOLD_LONGER_THAN_THE_GAP_BETWEEN_TWO_WORKFLOW_AGENTS_MS = 1500
const GAP_WITH_A_CLOSE_CHECK_INSIDE_MS = 600
const AN_HOUR_MS = 3_600_000

useRunStateTrackers({
  silenceMs: SILENCE_FAR_LONGER_THAN_A_CLOSE_TAKES_MS,
  holdMs: HOLD_LONGER_THAN_THE_GAP_BETWEEN_TWO_WORKFLOW_AGENTS_MS,
  machineAnswerTrustedMs: 1000
})

type Where = 'this Mac' | 'another machine' | 'a machine whose clock is an hour behind'
type Who = 'helper agent' | 'teammate' | 'workflow agent'

const HELPER = 'toolu_helper'
const WORKFLOW_FOLDER = 'workflows/wf_1'
const TASK = {
  'helper agent': { id: agentTaskId(HELPER), type: 'subagent' },
  teammate: { id: agentTaskId(HELPER), type: 'teammate' },
  'workflow agent': { id: 'w' + HELPER, type: 'workflow' }
}

// CC§8
function launches(who: Who, cwd: string): { tool: string; ack: unknown } {
  if (who === 'teammate') return { tool: 'Agent', ack: spawnRec(HELPER, cwd, 'teammate_spawned') }
  if (who === 'helper agent')
    return { tool: 'Agent', ack: spawnRec(HELPER, cwd, 'async_launched', { isAsync: true }) }
  const workflow = { agentId: undefined, taskId: TASK[who].id, taskType: 'local_workflow' }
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

const writtenEarlier = (records: unknown[], byMs: number): unknown[] =>
  (records as { timestamp?: string }[]).map((record) =>
    record.timestamp
      ? { ...record, timestamp: new Date(Date.parse(record.timestamp) - byMs).toISOString() }
      : record
  )

function theClockJumpsAnHour(): void {
  const RealDate = Date
  vi.stubGlobal(
    'Date',
    class extends RealDate {
      constructor(...given: [] | [number | string]) {
        super(given.length ? given[0] : RealDate.now() + AN_HOUR_MS)
      }
      static now(): number {
        return RealDate.now() + AN_HOUR_MS
      }
    }
  )
}

interface Staged {
  tab: string
  tracker: SessionTracker
  closes: string[]
  theMacSleepsForAnHour: () => Promise<void>
  reachable: (answers: boolean) => void
  itsCommandRuns: (runs: boolean) => void
  helperEnds: (how: keyof typeof LAST_LINE, told?: string) => number
  worksAgain: () => void
  theNextAgentStarts: () => void
  ownerHasTheTabOpen: (open: boolean) => void
}

async function askedWhileAHelperWorks(
  {
    where = 'this Mac',
    who = 'helper agent',
    startedIn,
    writes = 'step after step',
    besides = []
  }: {
    where?: Where
    who?: Who
    startedIn: 'the same turn' | 'an earlier turn' | 'a conversation before a /clear'
    writes?: 'step after step' | 'one batch of lines'
    besides?: { id: string; type: string }[]
  },
  then: (staged: Staged) => Promise<void>
): Promise<void> {
  const tab = `${expect.getState().currentTestName}`
  const cwd = makeWorkspace()
  const tracker = newTracker()
  stageAllClear(tracker)
  const closes = recordAutoCloses(tracker)
  let answers = true
  let commands: ToolShellOnMachine[] = []
  const stopBeats =
    where === 'this Mac'
      ? () => {}
      : heartbeats(tracker, () => (answers ? machineSaid(commands) : null))
  const behindMs = where === 'a machine whose clock is an hour behind' ? AN_HOUR_MS : 0
  const prompt = promptRec(cwd, 'Run the suite', 'prompt-helper')
  const diedWithoutALastWord = writtenEarlier([prompt, startsACommand()], AN_HOUR_MS)
  writeSubagentJsonl(cwd, SID, 'agent-adied.jsonl', diedWithoutALastWord)
  await bindCaughtUp(tracker, tab, cwd, initialLines(cwd), where !== 'this Mac')
  tracker.setStatus(tab, 'working')

  const claudeSays = async (lines: unknown[], aiTitle: string): Promise<void> => {
    const title = { type: 'ai-title', aiTitle, sessionId: tracker.infoOf(tab)!.sessionId }
    appendJsonl(tracker.infoOf(tab)!.jsonlPath!, [...writtenEarlier(lines, behindMs), title])
    await waitFor(tracker, (s) => s.tabId === tab && s.title === aiTitle)
    await sleep(SCAN_MS * 2)
  }
  const step = (): unknown[] => [startsACommand(), toolResultRec(cwd, 'prompt-helper')]
  const firstLines = (): unknown[] => writtenEarlier([prompt, ...step()], behindMs)
  const workflowAgentStarts = (name: string): string =>
    writeSubagentJsonl(cwd, SID, `agent-${name}.jsonl`, firstLines(), WORKFLOW_FOLDER)
  const starts = (): string => {
    if (who === 'teammate') return writeTeammateJsonl(cwd, SID, agentTaskId(HELPER), firstLines())
    if (who === 'workflow agent') return workflowAgentStarts('afirst')
    return writeSubagentJsonl(cwd, SID, `agent-${agentTaskId(HELPER)}.jsonl`, firstLines())
  }
  let file = starts()
  let lastLineAt = Date.now()
  const helperSays = (lines: unknown[]): void => {
    lastLineAt = Date.now()
    appendJsonl(file, writtenEarlier(lines, behindMs))
  }
  const working = setInterval(() => {
    if (writes === 'step after step') helperSays(step())
  }, SCAN_MS)
  try {
    const { tool, ack } = launches(who, cwd)
    const launch = commandUseRec(HELPER, cwd, { description: 'Run the suite' }, tool)
    const question = commandUseRec('toolu_ask', cwd, { questions: [] }, 'AskUserQuestion')
    if (startedIn === 'the same turn') await claudeSays([launch, question, ack], 'Suite')
    else {
      await claudeSays([launch, ack], 'Suite')
      await tracker.reportTurnEnd(tab, [TASK[who], ...besides])
      if (startedIn === 'a conversation before a /clear') {
        clearInterval(working)
        goesOnInAnotherConversation(tracker, tab, 'clear')
        file = file.replace(SID, SECOND_SID)
        fs.mkdirSync(path.dirname(file), { recursive: true })
      }
      tracker.setStatus(tab, 'working')
      await claudeSays([promptRec(cwd, 'And the docs?', 'prompt-later'), question], 'Docs')
    }
    tracker.setStatus(tab, 'approval')
    await then({
      tab,
      tracker,
      closes,
      theMacSleepsForAnHour: async () => {
        clearInterval(working)
        await sleep(SCAN_MS * 2)
        theClockJumpsAnHour()
      },
      reachable: (itAnswers) => {
        answers = itAnswers
        clearInterval(working)
      },
      itsCommandRuns: (runs) => {
        commands = runs ? [machineShell('bhelpers')] : []
        stageProcs(tracker, runs ? { bhelpers: {} } : {})
      },
      helperEnds: (how, told) => {
        clearInterval(working)
        const last = LAST_LINE[how](cwd)
        if (last) helperSays([last])
        if (told) {
          const notice = queueNotifRec(HELPER, 'enqueue', told, TASK[who].id)
          claudeWrites(tracker, tab, writtenEarlier([notice], behindMs)[0])
        }
        return lastLineAt
      },
      worksAgain: () => helperSays(step()),
      theNextAgentStarts: () => {
        file = workflowAgentStarts('anext')
      },
      ownerHasTheTabOpen: (open) => {
        runtimeOf(tracker).activeTabId = () => (open ? tab : null)
      }
    })
    expect(status(tracker, tab)).toBe('approval')
  } finally {
    clearInterval(working)
    stopBeats()
    vi.unstubAllGlobals()
  }
}

const works = (id: string): unknown =>
  expect.objectContaining({ id, kind: 'agent', state: 'working' })

async function staysWithItsBadge({ tab, tracker, closes }: Staged, who: Who): Promise<void> {
  await expectStays(closes)
  expect(parked(tracker, tab)).toEqual([works(TASK[who].id)])
}

async function losesItsBadgeUntilItWorksAgain(staged: Staged, who: Who): Promise<void> {
  const { tab, tracker } = staged
  await waitFor(tracker, (s) => s.tabId === tab && !s.background)
  staged.worksAgain()
  await waitFor(tracker, (s) => s.tabId === tab && !!s.background)
  staged.ownerHasTheTabOpen(false)
  await staysWithItsBadge(staged, who)
}

async function sleepsWithNoBadge({ tab, tracker, closes }: Staged): Promise<void> {
  await waitForClose(closes, tab)
  expect(parked(tracker, tab)).toBeUndefined()
}

// CC§8 CC§12
describe('a session left on its question while a helper works behind it, beside one that died an hour ago without a last word', () => {
  it.each([
    ['this Mac', 'step after step', 'finishes', 'completed'],
    ['a machine whose clock is an hour behind', 'one batch of lines', 'finishes', 'completed'],
    ['this Mac', 'step after step', 'has its model call fail for good', 'failed'],
    ['this Mac', 'step after step', 'is stopped', 'killed']
  ] as const)(
    'on %s, stays awake while a helper of the same turn that has written %s works, and sleeps soon after that one %s',
    (where, writes, how, told) =>
      askedWhileAHelperWorks({ where, writes, startedIn: 'the same turn' }, async (staged) => {
        await expectStays(staged.closes)

        const endedAt = staged.helperEnds(how, told)
        await sleepsWithNoBadge(staged)
        expect(Date.now() - endedAt).toBeLessThan(SILENCE_FAR_LONGER_THAN_A_CLOSE_TAKES_MS)
      }),
    20_000
  )

  it.each([
    ['this Mac', 'says nothing after a tool result'],
    ['another machine', 'says nothing after it starts a command']
  ] as const)(
    'on %s, keeps the badge of a helper that %s until that silence counts as hung, has it back and stays awake when the helper works again, and sleeps soon after Claude tells it was stopped, though it left no last word',
    (where, how) =>
      askedWhileAHelperWorks({ where, startedIn: 'an earlier turn' }, async (staged) => {
        staged.ownerHasTheTabOpen(true)
        const silentSince = staged.helperEnds(how)
        await staysWithItsBadge(staged, 'helper agent')
        await waitFor(staged.tracker, (s) => s.tabId === staged.tab && !s.background)
        expect(Date.now() - silentSince).toBeGreaterThanOrEqual(
          SILENCE_FAR_LONGER_THAN_A_CLOSE_TAKES_MS - SCAN_MS
        )
        await losesItsBadgeUntilItWorksAgain(staged, 'helper agent')

        const lastLineAt = staged.helperEnds(how, 'killed')
        await sleepsWithNoBadge(staged)
        expect(Date.now() - lastLineAt).toBeLessThan(SILENCE_FAR_LONGER_THAN_A_CLOSE_TAKES_MS)
      }),
    25_000
  )

  it(
    'on a machine whose clock is an hour behind, stays awake while a helper that Claude told had ended has written again',
    () =>
      askedWhileAHelperWorks(
        { where: 'a machine whose clock is an hour behind', startedIn: 'the same turn' },
        async (staged) => {
          staged.helperEnds('says nothing after a tool result', 'completed')
          await sleep(SCAN_MS * 2)
          staged.worksAgain()
          await sleep(HOLD_LONGER_THAN_THE_GAP_BETWEEN_TWO_WORKFLOW_AGENTS_MS)
          await expectStays(staged.closes)

          staged.helperEnds('finishes', 'completed')
          await sleepsWithNoBadge(staged)
        }
      ),
    20_000
  )

  it.each(['this Mac', 'another machine'] as const)(
    'on %s, stays awake with the badge of a teammate that has finished while a command of its own still runs, loses it once that has ended, has it back and stays awake when the teammate works again, and sleeps once it has finished again',
    (where) =>
      askedWhileAHelperWorks(
        { where, who: 'teammate', startedIn: 'an earlier turn' },
        async (staged) => {
          staged.itsCommandRuns(true)
          staged.helperEnds('finishes')
          await sleep(HOLD_LONGER_THAN_THE_GAP_BETWEEN_TWO_WORKFLOW_AGENTS_MS + SCAN_MS * 2)
          await staysWithItsBadge(staged, 'teammate')

          staged.ownerHasTheTabOpen(true)
          staged.itsCommandRuns(false)
          await losesItsBadgeUntilItWorksAgain(staged, 'teammate')

          staged.helperEnds('finishes')
          await sleepsWithNoBadge(staged)
        }
      ),
    20_000
  )

  it(
    'stays awake with the badge of its helper right after the Mac has slept for an hour, before the helper has written anything again',
    () =>
      askedWhileAHelperWorks({ startedIn: 'an earlier turn' }, async (staged) => {
        await staged.theMacSleepsForAnHour()
        await staysWithItsBadge(staged, 'helper agent')

        staged.helperEnds('finishes')
        await sleepsWithNoBadge(staged)
      }),
    20_000
  )

  it(
    'stays awake with the badge of its helper while its machine cannot be reached, and when the machine answers again before the new lines of the helper are here',
    () =>
      askedWhileAHelperWorks(
        { where: 'another machine', startedIn: 'an earlier turn' },
        async (staged) => {
          staged.reachable(false)
          await sleep(SILENCE_FAR_LONGER_THAN_A_CLOSE_TAKES_MS)
          await staysWithItsBadge(staged, 'helper agent')
          await expect(staged.tracker.workStillRunning(staged.tab)).rejects.toThrow(
            'cannot reach devbox'
          )

          staged.reachable(true)
          await staysWithItsBadge(staged, 'helper agent')

          staged.helperEnds('finishes')
          await sleepsWithNoBadge(staged)
        }
      ),
    25_000
  )

  it(
    'stays awake with the badge of its workflow between two of its agents, and sleeps once the last one has finished',
    () =>
      askedWhileAHelperWorks(
        { who: 'workflow agent', startedIn: 'an earlier turn' },
        async (staged) => {
          staged.helperEnds('finishes')
          await sleep(GAP_WITH_A_CLOSE_CHECK_INSIDE_MS)
          expect(parked(staged.tracker, staged.tab)).toEqual([works(TASK['workflow agent'].id)])
          staged.theNextAgentStarts()
          await staysWithItsBadge(staged, 'workflow agent')

          staged.helperEnds('finishes', 'completed')
          await sleepsWithNoBadge(staged)
        }
      ),
    20_000
  )

  it(
    'stays awake with the badge of its helper after a /clear, before the helper has written anything in the folder of the new conversation',
    () =>
      askedWhileAHelperWorks({ startedIn: 'a conversation before a /clear' }, async (staged) => {
        await staysWithItsBadge(staged, 'helper agent')

        staged.helperEnds('finishes')
        await sleepsWithNoBadge(staged)
      }),
    20_000
  )

  it('keeps the badges of a cloud session and an MCP task, which write no lines here, until their end is told, though its helper has finished', () => {
    const besides = [
      { id: 'cloud1', type: 'cloud-session' },
      { id: 'mcp1', type: 'mcp-task' }
    ]
    return askedWhileAHelperWorks({ startedIn: 'an earlier turn', besides }, async (staged) => {
      const { tab, tracker, closes } = staged
      staged.helperEnds('finishes')
      await waitFor(tracker, (s) => s.tabId === tab && s.background?.length === 2)
      await expectStays(closes)
      expect(parked(tracker, tab)).toEqual([works('cloud1'), works('mcp1')])

      for (const { id } of besides)
        claudeWrites(tracker, tab, queueNotifRec(id, 'enqueue', 'completed', id))
      await sleepsWithNoBadge(staged)
    })
  }, 20_000)
})
