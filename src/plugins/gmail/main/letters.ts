import type { FetchMessageObject, ImapFlow, MessageAddressObject } from 'imapflow'
import path from 'path'
import type { ConnectorRunContext, ConnectorRunResult } from '@core/connector'
import { errorText } from '@core/errorText'
import type { LetterCommand, LetterKind, Recipients } from './args'
import {
  ATTACHED_MAX_BYTES,
  GMAIL_SENDS_TO_AT_MOST,
  GMAIL_TAKES_AT_MOST_BYTES,
  answerSubject,
  asSentNow,
  attachedLine,
  mailBytes,
  nameToSend,
  type AttachedFile,
  type Letter
} from './compose'
import { NAME_IN_GMAIL, bodyOf, findMail, pathOf, refusal, senderOf, type Prepared } from './find'
import {
  MailTrouble,
  Refused,
  attachmentBytes,
  checkItCanMove,
  folderPaths,
  headsOf,
  moveTo,
  namedInNewestSent,
  openToChange,
  openToRead,
  referencesOf,
  sendWhole,
  uidsOf,
  wholeMail,
  withMailbox,
  type FolderPaths,
  type GmailServers,
  type MailKey
} from './mailbox'
import { attachmentName, partsOf, sizeAsAFile, whenOf } from './readable'
import { allCanBeSeen, asSeen, asSeenOnOneLine, readable, realAddress } from './seen'

const TOO_MUCH = `the attachments are larger than ${ATTACHED_MAX_BYTES / 1_000_000} MB together, and Gmail takes no more. Nothing was done.`

const WHY_NOT_READ: [code: RegExp, why: string][] = [
  [/KOLOFT_NOT_FILE|EISDIR/, 'it is not a regular file'],
  [/KOLOFT_GONE|ENOENT|ENOTDIR/, 'it is not there'],
  [/KOLOFT_NO_PERM|EACCES|EPERM/, 'Koloft may not read it'],
  [/KOLOFT_UNREACHABLE/, 'its machine did not answer']
]

function whereItIs(name: string, { cwd, session }: ConnectorRunContext['caller']): string {
  const at = path.posix.resolve(cwd, name)
  const inSession = path.posix.relative(session.cwd, at)
  return inSession.startsWith('..') ? at : inSession
}

export async function filesToAttach(
  names: readonly string[],
  { files, caller }: ConnectorRunContext
): Promise<AttachedFile[]> {
  const read: AttachedFile[] = []
  let total = 0
  for (const name of names) {
    const bytes = await files.read(name).catch((error: unknown) => {
      const code = errorText(error)
      if (code.includes('KOLOFT_TOO_LARGE')) throw new Refused(TOO_MUCH)
      const why = WHY_NOT_READ.find(([known]) => known.test(code))?.[1] ?? 'it could not be read'
      throw new Refused(`${asSeenOnOneLine(name)} was not attached: ${why}. Nothing was done.`)
    })
    total += bytes.length
    if (total > ATTACHED_MAX_BYTES) throw new Refused(TOO_MUCH)
    read.push({ name: nameToSend(name), from: asSeenOnOneLine(whereItIs(name, caller)), bytes })
  }
  return read
}

function addressesIn(
  people: MessageAddressObject[] | undefined,
  what: string,
  instead: string
): string[] {
  return (people ?? [])
    .filter((person) => person.address)
    .map((person) => {
      const address = realAddress(person.address)
      if (!address)
        throw new Refused(
          `the ${what} holds an address Koloft cannot use: "${asSeenOnOneLine(person.address!)}". ${instead} Nothing was done.`
        )
      return address
    })
}

const same = (a: string) => (b: string) => a.toLowerCase() === b.toLowerCase()

function onceEach(all: Recipients, but: string): Recipients {
  const taken = [but]
  const fresh = (list: string[]): string[] =>
    list.filter((address) => !taken.some(same(address)) && taken.push(address))
  return { to: fresh(all.to), cc: fresh(all.cc), bcc: fresh(all.bcc) }
}

function whoAnswersGoTo(mail: FetchMessageObject, all: boolean, own: string): Recipients {
  const { from, replyTo, to, cc } = mail.envelope ?? {}
  const pickByHand = 'Use koloft gmail send with the right address.'
  const wanted = replyTo?.some((person) => person.address) ? replyTo : from
  const sender = addressesIn(wanted, 'mail', pickByHand)
  if (sender.length === 0)
    throw new Refused(`this mail names nobody to answer. ${pickByHand} Nothing was done.`)
  const itself: Recipients = { to: [...new Set(sender)], cc: [], bcc: [] }
  const isOwnMail = sender.every(same(own))
  if (!all && !isOwnMail) return itself
  const others = onceEach(
    {
      to: [...sender, ...addressesIn(to, 'mail', pickByHand)],
      cc: all ? addressesIn(cc, 'mail', pickByHand) : [],
      bcc: []
    },
    own
  )
  return others.to.length + others.cc.length ? others : itself
}

async function forwarded(
  mailbox: ImapFlow,
  mail: FetchMessageObject,
  room: number
): Promise<{ text: string; files: AttachedFile[] }> {
  const { text, cut } = await bodyOf(mailbox, mail)
  if (cut) throw new Refused('this mail is too long to forward whole. Nothing was done.')
  const files: AttachedFile[] = []
  for (const part of partsOf(mail.bodyStructure).attachments) {
    const bytes = await attachmentBytes(mailbox, mail.uid, part, room)
    if (bytes === 'too-large') throw new Refused(TOO_MUCH)
    room -= bytes.length
    files.push({ name: nameToSend(attachmentName(part)), type: part.type.toLowerCase(), bytes })
  }
  const { to, subject } = mail.envelope ?? {}
  const sentTo = (to ?? []).flatMap((person) => realAddress(person.address) ?? [])
  return {
    text: [
      '---------- Forwarded message ---------',
      `From: ${senderOf(mail)}`,
      `Date: ${whenOf(mail)}`,
      `Subject: ${asSeenOnOneLine(subject ?? '')}`,
      `To: ${sentTo.join(', ')}`,
      '',
      asSeen(readable(text))
    ].join('\n'),
    files
  }
}

const MESSAGE_ID = /^<[^<>\s]+>$/

interface Written {
  letter: Letter
  action: string
  draftAction: string
  cameFrom?: string
}

async function writeLetter(
  mailbox: ImapFlow,
  paths: FolderPaths,
  kind: LetterKind,
  common: Pick<Letter, 'from' | 'words' | 'files'>
): Promise<Omit<Written, 'letter'> & { letter: Omit<Letter, 'sentAs'> }> {
  const draftAction = 'Save a draft'
  if (kind.kind === 'new')
    return { letter: { ...common, ...kind }, action: 'Send a mail', draftAction }
  const { mail } = await findMail(mailbox, paths, kind.id)
  const { subject, messageId } = mail.envelope ?? {}
  if (kind.kind === 'forward') {
    const attached = common.files.reduce((sum, file) => sum + file.bytes.length, 0)
    const original = await forwarded(mailbox, mail, ATTACHED_MAX_BYTES - attached)
    return {
      letter: {
        ...common,
        ...kind,
        subject: answerSubject('Fwd', subject),
        words: `${common.words && `${common.words}\n\n`}${original.text}`,
        files: [...common.files, ...original.files]
      },
      action: `Forward a mail from ${senderOf(mail)}`,
      draftAction
    }
  }
  const people = whoAnswersGoTo(mail, kind.all, common.from)
  const from = senderOf(mail)
  const everyone = [...people.to, ...people.cc].join(', ')
  return {
    letter: {
      ...common,
      ...people,
      subject: answerSubject('Re', subject),
      answers: {
        ...(messageId && MESSAGE_ID.test(messageId) && { messageId }),
        references: await referencesOf(mailbox, mail.uid)
      }
    },
    action: `Reply to ${everyone}`,
    draftAction: `Save a draft reply to ${everyone}`,
    ...(!people.to.some(same(from)) && { cameFrom: from })
  }
}

function targetOf(
  { to, cc, bcc, sentAs, subject }: Omit<Letter, 'from' | 'words' | 'files'>,
  { cameFrom, answersTo = [] }: { cameFrom?: string; answersTo?: string[] } = {}
): string {
  const parts = [
    to.length && `To: ${to.join(', ')}`,
    cameFrom && `Not the sender: the mail came from ${cameFrom}`,
    cc.length && `Cc: ${cc.join(', ')}`,
    bcc.length && `Bcc: ${bcc.join(', ')}`,
    sentAs && `Sent as: ${sentAs}`,
    answersTo.length && `Answers go to: ${answersTo.join(', ')}`,
    `Subject: ${subject || '(no subject)'}`
  ]
  return parts.filter(Boolean).join(' · ')
}

const NOTHING_SENT = 'Nothing was sent.'

export async function sendIt(
  servers: GmailServers,
  key: MailKey,
  mail: { to: string[]; bytes: Buffer },
  until: AbortSignal
): Promise<ConnectorRunResult> {
  const ended = await sendWhole(servers.smtp, key, mail, until)
  if (ended.how === 'refused')
    return refusal(`Gmail did not take this mail (${asSeenOnOneLine(ended.why)}). ${NOTHING_SENT}`)
  if (ended.how === 'cut-off')
    return refusal(
      `the connection to Gmail ended before the whole mail was there. ${NOTHING_SENT} With large attachments the time may have run out.`
    )
  if (ended.how === 'no-answer')
    return refusal(
      'Gmail had the whole mail but gave no answer, so it may have been sent. Look in Sent before you do anything else: koloft gmail search "in:sent newer_than:1d". Do not send it again if it is there.'
    )
  if (ended.refused.length)
    return refusal(
      `the mail was sent to ${ended.got.join(', ')}, but Gmail refused ${ended.refused.join(', ')} (${asSeenOnOneLine(ended.why)}), so it did not go there. Do not send it again to those who got it.`
    )
  return { ok: true, text: `Sent to ${ended.got.join(', ')}.` }
}

async function saveDraft(
  servers: GmailServers,
  key: MailKey,
  bytes: Buffer,
  until: AbortSignal
): Promise<ConnectorRunResult> {
  let handing = false
  let saved = false
  try {
    return await withMailbox(
      servers.imap,
      key,
      async (mailbox) => {
        const drafts = pathOf(await folderPaths(mailbox), 'drafts')
        handing = true
        const { uid } = (await mailbox.append(drafts, bytes, ['\\Draft', '\\Seen'])) || {}
        saved = true
        await openToRead(mailbox, drafts)
        const [draft] = uid ? await headsOf(mailbox, [uid]) : []
        return {
          ok: true,
          text: draft?.emailId
            ? `Saved as draft ${draft.emailId}. To send it as it is: koloft gmail send-draft ${draft.emailId}`
            : 'Saved in Drafts.'
        }
      },
      until
    )
  } catch (error) {
    if (saved) return { ok: true, text: 'Saved in Drafts.' }
    if (!handing || !(error instanceof MailTrouble)) throw error
    return refusal(
      error.why === 'unreachable'
        ? 'the connection to Gmail ended, so the draft may have been saved. Look in Drafts before you try again: koloft gmail search "in:drafts newer_than:1d".'
        : `Gmail did not save the draft (${error.code}). Nothing was saved.`
    )
  }
}

function checkNotTooMany(people: string[]): void {
  if (people.length > GMAIL_SENDS_TO_AT_MOST)
    throw new Refused(
      `this mail goes to ${people.length} addresses, and Gmail takes at most ${GMAIL_SENDS_TO_AT_MOST} for one mail. Nothing was done.`
    )
}

export async function prepareLetter(
  servers: GmailServers,
  mailbox: ImapFlow,
  command: LetterCommand,
  files: AttachedFile[],
  own: string
): Promise<Prepared> {
  const paths = await folderPaths(mailbox)
  if (command.asDraft) pathOf(paths, 'drafts')
  const written = await writeLetter(mailbox, paths, command.letter, {
    from: own,
    words: asSeen(command.words),
    files
  })
  const sentAs = asSeenOnOneLine(await namedInNewestSent(mailbox, paths.sent, own))
  const letter: Letter = { ...written.letter, sentAs }
  const bytes = await mailBytes(letter, { withBcc: command.asDraft })
  if (bytes.length > GMAIL_TAKES_AT_MOST_BYTES) throw new Refused(TOO_MUCH)
  const to = [...letter.to, ...letter.cc, ...letter.bcc]
  checkNotTooMany(to)
  return {
    preview: {
      actionSummary: command.asDraft ? written.draftAction : written.action,
      target: targetOf(letter, written),
      body: letter.words,
      attachments: letter.files.map((file) =>
        attachedLine(file.from ?? file.name, file.bytes.length)
      )
    },
    usesTheMailbox: command.asDraft,
    run: (key, until) =>
      command.asDraft
        ? saveDraft(servers, key, bytes, until)
        : sendIt(servers, key, { to, bytes }, until)
  }
}

async function draftBytes(mailbox: ImapFlow, uid: number): Promise<Buffer> {
  const bytes = await wholeMail(mailbox, uid, GMAIL_TAKES_AT_MOST_BYTES)
  if (bytes === 'too-large')
    throw new Refused('this draft is larger than Gmail takes. Nothing was sent.')
  return bytes
}

async function uidOfDraft(mailbox: ImapFlow, path: string, id: string): Promise<number> {
  await openToRead(mailbox, path)
  const [uid] = await uidsOf(mailbox, { emailId: id })
  if (!uid) throw new Refused(`there is no draft with the id ${id}. ${NOTHING_SENT}`)
  return uid
}

const NOT_ALL_CAN_BE_SHOWN =
  'this draft holds text that Koloft cannot show the owner, so it cannot ask about it. The owner can send it in Gmail. Nothing was sent.'

const BOLD = /(?<![\w*])\*(\S(?:[^*\n]*\S)?)\*(?![\w*])/g
const LINK = /[<(]((?:https?|mailto):[^\s<>()]+)[>)]/g
const QUOTED = /^(> ?)+/gm

const apartFromMarks = (text: string): string =>
  text.replace(QUOTED, '').replace(BOLD, '$1').replace(LINK, '$1').replace(/\s+/g, ' ').trim()

async function wholeTextOfDraft(mailbox: ImapFlow, mail: FetchMessageObject): Promise<string> {
  const { texts, otherVersions, attachments } = partsOf(mail.bodyStructure)
  const shown = await bodyOf(mailbox, mail, texts, true)
  const other = await bodyOf(mailbox, mail, otherVersions, true)
  const { from, subject } = mail.envelope ?? {}
  const all = [
    shown.text,
    other.text,
    subject ?? '',
    from?.[0]?.name ?? '',
    ...attachments.map(attachmentName)
  ]
  if (shown.hidSome || shown.cut || other.hidSome || other.cut || !all.every(allCanBeSeen))
    throw new Refused(NOT_ALL_CAN_BE_SHOWN)
  const text = readable(shown.text)
  return !other.text.trim() || apartFromMarks(other.text) === apartFromMarks(shown.text)
    ? text
    : `${text}\n\n[Some mail programs show this version instead:]\n\n${readable(other.text)}`
}

const CHANGED_SINCE =
  'the draft is not the same any more as the one the owner allowed. Nothing was sent. Run the command again to ask about the new one.'

export async function prepareDraftToSend(
  servers: GmailServers,
  mailbox: ImapFlow,
  id: string,
  own: string
): Promise<Prepared> {
  const paths = await folderPaths(mailbox)
  const drafts = pathOf(paths, 'drafts')
  const trash = pathOf(paths, 'trash')
  checkItCanMove(mailbox)
  const uid = await uidOfDraft(mailbox, drafts, id)
  const asked = await draftBytes(mailbox, uid)
  const [mail] = await headsOf(mailbox, [uid])
  if (!mail) throw new Refused(`there is no draft with the id ${id}. ${NOTHING_SENT}`)
  const { from, replyTo, to, cc, bcc, subject } = mail.envelope ?? {}
  const inDraft = (people: MessageAddressObject[] | undefined): string[] =>
    addressesIn(people, 'draft', 'The owner can correct it in Gmail.')
  const people: Recipients = { to: inDraft(to), cc: inDraft(cc), bcc: inDraft(bcc) }
  const everyone = [...new Set([...people.to, ...people.cc, ...people.bcc])]
  if (everyone.length === 0)
    throw new Refused(`this draft names nobody to send it to. ${NOTHING_SENT}`)
  checkNotTooMany(everyone)
  const body = await wholeTextOfDraft(mailbox, mail)
  const sender = senderOf(mail)
  const name = asSeenOnOneLine(from?.[0]?.name ?? '')
  const answersTo = inDraft(replyTo).filter((address) => !same(sender)(address))
  const sentAs = same(sender)(own) ? name : `${name} ${sender}`.trim()
  const attachments = partsOf(mail.bodyStructure).attachments.map((part) =>
    attachedLine(asSeenOnOneLine(attachmentName(part)), sizeAsAFile(part))
  )
  const sameStill = (key: MailKey, until: AbortSignal): Promise<boolean> =>
    withMailbox(
      servers.imap,
      key,
      async (again) => {
        await openToRead(again, drafts)
        const [now] = await uidsOf(again, { emailId: id })
        const bytes = now ? await wholeMail(again, now, GMAIL_TAKES_AT_MOST_BYTES) : undefined
        return Buffer.isBuffer(bytes) && bytes.equals(asked)
      },
      until
    )
  const putAway = (key: MailKey, until: AbortSignal): Promise<boolean> =>
    withMailbox(
      servers.imap,
      key,
      async (again) => {
        await openToChange(again, drafts)
        const [now] = await uidsOf(again, { emailId: id })
        return !now || moveTo(again, [now], trash)
      },
      until
    ).catch(() => false)
  return {
    preview: {
      actionSummary: 'Send a draft',
      target: targetOf(
        { ...people, sentAs, subject: asSeenOnOneLine(subject ?? '') },
        { answersTo }
      ),
      body,
      attachments
    },
    usesTheMailbox: true,
    async run(key, until) {
      if (!(await sameStill(key, until))) return refusal(CHANGED_SINCE)
      const sent = await sendIt(servers, key, { to: everyone, bytes: asSentNow(asked, own) }, until)
      if (!sent.ok || (await putAway(key, until))) return sent
      return {
        ok: false,
        text: `${sent.text} The draft could not be moved to ${NAME_IN_GMAIL.trash}, so it is still in Drafts. Do not send it again.`
      }
    }
  }
}
