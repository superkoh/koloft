import { spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import { setTimeout as sleep } from 'timers/promises'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Worker } from 'worker_threads'
import { Terminal as Xterm } from '@xterm/headless'
import { Screens } from '../../src/main/terminals/screens'
import type { TerminalHost } from '../../src/main/terminals/terminalHost'
import { processAlive } from '../e2e/helpers/processAlive'
import {
  linesIn,
  openAndHear,
  READY,
  saysAndStaysOpen,
  saysNumberedLines,
  saysNumberedLinesOnceEnterIsPressed,
  whereNumberedLinesGoWrong,
  whileNobodyCatchesErrors
} from './helpers/realTerminals'
import {
  aHostOf,
  buildTerminalHostPrograms,
  killWhatIsLeftOf,
  type TerminalHostPrograms
} from './helpers/terminalHostPrograms'

const MORE_THAN_THE_HOST_KEEPS_FOR_A_BUSY_KOLOFT = 600_000
const A_CROWDED_MAC_GETS_THERE_WITHIN_MS = 15_000
const LINES_OF_A_FEW_HUNDRED_KB = 20_000
const KOLOFT_IS_BUSY_FOR_MS = 1500
const CLEANS_UP_AFTER_A_HANG_UP_FOR_S = 0.7
const HUNG_UP_AT_ONCE_MS = 3000
const GRACE_AND_A_MARGIN_MS = 15_000
const SIGHUP = 1
const A_RELAYS_PORT = 4321
const NOBODY_NOTICES_MS = 100
const A_SESSION_MAY_START_LATE_BY_MS = 8000

const eventually = <T>(read: () => T, { timeout = A_CROWDED_MAC_GETS_THERE_WITHIN_MS } = {}) =>
  expect.poll(read, { timeout })

let programs: TerminalHostPrograms

beforeAll(async () => {
  programs = await buildTerminalHostPrograms()
})
afterAll(() => fs.rmSync(programs.dir, { recursive: true, force: true }))

const aHostOfItsOwn = (
  wentWrong: string[] = [],
  node = process.execPath,
  hostProgram = programs.hostProgram
): TerminalHost => aHostOf({ hostProgram }, programs.dir, wentWrong, node)

function nodeHasSeenItEnd(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch {
    return true
  }
}

const koloftIsTooBusyToReadFor = (ms: number): unknown =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

describe.skipIf(process.platform === 'win32')('the terminal host as a program of its own', () => {
  it('gives Koloft all the output said while Koloft was too busy to read, in order, however much it was, before the end', async () => {
    const terminals = aHostOfItsOwn()
    try {
      const heard = saysNumberedLines(terminals, MORE_THAN_THE_HOST_KEEPS_FOR_A_BUSY_KOLOFT)
      await eventually(() => heard.text).not.toBe('')
      koloftIsTooBusyToReadFor(KOLOFT_IS_BUSY_FOR_MS)
      expect(linesIn(heard.text)).toBeLessThan(MORE_THAN_THE_HOST_KEEPS_FOR_A_BUSY_KOLOFT)
      await eventually(() => heard.end).toMatchObject({ exitCode: 0 })
      expect(whereNumberedLinesGoWrong(heard.text)).toBeUndefined()
      expect(linesIn(heard.text)).toBe(MORE_THAN_THE_HOST_KEEPS_FOR_A_BUSY_KOLOFT)
    } finally {
      terminals.endAllAndWait()
    }
  })

  it('gives Koloft every word of a program that said a few hundred KB and exited while Koloft was too busy to read, and only then says it ended', async () => {
    const terminals = aHostOfItsOwn()
    try {
      const heard = openAndHear(
        terminals,
        '/bin/sh',
        saysNumberedLinesOnceEnterIsPressed(LINES_OF_A_FEW_HUNDRED_KB, 'exit 7')
      )
      let linesHeardWhenItEnded: number | undefined
      heard.terminal.onExit(() => (linesHeardWhenItEnded = linesIn(heard.text) - linesIn(READY)))
      await eventually(() => heard.text).toBe(READY)
      heard.terminal.write('\r')
      koloftIsTooBusyToReadFor(KOLOFT_IS_BUSY_FOR_MS)
      expect(heard.text).toBe(READY)
      await eventually(() => heard.end).toMatchObject({ exitCode: 7 })
      expect(whereNumberedLinesGoWrong(heard.text.slice(READY.length))).toBeUndefined()
      expect(linesHeardWhenItEnded).toBe(LINES_OF_A_FEW_HUNDRED_KB)
    } finally {
      terminals.endAllAndWait()
    }
  })

  it('when the host dies, tells every terminal so in its own text and then that its program was hung up, even with one whose tab fails on both, tells Koloft how the host died, and opens the next terminal in a new host', async () => {
    const wentWrong: string[] = []
    const terminals = aHostOfItsOwn(wentWrong)
    try {
      const started = [1, 2, 3].map(() => {
        const heard = openAndHear(terminals, '/bin/sh', saysAndStaysOpen('running'))
        const atItsEnd = { ...heard, saidBefore: '' }
        heard.terminal.onExit((end) => Object.assign(atItsEnd, { end, saidBefore: heard.text }))
        return { heard, atItsEnd }
      })
      // PLATFORM§29
      await eventually(() => started.every(({ heard }) => heard.text.endsWith('\n'))).toBe(true)
      const open = started.map(({ atItsEnd }) => atItsEnd)
      const [failing] = open
      for (const listen of ['onData', 'onExit'] as const)
        failing.terminal[listen](() => {
          throw new Error(`the tab failed in ${listen}`)
        })
      const died = terminals.pid!
      const uncaught = await whileNobodyCatchesErrors(async () => {
        process.kill(died, 'SIGKILL')
        await eventually(() => open.map(({ end }) => end)).toEqual(
          open.map(() => ({ exitCode: 0, signal: SIGHUP, hostStopped: true }))
        )
        await eventually(() => wentWrong).toEqual(['was killed by SIGKILL'])
      })
      for (const { saidBefore } of open) expect(saidBefore).toContain('terminal host stopped')
      expect(uncaught).toEqual(['the tab failed in onData', 'the tab failed in onExit'])
      await eventually(() => open.some(({ terminal }) => processAlive(terminal.pid!))).toBe(false)

      const next = openAndHear(terminals, '/bin/sh', saysAndStaysOpen('in a new host'))
      await eventually(() => next.text).toContain('in a new host')
      expect(terminals.pid).not.toBe(died)
    } finally {
      terminals.endAllAndWait()
    }
  })

  it('tells Koloft when the host could not be started or ended with an exit code of its own, and ends the terminal that waited for it, but says nothing of a host that ended as asked', async () => {
    const endsWith3 = path.join(programs.dir, 'ends-with-3.cjs')
    fs.writeFileSync(endsWith3, 'process.exit(3)')
    const noNode = path.join(programs.dir, 'no-node-here')
    for (const [node, program, told] of [
      [noNode, programs.hostProgram, /did not start|exit code/],
      [process.execPath, endsWith3, /ended with exit code 3/]
    ] as const) {
      const wentWrong: string[] = []
      const waited = openAndHear(aHostOfItsOwn(wentWrong, node, program), '/bin/cat', [])
      await eventually(() => wentWrong).toEqual([expect.stringMatching(told)])
      await eventually(() => waited.end).toEqual({
        exitCode: 0,
        signal: SIGHUP,
        hostStopped: true
      })
    }

    const wentWrong: string[] = []
    const terminals = aHostOfItsOwn(wentWrong)
    const heard = openAndHear(terminals, '/bin/cat', [])
    await eventually(() => heard.terminal.pid).toBeDefined()
    const { pid } = terminals
    terminals.endAllAndWait()
    await eventually(() => nodeHasSeenItEnd(pid!)).toBe(true)
    expect(wentWrong).toEqual([])
  })

  describe('a session that waits for the browser address its host keeps', () => {
    const hangs = (): string => {
      const program = path.join(programs.dir, 'hangs.cjs')
      fs.writeFileSync(program, 'setInterval(() => {}, 1000)')
      return program
    }
    const startsOnceThereIs = (file: string): string => {
      const program = path.join(programs.dir, 'starts-late.cjs')
      fs.writeFileSync(
        program,
        `const looks = setInterval(() => {
          if (!require('fs').existsSync(${JSON.stringify(file)})) return
          clearInterval(looks)
          require(${JSON.stringify(programs.hostProgram)})
        }, 20)`
      )
      return program
    }
    const waitsFor = async (terminals: TerminalHost): Promise<number> => {
      const from = performance.now()
      await Promise.race([
        terminals.browserControlPortNamed(),
        sleep(A_SESSION_MAY_START_LATE_BY_MS)
      ])
      return performance.now() - from
    }

    it('waits for nothing while browser control is off, or once the host named it', async () => {
      const off = aHostOfItsOwn([], process.execPath, hangs())
      const named = aHostOfItsOwn()
      try {
        off.start()
        expect(await waitsFor(off)).toBeLessThan(NOBODY_NOTICES_MS)

        named.browserControlOn(A_RELAYS_PORT)
        named.start()
        await eventually(() => named.browserControlPort).toBeDefined()
        expect(await waitsFor(named)).toBeLessThan(NOBODY_NOTICES_MS)
      } finally {
        off.endAllAndWait()
        named.endAllAndWait()
      }
    })

    it('goes on without it as soon as the host could not be started, and after a few seconds with one that never names it, which only the first sessions wait, not one started later; a first session started longer than that after its host still waits, and has the address once a slow host names it', async () => {
      const wentWrong: string[] = []
      const noNode = path.join(programs.dir, 'no-node-here')
      const neverStarts = aHostOfItsOwn(wentWrong, noNode)
      neverStarts.browserControlOn(A_RELAYS_PORT)
      const neverNames = aHostOfItsOwn([], process.execPath, hangs())
      neverNames.browserControlOn(A_RELAYS_PORT)
      const goesOn = path.join(programs.dir, 'the-slow-host-goes-on')
      const slow = aHostOfItsOwn([], process.execPath, startsOnceThereIs(goesOn))
      slow.browserControlOn(A_RELAYS_PORT)
      slow.start()
      try {
        const [notStarted, notNamed] = await Promise.all([neverStarts, neverNames].map(waitsFor))
        expect(wentWrong).toEqual([expect.stringMatching(/did not start|exit code/)])
        expect(notStarted).toBeLessThan(notNamed / 2)
        expect(notNamed).toBeLessThan(A_SESSION_MAY_START_LATE_BY_MS)
        expect(await waitsFor(neverNames)).toBeLessThan(NOBODY_NOTICES_MS)
        expect([neverStarts, neverNames].map((h) => h.browserControlPort)).toEqual([
          undefined,
          undefined
        ])

        const firstSession = waitsFor(slow)
        fs.writeFileSync(goesOn, '')
        await firstSession
        expect(slow.browserControlPort).toBeDefined()
      } finally {
        neverNames.endAllAndWait()
        slow.endAllAndWait()
      }
    })
  })

  it('at a quit Koloft waits until every program, one that takes a moment to clean up too, and the host itself are gone', async () => {
    const terminals = aHostOfItsOwn()
    const cleansUp = openAndHear(terminals, '/bin/sh', [
      '-c',
      `trap 'sleep ${CLEANS_UP_AFTER_A_HANG_UP_FOR_S}; exit 0' HUP; echo ready; while :; do sleep 0.05; done`
    ])
    const ordinary = openAndHear(terminals, '/bin/cat', [])
    await eventually(() => cleansUp.text).toContain('ready')
    await eventually(() => ordinary.terminal.pid).toBeDefined()
    const pids = [terminals.pid!, cleansUp.terminal.pid!, ordinary.terminal.pid!]
    expect(pids.every(processAlive)).toBe(true)
    try {
      terminals.endAllAndWait()
      expect(pids.map(processAlive)).toEqual([false, false, false])
    } finally {
      killWhatIsLeftOf(pids)
    }
  })

  it('when Koloft is killed outright before it left the host a key for the next one, hangs up every program, one Koloft was holding back too, kills the one that ignores that after the grace, and goes away itself', async () => {
    const koloft = spawn(
      process.execPath,
      [programs.koloftStandIn, process.execPath, programs.hostProgram, programs.dir],
      { stdio: ['ignore', 'pipe', 'inherit'] }
    )
    let said = ''
    koloft.stdout.on('data', (chunk: Buffer) => (said += chunk.toString()))
    await eventually(() => said).toContain('\n')
    const { host, ordinary, ignoresTheHangUp, heldBackMidOutput, kept } = JSON.parse(
      said
    ) as Record<string, number>
    try {
      koloft.kill('SIGKILL')
      await eventually(() => [ordinary, heldBackMidOutput, kept].some(processAlive), {
        timeout: HUNG_UP_AT_ONCE_MS
      }).toBe(false)
      expect([ignoresTheHangUp, host].map(processAlive)).toEqual([true, true])
      await eventually(() => [ignoresTheHangUp, host].some(processAlive), {
        timeout: GRACE_AND_A_MARGIN_MS
      }).toBe(false)
    } finally {
      killWhatIsLeftOf([host, ordinary, ignoresTheHangUp, heldBackMidOutput, kept])
    }
  })
})

describe('the screens the host keeps of its terminals', () => {
  const SIZE = { cols: 80, rows: 24 }
  let worker: Worker
  let screens: Screens
  let unitsDrawn: Map<number, number>

  beforeEach(() => {
    worker = new Worker(programs.hostProgram)
    unitsDrawn = new Map()
    screens = new Screens(worker, {
      drawn: (id, units) => unitsDrawn.set(id, (unitsDrawn.get(id) ?? 0) + units),
      answer: () => {}
    })
  })
  afterEach(() => worker.terminate())

  const screenOf = (id: number): Promise<string> =>
    new Promise((seen) => screens.whenDrawn(id, seen))

  // PLATFORM§95
  it('are the same, at each wish to see one, when text, new sizes and those wishes come in one go as when each is drawn before the next, and say every word was drawn, once', async () => {
    const [IN_ONE_GO, ONE_BY_ONE] = [1, 2]
    const says = Array.from({ length: 40 }, (_, i) => `word${i}\x1b[999Cat the right edge\r\n`)
    const drawnBy = async (id: number, drawnBeforeTheNext: () => unknown): Promise<string[]> => {
      const seen: Promise<string>[] = []
      screens.tell(id, { open: SIZE })
      for (const [i, text] of says.entries()) {
        screens.tell(id, { text })
        await drawnBeforeTheNext()
        if (i % 10 !== 5) continue
        screens.tell(id, { size: { cols: 100 + i, rows: 30 } })
        seen.push(screenOf(id))
        await drawnBeforeTheNext()
      }
      return Promise.all([...seen, screenOf(id)])
    }
    const inOneGo = drawnBy(IN_ONE_GO, () => {})
    const oneByOne = await drawnBy(ONE_BY_ONE, () => screenOf(ONE_BY_ONE))
    expect(await inOneGo).toEqual(oneByOne)
    expect(oneByOne.at(-1)!.match(/word\d+/g)).toEqual(says.map((_, i) => `word${i}`))
    const units = says.join('').length
    expect([...unitsDrawn]).toEqual(
      expect.arrayContaining([
        [IN_ONE_GO, units],
        [ONE_BY_ONE, units]
      ])
    )
  })

  it('hold no terminal up once the thread that draws them died: all it said, before and after, counts as drawn, and who waits for its screen gets an empty one', async () => {
    const chunk = 'x'.repeat(2000)
    screens.tell(1, { open: SIZE })
    for (let i = 0; i < 50; i++) screens.tell(1, { text: chunk })
    const waited = screenOf(1)
    await worker.terminate()
    screens.tell(1, { text: chunk })
    expect(unitsDrawn.get(1)).toBe(51 * chunk.length)
    expect([await waited, await screenOf(1)]).toEqual(['', ''])
  })

  // PLATFORM§95
  it('come back with the cursor where it was, and only the part that scrolled scrolling on, when a program like vim, less or tmux had set one', async () => {
    const setsWhatScrolls =
      Array.from({ length: 24 }, (_, i) => `\x1b[${i + 1};1Hrow ${i + 1}`).join('') +
      '\x1b[5;20r\x1b[12;8H'
    screens.tell(1, { open: SIZE })
    screens.tell(1, { text: setsWhatScrolls })
    const drawnAfter = async (said: string) => {
      const term = new Xterm({ ...SIZE, allowProposedApi: true })
      const write = (text: string): Promise<void> => new Promise((drawn) => term.write(text, drawn))
      const { active } = term.buffer
      await write(said)
      const cursor = [active.cursorX, active.cursorY]
      await write(Array.from({ length: 12 }, (_, i) => `more ${i}\r\n`).join(''))
      return {
        cursor,
        rows: Array.from({ length: 24 }, (_, y) => active.getLine(y)!.translateToString(true))
      }
    }
    const asItWas = await drawnAfter(setsWhatScrolls)
    expect(asItWas.cursor).toEqual([7, 11])
    expect(await drawnAfter(await screenOf(1))).toEqual(asItWas)
  })
})
