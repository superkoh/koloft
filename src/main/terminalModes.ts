const MODE_SET = /\x1b\[\?([\d;]+)([hl])|\x1b([=>c])/g
const MODE_SET_SPLIT_ACROSS_READS_KEPT = 32
const ALTERNATE_SCREENS = ['1049', '1047', '47']
const SYNCHRONIZED_OUTPUT = '2026'
const KEYPAD_FOR_APPLICATIONS = '='
const FULL_RESET = 'c'

// CC§39 CODEX§42 AGY§38 PLATFORM§83
export class TerminalModes {
  private readonly modes = new Map<string, 'h' | 'l'>()
  private keypadForApplications = false
  private tail = ''

  read(data: string): void {
    const text = this.tail + data
    for (const m of text.matchAll(MODE_SET)) {
      if (m[3] === FULL_RESET) {
        this.modes.clear()
        this.keypadForApplications = false
      } else if (m[3]) this.keypadForApplications = m[3] === KEYPAD_FOR_APPLICATIONS
      else for (const mode of m[1].split(';')) this.modes.set(mode, m[2] as 'h' | 'l')
    }
    this.tail = text.slice(-MODE_SET_SPLIT_ACROSS_READS_KEPT)
  }

  replay(): string {
    const screen = ALTERNATE_SCREENS.find((mode) => this.modes.get(mode) === 'h')
    let out = screen ? `\x1b[?${screen}h` : ''
    for (const [mode, set] of this.modes)
      if (mode !== SYNCHRONIZED_OUTPUT && !ALTERNATE_SCREENS.includes(mode))
        out += `\x1b[?${mode}${set}`
    return this.keypadForApplications ? out + '\x1b' + KEYPAD_FOR_APPLICATIONS : out
  }
}
