import fs from 'fs'
import { envMs } from '@core/agent/sessionRuntime'

const APPEND_READ_CHUNK_BYTES = envMs('KOLOFT_APPEND_READ_CHUNK_BYTES', 256 * 1024)

export interface AppendCursor {
  offset: number
  tail: Buffer[]
}

export async function readAppendedLines(
  file: string,
  size: number,
  cur: AppendCursor
): Promise<string[] | null> {
  let newBytes: Buffer
  let fh: fs.promises.FileHandle | undefined
  try {
    fh = await fs.promises.open(file, 'r')
    const len = Math.min(size - cur.offset, APPEND_READ_CHUNK_BYTES)
    newBytes = Buffer.allocUnsafe(len)
    const { bytesRead } = await fh.read(newBytes, 0, len, cur.offset)
    if (bytesRead < len) newBytes = Buffer.from(newBytes.subarray(0, bytesRead))
  } catch {
    return null
  } finally {
    await fh?.close()
  }
  return linesIn(newBytes, cur)
}

export function readAppendedLinesNow(file: string, cur: AppendCursor): string[] {
  const fd = fs.openSync(file, 'r')
  try {
    const unread = Buffer.alloc(Math.max(0, fs.fstatSync(fd).size - cur.offset))
    const bytesRead = fs.readSync(fd, unread, 0, unread.length, cur.offset)
    return linesIn(unread.subarray(0, bytesRead), cur)
  } finally {
    fs.closeSync(fd)
  }
}

function linesIn(newBytes: Buffer, cur: AppendCursor): string[] {
  if (!newBytes.length) return []
  cur.offset += newBytes.length
  const lastNl = newBytes.lastIndexOf(0x0a)
  if (lastNl === -1) {
    cur.tail = [...cur.tail, newBytes]
    return []
  }
  const done = newBytes.subarray(0, lastNl)
  const buf = cur.tail.length ? Buffer.concat([...cur.tail, done]) : done
  cur.tail = lastNl + 1 < newBytes.length ? [Buffer.from(newBytes.subarray(lastNl + 1))] : []
  return buf.toString('utf8').split('\n')
}
