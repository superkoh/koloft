import type { BackendId, SkipAsksAnswer } from '@shared/types'

interface SkipAsksDeps {
  answered(): boolean
  show(agent: BackendId | null): void
  save(answer: SkipAsksAnswer): void
}

interface OpenQuestion {
  agent: BackendId
  starts: Promise<boolean>
  close(starts: boolean): void
}

export class SkipAsksQuestion {
  private open: OpenQuestion | undefined

  constructor(private d: SkipAsksDeps) {}

  async mayStart(agent: BackendId, wouldStart: () => Promise<boolean>): Promise<boolean> {
    if (this.d.answered() || !(await wouldStart()) || this.d.answered()) return true
    this.open ??= this.ask(agent)
    return this.open.starts
  }

  askedAbout(): BackendId | null {
    return this.open?.agent ?? null
  }

  answer(answer: SkipAsksAnswer): void {
    if (!this.open) return
    this.d.save(answer)
    this.close(true)
  }

  callOff(): void {
    this.close(false)
  }

  private ask(agent: BackendId): OpenQuestion {
    let close: OpenQuestion['close'] = () => {}
    const starts = new Promise<boolean>((resolve) => (close = resolve))
    this.d.show(agent)
    return { agent, starts, close }
  }

  private close(starts: boolean): void {
    const was = this.open
    this.open = undefined
    this.d.show(null)
    was?.close(starts)
  }
}
