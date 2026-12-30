import { fail, splitAtDashes, type Parsed } from '@core/command'
import { asSeenOnOneLine, realAddress } from './seen'

export const MAIL_FOLDERS = ['mail', 'spam', 'trash'] as const
export type MailFolder = (typeof MAIL_FOLDERS)[number]

export interface Recipients {
  to: string[]
  cc: string[]
  bcc: string[]
}

export type LetterKind =
  | ({ kind: 'new'; subject: string } & Recipients)
  | { kind: 'reply'; id: string; all: boolean }
  | ({ kind: 'forward'; id: string } & Recipients)

export interface LetterCommand {
  does: 'write'
  asDraft: boolean
  letter: LetterKind
  attach: string[]
  words: string
}

const TIDIES = [
  'archive',
  'to-inbox',
  'mark-read',
  'mark-unread',
  'trash',
  'untrash',
  'label',
  'unlabel'
] as const
export type Tidy = (typeof TIDIES)[number]

export interface TidyCommand {
  does: 'tidy'
  how: Tidy
  label: string
  ids: string[]
}

export type ReadingCommand =
  | { does: 'search'; words: string; folder: MailFolder }
  | { does: 'read'; id: string; conversation: boolean; part: number }
  | { does: 'save'; id: string; attachment: number }

export type ChangingCommand = LetterCommand | TidyCommand | { does: 'send-draft'; id: string }

export type GmailCommand = ReadingCommand | ChangingCommand

export const changesMail = (command: GmailCommand): command is ChangingCommand =>
  command.does === 'write' || command.does === 'tidy' || command.does === 'send-draft'

export const TIDIED_AT_ONCE = 500

const NEW_MAIL =
  '--to <address> [--cc <address>] [--bcc <address>] --subject "<subject>" [--attach <file>]... -- <text>'
const USAGE = {
  search: 'koloft: usage: koloft gmail search "<words>" [--in mail|spam|trash]',
  read: 'koloft: usage: koloft gmail read <id> [--conversation] [--part <n>]',
  save: 'koloft: usage: koloft gmail save <id> <n>',
  send: `koloft: usage: koloft gmail send ${NEW_MAIL}`,
  reply: 'koloft: usage: koloft gmail reply <id> [--all] [--attach <file>]... -- <text>',
  forward:
    'koloft: usage: koloft gmail forward <id> --to <address> [--cc <address>] [--bcc <address>] [--attach <file>]... [-- <text>]',
  draft: `koloft: usage: koloft gmail draft ${NEW_MAIL}\n   or: koloft gmail draft --reply <id> [--all] [--attach <file>]... -- <text>`,
  'send-draft': 'koloft: usage: koloft gmail send-draft <id>'
}

const LONGEST_ID_DIGITS = 20
const isId = (text: string | undefined): text is string =>
  /^\d+$/.test(text ?? '') && text!.length <= LONGEST_ID_DIGITS
const countingNumber = (text: string | undefined): number | undefined =>
  /^[1-9]\d{0,5}$/.test(text ?? '') ? Number(text) : undefined

function searchOf(args: readonly string[]): Parsed<GmailCommand> {
  const words: string[] = []
  let folder: MailFolder = 'mail'
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--in') {
      const named = MAIL_FOLDERS.find((f) => f === args[i + 1])
      if (!named) return fail(USAGE.search)
      folder = named
      i++
    } else if (args[i].startsWith('--')) return fail(USAGE.search)
    else words.push(args[i])
  }
  const typed = words.join(' ').trim()
  return typed ? { ok: true, value: { does: 'search', words: typed, folder } } : fail(USAGE.search)
}

function readOf([id, ...rest]: readonly string[]): Parsed<GmailCommand> {
  if (!isId(id)) return fail(USAGE.read)
  let conversation = false
  let part = 1
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--conversation') conversation = true
    else {
      const asked = rest[i] === '--part' ? countingNumber(rest[++i]) : undefined
      if (!asked) return fail(USAGE.read)
      part = asked
    }
  }
  return { ok: true, value: { does: 'read', id, conversation, part } }
}

function saveOf([id, n, ...more]: readonly string[]): Parsed<GmailCommand> {
  const attachment = countingNumber(n)
  return isId(id) && attachment && more.length === 0
    ? { ok: true, value: { does: 'save', id, attachment } }
    : fail(USAGE.save)
}

const TAKES_A_VALUE = ['--to', '--cc', '--bcc', '--subject', '--attach', '--reply'] as const
type ValueFlag = (typeof TAKES_A_VALUE)[number]

interface Flags {
  given: Set<string>
  values: Record<ValueFlag, string[]>
}

function flagsOf(args: readonly string[], allowed: readonly string[]): Flags | undefined {
  const values = Object.fromEntries(
    TAKES_A_VALUE.map((flag) => [flag, [] as string[]])
  ) as Flags['values']
  const given = new Set<string>()
  for (let i = 0; i < args.length; i++) {
    if (!allowed.includes(args[i])) return undefined
    given.add(args[i])
    const flag = TAKES_A_VALUE.find((f) => f === args[i])
    if (!flag) continue
    const value = args[++i]
    if (!value) return undefined
    values[flag].push(value)
  }
  return { given, values }
}

function recipientsIn({ values }: Flags): Parsed<Recipients> {
  const seen = new Set<string>()
  const all: Recipients = { to: [], cc: [], bcc: [] }
  for (const field of ['to', 'cc', 'bcc'] as const)
    for (const typed of values[`--${field}`].flatMap((list) => list.split(','))) {
      const address = realAddress(typed.trim())
      if (!address)
        return fail(
          `koloft: "${asSeenOnOneLine(typed)}" is not a mail address. Write only the address, like dana@acme.com, without a name.`
        )
      if (seen.has(address)) continue
      seen.add(address)
      all[field].push(address)
    }
  return { ok: true, value: all }
}

const TO_WHOM = ['--to', '--cc', '--bcc']

function letterOf(
  verb: 'send' | 'reply' | 'forward' | 'draft',
  args: readonly string[]
): Parsed<GmailCommand> {
  const usage = fail<GmailCommand>(USAGE[verb])
  const { before, after: words } = splitAtDashes([...args])
  const answers = verb === 'reply' || (verb === 'draft' && before.includes('--reply'))
  const [id, ...rest] = verb === 'reply' || verb === 'forward' ? before : ['', ...before]
  const flags = flagsOf(
    rest,
    answers
      ? ['--all', '--attach', ...(verb === 'draft' ? ['--reply'] : [])]
      : [...TO_WHOM, '--attach', ...(verb === 'forward' ? [] : ['--subject'])]
  )
  if (!flags || (!words && verb !== 'forward')) return usage
  const made = (letter: LetterKind): Parsed<GmailCommand> => ({
    ok: true,
    value: {
      does: 'write',
      asDraft: verb === 'draft',
      letter,
      attach: flags.values['--attach'],
      words
    }
  })
  if (answers) {
    const answered = verb === 'draft' ? flags.values['--reply'] : [id]
    return answered.length === 1 && isId(answered[0])
      ? made({ kind: 'reply', id: answered[0], all: flags.given.has('--all') })
      : usage
  }
  const people = recipientsIn(flags)
  if (!people.ok) return people
  if (people.value.to.length === 0) return usage
  if (verb === 'forward') return isId(id) ? made({ kind: 'forward', id, ...people.value }) : usage
  const [typed, ...more] = flags.values['--subject']
  const subject = asSeenOnOneLine(typed ?? '')
  return subject && more.length === 0 ? made({ kind: 'new', subject, ...people.value }) : usage
}

function tidyOf(how: Tidy, args: readonly string[]): Parsed<GmailCommand> {
  const named = how === 'label' || how === 'unlabel'
  const label = named ? (args[0] ?? '') : ''
  const ids = [...new Set(named ? args.slice(1) : args)]
  if (ids.length === 0 || !ids.every(isId) || (named && !label.trim()))
    return fail(`koloft: usage: koloft gmail ${how} ${named ? '"<label>" ' : ''}<id>...`)
  if (ids.length > TIDIED_AT_ONCE)
    return fail(
      `koloft: that is ${ids.length} mails, and one request takes at most ${TIDIED_AT_ONCE}.`
    )
  return { ok: true, value: { does: 'tidy', how, label: label.trim(), ids } }
}

export function parseGmailCommand([does, ...rest]: readonly string[]): Parsed<GmailCommand> {
  if (does === 'search') return searchOf(rest)
  if (does === 'read') return readOf(rest)
  if (does === 'save') return saveOf(rest)
  if (does === 'send' || does === 'reply' || does === 'forward' || does === 'draft')
    return letterOf(does, rest)
  if (does === 'send-draft')
    return isId(rest[0]) && rest.length === 1
      ? { ok: true, value: { does, id: rest[0] } }
      : fail(USAGE[does])
  const how = TIDIES.find((t) => t === does)
  if (how) return tidyOf(how, rest)
  return fail(`koloft: koloft gmail has no "${does}". Run "koloft gmail help" to see what it has.`)
}
