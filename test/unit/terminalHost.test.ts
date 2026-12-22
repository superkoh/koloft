import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { duplexPair } from 'stream'
import type { IPty } from 'node-pty'
import { serveTerminals } from '../../src/main/terminals/serveTerminals'
import { TerminalHost } from '../../src/main/terminals/terminalHost'
import { readFrames, SAID, said, told } from '../../src/main/terminals/wire'
import {
  linesIn,
  openAndHear,
  saysNumberedLines,
  terminalsOfThisProcess,
  toOpen,
  whereNumberedLinesGoWrong,
  whileNobodyCatchesErrors,
  type Heard
} from './helpers/realTerminals'

const nodePty = vi.hoisted(() => ({ opened: [] as unknown[] }))
vi.mock('node-pty', async (importOriginal) => {
  const real = await importOriginal<typeof import('node-pty')>()
  return {
    ...real,
    spawn: (...args: Parameters<typeof real.spawn>) => {
      const proc = real.spawn(...args)
      nodePty.opened.push(proc)
      return proc
    }
  }
})

const LINES_OF_SEVERAL_MEGABYTES = 200_000
const LONGER_THAN_ANY_ARGUMENT_MACOS_TAKES = 'x'.repeat(4 * 1024 * 1024)
const WHAT_WAS_ON_ITS_WAY_HAS_ARRIVED_AFTER_MS = 1000
const A_TERMINAL_THAT_STILL_TALKS_SAYS_MORE_WITHIN_MS = 400
const SEVERAL_LOOKS_AT_THE_PROGRAM_MS = 10_000
const FAR_LESS_THAN_HOLDS_UP_AN_ECHO_BYTES = 1024 * 1024
const CUTS_THE_LAST_MESSAGE_IN_TWO_BYTES = 5
const SIGTERM = 15
const SIGHUP = 1

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function saysNoMore(heard: Heard): Promise<string> {
  await pause(WHAT_WAS_ON_ITS_WAY_HAS_ARRIVED_AFTER_MS)
  const before = heard.text.length
  await pause(A_TERMINAL_THAT_STILL_TALKS_SAYS_MORE_WITHIN_MS)
  expect(heard.text.length).toBe(before)
  return heard.text
}

let terminals: TerminalHost
beforeEach(() => {
  nodePty.opened.length = 0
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
    await expect.poll(() => heard.end, { timeout: 15_000 }).toBeDefined()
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
    await expect.poll(() => heard.text).toContain('ready')
    heard.terminal.write('é长🙂\r')
    await expect.poll(() => heard.text).toContain('é长🙂 at 30 100')
    heard.terminal.resize(132, 50)
    heard.terminal.write('after\r')
    await expect.poll(() => heard.text).toContain('after at 50 132')
  })

  it('stays silent while Koloft holds it back, does not hold up another one, and goes on where it stopped', async () => {
    const held = saysNumberedLines(terminals, 1e9)
    const other = openAndHear(terminals, '/bin/cat', [])
    await expect.poll(() => held.text).not.toBe('')
    held.terminal.pause()
    const saidBeforeItWasHeld = await saysNoMore(held)

    other.terminal.write('still answers\r')
    await expect.poll(() => other.text).toContain('still answers')
    expect(held.text.length).toBe(saidBeforeItWasHeld.length)

    held.terminal.resume()
    await expect.poll(() => held.text.length).toBeGreaterThan(saidBeforeItWasHeld.length)
    held.terminal.pause()
    expect(whereNumberedLinesGoWrong(await saysNoMore(held))).toBeUndefined()
  })

  it('reports how each program ended: its exit code, or the signal that killed it, a hang-up by Koloft included', async () => {
    const failed = openAndHear(terminals, '/bin/sh', ['-c', 'exit 7'])
    const killed = openAndHear(terminals, '/bin/sh', ['-c', 'kill -TERM $$'])
    const closed = openAndHear(terminals, '/bin/sleep', ['600'])
    closed.terminal.hangUp()
    await expect
      .poll(() => [failed.end, killed.end, closed.end])
      .toMatchObject([{ exitCode: 7 }, { signal: SIGTERM }, { signal: SIGHUP }])
    expect(failed.end!.signal ?? 0).toBe(0)
  })

  it('says why in the terminal of a program that cannot be started, reports it ended, and opens the next one', async () => {
    const heard = openAndHear(terminals, '/bin/echo', [LONGER_THAN_ANY_ARGUMENT_MACOS_TAKES])
    await expect.poll(() => heard.end).toMatchObject({ exitCode: 1 })
    expect(heard.text).toContain('could not open this terminal')
    const next = openAndHear(terminals, '/bin/echo', ['next one works'])
    await expect.poll(() => next.text).toContain('next one works')
  })

  it("names the program a Workbench shell runs, and its shell again once that program is over, and never a session tab's", async () => {
    const shell = openAndHear(terminals, '/bin/bash', ['--norc', '--noprofile', '-i'], {
      namesItsProgram: true
    })
    const session = openAndHear(terminals, '/bin/cat', [])
    await expect.poll(() => shell.programs.at(-1), { timeout: 5000 }).toBe('bash')
    shell.terminal.write('cat\r')
    await expect.poll(() => shell.programs.at(-1), { timeout: 5000 }).toBe('cat')
    shell.terminal.write('\x04')
    await expect.poll(() => shell.programs.at(-1), { timeout: 5000 }).toBe('bash')
    expect(session.programs).toEqual([])
  })

  // PLATFORM§29
  it('takes a moment with no program in front of a shell for nothing: the terminal goes on, says no name twice, and is not looked at once it ended', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const shell = openAndHear(terminals, '/bin/cat', [], { namesItsProgram: true })
    await expect.poll(() => shell.terminal.pid).toBeDefined()
    let inFront: string | undefined
    let looks = 0
    Object.defineProperty(nodePty.opened[0] as IPty, 'process', {
      get: () => (looks++, inFront)
    })
    for (const name of ['zsh', undefined, 'zsh', 'node']) {
      inFront = name
      vi.advanceTimersByTime(SEVERAL_LOOKS_AT_THE_PROGRAM_MS)
    }
    await expect.poll(() => shell.programs.at(-1)).toBe('node')
    expect(shell.programs).toEqual(['zsh', 'node'])
    expect(shell.end).toBeUndefined()

    shell.terminal.write('\x04')
    await expect.poll(() => shell.end).toMatchObject({ exitCode: 0 })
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
      readFrames((_kind, terminal) => opened.push(terminal))
    )
    const koloft = new TerminalHost(() => ({ pid: undefined, link }))
    const failing = openAndHear(koloft, '/bin/cat', [])
    const other = openAndHear(koloft, '/bin/cat', [])
    failing.terminal.onData((text) => {
      if (text === 'cannot be drawn, ') throw new Error('the tab failed')
    })
    await expect.poll(() => opened).toHaveLength(2)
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
      await expect.poll(() => failing.end).toEqual({ exitCode: 7 })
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
    serveTerminals(link, () => {})
    try {
      for (const id of [1, 2]) koloft.write(told(id, { open: toOpen('/bin/cat', []) }))
      await expect.poll(() => nodePty.opened).toHaveLength(2)
      ;(nodePty.opened[0] as IPty).write = () => {
        throw new Error('the pty failed')
      }
      const uncaught = await whileNobodyCatchesErrors(async () => {
        koloft.write(Buffer.concat([said(1, 'lost\r'), said(2, 'arrives\r')]))
        await expect.poll(() => heardFromOther).toContain('arrives')
      })
      expect(uncaught).toEqual(['the pty failed'])
    } finally {
      link.destroy()
    }
  })

  it('a terminal that floods a Koloft that is not reading is stopped before much piles up, as another terminal has its echo wait behind that pile', async () => {
    const [koloft, link] = duplexPair()
    serveTerminals(link, () => {})
    try {
      koloft.write(told(1, { open: toOpen('/usr/bin/yes', []) }))
      await expect.poll(() => link.writableLength).toBeGreaterThan(0)
      await pause(WHAT_WAS_ON_ITS_WAY_HAS_ARRIVED_AFTER_MS)
      const piledUp = link.writableLength
      await pause(A_TERMINAL_THAT_STILL_TALKS_SAYS_MORE_WITHIN_MS)
      expect(link.writableLength).toBe(piledUp)
      expect(piledUp).toBeLessThan(FAR_LESS_THAN_HOLDS_UP_AN_ECHO_BYTES)
    } finally {
      link.destroy()
    }
  })
})
