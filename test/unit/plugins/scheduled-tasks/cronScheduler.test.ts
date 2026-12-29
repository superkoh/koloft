import { describe, expect, it, vi } from 'vitest'
import type { CronJob, Schedule } from '@shared/types'
import { owedRun } from '../../../../src/plugins/scheduled-tasks/main/cronScheduler'

function job(schedule: Schedule, over: Partial<CronJob> = {}): CronJob {
  return {
    id: 'j1',
    workspacePath: '/ws/a',
    name: 'Nightly report',
    task: '/daily-report',
    schedule,
    permission: 'same',
    enabled: true,
    createdAt: 0,
    history: [],
    ...over
  }
}

function at(mo: number, d: number, h: number, mi: number, s = 0): number {
  return new Date(2026, mo - 1, d, h, mi, s, 0).getTime()
}

const DAILY: Schedule = { kind: 'daily', at: '09:00' }
const WED_SEP_2 = 2

describe('owedRun — the times that passed since they were last checked', () => {
  it.each<{ schedule: Schedule; missed: number[] }>([
    { schedule: DAILY, missed: [at(9, 2, 9, 0), at(9, 3, 9, 0), at(9, 4, 9, 0)] },
    {
      schedule: { kind: 'weekly', days: [3, 5], at: '09:00' },
      missed: [at(9, WED_SEP_2, 9, 0), at(9, 4, 9, 0)]
    },
    {
      schedule: { kind: 'every', n: 12, unit: 'hours' },
      missed: [
        at(9, 2, 12, 0),
        at(9, 3, 0, 0),
        at(9, 3, 12, 0),
        at(9, 4, 0, 0),
        at(9, 4, 12, 0),
        at(9, 5, 0, 0)
      ]
    },
    { schedule: { kind: 'once', date: '2026-09-03', at: '09:00' }, missed: [at(9, 3, 9, 0)] }
  ])(
    '$schedule.kind: however many were missed, one run is due now, and each missed time is named',
    ({ schedule, missed }) => {
      const now = at(9, 5, 8, 0)
      expect(owedRun(job(schedule, { timesCheckedUntil: at(9, 2, 8, 0) }), now)).toEqual({
        dueAt: now,
        missed,
        late: true
      })
    }
  )

  it('a newest time still in its five minutes is the one run, at its own time, and only the older ones are missed', () => {
    const j = job(DAILY, { timesCheckedUntil: at(9, 1, 9, 0) })
    expect(owedRun(j, at(9, 3, 9, 3))).toEqual({
      dueAt: at(9, 3, 9, 0),
      missed: [at(9, 2, 9, 0)],
      late: true
    })
  })

  it('a wait after each run that ran out is due now and never missed, late once it ran out more than five minutes ago, and one still going owes nothing', () => {
    const j = job({ kind: 'after', n: 1, unit: 'hours' }, { waitFrom: at(9, 2, 9, 0) })
    expect(owedRun(j, at(9, 2, 9, 59))).toBeNull()
    for (const [now, late] of [
      [at(9, 2, 10, 5), false],
      [at(9, 2, 10, 5, 1), true]
    ] as const)
      expect(owedRun(j, now)).toEqual({ dueAt: now, missed: [], late })
  })

  it('a time already checked, a job that is off, and a job whose times were never checked owe nothing', () => {
    const now = at(9, 3, 10, 0)
    expect(owedRun(job(DAILY, { timesCheckedUntil: at(9, 3, 9, 0) }), now)).toBeNull()
    expect(
      owedRun(job(DAILY, { timesCheckedUntil: at(9, 1, 9, 0), enabled: false }), now)
    ).toBeNull()
    expect(owedRun(job(DAILY), now)).toBeNull()
  })

  it('a one-time job whose time was over before its times were first checked is missed and not run', () => {
    const j = job({ kind: 'once', date: '2026-09-01', at: '09:00' })
    expect(owedRun({ ...j, timesCheckedUntil: at(9, 3, 9, 0) }, at(9, 3, 9, 5))).toEqual({
      missed: [at(9, 1, 9, 0)],
      late: true
    })
  })
})

describe('the spin guard', () => {
  it('stops after one time when nextRun stands still', async () => {
    vi.resetModules()
    const stuck = at(9, 2, 10, 0)
    vi.doMock('@shared/schedule', () => ({ nextRun: () => new Date(stuck) }))
    const mod = await import('../../../../src/plugins/scheduled-tasks/main/cronScheduler')
    const j = job({ kind: 'daily', at: '10:00' }, { timesCheckedUntil: at(9, 2, 9, 59) })
    const now = at(9, 2, 10, 20)
    expect(mod.owedRun(j, now)).toEqual({ dueAt: now, missed: [stuck], late: true })
    vi.doUnmock('@shared/schedule')
    vi.resetModules()
  })
})
