import type { Duplex } from 'stream'
import * as pty from 'node-pty'
import { errorText } from '@core/errorText'
import { isDeepStrictEqual } from 'util'
import { keepListening, type Listener } from './listening'
import { bytesIn, isAtRest } from './rest'
import type { Screens, ScreensHear } from './screens'
import {
  HANGUP_GRACE_MS,
  readFrames,
  SAID,
  said,
  THE_HOST_ITSELF,
  told,
  type FromHost,
  type Listening,
  type OutlivesKoloft,
  type TerminalEnd,
  type TerminalToOpen,
  type ToHost
} from './wire'

const PROGRAM_NAME_POLL_MS = 1500
// PLATFORM§29
const KEPT_FOR_A_BUSY_KOLOFT_UNITS = 1024 * 1024
const NOT_YET_DRAWN_UNITS = 4 * 1024 * 1024
const ONE_TURN_UNITS = 16 * 1024
const LOOKS_FOR_REST_AT_MOST_EVERY_MS = 60_000
const ONLY_SETS_THE_WINDOW_TITLE = /^(?:\x1b\][012];[^\x07\x1b]*(?:\x07|\x1b\\))+$/

interface NodePtysOwnParts {
  _socket?: Duplex
  _writeStream?: { _writeQueue: unknown[]; _processWriteQueue(): void }
}

// PLATFORM§29
function writeNoMoreAndOnceNoWriteIsOnItsWay(proc: pty.IPty, then: () => void): void {
  const stream = (proc as unknown as NodePtysOwnParts)._writeStream
  if (!stream) return then()
  stream._processWriteQueue = () => {
    stream._writeQueue.length = 0
  }
  const look = (): void => {
    if (stream._writeQueue.length) setImmediate(look)
    else then()
  }
  look()
}

// PLATFORM§29
function keepItsFdNumberUntilTheLastWriteIsBack(proc: pty.IPty): void {
  const socket = (proc as unknown as NodePtysOwnParts)._socket
  if (!socket) return
  const letGo = socket.destroy
  socket.destroy = (error) => {
    writeNoMoreAndOnceNoWriteIsOnItsWay(proc, () => letGo.call(socket, error))
    return socket
  }
}

interface Served {
  id: number
  proc: pty.IPty
  outlivesKoloft?: OutlivesKoloft
  program?: string
  koloftTakesMore: boolean
  waitsForItsScreen: boolean
  unsent: string[]
  unsentUnits: number
  undrawnUnits: number
  paused: boolean
  logBytesWhenKoloftLeft: number
  spokeSinceTheLastLook: boolean
  atRestSince?: number
  ended?: TerminalEnd
  listening?: Listening
  listener?: Listener
}

export interface ServedTerminals {
  koloftIs(link: Duplex): void
  hasKoloft(): boolean
  keepsTerminalsWithoutKoloft(stopsWhatRestsForMs: number): void
  hangUpAllAndEnd(): void
}

export interface HostHooks {
  told(message: ToHost): void
  koloftLeft(): void
  stoppedAtRest(tabId: string): void
  nothingLeft(): void
}

// ADR-0061 ADR-0062
export function serveTerminals(
  started: Duplex,
  drawing: (hear: ScreensHear) => Screens,
  hooks: HostHooks
): ServedTerminals {
  const served = new Map<number, Served>()
  const waitingForATurn = new Set<Served>()
  let koloft: Duplex | undefined
  let sendingTogether: Duplex | undefined
  let stopsWhatRestsForMs: number | undefined
  let looking: ReturnType<typeof setInterval> | undefined
  let ending = false

  const send = (bytes: Buffer): void => {
    const link = koloft
    if (!link) return
    if (sendingTogether !== link) {
      sendingTogether = link
      link.cork()
      setImmediate(() => {
        if (sendingTogether === link) sendingTogether = undefined
        link.uncork()
      })
    }
    link.write(bytes)
  }

  const endOnceNothingIsLeft = (): void => {
    if (served.size || (!ending && koloft === started)) return
    if (koloft && !ending) koloft.end()
    else hooks.nothingLeft()
  }

  const letFlowOrPause = (t: Served): void => {
    const paused =
      t.unsentUnits > KEPT_FOR_A_BUSY_KOLOFT_UNITS || t.undrawnUnits > NOT_YET_DRAWN_UNITS
    if (paused === t.paused) return
    t.paused = paused
    if (paused) t.proc.pause()
    else t.proc.resume()
  }

  const screens = drawing({
    drawn: (id, units) => {
      const t = served.get(id)
      if (!t) return
      t.undrawnUnits -= units
      letFlowOrPause(t)
    },
    answer: (id, text) => {
      const t = served.get(id)
      if (t && !t.ended && !koloft) t.proc.write(text)
    }
  })

  const sendInTurns = (): void => {
    for (const t of waitingForATurn) {
      if (koloft?.writableNeedDrain) return
      waitingForATurn.delete(t)
      if (!t.koloftTakesMore || t.waitsForItsScreen) continue
      const text = t.unsent.shift()
      if (text !== undefined) {
        send(said(t.id, text))
        t.unsentUnits -= text.length
        letFlowOrPause(t)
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
    letFlowOrPause(t)
  }

  const forgetUnsent = (t: Served): void => {
    t.unsent = []
    t.unsentUnits = 0
    letFlowOrPause(t)
  }

  const hangUp = (t: Served): void => {
    const { proc } = t
    writeNoMoreAndOnceNoWriteIsOnItsWay(proc, () => {
      try {
        proc.kill()
      } catch {}
    })
    setTimeout(() => {
      if (t.ended) return
      try {
        process.kill(-proc.pid, 'SIGKILL')
      } catch {}
    }, HANGUP_GRACE_MS).unref()
  }

  const hangUpAll = (which: (t: Served) => boolean): void => {
    for (const t of served.values()) {
      if (!which(t)) continue
      t.koloftTakesMore = true
      if (!t.ended) hangUp(t)
      takeTurns(t)
    }
    endOnceNothingIsLeft()
  }

  const open = (id: number, o: TerminalToOpen): void => {
    const { cols, rows, outlivesKoloft } = o
    const proc = pty.spawn(o.file, o.args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: o.cwd,
      env: o.env
    })
    keepItsFdNumberUntilTheLastWriteIsBack(proc)
    const t: Served = {
      id,
      proc,
      outlivesKoloft,
      koloftTakesMore: true,
      waitsForItsScreen: false,
      unsent: [],
      unsentUnits: 0,
      undrawnUnits: 0,
      paused: false,
      logBytesWhenKoloftLeft: 0,
      spokeSinceTheLastLook: false
    }
    served.set(id, t)
    if (outlivesKoloft) screens.tell(id, { open: { cols, rows } })
    send(told(id, { opened: { pid: proc.pid } }))
    proc.onData((text) => {
      if (!ONLY_SETS_THE_WINDOW_TITLE.test(text)) t.spokeSinceTheLastLook = true
      if (outlivesKoloft) {
        t.undrawnUnits += text.length
        screens.tell(id, { text })
      }
      if (!koloft) return letFlowOrPause(t)
      keep(t, text)
      takeTurns(t)
    })
    const naming = o.namesItsProgram
      ? setInterval(() => {
          // PLATFORM§29
          const now: unknown = proc.process
          if (typeof now !== 'string' || now === t.program) return
          t.program = now
          send(told(id, { program: now }))
        }, PROGRAM_NAME_POLL_MS)
      : undefined
    proc.onExit((ended) => {
      clearInterval(naming)
      t.listener?.stop()
      if (outlivesKoloft) screens.tell(id, { close: true })
      t.ended = ended
      t.koloftTakesMore = true
      takeTurns(t)
    })
  }

  const obey = (id: number, message: ToHost): void => {
    if (id === THE_HOST_ITSELF) return hooks.told(message)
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
    if ('note' in message) {
      if (t.outlivesKoloft) t.outlivesKoloft.note = message.note
      return
    }
    if ('listen' in message) {
      if (!t.outlivesKoloft) return
      if (isDeepStrictEqual(t.listening, message.listen)) return t.listener?.askNow()
      t.listener?.stop()
      t.listening = message.listen
      t.listener = keepListening(message.listen, () => koloft !== undefined)
      return
    }
    try {
      if ('size' in message) {
        t.proc.resize(message.size.cols, message.size.rows)
        if (t.outlivesKoloft) screens.tell(id, { size: message.size })
      } else if ('flows' in message) {
        t.koloftTakesMore = message.flows
        takeTurns(t)
      }
    } catch {}
  }

  const look = async (): Promise<void> => {
    for (const t of served.values()) {
      if (!t.outlivesKoloft || t.ended) continue
      const spoke = t.spokeSinceTheLastLook
      t.spokeSinceTheLastLook = false
      const rests = !spoke && (await isAtRest(t.proc.pid, t.outlivesKoloft.restsWhen, t.listener))
      if (koloft) return
      if (!rests) t.atRestSince = undefined
      else {
        t.atRestSince ??= Date.now()
        if (Date.now() - t.atRestSince < stopsWhatRestsForMs!) continue
        hooks.stoppedAtRest(t.outlivesKoloft.tabId)
        hangUp(t)
      }
    }
  }

  const koloftLeft = (): void => {
    koloft = undefined
    hooks.koloftLeft()
    const stays = (t: Served): boolean =>
      !ending && stopsWhatRestsForMs !== undefined && !!t.outlivesKoloft && !t.ended
    for (const t of served.values()) {
      t.waitsForItsScreen = false
      if (!stays(t)) continue
      t.koloftTakesMore = true
      t.atRestSince = undefined
      t.logBytesWhenKoloftLeft = bytesIn(t.outlivesKoloft!.restsWhen)
      t.listener?.askNow()
      forgetUnsent(t)
    }
    if (stopsWhatRestsForMs !== undefined)
      looking = setInterval(
        () => void look(),
        Math.min(LOOKS_FOR_REST_AT_MOST_EVERY_MS, stopsWhatRestsForMs / 4)
      )
    hangUpAll((t) => !stays(t))
  }

  const listenTo = (link: Duplex): void => {
    koloft = link
    clearInterval(looking)
    const read = readFrames((kind, id, body) => {
      if (kind !== SAID) return obey(id, JSON.parse(body) as ToHost)
      const t = served.get(id)
      if (t && !t.ended) t.proc.write(body)
    })
    link.on('data', read)
    link.on('drain', sendInTurns)
    link.on('error', () => {})
    link.on('close', () => koloft === link && koloftLeft())
  }

  listenTo(started)

  return {
    hasKoloft: () => !!koloft,
    koloftIs: (link) => {
      listenTo(link)
      const holds = [...served.values()].filter((t) => t.outlivesKoloft && !t.ended)
      const message: FromHost = {
        hostPid: process.pid,
        holds: holds.map((t) => ({
          id: t.id,
          pid: t.proc.pid,
          cols: t.proc.cols,
          rows: t.proc.rows,
          note: t.outlivesKoloft!.note,
          program: t.program,
          logBytesWhenKoloftLeft: t.logBytesWhenKoloftLeft
        }))
      }
      send(told(THE_HOST_ITSELF, message))
      for (const t of holds) {
        t.waitsForItsScreen = true
        screens.whenDrawn(t.id, (screen) => {
          if (koloft !== link) return
          t.waitsForItsScreen = false
          t.unsent.unshift(screen)
          t.unsentUnits += screen.length
          takeTurns(t)
        })
      }
      endOnceNothingIsLeft()
    },
    keepsTerminalsWithoutKoloft: (ms) => {
      stopsWhatRestsForMs = ms
    },
    hangUpAllAndEnd: () => {
      ending = true
      hangUpAll(() => true)
    }
  }
}
