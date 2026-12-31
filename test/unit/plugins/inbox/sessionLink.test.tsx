// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { WorkspaceRows } from '@shared/types'
import { Inbox } from '@plugins/inbox/main/inbox'
import { InboxPage } from '@plugins/inbox/renderer/Inbox'
import { useStore, type Tab } from '@renderer/store'

const planned: string[] = []

beforeEach(() => {
  planned.length = 0
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const tab = (more: Partial<Tab>): Tab => ({
  id: 't1',
  kind: 'claude',
  title: 'Fix it',
  cwd: '/ws/shop',
  alive: true,
  ...more
})

const sidebarWith = (id: string): WorkspaceRows[] =>
  [
    {
      workspace: { path: '/ws/shop', missing: false, isGit: true, hasHistory: true },
      rows: [{ id, backendId: 'claude', title: 'Renamed since', mtime: 1, running: false }]
    }
  ] as unknown as WorkspaceRows[]

async function pressTheLinkTo(
  session: string,
  now: { tabs: Tab[]; workspaceRows: WorkspaceRows[] }
): Promise<void> {
  const inbox = new Inbox({
    now: () => Date.now(),
    startSession: async () => ({ ok: false, why: 'unused' }),
    notifyHighCard: () => {},
    changed: () => {}
  })
  const source = inbox.register({ id: 'mail', name: 'Mail' })
  source.post({ key: 'm1', title: 'Mail from Ann', level: 'normal' })
  source.withdraw('m1', 'On it: “Fix it”', { sessionRef: session, title: 'Fix it' })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      inbox: { answering: () => {}, clearNotes: () => {} },
      sessions: {
        list: async () => [],
        resumePlan: async (id: string) => {
          planned.push(id)
          return { action: 'unavailable', reason: 'not-found' }
        }
      }
    }
  })
  useStore.setState({ inbox: inbox.snapshot(), sessions: [], activeTabId: null, ...now })
  render(<InboxPage />)
  fireEvent.click(screen.getByRole('button', { name: /^Done/ }))
  fireEvent.click(screen.getByRole('button', { name: /Open “Fix it”/ }))
}

it('the link of a card whose session sleeps goes to its tab and wakes it', async () => {
  await pressTheLinkTo('asleep', {
    tabs: [tab({ sessionId: 'asleep', asleep: true })],
    workspaceRows: []
  })
  await vi.waitFor(() => expect(planned).toEqual(['asleep']))
  expect(useStore.getState().activeTabId).toBe('t1')
})

it('the link of a card whose session was closed, or whose tab was switched to another one with /resume, opens that session again from its row in the sidebar, whatever it is called now', async () => {
  await pressTheLinkTo('left', {
    tabs: [tab({ sessionId: 'the one picked with /resume' })],
    workspaceRows: sidebarWith('left')
  })
  await vi.waitFor(() => expect(planned).toEqual(['left']))
  expect(useStore.getState().activeTabId).not.toBe('t1')
})

it('the link of a card whose session is not in the sidebar any more says so', async () => {
  const showToast = vi.spyOn(useStore.getState(), 'showToast')
  await pressTheLinkTo('gone', { tabs: [], workspaceRows: sidebarWith('another') })
  await vi.waitFor(() =>
    expect(showToast).toHaveBeenCalledWith('That session is not in the sidebar any more.')
  )
  expect(planned).toEqual([])
})
