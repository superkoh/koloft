import type { FetchMessageObject, ImapFlow } from 'imapflow'
import type { ConnectorFeedContext } from '@core/connector'
import { LEAVES_WITHOUT_A_WORD, type InboxFeed, type WhyItIsGone } from '@core/inboxLine'
import type { GmailInboxSettings } from '../../shared/settings'
import { showInImap } from '../find'
import { groupedBy } from '../grouped'
import {
  Refused,
  folderPaths,
  headsOf,
  keyIn,
  openToRead,
  startsOfTexts,
  uidsOf,
  uidsOfThreads,
  withMailbox,
  type GmailServers
} from '../mailbox'
import { partsOf } from '../readable'
import {
  allSaidIn,
  isForwarded,
  mailIn,
  newestFirst,
  saysNothingNew,
  thingOf,
  withText,
  type Conversation,
  type Mail
} from './conversation'
import { ownWordsOf } from './ownWords'

const CONVERSATIONS_AT_MOST = 500
const READ_OF_ONE_MAIL_BYTES = 64 * 1024
const READ_WHEN_ITS_START_SAYS_NOTHING_BYTES = 1024 * 1024
const NO_LONGER_IN_THE_INBOX = 'No longer in your inbox'

export interface GmailFeedDeps {
  servers: GmailServers
  settings(): GmailInboxSettings
  allMailIsHidden(accountId: string, isHidden: boolean): void
}

interface Known {
  since: number
  uidValidity: bigint | undefined
  heads: Map<number, FetchMessageObject>
  words: Map<number, string>
  inTheInbox: Map<string, Conversation>
}

const thingId = (accountId: string, threadId: string): string => `${accountId}/${threadId}`
const threadOf = (id: string): string => id.slice(id.lastIndexOf('/') + 1)

export function gmailFeed({
  servers,
  settings,
  allMailIsHidden
}: GmailFeedDeps): InboxFeed<ConnectorFeedContext> {
  const known = new Map<string, Known>()

  async function openAllMail(mailbox: ImapFlow, accountId: string): Promise<bigint | undefined> {
    const { mail } = await folderPaths(mailbox)
    allMailIsHidden(accountId, !mail)
    if (!mail) throw new Refused(showInImap(['mail']))
    await openToRead(mailbox, mail)
    return mailbox.mailbox ? mailbox.mailbox.uidValidity : undefined
  }

  function knownOf(accountId: string, uidValidity: bigint | undefined): Known {
    const since = settings().accounts.find(({ id }) => id === accountId)?.since
    if (since === undefined) throw new Refused('This mailbox was turned off.')
    const before = known.get(accountId)
    if (before?.since === since && before.uidValidity === uidValidity) return before
    const fresh: Known = {
      since,
      uidValidity,
      heads: new Map(),
      words: new Map(),
      inTheInbox: new Map()
    }
    known.set(accountId, fresh)
    return fresh
  }

  // GMAIL§6
  async function conversationsIn(mailbox: ImapFlow, now: Known): Promise<Conversation[]> {
    const after = `after:${Math.floor(now.since / 1000)}`
    const inbox = new Set(await uidsOf(mailbox, { gmraw: `in:inbox ${after}` }))
    const sent = new Set(await uidsOf(mailbox, { gmraw: `in:sent ${after}` }))
    const found = new Set([...inbox, ...sent])
    for (const uid of now.heads.keys()) if (!found.has(uid)) now.heads.delete(uid)
    const unseen = [...found].filter((uid) => !now.heads.has(uid))
    const mails: Mail[] = []
    const heads = [...now.heads.values(), ...(await headsOf(mailbox, unseen))]
    for (const head of heads) {
      const mail = mailIn(head, sent.has(head.uid))
      if (!mail) continue
      now.heads.set(head.uid, head)
      mails.push(mail)
    }
    return [...groupedBy(mails, ({ head }) => head.threadId!)]
      .map(([threadId, all]) => ({ threadId, newestFirst: all.sort(newestFirst) }))
      .filter(({ newestFirst: all }) => all.some(({ uid }) => inbox.has(uid)))
      .sort((a, b) => newestFirst(a.newestFirst[0], b.newestFirst[0]))
  }

  async function readWords(mailbox: ImapFlow, now: Known, of: Conversation[]): Promise<void> {
    const wanted = of.flatMap(withText)
    const stillWanted = new Set(wanted.map(({ uid }) => uid))
    for (const uid of now.words.keys()) if (!stillWanted.has(uid)) now.words.delete(uid)
    for (const bytes of [READ_OF_ONE_MAIL_BYTES, READ_WHEN_ITS_START_SAYS_NOTHING_BYTES]) {
      const unread = wanted
        .filter(({ uid }) => !now.words.has(uid))
        .map(({ uid, head }) => ({ uid, parts: partsOf(head.bodyStructure).texts }))
      await startsOfTexts(mailbox, unread, bytes, async ({ uid, parts }, texts) => {
        const words = await ownWordsOf(parts, texts, isForwarded(now.heads.get(uid)!))
        const saysNothingYet = !words && parts.some(({ size = 0 }) => size > bytes)
        if (!saysNothingYet || bytes !== READ_OF_ONE_MAIL_BYTES) now.words.set(uid, words)
      })
    }
  }

  const wordsIn =
    ({ words }: Known) =>
    (uid: number): string =>
      words.get(uid) ?? ''

  return {
    look: ({ account, secret, signal, otherSourcesSendMailFrom }) =>
      withMailbox(
        servers.imap,
        keyIn(secret),
        async (mailbox) => {
          const now = knownOf(account.id, await openAllMail(mailbox, account.id))
          const all = await conversationsIn(mailbox, now)
          const waiting = all
            .filter((one) => !saysNothingNew(one, otherSourcesSendMailFrom))
            .slice(0, CONVERSATIONS_AT_MOST)
          await readWords(mailbox, now, waiting)
          signal.throwIfAborted()
          now.inTheInbox = new Map(all.map((one) => [one.threadId, one]))
          return {
            things: waiting.map((one) =>
              thingOf(one, thingId(account.id, one.threadId), account.label, wordsIn(now))
            )
          }
        },
        signal
      ),

    async goneBecause({ account, secret, signal, otherSourcesSendMailFrom }, ids) {
      const inTheInbox = known.get(account.id)?.inTheInbox
      const reasons: Record<string, WhyItIsGone> = {}
      const notFound: string[] = []
      for (const id of ids) {
        const conversation = inTheInbox?.get(threadOf(id))
        if (!conversation) notFound.push(id)
        else if (saysNothingNew(conversation, otherSourcesSendMailFrom))
          reasons[id] = LEAVES_WITHOUT_A_WORD
      }
      if (!notFound.length) return reasons
      const stillThere = await withMailbox(
        servers.imap,
        keyIn(secret),
        async (mailbox) => {
          await openAllMail(mailbox, account.id)
          const mails = await headsOf(mailbox, await uidsOfThreads(mailbox, notFound.map(threadOf)))
          return new Set(
            mails.filter((m) => m.labels?.has('\\Inbox') && mailIn(m, false)).map((m) => m.threadId)
          )
        },
        signal
      )
      for (const id of notFound)
        if (!stillThere.has(threadOf(id))) reasons[id] = NO_LONGER_IN_THE_INBOX
      return reasons
    },

    async readMore({ account }, id) {
      const now = known.get(account.id)
      const conversation = now?.inTheInbox.get(threadOf(id))
      return now && conversation ? allSaidIn(conversation, wordsIn(now)) : ''
    }
  }
}
