import type { PluginAssistJob } from '@core/plugin'

export const ASSIST_JOBS = [
  {
    id: 'title',
    kind: 'smallAndQuick'
  },
  {
    id: 'handover',
    kind: 'smallAndQuick'
  }
] as const satisfies readonly PluginAssistJob[]

export type SessionsAssistJobId = (typeof ASSIST_JOBS)[number]['id']
