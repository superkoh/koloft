// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, beforeEach, vi, type Mock } from 'vitest'
import type { JSX } from 'react'
import type {
  BackendId,
  SessionInfo,
  WorkspaceFreshness,
  WorkspacePullResult,
  WorkspaceRows,
  WorktreeInfo
} from '../../src/shared/types'
import { DEFAULT_SETTINGS } from '../../src/shared/settingsOps'
import { BACKEND_LABEL, SESSION_BACKENDS } from '../../src/shared/sessionBackend'

vi.mock('../../src/renderer/src/components/SessionBackendIcon', () => ({
  SessionBackendIcon: ({ backend }: { backend: BackendId }) => <i data-backend={backend} />
}))

const { lagReactTasks, stopLaggingReactTasks, expectReactTasksLagged } =
  await import('./helpers/reactTaskLag')
const { render, cleanup, fireEvent, screen, waitFor, act } = await import('@testing-library/react')
const { useStore, NoticeShown } = await import('../../src/renderer/src/store')
const { SessionLaunchButtons, useSessionLaunch } =
  await import('../../src/renderer/src/components/SessionLaunchButtons')
const { WorkspacePicker } = await import('../../src/renderer/src/components/WorkspacePicker')
const { WorktreeSessionDialog } =
  await import('../../src/renderer/src/components/WorktreeSessionDialog')
const { FreshnessPopover } = await import('../../src/renderer/src/components/FreshnessPopover')
const { NewProjectDialog } = await import('../../src/renderer/src/components/NewProjectDialog')

let answerPull: (r: WorkspacePullResult) => void = () => {}
let answerCreate: (r: { ok: false; reason: string }) => void = () => {}
let creates = 0
let pulls: { path: string; head: string }[] = []

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {}
  Object.assign(window, {
    api: {
      home: '/home',
      sessions: {
        backends: async () => SESSION_BACKENDS.map((id) => ({ id, available: true })),
        onToolsChanged: () => () => {},
        worktrees: async () => []
      },
      skipAsks: { mayStart: () => Promise.resolve(true) },
      workspace: {
        pull: (path: string, { head }: { head: string }) => {
          pulls.push({ path, head })
          return new Promise<WorkspacePullResult>((resolve) => (answerPull = resolve))
        },
        createProject: () => {
          creates++
          return new Promise((resolve) => (answerCreate = resolve))
        }
      },
      github: { openItems: async () => ({ state: 'failed' }) }
    }
  })
})

afterEach(() => {
  stopLaggingReactTasks()
  cleanup()
  pulls = []
  useStore.setState((s) => ({
    sessions: [],
    settings: {
      ...s.settings,
      sessionMethods: DEFAULT_SETTINGS.sessionMethods,
      gitAutoFetch: DEFAULT_SETTINGS.gitAutoFetch,
      newProjectFolders: DEFAULT_SETTINGS.newProjectFolders
    }
  }))
})

const neverStarts = (): Promise<void> => new Promise(() => {})

function Dialog() {
  const launch = useSessionLaunch('local', neverStarts, () => {})
  return (
    <SessionLaunchButtons
      choice={launch.choice()}
      open
      onOpen={() => {}}
      busy={launch.starting}
      disabled={launch.starting}
      label={() => (launch.starting ? 'Starting…' : 'Create')}
      onStart={(backend) => void launch.launch({ cwd: '/repo' }, backend)}
    />
  )
}

describe('SessionLaunchButtons while a session starts', () => {
  it.each(SESSION_BACKENDS)(
    'Starting… shows the icon of %s, picked from the arrow, not the default agent’s',
    async (picked) => {
      const other: BackendId = picked === 'claude' ? 'codex' : 'claude'
      useStore.setState((s) => ({
        settings: {
          ...s.settings,
          sessionMethods: { ...DEFAULT_SETTINGS.sessionMethods, defaultBackend: other }
        }
      }))
      render(<Dialog />)
      fireEvent.click(
        await screen.findByRole('option', { name: new RegExp(BACKEND_LABEL[picked]) })
      )
      const start = await screen.findByRole('button', { name: /Starting…/ })
      expect(start.querySelector('[data-backend]')?.getAttribute('data-backend')).toBe(picked)
    }
  )
})

describe('a new-session dialog whose start is refused for its model', () => {
  function Refused({ thrown, closed }: { thrown: Error; closed: () => void }) {
    const launch = useSessionLaunch(
      'local',
      async () => {
        throw thrown
      },
      closed
    )
    return (
      <>
        <button onClick={() => void launch.launch({ cwd: '/repo' }, 'codex')}>Create</button>
        <p role="status">{launch.error}</p>
      </>
    )
  }

  it('closes, leaving the notice to say why, and shows no error of its own', async () => {
    const closed = vi.fn()
    render(<Refused thrown={new NoticeShown('No Codex account has Sol')} closed={closed} />)
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(closed).toHaveBeenCalledOnce())
    expect(screen.getByRole('status').textContent).toBe('')
  })

  it('stays open with the error when the start fails any other way', async () => {
    const closed = vi.fn()
    render(<Refused thrown={new Error('Codex is not installed')} closed={closed} />)
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(screen.getByRole('status').textContent).not.toBe(''))
    expect(closed).not.toHaveBeenCalled()
  })
})

const behind: WorkspaceRows = {
  workspace: {
    path: '/repo',
    missing: false,
    isGit: true,
    hasHistory: false,
    freshness: {
      state: 'ok',
      behind: 3,
      ahead: 0,
      branch: 'main',
      head: 'a'.repeat(40),
      defRef: 'origin/main',
      onDefault: true,
      dirty: false,
      linked: false,
      hasSubmodules: false,
      fetchedAt: Date.now(),
      lastAttemptAt: Date.now()
    }
  },
  rows: []
}

const pullDialogs: [string, (started: BackendId[]) => JSX.Element, () => void][] = [
  [
    'C10 ⌘N picker',
    (started) => (
      <WorkspacePicker
        mode="main"
        rows={[behind]}
        lastWsPath={null}
        pinned={behind}
        onClose={() => {}}
        onConfirm={async (_ws, backend) => void started.push(backend)}
        launchLock={{ current: false }}
      />
    ),
    () => {}
  ],
  [
    'C8 New Worktree Session',
    (started) => (
      <WorktreeSessionDialog
        ws={behind}
        launchLock={{ current: false }}
        onClose={() => {}}
        onStart={async (_opts, backend) => void started.push(backend)}
      />
    ),
    () => {
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'feat' } })
    }
  ]
]

const dropFocusFromADisabledFieldAsChromiumDoes = (): void => {
  const at = document.activeElement
  if (!(at instanceof HTMLInputElement || at instanceof HTMLButtonElement) || !at.disabled) return
  at.disabled = false
  at.blur()
  at.disabled = true
}

describe('SessionLaunchButtons while a behind workspace pulls before a start', () => {
  it.each(pullDialogs)(
    '%s: Pulling… shows the icon of the agent picked from the arrow, and a failed pull leaves Enter on the default agent, even pressed while React’s effects still lag the screen',
    async (_name, dialog, prepare) => {
      useStore.setState((s) => ({ settings: { ...s.settings, gitAutoFetch: false } }))
      const started: BackendId[] = []
      render(dialog(started))
      prepare()
      const pickAgent = await waitFor(() => {
        const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Pick an agent' })
        expect(button.disabled).toBe(false)
        return button
      })
      fireEvent.click(pickAgent)
      fireEvent.click(await screen.findByRole('option', { name: new RegExp(BACKEND_LABEL.codex) }))
      const lead = (): string | null | undefined =>
        document.querySelector('button[data-default] [data-backend]')?.getAttribute('data-backend')
      await screen.findAllByText(/Pulling origin\/main…/)
      expect(lead()).toBe('codex')
      dropFocusFromADisabledFieldAsChromiumDoes()

      lagReactTasks()
      act(() => answerPull({ ok: false, reason: 'not a fast-forward' }))
      await screen.findAllByText(/Pull failed/)
      expectReactTasksLagged()
      expect(lead()).toBe('claude')
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Enter' })
      await waitFor(() => expect(started).toEqual(['claude']))
    }
  )
})

const MACHINE_WS = 'ssh://box/srv/repo'

const onMachine = (
  connected: boolean,
  freshness: Partial<WorkspaceFreshness> = {}
): WorkspaceRows => ({
  ...behind,
  workspace: {
    ...behind.workspace,
    path: MACHINE_WS,
    remote: { host: 'box', path: '/srv/repo', connected },
    freshness: { ...behind.workspace.freshness!, ...freshness }
  }
})

const machineWsIn = (rows: WorkspaceRows[]): WorkspaceRows =>
  rows.find((r) => r.workspace.path === MACHINE_WS)!

const launchLock = { current: false }
const nothing = (): void => {}

type PlaceThatPulls = [
  string,
  (rows: WorkspaceRows[], started: () => void, closed: () => void) => JSX.Element
]

const dialogsThatPull: PlaceThatPulls[] = [
  [
    'C10 New Session picker',
    (rows, started, closed) => (
      <WorkspacePicker
        mode="main"
        rows={rows}
        lastWsPath={null}
        onClose={closed}
        onConfirm={async () => started()}
        launchLock={launchLock}
      />
    )
  ],
  [
    'C8 New Worktree Session',
    (rows, started, closed) => (
      <WorktreeSessionDialog
        ws={machineWsIn(rows)}
        launchLock={launchLock}
        onClose={closed}
        onStart={async () => started()}
      />
    )
  ]
]

const placesThatPull: PlaceThatPulls[] = [
  ...dialogsThatPull,
  [
    'the git panel of a workspace row',
    (rows) => (
      <FreshnessPopover
        ws={machineWsIn(rows).workspace}
        f={machineWsIn(rows).workspace.freshness}
        left={0}
        top={0}
        onClose={nothing}
        onBusy={nothing}
        onMouseEnter={nothing}
        onMouseLeave={nothing}
      />
    )
  ]
]

const enabledPullButtons = (): HTMLButtonElement[] =>
  screen
    .queryAllByRole<HTMLButtonElement>('button', { name: /^Pull/ })
    .filter((button) => !button.disabled)

const askWhileASessionIsBusy = async (
  place: PlaceThatPulls[1]
): Promise<{ started: Mock; closed: Mock; show: (rows: WorkspaceRows[]) => void }> => {
  useStore.setState((s) => ({
    settings: { ...s.settings, gitAutoFetch: false },
    sessions: [
      { tabId: 'pty-busy', alive: true, treeRoot: MACHINE_WS, status: 'working' } as SessionInfo
    ]
  }))
  const started = vi.fn()
  const closed = vi.fn()
  const { rerender } = render(place([onMachine(true)], started, closed))
  const name = screen.queryByRole('textbox')
  if (name) fireEvent.change(name, { target: { value: 'feat' } })
  await waitFor(() => expect(enabledPullButtons()).toHaveLength(1))
  fireEvent.click(enabledPullButtons()[0])
  screen.getByText('Pull into main?')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  return { started, closed, show: (rows) => rerender(place(rows, started, closed)) }
}

const letNoTimerReachTheNextTest = (): void => {
  vi.runOnlyPendingTimers()
  vi.useRealTimers()
}

const pressKey = (key: string) => (): void => {
  fireEvent.keyDown(document.activeElement ?? document.body, { key })
}
const clickOn = (selector: string) => (): void => {
  fireEvent.click(document.querySelector(selector)!)
}

interface WhatThePressDid {
  started: number
  closed: number
  typedName: string | undefined
}

const startsASession = (): Partial<WhatThePressDid> => ({ started: 1 })
const closesTheDialog = (): Partial<WhatThePressDid> => ({ closed: 1 })
const clearsTheTypedNameElseCloses = (typedName?: string): Partial<WhatThePressDid> =>
  typedName ? { typedName: '' } : { closed: 1 }

describe.each(dialogsThatPull)(
  '%s just after its pull question closed by itself',
  (_name, dialog) => {
    beforeEach(() => {
      vi.spyOn(window.api.sessions, 'worktrees').mockResolvedValue([
        { name: 'listed', dir: '/srv/repo/.claude/worktrees/listed' }
      ])
    })
    afterEach(() => {
      letNoTimerReachTheNextTest()
      vi.mocked(window.api.sessions.worktrees).mockRestore()
    })

    it.each([
      ['Enter', pressKey('Enter'), startsASession],
      ['a click on a row', clickOn('.cb-row'), startsASession],
      ['a click on the start button', clickOn('button[data-default]'), startsASession],
      ['a click on the backdrop', clickOn('.modal-backdrop'), closesTheDialog],
      ['Escape', pressKey('Escape'), clearsTheTypedNameElseCloses]
    ])(
      '%s still meant for the question does nothing, and works as usual a second later',
      async (_press, press, asUsual) => {
        const { started, closed, show } = await askWhileASessionIsBusy(dialog)
        const did = (): WhatThePressDid => ({
          started: started.mock.calls.length,
          closed: closed.mock.calls.length,
          typedName: screen.queryByRole<HTMLInputElement>('textbox')?.value
        })
        show([onMachine(false)])
        const before = did()
        press()
        expect(did()).toEqual(before)

        act(() => vi.advanceTimersByTime(1000))
        press()
        expect(did()).toEqual({ ...before, ...asUsual(before.typedName) })
      }
    )
  }
)

describe.each(placesThatPull)('the “Pull into main?” question asked from %s', (_name, place) => {
  afterEach(letNoTimerReachTheNextTest)

  it.each([
    ['its machine disconnects', onMachine(false)],
    ['a sweep finds it up to date', onMachine(true, { behind: 0 })],
    ['a sweep finds it dirty', onMachine(true, { dirty: true })]
  ])(
    'closes by itself when %s, pulls and starts nothing, and what asked no longer offers a pull',
    async (_why, now) => {
      const { started, show } = await askWhileASessionIsBusy(place)
      show([now])
      expect(screen.queryByText('Pull into main?')).toBeNull()
      expect(screen.queryAllByRole('button').length).toBeGreaterThan(0)
      expect(enabledPullButtons()).toEqual([])
      expect(pulls).toEqual([])
      expect(started).not.toHaveBeenCalled()
    }
  )

  it('stays open while the pull still applies, and Pull anyway pulls that workspace as it is now, not the one that took its place in the list', async () => {
    const { show } = await askWhileASessionIsBusy(place)
    const upToDate: WorkspaceRows = {
      ...behind,
      workspace: { ...behind.workspace, freshness: { ...behind.workspace.freshness!, behind: 0 } }
    }
    const headNow = 'b'.repeat(40)
    show([upToDate, onMachine(true, { behind: 5, head: headNow })])
    fireEvent.click(screen.getByRole('button', { name: 'Pull anyway' }))
    expect(pulls).toEqual([{ path: MACHINE_WS, head: headNow }])
  })
})

describe('C8 New Worktree Session while its worktree list still loads', () => {
  it('Enter pressed before the list is in acts once it is, on that list: a name listed there opens that worktree', async () => {
    useStore.setState((s) => ({ settings: { ...s.settings, gitAutoFetch: false } }))
    const sessions = (
      window as unknown as { api: { sessions: { worktrees: () => Promise<WorktreeInfo[]> } } }
    ).api.sessions
    let answerList: (w: WorktreeInfo[]) => void = () => {}
    const list = vi
      .spyOn(sessions, 'worktrees')
      .mockImplementation(() => new Promise((resolve) => (answerList = resolve)))
    const upToDate: WorkspaceRows = {
      ...behind,
      workspace: { ...behind.workspace, freshness: { ...behind.workspace.freshness!, behind: 0 } }
    }
    const started: unknown[] = []
    render(
      <WorktreeSessionDialog
        ws={upToDate}
        launchLock={{ current: false }}
        onClose={() => {}}
        onStart={async (opts) => void started.push(opts)}
      />
    )
    await screen.findByRole('button', { name: 'Pick an agent' })
    const field = screen.getByRole('textbox')
    fireEvent.change(field, { target: { value: 'feat' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(started).toEqual([])

    act(() => answerList([{ name: 'feat', dir: '/repo/.claude/worktrees/feat' }]))
    await waitFor(() => expect(started).toEqual([{ cwd: '/repo/.claude/worktrees/feat' }]))
    list.mockRestore()
  })
})

describe('New Project after a start fails', () => {
  it('puts the cursor back in the field Enter was pressed in, so Enter tries again', async () => {
    useStore.setState((s) => ({
      settings: { ...s.settings, newProjectFolders: { local: '/projects' } }
    }))
    creates = 0
    render(
      <NewProjectDialog
        seed={{ prompt: '', pictures: [], title: '', machine: 'local', folder: 'demo', why: '' }}
        launchLock={{ current: false }}
        onClose={() => {}}
        onStart={async () => {}}
        onChangeWorkspace={() => {}}
      />
    )
    const folder = await screen.findByDisplayValue('demo')
    await waitFor(() => expect(document.activeElement).toBe(folder))
    await screen.findByRole('button', { name: 'Pick an agent' })
    const title = screen.getByRole('textbox', { name: 'Title' })
    title.focus()
    fireEvent.keyDown(title, { key: 'Enter' })
    await waitFor(() => expect(creates).toBe(1))
    dropFocusFromADisabledFieldAsChromiumDoes()
    expect(document.activeElement).toBe(document.body)

    lagReactTasks()
    act(() => answerCreate({ ok: false, reason: 'The folder already exists.' }))
    await screen.findByText(/already exists/)
    expectReactTasksLagged()
    expect(document.activeElement).toBe(title)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Enter' })
    await waitFor(() => expect(creates).toBe(2))
  })
})
