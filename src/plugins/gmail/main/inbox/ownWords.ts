import type { MessageStructureObject } from 'imapflow'
import { QUOTE_MARK, textFromHtml } from '../readable'
import { asSeen, readable } from '../seen'

const KEPT_CHARS = 4_000

const HOLDS_A_TIME_OR_ADDRESS = /\d{1,2}[:.]\d{2}(?![.\d])|\S@\S/
const HOLDS_A_DAY = /\b(19|20)\d{2}(?!\d)|\b\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}\b/
const ENDS_LIKE_AN_INTRODUCTION = /[:：]$/
const ENDS_A_SENTENCE = /[.!?。！？]$/
const INTRODUCES_AN_OLD_MAIL_WITHOUT_MARKS = /^On .{8,300} wrote:$/m
const HEAD_OF_AN_OLD_MAIL =
  /^(?:-{2,20}[^\n-]{1,60}-{2,20}\n{1,3})?(?:From|Von|De|Da|Van|Från|Fra|发件人|寄件者)[^\S\n]{0,3}[:：].*(?:\n.*){0,5}?\n(?:Subject|Betreff|Asunto|Objet|Oggetto|Assunto|Onderwerp|Ämne|Emne|主题|主旨)[^\S\n]{0,3}[:：].*/m
const LINES_AN_INTRODUCTION_CAN_TAKE = 3
const LONGEST_LINE_OF_AN_INTRODUCTION = 300

const saysWhoWroteWhen = (text: string): boolean =>
  HOLDS_A_DAY.test(text) && HOLDS_A_TIME_OR_ADDRESS.test(text)

function dropItsIntroduction(before: string[]): void {
  const end = before.at(-1) === '' ? before.length - 1 : before.length
  for (let at = end - 1; at >= 0 && at >= end - LINES_AN_INTRODUCTION_CAN_TAKE; at--) {
    const line = before[at]
    if (!line || line.length > LONGEST_LINE_OF_AN_INTRODUCTION) return
    if (at === end - 1 ? !ENDS_LIKE_AN_INTRODUCTION.test(line) : ENDS_A_SENTENCE.test(line)) return
    if (saysWhoWroteWhen(before.slice(at, end).join('\n'))) {
      before.length = at
      return
    }
  }
}

function withoutQuotes(text: string): string {
  const kept: string[] = []
  let isInAQuote = false
  for (const line of text.split('\n')) {
    const isQuoted = line.startsWith(QUOTE_MARK)
    if (isQuoted && !isInAQuote) dropItsIntroduction(kept)
    if (!isQuoted && (line || kept.at(-1))) kept.push(line)
    isInAQuote = isQuoted
  }
  return kept.join('\n')
}

function withoutUnmarkedOldMails(own: string): string {
  const starts = [INTRODUCES_AN_OLD_MAIL_WITHOUT_MARKS, HEAD_OF_AN_OLD_MAIL]
    .map((oldMail) => oldMail.exec(own))
    .flatMap((found) => (found && saysWhoWroteWhen(found[0]) ? found.index : []))
  return own.slice(0, Math.min(own.length, ...starts))
}

async function shownIn(
  parts: MessageStructureObject[],
  texts: string[],
  leaves: { quotes: boolean; addresses: boolean }
): Promise<string> {
  const all: string[] = []
  for (const [i, text] of texts.entries())
    all.push(parts[i].type === 'text/html' ? (await textFromHtml(text, false, leaves)).text : text)
  return readable(asSeen(all.join('\n\n')))
}

// ADR-0070
export async function ownWordsOf(
  parts: MessageStructureObject[],
  texts: string[],
  isAnswer: boolean
): Promise<string> {
  const shown = await shownIn(parts, texts, { quotes: !isAnswer, addresses: false })
  const own = isAnswer ? readable(withoutUnmarkedOldMails(withoutQuotes(shown))) : shown
  return own.slice(0, KEPT_CHARS)
}

export const wordsWithAddressesOf = async (
  parts: MessageStructureObject[],
  texts: string[]
): Promise<string> =>
  (await shownIn(parts, texts, { quotes: true, addresses: true })).slice(0, KEPT_CHARS)
