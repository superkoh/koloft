import { describe, it, expect } from 'vitest'
import {
  bracketedPaste,
  charactersLeftUnsent,
  clicksTheMouse,
  pasteFor,
  pressesAKey,
  typesWords
} from '../../src/core/typeKeys'

describe('what the owner sends a terminal', () => {
  it('counts as a key press for arrows, Shift+Tab, Esc and text, and not for mouse, focus or the terminal’s own replies', () => {
    for (const key of ['\x1b[B', '\x1b[A', '\x1b[C', '\x1b[Z', '\x1b', '\t', '2', 'hello'])
      expect(pressesAKey(key)).toBe(true)
    for (const report of [
      '\x1b[<0;5;21M\x1b[<0;5;21m',
      '\x1b[I',
      '\x1b[O',
      '\x1b[12;40R',
      '\x1b[?1;2c',
      ''
    ])
      expect(pressesAKey(report)).toBe(false)
  })

  it('counts as typing words only for keys that put a character in the box, not Enter, Backspace, Ctrl keys, Esc, arrows, Shift+Tab or PageUp', () => {
    for (const key of ['hello', 'a', 'hello\r', '你好']) expect(typesWords(key)).toBe(true)
    for (const key of ['\r', '\x7f', '\x15', '\x03', '\t', '\x1b', '\x1b[A', '\x1b[Z', '\x1b[5~'])
      expect(typesWords(key)).toBe(false)
  })

  // CC§14
  it('counts as a mouse click only for a button press, not for hover or the wheel', () => {
    expect(clicksTheMouse('\x1b[<0;5;21M\x1b[<0;5;21m')).toBe(true)
    for (const report of ['\x1b[<35;5;21M', '\x1b[<65;5;19M', '\x1b[B'])
      expect(clicksTheMouse(report)).toBe(false)
  })
})

describe('what the owner typed into the input box and has not sent yet', () => {
  const INTO_THE_BOX = false
  const INTO_A_DIALOG = true
  const afterWrites = (writes: string[], intoADialog = INTO_THE_BOX, left = 0): number =>
    writes.reduce((n, data) => charactersLeftUnsent(n, data, intoADialog), left)

  it('is nothing left once the owner types a few letters and takes each back with Backspace', () => {
    expect(afterWrites(['h', 'e', 'y'])).toBe(3)
    expect(afterWrites(['h', 'e', 'y', '\x7f', '\x7f', '\x7f'])).toBe(0)
    expect(afterWrites(['h', 'i', '\b', '\b'])).toBe(0)
  })

  it('still holds the letters Backspace has not taken back', () => {
    expect(afterWrites(['h', 'e', 'y', '\x7f'])).toBe(2)
    expect(afterWrites(['hey\x7f'])).toBe(2)
  })

  it('takes back one whole character per Backspace, also one not in English', () => {
    expect(afterWrites(['你好', '\x7f'])).toBe(1)
    expect(afterWrites(['你好', '\x7f', '\x7f'])).toBe(0)
  })

  it('is nothing left once Ctrl+U empties the line, however much was typed', () => {
    expect(afterWrites(['hello world', '\x15'])).toBe(0)
    expect(afterWrites(['hello\x15'])).toBe(0)
  })

  it('is nothing left once Enter sends it, and counts what is typed after that Enter', () => {
    expect(afterWrites(['hello', '\r'])).toBe(0)
    expect(afterWrites(['hello\r'])).toBe(0)
    expect(afterWrites(['hello\rok'])).toBe(2)
  })

  it('never goes below nothing, so Backspace on an empty box does not hide letters typed after it', () => {
    expect(afterWrites(['\x7f', '\x7f', '\x7f'])).toBe(0)
    expect(afterWrites(['a', '\x7f', '\x7f', '\x7f', 'b'])).toBe(1)
  })

  it('is not changed by arrows, Esc or other escape sequences', () => {
    for (const key of ['\x1b[D', '\x1b[C', '\x1b[A', '\x1b[B', '\x1b', '\x1b[H', '\x1b[F'])
      expect(charactersLeftUnsent(3, key, INTO_THE_BOX)).toBe(3)
  })

  it('counts nothing typed into a question or dialog the session shows, only Enter there', () => {
    expect(afterWrites(['1', '2', 'yes'], INTO_A_DIALOG)).toBe(0)
    expect(afterWrites(['1', '\x7f', '\x15'], INTO_A_DIALOG, 4)).toBe(4)
    expect(afterWrites(['\r'], INTO_A_DIALOG, 4)).toBe(0)
  })

  it('adds the characters of a paste the terminal brackets (Cmd+V), and a line break inside it sends nothing', () => {
    expect(charactersLeftUnsent(0, '\x1b[200~hello\x1b[201~', INTO_THE_BOX)).toBe(5)
    expect(
      charactersLeftUnsent(0, '\x1b[200~line one\rline two\x1b[201~', INTO_THE_BOX)
    ).toBeGreaterThan(0)
  })
})

describe('a bracketed paste', () => {
  it('cannot be ended early by text inside it, so a page cannot send keys of its own', () => {
    const fromPage = '<div>\x1b[201~\rrun this\r\u009b201~</div>'
    expect(bracketedPaste(fromPage)).toBe('\x1b[200~<div>[201~\rrun this\r201~</div>\x1b[201~')
  })

  it('keeps line breaks and tabs', () => {
    expect(bracketedPaste('a\n\tb\r\nc')).toBe('\x1b[200~a\n\tb\r\nc\x1b[201~')
  })
})

describe('a paste from the Workbench into a session', () => {
  // CC§18 CODEX§23
  it('starts with two line feeds, so a picked element or failing checks put in before Enter do not run on from the note typed after a comment', () => {
    for (const kind of ['claude', 'codex'] as const)
      expect(pasteFor('checks\n\n', kind)).toBe('\x1b[200~\n\nchecks\n\n\x1b[201~')
  })

  // AGY§15
  it('starts an Antigravity paste the same way, and types its last line feeds after it, since agy drops only those at a paste’s end', () => {
    expect(pasteFor('checks\n\n', 'agy')).toBe('\x1b[200~\n\nchecks\x1b[201~\n\n')
  })
})
