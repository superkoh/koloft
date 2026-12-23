import { turnErrorLine } from '@shared/turns'
import { nonEmptyString, record } from '@core/unknownValue'
import type { StoredAsk } from '@agents/kit/main/keyAnswers'

export type UnseenTurnNews =
  | { turn: 'working' | 'gone' }
  | { turn: 'approval'; ask: StoredAsk }
  | { turn: 'ended'; failed?: string }

export interface AskOfThread {
  threadId: string
  ask: StoredAsk
}

// CODEX§21
export class UnseenTurns {
  private running = new Map<string, Map<string | number, AskOfThread>>()

  constructor(private tell: (rootThreadId: string, news: UnseenTurnNews) => void) {}

  leftBehind(root: string, asks: AskOfThread[]): void {
    this.running.set(root, new Map(asks.map((a) => [a.ask.id, a])))
  }

  started(root: string): void {
    this.running.set(root, new Map())
    this.tellNow(root)
  }

  backOnScreen(root: string): void {
    this.running.delete(root)
  }

  runs(root: string): boolean {
    return this.running.has(root)
  }

  now(): { threadId: string; asks: boolean }[] {
    return [...this.running].map(([threadId, asks]) => ({ threadId, asks: asks.size > 0 }))
  }

  asked(root: string, threadId: string, ask: StoredAsk): void {
    this.running.set(root, (this.running.get(root) ?? new Map()).set(ask.id, { threadId, ask }))
    this.tellNow(root)
  }

  ended(root: string, failed?: string): void {
    if (this.running.delete(root))
      this.tell(root, { turn: 'ended', ...(failed !== undefined && { failed }) })
  }

  gone(root: string): void {
    if (this.running.delete(root)) this.tell(root, { turn: 'gone' })
  }

  allGoneBut(roots: readonly unknown[]): void {
    for (const root of [...this.running.keys()]) if (!roots.includes(root)) this.gone(root)
  }

  receive(root: string, method: string | undefined, p: Record<string, unknown>): void {
    if (method === 'turn/started' && p.threadId === root) return this.started(root)
    if (method === 'thread/closed' && p.threadId === root) return this.gone(root)
    if (method === 'serverRequest/resolved')
      return this.forgetAsks(root, (_, id) => id === p.requestId)
    if (method !== 'turn/completed') return
    if (p.threadId !== root) return this.forgetAsks(root, (a) => a.threadId === p.threadId)
    const turn = record(p.turn)
    if (turn.status === 'interrupted') return this.gone(root)
    this.ended(
      root,
      turn.status === 'failed'
        ? (turnErrorLine(nonEmptyString(record(turn.error).message)) ?? '')
        : undefined
    )
  }

  private forgetAsks(root: string, over: (a: AskOfThread, id: string | number) => boolean): void {
    const asks = this.running.get(root)
    if (!asks) return
    const answered = [...asks].filter(([id, a]) => over(a, id))
    for (const [id] of answered) asks.delete(id)
    if (answered.length) this.tellNow(root)
  }

  tellNow(root: string): void {
    const [first] = this.running.get(root)?.values() ?? []
    this.tell(root, first ? { turn: 'approval', ask: first.ask } : { turn: 'working' })
  }
}
