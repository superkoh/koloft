import { BACKEND_LABEL, identityOf, sourceOf } from '@shared/sessionBackend'
import {
  hasWorkbench,
  ipcErrorText,
  isSessionKind,
  resumeFailureMessage,
  type SessionBackend
} from './agentUi'
import { create } from 'zustand'
import { CARRY_ON } from '@core/sessionMessages'
import type { ChoiceAnswer, InboxAnswers, InboxSnapshot } from '@shared/inbox'
import type { InstructionAskView } from '@plugins/sessions/shared/instructionAsks'
import { DEFAULT_SETTINGS } from '@shared/settingsOps'
import { hasUsableAccount } from '@shared/accountUsage'
import {
  DEFAULT_TERMINAL_TITLE,
  START_CALLED_OFF,
  type AccountView,
  type AdoptableTab,
  type ShellTabBack,
  type ArtifactView,
  type AttentionEvent,
  type BaseChoice,
  type BrowserAuthChallenge,
  type BrowserJsDialog,
  type SessionWorkbenchState,
  type AccountKind,
  type LoginProgress,
  type LeftoverProcess,
  type MachineState,
  type CreateTabOptions,
  type SessionInfo,
  type SessionRow,
  type TabKind,
  type Settings,
  type ReleaseNotes,
  type UpdateCheckResult,
  type WorkspaceRows,
  type BackendId,
  type QuitQuestion
} from '@shared/types'
import type { ModelSetting, Notice } from '@shared/pickAgain'
import { BUTLER_PANE } from './components/settings/settingsNav'
import { basename } from '@shared/preview'
import { resolveOnHost } from '@shared/remoteKey'
import { routeFor } from '@shared/browserRoute'
import type { LoginFlowState } from './components/settings/loginFlow'
import { bringWhatWasKeptForMovedFolders, type FilesTab } from './components/filesModel'
import type { ResumeDialogState } from './resumeFlow'
import { endedNoticeText, type FullCloseTarget, type WhyItEnded } from './closeSession'
import { endEditsOf, rekeyOwner } from './editRegistry'
import {
  endedTabsLiveElsewhere,
  everyWorkspaceRows,
  selectionRoot,
  shownTitle,
  welcomeTarget,
  workspaceOfRow
} from './sessionRows'
import { inRoot } from './browseModel'
import { tabsWithAPopupOpen } from './guestElements'
import {
  activateTab as activateWbTab,
  closeTab as closeWbTab,
  cwdFallbackNotice,
  emptyTabSet,
  FILES_TAB_ID,
  KIND_TAB_CAP,
  openTab,
  persistTabs,
  popupsIn,
  restoreTabSet,
  retitleTab,
  tabLabel,
  TERM_SPAWN_FAILED_NOTICE,
  TERMINAL_CAP_NOTICE,
  type WorkbenchTabSet
} from './components/workbenchTabs'
import {
  DEFAULT_PANEL_OPEN,
  isWorkspaceWorkbenchKey,
  workspaceWorkbenchKey
} from '@shared/workbenchState'
import type { SettingsPaneId } from '@shared/paletteFeatures'

export interface Tab {
  id: string
  kind: TabKind
  title: string
  cwd: string
  sessionId?: string
  alive: boolean
  resuming?: boolean
  respawning?: true
  jobId?: string
  asleep?: true
  ghost?: string
  wakeOverdue?: true
  launch?: CreateTabOptions
  ended?: TabEnded
}

export interface TabEnded {
  note: string
  row: SessionRow
  wsPath: string
  why?: WhyItEnded
  overseer?: true
}

export interface OpenFile {
  src: string
  label: string
  line?: number
  source?: 'intercept'
  view?: ArtifactView
  unseen?: true
  openedAt?: number
}

export type UpdatePhase =
  'checking' | 'available' | 'current' | 'restart-required' | 'downloading' | 'error'

export interface UpdateState {
  open: boolean
  phase: UpdatePhase
  current?: string
  installed?: string
  latest?: string
  releases?: ReleaseNotes[]
  omittedReleases?: number
  htmlUrl?: string
  percent?: number
  restarting?: boolean
  error?: string
}

export type SettingsFocus = 'git-accounts' | 'git-token' | null

interface AppState {
  tabs: Tab[]
  activeTabId: string | null
  sessions: SessionInfo[]
  leftovers: Record<string, LeftoverProcess[]>
  attention: AttentionEvent[]
  instructionAsks: InstructionAskView[]
  pageAsks: readonly { tabId: string }[]
  inbox: InboxSnapshot
  inboxAnswers: Record<string, InboxAnswers>
  centrePage: string | null
  revealRow: { tabId: string } | null
  settings: Settings
  settingsOpen: boolean
  settingsPane: SettingsPaneId | null
  settingsNavSeq: number
  settingsFocus: SettingsFocus
  welcomeActive: boolean
  welcomeReplay: boolean
  accounts: AccountView[] | null
  signIn: { tabId: string; backToSettings: boolean } | null
  accountLogin: LoginFlowState | null
  openFiles: Record<string, OpenFile | null>
  workbenchWidth: number
  workbenchWidths: Record<string, number>
  sidebarWidth: number
  notesHeight: number
  workspaceRows: WorkspaceRows[]
  claimedWorkspaces: WorkspaceRows[]
  toast: string | null
  toastReveal: string | null
  notice: Notice | null
  pickAgain: ModelSetting | null
  sessionDefaultsOf: { wsPath: string; backend?: BackendId } | null
  workbenchOpen: Record<string, boolean>
  workbench: Record<string, WorkbenchTabSet>
  workbenchFetched: Record<string, true>
  workbenchLoad: Record<string, { tabId: string; nonce: number }>
  agentOpen: { ownerTabId: string; tabId: string; nonce: number } | null
  filesReveal: Record<string, { nonce: number; view: FilesTab }>
  changesBase: Record<string, BaseChoice>
  workbenchFull: boolean
  overlay: { url: string; unread: boolean; open: boolean } | null
  cdpAttached: Record<string, string[]>
  followsAgentBrowser: Record<string, true>
  overlayDialog: BrowserJsDialog | BrowserAuthChallenge | null
  termFocus: { ptyId: string; n: number }
  partsShown: Readonly<Record<string, boolean>>
  lastWsPath: string | null
  selectedWs: string | null
  update: UpdateState
  updateOffer: UpdateCheckResult | null
  setUpdateOffer: (offer: UpdateCheckResult | null) => void
  resumeDialog: ResumeDialogState | null
  resumeLaunch: { id: string; title: string } | null
  machine: MachineState | null
  closeConfirm: {
    tabId: string
    title: string
    status: 'working' | 'approval'
    also?: string[]
    unsaved?: {
      files: string[]
      discard(): void
      save(): Promise<boolean>
    }
  } | null
  fullClose: (FullCloseTarget & { left: string[] | null }) | null
  quitAsked: (QuitQuestion & { beforeQuitting?: () => void }) | null
  unsavedPrompt: {
    files: string[]
    lost?: number
    ended?: string
    onCancel(): void
    onDiscard(): void
    onSave(): void | Promise<void>
  } | null
  orphanConfirm: string | null

  addTab: (t: Tab) => void
  addTabQuiet: (t: Tab) => void
  setMachine: (s: MachineState | null) => void
  adoptTabs: (tabs: AdoptableTab[], activeTabBeforeReload: string | null) => void
  removeTab: (id: string) => void
  closeTab: (id: string) => void
  setActive: (id: string) => void
  setTabTitle: (id: string, title: string) => void
  setTabAlive: (id: string, alive: boolean) => void
  keepEndedTab: (id: string, note: string, why?: WhyItEnded) => boolean
  endedTabsToTell: { id: string; seen: boolean }[]
  sawEndedTab: (id: string) => void
  dismissEndedTabs: () => void
  setTabAsleep: (id: string) => void

  activateTab: (id: string) => void
  revealTab: (id: string) => void
  restartActiveSession: (saidIfItMustWait?: string) => void

  setSessions: (s: SessionInfo[]) => void
  setLeftovers: (l: Record<string, LeftoverProcess[]>) => void
  setAttention: (pending: AttentionEvent[]) => void
  setInstructionAsks: (asks: InstructionAskView[]) => void
  setPageAsks: (asks: readonly { tabId: string }[]) => void
  setInbox: (inbox: InboxSnapshot) => void
  setInboxAnswer: (card: string, block: string, value: ChoiceAnswer | string) => void
  setCentrePage: (id: string | null) => void
  setSettings: (s: Settings) => void
  setSettingsOpen: (open: boolean) => void
  openSettingsPane: (pane: SettingsPaneId) => void
  setSettingsFocus: (focus: SettingsFocus) => void
  gitAccountsMachine: string | undefined
  openGitAccounts: (focus?: 'git-token', machine?: string) => void
  setWelcomeActive: (on: boolean) => void
  setWelcomeReplay: (on: boolean) => void
  setAccounts: (accounts: AccountView[]) => void
  showSignInTab: (tabId: string) => void
  openSignInTab: (tab: { tabId: string; cwd: string }, title: string) => void
  beginLogin: (kind: AccountKind, reauthName?: string) => void
  setLoginProgress: (p: LoginProgress) => void
  clearLogin: () => void
  setOpenFile: (f: OpenFile | null, tabId?: string) => void
  openChanges: (tabId: string) => void
  setChangesBase: (tabId: string, base: BaseChoice) => void
  setWorkbenchWidth: (w: number) => void
  setTabWorkbenchWidth: (tabId: string, w: number) => void
  setSidebarWidth: (w: number) => void
  setNotesHeight: (h: number) => void
  setWorkspaceRows: (rows: WorkspaceRows[]) => void
  showToast: (msg: string, reveal?: string) => void
  dismissToast: () => void
  showNotice: (notice: Notice) => void
  dismissNotice: () => void
  openModelSetting: (opens: NonNullable<Notice['opens']>) => void
  pickedAgain: () => void
  setSessionDefaultsOf: (of: AppState['sessionDefaultsOf']) => void
  setResumeDialog: (d: ResumeDialogState | null) => void
  setResumeLaunch: (l: AppState['resumeLaunch']) => void
  setCloseConfirm: (c: AppState['closeConfirm']) => void
  setFullClose: (c: AppState['fullClose']) => void
  setUnsavedPrompt: (p: AppState['unsavedPrompt']) => void
  setQuitAsked: (question: AppState['quitAsked']) => void
  setOrphanConfirm: (rowId: string | null) => void

  ensureWorkbench: (tabId: string) => Promise<void>
  setWorkbenchState: (tabId: string, state: SessionWorkbenchState) => void
  setWorkbenchOpen: (tabId: string, open: boolean) => void
  updateWorkbenchTabs: (
    tabId: string,
    update: (prev: WorkbenchTabSet) => WorkbenchTabSet,
    after?: () => void
  ) => void
  openWorkbenchTarget: (
    tabId: string,
    opts: {
      url: string
      source: 'agent' | 'user'
      fromShim?: boolean
      sourceTabId?: string
      sourcePath?: string
      popup?: number
    }
  ) => void
  setWorkbenchFull: (on: boolean) => void
  landOverlay: (url: string, presentation: 'now' | 'background') => void
  showOverlay: () => void
  closeOverlay: () => void
  setOverlayDialog: (d: BrowserJsDialog | BrowserAuthChallenge | null) => void
  setCdpAttached: (sessionId: string, targetIds: string[]) => void
  openCdpTab: (tabId: string, url: string, popup?: number) => Promise<string | null>
  followAgentBrowser: (tabId: string) => void
  setLastWsPath: (p: string) => void
  selectWorkspace: (path: string) => void
  selectAddedWorkspace: (path: string) => void

  focusPanelTerm: (ptyId: string) => void

  setPartShown: (part: string, on: boolean) => void
  openTerminalTab: (tabId: string) => void
  adoptTerminalTab: (shell: ShellTabBack) => void
  closeTerminalTab: (ptyId: string) => void
  terminalExited: (ptyId: string) => boolean
  setTermTabProcess: (ptyId: string, name: string) => void
  setTermTabCwd: (ptyId: string, cwd: string) => void

  openUpdateCheck: () => void
  startUpdateDownload: () => void
  setUpdate: (patch: Partial<UpdateState>) => void
}

export function tabEvictedNotice(title: string): string {
  return `Closed ${title} — ${KIND_TAB_CAP} tabs is this session's limit per kind`
}

const everBoundSession = new Set<string>()
const lastSessionId = new Map<string, string>()
const lastSessionFolder = new Map<string, string>()
const promptShownBeforeBind = new Set<string>()
const watchedSessionEndedIn = new Set<string>()
const agentBeforeSessionEnded = new Map<
  string,
  Pick<Tab, 'kind' | 'title'> & { openFile?: OpenFile | null; overseer?: true }
>()
const restarting = new Set<string>()
const restartedPtys = new Set<string>()
const RESTART_COOLDOWN_MS = 1000
const NO_CONVERSATION_LIVE_NOTICE = 'Nothing to restart yet — this session has no conversation.'
const NO_CONVERSATION_DEAD_NOTICE = 'Nothing to resume — this session never had a conversation.'
const RELAUNCH_REFUSED_NOTICE = 'Could not start the session again'
const restoreLaunches = new Set<string>()
const TOAST_STAYS_AT_LEAST_MS = 4000
const TOAST_STAYS_AT_MOST_MS = 15_000
const READING_A_CHARACTER_TAKES_MS = 50
let toastTimer: ReturnType<typeof setTimeout> | null = null
const closedTermPtys = new Set<string>()
// PLATFORM§29
const adoptedNudgePending = new Set<string>()
export function consumeAdoptedNudge(id: string): boolean {
  return adoptedNudgePending.delete(id)
}
function terminalOwner(s: AppState, ptyId: string): string | undefined {
  for (const [tabId, set] of Object.entries(s.workbench)) {
    if (set.tabs.some((t) => t.kind === 'terminal' && t.id === ptyId)) return tabId
  }
  return undefined
}

const shellsWaitingForTheirTab = new Map<string, ShellTabBack>()

function shellsWaitingFor(tabId: string): ShellTabBack[] {
  return [...shellsWaitingForTheirTab.values()].filter((s) => s.ownerTabId === tabId)
}

function terminalsOf(s: AppState, tabId: string): string[] {
  const waiting = shellsWaitingFor(tabId).map((shell) => shell.id)
  for (const id of waiting) shellsWaitingForTheirTab.delete(id)
  return [
    ...(s.workbench[tabId]?.tabs ?? []).filter((t) => t.kind === 'terminal').map((t) => t.id),
    ...waiting
  ]
}

function killTerminalsOf(tabId: string): string[] {
  const ids = terminalsOf(useStore.getState(), tabId)
  for (const id of ids) {
    closedTermPtys.add(id)
    window.api.terminal.kill(id)
  }
  return ids
}

function rowOfTab(
  s: Pick<AppState, 'workspaceRows' | 'claimedWorkspaces'>,
  tab: Tab
): { row: SessionRow; wsPath: string } | undefined {
  const cwd = tab.launch?.cwd ?? tab.cwd
  const wsPath = everyWorkspaceRows(s)
    .map((w) => w.workspace.path)
    .filter((p) => inRoot(cwd, p))
    .sort((a, b) => b.length - a.length)[0]
  if (!wsPath || !isSessionKind(tab.kind)) return undefined
  return {
    wsPath,
    row: {
      id: tab.id,
      title: tab.title,
      worktree: tab.launch?.worktree ?? (cwd === wsPath ? 'main' : basename(cwd)),
      cwd,
      running: false,
      invalidCwd: false,
      mtime: Date.now(),
      ...sourceOf(tab.kind, wsPath)
    }
  }
}

export function notePromptBeforeBind(tabId: string, shown: boolean): void {
  if (shown) promptShownBeforeBind.add(tabId)
  else promptShownBeforeBind.delete(tabId)
}

export function tabEverBound(tabId: string): boolean {
  return lastSessionId.has(tabId)
}

export function tabAsItsAgent(tab: Tab | undefined): Tab | undefined {
  const agent = tab && agentBeforeSessionEnded.get(tab.id)
  return agent
    ? { ...tab, kind: agent.kind, title: agent.title, sessionId: lastSessionId.get(tab.id) }
    : tab
}

export type ClaimsWorkspace = (w: WorkspaceRows) => boolean

let claimsWorkspace: ClaimsWorkspace = () => false

export function keepWorkspacesOutOfTheList(claims: ClaimsWorkspace): void {
  claimsWorkspace = claims
}

const workspaceLastHolding = new Map<string, string>()
const workspacesBeingRemoved = new Set<string>()

export function removeWorkspaceForGood(path: string): Promise<void> {
  workspacesBeingRemoved.add(path)
  return window.api.workspace.removeConfirmed(path).catch((e: unknown) => {
    workspacesBeingRemoved.delete(path)
    throw e
  })
}

function workspaceByRowOf(s: AppState, tabId: string): string | null {
  const rowId = boundSessionId(s, tabId) ?? lastSessionId.get(tabId) ?? tabId
  return workspaceOfRow(everyWorkspaceRows(s), rowId)
}

function noteWhereTabsAre(s: AppState): void {
  for (const t of s.tabs) {
    const at = workspaceByRowOf(s, t.id)
    if (at) workspaceLastHolding.set(t.id, at)
  }
}

function workspaceToLandOn(s: AppState, tabId: string): string | null {
  const leaving = s.tabs.find((t) => t.id === tabId)
  const watched =
    s.activeTabId === tabId &&
    !s.centrePage &&
    (isSessionKind(leaving?.kind) || watchedSessionEndedIn.has(tabId)) &&
    !!(leaving?.sessionId || lastSessionId.get(tabId) || promptShownBeforeBind.has(tabId))
  if (!watched || !leaving) return null
  const agent = tabAsItsAgent(leaving)
  const wsPath =
    leaving.ended?.wsPath ??
    workspaceByRowOf(s, tabId) ??
    workspaceLastHolding.get(tabId) ??
    (agent && rowOfTab(s, agent)?.wsPath)
  const listed = s.workspaceRows.some((w) => w.workspace.path === wsPath && !w.workspace.missing)
  return wsPath && listed && !workspacesBeingRemoved.has(wsPath) ? wsPath : null
}

function samePersistedTabs(a: WorkbenchTabSet, b: WorkbenchTabSet): boolean {
  const x = persistTabs(a)
  const y = persistTabs(b)
  if (x.length !== y.length) return false
  return x.every((t, i) => {
    const o = y[i]
    return (
      t.kind === o.kind &&
      t.title === o.title &&
      t.url === o.url &&
      t.path === o.path &&
      t.view === o.view
    )
  })
}

const workbenchFetches = new Map<string, Promise<void>>()

function movedKey<T>(m: Record<string, T>, oldId: string, newId: string): Record<string, T> {
  if (!(oldId in m)) return m
  const next = { ...m, [newId]: m[oldId] }
  delete next[oldId]
  return next
}

function panelStateMoved(
  s: AppState,
  oldId: string,
  newId: string
): Pick<
  AppState,
  | 'openFiles'
  | 'workbench'
  | 'workbenchOpen'
  | 'workbenchFetched'
  | 'changesBase'
  | 'workbenchWidths'
  | 'followsAgentBrowser'
> {
  return {
    openFiles: movedKey(s.openFiles, oldId, newId),
    workbench: movedKey(s.workbench, oldId, newId),
    workbenchOpen: movedKey(s.workbenchOpen, oldId, newId),
    workbenchFetched: movedKey(s.workbenchFetched, oldId, newId),
    changesBase: movedKey(s.changesBase, oldId, newId),
    workbenchWidths: movedKey(s.workbenchWidths, oldId, newId),
    followsAgentBrowser: movedKey(s.followsAgentBrowser, oldId, newId)
  }
}

function workbenchStateDropped(
  s: AppState,
  ids: string[]
): Pick<
  AppState,
  | 'openFiles'
  | 'changesBase'
  | 'workbench'
  | 'workbenchOpen'
  | 'workbenchFetched'
  | 'workbenchWidths'
  | 'workbenchLoad'
  | 'filesReveal'
  | 'followsAgentBrowser'
> {
  const without = <T>(m: Record<string, T>): Record<string, T> => {
    const next = { ...m }
    for (const id of ids) delete next[id]
    return next
  }
  return {
    openFiles: without(s.openFiles),
    changesBase: without(s.changesBase),
    workbench: without(s.workbench),
    workbenchOpen: without(s.workbenchOpen),
    workbenchFetched: without(s.workbenchFetched),
    workbenchWidths: without(s.workbenchWidths),
    workbenchLoad: without(s.workbenchLoad),
    filesReveal: without(s.filesReveal),
    followsAgentBrowser: without(s.followsAgentBrowser)
  }
}

function tabStateMoved(oldId: string, newId: string, sessionId?: string): void {
  const parked = workbenchParked.get(oldId)
  if (parked) {
    workbenchParked.delete(oldId)
    workbenchParked.set(newId, parked)
  }
  rekeyOwner(oldId, newId)
  for (const shell of shellsWaitingFor(oldId))
    useStore.getState().adoptTerminalTab({ ...shell, ownerTabId: newId })
  window.api.tabs.moved(oldId, newId)
  everBoundSession.delete(oldId)
  lastSessionId.delete(oldId)
  lastSessionFolder.delete(oldId)
  promptShownBeforeBind.delete(oldId)
  watchedSessionEndedIn.delete(oldId)
  workspaceLastHolding.delete(oldId)
  agentBeforeSessionEnded.delete(oldId)
  if (sessionId !== undefined) lastSessionId.set(newId, sessionId)
}

export function endedTabsStillToTell(
  s: Pick<AppState, 'endedTabsToTell' | 'tabs'>
): AppState['endedTabsToTell'] {
  const still = s.endedTabsToTell.filter(({ id }) => s.tabs.some((t) => t.id === id && t.ended))
  return still.some(({ seen }) => !seen) ? still : []
}

export function endedTabsNotice(s: AppState): string | undefined {
  const told = new Set(endedTabsStillToTell(s).map((t) => t.id))
  if (told.size === 0) return undefined
  const rows = everyWorkspaceRows(s).flatMap((w) => w.rows)
  return endedNoticeText(
    s.tabs.flatMap(({ id, ended }) => {
      if (!ended?.why || !told.has(id)) return []
      const row = rows.find((r) => r.id === ended.row.id) ?? ended.row
      const live = s.sessions.find((x) => x.tabId === id)
      return [{ title: shownTitle(row.title, live?.title), why: ended.why }]
    })
  )
}

function shownTab(id: string): { activeTabId: string; resumeLaunch: null; centrePage: null } {
  return { activeTabId: id, resumeLaunch: null, centrePage: null }
}

function takeOverTab(old: Tab, t: Tab, select: boolean): void {
  const next = old.asleep ? { ...t, title: old.title || t.title, ghost: old.id } : t
  useStore.setState((s) => ({
    tabs: s.tabs.map((x) => (x.id === old.id ? next : x)),
    ...(select ? shownTab(t.id) : { activeTabId: s.activeTabId === old.id ? t.id : s.activeTabId }),
    ...panelStateMoved(s, old.id, t.id)
  }))
  tabStateMoved(old.id, t.id, t.sessionId)
}

// CC§9
const A_WAKING_SCREEN_STILL_THIS_LONG_IS_WAITING_FOR_THE_OWNER_MS = 2000
const wakeQuietTimers = new Map<string, ReturnType<typeof setTimeout>>()

export function noteWakingOutput(tabId: string): void {
  clearTimeout(wakeQuietTimers.get(tabId))
  wakeQuietTimers.set(
    tabId,
    setTimeout(() => {
      wakeQuietTimers.delete(tabId)
      useStore.setState((s) =>
        s.tabs.some((t) => t.id === tabId && t.ghost && !t.wakeOverdue)
          ? { tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, wakeOverdue: true } : t)) }
          : s
      )
    }, A_WAKING_SCREEN_STILL_THIS_LONG_IS_WAITING_FOR_THE_OWNER_MS)
  )
}

function closedTabOfSameSession(s: Pick<AppState, 'tabs'>, t: Tab): Tab | undefined {
  if (!t.sessionId || s.tabs.some((x) => x.id === t.id)) return undefined
  const closed = s.tabs.filter(
    (x) =>
      !x.alive && !restarting.has(x.id) && (lastSessionId.get(x.id) ?? x.sessionId) === t.sessionId
  )
  return closed.find((x) => x.asleep) ?? closed[0]
}

function keepUnchangedSessions(prev: SessionInfo[], pushed: SessionInfo[]): SessionInfo[] {
  const before = new Map(prev.map((x) => [x.tabId, x]))
  const next = pushed.map((x) => {
    const old = before.get(x.tabId)
    return old && JSON.stringify(old) === JSON.stringify(x) ? old : x
  })
  return next.length === prev.length && next.every((x, i) => x === prev[i]) ? prev : next
}

const keptRowsJson = new WeakMap<WorkspaceRows, string>()

function keepIfSame(old: WorkspaceRows | undefined, pushed: WorkspaceRows): WorkspaceRows {
  const json = JSON.stringify(pushed)
  if (old) {
    let oldJson = keptRowsJson.get(old)
    if (oldJson === undefined) keptRowsJson.set(old, (oldJson = JSON.stringify(old)))
    if (json === oldJson) return old
  }
  keptRowsJson.set(pushed, json)
  return pushed
}

function keepUnchangedWorkspaces(prev: WorkspaceRows[], pushed: WorkspaceRows[]): WorkspaceRows[] {
  const before = new Map(prev.map((w) => [w.workspace.path, w]))
  const next = pushed.map((w) => keepIfSame(before.get(w.workspace.path), w))
  return next.length === prev.length && next.every((w, i) => w === prev[i]) ? prev : next
}

function tabIsWoken(s: Pick<AppState, 'sessions'>, tabId: string): boolean {
  return s.sessions.some((x) => x.tabId === tabId && !!x.sessionId && x.status !== undefined)
}

export function boundSessionId(
  s: Pick<AppState, 'sessions' | 'tabs'>,
  tabId: string
): string | undefined {
  const sess = s.sessions.find((x) => x.tabId === tabId)
  return sess?.sessionId || s.tabs.find((t) => t.id === tabId)?.sessionId || undefined
}

export function workbenchOwnerLive(s: Pick<AppState, 'sessions' | 'tabs'>, tab: Tab): boolean {
  if (!hasWorkbench(tab)) return false
  if (tab.respawning) return true
  const sess = s.sessions.find((x) => x.tabId === tab.id)
  if (sess && !sess.alive) return false
  return !!boundSessionId(s, tab.id)
}

export function tabForSession(
  s: Pick<AppState, 'sessions' | 'tabs'>,
  sessionId: string
): string | undefined {
  if (!sessionId) return undefined
  return s.tabs.find((t) => boundSessionId(s, t.id) === sessionId)?.id
}

export function welcomeWorkbenchKey(
  s: Pick<AppState, 'workspaceRows' | 'lastWsPath' | 'resumeLaunch' | 'welcomeActive'>
): string | undefined {
  if (s.resumeLaunch || s.welcomeActive) return undefined
  const ws = welcomeTarget(s.workspaceRows, s.lastWsPath)
  return ws ? workspaceWorkbenchKey(ws.workspace.path) : undefined
}

export function panelTabId(
  s: Pick<
    AppState,
    'tabs' | 'activeTabId' | 'workspaceRows' | 'lastWsPath' | 'resumeLaunch' | 'welcomeActive'
  >
): string | undefined {
  if (!s.activeTabId) return welcomeWorkbenchKey(s)
  const tab = s.tabs.find((t) => t.id === s.activeTabId)
  return hasWorkbench(tab) ? tab?.id : undefined
}

export function workbenchStoreKey(
  s: Pick<AppState, 'sessions' | 'tabs'>,
  tabId: string
): string | undefined {
  return isWorkspaceWorkbenchKey(tabId) ? tabId : boundSessionId(s, tabId)
}

export function panelIsOpen(
  s: Pick<AppState, 'workbenchOpen'>,
  tabId: string | undefined
): boolean {
  if (!tabId) return false
  return s.workbenchOpen[tabId] === true
}

export function tabOnScreen(
  s: Pick<
    AppState,
    'activeTabId' | 'centrePage' | 'resumeLaunch' | 'workbenchFull' | 'workbenchOpen'
  >
): string | null {
  const id = s.activeTabId
  const behindTheWorkbench = s.workbenchFull && panelIsOpen(s, id ?? undefined)
  return s.centrePage || s.resumeLaunch || behindTheWorkbench ? null : id
}

const workbenchParked = new Map<string, (() => void)[]>()

function parkWorkbench(tabId: string, fn: () => void): void {
  const q = workbenchParked.get(tabId)
  if (q) q.push(fn)
  else workbenchParked.set(tabId, [fn])
}

function runParked(tabId: string): void {
  const q = workbenchParked.get(tabId)
  if (!q) return
  workbenchParked.delete(tabId)
  for (const fn of q) fn()
}

function bindParkedWorkbench(): void {
  if (!workbenchParked.size) return
  const s = useStore.getState()
  for (const tabId of [...workbenchParked.keys()]) {
    if (!s.tabs.some((t) => t.id === tabId)) {
      workbenchParked.delete(tabId)
      continue
    }
    if (!boundSessionId(s, tabId)) continue
    void s.ensureWorkbench(tabId)
  }
}

function workbenchAllowed(
  s: Pick<AppState, 'tabs' | 'workspaceRows'>,
  tabId: string | null | undefined
): boolean {
  if (isWorkspaceWorkbenchKey(tabId))
    return s.workspaceRows.some((w) => workspaceWorkbenchKey(w.workspace.path) === tabId)
  return hasWorkbench(s.tabs.find((t) => t.id === tabId))
}

function whenWorkbenchFetched(tabId: string, fn: () => void, never?: () => void): void {
  const s = useStore.getState()
  if (!workbenchAllowed(s, tabId)) return never?.()
  if (s.workbenchFetched[tabId]) return fn()
  if (!workbenchStoreKey(s, tabId)) return parkWorkbench(tabId, fn)
  void s
    .ensureWorkbench(tabId)
    .catch(() => useStore.getState().ensureWorkbench(tabId))
    .then(fn, () => {
      never?.()
      useStore.getState().showToast('Could not read this session’s panel state — try again.')
    })
}

function writeWorkbench(tabId: string, s: AppState): void {
  const sid = workbenchStoreKey(s, tabId)
  if (!sid) return
  window.api.workbench.setState(sid, {
    open: s.workbenchOpen[tabId] ?? DEFAULT_PANEL_OPEN,
    tabs: persistTabs(s.workbench[tabId] ?? emptyTabSet())
  })
}

function persistWorkbench(tabId: string): void {
  whenWorkbenchFetched(tabId, () => writeWorkbench(tabId, useStore.getState()))
}

let activateOnceSpawned: string | null = null
let selectOnceListed: string | null = null

const isListed = (rows: WorkspaceRows[], path: string | null): boolean =>
  rows.some((w) => w.workspace.path === path)

function landInWorkbench(tabId: string, wbTabId: string): void {
  const s = useStore.getState()
  if (!s.workbenchOpen[tabId]) s.setWorkbenchOpen(tabId, true)
  useStore.setState((st) => ({
    workbenchLoad: {
      ...st.workbenchLoad,
      [tabId]: { tabId: wbTabId, nonce: (st.workbenchLoad[tabId]?.nonce ?? 0) + 1 }
    }
  }))
}

export const useStore = create<AppState>((set, get) => ({
  tabs: [],
  activeTabId: null,
  sessions: [],
  leftovers: {},
  attention: [],
  instructionAsks: [],
  pageAsks: [],
  inbox: { cards: [], ready: [], words: [] },
  inboxAnswers: {},
  centrePage: null,
  revealRow: null,
  settings: DEFAULT_SETTINGS,
  settingsOpen: false,
  settingsPane: null,
  settingsNavSeq: 0,
  settingsFocus: null,
  gitAccountsMachine: undefined,
  welcomeActive: false,
  welcomeReplay: false,
  accounts: null,
  signIn: null,
  accountLogin: null,
  openFiles: {},
  workbenchWidth: DEFAULT_SETTINGS.workbenchWidth,
  workbenchWidths: {},
  sidebarWidth: DEFAULT_SETTINGS.sidebarWidth,
  notesHeight: DEFAULT_SETTINGS.notesHeight,
  workspaceRows: [],
  claimedWorkspaces: [],
  toast: null,
  toastReveal: null,
  notice: null,
  pickAgain: null,
  sessionDefaultsOf: null,
  workbenchOpen: {},
  workbench: {},
  workbenchFetched: {},
  workbenchLoad: {},
  agentOpen: null,
  filesReveal: {},
  changesBase: {},
  workbenchFull: false,
  overlay: null,
  overlayDialog: null,
  cdpAttached: {},
  followsAgentBrowser: {},
  termFocus: { ptyId: '', n: 0 },
  partsShown: {},
  lastWsPath: null,
  selectedWs: null,
  update: { open: false, phase: 'checking' },
  updateOffer: null,
  setUpdateOffer: (updateOffer) => set({ updateOffer }),
  resumeDialog: null,
  resumeLaunch: null,
  closeConfirm: null,
  fullClose: null,
  machine: null,
  unsavedPrompt: null,
  quitAsked: null,
  orphanConfirm: null,

  addTab: (t) => {
    activateOnceSpawned = null
    const closed = closedTabOfSameSession(get(), t)
    if (closed) return takeOverTab(closed, t, true)
    set((s) => ({
      tabs: s.tabs.some((x) => x.id === t.id) ? s.tabs : [...s.tabs, t],
      ...shownTab(t.id)
    }))
  },
  addTabQuiet: (t) => {
    const awaited = activateOnceSpawned === t.id
    if (awaited) activateOnceSpawned = null
    const closed = closedTabOfSameSession(get(), t)
    if (closed) return takeOverTab(closed, t, awaited)
    set((s) =>
      s.tabs.some((x) => x.id === t.id)
        ? s
        : {
            tabs: [...s.tabs, t],
            ...(awaited && shownTab(t.id))
          }
    )
  },
  setMachine: (machine) => set({ machine }),
  adoptTabs: (tabs, activeTabBeforeReload) => {
    const fresh = tabs.filter((a) => !get().tabs.some((t) => t.id === a.id))
    if (!fresh.length) {
      if (activeTabBeforeReload && get().tabs.some((t) => t.id === activeTabBeforeReload)) {
        set({ activeTabId: activeTabBeforeReload })
      }
      return
    }
    const adopted: Tab[] = fresh.map((a) => {
      const t: Tab = {
        id: a.id,
        kind: a.kind,
        title: a.title ?? (isSessionKind(a.kind) ? BACKEND_LABEL[a.kind] : 'Terminal'),
        cwd: a.cwd,
        alive: true
      }
      if (a.asleep) return { ...t, alive: false, asleep: true, sessionId: a.sessionId }
      if (a.sessionId) {
        t.sessionId = a.sessionId
        everBoundSession.add(a.id)
        lastSessionId.set(a.id, a.sessionId)
      } else if (a.resumeSessionId) {
        t.sessionId = a.resumeSessionId
        t.resuming = true
      }
      return t
    })
    for (const t of adopted) if (!t.asleep) adoptedNudgePending.add(t.id)
    set((s) => ({
      tabs: [...s.tabs, ...adopted],
      activeTabId: adopted.some((t) => t.id === activeTabBeforeReload)
        ? activeTabBeforeReload
        : s.activeTabId
    }))
  },
  removeTab: (id) => {
    const landOn = workspaceToLandOn(get(), id)
    killTerminalsOf(id)
    endEditsOf(id)
    set((s) => {
      everBoundSession.delete(id)
      lastSessionId.delete(id)
      lastSessionFolder.delete(id)
      promptShownBeforeBind.delete(id)
      watchedSessionEndedIn.delete(id)
      workspaceLastHolding.delete(id)
      agentBeforeSessionEnded.delete(id)
      workbenchParked.delete(id)
      const tabs = s.tabs.filter((t) => t.id !== id)
      let activeTabId = s.activeTabId
      if (activeTabId === id) activeTabId = tabs.length ? tabs[tabs.length - 1].id : null
      return {
        ...(s.signIn?.tabId === id && {
          signIn: null,
          settingsOpen: s.settingsOpen || s.signIn.backToSettings
        }),
        tabs,
        ...(landOn
          ? {
              selectedWs: s.resumeLaunch ? null : landOn,
              activeTabId: null,
              lastWsPath: landOn,
              workbenchFull: false
            }
          : { activeTabId }),
        ...workbenchStateDropped(s, [id])
      }
    })
  },
  closeTab: (id) => {
    restoreLaunches.delete(id)
    window.api.terminal.kill(id)
    get().removeTab(id)
  },
  setActive: (id) => set({ activeTabId: id }),
  setTabTitle: (id, title) =>
    set((s) => {
      const cur = s.tabs.find((t) => t.id === id)
      if (!cur || cur.title === title) return s
      return { tabs: s.tabs.map((t) => (t.id === id ? { ...t, title } : t)) }
    }),
  setTabAlive: (id, alive) =>
    set((s) => {
      const cur = s.tabs.find((t) => t.id === id)
      if (!cur || cur.alive === alive || cur.asleep || cur.ended) return s
      return { tabs: s.tabs.map((t) => (t.id === id ? { ...t, alive } : t)) }
    }),
  endedTabsToTell: [],
  sawEndedTab: (id) =>
    set((s) =>
      s.endedTabsToTell.some((t) => t.id === id && !t.seen)
        ? { endedTabsToTell: s.endedTabsToTell.map((t) => (t.id === id ? { id, seen: true } : t)) }
        : s
    ),
  dismissEndedTabs: () => set({ endedTabsToTell: [] }),
  keepEndedTab: (id, note, why) => {
    const s = get()
    const tab = tabAsItsAgent(s.tabs.find((t) => t.id === id))
    const sessionId = boundSessionId(s, id) ?? lastSessionId.get(id)
    const at =
      everyWorkspaceRows(s)
        .flatMap((w) => w.rows.map((row) => ({ row, wsPath: w.workspace.path })))
        .find(({ row }) => row.id === id || row.id === sessionId) ??
      (tab && rowOfTab(s, tab))
    if (!at || !tab) return false
    const before = agentBeforeSessionEnded.get(id)
    const openFile = before?.openFile
    const overseer = !!(s.sessions.find((x) => x.tabId === id)?.overseer || before?.overseer)
    agentBeforeSessionEnded.delete(id)
    set({
      tabs: s.tabs.map((t) =>
        t.id === id
          ? {
              ...tab,
              alive: false,
              resuming: undefined,
              sessionId,
              ended: {
                note,
                ...at,
                ...(why && { why }),
                ...(overseer && { overseer: true })
              }
            }
          : t
      ),
      ...(why &&
        !why.beforeItStarted && {
          endedTabsToTell: [...endedTabsStillToTell(s), { id, seen: tabOnScreen(s) === id }]
        }),
      ...(openFile && s.openFiles[id] === undefined
        ? { openFiles: { ...s.openFiles, [id]: openFile } }
        : {})
    })
    return true
  },
  setTabAsleep: (id) =>
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === id
          ? {
              ...t,
              alive: false,
              asleep: true,
              resuming: undefined,
              sessionId: boundSessionId(s, id) ?? lastSessionId.get(id)
            }
          : t
      )
    })),
  activateTab: (id) => {
    activateOnceSpawned = get().tabs.some((x) => x.id === id) ? null : id
    if (activateOnceSpawned) return
    set(shownTab(id))
  },
  revealTab: (id) => set({ revealRow: { tabId: id } }),

  restartActiveSession: (saidIfItMustWait) => {
    const { tabs, activeTabId, sessions } = get()
    const tab = tabs.find((t) => t.id === activeTabId)
    if (!tab) return
    const sess = sessions.find((s) => s.tabId === tab.id)
    const sessionId = sess?.sessionId || tab.sessionId || lastSessionId.get(tab.id)
    if (restarting.has(tab.id)) return
    const oldId = tab.id
    const liveAgent = !!sess?.alive && !!sess.sessionId
    const sayNoConversation = (live: boolean): void => {
      if (!get().tabs.some((x) => x.id === oldId)) return
      get().showToast(live ? NO_CONVERSATION_LIVE_NOTICE : NO_CONVERSATION_DEAD_NOTICE)
    }
    const swapTo = (res: { id: string; cwd: string }, patch: Partial<Tab>): void => {
      set((s) => ({
        tabs: s.tabs.map((x) =>
          x.id === oldId
            ? {
                ...x,
                ...patch,
                id: res.id,
                cwd: res.cwd,
                alive: true,
                respawning: undefined,
                ended: undefined
              }
            : x
        ),
        activeTabId: s.activeTabId === oldId ? res.id : s.activeTabId,
        ...panelStateMoved(s, oldId, res.id)
      }))
      tabStateMoved(oldId, res.id, patch.sessionId)
      restarting.add(res.id)
      setTimeout(() => restarting.delete(res.id), RESTART_COOLDOWN_MS)
    }
    const noLongerRuns = (): void =>
      set((s) => ({
        tabs: s.tabs.map((x) =>
          x.id === oldId ? { ...x, alive: false, respawning: undefined } : x
        )
      }))
    const relaunch = (launch: CreateTabOptions): void => {
      restarting.add(oldId)
      if (!tab.ended) {
        restartedPtys.add(oldId)
        set((s) => ({
          tabs: s.tabs.map((x) => (x.id === oldId ? { ...x, respawning: true as const } : x))
        }))
      }
      window.api.terminal.kill(oldId, true)
      void window.api.terminal
        .create(launch)
        .then((res) => {
          if (!res.ok) noLongerRuns()
          if (!res.ok && res.code === 'model') return get().showNotice(res.notice)
          if (!res.ok) return get().showToast(RELAUNCH_REFUSED_NOTICE)
          if (!get().tabs.some((x) => x.id === oldId)) return window.api.terminal.kill(res.id)
          swapTo(res, { sessionId: undefined })
        })
        .catch((e) => {
          noLongerRuns()
          get().showToast(ipcErrorText(e))
        })
        .finally(() => restarting.delete(oldId))
    }
    const begin = async (resumeId: string, cwd: string, live: boolean): Promise<void> => {
      const backend = identityOf(resumeId)?.backendId
      restarting.add(oldId)
      // CC§2
      let hasTranscript = false
      let noAccount: string | null = null
      try {
        ;[hasTranscript, noAccount] = await Promise.all([
          window.api.sessions.transcriptExists(resumeId),
          window.api.sessions.noAccountToResume(resumeId)
        ])
      } catch {
        restarting.delete(oldId)
        return
      }
      if (!hasTranscript || !backend) {
        restarting.delete(oldId)
        if (tab.ended && tab.launch) return relaunch(tab.launch)
        if (saidIfItMustWait && tab.launch)
          return tab.launch.firstPrompt ? get().showToast(saidIfItMustWait) : relaunch(tab.launch)
        sayNoConversation(live)
        return
      }
      if (!get().tabs.some((x) => x.id === oldId)) {
        restarting.delete(oldId)
        return
      }
      if (noAccount) {
        restarting.delete(oldId)
        get().showToast(noAccount)
        return
      }
      if (!tab.ended) restartedPtys.add(oldId)
      const title = sess?.title ?? tab.title
      set((s) => ({
        tabs: s.tabs.map((x) =>
          x.id === oldId
            ? { ...x, title, sessionId: resumeId, ...(live ? { respawning: true as const } : {}) }
            : x
        )
      }))
      window.api.terminal.kill(oldId, true)
      const failed = (why?: string): void => {
        if (!get().tabs.some((x) => x.id === oldId)) return
        lastSessionId.set(oldId, resumeId)
        if (why) get().showToast(why)
        noLongerRuns()
      }
      const firstPrompt = tab.ended?.why ? CARRY_ON : undefined
      void window.api.sessions
        .resume({ sessionId: resumeId, cwd, ...(firstPrompt && { firstPrompt }) })
        .then((res) => {
          if (!res.ok) {
            const main =
              res.code === 'rebuild-failed' && workspaceOfRow(get().workspaceRows, resumeId)
            if (!main) return failed(resumeFailureMessage(res))
            get().setResumeDialog({
              kind: 'escape',
              target: { backendId: backend, id: resumeId, title },
              worktreeName: basename(cwd),
              cwd: main,
              reason: res.reason
            })
            return failed()
          }
          if (!get().tabs.some((x) => x.id === oldId)) {
            window.api.terminal.kill(res.id)
            return
          }
          swapTo(res, { kind: backend, sessionId: resumeId })
        })
        .catch(() => failed('Resume failed'))
        .finally(() => restarting.delete(oldId))
    }
    if (sessionId) return void begin(sessionId, lastSessionFolder.get(oldId) ?? tab.cwd, liveAgent)
    if ((tab.ended || saidIfItMustWait) && tab.launch) return relaunch(tab.launch)
    restarting.add(oldId)
    void window.api.sessions
      .list()
      .then((live) => {
        restarting.delete(oldId)
        const bound = live.find((s) => s.tabId === oldId && s.sessionId)
        if (bound) return void begin(bound.sessionId, bound.treeRoot || tab.cwd, bound.alive)
        const now = get().tabs.find((x) => x.id === oldId)
        if (now && isSessionKind(now.kind)) sayNoConversation(now.alive)
      })
      .catch(() => restarting.delete(oldId))
  },

  setSessions: (pushed) => {
    noteWhereTabsAre(get())
    set((s) => {
      const sessions = keepUnchangedSessions(s.sessions, pushed)
      const liveTabs = new Set(sessions.map((x) => x.tabId))
      for (const id of liveTabs) {
        everBoundSession.add(id)
        watchedSessionEndedIn.delete(id)
        agentBeforeSessionEnded.delete(id)
      }
      for (const x of sessions) {
        lastSessionFolder.set(x.tabId, x.treeRoot)
        if (!x.sessionId) continue
        lastSessionId.set(x.tabId, x.sessionId)
        restoreLaunches.delete(x.tabId)
      }
      let changed = false
      let activeReverted = false
      const tabs = s.tabs.map((t) => {
        const woken = !!t.ghost && tabIsWoken({ sessions }, t.id)
        const bound = !!t.resuming && liveTabs.has(t.id)
        if (woken || bound) {
          changed = true
          return {
            ...t,
            ...(woken ? { ghost: undefined, wakeOverdue: undefined } : {}),
            ...(bound ? { resuming: undefined } : {})
          }
        }
        const itsSession = t.sessionId && sessions.find((x) => x.tabId === t.id)?.sessionId
        if (itsSession && itsSession !== t.sessionId) {
          changed = true
          return { ...t, sessionId: itsSession }
        }
        if (
          isSessionKind(t.kind) &&
          !t.asleep &&
          !t.ended &&
          !liveTabs.has(t.id) &&
          everBoundSession.has(t.id) &&
          !restarting.has(t.id)
        ) {
          changed = true
          if (t.id === s.activeTabId) {
            activeReverted = true
            watchedSessionEndedIn.add(t.id)
          }
          const prevSession = s.sessions.find((x) => x.tabId === t.id)
          agentBeforeSessionEnded.set(t.id, {
            kind: t.kind,
            title: t.title,
            openFile: t.id === s.activeTabId ? s.openFiles[t.id] : undefined,
            ...(prevSession?.overseer && { overseer: true })
          })
          return { ...t, kind: 'shell' as TabKind, sessionId: undefined, title: 'Terminal' }
        }
        return t
      })
      if (!changed) return sessions === s.sessions ? s : { sessions }
      if (!activeReverted) return { sessions, tabs }
      const openFiles = { ...s.openFiles }
      if (s.activeTabId) delete openFiles[s.activeTabId]
      return { sessions, tabs, openFiles }
    })
    bindParkedWorkbench()
  },
  setLeftovers: (leftovers) => set({ leftovers }),
  setAttention: (attention) => set({ attention }),
  setInstructionAsks: (instructionAsks) => set({ instructionAsks }),
  setPageAsks: (pageAsks) => set({ pageAsks }),
  setInbox: (inbox) => set({ inbox }),
  setInboxAnswer: (card, block, value) =>
    set(({ inboxAnswers: all }) => ({
      inboxAnswers: { ...all, [card]: { ...all[card], [block]: value } }
    })),
  setCentrePage: (centrePage) => {
    selectOnceListed = null
    set({ centrePage })
  },
  setSettings: (settings) => {
    bringWhatWasKeptForMovedFolders(settings.movedWorkspaces)
    set({ settings })
  },
  setSettingsOpen: (settingsOpen) =>
    set((s) =>
      settingsOpen
        ? s.settingsOpen
          ? {}
          : { settingsOpen: true, settingsPane: null }
        : { settingsOpen: false, settingsPane: null }
    ),
  openSettingsPane: (settingsPane) =>
    set((s) => ({ settingsOpen: true, settingsPane, settingsNavSeq: s.settingsNavSeq + 1 })),
  setSettingsFocus: (settingsFocus) => set({ settingsFocus }),
  openGitAccounts: (focus, machine) =>
    set((s) => ({
      settingsPane: 'connectors',
      settingsNavSeq: s.settingsNavSeq + 1,
      settingsFocus: focus ?? 'git-accounts',
      gitAccountsMachine: machine,
      settingsOpen: true
    })),
  setWelcomeActive: (welcomeActive) => set({ welcomeActive }),
  setWelcomeReplay: (welcomeReplay) => set({ welcomeReplay }),
  setAccounts: (accounts) => set({ accounts }),
  showSignInTab: (tabId) =>
    set((s) => ({
      signIn: { tabId, backToSettings: s.settingsOpen },
      settingsOpen: false,
      settingsPane: null
    })),
  openSignInTab: ({ tabId, cwd }, title) => {
    get().showSignInTab(tabId)
    if (get().tabs.some((t) => t.id === tabId)) get().activateTab(tabId)
    else get().addTab({ id: tabId, kind: 'shell', title, cwd, alive: true })
  },
  beginLogin: (kind, reauthName) => set({ accountLogin: { kind, reauthName, progress: null } }),
  setLoginProgress: (progress) =>
    set((s) => (s.accountLogin ? { accountLogin: { ...s.accountLogin, progress } } : {})),
  clearLogin: () => set({ accountLogin: null }),
  setOpenFile: (f, tabId) => {
    const s = get()
    const id = tabId ?? s.activeTabId ?? welcomeWorkbenchKey(s)
    if (!id) return
    if (f) revealFiles(id, 'browse')
    set((st) => ({ openFiles: { ...st.openFiles, [id]: f } }))
  },
  openChanges: (tabId) => revealFiles(tabId, 'changes'),
  setChangesBase: (tabId, base) =>
    set((s) =>
      s.changesBase[tabId] === base ? s : { changesBase: { ...s.changesBase, [tabId]: base } }
    ),
  setWorkbenchWidth: (workbenchWidth) => set({ workbenchWidth }),
  setTabWorkbenchWidth: (tabId, w) =>
    set((s) => ({ workbenchWidth: w, workbenchWidths: { ...s.workbenchWidths, [tabId]: w } })),
  setSidebarWidth: (sidebarWidth) => set({ sidebarWidth }),
  setNotesHeight: (notesHeight) => set({ notesHeight }),
  setWorkspaceRows: (all) => {
    const kept = new Set(all.map((w) => workspaceWorkbenchKey(w.workspace.path)))
    const s = get()
    const gone = [
      ...new Set([...Object.keys(s.workbench), ...Object.keys(s.workbenchOpen)])
    ].filter((k) => isWorkspaceWorkbenchKey(k) && !kept.has(k))
    for (const k of gone) {
      endEditsOf(k)
      workbenchParked.delete(k)
    }
    noteWhereTabsAre(s)
    for (const p of workspacesBeingRemoved)
      if (!all.some((w) => w.workspace.path === p)) workspacesBeingRemoved.delete(p)
    set((s) => {
      const claimed = new Set(all.filter(claimsWorkspace))
      const workspaceRows = keepUnchangedWorkspaces(
        s.workspaceRows,
        all.filter((w) => !claimed.has(w))
      )
      const claimedWorkspaces = keepUnchangedWorkspaces(s.claimedWorkspaces, [...claimed])
      const selectedWs = isListed(workspaceRows, s.selectedWs) ? s.selectedWs : null
      if (
        gone.length === 0 &&
        workspaceRows === s.workspaceRows &&
        claimedWorkspaces === s.claimedWorkspaces &&
        selectedWs === s.selectedWs
      )
        return s
      return {
        ...(gone.length > 0 && workbenchStateDropped(s, gone)),
        workspaceRows,
        claimedWorkspaces,
        selectedWs
      }
    })
    if (selectOnceListed && isListed(get().workspaceRows, selectOnceListed))
      get().selectWorkspace(selectOnceListed)
  },
  showToast: (msg, reveal) => {
    if (msg === get().notice?.text || msg === START_CALLED_OFF) return
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(
      () => {
        toastTimer = null
        set({ toast: null, toastReveal: null })
      },
      Math.min(
        TOAST_STAYS_AT_MOST_MS,
        Math.max(TOAST_STAYS_AT_LEAST_MS, msg.length * READING_A_CHARACTER_TAKES_MS)
      )
    )
    set({ toast: msg, toastReveal: reveal ?? null })
  },
  dismissToast: () => {
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = null
    set({ toast: null, toastReveal: null })
  },
  showNotice: (notice) => set({ notice }),
  dismissNotice: () => set({ notice: null }),
  openModelSetting: (opens) => {
    set({ notice: null })
    if (opens.at === 'login-items') return window.api.app.openLoginItems()
    if (opens.at === 'accounts') return get().openSettingsPane('accounts')
    if (opens.at === 'workspace')
      return set({ sessionDefaultsOf: { wsPath: opens.workspace, backend: opens.backend } })
    set({ pickAgain: opens })
    if (opens.at === 'koloft') get().openSettingsPane('sessions')
    else if (opens.at === 'assist') get().openSettingsPane(BUTLER_PANE)
  },
  pickedAgain: () => set({ pickAgain: null }),
  setSessionDefaultsOf: (sessionDefaultsOf) => set({ sessionDefaultsOf }),
  setResumeDialog: (resumeDialog) => set({ resumeDialog }),
  setResumeLaunch: (resumeLaunch) => set({ resumeLaunch }),
  setCloseConfirm: (closeConfirm) => set({ closeConfirm }),
  setFullClose: (fullClose) => set({ fullClose }),
  setUnsavedPrompt: (unsavedPrompt) => set({ unsavedPrompt }),
  setQuitAsked: (quitAsked) => set({ quitAsked }),
  setOrphanConfirm: (orphanConfirm) => set({ orphanConfirm }),

  ensureWorkbench: (tabId) => {
    if (!workbenchAllowed(get(), tabId)) return Promise.resolve()
    if (get().workbenchFetched[tabId]) return Promise.resolve()
    const inflight = workbenchFetches.get(tabId)
    if (inflight) return inflight
    const sid = workbenchStoreKey(get(), tabId)
    if (!sid) return Promise.resolve()
    const p = window.api.workbench
      .get(sid)
      .then((st) => {
        if (!workbenchAllowed(get(), tabId)) return
        if (st) get().setWorkbenchState(tabId, st)
        else set((s) => ({ workbenchFetched: { ...s.workbenchFetched, [tabId]: true } }))
        runParked(tabId)
      })
      .finally(() => workbenchFetches.delete(tabId))
    workbenchFetches.set(tabId, p)
    return p
  },
  setWorkbenchState: (tabId, state) =>
    set((s) => ({
      workbenchOpen:
        tabId in s.workbenchOpen ? s.workbenchOpen : { ...s.workbenchOpen, [tabId]: state.open },
      workbench:
        tabId in s.workbench ? s.workbench : { ...s.workbench, [tabId]: restoreTabSet(state.tabs) },
      workbenchFetched: { ...s.workbenchFetched, [tabId]: true }
    })),
  setWorkbenchOpen: (tabId, open) => {
    if (!workbenchAllowed(get(), tabId)) return
    set((s) => ({ workbenchOpen: { ...s.workbenchOpen, [tabId]: open } }))
    persistWorkbench(tabId)
  },
  updateWorkbenchTabs: (tabId, update, after) =>
    whenWorkbenchFetched(tabId, () => {
      const prev = get().workbench[tabId] ?? emptyTabSet()
      const next = update(prev)
      if (next !== prev) set((s) => ({ workbench: { ...s.workbench, [tabId]: next } }))
      if (!samePersistedTabs(prev, next)) persistWorkbench(tabId)
      after?.()
    }),
  openWorkbenchTarget: (tabId, opts) => {
    const noTabForIt = (): void => {
      if (opts.popup !== undefined) void window.api.browser.callPopup(opts.popup, 'close')
    }
    whenWorkbenchFetched(
      tabId,
      () => {
        const s = get()
        const base = s.workbench[tabId] ?? emptyTabSet()
        const r = openTab(base, {
          kind: 'web',
          ...opts,
          popupOpeners: tabsWithAPopupOpen(),
          openedByAgent: opts.fromShim,
          agentOpenedAt: opts.fromShim ? Date.now() : undefined
        })
        set((st) => ({ workbench: { ...st.workbench, [tabId]: r.set } }))
        persistWorkbench(tabId)
        if (r.evicted) s.showToast(tabEvictedNotice(tabLabel(r.set, r.evicted)))
        if (opts.source !== 'user') {
          if (!opts.fromShim) return
          set((st) => ({
            agentOpen: {
              ownerTabId: tabId,
              tabId: r.tabId,
              nonce: (st.agentOpen?.nonce ?? 0) + 1
            }
          }))
        }
        landInWorkbench(tabId, r.tabId)
      },
      noTabForIt
    )
  },
  setWorkbenchFull: (workbenchFull) => {
    if (workbenchFull && !workbenchAllowed(get(), panelTabId(get()))) return
    set({ workbenchFull })
  },
  landOverlay: (url, presentation) => {
    const shown = presentation === 'now' || (get().overlay?.open ?? false)
    set({ overlay: { url, unread: !shown, open: shown } })
    if (!shown) get().showToast('Page opened in the background — see the titlebar')
  },
  showOverlay: () =>
    set((s) => (s.overlay ? { overlay: { ...s.overlay, unread: false, open: true } } : {})),
  closeOverlay: () => set({ overlay: null }),
  setOverlayDialog: (overlayDialog) => set({ overlayDialog }),
  setCdpAttached: (sessionId, targetIds) =>
    set((s) => ({ cdpAttached: { ...s.cdpAttached, [sessionId]: targetIds } })),
  openCdpTab: async (tabId, url, popup) => {
    await get().ensureWorkbench(tabId)
    const s = get()
    const sid = boundSessionId(s, tabId)
    const r = openTab(s.workbench[tabId] ?? emptyTabSet(), {
      kind: 'web',
      url,
      source: 'cdp',
      openedByAgent: true,
      popup,
      popupOpeners: tabsWithAPopupOpen(),
      pinned: new Set((sid && s.cdpAttached[sid]) || [])
    })
    if (r.refused) return null
    set((st) => ({ workbench: { ...st.workbench, [tabId]: r.set } }))
    persistWorkbench(tabId)
    if (r.evicted) s.showToast(tabEvictedNotice(tabLabel(r.set, r.evicted)))
    if (s.followsAgentBrowser[tabId]) landInWorkbench(tabId, r.tabId)
    return r.tabId
  },
  followAgentBrowser: (tabId) => {
    set((s) => ({ followsAgentBrowser: { ...s.followsAgentBrowser, [tabId]: true } }))
    get().setWorkbenchOpen(tabId, true)
  },
  setLastWsPath: (lastWsPath) => set({ lastWsPath }),
  selectWorkspace: (path) => {
    selectOnceListed = null
    set({
      selectedWs: path,
      activeTabId: null,
      lastWsPath: path,
      resumeLaunch: null,
      centrePage: null,
      workbenchFull: false
    })
  },
  selectAddedWorkspace: (path) => {
    const s = get()
    if (s.activeTabId || s.resumeLaunch) return
    if (isListed(s.workspaceRows, path)) s.selectWorkspace(path)
    else selectOnceListed = path
  },

  focusPanelTerm: (ptyId) => set((st) => ({ termFocus: { ptyId, n: st.termFocus.n + 1 } })),
  // PLATFORM§25
  setPartShown: (part, on) => {
    if ((get().partsShown[part] ?? false) !== on)
      set({ partsShown: { ...get().partsShown, [part]: on } })
  },

  openTerminalTab: (tabId) =>
    whenWorkbenchFetched(tabId, () => {
      const st = get()
      const base = st.workbench[tabId] ?? emptyTabSet()
      if (base.tabs.filter((t) => t.kind === 'terminal').length >= KIND_TAB_CAP) {
        st.showToast(TERMINAL_CAP_NOTICE)
        return
      }
      const tab = st.tabs.find((t) => t.id === tabId)
      const cwd = selectionRoot(
        tab,
        st.sessions.find((x) => x.tabId === tabId)?.treeRoot,
        undefined
      )
      void window.api.terminal
        .create({ kind: 'shell', cwd: cwd ?? window.api.home, util: true, ownerTabId: tabId })
        .then((res) => {
          if (!res.ok) throw new Error(res.code)
          if (!get().tabs.some((t) => t.id === tabId)) {
            window.api.terminal.kill(res.id)
            return
          }
          let refused = false
          get().updateWorkbenchTabs(tabId, (prev) => {
            const r = openTab(prev, {
              kind: 'terminal',
              id: res.id,
              cwd: res.cwd,
              title: DEFAULT_TERMINAL_TITLE,
              source: 'user'
            })
            refused = !!r.refused
            return r.set
          })
          if (refused) {
            window.api.terminal.kill(res.id)
            get().showToast(TERMINAL_CAP_NOTICE)
            return
          }
          if (cwd && res.cwd !== cwd) get().showToast(cwdFallbackNotice(res.cwd))
          if (!get().workbenchOpen[tabId]) get().setWorkbenchOpen(tabId, true)
          get().focusPanelTerm(res.id)
        })
        .catch(() => get().showToast(TERM_SPAWN_FAILED_NOTICE))
    }),

  adoptTerminalTab: (shell) => {
    if (!get().tabs.some((t) => t.id === shell.ownerTabId)) return get().closeTerminalTab(shell.id)
    shellsWaitingForTheirTab.set(shell.id, shell)
    get().updateWorkbenchTabs(shell.ownerTabId, (prev) => {
      if (shellsWaitingForTheirTab.get(shell.id)?.ownerTabId !== shell.ownerTabId) return prev
      shellsWaitingForTheirTab.delete(shell.id)
      return {
        ...openTab(prev, {
          kind: 'terminal',
          id: shell.id,
          cwd: shell.cwd,
          title: shell.title ?? DEFAULT_TERMINAL_TITLE,
          source: 'user'
        }).set,
        activeId: prev.activeId
      }
    })
  },

  closeTerminalTab: (ptyId) => {
    closedTermPtys.add(ptyId)
    window.api.terminal.kill(ptyId)
  },

  terminalExited: (ptyId) => {
    if (closedTermPtys.delete(ptyId)) return true
    if (shellsWaitingForTheirTab.delete(ptyId)) return true
    const owner = terminalOwner(get(), ptyId)
    if (!owner) return false
    get().updateWorkbenchTabs(owner, (prev) => closeWbTab(prev, ptyId))
    return true
  },

  setTermTabProcess: (ptyId, name) => {
    const s = get()
    const owner = terminalOwner(s, ptyId)
    if (!owner) return
    if (s.workbench[owner]?.tabs.find((t) => t.id === ptyId)?.title === name) return
    s.updateWorkbenchTabs(owner, (prev) => retitleTab(prev, ptyId, name))
  },

  setTermTabCwd: (ptyId, cwd) => {
    const s = get()
    const owner = terminalOwner(s, ptyId)
    if (!owner) return
    if (s.workbench[owner]?.tabs.find((t) => t.id === ptyId)?.cwd === cwd) return
    s.updateWorkbenchTabs(owner, (prev) => ({
      ...prev,
      tabs: prev.tabs.map((t) => (t.id === ptyId ? { ...t, cwd } : t))
    }))
  },

  openUpdateCheck: () => {
    if (get().update.phase === 'downloading') {
      set((s) => ({ update: { ...s.update, open: true } }))
      return
    }
    set({ update: { open: true, phase: 'checking' } })
    void window.api.update
      .check()
      .then((r) =>
        set((s) => {
          if (!s.update.open) return s
          if (r.status === 'available') {
            return {
              update: {
                ...s.update,
                phase: 'available' as const,
                current: r.current,
                installed: r.installed,
                latest: r.latest,
                releases: r.releases,
                omittedReleases: r.omittedReleases,
                htmlUrl: r.htmlUrl
              }
            }
          }
          if (r.status === 'restart-required') {
            return {
              update: {
                ...s.update,
                phase: 'restart-required' as const,
                current: r.current,
                installed: r.installed
              }
            }
          }
          return {
            update: {
              ...s.update,
              phase: 'current' as const,
              current: r.current,
              installed: r.installed
            }
          }
        })
      )
      .catch((e) =>
        set((s) =>
          s.update.open ? { update: { ...s.update, phase: 'error', error: ipcErrorText(e) } } : {}
        )
      )
  },
  startUpdateDownload: () => {
    set((s) => ({ update: { ...s.update, phase: 'downloading', percent: 0 } }))
    void window.api.update
      .download()
      .then((r) => {
        if (r) {
          set((s) => ({
            update: {
              ...s.update,
              phase: r.status === 'restart-required' ? 'restart-required' : 'current',
              current: r.current,
              installed: r.installed,
              restarting: false
            }
          }))
        }
      })
      .catch((e) =>
        set((s) => ({ update: { ...s.update, phase: 'error', error: ipcErrorText(e) } }))
      )
  },
  setUpdate: (patch) => set((s) => ({ update: { ...s.update, ...patch } }))
}))

export const useActiveOpenFile = (): OpenFile | null =>
  useStore((s) => {
    const id = s.activeTabId ?? welcomeWorkbenchKey(s)
    return id ? (s.openFiles[id] ?? null) : null
  })

export function consumeRestartExit(ptyId: string): boolean {
  return restartedPtys.delete(ptyId)
}

const LAUNCH_REFUSED_NOTICE = 'Could not start the session — invalid launch arguments'

export class NoticeShown extends Error {}

export async function launchAndAddTab(
  launch: CreateTabOptions & { kind: SessionBackend }
): Promise<void> {
  const res = await window.api.terminal.create({ ...launch, byHand: true })
  if (!res.ok && res.code === 'called-off') throw new Error(START_CALLED_OFF)
  if (!res.ok && res.code === 'model') {
    useStore.getState().showNotice(res.notice)
    throw new NoticeShown(res.notice.text)
  }
  if (!res.ok) throw new Error(LAUNCH_REFUSED_NOTICE)
  useStore.getState().addTab({
    id: res.id,
    kind: launch.kind,
    title: launch.name || BACKEND_LABEL[launch.kind],
    cwd: res.cwd,
    alive: true,
    launch: launchToStartAgain({ ...launch, worktree: res.worktree ?? launch.worktree }, res.cwd)
  })
}

export function launchToStartAgain(launch: CreateTabOptions, landedIn: string): CreateTabOptions {
  const madeAWorktree =
    (launch.worktree !== undefined || launch.worktreeResourceId !== undefined) &&
    landedIn !== launch.cwd
  const exact = launch.anyFreeWorktreeName ? { ...launch, anyFreeWorktreeName: undefined } : launch
  return madeAWorktree
    ? { ...exact, cwd: landedIn, worktree: undefined, worktreeResourceId: undefined }
    : exact
}

export async function endedTabCanStartAgain(tabId: string): Promise<boolean> {
  const { tabs, settings } = useStore.getState()
  const tab = tabs.find((t) => t.id === tabId && t.ended)
  if (!tab || !isSessionKind(tab.kind)) return false
  const [hasTranscript, accounts] = await Promise.all([
    !!tab.sessionId && window.api.sessions.transcriptExists(tab.sessionId),
    window.api.accounts.list()
  ])
  if (!hasUsableAccount(accounts, tab.kind)) return false
  return hasTranscript || (!!tab.launch && settings.sessionMethods.enabled[tab.kind])
}

export function keptTabsToClose(s: Pick<AppState, 'tabs' | 'sessions'>): Tab[] {
  return endedTabsLiveElsewhere(s.tabs, s.sessions).filter((t) => !restarting.has(t.id))
}

export function conversationTabFor(ptyId: string): string {
  return terminalOwner(useStore.getState(), ptyId) ?? ptyId
}

export function markRestoreLaunch(ptyId: string): void {
  restoreLaunches.add(ptyId)
}

export function consumeRestoreExit(ptyId: string): boolean {
  return restoreLaunches.delete(ptyId)
}

function revealFiles(tabId: string, view: FilesTab): void {
  const s = useStore.getState()
  s.updateWorkbenchTabs(tabId, (prev) => activateWbTab(prev, FILES_TAB_ID))
  if (!s.workbenchOpen[tabId]) s.setWorkbenchOpen(tabId, true)
  useStore.setState((st) => ({
    filesReveal: {
      ...st.filesReveal,
      [tabId]: { view, nonce: (st.filesReveal[tabId]?.nonce ?? 0) + 1 }
    }
  }))
}

export function openInterceptedFile(
  ptyId: string,
  src: string,
  source: 'agent' | 'user' = 'agent',
  view?: ArtifactView
): void {
  const { tabs, activeTabId, setOpenFile } = useStore.getState()
  const tabId = conversationTabFor(ptyId)
  const file: OpenFile = {
    src,
    label: basename(src),
    source: source === 'agent' ? 'intercept' : undefined,
    view,
    openedAt: source === 'agent' ? Date.now() : undefined
  }
  if (isWorkspaceWorkbenchKey(tabId)) {
    setOpenFile(file, tabId)
    return
  }
  if (tabs.some((t) => t.id === tabId) && activeTabId !== tabId) {
    setOpenFile({ ...file, unseen: true }, tabId)
    return
  }
  if (!activeTabId) {
    window.api.os.open(src)
    return
  }
  setOpenFile(file)
}

export function previewLinkTarget(href: string, fromSrc: string): string {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) return href
  return resolveOnHost(fromSrc, href.replace(/^\/+/, ''))
}

export function openWebPage(src: string, sourceTabId?: string, sourcePath?: string): void {
  const st = useStore.getState()
  const decision = routeFor(src, 'user')
  if (decision.dest !== 'browser') return
  const tabId = panelTabId(st)
  if (!tabId) {
    st.landOverlay(decision.target, 'now')
    return
  }
  st.openWorkbenchTarget(tabId, { url: decision.target, source: 'user', sourceTabId, sourcePath })
}

useStore.subscribe((state, prev) => {
  if (state.activeTabId === prev.activeTabId) return
  if (state.workbenchFull) useStore.setState({ workbenchFull: false })
  const tabId = state.activeTabId
  const waiting = tabId ? state.openFiles[tabId] : null
  if (tabId && waiting?.unseen)
    useStore.setState((s) => ({
      openFiles: { ...s.openFiles, [tabId]: { ...waiting, unseen: undefined } }
    }))
})

useStore.subscribe((state, prev) => {
  if (state.workbench === prev.workbench) return
  const before = popupsIn(prev.workbench)
  if (!before.size) return
  const open = popupsIn(state.workbench)
  for (const popup of before)
    if (!open.has(popup)) void window.api.browser.callPopup(popup, 'close')
})

useStore.subscribe((state) => {
  if (!state.activeTabId && !state.resumeLaunch) return
  selectOnceListed = null
  if (state.selectedWs) useStore.setState({ selectedWs: null })
})
