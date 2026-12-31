export type FakeFolder = 'mail' | 'inbox' | 'sent' | 'drafts' | 'spam' | 'trash'

export interface FakePart {
  type: string
  text?: string | Buffer
  asItTravels?: Buffer
  encoding?: '7bit' | '8bit' | 'base64' | 'quoted-printable'
  charset?: string | null
  flowed?: boolean
  disposition?: 'attachment' | 'inline'
  filename?: string
  parts?: FakePart[]
}

export interface FakeMail {
  id: string
  thread?: string
  folder?: FakeFolder
  from?: string
  replyTo?: string
  to?: string
  cc?: string
  bcc?: string
  subject?: string
  date?: string
  messageId?: string
  inReplyTo?: string
  references?: string
  labels?: string[]
  read?: boolean
  body?: FakePart
}

export interface WrittenMail {
  structure: string
  sections: Map<string, Buffer>
  whole: Buffer
}

export interface MailAsRead {
  header(name: string): string | undefined
  headerNames: string[]
  text: string
  files: { name: string; type: string; bytes: Buffer }[]
}

type Headers = [name: string, value: string][]

interface PartAsRead {
  headers: Headers
  type: string
  typeParams: Record<string, string>
  disposition: string | undefined
  filename: string | undefined
  encoding: string
  raw: Buffer
  parts: PartAsRead[]
}

const CRLF = '\r\n'
const BASE64_LINE = 76
const DEFAULT_DATE = '2026-12-01T10:00:00Z'

export const isAscii = (s: string): boolean => /^[\x20-\x7e]*$/.test(s)

const encodedWord = (s: string): string =>
  isAscii(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`

export const inQuotes = (s: string): string => `"${s.replace(/(["\\])/g, '\\$1')}"`

const quoted = (s: string | undefined): string =>
  s === undefined ? 'NIL' : inQuotes(encodedWord(s))

interface Person {
  name: string | undefined
  address: string
}

const peopleIn = (list: string | undefined): Person[] =>
  (list?.match(/(?:"(?:[^"\\]|\\.)*"|[^,"])+/g) ?? []).map((one) => {
    const [, named, address] = /^\s*(?:(.*?)\s*<([^<>]*)>|\S+)\s*$/s.exec(one) ?? []
    const name = named?.replace(/^"(.*)"$/s, '$1').replace(/\\(.)/g, '$1')
    return { name: name || undefined, address: address ?? one.trim() }
  })

const addresses = (list: string | undefined): string => {
  const each = peopleIn(list).map(({ name, address }) => {
    const at = address.lastIndexOf('@')
    return `(${quoted(name)} NIL ${quoted(address.slice(0, at))} ${quoted(address.slice(at + 1))})`
  })
  return each.length ? `(${each.join('')})` : 'NIL'
}

const peopleHeader = (list: string | undefined): string | undefined =>
  list === undefined || isAscii(list)
    ? list
    : peopleIn(list)
        .map(({ name, address }) => (name ? `${encodedWord(name)} <${address}>` : address))
        .join(', ')

const messageIdOf = (m: FakeMail): string => m.messageId ?? `<${m.id}@mail.example.com>`
export const arrivedAt = (m: FakeMail): number => Date.parse(m.date ?? DEFAULT_DATE)
const sentAt = (m: FakeMail): string => new Date(arrivedAt(m)).toUTCString()

export const envelopeOf = (m: FakeMail): string =>
  `(${[
    quoted(sentAt(m)),
    quoted(m.subject),
    addresses(m.from),
    addresses(m.from),
    addresses(m.replyTo ?? m.from),
    addresses(m.to),
    addresses(m.cc),
    addresses(m.bcc),
    quoted(m.inReplyTo),
    quoted(messageIdOf(m))
  ].join(' ')})`

export function internalDate(m: FakeMail): string {
  const [, day, month, year, time] = /, (\d+) (\w+) (\d+) ([\d:]+)/.exec(sentAt(m))!
  return `"${day}-${month}-${year} ${time} +0000"`
}

const quotedPrintable = (bytes: Buffer): string =>
  [...bytes]
    .map((b) =>
      (b >= 32 && b < 127 && b !== 61) || b === 10 || b === 13
        ? String.fromCharCode(b)
        : `=${b.toString(16).toUpperCase().padStart(2, '0')}`
    )
    .join('')

const inLines = (base64: string): string =>
  (base64.match(new RegExp(`.{1,${BASE64_LINE}}`, 'g')) ?? []).join(CRLF)

function onTheWire({ text = '', encoding = '7bit', asItTravels }: FakePart): Buffer {
  if (asItTravels) return asItTravels
  const bytes = Buffer.from(text as string)
  if (encoding === 'base64') return Buffer.from(inLines(bytes.toString('base64')))
  if (encoding === 'quoted-printable') return Buffer.from(quotedPrintable(bytes))
  return bytes
}

const params = (all: Record<string, string | undefined>): string => {
  const set = Object.entries(all).filter(([, v]) => v !== undefined)
  return set.length ? `(${set.map(([k, v]) => `"${k}" ${quoted(v)}`).join(' ')})` : 'NIL'
}

const headerLines = (all: Record<string, string | undefined>): Buffer =>
  Buffer.from(
    Object.entries(all)
      .flatMap(([k, v]) => (v ? [`${k}: ${v}${CRLF}`] : []))
      .join('') + CRLF
  )

const linesIn = (bytes: Buffer): number => bytes.toString('latin1').split('\n').length

function leafStructure(leaf: {
  type: string
  params: Record<string, string | undefined>
  encoding: string
  content: Buffer
  disposition?: string
  filename?: string
}): string {
  const [kind, sub] = leaf.type.toUpperCase().split('/')
  const lines = linesIn(leaf.content)
  const size = leaf.content.length
  return `(${[
    `"${kind}" "${sub}"`,
    params(leaf.params),
    'NIL NIL',
    `"${leaf.encoding.toUpperCase()}"`,
    size,
    ...(kind === 'TEXT' ? [lines] : []),
    ...(leaf.type.toLowerCase() === 'message/rfc822'
      ? [
          '(NIL NIL NIL NIL NIL NIL NIL NIL NIL NIL)',
          `("TEXT" "PLAIN" NIL NIL NIL "7BIT" ${size} ${lines})`,
          lines
        ]
      : []),
    'NIL',
    leaf.disposition
      ? `("${leaf.disposition.toUpperCase()}" ${params({ FILENAME: leaf.filename })})`
      : 'NIL',
    'NIL'
  ].join(' ')})`
}

interface LaidOut {
  structure: string
  mime: Record<string, string | undefined>
  content: Buffer
}

const multipartStructure = (inside: string[], sub: string, boundary: string): string =>
  `(${inside.join('')} "${sub}" ("BOUNDARY" "${boundary}") NIL NIL)`

function layOut(part: FakePart, at: string, sections: Map<string, Buffer>): LaidOut {
  const [kind, sub] = part.type.toUpperCase().split('/')
  if (part.parts) {
    const boundary = `b${at}`
    const inside = part.parts.map((p, i) => layOut(p, at ? `${at}.${i + 1}` : `${i + 1}`, sections))
    return {
      structure: multipartStructure(
        inside.map((p) => p.structure),
        sub,
        boundary
      ),
      mime: { 'Content-Type': `${part.type}; boundary="${boundary}"` },
      content: Buffer.concat([
        ...inside.flatMap((p) => [
          Buffer.from(`--${boundary}${CRLF}`),
          headerLines(p.mime),
          p.content,
          Buffer.from(CRLF)
        ]),
        Buffer.from(`--${boundary}--${CRLF}`)
      ])
    }
  }
  const content = onTheWire(part)
  const { filename } = part
  const disposition = part.disposition ?? (filename === undefined ? undefined : 'attachment')
  const { charset: named = 'UTF-8' } = part
  const charset = kind === 'TEXT' && named !== null ? named : undefined
  const format = part.flowed ? 'flowed' : undefined
  const encoding = part.encoding ?? '7bit'
  const mime = {
    'Content-Type': `${part.type}${charset ? `; charset="${charset}"` : ''}${format ? `; format=${format}` : ''}`,
    'Content-Transfer-Encoding': encoding,
    'Content-Disposition':
      disposition &&
      `${disposition}${filename === undefined ? '' : `; filename=${quoted(filename)}`}`
  }
  sections.set(at || '1', content)
  if (at) sections.set(`${at}.MIME`, headerLines(mime))
  return {
    structure: leafStructure({
      type: part.type,
      params: { CHARSET: charset, FORMAT: format, NAME: filename },
      encoding,
      content,
      disposition,
      filename
    }),
    mime,
    content
  }
}

function withWholeMail(
  sections: Map<string, Buffer>,
  structure: string,
  header: Buffer,
  content: Buffer
): WrittenMail {
  const whole = Buffer.concat([header, content])
  sections.set('HEADER', header)
  sections.set('TEXT', content)
  sections.set('', whole)
  return { structure, sections, whole }
}

export function written(mail: FakeMail): WrittenMail {
  const sections = new Map<string, Buffer>()
  const { structure, mime, content } = layOut(
    mail.body ?? { type: 'text/plain', text: 'Hello.' },
    '',
    sections
  )
  const header = headerLines({
    From: peopleHeader(mail.from),
    'Reply-To': peopleHeader(mail.replyTo),
    To: peopleHeader(mail.to),
    Cc: peopleHeader(mail.cc),
    Bcc: peopleHeader(mail.bcc),
    Subject: encodedWord(mail.subject ?? ''),
    Date: sentAt(mail),
    'Message-ID': messageIdOf(mail),
    'In-Reply-To': mail.inReplyTo,
    References: mail.references,
    'MIME-Version': '1.0',
    ...mime
  })
  return withWholeMail(sections, structure, header, content)
}

const fromQuotedPrintable = (bytes: Buffer): Buffer =>
  Buffer.from(
    bytes
      .toString('latin1')
      .replace(/=[ \t]*\r?\n/g, '')
      .replace(/=([0-9A-F]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))),
    'latin1'
  )

function unpacked(raw: Buffer, encoding: string): Buffer {
  if (encoding === 'base64') return Buffer.from(raw.toString('latin1'), 'base64')
  if (encoding === 'quoted-printable') return fromQuotedPrintable(raw)
  return raw
}

const withoutEncodedWords = (value: string): string =>
  value
    .replace(/(\?=)\s+(=\?)/g, '$1$2')
    .replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (_, charset: string, how: string, text: string) =>
      new TextDecoder(charset).decode(
        how.toUpperCase() === 'B'
          ? Buffer.from(text, 'base64')
          : fromQuotedPrintable(Buffer.from(text.replace(/_/g, ' ')))
      )
    )

function headersIn(block: string): Headers {
  return block
    .replace(/\r\n(?=[ \t])/g, '')
    .split(CRLF)
    .filter(Boolean)
    .map((line) => {
      const colon = line.indexOf(':')
      return [line.slice(0, colon), line.slice(colon + 1).trim()]
    })
}

const valueOf = (headers: Headers, name: string): string | undefined =>
  headers.find(([n]) => n.toLowerCase() === name.toLowerCase())?.[1]

function withParams(value: string): { value: string; params: Record<string, string> } {
  const [first, ...rest] = value.match(/(?:"(?:[^"\\]|\\.)*"|[^;"])+/g) ?? ['']
  const pieces: Record<string, { at: number; text: string; encoded: boolean }[]> = {}
  for (const one of rest) {
    const [, name, n, star, text] =
      /^\s*([^=*\s]+)(?:\*(\d+))?(\*)?\s*=\s*(.*?)\s*$/s.exec(one) ?? []
    if (!name) continue
    ;(pieces[name.toLowerCase()] ??= []).push({
      at: Number(n ?? 0),
      text: text.replace(/^"(.*)"$/s, '$1').replace(/\\(.)/g, '$1'),
      encoded: !!star
    })
  }
  const named = Object.entries(pieces).map(([name, all]) => {
    const inOrder = all.sort((a, b) => a.at - b.at)
    const percentEncoded = inOrder[0].encoded
    const joined = inOrder.map((p) => p.text).join('')
    return [
      name,
      percentEncoded
        ? decodeURIComponent(joined.replace(/^[^']*'[^']*'/, ''))
        : withoutEncodedWords(joined)
    ]
  })
  return { value: first.trim().toLowerCase(), params: Object.fromEntries(named) }
}

function partIn(bytes: Buffer): PartAsRead {
  const startsWithTheBody = bytes.subarray(0, 2).toString() === CRLF
  const gap = startsWithTheBody ? 0 : bytes.indexOf(CRLF + CRLF)
  const headerEnd = gap < 0 ? bytes.length : gap
  const headers = headersIn(bytes.subarray(0, headerEnd).toString())
  const raw = bytes.subarray(headerEnd + (startsWithTheBody ? 2 : 4))
  const type = withParams(valueOf(headers, 'Content-Type') ?? 'text/plain')
  const disposition = withParams(valueOf(headers, 'Content-Disposition') ?? '')
  return {
    headers,
    type: type.value,
    typeParams: type.params,
    disposition: disposition.value || undefined,
    filename: disposition.params.filename ?? type.params.name,
    encoding: (valueOf(headers, 'Content-Transfer-Encoding') ?? '7bit').toLowerCase(),
    raw,
    parts: type.value.startsWith('multipart/') ? partsBetween(raw, type.params.boundary) : []
  }
}

function partsBetween(raw: Buffer, boundary: string): PartAsRead[] {
  const mark = Buffer.from(`--${boundary}`)
  const isAMark = (at: number): boolean =>
    (at === 0 || raw.subarray(at - 2, at).toString() === CRLF) &&
    /^(--)?[ \t]*(\r\n|$)/.test(raw.subarray(at + mark.length, at + mark.length + 80).toString())
  const marks: number[] = []
  for (let at = raw.indexOf(mark); at >= 0; at = raw.indexOf(mark, at + mark.length))
    if (isAMark(at)) marks.push(at)
  return marks
    .slice(0, -1)
    .map((from, i) => partIn(raw.subarray(raw.indexOf(CRLF, from) + 2, marks[i + 1] - 2)))
}

const isText = (p: PartAsRead): boolean =>
  p.type === 'text/plain' && p.disposition !== 'attachment' && p.filename === undefined

const SOFT_BREAK_NOT_THE_SIGNATURE_MARK = /(?<!(?:^|\n)--) \n/g
function textIn(p: PartAsRead): string {
  const text = new TextDecoder(p.typeParams.charset ?? 'utf-8')
    .decode(unpacked(p.raw, p.encoding))
    .replace(/\r\n/g, '\n')
  if (p.typeParams.format?.toLowerCase() !== 'flowed') return text
  const deletesTheSpace = p.typeParams.delsp?.toLowerCase() === 'yes'
  return text
    .replace(/^ /gm, '')
    .replace(SOFT_BREAK_NOT_THE_SIGNATURE_MARK, deletesTheSpace ? '' : ' ')
}

const leavesOf = (p: PartAsRead): PartAsRead[] => (p.parts.length ? p.parts.flatMap(leavesOf) : [p])

export function mailIn(bytes: Buffer): MailAsRead {
  const root = partIn(bytes)
  const leaves = leavesOf(root)
  return {
    header(name) {
      const value = valueOf(root.headers, name)
      return value === undefined ? undefined : withoutEncodedWords(value)
    },
    headerNames: root.headers.map(([name]) => name),
    text: leaves.filter(isText).map(textIn).join('\n'),
    files: leaves
      .filter((p) => !isText(p))
      .map((p) => ({ name: p.filename ?? '', type: p.type, bytes: unpacked(p.raw, p.encoding) }))
  }
}

function readInto(p: PartAsRead, at: string, sections: Map<string, Buffer>): string {
  if (p.parts.length)
    return multipartStructure(
      p.parts.map((child, i) => readInto(child, at ? `${at}.${i + 1}` : `${i + 1}`, sections)),
      p.type.split('/')[1].toUpperCase(),
      p.typeParams.boundary
    )
  sections.set(at || '1', p.raw)
  if (at) sections.set(`${at}.MIME`, headerLines(Object.fromEntries(p.headers)))
  const { charset, format } = p.typeParams
  return leafStructure({
    type: p.type,
    params: { CHARSET: charset, FORMAT: format, NAME: p.filename },
    encoding: p.encoding,
    content: p.raw,
    disposition: p.disposition,
    filename: p.filename
  })
}

const asFakePart = (p: PartAsRead): FakePart => ({
  type: p.type,
  ...(p.type.startsWith('text/') && { text: textIn(p) }),
  ...(p.filename !== undefined && { filename: p.filename }),
  ...(p.disposition && { disposition: p.disposition as FakePart['disposition'] }),
  ...(p.parts.length && { parts: p.parts.map(asFakePart) })
})

export function writtenAlready(
  bytes: Buffer,
  id: string
): { mail: FakeMail; written: WrittenMail } {
  const root = partIn(bytes)
  const { header } = mailIn(bytes)
  const sections = new Map<string, Buffer>()
  const structure = readInto(root, '', sections)
  const headerSize = bytes.length - root.raw.length
  return {
    mail: {
      id,
      from: header('From'),
      replyTo: header('Reply-To'),
      to: header('To'),
      cc: header('Cc'),
      bcc: header('Bcc'),
      subject: header('Subject'),
      date: header('Date') ?? new Date().toISOString(),
      messageId: header('Message-ID'),
      inReplyTo: header('In-Reply-To'),
      references: header('References'),
      body: asFakePart(root)
    },
    written: withWholeMail(
      sections,
      structure,
      bytes.subarray(0, headerSize),
      bytes.subarray(headerSize)
    )
  }
}

export function onlyTheseHeaders(header: Buffer, names: string[]): Buffer {
  const wanted = new Set(names.map((n) => n.toUpperCase()))
  const lines = header.toString('latin1').match(/[^\r\n]+\r\n(?:[ \t][^\r\n]*\r\n)*/g) ?? []
  return Buffer.from(
    lines.filter((l) => wanted.has(l.slice(0, l.indexOf(':')).toUpperCase())).join('') + CRLF,
    'latin1'
  )
}

export function withoutHeader(bytes: Buffer, name: string): Buffer {
  const headerEnd = bytes.indexOf(CRLF + CRLF) + 2
  const header = bytes.subarray(0, headerEnd).toString('latin1')
  const kept = header.replace(
    new RegExp(`^${name}:[^\\r\\n]*\\r\\n(?:[ \\t][^\\r\\n]*\\r\\n)*`, 'gim'),
    ''
  )
  return Buffer.concat([Buffer.from(kept, 'latin1'), bytes.subarray(headerEnd)])
}

export const hasAttachment = (p: FakePart | undefined): boolean =>
  !!p && (p.disposition === 'attachment' || !!p.filename || (p.parts ?? []).some(hasAttachment))

export const wordsIn = (p: FakePart | undefined): string =>
  p ? `${p.type.startsWith('text/') ? p.text : ''} ${(p.parts ?? []).map(wordsIn).join(' ')}` : ''
