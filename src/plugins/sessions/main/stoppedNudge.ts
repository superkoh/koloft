import type { PendingAsk } from '@core/agent/ask'
import type { SessionStatus } from '@shared/types'
import type { Turn } from '@shared/turns'
import {
  askTheOwnerWhatIsNext,
  askYourQuestionAgain,
  reportToYourStarter
} from '../shared/nudgeWords'

export const NUDGED_AFTER_QUIET_MS = 5_000
export const A_TOLD_SESSION_STARTS_ITS_TURN_WITHIN_MS = 60_000
const A_CLOSED_DIALOG = ''

export type Nudge =
  | { ask: 'the-owner' }
  | { ask: 'again'; question?: string }
  | { report: 'to-its-starter'; starterSessionId: string }

export interface StoppedSession {
  koloftsOwn: boolean
  closesItselfWhenDone: boolean
  replyWentElsewhere: boolean
  replyWentToItsOpenStarter: boolean
  openStarter: string | undefined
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

function nudgeFor(s: StoppedSession): Nudge {
  return s.openStarter
    ? { report: 'to-its-starter', starterSessionId: s.openStarter }
    : { ask: 'the-owner' }
}

const whatWasTold = (nudge: Nudge): string =>
  'ask' in nudge ? 'told to ask the owner' : 'told to report to its starter'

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
  ownerSentAPromptAt(tabId: string): number | undefined
  koloftSpokeToItAt(tabId: string): number | undefined
  aMessageIsOnItsWay(tabId: string): boolean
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
  private openDialogReadYet = new Map<string, boolean>()
  private questionOfItsTurn = new Map<string, string>()
  private lastNoted = new Map<string, string>()
  private waitsForItsStarterToGo = new Set<string>()

  constructor(private readonly d: StoppedNudgeDeps) {}

  turnStarted(tabId: string): void {
    this.noLongerOnTheList(tabId)
    this.turnSeen.add(tabId)
    if (this.wentOnAfterItsQuestion(tabId)) return
    const itsNudgeStartedIt = this.toldJustNow(tabId)
    this.toldAt.delete(tabId)
    this.askedInItsTurn.delete(tabId)
    this.questionOfItsTurn.delete(tabId)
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
      this.ownerSentAPromptAt(tabId) < at
    )
  }

  private ownerSentAPromptAt(tabId: string): number {
    return this.d.ownerSentAPromptAt(tabId) ?? Number.NEGATIVE_INFINITY
  }

  private noLongerOnTheList(tabId: string): void {
    this.quietSince.delete(tabId)
    this.waitsForItsStarterToGo.delete(tabId)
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
    this.workedAfterAnyQuestion.delete(tabId)
  }

  dialogShows(tabId: string, ask: PendingAsk): boolean | undefined {
    const aQuestion = ask.what.kind === 'questions'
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

  turnEnded(
    tabId: string,
    turn: Pick<Turn, 'cutShort'>,
    endedAfterTheNextBegan = false
  ): { onlyAnsweredANudge: boolean } {
    if (this.toldJustNow(tabId)) this.startedByANudge.add(tabId)
    this.toldAt.delete(tabId)
    const onlyAnsweredANudge = this.onlyAnswersANudge(tabId)
    const reportedForANudge = this.startedByANudge.has(tabId) && this.toldToReport.has(tabId)
    this.noLongerOnTheList(tabId)
    if (turn.cutShort || endedAfterTheNextBegan || onlyAnsweredANudge || reportedForANudge) {
      const why = turn.cutShort
        ? `its-turn-was-${turn.cutShort}`
        : endedAfterTheNextBegan
          ? 'its-turn-ended-after-the-next-began'
          : onlyAnsweredANudge
            ? 'it-answered-a-nudge-without-asking'
            : 'it-reported-to-its-starter'
      this.d.note(tabId, `not told: ${why}`)
    } else this.quietSince.set(tabId, this.d.now())
    return { onlyAnsweredANudge }
  }

  questionClosedForAMessage(tabId: string): void {
    this.toldAt.delete(tabId)
    this.startedByANudge.delete(tabId)
    this.askedInItsTurn.delete(tabId)
    this.questionOfItsTurn.delete(tabId)
    this.itsAskIsANudges.delete(tabId)
    this.d.note(tabId, 'its question was closed for a message')
  }

  leftWithoutItsQuestion(tabId: string): void {
    this.d.note(tabId, 'the message its question was closed for did not arrive')
    this.quietSince.set(tabId, this.d.now())
  }

  willNudge(tabId: string): boolean {
    if (this.toldJustNow(tabId)) return true
    return this.quietSince.has(tabId) && !this.whyHeld(tabId) && !!this.nudgeOf(tabId)
  }

  forget(tabId: string): void {
    this.noLongerOnTheList(tabId)
    this.toldAt.delete(tabId)
    this.startedByANudge.delete(tabId)
    this.askedInItsTurn.delete(tabId)
    this.workedAfterAnyQuestion.delete(tabId)
    this.toldToReport.delete(tabId)
    this.itsAskIsANudges.delete(tabId)
    this.turnSeen.delete(tabId)
    this.toldToAskItsOwnAgain.delete(tabId)
    this.questionOfItsTurn.delete(tabId)
    this.openDialogReadYet.delete(tabId)
  }

  private whyHeld(tabId: string, status = this.d.statusOf(tabId)): WhyHeld | null {
    if (status !== 'waiting' && status !== 'idle') return 'working-or-asking'
    if (this.d.ownerHasUnsentWords(tabId)) return 'owner-has-unsent-words'
    if (this.d.aMessageIsOnItsWay(tabId)) return 'a-message-is-on-its-way'
    if (this.d.waitsOnAnother(tabId)) return 'waits-on-other-work'
    return null
  }

  check(): void {
    const now = this.d.now()
    for (const [tabId, since] of this.quietSince) {
      const itsStarterIsLookedAtOncePerWait = this.waitsForItsStarterToGo.has(tabId)
      if (itsStarterIsLookedAtOncePerWait && now - since < this.d.quietMs) continue
      const status = this.d.statusOf(tabId)
      if (status === undefined) {
        this.noLongerOnTheList(tabId)
        continue
      }
      const held = this.whyHeld(tabId, status)
      if (held) {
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
      const stopped = this.d.stopped(tabId)
      const why = this.whyNotNudgedNow(tabId, stopped)
      if (why === 'its-reply-went-to-its-open-starter') {
        this.waitsForItsStarterToGo.add(tabId)
        this.quietSince.set(tabId, now)
        this.noteOnce(tabId, `not told: ${why}`)
        continue
      }
      this.noLongerOnTheList(tabId)
      if (why) {
        this.d.note(tabId, `not told: ${why}`)
        continue
      }
      const nudge = nudgeFor(stopped)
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

  private whyNotNudgedNow(
    tabId: string,
    stopped: StoppedSession
  ): WhyNotNudged | 'it-asked-and-the-owner-only-talked' | null {
    if (this.askedForANudgeAndThenOnlyTalked(tabId)) return 'it-asked-and-the-owner-only-talked'
    return whyNotNudged(stopped)
  }

  private nudgeOf(tabId: string): Nudge | null {
    const stopped = this.d.stopped(tabId)
    return this.whyNotNudgedNow(tabId, stopped) ? null : nudgeFor(stopped)
  }

  private tell(tabId: string, nudge: Nudge): Promise<boolean> {
    const at = this.d.now()
    this.toldToAskItsOwnAgain.delete(tabId)
    this.toldAt.set(tabId, at)
    this.askedInItsTurn.delete(tabId)
    this.questionOfItsTurn.delete(tabId)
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
