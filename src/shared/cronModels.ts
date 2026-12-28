import type { NamedModel } from '@core/agent/manifest'
import { agentManifest, ofEachAgent } from '@core/agent/registry'
import type { BackendId, CronEffort } from './types'

export type { NamedModel }

export const NAMED_MODELS: Record<BackendId, NamedModel[]> = ofEachAgent((id) => [
  ...agentManifest(id).namedModels
])

export function namedModel(backend: BackendId, id: string | undefined): NamedModel | undefined {
  return NAMED_MODELS[backend].find((m) => m.id === id)
}

export function effortsFor(backend: BackendId, model: string | undefined): readonly CronEffort[] {
  return agentManifest(backend).pureFunctions.effortsAModelTakes(model)
}
