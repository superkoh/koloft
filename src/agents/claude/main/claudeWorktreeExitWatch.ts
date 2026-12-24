import type { WorktreeExitWatch } from '@core/agent/sessionBackends'
import type { BackendSessionInfo, HostId } from '@shared/types'
import { finishAfterKoloftQuits, WorktreeRemovalWatch } from './claudeWorktreeExit'

export interface ClaudeWorktreeExitDeps {
  pidOf(tabId: string): number | undefined
  infoOf(tabId: string): Pick<BackendSessionInfo, 'sessionId' | 'treeRoot'> | undefined
  anotherTabWorksIn(dir: string, tabId: string): boolean
  store(): {
    leavingWorktree(sessionId: string, tabId: string): void
    leftWorktree(sessionId: string, removed: boolean): void
  } | null
}

// CC§4
export function claudeWorktreeExitWatch(
  tabId: string,
  hostOfTab: () => HostId,
  d: ClaudeWorktreeExitDeps
): WorktreeExitWatch {
  const watch = new WorktreeRemovalWatch()
  let leaving: { sessionId?: string; claudePid?: number; treeRoot?: string } | undefined
  return {
    startedRemoving(data) {
      if (!watch.started(data)) return false
      const session = d.infoOf(tabId)
      const removalOutlivesKoloftsQuit = hostOfTab() === 'ssh'
      leaving = {
        sessionId: session?.sessionId,
        ...(!removalOutlivesKoloftsQuit && {
          claudePid: d.pidOf(tabId),
          treeRoot: session?.treeRoot
        })
      }
      if (session?.sessionId) d.store()?.leavingWorktree(session.sessionId, tabId)
      return true
    },
    terminalEnded() {
      if (!leaving) return undefined
      const { sessionId } = leaving
      const claudeSaid = watch.failure()
      if (sessionId) d.store()?.leftWorktree(sessionId, !claudeSaid)
      return claudeSaid ? `Claude Code did not remove the worktree: ${claudeSaid}` : undefined
    },
    koloftQuits() {
      if (!leaving?.claudePid || !leaving.treeRoot) return
      if (d.anotherTabWorksIn(leaving.treeRoot, tabId)) return
      finishAfterKoloftQuits(leaving.claudePid, leaving.treeRoot)
    }
  }
}
