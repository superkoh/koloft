// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { AccountIdsByConnector, ConnectorsSnapshot } from '@core/connector'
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
      supportsGuidedSetup: false,
      accounts: [
        {
          id: 'm1',
          connectorId: 'mail-svc',
          label: 'work@acme.test',
          status: 'ok',
          offline: true,
          usedBy: ['/tmp/ws-a']
        },
        {
          id: 'm2',
          connectorId: 'mail-svc',
          label: 'personal@acme.test',
          status: 'expired',
          offline: false,
          usedBy: []
        }
      ]
    },
    ...PLUGINS.filter((p) => p.kind === 'connector' && p.id !== 'github').map((p) => ({
      id: p.id,
      name: p.name,
      does: p.does,
      verb: p.commands![0].verb,
      mandatory: p.mandatory,
      needs: p.needs,
      supportsGuidedSetup: false,
      accounts: []
    }))
  ],
  bindings: { '/tmp/ws-a': { 'mail-svc': ['m1'] } }
}

function installMockApi(
  snapshot: ConnectorsSnapshot = DEFAULT_SNAPSHOT,
  workspaceBindings: AccountIdsByConnector = { 'mail-svc': ['m1'] }
) {
  const remove = vi.fn().mockResolvedValue({ ok: true })
  const check = vi.fn().mockResolvedValue(undefined)
  const assignAccount = vi.fn().mockResolvedValue(true)
  const assignNoAccount = vi.fn().mockResolvedValue(undefined)
  const getWorkspaceBindings = vi.fn().mockResolvedValue(workspaceBindings)
  const updateSettings = vi.fn().mockResolvedValue(undefined)
  const startSetup = vi.fn().mockResolvedValue({ ok: true, tabId: 'tab-setup' })
  const submitSecret = vi
    .fn()
    .mockResolvedValue({ ok: true, accountId: 'm9', label: 'new', mode: 'add' })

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
        list: vi.fn().mockResolvedValue(snapshot),
        onUpdate: vi.fn(() => () => {}),
        remove,
        check,
        assignAccount,
        assignNoAccount,
        workspaceBindings: getWorkspaceBindings,
        startSetup,
        submitSecret
      }
    }
  })

  return {
    startSetup,
    submitSecret,
    remove,
    check,
    assignAccount,
    assignNoAccount,
    getWorkspaceBindings,
    updateSettings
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
  it('renders code hosting section, unbridged connector switch with git safety note, and generic registered connectors with statuses and removal confirmation + retry', async () => {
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
    expect(screen.getByText('OFFLINE')).toBeTruthy()
    expect(screen.getByText('EXPIRED')).toBeTruthy()
    expect(screen.getByText('Used by 1 workspace')).toBeTruthy()

    api.remove.mockResolvedValueOnce({ ok: false, problem: 'Keychain locked' })
    fireEvent.click(screen.getByRole('button', { name: 'Remove work@acme.test' }))
    expect(screen.getByText(/1 workspace currently uses it/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(screen.getByText('Keychain locked')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(api.remove).toHaveBeenCalledTimes(2))
  })
})

describe('ConnectorsPane: connecting an account of a connector with guided setup', () => {
  const GUIDED: ConnectorsSnapshot = {
    ...DEFAULT_SNAPSHOT,
    services: [{ ...DEFAULT_SNAPSHOT.services[0], supportsGuidedSetup: true }]
  }

  it('Connect account starts a setup tab for the connector and closes Settings', async () => {
    const api = installMockApi(GUIDED)
    act(() => useStore.getState().setSettingsOpen(true))
    render(<ConnectorsPane />)
    fireEvent.click(await screen.findByRole('button', { name: 'Connect account' }))
    await waitFor(() =>
      expect(api.startSetup).toHaveBeenCalledWith({ connectorId: 'mail-svc', mode: 'add' })
    )
    await waitFor(() => expect(useStore.getState().settingsOpen).toBe(false))
  })

  it('Reconnect on an account starts its setup tab in reconnect mode for that account', async () => {
    const api = installMockApi(GUIDED)
    render(<ConnectorsPane />)
    await screen.findByText('personal@acme.test')
    const reconnects = screen.getAllByRole('button', { name: 'Reconnect' })
    expect(reconnects).toHaveLength(2)
    fireEvent.click(reconnects[1])
    await waitFor(() =>
      expect(api.startSetup).toHaveBeenCalledWith({
        connectorId: 'mail-svc',
        mode: 'reconnect',
        targetAccountId: 'm2'
      })
    )
  })

  it('with no AI agent signed in, no tab opens: the owner reads why, can open Accounts, or paste the key for the same account', async () => {
    const api = installMockApi(GUIDED)
    api.startSetup.mockResolvedValue({ ok: false, code: 'no-ai-account', error: 'Sign in first.' })
    act(() => useStore.getState().setSettingsOpen(true))
    render(<ConnectorsPane />)
    await screen.findByText('personal@acme.test')
    fireEvent.click(screen.getAllByRole('button', { name: 'Reconnect' })[1])

    const why = await screen.findByRole('alert')
    expect(why.textContent).toContain('Sign in first.')
    expect(useStore.getState().settingsOpen).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Open Accounts' }))
    expect(useStore.getState().settingsPane).toBe('accounts')

    fireEvent.click(screen.getByRole('button', { name: 'Paste or import key' }))
    const box = screen.getByRole('dialog')
    fireEvent.change(box.querySelector('input[type="password"]')!, {
      target: { value: 'the-key' }
    })
    fireEvent.submit(box.querySelector('form')!)
    await waitFor(() =>
      expect(api.submitSecret).toHaveBeenCalledWith({
        connectorId: 'mail-svc',
        mode: 'reconnect',
        targetAccountId: 'm2',
        rawSecret: 'the-key'
      })
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('I already have a key opens the paste dialog; a refused key keeps it open with the reason, a saved one closes it', async () => {
    const api = installMockApi(GUIDED)
    render(<ConnectorsPane />)
    fireEvent.click(await screen.findByRole('button', { name: 'I already have a key' }))
    const box = screen.getByRole('dialog')
    const field = box.querySelector<HTMLInputElement>('input[type="password"]')!
    expect(field.type).toBe('password')

    api.submitSecret.mockResolvedValueOnce({ ok: false, error: 'Not a Mail key.' })
    fireEvent.change(field, { target: { value: 'bad' } })
    fireEvent.submit(box.querySelector('form')!)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Not a Mail key.'))
    expect(screen.getByRole('dialog')).toBeTruthy()

    fireEvent.change(field, { target: { value: 'good' } })
    fireEvent.submit(box.querySelector('form')!)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.submitSecret).toHaveBeenLastCalledWith({
      connectorId: 'mail-svc',
      mode: 'add',
      rawSecret: 'good'
    })
    expect(api.startSetup).not.toHaveBeenCalled()
  })

  it('a connector with neither guided setup nor a form offers no Connect account, key or Reconnect buttons', async () => {
    installMockApi()
    render(<ConnectorsPane />)
    await screen.findByText('personal@acme.test')
    for (const name of ['Connect account', 'I already have a key', 'Reconnect'])
      expect(screen.queryByRole('button', { name })).toBeNull()
  })
})

describe('ConnectorsPane: a service that connects by one form, with no written steps', () => {
  const KEY_PAGE = { label: 'Open the key page', url: 'https://acme.test/keys' }
  const FORM: ConnectorsSnapshot = {
    ...DEFAULT_SNAPSHOT,
    services: [
      {
        ...DEFAULT_SNAPSHOT.services[0],
        paste: {
          title: 'Connect a mailbox',
          placeholder: '16-letter key',
          acceptJsonFile: false,
          submitLabel: 'Connect',
          openLabel: 'Connect mailbox',
          identity: { placeholder: 'you@acme.test' },
          keyPage: KEY_PAGE
        }
      }
    ]
  }
  const field = (name: string): HTMLInputElement => screen.getByPlaceholderText(name)
  const type = (name: string, value: string): boolean =>
    fireEvent.change(field(name), { target: { value } })
  const press = (name: string): boolean => fireEvent.click(screen.getByRole('button', { name }))

  it('its own button opens the form at once and starts no AI session; the address goes along with the key, a refusal stays in the form, and a saved one closes it', async () => {
    const api = installMockApi(FORM)
    act(() => useStore.getState().setSettingsOpen(true))
    render(<ConnectorsPane />)
    await screen.findByRole('button', { name: 'Connect mailbox' })
    for (const name of ['Connect account', 'I already have a key'])
      expect(screen.queryByRole('button', { name })).toBeNull()

    press('Connect mailbox')
    expect(screen.getByRole('dialog', { name: 'Connect a mailbox' })).toBeTruthy()
    expect(document.querySelector('input[type="file"]')).toBeNull()
    type('you@acme.test', 'sam@acme.test')
    type('16-letter key', 'bad')
    api.submitSecret.mockResolvedValueOnce({ ok: false, error: 'The service refused this.' })
    press('Connect')
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('The service refused this.')
    )
    expect(field('you@acme.test').value).toBe('sam@acme.test')

    type('16-letter key', 'good')
    press('Connect')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.submitSecret).toHaveBeenLastCalledWith({
      connectorId: 'mail-svc',
      mode: 'add',
      identity: 'sam@acme.test',
      rawSecret: 'good'
    })
    expect(api.startSetup).not.toHaveBeenCalled()
    expect(useStore.getState().settingsOpen).toBe(true)
  })

  it('Reconnect opens the same form for that account, with its address filled in and locked, and starts no AI session', async () => {
    const api = installMockApi(FORM)
    render(<ConnectorsPane />)
    await screen.findByText('personal@acme.test')
    fireEvent.click(screen.getAllByRole('button', { name: 'Reconnect' })[1])

    expect(field('you@acme.test').value).toBe('personal@acme.test')
    expect(field('you@acme.test').disabled).toBe(true)
    expect(screen.getByRole('button', { name: KEY_PAGE.label })).toBeTruthy()
    type('16-letter key', 'new-key')
    press('Connect')
    await waitFor(() =>
      expect(api.submitSecret).toHaveBeenCalledWith({
        connectorId: 'mail-svc',
        mode: 'reconnect',
        targetAccountId: 'm2',
        identity: 'personal@acme.test',
        rawSecret: 'new-key'
      })
    )
    expect(api.startSetup).not.toHaveBeenCalled()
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
  it('renders nothing when no generic connector has accounts; a click on an account lights it or puts it out and leaves the others, None puts all out, and a change that was not saved is taken back', async () => {
    installMockApi({ services: [], bindings: {} }, {})
    const { container, unmount } = render(<WorkspaceConnectorsRows wsPath="/tmp/ws-a" />)
    await waitFor(() => expect(container.textContent).toBe(''))
    unmount()

    const api = installMockApi()
    render(<WorkspaceConnectorsRows wsPath="/tmp/ws-a" />)
    await waitFor(() => expect(screen.getByText('work@acme.test')).toBeTruthy())

    const WORK = 'work@acme.test'
    const PERSONAL = 'personal@acme.test (expired)'
    const click = (name: string): boolean => fireEvent.click(screen.getByRole('button', { name }))
    const lit = (): (string | null)[] =>
      screen.getAllByRole('button', { pressed: true }).map((b) => b.textContent)
    await waitFor(() => expect(lit()).toEqual([WORK]))

    click(PERSONAL)
    expect(lit()).toEqual([WORK, PERSONAL])
    expect(api.assignAccount).toHaveBeenLastCalledWith('/tmp/ws-a', 'mail-svc', 'm2', true)

    click(WORK)
    expect(lit()).toEqual([PERSONAL])
    expect(api.assignAccount).toHaveBeenLastCalledWith('/tmp/ws-a', 'mail-svc', 'm1', false)

    click(WORK)
    click('None')
    expect(lit()).toEqual(['None'])
    expect(api.assignNoAccount).toHaveBeenCalledWith('/tmp/ws-a', 'mail-svc')

    api.assignAccount.mockResolvedValueOnce(false)
    click(PERSONAL)
    expect(lit()).toEqual([PERSONAL])
    await waitFor(() => expect(lit()).toEqual([WORK]))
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
