// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { inboxSourcesOf, type LineSource } from '@core/inboxLine'
import { INBOX_LINE_SOURCE, type InboxSettings } from '@shared/inboxSettings'
import type { Settings } from '@shared/types'
import { SettingsModal } from '../../src/renderer/src/components/settings/SettingsModal'
import { useStore } from '../../src/renderer/src/store'

const PLUGIN_BLOCK = 'Repositories that count'

vi.mock('@plugins/uis', async (importOriginal) => {
  const { fill } = await import('@core/ui')
  const { INBOX_SETTINGS } = await import('../../src/renderer/src/slots')
  const { PLUGIN_UIS } = await importOriginal<typeof import('@plugins/uis')>()
  return {
    PLUGIN_UIS: {
      ...PLUGIN_UIS,
      github: { ...PLUGIN_UIS.github, fills: [fill(INBOX_SETTINGS, () => <p>{PLUGIN_BLOCK}</p>)] }
    }
  }
})

const WORDS = 'Customers before my own projects'
const A_LONG_PAUSE_MS = 60_000
const AS_BEFORE: InboxSettings = { matters: '', cards: 30, dismissedComeBack: 'after-7-days' }

let saved: InboxSettings[]

const servicesFeedTheInbox = (feeds: boolean): void =>
  act(() =>
    useStore.setState({
      inbox: { cards: [], ready: feeds ? [INBOX_LINE_SOURCE.id] : [], words: [] }
    })
  )

beforeEach(() => {
  saved = []
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      settings: {
        set: async ({ inbox }: Partial<Settings>) => {
          if (inbox) saved.push(inbox)
        }
      },
      accounts: {
        probe: async () => [],
        list: async () => [],
        onUpdate: () => () => {},
        onSignInProgress: () => () => {},
        heldSignInFailure: async () => null
      },
      sessions: { backends: async () => [], onToolsChanged: () => () => {} }
    }
  })
  useStore.setState({
    settingsOpen: false,
    settingsPane: null,
    settings: { ...useStore.getState().settings, inbox: AS_BEFORE }
  })
  servicesFeedTheInbox(true)
  render(<SettingsModal />)
})

afterEach(cleanup)

const doing = (what: () => void): Promise<void> => act(async () => what())
const openInboxSettings = (): Promise<void> =>
  doing(() => useStore.getState().openSettingsPane('inbox'))
const pressKey = (on: Element | Window, key: string, more = {}): Promise<void> =>
  doing(() => void fireEvent.keyDown(on, { key, ...more }))
const settingsShown = (): boolean => screen.queryByRole('dialog', { name: 'Settings' }) !== null
const field = (name: string): HTMLInputElement =>
  screen.getByRole<HTMLInputElement>('textbox', { name })
const whatMatters = (): HTMLInputElement => field('What matters to you')
const howManyCards = (): HTMLInputElement => field('Cards in the Inbox')
const type = (into: HTMLInputElement, value: string): void => {
  act(() => into.focus())
  fireEvent.change(into, { target: { value } })
}

describe('Settings ▸ Inbox', () => {
  it('is in Settings only once a service feeds the Inbox, with what each plugin adds to it', async () => {
    servicesFeedTheInbox(false)
    await doing(() => useStore.getState().setSettingsOpen(true))
    expect(screen.getByRole('tab', { name: 'Connectors' })).toBeTruthy()
    expect(screen.queryByRole('tab', { name: 'Inbox' })).toBeNull()

    servicesFeedTheInbox(true)
    fireEvent.click(screen.getByRole('tab', { name: 'Inbox' }))
    expect(screen.getByRole('heading', { name: 'Inbox' })).toBeTruthy()
    expect(screen.getByText(PLUGIN_BLOCK)).toBeTruthy()
  })

  it.each<[string, () => Promise<void>]>([
    ['clicks elsewhere', () => doing(() => whatMatters().blur())],
    ['closes Settings with Esc', () => pressKey(whatMatters(), 'Escape')],
    [
      'quits Koloft with the caret still there',
      () => doing(() => void window.dispatchEvent(new Event('pagehide')))
    ]
  ])(
    'the words about what matters are saved once, when the owner %s, not while they type or pause, and are there the next time',
    async (_how, leave) => {
      await openInboxSettings()
      vi.useFakeTimers()
      try {
        for (let typed = 1; typed <= WORDS.length; typed++)
          type(whatMatters(), WORDS.slice(0, typed))
        act(() => void vi.advanceTimersByTime(A_LONG_PAUSE_MS))
      } finally {
        vi.useRealTimers()
      }
      expect(saved).toEqual([])

      await leave()
      expect(saved).toEqual([{ ...AS_BEFORE, matters: WORDS }])
      if (settingsShown()) await pressKey(window, 'Escape')
      expect(settingsShown()).toBe(false)
      expect(saved).toHaveLength(1)

      await openInboxSettings()
      expect(whatMatters().value).toBe(WORDS)
    }
  )

  it('switching to another app in the middle of a sentence saves nothing, and an Esc that only ends what an input method composes neither saves nor closes', async () => {
    await openInboxSettings()
    type(whatMatters(), '客户的事')
    const theWindowLosesFocusButTheFieldStaysActive = (): void => void fireEvent.blur(whatMatters())
    await doing(theWindowLosesFocusButTheFieldStaysActive)
    expect(document.activeElement).toBe(whatMatters())
    await pressKey(whatMatters(), 'Escape', { isComposing: true, keyCode: 229 })
    expect(settingsShown()).toBe(true)
    expect(saved).toEqual([])

    type(whatMatters(), '客户的事最先')
    await doing(() => whatMatters().blur())
    expect(saved).toEqual([{ ...AS_BEFORE, matters: '客户的事最先' }])
  })

  it.each([
    ['a number is saved', '5', 5],
    ['more than 200 becomes 200', '999', 200],
    ['an emptied field changes nothing', '', 30],
    ['a word changes nothing', 'abc', 30]
  ])('Cards in the Inbox, 30 before: %s', async (_what, typed, cards) => {
    await openInboxSettings()
    expect(howManyCards().value).toBe('30')
    type(howManyCards(), typed)
    await pressKey(howManyCards(), 'Enter')
    await doing(() => howManyCards().blur())
    expect(useStore.getState().settings.inbox).toEqual({ ...AS_BEFORE, cards })
    expect(howManyCards().value).toBe(String(cards))
  })

  it('Bring back dismissed cards: Never is saved at once and leaves the other settings alone', async () => {
    await openInboxSettings()
    const picked = (): string[] =>
      screen.getAllByRole('button', { pressed: true }).map((b) => b.textContent!)
    expect(picked()).toEqual(['After 7 days'])
    await doing(() => screen.getByRole('button', { name: 'Never' }).click())
    expect(picked()).toEqual(['Never'])
    expect(saved).toEqual([{ ...AS_BEFORE, dismissedComeBack: 'never' }])
  })
})

it('a plugin feeds the Inbox by giving back an inboxSource from its start; the others feed nothing', () => {
  const code = { id: 'code', name: 'Code' } as LineSource
  expect(
    inboxSourcesOf({
      todo: undefined,
      github: { followSwitch: () => {}, inboxSource: code },
      x: {}
    })
  ).toEqual([code])
})
