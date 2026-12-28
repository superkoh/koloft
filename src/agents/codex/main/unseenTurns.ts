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

const A_TURN_WHOSE_ID_WAS_NOT_SEEN = ''

interface LeftWork {
  liveTurns: Set<string>
  toldOnceAnswered: UnseenTurnNews
  asks: Map<string | number, AskOfThread>
}

// CODEX§21
export class UnseenTurns {
  private left = new Map<string, LeftWork>()

  constructor(private tell: (rootThreadId: string, news: UnseenTurnNews) => void) {}

  leftBehind(root: string, liveTurns: Iterable<string>, asks: AskOfThread[]): void {
    this.left.set(root, {
      liveTurns: new Set(liveTurns),
      toldOnceAnswered: { turn: 'gone' },
      asks: new Map(asks.map((a) => [a.ask.id, a]))
    })
  }

  started(root: string, turnId = A_TURN_WHOSE_ID_WAS_NOT_SEEN): void {
    if (!this.left.has(root)) this.leftBehind(root, [], [])
    const live = this.left.get(root)?.liveTurns
    live?.delete(A_TURN_WHOSE_ID_WAS_NOT_SEEN)
    live?.add(turnId)
    this.tellNow(root)
  }

  backOnScreen(root: string): void {
    this.left.delete(root)
  }

  runs(root: string): boolean {
    return !!this.left.get(root)?.liveTurns.size
  }

  now(): { threadId: string; asks: boolean }[] {
    return [...this.left].map(([threadId, { asks }]) => ({ threadId, asks: asks.size > 0 }))
  }

  asked(root: string, threadId: string, ask: StoredAsk): void {
    if (!this.left.has(root)) this.leftBehind(root, [], [])
    this.left.get(root)?.asks.set(ask.id, { threadId, ask })
    this.tellNow(root)
  }

  ended(root: string, failed?: string): void {
    const work = this.left.get(root)
    if (!work) return
    work.liveTurns.clear()
    work.toldOnceAnswered = { turn: 'ended', failed }
    for (const [id, a] of work.asks) if (a.threadId === root) work.asks.delete(id)
    if (work.asks.size) return this.tellNow(root)
    this.over(root, work)
  }

  answered(root: string, askId: string | number): void {
    this.forgetAsks(root, (a) => a.ask.id === askId)
  }

  helperOver(root: string, threadId: string): void {
    this.forgetAsks(root, (a) => a.threadId === threadId)
  }

  gone(root: string): void {
    if (this.left.delete(root)) this.tell(root, { turn: 'gone' })
  }

  allGoneBut(roots: readonly unknown[]): void {
    for (const root of [...this.left.keys()]) if (!roots.includes(root)) this.gone(root)
  }

  receive(root: string, method: string | undefined, p: Record<string, unknown>): void {
    const turn = record(p.turn)
    const turnId = nonEmptyString(turn.id)
    if (method === 'turn/started' && p.threadId === root) return this.started(root, turnId)
    if (method === 'thread/closed' && p.threadId === root) return this.gone(root)
    if (method !== 'turn/completed') return
    if (p.threadId !== root) return this.helperOver(root, String(p.threadId))
    const live = this.left.get(root)?.liveTurns
    if (turnId && live?.delete(turnId) && live.size) return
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
    if (work.liveTurns.size || work.asks.size) this.tellNow(root)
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
