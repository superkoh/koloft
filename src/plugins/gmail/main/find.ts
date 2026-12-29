import type { FetchMessageObject, ImapFlow } from 'imapflow'
import type { ConnectorRunResult, WriteConfirmationPreview } from '@core/connector'
import { MAIL_FOLDERS, type MailFolder } from './args'
import {
  Refused,
  headsOf,
  openToRead,
  textOf,
  uidsOf,
  type FolderPaths,
  type GmailFolder,
  type MailKey
} from './mailbox'
import { partsOf, textFromHtml } from './readable'
import { realAddress } from './seen'

export const NAME_IN_GMAIL: Record<GmailFolder, string> = {
  mail: 'All Mail',
  spam: 'Spam',
  trash: 'Trash',
  drafts: 'Drafts',
  sent: 'Sent Mail'
}

export const showInImap = (folders: readonly GmailFolder[]): string =>
  `Gmail hides ${folders.map((f) => `"${NAME_IN_GMAIL[f]}"`).join(' and ')} from mail programs. Ask the owner to open Gmail in a browser, then Settings ▸ See all settings ▸ Labels, and tick "Show in IMAP" next to ${folders.map((f) => NAME_IN_GMAIL[f]).join(' and ')}.`

export const refusal = (text: string): ConnectorRunResult => ({
  ok: false,
  text: `koloft: ${text}`
})

export interface Prepared {
  preview: Omit<WriteConfirmationPreview, 'accountLabel'>
  run(key: MailKey, until: AbortSignal): Promise<ConnectorRunResult>
  usesTheMailbox: boolean
}

export interface FoundMail {
  mail: FetchMessageObject
  folder: MailFolder
}

export const senderOf = (mail: FetchMessageObject): string =>
  realAddress(mail.envelope?.from?.[0]?.address) ?? 'an address Koloft cannot read'

export const hiddenFolders = (paths: FolderPaths): MailFolder[] =>
  MAIL_FOLDERS.filter((f) => !paths[f])
export const openFolders = (paths: FolderPaths): MailFolder[] =>
  MAIL_FOLDERS.filter((f) => paths[f])

export function pathOf(paths: FolderPaths, folder: GmailFolder): string {
  const path = paths[folder]
  if (!path) throw new Refused(`${showInImap([folder])} Nothing was done.`)
  return path
}

export async function findMail(
  mailbox: ImapFlow,
  paths: FolderPaths,
  id: string
): Promise<FoundMail> {
  for (const folder of openFolders(paths)) {
    await openToRead(mailbox, paths[folder]!)
    const [uid] = await uidsOf(mailbox, { emailId: id })
    const [mail] = uid ? await headsOf(mailbox, [uid]) : []
    if (mail) return { mail, folder }
  }
  const hidden = hiddenFolders(paths)
  throw new Refused(
    `there is no mail with the id ${id}.${hidden.length ? ` ${showInImap(hidden)}` : ''}`
  )
}

export interface MailBody {
  text: string
  hidSome: boolean
  cut: boolean
}

export async function bodyOf(
  mailbox: ImapFlow,
  mail: FetchMessageObject,
  parts = partsOf(mail.bodyStructure).texts,
  everything = false
): Promise<MailBody> {
  const body: MailBody = { text: '', hidSome: false, cut: false }
  for (const part of parts) {
    const { text, cut } = await textOf(mailbox, mail.uid, part)
    const shown =
      part.type === 'text/html'
        ? await textFromHtml(text, everything)
        : { text, hidSome: false, cut: false }
    body.text += `${body.text && '\n\n'}${shown.text}`
    body.hidSome ||= shown.hidSome
    body.cut ||= cut || shown.cut
  }
  return body
}
