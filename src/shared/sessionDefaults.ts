import type { BackendId, OwnPick, SessionDefaults, Settings } from './types'
import { SESSION_BACKENDS } from './sessionBackend'
import { agentManifest } from '@core/agent/registry'
import { NAMED_MODELS, type NamedModel } from './cronModels'
import { cleanOwnPick, familyNamesOf, listsModels, ownPickOf } from './sessionPicks'
import { isRecord } from './workbenchState'
import { cleanVersions } from '@core/ownerInstructions'

export const NO_DEFAULTS: SessionDefaults = { picks: {} }

export const capitalized = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1)

export function ownPickModels(backend: BackendId): NamedModel[] {
  if (!listsModels(backend)) return NAMED_MODELS[backend]
  return familyNamesOf(backend).map((family) => ({ id: family, label: capitalized(family) }))
}

export function sanitizeDefaults(raw: unknown): SessionDefaults | undefined {
  if (!isRecord(raw)) return undefined
  const picksIn = isRecord(raw.picks) ? raw.picks : {}
  const picks = Object.fromEntries(
    SESSION_BACKENDS.flatMap((b) => {
      const pick = cleanOwnPick(picksIn[b])
      return pick ? [[b, pick]] : []
    })
  )
  const rules = typeof raw.rules === 'string' ? raw.rules.trim() : ''
  const instructions = cleanVersions(raw.instructions)
  const leavesOut = raw.leavesOutEveryWorkspace === true
  if (!rules && Object.keys(picks).length === 0 && !instructions.length && !leavesOut)
    return undefined
  return {
    picks,
    ...(rules && { rules }),
    ...(instructions.length && { instructions }),
    ...(leavesOut && { leavesOutEveryWorkspace: true as const })
  }
}

export function sanitizeKoloftPicks(raw: unknown): Settings['koloftPicks'] {
  if (!isRecord(raw)) return {}
  return Object.fromEntries(
    SESSION_BACKENDS.flatMap((b) => {
      const pick = cleanOwnPick(raw[b])
      return pick ? [[b, pick]] : []
    })
  )
}

export const KOLOFT_PICKS_AN_UPGRADE_STARTS_WITH: Settings['koloftPicks'] = Object.fromEntries(
  SESSION_BACKENDS.flatMap((b) => {
    const pick = agentManifest(b).pickEveryAccountRunsBelowItsCostlierOwnDefault
    return pick ? [[b, { ...pick }]] : []
  })
)

export function sanitizeSessionDefaults(raw: unknown): Record<string, SessionDefaults> {
  if (!isRecord(raw)) return {}
  return Object.fromEntries(
    Object.entries(raw).flatMap(([key, value]) => {
      const kept = sanitizeDefaults(value)
      return kept ? [[key, kept]] : []
    })
  )
}

export const takesOwnDefaults = (launch: {
  model?: string
  effort?: string
  resumeSessionId?: string
}): boolean => !launch.resumeSessionId && !launch.model && !launch.effort

export const pickByLayers = (layers: readonly (OwnPick | undefined)[]): OwnPick | undefined =>
  ownPickOf(layers.find((l) => l?.model)?.model, layers.find((l) => l?.effort)?.effort)
