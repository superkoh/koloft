import { describe, it, expect, beforeAll } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import { Terminal as RealTerminal } from '@xterm/headless'
import type { ScreenAnswer, ScreenRequest } from '../../src/shared/types'

type Screens = typeof import('../../src/renderer/src/terminalScreens')
let screens: Screens
let askForScreen: (request: ScreenRequest) => void
let answered: (answer: ScreenAnswer) => void

function fakeTerminal(): { term: Terminal; written: string[] } {
  const written: string[] = []
  const shownText = (): string => written.join('').replace(/\x1b\[[0-9;]*m/g, '')
  const term = {
    rows: 3,
    write: (data: string, done?: () => void) => {
      written.push(data)
      done?.()
    },
    buffer: {
      active: {
        baseY: 0,
        get length() {
          return shownText().split('\n').length
        },
        getLine: (y: number) => {
          const line = shownText().split('\n')[y]
          return line === undefined ? undefined : { translateToString: () => line }
        }
      }
    }
  } as unknown as Terminal
  return { term, written }
}

beforeAll(async () => {
  ;(globalThis as unknown as { window: unknown }).window = {
    api: {
      terminal: {
        onScreenRequest: (ask: typeof askForScreen) => (askForScreen = ask),
        answerScreen: (answer: ScreenAnswer) => answered(answer)
      }
    }
  }
  screens = await import('../../src/renderer/src/terminalScreens')
})

describe('the last screen of an agent that ended before its tab drew one', () => {
  it('is read, and the notice written, once the screen arrives with what the agent printed', async () => {
    const lines = screens.lastLinesOnceWritten('t-late', 5)
    const { term, written } = fakeTerminal()
    screens.registerScreen('t-late', term)
    term.write('Agent fixture startup failure')
    expect(await lines).toEqual(['Agent fixture startup failure'])
    screens.writeOnScreen('t-late', '\r\n[Koloft] notice')
    expect(written.at(-1)).toBe('\r\n[Koloft] notice')
  })
})

describe('the screen the window sends when it is asked for one', () => {
  it('comes a second time with each line the terminal wrapped whole again, in Chinese too, and the rows of a box as wide as the terminal still apart', async () => {
    const COLS = 21
    const error = 'Error: refused to do what the config file says'
    const chinese = '错误：无法在这台机器上创建新的工作树，磁盘已满'
    const box = [`│${'a'.repeat(COLS - 2)}│`, `│${'b'.repeat(COLS - 2)}│`]
    const term = new RealTerminal({ cols: COLS, rows: 12, allowProposedApi: true })
    term.write([error, chinese, ...box, 'end'].join('\r\n'))
    screens.registerScreen('t-wraps', term as unknown as Terminal)
    const { lines, unwrapped } = await new Promise<ScreenAnswer>((resolve) => {
      answered = resolve
      askForScreen({ requestId: 'r', tabId: 't-wraps' })
    })
    expect(lines).toContain(error.slice(0, COLS))
    expect(unwrapped?.filter(Boolean)).toEqual([error, chinese, ...box, 'end'])
  })
})
