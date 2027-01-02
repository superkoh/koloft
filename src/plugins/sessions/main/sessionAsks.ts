import type { BackendId, SessionStatus } from '@shared/types'
import { composePrompt } from '@core/prompt'
import { BACKEND_LABEL } from '@shared/sessionBackend'
import { agentManifest } from '@core/agent/registry'
import type { AgentAsks, AnswerOutcome, AskServices, PendingAsk } from '@core/agent/ask'
import { sleep } from '@core/sleep'
import type { ModeClass } from '@core/agent/sessionBackends'
import {
  A_TAKEN_ANSWER_SHOWS_WITHIN_MS,
  ANSWER_NOT_TAKEN,
  askHow,
  cannotAnswer,
  dialogView,
  howToAnswer,
  NO_TAKEN_WORDS_NOT_SENT,
  noTakenWordsNotSent,
  THE_TURN_ENDS_AFTER_A_NO_WITHIN_MS
} from './dialog'
import { cannotHoldRefusal, textItCannotHold } from './messageText'

export const SHOWS_NO_DIALOG = 'Koloft sees no question or approval in it right now.'
export const NO_LONGER_OPEN = 'This question is no longer open.'
export const BEHIND_ANOTHER_ASK =
  'Another question is on the session’s screen, so nothing was answered.'
const NAMED_UP_TO = 1_500
export const ANSWER_ON_ITS_WAY =
  'Koloft sent it an answer a moment ago and is waiting to see the session take it. Try again in a few seconds.'
const whoElseAnswers = (question: string, byASession: boolean): string =>
  byASession
    ? ''
    : composePrompt('session-answered-by-keys', { values: { 'the-question': question } })
export const asksWhatKoloftCannotSee = (byASession = false): string =>
  `It is waiting for an answer Koloft cannot read from here.${whoElseAnswers('it', byASession)}`
export const inputNotProbed = (label: string, byASession = false): string =>
  `${label} is asking something Koloft cannot answer from here: it answers a yes-or-no approval, or questions that each pick an option from a list.${whoElseAnswers('this one', byASession)}`
export const STARTED_IN_THE_TERMINAL =
  'You already started on this question in the terminal, so Koloft leaves it to you there.'
export const ONLY_IN_THE_TERMINAL =
  'Koloft cannot say that this answer arrived. Look at the session in its terminal, and answer there if it still waits.'
export const UNSENT_WORDS_IN_THE_WAY =
  'Its message box holds words somebody typed and has not sent, and the session takes no answer while they are there. Koloft could not put them aside without losing something, so nothing was answered. Once that person has sent or cleared them in its terminal, answer again.'

export type AgentWithAsks = AgentAsks & { readonly id: BackendId }

export interface AgentsWithAsks {
  ownerOfTab(tabId: string): AgentWithAsks | undefined
  everyAgent(): AgentWithAsks[]
  queueDrained(tabId: string): boolean
}

export interface SessionAskDeps {
  showsPromptBeforeBind(tabId: string): boolean
  boundKey(tabId: string): string | undefined
  backendOf(tabId: string): BackendId | undefined
  status(tabId: string): SessionStatus | undefined
  awaitsInput(tabId: string): boolean
  turnOver(tabId: string): boolean
  type(tabId: string, keys: string[], stillWanted?: () => boolean): Promise<boolean>
  ownerTouchedSince(tabId: string, at: number): boolean
  agents: AgentsWithAsks
}

export interface AskListener {
  asksChanged?(tabId: string): void
  asked?(tabId: string, ask: PendingAsk): void
  answered?(tabId: string, reply: string): void
  answerGoingIn?(tabId: string): void
}

export interface AnswerReader {
  toItsCard?: boolean
  byASession?: boolean
  askId?: string
  sayAsItsOwnMessage?: SaysWords
  itsWordsFollow?: () => void
}

export type SaysWords = (words: string) => Promise<string | undefined>

interface SentAnswer {
  error?: string
  watch?: boolean
  thenSay?: string
}

const THE_TURNS_END_IS_LOOKED_FOR_EVERY_MS = 50

export class SessionAsks {
  private awaitingTaken = new Map<string, Set<(taken: boolean) => void>>()
  private waitsToSay = new Set<string>()
  private listeners: AskListener[] = []

  constructor(private d: SessionAskDeps) {}

  listen(listener: AskListener): void {
    this.listeners.push(listener)
  }

  private emit<K extends keyof AskListener>(
    moment: K,
    ...args: Parameters<NonNullable<AskListener[K]>>
  ): void {
    for (const l of this.listeners)
      (l[moment] as ((...a: typeof args) => void) | undefined)?.(...args)
  }

  private services(tab: string): AskServices {
    return {
      status: () => this.d.status(tab),
      awaitsInput: () => this.d.awaitsInput(tab),
      turnOver: () => this.d.turnOver(tab),
      type: (keys, stillWanted) => this.d.type(tab, keys, stillWanted),
      ownerTouchedSince: (at) => this.d.ownerTouchedSince(tab, at),
      answered: (reply) => this.emit('answered', tab, reply),
      goingIn: () => this.emit('answerGoingIn', tab)
    }
  }

  private agentOf(tab: string): AgentWithAsks | undefined {
    return this.d.agents.ownerOfTab(tab) ?? this.d.agents.everyAgent().find((a) => a.askNow(tab))
  }

  askNow(tab: string): PendingAsk | undefined {
    return this.agentOf(tab)?.askNow(tab)
  }

  dialogOpen(tab: string): boolean {
    return !!this.askNow(tab)
  }

  // AGY§8
  typable(tab: string): boolean {
    if (this.d.showsPromptBeforeBind(tab)) return true
    const status = this.d.status(tab)
    return (
      !!this.d.boundKey(tab) &&
      status !== undefined &&
      status !== 'approval' &&
      !this.d.agents.everyAgent().some((a) => a.waitsOnAnAnswerItsHookHolds(tab))
    )
  }

  // AGY§8
  takesCommand(tab: string): boolean {
    return (
      this.d.showsPromptBeforeBind(tab) ||
      (this.typable(tab) &&
        this.d.turnOver(tab) &&
        !this.dialogOpen(tab) &&
        this.d.agents.queueDrained(tab))
    )
  }

  watchAsks(): () => void {
    const stops = this.d.agents.everyAgent().map((a) =>
      a.listenToAsks({
        gone: (tab) => this.dialogGone(tab, false),
        changed: (tab) => this.emit('asksChanged', tab),
        asked: (tab, ask) => this.emit('asked', tab, ask)
      })
    )
    return () => stops.forEach((stop) => stop())
  }

  stillAsks(tab: string, id = this.askNow(tab)?.id): () => boolean {
    return () => id !== undefined && this.askNow(tab)?.id === id
  }

  takesAReplyNow(tab: string): boolean {
    return !!this.agentOf(tab)?.takesAReplyNow(tab, this.services(tab))
  }

  // CC§14 CODEX§20 AGY§14
  async closeQuestionsForAMessage(tab: string, until: number, from: ModeClass): Promise<boolean> {
    const agent = this.agentOf(tab)
    const closing = agent?.closeItsQuestionsForAMessage(tab, this.services(tab), from)
    if (!(await closing?.catch(() => false))) return false
    const halfwayToTheSendersDeadline = Date.now() + (until - Date.now()) / 2
    const giveUpAt = Math.min(
      halfwayToTheSendersDeadline,
      Date.now() + A_TAKEN_ANSWER_SHOWS_WITHIN_MS
    )
    while (this.d.status(tab) === 'approval' && Date.now() < giveUpAt)
      await sleep(THE_TURNS_END_IS_LOOKED_FOR_EVERY_MS)
    return this.d.status(tab) !== 'approval'
  }

  answerSession(
    tab: string,
    reply: string,
    {
      toItsCard = false,
      byASession = false,
      askId,
      sayAsItsOwnMessage,
      itsWordsFollow
    }: AnswerReader = {}
  ): Promise<string | undefined> {
    return this.answerTaken(
      tab,
      () => this.sendAnswer(tab, reply, toItsCard, byASession, askId),
      sayAsItsOwnMessage,
      itsWordsFollow
    )
  }

  // CC§14 CODEX§3 AGY§14
  private async answerTaken(
    tab: string,
    send: () => Promise<SentAnswer>,
    say: SaysWords | undefined,
    itsWordsFollow: (() => void) | undefined
  ): Promise<string | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined
    let resolve!: (taken: boolean) => void
    const took = new Promise<boolean>((r) => (resolve = r))
    const waiting = this.awaitingTaken.get(tab) ?? new Set()
    const settle = (taken: boolean): void => {
      clearTimeout(timer)
      waiting.delete(settle)
      if (!waiting.size && this.awaitingTaken.get(tab) === waiting) this.awaitingTaken.delete(tab)
      resolve(taken)
    }
    this.awaitingTaken.set(tab, waiting.add(settle))
    const messagesWaitForItsTurn = !this.d.agents.queueDrained(tab)
    const sent = await send().catch((e: unknown) => {
      settle(false)
      throw e
    })
    if (sent.error !== undefined || !sent.watch) {
      settle(sent.error === undefined)
      return sent.error
    }
    if (sent.thenSay !== undefined) itsWordsFollow?.()
    if (waiting.has(settle)) timer = setTimeout(() => settle(false), A_TAKEN_ANSWER_SHOWS_WITHIN_MS)
    if (!(await took)) return ANSWER_NOT_TAKEN
    return sent.thenSay === undefined
      ? undefined
      : this.sayOnceTheTurnIsOver(tab, sent.thenSay, say, messagesWaitForItsTurn)
  }

  // CC§14 CODEX§3 CODEX§17 AGY§14
  private async sayOnceTheTurnIsOver(
    tab: string,
    words: string,
    say: SaysWords | undefined,
    messagesWaitForItsTurn: boolean
  ): Promise<string | undefined> {
    const asksAgain = (): boolean => this.dialogOpen(tab) || this.d.awaitsInput(tab)
    const takesAMessage = (): boolean =>
      !asksAgain() &&
      (messagesWaitForItsTurn || this.d.turnOver(tab)) &&
      this.d.status(tab) !== 'approval'
    this.waitsToSay.add(tab)
    const giveUpAt = Date.now() + THE_TURN_ENDS_AFTER_A_NO_WITHIN_MS
    while (!asksAgain() && !takesAMessage() && Date.now() < giveUpAt)
      await sleep(THE_TURNS_END_IS_LOOKED_FOR_EVERY_MS)
    const backend = this.d.backendOf(tab)
    const anotherMessageRuns =
      !!backend &&
      !asksAgain() &&
      this.waitsToSay.has(tab) &&
      this.d.status(tab) === 'working' &&
      agentManifest(backend).flags.aMessageKoloftCannotSeeMayRunAfterANo
    if (!say || !(takesAMessage() || anotherMessageRuns)) return NO_TAKEN_WORDS_NOT_SENT
    const notSent = await say(words)
    return notSent === undefined ? undefined : noTakenWordsNotSent(notSent)
  }

  private andNamesWhatWaits(tab: string, refusal: string): string {
    const now = this.askNow(tab)
    if (!now) return refusal
    const asks = dialogView(now, this.whoAsks(tab)).text
    return `${refusal} The session now waits on another one. ${asks.length > NAMED_UP_TO ? `${asks.slice(0, NAMED_UP_TO)}…` : asks}`
  }

  whoAsks(tab: string): string {
    const agent = this.agentOf(tab)
    return agent ? BACKEND_LABEL[agent.id] : ''
  }

  private async sendAnswer(
    tab: string,
    reply: string,
    toItsCard: boolean,
    byASession: boolean,
    askId: string | undefined
  ): Promise<SentAnswer> {
    const agent = this.agentOf(tab)
    const s = this.services(tab)
    const open = agent?.askNow(tab)
    if (agent && open && open.what.kind !== 'questions') {
      if (!reply.trim()) return { error: askHow(open) }
      const wordsGoAsAMessage = !agent.waitsOnAnAnswerItsHookHolds(tab)
      const cannotHold = textItCannotHold(agent.id, reply)
      if (wordsGoAsAMessage && cannotHold) return { error: cannotHoldRefusal(cannotHold) }
    }
    const outcome: AnswerOutcome = agent
      ? await agent.answer(tab, askId ?? agent.askNow(tab)?.id, reply, s)
      : {
          refused: s.status() === 'approval' || s.awaitsInput() ? 'cannot-read-it' : 'no-ask'
        }
    if ('taken' in outcome) {
      if (outcome.taken === 'now') return {}
      return outcome.taken === 'watch'
        ? { watch: true }
        : { watch: true, thenSay: outcome.wordsToSayOnceTheTurnIsOver }
    }
    switch (outcome.refused) {
      case 'no-ask':
        return { error: SHOWS_NO_DIALOG }
      case 'cannot-read-it':
        return { error: asksWhatKoloftCannotSee(byASession) }
      case 'cannot-answer-this-kind':
        return { error: inputNotProbed(this.whoAsks(tab), byASession) }
      case 'on-its-way':
        return { error: ANSWER_ON_ITS_WAY }
      case 'started-in-the-terminal':
        return { error: STARTED_IN_THE_TERMINAL }
      case 'unsent-words-in-the-way':
        return { error: UNSENT_WORDS_IN_THE_WAY }
      case 'not-this-ask':
        return { error: byASession ? NO_LONGER_OPEN : this.andNamesWhatWaits(tab, NO_LONGER_OPEN) }
      case 'behind-another-ask':
        return {
          error: byASession ? BEHIND_ANOTHER_ASK : this.andNamesWhatWaits(tab, BEHIND_ANOTHER_ASK)
        }
      case 'only-in-the-terminal':
        return { error: ONLY_IN_THE_TERMINAL }
      case 'does-not-fit-the-questions':
        return {
          error: toItsCard ? cannotAnswer(outcome.questions) : howToAnswer(outcome.questions)
        }
    }
  }

  dialogGone(tab: string, closed: boolean): void {
    for (const settle of this.awaitingTaken.get(tab) ?? []) settle(true)
    for (const a of this.d.agents.everyAgent()) a.askGone(tab, closed)
  }

  forget(tab: string): void {
    this.waitsToSay.delete(tab)
    for (const settle of this.awaitingTaken.get(tab) ?? []) settle(false)
    for (const a of this.d.agents.everyAgent()) a.forgetAsks(tab)
  }
}
