import { describe, it, expect } from 'vitest'
import { TerminalModes } from '../../src/main/terminalModes'

const readAll = (...reads: string[]): TerminalModes => {
  const modes = new TerminalModes()
  for (const r of reads) modes.read(r)
  return modes
}

describe('the terminal modes a program left on, as a new view must be told them', () => {
  it('a program that set nothing leaves nothing to tell', () => {
    expect(readAll('plain text\r\n$ ').replay()).toBe('')
  })

  it('the full screen goes first, so the modes after it land on the screen the program draws on', () => {
    expect(readAll('\x1b[?2004h\x1b[?1049h\x1b[?1000;1006h').replay()).toBe(
      '\x1b[?1049h\x1b[?2004h\x1b[?1000h\x1b[?1006h'
    )
  })

  it('the last setting of a mode wins, and a full screen the program left is not told', () => {
    expect(readAll('\x1b[?1049h\x1b[?2004h', '\x1b[?2004l\x1b[?1049l').replay()).toBe('\x1b[?2004l')
  })

  it('a mode split across two reads is still caught', () => {
    expect(readAll('frame\x1b[?10', '49h').replay()).toBe('\x1b[?1049h')
  })

  it('a synchronized frame is not told: it only times one frame, and the next frame opens its own', () => {
    expect(readAll('\x1b[?2026h\x1b[?25l').replay()).toBe('\x1b[?25l')
  })

  it('the application keypad tmux turns on is told, and so is turning it off again', () => {
    expect(readAll('\x1b[?1h\x1b=').replay()).toBe('\x1b[?1h\x1b=')
    expect(readAll('\x1b[?1h\x1b=', '\x1b>').replay()).toBe('\x1b[?1h\x1b>')
  })

  it('modes go in the order they were last set, so a mouse turned off and on again stays on', () => {
    expect(readAll('\x1b[?1000h\x1b[?9h', '\x1b[?9l\x1b[?1000h').replay()).toBe(
      '\x1b[?9l\x1b[?1000h'
    )
  })

  it('one full screen leaves another: the program back on the main screen is not told the full screen', () => {
    expect(readAll('\x1b[?1049h', '\x1b[?47l').replay()).toBe('')
  })

  it('a long mode set split across two reads is still caught', () => {
    const set = '\x1b[?1000;1002;1003;1004;1005;1006;1015;1016;2004h'
    expect(readAll('frame' + set.slice(0, 30), set.slice(30)).replay()).toBe(
      ['1000', '1002', '1003', '1004', '1005', '1006', '1015', '1016', '2004']
        .map((m) => `\x1b[?${m}h`)
        .join('')
    )
  })

  it('a full reset forgets every mode set before it', () => {
    expect(readAll('\x1b[?1049h\x1b[?1000h\x1b=', '\x1bc', '\x1b[?2004h').replay()).toBe(
      '\x1b[?2004h'
    )
  })
})
