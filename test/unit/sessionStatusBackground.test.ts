import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import type { SessionStatus } from '@shared/types'
import type { ClaudeSessionInfo as SessionInfo } from '../../src/agents/claude/main/claudeSessionInfo'
import { encodeCwd } from '@shared/cwdKey'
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

const HOLD_MS = 400
const SILENCE_MS = 1500
const SCAN_MS = 250
const RESUME_MS = 300
const SERVER_QUIET_MS = 300
const TEAMMATE_QUIET_MS = 1000
const PROCS_SCAN_MS = 100
const ROOM_FOR_A_SCAN_LATE_UNDER_LOAD_MS = SCAN_MS * 2 + 500
const JOB_PAUSE_MS = 5000
const MACHINE_ANSWER_TRUSTED_MS = 3000
const IDLE_MS = 2000
const IDLE_CLOSE_MS = 400
const ACK_AGE_PAST_THE_TRUNCATION_TICK_YET_INSIDE_ITS_SILENCE_CAP_MS = SILENCE_MS - 400

type SessionTracker = import('../../src/agents/claude/main/sessionTracker').SessionTracker
let sessionEventFromHook: typeof import('../../src/agents/claude/main/sessionTracker').sessionEventFromHook
let trackerWiredAsTheAppWiresIt: typeof import('./helpers/claudeRunState').trackerWiredAsTheAppWiresIt
let runtimeOf: typeof import('./helpers/claudeRunState').runtimeOf
let home: string
let projectsRoot: string

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-bgstatus-home-'))
  process.env.HOME = home
  process.env.KOLOFT_STOP_HOLD_MS = String(HOLD_MS)
  process.env.KOLOFT_BG_SILENCE_MS = String(SILENCE_MS)
  process.env.KOLOFT_SUBAGENT_SCAN_MS = String(SCAN_MS)
  process.env.KOLOFT_RESUME_AFTER_STOP_MS = String(RESUME_MS)
  process.env.KOLOFT_SERVER_QUIET_MS = String(SERVER_QUIET_MS)
  process.env.KOLOFT_TEAMMATE_QUIET_MS = String(TEAMMATE_QUIET_MS)
  process.env.KOLOFT_PROCS_SCAN_MS = String(PROCS_SCAN_MS)
  process.env.KOLOFT_JOB_PAUSE_MS = String(JOB_PAUSE_MS)
  process.env.KOLOFT_MACHINE_ANSWER_TRUSTED_MS = String(MACHINE_ANSWER_TRUSTED_MS)
  process.env.KOLOFT_IDLE_MS = String(IDLE_MS)
  process.env.KOLOFT_IDLE_CLOSE_MS = String(IDLE_CLOSE_MS)
  projectsRoot = path.join(home, '.claude', 'projects')
  ;({ sessionEventFromHook } = await import('../../src/agents/claude/main/sessionTracker'))
  ;({ trackerWiredAsTheAppWiresIt, runtimeOf } = await import('./helpers/claudeRunState'))
})

afterAll(() => {
  delete process.env.KOLOFT_STOP_HOLD_MS
  delete process.env.KOLOFT_BG_SILENCE_MS
  delete process.env.KOLOFT_SUBAGENT_SCAN_MS
  delete process.env.KOLOFT_RESUME_AFTER_STOP_MS
  delete process.env.KOLOFT_SERVER_QUIET_MS
  delete process.env.KOLOFT_TEAMMATE_QUIET_MS
  delete process.env.KOLOFT_PROCS_SCAN_MS
  delete process.env.KOLOFT_JOB_PAUSE_MS
  delete process.env.KOLOFT_MACHINE_ANSWER_TRUSTED_MS
  delete process.env.KOLOFT_IDLE_MS
  delete process.env.KOLOFT_IDLE_CLOSE_MS
  fs.rmSync(home, { recursive: true, force: true })
})

const trackers: SessionTracker[] = []
afterEach(() => {
  for (const t of trackers) for (const s of t.list()) t.untrack(s.tabId)
  trackers.length = 0
})

function newTracker(): SessionTracker {
  const t = trackerWiredAsTheAppWiresIt()
  trackers.push(t)
  return t
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function makeWorkspace(): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(home, 'ws-')))
}

function jsonlPath(cwd: string, sessionId: string): string {
  const dir = path.join(projectsRoot, encodeCwd(cwd))
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, sessionId + '.jsonl')
}

function writeJsonl(cwd: string, sessionId: string, lines: unknown[]): string {
  const file = jsonlPath(cwd, sessionId)
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  return file
}

function appendJsonl(file: string, lines: unknown[]): void {
  fs.appendFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
}

function writeSubagentJsonl(
  cwd: string,
  sessionId: string,
  name: string,
  lines: unknown[],
  subPath = ''
): void {
  const dir = path.join(projectsRoot, encodeCwd(cwd), sessionId, 'subagents', subPath)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
}

const agentTaskId = (toolUseId: string): string => 'a' + toolUseId
const shellTaskId = (toolUseId: string): string => 'b' + toolUseId

// CC§8
function spawnRec(
  toolUseId: string,
  cwd: string,
  status: 'async_launched' | 'teammate_spawned' | 'remote_launched' = 'async_launched',
  extra: Record<string, unknown> = {}
): unknown {
  return {
    type: 'user',
    timestamp: new Date().toISOString(),
    toolUseResult: { status, agentId: agentTaskId(toolUseId), ...extra },
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'Spawned successfully.' }]
    },
    cwd
  }
}

// CC§8
function forkedSkillRec(
  toolUseId: string,
  cwd: string,
  background = true,
  commandName = 'code-review'
): unknown {
  return {
    type: 'user',
    timestamp: new Date().toISOString(),
    toolUseResult: {
      success: true,
      commandName,
      status: 'forked',
      ...(background ? { background: true } : {}),
      agentId: agentTaskId(toolUseId),
      result: `Running in the background as @${commandName}`
    },
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: toolUseId,
          content: `Skill "${commandName}" launched (forked execution, running in the background).`
        }
      ]
    },
    cwd
  }
}

// CC§8
function shellAckRec(toolUseId: string, cwd: string, extra: Record<string, unknown> = {}): unknown {
  return {
    type: 'user',
    timestamp: new Date().toISOString(),
    toolUseResult: {
      stdout: '',
      stderr: '',
      interrupted: false,
      isImage: false,
      backgroundTaskId: shellTaskId(toolUseId),
      ...extra
    },
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: toolUseId,
          content: `Command running in background with ID: b${toolUseId}.`
        }
      ]
    },
    cwd
  }
}

// CC§8
function notifText(toolUseId: string, status: string, taskId = agentTaskId(toolUseId)): string {
  return (
    `<task-notification>\n<task-id>${taskId}</task-id>\n` +
    `<tool-use-id>${toolUseId}</tool-use-id>\n<status>${status}</status>\n` +
    `<summary>done</summary>\n</task-notification>`
  )
}

// CC§8
function attachNotifRec(
  toolUseId: string,
  cwd: string,
  status = 'completed',
  taskId = agentTaskId(toolUseId)
): unknown {
  return {
    type: 'attachment',
    timestamp: new Date().toISOString(),
    attachment: {
      type: 'queued_command',
      prompt: notifText(toolUseId, status, taskId),
      commandMode: 'task-notification'
    },
    cwd
  }
}

// CC§8
function queueNotifRec(
  toolUseId: string,
  operation: 'enqueue' | 'remove' = 'enqueue',
  status = 'completed',
  taskId = agentTaskId(toolUseId)
): unknown {
  return {
    type: 'queue-operation',
    operation,
    timestamp: new Date().toISOString(),
    content: notifText(toolUseId, status, taskId)
  }
}

// CC§2
function interruptRec(cwd: string, atMs = Date.now(), forToolUse = false): unknown {
  return {
    type: 'user',
    timestamp: new Date(atMs).toISOString(),
    isSidechain: false,
    message: {
      role: 'user',
      content: [
        {
          type: 'text',
          text: forToolUse
            ? '[Request interrupted by user for tool use]'
            : '[Request interrupted by user]'
        }
      ]
    },
    cwd
  }
}

// CC§8
function monitorAckRec(toolUseId: string, cwd: string, taskId = 'm' + toolUseId): unknown {
  return {
    type: 'user',
    timestamp: new Date().toISOString(),
    toolUseResult: { taskId, timeoutMs: 900_000, persistent: false },
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: toolUseId,
          content: `Monitor started (task m${toolUseId}…).`
        }
      ]
    },
    cwd
  }
}

function mainAssistantRec(cwd: string, atMs = Date.now(), sidechain = false): unknown {
  return {
    type: 'assistant',
    timestamp: new Date(atMs).toISOString(),
    isSidechain: sidechain,
    message: { role: 'assistant', content: [{ type: 'text', text: 'working…' }] },
    cwd
  }
}

function notifRec(
  toolUseId: string,
  cwd: string,
  status: 'completed' | 'failed' | 'killed' = 'completed'
): unknown {
  return {
    type: 'user',
    timestamp: new Date().toISOString(),
    origin: { kind: 'task-notification' },
    message: { role: 'user', content: notifText(toolUseId, status) },
    cwd
  }
}

function subagentRec(atMs: number): unknown {
  return {
    type: 'assistant',
    timestamp: new Date(atMs).toISOString(),
    message: { role: 'assistant', content: [{ type: 'text', text: 'thinking…' }] }
  }
}

function initialLines(cwd: string): unknown[] {
  return [
    { type: 'user', message: { role: 'user', content: 'do some work' }, cwd },
    {
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: 'on it' }] },
      cwd
    }
  ]
}

function status(tracker: SessionTracker, tabId: string): string | undefined {
  return tracker.list().find((s) => s.tabId === tabId)?.status
}

function waitFor(
  tracker: SessionTracker,
  pred: (s: SessionInfo) => boolean,
  timeoutMs = 10_000
): Promise<SessionInfo> {
  return new Promise((resolve, reject) => {
    const done = (s: SessionInfo): void => {
      clearTimeout(to)
      tracker.off('update', onUpdate)
      resolve(s)
    }
    const onUpdate = (list: SessionInfo[]): void => {
      const hit = list.find(pred)
      if (hit) done(hit)
    }
    const to = setTimeout(() => {
      tracker.off('update', onUpdate)
      reject(new Error('timed out waiting for session update'))
    }, timeoutMs)
    tracker.on('update', onUpdate)
    const cur = tracker.list().find(pred)
    if (cur) done(cur)
  })
}

const SID = '22222222-2222-4222-8222-222222222222'

async function bindCaughtUp(
  tracker: SessionTracker,
  tabId: string,
  cwd: string,
  lines: unknown[]
): Promise<string> {
  tracker.track(tabId, cwd)
  const file = writeJsonl(cwd, SID, lines)
  tracker.bindSession(tabId, file, SID, cwd)
  await waitFor(tracker, (s) => s.tabId === tabId && s.title === 'do some work')
  return file
}

describe('run-state vs background work: any live background task keeps the session working through a turn-end until it drains', () => {
  it('a live background spawn holds working through a turn-end (no waiting edge)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB1', cwd, initialLines(cwd))
    tracker.setStatus('tabB1', 'working')

    const edges: Array<{ prev?: SessionStatus; next: SessionStatus }> = []
    runtimeOf(tracker).on('status', (e: { prev?: SessionStatus; next: SessionStatus }) =>
      edges.push(e)
    )

    appendJsonl(file, [spawnRec('toolu_bg1', cwd)])
    await tracker.reportTurnEnd('tabB1')

    expect(status(tracker, 'tabB1')).toBe('working')
    expect(edges.find((e) => e.next === 'waiting')).toBeUndefined()
  })

  it("claude's 60-second 'waiting for your input' nudge is a turn-end, so live background work still holds working", async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB16', cwd, initialLines(cwd))
    tracker.setStatus('tabB16', 'working')
    appendJsonl(file, [spawnRec('toolu_bg16', cwd)])
    await tracker.reportTurnEnd('tabB16')
    expect(status(tracker, 'tabB16')).toBe('working')

    const edges: Array<{ prev?: SessionStatus; next: SessionStatus }> = []
    runtimeOf(tracker).on('status', (e: { prev?: SessionStatus; next: SessionStatus }) =>
      edges.push(e)
    )
    tracker.receive('tabB16', sessionEventFromHook('notify', 'Claude is waiting for your input')!)
    await sleep(200)

    expect(status(tracker, 'tabB16')).toBe('working')
    expect(edges).toEqual([])
  })

  it('a delivered task-notification drops its task; the next turn-end waits', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB2', cwd, initialLines(cwd))
    tracker.setStatus('tabB2', 'working')

    appendJsonl(file, [spawnRec('toolu_bg2', cwd)])
    await tracker.reportTurnEnd('tabB2')
    expect(status(tracker, 'tabB2')).toBe('working')

    appendJsonl(file, [notifRec('toolu_bg2', cwd)])
    await tracker.reportTurnEnd('tabB2')
    expect(status(tracker, 'tabB2')).toBe('waiting')
  })

  it('failed / killed notifications are terminal too (dead tasks cannot pin working)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB3', cwd, initialLines(cwd))
    tracker.setStatus('tabB3', 'working')

    appendJsonl(file, [spawnRec('toolu_k1', cwd), spawnRec('toolu_k2', cwd)])
    await tracker.reportTurnEnd('tabB3')
    expect(status(tracker, 'tabB3')).toBe('working')

    appendJsonl(file, [notifRec('toolu_k1', cwd, 'killed'), notifRec('toolu_k2', cwd, 'failed')])
    await tracker.reportTurnEnd('tabB3')
    expect(status(tracker, 'tabB3')).toBe('waiting')
  })

  it('a silent acked task holds past the recency window, then self-releases at the silence cap', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB4', cwd, initialLines(cwd))
    tracker.setStatus('tabB4', 'working')

    appendJsonl(file, [spawnRec('toolu_slow', cwd)])
    await sleep(HOLD_MS + 200)
    await tracker.reportTurnEnd('tabB4')
    expect(status(tracker, 'tabB4')).toBe('working')

    await waitFor(tracker, (s) => s.tabId === 'tabB4' && s.status === 'waiting', 8000)
  }, 12_000)

  it('fresh subagent growth promotes a resting dot (Koloft bound mid-run, task list empty)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabB5', cwd, [...initialLines(cwd), spawnRec('toolu_old', cwd)])
    expect(status(tracker, 'tabB5')).toBe('waiting')

    await sleep(RESUME_MS + 300)
    writeSubagentJsonl(cwd, SID, 'agent-live.jsonl', [subagentRec(Date.now())])
    await waitFor(tracker, (s) => s.tabId === 'tabB5' && s.status === 'working', 8000)

    await waitFor(tracker, (s) => s.tabId === 'tabB5' && s.status === 'waiting', 8000)
  }, 20_000)

  // CC§8
  it('a subagent still writing when the only task its turn end named, its own shell, is gone holds the dot until it goes quiet, then rests it once, never blinking', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB5b', cwd, initialLines(cwd))
    tracker.setStatus('tabB5b', 'working')
    appendJsonl(file, [
      commandUseRec('toolu_sh5b', cwd, 'sleep 25'),
      shellAckRec('toolu_sh5b', cwd)
    ])
    stageProcs(tracker, { btoolu_sh5b: {} })
    await tracker.reportTurnEnd('tabB5b', [{ id: 'btoolu_sh5b', type: 'shell' }])
    expect(status(tracker, 'tabB5b')).toBe('working')

    const edges: SessionStatus[] = []
    runtimeOf(tracker).on('status', (e: { tabId: string; next: SessionStatus }) => {
      if (e.tabId === 'tabB5b') edges.push(e.next)
    })
    const lines: unknown[] = [subagentRec(Date.now())]
    writeSubagentJsonl(cwd, SID, 'agent-unlisted.jsonl', lines)
    stageProcs(tracker, {})
    const growthEnds = Date.now() + 2500
    while (Date.now() < growthEnds) {
      await sleep(50)
      lines.push(subagentRec(Date.now()))
      writeSubagentJsonl(cwd, SID, 'agent-unlisted.jsonl', lines)
    }
    await waitFor(tracker, (s) => s.tabId === 'tabB5b' && s.status === 'waiting', 8000)
    expect(edges).toEqual(['waiting'])
  }, 20_000)

  it('stale subagent content never promotes (record time, not fold time)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    writeSubagentJsonl(cwd, SID, 'agent-done.jsonl', [subagentRec(Date.now() - 60_000)])
    await bindCaughtUp(tracker, 'tabB6', cwd, initialLines(cwd))
    expect(status(tracker, 'tabB6')).toBe('waiting')

    await sleep(SCAN_MS * 4 + 200)
    expect(status(tracker, 'tabB6')).toBe('waiting')
  })

  it('a plain turn with no background goes waiting immediately', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabB7', cwd, initialLines(cwd))
    tracker.setStatus('tabB7', 'working')
    await tracker.reportTurnEnd('tabB7')
    expect(status(tracker, 'tabB7')).toBe('waiting')
  })

  it('approval is never overridden by background growth', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabB8', cwd, initialLines(cwd))
    tracker.setStatus('tabB8', 'approval')

    await sleep(RESUME_MS + 300)
    writeSubagentJsonl(cwd, SID, 'agent-live.jsonl', [subagentRec(Date.now())])
    await sleep(SCAN_MS * 4 + 200)
    expect(status(tracker, 'tabB8')).toBe('approval')
  })

  it('a new genuine prompt supersedes a deferred turn-end (no mid-turn waiting)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB9', cwd, initialLines(cwd))
    tracker.setStatus('tabB9', 'working')

    appendJsonl(file, [spawnRec('toolu_sup', cwd)])
    await tracker.reportTurnEnd('tabB9')
    expect(status(tracker, 'tabB9')).toBe('working')

    appendJsonl(file, [
      { type: 'user', message: { role: 'user', content: 'and another thing' }, cwd }
    ])
    await sleep(SILENCE_MS + SCAN_MS * 4)
    expect(status(tracker, 'tabB9')).toBe('working')
  }, 10_000)

  it('a turn that ran a FOREGROUND subagent rests immediately at turn-end', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB10', cwd, initialLines(cwd))
    tracker.setStatus('tabB10', 'working')

    writeSubagentJsonl(cwd, SID, 'agent-sync.jsonl', [subagentRec(Date.now())])
    await sleep(SCAN_MS + 100)
    appendJsonl(file, [
      {
        type: 'assistant',
        timestamp: new Date().toISOString(),
        message: { role: 'assistant', content: [{ type: 'text', text: 'all done' }] },
        cwd
      }
    ])
    await tracker.reportTurnEnd('tabB10')
    expect(status(tracker, 'tabB10')).toBe('waiting')
  })

  it('a prompt racing an in-flight turn-end wins (no stale waiting applied)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabB11', cwd, initialLines(cwd))
    tracker.setStatus('tabB11', 'working')

    const turnEnd = tracker.reportTurnEnd('tabB11')
    tracker.setStatus('tabB11', 'working')
    await turnEnd
    expect(status(tracker, 'tabB11')).toBe('working')
  })

  it('a transcript truncation mid-hold still lands the deferred waiting', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB12', cwd, initialLines(cwd))
    tracker.setStatus('tabB12', 'working')

    appendJsonl(file, [spawnRec('toolu_rot', cwd)])
    await tracker.reportTurnEnd('tabB12')
    expect(status(tracker, 'tabB12')).toBe('working')

    fs.writeFileSync(file, JSON.stringify(initialLines(cwd)[0]) + '\n')
    await waitFor(tracker, (s) => s.tabId === 'tabB12' && s.status === 'waiting', 8000)
  }, 12_000)

  it('a live spawn ack inside the catch-up batch still enters the task list', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    tracker.track('tabB13', cwd)
    const file = writeJsonl(cwd, SID, initialLines(cwd))
    tracker.bindSession('tabB13', file, SID, cwd)
    appendJsonl(file, [spawnRec('toolu_race', cwd)])
    await waitFor(tracker, (s) => s.tabId === 'tabB13' && s.title === 'do some work')
    tracker.setStatus('tabB13', 'working')
    await tracker.reportTurnEnd('tabB13')
    expect(status(tracker, 'tabB13')).toBe('working')
  })

  it('a Stop right after a granted approval still lands waiting (recovery must not eat it)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB14', cwd, initialLines(cwd))
    tracker.setStatus('tabB14', 'approval')

    appendJsonl(file, [
      {
        type: 'assistant',
        timestamp: new Date().toISOString(),
        message: { role: 'assistant', content: [{ type: 'text', text: 'granted; done' }] },
        cwd
      }
    ])
    await tracker.reportTurnEnd('tabB14')
    expect(status(tracker, 'tabB14')).toBe('waiting')
  })

  it('a status listener that throws mid-parse cannot swallow the one Stop a turn gets', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB20', cwd, initialLines(cwd))
    tracker.setStatus('tabB20', 'approval')
    runtimeOf(tracker).on('status', (e: { tabId: string; next: SessionStatus }) => {
      if (e.tabId === 'tabB20' && e.next === 'working') throw new Error('listener failed')
    })

    appendJsonl(file, [mainAssistantRec(cwd)])
    await tracker.reportTurnEnd('tabB20')
    expect(status(tracker, 'tabB20')).toBe('waiting')
  })

  it("the ending turn's own late-folded prompt record must NOT eat its Stop", async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB15', cwd, initialLines(cwd))
    tracker.setStatus('tabB15', 'working')

    appendJsonl(file, [
      {
        type: 'user',
        timestamp: new Date().toISOString(),
        message: { role: 'user', content: 'the very turn this Stop ends' },
        cwd
      },
      {
        type: 'assistant',
        timestamp: new Date().toISOString(),
        message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
        cwd
      }
    ])
    await tracker.reportTurnEnd('tabB15')
    expect(status(tracker, 'tabB15')).toBe('waiting')
  })

  it('a truncation mid-hold keeps live spawn acks in the task list', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB17', cwd, initialLines(cwd))
    tracker.setStatus('tabB17', 'working')

    const ackAt = Date.now()
    const ack = spawnRec('toolu_keep', cwd)
    const padding = {
      type: 'assistant',
      timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(2000) }] },
      cwd
    }
    appendJsonl(file, [ack, padding])
    await tracker.reportTurnEnd('tabB17')
    expect(status(tracker, 'tabB17')).toBe('working')

    fs.writeFileSync(
      file,
      [...initialLines(cwd), ack].map((l) => JSON.stringify(l)).join('\n') + '\n'
    )
    await sleep(ackAt + ACK_AGE_PAST_THE_TRUNCATION_TICK_YET_INSIDE_ITS_SILENCE_CAP_MS - Date.now())
    expect(status(tracker, 'tabB17')).toBe('working')

    appendJsonl(file, [notifRec('toolu_keep', cwd)])
    await tracker.reportTurnEnd('tabB17')
    expect(status(tracker, 'tabB17')).toBe('waiting')
  }, 12_000)

  // CC§8
  it('a cloud agent (remote_launched) holds working — it has no local transcript', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabR1', cwd, initialLines(cwd))
    tracker.setStatus('tabR1', 'working')

    appendJsonl(file, [
      spawnRec('toolu_remote', cwd, 'remote_launched', { taskType: 'remote_agent' })
    ])
    await tracker.reportTurnEnd('tabR1')
    expect(status(tracker, 'tabR1')).toBe('working')

    appendJsonl(file, [attachNotifRec('toolu_remote', cwd)])
    await tracker.reportTurnEnd('tabR1')
    expect(status(tracker, 'tabR1')).toBe('waiting')
  })

  // CC§8
  it('a Workflow run holds working, and its nested agent transcripts keep it fresh', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabW1', cwd, initialLines(cwd))
    tracker.setStatus('tabW1', 'working')

    appendJsonl(file, [
      spawnRec('toolu_wf', cwd, 'async_launched', {
        taskType: 'local_workflow',
        runId: 'wf_abc123',
        workflowName: 'review-changes'
      })
    ])
    await tracker.reportTurnEnd('tabW1')
    expect(status(tracker, 'tabW1')).toBe('working')

    await sleep(HOLD_MS + 100)
    writeSubagentJsonl(cwd, SID, 'agent-1.jsonl', [subagentRec(Date.now())], 'workflows/wf_abc123')
    await sleep(SCAN_MS * 3)
    await tracker.reportTurnEnd('tabW1')
    expect(status(tracker, 'tabW1')).toBe('working')
  }, 10_000)

  it('a workflow agent deep under subagents/ promotes a resting dot', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabW2', cwd, initialLines(cwd))
    expect(status(tracker, 'tabW2')).toBe('waiting')

    await sleep(RESUME_MS + 300)
    writeSubagentJsonl(cwd, SID, 'agent-7.jsonl', [subagentRec(Date.now())], 'workflows/wf_deep')
    await waitFor(tracker, (s) => s.tabId === 'tabW2' && s.status === 'working', 8000)
  }, 12_000)

  it('a shell the model is BLOCKED on holds working (auto-backgrounded at its timeout)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabS1', cwd, initialLines(cwd))
    tracker.setStatus('tabS1', 'working')

    appendJsonl(file, [shellAckRec('toolu_build', cwd, { timedOutAfterMs: 120_000 })])
    await tracker.reportTurnEnd('tabS1')
    expect(status(tracker, 'tabS1')).toBe('working')

    appendJsonl(file, [
      queueNotifRec('toolu_build', 'enqueue', 'completed', shellTaskId('toolu_build'))
    ])
    await tracker.reportTurnEnd('tabS1')
    expect(status(tracker, 'tabS1')).toBe('waiting')
  })

  it('a shell the USER parked with Ctrl+B holds working too', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabS2', cwd, initialLines(cwd))
    tracker.setStatus('tabS2', 'working')

    appendJsonl(file, [shellAckRec('toolu_ctrlb', cwd, { backgroundedByUser: true })])
    await tracker.reportTurnEnd('tabS2')
    expect(status(tracker, 'tabS2')).toBe('working')
  })

  it('a plain run_in_background shell holds working until its exit notification', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabS3', cwd, initialLines(cwd))
    tracker.setStatus('tabS3', 'working')

    appendJsonl(file, [shellAckRec('toolu_devserver', cwd)])
    await tracker.reportTurnEnd('tabS3')
    expect(status(tracker, 'tabS3')).toBe('working')

    appendJsonl(file, [
      queueNotifRec('toolu_devserver', 'enqueue', 'completed', shellTaskId('toolu_devserver'))
    ])
    await tracker.reportTurnEnd('tabS3')
    expect(status(tracker, 'tabS3')).toBe('waiting')
  })

  it('a Monitor acked before any report is parked at the turn-end, and its notification clears the badge', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabS4', cwd, initialLines(cwd))
    tracker.setStatus('tabS4', 'working')

    appendJsonl(file, [monitorAckRec('toolu_mon', cwd)])
    await tracker.reportTurnEnd('tabS4')
    expect(status(tracker, 'tabS4')).toBe('waiting')
    expect(parked(tracker, 'tabS4')).toEqual([
      { id: 'mtoolu_mon', kind: 'monitor', label: 'mtoolu_mon', state: 'waiting' }
    ])

    appendJsonl(file, [attachNotifRec('toolu_mon', cwd, 'completed', 'mtoolu_mon')])
    await waitFor(tracker, (s) => s.tabId === 'tabS4' && s.background === undefined, 6000)
  }, 10_000)

  // CC§8
  it('a skill forked into the background holds working — its own wrap-up must not rest the dot', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabF1', cwd, initialLines(cwd))
    tracker.setStatus('tabF1', 'working')

    const edges: Array<{ prev?: SessionStatus; next: SessionStatus }> = []
    runtimeOf(tracker).on('status', (e: { prev?: SessionStatus; next: SessionStatus }) =>
      edges.push(e)
    )

    writeSubagentJsonl(cwd, SID, 'agent-forked.jsonl', [subagentRec(Date.now() - 1000)])
    appendJsonl(file, [forkedSkillRec('toolu_fork', cwd), mainAssistantRec(cwd)])
    await tracker.reportTurnEnd('tabF1')

    expect(status(tracker, 'tabF1')).toBe('working')
    expect(edges.find((e) => e.next === 'waiting')).toBeUndefined()
  })

  it('a forked skill retires on its terminal task-notification', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabF2', cwd, initialLines(cwd))
    tracker.setStatus('tabF2', 'working')

    appendJsonl(file, [forkedSkillRec('toolu_fork2', cwd)])
    await tracker.reportTurnEnd('tabF2')
    expect(status(tracker, 'tabF2')).toBe('working')

    appendJsonl(file, [notifRec('toolu_fork2', cwd)])
    await tracker.reportTurnEnd('tabF2')
    expect(status(tracker, 'tabF2')).toBe('waiting')
  })

  // CC§8
  it('a fork with no background flag never enters the task list (its result is already final)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabF3', cwd, initialLines(cwd))
    tracker.setStatus('tabF3', 'working')

    appendJsonl(file, [forkedSkillRec('toolu_sync_fork', cwd, false)])
    await tracker.reportTurnEnd('tabF3')
    expect(status(tracker, 'tabF3')).toBe('waiting')
  })

  // CC§8
  it("a background shell stopped via the UI retires on its 'stopped' notification", async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabS5', cwd, initialLines(cwd))
    tracker.setStatus('tabS5', 'working')

    appendJsonl(file, [shellAckRec('toolu_stopme', cwd)])
    await tracker.reportTurnEnd('tabS5')
    expect(status(tracker, 'tabS5')).toBe('working')

    appendJsonl(file, [
      queueNotifRec('toolu_stopme', 'enqueue', 'stopped', shellTaskId('toolu_stopme'))
    ])
    await tracker.reportTurnEnd('tabS5')
    expect(status(tracker, 'tabS5')).toBe('waiting')
  })

  // CC§8
  it('every delivered-notification shape retires its task (attachment / queue-op / legacy)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabN1', cwd, initialLines(cwd))
    tracker.setStatus('tabN1', 'working')

    for (const [id, notif] of [
      ['toolu_n_attach', attachNotifRec('toolu_n_attach', cwd)],
      ['toolu_n_queue', queueNotifRec('toolu_n_queue')],
      ['toolu_n_legacy', notifRec('toolu_n_legacy', cwd)]
    ] as Array<[string, unknown]>) {
      appendJsonl(file, [spawnRec(id, cwd)])
      await tracker.reportTurnEnd('tabN1')
      expect(status(tracker, 'tabN1')).toBe('working')

      appendJsonl(file, [notif])
      await tracker.reportTurnEnd('tabN1')
      expect(status(tracker, 'tabN1')).toBe('waiting')
      tracker.setStatus('tabN1', 'working')
    }
  }, 15_000)

  it('a NON-terminal task-notification does not retire a live task', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabN2', cwd, initialLines(cwd))
    tracker.setStatus('tabN2', 'working')

    appendJsonl(file, [spawnRec('toolu_prog', cwd)])
    await tracker.reportTurnEnd('tabN2')
    expect(status(tracker, 'tabN2')).toBe('working')

    appendJsonl(file, [attachNotifRec('toolu_prog', cwd, 'running')])
    await tracker.reportTurnEnd('tabN2')
    expect(status(tracker, 'tabN2')).toBe('working')
  })

  it('a notification quoted inside ordinary tool output cannot retire a task', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabN3', cwd, initialLines(cwd))
    tracker.setStatus('tabN3', 'working')

    appendJsonl(file, [spawnRec('toolu_quoted', cwd)])
    await tracker.reportTurnEnd('tabN3')
    expect(status(tracker, 'tabN3')).toBe('working')

    appendJsonl(file, [
      {
        type: 'user',
        timestamp: new Date().toISOString(),
        toolUseResult: { stdout: notifText('toolu_quoted', 'completed'), stderr: '' },
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_grep',
              content: notifText('toolu_quoted', 'completed')
            }
          ]
        },
        cwd
      }
    ])
    await tracker.reportTurnEnd('tabN3')
    expect(status(tracker, 'tabN3')).toBe('working')
  })

  // CC§8
  it('the wrap-up turn after a drain raises exactly one turn-done', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabD1', cwd, initialLines(cwd))
    tracker.setStatus('tabD1', 'working')

    const edges: Array<{ prev?: SessionStatus; next: SessionStatus }> = []
    runtimeOf(tracker).on('status', (e: { prev?: SessionStatus; next: SessionStatus }) =>
      edges.push(e)
    )

    appendJsonl(file, [spawnRec('toolu_wrap', cwd)])
    await tracker.reportTurnEnd('tabD1')
    expect(status(tracker, 'tabD1')).toBe('working')

    appendJsonl(file, [attachNotifRec('toolu_wrap', cwd)])
    const until = Date.now() + HOLD_MS * 2
    while (Date.now() < until) {
      appendJsonl(file, [mainAssistantRec(cwd)])
      await sleep(Math.max(20, Math.floor(HOLD_MS / 4)))
    }
    expect(status(tracker, 'tabD1')).toBe('working')

    await tracker.reportTurnEnd('tabD1')
    expect(status(tracker, 'tabD1')).toBe('waiting')
    expect(edges.filter((e) => e.next === 'waiting')).toHaveLength(1)
  }, 10_000)

  // CC§2
  it('interleaved sidechain records read as background, not main-loop, activity', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabX1', cwd, initialLines(cwd))
    tracker.setStatus('tabX1', 'working')

    appendJsonl(file, [spawnRec('toolu_side', cwd)])
    await sleep(SILENCE_MS + 100)
    const now = Date.now()
    appendJsonl(file, [mainAssistantRec(cwd, now - 200), mainAssistantRec(cwd, now, true)])
    await tracker.reportTurnEnd('tabX1')
    expect(status(tracker, 'tabX1')).toBe('working')
  })

  // CC§2
  it("a subagent's own prompt in the main transcript is not the user's: a held turn still self-releases", async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabX2', cwd, initialLines(cwd))
    tracker.setStatus('tabX2', 'working')

    appendJsonl(file, [spawnRec('toolu_side', cwd)])
    await tracker.reportTurnEnd('tabX2')
    expect(status(tracker, 'tabX2')).toBe('working')

    appendJsonl(file, [
      {
        type: 'user',
        timestamp: new Date().toISOString(),
        isSidechain: true,
        message: { role: 'user', content: 'look through the logs' },
        cwd
      },
      mainAssistantRec(cwd, Date.now(), true)
    ])
    await waitFor(tracker, (s) => s.tabId === 'tabX2' && s.status === 'waiting', 8000)
  }, 12_000)

  it('a turn-end racing the watch-tick parse of its own spawn ack still holds', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB18', cwd, initialLines(cwd))
    tracker.setStatus('tabB18', 'working')

    const first = tracker.reportTurnEnd('tabB18')
    appendJsonl(file, [spawnRec('toolu_coal', cwd)])
    const second = tracker.reportTurnEnd('tabB18')
    await Promise.all([first, second])
    expect(status(tracker, 'tabB18')).toBe('working')
  })
})

// CC§8
describe("run-state from the turn-end payload: the Stop hook's own task list decides, and a spawn ack only adds to it", () => {
  it('a reported live task holds working with NO ack in the transcript at all', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabP1', cwd, initialLines(cwd))
    tracker.setStatus('tabP1', 'working')

    const edges: Array<{ prev?: SessionStatus; next: SessionStatus }> = []
    runtimeOf(tracker).on('status', (e: { prev?: SessionStatus; next: SessionStatus }) =>
      edges.push(e)
    )

    await tracker.reportTurnEnd('tabP1', [
      { id: 'a1', type: 'subagent' },
      { id: 'a2', type: 'subagent' }
    ])
    expect(status(tracker, 'tabP1')).toBe('working')
    expect(edges.find((e) => e.next === 'waiting')).toBeUndefined()
  })

  // CC§8
  it('a reported empty list rests the dot even after a spawn ack this turn', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabP2', cwd, initialLines(cwd))
    tracker.setStatus('tabP2', 'working')

    appendJsonl(file, [spawnRec('toolu_mate', cwd, 'teammate_spawned')])
    await tracker.reportTurnEnd('tabP2', [])
    expect(status(tracker, 'tabP2')).toBe('waiting')
  })

  it('a reported task holds past the recency window with no ack on disk', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabP5', cwd, initialLines(cwd))
    tracker.setStatus('tabP5', 'working')

    await tracker.reportTurnEnd('tabP5', [{ id: 'a1', type: 'subagent' }])
    await sleep(HOLD_MS + SCAN_MS + 150)
    expect(status(tracker, 'tabP5')).toBe('working')
  }, 12_000)

  it('a reported hold still self-releases at the silence cap (tasks died silently)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabP6', cwd, initialLines(cwd))
    tracker.setStatus('tabP6', 'working')

    await tracker.reportTurnEnd('tabP6', [{ id: 'a1', type: 'subagent' }])
    await waitFor(tracker, (s) => s.tabId === 'tabP6' && s.status === 'waiting', 8000)
  }, 12_000)
})

// CC§2
describe('Esc interrupt as turn-end: no Stop ever fires, so the interrupt record ends the turn, gated on background work like a Stop', () => {
  it('an interrupt mid-turn lands waiting (no Stop hook ever fires)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabI1', cwd, initialLines(cwd))
    tracker.setStatus('tabI1', 'working')

    appendJsonl(file, [interruptRec(cwd)])
    await waitFor(tracker, (s) => s.tabId === 'tabI1' && s.status === 'waiting', 8000)
  }, 12_000)

  it('an interrupt at a permission prompt lands waiting, never working', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabI2', cwd, initialLines(cwd))
    tracker.setStatus('tabI2', 'approval')

    const edges: Array<{ prev?: SessionStatus; next: SessionStatus }> = []
    runtimeOf(tracker).on('status', (e: { prev?: SessionStatus; next: SessionStatus }) =>
      edges.push(e)
    )

    appendJsonl(file, [interruptRec(cwd, Date.now(), true)])
    await waitFor(tracker, (s) => s.tabId === 'tabI2' && s.status === 'waiting', 8000)
    expect(edges.some((e) => e.next === 'working')).toBe(false)
  }, 12_000)

  it('an interrupt with live background tasks holds working until the drain', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabI3', cwd, initialLines(cwd))
    tracker.setStatus('tabI3', 'working')

    appendJsonl(file, [spawnRec('toolu_esc_bg', cwd), interruptRec(cwd)])
    await sleep(SCAN_MS * 4 + 200)
    expect(status(tracker, 'tabI3')).toBe('working')

    appendJsonl(file, [attachNotifRec('toolu_esc_bg', cwd)])
    await waitFor(tracker, (s) => s.tabId === 'tabI3' && s.status === 'waiting', 8000)
  }, 12_000)

  it('an interrupt followed by a queued prompt in the same batch stays working', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabI4', cwd, initialLines(cwd))
    tracker.setStatus('tabI4', 'working')

    const edges: Array<{ prev?: SessionStatus; next: SessionStatus }> = []
    runtimeOf(tracker).on('status', (e: { prev?: SessionStatus; next: SessionStatus }) =>
      edges.push(e)
    )

    appendJsonl(file, [
      interruptRec(cwd),
      {
        type: 'user',
        timestamp: new Date().toISOString(),
        message: { role: 'user', content: 'try again' },
        cwd
      }
    ])
    await sleep(SCAN_MS * 4 + 200)
    expect(status(tracker, 'tabI4')).toBe('working')
    expect(edges.some((e) => e.next === 'waiting')).toBe(false)
  }, 10_000)

  it('a hook transition newer than the interrupt record outranks it', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabI5', cwd, initialLines(cwd))

    appendJsonl(file, [interruptRec(cwd, Date.now() - 100)])
    tracker.setStatus('tabI5', 'working')
    await sleep(SCAN_MS * 4 + 200)
    expect(status(tracker, 'tabI5')).toBe('working')
  }, 10_000)

  it('a historical interrupt in the catch-up replay drives nothing', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const tracker2 = tracker
    const old = interruptRec(cwd, Date.now() - 60_000)
    await bindCaughtUp(tracker2, 'tabI6', cwd, [...initialLines(cwd), old])
    expect(status(tracker2, 'tabI6')).toBe('waiting')

    tracker2.setStatus('tabI6', 'working')
    await sleep(SCAN_MS * 3 + 200)
    expect(status(tracker2, 'tabI6')).toBe('working')
  }, 10_000)
})

function machineSaid(shells: ToolShellOnMachine[], programsListed = true): ToolShellsOnMachine {
  return { outputs: shells.map((s) => s.output), shells: programsListed ? shells : null }
}

function machineShell(
  id: string,
  sh: Partial<ToolShellOnMachine> = {},
  sessionId = SID
): ToolShellOnMachine {
  return {
    output: `/tmp/claude-1000/-home-u-proj/${sessionId}/tasks/${id}.output`,
    pid: 1,
    ageMs: 0,
    outputBytes: 0,
    listening: false,
    cpuMsByPid: new Map([[1, 0]]),
    ...sh
  }
}

type StagedShell = { ageMs?: number; listening?: boolean; cpuMs?: number }

function stageProcs(tracker: SessionTracker, shells: Record<string, StagedShell>): void {
  tracker.pidOf = () => 4242
  tracker.inspect = async () => ({
    at: Date.now(),
    shells: new Map(
      Object.entries(shells).map(([id, s]) => [
        id,
        {
          pid: 1,
          ageMs: s.ageMs ?? 0,
          listening: !!s.listening,
          cpuMsByPid: new Map([[1, s.cpuMs ?? 0]]),
          outputBytes: 0
        }
      ])
    )
  })
}

function commandUseRec(
  toolUseId: string,
  cwd: string,
  command: string | Record<string, unknown>,
  name = 'Bash'
): unknown {
  const input = typeof command === 'string' ? { command } : command
  return {
    type: 'assistant',
    timestamp: new Date().toISOString(),
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', id: toolUseId, name, input }]
    },
    cwd
  }
}

function writeTeammateJsonl(
  cwd: string,
  sessionId: string,
  agentId: string,
  lines: unknown[]
): string {
  const dir = path.join(projectsRoot, encodeCwd(cwd), sessionId, 'subagents')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, `agent-${agentId}.meta.json`),
    JSON.stringify({ agentType: 'worker', name: agentId, taskKind: 'in_process_teammate' })
  )
  const file = path.join(dir, `agent-${agentId}.jsonl`)
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  return file
}

function parked(tracker: SessionTracker, tabId: string): unknown {
  return tracker.list().find((s) => s.tabId === tabId)?.background
}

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

  it('a reported shell holds working and is listed as running while a tool shell holds its output file, and both clear once it is gone', async () => {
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
      { id: 'btoolu_sh', kind: 'command', label: 'npm test', state: 'working' }
    ])
    stageProcs(tracker, {})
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
      { id: 'btoolu_e2e', kind: 'command', label: 'npx playwright test', state: 'working' }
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
      { id: 'btoolu_relaunch', kind: 'command', label: 'npx playwright test', state: 'working' }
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
      { id: 'btoolu_printing', kind: 'command', label: 'npx playwright test', state: 'working' }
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
        label: 'npx playwright test > e2e.txt 2>&1',
        state: 'working'
      }
    ])
    await waitFor(tracker, (s) => s.tabId === 'tabL10' && s.status === 'waiting', JOB_PAUSE_MS * 2)
    expect(parked(tracker, 'tabL10')).toEqual([
      {
        id: 'btoolu_job',
        kind: 'server',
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
      { id: 'btoolu_late', kind: 'command', label: 'npm run serve-then-test', state: 'working' }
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
        label: 'npm run build && npm run preview',
        state: 'waiting',
        ageMs: 0
      }
    ])
  }, 10_000)

  it('a long job that listens on nothing is work however old it is', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabL6', cwd, initialLines(cwd))
    tracker.setStatus('tabL6', 'working')
    appendJsonl(file, [
      commandUseRec('toolu_wait', cwd, 'until ! pgrep -f vitest; do sleep 5; done'),
      shellAckRec('toolu_wait', cwd)
    ])
    stageProcs(tracker, { btoolu_wait: { ageMs: 5 * 3600_000 } })
    await tracker.reportTurnEnd('tabL6', [{ id: 'btoolu_wait', type: 'shell' }])
    await sleep(SERVER_QUIET_MS * 4 + SCAN_MS * 2)
    expect(status(tracker, 'tabL6')).toBe('working')
    expect(parked(tracker, 'tabL6')).toEqual([
      {
        id: 'btoolu_wait',
        kind: 'command',
        label: 'until ! pgrep -f vitest; do sleep 5; done',
        state: 'working'
      }
    ])
  }, 10_000)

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

  it("on a remote tab, a reported shell the machine's heartbeat keeps finding holds working past the silence cap, a heartbeat taken before the turn ended does not end it, and the dot rests once a heartbeat no longer finds it", async () => {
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
        { id: 'btoolu_r', kind: 'command', label: 'npm test', state: 'working' }
      ])
      running = false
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
          label: 'python3 -m http.server 4179',
          state: 'waiting',
          ageMs: 0
        }
      ])
    } finally {
      stop()
    }
  }, 12_000)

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
    stageProcs(tracker, {})
    await waitFor(tracker, (s) => s.tabId === 'tabL15' && s.status === 'waiting', 6000)
  }, 10_000)
})

function stageAllClear(tracker: SessionTracker): void {
  stageProcs(tracker, {})
  runtimeOf(tracker).activeTabId = () => null
  runtimeOf(tracker).heldTabs = () => new Set<string>()
  runtimeOf(tracker).needsUser = () => false
}

function recordAutoCloses(tracker: SessionTracker): string[] {
  const seen: string[] = []
  runtimeOf(tracker).on('auto-close', ({ tabId }: { tabId: string }) => seen.push(tabId))
  return seen
}

async function idleSession(tracker: SessionTracker, tabId: string, cwd: string): Promise<string[]> {
  const closes = recordAutoCloses(tracker)
  await bindCaughtUp(tracker, tabId, cwd, initialLines(cwd))
  await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'idle', 5000)
  return closes
}

async function waitForClose(closes: string[], tabId: string): Promise<void> {
  const until = Date.now() + 8000
  while (!closes.includes(tabId) && Date.now() < until) await sleep(25)
  expect(closes).toContain(tabId)
}

async function expectStays(closes: string[]): Promise<void> {
  await sleep(IDLE_CLOSE_MS * 2 + 300)
  expect(closes).toEqual([])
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

  it('closes an idle remote session too, with no process check (this Mac cannot see that machine)', async () => {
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

  it('never closes a session whose claude still holds a live tool shell', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    stageAllClear(tracker)
    const closes = await idleSession(tracker, 'tabA8', cwd)
    stageProcs(tracker, { bbg: { ageMs: 0 } })
    await expectStays(closes)
  }, 10_000)

  it('never closes a session the process table cannot be read for', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    stageAllClear(tracker)
    const closes = await idleSession(tracker, 'tabA9', cwd)
    tracker.inspect = async () => null
    await expectStays(closes)
  }, 10_000)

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
