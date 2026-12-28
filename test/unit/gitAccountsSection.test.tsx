// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { JSX } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { GitAccountView, GitLoginProgress, GitLoginStart, WorkspaceRows } from '@shared/types'
import type { InboxLinkTo } from '../../src/shared/inbox'
import { Inbox } from '../../src/plugins/inbox/main/inbox'
import { InboxPage } from '../../src/plugins/inbox/renderer/Inbox'
import { GitAccountsSection } from '../../src/renderer/src/components/settings/GitAccountsSection'
import { useStore } from '../../src/renderer/src/store'

const MACHINE = 'devbox'

function account(login: string, over: Partial<GitAccountView>): GitAccountView {
  return {
    id: `github.com/${login}`,
    platform: 'github',
    url: 'https://github.com',
    host: 'github.com',
    login,
    default: true,
    status: 'ok',
    addedAt: 1,
    usedBy: [],
    ...over
  }
}

function SettingsWhileOpen(): JSX.Element | null {
  return useStore((s) => s.settingsOpen) ? <GitAccountsSection /> : null
}

const scrollIntoView = Element.prototype.scrollIntoView

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {}
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      inbox: { answering: () => {}, clearNotes: () => {} },
      gitAccounts: {
        list: async () => [
          account('bob', { status: 'expired', expiredAt: 5 }),
          account('carol', { machine: MACHINE })
        ],
        onUpdate: () => () => {},
        check: vi.fn()
      }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Element.prototype.scrollIntoView = scrollIntoView
  useStore.setState({
    settingsOpen: false,
    settingsPane: null,
    settingsFocus: null,
    workspaceRows: []
  })
})

function sidebarHasAWorkspaceOn(host: string): void {
  const workspace: WorkspaceRows['workspace'] = {
    path: `ssh://${host}/home/me/app`,
    missing: false,
    isGit: true,
    hasHistory: false,
    remote: { host, path: '/home/me/app', connected: false }
  }
  act(() => useStore.setState({ workspaceRows: [{ workspace, rows: [] }] }))
}

function inboxWithACardLinkingTo(to: InboxLinkTo): { moveItToDone(): void } {
  const inbox = new Inbox({
    now: () => Date.now(),
    startSession: async () => ({ ok: false, why: 'unused' }),
    notifyHighCard: () => {},
    changed: () => {}
  })
  const show = (): void =>
    act(() => useStore.setState({ inbox: structuredClone(inbox.snapshot()) }))
  const cards = inbox.register({ id: 'git-accounts', name: 'Git accounts' })
  cards.post({
    key: 'k',
    title: 'an account expired',
    level: 'high',
    links: [{ label: 'Open Connectors', to }]
  })
  show()
  return {
    moveItToDone: () => {
      cards.withdraw('k', 'Reconnected')
      show()
    }
  }
}

it("an Inbox card's link to Settings ▸ Connectors shows the accounts of the machine it names while a workspace on it is in the sidebar; once none is, the same link of the card, now in Done, shows This Mac, as does the link of a card that names no machine", async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  render(
    <>
      <InboxPage />
      <SettingsWhileOpen />
    </>
  )
  const showInboxTab = (name: RegExp): void =>
    void fireEvent.click(screen.getByRole('button', { name }))
  const theLinkOpens = async (place: string, itsAccount: string, not: string): Promise<void> => {
    fireEvent.click(screen.getByText(/^Open Connectors/))
    await waitFor(() => expect(screen.getByText(itsAccount)).toBeTruthy())
    expect(screen.queryByText(not)).toBeNull()
    expect(screen.getByRole('button', { name: place }).getAttribute('aria-pressed')).toBe('true')
    expect(useStore.getState().settingsPane).toBe('connectors')
    act(() => useStore.getState().setSettingsOpen(false))
  }

  sidebarHasAWorkspaceOn(MACHINE)
  const card = inboxWithACardLinkingTo({ type: 'settings', pane: 'connectors', machine: MACHINE })
  await theLinkOpens(MACHINE, 'carol', 'bob')

  card.moveItToDone()
  sidebarHasAWorkspaceOn('another-machine')
  showInboxTab(/^Done/)
  await theLinkOpens('This Mac', 'bob', 'carol')

  inboxWithACardLinkingTo({ type: 'settings', pane: 'connectors' })
  showInboxTab(/^Needs you/)
  await theLinkOpens('This Mac', 'bob', 'carol')
})

class OneSignInAtATime {
  startedFor: (string | undefined)[] = []
  tell: (p: GitLoginProgress) => void = () => {}
  private current: object | null = null
  private machineAnswers: (() => void)[] = []

  constructor(private machineIsSlow: boolean) {}

  readonly api = {
    onLoginProgress: (cb: (p: GitLoginProgress) => void) => {
      this.tell = cb
      return () => {}
    },
    loginCancel: () => {
      this.current = null
    },
    loginStart: async (
      _platform: string,
      _url: string,
      _machine?: string,
      again?: string
    ): Promise<GitLoginStart> => {
      if (this.current) return { ok: false, error: 'busy' }
      const mine = (this.current = {})
      this.startedFor.push(again)
      if (this.machineIsSlow) await new Promise<void>((r) => this.machineAnswers.push(r))
      return this.current === mine ? { ok: true } : { ok: false, error: 'busy' }
    }
  }

  machineAnswersEveryone(): void {
    for (const answer of this.machineAnswers.splice(0)) answer()
  }
}

it.each([
  { step: 'open in the browser', machineIsSlow: false },
  { step: 'still getting its machine ready', machineIsSlow: true }
])(
  "Sign in again on bob takes over from alice's sign-in, $step and not closed: it runs for bob, never says another one is running, and closes once he is signed in",
  async ({ machineIsSlow }) => {
    const main = new OneSignInAtATime(machineIsSlow)
    const gitea = (login: string): GitAccountView =>
      account(login, {
        id: `codeberg.org/${login}`,
        platform: 'gitea',
        url: 'https://codeberg.org',
        host: 'codeberg.org',
        status: 'expired',
        expiredAt: 5
      })
    Object.assign(window.api.gitAccounts, main.api, {
      list: async () => [gitea('alice'), gitea('bob')]
    })
    const signInAgain = async (login: string): Promise<void> => {
      const row = (await screen.findByText(login, { selector: '.acct-name' })).closest('.acct-row')
      const button = within(row as HTMLElement).getByRole('button', { name: 'Sign in again' })
      await act(async () => void fireEvent.click(button))
      expect(screen.getByText(`Sign in again ${login}`)).toBeTruthy()
    }
    render(<GitAccountsSection />)
    await signInAgain('alice')
    await signInAgain('bob')
    expect(main.startedFor).toEqual(['alice', 'bob'])
    await act(async () => main.machineAnswersEveryone())
    act(() => main.tell({ phase: 'browser', url: 'https://codeberg.org/login' }))

    expect(screen.getByText('Sign in again bob')).toBeTruthy()
    expect(screen.getByText('Finish signing in in your browser.')).toBeTruthy()
    expect(screen.queryByText('Another sign-in is already running.')).toBeNull()

    act(() => main.tell({ phase: 'saved', login: 'bob' }))
    expect(screen.queryByText('Sign in again bob')).toBeNull()
  }
)
