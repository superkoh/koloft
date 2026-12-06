import fs from 'fs'

const READ_CHUNK_BYTES = 4 * 1024 * 1024
const NEWLINE = 0x0a

export class LineTail {
  constructor(
    readonly file: string,
    private onLine: (line: string) => void,
    private offset = 0
  ) {}

  read(): void {
    if ((fs.statSync(this.file, { throwIfNoEntry: false })?.size ?? 0) <= this.offset) return
    let fd: number
    try {
      fd = fs.openSync(this.file, 'r')
    } catch {
      return
    }
    try {
      const size = fs.fstatSync(fd).size
      let unfinished = Buffer.alloc(0)
      while (this.offset + unfinished.length < size) {
        const chunk = Buffer.alloc(
          Math.min(READ_CHUNK_BYTES, size - this.offset - unfinished.length)
        )
        const got = fs.readSync(fd, chunk, 0, chunk.length, this.offset + unfinished.length)
        if (got === 0) return
        const data = Buffer.concat([unfinished, chunk.subarray(0, got)])
        let start = 0
        for (let end = data.indexOf(NEWLINE); end >= 0; end = data.indexOf(NEWLINE, start)) {
          const line = data.toString('utf8', start, end)
          this.offset += end + 1 - start
          start = end + 1
          if (line) this.onLine(line)
        }
        unfinished = data.subarray(start)
      }
    } finally {
      fs.closeSync(fd)
    }
  }
}
