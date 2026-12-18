import { agentManifest } from '@core/agent/registry'
import { CRON_EFFORTS, isCronEffort, type BackendId, type CronEffort, type OwnPick } from './types'
import { BACKEND_LABEL, SESSION_BACKENDS } from './sessionBackend'
import { namedModel } from './cronModels'
import { isValidModelName } from './cronNames'
import { shortModelName, type ListedModel } from './modelNames'
import { isRecord } from './workbenchState'

export type { ListedModel }

const familyNamesOf = (backend: BackendId): string[] =>
  agentManifest(backend).namedModels.map((m) => shortModelName(backend, m.id))

const namesAModelOf = (backend: BackendId, model: string): boolean =>
  !!namedModel(backend, model) || familyNamesOf(backend).includes(model)

export function anotherAgentsModel(backend: BackendId, model: string | undefined): string | null {
  if (!model || namesAModelOf(backend, model)) return null
  const owner = SESSION_BACKENDS.find((b) => b !== backend && namesAModelOf(b, model))
  return owner ? `${model} is one of ${BACKEND_LABEL[owner]}'s models` : null
}

export const knownEfforts = (values: unknown[]): CronEffort[] =>
  CRON_EFFORTS.filter((e) => values.includes(e))

export const ownPickOf = (model?: string, effort?: CronEffort): OwnPick | undefined =>
  model || effort ? { ...(model && { model }), ...(effort && { effort }) } : undefined

export function cleanOwnPick(raw: unknown): OwnPick | undefined {
  if (!isRecord(raw)) return undefined
  return ownPickOf(
    typeof raw.model === 'string' && isValidModelName(raw.model) ? raw.model : undefined,
    isCronEffort(raw.effort) ? raw.effort : undefined
  )
}

export const listsModels = (backend: BackendId): boolean =>
  agentManifest(backend).flags.listsTheModelsAnAccountCanRun
