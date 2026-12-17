import { stripTerminalCodes } from '@core/terminalCodes'

const OUTPUT_START = ']7600;koloft-sign-in'
const OUTPUT_START_SEEN = `\x1b${OUTPUT_START}\x07`
export const MARK_OUTPUT_START = `printf '\\033${OUTPUT_START}\\007'`
const OUTPUT_END = ']7600;koloft-sign-in-end'
const OUTPUT_END_SEEN = `\x1b${OUTPUT_END}\x07`
export const MARK_OUTPUT_END = `printf '\\033${OUTPUT_END}\\007'`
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

// PLATFORM§2
const LINE_EDITOR_STARTS_READING = /\x1b\[\?(?:2004|1034)h/
const DRAWN_BY_A_LINE_EDITOR = /[\x00-\x08\x0b-\x1f\x7f]/

export function plainLinesBeforeThePrompt(printed: string, typed: readonly string[]): string {
  const reads = printed.search(LINE_EDITOR_STARTS_READING)
  return (reads < 0 ? printed : printed.slice(0, reads))
    .split('\n')
    .slice(0, -1)
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line.trim() && !DRAWN_BY_A_LINE_EDITOR.test(line) && !typed.includes(line))
    .slice(-TAIL_LINES)
    .join('\n')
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

export function plainTerminalTail(printed: string): string {
  return stripTerminalCodes(printed.replace(OSC_SEQUENCE, ''))
    .replace(/\r+\n/g, '\n')
    .split('\n')
    .map((line) => line.slice(line.lastIndexOf('\r') + 1).replace(CONTROL_BUT_TAB, ''))
    .filter((line) => line.trim())
    .slice(-TAIL_LINES)
    .join('\n')
}
