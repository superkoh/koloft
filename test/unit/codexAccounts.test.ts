import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  codexHomeAccounts,
  codexHomeOf,
  limitsFrom,
  prepareCodexHome
} from '../../src/agents/codex/main/codexAccounts'
import { usage as codexUsage } from '../../src/agents/codex/renderer/usage'
import { USE_A_SAVED_RESET } from '../../src/agents/codex/shared/savedResets'
import { CODEX_NOT_INSTALLED } from '../../src/agents/codex/shared/codexMinimum'
import type { CodexSessions } from '../../src/agents/codex/main/codexSessions'
import { HomeAccountPicker, modelOnTheAccount } from '../../src/agents/kit/main/homeAccountPicker'
import { allLimitedNotice } from '../../src/main/accountPicker'
import { FAILED_READ_RETRY_MS, windowLabel } from '../../src/shared/accountUsage'
import type {
  AccountView,
  BackendAvailability,
  QuotaBucket,
  SignInFolderKind,
  WindowLimits
} from '../../src/shared/types'
import { NO_SUCH_ACTION, type AgentAccounts } from '../../src/core/agent/agentsMain'

const account = (name: string, over: Partial<AccountView> = {}): AccountView => ({
  name,
  kind: 'codex-home',
  enabled: true,
  fable: 'unknown',
  status: 'ok',
  addedAt: 0,
  ...over
})

const used = (fraction: number) => ({
  windows: [{ minutes: 10080, used: fraction, resetsAt: 0 }],
  at: 1
})

// CODEX§15
describe('limitsFrom (the rate-limit reply a Codex login gives)', () => {
  it('reads the weekly-only window a Pro login reported, and a short window when there is one', () => {
    const reply = {
      rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: 85, windowDurationMins: 10080, resetsAt: 1790268981 },
        secondary: null,
        planType: 'pro'
      }
    }
    expect(limitsFrom(reply, 5)).toEqual({
      windows: [{ minutes: 10080, used: 0.85, resetsAt: 1790268981 }],
      at: 5
    })
    const both = {
      rateLimits: {
        primary: { usedPercent: 40, windowDurationMins: 10080 },
        secondary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 9 }
      }
    }
    expect(limitsFrom(both, 5)?.windows.map((w) => windowLabel(w.minutes))).toEqual(['5h', '7d'])
  })

  it('keeps the credit balance, how many resets are saved with the soonest expiry, and a limit Codex says was reached; a field the reply lacks stays unknown, not zero', () => {
    const reply = {
      rateLimits: {
        primary: { usedPercent: 7, windowDurationMins: 10080, resetsAt: 9 },
        secondary: null,
        credits: { hasCredits: true, unlimited: false, balance: '62500.0000000000' },
        rateLimitReachedType: 'rate_limit_reached'
      },
      rateLimitResetCredits: {
        availableCount: 3,
        credits: [
          { id: 'b', status: 'available', expiresAt: 300 },
          { id: 'a', status: 'available', expiresAt: 200 },
          { id: 'c', status: 'redeemed', expiresAt: 100 }
        ]
      }
    }
    expect(limitsFrom(reply, 5)).toMatchObject({
      reached: true,
      credits: { unlimited: false, balance: 62500 },
      resets: { available: 3, firstExpiresAt: 200 }
    })
    const unlimited = { rateLimits: { credits: { hasCredits: true, unlimited: true } } }
    expect(limitsFrom(unlimited, 5)?.credits).toEqual({ unlimited: true })
    const bare = limitsFrom(
      { rateLimits: { credits: null, rateLimitReachedType: null }, rateLimitResetCredits: null },
      5
    )
    expect(bare).toEqual({ windows: [], at: 5 })
  })

  it('has nothing to show when the reply carries no limits', () => {
    expect(limitsFrom({ rateLimits: null }, 5)).toBeUndefined()
  })
})

describe('picking a Codex account', () => {
  it('picks the enabled, signed-in account with the most room left, skipping one that is used up or that Codex says reached a limit', () => {
    const picker = new HomeAccountPicker('codex-home')
    const pool = [
      account('full', { limits: used(1) }),
      account('busy', { limits: used(0.7) }),
      account('light', { limits: used(0.2) }),
      account('reached', { limits: { ...used(0.1), reached: true } }),
      account('off', { enabled: false, limits: used(0) }),
      account('out', { status: 'expired', limits: used(0) }),
      account('claude', { kind: 'oauth' })
    ]
    expect(picker.pick(pool)?.name).toBe('light')
  })

  it('runs, on the account picked, that account’s own id of the model, and the model as asked on an account the check named no id for', () => {
    const onAccounts = { work: 'gpt-6.1-sol', home: 'gpt-6.3-sol' }
    expect(modelOnTheAccount('sol', onAccounts, 'work')).toBe('gpt-6.1-sol')
    expect(modelOnTheAccount('sol', onAccounts, 'home')).toBe('gpt-6.3-sol')
    expect(modelOnTheAccount('gpt-6.3-sol', onAccounts, 'team')).toBe('gpt-6.3-sol')
    expect(modelOnTheAccount('gpt-6.3-sol', undefined, 'work')).toBe('gpt-6.3-sol')
  })

  it('takes turns when no account has been measured yet, and picks none when there is no Codex account', () => {
    const picker = new HomeAccountPicker('codex-home')
    const pool = [account('a'), account('b')]
    expect([picker.pick(pool)?.name, picker.pick(pool)?.name, picker.pick(pool)?.name]).toEqual([
      'a',
      'b',
      'a'
    ])
    expect(picker.pick([account('claude', { kind: 'oauth' })])).toBeUndefined()
  })

  it('when every account is used up, starts on the one whose limit resets soonest and says so; with room left it says nothing', () => {
    const picker = new HomeAccountPicker('codex-home')
    const walledUntil = (resetsAt: number): AccountView['limits'] => ({
      windows: [
        { minutes: 300, used: 1, resetsAt },
        { minutes: 10080, used: 0.4, resetsAt: resetsAt + 99_999 }
      ],
      at: Date.now()
    })
    const late = account('late', { limits: walledUntil(2_000_000_000) })
    const soon = account('soon', { limits: walledUntil(1_900_000_000) })
    const picked = picker.pick([late, soon])
    expect(picked?.name).toBe('soon')
    expect(allLimitedNotice(picked!, 'codex', [late, soon])).toMatch(
      /Every Codex account.*soon.*\d\d:\d\d/
    )
    const light = account('light', { limits: used(0.25) })
    expect(allLimitedNotice(light, 'codex', [light])).toBeUndefined()
  })

  it('steers clear of an account a live session already runs on, the way Claude Code accounts are picked', () => {
    const picker = new HomeAccountPicker('codex-home')
    const on = (name: string, status?: 'working' | 'idle') => [
      { tabId: 't', account: name, status }
    ]
    const pool = [account('a', { limits: used(0.2) }), account('b', { limits: used(0.22) })]
    expect(picker.pick(pool, undefined, on('a'))?.name).toBe('b')
    expect(picker.pick(pool, undefined, on('B', 'working'))?.name).toBe('a')
    expect(picker.pick(pool, undefined, on('a', 'idle'))?.name).toBe('a')
    const far = [account('a', { limits: used(0.1) }), account('b', { limits: used(0.6) })]
    expect(picker.pick(far, undefined, on('a'))?.name).toBe('a')
    const unmeasured = [account('a'), account('b')]
    expect(picker.pick(unmeasured, undefined, on('a'))?.name).toBe('b')
  })

  it('takes turns between accounts used about the same, instead of starting every session on one; only asking which one it would be does not move the turn', () => {
    const picker = new HomeAccountPicker('codex-home')
    const pool = [account('a', { limits: used(0.3) }), account('b', { limits: used(0.32) })]
    expect(picker.peek(pool)?.name).toBe('a')
    expect(picker.peek(pool)?.name).toBe('a')
    expect([picker.pick(pool)?.name, picker.pick(pool)?.name, picker.pick(pool)?.name]).toEqual([
      'a',
      'b',
      'a'
    ])
  })

  it('an account whose limit has already reset is not treated as used up, even before it is measured again', () => {
    const picker = new HomeAccountPicker('codex-home')
    const pastReset = account('past', {
      limits: { windows: [{ minutes: 300, used: 1, resetsAt: 1_000 }], at: 1 }
    })
    expect(picker.pick([pastReset, account('unmeasured')])?.name).toBe('past')
    expect(allLimitedNotice(pastReset, 'codex', [pastReset])).toBeUndefined()
  })

  it('an API-key account is used only when there is no usable subscription account or every subscription account is measured and full, as Claude Code keeps its API key', () => {
    const picker = new HomeAccountPicker('codex-home')
    const key = account('key', { apiKey: true })
    const full = account('full', { limits: used(1) })
    expect(picker.pick([key, account('unmeasured')])?.name).toBe('unmeasured')
    expect(picker.pick([key, account('light', { limits: used(0.9) })])?.name).toBe('light')
    expect(picker.pick([key, account('light', { limits: used(0.9) })], 'key')?.name).toBe('light')
    expect(picker.pick([key, full, account('unmeasured')])?.name).toBe('unmeasured')
    expect(picker.pick([key, full])?.name).toBe('key')
    expect(picker.pick([key, account('out', { status: 'expired' })])?.name).toBe('key')
    expect(picker.pick([key])?.name).toBe('key')
    const second = account('second', { apiKey: true })
    expect([
      picker.pick([key, second, full])?.name,
      picker.pick([key, second, full])?.name
    ]).toEqual(['key', 'second'])
    const agy = (name: string, over: Partial<AccountView>): AccountView =>
      account(name, { kind: 'agy-home', ...over })
    const agyPicker = new HomeAccountPicker('agy-home')
    const gemini = agy('gemini', { apiKey: true })
    expect(
      agyPicker.pick([gemini, agy('google', { quota: [{ label: '5h', used: 0.5 }] })])?.name
    ).toBe('google')
    expect(
      agyPicker.pick([gemini, agy('google', { quota: [{ label: '5h', used: 1 }] })])?.name
    ).toBe('gemini')
  })

  it('says so when every subscription account is full and the tab moves to an API-key account, and says nothing when an API key is all there is', () => {
    const key = account('key', { apiKey: true })
    const full = account('full', { limits: used(1) })
    const picked = new HomeAccountPicker('codex-home').pick([key, full])
    expect(allLimitedNotice(picked!, 'codex', [key, full])).toMatch(
      /No Codex subscription account has room left.*key \(API key, metered\)/
    )
    expect(allLimitedNotice(key, 'codex', [key])).toBeUndefined()
    expect(
      allLimitedNotice(key, 'codex', [key, account('out', { status: 'expired' })])
    ).toBeUndefined()
    const gemini = account('gemini', { kind: 'agy-home', apiKey: true })
    const google = account('google', { kind: 'agy-home', quota: [{ label: '5h', used: 1 }] })
    expect(allLimitedNotice(gemini, 'agy', [gemini, google])).toMatch(
      /No Antigravity subscription account has room left.*gemini \(API key, metered\)/
    )
  })

  describe('by weekly use, as Claude Code accounts are picked: the 5-hour window only stops an account at 90%', () => {
    const nowSec = Math.floor(Date.now() / 1000)
    const windows = (
      fiveHour: number,
      week: number,
      fiveHourBack = nowSec + 3_600
    ): AccountView['limits'] => ({
      windows: [
        { minutes: 300, used: fiveHour, resetsAt: fiveHourBack },
        { minutes: 10080, used: week, resetsAt: nowSec + 5 * 86_400 }
      ],
      at: Date.now()
    })

    it('a heavier 5 hours does not count against an account whose week is lighter', () => {
      const picker = new HomeAccountPicker('codex-home')
      const pool = [
        account('fresh-5h', { limits: windows(0, 0.5) }),
        account('light-week', { limits: windows(0.8, 0.1) })
      ]
      expect(picker.pick(pool)?.name).toBe('light-week')
    })

    it('an account at 90% of its 5 hours is skipped for a new session even when its week is the lightest', () => {
      const picker = new HomeAccountPicker('codex-home')
      const pool = [
        account('stopped', { limits: windows(0.9, 0) }),
        account('heavier', { limits: windows(0.1, 0.7) })
      ]
      expect(picker.pick(pool)?.name).toBe('heavier')
    })

    it('an account walled on its week never wins over one that is only at its 5-hour stop, and neither wins over one not measured yet', () => {
      const picker = new HomeAccountPicker('codex-home')
      const weekWalled = account('week-walled', { limits: windows(0, 1) })
      const stopped = account('stopped', { limits: windows(0.95, 0.1) })
      expect(picker.pick([weekWalled, stopped])?.name).toBe('stopped')
      expect(allLimitedNotice(stopped, 'codex', [stopped])).toBeUndefined()
      expect(picker.pick([weekWalled, stopped, account('unmeasured')])?.name).toBe('unmeasured')
    })

    it('with every account at its 5-hour stop, the one whose 5 hours come back first wins, an unknown reset last', () => {
      const picker = new HomeAccountPicker('codex-home')
      const late = account('late', { limits: windows(0.95, 0.1, nowSec + 7_200) })
      const soon = account('soon', { limits: windows(0.92, 0.6, nowSec + 600) })
      const unknown = account('unknown', { limits: windows(0.95, 0, 0) })
      expect(picker.pick([late, soon, unknown])?.name).toBe('soon')
      expect(picker.pick([unknown, late])?.name).toBe('late')
    })

    it('between accounts used about the same, the one whose week resets first wins every time, as Claude Code accounts are picked', () => {
      const picker = new HomeAccountPicker('codex-home')
      const weekBack = (days: number): AccountView['limits'] => ({
        windows: [{ minutes: 10080, used: 0.3, resetsAt: nowSec + days * 86_400 }],
        at: Date.now()
      })
      const pool = [
        account('late', { limits: weekBack(5) }),
        account('soon', { limits: weekBack(1) })
      ]
      expect([picker.pick(pool)?.name, picker.pick(pool)?.name]).toEqual(['soon', 'soon'])
      const agyPicker = new HomeAccountPicker('agy-home')
      const bucket = (used: number, days: number) => ({
        label: `${days}d bucket`,
        used,
        minutes: 10080,
        resetsAt: nowSec + days * 86_400
      })
      const buckets = [
        account('late-heaviest', {
          kind: 'agy-home',
          quota: [bucket(0.3, 5), bucket(0, 0.5)]
        }),
        account('soon-heaviest', { kind: 'agy-home', quota: [bucket(0.3, 2)] })
      ]
      expect([agyPicker.pick(buckets)?.name, agyPicker.pick(buckets)?.name]).toEqual([
        'soon-heaviest',
        'soon-heaviest'
      ])
    })

    it('an Antigravity account at 90% of a 5-hour bucket is skipped for a new session even when its week is the lightest', () => {
      const picker = new HomeAccountPicker('agy-home')
      const quota = (fiveHour: number, week: number): AccountView['quota'] => [
        { label: 'Gemini Models · 5h', used: fiveHour, minutes: 300, resetsAt: nowSec + 3_600 },
        { label: 'Gemini Models · 7d', used: week, minutes: 10080 }
      ]
      const pool = [
        account('stopped', { kind: 'agy-home', quota: quota(0.9, 0) }),
        account('heavier', { kind: 'agy-home', quota: quota(0.1, 0.7) })
      ]
      expect(picker.pick(pool)?.name).toBe('heavier')
    })
  })

  it('when every account is used up, one whose limit has no known end is not taken for the first to reset, and its end is said as "?"', () => {
    const picker = new HomeAccountPicker('codex-home')
    const full = account('full', { limits: used(1) })
    const outOfCredits = account('no-credits', {
      limits: {
        windows: [{ minutes: 300, used: 0.1, resetsAt: 1_890_000_000 }],
        reached: true,
        at: 1
      }
    })
    const soon = account('soon', {
      limits: { windows: [{ minutes: 300, used: 1, resetsAt: 1_900_000_000 }], at: 1 }
    })
    for (const unknown of [full, outOfCredits]) {
      expect(picker.pick([unknown, soon])?.name).toBe('soon')
      expect(allLimitedNotice(unknown, 'codex', [unknown])).toContain('the first to reset (?)')
    }
  })

  describe('at a limit, by how long ago that was read', () => {
    const inSec = (seconds: number): number => Math.floor(Date.now() / 1000) + seconds
    const HOUR = 3_600
    const fiveHours = (used: number, resetsAt = 0) => ({ minutes: 300, used, resetsAt })
    const week = (used: number, resetsAt = 0) => ({ minutes: 10080, used, resetsAt })
    type Reading = (readAt: number) => Partial<AccountView>
    const codex =
      (windows: WindowLimits['windows'], reached?: true): Reading =>
      (at) => ({ kind: 'codex-home', limits: { windows, at, ...(reached && { reached }) } })
    const agy =
      (...windows: Omit<QuotaBucket, 'label'>[]): Reading =>
      (quotaAt) => ({
        kind: 'agy-home',
        quota: windows.map((w) => ({ label: `${w.minutes}m`, ...w })),
        quotaAt
      })
    const runsOn = (
      reading: Reading,
      minutesAgo: number,
      since: 'no read since' | 'reads failed since'
    ): string | undefined => {
      const subscription = account('subscription', {
        ...reading(Date.now() - minutesAgo * 60_000),
        ...(since === 'reads failed since' && { probeError: 'network' })
      })
      const kind = subscription.kind as SignInFolderKind
      const key = account('key', { kind, apiKey: true })
      return new HomeAccountPicker(kind).pick([key, subscription])?.name
    }

    it.each<[string, Reading]>([
      ['Codex, a limit reached and no window reported', codex([], true)],
      [
        'Codex, a limit reached while the window that is not full has already reset',
        codex([fiveHours(0.3, inSec(-HOUR))], true)
      ],
      [
        'Codex, a limit reached while the window that is not full resets in an hour',
        codex([fiveHours(0.3, inSec(HOUR))], true)
      ],
      ['Codex, a full window with no reset time', codex([week(1)])],
      [
        'Codex, a full window with no reset time beside a full one that has already reset',
        codex([fiveHours(1, inSec(-HOUR)), week(1)])
      ],
      [
        'Antigravity, a full window with no reset time beside one that is not full',
        agy({ minutes: 10080, used: 1 }, fiveHours(0.3, inSec(HOUR)))
      ]
    ])(
      '%s: its end is unknown, so it stays out for the paid API key until it is read again, but once reads fail only until 15 minutes after the last good one',
      (_limit, reading) => {
        expect(runsOn(reading, 60, 'no read since')).toBe('key')
        expect(runsOn(reading, 14, 'reads failed since')).toBe('key')
        expect(runsOn(reading, 16, 'reads failed since')).toBe('subscription')
      }
    )

    it.each<[string, Reading]>([
      [
        'Codex, both windows full, one already reset',
        codex([fiveHours(1, inSec(-HOUR)), week(1, inSec(HOUR))])
      ],
      [
        'Codex, one full window with no reset time, another that resets in an hour',
        codex([fiveHours(1), week(1, inSec(HOUR))])
      ],
      [
        'Antigravity, one full window with no reset time, another that resets in an hour',
        agy({ minutes: 300, used: 1 }, week(1, inSec(HOUR)))
      ]
    ])('%s: it stays out for that hour even while reads fail', (_limit, reading) => {
      expect(runsOn(reading, 16, 'reads failed since')).toBe('key')
    })

    describe('back only because reads fail, so it may still be refused', () => {
      const nowMs = Date.now()
      const back = (name: string, reading: Reading): AccountView =>
        account(name, { ...reading(nowMs - 16 * 60_000), probeError: 'network' })
      const measured = (name: string, reading: Reading): AccountView =>
        account(name, reading(nowMs))
      const pick = (pool: AccountView[], resumedOn?: string): string | undefined =>
        new HomeAccountPicker(pool[0].kind as SignInFolderKind).pick(pool, resumedOn)?.name
      const outOfCredits = codex([fiveHours(0.1, inSec(HOUR)), week(0.1, inSec(HOUR))], true)
      const fullWeek = agy({ minutes: 10080, used: 1 }, fiveHours(0.1, inSec(HOUR)))
      type WindowsOf = (windows: WindowLimits['windows']) => Reading
      const agyOf: WindowsOf = (windows) => agy(...windows)
      const ofEachAgent: [string, Reading, WindowsOf][] = [
        ['Codex', outOfCredits, codex],
        [
          'Codex, its own 5 hours nearly used and back first',
          codex([fiveHours(0.95, inSec(60)), week(0.1, inSec(HOUR))], true),
          codex
        ],
        ['Antigravity', fullWeek, agyOf],
        [
          'Antigravity, its own 5 hours nearly used and back first',
          agy({ minutes: 10080, used: 1 }, fiveHours(0.95, inSec(60))),
          agyOf
        ]
      ]

      it.each(ofEachAgent)(
        '%s: a new session goes to it only after an account with room, one never measured and one whose 5 hours are nearly used',
        (_agent, reading, windowsOf) => {
          const refused = back('refused', reading)
          const others = {
            room: measured('other', windowsOf([week(0.8, inSec(HOUR))])),
            'never measured': account('other', { kind: refused.kind }),
            '5 hours nearly used': measured('other', windowsOf([fiveHours(0.95, inSec(HOUR))])),
            '5 hours nearly used, back at an unknown time': measured(
              'other',
              windowsOf([fiveHours(0.95)])
            )
          }
          const picked = Object.entries(others).map(([is, other]) => [is, pick([refused, other])])
          expect(picked).toEqual(Object.keys(others).map((is) => [is, 'other']))
        }
      )

      it.each([ofEachAgent[0], ofEachAgent[2]])(
        '%s: a session resumed on it moves to an account with room, and stays when there is none',
        (_agent, reading, windowsOf) => {
          const refused = back('refused', reading)
          const roomy = measured('other', windowsOf([week(0.8, inSec(HOUR))]))
          const walled = measured('other', windowsOf([week(1, inSec(HOUR))]))
          expect(pick([refused, roomy], 'refused')).toBe('other')
          expect(pick([walled, refused], 'refused')).toBe('refused')
          expect(pick([back('other', reading), refused], 'refused')).toBe('refused')
        }
      )
    })
  })
})

// AGY§23
describe('picking an Antigravity account by the quota /usage reports', () => {
  const agy = (name: string, quota: AccountView['quota']): AccountView =>
    account(name, { kind: 'agy-home', quota })

  it('picks the account with the most quota left, and leaves a used-up one', () => {
    const picker = new HomeAccountPicker('agy-home')
    const pool = [
      agy('full', [{ label: 'Gemini Models · 5h', used: 1, resetsAt: 1_900_000_000 }]),
      agy('busy', [{ label: 'Gemini Models · 5h', used: 0.7 }]),
      agy('light', [
        { label: 'Gemini Models · 5h', used: 0.1 },
        { label: 'Gemini Models · 7d', used: 0.2 }
      ])
    ]
    expect(picker.pick(pool)?.name).toBe('light')
  })

  it('a resumed session leaves an account whose quota is used up', () => {
    const picker = new HomeAccountPicker('agy-home')
    const pool = [
      agy('same', [{ label: 'Gemini Models · 7d', used: 1, resetsAt: 1_900_000_000 }]),
      agy('other', [{ label: 'Gemini Models · 7d', used: 0.4 }])
    ]
    expect(picker.pick(pool, 'same')?.name).toBe('other')
  })

  it('when every account is used up, starts on the one that resets soonest and says so', () => {
    const picker = new HomeAccountPicker('agy-home')
    const pool = [
      agy('late', [{ label: 'Gemini Models · 5h', used: 1, resetsAt: 2_000_000_000 }]),
      agy('soon', [{ label: 'Gemini Models · 5h', used: 1, resetsAt: 1_900_000_000 }])
    ]
    const picked = picker.pick(pool)
    expect(picked?.name).toBe('soon')
    expect(allLimitedNotice(picked!, 'agy', pool)).toMatch(/Every Antigravity account.*soon/)
  })

  it('a resumed session keeps the account it ran on until a window that has not reset yet is past 95% used, as Claude Code accounts are kept, and is never stuck on one that cannot run', () => {
    const picker = new HomeAccountPicker('codex-home')
    const pool = (sameUsed?: number, over: Partial<AccountView> = {}): AccountView[] => [
      account('same', { ...(sameUsed !== undefined && { limits: used(sameUsed) }), ...over }),
      account('idle', { limits: used(0) })
    ]
    expect(picker.pick(pool(0.95), 'same')?.name).toBe('same')
    expect(picker.pick(pool(), 'same')?.name).toBe('same')
    expect(picker.pick(pool(0.96), 'same')?.name).toBe('idle')
    expect(picker.pick(pool(0, { enabled: false }), 'same')?.name).toBe('idle')
    expect(picker.pick(pool(0, { status: 'expired' }), 'same')?.name).toBe('idle')
    const nowSec = Math.floor(Date.now() / 1000)
    const fiveHoursAt = (resetsAt: number): Partial<AccountView> => ({
      limits: {
        windows: [
          { minutes: 300, used: 0.96, resetsAt },
          { minutes: 10080, used: 0.2, resetsAt: nowSec + 86_400 }
        ],
        at: Date.now()
      }
    })
    expect(picker.pick(pool(undefined, fiveHoursAt(nowSec - 100)), 'same')?.name).toBe('same')
    expect(picker.pick(pool(undefined, fiveHoursAt(nowSec + 100)), 'same')?.name).toBe('idle')
    const agyPicker = new HomeAccountPicker('agy-home')
    const agyPool = (resetsAt: number): AccountView[] => [
      account('same', {
        kind: 'agy-home',
        quota: [{ label: 'Gemini Models · 5h', used: 0.96, minutes: 300, resetsAt }]
      }),
      account('idle', { kind: 'agy-home', quota: [{ label: 'Gemini Models · 5h', used: 0 }] })
    ]
    expect(agyPicker.pick(agyPool(nowSec - 100), 'same')?.name).toBe('same')
    expect(agyPicker.pick(agyPool(nowSec + 100), 'same')?.name).toBe('idle')
  })
})

describe('prepareCodexHome', () => {
  it('links the shared config.toml into a new home so settings and folder trust stay one', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-')))
    const shared = path.join(dir, 'shared.toml')
    fs.writeFileSync(shared, 'model = "gpt-5"\n')
    const home = path.join(dir, 'homes', 'work')
    prepareCodexHome(home, shared)
    expect(fs.readlinkSync(path.join(home, 'config.toml'))).toBe(shared)
    expect(fs.readFileSync(shared, 'utf8')).toBe('model = "gpt-5"\n')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // CODEX§27
  it('links a home that has a config.toml of its own too: its folder trust tables move into the shared file, each folder once, and its other settings stay only in a kept copy beside the link', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-')))
    const shared = path.join(dir, 'shared.toml')
    fs.writeFileSync(shared, 'model = "gpt-5"\n\n[projects."/both"]\ntrust_level = "trusted"\n')
    const own = path.join(dir, 'homes', 'own')
    fs.mkdirSync(own, { recursive: true })
    const ownText =
      'model = "o3"\n\n[projects."/both"]\ntrust_level = "trusted"\n\n' +
      '[tui]\nscreen_reader_detection_done = true\n\n' +
      '[projects."/only-here"]\ntrust_level = "trusted"\n\n' +
      '[projects."/only-here"]\ntrust_level = "trusted"\n'
    fs.writeFileSync(path.join(own, 'config.toml'), ownText)
    prepareCodexHome(own, shared)
    expect(fs.readlinkSync(path.join(own, 'config.toml'))).toBe(shared)
    expect(fs.readFileSync(shared, 'utf8')).toBe(
      'model = "gpt-5"\n\n[projects."/both"]\ntrust_level = "trusted"\n\n' +
        '[projects."/only-here"]\ntrust_level = "trusted"\n'
    )
    expect(fs.readFileSync(path.join(own, 'config.toml.before-shared'), 'utf8')).toBe(ownText)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // CODEX§12 CODEX§15 CODEX§17
  it("links a home's sessions, archived_sessions, skills, rules, generated_images, agents and themes to the default home's, so any account lists and resumes every session, sees the owner's own skills, command rules, agent roles and color themes, and finds every image a thread made under any account", () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-')))
    const shared = path.join(dir, 'dot-codex', 'config.toml')
    const home = path.join(dir, 'homes', 'work')
    prepareCodexHome(home, shared)
    for (const folder of [
      'sessions',
      'archived_sessions',
      'skills',
      'rules',
      'generated_images',
      'agents',
      'themes'
    ]) {
      expect(fs.readlinkSync(path.join(home, folder))).toBe(path.join(dir, 'dot-codex', folder))
      expect(fs.statSync(path.join(dir, 'dot-codex', folder)).isDirectory()).toBe(true)
    }
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // CODEX§17
  it.each([
    ['agent roles', 'agents'],
    ['color themes', 'themes']
  ])(
    "a home that already holds %s of its own reads the owner's from then on, the owner's own where both have one of a name, and loses none: one only it had is there beside the owner's, in a folder both have too, and its old folder is kept whole; a broken link in either folder stays as it is, and nothing is written where it leads; and a link of the home's to the owner's folder, to one above it or to its own parent copies no folder into itself",
    (_, folder) => {
      const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-')))
      onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }))
      const owners = path.join(dir, 'dot-codex', folder)
      const home = path.join(dir, 'homes', 'work')
      const has = (at: string, files: Record<string, string>): void => {
        for (const [name, text] of Object.entries(files)) {
          fs.mkdirSync(path.dirname(path.join(at, name)), { recursive: true })
          fs.writeFileSync(path.join(at, name), text)
        }
      }
      const reachedWithoutALink = (at: string, name: string): boolean =>
        fs.realpathSync(path.dirname(path.join(at, name))) ===
        path.dirname(path.join(fs.realpathSync(at), name))
      const filesIn = (at: string): Record<string, string> =>
        Object.fromEntries(
          (fs.readdirSync(at, { recursive: true }) as string[])
            .filter((name) => reachedWithoutALink(at, name))
            .filter((name) => fs.lstatSync(path.join(at, name)).isFile())
            .map((name) => [name, fs.readFileSync(path.join(at, name), 'utf8')])
        )
      const ofTheHome = {
        both: "the home's",
        'only-here': "the home's",
        'team/both': "the home's",
        'team/only-here': "the home's",
        'team/broken-link-there': "the home's"
      }
      has(owners, { both: "the owner's", 'only-there': "the owner's", 'team/both': "the owner's" })
      has(path.join(home, folder), ofTheHome)
      const gone = path.join(dir, 'gone')
      fs.symlinkSync(gone, path.join(owners, 'team', 'broken-link-there'))
      fs.symlinkSync(gone, path.join(home, folder, 'broken-link-here'))
      fs.symlinkSync(owners, path.join(home, folder, 'link-to-the-owners'))
      fs.symlinkSync(path.dirname(owners), path.join(home, folder, 'link-above-the-owners'))
      fs.symlinkSync(path.join(home, folder), path.join(home, folder, 'link-to-its-parent'))
      for (const start of ['first', 'later']) {
        prepareCodexHome(home, path.join(dir, 'dot-codex', 'config.toml'))
        expect(fs.readlinkSync(path.join(home, folder)), start).toBe(owners)
        expect(filesIn(path.join(home, folder)), start).toEqual({
          both: "the owner's",
          'only-there': "the owner's",
          'only-here': "the home's",
          'team/both': "the owner's",
          'team/only-here': "the home's"
        })
        expect(fs.existsSync(gone), start).toBe(false)
        const kept = path.join(home, `${folder}.before-shared`)
        expect(filesIn(kept), start).toEqual(ofTheHome)
        expect(fs.readlinkSync(path.join(kept, 'broken-link-here')), start).toBe(gone)
      }
    }
  )

  // CODEX§17
  it("sets a home up all the same when the owner's agents is a file and their themes a link that leads nowhere, with both left as they were and the home's own roles still there", () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-')))
    onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }))
    const owners = path.join(dir, 'dot-codex')
    const home = path.join(dir, 'homes', 'work')
    const gone = path.join(dir, 'gone')
    fs.mkdirSync(owners)
    fs.writeFileSync(path.join(owners, 'agents'), 'not a folder')
    fs.symlinkSync(gone, path.join(owners, 'themes'))
    fs.mkdirSync(path.join(home, 'agents'), { recursive: true })
    fs.writeFileSync(path.join(home, 'agents', 'ferret.toml'), "the home's")
    prepareCodexHome(home, path.join(owners, 'config.toml'))
    expect(fs.readlinkSync(path.join(home, 'config.toml'))).toBe(path.join(owners, 'config.toml'))
    expect(fs.readFileSync(path.join(owners, 'agents'), 'utf8')).toBe('not a folder')
    expect(fs.readlinkSync(path.join(owners, 'themes'))).toBe(gone)
    expect(fs.readFileSync(path.join(home, 'agents', 'ferret.toml'), 'utf8')).toBe("the home's")
  })

  it("after the owner's home folder was renamed, a home's links into the old .codex lead to the same place in the new one, and a link the owner made to anywhere else stays", () => {
    const homes = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-')))
    onTestFinished(() => {
      vi.restoreAllMocks()
      fs.rmSync(homes, { recursive: true, force: true })
    })
    const elsewhere = '/not/in/any/home/prompts'
    const openedBy = (person: string): string => {
      const ofPerson = path.join(homes, person)
      vi.spyOn(os, 'homedir').mockReturnValue(ofPerson)
      const home = path.join(ofPerson, 'koloft', 'work')
      prepareCodexHome(home, path.join(ofPerson, '.codex', 'config.toml'))
      return home
    }
    fs.mkdirSync(path.join(homes, 'alice', '.codex'), { recursive: true })
    fs.writeFileSync(path.join(homes, 'alice', '.codex', 'AGENTS.md'), 'Answer in Chinese.\n')
    const linksOf = (home: string): Record<string, string> =>
      Object.fromEntries(
        fs.readdirSync(home).map((name) => [name, fs.readlinkSync(path.join(home, name))])
      )
    const before = openedBy('alice')
    fs.symlinkSync(elsewhere, path.join(before, 'prompts'))
    const { prompts: _, ...intoCodex } = linksOf(before)
    expect(Object.keys(intoCodex)).toEqual(
      expect.arrayContaining(['AGENTS.md', 'agents', 'config.toml', 'sessions'])
    )

    fs.renameSync(path.join(homes, 'alice'), path.join(homes, 'bob'))
    const after = linksOf(openedBy('bob'))

    const inBobs = (name: string): string => path.join(homes, 'bob', '.codex', name)
    expect(after).toEqual({
      ...Object.fromEntries(Object.keys(intoCodex).map((name) => [name, inBobs(name)])),
      prompts: elsewhere
    })
  })

  // CODEX§17
  it("a home reads the owner's own AGENTS.md once the owner has one, and keeps an AGENTS.md of its own", () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-')))
    const shared = path.join(dir, 'dot-codex', 'config.toml')
    const home = path.join(dir, 'homes', 'work')
    prepareCodexHome(home, shared)
    expect(fs.existsSync(path.join(home, 'AGENTS.md'))).toBe(false)
    fs.writeFileSync(path.join(dir, 'dot-codex', 'AGENTS.md'), 'Answer in Chinese.\n')
    prepareCodexHome(home, shared)
    expect(fs.readFileSync(path.join(home, 'AGENTS.md'), 'utf8')).toBe('Answer in Chinese.\n')
    const own = path.join(dir, 'homes', 'own')
    fs.mkdirSync(own, { recursive: true })
    fs.writeFileSync(path.join(own, 'AGENTS.md'), 'Mine.\n')
    prepareCodexHome(own, shared)
    expect(fs.readFileSync(path.join(own, 'AGENTS.md'), 'utf8')).toBe('Mine.\n')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // CODEX§15
  it("moves a home's own sessions into the shared folder by date before linking it; where both hold a file of one name, the newer one stays", () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-')))
    const shared = path.join(dir, 'dot-codex', 'config.toml')
    const day = path.join('2026', '10', '05')
    const sharedDay = path.join(dir, 'dot-codex', 'sessions', day)
    fs.mkdirSync(sharedDay, { recursive: true })
    const home = path.join(dir, 'homes', 'work')
    const ownDay = path.join(home, 'sessions', day)
    fs.mkdirSync(ownDay, { recursive: true })
    const write = (file: string, text: string, ageS: number): void => {
      fs.writeFileSync(file, text)
      const at = Date.now() / 1000 - ageS
      fs.utimesSync(file, at, at)
    }
    write(path.join(sharedDay, 'rollout-a.jsonl'), 'default, newer', 10)
    write(path.join(ownDay, 'rollout-a.jsonl'), 'own, older', 100)
    write(path.join(sharedDay, 'rollout-c.jsonl'), 'default, older', 100)
    write(path.join(ownDay, 'rollout-c.jsonl'), 'own, newer', 10)
    write(path.join(ownDay, 'rollout-b.jsonl'), 'own', 10)

    prepareCodexHome(home, shared)

    expect(fs.readFileSync(path.join(sharedDay, 'rollout-a.jsonl'), 'utf8')).toBe('default, newer')
    expect(fs.readFileSync(path.join(sharedDay, 'rollout-c.jsonl'), 'utf8')).toBe('own, newer')
    expect(fs.readFileSync(path.join(sharedDay, 'rollout-b.jsonl'), 'utf8')).toBe('own')
    expect(fs.readFileSync(path.join(home, 'sessions', day, 'rollout-b.jsonl'), 'utf8')).toBe('own')
    prepareCodexHome(home, shared)
    expect(fs.readdirSync(sharedDay).sort()).toEqual([
      'rollout-a.jsonl',
      'rollout-b.jsonl',
      'rollout-c.jsonl'
    ])
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('links a new home even before the shared config.toml exists, by making it empty, so the first Codex start cannot write a home-only file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'))
    const shared = path.join(dir, 'dot-codex', 'config.toml')
    const home = path.join(dir, 'homes', 'work')
    prepareCodexHome(home, shared)
    expect(fs.readlinkSync(path.join(home, 'config.toml'))).toBe(shared)
    expect(fs.readFileSync(shared, 'utf8')).toBe('')
    fs.rmSync(dir, { recursive: true, force: true })
  })
})

describe('probeCodexAccounts (a probe round of every Codex account)', () => {
  it('probes again on the next call after a round in which one account failed', async () => {
    const acct = account('work')
    const readAccount = vi.fn(async () => ({ signedIn: false }))
    const pushHomeAccount = vi.fn<() => void>().mockImplementationOnce(() => {
      throw new Error('could not push')
    })
    const { probeCodexAccounts } = codexHomeAccounts({
      app: { getPath: () => '/nowhere' },
      accountViews: () => [],
      allLimitedNotice: () => undefined,
      findAccount: () => acct,
      foldHomeSignIn: () => {},
      listAccounts: () => [acct],
      noteHomeAccount: () => {},
      pushHomeAccount,
      savedHomeUsageOf: () => undefined,
      usageViews: new Map(),
      viewKey: (name, kind) => `${kind}:${name}`,
      sessionAccounts: () => undefined,
      codexSharedConfig: () => '/nowhere/config.toml',
      codexSessions: () => ({ readAccount }) as unknown as CodexSessions,
      signInInATab: async () => {
        throw new Error('no sign-in here')
      }
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await probeCodexAccounts()
    expect(logged).toHaveBeenCalledOnce()
    logged.mockRestore()
    await probeCodexAccounts()
    expect(readAccount).toHaveBeenCalledTimes(2)
  })

  it.each([
    CODEX_NOT_INSTALLED,
    'Koloft needs Codex CLI 0.161.0 or newer, and this Mac has 0.1.0. Run "codex update", then try again.',
    'Could not run Codex CLI from your shell environment.',
    'Could not load the shell environment for Codex. Check that your login shell starts successfully.'
  ])(
    'an account whose codex cannot be run says why beside the use read before, and no longer once a read fails for another cause or works: %s',
    async (reason) => {
      const acct = account('work')
      const usageViews = new Map<string, Partial<AccountView>>()
      const cannotRun: BackendAvailability = { id: 'codex', available: false, reason }
      const runs: BackendAvailability = { id: 'codex', available: true }
      let program = runs
      let readFails = false
      const { probeCodexAccounts } = codexHomeAccounts({
        app: { getPath: () => '/nowhere' },
        accountViews: () => [],
        allLimitedNotice: () => undefined,
        findAccount: () => acct,
        foldHomeSignIn: () => {},
        listAccounts: () => [acct],
        noteHomeAccount: () => {},
        pushHomeAccount: () => {},
        savedHomeUsageOf: () => undefined,
        usageViews,
        viewKey: (name, kind) => `${kind}:${name}`,
        sessionAccounts: () => undefined,
        codexSharedConfig: () => '/nowhere/config.toml',
        codexSessions: () =>
          ({
            readAccount: async () => {
              if (readFails || !program.available) throw new Error('could not read')
              return {
                signedIn: true,
                limits: { rateLimits: { primary: { usedPercent: 40, windowDurationMins: 10080 } } }
              }
            },
            availability: async () => program
          }) as unknown as CodexSessions,
        signInInATab: async () => {
          throw new Error('no sign-in here')
        }
      })
      const readAndSay = async (): Promise<{ used: number | null; failure: string | null }> => {
        await probeCodexAccounts()
        const row = codexUsage.account(
          { ...acct, ...usageViews.get('codex-home:work') },
          Date.now()
        )
        return { used: row.bars[0].used, failure: row.failureBesideBars }
      }
      expect(await readAndSay()).toEqual({ used: 0.4, failure: null })
      program = cannotRun
      expect(await readAndSay()).toEqual({ used: 0.4, failure: reason })
      program = runs
      readFails = true
      expect(await readAndSay()).toEqual({ used: 0.4, failure: 'Probe failed: network' })
      program = cannotRun
      expect(await readAndSay()).toEqual({ used: 0.4, failure: reason })
      program = runs
      readFails = false
      expect(await readAndSay()).toEqual({ used: 0.4, failure: null })
    }
  )
})

describe('pickCodexHome (starting a Codex session)', () => {
  let dir = ''
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-launch-')))
  })
  afterEach(() => {
    vi.useRealTimers()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const RAN_ON_BLOCKED = 'session-that-ran-on-blocked'

  const readJustNow = (name: string, over: Partial<AccountView> = {}): AccountView =>
    account(name, {
      limits: { windows: [{ minutes: 10080, used: 0.1, resetsAt: 0 }], at: Date.now() },
      ...over
    })

  const LAST_RAN_ON_BUSY = 'session-last-on-busy'
  const RAN_ON = new Map([
    [LAST_RAN_ON_BUSY, 'busy'],
    [RAN_ON_BLOCKED, 'blocked']
  ])
  const launcher = (...accts: AccountView[]) => {
    const readAccount = vi.fn(async (_home: string) => {
      throw new Error('offline')
    })
    const { pickCodexHome } = codexHomeAccounts({
      app: { getPath: () => dir },
      accountViews: () => accts,
      allLimitedNotice: () => undefined,
      findAccount: (name) => accts.find((a) => a.name === name),
      foldHomeSignIn: () => {},
      listAccounts: () => accts,
      noteHomeAccount: () => {},
      pushHomeAccount: () => {},
      savedHomeUsageOf: () => undefined,
      usageViews: new Map(),
      viewKey: (name, kind) => `${kind}:${name}`,
      sessionAccounts: () => ({
        of: (backend, id) => {
          const name = backend === 'codex' && id ? RAN_ON.get(id) : undefined
          return name ? { name, kind: 'codex-home' } : undefined
        }
      }),
      codexSharedConfig: () => path.join(dir, 'config.toml'),
      codexSessions: () =>
        ({
          readAccount,
          launchedSessions: () => [],
          availability: async () => ({ id: 'codex', available: true })
        }) as unknown as CodexSessions,
      signInInATab: async () => {
        throw new Error('no sign-in here')
      }
    })
    return { pickCodexHome, readAccount }
  }

  const roundEnds = () => new Promise((resolve) => setImmediate(resolve))

  it('a resumed session goes back to the account it ran on, though another has more room', () => {
    const { pickCodexHome } = launcher(
      readJustNow('roomy'),
      readJustNow('busy', {
        limits: { windows: [{ minutes: 10080, used: 0.7, resetsAt: 0 }], at: Date.now() }
      })
    )
    expect(pickCodexHome(LAST_RAN_ON_BUSY)?.account).toBe('busy')
    expect(pickCodexHome()?.account).toBe('roomy')
  })

  it('starting a session reads again an account whose last read failed, even while the usage from the read before it is under 5 minutes old, and leaves an account whose last read worked', () => {
    const { pickCodexHome, readAccount } = launcher(
      readJustNow('failed', { probeError: 'network' }),
      readJustNow('fine')
    )
    pickCodexHome()
    expect(readAccount.mock.calls.map(([home]) => path.basename(home))).toEqual(['failed'])
  })

  it.each([
    ['a folder every account shares', 'sessions'],
    ['the folder above the account’s, so the path asked for does not exist', 'codex-homes']
  ])(
    'when a file is in the way of the account’s folder (%s), starting a session is refused in words that name the account and that file, not with the raw file-system error',
    (_, blocked) => {
      const blocker = path.join(dir, blocked)
      fs.writeFileSync(blocker, '')
      const { pickCodexHome } = launcher(readJustNow('work'))
      let refusal = ''
      try {
        pickCodexHome()
      } catch (e) {
        refusal = (e as Error).message
      }
      expect(refusal).toContain('"work"')
      expect(refusal).toContain(`at ${blocker}.`)
      expect(refusal).not.toMatch(/EEXIST|ENOTDIR|file already exists/)
    }
  )

  it('when a folder is in the way of the shared config.toml, starting a session is refused in words that name it, not with the raw file-system error', () => {
    const blocker = path.join(dir, 'config.toml')
    fs.mkdirSync(blocker)
    const { pickCodexHome } = launcher(readJustNow('work'))
    expect(() => pickCodexHome()).toThrow(`a folder is in the way at ${blocker}.`)
  })

  const usedThisWeek = (fraction: number): Partial<AccountView> => ({
    limits: { windows: [{ minutes: 10080, used: fraction, resetsAt: 0 }], at: Date.now() }
  })

  const fileInTheWayOf = (name: string): string => {
    const blocker = codexHomeOf(dir, name)
    fs.mkdirSync(path.dirname(blocker), { recursive: true })
    fs.writeFileSync(blocker, '')
    return blocker
  }

  it.each([
    ['a new session', undefined, undefined, 'next'],
    ['a session resumed after it ran on that account', RAN_ON_BLOCKED, undefined, 'next'],
    [
      'a session whose model only that account and the fullest one list',
      undefined,
      { blocked: 'gpt-6.1-sol', fuller: 'gpt-6.1-sol' },
      'fuller'
    ]
  ])(
    'when a file is in the way of one account’s own folder, %s starts on the next best account it can run on, in that account’s own folder, and on the first one again once the file is moved away',
    (_, resumed, onAccounts, nextBest) => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      onTestFinished(() => logged.mockRestore())
      const blocker = fileInTheWayOf('blocked')
      const { pickCodexHome } = launcher(
        readJustNow('blocked', usedThisWeek(0.1)),
        readJustNow('fuller', usedThisWeek(0.7)),
        readJustNow('next', usedThisWeek(0.4))
      )
      const configIn = (home: string): string => fs.readlinkSync(path.join(home, 'config.toml'))

      const passedOver = pickCodexHome(resumed, onAccounts)!
      expect(passedOver).toMatchObject({ account: nextBest, home: codexHomeOf(dir, nextBest) })
      expect(configIn(passedOver.home)).toBe(path.join(dir, 'config.toml'))

      fs.rmSync(blocker)
      const back = pickCodexHome(resumed, onAccounts)!
      expect(back).toMatchObject({ account: 'blocked', home: blocker })
      expect(configIn(back.home)).toBe(path.join(dir, 'config.toml'))
    }
  )

  it.each([
    ['a file is in the way of its own folder too', ['blocked', 'other'], 0.4, undefined],
    ['it is used up', ['blocked'], 1, undefined],
    ['it does not list the model asked for', ['blocked'], 0.4, { blocked: 'gpt-6.1-sol' }]
  ])(
    'when a file is in the way of one account’s own folder and the only other account cannot take the session (%s), starting it is refused in words that name an account and the file in its way',
    (_, blocked, usedOfTheOther, onAccounts) => {
      blocked.forEach(fileInTheWayOf)
      const { pickCodexHome } = launcher(
        readJustNow('blocked', usedThisWeek(0.1)),
        readJustNow('other', usedThisWeek(usedOfTheOther))
      )
      expect(() => pickCodexHome(undefined, onAccounts)).toThrow(
        /"(blocked|other)": a file is in the way at .*\/codex-homes\/\1\. Move it/
      )
    }
  )

  it('starts a session whose model only some accounts list on one of those, the one with the most room among them, even when it has no room left', () => {
    const { pickCodexHome } = launcher(
      readJustNow('roomy'),
      readJustNow('full', {
        limits: { windows: [{ minutes: 10080, used: 1, resetsAt: 0 }], at: Date.now() }
      }),
      readJustNow('busy', {
        limits: { windows: [{ minutes: 10080, used: 0.7, resetsAt: 0 }], at: Date.now() }
      })
    )
    expect(pickCodexHome(undefined, { full: 'gpt-6.1-sol' })?.account).toBe('full')
    expect(pickCodexHome(undefined, { full: 'gpt-6.1-sol', busy: 'gpt-6.3-sol' })?.account).toBe(
      'busy'
    )
    expect(pickCodexHome(undefined, {})?.account).toBe('roomy')
    expect(pickCodexHome()?.account).toBe('roomy')
  })

  it('while reads keep failing, starting sessions reads an account again at most once every 30 seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { pickCodexHome, readAccount } = launcher(readJustNow('work', { probeError: 'network' }))
    pickCodexHome()
    await roundEnds()
    vi.advanceTimersByTime(FAILED_READ_RETRY_MS)
    pickCodexHome()
    await roundEnds()
    expect(readAccount).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(1)
    pickCodexHome()
    expect(readAccount).toHaveBeenCalledTimes(2)
  })
})

describe('acting on a Codex account', () => {
  const resetsWith = (
    outcome: string
  ): {
    accounts: AgentAccounts
    useResetCredit: ReturnType<typeof vi.fn>
    readAccount: ReturnType<typeof vi.fn>
  } => {
    const acct = account('work')
    const useResetCredit = vi.fn(async () => outcome)
    const readAccount = vi.fn(async () => ({ signedIn: false }))
    const { accounts } = codexHomeAccounts({
      app: { getPath: () => '/data' },
      accountViews: () => [],
      allLimitedNotice: () => undefined,
      findAccount: (name) => (name === acct.name ? acct : undefined),
      foldHomeSignIn: () => {},
      listAccounts: () => [acct],
      noteHomeAccount: () => {},
      pushHomeAccount: () => {},
      savedHomeUsageOf: () => undefined,
      usageViews: new Map(),
      viewKey: (name, kind) => `${kind}:${name}`,
      sessionAccounts: () => undefined,
      codexSharedConfig: () => '/data/config.toml',
      codexSessions: () => ({ useResetCredit, readAccount }) as unknown as CodexSessions,
      signInInATab: async () => {
        throw new Error('no sign-in here')
      }
    })
    return { accounts, useResetCredit, readAccount }
  }

  it('uses a saved reset on the account named, answers what Codex said, and reads its limits again', async () => {
    const { accounts, useResetCredit, readAccount } = resetsWith('noCredit')

    expect(await accounts.act('codex-home', 'work', USE_A_SAVED_RESET)).toBe('noCredit')
    expect(useResetCredit).toHaveBeenCalledWith(codexHomeOf('/data', 'work'))
    expect(readAccount).toHaveBeenCalledOnce()
  })

  it('answers that the reset failed for an account it does not keep, without asking Codex', async () => {
    const { accounts, useResetCredit } = resetsWith('reset')

    expect(await accounts.act('codex-home', 'gone', USE_A_SAVED_RESET)).toBe('failed')
    expect(useResetCredit).not.toHaveBeenCalled()
  })

  it('answers that there is no such action for any other action, without asking Codex', async () => {
    const { accounts, useResetCredit, readAccount } = resetsWith('reset')

    expect(await accounts.act('codex-home', 'work', 'anAction')).toBe(NO_SUCH_ACTION)
    expect(useResetCredit).not.toHaveBeenCalled()
    expect(readAccount).not.toHaveBeenCalled()
  })
})

describe('the models one Codex account lists', () => {
  it('are read from that account’s own home', async () => {
    const homesAsked: string[] = []
    const { listedModelsOf } = codexHomeAccounts({
      app: { getPath: () => '/data' },
      accountViews: () => [],
      allLimitedNotice: () => undefined,
      findAccount: () => undefined,
      foldHomeSignIn: () => {},
      listAccounts: () => [account('work'), account('home')],
      noteHomeAccount: () => {},
      pushHomeAccount: () => {},
      savedHomeUsageOf: () => undefined,
      usageViews: new Map(),
      viewKey: (name, kind) => `${kind}:${name}`,
      sessionAccounts: () => undefined,
      codexSharedConfig: () => '/data/config.toml',
      codexSessions: () =>
        ({
          listedModels: async (home: string) => {
            homesAsked.push(home)
            return [{ id: 'gpt-6.1-sol', efforts: ['low'] }]
          }
        }) as unknown as CodexSessions,
      signInInATab: async () => {
        throw new Error('no sign-in here')
      }
    })
    expect(await listedModelsOf('home')).toEqual([{ id: 'gpt-6.1-sol', efforts: ['low'] }])
    expect(homesAsked).toEqual([codexHomeOf('/data', 'home')])
  })
})

describe('a Codex account', () => {
  const signInFails = () => vi.fn(async () => ({ ok: false as const, error: 'duplicate' as const }))

  const accountsTouching = (
    touched: string[],
    signInInATab: ReturnType<typeof signInFails>
  ): AgentAccounts => {
    const touch = (dep: string) => (): undefined => {
      touched.push(dep)
      return undefined
    }
    return codexHomeAccounts({
      app: { getPath: () => '/nowhere' },
      accountViews: () => [],
      allLimitedNotice: touch('allLimitedNotice'),
      findAccount: touch('findAccount'),
      foldHomeSignIn: touch('foldHomeSignIn'),
      listAccounts: () => [],
      noteHomeAccount: touch('noteHomeAccount'),
      pushHomeAccount: touch('pushHomeAccount'),
      savedHomeUsageOf: touch('savedHomeUsageOf'),
      usageViews: new Map(),
      viewKey: (name, kind) => `${kind}:${name}`,
      sessionAccounts: touch('sessionAccounts'),
      codexSharedConfig: () => '/nowhere/config.toml',
      codexSessions: () => {
        touched.push('codexSessions')
        return null
      },
      signInInATab
    }).accounts
  }

  it('signs in in a terminal tab, and has nothing running to cancel: the sign-in is that tab, which ends when the user closes it', async () => {
    const touched: string[] = []
    const signInInATab = signInFails()
    const accounts = accountsTouching(touched, signInInATab)

    expect(await accounts.signIn('codex-home', 'work', true)).toEqual({
      ok: false,
      error: 'duplicate'
    })
    expect(signInInATab).toHaveBeenCalledWith('codex-home', 'work', true, {
      homeLogin: expect.any(Function),
      probeHomeAccount: expect.any(Function)
    })
    accounts.cancelSignIn('codex-home', 'work')
    expect(touched).toEqual([])
  })
})
