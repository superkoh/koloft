import { NewSessionDialog } from './components/NewSessionDialog'
import { SessionBackendIcon } from './components/SessionBackendIcon'
import type { AgentChoice } from './agentChoice'
import { A_WEB_PAGE } from './popupPage'
import { UNAVAILABLE, type SessionLaunchOptions } from './components/SessionLaunchButtons'
import { WelcomeLaunch } from './components/WelcomeLaunch'
import { backendAvailable, BACKEND_LABEL, launchMenus } from '@shared/sessionBackend'
import { hasAnAccountOf } from '@shared/accountUsage'
import { ofEachAgent } from '@core/agent/registry'
import {
  coversTerminalWhileResuming,
  hasWorkbench,
  ipcErrorText,
  isSessionKind,
  launchErrorMessage,
  type SessionBackend
} from './agentUi'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type MouseEvent
} from 'react'
import { createPortal } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import {
  IconAddProject,
  IconAskWhatIsNext,
  IconChevronRight,
  IconClose,
  IconKeepAwake,
  IconNotifications,
  IconOpenedPage,
  IconSettings,
  IconSidebarLeft,
  IconSidebarRight,
  IconUpdate
} from './icons'
import type {
  BrowserAuthChallenge,
  BrowserCdpOp,
  BrowserDialogAnswer,
  BrowserJsDialog,
  ExtensionPermissionRequest,
  HostId,
  SessionRow,
  SessionSearchHit,
  WorkspaceRows
} from '@shared/types'
import { SIDEBAR_MIN, START_CALLED_OFF, endedRowNote, sessionsAskingTheOwner } from '@shared/types'
import { openerLabel } from '@shared/pickAgain'
import {
  useStore,
  openInterceptedFile,
  workbenchOwnerLive,
  consumeRestartExit,
  endedTabCanStartAgain,
  endedTabsNotice,
  endedTabsStillToTell,
  keptTabsToClose,
  launchAndAddTab,
  launchToStartAgain,
  conversationTabFor,
  tabForSession,
  consumeRestoreExit,
  tabEvictedNotice,
  panelTabId,
  panelIsOpen,
  noteWakingOutput,
  notePromptBeforeBind,
  tabAsItsAgent,
  tabEverBound,
  tabOnScreen,
  welcomeWorkbenchKey,
  workbenchStoreKey
} from './store'
import { isWorkspaceWorkbenchKey } from '@shared/workbenchState'
import { WORKBENCH_PANE_MIN } from './auxSurface'
import {
  clampNotesHeight,
  currentWorkspace,
  rowIdOfTab,
  workspaceOfTab,
  DOCK_GUTTER_PX,
  everyWorkspaceRows,
  liveTabOf,
  notesHeightFromDrag,
  paneWidthFromDrag,
  PREVIEW_CARD_WIDTH_PX,
  previewCardFits,
  relTime,
  rowLookups,
  selectionRoot,
  sessionsNeedYou,
  welcomeQuietLine,
  welcomeTarget
} from './sessionRows'
import { beginLayoutDrag, endLayoutDrag } from './resizeGate'
import { EndedBar } from './components/EndedBar'
import { HOW_TO_START_AGAIN, unexpectedExitWanted, whyItEnded } from './closeSession'
import {
  koloftScreenLine,
  lastLinesOnceWritten,
  markProgramEnded,
  writeOnScreen
} from './terminalScreens'
import { requestCloseSession, requestCloseTab } from './closeFlow'
import {
  allDirty,
  askAboutLeftEdits,
  discardAll,
  flushNotes,
  labelPaths,
  saveAll,
  subscribeDirtyTabs,
  subscribeMenuFlags
} from './unsavedGuard'
import { browserOpenTargetSession, overlayPresentation } from './browserOpenTarget'

const FIXED_VIEWPORT_FOR_OFFSCREEN_DRIVEN_PAGE = { width: 1000, height: 700 }
const LAST_SCREEN_LINES_LOGGED = 20
import {
  rearmResume,
  releaseResume,
  resumeSession,
  RESTORE_FAILED_NOTICE,
  wakeTab
} from './resumeFlow'
import { openSessionRow, visitAndReveal, visitNextAsking, visitTab } from './sessionClick'
import { adoptionIsSettled, adoptionSettled, markAdoptionSettled, preAdoptExits } from './adoption'
import { CloseSessionDialog, FullCloseDialog, QuitDialog } from './components/CloseSessionDialog'
import { useOverTerminal, useWatchOwnerAsks } from './ownerAsks'
import {
  instructionAskOf,
  InstructionsAskDialog,
  WorkspaceProjectSettingsDialog
} from './components/InstructionsChange'
import { startAgainWithTheAnswer } from './projectSettings'
import { noSettingsToAskAbout } from '@plugins/sessions/shared/projectSettingsAsk'
import type { ProjectSettingsAskView } from '@plugins/sessions/shared/projectSettingsAsk'
import { fillsOf, fillsOfOnOrOff, OpenCentrePage, PartsAt, useShowsGlobalNote } from './pluginUi'
import {
  PALETTE_HAND_OFF,
  PALETTE_ROUTE,
  PALETTE_RUN,
  STARTED_BEFORE_EXIT,
  WINDOW_FEED
} from './slots'
import { SkipAsksDialog } from './components/SkipAsksDialog'
import { UnsavedDialog } from './components/UnsavedDialog'
import { ResumeDialog } from './components/ResumeDialog'
import { basename } from '@shared/preview'
import { relocatedNotice } from './relocatedNotice'
import { NOTES_TAB, notesOwner } from '@shared/cwdKey'
import { saveTab } from './editRegistry'
import { commandTarget } from '@shared/shortcutDispatch'
import { TerminalView } from './components/TerminalView'
import { repairAllWebgl } from './webglRepair'
import { WorkspaceSidebar } from './components/WorkspaceSidebar'
import { NotesIsland } from './components/NotesIsland'
import { someAccountCanRunAssist } from './assistInputs'
import { fastForwards, pickerRows, pullable, skipPicker, type PickerMode } from './workspacePicker'
import { RestoreDialog } from './components/RestoreDialog'
import { PastSessions } from './components/PastSessions'
import { SessionDefaultsDialog } from './components/SessionDefaultsDialog'
import { WorkspaceConnectorsDialog } from './components/WorkspaceConnectorsPicker'
import type { ConnectorSetupMeta } from '@core/connector'
import { RemoteWorkspaceDialog } from './components/RemoteWorkspaceDialog'
import { hostOf, isRemoteKey } from '@shared/remoteKey'
import { WorkbenchPane } from './components/WorkbenchPane'
import { WorkbenchPreview } from './components/WorkbenchPreview'
import type { WorkbenchCommandSignal } from './components/workbenchCommands'
import { ExtensionConfirm } from './components/ExtensionConfirm'
import { tabLabel, type WorkbenchTab, type WorkbenchTabSet } from './components/workbenchTabs'
import { SettingsModal } from './components/settings/SettingsModal'
import {
  loginClearDelay,
  progressOfTheOpenBox,
  savedClearDue
} from './components/settings/loginFlow'
import { TopbarUsage } from './components/TopbarUsage'
import { WorldClock } from './components/WorldClock'
import { useDismissOnOutside } from './components/menuPlace'
import { UpdateModal } from './components/UpdateModal'
import { useToolsChanged } from './useInstalledBackends'
import { Welcome } from './components/Welcome'
import { aDialogIsOpen } from './dialogOpen'
import { BrowserOverlay, closeTopOverlay } from './components/BrowserOverlay'
import { BrowserModal } from './components/BrowserModal'
import { Hint } from './components/Hint'
import { useHints } from './useHints'
import { updateSettings } from './components/settings/useSettingsUpdate'
import { CommandPalette, type PaletteRouted } from './components/CommandPalette'
import { NewProjectDialog, type ProjectSeed } from './components/NewProjectDialog'
import type { PendingStart, TypedStart } from './newSession'
import { pendingOptions, projectOptions, projectParentKey } from './aiStart'
import type { PaletteAction } from './palette'
import { tellPicturesNotSent } from './picturesNotSent'
import {
  PALETTE_FEATURES,
  type CorePaletteAction,
  type PaletteFeature
} from '@shared/paletteFeatures'
import { GLOBAL_SCOPE } from '@shared/scope'

const RECENT_MAX = 3
const CENTER_TERMINAL_MAX_COLS = 140

const NO_WORKSPACE_NOTICE = 'No workspace yet — add one first (⇧⌘O)'
const NO_GIT_NOTICE = 'no git repository among your workspaces — no worktrees here'

function caretInShell(): boolean {
  return !!document.activeElement?.closest('.xterm')
}

function focusedWorkbench(): HTMLElement | null {
  return (document.activeElement?.closest('.wb-panel[data-surface]') as HTMLElement | null) ?? null
}

const NOTES_ISLAND = '.isl-notes'
const ADD_WORKSPACE_MENU = 'add-workspace'

function caretInNote(): boolean {
  return !!document.activeElement?.matches(`${NOTES_ISLAND} .ed-area`)
}

// PLATFORM§10
let windowFocused = true
function guestHasCaret(): boolean {
  return windowFocused && !!document.activeElement?.matches(A_WEB_PAGE)
}

function panelActionTab(): string | undefined {
  const st = useStore.getState()
  const id = panelTabId(st)
  if (!id) return undefined
  const tab = st.tabs.find((t) => t.id === id)
  if (tab?.resuming) return undefined
  return workbenchStoreKey(st, id) ? id : undefined
}

function terminalActionTab(): string | undefined {
  const id = panelActionTab()
  if (!id) return undefined
  const st = useStore.getState()
  return st.sessions.some((s) => s.tabId === id && s.alive && s.sessionId) ? id : undefined
}

function activeTabIsWeb(): boolean {
  const st = useStore.getState()
  const tabId = panelTabId(st)
  if (!tabId) return false
  if (!panelIsOpen(st, tabId)) return false
  if (
    !isWorkspaceWorkbenchKey(tabId) &&
    !st.sessions.some((s) => s.tabId === tabId && s.sessionId && s.alive)
  )
    return false
  const set = st.workbench[tabId]
  if (!set) return false
  return set.tabs.find((t) => t.id === set.activeId)?.kind === 'web'
}

function ResumingMask({
  title,
  label = 'Resuming session…',
  late = false
}: {
  title: string
  label?: string
  late?: boolean
}): JSX.Element {
  return (
    <div className={'empty' + (late ? ' late' : '')}>
      <div>{label}</div>
      <div className="quiet">{title}</div>
    </div>
  )
}

export default function App(): JSX.Element {
  const tabs = useStore((s) => s.tabs)
  const activeTabId = useStore((s) => s.activeTabId)
  const resumeLaunch = useStore((s) => s.resumeLaunch)
  // PLATFORM§21
  const [switchFrom, setSwitchFrom] = useState(activeTabId)
  const [switchGen, setSwitchGen] = useState(0)
  if (switchFrom !== activeTabId) {
    setSwitchFrom(activeTabId)
    setSwitchGen((g) => g + 1)
  }
  const [shown, setShown] = useState({ id: activeTabId, gen: 0 })
  const [paintedGen, setPaintedGen] = useState(0)
  const [workbenchReadGen, setWorkbenchReadGen] = useState(0)
  const wokeInPlace = !!shown.id && tabs.some((t) => t.id === activeTabId && t.ghost === shown.id)
  useEffect(() => {
    if (shown.gen === switchGen) return
    if (shown.id === activeTabId || wokeInPlace) {
      setShown({ id: activeTabId, gen: switchGen })
      setPaintedGen(switchGen)
      return
    }
    let inner = 0
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => setShown({ id: activeTabId, gen: switchGen }))
    })
    return () => {
      cancelAnimationFrame(outer)
      cancelAnimationFrame(inner)
    }
  }, [activeTabId, switchGen, shown.gen, wokeInPlace])
  const switchLanded = shown.gen === switchGen
  const switching =
    activeTabId !== null && !wokeInPlace && (!switchLanded || paintedGen !== switchGen)
  const workbenchWidth = useStore((s) => s.workbenchWidth)
  const workbenchWidths = useStore((s) => s.workbenchWidths)
  const workbench = useStore((s) => s.workbench)
  const workbenchOpen = useStore((s) => s.workbenchOpen)
  const workbenchFull = useStore((s) => s.workbenchFull)
  const sidebarWidth = useStore((s) => s.sidebarWidth)
  const workspaceRows = useStore((s) => s.workspaceRows)
  const toast = useStore((s) => s.toast)
  const toastReveal = useStore((s) => s.toastReveal)
  const notice = useStore((s) => s.notice)
  const noticeOpens = notice?.opens
  const endedNotice = useStore(endedTabsNotice)
  const onScreen = useStore(tabOnScreen)
  const shownNotice = notice
    ? {
        text: notice.text,
        button: noticeOpens && {
          label: openerLabel(noticeOpens),
          press: () => useStore.getState().openModelSetting(noticeOpens)
        },
        close: () => useStore.getState().dismissNotice()
      }
    : endedNotice && {
        text: endedNotice,
        button: {
          label: 'Show',
          press: () => {
            visitAndReveal(endedTabsStillToTell(useStore.getState()).find((e) => !e.seen)!.id)
            useStore.getState().setWorkbenchFull(false)
          }
        },
        close: () => useStore.getState().dismissEndedTabs()
      }
  const defaultsOf = useStore((s) => s.sessionDefaultsOf)
  const overlay = useStore((s) => s.overlay)
  const showOverlay = useStore((s) => s.showOverlay)
  const closeOverlay = useStore((s) => s.closeOverlay)
  const cdpAttached = useStore((s) => s.cdpAttached)
  const showToast = useStore((s) => s.showToast)
  const dismissToast = useStore((s) => s.dismissToast)
  const setWorkspaceRows = useStore((s) => s.setWorkspaceRows)
  const addTab = useStore((s) => s.addTab)
  const setSessions = useStore((s) => s.setSessions)
  const setTabAlive = useStore((s) => s.setTabAlive)
  const closeTab = useStore((s) => s.closeTab)
  const setSettings = useStore((s) => s.setSettings)
  const setSettingsOpen = useStore((s) => s.setSettingsOpen)
  const keepAwake = useStore((s) => s.settings.keepAwake)
  const asksWhatIsNext = useStore((s) => s.settings.sessionsAskWhatIsNext)
  const overTerminalOf = useOverTerminal()
  const instructionAsks = useStore((s) => s.instructionAsks)
  const [projectSettingsAsks, setProjectSettingsAsks] = useState<ProjectSettingsAskView[]>([])
  const openProjectSettings = async (wsPath: string): Promise<void> => {
    const { showToast } = useStore.getState()
    try {
      const asks = await window.api.projectSettings.read(wsPath)
      if (asks.length) setProjectSettingsAsks(asks)
      else showToast(noSettingsToAskAbout)
    } catch (error) {
      showToast(ipcErrorText(error))
    }
  }
  const centrePage = useStore((s) => s.centrePage)
  const setWorkbenchWidth = useStore((s) => s.setWorkbenchWidth)
  const setTabWorkbenchWidth = useStore((s) => s.setTabWorkbenchWidth)
  const setWorkbenchFull = useStore((s) => s.setWorkbenchFull)
  const updateWorkbenchTabs = useStore((s) => s.updateWorkbenchTabs)
  const setSidebarWidth = useStore((s) => s.setSidebarWidth)
  const notesHeight = useStore((s) => s.notesHeight)
  const setNotesHeight = useStore((s) => s.setNotesHeight)
  const notesFolded = useStore((s) => s.settings.notesFolded)
  const sidebarHidden = useStore((s) => s.settings.sidebarHidden)
  const waitingCount = useStore((s) => sessionsAskingTheOwner(s.attention).length)
  const selectedWs = useStore((s) => s.selectedWs)
  const [notesFocus, setNotesFocus] = useState(0)
  const [nbDragging, setNbDragging] = useState(false)
  const notesWsRef = useRef<string | null>(null)

  const newRequestId = useRef(0)
  const newSessionLocked = useRef(false)
  const [newRequest, setNewRequest] = useState<{
    id: number
    mode: PickerMode
    path?: string
    pending?: PendingStart
    chosen?: SessionBackend
  } | null>(null)
  const [newProject, setNewProject] = useState<{ id: number; seed: ProjectSeed } | null>(null)
  const [restoreWs, setRestoreWs] = useState<string | null>(null)
  const [connectorsWs, setConnectorsWs] = useState<string | null>(null)
  const [connectorSetups, setConnectorSetups] = useState<ConnectorSetupMeta[]>([])
  const [addMenu, setAddMenu] = useState(false)
  const closeAddMenu = useCallback(() => setAddMenu(false), [])
  const [remoteDialog, setRemoteDialog] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const closePalette = useCallback((): void => setPaletteOpen(false), [])
  const [panelCmd, setPanelCmd] = useState<WorkbenchCommandSignal | null>(null)
  const [browserDialogs, setBrowserDialogs] = useState<(BrowserAuthChallenge | BrowserJsDialog)[]>(
    []
  )
  const [extAsks, setExtAsks] = useState<ExtensionPermissionRequest[]>([])
  const dispatchPanel = useCallback((id: WorkbenchCommandSignal['id']): void => {
    setPanelCmd((prev) => ({ id, nonce: (prev?.nonce ?? 0) + 1 }))
  }, [])

  const [tuiFocus, setTuiFocus] = useState(0)
  const focusTuiFromMargin = useCallback((e: MouseEvent<HTMLDivElement>): void => {
    if (e.target !== e.currentTarget) return
    e.preventDefault()
    setTuiFocus((n) => n + 1)
  }, [])

  const returnFocus = useCallback((): void => {
    const st = useStore.getState()
    if (st.workbenchFull) st.setWorkbenchFull(false)
    if (st.activeTabId) setTuiFocus((n) => n + 1)
    else (document.querySelector('.w-empty') as HTMLElement | null)?.focus()
  }, [])

  const focusTheSessionOnScreen = useCallback((): void => {
    const { workbenchFull, centrePage } = useStore.getState()
    if (!workbenchFull && !centrePage) returnFocus()
  }, [returnFocus])

  const toggleWorkbench = useCallback((): void => {
    const st = useStore.getState()
    const tabId = panelActionTab()
    if (!tabId) return
    const open = panelIsOpen(st, tabId)
    const next = !(open || st.workbenchFull)
    if (st.workbenchFull) st.setWorkbenchFull(false)
    st.setWorkbenchOpen(tabId, next)
    if (next) setPanelFocus((n) => n + 1)
    else returnFocus()
  }, [returnFocus])

  const toggleFull = useCallback((): void => {
    const st = useStore.getState()
    const tabId = panelActionTab()
    if (!tabId) return
    if (!st.workbenchFull && !panelIsOpen(st, tabId)) return
    const nextFull = !st.workbenchFull
    st.setWorkbenchFull(nextFull)
    if (nextFull) setPanelFocus((n) => n + 1)
  }, [])
  const [rowsLoaded, setRowsLoaded] = useState(false)
  const [settingsLoaded, setSettingsLoaded] = useState(false)

  const [probed, setProbed] = useState<Record<SessionBackend, boolean> | null>(null)
  const toolsChanged = useToolsChanged()
  useEffect(() => {
    let alive = true
    void window.api.sessions.backends().then(
      (list) => {
        if (alive) setProbed(ofEachAgent((b) => backendAvailable(list, b)))
      },
      () => {}
    )
    return () => {
      alive = false
    }
  }, [toolsChanged])
  const sessionMethods = useStore((s) => s.settings.sessionMethods)
  const accounts = useStore((s) => s.accounts)
  const launchable = useMemo(
    () =>
      launchMenus(sessionMethods, probed && ((b) => probed[b]), (b) => hasAnAccountOf(accounts, b)),
    [probed, sessionMethods, accounts]
  )

  const startSession = useCallback(
    (opts: SessionLaunchOptions, backend: SessionBackend): Promise<void> =>
      launchAndAddTab({ kind: backend, ...opts }),
    []
  )

  const requestNew = useCallback(
    (mode: PickerMode, path?: string, pending?: PendingStart, chosen?: SessionBackend): void => {
      if (newSessionLocked.current) return
      setRestoreWs(null)
      setNewRequest({ id: ++newRequestId.current, mode, path, pending, chosen })
    },
    []
  )
  const newWorktreeSessionIn = useCallback(
    (path: string) => requestNew('worktree', path),
    [requestNew]
  )

  const startNow = useCallback(
    (
      host: HostId,
      backend: SessionBackend,
      options: () => Promise<SessionLaunchOptions>,
      whenCalledOff?: () => void
    ): void => {
      if (newSessionLocked.current) return
      newSessionLocked.current = true
      void options()
        .then((opts) => startSession(opts, backend))
        .then(
          () => '',
          (e) => launchErrorMessage(e)
        )
        .then((failure) => {
          newSessionLocked.current = false
          if (failure === START_CALLED_OFF) whenCalledOff?.()
          else if (failure) showToast(failure)
        })
    },
    [showToast, startSession]
  )

  const startIn = useCallback(
    (wsPath: string, backend?: SessionBackend): void => {
      const ws = useStore.getState().workspaceRows.find((w) => w.workspace.path === wsPath)
      if (!ws) return
      if (pullable(ws)) {
        requestNew('main', wsPath, undefined, backend)
        return
      }
      const host = hostOf(wsPath)
      startNow(host, backend ?? launchable[host].sole, async () => ({
        cwd: wsPath
      }))
    },
    [requestNew, launchable, startNow]
  )

  const startFromWelcome = useCallback(
    (wsPath: string, backend: SessionBackend, firstPrompt?: string): void =>
      startNow(hostOf(wsPath), backend, async () => ({
        cwd: wsPath,
        ...(firstPrompt && { firstPrompt })
      })),
    [startNow]
  )

  const globalNew = useCallback(
    (mode: PickerMode): void => {
      if (!rowsLoaded) return
      const rows = useStore.getState().workspaceRows
      const visible = pickerRows(rows, mode)
      if (visible.length === 0) {
        showToast(rows.length > 0 && mode === 'worktree' ? NO_GIT_NOTICE : NO_WORKSPACE_NOTICE)
        return
      }
      if (!skipPicker(rows, mode)) {
        requestNew(mode)
        return
      }
      const only = visible[0].ws.workspace.path
      if (mode === 'main') startIn(only)
      else requestNew(mode, only)
    },
    [requestNew, rowsLoaded, showToast, startIn]
  )

  const [panelFocus, setPanelFocus] = useState(0)

  // ADR-0012
  const [guestLit, setGuestLit] = useState(false)
  useEffect(() => {
    let queued = 0
    const recheck = (): void => {
      window.clearTimeout(queued)
      queued = window.setTimeout(() => setGuestLit(guestHasCaret()), 0)
    }
    document.addEventListener('focusin', recheck, true)
    document.addEventListener('focusout', recheck, true)
    window.addEventListener('blur', recheck)
    window.addEventListener('focus', recheck)
    // PLATFORM§10
    const offWindowFocus = window.api.windowFocus.onChange((focused) => {
      windowFocused = focused
      recheck()
    })
    return () => {
      window.clearTimeout(queued)
      document.removeEventListener('focusin', recheck, true)
      document.removeEventListener('focusout', recheck, true)
      window.removeEventListener('blur', recheck)
      window.removeEventListener('focus', recheck)
      offWindowFocus()
    }
  }, [])
  useEffect(() => {
    if (!panelFocus) return undefined
    // PLATFORM§25
    const raf = requestAnimationFrame(() => setGuestLit(guestHasCaret()))
    return () => cancelAnimationFrame(raf)
  }, [panelFocus])

  const newTerminalTab = useCallback((): void => {
    const tabId = terminalActionTab()
    if (!tabId) return
    useStore.getState().openTerminalTab(tabId)
  }, [])

  useEffect(() => {
    const closeActive = (close: (tabId: string | null) => void): void => {
      if (closeTopOverlay()) return
      if (document.activeElement?.closest(NOTES_ISLAND)) return
      if (focusedWorkbench()) {
        dispatchPanel('browser-close-tab')
        return
      }
      close(useStore.getState().activeTabId)
    }
    const offNewSession = window.api.shortcuts.onNewSession(() => globalNew('main'))
    const offNewWorktree = window.api.shortcuts.onNewWorktreeSession(() => globalNew('worktree'))
    const offClose = window.api.shortcuts.onCloseTab(() => closeActive(requestCloseTab))
    const offCloseSession = window.api.shortcuts.onCloseSession(() =>
      closeActive(requestCloseSession)
    )
    const offRestart = window.api.shortcuts.onRestartSession(() =>
      useStore.getState().restartActiveSession()
    )
    const offNewTerminal = window.api.shortcuts.onNewTerminalTab(newTerminalTab)
    // PLATFORM§7
    const onKeyDown = (e: KeyboardEvent): void => {
      if (
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        e.metaKey &&
        e.altKey &&
        !e.shiftKey
      ) {
        if (!focusedWorkbench()) return
        e.preventDefault()
        dispatchPanel(e.key === 'ArrowRight' ? 'cycle-next' : 'cycle-prev')
        return
      }
      if (e.key === 'Escape') {
        if (!focusedWorkbench() || caretInShell()) return
        e.preventDefault()
        dispatchPanel('escape')
        return
      }
      if (e.key !== 't' && e.key !== 'T') return
      if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
      if (!focusedWorkbench() || aDialogIsOpen()) return
      e.preventDefault()
      dispatchPanel('browser-new-tab')
    }
    document.addEventListener('keydown', onKeyDown, true)
    // PLATFORM§6
    ;(window as unknown as { __koloftShortcutsReady?: boolean }).__koloftShortcutsReady = true
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      offNewSession()
      offNewWorktree()
      offClose()
      offCloseSession()
      offRestart()
      offNewTerminal()
    }
  }, [newTerminalTab, dispatchPanel, globalNew])

  useEffect(() => {
    return window.api.shortcuts.onBrowserCommand((cmd) => {
      const target = commandTarget(cmd, !!focusedWorkbench() && activeTabIsWeb())
      if (target.to === 'app') {
        if (target.cmd === 'toggle-browser') toggleWorkbench()
        else toggleFull()
      } else if (target.to === 'browser') {
        if (target.cmd === 'browser-new-tab' || target.cmd === 'browser-close-tab') {
          if (aDialogIsOpen()) return
          const tabId = panelActionTab()
          if (!tabId) return
          const st = useStore.getState()
          if (!panelIsOpen(st, tabId)) {
            if (target.cmd === 'browser-close-tab') return
            st.setWorkbenchOpen(tabId, true)
          }
        }
        dispatchPanel(target.cmd)
      } else if (target.to === 'window') window.api.shortcuts.windowCommand(target.cmd)
    })
  }, [toggleWorkbench, toggleFull, dispatchPanel])

  // PLATFORM§7
  useEffect(() => {
    return window.api.shortcuts.onWorkbenchShortcut(dispatchPanel)
  }, [dispatchPanel])

  useEffect(() => {
    return window.api.shortcuts.onFind(() => {
      if (focusedWorkbench()) dispatchPanel('find')
    })
  }, [dispatchPanel])

  useEffect(() => {
    return window.api.app.onQuitRequested((question) => {
      const { setQuitAsked } = useStore.getState()
      const nothingToSave = (beforeQuitting?: () => void): void => {
        if (question) {
          window.api.app.holdQuit()
          return setQuitAsked({ ...question, beforeQuitting })
        }
        beforeQuitting?.()
        window.api.app.approveQuit()
      }
      setQuitAsked(null)
      void flushNotes().then(() => {
        const dirty = allDirty()
        if (dirty.length === 0) return nothingToSave()
        window.api.app.holdQuit()
        useStore.getState().setUnsavedPrompt({
          files: labelPaths(dirty),
          onCancel: () => window.api.app.declineQuit(),
          onDiscard: () => nothingToSave(() => discardAll(dirty)),
          onSave: async () => {
            const ok = await saveAll(dirty)
            useStore.getState().setUnsavedPrompt(null)
            if (ok) nothingToSave()
            else window.api.app.declineQuit()
          }
        })
      })
    })
  }, [])

  useEffect(() => {
    return window.api.shortcuts.onSave(() => {
      if (caretInNote()) {
        const ws = notesWsRef.current
        if (ws) void saveTab(notesOwner(ws), NOTES_TAB)
        return
      }
      if (focusedWorkbench()) dispatchPanel('save')
    })
  }, [dispatchPanel])

  const setNotesFolded = useCallback((folded: boolean): void => {
    const st = useStore.getState()
    if (st.settings.notesFolded === folded) return
    st.setSettings({ ...st.settings, notesFolded: folded })
    void window.api.settings.set({ notesFolded: folded })
  }, [])

  const setSidebarHidden = useCallback(
    (hidden: boolean): void => {
      const st = useStore.getState()
      if (st.settings.sidebarHidden === hidden) return
      if (hidden && document.activeElement?.closest('.side')) returnFocus()
      updateSettings({ sidebarHidden: hidden })
    },
    [returnFocus]
  )
  const toggleSidebar = useCallback(
    (): void => setSidebarHidden(!useStore.getState().settings.sidebarHidden),
    [setSidebarHidden]
  )
  useEffect(() => window.api.shortcuts.onToggleSidebar(toggleSidebar), [toggleSidebar])

  useEffect(() => {
    return window.api.shortcuts.onFocusNotes(() => {
      if (!document.querySelector(NOTES_ISLAND)) return
      if (caretInNote()) {
        returnFocus()
        return
      }
      setSidebarHidden(false)
      setNotesFolded(false)
      setNotesFocus((n) => n + 1)
    })
  }, [returnFocus, setNotesFolded, setSidebarHidden])

  useEffect(() => {
    return window.api.shortcuts.onNextWaitingSession(visitNextAsking)
  }, [])

  useEffect(() => {
    return window.api.shortcuts.onFindFiles(() => {
      const tabId = panelActionTab()
      if (!tabId) return
      const st = useStore.getState()
      if (!panelIsOpen(st, tabId)) st.setWorkbenchOpen(tabId, true)
      dispatchPanel('find-files')
    })
  }, [dispatchPanel])

  const openSearchHit = useCallback((hit: SessionSearchHit): void => {
    setPaletteOpen(false)
    const st = useStore.getState()
    const tabId = liveTabOf(hit.row.id, st.sessions, st.tabs)
    if (tabId) {
      st.activateTab(tabId)
      return
    }
    const { id, backendId, title } = hit.row
    const listed = everyWorkspaceRows(st).some((w) => w.rows.some((r) => r.id === id))
    void resumeSession({ id, backendId, title, restore: !listed })
  }, [])

  useEffect(() => {
    return window.api.browser.onOpenRequest((r) => {
      const st = useStore.getState()
      if (isWorkspaceWorkbenchKey(r.tabId)) {
        st.openWorkbenchTarget(r.tabId, { url: r.url, source: r.source, popup: r.popup })
        return
      }
      const named = { ...r, tabId: conversationTabFor(r.tabId) }
      const sess = browserOpenTargetSession(st.sessions, named, st.activeTabId)
      const fromShell = named.tabId !== r.tabId
      if (sess && (fromShell || sess.tabId !== named.tabId) && st.activeTabId !== sess.tabId) {
        st.activateTab(sess.tabId)
      }
      const landing = sess?.sessionId ? sess.tabId : undefined
      if (!landing) {
        if (r.popup !== undefined) void window.api.browser.callPopup(r.popup, 'close')
        else if (r.osFallback) {
          st.landOverlay(r.url, overlayPresentation(r, st.tabs, st.sessions))
        } else window.api.extensions.openDropped(r.url)
        return
      }
      st.openWorkbenchTarget(landing, {
        url: r.url,
        source: r.source,
        popup: r.popup,
        fromShim: r.osFallback !== undefined
      })
    })
  }, [])

  useEffect(() => {
    return window.api.browser.onDownload((d) =>
      useStore.getState().showToast(`Downloaded ${d.name} · Reveal in Finder`, d.path)
    )
  }, [])

  useEffect(() => {
    return window.api.browser.onBlockedScheme((url) =>
      useStore.getState().showToast(`Blocked: ${url}`)
    )
  }, [])

  useEffect(() => {
    const show = (d: BrowserAuthChallenge | BrowserJsDialog): void => {
      if (d.overlay) useStore.getState().setOverlayDialog(d)
      else setBrowserDialogs((all) => [...all, d])
    }
    const gone = (id: string): void => {
      setBrowserDialogs((all) => all.filter((d) => d.id !== id))
      const st = useStore.getState()
      if (st.overlayDialog?.id === id) st.setOverlayDialog(null)
    }
    const offAuth = window.api.browser.onAuthChallenge(show)
    const offJs = window.api.browser.onJsDialog(show)
    const offGone = window.api.browser.onDialogGone(gone)
    return () => {
      offAuth()
      offJs()
      offGone()
    }
  }, [])
  const pageDialogs = useMemo(() => browserDialogs.filter((d) => d.onPage), [browserDialogs])
  const windowDialog = browserDialogs.find((d) => !d.onPage)

  useEffect(() => {
    return window.api.extensions.onPermissionRequest((r) => setExtAsks((q) => [...q, r]))
  }, [])

  useEffect(() => {
    return window.api.browserControl.onCdpOp((op) => {
      setPanelMounted(true)
      setCdpOps((q) => [...q, op])
    })
  }, [])

  useEffect(() => {
    return window.api.browserControl.onCdpAttached((a) =>
      useStore.getState().setCdpAttached(a.sessionId, a.targetIds)
    )
  }, [])

  useEffect(() => {
    const off = window.api.browser.onOverlayOpen((o) =>
      useStore.getState().landOverlay(o.url, o.presentation)
    )
    // PLATFORM§6
    window.api.browser.overlayReady()
    return off
  }, [])

  useEffect(() => {
    if (!overlay?.open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      closeOverlay()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [overlay?.open, closeOverlay])

  // PLATFORM§20
  useEffect(() => window.api.webgl.onRepair(repairAllWebgl), [])

  useEffect(() => {
    const take = (rows: WorkspaceRows[]): void => {
      setRowsLoaded(true)
      ;(window as unknown as { __koloftRowsReady?: boolean }).__koloftRowsReady = true
      setWorkspaceRows(rows)
    }
    void window.api.workspace.rows().then(take)
    return window.api.workspace.onRows(take)
  }, [setWorkspaceRows])

  const showAddedWorkspace = useCallback(
    (path: string): void => {
      setSidebarHidden(false)
      useStore.getState().selectAddedWorkspace(path)
    },
    [setSidebarHidden]
  )
  const addWorkspace = useCallback(async (): Promise<boolean> => {
    const picked = await window.api.workspace.pickFolder()
    if (!picked) return false
    const r = await window.api.workspace.add(picked)
    if (r.code === 'rejected-worktree') showToast('Pick the repo root instead')
    else if (r.code === 'not-found') showToast('That folder does not exist')
    else if (r.code === 'added') showAddedWorkspace(r.path)
    return r.code === 'added' || r.code === 'exists'
  }, [showToast, showAddedWorkspace])
  const addRemoteWorkspace = useCallback(
    async (key: string): Promise<void> => {
      setRemoteDialog(false)
      const r = await window.api.workspace.add(key)
      if (r.code === 'exists') showToast('Already added')
      else if (r.code === 'added') showAddedWorkspace(r.path)
    },
    [showToast, showAddedWorkspace]
  )
  useEffect(() => window.api.shortcuts.onAddWorkspace(() => void addWorkspace()), [addWorkspace])
  useDismissOnOutside(addMenu, closeAddMenu, ADD_WORKSPACE_MENU)
  useEffect(
    () =>
      window.api.shortcuts.onOpenSettings(() => {
        if (!useStore.getState().welcomeActive) setSettingsOpen(true)
      }),
    [setSettingsOpen]
  )
  useEffect(
    () =>
      window.api.shortcuts.onCommandPalette(() => {
        if (rowsLoaded && !aDialogIsOpen() && !useStore.getState().welcomeActive)
          setPaletteOpen(true)
      }),
    [rowsLoaded]
  )

  useEffect(() => {
    return window.api.accounts.onSignInProgress((news) => {
      const st = useStore.getState()
      const p = progressOfTheOpenBox(st.accountLogin, news.progress)
      if (!p) return
      st.setLoginProgress(p)
      const delay = loginClearDelay(p)
      if (delay !== null) {
        setTimeout(() => {
          if (savedClearDue(useStore.getState().accountLogin, p)) {
            useStore.getState().clearLogin()
          }
        }, delay)
      }
    })
  }, [])

  useEffect(() => {
    const offCheck = window.api.shortcuts.onCheckUpdate(() => useStore.getState().openUpdateCheck())
    const offProgress = window.api.update.onProgress((p) => {
      if (useStore.getState().update.phase === 'downloading') {
        useStore.getState().setUpdate({ percent: p.percent })
      }
    })
    const offOffer = window.api.update.onOffer(useStore.getState().setUpdateOffer)
    void window.api.update.offer().then(useStore.getState().setUpdateOffer)
    return () => {
      offCheck()
      offProgress()
      offOffer()
    }
  }, [])

  useEffect(() => {
    const set = useStore.getState().setLeftovers
    void window.api.sessions.leftovers().then(set)
    return window.api.sessions.onLeftovers(set)
  }, [])

  useEffect(() => {
    const set = useStore.getState().setMachine
    void window.api.machine.now().then(set)
    return window.api.machine.onState(set)
  }, [])

  useEffect(() => {
    const off = window.api.sessions.onUpdate((sessions) => {
      setSessions(sessions)
      for (const s of sessions) {
        setTabAlive(s.tabId, s.alive)
        if (s.sessionId) releaseResume(s.sessionId)
      }
      const st = useStore.getState()
      for (const tab of keptTabsToClose(st)) {
        askAboutLeftEdits(tab)
        st.closeTab(tab.id)
      }
    })
    return off
  }, [setSessions, setTabAlive])

  useEffect(
    () =>
      window.api.sessions.onRelocated((e) => {
        const st = useStore.getState()
        if (st.activeTabId === e.tabId) st.showToast(relocatedNotice(e.backendId, e.dir))
      }),
    []
  )

  useEffect(() => {
    const offSpawned = window.api.terminal.onSpawned((t) => {
      if (t.sessionId) rearmResume(t.sessionId)
      useStore.getState().addTabQuiet({
        id: t.id,
        kind: t.kind,
        title: t.title,
        cwd: t.cwd,
        alive: true,
        jobId: t.jobId,
        launch: t.launch && launchToStartAgain(t.launch, t.cwd),
        ...(t.sessionId ? { sessionId: t.sessionId, resuming: true } : {})
      })
    })
    const offShellBack = window.api.terminal.onShellBack((shell) =>
      useStore.getState().adoptTerminalTab(shell)
    )
    const offFeeds = fillsOf(WINDOW_FEED).map((feed) => feed(adoptionSettled))
    return () => {
      offSpawned()
      offShellBack()
      for (const off of offFeeds) off()
    }
  }, [])

  useEffect(() => window.api.toast.onShow((text) => useStore.getState().showToast(text)), [])
  useEffect(() => window.api.toast.onNotice((notice) => useStore.getState().showNotice(notice)), [])

  useEffect(() => {
    let alive = true
    let gotUpdate = false
    const off = window.api.connectors.onSetupSessions((next) => {
      gotUpdate = true
      if (alive) setConnectorSetups(next)
    })
    void window.api.connectors.listSetupSessions().then((next) => {
      if (alive && !gotUpdate) setConnectorSetups(next)
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  useEffect(() => {
    return window.api.tabs.onKilledByMain((tabId) => {
      const st = useStore.getState()
      const tab = st.tabs.find((t) => t.id === tabId)
      if (tab) askAboutLeftEdits(tab)
      st.removeTab(tabId)
    })
  }, [])

  useEffect(() => window.api.tabs.onSlept((tabId) => useStore.getState().setTabAsleep(tabId)), [])

  useEffect(() => window.api.tabs.onPromptBeforeBind(notePromptBeforeBind), [])

  useEffect(() => {
    const tab = useStore.getState().tabs.find((t) => t.id === activeTabId)
    if (tab?.asleep) void wakeTab(tab)
  }, [activeTabId])

  useEffect(() => {
    if (onScreen) useStore.getState().sawEndedTab(onScreen)
  }, [onScreen])

  useEffect(() => {
    window.api.attention.activeTab(centrePage ? null : activeTabId)
  }, [activeTabId, centrePage])

  useEffect(() => {
    const set = useStore.getState().setInbox
    const off = window.api.inbox.onChanged(set)
    void window.api.inbox.list().then(set)
    return off
  }, [])

  useEffect(() => {
    return window.api.attention.onActivateTab(visitAndReveal)
  }, [])

  useEffect(() => {
    const set = useStore.getState().setAttention
    const off = window.api.attention.onChanged(set)
    void window.api.attention.list().then(set)
    return off
  }, [])

  useWatchOwnerAsks()

  useEffect(() => {
    const set = useStore.getState().setInstructionAsks
    const off = window.api.instructionAsks.onAsks(set)
    void window.api.instructionAsks.list().then(set)
    return off
  }, [])

  useEffect(() => {
    const off = window.api.terminal.onExit((e) => {
      markProgramEnded(e.id)
      const runStarted = fillsOf(STARTED_BEFORE_EXIT)
        .map((started) => started(e.id))
        .some(Boolean)
      if (useStore.getState().tabs.some((t) => t.id === e.id && t.asleep)) return
      if (!adoptionIsSettled()) preAdoptExits.add(e.id)
      if (useStore.getState().terminalExited(e.id)) return
      if (consumeRestartExit(e.id)) return
      if (consumeRestoreExit(e.id)) useStore.getState().showToast(RESTORE_FAILED_NOTICE)
      const found = useStore.getState().tabs.find((t) => t.id === e.id)
      const tab = e.unexpected ? tabAsItsAgent(found) : found
      if (tab?.sessionId) releaseResume(tab.sessionId)
      if (unexpectedExitWanted(tab, e, runStarted)) {
        const why = whyItEnded(e, tab.kind, tabEverBound(tab.id))
        const kept = useStore.getState().keepEndedTab(e.id, endedRowNote(e), why)
        if (!kept || why.beforeItStarted) useStore.getState().showToast(why.onItsScreen)
        if (kept) {
          void lastLinesOnceWritten(e.id, LAST_SCREEN_LINES_LOGGED).then(async (lines) => {
            window.api.terminal.logUnexpectedExit({ id: e.id, lines })
            writeOnScreen(e.id, `\x1b[0m\r\n${koloftScreenLine(why.onItsScreen)}`)
            if (await endedTabCanStartAgain(e.id).catch(() => false))
              writeOnScreen(e.id, koloftScreenLine(HOW_TO_START_AGAIN))
          })
          return
        }
      }
      if (e.unexpected) window.api.terminal.logUnexpectedExit({ id: e.id, lines: [] })
      if (tab) askAboutLeftEdits(tab)
      closeTab(e.id)
    })
    return off
  }, [closeTab])

  useEffect(() => {
    return window.api.terminal.onProcessTitle((t) =>
      useStore.getState().setTermTabProcess(t.id, t.name)
    )
  }, [])

  useEffect(() => {
    return window.api.terminal.onCwd((c) => useStore.getState().setTermTabCwd(c.id, c.cwd))
  }, [])

  const adopted = useRef(false)
  useEffect(() => {
    if (adopted.current) return
    adopted.current = true
    void (async () => {
      try {
        const inv = await window.api.tabs.list()
        const tabs = inv.tabs.filter((t) => !preAdoptExits.has(t.id))
        for (const t of tabs) {
          if (t.resumeSessionId && !t.sessionId) rearmResume(t.resumeSessionId)
        }
        if (tabs.length) useStore.getState().adoptTabs(tabs, inv.activeTabBeforeReload)
        for (const shell of inv.shells)
          if (!preAdoptExits.has(shell.id)) useStore.getState().adoptTerminalTab(shell)
        if (!tabs.length) return
        const live = await window.api.sessions.list()
        useStore.getState().setSessions(live)
        for (const s of live) {
          useStore.getState().setTabAlive(s.tabId, s.alive)
          if (s.sessionId) releaseResume(s.sessionId)
        }
      } catch {
      } finally {
        markAdoptionSettled()
      }
    })()
  }, [])

  useEffect(() => {
    window.api.settings.get().then((s) => {
      setSettings(s)
      setSettingsLoaded(true)
      setWorkbenchWidth(s.workbenchWidth)
      setSidebarWidth(Math.max(SIDEBAR_MIN, s.sidebarWidth))
      setNotesHeight(s.notesHeight)
    })
    const off = window.api.settings.onUpdate(setSettings)
    return off
  }, [setSettings, setWorkbenchWidth, setSidebarWidth, setNotesHeight])

  useEffect(() => {
    const { setAccounts } = useStore.getState()
    void window.api.accounts.list().then(setAccounts)
    return window.api.accounts.onUpdate(setAccounts)
  }, [])

  useEffect(() => {
    return window.api.preview.onOpenRequest((r) =>
      openInterceptedFile(r.tabId, r.path, r.source, r.view)
    )
  }, [])

  const lastWsPath = useStore((s) => s.lastWsPath)
  const setLastWsPath = useStore((s) => s.setLastWsPath)
  const activeTabWs = useStore((s) =>
    activeTabId ? workspaceOfTab(s.workspaceRows, s.sessions, activeTabId) : null
  )
  useEffect(() => {
    if (activeTabWs) setLastWsPath(activeTabWs)
  }, [activeTabWs, setLastWsPath])
  const welcomeWs = welcomeTarget(workspaceRows, lastWsPath)
  const setWelcomeActive = useStore((s) => s.setWelcomeActive)
  const onboardingSeen = useStore((s) => s.settings.onboardingSeen)
  const welcomeReplay = useStore((s) => s.welcomeReplay)
  const firstSidebarWasEmpty = useRef<boolean | null>(null)
  if (rowsLoaded && firstSidebarWasEmpty.current === null)
    firstSidebarWasEmpty.current = workspaceRows.length === 0
  const welcomeOpen =
    rowsLoaded &&
    settingsLoaded &&
    (welcomeReplay || (!onboardingSeen && !!firstSidebarWasEmpty.current))
  useEffect(() => setWelcomeActive(welcomeOpen), [welcomeOpen, setWelcomeActive])
  const updateOffer = useStore((s) => s.updateOffer)
  const activeRowId = useStore((s) => (activeTabId ? rowIdOfTab(s.sessions, activeTabId) : null))
  const globalNoteShown = useShowsGlobalNote(activeTabId, activeRowId)
  const currentWs = currentWorkspace(workspaceRows, activeRowId, selectedWs, lastWsPath)
  const notesWs = globalNoteShown ? GLOBAL_SCOPE : currentWs
  notesWsRef.current = notesWs
  const [notesFocusWs, setNotesFocusWs] = useState(notesWs)
  if (notesFocusWs !== notesWs) {
    setNotesFocusWs(notesWs)
    setNotesFocus(0)
  }
  const runningWelcomeIds = useStore(
    useShallow((s) => {
      const look = rowLookups(s.sessions, s.tabs, [])
      return (welcomeWs?.rows ?? [])
        .filter((r) => look.running(r) || r.inBackground)
        .map((r) => r.id)
    })
  )
  const welcomeRunning = runningWelcomeIds.length
  const recentRows = (welcomeWs?.rows ?? [])
    .filter((r) => !runningWelcomeIds.includes(r.id) && !r.pending)
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, RECENT_MAX)

  const resumeRecent = useCallback((row: SessionRow): void => {
    void resumeSession({ id: row.id, backendId: row.backendId, title: row.title })
  }, [])
  const restoreRow = useCallback((row: SessionRow): void => {
    void resumeSession({ id: row.id, backendId: row.backendId, title: row.title, restore: true })
  }, [])

  const paletteRouted: PaletteRouted = (prompt, backend, route, pictures) => {
    setPaletteOpen(false)
    if (route?.kind === 'project') {
      const where = useStore.getState().settings.newProjectFolders[route.machine]
      const parentKey = where ? projectParentKey(route.machine, where) : null
      const folder = route.folder
      const showItsDialog = (): void =>
        setNewProject({
          id: ++newRequestId.current,
          seed: {
            prompt,
            pictures,
            title: route.title,
            machine: route.machine,
            folder: folder ?? '',
            why: route.why
          }
        })
      if (!parentKey || !folder) return showItsDialog()
      startNow(
        hostOf(parentKey),
        backend,
        () => projectOptions(backend, parentKey, folder, { prompt, title: route.title, pictures }),
        showItsDialog
      )
      return
    }
    const pluginRoute = route && fillsOfOnOrOff(PALETTE_ROUTE).find((r) => r.kind === route.kind)
    if (pluginRoute) {
      tellPicturesNotSent(pictures.length)
      void pluginRoute.run(prompt).then((error) => {
        if (error === START_CALLED_OFF)
          return pickWorkspaceForTyped({ prompt, title: '', pictures }, backend)
        if (error) showToast(error)
      })
      return
    }
    const handOff = (title: string, about: string | null): void => {
      const at = activeTabWs ?? undefined
      const request = {
        words: prompt,
        pictures: pictures.map((p) => p.path),
        backend,
        title: title || undefined,
        about: about ?? undefined,
        at
      }
      const [toPlugin] = fillsOf(PALETTE_HAND_OFF)
      void toPlugin(request).then((r) => {
        if (r.ok) return visitTab(r.tabId)
        showToast(r.error)
        requestNew(
          'main',
          undefined,
          { prompt, title, pictures, path: about, worktree: null },
          backend
        )
      })
    }
    if (route?.kind === 'feature') {
      tellPicturesNotSent(pictures.length)
      paletteActions()
        .find((a) => a.key === route.key)
        ?.run()
      return
    }
    if (route?.kind === 'session') {
      const row = workspaceRows
        .find((w) => w.workspace.path === route.path)
        ?.rows.find((r) => r.id === route.id)
      if (row) {
        tellPicturesNotSent(pictures.length)
        openSessionRow(row, route.path)
      } else handOff(route.title, null)
      return
    }
    if (route?.kind === 'assist') {
      handOff(route.title, route.path)
      return
    }
    if (!route && !someAccountCanRunAssist(useStore.getState())) {
      pickWorkspaceForTyped({ prompt, title: '', pictures }, backend)
      return
    }
    const ws =
      route?.kind === 'workspace' &&
      workspaceRows.find((w) => w.workspace.path === route.path && !w.workspace.missing)
    if (route?.kind !== 'workspace' || !ws) {
      handOff(route?.title ?? '', null)
      return
    }
    const pending: PendingStart = {
      prompt,
      pictures,
      title: route.title,
      path: route.path,
      worktree: route.worktree
    }
    if (fastForwards(ws)) {
      requestNew('main', ws.workspace.path, pending, backend)
      return
    }
    startNow(
      hostOf(ws.workspace.path),
      backend,
      () => pendingOptions(ws.workspace, pending),
      () => requestNew('main', ws.workspace.path, pending, backend)
    )
  }

  const pickWorkspaceForTyped = (typed: TypedStart, chosen?: SessionBackend): void => {
    setNewProject(null)
    requestNew('main', undefined, { ...typed, path: null, worktree: null }, chosen)
  }

  const paletteActions = (): PaletteAction[] => {
    const hasHistory = workspaceRows.some(
      (w) => w.workspace.path === currentWs && w.workspace.hasHistory
    )
    const run: Record<CorePaletteAction, () => void> = {
      'new-session': () => globalNew('main'),
      'new-worktree-session': () => globalNew('worktree'),
      'add-workspace': () => void addWorkspace(),
      'add-remote': () => setRemoteDialog(true),
      'restart-session': () => useStore.getState().restartActiveSession(),
      'toggle-workbench': toggleWorkbench,
      'toggle-sidebar': toggleSidebar,
      'restore-session': () => setRestoreWs(currentWs),
      'open-settings': () => setSettingsOpen(true),
      'check-update': () => useStore.getState().openUpdateCheck()
    }
    const disabled: Partial<Record<PaletteFeature['key'], boolean>> = {
      'restore-session': !hasHistory
    }
    const fromPlugins = fillsOf(PALETTE_RUN)
    return PALETTE_FEATURES.map(({ pane, actsOnCurrent: _, ...f }) => {
      const plugin = fromPlugins.find((a) => a.key === f.key)
      return {
        ...f,
        kind: 'action',
        disabled: plugin ? plugin.disabled(currentWs) : disabled[f.key],
        run: pane
          ? () => useStore.getState().openSettingsPane(pane)
          : plugin
            ? () => plugin.run(currentWs)
            : run[f.key as CorePaletteAction]
      }
    })
  }

  const activeTab = tabs.find((t) => t.id === activeTabId)
  const activeSessionTitle = useStore((s) =>
    activeTab ? s.sessions.find((x) => x.tabId === activeTab.id)?.title : undefined
  )
  const signInTabId = useStore((s) => s.signIn?.tabId)
  const activeConnectorSetup = activeTab
    ? connectorSetups.find((s) => s.tabId === activeTab.id)
    : undefined
  const landedTab = tabs.find((t) => t.id === shown.id) ?? activeTab
  const landed = useStore(
    useShallow((s) => {
      const x = s.sessions.find((y) => y.tabId === landedTab?.id)
      return { sessionId: x?.sessionId, alive: x?.alive, treeRoot: x?.treeRoot }
    })
  )
  const welcomeKey = useStore(welcomeWorkbenchKey)
  const panelTab = hasWorkbench(landedTab) ? landedTab?.id : landedTab ? undefined : welcomeKey
  const panelWidth = (panelTab ? workbenchWidths[panelTab] : undefined) ?? workbenchWidth
  const liveTabIds = useStore(
    useShallow((s) => s.tabs.filter((t) => workbenchOwnerLive(s, t)).map((t) => t.id))
  )
  const liveTabs = useMemo(
    () =>
      new Set(
        panelTab && isWorkspaceWorkbenchKey(panelTab) ? [...liveTabIds, panelTab] : liveTabIds
      ),
    [liveTabIds, panelTab]
  )
  const panelSid = landed.sessionId
  useEffect(() => {
    if (!panelTab) return
    void useStore.getState().ensureWorkbench(panelTab)
  }, [panelTab, panelSid])

  const panelBound = useStore((s) => !!panelTab && !!workbenchStoreKey(s, panelTab))
  const panelReady = panelBound && !landedTab?.resuming

  const terminalReady = panelReady && !!(landed.alive && landed.sessionId)

  useEffect(() => {
    window.api.workbench.setAvailable(panelReady, terminalReady)
  }, [panelReady, terminalReady])

  useEffect(() => {
    return subscribeMenuFlags(({ editing, anyDirty }) => {
      window.api.workbench.setFindAvailable(!editing)
      window.api.workbench.setSaveAvailable(anyDirty)
    })
  }, [])

  useEffect(() => {
    return subscribeDirtyTabs((ids) => window.api.workbench.setDirtyTabs(ids))
  }, [])

  const welcomeRoot = welcomeWs?.workspace.path
  const paletteChoice = (host: HostId): AgentChoice => ({
    listed: launchable[host].listed,
    lead: launchable[host].sole,
    defaultBackend: sessionMethods.defaultBackend,
    issue: (b) => (launchable[host].unavailable.includes(b) ? UNAVAILABLE : ''),
    note: (b) => (launchable[host].unavailable.includes(b) ? UNAVAILABLE : '')
  })
  const fileTreeRoot = selectionRoot(
    hasWorkbench(landedTab) ? landedTab : undefined,
    landed.treeRoot,
    welcomeRoot
  )

  const panelOpen = panelIsOpen({ workbenchOpen }, panelTab)
  const panelFull = panelOpen && workbenchFull
  if (panelFull && switchLanded && workbenchReadGen !== switchGen) setWorkbenchReadGen(switchGen)
  const panelShown = panelOpen || panelFull
  // ADR-0011
  const [panelVisible, setPanelVisible] = useState({ on: panelShown, tab: panelTab })
  useEffect(() => {
    if (panelShown) {
      setPanelVisible({ on: true, tab: panelTab })
      return undefined
    }
    let inner = 0
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => setPanelVisible({ on: false, tab: panelTab }))
    })
    return () => {
      cancelAnimationFrame(outer)
      cancelAnimationFrame(inner)
    }
  }, [panelShown, panelTab])
  const panelOnScreen = panelShown || (panelVisible.on && panelVisible.tab === panelTab)
  const [cdpOps, setCdpOps] = useState<BrowserCdpOp[]>([])
  const dropCdpOp = useCallback((opId: string): void => {
    setCdpOps((q) => q.filter((o) => o.opId !== opId))
  }, [])
  const onPanelTabEvicted = useCallback(
    (t: WorkbenchTab, set: WorkbenchTabSet) => showToast(tabEvictedNotice(tabLabel(set, t))),
    [showToast]
  )
  const answerBrowserDialog = useCallback(
    (id: string, answer: BrowserDialogAnswer) => {
      const auth = browserDialogs.find((d) => d.id === id)?.kind === 'auth'
      setBrowserDialogs((all) => all.filter((d) => d.id !== id))
      if (auth) window.api.browser.answerAuthChallenge(id, answer)
      else window.api.browser.answerJsDialog(id, answer)
    },
    [browserDialogs]
  )
  const onPanelEscapeFellThrough = useCallback(() => {
    if (workbenchFull) setWorkbenchFull(false)
    else returnFocus()
  }, [workbenchFull, setWorkbenchFull, returnFocus])
  const panelTabForSession = useCallback(
    (sid: string) => tabForSession(useStore.getState(), sid),
    []
  )
  const createCdpTab = useCallback((sid: string, url: string, popup?: number) => {
    const st = useStore.getState()
    const owner = tabForSession(st, sid)
    return owner ? st.openCdpTab(owner, url, popup) : Promise.resolve(null)
  }, [])
  // PLATFORM§9
  const staged =
    !panelShown && (cdpOps.length > 0 || Object.values(cdpAttached).some((ids) => ids.length > 0))

  const [panelMounted, setPanelMounted] = useState(false)
  useEffect(() => {
    if (panelShown) setPanelMounted(true)
  }, [panelShown])

  const [vDragging, setVDragging] = useState(false)
  const [sbDragging, setSbDragging] = useState(false)
  const dockRef = useRef<HTMLDivElement>(null)
  const sideRef = useRef<HTMLDivElement>(null)
  const notesRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  // ADR-0011
  const shownWidth = useRef(0)
  const liveWidth = useRef<number | null>(null)
  useEffect(() => {
    const el = panelRef.current
    if (!el) return undefined
    const ro = new ResizeObserver(() => {
      if (el.offsetWidth > 0 && !el.classList.contains('off')) shownWidth.current = el.offsetWidth
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [panelMounted])
  const centerRef = useRef<HTMLDivElement>(null)
  const [previewFits, setPreviewFits] = useState(false)
  useEffect(() => {
    const el = centerRef.current
    if (!el) return undefined
    const ro = new ResizeObserver(() => setPreviewFits(previewCardFits(el.offsetWidth)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const panelOpenKnown = useStore((s) => !!panelTab && !!s.workbenchFetched[panelTab])
  const previewSlot = !panelShown && previewFits && (panelOpenKnown || !!landedTab?.alive)
  const previewShown = previewSlot && panelOpenKnown && panelReady
  const startVResize = (e: MouseEvent): void => {
    e.preventDefault()
    beginLayoutDrag()
    setVDragging(true)
    const right = panelRef.current?.getBoundingClientRect().right ?? window.innerWidth
    const dockRight = dockRef.current?.getBoundingClientRect().right ?? sidebarWidth
    const onMove = (ev: globalThis.MouseEvent): void => {
      const w = paneWidthFromDrag(right, dockRight, ev.clientX, WORKBENCH_PANE_MIN)
      liveWidth.current = w
      if (panelRef.current) panelRef.current.style.width = `${w}px`
    }
    const onUp = (): void => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      const w = liveWidth.current
      liveWidth.current = null
      if (w !== null) {
        if (panelTab) setTabWorkbenchWidth(panelTab, w)
        else setWorkbenchWidth(w)
      }
      setVDragging(false)
      endLayoutDrag()
      void window.api.settings.set({ workbenchWidth: w ?? useStore.getState().workbenchWidth })
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }
  const CENTER_ISLANDS_MIN_WIDTH = 480
  const GUTTER_AND_CANVAS_RIGHT_PADDING = 20
  const startSidebarResize = (e: MouseEvent): void => {
    e.preventDefault()
    beginLayoutDrag()
    setSbDragging(true)
    const left = dockRef.current?.getBoundingClientRect().left ?? 0
    let live = useStore.getState().sidebarWidth
    const onMove = (ev: globalThis.MouseEvent): void => {
      live = Math.min(
        Math.max(SIDEBAR_MIN, ev.clientX - left),
        window.innerWidth - left - CENTER_ISLANDS_MIN_WIDTH - GUTTER_AND_CANVAS_RIGHT_PADDING
      )
      if (sideRef.current) sideRef.current.style.width = `${live}px`
    }
    const onUp = (): void => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      setSidebarWidth(live)
      setSbDragging(false)
      endLayoutDrag()
      void window.api.settings.set({ sidebarWidth: live })
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }
  const startNotesResize = (e: MouseEvent): void => {
    e.preventDefault()
    beginLayoutDrag()
    setNbDragging(true)
    const box = dockRef.current?.getBoundingClientRect()
    const bottom = box?.bottom ?? window.innerHeight
    const room = box?.height ?? window.innerHeight
    let live = useStore.getState().notesHeight
    const onMove = (ev: globalThis.MouseEvent): void => {
      live = notesHeightFromDrag(bottom, room, ev.clientY)
      if (notesRef.current) notesRef.current.style.height = `${live}px`
    }
    const onUp = (): void => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      setNotesHeight(live)
      setNbDragging(false)
      endLayoutDrag()
      void window.api.settings.set({ notesHeight: live })
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }

  const [dockHeight, setDockHeight] = useState(0)
  useLayoutEffect(() => {
    const measure = (): void => setDockHeight(dockRef.current?.getBoundingClientRect().height ?? 0)
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [sidebarHidden])
  const notesRoom = dockHeight

  const [osFullscreen, setOsFullscreen] = useState(false)
  useEffect(() => {
    void window.api.windowFullscreen.get().then(setOsFullscreen)
    return window.api.windowFullscreen.onChange(setOsFullscreen)
  }, [])

  const hint = useHints()

  return (
    <div className={'app' + (sidebarHidden ? ' sb-off' : '') + (osFullscreen ? ' os-full' : '')}>
      <div className="side" ref={sideRef} style={{ width: sidebarWidth }}>
        <div className="titlebar">
          {overlay && (
            <button
              className={'tb-ico' + (overlay.unread ? ' unread' : '')}
              onClick={showOverlay}
              title="Page Koloft opened for you"
              aria-label="Opened page"
            >
              <IconOpenedPage size={20} />
            </button>
          )}
          {window.api.isDev && (
            <span
              className="dev-badge"
              title="Unpackaged dev build — separate data dir (koloft-dev)"
            >
              DEV
            </span>
          )}
          <button
            className={'tb-ico' + (workspaceRows.length === 0 ? ' on' : '')}
            data-menu={ADD_WORKSPACE_MENU}
            onClick={(e) => {
              e.stopPropagation()
              setAddMenu((v) => !v)
            }}
            title="Add workspace (⇧⌘O)"
            aria-label="Add workspace"
          >
            <IconAddProject size={20} />
          </button>
          {addMenu && (
            <div
              className="menu addws-menu"
              data-menu={ADD_WORKSPACE_MENU}
              onMouseLeave={closeAddMenu}
              onClick={(e) => e.stopPropagation()}
            >
              <div
                className="mi"
                onClick={() => {
                  setAddMenu(false)
                  void addWorkspace()
                }}
              >
                Local folder…<span className="k">⇧⌘O</span>
              </div>
              <div
                className="mi"
                onClick={() => {
                  setAddMenu(false)
                  setRemoteDialog(true)
                }}
              >
                Remote directory…<span className="tag">alpha</span>
              </div>
            </div>
          )}
        </div>
        <div className="dock-left" ref={dockRef}>
          <WorkspaceSidebar
            onNewSession={startIn}
            launchable={launchable}
            onNewWorktreeSession={newWorktreeSessionIn}
            onRestoreSession={setRestoreWs}
            onSessionDefaults={(wsPath) => useStore.getState().setSessionDefaultsOf({ wsPath })}
            onProjectSettings={(wsPath) => void openProjectSettings(wsPath)}
            onWorkspaceConnectors={setConnectorsWs}
          />
          {updateOffer && (
            <button
              className="btn-primary upd-banner"
              onClick={() => useStore.getState().openUpdateCheck()}
            >
              <IconUpdate size={15} />
              <span>
                {updateOffer.status === 'restart-required'
                  ? `Koloft ${updateOffer.installed} installed · restart`
                  : `Koloft ${updateOffer.latest} available`}
              </span>
              <IconChevronRight size={15} />
            </button>
          )}
          {notesWs && (
            <div
              className={'gutter-h' + (nbDragging ? ' active' : '') + (notesFolded ? ' idle' : '')}
              style={{ height: DOCK_GUTTER_PX }}
              onMouseDown={notesFolded ? undefined : startNotesResize}
              title={notesFolded ? undefined : 'Drag to resize notes'}
            />
          )}
          <NotesIsland
            ref={notesRef}
            wsPath={notesWs}
            height={dockHeight ? clampNotesHeight(notesHeight, notesRoom) : notesHeight}
            folded={notesFolded}
            focusNonce={notesFocus}
            onToggleFold={() => {
              const folding = !notesFolded
              setNotesFocus(0)
              setNotesFolded(folding)
              if (folding) returnFocus()
            }}
            onReturnFocus={returnFocus}
          />
        </div>
        <div className="side-me">
          <TopbarUsage />
          <button
            className={'tb-ico' + (asksWhatIsNext ? ' on' : '')}
            onClick={() => {
              const on = !asksWhatIsNext
              setSettings({ ...useStore.getState().settings, sessionsAskWhatIsNext: on })
              void window.api.settings.set({ sessionsAskWhatIsNext: on })
            }}
            title={
              asksWhatIsNext
                ? 'Sessions ask you what’s next after each turn — click to stop (open sessions stop fully once restarted)'
                : 'Have sessions ask you what’s next after each turn'
            }
            aria-label="Sessions ask what’s next"
            aria-pressed={asksWhatIsNext}
          >
            <IconAskWhatIsNext size={20} />
          </button>
          <button
            className={'tb-ico' + (keepAwake ? ' on' : '')}
            onClick={() => {
              const on = !keepAwake
              setSettings({ ...useStore.getState().settings, keepAwake: on })
              void window.api.settings.set({ keepAwake: on })
            }}
            title={keepAwake ? 'Keeping Mac awake — click to allow sleep' : 'Keep Mac awake'}
            aria-label="Keep Mac awake"
            aria-pressed={keepAwake}
          >
            <IconKeepAwake size={20} />
          </button>
          <button
            className="tb-ico"
            onClick={() => setSettingsOpen(true)}
            title="Settings"
            aria-label="Settings"
          >
            <IconSettings size={20} />
          </button>
        </div>
        <div
          className={'side-grip' + (sbDragging ? ' active' : '')}
          onMouseDown={startSidebarResize}
          title="Drag to resize sidebar"
        />
      </div>
      {/* PLATFORM§10 */}
      {(sbDragging || nbDragging || vDragging) && <div className="drag-overlay" />}
      <div className="center" ref={centerRef}>
        <OpenCentrePage />
        <div className="center-row">
          {sidebarHidden && panelFull && <div className="wb-full-drag" />}
          <div className="term-col" style={{ display: panelFull ? 'none' : undefined }}>
            <div className="center-top">
              <WorldClock />
            </div>
            <div className="island flat term-island">
              {signInTabId && activeTab?.id === signInTabId && (
                <div className="wb-bar">
                  <span className="wb-title">
                    <span className="nm">{activeTab.title}</span>
                  </span>
                  <button className="mini" onClick={() => closeTab(signInTabId)}>
                    Cancel
                  </button>
                </div>
              )}
              {activeConnectorSetup && (
                <div className="wb-bar connector-setup-bar" role="status">
                  <span className="wb-title">
                    {activeConnectorSetup.completed ? (
                      <>
                        <span className="acct-badge good">Connected</span>
                        <span className="nm">{activeConnectorSetup.completed.label}</span>
                      </>
                    ) : (
                      <>
                        <span className="nm">
                          {activeTab?.title ?? activeConnectorSetup.connectorName}
                        </span>
                        <span className="acct-note">
                          Guided setup · Koloft locks the credential
                        </span>
                      </>
                    )}
                  </span>
                  {activeConnectorSetup.completed ? (
                    <button
                      className="btn-primary mini"
                      onClick={() => closeTab(activeConnectorSetup.tabId)}
                    >
                      Close setup tab
                    </button>
                  ) : (
                    <button className="mini" onClick={() => closeTab(activeConnectorSetup.tabId)}>
                      Cancel
                    </button>
                  )}
                </div>
              )}
              {onScreen && activeTab?.ended?.why && (
                <EndedBar
                  key={activeTab.id}
                  tabId={activeTab.id}
                  why={activeTab.ended.why.onItsBar}
                />
              )}
              <div className="terminals">
                {tabs.flatMap((t) => {
                  const overTerminal = overTerminalOf(t.id)
                  const instructionAsk = instructionAskOf(instructionAsks, t.id)
                  const asked = !!overTerminal || !!instructionAsk
                  return [
                    t.ghost && (
                      <div
                        key={t.ghost}
                        className="term-wrap"
                        style={{
                          display:
                            (t.id === shown.id || t.ghost === shown.id) && !t.wakeOverdue
                              ? 'block'
                              : 'none'
                        }}
                        onMouseDown={focusTuiFromMargin}
                      >
                        <TerminalView
                          id={t.ghost}
                          active={(t.id === shown.id || t.ghost === shown.id) && !t.wakeOverdue}
                          scrollbar={false}
                          focusSignal={tuiFocus}
                          maxCols={CENTER_TERMINAL_MAX_COLS}
                          copiesToClipboard={isRemoteKey(t.cwd)}
                          fileLinksFrom={{ tabId: t.id, cwd: t.cwd }}
                        />
                      </div>
                    ),
                    <div
                      key={t.id}
                      className="term-wrap"
                      style={{
                        display: t.id === shown.id ? 'block' : 'none',
                        visibility: t.ghost && !t.wakeOverdue ? 'hidden' : undefined
                      }}
                      onMouseDown={focusTuiFromMargin}
                    >
                      <TerminalView
                        id={t.id}
                        active={t.id === shown.id && (!t.ghost || !!t.wakeOverdue)}
                        scrollbar={false}
                        maxCols={CENTER_TERMINAL_MAX_COLS}
                        copiesToClipboard={isRemoteKey(t.cwd)}
                        fileLinksFrom={{ tabId: t.id, cwd: t.cwd }}
                        onUserInput={
                          isSessionKind(t.kind)
                            ? () => window.api.sessions.noteActivity(t.id)
                            : undefined
                        }
                        autoFocus={!asked}
                        focusSignal={asked ? undefined : tuiFocus}
                        onRepainted={() => {
                          if (t.id === activeTabId) setPaintedGen(switchGen)
                        }}
                        onOutput={
                          t.ghost && !t.wakeOverdue ? () => noteWakingOutput(t.id) : undefined
                        }
                      />
                      {t.resuming && coversTerminalWhileResuming(t.kind) && (
                        <ResumingMask title={t.title} />
                      )}
                      {overTerminal?.(t.id === shown.id)}
                      {!overTerminal && instructionAsk && (
                        <InstructionsAskDialog
                          key={instructionAsk.id}
                          ask={instructionAsk}
                          shown={t.id === shown.id}
                          answered={(agreed) => startAgainWithTheAnswer(instructionAsk, agreed)}
                        />
                      )}
                    </div>
                  ]
                })}
                {switching && activeTab && (
                  <ResumingMask
                    title={activeSessionTitle ?? activeTab.title}
                    label={activeTab.resuming ? undefined : 'Loading session…'}
                    late={!activeTab.resuming}
                  />
                )}
                {resumeLaunch && <ResumingMask title={resumeLaunch.title} />}
                {!activeTab &&
                  !resumeLaunch &&
                  (welcomeWs ? (
                    <div className="w-empty" tabIndex={-1}>
                      <div className="big">{basename(welcomeWs.workspace.path)}</div>
                      <div className="quiet">{welcomeQuietLine(welcomeRunning)}</div>
                      <WelcomeLaunch wsPath={welcomeWs.workspace.path} onStart={startIn} />
                      {welcomeWs.workspace.isGit && (
                        <button
                          className="mini"
                          onClick={() => requestNew('worktree', welcomeWs.workspace.path)}
                        >
                          New worktree session…
                        </button>
                      )}
                      {recentRows.length > 0 && (
                        <div className="recent-list">
                          <div className="recent-hd">Recent</div>
                          {recentRows.map((r) => (
                            <div
                              key={r.id}
                              className="recent-row"
                              title={
                                relTime(r.mtime, Date.now()) +
                                (r.invalidCwd
                                  ? ' — worktree deleted; click to rebuild and resume'
                                  : ' — click to resume')
                              }
                              onClick={() => resumeRecent(r)}
                            >
                              <div className="ws-tab-main">
                                <span className="ws-tab-title">{r.title}</span>
                              </div>
                              <div className="ws-tab-sub">
                                <SessionBackendIcon backend={r.backendId} />
                                <span>{r.worktree}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      {!welcomeWs.rows.length && welcomeWs.workspace.hasHistory && (
                        <PastSessions
                          key={welcomeWs.workspace.path}
                          wsPath={welcomeWs.workspace.path}
                          onRestore={restoreRow}
                          onShowAll={() => setRestoreWs(welcomeWs.workspace.path)}
                        />
                      )}
                    </div>
                  ) : (
                    <div className="w-empty">
                      <div className="big">No workspace yet</div>
                      <div className="quiet">Pick a folder to manage sessions in.</div>
                      <button
                        className="btn-primary"
                        style={{ marginTop: 6 }}
                        onClick={() => void addWorkspace()}
                      >
                        Choose Folder…
                      </button>
                      <div className="quiet key">⇧⌘O</div>
                      <button className="mini" onClick={() => setRemoteDialog(true)}>
                        Remote directory<span className="tag">alpha</span>…
                      </button>
                    </div>
                  ))}
              </div>
              <PartsAt place="below-terminal" />
            </div>
          </div>
          {panelShown && !panelFull && (
            <div
              className={'gutter-v' + (vDragging ? ' active' : '')}
              onMouseDown={startVResize}
              title="Drag to resize"
            />
          )}
          {/* PLATFORM§9 */}
          {panelMounted && (
            <div
              className={
                'island wb-col' +
                (panelShown ? '' : ' off') +
                (panelFull ? ' full' : '') +
                (guestLit ? ' caret' : '') +
                (staged ? ' staged' : '')
              }
              ref={panelRef}
              // ADR-0011
              style={{
                ['--wb-w' as string]: `${shownWidth.current || panelWidth}px`,
                ...(panelFull
                  ? { flex: '1 1 auto' }
                  : panelShown
                    ? { width: liveWidth.current ?? panelWidth }
                    : staged
                      ? {
                          width: FIXED_VIEWPORT_FOR_OFFSCREEN_DRIVEN_PAGE.width,
                          height: FIXED_VIEWPORT_FOR_OFFSCREEN_DRIVEN_PAGE.height
                        }
                      : { width: 0 })
              }}
            >
              <WorkbenchPane
                tabId={panelTab ?? null}
                states={workbench}
                liveTabs={liveTabs}
                visible={panelOnScreen}
                full={panelFull}
                command={panelCmd}
                dialogs={pageDialogs}
                treeRoot={fileTreeRoot}
                activeTabId={landedTab?.id ?? null}
                onUpdate={updateWorkbenchTabs}
                onEvicted={onPanelTabEvicted}
                onExternalOpen={window.api.browser.openExternal}
                onCertProceed={window.api.browser.certProceed}
                onDialogAnswer={answerBrowserDialog}
                onToggleFull={toggleFull}
                panelFocus={panelFocus}
                onEscapeFellThrough={onPanelEscapeFellThrough}
                onReturnFocus={returnFocus}
                pinned={cdpAttached}
                tabForSession={panelTabForSession}
                cdpOps={cdpOps}
                onCdpDone={dropCdpOp}
                onCdpCreate={createCdpTab}
              />
              {switching && workbenchReadGen !== switchGen && !staged && activeTab && (
                <ResumingMask
                  title={activeSessionTitle ?? activeTab.title}
                  label="Loading session…"
                  late
                />
              )}
            </div>
          )}
          {panelTab &&
            previewSlot &&
            (previewShown ? (
              <WorkbenchPreview
                tabId={panelTab}
                root={fileTreeRoot}
                width={PREVIEW_CARD_WIDTH_PX}
              />
            ) : (
              <div className="wb-peek-slot" style={{ width: PREVIEW_CARD_WIDTH_PX }} />
            ))}

          <div className="aux-icons">
            {(!landedTab || hasWorkbench(landedTab)) && (
              <button
                className={'aux-ico wb-toggle' + (panelShown ? ' on' : '')}
                aria-disabled={!panelReady}
                onClick={toggleWorkbench}
                title="Workbench (⇧⌘B)"
                aria-label="Workbench"
              >
                <IconSidebarRight size={18} />
              </button>
            )}
          </div>
        </div>
      </div>
      {/* PLATFORM§24 */}
      <button
        className={'aux-ico sb-toggle' + (sidebarHidden ? '' : ' on')}
        onClick={toggleSidebar}
        title="Sidebar (⌘B)"
        aria-label="Sidebar"
        aria-pressed={!sidebarHidden}
      >
        <IconSidebarLeft size={18} />
      </button>
      {waitingCount > 0 && (
        <button
          className="aux-ico waiting-bell"
          onClick={visitNextAsking}
          title={`${sessionsNeedYou(waitingCount)} — click for the next one (⌘J)`}
          aria-label="Next waiting session"
        >
          <IconNotifications size={18} />
          <span className="ws-tab-parked ws-unread-count">{waitingCount}</span>
        </button>
      )}
      {/* ADR-0013 */}
      {createPortal(
        <>
          {paletteOpen && (
            <CommandPalette
              actions={paletteActions()}
              onClose={closePalette}
              onKeysHaveNoPlace={focusTheSessionOnScreen}
              onRouted={paletteRouted}
              onOpenHit={openSearchHit}
              choices={{ local: paletteChoice('local'), ssh: paletteChoice('ssh') }}
            />
          )}
          {newRequest && (
            <NewSessionDialog
              key={newRequest.id}
              mode={newRequest.mode}
              initialPath={newRequest.path}
              rows={workspaceRows}
              onClose={() => setNewRequest(null)}
              onStart={startSession}
              launchLock={newSessionLocked}
              pending={newRequest.pending}
              chosen={newRequest.chosen}
            />
          )}
          {newProject && (
            <NewProjectDialog
              key={newProject.id}
              seed={newProject.seed}
              launchLock={newSessionLocked}
              onClose={() => setNewProject(null)}
              onStart={startSession}
              onChangeWorkspace={pickWorkspaceForTyped}
            />
          )}
          {restoreWs && workspaceRows.some((w) => w.workspace.path === restoreWs) && (
            <RestoreDialog
              key={restoreWs}
              wsPath={restoreWs}
              onClose={() => setRestoreWs(null)}
              onRestore={(row) => {
                setRestoreWs(null)
                restoreRow(row)
              }}
            />
          )}
          {remoteDialog && (
            <RemoteWorkspaceDialog
              onAdd={(key) => void addRemoteWorkspace(key)}
              onClose={() => setRemoteDialog(false)}
            />
          )}
          {defaultsOf && (
            <SessionDefaultsDialog
              key={`${defaultsOf.wsPath}\n${defaultsOf.backend ?? ''}`}
              wsPath={defaultsOf.wsPath}
              backend={defaultsOf.backend}
              onClose={() => useStore.getState().setSessionDefaultsOf(null)}
            />
          )}
          {projectSettingsAsks.length > 0 && (
            <WorkspaceProjectSettingsDialog
              asks={projectSettingsAsks}
              onDone={() => setProjectSettingsAsks([])}
            />
          )}
          {connectorsWs && (
            <WorkspaceConnectorsDialog
              key={connectorsWs}
              wsPath={connectorsWs}
              onClose={() => setConnectorsWs(null)}
            />
          )}
          <ResumeDialog />
          <CloseSessionDialog />
          <FullCloseDialog />
          <SettingsModal />
          <UpdateModal />
          <PartsAt place="dialog" />
          {welcomeOpen && (
            <Welcome
              onAddFolder={addWorkspace}
              onAddRemote={() => setRemoteDialog(true)}
              onStart={startFromWelcome}
            />
          )}
          <SkipAsksDialog />
          <UnsavedDialog />
          <QuitDialog />
          {toast ? (
            <div
              className={'toast' + (toastReveal ? ' link' : '')}
              onClick={() => {
                if (toastReveal) window.api.os.reveal(toastReveal)
                dismissToast()
              }}
            >
              <span className="toast-msg">{toast}</span>
            </div>
          ) : (
            shownNotice && (
              <div
                className={'toast notice' + (onScreen && activeTab?.ended?.why ? ' below-bar' : '')}
                role="alert"
              >
                <span className="toast-msg" title={shownNotice.text}>
                  {shownNotice.text}
                </span>
                {shownNotice.button && (
                  <button className="mini" onClick={shownNotice.button.press}>
                    {shownNotice.button.label}
                  </button>
                )}
                <span
                  className="modal-close"
                  role="button"
                  aria-label="Close"
                  onClick={shownNotice.close}
                >
                  <IconClose size={14} />
                </span>
              </div>
            )
          )}
          {windowDialog && (
            <BrowserModal
              key={windowDialog.id}
              dialog={windowDialog}
              onAnswer={answerBrowserDialog}
            />
          )}
          {extAsks[0] && (
            <ExtensionConfirm
              key={extAsks[0].id}
              request={extAsks[0]}
              onAnswer={(id, granted) => {
                setExtAsks((q) => q.filter((r) => r.id !== id))
                window.api.extensions.answerPermissionRequest(id, granted)
              }}
            />
          )}
        </>,
        document.body
      )}
      {overlay?.open && <BrowserOverlay url={overlay.url} onClose={closeOverlay} />}
      {hint && <Hint {...hint} />}
    </div>
  )
}
