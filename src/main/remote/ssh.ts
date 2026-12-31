import { execFile, spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import readline from 'readline'
import { pipeline, Transform, type Readable, type TransformCallback } from 'stream'
import { CONNECTION_FULL_NOTICE } from '@shared/types'

// PLATFORM§3
export function defaultControlDir(): string {
  return `/tmp/koloft-${process.getuid?.() ?? 0}`
}

// PLATFORM§33
export function ensureControlDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.chmodSync(dir, 0o700)
}

const SHARED_MASTER = '%C'
const SPILL_MASTER = '%C-spill'

// PLATFORM§33
export function sshOptions(controlDir: string, batch: boolean, master = SHARED_MASTER): string[] {
  const o = [
    '-o',
    'RemoteCommand=none',
    '-o',
    'RequestTTY=no',
    '-o',
    'ControlMaster=auto',
    '-o',
    `ControlPath=${controlDir}/${master}`,
    '-o',
    'ControlPersist=yes',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3'
  ]
  if (batch) o.push('-o', 'BatchMode=yes')
  return o
}

const MASTER_FULL = 'Session open refused by peer'

export function refusedByAFullMaster(r: { stderr: string }): boolean {
  return r.stderr.includes(MASTER_FULL)
}

const connectionMovesOfHost = new Map<string, number>()
const movesOf = (host: string): number => connectionMovesOfHost.get(host) ?? 0
const onSpill = (moves: number): boolean => moves % 2 === 1

export function backgroundOptions(host: string, controlDir: string): string[] {
  return sshOptions(controlDir, true, onSpill(movesOf(host)) ? SPILL_MASTER : SHARED_MASTER)
}

export const SSH_LINK_BROKE_EXIT = 255

export function sshLinkBroke(r: { code: number | null }): boolean {
  return r.code === null || r.code === SSH_LINK_BROKE_EXIT
}

// PLATFORM§34
function saidByTheFullMasterItLeft<R extends { code: number | null; stderr: string }>(r: R): R {
  return needsSignIn(r) ? { ...r, stderr: `${MASTER_FULL}\n${r.stderr}` } : r
}

// PLATFORM§33
function noteMasterRoom<R extends { code: number | null; stderr: string }>(
  host: string,
  movesAtStart: number,
  r: R,
  endedByKoloft = false
): R {
  const said = onSpill(movesAtStart) ? saidByTheFullMasterItLeft(r) : r
  if (movesOf(host) !== movesAtStart) return said
  const moveToSpill = !onSpill(movesAtStart) && refusedByAFullMaster(r) && !aTabCouldSignIn(r)
  const moveBack = onSpill(movesAtStart) && r.code === SSH_LINK_BROKE_EXIT && !endedByKoloft
  if (moveToSpill || moveBack) connectionMovesOfHost.set(host, movesAtStart + 1)
  return said
}

const NEEDS_SOMEONE_TO_SIGN_IN =
  /Permission denied|Host key verification failed|Too many authentication failures|passphrase/i
// PLATFORM§34
const SHELL_PRINTS_AT_LOGIN = /unexpected tag|protocol version mismatch|is your shell clean/i

function aTabCouldSignIn(r: { code: number | null; stderr: string }): boolean {
  return r.code === SSH_LINK_BROKE_EXIT && NEEDS_SOMEONE_TO_SIGN_IN.test(r.stderr)
}

// PLATFORM§33
export function turnedAwayByAFullMaster(r: { stderr: string }): boolean {
  return refusedByAFullMaster(r) && NEEDS_SOMEONE_TO_SIGN_IN.test(r.stderr)
}

// PLATFORM§33
export function needsSignIn(r: { code: number | null; stderr: string }): boolean {
  return aTabCouldSignIn(r) && !refusedByAFullMaster(r)
}

export function gaveNoAnswer(r: { code: number | null; stderr: string }): boolean {
  return sshLinkBroke(r) && !needsSignIn(r)
}

export function machineOutOfReach(r: { code: number | null; stderr: string }): boolean {
  return r.code === SSH_LINK_BROKE_EXIT && !needsSignIn(r) && !refusedByAFullMaster(r)
}

export class WantsSignIn extends Error {}

const NO_RSYNC_THERE =
  /\brsync: (command |inaccessible or )?not found|(command not found|unknown command): rsync\b/i

export function problemOf(r: { code: number | null; stderr: string }): string {
  if (refusedByAFullMaster(r)) return CONNECTION_FULL_NOTICE
  if (SHELL_PRINTS_AT_LOGIN.test(r.stderr))
    return "This machine's shell prints text when it starts (see ~/.bashrc there); session sync needs it to print nothing"
  if (NO_RSYNC_THERE.test(r.stderr))
    return 'This machine has no rsync; start a session there to install it, or install it there yourself'
  const last = r.stderr
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1)
  const said = last ?? (r.code === null ? 'ssh timed out' : `ssh exited with ${r.code}`)
  return NEEDS_SOMEONE_TO_SIGN_IN.test(r.stderr)
    ? `${said} — start a session on this machine and sign in there`
    : said
}

export const ANSWER_STARTS = 'koloft-answer-starts-here'
const ANSWER_LINE = `${ANSWER_STARTS}\n`
export const ECHO_THE_MARK = `echo ${ANSWER_STARTS}; `

// PLATFORM§33
export function answerOf(remoteCmd: string, stdout: Buffer): Buffer {
  const at = remoteCmd.includes(ANSWER_STARTS) ? stdout.indexOf(ANSWER_LINE) : -1
  return at < 0 ? stdout : stdout.subarray(at + ANSWER_LINE.length)
}

// PLATFORM§33
export function answerStreamOf(remoteCmd: string, stdout: Readable): Readable {
  if (!remoteCmd.includes(ANSWER_STARTS)) return stdout
  let markMayStartIn: Buffer | null = Buffer.alloc(0)
  const transform = (chunk: Buffer, _: unknown, done: TransformCallback): void => {
    if (!markMayStartIn) return done(null, chunk)
    const seen = Buffer.concat([markMayStartIn, chunk])
    const at = seen.indexOf(ANSWER_LINE)
    if (at < 0) {
      markMayStartIn = seen.subarray(Math.max(0, seen.length - ANSWER_LINE.length + 1))
      return done()
    }
    markMayStartIn = null
    const answer = seen.subarray(at + ANSWER_LINE.length)
    done(null, answer.length ? answer : undefined)
  }
  return pipeline(stdout, new Transform({ transform }), () => {})
}

export interface RunResult {
  // PLATFORM§33
  code: number | null
  stdout: string
  stderr: string
}

export interface BytesResult {
  code: number | null
  stdout: Buffer
  stderr: string
}

function runBytes(
  bin: string,
  args: string[],
  opts: { timeoutMs: number; maxBuffer: number; input?: Buffer }
): Promise<BytesResult> {
  return new Promise((resolve) => {
    const child = execFile(
      bin,
      args,
      {
        timeout: opts.timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: opts.maxBuffer,
        encoding: 'buffer'
      },
      (err, stdout, stderr) => {
        const errText = stderr.toString('utf8')
        if (!err) resolve({ code: 0, stdout, stderr: errText })
        else if (typeof err.code === 'number') resolve({ code: err.code, stdout, stderr: errText })
        // PLATFORM§27
        else if (typeof err.code === 'string')
          resolve({ code: 127, stdout, stderr: errText + String(err) })
        else resolve({ code: null, stdout, stderr: errText })
      }
    )
    // PLATFORM§27
    child.stdin?.on('error', () => {})
    child.stdin?.end(opts.input)
  })
}

async function run(bin: string, args: string[], timeoutMs: number): Promise<RunResult> {
  const r = await runBytes(bin, args, { timeoutMs, maxBuffer: 32 * 1024 * 1024 })
  return { ...r, stdout: r.stdout.toString('utf8') }
}

export function runSsh(
  host: string,
  remoteCmd: string,
  opts: { controlDir: string; timeoutMs?: number; connectTimeoutS?: number; input?: Buffer }
): Promise<RunResult> {
  return runSshBytes(host, remoteCmd, { ...opts, maxBuffer: 32 * 1024 * 1024 }).then((r) => ({
    ...r,
    stdout: r.stdout.toString('utf8')
  }))
}

export function runMasterCommand(
  host: string,
  op: string[],
  opts: { controlDir: string }
): Promise<RunResult> {
  return run('ssh', [...sshOptions(opts.controlDir, true), ...op, host], 10_000)
}

// PLATFORM§41
export function masterCommandOutlivingKoloft(
  host: string,
  op: string[],
  opts: { controlDir: string }
): void {
  spawn('ssh', [...sshOptions(opts.controlDir, true), ...op, host], {
    detached: true,
    stdio: 'ignore'
  }).unref()
}

export const AN_SSH_CALL_IS_STOPPED_AFTER_MS = 10_000

interface RunSshOptions {
  controlDir: string
  timeoutMs?: number
  connectTimeoutS?: number
  input?: Buffer
  maxBuffer?: number
}

// PLATFORM§33
export async function runSshBytes(
  host: string,
  remoteCmd: string,
  opts: RunSshOptions
): Promise<BytesResult> {
  const first = await runSshBytesOnce(host, remoteCmd, opts)
  const turnedAway = refusedByAFullMaster(first.r) && aTabCouldSignIn(first.r)
  return turnedAway && !first.started ? (await runSshBytesOnce(host, remoteCmd, opts)).r : first.r
}

function runSshBytesOnce(
  host: string,
  remoteCmd: string,
  opts: RunSshOptions
): Promise<{ r: BytesResult; started: boolean }> {
  const sent = markedFirst(remoteCmd)
  const { onTheLine, input } = fittingTheSharedConnection(sent, opts.input)
  const movesAtStart = movesOf(host)
  const args = [
    ...(input ? [] : ['-n']),
    // PLATFORM§33
    ...(opts.connectTimeoutS ? ['-o', `ConnectTimeout=${opts.connectTimeoutS}`] : []),
    ...backgroundOptions(host, opts.controlDir),
    host,
    onTheLine
  ]
  return runBytes('ssh', args, {
    timeoutMs: opts.timeoutMs ?? AN_SSH_CALL_IS_STOPPED_AFTER_MS,
    maxBuffer: opts.maxBuffer ?? 64 * 1024 * 1024,
    input
  }).then((r) => ({
    r: noteMasterRoom(host, movesAtStart, { ...r, stdout: answerOf(sent, r.stdout) }),
    started: r.stdout.includes(ANSWER_LINE)
  }))
}

const HALF_OF_WHAT_THE_SHARED_CONNECTION_TAKES_AT_ONCE = 4096
const RUN_THE_FIRST_LINE_OF_THE_INPUT = `sh -c 'IFS= read -r c && eval "$c"'`

// PLATFORM§33
function fittingTheSharedConnection(
  oneLineCmd: string,
  input: Buffer | undefined
): { onTheLine: string; input: Buffer | undefined } {
  if (Buffer.byteLength(oneLineCmd) <= HALF_OF_WHAT_THE_SHARED_CONNECTION_TAKES_AT_ONCE)
    return { onTheLine: oneLineCmd, input }
  const cmdFirst = Buffer.concat([Buffer.from(`${oneLineCmd}\n`), input ?? Buffer.alloc(0)])
  return { onTheLine: RUN_THE_FIRST_LINE_OF_THE_INPUT, input: cmdFirst }
}

// PLATFORM§33
function markedFirst(remoteCmd: string): string {
  return remoteCmd.includes(ECHO_THE_MARK) ? remoteCmd : `${ECHO_THE_MARK}${remoteCmd}`
}

const STDERR_TAIL_KEPT = 4096

export function listenOverSsh(
  host: string,
  remoteCmd: string,
  opts: { controlDir: string },
  onLine: (line: string) => void,
  onEnd: () => void
): () => void {
  const sent = markedFirst(remoteCmd)
  const child = spawn('ssh', ['-n', ...backgroundOptions(host, opts.controlDir), host, sent], {
    stdio: ['ignore', 'pipe', 'pipe']
  })
  noteMasterRoomWhenItEnds(host, child)
  let answering = false
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    if (answering) onLine(line)
    else answering = line.endsWith(ANSWER_STARTS)
  })
  child.on('error', () => {})
  child.on('close', onEnd)
  return () => {
    markEndedByKoloft(child)
    child.kill()
  }
}

const endedByKoloft = new WeakSet<ChildProcess>()

// PLATFORM§33
export function markEndedByKoloft(ssh: ChildProcess): void {
  const stillRunning =
    ssh.exitCode === null && ssh.signalCode === null && !ssh.stdout?.readableEnded
  if (stillRunning) endedByKoloft.add(ssh)
}

// PLATFORM§33
export function noteMasterRoomWhenItEnds(host: string, child: ChildProcess): void {
  const movesAtStart = movesOf(host)
  if (child.spawnargs.some((a) => a.endsWith(`/${SPILL_MASTER}`)) !== onSpill(movesAtStart)) return
  let stderr = ''
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString('utf8')).slice(-STDERR_TAIL_KEPT)
  })
  child.stdout?.once('data', () => noteMasterRoom(host, movesAtStart, { code: null, stderr }))
  child.on('close', (code) =>
    noteMasterRoom(host, movesAtStart, { code, stderr }, endedByKoloft.has(child))
  )
}

// PLATFORM§33 CC§13
export async function writeToMachineSocket(
  host: string,
  socketPath: string,
  data: string,
  opts: { controlDir: string }
): Promise<void> {
  const r = await runBytes(
    'ssh',
    [...backgroundOptions(host, opts.controlDir), '-W', socketPath, host],
    { timeoutMs: 10_000, maxBuffer: 1024 * 1024, input: Buffer.from(data) }
  )
  if (r.code !== 0)
    throw new Error(
      `the session on ${host} did not take the message (${r.stderr.trim() || `ssh exited with ${r.code}`}).`
    )
}

export const A_COPY_IS_STOPPED_AFTER_MS = 12_000

// PLATFORM§34
export function rsyncPull(
  host: string,
  remoteDir: string,
  localDir: string,
  extra: string[],
  opts: { controlDir: string; timeoutMs?: number }
): Promise<RunResult> {
  fs.mkdirSync(localDir, { recursive: true })
  const movesAtStart = movesOf(host)
  return run(
    'rsync',
    [
      '-a',
      ...extra,
      '--timeout=10',
      '-e',
      `ssh ${backgroundOptions(host, opts.controlDir).join(' ')}`,
      `${host}:${remoteDir}/`,
      `${localDir}/`
    ],
    opts.timeoutMs ?? A_COPY_IS_STOPPED_AFTER_MS
  ).then((r) => noteMasterRoom(host, movesAtStart, r))
}
