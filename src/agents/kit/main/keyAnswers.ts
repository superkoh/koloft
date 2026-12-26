import { sleep } from '@core/sleep'
import {
  A_TAKEN_ANSWER_SHOWS_WITHIN_MS,
  answerKeys,
  questionAnswers,
  refusesTheQuestions,
  takenAfterTheNoKey,
  yesOrNo,
  type AgentAsks,
  type AskEvents,
  type AnswerKeys,
  type AnswerOutcome,
  type AskReadings,
  type AskServices,
  type NoThenWords,
  type PendingAsk,
  type Question
} from '@core/agent/ask'

export interface StoredApproval {
  id: string | number
  command?: string
  reason?: string
  file?: string
  read?: true
  plan?: true
  tool?: { name: string; nameWithoutItsServer: string }
  input?: string
  itsBoxComesAfter?: string
}

export interface StoredQuestion {
  id: string | number
  itsBoxComesAfter?: string
  questions: Question[]
  shownBy: number
}

export type StoredAsk = StoredApproval | StoredQuestion

export function pendingAskOf(a: StoredAsk): PendingAsk {
  const id = String(a.id)
  const { itsBoxComesAfter } = a
  if ('questions' in a)
    return { id, itsBoxComesAfter, what: { kind: 'questions', questions: a.questions } }
  if (a.plan) return { id, what: { kind: 'plan', plan: a.reason } }
  const what = a.file
    ? { file: { path: a.file, reads: !!a.read } }
    : a.command
      ? { command: a.command }
      : a.tool
        ? { tool: a.tool, ...(a.input !== undefined && { input: a.input }) }
        : {}
  return {
    id,
    itsBoxComesAfter,
    what: {
      kind: 'approval',
      ...what,
      ...(a.reason && { reason: a.reason })
    }
  }
}

export type AnsweredInPlace =
  { taken: 'now' | 'watch' } | NoThenWords | { refused: 'on-its-way' | 'not-this-ask' }

interface KeysTyped {
  at?: number
}

export class KeyAnswers {
  private typed = new Map<string, KeysTyped>()

  constructor(private keys: AnswerKeys | undefined) {}

  private onItsWay(tab: string): boolean {
    const typed = this.typed.get(tab)
    if (!typed) return false
    return typed.at === undefined || Date.now() - typed.at < A_TAKEN_ANSWER_SHOWS_WITHIN_MS
  }

  private async pressOnce(tab: string, press: () => Promise<boolean>): Promise<boolean> {
    const typed: KeysTyped = {}
    this.typed.set(tab, typed)
    const ours = (): boolean => this.typed.get(tab) === typed
    try {
      const pressed = await press()
      if (pressed) typed.at = Date.now()
      else if (ours()) this.typed.delete(tab)
      return pressed
    } catch (error) {
      if (ours()) this.typed.delete(tab)
      throw error
    }
  }

  private press(s: AskServices, keys: string[], stillWanted?: () => boolean): Promise<boolean> {
    s.goingIn()
    return s.type(keys, stillWanted)
  }

  // CC§14 CODEX§3 CODEX§20 AGY§14
  async answer(
    tab: string,
    openAsk: () => StoredAsk | undefined,
    askId: string | undefined,
    reply: string,
    s: AskServices,
    inPlace: () => Promise<AnsweredInPlace | false>
  ): Promise<AnswerOutcome> {
    const anotherAsk = (ask: StoredAsk | undefined): boolean =>
      askId !== undefined && ask !== undefined && String(ask.id) !== askId
    const asked = openAsk()
    if (anotherAsk(asked)) return { refused: 'not-this-ask' }
    if (this.onItsWay(tab)) return { refused: 'on-its-way' }
    const startedOn = (q: StoredQuestion): boolean => s.ownerTouchedSince(q.shownBy)
    // AGY§14 AGY§16
    if (asked && 'questions' in asked && startedOn(asked))
      return { refused: 'started-in-the-terminal' }
    const done = await inPlace()
    if (done !== false) {
      if ('refused' in done) return done
      s.goingIn()
      s.answered(reply)
      return done
    }
    const ask = openAsk()
    if (anotherAsk(ask)) return { refused: 'not-this-ask' }
    const { keys } = this
    if (ask && !('questions' in ask)) {
      if (!keys) return { refused: 'only-in-the-terminal' }
      if (this.onItsWay(tab)) return { refused: 'on-its-way' }
      s.answered(reply)
      const key = yesOrNo(reply) === 'yes' ? keys.yes : keys.no
      const stillWanted = (): boolean => openAsk()?.id === ask.id
      if (await this.pressOnce(tab, () => this.press(s, [key], stillWanted)))
        return takenAfterTheNoKey(reply)
      s.answered('')
      return { refused: 'not-this-ask' }
    }
    if (!ask && !keys) {
      if (askId !== undefined) return { refused: 'not-this-ask' }
      if (s.status() === 'approval' || s.awaitsInput()) return { refused: 'only-in-the-terminal' }
    }
    if (!ask) return { refused: s.awaitsInput() ? 'cannot-answer-this-kind' : 'no-ask' }
    const refuses = refusesTheQuestions(ask.questions, reply)
    const answers = refuses ? [] : questionAnswers(ask.questions, reply)
    if (!answers) return { refused: 'does-not-fit-the-questions', questions: ask.questions }
    // CODEX§20 AGY§14
    if (startedOn(ask)) return { refused: 'started-in-the-terminal' }
    if (!keys) return { refused: 'only-in-the-terminal' }
    if (this.onItsWay(tab)) return { refused: 'on-its-way' }
    s.answered(reply)
    const pressed = refuses ? keys.refuse(ask.questions) : answerKeys(keys, ask.questions, answers)
    const stillWanted = (): boolean => !startedOn(ask)
    if (await this.pressOnce(tab, () => this.press(s, pressed, stillWanted)))
      return { taken: 'watch' }
    s.answered('')
    return { refused: 'started-in-the-terminal' }
  }

  // CODEX§20 AGY§14
  async closeQuestions(
    tab: string,
    openAsk: () => StoredAsk | undefined,
    s: AskServices,
    inPlace: () => Promise<boolean | 'not-now'>
  ): Promise<boolean> {
    const ask = openAsk()
    const stillTheSame = (): boolean => {
      const now = openAsk()
      return !!now && 'questions' in now && now.id === ask?.id && !s.ownerTouchedSince(now.shownBy)
    }
    if (!stillTheSame() || this.onItsWay(tab)) return false
    const closed = await inPlace()
    if (closed === 'not-now') return false
    if (closed) {
      s.goingIn()
      return true
    }
    if (!this.keys || !stillTheSame() || this.onItsWay(tab)) return false
    if (!ask || !('questions' in ask)) return false
    const keys = this.keys.refuse(ask.questions)
    const stillWanted = (): boolean => !s.ownerTouchedSince(ask.shownBy)
    return this.pressOnce(tab, () => this.press(s, keys, stillWanted))
  }

  gone(tab: string): void {
    this.typed.delete(tab)
  }
}

const A_REQUEST_TRAILS_ITS_STATUS_POLLS = 8
const A_REQUEST_POLL_MS = 250

// CODEX§3 CODEX§20
async function waitForStoredAsk(
  read: () => StoredAsk | undefined,
  s: AskReadings
): Promise<StoredAsk | undefined> {
  for (let polls = A_REQUEST_TRAILS_ITS_STATUS_POLLS; ; polls--) {
    const ask = read()
    if (ask) return ask
    if (!polls) return undefined
    if (s.status() !== 'approval' && !s.awaitsInput()) return undefined
    await sleep(A_REQUEST_POLL_MS)
  }
}

export interface StoredAskDeps {
  openAsk(tabId: string): StoredAsk | undefined
  keys?: AnswerKeys
  answerInPlace(tabId: string, reply: string): Promise<AnsweredInPlace | false>
  closeQuestionsInPlace(tabId: string): Promise<boolean | 'not-now'>
  askWentUnanswered(tabId: string): boolean
  watchAsks(mayHaveChanged: (tabId: string) => void): () => void
  asksStill(tabId: string, askId: string): boolean
}

// CODEX§3 AGY§10
function askSwaps(d: Pick<StoredAskDeps, 'openAsk' | 'asksStill'>): {
  listen(events: AskEvents): () => boolean
  check(tabId: string): void
  forget(tabId?: string): void
} {
  const listeners = new Set<AskEvents>()
  const shown = new Map<string, { id: string; itsBoxComesAfter?: string }>()
  return {
    listen: (events) => {
      listeners.add(events)
      return () => listeners.delete(events) && !listeners.size
    },
    check: (tabId) => {
      const ask = d.openAsk(tabId)
      const id = ask && String(ask.id)
      const before = shown.get(tabId)
      const theWayToItsBoxChanged = before?.itsBoxComesAfter !== ask?.itsBoxComesAfter
      if (id === before?.id && !theWayToItsBoxChanged) return
      if (id === undefined) shown.delete(tabId)
      else shown.set(tabId, { id, itsBoxComesAfter: ask?.itsBoxComesAfter })
      if (id !== undefined && id === before?.id) {
        for (const l of listeners) l.changed(tabId)
        return
      }
      if (before && !d.asksStill(tabId, before.id)) for (const l of listeners) l.gone(tabId)
      for (const l of listeners) l.changed(tabId)
      if (ask) for (const l of listeners) l.asked(tabId, pendingAskOf(ask))
    },
    forget: (tabId) => (tabId === undefined ? shown.clear() : void shown.delete(tabId))
  }
}

export function storedAgentAsks(d: StoredAskDeps): AgentAsks {
  const keys = new KeyAnswers(d.keys)
  const swaps = askSwaps(d)
  let stopWatching: (() => void) | undefined
  const now = (tabId: string): PendingAsk | undefined => {
    const ask = d.openAsk(tabId)
    return ask && pendingAskOf(ask)
  }
  return {
    askNow: now,
    askShown: now,
    pendingAsk: async (tabId, s: AskReadings) => {
      const ask = await waitForStoredAsk(() => d.openAsk(tabId), s)
      return ask && pendingAskOf(ask)
    },
    answer: (tabId, askId, reply, s) =>
      keys.answer(
        tabId,
        () => d.openAsk(tabId),
        askId,
        reply,
        s,
        () => d.answerInPlace(tabId, reply)
      ),
    takesAReplyNow: (tabId) => !!d.openAsk(tabId),
    closeItsQuestionsForAMessage: (tabId, s) =>
      keys.closeQuestions(
        tabId,
        () => d.openAsk(tabId),
        s,
        () => d.closeQuestionsInPlace(tabId)
      ),
    waitsOnAnAnswerItsHookHolds: () => false,
    askGone: (tabId) => keys.gone(tabId),
    toolRan: () => false,
    forgetAsks: (tabId) => {
      keys.gone(tabId)
      swaps.forget(tabId)
    },
    answersMayComeFromElsewhere: () => {},
    askWentUnanswered: (tabId) => d.askWentUnanswered(tabId),
    listenToAsks: (events) => {
      const leave = swaps.listen(events)
      stopWatching ??= d.watchAsks(swaps.check)
      return () => {
        if (!leave()) return
        stopWatching?.()
        stopWatching = undefined
        swaps.forget()
      }
    }
  }
}
