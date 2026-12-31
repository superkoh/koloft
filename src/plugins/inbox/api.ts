// ADR-0058
import type { SessionOnIt } from '@core/sessionsOnThings'
import type {
  InboxAction,
  InboxCard,
  InboxCardInput,
  InboxLevel,
  InboxOutcomeKind,
  InboxPlace,
  InboxState,
  InboxWords,
  PickedPlace,
  StartsIn
} from '@shared/inbox'

export type BeforeStartResult =
  { ok: true; workspace?: string; worktree?: string; task?: string } | { ok: false; why: string }

export type BeforeStartHook = (
  card: Readonly<InboxCard>,
  action: Readonly<InboxAction>,
  picked?: Readonly<PickedPlace>
) => Promise<BeforeStartResult>

export type PlacesForHook = (
  card: Readonly<InboxCard>,
  action: Readonly<InboxAction>,
  ownerPicks: boolean
) => Promise<InboxPlace[]>

export type PostResult =
  | { status: 'created' | 'updated'; id: string; warnings: string[] }
  | { status: 'settled'; outcome: InboxOutcomeKind; closedAt: number }

export interface PostOptions {
  order?: number
  startsIn?: StartsIn
  bringBack?: boolean
  quiet?: boolean
}

export interface InboxCardView {
  id: string
  key: string
  state: InboxState
  level: InboxLevel
  title: string
  where: Record<string, string>
  status: string
  outcome?: InboxOutcomeKind
  closedAt: number | null
  startingASession: boolean
  ownerIsNotDone: boolean
  session?: string
}

export interface InboxSourceHandle {
  post(input: InboxCardInput, options?: PostOptions): PostResult
  withdraw(key: string, reason?: string, takenBy?: SessionOnIt): boolean
  remove(key: string): boolean
  list(filter?: { state?: InboxState }): InboxCardView[]
  openInTheWholeInbox(): number
  say(words: InboxWords): void
  markSynced(): void
  unregister(): void
}

export interface InboxSourceDef {
  id: string
  name: string
  placesFor?: PlacesForHook
  beforeStart?: BeforeStartHook
}

export interface InboxService {
  register(def: InboxSourceDef): InboxSourceHandle
}

export interface StartSessionRequest {
  task: string
  workspace?: string
  backend?: string
  model?: string
  name?: string
  worktree?: string
  startedFor?: string
}

export type StartSessionOutcome =
  | { ok: true; sessionRef: string; title: string }
  | { ok: false; why: string; retryHelps?: boolean; calledOff?: true }

export interface HighCardNotice {
  cardId: string
  source: string
  sourceName: string
  key: string
  title: string
  where: Record<string, string>
}
