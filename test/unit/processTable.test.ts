import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { tempFolderGoneAfterTheTest } from './helpers/tempFolder'
import { A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN } from './helpers/busyMachine'
import { processTables, type ProcessTable, type ProcessTables } from '../../src/main/processTable'

const ROW = ' 4242     1  4242 S    01:00 0:00.10 Sat Oct 17 01:29:13 2026     /bin/sleep 30\n'
const LIVENESS_ROUND_MS = 2500
const CODEX_ROUND_MS = 5000
const ONE_MINUTE_MS = 60_000
const HOLD_30_S = 'setTimeout(()=>{},30000)'
const PS_ON_A_BUSY_MAC_MS = 15_000

afterEach(() => {
  vi.useRealTimers()
})

function countingTables(): { tables: ProcessTables; runs: () => number } {
  let runs = 0
  return {
    tables: processTables(async () => {
      runs++
      return ROW
    }),
    runs: () => runs
  }
}

function tablesWhosePsAnswersWhenTold(): {
  tables: ProcessTables
  answer: (run: number) => void
  runs: () => number
} {
  const answers: ((stdout: string) => void)[] = []
  return {
    tables: processTables(() => new Promise((resolve) => answers.push(resolve))),
    answer: (run) => answers[run](ROW),
    runs: () => answers.length
  }
}

describe('one process table shared by every reader', () => {
  it('a 2.5 s round and a 5 s round together start one ps per 2.5 s, and the 2.5 s round never reads the same table twice in a row', async () => {
    vi.useFakeTimers()
    const { tables, runs } = countingTables()
    const seenByLiveness: ProcessTable[] = []
    setInterval(async () => {
      const table = await tables.eachRound(LIVENESS_ROUND_MS)
      if (table) seenByLiveness.push(table)
    }, LIVENESS_ROUND_MS)
    await vi.advanceTimersByTimeAsync(1700)
    setInterval(() => void tables.eachRound(CODEX_ROUND_MS), CODEX_ROUND_MS)
    await vi.advanceTimersByTimeAsync(ONE_MINUTE_MS - 1700)
    expect(runs()).toBe(ONE_MINUTE_MS / LIVENESS_ROUND_MS)
    for (let i = 1; i < seenByLiveness.length; i++)
      expect(seenByLiveness[i]).not.toBe(seenByLiveness[i - 1])
  })

  it('a 5 s round alone starts one ps per 5 s', async () => {
    vi.useFakeTimers()
    const { tables, runs } = countingTables()
    setInterval(() => void tables.eachRound(CODEX_ROUND_MS), CODEX_ROUND_MS)
    await vi.advanceTimersByTimeAsync(ONE_MINUTE_MS)
    expect(runs()).toBe(ONE_MINUTE_MS / CODEX_ROUND_MS)
  })

  it('a reader that needs a fresh table never gets one from a ps that began before it asked, and readers who asked meanwhile share the next ps', async () => {
    const { tables, runs } = countingTables()
    const [running, next, alsoNext] = await Promise.all([
      tables.fresh(),
      tables.fresh(),
      tables.fresh()
    ])
    expect(next).not.toBe(running)
    expect(alsoNext).toBe(next)
    expect(runs()).toBe(2)
  })

  it('a reader that needs a table begun now gets one while an older ps still hangs; readers who ask at the same moment share that ps, and one who asks later gets its own', async () => {
    const { tables, answer, runs } = tablesWhosePsAnswersWhenTold()
    void tables.fresh()
    const [first, second] = [tables.startedNow(), tables.startedNow()]
    expect(runs()).toBe(2)
    answer(1)
    expect(await first).not.toBeNull()
    expect(await second).toBe(await first)
    await new Promise((nextMoment) => setImmediate(nextMoment))
    void tables.startedNow()
    expect(runs()).toBe(3)
  })

  it('a reader that needs a fresh table, and asked after a ps begun now had started, waits for one that begins after it asked, also when an earlier reader already waits for the older ps to answer', async () => {
    const { tables, answer, runs } = tablesWhosePsAnswersWhenTold()
    void tables.fresh()
    void tables.fresh()
    void tables.startedNow()
    const askedLast = tables.fresh()
    expect(runs()).toBe(2)
    answer(0)
    await vi.waitFor(() => expect(runs()).toBe(3))
    answer(2)
    expect(await askedLast).not.toBeNull()
  })

  it('a round never gets an older table in place of a newer one already read, when the older ps answers last', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { tables, answer } = tablesWhosePsAnswersWhenTold()
    const older = tables.fresh()
    vi.advanceTimersByTime(1)
    const newer = tables.startedNow()
    answer(1)
    await newer
    answer(0)
    await older
    expect(await tables.eachRound(LIVENESS_ROUND_MS)).toBe(await newer)
  })
})

// PLATFORM§3
describe('the real ps, read in the user’s own locale', () => {
  const saved = { LC_ALL: process.env.LC_ALL, LANG: process.env.LANG }

  afterEach(() => {
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
  })

  it(
    'reads every row when LC_ALL names a locale whose dates ps prints its own way, and keeps the command’s own characters',
    async () => {
      process.env.LC_ALL = 'zh_CN.UTF-8'
      process.env.LANG = 'zh_CN.UTF-8'
      const child = spawn(process.execPath, ['-e', HOLD_30_S, '目录'], { stdio: 'ignore' })
      try {
        await new Promise((r) => child.once('spawn', r))
        const table = await processTables().fresh()
        const row = table?.byPid.get(child.pid!)
        expect(row?.command).toBe(`${process.execPath} -e ${HOLD_30_S} 目录`)
        expect(row?.ppid).toBe(process.pid)
        expect(table!.byPid.get(process.pid)).toBeDefined()
      } finally {
        child.kill()
      }
    },
    PS_ON_A_BUSY_MAC_MS
  )
})

it(
  'a ps that hangs and ignores the polite signal to stop is no longer waited for and is ended, and the next reader gets a table',
  async () => {
    const endHungPs = (): boolean =>
      process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGKILL')
    const cleanUp = async (): Promise<void> => {
      process.env.PATH = saved
      try {
        endHungPs()
      } catch {}
    }
    const saved = process.env.PATH
    const dir = tempFolderGoneAfterTheTest('koloft-ps-', cleanUp)
    const pidFile = path.join(dir, 'pid')
    fs.writeFileSync(
      path.join(dir, 'ps'),
      `#!/bin/sh\ntrap '' TERM\necho $$ > '${pidFile}'\nexec sleep 60\n`,
      { mode: 0o755 }
    )
    process.env.PATH = `${dir}:${saved}`
    const tables = processTables()
    const hangs = tables.fresh()
    const next = tables.fresh()
    await vi.waitFor(
      () => expect(fs.readFileSync(pidFile, 'utf8')).toMatch(/\d+\n/),
      A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
    )
    process.env.PATH = saved
    expect(await hangs).toBeNull()
    expect((await next)?.byPid.get(process.pid)).toBeDefined()
    expect(endHungPs).toThrow('ESRCH')
  },
  PS_ON_A_BUSY_MAC_MS
)
