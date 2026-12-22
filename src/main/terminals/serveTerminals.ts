import type { Duplex } from 'stream'
import * as pty from 'node-pty'
import { errorText } from '@core/errorText'
import {
  HANGUP_GRACE_MS,
  readFrames,
  SAID,
  said,
  told,
  type TerminalEnd,
  type TerminalToOpen,
  type ToHost
} from './wire'

const PROGRAM_NAME_POLL_MS = 1500
// PLATFORM§29
const KEPT_FOR_A_BUSY_KOLOFT_UNITS = 1024 * 1024
const ONE_TURN_UNITS = 16 * 1024

interface NodePtysOwnWriteQueue {
  _writeStream?: { _writeQueue: unknown[] }
}

// PLATFORM§29
function forgetWhatIsStillToBeWritten(proc: pty.IPty): void {
  const queue = (proc as unknown as NodePtysOwnWriteQueue)._writeStream?._writeQueue
  if (queue) queue.length = 0
}

interface Served {
  id: number
  proc: pty.IPty
  koloftTakesMore: boolean
  unsent: string[]
  unsentUnits: number
  ended?: TerminalEnd
}

// ADR-0061
export function serveTerminals(koloft: Duplex, allEnded: () => void): void {
  const served = new Map<number, Served>()
  const waitingForATurn = new Set<Served>()
  let sendingTogether = false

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

  const endOnceNothingIsLeft = (): void => {
    if (koloft.destroyed && !served.size) allEnded()
  }

  const sendInTurns = (): void => {
    for (const t of waitingForATurn) {
      if (koloft.writableNeedDrain) return
      waitingForATurn.delete(t)
      if (!t.koloftTakesMore) continue
      const text = t.unsent.shift()
      if (text !== undefined) {
        send(said(t.id, text))
        t.unsentUnits -= text.length
        if (t.unsentUnits <= KEPT_FOR_A_BUSY_KOLOFT_UNITS) t.proc.resume()
      }
      if (t.unsent.length) waitingForATurn.add(t)
      else if (t.ended) {
        served.delete(t.id)
        send(told(t.id, { ended: t.ended }))
        endOnceNothingIsLeft()
      }
    }
  }

  const takeTurns = (t: Served): void => {
    waitingForATurn.add(t)
    sendInTurns()
  }

  const keep = (t: Served, text: string): void => {
    const last = t.unsent.length - 1
    if (last >= 0 && t.unsent[last].length < ONE_TURN_UNITS) t.unsent[last] += text
    else t.unsent.push(text)
    t.unsentUnits += text.length
    if (t.unsentUnits > KEPT_FOR_A_BUSY_KOLOFT_UNITS) t.proc.pause()
  }

  const hangUp = (t: Served): void => {
    const { proc } = t
    forgetWhatIsStillToBeWritten(proc)
    try {
      proc.kill()
    } catch {}
    setTimeout(() => {
      if (t.ended) return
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
    const t: Served = { id, proc, koloftTakesMore: true, unsent: [], unsentUnits: 0 }
    served.set(id, t)
    send(told(id, { opened: { pid: proc.pid } }))
    proc.onData((text) => {
      keep(t, text)
      takeTurns(t)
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
      t.ended = ended
      t.koloftTakesMore = true
      takeTurns(t)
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
    if (!t || t.ended) return
    if ('hangUp' in message) return hangUp(t)
    try {
      if ('size' in message) t.proc.resize(message.size.cols, message.size.rows)
      else {
        t.koloftTakesMore = message.flows
        takeTurns(t)
      }
    } catch {}
  }

  const read = readFrames((kind, id, body) => {
    if (kind !== SAID) return obey(id, JSON.parse(body) as ToHost)
    const t = served.get(id)
    if (t && !t.ended) t.proc.write(body)
  })

  koloft.on('data', read)
  koloft.on('drain', sendInTurns)
  koloft.on('error', () => {})
  koloft.on('close', () => {
    for (const t of served.values()) {
      t.koloftTakesMore = true
      if (!t.ended) hangUp(t)
      takeTurns(t)
    }
    endOnceNothingIsLeft()
  })
}
