import type { Worker } from 'worker_threads'
import type { FromScreens, ToScreens } from './screenWorker'

export interface ScreensHear {
  drawn(id: number, units: number): void
  answer(id: number, text: string): void
}

export class Screens {
  private readonly awaited = new Map<number, (screen: string) => void>()
  private readonly saidWhileItDraws = new Map<number, string>()
  private count = 0

  constructor(
    private readonly worker: Pick<Worker, 'on' | 'postMessage'>,
    hear: ScreensHear
  ) {
    worker.on('message', ([id, message]: [number, FromScreens]) => {
      if ('drawn' in message) {
        if (!this.drawWhatWasSaid(id)) this.saidWhileItDraws.delete(id)
        hear.drawn(id, message.drawn)
      } else if ('answer' in message) hear.answer(id, message.answer)
      else {
        this.awaited.get(message.snapshot)?.(message.as)
        this.awaited.delete(message.snapshot)
      }
    })
  }

  tell(id: number, message: Exclude<ToScreens, { snapshot: number }>): void {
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
    const snapshot = ++this.count
    this.awaited.set(snapshot, then)
    this.drawWhatWasSaid(id)
    this.worker.postMessage([id, { snapshot }])
  }

  private drawWhatWasSaid(id: number): boolean {
    const text = this.saidWhileItDraws.get(id)
    if (!text) return false
    this.saidWhileItDraws.set(id, '')
    this.worker.postMessage([id, { text }])
    return true
  }
}
