import { backendIdOf } from './sessionBackend'
import type { AssistRowId, BackendId } from './types'

export type ModelSetting =
  | { at: 'task'; workspace: string; jobId: string }
  | { at: 'workspace'; workspace: string; backend: BackendId }
  | { at: 'koloft'; backend: BackendId }
  | { at: 'assist'; row: AssistRowId }

export type SettingToOpen = ModelSetting | { at: 'accounts' }

export interface LaunchNotice {
  text: string
  opens: SettingToOpen
}

export const openerLabel = (opens: SettingToOpen): string =>
  opens.at === 'accounts' ? 'Open account settings' : 'Pick again'

const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

export function cleanModelSetting(raw: unknown): ModelSetting | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const s = raw as Record<string, unknown>
  const workspace = text(s.workspace)
  const backend = backendIdOf(s.backend)
  if (s.at === 'task') {
    const jobId = text(s.jobId)
    return workspace && jobId ? { at: 'task', workspace, jobId } : undefined
  }
  if (s.at === 'workspace')
    return workspace && backend ? { at: 'workspace', workspace, backend } : undefined
  if (s.at === 'koloft') return backend ? { at: 'koloft', backend } : undefined
  const row = text(s.row)
  return s.at === 'assist' && row ? { at: 'assist', row } : undefined
}
