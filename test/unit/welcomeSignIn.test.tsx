// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, act, fireEvent, screen } from '@testing-library/react'
import type { BackendId, SignInStart } from '../../src/shared/types'

vi.mock('../../src/renderer/src/components/settings/GitAccountsSection', () => ({
  GitAccountsSection: () => null
}))

function anyApi(): unknown {
  return new Proxy(function () {}, {
    get: (_t, k) => (k === 'then' ? undefined : anyApi()),
    apply: () =>
      Object.assign(() => {}, {
        then: (ok?: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
          Promise.resolve(null).then(ok, bad)
      })
  })
}

const beginSignIn = vi.fn(() => new Promise<SignInStart>(() => {}))
const own: Record<string, unknown> = {
  sessions: {
    backends: () =>
      Promise.resolve(['claude', 'codex', 'agy'].map((id) => ({ id, available: true }))),
    onToolsChanged: () => () => {}
  },
  workspace: { discover: () => Promise.resolve([]) },
  accounts: {
    beginSignIn,
    heldSignInFailure: () => Promise.resolve(null),
    onSignInProgress: () => () => {}
  },
  settings: { set: () => Promise.resolve() }
}
const rest = anyApi() as Record<string, unknown>
;(window as unknown as { api: unknown }).api = new Proxy(
  {},
  { get: (_t, k) => own[k as string] ?? rest[k as string] }
)

const { useStore } = await import('../../src/renderer/src/store')
const { Welcome } = await import('../../src/renderer/src/components/Welcome')
const { agentUi } = await import('../../src/agents/uis')
const { BACKEND_LABEL, BACKEND_PRODUCT } = await import('../../src/shared/sessionBackend')

afterEach(() => {
  cleanup()
  beginSignIn.mockClear()
})

async function atStepThree(agent: BackendId, skipPermissions = false): Promise<void> {
  const s = useStore.getState()
  useStore.setState({
    accounts: [],
    accountLogin: null,
    signIn: null,
    workspaceRows: [
      {
        workspace: { path: '/w' },
        rows: [{ id: 'r1', title: 'Old work', backendId: agent, mtime: 1, cwd: '/w' }]
      }
    ] as unknown as typeof s.workspaceRows,
    settings: { ...s.settings, skipPermissions }
  })
  render(<Welcome onAddFolder={async () => true} onAddRemote={() => {}} onStart={() => {}} />)
  const go = (): HTMLElement => document.querySelector<HTMLElement>('[data-welcome-go]')!
  for (const step of ['2', '3']) {
    await act(async () => {})
    fireEvent.click(go())
    await act(async () => {})
    expect(document.querySelector('.wl')?.getAttribute('data-step')).toBe(step)
  }
  fireEvent.click(screen.getByRole('tab', { name: new RegExp(`^${BACKEND_PRODUCT[agent]}`) }))
}

describe('welcome step 3', () => {
  it('each agent starts its sign-in with the account kind it signs in through a browser with', async () => {
    for (const [agent, kind] of [
      ['claude', 'oauth'],
      ['codex', 'codex-home'],
      ['agy', 'agy-home']
    ] as const) {
      await atStepThree(agent)
      fireEvent.click(
        screen.getByRole('button', { name: new RegExp(`Sign in to ${BACKEND_LABEL[agent]}`) })
      )
      expect(beginSignIn).toHaveBeenLastCalledWith(kind, BACKEND_LABEL[agent], false)
      cleanup()
    }
  })
})

describe('a welcome shown again that stepped aside for an install tab, with a session already open', () => {
  const session = {
    id: 'open-session',
    kind: 'claude',
    title: 'A',
    cwd: '/w',
    alive: true
  } as const
  const install = { tabId: 'install-tab', cwd: '/' }

  async function steppedAside(): Promise<void> {
    const s = useStore.getState()
    useStore.setState({
      tabs: [session],
      activeTabId: session.id,
      welcomeReplay: true,
      settings: { ...s.settings, onboardingSeen: false }
    })
    await atStepThree('codex')
    act(() => useStore.getState().openSignInTab(install, 'Install Codex'))
    expect(document.querySelector('.wl-aside')).not.toBeNull()
    expect(document.querySelector('.wl')).toBeNull()
  }
  const ended = (): boolean => {
    const s = useStore.getState()
    return !s.welcomeReplay && s.settings.onboardingSeen
  }

  it('comes back when that tab closes by itself, though the session is then the tab on screen', async () => {
    await steppedAside()
    act(() => useStore.getState().removeTab(install.tabId))
    expect(useStore.getState().activeTabId).toBe(session.id)
    expect(document.querySelector('.wl')).not.toBeNull()
    expect(ended()).toBe(false)
  })

  it('ends for good once the person goes from that tab to the session, so the tab closing later cannot bring it back', async () => {
    await steppedAside()
    act(() => useStore.getState().activateTab(session.id))
    expect(ended()).toBe(true)
    act(() => useStore.getState().removeTab(install.tabId))
    expect(ended()).toBe(true)
  })
})

describe('welcome last step: the words about asking are the picked agent’s own', () => {
  for (const agent of ['claude', 'codex', 'agy'] as const) {
    it(`for ${agent}, both while sessions ask and while they do not`, async () => {
      const words = agentUi(agent).welcome.whatItsSessionsAsk
      for (const skip of [false, true]) {
        await atStepThree(agent, skip)
        fireEvent.click(screen.getByRole('button', { name: /I’ll sign in later/ }))
        await act(async () => {})
        const line = document.querySelector('.wl-perm')!.textContent
        expect(line).toContain(skip ? words.askInstead : words.asks)
        cleanup()
      }
    })
  }
})
