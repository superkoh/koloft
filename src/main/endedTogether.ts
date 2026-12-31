import type { AttentionEvent } from '@shared/types'

export const SESSIONS_ENDED_WITHIN_ARE_TOLD_TOGETHER_MS = 3000

export class EndedTogether {
  private waiting: AttentionEvent[] = []

  constructor(private readonly tell: (events: AttentionEvent[]) => void) {}

  ended(event: AttentionEvent): void {
    this.waiting.push(event)
    if (this.waiting.length > 1) return
    setTimeout(() => {
      const events = this.waiting
      this.waiting = []
      this.tell(events)
    }, SESSIONS_ENDED_WITHIN_ARE_TOLD_TOGETHER_MS)
  }
}
