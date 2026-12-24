import type { LaunchPermission } from '@shared/types'

export interface Permissions {
  approval: 'never' | 'on-request'
  sandbox: 'workspace-write' | 'danger-full-access'
}

// CODEX§11
export const PERMISSIONS: Record<LaunchPermission, Permissions | undefined> = {
  default: undefined,
  acceptEdits: { approval: 'on-request', sandbox: 'workspace-write' },
  bypass: { approval: 'never', sandbox: 'danger-full-access' }
}

// CODEX§11
export function permissionFlags(p: { approval?: string; sandbox?: string } = {}): string[] {
  return [...(p.approval ? ['-a', p.approval] : []), ...(p.sandbox ? ['-s', p.sandbox] : [])]
}
