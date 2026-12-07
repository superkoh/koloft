import type { BackendSessionInfo, PreviewItem } from '@shared/types'

export interface ClaudeSessionInfo extends BackendSessionInfo {
  jsonlPath: string | null
  files: PreviewItem[]
}
