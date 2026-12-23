import { nonEmptyString } from '@core/unknownValue'
import { backendIdOf } from './sessionBackend'
import { isRecord } from './workbenchState'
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

export interface Notice {
  text: string
  opens?: SettingToOpen | { at: 'login-items' }
}

export function openerLabel({ at }: NonNullable<Notice['opens']>): string {
  if (at === 'login-items') return 'Open System Settings'
  return at === 'accounts' ? 'Open account settings' : 'Pick again'
}

export function cleanModelSetting(s: unknown): ModelSetting | undefined {
  if (!isRecord(s)) return undefined
  const workspace = nonEmptyString(s.workspace)
  const backend = backendIdOf(s.backend)
  if (s.at === 'task') {
    const jobId = nonEmptyString(s.jobId)
    return workspace && jobId ? { at: 'task', workspace, jobId } : undefined
  }
  if (s.at === 'workspace')
    return workspace && backend ? { at: 'workspace', workspace, backend } : undefined
  if (s.at === 'koloft') return backend ? { at: 'koloft', backend } : undefined
  const row = nonEmptyString(s.row)
  return s.at === 'assist' && row ? { at: 'assist', row } : undefined
}
