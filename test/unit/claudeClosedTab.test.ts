import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { app } from 'electron'
import { folderGoneAfterTheFile } from './helpers/tempFolder'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-closed-tab-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

folderGoneAfterTheFile(app.getPath('userData'))

const SID = '5d0e8f0c-0a51-4d1f-9a43-3a3c3f1f9b6e'
const TAB = 'pty-closed-1'
// CC§11
const A_SLOW_HOOK_ON_A_BUSY_MAC_KEEPS_THE_OLD_CLAUDE_MS = 3000
const SLOW_LEAVE_CASE_MS = 20_000

let home: string
let ClaudeBackend: typeof import('../../src/agents/claude/main/backend').ClaudeBackend
let OLD_CLAUDE_GOES_WITHIN_MS: number
const children: ChildProcess[] = []
const realHome = process.env.HOME

beforeAll(async () => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-closed-tab-home-')))
  process.env.HOME = home
  ;({ ClaudeBackend } = await import('../../src/agents/claude/main/backend'))
  ;({ OLD_CLAUDE_GOES_WITHIN_MS } =
    await import('../../src/agents/claude/main/claudeSessionRegistry'))
})

afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL')
  fs.rmSync(path.join(home, '.claude'), { recursive: true, force: true })
})

afterAll(() => {
  process.env.HOME = realHome
  fs.rmSync(home, { recursive: true, force: true })
})

function oldClaudeHolding(sessionId: string, kind = 'interactive'): ChildProcess {
  const child = spawn('/bin/sleep', ['60'], { stdio: 'ignore' })
  children.push(child)
  const pid = child.pid!
  const procStart = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
    encoding: 'utf8'
  }).trim()
  const dir = path.join(home, '.claude', 'sessions')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, `${pid}.json`),
    JSON.stringify({ pid, sessionId, procStart, kind })
  )
  return child
}

function backendWithTab(): InstanceType<typeof ClaudeBackend> {
  return new ClaudeBackend({
    pty: { kill: () => {} },
    store: () => undefined,
    tracker: {
      list: () => [],
      remoteOf: () => undefined,
      infoOf: (tabId: string) => (tabId === TAB ? { sessionId: SID } : undefined),
      untrack: () => {}
    }
  } as unknown as ConstructorParameters<typeof ClaudeBackend>[0])
}

async function timed<T>(work: Promise<T>): Promise<{ value: T; ms: number }> {
  const at = Date.now()
  const value = await work
  return { value, ms: Date.now() - at }
}

// CC§11
describe('a Claude session whose tab Koloft has just closed', () => {
  it(
    'is not running elsewhere, told only once its old claude has left, even one a slow SessionEnd hook and a busy Mac hold for seconds, so a click or a report sent right then resumes it',
    { timeout: SLOW_LEAVE_CASE_MS },
    async () => {
      const old = oldClaudeHolding(SID)
      const backend = backendWithTab()
      backend.stop(TAB)
      setTimeout(() => old.kill('SIGKILL'), A_SLOW_HOOK_ON_A_BUSY_MAC_KEEPS_THE_OLD_CLAUDE_MS)
      const elsewhere = await backend.runningElsewhere(SID)
      expect({ elsewhere, oldHasLeft: old.killed }).toEqual({ elsewhere: false, oldHasLeft: true })
    }
  )

  it('a session Koloft never closed is running elsewhere at once, with no wait', async () => {
    oldClaudeHolding(SID)
    const { value, ms } = await timed(backendWithTab().runningElsewhere(SID))
    expect(value).toBe(true)
    expect(ms).toBeLessThan(OLD_CLAUDE_GOES_WITHIN_MS / 2)
  })

  it('a claude that took the session up after the close is running elsewhere at once, while the closed one is still leaving', async () => {
    oldClaudeHolding(SID)
    const backend = backendWithTab()
    backend.stop(TAB)
    oldClaudeHolding(SID)
    const { value, ms } = await timed(backend.runningElsewhere(SID))
    expect(value).toBe(true)
    expect(ms).toBeLessThan(OLD_CLAUDE_GOES_WITHIN_MS / 2)
  })
})

// CC§5
describe('a Claude session on this Mac whose live copy is a /fork or /background one', () => {
  it('is not running elsewhere, as claude --resume joins that copy', async () => {
    oldClaudeHolding(SID, 'bg')
    expect(await backendWithTab().runningElsewhere(SID)).toBe(false)
  })
})
