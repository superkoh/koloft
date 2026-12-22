import type { Terminal, Terminals } from '../../../src/main/terminals/terminalHost'
import type { TerminalEnd, TerminalToOpen } from '../../../src/main/terminals/wire'

export class FakeTerminal implements Terminal {
  readonly pid = process.pid
  readonly written: string[] = []
  timesHungUp = 0
  cols: number
  rows: number
  private hearData: ((text: string) => void)[] = []
  private hearProgram: ((name: string) => void)[] = []
  private hearExit: ((end: TerminalEnd) => void)[] = []

  constructor(readonly asked: TerminalToOpen) {
    this.cols = asked.cols
    this.rows = asked.rows
  }

  oncePidIsKnown(then: (pid: number) => void): void {
    then(this.pid)
  }

  onData(then: (text: string) => void): void {
    this.hearData.push(then)
  }

  onProgram(then: (name: string) => void): void {
    this.hearProgram.push(then)
  }

  onExit(then: (end: TerminalEnd) => void): void {
    this.hearExit.push(then)
  }

  write(text: string): void {
    this.written.push(text)
  }

  resize(cols: number, rows: number): void {
    this.cols = cols
    this.rows = rows
  }

  pause(): void {}

  resume(): void {}

  hangUp(): void {
    this.timesHungUp++
  }

  says(text: string): void {
    for (const then of this.hearData) then(text)
  }

  nowRuns(program: string): void {
    for (const then of this.hearProgram) then(program)
  }

  ends(end: TerminalEnd): void {
    for (const then of this.hearExit) then(end)
  }
}

export class FakeTerminals implements Terminals {
  readonly opened: FakeTerminal[] = []

  open(asked: TerminalToOpen): FakeTerminal {
    const terminal = new FakeTerminal(asked)
    this.opened.push(terminal)
    return terminal
  }

  get last(): FakeTerminal {
    return this.opened.at(-1)!
  }
}
