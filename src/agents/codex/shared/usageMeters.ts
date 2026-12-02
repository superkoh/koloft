import type { AccountView, WindowLimits } from '@shared/types'
import { SIGN_IN_FOLDER_KINDS } from '@shared/types'
import { heaviestOf, homeWalled, oldestAt, usableAccounts } from '@shared/accountUsage'

export function codexHeaviest(limits: WindowLimits): number {
  return heaviestOf(limits.windows)
}

// CODEX§15
export function codexWalled(limits: WindowLimits): boolean {
  return limits.reached === true || codexHeaviest(limits) >= 1
}

export function codexResetOffered(a: AccountView): boolean {
  return (
    a.status === 'ok' &&
    !!a.limits &&
    codexWalled(a.limits) &&
    (a.limits.resets?.available ?? 0) > 0
  )
}

export interface CodexPoolSnapshot {
  measured: number
  usable: number
  walled: number
  tension: number
  windows: { minutes: number; mean: number }[]
  earliestBack: number | null
  oldestAt: number | null
}

// CODEX§15
export function codexPoolSnapshot(members: AccountView[], nowMs: number): CodexPoolSnapshot {
  const nowSec = Math.floor(nowMs / 1000)
  const live = usableAccounts(members, SIGN_IN_FOLDER_KINDS)
  const M = live.filter((a) => a.limits !== undefined)
  const limitsOf = (a: AccountView): WindowLimits => a.limits as WindowLimits
  const walledRows = M.filter((a) => homeWalled(a, nowSec))
  const mean = (xs: number[]): number => xs.reduce((s, x) => s + x, 0) / xs.length
  const minutes = [...new Set(M.flatMap((a) => limitsOf(a).windows.map((w) => w.minutes)))].sort(
    (x, y) => x - y
  )
  let earliestBack: number | null = null
  for (const a of walledRows)
    for (const w of limitsOf(a).windows)
      if (
        w.used >= 1 &&
        w.resetsAt > nowSec &&
        (earliestBack === null || w.resetsAt < earliestBack)
      )
        earliestBack = w.resetsAt
  return {
    measured: M.length,
    usable: live.length - walledRows.length,
    walled: walledRows.length,
    tension: M.length
      ? mean(
          M.map((a) => (walledRows.includes(a) ? 1 : Math.min(heaviestOf(limitsOf(a).windows), 1)))
        )
      : 0,
    windows: minutes.map((m) => ({
      minutes: m,
      mean: mean(
        M.flatMap((a) =>
          limitsOf(a)
            .windows.filter((w) => w.minutes === m)
            .map((w) => Math.min(w.used, 1))
        )
      )
    })),
    earliestBack,
    oldestAt: oldestAt(M)
  }
}
