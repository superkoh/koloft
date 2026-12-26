// ADR-0051
import type { BackendId } from '@shared/types'
import { agentManifest } from './agent/registry'
import type { ModelAndEffort } from './assistModels'
import type { PluginAssistJob } from './plugin'
import { PLUGINS } from '@plugins/list'

const JOBS_OF_NO_PLUGIN = [
  {
    id: 'inbox-feed',
    kind: 'ranksForTheOwner'
  }
] as const satisfies readonly PluginAssistJob[]

export type InboxFeedAssistJobId = (typeof JOBS_OF_NO_PLUGIN)[number]['id']

export const ASSIST_JOBS: readonly PluginAssistJob[] = [
  ...PLUGINS.flatMap((p) => p.assistJobs ?? []),
  ...JOBS_OF_NO_PLUGIN
]

const NO_DEFAULTS: ModelAndEffort = {}

export function assistJobDefaults(job: string, backend: BackendId): ModelAndEffort {
  const kind = ASSIST_JOBS.find((j) => j.id === job)?.kind
  return kind ? agentManifest(backend).smallJobModels[kind] : NO_DEFAULTS
}
