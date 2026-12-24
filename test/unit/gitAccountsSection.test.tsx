// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { JSX } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { GitAccountView, GitLoginProgress, GitLoginStart } from '@shared/types'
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
  Element.prototype.scrollIntoView = scrollIntoView
  useStore.setState({ settingsOpen: false, settingsPane: null, settingsFocus: null })
})

it("Settings ▸ Connectors, opened from a card after a remote workspace's panel had opened it on its machine, shows This Mac and the account that expired there", async () => {
  render(<SettingsWhileOpen />)
  act(() => useStore.getState().openGitAccounts(undefined, MACHINE))
  await waitFor(() => expect(screen.getByText('carol')).toBeTruthy())
  expect(screen.queryByText('bob')).toBeNull()
  act(() => useStore.getState().setSettingsOpen(false))

  act(() => useStore.getState().openSettingsPane('connectors'))
  await waitFor(() => expect(screen.getByText('NEEDS SIGN-IN AGAIN')).toBeTruthy())
  expect(screen.getByText('bob')).toBeTruthy()
  expect(screen.queryByText('carol')).toBeNull()
  expect(screen.getByRole('button', { name: 'This Mac' }).getAttribute('aria-pressed')).toBe('true')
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
