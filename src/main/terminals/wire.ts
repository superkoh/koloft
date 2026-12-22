export const SAID = 0
export const TOLD = 1

const HEADER_BYTES = 9

export interface TerminalToOpen {
  file: string
  args: string[]
  cwd: string
  env: Record<string, string>
  cols: number
  rows: number
  namesItsProgram: boolean
}

export interface TerminalEnd {
  exitCode: number
  signal?: number
}

export type ToHost =
  | { open: TerminalToOpen }
  | { size: { cols: number; rows: number } }
  | { flows: boolean }
  | { hangUp: true }

export type FromHost = { opened: { pid: number } } | { program: string } | { ended: TerminalEnd }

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

export function readFrames(
  each: (kind: number, terminal: number, body: string) => void
): (chunk: Buffer) => void {
  let rest: Buffer = Buffer.alloc(0)
  return (chunk) => {
    const all = rest.length ? Buffer.concat([rest, chunk]) : chunk
    let at = 0
    while (all.length - at >= HEADER_BYTES) {
      const start = at + HEADER_BYTES
      const end = start + all.readUInt32BE(at)
      if (all.length < end) break
      const kind = all.readUInt8(at + 4)
      const terminal = all.readUInt32BE(at + 5)
      at = end
      each(kind, terminal, all.toString('utf8', start, end))
    }
    rest = all.subarray(at)
  }
}
