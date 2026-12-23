import { execFile } from 'child_process'
import fs from 'fs'
import type { Listener } from './listening'
import type { RestsWhen } from './wire'

const LOG_END_READ_BYTES = 256 * 1024
const PGREP_FOUND_NOTHING = 1

function endOf(file: string): string {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)
  try {
    const { size } = fs.fstatSync(fd)
    const length = Math.min(size, LOG_END_READ_BYTES)
    const end = Buffer.alloc(length)
    fs.readSync(fd, end, 0, length, size - length)
    return end.toString('utf8')
  } finally {
    fs.closeSync(fd)
  }
}

function runsNothing(pid: number): Promise<boolean> {
  return new Promise((resolve) =>
    execFile('pgrep', ['-P', String(pid)], (error) => resolve(error?.code === PGREP_FOUND_NOTHING))
  )
}

// ADR-0062
export async function isAtRest(
  pid: number,
  when: RestsWhen,
  listener: Listener | undefined
): Promise<boolean> {
  if (when === 'it-runs-nothing') return runsNothing(pid)
  if (when === 'by-what-it-hears') return listener ? listener.atRest() : true
  try {
    const saysItsState = new RegExp(when.saysItsState)
    const last = endOf(when.log)
      .split('\n')
      .findLast((line) => saysItsState.test(line))
    return last !== undefined && new RegExp(when.isAtRest).test(last)
  } catch {
    return false
  }
}

export function bytesIn(when: RestsWhen): number {
  if (typeof when === 'string') return 0
  try {
    return fs.statSync(when.log).size
  } catch {
    return 0
  }
}
