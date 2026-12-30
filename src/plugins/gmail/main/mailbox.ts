// ADR-0070
import type {
  FetchMessageObject,
  FetchQueryObject,
  ImapFlow,
  ImapFlowError,
  MessageStructureObject,
  SearchObject
} from 'imapflow'
import { Readable } from 'stream'
import type { MailFolder } from './args'
import { groupedBy } from './grouped'
import { oneLine } from './seen'

export interface MailServer {
  host: string
  port: number
  secure: boolean
}

export interface GmailServers {
  imap: MailServer
  smtp: MailServer
}

export const GMAIL_SERVERS: GmailServers = {
  imap: { host: 'imap.gmail.com', port: 993, secure: true },
  smtp: { host: 'smtp.gmail.com', port: 465, secure: true }
}

export interface MailKey {
  address: string
  key: string
}

export const keyIn = (secret: string | null): MailKey => JSON.parse(secret ?? '{}') as MailKey

export type SignInTrouble = 'refused' | 'unreachable' | 'other'

export class MailTrouble extends Error {
  constructor(
    readonly why: SignInTrouble,
    readonly code: string
  ) {
    super(`koloft: Gmail gave no answer Koloft can use (${code}).`)
  }

  get serverAnswered(): boolean {
    return this.why !== 'unreachable' && !NO_ANSWER_FROM_THE_SERVER.has(this.code)
  }
}

export class Refused extends Error {}

const CONNECT_WITHIN_MS = 12_000
const SILENT_FOR_TOO_LONG_MS = 20_000
const SILENT_ABOUT_A_MAIL_MS = 50_000
const NAMES_NO_COMPUTER = '[127.0.0.1]'
const FETCH_AT_ONCE_BYTES = 1024 * 1024
const TEXT_MAX_BYTES = 1024 * 1024

export type GmailFolder = MailFolder | 'drafts' | 'sent'

const ROLE_OF: Record<GmailFolder, string> = {
  mail: '\\All',
  spam: '\\Junk',
  trash: '\\Trash',
  drafts: '\\Drafts',
  sent: '\\Sent'
}

const REFUSED_SIGN_IN = new Set(['AUTHENTICATIONFAILED', '535'])
const NO_ANSWER_FROM_THE_SERVER = new Set([
  'NoConnection',
  'EConnectionClosed',
  'ClosedAfterConnectText',
  'ClosedAfterConnectTLS',
  'CONNECT_TIMEOUT',
  'GREETING_TIMEOUT',
  'UPGRADE_TIMEOUT',
  'ETIMEOUT',
  'ETIMEDOUT',
  'ECONNECTION',
  'EDNS',
  'ESOCKET',
  'ETLS'
])
const isAboutTheCertificate = (code: string): boolean =>
  /CERT|SELF_SIGNED|ERR_SSL|ERR_TLS/.test(code)

// GMAIL§4
function troubleOf(error: unknown): MailTrouble {
  if (error instanceof MailTrouble) return error
  const e = error as ImapFlowError & { responseCode?: number; syscall?: string }
  const code = String(
    e.serverResponseCode || e.responseCode || e.code || e.responseStatus || 'none'
  )
  if (REFUSED_SIGN_IN.has(code)) return new MailTrouble('refused', code)
  const serverSpoke = !!(e.serverResponseCode || e.responseCode || e.responseStatus || e.reason)
  const silent = NO_ANSWER_FROM_THE_SERVER.has(code) || !!e.syscall || isAboutTheCertificate(code)
  return new MailTrouble(!serverSpoke && silent ? 'unreachable' : 'other', code)
}

export async function withMailbox<T>(
  server: MailServer,
  { address, key }: MailKey,
  work: (mailbox: ImapFlow) => Promise<T>,
  until?: AbortSignal
): Promise<T> {
  const { ImapFlow } = await import('imapflow')
  const mailbox = new ImapFlow({
    ...server,
    ...(!server.secure && { doSTARTTLS: false }),
    auth: { user: address, pass: key },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: CONNECT_WITHIN_MS,
    greetingTimeout: CONNECT_WITHIN_MS,
    socketTimeout: SILENT_FOR_TOO_LONG_MS
  })
  mailbox.on('error', () => {})
  const hangUp = (): void => mailbox.close()
  until?.addEventListener('abort', hangUp)
  try {
    if (until?.aborted) throw new MailTrouble('unreachable', 'TOO_LATE')
    await mailbox.connect()
    return await work(mailbox)
  } catch (error) {
    throw error instanceof Refused ? error : troubleOf(error)
  } finally {
    await mailbox.logout().catch(() => {})
    until?.removeEventListener('abort', hangUp)
    mailbox.close()
  }
}

export async function signInToSend(server: MailServer, { address, key }: MailKey): Promise<void> {
  const { createTransport } = await import('nodemailer')
  const sender = createTransport({
    ...server,
    name: NAMES_NO_COMPUTER,
    auth: { user: address, pass: key },
    connectionTimeout: CONNECT_WITHIN_MS,
    greetingTimeout: CONNECT_WITHIN_MS,
    socketTimeout: SILENT_FOR_TOO_LONG_MS
  })
  try {
    await sender.verify()
  } catch (error) {
    throw troubleOf(error)
  } finally {
    sender.close()
  }
}

export type SendingEnded =
  | { how: 'taken'; got: string[]; refused: string[]; why: string }
  | { how: 'refused'; why: string }
  | { how: 'cut-off' }
  | { how: 'no-answer' }

const HANDED_OVER_AT_ONCE_BYTES = 64 * 1024

export async function sendWhole(
  server: MailServer,
  { address, key }: MailKey,
  { to, bytes }: { to: string[]; bytes: Buffer },
  until: AbortSignal
): Promise<SendingEnded> {
  const { default: SMTPConnection } = await import('nodemailer/lib/smtp-connection')
  const connection = new SMTPConnection({
    ...server,
    name: NAMES_NO_COMPUTER,
    connectionTimeout: CONNECT_WITHIN_MS,
    greetingTimeout: CONNECT_WITHIN_MS,
    socketTimeout: SILENT_ABOUT_A_MAIL_MS
  })
  let handedOver = false
  function* pieces(): Generator<Buffer> {
    for (let at = 0; at < bytes.length; at += HANDED_OVER_AT_ONCE_BYTES)
      yield bytes.subarray(at, at + HANDED_OVER_AT_ONCE_BYTES)
    handedOver = true
  }
  let sending = false
  try {
    return await new Promise<SendingEnded>((resolve, reject) => {
      const tooLate = (): void => reject(new MailTrouble('unreachable', 'TOO_LATE'))
      if (until.aborted) return tooLate()
      until.addEventListener('abort', tooLate)
      connection.on('error', reject)
      connection.on('end', () => reject(new MailTrouble('unreachable', 'CLOSED')))
      connection.connect((unreachable) => {
        if (unreachable) return reject(unreachable)
        connection.login({ user: address, pass: key }, (notLetIn) => {
          if (notLetIn) return reject(notLetIn)
          sending = true
          connection.send(
            { from: address, to, size: bytes.length },
            Readable.from(pieces(), { objectMode: false }),
            (error, sent) => {
              if (error) return reject(error)
              const { accepted, rejected, rejectedErrors } = sent!
              resolve({
                how: 'taken',
                got: accepted,
                refused: rejected,
                why: oneLine(rejectedErrors?.[0]?.response ?? '')
              })
            }
          )
        })
      })
    })
  } catch (error) {
    if (!sending) throw troubleOf(error)
    const { responseCode, response } = error as { responseCode?: number; response?: string }
    if (responseCode && responseCode >= 400)
      return { how: 'refused', why: oneLine(response ?? String(responseCode)) }
    return { how: handedOver ? 'no-answer' : 'cut-off' }
  } finally {
    connection.close()
  }
}

export type FolderPaths = Partial<Record<GmailFolder, string>>

// GMAIL§2
export async function folderPaths(mailbox: ImapFlow): Promise<FolderPaths> {
  const listed = await mailbox.list()
  const pathOf = (folder: GmailFolder): string | undefined =>
    listed.find((f) => f.specialUse === ROLE_OF[folder] && f.specialUseSource === 'extension')?.path
  return {
    mail: pathOf('mail'),
    spam: pathOf('spam'),
    trash: pathOf('trash'),
    drafts: pathOf('drafts'),
    sent: pathOf('sent')
  }
}

export async function ownLabels(mailbox: ImapFlow): Promise<string[]> {
  const listed = await mailbox.list()
  return listed
    .filter(
      (f) => f.path !== 'INBOX' && f.specialUseSource !== 'extension' && !f.flags.has('\\Noselect')
    )
    .map((f) => f.path)
}

export async function openToRead(mailbox: ImapFlow, path: string): Promise<void> {
  const open = mailbox.mailbox && mailbox.mailbox.path
  if (open !== path) await mailbox.mailboxOpen(path, { readOnly: true })
}

export async function openToChange(mailbox: ImapFlow, path: string): Promise<void> {
  await mailbox.mailboxOpen(path)
}

// GMAIL§3
export async function uidsOf(mailbox: ImapFlow, query: SearchObject): Promise<number[]> {
  const found = await mailbox.search(query, { uid: true })
  if (!found) throw new MailTrouble('other', 'SEARCH')
  return found.sort((a, b) => a - b)
}

const ASKED_AT_ONCE = 500
const IDS_IN_ONE_SEARCH = 50

async function uidsOfAny(mailbox: ImapFlow, queries: SearchObject[]): Promise<number[]> {
  const uids: number[] = []
  for (let i = 0; i < queries.length; i += IDS_IN_ONE_SEARCH) {
    const some = queries.slice(i, i + IDS_IN_ONE_SEARCH)
    uids.push(...(await uidsOf(mailbox, some.length === 1 ? some[0] : { or: some })))
  }
  return uids
}

export const uidsOfIds = (mailbox: ImapFlow, ids: readonly string[]): Promise<number[]> =>
  uidsOfAny(
    mailbox,
    ids.map((emailId) => ({ emailId }))
  )

export const uidsOfThreads = (mailbox: ImapFlow, threadIds: readonly string[]): Promise<number[]> =>
  uidsOfAny(
    mailbox,
    threadIds.map((threadId) => ({ threadId }))
  )

export async function fetchInTurns(
  mailbox: ImapFlow,
  uids: number[],
  query: FetchQueryObject,
  takeATurn: (mails: FetchMessageObject[]) => void = () => {}
): Promise<FetchMessageObject[]> {
  const all: FetchMessageObject[] = []
  for (let i = 0; i < uids.length; i += ASKED_AT_ONCE) {
    const mails = await mailbox.fetchAll(uids.slice(i, i + ASKED_AT_ONCE), query, { uid: true })
    takeATurn(mails)
    all.push(...mails)
  }
  return all
}

export const datesOf = (mailbox: ImapFlow, uids: number[]): Promise<FetchMessageObject[]> =>
  fetchInTurns(mailbox, uids, { internalDate: true })

export const headsOf = (
  mailbox: ImapFlow,
  uids: number[],
  takeATurn?: (heads: FetchMessageObject[]) => void
): Promise<FetchMessageObject[]> =>
  fetchInTurns(
    mailbox,
    uids,
    {
      flags: true,
      envelope: true,
      internalDate: true,
      labels: true,
      threadId: true,
      bodyStructure: true
    },
    takeATurn
  )

export async function marksOf(
  mailbox: ImapFlow,
  uids: number[]
): Promise<Map<number, FetchMessageObject>> {
  const mails = await mailbox.fetchAll(uids, { flags: true, labels: true }, { uid: true })
  return new Map(mails.map((mail) => [mail.uid, mail]))
}

export type Mark = { flag: '\\Seen' } | { label: string }

export async function changeMark(
  mailbox: ImapFlow,
  uids: number[],
  mark: Mark,
  on: boolean
): Promise<void> {
  const change = on ? 'messageFlagsAdd' : 'messageFlagsRemove'
  await mailbox[change](uids, ['flag' in mark ? mark.flag : mark.label], {
    uid: true,
    useLabels: 'label' in mark
  })
}

// ADR-0070
export function checkItCanMove(mailbox: ImapFlow): void {
  if (!mailbox.capabilities.has('MOVE'))
    throw new Refused(
      'Gmail offers no safe way to move a mail just now, and Koloft never deletes one instead.'
    )
}

export async function moveTo(mailbox: ImapFlow, uids: number[], path: string): Promise<boolean> {
  checkItCanMove(mailbox)
  return !!(await mailbox.messageMove(uids, path, { uid: true }))
}

export async function namedInNewestSent(
  mailbox: ImapFlow,
  sentPath: string | undefined,
  own: string
): Promise<string> {
  if (!sentPath) return ''
  await openToRead(mailbox, sentPath)
  const newest = (await uidsOf(mailbox, { gmraw: `from:${own}` })).at(-1)
  const mail = newest && (await mailbox.fetchOne(String(newest), { envelope: true }, { uid: true }))
  const from = mail ? mail.envelope?.from?.[0] : undefined
  return (from?.address?.toLowerCase() === own.toLowerCase() && from.name) || ''
}

const REFERENCED_MAIL = /<[^<>\s]+>/g

export async function referencesOf(mailbox: ImapFlow, uid: number): Promise<string[]> {
  const mail = await mailbox.fetchOne(String(uid), { headers: ['references'] }, { uid: true })
  return (mail && mail.headers?.toString('latin1').match(REFERENCED_MAIL)) || []
}

const FIRST_AND_ONLY_PART = '1'

async function allOf(content: Readable | undefined): Promise<Buffer> {
  if (!content) throw new MailTrouble('other', 'GONE')
  const pieces: Buffer[] = []
  for await (const piece of content) pieces.push(piece as Buffer)
  return Buffer.concat(pieces)
}

async function bytesOf(
  mailbox: ImapFlow,
  uid: number,
  part: MessageStructureObject,
  maxBytes: number
): Promise<Buffer> {
  if (!part.size) return Buffer.alloc(0)
  const { content } = await mailbox.download(String(uid), part.part ?? FIRST_AND_ONLY_PART, {
    uid: true,
    maxBytes,
    chunkSize: FETCH_AT_ONCE_BYTES,
    decodeText: false
  })
  return allOf(content)
}

const CHARSET_NAMED_IN_HTML = /<meta[^>]{0,200}charset\s{0,9}=[\s"']{0,9}([\w-]+)/i
const SAYS_NOTHING_OF_THE_CHARSET = /^\s*((us-)?ascii)?\s*$/i
const WHERE_HTML_NAMES_IT_BYTES = 4096

function inCharset(
  { bytes, cut }: { bytes: Buffer; cut: boolean },
  charset: string,
  strict = false
): string | undefined {
  try {
    return new TextDecoder(charset, { fatal: strict }).decode(bytes, { stream: cut })
  } catch {
    return undefined
  }
}

function decoded(fetched: { bytes: Buffer; cut: boolean }, part: MessageStructureObject): string {
  const start = fetched.bytes.toString('latin1', 0, WHERE_HTML_NAMES_IT_BYTES)
  const declared = part.parameters?.charset ?? ''
  const named = SAYS_NOTHING_OF_THE_CHARSET.test(declared)
    ? part.type === 'text/html' && CHARSET_NAMED_IN_HTML.exec(start)?.[1]
    : declared
  return (
    (named ? inCharset(fetched, named) : undefined) ??
    inCharset(fetched, 'utf-8', true) ??
    inCharset(fetched, 'windows-1252')!
  )
}

export async function textOf(
  mailbox: ImapFlow,
  uid: number,
  part: MessageStructureObject
): Promise<{ text: string; cut: boolean }> {
  const got = await bytesOf(mailbox, uid, part, TEXT_MAX_BYTES + 1)
  const cut = got.length > TEXT_MAX_BYTES
  return { text: decoded({ bytes: got.subarray(0, TEXT_MAX_BYTES), cut }, part), cut }
}

const TEXTS_FETCHED_AT_ONCE = 25

const fromQuotedPrintable = (bytes: Buffer): Buffer =>
  Buffer.from(
    bytes
      .toString('latin1')
      .replace(/=[ \t]*\r?\n|=[0-9a-f]?$/gi, '')
      .replace(/=([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))),
    'latin1'
  )

function unpacked(bytes: Buffer, { encoding }: MessageStructureObject): Buffer {
  const how = encoding?.toLowerCase()
  if (how === 'base64') return Buffer.from(bytes.toString('latin1'), 'base64')
  return how === 'quoted-printable' ? fromQuotedPrintable(bytes) : bytes
}

export interface TextsWanted {
  uid: number
  parts: MessageStructureObject[]
}

// GMAIL§6
export const shareOfOneText = (maxBytesOfAMail: number, parts: MessageStructureObject[]): number =>
  Math.ceil(maxBytesOfAMail / parts.length)

export async function startsOfTexts(
  mailbox: ImapFlow,
  wanted: TextsWanted[],
  maxBytesOfAMail: number,
  take: (one: TextsWanted, texts: string[]) => Promise<void>
): Promise<void> {
  const numbersOf = ({ parts }: TextsWanted): string[] =>
    parts.map(({ part }) => part ?? FIRST_AND_ONLY_PART)
  const alike = groupedBy(
    wanted.filter(({ parts }) => parts.length),
    (one) => numbersOf(one).join(' ')
  )
  for (const group of alike.values()) {
    const numbers = numbersOf(group[0])
    const maxLength = shareOfOneText(maxBytesOfAMail, group[0].parts)
    for (let i = 0; i < group.length; i += TEXTS_FETCHED_AT_ONCE) {
      const some = group.slice(i, i + TEXTS_FETCHED_AT_ONCE)
      const mails = await mailbox.fetchAll(
        some.map(({ uid }) => uid),
        { bodyParts: numbers.map((key) => ({ key, maxLength })) },
        { uid: true }
      )
      const byUid = new Map(
        mails.filter((mail) => mail.bodyParts).map((mail) => [mail.uid, mail.bodyParts])
      )
      for (const one of some) {
        const fetched = byUid.get(one.uid)
        if (!fetched) throw new MailTrouble('other', 'GONE')
        const texts = one.parts.map((part, n) => {
          const bytes = fetched.get(numbers[n]) || Buffer.alloc(0)
          return decoded({ bytes: unpacked(bytes, part), cut: bytes.length >= maxLength }, part)
        })
        await take(one, texts)
      }
    }
  }
}

export async function attachmentBytes(
  mailbox: ImapFlow,
  uid: number,
  part: MessageStructureObject,
  maxBytes: number
): Promise<Buffer | 'too-large'> {
  const bytes = await bytesOf(mailbox, uid, part, maxBytes + 1)
  return bytes.length > maxBytes ? 'too-large' : bytes
}

export async function wholeMail(
  mailbox: ImapFlow,
  uid: number,
  maxBytes: number
): Promise<Buffer | 'too-large'> {
  const { content } = await mailbox.download(String(uid), undefined, {
    uid: true,
    maxBytes: maxBytes + 1,
    chunkSize: FETCH_AT_ONCE_BYTES
  })
  const bytes = await allOf(content)
  return bytes.length > maxBytes ? 'too-large' : bytes
}
