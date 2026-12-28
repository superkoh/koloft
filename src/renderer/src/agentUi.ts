import { backendIdOf } from '@shared/sessionBackend'
import { agentManifest } from '@core/agent/registry'
import {
  START_CALLED_OFF,
  type BackendId,
  type SessionResumeResult,
  type TabKind
} from '@shared/types'

export type SessionBackend = BackendId

export function isSessionKind(kind?: TabKind | string): kind is BackendId {
  return backendIdOf(kind) !== undefined
}

// PLATFORM§6
const ELECTRON_INVOKE_ERROR_PREAMBLE = /^Error invoking remote method '[^']*': Error: /

export function ipcErrorText(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(ELECTRON_INVOKE_ERROR_PREAMBLE, '')
}

export function launchErrorMessage(e: unknown): string {
  return e instanceof Error ? ipcErrorText(e) : 'Could not start session.'
}

export function resumeFailureMessage(res: Extract<SessionResumeResult, { ok: false }>): string {
  if (res.code === 'backend') return res.message || 'Resume failed'
  if (res.code === 'called-off') return START_CALLED_OFF
  if (res.code === 'rebuild-failed' && res.reason)
    return `Could not rebuild the worktree: ${res.reason}`
  return res.code === 'cwd-missing' ? 'Folder is gone — cannot resume here' : 'Resume failed'
}

export function hasWorkbench(tab?: { kind: TabKind }): boolean {
  return !!tab && isSessionKind(tab.kind)
}

export function coversTerminalWhileResuming(kind: TabKind): boolean {
  return isSessionKind(kind) && !agentManifest(kind).flags.resumeCanWaitOnAQuestionBeforeAnySign
}
