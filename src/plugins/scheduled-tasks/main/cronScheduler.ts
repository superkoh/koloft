import type { CronJob, Schedule } from '@shared/types'
import { nextRun, onceAt } from '@shared/schedule'
import { afterDueAt } from '@shared/cronHistory'

export interface Owed {
  dueAt?: number
  missed: number[]
  late: boolean
}

export const MISS_WINDOW_MS = 5 * 60 * 1000
export const TICK_MS = 20 * 1000
export const WAKE_DELAY_MS = 30 * 1000

function timesPassed(s: Schedule, since: number, now: number): number[] {
  const times: number[] = []
  let due = nextRun(s, new Date(since))?.getTime()
  while (due !== undefined && due <= now) {
    times.push(due)
    const after = nextRun(s, new Date(due))?.getTime()
    if (after === undefined || after <= due) break
    due = after
  }
  return times
}

export function owedRun(job: CronJob, now: number): Owed | null {
  if (!job.enabled) return null
  const s = job.schedule
  const isLate = (due: number): boolean => now - due > MISS_WINDOW_MS
  if (s.kind === 'after') {
    const due = afterDueAt(job, s)
    return due <= now ? { dueAt: now, missed: [], late: isLate(due) } : null
  }
  const checkedUntil = job.timesCheckedUntil ?? now
  const times =
    s.kind === 'once'
      ? [onceAt(s).getTime()].filter((due) => due <= now)
      : timesPassed(s, checkedUntil, now)
  const newest = times.at(-1)
  if (newest === undefined) return null
  const missed = times.filter(isLate)
  const late = missed.length > 0
  if (!isLate(newest)) return { dueAt: newest, missed, late }
  return newest > checkedUntil ? { dueAt: now, missed, late } : { missed, late }
}
