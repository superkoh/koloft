import type { BackendId, SessionStatus } from '@shared/types'
import { agentManifest } from '@core/agent/registry'
import { clicksTheMouse, pressesAKey, typesWords } from '@core/typeKeys'
import { ownerTyped } from './resourceGuard'

export interface OwnerInputDeps {
  agentOf(tabId: string): BackendId | undefined
  statusOf(tabId: string): SessionStatus | undefined
  awaitsInput(tabId: string): boolean
  hasAnAsk(tabId: string): boolean
  asksTheOwner(tabId: string): boolean
  turnOver(tabId: string): boolean
  askedAgain(tabId: string): void
  tookOver(tabId: string): void
  handsOn(tabId: string): void
}

export class OwnerInput {
  private readonly keyPressedAt = new Map<string, number>()
  private readonly enterPressedAt = new Map<string, number>()
  private readonly wordsTypedAt = new Map<string, number>()
  private readonly touchedAt = new Map<string, number>()
  private readonly promptSentAt = new Map<string, number>()

  constructor(private readonly d: OwnerInputDeps) {}

  typed(shownTab: string, liveTab: string, data: string): void {
    const now = Date.now()
    if (ownerTyped(data) && data.includes('\r')) this.enterPressed(liveTab, now)
    if (ownerTyped(data)) this.handsOn(liveTab)
    if (this.touchesADialog(shownTab, data)) this.touchedAt.set(liveTab, now)
    if (pressesAKey(data)) this.keyPressedAt.set(liveTab, now)
    if (typesWords(data) && !this.d.asksTheOwner(liveTab)) this.wordsTypedAt.set(liveTab, now)
  }

  pasted(liveTab: string, typedAfter: string | undefined): void {
    const now = Date.now()
    if (typedAfter?.includes('\r')) this.enterPressed(liveTab, now)
    this.handsOn(liveTab)
    this.touchedAt.set(liveTab, now)
    this.keyPressedAt.set(liveTab, now)
    this.wordsTypedAt.set(liveTab, now)
  }

  pressedAKey(tabId: string): boolean {
    return this.keyPressedAt.has(tabId)
  }

  pressedAKeySince(tabId: string, at: number): boolean {
    return (this.keyPressedAt.get(tabId) ?? 0) >= at
  }

  pressedEnterSince(tabId: string, at: number): boolean {
    return (this.enterPressedAt.get(tabId) ?? 0) >= at
  }

  typedWordsSince(tabId: string, at: number): boolean {
    return (this.wordsTypedAt.get(tabId) ?? 0) >= at
  }

  hasUnsentWords(tabId: string): boolean {
    return (this.wordsTypedAt.get(tabId) ?? 0) > (this.enterPressedAt.get(tabId) ?? 0)
  }

  touchedSince(tabId: string, at: number): boolean {
    const touched = this.touchedAt.get(tabId)
    return touched !== undefined && touched >= at && touched > (this.promptSentAt.get(tabId) ?? 0)
  }

  sentAPromptAt(tabId: string): number | undefined {
    return this.promptSentAt.get(tabId)
  }

  forget(tabId: string): void {
    this.touchedAt.delete(tabId)
    this.keyPressedAt.delete(tabId)
    this.enterPressedAt.delete(tabId)
    this.wordsTypedAt.delete(tabId)
    this.promptSentAt.delete(tabId)
  }

  // CC§14
  private touchesADialog(tabId: string, data: string): boolean {
    if (pressesAKey(data)) return true
    const agent = this.d.agentOf(tabId)
    return (
      clicksTheMouse(data) && !!agent && agentManifest(agent).flags.aMouseClickCanAnswerItsDialog
    )
  }

  private enterPressed(tabId: string, at: number): void {
    this.enterPressedAt.set(tabId, at)
    const status = this.d.statusOf(tabId)
    const answersAnAsk =
      status === 'approval' || this.d.awaitsInput(tabId) || this.d.hasAnAsk(tabId)
    if (!answersAnAsk) this.d.askedAgain(tabId)
    if (status !== 'working' && !answersAnAsk) this.promptSentAt.set(tabId, at)
    if (this.d.turnOver(tabId) && !answersAnAsk) this.d.tookOver(tabId)
  }

  private handsOn(tabId: string): void {
    if (this.d.agentOf(tabId)) this.d.handsOn(tabId)
  }
}
