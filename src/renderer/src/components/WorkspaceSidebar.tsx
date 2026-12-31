import { BACKEND_LABEL, agentSessionId, type LaunchMenu } from '@shared/sessionBackend'
import { SessionBackendIcon } from './SessionBackendIcon'
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type JSX,
  type MouseEvent,
  type RefObject
} from 'react'
import { createPortal } from 'react-dom'
import {
  IconBranch,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconFile,
  IconFolder,
  IconFolderOpen,
  IconNewWorktree,
  IconPin,
  IconPlus
} from '../icons'
import type {
  BackendId,
  BackgroundItem,
  HostId,
  MachineState,
  SessionInfo,
  SessionRow
} from '@shared/types'
import type { DirtyTab } from '../unsavedGuard'
import { asksTheOwner, attentionReason, unseenTurnOf } from '@shared/types'
import { noAccountLine, popoverX } from '@shared/accountUsage'
import { launchAndAddTab, removeWorkspaceForGood, useStore, type Tab } from '../store'
import {
  askedBeforeItStopped,
  failedTurnLine,
  backgroundStopKey,
  stopButtonLabel,
  type BackgroundStop,
  unreadMarkClass,
  endedTabOf,
  everyWorkspaceRows,
  isOrphanRow,
  liveTabOf,
  marqueeAnim,
  sessionActivityBadge,
  leftoverLabel,
  relTime,
  rowLookups,
  rowActivityLine,
  rowStateClass,
  statusWithSecrets,
  rowsUnder,
  sessionsInside,
  sessionsNeedYou,
  sessionTree,
  shownRows,
  shownTitle,
  statusUnavailable,
  type RowNode
} from '../sessionRows'
import { workspaceName } from '@shared/workspaceName'
import { releaseSettledResumes } from '../resumeFlow'
import { offerForceCloseUnlessMainHasBoundIt, openSessionRow } from '../sessionClick'
import { requestCloseSession, requestCloseTab } from '../closeFlow'
import { HOW_TO_START_AGAIN, fullCloseTarget } from '../closeSession'
import { ipcErrorText, isSessionKind, launchErrorMessage, type SessionBackend } from '../agentUi'
import { freshnessShown } from '@shared/freshnessOps'
import { behindBadge } from '../freshnessView'
import { rowSelector } from '../hints'
import { FRESHNESS_CARD, FreshnessPopover } from './FreshnessPopover'
import { useHasConnectorAccounts } from './WorkspaceConnectorsPicker'
import { basename } from '@shared/preview'
import { hostOf, parseRemoteKey, remoteCopyText } from '@shared/remoteKey'
import { remoteDotTitle, workspaceMenuCount } from '../remoteWorkspace'
import { fillsOf, gitPartsOf, PartsAt } from '../pluginUi'
import { useAskedTabs } from '../ownerAsks'
import {
  ROW_MARK,
  WORKSPACE_GIT_PART,
  WORKSPACE_LINE,
  WORKSPACE_MENU,
  WORKSPACE_REMOVAL_LOSS,
  type RowMark
} from '../slots'
import { SessionRowsOfContext } from './sidebarRows'
import { MENU_PAD_H, menuPosFor, useDismissOnOutside } from './menuPlace'
import {
  discardAll,
  dirtyInWorkspace,
  labelPaths,
  removalLossNote,
  removePlan,
  removeUnsavedNote,
  saveAll
} from '../unsavedGuard'
import '../workspaceSidebar.css'

const FORCE_CLOSE_FAILED_NOTICE =
  'Could not force close — the session may be running outside Koloft.'

function handEndedSessionToNew(
  ended: Tab,
  backend: SessionBackend,
  wsPath: string,
  row: SessionRow,
  sessions: SessionInfo[]
): void {
  const sess = sessions.find((s) => s.tabId === ended.id)
  const title = sess?.title || row.title || ended.title
  const sessionId = sess?.sessionId || ended.sessionId
  const name = `Pick up “${title}”`.slice(0, 60)
  const firstPrompt = `Pick up the work of the session “${title}”${sessionId ? ` (${sessionId})` : ''}, which stopped unexpectedly.`
  void launchAndAddTab({
    kind: backend,
    cwd: wsPath,
    name,
    firstPrompt,
    picksUpFrom: sessionId
  })
    .then(() => window.api.attention.clear(ended.id))
    .catch((e: unknown) => useStore.getState().showToast(launchErrorMessage(e)))
}

const endedRowTip = (cmdWClosesForGood: boolean): string =>
  `Click to see its last screen · ${HOW_TO_START_AGAIN} · ⌘W closes it${cmdWClosesForGood ? ' for good' : ''}`

const GIB = 2 ** 30
const SMALLEST_MEMORY_SHOWN_GB = 0.05
const SLOWED_TITLE =
  'Memory is critical: the builds and tests this session runs are slowed until you open it. The agent itself is not slowed.'

const ROW_MENU = 'sidebar-row'
const PARKED_CARD = 'sidebar-parked'

const gbLabel = (bytes: number): string => `≈${(bytes / GIB).toFixed(1)} GB`

function memoryShown(machine: MachineState | null, tabId: string | undefined): string | undefined {
  const bytes = machine?.critical && tabId ? machine.memory[tabId] : undefined
  return bytes !== undefined && bytes / GIB >= SMALLEST_MEMORY_SHOWN_GB ? gbLabel(bytes) : undefined
}

function removeConfirmText(running: number, lost: number): string {
  const [loss] = fillsOf(WORKSPACE_REMOVAL_LOSS)
  const s = `${running} running session${running === 1 ? '' : 's'} will be closed`
  const kept =
    'Each agent keeps its own sessions — re-adding the folder brings them back as resumable.'
  if (lost === 0 || !loss) return `${s}. ${kept}`
  if (running === 0) return removalLossNote(lost, loss)
  return `${s}, and ${loss.willGo(lost)}. ${kept} ${loss.goneForGood}`
}

const HOVER_MENU_MS = 350
const MENU_LEAVE_MS = 140
const NO_INHERITED_TOOLTIP = ''
const FRESH_POP_W = 300

type MenuTarget =
  | { kind: 'session'; wsPath: string; row: SessionRow }
  | {
      kind: 'workspace'
      wsPath: string
      missing: boolean
      isGit: boolean
    }

// ADR-0025
const machineOf = (wsPath: string): string | undefined => parseRemoteKey(wsPath)?.host ?? undefined

interface MenuState {
  target: MenuTarget
  left: number
  top: number
}

const DROP_GAP = 4

export function dropPosFor(
  el: HTMLElement,
  itemCount: number,
  itemH: number,
  width: number
): { left: number; top: number } {
  const r = el.getBoundingClientRect()
  const estH = itemCount * itemH + MENU_PAD_H
  const below = r.bottom + DROP_GAP
  return {
    left: Math.max(4, r.right - width),
    top: below + estH <= window.innerHeight - 4 ? below : Math.max(4, r.top - DROP_GAP - estH)
  }
}

function cardPosFor(el: HTMLElement): { left: number; top: number } {
  const r = el.getBoundingClientRect()
  return {
    left: popoverX(r.left + r.width / 2, FRESH_POP_W, window.innerWidth),
    top: r.bottom + 6
  }
}

const doorFor = (isGit: boolean): { title: string; label: string; Icon: typeof IconPlus } =>
  isGit
    ? { title: 'New worktree session · ⇧⌘N', label: 'New worktree…', Icon: IconNewWorktree }
    : { title: 'New session', label: 'New session', Icon: IconPlus }

function UnseenFileMark({ tabId }: { tabId: string }): JSX.Element | null {
  const src = useStore((s) => (s.openFiles[tabId]?.unseen ? s.openFiles[tabId]?.src : undefined))
  if (!src) return null
  return (
    <span
      className="ws-tab-opened"
      title={`${basename(src)} was opened here — select this session to see it`}
    >
      <IconFile size={12} />
    </span>
  )
}

function useMarquee(): {
  on: boolean
  box: RefObject<HTMLSpanElement | null>
  text: RefObject<HTMLElement | null>
  start: () => void
  stop: () => void
} {
  const [overflow, setOverflow] = useState(0)
  const box = useRef<HTMLSpanElement>(null)
  const text = useRef<HTMLElement>(null)
  useEffect(() => {
    const el = text.current
    if (!overflow || !el) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const spec = marqueeAnim(overflow)
    if (!spec) return
    const anim = el.animate(spec.frames, spec.timing)
    return () => anim.cancel()
  }, [overflow])
  const start = (): void => {
    const t = box.current
    const clipped = t ? t.scrollWidth - t.clientWidth : 0
    if (clipped > 0) setOverflow(clipped)
  }
  return { on: overflow > 0, box, text, start, stop: () => setOverflow(0) }
}

interface SidebarActions {
  openRow: (id: string) => void
  rowMenu: (e: MouseEvent, id: string) => void
  rowEnter: (e: MouseEvent, id: string) => void
  leave: () => void
  openParked: (e: MouseEvent, id: string) => void
  toggleFold: (id: string) => void
  selectWs: (path: string) => void
  toggleCollapsed: (path: string) => void
  headMenu: (e: MouseEvent, path: string) => void
  headEnter: (e: MouseEvent, path: string) => void
  dragStart: (e: DragEvent<HTMLElement>, path: string) => void
  dragEnd: () => void
  gitEnter: (e: MouseEvent, path: string) => void
  gitLeave: (e: MouseEvent, path: string) => void
  behindClick: (e: MouseEvent, path: string) => void
  closeCards: () => void
  openDoor: (path: string, isGit: boolean) => void
}

const MARK_GAP = '\u0000'

function MarksAt({ at, marks }: { at: RowMark['at']; marks: string }): JSX.Element {
  const labels = marks.split(MARK_GAP)
  return (
    <>
      {fillsOf(ROW_MARK).map(({ at: place, Mark }, i) =>
        place === at && labels[i] ? <Mark key={i} label={labels[i]} /> : null
      )}
    </>
  )
}

const SessionRowView = memo(function SessionRowView({
  id,
  className,
  tabId,
  tooltip,
  marks,
  resident,
  title,
  callingClass,
  callingReason,
  badgeText,
  badgeLines,
  badgeHeading,
  badgeRunning,
  slowed,
  callingHidden,
  hiddenCount,
  parent,
  folded,
  backend,
  worktree,
  memory,
  activity,
  activityTitle,
  actions
}: {
  id: string
  className: string
  tabId: string | undefined
  tooltip: string | undefined
  marks: string
  resident: boolean
  title: string
  callingClass: string | undefined
  callingReason: string | undefined
  badgeText: string | undefined
  badgeLines: string | undefined
  badgeHeading: string | undefined
  badgeRunning: boolean
  slowed: boolean
  callingHidden: number
  hiddenCount: number
  parent: boolean
  folded: boolean
  backend: BackendId
  worktree: string
  memory: string | undefined
  activity: string | undefined
  activityTitle: string | undefined
  actions: SidebarActions
}): JSX.Element {
  const mq = useMarquee()
  return (
    <div
      className={className}
      data-tab-id={tabId}
      title={tooltip}
      onClick={() => actions.openRow(id)}
      onContextMenu={(e) => actions.rowMenu(e, id)}
      onMouseEnter={(e) => {
        actions.rowEnter(e, id)
        mq.start()
      }}
      onMouseLeave={() => {
        actions.leave()
        mq.stop()
      }}
    >
      <div className="ws-tab-main">
        <MarksAt at="title" marks={marks} />
        {resident && (
          <span
            className="ws-tab-resident"
            title="Keep running — never sleeps, and starts again each time Koloft opens"
          >
            <IconPin size={12} />
          </span>
        )}
        <span ref={mq.box} className={'ws-tab-title' + (mq.on ? ' mq' : '')}>
          <i ref={mq.text}>{title}</i>
        </span>
        {tabId && <UnseenFileMark tabId={tabId} />}
        {callingClass !== undefined && <span className={callingClass} title={callingReason} />}
        {slowed && (
          <button className="ws-tab-parked" title={SLOWED_TITLE}>
            slowed
          </button>
        )}
        {badgeText !== undefined && (
          <button
            className={'ws-tab-parked' + (badgeRunning ? ' bg-run' : '')}
            title={badgeLines}
            aria-label={badgeHeading}
            data-menu={PARKED_CARD}
            onClick={(e) => actions.openParked(e, id)}
          >
            {badgeText}
          </button>
        )}
        {callingHidden > 0 && (
          <span className="ws-tab-parked ws-unread-count" title={sessionsNeedYou(callingHidden)}>
            {callingHidden}
          </span>
        )}
        {folded && (
          <span className="ws-tab-parked" title={sessionsInside(hiddenCount)}>
            {hiddenCount}
          </span>
        )}
        {parent && (
          <button
            className="icobtn ws-tab-fold"
            title={folded ? 'Unfold' : 'Fold'}
            aria-label={folded ? 'Unfold' : 'Fold'}
            onClick={(e) => {
              e.stopPropagation()
              actions.toggleFold(id)
            }}
          >
            {folded ? <IconChevronRight size={12} /> : <IconChevronDown size={12} />}
          </button>
        )}
      </div>
      <div className="ws-tab-sub">
        <MarksAt at="sub" marks={marks} />
        <SessionBackendIcon backend={backend} />
        <span>{worktree}</span>
        {memory !== undefined && <span>{memory}</span>}
      </div>
      {activity !== undefined && (
        <div className="ws-tab-act" title={activityTitle}>
          {activity}
        </div>
      )}
    </div>
  )
})

const WorkspaceHead = memo(function WorkspaceHead({
  path,
  name,
  missing,
  isGit,
  remoteHost,
  remoteTitle,
  remoteConnected,
  remoteDot,
  gitPanel,
  open,
  active,
  callingInside,
  behindCls,
  behindLabel,
  behindName,
  actions
}: {
  path: string
  name: string
  missing: boolean
  isGit: boolean
  remoteHost: string | undefined
  remoteTitle: string | undefined
  remoteConnected: boolean
  remoteDot: string | undefined
  gitPanel: boolean
  open: boolean
  active: boolean
  callingInside: number
  behindCls: string | undefined
  behindLabel: string | undefined
  behindName: string | undefined
  actions: SidebarActions
}): JSX.Element {
  const mq = useMarquee()
  const door = doorFor(isGit)
  const listsReachable = remoteHost === undefined || remoteConnected
  return (
    <div
      className={'ws-head' + (missing ? ' missing' : '') + (active ? ' active' : '')}
      title={missing ? 'folder deleted' : path}
      draggable
      onDragStart={(e) => actions.dragStart(e, path)}
      onDragEnd={actions.dragEnd}
      onClick={() => {
        if (missing) return
        actions.selectWs(path)
      }}
      onContextMenu={(e) => actions.headMenu(e, path)}
      onMouseEnter={(e) => {
        actions.headEnter(e, path)
        mq.start()
      }}
      onMouseLeave={() => {
        actions.leave()
        mq.stop()
      }}
    >
      <span
        className="fico"
        title={open ? 'Fold' : 'Unfold'}
        onClick={(e) => {
          e.stopPropagation()
          actions.toggleCollapsed(path)
        }}
      >
        {open ? <IconFolderOpen size={15} /> : <IconFolder size={15} />}
      </span>
      <span ref={mq.box} className={'ws-name' + (mq.on ? ' mq' : '')}>
        <i ref={mq.text}>{name}</i>
      </span>
      {remoteHost !== undefined && (
        <span className="ws-remote" title={remoteTitle}>
          {remoteHost}
          <span className={'ws-conn' + (remoteConnected ? ' on' : '')} title={remoteDot} />
        </span>
      )}
      {isGit && !missing && (
        <span
          className="ws-git"
          data-menu={FRESHNESS_CARD}
          title={gitPanel ? NO_INHERITED_TOOLTIP : 'git repository'}
          onMouseEnter={gitPanel ? (e) => actions.gitEnter(e, path) : undefined}
          onMouseLeave={gitPanel ? (e) => actions.gitLeave(e, path) : undefined}
        >
          <IconBranch size={12} />
          {behindCls !== undefined && (
            <button
              className={behindCls}
              aria-label={behindName}
              onClick={(e) => actions.behindClick(e, path)}
            >
              {behindLabel}
            </button>
          )}
          {fillsOf(WORKSPACE_GIT_PART).map(({ Mark }, i) => (
            <Mark key={i} path={path} reachable={listsReachable} closeCards={actions.closeCards} />
          ))}
        </span>
      )}
      {callingInside > 0 && (
        <span className="ws-tab-parked ws-unread-count" title={sessionsNeedYou(callingInside)}>
          {callingInside}
        </span>
      )}
      {!missing && (
        <button
          className="hact"
          title={door.title}
          aria-label={door.title}
          onClick={(e) => {
            e.stopPropagation()
            actions.openDoor(path, isGit)
          }}
        >
          <door.Icon size={16} />
        </button>
      )}
    </div>
  )
})

interface FloatingCtl {
  armMenu: (e: { buttons: number }, el: HTMLElement, target: MenuTarget) => void
  hoverMenu: (e: MouseEvent, targetWhenItOpens: () => MenuTarget) => void
  menuNow: (e: MouseEvent, target: MenuTarget) => void
  scheduleClose: () => void
  dismissMenu: () => void
  openCard: (el: HTMLElement, path: string) => void
  leaveCard: () => void
  openParked: (el: HTMLElement, rowId: string) => void
  closeAll: () => void
}

function SidebarFloating({
  ctl,
  launchable,
  onNewSession,
  onNewWorktreeSession,
  onRestoreSession,
  onSessionDefaults,
  onProjectSettings,
  onWorkspaceConnectors,
  hasConnectorAccounts,
  onRemoveWorkspace
}: {
  ctl: RefObject<FloatingCtl | null>
  launchable: Record<HostId, LaunchMenu>
  onNewSession: (wsPath: string, backend?: BackendId) => void
  onNewWorktreeSession: (wsPath: string) => void
  onRestoreSession: (wsPath: string) => void
  onSessionDefaults: (wsPath: string) => void
  onProjectSettings: (wsPath: string) => void
  onWorkspaceConnectors: (wsPath: string) => void
  hasConnectorAccounts: boolean
  onRemoveWorkspace: (wsPath: string) => void
}): JSX.Element {
  const rows = useStore((s) => s.workspaceRows)
  const sessions = useStore((s) => s.sessions)
  const leftovers = useStore((s) => s.leftovers)
  const storeTabs = useStore((s) => s.tabs)
  const sidebarHidden = useStore((s) => s.settings.sidebarHidden)
  const accounts = useStore((s) => s.accounts)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [fresh, setFresh] = useState<{ path: string; left: number; top: number } | null>(null)
  const [parkedPop, setParkedPop] = useState<{ rowId: string; left: number; top: number } | null>(
    null
  )
  const [backgroundStops, setBackgroundStops] = useState<Record<string, BackgroundStop>>({})
  const freshBusy = useRef(false)
  const setFreshBusy = useCallback((busy: boolean) => {
    freshBusy.current = busy
  }, [])
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cardTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const menuWaitsForMove = useRef<{ el: HTMLElement; target: () => MenuTarget } | null>(null)

  const clearTimers = (): void => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    if (leaveTimer.current) clearTimeout(leaveTimer.current)
    hoverTimer.current = null
    leaveTimer.current = null
    menuWaitsForMove.current = null
  }

  const closeAll = (): void => {
    clearTimers()
    setMenu(null)
    setParkedPop(null)
    if (!freshBusy.current) setFresh(null)
  }
  useEffect(() => {
    if (sidebarHidden) closeAll()
  }, [sidebarHidden])

  useDismissOnOutside(!!menu, setMenu, ROW_MENU)
  useDismissOnOutside(!!parkedPop, setParkedPop, PARKED_CARD)

  const tabIdFor = (sessionId: string): string | undefined =>
    liveTabOf(sessionId, sessions, storeTabs)

  const parkedFor = (row: SessionRow) => {
    const tabId = rowLookups(sessions, storeTabs, []).tabOf(row)
    const sess = tabId ? sessions.find((s) => s.tabId === tabId) : undefined
    return { tabId, badge: sessionActivityBadge(sess, leftovers[row.id]) }
  }

  useEffect(() => {
    const listed = new Set(
      sessions.flatMap((s) => (s.background ?? []).map((b) => backgroundStopKey(s.tabId, b.id)))
    )
    setBackgroundStops((all) => {
      const kept = Object.entries(all).filter(([key]) => listed.has(key))
      return kept.length === Object.keys(all).length ? all : Object.fromEntries(kept)
    })
  }, [sessions])

  const stopBackground = (tabId: string, item: BackgroundItem): void => {
    const key = backgroundStopKey(tabId, item.id)
    const settle = (stop: BackgroundStop): void =>
      setBackgroundStops((all) => ({ ...all, [key]: stop }))
    settle({ state: 'stopping' })
    window.api.sessions.stopBackground(tabId, item.id).then(
      (why) => settle(why ? { state: 'failed', why } : { state: 'stopped' }),
      (error: unknown) => settle({ state: 'failed', why: String(error) })
    )
  }

  const menuItemCount = (t: MenuTarget): number => {
    if (t.kind === 'workspace')
      return workspaceMenuCount(
        { missing: t.missing, isGit: t.isGit },
        fillsOf(WORKSPACE_MENU).length + (hasConnectorAccounts ? 1 : 0)
      )
    const ended = endedTabOf(t.row, storeTabs, sessions)
    if (ended) {
      if (!ended.ended.why) return 2
      return fullCloseTarget(ended, sessions) !== null ? 4 : 3
    }
    if (t.row.pending) return 1
    if (t.row.inBackground) return 4
    return t.row.running ? 3 : unseenTurnOf(sessions, t.row.id) ? 4 : 5
  }

  const openMenuAt = (el: HTMLElement, target: MenuTarget): void => {
    const pos = menuPosFor(el, menuItemCount(target))
    setMenu({ target, ...pos })
  }

  const armMenu = (e: { buttons: number }, el: HTMLElement, target: MenuTarget): void => {
    const draggingThrough = e.buttons !== 0
    if (draggingThrough) return
    hoverTimer.current = setTimeout(() => openMenuAt(el, target), HOVER_MENU_MS)
  }
  const latestArmMenu = useRef(armMenu)
  latestArmMenu.current = armMenu
  // PLATFORM§24
  useEffect(() => {
    const armOnFirstMoveOverRow = (e: globalThis.MouseEvent): void => {
      const waiting = menuWaitsForMove.current
      if (!waiting) return
      menuWaitsForMove.current = null
      if (!waiting.el.contains(e.target as Node)) return
      latestArmMenu.current(e, waiting.el, waiting.target())
    }
    window.addEventListener('mousemove', armOnFirstMoveOverRow)
    return () => window.removeEventListener('mousemove', armOnFirstMoveOverRow)
  }, [])
  const scheduleClose = (): void => {
    clearTimers()
    leaveTimer.current = setTimeout(() => setMenu(null), MENU_LEAVE_MS)
  }
  const keepMenu = (): void => {
    if (leaveTimer.current) clearTimeout(leaveTimer.current)
    leaveTimer.current = null
  }

  const keepCard = (): void => {
    if (cardTimer.current) clearTimeout(cardTimer.current)
    cardTimer.current = null
  }
  const enterCard = (): void => {
    clearTimers()
    keepCard()
  }
  const openCard = (el: HTMLElement, path: string): void => {
    enterCard()
    setMenu(null)
    if (freshBusy.current) return
    setFresh({ path, ...cardPosFor(el) })
  }
  const leaveCard = (): void => {
    keepCard()
    cardTimer.current = setTimeout(() => {
      if (!freshBusy.current) setFresh(null)
    }, MENU_LEAVE_MS)
  }

  useImperativeHandle(ctl, () => ({
    armMenu,
    hoverMenu: (e, targetWhenItOpens) => {
      clearTimers()
      menuWaitsForMove.current = { el: e.currentTarget as HTMLElement, target: targetWhenItOpens }
    },
    menuNow: (e, target) => {
      e.preventDefault()
      e.stopPropagation()
      clearTimers()
      openMenuAt(e.currentTarget as HTMLElement, target)
    },
    scheduleClose,
    dismissMenu: () => {
      clearTimers()
      setMenu(null)
    },
    openCard,
    leaveCard,
    openParked: (el, rowId) => {
      clearTimers()
      setMenu(null)
      setParkedPop({ rowId, ...cardPosFor(el) })
    },
    closeAll
  }))

  const copy = (text: string): void => {
    navigator.clipboard?.writeText(text).catch(() => {})
  }

  const revealOrCopyPath = (t: Extract<MenuTarget, { kind: 'session' }>): JSX.Element => {
    const remoteHost = machineOf(t.wsPath)
    const label = remoteHost ? 'Copy path' : 'Reveal in Finder'
    const dir = t.row.revealDir
    if (!dir) return <div className="mi disabled">{label}</div>
    return (
      <div
        className="mi"
        onClick={() => {
          setMenu(null)
          if (remoteHost) copy(remoteCopyText(remoteHost, dir))
          else window.api.os.reveal(dir)
        }}
      >
        {label}
      </div>
    )
  }

  const keepRunningItem = (row: SessionRow): JSX.Element => (
    <div
      className="mi"
      onClick={() => {
        setMenu(null)
        window.api.sessions.setResident(row.id, !row.resident)
      }}
    >
      Keep running
      {row.resident && (
        <span className="k on">
          <IconCheck size={14} />
        </span>
      )}
    </div>
  )

  const copyIdItem = (row: SessionRow): JSX.Element => (
    <div
      className="mi"
      onClick={() => {
        setMenu(null)
        copy(row.nativeSessionId ?? agentSessionId(row.id))
      }}
    >
      Copy session ID
    </div>
  )

  const stopInBackground = async (row: SessionRow): Promise<void> => {
    const why = await window.api.sessions.stopInBackground(row.id).catch(ipcErrorText)
    if (why) useStore.getState().showToast(why)
  }

  const renderMenu = (): JSX.Element | null => {
    if (!menu) return null
    const { target } = menu
    const style = { left: menu.left, top: menu.top }
    if (target.kind === 'workspace') {
      const {
        named: namedMethods,
        sole: soleMethod,
        unavailable
      } = launchable[hostOf(target.wsPath)]
      const newSessionItem = (label: string, backend?: BackendId, key?: string): JSX.Element => {
        const shut =
          unavailable.includes(backend ?? soleMethod) ||
          (accounts && noAccountLine(accounts, backend ?? soleMethod))
        return (
          <div
            className={'mi' + (shut ? ' disabled' : '')}
            onClick={() => {
              setMenu(null)
              onNewSession(target.wsPath, backend)
            }}
          >
            {label}
            {key && <span className="k">{key}</span>}
          </div>
        )
      }
      const hasHistory = rows.some(
        (r) => r.workspace.path === target.wsPath && r.workspace.hasHistory
      )
      return (
        <div className="menu" style={style} onMouseEnter={keepMenu} onMouseLeave={scheduleClose}>
          {!target.missing && (
            <>
              {namedMethods
                ? newSessionItem(
                    `New ${BACKEND_LABEL[namedMethods[0]]} session`,
                    namedMethods[0],
                    '⌘N'
                  )
                : newSessionItem('New session', undefined, '⌘N')}
              {namedMethods?.slice(1).map((other) => (
                <Fragment key={other}>
                  {newSessionItem(`New ${BACKEND_LABEL[other]} session`, other)}
                </Fragment>
              ))}
              {target.isGit && (
                <div
                  className="mi"
                  onClick={() => {
                    setMenu(null)
                    onNewWorktreeSession(target.wsPath)
                  }}
                >
                  New worktree session…<span className="k">⇧⌘N</span>
                </div>
              )}
              <div
                className={'mi' + (hasHistory ? '' : ' disabled')}
                onClick={() => {
                  setMenu(null)
                  onRestoreSession(target.wsPath)
                }}
              >
                Restore session…
              </div>
              <div
                className="mi"
                onClick={() => {
                  setMenu(null)
                  onSessionDefaults(target.wsPath)
                }}
              >
                Session defaults…
              </div>
              {rows.some(
                ({ workspace }) =>
                  workspace.path === target.wsPath && workspace.answeredAboutItsSettings
              ) && (
                <div
                  className="mi"
                  onClick={() => {
                    setMenu(null)
                    onProjectSettings(target.wsPath)
                  }}
                >
                  Project&apos;s settings…
                </div>
              )}
              {hasConnectorAccounts && (
                <div
                  className="mi"
                  onClick={() => {
                    setMenu(null)
                    onWorkspaceConnectors(target.wsPath)
                  }}
                >
                  Connectors…
                </div>
              )}
              {fillsOf(WORKSPACE_MENU).map((entry) => (
                <div
                  key={entry.label}
                  className="mi"
                  onClick={() => {
                    setMenu(null)
                    entry.run(target.wsPath)
                  }}
                >
                  {entry.label}
                </div>
              ))}
              <div className="sep" />
            </>
          )}
          <div
            className="mi danger"
            onClick={() => {
              setMenu(null)
              onRemoveWorkspace(target.wsPath)
            }}
          >
            Remove workspace
          </div>
        </div>
      )
    }
    const { row } = target
    const ended = endedTabOf(row, storeTabs, sessions)
    if (ended) {
      const isUnexpectedExit = !!ended.ended.why
      const handoffBackend = isUnexpectedExit && isSessionKind(ended.kind) ? ended.kind : null
      const canCloseForGood = isUnexpectedExit && fullCloseTarget(ended, sessions) !== null
      return (
        <div className="menu" style={style} onMouseEnter={keepMenu} onMouseLeave={scheduleClose}>
          <div
            className="mi"
            onClick={() => {
              setMenu(null)
              useStore.getState().activateTab(ended.id)
              useStore.getState().restartActiveSession()
            }}
          >
            Start again<span className="k">⇧⌘R</span>
          </div>
          {handoffBackend && (
            <div
              className="mi"
              onClick={() => {
                setMenu(null)
                handEndedSessionToNew(ended, handoffBackend, target.wsPath, row, sessions)
              }}
            >
              Hand to a new session
            </div>
          )}
          {isUnexpectedExit && <div className="sep" />}
          <div
            className="mi"
            onClick={() => {
              setMenu(null)
              requestCloseTab(ended.id)
            }}
          >
            Close{!canCloseForGood && <span className="k">⌘W</span>}
          </div>
          {canCloseForGood && (
            <div
              className="mi danger"
              onClick={() => {
                setMenu(null)
                requestCloseSession(ended.id)
              }}
            >
              Close for good<span className="k">⌘W</span>
            </div>
          )}
        </div>
      )
    }
    if (row.pending) {
      return (
        <div className="menu" style={style} onMouseEnter={keepMenu} onMouseLeave={scheduleClose}>
          <div
            className="mi"
            onClick={() => {
              setMenu(null)
              window.api.terminal.kill(row.id)
            }}
          >
            Cancel
          </div>
        </div>
      )
    }
    if (row.inBackground) {
      const tabId = row.running ? tabIdFor(row.id) : undefined
      return (
        <div className="menu" style={style} onMouseEnter={keepMenu} onMouseLeave={scheduleClose}>
          <div
            className="mi"
            onClick={() => {
              setMenu(null)
              if (tabId) requestCloseTab(tabId)
              else openSessionRow(row, target.wsPath)
            }}
          >
            {tabId ? (
              'Close'
            ) : (
              <>
                Open<span className="k">↩</span>
              </>
            )}
          </div>
          {revealOrCopyPath(target)}
          {copyIdItem(row)}
          <div
            className="mi"
            onClick={() => {
              setMenu(null)
              void stopInBackground(row)
            }}
          >
            Stop
          </div>
        </div>
      )
    }
    if (row.running) {
      return (
        <div className="menu" style={style} onMouseEnter={keepMenu} onMouseLeave={scheduleClose}>
          {revealOrCopyPath(target)}
          {copyIdItem(row)}
          {keepRunningItem(row)}
          <div
            className="mi"
            onClick={() => {
              setMenu(null)
              if (isOrphanRow(row, sessions, storeTabs)) offerForceCloseUnlessMainHasBoundIt(row)
              else requestCloseTab(tabIdFor(row.id) ?? null)
            }}
          >
            Close
          </div>
        </div>
      )
    }
    return (
      <div className="menu" style={style} onMouseEnter={keepMenu} onMouseLeave={scheduleClose}>
        <div className="mi head">{relTime(row.mtime, Date.now())}</div>
        <div className="sep" />
        <div
          className="mi"
          onClick={() => {
            setMenu(null)
            openSessionRow(row, target.wsPath)
          }}
        >
          Resume<span className="k">↩</span>
        </div>
        {revealOrCopyPath(target)}
        {copyIdItem(row)}
        {keepRunningItem(row)}
        {!unseenTurnOf(sessions, row.id) && (
          <div
            className="mi"
            onClick={() => {
              setMenu(null)
              void window.api.sessions.archive(row.id)
            }}
          >
            Remove from list
          </div>
        )}
      </div>
    )
  }

  const renderParked = (): JSX.Element | null => {
    if (!parkedPop) return null
    const row = rows.flatMap((w) => w.rows).find((r) => r.id === parkedPop.rowId)
    const parked = row ? parkedFor(row) : null
    const badge = parked?.badge
    if (!parked || !badge) return null
    const { tabId } = parked
    return (
      <div
        className="tbu-pop parked"
        data-menu={PARKED_CARD}
        style={{ left: parkedPop.left, top: parkedPop.top }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tbu-pop-head">
          <span>{badge.heading}</span>
        </div>
        <div className="tbu-row">
          {badge.lines.map((line, index) => (
            <div key={`${index}:${line}`} className="parked-line">
              {line}
            </div>
          ))}
        </div>
        <div className="tbu-sep" />
        <div className="tbu-row parked-hint">{badge.hint}</div>
        {tabId &&
          badge.stoppable.map((item) => {
            const stop = backgroundStops[backgroundStopKey(tabId, item.id)]
            const stopping = stop?.state === 'stopping' || stop?.state === 'stopped'
            return (
              <Fragment key={item.id}>
                <button
                  className="tbu-act"
                  title={item.label}
                  disabled={stopping}
                  onClick={() => stopBackground(tabId, item)}
                >
                  {stopping ? 'Stopping' : 'Stop'} {stopButtonLabel(item.label)}
                </button>
                {stop?.state === 'failed' && (
                  <div className="tbu-row">
                    <div className="fx-note warn">{stop.why}</div>
                  </div>
                )}
              </Fragment>
            )
          })}
        {(leftovers[parkedPop.rowId] ?? []).map((p) => (
          <button
            key={p.pid}
            className="tbu-act"
            title={p.command}
            onClick={() => void window.api.sessions.stopLeftover(parkedPop.rowId, p.pid)}
          >
            Stop {leftoverLabel(p)}
          </button>
        ))}
      </div>
    )
  }

  const renderFresh = (): JSX.Element | null => {
    if (!fresh) return null
    const w = rows.find((r) => r.workspace.path === fresh.path)
    if (!w) return null
    const f = freshnessShown(w.workspace.freshness) ? w.workspace.freshness : undefined
    if (!f && gitPartsOf(w.workspace).length === 0 && !w.workspace.gitPickable) return null
    return (
      <FreshnessPopover
        key={fresh.path}
        f={f}
        ws={w.workspace}
        left={fresh.left}
        top={fresh.top}
        onClose={() => setFresh(null)}
        onBusy={setFreshBusy}
        onMouseEnter={enterCard}
        onMouseLeave={leaveCard}
      />
    )
  }

  return (
    <>
      <div data-menu={ROW_MENU} style={{ display: 'contents' }}>
        {renderMenu()}
      </div>
      {renderFresh()}
      {renderParked()}
    </>
  )
}

export const WorkspaceSidebar = memo(function WorkspaceSidebar({
  onNewSession,
  launchable,
  onNewWorktreeSession,
  onRestoreSession,
  onSessionDefaults,
  onProjectSettings,
  onWorkspaceConnectors
}: {
  onNewSession: (wsPath: string, backend?: BackendId) => void
  launchable: Record<HostId, LaunchMenu>
  onNewWorktreeSession: (wsPath: string) => void
  onRestoreSession: (wsPath: string) => void
  onSessionDefaults: (wsPath: string) => void
  onProjectSettings: (wsPath: string) => void
  onWorkspaceConnectors: (wsPath: string) => void
}): JSX.Element {
  const hasConnectorAccounts = useHasConnectorAccounts()
  const listedRows = useStore((s) => s.workspaceRows)
  const welcomeActive = useStore((s) => s.welcomeActive)
  const listedClaimed = useStore((s) => s.claimedWorkspaces)
  const markOfs = fillsOf(ROW_MARK).map((m) => m.useMarkOf())
  const sessions = useStore((s) => s.sessions)
  const leftovers = useStore((s) => s.leftovers)
  const attention = useStore((s) => s.attention)
  const storeTabs = useStore((s) => s.tabs)
  const { workspaceRows: rows } = useMemo(
    () =>
      shownRows({ workspaceRows: listedRows, claimedWorkspaces: listedClaimed, tabs: storeTabs }),
    [listedRows, listedClaimed, storeTabs]
  )
  const activeTabId = useStore((s) => s.activeTabId)
  const ownerAsks = useAskedTabs()
  const resumeLaunch = useStore((s) => s.resumeLaunch)
  const selectedWs = useStore((s) => s.selectedWs)
  const showToast = useStore((s) => s.showToast)
  const machine = useStore((s) => s.machine)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [foldedRows, setFoldedRows] = useState<Record<string, boolean>>({})
  const [drag, setDrag] = useState<{ path: string; over: number | null } | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<{
    path: string
    running: number
    lost: number
    dirty: DirtyTab[]
  } | null>(null)
  const [removing, setRemoving] = useState(false)
  const removeCancelRef = useRef<HTMLButtonElement>(null)
  const confirmOrphan = useStore((s) => s.orphanConfirm)
  const setConfirmOrphan = useStore((s) => s.setOrphanConfirm)
  const floating = useRef<FloatingCtl | null>(null)
  for (const line of fillsOf(WORKSPACE_LINE)) line.useWatch()

  useEffect(() => {
    if (confirmRemove && confirmRemove.dirty.length > 0) removeCancelRef.current?.focus()
  }, [confirmRemove])

  useEffect(() => {
    const cold = new Set<string>()
    for (const w of rows) for (const r of w.rows) if (!r.running) cold.add(r.id)
    releaseSettledResumes(cold)
  }, [rows])

  const listRef = useRef<HTMLDivElement>(null)
  const fitHeads = useCallback((): void => {
    const list = listRef.current
    if (list)
      for (const { fit } of fillsOf(WORKSPACE_GIT_PART))
        fit(list.querySelectorAll<HTMLElement>('.ws-head'))
  }, [])
  useLayoutEffect(fitHeads, [rows, fitHeads])
  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const ro = new ResizeObserver(fitHeads)
    ro.observe(list)
    return () => ro.disconnect()
  }, [fitHeads])

  const reveal = useStore((s) => s.revealRow)
  const sidebarHidden = useStore((s) => s.settings.sidebarHidden)
  const revealed = useRef<typeof reveal>(null)
  useLayoutEffect(() => {
    if (!reveal || reveal === revealed.current || sidebarHidden) return
    revealed.current = reveal
    const st = useStore.getState()
    const lookNow = rowLookups(st.sessions, st.tabs, st.attention)
    for (const w of everyWorkspaceRows(shownRows(st))) {
      const row = w.rows.find(
        (r) => (endedTabOf(r, st.tabs, st.sessions)?.id ?? lookNow.tabOf(r)) === reveal.tabId
      )
      if (!row) continue
      setCollapsed((c) => (c[w.workspace.path] ? { ...c, [w.workspace.path]: false } : c))
      const byId = new Map(w.rows.map((r) => [r.id, r]))
      setFoldedRows((f) => {
        let next = f
        const seen = new Set<string>()
        for (let at = row.parentId; at && !seen.has(at); at = byId.get(at)?.parentId) {
          seen.add(at)
          if (next[at]) next = { ...next, [at]: false }
        }
        return next
      })
      const frame = requestAnimationFrame(() =>
        listRef.current
          ?.querySelector(rowSelector(reveal.tabId))
          ?.scrollIntoView({ block: 'nearest' })
      )
      return () => cancelAnimationFrame(frame)
    }
  }, [reveal, sidebarHidden])

  const now = new Date()
  const look = rowLookups(sessions, storeTabs, attention)
  const callingAmong = (list: SessionRow[]): number =>
    list.filter((r) => {
      const mark = look.attentionOn(r.id, look.tabOf(r))
      return !!mark && asksTheOwner(mark)
    }).length
  const live = useRef({ onNewSession, onNewWorktreeSession })
  live.current = { onNewSession, onNewWorktreeSession }

  const actions = useMemo<SidebarActions>(() => {
    const rowTarget = (id: string): Extract<MenuTarget, { kind: 'session' }> => {
      const w = everyWorkspaceRows(shownRows(useStore.getState())).find((w) =>
        w.rows.some((r) => r.id === id)
      )!
      const row = w.rows.find((r) => r.id === id)!
      const { sessions, tabs } = useStore.getState()
      const running = rowLookups(sessions, tabs, []).running(row)
      return { kind: 'session', wsPath: w.workspace.path, row: { ...row, running } }
    }
    const wsTarget = (path: string): MenuTarget => {
      const ws = useStore.getState().workspaceRows.find((w) => w.workspace.path === path)!.workspace
      return { kind: 'workspace', wsPath: path, missing: ws.missing, isGit: ws.isGit }
    }
    return {
      openRow: (id) => {
        floating.current?.dismissMenu()
        const { row, wsPath } = rowTarget(id)
        const { sessions, tabs } = useStore.getState()
        const tabId = liveTabOf(row.id, sessions, tabs)
        if (tabId) void window.api.machine.free(tabId)
        openSessionRow(row, wsPath)
      },
      rowMenu: (e, id) => floating.current?.menuNow(e, rowTarget(id)),
      rowEnter: (e, id) => floating.current?.hoverMenu(e, () => rowTarget(id)),
      leave: () => floating.current?.scheduleClose(),
      openParked: (e, id) => {
        e.stopPropagation()
        floating.current?.openParked(e.currentTarget as HTMLElement, id)
      },
      toggleFold: (id) => setFoldedRows((f) => ({ ...f, [id]: !f[id] })),
      selectWs: (path) => useStore.getState().selectWorkspace(path),
      toggleCollapsed: (path) => setCollapsed((c) => ({ ...c, [path]: !c[path] })),
      headMenu: (e, path) => floating.current?.menuNow(e, wsTarget(path)),
      headEnter: (e, path) => floating.current?.hoverMenu(e, () => wsTarget(path)),
      dragStart: (e, path) => {
        floating.current?.closeAll()
        e.dataTransfer.effectAllowed = 'move'
        // PLATFORM§10
        e.dataTransfer.setData('text/plain', path)
        setDrag({ path, over: null })
      },
      dragEnd: () => setDrag(null),
      gitEnter: (e, path) => floating.current?.openCard(e.currentTarget as HTMLElement, path),
      gitLeave: (e, path) => {
        floating.current?.leaveCard()
        const head = (e.currentTarget as HTMLElement).closest('.ws-head')
        floating.current?.armMenu(e, head as HTMLElement, wsTarget(path))
      },
      behindClick: (e, path) => {
        e.stopPropagation()
        floating.current?.openCard((e.currentTarget as HTMLElement).parentElement!, path)
      },
      closeCards: () => floating.current?.closeAll(),
      openDoor: (path, isGit) => {
        floating.current?.dismissMenu()
        if (isGit) live.current.onNewWorktreeSession(path)
        else live.current.onNewSession(path)
      }
    }
  }, [])

  const wsPaths = rows.map((r) => r.workspace.path)
  const dragOverWorkspaces = (e: DragEvent<HTMLElement>): void => {
    if (!drag) return
    e.preventDefault()
    const block = (e.target as Element).closest<HTMLElement>('.ws[data-ws-path]')
    let over: number | null = null
    if (block) {
      const box = block.getBoundingClientRect()
      const view = e.currentTarget.getBoundingClientRect()
      const shownTop = Math.max(box.top, view.top)
      const shownBottom = Math.min(box.bottom, view.bottom)
      const below = e.clientY >= (shownTop + shownBottom) / 2
      const slot = wsPaths.indexOf(block.dataset.wsPath ?? '') + (below ? 1 : 0)
      const from = wsPaths.indexOf(drag.path)
      if (slot !== from && slot !== from + 1) over = slot
    }
    if (drag.over !== over) setDrag({ ...drag, over })
  }
  const dropWorkspace = (e: DragEvent<HTMLElement>): void => {
    e.preventDefault()
    setDrag(null)
    if (drag?.over == null) return
    void window.api.workspace.move(drag.path, wsPaths[drag.over] ?? null)
  }

  const forceCloseSession = async (id: string): Promise<void> => {
    const r = await window.api.sessions.forceClose(id)
    if (!r.ok && !r.ownerToldWhy && rowStillOrphaned(id)) showToast(FORCE_CLOSE_FAILED_NOTICE)
  }

  const rowStillOrphaned = (id: string): boolean => {
    const st = useStore.getState()
    return everyWorkspaceRows(shownRows(st)).some((w) =>
      w.rows.some(
        (r) =>
          r.id === id &&
          !endedTabOf(r, st.tabs, st.sessions) &&
          isOrphanRow(r, st.sessions, st.tabs)
      )
    )
  }

  useEffect(() => {
    if (confirmOrphan && !rowStillOrphaned(confirmOrphan)) setConfirmOrphan(null)
  }, [confirmOrphan, listedRows, listedClaimed, sessions, storeTabs])

  const askBeforeRemoving = (
    path: string,
    r: { running: number; jobs: number },
    dirty: DirtyTab[] = []
  ): void => {
    setRemoving(false)
    setConfirmRemove({ path, running: r.running, lost: r.jobs, dirty })
  }

  const removeOnceTextIsSettled = async (path: string, toDiscard: DirtyTab[]): Promise<void> => {
    const r = await window.api.workspace.remove(path)
    if (r.running > 0) return askBeforeRemoving(path, r, toDiscard)
    discardAll(toDiscard)
    if (!r.removed) await removeWorkspaceForGood(path)
  }

  const removeWorkspace = async (path: string): Promise<void> => {
    const dirty = dirtyInWorkspace(path)
    const running = (rows.find((w) => w.workspace.path === path)?.rows ?? []).filter(
      (r) => look.running(r) || r.pending || r.inBackground
    ).length
    const lost = fillsOf(WORKSPACE_REMOVAL_LOSS)[0]?.countIn(path) ?? 0
    const plan = removePlan(running, dirty.length)
    if (plan === 'remove') {
      const r = await window.api.workspace.remove(path)
      if (!r.removed) askBeforeRemoving(path, r)
      return
    }
    if (plan === 'confirm-running') return askBeforeRemoving(path, { running, jobs: lost }, dirty)
    useStore.getState().setUnsavedPrompt({
      files: labelPaths(dirty),
      lost,
      onCancel: () => {},
      onDiscard: () => void removeOnceTextIsSettled(path, dirty),
      onSave: async () => {
        const ok = await saveAll(dirty)
        useStore.getState().setUnsavedPrompt(null)
        if (ok) void removeOnceTextIsSettled(path, [])
      }
    })
  }

  const rowRenderer = (wsPath: string): ((node: RowNode<SessionRow>) => JSX.Element) => {
    const sessionRow = (node: RowNode<SessionRow>): JSX.Element => {
      const { row } = node
      const ended = endedTabOf(row, storeTabs, sessions)
      const running = !ended && look.running(row)
      const unseen =
        running || ended ? undefined : (unseenTurnOf(sessions, row.id) ?? row.inBackground)
      const tabId = ended?.id ?? look.tabOf(row)
      const calling = look.attentionOn(row.id, tabId)
      const sess = tabId ? look.sessionOn(tabId) : undefined
      const stateCls = ended
        ? rowStateClass(false, undefined)
        : unseen
          ? rowStateClass(true, unseen.status)
          : statusUnavailable(sess)
            ? ''
            : rowStateClass(
                running,
                statusWithSecrets(sess?.status, tabId, ownerAsks),
                row.pending,
                sess?.turnOver
              )
      const badge = sessionActivityBadge(sess, leftovers[row.id])
      const launching = resumeLaunch?.id === row.id
      const active = launching || (!resumeLaunch && !!tabId && tabId === activeTabId)
      const resumingNow =
        !ended && !running && !unseen && !row.pending && (launching || look.hasAliveTab(row.id))
      const shownCls = resumingNow ? rowStateClass(false, undefined, true) : stateCls
      const asked = askedBeforeItStopped(shownCls, calling)
      const whyEnded = ended?.ended.why?.onItsRow
      const failed = whyEnded ?? failedTurnLine(shownCls, calling)
      const folded = node.children.length > 0 && !!foldedRows[row.id]
      const hidden = folded ? rowsUnder(node) : []
      return (
        <Fragment key={row.id}>
          <SessionRowView
            id={row.id}
            className={
              'ws-tab ' +
              shownCls +
              (asked ? ' asked' : '') +
              (failed ? ' failed' : '') +
              (active ? ' active' : '')
            }
            tabId={tabId}
            tooltip={
              ended
                ? endedRowTip(fullCloseTarget(ended, sessions) !== null)
                : running || unseen || row.pending
                  ? undefined
                  : relTime(row.mtime, now.getTime()) +
                    (row.invalidCwd
                      ? ' — worktree deleted; click to rebuild and resume'
                      : ' — click to resume')
            }
            marks={markOfs.map((markOf) => markOf(wsPath, row, tabId) ?? '').join(MARK_GAP)}
            resident={!!row.resident}
            title={shownTitle(row.title, sess?.title)}
            callingClass={unreadMarkClass(calling)}
            callingReason={calling && attentionReason(calling)}
            badgeText={badge?.text}
            badgeLines={badge?.lines.join('\n')}
            badgeHeading={badge?.heading}
            badgeRunning={!!badge?.running}
            slowed={!!tabId && !!machine?.slowed.includes(tabId)}
            callingHidden={callingAmong(hidden)}
            hiddenCount={hidden.length}
            parent={node.children.length > 0}
            folded={folded}
            backend={row.backendId}
            worktree={
              ended
                ? `${row.worktree} · ${ended.ended.note}`
                : row.inBackground
                  ? `${row.worktree} · in the background`
                  : row.worktree
            }
            memory={memoryShown(machine, tabId)}
            activity={
              whyEnded ??
              asked ??
              failed ??
              (unseen && row.inBackground?.asks) ??
              rowActivityLine(shownCls, unseen ? { asking: calling?.asked } : sess)
            }
            activityTitle={failed}
            actions={actions}
          />
          {node.children.length > 0 && !folded && (
            <div className="ws-subtabs">{node.children.map(sessionRow)}</div>
          )}
        </Fragment>
      )
    }
    return sessionRow
  }

  return (
    <>
      <div className="island flat isl-sessions">
        <PartsAt place="sidebar-head" />
        <div
          ref={listRef}
          className="ws-list"
          onScroll={() => floating.current?.closeAll()}
          onDragOver={dragOverWorkspaces}
          onDrop={dropWorkspace}
        >
          <SessionRowsOfContext.Provider
            value={(ws) => sessionTree(ws.rows).map(rowRenderer(ws.workspace.path))}
          >
            <PartsAt place="sidebar-row" />
          </SessionRowsOfContext.Provider>
          {rows.length === 0 && !welcomeActive && (
            <div className="hint">
              No workspaces yet.
              <br />
              Press ⇧⌘O to add a folder — its sessions appear here.
            </div>
          )}

          {rows.map(({ workspace: ws, rows: sessionRows }, wsIndex) => {
            const open = !collapsed[ws.path]
            const behind = behindBadge(ws.freshness, now.getTime())
            const door = doorFor(ws.isGit)
            const callingInside = open ? 0 : callingAmong(sessionRows)
            const sessionRow = rowRenderer(ws.path)
            return (
              <div
                className={
                  'ws' +
                  (drag?.path === ws.path ? ' dragging' : '') +
                  (drag?.over === wsIndex ? ' dropbefore' : '') +
                  (drag?.over === rows.length && wsIndex === rows.length - 1 ? ' dropafter' : '')
                }
                key={ws.path}
                data-ws-path={ws.path}
              >
                <WorkspaceHead
                  path={ws.path}
                  name={workspaceName(ws)}
                  missing={ws.missing}
                  isGit={ws.isGit}
                  remoteHost={ws.remote?.host}
                  remoteTitle={ws.remote && remoteCopyText(ws.remote.host, ws.remote.path)}
                  remoteConnected={!!ws.remote?.connected}
                  remoteDot={ws.remote && remoteDotTitle(ws.remote)}
                  gitPanel={
                    freshnessShown(ws.freshness) || gitPartsOf(ws).length > 0 || !!ws.gitPickable
                  }
                  open={open}
                  active={selectedWs === ws.path && activeTabId === null}
                  callingInside={callingInside}
                  behindCls={behind?.cls}
                  behindLabel={behind?.label}
                  behindName={behind?.name}
                  actions={actions}
                />

                {open && (sessionRows.length > 0 || !ws.missing) && (
                  <div className="ws-tabs">
                    {!ws.missing &&
                      fillsOf(WORKSPACE_LINE).map(({ Line }, i) => (
                        <Line
                          key={i}
                          wsPath={ws.path}
                          now={now}
                          dismissMenu={() => floating.current?.dismissMenu()}
                        />
                      ))}
                    {sessionTree(sessionRows).map(sessionRow)}
                    {sessionRows.length === 0 && !ws.missing && (
                      <div
                        className="ws-empty"
                        title={door.title}
                        onClick={() => actions.openDoor(ws.path, ws.isGit)}
                      >
                        <door.Icon size={12} />
                        <span>{door.label}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>

      {/* ADR-0013 */}
      {createPortal(
        <>
          <SidebarFloating
            ctl={floating}
            launchable={launchable}
            onNewSession={onNewSession}
            onNewWorktreeSession={onNewWorktreeSession}
            onRestoreSession={onRestoreSession}
            onSessionDefaults={onSessionDefaults}
            onProjectSettings={onProjectSettings}
            onWorkspaceConnectors={onWorkspaceConnectors}
            hasConnectorAccounts={hasConnectorAccounts}
            onRemoveWorkspace={(path) => void removeWorkspace(path)}
          />

          {confirmRemove && (
            <div className="modal-backdrop" onClick={() => !removing && setConfirmRemove(null)}>
              <div className="modal" onClick={(e) => e.stopPropagation()}>
                <div className="modal-header">
                  Remove workspace
                  <span
                    className="modal-close"
                    onClick={() => !removing && setConfirmRemove(null)}
                    aria-label="Close"
                  >
                    <IconClose size={16} />
                  </span>
                </div>
                <div className="modal-body">
                  <div className="field-hint">
                    {removeConfirmText(confirmRemove.running, confirmRemove.lost)}
                    {confirmRemove.dirty.length > 0 &&
                      ' ' + removeUnsavedNote(confirmRemove.dirty.length)}
                  </div>
                </div>
                <div className="modal-foot">
                  <button
                    ref={removeCancelRef}
                    className="mini"
                    disabled={removing}
                    onClick={() => setConfirmRemove(null)}
                  >
                    Cancel
                  </button>
                  <button
                    className="btn-primary"
                    disabled={removing}
                    onClick={() => {
                      discardAll(confirmRemove.dirty)
                      const p = confirmRemove.path
                      setConfirmRemove(null)
                      void removeWorkspaceForGood(p)
                    }}
                  >
                    {confirmRemove.dirty.length > 0 ? 'Discard & remove' : 'Close & remove'}
                  </button>
                  {confirmRemove.dirty.length > 0 && (
                    <button
                      className="btn-primary"
                      disabled={removing}
                      onClick={() => {
                        const { path: p, dirty } = confirmRemove
                        setRemoving(true)
                        void saveAll(dirty).then((ok) => {
                          setRemoving(false)
                          setConfirmRemove(null)
                          if (ok) void removeWorkspaceForGood(p)
                        })
                      }}
                    >
                      Save &amp; remove
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {confirmOrphan && (
            <div className="modal-backdrop" onClick={() => setConfirmOrphan(null)}>
              <div className="modal" onClick={(e) => e.stopPropagation()}>
                <div className="modal-header">
                  Session unreachable
                  <span
                    className="modal-close"
                    onClick={() => setConfirmOrphan(null)}
                    aria-label="Close"
                  >
                    <IconClose size={16} />
                  </span>
                </div>
                <div className="modal-body">
                  <div className="field-hint">
                    This session is running but its tab could not be re-adopted. Force close it to
                    make the row resumable — its in-flight work will stop.
                  </div>
                </div>
                <div className="modal-foot">
                  <button className="mini" onClick={() => setConfirmOrphan(null)}>
                    Cancel
                  </button>
                  <button
                    className="btn-primary"
                    onClick={() => {
                      const id = confirmOrphan
                      setConfirmOrphan(null)
                      void forceCloseSession(id)
                    }}
                  >
                    Force Close
                  </button>
                </div>
              </div>
            </div>
          )}
        </>,
        document.body
      )}
    </>
  )
})
