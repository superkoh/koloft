import type { FetchMessageObject, MessageAddressObject, MessageStructureObject } from 'imapflow'

type Part = MessageStructureObject

export interface MailParts {
  texts: Part[]
  attachments: Part[]
}

const NOTHING: MailParts = { texts: [], attachments: [] }

const fileNameIn = (part: Part): string | undefined =>
  part.dispositionParameters?.filename || part.parameters?.name

const isBody = (part: Part): boolean =>
  (part.type === 'text/plain' || part.type === 'text/html') &&
  part.disposition !== 'attachment' &&
  !fileNameIn(part)

function together(all: MailParts[]): MailParts {
  return {
    texts: all.flatMap((p) => p.texts),
    attachments: all.flatMap((p) => p.attachments)
  }
}

export function partsOf(node: Part | undefined): MailParts {
  if (!node) return NOTHING
  if (!node.type.startsWith('multipart/'))
    return isBody(node) ? { texts: [node], attachments: [] } : { texts: [], attachments: [node] }
  const inside = (node.childNodes ?? []).map(partsOf)
  if (node.type !== 'multipart/alternative') return together(inside)
  const asPeopleSeeIt = inside.findLast((p) => p.texts.some((t) => t.type === 'text/html'))
  const shown = asPeopleSeeIt ?? inside.findLast((p) => p.texts.length > 0)
  return { texts: shown?.texts ?? [], attachments: together(inside).attachments }
}

const NOT_FOR_READING =
  /(?!\t|\n)\p{Cc}|[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]|[\u{e0000}-\u{e007f}]/gu

const withoutTraps = (text: string): string =>
  text.replace(/\r\n?/g, '\n').replace(NOT_FOR_READING, '')

const readable = (text: string): string =>
  withoutTraps(text)
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

const oneLine = (text: string): string => readable(text).replace(/\s+/g, ' ')

const SKIPPED = new Set(['script', 'style', 'title', 'template', 'noscript'])
const STARTS_A_LINE = new Set(
  'address article aside blockquote center dd div dl dt fieldset figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section table tr ul'.split(
    ' '
  )
)
const HAS_ROOM_AROUND = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'blockquote'])

function withoutComments(css: string): string {
  return css
    .split('/*')
    .map((piece, i) => {
      if (i === 0) return piece
      const end = piece.indexOf('*/')
      return end < 0 ? '' : piece.slice(end + 2)
    })
    .join('')
}

const IMPORTANT = '!important'

function rulesIn(style: string): Map<string, string> {
  const written = withoutComments(style.toLowerCase())
    .split(';')
    .map((rule) => {
      const colon = rule.indexOf(':')
      return { name: rule.slice(0, colon).trim(), value: rule.slice(colon + 1).trim() }
    })
  const isImportant = ({ value }: { value: string }): boolean => value.endsWith(IMPORTANT)
  const lastWins = [...written.filter((r) => !isImportant(r)), ...written.filter(isImportant)]
  const rules = new Map<string, string>()
  for (const { name, value } of lastWins) {
    rules.delete(name)
    rules.set(name, value.replace(IMPORTANT, '').trim())
  }
  return rules
}

const isNothing = (value: string | undefined): boolean => parseFloat(value ?? '') === 0

function hides(rules: Map<string, string>): boolean {
  const clips = [rules.get('overflow'), rules.get('overflow-y')].some((v) => v?.includes('hidden'))
  return (
    !!rules.get('display')?.startsWith('none') ||
    !!rules.get('visibility')?.startsWith('hidden') ||
    isNothing(rules.get('opacity')) ||
    (clips && (isNothing(rules.get('height')) || isNothing(rules.get('max-height'))))
  )
}

const GOES_BY_THE_PARENT = /^(inherit|larger|smaller|[\d.]+(em|%))/

function fontIsZero(rules: Map<string, string>, inherited: boolean): boolean {
  const makesZero = (size: string): boolean =>
    isNothing(size) || (inherited && GOES_BY_THE_PARENT.test(size))
  let zero = inherited
  for (const [name, value] of rules) {
    if (name === 'font-size') zero = makesZero(value)
    else if (name === 'font') zero = value.split(/\s+/).some(makesZero)
  }
  return zero
}

interface OpenTag {
  skipped: boolean
  hidden: boolean
  zeroFont: boolean
}

export interface TextFromHtml {
  text: string
  hidSome: boolean
  cut: boolean
}

const PARSED_AT_ONCE_CHARS = 64 * 1024
const DEEPER_THAN_ANY_REAL_MAIL = 1000

// ADR-0070
export async function textFromHtml(html: string): Promise<TextFromHtml> {
  const { Parser } = await import('htmlparser2')
  const out: string[] = []
  let end = '\n\n'
  let hidSome = false
  let link: { href: string; words: string; depth: number } | undefined
  const open: OpenTag[] = [{ skipped: false, hidden: false, zeroFont: false }]
  const now = (): OpenTag => open[open.length - 1]
  const put = (text: string): void => {
    if (!text) return
    out.push(text)
    end = (end + text).slice(-2)
    if (link) link.words += text
  }
  const breakLine = (roomAround: boolean): void => {
    if (!end.endsWith('\n')) put('\n')
    if (roomAround && end !== '\n\n') put('\n')
  }
  const add = (text: string): void => {
    const { skipped, hidden, zeroFont } = now()
    if (skipped) return
    if (hidden || zeroFont) {
      hidSome ||= /[\p{L}\p{N}]/u.test(text)
      return
    }
    const flat = text.replace(/[\s\u00a0]+/g, ' ')
    put(/\s$/.test(end) ? flat.trimStart() : flat)
  }
  const parser = new Parser({
    onopentag(name, at) {
      if (STARTS_A_LINE.has(name)) breakLine(HAS_ROOM_AROUND.has(name))
      const rules = rulesIn(at.style ?? '')
      open.push({
        skipped: now().skipped || SKIPPED.has(name),
        hidden: now().hidden || 'hidden' in at || hides(rules),
        zeroFont: fontIsZero(rules, now().zeroFont)
      })
      if (name === 'a' && !link && /^\s*(https?|mailto):/i.test(at.href ?? ''))
        link = { href: at.href.trim(), words: '', depth: open.length }
      if (name === 'br') put('\n')
      else if (name === 'li') add('- ')
      else if (name === 'img' && at.alt) add(` ${at.alt} `)
    },
    ontext: add,
    onclosetag(name) {
      if (link?.depth === open.length) {
        const { href, words } = link
        const shown = words.trim()
        link = undefined
        if (shown && shown !== href && `mailto:${shown}` !== href) add(` (${href})`)
      }
      open.pop()
      if (name === 'td' || name === 'th') add(' ')
      if (STARTS_A_LINE.has(name)) breakLine(HAS_ROOM_AROUND.has(name))
    }
  })
  let at = 0
  while (at < html.length && open.length < DEEPER_THAN_ANY_REAL_MAIL) {
    parser.write(html.slice(at, at + PARSED_AT_ONCE_CHARS))
    at += PARSED_AT_ONCE_CHARS
    await new Promise((next) => setImmediate(next))
  }
  if (at >= html.length) parser.end()
  return { text: out.join(''), hidSome, cut: at < html.length }
}

const who = ({ name, address }: MessageAddressObject): string =>
  oneLine(name && name !== address ? `${name} <${address ?? ''}>` : (address ?? ''))

const people = (all: MessageAddressObject[] | undefined): string => (all ?? []).map(who).join(', ')

const whenOf = (mail: FetchMessageObject): string => {
  const at = new Date(mail.internalDate ?? mail.envelope?.date ?? NaN)
  return Number.isNaN(at.getTime())
    ? 'no date'
    : at.toLocaleString('sv-SE', { dateStyle: 'short', timeStyle: 'short' })
}

const labelsOf = (mail: FetchMessageObject): string =>
  [...(mail.labels ?? [])].map((l) => oneLine(l.replace(/^\\/, ''))).join(', ')

const SENDER_SHOWN_IN_A_LIST = 80
const SUBJECT_SHOWN_IN_A_LIST = 120
const LABELS_SHOWN_IN_A_LIST = 80

export function listLine(mail: FetchMessageObject): string {
  const { attachments } = partsOf(mail.bodyStructure)
  const labels = labelsOf(mail).slice(0, LABELS_SHOWN_IN_A_LIST)
  return [
    mail.emailId,
    whenOf(mail),
    people(mail.envelope?.from?.slice(0, 1)).slice(0, SENDER_SHOWN_IN_A_LIST),
    oneLine(mail.envelope?.subject ?? '').slice(0, SUBJECT_SHOWN_IN_A_LIST) || '(no subject)',
    ...(mail.flags?.has('\\Seen') ? [] : ['unread']),
    ...(labels ? [`labels: ${labels}`] : []),
    ...(attachments.length ? [`attachments: ${attachments.length}`] : [])
  ].join(' | ')
}

const KB = 1024
const MB = 1024 * KB

export const roughSize = (bytes: number): string =>
  bytes >= MB ? `${(bytes / MB).toFixed(1)} MB` : `${Math.ceil(bytes / KB)} KB`

export function attachmentName(part: Part): string {
  const named = fileNameIn(part)
  if (named) return named
  return part.type === 'message/rfc822'
    ? `${part.envelope?.subject || 'mail'}.eml`
    : `attachment.${part.type.split('/')[1] || 'bin'}`
}

const attachmentLine = (part: Part, i: number): string => {
  const sent = part.size ?? 0
  const real = part.encoding === 'base64' ? sent * 0.75 : sent
  return `  ${i + 1}. ${oneLine(attachmentName(part))} (${part.type}, about ${roughSize(real)})`
}

export function mailText(mail: FetchMessageObject, body: string, putAwayIn?: string): string {
  const { from, to, cc, replyTo, subject } = mail.envelope ?? {}
  const { attachments } = partsOf(mail.bodyStructure)
  const labels = labelsOf(mail)
  const answersGoElsewhere = people(replyTo) !== people(from)
  return [
    `Id: ${mail.emailId}`,
    `Date: ${whenOf(mail)}`,
    `From: ${people(from)}`,
    ...(replyTo?.length && answersGoElsewhere ? [`Reply-To: ${people(replyTo)}`] : []),
    `To: ${people(to)}`,
    ...(cc?.length ? [`Cc: ${people(cc)}`] : []),
    `Subject: ${oneLine(subject ?? '') || '(no subject)'}`,
    ...(labels ? [`Labels: ${labels}`] : []),
    ...(putAwayIn ? [`In: ${putAwayIn}`] : []),
    `Read: ${mail.flags?.has('\\Seen') ? 'yes' : 'no'}`,
    ...(attachments.length ? ['Attachments:', ...attachments.map(attachmentLine)] : []),
    '',
    readable(body) || '(This mail has no text.)'
  ].join('\n')
}
