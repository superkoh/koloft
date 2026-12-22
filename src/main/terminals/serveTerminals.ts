import type { Duplex } from 'stream'
import * as pty from 'node-pty'
import { errorText } from '@core/errorText'
import {
  HANGUP_GRACE_MS,
  readFrames,
  SAID,
  said,
  told,
  type TerminalToOpen,
  type ToHost
} from './wire'

const PROGRAM_NAME_POLL_MS = 1500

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
  let sendingTogether = false

  const flow = (t: Served): void => {
    if (t.koloftTakesMore && t.roomToSend) t.proc.resume()
    else t.proc.pause()
  }

  const send = (bytes: Buffer): void => {
    if (koloft.destroyed) return
    if (!sendingTogether) {
      sendingTogether = true
      koloft.cork()
      setImmediate(() => {
        sendingTogether = false
        koloft.uncork()
      })
    }
    koloft.write(bytes)
  }

  const hangUp = (id: number, { proc }: Served): void => {
    forgetWhatIsStillToBeWritten(proc)
    try {
      proc.kill()
    } catch {}
    setTimeout(() => {
      if (!served.has(id)) return
      try {
        process.kill(-proc.pid, 'SIGKILL')
      } catch {}
    }, HANGUP_GRACE_MS).unref()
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
      if (t.roomToSend && koloft.writableNeedDrain) {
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
      if (koloft.destroyed && !served.size) allEnded()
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
    if ('hangUp' in message) return hangUp(id, t)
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
    if (!served.size) return allEnded()
    for (const [id, t] of served) {
      t.proc.resume()
      hangUp(id, t)
    }
  })
}
