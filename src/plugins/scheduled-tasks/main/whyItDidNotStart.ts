const LONGEST_REASON = 160
const OPENS_AS_AN_ERROR = /^(?:\w*error|fatal|panic)\b[^:]{0,40}:/i
const TELLS_OF_AN_ERROR =
  /error|fatal|fail|panic|denied|refused|cannot|can't|could not|not found|no such|unable|invalid|missing|timed out|closed by/i
const POINTS_AT_THE_LINES_ABOVE = /\bsee (?:the error )?above$/
const SAID_BY_KOLOFT = /^\[Koloft\]/
const TELLS_WHICH_ACCOUNT = /^koloft: (?:.*→|this account has no )/
const ASKS_SOMETHING = /\S\?(?=\s|$)|[:：]$/
const AN_OPTION_OR_A_KEY_HINT = /^(?:\d+\.\s|\?\s|(?:press )?(?:enter|esc)\b)/i
const FRAME_AROUND_A_LINE = /^[\s\p{So}|❯›>•]+|[\s\p{So}|]+$/gu
const HAS_A_WORD = /\p{L}{2}/u

const LOGIN_IN_AN_ADDRESS = /(?<=:\/\/)\S+(?=@)/g
const AUTHORIZATION = /(?<=\bauthorization["']?\s*[=:]\s*)[^\s,;][^,;]*/gi
const VALUE_OF_A_SECRET =
  /(?<=(?:key|token|secret|passw(?:or)?d)["']?\s*[=:]\s*|--[\w-]*(?:key|token|secret|password)\s+|\bcode=|\bbearer\s+)(?:"[^"]*"|'[^']*'|[^\s&]+)/gi
const KEY_OF_A_KNOWN_KIND = /\b(?:sk-|gh[a-z]_|github_pat_|glpat-|xox[a-z]-|AKIA|AIza)[\w-]+/g
const KEY_WITH_SLASHES =
  /(?<![\w./~-])(?=[\w+/=-]{32})(?=[\w+/=-]*[a-z])(?=[\w+/=-]*[A-Z])(?=[\w+/=-]*\d)[A-Za-z\d+][\w+/=-]+/g
const IN_A_LONG_WORD = String.raw`[\w+=.~-]`
const LOOKS_RANDOM = new RegExp(
  [
    String.raw`(?=${IN_A_LONG_WORD}*[a-z])(?=${IN_A_LONG_WORD}*[A-Z])(?=${IN_A_LONG_WORD}*\d)`,
    String.raw`(?=${IN_A_LONG_WORD}*(?<![A-Za-z\d])(?=[A-Za-z]*\d)(?=\d*[A-Za-z])[A-Za-z\d]{8})`,
    String.raw`(?=${IN_A_LONG_WORD}*[A-Za-z]{32})`
  ]
    .map((sign) => `${sign}${IN_A_LONG_WORD}{16,}`)
    .join('|'),
  'g'
)
const SECRETS = [
  LOGIN_IN_AN_ADDRESS,
  AUTHORIZATION,
  VALUE_OF_A_SECRET,
  KEY_OF_A_KNOWN_KIND,
  KEY_WITH_SLASHES,
  LOOKS_RANDOM
]

function wordsOn(screen: string[]): string[] {
  const accountNotice = screen.findLastIndex((line) => TELLS_WHICH_ACCOUNT.test(line))
  return screen
    .slice(accountNotice + 1)
    .map((line) => line.replace(FRAME_AROUND_A_LINE, ''))
    .filter((line) => HAS_A_WORD.test(line) && !POINTS_AT_THE_LINES_ABOVE.test(line))
}

function shortAndWithNoSecret(line: string): string {
  const safe = SECRETS.reduce((text, secret) => text.replace(secret, '…'), line).replace(
    /\s+/g,
    ' '
  )
  return safe.length > LONGEST_REASON ? `${safe.slice(0, LONGEST_REASON - 1).trimEnd()}…` : safe
}

export function errorOn(screen: string[]): string | undefined {
  const words = wordsOn(screen)
  const errors = words.filter((line) => TELLS_OF_AN_ERROR.test(line))
  const said =
    errors.find((line) => OPENS_AS_AN_ERROR.test(line)) ??
    errors.find((line) => !SAID_BY_KOLOFT.test(line)) ??
    errors.at(-1) ??
    words.at(-1)
  return said && shortAndWithNoSecret(said)
}

export function lastWordsOn(screen: string[]): string | undefined {
  const words = wordsOn(screen)
  const said =
    words.findLast((line) => ASKS_SOMETHING.test(line)) ??
    words.findLast((line) => !AN_OPTION_OR_A_KEY_HINT.test(line)) ??
    words.at(-1)
  return said && shortAndWithNoSecret(said)
}
