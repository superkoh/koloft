import type { SessionStatus } from '@shared/types'
import type { Turn } from '@shared/turns'
import {
  askTheOwnerWhatIsNext,
  askYourQuestionAgain,
  reportToYourStarter
} from '../shared/nudgeWords'

export const NUDGED_AFTER_QUIET_MS = 5_000
export const A_TOLD_SESSION_STARTS_ITS_TURN_WITHIN_MS = 60_000
export const A_NUDGE_THAT_DID_NOT_ARRIVE_IS_SENT_THIS_MANY_TIMES = 3

export type Nudge =
  | { ask: 'the-owner' }
  | { ask: 'again'; question?: string }
  | { report: 'to-its-starter'; starterSessionId: string }

export interface StoppedSession {
  koloftsOwn: boolean
  closesItselfWhenDone: boolean
  replyWentElsewhere: boolean
  openStarter: string | undefined
  itsStarterIsGone: boolean
}

export type WhyNotNudged =
  | 'koloft-own-session'
  | 'closes-itself-when-done'
  | 'its-reply-went-to-another-session'
  | 'it-asked-and-the-owner-only-talked'

export type WhyHeld = 'working-or-asking' | 'owner-has-unsent-words' | 'waits-on-other-work'

export function whyNotNudged(s: StoppedSession): WhyNotNudged | null {
  if (s.koloftsOwn) return 'koloft-own-session'
  if (s.closesItselfWhenDone) return 'closes-itself-when-done'
  if (s.replyWentElsewhere && !s.itsStarterIsGone) return 'its-reply-went-to-another-session'
  return null
}

export function nudgeFor(s: StoppedSession): Nudge | null {
  if (whyNotNudged(s)) return null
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
  ownerHasUnsentWords(tabId: string): boolean
  ownerPressedEnterAt(tabId: string): number | undefined
  waitsOnAnother(tabId: string): boolean
  stopped(tabId: string): StoppedSession
  tell(tabId: string, nudge: Nudge): Promise<boolean>
  note(tabId: string, what: string): void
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
  private timesNotArrived = new Map<string, number>()
  private lastNoted = new Map<string, string>()

  constructor(private readonly d: StoppedNudgeDeps) {}

  turnStarted(tabId: string): void {
    this.quietSince.delete(tabId)
    this.timesNotArrived.delete(tabId)
    this.lastNoted.delete(tabId)
    this.turnSeen.add(tabId)
    if (this.wentOnAfterItsQuestion(tabId)) return
    const itsNudgeStartedIt = this.toldJustNow(tabId)
    this.toldAt.delete(tabId)
    this.askedInItsTurn.delete(tabId)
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
    return (
      at !== undefined &&
      this.d.now() - at <= A_TOLD_SESSION_STARTS_ITS_TURN_WITHIN_MS &&
      this.ownerPressedEnterAt(tabId) < at
    )
  }

  private ownerPressedEnterAt(tabId: string): number {
    return this.d.ownerPressedEnterAt(tabId) ?? Number.NEGATIVE_INFINITY
  }

  asked(tabId: string): void {
    const itsFirstAskInANudgedTurn =
      this.startedByANudge.has(tabId) && !this.askedInItsTurn.has(tabId)
    if (itsFirstAskInANudgedTurn)
      this.itsAskIsANudges.set(tabId, !this.toldToAskItsOwnAgain.has(tabId))
    else if (this.turnSeen.has(tabId)) this.itsAskIsANudges.set(tabId, false)
    else this.itsAskIsANudges.delete(tabId)
    this.askedInItsTurn.add(tabId)
    this.workedAfterAnyQuestion.delete(tabId)
  }

  asksForANudge(tabId: string): boolean | undefined {
    return this.itsAskIsANudges.get(tabId)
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
    this.timesNotArrived.delete(tabId)
    this.lastNoted.delete(tabId)
    if (turn.cutShort || onlyAnsweredANudge || reportedForANudge) {
      this.quietSince.delete(tabId)
      const why = turn.cutShort
        ? `its-turn-was-${turn.cutShort}`
        : onlyAnsweredANudge
          ? 'it-answered-a-nudge-without-asking'
          : 'it-reported-to-its-starter'
      this.d.note(tabId, `not told: ${why}`)
    } else this.quietSince.set(tabId, this.d.now())
    return { onlyAnsweredANudge }
  }

  willNudge(tabId: string): boolean {
    if (this.toldJustNow(tabId)) return true
    return this.quietSince.has(tabId) && !this.whyHeld(tabId) && !!this.nudgeOf(tabId)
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
    this.timesNotArrived.delete(tabId)
    this.lastNoted.delete(tabId)
  }

  private whyHeld(tabId: string): WhyHeld | null {
    const status = this.d.statusOf(tabId)
    if (status !== 'waiting' && status !== 'idle') return 'working-or-asking'
    if (this.d.ownerHasUnsentWords(tabId)) return 'owner-has-unsent-words'
    if (this.d.waitsOnAnother(tabId)) return 'waits-on-other-work'
    return null
  }

  check(): void {
    const now = this.d.now()
    for (const [tabId, since] of this.quietSince) {
      if (this.d.statusOf(tabId) === undefined) {
        this.quietSince.delete(tabId)
        continue
      }
      const held = this.whyHeld(tabId)
      if (held) {
        this.quietSince.set(tabId, now)
        this.noteOnce(tabId, `held: ${held}`)
        continue
      }
      const leftAloneSince = Math.max(since, this.ownerPressedEnterAt(tabId))
      if (now - leftAloneSince < this.d.quietMs) continue
      const why = this.whyNotNudgedNow(tabId)
      if (why) {
        this.noteOnce(tabId, `not told: ${why}`)
        continue
      }
      const nudge = nudgeFor(this.d.stopped(tabId))
      if (!nudge) continue
      this.quietSince.delete(tabId)
      this.lastNoted.delete(tabId)
      this.d.note(tabId, 'ask' in nudge ? 'told to ask the owner' : 'told to report to its starter')
      void this.tell(tabId, nudge, true)
    }
  }

  private noteOnce(tabId: string, what: string): void {
    if (this.lastNoted.get(tabId) === what) return
    this.lastNoted.set(tabId, what)
    this.d.note(tabId, what)
  }

  private whyNotNudgedNow(tabId: string): WhyNotNudged | null {
    if (this.askedForANudgeAndThenOnlyTalked(tabId)) return 'it-asked-and-the-owner-only-talked'
    return whyNotNudged(this.d.stopped(tabId))
  }

  private nudgeOf(tabId: string): Nudge | null {
    return this.whyNotNudgedNow(tabId) ? null : nudgeFor(this.d.stopped(tabId))
  }

  private tell(tabId: string, nudge: Nudge, sentAgainIfItDoesNotArrive = false): Promise<boolean> {
    const at = this.d.now()
    this.toldToAskItsOwnAgain.delete(tabId)
    this.toldAt.set(tabId, at)
    this.askedInItsTurn.delete(tabId)
    this.workedAfterAnyQuestion.delete(tabId)
    if ('report' in nudge) this.toldToReport.add(tabId)
    else this.toldToReport.delete(tabId)
    const notTold = (): false => {
      if (this.toldAt.get(tabId) !== at) return false
      this.toldAt.delete(tabId)
      if (sentAgainIfItDoesNotArrive) this.waitToSendItAgain(tabId)
      return false
    }
    return this.d.tell(tabId, nudge).then((told) => told || notTold(), notTold)
  }

  private waitToSendItAgain(tabId: string): void {
    const times = (this.timesNotArrived.get(tabId) ?? 0) + 1
    this.timesNotArrived.set(tabId, times)
    if (times >= A_NUDGE_THAT_DID_NOT_ARRIVE_IS_SENT_THIS_MANY_TIMES)
      return this.d.note(tabId, `not told: the nudge did not arrive ${times} times`)
    this.d.note(tabId, 'the nudge did not arrive, to be sent again')
    this.quietSince.set(tabId, this.d.now())
  }
}
