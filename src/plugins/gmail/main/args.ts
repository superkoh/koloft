import { fail, type Parsed } from '@core/command'

export const MAIL_FOLDERS = ['mail', 'spam', 'trash'] as const
export type MailFolder = (typeof MAIL_FOLDERS)[number]

export type GmailCommand =
  | { does: 'search'; words: string; folder: MailFolder }
  | { does: 'read'; id: string; conversation: boolean; part: number }
  | { does: 'save'; id: string; attachment: number }

const USAGE = {
  search: 'koloft: usage: koloft gmail search "<words>" [--in mail|spam|trash]',
  read: 'koloft: usage: koloft gmail read <id> [--conversation] [--part <n>]',
  save: 'koloft: usage: koloft gmail save <id> <n>'
}

const isId = (text: string | undefined): text is string => /^\d+$/.test(text ?? '')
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

export function parseGmailCommand([does, ...rest]: readonly string[]): Parsed<GmailCommand> {
  if (does === 'search') return searchOf(rest)
  if (does === 'read') return readOf(rest)
  if (does === 'save') return saveOf(rest)
  return fail(`koloft: koloft gmail has no "${does}". Run "koloft gmail help" to see what it has.`)
}
