// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { InboxWords } from '@shared/inbox'
import { Inbox } from '@plugins/inbox/main/inbox'
import { InboxPage } from '@plugins/inbox/renderer/Inbox'
import { useStore } from '@renderer/store'

beforeEach(() => vi.stubGlobal('matchMedia', () => ({ matches: true })))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function shownFor(titles: string[], words: InboxWords): string {
  const inbox = new Inbox({
    now: () => Date.now(),
    startSession: async () => ({ ok: false, why: 'unused' }),
    notifyHighCard: () => {},
    changed: () => {}
  })
  const source = inbox.register({ id: 'mail', name: 'Mail' })
  for (const title of titles) source.post({ key: title, title, level: 'normal' })
  source.say(words)
  Object.defineProperty(window, 'api', { configurable: true, value: { inbox } })
  useStore.setState({ inbox: inbox.snapshot() })
  const { container } = render(<InboxPage />)
  return container.querySelector('.ibx-list')!.textContent!
}

it('a source’s line above stands before the first card and its line below after the last one', () => {
  const shown = shownFor(['Mail from Ann', 'Mail from Bob'], {
    above: '3 new things not ranked yet',
    below: '12 more things wait behind these 2'
  })
  const inOrder = [
    '3 new things not ranked yet',
    'Mail from Ann',
    'Mail from Bob',
    '12 more things wait behind these 2'
  ].map((text) => shown.indexOf(text))
  expect(inOrder).not.toContain(-1)
  expect(inOrder).toEqual([...inOrder].sort((a, b) => a - b))
})

it('the Sort menu says that Priority puts the most important first', () => {
  shownFor(['Mail from Ann'], {})
  fireEvent.click(screen.getByRole('button', { name: /Priority/ }))
  expect(screen.getByText('Most important first')).toBeTruthy()
})

it('with no card there is only the line above, or "All clear." when nothing is said', () => {
  expect(shownFor([], { above: '3 new things not ranked yet' })).toContain(
    '3 new things not ranked yet'
  )
  expect(screen.queryByText('All clear.')).toBeNull()
  cleanup()
  expect(shownFor([], {})).toBe('All clear.')
})
