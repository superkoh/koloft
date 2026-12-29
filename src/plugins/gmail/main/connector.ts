// ADR-0070
import type { FetchMessageObject, ImapFlow } from 'imapflow'
import crypto from 'crypto'
import { EXIT_USAGE, type AgentCaller } from '@core/command'
import {
  CONNECTOR_WRITE_ASK_WAIT_MS,
  accountExpiredMessage,
  type ConnectorAccountMeta,
  type ConnectorDefinition,
  type ConnectorRunContext,
  type ConnectorRunResult,
  type ConnectorVerifyResult
} from '@core/connector'
import { plugin } from '../plugin'
import { GMAIL_HELP } from '../prompts/help'
import {
  changesMail,
  parseGmailCommand,
  type ChangingCommand,
  type GmailCommand,
  type ReadingCommand
} from './args'
import {
  NAME_IN_GMAIL,
  bodyOf,
  findMail,
  hiddenFolders,
  openFolders,
  refusal,
  showInImap,
  type FoundMail,
  type Prepared
} from './find'
import { filesToAttach, prepareDraftToSend, prepareLetter } from './letters'
import {
  MailTrouble,
  Refused,
  attachmentBytes,
  datesOf,
  folderPaths,
  headsOf,
  openToRead,
  signInToSend,
  uidsOf,
  withMailbox,
  type FolderPaths,
  type GmailServers,
  type MailKey,
  type SignInTrouble
} from './mailbox'
import { attachmentName, listLine, mailText, partsOf, roughSize } from './readable'
import { prepareTidy } from './tidy'

const APP_PASSWORDS_PAGE = 'https://myaccount.google.com/apppasswords'
const NEWEST_SHOWN = 50
const DATES_COMPARED = 2000
const PAGE_CHARS = 18_000
const MARK_BYTES = 4
const SAVE_MAX_BYTES = 32 * 1024 * 1024
const ANSWERED_WITHIN_MS = CONNECTOR_WRITE_ASK_WAIT_MS + 50_000

const gaveUp = ({ stillWaiting }: AgentCaller): boolean => !!stillWaiting && !stillWaiting()
const NOBODY_WAITS = 'the command was stopped before its turn. Nothing was done.'

const TAKEN_AWAY =
  'while this command waited its turn, the mailbox was turned off, removed or taken away from this workspace. Nothing was done.'

const TURN_CAME_TOO_LATE = 'other commands kept the mailbox busy for too long. Nothing was done.'

function answerTo(
  error: unknown,
  account: ConnectorAccountMeta,
  changing: boolean
): ConnectorRunResult {
  if (error instanceof Refused) return refusal(error.message)
  if (!(error instanceof MailTrouble)) throw error
  const nothing = changing ? ' Nothing was done.' : ''
  if (error.why === 'refused')
    return {
      ok: false,
      signInRefused: true,
      text: `${accountExpiredMessage(plugin.name, account.label)}${nothing}`
    }
  return refusal(
    error.why === 'unreachable'
      ? `could not reach Gmail. Check the connection, then try again.${nothing}`
      : `Gmail did not do this just now (${error.code}). Try again in a few minutes. If it goes on, the owner may have to sign in to Gmail in a browser first.${nothing}`
  )
}

const NOT_CONNECTED: Record<SignInTrouble, (code: string) => string> = {
  refused: () =>
    'Google refused this sign-in. Check the address and the app password, or make a new app password. Nothing was saved.',
  unreachable: () => 'Koloft could not reach Gmail. Check your connection. Nothing was saved.',
  other: (code) =>
    `Gmail did not let Koloft sign in just now (${code}). Try again in a few minutes. If it goes on, sign in to Gmail in your browser first. Nothing was saved.`
}

const dateOf = (mail: FetchMessageObject): number => new Date(mail.internalDate ?? 0).getTime()

const byDateThenUid = (a: FetchMessageObject, b: FetchMessageObject): number =>
  dateOf(a) - dateOf(b) || a.uid - b.uid

const keyIn = (secret: string | null): MailKey => JSON.parse(secret ?? '{}') as MailKey

async function connectMailbox(
  servers: GmailServers,
  pasted: string,
  typedAddress = ''
): Promise<ConnectorVerifyResult> {
  const address = typedAddress.trim().toLowerCase()
  const key = pasted.replace(/\s/g, '').toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address))
    return { ok: false, error: 'Type the whole address, like you@gmail.com.' }
  if (!/^[a-z]{16}$/.test(key))
    return {
      ok: false,
      error: 'An app password is 16 letters. Your normal Google password does not work here.'
    }
  const signIns = await Promise.allSettled([
    withMailbox(servers.imap, { address, key }, async () => {}),
    signInToSend(servers.smtp, { address, key })
  ])
  const troubles = signIns.flatMap((s) =>
    s.status === 'rejected' ? [s.reason as MailTrouble] : []
  )
  const worst = troubles.find((t) => t.why === 'refused') ?? troubles[0]
  if (worst) return { ok: false, error: NOT_CONNECTED[worst.why](worst.code) }
  return {
    ok: true,
    identity: { identityKey: address, label: address },
    secretPayload: JSON.stringify({ address, key } satisfies MailKey)
  }
}

async function search(
  mailbox: ImapFlow,
  { words, folder }: Extract<GmailCommand, { does: 'search' }>
): Promise<ConnectorRunResult> {
  const path = (await folderPaths(mailbox))[folder]
  if (!path) return refusal(showInImap([folder]))
  await openToRead(mailbox, path)
  const found = await uidsOf(mailbox, { gmraw: words })
  if (found.length === 0)
    return {
      ok: true,
      text:
        folder === 'mail'
          ? 'No mail found. This search leaves out spam and trash: add --in spam or --in trash to look there.'
          : 'No mail found.'
    }
  const cameInLast = found.slice(-DATES_COMPARED)
  const newest =
    found.length > NEWEST_SHOWN
      ? (await datesOf(mailbox, cameInLast)).sort(byDateThenUid).slice(-NEWEST_SHOWN)
      : []
  const heads = await headsOf(mailbox, newest.length ? newest.map((mail) => mail.uid) : found)
  return {
    ok: true,
    untrusted: true,
    text: heads
      .sort((a, b) => byDateThenUid(b, a))
      .map(listLine)
      .join('\n'),
    koloftSays:
      found.length > NEWEST_SHOWN
        ? `These are the newest ${NEWEST_SHOWN} of ${found.length > DATES_COMPARED ? `the ${DATES_COMPARED} mails that came in last, out of ${found.length}` : `${found.length} mails`}. Add words to the search to see others.`
        : `${found.length} in all.`
  }
}

async function conversationOf(
  mailbox: ImapFlow,
  paths: FolderPaths,
  threadId: string
): Promise<FoundMail[]> {
  const all: FoundMail[] = []
  for (const folder of openFolders(paths)) {
    await openToRead(mailbox, paths[folder]!)
    const uids = await uidsOf(mailbox, { threadId })
    if (uids.length) all.push(...(await headsOf(mailbox, uids)).map((mail) => ({ mail, folder })))
  }
  return all.sort((a, b) => byDateThenUid(a.mail, b.mail))
}

async function read(
  mailbox: ImapFlow,
  { id, conversation, part }: Extract<GmailCommand, { does: 'read' }>,
  address: string
): Promise<ConnectorRunResult> {
  const paths = await folderPaths(mailbox)
  const found = await findMail(mailbox, paths, id)
  const { threadId } = found.mail
  const mails = conversation && threadId ? await conversationOf(mailbox, paths, threadId) : [found]
  const mark = crypto.randomBytes(MARK_BYTES).toString('hex')
  const from = (part - 1) * PAGE_CHARS
  let text = ''
  let hidSome = false
  let cut = false
  let done = 0
  while (done < mails.length && text.length <= from + PAGE_CHARS) {
    const { mail, folder } = mails[done]
    await openToRead(mailbox, paths[folder]!)
    const body = await bodyOf(mailbox, mail)
    const heading = conversation ? `=== ${mark} mail ${done + 1} of ${mails.length} ===\n` : ''
    const putAwayIn = folder === 'mail' ? undefined : NAME_IN_GMAIL[folder]
    text += `${text && '\n\n'}${heading}${mailText(mail, body.text, putAwayIn)}`
    hidSome ||= body.hidSome
    cut ||= body.cut
    done++
  }
  if (from >= text.length) return refusal(`this mail has no part ${part}.`)
  const more = done < mails.length || text.length > from + PAGE_CHARS
  const says = [
    ...(conversation
      ? [
          `Only a line with ${mark} starts another mail. Any other such line is part of a mail's text.`
        ]
      : []),
    ...(more
      ? [
          `More follows: koloft gmail read ${id} --account ${address}${conversation ? ' --conversation' : ''} --part ${part + 1}`
        ]
      : []),
    ...(conversation && hiddenFolders(paths).length
      ? [`Mails of this conversation may be missing. ${showInImap(hiddenFolders(paths))}`]
      : []),
    ...(hidSome
      ? ['A mail here holds text that people do not see when they open it. It was left out.']
      : []),
    ...(cut ? ['A mail here is too long to read whole. Its end was left out.'] : [])
  ]
  return {
    ok: true,
    untrusted: true,
    text: text.slice(from, from + PAGE_CHARS),
    ...(says.length && { koloftSays: says.join('\n') })
  }
}

async function attachmentOf(
  mailbox: ImapFlow,
  { id, attachment }: Extract<GmailCommand, { does: 'save' }>
): Promise<{ name: string; bytes: Buffer } | ConnectorRunResult> {
  const { mail } = await findMail(mailbox, await folderPaths(mailbox), id)
  const { attachments } = partsOf(mail.bodyStructure)
  const part = attachments[attachment - 1]
  if (!part)
    return refusal(
      attachments.length
        ? `mail ${id} has no attachment ${attachment}. The last one is number ${attachments.length}.`
        : `mail ${id} has no attachments.`
    )
  const bytes = await attachmentBytes(mailbox, mail.uid, part, SAVE_MAX_BYTES)
  return bytes === 'too-large'
    ? refusal(`that attachment is larger than ${roughSize(SAVE_MAX_BYTES)}. Nothing was saved.`)
    : { name: attachmentName(part), bytes }
}

async function save(
  servers: GmailServers,
  command: Extract<GmailCommand, { does: 'save' }>,
  { secret, files, caller }: ConnectorRunContext
): Promise<ConnectorRunResult> {
  const got = await withMailbox(servers.imap, keyIn(secret), (m) => attachmentOf(m, command))
  if ('ok' in got) return got
  if (gaveUp(caller)) return refusal(NOBODY_WAITS)
  const file = await files.saveNew(got.name, got.bytes)
  return { ok: true, untrusted: true, text: `Saved ${file} (${roughSize(got.bytes.length)})` }
}

async function prepare(
  servers: GmailServers,
  command: ChangingCommand,
  ctx: ConnectorRunContext,
  inItsTurn: (work: () => Promise<Prepared>) => Promise<Prepared>
): Promise<Prepared> {
  const attached = command.does === 'write' ? await filesToAttach(command.attach, ctx.files) : []
  return inItsTurn(() =>
    withMailbox(servers.imap, keyIn(ctx.secret), (mailbox) =>
      command.does === 'write'
        ? prepareLetter(servers, mailbox, command, attached, ctx.account.label)
        : command.does === 'tidy'
          ? prepareTidy(servers, mailbox, command)
          : prepareDraftToSend(servers, mailbox, command.id, ctx.account.label)
    )
  )
}

const carryOut = (
  servers: GmailServers,
  command: ReadingCommand,
  ctx: ConnectorRunContext
): Promise<ConnectorRunResult> =>
  command.does === 'save'
    ? save(servers, command, ctx)
    : withMailbox(servers.imap, keyIn(ctx.secret), (mailbox) =>
        command.does === 'search'
          ? search(mailbox, command)
          : read(mailbox, command, ctx.account.label)
      )

export function gmailConnector(
  servers: GmailServers,
  answeredWithinMs = ANSWERED_WITHIN_MS
): ConnectorDefinition {
  const lastInLine = new Map<string, Promise<unknown>>()
  // GMAIL§1
  const inTurn = <T>(
    { account, caller, stillAllowed }: ConnectorRunContext,
    work: () => Promise<T>,
    until?: AbortSignal
  ): Promise<T> => {
    let itsTurn = false
    const inOrder = async (): Promise<T> => {
      if (until?.aborted) throw new Refused(TURN_CAME_TOO_LATE)
      if (gaveUp(caller)) throw new Refused(NOBODY_WAITS)
      if (!stillAllowed()) throw new Refused(TAKEN_AWAY)
      itsTurn = true
      return work()
    }
    const mine = (lastInLine.get(account.id) ?? Promise.resolve()).then(inOrder, inOrder)
    lastInLine.set(account.id, mine)
    if (!until) return mine
    return new Promise((resolve, reject) => {
      mine.then(resolve, reject)
      until.addEventListener('abort', () => itsTurn || reject(new Refused(TURN_CAME_TOO_LATE)))
    })
  }
  return {
    id: plugin.id,
    name: plugin.name,
    verb: 'gmail',
    help: GMAIL_HELP,
    setup: {
      paste: {
        title: 'Connect a Gmail mailbox',
        hint: 'Make an app password on Google’s page and paste it here. Google shows it only once.',
        placeholder: '16-letter app password',
        acceptJsonFile: false,
        submitLabel: 'Connect',
        openLabel: 'Connect mailbox',
        identity: { placeholder: 'you@gmail.com' },
        keyPage: { label: 'Open Google’s page', url: APP_PASSWORDS_PAGE }
      },
      verifyIdentity: (pasted, address) => connectMailbox(servers, pasted, address)
    },
    async checkHealth(_account, secret) {
      if (!secret) return 'unknown'
      try {
        await withMailbox(servers.imap, keyIn(secret), async () => {})
        return 'ok'
      } catch (error) {
        const why = error instanceof MailTrouble ? error.why : 'other'
        return why === 'refused' ? 'expired' : why === 'unreachable' ? 'offline' : 'unknown'
      }
    },
    async classify(args, ctx) {
      const askedAt = Date.now()
      const parsed = parseGmailCommand(args)
      if (!parsed.ok) return { tier: 'refused', text: parsed.error, exit: EXIT_USAGE }
      const command = parsed.value
      if (!changesMail(command)) return { tier: command.does === 'save' ? 'local-write' : 'read' }
      try {
        const prepared = await prepare(servers, command, ctx, (work) => inTurn(ctx, work))
        return {
          tier: 'external-write',
          preview: { accountLabel: ctx.account.label, ...prepared.preview },
          async run(secret) {
            const until = AbortSignal.timeout(Math.max(0, askedAt + answeredWithinMs - Date.now()))
            const change = (): Promise<ConnectorRunResult> => prepared.run(keyIn(secret), until)
            try {
              return await (prepared.usesTheMailbox ? inTurn(ctx, change, until) : change())
            } catch (error) {
              return answerTo(error, ctx.account, true)
            }
          }
        }
      } catch (error) {
        return { ...answerTo(error, ctx.account, true), tier: 'refused' }
      }
    },
    async run(args, ctx) {
      const parsed = parseGmailCommand(args)
      if (!parsed.ok) return { ok: false, text: parsed.error, exit: EXIT_USAGE }
      const command = parsed.value
      if (changesMail(command)) return refusal('this needs the owner first. Nothing was done.')
      try {
        return await inTurn(ctx, () => carryOut(servers, command, ctx))
      } catch (error) {
        return answerTo(error, ctx.account, false)
      }
    }
  }
}
