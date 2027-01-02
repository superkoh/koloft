import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UsageCache, type AgentWithUsage } from '../../src/main/usageCache'
import type { ScannedFile, UsageFile } from '../../src/core/agent/usage'
import { scanClaudeCalls } from '../../src/agents/claude/main/usageWorkerScan'
import { claudeUsage } from '../../src/agents/claude/main/claudeUsage'
import {
  placedByOwnRowThenFolder,
  storedSessionsUsage
} from '../../src/agents/kit/main/storedUsage'
import { costUsdOf } from '../../src/shared/pricing'
import { resolvePricing } from '../../src/core/agent/prices'
import type { UsageRead, UsageRecord } from '../../src/shared/types'

function record(sessionId: string, outTok: number): UsageRecord {
  return {
    sessionId,
    day: '2026-10-15',
    model: 'claude-opus-5-5',
    inTok: 1,
    outTok,
    cacheWriteTok: 0,
    cacheWrite1hTok: 0,
    cacheReadTok: 0,
    surchargeUsd: 0
  }
}

interface Run {
  files: UsageFile[]
  scanned: (file: ScannedFile) => void
  ended: () => void
}

let dir: string
let listed: UsageFile[]
let stats: Map<string, { mtimeMs: number; size: number }>
let runs: Run[]
let changes: number
let places: Map<string, { workspace: string; title: string }>

function agentsPlacingByThisTest(): AgentWithUsage[] {
  const stored = () => ({
    usagePlaces: () =>
      placedByOwnRowThenFolder(
        (id) => places.get(id),
        (folder) => folder
      )
  })
  return [
    {
      id: 'claude',
      usage: claudeUsage(
        () => ({ transcriptFiles: () => [], sessionPlaces: () => places }),
        path.join(dir, 'projects')
      )
    },
    { id: 'codex', usage: storedSessionsUsage(stored, async () => []) },
    { id: 'agy', usage: storedSessionsUsage(stored, async () => []) }
  ]
}

const savedCache = (): string => path.join(dir, 'usage-cache.json')

function cache(scanner = 'scanner-1'): UsageCache {
  return new UsageCache({
    cacheFile: savedCache,
    scanner: () => scanner,
    listFiles: async () => listed,
    stat: async (file) => stats.get(file),
    scan: (files, scanned, ended) => void runs.push({ files, scanned, ended }),
    agents: agentsPlacingByThisTest,
    changed: () => void changes++
  })
}

function finish(run: Run, recordsByFile: Record<string, UsageRecord[]>): void {
  for (const [file, records] of Object.entries(recordsByFile)) run.scanned({ file, records })
  run.ended()
}

const BIG_HISTORY = { files: 400, callsInEach: 500 }

function bigTranscript(nth: number): ReturnType<typeof scanClaudeCalls> {
  return scanClaudeCalls(
    Array.from({ length: BIG_HISTORY.callsInEach }, (_, i) =>
      JSON.stringify({
        type: 'assistant',
        sessionId: `s${nth}`,
        requestId: 'req',
        timestamp: '2026-10-24T09:00:00.000Z',
        message: {
          id: i ? `msg_${nth}_${i}` : 'msg_copied_into_every_transcript',
          model: 'claude-sonnet-5-5',
          usage: { input_tokens: 1, output_tokens: 1 }
        }
      })
    ).join('\n')
  )
}

function forgetWhatScanned(file: string): void {
  const saved = JSON.parse(fs.readFileSync(savedCache(), 'utf8'))
  delete saved[file].scannedBy
  fs.writeFileSync(savedCache(), JSON.stringify(saved))
}

const A = '/p/ws/a.jsonl'
const B = '/p/ws/b.jsonl'

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-cache-'))
  listed = [
    { file: A, backend: 'claude', workspace: '/ws' },
    { file: B, backend: 'claude', workspace: '/ws' }
  ]
  stats = new Map([
    [A, { mtimeMs: 1, size: 10 }],
    [B, { mtimeMs: 1, size: 20 }]
  ])
  runs = []
  changes = 0
  places = new Map()
})

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('UsageCache', () => {
  it('does not read a file again while its mtime and size stay the same, even after a restart', async () => {
    const first = cache()
    await first.read()
    finish(runs[0], { [A]: [record('a', 5)], [B]: [record('b', 7)] })

    const again = await cache().read()

    expect(runs).toHaveLength(1)
    expect(again.reading).toBe(false)
    expect(again.rows.map((r) => r.outTok).sort()).toEqual([5, 7])
  })

  it('reads a changed file again and replaces its old records', async () => {
    const usage = cache()
    await usage.read()
    finish(runs[0], { [A]: [record('a', 5)], [B]: [record('b', 7)] })
    stats.set(A, { mtimeMs: 2, size: 30 })

    await usage.read()
    expect(runs[1].files.map((f) => f.file)).toEqual([A])
    finish(runs[1], { [A]: [record('a', 50)] })

    const { rows } = await usage.read()
    expect(rows.map((r) => r.outTok).sort()).toEqual([50, 7])
  })

  it('reads an unchanged file again when an older scanner, or nobody knows which, made its records, and counts those until it is read, even when a read of it fails', async () => {
    await cache().read()
    finish(runs[0], { [A]: [record('a', 5)], [B]: [record('b', 7)] })
    forgetWhatScanned(B)
    const outToks = (read: UsageRead): number[] => read.rows.map((r) => r.outTok)

    const updated = cache('scanner-2')
    expect(outToks(await updated.read())).toEqual([5, 7])
    expect(runs[1].files.map((f) => f.file)).toEqual([A, B])
    finish(runs[1], { [A]: [record('a', 50)] })

    expect(outToks(await updated.read())).toEqual([50, 7])
    expect(runs[2].files.map((f) => f.file)).toEqual([B])
    finish(runs[2], { [B]: [record('b', 70)] })

    expect(outToks(await cache('scanner-2').read())).toEqual([50, 70])
    expect(runs).toHaveLength(3)
  })

  it('keeps the records of an unchanged Antigravity transcript when a newer scanner finds its conversation db, which named the models, gone, unless those name no model either, and asks for it no more', async () => {
    const conversation = (id: string): UsageFile => ({
      file: `/brain/${id}/transcript.jsonl`,
      backend: 'agy',
      workspace: '',
      sessionId: id,
      db: `/conversations/${id}.db`
    })
    const cleaned = conversation('cleaned')
    const neverNamed = conversation('never-named')
    const whole = conversation('whole')
    const withoutModel = (id: string, outTok: number) => ({ ...record(id, outTok), model: '' })
    listed = [cleaned, neverNamed, whole]
    stats = new Map(listed.map(({ file }) => [file, { mtimeMs: 1, size: 10 }]))
    await cache().read()
    finish(runs[0], {
      [cleaned.file]: [record('cleaned', 5)],
      [neverNamed.file]: [withoutModel('never-named', 6)],
      [whole.file]: [record('whole', 7)]
    })

    await cache('scanner-2').read()
    runs[1].scanned({
      file: cleaned.file,
      records: [withoutModel('cleaned', 50)],
      dbGone: true
    })
    runs[1].scanned({
      file: neverNamed.file,
      records: [withoutModel('never-named', 60)],
      dbGone: true
    })
    runs[1].scanned({ file: whole.file, records: [record('whole', 70)], dbGone: false })
    runs[1].ended()

    const { rows } = await cache('scanner-2').read()
    expect(runs).toHaveLength(2)
    expect(rows).toMatchObject([
      record('cleaned', 5),
      withoutModel('never-named', 60),
      record('whole', 70)
    ])
  })

  it('gives a usage cache reopened from its file its own Claude Code records, though another cache asked the same agents first', async () => {
    const shared = agentsPlacingByThisTest()
    const callOf = (session: string, out: number) =>
      JSON.stringify({
        type: 'assistant',
        sessionId: session,
        requestId: `req_${session}`,
        timestamp: '2026-10-24T09:00:00.000Z',
        message: {
          id: `msg_${session}`,
          model: 'claude-sonnet-5-5',
          usage: { input_tokens: 1, output_tokens: out }
        }
      })
    const F = '/p/ws/saved.jsonl'
    const cacheOn = (name: string, files: UsageFile[], agents: () => AgentWithUsage[]) => {
      const own: Run[] = []
      const usage = new UsageCache({
        cacheFile: () => path.join(dir, `${name}.json`),
        scanner: () => 'scanner-1',
        listFiles: async () => files,
        stat: async () => ({ mtimeMs: 1, size: 1 }),
        scan: (files, scanned, ended) => void own.push({ files, scanned, ended }),
        agents,
        changed: () => {}
      })
      return { usage, own }
    }
    const saved = cacheOn('saved', [{ file: F, backend: 'claude', workspace: '/ws' }], () =>
      agentsPlacingByThisTest()
    )
    await saved.usage.read()
    saved.own[0].scanned({ file: F, records: [], claudeCalls: scanClaudeCalls(callOf('s', 9)) })
    saved.own[0].ended()
    await cacheOn('empty', [], () => shared).usage.read()

    const reopened = cacheOn(
      'saved',
      [{ file: F, backend: 'claude', workspace: '/ws' }],
      () => shared
    )
    const { rows } = await reopened.usage.read()

    expect(reopened.own).toHaveLength(0)
    expect(rows.map((r) => [r.sessionId, r.outTok])).toEqual([['s', 9]])
  })

  it('drops the records of a file that is gone', async () => {
    const usage = cache()
    await usage.read()
    finish(runs[0], { [A]: [record('a', 5)], [B]: [record('b', 7)] })
    listed = listed.filter((f) => f.file !== B)

    const { rows } = await usage.read()

    expect(runs).toHaveLength(1)
    expect(rows.map((r) => r.sessionId)).toEqual(['a'])
    expect((await cache().read()).rows.map((r) => r.sessionId)).toEqual(['a'])
  })

  it('answers a read during a run with what is cached and reading, and starts no second run', async () => {
    const usage = cache()
    expect((await usage.read()).reading).toBe(true)
    runs[0].scanned({ file: A, records: [record('a', 5)] })

    const during = await usage.read()

    expect(runs).toHaveLength(1)
    expect(during).toMatchObject({ reading: true, rows: [{ sessionId: 'a' }] })
    finish(runs[0], { [B]: [] })
    await vi.waitFor(() => expect(changes).toBe(1))
    expect((await usage.read()).reading).toBe(false)
  })

  it('counts a very big history while other work gets its turns, and gives every read asked for meanwhile a whole answer, each call once, the last told being the finished one', async () => {
    const agents = agentsPlacingByThisTest()
    const told: { by: string; reading: boolean; calls: number }[] = []
    const callsIn = (read: UsageRead): number => read.rows.reduce((sum, r) => sum + r.outTok, 0)
    const tell = (by: string) => (read: UsageRead) =>
      void told.push({ by, reading: read.reading, calls: callsIn(read) })
    const files = Array.from({ length: BIG_HISTORY.files }, (_, i) => `/p/ws/big-${i}.jsonl`)
    const usage = new UsageCache({
      cacheFile: savedCache,
      scanner: () => 'scanner-1',
      listFiles: async () => files.map((file) => ({ file, backend: 'claude', workspace: '' })),
      stat: async () => ({ mtimeMs: 1, size: 1 }),
      scan: (files, scanned, ended) => void runs.push({ files, scanned, ended }),
      agents: () => agents,
      changed: tell('pushed')
    })
    const post = (from: number, to: number): void => {
      for (let i = from; i < to; i++)
        runs[0].scanned({
          file: files[i],
          records: [],
          claudeCalls: bigTranscript(i),
          bornAt: new Date(Date.UTC(2026, 9, 24) + i * 1000).toISOString()
        })
    }
    const half = files.length / 2
    const callsOnceIn = (transcripts: number): number =>
      1 + transcripts * (BIG_HISTORY.callsInEach - 1)
    await usage.read()
    post(0, half)

    let turnsOfOtherWork = 0
    let counting = true
    const otherWork = (): void => {
      if (!counting) return
      turnsOfOtherWork++
      setImmediate(otherWork)
    }
    const early = [usage.read().then(tell('early')), usage.read().then(tell('early'))]
    setImmediate(otherWork)
    await Promise.all(early)
    counting = false
    post(half, files.length)
    const late = usage.read().then(tell('late'))
    runs[0].ended()
    await late
    await vi.waitFor(() => expect(told).toHaveLength(4))

    expect(told).toEqual([
      { by: 'early', reading: true, calls: callsOnceIn(half) },
      { by: 'early', reading: true, calls: callsOnceIn(half) },
      { by: 'late', reading: false, calls: callsOnceIn(files.length) },
      { by: 'pushed', reading: false, calls: callsOnceIn(files.length) }
    ])
    expect(turnsOfOtherWork).toBeGreaterThan(2)
  })

  it('tells the page a read ended, with what it found, even when no file needed reading', async () => {
    const pushed: UsageRead[] = []
    const usage = new UsageCache({
      cacheFile: savedCache,
      scanner: () => 'scanner-1',
      listFiles: async () => [],
      stat: async () => undefined,
      scan: () => {},
      agents: agentsPlacingByThisTest,
      changed: (read) => void pushed.push(read)
    })

    await usage.read()

    expect(pushed).toEqual([{ rows: [], titles: {}, reading: false }])
  })

  it('reads again after a listing that failed, instead of staying "reading" for good', async () => {
    let fail = true
    const usage = new UsageCache({
      cacheFile: savedCache,
      scanner: () => 'scanner-1',
      listFiles: async () => {
        if (fail) throw new Error('no home')
        return []
      },
      stat: async () => undefined,
      scan: () => {},
      agents: agentsPlacingByThisTest,
      changed: () => {}
    })
    await expect(usage.read()).rejects.toThrow('no home')
    fail = false

    expect((await usage.read()).reading).toBe(false)
  })

  it('puts an Antigravity file under the workspace and title of the session row with its id', async () => {
    const M = '/home/.gemini/antigravity-cli/brain/m1/transcript.jsonl'
    listed = [{ file: M, backend: 'agy', workspace: '', sessionId: 'm1' }]
    stats = new Map([[M, { mtimeMs: 1, size: 10 }]])
    places.set('m1', { workspace: '/ws-agy', title: 'Sort the fixtures' })
    const usage = cache()
    await usage.read()
    finish(runs[0], { [M]: [record('m1', 5)] })

    const read = await usage.read()

    expect(read.rows).toMatchObject([{ sessionId: 'm1', backend: 'agy', workspace: '/ws-agy' }])
    expect(read.titles).toEqual({ m1: 'Sort the fixtures' })
  })

  describe("a forked Claude Code session's copied history, counted once", () => {
    const call = (session: string, id: string, usage: number[]): string =>
      JSON.stringify({
        type: 'assistant',
        sessionId: session,
        requestId: `req_${id}`,
        timestamp: '2026-10-24T09:00:00.000Z',
        message: {
          id: `msg_${id}`,
          model: 'claude-sonnet-5-5',
          usage: {
            input_tokens: 2,
            output_tokens: usage[0],
            cache_creation_input_tokens: usage[1],
            cache_read_input_tokens: usage[2],
            cache_creation: { ephemeral_1h_input_tokens: usage[1] }
          }
        }
      })
    const asked = (session: string): string[] => [
      call(session, 'read', [124, 5623, 11333]),
      call(session, 'answer', [5, 167, 16956])
    ]
    const P = '/p/ws/parent.jsonl'
    const F = '/p/ws/fork.jsonl'

    async function readParentAndFork(bornAt: { parent: string; fork: string }) {
      listed = [
        { file: F, backend: 'claude', workspace: '/ws' },
        { file: P, backend: 'claude', workspace: '/ws' }
      ]
      stats = new Map([
        [P, { mtimeMs: 1, size: 10 }],
        [F, { mtimeMs: 2, size: 20 }]
      ])
      const usage = cache()
      await usage.read()
      const texts: Record<string, string> = {
        [P]: [...asked('parent'), call('parent', 'yes', [4, 41, 17123])].join('\n'),
        [F]: [...asked('fork'), call('fork', 'ok', [4, 41, 17123])].join('\n')
      }
      for (const file of [F, P])
        runs[0].scanned({
          file,
          records: [],
          claudeCalls: scanClaudeCalls(texts[file]),
          bornAt: file === P ? bornAt.parent : bornAt.fork
        })
      runs[0].ended()
      const { rows } = await usage.read()
      return (session: string): number =>
        rows
          .filter((r) => r.sessionId === session)
          .reduce((sum, r) => sum + costUsdOf(resolvePricing(r.model)!, r), 0)
    }

    it('under the parent when the fork file starts later, as `claude -p --fork-session` and the TUI /fork write it, so the two add up to what Claude Code spent', async () => {
      const costOf = await readParentAndFork({
        parent: '2026-10-24T08:59:00.000Z',
        fork: '2026-10-24T09:05:00.000Z'
      })
      expect(costOf('parent')).toBeCloseTo(0.0292072, 9)
      expect(costOf('fork')).toBeCloseTo(0.0019203, 9)
    })

    it('once in all, when the moved file opens with the copied lines at the same moment, as /background writes it', async () => {
      const costOf = await readParentAndFork({
        parent: '2026-10-24T08:59:00.000Z',
        fork: '2026-10-24T08:59:00.000Z'
      })
      expect(costOf('parent') + costOf('fork')).toBeCloseTo(0.0311275, 9)
    })
  })

  it("names a remote Codex rollout's machine path as an ssh workspace before mapping it", async () => {
    const R = '/ud/remote/box/codex-home/sessions/rollout-1.jsonl'
    listed = [{ file: R, backend: 'codex', workspace: '', host: 'box' }]
    stats = new Map([[R, { mtimeMs: 1, size: 10 }]])
    const usage = cache()
    await usage.read()
    runs[0].scanned({ file: R, records: [record('t1', 5)], cwd: '/home/me/site' })
    runs[0].ended()

    const { rows } = await usage.read()

    expect(rows.map((r) => r.workspace)).toEqual(['ssh://box/home/me/site'])
  })
})
