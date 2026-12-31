import fs from 'fs'
import path from 'path'
import { onTestFinished, vi } from 'vitest'
import type {
  ConnectorAccountStatus,
  ConnectorDefinition,
  ConnectorFeedContext,
  ConnectorHealthResult
} from '@core/connector'
import {
  FeedSlowDown,
  type InboxFeed,
  type LineSource,
  type LineThing,
  type TakesCareOfIt,
  type WhyItIsGone
} from '@core/inboxLine'
import type { CheckedOut, SessionOnIt, SessionsOnThings, ThingRef } from '@core/sessionsOnThings'
import { PLUGIN_FORMAT_VERSION, type PluginManifest } from '@core/plugin'
import {
  cardsIn,
  type InboxAction,
  type InboxBlock,
  type InboxCard,
  type InboxLink,
  type InboxPlace,
  type InboxWords
} from '@shared/inbox'
import { DEFAULT_INBOX_SETTINGS, type InboxSettings } from '@shared/inboxSettings'
import { barePath } from '@shared/remoteKey'
import { Inbox } from '../../../src/plugins/inbox/main/inbox'
import type { SavedInbox } from '../../../src/plugins/inbox/main/inboxFile'
import type {
  HighCardNotice,
  StartSessionOutcome,
  StartSessionRequest
} from '../../../src/plugins/inbox/api'
import { BackgroundFile } from '../../../src/main/backgroundFile'
import {
  ConnectorAccountChecks,
  ConnectorAccountStore,
  ConnectorInboxBridge,
  ConnectorRegistry,
  ConnectorSecretStore
} from '../../../src/main/connectors'
import { InboxLine, LINE_TICK_MS, connectorLineSource } from '../../../src/main/inboxLine'
import type { LineScorer, Score, Scored, ScoreAsk } from '../../../src/main/inboxLine/lineScorer'
import { folderOnOneOf } from '../../../src/main/sessionsOnThings'
import { tempFolderGoneAfterTheTest } from './tempFolder'

export const SECOND = 1_000
export const MINUTE = 60 * SECOND
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR
export const UNTIL_THE_FIRST_LOOK = 6 * SECOND
export const UNTIL_THE_NEXT_LOOK = 5 * MINUTE + 15 * SECOND

export const WORK = 'work@acme.test'
export const HOME = 'home@acme.test'

export const A_SETTING_OF_THE_SERVICE = 'mailInbox'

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
  comments?: string
  at: number
  othersAt: number
  facts: Record<string, string>
  blocks: InboxBlock[]
  actions: InboxAction[]
  links?: InboxLink[]
  workspaces?: string[]
  branches?: CheckedOut[]
  takenCareOfBy?: TakesCareOfIt[]
  neverHigh?: true
  old?: true
  asksForAJob?: { task: string }
  ownerSpokeLast?: true
  finishedBecause?: WhyItIsGone
  missing?: boolean
}

const REPLY: InboxAction = {
  id: 'reply',
  label: 'Reply',
  run: { type: 'new-session', task: 'Answer the mail' }
}

export class Mailbox {
  readonly things = new Map<string, Thing>()

  arrives(id: string, given: Partial<Thing> = {}): void {
    this.things.set(id, {
      id,
      title: `Title of ${id}`,
      text: `The news is ${id}`,
      at: Date.now(),
      othersAt: Date.now(),
      facts: {},
      blocks: [],
      actions: [REPLY],
      ...given
    })
  }

  arriveMany(count: number, prefix = 'mail'): string[] {
    const ids = Array.from({ length: count }, (_, i) => `${prefix}-${i + 1}`)
    for (const id of ids) this.arrives(id)
    return ids
  }

  changes(id: string, change: Partial<Thing>): void {
    Object.assign(this.things.get(id)!, change)
  }

  somebodyElseMoves(id: string, change: Partial<Thing> = {}): void {
    this.changes(id, { at: Date.now(), othersAt: Date.now(), ...change })
  }

  theOwnerMoves(id: string, change: Partial<Thing> = {}): void {
    this.changes(id, { at: Date.now(), ...change })
  }
}

const asInTheLine = (t: Thing): LineThing => ({
  id: t.id,
  at: t.at,
  othersAt: t.othersAt,
  facts: { ...t.facts, id: t.id },
  title: t.title,
  text: t.text,
  newestComments: t.comments,
  why: 'it was sent to you',
  workspaces: t.workspaces,
  branches: t.branches,
  takenCareOfBy: t.takenCareOfBy,
  neverHigh: t.neverHigh,
  old: t.old,
  asksForAJob: t.asksForAJob,
  ownerSpokeLast: t.ownerSpokeLast,
  card: {
    blocks: [{ type: 'quote', who: 'Sender', text: t.text }, ...t.blocks],
    actions: t.actions,
    links: t.links
  }
})

export class OutsideService implements InboxFeed<ConnectorFeedContext> {
  readonly looks: { who: string; at: number }[] = []
  readonly readMoreOf: string[] = []
  lookingNow = 0
  mostAtOnce = 0
  onLook?: (who: string) => Promise<void> | void
  onGoneBecause?: () => never
  onReadMore?: () => never
  private readonly boxes = new Map<string, Mailbox>()

  box(who: string): Mailbox {
    const box = this.boxes.get(who) ?? new Mailbox()
    this.boxes.set(who, box)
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
    this.onGoneBecause = undefined
  }

  async look({ account }: ConnectorFeedContext): Promise<{ things: LineThing[] }> {
    const who = account.identityKey
    this.looks.push({ who, at: Date.now() })
    this.mostAtOnce = Math.max(this.mostAtOnce, ++this.lookingNow)
    try {
      await this.onLook?.(who)
    } finally {
      this.lookingNow--
    }
    const waiting = [...this.box(who).things.values()].filter(
      (t) => !t.missing && t.finishedBecause === undefined
    )
    return { things: waiting.map(asInTheLine) }
  }

  async goneBecause(
    { account }: ConnectorFeedContext,
    ids: string[]
  ): Promise<Record<string, WhyItIsGone>> {
    this.onGoneBecause?.()
    const { things } = this.box(account.identityKey)
    return Object.fromEntries(
      ids.flatMap((id) => {
        const because = things.get(id)?.finishedBecause
        return because === undefined ? [] : [[id, because]]
      })
    )
  }

  async readMore({ account }: ConnectorFeedContext, id: string): Promise<string> {
    this.readMoreOf.push(`${id} as ${account.identityKey}`)
    this.onReadMore?.()
    return `All of ${id}`
  }
}

export const NOT_RANKED = null
const ANSWER_IT: Score['job'] = { label: 'Answer it' }
export type Said = Partial<Score> | typeof NOT_RANKED

export class FakeAi {
  readonly asks: {
    ids: string[]
    matters: string
    at: number
    jobsIn?: string[]
    dismissed?: { from?: string; title: string; why: string }[]
  }[] = []
  isOut = false
  thinksUntil?: Promise<void>
  mostAtOnce = 0
  onAsk?: (ask: ScoreAsk) => Promise<void>
  private asksNow = 0
  private readonly said = new Map<string, Said>()

  says(id: string, said: Said): void {
    this.said.set(id, said)
  }

  askedAbout(): string[] {
    return this.asks.flatMap((ask) => ask.ids)
  }

  readonly score: LineScorer = async (ask) => {
    const idOf = new Map(
      [...ask.things].map(([key, thing]) => [key, thing.facts.id ?? thing.title])
    )
    this.asks.push({
      ids: [...idOf.values()],
      matters: ask.matters,
      at: Date.now(),
      jobsIn: ask.askForJobsIn?.map(({ name }) => name),
      dismissed: ask.dismissed?.map(({ where, title, why }) => ({ from: where.from, title, why }))
    })
    this.mostAtOnce = Math.max(this.mostAtOnce, ++this.asksNow)
    const said = new Map(this.said)
    const isOut = this.isOut
    await this.onAsk?.(ask)
    await this.thinksUntil
    this.asksNow--
    if (isOut) return { scores: new Map(), anAiAnswered: false }
    const scores: Scored['scores'] = new Map(
      [...idOf].flatMap(([key, id]) => {
        const answer = said.get(id)
        if (answer === NOT_RANKED) return []
        const job = ask.askForJobsIn && !answer?.skip ? { job: ANSWER_IT } : {}
        return [
          [key, { score: 50, level: 'normal', why: `of ${id}`, skip: false, ...job, ...answer }]
        ]
      })
    )
    return { scores, anAiAnswered: true }
  }
}

export class FakeSessions implements SessionsOnThings {
  isReady = true
  private readonly workedOn = new Map<string, SessionOnIt>()
  private readonly listeners = new Set<() => void>()

  ready(): boolean {
    return this.isReady
  }

  async on(things: ThingRef[]): Promise<Map<string, SessionOnIt>> {
    const asked = new Set(things.map((t) => t.id))
    return new Map([...this.workedOn].filter(([id]) => asked.has(id)))
  }

  onChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  opensOn(
    id: string,
    session: SessionOnIt = { sessionRef: `s-${id}`, title: `Work on ${id}` }
  ): void {
    this.workedOn.set(id, session)
    this.tell()
  }

  closesOn(id: string): void {
    this.workedOn.delete(id)
    this.tell()
  }

  private tell(): void {
    for (const listener of this.listeners) listener()
  }
}

export class Mac {
  readonly outside = new OutsideService()
  readonly ai = new FakeAi()
  readonly sessions = new FakeSessions()
  readonly secrets = new Map<string, string>()
  readonly health = new Map<string, ConnectorHealthResult>()
  readonly rang: string[] = []
  readonly notices: HighCardNotice[] = []
  readonly started: StartSessionRequest[] = []
  settings: InboxSettings = { ...DEFAULT_INBOX_SETTINGS }
  looksEveryMin?: number
  aLookMayTakeMs?: number
  sidebar: { path: string; name: string }[] = []
  worktrees: { of: string; folder: string; branch: string; pushedTo: CheckedOut }[] = []
  whyTheAccountCannotBeUsedIn: Record<string, string> = {}
  assigningTheAccount?: () => Promise<boolean>
  serviceOn = true
  seesWhatSessionsAreOn = true
  readsASignIn?: () => null
  whenASessionStarts?: () => Promise<StartSessionOutcome>
  lockHeldBy: Koloft | null = null
  savedInbox: string | null = null

  constructor(readonly folder: string) {}

  get lineFile(): string {
    return path.join(this.folder, 'inbox-line.json')
  }

  async lineFileNow(): Promise<string | null> {
    await BackgroundFile.whenAllWritten()
    return fs.existsSync(this.lineFile) ? fs.readFileSync(this.lineFile, 'utf8') : null
  }

  putTheLineFileBack(text: string | null): void {
    if (text === null) fs.rmSync(this.lineFile, { force: true })
    else fs.writeFileSync(this.lineFile, text)
  }

  openKoloft(opts: { alsoFrom?: LineSource[]; withoutTheService?: true } = {}): Koloft {
    return new Koloft(this, opts)
  }
}

export class Koloft {
  readonly inbox: Inbox
  readonly accounts: ConnectorAccountStore
  readonly bridge: ConnectorInboxBridge
  private readonly checks: ConnectorAccountChecks
  private readonly line: InboxLine
  private pressed: string | undefined

  constructor(
    private readonly mac: Mac,
    opts: { alsoFrom?: LineSource[]; withoutTheService?: true }
  ) {
    this.inbox = new Inbox(
      {
        now: Date.now,
        startSession: (request) => this.startASession(request),
        notifyHighCard: (notice) => {
          mac.rang.push(notice.title)
          mac.notices.push(notice)
        },
        changed: () => {
          mac.savedInbox = JSON.stringify(this.inbox.savedState())
          this.line?.inboxChanged()
        }
      },
      JSON.parse(mac.savedInbox ?? 'null') as SavedInbox | null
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
    const accounts = new ConnectorAccountStore({
      file: () => path.join(mac.folder, 'connectors.json')
    })
    this.accounts = accounts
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
      accounts,
      secrets,
      plugins: [MANIFEST],
      onAccountsChanged: () => this.line.followSettings(),
      onReconnected: () => this.line.lookNow()
    })
    this.checks = new ConnectorAccountChecks({
      registry,
      accounts,
      secrets,
      isPluginOn,
      ...this.bridge.checkCallbacks()
    })
    this.line = new InboxLine({
      inbox: this.inbox,
      scorer: mac.ai.score,
      sessions: mac.sessions,
      settings: () => mac.settings,
      file: mac.lineFile,
      takeLock: () => {
        mac.lockHeldBy ??= this
        return mac.lockHeldBy === this
      },
      releaseLock: () => {
        if (mac.lockHeldBy === this) mac.lockHeldBy = null
      },
      sidebar: () => mac.sidebar,
      folderOnBranch: async (workspace, branches) =>
        folderOnOneOf(
          branches,
          workspace,
          mac.worktrees
            .filter((t) => t.of === workspace)
            .map(({ folder, branch }) => ({ dir: barePath(folder), branch })),
          async (folder) => mac.worktrees.find((t) => t.folder === folder)?.pushedTo
        )
    })
    const service = connectorLineSource(definition, {
      accounts,
      secrets,
      isPluginOn,
      isRemoving: (accountId) => this.bridge.isRemoving(accountId),
      checkOne: (accountId, checkOpts) => this.checks.checkOne(accountId, checkOpts),
      assignAccount: (workspace, connector, account) =>
        this.bridge.assignAccount(workspace, connector, account, true)
    })
    if (service && !opts.withoutTheService)
      this.line.register({
        ...service,
        settingKeys: [A_SETTING_OF_THE_SERVICE],
        everyMin: () => mac.looksEveryMin ?? service.everyMin(),
        lookWithinMs: mac.aLookMayTakeMs,
        accounts: {
          ...service.accounts,
          whyNotIn: async (workspace) => mac.whyTheAccountCannotBeUsedIn[workspace],
          useIn: async (workspace, account) =>
            ((await mac.assigningTheAccount?.()) ?? true) &&
            service.accounts.useIn(workspace, account)
        }
      })
    for (const source of opts.alsoFrom ?? []) this.line.register(source)
    this.checks.start()
    this.line.start()
    onTestFinished(() => this.quit())
  }

  private async startASession(request: StartSessionRequest): Promise<StartSessionOutcome> {
    this.mac.started.push(request)
    const outcome = (await this.mac.whenASessionStarts?.()) ?? {
      ok: true,
      sessionRef: `s${this.mac.started.length}`,
      title: 'New session'
    }
    if (outcome.ok && this.pressed && this.mac.seesWhatSessionsAreOn)
      this.mac.sessions.opensOn(this.pressed, outcome)
    return outcome
  }

  quit(): void {
    this.line.stop()
    this.checks.stop()
  }

  connect(who: string): string {
    const { id } = this.accounts.addAccount({
      connectorId: SERVICE,
      identityKey: who,
      label: who
    })
    this.mac.secrets.set(`${SERVICE}:${id}`, 'token')
    return id
  }

  turnTheService(on: boolean): void {
    this.mac.serviceOn = on
    this.bridge.syncPluginSwitches(() => on, this.checks)
    this.line.followSettings()
  }

  set(change: Partial<InboxSettings>): void {
    this.mac.settings = { ...this.mac.settings, ...change }
    this.line.followSettings()
  }

  savesSettings(...changed: string[]): void {
    this.line.settingsChanged(changed)
  }

  ownerIsAnswering(...ids: string[]): void {
    this.inbox.answering(ids.map((id) => this.card(id).id))
  }

  theSignInNowIs(status: ConnectorAccountStatus, accountId: string): void {
    this.accounts.setStatus(accountId, status)
  }

  macWakes(): void {
    this.line.lookNow()
  }

  giveWorkspace(workspace: string, accountId: string): void {
    this.bridge.assignAccount(workspace, SERVICE, accountId, true)
  }

  accountsUsedIn(workspace: string): string[] {
    return this.accounts.accountsIn(workspace, SERVICE)
  }

  waiting(): InboxCard[] {
    return cardsIn(this.inbox.all(), 'needs-you', { source: `feed:${SERVICE}` }, Date.now())
  }

  done(): InboxCard[] {
    return cardsIn(this.inbox.all(), 'closed', { source: `feed:${SERVICE}` }, Date.now())
  }

  waitingIds(): string[] {
    return this.waiting().map(idOn)
  }

  doneIds(): string[] {
    return this.done().map(idOn)
  }

  card(id: string): InboxCard {
    const cards = this.waiting().filter((c) => idOn(c) === id)
    if (cards.length !== 1) throw new Error(`${cards.length} waiting cards about ${id}`)
    return cards[0]
  }

  lines(): InboxWords[] {
    return this.inbox.snapshot().words.filter(({ above, below }) => above || below)
  }

  dismiss(id: string): void {
    this.inbox.dismiss(this.card(id).id)
  }

  async pressReply(id: string): Promise<void> {
    await this.press(id, 'reply')
  }

  async pressTheJob(id: string): Promise<void> {
    await this.press(id, this.card(id).actions[0].id)
  }

  async askWhereToStart(id: string): Promise<InboxPlace[]> {
    this.inbox.askWhere(this.card(id).id)
    await pass(0)
    return this.card(id).askingWhere ?? []
  }

  private async press(id: string, button: string): Promise<void> {
    this.pressed = id
    this.inbox.press(this.card(id).id, button, {})
    await pass(0)
  }
}

const idOn = (card: InboxCard): string => card.title.replace('Title of ', '')

export const wordsOn = (card: InboxCard): string =>
  card.blocks.map((b) => (b.type === 'text' || b.type === 'quote' ? b.text : '')).join('\n')

export const pass = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms)
}

export const nextLook = (): Promise<void> => pass(UNTIL_THE_NEXT_LOOK)

export async function passFromLookToLook(ms: number): Promise<void> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    vi.setSystemTime(Date.now() + UNTIL_THE_NEXT_LOOK - LINE_TICK_MS)
    await pass(LINE_TICK_MS)
  }
}

export async function macSleepsFor(ms: number, koloft: Koloft): Promise<void> {
  vi.setSystemTime(Date.now() + ms)
  koloft.macWakes()
  await pass(0)
}

export function newMac(): Mac {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 1, 9) })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  return new Mac(
    tempFolderGoneAfterTheTest('koloft-inbox-line-', () => BackgroundFile.whenAllWritten())
  )
}

export interface OneAccount {
  mac: Mac
  koloft: Koloft
  work: string
  mail: Mailbox
}

export async function koloftWithOneAccount(
  given: { settings?: Partial<InboxSettings>; before?: (mac: Mac, mail: Mailbox) => void } = {}
): Promise<OneAccount> {
  const mac = newMac()
  mac.settings = { ...mac.settings, ...given.settings }
  const mail = mac.outside.box(WORK)
  given.before?.(mac, mail)
  const koloft = mac.openKoloft()
  const work = koloft.connect(WORK)
  await pass(UNTIL_THE_FIRST_LOOK)
  return { mac, koloft, work, mail }
}

export async function reopen(mac: Mac): Promise<Koloft> {
  const again = mac.openKoloft()
  await pass(UNTIL_THE_FIRST_LOOK)
  return again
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
