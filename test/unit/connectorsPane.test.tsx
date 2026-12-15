// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ConnectorsSnapshot } from '@core/connector'
import { PLUGINS } from '@plugins/list'
import { APP_PANES, PANES_BEFORE_PLUGIN_PAGES, settingsPaneName } from '@shared/settingsPanes'
import { PALETTE_FEATURES } from '@shared/paletteFeatures'
import { SettingsGo } from '../../src/renderer/src/components/settings/settingsNav'
import { PluginsPane } from '../../src/renderer/src/components/settings/PluginsPane'
import { ConnectorsPane } from '../../src/renderer/src/components/settings/ConnectorsPane'
import { WorkspaceConnectorsRows } from '../../src/renderer/src/components/WorkspaceConnectorsPicker'
import { useStore } from '../../src/renderer/src/store'

vi.mock('../../src/renderer/src/components/settings/GitAccountsSection', () => ({
  GitAccountsSection: () => <div data-mock-git-accounts="1">GitAccountsSection</div>
}))

const DEFAULT_SNAPSHOT: ConnectorsSnapshot = {
  services: [
    {
      id: 'mail-svc',
      name: 'Mail Service',
      does: 'Read and send messages via Mail Service.',
      verb: 'mail',
      mandatory: false,
      needs: [],
      accounts: [
        {
          id: 'm1',
          connectorId: 'mail-svc',
          label: 'work@acme.test',
          isDefault: true,
          status: 'ok',
          offline: true,
          usedBy: ['/tmp/ws-a']
        },
        {
          id: 'm2',
          connectorId: 'mail-svc',
          label: 'personal@acme.test',
          isDefault: false,
          status: 'expired',
          offline: false,
          usedBy: []
        }
      ]
    }
  ],
  bindings: { '/tmp/ws-a': { 'mail-svc': 'm1' } }
}

function installMockApi(
  snapshot: ConnectorsSnapshot = DEFAULT_SNAPSHOT,
  workspaceBindings: Record<string, string> = { 'mail-svc': 'm1' }
) {
  const listeners = new Set<(snap: ConnectorsSnapshot) => void>()
  const makeDefault = vi.fn().mockResolvedValue(true)
  const remove = vi.fn().mockResolvedValue({ ok: true })
  const check = vi.fn().mockResolvedValue(undefined)
  const setBinding = vi.fn().mockResolvedValue(true)
  const list = vi.fn().mockResolvedValue(snapshot)
  const getWorkspaceBindings = vi.fn().mockResolvedValue(workspaceBindings)
  const updateSettings = vi.fn().mockResolvedValue(undefined)

  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      settings: {
        set: updateSettings,
        get: vi.fn().mockResolvedValue(useStore.getState().settings)
      },
      accounts: {
        list: vi.fn().mockResolvedValue([]),
        onUpdate: vi.fn(() => () => {}),
        onSignInProgress: vi.fn(() => () => {}),
        heldSignInFailure: vi.fn().mockResolvedValue(null),
        probe: vi.fn().mockResolvedValue([])
      },
      sessions: {
        backends: vi.fn().mockResolvedValue([]),
        onToolsChanged: vi.fn(() => () => {})
      },
      connectors: {
        list,
        onUpdate: vi.fn((cb: (snap: ConnectorsSnapshot) => void) => {
          listeners.add(cb)
          return () => listeners.delete(cb)
        }),
        makeDefault,
        remove,
        check,
        setBinding,
        workspaceBindings: getWorkspaceBindings
      }
    }
  })

  return {
    list,
    makeDefault,
    remove,
    check,
    setBinding,
    getWorkspaceBindings,
    updateSettings,
    push: (next: ConnectorsSnapshot) => {
      for (const cb of listeners) cb(next)
    }
  }
}

beforeEach(() => {
  useStore.setState({
    settings: {
      ...useStore.getState().settings,
      pluginsOn: {}
    }
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('settingsPanes + Connectors navigation', () => {
  it('places connectors right after accounts and exposes it in palette features', () => {
    const ids = PANES_BEFORE_PLUGIN_PAGES.map((p) => p.id)
    expect(ids.indexOf('connectors')).toBe(ids.indexOf('accounts') + 1)
    expect(APP_PANES.some((p) => p.id === 'connectors')).toBe(true)
    expect(settingsPaneName('connectors')).toBe('Settings ▸ Connectors')
    expect(PALETTE_FEATURES.find((f) => f.key === 'settings-connectors')).toMatchObject({
      label: 'Settings ▸ Connectors',
      pane: 'connectors'
    })
  })
})

describe('PluginsPane filters out kind: connector plugins', () => {
  it('hides every plugin marked kind: connector while keeping other optional plugins', () => {
    installMockApi()
    const connectorPlugins = PLUGINS.filter((p) => p.kind === 'connector')
    expect(connectorPlugins.length).toBeGreaterThan(0)

    render(
      <SettingsGo.Provider value={() => {}}>
        <PluginsPane />
      </SettingsGo.Provider>
    )

    for (const p of connectorPlugins) {
      expect(screen.queryByRole('switch', { name: p.name })).toBeNull()
    }
    expect(screen.getByRole('switch', { name: 'Todo' })).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'Docs writing' })).toBeTruthy()
  })
})

describe('ConnectorsPane', () => {
  it('renders code hosting section, unbridged connector switch with git safety note, and generic registered connectors with statuses, default, and removal confirmation', async () => {
    const api = installMockApi()
    render(<ConnectorsPane />)

    expect(screen.getByText('Code hosting (Git & GitHub)')).toBeTruthy()
    expect(screen.getByText('GitAccountsSection')).toBeTruthy()
    expect(
      screen.getByText(
        /Terminal git push\/pull and other Git platforms keep working when this is off/
      )
    ).toBeTruthy()

    const githubSwitch = screen.getByRole('switch', { name: 'GitHub' })
    expect((githubSwitch as HTMLInputElement).checked).toBe(true)

    await waitFor(() => expect(screen.getByText('work@acme.test')).toBeTruthy())
    expect(api.check).toHaveBeenCalledTimes(1)
    expect(screen.getByText('DEFAULT')).toBeTruthy()
    expect(screen.getByText('OFFLINE')).toBeTruthy()
    expect(screen.getByText('EXPIRED')).toBeTruthy()
    expect(screen.getByText(/Used by 1 workspace · Butler fallback only/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Make default' }))
    expect(api.makeDefault).toHaveBeenCalledWith('mail-svc', 'm2')

    fireEvent.click(screen.getByRole('button', { name: 'Remove work@acme.test' }))
    expect(screen.getByText(/1 workspace currently use it/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith('m1'))
  })
})

describe('AccountsPane transition link', () => {
  it('replaces inline GitAccountsSection with a link button to Settings ▸ Connectors', async () => {
    installMockApi()
    const go = vi.fn()
    const { AccountsPane } = await import('../../src/renderer/src/components/settings/AccountsPane')
    render(
      <SettingsGo.Provider value={go}>
        <AccountsPane />
      </SettingsGo.Provider>
    )

    expect(screen.queryByText('GitAccountsSection')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open Connectors' }))
    expect(go).toHaveBeenCalledWith('connectors')
  })
})

describe('WorkspaceConnectorsRows', () => {
  it('renders nothing when no generic connector has accounts, and writes bindings live when picked', async () => {
    installMockApi({ services: [], bindings: {} }, {})
    const { container, unmount } = render(<WorkspaceConnectorsRows wsPath="/tmp/ws-a" />)
    await waitFor(() => expect(container.textContent).toBe(''))
    unmount()

    const api = installMockApi()
    render(<WorkspaceConnectorsRows wsPath="/tmp/ws-a" />)
    await waitFor(() => expect(screen.getByText('work@acme.test')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'personal@acme.test (expired)' }))
    expect(api.setBinding).toHaveBeenCalledWith('/tmp/ws-a', 'mail-svc', 'm2')

    fireEvent.click(screen.getByRole('button', { name: 'None' }))
    expect(api.setBinding).toHaveBeenCalledWith('/tmp/ws-a', 'mail-svc', null)
  })
})
