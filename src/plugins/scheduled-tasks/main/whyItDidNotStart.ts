import { ACCOUNT_LINE_STARTS } from '@shared/accountUsage'

const LONGEST_REASON = 160
const TELLS_OF_AN_ERROR =
  /error|fatal|fail|denied|refused|cannot|can't|could not|not found|no such|unable|invalid|missing|timed out|closed by/i
const POINTS_AT_THE_LINES_ABOVE = /\bsee (?:the error )?above$/
const SAID_BY_KOLOFT = /^\[Koloft\]/
const ASKS_SOMETHING = /\?(?=\s|$)|[:：]$/
const FRAME_AROUND_A_LINE = /^[^\p{L}\p{N}[("'/~]+|[\s\p{So}\p{Sk}|]+$/gu
const HAS_A_WORD = /\p{L}{2}/u
const MAY_BE_A_SECRET =
  /(?<=:\/\/)[^\s/@]+(?=@)|(?:\bsk-|\bgh[a-z]_|\bgithub_pat_|\bAIza|\bya29\.|\beyJ)[\w.-]{8,}|(?=[\w+=-]*\d)(?=[\w+=-]*[a-z])[\w+=-]{32,}/gi

function wordsOn(screen: string[]): string[] {
  const accountLine = screen.findLastIndex((line) => line.startsWith(ACCOUNT_LINE_STARTS))
  return screen
    .slice(accountLine + 1)
    .map((line) => line.replace(FRAME_AROUND_A_LINE, ''))
    .filter((line) => HAS_A_WORD.test(line) && !POINTS_AT_THE_LINES_ABOVE.test(line))
}

function shortAndWithNoSecret(line: string): string {
  const safe = line.replace(MAY_BE_A_SECRET, '…').replace(/\s+/g, ' ')
  return safe.length > LONGEST_REASON ? `${safe.slice(0, LONGEST_REASON - 1).trimEnd()}…` : safe
}

export function errorOn(screen: string[]): string | undefined {
  const words = wordsOn(screen)
  const errors = words.filter((line) => TELLS_OF_AN_ERROR.test(line))
  const said = errors.find((line) => !SAID_BY_KOLOFT.test(line)) ?? errors.at(-1) ?? words.at(-1)
  return said && shortAndWithNoSecret(said)
}

export function lastWordsOn(screen: string[]): string | undefined {
  const words = wordsOn(screen)
  const said = words.findLast((line) => ASKS_SOMETHING.test(line)) ?? words.at(-1)
  return said && shortAndWithNoSecret(said)
}
