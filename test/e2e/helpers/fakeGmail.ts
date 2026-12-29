import net, { type AddressInfo, type Socket } from 'net'
import type { GmailServers } from '../../../src/plugins/gmail/main/mailbox'

export type FakeFolder = 'mail' | 'inbox' | 'spam' | 'trash'

export interface FakePart {
  type: string
  text?: string | Buffer
  encoding?: '7bit' | 'base64' | 'quoted-printable'
  charset?: string | null
  flowed?: boolean
  disposition?: 'attachment' | 'inline'
  filename?: string
  parts?: FakePart[]
}

export interface FakeMail {
  id: string
  thread?: string
  folder?: Exclude<FakeFolder, 'inbox'>
  from?: string
  replyTo?: string
  to?: string
  cc?: string
  subject?: string
  date?: string
  labels?: string[]
  read?: boolean
  body?: FakePart
}

export interface FakeMailbox {
  key: string
  readMark(id: string): boolean
  commands: string[]
  bytesSent: number
  hide(folder: 'mail' | 'spam' | 'trash'): void
}

export interface FakeSignIn {
  server: 'imap' | 'smtp'
  address: string
  key: string
  let: 'in' | 'not in'
}

export interface FakeGmail {
  servers: GmailServers
  signIns: FakeSignIn[]
  most: { signedInAtOnce: number }
  addMailbox(address: string, key: string, mails?: FakeMail[]): FakeMailbox
  signInAnswer(imap: string | null, smtp?: string | null): void
  saysNothing(): void
  connections(): number
  close(): Promise<void>
}

export const GMAIL_LETS_THIS_MANY_IN_AT_ONCE = 15
const NO_SUCH_USER_OR_KEY = '[AUTHENTICATIONFAILED] Invalid credentials (Failure)'
const TOO_MANY = '[ALERT] Too many simultaneous connections. (Failure)'
const SMTP_WRONG_KEY =
  '535-5.7.8 Username and Password not accepted. For more information, go to\r\n535 5.7.8  https://support.google.com/mail/?p=BadCredentials x - gsmtp'
const BEFORE_SIGN_IN =
  'IMAP4rev1 UNSELECT IDLE NAMESPACE QUOTA ID XLIST CHILDREN X-GM-EXT-1 XYZZY SASL-IR AUTH=XOAUTH2 AUTH=PLAIN AUTH=PLAIN-CLIENTTOKEN AUTH=OAUTHBEARER'
const ONCE_SIGNED_IN =
  'IMAP4rev1 UNSELECT IDLE NAMESPACE QUOTA ID XLIST CHILDREN X-GM-EXT-1 UIDPLUS ENABLE MOVE CONDSTORE ESEARCH UTF8=ACCEPT LIST-EXTENDED LIST-STATUS LITERAL- SPECIAL-USE APPENDLIMIT=35651584'

const NAMED_AS_IN_A_SPANISH_GMAIL: Record<FakeFolder, { path: string; role: string }> = {
  inbox: { path: 'INBOX', role: '' },
  mail: { path: '[Gmail]/Todos', role: '\\All' },
  spam: { path: '[Gmail]/Spam', role: '\\Junk' },
  trash: { path: '[Gmail]/Papelera', role: '\\Trash' }
}
const FOLDERS = Object.keys(NAMED_AS_IN_A_SPANISH_GMAIL) as FakeFolder[]

type Token = string | Token[]

interface Stored extends Required<Pick<FakeMail, 'id' | 'thread' | 'folder' | 'labels'>> {
  uid: number
  mail: FakeMail
  seen: boolean
  sections: Map<string, Buffer>
  structure: string
  size: number
}

interface Account extends FakeMailbox {
  address: string
  stored: Stored[]
  hidden: Set<FakeFolder>
  signedIn: number
}

const isAscii = (s: string): boolean => /^[\x20-\x7e]*$/.test(s)

const encodedWord = (s: string): string =>
  isAscii(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`

const quoted = (s: string | undefined): string =>
  s === undefined ? 'NIL' : `"${encodedWord(s).replace(/(["\\])/g, '\\$1')}"`

const addresses = (list: string | undefined): string => {
  if (!list) return 'NIL'
  const each = list.split(', ').map((one) => {
    const [, name, address] = /^(?:(.*) )?<?([^<>\s]+)>?$/.exec(one)!
    const [user, host] = address.split('@')
    return `(${quoted(name)} NIL ${quoted(user)} ${quoted(host)})`
  })
  return `(${each.join('')})`
}

const envelopeOf = (m: FakeMail): string =>
  `(${[
    quoted(new Date(m.date ?? '2026-12-01T10:00:00Z').toUTCString()),
    quoted(m.subject),
    addresses(m.from),
    addresses(m.from),
    addresses(m.replyTo ?? m.from),
    addresses(m.to),
    addresses(m.cc),
    'NIL',
    'NIL',
    quoted(`<${m.id}@mail.example.com>`)
  ].join(' ')})`

const quotedPrintable = (bytes: Buffer): string =>
  [...bytes]
    .map((b) =>
      (b >= 32 && b < 127 && b !== 61) || b === 10 || b === 13
        ? String.fromCharCode(b)
        : `=${b.toString(16).toUpperCase().padStart(2, '0')}`
    )
    .join('')

const BASE64_LINE = 76
const inLines = (base64: string): string =>
  (base64.match(new RegExp(`.{1,${BASE64_LINE}}`, 'g')) ?? []).join('\r\n')

function onTheWire({ text = '', encoding = '7bit' }: FakePart): Buffer {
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
      .flatMap(([k, v]) => (v ? [`${k}: ${v}\r\n`] : []))
      .join('') + '\r\n'
  )

interface LaidOut {
  structure: string
  mime: Record<string, string | undefined>
  content: Buffer
}

function layOut(part: FakePart, at: string, sections: Map<string, Buffer>): LaidOut {
  const [kind, sub] = part.type.toUpperCase().split('/')
  if (part.parts) {
    const boundary = `b${at}`
    const inside = part.parts.map((p, i) => layOut(p, at ? `${at}.${i + 1}` : `${i + 1}`, sections))
    return {
      structure: `(${inside.map((p) => p.structure).join('')} "${sub}" ("BOUNDARY" "${boundary}") NIL NIL)`,
      mime: { 'Content-Type': `${part.type}; boundary="${boundary}"` },
      content: Buffer.concat([
        ...inside.flatMap((p) => [
          Buffer.from(`--${boundary}\r\n`),
          headerLines(p.mime),
          p.content,
          Buffer.from('\r\n')
        ]),
        Buffer.from(`--${boundary}--\r\n`)
      ])
    }
  }
  const content = onTheWire(part)
  const disposition = part.disposition ?? (part.filename === undefined ? undefined : 'attachment')
  const { charset: named = 'UTF-8' } = part
  const charset = kind === 'TEXT' && named !== null ? named : undefined
  const format = part.flowed ? 'flowed' : undefined
  const encoding = part.encoding ?? '7bit'
  const mime = {
    'Content-Type': `${part.type}${charset ? `; charset="${charset}"` : ''}${format ? `; format=${format}` : ''}`,
    'Content-Transfer-Encoding': encoding,
    'Content-Disposition': disposition
  }
  sections.set(at || '1', content)
  if (at) sections.set(`${at}.MIME`, headerLines(mime))
  const structure = `(${[
    `"${kind}" "${sub}"`,
    params({ CHARSET: charset, FORMAT: format, NAME: part.filename }),
    'NIL NIL',
    `"${encoding.toUpperCase()}"`,
    content.length,
    ...(kind === 'TEXT' ? [content.toString('latin1').split('\n').length] : []),
    'NIL',
    disposition ? `("${disposition.toUpperCase()}" ${params({ FILENAME: part.filename })})` : 'NIL',
    'NIL'
  ].join(' ')})`
  return { structure, mime, content }
}

function store(mail: FakeMail, uid: number): Stored {
  const sections = new Map<string, Buffer>()
  const { structure, mime, content } = layOut(
    mail.body ?? { type: 'text/plain', text: 'Hello.' },
    '',
    sections
  )
  const header = headerLines({
    From: mail.from,
    To: mail.to,
    Subject: encodedWord(mail.subject ?? ''),
    ...mime
  })
  const whole = Buffer.concat([header, content])
  sections.set('HEADER', header)
  sections.set('TEXT', content)
  sections.set('', whole)
  return {
    uid,
    mail,
    id: mail.id,
    thread: mail.thread ?? mail.id,
    folder: mail.folder ?? 'mail',
    labels: mail.labels ?? [],
    seen: mail.read ?? false,
    sections,
    structure,
    size: whole.length
  }
}

const NOT_BY_A_WORD_SEARCH = /in:(spam|trash)/
const withAttachment = (p: FakePart | undefined): boolean =>
  !!p && (p.disposition === 'attachment' || !!p.filename || (p.parts ?? []).some(withAttachment))
const wordsIn = (p: FakePart | undefined): string =>
  p ? `${p.type.startsWith('text/') ? p.text : ''} ${(p.parts ?? []).map(wordsIn).join(' ')}` : ''

function matches({ mail, seen }: Stored, raw: string): boolean {
  if (NOT_BY_A_WORD_SEARCH.test(raw)) return false
  return (raw.match(/(\w+:)?("[^"]*"|\S+)/g) ?? []).every((term) => {
    const [, operator, value] = /^(?:(\w+):)?"?([^"]*)"?$/.exec(term)!
    const has = (text: string | undefined): boolean =>
      (text ?? '').toLowerCase().includes(value.toLowerCase())
    if (operator === 'from') return has(mail.from)
    if (operator === 'subject') return has(mail.subject)
    if (term === 'has:attachment') return withAttachment(mail.body)
    if (term === 'is:unread') return !seen
    return has(`${mail.from} ${mail.subject} ${wordsIn(mail.body)}`)
  })
}

const inSet = (uid: number, set: string, last: number): boolean =>
  set.split(',').some((range) => {
    const [from, to = from] = range.split(':').map((n) => (n === '*' ? last : Number(n)))
    return uid >= Math.min(from, to) && uid <= Math.max(from, to)
  })

function tokensOf(line: string): Token[] {
  const stack: Token[][] = [[]]
  let at = 0
  while (at < line.length) {
    const c = line[at]
    if (c === ' ') at++
    else if (c === '(') {
      stack.push([])
      at++
    } else if (c === ')') {
      const list = stack.pop()!
      stack[stack.length - 1].push(list)
      at++
    } else if (c === '"') {
      const [all, inside] = /^"((?:[^"\\]|\\.)*)"/s.exec(line.slice(at))!
      stack[stack.length - 1].push(inside.replace(/\\(.)/gs, '$1'))
      at += all.length
    } else {
      const [atom] = /^(?:[^\s()[\]]|\[[^\]]*\])+/.exec(line.slice(at))!
      stack[stack.length - 1].push(atom)
      at += atom.length
    }
  }
  return stack[0]
}

const upper = (t: Token | undefined): string => (typeof t === 'string' ? t.toUpperCase() : '')

const PLAIN_SEPARATOR = '\0'
const fromPlain = (base64: string): { address: string; key: string } => {
  const [, address, key] = Buffer.from(base64, 'base64').toString().split(PLAIN_SEPARATOR)
  return { address, key }
}

export async function startFakeGmail(): Promise<FakeGmail> {
  const accounts = new Map<string, Account>()
  const signIns: FakeSignIn[] = []
  const most = { signedInAtOnce: 0 }
  const open = new Set<Socket>()
  let imapAnswer: string | null = null
  let smtpAnswer: string | null = null
  let silent = false

  const allowed = (server: FakeSignIn['server'], address: string, key: string): boolean => {
    const ok = accounts.get(address)?.key === key
    signIns.push({ server, address, key, let: ok ? 'in' : 'not in' })
    return ok
  }

  function talkImap(socket: Socket): void {
    let account: Account | undefined
    let folder: FakeFolder | undefined
    let writable = false
    let utf8 = false
    let waiting: ((line: string) => void) | undefined
    let held = Buffer.alloc(0)
    let command = ''
    let missing = 0

    const say = (...pieces: (string | Buffer)[]): void => {
      const bytes = Buffer.concat(pieces.map((p) => Buffer.from(p as string)))
      if (account) account.bytesSent += bytes.length
      if (!socket.destroyed) socket.write(bytes)
    }
    const line = (text: string): void => say(`${text}\r\n`)
    const inFolder = (): Stored[] =>
      account!.stored.filter((m) =>
        folder === 'inbox'
          ? m.folder === 'mail' && m.labels.includes('\\Inbox')
          : m.folder === folder
      )

    const signIn = (tag: string, address: string, key: string): void => {
      if (imapAnswer) return line(`${tag} NO ${imapAnswer}`)
      if (!allowed('imap', address, key)) return line(`${tag} NO ${NO_SUCH_USER_OR_KEY}`)
      const its = accounts.get(address)!
      if (its.signedIn >= GMAIL_LETS_THIS_MANY_IN_AT_ONCE) return line(`${tag} NO ${TOO_MANY}`)
      account = its
      account.signedIn++
      most.signedInAtOnce = Math.max(most.signedInAtOnce, account.signedIn)
      line(`* CAPABILITY ${ONCE_SIGNED_IN}`)
      line(`${tag} OK ${address} authenticated (Success)`)
    }

    const fetchOne = (m: Stored, seq: number, items: string[]): void => {
      const pieces: (string | Buffer)[] = []
      const marksRead = items.some((i) => /^(BODY\[|RFC822(\.TEXT)?$)/.test(i))
      const newlyRead = marksRead && writable && !m.seen
      if (newlyRead) m.seen = true
      const add = (name: string, value: string | Buffer): void => {
        pieces.push(pieces.length ? ' ' : '', `${name} `)
        if (typeof value === 'string') pieces.push(value)
        else pieces.push(`{${value.length}}\r\n`, value)
      }
      const flags = `(${m.seen ? '\\Seen' : ''})`
      for (const item of items) {
        const body = /^BODY(?:\.PEEK)?\[([^\]]*)\](?:<(\d+)\.(\d+)>)?$/.exec(item)
        if (body) {
          const [, section, from, length] = body
          const bytes = m.sections.get(section)
          const start = Number(from ?? 0)
          add(
            `BODY[${section}]${from === undefined ? '' : `<${from}>`}`,
            from === undefined
              ? (bytes ?? 'NIL')
              : (bytes?.subarray(start, start + Number(length)) ?? 'NIL')
          )
        } else if (item === 'UID') add('UID', String(m.uid))
        else if (item === 'FLAGS') add('FLAGS', flags)
        else if (item === 'ENVELOPE') add('ENVELOPE', envelopeOf(m.mail))
        else if (item === 'BODYSTRUCTURE') add('BODYSTRUCTURE', m.structure)
        else if (item === 'RFC822.SIZE') add('RFC822.SIZE', String(m.size))
        else if (item === 'RFC822') add('RFC822', m.sections.get('')!)
        else if (item === 'X-GM-MSGID') add('X-GM-MSGID', m.id)
        else if (item === 'X-GM-THRID') add('X-GM-THRID', m.thread)
        else if (item === 'X-GM-LABELS')
          add('X-GM-LABELS', `(${m.labels.map((l) => quoted(l)).join(' ')})`)
        else if (item === 'INTERNALDATE') add('INTERNALDATE', internalDate(m.mail))
      }
      if (newlyRead && !items.includes('FLAGS')) add('FLAGS', flags)
      say(`* ${seq} FETCH (`, ...pieces, ')\r\n')
    }

    const search = (tag: string, byUid: boolean, asked: Token[]): void => {
      let found = inFolder()
      let extended = false
      for (let i = 0; i < asked.length; i++) {
        const key = upper(asked[i])
        if (key === 'RETURN') {
          extended = true
          i++
        } else if (key === 'CHARSET') i++
        else if (key === 'X-GM-RAW') {
          const raw = asked[++i] as string
          found = found.filter((m) => matches(m, raw))
        } else if (key === 'X-GM-MSGID') {
          const id = asked[++i]
          found = found.filter((m) => m.id === id)
        } else if (key === 'X-GM-THRID') {
          const id = asked[++i]
          found = found.filter((m) => m.thread === id)
        } else if (key !== 'ALL') return line(`${tag} BAD Could not parse command`)
      }
      const all = inFolder()
      const numbers = found.map((m) => (byUid ? m.uid : all.indexOf(m) + 1))
      if (extended)
        line(
          `* ESEARCH (TAG "${tag}")${byUid ? ' UID' : ''}${numbers.length ? ` ALL ${numbers.join(',')}` : ''}`
        )
      else line(`* SEARCH${numbers.map((n) => ` ${n}`).join('')}`)
      line(`${tag} OK SEARCH completed (Success)`)
    }

    const run = (text: string): void => {
      if (waiting) {
        const answer = waiting
        waiting = undefined
        return answer(text)
      }
      const [tag, first, ...more] = tokensOf(text) as [string, string, ...Token[]]
      const byUid = upper(first) === 'UID'
      const verb = byUid ? upper(more.shift()) : upper(first)
      account?.commands.push(text.slice(tag.length + 1))
      if (!utf8 && !literalsOnly && !isAscii(text))
        return line(`${tag} BAD Could not parse command`)
      if (verb === 'CAPABILITY') {
        line(`* CAPABILITY ${account ? ONCE_SIGNED_IN : BEFORE_SIGN_IN}`)
        return line(`${tag} OK Thats all she wrote! x`)
      }
      if (verb === 'ID') {
        line('* ID ("name" "GImap" "vendor" "Google, Inc.")')
        return line(`${tag} OK Success x`)
      }
      if (verb === 'NOOP') return line(`${tag} OK Success`)
      if (verb === 'LOGOUT') {
        line('* BYE LOGOUT Requested')
        line(`${tag} OK 73 good day (Success)`)
        socket.end()
        return
      }
      if (verb === 'LOGIN') return signIn(tag, more[0] as string, more[1] as string)
      if (verb === 'AUTHENTICATE') {
        const plain = (base64: string): void => {
          const { address, key } = fromPlain(base64)
          signIn(tag, address, key)
        }
        if (more[1]) return plain(more[1] as string)
        waiting = plain
        return line('+ ')
      }
      if (!account) return line(`${tag} BAD Unknown command x`)
      if (verb === 'ENABLE') {
        utf8 = more.some((m) => upper(m) === 'UTF8=ACCEPT')
        line(`* ENABLED ${utf8 ? 'UTF8=ACCEPT' : ''}`)
        return line(`${tag} OK Success`)
      }
      if (verb === 'NAMESPACE') {
        line('* NAMESPACE (("" "/")) NIL NIL')
        return line(`${tag} OK Success`)
      }
      if (verb === 'LIST') {
        for (const f of FOLDERS) {
          if (account.hidden.has(f)) continue
          const { path, role } = NAMED_AS_IN_A_SPANISH_GMAIL[f]
          line(`* LIST (\\HasNoChildren${role && ` ${role}`}) "/" "${path}"`)
        }
        return line(`${tag} OK Success`)
      }
      if (verb === 'SELECT' || verb === 'EXAMINE') {
        folder = FOLDERS.find(
          (f) => !account!.hidden.has(f) && NAMED_AS_IN_A_SPANISH_GMAIL[f].path === more[0]
        )
        if (!folder) return line(`${tag} NO [NONEXISTENT] Unknown Mailbox: ${more[0]} (Failure)`)
        writable = verb === 'SELECT'
        const all = inFolder()
        line('* FLAGS (\\Answered \\Flagged \\Draft \\Deleted \\Seen)')
        line('* OK [PERMANENTFLAGS ()] Flags permitted.')
        line('* OK [UIDVALIDITY 7] UIDs valid.')
        line(`* ${all.length} EXISTS`)
        line('* 0 RECENT')
        line(`* OK [UIDNEXT ${(all.at(-1)?.uid ?? 0) + 1}] Predicted next UID.`)
        line('* OK [HIGHESTMODSEQ 100]')
        return line(
          `${tag} OK [READ-${writable ? 'WRITE' : 'ONLY'}] ${more[0]} selected. (Success)`
        )
      }
      if (!folder) return line(`${tag} BAD ${verb} not allowed now.`)
      if (verb === 'SEARCH') return search(tag, byUid, more)
      const all = inFolder()
      const picked = all.filter((m, i) =>
        inSet(byUid ? m.uid : i + 1, String(more[0]), byUid ? (all.at(-1)?.uid ?? 0) : all.length)
      )
      if (verb === 'FETCH') {
        const asked = Array.isArray(more[1]) ? more[1] : [more[1]]
        const items = asked.map(upper)
        if (byUid && !items.includes('UID')) items.unshift('UID')
        for (const m of picked) fetchOne(m, all.indexOf(m) + 1, items)
        return line(`${tag} OK Success`)
      }
      if (verb === 'STORE') {
        if (!writable) return line(`${tag} NO [READ-ONLY] STORE not allowed (Failure)`)
        const flags = (more[2] as Token[]).map(upper)
        if (flags.includes('\\SEEN'))
          for (const m of picked) m.seen = !upper(more[1]).startsWith('-')
        return line(`${tag} OK Success`)
      }
      line(`${tag} BAD Unknown command x`)
    }

    let literalsOnly = false
    const take = (chunk: Buffer): void => {
      held = Buffer.concat([held, chunk])
      for (;;) {
        if (missing > 0) {
          if (held.length < missing) return
          command += `"${held
            .subarray(0, missing)
            .toString()
            .replace(/(["\\])/g, '\\$1')}"`
          held = held.subarray(missing)
          missing = 0
        }
        const end = held.indexOf('\r\n')
        if (end < 0) return
        const text = held.subarray(0, end).toString()
        held = held.subarray(end + 2)
        const literal = /\{(\d+)(\+?)\}$/.exec(text)
        if (literal) {
          literalsOnly = isAscii(text)
          command += text.slice(0, literal.index)
          missing = Number(literal[1])
          if (!literal[2]) line('+ go ahead')
          continue
        }
        const whole = command + text
        command = ''
        run(whole)
        literalsOnly = false
      }
    }

    socket.on('data', take)
    socket.on('close', () => {
      if (account) account.signedIn--
    })
    line('* OK Gimap ready for requests from 192.0.2.1 x')
  }

  function talkSmtp(socket: Socket): void {
    const say = (text: string): void => void socket.write(`${text}\r\n`)
    let held = ''
    let waiting = false
    const signIn = (base64: string): void => {
      const { address, key } = fromPlain(base64)
      if (smtpAnswer) return say(smtpAnswer)
      say(allowed('smtp', address, key) ? '235 2.7.0 Accepted' : SMTP_WRONG_KEY)
    }
    socket.on('data', (chunk) => {
      held += chunk.toString()
      for (let end = held.indexOf('\r\n'); end >= 0; end = held.indexOf('\r\n')) {
        const text = held.slice(0, end)
        held = held.slice(end + 2)
        const [verb, how, initial] = text.split(' ')
        if (waiting) {
          waiting = false
          signIn(text)
        } else if (/^EHLO$/i.test(verb))
          say(
            '250-smtp.gmail.com at your service, [192.0.2.1]\r\n250-SIZE 35882577\r\n250-8BITMIME\r\n250-AUTH LOGIN PLAIN XOAUTH2 PLAIN-CLIENTTOKEN OAUTHBEARER XOAUTH\r\n250-ENHANCEDSTATUSCODES\r\n250-PIPELINING\r\n250 SMTPUTF8'
          )
        else if (/^AUTH$/i.test(verb) && /^PLAIN$/i.test(how)) {
          if (initial) signIn(initial)
          else {
            waiting = true
            say('334 ')
          }
        } else if (/^(NOOP|RSET)$/i.test(verb)) say('250 2.0.0 OK')
        else if (/^QUIT$/i.test(verb)) {
          say('221 2.0.0 closing connection x - gsmtp')
          socket.end()
        } else say('502 5.5.1 Unrecognized command. x - gsmtp')
      }
    })
    say('220 smtp.gmail.com ESMTP x - gsmtp')
  }

  const listen = async (talk: (socket: Socket) => void): Promise<net.Server> => {
    const server = net.createServer((socket) => {
      open.add(socket)
      socket.on('error', () => {})
      socket.on('close', () => open.delete(socket))
      if (silent) socket.resume()
      else talk(socket)
    })
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
    return server
  }
  const listening = [await listen(talkImap), await listen(talkSmtp)]
  const [imap, smtp] = listening.map((s) => ({
    host: '127.0.0.1',
    port: (s.address() as AddressInfo).port,
    secure: false
  }))

  return {
    servers: { imap, smtp },
    signIns,
    most,
    addMailbox(address, key, mails = []) {
      const hidden = new Set<FakeFolder>()
      const cameIn = new Map<string, number>()
      const uidInItsFolder = ({ folder = 'mail' }: FakeMail): number => {
        const uid = (cameIn.get(folder) ?? 0) + 1
        cameIn.set(folder, uid)
        return uid
      }
      const account: Account = {
        address,
        key,
        stored: mails.map((m) => store(m, uidInItsFolder(m))),
        commands: [],
        bytesSent: 0,
        signedIn: 0,
        hidden,
        hide: (folder) => void hidden.add(folder),
        readMark: (id) => account.stored.find((m) => m.id === id)!.seen
      }
      accounts.set(address, account)
      return account
    },
    signInAnswer(forImap, forSmtp = null) {
      imapAnswer = forImap
      smtpAnswer = forSmtp
    },
    saysNothing() {
      silent = true
    },
    connections: () => open.size,
    async close() {
      const closed = listening.map((s) => new Promise((done) => s.close(done)))
      for (const socket of open) socket.destroy()
      await Promise.all(closed)
    }
  }
}

function internalDate(m: FakeMail): string {
  const [, day, month, year, time] = /, (\d+) (\w+) (\d+) ([\d:]+)/.exec(
    new Date(m.date ?? '2026-12-01T10:00:00Z').toUTCString()
  )!
  return `"${day}-${month}-${year} ${time} +0000"`
}
