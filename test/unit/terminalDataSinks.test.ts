import { describe, it, expect } from 'vitest'
import { Terminal } from '@xterm/headless'
import { TerminalDataSinks } from '../../src/preload/terminalDataSinks'

describe('terminal output reaching a tab before its screen listens', () => {
  it('an agent that printed and died before its tab drew a screen still shows what it printed, in order, ahead of later output', () => {
    const sinks = new TerminalDataSinks()
    sinks.deliver('t1', 'Agent fixture ')
    sinks.deliver('t1', 'startup failure\r\n')
    const seen: string[] = []
    sinks.listen('t1', (d) => seen.push(d))
    sinks.deliver('t1', 'later')
    expect(seen).toEqual(['Agent fixture ', 'startup failure\r\n', 'later'])
  })

  it('a program that turned on mouse and focus reports and ended before its tab drew a screen leaves that screen with them off and bracketed paste still on', async () => {
    const sinks = new TerminalDataSinks()
    sinks.deliver('t1', '\x1b[?2004h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1004h\x1b[?1006h')
    sinks.programEnded('t1')
    const term = new Terminal({ allowProposedApi: true })
    const written: Promise<void>[] = []
    sinks.listen('t1', (d) => written.push(new Promise((done) => term.write(d, done))))
    await Promise.all(written)
    expect(term.modes.mouseTrackingMode).toBe('none')
    expect(term.modes.sendFocusMode).toBe(false)
    expect(term.modes.bracketedPasteMode).toBe(true)
    term.dispose()
  })

  it('a program that ended with nothing printed and no screen leaves nothing kept for a screen', () => {
    const sinks = new TerminalDataSinks()
    sinks.programEnded('t1')
    const seen: string[] = []
    sinks.listen('t1', (d) => seen.push(d))
    expect(seen).toEqual([])
  })

  it('output for a tab whose screen has already gone is dropped, not kept for a screen that will not come', () => {
    const sinks = new TerminalDataSinks()
    const first: string[] = []
    const stop = sinks.listen('t1', (d) => first.push(d))
    stop()
    sinks.deliver('t1', 'after the tab closed')
    const second: string[] = []
    sinks.listen('t1', (d) => second.push(d))
    expect([...first, ...second]).toEqual([])
  })
})
