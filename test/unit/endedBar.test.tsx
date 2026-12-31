// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'

const canStartAgain = vi.fn<(tabId: string) => Promise<boolean>>()
vi.mock('../../src/renderer/src/store', () => ({
  endedTabCanStartAgain: canStartAgain,
  useStore: { getState: () => ({}) }
}))
const { EndedBar } = await import('../../src/renderer/src/components/EndedBar')

afterEach(cleanup)

it('the bar above an ended session offers to start it again only when it can be started again', async () => {
  canStartAgain.mockResolvedValue(true)
  const { unmount } = render(<EndedBar tabId="t1" why="It ended" />)
  await screen.findByRole('button', { name: 'Start again ⇧⌘R' })
  unmount()

  canStartAgain.mockClear()
  canStartAgain.mockResolvedValue(false)
  render(<EndedBar tabId="t2" why="It ended" />)
  await waitFor(() => expect(canStartAgain).toHaveBeenCalledWith('t2'))
  await canStartAgain.mock.results[0].value
  expect(screen.getByRole('status').textContent).toContain('It ended')
  expect(screen.queryByRole('button')).toBeNull()
})
