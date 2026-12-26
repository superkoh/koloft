// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { InboxCardInput } from '@shared/inbox'
import { Inbox } from '@plugins/inbox/main/inbox'
import type { InboxSourceHandle } from '@plugins/inbox/api'
import { InboxPage } from '@plugins/inbox/renderer/Inbox'
import { useStore } from '@renderer/store'

const MAIL: InboxCardInput = {
  key: 'm1',
  title: 'Mail from Ann',
  level: 'normal',
  blocks: [
    {
      type: 'choice',
      id: 'q',
      questions: [
        {
          id: 'how',
          text: 'How to answer?',
          multi: false,
          ownAnswer: false,
          options: [
            { id: 'yes', label: 'Say yes' },
            { id: 'no', label: 'Say no' }
          ]
        }
      ]
    },
    { type: 'input', id: 'note', placeholder: 'Optional note' }
  ],
  actions: [
    {
      id: 'reply',
      label: 'Write a reply',
      takes: ['q', 'note'],
      run: { type: 'new-session', task: 'Reply. {answer:q} {answer:note}' }
    },
    { id: 'file', label: 'File it', run: { type: 'new-session', task: 'File it' } }
  ]
}

let clock: number
let tasks: string[]
let inbox: Inbox
let source: InboxSourceHandle

beforeEach(() => {
  clock = Date.now()
  tasks = []
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  inbox = new Inbox({
    now: () => clock,
    startSession: async ({ task }) => {
      tasks.push(task)
      return { ok: false, why: 'No usable account' }
    },
    notifyHighCard: () => {},
    changed: () => useStore.setState({ inbox: structuredClone(inbox.snapshot()) })
  })
  Object.defineProperty(window, 'api', { configurable: true, value: { inbox } })
  source = inbox.register({ id: 'mail', name: 'Mail' })
  source.post(MAIL)
  render(<InboxPage />)
  fireEvent.click(button('Say yes'))
  fireEvent.change(noteBox(), { target: { value: 'be kind' } })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const button = (name: string): HTMLButtonElement => screen.getByRole('button', { name })
const noteBox = (): HTMLInputElement => screen.getByPlaceholderText('Optional note')

it('a card that comes back from Done holds nothing the owner typed or picked before it was closed', () => {
  expect(button('Write a reply').disabled).toBe(false)
  act(() => inbox.dismiss(inbox.all()[0].id))
  expect(screen.queryByText('Mail from Ann')).toBeNull()

  clock += 60_000
  act(() => void source.post(MAIL, { bringBack: true }))
  expect(noteBox().value).toBe('')
  expect(button('Write a reply').disabled).toBe(true)
})

it('a card whose button could not start a session keeps what the owner typed and picked', async () => {
  fireEvent.click(button('Write a reply'))
  await screen.findByText(/No usable account/)
  expect(noteBox().value).toBe('be kind')

  clock += 60_000
  fireEvent.click(button('Write a reply'))
  await vi.waitFor(() => expect(tasks).toHaveLength(2))
  expect(tasks[1]).toContain('Say yes')
  expect(tasks[1]).toContain('be kind')
})
