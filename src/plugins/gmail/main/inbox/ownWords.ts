import type { MessageStructureObject } from 'imapflow'
import { QUOTE_MARK, textFromHtml } from '../readable'
import { asSeen, readable } from '../seen'

const KEPT_CHARS = 4_000

const HOLDS_A_TIME_OR_YEAR = /\d{1,2}[:.]\d{2}|\b(19|20)\d{2}(?!\d)/
const ENDS_LIKE_AN_INTRODUCTION = /[:：]$/
const INTRODUCES_AN_OLD_MAIL_WITHOUT_MARKS = /^On .{8,300} wrote:$/m
const HEAD_OF_AN_OLD_MAIL =
  /^(?:-{2,20}[^\n-]{1,60}-{2,20}\n{1,3})?(?:From|Von|De|Da|Van|Från|Fra|发件人|寄件者)[^\S\n]*[:：].*(?:\n[^\n:：]{1,30}[:：].*){2,}/m
const LINES_AN_INTRODUCTION_CAN_TAKE = 3

function withoutItsIntroduction(before: string[]): string[] {
  const end = before.findLastIndex((line) => line.trim()) + 1
  if (!end || !ENDS_LIKE_AN_INTRODUCTION.test(before[end - 1].trim())) return before
  for (let lines = 1; lines <= LINES_AN_INTRODUCTION_CAN_TAKE && lines <= end; lines++) {
    const line = before[end - lines]
    if (!line.trim()) return before
    if (HOLDS_A_TIME_OR_YEAR.test(line)) return before.slice(0, end - lines)
  }
  return before
}

function withoutOldMails(text: string, isForwarded: boolean): string {
  let kept: string[] = []
  let isInAQuote = false
  for (const line of text.split('\n')) {
    const isQuoted = line.startsWith(QUOTE_MARK)
    if (isQuoted && !isInAQuote) kept = withoutItsIntroduction(kept)
    if (!isQuoted) kept.push(line)
    isInAQuote = isQuoted
  }
  const own = kept.join('\n')
  if (isForwarded) return own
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
  const allOf = async (quotesAndAddresses: boolean): Promise<string> => {
    const shown: string[] = []
    for (const [i, text] of texts.entries())
      shown.push(
        parts[i].type === 'text/html'
          ? (await textFromHtml(text, false, { quotesAndAddresses })).text
          : text
      )
    return readable(asSeen(shown.join('\n\n')))
  }
  const own = readable(withoutOldMails(await allOf(false), isForwarded))
  return (own || (await allOf(true))).slice(0, KEPT_CHARS)
}
