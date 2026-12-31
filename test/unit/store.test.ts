import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import type { SessionInfo, UpdateCheckResult, WorkspaceRows } from '@shared/types'
import {
  boundSessionId,
  endedTabsNotice,
  endedTabsStillToTell,
  launchToStartAgain,
  tabAsItsAgent,
  tabForSession,
  useStore,
  openInterceptedFile,
  markRestoreLaunch,
  consumeRestoreExit,
  notePromptBeforeBind,
  removeWorkspaceForGood,
  launchAndAddTab,
  NoticeShown
} from '../../src/renderer/src/store'
import { whyItEnded } from '../../src/renderer/src/closeSession'
import { welcomeTarget } from '../../src/renderer/src/sessionRows'
import type { LaunchNotice, SettingToOpen } from '@shared/pickAgain'
import { openerLabel } from '@shared/pickAgain'
import {
  allEditTabs,
  beginEdit,
  endEdit,
  isTabDirty,
  setText
} from '../../src/renderer/src/editRegistry'
import {
  FILES_TAB_ID,
  activateTab,
  emptyTabSet,
  openTab
} from '../../src/renderer/src/components/workbenchTabs'

function session(tabId: string): SessionInfo {
  return {
    tabId,
    backendId: 'claude',
    host: 'local',
    sessionId: 'sid-' + tabId,
    title: 'Live title',
    cwd: '/w',
    treeRoot: '/w',
    files: [],
    alive: true,
    updatedAt: 0
  }
}

const NO_UPDATE_DOWNLOAD_IN_FLIGHT = { open: false, phase: 'checking' as const }

beforeEach(() => {
  useStore.setState({
    tabs: [],
    sessions: [],
    activeTabId: null,
    openFiles: {},
    update: NO_UPDATE_DOWNLOAD_IN_FLIGHT
  })
})

describe('store: claude → shell revert, only after a session actually bound', () => {
  it('reverts a claude tab to a shell once its (previously bound) session ends', () => {
    const s = useStore.getState()
    s.addTab({
      id: 'rev1',
      kind: 'claude',
      title: 'My session',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('rev1')])
    s.setSessions([])
    const t = useStore.getState().tabs.find((x) => x.id === 'rev1')!
    expect(t.kind).toBe('shell')
    expect(t.title).toBe('Terminal')
    expect(t.sessionId).toBeUndefined()
  })

  it('keeps a tab whose agent exited unexpectedly as that agent, dead, with the row and workspace it had, when its session leaves the list', () => {
    const s = useStore.getState()
    const row = { id: 'sid-end1', title: 'My run', worktree: 'main', cwd: '/w', running: true }
    useStore.setState({
      claimedWorkspaces: [],
      workspaceRows: [
        {
          workspace: { path: '/w', missing: false, isGit: true, hasHistory: true },
          rows: [{ ...row, invalidCwd: false, mtime: 0, backendId: 'codex', host: 'local' }]
        }
      ]
    })
    s.addTab({ id: 'end1', kind: 'codex', title: 'My run', cwd: '/w', alive: true })
    s.setSessions([session('end1')])
    s.keepEndedTab('end1', 'exited (code 1)')
    s.setTabAlive('end1', true)
    s.setSessions([])
    const t = useStore.getState().tabs.find((x) => x.id === 'end1')!
    expect(t).toMatchObject({
      kind: 'codex',
      title: 'My run',
      alive: false,
      sessionId: 'sid-end1',
      ended: { note: 'exited (code 1)', wsPath: '/w', row }
    })
  })

  for (const kind of ['claude', 'codex', 'agy'] as const)
    it(`a ${kind} tab whose session left the list before its terminal exited is still that agent on the exit path, and an unexpected exit keeps it as that agent`, () => {
      useStore.setState({
        claimedWorkspaces: [],
        workspaceRows: [
          { workspace: { path: '/w', missing: false, isGit: true, hasHistory: true }, rows: [] }
        ]
      })
      const id = `crash-after-end-${kind}`
      const s = useStore.getState()
      s.addTab({ id, kind, title: 'My run', cwd: '/w', alive: true })
      s.setSessions([{ ...session(id), backendId: kind }])
      s.setSessions([])
      const reverted = useStore.getState().tabs.find((x) => x.id === id)
      expect(reverted?.kind).toBe('shell')
      expect(tabAsItsAgent(reverted)).toMatchObject({ kind, sessionId: `sid-${id}` })

      expect(s.keepEndedTab(id, 'exited (code 3)')).toBe(true)
      expect(useStore.getState().tabs.find((x) => x.id === id)).toMatchObject({
        kind,
        title: 'My run',
        alive: false,
        sessionId: `sid-${id}`,
        ended: { note: 'exited (code 3)', wsPath: '/w' }
      })
    })

  it('a tab on screen whose session left the list before its agent exited with an error gets back the Workbench file it had open', () => {
    useStore.setState({
      claimedWorkspaces: [],
      workspaceRows: [
        { workspace: { path: '/w', missing: false, isGit: true, hasHistory: true }, rows: [] }
      ]
    })
    const id = 'crash-after-end-file'
    const file = { src: '/w/notes.md', label: 'notes.md' }
    const s = useStore.getState()
    s.addTab({ id, kind: 'claude', title: 'My run', cwd: '/w', alive: true })
    useStore.setState({ activeTabId: id, openFiles: { [id]: file } })
    s.setSessions([session(id)])
    s.setSessions([])
    expect(useStore.getState().openFiles[id]).toBeUndefined()

    expect(s.keepEndedTab(id, 'exited (code 1)')).toBe(true)
    expect(useStore.getState().openFiles[id]).toEqual(file)
  })

  it('a file the user closed in that tab after its session left the list stays closed when its agent then exits with an error', () => {
    useStore.setState({
      claimedWorkspaces: [],
      workspaceRows: [
        { workspace: { path: '/w', missing: false, isGit: true, hasHistory: true }, rows: [] }
      ]
    })
    const id = 'crash-after-end-closed-file'
    const s = useStore.getState()
    s.addTab({ id, kind: 'claude', title: 'My run', cwd: '/w', alive: true })
    useStore.setState({
      activeTabId: id,
      openFiles: { [id]: { src: '/w/notes.md', label: 'notes.md' } }
    })
    s.setSessions([session(id)])
    s.setSessions([])
    s.setOpenFile(null, id)

    expect(s.keepEndedTab(id, 'exited (code 1)')).toBe(true)
    expect(useStore.getState().openFiles[id]).toBeNull()
  })

  it('gives a launch that died before its starting row ever arrived a row of its own, in the workspace holding its folder', () => {
    useStore.setState({
      claimedWorkspaces: [],
      workspaceRows: [
        { workspace: { path: '/w', missing: false, isGit: true, hasHistory: false }, rows: [] }
      ]
    })
    const s = useStore.getState()
    const launch = { kind: 'codex' as const, cwd: '/w', worktree: 'fix-1' }
    s.addTab({ id: 'end2', kind: 'codex', title: 'Codex', cwd: '/w', alive: true, launch })
    s.addTab({ id: 'end3', kind: 'claude', title: 'Claude', cwd: '/w/.wt/pr-7', alive: true })
    expect(s.keepEndedTab('end2', 'exited (code 3)')).toBe(true)
    expect(s.keepEndedTab('end3', 'exited (code 1)')).toBe(true)
    const ended = (id: string): unknown => useStore.getState().tabs.find((x) => x.id === id)!.ended
    expect(ended('end2')).toMatchObject({
      wsPath: '/w',
      row: { id: 'end2', title: 'Codex', worktree: 'fix-1', backendId: 'codex' }
    })
    expect(ended('end3')).toMatchObject({ wsPath: '/w', row: { worktree: 'pr-7' } })
  })

  it('starts a launch that got a worktree from Koloft again in that worktree, so ⇧⌘R never makes a second one; a launch whose agent makes its own keeps its name, and is not moved to another free name when started again', () => {
    const codex = { kind: 'codex' as const, cwd: '/w', worktree: 'fix-1', firstPrompt: 'go' }
    expect(launchToStartAgain(codex, '/w/.wt/fix-1')).toEqual({
      kind: 'codex',
      cwd: '/w/.wt/fix-1',
      worktree: undefined,
      worktreeResourceId: undefined,
      firstPrompt: 'go'
    })
    const rebuilt = { kind: 'agy' as const, cwd: '/w', worktreeResourceId: 'r1' }
    expect(launchToStartAgain(rebuilt, '/w/.wt/r1')).toMatchObject({
      cwd: '/w/.wt/r1',
      worktreeResourceId: undefined
    })
    const claude = { kind: 'claude' as const, cwd: '/w', worktree: 'fix-2' }
    expect(launchToStartAgain(claude, '/w')).toBe(claude)
    expect(
      launchToStartAgain({ ...claude, worktree: 'fix-3', anyFreeWorktreeName: true }, '/w')
    ).toEqual({ ...claude, worktree: 'fix-3' })
  })

  it('does not keep a dead tab it cannot place in any workspace, so it never stays open without a row', () => {
    useStore.setState({ claimedWorkspaces: [], workspaceRows: [] })
    const s = useStore.getState()
    s.addTab({ id: 'end4', kind: 'codex', title: 'Codex', cwd: '/elsewhere', alive: true })
    expect(s.keepEndedTab('end4', 'exited (code 1)')).toBe(false)
    expect(useStore.getState().tabs.find((x) => x.id === 'end4')).toMatchObject({ alive: true })
  })

  it('the message about ended sessions grows as more end and goes only once each was looked at, closed or started again, or the owner closes it; one that ended on screen counts as looked at, one that ended behind a page, behind the Workbench at full width or behind “Resuming session…” does not, and a session that never started is not in it', () => {
    const killed = whyItEnded({ exitCode: 143 }, 'claude', true)
    const neverStarted = whyItEnded({ exitCode: 1 }, 'claude', false)
    const told = (): string[] =>
      endedTabsStillToTell(useStore.getState()).map((t) => (t.seen ? `${t.id} seen` : t.id))
    const s = useStore.getState()
    s.dismissEndedTabs()
    useStore.setState({
      claimedWorkspaces: [],
      centrePage: null,
      workspaceRows: [
        { workspace: { path: '/w', missing: false, isGit: true, hasHistory: true }, rows: [] }
      ]
    })
    for (const id of ['told-1', 'told-2', 'told-3', 'told-4', 'told-early'])
      s.addTab({ id, kind: 'claude', title: 'My run', cwd: '/w', alive: true })
    const onScreen = (activeTabId: string): void => useStore.setState({ activeTabId })
    const ends = (id: string, why = killed): boolean => s.keepEndedTab(id, 'exited', why)

    onScreen('told-1')
    ends('told-1')
    ends('told-early', neverStarted)
    expect(told()).toEqual([])
    ends('told-2')
    ends('told-3')
    expect(told()).toEqual(['told-2', 'told-3'])

    s.sawEndedTab('told-2')
    expect(told()).toEqual(['told-2 seen', 'told-3'])
    useStore.setState((now) => ({ tabs: now.tabs.filter((t) => t.id !== 'told-3') }))
    expect(told()).toEqual([])

    onScreen('told-4')
    useStore.setState({ centrePage: 'inbox' })
    ends('told-4')
    expect(told()).toEqual(['told-4'])
    useStore.setState((now) => ({
      tabs: now.tabs.map((t) => (t.id === 'told-4' ? { ...t, ended: undefined } : t))
    }))
    expect(told()).toEqual([])

    ends('told-4')
    expect(told()).toEqual(['told-4'])
    s.dismissEndedTabs()
    expect(told()).toEqual([])

    onScreen('told-2')
    useStore.setState({ centrePage: null, workbenchFull: true, workbenchOpen: { 'told-2': true } })
    ends('told-2')
    expect(told()).toEqual(['told-2'])
    s.dismissEndedTabs()
    useStore.setState({ workbenchFull: false, workbenchOpen: {} })

    s.setResumeLaunch({ id: 'another', title: 'Another session' })
    ends('told-2')
    expect(told()).toEqual(['told-2'])
    s.dismissEndedTabs()
    s.setResumeLaunch(null)
  })

  it('the message names an ended session as its sidebar row does: by the title it had last, also when the list still held an older one as it ended', () => {
    const rowTitled = (title: string): void =>
      useStore.setState({
        claimedWorkspaces: [],
        workspaceRows: [
          {
            workspace: { path: '/w', missing: false, isGit: true, hasHistory: true },
            rows: [
              {
                id: 'sid-named',
                title,
                worktree: 'main',
                cwd: '/w',
                running: true,
                invalidCwd: false,
                mtime: 0,
                backendId: 'claude',
                host: 'local'
              }
            ]
          }
        ]
      })
    const s = useStore.getState()
    s.dismissEndedTabs()
    rowTitled('Koloft started you because')
    s.addTab({ id: 'named', kind: 'claude', title: 'Claude', cwd: '/w', alive: true })
    s.addTab({ id: 'other', kind: 'claude', title: 'Claude', cwd: '/w', alive: true })
    s.setSessions([{ ...session('named'), title: 'Fix auth' }])
    s.keepEndedTab('named', 'exited', whyItEnded({ exitCode: 143 }, 'claude', true))
    const saysFixAuth = '“Fix auth” was ended by something outside Koloft'
    expect(endedTabsNotice(useStore.getState())).toBe(saysFixAuth)

    s.setSessions([])
    rowTitled('Fix auth')
    expect(endedTabsNotice(useStore.getState())).toBe(saysFixAuth)
    s.dismissEndedTabs()
  })

  it('does NOT revert a claude tab that never bound a session (launch window)', () => {
    const s = useStore.getState()
    s.addTab({ id: 'nev1', kind: 'claude', title: 'Claude', cwd: '/w', alive: true })
    s.setSessions([])
    expect(useStore.getState().tabs.find((x) => x.id === 'nev1')!.kind).toBe('claude')
  })

  it('T-LIFE-06: clears the resuming placeholder flag once the session binds, so the overlay never returns when it ends', () => {
    const s = useStore.getState()
    s.addTab({
      id: 'rs1',
      kind: 'claude',
      title: 'T',
      cwd: '/w',
      alive: true,
      resuming: true
    })
    s.setSessions([session('rs1')])
    expect(useStore.getState().tabs.find((x) => x.id === 'rs1')!.resuming).toBeFalsy()
  })

  it('leaves a plain shell tab untouched', () => {
    const s = useStore.getState()
    s.addTab({ id: 'sh1', kind: 'shell', title: 'Terminal', cwd: '/w', alive: true })
    s.setSessions([])
    expect(useStore.getState().tabs.find((x) => x.id === 'sh1')!.kind).toBe('shell')
  })

  it('reverting the active claude tab to a shell clears its open file, like a switch', () => {
    const s = useStore.getState()
    s.addTab({ id: 'P', kind: 'claude', title: 'S', cwd: '/w', alive: true })
    s.setSessions([session('P')])
    useStore.setState({ openFiles: { P: { src: '/w/NOTES.md', label: 'NOTES.md' } } })
    s.setSessions([])
    expect(useStore.getState().openFiles['P']).toBeUndefined()
  })
})

describe('store: a sessions push changes only what it changed', () => {
  it('a push that changes nothing leaves the sessions array as it was and notifies nobody', () => {
    const s = useStore.getState()
    s.setSessions([session('q1'), session('q2')])
    const before = useStore.getState().sessions
    const heard = vi.fn()
    const off = useStore.subscribe(heard)
    s.setSessions([session('q1'), session('q2')])
    off()
    expect(useStore.getState().sessions).toBe(before)
    expect(heard).not.toHaveBeenCalled()
  })

  it('a push keeps the object of every session it did not change', () => {
    const s = useStore.getState()
    s.setSessions([session('k1'), session('k2')])
    const [k1] = useStore.getState().sessions
    s.setSessions([session('k1'), { ...session('k2'), title: 'Renamed' }])
    const after = useStore.getState().sessions
    expect(after[0]).toBe(k1)
    expect(after[1].title).toBe('Renamed')
  })
})

describe('store: a workspace rows push changes only what it changed', () => {
  const ws = (path: string, title = 'one'): WorkspaceRows => ({
    workspace: { path, missing: false, isGit: true, hasHistory: true },
    rows: [{ id: path + '-r', title } as WorkspaceRows['rows'][number]]
  })

  it('a push that changes nothing leaves the rows as they were and notifies nobody', () => {
    const s = useStore.getState()
    s.setWorkspaceRows([ws('/w/p1'), ws('/w/p2')])
    const before = useStore.getState().workspaceRows
    const heard = vi.fn()
    const off = useStore.subscribe(heard)
    s.setWorkspaceRows([ws('/w/p1'), ws('/w/p2')])
    off()
    expect(useStore.getState().workspaceRows).toBe(before)
    expect(heard).not.toHaveBeenCalled()
  })

  it('a push keeps the object of every workspace it did not change', () => {
    const s = useStore.getState()
    s.setWorkspaceRows([ws('/w/p3'), ws('/w/p4')])
    const [p3] = useStore.getState().workspaceRows
    s.setWorkspaceRows([ws('/w/p3'), ws('/w/p4', 'two')])
    const after = useStore.getState().workspaceRows
    expect(after[0]).toBe(p3)
    expect(after[1].rows[0].title).toBe('two')
  })
})

describe('store: intercepted file open routing — the open always surfaces, tagged so it stays out of Recent', () => {
  it('opens the file in the viewer pane (tagged as an intercept) when the owning tab is active', () => {
    const s = useStore.getState()
    s.addTab({ id: 'op1', kind: 'shell', title: 'Terminal', cwd: '/w', alive: true })
    openInterceptedFile('op1', '/w/README.md')
    expect(useStore.getState().openFiles['op1']).toMatchObject({
      src: '/w/README.md',
      label: 'README.md',
      source: 'intercept'
    })
  })

  it('an open for a background tab never switches to it: the file waits on that tab, marked unseen, and lands in its reading area with the asked view once the person switches there', () => {
    const s = useStore.getState()
    s.addTab({ id: 'bg1', kind: 'shell', title: 'Terminal', cwd: '/w', alive: true })
    s.addTab({ id: 'bg2', kind: 'shell', title: 'Terminal', cwd: '/w', alive: true })
    openInterceptedFile('bg1', '/w/doc.md', 'agent', 'diff')
    expect(useStore.getState().activeTabId).toBe('bg2')
    expect(useStore.getState().openFiles['bg1']).toMatchObject({ src: '/w/doc.md', unseen: true })
    expect(useStore.getState().openFiles['bg2']).toBeUndefined()

    s.activateTab('bg1')
    expect(useStore.getState().openFiles['bg1']).toMatchObject({
      src: '/w/doc.md',
      source: 'intercept',
      view: 'diff'
    })
    expect(useStore.getState().openFiles['bg1']?.unseen).toBeUndefined()
  })

  it('still surfaces the preview when the tab closed since the shim fired (no activation)', () => {
    const s = useStore.getState()
    s.addTab({ id: 'op1', kind: 'shell', title: 'Terminal', cwd: '/w', alive: true })
    openInterceptedFile('gone', '/w/doc.md')
    expect(useStore.getState().activeTabId).toBe('op1')
    expect(useStore.getState().openFiles['op1']?.src).toBe('/w/doc.md')
  })

  it('falls back to OS open when there is no tab to attach the preview to (never swallowed)', () => {
    const calls: string[] = []
    ;(globalThis as { window?: unknown }).window = {
      api: { os: { open: (p: string) => calls.push(p) } }
    }
    openInterceptedFile('gone', '/w/orphan.md')
    expect(calls).toEqual(['/w/orphan.md'])
    expect(useStore.getState().openFiles).toEqual({})
  })
})

describe('store: per-tab preview persistence', () => {
  const f = (src: string) => ({ src, label: src.split('/').pop()! })

  it('a file opened on one tab is retained when the active tab switches away and back', () => {
    const s = useStore.getState()
    s.addTab({ id: 'A', kind: 'shell', title: 'Terminal', cwd: '/w', alive: true })
    s.setOpenFile(f('/w/a.ts'))
    expect(useStore.getState().openFiles['A']?.src).toBe('/w/a.ts')
    s.addTab({ id: 'B', kind: 'shell', title: 'Terminal', cwd: '/w', alive: true })
    expect(useStore.getState().openFiles['A']?.src).toBe('/w/a.ts')
    s.setActive('A')
    expect(useStore.getState().openFiles['A']?.src).toBe('/w/a.ts')
  })

  it('each tab keeps its own file; setOpenFile targets the active tab only', () => {
    const s = useStore.getState()
    s.addTab({ id: 'A', kind: 'shell', title: 'Terminal', cwd: '/w', alive: true })
    s.setOpenFile(f('/w/a.ts'))
    s.addTab({ id: 'B', kind: 'shell', title: 'Terminal', cwd: '/w', alive: true })
    s.setOpenFile(f('/w/b.ts'))
    expect(useStore.getState().openFiles['A']?.src).toBe('/w/a.ts')
    expect(useStore.getState().openFiles['B']?.src).toBe('/w/b.ts')
  })

  it('closing a tab drops only its preview entry', () => {
    const s = useStore.getState()
    s.addTab({ id: 'A', kind: 'shell', title: 'Terminal', cwd: '/w', alive: true })
    s.setOpenFile(f('/w/a.ts'))
    s.addTab({ id: 'B', kind: 'shell', title: 'Terminal', cwd: '/w', alive: true })
    s.setOpenFile(f('/w/b.ts'))
    s.removeTab('B')
    expect(useStore.getState().openFiles['B']).toBeUndefined()
    expect(useStore.getState().openFiles['A']?.src).toBe('/w/a.ts')
  })
})

describe('store: update check → modal phase — never an offer the user cannot act on', () => {
  function stubCheck(result: UpdateCheckResult): void {
    ;(globalThis as { window?: unknown }).window = {
      api: { update: { check: async () => result } }
    }
  }
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

  it('renders the newest release already being installed as restart-required, not available', async () => {
    stubCheck({ status: 'restart-required', current: '0.4.4', installed: '0.5.0' })
    useStore.getState().openUpdateCheck()
    await settle()
    const u = useStore.getState().update
    expect(u.phase).toBe('restart-required')
    expect(u.installed).toBe('0.5.0')
    expect(u.current).toBe('0.4.4')
  })

  it('renders a real update as available, keeping the on-disk version for the arrow and the changelog', async () => {
    stubCheck({
      status: 'available',
      current: '0.4.4',
      installed: '0.5.0',
      latest: '0.6.0',
      releases: [{ version: '0.6.0', notes: '- feat: x' }],
      omittedReleases: 0
    })
    useStore.getState().openUpdateCheck()
    await settle()
    const u = useStore.getState().update
    expect(u.phase).toBe('available')
    expect(u.latest).toBe('0.6.0')
    expect(u.installed).toBe('0.5.0')
    expect(u.releases).toEqual([{ version: '0.6.0', notes: '- feat: x' }])
  })

  it('renders an up-to-date app as current, keeping the on-disk version', async () => {
    stubCheck({ status: 'current', current: '0.5.0', installed: '0.4.4' })
    useStore.getState().openUpdateCheck()
    await settle()
    const u = useStore.getState().update
    expect(u.phase).toBe('current')
    expect(u.installed).toBe('0.4.4')
  })

  it("a failed check shows main's whole message, even one that itself contains 'Error: '", async () => {
    ;(globalThis as { window?: unknown }).window = {
      api: {
        update: {
          check: async () => {
            throw new Error(
              "Error invoking remote method 'update:check': Error: download failed: Error: ETIMEDOUT"
            )
          }
        }
      }
    }
    useStore.getState().openUpdateCheck()
    await settle()
    const u = useStore.getState().update
    expect(u.phase).toBe('error')
    expect(u.error).toBe('download failed: Error: ETIMEDOUT')
  })

  it('turns an already-installed download result into the restart offer', async () => {
    useStore.setState({ update: { open: true, phase: 'downloading', percent: 100 } })
    ;(globalThis as { window?: unknown }).window = {
      api: {
        update: {
          download: async () => ({
            status: 'restart-required' as const,
            current: '0.4.4',
            installed: '0.5.0'
          })
        },
        layout: { set: () => {} }
      }
    }
    useStore.getState().startUpdateDownload()
    await settle()
    const u = useStore.getState().update
    expect(u.phase).toBe('restart-required')
    expect(u.installed).toBe('0.5.0')
    expect(u.restarting).toBe(false)
    expect(u.open).toBe(true)
  })
})

function stubTerminalApi(opts: { fail?: boolean; mainAnswersCwd?: string } = {}): {
  killed: string[]
  created: number
} {
  const rec = { killed: [] as string[], created: 0 }
  ;(globalThis as { window?: unknown }).window = {
    api: {
      home: '/home/u',
      terminal: {
        kill: (id: string) => rec.killed.push(id),
        create: () =>
          opts.fail
            ? Promise.reject(new Error('spawn EACCES'))
            : Promise.resolve({
                ok: true,
                id: 'pty' + ++rec.created,
                cwd: opts.mainAnswersCwd ?? '/w'
              })
      },
      workbench: { get: () => Promise.resolve({ open: true, tabs: [] }), setState: () => {} }
    }
  }
  return rec
}

function tabWithShells(tabId: string, shells: string[]): void {
  let set = emptyTabSet()
  for (const id of shells) {
    set = openTab(set, { kind: 'terminal', id, cwd: '/w', title: 'zsh', source: 'user' }).set
  }
  set = openTab(set, { kind: 'web', url: 'http://h/p', source: 'user' }).set
  useStore.setState({
    tabs: [{ id: tabId, kind: 'claude', title: 'Claude', cwd: '/w', alive: true }],
    sessions: [session(tabId)],
    activeTabId: tabId,
    workbench: { [tabId]: set },
    workbenchOpen: { [tabId]: true },
    workbenchFetched: { [tabId]: true }
  })
}

describe('store: a terminal tab’s label follows its shell — main names the pty, the store finds its conversation tab', () => {
  beforeEach(() => {
    stubTerminalApi()
    tabWithShells('t1', ['p1', 'p2'])
  })

  const titleOf = (id: string): string | undefined =>
    useStore.getState().workbench.t1?.tabs.find((t) => t.id === id)?.title

  it('relabels the shell main named, and only that one', () => {
    useStore.getState().setTermTabProcess('p2', 'node')
    expect(titleOf('p2')).toBe('node')
    expect(titleOf('p1')).toBe('zsh')
  })

  it('the kind bar’s directory follows the shell’s own `cd`', () => {
    useStore.getState().setTermTabCwd('p1', '/w/deeper')
    expect(useStore.getState().workbench.t1?.tabs.find((t) => t.id === 'p1')?.cwd).toBe('/w/deeper')
  })

  it('ignores a pty no conversation tab owns', () => {
    const before = useStore.getState().workbench.t1
    useStore.getState().setTermTabProcess('pty-nobody', 'node')
    useStore.getState().setTermTabCwd('pty-nobody', '/elsewhere')
    expect(useStore.getState().workbench.t1).toBe(before)
  })
})

describe("store: a shell exiting — handled here, never on App's session exit path", () => {
  beforeEach(() => {
    stubTerminalApi()
    tabWithShells('t1', ['p1', 'p2'])
  })

  it('swallows the exit of a shell we killed ourselves, leaving the strip for the panel to update', () => {
    useStore.getState().closeTerminalTab('p1')
    const afterKill = useStore.getState().workbench.t1
    expect(useStore.getState().terminalExited('p1')).toBe(true)
    expect(useStore.getState().workbench.t1).toBe(afterKill)
  })

  it('drops the tab of a shell that ended on its own (`exit`)', () => {
    expect(useStore.getState().terminalExited('p2')).toBe(true)
    expect(useStore.getState().workbench.t1?.tabs.map((t) => t.id)).not.toContain('p2')
    expect(useStore.getState().workbench.t1?.tabs.map((t) => t.id)).toContain('p1')
  })

  it('says no for a pty that is not a shell of ours, so the session path still runs', () => {
    expect(useStore.getState().terminalExited('t1')).toBe(false)
  })
})

describe('store: a conversation tab going away kills its shells, not just their tabs', () => {
  let rec: { killed: string[]; created: number }
  beforeEach(() => {
    rec = stubTerminalApi()
    tabWithShells('t1', ['p1', 'p2'])
  })

  it('removeTab kills every shell it owned and forgets its panel', () => {
    useStore.getState().removeTab('t1')
    expect(rec.killed).toEqual(['p1', 'p2'])
    expect(useStore.getState().workbench.t1).toBeUndefined()
  })

  it('their exits are then swallowed rather than read as a session dying', () => {
    useStore.getState().removeTab('t1')
    expect(useStore.getState().terminalExited('p1')).toBe(true)
    expect(useStore.getState().terminalExited('p2')).toBe(true)
  })
})

describe('store: closing a tab whose restore is still launching', () => {
  it('is a cancel, so the exit that follows is not read as a failed restore', () => {
    stubTerminalApi()
    useStore.getState().addTab({ id: 'rst1', kind: 'claude', title: 'T', cwd: '/w', alive: true })
    markRestoreLaunch('rst1')
    useStore.getState().closeTab('rst1')
    expect(consumeRestoreExit('rst1')).toBe(false)
  })
})

describe('store: opening a terminal tab', () => {
  it('adds the shell main answered with, in the tab’s own root, expands the panel and asks focus for that shell by name', async () => {
    stubTerminalApi()
    useStore.setState({
      tabs: [{ id: 't1', kind: 'claude', title: 'Claude', cwd: '/launch', alive: true }],
      sessions: [{ ...session('t1'), treeRoot: '/w/worktree' }],
      activeTabId: 't1',
      workbench: { t1: emptyTabSet() },
      workbenchOpen: { t1: false },
      workbenchFetched: { t1: true },
      termFocus: { ptyId: '', n: 0 }
    })
    useStore.getState().openTerminalTab('t1')
    await vi.waitFor(() => expect(useStore.getState().workbench.t1?.tabs).toHaveLength(2))
    const tab = useStore.getState().workbench.t1!.tabs[1]
    expect(tab.kind).toBe('terminal')
    expect(tab.id).toBe('pty1')
    expect(tab.title).toBe('zsh')
    expect(useStore.getState().workbench.t1!.activeId).toBe('pty1')
    expect(useStore.getState().workbenchOpen.t1).toBe(true)
    expect(useStore.getState().termFocus).toEqual({ ptyId: 'pty1', n: 1 })
  })

  it('says so out loud when the shell never started', async () => {
    stubTerminalApi({ fail: true })
    useStore.setState({
      tabs: [{ id: 't1', kind: 'claude', title: 'Claude', cwd: '/w', alive: true }],
      sessions: [session('t1')],
      activeTabId: 't1',
      workbench: { t1: emptyTabSet() },
      workbenchFetched: { t1: true },
      toast: null
    })
    useStore.getState().openTerminalTab('t1')
    await vi.waitFor(() => expect(useStore.getState().toast).toBeTruthy())
    expect(useStore.getState().toast).toContain('Could not open a terminal')
    expect(useStore.getState().workbench.t1?.tabs).toHaveLength(1)
  })

  it('says where the shell landed when the tab’s root has vanished, and still opens it', async () => {
    stubTerminalApi({ mainAnswersCwd: '/elsewhere' })
    useStore.setState({
      tabs: [{ id: 't1', kind: 'claude', title: 'Claude', cwd: '/gone', alive: true }],
      sessions: [{ ...session('t1'), treeRoot: '/gone' }],
      activeTabId: 't1',
      workbench: { t1: emptyTabSet() },
      workbenchFetched: { t1: true },
      toast: null
    })
    useStore.getState().openTerminalTab('t1')

    await vi.waitFor(() => expect(useStore.getState().toast).toBeTruthy())
    expect(useStore.getState().toast).toBe('Folder is gone — terminal opened in /elsewhere')
    expect(useStore.getState().workbench.t1?.tabs[1].cwd).toBe('/elsewhere')
  })

  it('refuses the ninth with the cap notice before spawning anything', async () => {
    const rec = stubTerminalApi()
    tabWithShells('t1', ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8'])
    useStore.setState({ toast: null })
    useStore.getState().openTerminalTab('t1')
    await vi.waitFor(() => expect(useStore.getState().toast).toBeTruthy())
    expect(useStore.getState().toast).toBe('Terminal limit reached: at most 8 per session')
    expect(rec.created).toBe(0)
  })
})

describe('store: opening a file expands the session Workbench onto `files` (FR-57)', () => {
  const SID = 'tab-A'

  function seed(open: boolean): void {
    ;(globalThis as { window?: unknown }).window = {
      api: { workbench: { setState: () => {} } }
    }
    const s = useStore.getState()
    s.addTab({ id: 'tab-A', kind: 'claude', title: 'S', cwd: '/w', alive: true })
    useStore.setState({
      sessions: [session('tab-A')],
      workbench: {},
      workbenchOpen: {},
      workbenchFetched: {}
    })
    s.setWorkbenchState(SID, { open, tabs: [{ kind: 'web', title: 'A', url: 'http://x/a' }] })
    const web = useStore.getState().workbench[SID].tabs[1].id
    s.updateWorkbenchTabs(SID, (prev) => activateTab(prev, web))
  }

  it('a user click while the panel is collapsed expands it and activates `files`', () => {
    seed(false)
    useStore.getState().setOpenFile({ src: '/w/a.md', label: 'a.md' })
    expect(useStore.getState().workbenchOpen[SID]).toBe(true)
    expect(useStore.getState().workbench[SID].activeId).toBe(FILES_TAB_ID)
  })

  it('closing the pane (null) never expands the panel nor moves the active tab', () => {
    seed(false)
    const before = useStore.getState().workbench[SID].activeId
    useStore.getState().setOpenFile(null)
    expect(useStore.getState().workbenchOpen[SID]).toBe(false)
    expect(useStore.getState().workbench[SID].activeId).toBe(before)
  })
})

describe('store: every toast auto-dismisses now that the download list holds the file', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useStore.setState({ toast: null, toastReveal: null })
  })
  afterEach(() => {
    useStore.getState().dismissToast()
    vi.useRealTimers()
  })

  it('takes a reveal toast down after the same 4s as any other', () => {
    useStore.getState().showToast('Downloaded a.zip', '/d/a.zip')
    vi.advanceTimersByTime(4000)
    expect(useStore.getState().toast).toBeNull()
    expect(useStore.getState().toastReveal).toBeNull()
  })

  it('is still up before that window closes — the user gets a chance to click it', () => {
    useStore.getState().showToast('Downloaded a.zip', '/d/a.zip')
    vi.advanceTimersByTime(2000)
    expect(useStore.getState().toast).toContain('a.zip')
    expect(useStore.getState().toastReveal).toBe('/d/a.zip')
  })

  it('still auto-dismisses a plain notice after 4s', () => {
    useStore.getState().showToast('Folder is gone')
    vi.advanceTimersByTime(4000)
    expect(useStore.getState().toast).toBeNull()
  })

  it('a long notice stays until a person has had the time to read it to its end, and even a raw error of thousands of characters leaves within 15 seconds', () => {
    const words =
      'On devbox: This session runs Antigravity CLI 1.5.9. Koloft is tested with 1.6.4, which could not be put on this machine: api.github.com did not give the checksum of the download.'
    const WORDS_READ_IN_A_MINUTE = 240
    useStore.getState().showToast(words)
    vi.advanceTimersByTime((words.split(' ').length / WORDS_READ_IN_A_MINUTE) * 60_000)
    expect(useStore.getState().toast).toBe(words)
    useStore.getState().showToast('fatal: unable to access the remote. '.repeat(200))
    vi.advanceTimersByTime(15_000)
    expect(useStore.getState().toast).toBeNull()
  })

  it('dismissToast takes down the message and its file together', () => {
    useStore.getState().showToast('Downloaded a.zip', '/d/a.zip')
    useStore.getState().dismissToast()
    expect(useStore.getState().toast).toBeNull()
    expect(useStore.getState().toastReveal).toBeNull()
  })

  it('a new toast restarts the window rather than inheriting what is left of the old one', () => {
    useStore.getState().showToast('Folder is gone')
    vi.advanceTimersByTime(3000)
    useStore.getState().showToast('Downloaded a.zip', '/d/a.zip')
    vi.advanceTimersByTime(2000)
    expect(useStore.getState().toastReveal).toBe('/d/a.zip')
    vi.advanceTimersByTime(2500)
    expect(useStore.getState().toast).toBeNull()
  })
})

describe('store: a start refused for its model shows a notice that stays, with a way back to the setting that named the model', () => {
  const NOTICE: LaunchNotice = {
    text: 'No Codex account has Sol (set in: workspace app)',
    opens: { at: 'workspace', workspace: '/w/app', backend: 'codex' }
  }
  beforeEach(() => {
    useStore.setState({
      notice: null,
      pickAgain: null,
      sessionDefaultsOf: null,
      toast: null,
      toastReveal: null,
      settingsOpen: false
    })
  })
  afterEach(() => {
    useStore.getState().dismissToast()
    vi.useRealTimers()
  })

  it('opens no tab, shows the notice, and lets the dialog that asked know the notice says why', async () => {
    ;(globalThis as { window?: unknown }).window = {
      api: { terminal: { create: async () => ({ ok: false, code: 'model', notice: NOTICE }) } }
    }
    await expect(launchAndAddTab({ kind: 'codex', cwd: '/w/app' })).rejects.toBeInstanceOf(
      NoticeShown
    )
    expect(useStore.getState().tabs).toEqual([])
    expect(useStore.getState().notice).toEqual(NOTICE)
  })

  it('stays up until it is closed', () => {
    vi.useFakeTimers()
    useStore.getState().showNotice(NOTICE)
    vi.advanceTimersByTime(10 * 60_000)
    expect(useStore.getState().notice).toEqual(NOTICE)
    useStore.getState().dismissNotice()
    expect(useStore.getState().notice).toBeNull()
  })

  it('is never said twice: a toast with the notice’s own words is dropped, another toast still shows', () => {
    useStore.getState().showNotice(NOTICE)
    useStore.getState().showToast(NOTICE.text)
    expect(useStore.getState().toast).toBeNull()
    useStore.getState().showToast('Folder is gone')
    expect(useStore.getState().toast).toBe('Folder is gone')
  })

  it('about what macOS stopped, its button names System Settings, opens the page there, not a page of Koloft’s, and closes the notice', () => {
    const openLoginItems = vi.fn()
    ;(globalThis as { window?: unknown }).window = { api: { app: { openLoginItems } } }
    const opens = { at: 'login-items' } as const
    useStore.getState().showNotice({ text: 'x', opens })
    expect(openerLabel(opens)).toBe('Open System Settings')
    useStore.getState().openModelSetting(opens)
    expect(openLoginItems).toHaveBeenCalledTimes(1)
    expect(useStore.getState()).toMatchObject({ notice: null, settingsOpen: false })
  })

  it('Pick again closes the notice and opens the layer that set the model', () => {
    const pickAgain = (opens: SettingToOpen) => {
      useStore.setState({ notice: { text: 'x', opens }, pickAgain: null, sessionDefaultsOf: null })
      useStore.getState().openModelSetting(opens)
      const s = useStore.getState()
      expect(s.notice).toBeNull()
      return s
    }

    expect(pickAgain(NOTICE.opens).sessionDefaultsOf).toEqual({
      wsPath: '/w/app',
      backend: 'codex'
    })

    const koloft = pickAgain({ at: 'koloft', backend: 'agy' })
    expect(koloft).toMatchObject({ settingsOpen: true, settingsPane: 'sessions' })
    expect(koloft.pickAgain).toEqual({ at: 'koloft', backend: 'agy' })

    const butler = pickAgain({ at: 'assist', row: 'butler' })
    expect(butler).toMatchObject({ settingsOpen: true, settingsPane: 'plugin:butler' })
    expect(butler.pickAgain).toEqual({ at: 'assist', row: 'butler' })

    const task = { at: 'task', workspace: '/w/app', jobId: 'j1' } as const
    expect(pickAgain(task).pickAgain).toEqual(task)

    expect(pickAgain({ at: 'accounts' })).toMatchObject({
      settingsOpen: true,
      settingsPane: 'accounts'
    })
  })
})

describe('store: a tab’s bound session id across the ⇧⌘R restart window, before SessionStart binds the fresh pty', () => {
  const restarted = {
    id: 'pty-new',
    kind: 'claude' as const,
    host: 'local' as const,
    title: 'Claude',
    cwd: '/w',
    alive: true,
    sessionId: 'sess-A'
  }

  it('answers with the tab’s own anchor while the fresh pty is registered but unbound', () => {
    const state = { tabs: [restarted], sessions: [{ ...session('pty-new'), sessionId: '' }] }
    expect(boundSessionId(state, 'pty-new')).toBe('sess-A')
  })

  it('prefers the LIVE binding once the hook has fired', () => {
    const state = { tabs: [restarted], sessions: [{ ...session('pty-new'), sessionId: 'sess-B' }] }
    expect(boundSessionId(state, 'pty-new')).toBe('sess-B')
  })

  it('still has nothing to say about a fresh tab that never bound anything', () => {
    const fresh = {
      id: 'pty-1',
      kind: 'claude' as const,
      host: 'local' as const,
      title: 'Claude',
      cwd: '/w',
      alive: true
    }
    expect(boundSessionId({ tabs: [fresh], sessions: [] }, 'pty-1')).toBeUndefined()
  })
})

describe('store: a terminal refused after its shell already started', () => {
  it('kills the shell it cannot give a tab to, instead of leaking it', async () => {
    const rec = stubTerminalApi()
    tabWithShells('t1', ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'])
    useStore.setState({ toast: null })

    useStore.getState().openTerminalTab('t1')
    useStore.getState().openTerminalTab('t1')

    await vi.waitFor(() =>
      expect(
        useStore.getState().workbench.t1?.tabs.filter((t) => t.kind === 'terminal')
      ).toHaveLength(8)
    )
    await vi.waitFor(() => expect(useStore.getState().toast).toBeTruthy())
    expect(useStore.getState().toast).toBe('Terminal limit reached: at most 8 per session')
    expect(rec.created).toBe(2)
    expect(rec.killed).toEqual(['pty2'])
  })
})

function dirtyBuffer(ownerTab: string, tabId: string): void {
  beginEdit(ownerTab, tabId, {
    path: '/w/notes.md',
    text: 'on disk',
    eol: 'lf',
    stamp: { size: 7, mtimeMs: 1 },
    readOnly: null
  })
  setText(ownerTab, tabId, 'typed but never saved')
}

describe('store: a terminal spawn that lands on a tab already gone', () => {
  it('kills the shell instead of adding it to a strip nobody holds', async () => {
    const rec = stubTerminalApi()
    useStore.setState({
      tabs: [{ id: 't1', kind: 'claude', title: 'Claude', cwd: '/w', alive: true }],
      sessions: [session('t1')],
      activeTabId: 't1',
      workbench: { t1: emptyTabSet() },
      workbenchFetched: { t1: true }
    })

    useStore.getState().openTerminalTab('t1')
    useStore.getState().removeTab('t1')

    await vi.waitFor(() => expect(rec.killed).toContain('pty1'))
    expect(useStore.getState().workbench.t1).toBeUndefined()
  })
})

describe('store: a shell main kept through a window reload comes back to its tab', () => {
  let rec: { killed: string[]; created: number }
  let readPanel: (state: unknown) => void
  const shell = (id: string) => ({ id, ownerTabId: 't1', cwd: '/w/sub', title: 'vim' })
  const strip = (): { id: string; kind: string }[] | undefined =>
    useStore.getState().workbench.t1?.tabs.map(({ id, kind }) => ({ id, kind }))

  beforeEach(() => {
    rec = stubTerminalApi()
    const api = (
      globalThis as unknown as {
        window: { api: { workbench: { get: unknown }; tabs?: { moved: () => void } } }
      }
    ).window.api
    api.workbench.get = () => new Promise((resolve) => (readPanel = resolve))
    api.tabs = { moved: () => {} }
    useStore.setState({
      tabs: [{ id: 't1', kind: 'claude', title: 'Claude', cwd: '/w', alive: true }],
      sessions: [session('t1')],
      activeTabId: 't1',
      workbench: {},
      workbenchOpen: {},
      workbenchFetched: {}
    })
  })

  it('joins the strip beside the restored file tabs once the panel state is read, named as main named it, without taking the panel', async () => {
    useStore.getState().adoptTerminalTab(shell('kept1'))
    readPanel({ open: true, tabs: [{ kind: 'file', title: 'a.md', path: '/w/a.md' }] })
    await vi.waitFor(() => expect(strip()).toHaveLength(3))
    const set = useStore.getState().workbench.t1!
    expect(set.tabs.find((t) => t.id === 'kept1')).toMatchObject({ title: 'vim', cwd: '/w/sub' })
    expect(set.tabs.some((t) => t.kind === 'file')).toBe(true)
    expect(set.activeId).toBe(FILES_TAB_ID)
    expect(rec.killed).toEqual([])
  })

  it('is killed when its tab closes before the panel state is read, and never gets a tab', async () => {
    useStore.getState().adoptTerminalTab(shell('kept2'))
    useStore.getState().removeTab('t1')
    expect(rec.killed).toEqual(['kept2'])
    readPanel({ open: true, tabs: [] })
    await Promise.resolve()
    expect(useStore.getState().workbench.t1).toBeUndefined()
  })

  it('gets no tab when it exits before the panel state is read', async () => {
    useStore.getState().adoptTerminalTab(shell('kept3'))
    expect(useStore.getState().terminalExited('kept3')).toBe(true)
    readPanel({ open: true, tabs: [] })
    await vi.waitFor(() => expect(useStore.getState().workbenchFetched.t1).toBe(true))
    expect(strip()).toEqual([{ id: FILES_TAB_ID, kind: 'files' }])
  })

  it('follows its tab to the new id when a new launch of the same session takes the tab over while it waits, and is killed with it there', async () => {
    useStore.setState({
      tabs: [
        { id: 't5', kind: 'claude', title: 'C', cwd: '/w', alive: false, sessionId: 'sid-t5' }
      ],
      sessions: [session('t5')]
    })
    useStore.getState().adoptTerminalTab({ ...shell('kept5'), ownerTabId: 't5' })
    useStore
      .getState()
      .addTab({ id: 't6', kind: 'claude', title: 'C', cwd: '/w', alive: true, sessionId: 'sid-t5' })
    useStore.setState({ sessions: [{ ...session('t6'), sessionId: 'sid-t5' }] })
    readPanel({ open: true, tabs: [] })
    await vi.waitFor(() => readPanel({ open: true, tabs: [] }))
    await vi.waitFor(() =>
      expect(useStore.getState().workbench.t6?.tabs.map((t) => t.id)).toContain('kept5')
    )
    expect(useStore.getState().workbench.t5).toBeUndefined()

    useStore.getState().removeTab('t6')
    expect(rec.killed).toEqual(['kept5'])
  })

  it('is killed at once when its tab did not come back', () => {
    useStore.getState().adoptTerminalTab({ ...shell('kept4'), ownerTabId: 'gone' })
    expect(rec.killed).toEqual(['kept4'])
  })
})

describe("tabForSession: the CDP relay's session id to the conversation tab the panel is keyed by", () => {
  const tab = (
    id: string,
    sessionId?: string
  ): {
    id: string
    kind: 'claude'
    host: 'local'
    title: string
    cwd: string
    alive: boolean
    sessionId?: string
  } => ({
    id,
    kind: 'claude',
    host: 'local',
    title: 'S',
    cwd: '/w',
    alive: true,
    ...(sessionId ? { sessionId } : {})
  })

  it('resolves a tab whose session is live', () => {
    const state = { tabs: [tab('pty-1')], sessions: [{ ...session('pty-1'), sessionId: 'sid-A' }] }
    expect(tabForSession(state, 'sid-A')).toBe('pty-1')
  })

  it('resolves a tab that is registered but not yet hook-bound, through its anchor', () => {
    const state = {
      tabs: [tab('pty-2', 'sid-B')],
      sessions: [{ ...session('pty-2'), sessionId: '' }]
    }
    expect(tabForSession(state, 'sid-B')).toBe('pty-2')
  })

  it('answers undefined for a session no tab is bound to, and for an empty id', () => {
    const state = { tabs: [tab('pty-1')], sessions: [{ ...session('pty-1'), sessionId: 'sid-A' }] }
    expect(tabForSession(state, 'sid-ZZZ')).toBeUndefined()
    expect(tabForSession({ tabs: [tab('pty-3')], sessions: [] }, '')).toBeUndefined()
  })
})

describe('selectWorkspace: a session tab and a workspace head are one selection', () => {
  const wsRows = (...paths: string[]): WorkspaceRows[] =>
    paths.map((path) => ({
      workspace: { path, missing: false, isGit: true, hasHistory: false },
      rows: []
    }))

  it('picks the workspace, drops the active tab and leaves the running tabs alone', () => {
    const s = useStore.getState()
    s.addTab({ id: 'sel1', kind: 'claude', title: 'A', cwd: '/w/a', alive: true })
    expect(useStore.getState().activeTabId).toBe('sel1')

    useStore.getState().selectWorkspace('/w/b')
    const st = useStore.getState()
    expect(st.selectedWs).toBe('/w/b')
    expect(st.activeTabId).toBeNull()
    expect(st.tabs.map((t) => t.id)).toEqual(['sel1'])
    expect(st.lastWsPath).toBe('/w/b')
  })

  it('gives the pick back to a tab the moment one goes active', () => {
    const s = useStore.getState()
    s.addTab({ id: 'sel2', kind: 'claude', title: 'A', cwd: '/w/a', alive: true })
    useStore.getState().selectWorkspace('/w/b')
    expect(useStore.getState().selectedWs).toBe('/w/b')

    useStore.getState().activateTab('sel2')
    expect(useStore.getState().activeTabId).toBe('sel2')
    expect(useStore.getState().selectedWs).toBeNull()
  })

  it('drops the pick when that workspace stops being listed', () => {
    useStore.getState().setWorkspaceRows(wsRows('/w/a', '/w/b'))
    useStore.getState().selectWorkspace('/w/b')
    expect(useStore.getState().selectedWs).toBe('/w/b')

    useStore.getState().setWorkspaceRows(wsRows('/w/a'))
    expect(useStore.getState().selectedWs).toBeNull()
  })

  it('drops the pick the moment a cold row starts resuming, before any tab exists, so the sidebar never shows two picks', () => {
    useStore.getState().selectWorkspace('/w/b')
    expect(useStore.getState().selectedWs).toBe('/w/b')

    useStore.getState().setResumeLaunch({ id: 'sess-cold', title: 'old session' })
    expect(useStore.getState().selectedWs).toBeNull()
    expect(useStore.getState().resumeLaunch?.id).toBe('sess-cold')
  })

  it('closes a page that covers the middle, like the Inbox, so the picked folder shows', () => {
    useStore.setState({ centrePage: 'page' })
    useStore.getState().selectWorkspace('/w/b')
    expect(useStore.getState().centrePage).toBeNull()
  })
})

describe('a folder the person added by hand is picked when it turns up in the list', () => {
  const list = (...paths: string[]): void =>
    useStore.getState().setWorkspaceRows(
      paths.map((path) => ({
        workspace: { path, missing: false, isGit: true, hasHistory: false },
        rows: []
      }))
    )
  const shown = (): { inTheMiddle: string | undefined; picked: string | null } => {
    const { workspaceRows, lastWsPath, selectedWs } = useStore.getState()
    return {
      inTheMiddle: welcomeTarget(workspaceRows, lastWsPath)?.workspace.path,
      picked: selectedWs
    }
  }
  const showing = (path: string): ReturnType<typeof shown> => ({ inTheMiddle: path, picked: path })

  beforeEach(() => {
    useStore.setState({ resumeLaunch: null, centrePage: null })
    list('/w/a', '/w/b')
    useStore.getState().selectWorkspace('/w/b')
  })

  it('the old folder stays until the new one is listed, then the new one shows, with no other folder in between', () => {
    const middle: (string | undefined)[] = []
    const stop = useStore.subscribe(() => middle.push(shown().inTheMiddle))

    useStore.getState().selectAddedWorkspace('/w/new')
    list('/w/a', '/w/b')
    expect(shown()).toEqual(showing('/w/b'))

    list('/w/a', '/w/b', '/w/new')
    stop()
    expect(shown()).toEqual(showing('/w/new'))
    expect(middle.filter((path, i) => path !== middle[i - 1])).toEqual(['/w/b', '/w/new'])
  })

  it('shows at once when the list had it before the add was answered', () => {
    list('/w/a', '/w/b', '/w/new')
    expect(shown()).toEqual(showing('/w/b'))

    useStore.getState().selectAddedWorkspace('/w/new')
    expect(shown()).toEqual(showing('/w/new'))
  })

  it('with a session on screen, or one being resumed, nothing moves, whether the list or the answer to the add comes first', () => {
    const s = useStore.getState()
    const addBothWaysRound = (answeredFirst: string, listedFirst: string): void => {
      const before = useStore.getState().workspaceRows.map((w) => w.workspace.path)
      s.selectAddedWorkspace(answeredFirst)
      list(...before, answeredFirst, listedFirst)
      s.selectAddedWorkspace(listedFirst)
    }
    s.addTab({ id: 'add-on-screen', kind: 'claude', title: 'S', cwd: '/w/a', alive: true })
    addBothWaysRound('/w/new', '/w/new-2')
    expect(useStore.getState().activeTabId).toBe('add-on-screen')
    expect(shown().picked).toBeNull()

    s.selectWorkspace('/w/b')
    s.setResumeLaunch({ id: 'sess-cold', title: 'old session' })
    addBothWaysRound('/w/new-3', '/w/new-4')
    expect(useStore.getState().resumeLaunch?.id).toBe('sess-cold')
    expect(shown().picked).toBeNull()
  })

  it('a folder picked, a session opened or a session resumed before it is listed wins, and stays', () => {
    const s = useStore.getState()
    s.selectAddedWorkspace('/w/new')
    s.selectWorkspace('/w/a')
    list('/w/a', '/w/b', '/w/new')
    expect(shown()).toEqual(showing('/w/a'))

    s.selectAddedWorkspace('/w/new-2')
    s.addTab({ id: 'add-then-open', kind: 'claude', title: 'S', cwd: '/w/a', alive: true })
    list('/w/a', '/w/b', '/w/new', '/w/new-2')
    expect(useStore.getState().activeTabId).toBe('add-then-open')
    expect(shown().picked).toBeNull()

    s.selectWorkspace('/w/b')
    s.selectAddedWorkspace('/w/new-3')
    s.setResumeLaunch({ id: 'sess-cold', title: 'old session' })
    list('/w/a', '/w/b', '/w/new', '/w/new-2', '/w/new-3')
    expect(useStore.getState().resumeLaunch?.id).toBe('sess-cold')
    expect(shown().picked).toBeNull()
  })

  it('the Inbox opened before it is listed stays on screen, with the old folder still picked under it', () => {
    useStore.getState().selectAddedWorkspace('/w/new')
    useStore.getState().setCentrePage('page')
    list('/w/a', '/w/b', '/w/new')
    expect(useStore.getState().centrePage).toBe('page')
    expect(shown()).toEqual(showing('/w/b'))
  })

  it('a folder that turns up without being added by hand moves nothing, neither while an added one is awaited nor after it showed', () => {
    useStore.getState().selectAddedWorkspace('/w/new')
    list('/w/a', '/w/b', '/w/by-an-agent')
    expect(shown()).toEqual(showing('/w/b'))

    list('/w/a', '/w/b', '/w/by-an-agent', '/w/new')
    expect(shown()).toEqual(showing('/w/new'))

    useStore.getState().selectWorkspace('/w/b')
    list('/w/a', '/w/b', '/w/by-an-agent', '/w/new', '/w/by-an-agent-2')
    expect(shown()).toEqual(showing('/w/b'))
  })

  it('added while the Inbox covers the middle, it shows in place of the Inbox', () => {
    useStore.getState().setCentrePage('page')
    useStore.getState().selectAddedWorkspace('/w/new')
    list('/w/a', '/w/b', '/w/new')
    expect(shown()).toEqual(showing('/w/new'))
    expect(useStore.getState().centrePage).toBeNull()
  })

  it('added while the Inbox covers an open session tab, it moves nothing: the Inbox stays, and the session under it', () => {
    const s = useStore.getState()
    s.addTab({ id: 'add-under-inbox', kind: 'claude', title: 'S', cwd: '/w/a', alive: true })
    s.setCentrePage('page')
    s.selectAddedWorkspace('/w/new')
    list('/w/a', '/w/b', '/w/new', '/w/new-2')
    s.selectAddedWorkspace('/w/new-2')
    expect(useStore.getState().centrePage).toBe('page')
    expect(useStore.getState().activeTabId).toBe('add-under-inbox')
    expect(shown().picked).toBeNull()
  })
})

describe('activateTab: a tab main started but has not announced yet', () => {
  it('goes active the moment it spawns, so an Assist opened on a slow backend still comes to the front', () => {
    const s = useStore.getState()
    s.addTab({ id: 'late0', kind: 'claude', title: 'A', cwd: '/w/a', alive: true })
    s.activateTab('late1')
    expect(useStore.getState().activeTabId).toBe('late0')

    s.addTabQuiet({ id: 'late1', kind: 'codex', title: 'Assist', cwd: '/w/b', alive: true })
    expect(useStore.getState().activeTabId).toBe('late1')
  })

  it('stays put when the person picked another tab in the meantime', () => {
    const s = useStore.getState()
    s.addTab({ id: 'late2', kind: 'claude', title: 'A', cwd: '/w/a', alive: true })
    s.addTab({ id: 'late3', kind: 'claude', title: 'B', cwd: '/w/a', alive: true })
    s.activateTab('late4')
    s.activateTab('late2')

    s.addTabQuiet({ id: 'late4', kind: 'codex', title: 'Assist', cwd: '/w/b', alive: true })
    expect(useStore.getState().activeTabId).toBe('late2')
  })
})

describe('closing the session on screen selects the row of the workspace it was in, whichever of session end and terminal exit comes first', () => {
  const workspace = (path: string, rowIds: string[] = [], missing = false): WorkspaceRows => ({
    workspace: { path, missing, isGit: true, hasHistory: true },
    rows: rowIds.map((id) => ({
      id,
      title: 'S',
      worktree: 'main',
      cwd: path,
      running: true,
      invalidCwd: false,
      mtime: 0,
      backendId: 'claude',
      host: 'local'
    }))
  })
  const picked = (): { selectedWs: string | null; activeTabId: string | null } => {
    const { selectedWs, activeTabId } = useStore.getState()
    return { selectedWs, activeTabId }
  }
  beforeEach(() => {
    useStore.setState({
      workspaceRows: [],
      claimedWorkspaces: [],
      centrePage: null,
      selectedWs: null
    })
  })

  for (const kind of ['claude', 'codex', 'agy'] as const)
    it(`a ${kind} session closed while on screen selects its workspace row, found by its row even when it runs in a folder outside it, and not the tab left open`, () => {
      const id = `land-${kind}`
      useStore.setState({
        workspaceRows: [workspace('/w/other'), workspace('/w/a', [`sid-${id}`])]
      })
      const s = useStore.getState()
      s.addTab({ id: `${id}-left`, kind, title: 'S', cwd: '/w/other', alive: true })
      s.addTab({ id, kind, title: 'S', cwd: '/elsewhere/wt', alive: true })
      s.setSessions([
        { ...session(`${id}-left`), backendId: kind },
        { ...session(id), backendId: kind }
      ])

      useStore.getState().removeTab(id)

      expect(picked()).toEqual({ selectedWs: '/w/a', activeTabId: null })
      expect(useStore.getState().lastWsPath).toBe('/w/a')
    })

  it('selects the workspace of a session at its prompt with no conversation yet, found by its folder, and not while it is still starting or asking a question before it', () => {
    useStore.setState({ workspaceRows: [workspace('/w/other'), workspace('/w/a')] })
    const s = useStore.getState()
    s.addTab({ id: 'prompt-left', kind: 'claude', title: 'S', cwd: '/w/other', alive: true })
    s.setSessions([session('prompt-left')])
    s.addTab({ id: 'starting', kind: 'agy', title: 'S', cwd: '/w/a/sub', alive: true })
    useStore.getState().removeTab('starting')
    expect(picked()).toEqual({ selectedWs: null, activeTabId: 'prompt-left' })

    s.addTab({ id: 'asking', kind: 'agy', title: 'S', cwd: '/w/a/sub', alive: true })
    notePromptBeforeBind('asking', true)
    notePromptBeforeBind('asking', false)
    useStore.getState().removeTab('asking')
    expect(picked()).toEqual({ selectedWs: null, activeTabId: 'prompt-left' })

    s.addTab({ id: 'at-prompt', kind: 'agy', title: 'S', cwd: '/w/a/sub', alive: true })
    notePromptBeforeBind('at-prompt', true)
    useStore.getState().removeTab('at-prompt')
    expect(picked()).toEqual({ selectedWs: '/w/a', activeTabId: null })
  })

  it('selects the workspace of a session that ended, and whose row went from the list, before its terminal exited', () => {
    useStore.setState({ workspaceRows: [workspace('/w/a', ['sid-end-first'])] })
    const s = useStore.getState()
    s.addTab({ id: 'end-first', kind: 'claude', title: 'S', cwd: '/w/a/sub', alive: true })
    s.setSessions([session('end-first')])
    s.setSessions([])
    s.setWorkspaceRows([workspace('/w/a')])
    expect(useStore.getState().tabs[0].kind).toBe('shell')

    useStore.getState().removeTab('end-first')

    expect(picked()).toEqual({ selectedWs: '/w/a', activeTabId: null })
  })

  it('selects the workspace a dead tab kept on screen holds, when it is closed', () => {
    useStore.setState({ workspaceRows: [workspace('/w/a', ['sid-kept'])] })
    const s = useStore.getState()
    s.addTab({ id: 'kept', kind: 'codex', title: 'S', cwd: '/w/a', alive: true })
    s.setSessions([session('kept')])
    s.keepEndedTab('kept', 'exited (code 1)')
    s.setSessions([])

    useStore.getState().removeTab('kept')

    expect(picked()).toEqual({ selectedWs: '/w/a', activeTabId: null })
  })

  it('falls back to the last tab left, or nothing, when the workspace is gone from the list or its folder is missing', () => {
    useStore.setState({ workspaceRows: [workspace('/w/gone', ['sid-miss'], true)] })
    const s = useStore.getState()
    s.addTab({ id: 'miss-left', kind: 'claude', title: 'S', cwd: '/w/b', alive: true })
    s.addTab({ id: 'miss', kind: 'claude', title: 'S', cwd: '/w/gone', alive: true })
    s.setSessions([session('miss')])
    useStore.getState().removeTab('miss')
    expect(picked()).toEqual({ selectedWs: null, activeTabId: 'miss-left' })

    s.setSessions([session('miss-left')])
    useStore.getState().removeTab('miss-left')
    expect(picked()).toEqual({ selectedWs: null, activeTabId: null })
  })

  it('a session in a workspace kept out of the list, like the butler’s, falls back to the last tab left, even when its folder sits inside a listed workspace', () => {
    useStore.setState({
      workspaceRows: [workspace('/home')],
      claimedWorkspaces: [workspace('/home/app-data/own', ['sid-own'])]
    })
    const s = useStore.getState()
    s.addTab({ id: 'own-left', kind: 'claude', title: 'S', cwd: '/w/b', alive: true })
    s.addTab({ id: 'own', kind: 'claude', title: 'Alfred', cwd: '/home/app-data/own', alive: true })
    s.addTab({
      id: 'own-2',
      kind: 'claude',
      title: 'Alfred',
      cwd: '/home/app-data/own',
      alive: true
    })
    s.setSessions([session('own'), session('own-2')])
    s.setSessions([session('own')])

    useStore.getState().removeTab('own-2')
    expect(picked()).toEqual({ selectedWs: null, activeTabId: 'own' })

    useStore.getState().removeTab('own')
    expect(picked()).toEqual({ selectedWs: null, activeTabId: 'own-left' })
  })

  it('selects the workspace of a session whose row was taken from the list before its tab closed, as closing for good does, though it runs in a folder outside it', () => {
    useStore.setState({ workspaceRows: [workspace('/w/a', ['sid-hidden'])] })
    const s = useStore.getState()
    s.addTab({ id: 'hidden-left', kind: 'claude', title: 'S', cwd: '/w/b', alive: true })
    s.addTab({ id: 'hidden', kind: 'codex', title: 'S', cwd: '/elsewhere/wt', alive: true })
    s.setSessions([session('hidden')])
    s.setWorkspaceRows([workspace('/w/a')])

    useStore.getState().removeTab('hidden')

    expect(picked()).toEqual({ selectedWs: '/w/a', activeTabId: null })
  })

  for (const [first, listComesFirst] of [
    ['its tab', false],
    ['the list, as a reload can bring it,', true]
  ] as const)
    it(`selects the workspace of a session listed by one push alone, running in a folder outside it, when the tab closes right after /clear gave it an id no row has yet; ${first} came first`, () => {
      const id = `cleared-${listComesFirst}`
      const bound = { ...session(id), backendId: 'codex' as const }
      const s = useStore.getState()
      const listed = (): void => s.setWorkspaceRows([workspace('/w/a', [`sid-${id}`])])
      if (listComesFirst) listed()
      s.addTab({ id: `${id}-left`, kind: 'claude', title: 'S', cwd: '/w/b', alive: true })
      s.adoptTabs([{ id, kind: 'codex', cwd: '/elsewhere/wt', sessionId: `sid-${id}` }], id)
      s.setSessions([bound])
      if (!listComesFirst) listed()
      s.setSessions([{ ...bound, sessionId: `sid-${id}-after-clear` }])
      expect(useStore.getState().activeTabId).toBe(id)

      useStore.getState().removeTab(id)

      expect(picked()).toEqual({ selectedWs: '/w/a', activeTabId: null })
    })

  it('falls back to the last tab left when the session’s workspace is being removed', () => {
    ;(globalThis as { window?: unknown }).window = {
      api: { workspace: { removeConfirmed: () => Promise.resolve() } }
    }
    useStore.setState({ workspaceRows: [workspace('/w/a', ['sid-removing'])] })
    const s = useStore.getState()
    s.addTab({ id: 'removing-left', kind: 'claude', title: 'S', cwd: '/w/b', alive: true })
    s.addTab({ id: 'removing', kind: 'claude', title: 'S', cwd: '/w/a', alive: true })
    s.setSessions([session('removing')])
    void removeWorkspaceForGood('/w/a')

    useStore.getState().removeTab('removing')
    expect(picked()).toEqual({ selectedWs: null, activeTabId: 'removing-left' })

    s.setWorkspaceRows([])
    s.setWorkspaceRows([workspace('/w/a', ['sid-removing-left'])])
    s.setSessions([session('removing-left')])
    useStore.getState().removeTab('removing-left')
    expect(picked()).toEqual({ selectedWs: '/w/a', activeTabId: null })
  })

  it('leaves a session being resumed on screen when the tab under it closes, with no other tab under it, and its workspace the one shown if the resume goes away', () => {
    useStore.setState({ workspaceRows: [workspace('/w/a', ['sid-under-resume'])] })
    const s = useStore.getState()
    s.addTab({ id: 'under-left', kind: 'claude', title: 'S', cwd: '/w/b', alive: true })
    s.addTab({ id: 'under-resume', kind: 'claude', title: 'S', cwd: '/w/a', alive: true })
    s.setSessions([session('under-resume')])
    s.setResumeLaunch({ id: 'sess-cold', title: 'old session' })

    useStore.getState().removeTab('under-resume')

    expect(picked()).toEqual({ selectedWs: null, activeTabId: null })
    expect(useStore.getState().resumeLaunch?.id).toBe('sess-cold')
    expect(useStore.getState().lastWsPath).toBe('/w/a')
    useStore.setState({ resumeLaunch: null })
  })

  it('selects a workspace again once removing it failed', async () => {
    ;(globalThis as { window?: unknown }).window = {
      api: { workspace: { removeConfirmed: () => Promise.reject(new Error('stop failed')) } }
    }
    useStore.setState({ workspaceRows: [workspace('/w/a', ['sid-kept-listed'])] })
    const s = useStore.getState()
    s.addTab({ id: 'kept-listed-left', kind: 'claude', title: 'S', cwd: '/w/b', alive: true })
    s.addTab({ id: 'kept-listed', kind: 'claude', title: 'S', cwd: '/w/a', alive: true })
    s.setSessions([session('kept-listed')])
    await expect(removeWorkspaceForGood('/w/a')).rejects.toThrow('stop failed')

    useStore.getState().removeTab('kept-listed')

    expect(picked()).toEqual({ selectedWs: '/w/a', activeTabId: null })
  })

  it('stays put when a session that ended in a background tab is picked and closed later', () => {
    useStore.setState({ workspaceRows: [workspace('/w/a', ['sid-bg-ended', 'sid-bg-watched'])] })
    const s = useStore.getState()
    s.addTab({ id: 'bg-ended', kind: 'claude', title: 'S', cwd: '/w/a', alive: true })
    s.addTab({ id: 'bg-watched', kind: 'claude', title: 'S', cwd: '/w/a', alive: true })
    s.setSessions([session('bg-ended'), session('bg-watched')])
    s.setSessions([session('bg-watched')])
    s.setActive('bg-ended')

    useStore.getState().removeTab('bg-ended')

    expect(picked()).toEqual({ selectedWs: null, activeTabId: 'bg-watched' })
  })

  it('stays put when a background tab, a plain terminal that once ran an agent, or a tab under an open centre page closes', () => {
    useStore.setState({ workspaceRows: [workspace('/w/a', ['sid-bg', 'sid-plain', 'sid-under'])] })
    const s = useStore.getState()
    s.addTab({ id: 'bg', kind: 'claude', title: 'S', cwd: '/w/a', alive: true })
    s.addTab({ id: 'plain', kind: 'shell', title: 'Terminal', cwd: '/w/a', alive: true })
    s.addTab({ id: 'under', kind: 'claude', title: 'S', cwd: '/w/a', alive: true })
    s.setSessions([session('bg'), session('plain'), session('under')])
    s.setActive('under')

    useStore.getState().removeTab('bg')
    expect(picked()).toEqual({ selectedWs: null, activeTabId: 'under' })

    s.setActive('plain')
    s.setSessions([session('under')])
    useStore.getState().removeTab('plain')
    expect(picked()).toEqual({ selectedWs: null, activeTabId: 'under' })

    useStore.setState({ centrePage: 'page' })
    useStore.getState().removeTab('under')
    expect(picked()).toEqual({ selectedWs: null, activeTabId: null })
  })
})
