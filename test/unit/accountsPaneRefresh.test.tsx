// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, act, fireEvent, screen } from '@testing-library/react'
import type { AccountView } from '../../src/shared/types'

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

const WORK: AccountView = {
  name: 'work',
  kind: 'codex-home',
  enabled: true,
  fable: 'unknown',
  status: 'ok',
  addedAt: 0
}
const probes: ((v: unknown[]) => void)[] = []
const looksForTheProgramsAgain: boolean[] = []
const accounts = {
  list: () => Promise.resolve([WORK]),
  onUpdate: () => () => {},
  probe: (recheck?: boolean) => {
    looksForTheProgramsAgain.push(recheck === true)
    return new Promise<unknown[]>((resolve) => probes.push(resolve))
  },
  heldSignInFailure: () => Promise.resolve(null),
  onSignInProgress: () => () => {}
}
const rest = anyApi() as Record<string, unknown>
;(window as unknown as { api: unknown }).api = new Proxy(
  {},
  { get: (_t, k) => (k === 'accounts' ? accounts : rest[k as string]) }
)

const { AccountsPane } = await import('../../src/renderer/src/components/settings/AccountsPane')
const { SettingsModal } = await import('../../src/renderer/src/components/settings/SettingsModal')
const { TopbarUsage } = await import('../../src/renderer/src/components/TopbarUsage')
const { useStore } = await import('../../src/renderer/src/store')

afterEach(() => {
  cleanup()
  probes.length = 0
  looksForTheProgramsAgain.length = 0
  vi.useRealTimers()
})

describe('Settings ▸ Accounts Refresh usage', () => {
  it('a second refresh started while the first one still reads “Updated” stays busy until its own read ends', async () => {
    vi.useFakeTimers()
    render(<AccountsPane />)
    const button = (): HTMLButtonElement =>
      screen.getByRole('button', { name: /Refresh usage|Refreshing|Updated/ })

    fireEvent.click(button())
    await act(async () => probes[0]([]))
    expect(button().textContent).toContain('Updated')

    await act(async () => vi.advanceTimersByTime(1000))
    fireEvent.click(button())
    expect(button().textContent).toContain('Refreshing')

    await act(async () => vi.advanceTimersByTime(2000))
    expect(button().textContent).toContain('Refreshing')
    expect(button().disabled).toBe(true)

    await act(async () => probes[1]([]))
    expect(button().textContent).toContain('Updated')
  })
})

describe('a read of every account’s usage looks for the agents’ programs again only when a person presses for it', () => {
  it.each([
    {
      what: 'opening Settings ▸ Accounts does not, its Refresh usage does',
      open: async () => {
        render(<SettingsModal />)
        await act(async () => useStore.getState().setSettingsOpen(true))
      },
      press: 'Refresh usage'
    },
    {
      what: 'opening the usage popover does not, its Probe now does',
      open: async () => {
        render(<TopbarUsage />)
        fireEvent.click(await screen.findByRole('button'))
      },
      press: /^Probe now/
    }
  ])('$what', async ({ open, press }) => {
    await open()
    expect(looksForTheProgramsAgain).toEqual([false])
    await act(async () => probes[0]([WORK]))
    fireEvent.click(screen.getByRole('button', { name: press }))
    expect(looksForTheProgramsAgain).toEqual([false, true])
  })
})
