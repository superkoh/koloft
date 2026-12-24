import { HostedTerminal, type Terminals } from '../../../src/main/terminals/terminalHost'
import type { TerminalToOpen } from '../../../src/main/terminals/wire'

export const HOLDER_FILE = '/koloft/terminal-hosts/4242.koloft'

export class FakeTerminal extends HostedTerminal {
  readonly written: string[] = []
  readonly notes: string[] = []
  timesHungUp = 0

  constructor(readonly asked: TerminalToOpen) {
    super(
      asked,
      () => {},
      () => {},
      () => undefined
    )
    this.opened(process.pid)
  }

  override write(text: string): void {
    this.written.push(text)
  }

  override hangUp(): void {
    this.timesHungUp++
  }

  override noteIs(note: string): void {
    this.notes.push(note)
  }
}

export class FakeTerminals implements Terminals {
  readonly opened: FakeTerminal[] = []

  holderFile(): string {
    return HOLDER_FILE
  }

  open(asked: TerminalToOpen): FakeTerminal {
    const terminal = new FakeTerminal(asked)
    this.opened.push(terminal)
    return terminal
  }

  get last(): FakeTerminal {
    return this.opened.at(-1)!
  }
}
