import { spawn, spawnSync } from 'child_process'
import { constants } from 'os'
import { EventEmitter } from 'events'
import type { Duplex } from 'stream'
import { aboveItsTools } from '../agentLift'
import {
  HANGUP_GRACE_MS,
  KOLOFTS_FD,
  readFrames,
  SAID,
  said,
  throwingOnlyLater,
  told,
  type FromHost,
  type TerminalEnd,
  type TerminalToOpen,
  type ToHost
} from './wire'

export interface Terminal {
  readonly pid: number | undefined
  readonly cols: number
  readonly rows: number
  onData(then: (text: string) => void): void
  onProgram(then: (name: string) => void): void
  onExit(then: (end: TerminalEnd) => void): void
  write(text: string): void
  resize(cols: number, rows: number): void
  pause(): void
  resume(): void
  hangUp(): void
}

export interface Terminals {
  open(terminal: TerminalToOpen): Terminal
}

export interface RunningHost {
  pid: number | undefined
  link: Duplex
  isToldToEnd?: boolean
}

const PATH_OF_THE_SYSTEMS_OWN_TOOLS = '/usr/bin:/bin:/usr/sbin:/sbin'
const HUNG_UP: TerminalEnd = { exitCode: 0, signal: constants.signals.SIGHUP }

export function startTerminalHost(
  node: string,
  program: string,
  wentWrong: (what: string) => void
): RunningHost {
  // ADR-0042
  const [file, ...args] = aboveItsTools([node, program])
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
    { cols, rows }: TerminalToOpen,
    private readonly type: (text: string) => void,
    private readonly tell: (message: ToHost) => void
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

  onExit(then: (end: TerminalEnd) => void): void {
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

  opened(pid: number): void {
    this.pid = pid
  }

  said(text: string): void {
    this.heard.emit('data', text)
  }

  runs(name: string): void {
    this.heard.emit('program', name)
  }

  ended(end: TerminalEnd): void {
    this.heard.emit('exit', end)
  }
}

const HOST_ENDS_WITHIN_MS = HANGUP_GRACE_MS + 5000
const HOST_IS_GONE = '\r\nKoloft’s terminal host stopped, and this terminal ended with it.\r\n'
const WAIT_UNTIL_IT_HAS_ENDED =
  'while s=$(ps -o stat= -p "$1"); do case $s in Z*) exit;; esac; sleep 0.05; done'

// ADR-0061
export class TerminalHost implements Terminals {
  private host: RunningHost | undefined
  private readonly running = new Map<number, HostedTerminal>()
  private count = 0

  constructor(private readonly startHost: () => RunningHost) {}

  get pid(): number | undefined {
    return this.host?.pid
  }

  start(): RunningHost {
    if (this.host) return this.host
    const host = this.startHost()
    this.host = host
    host.link.on(
      'data',
      readFrames((kind, id, body) => this.heard(kind, id, body))
    )
    host.link.on('error', () => {})
    host.link.on('close', () => {
      if (this.host !== host) return
      this.host = undefined
      const hungUp = [...this.running.values()]
      this.running.clear()
      for (const terminal of hungUp) {
        throwingOnlyLater(() => terminal.said(HOST_IS_GONE))
        throwingOnlyLater(() => terminal.ended(HUNG_UP))
      }
    })
    return host
  }

  open(o: TerminalToOpen): Terminal {
    const { link } = this.start()
    const id = ++this.count
    const send = (bytes: Buffer): void => {
      if (!link.destroyed) link.write(bytes)
    }
    const terminal = new HostedTerminal(
      o,
      (text) => send(said(id, text)),
      (message) => send(told(id, message))
    )
    this.running.set(id, terminal)
    send(told(id, { open: o }))
    return terminal
  }

  // PLATFORM§41
  endAllAndWait(): void {
    const host = this.host
    if (!host) return
    this.host = undefined
    host.isToldToEnd = true
    host.link.destroy()
    if (host.pid !== undefined)
      spawnSync('/bin/sh', ['-c', WAIT_UNTIL_IT_HAS_ENDED, 'sh', String(host.pid)], {
        timeout: HOST_ENDS_WITHIN_MS,
        stdio: 'ignore'
      })
  }

  private heard(kind: number, id: number, body: string): void {
    const terminal = this.running.get(id)
    if (kind === SAID) return terminal?.said(body)
    const message = JSON.parse(body) as FromHost
    if ('opened' in message) terminal?.opened(message.opened.pid)
    else if ('program' in message) terminal?.runs(message.program)
    else {
      this.running.delete(id)
      terminal?.ended(message.ended)
    }
  }
}
