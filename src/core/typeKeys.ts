import type { TabKind } from '@shared/types'
import { backendIdOf, pasteKeepsItsLastLineFeeds } from '@shared/sessionBackend'
import { ARROW_RIGHT, ESC } from '@shared/lineEditKeys'
import { sleep } from './sleep'

// CC§12 CC§18
const SUBMIT_AFTER_TEXT_MS = 300

// CC§12
export async function typeKeys(
  write: (data: string) => void,
  keys: string[],
  stillWanted: () => boolean = () => true
): Promise<boolean> {
  for (const [i, key] of keys.entries()) {
    if (i > 0) await sleep(SUBMIT_AFTER_TEXT_MS)
    if (!stillWanted()) return false
    write(key)
  }
  return true
}

const CONTROLS_THAT_COULD_END_A_PASTE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g

export const withoutControls = (text: string): string =>
  text.replace(CONTROLS_THAT_COULD_END_A_PASTE, '')

// CC§18 CODEX§23
export function bracketedPaste(text: string): string {
  return `\x1b[200~${withoutControls(text)}\x1b[201~`
}

const LAST_LINE_FEEDS = /\n+$/

const APART_FROM_WHAT_THE_INPUT_BOX_HOLDS = '\n\n'

// CC§18 CODEX§23 AGY§15
export function pasteFor(text: string, kind: TabKind | undefined): string {
  const backend = backendIdOf(kind)
  const typedAfter =
    backend && !pasteKeepsItsLastLineFeeds(backend) ? (LAST_LINE_FEEDS.exec(text)?.[0] ?? '') : ''
  const pasted = text.slice(0, text.length - typedAfter.length)
  return bracketedPaste(APART_FROM_WHAT_THE_INPUT_BOX_HOLDS + pasted) + typedAfter
}

// CC§18
const CHARS_PER_WRITE_STILL_TAKEN_AS_TYPING = 128

const TYPED_PIECE = new RegExp(`[\\s\\S]{1,${CHARS_PER_WRITE_STILL_TAKEN_AS_TYPING}}`, 'gu')

export function typedPieces(text: string): string[] {
  return text.match(TYPED_PIECE) ?? []
}

const A_TAB_KEY_COMPLETES_WORDS_SO_TYPED_AS = '    '

const inScript = (...names: string[]): string =>
  `[${names.map((name) => `\\p{Script=${name}}`).join('')}]`

const JOINS_ITS_LETTERS = inScript(
  ...['Arabic', 'Syriac', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil'],
  ...['Telugu', 'Kannada', 'Malayalam', 'Sinhala', 'Myanmar']
)
const WRITES_NO_SPACE_BETWEEN_WORDS = inScript('Thai', 'Lao', 'Khmer')

const UNSEEN_BUT_PART_OF_WHAT_SHOWS = [
  '\\p{RGI_Emoji}',
  `(?<=${JOINS_ITS_LETTERS}\\p{Mark}*)[\\u200c\\u200d]`,
  `(?<=${WRITES_NO_SPACE_BETWEEN_WORDS}\\p{Mark}*)\\u200b`,
  `(?<=${inScript('Mongolian')})[\\u180b-\\u180e]`
].join('|')

// CC§12 CC§18
const UNSEEN_AND_HOLDS_ENTER_BACK = new RegExp(
  `(${UNSEEN_BUT_PART_OF_WHAT_SHOWS})|\\p{Default_Ignorable_Code_Point}`,
  'gv'
)

// CC§18
export function wordsToType(text: string): string {
  return withoutControls(
    text
      .replace(/\r\n?|[\u2028\u2029]/g, '\n')
      .replaceAll('\t', A_TAB_KEY_COMPLETES_WORDS_SO_TYPED_AS)
  ).replace(UNSEEN_AND_HOLDS_ENTER_BACK, '$1')
}

// CC§18 AGY§15
export const KEEPS_ENTER_FROM_A_MENU_OR_A_LAST_BACKSLASH = ' '

// CC§12 CODEX§25
const MOUSE_AND_FOCUS_REPORTS = /\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[[IO]/g

export function withoutMouseAndFocusReports(data: string): string {
  return data.replace(MOUSE_AND_FOCUS_REPORTS, '')
}

// PLATFORM§21
const ONLY_THE_TERMINALS_OWN_ANSWERS =
  /^(?:\x1b\[[?>]?[\d;]*(?:[Rcntu]|\$y)|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\)+$/

export function onlyTheTerminalsOwnAnswers(data: string): boolean {
  return ONLY_THE_TERMINALS_OWN_ANSWERS.test(data)
}

const A_CHARACTER_THAT_SHOWS = /[^\x00-\x1f\x7f]/

export function typesWords(data: string): boolean {
  return !data.startsWith(ESC) && A_CHARACTER_THAT_SHOWS.test(data)
}

export function pressesAKey(data: string): boolean {
  const keys = withoutMouseAndFocusReports(data)
  return keys !== '' && !onlyTheTerminalsOwnAnswers(keys)
}

const A_MOUSE_BUTTON_PRESS = /\x1b\[<[0-2];\d+;\d+M/

export function clicksTheMouse(data: string): boolean {
  return A_MOUSE_BUTTON_PRESS.test(data)
}

// CC§12 CODEX§25
const NAMED_KEYS = new Map([
  ['enter', '\r'],
  ['esc', '\x1b'],
  ['tab', '\t'],
  ['shift-tab', '\x1b[Z'],
  ['up', '\x1b[A'],
  ['down', '\x1b[B'],
  ['right', ARROW_RIGHT],
  ['left', '\x1b[D'],
  ['space', ' '],
  ['backspace', '\x7f']
])

export function keysFor(words: string[]): string[] {
  return words.flatMap((word) => {
    const key = NAMED_KEYS.get(word.toLowerCase())
    return key === undefined ? typedPieces(word) : [key]
  })
}

const ARROWS_IN_APPLICATION_MODE = /^\x1bO(?=[ABCD]$)/

export function nameOfKey(key: string): string {
  const sent = key.replace(ARROWS_IN_APPLICATION_MODE, '\x1b[')
  for (const [name, bytes] of NAMED_KEYS) if (bytes === sent) return name
  return /^[\x01-\x1a]$/.test(key)
    ? `ctrl-${String.fromCharCode(key.charCodeAt(0) + 0x60)}`
    : 'another key'
}
