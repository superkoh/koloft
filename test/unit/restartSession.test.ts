import { describe, it, expect, beforeEach, vi } from 'vitest'
import { CARRY_ON } from '../../src/core/sessionMessages'
import type {
  AccountMeta,
  CreateTabOptions,
  ResumeFailure,
  SessionInfo,
  WorkspaceRows
} from '@shared/types'
import { ACCOUNT_KINDS_OF, NO_USABLE_ACCOUNT } from '@shared/accountUsage'
import { SESSION_BACKENDS, turnedOffLine } from '@shared/sessionBackend'
import { DEFAULT_SETTINGS } from '@shared/settingsOps'
import {
  useStore,
  consumeRestartExit,
  endedTabCanStartAgain,
  keptTabsToClose,
  workbenchOwnerLive
} from '../../src/renderer/src/store'
import { mainRequest, runResume } from '../../src/renderer/src/resumeFlow'
import { whyItEnded } from '../../src/renderer/src/closeSession'
import { startAgainWithTheAnswer } from '../../src/renderer/src/projectSettings'
import type { ProjectSettingsAskView } from '../../src/plugins/sessions/shared/projectSettingsAsk'
import {
  allEditTabs,
  allDirtyTabs,
  beginEdit,
  endEdit,
  getEntry,
  isTabDirty,
  setText
} from '../../src/renderer/src/editRegistry'

const WHY = whyItEnded({ exitCode: 0, signal: 9 }, 'claude', true)

interface ResumeReq {
  sessionId: string
  cwd: string
  firstPrompt?: string
}

let created: ResumeReq[]
let relaunched: CreateTabOptions[]
let killed: string[]
let order: string[]
let nextPty: { id: string; cwd: string }
let relaunchAnswers: () => Promise<unknown>
let createFails: boolean
let createRefuses: ResumeFailure | null
let refusedBecause: string | undefined
let mainTrackerSessions: SessionInfo[]
let transcriptOnDisk: boolean
let noAccount: string | null
let accounts: AccountMeta[]
let probeFails: boolean
let probed: string[]

interface Gate {
  promise: Promise<void>
  open: () => void
}
function gate(): Gate {
  let open = (): void => {}
  const promise = new Promise<void>((r) => {
    open = () => r()
  })
  return { promise, open }
}
let probeGate: Gate | null
let createGate: Gate | null

function session(tabId: string, over: Partial<SessionInfo> = {}): SessionInfo {
  return {
    tabId,
    backendId: 'claude',
    host: 'local',
    sessionId: 'sid-' + tabId,
    title: 'Live title',
    cwd: '/w',
    treeRoot: over.cwd ?? '/w',
    files: [],
    alive: true,
    updatedAt: 0,
    ...over
  }
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  created = []
  relaunched = []
  killed = []
  order = []
  nextPty = { id: 'pty-new', cwd: '/w' }
  relaunchAnswers = () => Promise.resolve({ ok: true, ...nextPty })
  createFails = false
  createRefuses = null
  refusedBecause = undefined
  mainTrackerSessions = []
  transcriptOnDisk = true
  noAccount = null
  accounts = SESSION_BACKENDS.map((agent) => ({
    name: agent,
    kind: ACCOUNT_KINDS_OF[agent][0],
    enabled: true,
    fable: 'unknown',
    status: 'ok',
    addedAt: 0
  }))
  probeFails = false
  probed = []
  probeGate = null
  createGate = null
  ;(globalThis as { window?: unknown }).window = {
    api: {
      sessions: {
        list: () => Promise.resolve(mainTrackerSessions),
        transcriptExists: (id: string) => {
          probed.push(id)
          order.push('probe')
          const answer = probeFails
            ? Promise.reject(new Error('main is not answering'))
            : Promise.resolve(transcriptOnDisk)
          return probeGate ? probeGate.promise.then(() => answer) : answer
        },
        noAccountToResume: () => Promise.resolve(noAccount),
        resume: (req: ResumeReq) => {
          created.push(req)
          order.push('create')
          if (createRefuses)
            return Promise.resolve({ ok: false, code: createRefuses, reason: refusedBecause })
          if (createFails) return Promise.reject(new Error('spawn failed'))
          const done = Promise.resolve({ ok: true, ...nextPty })
          return createGate ? createGate.promise.then(() => done) : done
        }
      },
      accounts: { list: () => Promise.resolve(accounts) },
      workbench: { get: async () => ({ open: false, tabs: [] }), setState: () => {} },
      terminal: {
        create: (opts: CreateTabOptions) => {
          relaunched.push(opts)
          return relaunchAnswers()
        },
        kill: (id: string) => {
          killed.push(id)
          order.push('kill')
        }
      },
      tabs: { moved: () => {} }
    }
  }
  useStore.setState({
    tabs: [],
    sessions: [],
    activeTabId: null,
    openFiles: {},
    workbench: {},
    workbenchOpen: {},
    workbenchFetched: {},
    toast: null,
    workspaceRows: [],
    resumeDialog: null,
    settings: DEFAULT_SETTINGS
  })
  for (const t of allEditTabs()) endEdit(t.ownerTabId, t.tabId)
})

const CONFIRMED_COPY_NO_CONVERSATION_LIVE =
  'Nothing to restart yet — this session has no conversation.'
const CONFIRMED_COPY_NO_CONVERSATION_DEAD =
  'Nothing to resume — this session never had a conversation.'

describe('restartActiveSession: the restart itself', () => {
  it('probes disk, then kills the tab pty, then respawns it resuming the SAME session, even from a plain shell tab', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'ord1',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('ord1', { sessionId: 'sid-A', cwd: '/w/repo' })])
    nextPty = { id: 'ord2', cwd: '/w/repo' }

    s.restartActiveSession()
    await settle()

    expect(order).toEqual(['probe', 'kill', 'create'])
    expect(killed).toEqual(['ord1'])
    expect(created).toEqual([{ sessionId: 'sid-A', cwd: '/w/repo' }])
  })

  it('restarts Codex in place with the same native backend and session, carrying its Workbench onto the new tab', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'codex-restart',
      kind: 'codex',
      title: 'Codex',
      cwd: '/w',
      alive: true
    })
    s.setSessions([
      session('codex-restart', { backendId: 'codex', sessionId: 'codex:local:thread-a' })
    ])
    await s.ensureWorkbench('codex-restart')
    const panel = useStore.getState().workbench['codex-restart']
    expect(panel).toBeDefined()
    nextPty = { id: 'codex-restarted', cwd: '/w' }

    s.restartActiveSession()
    await settle()

    expect(order).toEqual(['probe', 'kill', 'create'])
    expect(created).toEqual([{ sessionId: 'codex:local:thread-a', cwd: '/w' }])
    expect(useStore.getState().tabs).toMatchObject([
      { id: 'codex-restarted', kind: 'codex', sessionId: 'codex:local:thread-a' }
    ])
    expect(useStore.getState().workbench['codex-restarted']).toBe(panel)
  })

  it('resumes from the session root, not the launch cwd (a --worktree session)', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'wt1',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w/main',
      alive: true
    })
    s.setSessions([session('wt1', { sessionId: 'sid-W', cwd: '/w/worktrees/feature' })])

    s.restartActiveSession()
    await settle()

    expect(created[0].cwd).toBe('/w/worktrees/feature')
  })

  it('resumes at the PINNED root, not a drifted cwd — `--resume` only finds the transcript from the dir it is bucketed under', async () => {
    const s = useStore.getState()
    s.addTab({ id: 'dr1', kind: 'shell', title: 'Terminal', cwd: '/w', alive: true })
    s.setSessions([
      session('dr1', { sessionId: 'sid-D', cwd: '/w/elsewhere', treeRoot: '/w/repo' })
    ])
    nextPty = { id: 'dr2', cwd: '/w/repo' }

    s.restartActiveSession()
    await settle()

    expect(created[0].cwd).toBe('/w/repo')
  })

  it('replaces the pty in place: same position, same tab count, title kept rather than flashing back to the default', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'pos-a',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })
    s.addTab({
      id: 'pos-b',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })
    s.addTab({
      id: 'pos-c',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('pos-b', { sessionId: 'sid-B', title: 'Fix the parser' })])
    s.setActive('pos-b')
    nextPty = { id: 'pos-b2', cwd: '/w' }

    s.restartActiveSession()
    await settle()

    const after = useStore.getState()
    expect(after.tabs.map((t) => t.id)).toEqual(['pos-a', 'pos-b2', 'pos-c'])
    expect(after.activeTabId).toBe('pos-b2')
    expect(after.tabs[1].title).toBe('Fix the parser')
    expect(after.tabs[1].alive).toBe(true)
  })

  it('carries the tab viewer pane onto the new pty id, dropping the dead pty state', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'pane1',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('pane1', { sessionId: 'sid-A' })])
    s.setOpenFile({ src: '/w/report.md', label: 'report.md' })
    nextPty = { id: 'pane2', cwd: '/w' }

    s.restartActiveSession()
    await settle()

    const after = useStore.getState()
    expect(after.openFiles['pane2']?.src).toBe('/w/report.md')
    expect(after.openFiles['pane1']).toBeUndefined()
  })

  it('carries the panel — strip, open flag and fetched marker — onto the new pty id as the SAME object, so nothing remounts', async () => {
    const s = useStore.getState()
    s.addTab({ id: 'wb1', kind: 'claude', title: 'Claude', cwd: '/w', alive: true })
    s.setSessions([session('wb1', { sessionId: 'sid-W' })])
    await s.ensureWorkbench('wb1')
    s.setWorkbenchOpen('wb1', true)
    const before = useStore.getState().workbench['wb1']
    expect(before).toBeDefined()
    nextPty = { id: 'wb2', cwd: '/w' }

    s.restartActiveSession()
    await settle()

    const after = useStore.getState()
    expect(after.workbench['wb2']).toBe(before)
    expect(after.workbench['wb1']).toBeUndefined()
    expect(after.workbenchOpen['wb2']).toBe(true)
    expect(after.workbenchOpen['wb1']).toBeUndefined()
    expect(after.workbenchFetched['wb2']).toBe(true)
    expect(after.workbenchFetched['wb1']).toBeUndefined()
  })

  it('carries an unsaved edit buffer onto the new pty id, so the pane, the unsaved dot, ⌘W and the quit guard still see it', async () => {
    const s = useStore.getState()
    s.addTab({ id: 'ed1', kind: 'shell', title: 'Terminal', cwd: '/w', alive: true })
    s.setSessions([session('ed1', { sessionId: 'sid-E' })])
    beginEdit('ed1', 'wt-file', {
      path: '/w/notes.md',
      text: 'on disk',
      eol: 'lf',
      stamp: { size: 7, mtimeMs: 1 },
      readOnly: null
    })
    setText('ed1', 'wt-file', 'typed but never saved')
    expect(isTabDirty('ed1', 'wt-file')).toBe(true)
    nextPty = { id: 'ed2', cwd: '/w' }

    s.restartActiveSession()
    await settle()

    expect(isTabDirty('ed2', 'wt-file')).toBe(true)
    expect(getEntry('ed2', 'wt-file')?.text).toBe('typed but never saved')
    expect(getEntry('ed1', 'wt-file')).toBeUndefined()
    expect(allDirtyTabs().map((t: { ownerTabId: string }) => t.ownerTabId)).toEqual(['ed2'])
  })

  it('leaves every other tab alone, even one driving the same session', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'sib-A',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })
    s.addTab({
      id: 'sib-B',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })
    s.setSessions([
      session('sib-A', { sessionId: 'sid-S' }),
      session('sib-B', { sessionId: 'sid-S' })
    ])
    s.setActive('sib-A')
    nextPty = { id: 'sib-A2', cwd: '/w' }

    s.restartActiveSession()
    await settle()

    expect(killed).toEqual(['sib-A'])
    expect(useStore.getState().tabs.map((t) => t.id)).toEqual(['sib-A2', 'sib-B'])
  })

  it('still resumes after claude exited and the tab reverted to a plain shell', async () => {
    const s = useStore.getState()
    s.addTab({ id: 'rev1', kind: 'claude', title: 'Claude', cwd: '/w', alive: true })
    s.setSessions([session('rev1', { sessionId: 'sid-A' })])
    s.setSessions([])
    expect(useStore.getState().tabs[0].sessionId).toBeUndefined()

    s.restartActiveSession()
    await settle()

    expect(created).toEqual([{ sessionId: 'sid-A', cwd: '/w' }])
  })

  describe('after its agent was killed and the tab shows how it ended', () => {
    const openedInItsWorktree = '/w/.claude/worktrees/feat'

    const killedIn = (tabId: string): void => {
      const s = useStore.getState()
      s.setSessions([])
      expect(s.keepEndedTab(tabId, 'killed (signal 9)', WHY)).toBe(true)
    }

    beforeEach(() => {
      useStore.setState({
        workspaceRows: [{ workspace: { path: '/w' }, rows: [] }] as unknown as WorkspaceRows[]
      })
    })

    it('resumes in the last folder the session was in, not the worktree its tab was opened in', async () => {
      const s = useStore.getState()
      s.addTab({
        id: 'moved1',
        kind: 'claude',
        title: 'Claude',
        cwd: openedInItsWorktree,
        alive: true
      })
      s.setSessions([session('moved1', { sessionId: 'sid-M', cwd: openedInItsWorktree })])
      s.setSessions([session('moved1', { sessionId: 'sid-M', cwd: '/w' })])
      killedIn('moved1')

      s.restartActiveSession()
      await settle()

      expect(created).toEqual([{ sessionId: 'sid-M', cwd: '/w', firstPrompt: CARRY_ON }])
    })

    it('resumes in the folder of its tab when the session never reported one, as when a restarted agent dies at once', async () => {
      const s = useStore.getState()
      s.addTab({ id: 'silent1', kind: 'claude', title: 'Claude', cwd: '/w', alive: true })
      s.setSessions([session('silent1', { sessionId: 'sid-Q', cwd: openedInItsWorktree })])
      nextPty = { id: 'silent2', cwd: openedInItsWorktree }
      vi.useFakeTimers({ toFake: ['setTimeout'] })
      try {
        s.restartActiveSession()
        await vi.runAllTimersAsync()
      } finally {
        vi.useRealTimers()
      }
      expect(useStore.getState().tabs.map((t) => t.id)).toEqual(['silent2'])
      killedIn('silent2')
      created = []

      s.restartActiveSession()
      await settle()

      expect(created).toEqual([
        { sessionId: 'sid-Q', cwd: openedInItsWorktree, firstPrompt: CARRY_ON }
      ])
    })
  })
})

describe("restartActiveSession vs. the claude→shell revert: the kill's own untrack is not the session ending, so no teardown runs", () => {
  it('an untracked-session update mid-restart neither reverts the tab nor strips its state', async () => {
    const s = useStore.getState()
    s.addTab({ id: 'int1', kind: 'claude', title: 'Claude', cwd: '/w', alive: true })
    s.setSessions([session('int1', { sessionId: 'sid-I', title: 'Long conversation' })])
    s.setOpenFile({ src: '/w/notes.md', label: 'notes.md' })
    nextPty = { id: 'int2', cwd: '/w' }
    createGate = gate()

    s.restartActiveSession()
    await settle()
    s.setSessions([])

    const mid = useStore.getState()
    expect(mid.tabs[0].kind).toBe('claude')
    expect(mid.tabs[0].title).toBe('Long conversation')
    expect(mid.openFiles['int1']?.src).toBe('/w/notes.md')

    createGate.open()
    await settle()

    const after = useStore.getState()
    expect(after.tabs[0].id).toBe('int2')
    expect(after.tabs[0].title).toBe('Long conversation')
    expect(after.tabs[0].sessionId).toBe('sid-I')
    expect(after.openFiles['int2']?.src).toBe('/w/notes.md')
  })

  it('keeps the Workbench live while the old session reads dead mid-restart, so the tab’s shells are not torn down', async () => {
    const s = useStore.getState()
    s.addTab({ id: 'wl1', kind: 'claude', title: 'Claude', cwd: '/w', alive: true })
    s.setSessions([session('wl1', { sessionId: 'sid-WL' })])
    nextPty = { id: 'wl2', cwd: '/w' }
    createGate = gate()

    s.restartActiveSession()
    await settle()
    s.setSessions([session('wl1', { sessionId: 'sid-WL', alive: false })])

    const mid = useStore.getState()
    expect(workbenchOwnerLive(mid, mid.tabs[0])).toBe(true)

    createGate.open()
    await settle()
    s.setSessions([session('wl2', { sessionId: 'sid-WL', alive: false })])
    const after = useStore.getState()
    expect(workbenchOwnerLive(after, after.tabs[0])).toBe(false)
  })

  it('lets the Workbench go when the restart fails, so a dead tab keeps no shells', async () => {
    const s = useStore.getState()
    s.addTab({ id: 'wf1', kind: 'claude', title: 'Claude', cwd: '/w', alive: true })
    s.setSessions([session('wf1', { sessionId: 'sid-WF' })])
    createFails = true

    s.restartActiveSession()
    await settle()
    s.setSessions([session('wf1', { sessionId: 'sid-WF', alive: false })])

    const failed = useStore.getState()
    expect(workbenchOwnerLive(failed, failed.tabs[0])).toBe(false)
  })

  it('leaves a cold Workbench cold while a session that had already ended restarts', async () => {
    const s = useStore.getState()
    s.addTab({ id: 'wd1', kind: 'claude', title: 'Claude', cwd: '/w', alive: true })
    s.setSessions([session('wd1', { sessionId: 'sid-WD', alive: false })])
    nextPty = { id: 'wd2', cwd: '/w' }
    createGate = gate()

    s.restartActiveSession()
    await settle()

    const mid = useStore.getState()
    expect(created).toHaveLength(1)
    expect(workbenchOwnerLive(mid, mid.tabs[0])).toBe(false)
  })

  it('an untracked-session update DURING the probe leaves the restarting tab standing', async () => {
    const s = useStore.getState()
    s.addTab({ id: 'pw1', kind: 'claude', title: 'Claude', cwd: '/w', alive: true })
    s.setSessions([session('pw1', { sessionId: 'sid-PW', title: 'Long conversation' })])
    s.setOpenFile({ src: '/w/notes.md', label: 'notes.md' })
    nextPty = { id: 'pw2', cwd: '/w' }
    probeGate = gate()

    s.restartActiveSession()
    s.setSessions([])

    const mid = useStore.getState()
    expect(mid.tabs[0].id).toBe('pw1')
    expect(mid.tabs[0].kind).toBe('claude')
    expect(mid.openFiles['pw1']?.src).toBe('/w/notes.md')

    probeGate.open()
    await settle()

    const after = useStore.getState()
    expect(after.tabs[0].id).toBe('pw2')
    expect(created).toEqual([{ sessionId: 'sid-PW', cwd: '/w' }])
    expect(after.openFiles['pw2']?.src).toBe('/w/notes.md')
  })
})

describe('restartActiveSession: no-op guards', () => {
  it('does nothing, and says nothing, on a terminal that never ran claude', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'plain1',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })

    s.restartActiveSession()
    await settle()

    expect(killed).toEqual([])
    expect(created).toEqual([])
    expect(useStore.getState().tabs).toHaveLength(1)
    expect(useStore.getState().toast).toBe(null)
  })

  it('kills nothing on a claude tab whose session has not bound yet (an empty id included) and says there is nothing to restart yet, and works once it does', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'late1',
      kind: 'claude',
      title: 'Claude',
      cwd: '/w',
      alive: true
    })

    s.restartActiveSession()
    await settle()
    expect(created).toEqual([])
    expect(killed).toEqual([])
    expect(probed).toEqual([])
    expect(useStore.getState().toast).toBe(CONFIRMED_COPY_NO_CONVERSATION_LIVE)

    s.setSessions([session('late1', { sessionId: '' })])
    s.restartActiveSession()
    await settle()
    expect(created).toEqual([])

    s.setSessions([session('late1', { sessionId: 'sid-late' })])
    s.restartActiveSession()
    await settle()
    expect(created).toEqual([{ sessionId: 'sid-late', cwd: '/w' }])
  })

  it('falls back to the tab anchor while the registered session has no id yet', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'anch1',
      kind: 'claude',
      title: 'Claude',
      cwd: '/w',
      sessionId: 'sid-ANCH',
      alive: true
    })
    s.setSessions([session('anch1', { sessionId: '' })])

    s.restartActiveSession()
    await settle()

    expect(created).toEqual([{ sessionId: 'sid-ANCH', cwd: '/w' }])
  })

  it('resumes from the tracker while the throttled renderer snapshot is still stale, since ⇧⌘R never retries', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'stale1',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('stale1', { sessionId: '' })])
    mainTrackerSessions = [session('stale1', { sessionId: 'sid-MAIN', cwd: '/w/repo' })]
    nextPty = { id: 'stale2', cwd: '/w/repo' }

    s.restartActiveSession()
    await settle()

    expect(order).toEqual(['probe', 'kill', 'create'])
    expect(created).toEqual([{ sessionId: 'sid-MAIN', cwd: '/w/repo' }])
  })

  it('stays a silent no-op on a plain terminal when the tracker has no session for the tab either', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'none1',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })
    mainTrackerSessions = [session('other', { sessionId: 'sid-X' })]

    s.restartActiveSession()
    await settle()

    expect(created).toEqual([])
    expect(killed).toEqual([])
    expect(useStore.getState().toast).toBe(null)
  })

  it('does nothing when there is no active tab', () => {
    expect(() => useStore.getState().restartActiveSession()).not.toThrow()
    expect(created).toEqual([])
    expect(killed).toEqual([])
  })
})

describe('restartActiveSession: double trigger', () => {
  it('restarts once when ⇧⌘R is hit twice before the respawn lands', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'dup1',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('dup1', { sessionId: 'sid-A' })])
    nextPty = { id: 'dup2', cwd: '/w' }

    s.restartActiveSession()
    s.restartActiveSession()
    await settle()

    expect(created).toHaveLength(1)
    expect(killed).toEqual(['dup1'])
    expect(useStore.getState().tabs).toHaveLength(1)
  })

  it('restarts once when ⇧⌘R is hit twice while the tracker lookup is in flight', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'race1',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })
    mainTrackerSessions = [session('race1', { sessionId: 'sid-R' })]
    nextPty = { id: 'race2', cwd: '/w' }

    s.restartActiveSession()
    s.restartActiveSession()
    await settle()

    expect(created).toHaveLength(1)
    expect(killed).toEqual(['race1'])
  })

  it('swallows a human double-tap landing after the respawn, then allows a fresh restart', async () => {
    vi.useFakeTimers()
    try {
      const s = useStore.getState()
      s.addTab({
        id: 'cd1',
        kind: 'shell',
        title: 'Terminal',
        cwd: '/w',
        alive: true
      })
      s.setSessions([session('cd1', { sessionId: 'sid-CD' })])
      nextPty = { id: 'cd2', cwd: '/w' }

      s.restartActiveSession()
      await vi.advanceTimersByTimeAsync(0)
      expect(useStore.getState().tabs[0].id).toBe('cd2')
      expect(created).toHaveLength(1)

      nextPty = { id: 'cd3', cwd: '/w' }
      await vi.advanceTimersByTimeAsync(200)
      useStore.getState().restartActiveSession()
      await vi.advanceTimersByTimeAsync(0)
      expect(created).toHaveLength(1)
      expect(useStore.getState().tabs[0].id).toBe('cd2')

      await vi.advanceTimersByTimeAsync(1000)
      useStore.getState().restartActiveSession()
      await vi.advanceTimersByTimeAsync(0)
      expect(created).toHaveLength(2)
      expect(useStore.getState().tabs[0].id).toBe('cd3')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("restart-killed pty exits: App closes a tab whose pty exits, so the restart's own kill is marked expected", () => {
  it('marks the killed pty exit as expected exactly once, and never a foreign one', async () => {
    const s = useStore.getState()
    s.addTab({ id: 'ex1', kind: 'shell', title: 'Terminal', cwd: '/w', alive: true })
    s.setSessions([session('ex1', { sessionId: 'sid-A' })])
    nextPty = { id: 'ex2', cwd: '/w' }

    s.restartActiveSession()
    await settle()
    expect(consumeRestartExit('ex1')).toBe(true)
    expect(consumeRestartExit('ex1')).toBe(false)
    expect(consumeRestartExit('other')).toBe(false)
  })
})

describe('restartActiveSession: the tab closes mid-restart', () => {
  it('reaps the orphan pty and leaves no resume anchor behind for its id', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'gone1',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('gone1', { sessionId: 'sid-G' })])
    nextPty = { id: 'gone2', cwd: '/w' }
    createGate = gate()

    s.restartActiveSession()
    await settle()
    useStore.getState().removeTab('gone1')
    createGate.open()
    await settle()

    expect(killed).toContain('gone2')
    expect(useStore.getState().tabs).toHaveLength(0)

    const createdBefore = created.length
    useStore.getState().addTab({
      id: 'gone2',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })
    useStore.getState().restartActiveSession()
    await settle()
    expect(created).toHaveLength(createdBefore)
  })
})

describe('restartActiveSession: respawn failure', () => {
  it('keeps the tab (marked not alive) and lets a later trigger retry', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'fail1',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('fail1', { sessionId: 'sid-A' })])
    createFails = true

    s.restartActiveSession()
    await settle()

    const failed = useStore.getState()
    expect(failed.tabs).toHaveLength(1)
    expect(failed.tabs[0].id).toBe('fail1')
    expect(failed.tabs[0].alive).toBe(false)

    createFails = false
    nextPty = { id: 'fail2', cwd: '/w' }
    useStore.getState().restartActiveSession()
    await settle()

    expect(created).toHaveLength(2)
    expect(created[1]).toEqual({ sessionId: 'sid-A', cwd: '/w' })
    expect(useStore.getState().tabs[0].id).toBe('fail2')
  })

  it('an invalid-args refusal from main lands in the same dead-tab state as a spawn failure', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'ref1',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('ref1', { sessionId: 'sid-A' })])
    createRefuses = 'invalid-args'

    s.restartActiveSession()
    await settle()

    const refused = useStore.getState()
    expect(refused.tabs).toHaveLength(1)
    expect(refused.tabs[0].id).toBe('ref1')
    expect(refused.tabs[0].alive).toBe(false)
  })

  it('a deleted worktree that cannot be rebuilt says why and offers the same resume in the main checkout a cold-row resume offers', async () => {
    const s = useStore.getState()
    s.addTab({ id: 'gone1', kind: 'codex', title: 'Codex', cwd: '/w', alive: true })
    s.setSessions([
      session('gone1', {
        backendId: 'codex',
        sessionId: 'codex:local:thread-g',
        title: 'Gone tree',
        cwd: '/w/.claude/worktrees/feat'
      })
    ])
    useStore.setState({
      workspaceRows: [
        { workspace: { path: '/w' }, rows: [{ id: 'codex:local:thread-g' }] }
      ] as unknown as WorkspaceRows[]
    })
    createRefuses = 'rebuild-failed'
    refusedBecause = 'fatal: no room'

    s.restartActiveSession()
    await settle()

    const after = useStore.getState()
    expect(after.tabs[0].alive).toBe(false)
    expect(after.resumeDialog).toEqual({
      kind: 'escape',
      target: { backendId: 'codex', id: 'codex:local:thread-g', title: 'Gone tree' },
      worktreeName: 'feat',
      cwd: '/w',
      reason: 'fatal: no room'
    })
  })

  it.each([
    { because: 'fatal: no room', toast: 'Could not rebuild the worktree: fatal: no room' },
    { because: undefined, toast: 'Resume failed' }
  ])(
    'a deleted worktree that cannot be rebuilt, whose main checkout is not known, only raises the toast "$toast"',
    async ({ because, toast }) => {
      const s = useStore.getState()
      s.addTab({ id: 'lost1', kind: 'codex', title: 'Codex', cwd: '/w', alive: true })
      s.setSessions([session('lost1', { backendId: 'codex', sessionId: 'codex:local:thread-l' })])
      createRefuses = 'rebuild-failed'
      refusedBecause = because

      s.restartActiveSession()
      await settle()

      expect(useStore.getState().toast).toBe(toast)
      expect(useStore.getState().resumeDialog).toBeNull()
    }
  )

  it('"Resume in main" from that dialog resumes the session in the dead tab, even once it has turned back into a shell, and keeps its Workbench', async () => {
    const s = useStore.getState()
    s.addTab({ id: 'dead1', kind: 'codex', title: 'Codex', cwd: '/w', alive: true })
    s.setSessions([
      session('dead1', {
        backendId: 'codex',
        sessionId: 'codex:local:thread-d',
        title: 'Dead tree',
        cwd: '/w/.claude/worktrees/feat'
      })
    ])
    useStore.setState({
      workspaceRows: [
        { workspace: { path: '/w' }, rows: [{ id: 'codex:local:thread-d' }] }
      ] as unknown as WorkspaceRows[],
      workbenchOpen: { dead1: true },
      workbenchWidths: { dead1: 640 }
    })
    createRefuses = 'rebuild-failed'
    s.restartActiveSession()
    await settle()
    useStore.getState().setSessions([])
    expect(useStore.getState().tabs[0]).toMatchObject({ id: 'dead1', kind: 'shell', alive: false })

    createRefuses = null
    nextPty = { id: 'dead-new', cwd: '/w' }
    const escape = useStore.getState().resumeDialog
    if (escape?.kind !== 'escape') throw new Error('no escape dialog')
    await runResume(escape.target, mainRequest(escape.target, escape.cwd))

    const resumed = useStore.getState()
    expect(resumed.tabs).toEqual([
      expect.objectContaining({
        id: 'dead-new',
        kind: 'codex',
        title: 'Dead tree',
        sessionId: 'codex:local:thread-d',
        alive: true,
        resuming: true
      })
    ])
    expect(resumed.activeTabId).toBe('dead-new')
    expect(resumed.workbenchOpen).toEqual({ 'dead-new': true })
    expect(resumed.workbenchWidths['dead-new']).toBe(640)
    expect(resumed.workbenchWidths).not.toHaveProperty('dead1')
  })

  it('a restart that only main knew the session of still leaves a dead tab a later resume of that session takes over', async () => {
    const s = useStore.getState()
    s.addTab({ id: 'early1', kind: 'claude', title: 'Claude', cwd: '/w', alive: true })
    mainTrackerSessions = [session('early1', { sessionId: 'sid-E', title: 'Early' })]
    useStore.setState({
      workspaceRows: [
        { workspace: { path: '/w' }, rows: [{ id: 'sid-E' }] }
      ] as unknown as WorkspaceRows[]
    })
    createRefuses = 'rebuild-failed'
    s.restartActiveSession()
    await settle()
    await settle()
    expect(useStore.getState().resumeDialog?.kind).toBe('escape')

    createRefuses = null
    nextPty = { id: 'early2', cwd: '/w' }
    const escape = useStore.getState().resumeDialog
    if (escape?.kind !== 'escape') throw new Error('no escape dialog')
    await runResume(escape.target, mainRequest(escape.target, escape.cwd))

    expect(useStore.getState().tabs.map((t) => t.id)).toEqual(['early2'])
  })

  it('waking an asleep tab lands in it even when a dead tab of the same session comes first', () => {
    useStore.setState({
      tabs: [
        {
          id: 'both-dead',
          kind: 'claude',
          title: 'Dead',
          cwd: '/w',
          alive: false,
          sessionId: 'sid-B'
        },
        {
          id: 'both-asleep',
          kind: 'claude',
          title: 'Asleep',
          cwd: '/w',
          alive: false,
          asleep: true,
          sessionId: 'sid-B'
        }
      ]
    })

    useStore.getState().addTab({
      id: 'both-woken',
      kind: 'claude',
      title: 'Asleep',
      cwd: '/w',
      sessionId: 'sid-B',
      alive: true,
      resuming: true
    })

    expect(useStore.getState().tabs.map((t) => t.id)).toEqual(['both-dead', 'both-woken'])
  })

  it('a tab whose agent quit but whose shell still runs is never taken over by a resume of that session', () => {
    const s = useStore.getState()
    s.addTab({ id: 'quit1', kind: 'claude', title: 'Claude', cwd: '/w', alive: true })
    s.setSessions([session('quit1', { sessionId: 'sid-Q' })])
    s.setSessions([])
    expect(useStore.getState().tabs[0]).toMatchObject({ id: 'quit1', kind: 'shell', alive: true })

    useStore.getState().addTab({
      id: 'quit2',
      kind: 'claude',
      title: 'Claude',
      cwd: '/w',
      sessionId: 'sid-Q',
      alive: true,
      resuming: true
    })

    expect(useStore.getState().tabs.map((t) => t.id)).toEqual(['quit1', 'quit2'])
  })
})

// CC§2
describe('restartActiveSession: a kept tab whose agent died with no conversation starts again from its launch options', () => {
  it('starts the same launch in the same tab, and the new tab carries no id of the dead session', async () => {
    const launches: unknown[] = []
    const api = (globalThis as unknown as { window: { api: { terminal: object } } }).window.api
    api.terminal = {
      ...api.terminal,
      create: (o: unknown) => {
        launches.push(o)
        return Promise.resolve({ ok: true, id: 'kept-new', cwd: '/w' })
      }
    }
    const launch = { kind: 'codex' as const, cwd: '/w' }
    const row = {
      id: 'kept1',
      title: 'Codex',
      worktree: 'main',
      cwd: '/w',
      running: false,
      invalidCwd: false,
      mtime: 0,
      backendId: 'codex' as const,
      host: 'local' as const
    }
    const s = useStore.getState()
    s.addTab({ id: 'kept1', kind: 'codex', title: 'Codex', cwd: '/w', alive: true, launch })
    useStore.setState({
      tabs: useStore.getState().tabs.map((t) => ({
        ...t,
        alive: false,
        sessionId: 'sid-DEAD',
        ended: { note: 'exited (code 1)', row, wsPath: '/w' }
      }))
    })
    transcriptOnDisk = false

    s.restartActiveSession()
    await settle()
    await settle()

    expect(launches).toEqual([launch])
    const [tab] = useStore.getState().tabs
    expect(tab).toMatchObject({ id: 'kept-new', alive: true })
    expect(tab.ended).toBeUndefined()
    expect(tab.sessionId).toBeUndefined()
  })

  it('shows the notice with its way back to the setting, not a plain refusal toast, when no account has the model its launch now runs on', async () => {
    const notice = {
      text: 'No Codex account has Sol (set in: Koloft settings)',
      opens: { at: 'koloft' as const, backend: 'codex' as const }
    }
    const api = (globalThis as unknown as { window: { api: { terminal: object } } }).window.api
    api.terminal = {
      ...api.terminal,
      create: () => Promise.resolve({ ok: false, code: 'model', notice })
    }
    useStore.setState({ notice: null })
    const launch = { kind: 'codex' as const, cwd: '/w' }
    const s = useStore.getState()
    s.addTab({ id: 'kept3', kind: 'codex', title: 'Codex', cwd: '/w', alive: true, launch })
    useStore.setState({
      tabs: useStore.getState().tabs.map((t) => ({
        ...t,
        alive: false,
        ended: {
          note: 'exited (code 1)',
          wsPath: '/w',
          row: {
            id: 'kept3',
            title: 'Codex',
            worktree: 'main',
            cwd: '/w',
            running: false,
            invalidCwd: false,
            mtime: 0,
            backendId: 'codex' as const,
            host: 'local' as const
          }
        }
      }))
    })
    transcriptOnDisk = false

    s.restartActiveSession()
    await settle()
    await settle()

    expect(useStore.getState().notice).toEqual(notice)
    expect(useStore.getState().toast).toBeNull()
    expect(useStore.getState().tabs.map((t) => t.id)).toEqual(['kept3'])
  })

  it('is not closed as live elsewhere while ⇧⌘R resumes it, even when the new pty binds the session before the resume answers', async () => {
    const row = {
      id: 'sid-KEPT',
      title: 'Kept',
      worktree: 'main',
      cwd: '/w',
      running: false,
      invalidCwd: false,
      mtime: 0,
      backendId: 'claude' as const,
      host: 'local' as const
    }
    const s = useStore.getState()
    s.addTab({ id: 'kept2', kind: 'claude', title: 'Kept', cwd: '/w', alive: true })
    useStore.setState({
      tabs: useStore.getState().tabs.map((t) => ({
        ...t,
        alive: false,
        sessionId: 'sid-KEPT',
        ended: { note: 'killed (signal 9)', row, wsPath: '/w' }
      }))
    })
    const boundElsewhere = [session('pty-other', { sessionId: 'sid-KEPT' })]
    expect(keptTabsToClose({ ...useStore.getState(), sessions: boundElsewhere })).toHaveLength(1)

    createGate = gate()
    nextPty = { id: 'pty-new', cwd: '/w' }
    s.restartActiveSession()
    await settle()
    s.setSessions([session('pty-new', { sessionId: 'sid-KEPT' })])
    expect(keptTabsToClose(useStore.getState())).toEqual([])

    createGate.open()
    await settle()
    await settle()
    expect(useStore.getState().tabs.map((t) => [t.id, t.ended])).toEqual([['pty-new', undefined]])
    expect(killed).not.toContain('pty-new')
  })
})

describe('restartActiveSession: the transcript gate — a session never typed into has nothing to resume, so ⇧⌘R asks main before the kill', () => {
  it('refuses a session with no conversation on disk: nothing killed, nothing spawned, a toast', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'gate1',
      kind: 'claude',
      title: 'Claude',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('gate1', { sessionId: 'sid-EMPTY' })])
    transcriptOnDisk = false

    s.restartActiveSession()
    await settle()

    expect(probed).toEqual(['sid-EMPTY'])
    expect(killed).toEqual([])
    expect(created).toEqual([])
    const after = useStore.getState()
    expect(after.tabs.map((t) => t.id)).toEqual(['gate1'])
    expect(after.tabs[0].alive).toBe(true)
    expect(after.toast).toBe(CONFIRMED_COPY_NO_CONVERSATION_LIVE)
  })

  it('keeps the running session when no account of its agent can be used: nothing killed, nothing spawned, the reason in a toast, and the next press works once one can', async () => {
    const s = useStore.getState()
    s.addTab({ id: 'acct1', kind: 'codex', title: 'Codex', cwd: '/w', alive: true })
    s.setSessions([session('acct1', { backendId: 'codex', sessionId: 'codex:local:thread-acct' })])
    noAccount = NO_USABLE_ACCOUNT.codex
    nextPty = { id: 'acct2', cwd: '/w' }

    s.restartActiveSession()
    await settle()

    expect(killed).toEqual([])
    expect(created).toEqual([])
    const after = useStore.getState()
    expect(after.tabs).toMatchObject([{ id: 'acct1', alive: true }])
    expect(after.tabs[0].respawning).toBeUndefined()
    expect(after.toast).toBe(NO_USABLE_ACCOUNT.codex)

    noAccount = null
    useStore.getState().restartActiveSession()
    await settle()
    expect(created).toEqual([{ sessionId: 'codex:local:thread-acct', cwd: '/w' }])
  })

  it('has not killed anything while the probe is still in flight', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'gate2',
      kind: 'claude',
      title: 'Claude',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('gate2', { sessionId: 'sid-SLOW' })])
    probeGate = gate()

    s.restartActiveSession()
    await settle()

    expect(order).toEqual(['probe'])
    expect(killed).toEqual([])

    probeGate.open()
    await settle()
    expect(order).toEqual(['probe', 'kill', 'create'])
  })

  it('releases the restart lock on a refusal, so the next press works once there is a conversation', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'gate3',
      kind: 'claude',
      title: 'Claude',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('gate3', { sessionId: 'sid-LATER' })])
    transcriptOnDisk = false
    nextPty = { id: 'gate3b', cwd: '/w' }

    s.restartActiveSession()
    await settle()
    expect(created).toEqual([])

    transcriptOnDisk = true
    useStore.getState().restartActiveSession()
    await settle()

    expect(created).toEqual([{ sessionId: 'sid-LATER', cwd: '/w' }])
    expect(useStore.getState().tabs[0].id).toBe('gate3b')
  })

  it('swallows a second ⇧⌘R while the probe is still out, and probes only once', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'gate4',
      kind: 'claude',
      title: 'Claude',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('gate4', { sessionId: 'sid-TWICE' })])
    probeGate = gate()
    nextPty = { id: 'gate4b', cwd: '/w' }

    s.restartActiveSession()
    s.restartActiveSession()
    probeGate.open()
    await settle()

    expect(probed).toEqual(['sid-TWICE'])
    expect(created).toHaveLength(1)
    expect(killed).toEqual(['gate4'])
  })

  it('tells the exited-claude case apart on a tab that is still alive, though the liveness sweep keeps its entry', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'gate9',
      kind: 'claude',
      title: 'Claude',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('gate9', { sessionId: 'sid-EXITED' })])
    s.setSessions([session('gate9', { sessionId: 'sid-EXITED', alive: false })])
    transcriptOnDisk = false

    s.restartActiveSession()
    await settle()

    expect(probed).toEqual(['sid-EXITED'])
    expect(killed).toEqual([])
    expect(useStore.getState().toast).toBe(CONFIRMED_COPY_NO_CONVERSATION_DEAD)
  })

  it('never kills when the probe itself fails — and stays retryable', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'gate6',
      kind: 'claude',
      title: 'Claude',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('gate6', { sessionId: 'sid-IPCDOWN' })])
    probeFails = true
    nextPty = { id: 'gate6b', cwd: '/w' }

    s.restartActiveSession()
    await settle()

    expect(killed).toEqual([])
    expect(created).toEqual([])
    expect(useStore.getState().tabs[0].alive).toBe(true)
    expect(useStore.getState().toast).toBe(null)

    probeFails = false
    useStore.getState().restartActiveSession()
    await settle()
    expect(created).toHaveLength(1)
  })

  it('drops the restart when the tab is closed while the probe is out', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'gate7',
      kind: 'claude',
      title: 'Claude',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('gate7', { sessionId: 'sid-CLOSED' })])
    probeGate = gate()

    s.restartActiveSession()
    useStore.getState().removeTab('gate7')
    probeGate.open()
    await settle()

    expect(created).toEqual([])
    expect(killed).toEqual([])
    expect(useStore.getState().toast).toBe(null)
  })

  it('gates the tracker-fallback entry too', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'gate8',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('gate8', { sessionId: '' })])
    mainTrackerSessions = [session('gate8', { sessionId: 'sid-FRESH' })]
    transcriptOnDisk = false

    s.restartActiveSession()
    await settle()

    expect(probed).toEqual(['sid-FRESH'])
    expect(killed).toEqual([])
    expect(created).toEqual([])
    expect(useStore.getState().toast).toBe(CONFIRMED_COPY_NO_CONVERSATION_LIVE)
  })

  it('words the refusal dead when the live claude is a mid-bind session, not the anchored one', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'gate10',
      kind: 'claude',
      title: 'Claude',
      cwd: '/w',
      alive: true,
      sessionId: 'sid-OLD'
    })
    s.setSessions([session('gate10', { sessionId: '' })])
    transcriptOnDisk = false

    s.restartActiveSession()
    await settle()

    expect(probed).toEqual(['sid-OLD'])
    expect(killed).toEqual([])
    expect(useStore.getState().toast).toBe(CONFIRMED_COPY_NO_CONVERSATION_DEAD)
  })

  it('words the tracker-fallback refusal dead when the tracker entry is no longer alive', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'gate11',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })
    mainTrackerSessions = [session('gate11', { sessionId: 'sid-GONE', alive: false })]
    transcriptOnDisk = false

    s.restartActiveSession()
    await settle()

    expect(probed).toEqual(['sid-GONE'])
    expect(killed).toEqual([])
    expect(useStore.getState().toast).toBe(CONFIRMED_COPY_NO_CONVERSATION_DEAD)
  })

  it('refuses a session tab that has no conversation id at all yet — agy before its first prompt — with the same toast, and the next press works once it has one', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'gate12',
      kind: 'agy',
      title: 'Antigravity',
      cwd: '/w',
      alive: true
    })
    nextPty = { id: 'gate12b', cwd: '/w' }

    s.restartActiveSession()
    await settle()

    expect(probed).toEqual([])
    expect(killed).toEqual([])
    expect(created).toEqual([])
    expect(useStore.getState().toast).toBe(CONFIRMED_COPY_NO_CONVERSATION_LIVE)

    mainTrackerSessions = [session('gate12', { backendId: 'agy', sessionId: 'sid-AGY' })]
    useStore.getState().restartActiveSession()
    await settle()
    expect(created).toEqual([{ sessionId: 'sid-AGY', cwd: '/w' }])
  })

  it('words the no-id refusal dead when that session tab exits while the tracker is asked', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'gate13',
      kind: 'agy',
      title: 'Antigravity',
      cwd: '/w',
      alive: true
    })

    s.restartActiveSession()
    useStore.getState().setTabAlive('gate13', false)
    await settle()

    expect(killed).toEqual([])
    expect(useStore.getState().toast).toBe(CONFIRMED_COPY_NO_CONVERSATION_DEAD)
  })

  it('says nothing when the no-id tab is closed while the tracker is asked', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'gate14',
      kind: 'agy',
      title: 'Antigravity',
      cwd: '/w',
      alive: true
    })

    s.restartActiveSession()
    useStore.getState().removeTab('gate14')
    await settle()

    expect(useStore.getState().toast).toBe(null)
  })

  it('says nothing either when a tab with an id but no conversation is closed while the probe is out', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'gate15',
      kind: 'claude',
      title: 'Claude',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('gate15', { sessionId: 'sid-SHUT' })])
    transcriptOnDisk = false
    probeGate = gate()

    s.restartActiveSession()
    useStore.getState().removeTab('gate15')
    probeGate.open()
    await settle()

    expect(probed).toEqual(['sid-SHUT'])
    expect(useStore.getState().toast).toBe(null)
  })
})

describe('restartActiveSession: resume anchor', () => {
  it('keeps sessionId + cwd on the restarted tab so a later ⇧⌘R can resume it again', async () => {
    const s = useStore.getState()
    s.addTab({
      id: 'snap1',
      kind: 'shell',
      title: 'Terminal',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('snap1', { sessionId: 'sid-A', cwd: '/w/repo' })])
    nextPty = { id: 'snap2', cwd: '/w/repo' }

    s.restartActiveSession()
    await settle()
    useStore.setState({ sessions: [] })

    const after = useStore.getState()
    expect(after.tabs[0]).toMatchObject({
      kind: 'claude',
      cwd: '/w/repo',
      sessionId: 'sid-A'
    })
    expect(after.activeTabId).toBe('snap2')
  })

  it('passes CARRY_ON as firstPrompt only when restarting an unexpectedly ended tab with a transcript, never for a plain ended tab, live tab, or relaunch without a transcript', async () => {
    const s = useStore.getState()
    useStore.setState({
      workspaceRows: [{ workspace: { path: '/w' }, rows: [] }] as unknown as WorkspaceRows[]
    })
    s.addTab({
      id: 'crash-1',
      kind: 'claude',
      title: 'Crashed run',
      cwd: '/w',
      alive: true,
      launch: { kind: 'claude', cwd: '/w' }
    })
    s.setSessions([session('crash-1', { sessionId: 'sid-CRASH', title: 'Crashed run' })])
    expect(s.keepEndedTab('crash-1', 'exit 1', WHY)).toBe(true)
    nextPty = { id: 'crash-2', cwd: '/w' }

    useStore.getState().restartActiveSession()
    await settle()
    expect(created).toEqual([{ sessionId: 'sid-CRASH', cwd: '/w', firstPrompt: CARRY_ON }])

    created = []
    s.addTab({
      id: 'plain-ended-1',
      kind: 'claude',
      title: 'Normal end',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('plain-ended-1', { sessionId: 'sid-NORM', title: 'Normal end' })])
    expect(s.keepEndedTab('plain-ended-1', 'done')).toBe(true)
    nextPty = { id: 'plain-ended-2', cwd: '/w' }

    useStore.getState().restartActiveSession()
    await settle()
    expect(created).toEqual([{ sessionId: 'sid-NORM', cwd: '/w' }])

    created = []
    s.addTab({
      id: 'live-1',
      kind: 'claude',
      title: 'Running',
      cwd: '/w',
      alive: true
    })
    s.setSessions([session('live-1', { sessionId: 'sid-LIVE', title: 'Running' })])
    nextPty = { id: 'live-2', cwd: '/w' }

    useStore.getState().restartActiveSession()
    await settle()
    expect(created).toEqual([{ sessionId: 'sid-LIVE', cwd: '/w' }])

    created = []
    relaunched = []
    transcriptOnDisk = false
    s.addTab({
      id: 'notrans-1',
      kind: 'claude',
      title: 'Died early',
      cwd: '/w',
      alive: true,
      launch: { kind: 'claude', cwd: '/w' }
    })
    s.setSessions([session('notrans-1', { sessionId: 'sid-EARLY', title: 'Died early' })])
    expect(s.keepEndedTab('notrans-1', 'exit 1', WHY)).toBe(true)
    nextPty = { id: 'notrans-2', cwd: '/w' }

    useStore.getState().restartActiveSession()
    await settle()
    expect(created).toEqual([])
    expect(relaunched).toEqual([{ kind: 'claude', cwd: '/w' }])
  })
})

describe('the ⇧⌘R line on the last screen of a stopped tab', () => {
  const launch: CreateTabOptions = { kind: 'codex', cwd: '/w' }
  const sessionId = 'codex:local:thread-stopped'

  it.each([
    { tab: 'with a conversation', sessionId, onDisk: true, starts: true },
    {
      tab: 'with a conversation, its agent switched off',
      sessionId,
      onDisk: true,
      launch,
      agentOff: true,
      starts: true
    },
    {
      tab: 'with a conversation, no usable account',
      sessionId,
      onDisk: true,
      launch,
      signedOut: true,
      starts: false
    },
    { tab: 'with no conversation', sessionId, launch, starts: true },
    {
      tab: 'with no conversation, its agent switched off',
      sessionId,
      launch,
      agentOff: true,
      starts: false
    },
    {
      tab: 'with no conversation, no usable account',
      sessionId,
      launch,
      signedOut: true,
      starts: false
    },
    { tab: 'with no conversation, no launch to repeat', sessionId, starts: false },
    { tab: 'that never had a session', launch, starts: true },
    {
      tab: 'that never had a session, its agent switched off',
      launch,
      agentOff: true,
      starts: false
    },
    {
      tab: 'that never had a session, no usable account',
      launch,
      signedOut: true,
      starts: false
    }
  ])(
    'a tab $tab: promises a start ($starts) exactly when ⇧⌘R makes one',
    async ({ tab, sessionId, onDisk, launch, agentOff, signedOut, starts }) => {
      const id = `stopped ${tab}`
      const s = useStore.getState()
      const { sessionMethods } = DEFAULT_SETTINGS
      useStore.setState({
        workspaceRows: [{ workspace: { path: '/w' }, rows: [] }] as unknown as WorkspaceRows[],
        settings: {
          ...DEFAULT_SETTINGS,
          sessionMethods: {
            ...sessionMethods,
            enabled: { ...sessionMethods.enabled, codex: !agentOff }
          }
        }
      })
      s.addTab({ id, kind: 'codex', title: 'Codex', cwd: '/w', alive: true, launch })
      if (sessionId) s.setSessions([session(id, { backendId: 'codex', sessionId })])
      expect(s.keepEndedTab(id, 'exited (code 1)', WHY)).toBe(true)
      s.setSessions([])
      transcriptOnDisk = !!onDisk
      if (signedOut) {
        noAccount = NO_USABLE_ACCOUNT.codex
        accounts = accounts.map((a) => (a.name === 'codex' ? { ...a, status: 'expired' } : a))
      }
      const refused = agentOff ? turnedOffLine('codex') : noAccount
      if (refused) relaunchAnswers = () => Promise.reject(new Error(refused))

      expect(await endedTabCanStartAgain(id)).toBe(starts)

      s.restartActiveSession()
      await settle()
      await settle()
      expect(useStore.getState().tabs).toMatchObject([
        starts ? { id: 'pty-new', alive: true } : { id, alive: false }
      ])
    }
  )
})

// ADR-0069
describe('after the owner answered the question about a project’s own settings', () => {
  const NEXT_START = expect.stringMatching(/next time this session starts/)
  const LAUNCH = { kind: 'codex' as const, cwd: '/w' }

  const askOn = (tabId: string, startsAgainAfterANoToo = false): ProjectSettingsAskView => ({
    id: 'ask',
    tabId,
    agent: 'codex',
    project: 'w',
    projectKey: '/w',
    usesThem: false,
    settings: [],
    offWithoutThem: '',
    startsAgainAfterANoToo
  })

  function codexTab(
    id: string,
    {
      launch = LAUNCH,
      bound = {},
      jobId
    }: { launch?: CreateTabOptions; bound?: Partial<SessionInfo> | null; jobId?: string } = {}
  ): void {
    const s = useStore.getState()
    s.addTab({ id, kind: 'codex', title: 'Codex', cwd: '/w', alive: true, launch, jobId })
    if (bound) s.setSessions([session(id, { backendId: 'codex', status: 'waiting', ...bound })])
  }

  it('a yes starts the idle session on screen again in its tab, and so does a no only where Codex has to start again to go by the owner’s own limits', async () => {
    codexTab('ps-1')
    startAgainWithTheAnswer(askOn('ps-1'), false)
    await settle()
    expect(created).toEqual([])
    expect(useStore.getState().toast).toBeNull()

    nextPty = { id: 'ps-2', cwd: '/w' }
    startAgainWithTheAnswer(askOn('ps-1', true), false)
    await settle()
    expect(created).toEqual([{ sessionId: 'sid-ps-1', cwd: '/w' }])

    codexTab('ps-3')
    nextPty = { id: 'ps-4', cwd: '/w' }
    startAgainWithTheAnswer(askOn('ps-3'), true)
    await settle()
    expect(created[1]).toEqual({ sessionId: 'sid-ps-3', cwd: '/w' })
    expect(useStore.getState().toast).toBeNull()
  })

  it('a yes in a tab where nothing was said yet starts it afresh the way it was started', async () => {
    transcriptOnDisk = false
    codexTab('ps-5')
    nextPty = { id: 'ps-6', cwd: '/w' }
    startAgainWithTheAnswer(askOn('ps-5'), true)
    await settle()
    expect(killed).toEqual(['ps-5'])
    expect(relaunched).toEqual([LAUNCH])
    expect(useStore.getState().tabs).toMatchObject([{ id: 'ps-6', alive: true }])
  })

  it.each([
    ['works on a turn', () => codexTab('ps-b1', { bound: { status: 'working' } })],
    [
      'has a command running in the background',
      () =>
        codexTab('ps-b2', {
          bound: { background: [{ kind: 'shell' }] as unknown as SessionInfo['background'] }
        })
    ],
    [
      'is about to send its first prompt',
      () => codexTab('ps-b3', { launch: { ...LAUNCH, firstPrompt: 'Fix it' }, bound: null })
    ],
    [
      'had its first prompt answered and was then typed /new, so starting it afresh would send that prompt a second time',
      () => {
        transcriptOnDisk = false
        codexTab('ps-b4', { launch: { ...LAUNCH, firstPrompt: 'Fix it' } })
      }
    ],
    ['is a scheduled task’s run', () => codexTab('ps-b5', { jobId: 'job' })],
    [
      'is not the one on screen',
      () => {
        codexTab('ps-b6')
        useStore
          .getState()
          .addTab({ id: 'front', kind: 'shell', title: 'T', cwd: '/w', alive: true })
        useStore.getState().setActive('front')
      }
    ]
  ])(
    'a yes in a tab that %s is not started again, and the owner is told the settings count from its next start',
    async (_, opens) => {
      opens()
      const [{ id }] = useStore.getState().tabs
      startAgainWithTheAnswer(askOn(id), true)
      await settle()
      expect(killed).toEqual([])
      expect(created).toEqual([])
      expect(relaunched).toEqual([])
      expect(useStore.getState().toast).toEqual(NEXT_START)
    }
  )

  it.each([
    ['is refused', () => Promise.resolve({ ok: false, code: 'invalid-args' })],
    [
      'is refused for its model',
      () => Promise.resolve({ ok: false, code: 'model', notice: { text: 'x' } })
    ],
    ['fails', () => Promise.reject(new Error('spawn failed'))]
  ])(
    'when the start after a yes %s, the tab reads as ended, not as running',
    async (_, answers) => {
      transcriptOnDisk = false
      relaunchAnswers = answers
      const id = `ps-f-${_.length}`
      codexTab(id)
      startAgainWithTheAnswer(askOn(id), true)
      await settle()
      expect(relaunched).toEqual([LAUNCH])
      expect(useStore.getState().tabs).toMatchObject([{ id, alive: false }])
      expect(useStore.getState().tabs[0].respawning).toBeUndefined()
    }
  )
})
