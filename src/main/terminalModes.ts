const MODE_SET = /\x1b\[\?([\d;]+)([hl])|\x1b([=>c])/g
const UNFINISHED_MODE_SET = /^\x1b(?:\[(?:\?[\d;]*)?)?$/
const ALTERNATE_SCREENS = ['1049', '1047', '47']
const SCREEN = 'screen'
const KEYPAD = 'keypad'
const SYNCHRONIZED_OUTPUT = '2026'
const FULL_RESET = 'c'

// CC§39 CODEX§42 AGY§38 PLATFORM§83
export class TerminalModes {
  private readonly lastSet = new Map<string, string>()
  private tail = ''

  read(data: string): void {
    const text = this.tail + data
    this.scan(text)
    const unfinished = text.slice(text.lastIndexOf('\x1b'))
    this.tail = UNFINISHED_MODE_SET.test(unfinished) ? unfinished : ''
  }

  replay(): string {
    const screen = this.lastSet.get(SCREEN)
    let out = screen?.endsWith('h') ? screen : ''
    for (const [key, set] of this.lastSet) if (key !== SCREEN) out += set
    return out
  }

  private scan(text: string): void {
    for (const m of text.matchAll(MODE_SET)) {
      if (m[3] === FULL_RESET) this.lastSet.clear()
      else if (m[3]) this.setLast(KEYPAD, `\x1b${m[3]}`)
      else
        for (const mode of m[1].split(';')) {
          if (mode === SYNCHRONIZED_OUTPUT) continue
          this.setLast(ALTERNATE_SCREENS.includes(mode) ? SCREEN : mode, `\x1b[?${mode}${m[2]}`)
        }
    }
  }

  private setLast(key: string, sequence: string): void {
    this.lastSet.delete(key)
    this.lastSet.set(key, sequence)
  }
}
