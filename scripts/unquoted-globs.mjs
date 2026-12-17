export const MAY_HAVE_UNQUOTED_GLOB = /=[*?]/

const WORD_BREAK = /[\s;&|()<>]/
const STARTS_A_COMMAND = /[;&|(\n]/
const GLOB_RIGHT_AFTER_EQUALS = /^--[^=]*=[*?]/
const SAFE_IN_SINGLE_QUOTES = /^[\w.*?/,:+@%[\]-]*$/
const NO_QUOTING_NOR_PARAMETER = /^(?!.*\$[{?*])[^'"\\]*$/
const MATCHES_TEXT_UNTIL = new Map([
  ['case', 'esac'],
  ['[[', ']]']
])
const KEEPS_A_COMMAND_START = new Set([
  'if',
  'then',
  'elif',
  'else',
  'while',
  'until',
  'do',
  '!',
  '{'
])
const HEREDOC_BODY = /(?<!<)<<-?(?!<)[ \t]*(['"]?)\\?([\w.-]+)(?![\w.-])\1[^\n]*\n[\s\S]*?^\t*\2$/gm

function closingQuote(text, open) {
  if (text[open] === "'" && text[open - 1] !== '$') return text.indexOf("'", open + 1)
  const quote = text[open]
  for (let i = open + 1; i < text.length; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === quote) return i
  }
  return -1
}

// PLATFORM§87
function unquotedGlobOptions(command) {
  const text = command.replace(HEREDOC_BODY, (body) => body.slice(0, body.indexOf('\n') + 1))
  const found = []
  let commandStart = true
  let textMatchEnds = null
  let wordStart = 0
  let shape = ''
  const endWord = (end) => {
    if (textMatchEnds) {
      if (shape === textMatchEnds) textMatchEnds = null
    } else if (commandStart && MATCHES_TEXT_UNTIL.has(shape))
      textMatchEnds = MATCHES_TEXT_UNTIL.get(shape)
    else if (GLOB_RIGHT_AFTER_EQUALS.test(shape)) found.push(text.slice(wordStart, end))
    if (shape !== '') commandStart = KEEPS_A_COMMAND_START.has(shape)
    shape = ''
    wordStart = end + 1
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (WORD_BREAK.test(c)) {
      endWord(i)
      if (STARTS_A_COMMAND.test(c)) commandStart = true
    } else if (c === '#' && shape === '') {
      const lineEnd = text.indexOf('\n', i)
      i = lineEnd < 0 ? text.length : lineEnd - 1
    } else if (c === '\\' || c === "'" || c === '"') {
      const close = c === '\\' ? i + 1 : closingQuote(text, i)
      i = close < 0 ? text.length - 1 : close
      shape += '\0'
    } else shape += c
  }
  endWord(text.length)
  return found
}

function quotedFix(word) {
  const equals = word.indexOf('=') + 1
  const value = word.slice(equals)
  if (SAFE_IN_SINGLE_QUOTES.test(value)) return `${word.slice(0, equals)}'${value}'`
  if (NO_QUOTING_NOR_PARAMETER.test(value))
    return word.slice(0, equals) + value.replace(/[\\*?[\]]/g, '\\$&')
  return null
}

export function refuseUnquotedGlobs(command) {
  if (!MAY_HAVE_UNQUOTED_GLOB.test(command)) return
  const words = unquotedGlobOptions(command)
  if (words.length === 0) return
  const fixes = words.map((word) => {
    const fixed = quotedFix(word)
    return fixed ? `${word} → ${fixed}` : `${word} → put the * or ? in quotes`
  })
  console.error(
    `Not run: zsh reads an unquoted * or ? as a file-name pattern, finds no file named like this, prints "no matches found" and runs nothing. Quote the * or ? after the =, then run it again:\n${fixes.join('\n')}`
  )
  process.exit(2)
}
