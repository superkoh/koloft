import { EventEmitter } from 'events'
import type { BackgroundItem, SessionStatus } from '@shared/types'
import type { SessionEvent } from '@shared/sessionEvent'

export function envMs(name: string, dflt: number): number {
  const v = process.env[name]
  const n = v && v.trim() ? Number(v) : NaN
  return isFinite(n) && n >= 0 ? n : dflt
}

const IDLE_MS = envMs('KOLOFT_IDLE_MS', 4 * 60_000)
// CC§12
const AUTO_CLOSE_MS = envMs('KOLOFT_IDLE_CLOSE_MS', 30 * 60_000)

export type Turn = 'working' | 'approval' | 'input' | 'ended'

function sleepsFrom(status: SessionStatus | undefined): boolean {
  return status === 'idle' || status === 'approval'
}

export function turnOf(event: SessionEvent): Turn | undefined {
  if (event.type === 'prompt') return 'working'
  if (event.type === 'notify') return event.need
  if (event.type === 'stop') return 'ended'
  return undefined
}

export interface StatusSignals {
  turn?: Turn
  heldByBackground: boolean
  background: BackgroundItem[]
  restingSince?: number
  dialogOnScreen?: boolean
}

export function deriveStatus(signals: StatusSignals, now: number): SessionStatus | undefined {
  const { turn, background } = signals
  if (!turn) return undefined
  if (signals.dialogOnScreen) return 'approval'
  if (turn === 'working') return turn
  if (turn === 'approval' || turn === 'input') return 'approval'
  if (
    turn === 'ended' &&
    (signals.heldByBackground || background.some((item) => item.state === 'working'))
  )
    return 'working'
  const idle = signals.restingSince !== undefined && now - signals.restingSince >= IDLE_MS
  return idle ? 'idle' : 'waiting'
}

export interface StatusEdge {
  tabId: string
  prev: SessionStatus | undefined
  next: SessionStatus
}

export interface TurnOverEdge {
  tabId: string
  over: boolean
}

interface RuntimeEntry extends StatusSignals {
  status?: SessionStatus
  since: number
  turnSince: number
  failed?: string
  wakeupPending: boolean
  toldToCheck: Set<string>
  compactingFrom?: { turn: Turn; heldByBackground: boolean }
  idleTimer?: ReturnType<typeof setTimeout>
  closeTimer?: ReturnType<typeof setTimeout>
}

export class SessionRuntime extends EventEmitter<{
  status: [StatusEdge]
  'turn-over': [TurnOverEdge]
  'auto-close': [{ tabId: string }]
}> {
  private entries = new Map<string, RuntimeEntry>()
  activeTabId?: () => string | null
  heldTabs?: () => ReadonlySet<string>
  needsUser?: (tabId: string) => boolean
  workStillRunning: (tabId: string) => Promise<boolean> = async () => false

  statusOf(tabId: string): SessionStatus | undefined {
    return this.entries.get(tabId)?.status
  }

  awaitsInput(tabId: string): boolean {
    return this.entries.get(tabId)?.turn === 'input'
  }

  turn(tabId: string): Turn | undefined {
    return this.entries.get(tabId)?.turn
  }

  turnOver(tabId: string): boolean {
    const turn = this.entries.get(tabId)?.turn
    return turn === 'ended' || turn === 'input'
  }

  statusSince(tabId: string): number {
    return this.entries.get(tabId)?.since ?? 0
  }

  turnSince(tabId: string): number {
    return this.entries.get(tabId)?.turnSince ?? 0
  }

  failedTurn(tabId: string): string | undefined {
    return this.entries.get(tabId)?.failed
  }

  markFailedIfEnded(tabId: string, error: string): void {
    const e = this.entries.get(tabId)
    if (!e || e.turn !== 'ended') return
    if (e.failed === undefined || (!e.failed && error)) e.failed = error
  }

  clearFailed(tabId: string): void {
    const e = this.entries.get(tabId)
    if (e) e.failed = undefined
  }

  isHeldByBackground(tabId: string): boolean {
    const e = this.entries.get(tabId)
    return !!e && e.turn === 'ended' && e.heldByBackground
  }

  recordTurn(tabId: string, turn: Turn, heldByBackground = false, failed?: string): void {
    const e = this.entry(tabId)
    const wasOver = this.turnOver(tabId)
    const wasEnded = e.turn === 'ended'
    e.compactingFrom = undefined
    if (e.turn !== turn) e.turnSince = Date.now()
    e.turn = turn
    e.heldByBackground = heldByBackground
    if (turn !== 'ended') e.failed = undefined
    else if (!wasEnded) e.failed = failed
    else if (failed !== undefined) e.failed = failed || e.failed
    e.restingSince = undefined
    this.disarmClose(e)
    this.evaluate(tabId, e, Date.now())
    const over = this.turnOver(tabId)
    if (over === wasOver) return
    this.emit('turn-over', { tabId, over })
  }

  recordCompaction(
    tabId: string,
    event: Extract<SessionEvent, { type: 'compacting' | 'compacted' }>
  ): void {
    const e = this.entry(tabId)
    if (event.type === 'compacting') {
      if (event.trigger === 'auto' && this.turnOver(tabId)) return
      const saved = e.compactingFrom ?? {
        turn: e.turn ?? 'ended',
        heldByBackground: e.heldByBackground
      }
      this.recordTurn(tabId, 'working')
      e.compactingFrom = saved
      return
    }
    const from = e.compactingFrom
    e.compactingFrom = undefined
    if (from && e.turn === 'working') this.recordTurn(tabId, from.turn, from.heldByBackground)
  }

  setBackground(tabId: string, items: BackgroundItem[]): boolean {
    const e = this.entry(tabId)
    if (JSON.stringify(items) === JSON.stringify(e.background)) return false
    e.background = items
    this.evaluate(tabId, e, Date.now())
    return true
  }

  showDialog(tabId: string, onScreen: boolean): void {
    if (!onScreen && !this.entries.has(tabId)) return
    const e = this.entry(tabId)
    e.dialogOnScreen = onScreen
    this.evaluate(tabId, e, Date.now())
  }

  toldToCheck(tabId: string, ids: readonly string[]): void {
    const told = this.entries.get(tabId)?.toldToCheck
    for (const id of ids) told?.add(id)
  }

  wasToldToCheck(tabId: string, id: string): boolean {
    return !!this.entries.get(tabId)?.toldToCheck.has(id)
  }

  setWakeupPending(tabId: string, pending: boolean): void {
    this.entry(tabId).wakeupPending = pending
  }

  noteActivity(tabId: string): void {
    const e = this.entries.get(tabId)
    if (e && sleepsFrom(e.status)) this.armClose(tabId, e)
  }

  forget(tabId: string): void {
    const e = this.entries.get(tabId)
    if (!e) return
    clearTimeout(e.idleTimer)
    this.disarmClose(e)
    this.entries.delete(tabId)
  }

  async stillWorking(tabId: string): Promise<boolean> {
    const e = this.entries.get(tabId)
    if (!e) return false
    if (e.turn !== 'ended' || this.holdsWork(e)) return true
    return this.workStillRunning(tabId)
  }

  parkedWork(tabId: string): BackgroundItem[] {
    const e = this.entries.get(tabId)
    if (!e || e.restingSince === undefined || e.background.some((item) => item.state !== 'waiting'))
      return []
    return e.background.filter((item) => !item.letsTheSessionSleep || item.unfinished)
  }

  private holdsWork(e: RuntimeEntry): boolean {
    return e.wakeupPending || e.background.some((item) => !item.letsTheSessionSleep)
  }

  private entry(tabId: string): RuntimeEntry {
    let e = this.entries.get(tabId)
    if (!e) {
      e = {
        heldByBackground: false,
        background: [],
        since: 0,
        turnSince: 0,
        wakeupPending: false,
        toldToCheck: new Set()
      }
      this.entries.set(tabId, e)
    }
    return e
  }

  private evaluate(tabId: string, e: RuntimeEntry, now: number): void {
    const status = deriveStatus(e, now)
    const resting = status === 'waiting' || status === 'idle'
    e.restingSince = resting ? (e.restingSince ?? now) : undefined
    clearTimeout(e.idleTimer)
    e.idleTimer = undefined
    if (status === 'waiting') {
      const due = (e.restingSince ?? now) + IDLE_MS
      e.idleTimer = setTimeout(
        () => this.evaluate(tabId, e, Math.max(Date.now(), due)),
        Math.max(0, due - now)
      )
    }
    if (status === e.status || !status) {
      if (sleepsFrom(status) && !e.closeTimer) this.armClose(tabId, e)
      return
    }
    const prev = e.status
    e.status = status
    if (status !== 'idle') e.since = now
    if (sleepsFrom(status)) this.armClose(tabId, e)
    else this.disarmClose(e)
    this.emit('status', { tabId, prev, next: status })
  }

  private armClose(tabId: string, e: RuntimeEntry): void {
    this.disarmClose(e)
    e.closeTimer = setTimeout(() => void this.tryAutoClose(tabId, e), AUTO_CLOSE_MS)
  }

  private disarmClose(e: RuntimeEntry): void {
    clearTimeout(e.closeTimer)
    e.closeTimer = undefined
  }

  private keptAwake(tabId: string, e: RuntimeEntry): boolean {
    return (
      tabId === this.activeTabId?.() ||
      this.holdsWork(e) ||
      e.failed !== undefined ||
      !!this.heldTabs?.().has(tabId) ||
      !!this.needsUser?.(tabId)
    )
  }

  // CODEX§4
  private async tryAutoClose(tabId: string, e: RuntimeEntry): Promise<void> {
    const timerBeingChecked = e.closeTimer
    if (this.keptAwake(tabId, e)) {
      this.armClose(tabId, e)
      return
    }
    const running = await this.workStillRunning(tabId).catch(() => true)
    if (
      this.entries.get(tabId) !== e ||
      !sleepsFrom(e.status) ||
      e.closeTimer !== timerBeingChecked
    )
      return
    if (running || this.keptAwake(tabId, e)) {
      this.armClose(tabId, e)
      return
    }
    e.closeTimer = undefined
    this.emit('auto-close', { tabId })
  }
}
