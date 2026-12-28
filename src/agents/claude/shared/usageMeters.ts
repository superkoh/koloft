import type { AccountView, UsageSnapshot } from '@shared/types'
import {
  CAP,
  STALE_MS,
  accountWalled,
  hardLimited,
  meterLevel,
  oldestAt,
  resetElapsed,
  usableAccounts,
  windowTone,
  type MeterLevel,
  type Subline
} from '@shared/accountUsage'

export const FABLE_STOP = 0.97

export function fableExhausted(u: UsageSnapshot): boolean {
  return u.soi === 'rejected' || u.uoi >= FABLE_STOP
}

export type CapsuleGlyph =
  | { kind: 'grey' }
  | { kind: 'empty' }
  | { kind: 'walled'; stale: boolean }
  | {
      kind: 'bar'
      frac: number
      level: MeterLevel
      stale: boolean
      fable: null | { frac: number; spent: boolean }
    }

export function capsuleGlyph(a: AccountView, nowMs: number): CapsuleGlyph {
  if (a.status !== 'ok') return { kind: 'grey' }
  const u = a.usage
  if (!u) return { kind: 'empty' }
  const stale = nowMs - u.at > STALE_MS
  if (accountWalled(u, Math.floor(nowMs / 1000))) return { kind: 'walled', stale }
  const binding = Math.max(u.u5, u.u7)
  const fable = !u.hasOi
    ? null
    : fableExhausted(u)
      ? { frac: CAP, spent: true }
      : { frac: Math.min(u.uoi, CAP), spent: false }
  return {
    kind: 'bar',
    frac: Math.min(binding, CAP),
    level: meterLevel(binding),
    stale,
    fable
  }
}

export function meteredArmed(views: AccountView[], nowSec: number): boolean {
  const hasMetered = views.some((a) => a.enabled && (a.kind === 'apikey' || a.kind === 'custom'))
  if (!hasMetered) return false
  const subs = usableAccounts(views, ['oauth'])
  return subs.every((a) => (a.usage ? hardLimited(a.usage, nowSec) : false))
}

export interface PoolSnapshot {
  measured: number
  usable: number
  walled: number
  tension: number
  t5: number | null
  t7: number
  tfable: number | null
  fableSpentAll: boolean
  earliestBack: number | null
  oldestAt: number | null
}

// CC§7
export function poolSnapshot(members: AccountView[], nowMs: number): PoolSnapshot {
  const nowSec = Math.floor(nowMs / 1000)
  const live = usableAccounts(members, ['oauth'])
  const M = live.filter((a) => a.usage !== undefined)
  const isWalled = (a: AccountView): boolean => accountWalled(a.usage as UsageSnapshot, nowSec)
  const walledRows = M.filter(isWalled)
  const usable = live.filter((a) => !a.usage || !accountWalled(a.usage, nowSec)).length
  const mean = (xs: number[]): number => xs.reduce((s, x) => s + x, 0) / xs.length
  const with5h = M.filter((a) => (a.usage as UsageSnapshot).has5h)
  const t5 = with5h.length
    ? mean(with5h.map((a) => Math.min((a.usage as UsageSnapshot).u5, 1)))
    : null
  const t7 = M.length ? mean(M.map((a) => Math.min((a.usage as UsageSnapshot).u7, 1))) : 0
  const tension = M.length
    ? mean(
        M.map((a) => {
          const u = a.usage as UsageSnapshot
          return isWalled(a) ? 1 : Math.min(Math.max(u.u5, u.u7), 1)
        })
      )
    : 0
  const F = M.filter((a) => (a.usage as UsageSnapshot).hasOi)
  const tfable = F.length
    ? mean(
        F.map((a) => {
          const u = a.usage as UsageSnapshot
          return fableExhausted(u) ? 1 : Math.min(u.uoi, 1)
        })
      )
    : null
  const fableSpentAll = F.length > 0 && F.every((a) => fableExhausted(a.usage as UsageSnapshot))
  let earliestBack: number | null = null
  for (const a of walledRows) {
    const u = a.usage as UsageSnapshot
    for (const [s, r] of [
      [u.s5, u.r5],
      [u.s7, u.r7]
    ] as const) {
      if (
        windowTone(s, r, nowSec) === 'hard' &&
        r > 0 &&
        (earliestBack === null || r < earliestBack)
      )
        earliestBack = r
    }
  }
  return {
    measured: M.length,
    usable,
    walled: walledRows.length,
    tension,
    t5,
    t7,
    tfable,
    fableSpentAll,
    earliestBack,
    oldestAt: oldestAt(M)
  }
}

export function sublineFor(win: '5h' | '7d' | 'oi', u: UsageSnapshot, nowSec: number): Subline {
  if (win === 'oi') {
    if (resetElapsed(u.roi, nowSec)) return { kind: 'due', epoch: u.roi, tone: 'faint' }
    if (fableExhausted(u)) return { kind: 'spent', epoch: u.roi, tone: 'faint' }
    return u.roi > 0
      ? { kind: 'time', epoch: u.roi, tone: 'faint' }
      : { kind: 'none', epoch: 0, tone: 'faint' }
  }
  const s = win === '5h' ? u.s5 : u.s7
  const r = win === '5h' ? u.r5 : u.r7
  switch (windowTone(s, r, nowSec)) {
    case 'ok':
      return r > 0
        ? { kind: resetElapsed(r, nowSec) ? 'due' : 'time', epoch: r, tone: 'faint' }
        : { kind: 'none', epoch: 0, tone: 'faint' }
    case 'soon':
      return { kind: 'back', epoch: r, tone: 'amber' }
    case 'due':
      return { kind: 'due', epoch: r, tone: 'faint' }
    case 'hard':
      return r > 0
        ? { kind: 'back', epoch: r, tone: 'red' }
        : { kind: 'walled', epoch: 0, tone: 'red' }
  }
}

export function capsuleAria(views: AccountView[], nowMs: number): string {
  let highest = -1
  let walled = 0
  let fableSpent = 0
  for (const a of views) {
    const g = capsuleGlyph(a, nowMs)
    if (g.kind === 'walled') {
      walled++
      highest = Math.max(highest, 1)
    } else if (g.kind === 'bar' && a.usage) {
      highest = Math.max(highest, Math.min(1, Math.max(a.usage.u5, a.usage.u7)))
      if (g.fable?.spent) fableSpent++
    }
  }
  const p = poolSnapshot(views, nowMs)
  let out = `${views.length} account${views.length === 1 ? '' : 's'}`
  if (p.measured >= 2) out += `, pool ${Math.round(p.tension * 100)}%`
  if (highest >= 0) out += `, highest ${Math.round(highest * 100)}%`
  out += `, ${p.usable} usable`
  if (walled > 0) out += `, ${walled} walled`
  if (fableSpent > 0) out += `, ${fableSpent} fable spent`
  return out
}
