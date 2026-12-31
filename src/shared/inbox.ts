import type { SettingsPaneId } from './settingsPanes'
import { cleanModelSetting, type ModelSetting } from './pickAgain'

export const INBOX_STATES = ['needs-you', 'closed'] as const
export type InboxState = (typeof INBOX_STATES)[number]
export const INBOX_LEVELS = ['high', 'normal', 'low'] as const
export type InboxLevel = (typeof INBOX_LEVELS)[number]
export const INBOX_OUTCOME_KINDS = ['handed-off', 'dismissed', 'withdrawn', 'migrated'] as const
export type InboxOutcomeKind = (typeof INBOX_OUTCOME_KINDS)[number]
export type InboxSort = 'priority' | 'newest' | 'oldest'

export const DONE_KEPT_MS = 7 * 24 * 3600 * 1000
export const CLOSED_CARD_CAN_COME_BACK_FOR_MS = 2 * DONE_KEPT_MS

export const INBOX_LIMIT = {
  key: 200,
  name: 24,
  title: 120,
  status: 40,
  line: 160,
  label: 24,
  busy: 40,
  text: 1000,
  whereValue: 60,
  blocks: 6,
  actions: 8,
  links: 4,
  facts: 8,
  questions: 4,
  options: 8,
  chain: 5,
  openCardsPerSource: 200,
  settledPerSource: 5000
} as const

export interface InboxOption {
  id: string
  label: string
  detail?: string
}

export interface InboxQuestion {
  id: string
  text: string
  multi: boolean
  ownAnswer: boolean
  recommended?: string
  options: InboxOption[]
}

export interface InboxFact {
  text: string
  tone?: 'good' | 'bad'
}

export type InboxBlock =
  | { type: 'text'; text: string }
  | { type: 'quote'; who: string; text: string }
  | { type: 'facts'; items: InboxFact[] }
  | { type: 'chain'; steps: { text: string }[] }
  | { type: 'choice'; id: string; questions: InboxQuestion[] }
  | { type: 'input'; id: string; placeholder?: string; required?: boolean }

export interface InboxRun {
  type: 'new-session'
  task: string
  workspace?: string
  backend?: string
  model?: string
  name?: string
  worktree?: string
  startedFor?: string
}

export interface InboxAction {
  id: string
  label: string
  style?: 'main' | 'normal'
  takes?: string[]
  busyText?: string
  run: InboxRun
}

export type InboxLinkTo =
  | { type: 'session'; session: string }
  | { type: 'browser'; url: string }
  | { type: 'settings'; pane: SettingsPaneId; machine?: string }
  | { type: 'model-setting'; setting: ModelSetting }

export interface InboxLink {
  label: string
  to: InboxLinkTo
  auto?: boolean
}

export interface InboxCardBody {
  title: string
  status: string
  level: InboxLevel
  where: Record<string, string>
  whereWithoutAFilter?: string[]
  item?: string
  happenedAt: number | null
  blocks: InboxBlock[]
  suggestion: { text: string; action?: string } | null
  actions: InboxAction[]
  links: InboxLink[]
}

export type InboxCardInput = Partial<Omit<InboxCardBody, 'title' | 'level'>> & {
  key: string
  title: string
  level: InboxLevel
}

export type ChoiceAnswer = Record<string, string[] | { own: string }>
export type InboxAnswers = Record<string, ChoiceAnswer | string>
export const ADDED_WORDS = 'koloft:added-words'

export interface InboxPlace {
  workspace: string
  name: string
  detail?: string
  tick?: Omit<InboxOption, 'id'>
  picked?: true
}

export type StartsIn = Pick<InboxPlace, 'workspace' | 'name'>

export interface PickedPlace {
  workspace: string
  ticked: boolean
}

export interface InboxPress {
  action: string
  answers: InboxAnswers
  try: number
  picked?: PickedPlace
  asksWhere?: boolean
}

export interface InboxNote {
  text: string
  retry?: boolean
}

export interface InboxHistory {
  at: number
  from: InboxState
  to: InboxState
  status: string
  by: string
  why: string | null
}

export interface SettledRecord {
  source: string
  key: string
  outcome: InboxOutcomeKind
  closedAt: number
  lastSeenAt: number
  session?: string
}

export interface InboxCard extends InboxCardBody {
  id: string
  source: string
  sourceName: string
  key: string
  createdAt: number
  state: InboxState
  stateSince: number
  closedAt: number | null
  closedBy: string | null
  outcome: InboxOutcomeKind | null
  history: InboxHistory[]
  press: InboxPress | null
  note: InboxNote | null
  lastPress: InboxPress | null
  askingWhere?: InboxPlace[]
  order?: number
  startsIn?: StartsIn
}

export interface InboxWords {
  above?: string
  below?: string
}

export interface InboxSnapshot {
  cards: InboxCard[]
  ready: string[]
  words: InboxWords[]
}

export class InboxError extends Error {}

export function fail(message: string): never {
  throw new InboxError(message)
}

function cut(text: string, max: number, warn: string[], what: string): string {
  if (text.length <= max) return text
  warn.push(`${what} was cut to ${max} characters`)
  return `${text.slice(0, max - 1)}…`
}

export function isState(s: unknown): s is InboxState {
  return INBOX_STATES.includes(s as InboxState)
}

export function isAllowedBrowserUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  try {
    const { protocol } = new URL(raw)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function optionalString(v: unknown, what: string): string | undefined {
  if (v === undefined) return undefined
  if (typeof v !== 'string') fail(`${what} must be a string`)
  return v || undefined
}

function checkBlocks(
  rawBlocks: unknown,
  warn: string[]
): { blocks: InboxBlock[]; answerable: Set<string> } {
  if (!Array.isArray(rawBlocks)) fail('blocks must be an array')
  if (rawBlocks.length > INBOX_LIMIT.blocks)
    fail(`at most ${INBOX_LIMIT.blocks} blocks, this card has ${rawBlocks.length}`)
  const blocks = structuredClone(rawBlocks) as InboxBlock[]
  const answerable = new Set<string>()
  for (const b of blocks) {
    if (!isPlainRecord(b)) fail('each block must be an object')
    if (b.type === 'text') {
      if (typeof b.text !== 'string') fail('a text block needs text')
      b.text = cut(b.text, INBOX_LIMIT.text, warn, 'text text')
    } else if (b.type === 'quote') {
      if (typeof b.text !== 'string') fail('a quote block needs text')
      if (typeof b.who !== 'string') fail('a quote block needs who')
      b.text = cut(b.text, INBOX_LIMIT.text, warn, 'quote text')
    } else if (b.type === 'facts') {
      if (!Array.isArray(b.items) || !b.items.length || b.items.length > INBOX_LIMIT.facts)
        fail(`facts take 1–${INBOX_LIMIT.facts} items`)
      for (const item of b.items) {
        if (!isPlainRecord(item) || typeof item.text !== 'string') fail('each fact item needs text')
        if (item.tone !== undefined && item.tone !== 'good' && item.tone !== 'bad')
          fail('fact tone must be good or bad')
      }
    } else if (b.type === 'chain') {
      if (!Array.isArray(b.steps) || b.steps.length < 2 || b.steps.length > INBOX_LIMIT.chain)
        fail(`a chain has 2–${INBOX_LIMIT.chain} steps`)
      for (const step of b.steps) {
        if (!isPlainRecord(step) || typeof step.text !== 'string')
          fail('each chain step needs text')
      }
    } else if (b.type === 'choice') {
      if (typeof b.id !== 'string' || !b.id) fail('a choice block needs an id')
      if (answerable.has(b.id)) fail(`block ids must be different (${b.id})`)
      if (
        !Array.isArray(b.questions) ||
        !b.questions.length ||
        b.questions.length > INBOX_LIMIT.questions
      )
        fail(`a choice block has 1–${INBOX_LIMIT.questions} questions`)
      for (const q of b.questions) {
        if (
          !isPlainRecord(q) ||
          typeof q.id !== 'string' ||
          !q.id ||
          typeof q.text !== 'string' ||
          !q.text
        )
          fail('a question needs an id and text')
        if (
          !Array.isArray(q.options) ||
          q.options.length < 2 ||
          q.options.length > INBOX_LIMIT.options
        )
          fail(`a question has 2–${INBOX_LIMIT.options} options`)
        for (const o of q.options) {
          if (
            !isPlainRecord(o) ||
            typeof o.id !== 'string' ||
            !o.id ||
            typeof o.label !== 'string' ||
            !o.label
          )
            fail('each option needs an id and label')
        }
        if (
          q.recommended !== undefined &&
          (typeof q.recommended !== 'string' ||
            q.multi ||
            !q.options.some((o) => o.id === q.recommended))
        )
          fail('recommended must be an option of a pick-one question')
      }
      answerable.add(b.id)
    } else if (b.type === 'input') {
      if (typeof b.id !== 'string' || !b.id) fail('an input block needs an id')
      if (answerable.has(b.id)) fail(`block ids must be different (${b.id})`)
      if (b.placeholder !== undefined && typeof b.placeholder !== 'string')
        fail('input placeholder must be a string')
      answerable.add(b.id)
    } else fail(`block type ${String((b as { type?: unknown }).type)} is not one the Inbox knows`)
  }
  return { blocks, answerable }
}

function checkActions(rawActions: unknown, answerable: Set<string>, warn: string[]): InboxAction[] {
  if (!Array.isArray(rawActions)) fail('actions must be an array')
  if (rawActions.length > INBOX_LIMIT.actions)
    fail(`at most ${INBOX_LIMIT.actions} buttons, this card has ${rawActions.length}`)
  const ids = new Set<string>()
  let mainCount = 0
  return rawActions.map((item) => {
    if (!isPlainRecord(item)) fail('each button must be an object')
    const a = item as unknown as InboxAction
    if (typeof a.id !== 'string' || !a.id || ids.has(a.id))
      fail(`button ids must be there and different (${String(a.id)})`)
    ids.add(a.id)
    if (typeof a.label !== 'string' || !a.label) fail(`button ${a.id} needs a label`)
    if (a.style !== undefined && a.style !== 'main' && a.style !== 'normal')
      fail(`button ${a.id} style must be main or normal`)
    if (a.style === 'main' && ++mainCount > 1) fail('only one main button')
    if (a.takes !== undefined) {
      if (!Array.isArray(a.takes)) fail(`button ${a.id} takes must be an array`)
      for (const t of a.takes) {
        if (typeof t !== 'string' || !answerable.has(t))
          fail(`button ${a.id} takes ${String(t)}, which is no choice or input block on this card`)
      }
    }
    const busyText = optionalString(a.busyText, `button ${a.id} busyText`)
    const run = a.run
    if (!isPlainRecord(run) || run.type !== 'new-session')
      fail(`button ${a.id} needs run.type new-session`)
    if (typeof run.task !== 'string' || !run.task)
      fail(`button ${a.id} starts a session, so it needs a task`)
    const workspace = optionalString(run.workspace, `button ${a.id} run.workspace`)
    const backend = optionalString(run.backend, `button ${a.id} run.backend`)
    const model = optionalString(run.model, `button ${a.id} run.model`)
    const name = optionalString(run.name, `button ${a.id} run.name`)
    const worktree = optionalString(run.worktree, `button ${a.id} run.worktree`)
    const startedFor = optionalString(run.startedFor, `button ${a.id} run.startedFor`)
    const cleanRun: InboxRun = {
      type: 'new-session',
      task: run.task,
      ...(workspace ? { workspace } : {}),
      ...(backend ? { backend } : {}),
      ...(model ? { model } : {}),
      ...(name ? { name } : {}),
      ...(worktree ? { worktree } : {}),
      ...(startedFor ? { startedFor } : {})
    }
    return {
      id: a.id,
      label: cut(a.label, INBOX_LIMIT.label, warn, 'button label'),
      ...(a.style ? { style: a.style } : {}),
      ...(a.takes?.length ? { takes: [...a.takes] } : {}),
      ...(busyText ? { busyText: cut(busyText, INBOX_LIMIT.busy, warn, 'busy text') } : {}),
      run: cleanRun
    }
  })
}

function checkLinks(rawLinks: unknown, warn: string[]): InboxLink[] {
  if (!Array.isArray(rawLinks)) fail('links must be an array')
  if (rawLinks.length > INBOX_LIMIT.links) fail(`at most ${INBOX_LIMIT.links} links`)
  return rawLinks.map((item) => {
    if (!isPlainRecord(item)) fail('each link must be an object')
    const l = item as unknown as InboxLink
    if (typeof l.label !== 'string' || !l.label) fail('each link needs a label')
    const to = l.to
    let cleanTo: InboxLinkTo
    if (isPlainRecord(to) && to.type === 'browser') {
      if (!isAllowedBrowserUrl(to.url))
        fail(`link url must start with http:// or https:// (${String(to.url)})`)
      cleanTo = { type: 'browser', url: to.url }
    } else if (isPlainRecord(to) && to.type === 'session') {
      if (typeof to.session !== 'string' || !to.session) fail('a session link needs a session id')
      cleanTo = { type: 'session', session: to.session }
    } else if (isPlainRecord(to) && to.type === 'settings') {
      if (typeof to.pane !== 'string' || !to.pane) fail('a settings link needs a pane id')
      const machine = optionalString(to.machine, 'a settings link machine')
      cleanTo = { type: 'settings', pane: to.pane, ...(machine && { machine }) }
    } else if (isPlainRecord(to) && to.type === 'model-setting') {
      const setting = cleanModelSetting(to.setting)
      if (!setting) fail('a model-setting link needs the setting it opens')
      cleanTo = { type: 'model-setting', setting }
    } else {
      fail(
        `link type ${String((to as { type?: unknown } | undefined)?.type)} is not one the Inbox knows`
      )
    }
    return {
      label: cut(l.label, INBOX_LIMIT.label, warn, 'link label'),
      to: cleanTo,
      ...(l.auto ? { auto: true } : {})
    }
  })
}

export function checkCardBody(input: InboxCardInput, warn: string[]): InboxCardBody {
  if (!isPlainRecord(input)) fail('card must be an object')
  if (typeof input.title !== 'string' || !input.title) fail('missing title')
  if (input.status !== undefined && typeof input.status !== 'string')
    fail('status must be a string')
  if (!INBOX_LEVELS.includes(input.level)) fail(`level must be ${INBOX_LEVELS.join(', ')}`)
  if (input.where !== undefined && !isPlainRecord(input.where)) fail('where must be an object')
  const where: Record<string, string> = {}
  for (const [k, v] of Object.entries(input.where ?? {})) {
    const key = k.trim()
    if (!key || key === 'source') fail('where keys cannot be empty or "source"')
    if (v !== undefined && v !== null && String(v))
      where[key] = cut(String(v), INBOX_LIMIT.whereValue, warn, `where.${key}`)
  }
  const { blocks, answerable } = checkBlocks(input.blocks ?? [], warn)
  const actions = checkActions(input.actions ?? [], answerable, warn)
  let suggestion: { text: string; action?: string } | null = null
  if (input.suggestion !== undefined && input.suggestion !== null) {
    if (
      !isPlainRecord(input.suggestion) ||
      typeof input.suggestion.text !== 'string' ||
      !input.suggestion.text
    )
      fail('suggestion needs text')
    if (input.suggestion.action !== undefined) {
      if (
        typeof input.suggestion.action !== 'string' ||
        !actions.some((a) => a.id === input.suggestion?.action)
      )
        fail(`suggestion.action ${String(input.suggestion.action)} is not a button on this card`)
    }
    suggestion = {
      text: cut(input.suggestion.text, INBOX_LIMIT.line, warn, 'suggestion'),
      ...(input.suggestion.action ? { action: input.suggestion.action } : {})
    }
  }
  const links = checkLinks(input.links ?? [], warn)
  return {
    title: cut(input.title, INBOX_LIMIT.title, warn, 'title'),
    status: cut(input.status ?? '', INBOX_LIMIT.status, warn, 'status'),
    level: input.level,
    where,
    whereWithoutAFilter: Array.isArray(input.whereWithoutAFilter)
      ? input.whereWithoutAFilter
      : undefined,
    item: input.item && cut(input.item, INBOX_LIMIT.whereValue, warn, 'item'),
    happenedAt: typeof input.happenedAt === 'number' ? input.happenedAt : null,
    blocks,
    suggestion,
    actions,
    links
  }
}

export function visibleActions(card: InboxCard): InboxAction[] {
  return card.state === 'closed' ? [] : card.actions
}

function hasATextBoxOfItsOwn(card: InboxCard): boolean {
  return card.blocks.some(
    (b) => b.type === 'input' || (b.type === 'choice' && b.questions.some((q) => q.ownAnswer))
  )
}

export function takesAddedWords(card: InboxCard): boolean {
  return visibleActions(card).length > 0 && !hasATextBoxOfItsOwn(card)
}

function picksOf(q: InboxQuestion, picked: string[]): InboxOption[] {
  return q.options.filter((o) => picked.includes(o.id))
}

export function answersComplete(
  card: InboxCard,
  action: InboxAction,
  answers: InboxAnswers
): boolean {
  for (const id of action.takes ?? []) {
    const block = card.blocks.find((b) => 'id' in b && b.id === id)
    if (block?.type === 'input') {
      if (block.required && !String(answers[id] ?? '').trim()) return false
      continue
    }
    if (block?.type !== 'choice') continue
    const given = answers[id]
    if (!given || typeof given === 'string') return false
    for (const q of block.questions) {
      const a = given[q.id]
      if (!a) return false
      if (Array.isArray(a) ? !picksOf(q, a).length : !a.own.trim()) return false
    }
  }
  return true
}

export function pickToPress(
  card: InboxCard
): { action: InboxAction; block: string; question: InboxQuestion } | null {
  const acts = visibleActions(card)
  if (acts.length !== 1 || acts[0].takes?.length !== 1) return null
  const block = card.blocks.find((b) => b.type === 'choice' && b.id === acts[0].takes?.[0])
  if (block?.type !== 'choice' || block.questions.length !== 1 || block.questions[0].multi)
    return null
  return { action: acts[0], block: block.id, question: block.questions[0] }
}

function answerText(card: InboxCard, id: string, answers: InboxAnswers): string {
  const block = card.blocks.find((b) => 'id' in b && b.id === id)
  const a = answers[id]
  if (!block || a === undefined) return '(nothing)'
  if (block.type === 'input') return `«${String(a)}»`
  if (block.type !== 'choice' || typeof a === 'string') return '(nothing)'
  return block.questions
    .map((q) => {
      const v = a[q.id]
      if (!v) return `${q.text} (no answer)`
      if (!Array.isArray(v)) return `${q.text} «${v.own}»`
      return `${q.text} «${picksOf(q, v)
        .map((o) => o.label)
        .join(', ')}»`
    })
    .join('; ')
}

export function fillTemplate(template: string, card: InboxCard, answers: InboxAnswers): string {
  const fields: Record<string, () => string> = {
    title: () => card.title,
    key: () => card.key,
    status: () => card.status,
    answers: () =>
      Object.keys(answers)
        .map((id) => answerText(card, id, answers))
        .join('; ') || '(nothing)'
  }
  return template.replace(/\{(title|key|status|answers|answer:([^}]+))\}/g, (_, name, id) =>
    id ? answerText(card, id, answers) : fields[name]()
  )
}

export function taskWithAddedWords(task: string, answers: InboxAnswers): string {
  const words = String(answers[ADDED_WORDS] ?? '').trim()
  return words ? `${task}\n\nThe owner added: «${words}»` : task
}

export function envelopeHead(card: InboxCard, action: InboxAction): string {
  return `(From Inbox: the owner pressed “${action.label}” on card ${card.key} of ${card.sourceName}:)`
}

export interface InboxFilters {
  source?: string
  where?: Record<string, string>
  sort?: InboxSort
}

function matches(card: InboxCard, f: InboxFilters): boolean {
  if (f.source && card.source !== f.source) return false
  for (const [k, v] of Object.entries(f.where ?? {})) if (v && card.where[k] !== v) return false
  return true
}

export function stillShown(card: InboxCard, now: number): boolean {
  return card.state !== 'closed' || now - (card.closedAt ?? now) <= DONE_KEPT_MS
}

const BEFORE_EVERY_ORDER = -1

export function cardsIn(
  cards: InboxCard[],
  state: InboxState,
  f: InboxFilters,
  now: number
): InboxCard[] {
  const here = cards.filter((c) => c.state === state && stillShown(c, now) && matches(c, f))
  const when = (c: InboxCard): number => c.happenedAt ?? c.createdAt
  if (state === 'closed') return here.sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))
  if (f.sort === 'newest')
    return here.sort((a, b) => when(b) - when(a) || b.createdAt - a.createdAt)
  if (f.sort === 'oldest')
    return here.sort((a, b) => when(a) - when(b) || a.createdAt - b.createdAt)
  const key = (c: InboxCard): number[] => [
    INBOX_LEVELS.indexOf(c.level),
    c.order ?? BEFORE_EVERY_ORDER,
    when(c),
    c.createdAt
  ]
  return here.sort((a, b) => {
    const x = key(a)
    const y = key(b)
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]
    return 0
  })
}

export interface InboxFacet {
  value: string
  label: string
  n: number
}

const filteredBy = ({ where, whereWithoutAFilter = [] }: InboxCard): [string, string][] =>
  Object.entries(where).filter(([key]) => !whereWithoutAFilter.includes(key))

export function facetsOf(
  cards: InboxCard[],
  state: InboxState,
  now: number
): Record<string, InboxFacet[]> {
  const out: Record<string, Map<string, InboxFacet>> = { source: new Map() }
  for (const c of cards) {
    if (c.state !== state || !stillShown(c, now)) continue
    const bump = (key: string, value: string, label: string): void => {
      const m = (out[key] ??= new Map())
      const cur = m.get(value)
      m.set(value, { value, label, n: (cur?.n ?? 0) + 1 })
    }
    bump('source', c.source, c.sourceName)
    for (const [k, v] of filteredBy(c)) bump(k, v, v)
  }
  return Object.fromEntries(Object.entries(out).map(([k, m]) => [k, [...m.values()]]))
}

export interface InboxCounts {
  badge: number
  high: number
  byState: Record<InboxState, number>
}

export function inboxCounts(cards: InboxCard[], now: number): InboxCounts {
  const out: InboxCounts = {
    badge: 0,
    high: 0,
    byState: { 'needs-you': 0, closed: 0 }
  }
  for (const c of cards) {
    if (!stillShown(c, now)) continue
    out.byState[c.state]++
    if (c.state !== 'needs-you') continue
    if (c.level !== 'low') out.badge++
    if (c.level === 'high') out.high++
  }
  return out
}

export function whereKeys(cards: InboxCard[], now: number): string[] {
  const shown = cards.filter((c) => stillShown(c, now))
  return [...new Set(shown.flatMap(filteredBy).map(([key]) => key))]
}
