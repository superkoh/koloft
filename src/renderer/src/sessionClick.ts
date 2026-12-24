import type { SessionRow } from '@shared/types'
import { isRemoteKey } from '@shared/remoteKey'
import { adoptionSettled } from './adoption'
import { resumeInFlight, resumeSession, wakeTab, type ResumeTarget } from './resumeFlow'
import {
  askingInTurnAfter,
  endedTabOf,
  everyWorkspaceRows,
  isOrphanRow,
  liveTabOf,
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

async function resumeUnlessItStaysOpen(row: SessionRow): Promise<void> {
  const st = useStore.getState()
  st.setResumeLaunch({ id: row.id, title: row.title })
  if (!(await window.api.sessions.staysOpenInATab(row.id))) return resumeSession(row)
  if (useStore.getState().resumeLaunch?.id === row.id) st.setResumeLaunch(null)
  offerForceCloseUnlessMainHasBoundIt(row)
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
  const activeTab = st.tabs.find((t) => t.id === st.activeTabId)
  for (const mark of askingInTurnAfter(st.attention, activeTab)) {
    const tab = tabOfMark(mark, st.tabs)
    if (tab?.id === st.activeTabId) return st.revealTab(tab.id)
    if (tab) return visitAndReveal(tab.id)
    if (mark.sessionId && openRowOfSession(mark.sessionId)) return
  }
}

export function openRowOfSession(sessionId: string): boolean {
  for (const ws of everyWorkspaceRows(useStore.getState())) {
    const row = ws.rows.find((r) => r.id === sessionId)
    if (!row) continue
    openSessionRow(row, ws.workspace.path)
    return true
  }
  return false
}

export function openSessionById(target: Pick<ResumeTarget, 'id' | 'backendId' | 'title'>): void {
  if (!openRowOfSession(target.id)) void resumeSession({ ...target, restore: true })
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
      void resumeUnlessItStaysOpen(row)
      return
    }
    const tabId = liveTabOf(row.id, st.sessions, st.tabs)
    if (tabId) visitTab(tabId)
    return
  }
  const opening = st.tabs.find((t) => t.sessionId === row.id && (t.alive || t.respawning))
  if (opening) st.activateTab(opening.id)
  else if (!resumeInFlight(row.id)) void resumeSession(row)
}
