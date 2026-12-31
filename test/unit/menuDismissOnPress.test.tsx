// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { useState } from 'react'
import { render, cleanup, fireEvent, screen, act } from '@testing-library/react'
import type { SessionInfo, WorkspaceRows } from '../../src/shared/types'
import type { LaunchMenu } from '../../src/shared/sessionBackend'
import { useDismissOnOutside } from '../../src/renderer/src/components/menuPlace'
import { TopbarUsage } from '../../src/renderer/src/components/TopbarUsage'
import { WorkspaceSidebar } from '../../src/renderer/src/components/WorkspaceSidebar'
import { WorldClock } from '../../src/renderer/src/components/WorldClock'
import { useStore } from '../../src/renderer/src/store'
import { meta } from './helpers/accounts'

const neverAnswers = Object.assign(() => {}, {
  then: () => neverAnswers,
  catch: () => neverAnswers,
  finally: () => neverAnswers
})

function api(path: string): unknown {
  return new Proxy(function () {}, {
    get: (_t, k) => (k === 'then' ? undefined : api(`${path}.${String(k)}`)),
    apply: () =>
      path === '.accounts.list' ? Promise.resolve([meta({ name: 'work' })]) : neverAnswers
  })
}
Object.assign(window, { api: api('') })

globalThis.ResizeObserver = class {
  observe(): void {}
  disconnect(): void {}
  unobserve(): void {}
}

afterEach(cleanup)

function Page() {
  const [open, setOpen] = useState<true | null>(true)
  useDismissOnOutside(!!open, setOpen, 'sort')
  return (
    <>
      <button data-menu="sort" onClick={() => setOpen(open ? null : true)}>
        Sort
      </button>
      {open && (
        <div role="menu" aria-label="Sort menu" data-menu="sort">
          <div className="mi">Newest</div>
        </div>
      )}
      <button data-menu="sort" disabled>
        More
      </button>
      <button
        aria-expanded
        data-menu="usage"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        Usage
      </button>
      <div>Row</div>
    </>
  )
}

const menuShown = (): boolean => screen.queryByRole('menu', { name: 'Sort menu' }) !== null

describe('a menu kept by useDismissOnOutside closes on any press outside it, before any click', () => {
  it('a right press on another row closes it', () => {
    render(<Page />)
    fireEvent.pointerDown(screen.getByText('Row'), { button: 2 })
    expect(menuShown()).toBe(false)
  })

  it('a right press on its own trigger, which sends no click, closes it', () => {
    render(<Page />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Sort' }), { button: 2 })
    expect(menuShown()).toBe(false)
  })

  it('a press on another pop-up’s trigger, which stops its own press and click, closes it', () => {
    render(<Page />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Usage' }))
    expect(menuShown()).toBe(false)
  })

  it('a press on its own trigger while disabled, which gets no click, closes it', () => {
    render(<Page />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'More' }))
    expect(menuShown()).toBe(false)
  })

  it('a click with no press before it, as Enter on a button sends, still closes it', () => {
    render(<Page />)
    fireEvent.click(screen.getByText('Row'))
    expect(menuShown()).toBe(false)
  })

  it('a press inside the menu, left or right, or a left press on the trigger that opened it, leaves it to their own click', () => {
    render(<Page />)
    fireEvent.pointerDown(screen.getByText('Newest'))
    expect(menuShown()).toBe(true)
    fireEvent.pointerDown(screen.getByText('Newest'), { button: 2 })
    expect(menuShown()).toBe(true)
    const trigger = screen.getByRole('button', { name: 'Sort' })
    fireEvent.pointerDown(trigger)
    expect(menuShown()).toBe(true)
    fireEvent.click(trigger)
    expect(menuShown()).toBe(false)
  })
})

const claudeAlone: LaunchMenu = {
  listed: ['claude'],
  named: null,
  sole: 'claude',
  unavailable: []
}

const behindItsOrigin: WorkspaceRows = {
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
      fetchedAt: 0,
      lastAttemptAt: 0
    }
  },
  rows: []
}

const busyInTheRepo = {
  tabId: 'pty-busy',
  alive: true,
  treeRoot: '/repo',
  status: 'working'
} as SessionInfo

async function openTimeZones(): Promise<HTMLElement> {
  render(<WorldClock />)
  const plus = screen.getByRole('button', { name: 'Add time zone' })
  fireEvent.click(plus)
  return plus
}

async function openAccountUsage(): Promise<HTMLElement> {
  render(<TopbarUsage />)
  const capsule = await screen.findByRole('button')
  fireEvent.click(capsule)
  return capsule
}

async function openFreshness(sessions: SessionInfo[] = []): Promise<HTMLElement> {
  useStore.setState({ workspaceRows: [behindItsOrigin], sessions, tabs: [], attention: [] })
  render(
    <WorkspaceSidebar
      onNewSession={() => {}}
      launchable={{ local: claudeAlone, ssh: claudeAlone }}
      onNewWorktreeSession={() => {}}
      onRestoreSession={() => {}}
      onSessionDefaults={() => {}}
      onProjectSettings={() => {}}
      onWorkspaceConnectors={() => {}}
    />
  )
  const behindBadge = screen.getByRole('button', { name: /^main is 3 commits behind/ })
  fireEvent.click(behindBadge)
  return behindBadge
}

const FRESHNESS_HEADING = 'main · origin/main'

describe.each([
  ['the “Add time zone” pop-up', openTimeZones, /^Add time zone ·/],
  ['the account usage pop-up', openAccountUsage, 'Account usage'],
  ['the workspace freshness pop-up', () => openFreshness(), FRESHNESS_HEADING]
])('%s', (_name, open, heading) => {
  it('closes on a right press elsewhere, which sends no click', async () => {
    await open()
    screen.getByText(heading)
    fireEvent.pointerDown(document.body, { button: 2 })
    expect(screen.queryByText(heading)).toBeNull()
  })

  it('stays through a press inside it, left or right, and a left press on what opened it, but a right press there closes it', async () => {
    const trigger = await open()
    fireEvent.pointerDown(screen.getByText(heading))
    expect(screen.queryByText(heading)).not.toBeNull()
    fireEvent.pointerDown(screen.getByText(heading), { button: 2 })
    expect(screen.queryByText(heading)).not.toBeNull()
    fireEvent.pointerDown(trigger)
    expect(screen.queryByText(heading)).not.toBeNull()
    fireEvent.pointerDown(trigger, { button: 2 })
    expect(screen.queryByText(heading)).toBeNull()
  })
})

it('the “Add time zone” pop-up opens from its + with the cursor in its search box, and a second press of + closes it', async () => {
  const plus = await openTimeZones()
  const search = screen.getByPlaceholderText('Search city or time zone…')
  expect(document.activeElement).toBe(search)
  fireEvent.pointerDown(plus)
  fireEvent.click(plus)
  expect(search.isConnected).toBe(false)
})

describe('the workspace freshness pop-up around a pull', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const pressPull = (): void => {
    fireEvent.click(screen.getByRole('button', { name: /^Pull · fast-forward/ }))
  }

  it('stays through a press elsewhere and Esc while the pull runs', async () => {
    await openFreshness()
    pressPull()
    screen.getByRole('button', { name: 'Pulling…' })
    fireEvent.pointerDown(document.body, { button: 2 })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('button', { name: 'Pulling…' })).not.toBeNull()
  })

  it('is back after Esc closes the “Pull into main?” question', async () => {
    await openFreshness([busyInTheRepo])
    pressPull()
    screen.getByText('Pull into main?')
    expect(screen.queryByText(FRESHNESS_HEADING)).toBeNull()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(screen.queryByText('Pull into main?')).toBeNull()
    expect(screen.queryByText(FRESHNESS_HEADING)).not.toBeNull()
  })

  it('is back to say why when the question closes by itself, and a press still meant for the question does not close it, while one a second later does', async () => {
    await openFreshness([busyInTheRepo])
    pressPull()
    screen.getByText('Pull into main?')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { workspace } = behindItsOrigin
    const foundDirty = {
      ...behindItsOrigin,
      workspace: { ...workspace, freshness: { ...workspace.freshness!, dirty: true } }
    }
    act(() => useStore.setState({ workspaceRows: [foundDirty] }))
    expect(screen.queryByText('Pull into main?')).toBeNull()
    const why = /^Koloft only pulls into a clean tree/
    screen.getByText(why)

    fireEvent.pointerDown(document.body)
    expect(screen.queryByText(why)).not.toBeNull()
    fireEvent.click(document.body)
    expect(screen.queryByText(why)).not.toBeNull()

    act(() => vi.advanceTimersByTime(1000))
    fireEvent.pointerDown(document.body)
    expect(screen.queryByText(why)).toBeNull()
  })
})
