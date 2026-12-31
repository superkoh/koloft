import { expect, beforeAll, afterAll, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import type { ClaudeSessionInfo as SessionInfo } from '../../../src/agents/claude/main/claudeSessionInfo'
import { encodeCwd } from '@shared/cwdKey'
import type {
  ToolShellOnMachine,
  ToolShellsOnMachine
} from '../../../src/agents/claude/main/machineToolShells'

export const HOLD_MS = 400
export const SILENCE_MS = 1500
export const SCAN_MS = 250
export const RESUME_MS = 300
export const SERVER_QUIET_MS = 300
export const TEAMMATE_QUIET_MS = 1000
export const PROCS_SCAN_MS = 100
export const ROOM_FOR_A_SCAN_LATE_UNDER_LOAD_MS = SCAN_MS * 2 + 500
export const JOB_PAUSE_MS = 5000
export const COMPACT_THAT_WAITED_MS = 5000
export const ONLY_WAITS_MS = JOB_PAUSE_MS + SERVER_QUIET_MS * 2
export const MACHINE_ANSWER_TRUSTED_MS = 3000
export const IDLE_MS = 2000
export const IDLE_CLOSE_MS = 400
export const ACK_AGE_PAST_THE_TRUNCATION_TICK_YET_INSIDE_ITS_SILENCE_CAP_MS = SILENCE_MS - 400

export type SessionTracker = import('../../../src/agents/claude/main/sessionTracker').SessionTracker
export let sessionEventFromHook: typeof import('../../../src/agents/claude/main/sessionTracker').sessionEventFromHook
export let trackerWiredAsTheAppWiresIt: typeof import('./claudeRunState').trackerWiredAsTheAppWiresIt
export let runtimeOf: typeof import('./claudeRunState').runtimeOf
export let home: string
export let projectsRoot: string

export const trackers: SessionTracker[] = []

export function newTracker(): SessionTracker {
  const t = trackerWiredAsTheAppWiresIt()
  trackers.push(t)
  return t
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export function makeWorkspace(): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(home, 'ws-')))
}

export function jsonlPath(cwd: string, sessionId: string): string {
  const dir = path.join(projectsRoot, encodeCwd(cwd))
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, sessionId + '.jsonl')
}

export function writeJsonl(cwd: string, sessionId: string, lines: unknown[]): string {
  const file = jsonlPath(cwd, sessionId)
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  return file
}

export function appendJsonl(file: string, lines: unknown[]): void {
  fs.appendFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
}

export function writeSubagentJsonl(
  cwd: string,
  sessionId: string,
  name: string,
  lines: unknown[],
  subPath = ''
): string {
  const dir = path.join(projectsRoot, encodeCwd(cwd), sessionId, 'subagents', subPath)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, name)
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  return file
}

export const agentTaskId = (toolUseId: string): string => 'a' + toolUseId
export const shellTaskId = (toolUseId: string): string => 'b' + toolUseId

// CC§8
export function spawnRec(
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
export function forkedSkillRec(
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
export function shellAckRec(
  toolUseId: string,
  cwd: string,
  extra: Record<string, unknown> = {}
): unknown {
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
export function notifText(
  toolUseId: string,
  status: string,
  taskId = agentTaskId(toolUseId)
): string {
  return (
    `<task-notification>\n<task-id>${taskId}</task-id>\n` +
    `<tool-use-id>${toolUseId}</tool-use-id>\n<status>${status}</status>\n` +
    `<summary>done</summary>\n</task-notification>`
  )
}

// CC§8
export function aNewClaudeLostTrackOf(what: string, toolUseId: string, taskId: string): object[] {
  const said = notifText(toolUseId, 'stopped', taskId).replace(
    'done',
    `${what} didn't finish before the previous session ended`
  )
  const timestamp = new Date().toISOString()
  return [
    { type: 'queue-operation', operation: 'enqueue', timestamp, content: said },
    {
      type: 'user',
      timestamp,
      promptId: `prompt-${taskId}`,
      origin: { kind: 'task-notification' },
      queueTranscriptOnly: true,
      message: { role: 'user', content: said }
    }
  ]
}

// CC§8
export function attachNotifRec(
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
export function queueNotifRec(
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

// CC§8
export const shellEndedRec = (toolUseId: string, status = 'completed'): unknown =>
  queueNotifRec(toolUseId, 'enqueue', status, shellTaskId(toolUseId))

// CC§8
export function taskStopRec(toolUseId: string, cwd: string, command: string): unknown {
  const task_id = shellTaskId(toolUseId)
  const message = `Successfully stopped task: ${task_id} (${command})`
  const said = { message, task_id, task_type: 'local_bash', command }
  return {
    type: 'user',
    timestamp: new Date().toISOString(),
    toolUseResult: said,
    message: {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'toolu_taskstop', content: JSON.stringify(said) }
      ]
    },
    cwd
  }
}

// CC§2
export function interruptRec(
  cwd: string,
  atMs = Date.now(),
  forToolUse = false,
  promptId?: string
): unknown {
  return {
    type: 'user',
    timestamp: new Date(atMs).toISOString(),
    isSidechain: false,
    promptId,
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

// CC§2
export function toolResultRec(
  cwd: string,
  promptId: string,
  atMs = Date.now(),
  stopped = false
): unknown {
  return {
    type: 'user',
    timestamp: new Date(atMs).toISOString(),
    isSidechain: false,
    promptId,
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'toolu_a',
          content: 'said by the tool',
          is_error: stopped
        }
      ]
    },
    cwd
  }
}

// CC§2
export const recordsOfAStopDuringATool = (
  cwd: string,
  promptId: string,
  atMs = Date.now()
): unknown[] => [toolResultRec(cwd, promptId, atMs, true), interruptRec(cwd, atMs, true, promptId)]

// CC§2 CC§3
export function promptRec(
  cwd: string,
  content: string,
  promptId: string,
  turnOrigin?: 'peer' | 'scheduled'
): unknown {
  return {
    type: 'user',
    timestamp: new Date().toISOString(),
    isSidechain: false,
    promptId,
    ...(turnOrigin && { isMeta: true, turnOrigin }),
    message: { role: 'user', content },
    cwd
  }
}

// CC§8
export function monitorAckRec(toolUseId: string, cwd: string, taskId = 'm' + toolUseId): unknown {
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

export function mainAssistantRec(cwd: string, atMs = Date.now(), sidechain = false): unknown {
  return {
    type: 'assistant',
    timestamp: new Date(atMs).toISOString(),
    isSidechain: sidechain,
    message: { role: 'assistant', content: [{ type: 'text', text: 'working…' }] },
    cwd
  }
}

export function notifRec(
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

export function subagentRec(atMs: number): unknown {
  return {
    type: 'assistant',
    timestamp: new Date(atMs).toISOString(),
    message: { role: 'assistant', content: [{ type: 'text', text: 'thinking…' }] }
  }
}

// CC§8
export function helperSaidRec(
  stopReason: 'tool_use' | 'end_turn' | 'stop_sequence',
  content: Record<string, unknown>,
  extra: Record<string, unknown> = {}
): unknown {
  return {
    type: 'assistant',
    timestamp: new Date().toISOString(),
    isSidechain: true,
    message: { role: 'assistant', content: [content], stop_reason: stopReason },
    ...extra
  }
}

export function initialLines(cwd: string): unknown[] {
  return [
    { type: 'user', message: { role: 'user', content: 'do some work' }, cwd },
    {
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: 'on it' }] },
      cwd
    }
  ]
}

export function status(tracker: SessionTracker, tabId: string): string | undefined {
  return tracker.list().find((s) => s.tabId === tabId)?.status
}

export function waitFor(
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

export const SID = '22222222-2222-4222-8222-222222222222'

export async function bindCaughtUp(
  tracker: SessionTracker,
  tabId: string,
  cwd: string,
  lines: unknown[],
  onAMachine = false
): Promise<string> {
  tracker.track(
    tabId,
    cwd,
    onAMachine ? { host: 'devbox', projectsRoot, tmuxName: 'k-' + SID } : undefined
  )
  const file = writeJsonl(cwd, SID, lines)
  tracker.bindSession(tabId, file, SID, cwd)
  await waitFor(tracker, (s) => s.tabId === tabId && s.title === 'do some work')
  return file
}

export function machineSaid(
  shells: ToolShellOnMachine[],
  programsListed = true
): ToolShellsOnMachine {
  return { outputs: shells.map((s) => s.output), shells: programsListed ? shells : null }
}

export function machineShell(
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

export type StagedShell = { ageMs?: number; listening?: boolean; cpuMs?: number }

export function stageProcs(tracker: SessionTracker, shells: Record<string, StagedShell>): void {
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

export function commandUseRec(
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

export function writeTeammateJsonl(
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

export function parked(tracker: SessionTracker, tabId: string): unknown {
  return tracker.list().find((s) => s.tabId === tabId)?.background
}

export async function remoteTabWithAShell(tabId: string, command: string): Promise<SessionTracker> {
  const cwd = makeWorkspace()
  const tracker = newTracker()
  tracker.track(tabId, cwd, { host: 'devbox', projectsRoot, tmuxName: 'k-' + SID })
  const file = writeJsonl(cwd, SID, initialLines(cwd))
  tracker.bindSession(tabId, file, SID, cwd)
  await waitFor(tracker, (s) => s.tabId === tabId && s.title === 'do some work')
  appendJsonl(file, [commandUseRec('toolu_r', cwd, command), shellAckRec('toolu_r', cwd)])
  return tracker
}

export function heartbeats(
  tracker: SessionTracker,
  says: () => ToolShellsOnMachine | null
): () => void {
  const beat = setInterval(
    () => tracker.toolShellsOnMachineSaid('devbox', says(), Date.now()),
    PROCS_SCAN_MS / 2
  )
  return () => clearInterval(beat)
}

export function claudeWrites(tracker: SessionTracker, tabId: string, line: unknown): void {
  appendJsonl(tracker.infoOf(tabId)!.jsonlPath!, [line])
}

export const SECOND_SID = '33333333-3333-4333-8333-333333333333'
export const THIRD_SID = '44444444-4444-4444-8444-444444444444'
export const FOURTH_SID = '55555555-5555-4555-8555-555555555555'

// CC§5
export const copiedByABranch = (left: string): unknown[] =>
  fs
    .readFileSync(left, 'utf8')
    .trimEnd()
    .split('\n')
    .map((record) => ({
      ...JSON.parse(record),
      forkedFrom: { sessionId: path.basename(left, '.jsonl') }
    }))

export function goesOnInAnotherConversation(
  tracker: SessionTracker,
  tabId: string,
  source: 'clear' | 'resume' | 'fork',
  sid = SECOND_SID,
  lines = source === 'fork'
    ? copiedByABranch(tracker.infoOf(tabId)!.jsonlPath!)
    : initialLines(tracker.infoOf(tabId)!.cwd)
): void {
  const { cwd } = tracker.infoOf(tabId)!
  const transcript = writeJsonl(cwd, sid, lines)
  tracker.bindSession(tabId, transcript, sid, cwd, '', source)
}

export function statusEdges(tracker: SessionTracker): string[] {
  const edges: string[] = []
  runtimeOf(tracker).on('status', (e: { next: string }) => edges.push(e.next))
  return edges
}

export const BUILD_THEN_EXEC_TO_A_FILE = 'npm run build && exec node run.mjs > run.log 2>&1'
const SO_THE_LAUNCH_IS_OLDER_THAN_WHAT_IS_TYPED_NEXT_MS = 5
export const LEFT_BY_THE_TURN = [{ id: 'btoolu_r', type: 'shell' }]

export function looksAtShells(
  tracker: SessionTracker,
  shellsSeen: () => ToolShellOnMachine[] | null
): void {
  tracker.pidOf = () => 4242
  tracker.inspect = async (_, isOurs) => {
    const seen = shellsSeen()?.filter(({ output }) => isOurs(output))
    if (!seen) return null
    const shells = seen.map(({ output, ...sh }) => [path.basename(output, '.output'), sh] as const)
    return { at: Date.now(), shells: new Map(shells) }
  }
}

export async function tabWithACommand(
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
  await sleep(SO_THE_LAUNCH_IS_OLDER_THAN_WHAT_IS_TYPED_NEXT_MS)
  looksAtShells(tracker, shellsSeen)
  return { tracker, stop: () => {} }
}

export function stageAllClear(tracker: SessionTracker): void {
  stageProcs(tracker, {})
  runtimeOf(tracker).activeTabId = () => null
  runtimeOf(tracker).heldTabs = () => new Set<string>()
  runtimeOf(tracker).needsUser = () => false
}

export function recordAutoCloses(tracker: SessionTracker): string[] {
  const seen: string[] = []
  runtimeOf(tracker).on('auto-close', ({ tabId }: { tabId: string }) => seen.push(tabId))
  return seen
}

export async function idleSession(
  tracker: SessionTracker,
  tabId: string,
  cwd: string
): Promise<string[]> {
  const closes = recordAutoCloses(tracker)
  await bindCaughtUp(tracker, tabId, cwd, initialLines(cwd))
  await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'idle', 5000)
  return closes
}

export async function waitForClose(closes: string[], tabId: string): Promise<void> {
  const until = Date.now() + 8000
  while (!closes.includes(tabId) && Date.now() < until) await sleep(25)
  expect(closes).toContain(tabId)
}

export async function expectStays(closes: string[]): Promise<void> {
  await sleep(IDLE_CLOSE_MS * 2 + 300)
  expect(closes).toEqual([])
}

export function useRunStateTrackers({
  silenceMs = SILENCE_MS,
  holdMs = HOLD_MS,
  machineAnswerTrustedMs = MACHINE_ANSWER_TRUSTED_MS
} = {}): void {
  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-bgstatus-home-'))
    process.env.HOME = home
    process.env.KOLOFT_STOP_HOLD_MS = String(holdMs)
    process.env.KOLOFT_BG_SILENCE_MS = String(silenceMs)
    process.env.KOLOFT_SUBAGENT_SCAN_MS = String(SCAN_MS)
    process.env.KOLOFT_RESUME_AFTER_STOP_MS = String(RESUME_MS)
    process.env.KOLOFT_SERVER_QUIET_MS = String(SERVER_QUIET_MS)
    process.env.KOLOFT_TEAMMATE_QUIET_MS = String(TEAMMATE_QUIET_MS)
    process.env.KOLOFT_PROCS_SCAN_MS = String(PROCS_SCAN_MS)
    process.env.KOLOFT_JOB_PAUSE_MS = String(JOB_PAUSE_MS)
    process.env.KOLOFT_ONLY_WAITS_MS = String(ONLY_WAITS_MS)
    process.env.KOLOFT_COMPACT_THAT_WAITED_MS = String(COMPACT_THAT_WAITED_MS)
    process.env.KOLOFT_MACHINE_ANSWER_TRUSTED_MS = String(machineAnswerTrustedMs)
    process.env.KOLOFT_IDLE_MS = String(IDLE_MS)
    process.env.KOLOFT_IDLE_CLOSE_MS = String(IDLE_CLOSE_MS)
    projectsRoot = path.join(home, '.claude', 'projects')
    ;({ sessionEventFromHook } = await import('../../../src/agents/claude/main/sessionTracker'))
    ;({ trackerWiredAsTheAppWiresIt, runtimeOf } = await import('./claudeRunState'))
  })
  afterAll(async () => {
    const { app } = await import('electron')
    fs.rmSync(app.getPath('userData'), { recursive: true, force: true })
    delete process.env.KOLOFT_STOP_HOLD_MS
    delete process.env.KOLOFT_BG_SILENCE_MS
    delete process.env.KOLOFT_SUBAGENT_SCAN_MS
    delete process.env.KOLOFT_RESUME_AFTER_STOP_MS
    delete process.env.KOLOFT_SERVER_QUIET_MS
    delete process.env.KOLOFT_TEAMMATE_QUIET_MS
    delete process.env.KOLOFT_PROCS_SCAN_MS
    delete process.env.KOLOFT_JOB_PAUSE_MS
    delete process.env.KOLOFT_ONLY_WAITS_MS
    delete process.env.KOLOFT_COMPACT_THAT_WAITED_MS
    delete process.env.KOLOFT_MACHINE_ANSWER_TRUSTED_MS
    delete process.env.KOLOFT_IDLE_MS
    delete process.env.KOLOFT_IDLE_CLOSE_MS
    fs.rmSync(home, { recursive: true, force: true })
  })
  afterEach(() => {
    for (const t of trackers) for (const s of t.list()) t.untrack(s.tabId)
    trackers.length = 0
  })
}
