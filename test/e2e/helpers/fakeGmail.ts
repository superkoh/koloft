import net, { type AddressInfo, type Socket } from 'net'
import type { GmailServers } from '../../../src/plugins/gmail/main/mailbox'
import {
  arrivedAt,
  envelopeOf,
  hasAttachment,
  inQuotes,
  internalDate,
  isAscii,
  onlyTheseHeaders,
  withoutHeader,
  wordsIn,
  written,
  writtenAlready,
  type FakeFolder,
  type FakeMail,
  type WrittenMail
} from './fakeMail'

export type { FakeFolder, FakeMail, FakePart } from './fakeMail'

export type FolderTheOwnerCanHide = Exclude<FakeFolder, 'inbox'>

export interface FakeMailState {
  in: 'mail' | 'spam' | 'trash'
  labels: string[]
  flags: string[]
}

export type AtACommand =
  | 'says no'
  | 'says nothing'
  | 'hangs up'
  | 'does it and hangs up'
  | 'does it, says BYE and hangs up'
  | 'does half of it and hangs up'
  | 'does half of it and says no'
  | { says: string }
  | (() => void)

export type AtAWholeMail =
  | { says: string }
  | 'takes it and says nothing'
  | 'takes it and hangs up'
  | { after: number; then: 'stops reading' | 'hangs up' }

export interface FakeMailbox {
  key: string
  readMark(id: string): boolean
  commands: string[]
  bytesSent: number
  goneForGood: string[]
  state(): Record<string, FakeMailState>
  idsIn(folder: FakeFolder | { label: string }): string[]
  bytesOf(id: string): Buffer
  ownLabels(): string[]
  addLabel(name: string): void
  putIn(mail: FakeMail): void
  change(id: string, to: Partial<FakeMail>): void
  takeOut(id: string): void
  archive(id: string): void
  nowIs(id: string, state: Partial<FakeMailState>): void
  hide(folder: FolderTheOwnerCanHide): void
  show(folder: FolderTheOwnerCanHide): void
  cannotMove(): void
  atNext(verb: string, then: AtACommand, skipping?: number): void
}

export interface FakeSignIn {
  server: 'imap' | 'smtp'
  address: string
  key: string
  let: 'in' | 'not in'
}

export interface TakenMail {
  from: string
  to: string[]
  bytes: Buffer
}

export interface FakeGmail {
  servers: GmailServers
  signIns: FakeSignIn[]
  most: { signedInAtOnce: number }
  opened: { imap: number; smtp: number }
  sent: TakenMail[]
  smtpCommands: string[]
  addMailbox(address: string, key: string, mails?: FakeMail[]): FakeMailbox
  signInAnswer(imap: string | null, smtp?: string | null): void
  saysNothing(): void
  refusesRecipient(address: string): void
  atNextSmtp(verb: string, then: AtACommand, skipping?: number): void
  atNextWholeMail(then: AtAWholeMail): void
  connections(): number
  close(): Promise<void>
}

export const GMAIL_LETS_THIS_MANY_IN_AT_ONCE = 15
export const GMAIL_TAKES_A_DRAFT_OF_UP_TO_BYTES = 35651584
const GMAIL_SENDS_UP_TO_BYTES = 35882577
const FIRST_ID_THE_SERVER_GIVES = 1860000000000000001n
const NO_SUCH_USER_OR_KEY = '[AUTHENTICATIONFAILED] Invalid credentials (Failure)'
const TOO_MANY = '[ALERT] Too many simultaneous connections. (Failure)'
const SMTP_WRONG_KEY =
  '535-5.7.8 Username and Password not accepted. For more information, go to\r\n535 5.7.8  https://support.google.com/mail/?p=BadCredentials x - gsmtp'
const BEFORE_SIGN_IN =
  'IMAP4rev1 UNSELECT IDLE NAMESPACE QUOTA ID XLIST CHILDREN X-GM-EXT-1 XYZZY SASL-IR AUTH=XOAUTH2 AUTH=PLAIN AUTH=PLAIN-CLIENTTOKEN AUTH=OAUTHBEARER'
const ONCE_SIGNED_IN = `IMAP4rev1 UNSELECT IDLE NAMESPACE QUOTA ID XLIST CHILDREN X-GM-EXT-1 UIDPLUS ENABLE MOVE CONDSTORE ESEARCH UTF8=ACCEPT LIST-EXTENDED LIST-STATUS LITERAL- SPECIAL-USE APPENDLIMIT=${GMAIL_TAKES_A_DRAFT_OF_UP_TO_BYTES}`

const NAMED_AS_IN_A_SPANISH_GMAIL: Record<FakeFolder, { path: string; role: string }> = {
  inbox: { path: 'INBOX', role: '' },
  mail: { path: '[Gmail]/Todos', role: '\\All' },
  drafts: { path: '[Gmail]/Borradores', role: '\\Drafts' },
  sent: { path: '[Gmail]/Enviados', role: '\\Sent' },
  spam: { path: '[Gmail]/Spam', role: '\\Junk' },
  trash: { path: '[Gmail]/Papelera', role: '\\Trash' }
}
const FOLDERS = Object.keys(NAMED_AS_IN_A_SPANISH_GMAIL) as FakeFolder[]
const folderAt = (path: string): FakeFolder | undefined =>
  FOLDERS.find((f) => NAMED_AS_IN_A_SPANISH_GMAIL[f].path === path)
const LABEL_OF: Partial<Record<FakeFolder, string>> = {
  inbox: '\\Inbox',
  sent: '\\Sent',
  drafts: '\\Draft'
}
const LABELS_A_PROGRAM_MAY_SET = ['\\Inbox', '\\Starred', '\\Important']
const FLAGS = ['\\Answered', '\\Flagged', '\\Draft', '\\Deleted', '\\Seen']
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

type Token = string | Token[]

interface Stored {
  id: string
  thread: string
  mail: FakeMail
  where: FakeMailState['in']
  labels: string[]
  flags: Set<string>
  written: WrittenMail
}

interface UidsInAPlace {
  next: number
  of: Map<Stored, number>
}

interface Planned<What> {
  verb: string
  then: What
  skipping: number
}

interface Account extends FakeMailbox {
  address: string
  stored: Stored[]
  uids: Map<string, UidsInAPlace>
  hidden: Set<FakeFolder>
  labelNames: string[]
  moves: boolean
  planned: Planned<AtACommand>[]
  signedIn: number
}

function dueNow<What>(planned: Planned<What>[], verb: string): What | undefined {
  const at = planned.findIndex((p) => p.verb === verb)
  if (at < 0) return undefined
  if (planned[at].skipping-- > 0) return undefined
  return planned.splice(at, 1)[0].then
}

function store(mail: FakeMail, how: WrittenMail = written(mail)): Stored {
  const { folder = 'mail' } = mail
  const label = LABEL_OF[folder]
  const flags = new Set<string>()
  if (mail.read) flags.add('\\Seen')
  if (folder === 'drafts') flags.add('\\Draft')
  return {
    id: mail.id,
    thread: mail.thread ?? mail.id,
    mail,
    where: folder === 'spam' || folder === 'trash' ? folder : 'mail',
    labels: [...new Set([...(mail.labels ?? []), ...(label ? [label] : [])])],
    flags,
    written: how
  }
}

const isIn = (m: Stored, path: string): boolean => {
  const folder = folderAt(path)
  if (folder === 'mail' || folder === 'spam' || folder === 'trash') return m.where === folder
  return m.where === 'mail' && m.labels.includes(folder ? LABEL_OF[folder]! : path)
}

function inPlace(account: Account, path: string): { m: Stored; uid: number }[] {
  const place = account.uids.get(path) ?? { next: 1, of: new Map<Stored, number>() }
  account.uids.set(path, place)
  for (const m of [...place.of.keys()])
    if (!account.stored.includes(m) || !isIn(m, path)) place.of.delete(m)
  for (const m of account.stored)
    if (isIn(m, path) && !place.of.has(m)) place.of.set(m, place.next++)
  return [...place.of].map(([m, uid]) => ({ m, uid })).sort((a, b) => a.uid - b.uid)
}

const NOT_BY_A_WORD_SEARCH = /in:(spam|trash)/

function matches({ mail, flags, labels }: Stored, raw: string): boolean {
  if (NOT_BY_A_WORD_SEARCH.test(raw)) return false
  return (raw.match(/(\w+:)?("[^"]*"|\S+)/g) ?? []).every((term) => {
    const [, operator, value] = /^(?:(\w+):)?"?([^"]*)"?$/.exec(term)!
    const has = (text: string | undefined): boolean =>
      (text ?? '').toLowerCase().includes(value.toLowerCase())
    if (operator === 'from') return has(mail.from)
    if (operator === 'subject') return has(mail.subject)
    if (operator === 'label') return labels.some((l) => same(l, value))
    if (operator === 'after') return arrivedAt(mail) >= Number(value) * 1000
    if (term === 'in:inbox') return labels.includes('\\Inbox')
    if (term === 'in:sent') return labels.includes('\\Sent')
    if (term === 'in:drafts') return labels.includes('\\Draft')
    if (term === 'has:attachment') return hasAttachment(mail.body)
    if (term === 'is:unread') return !flags.has('\\Seen')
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

const LITERAL_AT = /\0(\d+)\0/g
const literalAt = (n: number): string => `\0${n}\0`

type InThisPlace = { m: Stored; uid: number; seq: number }
type Asks = (one: InThisPlace) => boolean

function searchKeys(asked: Token[], last: number, count: number): Asks | undefined {
  let at = 0
  const next = (): string => String(asked[at++])
  const one = (): Asks | undefined => {
    if (at >= asked.length) return undefined
    const token = asked[at++]
    if (Array.isArray(token)) return searchKeys(token, last, count)
    const key = token.toUpperCase()
    if (key === 'OR') {
      const [a, b] = [one(), one()]
      return a && b && ((m) => a(m) || b(m))
    }
    if (key === 'NOT') {
      const not = one()
      return not && ((m) => !not(m))
    }
    if (key === 'ALL') return () => true
    if (key === 'X-GM-RAW') {
      const raw = next()
      return ({ m }) => matches(m, raw)
    }
    if (key === 'X-GM-MSGID') {
      const id = next()
      return ({ m }) => m.id === id
    }
    if (key === 'X-GM-THRID') {
      const id = next()
      return ({ m }) => m.thread === id
    }
    if (key === 'UID') {
      const set = next()
      return ({ uid }) => inSet(uid, set, last)
    }
    if (key === 'HEADER') {
      const [name, value] = [next(), next()]
      return ({ m }) =>
        onlyTheseHeaders(m.written.sections.get('HEADER')!, [name])
          .toString()
          .toLowerCase()
          .includes(value.toLowerCase())
    }
    const flag = FLAGS.find((f) => key.replace(/^UN/, '') === f.slice(1).toUpperCase())
    if (flag) return ({ m }) => m.flags.has(flag) !== key.startsWith('UN')
    if (/^[\d*][\d*:,]*$/.test(key)) return ({ seq }) => inSet(seq, key, count)
    return undefined
  }
  const all: Asks[] = []
  while (at < asked.length) {
    const asks = one()
    if (!asks) return undefined
    all.push(asks)
  }
  return (m) => all.every((asks) => asks(m))
}

export async function startFakeGmail(): Promise<FakeGmail> {
  const accounts = new Map<string, Account>()
  const signIns: FakeSignIn[] = []
  const most = { signedInAtOnce: 0 }
  const opened = { imap: 0, smtp: 0 }
  const sent: TakenMail[] = []
  const smtpCommands: string[] = []
  const smtpPlanned: Planned<AtACommand>[] = []
  const wholeMailPlanned: AtAWholeMail[] = []
  const refusedRecipients = new Set<string>()
  const open = new Set<Socket>()
  let nextId = FIRST_ID_THE_SERVER_GIVES
  let imapAnswer: string | null = null
  let smtpAnswer: string | null = null
  let silent = false

  const allowed = (server: FakeSignIn['server'], address: string, key: string): boolean => {
    const ok = accounts.get(address)?.key === key
    signIns.push({ server, address, key, let: ok ? 'in' : 'not in' })
    return ok
  }

  function takeIn(account: Account, bytes: Buffer, path: string, flags: string[]): Stored {
    const { mail, written: how } = writtenAlready(bytes, String(nextId++))
    const about = `${mail.inReplyTo ?? ''} ${mail.references ?? ''}`
    const answers = account.stored.find((m) => {
      const [, id] =
        /^Message-ID:\s*(<[^>]+>)/im.exec(m.written.sections.get('HEADER')!.toString()) ?? []
      return !!id && about.includes(id)
    })
    const folder = folderAt(path)
    const taken = store(
      {
        ...mail,
        thread: answers?.thread,
        folder: folder ?? 'mail',
        labels: folder ? [] : [path],
        read: flags.some((f) => same(f, '\\Seen'))
      },
      how
    )
    if (flags.some((f) => same(f, '\\Draft'))) taken.flags.add('\\Draft')
    account.stored.push(taken)
    return taken
  }

  function talkImap(socket: Socket): void {
    let account: Account | undefined
    let path: string | undefined
    let writable = false
    let utf8 = false
    let muted = false
    let waiting: ((line: string) => void) | undefined
    let held: Buffer = Buffer.alloc(0)
    let command = ''
    let literals: Buffer[] = []
    let missing = 0
    let arriving: Buffer[] = []
    let arrived = 0

    const say = (...pieces: (string | Buffer)[]): void => {
      if (muted) return
      const bytes = Buffer.concat(pieces.map((p) => Buffer.from(p as string)))
      if (account) account.bytesSent += bytes.length
      if (!socket.destroyed) socket.write(bytes)
    }
    const line = (text: string): void => say(`${text}\r\n`)
    const capability = (): string =>
      account!.moves ? ONCE_SIGNED_IN : ONCE_SIGNED_IN.replace(' MOVE', '')
    const here = (): InThisPlace[] =>
      inPlace(account!, path!).map((one, i) => ({ ...one, seq: i + 1 }))
    const pathThere = (named: Token | undefined): string | undefined => {
      const folder = folderAt(String(named))
      if (folder) return account!.hidden.has(folder) ? undefined : String(named)
      return account!.labelNames.find((l) => same(l, String(named)))
    }

    const signIn = (tag: string, address: string, key: string): void => {
      if (imapAnswer) return line(`${tag} NO ${imapAnswer}`)
      if (!allowed('imap', address, key)) return line(`${tag} NO ${NO_SUCH_USER_OR_KEY}`)
      const its = accounts.get(address)!
      if (its.signedIn >= GMAIL_LETS_THIS_MANY_IN_AT_ONCE) return line(`${tag} NO ${TOO_MANY}`)
      account = its
      account.signedIn++
      most.signedInAtOnce = Math.max(most.signedInAtOnce, account.signedIn)
      line(`* CAPABILITY ${capability()}`)
      line(`${tag} OK ${address} authenticated (Success)`)
    }

    const labelsLine = (m: Stored): string =>
      `(${m.labels.map((l) => (l.startsWith('\\') ? `"\\${l}"` : inQuotes(l))).join(' ')})`

    const fetchOne = ({ m, uid, seq }: InThisPlace, items: string[]): void => {
      const pieces: (string | Buffer)[] = []
      const { sections, structure, whole } = m.written
      const marksRead = items.some((i) => /^(BODY\[|RFC822(\.TEXT)?$)/.test(i))
      const newlyRead = marksRead && writable && !m.flags.has('\\Seen')
      if (newlyRead) m.flags.add('\\Seen')
      const add = (name: string, value: string | Buffer): void => {
        pieces.push(pieces.length ? ' ' : '', `${name} `)
        if (typeof value === 'string') pieces.push(value)
        else pieces.push(`{${value.length}}\r\n`, value)
      }
      const flags = `(${[...m.flags].join(' ')})`
      const sectionOf = (named: string): Buffer | undefined => {
        const [, names] = /^HEADER\.FIELDS \(([^)]*)\)$/.exec(named) ?? []
        return names === undefined
          ? sections.get(named)
          : onlyTheseHeaders(sections.get('HEADER')!, names.replace(/"/g, '').split(' '))
      }
      for (const item of items) {
        const body = /^BODY(?:\.PEEK)?\[([^\]]*)\](?:<(\d+)\.(\d+)>)?$/.exec(item)
        if (body) {
          const [, section, from, length] = body
          const bytes = sectionOf(section)
          const start = Number(from ?? 0)
          add(
            `BODY[${section}]${from === undefined ? '' : `<${from}>`}`,
            from === undefined
              ? (bytes ?? 'NIL')
              : (bytes?.subarray(start, start + Number(length)) ?? 'NIL')
          )
        } else if (item === 'UID') add('UID', String(uid))
        else if (item === 'FLAGS') add('FLAGS', flags)
        else if (item === 'ENVELOPE') add('ENVELOPE', envelopeOf(m.mail))
        else if (item === 'BODYSTRUCTURE') add('BODYSTRUCTURE', structure)
        else if (item === 'RFC822.SIZE') add('RFC822.SIZE', String(whole.length))
        else if (item === 'RFC822') add('RFC822', whole)
        else if (item === 'X-GM-MSGID') add('X-GM-MSGID', m.id)
        else if (item === 'X-GM-THRID') add('X-GM-THRID', m.thread)
        else if (item === 'X-GM-LABELS') add('X-GM-LABELS', labelsLine(m))
        else if (item === 'INTERNALDATE') add('INTERNALDATE', internalDate(m.mail))
      }
      if (newlyRead && !items.includes('FLAGS')) add('FLAGS', flags)
      say(`* ${seq} FETCH (`, ...pieces, ')\r\n')
    }

    const search = (tag: string, byUid: boolean, asked: Token[]): void => {
      let extended = false
      if (upper(asked[0]) === 'RETURN') {
        extended = true
        asked = asked.slice(2)
      }
      if (upper(asked[0]) === 'CHARSET') asked = asked.slice(2)
      const all = here()
      const asks = searchKeys(asked, all.at(-1)?.uid ?? 0, all.length)
      if (!asks) return line(`${tag} BAD Could not parse command`)
      const numbers = all.filter(asks).map(({ uid, seq }) => (byUid ? uid : seq))
      if (extended)
        line(
          `* ESEARCH (TAG "${tag}")${byUid ? ' UID' : ''}${numbers.length ? ` ALL ${numbers.join(',')}` : ''}`
        )
      else line(`* SEARCH${numbers.map((n) => ` ${n}`).join('')}`)
      line(`${tag} OK SEARCH completed (Success)`)
    }

    const sayWhoLeft = (before: InThisPlace[]): void => {
      const stay = new Set(here().map(({ m }) => m))
      for (const { m, seq } of [...before].reverse()) if (!stay.has(m)) line(`* ${seq} EXPUNGE`)
    }

    const setOn = (m: Stored, sign: string, labels: boolean, values: string[]): void => {
      const now = labels ? m.labels : [...m.flags]
      const kept = sign ? now.filter((v) => !values.some((w) => same(v, w))) : []
      const after = sign === '-' ? kept : [...kept, ...values]
      if (labels) m.labels = after
      else m.flags = new Set(after)
    }

    const storeIn = (tag: string, byUid: boolean, picked: InThisPlace[], more: Token[]): void => {
      if (!writable) return line(`${tag} NO [READ-ONLY] STORE not allowed (Failure)`)
      const [, sign = '', what, quietly] =
        /^([+-])?(FLAGS|X-GM-LABELS)(\.SILENT)?$/.exec(upper(more[1])) ?? []
      if (!what) return line(`${tag} BAD Could not parse command`)
      const named = (Array.isArray(more[2]) ? more[2] : more.slice(2)).map(String)
      const labels = what === 'X-GM-LABELS'
      const known = labels ? [...LABELS_A_PROGRAM_MAY_SET, ...account!.labelNames] : FLAGS
      const values = named.map((n) => known.find((k) => same(k, n)))
      if (values.includes(undefined)) {
        const unknown = named[values.indexOf(undefined)]
        if (sign !== '-') return line(`${tag} NO [CANNOT] Invalid value: ${unknown} (Failure)`)
      }
      const before = here()
      const set = values.filter((v) => v !== undefined)
      for (const { m } of picked) setOn(m, sign, labels, set)
      if (!labels && sign !== '-' && set.includes('\\Deleted')) deleteForGood(picked)
      const after = new Map(here().map((one) => [one.m, one]))
      if (!quietly)
        for (const { m } of picked) {
          const one = after.get(m)
          if (one) fetchOne(one, [...(byUid ? ['UID'] : []), labels ? 'X-GM-LABELS' : 'FLAGS'])
        }
      sayWhoLeft(before)
      line(`${tag} OK Success`)
    }

    const deleteForGood = (picked: InThisPlace[]): void => {
      for (const { m } of picked) {
        account!.goneForGood.push(m.id)
        account!.stored = account!.stored.filter((s) => s !== m)
      }
    }

    const putInto = (m: Stored, target: string, leaving: boolean): void => {
      const folder = folderAt(target)
      if (folder === 'spam' || folder === 'trash') {
        m.where = folder
        m.labels = []
        return
      }
      const source = folderAt(path!)
      const left = source ? LABEL_OF[source] : path
      if (leaving) m.labels = m.labels.filter((l) => l !== left)
      m.where = 'mail'
      const label = folder ? LABEL_OF[folder] : target
      if (label && !m.labels.includes(label)) m.labels.push(label)
    }

    const moveOrCopy = (
      tag: string,
      verb: string,
      byUid: boolean,
      picked: InThisPlace[],
      named: Token | undefined
    ): void => {
      if (verb === 'MOVE' && !account!.moves) return line(`${tag} BAD Unknown command x`)
      if (verb === 'MOVE' && !writable)
        return line(`${tag} NO [READ-ONLY] MOVE not allowed (Failure)`)
      const target = pathThere(named)
      if (!target) return line(`${tag} NO [TRYCREATE] No folder ${String(named)} (Failure)`)
      const folder = folderAt(target)
      if (folder === 'sent' || folder === 'drafts')
        return line(`${tag} NO [CANNOT] Operation not allowed (Failure)`)
      const before = here()
      inPlace(account!, target)
      for (const { m } of picked) putInto(m, target, verb === 'MOVE')
      const there = new Map(inPlace(account!, target).map(({ m, uid }) => [m, uid]))
      const copyUid = picked.length
        ? `[COPYUID 7 ${picked.map((p) => p.uid).join(',')} ${picked.map((p) => there.get(p.m)).join(',')}] `
        : ''
      if (verb === 'MOVE' && copyUid) line(`* OK ${copyUid}(Success)`)
      sayWhoLeft(before)
      line(`${tag} OK ${verb === 'COPY' ? copyUid : ''}(Success)`)
    }

    const run = (text: string): void => {
      if (waiting) {
        const answer = waiting
        waiting = undefined
        return answer(text)
      }
      const its = literals
      const asText = (from: string): string =>
        from.replace(LITERAL_AT, (_, n) => its[Number(n)].toString())
      const filled = (t: Token): Token => (Array.isArray(t) ? t.map(filled) : asText(t))
      const tokens = tokensOf(text)
      const [tag, first, ...raw] = tokens as [string, string, ...Token[]]
      const isAppend = upper(first) === 'APPEND'
      const more = isAppend ? raw : raw.map(filled)
      const byUid = upper(first) === 'UID'
      const verb = byUid ? upper(more.shift()) : upper(first)
      account?.commands.push(
        text
          .slice(tag.length + 1)
          .replace(LITERAL_AT, (_, n) =>
            isAppend ? `{${its[Number(n)].length}}` : inQuotes(its[Number(n)].toString())
          )
      )
      if (!utf8 && !isAscii(text.replace(LITERAL_AT, '')))
        return line(`${tag} BAD Could not parse command`)
      const due = account && dueNow(account.planned, verb)
      if (due === 'says nothing') return
      if (due === 'hangs up') return void socket.destroy()
      if (due === 'says no') return line(`${tag} NO System Error (Failure)`)
      const doesHalf =
        due === 'does half of it and hangs up' || due === 'does half of it and says no'
      if (doesHalf) {
        answerHalfOfAFetch(byUid, more)
        return due === 'does half of it and hangs up'
          ? void socket.end()
          : line(`${tag} NO System Error (Failure)`)
      }
      const saysBye = due === 'does it, says BYE and hangs up'
      if (due === 'does it and hangs up' || saysBye) muted = true
      else if (typeof due === 'function') due()
      else if (due) return line(`${tag} ${due.says}`)
      answer(tag, verb, byUid, more, its)
      if (saysBye) socket.end('* BYE System Error\r\n')
      else if (muted) socket.destroy()
    }

    const pickedBy = (byUid: boolean, more: Token[]): InThisPlace[] => {
      const all = here()
      const last = byUid ? (all.at(-1)?.uid ?? 0) : all.length
      return all.filter(({ uid, seq }) => inSet(byUid ? uid : seq, String(more[0]), last))
    }
    const itemsIn = (byUid: boolean, more: Token[]): string[] => {
      const items = (Array.isArray(more[1]) ? more[1] : [more[1]]).map(upper)
      return byUid && !items.includes('UID') ? ['UID', ...items] : items
    }
    const answerHalfOfAFetch = (byUid: boolean, more: Token[]): void => {
      const picked = pickedBy(byUid, more)
      if (picked.length < 2) throw new Error('there is no half of fewer than two mails')
      for (const one of picked.slice(0, picked.length / 2)) fetchOne(one, itemsIn(byUid, more))
    }

    const answer = (
      tag: string,
      verb: string,
      byUid: boolean,
      more: Token[],
      its: Buffer[]
    ): void => {
      if (verb === 'CAPABILITY') {
        line(`* CAPABILITY ${account ? capability() : BEFORE_SIGN_IN}`)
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
      if (verb === 'LIST' || verb === 'LSUB') {
        const pattern = Array.isArray(more[0]) ? more[2] : more[1]
        const named = (place: string): boolean =>
          Array.isArray(pattern) || /[*%]/.test(String(pattern)) || same(place, String(pattern))
        const places = [
          ...FOLDERS.filter((f) => !account!.hidden.has(f)).map(
            (f) => NAMED_AS_IN_A_SPANISH_GMAIL[f]
          ),
          ...account.labelNames.map((name) => ({ path: name, role: '' }))
        ]
        for (const { path: place, role } of places.filter((p) => named(p.path)))
          line(`* ${verb} (\\HasNoChildren${role && ` ${role}`}) "/" ${inQuotes(place)}`)
        return line(`${tag} OK Success`)
      }
      if (verb === 'CREATE') {
        const name = String(more[0])
        if (pathThere(name) || account.labelNames.some((l) => same(l, name)))
          return line(`${tag} NO [ALREADYEXISTS] Duplicate folder name ${name} (Failure)`)
        if (/^(\[Gmail\]|\\)/i.test(name) || same(name, 'INBOX'))
          return line(`${tag} NO [CANNOT] Invalid folder name: ${name} (Failure)`)
        account.labelNames.push(name)
        return line(`${tag} OK Success`)
      }
      if (verb === 'SUBSCRIBE')
        return line(
          pathThere(more[0]) ? `${tag} OK Success` : `${tag} NO [NONEXISTENT] No folder (Failure)`
        )
      if (verb === 'APPEND') {
        const target = pathThere(more[0])
        if (!target) return line(`${tag} NO [TRYCREATE] No folder ${String(more[0])} (Failure)`)
        const [, n] = /\0(\d+)\0/.exec(String(more.at(-1))) ?? []
        if (n === undefined) return line(`${tag} BAD Could not parse command`)
        const flags = more.slice(1, -1).find((m) => Array.isArray(m)) ?? []
        const taken = takeIn(account, its[Number(n)], target, (flags as Token[]).map(String))
        const uid = inPlace(account, target).find(({ m }) => m === taken)!.uid
        if (path === target) line(`* ${here().length} EXISTS`)
        return line(`${tag} OK [APPENDUID 7 ${uid}] (Success)`)
      }
      if (verb === 'SELECT' || verb === 'EXAMINE') {
        path = pathThere(more[0])
        if (!path)
          return line(`${tag} NO [NONEXISTENT] Unknown Mailbox: ${String(more[0])} (Failure)`)
        writable = verb === 'SELECT'
        const all = here()
        line(`* FLAGS (${FLAGS.join(' ')})`)
        line(`* OK [PERMANENTFLAGS (${writable ? `${FLAGS.join(' ')} \\*` : ''})] Flags permitted.`)
        line('* OK [UIDVALIDITY 7] UIDs valid.')
        line(`* ${all.length} EXISTS`)
        line('* 0 RECENT')
        line(`* OK [UIDNEXT ${account.uids.get(path)!.next}] Predicted next UID.`)
        line('* OK [HIGHESTMODSEQ 100]')
        return line(`${tag} OK [READ-${writable ? 'WRITE' : 'ONLY'}] ${path} selected. (Success)`)
      }
      if (!path) return line(`${tag} BAD ${verb} not allowed now.`)
      if (verb === 'SEARCH') return search(tag, byUid, more)
      if (verb === 'CLOSE' || verb === 'UNSELECT') {
        path = undefined
        return line(`${tag} OK Success`)
      }
      if (verb === 'EXPUNGE') return line(`${tag} OK Success`)
      const picked = pickedBy(byUid, more)
      if (verb === 'FETCH') {
        for (const one of picked) fetchOne(one, itemsIn(byUid, more))
        return line(`${tag} OK Success`)
      }
      if (verb === 'STORE') return storeIn(tag, byUid, picked, more)
      if (verb === 'MOVE' || verb === 'COPY') return moveOrCopy(tag, verb, byUid, picked, more[1])
      line(`${tag} BAD Unknown command x`)
    }

    const literalIsWhole = (): boolean => {
      if (arrived + held.length < missing) {
        arriving.push(held)
        arrived += held.length
        held = Buffer.alloc(0)
        return false
      }
      const all = Buffer.concat([...arriving, held])
      command += literalAt(literals.push(all.subarray(0, missing)) - 1)
      held = all.subarray(missing)
      missing = arrived = 0
      arriving = []
      return true
    }

    const take = (chunk: Buffer): void => {
      held = held.length ? Buffer.concat([held, chunk]) : chunk
      for (;;) {
        if (missing > 0 && !literalIsWhole()) return
        const end = held.indexOf('\r\n')
        if (end < 0) return
        const text = held.subarray(0, end).toString()
        held = held.subarray(end + 2)
        const literal = /~?\{(\d+)(\+?)\}$/.exec(text)
        if (literal) {
          command += text.slice(0, literal.index)
          const size = Number(literal[1])
          if (size > GMAIL_TAKES_A_DRAFT_OF_UP_TO_BYTES && !literal[2]) {
            line(`${command.split(' ')[0]} NO [TOOBIG] Message too large. (Failure)`)
            command = ''
            continue
          }
          missing = size
          if (!missing) command += literalAt(literals.push(Buffer.alloc(0)) - 1)
          if (!literal[2]) line('+ go ahead')
          continue
        }
        const whole = command + text
        command = ''
        run(whole)
        literals = []
      }
    }

    socket.on('data', take)
    socket.on('close', () => {
      if (account) account.signedIn--
    })
    line('* OK Gimap ready for requests from 192.0.2.1 x')
  }

  function talkSmtp(socket: Socket): void {
    const say = (text: string): void => {
      if (!socket.destroyed) socket.write(`${text}\r\n`)
    }
    const END_OF_THE_MAIL = '\r\n.\r\n'
    let held: Buffer = Buffer.alloc(0)
    let waiting = false
    let signedInAs: string | undefined
    let from: string | undefined
    let to: string[] = []
    let coming: { pieces: Buffer[]; size: number; tail: Buffer } | undefined
    const signIn = (base64: string): void => {
      const { address, key } = fromPlain(base64)
      if (smtpAnswer) return say(smtpAnswer)
      const ok = allowed('smtp', address, key)
      if (ok) signedInAs = address
      say(ok ? '235 2.7.0 Accepted' : SMTP_WRONG_KEY)
    }
    const startOver = (): void => {
      from = undefined
      to = []
    }

    const takeWhole = (bytes: Buffer): void => {
      const due = wholeMailPlanned.shift()
      const mail: TakenMail = { from: from!, to, bytes }
      startOver()
      if (typeof due === 'object' && 'says' in due) return say(due.says)
      sent.push(mail)
      const account = accounts.get(signedInAs!)!
      takeIn(account, withoutHeader(bytes, 'Bcc'), NAMED_AS_IN_A_SPANISH_GMAIL.sent.path, [
        '\\Seen'
      ])
      if (due === 'takes it and says nothing') return
      if (due === 'takes it and hangs up') return void socket.destroy()
      say('250 2.0.0 OK  1766900000 x - gsmtp')
    }

    const mailIsWhole = (): boolean => {
      const { pieces, tail } = coming!
      pieces.push(held)
      coming!.size += held.length
      coming!.tail = Buffer.concat([tail, held.subarray(-END_OF_THE_MAIL.length)]).subarray(
        -END_OF_THE_MAIL.length
      )
      const seam = Buffer.concat([tail, held])
      const ended = seam.includes(END_OF_THE_MAIL)
      held = Buffer.alloc(0)
      const [plan] = wholeMailPlanned
      if (typeof plan === 'object' && 'after' in plan && coming!.size > plan.after) {
        wholeMailPlanned.shift()
        if (plan.then === 'hangs up') socket.destroy()
        else socket.pause()
        return false
      }
      if (!ended) return false
      const all = Buffer.concat(pieces)
      const end = all.indexOf(END_OF_THE_MAIL)
      const stuffed = all.subarray(2, end + 2).toString('latin1')
      held = all.subarray(end + END_OF_THE_MAIL.length)
      coming = undefined
      takeWhole(Buffer.from(stuffed.replace(/^\.\./gm, '.'), 'latin1'))
      return true
    }

    const does = (verb: string, text: string): void => {
      const [, how, initial] = text.split(' ')
      if (verb === 'EHLO')
        return say(
          `250-smtp.gmail.com at your service, [192.0.2.1]\r\n250-SIZE ${GMAIL_SENDS_UP_TO_BYTES}\r\n250-8BITMIME\r\n250-AUTH LOGIN PLAIN XOAUTH2 PLAIN-CLIENTTOKEN OAUTHBEARER XOAUTH\r\n250-ENHANCEDSTATUSCODES\r\n250-PIPELINING\r\n250 SMTPUTF8`
        )
      if (verb === 'AUTH' && /^PLAIN$/i.test(how)) {
        if (initial) return signIn(initial)
        waiting = true
        return say('334 ')
      }
      if (verb === 'RSET') startOver()
      if (verb === 'NOOP' || verb === 'RSET') return say('250 2.0.0 OK')
      if (verb === 'QUIT') {
        say('221 2.0.0 closing connection x - gsmtp')
        return void socket.end()
      }
      if (!['MAIL', 'RCPT', 'DATA'].includes(verb))
        return say('502 5.5.1 Unrecognized command. x - gsmtp')
      if (!signedInAs) return say('530-5.7.0 Authentication Required.\r\n530 5.7.0 x - gsmtp')
      const [, address = ''] = /<([^>]*)>/.exec(text) ?? []
      if (verb === 'MAIL') {
        const [, size = 0] = /SIZE=(\d+)/i.exec(text) ?? []
        if (Number(size) > GMAIL_SENDS_UP_TO_BYTES)
          return say("552 5.3.4 Your message exceeded Google's message size limits. x - gsmtp")
        startOver()
        from = address
        return say('250 2.1.0 OK x - gsmtp')
      }
      if (from === undefined) return say('503 5.5.1 MAIL first. x - gsmtp')
      if (verb === 'RCPT') {
        if (refusedRecipients.has(address))
          return say(
            '550 5.1.1 The email account that you tried to reach does not exist. x - gsmtp'
          )
        to.push(address)
        return say('250 2.1.5 OK x - gsmtp')
      }
      if (!to.length) return say('503 5.5.1 RCPT first. x - gsmtp')
      const lineBreak = Buffer.from('\r\n')
      coming = { pieces: [lineBreak], size: 0, tail: lineBreak }
      say('354 Go ahead x - gsmtp')
    }

    socket.on('data', (chunk: Buffer) => {
      held = held.length ? Buffer.concat([held, chunk]) : chunk
      for (;;) {
        if (coming && (!held.length || !mailIsWhole())) return
        const end = held.indexOf('\r\n')
        if (end < 0) return
        const text = held.subarray(0, end).toString()
        held = held.subarray(end + 2)
        if (waiting) {
          waiting = false
          signIn(text)
          continue
        }
        const verb = text.split(' ')[0].toUpperCase()
        smtpCommands.push(verb === 'AUTH' ? 'AUTH' : text)
        const due = dueNow(smtpPlanned, verb)
        if (due === 'says nothing') continue
        if (due === 'hangs up') return void socket.destroy()
        if (due === 'says no') say('451 4.3.0 Temporary System Problem. Try again later. x - gsmtp')
        else if (typeof due === 'object') say(due.says)
        else {
          if (typeof due === 'function') due()
          does(verb, text)
          if (due === 'does it and hangs up') return void socket.destroy()
        }
      }
    })
    say('220 smtp.gmail.com ESMTP x - gsmtp')
  }

  const listen = async (
    server: keyof typeof opened,
    talk: (socket: Socket) => void
  ): Promise<net.Server> => {
    const listener = net.createServer((socket) => {
      opened[server]++
      open.add(socket)
      socket.on('error', () => {})
      socket.on('close', () => open.delete(socket))
      if (silent) socket.resume()
      else talk(socket)
    })
    await new Promise<void>((ready) => listener.listen(0, '127.0.0.1', ready))
    return listener
  }
  const listening = [await listen('imap', talkImap), await listen('smtp', talkSmtp)]
  const [imap, smtp] = listening.map((s) => ({
    host: '127.0.0.1',
    port: (s.address() as AddressInfo).port,
    secure: false
  }))

  return {
    servers: { imap, smtp },
    signIns,
    most,
    opened,
    sent,
    smtpCommands,
    addMailbox(address, key, mails = []) {
      const the = (id: string): Stored => {
        const found = account.stored.find((m) => m.id === id)
        if (!found) throw new Error(`the fake mailbox holds no mail ${id}`)
        return found
      }
      const learnLabels = (labels: string[] = []): void => {
        for (const l of labels)
          if (!l.startsWith('\\') && !account.labelNames.includes(l)) account.labelNames.push(l)
      }
      const account: Account = {
        address,
        key,
        stored: [],
        uids: new Map(),
        commands: [],
        bytesSent: 0,
        goneForGood: [],
        signedIn: 0,
        hidden: new Set<FakeFolder>(),
        labelNames: [],
        moves: true,
        planned: [],
        nowIs(id, { in: where, labels, flags }) {
          const m = the(id)
          if (where) m.where = where
          if (labels) m.labels = labels
          if (flags) m.flags = new Set(flags)
        },
        hide: (folder) => void account.hidden.add(folder),
        show: (folder) => void account.hidden.delete(folder),
        cannotMove: () => void (account.moves = false),
        readMark: (id) => the(id).flags.has('\\Seen'),
        state: () =>
          Object.fromEntries(
            account.stored.map((m) => [
              m.id,
              { in: m.where, labels: [...m.labels].sort(), flags: [...m.flags].sort() }
            ])
          ),
        idsIn: (place) =>
          inPlace(
            account,
            typeof place === 'string' ? NAMED_AS_IN_A_SPANISH_GMAIL[place].path : place.label
          ).map(({ m }) => m.id),
        bytesOf: (id) => the(id).written.whole,
        ownLabels: () => [...account.labelNames],
        addLabel: (name) => learnLabels([name]),
        putIn(mail) {
          learnLabels(mail.labels)
          account.stored.push(store(mail))
        },
        change(id, to) {
          const old = the(id)
          const changed = store({ ...old.mail, ...to })
          account.stored[account.stored.indexOf(old)] = {
            ...changed,
            where: old.where,
            labels: old.labels,
            flags: old.flags
          }
        },
        takeOut(id) {
          account.stored.splice(account.stored.indexOf(the(id)), 1)
        },
        archive(id) {
          the(id).labels = the(id).labels.filter((l) => l !== LABEL_OF.inbox)
        },
        atNext: (verb, then, skipping = 0) => void account.planned.push({ verb, then, skipping })
      }
      for (const mail of mails) account.putIn(mail)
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
    refusesRecipient: (address) => void refusedRecipients.add(address),
    atNextSmtp: (verb, then, skipping = 0) => void smtpPlanned.push({ verb, then, skipping }),
    atNextWholeMail: (then) => void wholeMailPlanned.push(then),
    connections: () => open.size,
    async close() {
      const closed = listening.map((s) => new Promise((done) => s.close(done)))
      for (const socket of open) socket.destroy()
      await Promise.all(closed)
    }
  }
}
