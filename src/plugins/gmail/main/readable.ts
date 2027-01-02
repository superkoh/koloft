import type { FetchMessageObject, MessageAddressObject, MessageStructureObject } from 'imapflow'
import { oneLine, readable } from './seen'

type Part = MessageStructureObject

export interface MailParts {
  texts: Part[]
  otherVersions: Part[]
  attachments: Part[]
}

const NOTHING: MailParts = { texts: [], otherVersions: [], attachments: [] }

const fileNameIn = (part: Part): string | undefined =>
  part.dispositionParameters?.filename || part.parameters?.name

const isBody = (part: Part, isOneVersion: boolean): boolean =>
  (part.type === 'text/plain' || part.type === 'text/html') &&
  part.disposition !== 'attachment' &&
  (isOneVersion || !fileNameIn(part))

function together(all: MailParts[]): MailParts {
  return {
    texts: all.flatMap((p) => p.texts),
    otherVersions: all.flatMap((p) => p.otherVersions),
    attachments: all.flatMap((p) => p.attachments)
  }
}

export function partsOf(node: Part | undefined, isOneVersion = false): MailParts {
  if (!node) return NOTHING
  if (!node.type.startsWith('multipart/'))
    return isBody(node, isOneVersion)
      ? { ...NOTHING, texts: [node] }
      : { ...NOTHING, attachments: [node] }
  const holdsVersions = node.type === 'multipart/alternative'
  const inside = (node.childNodes ?? []).map((n, i) =>
    partsOf(n, holdsVersions || (isOneVersion && i === 0))
  )
  if (!holdsVersions) return together(inside)
  const asPeopleSeeIt = inside.findLast((p) => p.texts.some((t) => t.type === 'text/html'))
  const shown = asPeopleSeeIt ?? inside.findLast((p) => p.texts.length > 0)
  const { texts, otherVersions, attachments } = together(inside)
  const shownTexts = shown?.texts ?? []
  return {
    texts: shownTexts,
    otherVersions: [...otherVersions, ...texts.filter((t) => !shownTexts.includes(t))],
    attachments
  }
}

const SKIPPED = new Set(['script', 'style', 'title', 'template', 'noscript'])
const TOLD_IN_WORDS = new Set(
  'html head body meta title style script template noscript div p br span b strong i em u a img ul ol li blockquote table caption colgroup col thead tbody tfoot tr td th h1 h2 h3 h4 h5 h6 hr pre code font center small big sub sup address cite wbr tt label section article header footer dl dt dd o:p'.split(
    ' '
  )
)
const SAYS_NOTHING_IN_A_COMMENT = /^[\w\s-]*$/
const STYLE_CHANGES_WHAT_IS_READ = new RegExp(
  [
    /url\(|image-set|\\|override|line-through|reverse|counter-/,
    /(?<!text-)\btransform\s*:|(?<![\w-])(-webkit-)?(rotate|scale|order)\s*:/,
    /position\s*:\s*(absolute|fixed|relative)/,
    /list-style[^;]*["']/
  ]
    .map((r) => r.source)
    .join('|'),
  'i'
)

const isToldInWords = (name: string, at: Record<string, string>): boolean =>
  TOLD_IN_WORDS.has(name) &&
  !['background', 'srcset', 'reversed', 'value'].some((name) => name in at) &&
  /^1?$/.test((at.start ?? '').trim()) &&
  /^(content-type)?$/i.test(at['http-equiv'] ?? '') &&
  !/^\s*data:/i.test(at.src ?? '') &&
  !STYLE_CHANGES_WHAT_IS_READ.test(withoutComments(at.style ?? ''))

const STARTS_A_LINE = new Set(
  'address article aside blockquote center dd div dl dt fieldset figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section table tr ul'.split(
    ' '
  )
)
const HAS_ROOM_AROUND = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'blockquote'])

const withoutComments = (css: string): string => css.replace(/\/\*[^]*?(\*\/|$)/g, ' ')

type Rule = [name: string, value: string]

const rulesIn = (style: string): Rule[] =>
  withoutComments(style.toLowerCase())
    .split(';')
    .map((rule) => {
      const colon = rule.indexOf(':')
      return [rule.slice(0, colon).trim(), rule.slice(colon + 1).trim()]
    })

const isAnIndent = (rules: Rule[]): boolean =>
  rules.some(([name, value]) => name === 'border' && value.startsWith('none')) &&
  !rules.some(([name, value]) => name === 'border-left' && !value.startsWith('none'))

const isNothing = (value: string): boolean => parseFloat(value) === 0

function hides(rules: Rule[]): boolean {
  const some = (names: readonly string[], fits: (value: string) => boolean): boolean =>
    rules.some(([name, value]) => names.includes(name) && fits(value))
  return (
    some(['display'], (value) => value.startsWith('none')) ||
    some(['opacity'], isNothing) ||
    (some(['overflow', 'overflow-y'], (value) => value.includes('hidden')) &&
      some(['height', 'max-height'], isNothing))
  )
}

const CLASS_OR_ID = /^[.#]-?[a-z_][\w-]*$/i
const CLASS_ID_OR_TAG = /^([.#]-?[a-z_][\w-]*|(?!(from|to)$)[a-z]\w*)$/i
const SHOWS_OR_HIDES = /^(display|opacity|all)$|\\/
const UNSURE = /[^\S \t\n\f\r]|\\[{}]|[^\s;{}]\/\*|\([^(){}]*[{}]|[\s:,(]["'][^"'{}]*[{}]/
const HIDES = /^(display:none|opacity:0?\.?0+)\s*(!\s*important)?$/

class Stylesheets {
  private readonly hidden = new Set<string>()
  private readonly shown = new Set<string>()
  private mayShowAnything = false

  read(css: string, alwaysCounts: boolean): void {
    const open: string[] = []
    for (const piece of withoutComments(css).split(/(?<=[{}])/)) {
      const words = piece.slice(0, -1)
      if (piece.endsWith('{')) open.push(words.trim())
      if (!piece.endsWith('}')) continue
      const selectors = open.pop() ?? ''
      this.mayShowAnything ||= !selectors || open.at(-1)?.startsWith('@') === false
      this.add(selectors, words, alwaysCounts && !open.length)
    }
    this.mayShowAnything ||= open.length > 0 || UNSURE.test(css)
  }

  private add(selectors: string, words: string, alwaysCounts: boolean): void {
    const rules = rulesIn(words).filter(([name]) => SHOWS_OR_HIDES.test(name))
    const isHiding = rules.every((rule) => HIDES.test(rule.join(':')))
    if (isHiding && !(alwaysCounts && rules.length)) return
    const names = selectors.split(',').map((one) => one.trim())
    const plain = words.includes('!') ? CLASS_OR_ID : CLASS_ID_OR_TAG
    if (!names.every((name) => plain.test(name))) this.mayShowAnything ||= !isHiding
    else for (const name of names) (isHiding ? this.hidden : this.shown).add(name)
  }

  hide(at: Record<string, string>, inline: Rule[]): boolean {
    if (this.mayShowAnything || inline.some(([name]) => SHOWS_OR_HIDES.test(name))) return false
    const names = [`#${at.id ?? ''}`, ...(at.class ?? '').split(/[ \t\n\f\r]+/).map((c) => `.${c}`)]
    return names.some((n) => this.hidden.has(n)) && !names.some((n) => this.shown.has(n))
  }
}

const GOES_BY_THE_PARENT = /^(inherit|larger|smaller|[\d.]+(em|%))/

function lookOf(name: string, rules: Rule[], parent: Look): Look {
  const makesZero = (size: string): boolean =>
    isNothing(size) || (parent.zeroFont && GOES_BY_THE_PARENT.test(size))
  const valuesOf = (rule: string): string[] => rules.filter(([n]) => n === rule).map(([, v]) => v)
  const sizes = [...valuesOf('font-size'), ...valuesOf('font').flatMap((v) => v.split(/\s+/))]
  const visibility = valuesOf('visibility')
  const whiteSpace = valuesOf('white-space').at(-1)
  return {
    zeroFont: sizes.length ? sizes.some(makesZero) : parent.zeroFont,
    unseen:
      visibility.some((v) => /^(hidden|collapse)/.test(v)) ||
      (parent.unseen && !visibility.some((v) => v.startsWith('visible'))),
    keepsLines: whiteSpace ? whiteSpace.startsWith('pre') : name === 'pre' || parent.keepsLines
  }
}

interface Look {
  zeroFont: boolean
  unseen: boolean
  keepsLines: boolean
}

interface OpenTag extends Look {
  skipped: boolean
  hidden: boolean
}

export interface TextFromHtml {
  text: string
  hidSome: boolean
  cut: boolean
}

export const QUOTE_MARK = '>'
const PARSED_AT_ONCE_CHARS = 64 * 1024
const DEEPER_THAN_ANY_REAL_MAIL = 1000
const IS_FOLLOWED = /^\s*(https?|mailto):/i

// ADR-0070
export async function textFromHtml(
  html: string,
  everything = false,
  { quotes = true, addresses = true } = {}
): Promise<TextFromHtml> {
  const { Parser } = await import('htmlparser2')
  const out: string[] = []
  let end = '\n\n'
  let hidSome = false
  let link: { href: string; words: string; depth: number } | undefined
  const stylesheets = new Stylesheets()
  const lastStylesheetAt = html.toLowerCase().lastIndexOf('<style')
  let sheet = { css: '', counts: true }
  const open: OpenTag[] = [
    { skipped: false, hidden: false, zeroFont: false, unseen: false, keepsLines: false }
  ]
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
    const { skipped, hidden, zeroFont, unseen, keepsLines } = now()
    if (skipped) {
      sheet.css += text
      hidSome ||= everything && !!text.trim()
      return
    }
    if (hidden || zeroFont || unseen) {
      hidSome ||= everything ? !!text.trim() : /[\p{L}\p{N}]/u.test(text)
      return
    }
    if (keepsLines) return put(text)
    const flat = text.replace(/[\s\u00a0]+/g, ' ')
    put(/\s$/.test(end) ? flat.trimStart() : flat)
  }
  const parser = new Parser({
    onopentag(name, at) {
      if (STARTS_A_LINE.has(name)) breakLine(HAS_ROOM_AROUND.has(name))
      const rules = rulesIn(at.style ?? '')
      const isLeftOut = !quotes && name === 'blockquote' && !isAnIndent(rules)
      if (isLeftOut && !now().skipped) put(QUOTE_MARK)
      const isHiddenByClass = parser.startIndex > lastStylesheetAt && stylesheets.hide(at, rules)
      open.push({
        skipped: now().skipped || SKIPPED.has(name) || isLeftOut,
        hidden: now().hidden || 'hidden' in at || hides(rules) || isHiddenByClass,
        ...lookOf(name, rules, now())
      })
      sheet = { css: '', counts: /^(all|screen)?(text\/css)?$/i.test([at.media, at.type].join('')) }
      hidSome ||=
        everything && (!isToldInWords(name, at) || (name === 'a' && !!link && 'href' in at))
      if (
        name === 'a' &&
        addresses &&
        !link &&
        (everything ? /\S/ : IS_FOLLOWED).test(at.href ?? '')
      )
        link = { href: at.href.trim(), words: '', depth: open.length }
      if (name === 'br') put('\n')
      else if (name === 'li') add('- ')
      else if (name === 'img' && everything)
        add(` [picture ${[at.alt, at.src].filter(Boolean).join(' ')}] `)
      else if (name === 'img' && at.alt) add(` ${at.alt} `)
    },
    oncomment(comment) {
      hidSome ||= everything && !SAYS_NOTHING_IN_A_COMMENT.test(comment)
    },
    ontext: add,
    onclosetag(name) {
      if (link?.depth === open.length) {
        const { href, words } = link
        const shown = words.trim()
        link = undefined
        if (!shown) add(href)
        else if (shown !== href && `mailto:${shown}` !== href) add(` (${href})`)
      }
      open.pop()
      if (name === 'style') stylesheets.read(sheet.css, sheet.counts && !now().skipped)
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

export const whenOf = (mail: FetchMessageObject): string => {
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

const BYTES_IN_A_BASE64_CHARACTER = 0.75

export const sizeAsAFile = ({ size = 0, encoding }: Part): number =>
  encoding?.toLowerCase() === 'base64' ? size * BYTES_IN_A_BASE64_CHARACTER : size

const attachmentLine = (part: Part, i: number): string =>
  `  ${i + 1}. ${oneLine(attachmentName(part))} (${part.type}, about ${roughSize(sizeAsAFile(part))})`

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
