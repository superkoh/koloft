// @vitest-environment jsdom
process.env.TZ = 'UTC'

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, cleanup, act, fireEvent } from '@testing-library/react'
import type { AccountView } from '../../src/shared/types'

vi.mock('../../src/renderer/src/components/settings/GitAccountsSection', () => ({
  GitAccountsSection: () => null
}))

const PINNED = './usage-drawn'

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

let shown: AccountView[] = []
let answerReset: () => Promise<string> = () => Promise.resolve('reset')
let pushAccounts: (next: AccountView[]) => void = () => {}
const accounts = {
  list: () => Promise.resolve(shown),
  onUpdate: (cb: (next: AccountView[]) => void) => {
    pushAccounts = cb
    return () => {}
  },
  probe: () => Promise.resolve(shown),
  heldSignInFailure: () => Promise.resolve(null),
  onSignInProgress: () => () => {},
  act: () => answerReset()
}
const rest = anyApi() as Record<string, unknown>
;(window as unknown as { api: unknown }).api = new Proxy(
  {},
  {
    get: (_t, k) => (k === 'accounts' ? accounts : rest[k as string])
  }
)

const { ACCOUNT_SETS, FALLBACK_WITH_ONE_SIGNED_OUT, NOW } = await import('./helpers/usageMatrix')
const { TopbarUsage } = await import('../../src/renderer/src/components/TopbarUsage')
const { AccountsPane } = await import('../../src/renderer/src/components/settings/AccountsPane')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) await act(() => new Promise<void>((r) => setTimeout(r, 0)))
}

function withTextPiecesMarked(el: Element | null): string {
  if (!el) return '(none)'
  const copy = el.cloneNode(true) as Element
  const walk = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) n.textContent = `⟨${n.textContent}⟩`
  return copy.outerHTML.replaceAll('><', '>\n<')
}

async function openTopBar(set: AccountView[]): Promise<boolean> {
  shown = set
  render(<TopbarUsage />)
  await settle()
  const pill = document.querySelector('button.tbu')
  if (!pill) return false
  fireEvent.click(pill)
  await settle()
  return true
}

async function topBar(set: AccountView[]): Promise<string[]> {
  const open = await openTopBar(set)
  const out = open
    ? [
        '== the pill',
        withTextPiecesMarked(document.querySelector('button.tbu')),
        '== its panel',
        withTextPiecesMarked(document.querySelector('.tbu-pop'))
      ]
    : ['== no pill']
  cleanup()
  return out
}

const OUTCOMES = ['reset', 'nothingToReset', 'noCredit', 'alreadyRedeemed', 'failed']

function readAgainAfterTheReset(a: AccountView): AccountView {
  if (!a.limits) return a
  return {
    ...a,
    limits: {
      ...a.limits,
      reached: false,
      windows: a.limits.windows.map((w) => ({ ...w, used: 0 })),
      resets: { available: 0 }
    }
  }
}

function rowAt(index: number): Element | null {
  return document.querySelectorAll('.tbu-pop .tbu-row')[index] ?? null
}

async function resetFlow(set: AccountView[], offered: number, outcome: string): Promise<string[]> {
  await openTopBar(set)
  let answer: (v: string) => void = () => {}
  answerReset = () => new Promise<string>((r) => (answer = r))
  const button = document.querySelectorAll('.tbu-pop button.acct-relogin')[offered]
  const index = [...document.querySelectorAll('.tbu-pop .tbu-row')].indexOf(
    button.closest('.tbu-row')!
  )
  const shots = [`== reset offered on row ${index}, answered ${outcome}`]
  fireEvent.click(button)
  shots.push('-- asked', withTextPiecesMarked(rowAt(index)))
  fireEvent.click(document.querySelector('.tbu-pop .acct-confirm button.danger')!)
  shots.push('-- using', withTextPiecesMarked(rowAt(index)))
  act(() => pushAccounts(set.map(readAgainAfterTheReset)))
  await settle()
  shots.push('-- read again while using', withTextPiecesMarked(rowAt(index)))
  answer(outcome)
  await settle()
  shots.push('-- answered', withTextPiecesMarked(rowAt(index)))
  cleanup()
  return shots
}

async function resetFlows(set: AccountView[]): Promise<string[]> {
  const offered = (await openTopBar(set))
    ? document.querySelectorAll('.tbu-pop button.acct-relogin').length
    : 0
  cleanup()
  const shots: string[] = []
  for (let row = 0; row < offered; row++)
    for (const outcome of OUTCOMES) shots.push(...(await resetFlow(set, row, outcome)))
  return shots
}

async function accountRows(set: AccountView[]): Promise<string[]> {
  shown = set
  const { container } = render(<AccountsPane />)
  await settle()
  const rows = [...container.querySelectorAll('.acct-row')].map(withTextPiecesMarked)
  cleanup()
  return ['== account rows on the accounts page', ...rows]
}

async function drawn(set: AccountView[]): Promise<string> {
  return (
    [...(await topBar(set)), ...(await accountRows(set)), ...(await resetFlows(set))].join('\n') +
    '\n'
  )
}

describe('usage drawn from each agent’s shape is the page pinned from the drawing it replaced', () => {
  for (const [name, set] of Object.entries(ACCOUNT_SETS)) {
    it(`top bar pill and panel, account rows, every answer to a saved reset: ${name}`, async () => {
      await expect(await drawn(set)).toMatchFileSnapshot(`${PINNED}/${name}.txt`)
    })
  }

  it('the sets reach every state the pinned pages are meant to cover', async () => {
    await openTopBar(ACCOUNT_SETS.everyAgent)
    const pop = document.querySelector('.tbu-pop')!.outerHTML
    for (const seen of [
      'no 5-hour limit',
      ' soon"',
      'reset due',
      'no reset time',
      'allowance spent',
      'cached 20m',
      'Use a reset',
      'Probe failed: model unavailable',
      'Gemini Models · 7d resets'
    ])
      expect(pop).toContain(seen)
    cleanup()
    for (const fallback of ['claudeFallback', 'codexFallback', 'agyFallback'])
      expect((await topBar(ACCOUNT_SETS[fallback])).join('')).toContain('metered fallback active')
  })
})

describe('the metered fallback bar', () => {
  for (const [agent, set] of Object.entries(FALLBACK_WITH_ONE_SIGNED_OUT)) {
    it(`lights when one ${agent} subscription is signed out and the other is at its limit, and its hover text does not call every subscription walled`, async () => {
      shown = set
      render(<TopbarUsage />)
      await settle()
      const bars = [...document.querySelectorAll('.tbu-bar[title*="metered fallback"]')]
      expect(bars.map((b) => b.getAttribute('title'))).toEqual([
        'No subscription can be used right now — metered fallback active'
      ])
    })
  }
})
