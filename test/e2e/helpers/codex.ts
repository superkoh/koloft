import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import { expect } from './app'
import type { E2EEnv } from './env'
import { newSessionInWith, startSessionIn, waitStartupTurnOver, wsRows } from './p1'

export interface CodexCall {
  pid: number
  program: string
  argv: string[]
  cwd: string
  effectiveCwd: string
  sessionId: string
  method: string
  cols: number | null
  codexHome: string | null
}

export function fakeCodexLog<T>(env: Pick<E2EEnv, 'home'>, name: string): T[] {
  const file = path.join(env.home, name)
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as T]
      } catch {
        return []
      }
    })
}

export function everythingTheStandInModelGot(messagesLog: string, prompt: string): string[] {
  return messagesLog
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const r = JSON.parse(line) as {
        instructions: string
        messages: { role: string; text: string }[]
      }
      return [r.instructions, ...r.messages.map((m) => m.text)].join('\n')
    })
    .filter((all) => all.includes(prompt))
}

export const CODEX_HOOK_OUTPUT_LOG = 'fake-codex-hook-output.jsonl'

export interface CodexHookOutput {
  event: string
  stdout: string
}

export function codexPromptContexts(hookOutputs: CodexHookOutput[]): string[] {
  return hookOutputs
    .filter((r) => r.event === 'UserPromptSubmit' && r.stdout.trim())
    .map((r) => JSON.parse(r.stdout).hookSpecificOutput.additionalContext as string)
}

export interface CodexWireLine {
  direction: 'client' | 'server'
  frame: {
    method?: string
    params?: { item?: { type?: string; text?: string } } & Record<string, unknown>
  }
}

export function codexAnswers(wire: CodexWireLine[]): string[] {
  return wire.flatMap(({ frame }) =>
    frame.method === 'item/completed' && frame.params?.item?.type === 'agentMessage'
      ? [frame.params.item.text ?? '']
      : []
  )
}

export function backgroundTerminalsEnded(wire: CodexWireLine[]): unknown[] {
  const asked = new Set(
    wire.flatMap(({ direction, frame }) =>
      direction === 'client' && frame.method === 'thread/backgroundTerminals/terminate'
        ? [(frame as { id?: unknown }).id]
        : []
    )
  )
  return wire.flatMap(({ direction, frame }) => {
    const { id, result } = frame as { id?: unknown; result?: { terminated?: unknown } }
    return direction === 'server' && asked.has(id) ? [result?.terminated] : []
  })
}

export function threadsLetGo(wire: CodexWireLine[]): unknown[] {
  return wire.flatMap(({ direction, frame }) =>
    direction === 'server' && frame.method === 'thread/closed' ? [frame.params?.threadId] : []
  )
}

export function codexPromptsSent(wire: CodexWireLine[]): unknown[] {
  return wire.flatMap(({ direction, frame }) =>
    direction === 'client' && frame.method === 'turn/start'
      ? [(frame.params as { input?: { text?: string }[] }).input?.[0]?.text]
      : []
  )
}

const ON_TWO_STATUS_PAGES = [
  '  Server:       unix:///codex.sock',
  '  Model:        fake-codex-paged'
]
const STATUS_REPORT_PAGES = [
  [...ON_TWO_STATUS_PAGES, '  Limits:       80% left'],
  [...ON_TWO_STATUS_PAGES, '  Permissions:  Workspace', '  Agents.md:    AGENTS.md'],
  ['  Thread name:  paged thread', '  Session:      01a2a53f-fb7f']
]

export function codexOpensStatusAsAReportInPages(env: E2EEnv): void {
  fs.writeFileSync(
    path.join(env.home, 'fake-codex-status-report'),
    JSON.stringify(STATUS_REPORT_PAGES)
  )
}

export function expectEveryStatusPageOnceAndNoChat(answer: string): void {
  const lines = answer.split('\n').map((line) => line.trim())
  const rows = [...new Set(STATUS_REPORT_PAGES.flat().map((row) => row.trim()))]
  expect(rows.filter((row) => lines.filter((line) => line === row).length !== 1)).toEqual([])
  expect(answer).not.toMatch(/Codex fixture ready|Codex done|not .*every page/)
}

export const ASKS_TO_RUN_AN_MCP_TOOL = 'call the probe tool'
export const MCP_TOOL_APPROVAL_LINE =
  'Asks: Allow the probe MCP server to run tool "ping"? host: example.com'

export function toolApprovalAnswers(wire: CodexWireLine[]): unknown[] {
  return wire.flatMap(({ direction, frame }) => {
    const { id, result } = frame as { id?: unknown; result?: unknown }
    return direction === 'client' && String(id).startsWith('tool-approval-') ? [result] : []
  })
}

export function codexCalls(env: E2EEnv): CodexCall[] {
  return fakeCodexLog<CodexCall>(env, 'fake-codex-calls.jsonl')
}

export function modelPicks(env: E2EEnv): { pid: number; kept: boolean }[] {
  return fakeCodexLog(env, 'fake-codex-model-picks.jsonl')
}

export function codexRows(page: Page): Locator {
  return wsRows(page, 'ws-a').filter({
    hasNot: page.getByRole('img', { name: 'Claude', exact: true })
  })
}

export function claudeRows(page: Page): Locator {
  return wsRows(page, 'ws-a').filter({
    has: page.getByRole('img', { name: 'Claude', exact: true })
  })
}

export async function startCodex(page: Page, env: E2EEnv): Promise<CodexCall> {
  const before = codexCalls(env).length
  await newSessionInWith(page, 'ws-a', 'Codex')
  await expect.poll(() => codexCalls(env).length).toBe(before + 1)
  await expect(codexRows(page).filter({ hasText: 'Starting…' })).toHaveCount(0)
  await expect(codexRows(page).and(page.locator('.active'))).toHaveClass(/st-waiting/)
  return codexCalls(env)[before]
}

export async function startLocalSession(
  page: Page,
  env: E2EEnv,
  backend: 'claude' | 'codex'
): Promise<void> {
  if (backend === 'codex') return void (await startCodex(page, env))
  await startSessionIn(page, 'ws-a')
  await waitStartupTurnOver(page, 'ws-a')
}
