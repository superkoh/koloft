import { isDeepStrictEqual } from 'util'
import type { SessionEvent } from '@shared/sessionEvent'
import {
  asksTheOwner,
  isUnseenNews,
  type AttentionEvent,
  type AttentionSubject,
  type SessionStatus
} from '@shared/types'

export type SavedMark = AttentionEvent & { sessionId: string }

export type ReaskPayload =
  { kind: 'plan'; plan: string } | { kind: 'questions'; question?: string; itsOwn: boolean }

const PARKED_WHILE_ITS_TAB_RESTARTS = ':restarting'
const WORKS_WITH_NO_TAB_ON_IT = ':unseen'
const STOPPED_BY_A_RESTART = { kind: 'turn-done', wasAsking: true, stoppedByRestart: true } as const
const SEEN = { seen: true } as const
const ITS_END_CAME_FIRST = 'its end came first'
const ITS_TEXT_CAME_FIRST = 'its text came first'
const ITS_TEXT_TOOK_THE_DEBT = 'its text came first and took the reply it owed'
type HeardOfTheTurn =
  | AttentionSubject
  | typeof ITS_END_CAME_FIRST
  | typeof ITS_TEXT_CAME_FIRST
  | typeof ITS_TEXT_TOOK_THE_DEBT

function itsAskMayStillShow(e: AttentionEvent | undefined): e is AttentionEvent {
  return !!e && asksTheOwner(e) && !e.stoppedByRestart
}

function keptAsTheQuestionOfANudge(
  shown: AttentionEvent,
  now: AttentionSubject
): Pick<AttentionEvent, 'questionOfANudge' | 'questionInFull'> {
  const questionInFull = now.questionInFull ?? shown.questionInFull
  const anotherQuestion = !!shown.questionInFull && questionInFull !== shown.questionInFull
  if (!shown.questionOfANudge || anotherQuestion) return {}
  return { questionOfANudge: true, ...(questionInFull && { questionInFull }) }
}

function asksOnlyAQuestion(e: AttentionEvent | undefined): e is AttentionEvent {
  return e?.kind === 'approval' && (!!e.questionOfANudge || !!e.questionInFull)
}

export function turnJustEnded(prev: SessionStatus | undefined, next: SessionStatus): boolean {
  return next === 'waiting' && (prev === 'working' || prev === 'approval')
}

export class AttentionTracker {
  private pending = new Map<string, AttentionEvent>()
  private readonly asksOfKoloft = new Map<string, AttentionEvent>()
  private askKeptThroughWorking = new Set<string>()
  private readonly marksOfLastRun = new Set<AttentionEvent>()
  private readonly sessionItAttachedTo = new Map<string, string>()
  private readonly heardOfTheTurn = new Map<string, HeardOfTheTurn>()
  asleep: (tabId: string) => boolean = () => false
  waitsOnAnother: (tabId: string) => boolean = () => false
  turnIsItsStarters: (tabId: string) => boolean = () => false
  watching: () => string | null = () => null
  onlyAnsweredANudge: (tabId: string) => boolean = () => false
  outlivesKoloft: (tabId: string) => boolean = () => false
  turnTakenElsewhere: (tabId: string) => boolean = () => false
  owesItsReply: (tabId: string) => boolean = () => false

  constructor(
    private readonly onChange: (pending: AttentionEvent[], event: AttentionEvent | null) => void,
    lastRun: SavedMark[] = []
  ) {
    for (const saved of lastRun) {
      const { tabId, kind, at, title, sessionId, asked, error, seen, stoppedByRestart } = saved
      const mark: AttentionEvent = {
        tabId,
        kind: kind === 'approval' ? 'turn-done' : kind,
        at,
        title,
        sessionId,
        ...(error && { error }),
        ...(asksTheOwner(saved)
          ? {
              wasAsking: true,
              ...(asked && { asked }),
              ...(saved.questionInFull && { questionInFull: saved.questionInFull }),
              ...(saved.planInFull && { planInFull: saved.planInFull }),
              ...(saved.questionOfANudge && { questionOfANudge: true })
            }
          : seen && { seen }),
        ...(stoppedByRestart && { stoppedByRestart })
      }
      this.pending.set(tabId, mark)
      this.marksOfLastRun.add(mark)
    }
  }

  bound(tabId: string, sessionId: string): void {
    if (this.outlivesKoloft(tabId) && !this.sessionItAttachedTo.has(tabId))
      this.sessionItAttachedTo.set(tabId, sessionId)
    const carried = this.whatOutlivesAQuit().find((e) => e.sessionId === sessionId)
    if (!carried) return
    const askingHere = this.pending.get(tabId)
    for (const [key, e] of this.pending) if (e.sessionId === sessionId) this.pending.delete(key)
    const sameAsk = itsAskMayStillShow(carried)
    if (askingHere?.kind === 'approval' && askingHere !== carried)
      this.pending.set(tabId, {
        ...askingHere,
        sessionId,
        ...(sameAsk && { at: carried.at }),
        ...(sameAsk && keptAsTheQuestionOfANudge(carried, askingHere))
      })
    else if (asksTheOwner(carried))
      this.pending.set(tabId, { ...carried, tabId, kind: 'turn-done', wasAsking: true })
    else if (carried.kind === 'turn-done' || carried.kind === 'turn-failed')
      this.pending.set(tabId, { ...carried, tabId, ...(this.watching() === tabId && SEEN) })
    this.onChange(this.list(), null)
  }

  rehome(fromTabId: string, toTabId: string): void {
    const mark = this.pending.get(fromTabId)
    if (!mark) return
    this.pending.delete(fromTabId)
    if (!this.pending.has(toTabId)) this.pending.set(toTabId, { ...mark, tabId: toTabId })
    this.onChange(this.list(), null)
  }

  asking(
    tabId: string,
    asks: boolean,
    subject: AttentionSubject = {},
    questionOfANudge?: boolean,
    throughKoloft = false
  ): void {
    if (asks && throughKoloft) return this.asksThroughKoloft(tabId, subject)
    const cur = this.pending.get(tabId)
    if (cur?.kind === 'approval') {
      if (!asks) return this.drop(tabId)
      const asked = subject.asked || cur.asked
      const whatItShowsIsNotKnown =
        questionOfANudge === undefined && !subject.questionInFull && !subject.planInFull
      const questionInFull =
        subject.questionInFull ?? (whatItShowsIsNotKnown ? cur.questionInFull : undefined)
      const planInFull = subject.planInFull ?? (whatItShowsIsNotKnown ? cur.planInFull : undefined)
      const ofANudge =
        questionOfANudge ?? !!keptAsTheQuestionOfANudge(cur, subject).questionOfANudge
      const sameAsShown =
        asked === cur.asked &&
        questionInFull === cur.questionInFull &&
        planInFull === cur.planInFull &&
        ofANudge === !!cur.questionOfANudge
      if (sameAsShown) return
      const { questionOfANudge: _, questionInFull: __, planInFull: ___, ...rest } = cur
      this.pending.set(tabId, {
        ...rest,
        asked,
        ...(questionInFull && { questionInFull }),
        ...(planInFull && { planInFull }),
        ...(ofANudge && { questionOfANudge: true })
      })
      return this.onChange(this.list(), null)
    }
    const askOfKoloft = this.asksOfKoloft.get(tabId)
    this.asksOfKoloft.delete(tabId)
    if (!asks) return askOfKoloft && this.onChange(this.list(), null)
    const sameAskAsBefore = itsAskMayStillShow(cur)
    const shown = askOfKoloft ?? (sameAskAsBefore ? cur : undefined)
    const at = shown?.at ?? Date.now()
    const event: AttentionEvent = {
      ...subject,
      tabId,
      kind: 'approval',
      at,
      ...(questionOfANudge === undefined && sameAskAsBefore
        ? keptAsTheQuestionOfANudge(cur, subject)
        : questionOfANudge && { questionOfANudge })
    }
    this.pending.set(tabId, event)
    this.onChange(this.list(), shown ? null : event)
  }

  private asksThroughKoloft(tabId: string, subject: AttentionSubject): void {
    const cur = this.pending.get(tabId)
    const own = cur?.kind === 'approval' ? cur : undefined
    const shown = own ?? this.asksOfKoloft.get(tabId)
    const event = { ...subject, tabId, kind: 'approval' as const, at: shown?.at ?? Date.now() }
    if (!own && isDeepStrictEqual(shown, event)) return
    if (own) this.pending.delete(tabId)
    this.asksOfKoloft.set(tabId, event)
    this.onChange(this.list(), shown ? null : event)
  }

  onStatusChange(
    tabId: string,
    prev: SessionStatus | undefined,
    next: SessionStatus,
    subject: AttentionSubject = {},
    failedError?: string
  ): void {
    if (next === 'working') this.heardOfTheTurn.delete(tabId)
    if (this.asksAgainOnceOpened(tabId)) return
    const cur = this.pending.get(tabId)
    if (cur?.kind === 'approval') return
    if (next === 'working') {
      const mayAskAgain = itsAskMayStillShow(cur) && this.itsAgentStillShowsIt(tabId, cur.sessionId)
      if (!mayAskAgain || this.askKeptThroughWorking.has(tabId)) this.clear(tabId)
      else this.askKeptThroughWorking.add(tabId)
      return
    }
    if (!turnJustEnded(prev, next)) return
    const itsText = this.heardOfTheTurn.get(tabId)
    const itsTextCame = itsText === ITS_TEXT_CAME_FIRST || itsText === ITS_TEXT_TOOK_THE_DEBT
    const holdTillItsText =
      !itsTextCame &&
      failedError === undefined &&
      !this.notTheOwnersToLookAt(tabId) &&
      this.owesItsReply(tabId)
    if (itsTextCame) this.heardOfTheTurn.delete(tabId)
    else this.heardOfTheTurn.set(tabId, holdTillItsText ? subject : ITS_END_CAME_FIRST)
    if (failedError !== undefined) {
      this.onTurnFailed(tabId, failedError || undefined, subject)
      return
    }
    const notTheOwners =
      holdTillItsText || itsText === ITS_TEXT_TOOK_THE_DEBT || this.notTheOwnersToLookAt(tabId)
    if (notTheOwners) return this.clear(tabId)
    this.raise(tabId, 'turn-done', subject, this.onlyAnsweredANudge(tabId))
  }

  turnTextArrived(tabId: string, owedAsItsTextCame: boolean): void {
    const heard = this.heardOfTheTurn.get(tabId)
    const itsTextTookTheDebt = owedAsItsTextCame && !this.owesItsReply(tabId)
    if (heard === ITS_END_CAME_FIRST) return void this.heardOfTheTurn.delete(tabId)
    if (heard === undefined || typeof heard === 'string')
      return void this.heardOfTheTurn.set(
        tabId,
        itsTextTookTheDebt ? ITS_TEXT_TOOK_THE_DEBT : ITS_TEXT_CAME_FIRST
      )
    this.heardOfTheTurn.delete(tabId)
    const aNewerMark = this.pending.has(tabId)
    if (aNewerMark || itsTextTookTheDebt || this.notTheOwnersToLookAt(tabId)) return
    this.raise(tabId, 'turn-done', heard, this.onlyAnsweredANudge(tabId))
  }

  turnNotTakenElsewhereAfterAll(tabId: string, subject: AttentionSubject): void {
    if (this.pending.has(tabId) || this.notTheOwnersToLookAt(tabId)) return
    this.raise(tabId, 'turn-done', subject, this.onlyAnsweredANudge(tabId))
  }

  private notTheOwnersToLookAt(tabId: string): boolean {
    return (
      this.turnTakenElsewhere(tabId) || this.waitsOnAnother(tabId) || this.turnIsItsStarters(tabId)
    )
  }

  onTurnFailed(tabId: string, error: string | undefined, subject: AttentionSubject = {}): void {
    const cur = this.pending.get(tabId)
    if (cur?.kind === 'approval' || this.asksAgainOnceOpened(tabId)) return
    if (cur?.kind === 'turn-failed') {
      if (!cur.error && error) {
        this.pending.set(tabId, { ...cur, error })
        this.onChange(this.list(), null)
      }
      return
    }
    this.raise(tabId, 'turn-failed', { ...subject, ...(error && { error }) })
  }

  // CODEX§21
  unseenTurn(
    turn: Extract<SessionEvent, { type: 'unseen-turn' }>['turn'],
    subject: AttentionSubject & { sessionId: string },
    failed?: string
  ): void {
    const mark = subject.sessionId + WORKS_WITH_NO_TAB_ON_IT
    if (turn === 'approval') return this.asking(mark, true, subject)
    if (turn === 'working') return this.drop(mark)
    this.asking(mark, false)
    if (turn === 'gone') return
    if (failed === undefined) this.raise(mark, 'turn-done', subject)
    else this.onTurnFailed(mark, failed || undefined, subject)
  }

  isOnNoTab(e: AttentionEvent): boolean {
    return e.tabId.endsWith(WORKS_WITH_NO_TAB_ON_IT)
  }

  hasFailedTurn(tabId: string): boolean {
    return this.pending.get(tabId)?.kind === 'turn-failed'
  }

  onExited(tabId: string, subject: AttentionSubject = {}): void {
    this.asksOfKoloft.delete(tabId)
    this.raise(tabId, 'exited', subject)
  }

  waitsOnApproval(tabId: string): boolean {
    return this.asksOfKoloft.has(tabId) || this.pending.get(tabId)?.kind === 'approval'
  }

  hasAsk(tabId: string): boolean {
    const cur = this.asksOfKoloft.get(tabId) ?? this.pending.get(tabId)
    return !!cur && asksTheOwner(cur)
  }

  sessionAsksAgainOnceOpened(sessionId: string): boolean {
    return [...this.pending].some(
      ([tabId, e]) => e.sessionId === sessionId && this.asksAgainOnceOpened(tabId)
    )
  }

  asksOnlyAQuestion(tabId: string): boolean {
    return asksOnlyAQuestion(this.pending.get(tabId))
  }

  sleepsAsking(tabId: string): void {
    const cur = this.pending.get(tabId)
    if (!asksOnlyAQuestion(cur)) return
    this.pending.set(tabId, { ...cur, kind: 'turn-done', wasAsking: true })
    this.onChange(this.list(), null)
  }

  asksAgainOnceOpened(tabId: string): boolean {
    const cur = this.pending.get(tabId)
    if (!cur || cur.kind === 'approval' || this.itsAgentStillShowsIt(tabId, cur.sessionId))
      return false
    if (cur.questionOfANudge) return true
    return (!!cur.questionInFull || !!cur.planInFull) && !cur.stoppedByRestart
  }

  private itsAgentStillShowsIt(tabId: string, sessionId: string | undefined): boolean {
    if (!this.outlivesKoloft(tabId) || this.asleep(tabId)) return false
    return (this.sessionItAttachedTo.get(tabId) ?? sessionId) === sessionId
  }

  questionToAskAgain(tabId: string): ReaskPayload {
    const cur = this.pending.get(tabId)
    if (cur?.planInFull) return { kind: 'plan', plan: cur.planInFull }
    return { kind: 'questions', question: cur?.questionInFull, itsOwn: !cur?.questionOfANudge }
  }

  askedAgain(tabId: string): boolean {
    const cur = this.pending.get(tabId)
    if (!cur || !this.asksAgainOnceOpened(tabId)) return false
    const { questionOfANudge: _, questionInFull: __, planInFull: ___, ...rest } = cur
    this.pending.set(tabId, rest)
    this.onChange(this.list(), null)
    return true
  }

  seen(tabId: string, sessionId?: string): void {
    let changed = false
    for (const [key, e] of this.pending) {
      if (!isUnseenNews(e) || (e.tabId !== tabId && !(sessionId && e.sessionId === sessionId)))
        continue
      const seen = { ...e, ...SEEN }
      this.pending.set(key, seen)
      if (this.marksOfLastRun.delete(e)) this.marksOfLastRun.add(seen)
      changed = true
    }
    if (changed) this.onChange(this.list(), null)
  }

  clear(tabId: string, boundTo?: string): void {
    const cur = this.pending.get(tabId)
    const itsSessionStillAsks =
      !!boundTo &&
      cur?.sessionId === boundTo &&
      (this.asksAgainOnceOpened(tabId) ||
        (cur.kind !== 'approval' &&
          itsAskMayStillShow(cur) &&
          this.itsAgentStillShowsIt(tabId, boundTo)))
    if (!itsSessionStillAsks && !this.asleep(tabId)) this.drop(tabId)
  }

  private drop(tabId: string): void {
    if (this.pending.delete(tabId)) this.onChange(this.list(), null)
  }

  clearKeepingExit(tabId: string): void {
    if (this.pending.get(tabId)?.kind !== 'exited') this.clear(tabId)
  }

  tabStopping(tabId: string, restarting: boolean): void {
    this.sessionItAttachedTo.delete(tabId)
    this.heardOfTheTurn.delete(tabId)
    const cur = this.pending.get(tabId)
    const parked = tabId + PARKED_WHILE_ITS_TAB_RESTARTS
    if (!restarting) this.drop(parked)
    if (!restarting || !cur || !asksTheOwner(cur) || !cur.sessionId)
      return this.clearKeepingExit(tabId)
    this.pending.delete(tabId)
    this.pending.set(parked, { ...cur, ...STOPPED_BY_A_RESTART, tabId: parked })
    this.onChange(this.list(), null)
  }

  clearSession(sessionId: string): void {
    const stale = this.list().filter((e) => e.sessionId === sessionId)
    for (const e of stale) this.pending.delete(e.tabId)
    if (stale.length) this.onChange(this.list(), null)
  }

  forgetLastRunGone(stillThere: (sessionId: string) => boolean): void {
    const gone = this.list().filter(
      (e) => this.marksOfLastRun.has(e) && e.sessionId && !stillThere(e.sessionId)
    )
    for (const e of gone) this.pending.delete(e.tabId)
    if (gone.length) this.onChange(this.list(), null)
  }

  list(): AttentionEvent[] {
    return [...new Map([...this.pending, ...this.asksOfKoloft]).values()]
  }

  whatOutlivesAQuit(): AttentionEvent[] {
    return [...this.pending.values()]
  }

  private raise(
    tabId: string,
    kind: 'turn-done' | 'turn-failed' | 'exited',
    subject: AttentionSubject,
    quietly = false
  ): void {
    const cur = this.pending.get(tabId)
    if (this.asksAgainOnceOpened(tabId) && this.asleep(tabId)) return
    const watched = this.watching() === tabId
    const event: AttentionEvent = { ...subject, tabId, kind, at: Date.now(), ...(watched && SEEN) }
    this.pending.set(tabId, event)
    const alreadySaid = this.asksOfKoloft.has(tabId) || (cur?.kind === kind && !cur.wasAsking)
    this.onChange(this.list(), watched || alreadySaid || quietly ? null : event)
  }
}
