import type { StoredSessionDeps } from '../../../src/agents/kit/main/storedSessions'
import { TREE_IO_ON_THIS_MAC } from '../../../src/main/sessionWorktrees'

export const STORED_SESSIONS_UNWIRED: Pick<
  StoredSessionDeps,
  | 'workspaceInstructions'
  | 'replaced'
  | 'forked'
  | 'leftWorktree'
  | 'remoteDirExists'
  | 'remoteTreeIo'
  | 'skipPermissions'
  | 'reopensInATab'
> = {
  workspaceInstructions: async () => [],
  replaced: () => {},
  forked: () => {},
  leftWorktree: async () => {},
  remoteDirExists: async () => false,
  remoteTreeIo: () => TREE_IO_ON_THIS_MAC,
  skipPermissions: () => false,
  reopensInATab: () => false
}
