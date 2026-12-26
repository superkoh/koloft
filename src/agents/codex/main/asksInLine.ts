import { A_TAKEN_ANSWER_SHOWS_WITHIN_MS } from '@core/agent/ask'
import type { StoredAsk } from '@agents/kit/main/keyAnswers'

export type AskId = string | number

export interface WaitingAsk {
  id: AskId
  method: string
  threadId: string
  params: Record<string, unknown>
  named?: StoredAsk
}

interface InLine extends WaitingAsk {
  frame?: Buffer
  answeredByIdAt?: number
  comesAgainSinceTheScreenOpenedItsThread?: boolean
  theScreenAskedForItAgain?: boolean
}

const NOT_ON_THE_SCREEN_SO_NOT_STARTED_THERE = Infinity

// CODEX§49
const theScreenMayAnswerItUnasked = (ask: WaitingAsk): boolean =>
  ask.method === 'mcpServer/elicitation/request' && ask.params.mode !== 'form'

// CODEX§49
export class AsksInLine {
  private line = new Map<AskId, InLine>()
  private withTheScreen = new Set<AskId>()
  private ofOtherConversations = new Set<AskId>()
  private helpersTheScreenMustOpen = new Set<string>()
  private boxesAnsweredElsewhere = new Set<AskId>()

  all(): WaitingAsk[] {
    return [...this.line.values()]
  }

  get(id: AskId): WaitingAsk | undefined {
    return this.line.get(id)
  }

  knows(id: AskId): boolean {
    return (
      this.line.has(id) || this.ofOtherConversations.has(id) || this.boxesAnsweredElsewhere.has(id)
    )
  }

  asked(ask: WaitingAsk): void {
    this.ofOtherConversations.delete(ask.id)
    const before = this.line.get(ask.id)
    if (before && this.withTheScreen.has(ask.id)) return
    if (ask.named && 'questions' in ask.named)
      ask.named.shownBy = NOT_ON_THE_SCREEN_SO_NOT_STARTED_THERE
    this.line.set(ask.id, ask)
  }

  hold(id: AskId, frame: Buffer): boolean {
    const ask = this.line.get(id)
    if (!ask) return false
    ask.frame = frame
    ask.theScreenAskedForItAgain = ask.comesAgainSinceTheScreenOpenedItsThread
    ask.comesAgainSinceTheScreenOpenedItsThread = false
    return true
  }

  askedInAnotherConversation(id: AskId): void {
    this.ofOtherConversations.add(id)
  }

  over(id: AskId, threadWhoseBoxesClose: string | undefined): boolean {
    const ask = this.line.get(id)
    const itsBoxMayStay = this.withTheScreen.delete(id) && ask?.threadId !== threadWhoseBoxesClose
    if (itsBoxMayStay) this.boxesAnsweredElsewhere.add(id)
    else if (ask) this.boxesAnsweredElsewhere.delete(id)
    this.ofOtherConversations.delete(id)
    return this.line.delete(id)
  }

  threadOver(threadId: string, threadWhoseBoxesClose: string | undefined): boolean {
    const itsAsks = this.all().filter((ask) => ask.threadId === threadId)
    for (const { id } of itsAsks) this.over(id, threadWhoseBoxesClose)
    return !!itsAsks.length
  }

  answeredOnTheScreen(id: AskId): boolean {
    this.boxesAnsweredElsewhere.delete(id)
    this.ofOtherConversations.delete(id)
    this.withTheScreen.delete(id)
    return this.line.delete(id)
  }

  itsAnswerIsOnItsWay(id: AskId): boolean {
    const at = this.line.get(id)?.answeredByIdAt
    return at !== undefined && Date.now() - at < A_TAKEN_ANSWER_SHOWS_WITHIN_MS
  }

  answeredById(id: AskId): void {
    const ask = this.line.get(id)
    if (ask) ask.answeredByIdAt = Date.now()
    this.boxesAnsweredElsewhere.add(id)
  }

  takeForTheScreen(): Buffer[] {
    const waiting = [...this.line.values()].filter((ask) => ask.frame)
    const notHeld = waiting.filter(
      (ask) => ask.theScreenAskedForItAgain || theScreenMayAnswerItUnasked(ask)
    )
    const frames = notHeld.map((ask) => this.give(ask))
    if (this.withTheScreen.size) return frames
    const first = waiting.find((ask) => !this.helpersTheScreenMustOpen.has(ask.threadId))
    return first ? [this.give(first)] : []
  }

  private give(ask: InLine): Buffer {
    const frame = ask.frame!
    ask.frame = undefined
    ask.theScreenAskedForItAgain = false
    this.withTheScreen.add(ask.id)
    if (ask.named && 'questions' in ask.named) ask.named.shownBy = Date.now()
    return frame
  }

  named(): WaitingAsk | undefined {
    const readable = this.all().filter((ask) => ask.named)
    return readable.find((ask) => this.withTheScreen.has(ask.id)) ?? readable[0]
  }

  itsBoxIsDue(id: AskId): boolean {
    return this.withTheScreen.has(id) && !this.boxesAnsweredElsewhere.has(id)
  }

  onlyItsBoxCanBeUp(id: AskId): boolean {
    return (
      this.withTheScreen.has(id) &&
      this.withTheScreen.size === 1 &&
      !this.ofOtherConversations.size &&
      !this.boxesAnsweredElsewhere.size
    )
  }

  noBoxIsUp(): void {
    this.boxesAnsweredElsewhere.clear()
  }

  screenLeft(): void {
    this.withTheScreen.clear()
    this.ofOtherConversations.clear()
    this.boxesAnsweredElsewhere.clear()
    for (const ask of this.line.values()) {
      ask.frame = undefined
      ask.comesAgainSinceTheScreenOpenedItsThread = false
    }
  }

  theScreenMustOpenFirst(helper: string): void {
    this.helpersTheScreenMustOpen.add(helper)
  }

  comesOnceItsHelperIsOpened(ask: WaitingAsk): boolean {
    return this.helpersTheScreenMustOpen.has(ask.threadId)
  }

  theScreenOpened(threadId: string): void {
    this.helpersTheScreenMustOpen.delete(threadId)
    for (const ask of this.line.values())
      if (ask.threadId === threadId) {
        ask.frame = undefined
        ask.comesAgainSinceTheScreenOpenedItsThread = this.withTheScreen.has(ask.id)
      }
  }

  serverReplaced(): void {
    this.ofOtherConversations.clear()
    this.helpersTheScreenMustOpen.clear()
  }

  leftTheConversation(): void {
    for (const id of this.withTheScreen) this.ofOtherConversations.add(id)
    this.line.clear()
    this.withTheScreen.clear()
  }

  clear(): void {
    for (const id of this.withTheScreen) this.boxesAnsweredElsewhere.add(id)
    this.line.clear()
    this.withTheScreen.clear()
  }
}
