export const KOLOFTS_FD = 3
export const HANGUP_GRACE_MS = 10_000
export const SAID = 0
const TOLD = 1
export const THE_HOST_ITSELF = 0

const HEADER_BYTES = 9

export type RestsWhen =
  'it-runs-nothing' | 'by-what-it-hears' | { log: string; saysItsState: string; isAtRest: string }

export interface HeardRule {
  heard: string
  isAtRest: string
}

export const EACH_ID = '{id}'

export interface ListeningToEach {
  heard: string
  idsIn: string
  id: string
  noneWhen: string
  asks: string[]
  rests: HeardRule[]
}

export interface Listening {
  url: string
  headers: Record<string, string>
  says: string[]
  asks: string[]
  rests: HeardRule[]
  eachOf?: ListeningToEach
}

export interface OutlivesKoloft {
  tabId: string
  restsWhen: RestsWhen
  note: string
}

export interface TerminalToOpen {
  file: string
  args: string[]
  cwd: string
  env: Record<string, string>
  cols: number
  rows: number
  namesItsProgram: boolean
  outlivesKoloft?: OutlivesKoloft
}

export interface HeldTerminal {
  id: number
  pid: number
  cols: number
  rows: number
  note: string
  program?: string
  logBytesWhenKoloftLeft: number
}

export interface TerminalEnd {
  exitCode: number
  signal?: number
}

export interface Settling {
  folder: string
  koloftPid: number
  stopsWhatRestsForMs: number
}

export type ToHost =
  | { open: TerminalToOpen }
  | { size: { cols: number; rows: number } }
  | { flows: boolean }
  | { hangUp: true }
  | { note: string }
  | { listen: Listening }
  | { settle: Settling }
  | { adoptableWith: { key: string } }
  | { takeBackBy: { koloftPid: number } }
  | { browserControlOn: number | null }
  | { keepsTheMacAwake: boolean }

export type FromHost =
  | { opened: { pid: number } }
  | { program: string }
  | { ended: TerminalEnd }
  | { holds: HeldTerminal[]; hostPid: number }
  | { browserControlThrough: number }

// ADR-0062
export const socketOf = (hostPid: number): string => `${hostPid}.sock`
export const holderFileOf = (hostPid: number): string => `${hostPid}.koloft`
export const stoppedAtRestFileOf = (tabId: string): string => `${tabId}.rested`
// PLATFORM§96
export const STOPPED_BY_MACOS = 'stopped-by-macos'

// ADR-0062 PLATFORM§95
export const BOTH_ENDS_PROVE_THE_KEY = {
  ciphers: 'ECDHE-PSK-CHACHA20-POLY1305',
  minVersion: 'TLSv1.2',
  maxVersion: 'TLSv1.2'
} as const

function frame(kind: number, terminal: number, body: string): Buffer {
  const length = Buffer.byteLength(body)
  const out = Buffer.allocUnsafe(HEADER_BYTES + length)
  out.writeUInt32BE(length, 0)
  out.writeUInt8(kind, 4)
  out.writeUInt32BE(terminal, 5)
  out.write(body, HEADER_BYTES)
  return out
}

export const said = (terminal: number, text: string): Buffer => frame(SAID, terminal, text)

export const told = (terminal: number, message: ToHost | FromHost): Buffer =>
  frame(TOLD, terminal, JSON.stringify(message))

export function throwingOnlyLater(run: () => void): void {
  try {
    run()
  } catch (error) {
    setImmediate(() => {
      throw error
    })
  }
}

export function readFrames(
  each: (kind: number, terminal: number, body: string) => void
): (chunk: Buffer) => void {
  let waiting: Buffer[] = []
  let waitingBytes = 0
  let nextFrameBytes = HEADER_BYTES
  return (chunk) => {
    waiting.push(chunk)
    waitingBytes += chunk.length
    if (waitingBytes < nextFrameBytes) return
    const all = waiting.length > 1 ? Buffer.concat(waiting) : chunk
    let at = 0
    nextFrameBytes = HEADER_BYTES
    while (all.length - at >= HEADER_BYTES) {
      const start = at + HEADER_BYTES
      const end = start + all.readUInt32BE(at)
      if (all.length < end) {
        nextFrameBytes = end - at
        break
      }
      const kind = all.readUInt8(at + 4)
      const terminal = all.readUInt32BE(at + 5)
      at = end
      throwingOnlyLater(() => each(kind, terminal, all.toString('utf8', start, end)))
    }
    waiting = [all.subarray(at)]
    waitingBytes = all.length - at
  }
}
