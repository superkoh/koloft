import { spawn, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { build, type Rollup } from 'vite'
import { startTerminalHost, TerminalHost } from '../../src/main/terminals/terminalHost'
import {
  linesIn,
  openAndHear,
  saysNumberedLines,
  whereNumberedLinesGoWrong
} from './helpers/realTerminals'

const REPO = path.resolve(__dirname, '..', '..')
const MORE_THAN_THE_HOST_KEEPS_FOR_A_BUSY_KOLOFT = 600_000
const KOLOFT_IS_BUSY_FOR_MS = 1500
const CLEANS_UP_AFTER_A_HANG_UP_FOR_S = 0.7
const HUNG_UP_AT_ONCE_MS = 3000
const GRACE_AND_A_MARGIN_MS = 15_000
const SIGHUP = 1

let dir: string
let hostProgram: string
let koloftStandIn: string

async function asOnePlainNodeProgram(entry: string, name: string): Promise<string> {
  const built = (await build({
    configFile: false,
    logLevel: 'error',
    resolve: {
      alias: {
        '@shared': path.join(REPO, 'src', 'shared'),
        '@core': path.join(REPO, 'src', 'core')
      }
    },
    build: {
      write: false,
      ssr: path.join(REPO, entry),
      rollupOptions: { output: { format: 'cjs' } }
    }
  })) as Rollup.RollupOutput
  const file = path.join(dir, name)
  fs.writeFileSync(file, built.output[0].code)
  return file
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-terminal-host-'))
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'))
  hostProgram = await asOnePlainNodeProgram('src/main/terminals/hostProgram.ts', 'host.cjs')
  koloftStandIn = await asOnePlainNodeProgram('test/unit/helpers/koloftStandIn.ts', 'koloft.cjs')
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const aHostOfItsOwn = (): TerminalHost =>
  new TerminalHost(() => startTerminalHost(process.execPath, hostProgram))

function stillRuns(pid: number): boolean {
  const { stdout } = spawnSync('/bin/ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' })
  return stdout.trim() !== '' && !stdout.trim().startsWith('Z')
}

function killWhatIsLeftOf(pids: number[]): void {
  for (const pid of pids) if (stillRuns(pid)) process.kill(pid, 'SIGKILL')
}

const koloftIsTooBusyToReadFor = (ms: number): unknown =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

describe.skipIf(process.platform === 'win32')('the terminal host as a program of its own', () => {
  it('gives Koloft all the output said while Koloft was too busy to read, in order, however much it was, before the end', async () => {
    const terminals = aHostOfItsOwn()
    try {
      const heard = saysNumberedLines(terminals, MORE_THAN_THE_HOST_KEEPS_FOR_A_BUSY_KOLOFT)
      await expect.poll(() => heard.text).not.toBe('')
      koloftIsTooBusyToReadFor(KOLOFT_IS_BUSY_FOR_MS)
      expect(linesIn(heard.text)).toBeLessThan(MORE_THAN_THE_HOST_KEEPS_FOR_A_BUSY_KOLOFT)
      await expect.poll(() => heard.end, { timeout: 15_000 }).toMatchObject({ exitCode: 0 })
      expect(whereNumberedLinesGoWrong(heard.text)).toBeUndefined()
      expect(linesIn(heard.text)).toBe(MORE_THAN_THE_HOST_KEEPS_FOR_A_BUSY_KOLOFT)
    } finally {
      terminals.endAllAndWait()
    }
  })

  it('tells every terminal its program was hung up when the host dies, and opens the next one in a new host', async () => {
    const terminals = aHostOfItsOwn()
    try {
      const open = [1, 2].map(() => openAndHear(terminals, '/bin/sleep', ['600']))
      await expect.poll(() => open.every(({ terminal }) => terminal.pid)).toBe(true)
      const died = terminals.pid!
      process.kill(died, 'SIGKILL')
      await expect
        .poll(() => open.map(({ end }) => end))
        .toEqual(open.map(() => ({ exitCode: 0, signal: SIGHUP })))
      await expect.poll(() => open.some(({ terminal }) => stillRuns(terminal.pid!))).toBe(false)

      const next = openAndHear(terminals, '/bin/echo', ['in a new host'])
      await expect.poll(() => next.text).toContain('in a new host')
      expect(terminals.pid).not.toBe(died)
    } finally {
      terminals.endAllAndWait()
    }
  })

  it('at a quit Koloft waits until every program, one that takes a moment to clean up too, and the host itself are gone', async () => {
    const terminals = aHostOfItsOwn()
    const cleansUp = openAndHear(terminals, '/bin/sh', [
      '-c',
      `trap 'sleep ${CLEANS_UP_AFTER_A_HANG_UP_FOR_S}; exit 0' HUP; echo ready; while :; do sleep 0.05; done`
    ])
    const ordinary = openAndHear(terminals, '/bin/cat', [])
    await expect.poll(() => cleansUp.text).toContain('ready')
    await expect.poll(() => ordinary.terminal.pid).toBeDefined()
    const pids = [terminals.pid!, cleansUp.terminal.pid!, ordinary.terminal.pid!]
    expect(pids.every(stillRuns)).toBe(true)
    try {
      terminals.endAllAndWait()
      expect(pids.map(stillRuns)).toEqual([false, false, false])
    } finally {
      killWhatIsLeftOf(pids)
    }
  })

  it('when Koloft is killed outright, hangs up every program, one Koloft was holding back too, kills the one that ignores that after the grace, and goes away itself', async () => {
    const koloft = spawn(process.execPath, [koloftStandIn, process.execPath, hostProgram], {
      stdio: ['ignore', 'pipe', 'inherit']
    })
    let said = ''
    koloft.stdout.on('data', (chunk: Buffer) => (said += chunk.toString()))
    await expect.poll(() => said, { timeout: 10_000 }).toContain('\n')
    const { host, ordinary, ignoresTheHangUp, heldBackMidOutput } = JSON.parse(said) as Record<
      string,
      number
    >
    try {
      koloft.kill('SIGKILL')
      await expect
        .poll(() => [ordinary, heldBackMidOutput].some(stillRuns), { timeout: HUNG_UP_AT_ONCE_MS })
        .toBe(false)
      expect([ignoresTheHangUp, host].map(stillRuns)).toEqual([true, true])
      await expect
        .poll(() => [ignoresTheHangUp, host].some(stillRuns), { timeout: GRACE_AND_A_MARGIN_MS })
        .toBe(false)
    } finally {
      killWhatIsLeftOf([host, ordinary, ignoresTheHangUp, heldBackMidOutput])
    }
  })
})
