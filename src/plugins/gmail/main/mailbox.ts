// ADR-0070
import type {
  FetchMessageObject,
  ImapFlow,
  ImapFlowError,
  MessageStructureObject,
  SearchObject
} from 'imapflow'
import type { MailFolder } from './args'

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

export type SignInTrouble = 'refused' | 'unreachable' | 'other'

export class MailTrouble extends Error {
  constructor(
    readonly why: SignInTrouble,
    readonly code: string
  ) {
    super(`koloft: Gmail gave no answer Koloft can use (${code}).`)
  }
}

const CONNECT_WITHIN_MS = 12_000
const SILENT_FOR_TOO_LONG_MS = 20_000
const FETCH_AT_ONCE_BYTES = 1024 * 1024
const TEXT_MAX_BYTES = 1024 * 1024

const ROLE_OF: Record<MailFolder, string> = { mail: '\\All', spam: '\\Junk', trash: '\\Trash' }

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
  work: (mailbox: ImapFlow) => Promise<T>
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
  try {
    await mailbox.connect()
    return await work(mailbox)
  } catch (error) {
    throw troubleOf(error)
  } finally {
    await mailbox.logout().catch(() => {})
    mailbox.close()
  }
}

export async function signInToSend(server: MailServer, { address, key }: MailKey): Promise<void> {
  const { createTransport } = await import('nodemailer')
  const sender = createTransport({
    ...server,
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

// GMAIL§2
export async function folderPaths(mailbox: ImapFlow): Promise<Partial<Record<MailFolder, string>>> {
  const listed = await mailbox.list()
  const pathOf = (folder: MailFolder): string | undefined =>
    listed.find((f) => f.specialUse === ROLE_OF[folder] && f.specialUseSource === 'extension')?.path
  return { mail: pathOf('mail'), spam: pathOf('spam'), trash: pathOf('trash') }
}

export async function openToRead(mailbox: ImapFlow, path: string): Promise<void> {
  await mailbox.mailboxOpen(path, { readOnly: true })
}

// GMAIL§3
export async function uidsOf(mailbox: ImapFlow, query: SearchObject): Promise<number[]> {
  const found = await mailbox.search(query, { uid: true })
  if (!found) throw new MailTrouble('other', 'SEARCH')
  return found.sort((a, b) => a - b)
}

export function headsOf(mailbox: ImapFlow, uids: number[]): Promise<FetchMessageObject[]> {
  return mailbox.fetchAll(
    uids,
    {
      flags: true,
      envelope: true,
      internalDate: true,
      labels: true,
      threadId: true,
      bodyStructure: true
    },
    { uid: true }
  )
}

const FIRST_AND_ONLY_PART = '1'

async function bytesOf(
  mailbox: ImapFlow,
  uid: number,
  part: MessageStructureObject,
  maxBytes: number,
  decodeText: boolean
): Promise<Buffer> {
  const { content } = await mailbox.download(String(uid), part.part ?? FIRST_AND_ONLY_PART, {
    uid: true,
    maxBytes,
    chunkSize: FETCH_AT_ONCE_BYTES,
    decodeText
  })
  if (!content) throw new MailTrouble('other', 'GONE')
  const pieces: Buffer[] = []
  for await (const piece of content) pieces.push(piece as Buffer)
  return Buffer.concat(pieces)
}

export async function textOf(
  mailbox: ImapFlow,
  uid: number,
  part: MessageStructureObject
): Promise<{ text: string; cut: boolean }> {
  if (!part.size) return { text: '', cut: false }
  const bytes = await bytesOf(mailbox, uid, part, TEXT_MAX_BYTES, true)
  return { text: bytes.toString('utf8'), cut: bytes.length >= TEXT_MAX_BYTES }
}

export async function attachmentBytes(
  mailbox: ImapFlow,
  uid: number,
  part: MessageStructureObject,
  maxBytes: number
): Promise<Buffer | 'too-large'> {
  if (!part.size) return Buffer.alloc(0)
  const bytes = await bytesOf(mailbox, uid, part, maxBytes + 1, false)
  return bytes.length > maxBytes ? 'too-large' : bytes
}
