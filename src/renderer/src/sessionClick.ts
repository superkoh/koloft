import type { SessionRow } from '@shared/types'
import { isRemoteKey } from '@shared/remoteKey'
import { adoptionSettled } from './adoption'
import { resumeInFlight, resumeSession, wakeTab } from './resumeFlow'
import {
  endedTabOf,
  everyWorkspaceRows,
  isOrphanRow,
  liveTabOf,
  nextAsking,
  tabOfMark
} from './sessionRows'
import { useStore } from './store'

export function offerForceCloseUnlessMainHasBoundIt(row: SessionRow): void {
  void adoptionSettled.then(() => {
    const st = useStore.getState()
    if (!isOrphanRow(row, st.sessions, st.tabs)) return
    void window.api.sessions.list().then((sessionsAheadOfTheStream) => {
      if (isOrphanRow(row, sessionsAheadOfTheStream, useStore.getState().tabs))
        useStore.getState().setOrphanConfirm(row.id)
    })
  })
}

export function visitTab(tabId: string): void {
  const st = useStore.getState()
  st.activateTab(tabId)
  const tab = st.tabs.find((t) => t.id === tabId)
  if (tab?.asleep) void wakeTab(tab)
}

export function visitAndReveal(tabId: string): void {
  visitTab(tabId)
  useStore.getState().revealTab(tabId)
}

export function visitNextAsking(): void {
  const st = useStore.getState()
  const next = nextAsking(
    st.attention,
    st.tabs.find((t) => t.id === st.activeTabId)
  )
  if (!next) return
  const tab = tabOfMark(next, st.tabs)
  if (tab?.id === st.activeTabId) return st.revealTab(tab.id)
  if (tab) return visitAndReveal(tab.id)
  for (const ws of everyWorkspaceRows(st)) {
    const row = ws.rows.find((r) => r.id === next.sessionId)
    if (row) return openSessionRow(row, ws.workspace.path)
  }
}

export function openSessionRow(row: SessionRow, wsPath: string): void {
  const st = useStore.getState()
  const ended = endedTabOf(row, st.tabs, st.sessions)
  if (ended) {
    st.activateTab(ended.id)
    return
  }
  if (row.pending) {
    st.activateTab(row.id)
    return
  }
  if (row.running) {
    if (isOrphanRow(row, st.sessions, st.tabs)) {
      // ADR-0025
      if (isRemoteKey(wsPath)) {
        void resumeSession(row)
        return
      }
      offerForceCloseUnlessMainHasBoundIt(row)
      return
    }
    const tabId = liveTabOf(row.id, st.sessions, st.tabs)
    if (tabId) visitTab(tabId)
    return
  }
  if (resumeInFlight(row.id)) {
    const t = st.tabs.find((x) => x.sessionId === row.id && x.alive)
    if (t) st.activateTab(t.id)
    return
  }
  void resumeSession(row)
}
