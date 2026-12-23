import fs from 'fs'
import path from 'path'
import { onTestFinished, vi } from 'vitest'
import {
  FeedSlowDown,
  type ConnectorDefinition,
  type ConnectorHealthResult,
  type FeedCard,
  type FeedContext,
  type FeedItem,
  type FeedRound,
  type InboxFeed
} from '@core/connector'
import type { AssistJob } from '@core/assistModels'
import { PLUGIN_FORMAT_VERSION, type PluginManifest } from '@core/plugin'
import type { InboxAction, InboxBlock, InboxCard, InboxLevel } from '@shared/inbox'
import { Inbox } from '../../../src/plugins/inbox/main/inbox'
import type { SavedInbox } from '../../../src/plugins/inbox/main/inboxFile'
import type { StartSessionRequest } from '../../../src/plugins/inbox/api'
import {
  ConnectorAccountChecks,
  ConnectorAccountStore,
  ConnectorInboxBridge,
  ConnectorRegistry,
  ConnectorSecretStore,
  FeedRunner,
  feedJudge
} from '../../../src/main/connectors'
import { tempFolderGoneAfterTheTest } from './tempFolder'

export const SECOND = 1_000
export const MINUTE = 60 * SECOND
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR
export const UNTIL_THE_FIRST_LOOK = 6 * SECOND
export const UNTIL_THE_NEXT_LOOK = 5 * MINUTE + 15 * SECOND

const SERVICE = 'mail-svc'
const MANIFEST: PluginManifest = {
  formatVersion: PLUGIN_FORMAT_VERSION,
  id: SERVICE,
  name: 'Mail',
  does: 'Mail connector',
  mandatory: false,
  needs: [],
  kind: 'connector',
  commands: [{ verb: 'mail', waitsForOwner: true }]
}

export interface Thing {
  id: string
  title: string
  text: string
  why: string
  level: InboxLevel
  at: number
  touchedAt: number
  othersMoves: number
  moves: number
  facts: Record<string, string>
  blocks: InboxBlock[]
  actions: InboxAction[]
  workspaces?: string[]
  doneBecause?: string
  unreadable?: boolean
}

const REPLY: InboxAction = {
  id: 'reply',
  label: 'Reply',
  run: { type: 'new-session', task: 'Answer the mail' }
}

export class Mailbox {
  readonly things = new Map<string, Thing>()

  arrives(id: string, given: Partial<Thing> & { ago?: number } = {}): Thing {
    const { ago = 0, ...rest } = given
    const at = Date.now() - ago
    const thing: Thing = {
      id,
      title: `Title of ${id}`,
      text: `The news is ${id};`,
      why: `it was sent to you (${id})`,
      level: 'normal',
      at,
      touchedAt: at,
      othersMoves: 1,
      moves: 1,
      facts: { from: `sender-of-${id}@acme.test` },
      blocks: [],
      actions: [REPLY],
      ...rest
    }
    this.things.set(id, thing)
    return thing
  }

  arriveMany(count: number, prefix = 'mail'): string[] {
    return Array.from({ length: count }, (_, i) => {
      const id = `${prefix}-${i + 1}`
      this.arrives(id, { ago: (i + 1) * SECOND })
      return id
    })
  }

  get(id: string): Thing {
    const thing = this.things.get(id)
    if (!thing) throw new Error(`no thing ${id}`)
    return thing
  }

  othersMove(id: string, change: Partial<Thing> = {}): void {
    const thing = this.get(id)
    Object.assign(thing, change, {
      at: Date.now(),
      touchedAt: Date.now(),
      othersMoves: thing.othersMoves + 1,
      moves: thing.moves + 1
    })
  }

  theOwnerMoves(id: string, change: Partial<Thing> = {}): void {
    const thing = this.get(id)
    Object.assign(thing, change, { touchedAt: Date.now(), moves: thing.moves + 1 })
  }

  isFinished(id: string, because: string): void {
    this.theOwnerMoves(id, { doneBecause: because })
  }
}

export class OutsideService implements InboxFeed {
  readonly looks: { who: string; at: number }[] = []
  readonly described: string[] = []
  lookingNow: string[] = []
  mostAtOnce = 0
  onLook?: (who: string) => Promise<void> | void
  onDescribe?: (id: string) => Promise<void> | void
  private readonly boxes = new Map<string, Mailbox>()

  box(identity: string): Mailbox {
    let box = this.boxes.get(identity)
    if (!box) this.boxes.set(identity, (box = new Mailbox()))
    return box
  }

  slowsDown(retryAfterMs?: number): void {
    this.onLook = () => {
      throw new FeedSlowDown(retryAfterMs)
    }
  }

  breaks(): void {
    this.onLook = () => {
      throw new Error('the service cannot be reached')
    }
  }

  works(): void {
    this.onLook = undefined
    this.onDescribe = undefined
  }

  async look({ account }: FeedContext, since: number, openIds: string[]): Promise<FeedRound> {
    const who = account.identityKey
    this.looks.push({ who, at: Date.now() })
    this.lookingNow.push(who)
    this.mostAtOnce = Math.max(this.mostAtOnce, this.lookingNow.length)
    try {
      await this.onLook?.(who)
    } finally {
      this.lookingNow.splice(this.lookingNow.indexOf(who), 1)
    }
    const things = [...this.box(who).things.values()]
    return {
      items: things.filter((t) => !t.doneBecause && t.touchedAt >= since).map(itemOf),
      settled: things.flatMap((t) =>
        t.doneBecause && openIds.includes(t.id)
          ? [{ id: t.id, othersMark: `others-${t.othersMoves}`, reason: t.doneBecause }]
          : []
      )
    }
  }

  async describe({ account }: FeedContext, { id }: FeedItem): Promise<FeedCard> {
    this.described.push(id)
    await this.onDescribe?.(id)
    const thing = this.box(account.identityKey).get(id)
    if (thing.unreadable) throw new Error('it was just deleted')
    return {
      card: {
        title: thing.title,
        blocks: [{ type: 'quote', who: 'Sender', text: thing.text }, ...thing.blocks],
        actions: thing.actions
      },
      facts: thing.facts,
      forJudge: thing.text,
      workspaces: thing.workspaces
    }
  }
}

const itemOf = (t: Thing): FeedItem => ({
  id: t.id,
  othersMark: `others-${t.othersMoves}`,
  anyMark: `any-${t.moves}`,
  at: t.at,
  why: t.why,
  level: t.level
})

export const NO_ANSWER = null
export const keep = (because?: string, level?: string): string =>
  JSON.stringify({ keep: true, level, because })
export const refuse = (because?: string): string => JSON.stringify({ keep: false, because })

export class FakeAi {
  readonly asked: AssistJob[] = []
  answer: (id: string) => string | null | Promise<string | null> = () => keep()

  readonly ask = async (job: AssistJob): Promise<string | null> => {
    this.asked.push(job)
    return this.answer(this.idIn(job))
  }

  askedAbout(): string[] {
    return this.asked.map((job) => this.idIn(job))
  }

  private idIn(job: AssistJob): string {
    return /The news is (\S+);/.exec(job.prompt)?.[1] ?? ''
  }
}

export interface FilesAtOneMoment {
  inbox: string | null
  ledger: string | null
}

export class Mac {
  readonly outside = new OutsideService()
  readonly ai = new FakeAi()
  readonly secrets = new Map<string, string>()
  readonly health = new Map<string, ConnectorHealthResult>()
  readonly highNotices: string[] = []
  readonly sessions: StartSessionRequest[] = []
  readonly history: FilesAtOneMoment[] = []
  sidebar: { path: string; name: string }[] = []
  serviceOn = true
  readsASignIn?: () => null
  recordsTheFiles = false
  private lastToSave: Inbox | null = null
  private inboxFile: string | null = null
  lockHeldBy: Koloft | null = null

  constructor(readonly folder: string) {}

  get ledgerFile(): string {
    return path.join(this.folder, 'inbox-feeds.json')
  }

  ledgerText(): string | null {
    return fs.existsSync(this.ledgerFile) ? fs.readFileSync(this.ledgerFile, 'utf8') : null
  }

  savedInbox(): string | null {
    return this.lastToSave ? JSON.stringify(this.lastToSave.savedState()) : this.inboxFile
  }

  saves(inbox: Inbox): void {
    this.lastToSave = inbox
    this.noteTheFiles()
  }

  noteTheFiles(): void {
    if (this.recordsTheFiles)
      this.history.push({ inbox: this.savedInbox(), ledger: this.ledgerText() })
  }

  putBack({ inbox, ledger }: FilesAtOneMoment): void {
    this.lastToSave = null
    this.inboxFile = inbox
    if (ledger === null) fs.rmSync(this.ledgerFile, { force: true })
    else fs.writeFileSync(this.ledgerFile, ledger)
  }

  openKoloft(opts: { tickMs?: number } = {}): Koloft {
    return new Koloft(this, opts)
  }
}

export class Koloft {
  readonly inbox: Inbox
  readonly accounts: ConnectorAccountStore
  readonly bridge: ConnectorInboxBridge
  private readonly checks: ConnectorAccountChecks
  private readonly feeds: FeedRunner

  constructor(
    private readonly mac: Mac,
    opts: { tickMs?: number }
  ) {
    const saved = JSON.parse(mac.savedInbox() ?? 'null') as SavedInbox | null
    this.inbox = new Inbox(
      {
        now: Date.now,
        startSession: async (request) => {
          mac.sessions.push(request)
          return { ok: true, sessionRef: `s${mac.sessions.length}`, title: 'New session' }
        },
        notifyHighCard: ({ title }) => mac.highNotices.push(title),
        changed: () => mac.saves(this.inbox)
      },
      saved
    )
    const definition: ConnectorDefinition = {
      id: SERVICE,
      name: 'Mail',
      verb: 'mail',
      help: 'Usage: koloft mail',
      inboxFeed: mac.outside,
      checkHealth: async (account) => mac.health.get(account.identityKey) ?? 'ok',
      classify: () => ({ tier: 'read' }),
      run: async () => ({ ok: true, text: 'ok' })
    }
    const registry = new ConnectorRegistry([MANIFEST])
    registry.register(definition)
    this.accounts = new ConnectorAccountStore({
      file: () => path.join(mac.folder, 'connectors.json')
    })
    const secrets = new ConnectorSecretStore({
      read: async (connector, account) =>
        mac.readsASignIn
          ? mac.readsASignIn()
          : (mac.secrets.get(`${connector}:${account}`) ?? null),
      write: async (connector, account, text) => {
        mac.secrets.set(`${connector}:${account}`, text)
        return true
      },
      remove: async (connector, account) => {
        mac.secrets.delete(`${connector}:${account}`)
        return true
      }
    })
    const isPluginOn = (): boolean => mac.serviceOn
    this.bridge = new ConnectorInboxBridge({
      inbox: this.inbox,
      registry,
      accounts: this.accounts,
      secrets,
      plugins: [MANIFEST],
      onWantedInInboxChanged: () => this.feeds.followSettings(),
      onReconnected: (accountId) => this.feeds.lookNow(accountId)
    })
    this.checks = new ConnectorAccountChecks({
      registry,
      accounts: this.accounts,
      secrets,
      isPluginOn,
      ...this.bridge.checkCallbacks()
    })
    this.feeds = new FeedRunner({
      inbox: this.inbox,
      registry,
      accounts: this.accounts,
      secrets,
      judge: feedJudge(mac.ai.ask),
      ledgerFile: mac.ledgerFile,
      takeLock: () => {
        mac.lockHeldBy ??= this
        return mac.lockHeldBy === this
      },
      releaseLock: () => {
        if (mac.lockHeldBy === this) mac.lockHeldBy = null
      },
      isPluginOn,
      isRemoving: (accountId) => this.bridge.isRemoving(accountId),
      checkOne: (accountId, checkOpts) => this.checks.checkOne(accountId, checkOpts),
      setBinding: (workspace, connector, account) =>
        this.bridge.setBinding(workspace, connector, account),
      sidebar: () => mac.sidebar,
      tickMs: opts.tickMs
    })
    this.checks.start()
    this.feeds.start()
    onTestFinished(() => this.quit())
  }

  quit(): void {
    this.feeds.stop()
    this.checks.stop()
  }

  connect(identity: string): string {
    const { id } = this.accounts.addAccount({
      connectorId: SERVICE,
      identityKey: identity,
      label: identity
    })
    this.mac.secrets.set(`${SERVICE}:${id}`, 'token')
    return id
  }

  letIn(accountId: string, wish = ''): void {
    this.bridge.setInbox(accountId, { on: true, wish })
  }

  keepOut(accountId: string): void {
    this.bridge.setInbox(accountId, { on: false })
  }

  turnTheService(on: boolean): void {
    this.mac.serviceOn = on
    this.bridge.syncPluginSwitches(() => on, this.checks)
    this.feeds.followSettings()
  }

  lookEvery(minutes: 1 | 5 | 15 | 60): void {
    this.bridge.setInboxEveryMin(SERVICE, minutes)
  }

  macWakes(): void {
    this.feeds.lookNow()
  }

  giveWorkspace(workspace: string, accountId: string): void {
    this.bridge.setBinding(workspace, SERVICE, accountId)
  }

  accountUsedIn(workspace: string): string | undefined {
    return this.accounts.getBinding(workspace, SERVICE)
  }

  private feedCards(): InboxCard[] {
    return this.inbox.all().filter((c) => c.source === `feed:${SERVICE}`)
  }

  needsYou(): InboxCard[] {
    return this.feedCards().filter((c) => c.state === 'needs-you')
  }

  done(): InboxCard[] {
    return this.feedCards().filter((c) => c.state === 'closed')
  }

  openTitles(): string[] {
    return this.needsYou().map((c) => c.title)
  }

  openAbout(id: string): InboxCard[] {
    return this.needsYou().filter((c) => c.title === `Title of ${id}`)
  }

  card(id: string): InboxCard {
    const cards = this.openAbout(id)
    if (cards.length !== 1) throw new Error(`${cards.length} open cards about ${id}`)
    return cards[0]
  }

  leftOut(): InboxCard[] {
    return this.needsYou().filter((c) => /left out/.test(c.title))
  }

  dismiss(id: string): void {
    this.inbox.dismiss(this.card(id).id)
  }

  handToASession(id: string): void {
    this.inbox.press(this.card(id).id, 'reply', {})
  }
}

export const titlesOf = (ids: string[]): string[] => ids.map((id) => `Title of ${id}`)

export const wordsOn = (card: InboxCard): string =>
  card.blocks
    .map((b) =>
      b.type === 'facts'
        ? b.items.map((i) => i.text).join('\n')
        : b.type === 'text' || b.type === 'quote'
          ? b.text
          : ''
    )
    .join('\n')

export const saysNotCheckedAgainstTheWords = (card: InboxCard): boolean =>
  /not checked against your words/i.test(wordsOn(card))

export const pass = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms)
}

export const nextLook = (): Promise<void> => pass(UNTIL_THE_NEXT_LOOK)

export function newMac(): Mac {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 1, 9) })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  return new Mac(tempFolderGoneAfterTheTest('koloft-inbox-feeds-'))
}

export interface OneAccount {
  mac: Mac
  koloft: Koloft
  work: string
  mail: Mailbox
}

export const WORK = 'work@acme.test'

export async function koloftWithOneAccount(
  opts: { on?: boolean; wish?: string; tickMs?: number } = {}
): Promise<OneAccount> {
  const mac = newMac()
  const koloft = mac.openKoloft(opts)
  const work = koloft.connect(WORK)
  if (opts.on !== false) koloft.letIn(work, opts.wish)
  await pass(UNTIL_THE_FIRST_LOOK)
  return { mac, koloft, work, mail: mac.outside.box(WORK) }
}

export function heldBack(): { wait: Promise<void>; letGo(): Promise<void> } {
  let open!: () => void
  const wait = new Promise<void>((resolve) => (open = resolve))
  return {
    wait,
    letGo: async () => {
      open()
      await pass(0)
    }
  }
}
