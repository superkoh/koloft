// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { WorkbenchPaneProps } from '../../src/renderer/src/components/WorkbenchPane'

const { lagReactTasks, stopLaggingReactTasks, expectReactTasksLagged } =
  await import('./helpers/reactTaskLag')

const drawn: Record<string, number> = {}
const guests: Record<string, { onLoading(loading: boolean): void }> = {}
const ranInPage: string[] = []
let pageFullscreen: (f: { guestId: number; on: boolean }) => void = () => {}
let permissionRefused: (r: {
  origin: string
  permission: string
  guestId: number
}) => void = () => {}
const guestIds = new Map<string, number>()
const guestIdOfUrl = (url: string): number => {
  if (!guestIds.has(url)) guestIds.set(url, guestIds.size + 1)
  return guestIds.get(url)!
}

function counting(name: string) {
  return () => {
    drawn[name] = (drawn[name] ?? 0) + 1
    return null
  }
}

vi.mock('../../src/renderer/src/components/TerminalView', async (orig) => ({
  ...(await orig<object>()),
  TerminalView: counting('terminal')
}))
vi.mock('../../src/renderer/src/components/ArtifactPane', async (orig) => ({
  ...(await orig<object>()),
  ArtifactPane: counting('file tab')
}))
vi.mock('../../src/renderer/src/components/ChangesView', async (orig) => ({
  ...(await orig<object>()),
  ChangesView: counting('file list')
}))
vi.mock('../../src/renderer/src/components/BrowserGuest', async (orig) => ({
  ...(await orig<object>()),
  BrowserGuest: (props: {
    url: string
    onElement(el: unknown): void
    onLoading(loading: boolean): void
  }) => {
    drawn[`page ${props.url}`] = (drawn[`page ${props.url}`] ?? 0) + 1
    guests[props.url] = props
    useEffect(() => {
      props.onElement({
        getWebContentsId: () => guestIdOfUrl(props.url),
        getURL: () => props.url,
        canGoBack: () => false,
        canGoForward: () => false,
        isLoading: () => false,
        loadURL: () => Promise.resolve(),
        executeJavaScript: (code: string) => {
          ranInPage.push(code)
          return Promise.resolve()
        },
        findInPage: () => 0,
        stopFindInPage: () => {},
        addEventListener: () => {},
        removeEventListener: () => {}
      })
    }, [])
    return null
  }
}))
const CHANGESET = {
  git: {},
  numstat: {},
  base: null,
  rootMissing: false,
  watchDead: false,
  firstReadFailed: false,
  reread: () => {}
}
vi.mock('../../src/renderer/src/components/gitChangeSet', async (orig) => ({
  ...(await orig<object>()),
  useGitChangeSet: () => CHANGESET,
  useWatchlessRefresh: () => {}
}))

function anyApi(): unknown {
  return new Proxy(function () {}, {
    get: (_t, k) =>
      k === 'then' ? undefined : k === 'browserGuestLimit' ? 6 : k === 'home' ? '/home' : anyApi(),
    apply: () =>
      Object.assign(() => {}, {
        then: (ok?: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
          Promise.resolve(null).then(ok, bad)
      })
  })
}
const api = anyApi() as Record<string, unknown>
const browserApi = new Proxy(api.browser as Record<string, unknown>, {
  get: (b, k) =>
    k === 'onFullscreen'
      ? (cb: typeof pageFullscreen) => {
          pageFullscreen = cb
          return () => {}
        }
      : k === 'onPermissionRefused'
        ? (cb: typeof permissionRefused) => {
            permissionRefused = cb
            return () => {}
          }
        : b[k as string]
})
;(window as unknown as { api: unknown }).api = new Proxy(api, {
  get: (t, k) => (k === 'browser' ? browserApi : t[k as string])
})

const { render, cleanup, act, fireEvent, waitFor } = await import('@testing-library/react')
const { useStore } = await import('../../src/renderer/src/store')
const { WorkbenchPane } = await import('../../src/renderer/src/components/WorkbenchPane')

beforeAll(() => {
  ;(globalThis as unknown as { CSS: unknown }).CSS = { highlights: new Map() }
  globalThis.ResizeObserver = class {
    observe(): void {}
    disconnect(): void {}
    unobserve(): void {}
  }
})

afterEach(() => {
  stopLaggingReactTasks()
  cleanup()
})

const tab = (id: string, kind: string, more: object = {}) => ({
  id,
  kind,
  title: id,
  unread: false,
  ...more
})

const statesFor = (p: string) =>
  ({
    [`pty-${p}-a`]: {
      tabs: [
        tab('changes', 'changes'),
        tab('files', 'files'),
        tab(`${p}-w1`, 'web', { url: `http://${p}.test/one` }),
        tab(`${p}-w2`, 'web', { url: `http://${p}.test/two` }),
        tab(`${p}-f1`, 'file', { path: '/repo/a.md' }),
        tab(`${p}-t1`, 'terminal', { cwd: '/repo' })
      ],
      activeId: 'files',
      recency: ['changes', 'files', `${p}-w1`, `${p}-w2`, `${p}-f1`, `${p}-t1`]
    },
    [`pty-${p}-b`]: {
      tabs: [
        tab('changes', 'changes'),
        tab('files', 'files'),
        tab(`${p}-t2`, 'terminal', { cwd: '/repo' }),
        tab(`${p}-w3`, 'web', { url: `http://${p}.test/three` })
      ],
      activeId: 'files',
      recency: ['changes', 'files', `${p}-t2`, `${p}-w3`]
    }
  }) as unknown as WorkbenchPaneProps['states']

async function showTab(container: HTMLElement, id: string): Promise<void> {
  const inStrip = (): Element | null => container.querySelector(`[data-wb-tab-id="${id}"]`)
  for (const category of ['files', 'web', 'terminal']) {
    if (inStrip()) break
    await act(async () => {
      fireEvent.click(container.querySelector(`.wb-rb[data-category="${category}"]`)!)
    })
  }
  await act(async () => {
    fireEvent.mouseDown(inStrip()!)
  })
}

let openFind: () => void = () => {}

function Panel({
  p,
  visible = true,
  dialogs = [],
  onDialogAnswer,
  session = 'a',
  onExternalOpen
}: {
  p: string
  visible?: boolean
  dialogs?: WorkbenchPaneProps['dialogs']
  onDialogAnswer?: WorkbenchPaneProps['onDialogAnswer']
  session?: 'a' | 'b'
  onExternalOpen?: WorkbenchPaneProps['onExternalOpen']
}) {
  const states = useRef(statesFor(p))
  const [shown, setShown] = useState(states.current)
  const [command, setCommand] = useState<WorkbenchPaneProps['command']>(null)
  openFind = () => setCommand({ id: 'find', nonce: 1 } as WorkbenchPaneProps['command'])
  const onUpdate = useCallback<WorkbenchPaneProps['onUpdate']>((id, update, after) => {
    const next = update(states.current[id])
    if (next !== states.current[id]) {
      states.current = { ...states.current, [id]: next }
      setShown(states.current)
    }
    after?.()
  }, [])
  const none = useCallback(() => {}, [])
  const fixed = useRef({ live: new Set([`pty-${p}-a`, `pty-${p}-b`]), pinned: {}, ops: [] }).current
  return (
    <WorkbenchPane
      tabId={`pty-${p}-${session}`}
      states={shown}
      liveTabs={fixed.live}
      visible={visible}
      full={false}
      command={command}
      dialogs={dialogs}
      onUpdate={onUpdate}
      onEvicted={none}
      onExternalOpen={onExternalOpen ?? none}
      onCertProceed={none}
      onDialogAnswer={onDialogAnswer ?? none}
      onToggleFull={none}
      panelFocus={0}
      onEscapeFellThrough={none}
      onReturnFocus={none}
      treeRoot="/repo"
      activeTabId={`pty-${p}-${session}`}
      pinned={fixed.pinned}
      tabForSession={() => undefined}
      cdpOps={fixed.ops}
      onCdpDone={none}
      onCdpCreate={() => Promise.resolve(null)}
    />
  )
}

function seedSession(p: string): void {
  useStore.setState({
    sessions: [{ tabId: `pty-${p}-a`, sessionId: `s-${p}-a`, updatedAt: 1 } as never],
    tabs: [{ id: `pty-${p}-a`, kind: 'claude', title: 'a', alive: true } as never]
  })
}

async function panelOnFirstPage(p: string): Promise<HTMLElement> {
  seedSession(p)
  const { container } = render(<Panel p={p} />)
  for (const id of [`${p}-w2`, `${p}-f1`, `${p}-w1`]) await showTab(container, id)
  return container
}

const tabBodies = (p: string): Record<string, number> => ({
  terminal: drawn.terminal ?? 0,
  'file tab': drawn['file tab'] ?? 0,
  'file list': drawn['file list'] ?? 0,
  'shown page': drawn[`page http://${p}.test/one`] ?? 0,
  'other page': drawn[`page http://${p}.test/two`] ?? 0
})

describe('WorkbenchPane: a busy tab bar or find bar redraws no tab body', () => {
  it('the shown page loading redraws no terminal, file tab, file list or web page', async () => {
    await panelOnFirstPage('wbload')
    const before = tabBodies('wbload')
    for (let i = 0; i < 5; i++) {
      await act(async () => guests['http://wbload.test/one'].onLoading(true))
      await act(async () => guests['http://wbload.test/one'].onLoading(false))
    }
    expect(tabBodies('wbload')).toEqual(before)
  })

  it('typing in the find bar redraws no terminal, file tab, file list or web page', async () => {
    const container = await panelOnFirstPage('wbfind')
    await act(async () => openFind())
    const input = container.querySelector('input.find-input')!
    const before = tabBodies('wbfind')
    for (const q of ['a', 'ab', 'abc']) {
      await act(async () => {
        fireEvent.change(input, { target: { value: q } })
      })
    }
    expect(tabBodies('wbfind')).toEqual(before)
  })
})

describe('WorkbenchPane: a page’s dialog', () => {
  const confirmOn = (p: string, page: 'one' | 'two', id: string) =>
    ({
      id,
      kind: 'confirm',
      origin: `http://${p}.test`,
      message: 'Sure?',
      guestId: guestIdOfUrl(`http://${p}.test/${page}`)
    }) as const

  it('a page’s confirm shows only over that page while it is on screen, and never takes focus or Esc from the terminal; a click on the dimmed page gives it the keys and answers nothing', async () => {
    const p = 'wbdialog'
    seedSession(p)
    const answers: unknown[] = []
    const terminal = document.body.appendChild(document.createElement('textarea'))
    try {
      terminal.focus()
      const props = {
        p,
        dialogs: [confirmOn(p, 'one', 'c-1')],
        onDialogAnswer: (id: string) => answers.push(id)
      }
      const { rerender, container } = render(<Panel p={p} visible={false} />)
      await showTab(container, `${p}-w1`)
      await showTab(container, 'files')
      rerender(<Panel {...props} visible={false} />)
      rerender(<Panel {...props} visible />)
      expect(container.querySelector('.bmodal')).toBeNull()

      await showTab(container, `${p}-w2`)
      expect(container.querySelector('.bmodal')).toBeNull()

      await showTab(container, `${p}-w1`)
      expect(container.querySelector('.wb-body > .bmodal-backdrop .bmodal')).not.toBeNull()
      expect(document.body.querySelector(':scope > .bmodal-backdrop')).toBeNull()
      expect(document.activeElement).toBe(terminal)
      fireEvent.keyDown(terminal, { key: 'Escape' })
      expect(answers).toEqual([])

      fireEvent.mouseDown(container.querySelector('.wb-body > .bmodal-backdrop')!)
      expect(answers).toEqual([])
      expect(document.activeElement).toBe(container.querySelector('.bmodal-foot button'))
    } finally {
      terminal.remove()
    }
  })

  it('a page’s confirm takes focus and Esc when the keys are already in the Workbench', async () => {
    const p = 'wbdialogin'
    seedSession(p)
    const answers: unknown[] = []
    const onDialogAnswer = (id: string): void => void answers.push(id)
    const { rerender, container, getByRole } = render(
      <Panel p={p} onDialogAnswer={onDialogAnswer} />
    )
    await showTab(container, `${p}-w1`)
    container.querySelector<HTMLElement>('.wb-panel')!.focus()

    rerender(<Panel p={p} dialogs={[confirmOn(p, 'one', 'c-2')]} onDialogAnswer={onDialogAnswer} />)
    expect(document.activeElement).toBe(getByRole('button', { name: 'Cancel' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(answers).toEqual(['c-2'])
  })
})

describe('WorkbenchPane page full screen', () => {
  it('Esc pressed the moment the page goes full screen leaves it, even while React’s effects still lag the screen', async () => {
    const container = await panelOnFirstPage('wbfull')
    lagReactTasks()
    ranInPage.length = 0
    await Promise.resolve().then(() =>
      pageFullscreen({ guestId: guestIdOfUrl('http://wbfull.test/one'), on: true })
    )
    await waitFor(() => expect(container.querySelector('.wb-panel.pagefull')).not.toBeNull())
    expectReactTasksLagged()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(ranInPage).toEqual([expect.stringContaining('exitFullscreen')])
  })

  it('a page not on screen going full screen is told to leave it, and the panel stays as it is', async () => {
    const container = await panelOnFirstPage('wbfullother')
    ranInPage.length = 0
    await act(async () =>
      pageFullscreen({ guestId: guestIdOfUrl('http://wbfullother.test/two'), on: true })
    )
    expect(ranInPage).toEqual([expect.stringContaining('exitFullscreen')])
    expect(container.querySelector('.wb-panel.pagefull')).toBeNull()
  })
})

describe('WorkbenchPane refusal note', () => {
  it('a refusal from a page of a session not on screen shows no note and leaves the note shown alone; one from a page of the session on screen shows, and its button opens that page, not the page in front', async () => {
    const p = 'wbrefused'
    const opened: string[] = []
    const open = (url: string): void => void opened.push(url)
    seedSession(p)
    const { container, rerender } = render(<Panel p={p} session="b" onExternalOpen={open} />)
    const visit = (id: string): Promise<void> => showTab(container, id)
    await visit(`${p}-w3`)
    rerender(<Panel p={p} onExternalOpen={open} />)
    await visit(`${p}-w2`)
    await visit(`${p}-w1`)
    const refusedBy = (path: string) => ({
      origin: `http://${p}.test`,
      permission: 'display-capture',
      guestId: guestIdOfUrl(`http://${p}.test/${path}`)
    })
    const note = (): HTMLElement | null => container.querySelector('.bperm.refused')

    await act(async () => permissionRefused(refusedBy('three')))
    expect(note()).toBeNull()

    await act(async () => permissionRefused(refusedBy('two')))
    await act(async () => permissionRefused(refusedBy('three')))
    fireEvent.click(note()!.querySelector('.bperm-b')!)
    expect(opened).toEqual([`http://${p}.test/two`])
  })
})
