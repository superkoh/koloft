import { spawn, spawnSync } from 'child_process'
import fs from 'fs'
import net from 'net'
import { constants } from 'os'
import path from 'path'
import { setTimeout as sleep } from 'timers/promises'
import { connect } from 'tls'
import { EventEmitter } from 'events'
import type { Duplex } from 'stream'
import { aboveItsTools } from '../agentLift'
import { pidAlive } from '../leftovers'
import { descendants, processTableNow, sharedProcessTable, type ProcessRow } from '../processTable'
import { inFolder } from './inFolder'
import { removeItsFiles } from './itsFiles'
import {
  BOTH_ENDS_PROVE_THE_KEY,
  HANGUP_GRACE_MS,
  holderFileOf,
  KOLOFTS_FD,
  readFrames,
  SAID,
  said,
  socketOf,
  stoppedAtRestFileOf,
  STOPPED_BY_MACOS,
  THE_HOST_ITSELF,
  throwingOnlyLater,
  told,
  type FromHost,
  type HeldTerminal,
  type Listening,
  type TerminalEnd,
  type TerminalToOpen,
  type ToHost
} from './wire'

export interface TerminalEndHere extends TerminalEnd {
  hostStopped?: true
}

export interface Terminal {
  readonly pid: number | undefined
  readonly cols: number
  readonly rows: number
  onData(then: (text: string) => void): void
  onProgram(then: (name: string) => void): void
  onExit(then: (end: TerminalEndHere) => void): void
  write(text: string): void
  resize(cols: number, rows: number): void
  pause(): void
  resume(): void
  hangUp(): void
  noteIs(note: string): void
  listenFor(listening: Listening): void
  browserControlPort(): number | undefined
}

export interface Terminals {
  holderFile(): string | undefined
  open(terminal: TerminalToOpen): Terminal
}

export interface RunningHost {
  pid: number | undefined
  link: Duplex
  isToldToEnd?: boolean
}

export interface StoppedWithoutKoloft {
  byMacos: boolean
  atRest: string[]
}

export interface TerminalBack extends HeldTerminal {
  terminal: Terminal
}

const PATH_OF_THE_SYSTEMS_OWN_TOOLS = '/usr/bin:/bin:/usr/sbin:/sbin'
const HUNG_UP: TerminalEndHere = {
  exitCode: 0,
  signal: constants.signals.SIGHUP,
  hostStopped: true
}

export function startTerminalHost(
  node: string,
  program: string,
  folder: string,
  wentWrong: (what: string) => void
): RunningHost {
  // ADR-0042 ADR-0062 PLATFORM§95
  const [file, ...args] = aboveItsTools([node, '--disable-sigusr1', program, folder])
  const child = spawn(file, args, {
    cwd: '/',
    env: { PATH: PATH_OF_THE_SYSTEMS_OWN_TOOLS },
    detached: true,
    stdio: ['ignore', 'ignore', 'inherit', 'pipe']
  })
  const host: RunningHost = { pid: child.pid, link: child.stdio[KOLOFTS_FD] as Duplex }
  child.on('error', (error) => wentWrong(`did not start: ${error.message}`))
  child.on('exit', (code, signal) => {
    if (host.isToldToEnd) return
    if (signal) wentWrong(`was killed by ${signal}`)
    else if (code) wentWrong(`ended with exit code ${code}`)
  })
  child.unref()
  return host
}

export class HostedTerminal implements Terminal {
  pid: number | undefined
  cols: number
  rows: number
  private readonly heard = new EventEmitter()

  constructor(
    { cols, rows }: Pick<TerminalToOpen, 'cols' | 'rows'>,
    private readonly type: (text: string) => void,
    private readonly tell: (message: ToHost) => void,
    readonly browserControlPort: () => number | undefined
  ) {
    this.cols = cols
    this.rows = rows
  }

  onData(then: (text: string) => void): void {
    this.heard.on('data', then)
  }

  onProgram(then: (name: string) => void): void {
    this.heard.on('program', then)
  }

  onExit(then: (end: TerminalEndHere) => void): void {
    this.heard.on('exit', then)
  }

  write(text: string): void {
    this.type(text)
  }

  resize(cols: number, rows: number): void {
    this.cols = cols
    this.rows = rows
    this.tell({ size: { cols, rows } })
  }

  pause(): void {
    this.tell({ flows: false })
  }

  resume(): void {
    this.tell({ flows: true })
  }

  hangUp(): void {
    this.tell({ hangUp: true })
  }

  noteIs(note: string): void {
    this.tell({ note })
  }

  listenFor(listening: Listening): void {
    this.tell({ listen: listening })
  }

  opened(pid: number): void {
    this.pid = pid
  }

  said(text: string): void {
    this.heard.emit('data', text)
  }

  runs(name: string): void {
    this.heard.emit('program', name)
  }

  ended(end: TerminalEndHere): void {
    this.heard.emit('exit', end)
  }
}

const HOST_ENDS_WITHIN_MS = HANGUP_GRACE_MS + 5000
const HOST_IS_GONE = '\r\nKoloft’s terminal host stopped, and this terminal ended with it.\r\n'
const WAIT_UNTIL_THEY_HAVE_ENDED =
  'for p; do while s=$(ps -o stat= -p "$p"); do case $s in Z*) break;; esac; sleep 0.05; done; done'

const AN_ANSWERING_HOST_TAKES_AT_MOST_MS = 10_000
const A_JUST_INSTALLED_HOST_STARTS_WITHIN_MS = 5_000
const A_HOSTS_SOCKET = /^(\d+)\.sock$/
const A_TAB_STOPPED_AT_REST = /^(.+)\.rested$/

class HostLink {
  private readonly running = new Map<number, HostedTerminal>()
  private count = 0
  private portNamedOrGone!: () => void
  private readonly namesItsPort = new Promise<void>((now) => (this.portNamedOrGone = now))
  private waitedForPort?: Promise<void>
  port: number | undefined

  constructor(
    readonly host: RunningHost,
    private readonly closed: () => void,
    private readonly browserControlMoved: () => void
  ) {
    host.link.on('error', () => {})
    host.link.on('close', () => {
      closed()
      this.portNamedOrGone()
      this.endWhatRan()
    })
  }

  waitForPort(): Promise<void> {
    return (this.waitedForPort ??= Promise.race([
      this.namesItsPort,
      sleep(A_JUST_INSTALLED_HOST_STARTS_WITHIN_MS, undefined, { ref: false })
    ]))
  }

  tell(id: number, message: ToHost): void {
    this.send(told(id, message))
  }

  open(o: TerminalToOpen): Terminal {
    const id = ++this.count
    const terminal = this.terminal(id, o)
    this.tell(id, { open: o })
    return terminal
  }

  back(held: HeldTerminal): TerminalBack {
    const terminal = this.terminal(held.id, held)
    terminal.opened(held.pid)
    return { ...held, terminal }
  }

  letGo(): void {
    this.running.clear()
    this.host.link.end()
  }

  forgetWhatRan(): void {
    this.running.clear()
  }

  private endWhatRan(): void {
    const hungUp = [...this.running.values()]
    this.running.clear()
    for (const terminal of hungUp) {
      throwingOnlyLater(() => terminal.said(HOST_IS_GONE))
      throwingOnlyLater(() => terminal.ended(HUNG_UP))
    }
  }

  private terminal(id: number, size: { cols: number; rows: number }): HostedTerminal {
    const terminal = new HostedTerminal(
      size,
      (text) => this.send(said(id, text)),
      (message) => this.tell(id, message),
      () => this.port
    )
    this.running.set(id, terminal)
    return terminal
  }

  private send(bytes: Buffer): void {
    const { link } = this.host
    if (!link.destroyed && link.writable) link.write(bytes)
  }

  heard(kind: number, id: number, body: string): void {
    const terminal = this.running.get(id)
    if (kind === SAID) return terminal?.said(body)
    const message = JSON.parse(body) as FromHost
    if ('opened' in message) terminal?.opened(message.opened.pid)
    else if ('program' in message) terminal?.runs(message.program)
    else if ('browserControlThrough' in message) {
      this.port = message.browserControlThrough
      this.portNamedOrGone()
      this.browserControlMoved()
    } else if ('ended' in message) {
      this.running.delete(id)
      terminal?.ended(message.ended)
    }
  }
}

// ADR-0061 ADR-0062
export class TerminalHost implements Terminals {
  private own: HostLink | undefined
  private readonly links = new Set<HostLink>()
  private relayPort: number | null = null
  private keepsAwake = false
  private settling: { folder: string; stopsWhatRestsForMs: number } | undefined
  private key: string | undefined

  constructor(
    private readonly startHost: () => RunningHost,
    private readonly browserControlMoved: () => void
  ) {}

  get pid(): number | undefined {
    return this.own?.host.pid
  }

  get pids(): number[] {
    return [...this.links].flatMap(({ host }) => host.pid ?? [])
  }

  get browserControlPort(): number | undefined {
    return this.own?.port
  }

  // ADR-0008
  async browserControlPortNamed(): Promise<void> {
    if (this.relayPort !== null) await this.startOwn().waitForPort()
  }

  get keepsTerminals(): boolean {
    return this.key !== undefined
  }

  start(): number | undefined {
    return this.startOwn().host.pid
  }

  settleIn(folder: string, stopsWhatRestsForMs: number): void {
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    fs.chmodSync(folder, 0o700)
    this.settling = { folder, stopsWhatRestsForMs }
  }

  adoptableWith(key: string): void {
    this.key = key
    this.own?.tell(THE_HOST_ITSELF, { adoptableWith: { key } })
  }

  holderFile(): string | undefined {
    return this.settling && this.pid !== undefined
      ? path.join(this.settling.folder, holderFileOf(this.pid))
      : undefined
  }

  open(o: TerminalToOpen): Terminal {
    return this.startOwn().open(o)
  }

  browserControlOn(relayPort: number | null): void {
    this.relayPort = relayPort
    for (const link of this.links) link.tell(THE_HOST_ITSELF, { browserControlOn: relayPort })
  }

  keepsTheMacAwake(on: boolean): void {
    this.keepsAwake = on
    for (const link of this.links) link.tell(THE_HOST_ITSELF, { keepsTheMacAwake: on })
  }

  get anotherIsLeft(): boolean {
    return !!this.settling && this.leftIn(this.settling.folder).some(pidAlive)
  }

  private leftIn(folder: string): number[] {
    return fs
      .readdirSync(folder)
      .flatMap((name) => Number(A_HOSTS_SOCKET.exec(name)?.[1]) || [])
      .filter((pid) => pid !== this.pid)
  }

  async takeBack(each: (back: TerminalBack) => void): Promise<StoppedWithoutKoloft> {
    if (!this.settling) return { byMacos: false, atRest: [] }
    const { folder } = this.settling
    const byMacos = fs.existsSync(path.join(folder, STOPPED_BY_MACOS))
    const { key } = this
    await Promise.all(
      this.leftIn(folder).map(async (pid) => {
        if (pidAlive(pid)) {
          if (!key || (await this.meet(folder, key, pid, each))) return
          if (heldByAnotherLiveKoloft(folder, pid)) return
          if (!(await endTheHostAndItsTerminals(folder, pid))) return
        }
        removeItsFiles(folder, pid)
      })
    )
    this.nothingWasStoppedByMacos()
    const atRest = fs
      .readdirSync(folder)
      .flatMap((name) => A_TAB_STOPPED_AT_REST.exec(name)?.[1] ?? [])
    for (const tabId of atRest) fs.rmSync(path.join(folder, stoppedAtRestFileOf(tabId)))
    return { byMacos, atRest }
  }

  private nothingWasStoppedByMacos(): void {
    if (this.settling) fs.rmSync(path.join(this.settling.folder, STOPPED_BY_MACOS), { force: true })
  }

  leaveRunning(): void {
    this.own = undefined
    for (const link of this.links) link.letGo()
    this.links.clear()
  }

  // PLATFORM§41
  endAllAndWait({ andThoseNotBackYet = false } = {}): void {
    const pids = [...this.pids, ...(andThoseNotBackYet ? this.notBackYet() : [])]
    this.own = undefined
    for (const link of this.links) {
      link.host.isToldToEnd = true
      link.forgetWhatRan()
    }
    for (const pid of pids)
      try {
        process.kill(pid, 'SIGTERM')
      } catch {}
    for (const link of this.links) link.host.link.destroy()
    this.links.clear()
    if (pids.length)
      spawnSync('/bin/sh', ['-c', WAIT_UNTIL_THEY_HAVE_ENDED, 'sh', ...pids.map(String)], {
        timeout: HOST_ENDS_WITHIN_MS,
        stdio: 'ignore'
      })
    this.nothingWasStoppedByMacos()
  }

  private notBackYet(): number[] {
    if (!this.settling) return []
    const { folder } = this.settling
    const back = this.pids
    const left = this.leftIn(folder).filter(
      (pid) => !back.includes(pid) && pidAlive(pid) && !heldByAnotherLiveKoloft(folder, pid)
    )
    const running = left.length ? processTableNow() : null
    return left.filter((pid) => isTheHostOf(folder, running?.byPid.get(pid)))
  }

  private startOwn(): HostLink {
    if (this.own) return this.own
    const link = this.follow(this.startHost())
    link.host.link.on(
      'data',
      readFrames((kind, id, body) => link.heard(kind, id, body))
    )
    this.own = link
    this.settle(link)
    if (this.key) link.tell(THE_HOST_ITSELF, { adoptableWith: { key: this.key } })
    return link
  }

  private settle(link: HostLink): void {
    if (this.settling)
      link.tell(THE_HOST_ITSELF, { settle: { ...this.settling, koloftPid: process.pid } })
  }

  private follow(host: RunningHost): HostLink {
    const link = new HostLink(
      host,
      () => {
        this.links.delete(link)
        if (this.own === link) this.own = undefined
      },
      this.browserControlMoved
    )
    this.links.add(link)
    link.tell(THE_HOST_ITSELF, { browserControlOn: this.relayPort })
    link.tell(THE_HOST_ITSELF, { keepsTheMacAwake: this.keepsAwake })
    return link
  }

  private meet(
    folder: string,
    key: string,
    pid: number,
    each: (back: TerminalBack) => void
  ): Promise<boolean> {
    return new Promise((resolve) => {
      const raw = inFolder(folder, () => net.connect(socketOf(pid)))
      const socket = connect({
        ...BOTH_ENDS_PROVE_THE_KEY,
        socket: raw,
        checkServerIdentity: () => undefined,
        pskCallback: () => ({ psk: Buffer.from(key, 'hex'), identity: 'koloft' })
      })
      let link: HostLink | undefined
      const done = (met: boolean): void => {
        clearTimeout(tooLate)
        if (!met) raw.destroy()
        resolve(met)
      }
      const tooLate = setTimeout(() => done(false), AN_ANSWERING_HOST_TAKES_AT_MOST_MS)
      const lost = (): void => done(false)
      for (const end of [raw, socket]) end.on('error', lost)
      socket.on('close', lost)
      socket.on('secureConnect', () =>
        socket.write(told(THE_HOST_ITSELF, { takeBackBy: { koloftPid: process.pid } }))
      )
      socket.on(
        'data',
        readFrames((kind, id, body) => {
          if (link) return link.heard(kind, id, body)
          const message = JSON.parse(body) as FromHost
          if (!('holds' in message)) return
          link = this.follow({ pid: message.hostPid, link: socket })
          for (const held of message.holds) each(link.back(held))
          done(true)
        })
      )
    })
  }
}

function heldByAnotherLiveKoloft(folder: string, hostPid: number): boolean {
  try {
    const holder = Number(fs.readFileSync(path.join(folder, holderFileOf(hostPid)), 'utf8'))
    return holder !== process.pid && pidAlive(holder)
  } catch {
    return false
  }
}

const isTheHostOf = (folder: string, program: ProcessRow | undefined): boolean =>
  !!program?.command.endsWith(` ${folder}`)

async function endTheHostAndItsTerminals(folder: string, pid: number): Promise<boolean> {
  const running = await sharedProcessTable.fresh()
  if (!running) return false
  if (!isTheHostOf(folder, running.byPid.get(pid))) return true
  const itsPrograms = descendants(running, pid).filter((program) => program !== pid)
  const kill = (program: number): void => {
    try {
      process.kill(program, 'SIGKILL')
    } catch {}
  }
  kill(pid)
  const deadline = Date.now() + HANGUP_GRACE_MS
  while (itsPrograms.some(pidAlive) && Date.now() < deadline) await sleep(50)
  itsPrograms.forEach(kill)
  return true
}
