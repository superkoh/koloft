import { hash } from 'crypto'
import fs from 'fs'
import path from 'path'
import { MODEL_AT_CAPACITY, type BackendId, type SessionStatus } from '@shared/types'

import { formatFailedTurnReply, type Turn } from '@shared/turns'
import { newerSnowflake } from '@plugins/discord/shared/channels'
import { safeDownloadName } from '@shared/downloadName'
import { errorText } from '@core/errorText'
import {
  BYTES_PER_FILE,
  type DiscordAttachment,
  type DiscordFile,
  type DiscordLink,
  type DiscordMessage
} from './link'
import { splitForDiscord } from './split'
import { toDiscordMarkdown } from './markdown'
import { CONDUCTOR_ACCENT, type Card } from './cards'
import type { PlacedAsk } from './buttons'
import { didNotRun, slashCommandProblem, waitingForAnswer } from '@shared/slashCommands'
import type { PendingAsk } from '@core/agent/ask'
import { DISCORD_PREFIX } from '@plugins/discord/api'
import type { HandOver, HandingMarks, Recipient } from '@plugins/sessions/api'
import {
  ANSWER_NOT_TAKEN,
  askHow,
  dialogView,
  NO_TAKEN_WORDS_NOT_SENT,
  type DialogView
} from '@plugins/sessions/main/dialog'
import type { SessionAsks } from '@plugins/sessions/main/sessionAsks'

export const OFFLINE_REPLY = 'Koloft was offline, this message was not delivered.'
export const butlerAsks = (name: string): string => `❓ **${name}** is waiting for you.`
const helperOf = (helper: string, butler: string): string => `${helper} (${butler}'s helper)`
export const unreadableInRoom = (butler: string, lobby: string | undefined): string =>
  `Koloft cannot read this question from here. Ask ${butler}${lobby ? ` in ${lobby}` : ''} to press its keys for you.`
export const answerItFirst = (name: string): string =>
  `${name} asked you the question above. Answer it first; this message was not delivered.`
const filesAreNoAnswer = (name: string): string =>
  `${name} is waiting for an answer, so this message and its files were not delivered. Answer it first, then send the files again.`

const QUEUED = '⏳'
const DELIVERED = '✅'
const PAGE = 100
const THE_TURN_IT_ANSWERED_GOES_ON: ReadonlySet<string> = new Set([
  ANSWER_NOT_TAKEN,
  NO_TAKEN_WORDS_NOT_SENT
])
export const HELD_ASKS_CHECKED_EVERY_MS =
  (process.env.KOLOFT_TEST_BACKGROUND === '1' && Number(process.env.KOLOFT_HELD_ASKS_CHECK_MS)) ||
  30_000

const A_TURN_AT_REST_HAS_SAID_ITS_REPLY_AFTER_MS = 10_000

export interface Destination extends Recipient {
  channelId: string
  typeCommand(tab: string, command: string): Promise<void>
  seen(messageId: string): void
  ownerSpoke?(): void
}

export interface CaughtUpChannel {
  channelId: string
  lastMessageId?: string
  seen(messageId: string): void
  handsOverTo?: Destination
}

export interface RelayDeps {
  backendOf(tabId: string): BackendId | undefined
  status(tabId: string): SessionStatus | undefined
  awaitsInput(tabId: string): boolean
  asks: Pick<
    SessionAsks,
    | 'listen'
    | 'dialogOpen'
    | 'typable'
    | 'takesCommand'
    | 'askNow'
    | 'whoAsks'
    | 'stillAsks'
    | 'takesAReplyNow'
    | 'answerSession'
  >
  link: Pick<DiscordLink, 'post' | 'upload' | 'react' | 'messages' | 'card'>
  download(url: string): Promise<Buffer>
  owner(): string | undefined
  ownerAway(): boolean
  butlerName(): string
  destinationOf(channelId: string): Destination | undefined
  channels(): CaughtUpChannel[]
  replyChannelOf(tabId: string): string | undefined
  putDownRoomOf(tabId: string): string | undefined
  isPutDown(channelId: string): boolean
  foldIfPutDown(channelId: string): void
  askChannelOf(tabId: string): string | undefined
  lobbyLink(): string | undefined
  helperTitle(tabId: string): string | undefined
  inRoom(tabId: string): boolean
  withButtons(tabId: string, askId: string, view: DialogView, card: Card): Card
  askPlaced(card: Card, at: PlacedAsk | undefined): void
  handOver: Pick<HandOver, 'hand' | 'delivering'>
  turnOver(tabId: string): boolean
  ownerTookOver(tabId: string): void
  ownerSpoke(tabId: string): void
  replyNotTaken(tabId: string): void
  attachmentsDir: string
}

type DiscordAnswer = 'message' | 'turn'
type AnswerClaim = { answer: DiscordAnswer; said?: string }

type SendTo = (channelId: string) => Promise<void>

interface QueuedCard {
  channelId: string
  stillAsked(): boolean
}

function slashTextOf(content: string): string | undefined {
  const text = content.trim()
  return text.startsWith('/') ? text : undefined
}

function withoutOne(texts: string[], text: string): string[] {
  const i = texts.indexOf(text)
  return i < 0 ? texts : [...texts.slice(0, i), ...texts.slice(i + 1)]
}

const fromDiscord = (line: { text: string }): boolean => line.text.startsWith(DISCORD_PREFIX)

function failedTurnDiscordText(turn: Turn): string {
  return formatFailedTurnReply(turn, '⚠ Turn failed')
}

function addAfter(sending: Map<string, Promise<void>>, key: string, step: Promise<unknown>): void {
  const done: Promise<void> = Promise.allSettled([sending.get(key), step]).then(() => {
    if (sending.get(key) === done) sending.delete(key)
  })
  sending.set(key, done)
}

interface Typed {
  quiet: boolean
  said: string
  putBackOnce?: boolean
}

interface RunningTurn {
  took: Typed[]
  joinedByWordsNotHandedOver: boolean
}

function typedIn<T extends Pick<Typed, 'said'>>(turn: Turn, typed: T[]): Set<T> {
  const taken = new Set<T>()
  for (const line of turn.said) {
    let rest = line.text
    for (const t of typed) {
      const at = taken.has(t) ? -1 : rest.indexOf(t.said)
      if (at < 0) continue
      taken.add(t)
      rest = rest.slice(0, at) + rest.slice(at + t.said.length)
    }
  }
  return taken
}

export class DiscordRelay {
  private commands = 0
  private seenLive = new Set<string>()
  private posted = new Map<string, string>()
  private lastAskInTheRoom = new Map<string, string>()
  private seenAsAsked = new Map<string, string>()
  private quietTexts = new Map<string, string[]>()
  private typedNotStarted = new Map<string, Typed[]>()
  private running = new Map<string, RunningTurn>()
  private typedToTheRunBefore = new Map<string, Typed[]>()
  private answering = new Map<string, AnswerClaim[]>()
  private untilForgotten = new Map<string, symbol>()
  private held = new Set<string>()
  private answerGoingIn = new Map<string, Promise<void>>()
  private unreadable = new Set<string>()
  private replyLost = new Set<string>()
  private sendsRefused = new Map<string, Set<string>>()
  private restCheck = new Map<string, NodeJS.Timeout>()
  private shownNotSent = new Map<string, SendTo[]>()
  private sendingByTab = new Map<string, Promise<void>>()
  private sendingByChannel = new Map<string, Promise<void>>()
  private queuedCards = new Map<string, QueuedCard[]>()
  private heldCheck: ReturnType<typeof setInterval> | undefined

  constructor(private d: RelayDeps) {
    d.asks.listen({
      asked: (tab, ask) => {
        this.seenAsAsked.set(tab, ask.id)
        this.postAsked(tab, ask)
      },
      answerGoingIn: (tab) => void this.posted.delete(tab)
    })
  }

  answeringDiscord(tab: string): boolean {
    return !!this.answering.get(tab)?.length
  }

  reaches(tab: string): boolean {
    return this.answeringDiscord(tab) || this.d.ownerAway()
  }

  lostAReply(tab: string): boolean {
    return this.replyLost.has(tab)
  }

  private atRest(tab: string): boolean {
    const status = this.d.status(tab)
    return status === 'waiting' || status === 'idle'
  }

  private replyNotTaken(tab: string): void {
    if (!this.d.status(tab)) return
    this.replyLost.add(tab)
    if (!this.atRest(tab)) return
    this.d.replyNotTaken(tab)
    this.replyLost.delete(tab)
  }

  private answersDiscord(tab: string, answer: DiscordAnswer, said?: string): AnswerClaim {
    const claim = { answer, said }
    this.answering.set(tab, [...(this.answering.get(tab) ?? []), claim])
    return claim
  }

  private answersAnAsk(tab: string): boolean {
    return this.d.status(tab) === 'approval' || this.d.awaitsInput(tab) || !!this.d.asks.askNow(tab)
  }

  private typedMarks(quiet: boolean): HandingMarks {
    let typed: Typed | undefined
    return {
      handing: (tab, said) => {
        typed = { quiet, said }
        this.typedNotStarted.set(tab, [...(this.typedNotStarted.get(tab) ?? []), typed])
      },
      notHanded: (tab) => {
        const left = (this.typedNotStarted.get(tab) ?? []).filter((t) => t !== typed)
        this.typedNotStarted.set(tab, left)
      }
    }
  }

  plainMarks(): HandingMarks {
    return this.typedMarks(false)
  }

  private answerMarks(answer: DiscordAnswer): HandingMarks {
    let claim: AnswerClaim | undefined
    let startsATurn = false
    const order = answer === 'message' ? this.plainMarks() : undefined
    return {
      handing: (tab, said) => {
        startsATurn = this.d.turnOver(tab) && !this.answersAnAsk(tab)
        order?.handing(tab, said)
        claim = this.answersDiscord(tab, answer, answer === 'message' ? said : undefined)
      },
      notHanded: (tab, said) => {
        order?.notHanded(tab, said)
        this.answering.set(
          tab,
          (this.answering.get(tab) ?? []).filter((c) => c !== claim)
        )
      },
      handed: (tab) => {
        if (startsATurn) this.d.ownerTookOver(tab)
        if (answer === 'message') this.d.ownerSpoke(tab)
      }
    }
  }

  private holds(tab: string): boolean {
    if (this.reaches(tab)) {
      this.held.delete(tab)
      return false
    }
    this.held.add(tab)
    this.heldCheck ??= setInterval(() => this.checkHeld(), HELD_ASKS_CHECKED_EVERY_MS).unref()
    return true
  }

  checkHeld(): void {
    const away = this.d.ownerAway()
    for (const tab of [...this.held]) {
      if (!away && this.d.asks.dialogOpen(tab)) continue
      this.held.delete(tab)
      if (away) this.postOpenAsk(tab)
    }
    if (this.held.size) return
    clearInterval(this.heldCheck)
    this.heldCheck = undefined
  }

  roomOpened(tab: string): void {
    this.answersDiscord(tab, 'turn')
    this.held.delete(tab)
    const askedIn = this.d.askChannelOf(tab)
    const queued = this.queuedCards.get(tab) ?? []
    const queuedStillAsks = queued.some((card) => card.channelId === askedIn && card.stillAsked())
    if (this.d.asks.askNow(tab) && queuedStillAsks) return
    this.posted.delete(tab)
    this.unreadable.delete(tab)
    this.postOpenAsk(tab)
  }

  private postOpenAsk(tab: string): void {
    const open = this.d.asks.askNow(tab)
    if (open) return this.postAsked(tab, open)
    if (this.d.status(tab) === 'approval' || this.d.awaitsInput(tab)) this.asksUnreadably(tab)
  }

  private posts(channelId: string, text: string, replyTo?: string): Promise<unknown>[] {
    return splitForDiscord(toDiscordMarkdown(text)).map((part) =>
      this.d.link.post(channelId, part, replyTo)
    )
  }

  say(channelId: string, text: string, replyTo?: string): void {
    void Promise.allSettled(this.posts(channelId, text, replyTo))
  }

  private async sayAndFold(
    channelId: string,
    text: string
  ): Promise<PromiseSettledResult<unknown>[]> {
    const posted = await Promise.allSettled(this.posts(channelId, text))
    this.d.foldIfPutDown(channelId)
    return posted
  }

  private async sayItsReply(tab: string, channelId: string, reply: string): Promise<void> {
    const posted = await this.sayAndFold(channelId, reply)
    if (posted.some((p) => p.status === 'rejected')) this.replyNotTaken(tab)
  }

  card(channelId: string, card: Card): Promise<void> {
    return this.d.link.card(channelId, card).then(
      () => undefined,
      () => undefined
    )
  }

  async send(tab: string, channelId: string, files: DiscordFile[], text: string): Promise<void> {
    const what = [text, ...files.map((f) => f.name + hash('sha256', f.data))].join('\0')
    try {
      await this.sendParts(channelId, files, splitForDiscord(toDiscordMarkdown(text)))
      this.sendsRefused.get(tab)?.delete(what)
    } catch (error) {
      if (this.d.status(tab))
        this.sendsRefused.set(tab, new Set([...(this.sendsRefused.get(tab) ?? []), what]))
      if (this.atRest(tab)) this.cameToRest(tab)
      throw error
    }
  }

  cameToRest(tab: string): void {
    if (!this.sendsRefused.get(tab)?.size) return
    clearTimeout(this.restCheck.get(tab))
    const check = setTimeout(() => {
      this.restCheck.delete(tab)
      if (this.atRest(tab)) this.settleSends(tab, false)
    }, A_TURN_AT_REST_HAS_SAID_ITS_REPLY_AFTER_MS).unref()
    this.restCheck.set(tab, check)
  }

  private settleSends(tab: string, itsReplyIsPosted: boolean): void {
    const refused = this.sendsRefused.get(tab)
    this.sendsRefused.delete(tab)
    if (refused?.size && !itsReplyIsPosted) this.replyNotTaken(tab)
  }

  async sendParts(channelId: string, files: DiscordFile[], parts: string[]): Promise<void> {
    const [first = '', ...more] = parts
    try {
      await (files.length
        ? this.d.link.upload(channelId, files, first)
        : this.d.link.post(channelId, first))
      for (const part of more) await this.d.link.post(channelId, part)
    } finally {
      this.d.foldIfPutDown(channelId)
    }
  }

  private react(m: DiscordMessage, emoji: string, on: boolean): void {
    void this.d.link.react(m.channelId, m.id, emoji, on).catch(() => undefined)
  }

  onMessage(m: DiscordMessage): void {
    if (m.authorId !== this.d.owner()) return
    const dest = this.d.destinationOf(m.channelId)
    if (!dest) return
    this.seenLive.add(m.id)
    this.take(dest, m)
  }

  private take(dest: Destination, m: DiscordMessage): void {
    dest.ownerSpoke?.()
    const tab = dest.liveTab()
    if (tab && this.held.delete(tab) && this.d.asks.dialogOpen(tab)) {
      this.answersDiscord(tab, 'turn')
      this.postOpenAsk(tab)
      this.say(m.channelId, answerItFirst(dest.name), m.id)
      dest.seen(m.id)
      return
    }
    const command = m.attachments.length ? undefined : slashTextOf(m.content)
    const refusal = command === undefined ? undefined : this.commandRefusal(tab, command, dest.name)
    if (refusal) {
      this.say(m.channelId, refusal, m.id)
      dest.seen(m.id)
      return
    }
    const answering = command === undefined && tab ? this.answerDialog(tab, m, dest) : undefined
    if (tab && answering) {
      const settled = answering.catch(errorText).then((error) => {
        if (this.answerGoingIn.get(tab) === settled) this.answerGoingIn.delete(tab)
        if (!error || THE_TURN_IT_ANSWERED_GOES_ON.has(error)) this.answersDiscord(tab, 'turn')
        if (error) return this.say(m.channelId, error, m.id)
        this.react(m, DELIVERED, true)
      })
      this.answerGoingIn.set(tab, settled)
      dest.seen(m.id)
      return
    }
    const answerBeforeIt = tab ? this.answerGoingIn.get(tab) : undefined
    if (answerBeforeIt) {
      void answerBeforeIt.then(() => this.take(dest, m))
      return
    }
    const takes =
      command === undefined ? this.d.asks.typable(tab ?? '') : this.d.asks.takesCommand(tab ?? '')
    const waits = !tab || this.d.handOver.delivering(dest.key) || !takes
    if (waits) this.react(m, QUEUED, true)
    const answer: DiscordAnswer = command === undefined ? 'message' : 'turn'
    const clientId = `koloft-discord-${m.id}`
    this.d.handOver.hand(dest, {
      clientId,
      text: command === undefined ? () => this.textOf(m) : async () => command,
      ...(command !== undefined && { typeAsCommand: (t, c) => dest.typeCommand(t, c) }),
      ...this.answerMarks(answer),
      settle: (failed) => {
        if (waits) this.react(m, QUEUED, false)
        if (failed)
          this.say(
            m.channelId,
            command === undefined ? `${failed} This message was not delivered.` : `⚠ ${failed}`,
            m.id
          )
        else this.react(m, DELIVERED, true)
        dest.seen(m.id)
      }
    })
  }

  private commandRefusal(
    tab: string | undefined,
    command: string,
    name: string
  ): string | undefined {
    if (tab && this.d.asks.dialogOpen(tab)) return waitingForAnswer(name, command)
    const problem = slashCommandProblem(command)
    return problem && didNotRun(problem)
  }

  command(dest: Destination, command: string, channelId: string): void {
    this.d.handOver.hand(dest, {
      clientId: `koloft-command-${++this.commands}`,
      text: async () => command,
      typeAsCommand: (t, c) => dest.typeCommand(t, c),
      settle: (failed) => failed && this.say(channelId, `⚠ ${failed}`)
    })
  }

  quietMarks(): HandingMarks {
    const order = this.typedMarks(true)
    return {
      handing: (tab, said) => {
        order.handing(tab, said)
        this.quietTexts.set(tab, [...(this.quietTexts.get(tab) ?? []), said])
      },
      notHanded: (tab, said) => {
        order.notHanded(tab, said)
        this.quietTexts.set(tab, withoutOne(this.quietTexts.get(tab) ?? [], said))
      }
    }
  }

  quietTurn(tab: string): boolean {
    const run = this.running.get(tab)
    return (
      !!run &&
      !run.joinedByWordsNotHandedOver &&
      run.took.length > 0 &&
      run.took.every((t) => t.quiet)
    )
  }

  modelBusy(tab: string): void {
    const channelId = this.d.replyChannelOf(tab)
    if (!channelId || !this.reaches(tab) || this.quietTurn(tab)) return
    this.say(channelId, `⚠ ${MODEL_AT_CAPACITY}.`)
  }

  turnStarted(tab: string): void {
    const before = this.d.status(tab)
    if (before === 'approval') return
    const going = before === 'working' ? this.running.get(tab) : undefined
    if (!going) {
      this.replyLost.delete(tab)
      this.leaveTheRun(tab)
    }
    const [next, ...rest] = this.typedNotStarted.get(tab) ?? []
    this.typedNotStarted.set(tab, rest)
    const run = going ?? { took: [], joinedByWordsNotHandedOver: false }
    this.running.set(tab, run)
    if (next) run.took.push(next)
    else run.joinedByWordsNotHandedOver = true
  }

  startedOver(tab: string): void {
    this.leaveTheRun(tab)
    this.typedNotStarted.delete(tab)
    this.running.delete(tab)
    this.sendsRefused.delete(tab)
  }

  private typedToTheRun(tab: string): Typed[] | undefined {
    const run = this.running.get(tab)
    return run && [...run.took, ...(this.typedNotStarted.get(tab) ?? [])]
  }

  private leaveTheRun(tab: string): void {
    const typed = this.typedToTheRun(tab)
    if (typed) this.typedToTheRunBefore.set(tab, typed)
  }

  private answersAMessageItsRunTook(
    tab: string,
    turn: Turn,
    endedAfterTheNextBegan: boolean
  ): boolean {
    if (!turn.said.some(fromDiscord)) return false
    if (turn.said.every(fromDiscord)) return true
    const isTheRunBefore = endedAfterTheNextBegan && !(this.atRest(tab) && this.running.has(tab))
    const typed = isTheRunBefore ? this.typedToTheRunBefore.get(tab) : this.typedToTheRun(tab)
    if (!typed) return true
    return [...typedIn(turn, typed)].some((t) => t.said.startsWith(DISCORD_PREFIX))
  }

  private claimsLeftBy(tab: string, turn: Turn, endedAfterTheNextBegan: boolean): AnswerClaim[] {
    const claims = this.answering.get(tab) ?? []
    if (!turn.said.some(fromDiscord)) return claims.filter((c) => c.answer === 'message')
    if (!endedAfterTheNextBegan) return []
    const ofMessages = claims.filter((c): c is AnswerClaim & { said: string } => !!c.said)
    const answered: Set<AnswerClaim> = typedIn(turn, ofMessages)
    const newest = claims.findLastIndex((c) => answered.has(c))
    return newest < 0 ? [] : claims.slice(newest + 1)
  }

  private typedSeenEnding(tab: string, turn: Turn, endedAfterTheNextBegan: boolean): void {
    const run = this.running.get(tab)
    const waiting = this.typedNotStarted.get(tab) ?? []
    const taken = typedIn(turn, [...(run?.took ?? []), ...waiting])
    const left = run?.took.filter((t) => !taken.has(t)) ?? []
    const lastTaken = waiting.findLastIndex((t) => taken.has(t))
    const stillWaiting = waiting.slice(lastTaken + 1)
    if (run && endedAfterTheNextBegan && left.length) {
      run.took = left
      return void this.typedNotStarted.set(tab, stillWaiting)
    }
    this.running.delete(tab)
    const putBack = left.filter((t) => !t.putBackOnce)
    for (const t of putBack) t.putBackOnce = true
    this.typedNotStarted.set(tab, [...putBack, ...stillWaiting])
  }

  private async textOf(m: DiscordMessage): Promise<string> {
    const notes = await Promise.all(m.attachments.map((a) => this.fetchAttachment(m.id, a)))
    return [DISCORD_PREFIX, m.content, ...notes].filter(Boolean).join(' ')
  }

  private async fetchAttachment(messageId: string, a: DiscordAttachment): Promise<string> {
    if (a.size > BYTES_PER_FILE)
      return `(${a.filename} was not passed in: it is larger than 20 MB.)`
    const dir = path.join(this.d.attachmentsDir, messageId)
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, safeDownloadName(a.filename))
    fs.writeFileSync(file, await this.d.download(a.url))
    return `(attached file: ${JSON.stringify(file)})`
  }

  turnEnded(
    tabId: string,
    turn: Turn,
    onlyAnsweredANudge = false,
    endedAfterTheNextBegan = false
  ): void {
    const isOwed =
      turn.cutShort !== 'interrupted' &&
      this.answersAMessageItsRunTook(tabId, turn, endedAfterTheNextBegan)
    this.typedSeenEnding(tabId, turn, endedAfterTheNextBegan)
    this.shownNotSent.delete(tabId)
    const answers = turn.said.some(fromDiscord)
    const reaches = answers || this.reaches(tabId)
    this.answering.set(tabId, this.claimsLeftBy(tabId, turn, endedAfterTheNextBegan))
    const left = [...(this.quietTexts.get(tabId) ?? [])]
    let quiet = turn.said.length > 0
    for (const line of turn.said) {
      const i = left.findIndex((t) => line.text.includes(t))
      if (i < 0) quiet = false
      else left.splice(i, 1)
    }
    this.quietTexts.set(tabId, left)
    const postsNoReply = quiet || onlyAnsweredANudge || !turn.reply.trim()
    const channelId =
      this.d.replyChannelOf(tabId) ?? (isOwed ? this.d.putDownRoomOf(tabId) : undefined)
    this.settleSends(tabId, !!channelId && reaches && !postsNoReply)
    if (quiet || !channelId || !reaches) return
    if (turn.cutShort === 'failed')
      return void this.sayAndFold(channelId, failedTurnDiscordText(turn))
    if (postsNoReply) return
    this.afterItsCopies(tabId, channelId, isOwed, () =>
      this.sayItsReply(tabId, channelId, turn.reply)
    )
  }

  private afterItsCopies(
    tab: string,
    channelId: string,
    isOwed: boolean,
    post: () => Promise<void>
  ): void {
    const copies = this.sendingByTab.get(tab)
    if (!copies) return void post()
    const token = this.untilForgotten.get(tab) ?? Symbol(tab)
    this.untilForgotten.set(tab, token)
    this.cardsWaitFor(
      tab,
      channelId,
      copies.then(() => {
        const stillGoesThere = isOwed || !this.d.isPutDown(channelId)
        if (this.untilForgotten.get(tab) === token && stillGoesThere) void post()
      })
    )
  }

  commandResult(tab: string, channelId: string, card: Card): void {
    this.afterItsCopies(tab, channelId, true, () =>
      this.card(channelId, card).then(() => this.d.foldIfPutDown(channelId))
    )
  }

  askerName(tab: string): string {
    const helper = this.d.helperTitle(tab)
    const butler = this.d.butlerName()
    return helper === undefined ? butler : this.d.inRoom(tab) ? helper : helperOf(helper, butler)
  }

  private askCard(tab: string, ask: PendingAsk): Card {
    const view = dialogView(ask, this.d.asks.whoAsks(tab))
    const card: Card = {
      accent: CONDUCTOR_ACCENT,
      header: butlerAsks(this.askerName(tab)),
      body: view.text,
      footer: `-# ${askHow(ask)}`
    }
    return view.choices.length ? this.d.withButtons(tab, ask.id, view, card) : card
  }

  asksUnreadably(tab: string): void {
    const channelId = this.d.askChannelOf(tab)
    if (
      !channelId ||
      !this.d.inRoom(tab) ||
      this.unreadable.has(tab) ||
      this.d.asks.dialogOpen(tab)
    )
      return
    if (this.holds(tab)) return
    this.unreadable.add(tab)
    const card: Card = {
      accent: CONDUCTOR_ACCENT,
      header: butlerAsks(this.askerName(tab)),
      body: unreadableInRoom(this.d.butlerName(), this.d.lobbyLink())
    }
    this.afterShownNotSent(
      tab,
      channelId,
      () => void this.card(channelId, card),
      () => this.unreadable.has(tab) && !this.d.asks.dialogOpen(tab)
    )
  }

  stoppedAsking(tab: string): void {
    this.unreadable.delete(tab)
    if (!this.d.asks.askNow(tab)) this.posted.delete(tab)
  }

  sendWithNextAsk(tab: string, send: SendTo): void {
    this.shownNotSent.set(tab, [...(this.shownNotSent.get(tab) ?? []), send])
  }

  cardsWaitFor(tab: string, channelId: string, step: Promise<unknown>): void {
    addAfter(this.sendingByTab, tab, step)
    addAfter(this.sendingByChannel, channelId, step)
  }

  private afterShownNotSent(
    tab: string,
    channelId: string,
    post: () => void,
    stillAsked: () => boolean
  ): void {
    const sends = this.shownNotSent.get(tab) ?? []
    const before = this.sendingByChannel.get(channelId)
    if (!before && !sends.length) return post()
    this.shownNotSent.delete(tab)
    const queued: QueuedCard = { channelId, stillAsked }
    this.queuedCards.set(tab, [...(this.queuedCards.get(tab) ?? []), queued])
    this.cardsWaitFor(
      tab,
      channelId,
      sends
        .reduce(
          (sent, send) => sent.then(() => send(channelId)).catch(() => undefined),
          before ?? Promise.resolve()
        )
        .then(() => {
          const left = (this.queuedCards.get(tab) ?? []).filter((card) => card !== queued)
          if (left.length) this.queuedCards.set(tab, left)
          else this.queuedCards.delete(tab)
          if (stillAsked()) post()
        })
    )
  }

  private postAsk(
    tab: string,
    channelId: string,
    askId: string,
    card: Card,
    stillAsked: () => boolean
  ): void {
    this.afterShownNotSent(
      tab,
      channelId,
      () => {
        void this.d.link
          .card(channelId, card)
          .then(
            (ids) => {
              if (this.posted.get(tab) === askId) this.lastAskInTheRoom.set(tab, askId)
              return ids.at(-1)
            },
            () => {
              if (this.posted.get(tab) === askId) this.posted.delete(tab)
              return undefined
            }
          )
          .then((messageId) => {
            if (card.buttons?.length)
              this.d.askPlaced(card, messageId ? { channelId, messageId } : undefined)
          })
      },
      stillAsked
    )
  }

  private postAsked(tab: string, ask: PendingAsk): void {
    const channelId = this.d.askChannelOf(tab)
    if (!channelId || this.posted.get(tab) === ask.id || this.holds(tab)) return
    this.posted.set(tab, ask.id)
    const stillAsked = this.d.asks.stillAsks(tab, ask.id)
    this.postAsk(tab, channelId, ask.id, this.askCard(tab, ask), stillAsked)
  }

  askedAtItsState(tab: string, ask: PendingAsk): void {
    if (this.seenAsAsked.get(tab) !== ask.id) this.postAsked(tab, ask)
  }

  private answerDialog(
    tab: string,
    m: DiscordMessage,
    dest: Destination
  ): Promise<string | undefined> | undefined {
    const posted = this.posted.get(tab)
    const open = this.d.asks.askNow(tab)
    if (open?.id !== posted) this.posted.delete(tab)
    if (!this.d.asks.takesAReplyNow(tab)) return undefined
    if (m.attachments.length) {
      this.answersDiscord(tab, 'turn')
      this.postOpenAsk(tab)
      return Promise.resolve(filesAreNoAnswer(dest.name))
    }
    const askId = this.lastAskInTheRoom.get(tab)
    if (open && open.id !== askId) {
      this.answersDiscord(tab, 'turn')
      this.postOpenAsk(tab)
      return Promise.resolve(answerItFirst(dest.name))
    }
    return this.d.asks.answerSession(tab, m.content, {
      toItsCard: open?.id === posted,
      askId,
      sayAsItsOwnMessage: () => this.handedAsAMessage(dest, m)
    })
  }

  private handedAsAMessage(dest: Destination, m: DiscordMessage): Promise<string | undefined> {
    return new Promise((resolve) =>
      this.d.handOver.hand(dest, {
        clientId: `koloft-discord-${m.id}`,
        text: () => this.textOf(m),
        ...this.answerMarks('message'),
        settle: resolve
      })
    )
  }

  forget(tab: string): void {
    this.posted.delete(tab)
    this.lastAskInTheRoom.delete(tab)
    this.seenAsAsked.delete(tab)
    this.answering.delete(tab)
    this.untilForgotten.delete(tab)
    this.held.delete(tab)
    this.unreadable.delete(tab)
    this.replyLost.delete(tab)
    this.startedOver(tab)
    this.typedToTheRunBefore.delete(tab)
    this.quietTexts.delete(tab)
    this.shownNotSent.delete(tab)
    this.sendingByTab.delete(tab)
    this.queuedCards.delete(tab)
  }

  // PLATFORM§39
  private missed(c: CaughtUpChannel, m: DiscordMessage): boolean {
    if (!c.handsOverTo) {
      this.say(c.channelId, OFFLINE_REPLY, m.id)
      return false
    }
    this.seenLive.add(m.id)
    this.take(c.handsOverTo, m)
    return true
  }

  private async catchUpOn(c: CaughtUpChannel, owner: string | undefined): Promise<void> {
    if (!c.lastMessageId) {
      const [latest] = await this.d.link.messages(c.channelId, undefined, 1)
      if (latest) c.seen(latest.id)
      return
    }
    let after = c.lastMessageId
    let handedOver = false
    for (;;) {
      const page = await this.d.link.messages(c.channelId, after, PAGE)
      for (const m of page.sort((x, y) => (newerSnowflake(x.id, y.id) ? 1 : -1))) {
        if (!m.bot && m.authorId === owner && !this.seenLive.has(m.id))
          handedOver = this.missed(c, m) || handedOver
        after = m.id
      }
      if (page.length < PAGE) break
    }
    if (!handedOver) c.seen(after)
  }

  async catchUp(): Promise<void> {
    const owner = this.d.owner()
    await Promise.allSettled(this.d.channels().map((c) => this.catchUpOn(c, owner)))
  }
}
