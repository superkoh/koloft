import type { SessionStatus } from '@shared/types'
import type { Turn } from '@shared/turns'
import {
  askTheOwnerAboutNotClosing,
  askTheOwnerWhatIsNext,
  askYourQuestionAgain,
  reportToYourStarter
} from '../shared/nudgeWords'

export const NUDGED_AFTER_QUIET_MS = 5_000
export const A_TOLD_SESSION_STARTS_ITS_TURN_WITHIN_MS = 60_000
const NUDGED_AT_MOST_WITHOUT_DOING_IT = 2

export type Nudge =
  | { ask: 'the-owner' }
  | { ask: 'about-not-closing'; why: string }
  | { ask: 'again'; question?: string }
  | { report: 'to-its-starter'; starterSessionId: string }

export interface StoppedSession {
  koloftsOwn: boolean
  closesItselfWhenDone: boolean
  notClosedBecause?: string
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
  return 'told to ask the owner'
}

export function nudgeWords(nudge: Nudge, questionTool: string): string {
  if (!('ask' in nudge)) return reportToYourStarter(nudge.starterSessionId)
  if (nudge.ask === 'again') return askYourQuestionAgain(questionTool, nudge.question)
  if (nudge.ask === 'about-not-closing') return askTheOwnerAboutNotClosing(questionTool, nudge.why)
  return askTheOwnerWhatIsNext(questionTool)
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
  private workedInItsTurn = new Set<string>()
  private toldToReport = new Set<string>()
  private toldToAskAgain = new Set<string>()
  private reportedInItsTurn = new Set<string>()
  private nudgedWithoutDoingIt = new Map<string, number>()
  private itsAskIsANudges = new Map<string, boolean>()
  private turnSeen = new Set<string>()
  private toldToAskItsOwnAgain = new Set<string>()
  private lastNoted = new Map<string, string>()
  private lookedAtOncePerWait = new Set<string>()
  private toldNotClosed = new Map<string, string>()

  constructor(private readonly d: StoppedNudgeDeps) {}

  turnStarted(tabId: string): void {
    this.noLongerOnTheList(tabId)
    this.turnSeen.add(tabId)
    if (this.wentOnAfterItsQuestion(tabId)) return
    const itsNudgeStartedIt = this.toldJustNow(tabId)
    this.toldAt.delete(tabId)
    this.askedInItsTurn.delete(tabId)
    this.workedInItsTurn.delete(tabId)
    this.itsAskIsANudges.delete(tabId)
    if (itsNudgeStartedIt) return void this.startedByANudge.add(tabId)
    this.startedByANudge.delete(tabId)
    this.toldToReport.delete(tabId)
    this.toldToAskAgain.delete(tabId)
    this.reportedInItsTurn.delete(tabId)
    this.nudgedWithoutDoingIt.delete(tabId)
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
    this.lastNoted.delete(tabId)
  }

  asked(tabId: string): void {
    const itsFirstAskInANudgedTurn =
      this.startedByANudge.has(tabId) && !this.askedInItsTurn.has(tabId)
    if (itsFirstAskInANudgedTurn)
      this.itsAskIsANudges.set(tabId, !this.toldToAskItsOwnAgain.has(tabId))
    else if (this.turnSeen.has(tabId)) this.itsAskIsANudges.set(tabId, false)
    else this.itsAskIsANudges.delete(tabId)
    this.askedInItsTurn.add(tabId)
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
    this.workedInItsTurn.add(tabId)
  }

  reportedToStarter(tabId: string): void {
    this.reportedInItsTurn.add(tabId)
  }

  inANudgedTurn(tabId: string): boolean {
    return this.startedByANudge.has(tabId)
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
    const onlyAnsweredANudge = this.onlyAnswersANudge(tabId)
    const inNudgedReportTurn = this.startedByANudge.has(tabId) && this.toldToReport.has(tabId)
    const reported = this.reportedInItsTurn.delete(tabId)
    this.noLongerOnTheList(tabId)
    if (turn.cutShort || endedAfterTheNextBegan) {
      this.nudgedWithoutDoingIt.delete(tabId)
      const why = turn.cutShort
        ? `its-turn-was-${turn.cutShort}`
        : 'its-turn-ended-after-the-next-began'
      this.d.note(tabId, `not told: ${why}`)
      return { onlyAnsweredANudge }
    }
    if (inNudgedReportTurn && reported) {
      this.nudgedWithoutDoingIt.delete(tabId)
      this.d.note(tabId, 'not told: it-reported-to-its-starter')
      return { onlyAnsweredANudge }
    }
    if (inNudgedReportTurn || onlyAnsweredANudge) {
      if (this.toldToAskAgain.has(tabId)) {
        this.nudgedWithoutDoingIt.delete(tabId)
        this.d.note(tabId, 'not told: it-answered-a-nudge-without-asking')
        return { onlyAnsweredANudge }
      }
      const tries = (this.nudgedWithoutDoingIt.get(tabId) ?? 0) + 1
      if (tries >= NUDGED_AT_MOST_WITHOUT_DOING_IT) {
        this.nudgedWithoutDoingIt.delete(tabId)
        this.d.note(
          tabId,
          `not told: ${
            inNudgedReportTurn
              ? 'it-answered-a-nudge-without-reporting'
              : 'it-answered-a-nudge-without-asking'
          }`
        )
        return { onlyAnsweredANudge }
      }
      this.nudgedWithoutDoingIt.set(tabId, tries)
    } else {
      this.nudgedWithoutDoingIt.delete(tabId)
    }
    this.quietSince.set(tabId, this.d.now())
    return { onlyAnsweredANudge }
  }

  questionClosedForAMessage(tabId: string): void {
    this.toldAt.delete(tabId)
    this.startedByANudge.delete(tabId)
    this.askedInItsTurn.delete(tabId)
    this.itsAskIsANudges.delete(tabId)
    this.toldToAskAgain.delete(tabId)
    this.reportedInItsTurn.delete(tabId)
    this.nudgedWithoutDoingIt.delete(tabId)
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
    this.workedInItsTurn.delete(tabId)
    this.toldToReport.delete(tabId)
    this.toldToAskAgain.delete(tabId)
    this.reportedInItsTurn.delete(tabId)
    this.nudgedWithoutDoingIt.delete(tabId)
    this.itsAskIsANudges.delete(tabId)
    this.turnSeen.delete(tabId)
    this.toldToAskItsOwnAgain.delete(tabId)
    this.toldNotClosed.delete(tabId)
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
      if (this.lookedAtOncePerWait.has(tabId) && now - since < this.d.quietMs) continue
      const status = this.d.statusOf(tabId)
      if (status === undefined) {
        this.noLongerOnTheList(tabId)
        continue
      }
      const held = this.whyHeld(tabId, status)
      if (held) {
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
      const stopped = this.d.stopped(tabId)
      const why = whyNotNudged(stopped)
      if (why === 'its-reply-went-to-its-open-starter' || why === 'closes-itself-when-done') {
        this.lookedAtOncePerWait.add(tabId)
        this.quietSince.set(tabId, now)
        this.noteOnce(tabId, `not told: ${why}`)
        continue
      }
      this.noLongerOnTheList(tabId)
      if (why) {
        this.d.note(tabId, `not told: ${why}`)
        continue
      }
      const nudge = nudgeFor(stopped, this.alreadyToldNotClosed(tabId))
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
    return this.nudgedWithoutDoingIt.has(tabId) ? undefined : this.toldNotClosed.get(tabId)
  }

  private nudgeOf(tabId: string): Nudge | null {
    const stopped = this.d.stopped(tabId)
    return whyNotNudged(stopped) ? null : nudgeFor(stopped, this.alreadyToldNotClosed(tabId))
  }

  private tell(tabId: string, nudge: Nudge): Promise<boolean> {
    const at = this.d.now()
    this.toldToAskItsOwnAgain.delete(tabId)
    this.toldAt.set(tabId, at)
    this.askedInItsTurn.delete(tabId)
    this.workedInItsTurn.delete(tabId)
    this.reportedInItsTurn.delete(tabId)
    if ('report' in nudge) this.toldToReport.add(tabId)
    else this.toldToReport.delete(tabId)
    if ('ask' in nudge && nudge.ask === 'again') this.toldToAskAgain.add(tabId)
    else this.toldToAskAgain.delete(tabId)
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
