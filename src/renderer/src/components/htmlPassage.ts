import type { Tokenizer } from 'htmlparser2'
import type { PageWords } from '@shared/types'
import { MARKDOWN_IT_NEWLINE, passageAt, type Passage } from './changesModel'

const FEWEST_CHARS_ALIKE = 20
const FEWEST_ALIKE_ON_EACH_SIDE = 3
const QUOTED_CHARS_KEPT = 2000
const LETTERS_OF_ONE_WORD = /^[\p{sc=Latin}\p{sc=Greek}\p{sc=Cyrillic}\p{N}_]{2}$/u
const HALF_A_CHARACTER_AT_AN_END = /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g
const HOLDS_NO_PAGE_TEXT = new Set(['script', 'style', 'noscript', 'template'])

class TextWithoutSpaces {
  text = ''
  private offsets: number[] = []

  add(piece: string, offsetOf: (i: number) => number): void {
    for (const word of piece.matchAll(/\S+/g)) {
      this.text += word[0]
      for (let i = 0; i < word[0].length; i++) this.offsets.push(offsetOf(word.index + i))
    }
  }

  inTheFile(at: number, length: number): [number, number] {
    return [this.offsets[at], this.offsets[at + length - 1]]
  }
}

function textsIn(
  html: string,
  Tokens: typeof Tokenizer
): { page: TextWithoutSpaces; withScripts: TextWithoutSpaces } {
  const page = new TextWithoutSpaces()
  const withScripts = new TextWithoutSpaces()
  let leftOut = 0
  let inStyle = false
  const nameOf = (start: number, end: number): string => html.slice(start, end).toLowerCase()
  const add = (piece: string, offsetOf: (i: number) => number): void => {
    if (!leftOut) page.add(piece, offsetOf)
    if (!inStyle) withScripts.add(piece, offsetOf)
  }
  const nothing = (): void => {}
  const tokens = new Tokens(
    { decodeEntities: true },
    {
      onopentagname: (start, end) => {
        const name = nameOf(start, end)
        if (HOLDS_NO_PAGE_TEXT.has(name)) leftOut++
        inStyle = name === 'style'
      },
      onclosetag: (start, end) => {
        if (leftOut && HOLDS_NO_PAGE_TEXT.has(nameOf(start, end))) leftOut--
        inStyle = false
      },
      ontext: (start, end) => add(html.slice(start, end), (i) => start + i),
      ontextentity: (code, end) => add(String.fromCodePoint(code), () => end - 1),
      onattribdata: nothing,
      onattribentity: nothing,
      onattribend: nothing,
      onattribname: nothing,
      oncdata: nothing,
      oncomment: nothing,
      ondeclaration: nothing,
      onend: nothing,
      onopentagend: nothing,
      onprocessinginstruction: nothing,
      onselfclosingtag: nothing
    }
  )
  tokens.write(html)
  tokens.end()
  return { page, withScripts }
}

function charsAlike(text: string, at: number, beside: string, step: 1 | -1): number {
  const from = step === 1 ? 0 : beside.length - 1
  let n = 0
  while (n < beside.length && text[at + n * step] === beside[from + n * step]) n++
  return n
}

function theOneMostAlike(
  text: string,
  words: string,
  { before, after }: { before: string; after: string }
): number | null {
  let best: number | null = null
  let most = -1
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) {
    const ahead = charsAlike(text, at - 1, before, -1)
    const behind = charsAlike(text, at + words.length, after, 1)
    const bothStartThere = ahead === before.length && ahead === at
    const bothEndThere = behind === after.length && at + words.length + behind === text.length
    const sidesAlike =
      Number(bothStartThere || ahead >= FEWEST_ALIKE_ON_EACH_SIDE) +
      Number(bothEndThere || behind >= FEWEST_ALIKE_ON_EACH_SIDE)
    if (sidesAlike < (words.length < FEWEST_CHARS_ALIKE ? 2 : 1)) continue
    const alike = ahead + behind
    if (alike === most) best = null
    if (alike <= most) continue
    most = alike
    best = at
  }
  const all = before.length + words.length + after.length
  return most + words.length < Math.min(FEWEST_CHARS_ALIKE, all) ? null : best
}

export function findInHtml(
  html: string,
  { words, around }: Pick<PageWords, 'words' | 'around'>,
  Tokens: typeof Tokenizer
): [number, number] | null {
  if (!words) return null
  const { page, withScripts } = textsIn(html, Tokens)
  if (around && page.text.includes(words)) {
    const at = theOneMostAlike(page.text, words, around)
    return at === null ? null : page.inTheFile(at, words.length)
  }
  const saysNothingOfWhereItIs = !/\p{L}/u.test(words)
  if (saysNothingOfWhereItIs) return null
  const at = withScripts.text.indexOf(words)
  if (at < 0 || withScripts.text.indexOf(words, at + 1) >= 0) return null
  const [from, to] = withScripts.inTheFile(at, words.length)
  const isPartOfAWord =
    LETTERS_OF_ONE_WORD.test(html.slice(from - 1, from + 1)) ||
    LETTERS_OF_ONE_WORD.test(html.slice(to, to + 2))
  return isPartOfAWord ? null : [from, to]
}

function aroundTheWords(source: string, from: number, length: number): string {
  if (source.length <= QUOTED_CHARS_KEPT) return source
  const room = Math.max(0, QUOTED_CHARS_KEPT - length)
  const start = Math.max(0, from - Math.floor(room / 2))
  const end = start + QUOTED_CHARS_KEPT
  const quoted = source.slice(start, end).replace(HALF_A_CHARACTER_AT_AN_END, '')
  return (start ? '…' : '') + quoted + (end < source.length ? '…' : '')
}

export async function passageInHtml(rel: string, html: string, page: PageWords): Promise<Passage> {
  const { Tokenizer } = await import('htmlparser2')
  const found = findInHtml(html, page, Tokenizer)
  if (!found) return passageAt(rel, html, null, page.said)
  const [from, to] = found
  const above = html.slice(0, from).split(MARKDOWN_IT_NEWLINE)
  const firstLine = above.length - 1
  const lastLine = firstLine + html.slice(from, to).split(MARKDOWN_IT_NEWLINE).length - 1
  const passage = passageAt(rel, html, [firstLine, lastLine + 1], page.said)
  return {
    ...passage,
    source: aroundTheWords(passage.source ?? '', above[firstLine].length, to - from)
  }
}
