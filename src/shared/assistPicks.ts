import {
  type AccountMeta,
  type AssistPick,
  type AssistSetting,
  type BackendId,
  type SessionMethods
} from './types'
import { ACCOUNT_KINDS_OF, usableAccounts } from './accountUsage'
import { cleanOwnPick } from './sessionPicks'
import { backendIdOf, SESSION_BACKENDS } from './sessionBackend'
import { isRecord } from './workbenchState'

export interface AssistInputs {
  assist: AssistSetting
  sessionMethods: SessionMethods
  accounts: readonly Pick<AccountMeta, 'kind' | 'enabled' | 'status' | 'addedAt'>[]
}

function backendOfAccount(a: Pick<AccountMeta, 'kind'>): BackendId {
  return SESSION_BACKENDS.find((b) => ACCOUNT_KINDS_OF[b].includes(a.kind))!
}

let lastByAge:
  { accounts: AssistInputs['accounts']; methods: SessionMethods; order: BackendId[] } | undefined

export function backendsByAccountAge(
  s: Pick<AssistInputs, 'accounts' | 'sessionMethods'>
): BackendId[] {
  if (lastByAge?.accounts === s.accounts && lastByAge.methods === s.sessionMethods)
    return lastByAge.order
  const order = sortedByAccountAge(s)
  lastByAge = { accounts: s.accounts, methods: s.sessionMethods, order }
  return order
}

function sortedByAccountAge(s: Pick<AssistInputs, 'accounts' | 'sessionMethods'>): BackendId[] {
  const usable = usableAccounts(
    s.accounts,
    SESSION_BACKENDS.flatMap((b) => ACCOUNT_KINDS_OF[b])
  )
  const oldestFirst = usable
    .map((a, at) => ({ a, at }))
    .sort((x, y) => x.a.addedAt - y.a.addedAt || x.at - y.at)
  return [...new Set(oldestFirst.map(({ a }) => backendOfAccount(a)))].filter(
    (b) => s.sessionMethods.enabled[b]
  )
}

export const butlerBackendOnItsOwn = (s: Omit<AssistInputs, 'assist'>): BackendId =>
  backendsByAccountAge(s)[0] ?? s.sessionMethods.defaultBackend

export function butlerBackend(s: AssistInputs): BackendId {
  const own = s.assist.butler?.backend
  if (own) return s.sessionMethods.enabled[own] ? own : s.sessionMethods.defaultBackend
  return butlerBackendOnItsOwn(s)
}

export function butlerBackends(s: AssistInputs): BackendId[] {
  return [...new Set([butlerBackend(s), ...backendsByAccountAge(s), ...SESSION_BACKENDS])]
}

export function butlerPickOn(
  backend: BackendId,
  s: Pick<AssistInputs, 'assist'>
): AssistPick | undefined {
  const own = s.assist.butler
  return own?.backend === backend ? own : undefined
}

export const butlerOwnPick = (s: AssistInputs): AssistPick | undefined =>
  butlerPickOn(butlerBackend(s), s)

export function withButlerPick(pick: AssistPick | undefined): AssistSetting {
  const butler = cleanPick(pick)
  return butler ? { butler } : {}
}

function cleanPick(raw: unknown): AssistPick | undefined {
  if (!isRecord(raw)) return undefined
  const on = backendIdOf(raw.backend)
  return on ? { backend: on, ...cleanOwnPick(raw) } : undefined
}

export function sanitizeAssist(raw: unknown): AssistSetting {
  if (!isRecord(raw)) return {}
  const runsOnBefore = backendIdOf(raw.backend)
  const rowBefore = isRecord(raw.rows) ? cleanPick(raw.rows.butler) : undefined
  return withButlerPick(
    cleanPick(raw.butler) ?? rowBefore ?? (runsOnBefore && { backend: runsOnBefore })
  )
}
