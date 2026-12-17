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

export function linesBeforeThePrompt(printed: string, typedFirst: string): string {
  const ends = [printed.search(LINE_EDITOR_STARTS_READING), printed.indexOf(typedFirst)]
  const upTo = printed.slice(0, Math.min(printed.length, ...ends.filter((at) => at >= 0)))
  return upTo.slice(0, upTo.lastIndexOf('\n') + 1)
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
