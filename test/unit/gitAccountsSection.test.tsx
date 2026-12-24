// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { JSX } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import type { GitAccountView } from '@shared/types'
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
