import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'

import { PtyManager, foregroundName, tabInstancePid } from '../../src/main/ptyManager'
import { CODEX_TAB_ENV } from '../../src/agents/codex/main/codexSessions'
import { launchLine, LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT } from '../../src/main/remote/launch'
import { RECONNECT_NOTICE } from '../../src/main/remote/typedIntoADyingLine'
import { browserControlPathOf, holdsPass, passOf } from '../../src/main/tabPass'
import { FakeTerminal, FakeTerminals, HOLDER_FILE } from './helpers/fakeTerminals'
import { toOpen } from './helpers/realTerminals'

const SHIM = true
const FOCUS_REPORT = '\x1b[I'
const CURSOR_POSITION_ANSWER = '\x1b[12;40R'
const SHIM_WITH_HOOKS = { hookSettings: (id: string) => `/koloft/hooks/${id}.json` }

const POLLUTANTS = {
  CLAUDE_CODE_ENTRYPOINT: 'cli',
  CLAUDECODE: '1',
  CLAUDE_EFFORT: 'high',
  CLAUDE_JOB_DIR: '/Users/me/.claude/jobs/5d5cfc93',
  CLAUDE_PID: '54978',
  AI_AGENT: '1',
  ANTIGRAVITY_AGENT: '1',
  ANTIGRAVITY_CONVERSATION_ID: 'bd1ae5c8-096d-4407-97a5-e64ac5f8fb1b',
  TERM_SESSION_ID: 'w0t1p0:ABC',
  KOLOFT_SESSION_DIR: '/parent-koloft/reg',
  KOLOFT_OPEN_DIR: '/parent-koloft/opens',
  KOLOFT_PICK_DIR: '/parent-koloft/picks',
  KOLOFT_HOOK_SETTINGS: '/parent-koloft/hooks/pty-x-1.json',
  KOLOFT_AGENT_DIR: '/parent-koloft/agent',
  KOLOFT_AGENT_PLUGIN: '/parent-koloft/agent-plugin',
  KOLOFT_DOCS_PLUGIN: '/parent-koloft/docs-plugin',
  KOLOFT_HOLD_TAB: 'pty-parent-1',
  KOLOFT_AGY_LOG: '/parent-koloft/agy-open/parent/agy.jsonl',
  KOLOFT_AGY_START: '/parent-koloft/agy-open/parent/agy-session-start.json',
  KOLOFT_AGY_COST: '/parent-koloft/agy-open/parent/agy-cost',
  KOLOFT_AGY_OWNER_TITLE: '/parent-koloft/owner-title.sh',
  KOLOFT_NOTICE: '/parent-koloft/hook-sessions/pty-parent-1.notice',
  KOLOFT_CODEX_SAID: '/parent-koloft/codex-open/parent/said',
  KOLOFT_CODEX_DISCORD_SAID: '/parent-koloft/hook-sessions/pty-parent-1.discord-said',
  KOLOFT_CODEX_REPLY_LANGUAGE: '/parent-koloft/codex-reply-language.sh',
  KOLOFT_SHELL_WROTE: '/parent-koloft/hook-sessions/pty-parent-1.shell-wrote.jsonl',
  ANT_ACCOUNT: 'whoever-started-koloft'
}

let saved: Record<string, string | undefined>
let terminals: FakeTerminals

beforeEach(() => {
  terminals = new FakeTerminals()
  saved = {}
  for (const [k, v] of Object.entries(POLLUTANTS)) {
    saved[k] = process.env[k]
    process.env[k] = v
  }
  for (const k of ['LC_ALL', 'LANG', 'LC_CTYPE']) {
    saved[k] = process.env[k]
    delete process.env[k]
  }
})

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

function spawnedEnv(): Record<string, string> {
  return terminals.opened[0].asked.env
}

describe('PtyManager per-tab environment', () => {
  it("strips inherited env that would mislead a tab: a nested claude would skip its transcript, a parent Koloft's dirs would grow ghost rows in the parent, and a parent's ANT_ACCOUNT would mislabel every tab", () => {
    const mgr = new PtyManager(terminals)
    mgr.create({ kind: 'shell', koloftShim: SHIM, cwd: os.tmpdir() })
    const env = spawnedEnv()
    for (const k of Object.keys(POLLUTANTS)) expect(env[k]).toBeUndefined()
    expect(Object.keys(env).some((k) => k.startsWith('CLAUDE_CODE_'))).toBe(false)
    expect(Object.keys(env).some((k) => k.startsWith('ANTIGRAVITY_'))).toBe(false)
  })

  it("a Workbench shell's processes carry its session tab's id, so what they start counts as the session's after its tab id changes; a placeholder id such as a sleeping tab's asleep-1, which later runs hand out again, is never carried", () => {
    const mgr = new PtyManager(terminals)
    const session = mgr.create({ kind: 'claude', koloftShim: SHIM, cwd: os.tmpdir() })
    const envOf = (ownerTabId: string): Record<string, string> => {
      terminals.opened.length = 0
      mgr.create({ kind: 'shell', koloftShim: SHIM, cwd: os.tmpdir(), util: true, ownerTabId })
      return spawnedEnv()
    }
    expect(envOf(session.id).KOLOFT_HOLD_TAB).toBe(session.id)
    expect(envOf('asleep-1').KOLOFT_HOLD_TAB).toBeUndefined()
  })

  it("what a launch sets for its own tab outlives the strip of the same names inherited from an agent's session — Claude Code's synchronized-output switches, Antigravity's hook log and notice — and a tab that sets none gets none of them", () => {
    const outer = process.env.CLAUDE_CODE_FORCE_SYNC_OUTPUT
    process.env.CLAUDE_CODE_FORCE_SYNC_OUTPUT = 'inherited'
    try {
      const mgr = new PtyManager(terminals)
      mgr.create({
        kind: 'claude',
        koloftShim: SHIM,
        cwd: os.tmpdir(),
        envSetForThisTab: {
          CLAUDE_CODE_FORCE_SYNC_OUTPUT: '1',
          CLAUDE_CODE_DECSTBM: '1',
          KOLOFT_AGY_LOG: '/tab/agy.jsonl',
          KOLOFT_NOTICE: '/tab/pty-1.notice'
        }
      })
      expect(spawnedEnv().CLAUDE_CODE_FORCE_SYNC_OUTPUT).toBe('1')
      expect(spawnedEnv().CLAUDE_CODE_DECSTBM).toBe('1')
      expect(spawnedEnv().KOLOFT_AGY_LOG).toBe('/tab/agy.jsonl')
      expect(spawnedEnv().KOLOFT_NOTICE).toBe('/tab/pty-1.notice')
      terminals.opened.length = 0
      mgr.create({ kind: 'shell', koloftShim: SHIM, cwd: os.tmpdir() })
      expect(spawnedEnv().CLAUDE_CODE_FORCE_SYNC_OUTPUT).toBeUndefined()
      expect(spawnedEnv().KOLOFT_AGY_LOG).toBeUndefined()
    } finally {
      if (outer === undefined) delete process.env.CLAUDE_CODE_FORCE_SYNC_OUTPUT
      else process.env.CLAUDE_CODE_FORCE_SYNC_OUTPUT = outer
    }
  })

  it('prepends the shim dir to PATH and injects the tab / reg / open / hook env', () => {
    const mgr = new PtyManager(terminals)
    mgr.shimDir = '/koloft/shim'
    mgr.regDir = '/koloft/reg'
    mgr.openDir = '/koloft/opens'
    const handle = mgr.create({ kind: 'claude', koloftShim: SHIM_WITH_HOOKS, cwd: os.tmpdir() })
    const env = spawnedEnv()
    expect(env.PATH.startsWith('/koloft/shim:')).toBe(true)
    expect(env.KOLOFT_TAB_ID).toBe(handle.id)
    expect(env.KOLOFT_SESSION_DIR).toBe('/koloft/reg')
    expect(env.KOLOFT_OPEN_DIR).toBe('/koloft/opens')
    expect(env.KOLOFT_PID_FILE).toBe(HOLDER_FILE)
    expect(env.KOLOFT_HOOK_SETTINGS).toBe(`/koloft/hooks/${handle.id}.json`)
    // PLATFORM§2
    expect(env.TERM_PROGRAM).toBe('Apple_Terminal')
  })

  it("hands the koloft request folder to every tab that runs Koloft's shim and to none that brings its own tools, and each skill plugin only to a launch that brings it", () => {
    const envFor = (args: Parameters<PtyManager['create']>[0]): Record<string, string> => {
      terminals.opened.length = 0
      const mgr = new PtyManager(terminals)
      mgr.shimDir = '/koloft/shim'
      mgr.agentDir = '/koloft/agent'
      mgr.create(args)
      return spawnedEnv()
    }
    const plain = envFor({ kind: 'claude', koloftShim: SHIM, cwd: os.tmpdir() })
    expect(plain.KOLOFT_AGENT_DIR).toBe('/koloft/agent')
    expect(plain.KOLOFT_AGENT_PLUGIN).toBeUndefined()
    const plugged = envFor({
      kind: 'claude',
      koloftShim: SHIM,
      cwd: os.tmpdir(),
      extraEnv: {
        KOLOFT_AGENT_PLUGIN: '/koloft/agent-plugin',
        KOLOFT_DOCS_PLUGIN: '/koloft/docs-plugin'
      }
    })
    expect(plugged.KOLOFT_AGENT_PLUGIN).toBe('/koloft/agent-plugin')
    expect(plugged.KOLOFT_DOCS_PLUGIN).toBe('/koloft/docs-plugin')
    expect(plain.KOLOFT_DOCS_PLUGIN).toBeUndefined()
    expect(
      envFor({ kind: 'shell', koloftShim: SHIM, cwd: os.tmpdir(), util: true }).KOLOFT_AGENT_DIR
    ).toBe('/koloft/agent')
    const own = envFor({
      kind: 'agy',
      koloftShim: false,
      cwd: os.tmpdir(),
      executable: '/bin/agy',
      processEnv: { PATH: '/own/tools' }
    })
    expect(own.KOLOFT_AGENT_DIR).toBeUndefined()
    expect(own.PATH).toBe('/own/tools')
  })

  it('marks every plain shell with KOLOFT_UTIL=1, the variable the shim hard block keys off: a Workbench terminal, and the tab that installs an agent or signs one in', () => {
    for (const util of [true, false]) {
      terminals.opened.length = 0
      const mgr = new PtyManager(terminals)
      mgr.create({ kind: 'shell', koloftShim: SHIM, cwd: os.tmpdir(), util })
      const env = spawnedEnv()
      expect(env.KOLOFT_UTIL).toBe('1')
      expect(env.KOLOFT_AUX).toBeUndefined()
    }
  })

  it('never leaks KOLOFT_UTIL into a session pty, even when Koloft itself inherited one', () => {
    process.env.KOLOFT_UTIL = '1'
    try {
      const mgr = new PtyManager(terminals)
      mgr.create({ kind: 'claude', koloftShim: SHIM, cwd: os.tmpdir() })
      expect(spawnedEnv().KOLOFT_UTIL).toBeUndefined()
    } finally {
      delete process.env.KOLOFT_UTIL
    }
  })

  it('strips the retired aux markers an older Koloft in the ancestry still exports, rather than passing them down', () => {
    process.env.KOLOFT_AUX = '1'
    process.env.KOLOFT_AUX_TITLE = 'somebody else’s session'
    try {
      const mgr = new PtyManager(terminals)
      mgr.create({ kind: 'claude', koloftShim: SHIM, cwd: os.tmpdir() })
      expect(spawnedEnv().KOLOFT_AUX).toBeUndefined()
      expect(spawnedEnv().KOLOFT_AUX_TITLE).toBeUndefined()
    } finally {
      delete process.env.KOLOFT_AUX
      delete process.env.KOLOFT_AUX_TITLE
    }
  })

  it('withholds the session-bound env (registration, hook settings, browser) from every plain shell, a Workbench terminal or an install or sign-in tab, so a claude -p there grows no ghost row, but keeps open interception and the rest', () => {
    for (const util of [true, false]) {
      terminals.opened.length = 0
      const mgr = new PtyManager(terminals)
      mgr.shimDir = '/koloft/shim'
      mgr.regDir = '/koloft/reg'
      mgr.openDir = '/koloft/opens'
      mgr.pickDir = '/koloft/picks'
      mgr.cdpDir = '/koloft/cdp'
      const handle = mgr.create({ kind: 'shell', koloftShim: SHIM, cwd: os.tmpdir(), util })
      const env = spawnedEnv()
      expect(env.KOLOFT_SESSION_DIR).toBeUndefined()
      expect(env.KOLOFT_HOOK_SETTINGS).toBeUndefined()
      expect(env.KOLOFT_CDP_DIR).toBeUndefined()
      expect(env.KOLOFT_OPEN_DIR).toBe('/koloft/opens')
      expect(env.KOLOFT_TAB_ID).toBe(handle.id)
      expect(env.KOLOFT_PID_FILE).toBe(HOLDER_FILE)
      expect(env.KOLOFT_PICK_DIR).toBe('/koloft/picks')
      expect(env.PATH.startsWith('/koloft/shim:')).toBe(true)
    }
  })

  it("never lets an inherited browser endpoint reach a utility shell: it would point at the parent instance's browser", () => {
    process.env.KOLOFT_CDP_DIR = '/parent/koloft/cdp'
    process.env.KOLOFT_BROWSER_CDP = 'ws://127.0.0.1:9999/cdp/' + 'a'.repeat(32)
    process.env.PLAYWRIGHT_MCP_CDP_ENDPOINT = process.env.KOLOFT_BROWSER_CDP
    process.env.PLAYWRIGHT_CLI_SESSION = 'koloft-parent-tab'
    process.env.PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS = '1'
    process.env.PLAYWRIGHT_MCP_OUTPUT_DIR = '/tmp/koloft-playwright/koloft-parent-tab'
    try {
      const mgr = new PtyManager(terminals)
      mgr.create({ kind: 'shell', koloftShim: SHIM, cwd: os.tmpdir(), util: true })
      const env = spawnedEnv()
      expect(env.KOLOFT_CDP_DIR).toBeUndefined()
      expect(env.KOLOFT_BROWSER_CDP).toBeUndefined()
      expect(env.PLAYWRIGHT_MCP_CDP_ENDPOINT).toBeUndefined()
      expect(env.PLAYWRIGHT_CLI_SESSION).toBeUndefined()
      expect(env.PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS).toBeUndefined()
      expect(env.PLAYWRIGHT_MCP_OUTPUT_DIR).toBeUndefined()
    } finally {
      delete process.env.KOLOFT_CDP_DIR
      delete process.env.KOLOFT_BROWSER_CDP
      delete process.env.PLAYWRIGHT_MCP_CDP_ENDPOINT
      delete process.env.PLAYWRIGHT_CLI_SESSION
      delete process.env.PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS
      delete process.env.PLAYWRIGHT_MCP_OUTPUT_DIR
    }
  })

  it('passes the browser endpoint and account a backend sets for its own tab to the process, over the inherited ones it removes', () => {
    const mine = 'ws://127.0.0.1:4100/cdp/' + 'b'.repeat(32)
    new PtyManager(terminals).create({
      kind: 'agy',
      koloftShim: false,
      cwd: os.tmpdir(),
      executable: '/bin/agy',
      processEnv: {
        PATH: '/usr/bin',
        KOLOFT_BROWSER_CDP: 'ws://127.0.0.1:9999/cdp/' + 'a'.repeat(32),
        ANT_ACCOUNT: 'whoever-started-koloft'
      },
      envSetForThisTab: {
        ANT_ACCOUNT: 'work',
        KOLOFT_BROWSER_CDP: mine,
        PLAYWRIGHT_MCP_CDP_ENDPOINT: mine,
        PLAYWRIGHT_CLI_SESSION: 'koloft-pty-1'
      }
    })
    const own = spawnedEnv()
    expect(own.KOLOFT_BROWSER_CDP).toBe(mine)
    expect(own.PLAYWRIGHT_MCP_CDP_ENDPOINT).toBe(mine)
    expect(own.PLAYWRIGHT_CLI_SESSION).toBe('koloft-pty-1')
    expect(own.ANT_ACCOUNT).toBe('work')
  })

  it('forces a UTF-8 locale when none is inherited', () => {
    const mgr = new PtyManager(terminals)
    mgr.create({ kind: 'shell', koloftShim: SHIM, cwd: os.tmpdir() })
    expect(spawnedEnv().LANG).toBe('en_US.UTF-8')
  })

  it('removes KOLOFT_KEYCHAIN_FILE from a tab unless KOLOFT_TEST_BACKGROUND=1, so a stale export in a profile can never redirect the shim’s credential reads in a real run', () => {
    const background = process.env.KOLOFT_TEST_BACKGROUND
    process.env.KOLOFT_KEYCHAIN_FILE = '/stale/keychain.json'
    try {
      delete process.env.KOLOFT_TEST_BACKGROUND
      new PtyManager(terminals).create({ kind: 'claude', koloftShim: SHIM, cwd: os.tmpdir() })
      expect(spawnedEnv().KOLOFT_KEYCHAIN_FILE).toBeUndefined()

      terminals.opened.length = 0
      process.env.KOLOFT_TEST_BACKGROUND = '1'
      new PtyManager(terminals).create({ kind: 'claude', koloftShim: SHIM, cwd: os.tmpdir() })
      expect(spawnedEnv().KOLOFT_KEYCHAIN_FILE).toBe('/stale/keychain.json')
    } finally {
      delete process.env.KOLOFT_KEYCHAIN_FILE
      if (background === undefined) delete process.env.KOLOFT_TEST_BACKGROUND
      else process.env.KOLOFT_TEST_BACKGROUND = background
    }
  })
})

describe('PtyManager handles after the pty exits', () => {
  it('keeps an exited pty findable through get() until reapDead() runs at teardown, so a late SessionStart hook for a tab that just died still finds its handle', () => {
    const mgr = new PtyManager(terminals)
    const h = mgr.create({ kind: 'claude', koloftShim: SHIM, cwd: os.tmpdir() })
    terminals.last.ended({ exitCode: 0 })
    expect(mgr.get(h.id)).toBe(h)
    expect(h.alive).toBe(false)

    mgr.reapDead()
    expect(mgr.get(h.id)).toBeUndefined()
  })

  it('says a pty ended by kill() was ended by Koloft, and one that exited on its own was not — the line between a closed tab and an unexpected exit', () => {
    const mgr = new PtyManager(terminals)
    const exits: { endedByKoloft: boolean }[] = []
    mgr.on('exit', (e) => exits.push(e))
    const killed = mgr.create({ kind: 'claude', koloftShim: SHIM, cwd: os.tmpdir() })
    mgr.kill(killed.id)
    terminals.last.ended({ exitCode: 0, signal: 1 })
    mgr.create({ kind: 'claude', koloftShim: SHIM, cwd: os.tmpdir() })
    terminals.last.ended({ exitCode: 1 })
    expect(exits.map((e) => e.endedByKoloft)).toEqual([true, false])
  })

  // PLATFORM§35
  it('a session on another machine whose terminal left with no ending there, as when another Koloft took the session over, reads as code 0 that ended out of sight; the same code from a tab on this Mac is that program’s own', () => {
    const mgr = new PtyManager(terminals)
    const exits: { exitCode: number; endedOutOfSight: boolean }[] = []
    mgr.on('exit', (e) => exits.push(e))
    for (const remoteHost of ['devbox', undefined]) {
      mgr.create({ kind: 'agy', koloftShim: SHIM, cwd: os.tmpdir(), remoteHost })
      terminals.last.ended({ exitCode: LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT })
    }
    expect(exits).toMatchObject([
      { exitCode: 0, endedOutOfSight: true },
      { exitCode: LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT, endedOutOfSight: false }
    ])
  })

  it('a key counts as pressed whether the owner or Koloft typed it, and what the terminal answers by itself does not', async () => {
    const mgr = new PtyManager(terminals)
    const { id } = mgr.create({ kind: 'agy', koloftShim: SHIM, cwd: os.tmpdir() })
    const before = Date.now()
    mgr.write(id, FOCUS_REPORT)
    mgr.write(id, CURSOR_POSITION_ANSWER)
    expect(mgr.keysPressedSince(id, before)).toBe(false)
    await mgr.type(id, ['/exit'])
    expect(mgr.keysPressedSince(id, before)).toBe(true)
    expect(mgr.keysPressedSince(id, Date.now() + 1)).toBe(false)
  })

  describe('a start refused by a failed write ends the login shell it already spawned, leaves no line file behind, and still refuses with that error', () => {
    const full = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
    const tooLongToType = `echo ${'x'.repeat(2000)}`
    afterEach(() => {
      vi.restoreAllMocks()
    })
    const refusedLeavesNothing = (mgr: PtyManager, start: () => unknown): void => {
      expect(start).toThrow(full)
      expect(terminals.opened.map((terminal) => terminal.timesHungUp)).toEqual([1])
      expect(mgr.list()).toEqual([])
    }

    it('the launch line itself writes the tab files and that write fails', () => {
      const mgr = new PtyManager(terminals)
      refusedLeavesNothing(mgr, () =>
        mgr.create({
          kind: 'claude',
          koloftShim: SHIM,
          cwd: os.tmpdir(),
          launchCommand: () => {
            throw full
          }
        })
      )
    })

    it('a line too long to type is written to a file and that write fails after an earlier one worked', async () => {
      const mgr = new PtyManager(terminals)
      const write = fs.writeFileSync
      const written: string[] = []
      vi.spyOn(fs, 'writeFileSync').mockImplementation((file, ...rest) => {
        if (written.length > 0) throw full
        written.push(String(file))
        return write(file, ...rest)
      })
      refusedLeavesNothing(mgr, () =>
        mgr.create({
          kind: 'claude',
          koloftShim: SHIM,
          cwd: os.tmpdir(),
          setupCommand: tooLongToType,
          launchCommand: tooLongToType
        })
      )
      expect(written).toHaveLength(1)
      await vi.waitFor(() => expect(fs.existsSync(written[0])).toBe(false))
    })
  })
})

describe('PtyManager.whenReady: waiting until a tab can be typed into', () => {
  it('checks again only when woken for that tab, answers false at its deadline, and false as soon as the pty exits', async () => {
    vi.useFakeTimers()
    try {
      const mgr = new PtyManager(terminals)
      const h = mgr.create({ kind: 'claude', koloftShim: SHIM, cwd: os.tmpdir() })
      let ready = false
      let checks = 0
      const isReady = (): boolean => {
        checks++
        return ready
      }

      const woken = mgr.whenReady(h.id, isReady, 60_000)
      ready = true
      await vi.advanceTimersByTimeAsync(30_000)
      expect(checks).toBe(1)
      mgr.wakeReady('another-tab')
      mgr.wakeReady(h.id)
      await expect(woken).resolves.toBe(true)

      ready = false
      const late = mgr.whenReady(h.id, isReady, 1000)
      await vi.advanceTimersByTimeAsync(1000)
      await expect(late).resolves.toBe(false)
      await expect(mgr.whenReady(h.id, isReady, 0)).resolves.toBe(false)

      const exiting = mgr.whenReady(h.id, isReady, 60_000)
      terminals.last.ended({ exitCode: 0 })
      await expect(exiting).resolves.toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('PtyManager.timesKoloftReached: how often Koloft typed or sent something into a tab', () => {
  it('counts what goes through type and every message Koloft marks, and not a bare write, the way the owner’s keys come in', async () => {
    const mgr = new PtyManager(terminals)
    const h = mgr.create({ kind: 'claude', koloftShim: SHIM, cwd: os.tmpdir() })
    const before = mgr.timesKoloftReached(h.id)
    mgr.write(h.id, 'hello')
    expect(mgr.timesKoloftReached(h.id)).toBe(before)
    await mgr.type(h.id, ['2'])
    const afterTyping = mgr.timesKoloftReached(h.id)
    expect(afterTyping).toBeGreaterThan(before)
    mgr.koloftReached(h.id)
    expect(mgr.timesKoloftReached(h.id)).toBeGreaterThan(afterTyping)
  })
})

describe('PtyManager.paste: a ✎ comment reaches the tool with the hunk pasted and the note typed', () => {
  it('writes the pasted part as one bracketed paste that starts with two line feeds, so it never runs on from what the input box already holds, and nothing else when there is nothing to type after it', async () => {
    const mgr = new PtyManager(terminals)
    const h = mgr.create({ kind: 'claude', koloftShim: SHIM, cwd: os.tmpdir() })
    await mgr.paste(h.id, 'a.md\n```diff\n+b\n```\n')
    expect(terminals.last.written).toEqual(['\x1b[200~\n\na.md\n```diff\n+b\n```\n\x1b[201~'])
  })

  it('types the note after the paste ends, in writes short enough that claude takes them as typing, without splitting a character or losing one', async () => {
    vi.useFakeTimers()
    try {
      const mgr = new PtyManager(terminals)
      const h = mgr.create({ kind: 'claude', koloftShim: SHIM, cwd: os.tmpdir() })
      const note = 'keep the old name 🙂 because\n'.repeat(12) + 'reply with one word'
      const done = mgr.paste(h.id, 'hunk\n\n', note)
      await vi.runAllTimersAsync()
      await done
      const [pasted, ...typed] = terminals.last.written
      expect(pasted).toBe('\x1b[200~\n\nhunk\n\n\x1b[201~')
      expect(typed.length).toBeGreaterThan(1)
      expect(typed.join('')).toBe(note)
      for (const piece of typed) {
        expect(Array.from(piece).length).toBeLessThanOrEqual(128)
        expect(piece).not.toContain('\x1b')
        expect(Buffer.from(piece).toString()).toBe(piece)
      }
    } finally {
      vi.useRealTimers()
    }
  })
})

it("puts a tab's account line above the program's first output, once, the way the Claude shim prints its own before claude starts", () => {
  const mgr = new PtyManager(terminals)
  const seen: string[] = []
  mgr.on('data', (d: { data: string }) => seen.push(d.data))
  mgr.create({
    kind: 'agy',
    koloftShim: false,
    cwd: os.tmpdir(),
    banner: 'koloft: → ann · 5h 10%'
  })
  expect(seen).toEqual([])
  terminals.last.said('\x1b[6n')
  terminals.last.said('prompt')
  expect(seen).toEqual(['koloft: → ann · 5h 10%\r\n\x1b[6n', 'prompt'])
})

// CC§12
it("tells which tab got input, so a remote tab's sync wakes, but not for a mouse move or a focus change", () => {
  const mgr = new PtyManager(terminals)
  const typed: string[] = []
  mgr.on('typed', (tabId: string) => typed.push(tabId))
  const tab = mgr.create({ kind: 'codex', ...CODEX_TAB_ENV, cwd: os.tmpdir() })
  mgr.write(tab.id, '\x1b[<35;10;5M\x1b[<35;11;5M')
  mgr.write(tab.id, '\x1b[I')
  expect(typed).toEqual([])
  mgr.write(tab.id, 'h')
  mgr.write(tab.id, '\x1b[<0;3;4Mx')
  expect(typed).toEqual([tab.id, tab.id])
})

describe('PtyManager types the PATH line and the launch line once the login shell reads', () => {
  const SETUP = 'export PATH="/koloft/shim:$PATH"; hash -r 2>/dev/null; clear'
  const LAUNCH = 'exec claude --resume abc'
  const ZSH_PROMPT = '\x1b[0m\x1b[27m\x1b[24m\x1b[Jme@mac ~ % \x1b[K\x1b[?2004h'

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const BOTH = [SETUP + '\r' + LAUNCH + '\r']
  const typed = (): string[] => terminals.last.written.slice()
  const launch = (launchCommand = LAUNCH, kind: 'claude' | 'shell' = 'claude') => {
    const mgr = new PtyManager(terminals)
    const tab = mgr.create({
      kind,
      koloftShim: SHIM,
      cwd: os.tmpdir(),
      setupCommand: SETUP,
      launchCommand: () => launchCommand
    })
    return Object.assign((data: string): void => mgr.write(tab.id, data), {
      sessionBinds: () => mgr.agentBound(tab.id)
    })
  }
  const SHELL_TAKES_A_LINE = '\x1b[?2004l\r\r\n'
  const BRACKETED_PASTE_ON = '\x1b[?2004h'
  const shellTakesBothLinesAndTheAgentStarts = (): void => {
    terminals.last.said(SHELL_TAKES_A_LINE)
    terminals.last.said(ZSH_PROMPT)
    terminals.last.said(SHELL_TAKES_A_LINE)
    terminals.last.said(BRACKETED_PASTE_ON)
  }

  it('types nothing while the rc files still run, then both lines in order the moment the line editor turns on bracketed paste, and nothing again', () => {
    launch()
    terminals.last.said('Last login: Fri Oct  9 on ttys004\r\nrc output\r\n')
    expect(typed()).toEqual([])
    terminals.last.said(ZSH_PROMPT)
    expect(typed()).toEqual(BOTH)
    terminals.last.said('\x1b[?2004h')
    vi.runAllTimers()
    expect(typed()).toEqual(BOTH)
  })

  it('still sees the signal when the pty splits it across two chunks', () => {
    launch()
    terminals.last.said(ZSH_PROMPT.slice(0, -4))
    expect(typed()).toEqual([])
    terminals.last.said(ZSH_PROMPT.slice(-4))
    expect(typed()).toEqual(BOTH)
  })

  it("takes macOS bash 3.2's meta-key switch as the same signal, since its readline has no bracketed paste", () => {
    launch()
    terminals.last.said('\x1b[?1034hMac:~ me$ ')
    expect(typed()).toEqual(BOTH)
  })

  it('types both lines anyway, once, as late as it always did, when the shell never signals', () => {
    launch()
    vi.advanceTimersByTime(1599)
    expect(typed()).toEqual([])
    vi.advanceTimersByTime(1)
    expect(typed()).toEqual(BOTH)
    terminals.last.said('\x1b[?2004h')
    expect(typed()).toEqual(BOTH)
  })

  it('types a command too long for one line of a busy tty as a file the shell sources, and removes the file when the pty exits', async () => {
    const remoteLine = 'h=$(ssh -n host true); ' + 'x'.repeat(1100)
    launch(remoteLine)
    terminals.last.said(ZSH_PROMPT)
    const [line] = typed()
    const file = /^[^\r]*\r\. '([^']+)'\r$/.exec(line)?.[1] ?? ''
    expect(line.startsWith(SETUP + '\r')).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe(remoteLine + '\n')
    terminals.last.ended({ exitCode: 0 })
    vi.useRealTimers()
    await vi.waitFor(() => expect(fs.existsSync(file)).toBe(false))
  })

  it('holds what a person types before the two lines until the agent itself turns bracketed paste on, then types the text and its Enter apart, so the agent sends it instead of keeping it in its input box', async () => {
    const type = launch()
    type('h')
    type('\x1b[I')
    type('ello\r')
    expect(typed()).toEqual([])
    terminals.last.said(ZSH_PROMPT)
    type('!')
    expect(typed()).toEqual(BOTH)
    terminals.last.said(SHELL_TAKES_A_LINE)
    terminals.last.said(ZSH_PROMPT)
    expect(typed()).toEqual(BOTH)
    terminals.last.said(SHELL_TAKES_A_LINE)
    terminals.last.said(BRACKETED_PASTE_ON)
    expect(typed()).toEqual([...BOTH, 'hello'])
    await vi.advanceTimersByTimeAsync(300)
    expect(typed()).toEqual([...BOTH, 'hello', '\r'])
    await vi.advanceTimersByTimeAsync(300)
    expect(typed()).toEqual([...BOTH, 'hello', '\r', '!'])
    type('?')
    expect(typed().at(-1)).toBe('?')
  })

  it('keeps what a person types while the held keys go out behind them, so it never lands between a held line and its Enter', async () => {
    const type = launch()
    type('hello\r')
    terminals.last.said(ZSH_PROMPT)
    shellTakesBothLinesAndTheAgentStarts()
    type(' world')
    expect(typed()).toEqual([...BOTH, 'hello'])
    await vi.advanceTimersByTimeAsync(300)
    expect(typed()).toEqual([...BOTH, 'hello', '\r', ' world'])
  })

  it('stops giving the held keys at a Ctrl+C, so a line the person cancelled is never sent', async () => {
    const type = launch()
    type('a\rb\r')
    terminals.last.said(ZSH_PROMPT)
    shellTakesBothLinesAndTheAgentStarts()
    expect(typed()).toEqual([...BOTH, 'a'])
    type('\x03')
    await vi.advanceTimersByTimeAsync(1200)
    expect(typed()).toEqual([...BOTH, 'a', '\x03'])
  })

  it('keeps an Option+Enter and a bracketed paste whole, splitting the held keys only at a lone Enter', async () => {
    const type = launch()
    const paste = '\x1b[200~a\rb\x1b[201~'
    type('one\x1b\rtwo')
    type(paste)
    type('\r')
    terminals.last.said(ZSH_PROMPT)
    shellTakesBothLinesAndTheAgentStarts()
    await vi.advanceTimersByTimeAsync(600)
    expect(typed()).toEqual([...BOTH, 'one\x1b\rtwo', paste, '\r'])
  })

  it("takes the agent's first bracketed-paste switch as its signal behind macOS bash 3.2, whose readline never switches it", () => {
    const type = launch()
    type('hi')
    terminals.last.said('\x1b[?1034hMac:~ me$ ')
    expect(typed()).toEqual(BOTH)
    terminals.last.said(BRACKETED_PASTE_ON)
    expect(typed()).toEqual([...BOTH, 'hi'])
  })

  it('gives the agent the held keys as soon as its session binds, for an agent that never turns bracketed paste on', () => {
    const type = launch()
    type('hi')
    terminals.last.said(ZSH_PROMPT)
    type('!')
    expect(typed()).toEqual(BOTH)
    type.sessionBinds()
    expect(typed()).toEqual([...BOTH, 'hi!'])
  })

  it('gives the agent the held keys anyway once it has had five seconds to start, when nothing says it reads', () => {
    const type = launch()
    type('hi')
    vi.advanceTimersByTime(1600)
    expect(typed()).toEqual(BOTH)
    vi.advanceTimersByTime(4999)
    expect(typed()).toEqual(BOTH)
    vi.advanceTimersByTime(1)
    expect(typed()).toEqual([...BOTH, 'hi'])
  })

  it("lets the terminal's own answers to the shell's questions through at once, so an rc file waiting on one never stalls", () => {
    const type = launch()
    type('\x1b[12;1R')
    type('\x1b[?1;2c')
    type('\x1b]11;rgb:0000/0000/0000\x1b\\')
    type('x')
    expect(typed()).toEqual(['\x1b[12;1R', '\x1b[?1;2c', '\x1b]11;rgb:0000/0000/0000\x1b\\'])
    terminals.last.said(ZSH_PROMPT)
    shellTakesBothLinesAndTheAgentStarts()
    expect(typed().slice(-2)).toEqual([BOTH[0], 'x'])
  })

  it('lets Ctrl+C through at once and drops what it cancels, since one queued behind the launch line would throw that line away', () => {
    const type = launch()
    type('rm stuff')
    type('\x03')
    type('hi')
    expect(typed()).toEqual(['\x03'])
    terminals.last.said(ZSH_PROMPT)
    shellTakesBothLinesAndTheAgentStarts()
    expect(typed()).toEqual(['\x03', BOTH[0], 'hi'])
  })

  it('holds keys in a plain terminal Koloft types a line into too, so the PATH line and the ssh line reach the shell whole, until the shell they reach reads again', async () => {
    const type = launch(LAUNCH, 'shell')
    type('ls\r')
    expect(typed()).toEqual([])
    terminals.last.said(ZSH_PROMPT)
    expect(typed()).toEqual(BOTH)
    shellTakesBothLinesAndTheAgentStarts()
    await vi.advanceTimersByTimeAsync(300)
    expect(typed()).toEqual([...BOTH, 'ls', '\r'])
  })

  it('types nothing into a pty Koloft did not start a shell in, and holds none of its keys', () => {
    const mgr = new PtyManager(terminals)
    const tab = mgr.create({
      kind: 'codex',
      koloftShim: false,
      cwd: os.tmpdir(),
      executable: '/bin/codex'
    })
    mgr.write(tab.id, 'h')
    terminals.last.said('\x1b[?2004h')
    vi.runAllTimers()
    expect(typed()).toEqual(['h'])
  })
})

describe('PtyManager on a remote tab whose line reconnects by itself, while that line dies', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const ZSH_READS = '\x1b[?2004h'
  const TMUX_ATTACHES = '\x1b[?1049h'
  const TMUX_GIVES_THE_SCREEN_BACK = '\x1b[?1049l'
  const RETRIES = `${TMUX_GIVES_THE_SCREEN_BACK}\x1b[H\x1b[2J${RECONNECT_NOTICE}\r\n`
  const MAY_NOT = 'may not have reached the machine'
  const SSH_GIVES_UP_AFTER_MS = 60_000
  const THE_LINE_WAITS_MS = 2_000
  const RECONNECTING_LINE = launchLine({
    host: 'dev.box',
    sshOptions: [],
    machine: { name: 'm-1', dir: '/tmp/m-1' },
    tabDir: '/tmp/tabs/T',
    tabId: 'T',
    mode: 'start'
  })

  const agentReads = (launchCommand: string) => {
    const mgr = new PtyManager(terminals)
    mgr.screenOf = async () => ['> ']
    let shown = ''
    mgr.on('data', ({ data }: { data: string }) => (shown += data))
    const { id } = mgr.create({
      kind: 'claude',
      koloftShim: SHIM,
      cwd: os.tmpdir(),
      launchCommand
    })
    const { last } = terminals
    last.said(ZSH_READS)
    mgr.agentBound(id)
    last.said(TMUX_ATTACHES)
    const launched = last.written.length
    return { mgr, id, last, shown: () => shown, keysWritten: () => last.written.slice(launched) }
  }

  it('every key goes to the line once, as it is pressed, whether the line is silent, reconnecting or back, and Koloft writes nothing there of its own', async () => {
    const { mgr, id, last, shown, keysWritten } = agentReads(RECONNECTING_LINE)
    const pressed: string[] = []
    const press = (key: string): void => {
      mgr.write(id, key)
      pressed.push(key)
      expect(keysWritten()).toEqual(pressed)
    }
    for (const key of ['f', 'i', 'x', '\r']) press(key)
    await vi.advanceTimersByTimeAsync(SSH_GIVES_UP_AFTER_MS)
    last.said(RETRIES)
    expect(shown()).toContain(MAY_NOT)
    press('a')
    await vi.advanceTimersByTimeAsync(THE_LINE_WAITS_MS)
    last.said(TMUX_ATTACHES + 'agent is back')
    press('b')
    expect(shown()).toContain('agent is back')
    await vi.advanceTimersByTimeAsync(SSH_GIVES_UP_AFTER_MS)
    expect(keysWritten()).toEqual(pressed)
    last.ended({ exitCode: 0 })
  })

  // AGY§1
  it('a session whose line was cut and that is gone when the line reconnects, as after an /exit nobody heard the end of, ended out of sight; one that came back first, or whose line was never cut, did not', () => {
    const outOfSightAfter = (...said: string[]): boolean => {
      const { mgr, last } = agentReads(RECONNECTING_LINE)
      let endedOutOfSight = false
      mgr.on('exit', (e: { endedOutOfSight: boolean }) => ({ endedOutOfSight } = e))
      for (const output of said) last.said(output)
      last.ended({ exitCode: 0 })
      return endedOutOfSight
    }
    expect(outOfSightAfter(RETRIES)).toBe(true)
    expect(outOfSightAfter(RETRIES, TMUX_ATTACHES, TMUX_GIVES_THE_SCREEN_BACK)).toBe(false)
    expect(outOfSightAfter(TMUX_GIVES_THE_SCREEN_BACK)).toBe(false)
  })

  // AGY§1
  it.each([
    { what: 'the answer comes with the end, after a stall', answeredBeforeTheEndMs: 0, is: true },
    { what: 'the answer came long before', answeredBeforeTheEndMs: 10_000, is: false }
  ])(
    'an /exit on a line that stalled, never cut, reads as ended out of sight only while nobody knows its keys arrived: $what',
    async ({ answeredBeforeTheEndMs, is }) => {
      const { mgr, id, last } = agentReads(RECONNECTING_LINE)
      const exits: { endedOutOfSight: boolean }[] = []
      mgr.on('exit', (e) => exits.push(e))
      for (const key of '/exit\r') mgr.write(id, key)
      await vi.advanceTimersByTimeAsync(10_000)
      last.said('/exit')
      await vi.advanceTimersByTimeAsync(answeredBeforeTheEndMs)
      last.said(TMUX_GIVES_THE_SCREEN_BACK)
      last.ended({ exitCode: 0 })
      expect(exits).toMatchObject([{ endedOutOfSight: is }])
    }
  )

  it('a tab whose line does not reconnect, as a local one and a remote Codex one, shows its output as it came, whatever that says', async () => {
    const { mgr, id, last, shown } = agentReads('exec claude')
    mgr.write(id, 'words')
    await vi.advanceTimersByTimeAsync(SSH_GIVES_UP_AFTER_MS)
    last.said(RETRIES)
    last.said(TMUX_ATTACHES)
    expect(shown()).toBe(ZSH_READS + TMUX_ATTACHES + RETRIES + TMUX_ATTACHES)
    expect(mgr.screenListsWhatWasTyped(id)).toBe(false)
  })

  it('a session that came back behind the list shows as soon as Koloft itself has to read its screen', async () => {
    const { mgr, id, last, shown } = agentReads(RECONNECTING_LINE)
    mgr.write(id, 'words')
    await vi.advanceTimersByTimeAsync(SSH_GIVES_UP_AFTER_MS)
    last.said(RETRIES)
    last.said(TMUX_ATTACHES + 'agent is back')
    expect(shown()).not.toContain('agent is back')
    mgr.showWhatIsHeldBack(id)
    expect(shown()).toContain('agent is back')
    last.ended({ exitCode: 0 })
  })

  it('a tab that ends while the list is on screen says so to whoever keeps its last screen and gives that screen to nobody who asks what it said, even when the tab is forgotten meanwhile, after showing at once what the machine said last; one that ends with its session back does not', async () => {
    const endsAfter = async (
      lastOutput: string
    ): Promise<{ shown: string; listed: boolean; said?: string[] }> => {
      const { mgr, id, last, shown } = agentReads(RECONNECTING_LINE)
      mgr.unwrappedScreenOf = async () => {
        mgr.reapDead()
        return ['> ']
      }
      mgr.write(id, 'words')
      await vi.advanceTimersByTimeAsync(SSH_GIVES_UP_AFTER_MS)
      last.said(RETRIES)
      let atItsEnd = { shown: '', listed: false }
      mgr.on('exit', () => {
        atItsEnd = { shown: shown(), listed: mgr.screenListsWhatWasTyped(id) }
      })
      last.said(lastOutput)
      last.ended({ exitCode: 1 })
      return { ...atItsEnd, said: await mgr.screenSinceItsLaunch(id) }
    }
    const listOnScreen = await endsAfter('no such session')
    expect(listOnScreen.shown).toContain('no such session')
    expect(listOnScreen.listed).toBe(true)
    expect(listOnScreen.said).toBeUndefined()
    const sessionBack = await endsAfter(TMUX_ATTACHES + 'agent is back')
    expect(sessionBack.shown).toContain('agent is back')
    expect(sessionBack.listed).toBe(false)
    expect(sessionBack.said).toEqual(['> '])
  })
})

describe('PtyManager.screenSinceItsLaunch: what a tab said since Koloft typed the line that starts its agent', () => {
  const COLS = 80
  const LAUNCH = `exec claude --settings ${'/koloft/hooks/pty-1.json'.repeat(4)}`
  const wrapped = (line: string): string[] => line.match(new RegExp(`.{1,${COLS}}`, 'g')) ?? ['']
  const launchedTab = (
    screen?: string[]
  ): { terminal: FakeTerminal; since: () => Promise<string[] | undefined> } => {
    const mgr = new PtyManager(terminals)
    mgr.unwrappedScreenOf = async () => screen
    const { id } = mgr.create({
      kind: 'claude',
      koloftShim: SHIM,
      cwd: os.tmpdir(),
      setupCommand: 'clear',
      launchCommand: LAUNCH
    })
    return { terminal: terminals.last, since: () => mgr.screenSinceItsLaunch(id) }
  }

  it('gives the lines below the typed line, however that line wraps', async () => {
    expect(wrapped(`me@mac ~ % ${LAUNCH}`).length).toBeGreaterThan(1)
    const tab = launchedTab([
      'Last login: Fri Oct  9 on ttys004',
      ...wrapped(`me@mac ~ % ${LAUNCH}`),
      'Error: no such file',
      'Bye'
    ])
    expect(await tab.since()).toEqual(['Error: no such file', 'Bye'])
  })

  it.each([
    { drew: 'nothing', drawn: undefined },
    { drew: 'only the typed line', drawn: [...wrapped(`me@mac ~ % ${LAUNCH}`), ''] }
  ])(
    'gives the first output, without the colours, of a tab that ended when the window had drawn $drew, and none of it while the tab is open or when the typed line cannot be told from it',
    async ({ drawn }) => {
      const said = async (tab: ReturnType<typeof launchedTab>): Promise<string[] | undefined> =>
        (await tab.since())?.filter(Boolean)
      const none = drawn && []
      const tab = launchedTab(drawn)
      tab.terminal.said(`\x1b[?2004hme@mac ~ % ${LAUNCH}\x1b[?2004l\r\r\n`)
      tab.terminal.said('\x1b[31mError: \x1b[1mno such file\x1b[0m\r\n')
      expect(await said(tab)).toEqual(none)
      tab.terminal.ended({ exitCode: 1 })
      expect(await said(tab)).toEqual(['Error: no such file'])

      const repainted = launchedTab(drawn)
      repainted.terminal.said(`me@mac ~ % ${LAUNCH.slice(0, 70)}\x1b[K${LAUNCH.slice(60)}\r\n`)
      repainted.terminal.ended({ exitCode: 1 })
      expect(await said(repainted)).toEqual(none)
    }
  )
})

describe('PtyManager opens a session tab at the size the session screen was last fitted to', () => {
  const sizeOfSpawn = (call: number): { cols: number; rows: number } => {
    const { cols, rows } = terminals.opened[call].asked
    return { cols, rows }
  }

  it("every agent's tab and a plain terminal tab start at the last fitted session screen, a Workbench terminal still at 80 by 24, and all of them at 80 by 24 before any fit", () => {
    const mgr = new PtyManager(terminals)
    mgr.create({ kind: 'claude', koloftShim: SHIM, cwd: os.tmpdir() })
    expect(sizeOfSpawn(0)).toEqual({ cols: 80, rows: 24 })

    mgr.sessionScreen = { cols: 140, rows: 49 }
    mgr.create({ kind: 'shell', koloftShim: SHIM, cwd: os.tmpdir(), util: true })
    expect(sizeOfSpawn(1)).toEqual({ cols: 80, rows: 24 })

    terminals.opened.length = 0
    for (const kind of ['claude', 'codex', 'agy', 'shell'] as const)
      mgr.create({ kind, koloftShim: SHIM, cwd: os.tmpdir() })
    expect(terminals.opened.map((_, call) => sizeOfSpawn(call))).toEqual(
      Array(4).fill({ cols: 140, rows: 49 })
    )
  })
})

describe('tabInstancePid', () => {
  it('answers process.pid for an id PtyManager.create() minted and null for a malformed id, so a registration from another live Koloft is left alone', () => {
    const h = new PtyManager(terminals).create({
      kind: 'claude',
      koloftShim: SHIM,
      cwd: os.tmpdir()
    })
    expect(tabInstancePid(h.id)).toBe(process.pid)
    expect(tabInstancePid(`pty-${(98765).toString(36)}-3`)).toBe(98765)
    expect(tabInstancePid('tab-1')).toBeNull()
    expect(tabInstancePid('pty-')).toBeNull()
    expect(tabInstancePid('pty-0-1')).toBeNull()
  })
})

describe('PtyManager.nextId', () => {
  it('two Koloft runs that get the same pid mint different tab ids, so an id saved before a restart never names a tab of a later run', () => {
    const earlierRun = new PtyManager(terminals)
    const laterRun = new PtyManager(terminals)
    const earlierIds = [earlierRun.nextId(), earlierRun.nextId()]
    const laterIds = [laterRun.nextId(), laterRun.nextId()]
    expect(laterIds.filter((id) => earlierIds.includes(id))).toEqual([])
  })
})

describe("BB-E27: a scheduled run's first prompt and session name reach only the tab that asked for them", () => {
  function envOf(call: number): Record<string, string> {
    return terminals.opened[call].asked.env
  }

  it('never lets an inherited first prompt, session name or port offset reach an ordinary tab', () => {
    process.env.KOLOFT_FIRST_PROMPT = '/oops'
    process.env.KOLOFT_SESSION_NAME = 'x'
    process.env.KOLOFT_PORT_OFFSET = '7'
    try {
      const mgr = new PtyManager(terminals)
      mgr.create({ kind: 'claude', koloftShim: SHIM, cwd: os.tmpdir() })
      expect(spawnedEnv().KOLOFT_FIRST_PROMPT).toBeUndefined()
      expect(spawnedEnv().KOLOFT_SESSION_NAME).toBeUndefined()
      expect(spawnedEnv().KOLOFT_PORT_OFFSET).toBeUndefined()
    } finally {
      delete process.env.KOLOFT_FIRST_PROMPT
      delete process.env.KOLOFT_SESSION_NAME
      delete process.env.KOLOFT_PORT_OFFSET
    }
  })

  it('gives the asking tab its own keys and the next tab none of them', () => {
    const mgr = new PtyManager(terminals)
    mgr.create({
      kind: 'claude',
      koloftShim: SHIM,
      cwd: os.tmpdir(),
      extraEnv: {
        KOLOFT_FIRST_PROMPT: '/daily-report',
        KOLOFT_SESSION_NAME: 'Nightly report',
        KOLOFT_PORT_OFFSET: '42'
      }
    })
    mgr.create({ kind: 'claude', koloftShim: SHIM, cwd: os.tmpdir() })
    expect(envOf(0).KOLOFT_FIRST_PROMPT).toBe('/daily-report')
    expect(envOf(0).KOLOFT_SESSION_NAME).toBe('Nightly report')
    expect(envOf(0).KOLOFT_PORT_OFFSET).toBe('42')
    expect(envOf(1).KOLOFT_FIRST_PROMPT).toBeUndefined()
    expect(envOf(1).KOLOFT_SESSION_NAME).toBeUndefined()
    expect(envOf(1).KOLOFT_PORT_OFFSET).toBeUndefined()
  })

  it('ignores any other key someone puts in that object, so a PATH there cannot undo the shim line', () => {
    const mgr = new PtyManager(terminals)
    mgr.shimDir = '/koloft/shim'
    mgr.create({ kind: 'claude', koloftShim: SHIM, cwd: os.tmpdir() })
    mgr.create({
      kind: 'claude',
      koloftShim: SHIM,
      cwd: os.tmpdir(),
      extraEnv: {
        KOLOFT_FIRST_PROMPT: '/daily-report',
        PATH: '/somewhere/else',
        ANTHROPIC_API_KEY: 'sk-nope'
      } as { KOLOFT_FIRST_PROMPT?: string; KOLOFT_SESSION_NAME?: string }
    })
    expect(envOf(1).KOLOFT_FIRST_PROMPT).toBe('/daily-report')
    expect(envOf(1).PATH).toBe(envOf(0).PATH)
    expect(envOf(1).ANTHROPIC_API_KEY).toBeUndefined()
  })

  it('leaves PATH exactly as the tab would have had it', () => {
    const mgr = new PtyManager(terminals)
    mgr.shimDir = '/koloft/shim'
    mgr.create({ kind: 'claude', koloftShim: SHIM, cwd: os.tmpdir() })
    mgr.create({
      kind: 'claude',
      koloftShim: SHIM,
      cwd: os.tmpdir(),
      extraEnv: { KOLOFT_FIRST_PROMPT: '/daily-report' }
    })
    expect(envOf(1).PATH).toBe(envOf(0).PATH)
  })
})

describe('PtyManager utility-shell process title', () => {
  function titles(mgr: PtyManager): { id: string; name: string }[] {
    const seen: { id: string; name: string }[] = []
    mgr.on('process-title', (p: { id: string; name: string }) => seen.push(p))
    return seen
  }

  it('reports a utility shell’s foreground process as it changes, each name once', () => {
    const mgr = new PtyManager(terminals)
    const seen = titles(mgr)
    const h = mgr.create({ kind: 'shell', koloftShim: SHIM, cwd: os.tmpdir(), util: true })
    for (const name of ['zsh', 'node', 'node']) terminals.last.runs(name)
    expect(seen).toEqual([
      { id: h.id, name: 'zsh' },
      { id: h.id, name: 'node' }
    ])
  })

  it('reports the command name, never the spawn-file path node-pty falls back to', () => {
    const mgr = new PtyManager(terminals)
    const seen = titles(mgr)
    mgr.create({ kind: 'shell', koloftShim: SHIM, cwd: os.tmpdir(), util: true })
    terminals.last.runs('/bin/zsh')
    expect(seen.map((t) => t.name)).toEqual(['zsh'])
  })

  it('has the running program looked up for a utility shell on this Mac, and never for a session tab or a shell on another machine', () => {
    const mgr = new PtyManager(terminals)
    const looksUpTheProgramOf = (args: Partial<Parameters<PtyManager['create']>[0]>): boolean => {
      mgr.create({ kind: 'shell', koloftShim: SHIM, cwd: os.tmpdir(), ...args })
      return terminals.last.asked.namesItsProgram
    }
    expect(looksUpTheProgramOf({ util: true })).toBe(true)
    expect(looksUpTheProgramOf({ kind: 'claude' })).toBe(false)
    expect(looksUpTheProgramOf({ util: true, utilMachine: 'box' })).toBe(false)
  })

  it('names a utility shell on another machine only from what the machine says, never from the ssh this Mac runs it through', () => {
    const mgr = new PtyManager(terminals)
    const seen = titles(mgr)
    const cwds: { id: string; cwd: string }[] = []
    mgr.on('cwd', (c: { id: string; cwd: string }) => cwds.push(c))
    const h = mgr.create({
      kind: 'shell',
      koloftShim: SHIM,
      cwd: os.tmpdir(),
      util: true,
      utilMachine: 'box'
    })
    terminals.last.said(`\x1b]7;file://${os.hostname()}/Users/me\x07`)
    expect(cwds).toEqual([])
    mgr.shellOnMachineSaid('box', h.id, 'bash', '/home/u/proj')
    mgr.shellOnMachineSaid('box', h.id, 'bash', '/home/u/proj')
    mgr.shellOnMachineSaid('other-box', h.id, 'top', '/srv')
    mgr.shellOnMachineSaid('box', h.id, '/usr/bin/vim', '/home/u/a dir')
    expect(seen.map((t) => t.name)).toEqual(['bash', 'vim'])
    expect(cwds.map((c) => c.cwd)).toEqual(['ssh://box/home/u/proj', 'ssh://box/home/u/a dir'])
  })
})

describe('PtyManager utility-shell cwd tracking (D13)', () => {
  function cwds(mgr: PtyManager): { id: string; cwd: string }[] {
    const seen: { id: string; cwd: string }[] = []
    mgr.on('cwd', (c: { id: string; cwd: string }) => seen.push(c))
    return seen
  }
  const report = (dir: string): string => `\x1b]7;file://${os.hostname()}${dir}\x07`

  it('reports a utility shell’s directory when its OSC 7 says it moved', () => {
    const mgr = new PtyManager(terminals)
    const seen = cwds(mgr)
    const h = mgr.create({ kind: 'shell', koloftShim: SHIM, cwd: '/tmp', util: true })
    terminals.last.said(`$ cd /var/log\r\n${report('/var/log')}`)
    expect(seen).toEqual([{ id: h.id, cwd: '/var/log' }])
    expect(mgr.get(h.id)?.cwd).toBe('/var/log')
  })

  it('stays silent while the shell keeps reporting the directory it is already in', () => {
    const mgr = new PtyManager(terminals)
    const seen = cwds(mgr)
    const h = mgr.create({ kind: 'shell', koloftShim: SHIM, cwd: '/tmp', util: true })
    terminals.last.said(report('/tmp'))
    terminals.last.said(report('/tmp'))
    expect(seen).toEqual([])
    terminals.last.said(report('/tmp/sub'))
    expect(seen).toEqual([{ id: h.id, cwd: '/tmp/sub' }])
  })

  it('reassembles a report torn across two pty chunks', () => {
    const mgr = new PtyManager(terminals)
    const seen = cwds(mgr)
    mgr.create({ kind: 'shell', koloftShim: SHIM, cwd: '/tmp', util: true })
    const whole = report('/tmp/torn')
    terminals.last.said(whole.slice(0, 12))
    expect(seen).toEqual([])
    terminals.last.said(whole.slice(12))
    expect(seen.map((c) => c.cwd)).toEqual(['/tmp/torn'])
  })

  it('never tracks a pty that is not a utility shell', () => {
    const mgr = new PtyManager(terminals)
    const seen = cwds(mgr)
    mgr.create({ kind: 'claude', koloftShim: SHIM, cwd: '/tmp' })
    terminals.last.said(report('/var/log'))
    expect(seen).toEqual([])
  })

  it('still forwards the raw data it parsed', () => {
    const mgr = new PtyManager(terminals)
    const chunks: string[] = []
    mgr.on('data', (d: { data: string }) => chunks.push(d.data))
    mgr.create({ kind: 'shell', koloftShim: SHIM, cwd: '/tmp', util: true })
    const chunk = `ls\r\n${report('/tmp/x')}`
    terminals.last.said(chunk)
    expect(chunks).toEqual([chunk])
  })
})

describe('foregroundName', () => {
  it('reduces a reported path to its command name', () => {
    expect(foregroundName('node')).toBe('node')
    expect(foregroundName('/bin/zsh')).toBe('zsh')
    expect(foregroundName('/usr/local/bin/npm')).toBe('npm')
  })

  it('answers null for anything that is not a usable name', () => {
    expect(foregroundName('')).toBeNull()
    expect(foregroundName('/')).toBeNull()
    expect(foregroundName('/bin/')).toBeNull()
  })
})

it('starts a program asked to sit above its tools through taskpolicy -a, its own arguments after it, and any other program directly', () => {
  const mgr = new PtyManager(terminals)
  const tab = { kind: 'agy', koloftShim: false, cwd: '/repo', executable: '/bin/agy' } as const
  mgr.create({ ...tab, argv: ['resume', 'abc'], aboveItsTools: true })
  mgr.create({ ...tab, argv: ['resume', 'abc'] })
  expect(terminals.opened.map(({ asked }) => [asked.file, asked.args])).toEqual([
    ['/usr/sbin/taskpolicy', ['-a', '/bin/agy', 'resume', 'abc']],
    ['/bin/agy', ['resume', 'abc']]
  ])
})

describe('Codex native terminal isolation', () => {
  it('spawns the native binary with argv and gives it no Claude Workbench or account injection', () => {
    const mgr = new PtyManager(terminals)
    mgr.shimDir = '/koloft/shim'
    mgr.regDir = '/koloft/register'
    mgr.openDir = '/koloft/open'
    mgr.pickDir = '/koloft/accounts'
    mgr.cdpDir = '/koloft/cdp'
    const originalHome = process.env.CODEX_HOME
    process.env.CODEX_HOME = '/chosen/codex/config'
    try {
      mgr.create({
        kind: 'codex',
        ...CODEX_TAB_ENV,
        cwd: '/repo',
        executable: '/bin/codex',
        argv: ['--remote', 'unix:///private/session.sock']
      })
      const { file, args, env } = terminals.last.asked
      expect(file).toBe('/bin/codex')
      expect(args).toEqual(['--remote', 'unix:///private/session.sock'])
      expect(Object.keys(env).filter((k) => k.startsWith('KOLOFT_'))).toEqual([])
      expect(env.CODEX_HOME).toBe('/chosen/codex/config')
      expect(env.PATH?.split(':')).not.toContain(mgr.shimDir)
    } finally {
      if (originalHome === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = originalHome
    }
  })
})

describe('a tab that runs on without Koloft', () => {
  const restsWhen = { log: '/log', saysItsState: 'state', isAtRest: 'rest' }
  const asTheHostHandsItBack = (note: string, program?: string) => ({
    id: 1,
    pid: process.pid,
    cols: 80,
    rows: 24,
    note,
    program,
    logBytesWhenKoloftLeft: 0,
    terminal: new FakeTerminal(toOpen('/bin/zsh', []))
  })
  const whatTheHostWasLastTold = (terminal: FakeTerminal): string =>
    terminal.notes.at(-1) ?? terminal.asked.outlivesKoloft!.note

  // ADR-0062
  it('comes back in the next Koloft as the same tab, from the note of the first shipped version, with what a later one adds passed over, and gives no screen since a launch line this Koloft never typed', async () => {
    const note = JSON.stringify({
      id: 'pty-old-abcd-1',
      kind: 'claude',
      cwd: '/Users/me/work',
      util: false,
      resumeSessionId: 'the-session',
      startedAt: 1700000000000,
      title: 'node',
      agentFacts: { sessionId: 'the-session' },
      pass: 'the pass it was given',
      somethingALaterVersionNotes: true
    })
    const shellsNote = JSON.stringify({
      id: 'pty-old-abcd-2',
      kind: 'shell',
      cwd: '/Users/me/work/src',
      util: true,
      ownerTabId: 'pty-old-abcd-1',
      startedAt: 1700000000001,
      title: 'zsh',
      pass: 'another pass'
    })
    const manager = new PtyManager(new FakeTerminals())
    const names: unknown[] = []
    manager.on('process-title', (named) => names.push(named))
    manager.takeBack(asTheHostHandsItBack(note))
    manager.takeBack(asTheHostHandsItBack(shellsNote, '/usr/bin/vim'))

    expect(manager.get('pty-old-abcd-1')).toMatchObject({
      kind: 'claude',
      cwd: '/Users/me/work',
      util: false,
      alive: true,
      resumeSessionId: 'the-session',
      startedAt: 1700000000000,
      agentFacts: { sessionId: 'the-session' }
    })
    expect(manager.get('pty-old-abcd-2')).toMatchObject({
      util: true,
      alive: true,
      ownerTabId: 'pty-old-abcd-1',
      cwd: '/Users/me/work/src'
    })
    expect(names).toEqual([{ id: 'pty-old-abcd-2', name: 'vim' }])
    manager.unwrappedScreenOf = async () => ['me@mac ~ % exec claude --resume the-session']
    expect(await manager.screenSinceItsLaunch('pty-old-abcd-1')).toBeUndefined()
  })

  // ADR-0052
  it('goes on with the pass it was given, which is void once its tab closes, and an id no open tab has is refused whatever pass comes with it', () => {
    const first = new PtyManager(terminals)
    const tab = first.create({
      kind: 'claude',
      cwd: '/',
      koloftShim: SHIM,
      outlivesKoloft: () => ({ restsWhen, agentFacts: undefined })
    })
    const pass = terminals.last.asked.env.KOLOFT_TAB_PASS
    const address = browserControlPathOf(tab.id)
    expect(holdsPass(tab.id, pass)).toBe(true)
    const note = whatTheHostWasLastTold(terminals.last)

    first.kill(tab.id)
    expect(holdsPass(tab.id, pass)).toBe(false)
    expect(holdsPass('pty-never-opened-1', undefined)).toBe(false)

    const next = new PtyManager(new FakeTerminals())
    next.takeBack(asTheHostHandsItBack(note))
    expect(holdsPass(tab.id, pass)).toBe(true)
    expect(browserControlPathOf(tab.id)).toBe(address)
    expect(address).not.toContain(pass)
    expect(holdsPass(tab.id, `${pass.slice(0, -1)}x`)).toBe(false)
    next.kill(tab.id)
    expect(holdsPass(tab.id, pass)).toBe(false)
    expect(passOf(tab.id)).not.toBe(pass)
  })

  it('has its host told each change the next Koloft has to know: where a shell stands, the tab it belongs to now, what its agent learned, a resume that is over', () => {
    const manager = new PtyManager(terminals)
    const session = manager.create({
      kind: 'claude',
      cwd: '/',
      koloftShim: SHIM,
      resumeSessionId: 'the-session',
      outlivesKoloft: () => ({ restsWhen, agentFacts: undefined })
    })
    const itsTerminal = terminals.last
    const shell = manager.create({
      kind: 'shell',
      cwd: '/',
      koloftShim: false,
      util: true,
      ownerTabId: session.id
    })
    const shellsTerminal = terminals.last

    shellsTerminal.said('\x1b]7;file://localhost/private/tmp\x07')
    manager.moveOwner(session.id, 'pty-reopened-1')
    manager.noteAgentFacts(session.id, { learned: 1 })
    manager.clearResumeIntent(session.id)

    const next = new PtyManager(new FakeTerminals())
    next.takeBack(asTheHostHandsItBack(whatTheHostWasLastTold(itsTerminal)))
    next.takeBack(asTheHostHandsItBack(whatTheHostWasLastTold(shellsTerminal)))
    expect(next.get(session.id)).toMatchObject({ agentFacts: { learned: 1 } })
    expect(next.get(session.id)?.resumeSessionId).toBeUndefined()
    expect(next.get(shell.id)).toMatchObject({ cwd: '/private/tmp', ownerTabId: 'pty-reopened-1' })
  })

  // ADR-0062
  it('is not taken back while its shell still waits for the line that starts its agent, as an empty shell would stand in for the session, and is once that was typed', () => {
    const manager = new PtyManager(terminals)
    manager.create({
      kind: 'claude',
      cwd: '/',
      koloftShim: SHIM,
      launchCommand: () => 'claude',
      outlivesKoloft: () => ({ restsWhen, agentFacts: undefined })
    })
    const itsTerminal = terminals.last
    const next = new PtyManager(new FakeTerminals())
    const tooEarly = asTheHostHandsItBack(whatTheHostWasLastTold(itsTerminal))
    expect(next.takeBack(tooEarly)).toBeUndefined()
    expect(next.list()).toEqual([])
    expect(tooEarly.terminal.timesHungUp).toBe(1)

    itsTerminal.said('\x1b[?2004h')
    expect(itsTerminal.written.join('')).toContain('claude')
    const started = asTheHostHandsItBack(whatTheHostWasLastTold(itsTerminal))
    expect(next.takeBack(started)).toMatchObject({ kind: 'claude', alive: true })
    expect(started.terminal.timesHungUp).toBe(0)
  })

  it('is a session whose agent asks for it, or a Workbench shell on this Mac; a plain terminal, a session that does not ask, one Koloft wants to end with it and a shell on another machine end with Koloft', () => {
    const manager = new PtyManager(terminals)
    const opened = (args: Partial<Parameters<PtyManager['create']>[0]>): unknown => {
      manager.create({ kind: 'claude', cwd: '/', koloftShim: false, ...args })
      return terminals.last.asked.outlivesKoloft?.restsWhen
    }
    expect(opened({ outlivesKoloft: () => ({ restsWhen, agentFacts: undefined }) })).toEqual(
      restsWhen
    )
    expect(opened({ kind: 'shell', util: true, ownerTabId: 'pty-1' })).toBe('it-runs-nothing')
    expect(opened({})).toBeUndefined()
    expect(opened({ kind: 'shell' })).toBeUndefined()
    manager.endsWithKoloft = (id) => id === 'pty-of-a-setup'
    const outlivesKoloft = () => ({ restsWhen, agentFacts: undefined })
    expect(opened({ id: 'pty-of-a-setup', outlivesKoloft })).toBeUndefined()
    expect(
      opened({ kind: 'shell', util: true, ownerTabId: 'pty-1', utilMachine: 'devbox' })
    ).toBeUndefined()
  })
})
