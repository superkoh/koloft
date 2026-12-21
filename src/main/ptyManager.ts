import * as pty from 'node-pty'
import { EventEmitter } from 'events'
import { spawn } from 'child_process'
import { randomInt } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ScreenSize, TabKind } from '@shared/types'
import { BROWSER_TAB_ENV } from '@shared/browserTabEnv'
import { shq } from '@shared/shellQuote'
import { formatRemoteKey } from '@shared/remoteKey'
import { misleadsWhatStartsInsideAnAgentsSession } from '@core/agent/registry'
import { aboveItsTools } from './agentLift'
import { OWNING_TAB_ENV } from './owningTabEnv'
import { OscCwdParser } from './oscCwd'
import { passOf, TAB_PASS_ENV } from './tabPass'
import { userShell } from './userShell'
import {
  onlyTheTerminalsOwnAnswers,
  pasteFor,
  typeKeys,
  typedPieces,
  withoutMouseAndFocusReports
} from '@core/typeKeys'

export interface PtyHandle {
  id: string
  proc: pty.IPty
  kind: TabKind
  cwd: string
  alive: boolean
  util: boolean
  resumeSessionId?: string
  ownerTabId?: string
  resized?: (id: string, cols: number, rows: number) => void
  startedAt: number
  remoteHost?: string
  utilMachine?: string
  title?: string
}

interface CreateArgs {
  id?: string
  executable?: string
  argv?: string[]
  aboveItsTools?: boolean
  processEnv?: NodeJS.ProcessEnv
  envSetForThisTab?: Record<string, string>
  koloftShim: false | { hookSettings(tabId: string): string | undefined }
  finishEnv?: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv
  kind: TabKind
  cwd: string
  shownCwd?: string
  cols?: number
  rows?: number
  setupCommand?: string
  launchCommand?: string | ((id: string) => string)
  shell?: string
  util?: boolean
  resumeSessionId?: string
  ownerTabId?: string
  resized?: (id: string, cols: number, rows: number) => void
  remoteHost?: string
  utilMachine?: string
  banner?: string
  extraEnv?: {
    KOLOFT_FIRST_PROMPT?: string
    KOLOFT_SESSION_NAME?: string
    KOLOFT_PICTURE_FOLDER?: string
    KOLOFT_AGENT_PLUGIN?: string
    KOLOFT_AGENT_PROMPT?: string
    KOLOFT_OWNER_TEXT?: string
    KOLOFT_DOCS_PLUGIN?: string
    KOLOFT_PORT_OFFSET?: string
  }
}

const UTIL_TITLE_POLL_MS = 1500

const HANGUP_GRACE_SECONDS = 10
const KILL_IF_STILL_OURS = `k=$1
s=$2
shift 2
sleep "$s"
for p in "$@"; do
  [ "$(ps -o ppid= -p "$p" | tr -d ' ')" = "$k" ] && kill -9 -- "-$p"
done`

// PLATFORM§41
function killLaterIfStillOurs(pids: number[]): void {
  if (!pids.length) return
  spawn(
    '/bin/sh',
    [
      '-c',
      KILL_IF_STILL_OURS,
      'sh',
      String(process.pid),
      String(HANGUP_GRACE_SECONDS),
      ...pids.map(String)
    ],
    { detached: true, stdio: 'ignore' }
  )
    .on('error', () => {})
    .unref()
}

interface NodePtysOwnWriteQueue {
  _writeStream?: { _writeQueue: unknown[] }
}

// PLATFORM§29
function forgetWhatIsStillToBeWritten(proc: pty.IPty): void {
  const queue = (proc as unknown as NodePtysOwnWriteQueue)._writeStream?._writeQueue
  if (queue) queue.length = 0
}

const TYPE_EVEN_WITHOUT_A_SIGNAL_AFTER_MS = 1600

// PLATFORM§2
const LINE_EDITOR_STARTS_READING = /\x1b\[\?(?:2004|1034)h/
const SIGNAL_LENGTH_LESS_ONE = '\x1b[?2004h'.length - 1
// PLATFORM§2
const LONGEST_LINE_A_BUSY_TTY_KEEPS = 1023
const CTRL_C = '\x03'
// PLATFORM§2 PLATFORM§35 CC§12 CODEX§25 AGY§27
const BRACKETED_PASTE_SWITCH = /\x1b\[\?2004([hl])/g
// CC§12 CC§18
const A_KEY_SENT_ON_ITS_OWN = /(\x1b\[200~[\s\S]*?\x1b\[201~|(?<!\x1b)\r)/
const GIVE_THE_HELD_KEYS_EVEN_WITHOUT_A_SIGNAL_AFTER_MS = 5000

interface LinesToType {
  shellSaid(output: string): void
  held(data: string): boolean
  programReads(): Promise<void>
}

// PLATFORM§2 CC§12 CODEX§25
function typeOnceTheShellReads(write: (text: string) => void, text: string): LinesToType {
  if (text === '') return { shellSaid: () => {}, held: () => false, programReads: async () => {} }
  let tail = ''
  let early: string | undefined = ''
  let linesTheShellHasNotTaken: number | undefined
  let giving = false
  let ctrlCs = 0
  const programReads = async (): Promise<void> => {
    if (linesTheShellHasNotTaken === undefined || giving) return
    giving = true
    while (early) {
      const keys = early.split(A_KEY_SENT_ON_ITS_OWN).filter(Boolean)
      const ctrlCsBefore = ctrlCs
      early = ''
      await typeKeys(write, keys, () => ctrlCs === ctrlCsBefore)
    }
    early = undefined
  }
  const type = (shellSwitchesBracketedPaste = true): void => {
    if (early === undefined || linesTheShellHasNotTaken !== undefined) return
    write(text)
    linesTheShellHasNotTaken = shellSwitchesBracketedPaste ? text.split(/[\r\n]/).length - 1 : 0
    setTimeout(programReads, GIVE_THE_HELD_KEYS_EVEN_WITHOUT_A_SIGNAL_AFTER_MS)
  }
  setTimeout(type, TYPE_EVEN_WITHOUT_A_SIGNAL_AFTER_MS)
  return {
    programReads,
    shellSaid: (output) => {
      if (early === undefined) return
      const seen = tail + output
      tail = seen.slice(-SIGNAL_LENGTH_LESS_ONE)
      if (linesTheShellHasNotTaken === undefined) {
        if (LINE_EDITOR_STARTS_READING.test(seen)) type(seen.includes('\x1b[?2004h'))
        return
      }
      for (const [, onOrOff] of seen.matchAll(BRACKETED_PASTE_SWITCH)) {
        if (onOrOff === 'l') linesTheShellHasNotTaken--
        else if (linesTheShellHasNotTaken <= 0) return void programReads()
      }
    },
    held: (data) => {
      if (early === undefined || onlyTheTerminalsOwnAnswers(data)) return false
      if (data.includes(CTRL_C)) {
        early = ''
        ctrlCs++
        return false
      }
      early += withoutMouseAndFocusReports(data)
      return true
    }
  }
}

export function foregroundName(reported: unknown): string | null {
  if (typeof reported !== 'string') return null
  const name = reported.slice(reported.lastIndexOf('/') + 1)
  return name === '' ? null : name
}

const RUN_PART_LENGTH = 4

const randomRunPart = (): string =>
  randomInt(36 ** RUN_PART_LENGTH)
    .toString(36)
    .padStart(RUN_PART_LENGTH, '0')

export class PtyManager extends EventEmitter {
  shimDir?: string
  regDir?: string
  openDir?: string
  pickDir?: string
  cdpDir?: string
  agentDir?: string
  sessionScreen?: ScreenSize

  private ptys = new Map<string, PtyHandle>()
  private running = new Set<pty.IPty>()
  private readyWaiters = new Map<string, Set<() => void>>()
  private typing = new Map<string, Promise<void>>()
  private timesReached = new WeakMap<PtyHandle, number>()
  private reachedAt = new WeakMap<PtyHandle, number>()
  private linesToType = new WeakMap<PtyHandle, LinesToType>()
  private counter = 0
  private instanceTag = `${process.pid.toString(36)}-${randomRunPart()}`

  nextId(): string {
    return `pty-${this.instanceTag}-${++this.counter}`
  }

  create(args: CreateArgs): PtyHandle {
    const id = args.id ?? this.nextId()
    const isWin = os.platform() === 'win32'
    const login = userShell()
    const shell = args.shell || login.shell

    let env: Record<string, string> = {
      ...((args.processEnv ?? process.env) as Record<string, string>),
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      KOLOFT_TAB_ID: id,
      // CC§12 PLATFORM§2
      TERM_PROGRAM: 'Apple_Terminal'
    }
    // PLATFORM§1
    if (
      !/UTF-?8/i.test(env.LC_ALL ?? '') &&
      !/UTF-?8/i.test(env.LANG ?? '') &&
      !/UTF-?8/i.test(env.LC_CTYPE ?? '')
    ) {
      env.LANG = 'en_US.UTF-8'
    }
    // PLATFORM§2
    for (const key of Object.keys(env)) {
      if (
        misleadsWhatStartsInsideAnAgentsSession(key) ||
        key === 'KOLOFT_NOTICE' ||
        key === 'TERM_SESSION_ID' ||
        key === 'KOLOFT_UTIL' ||
        key === 'KOLOFT_AUX' ||
        key === 'KOLOFT_AUX_TITLE' ||
        key === 'KOLOFT_SESSION_DIR' ||
        key === 'KOLOFT_OPEN_DIR' ||
        key === 'KOLOFT_PICK_DIR' ||
        key === 'KOLOFT_HOOK_SETTINGS' ||
        key === 'KOLOFT_FIRST_PROMPT' ||
        key === 'KOLOFT_SESSION_NAME' ||
        key === 'KOLOFT_PICTURE_FOLDER' ||
        key === 'KOLOFT_CDP_DIR' ||
        key === 'KOLOFT_AGENT_DIR' ||
        key === 'KOLOFT_AGENT_PLUGIN' ||
        key === 'KOLOFT_AGENT_PROMPT' ||
        key === 'KOLOFT_OWNER_TEXT' ||
        key === 'KOLOFT_DOCS_PLUGIN' ||
        key === 'KOLOFT_PORT_OFFSET' ||
        key === 'KOLOFT_SHELL_WROTE' ||
        key === OWNING_TAB_ENV ||
        key === 'ANT_ACCOUNT' ||
        (BROWSER_TAB_ENV as readonly string[]).includes(key)
      ) {
        delete env[key]
      }
    }
    if (args.util) env.KOLOFT_UTIL = '1'
    if (args.util && args.ownerTabId && this.ptys.has(args.ownerTabId))
      env[OWNING_TAB_ENV] = args.ownerTabId
    if (this.regDir && !args.util) env.KOLOFT_SESSION_DIR = this.regDir
    if (this.openDir) env.KOLOFT_OPEN_DIR = this.openDir
    if (this.pickDir) env.KOLOFT_PICK_DIR = this.pickDir
    if (this.cdpDir && !args.util) env.KOLOFT_CDP_DIR = this.cdpDir
    if (this.agentDir && args.koloftShim) env.KOLOFT_AGENT_DIR = this.agentDir
    if (process.env.KOLOFT_TEST_BACKGROUND !== '1') delete env.KOLOFT_KEYCHAIN_FILE
    env.KOLOFT_PID = String(process.pid)
    env[TAB_PASS_ENV] = passOf(id)
    const hookSettings =
      args.util || !args.koloftShim ? undefined : args.koloftShim.hookSettings(id)
    if (hookSettings) env.KOLOFT_HOOK_SETTINGS = hookSettings
    if (this.shimDir && !isWin && args.koloftShim)
      env.PATH = `${this.shimDir}:${process.env.PATH ?? ''}`
    if (args.extraEnv) {
      for (const k of [
        'KOLOFT_FIRST_PROMPT',
        'KOLOFT_SESSION_NAME',
        'KOLOFT_PICTURE_FOLDER',
        'KOLOFT_AGENT_PLUGIN',
        'KOLOFT_AGENT_PROMPT',
        'KOLOFT_OWNER_TEXT',
        'KOLOFT_DOCS_PLUGIN',
        'KOLOFT_PORT_OFFSET'
      ] as const) {
        const v = args.extraEnv[k]
        if (v !== undefined) env[k] = v
      }
    }
    if (args.envSetForThisTab) Object.assign(env, args.envSetForThisTab)

    if (args.finishEnv) {
      env = Object.fromEntries(
        Object.entries(args.finishEnv(env)).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string'
        )
      )
    }
    const program = args.executable
      ? [args.executable, ...(args.argv ?? [])]
      : [shell, ...login.args]
    const [file, ...fileArgs] = args.aboveItsTools ? aboveItsTools(program) : program
    const screen = args.util ? undefined : this.sessionScreen
    const proc = pty.spawn(file, fileArgs, {
      name: 'xterm-256color',
      cols: args.cols ?? screen?.cols ?? 80,
      rows: args.rows ?? screen?.rows ?? 24,
      cwd: args.cwd,
      env
    })

    const handle: PtyHandle = {
      id,
      proc,
      kind: args.kind,
      cwd: args.shownCwd ?? args.cwd,
      alive: true,
      util: args.util === true,
      resumeSessionId: args.resumeSessionId,
      ownerTabId: args.ownerTabId,
      resized: args.resized,
      startedAt: Date.now(),
      remoteHost: args.remoteHost,
      utilMachine: args.utilMachine
    }
    this.ptys.set(id, handle)
    this.track(proc)

    let titlePoll: ReturnType<typeof setInterval> | undefined

    const sourcedFiles: string[] = []
    const shortEnoughToType = (command: string): string => {
      if (Buffer.byteLength(command) <= LONGEST_LINE_A_BUSY_TTY_KEEPS) return command
      const file = path.join(os.tmpdir(), `koloft-${id}-${sourcedFiles.length}.sh`)
      fs.writeFileSync(file, command + '\n', { mode: 0o600 })
      sourcedFiles.push(file)
      return `. ${shq(file)}`
    }
    let toType: string
    try {
      const launchCommand =
        typeof args.launchCommand === 'function' ? args.launchCommand(id) : args.launchCommand
      toType = [args.setupCommand, launchCommand]
        .filter((command): command is string => !!command)
        .map((command) => shortEnoughToType(command) + '\r')
        .join('')
    } catch (err) {
      this.kill(id)
      for (const file of sourcedFiles) fs.rm(file, { force: true }, () => {})
      throw err
    }
    const lines = typeOnceTheShellReads((text) => {
      try {
        proc.write(text)
      } catch {}
    }, toType)
    this.linesToType.set(handle, lines)

    const followsThisMac = args.util && !args.utilMachine
    const cwdParser = followsThisMac ? new OscCwdParser() : undefined
    let banner = args.banner ? `${args.banner}\r\n` : ''
    proc.onData((output) => {
      const data = banner + output
      banner = ''
      lines.shellSaid(data)
      this.emit('data', { id, data })
      const cwd = cwdParser?.push(data)
      if (cwd) this.noticeCwd(handle, cwd)
    })
    proc.onExit(({ exitCode, signal }) => {
      handle.alive = false
      if (titlePoll) clearInterval(titlePoll)
      for (const file of sourcedFiles) fs.rm(file, { force: true }, () => {})
      this.wakeReady(id)
      this.emit('exit', { id, exitCode, signal, endedByKoloft: this.ptys.get(id) !== handle })
    })

    if (followsThisMac) {
      titlePoll = setInterval(() => {
        let reported: unknown
        try {
          reported = proc.process
        } catch {
          return
        }
        this.noticeTitle(handle, reported)
      }, UTIL_TITLE_POLL_MS)
    }

    return handle
  }

  shellOnMachineSaid(machine: string, id: string, reported: string, cwd: string): void {
    const handle = this.ptys.get(id)
    if (!handle?.alive || handle.utilMachine !== machine) return
    this.noticeTitle(handle, reported)
    if (cwd.startsWith('/')) this.noticeCwd(handle, formatRemoteKey(machine, cwd))
  }

  private noticeTitle(handle: PtyHandle, reported: unknown): void {
    const name = foregroundName(reported)
    if (name === null || name === handle.title) return
    handle.title = name
    this.emit('process-title', { id: handle.id, name })
  }

  private noticeCwd(handle: PtyHandle, cwd: string): void {
    if (cwd === handle.cwd) return
    handle.cwd = cwd
    this.emit('cwd', { id: handle.id, cwd })
  }

  write(id: string, data: string): void {
    const handle = this.ptys.get(id)
    if (!handle) return
    if (!this.linesToType.get(handle)?.held(data)) handle.proc.write(data)
    if (withoutMouseAndFocusReports(data)) this.emit('typed', id)
  }

  exclusive<T>(id: string, typing: () => Promise<T>): Promise<T> {
    const turn = (this.typing.get(id) ?? Promise.resolve()).then(typing)
    const done = turn.then(
      () => undefined,
      () => undefined
    )
    this.typing.set(id, done)
    void done.then(() => {
      if (this.typing.get(id) === done) this.typing.delete(id)
    })
    return turn
  }

  type(id: string, keys: string[], stillWanted?: () => boolean): Promise<boolean> {
    const typeOne = (data: string): void => {
      this.koloftReached(id)
      this.write(id, data)
    }
    return this.exclusive(id, () => typeKeys(typeOne, keys, stillWanted))
  }

  koloftReached(id: string): void {
    const handle = this.ptys.get(id)
    if (!handle) return
    this.timesReached.set(handle, this.timesKoloftReached(id) + 1)
    this.reachedAt.set(handle, Date.now())
  }

  koloftReachedAt(id: string): number | undefined {
    const handle = this.ptys.get(id)
    return handle && this.reachedAt.get(handle)
  }

  timesKoloftReached(id: string): number {
    const handle = this.ptys.get(id)
    return (handle && this.timesReached.get(handle)) ?? 0
  }

  async paste(id: string, text: string, typedAfter = ''): Promise<void> {
    await this.type(id, [pasteFor(text, this.get(id)?.kind), ...typedPieces(typedAfter)])
  }

  whenReady(id: string, ready: () => boolean, ms: number): Promise<boolean> {
    if (ready()) return Promise.resolve(true)
    if (!this.get(id)?.alive || ms <= 0) return Promise.resolve(false)
    return new Promise((resolve) => {
      const waiters = this.readyWaiters.get(id) ?? new Set()
      this.readyWaiters.set(id, waiters)
      const settle = (result: boolean): void => {
        clearTimeout(deadline)
        waiters.delete(recheck)
        if (waiters.size === 0) this.readyWaiters.delete(id)
        resolve(result)
      }
      const recheck = (): void => {
        if (ready()) settle(true)
        else if (!this.get(id)?.alive) settle(false)
      }
      const deadline = setTimeout(() => settle(ready()), ms)
      waiters.add(recheck)
    })
  }

  agentBound(id: string): void {
    const handle = this.ptys.get(id)
    if (handle) void this.linesToType.get(handle)?.programReads()
  }

  wakeReady(id: string): void {
    for (const recheck of [...(this.readyWaiters.get(id) ?? [])]) recheck()
  }

  pause(id: string): void {
    const h = this.ptys.get(id)
    if (h && h.alive) {
      try {
        h.proc.pause()
      } catch {}
    }
  }

  resume(id: string): void {
    const h = this.ptys.get(id)
    if (h && h.alive) {
      try {
        h.proc.resume()
      } catch {}
    }
  }

  resize(id: string, cols: number, rows: number): void {
    const h = this.ptys.get(id)
    if (h && h.alive && cols > 0 && rows > 0) {
      try {
        h.proc.resize(cols, rows)
      } catch {}
      h.resized?.(id, cols, rows)
    }
  }

  kill(id: string): void {
    const h = this.ptys.get(id)
    if (h) {
      this.hangUp(h.proc)
      this.ptys.delete(id)
    }
  }

  // PLATFORM§29
  hangUp(proc: pty.IPty): void {
    forgetWhatIsStillToBeWritten(proc)
    try {
      proc.kill()
    } catch {}
    killLaterIfStillOurs([proc.pid])
  }

  track(proc: pty.IPty): void {
    this.running.add(proc)
    proc.onExit(() => this.running.delete(proc))
  }

  get(id: string): PtyHandle | undefined {
    return this.ptys.get(id)
  }

  pidOf(id: string): number | undefined {
    return this.ptys.get(id)?.proc.pid
  }

  list(): PtyHandle[] {
    return [...this.ptys.values()]
  }

  clearResumeIntent(id: string): void {
    const h = this.ptys.get(id)
    if (h) h.resumeSessionId = undefined
  }

  moveOwner(oldOwnerTabId: string, newOwnerTabId: string): void {
    for (const h of this.list()) if (h.ownerTabId === oldOwnerTabId) h.ownerTabId = newOwnerTabId
  }

  // PLATFORM§41
  killWhatOutlivesTheQuit(): void {
    killLaterIfStillOurs([...this.running].map((proc) => proc.pid))
  }

  reapDead(): void {
    for (const h of this.list()) if (!h.alive) this.ptys.delete(h.id)
  }
}

export function tabInstancePid(tabId: string): number | null {
  const m = /^pty-([a-z0-9]+)-/.exec(tabId)
  if (!m) return null
  const pid = parseInt(m[1], 36)
  return Number.isFinite(pid) && pid > 0 ? pid : null
}

// ADR-0004
export function anotherLiveInstanceOwns(tabId: string, alive: (pid: number) => boolean): boolean {
  const owner = tabInstancePid(tabId)
  return owner !== null && owner !== process.pid && alive(owner)
}
