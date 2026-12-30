import type { MessageStructureObject } from 'imapflow'
import { QUOTE_MARK, textFromHtml } from '../readable'
import { asSeen, readable } from '../seen'

const KEPT_CHARS = 4_000

const HOLDS_A_TIME = /\d{1,2}[:.]\d{2}/
const HOLDS_AN_ADDRESS = /\S@\S/
const HOLDS_A_TIME_OR_YEAR = /\d{1,2}[:.]\d{2}|\b(19|20)\d{2}(?!\d)/
const ENDS_LIKE_AN_INTRODUCTION = /[:：]$/
const ENDS_A_SENTENCE = /[.!?。！？]$/
const INTRODUCES_AN_OLD_MAIL_WITHOUT_MARKS = /^On .{8,300} wrote:$/m
const DIVIDER_BEFORE_AN_OLD_MAIL = /^-{2,20}[^\n-]{1,60}-{2,20}\n/
const HEAD_OF_AN_OLD_MAIL =
  /^(?:-{2,20}[^\n-]{1,60}-{2,20}\n{1,3})?(?:From|Von|De|Da|Van|Från|Fra|发件人|寄件者)[^\S\n]{0,3}[:：].*(?:\n.*){0,5}?\n(?:Subject|Betreff|Asunto|Objet|Oggetto|Assunto|Onderwerp|Ämne|Emne|主题|主旨)[^\S\n]{0,3}[:：].*/m
const LINES_AN_INTRODUCTION_CAN_TAKE = 3
const LONGEST_LINE_OF_AN_INTRODUCTION = 300

export type KindOfMail = 'forwarded' | 'answer' | 'other'

function dropItsIntroduction(before: string[]): void {
  const end = before.at(-1) === '' ? before.length - 1 : before.length
  let startsAt: number | undefined
  for (let at = end - 1; at >= 0 && at >= end - LINES_AN_INTRODUCTION_CAN_TAKE; at--) {
    const line = before[at]
    if (!line || line.length > LONGEST_LINE_OF_AN_INTRODUCTION) break
    if (at === end - 1 ? !ENDS_LIKE_AN_INTRODUCTION.test(line) : ENDS_A_SENTENCE.test(line)) break
    if (HOLDS_A_TIME.test(line) || HOLDS_AN_ADDRESS.test(line)) startsAt = at
    if (HOLDS_A_TIME.test(line)) break
  }
  if (startsAt !== undefined) before.length = startsAt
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

function withoutUnmarkedOldMails(own: string, isAnswer: boolean): string {
  const introduction = INTRODUCES_AN_OLD_MAIL_WITHOUT_MARKS.exec(own)
  const head = HEAD_OF_AN_OLD_MAIL.exec(own)
  const starts = [own.length]
  if (
    introduction &&
    isAnswer &&
    (HOLDS_A_TIME.test(introduction[0]) || HOLDS_AN_ADDRESS.test(introduction[0]))
  )
    starts.push(introduction.index)
  if (
    head &&
    (isAnswer || DIVIDER_BEFORE_AN_OLD_MAIL.test(head[0])) &&
    HOLDS_A_TIME_OR_YEAR.test(head[0])
  )
    starts.push(head.index)
  return own.slice(0, Math.min(...starts))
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
  kind: KindOfMail
): Promise<string> {
  const quotes = kind === 'forwarded'
  const shown = await shownIn(parts, texts, { quotes, addresses: false })
  const own = quotes
    ? shown
    : readable(withoutUnmarkedOldMails(withoutQuotes(shown), kind === 'answer'))
  return own.slice(0, KEPT_CHARS)
}

export const allWordsOf = async (
  parts: MessageStructureObject[],
  texts: string[]
): Promise<string> =>
  (await shownIn(parts, texts, { quotes: true, addresses: true })).slice(0, KEPT_CHARS)
