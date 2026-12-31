import { EventEmitter } from 'events'
import { randomInt } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { isDeepStrictEqual, stripVTControlCharacters } from 'util'
import type { ScreenSize, TabKind } from '@shared/types'
import { BROWSER_TAB_ENV } from '@shared/browserTabEnv'
import { shq } from '@shared/shellQuote'
import { formatRemoteKey } from '@shared/remoteKey'
import { misleadsWhatStartsInsideAnAgentsSession } from '@core/agent/registry'
import { aboveItsTools } from './agentLift'
import { isThisKolofts, pidThatOutlivesThisRun } from './leftovers'
import { KOLOFT_PID_FILE_ENV } from './openShimScript'
import type { Terminal, TerminalBack, Terminals } from './terminals/terminalHost'
import type { Listening, RestsWhen } from './terminals/wire'
import { OWNING_TAB_ENV } from './owningTabEnv'
import { OscCwdParser } from './oscCwd'
import { dropPass, passOf, TAB_PASS_ENV, takeBackPass } from './tabPass'
import { userShell } from './userShell'
import { LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT } from './remote/launch'
import { RECONNECT_NOTICE, TypedIntoADyingLine } from './remote/typedIntoADyingLine'
import {
  onlyTheTerminalsOwnAnswers,
  pasteFor,
  pressesAKey,
  typeKeys,
  typedPieces,
  withoutMouseAndFocusReports
} from '@core/typeKeys'

export interface PtyHandle {
  id: string
  proc: Terminal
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
  outlivesKoloft?: boolean
  waitsToTypeItsLaunch?: boolean
  agentFacts?: unknown
  startStep?: string
}

type NotedHandle = Pick<
  PtyHandle,
  | 'id'
  | 'kind'
  | 'cwd'
  | 'util'
  | 'resumeSessionId'
  | 'ownerTabId'
  | 'startedAt'
  | 'title'
  | 'waitsToTypeItsLaunch'
  | 'agentFacts'
>

function noteOf(h: Omit<PtyHandle, 'proc'>): string {
  const { id, kind, cwd, util, resumeSessionId, ownerTabId, startedAt, title } = h
  const { waitsToTypeItsLaunch, agentFacts } = h
  const noted: NotedHandle = {
    id,
    kind,
    cwd,
    util,
    resumeSessionId,
    ownerTabId,
    startedAt,
    title,
    waitsToTypeItsLaunch,
    agentFacts
  }
  return JSON.stringify({ ...noted, pass: passOf(id) })
}

export const A_PLAIN_SHELL_ENV = 'KOLOFT_UTIL'

interface CreateArgs {
  id?: string
  executable?: string
  argv?: string[]
  aboveItsTools?: boolean
  processEnv?: NodeJS.ProcessEnv
  envSetForThisTab?: Record<string, string>
  koloftShim: boolean | { hookSettings(tabId: string): string | undefined }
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
  outlivesKoloft?: (id: string) => { restsWhen: RestsWhen; agentFacts: unknown }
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

export function foregroundName(reported: string): string | null {
  const name = reported.slice(reported.lastIndexOf('/') + 1)
  return name === '' ? null : name
}

const RUN_PART_LENGTH = 4

const randomRunPart = (): string =>
  randomInt(36 ** RUN_PART_LENGTH)
    .toString(36)
    .padStart(RUN_PART_LENGTH, '0')

const FIRST_OUTPUT_KEPT_FOR_AN_EXIT_BEFORE_THE_WINDOW_DREW_THE_TAB = 8 * 1024

const withNoSpaces = (text: string): string => text.replace(/\s/g, '')

function linesBelow(typed: string, screen: string[]): string[] | undefined {
  const echo = withNoSpaces(typed)
  if (!echo) return screen
  let sinceTheEcho = ''
  let below: number | undefined
  for (const [i, line] of screen.entries()) {
    sinceTheEcho += withNoSpaces(line)
    if (!sinceTheEcho.includes(echo)) continue
    below = i + 1
    sinceTheEcho = ''
  }
  return below === undefined ? undefined : screen.slice(below)
}

export class PtyManager extends EventEmitter {
  shimDir?: string
  regDir?: string
  openDir?: string
  pickDir?: string
  cdpDir?: string
  agentDir?: string
  sessionScreen?: ScreenSize

  private ptys = new Map<string, PtyHandle>()
  private readyWaiters = new Map<string, Set<() => void>>()
  private typing = new Map<string, Promise<void>>()
  private timesReached = new WeakMap<PtyHandle, number>()
  private reachedAt = new WeakMap<PtyHandle, number>()
  private keysPressedAt = new WeakMap<PtyHandle, number>()
  private linesToType = new WeakMap<PtyHandle, LinesToType>()
  private launchLineOf = new WeakMap<PtyHandle, string>()
  private firstOutput = new WeakMap<PtyHandle, string>()
  private linesToMachines = new WeakMap<PtyHandle, TypedIntoADyingLine>()
  private counter = 0
  private runPart = randomRunPart()
  endsWithKoloft: (tabId: string) => boolean = () => false
  screenOf: (tabId: string) => Promise<string[] | undefined> = async () => undefined
  unwrappedScreenOf: (tabId: string) => Promise<string[] | undefined> = async () => undefined

  constructor(private readonly terminals: Terminals) {
    super()
  }

  nextId(): string {
    return `pty-${pidThatOutlivesThisRun().toString(36)}-${this.runPart}-${++this.counter}`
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
        key === A_PLAIN_SHELL_ENV ||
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
        key === KOLOFT_PID_FILE_ENV ||
        key === OWNING_TAB_ENV ||
        key === 'ANT_ACCOUNT' ||
        (BROWSER_TAB_ENV as readonly string[]).includes(key)
      ) {
        delete env[key]
      }
    }
    const refusesAgents = args.kind === 'shell'
    if (refusesAgents) env[A_PLAIN_SHELL_ENV] = '1'
    if (args.util && args.ownerTabId && this.ptys.has(args.ownerTabId))
      env[OWNING_TAB_ENV] = args.ownerTabId
    if (this.regDir && !refusesAgents) env.KOLOFT_SESSION_DIR = this.regDir
    if (this.openDir) env.KOLOFT_OPEN_DIR = this.openDir
    if (this.pickDir) env.KOLOFT_PICK_DIR = this.pickDir
    if (this.cdpDir && !refusesAgents) env.KOLOFT_CDP_DIR = this.cdpDir
    if (this.agentDir && args.koloftShim) env.KOLOFT_AGENT_DIR = this.agentDir
    if (process.env.KOLOFT_TEST_BACKGROUND !== '1') delete env.KOLOFT_KEYCHAIN_FILE
    const koloftPidFile = this.terminals.holderFile()
    if (koloftPidFile) env[KOLOFT_PID_FILE_ENV] = koloftPidFile
    env[TAB_PASS_ENV] = passOf(id)
    const hookSettings =
      typeof args.koloftShim === 'object' ? args.koloftShim.hookSettings(id) : undefined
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
    const followsThisMac = args.util === true && !args.utilMachine
    const mayOutlive =
      args.outlivesKoloft?.(id) ??
      (followsThisMac && args.ownerTabId
        ? { restsWhen: 'it-runs-nothing' as const, agentFacts: undefined }
        : undefined)
    const outlives = this.endsWithKoloft(id) ? undefined : mayOutlive
    const about: Omit<PtyHandle, 'proc'> = {
      id,
      kind: args.kind,
      cwd: args.shownCwd ?? args.cwd,
      alive: true,
      util: args.util === true,
      resumeSessionId: args.resumeSessionId,
      ownerTabId: args.ownerTabId,
      resized: args.resized,
      startedAt: Date.now(),
      remoteHost: args.remoteHost,
      utilMachine: args.utilMachine,
      outlivesKoloft: !!outlives,
      waitsToTypeItsLaunch: !!(args.setupCommand || args.launchCommand),
      agentFacts: outlives?.agentFacts
    }
    const proc = this.terminals.open({
      file,
      args: fileArgs,
      cols: args.cols ?? screen?.cols ?? 80,
      rows: args.rows ?? screen?.rows ?? 24,
      cwd: args.cwd,
      env,
      namesItsProgram: followsThisMac,
      ...(outlives && {
        outlivesKoloft: { tabId: id, restsWhen: outlives.restsWhen, note: noteOf(about) }
      })
    })

    const handle: PtyHandle = { ...about, proc }
    this.ptys.set(id, handle)
    this.emit('opened', handle)

    const sourcedFiles: string[] = []
    const shortEnoughToType = (command: string): string => {
      if (Buffer.byteLength(command) <= LONGEST_LINE_A_BUSY_TTY_KEEPS) return command
      const file = path.join(os.tmpdir(), `koloft-${id}-${sourcedFiles.length}.sh`)
      fs.writeFileSync(file, command + '\n', { mode: 0o600 })
      sourcedFiles.push(file)
      return `. ${shq(file)}`
    }
    let toType: string
    let reconnects: boolean | undefined
    try {
      const launchCommand =
        typeof args.launchCommand === 'function' ? args.launchCommand(id) : args.launchCommand
      reconnects = launchCommand?.includes(RECONNECT_NOTICE)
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
      proc.write(text)
      if (!handle.waitsToTypeItsLaunch) return
      handle.waitsToTypeItsLaunch = false
      this.noteAgain(handle)
    }, toType)
    this.linesToType.set(handle, lines)
    this.launchLineOf.set(handle, toType)

    this.follow(handle, lines, args.banner, reconnects)
    proc.onExit(() => {
      for (const file of sourcedFiles) fs.rm(file, { force: true }, () => {})
    })
    return handle
  }

  // ADR-0062
  takeBack({ terminal, note, program }: TerminalBack): PtyHandle | undefined {
    const { pass, ...noted } = JSON.parse(note) as NotedHandle & { pass: string }
    if (noted.waitsToTypeItsLaunch) return void terminal.hangUp()
    takeBackPass(noted.id, pass)
    const handle: PtyHandle = { ...noted, proc: terminal, alive: true, outlivesKoloft: true }
    this.ptys.set(handle.id, handle)
    this.follow(handle)
    if (program) this.noticeTitle(handle, program)
    return handle
  }

  noteAgentFacts(id: string, facts: unknown): void {
    const handle = this.ptys.get(id)
    if (!handle?.outlivesKoloft || isDeepStrictEqual(facts, handle.agentFacts)) return
    handle.agentFacts = facts
    this.noteAgain(handle)
  }

  listenFor(id: string, listening: Listening): void {
    const handle = this.ptys.get(id)
    if (handle?.outlivesKoloft && handle.alive) handle.proc.listenFor(listening)
  }

  private noteAgain(handle: PtyHandle): void {
    if (handle.outlivesKoloft && handle.alive) handle.proc.noteIs(noteOf(handle))
  }

  private follow(
    handle: PtyHandle,
    lines?: LinesToType,
    firstLine?: string,
    reconnects?: boolean
  ): void {
    const { id, proc } = handle
    const cwdParser = handle.util && !handle.utilMachine ? new OscCwdParser() : undefined
    let banner = firstLine ? `${firstLine}\r\n` : ''
    const show = (output: string): void => {
      const data = banner + output
      banner = ''
      lines?.shellSaid(data)
      this.keepFirstOutput(handle, data)
      this.emit('data', { id, data })
      const cwd = cwdParser?.push(data)
      if (cwd) this.noticeCwd(handle, cwd)
    }
    const toMachine = reconnects
      ? new TypedIntoADyingLine(() => this.screenOf(id), show)
      : undefined
    if (toMachine) this.linesToMachines.set(handle, toMachine)
    proc.onData((output) => (toMachine ? toMachine.said(output) : show(output)))
    proc.onExit(({ exitCode, signal, hostStopped }) => {
      const outOfSight = !!toMachine?.endedOutOfSight
      toMachine?.ended()
      handle.alive = false
      this.wakeReady(id)
      const agentMayLiveOn =
        !!handle.remoteHost && exitCode === LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT
      this.emit('exit', {
        id,
        exitCode: agentMayLiveOn ? 0 : exitCode,
        signal,
        hostStopped,
        endedOutOfSight: agentMayLiveOn || outOfSight,
        endedByKoloft: this.ptys.get(id) !== handle
      })
    })
    proc.onProgram((name) => this.noticeTitle(handle, name))
  }

  shellOnMachineSaid(machine: string, id: string, reported: string, cwd: string): void {
    const handle = this.ptys.get(id)
    if (!handle?.alive || handle.utilMachine !== machine) return
    this.noticeTitle(handle, reported)
    if (cwd.startsWith('/')) this.noticeCwd(handle, formatRemoteKey(machine, cwd))
  }

  private noticeTitle(handle: PtyHandle, reported: string): void {
    const name = foregroundName(reported)
    if (name === null || name === handle.title) return
    handle.title = name
    this.emit('process-title', { id: handle.id, name })
  }

  private noticeCwd(handle: PtyHandle, cwd: string): void {
    if (cwd === handle.cwd) return
    handle.cwd = cwd
    this.noteAgain(handle)
    this.emit('cwd', { id: handle.id, cwd })
  }

  write(id: string, data: string): void {
    const handle = this.ptys.get(id)
    if (!handle) return
    if (pressesAKey(data)) this.keysPressedAt.set(handle, Date.now())
    this.linesToMachines.get(handle)?.typed(data)
    if (!this.linesToType.get(handle)?.held(data)) handle.proc.write(data)
    if (withoutMouseAndFocusReports(data)) this.emit('typed', id)
  }

  keysPressedSince(id: string, at: number): boolean {
    const handle = this.ptys.get(id)
    return !!handle && (this.keysPressedAt.get(handle) ?? 0) >= at
  }

  showWhatIsHeldBack(id: string): void {
    const handle = this.ptys.get(id)
    if (handle) this.linesToMachines.get(handle)?.showWhatIsHeldBack()
  }

  async screenSinceItsLaunch(id: string): Promise<string[] | undefined> {
    const handle = this.ptys.get(id)
    const typed = handle && this.launchLineOf.get(handle)
    if (!handle || typed === undefined) return undefined
    const launchLine = typed.trim().split('\r').at(-1) ?? ''
    const screen = await this.unwrappedScreenOf(id)
    if (this.linesToMachines.get(handle)?.listed) return undefined
    const said = screen && (linesBelow(launchLine, screen) ?? screen)
    if (handle.alive || said?.some((line) => line.trim())) return said
    const printed = stripVTControlCharacters(this.firstOutput.get(handle) ?? '')
    return linesBelow(launchLine, printed.split(/[\r\n]+/)) ?? said
  }

  private keepFirstOutput(handle: PtyHandle, data: string): void {
    const kept = this.firstOutput.get(handle) ?? ''
    const free = FIRST_OUTPUT_KEPT_FOR_AN_EXIT_BEFORE_THE_WINDOW_DREW_THE_TAB - kept.length
    if (free > 0) this.firstOutput.set(handle, kept + data.slice(0, free))
  }

  screenListsWhatWasTyped(id: string): boolean {
    const handle = this.ptys.get(id)
    return !!handle && !!this.linesToMachines.get(handle)?.listed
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
    if (h?.alive) h.proc.pause()
  }

  resume(id: string): void {
    const h = this.ptys.get(id)
    if (h?.alive) h.proc.resume()
  }

  resize(id: string, cols: number, rows: number): void {
    const h = this.ptys.get(id)
    if (h && h.alive && cols > 0 && rows > 0) {
      h.proc.resize(cols, rows)
      h.resized?.(id, cols, rows)
    }
  }

  kill(id: string): void {
    const h = this.ptys.get(id)
    if (h) {
      h.proc.hangUp()
      this.forget(id)
    }
  }

  private forget(id: string): void {
    this.ptys.delete(id)
    dropPass(id)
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
    if (!h) return
    h.resumeSessionId = undefined
    this.noteAgain(h)
  }

  moveOwner(oldOwnerTabId: string, newOwnerTabId: string): void {
    for (const h of this.list()) {
      if (h.ownerTabId !== oldOwnerTabId) continue
      h.ownerTabId = newOwnerTabId
      this.noteAgain(h)
    }
  }

  reapDead(): void {
    for (const h of this.list()) if (!h.alive) this.forget(h.id)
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
  return owner !== null && !isThisKolofts(owner) && alive(owner)
}
