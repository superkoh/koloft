// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest'
import type { JSX } from 'react'
import type {
  BackendId,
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
const { NewProjectDialog } = await import('../../src/renderer/src/components/NewProjectDialog')

let answerPull: (r: WorkspacePullResult) => void = () => {}
let answerCreate: (r: { ok: false; reason: string }) => void = () => {}
let creates = 0

beforeAll(() => {
  Object.assign(window, {
    api: {
      home: '/home',
      sessions: {
        backends: async () => SESSION_BACKENDS.map((id) => ({ id, available: true })),
        onToolsChanged: () => () => {},
        worktrees: async () => []
      },
      workspace: {
        pull: () => new Promise<WorkspacePullResult>((resolve) => (answerPull = resolve)),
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
  useStore.setState((s) => ({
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
