import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import type { ElectronApplication, Page } from '@playwright/test'
import { test, launchApp } from './helpers/app'
import { closeActiveTab, encodeCwd, seedJsonl, waitBooted } from './helpers/p1'

const RUNS_PER_SIZE = Number(process.env.RT1586_RUNS ?? 5)
const BIG_BYTES = 20 * 1024 * 1024
const SETTLE_AFTER_RESUME_MS = 4_000
const SETTLE_AFTER_CLOSE_MS = 1_500
const HOG_COUNT = Number(process.env.RT1586_HOGS ?? os.cpus().length)
const CONDITIONS: ('calm' | 'hog')[] = ['calm', 'hog']
const BIG = 'Big resume 1586'
const SMALL = 'Small resume 1586'

function fillTo(file: string, cwd: string, bytes: number): void {
  const fd = fs.openSync(file, 'a')
  const filler = 'x'.repeat(1800)
  let size = fs.statSync(file).size
  let i = 0
  const t0 = Date.now() - 86_400_000
  while (size < bytes) {
    const ts = new Date(t0 + i * 1000).toISOString()
    const toolId = `toolu_${i}`
    const lines = [
      {
        type: 'user',
        timestamp: ts,
        cwd,
        uuid: `u-${i}`,
        message: { role: 'user', content: `prompt ${i} ${filler.slice(0, 200)}` }
      },
      {
        type: 'assistant',
        timestamp: ts,
        cwd,
        uuid: `a-${i}`,
        message: {
          role: 'assistant',
          model: 'claude-opus-4-1',
          content: [
            { type: 'text', text: `answer ${i} ${filler}` },
            {
              type: 'tool_use',
              id: toolId,
              name: 'Edit',
              input: {
                file_path: path.join(cwd, `src/file-${i % 40}.ts`),
                old_string: `a${i}`,
                new_string: `b${i} ${filler.slice(0, 400)}`
              }
            }
          ],
          usage: {
            input_tokens: 1200,
            output_tokens: 300,
            cache_read_input_tokens: 40_000,
            cache_creation_input_tokens: 0
          }
        }
      },
      {
        type: 'user',
        timestamp: ts,
        cwd,
        uuid: `r-${i}`,
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: toolId, content: 'ok' }]
        }
      }
    ]
    const chunk = lines.map((l) => JSON.stringify(l)).join('\n') + '\n'
    fs.writeSync(fd, chunk)
    size += Buffer.byteLength(chunk)
    i++
  }
  fs.closeSync(fd)
}

function startHogs(n: number): ChildProcess[] {
  const hogs: ChildProcess[] = []
  for (let i = 0; i < n; i++)
    hogs.push(spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }))
  return hogs
}

async function armMainLag(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    const g = globalThis as unknown as { __rtLag?: { max: number; last: number; timer?: unknown } }
    if (!g.__rtLag) {
      g.__rtLag = { max: 0, last: Date.now() }
      const state = g.__rtLag
      state.timer = setInterval(() => {
        const now = Date.now()
        state.max = Math.max(state.max, now - state.last - 5)
        state.last = now
      }, 5)
    }
    g.__rtLag.max = 0
    g.__rtLag.last = Date.now()
  })
}

async function readMainLag(app: ElectronApplication): Promise<number> {
  return app.evaluate(() => (globalThis as unknown as { __rtLag: { max: number } }).__rtLag.max)
}

async function termKeys(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Object.keys((window as unknown as { __koloftTerms?: object }).__koloftTerms ?? {})
  )
}

async function resumeOnce(
  app: ElectronApplication,
  page: Page,
  title: string,
  id: string,
  callsFile: string,
  userData: string
): Promise<Record<string, number>> {
  const before = await termKeys(page)
  await page.evaluate(() => {
    const w = window as unknown as {
      __rt: { down?: number; seen?: number; downEpoch?: number; seenEpoch?: number }
    }
    w.__rt = {}
    document.addEventListener(
      'mousedown',
      () => {
        w.__rt.down = performance.now()
        w.__rt.downEpoch = Date.now()
      },
      { capture: true, once: true }
    )
  })
  await armMainLag(app)
  await page.locator('.ws .ws-tab', { hasText: title }).first().click()
  await page.waitForFunction(
    ({ marker, skip }) => {
      const w = window as unknown as {
        __rt: { down?: number; seen?: number; downEpoch?: number; seenEpoch?: number }
        __koloftTerms?: Record<
          string,
          {
            buffer: {
              active: {
                length: number
                getLine(i: number): { translateToString(trim?: boolean): string } | undefined
              }
            }
          }
        >
      }
      for (const [key, term] of Object.entries(w.__koloftTerms ?? {})) {
        if (skip.includes(key)) continue
        const buf = term.buffer.active
        for (let i = 0; i < buf.length; i++) {
          if (buf.getLine(i)?.translateToString(true).includes(marker)) {
            w.__rt.seen = performance.now()
            w.__rt.seenEpoch = Date.now()
            return true
          }
        }
      }
      return false
    },
    { marker: `session ${id}`, skip: before },
    { polling: 5, timeout: 30_000 }
  )
  const rt = await page.evaluate(
    () =>
      (
        window as unknown as {
          __rt: { down: number; seen: number; downEpoch: number; seenEpoch: number }
        }
      ).__rt
  )
  await page.waitForTimeout(SETTLE_AFTER_RESUME_MS)
  const mainLagMax = await readMainLag(app)
  const calls = fs.readFileSync(callsFile, 'utf8').trim().split('\n')
  const fakeStart = JSON.parse(calls[calls.length - 1]).ts as number
  const regDir = path.join(userData, 'sessions')
  const hookAt = Math.max(
    ...fs
      .readdirSync(regDir)
      .filter((n) => n.endsWith('.status.jsonl'))
      .map((n) => fs.statSync(path.join(regDir, n)).mtimeMs)
  )
  await closeActiveTab(app, page)
  await page.waitForTimeout(SETTLE_AFTER_CLOSE_MS)
  return {
    clickToText: Math.round(rt.seen - rt.down),
    clickToFakeStart: fakeStart - rt.downEpoch,
    fakeStartToHook: Math.round(hookAt - fakeStart),
    hookToText: Math.round(rt.seenEpoch - hookAt),
    mainLagMax
  }
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2)
}

test('1586: resume time of a 20 MiB vs a 0 MiB transcript, calm and under a fixed CPU hog', async ({
  env
}, testInfo) => {
  test.setTimeout(900_000)
  const ws = env.workspaces.a
  const now = Date.now()
  const bigId = seedJsonl(env, ws, { summary: BIG, timestamp: now - 60_000, mtime: now - 60_000 })
  const smallId = seedJsonl(env, ws, {
    summary: SMALL,
    timestamp: now - 120_000,
    mtime: now - 120_000
  })
  const bigFile = path.join(env.home, '.claude', 'projects', encodeCwd(ws), `${bigId}.jsonl`)
  fillTo(bigFile, ws, BIG_BYTES)
  fs.utimesSync(bigFile, new Date(now - 60_000), new Date(now - 60_000))
  fs.writeFileSync(path.join(env.home, 'fake-claude-resume-runs-no-turn'), '')

  const rows: Record<string, unknown>[] = []
  const app = await launchApp(env)
  let hogs: ChildProcess[] = []
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    const userData = await app.evaluate(({ app: a }) => a.getPath('userData'))
    await page.locator('.ws .ws-tab', { hasText: BIG }).first().waitFor({ timeout: 20_000 })
    await resumeOnce(app, page, SMALL, smallId, env.claudeCalls, userData)
    await resumeOnce(app, page, BIG, bigId, env.claudeCalls, userData)
    for (const condition of CONDITIONS) {
      if (condition === 'hog') {
        hogs = startHogs(HOG_COUNT)
        await page.waitForTimeout(5_000)
      }
      for (let r = 0; r < RUNS_PER_SIZE; r++) {
        const order = r % 2 === 0 ? ['small', 'big'] : ['big', 'small']
        for (const size of order) {
          const load = os.loadavg()[0]
          const res =
            size === 'big'
              ? await resumeOnce(app, page, BIG, bigId, env.claudeCalls, userData)
              : await resumeOnce(app, page, SMALL, smallId, env.claudeCalls, userData)
          const row = { condition, run: r + 1, size, load1: +load.toFixed(2), ...res }
          rows.push(row)
          console.log(`RT1586 ${JSON.stringify(row)}`)
        }
      }
      for (const h of hogs) h.kill('SIGKILL')
      hogs = []
    }
  } finally {
    for (const h of hogs) h.kill('SIGKILL')
    await app.close().catch(() => {})
  }
  const summary: Record<string, unknown>[] = []
  for (const condition of CONDITIONS)
    for (const size of ['small', 'big']) {
      const sel = rows.filter((r) => r.condition === condition && r.size === size)
      summary.push({
        condition,
        size,
        n: sel.length,
        clickToTextMedian: median(sel.map((r) => r.clickToText as number)),
        clickToText: sel.map((r) => r.clickToText),
        clickToFakeStartMedian: median(sel.map((r) => r.clickToFakeStart as number)),
        fakeStartToHookMedian: median(sel.map((r) => r.fakeStartToHook as number)),
        hookToTextMedian: median(sel.map((r) => r.hookToText as number)),
        mainLagMaxMedian: median(sel.map((r) => r.mainLagMax as number)),
        mainLagMax: sel.map((r) => r.mainLagMax),
        load1: sel.map((r) => r.load1)
      })
    }
  const out = {
    cpus: os.cpus().length,
    hogs: HOG_COUNT,
    bigBytes: fs.statSync(bigFile).size,
    summary,
    rows
  }
  console.log(`RT1586-SUMMARY ${JSON.stringify(out)}`)
  fs.writeFileSync(testInfo.outputPath('rt1586.json'), JSON.stringify(out, null, 2))
})
