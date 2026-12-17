import { useStore } from '@renderer/store'
import { isButlerTab, isButlersWorkspace } from './butlerTabs'
import { useButler } from './state'

export function useButlerShowsGlobalNote(tabId: string | null, rowId: string | null): boolean {
  const openedTab = useButler((s) => s.openedTab)
  return useStore(
    (s) =>
      !!tabId &&
      (isButlerTab(s.sessions, openedTab, tabId) ||
        s.claimedWorkspaces.some(
          (w) => isButlersWorkspace(w) && w.rows.some((r) => r.id === rowId)
        ))
  )
}
