import type {
  BackendAvailability,
  BackendId,
  HostId,
  SessionInfo,
  SessionMethods,
  SessionSource
} from './types'
import { hostOf } from './remoteKey'
import { settingsPaneName } from './settingsPanes'
import {
  AGENT_IDS,
  AGENT_OF_UNNAMED_OLD_DATA,
  AGENT_PICKED_ON_FIRST_OPEN,
  agentManifest,
  ofEachAgent
} from '@core/agent/registry'

// ADR-0054
export const SESSION_BACKENDS: BackendId[] = [...AGENT_IDS]

export const BACKEND_LABEL = ofEachAgent((b) => agentManifest(b).name)

export const BACKEND_PRODUCT = ofEachAgent((b) => agentManifest(b).productName)

export const inWords = (items: readonly string[], joiner: 'or' | 'and'): string =>
  items.length < 2
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} ${joiner} ${items[items.length - 1]}`

export const kindsOf = (backends: BackendId[], joiner: 'or' | 'and'): string =>
  inWords(
    backends.map((b) => BACKEND_LABEL[b]),
    joiner
  )

export const whenAny = (named: string, say: (named: string) => string): string =>
  named ? say(named) : ''

export const SKILL_PREFIX = ofEachAgent((b) => agentManifest(b).skillPrefix)

export function turnedOffLead(backend: BackendId): string {
  return `${BACKEND_LABEL[backend]} is turned off in `
}

export function turnedOffLine(backend: BackendId): string {
  return turnedOffLead(backend) + settingsPaneName('sessions')
}

export function notLoadedLine(backend: BackendId): string {
  return `${BACKEND_LABEL[backend]} session data could not be loaded; see ${settingsPaneName('sessions')}.`
}

export function backendsFrom(preferred: BackendId): BackendId[] {
  return [preferred, ...SESSION_BACKENDS.filter((b) => b !== preferred)]
}

export function productList(backends: readonly BackendId[], joiner: 'or' | 'and'): string {
  return inWords(
    backends.map((b) => BACKEND_PRODUCT[b]),
    joiner
  )
}

export function shortProductList(backends: readonly BackendId[], joiner: 'or' | 'and'): string {
  return inWords(
    backends.map((b) => agentManifest(b).shortProductName),
    joiner
  )
}

export function whoseTabCanAskForASignIn(): string {
  return shortProductList(
    SESSION_BACKENDS.filter(
      (b) => !agentManifest(b).flags.itsTabOnAnotherMachineOpensOnlyOnceItsSettingsThereAreRead
    ),
    'or'
  )
}

export const signInFirstNotice = (machine: string): string =>
  `Sign in to ${machine} first: start a new ${whoseTabCanAskForASignIn()} session there, sign in in its tab, then open this one again.`

export function statusUnavailable(session?: Pick<SessionInfo, 'details'>): boolean {
  return session?.details?.observation === 'degraded'
}

export function backendIdOf(value: unknown): BackendId | undefined {
  return SESSION_BACKENDS.find((b) => b === value)
}

export function normalizeSessionMethods(raw: unknown): SessionMethods {
  const value = raw && typeof raw === 'object' ? (raw as Partial<SessionMethods>) : {}
  const enabled = ofEachAgent((b) => value.enabled?.[b] !== false)
  if (!SESSION_BACKENDS.some((b) => enabled[b])) enabled[AGENT_PICKED_ON_FIRST_OPEN] = true
  const picked = backendIdOf(value.defaultBackend)
  return {
    enabled,
    defaultBackend: picked && enabled[picked] ? picked : SESSION_BACKENDS.find((b) => enabled[b])!
  }
}

export function lastOneOn(methods: SessionMethods, backend: BackendId): boolean {
  return SESSION_BACKENDS.every((b) => b === backend || !methods.enabled[b])
}

export function backendAvailable(list: BackendAvailability[], id: BackendId): boolean {
  return list.some((b) => b.id === id && b.available)
}

export function shownAsInstalled(list: BackendAvailability[] | null, id: BackendId): boolean {
  return list ? backendAvailable(list, id) : id === AGENT_PICKED_ON_FIRST_OPEN
}

export function aMessageDuringATurnWaitsForItsOwnTurn(backend: BackendId): boolean {
  return agentManifest(backend).flags.aMessageSentDuringATurnWaitsForATurnOfItsOwn
}

export function talksWithItsOwnTool(backend: BackendId): boolean {
  return agentManifest(backend).flags.sessionsOfItsKindOnOneMachineTalkWithTheirOwnTool
}

export function conversationAtFirstPrompt(backend: BackendId): boolean {
  return agentManifest(backend).flags.conversationStartsAtFirstPrompt
}

export function pasteKeepsItsLastLineFeeds(backend: BackendId): boolean {
  return agentManifest(backend).flags.pasteKeepsItsLastLineFeeds
}

export function sourceOf(backendId: BackendId, workspacePath: string): SessionSource {
  return { backendId, host: hostOf(workspacePath) }
}

export interface SessionIdentity {
  backendId: BackendId
  sourceId: string
  nativeSessionId: string
}

export function sessionKey(ref: SessionIdentity): string {
  return [ref.backendId, ref.sourceId, ref.nativeSessionId].map(encodeURIComponent).join(':')
}

export function identityOf(key: string): SessionIdentity | undefined {
  const parts = key.split(':')
  const named = backendIdOf(parts[0])
  if (parts.length > 1) {
    return named && parts.length === 3
      ? {
          backendId: named,
          sourceId: decodeURIComponent(parts[1]),
          nativeSessionId: decodeURIComponent(parts[2])
        }
      : undefined
  }
  return (
    AGENT_OF_UNNAMED_OLD_DATA && {
      backendId: AGENT_OF_UNNAMED_OLD_DATA,
      sourceId: 'local',
      nativeSessionId: key
    }
  )
}

export function keyOfLocalSession(backendId: BackendId, nativeSessionId: string): string {
  return backendId === AGENT_OF_UNNAMED_OLD_DATA
    ? nativeSessionId
    : sessionKey({ backendId, sourceId: 'local', nativeSessionId })
}

export function agentSessionId(key: string): string {
  return identityOf(key)?.nativeSessionId ?? key
}

export function ownedByTheOwnerOfUnnamedOldData(key: string): boolean {
  const owner = identityOf(key)?.backendId
  return owner !== undefined && owner === AGENT_OF_UNNAMED_OLD_DATA
}

export function runsItsProgramOnThisMac(backend: BackendId, host: HostId): boolean {
  return (
    host === 'local' ||
    agentManifest(backend).flags.itsSessionOnAnotherMachineRunsItsProgramOnThisMacToo
  )
}

export function listedBackends(
  methods: SessionMethods,
  installed: ((backend: BackendId) => boolean) | null,
  hasAnAccount: (backend: BackendId) => boolean
): BackendId[] {
  const listed = installed
    ? SESSION_BACKENDS.filter((b) => methods.enabled[b] && (installed(b) || hasAnAccount(b)))
    : []
  return listed.length ? listed : [methods.defaultBackend]
}

export interface LaunchMenu {
  listed: BackendId[]
  named: BackendId[] | null
  sole: BackendId
  unavailable: BackendId[]
}

export function launchMenus(
  methods: SessionMethods,
  installed: ((backend: BackendId) => boolean) | null,
  hasAnAccount: (backend: BackendId) => boolean
): Record<HostId, LaunchMenu> {
  const listed = listedBackends(methods, installed, hasAnAccount)
  const on = (host: HostId): LaunchMenu => {
    const unavailable = installed
      ? listed.filter((b) => !installed(b) && runsItsProgramOnThisMac(b, host) && hasAnAccount(b))
      : []
    const sole = effectiveBackend(methods, new Set(listed.filter((b) => !unavailable.includes(b))))
    return {
      listed,
      named:
        listed.length < 2 || !listed.includes(sole)
          ? null
          : [
              sole,
              ...backendsFrom(methods.defaultBackend).filter(
                (b) => b !== sole && listed.includes(b)
              )
            ],
      sole,
      unavailable
    }
  }
  return { local: on('local'), ssh: on('ssh') }
}

export function effectiveBackend(
  methods: SessionMethods,
  available: ReadonlySet<BackendId>
): BackendId {
  const usable = SESSION_BACKENDS.filter((b) => methods.enabled[b] && available.has(b))
  if (usable.includes(methods.defaultBackend)) return methods.defaultBackend
  return usable[0] ?? methods.defaultBackend
}
