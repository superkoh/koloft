import type { PendingAsk } from '@core/agent/ask'
import type { SessionStatus } from '@shared/types'
import type { Turn } from '@shared/turns'
import {
  askTheOwnerAboutNotClosing,
  askTheOwnerWhatIsNext,
  askYourQuestionAgain,
  reportToYourStarter,
  showYourPlanAgain
} from '../shared/nudgeWords'
import type { ReaskPayload } from './attention'

export const NUDGED_AFTER_QUIET_MS = 5_000
export const A_TOLD_SESSION_STARTS_ITS_TURN_WITHIN_MS = 60_000
const A_CLOSED_DIALOG = ''

export type Nudge =
  | { ask: 'the-owner' }
  | { ask: 'about-not-closing'; why: string }
  | { ask: 'again'; question?: string }
  | { ask: 'show-plan-again'; plan?: string }
  | { report: 'to-its-starter'; starterSessionId: string }

export interface StoppedSession {
  koloftsOwn: boolean
  closesItselfWhenDone: boolean
  notClosedBecause?: string
  replyWentElsewhere: boolean
  replyWentToItsOpenStarter: boolean
  openStarter: string | undefined
  itsStarterMayStillHaveATab: boolean
  ownerTurnedWhatIsNextAsksOff: boolean
}

type WhyNotNudged =
  | 'koloft-own-session'
  | 'closes-itself-when-done'
  | 'its-reply-went-to-another-session'
  | 'its-reply-went-to-its-open-starter'

type WhyHeld =
  'working-or-asking' | 'owner-has-unsent-words' | 'a-message-is-on-its-way' | 'waits-on-other-work'

function whyNotNudged(s: StoppedSession): WhyNotNudged | null {
  if (s.koloftsOwn) return 'koloft-own-session'
  if (s.closesItselfWhenDone) return 'closes-itself-when-done'
  if (s.replyWentElsewhere) return 'its-reply-went-to-another-session'
  if (s.replyWentToItsOpenStarter) return 'its-reply-went-to-its-open-starter'
  return null
}

const mayChangeLater = (why: WhyNotNudged): boolean =>
  why === 'its-reply-went-to-its-open-starter' || why === 'closes-itself-when-done'

function nudgeFor(s: StoppedSession, alreadyToldNotClosed?: string): Nudge {
  if (s.openStarter) return { report: 'to-its-starter', starterSessionId: s.openStarter }
  if (s.notClosedBecause && s.notClosedBecause !== alreadyToldNotClosed)
    return { ask: 'about-not-closing', why: s.notClosedBecause }
  return { ask: 'the-owner' }
}

const whatWasTold = (nudge: Nudge): string => {
  if (!('ask' in nudge)) return 'told to report to its starter'
  if (nudge.ask === 'about-not-closing')
    return `told to ask the owner about not closing: ${nudge.why}`
  if (nudge.ask === 'show-plan-again') return 'told to show the plan again'
  return 'told to ask the owner'
}

export function nudgeWords(nudge: Nudge, questionTool: string): string {
  if (!('ask' in nudge)) return reportToYourStarter(nudge.starterSessionId)
  if (nudge.ask === 'again') return askYourQuestionAgain(questionTool, nudge.question)
  if (nudge.ask === 'show-plan-again') return showYourPlanAgain(nudge.plan)
  if (nudge.ask === 'about-not-closing') return askTheOwnerAboutNotClosing(questionTool, nudge.why)
  return askTheOwnerWhatIsNext(questionTool)
}

export interface StoppedNudgeDeps {
  now(): number
  quietMs: number
  statusOf(tabId: string): SessionStatus | undefined
  sessionIdOf(tabId: string): string | undefined
  alreadyAsking(tabId: string): boolean
  onOwedChanged(sessionIds: string[], repliedToItsStarter: string[]): void
  ownerHasUnsentWords(tabId: string): boolean
  ownerSentAPromptAt(tabId: string): number | undefined
  koloftSpokeToItAt(tabId: string): number | undefined
  aMessageIsOnItsWay(tabId: string): boolean
  waitsOnAnother(tabId: string): boolean
  waitsOnAnyOtherWork(tabId: string): boolean
  stopped(tabId: string): StoppedSession
  tell(tabId: string, nudge: Nudge): Promise<boolean>
  note(tabId: string, what: string): void
}

export class StoppedNudge {
  private quietSince = new Map<string, number>()
  private toldAt = new Map<string, number>()
  private startedByANudge = new Set<string>()
  private askedInItsTurn = new Set<string>()
  private workedInItsTurn = new Set<string>()
  private toldToReport = new Set<string>()
  private reportedInItsTurn = new Set<string>()
  private toldToReportWithoutReporting = new Set<string>()
  private itsAskIsANudges = new Map<string, boolean>()
  private turnSeen = new Set<string>()
  private toldToAskItsOwnAgain = new Set<string>()
  private openDialogReadYet = new Map<string, boolean>()
  private questionOfItsTurn = new Map<string, string>()
  private lastNoted = new Map<string, string>()
  private lookedAtOncePerWait = new Set<string>()
  private waitedOnOtherWork = new Set<string>()
  private choseToWaitOnOtherWork = new Set<string>()
  private toldNotClosed = new Map<string, string>()
  private owedSessions = new Set<string>()
  private owedOfLastRun = new Set<string>()
  private repliedToItsStarter = new Set<string>()
  private sessionByTab = new Map<string, string>()
  private awaitingQuietOnBind = new Set<string>()
  private closedQuestionForAMessage = new Set<string>()

  constructor(
    private readonly d: StoppedNudgeDeps,
    lastRunOwed: Iterable<string> = [],
    lastRunRepliedToItsStarter: Iterable<string> = []
  ) {
    for (const id of lastRunOwed) {
      this.owedSessions.add(id)
      this.owedOfLastRun.add(id)
    }
    for (const id of lastRunRepliedToItsStarter)
      if (this.owedSessions.has(id)) this.repliedToItsStarter.add(id)
  }

  private owedChanged(): void {
    this.d.onOwedChanged([...this.owedSessions], [...this.repliedToItsStarter])
  }

  private stopped(tabId: string): StoppedSession {
    const s = this.d.stopped(tabId)
    const sessionId = this.sessionOf(tabId)
    if (!sessionId || !this.owedSessions.has(sessionId)) return s
    if (s.replyWentToItsOpenStarter) {
      if (!this.repliedToItsStarter.has(sessionId)) {
        this.repliedToItsStarter.add(sessionId)
        this.owedChanged()
      }
      return s
    }
    const repliedBeforeKoloftRestarted =
      this.owedOfLastRun.has(sessionId) && this.repliedToItsStarter.has(sessionId)
    return repliedBeforeKoloftRestarted && s.itsStarterMayStillHaveATab
      ? { ...s, replyWentToItsOpenStarter: true }
      : s
  }

  private notRepliedToItsStarterYet(tabId: string): void {
    const sessionId = this.sessionOf(tabId)
    if (sessionId && this.repliedToItsStarter.delete(sessionId)) this.owedChanged()
  }

  private sessionOf(tabId: string): string | undefined {
    const cached = this.sessionByTab.get(tabId)
    if (cached) return cached
    const id = this.d.sessionIdOf(tabId)
    if (id) this.sessionByTab.set(tabId, id)
    return id
  }

  private owe(sessionId: string | undefined): void {
    if (!sessionId) return
    const added = !this.owedSessions.has(sessionId)
    this.owedSessions.add(sessionId)
    this.owedOfLastRun.delete(sessionId)
    if (added) this.owedChanged()
  }

  private clearOwed(sessionId: string | undefined): void {
    if (!sessionId) return
    this.owedOfLastRun.delete(sessionId)
    this.repliedToItsStarter.delete(sessionId)
    if (this.owedSessions.delete(sessionId)) this.owedChanged()
  }

  private clearOwedForTab(tabId: string): void {
    if (!this.owedSessions.size) return
    this.clearOwed(this.sessionOf(tabId))
  }

  private resumeOwed(tabId: string, sessionId: string | undefined): void {
    if (!sessionId || !this.owedSessions.has(sessionId)) return
    if (this.quietSince.has(tabId) || this.toldJustNow(tabId) || this.startedByANudge.has(tabId))
      return
    if (this.d.alreadyAsking(tabId)) return this.clearOwed(sessionId)
    const why = whyNotNudged(this.stopped(tabId))
    if (why && !mayChangeLater(why)) return this.clearOwed(sessionId)
    const status = this.d.statusOf(tabId)
    if (status !== 'waiting' && status !== 'idle') {
      this.awaitingQuietOnBind.add(tabId)
      return
    }
    this.awaitingQuietOnBind.delete(tabId)
    this.quietSince.set(tabId, this.d.now())
    this.d.note(tabId, 'woke without having asked')
  }

  private resetTab(tabId: string): void {
    this.noLongerOnTheList(tabId)
    this.awaitingQuietOnBind.delete(tabId)
    this.toldAt.delete(tabId)
    this.startedByANudge.delete(tabId)
    this.askedInItsTurn.delete(tabId)
    this.workedInItsTurn.delete(tabId)
    this.toldToReport.delete(tabId)
    this.reportedInItsTurn.delete(tabId)
    this.toldToReportWithoutReporting.delete(tabId)
    this.choseToWaitOnOtherWork.delete(tabId)
    this.itsAskIsANudges.delete(tabId)
    this.turnSeen.delete(tabId)
    this.toldToAskItsOwnAgain.delete(tabId)
    this.questionOfItsTurn.delete(tabId)
    this.openDialogReadYet.delete(tabId)
    this.toldNotClosed.delete(tabId)
    this.closedQuestionForAMessage.delete(tabId)
  }

  turnStarted(tabId: string, beganBeforeThisRun = false): void {
    this.noLongerOnTheList(tabId)
    this.awaitingQuietOnBind.delete(tabId)
    if (!beganBeforeThisRun) this.turnSeen.add(tabId)
    if (this.wentOnAfterItsQuestion(tabId)) return
    this.choseToWaitOnOtherWork.delete(tabId)
    const itsNudgeStartedIt = this.toldJustNow(tabId)
    this.toldAt.delete(tabId)
    this.askedInItsTurn.delete(tabId)
    this.questionOfItsTurn.delete(tabId)
    this.workedInItsTurn.delete(tabId)
    this.itsAskIsANudges.delete(tabId)
    this.closedQuestionForAMessage.delete(tabId)
    if (itsNudgeStartedIt) return void this.startedByANudge.add(tabId)
    this.startedByANudge.delete(tabId)
    this.toldToReport.delete(tabId)
    this.reportedInItsTurn.delete(tabId)
    this.toldToReportWithoutReporting.delete(tabId)
    this.clearOwedForTab(tabId)
  }

  private wentOnAfterItsQuestion(tabId: string): boolean {
    return this.d.statusOf(tabId) === 'approval'
  }

  private toldJustNow(tabId: string): boolean {
    const at = this.toldAt.get(tabId)
    return (
      at !== undefined &&
      this.d.now() - at <= A_TOLD_SESSION_STARTS_ITS_TURN_WITHIN_MS &&
      this.ownerSentAPromptAt(tabId) < at
    )
  }

  private ownerSentAPromptAt(tabId: string): number {
    return this.d.ownerSentAPromptAt(tabId) ?? Number.NEGATIVE_INFINITY
  }

  private noLongerOnTheList(tabId: string): void {
    this.quietSince.delete(tabId)
    this.lookedAtOncePerWait.delete(tabId)
    this.waitedOnOtherWork.delete(tabId)
    this.lastNoted.delete(tabId)
  }

  private askedAQuestion(tabId: string, asked: string): void {
    const itsFirstAskInANudgedTurn =
      this.startedByANudge.has(tabId) && !this.questionOfItsTurn.has(tabId)
    if (itsFirstAskInANudgedTurn)
      this.itsAskIsANudges.set(tabId, !this.toldToAskItsOwnAgain.has(tabId))
    else if (this.turnSeen.has(tabId)) this.itsAskIsANudges.set(tabId, false)
    else this.itsAskIsANudges.delete(tabId)
    this.questionOfItsTurn.set(tabId, asked)
  }

  dialogOpened(tabId: string): void {
    this.openDialogReadYet.set(tabId, false)
    this.askedInItsTurn.add(tabId)
    this.closedQuestionForAMessage.delete(tabId)
    this.awaitingQuietOnBind.delete(tabId)
    this.clearOwedForTab(tabId)
  }

  dialogShows(tabId: string, ask: PendingAsk): boolean | undefined {
    const aQuestion =
      ask.what.kind === 'questions' && !ask.what.questions.some((q) => q.approvesATool)
    if (!this.openDialogReadYet.has(tabId)) return aQuestion ? undefined : false
    this.openDialogReadYet.set(tabId, true)
    if (!aQuestion) return false
    const asked = JSON.stringify(ask.what)
    if (this.questionOfItsTurn.get(tabId) !== asked) this.askedAQuestion(tabId, asked)
    return this.itsAskIsANudges.get(tabId)
  }

  dialogClosed(tabId: string): void {
    const mayHaveBeenAQuestion = this.openDialogReadYet.get(tabId) === false
    if (mayHaveBeenAQuestion || this.questionOfItsTurn.has(tabId))
      this.questionOfItsTurn.set(tabId, A_CLOSED_DIALOG)
    this.openDialogReadYet.delete(tabId)
  }

  askAgain(
    tabId: string,
    payload: ReaskPayload = { kind: 'questions', itsOwn: false }
  ): Promise<boolean> {
    if (payload.kind === 'plan')
      return this.tell(tabId, { ask: 'show-plan-again', plan: payload.plan })
    const told = this.tell(tabId, {
      ask: 'again',
      ...(payload.question && { question: payload.question })
    })
    if (payload.itsOwn) this.toldToAskItsOwnAgain.add(tabId)
    return told
  }

  didSomething(tabId: string): void {
    this.workedInItsTurn.add(tabId)
  }

  reportedToStarter(tabId: string): void {
    this.reportedInItsTurn.add(tabId)
  }

  onlyAnswersANudge(tabId: string): boolean {
    if (!this.startedByANudge.has(tabId) || this.askedInItsTurn.has(tabId)) return false
    return this.toldToReport.has(tabId) || !this.workedInItsTurn.has(tabId)
  }

  turnEnded(
    tabId: string,
    turn: Pick<Turn, 'cutShort'>,
    endedAfterTheNextBegan = false
  ): { onlyAnsweredANudge: boolean } {
    if (this.toldJustNow(tabId)) this.startedByANudge.add(tabId)
    this.toldAt.delete(tabId)
    this.notRepliedToItsStarterYet(tabId)
    const onlyAnsweredANudge = this.onlyAnswersANudge(tabId)
    const inNudgedReportTurn = this.startedByANudge.has(tabId) && this.toldToReport.has(tabId)
    const reported = this.reportedInItsTurn.delete(tabId)
    this.noLongerOnTheList(tabId)
    this.awaitingQuietOnBind.delete(tabId)
    const closedByKoloft = this.closedQuestionForAMessage.delete(tabId)
    const cutShort = closedByKoloft && turn.cutShort === 'interrupted' ? undefined : turn.cutShort
    if (cutShort || endedAfterTheNextBegan) {
      this.toldToReportWithoutReporting.delete(tabId)
      if (!endedAfterTheNextBegan) this.clearOwedForTab(tabId)
      const why = cutShort ? `its-turn-was-${cutShort}` : 'its-turn-ended-after-the-next-began'
      this.d.note(tabId, `not told: ${why}`)
      return { onlyAnsweredANudge }
    }
    const stopTelling = (why: string): { onlyAnsweredANudge: boolean } => {
      this.toldToReportWithoutReporting.delete(tabId)
      this.clearOwedForTab(tabId)
      this.d.note(tabId, `not told: ${why}`)
      return { onlyAnsweredANudge }
    }
    if (inNudgedReportTurn) {
      if (reported) return stopTelling('it-reported-to-its-starter')
      if (this.toldToReportWithoutReporting.has(tabId))
        return stopTelling('it-answered-a-nudge-without-reporting')
      this.toldToReportWithoutReporting.add(tabId)
    } else {
      this.toldToReportWithoutReporting.delete(tabId)
      const choseNotToAsk = this.startedByANudge.has(tabId) && !this.askedInItsTurn.has(tabId)
      if (choseNotToAsk && this.d.waitsOnAnyOtherWork(tabId)) this.choseToWaitOnOtherWork.add(tabId)
      else if (choseNotToAsk && !this.workedInItsTurn.has(tabId))
        return stopTelling('it-answered-a-nudge-without-asking')
    }
    this.quietSince.set(tabId, this.d.now())
    this.owe(this.sessionOf(tabId))
    return { onlyAnsweredANudge }
  }

  settleOwed(tabId: string): void {
    if (!this.quietSince.has(tabId)) return
    const why = whyNotNudged(this.stopped(tabId))
    if (why && !mayChangeLater(why)) this.clearOwedForTab(tabId)
  }

  sessionBound(tabId: string, sessionId: string): void {
    const prev = this.sessionByTab.get(tabId)
    this.sessionByTab.set(tabId, sessionId)
    if (prev && prev !== sessionId) {
      this.resetTab(tabId)
      this.clearOwed(prev)
      this.resumeOwed(tabId, sessionId)
      return
    }
    if (prev === sessionId) return
    if (this.quietSince.has(tabId)) this.owe(sessionId)
    else this.resumeOwed(tabId, sessionId)
  }

  becameQuiet(tabId: string): void {
    if (!this.awaitingQuietOnBind.delete(tabId)) return
    this.resumeOwed(tabId, this.sessionOf(tabId))
  }

  ownerTookOver(tabId: string, sessionId?: string): void {
    if (sessionId) this.sessionByTab.set(tabId, sessionId)
    this.noLongerOnTheList(tabId)
    this.awaitingQuietOnBind.delete(tabId)
    this.clearOwed(sessionId ?? this.sessionOf(tabId))
  }

  forgetSession(sessionId: string): void {
    this.clearOwed(sessionId)
  }

  owedList(): string[] {
    return [...this.owedSessions]
  }

  forgetLastRunGone(stillThere: (sessionId: string) => boolean): void {
    let changed = false
    for (const id of [...this.owedOfLastRun]) {
      if (stillThere(id)) continue
      this.owedOfLastRun.delete(id)
      this.repliedToItsStarter.delete(id)
      if (this.owedSessions.delete(id)) changed = true
    }
    if (changed) this.owedChanged()
  }

  questionClosedForAMessage(tabId: string): void {
    this.toldAt.delete(tabId)
    this.startedByANudge.delete(tabId)
    this.askedInItsTurn.delete(tabId)
    this.questionOfItsTurn.delete(tabId)
    this.itsAskIsANudges.delete(tabId)
    this.reportedInItsTurn.delete(tabId)
    this.toldToReportWithoutReporting.delete(tabId)
    this.closedQuestionForAMessage.add(tabId)
    this.d.note(tabId, 'its question was closed for a message')
  }

  leftWithoutItsQuestion(tabId: string): void {
    this.d.note(tabId, 'the message its question was closed for did not arrive')
    this.quietSince.set(tabId, this.d.now())
    this.owe(this.sessionOf(tabId))
  }

  keptAwakeForItsNudge(tabId: string): boolean {
    return (
      (this.waitedOnOtherWork.has(tabId) && this.quietSince.has(tabId)) ||
      this.toldJustNow(tabId) ||
      (this.toldAt.has(tabId) && this.d.aMessageIsOnItsWay(tabId))
    )
  }

  forget(tabId: string, dropOwed = false): void {
    const sessionId = dropOwed ? this.sessionByTab.get(tabId) : undefined
    this.resetTab(tabId)
    this.sessionByTab.delete(tabId)
    if (dropOwed) this.clearOwed(sessionId)
  }

  private whyHeld(tabId: string, status: SessionStatus): WhyHeld | null {
    if (status !== 'waiting' && status !== 'idle') return 'working-or-asking'
    if (this.d.ownerHasUnsentWords(tabId)) return 'owner-has-unsent-words'
    if (this.d.aMessageIsOnItsWay(tabId)) return 'a-message-is-on-its-way'
    if (this.d.waitsOnAnother(tabId)) return 'waits-on-other-work'
    if (this.choseToWaitOnOtherWork.has(tabId) && this.d.waitsOnAnyOtherWork(tabId))
      return 'waits-on-other-work'
    return null
  }

  check(): void {
    for (const tabId of [...this.awaitingQuietOnBind]) {
      const status = this.d.statusOf(tabId)
      if (status !== 'waiting' && status !== 'idle') continue
      this.awaitingQuietOnBind.delete(tabId)
      this.resumeOwed(tabId, this.sessionOf(tabId))
    }
    const now = this.d.now()
    for (const [tabId, since] of this.quietSince) {
      if (this.lookedAtOncePerWait.has(tabId) && now - since < this.d.quietMs) continue
      const status = this.d.statusOf(tabId)
      if (status === undefined) {
        this.noLongerOnTheList(tabId)
        continue
      }
      const held = this.whyHeld(tabId, status)
      if (held) {
        if (held === 'waits-on-other-work') this.waitedOnOtherWork.add(tabId)
        this.lookedAtOncePerWait.delete(tabId)
        this.quietSince.set(tabId, now)
        this.noteOnce(tabId, `held: ${held}`)
        continue
      }
      const leftAloneSince = Math.max(
        since,
        this.ownerSentAPromptAt(tabId),
        this.d.koloftSpokeToItAt(tabId) ?? since
      )
      if (now - leftAloneSince < this.d.quietMs) continue
      const stopped = this.stopped(tabId)
      const why = whyNotNudged(stopped)
      if (why && mayChangeLater(why)) {
        this.lookedAtOncePerWait.add(tabId)
        this.waitedOnOtherWork.delete(tabId)
        this.quietSince.set(tabId, now)
        this.noteOnce(tabId, `not told: ${why}`)
        continue
      }
      this.noLongerOnTheList(tabId)
      if (why) {
        this.clearOwedForTab(tabId)
        this.d.note(tabId, `not told: ${why}`)
        continue
      }
      const nudge = nudgeFor(stopped, this.alreadyToldNotClosed(tabId))
      if ('ask' in nudge && nudge.ask === 'the-owner' && stopped.ownerTurnedWhatIsNextAsksOff) {
        this.clearOwedForTab(tabId)
        this.d.note(tabId, 'not told: owner-turned-what-is-next-asks-off')
        continue
      }
      this.d.note(tabId, whatWasTold(nudge))
      void this.tell(tabId, nudge).then((arrived) => {
        if (!arrived) this.d.note(tabId, 'the nudge did not arrive')
      })
    }
  }

  private noteOnce(tabId: string, what: string): void {
    if (this.lastNoted.get(tabId) === what) return
    this.lastNoted.set(tabId, what)
    this.d.note(tabId, what)
  }

  private alreadyToldNotClosed(tabId: string): string | undefined {
    return this.toldToReportWithoutReporting.has(tabId) ? undefined : this.toldNotClosed.get(tabId)
  }

  private tell(tabId: string, nudge: Nudge): Promise<boolean> {
    const at = this.d.now()
    this.toldToAskItsOwnAgain.delete(tabId)
    this.toldAt.set(tabId, at)
    this.closedQuestionForAMessage.delete(tabId)
    this.askedInItsTurn.delete(tabId)
    this.questionOfItsTurn.delete(tabId)
    this.workedInItsTurn.delete(tabId)
    this.reportedInItsTurn.delete(tabId)
    if ('report' in nudge) this.toldToReport.add(tabId)
    else this.toldToReport.delete(tabId)
    const isAboutNotClosing = 'ask' in nudge && nudge.ask === 'about-not-closing'
    const prevNotClosed = this.toldNotClosed.get(tabId)
    if (isAboutNotClosing) this.toldNotClosed.set(tabId, nudge.why)
    const notTold = (): false => {
      if (this.toldAt.get(tabId) === at) {
        this.toldAt.delete(tabId)
        if (isAboutNotClosing) {
          if (prevNotClosed === undefined) this.toldNotClosed.delete(tabId)
          else this.toldNotClosed.set(tabId, prevNotClosed)
        }
      }
      return false
    }
    return this.d.tell(tabId, nudge).then((told) => told || notTold(), notTold)
  }
}
