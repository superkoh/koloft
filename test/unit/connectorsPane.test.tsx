// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  CONNECTOR_SECRET_MAX_BYTES,
  CONNECTOR_SECRET_TOO_LARGE,
  type ConnectorsSnapshot
} from '@core/connector'
import { PLUGINS } from '@plugins/list'
import { APP_PANES, PANES_BEFORE_PLUGIN_PAGES, settingsPaneName } from '@shared/settingsPanes'
import { PALETTE_FEATURES } from '@shared/paletteFeatures'
import { SettingsGo } from '../../src/renderer/src/components/settings/settingsNav'
import { PluginsPane } from '../../src/renderer/src/components/settings/PluginsPane'
import { ConnectorsPane } from '../../src/renderer/src/components/settings/ConnectorsPane'
import { SettingsModal } from '../../src/renderer/src/components/settings/SettingsModal'
import {
  WorkspaceConnectorsDialog,
  WorkspaceConnectorsRows
} from '../../src/renderer/src/components/WorkspaceConnectorsPicker'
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
      supportsGuidedSetup: true,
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
  const startSetup = vi.fn().mockResolvedValue({ ok: true, tabId: 'setup-tab-1' })
  const submitSecret = vi
    .fn()
    .mockResolvedValue({ ok: true, accountId: 'm3', label: 'new@acme.test', mode: 'add' })
  const listSetupSessions = vi.fn().mockResolvedValue([])
  const listPasteAsks = vi.fn().mockResolvedValue([])
  const submitPasteAsk = vi.fn().mockResolvedValue({
    ok: true,
    accountId: 'm3',
    label: 'new@acme.test',
    mode: 'add'
  })
  const cancelPasteAsk = vi.fn()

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
        workspaceBindings: getWorkspaceBindings,
        startSetup,
        submitSecret,
        listSetupSessions,
        onSetupSessions: vi.fn(() => () => {}),
        listPasteAsks,
        onPasteAsks: vi.fn(() => () => {}),
        submitPasteAsk,
        cancelPasteAsk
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
    startSetup,
    submitSecret,
    submitPasteAsk,
    cancelPasteAsk,
    push: (next: ConnectorsSnapshot) => {
      for (const cb of listeners) cb(next)
    }
  }
}

beforeEach(() => {
  useStore.setState({
    settingsOpen: false,
    settingsPane: null,
    settingsNavSeq: 0,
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
  it('renders code hosting section, unbridged connector switch with git safety note, and generic registered connectors with statuses, default, and removal confirmation + retry', async () => {
    const api = installMockApi()
    render(<ConnectorsPane />)

    expect(screen.getByText('Code hosting (Git & GitHub)')).toBeTruthy()
    expect(screen.getByText('GitAccountsSection')).toBeTruthy()

    await waitFor(() => expect(screen.getByText('work@acme.test')).toBeTruthy())
    expect(
      screen.getByText(
        /Terminal git push\/pull and other Git platforms keep working when this is off/
      )
    ).toBeTruthy()
    const githubSwitch = screen.getByRole('switch', { name: 'GitHub' })
    expect((githubSwitch as HTMLInputElement).checked).toBe(true)

    expect(api.check).toHaveBeenCalledTimes(1)
    expect(screen.getByText('DEFAULT')).toBeTruthy()
    expect(screen.getByText('OFFLINE')).toBeTruthy()
    expect(screen.getByText('EXPIRED')).toBeTruthy()
    expect(screen.getByText(/Used by 1 workspace · Butler fallback only/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Make default' }))
    expect(api.makeDefault).toHaveBeenCalledWith('mail-svc', 'm2')

    api.remove.mockResolvedValueOnce({ ok: false, problem: 'Keychain locked' })
    fireEvent.click(screen.getByRole('button', { name: 'Remove work@acme.test' }))
    expect(screen.getByText(/1 workspace currently uses it/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(screen.getByText('Keychain locked')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(api.remove).toHaveBeenCalledTimes(2))
  })

  it('Connect account starts a guided setup for that connector and closes Settings so the new tab shows', async () => {
    const api = installMockApi()
    useStore.setState({ settingsOpen: true, settingsPane: 'connectors' })
    render(<ConnectorsPane />)
    await waitFor(() => expect(screen.getByText('work@acme.test')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'Connect account' }))
    await waitFor(() =>
      expect(api.startSetup).toHaveBeenCalledWith({ connectorId: 'mail-svc', mode: 'add' })
    )
    expect(useStore.getState().settingsOpen).toBe(false)
  })

  it('with no AI account, Reconnect offers Open Accounts and a paste dialog for that same account, which stays open on a wrong account and closes once the right one is saved', async () => {
    const api = installMockApi()
    useStore.setState({ settingsOpen: true, settingsPane: 'connectors' })
    render(<ConnectorsPane />)
    await waitFor(() => expect(screen.getByText('work@acme.test')).toBeTruthy())

    api.startSetup.mockResolvedValueOnce({
      ok: false,
      code: 'no-ai-account',
      error:
        'Sign in to an AI assistant in Settings ▸ Accounts first, or paste an existing key below.'
    })
    const reconnectButtons = screen.getAllByRole('button', { name: 'Reconnect' })
    fireEvent.click(reconnectButtons[1])
    await waitFor(() =>
      expect(api.startSetup).toHaveBeenCalledWith({
        connectorId: 'mail-svc',
        mode: 'reconnect',
        targetAccountId: 'm2'
      })
    )
    await waitFor(() =>
      expect(
        screen.getByText(/Sign in to an AI assistant in Settings ▸ Accounts first/)
      ).toBeTruthy()
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open Accounts' }))
    expect(useStore.getState().settingsPane).toBe('accounts')

    fireEvent.click(screen.getByRole('button', { name: 'Paste or import key' }))
    const dialog = screen.getByRole('dialog', { name: 'Reconnect personal@acme.test' })
    const input = dialog.querySelector('input[type="password"]') as HTMLInputElement
    expect(input).toBeTruthy()

    api.submitSecret.mockResolvedValueOnce({
      ok: false,
      error: 'You signed in as other@acme.test, expected personal@acme.test.'
    })
    fireEvent.change(input, { target: { value: 'secret-wrong-acct' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save credential' }))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('expected personal@acme.test')
    )
    expect(screen.getByRole('dialog', { name: 'Reconnect personal@acme.test' })).toBeTruthy()

    api.submitSecret.mockResolvedValueOnce({
      ok: true,
      accountId: 'm2',
      label: 'personal@acme.test',
      mode: 'reconnect'
    })
    fireEvent.change(input, { target: { value: 'secret-right-acct' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save credential' }))
    await waitFor(() =>
      expect(api.submitSecret).toHaveBeenCalledWith({
        connectorId: 'mail-svc',
        mode: 'reconnect',
        targetAccountId: 'm2',
        rawSecret: 'secret-right-acct'
      })
    )
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Reconnect personal@acme.test' })).toBeNull()
    )
  })

  it('I already have a key sends an imported .json file as the credential without showing its contents', async () => {
    const api = installMockApi()
    useStore.setState({ settingsOpen: true, settingsPane: 'connectors' })
    render(<ConnectorsPane />)
    await waitFor(() => expect(screen.getByText('work@acme.test')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'I already have a key' }))
    const addDialog = screen.getByRole('dialog', { name: 'Connect Mail Service' })
    const fileInput = addDialog.querySelector('input[type="file"]') as HTMLInputElement
    const jsonFile = {
      name: 'creds.json',
      text: async () => '{"identityKey":"json@acme.test","token":"tok-secret"}'
    } as unknown as File
    fireEvent.change(fileInput, { target: { files: [jsonFile] } })
    await waitFor(() => expect(screen.getByText('Loaded creds.json')).toBeTruthy())
    expect(addDialog.textContent).not.toContain('tok-secret')

    fireEvent.click(screen.getByRole('button', { name: 'Save credential' }))
    await waitFor(() =>
      expect(api.submitSecret).toHaveBeenCalledWith({
        connectorId: 'mail-svc',
        mode: 'add',
        rawSecret: '{"identityKey":"json@acme.test","token":"tok-secret"}'
      })
    )
  })

  it('refuses a file over the size limit without reading or sending it', async () => {
    const api = installMockApi()
    useStore.setState({ settingsOpen: true, settingsPane: 'connectors' })
    render(<ConnectorsPane />)
    await waitFor(() => expect(screen.getByText('work@acme.test')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'I already have a key' }))
    const dialog = screen.getByRole('dialog', { name: 'Connect Mail Service' })
    const fileInput = dialog.querySelector('input[type="file"]') as HTMLInputElement
    const read = vi.fn(async () => '{}')
    const big = {
      name: 'movie.json',
      size: CONNECTOR_SECRET_MAX_BYTES + 1,
      text: read
    } as unknown as File
    fireEvent.change(fileInput, { target: { files: [big] } })
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(CONNECTOR_SECRET_TOO_LARGE)
    )
    expect(read).not.toHaveBeenCalled()
    expect(api.submitSecret).not.toHaveBeenCalled()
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

describe('WorkspaceConnectorsRows & WorkspaceConnectorsDialog', () => {
  it('renders nothing when no generic connector has accounts, writes bindings live, and rolls back on failed setBinding', async () => {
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

    api.setBinding.mockResolvedValueOnce(false)
    api.getWorkspaceBindings.mockResolvedValueOnce({ 'mail-svc': 'm1' })
    fireEvent.click(screen.getByRole('button', { name: 'personal@acme.test (expired)' }))
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'work@acme.test' }).getAttribute('aria-pressed')
      ).toBe('true')
    )
  })

  it('WorkspaceConnectorsDialog shows empty state when no accounts exist and closes on Escape', async () => {
    installMockApi({ services: [], bindings: {} }, {})
    const onClose = vi.fn()
    render(<WorkspaceConnectorsDialog wsPath="/tmp/ws-a" onClose={onClose} />)
    await waitFor(() =>
      expect(screen.getByText('No connector accounts are connected yet.')).toBeTruthy()
    )
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('SettingsModal pane navigation state', () => {
  it('re-applies openSettingsPane when returning to the same pane and preserves current pane on setSettingsOpen(true)', async () => {
    installMockApi()
    render(<SettingsModal />)

    act(() => useStore.getState().openSettingsPane('connectors'))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Connectors' })).toBeTruthy())

    act(() => useStore.getState().setSettingsOpen(true))
    expect(screen.getByRole('heading', { name: 'Connectors' })).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: 'Accounts' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Accounts' })).toBeTruthy())

    act(() => useStore.getState().openSettingsPane('connectors'))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Connectors' })).toBeTruthy())
  })
})
