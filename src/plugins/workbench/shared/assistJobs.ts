import type { PluginAssistJob } from '@core/plugin'

export const ASSIST_JOBS = [
  {
    id: 'docs',
    kind: 'smallAndQuick'
  }
] as const satisfies readonly PluginAssistJob[]

export type WorkbenchAssistJobId = (typeof ASSIST_JOBS)[number]['id']
