// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  ConnectorAccountView,
  ConnectorServiceView,
  ConnectorsSnapshot
} from '@core/connector/types'
import { registerSettings } from '@core/settings'
import { PLUGINS } from '@plugins/list'
import { PLUGIN_SETTINGS } from '@plugins/settings'
import type { GmailInboxSettings } from '@plugins/gmail/shared/settings'
import type { Settings } from '@shared/types'
import { InboxPane } from '../../../../src/renderer/src/components/settings/InboxPane'
import { useStore } from '../../../../src/renderer/src/store'

const NOW = Date.UTC(2026, 11, 29, 9)
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60_000
const WORK = 'sam.shop@example.com'
const HOME = 'sam.home@example.com'
const WHAT_IT_DOES =
  'Koloft reads the mails in the inbox of each one that is on, and sends them to your signed-in AI tools to find what needs you. It changes nothing in Gmail.'

const mailbox = (label: string, connectorId = 'gmail'): ConnectorAccountView => ({
  id: `id of ${label}`,
  connectorId,
  label,
  status: 'ok',
  offline: false,
  usedBy: []
})
const service = (id: string, accounts: ConnectorAccountView[]): ConnectorServiceView => ({
  id,
  name: id,
  does: '',
  verb: id,
  mandatory: false,
  needs: [],
  supportsGuidedSetup: false,
  accounts
})
const connected = (...labels: string[]): ConnectorsSnapshot => ({
  services: [
    service('other', [mailbox('someone@other.test', 'other')]),
    service(
      'gmail',
      labels.map((label) => mailbox(label))
    )
  ],
  bindings: {}
})

interface Page {
  saved: GmailInboxSettings[]
  nowConnected(...labels: string[]): void
  nowHidden(...labels: string[]): void
}

async function openThePage(
  labels: string[],
  given: { on?: GmailInboxSettings['accounts']; hidden?: string[] } = {}
): Promise<Page> {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  const saved: GmailInboxSettings[] = []
  let tellConnected!: (now: ConnectorsSnapshot) => void
  let tellHidden!: (now: string[]) => void
  const ids = (of: string[]): string[] => of.map((label) => mailbox(label).id)
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      settings: {
        set: async ({ gmailInbox }: Partial<Settings>) => void saved.push(gmailInbox!)
      },
      gitAccounts: { list: async () => [], onUpdate: () => () => {} },
      github: {
        inboxRepositories: async () => ({ listed: [], cannotBeTold: [] }),
        onInboxRepositories: () => () => {}
      },
      connectors: {
        list: async () => connected(...labels),
        onUpdate: (listener: typeof tellConnected) => {
          tellConnected = listener
          return () => {}
        }
      },
      gmail: {
        allMailHidden: async () => ids(given.hidden ?? []),
        onAllMailHidden: (listener: typeof tellHidden) => {
          tellHidden = listener
          return () => {}
        }
      }
    }
  })
  useStore.setState({
    settings: { ...useStore.getState().settings, gmailInbox: { accounts: given.on ?? [] } }
  })
  await act(async () => void render(<InboxPane />))
  return {
    saved,
    nowConnected: (...now) => act(() => tellConnected(connected(...now))),
    nowHidden: (...now) => act(() => tellHidden(ids(now)))
  }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const mailboxSwitches = (): Record<string, boolean> =>
  Object.fromEntries(
    screen
      .queryAllByRole<HTMLInputElement>('switch', { name: /@/ })
      .map((s) => [s.getAttribute('aria-label')!, s.checked])
  )
const press = (name: string): void => void fireEvent.click(screen.getByRole('switch', { name }))
const howToShowAllMail = (): HTMLElement[] => screen.queryAllByText(/tick “Show in IMAP”/)

describe('Gmail in Settings ▸ Inbox', () => {
  it('has a switch for each connected mailbox, all off at first, and says what is read and where it goes', async () => {
    await openThePage([WORK, HOME])
    expect(screen.getByText('Gmail')).toBeTruthy()
    expect(mailboxSwitches()).toEqual({ [WORK]: false, [HOME]: false })
    expect(screen.getByText(WHAT_IT_DOES)).toBeTruthy()
    expect(screen.queryByText('No mailbox connected yet.')).toBeNull()
  })

  it('with no mailbox connected says so and leads to Connectors; one connected meanwhile shows up, off', async () => {
    const { nowConnected } = await openThePage([])
    expect(mailboxSwitches()).toEqual({})
    expect(screen.getByText('No mailbox connected yet.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Connectors/ }))
    expect(useStore.getState().settingsPane).toBe('connectors')

    nowConnected(WORK)
    expect(mailboxSwitches()).toEqual({ [WORK]: false })
    expect(screen.queryByText('No mailbox connected yet.')).toBeNull()
  })

  it('turning one on saves that it counts from 30 days ago, turning one off forgets it, and the other one keeps its own day', async () => {
    const home = { id: mailbox(HOME).id, since: 5 }
    const { saved } = await openThePage([WORK, HOME], { on: [home] })
    expect(mailboxSwitches()).toEqual({ [WORK]: false, [HOME]: true })
    press(WORK)
    const work = { id: mailbox(WORK).id, since: NOW - THIRTY_DAYS_MS }
    expect(saved).toEqual([{ accounts: [home, work] }])
    expect(mailboxSwitches()).toEqual({ [WORK]: true, [HOME]: true })
    press(HOME)
    expect(saved.at(-1)).toEqual({ accounts: [work] })
    expect(mailboxSwitches()).toEqual({ [WORK]: true, [HOME]: false })
  })

  it('a mailbox that is on and whose All Mail is hidden says in its own row how to show it, as long as it is hidden', async () => {
    const on = [WORK, HOME].map((label) => ({ id: mailbox(label).id, since: 1 }))
    const { nowHidden } = await openThePage([WORK, HOME], { on, hidden: [HOME] })
    expect(howToShowAllMail()).toHaveLength(1)
    const [row] = howToShowAllMail().map((note) => note.closest('.acct-row')!)
    expect(row.querySelector('[role=switch]')?.getAttribute('aria-label')).toBe(HOME)
    expect(row.textContent).toMatch(/Settings ▸ See all settings ▸ Labels.*All Mail/)
    nowHidden()
    expect(howToShowAllMail()).toEqual([])
    nowHidden(WORK)
    expect(howToShowAllMail()).toHaveLength(1)
    press(WORK)
    expect(howToShowAllMail()).toEqual([])
  })
})

it('what was saved about mailboxes in the Inbox: nothing, or something broken, reads as none on; what is still good is kept', () => {
  const read = (gmailInbox: unknown): unknown =>
    registerSettings(PLUGINS, PLUGIN_SETTINGS).clean({ gmailInbox }).gmailInbox
  for (const broken of [undefined, null, 'on', 7, [], { accounts: 'all' }])
    expect(read(broken)).toEqual({ accounts: [] })
  expect(
    read({ accounts: [{ id: 'a', since: 3 }, { id: 'b' }, 7, null, { since: 1 }, 'c'] })
  ).toEqual({ accounts: [{ id: 'a', since: 3 }] })
})
