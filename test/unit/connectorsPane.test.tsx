// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { AccountInboxSetting, ConnectorsSnapshot } from '@core/connector'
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
  const setInbox = vi.fn().mockResolvedValue(true)
  const list = vi.fn().mockResolvedValue(snapshot)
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
        list,
        onUpdate: vi.fn((cb: (snap: ConnectorsSnapshot) => void) => {
          listeners.add(cb)
          return () => listeners.delete(cb)
        }),
        makeDefault,
        remove,
        check,
        setBinding,
        setInbox,
        workspaceBindings: getWorkspaceBindings,
        startSetup,
        submitSecret
      }
    }
  })

  return {
    startSetup,
    submitSecret,
    list,
    makeDefault,
    remove,
    check,
    setBinding,
    setInbox,
    getWorkspaceBindings,
    updateSettings,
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

  it('a connector without guided setup offers no Connect account, key or Reconnect buttons', async () => {
    installMockApi()
    render(<ConnectorsPane />)
    await screen.findByText('personal@acme.test')
    for (const name of ['Connect account', 'I already have a key', 'Reconnect'])
      expect(screen.queryByRole('button', { name })).toBeNull()
  })
})

describe('ConnectorsPane: what an account brings into the Inbox', () => {
  const MAIL = DEFAULT_SNAPSHOT.services[0]
  const WORDS = 'Only mail from Ann'
  const A_LONG_PAUSE_MS = 60_000

  function mailThatBringsNews(
    m1: AccountInboxSetting,
    m2: AccountInboxSetting
  ): ConnectorsSnapshot {
    const [work, personal] = MAIL.accounts
    return {
      ...DEFAULT_SNAPSHOT,
      services: [
        {
          ...MAIL,
          inboxEveryMin: 5,
          accounts: [
            { ...work, inbox: m1 },
            { ...personal, inbox: m2 }
          ]
        }
      ]
    }
  }

  function installApiThatKeepsWhatItIsTold(atFirst: ConnectorsSnapshot) {
    const api = installMockApi(atFirst)
    let kept = atFirst
    api.list.mockImplementation(async () => kept)
    api.setInbox.mockImplementation(async (id: string, setting: Partial<AccountInboxSetting>) => {
      kept = {
        ...kept,
        services: kept.services.map((s) => ({
          ...s,
          accounts: s.accounts.map((a) =>
            a.id === id && a.inbox ? { ...a, inbox: { ...a.inbox, ...setting } } : a
          )
        }))
      }
      await Promise.resolve()
      api.push(kept)
      return true
    })
    return api
  }

  const doing = (what: () => void): Promise<void> => act(async () => what())
  const openConnectors = (): Promise<void> =>
    doing(() => useStore.getState().openSettingsPane('connectors'))
  const pressEsc = (on: Element | Window): Promise<void> =>
    doing(() => void fireEvent.keyDown(on, { key: 'Escape' }))
  const showInInbox = (label: string): HTMLInputElement =>
    screen.getByRole<HTMLInputElement>('switch', { name: `Show in Inbox: ${label}` })
  const wordsField = (label: string): HTMLInputElement =>
    screen.getByRole<HTMLInputElement>('textbox', { name: `What you want from ${label}` })

  function typeAndPause(field: HTMLInputElement, text: string): void {
    vi.useFakeTimers()
    try {
      act(() => field.focus())
      for (let typed = 1; typed <= text.length; typed++)
        fireEvent.change(field, { target: { value: text.slice(0, typed) } })
      act(() => void vi.advanceTimersByTime(A_LONG_PAUSE_MS))
    } finally {
      vi.useRealTimers()
    }
  }

  it('only a service that can bring news has the minutes, the switches and the words, and an account has its words also while it is off', async () => {
    const news = mailThatBringsNews({ on: true, wish: '' }, { on: false, wish: '' })
    const chat = {
      ...MAIL,
      id: 'chat-svc',
      name: 'Chat Service',
      accounts: [
        { ...MAIL.accounts[0], id: 'c1', connectorId: 'chat-svc', label: 'chat@acme.test' }
      ]
    }
    installMockApi({ ...news, services: [...news.services, chat] })
    render(<ConnectorsPane />)
    await screen.findByText('chat@acme.test')

    const names = (role: string, name: RegExp): (string | null)[] =>
      screen.queryAllByRole(role, { name }).map((el) => el.getAttribute('aria-label'))
    expect(screen.getAllByText('Check for news every')).toHaveLength(1)
    expect(names('group', /for news every/)).toEqual(['Check Mail Service for news every'])
    expect(names('switch', /^Show in Inbox/)).toEqual([
      'Show in Inbox: work@acme.test',
      'Show in Inbox: personal@acme.test'
    ])
    expect(names('textbox', /./)).toEqual([
      'What you want from work@acme.test',
      'What you want from personal@acme.test'
    ])
  })

  it('flipping Show in Inbox of one account leaves the other as it was; an account that is on says the content is sent to your AI tools, one that is off that this is only for once it is on', async () => {
    const api = installApiThatKeepsWhatItIsTold(
      mailThatBringsNews({ on: false, wish: '' }, { on: false, wish: '' })
    )
    render(<ConnectorsPane />)
    await screen.findByText('personal@acme.test')
    const bothSwitches = (): boolean[] =>
      ['work@acme.test', 'personal@acme.test'].map((label) => showInInbox(label).checked)
    const saysWhatIsSent = (label: string): 'now' | 'not yet' => {
      const said = wordsField(label).closest('.acct-row')!.textContent
      expect(said).toMatch(/sent to .*AI tools/i)
      return /(once|when|after|until|not yet)\b/i.test(said!) ? 'not yet' : 'now'
    }
    expect(bothSwitches()).toEqual([false, false])
    expect(saysWhatIsSent('personal@acme.test')).toBe('not yet')

    await doing(() => showInInbox('personal@acme.test').click())
    expect(bothSwitches()).toEqual([false, true])
    expect(saysWhatIsSent('personal@acme.test')).toBe('now')
    expect(saysWhatIsSent('work@acme.test')).toBe('not yet')

    await doing(() => showInInbox('work@acme.test').click())
    await doing(() => showInInbox('personal@acme.test').click())
    expect(bothSwitches()).toEqual([true, false])
    expect(api.setInbox.mock.calls).toEqual([
      ['m2', { on: true }],
      ['m1', { on: true }],
      ['m2', { on: false }]
    ])
  })

  it.each<[string, (field: HTMLInputElement) => Promise<void>]>([
    ['presses Enter', (field) => doing(() => void fireEvent.keyDown(field, { key: 'Enter' }))],
    ['clicks elsewhere', (field) => doing(() => field.blur())],
    ['closes Settings with Esc', (field) => pressEsc(field)],
    [
      'quits Koloft with the caret still there',
      () => doing(() => void window.dispatchEvent(new Event('pagehide')))
    ]
  ])(
    'the words for an account are saved once, when the owner %s, not while they type or pause, and are there the next time',
    async (_how, leave) => {
      const api = installApiThatKeepsWhatItIsTold(
        mailThatBringsNews({ on: true, wish: '' }, { on: true, wish: 'No ads' })
      )
      render(<SettingsModal />)
      await openConnectors()
      const field = wordsField('work@acme.test')
      typeAndPause(field, WORDS)
      expect(api.setInbox).not.toHaveBeenCalled()

      await leave(field)
      expect(api.setInbox.mock.calls).toEqual([['m1', { wish: WORDS }]])

      if (useStore.getState().settingsOpen) await pressEsc(window)
      expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull()
      expect(api.setInbox).toHaveBeenCalledTimes(1)

      await openConnectors()
      expect(wordsField('work@acme.test').value).toBe(WORDS)
      expect(wordsField('personal@acme.test').value).toBe('No ads')
    }
  )

  it('words typed on after Enter stay when the save of the first part comes back late, and leaving the field saves them all', async () => {
    const api = installMockApi(mailThatBringsNews({ on: true, wish: '' }, { on: true, wish: '' }))
    render(<ConnectorsPane />)
    await screen.findByText('work@acme.test')
    const field = wordsField('work@acme.test')
    act(() => field.focus())
    fireEvent.change(field, { target: { value: 'Only mail' } })
    await doing(() => void fireEvent.keyDown(field, { key: 'Enter' }))
    fireEvent.change(field, { target: { value: WORDS } })
    await doing(() =>
      api.push(mailThatBringsNews({ on: true, wish: 'Only mail' }, { on: true, wish: '' }))
    )
    expect(field.value).toBe(WORDS)

    await doing(() => field.blur())
    expect(api.setInbox.mock.calls).toEqual([
      ['m1', { wish: 'Only mail' }],
      ['m1', { wish: WORDS }]
    ])
  })

  it('switching to another app in the middle of a sentence saves nothing; the whole sentence is saved once the owner is back and leaves the field', async () => {
    const api = installApiThatKeepsWhatItIsTold(
      mailThatBringsNews({ on: true, wish: '' }, { on: true, wish: '' })
    )
    render(<ConnectorsPane />)
    await screen.findByText('work@acme.test')
    const field = wordsField('work@acme.test')
    act(() => field.focus())
    fireEvent.change(field, { target: { value: 'Only mail' } })
    const theWindowLosesFocusButTheFieldStaysActive = (): void => void fireEvent.blur(field)
    await doing(theWindowLosesFocusButTheFieldStaysActive)
    expect(document.activeElement).toBe(field)
    expect(api.setInbox).not.toHaveBeenCalled()

    fireEvent.change(field, { target: { value: WORDS } })
    await doing(() => field.blur())
    expect(api.setInbox.mock.calls).toEqual([['m1', { wish: WORDS }]])
  })

  it.each([
    { key: 'Enter', keyCode: 13, leavesSettingsOpen: true },
    { key: 'Escape', keyCode: 27, leavesSettingsOpen: false }
  ])(
    'an $key that only ends what an input method is composing in the words saves nothing and closes nothing; the next one does its work',
    async ({ key, keyCode, leavesSettingsOpen }) => {
      const api = installApiThatKeepsWhatItIsTold(
        mailThatBringsNews({ on: true, wish: '' }, { on: false, wish: '' })
      )
      render(<SettingsModal />)
      await openConnectors()
      const field = wordsField('work@acme.test')
      const settingsShown = (): boolean =>
        screen.queryByRole('dialog', { name: 'Settings' }) !== null
      fireEvent.change(field, { target: { value: '只要安的信' } })
      await doing(() => void fireEvent.keyDown(field, { key, keyCode: 229, isComposing: true }))
      expect(settingsShown()).toBe(true)
      expect(api.setInbox).not.toHaveBeenCalled()

      await doing(() => void fireEvent.keyDown(field, { key, keyCode }))
      expect(settingsShown()).toBe(leavesSettingsOpen)
      expect(api.setInbox.mock.calls).toEqual([['m1', { wish: '只要安的信' }]])
    }
  )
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
