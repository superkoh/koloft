import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { duplexPair } from 'stream'
import type { IPty } from 'node-pty'
import { TerminalHost } from '../../src/main/terminals/terminalHost'
import { readFrames, SAID, said, told } from '../../src/main/terminals/wire'
import {
  linesIn,
  openAndHear,
  READY,
  saysAndStaysOpen,
  saysNumberedLines,
  saysNumberedLinesOnceEnterIsPressed,
  serveTerminalsNobodyDraws,
  terminalsOfThisProcess,
  toOpen,
  whereNumberedLinesGoWrong,
  whileNobodyCatchesErrors,
  type Heard
} from './helpers/realTerminals'

const nodePty = vi.hoisted(() => ({
  opened: [] as { proc: IPty; unitsSaid: number; ended: boolean }[]
}))
vi.mock('node-pty', async (importOriginal) => {
  const real = await importOriginal<typeof import('node-pty')>()
  return {
    ...real,
    spawn: (...args: Parameters<typeof real.spawn>) => {
      const proc = real.spawn(...args)
      const opened = { proc, unitsSaid: 0, ended: false }
      nodePty.opened.push(opened)
      proc.onData((text) => (opened.unitsSaid += text.length))
      proc.onExit(() => (opened.ended = true))
      return proc
    }
  }
})

const LINES_OF_SEVERAL_MEGABYTES = 200_000
const LONGER_THAN_ANY_ARGUMENT_MACOS_TAKES = 'x'.repeat(4 * 1024 * 1024)
const WHAT_WAS_ON_ITS_WAY_HAS_ARRIVED_AFTER_MS = 1000
const A_TERMINAL_THAT_STILL_TALKS_SAYS_MORE_WITHIN_MS = 400
const SEVERAL_LOOKS_AT_THE_PROGRAM_MS = 10_000
const A_CROWDED_MAC_GETS_THERE_WITHIN_MS = 15_000
const LINES_OF_A_FEW_HUNDRED_KB = 20_000
const UNITS_IN_A_FEW_HUNDRED_KB = 200_000
const ONE_MB_AND_A_BIT_UNITS = 1.25 * 1024 * 1024
const THE_FIRST_FEW_HUNDRED_KB = 400 * 1024
const A_FAIR_PART_OF_THEM = 40 * 1024
const CUTS_THE_LAST_MESSAGE_IN_TWO_BYTES = 5
const SIGTERM = 15
const SIGHUP = 1

const eventually = <T>(read: () => T) =>
  expect.poll(read, { timeout: A_CROWDED_MAC_GETS_THERE_WITHIN_MS })

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function saysNoMore(heard: Heard): Promise<string> {
  await pause(WHAT_WAS_ON_ITS_WAY_HAS_ARRIVED_AFTER_MS)
  const before = heard.text.length
  await pause(A_TERMINAL_THAT_STILL_TALKS_SAYS_MORE_WITHIN_MS)
  expect(heard.text.length).toBe(before)
  return heard.text
}

async function theFloodsAreStopped(): Promise<void> {
  await pause(WHAT_WAS_ON_ITS_WAY_HAS_ARRIVED_AFTER_MS)
  let saidAtTheLastLook = -1
  const saysMoreThanAtTheLastLook = (): boolean => {
    const said = nodePty.opened.reduce((sum, { unitsSaid }) => sum + unitsSaid, 0)
    const more = said !== saidAtTheLastLook
    saidAtTheLastLook = said
    return more
  }
  await expect
    .poll(saysMoreThanAtTheLastLook, {
      timeout: A_CROWDED_MAC_GETS_THERE_WITHIN_MS,
      interval: A_TERMINAL_THAT_STILL_TALKS_SAYS_MORE_WITHIN_MS
    })
    .toBe(false)
}

let terminals: TerminalHost
beforeEach(() => {
  nodePty.opened = []
  terminals = terminalsOfThisProcess()
})
afterEach(() => {
  vi.useRealTimers()
  terminals.endAllAndWait()
})

describe('a terminal opened by the terminal host', () => {
  it('gives Koloft megabytes of output whole and in order, every character of it, before it says the program ended', async () => {
    const heard = saysNumberedLines(terminals, LINES_OF_SEVERAL_MEGABYTES)
    let linesHeardWhenItEnded: number | undefined
    heard.terminal.onExit(() => (linesHeardWhenItEnded = linesIn(heard.text)))
    await eventually(() => heard.end).toBeDefined()
    expect(whereNumberedLinesGoWrong(heard.text)).toBeUndefined()
    expect(linesHeardWhenItEnded).toBe(LINES_OF_SEVERAL_MEGABYTES)
  })

  it('takes typed text whatever its characters, starts at the size asked for and follows each resize', async () => {
    const heard = openAndHear(
      terminals,
      '/bin/sh',
      ['-c', 'stty -echo; echo ready; while read -r l; do echo "$l at $(stty size)"; done'],
      { cols: 100, rows: 30 }
    )
    await eventually(() => heard.text).toContain('ready')
    heard.terminal.write('é长🙂\r')
    await eventually(() => heard.text).toContain('é长🙂 at 30 100')
    heard.terminal.resize(132, 50)
    heard.terminal.write('after\r')
    await eventually(() => heard.text).toContain('after at 50 132')
  })

  it('stays silent while Koloft holds it back, does not hold up another one, and goes on where it stopped', async () => {
    const held = saysNumberedLines(terminals, 1e9)
    const other = openAndHear(terminals, '/bin/cat', [])
    await eventually(() => held.text).not.toBe('')
    held.terminal.pause()
    const saidBeforeItWasHeld = await saysNoMore(held)

    other.terminal.write('still answers\r')
    await eventually(() => other.text).toContain('still answers')
    expect(held.text.length).toBe(saidBeforeItWasHeld.length)

    held.terminal.resume()
    await eventually(() => held.text.length).toBeGreaterThan(saidBeforeItWasHeld.length)
    held.terminal.pause()
    expect(whereNumberedLinesGoWrong(await saysNoMore(held))).toBeUndefined()
  })

  it('keeps what a program says while Koloft holds it back, and gives it all once Koloft takes more, though the program says nothing further', async () => {
    const held = openAndHear(
      terminals,
      '/bin/sh',
      saysNumberedLinesOnceEnterIsPressed(LINES_OF_A_FEW_HUNDRED_KB, 'exec sleep 600')
    )
    await eventually(() => held.text).toBe(READY)
    held.terminal.pause()
    held.terminal.write('\r')
    await eventually(() => nodePty.opened[0]?.unitsSaid).toBeGreaterThan(UNITS_IN_A_FEW_HUNDRED_KB)
    expect(await saysNoMore(held)).toBe(READY)

    held.terminal.resume()
    await eventually(() => linesIn(held.text.slice(READY.length))).toBe(LINES_OF_A_FEW_HUNDRED_KB)
    expect(whereNumberedLinesGoWrong(held.text.slice(READY.length))).toBeUndefined()
  })

  it('reports how each program ended: its exit code, or the signal that killed it, a hang-up by Koloft included', async () => {
    const failed = openAndHear(terminals, '/bin/sh', ['-c', 'exit 7'])
    const killed = openAndHear(terminals, '/bin/sh', ['-c', 'kill -TERM $$'])
    const closed = openAndHear(terminals, '/bin/sleep', ['600'])
    closed.terminal.hangUp()
    await eventually(() => [failed.end, killed.end, closed.end]).toMatchObject([
      { exitCode: 7 },
      { signal: SIGTERM },
      { signal: SIGHUP }
    ])
    expect(failed.end!.signal ?? 0).toBe(0)
  })

  it('says why in the terminal of a program that cannot be started, reports it ended, and opens the next one', async () => {
    const heard = openAndHear(terminals, '/bin/echo', [LONGER_THAN_ANY_ARGUMENT_MACOS_TAKES])
    await eventually(() => heard.end).toMatchObject({ exitCode: 1 })
    expect(heard.text).toContain('could not open this terminal')
    const next = openAndHear(terminals, '/bin/sh', saysAndStaysOpen('next one works'))
    await eventually(() => next.text).toContain('next one works')
  })

  it("names the program a Workbench shell runs, and its shell again once that program is over, and never a session tab's", async () => {
    const shell = openAndHear(terminals, '/bin/bash', ['--norc', '--noprofile', '-i'], {
      namesItsProgram: true
    })
    const session = openAndHear(terminals, '/bin/cat', [])
    await eventually(() => shell.programs.at(-1)).toBe('bash')
    shell.terminal.write('cat\r')
    await eventually(() => shell.programs.at(-1)).toBe('cat')
    shell.terminal.write('\x04')
    await eventually(() => shell.programs.at(-1)).toBe('bash')
    expect(session.programs).toEqual([])
  })

  // PLATFORM§29
  it('takes a moment with no program in front of a shell for nothing: the terminal goes on, says no name twice, and is not looked at once it ended', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const shell = openAndHear(terminals, '/bin/cat', [], { namesItsProgram: true })
    await eventually(() => shell.terminal.pid).toBeDefined()
    let inFront: string | undefined
    let looks = 0
    Object.defineProperty(nodePty.opened[0].proc, 'process', {
      get: () => (looks++, inFront)
    })
    for (const name of ['zsh', undefined, 'zsh', 'node']) {
      inFront = name
      vi.advanceTimersByTime(SEVERAL_LOOKS_AT_THE_PROGRAM_MS)
    }
    await eventually(() => shell.programs.at(-1)).toBe('node')
    expect(shell.programs).toEqual(['zsh', 'node'])
    expect(shell.end).toBeUndefined()

    shell.terminal.write('\x04')
    await eventually(() => shell.end).toMatchObject({ exitCode: 0 })
    const looksWhileItRan = looks
    vi.advanceTimersByTime(SEVERAL_LOOKS_AT_THE_PROGRAM_MS)
    expect(looks).toBe(looksWhileItRan)
  })
})

describe('the link between Koloft and the terminal host', () => {
  it('a tab that fails on one piece of output misses nothing after it and takes nothing from the other tabs, and Koloft still hears of the error as one nobody caught', async () => {
    const [link, host] = duplexPair()
    const opened: number[] = []
    host.on(
      'data',
      readFrames((_kind, terminal, body) => {
        if ('open' in JSON.parse(body)) opened.push(terminal)
      })
    )
    const koloft = new TerminalHost(
      () => ({ pid: undefined, link }),
      () => {}
    )
    const failing = openAndHear(koloft, '/bin/cat', [])
    const other = openAndHear(koloft, '/bin/cat', [])
    failing.terminal.onData((text) => {
      if (text === 'cannot be drawn, ') throw new Error('the tab failed')
    })
    await eventually(() => opened).toHaveLength(2)
    const [failingOne, otherOne] = opened
    const allAtOnce = Buffer.concat([
      said(failingOne, 'cannot be drawn, '),
      said(otherOne, 'é长🙂'),
      said(failingOne, 'goes on'),
      told(otherOne, { ended: { exitCode: 0 } }),
      told(failingOne, { ended: { exitCode: 7 } })
    ])
    const uncaught = await whileNobodyCatchesErrors(async () => {
      host.write(allAtOnce.subarray(0, -CUTS_THE_LAST_MESSAGE_IN_TWO_BYTES))
      host.write(allAtOnce.subarray(-CUTS_THE_LAST_MESSAGE_IN_TWO_BYTES))
      await eventually(() => failing.end).toEqual({ exitCode: 7 })
    })
    expect(failing.text).toBe('cannot be drawn, goes on')
    expect(other).toMatchObject({ text: 'é长🙂', end: { exitCode: 0 } })
    expect(uncaught).toEqual(['the tab failed'])
  })

  it('a message the host fails on is the only one lost: what was typed into another terminal right after it arrives', async () => {
    const [koloft, link] = duplexPair()
    let heardFromOther = ''
    koloft.on(
      'data',
      readFrames((kind, terminal, body) => {
        if (kind === SAID && terminal === 2) heardFromOther += body
      })
    )
    serveTerminalsNobodyDraws(link)
    try {
      for (const id of [1, 2]) koloft.write(told(id, { open: toOpen('/bin/cat', []) }))
      await eventually(() => nodePty.opened).toHaveLength(2)
      nodePty.opened[0].proc.write = () => {
        throw new Error('the pty failed')
      }
      const uncaught = await whileNobodyCatchesErrors(async () => {
        koloft.write(Buffer.concat([said(1, 'lost\r'), said(2, 'arrives\r')]))
        await eventually(() => heardFromOther).toContain('arrives')
      })
      expect(uncaught).toEqual(['the pty failed'])
    } finally {
      link.destroy()
    }
  })

  it('a terminal that floods a Koloft that is not reading is stopped once a little over one MB of it waits', async () => {
    const [koloft, link] = duplexPair()
    serveTerminalsNobodyDraws(link)
    try {
      koloft.write(told(1, { open: toOpen('/usr/bin/yes', []) }))
      await eventually(() => nodePty.opened[0]?.unitsSaid).toBeGreaterThan(0)
      await theFloodsAreStopped()
      expect(nodePty.opened[0]?.unitsSaid).toBeLessThan(ONE_MB_AND_A_BIT_UNITS)
    } finally {
      link.destroy()
    }
  })

  it('once Koloft reads again, what was typed in one terminal is echoed among the first few hundred KB, though others flooded it all the while, and each of those gets its turns too', async () => {
    const [koloft, link] = duplexPair()
    serveTerminalsNobodyDraws(link)
    try {
      const floods = [1, 2, 3]
      const typedIn = 4
      for (const id of floods) koloft.write(told(id, { open: toOpen('/usr/bin/yes', []) }))
      koloft.write(told(typedIn, { open: toOpen('/bin/cat', []) }))
      await eventually(() => nodePty.opened).toHaveLength(4)
      await eventually(() => floods.every((id) => nodePty.opened[id - 1].unitsSaid > 0)).toBe(true)
      await theFloodsAreStopped()
      koloft.write(said(typedIn, 'typed meanwhile\r'))
      await eventually(() => nodePty.opened[typedIn - 1]?.unitsSaid).toBeGreaterThan(0)

      let read = 0
      let readWhenEchoed: number | undefined
      const amongTheFirst: Record<number, number> = { 1: 0, 2: 0, 3: 0 }
      koloft.on(
        'data',
        readFrames((kind, terminal, body) => {
          if (kind !== SAID) return
          read += body.length
          if (terminal === typedIn) readWhenEchoed ??= read
          else if (read < THE_FIRST_FEW_HUNDRED_KB) amongTheFirst[terminal] += body.length
        })
      )
      await eventually(() => read).toBeGreaterThan(THE_FIRST_FEW_HUNDRED_KB)
      await eventually(() => readWhenEchoed).toBeDefined()
      expect(readWhenEchoed).toBeLessThan(THE_FIRST_FEW_HUNDRED_KB)
      for (const id of floods) expect(amongTheFirst[id]).toBeGreaterThan(A_FAIR_PART_OF_THEM)
    } finally {
      link.destroy()
    }
  })

  it('a program that speaks its last words and exits while Koloft reads nothing of a flood from another terminal has every word arrive, and then its end', async () => {
    const [koloft, link] = duplexPair()
    serveTerminalsNobodyDraws(link)
    try {
      koloft.write(told(1, { open: toOpen('/usr/bin/yes', []) }))
      await eventually(() => nodePty.opened[0]?.unitsSaid).toBeGreaterThan(0)
      await theFloodsAreStopped()
      const speaks = 'stty -opost; echo first words; sleep 0.3; echo last words; exit 7'
      koloft.write(told(2, { open: toOpen('/bin/sh', ['-c', speaks]) }))
      await eventually(() => nodePty.opened[1]?.ended).toBe(true)

      const heard: unknown[] = []
      koloft.on(
        'data',
        readFrames((kind, terminal, body) => {
          if (terminal === 2) heard.push(kind === SAID ? body : JSON.parse(body))
        })
      )
      await eventually(() => heard.at(-1)).toMatchObject({ ended: { exitCode: 7 } })
      expect(heard.filter((said) => typeof said === 'string').join('')).toBe(
        'first words\nlast words\n'
      )
    } finally {
      link.destroy()
    }
  })

  it('typing in, resizing, holding back and closing a terminal whose program ended but whose last words still wait for Koloft fails nothing: they all arrive, and then its end', async () => {
    const [koloft, link] = duplexPair()
    serveTerminalsNobodyDraws(link)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      koloft.write(
        told(1, {
          open: toOpen(
            '/bin/sh',
            saysNumberedLinesOnceEnterIsPressed(LINES_OF_A_FEW_HUNDRED_KB, 'exit 7')
          )
        })
      )
      await eventually(() => nodePty.opened[0]?.unitsSaid).toBe(READY.length)
      koloft.write(said(1, '\r'))
      await eventually(() => nodePty.opened[0]?.ended).toBe(true)

      let text = ''
      const ends: unknown[] = []
      const uncaught = await whileNobodyCatchesErrors(async () => {
        koloft.write(said(1, 'too late\r'))
        koloft.write(told(1, { size: { cols: 100, rows: 30 } }))
        koloft.write(told(1, { flows: false }))
        koloft.write(told(1, { hangUp: true }))
        koloft.write(told(2, { open: toOpen('/bin/cat', []) }))
        await eventually(() => nodePty.opened).toHaveLength(2)
        koloft.on(
          'data',
          readFrames((kind, terminal, body) => {
            if (terminal !== 1) return
            if (kind === SAID) text += body
            else if ('ended' in JSON.parse(body))
              ends.push({ ...JSON.parse(body).ended, linesBefore: linesIn(text) - linesIn(READY) })
          })
        )
        await eventually(() => ends).not.toEqual([])
      })
      expect(ends).toMatchObject([{ exitCode: 7, linesBefore: LINES_OF_A_FEW_HUNDRED_KB }])
      expect(whereNumberedLinesGoWrong(text.slice(READY.length))).toBeUndefined()
      expect({ uncaught, logged: logged.mock.calls }).toEqual({ uncaught: [], logged: [] })
    } finally {
      logged.mockRestore()
      link.destroy()
    }
  })
})
