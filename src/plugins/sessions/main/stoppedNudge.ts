import type { SessionStatus } from '@shared/types'
import type { Turn } from '@shared/turns'
import { askTheOwnerWhatIsNext, askYourQuestionAgain, reportToYourStarter } from '../shared/nudgeWords'

export const NUDGED_AFTER_QUIET_MS = 60_000
export const A_TOLD_SESSION_STARTS_ITS_TURN_WITHIN_MS = 60_000

export type Nudge =
  | { ask: 'the-owner' }
  | { ask: 'again' }
  | { report: 'to-its-starter'; starterSessionId: string }

export interface StoppedSession {
  koloftsOwn: boolean
  closesItselfWhenDone: boolean
  replyWentElsewhere: boolean
  openStarter: string | undefined
}

export function nudgeFor(s: StoppedSession): Nudge | null {
  if (s.koloftsOwn || s.closesItselfWhenDone || s.replyWentElsewhere) return null
  return s.openStarter
    ? { report: 'to-its-starter', starterSessionId: s.openStarter }
    : { ask: 'the-owner' }
}

export function nudgeWords(nudge: Nudge, questionTool: string): string {
  if (!('ask' in nudge)) return reportToYourStarter(nudge.starterSessionId)
  return nudge.ask === 'again'
    ? askYourQuestionAgain(questionTool)
    : askTheOwnerWhatIsNext(questionTool)
}

export interface StoppedNudgeDeps {
  now(): number
  quietMs: number
  statusOf(tabId: string): SessionStatus | undefined
  watching(): string | null
  ownerHasUnsentWords(tabId: string): boolean
  waitsOnAnother(tabId: string): boolean
  stopped(tabId: string): StoppedSession
  tell(tabId: string, nudge: Nudge): Promise<boolean>
}

export class StoppedNudge {
  private quietSince = new Map<string, number>()
  private toldAt = new Map<string, number>()
  private startedByANudge = new Set<string>()
  private askedInItsTurn = new Set<string>()
  private workedSinceItAsked = new Set<string>()
  private asksForANudgeNow = new Set<string>()

  constructor(private readonly d: StoppedNudgeDeps) {}

  turnStarted(tabId: string): void {
    const itsNudgeStartedIt = this.toldJustNow(tabId)
    this.toldAt.delete(tabId)
    this.quietSince.delete(tabId)
    this.askedInItsTurn.delete(tabId)
    this.workedSinceItAsked.delete(tabId)
    this.asksForANudgeNow.delete(tabId)
    if (itsNudgeStartedIt) this.startedByANudge.add(tabId)
    else this.startedByANudge.delete(tabId)
  }

  private toldJustNow(tabId: string): boolean {
    const at = this.toldAt.get(tabId)
    return at !== undefined && this.d.now() - at <= A_TOLD_SESSION_STARTS_ITS_TURN_WITHIN_MS
  }

  asked(tabId: string): void {
    const itsFirstAskInANudgedTurn =
      this.startedByANudge.has(tabId) && !this.askedInItsTurn.has(tabId)
    if (itsFirstAskInANudgedTurn) this.asksForANudgeNow.add(tabId)
    else this.asksForANudgeNow.delete(tabId)
    this.askedInItsTurn.add(tabId)
    this.workedSinceItAsked.delete(tabId)
  }

  asksForANudge(tabId: string): boolean {
    return this.asksForANudgeNow.has(tabId)
  }

  askAgain(tabId: string): void {
    this.tell(tabId, { ask: 'again' })
  }

  didSomething(tabId: string): void {
    this.workedSinceItAsked.add(tabId)
  }

  private askedForANudgeAndThenOnlyTalked(tabId: string): boolean {
    return (
      this.startedByANudge.has(tabId) &&
      this.askedInItsTurn.has(tabId) &&
      !this.workedSinceItAsked.has(tabId)
    )
  }

  inANudgedTurn(tabId: string): boolean {
    return this.startedByANudge.has(tabId)
  }

  onlyAnswersANudge(tabId: string): boolean {
    return this.startedByANudge.has(tabId) && !this.askedInItsTurn.has(tabId)
  }

  turnEnded(tabId: string, turn: Pick<Turn, 'cutShort'>): { onlyAnsweredANudge: boolean } {
    if (this.toldJustNow(tabId)) this.startedByANudge.add(tabId)
    this.toldAt.delete(tabId)
    const onlyAnsweredANudge = this.onlyAnswersANudge(tabId)
    if (turn.cutShort || onlyAnsweredANudge) this.quietSince.delete(tabId)
    else this.quietSince.set(tabId, this.d.now())
    return { onlyAnsweredANudge }
  }

  willNudge(tabId: string): boolean {
    return this.toldJustNow(tabId) || (this.quietSince.has(tabId) && !!this.nudgeOf(tabId))
  }

  forget(tabId: string): void {
    this.quietSince.delete(tabId)
    this.toldAt.delete(tabId)
    this.startedByANudge.delete(tabId)
    this.askedInItsTurn.delete(tabId)
    this.workedSinceItAsked.delete(tabId)
    this.asksForANudgeNow.delete(tabId)
  }

  check(): void {
    const now = this.d.now()
    const watched = this.d.watching()
    for (const [tabId, since] of this.quietSince) {
      const status = this.d.statusOf(tabId)
      if (status === undefined) {
        this.quietSince.delete(tabId)
        continue
      }
      const held =
        status !== 'waiting' ||
        watched === tabId ||
        this.d.ownerHasUnsentWords(tabId) ||
        this.d.waitsOnAnother(tabId)
      if (held) {
        this.quietSince.set(tabId, now)
        continue
      }
      if (now - since < this.d.quietMs) continue
      this.quietSince.delete(tabId)
      const nudge = this.nudgeOf(tabId)
      if (nudge) this.tell(tabId, nudge)
    }
  }

  private nudgeOf(tabId: string): Nudge | null {
    if (this.askedForANudgeAndThenOnlyTalked(tabId)) return null
    return nudgeFor(this.d.stopped(tabId))
  }

  private tell(tabId: string, nudge: Nudge): void {
    const at = this.d.now()
    this.toldAt.set(tabId, at)
    this.askedInItsTurn.delete(tabId)
    this.workedSinceItAsked.delete(tabId)
    const notTold = (): void => {
      if (this.toldAt.get(tabId) === at) this.toldAt.delete(tabId)
    }
    void this.d.tell(tabId, nudge).then((told) => told || notTold(), notTold)
  }
}
