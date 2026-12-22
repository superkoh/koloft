import { spawn } from 'child_process'
import type { Duplex } from 'stream'
import * as pty from 'node-pty'
import { errorText } from '@core/errorText'
import { readFrames, SAID, said, told, type TerminalToOpen, type ToHost } from './wire'

const PROGRAM_NAME_POLL_MS = 1500
const WAITING_FOR_KOLOFT_MAX_BYTES = 8 * 1024 * 1024
const HANGUP_GRACE_SECONDS = 10
const KILL_IF_STILL_OURS = `sleep "$3"
[ "$(ps -o ppid= -p "$2" | tr -d ' ')" = "$1" ] && kill -9 -- "-$2"`

// PLATFORM§41
function killLaterIfStillOurs(pid: number): void {
  spawn(
    '/bin/sh',
    [
      '-c',
      KILL_IF_STILL_OURS,
      'sh',
      String(process.pid),
      String(pid),
      String(HANGUP_GRACE_SECONDS)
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

interface Served {
  proc: pty.IPty
  koloftTakesMore: boolean
  roomToSend: boolean
}

// ADR-0061
export function serveTerminals(koloft: Duplex, allEnded: () => void): void {
  const served = new Map<number, Served>()
  let koloftIsGone = false

  const flow = (t: Served): void => {
    if (t.koloftTakesMore && t.roomToSend) t.proc.resume()
    else t.proc.pause()
  }

  const send = (bytes: Buffer): void => {
    if (!koloftIsGone) koloft.write(bytes)
  }

  const hangUp = ({ proc }: Served): void => {
    forgetWhatIsStillToBeWritten(proc)
    try {
      proc.kill()
    } catch {}
    killLaterIfStillOurs(proc.pid)
  }

  const open = (id: number, o: TerminalToOpen): void => {
    const proc = pty.spawn(o.file, o.args, {
      name: 'xterm-256color',
      cols: o.cols,
      rows: o.rows,
      cwd: o.cwd,
      env: o.env
    })
    const t: Served = { proc, koloftTakesMore: true, roomToSend: true }
    served.set(id, t)
    send(told(id, { opened: { pid: proc.pid } }))
    proc.onData((text) => {
      send(said(id, text))
      if (t.roomToSend && koloft.writableLength > WAITING_FOR_KOLOFT_MAX_BYTES) {
        t.roomToSend = false
        flow(t)
      }
    })
    let program: string | undefined
    const naming = o.namesItsProgram
      ? setInterval(() => {
          // PLATFORM§29
          const now: unknown = proc.process
          if (typeof now !== 'string' || now === program) return
          program = now
          send(told(id, { program }))
        }, PROGRAM_NAME_POLL_MS)
      : undefined
    proc.onExit((ended) => {
      clearInterval(naming)
      served.delete(id)
      send(told(id, { ended }))
      if (koloftIsGone && !served.size) allEnded()
    })
  }

  const obey = (id: number, message: ToHost): void => {
    if ('open' in message) {
      try {
        open(id, message.open)
      } catch (error) {
        send(said(id, `Koloft could not open this terminal: ${errorText(error)}\r\n`))
        send(told(id, { ended: { exitCode: 1 } }))
      }
      return
    }
    const t = served.get(id)
    if (!t) return
    if ('hangUp' in message) return hangUp(t)
    try {
      if ('size' in message) t.proc.resize(message.size.cols, message.size.rows)
      else {
        t.koloftTakesMore = message.flows
        flow(t)
      }
    } catch {}
  }

  const read = readFrames((kind, id, body) => {
    if (kind === SAID) served.get(id)?.proc.write(body)
    else obey(id, JSON.parse(body) as ToHost)
  })

  koloft.on('data', read)
  koloft.on('drain', () => {
    for (const t of served.values()) {
      if (t.roomToSend) continue
      t.roomToSend = true
      flow(t)
    }
  })
  koloft.on('error', () => {})
  koloft.on('close', () => {
    koloftIsGone = true
    if (!served.size) return allEnded()
    for (const t of served.values()) {
      t.roomToSend = true
      t.koloftTakesMore = true
      flow(t)
      hangUp(t)
    }
  })
}
