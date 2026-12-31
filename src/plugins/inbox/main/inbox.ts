import { isDeepStrictEqual } from 'node:util'
import {
  CLOSED_CARD_CAN_COME_BACK_FOR_MS,
  DONE_KEPT_MS,
  INBOX_LIMIT,
  answersComplete,
  checkCardBody,
  envelopeHead,
  fail,
  fillTemplate,
  stillShown,
  takesAddedWords,
  taskWithAddedWords,
  visibleActions,
  ADDED_WORDS,
  type InboxAction,
  type InboxAnswers,
  type InboxCard,
  type InboxCardBody,
  type InboxCardInput,
  type InboxLink,
  type InboxOutcomeKind,
  type InboxPress,
  type InboxSnapshot,
  type InboxState,
  type InboxWords,
  type PickedPlace,
  type SettledRecord
} from '@shared/inbox'
import type { SessionOnIt } from '@core/sessionsOnThings'
import { errorText } from '@core/errorText'
import type {
  BeforeStartHook,
  HighCardNotice,
  InboxCardView,
  InboxService,
  InboxSourceDef,
  InboxSourceHandle,
  PlacesForHook,
  PostOptions,
  PostResult,
  StartSessionOutcome,
  StartSessionRequest
} from '../api'
import { INBOX_FILE_VERSION, type SavedInbox } from './inboxFile'

export interface InboxHost {
  now(): number
  startSession(
    request: StartSessionRequest,
    stillWanted: () => boolean
  ): Promise<StartSessionOutcome>
  notifyHighCard(notice: HighCardNotice): void
  changed(): void
}

interface RegisteredSource {
  name: string
  placesFor?: PlacesForHook
  beforeStart?: BeforeStartHook
  words?: InboxWords
}

function settledKey(source: string, key: string): string {
  return `${source}\0${key}`
}

function autoSessionOf(card: InboxCard): string | undefined {
  const auto = card.links.find((l) => l.auto && l.to.type === 'session')
  return auto && auto.to.type === 'session' ? auto.to.session : undefined
}

const opensLabel = (title: string): string => `Open “${title}”`

function linkToItsSession(card: InboxCard, { sessionRef, title }: SessionOnIt): void {
  const opens: InboxLink = {
    label: opensLabel(title),
    to: { type: 'session', session: sessionRef },
    auto: true
  }
  card.links = [...card.links.filter((l) => !l.auto), opens].slice(-INBOX_LIMIT.links)
}

function whatAPressMeans(card: InboxCardBody, actionId: string): unknown {
  const action = card.actions.find((a) => a.id === actionId)
  return (
    action && {
      label: action.label,
      run: action.run,
      answers: card.blocks.filter((b) => 'id' in b && action.takes?.includes(b.id))
    }
  )
}

function asSavedToFile(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value ?? null))
}

function pressStillFits(before: InboxCardBody, after: InboxCardBody, actionId: string): boolean {
  return isDeepStrictEqual(
    asSavedToFile(whatAPressMeans(before, actionId)),
    asSavedToFile(whatAPressMeans(after, actionId))
  )
}

function cutStatus(text: string): string {
  return text.length <= INBOX_LIMIT.status ? text : `${text.slice(0, INBOX_LIMIT.status - 1)}…`
}

// ADR-0058
export class Inbox implements InboxService {
  private sources = new Map<string, RegisteredSource>()
  private cards = new Map<string, InboxCard>()
  private settled = new Map<string, SettledRecord>()
  private seq = 0
  private beingAnswered = new Set<string>()

  constructor(
    private host: InboxHost,
    saved: SavedInbox | null = null
  ) {
    if (saved) this.restore(saved)
  }

  private restore(saved: SavedInbox): void {
    const sources = new Set<string>()
    for (const r of saved.settled) {
      this.settled.set(settledKey(r.source, r.key), { ...r })
      sources.add(r.source)
    }
    for (const source of sources) this.trimSettledForSource(source)
    for (const c of saved.cards) {
      if (c.press) {
        c.press = null
        c.note = {
          text: `Koloft restarted while starting the session — check your sidebar${c.lastPress ? ' or try again' : ''}`,
          retry: !!c.lastPress
        }
      }
      delete c.askingWhere
      this.cards.set(c.id, c)
      this.seq = Math.max(this.seq, Number(c.id.slice(1)) || 0)
    }
    this.pruneCards()
  }

  snapshot(): InboxSnapshot {
    return {
      cards: [...this.cards.values()],
      ready: [...this.sources.keys()],
      words: [...this.sources.values()].flatMap(({ words }) => words ?? [])
    }
  }

  savedState(): SavedInbox {
    return {
      version: INBOX_FILE_VERSION,
      cards: [...this.cards.values()],
      settled: [...this.settled.values()]
    }
  }

  all(): InboxCard[] {
    return [...this.cards.values()]
  }

  settledRecords(): SettledRecord[] {
    return [...this.settled.values()]
  }

  isReady(sourceId: string): boolean {
    return this.sources.has(sourceId)
  }

  register(def: InboxSourceDef): InboxSourceHandle {
    if (!def.id || !def.name) fail('a source needs an id and a name')
    const name = def.name.slice(0, INBOX_LIMIT.name)
    this.sources.set(def.id, {
      name,
      placesFor: def.placesFor,
      beforeStart: def.beforeStart
    })
    for (const c of this.cards.values()) if (c.source === def.id) c.sourceName = name
    this.host.changed()
    return {
      post: (input, options) => this.post(def.id, input, options),
      withdraw: (key, reason, takenBy) => this.withdraw(def.id, key, reason, takenBy),
      remove: (key) => this.remove(def.id, key),
      list: (filter) => this.listForSource(def.id, filter),
      openInTheWholeInbox: () => this.all().filter((c) => c.state === 'needs-you').length,
      say: (words) => this.say(def.id, words),
      markSynced: () => this.markSynced(def.id),
      unregister: () => this.unregister(def.id)
    }
  }

  private requireSource(sourceId: string): RegisteredSource {
    const src = this.sources.get(sourceId)
    if (!src) fail(`source ${sourceId} is not registered with the Inbox`)
    return src
  }

  private findCard(sourceId: string, key: string): InboxCard | undefined {
    for (const c of this.cards.values()) if (c.source === sourceId && c.key === key) return c
    return undefined
  }

  private pruneCards(): void {
    const now = this.host.now()
    for (const c of this.cards.values())
      if (c.state === 'closed' && now - (c.closedAt ?? now) > CLOSED_CARD_CAN_COME_BACK_FOR_MS)
        this.cards.delete(c.id)
  }

  private trimSettledForSource(source: string): void {
    let count = 0
    for (const r of this.settled.values()) if (r.source === source) count++
    if (count <= INBOX_LIMIT.settledPerSource) return
    const ofSource = [...this.settled.entries()]
      .filter(([, r]) => r.source === source)
      .sort((a, b) => a[1].lastSeenAt - b[1].lastSeenAt || a[1].closedAt - b[1].closedAt)
    for (let i = 0; i < count - INBOX_LIMIT.settledPerSource; i++)
      this.settled.delete(ofSource[i][0])
  }

  private recordSettled(record: SettledRecord): void {
    this.settled.set(settledKey(record.source, record.key), record)
    this.trimSettledForSource(record.source)
  }

  private emitHighNotice(card: InboxCard): void {
    this.host.notifyHighCard({
      cardId: card.id,
      source: card.source,
      sourceName: card.sourceName,
      key: card.key,
      title: card.title,
      where: { ...card.where }
    })
  }

  private closeCard(
    card: InboxCard,
    outcome: InboxOutcomeKind,
    status: string,
    by: string,
    why: string | null,
    session?: string
  ): void {
    const now = this.host.now()
    const cleanStatus = cutStatus(status)
    card.history = [
      { at: now, from: card.state, to: 'closed' as const, status: cleanStatus, by, why },
      ...card.history
    ].slice(0, 20)
    card.status = cleanStatus
    card.state = 'closed'
    card.stateSince = now
    card.closedAt = now
    delete card.askingWhere
    this.beingAnswered.delete(card.id)
    card.closedBy = by
    card.outcome = outcome
    const ref = session ?? autoSessionOf(card)
    this.recordSettled({
      source: card.source,
      key: card.key,
      outcome,
      closedAt: now,
      lastSeenAt: now,
      ...(ref ? { session: ref } : {})
    })
  }

  private say(sourceId: string, words: InboxWords): void {
    const src = this.requireSource(sourceId)
    if (isDeepStrictEqual(src.words ?? {}, words)) return
    src.words = words
    this.host.changed()
  }

  private bringBack(
    card: InboxCard,
    input: InboxCardInput,
    { order, startsIn, quiet }: PostOptions
  ): string[] {
    const warnings: string[] = []
    const now = this.host.now()
    const { status } = card
    Object.assign(card, checkCardBody(input, warnings), {
      order,
      startsIn,
      state: 'needs-you',
      stateSince: now,
      closedAt: null,
      closedBy: null,
      outcome: null,
      lastPress: null,
      note: null
    })
    card.history = [
      {
        at: now,
        from: 'closed' as const,
        to: 'needs-you' as const,
        status,
        by: 'source',
        why: null
      },
      ...card.history
    ].slice(0, 20)
    this.host.changed()
    if (card.level === 'high' && !quiet) this.emitHighNotice(card)
    return warnings
  }

  private post(sourceId: string, input: InboxCardInput, options: PostOptions = {}): PostResult {
    const src = this.requireSource(sourceId)
    if (typeof input?.key !== 'string' || !input.key || input.key.length > INBOX_LIMIT.key)
      fail(`a card needs a key of 1–${INBOX_LIMIT.key} characters`)
    this.pruneCards()
    const now = this.host.now()
    const existing = this.findCard(sourceId, input.key)
    if (existing?.state === 'needs-you') {
      const warnings: string[] = []
      const body = checkCardBody(input, warnings)
      const becameHigh = existing.level !== 'high' && body.level === 'high'
      if (existing.lastPress && !pressStillFits(existing, body, existing.lastPress.action)) {
        existing.lastPress = null
        existing.note = null
        delete existing.askingWhere
      }
      Object.assign(existing, body, { order: options.order, startsIn: options.startsIn })
      this.host.changed()
      if (becameHigh && !options.quiet) this.emitHighNotice(existing)
      return { status: 'updated', id: existing.id, warnings }
    }
    if (options.bringBack) this.settled.delete(settledKey(sourceId, input.key))
    if (existing?.state === 'closed' && options.bringBack)
      return {
        status: 'updated',
        id: existing.id,
        warnings: this.bringBack(existing, input, options)
      }
    if (existing?.state === 'closed') {
      const outcome = existing.outcome ?? 'withdrawn'
      const closedAt = existing.closedAt ?? now
      const existingSettled = this.settled.get(settledKey(sourceId, input.key))
      if (existingSettled) existingSettled.lastSeenAt = now
      else
        this.recordSettled({
          source: sourceId,
          key: input.key,
          outcome,
          closedAt,
          lastSeenAt: now,
          ...(autoSessionOf(existing) ? { session: autoSessionOf(existing) } : {})
        })
      this.host.changed()
      return { status: 'settled', outcome, closedAt }
    }
    const tomb = this.settled.get(settledKey(sourceId, input.key))
    if (tomb) {
      tomb.lastSeenAt = now
      this.host.changed()
      return { status: 'settled', outcome: tomb.outcome, closedAt: tomb.closedAt }
    }
    const warnings: string[] = []
    const body = checkCardBody(input, warnings)
    const open = this.all().filter((c) => c.source === sourceId && c.state !== 'closed').length
    if (open >= INBOX_LIMIT.openCardsPerSource)
      fail(`source ${sourceId} already has ${INBOX_LIMIT.openCardsPerSource} open cards`)
    const card: InboxCard = {
      ...body,
      id: `c${++this.seq}`,
      source: sourceId,
      sourceName: src.name,
      key: input.key,
      createdAt: now,
      state: 'needs-you',
      stateSince: now,
      closedAt: null,
      closedBy: null,
      outcome: null,
      history: [],
      press: null,
      note: null,
      lastPress: null,
      ...(options.order !== undefined && { order: options.order }),
      ...(options.startsIn && { startsIn: options.startsIn })
    }
    this.cards.set(card.id, card)
    this.host.changed()
    if (card.level === 'high' && !options.quiet) this.emitHighNotice(card)
    return { status: 'created', id: card.id, warnings }
  }

  private withdraw(sourceId: string, key: string, reason?: string, takenBy?: SessionOnIt): boolean {
    this.requireSource(sourceId)
    const card = this.findCard(sourceId, key)
    if (card?.state === 'closed' && takenBy) this.nameItsSessionNow(card, takenBy, reason)
    if (!card || card.state !== 'needs-you') return false
    card.press = null
    card.note = null
    if (takenBy) linkToItsSession(card, takenBy)
    const cleanReason = reason?.trim() || null
    this.closeCard(card, 'withdrawn', cleanReason ?? 'Closed', 'source', cleanReason)
    this.host.changed()
    return true
  }

  private nameItsSessionNow(card: InboxCard, takenBy: SessionOnIt, reason = ''): void {
    const named = card.links.find((l) => l.auto && l.to.type === 'session')
    if (card.outcome !== 'withdrawn' || !named) return
    const isTheSameSession = autoSessionOf(card) === takenBy.sessionRef
    if (isTheSameSession && (takenBy.hasNoTitleYet || named.label === opensLabel(takenBy.title)))
      return
    linkToItsSession(card, takenBy)
    card.status = cutStatus(reason)
    card.history[0] = { ...card.history[0], status: card.status, why: reason }
    const settled = this.settled.get(settledKey(card.source, card.key))
    if (settled) settled.session = takenBy.sessionRef
    this.host.changed()
  }

  private remove(sourceId: string, key: string): boolean {
    this.requireSource(sourceId)
    let removed = false
    const card = this.findCard(sourceId, key)
    if (card) {
      card.press = null
      this.cards.delete(card.id)
      removed = true
    }
    if (this.settled.delete(settledKey(sourceId, key))) removed = true
    if (removed) this.host.changed()
    return removed
  }

  private listForSource(sourceId: string, filter?: { state?: InboxState }): InboxCardView[] {
    this.requireSource(sourceId)
    this.pruneCards()
    const now = this.host.now()
    return this.all()
      .filter((c) => c.source === sourceId && stillShown(c, now))
      .filter((c) => !filter?.state || c.state === filter.state)
      .map((c) => {
        const session = autoSessionOf(c)
        return {
          id: c.id,
          key: c.key,
          state: c.state,
          level: c.level,
          title: c.title,
          where: { ...c.where },
          status: c.status,
          ...(c.outcome ? { outcome: c.outcome } : {}),
          closedAt: c.closedAt,
          startingASession: !!c.press || !!c.askingWhere,
          ownerIsNotDone: !!c.note || this.beingAnswered.has(c.id),
          ...(session ? { session } : {})
        }
      })
  }

  private markSynced(sourceId: string): void {
    this.requireSource(sourceId)
    const now = this.host.now()
    let changed = false
    for (const [k, r] of this.settled.entries()) {
      if (r.source === sourceId && now - r.lastSeenAt > DONE_KEPT_MS) {
        this.settled.delete(k)
        changed = true
      }
    }
    const beforeCards = this.cards.size
    this.pruneCards()
    if (this.cards.size !== beforeCards) changed = true
    if (changed) this.host.changed()
  }

  private unregister(sourceId: string): void {
    if (!this.sources.delete(sourceId)) fail(`source ${sourceId} is not registered`)
    for (const c of this.cards.values()) {
      if (c.source !== sourceId || c.state === 'closed') continue
      c.press = null
      c.note = null
      this.closeCard(c, 'withdrawn', 'Source is gone', 'inbox', 'its source unregistered')
    }
    this.host.changed()
  }

  answering(cardIds: string[]): void {
    const now = new Set(cardIds)
    if (isDeepStrictEqual(now, this.beingAnswered)) return
    this.beingAnswered = now
    this.host.changed()
  }

  dismiss(cardId: string): void {
    const card = this.cards.get(cardId)
    if (!card || card.state === 'closed' || card.press) return
    card.note = null
    this.closeCard(card, 'dismissed', 'Dismissed', 'you', null)
    this.host.changed()
  }

  clearNotes(): void {
    let cleared = false
    for (const c of this.cards.values()) {
      if (c.note && !c.note.retry) {
        c.note = null
        cleared = true
      }
    }
    if (cleared) this.host.changed()
  }

  press(
    cardId: string,
    actionId: string,
    answers: InboxAnswers,
    opts: { retry?: boolean } & Pick<InboxPress, 'picked' | 'asksWhere'> = {}
  ): void {
    const card = this.cards.get(cardId)
    if (!card) fail('no such card')
    if (card.state === 'closed') fail('this card is already closed')
    const src = this.sources.get(card.source)
    if (!src) fail('this source is not ready yet')
    if (card.press) fail('this card is busy with another press')
    const action = visibleActions(card).find((a) => a.id === actionId)
    if (!action) fail(`button ${actionId} is not on this card now`)
    const taken: InboxAnswers = {}
    const takes = [...(action.takes ?? []), ...(takesAddedWords(card) ? [ADDED_WORDS] : [])]
    for (const id of takes) if (answers[id] !== undefined) taken[id] = answers[id]
    if (!answersComplete(card, action, taken)) fail('answer every question first')
    const tries = opts.retry && card.lastPress?.action === actionId ? card.lastPress.try + 1 : 1
    const press: InboxPress = {
      action: actionId,
      answers: taken,
      try: tries,
      picked: opts.picked,
      asksWhere: opts.asksWhere
    }
    card.note = null
    delete card.askingWhere
    card.press = press
    card.lastPress = press
    this.host.changed()
    void this.runPress(card, action, press, src)
  }

  startIn(cardId: string, workspace: string, ticked: boolean, answers: InboxAnswers = {}): void {
    const card = this.cards.get(cardId)
    if (!card?.askingWhere || !card.lastPress) fail('this card is not asking for a workspace')
    const place = card.askingWhere.find((p) => p.workspace === workspace)
    if (!place) fail('that workspace is not one this card offers')
    const given = { ...card.lastPress.answers, ...answers }
    this.press(cardId, card.lastPress.action, given, {
      picked: { workspace, ticked: ticked && !!place.tick }
    })
  }

  askWhere(cardId: string, answers: InboxAnswers = {}): void {
    const action = this.cards.get(cardId)?.actions[0]
    if (action) this.press(cardId, action.id, answers, { asksWhere: true })
  }

  cancelWhere(cardId: string): void {
    const card = this.cards.get(cardId)
    if (!card?.askingWhere) return
    delete card.askingWhere
    this.host.changed()
  }

  retry(cardId: string, answers: InboxAnswers = {}): void {
    const card = this.cards.get(cardId)
    if (card?.lastPress)
      this.press(
        cardId,
        card.lastPress.action,
        { ...card.lastPress.answers, ...answers },
        {
          retry: true,
          picked: card.lastPress.picked,
          asksWhere: card.lastPress.asksWhere
        }
      )
  }

  private async runPress(
    card: InboxCard,
    action: InboxAction,
    press: InboxPress,
    { placesFor, beforeStart }: RegisteredSource
  ): Promise<void> {
    const cardSnapshot: InboxCard = { ...card, blocks: structuredClone(card.blocks) }
    const stillActive = (): boolean =>
      this.cards.get(card.id) === card && card.press === press && card.state !== 'closed'
    const { [ADDED_WORDS]: _added, ...toTheCard } = press.answers
    const formatTask = (template: string): string =>
      taskWithAddedWords(
        `${envelopeHead(cardSnapshot, action)}\n${fillTemplate(template, cardSnapshot, toTheCard)}`,
        press.answers
      )
    let request: StartSessionRequest = {
      task: formatTask(action.run.task),
      workspace: press.picked?.workspace ?? action.run.workspace,
      backend: action.run.backend,
      model: action.run.model,
      name: action.run.name,
      worktree: action.run.worktree,
      startedFor: action.run.startedFor
    }
    let outcome: StartSessionOutcome
    try {
      if (placesFor && !press.picked) {
        const places = await placesFor(cardSnapshot, action, !!press.asksWhere)
        if (!stillActive()) return
        if (places.length) {
          card.press = null
          if (card.lastPress === press) card.askingWhere = places
          this.host.changed()
          return
        }
      }
      if (beforeStart) {
        const pre = await beforeStart(cardSnapshot, action, press.picked)
        if (!stillActive()) return
        if (!pre.ok) {
          outcome = { ok: false, why: pre.why, retryHelps: true }
        } else {
          if (pre.workspace !== undefined) request = { ...request, workspace: pre.workspace }
          if (pre.worktree !== undefined) request = { ...request, worktree: pre.worktree }
          if (pre.task !== undefined) request = { ...request, task: formatTask(pre.task) }
          outcome = await this.host.startSession(request, stillActive)
        }
      } else {
        outcome = await this.host.startSession(request, stillActive)
      }
    } catch (e) {
      outcome = { ok: false, why: `Koloft ran into an error: ${errorText(e)}`, retryHelps: true }
    }
    if (!stillActive()) return
    card.press = null
    if (!outcome.ok) {
      card.note = outcome.calledOff
        ? null
        : {
            text: outcome.why || 'Koloft could not start a session',
            retry: outcome.retryHelps !== false && card.lastPress === press
          }
      this.host.changed()
      return
    }
    linkToItsSession(card, outcome)
    card.note = null
    this.closeCard(
      card,
      'handed-off',
      `Handed to “${outcome.title}”`,
      action.id,
      null,
      outcome.sessionRef
    )
    this.host.changed()
  }

  rekeySessionLink(from: string, to: string): void {
    this.moveLinks(from, to, () => true)
  }

  conversationReplaced(from: string, by: string): void {
    this.moveLinks(from, by, (link) => !!link.auto)
  }

  private moveLinks(from: string, to: string, moves: (link: InboxLink) => boolean): void {
    if (!from || from === to) return
    let moved = 0
    for (const c of this.cards.values()) {
      for (const l of c.links) {
        if (l.to.type === 'session' && l.to.session === from && moves(l)) {
          l.to = { type: 'session', session: to }
          moved++
        }
      }
    }
    for (const r of this.settled.values()) {
      if (r.session === from) {
        r.session = to
        moved++
      }
    }
    if (moved) this.host.changed()
  }
}
