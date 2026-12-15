import type { AssistRowId, BackendId, CronEffort } from '@shared/types'
import { agentManifest, ofEachAgent } from './agent/registry'

export interface ModelAndEffort {
  model?: string
  effort?: CronEffort
}

export interface AssistJob<Id extends AssistRowId = AssistRowId> {
  row: Id
  system: string
  prompt: string
  signal?: AbortSignal
}

export const WORDS_NOT_PROBED = /(?!)/

export const withSystemFirst = (job: AssistJob): string => `${job.system}\n\n${job.prompt}`

export type Assist<Id extends AssistRowId = AssistRowId> = (
  job: AssistJob<Id>
) => Promise<string | null>

export const EVERY_ACCOUNT_TAKES: Record<BackendId, ModelAndEffort> = ofEachAgent((id) => {
  const model = agentManifest(id).modelEveryAccountTakes
  return model ? { model } : {}
})
