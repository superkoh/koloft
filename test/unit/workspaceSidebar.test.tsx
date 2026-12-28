// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest'
import { render, cleanup, act, fireEvent } from '@testing-library/react'
import type {
  BackendId,
  MachineState,
  SessionInfo,
  SessionRow,
  WorkspaceRows
} from '../../src/shared/types'
import type { LaunchMenu } from '../../src/shared/sessionBackend'
import { NOTES_TAB, notesOwner } from '../../src/shared/cwdKey'

const drawn: Record<string, number> = {}

vi.mock('../../src/renderer/src/components/SessionBackendIcon', () => ({
  SessionBackendIcon: ({ backend }: { backend: BackendId }) => {
    drawn[backend] = (drawn[backend] ?? 0) + 1
    return null
  }
}))

vi.mock('../../src/plugins/butler/renderer/ButlerRow', () => ({
  ButlerRow: () => null,
  RenameButlerDialog: () => null
}))

const { useStore } = await import('../../src/renderer/src/store')
const { beginEdit, endEdit, isTabDirty, setText } =
  await import('../../src/renderer/src/editRegistry')
const { WorkspaceSidebar } = await import('../../src/renderer/src/components/WorkspaceSidebar')

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe(): void {}
    disconnect(): void {}
    unobserve(): void {}
  }
})

afterEach(cleanup)

const claudeAlone: LaunchMenu = {
  listed: ['claude'],
  named: null,
  sole: 'claude',
  unavailable: []
}
const onlyClaude = { local: claudeAlone, ssh: claudeAlone }

function row(id: string, backendId: BackendId, running: boolean): SessionRow {
  return {
    id,
    title: `title ${id}`,
    worktree: 'main',
    cwd: '/repo',
    running,
    invalidCwd: false,
    mtime: 0,
    backendId,
    host: 'local'
  }
}

const claudeOn = (status: SessionInfo['status']): SessionInfo =>
  ({
    tabId: 'pty-claude',
    sessionId: 'claude-row',
    title: 'title claude-row',
    cwd: '/repo',
    treeRoot: '/repo',
    alive: true,
    backendId: 'claude',
    host: 'local',
    status
  }) as SessionInfo

describe('WorkspaceSidebar (C2): a row redraws only when what it shows changes', () => {
  it('a Claude row turning from working to waiting redraws that row and leaves the Codex row beside it alone', () => {
    useStore.setState({
      workspaceRows: [
        {
          workspace: { path: '/repo', missing: false, isGit: false, hasHistory: false },
          rows: [row('claude-row', 'claude', true), row('codex-row', 'codex', false)]
        }
      ],
      sessions: [claudeOn('working')],
      tabs: [],
      attention: []
    })
    const { container } = render(
      <WorkspaceSidebar
        onNewSession={() => {}}
        launchable={onlyClaude}
        onNewWorktreeSession={() => {}}
        onRestoreSession={() => {}}
        onSessionDefaults={() => {}}
        onProjectSettings={() => {}}
        onWorkspaceConnectors={() => {}}
      />
    )
    const claudeRow = container.querySelector('[data-tab-id="pty-claude"]')!
    expect(claudeRow.classList.contains('st-working')).toBe(true)
    const before = { ...drawn }

    act(() => useStore.setState({ sessions: [claudeOn('waiting')] }))

    expect(claudeRow.classList.contains('st-waiting')).toBe(true)
    expect(drawn.claude).toBe(before.claude + 1)
    expect(drawn.codex).toBe(before.codex)
  })
})

describe('WorkspaceSidebar (C2): every row names its agent', () => {
  it('a workspace whose sessions are all one agent still draws that agent’s mark on each row, live or not', () => {
    useStore.setState({
      workspaceRows: [
        {
          workspace: { path: '/solo', missing: false, isGit: false, hasHistory: false },
          rows: [row('claude-row', 'claude', true), row('claude-old', 'claude', false)]
        }
      ],
      sessions: [claudeOn('working')],
      tabs: [],
      attention: []
    })
    const before = drawn.claude ?? 0
    render(
      <WorkspaceSidebar
        onNewSession={() => {}}
        launchable={onlyClaude}
        onNewWorktreeSession={() => {}}
        onRestoreSession={() => {}}
        onSessionDefaults={() => {}}
        onProjectSettings={() => {}}
        onWorkspaceConnectors={() => {}}
      />
    )
    expect((drawn.claude ?? 0) - before).toBe(2)
  })
})

const roomy: MachineState = { critical: false, slowed: [], memory: {} }

const workspace = (path: string, rows: SessionRow[]): WorkspaceRows => ({
  workspace: { path, missing: false, isGit: false, hasHistory: false },
  rows
})

function renderSidebar(): HTMLElement {
  return render(
    <WorkspaceSidebar
      onNewSession={() => {}}
      launchable={onlyClaude}
      onNewWorktreeSession={() => {}}
      onRestoreSession={() => {}}
      onSessionDefaults={() => {}}
      onProjectSettings={() => {}}
      onWorkspaceConnectors={() => {}}
    />
  ).container
}

const slowedMark = (container: HTMLElement, tabId: string): Element | undefined =>
  [...container.querySelectorAll(`[data-tab-id="${tabId}"] .ws-tab-parked`)].find(
    (el) => el.textContent === 'slowed'
  )

describe('WorkspaceSidebar (C2): sessions whose tools give way while memory is critical', () => {
  it('a slowed session’s row carries a "slowed" mark that says why, and loses it once the session is lifted', () => {
    useStore.setState({
      workspaceRows: [workspace('/repo', [row('claude-row', 'claude', true)])],
      sessions: [claudeOn('working')],
      tabs: [],
      attention: [],
      machine: { critical: true, slowed: ['pty-claude'], memory: {} }
    })
    const container = renderSidebar()

    expect(slowedMark(container, 'pty-claude')?.getAttribute('title')).toContain(
      'Memory is critical'
    )

    act(() => useStore.setState({ machine: { critical: true, slowed: [], memory: {} } }))

    expect(slowedMark(container, 'pty-claude')).toBeUndefined()
  })

  it('clicking a live session’s row tells Koloft the owner wants that session at full speed', () => {
    const free = vi.fn(async () => true)
    const staysOpenInATab = async (): Promise<boolean> => true
    Object.assign(window, {
      api: { ...window.api, machine: { free }, sessions: { staysOpenInATab } }
    })
    useStore.setState({
      workspaceRows: [workspace('/repo', [row('claude-row', 'claude', true)])],
      sessions: [claudeOn('working')],
      tabs: [],
      attention: [],
      machine: roomy
    })
    const container = renderSidebar()

    fireEvent.click(container.querySelector('[data-tab-id="pty-claude"]')!)
    expect(free).toHaveBeenCalledWith('pty-claude')
  })

  it("a live session's memory shows beside its branch only while memory is critical", () => {
    useStore.setState({
      workspaceRows: [workspace('/repo', [row('claude-row', 'claude', true)])],
      sessions: [claudeOn('working')],
      tabs: [],
      attention: [],
      machine: { ...roomy, memory: { 'pty-claude': 1.1 * 2 ** 30 } }
    })
    const container = renderSidebar()
    const sub = (): string =>
      container.querySelector('[data-tab-id="pty-claude"] .ws-tab-sub')!.textContent ?? ''

    expect(sub()).not.toContain('GB')

    act(() =>
      useStore.setState({
        machine: { ...roomy, critical: true, memory: { 'pty-claude': 1.1 * 2 ** 30 } }
      })
    )

    expect(sub()).toContain('≈1.1 GB')
  })
})

describe('WorkspaceSidebar (C2): the Session unreachable box', () => {
  const unreachableBox = (): Element | undefined =>
    [...document.querySelectorAll('.modal')].find((m) =>
      m.textContent?.includes('Session unreachable')
    )
  const openOnAnOrphan = (): void => {
    useStore.setState({
      workspaceRows: [workspace('/repo', [row('orphan', 'claude', true)])],
      sessions: [],
      tabs: [],
      attention: [],
      machine: roomy,
      toast: null,
      orphanConfirm: 'orphan'
    })
    renderSidebar()
    expect(unreachableBox()).toBeDefined()
  }

  it('closes by itself once the session has a live tab again, so Force Close cannot stop a working tab', () => {
    openOnAnOrphan()

    act(() =>
      useStore.setState({
        sessions: [{ ...claudeOn('working'), tabId: 'pty-back', sessionId: 'orphan' }],
        tabs: [{ id: 'pty-back', sessionId: 'orphan', alive: true } as never]
      })
    )

    expect(unreachableBox()).toBeUndefined()
  })

  it('adds no note of its own when a failed Force Close was already explained, and warns when it was not', async () => {
    for (const ownerToldWhy of [true, false]) {
      cleanup()
      const forceClose = vi.fn(async () => ({ ok: false, ownerToldWhy }))
      Object.assign(window, {
        api: { ...window.api, sessions: { ...window.api?.sessions, forceClose } }
      })
      openOnAnOrphan()

      await act(async () => {
        fireEvent.click(
          [...unreachableBox()!.querySelectorAll('button')].find(
            (b) => b.textContent === 'Force Close'
          )!
        )
      })

      expect(forceClose).toHaveBeenCalledWith('orphan')
      expect(useStore.getState().toast, `ownerToldWhy: ${ownerToldWhy}`).toBe(
        ownerToldWhy ? null : 'Could not force close — the session may be running outside Koloft.'
      )
    }
  })

  it('adds no note when the session stopped on its own while Force Close was on its way', async () => {
    const forceClose = vi.fn(async () => {
      useStore.setState({ workspaceRows: [workspace('/repo', [row('orphan', 'claude', false)])] })
      return { ok: false, ownerToldWhy: false }
    })
    Object.assign(window, {
      api: { ...window.api, sessions: { ...window.api?.sessions, forceClose } }
    })
    openOnAnOrphan()

    await act(async () => {
      fireEvent.click(
        [...unreachableBox()!.querySelectorAll('button')].find(
          (b) => b.textContent === 'Force Close'
        )!
      )
    })

    expect(forceClose).toHaveBeenCalledWith('orphan')
    expect(useStore.getState().toast).toBeNull()
  })
})

describe('WorkspaceSidebar (C2): stopping a background command from its row’s card', () => {
  it('the button turns to Stopping at once, and when the stop fails the card says why and offers it again', async () => {
    let answer: (why: string | null) => void = () => {}
    const stopBackground = vi.fn(() => new Promise<string | null>((resolve) => (answer = resolve)))
    Object.assign(window, {
      api: { ...window.api, sessions: { ...window.api?.sessions, stopBackground } }
    })
    useStore.setState({
      workspaceRows: [workspace('/repo', [row('claude-row', 'claude', true)])],
      sessions: [
        {
          ...claudeOn('waiting'),
          background: [
            { id: 'b1', kind: 'waiter', label: 'npm test', state: 'waiting', stoppable: true }
          ]
        }
      ],
      tabs: [],
      attention: [],
      machine: roomy
    })
    const container = renderSidebar()
    fireEvent.click(container.querySelector('[data-tab-id="pty-claude"] .ws-tab-parked')!)
    const button = (): HTMLButtonElement =>
      [...document.querySelectorAll<HTMLButtonElement>('.tbu-pop.parked .tbu-act')].find((b) =>
        b.textContent?.endsWith('npm test')
      )!

    fireEvent.click(button())
    expect(stopBackground).toHaveBeenCalledWith('pty-claude', 'b1')
    expect(button().textContent).toBe('Stopping npm test')
    expect(button().disabled).toBe(true)

    await act(async () => answer('That command did not stop when Koloft asked it to.'))
    expect(document.querySelector('.tbu-pop.parked')?.textContent).toContain(
      'That command did not stop when Koloft asked it to.'
    )
    expect(button().textContent).toBe('Stop npm test')
    expect(button().disabled).toBe(false)
  })
})

describe('WorkspaceSidebar (C2): a copy that runs in the background', () => {
  const copyRow = (over: Partial<SessionRow> = {}): SessionRow => ({
    ...row('claude-row', 'claude', false),
    parentId: 'window',
    inBackground: { status: 'approval', asks: 'Bash: npm test' },
    ...over
  })
  const shows = (copy: SessionRow, more: Partial<ReturnType<typeof useStore.getState>> = {}) => {
    useStore.setState({
      workspaceRows: [workspace('/repo', [row('window', 'claude', false), copy])],
      sessions: [],
      tabs: [],
      attention: [],
      machine: roomy,
      toast: null,
      ...more
    })
    const container = renderSidebar()
    return [...container.querySelectorAll('.ws-tab')].find((el) =>
      el.textContent?.includes('title claude-row')
    )!
  }
  const menuOf = (el: Element): HTMLElement[] => {
    fireEvent.contextMenu(el)
    return [...document.querySelectorAll<HTMLElement>('.menu .mi')]
  }
  const words = (items: HTMLElement[]): string[] =>
    items.map((i) => i.textContent!.replace('↩', ''))

  it('says that it runs in the background, whether it works, waits for a yes or rests, and what it asks, with no tab open', () => {
    for (const [status, asks] of [
      ['approval', 'Bash: npm test'],
      ['working', undefined],
      ['waiting', 'Waits for its first message']
    ] as const) {
      const el = shows(copyRow({ inBackground: { status, asks } }))
      expect(el.classList.contains(`st-${status}`), status).toBe(true)
      expect(el.textContent).toContain('main · in the background')
      if (asks) expect(el.textContent).toContain(asks)
      cleanup()
    }
    const stopped = shows(copyRow({ inBackground: undefined }))
    expect(stopped.textContent).not.toContain('in the background')
  })

  it('offers Open, or Close once a tab is open on it, and Stop, but not Remove from list; Remove from list is back once it is stopped', () => {
    const offers = (first: string): string[] => [
      first,
      'Reveal in Finder',
      'Copy session ID',
      'Stop'
    ]
    expect(words(menuOf(shows(copyRow())))).toEqual(offers('Open'))
    cleanup()
    const inATab = shows(copyRow({ running: true }), {
      sessions: [claudeOn('approval')],
      tabs: [{ id: 'pty-claude', sessionId: 'claude-row', alive: true } as never]
    })
    expect(words(menuOf(inATab))).toEqual(offers('Close'))
    cleanup()
    const stopped = words(menuOf(shows(copyRow({ inBackground: undefined }))))
    expect(stopped).toContain('Remove from list')
    expect(stopped).not.toContain('Stop')
  })

  it('is ended by Stop, and the owner is told why when it could not be', async () => {
    const stopInBackground = vi.fn(
      async (): Promise<string | null> => 'Koloft could not stop this session.'
    )
    Object.assign(window, {
      api: { ...window.api, sessions: { ...window.api?.sessions, stopInBackground } }
    })
    const press = async (): Promise<void> => {
      const stop = menuOf(shows(copyRow())).find((i) => i.textContent === 'Stop')!
      await act(async () => void fireEvent.click(stop))
      cleanup()
    }
    await press()
    expect(stopInBackground).toHaveBeenCalledExactlyOnceWith('claude-row')
    expect(useStore.getState().toast).toBe('Koloft could not stop this session.')
    stopInBackground.mockResolvedValue(null)
    await press()
    expect(useStore.getState().toast).toBeNull()
  })
})

describe('WorkspaceSidebar (C2): removing a workspace whose note holds unsaved text', () => {
  const WS = '/removed-with-a-note'
  const NOTE = notesOwner(WS)
  afterEach(() => {
    endEdit(NOTE, NOTES_TAB)
    useStore.setState({ unsavedPrompt: null, workspaceRows: [] })
  })

  const removeQuestion = (): Element | undefined =>
    [...document.querySelectorAll('.modal')].find((m) => m.textContent?.includes('will be closed'))

  async function askToRemove(runningThatNoRowShows: number, rows: SessionRow[] = []) {
    const remove = vi.fn(async () => ({
      running: runningThatNoRowShows,
      jobs: 0,
      removed: runningThatNoRowShows === 0
    }))
    const removeConfirmed = vi.fn(async () => {})
    const write = vi.fn(async () => ({ ok: true, mtimeMs: 2, size: 9 }))
    Object.assign(window, {
      api: { ...window.api, workspace: { remove, removeConfirmed }, edit: { write } }
    })
    useStore.setState({
      workspaceRows: [workspace(WS, rows)],
      sessions: [],
      tabs: [],
      attention: [],
      machine: roomy
    })
    beginEdit(NOTE, NOTES_TAB, {
      path: '/data/notes.md',
      text: 'old',
      eol: 'lf',
      stamp: { mtimeMs: 1, size: 3 },
      readOnly: null
    })
    setText(NOTE, NOTES_TAB, 'new words')
    const container = renderSidebar()
    fireEvent.contextMenu(container.querySelector('.ws-head')!)
    await act(async () => {
      fireEvent.click(
        [...document.querySelectorAll('.menu .mi')].find((i) =>
          i.textContent?.includes('Remove workspace')
        )!
      )
    })
    return { remove, removeConfirmed, prompt: useStore.getState().unsavedPrompt! }
  }

  const answerTheQuestion = (button: string): Promise<void> =>
    act(async () => {
      fireEvent.click(
        [...removeQuestion()!.querySelectorAll('button')].find((b) => b.textContent === button)!
      )
    })

  it('a session just starting, which no row shows, is asked about after Discard together with the text, which is still there: Cancel keeps both the workspace and the text, going on drops the text and removes', async () => {
    const { remove, removeConfirmed, prompt } = await askToRemove(1)
    expect(remove).not.toHaveBeenCalled()
    await act(async () => prompt.onDiscard!())
    expect(removeQuestion()?.textContent).toContain('1 running session will be closed')
    expect(removeQuestion()?.textContent).toContain('1 file has unsaved changes')
    expect(isTabDirty(NOTE, NOTES_TAB)).toBe(true)

    await answerTheQuestion('Cancel')
    expect(removeQuestion()).toBeUndefined()
    expect(isTabDirty(NOTE, NOTES_TAB)).toBe(true)
    expect(removeConfirmed).not.toHaveBeenCalled()

    await act(async () => prompt.onDiscard!())
    await answerTheQuestion('Discard & remove')
    expect(isTabDirty(NOTE, NOTES_TAB)).toBe(false)
    expect(removeConfirmed).toHaveBeenCalledWith(WS)
  })

  it('after Save, a session just starting, which no row shows, is asked about with no word of unsaved text, and closed only on that answer', async () => {
    const { removeConfirmed, prompt } = await askToRemove(1)
    await act(async () => prompt.onSave!())
    expect(removeQuestion()?.textContent).toContain('1 running session will be closed')
    expect(removeQuestion()?.textContent).not.toContain('unsaved')
    expect(removeConfirmed).not.toHaveBeenCalled()
    await answerTheQuestion('Close & remove')
    expect(removeConfirmed).toHaveBeenCalledWith(WS)
  })

  it('a copy that runs in the background with no tab open is asked about at once as a running session, together with the text', async () => {
    const { remove } = await askToRemove(0, [
      { ...row('copy-row', 'claude', false), inBackground: { status: 'waiting' } }
    ])
    expect(removeQuestion()?.textContent).toContain('1 running session will be closed')
    expect(removeQuestion()?.textContent).toContain('1 file has unsaved changes')
    expect(remove).not.toHaveBeenCalled()
  })

  it('with nothing running, Discard drops the text and the workspace goes at once, with no second question', async () => {
    const { remove, prompt } = await askToRemove(0)
    await act(async () => prompt.onDiscard!())
    expect(remove).toHaveBeenCalledWith(WS)
    expect(isTabDirty(NOTE, NOTES_TAB)).toBe(false)
    expect(removeQuestion()).toBeUndefined()
  })
})
