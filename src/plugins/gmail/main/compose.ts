import crypto from 'crypto'
import type { Recipients } from './args'
import { roughSize } from './readable'
import { asSeenOnOneLine } from './seen'

export const ATTACHED_MAX_BYTES = 25_000_000
// GMAIL§5
export const GMAIL_TAKES_AT_MOST_BYTES = 35_651_584
export const GMAIL_SENDS_TO_AT_MOST = 100

export interface AttachedFile {
  name: string
  from?: string
  bytes: Buffer
  type?: string
}

export interface Letter extends Recipients {
  from: string
  sentAs: string
  subject: string
  words: string
  files: AttachedFile[]
  answers?: { messageId?: string; references: string[] }
}

const LONGEST_FILE_NAME = 150

export function nameToSend(raw: string): string {
  const name = asSeenOnOneLine(raw.split(/[\\/]/).pop() ?? '')
  return name.slice(-LONGEST_FILE_NAME) || 'attachment'
}

export const attachedLine = (name: string, bytes: number): string => `${name} (${roughSize(bytes)})`

const ONE_FILE = /^(application|audio|font|image|model|text|video)\/[\w.+-]+$/
const REFERENCES_KEPT = 20

export async function mailBytes(
  letter: Letter,
  { withBcc }: { withBcc: boolean }
): Promise<Buffer> {
  const [{ default: MailComposer }, { detectMimeType }] = await Promise.all([
    import('nodemailer/lib/mail-composer'),
    import('nodemailer/lib/mime-funcs')
  ])
  const typeOf = ({ name, type }: AttachedFile): string => {
    const named = type ?? detectMimeType(name)
    return ONE_FILE.test(named) ? named : 'application/octet-stream'
  }
  const { messageId, references = [] } = letter.answers ?? {}
  const mail = new MailComposer({
    from: { name: letter.sentAs, address: letter.from },
    to: letter.to,
    cc: letter.cc,
    bcc: letter.bcc,
    subject: letter.subject,
    text: letter.words,
    ...(messageId && {
      inReplyTo: messageId,
      references: [...references.slice(-REFERENCES_KEPT), messageId]
    }),
    attachments: letter.files.map((file) => ({
      filename: file.name,
      content: file.bytes,
      contentType: typeOf(file),
      contentDisposition: 'attachment'
    })),
    newline: '\r\n',
    disableFileAccess: true,
    disableUrlAccess: true
  }).compile()
  mail.keepBcc = withBcc
  return mail.build()
}

const HEADER_FIELD = /[^\r\n]*(?:\r?\n[ \t][^\r\n]*)*\r?\n/g

const WRITTEN_ANEW = /^((resent-)?bcc|date|message-id)[ \t]*:/i

export function asSentNow(mail: Buffer, own: string): Buffer {
  const text = mail.toString('latin1')
  const blank = /^\r?\n|\r?\n\r?\n/.exec(text)
  const end = blank ? blank.index + blank[0].length : text.length
  const header = text
    .slice(0, end)
    .replace(HEADER_FIELD, (field) => (WRITTEN_ANEW.test(field) ? '' : field))
  const anew = [
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomUUID()}@${own.split('@').at(-1)}>`,
    ''
  ].join('\r\n')
  return Buffer.concat([Buffer.from(anew + header, 'latin1'), mail.subarray(end)])
}

export function answerSubject(prefix: 'Re' | 'Fwd', subject: string | undefined): string {
  const line = asSeenOnOneLine(subject ?? '')
  const already = prefix === 'Re' ? /^re:/i : /^fwd?:/i
  return already.test(line) ? line : `${prefix}: ${line}`.trim()
}
