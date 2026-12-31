// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { create } from 'zustand'

const { canStartAgain } = vi.hoisted(() => ({
  canStartAgain: vi.fn<(tabId: string) => Promise<boolean>>()
}))
const useStore = create(() => ({
  accounts: [] as string[],
  settings: { sessionMethods: { enabled: { claude: false } } }
}))
vi.mock('../../src/renderer/src/store', () => ({ endedTabCanStartAgain: canStartAgain, useStore }))
const { EndedBar } = await import('../../src/renderer/src/components/EndedBar')

afterEach(cleanup)

const startAgain = (): Promise<HTMLElement> =>
  screen.findByRole('button', { name: 'Start again ⇧⌘R' })

const showsABarWithNoButton = async (): Promise<void> => {
  canStartAgain.mockReset()
  canStartAgain.mockResolvedValue(false)
  render(<EndedBar tabId="t2" why="It ended" />)
  await waitFor(() => expect(canStartAgain).toHaveBeenCalledWith('t2'))
  await act(async () => void (await canStartAgain.mock.results[0].value))
  expect(screen.getByRole('status').textContent).toContain('It ended')
  expect(screen.queryByRole('button')).toBeNull()
}

it('the bar above an ended session offers to start it again only when it can be started again', async () => {
  canStartAgain.mockResolvedValue(true)
  const { unmount } = render(<EndedBar tabId="t1" why="It ended" />)
  await startAgain()
  unmount()
  await showsABarWithNoButton()
})

it.each([
  { what: 'an account was signed in', now: { accounts: ['one'] } },
  {
    what: 'its way to start sessions was switched on',
    now: { settings: { sessionMethods: { enabled: { claude: true } } } }
  }
])('a bar already on screen offers to start again once $what', async ({ now }) => {
  await showsABarWithNoButton()
  canStartAgain.mockResolvedValue(true)
  act(() => useStore.setState(now))
  await startAgain()
})
