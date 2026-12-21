import fs from 'fs'
import path from 'path'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { openSessionTerminal, panelTerm, runIn, startSessionIn, waitBooted } from './helpers/p1'

const REPEATS = 5
const QUIET_AFTER_LAST_READ_MS = 400

const FULLSCREEN_WHEEL_PROGRAM = `
const fs = require('fs')
const log = process.argv[2]
process.stdin.setRawMode(true)
process.stdin.resume()
const rows = process.stdout.rows || 24
let offset = 0
const draw = () => {
  let f = '\\x1b[?2026h'
  for (let r = 1; r <= rows; r++) f += '\\x1b[' + r + ';1Hline ' + (offset + r) + '\\x1b[K'
  process.stdout.write(f + '\\x1b[?2026l')
}
process.stdout.write('\\x1b[?1049h\\x1b[?1000h\\x1b[?1006h')
draw()
process.stdout.write('\\x1b[' + rows + ';1HWHEEL-READY')
process.stdin.on('data', (buf) => {
  const s = buf.toString('latin1')
  const reports = s.match(/\\x1b\\[<6[45];\\d+;\\d+M/g) || []
  let dirs = ''
  for (const r of reports) {
    dirs += r[4] === '4' ? 'u' : 'd'
    offset += r[4] === '4' ? -1 : 1
  }
  fs.appendFileSync(log, JSON.stringify({ t: Date.now(), bytes: buf.length, dirs }) + '\\n')
  draw()
})
`

type Scenario = { name: string; deltas: number[]; deltaMode: 0 | 1; gapMs: number }

const SCENARIOS: Scenario[] = [
  {
    name: 'mouse wheel, 20 notches down then 10 up, 40 ms apart',
    deltas: [...Array(20).fill(3), ...Array(10).fill(-3)],
    deltaMode: 1,
    gapMs: 40
  },
  {
    name: 'trackpad at 120 Hz, 60 events of -24 px, 8 ms apart',
    deltas: Array(60).fill(-24),
    deltaMode: 0,
    gapMs: 8
  },
  {
    name: 'trackpad fast flick at 120 Hz, 60 events of -60 px, 8 ms apart',
    deltas: Array(60).fill(-60),
    deltaMode: 0,
    gapMs: 8
  },
  {
    name: 'trackpad burst, 40 events of -24 px, 2 ms apart',
    deltas: Array(40).fill(-24),
    deltaMode: 0,
    gapMs: 2
  }
]

type Read = { t: number; bytes: number; dirs: string }
type Emitted = { t: number; dir: string }

function pct(xs: number[], p: number): number {
  if (!xs.length) return NaN
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]
}

function readsSince(logFile: string, from: number): Read[] {
  if (!fs.existsSync(logFile)) return []
  return fs
    .readFileSync(logFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .slice(from)
    .map((l) => JSON.parse(l) as Read)
    .filter((r) => r.dirs.length > 0)
}

test.describe('wheel reports per frame: today against merged (measurement for #1573)', () => {
  test.describe.configure({ mode: 'default' })

  for (const merge of [false, true]) {
    test(`measure with merging ${merge ? 'on' : 'off'}`, async ({ env }) => {
      test.setTimeout(600_000)
      if (merge) env.launchEnv.KOLOFT_MERGE_WHEEL_REPORTS = '1'
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startSessionIn(page, 'ws-a')
        await openSessionTerminal(app, page)
        const ptyId = await page.locator('.wb-panel .wb-term:visible').getAttribute('data-pty')
        expect(await page.evaluate(() => window.api.mergeWheelReportsPerFrame)).toBe(merge)

        await app.evaluate(({ ipcMain }) => {
          const g = globalThis as unknown as { __wheelIpc: { t: number; n: number }[] }
          g.__wheelIpc = []
          ipcMain.on('terminal:write', (_e, _id: string, data: string) => {
            const n = (data.match(/\x1b\[<6[45];\d+;\d+M/g) || []).length
            if (n) g.__wheelIpc.push({ t: Date.now(), n })
          })
        })
        await page.evaluate((id) => {
          type Term = { onData(cb: (d: string) => void): void }
          const w = window as unknown as {
            __koloftTerms: Record<string, Term>
            __emitted: Emitted[]
          }
          w.__emitted = []
          w.__koloftTerms[id!].onData((d) => {
            for (const r of d.match(/\x1b\[<6[45];\d+;\d+M/g) || [])
              w.__emitted.push({ t: Date.now(), dir: r[4] === '4' ? 'u' : 'd' })
          })
        }, ptyId)

        const program = path.join(env.home, 'wheel-program.js')
        const logFile = path.join(env.home, 'wheel-reads.jsonl')
        fs.writeFileSync(program, FULLSCREEN_WHEEL_PROGRAM)
        await runIn(page, panelTerm(page), `'${process.execPath}' '${program}' '${logFile}'`)
        await expect(panelTerm(page).locator('.xterm-rows')).toContainText('WHEEL-READY', {
          timeout: 30_000
        })
        await expect
          .poll(() =>
            page.evaluate(
              (id) =>
                (
                  window as unknown as {
                    __koloftTerms: Record<string, { modes: { mouseTrackingMode: string } }>
                  }
                ).__koloftTerms[id!].modes.mouseTrackingMode,
              ptyId
            )
          )
          .not.toBe('none')

        const results: unknown[] = []
        for (const sc of SCENARIOS) {
          for (let rep = 0; rep < REPEATS; rep++) {
            const lineMark = fs.existsSync(logFile)
              ? fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).length
              : 0
            await app.evaluate(() => {
              ;(globalThis as unknown as { __wheelIpc: unknown[] }).__wheelIpc = []
            })
            const dispatched = await page.evaluate(
              async ({ id, deltas, deltaMode, gapMs }) => {
                const w = window as unknown as {
                  __koloftTerms: Record<string, { element: HTMLElement }>
                  __emitted: Emitted[]
                }
                w.__emitted = []
                const el = w.__koloftTerms[id!].element.querySelector(
                  '.xterm-screen'
                ) as HTMLElement
                const r = el.getBoundingClientRect()
                const at: number[] = []
                for (const deltaY of deltas) {
                  at.push(Date.now())
                  el.dispatchEvent(
                    new WheelEvent('wheel', {
                      deltaY,
                      deltaMode,
                      clientX: r.left + r.width / 2,
                      clientY: r.top + r.height / 2,
                      bubbles: true,
                      cancelable: true
                    })
                  )
                  await new Promise((res) => setTimeout(res, gapMs))
                }
                return at
              },
              { id: ptyId, deltas: sc.deltas, deltaMode: sc.deltaMode, gapMs: sc.gapMs }
            )
            const emitted = await page.evaluate(
              () => (window as unknown as { __emitted: Emitted[] }).__emitted
            )
            await expect
              .poll(() => readsSince(logFile, lineMark).reduce((s, r) => s + r.dirs.length, 0), {
                timeout: 20_000
              })
              .toBe(emitted.length)
            await new Promise((res) => setTimeout(res, QUIET_AFTER_LAST_READ_MS))
            const reads = readsSince(logFile, lineMark)
            const ipc = await app.evaluate(
              () => (globalThis as unknown as { __wheelIpc: { t: number; n: number }[] }).__wheelIpc
            )
            const readDirs = reads.map((r) => r.dirs).join('')
            const emittedDirs = emitted.map((e) => e.dir).join('')
            const readAt: number[] = []
            for (const r of reads) for (let k = 0; k < r.dirs.length; k++) readAt.push(r.t)
            const lat = emitted.map((e, i) => readAt[i] - e.t)
            const row = {
              merge,
              scenario: sc.name,
              rep,
              wheelEvents: sc.deltas.length,
              spanMs: dispatched[dispatched.length - 1] - dispatched[0],
              reportsFromXterm: emitted.length,
              reportsOverIpc: ipc.reduce((s, m) => s + m.n, 0),
              ipcMessages: ipc.length,
              reportsReceived: readDirs.length,
              programReads: reads.length,
              orderAndDirectionKept: readDirs === emittedDirs,
              netLines:
                [...readDirs].filter((d) => d === 'd').length -
                [...readDirs].filter((d) => d === 'u').length,
              latencyP50Ms: pct(lat, 50),
              latencyP95Ms: pct(lat, 95),
              latencyMaxMs: Math.max(...lat)
            }
            results.push(row)
            console.log('WHEEL-BENCH ' + JSON.stringify(row))
          }
        }
        fs.writeFileSync(
          test.info().outputPath(`wheel-bench-merge-${merge ? 'on' : 'off'}.json`),
          JSON.stringify(results, null, 2)
        )
      } finally {
        await quitAndClose(app)
      }
    })
  }
})
