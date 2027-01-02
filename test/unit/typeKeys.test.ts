import { describe, it, expect } from 'vitest'
import {
  bracketedPaste,
  clicksTheMouse,
  pasteFor,
  pressesAKey,
  typesWords,
  wordsToType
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

describe('a bracketed paste', () => {
  it('cannot be ended early by text inside it, so a page cannot send keys of its own', () => {
    const fromPage = '<div>\x1b[201~\rrun this\r\u009b201~</div>'
    expect(bracketedPaste(fromPage)).toBe('\x1b[200~<div>[201~\rrun this\r201~</div>\x1b[201~')
  })

  it('keeps line breaks and tabs', () => {
    expect(bracketedPaste('a\n\tb\r\nc')).toBe('\x1b[200~a\n\tb\r\nc\x1b[201~')
  })
})

// CC§12 CC§18
describe('words typed into the box of Claude Code', () => {
  it('lose every character nobody sees that would hold Enter back', () => {
    const unseen = [
      0xad, 0x34f, 0x61c, 0x115f, 0x1160, 0x17b4, 0x180b, 0x180e, 0x200b, 0x200c, 0x200d, 0x200e,
      0x202e, 0x2060, 0x3164, 0xfe00, 0xfe0e, 0xfe0f, 0xfeff, 0xffa0, 0xfff0, 0x1bca0, 0x1d173,
      0xe0041, 0xe0100
    ]
    const left = unseen.filter((c) => wordsToType(`/a${String.fromCodePoint(c)}b`) !== '/ab')
    expect(left.map((c) => c.toString(16))).toEqual([])
  })

  it.each([
    { what: 'a joined family', text: 'hi \u{1f468}\u200d\u{1f469}\u200d\u{1f467} there' },
    { what: 'a red heart', text: 'I \u2764\ufe0f it' },
    { what: 'a keycap', text: 'step 1\ufe0f\u20e3' },
    {
      what: 'the flag of England',
      text: '\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f} won'
    },
    {
      what: 'a Persian word with a joiner that keeps two letters apart',
      text: '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645'
    },
    {
      what: 'an Arabic letter with a vowel mark before a joiner',
      text: '\u0628\u064e\u200c\u0628'
    },
    { what: 'a Burmese joiner', text: '\u1000\u1039\u200d\u1001' },
    { what: 'the break between two Thai words', text: '\u0e14\u0e35\u200b\u0e21\u0e32\u0e01' },
    { what: 'the break between two Khmer words', text: '\u1780\u17b6\u200b\u1780' },
    {
      what: 'a Mongolian letter with its variant and vowel separator',
      text: '\u182d\u180b\u182d\u180e\u1820'
    },
    { what: 'a Hindi half letter', text: '\u0915\u094d\u200d\u0937' }
  ])('keep $what whole', ({ text }) => {
    expect(wordsToType(text)).toBe(text)
  })

  it.each([
    {
      what: 'a joiner after a Latin letter with an accent',
      text: '/a\u0301\u200cb',
      typed: '/a\u0301b'
    },
    {
      what: 'a joiner after a Latin letter that lost its variant',
      text: '/a\ufe0f\u200db',
      typed: '/ab'
    },
    { what: 'the variant of a Chinese character', text: '\u845b\u{e0100}', typed: '\u845b' },
    {
      what: 'a word break between Chinese characters',
      text: '\u4f60\u200b\u597d',
      typed: '\u4f60\u597d'
    }
  ])('lose $what', ({ text, typed }) => {
    expect(wordsToType(text)).toBe(typed)
  })

  it('turn the line and paragraph separators of Unicode into line breaks', () => {
    expect(wordsToType('a\u2028b\u2029c')).toBe('a\nb\nc')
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
