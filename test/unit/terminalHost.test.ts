import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IPty } from 'node-pty'
import type { TerminalHost } from '../../src/main/terminals/terminalHost'
import {
  linesIn,
  openAndHear,
  saysNumberedLines,
  terminalsOfThisProcess,
  whereNumberedLinesGoWrong,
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
