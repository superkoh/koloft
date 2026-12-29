import type { FetchMessageObject, ImapFlow } from 'imapflow'
import type { ConnectorRunResult } from '@core/connector'
import { MAIL_FOLDERS, type MailFolder, type Tidy, type TidyCommand } from './args'
import { NAME_IN_GMAIL, openFolders, pathOf, senderOf, type Prepared } from './find'
import {
  MailTrouble,
  Refused,
  changeMark,
  checkItCanMove,
  folderPaths,
  headsOf,
  marksOf,
  moveTo,
  openToChange,
  openToRead,
  ownLabels,
  uidsOfIds,
  withMailbox,
  type GmailServers,
  type MailKey,
  type Mark
} from './mailbox'
import { asSeenOnOneLine } from './seen'

const INBOX: Mark = { label: '\\Inbox' }
const SEEN: Mark = { flag: '\\Seen' }

type Change = { mark: Mark; on: boolean } | { moveInto: 'trash' | 'inbox' }

interface Way {
  asks: (mails: string) => string
  did: string
  where: readonly MailFolder[]
  change: (label: string) => Change
}

const WAYS: Record<Tidy, Way> = {
  archive: {
    asks: (mails) => `Archive ${mails}`,
    did: 'Archived',
    where: ['mail'],
    change: () => ({ mark: INBOX, on: false })
  },
  'to-inbox': {
    asks: (mails) => `Move ${mails} to the Inbox`,
    did: 'Moved to the Inbox:',
    where: ['mail'],
    change: () => ({ mark: INBOX, on: true })
  },
  'mark-read': {
    asks: (mails) => `Mark ${mails} as read`,
    did: 'Marked as read:',
    where: MAIL_FOLDERS,
    change: () => ({ mark: SEEN, on: true })
  },
  'mark-unread': {
    asks: (mails) => `Mark ${mails} as unread`,
    did: 'Marked as unread:',
    where: MAIL_FOLDERS,
    change: () => ({ mark: SEEN, on: false })
  },
  trash: {
    asks: (mails) => `Move ${mails} to Trash`,
    did: 'Moved to Trash:',
    where: ['mail', 'spam'],
    change: () => ({ moveInto: 'trash' })
  },
  untrash: {
    asks: (mails) => `Move ${mails} from Trash to the Inbox`,
    did: 'Moved to the Inbox:',
    where: ['trash'],
    change: () => ({ moveInto: 'inbox' })
  },
  label: {
    asks: (mails) => `Label ${mails}`,
    did: 'Labelled',
    where: ['mail'],
    change: (label) => ({ mark: { label }, on: true })
  },
  unlabel: {
    asks: (mails) => `Take a label off ${mails}`,
    did: 'Took the label off',
    where: ['mail'],
    change: (label) => ({ mark: { label }, on: false })
  }
}

const GMAILS_OWN_NAME = /^(\\|\[g[^\]]*mail\]|inbox$)/i

async function labelMeant(
  mailbox: ImapFlow,
  { how, label }: TidyCommand
): Promise<{ label: string; isNew: boolean }> {
  if (!label) return { label, isNew: false }
  if (asSeenOnOneLine(label) !== label || GMAILS_OWN_NAME.test(label))
    throw new Refused(
      `"${asSeenOnOneLine(label)}" cannot be the name of a label here. Nothing was done.`
    )
  const known = (await ownLabels(mailbox)).find((l) => l.toLowerCase() === label.toLowerCase())
  if (!known && how === 'unlabel')
    throw new Refused(
      `Gmail shows mail programs no label "${label}". Check its name. Nothing was done.`
    )
  return { label: known ?? label, isNew: !known }
}

const countOf = (n: number): string => `${n} ${n === 1 ? 'mail' : 'mails'}`

function dayOf(mail: FetchMessageObject): string {
  const at = new Date(mail.internalDate ?? NaN)
  if (Number.isNaN(at.getTime())) return 'no date'
  return at.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(at.getFullYear() !== new Date().getFullYear() && { year: 'numeric' })
  })
}

const SUBJECT_SHOWN = 120
const SENDERS_SHOWN = 2

const lineOf = (mail: FetchMessageObject): string =>
  [
    senderOf(mail),
    asSeenOnOneLine(mail.envelope?.subject ?? '').slice(0, SUBJECT_SHOWN) || '(no subject)',
    dayOf(mail)
  ].join(' · ')

function sendersOf(mails: FetchMessageObject[]): string {
  const senders = [...new Set(mails.map(senderOf))]
  const more = senders.length - SENDERS_SHOWN
  return more > 1
    ? `${senders.slice(0, SENDERS_SHOWN).join(', ')} and ${more} more`
    : senders.join(', ')
}

interface Picked {
  id: string
  uid: number
}

interface Plan {
  way: Way
  change: Change
  makesLabel?: string
  into?: string
  groups: { path: string; mails: Picked[] }[]
}

const CHANGED_AT_ONCE = 100

const holds = (mail: FetchMessageObject | undefined, mark: Mark): boolean =>
  'flag' in mark
    ? !!mail?.flags?.has(mark.flag)
    : [...(mail?.labels ?? [])].some((l) => l.toLowerCase() === mark.label.toLowerCase())

async function changeSome(
  mailbox: ImapFlow,
  { change, into }: Plan,
  uids: number[]
): Promise<(uid: number) => boolean> {
  if ('moveInto' in change) {
    const moved = await moveTo(mailbox, uids, into!)
    const left = await marksOf(mailbox, uids)
    return (uid) => moved && !left.has(uid)
  }
  await changeMark(mailbox, uids, change.mark, change.on)
  const now = await marksOf(mailbox, uids)
  return (uid) => now.has(uid) && holds(now.get(uid), change.mark) === change.on
}

async function carryOut(
  servers: GmailServers,
  key: MailKey,
  plan: Plan,
  until: AbortSignal
): Promise<ConnectorRunResult> {
  const all = plan.groups.flatMap((group) => group.mails.map((mail) => mail.id))
  const done = new Set<string>()
  const gone = new Set<string>()
  let began = false
  let trouble: MailTrouble | Refused | undefined
  try {
    await withMailbox(
      servers.imap,
      key,
      async (mailbox) => {
        if (plan.makesLabel) {
          began = true
          await mailbox.mailboxCreate(plan.makesLabel)
        }
        for (const { path, mails } of plan.groups) {
          await openToChange(mailbox, path)
          for (let i = 0; i < mails.length; i += CHANGED_AT_ONCE) {
            const some = mails.slice(i, i + CHANGED_AT_ONCE)
            const before = await marksOf(
              mailbox,
              some.map((mail) => mail.uid)
            )
            const there = some.filter((mail) => before.get(mail.uid)?.emailId === mail.id)
            for (const mail of some) if (!there.includes(mail)) gone.add(mail.id)
            if (there.length === 0) continue
            began = true
            const isDone = await changeSome(
              mailbox,
              plan,
              there.map((mail) => mail.uid)
            )
            for (const mail of there) if (isDone(mail.uid)) done.add(mail.id)
          }
        }
      },
      until
    )
  } catch (error) {
    if (!began || !(error instanceof MailTrouble || error instanceof Refused)) throw error
    trouble = error
  }
  if (done.size === all.length) return { ok: true, text: `${plan.way.did} ${countOf(all.length)}.` }
  const left = all.filter((id) => !done.has(id) && !gone.has(id))
  const why = !trouble
    ? 'Gmail did not do it for'
    : trouble instanceof Refused
      ? `${trouble.message} That is about`
      : trouble.why === 'unreachable'
        ? 'The connection to Gmail ended, so these may or may not be done, look before you try again'
        : `Gmail stopped with an error (${trouble.code}), so look at these before you try again`
  return {
    ok: false,
    text: [
      `${plan.way.did} ${done.size} of ${countOf(all.length)}.`,
      ...(gone.size ? [`No longer there: ${[...gone].join(' ')}.`] : []),
      ...(left.length ? [`${why}: ${left.join(' ')}.`] : [])
    ].join(' ')
  }
}

export async function prepareTidy(
  servers: GmailServers,
  mailbox: ImapFlow,
  command: TidyCommand
): Promise<Prepared> {
  const way = WAYS[command.how]
  const paths = await folderPaths(mailbox)
  const { label, isNew } = await labelMeant(mailbox, command)
  const change = way.change(label)
  if ('moveInto' in change) checkItCanMove(mailbox)
  const plan: Plan = {
    way,
    change,
    ...(isNew && { makesLabel: label }),
    ...('moveInto' in change && {
      into: change.moveInto === 'trash' ? pathOf(paths, 'trash') : 'INBOX'
    }),
    groups: []
  }
  const found = new Map<string, FetchMessageObject>()
  const where = openFolders(paths).filter((folder) => way.where.includes(folder))
  if (where.length === 0) pathOf(paths, way.where[0])
  for (const folder of where) {
    const missing = command.ids.filter((id) => !found.has(id))
    if (missing.length === 0) break
    await openToRead(mailbox, paths[folder]!)
    const uids = await uidsOfIds(mailbox, missing)
    const mails = uids.length ? await headsOf(mailbox, uids) : []
    const here = mails.filter((mail) => mail.emailId && missing.includes(mail.emailId))
    for (const mail of here) found.set(mail.emailId!, mail)
    if (here.length)
      plan.groups.push({
        path: paths[folder]!,
        mails: here.map((mail) => ({ id: mail.emailId!, uid: mail.uid }))
      })
  }
  const missing = command.ids.filter((id) => !found.has(id))
  if (missing.length)
    throw new Refused(
      `not found in ${where.map((folder) => NAME_IN_GMAIL[folder]).join(' or ')}: ${missing.join(' ')}. Nothing was done, to the other mails neither.`
    )
  const mails = command.ids.map((id) => found.get(id)!)
  const named = label && ` · Label: ${label}${isNew ? ' (new, Koloft makes it)' : ''}`
  return {
    preview: {
      actionSummary: way.asks(countOf(mails.length)),
      target: `From: ${sendersOf(mails)}${named}`,
      body: mails.map(lineOf).join('\n')
    },
    usesTheMailbox: true,
    run: (key, until) => carryOut(servers, key, plan, until)
  }
}
