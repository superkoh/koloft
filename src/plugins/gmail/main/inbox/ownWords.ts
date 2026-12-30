import type { MessageStructureObject } from 'imapflow'
import { QUOTE_MARK, textFromHtml } from '../readable'
import { asSeen, readable } from '../seen'

const KEPT_CHARS = 4_000

const HOLDS_A_TIME_OR_YEAR = /\d{1,2}[:.]\d{2}|\b(19|20)\d{2}(?!\d)/
const ENDS_LIKE_AN_INTRODUCTION = /[:：]$/
const INTRODUCES_AN_OLD_MAIL_WITHOUT_MARKS = /^On .{8,300} wrote:$/m
const HEAD_OF_AN_OLD_MAIL =
  /^(?:-{2,20}[^\n-]{1,60}-{2,20}\n{1,3})?(?:From|Von|De|Da|Van|Från|Fra|发件人|寄件者)[^\S\n]{0,3}[:：].*(?:\n.*){0,5}?\n(?:Subject|Betreff|Asunto|Objet|Oggetto|Assunto|Onderwerp|Ämne|Emne|主题|主旨)[^\S\n]{0,3}[:：].*/m
const LINES_AN_INTRODUCTION_CAN_TAKE = 3
const LONGEST_LINE_OF_AN_INTRODUCTION = 300

function dropItsIntroduction(before: string[]): void {
  const end = before.at(-1) === '' ? before.length - 1 : before.length
  for (let at = end - 1; at >= 0 && at >= end - LINES_AN_INTRODUCTION_CAN_TAKE; at--) {
    const line = before[at]
    if (!line || line.length > LONGEST_LINE_OF_AN_INTRODUCTION) return
    if (at === end - 1 && !ENDS_LIKE_AN_INTRODUCTION.test(line)) return
    if (HOLDS_A_TIME_OR_YEAR.test(line)) {
      before.length = at
      return
    }
  }
}

function withoutOldMails(text: string): string {
  const kept: string[] = []
  let isInAQuote = false
  for (const line of text.split('\n')) {
    const isQuoted = line.startsWith(QUOTE_MARK)
    if (isQuoted && !isInAQuote) dropItsIntroduction(kept)
    if (!isQuoted && (line || kept.at(-1))) kept.push(line)
    isInAQuote = isQuoted
  }
  const own = kept.join('\n')
  const starts = [INTRODUCES_AN_OLD_MAIL_WITHOUT_MARKS, HEAD_OF_AN_OLD_MAIL]
    .map((oldMail) => oldMail.exec(own))
    .flatMap((found) => (found && HOLDS_A_TIME_OR_YEAR.test(found[0]) ? found.index : []))
  return own.slice(0, Math.min(own.length, ...starts))
}

// ADR-0070
export async function ownWordsOf(
  parts: MessageStructureObject[],
  texts: string[],
  isForwarded: boolean
): Promise<string> {
  const shown = async (leaves: { quotes: boolean; addresses: boolean }): Promise<string> => {
    const all: string[] = []
    for (const [i, text] of texts.entries())
      all.push(
        parts[i].type === 'text/html' ? (await textFromHtml(text, false, leaves)).text : text
      )
    return readable(asSeen(all.join('\n\n')))
  }
  const own = isForwarded
    ? await shown({ quotes: true, addresses: false })
    : readable(withoutOldMails(await shown({ quotes: false, addresses: false })))
  return (own || (await shown({ quotes: true, addresses: true }))).slice(0, KEPT_CHARS)
}
