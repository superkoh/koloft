import type { AssistRowId, CronEffort } from '@shared/types'

export interface ModelAndEffort {
  model?: string
  effort?: CronEffort
}

export interface AssistJob<Id extends AssistRowId = AssistRowId> {
  row: Id
  system: string
  prompt: string
  noTools?: true
  eachAgentAnswersWithinMs?: number
  signal?: AbortSignal
}

export const WORDS_NOT_PROBED = /(?!)/

export const withSystemFirst = (job: AssistJob): string => `${job.system}\n\n${job.prompt}`

export type Assist<Id extends AssistRowId = AssistRowId> = (
  job: AssistJob<Id>
) => Promise<string | null>
