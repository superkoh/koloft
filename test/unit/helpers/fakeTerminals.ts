import { HostedTerminal, type Terminals } from '../../../src/main/terminals/terminalHost'
import type { TerminalToOpen } from '../../../src/main/terminals/wire'

export class FakeTerminal extends HostedTerminal {
  readonly written: string[] = []
  timesHungUp = 0

  constructor(readonly asked: TerminalToOpen) {
    super(
      asked,
      () => {},
      () => {}
    )
    this.opened(process.pid)
  }

  override write(text: string): void {
    this.written.push(text)
  }

  override hangUp(): void {
    this.timesHungUp++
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
