import type { Worker } from 'worker_threads'
import type { FromScreens, ToScreens } from './screenWorker'

export interface ScreensHear {
  drawn(id: number, units: number): void
  answer(id: number, text: string): void
}

export class Screens {
  private readonly awaited = new Map<number, (screen: string) => void>()
  private readonly saidWhileItDraws = new Map<number, string>()
  private readonly beingDrawn = new Map<number, number>()
  private ended = false
  private count = 0

  constructor(
    private readonly worker: Pick<Worker, 'on' | 'postMessage'>,
    private readonly hear: ScreensHear
  ) {
    worker.on('message', ([id, message]: [number, FromScreens]) => {
      if ('drawn' in message) {
        this.beingDrawn.set(id, this.beingDrawn.get(id)! - message.drawn)
        if (!this.drawWhatWasSaid(id)) {
          this.saidWhileItDraws.delete(id)
          this.beingDrawn.delete(id)
        }
        hear.drawn(id, message.drawn)
      } else if ('answer' in message) hear.answer(id, message.answer)
      else {
        this.awaited.get(message.snapshot)?.(message.as)
        this.awaited.delete(message.snapshot)
      }
    })
    worker.on('exit', () => this.nothingIsDrawnAnyMore())
  }

  private nothingIsDrawnAnyMore(): void {
    this.ended = true
    for (const [id, units] of this.beingDrawn)
      this.hear.drawn(id, units + (this.saidWhileItDraws.get(id)?.length ?? 0))
    for (const then of this.awaited.values()) then('')
    this.awaited.clear()
  }

  tell(id: number, message: Exclude<ToScreens, { snapshot: number }>): void {
    if (this.ended) {
      if ('text' in message) this.hear.drawn(id, message.text.length)
      return
    }
    if ('text' in message) {
      const said = this.saidWhileItDraws.get(id)
      this.saidWhileItDraws.set(id, (said ?? '') + message.text)
      if (said === undefined) this.drawWhatWasSaid(id)
      return
    }
    this.drawWhatWasSaid(id)
    this.worker.postMessage([id, message])
  }

  whenDrawn(id: number, then: (screen: string) => void): void {
    if (this.ended) return then('')
    const snapshot = ++this.count
    this.awaited.set(snapshot, then)
    this.drawWhatWasSaid(id)
    this.worker.postMessage([id, { snapshot }])
  }

  private drawWhatWasSaid(id: number): boolean {
    const text = this.saidWhileItDraws.get(id)
    if (!text) return false
    this.saidWhileItDraws.set(id, '')
    this.beingDrawn.set(id, (this.beingDrawn.get(id) ?? 0) + text.length)
    this.worker.postMessage([id, { text }])
    return true
  }
}
