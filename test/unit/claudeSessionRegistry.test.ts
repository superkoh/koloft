import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { envOutsideATab } from './helpers/envOutsideATab'
import {
  LIVE_CLAUDES_WITH_THEIR_START_ON_A_MACHINE_SH,
  claudePeerNames,
  heldByOneClaudeOnMachineSince,
  heldByOneClaudeSince,
  heldOnMachineOutsideKoloft,
  claudeShowsAPanel,
  claudeShowsAPanelOnMachine,
  messagingSocketOf,
  tabSocketOnMachine,
  runningClaudePid,
  whenMessagingSocket
} from '../../src/agents/claude/main/claudeSessionRegistry'

const SID = '1425a153-9a1b-45b1-a727-b05f5a9c490e'
const START = 'Wed Sep 23 20:29:08 2026'

let dir: string

function entry(pid: number, sessionId: string, procStart = START, name?: string): void {
  fs.writeFileSync(
    path.join(dir, `${pid}.json`),
    JSON.stringify({ pid, sessionId, procStart, kind: 'interactive', name })
  )
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-ccreg-'))
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

// CC§11
describe("claude's own session registry: is this session still running somewhere?", () => {
  it('finds the live claude that holds the session', async () => {
    entry(29948, SID)
    expect(await runningClaudePid(SID, dir, async () => START)).toBe(29948)
  })

  it('a hard-killed claude leaves its entry behind: a dead pid is not running', async () => {
    entry(92355, SID)
    expect(await runningClaudePid(SID, dir, async () => null)).toBeNull()
  })

  it('a pid now owned by another process is not the session', async () => {
    entry(92355, SID)
    expect(await runningClaudePid(SID, dir, async () => 'Thu Sep 24 08:00:00 2026')).toBeNull()
  })

  it('after /clear the entry names the new id, so the old one is free to resume', async () => {
    entry(29948, '424b6fd0-a45c-489b-a221-8346f11d37ed')
    expect(await runningClaudePid(SID, dir, async () => START)).toBeNull()
  })

  it('no registry directory means nothing is running', async () => {
    expect(await runningClaudePid(SID, path.join(dir, 'missing'), async () => START)).toBeNull()
  })
})

// CC§11
describe("claude's own session registry: the name other sessions reach it by", () => {
  it('reads the name from the live entry, not from one a hard-killed claude left behind', async () => {
    entry(12345, SID, 'Mon Sep 21 08:00:00 2026', 'old-name')
    entry(29948, SID, START, 'docs-fixer')
    const startOf = async (pid: number): Promise<string | null> => (pid === 29948 ? START : null)
    expect(await claudePeerNames(dir, startOf)(SID)).toBe('docs-fixer')
  })

  it('has no name for a session that is not running', async () => {
    entry(92355, SID, START, 'docs-fixer')
    expect(await claudePeerNames(dir, async () => null)(SID)).toBeNull()
  })
})

// CC§11
describe("claude's own session registry: whether a panel is open in a session on this Mac", () => {
  it('says a panel is open while the live entry reads waiting, not while a hard-killed one’s still does, and cannot say without a live entry', async () => {
    const write = (pid: number, procStart: string, status: string): void =>
      fs.writeFileSync(
        path.join(dir, `${pid}.json`),
        JSON.stringify({ pid, sessionId: SID, procStart, status })
      )
    const startOf = async (pid: number): Promise<string | null> => (pid === 29948 ? START : null)
    expect(await claudeShowsAPanel(SID, dir, startOf)).toBeUndefined()
    write(12345, 'Mon Sep 21 08:00:00 2026', 'waiting')
    expect(await claudeShowsAPanel(SID, dir, startOf)).toBeUndefined()
    write(29948, START, 'idle')
    expect(await claudeShowsAPanel(SID, dir, startOf)).toBe(false)
    write(29948, START, 'waiting')
    expect(await claudeShowsAPanel(SID, dir, startOf)).toBe(true)
  })
})

// CC§11
describe("claude's own session registry: the socket a session takes messages on", () => {
  it('reads messagingSocketPath from the live entry only', async () => {
    const write = (pid: number, procStart: string, sock: string): void =>
      fs.writeFileSync(
        path.join(dir, `${pid}.json`),
        JSON.stringify({ pid, sessionId: SID, procStart, messagingSocketPath: sock })
      )
    write(12345, 'Mon Sep 21 08:00:00 2026', '/tmp/cc-socks/12345.sock')
    write(29948, START, '/tmp/cc-socks/29948.sock')
    const startOf = async (pid: number): Promise<string | null> => (pid === 29948 ? START : null)
    expect(await messagingSocketOf(SID, dir, startOf)).toBe('/tmp/cc-socks/29948.sock')
    expect(await messagingSocketOf(SID, dir, async () => null)).toBeNull()
  })

  // PLATFORM§28
  it('waits for a session that binds before it registers and finds its entry once it lands, even when a folder watch would never report it, and answers null at the deadline', async () => {
    const startOf = async (): Promise<string | null> => START
    vi.spyOn(fs, 'watch').mockImplementation(
      () => ({ close: () => undefined }) as unknown as fs.FSWatcher
    )
    const waiting = whenMessagingSocket(SID, 60_000, dir, startOf)
    await new Promise((r) => setTimeout(r, 50))
    fs.writeFileSync(
      path.join(dir, '29948.json'),
      JSON.stringify({
        pid: 29948,
        sessionId: SID,
        procStart: START,
        messagingSocketPath: '/tmp/cc-socks/29948.sock'
      })
    )
    expect(await waiting).toBe('/tmp/cc-socks/29948.sock')
    expect(await whenMessagingSocket('not-running', 100, dir, startOf)).toBeNull()
  })

  it('finds the first claude ever run on this Mac, whose registry folder did not exist yet when Koloft began to wait', async () => {
    const startOf = async (): Promise<string | null> => START
    const later = path.join(dir, 'sessions')
    const waiting = whenMessagingSocket(SID, 60_000, later, startOf)
    await new Promise((r) => setTimeout(r, 50))
    expect(fs.existsSync(later)).toBe(false)
    fs.mkdirSync(later)
    fs.writeFileSync(
      path.join(later, '29948.json'),
      JSON.stringify({
        pid: 29948,
        sessionId: SID,
        procStart: START,
        messagingSocketPath: '/tmp/cc-socks/29948.sock'
      })
    )
    const soon = new Promise((r) => setTimeout(() => r('still waiting'), 5_000))
    expect(await Promise.race([waiting, soon])).toBe('/tmp/cc-socks/29948.sock')
  })
})

// CC§11
describe("claude's own session registry: since when one claude alone runs a session on this Mac", () => {
  it('is since that claude started, or since it moved to the session by /resume or /clear; an entry a hard-killed claude left does not count, and there is no answer while two run it', async () => {
    const write = (pid: number, more: object): void =>
      fs.writeFileSync(
        path.join(dir, `${pid}.json`),
        JSON.stringify({ pid, sessionId: SID, procStart: START, ...more })
      )
    const startOf = async (pid: number): Promise<string | null> => (pid === 12345 ? null : START)
    write(12345, { startedAt: 1000 })
    expect(await heldByOneClaudeSince(SID, dir, startOf)).toBeNull()
    write(29948, { startedAt: 5000 })
    expect(await heldByOneClaudeSince(SID, dir, startOf)).toBe(5000)
    write(29948, { startedAt: 5000, sessionSince: 9000 })
    expect(await heldByOneClaudeSince(SID, dir, startOf)).toBe(9000)
    write(30001, { startedAt: 7000 })
    expect(await heldByOneClaudeSince(SID, dir, startOf)).toBeNull()
  })
})

// CC§5 CC§11
describe('the registry of a claude on another machine, read through ssh', () => {
  const listOnMachine = (home: string, locale: Record<string, string> = {}): string =>
    execFileSync('sh', ['-c', LIVE_CLAUDES_WITH_THEIR_START_ON_A_MACHINE_SH], {
      env: { ...envOutsideATab(), HOME: home, ...locale }
    }).toString()
  const startAsTheMachineReportsIt = (pid: number): string => {
    const stat = `/proc/${pid}/stat`
    if (!fs.existsSync(stat)) {
      const utc = { ...process.env, LC_ALL: 'C', TZ: 'UTC' }
      return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { env: utc })
        .toString()
        .trim()
    }
    const text = fs.readFileSync(stat, 'utf8')
    return text.slice(text.lastIndexOf(')') + 2).split(' ')[19]
  }
  const write = (pid: number | undefined, fields: Record<string, string | number>): void => {
    const sessions = path.join(dir, '.claude', 'sessions')
    fs.mkdirSync(sessions, { recursive: true })
    fs.writeFileSync(
      path.join(sessions, `${pid}.json`),
      JSON.stringify({ pid, sessionId: SID, kind: 'interactive', ...fields }, null, 2)
    )
  }
  const A_START_THE_PID_NEVER_HAD = 'Thu Sep 24 08:00:00 2026'

  it('gives the socket of the claude running in a window, else of the one running in the background, never of an entry a hard-killed claude left behind or one whose pid another process now has, whatever language the machine’s shell runs in', () => {
    const socket = (pid: number | undefined): string => `/tmp/cc-socks/${pid}.sock`
    const gone = spawnSync('true').pid
    write(gone, { procStart: START, messagingSocketPath: socket(gone) })
    write(process.pid, {
      procStart: A_START_THE_PID_NEVER_HAD,
      messagingSocketPath: socket(process.pid)
    })
    expect(tabSocketOnMachine(listOnMachine(dir), SID)).toBeNull()
    write(process.ppid, {
      procStart: startAsTheMachineReportsIt(process.ppid),
      kind: 'bg',
      messagingSocketPath: socket(process.ppid)
    })
    expect(tabSocketOnMachine(listOnMachine(dir), SID)).toBe(socket(process.ppid))
    write(process.pid, {
      procStart: startAsTheMachineReportsIt(process.pid),
      messagingSocketPath: socket(process.pid)
    })
    fs.writeFileSync(path.join(dir, '.claude', 'sessions', `${process.pid}.0123abcd.key`), 'x')
    expect(tabSocketOnMachine(listOnMachine(dir), SID)).toBe(socket(process.pid))
    const chinese = { LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8' }
    expect(tabSocketOnMachine(listOnMachine(dir, chinese), SID)).toBe(socket(process.pid))
  })

  it('finds nothing on a machine where claude never ran', () => {
    expect(tabSocketOnMachine(listOnMachine(dir), SID)).toBeNull()
  })

  describe('whether a claude Koloft did not start still runs the session there', () => {
    it('a live one in a plain terminal holds it; an entry a hard-killed one left or one whose pid another process now has does not', () => {
      write(spawnSync('true').pid, { procStart: START })
      write(process.ppid, { procStart: A_START_THE_PID_NEVER_HAD })
      expect(heldOnMachineOutsideKoloft(listOnMachine(dir), SID)).toBe(false)
      write(process.pid, { procStart: startAsTheMachineReportsIt(process.pid) })
      fs.writeFileSync(path.join(dir, '.claude', 'sessions', `${process.pid}.ab12.key`), 'x')
      expect(heldOnMachineOutsideKoloft(listOnMachine(dir), SID)).toBe(true)
      expect(heldOnMachineOutsideKoloft(listOnMachine(dir), 'another-session')).toBe(false)
    })

    it('one in the tmux of the Koloft tab for that session is Koloft’s own, while one in the owner’s own tmux or in a window opened inside another session’s Koloft tmux holds it', () => {
      const procStart = startAsTheMachineReportsIt(process.pid)
      write(process.pid, { procStart, tmux: `k-${SID}:@0.%0` })
      expect(heldOnMachineOutsideKoloft(listOnMachine(dir), SID)).toBe(false)
      write(process.pid, { procStart, tmux: 'work:@1.%3' })
      expect(heldOnMachineOutsideKoloft(listOnMachine(dir), SID)).toBe(true)
      write(process.pid, { procStart, tmux: 'k-424b6fd0-a45c-489b-a221-8346f11d37ed:@1.%1' })
      expect(heldOnMachineOutsideKoloft(listOnMachine(dir), SID)).toBe(true)
    })

    it('a live /fork or /background copy does not hold it, as a tab opened on it attaches to that copy', () => {
      const procStart = startAsTheMachineReportsIt(process.pid)
      write(process.pid, { procStart, kind: 'bg' })
      expect(heldOnMachineOutsideKoloft(listOnMachine(dir), SID)).toBe(false)
    })

    it('finds nothing on a machine where claude never ran', () => {
      expect(heldOnMachineOutsideKoloft(listOnMachine(dir), SID)).toBe(false)
    })
  })

  it('says since when one claude alone runs the session: since it started, or since it moved to the session by /resume or /clear, whatever a hard-killed one left; there is no answer while two run it', () => {
    const since = (): number | null => heldByOneClaudeOnMachineSince(listOnMachine(dir), SID)
    const procStart = startAsTheMachineReportsIt(process.pid)
    write(spawnSync('true').pid, { procStart: START, startedAt: 1000 })
    expect(since()).toBeNull()
    write(process.pid, { procStart, startedAt: 5000 })
    expect(since()).toBe(5000)
    write(process.pid, { procStart, startedAt: 5000, sessionSince: 9000 })
    expect(since()).toBe(9000)
    write(process.ppid, { procStart: startAsTheMachineReportsIt(process.ppid), startedAt: 7000 })
    expect(since()).toBeNull()
  })

  it('says a panel is open while the claude running in a window, else the one running in the background, reads waiting, not while the entry of a hard-killed one or of one whose pid another process now has still does, and cannot say without an entry', () => {
    const procStart = startAsTheMachineReportsIt(process.pid)
    expect(claudeShowsAPanelOnMachine(listOnMachine(dir), SID)).toBeUndefined()
    write(spawnSync('true').pid, { procStart: START, status: 'waiting' })
    write(process.ppid, { procStart: A_START_THE_PID_NEVER_HAD, status: 'waiting' })
    expect(claudeShowsAPanelOnMachine(listOnMachine(dir), SID)).toBeUndefined()
    const itsStart = startAsTheMachineReportsIt(process.ppid)
    write(process.ppid, { procStart: itsStart, kind: 'bg', status: 'waiting' })
    expect(claudeShowsAPanelOnMachine(listOnMachine(dir), SID)).toBe(true)
    write(process.pid, { procStart, status: 'idle' })
    expect(claudeShowsAPanelOnMachine(listOnMachine(dir), SID)).toBe(false)
    write(process.pid, { procStart, status: 'waiting' })
    expect(claudeShowsAPanelOnMachine(listOnMachine(dir), SID)).toBe(true)
  })
})
