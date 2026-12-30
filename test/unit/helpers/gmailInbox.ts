import path from 'path'
import { onTestFinished, vi } from 'vitest'
import type { InboxFeed, LineSource } from '@core/inboxLine'
import type { PluginCore } from '@core/pluginStart'
import { start } from '@plugins/gmail/main/start'
import { CHANNELS } from '@plugins/gmail/shared/ipc'
import { LOOKS_BACK_MS, type GmailInboxSettings } from '@plugins/gmail/shared/settings'
import { cardsIn, type InboxCard } from '@shared/inbox'
import type { FakeGmail, FakeMail, FakeMailbox } from '../../e2e/helpers/fakeGmail'
import { BackgroundFile } from '../../../src/main/backgroundFile'
import { ConnectorAccountStore, ConnectorSecretStore } from '../../../src/main/connectors'
import { LINE_TICK_MS, connectorLineSource } from '../../../src/main/inboxLine'
import type { ThingToScore } from '../../../src/main/inboxLine/lineScorer'
import { ADDRESS, KEY, fakeGmailForThisTest } from './gmailWorld'
import {
  HOUR,
  Mac,
  MINUTE,
  UNTIL_THE_FIRST_LOOK,
  pass,
  wordsOn,
  type Koloft,
  type Said
} from './inboxLine'
import { tempFolderGoneAfterTheTest } from './tempFolder'

export const NOW = Date.UTC(2026, 11, 1, 9)
export const DANA = 'Dana Lee <dana@example.org>'
export const PRICE = '1850000000000000100'
export const HOME_ADDRESS = 'sam.home@example.com'
export const SHOP = { path: '/work/shop', name: 'shop' }

const LOOKS_EVERY_MS = 5 * MINUTE
const QUIET_TURNS_THAT_MEAN_IT_IS_OVER = 5
const GIVES_UP_AFTER_MS = 15_000
const FIRST_ID = 1850000000000001000n

export type Written = Partial<FakeMail> & { ago?: number }
export type InBetween = 'while Koloft runs' | 'while Koloft is closed'
export const IN_BETWEEN: InBetween[] = ['while Koloft runs', 'while Koloft is closed']

export const sessionJob = (label: string): Said => ({
  why: `the reason for ${label}`,
  job: { label, by: 'session', workspace: SHOP.path }
})
export const NOTHING_NEEDED: Said = { skip: true, why: 'nothing is needed' }

const aRealTurn = (): Promise<void> => new Promise((next) => setImmediate(next))

export async function until(isSo: () => boolean, passingMs = 0): Promise<void> {
  const startedAt = performance.now()
  while (!isSo()) {
    if (performance.now() - startedAt > GIVES_UP_AFTER_MS)
      throw new Error(`waited in vain until ${isSo}`)
    await pass(passingMs)
    await aRealTurn()
  }
}

export const timePasses = (ms: number): void => void vi.setSystemTime(Date.now() + ms)

export class GmailInbox {
  readonly mac: Mac
  koloft!: Koloft
  readonly told: ThingToScore[] = []
  readonly toldThePage: string[][] = []
  settings: GmailInboxSettings = { accounts: [] }
  private readonly accounts: ConnectorAccountStore
  private readonly keys = new Map<string, string>()
  private readonly answers = new Map<string, (...args: never[]) => unknown>()
  private nextMail = FIRST_ID
  private looksNow = 0

  constructor(
    readonly fake: FakeGmail,
    private readonly alsoFrom: LineSource[]
  ) {
    const folder = tempFolderGoneAfterTheTest('koloft-gmail-inbox-', () =>
      BackgroundFile.whenAllWritten()
    )
    this.mac = new Mac(folder)
    this.mac.sidebar = [SHOP]
    this.mac.ai.onAsk = async (ask) => void this.told.push(...ask.things.values())
    this.accounts = new ConnectorAccountStore({ file: () => path.join(folder, 'mailboxes.json') })
  }

  connect(address: string): FakeMailbox & { accountId: string } {
    const mailbox = this.fake.addMailbox(address, KEY)
    const { id } = this.accounts.addAccount({
      connectorId: 'gmail',
      identityKey: address,
      label: address
    })
    this.keys.set(id, JSON.stringify({ address, key: KEY }))
    this.accounts.setAccountsIn(SHOP.path, 'gmail', [
      ...this.accounts.accountsIn(SHOP.path, 'gmail'),
      id
    ])
    return Object.assign(mailbox, { accountId: id })
  }

  private watched(source: LineSource): LineSource {
    const during = async <T>(work: Promise<T>): Promise<T> => {
      this.looksNow++
      try {
        return await work
      } finally {
        this.looksNow--
      }
    }
    const { look, goneBecause, readMore }: InboxFeed<unknown> = source.feed
    return {
      ...source,
      feed: {
        look: (ctx) => during(look(ctx)),
        goneBecause: (ctx, ids) => during(goneBecause(ctx, ids)),
        readMore
      }
    }
  }

  private mailSource(): LineSource {
    const ipc = {
      handle: (channel: string, answer: (...args: never[]) => unknown) =>
        void this.answers.set(channel, answer),
      push: (channel: string, now: string[]) => {
        if (channel === CHANNELS.allMailHidden) this.toldThePage.push(now)
        return true
      }
    }
    const { connector } = start({ ipc } as unknown as PluginCore, {
      inboxSettings: () => this.settings
    })
    const source = connectorLineSource(connector, {
      accounts: this.accounts,
      secrets: new ConnectorSecretStore({
        read: async (_, id) => this.keys.get(id) ?? null,
        write: async () => false,
        remove: async () => false
      }),
      isPluginOn: () => true,
      isRemoving: () => false,
      checkOne: async () => {},
      assignAccount: () => true
    })!
    return this.watched(source as LineSource)
  }

  open(): void {
    this.koloft = this.mac.openKoloft({
      alsoFrom: [this.mailSource(), ...this.alsoFrom],
      withoutTheService: true
    })
  }

  allMailHiddenAsThePageAsks(): unknown {
    return this.answers.get(CHANNELS.allMailHidden)!()
  }

  async settled(): Promise<void> {
    let quiet = 0
    await until(() => {
      quiet = this.looksNow ? 0 : quiet + 1
      return quiet > QUIET_TURNS_THAT_MEAN_IT_IS_OVER
    })
  }

  async nextLook(): Promise<void> {
    await this.settled()
    timePasses(LOOKS_EVERY_MS)
    await pass(LINE_TICK_MS)
    await this.settled()
  }

  async restart(meanwhile: () => unknown = () => {}): Promise<void> {
    this.koloft.quit()
    timePasses(HOUR)
    await meanwhile()
    timePasses(HOUR)
    this.open()
    await pass(UNTIL_THE_FIRST_LOOK)
    await this.settled()
  }

  async happens(when: InBetween, change: () => unknown): Promise<void> {
    if (when === 'while Koloft is closed') return this.restart(change)
    await change()
    await this.nextLook()
  }

  turnOn({ accountId }: { accountId: string }): void {
    this.settings = {
      accounts: [
        ...this.settings.accounts.filter(({ id }) => id !== accountId),
        { id: accountId, since: Date.now() - LOOKS_BACK_MS }
      ]
    }
    this.koloft?.savesSettings('gmailInbox')
  }

  turnOff({ accountId }: { accountId: string }): void {
    this.settings = { accounts: this.settings.accounts.filter(({ id }) => id !== accountId) }
    this.koloft.savesSettings('gmailInbox')
  }

  theyWrite(mailbox: FakeMailbox, text: string, { ago = 0, ...given }: Written = {}): string {
    const id = String(this.nextMail++)
    mailbox.putIn({
      id,
      thread: PRICE,
      folder: 'inbox',
      from: DANA,
      to: ADDRESS,
      subject: 'Price',
      date: new Date(Date.now() - ago).toISOString(),
      body: { type: 'text/plain', text },
      ...given
    })
    return id
  }

  theOwnerWrites(mailbox: FakeMailbox, text: string, given: Written = {}): string {
    return this.theyWrite(mailbox, text, {
      folder: 'sent',
      from: `Sam <${ADDRESS}>`,
      to: DANA,
      subject: 'Re: Price',
      read: true,
      ...given
    })
  }

  aiSays(subject: string, said: Said): void {
    this.mac.ai.says(subject, said)
  }

  timesAsked(): number {
    return this.told.length
  }

  waiting(): InboxCard[] {
    return cardsIn(this.koloft.inbox.all(), 'needs-you', {}, Date.now())
  }

  waitingTitles(): string[] {
    return this.waiting()
      .map((card) => card.title)
      .sort()
  }

  done(): { title: string; status: string | null }[] {
    return cardsIn(this.koloft.inbox.all(), 'closed', {}, Date.now()).map(({ title, status }) => ({
      title,
      status
    }))
  }

  card(title = 'Price'): InboxCard {
    const cards = this.waiting().filter((card) => card.title === title)
    if (cards.length !== 1)
      throw new Error(`${cards.length} cards about ${title}; waiting: ${this.waitingTitles()}`)
    return cards[0]
  }

  wordsOnTheCard(title?: string): string {
    return wordsOn(this.card(title))
  }

  buttonsOnTheCard(title?: string): string[] {
    return this.card(title).actions.map(({ label }) => label)
  }

  async press(title?: string): Promise<{ task: string; endsTheSession: () => void }> {
    const { id, actions } = this.card(title)
    const before = this.mac.started.length
    this.koloft.inbox.press(id, actions[0].id, {})
    await until(() => this.mac.started.length > before)
    const { task, startedFor } = this.mac.started[before]
    this.mac.sessions.opensOn(startedFor!)
    await this.settled()
    return { task, endsTheSession: () => this.mac.sessions.closesOn(startedFor!) }
  }

  dismiss(title?: string): void {
    this.koloft.inbox.dismiss(this.card(title).id)
  }
}

export interface GivenGmailInbox {
  alsoFrom?: LineSource[]
  fake?: FakeGmail
  theFirstLookEnds?: boolean
  before?: (inbox: GmailInbox, mailbox: FakeMailbox) => void
}

export async function gmailInbox({
  alsoFrom = [],
  fake,
  theFirstLookEnds = true,
  before
}: GivenGmailInbox = {}): Promise<{
  inbox: GmailInbox
  mailbox: FakeMailbox & { accountId: string }
}> {
  const server = fake ?? (await fakeGmailForThisTest())
  vi.stubEnv('KOLOFT_TEST_BACKGROUND', '1')
  vi.stubEnv('KOLOFT_TEST_GMAIL_SERVERS', JSON.stringify(server.servers))
  vi.useFakeTimers({
    now: NOW,
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
  })
  onTestFinished(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })
  const inbox = new GmailInbox(server, alsoFrom)
  const mailbox = inbox.connect(ADDRESS)
  inbox.turnOn(mailbox)
  before?.(inbox, mailbox)
  inbox.open()
  await pass(UNTIL_THE_FIRST_LOOK)
  if (theFirstLookEnds) await inbox.settled()
  return { inbox, mailbox }
}
