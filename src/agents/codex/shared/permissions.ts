import type { LaunchPermission } from '@shared/types'

export interface Permissions {
  approval: 'never' | 'on-request'
  sandbox: 'read-only' | 'workspace-write' | 'danger-full-access'
}

// CODEX§11
export const PERMISSIONS: Record<LaunchPermission, Permissions | undefined> = {
  default: undefined,
  acceptEdits: { approval: 'on-request', sandbox: 'workspace-write' },
  bypass: { approval: 'never', sandbox: 'danger-full-access' }
}

// CODEX§11
export function permissionFlags(p: Partial<Permissions> = {}): string[] {
  return [...(p.approval ? ['-a', p.approval] : []), ...(p.sandbox ? ['-s', p.sandbox] : [])]
}
