import { record } from '@core/unknownValue'
import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'child_process'
import { createHash, randomBytes, randomUUID } from 'crypto'
import { once } from 'events'
import fs from 'fs/promises'
import { sleep } from '@core/sleep'
import http from 'http'
import os from 'os'
import path from 'path'
import type { Duplex } from 'stream'
import { stripVTControlCharacters } from 'util'
import WebSocket, { WebSocketServer } from 'ws'
import { BROWSER_TAB_ENV } from '@shared/browserTabEnv'
import { SHORT_TMP_DIR, ownedByThisRun, pidAlive } from '../../../main/leftovers'
import { answerStreamOf, markEndedByKoloft } from '../../../main/remote/ssh'
import { sharedProcessTable, type ProcessRow } from '../../../main/processTable'
import { envMs } from '@core/agent/sessionRuntime'
import { misleadsWhatStartsInsideAnAgentsSession } from '@core/agent/registry'

export type CodexFrame = Record<string, unknown>

export interface CodexProcessOptions {
  binary: string
  cwd: string
  env?: NodeJS.ProcessEnv
  sessionEnv?: Record<string, string>
  configOverrides?: readonly string[]
  args?: string[]
  started?: (child: ChildProcessWithoutNullStreams) => void
  startsAgainAfter?: (error: unknown) => boolean
  timeoutMs?: number
  maxFrameBytes?: number
}

export interface CodexUpstream {
  readonly ready: Promise<void>
  readonly limit: number
  write(raw: string | Buffer): void
  stop(): Promise<void>
  newScreen?(): void
}

class CodexServerExited extends Error {
  constructor(
    message: string,
    readonly code?: number | null
  ) {
    super(message)
  }
}

export const exitedWith = (error: unknown, code: number): boolean =>
  error instanceof CodexServerExited && error.code === code

export class CodexRefused extends Error {}

export type TurnOfAReplacedServer = 'none' | 'cut off' | 'may have ended'

export type CodexUpstreamFactory = (
  frame: (read: ReadFrame) => void,
  failure: (error: Error) => void,
  serverReplaced: (itsTurn: TurnOfAReplacedServer) => void
) => CodexUpstream

export interface KeptServer {
  relayDir: string
  server: ListeningServerFacts
}

export type BeforeAThreadOpens = (
  method: string,
  params: Record<string, unknown>
) => Promise<Record<string, unknown>>

export interface CodexTransportOptions extends CodexProcessOptions {
  upstream?: CodexUpstreamFactory
  beforeAThreadOpens?: BeforeAThreadOpens
  outlivesKoloft?: true | KeptServer
  skillRoots?: string[]
  onFrame(direction: 'client' | 'server', frame: CodexFrame): void
  holdBack?(read: ReadFrame, forTheScreen: Buffer): boolean
  takeHeldFrames?(): Buffer[]
  observes?(direction: 'client' | 'server', head: CodexFrameHead): boolean
  onScreen?(): void
  onDisconnect?(): void
  onServerReplaced?(itsTurn: TurnOfAReplacedServer): void
  onError?(error: Error): void
}

const DEFAULT_TIMEOUT = 15_000
export const MOST_APP_SERVER_REPLACEMENTS_PER_TAB = 3
// CODEX§1
const LARGEST_CODEX_REPLY_MEASURED_BYTES = 24_187_552
const ROOM_FOR_THE_PLUGIN_LIST_TO_GROW = 5
export const DEFAULT_MAX_FRAME =
  ROOM_FOR_THE_PLUGIN_LIST_TO_GROW * LARGEST_CODEX_REPLY_MEASURED_BYTES
export const TUI_STALLED_AFTER_MS = 30_000

// CODEX§10
export function codexEnvironment(overrides?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...process.env, ...overrides }
  const runtime = new Set(['TERM_SESSION_ID', 'ANT_ACCOUNT', ...BROWSER_TAB_ENV])
  for (const key of Object.keys(env)) {
    if (
      runtime.has(key) ||
      misleadsWhatStartsInsideAnAgentsSession(key) ||
      key.startsWith('KOLOFT_')
    )
      delete env[key]
  }
  return env
}

export interface CodexFrameHead {
  method?: string
  replyTo?: string | number
}

export interface ReadFrame {
  raw: Buffer
  head: CodexFrameHead
  parse(): CodexFrame
}

const NEWLINE = 0x0a
const HEAD_PEEK_BYTES = 256
// CODEX§1
const FRAME_HEAD =
  /^\{(?:"method":"([^"\\]*)"|"id":(?:(\d+)|"([^"\\]*)"),(?:"method":"([^"\\]*)"|"(?:result|error)"))/

function parseFrame(text: string): CodexFrame {
  const frame: unknown = JSON.parse(text)
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) {
    throw new Error('Codex sent a non-object protocol frame')
  }
  return frame as CodexFrame
}

export function readFrame(line: Buffer): ReadFrame | undefined {
  let parsed: CodexFrame | undefined
  const parse = (): CodexFrame => (parsed ??= parseFrame(line.toString()))
  const m = FRAME_HEAD.exec(line.toString('utf8', 0, HEAD_PEEK_BYTES))
  if (m) {
    const method = m[1] ?? m[4]
    return {
      raw: line,
      head: method !== undefined ? { method } : { replyTo: m[2] !== undefined ? +m[2] : m[3] },
      parse
    }
  }
  const text = line.toString()
  if (!text.trim()) return undefined
  parsed = parseFrame(text)
  return { raw: line, head: headOf(parsed), parse }
}

// CODEX§20
function questionThatWaitsForTheOwner({ raw, head, parse }: ReadFrame): Buffer {
  if (head.method !== 'item/tool/requestUserInput') return raw
  const frame = parse()
  const params = frame.params as Record<string, unknown> | undefined
  if (!params || (params.isBlocking === true && params.autoResolutionMs == null)) return raw
  return Buffer.from(
    JSON.stringify({ ...frame, params: { ...params, isBlocking: true, autoResolutionMs: null } })
  )
}

function headOf({ id, method }: Record<string, unknown>): CodexFrameHead {
  if (typeof method === 'string') return { method }
  return typeof id === 'string' || typeof id === 'number' ? { replyTo: id } : {}
}

const SIGTERM_GRACE_MS = 1200
const SIGKILL_GRACE_MS = 2000
const LAST_STOP_ROUND = 2

function outsideGroup(root: number, owned: ProcessRow[]): number[] {
  return owned.filter((row) => row.pgid !== root).map((row) => row.pid)
}

const processObservers = new Set<(rows: ProcessRow[]) => void>()
let processSampling = false
// CODEX§5
const PROCESS_SAMPLE_MS = envMs('KOLOFT_CODEX_PROCESS_SAMPLE_MS', 5000)

function watchProcesses(observer: (rows: ProcessRow[]) => void): () => void {
  processObservers.add(observer)
  if (!processSampling) {
    processSampling = true
    const sample = async (): Promise<void> => {
      const watchingWhenTheLookBegan = [...processObservers]
      const table = await sharedProcessTable.eachRound(PROCESS_SAMPLE_MS)
      if (table)
        for (const receive of watchingWhenTheLookBegan)
          if (processObservers.has(receive)) receive(table.rows)
      if (processObservers.size)
        setTimeout(() => {
          void sample()
        }, PROCESS_SAMPLE_MS).unref()
      else processSampling = false
    }
    void sample()
  }
  return () => {
    processObservers.delete(observer)
  }
}

function signal(pid: number, value: NodeJS.Signals): void {
  try {
    process.kill(pid, value)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
  }
}

// PLATFORM§91
function groupHasOneToSignal(group: number): boolean {
  try {
    process.kill(-group, 0)
    return true
  } catch {
    return false
  }
}

export type OwnedProcesses = [pid: number, started: string][]

class OwnedTree {
  readonly owned: Map<number, string>
  private unwatch?: () => void

  constructor(
    readonly root: number,
    private exited: () => boolean,
    owned: OwnedProcesses = [],
    private sampled: (rows: ProcessRow[]) => void = () => {},
    private takesItsGroup = true
  ) {
    this.owned = new Map(owned)
  }

  watch(): void {
    this.unwatch?.()
    this.unwatch = watchProcesses((rows) => {
      this.sampled(rows)
      this.ownedProcesses(rows)
    })
  }

  // CODEX§5 PLATFORM§91
  async stop(endInput: () => void): Promise<void> {
    const root = this.root
    const before = await sharedProcessTable.startedNow()
    this.unwatch?.()
    const ownedBefore = before ? this.ownedProcesses(before.rows) : []
    let outsideTheGroup = outsideGroup(root, ownedBefore)
    let groupLastSeen = ownedBefore.some((row) => row.pgid === root)
    const allInTheGroup = !!before && !outsideTheGroup.length
    endInput()
    const termed = new Set<number>()
    for (let round = 0; round <= LAST_STOP_ROUND; round++) {
      let termedNow = false
      if (this.takesItsGroup && (!this.exited() || groupLastSeen) && groupHasOneToSignal(root)) {
        signal(-root, round === 0 ? 'SIGTERM' : 'SIGKILL')
        termedNow ||= round === 0
      }
      for (const pid of outsideTheGroup) {
        signal(pid, termed.has(pid) ? 'SIGKILL' : 'SIGTERM')
        termedNow ||= !termed.has(pid)
        termed.add(pid)
      }
      const ended = (): boolean =>
        this.exited() &&
        (!this.takesItsGroup || !groupHasOneToSignal(root)) &&
        !outsideTheGroup.some(pidAlive)
      const deadline = Date.now() + (termedNow ? SIGTERM_GRACE_MS : SIGKILL_GRACE_MS)
      while (!ended() && Date.now() < deadline) await sleep(40)
      if (allInTheGroup) {
        if (ended()) return
        continue
      }
      const table = await sharedProcessTable.fresh()
      const left = table ? this.ownedProcesses(table.rows) : undefined
      if (left && !left.length) return
      if (!left && ended()) {
        this.endLeftoversOnceASampleSeesThem()
        return
      }
      outsideTheGroup = left ? outsideGroup(root, left) : []
      groupLastSeen = !!left?.some((row) => row.pgid === root)
    }
    this.watch()
    throw new Error('Could not confirm that the Codex run stopped')
  }

  private endLeftoversOnceASampleSeesThem(): void {
    const termed = new Set<number>()
    this.unwatch = watchProcesses((rows) => {
      const left = this.ownedProcesses(rows, false)
      if (!left.length) return this.unwatch?.()
      for (const row of left)
        try {
          signal(row.pid, termed.has(row.pid) ? 'SIGKILL' : 'SIGTERM')
          termed.add(row.pid)
        } catch (error) {
          console.error(`[koloft] Could not end process ${row.pid} a Codex run left: ${error}`)
        }
    })
  }

  ownedProcesses(rows: ProcessRow[], takesInItsGroup = true): ProcessRow[] {
    const root = this.root
    const current = new Map(rows.map((row) => [row.pid, row]))
    for (const [pid, started] of this.owned) {
      if (current.get(pid)?.started !== started) this.owned.delete(pid)
    }
    const exited = this.exited()
    for (const row of rows) {
      if (
        (takesInItsGroup && this.takesItsGroup && row.pgid === root) ||
        (!exited && row.pid === root)
      )
        this.owned.set(row.pid, row.started)
    }
    let changed = true
    while (changed) {
      changed = false
      for (const row of rows) {
        if (this.owned.has(row.ppid) && !this.owned.has(row.pid)) {
          this.owned.set(row.pid, row.started)
          changed = true
        }
      }
    }
    return rows.filter(
      (row) => this.owned.get(row.pid) === row.started && !row.state.startsWith('Z')
    )
  }
}

class CodexProcess implements CodexUpstream {
  readonly child: ChildProcessWithoutNullStreams
  readonly ready: Promise<void>
  private tail: Buffer[] = []
  private tailBytes = 0
  private stopping?: Promise<void>
  private failed = false
  private exited = false
  private tree?: OwnedTree

  constructor(
    readonly options: CodexProcessOptions,
    private frame: (read: ReadFrame) => void,
    private failure: (error: Error) => void
  ) {
    const configArgs = (options.configOverrides ?? []).flatMap((value) => ['-c', value])
    this.child = spawn(options.binary, options.args ?? ['app-server', '--stdio', ...configArgs], {
      cwd: options.cwd,
      env: { ...codexEnvironment(options.env), ...options.sessionEnv },
      detached: true,
      stdio: 'pipe'
    })
    options.started?.(this.child)
    this.ready = new Promise((resolve, reject) => {
      this.child.once('spawn', () => {
        this.tree = new OwnedTree(this.child.pid!, () => this.exited)
        this.tree.watch()
        resolve()
      })
      this.child.once('error', reject)
    })
    void this.ready.catch(() => {})
    this.child.on('error', (error) => this.fail(error))
    this.child.stdin.on('error', (error) => this.fail(error))
    this.child.stdout.on('error', (error) => this.fail(error))
    this.child.stderr.resume()
    const stdout = answerStreamOf(this.child.spawnargs.join(' '), this.child.stdout)
    stdout.on('data', (chunk: Buffer) => {
      if (this.failed || this.stopping) return
      try {
        let start = 0
        let newline: number
        while ((newline = chunk.indexOf(NEWLINE, start)) !== -1) {
          const piece = chunk.subarray(start, newline)
          const raw = this.tail.length ? Buffer.concat([...this.tail, piece]) : piece
          this.tail = []
          this.tailBytes = 0
          start = newline + 1
          if (raw.length > this.limit) throw new Error('Codex frame exceeds the size limit')
          const read = readFrame(raw)
          if (read) this.frame(read)
        }
        if (start < chunk.length) {
          this.tail.push(chunk.subarray(start))
          this.tailBytes += chunk.length - start
        }
        if (this.tailBytes > this.limit) throw new Error('Codex frame exceeds the size limit')
      } catch (error) {
        this.fail(asError(error))
      }
    })
    stdout.on('end', () => {
      if (!this.stopping && Buffer.concat(this.tail).toString().trim())
        this.fail(new CodexServerExited('Codex exited with an incomplete protocol frame'))
    })
    this.child.on('exit', (code, sig) => {
      this.exited = true
      if (!this.stopping)
        this.fail(
          new CodexServerExited(`Codex app-server exited (${sig ?? code ?? 'unknown'})`, code)
        )
    })
  }

  get limit(): number {
    return this.options.maxFrameBytes ?? DEFAULT_MAX_FRAME
  }

  private fail(error: Error): void {
    if (this.failed || this.stopping) return
    this.failed = true
    this.failure(error)
  }

  write(raw: string | Buffer): void {
    if (this.stopping || this.failed || this.exited) throw new Error('Codex connection is closed')
    if (this.child.stdin.writableLength + Buffer.byteLength(raw) > this.limit * 2) {
      throw new Error('Codex input queue exceeds the size limit')
    }
    this.child.stdin.write(raw)
    this.child.stdin.write('\n')
  }

  stop(): Promise<void> {
    markEndedByKoloft(this.child)
    if (!this.stopping)
      this.stopping = this.stopOwnedProcesses().catch((error) => {
        this.stopping = undefined
        throw error
      })
    return this.stopping
  }

  private async stopOwnedProcesses(): Promise<void> {
    await this.ready.catch(() => {})
    if (!this.tree) return
    await this.tree.stop(() => this.child.stdin.end())
    this.child.stdout.destroy()
    this.child.stderr.destroy()
  }
}

export interface ListeningServerFacts {
  pid: number
  started: string
  port: number
  token: string
  owned: OwnedProcesses
}

const LISTENING_LINE = /listening on: ws:\/\/127\.0\.0\.1:(\d+)/
const SERVER_LOG_LOOK_MS = 50
export const SERVER_PID_FILE = 'server.pid'
const SERVER_LOG_FILE = 'server.log'

// CODEX§47
class ListeningCodexServer implements CodexUpstream {
  readonly ready: Promise<void>
  private facts?: ListeningServerFacts
  private tree?: OwnedTree
  private ws?: WebSocket
  private queue: (string | Buffer)[] = []
  private queuedBytes = 0
  private stopping?: Promise<void>
  private exited = false
  private failed = false

  constructor(
    readonly options: CodexProcessOptions,
    private dir: string,
    private frame: (read: ReadFrame) => void,
    private failure: (error: Error) => void,
    adopt?: ListeningServerFacts
  ) {
    this.ready = (adopt ? this.adopt(adopt) : this.spawn()).then(() => {
      if (this.queue.length && !this.ws) this.connect()
    })
    void this.ready.catch(() => {})
  }

  get limit(): number {
    return this.options.maxFrameBytes ?? DEFAULT_MAX_FRAME
  }

  serverFacts(): ListeningServerFacts | undefined {
    return this.facts && { ...this.facts, owned: [...(this.tree?.owned ?? [])] }
  }

  private async adopt(facts: ListeningServerFacts): Promise<void> {
    this.facts = facts
    const table = await sharedProcessTable.fresh()
    const row = table?.rows.find((r) => r.pid === facts.pid)
    const anotherProcess = !!row && !!facts.started && row.started !== facts.started
    this.tree = new OwnedTree(
      facts.pid,
      () => this.exited || !pidAlive(facts.pid),
      facts.owned,
      (rows) => {
        const row = rows.find((r) => r.pid === facts.pid)
        if (!row || (facts.started && row.started !== facts.started)) this.gone()
      },
      !anotherProcess
    )
    if (anotherProcess || (table && !row)) {
      this.gone()
      throw new CodexServerExited('Codex app-server exited while Koloft was away')
    }
    this.tree.watch()
  }

  private async spawn(): Promise<void> {
    const token = randomBytes(32).toString('hex')
    const configArgs = (this.options.configOverrides ?? []).flatMap((value) => ['-c', value])
    const logFile = path.join(this.dir, SERVER_LOG_FILE)
    const log = await fs.open(logFile, 'w', 0o600)
    let child: ChildProcess
    let spawned: Promise<unknown>
    try {
      child = spawn(
        this.options.binary,
        [
          'app-server',
          '--listen',
          'ws://127.0.0.1:0',
          '--ws-auth',
          'capability-token',
          '--ws-token-sha256',
          createHash('sha256').update(token).digest('hex'),
          ...configArgs
        ],
        {
          cwd: this.options.cwd,
          env: { ...codexEnvironment(this.options.env), ...this.options.sessionEnv },
          detached: true,
          stdio: ['ignore', 'ignore', log.fd]
        }
      )
      spawned = once(child, 'spawn')
      child.on('error', (error) => this.fail(error))
      child.on('exit', () => this.gone())
    } finally {
      await log.close()
    }
    await spawned
    const pid = child.pid!
    const deadline = Date.now() + (this.options.timeoutMs ?? DEFAULT_TIMEOUT)
    let port: number | undefined
    while (port === undefined) {
      if (this.exited) throw new CodexServerExited('Codex app-server exited as it started')
      const said = await fs.readFile(logFile, 'utf8').catch(() => '')
      const found = LISTENING_LINE.exec(stripVTControlCharacters(said))
      if (found) port = Number(found[1])
      else if (Date.now() > deadline) {
        signal(-pid, 'SIGKILL')
        throw new Error('Codex app-server did not say where it listens')
      } else await sleep(SERVER_LOG_LOOK_MS)
    }
    const started = (await sharedProcessTable.fresh())?.rows.find((row) => row.pid === pid)?.started
    this.facts = { pid, started: started ?? '', port, token, owned: [] }
    this.tree = new OwnedTree(pid, () => this.exited)
    this.tree.watch()
    await fs.writeFile(path.join(this.dir, SERVER_PID_FILE), String(pid), { mode: 0o600 })
  }

  private gone(): void {
    if (this.exited) return
    this.exited = true
    if (!this.stopping) this.fail(new CodexServerExited('Codex app-server exited'))
  }

  private fail(error: Error): void {
    if (this.failed || this.stopping) return
    this.failed = true
    this.ws?.terminate()
    this.failure(error)
  }

  write(raw: string | Buffer): void {
    if (this.stopping || this.failed || this.exited) throw new Error('Codex connection is closed')
    const ws = this.ws
    if (ws?.readyState === WebSocket.OPEN) {
      if (ws.bufferedAmount > this.limit * 2)
        throw new Error('Codex input queue exceeds the size limit')
      ws.send(raw, { binary: false })
      return
    }
    this.queuedBytes += Buffer.byteLength(raw)
    if (this.queuedBytes > this.limit * 2)
      throw new Error('Codex input queue exceeds the size limit')
    this.queue.push(raw)
    if (!ws) this.connect()
  }

  // CODEX§47
  newScreen(): void {
    this.queue = []
    this.queuedBytes = 0
    const ws = this.ws
    this.ws = undefined
    ws?.terminate()
  }

  private connect(): void {
    const facts = this.facts
    if (!facts) return
    const ws = new WebSocket(`ws://127.0.0.1:${facts.port}`, {
      headers: { authorization: `Bearer ${facts.token}` },
      maxPayload: this.limit
    })
    this.ws = ws
    ws.on('open', () => {
      if (this.ws !== ws) return
      const queued = this.queue
      this.queue = []
      this.queuedBytes = 0
      for (const raw of queued) ws.send(raw, { binary: false })
    })
    ws.on('message', (data, binary) => {
      if (this.ws !== ws || binary) return
      try {
        const read = readFrame(data as Buffer)
        if (read) this.frame(read)
      } catch (error) {
        this.fail(asError(error))
      }
    })
    ws.on('error', () => {})
    ws.on('close', () => {
      if (this.ws !== ws || this.stopping) return
      this.ws = undefined
      this.fail(new CodexServerExited('Codex app-server closed the connection'))
    })
  }

  stop(): Promise<void> {
    this.stopping ??= (async () => {
      await this.ready.catch(() => {})
      this.ws?.terminate()
      await this.tree?.stop(() => {})
    })().catch((error) => {
      this.stopping = undefined
      throw error
    })
    return this.stopping
  }
}

export const KOLOFT_INITIALIZE = {
  clientInfo: { name: 'koloft', title: 'Koloft', version: '1' },
  capabilities: { experimentalApi: true }
}

export function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

interface PendingRequest {
  resolve(value: unknown): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}

function sendRequest<K>(
  pending: Map<K, PendingRequest>,
  id: K,
  method: string,
  params: unknown,
  timeoutMs: number,
  write: (raw: string) => void
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`Codex RPC timed out: ${method}`))
    }, timeoutMs)
    pending.set(id, { resolve, reject, timer })
    try {
      write(JSON.stringify({ id, method, params }))
    } catch (error) {
      clearTimeout(timer)
      pending.delete(id)
      reject(asError(error))
    }
  })
}

function settleRequest<K>(pending: Map<K, PendingRequest>, id: K, parse: () => CodexFrame): void {
  const request = pending.get(id)
  if (!request) return
  const frame = parse()
  pending.delete(id)
  clearTimeout(request.timer)
  if (frame.error) {
    const error = frame.error as { message?: string; code?: number }
    request.reject(new CodexRefused(error.message ?? `Codex RPC error ${error.code ?? ''}`))
  } else request.resolve(frame.result)
}

function rejectAll<K>(pending: Map<K, PendingRequest>, error: Error): void {
  for (const request of pending.values()) {
    clearTimeout(request.timer)
    request.reject(error)
  }
  pending.clear()
}

const OWN_REQUEST_ID_PREFIX = 'koloft-'

export interface CodexTransport {
  url: string
  relayDir: string
  kept(): KeptServer | undefined
  stop(): Promise<void>
  request(method: string, params: unknown, timeoutMs?: number): Promise<unknown>
  answer(id: string | number, result: unknown): void
  letHeldFramesGo(): void
}

export async function createCodexTransport(
  options: CodexTransportOptions
): Promise<CodexTransport> {
  const outlives = options.outlivesKoloft
  const takenBack = outlives === true ? undefined : outlives
  const directory =
    takenBack?.relayDir ??
    (await fs.mkdtemp(path.join(SHORT_TMP_DIR, `koloft-cx-${ownedByThisRun('')}`)))
  await fs.chmod(directory, 0o700)
  const socketPath = path.join(directory, 'rpc.sock')
  if (takenBack) await fs.rm(socketPath, { force: true })
  let adopt = takenBack?.server
  let listening: ListeningCodexServer | undefined
  let serverGone = false
  const server = http.createServer((_req, res) => {
    res.writeHead(404).end()
  })
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: options.maxFrameBytes ?? DEFAULT_MAX_FRAME
  })
  let client: WebSocket | undefined
  let accepted = false
  let stopping: Promise<void> | undefined
  const pending: Buffer[] = []
  let pendingBytes = 0
  let tuiTookAFrameAt = 0
  const own = new Map<string, PendingRequest>()
  let serverMetAScreen = false
  let replacements = 0
  const report = (error: Error): void => {
    try {
      options.onError?.(error)
    } catch {}
  }
  const tell = (callback: (() => void) | undefined): void => {
    try {
      callback?.()
    } catch (error) {
      report(asError(error))
    }
  }
  const observe = (direction: 'client' | 'server', { head, parse }: ReadFrame): void => {
    if (options.observes && !options.observes(direction, head)) return
    const frame = parse()
    try {
      options.onFrame(direction, frame)
    } catch (error) {
      report(asError(error))
    }
  }
  const stop = (why = 'Koloft ended the tab'): Promise<void> => {
    if (!stopping) {
      console.error(`[koloft] Codex connection ${directory} stops: ${why}`)
      stopping = (async () => {
        rejectAll(own, new Error('Codex connection is closed'))
        client?.terminate()
        server.closeAllConnections()
        await Promise.all([
          upstream.stop(),
          new Promise<void>((resolve) => server.close(() => resolve())),
          new Promise<void>((resolve) => wss.close(() => resolve()))
        ])
        await fs.rm(directory, { recursive: true, force: true })
      })().catch((error) => {
        stopping = undefined
        throw error
      })
    }
    return stopping
  }
  const fail = (error: Error): void => {
    report(error)
    void stop(error.message).catch(report)
  }
  const request = (
    method: string,
    params: unknown,
    timeoutMs = DEFAULT_TIMEOUT
  ): Promise<unknown> =>
    sendRequest(own, `${OWN_REQUEST_ID_PREFIX}${randomUUID()}`, method, params, timeoutMs, (raw) =>
      upstream.write(raw)
    )
  const upstreamOf: CodexUpstreamFactory =
    options.upstream ??
    (outlives
      ? (frame, failure) => {
          listening = new ListeningCodexServer(options, directory, frame, failure, adopt)
          adopt = undefined
          return listening
        }
      : (frame, failure) => new CodexProcess(options, frame, failure))
  const toTheScreen = (raw: Buffer): void => {
    if (client?.readyState === WebSocket.OPEN) {
      // CODEX§1
      if (client.bufferedAmount === 0) tuiTookAFrameAt = performance.now()
      else if (
        client.bufferedAmount > upstream.limit * 2 &&
        performance.now() - tuiTookAFrameAt > TUI_STALLED_AFTER_MS
      )
        throw new Error(
          `the Codex TUI took none of its output for ${TUI_STALLED_AFTER_MS / 1000} s while more than the size limit waited for it`
        )
      const to = client
      to.send(raw, { binary: false }, (error) => {
        if (error) to.terminate()
        else tuiTookAFrameAt = performance.now()
      })
    } else if (!accepted) {
      pendingBytes += raw.length
      if (pendingBytes > upstream.limit * 2)
        throw new Error('Codex output queue exceeds the size limit')
      pending.push(raw)
    }
  }
  // CODEX§49
  const heldFramesToTheScreen = (): void => {
    if (accepted && client?.readyState !== WebSocket.OPEN) return
    options.takeHeldFrames?.().forEach(toTheScreen)
  }
  const startUpstream = (): CodexUpstream => {
    const started: CodexUpstream = upstreamOf(
      (read) => {
        if (started !== upstream) return
        const { replyTo } = read.head
        // CODEX§1
        if (typeof replyTo === 'string' && replyTo.startsWith(OWN_REQUEST_ID_PREFIX)) {
          settleRequest(own, replyTo, read.parse)
          return
        }
        const raw = questionThatWaitsForTheOwner(read)
        observe('server', read)
        if (!options.holdBack?.(read, raw)) toTheScreen(raw)
        heldFramesToTheScreen()
      },
      (error) => {
        if (started !== upstream) return
        console.error(`[koloft] Codex app-server behind ${directory} failed: ${error.message}`)
        // CODEX§34
        if (error instanceof CodexServerExited && serverMetAScreen && canReplaceTheServer()) {
          serverGone = true
          client?.terminate()
          return
        }
        fail(error)
      },
      // CODEX§34
      (itsTurn) => {
        tell(() => options.onServerReplaced?.(itsTurn))
        if (itsTurn !== 'none') client?.terminate()
      }
    )
    return started
  }
  const canReplaceTheServer = (): boolean =>
    !options.upstream && replacements < MOST_APP_SERVER_REPLACEMENTS_PER_TAB && !stopping
  let replacing: Promise<void> | undefined
  // CODEX§34
  const replaceUpstream = async (): Promise<void> => {
    replacements++
    await upstream.stop().catch(report)
    if (stopping) return
    upstream = startUpstream()
    tell(() => options.onServerReplaced?.('cut off'))
  }
  // CODEX§34
  const screenLeft = (): void => {
    if (!serverMetAScreen) return
    serverMetAScreen = false
    rejectAll(own, new Error('Codex connection is closed'))
    if (upstream.newScreen && !serverGone) upstream.newScreen()
    else if (!canReplaceTheServer())
      void stop('Codex app-server was replaced too many times').catch(report)
    else {
      serverGone = false
      replacing = replaceUpstream()
        .catch((error) => fail(asError(error)))
        .finally(() => (replacing = undefined))
    }
  }
  let upstream = startUpstream()
  server.on('error', fail)
  wss.on('error', fail)
  const accept = (req: http.IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (client?.readyState === WebSocket.OPEN || stopping) {
      socket.end('HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n')
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (client?.readyState === WebSocket.OPEN || stopping) {
        ws.terminate()
        return
      }
      accepted = true
      client = ws
      tuiTookAFrameAt = performance.now()
      ws.on('error', (error) => {
        console.error(`[koloft] Codex screen connection to ${directory} failed: ${error.message}`)
        report(error)
      })
      let waitBehindAThreadThatOpens: Buffer[] | undefined
      const hear = (raw: Buffer): void => {
        if (waitBehindAThreadThatOpens) waitBehindAThreadThatOpens.push(raw)
        else heard(raw)
      }
      const heard = (raw: Buffer, changed?: Record<string, unknown>): void => {
        if (client !== ws) return
        try {
          const read = readFrame(raw)
          if (!read) return
          const { method } = read.head
          if (method === 'initialize') serverMetAScreen = true
          if (!changed && options.beforeAThreadOpens && OPENS_A_THREAD.includes(String(method))) {
            const behind: Buffer[] = (waitBehindAThreadThatOpens = [])
            void options
              .beforeAThreadOpens(String(method), record(read.parse().params))
              .then((params) => heard(raw, { ...read.parse(), params }))
              .catch((error) => fail(asError(error)))
              .finally(() => {
                waitBehindAThreadThatOpens = undefined
                behind.forEach(hear)
              })
            return
          }
          const line = changed
            ? JSON.stringify(changed)
            : raw.includes(NEWLINE)
              ? JSON.stringify(read.parse())
              : raw
          observe('client', read)
          // CODEX§1
          upstream.write(line)
          heldFramesToTheScreen()
          // CODEX§17
          if (method === 'initialized' && options.skillRoots)
            request('skills/extraRoots/set', { extraRoots: options.skillRoots }).catch((err) =>
              console.error('[koloft] Codex did not take the koloft skill:', err)
            )
        } catch (error) {
          fail(asError(error))
        }
      }
      ws.on('message', (bytes, binary) => {
        if (client !== ws) return
        if (binary) return fail(new Error('Codex protocol requires text frames'))
        hear(bytes as Buffer)
      })
      ws.on('close', (code, reason) => {
        console.error(
          `[koloft] Codex screen left ${directory} (${code}${reason.length ? ` ${reason.toString()}` : ''})`
        )
        if (client !== ws) return
        client = undefined
        if (stopping) return
        tell(options.onDisconnect)
        screenLeft()
      })
      for (const raw of pending) ws.send(raw, { binary: false })
      pending.length = 0
      tell(options.onScreen)
    })
  }
  server.on('upgrade', (req, socket, head) => {
    if (replacing) void replacing.then(() => accept(req, socket, head))
    else accept(req, socket, head)
  })
  try {
    await upstream.ready
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => {
        server.off('error', reject)
        resolve()
      })
    })
    await fs.chmod(socketPath, 0o600)
    // CODEX§9
    const kept = (): KeptServer | undefined => {
      const server = listening?.serverFacts()
      return server && { relayDir: directory, server }
    }
    const answer = (id: string | number, result: unknown): void =>
      upstream.write(JSON.stringify({ id, result }))
    return {
      url: `unix://${socketPath}`,
      relayDir: directory,
      kept,
      stop,
      request,
      answer,
      letHeldFramesGo: heldFramesToTheScreen
    }
  } catch (error) {
    await stop().catch(report)
    throw error
  }
}

const OPENS_A_THREAD = ['thread/start', 'thread/resume', 'thread/fork']

const METHODS_A_SIDE_CONNECTION_MAY_SEND_NEVER_A_TURN = [
  'thread/list',
  // CODEX§24
  'thread/search',
  'thread/searchOccurrences',
  'thread/turns/list',
  'thread/read',
  'thread/loaded/list',
  // CODEX§17
  'thread/queue/list',
  'account/read',
  'account/rateLimits/read',
  // CODEX§15
  'account/rateLimitResetCredit/consume',
  'model/list',
  'config/read',
  // CODEX§27
  'hooks/list',
  // CODEX§11
  'fs/readDirectory',
  'fs/readFile'
]

export class CodexRpc {
  private process: CodexProcess
  private initialized: Promise<void>
  private nextId = 0
  private pending = new Map<number, PendingRequest>()
  private closed = false
  private handshakeDone = false

  constructor(private options: CodexProcessOptions) {
    this.process = this.spawn()
    // CODEX§28
    this.initialized = this.handshake().catch(async (error) => {
      if (options.startsAgainAfter?.(error) === false) throw error
      await this.process.stop().catch(() => {})
      if (this.closed) throw new Error('Codex RPC connection is closed')
      this.process = this.spawn()
      await this.handshake()
    })
    void this.initialized.then(
      () => (this.handshakeDone = true),
      () => void this.close().catch(() => {})
    )
  }

  private spawn(): CodexProcess {
    return new CodexProcess(
      this.options,
      ({ head, parse }) => {
        if (typeof head.replyTo === 'number') settleRequest(this.pending, head.replyTo, parse)
      },
      (error) => {
        rejectAll(this.pending, error)
        if (this.handshakeDone) void this.close().catch(() => {})
      }
    )
  }

  private async handshake(): Promise<void> {
    await this.process.ready
    await this.send('initialize', KOLOFT_INITIALIZE)
    this.process.write(JSON.stringify({ method: 'initialized' }))
  }

  async request<T = unknown>(method: string, params: unknown = {}): Promise<T> {
    if (!METHODS_A_SIDE_CONNECTION_MAY_SEND_NEVER_A_TURN.includes(method)) {
      throw new Error(`Codex side connection does not allow ${method}`)
    }
    await this.initialized
    return (await this.send(method, params)) as T
  }

  // CODEX§15
  async loadThreadIntoThisHome(threadId: string, held: Record<string, unknown>): Promise<unknown> {
    await this.initialized
    return this.send('thread/resume', { threadId, ...held })
  }

  private send(method: string, params: unknown): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('Codex RPC connection is closed'))
    return sendRequest(
      this.pending,
      ++this.nextId,
      method,
      params,
      this.options.timeoutMs ?? DEFAULT_TIMEOUT,
      (raw) => this.process.write(raw)
    )
  }

  get isClosed(): boolean {
    return this.closed
  }

  close(): Promise<void> {
    this.closed = true
    rejectAll(this.pending, new Error('Codex RPC connection is closed'))
    return this.process.stop()
  }
}
