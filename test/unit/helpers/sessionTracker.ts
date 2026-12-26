import { beforeAll, afterAll, afterEach, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import type { ClaudeSessionInfo as SessionInfo } from '../../../src/agents/claude/main/claudeSessionInfo'
import { encodeCwd } from '@shared/cwdKey'

export type SessionTracker = import('../../../src/agents/claude/main/sessionTracker').SessionTracker
export let trackerWiredAsTheAppWiresIt: typeof import('./claudeRunState').trackerWiredAsTheAppWiresIt
export let runtimeOf: typeof import('./claudeRunState').runtimeOf
export let scratchpadDirFor: typeof import('../../../src/agents/claude/main/sessionTracker').scratchpadDirFor
export let classifyUserPrompt: typeof import('../../../src/agents/claude/main/sessionTracker').classifyUserPrompt
export let transcriptTurns: typeof import('../../../src/agents/claude/main/sessionTracker').transcriptTurns
export let transcriptTurnsInOrder: typeof import('../../../src/agents/claude/main/sessionTracker').transcriptTurnsInOrder
export let lastTurnsOfLines: typeof import('../../../src/agents/claude/main/sessionTracker').lastTurnsOfLines
export let TRANSCRIPT_TAIL_FIRST_READ_BYTES: number
export let home: string
export let projectsRoot: string
export const RELOCATE_SETTLE_STRETCHED_PAST_THE_500MS_FILE_POLL_MS = '2000'
export const TURN_TEXT_WAIT_SHORTENED_MS = 1500
export const READ_PIECE_SMALLER_THAN_ONE_RECORD_BYTES = '100'
export const READ_PIECE_HOLDING_MANY_RECORDS_BYTES = '65536'

export const trackers: SessionTracker[] = []

export function newTracker(): SessionTracker {
  const t = trackerWiredAsTheAppWiresIt()
  trackers.push(t)
  return t
}

export function makeWorkspace(files: Record<string, string>): string {
  const cwd = fs.mkdtempSync(path.join(home, 'ws-'))
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(cwd, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content)
  }
  return fs.realpathSync(cwd)
}

export function writeJsonl(cwd: string, sessionId: string, lines: unknown[]): string {
  const dir = path.join(projectsRoot, encodeCwd(cwd))
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, sessionId + '.jsonl')
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  return file
}

export function writeSubagentJsonl(
  cwd: string,
  sessionId: string,
  name: string,
  lines: unknown[]
): string {
  const dir = path.join(projectsRoot, encodeCwd(cwd), sessionId, 'subagents')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, name)
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  return file
}

export const HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS = 15000

export function waitFor(
  tracker: SessionTracker,
  pred: (s: SessionInfo) => boolean,
  timeoutMs = HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS
): Promise<SessionInfo> {
  return new Promise((resolve, reject) => {
    const done = (s: SessionInfo): void => {
      clearTimeout(to)
      tracker.off('update', onUpdate)
      resolve(s)
    }
    const onUpdate = (list: SessionInfo[]): void => {
      const m = list.find(pred)
      if (m) done(m)
    }
    const to = setTimeout(() => {
      tracker.off('update', onUpdate)
      reject(new Error('timed out waiting for session update'))
    }, timeoutMs)
    tracker.on('update', onUpdate)
    const cur = (tracker as unknown as { list(): SessionInfo[] }).list().find(pred)
    if (cur) done(cur)
  })
}

export function repoWithWorktree(name: string): { repo: string; wt: string } {
  const repo = makeWorkspace({})
  fs.mkdirSync(path.join(repo, '.git', 'worktrees', name), { recursive: true })
  const wt = path.join(repo, '.claude', 'worktrees', name)
  fs.mkdirSync(wt, { recursive: true })
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', name)}\n`)
  return { repo, wt }
}

export const SID = '11111111-1111-4111-8111-111111111111'

export const A_TASK_NOTIFICATION = {
  type: 'user',
  isSidechain: false,
  origin: { kind: 'task-notification' },
  message: { role: 'user', content: '<task-notification><status>completed</status>' }
}

export const at = (s: number): string => new Date(Date.UTC(2026, 9, 3, 4, 29, s)).toISOString()
export const human = (text: string, s: number): unknown => ({
  type: 'user',
  origin: { kind: 'human' },
  isSidechain: false,
  timestamp: at(s),
  message: { role: 'user', content: text }
})
export const said = (block: unknown, s: number, over: object = {}): unknown => ({
  type: 'assistant',
  isSidechain: false,
  timestamp: at(s),
  message: { role: 'assistant', content: [block] },
  ...over
})
export const text = (t: string): unknown => ({ type: 'text', text: t })

export const turnsEnded = (tracker: SessionTracker): { said: string[]; reply: string }[] => {
  const ended: { said: string[]; reply: string }[] = []
  tracker.on('turn-ended', (e) =>
    ended.push({ said: e.turn.said.map((l) => l.text), reply: e.turn.reply })
  )
  return ended
}

export const appendLive = (file: string, ...lines: unknown[]): void =>
  fs.appendFileSync(
    file,
    lines
      .map((l) => JSON.stringify({ ...(l as object), timestamp: new Date().toISOString() }))
      .join('\n') + '\n'
  )

export const toolCallAndItsResult = (id: string): unknown[] => [
  said({ type: 'tool_use', id, name: 'Bash', input: { command: 'cat build.log' } }, 0),
  {
    type: 'user',
    isSidechain: false,
    message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result' }] }
  }
]

export async function taskTurnUpToItsStop(
  tracker: SessionTracker,
  tab: string,
  file: string,
  id: string
): Promise<void> {
  tracker.receive(tab, { type: 'prompt' })
  appendLive(file, A_TASK_NOTIFICATION, ...toolCallAndItsResult(id))
  await waitFor(tracker, (x) => x.tabId === tab && x.status === 'working')
  tracker.receive(tab, { type: 'stop' })
  await waitFor(tracker, (x) => x.tabId === tab && x.status !== 'working')
}

export async function taskTurnsWhoseOnlyWordsLandAfterTheirStop(
  tracker: SessionTracker,
  tab: string,
  file: string,
  lateMs: number
): Promise<void> {
  const ended = turnsEnded(tracker)
  const taskTurn = async (id: string, words: string): Promise<void> => {
    await taskTurnUpToItsStop(tracker, tab, file, id)
    await new Promise((r) => setTimeout(r, lateMs))
    appendLive(file, said(text(words), 0))
  }
  const untilEnded = { timeout: HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS }

  await taskTurn('toolu_task1', 'The build passed.')
  await expect.poll(() => ended, untilEnded).toEqual([{ said: [], reply: 'The build passed.' }])

  await taskTurn('toolu_task2', 'The tests passed.')
  await expect
    .poll(() => ended, untilEnded)
    .toEqual([
      { said: [], reply: 'The build passed.' },
      { said: [], reply: 'The tests passed.' }
    ])
}

export function useSessionTrackers(
  turnTextWaitMs = TURN_TEXT_WAIT_SHORTENED_MS,
  readPieceBytes = READ_PIECE_SMALLER_THAN_ONE_RECORD_BYTES
): void {
  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-tracker-home-'))
    process.env.HOME = home
    process.env.KOLOFT_RELOCATE_SETTLE_MS = RELOCATE_SETTLE_STRETCHED_PAST_THE_500MS_FILE_POLL_MS
    process.env.KOLOFT_TURN_TEXT_WAIT_MS = String(turnTextWaitMs)
    process.env.KOLOFT_APPEND_READ_CHUNK_BYTES = readPieceBytes
    projectsRoot = path.join(home, '.claude', 'projects')
    ;({
      scratchpadDirFor,
      classifyUserPrompt,
      transcriptTurns,
      transcriptTurnsInOrder,
      lastTurnsOfLines,
      TRANSCRIPT_TAIL_FIRST_READ_BYTES
    } = await import('../../../src/agents/claude/main/sessionTracker'))
    ;({ trackerWiredAsTheAppWiresIt, runtimeOf } = await import('./claudeRunState'))
  })
  afterAll(async () => {
    fs.rmSync(home, { recursive: true, force: true })
    const { app } = await import('electron')
    fs.rmSync(app.getPath('userData'), { recursive: true, force: true })
  })
  afterEach(() => {
    for (const t of trackers) for (const s of t.list()) t.untrack(s.tabId)
    trackers.length = 0
  })
}
