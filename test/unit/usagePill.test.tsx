// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import type {
  AccountView,
  SignInFolderKind,
  WindowLimits,
  UsageSnapshot
} from '../../src/shared/types'
import { CAP, STALE_MS } from '../../src/shared/accountUsage'
import { HomeAccountPicker } from '../../src/agents/kit/main/homeAccountPicker'
import { FABLE_STOP } from '../../src/agents/claude/shared/usageMeters'
import {
  ShapePill,
  groupsSpoken,
  shownGroups
} from '../../src/renderer/src/components/usageFromShape'
import { usage as claudeUsage } from '../../src/agents/claude/renderer/usage'

const NOW_SEC = 1_700_000_000
const NOW_MS = NOW_SEC * 1000

afterEach(cleanup)

function snap(p: Partial<UsageSnapshot>): UsageSnapshot {
  return {
    u5: 0,
    u7: 0,
    uoi: 0,
    s5: '?',
    s7: '?',
    soi: '?',
    r5: 0,
    r7: 0,
    roi: 0,
    overage: '?',
    has5h: true,
    hasOi: true,
    at: NOW_MS,
    ...p
  }
}

function view(p: Partial<AccountView>): AccountView {
  return {
    name: 'a',
    kind: 'oauth',
    enabled: true,
    fable: 'unknown',
    status: 'ok',
    addedAt: 0,
    ...p
  }
}

interface DrawnBar {
  total: boolean
  stale: boolean
  fill: string | null
  height: string | null
  second: string | null
}

function pill(accounts: AccountView[]): DrawnBar[] {
  const { container } = render(<ShapePill groups={shownGroups(accounts, NOW_MS)} now={NOW_MS} />)
  return [...container.querySelectorAll('.tbu-bar')].map((bar) => {
    const fill = bar.querySelector<HTMLElement>('.tbu-fill')
    const second = bar.querySelector<HTMLElement>('.tbu-second')
    return {
      total: bar.classList.contains('total'),
      stale: bar.classList.contains('stale'),
      fill: fill ? [...fill.classList].filter((c) => c !== 'tbu-fill').join(' ') : null,
      height: fill?.style.height ?? null,
      second: second?.style.height ?? null
    }
  })
}

const pct = (v: number): string => `${Math.round(v * 100)}%`
const totalOf = (accounts: AccountView[]): DrawnBar | undefined =>
  pill(accounts).find((b) => b.total)

// CODEX§15
describe('a Codex account in the pill', () => {
  const codex = (limits: Partial<WindowLimits>, p: Partial<AccountView> = {}): AccountView =>
    view({ kind: 'codex-home', limits: { windows: [], at: NOW_MS, ...limits }, ...p })
  const week = (used: number) => [{ minutes: 10080, used, resetsAt: 0 }]

  it('draws its fullest window, walls at a full window or when Codex says a limit was reached, and greys when signed out', () => {
    expect(
      pill([codex({ windows: [...week(0.2), { minutes: 300, used: 0.75, resetsAt: 0 }] })])
    ).toEqual([{ total: false, stale: false, fill: 'warn', height: '75%', second: null }])
    expect(pill([codex({ windows: week(1) })])[0]).toMatchObject({ fill: 'bad', height: '100%' })
    expect(pill([codex({ windows: week(0.3), reached: true })])[0]).toMatchObject({
      fill: 'bad',
      height: '100%'
    })
    expect(pill([view({ kind: 'codex-home' })])[0]).toMatchObject({ fill: null })
    expect(pill([codex({ windows: week(0.3) }, { status: 'expired' })])[0]).toMatchObject({
      fill: 'cold',
      height: '100%'
    })
  })
})

// CODEX§15
describe('the Codex pool in the pill', () => {
  const codex = (name: string, limits?: Partial<WindowLimits>): AccountView =>
    view({
      name,
      kind: 'codex-home',
      ...(limits && { limits: { windows: [], at: NOW_MS, ...limits } })
    })
  const win = (minutes: number, used: number) => ({ minutes, used, resetsAt: 0 })

  it('draws a pool bar only from two measured accounts on, and walls it only when every one is walled', () => {
    expect(totalOf([codex('a', { windows: [win(10080, 0.2)] }), codex('b')])).toBeUndefined()
    expect(
      totalOf([
        codex('a', { windows: [win(10080, 0.2)] }),
        codex('b', { windows: [win(10080, 1)] })
      ])
    ).toMatchObject({ height: '60%' })
    expect(
      totalOf([codex('a', { reached: true }), codex('b', { windows: [win(10080, 1)] })])
    ).toMatchObject({ fill: 'bad', height: '100%' })
  })
})

describe('a Codex or Antigravity account whose full window has reset', () => {
  const full = (resetsAt: number) => ({ minutes: 300, used: 1, resetsAt })
  const accounts: AccountView[] = [
    view({
      name: 'codex-back',
      kind: 'codex-home',
      limits: { windows: [full(NOW_SEC - 60)], resets: { available: 2 }, at: NOW_MS }
    }),
    view({
      name: 'codex-out',
      kind: 'codex-home',
      limits: { windows: [full(NOW_SEC + 3_600)], resets: { available: 2 }, at: NOW_MS }
    }),
    view({
      name: 'agy-back',
      kind: 'agy-home',
      quota: [{ label: 'Gemini · 5h', ...full(NOW_SEC - 60) }]
    }),
    view({
      name: 'agy-out',
      kind: 'agy-home',
      quota: [{ label: 'Gemini · 5h', ...full(NOW_SEC + 3_600) }]
    })
  ]

  it('is no longer walled on its row, in the pill’s count or in the pool, as the account picker no longer counts it walled', () => {
    const groups = shownGroups(accounts, NOW_MS)
    const walled = Object.fromEntries(
      groups.flatMap((g) => g.rows.map((r) => [r.a.name, r.u.walled]))
    )
    expect(walled).toEqual({
      'codex-back': false,
      'codex-out': true,
      'agy-back': false,
      'agy-out': true
    })
    expect(groupsSpoken(groups)).toBe(
      '2 Codex accounts, 1 walled; 2 Antigravity accounts, 1 walled'
    )
    expect(groups.find((g) => g.id === 'codex')?.group.total).toMatchObject({
      walled: 1,
      usable: 1
    })
    const under = Object.fromEntries(
      groups.flatMap((g) => g.rows.map((r) => [r.a.name, r.u.bars[0]?.under]))
    )
    expect(under['codex-back']).toMatchObject({ text: 'due', tone: 'faint' })
    expect(under['codex-out']).toMatchObject({ tone: 'red' })
    const resetOffered = Object.fromEntries(
      groups.flatMap((g) => g.rows.map((r) => [r.a.name, r.u.action?.offered]))
    )
    expect(resetOffered).toMatchObject({ 'codex-back': false, 'codex-out': true })
  })
})

describe('a full limit whose reset time has passed, before the next reading, is drawn empty', () => {
  const PASSED = NOW_SEC - 60
  const AHEAD = NOW_SEC + 7_200
  const only = (accounts: AccountView[]) => {
    const [g] = shownGroups(accounts, NOW_MS)
    return {
      bars: g.rows[0].u.bars.map((b) => [b.label, b.used, b.closeness]),
      underSpoken: g.rows[0].u.bars.map((b) => b.under.spoken),
      pool: g.group.total?.cells,
      spoken: g.group.spoken
    }
  }

  it('Claude Code: the 5-hour and fable bars, the pool, the pill and its spoken words, while the weekly limit still ahead keeps its number', () => {
    const accounts = [
      view({
        usage: snap({
          ...{ u5: 1, s5: 'rejected', r5: PASSED },
          ...{ u7: 0.3, r7: AHEAD },
          ...{ uoi: 1, soi: 'rejected', roi: PASSED }
        })
      }),
      view({
        name: 'b',
        usage: snap({ u5: 0.5, r5: AHEAD, u7: 0.5, r7: AHEAD, uoi: 0.4, roi: AHEAD })
      })
    ]
    const seen = only(accounts)
    expect(seen.bars).toEqual([
      ['5h', 0, ''],
      ['7d', 0.3, ''],
      ['fable', 0, '']
    ])
    expect(seen.pool?.map((c) => c?.used)).toEqual([0.25, 0.4, 0.2])
    expect(seen.spoken).toBe('2 accounts, pool 40%, highest 50%, 2 usable')
    expect(pill(accounts).slice(0, 2)).toMatchObject([
      { total: true, fill: '', height: '40%', second: null },
      { total: false, fill: '', height: '30%', second: null }
    ])
  })

  it('Codex: the 5-hour bar, the pool and the pill, while the weekly limit still ahead keeps its number', () => {
    const codex = (name: string, fiveHour: number, resetsAt: number, week: number): AccountView =>
      view({
        name,
        kind: 'codex-home',
        limits: {
          windows: [
            { minutes: 300, used: fiveHour, resetsAt },
            { minutes: 10080, used: week, resetsAt: AHEAD }
          ],
          reached: fiveHour >= 1,
          at: NOW_MS
        }
      })
    const accounts = [codex('a', 1, PASSED, 0.3), codex('b', 0.5, AHEAD, 0.5)]
    const seen = only(accounts)
    expect(seen.bars).toEqual([
      ['5h', 0, ''],
      ['7d', 0.3, '']
    ])
    expect(seen.pool?.map((c) => c?.used)).toEqual([0.25, 0.4])
    expect(pill(accounts).slice(0, 2)).toMatchObject([
      { total: true, fill: '', height: '40%' },
      { total: false, fill: '', height: '30%' }
    ])
  })

  it.each([1, 0.3])(
    'a screen reader hears "reset due" for every Claude Code and Codex limit past its reset, last measured at %d',
    (used) => {
      const claude = view({
        usage: snap({
          ...{ u5: used, u7: used, uoi: used, r5: PASSED, r7: PASSED, roi: PASSED },
          ...(used >= 1 && { s5: 'rejected', s7: 'rejected', soi: 'rejected' })
        })
      })
      const codex = view({
        kind: 'codex-home',
        limits: {
          windows: [
            { minutes: 300, used, resetsAt: PASSED },
            { minutes: 10080, used, resetsAt: PASSED }
          ],
          at: NOW_MS
        }
      })
      expect(only([claude]).underSpoken).toEqual([
        '5h reset due',
        '7d reset due',
        'fable reset due'
      ])
      expect(only([codex]).underSpoken).toEqual(['5h reset due', '7d reset due'])
    }
  )

  it('Antigravity: the bucket that reset and the pill, while the bucket still ahead keeps its number', () => {
    const accounts = [
      view({
        kind: 'agy-home',
        quota: [
          { label: 'Gemini · 7d', used: 0.3, resetsAt: AHEAD, minutes: 10080 },
          { label: 'Gemini · 5h', used: 1, resetsAt: PASSED, minutes: 300 }
        ]
      })
    ]
    expect(only(accounts).bars).toEqual([
      ['Gemini · 7d', 0.3, ''],
      ['Gemini · 5h', 0, '']
    ])
    expect(pill(accounts)).toMatchObject([{ fill: '', height: '30%' }])
  })
})

describe('the Claude pool in the pill', () => {
  const hardView = (name: string): AccountView =>
    view({ name, usage: snap({ s5: 'rejected', r5: NOW_SEC + 7_200, u5: 1 }) })

  it('under two measured accounts there is no pool to draw', () => {
    expect(totalOf([view({ usage: snap({ u5: 0.5 }) })])).toBeUndefined()
    expect(totalOf([view({ usage: snap({ u5: 0.5 }) }), view({ name: 'cold' })])).toBeUndefined()
  })
  it('two measured accounts → a bar at the mean tension', () => {
    expect(
      totalOf([view({ usage: snap({ u7: 0.25 }) }), view({ name: 'b', usage: snap({ u5: 0.75 }) })])
    ).toEqual({ total: true, stale: false, fill: '', height: '50%', second: null })
  })
  it('one walled member does not wall the pool — it just weighs 1 in the mean', () => {
    expect(totalOf([hardView('a'), view({ name: 'b', usage: snap({ u5: 0.5 }) })])).toMatchObject({
      fill: 'warn',
      height: '75%'
    })
  })
  it('every measured member hard-walled → the top rail', () => {
    expect(totalOf([hardView('a'), hardView('b')])).toEqual({
      total: true,
      stale: false,
      fill: 'bad',
      height: '100%',
      second: null
    })
  })
  it('a pool short of the wall never touches the top rail', () => {
    expect(
      totalOf([view({ usage: snap({ u5: 0.95 }) }), view({ name: 'b', usage: snap({ u5: 0.97 }) })])
    ).toMatchObject({ fill: 'bad', height: pct(CAP) })
  })
  it('fades on the oldest snapshot in M; exactly 15min is not yet stale', () => {
    const pair = (age: number): AccountView[] => [
      view({ usage: snap({ u5: 0.4, at: NOW_MS }) }),
      view({ name: 'b', usage: snap({ u5: 0.4, at: NOW_MS - age }) })
    ]
    expect(totalOf(pair(STALE_MS))).toMatchObject({ stale: false })
    expect(totalOf(pair(STALE_MS + 1))).toMatchObject({ stale: true })
  })
  it('a walled pool carries staleness too', () => {
    expect(
      totalOf([
        hardView('a'),
        view({
          name: 'b',
          usage: snap({ s5: 'rejected', r5: NOW_SEC + 7_200, u5: 1, at: NOW_MS - STALE_MS - 1 })
        })
      ])
    ).toMatchObject({ fill: 'bad', stale: true })
  })
  it('no fable data in the pool → no fable layer', () => {
    expect(
      totalOf([
        view({ usage: snap({ u5: 0.5, hasOi: false }) }),
        view({ name: 'b', usage: snap({ u5: 0.5, uoi: 0.9, hasOi: false }) })
      ])
    ).toMatchObject({ second: null })
  })
  it('a fable layer above the bar shows; every fable bucket exhausted → a spent layer up to the top', () => {
    expect(
      totalOf([
        view({ usage: snap({ u5: 0.2, uoi: 0.6 }) }),
        view({ name: 'b', usage: snap({ u5: 0.2, uoi: 0.8 }) })
      ])
    ).toMatchObject({ height: '20%', second: '70%' })
    expect(
      totalOf([
        view({ usage: snap({ u5: 0.5, uoi: 1 }) }),
        view({ name: 'b', usage: snap({ u5: 0.5, soi: 'rejected' }) })
      ])
    ).toMatchObject({ second: '100%' })
  })
})

// CC§7
describe('the fable bar of a Claude Code account', () => {
  const fableCloseness = (uoi: number, soi: string): string | undefined =>
    claudeUsage
      .account(view({ usage: snap({ uoi, soi }) }), NOW_MS)
      .bars.find((b) => b.label === 'fable')?.closeness

  it('paints a rejected fable bucket bad however low the number is', () => {
    expect(fableCloseness(0.12, 'rejected')).toBe('bad')
  })

  it('keeps the fable-only thresholds for a bucket still serving', () => {
    expect(fableCloseness(0.84, 'ok')).toBe('')
    expect(fableCloseness(0.85, 'ok')).toBe('warn')
    expect(fableCloseness(0.9, 'ok')).toBe('warn')
    expect(fableCloseness(FABLE_STOP, 'ok')).toBe('bad')
  })
})

describe('a Codex or Antigravity account at a limit with no known end', () => {
  afterEach(() => vi.useRealTimers())

  const anHourAgo = NOW_MS - 60 * 60_000
  const outOfCredits = (resetsAt: number): Partial<AccountView> => ({
    kind: 'codex-home',
    limits: { windows: [{ minutes: 300, used: 0.3, resetsAt }], reached: true, at: anHourAgo }
  })
  const fullWithNoResetTime: Partial<AccountView> = {
    kind: 'agy-home',
    quota: [{ label: 'Gemini · 5h', minutes: 300, used: 1 }],
    quotaAt: anHourAgo
  }
  const accounts = [
    view({ name: 'codex-not-read-since', ...outOfCredits(NOW_SEC - 60) }),
    view({
      name: 'codex-reads-fail',
      ...outOfCredits(NOW_SEC + 3_600),
      probeError: 'network'
    }),
    view({ name: 'agy-not-read-since', ...fullWithNoResetTime }),
    view({ name: 'agy-reads-fail', ...fullWithNoResetTime, probeError: 'network' })
  ]

  it('is walled an hour after that reading, but not once reads fail, on its row, in the pill’s count, in the pool and for the account picker alike', () => {
    vi.useFakeTimers({ now: NOW_MS, toFake: ['Date'] })
    const groups = shownGroups(accounts, NOW_MS)
    const walled = Object.fromEntries(
      groups.flatMap((g) => g.rows.map((r) => [r.a.name, r.u.walled]))
    )
    expect(walled).toEqual({
      'codex-not-read-since': true,
      'codex-reads-fail': false,
      'agy-not-read-since': true,
      'agy-reads-fail': false
    })
    expect(groupsSpoken(groups)).toBe(
      '2 Codex accounts, 1 walled; 2 Antigravity accounts, 1 walled'
    )
    expect(groups.find((g) => g.id === 'codex')?.group.total).toMatchObject({
      walled: 1,
      usable: 1
    })
    const passedOverForTheKey = Object.fromEntries(
      accounts.map((a) => {
        const picker = new HomeAccountPicker(a.kind as SignInFolderKind)
        const key = view({ name: 'key', kind: a.kind, apiKey: true })
        return [a.name, picker.pick([key, a])?.name === 'key']
      })
    )
    expect(passedOverForTheKey).toEqual(walled)
  })
})
