import type { PendingAsk } from '@core/agent/ask'
import type { SessionStatus } from '@shared/types'
import type { Turn } from '@shared/turns'
import {
  askTheOwnerWhatIsNext,
  askYourQuestionAgain,
  reportToYourStarter
} from '../shared/nudgeWords'

export const NUDGED_AFTER_QUIET_MS = 60_000
export const A_TOLD_SESSION_STARTS_ITS_TURN_WITHIN_MS = 60_000

export type Nudge =
  | { ask: 'the-owner' }
  | { ask: 'again'; question?: string }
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
    ? askYourQuestionAgain(questionTool, nudge.question)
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
  private workedAfterAnyQuestion = new Set<string>()
  private toldToReport = new Set<string>()
  private itsAskIsANudges = new Map<string, boolean>()
  private turnSeen = new Set<string>()
  private toldToAskItsOwnAgain = new Set<string>()
  private questionInItsTurn = new Set<string>()
  private openDialogReadYet = new Map<string, boolean>()
  private questionCounted = new Map<string, string>()

  constructor(private readonly d: StoppedNudgeDeps) {}

  turnStarted(tabId: string): void {
    this.quietSince.delete(tabId)
    this.turnSeen.add(tabId)
    if (this.wentOnAfterItsQuestion(tabId)) return
    const itsNudgeStartedIt = this.toldJustNow(tabId)
    this.toldAt.delete(tabId)
    this.askedInItsTurn.delete(tabId)
    this.questionInItsTurn.delete(tabId)
    this.questionCounted.delete(tabId)
    this.workedAfterAnyQuestion.delete(tabId)
    this.itsAskIsANudges.delete(tabId)
    if (itsNudgeStartedIt) return void this.startedByANudge.add(tabId)
    this.startedByANudge.delete(tabId)
    this.toldToReport.delete(tabId)
  }

  private wentOnAfterItsQuestion(tabId: string): boolean {
    return this.d.statusOf(tabId) === 'approval'
  }

  private toldJustNow(tabId: string): boolean {
    const at = this.toldAt.get(tabId)
    return at !== undefined && this.d.now() - at <= A_TOLD_SESSION_STARTS_ITS_TURN_WITHIN_MS
  }

  dialogOpened(tabId: string): void {
    this.openDialogReadYet.set(tabId, false)
    this.askedInItsTurn.add(tabId)
    this.workedAfterAnyQuestion.delete(tabId)
  }

  dialogShows(tabId: string, ask: PendingAsk): boolean | undefined {
    const aQuestion = ask.what.kind === 'questions'
    if (!this.openDialogReadYet.has(tabId)) return aQuestion ? undefined : false
    this.openDialogReadYet.set(tabId, true)
    if (!aQuestion) return false
    if (this.questionCounted.get(tabId) !== ask.id) {
      this.questionCounted.set(tabId, ask.id)
      this.askedAQuestion(tabId)
    }
    return this.itsAskIsANudges.get(tabId)
  }

  dialogClosed(tabId: string): void {
    if (this.openDialogReadYet.get(tabId) === false) this.questionInItsTurn.add(tabId)
    this.openDialogReadYet.delete(tabId)
  }

  private askedAQuestion(tabId: string): void {
    const itsFirstQuestionInANudgedTurn =
      this.startedByANudge.has(tabId) && !this.questionInItsTurn.has(tabId)
    if (itsFirstQuestionInANudgedTurn)
      this.itsAskIsANudges.set(tabId, !this.toldToAskItsOwnAgain.has(tabId))
    else if (this.turnSeen.has(tabId)) this.itsAskIsANudges.set(tabId, false)
    else this.itsAskIsANudges.delete(tabId)
    this.questionInItsTurn.add(tabId)
  }

  askAgain(
    tabId: string,
    { question, itsOwn }: { question?: string; itsOwn: boolean } = { itsOwn: false }
  ): Promise<boolean> {
    const told = this.tell(tabId, { ask: 'again', ...(question && { question }) })
    if (itsOwn) this.toldToAskItsOwnAgain.add(tabId)
    return told
  }

  didSomething(tabId: string): void {
    this.workedAfterAnyQuestion.add(tabId)
  }

  private askedForANudgeAndThenOnlyTalked(tabId: string): boolean {
    return (
      this.startedByANudge.has(tabId) &&
      this.askedInItsTurn.has(tabId) &&
      !this.workedAfterAnyQuestion.has(tabId)
    )
  }

  inANudgedTurn(tabId: string): boolean {
    return this.startedByANudge.has(tabId)
  }

  onlyAnswersANudge(tabId: string): boolean {
    if (!this.startedByANudge.has(tabId) || this.askedInItsTurn.has(tabId)) return false
    return this.toldToReport.has(tabId) || !this.workedAfterAnyQuestion.has(tabId)
  }

  turnEnded(tabId: string, turn: Pick<Turn, 'cutShort'>): { onlyAnsweredANudge: boolean } {
    if (this.toldJustNow(tabId)) this.startedByANudge.add(tabId)
    this.toldAt.delete(tabId)
    const onlyAnsweredANudge = this.onlyAnswersANudge(tabId)
    const reportedForANudge = this.startedByANudge.has(tabId) && this.toldToReport.has(tabId)
    if (turn.cutShort || onlyAnsweredANudge || reportedForANudge) this.quietSince.delete(tabId)
    else this.quietSince.set(tabId, this.d.now())
    return { onlyAnsweredANudge }
  }

  willNudge(tabId: string): boolean {
    if (this.toldJustNow(tabId)) return true
    return this.quietSince.has(tabId) && !this.held(tabId) && !!this.nudgeOf(tabId)
  }

  forget(tabId: string): void {
    this.quietSince.delete(tabId)
    this.toldAt.delete(tabId)
    this.startedByANudge.delete(tabId)
    this.askedInItsTurn.delete(tabId)
    this.workedAfterAnyQuestion.delete(tabId)
    this.toldToReport.delete(tabId)
    this.itsAskIsANudges.delete(tabId)
    this.turnSeen.delete(tabId)
    this.toldToAskItsOwnAgain.delete(tabId)
    this.questionInItsTurn.delete(tabId)
    this.questionCounted.delete(tabId)
    this.openDialogReadYet.delete(tabId)
  }

  private held(tabId: string): boolean {
    const status = this.d.statusOf(tabId)
    return (
      (status !== 'waiting' && status !== 'idle') ||
      this.d.watching() === tabId ||
      this.d.ownerHasUnsentWords(tabId) ||
      this.d.waitsOnAnother(tabId)
    )
  }

  check(): void {
    const now = this.d.now()
    for (const [tabId, since] of this.quietSince) {
      if (this.d.statusOf(tabId) === undefined) {
        this.quietSince.delete(tabId)
        continue
      }
      if (this.held(tabId)) {
        this.quietSince.set(tabId, now)
        continue
      }
      if (now - since < this.d.quietMs) continue
      this.quietSince.delete(tabId)
      const nudge = this.nudgeOf(tabId)
      if (nudge) void this.tell(tabId, nudge)
    }
  }

  private nudgeOf(tabId: string): Nudge | null {
    if (this.askedForANudgeAndThenOnlyTalked(tabId)) return null
    return nudgeFor(this.d.stopped(tabId))
  }

  private tell(tabId: string, nudge: Nudge): Promise<boolean> {
    const at = this.d.now()
    this.toldToAskItsOwnAgain.delete(tabId)
    this.toldAt.set(tabId, at)
    this.askedInItsTurn.delete(tabId)
    this.questionInItsTurn.delete(tabId)
    this.workedAfterAnyQuestion.delete(tabId)
    if ('report' in nudge) this.toldToReport.add(tabId)
    else this.toldToReport.delete(tabId)
    const notTold = (): false => {
      if (this.toldAt.get(tabId) === at) this.toldAt.delete(tabId)
      return false
    }
    return this.d.tell(tabId, nudge).then((told) => told || notTold(), notTold)
  }
}
