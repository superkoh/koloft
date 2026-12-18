import os from 'os'
import { stripTerminalCodes } from '@core/terminalCodes'
import { INSTALL_ENDED_SEEN } from './toolInstall'

const OUTPUT_START = ']7600;koloft-sign-in'
const OUTPUT_START_SEEN = `\x1b${OUTPUT_START}\x07`
export const MARK_OUTPUT_START = `printf '\\033${OUTPUT_START}\\007'`
const OUTPUT_END = ']7600;koloft-sign-in-end'
const OUTPUT_END_SEEN = `\x1b${OUTPUT_END}\x07`
export const MARK_OUTPUT_END = `printf '\\033${OUTPUT_END}\\007'`
const LAUNCHED = ']7600;koloft-sign-in-launched'
const LAUNCHED_SEEN = `\x1b${LAUNCHED}\x07`
export const MARK_LAUNCHED = `printf '\\033${LAUNCHED}\\007'`
// PLATFORM§2
const LINE_EDITOR_STARTS_READING = ['\x1b[?2004h', '\x1b[?1034h']
const LONGEST_MARK = Math.max(LAUNCHED_SEEN.length, INSTALL_ENDED_SEEN.length)
const OSC_SEQUENCE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
const CONTROL_BUT_TAB = /[\x00-\x08\x0b-\x1f\x7f]/g
const KEPT_OUTPUT_MAX = 8192
const TAIL_LINES = 8

export function afterOutputStart(seen: string): string | null {
  const at = seen.indexOf(OUTPUT_START_SEEN)
  return at < 0 ? null : seen.slice(at + OUTPUT_START_SEEN.length)
}

export function beforeOutputEnd(printed: string): string | null {
  const at = printed.indexOf(OUTPUT_END_SEEN)
  return at < 0 ? null : printed.slice(0, at)
}

export function outputStartCarry(seen: string): string {
  return seen.slice(1 - OUTPUT_START_SEEN.length)
}

export class SignInOutput {
  private started = false
  private buf = ''

  feed(data: string): void {
    if (!this.started) {
      const seen = this.buf + data
      const rest = afterOutputStart(seen)
      if (rest === null) {
        this.buf = outputStartCarry(seen)
        return
      }
      this.started = true
      this.buf = ''
      data = rest
    }
    this.buf = (this.buf + data).slice(-KEPT_OUTPUT_MAX)
  }

  tail(): string {
    return plainTerminalTail(this.buf)
  }
}

function screenLines(printed: string): string[] {
  return stripTerminalCodes(printed.replace(OSC_SEQUENCE, ''))
    .replace(/\r+\n/g, '\n')
    .split('\n')
    .map((line) => line.slice(line.lastIndexOf('\r') + 1).replace(CONTROL_BUT_TAB, ''))
}

export function plainTerminalTail(printed: string): string {
  return screenLines(printed)
    .filter((line) => line.trim())
    .slice(-TAIL_LINES)
    .join('\n')
}

class KeptOutput {
  text = ''
  private cut = false

  add(data: string): number {
    const searchFrom = Math.max(0, this.text.length - LONGEST_MARK)
    this.text += data
    return searchFrom
  }

  endAt(at: number): string {
    const rest = this.text.slice(at)
    this.text = this.text.slice(0, at)
    return rest
  }

  keepTail(): void {
    if (this.text.length <= KEPT_OUTPUT_MAX) return
    this.text = this.text.slice(-KEPT_OUTPUT_MAX)
    this.cut = true
  }

  wholeLines(upTo = this.text.length): string[] {
    const lines = screenLines(this.text.slice(0, upTo))
    return this.cut ? lines.slice(1) : lines
  }
}

function namesTheUserOrThisMac(): RegExp {
  const host = os.hostname()
  const names = [os.userInfo().username, host, host.split('.')[0]]
    .filter(Boolean)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(`(?:^|[^\\w-])(?:${names.join('|')})(?![\\w-])`, 'i')
}

function safeToShow(lines: string[]): string {
  const home = os.homedir()
  const names = namesTheUserOrThisMac()
  return lines
    .map((line) => line.split(home).join('~'))
    .filter((line) => line.trim() && !names.test(line))
    .slice(-TAIL_LINES)
    .join('\n')
}

export class ShellBeforeSignIn {
  private readonly shell = new KeptOutput()
  private linesBeforeItsPrompt: string[] | null = null
  private install: KeptOutput | null = null
  private installEnded = false

  constructor(private readonly typed: readonly string[]) {}

  get launched(): boolean {
    return this.install !== null
  }

  feed(data: string): void {
    if (this.install) {
      if (this.installEnded) return
      const from = this.install.add(data)
      const at = this.install.text.indexOf(INSTALL_ENDED_SEEN, from)
      if (at >= 0) {
        this.install.endAt(at)
        this.installEnded = true
      } else this.install.keepTail()
      return
    }
    const from = this.shell.add(data)
    const at = this.shell.text.indexOf(LAUNCHED_SEEN, from)
    if (!this.linesBeforeItsPrompt) {
      const before = at < 0 ? this.shell.text : this.shell.text.slice(0, at)
      const reads = LINE_EDITOR_STARTS_READING.map((signal) => before.indexOf(signal, from))
        .filter((found) => found >= 0)
        .sort((a, b) => a - b)[0]
      if (reads !== undefined) this.linesBeforeItsPrompt = this.shell.wholeLines(reads)
    }
    if (at < 0) return this.shell.keepTail()
    const rest = this.shell.endAt(at).slice(LAUNCHED_SEEN.length)
    this.install = new KeptOutput()
    this.feed(rest)
  }

  tail(): string {
    if (this.install) return safeToShow(this.install.wholeLines())
    const lines = this.linesBeforeItsPrompt ?? this.shell.wholeLines()
    return safeToShow(
      lines
        .slice(0, -1)
        .filter(
          (line) => !this.typed.some((typed) => line.includes(typed) || typed.includes(line.trim()))
        )
    )
  }
}
