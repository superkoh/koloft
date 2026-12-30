import type { FetchMessageObject, ImapFlow, MessageStructureObject } from 'imapflow'
import type { ConnectorFeedContext } from '@core/connector'
import { LEAVES_WITHOUT_A_WORD, type InboxFeed, type WhyItIsGone } from '@core/inboxLine'
import { LOOKS_BACK_MS, type GmailInboxSettings } from '../../shared/settings'
import { showInImap } from '../find'
import { groupedBy } from '../grouped'
import {
  Refused,
  folderPaths,
  headsOf,
  keyIn,
  openToRead,
  shareOfOneText,
  startsOfTexts,
  uidsOf,
  uidsOfThreads,
  withMailbox,
  type GmailServers
} from '../mailbox'
import { partsOf } from '../readable'
import {
  allSaidIn,
  isAnswer,
  isForwarded,
  mailIn,
  newestFirst,
  saysNothingNew,
  thingOf,
  withText,
  type Conversation,
  type Mail
} from './conversation'
import { allWordsOf, ownWordsOf, type KindOfMail } from './ownWords'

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

const kindOf = (head: FetchMessageObject): KindOfMail =>
  isForwarded(head) ? 'forwarded' : isAnswer(head) ? 'answer' : 'other'

const wholeSecond = (ms: number): number => Math.floor(ms / 1000)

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

  function sinceOf(accountId: string): number {
    const since = settings().accounts.find(({ id }) => id === accountId)?.since
    if (since === undefined) throw new Refused('This mailbox was turned off.')
    return since
  }

  function knownOf(accountId: string, uidValidity: bigint | undefined): Known {
    const since = sinceOf(accountId)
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
    const after = `after:${wholeSecond(now.since)}`
    const inbox = new Set(await uidsOf(mailbox, { gmraw: `in:inbox ${after}` }))
    const sent = new Set(await uidsOf(mailbox, { gmraw: `in:sent ${after}` }))
    const found = new Set([...inbox, ...sent])
    for (const uid of now.heads.keys()) if (!found.has(uid)) now.heads.delete(uid)
    const unseen = [...found].filter((uid) => !now.heads.has(uid))
    await headsOf(mailbox, unseen, (heads) => {
      for (const head of heads) if (mailIn(head, false)) now.heads.set(head.uid, head)
    })
    const mails = [...now.heads.values()].flatMap((head) => mailIn(head, sent.has(head.uid)) ?? [])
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
        const kind = kindOf(now.heads.get(uid)!)
        const isLastRead = bytes === READ_WHEN_ITS_START_SAYS_NOTHING_BYTES
        if (!isLastRead && (await aCutTextSaysNothingYet(parts, texts, bytes, kind))) return
        const own = await ownWordsOf(parts, texts, kind)
        now.words.set(uid, own || (await allWordsOf(parts, texts)))
      })
    }
  }

  async function aCutTextSaysNothingYet(
    parts: MessageStructureObject[],
    texts: string[],
    bytes: number,
    kind: KindOfMail
  ): Promise<boolean> {
    const share = shareOfOneText(bytes, parts)
    for (const [i, part] of parts.entries())
      if ((part.size ?? 0) > share && !(await ownWordsOf([part], [texts[i]], kind))) return true
    return false
  }

  const isOld = ({ since, inTheInbox }: Known, { threadId, newestFirst }: Conversation): boolean =>
    newestFirst[0].at < since + LOOKS_BACK_MS ||
    inTheInbox.get(threadId)?.newestFirst[0].uid === newestFirst[0].uid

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
          const things = waiting.map((one) => ({
            ...thingOf(one, thingId(account.id, one.threadId), account.label, wordsIn(now)),
            ...(isOld(now, one) && { old: true as const })
          }))
          now.inTheInbox = new Map(all.map((one) => [one.threadId, one]))
          return { things }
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
          const since = wholeSecond(sinceOf(account.id)) * 1000
          const isStillThere = (head: FetchMessageObject): boolean =>
            !!head.labels?.has('\\Inbox') && (mailIn(head, false)?.at ?? 0) >= since
          return new Set(mails.filter(isStillThere).map((m) => m.threadId))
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
