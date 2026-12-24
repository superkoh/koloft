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

interface LeftWork {
  itsTurnRuns: boolean
  toldOnceAnswered: UnseenTurnNews
  asks: Map<string | number, AskOfThread>
}

// CODEX§21
export class UnseenTurns {
  private left = new Map<string, LeftWork>()

  constructor(private tell: (rootThreadId: string, news: UnseenTurnNews) => void) {}

  leftBehind(root: string, asks: AskOfThread[]): void {
    this.left.set(root, {
      itsTurnRuns: true,
      toldOnceAnswered: { turn: 'gone' },
      asks: new Map(asks.map((a) => [a.ask.id, a]))
    })
  }

  started(root: string): void {
    const asks = this.left.get(root)?.asks.values() ?? []
    this.leftBehind(
      root,
      [...asks].filter((a) => a.threadId !== root)
    )
    this.tellNow(root)
  }

  backOnScreen(root: string): void {
    this.left.delete(root)
  }

  runs(root: string): boolean {
    return !!this.left.get(root)?.itsTurnRuns
  }

  now(): { threadId: string; asks: boolean }[] {
    return [...this.left].map(([threadId, { asks }]) => ({ threadId, asks: asks.size > 0 }))
  }

  asked(root: string, threadId: string, ask: StoredAsk): void {
    const work = this.left.get(root) ?? {
      itsTurnRuns: false,
      toldOnceAnswered: { turn: 'gone' },
      asks: new Map()
    }
    work.asks.set(ask.id, { threadId, ask })
    this.left.set(root, work)
    this.tellNow(root)
  }

  ended(root: string, failed?: string): void {
    const work = this.left.get(root)
    if (!work) return
    work.itsTurnRuns = false
    work.toldOnceAnswered = { turn: 'ended', failed }
    for (const [id, a] of work.asks) if (a.threadId === root) work.asks.delete(id)
    if (work.asks.size) return this.tellNow(root)
    this.over(root, work)
  }

  gone(root: string): void {
    if (this.left.delete(root)) this.tell(root, { turn: 'gone' })
  }

  allGoneBut(roots: readonly unknown[]): void {
    for (const root of [...this.left.keys()]) if (!roots.includes(root)) this.gone(root)
  }

  receive(root: string, method: string | undefined, p: Record<string, unknown>): void {
    if (method === 'turn/started' && p.threadId === root) return this.started(root)
    if (method === 'thread/closed' && p.threadId === root) return this.gone(root)
    if (method === 'serverRequest/resolved')
      return this.forgetAsks(root, (a) => a.ask.id === p.requestId)
    if (method !== 'turn/completed') return
    if (p.threadId !== root) return this.forgetAsks(root, (a) => a.threadId === p.threadId)
    const turn = record(p.turn)
    if (turn.status === 'interrupted') return this.gone(root)
    this.ended(
      root,
      turn.status === 'failed'
        ? turnErrorLine(nonEmptyString(record(turn.error).message))
        : undefined
    )
  }

  private forgetAsks(root: string, answered: (a: AskOfThread) => boolean): void {
    const work = this.left.get(root)
    if (!work) return
    const before = work.asks.size
    for (const [id, a] of work.asks) if (answered(a)) work.asks.delete(id)
    if (work.asks.size === before) return
    if (work.itsTurnRuns || work.asks.size) this.tellNow(root)
    else this.over(root, work)
  }

  private over(root: string, work: LeftWork): void {
    this.left.delete(root)
    this.tell(root, work.toldOnceAnswered)
  }

  tellNow(root: string): void {
    const [first] = this.left.get(root)?.asks.values() ?? []
    this.tell(root, first ? { turn: 'approval', ask: first.ask } : { turn: 'working' })
  }
}
