import fs from 'fs'

const READ_CHUNK_BYTES = 4 * 1024 * 1024
const NEWLINE = 0x0a

export class LineTail {
  private unfinished: Buffer[] = []
  private readAt: number

  constructor(
    readonly file: string,
    private onLine: (line: string) => void,
    private offset = 0
  ) {
    this.readAt = offset
  }

  read(): void {
    if ((fs.statSync(this.file, { throwIfNoEntry: false })?.size ?? 0) <= this.readAt) return
    let fd: number
    try {
      fd = fs.openSync(this.file, 'r')
    } catch {
      return
    }
    try {
      const size = fs.fstatSync(fd).size
      const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES)
      while (this.readAt < size) {
        const got = fs.readSync(
          fd,
          chunk,
          0,
          Math.min(chunk.length, size - this.readAt),
          this.readAt
        )
        if (got === 0) return
        this.readAt += got
        const piece = Buffer.from(chunk.subarray(0, got))
        let start = 0
        for (let end = piece.indexOf(NEWLINE); end >= 0; end = piece.indexOf(NEWLINE, start)) {
          const bytes = Buffer.concat([...this.unfinished, piece.subarray(start, end)])
          this.unfinished = []
          this.offset += bytes.length + 1
          start = end + 1
          const line = bytes.toString('utf8')
          if (line) this.onLine(line)
        }
        if (start < got) this.unfinished.push(piece.subarray(start))
      }
    } catch (err) {
      this.unfinished = []
      this.readAt = this.offset
      throw err
    } finally {
      fs.closeSync(fd)
    }
  }
}
