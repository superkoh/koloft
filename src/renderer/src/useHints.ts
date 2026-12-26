import { useCallback, useEffect, useState } from 'react'
import { fillsOf, onIn } from './pluginUi'
import { PART_HINT } from './slots'
import {
  asksOffScreen,
  firedHints,
  rowSelector,
  selectorOf,
  type ActiveHint,
  type HintFire,
  type HintSnapshot
} from './hints'
import { hintOn, tipNumber } from '@core/hints'
import { aDialogIsOpen, onceNoDialogIsOpen } from './dialogOpen'
import { panelIsOpen, panelTabId, useStore } from './store'
import { updateSettings } from './components/settings/useSettingsUpdate'

const HINT_GAP_AFTER_DISMISS_MS = 2000

type State = ReturnType<typeof useStore.getState>

function panelShownOf(s: State): boolean {
  return panelIsOpen(s, panelTabId(s))
}

function mainHasAnsweredPanelState(s: State): boolean {
  const tab = panelTabId(s)
  return !tab || s.workbenchFetched[tab] === true
}

function snapOf(s: State): HintSnapshot {
  return {
    activeTabId: s.activeTabId,
    partsShown: s.partsShown,
    agentOpen: s.agentOpen,
    sessions: s.sessions,
    rows: s.workspaceRows
  }
}

export function useHints(): ActiveHint | null {
  const [queue, setQueue] = useState<HintFire[]>([])
  const [active, setActive] = useState<{
    id: string
    selector: string
    n: number
    of: number
  } | null>(null)
  const [readyAt, setReadyAt] = useState(0)
  const panelShown = useStore(panelShownOf)
  const sidebarHidden = useStore((s) => s.settings.sidebarHidden)

  const enqueue = useCallback((f: HintFire): void => {
    const st = useStore.getState().settings
    if (st.hintsOff || st.hintsSeen.includes(f.id)) return
    setQueue((q) => (q.some((x) => x.id === f.id) ? q : [...q, f]))
  }, [])

  useEffect(() => {
    return useStore.subscribe((s, prev) => {
      for (const f of firedHints(snapOf(prev), snapOf(s), fillsOf(PART_HINT))) enqueue(f)
    })
  }, [enqueue])

  useEffect(() => {
    if (active || queue.length === 0) return undefined
    const next = queue[0]
    let done = false
    let stopWaitingOnTheDialog: (() => void) | undefined
    const drop = (): void => {
      done = true
      setQueue((q) => q.filter((x) => x.id !== next.id))
    }
    const tryShow = (): void => {
      if (done || Date.now() < readyAt) return
      const st = useStore.getState()
      if (!hintOn(next.id, onIn(st.settings))) return drop()
      if (st.settingsOpen || st.update.open || st.welcomeActive) return
      if (aDialogIsOpen()) {
        stopWaitingOnTheDialog ??= onceNoDialogIsOpen(() => {
          stopWaitingOnTheDialog = undefined
          tryShow()
        })
        return
      }
      if (next.id === 'workbench') {
        if (!mainHasAnsweredPanelState(st)) return
        if (panelShownOf(st)) return drop()
      }
      if (next.id === 'approval') {
        const asking = st.sessions.find((x) => rowSelector(x.tabId) === next.selector)
        if (!asking || !asksOffScreen(asking, st.activeTabId)) return drop()
      }
      if (!document.querySelector(selectorOf(next, panelShownOf(st), st.settings.sidebarHidden)))
        return
      const seen = st.settings.hintsSeen
      drop()
      updateSettings({ hintsSeen: [...seen, next.id] })
      setActive({ ...next, ...tipNumber(seen, onIn(st.settings)) })
    }
    const t = setTimeout(tryShow, Math.max(0, readyAt - Date.now()))
    const off = useStore.subscribe(tryShow)
    return () => {
      clearTimeout(t)
      off()
      stopWaitingOnTheDialog?.()
    }
  }, [active, queue, readyAt])

  const onDone = useCallback((): void => {
    setReadyAt(Date.now() + HINT_GAP_AFTER_DISMISS_MS)
    setActive(null)
  }, [])

  const onOff = useCallback((): void => {
    updateSettings({ hintsOff: true })
    setQueue([])
    setActive(null)
  }, [])

  if (!active) return null
  return { ...active, selector: selectorOf(active, panelShown, sidebarHidden), onDone, onOff }
}
