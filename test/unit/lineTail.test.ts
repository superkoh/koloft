import { afterEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { LineTail } from '../../src/main/lineTail'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function logFile(text: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-linetail-'))
  dirs.push(dir)
  const file = path.join(dir, 'log.jsonl')
  fs.writeFileSync(file, text)
  return file
}

describe('reading a log as it grows', () => {
  it('hands on every whole line of a backlog larger than one read, a line longer than one read and multi-byte characters across the read edges included, and keeps an unfinished last line for later', () => {
    const lines = Array.from({ length: 700 }, (_, i) => `${i} ${'日本語'.repeat(1000 + (i % 7))}`)
    lines.unshift(`${'x'.repeat(4 * 1024 * 1024 - 1)}日本`)
    lines.splice(350, 0, `long ${'x'.repeat(9 * 1024 * 1024)}`)
    const file = logFile(`${lines.join('\n')}\n{"half":`)
    const seen: string[] = []
    const tail = new LineTail(file, (line) => seen.push(line))
    tail.read()
    expect(seen).toEqual(lines)
    tail.read()
    expect(seen).toHaveLength(lines.length)
    fs.appendFileSync(file, '1}\n')
    tail.read()
    expect(seen.at(-1)).toBe('{"half":1}')
    expect(seen).toHaveLength(lines.length + 1)
  })

  it('leaves the lines after one that throws for the next read, and never hands on the throwing line twice', () => {
    const file = logFile('one\nbad\ntwo\nthree\n')
    const seen: string[] = []
    const tail = new LineTail(file, (line) => {
      if (line === 'bad') throw new Error('bad line')
      seen.push(line)
    })
    expect(() => tail.read()).toThrow('bad line')
    expect(seen).toEqual(['one'])
    tail.read()
    expect(seen).toEqual(['one', 'two', 'three'])
  })
})
