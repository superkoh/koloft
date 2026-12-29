import { randomUUID } from 'crypto'
import type { AgentCaller } from '@core/command'
import {
  CONNECTOR_WRITE_ASK_WAIT_MS,
  type ConfirmExternalWrite,
  type ConnectorRunResult,
  type ExternalWriteOutcome,
  type ExternalWriteRequest,
  type WriteAsk,
  type WriteAskAnsweredAt,
  type WriteAskEnd,
  type WriteAskListener,
  type WriteAskPhase,
  type WriteAskView
} from '@core/connector'
import { errorText } from '@core/errorText'
import type { OwnerWaits } from '@core/ownerWaits'
import { verifyCallerStillWaiting } from '../callerLiveness'

export const WRITE_ASK_CALLER_CHECK_MS = 2000

const DEFAULT_WRITE_FAILED_MESSAGE = 'External write failed.'

export interface WriteAsksDeps {
  show(asks: WriteAskView[]): void
  owner: OwnerWaits
  waitMs?: () => number
  callerCheckMs?: number
  nameOf?: (caller: AgentCaller) => string
}

type PendingResolution =
  | { how: 'approved'; at: WriteAskAnsweredAt }
  | { how: 'declined'; at: WriteAskAnsweredAt }
  | { how: 'timeout' | 'tab-closed' | 'stopped-waiting' }

interface Entry {
  ask: WriteAsk
  phase: WriteAskPhase
  error?: string
  abandoned: boolean
  stillWaiting: () => boolean
  clearTimers: () => void
  settle: (resolution: PendingResolution) => void
}

function decisionForUnapproved(
  how: Exclude<PendingResolution['how'], 'approved'>
): Exclude<ExternalWriteOutcome['decision'], 'approved'> {
  if (how === 'declined') return 'declined'
  if (how === 'timeout') return 'timed-out'
  return 'stopped-waiting'
}

export class WriteAsks {
  private readonly entries = new Map<string, Entry>()
  private readonly listeners: WriteAskListener[] = []

  constructor(private readonly d: WriteAsksDeps) {}

  listen(listener: WriteAskListener): void {
    this.listeners.push(listener)
  }

  confirm: ConfirmExternalWrite = async (
    request: ExternalWriteRequest,
    execute?: () => Promise<ConnectorRunResult>
  ): Promise<ExternalWriteOutcome> => {
    const stillWaiting = request.caller.stillWaiting ?? (() => true)
    if (!stillWaiting()) return { decision: 'stopped-waiting' }

    const id = randomUUID()
    const ask: WriteAsk = {
      tabId: request.caller.tabId,
      connectorId: request.connector.id,
      connectorName: request.connector.name,
      accountLabel: request.preview.accountLabel || request.account.label,
      by: this.d.nameOf?.(request.caller) ?? request.caller.session.title ?? 'Session',
      preview: request.preview
    }

    let settle!: (resolution: PendingResolution) => void
    const decided = new Promise<PendingResolution>((resolve) => {
      settle = resolve
    })

    const waitMs = this.d.waitMs?.() ?? CONNECTOR_WRITE_ASK_WAIT_MS
    const checkMs = this.d.callerCheckMs ?? WRITE_ASK_CALLER_CHECK_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    let watch: ReturnType<typeof setInterval> | undefined
    const clearTimers = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      if (watch !== undefined) {
        clearInterval(watch)
        watch = undefined
      }
    }

    const entry: Entry = {
      ask,
      phase: 'pending',
      abandoned: false,
      stillWaiting,
      clearTimers,
      settle
    }
    this.entries.set(id, entry)
    this.d.show(this.views())
    this.d.owner.waitsOnTheOwner(ask.tabId)
    for (const listener of this.listeners) listener.asked(id, ask)

    timer = setTimeout(
      () => this.endPending(id, { how: 'timeout' }),
      request.commandStartedAt + waitMs - Date.now()
    )
    watch = setInterval(() => {
      if (!stillWaiting()) this.endPending(id, { how: 'stopped-waiting' })
    }, checkMs)

    const resolution = await decided
    clearTimers()

    if (resolution.how !== 'approved') {
      return { decision: decisionForUnapproved(resolution.how) }
    }

    const aliveNow = await verifyCallerStillWaiting(request.caller.stillWaiting).catch(() => false)
    if (!aliveNow || entry.abandoned) {
      this.entries.delete(id)
      this.d.show(this.views())
      this.notifyEnded(id, { how: entry.abandoned ? 'tab-closed' : 'stopped-waiting' })
      return { decision: 'stopped-waiting' }
    }

    let result: ConnectorRunResult
    try {
      result = execute ? await execute() : { ok: true, text: '' }
    } catch (error) {
      result = { ok: false, text: errorText(error) }
    }

    if (result.ok) {
      this.entries.delete(id)
      this.d.show(this.views())
      this.notifyEnded(id, {
        how: execute ? 'done' : 'left-to-the-session',
        at: resolution.at
      })
      return { decision: 'approved', result }
    }

    const message = result.text.trim() || DEFAULT_WRITE_FAILED_MESSAGE
    if (entry.abandoned) {
      this.entries.delete(id)
    } else {
      entry.phase = 'failed'
      entry.error = message
    }
    this.d.show(this.views())
    this.notifyEnded(id, { how: 'failed', at: resolution.at, error: message })
    return { decision: 'approved', result }
  }

  pendingAsk(id: string): WriteAsk | undefined {
    const entry = this.entries.get(id)
    return entry?.phase === 'pending' ? entry.ask : undefined
  }

  views(): WriteAskView[] {
    return [...this.entries].map(([id, entry]) => ({
      ...entry.ask,
      id,
      phase: entry.phase,
      ...(entry.error !== undefined && { error: entry.error })
    }))
  }

  asking(tabId: string): boolean {
    for (const entry of this.entries.values()) {
      if (entry.phase === 'pending' && entry.ask.tabId === tabId) return true
    }
    return false
  }

  summaryOf(tabId: string): string | undefined {
    for (const entry of this.entries.values()) {
      if (entry.phase === 'pending' && entry.ask.tabId === tabId) {
        return `${entry.ask.connectorName}: ${entry.ask.preview.actionSummary}`
      }
    }
    return undefined
  }

  answer(id: string, allowed: boolean, at: WriteAskAnsweredAt = 'computer'): void {
    const entry = this.entries.get(id)
    if (!entry || entry.phase !== 'pending') return
    if (!allowed) {
      this.endPending(id, { how: 'declined', at })
      return
    }
    if (!entry.stillWaiting()) {
      this.endPending(id, { how: 'stopped-waiting' })
      return
    }
    entry.clearTimers()
    entry.phase = 'running'
    this.d.show(this.views())
    this.syncOwnerWait(entry.ask.tabId)
    for (const listener of this.listeners) listener.running(id, at)
    entry.settle({ how: 'approved', at })
  }

  dismiss(id: string): void {
    const entry = this.entries.get(id)
    if (!entry || entry.phase !== 'failed') return
    this.entries.delete(id)
    this.d.show(this.views())
  }

  rehome(fromTabId: string, toTabId: string): void {
    let moved = false
    for (const entry of this.entries.values()) {
      if (entry.ask.tabId === fromTabId) {
        entry.ask = { ...entry.ask, tabId: toTabId }
        moved = true
      }
    }
    if (moved) this.d.show(this.views())
  }

  forget(tabId: string): void {
    let changed = false
    for (const [id, entry] of [...this.entries]) {
      if (entry.ask.tabId !== tabId) continue
      if (entry.phase === 'pending') {
        this.endPending(id, { how: 'tab-closed' })
      } else if (entry.phase === 'failed') {
        this.entries.delete(id)
        changed = true
      } else {
        entry.abandoned = true
        this.entries.delete(id)
        changed = true
      }
    }
    if (changed) this.d.show(this.views())
  }

  private endPending(
    id: string,
    resolution: Exclude<PendingResolution, { how: 'approved' }>
  ): void {
    const entry = this.entries.get(id)
    if (!entry || entry.phase !== 'pending') return
    entry.clearTimers()
    this.entries.delete(id)
    this.d.show(this.views())
    this.syncOwnerWait(entry.ask.tabId)
    this.notifyEnded(id, resolution)
    entry.settle(resolution)
  }

  private syncOwnerWait(tabId: string): void {
    if (this.asking(tabId)) this.d.owner.waitsOnTheOwner(tabId)
    else this.d.owner.ownerAnswered(tabId)
  }

  private notifyEnded(id: string, end: WriteAskEnd): void {
    for (const listener of this.listeners) listener.ended(id, end)
  }
}
