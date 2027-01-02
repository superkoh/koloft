import type { BackendId } from '@shared/types'
import { formatFailedTurnReply, type Turn } from '@shared/turns'
import { waitingForAnswer } from '@shared/slashCommands'
import type { CommandOutput } from '@core/agent/commandOutput'
import type { AgentManifest, ReportInPages, ReportPage } from '@core/agent/manifest'
import { sleep } from '@core/sleep'
import { A_COMMAND_WITH_ITS_CHOICE_AFTER_IT, agentManifest } from '@core/agent/registry'
import { ESC } from '@shared/lineEditKeys'
import { errorText } from '@core/errorText'
import { codeBlock, withoutBlankEdges } from './messageText'

export const WAITS_FOR_IDLE_MS = 10 * 60_000
export const NOTHING_CAME_BACK_MS = 8000
export const MORE_OUTPUT_SETTLES_MS = 1500
// CC§2
export const A_REPLY_WRITTEN_AFTER_ITS_TURN_ENDED_LANDS_WITHIN_MS = 10_000
export const RESULT_WITHIN_MS = 10 * 60_000
const CLOSE_THE_COMMAND_MENU = ESC
// CC§11 CC§12
const PANEL_CLOSES_WITHIN_MS = 500
const ESC_PRESSES_AT_MOST = 3
// CODEX§21 AGY§23
export const SCREEN_SHOWS_THE_OUTPUT_MS = 1200
export const AN_ENTER_LANDS_WITHIN_MS = 2000
// AGY§23
export const A_TURN_SHOWS_AFTER_WHAT_STARTS_IT_WITHIN_MS = 6000
export const A_MESSAGE_THAT_WAITED_FOR_A_TURN_STARTS_ITS_OWN_WITHIN_MS = 1000
const LOOKS_AGAIN_IF_IT_MAY_TYPE_EVERY_MS = 50
// CODEX§21
const A_PAGE_TURNS_WITHIN_MS = 3000
const A_TURNING_PAGE_IS_READ_EVERY_MS = 100
const WHAT_A_QUESTION_COVERED_IS_BACK_WITHIN_MS = 500

export interface SlashTarget {
  name: string
  tabId: string
  overseer: boolean
}

export interface SlashDeps {
  backendOf(tabId: string): BackendId | undefined
  keyOf(tabId: string): string | undefined
  turnOver(tabId: string): boolean
  asking(tabId: string): boolean
  takesTyping(tabId: string): boolean
  panelOpen(tabId: string, screen?: string[]): Promise<boolean | undefined>
  screen(tabId: string): Promise<string[] | undefined>
  nextMirrorPull(tabId: string): Promise<void> | undefined
  ownerPressedAKeySince(tabId: string, at: number): boolean
  ownerPressedEnterSince(tabId: string, at: number): boolean
  timesKoloftReached(tabId: string): number
  koloftReachedAt(tabId: string): number | undefined
  aMessageIsOnItsWay(tabId: string): boolean
  turnSince(tabId: string): number
  ownerTypedWordsSince(tabId: string, at: number): boolean
  ownerHasUnsentWords(tabId: string): boolean
  ready(tabId: string, ready: () => boolean, ms: number): Promise<boolean>
  withPastedPicturesWhereTheTabRuns(tabId: string, text: string): Promise<string>
  exclusive(tabId: string, typing: () => Promise<boolean>): Promise<boolean>
  typeNow(tabId: string, keys: string[], stillWanted: () => boolean): Promise<boolean>
}

export interface SlashResult {
  target: SlashTarget
  header: string
  body: string
}

export interface SlashReplyTo {
  where: string
  say(text: string): void
  result(r: SlashResult): void
}

export const toCaller = (tell: (text: string) => void): SlashReplyTo => ({
  where: 'hand you what it prints',
  say: tell,
  result: (r) => tell(`${r.header}\n${r.body}`)
})

interface Pending {
  target: SlashTarget
  text: string
  to: SlashReplyTo
  typedAt: number
  typing: number
  keyBefore?: string
  koloftReachedBefore: number
  outputs: CommandOutput[]
  worked: boolean
  turnEnded: boolean
  report?: 'being read' | 'read'
  reply?: string
  newKey?: string
  pressedEsc: boolean
  screen?: string[]
  screenBeforeTyping?: string
  timers: ReturnType<typeof setTimeout>[]
  settle?: ReturnType<typeof setTimeout>
  mirrorPull?: Promise<void>
}

// CC§12 CODEX§21 AGY§23
export function commandKeys(text: string, backend: BackendId | undefined): string[] {
  const keys = backend && agentManifest(backend).inputBoxKeys
  return [
    ...(keys ? keys.clearALeftoverCommand : []),
    text,
    ...(keys ? keys.makeEnterRunTheTypedText : [CLOSE_THE_COMMAND_MENU]),
    '\r'
  ]
}

const SCREEN_LINES_IN_A_RESULT = 40

const withoutSpaces = (text: string): string => text.replace(/\s/g, '')

const screenBlock = (shown: string[]): string => codeBlock(shown.slice(-SCREEN_LINES_IN_A_RESULT))

const holdTheSameFields = (a: ReportPage, b: ReportPage): boolean =>
  a.rowsByField.size === b.rowsByField.size &&
  [...a.rowsByField.keys()].every((field) => b.rowsByField.has(field))

const holdTheSameRows = (a: ReportPage, b: ReportPage): boolean =>
  holdTheSameFields(a, b) &&
  [...a.rowsByField].every(([field, rows]) => b.rowsByField.get(field) === rows)

const MAYBE_NOT_ALL_OF_IT = 'Koloft may not have read every page of it in full.'

function joinedPages(pages: ReportPage[], readEveryPage: boolean): string {
  const rowsByField = new Map(pages.flatMap((page) => [...page.rowsByField]))
  const report = codeBlock([pages[0].title, '', ...rowsByField.values()])
  const readAllOfIt = readEveryPage && !pages.some((page) => page.cutOffByTheWindow)
  return readAllOfIt ? report : `${report}\n${MAYBE_NOT_ALL_OF_IT}`
}

// CODEX§21
function screenShot(lines: string[] | undefined): string | undefined {
  const shown = withoutBlankEdges(lines ?? [])
  if (!shown.length) return undefined
  return `It printed nothing Koloft can read, so here is its screen:\n${screenBlock(shown)}`
}

const NOTHING_READABLE =
  'It printed nothing Koloft can read, and its screen could not be read either.'
const NOTHING_BEFORE_THE_OWNERS_TURN = 'It printed nothing Koloft can read.'

function resultOf(
  p: Pending,
  screen: string[] | undefined,
  noScreen = NOTHING_READABLE
): SlashResult | undefined {
  const details = p.outputs.filter((o) => o.kind === 'details').map((o) => o.text)
  const printed = p.outputs.filter((o) => o.kind !== 'details').map((o) => o.text)
  const said = details.length && !p.worked ? details : printed
  const body: string[] = []
  if (p.newKey) body.push(`It is a new conversation now, with the id ${p.newKey}.`)
  if (p.reply && !p.target.overseer && !p.report) body.push(p.reply)
  else if (said.length) body.push(said.join('\n\n'))
  if (!body.length && p.reply) return undefined
  if (!body.length && p.worked) body.push('Done.')
  if (!body.length) body.push(screenShot(screen) ?? noScreen)
  if (p.pressedEsc)
    body.push(
      `Nothing came back within ${NOTHING_CAME_BACK_MS / 1000} seconds, so Koloft pressed Esc to close any menu it had opened. A command that asks you to pick something needs its choice written after it${A_COMMAND_WITH_ITS_CHOICE_AFTER_IT ? `, like ${A_COMMAND_WITH_ITS_CHOICE_AFTER_IT}` : ''}.`
    )
  return {
    target: p.target,
    header: `⌨️ **${p.target.name}** ran ${p.text}:`,
    body: body.join('\n\n')
  }
}

export class SlashCommands {
  private pending = new Map<string, Pending>()
  private typings = 0
  private line = new Map<string, Promise<void>>()
  private lastTyped = new Map<string, { typing: number; text: string; typedAt: number }>()

  constructor(private d: SlashDeps) {}

  running(tab: string): boolean {
    return this.pending.has(tab)
  }

  run(target: SlashTarget, text: string, to: SlashReplyTo): string {
    if (this.d.asking(target.tabId)) return waitingForAnswer(target.name, text)
    const ack =
      this.d.takesTyping(target.tabId) &&
      !this.line.has(target.tabId) &&
      !this.pending.has(target.tabId)
        ? `Typing ${text} into ${target.name}; Koloft will ${to.where}.`
        : `${target.name} is busy; Koloft will type ${text} once its turn ends, and ${to.where}.`
    void this.typeWhenIdle(target, text, to).catch((error: unknown) =>
      to.say(`⚠ ${errorText(error)}`)
    )
    return ack
  }

  private aTurnMayBeAboutToStart(tab: string): boolean {
    const turnSince = this.d.turnSince(tab)
    const nothingHeardSince = Math.max(
      turnSince,
      Date.now() - A_TURN_SHOWS_AFTER_WHAT_STARTS_IT_WITHIN_MS
    )
    return (
      this.pending.has(tab) ||
      this.d.aMessageIsOnItsWay(tab) ||
      Date.now() - turnSince < A_MESSAGE_THAT_WAITED_FOR_A_TURN_STARTS_ITS_OWN_WITHIN_MS ||
      (this.d.koloftReachedAt(tab) ?? 0) > nothingHeardSince ||
      this.d.ownerPressedEnterSince(tab, nothingHeardSince)
    )
  }

  private takesACommand(tab: string): boolean {
    return this.d.takesTyping(tab) && !this.aTurnMayBeAboutToStart(tab)
  }

  typeWhenIdle(target: SlashTarget, text: string, to: SlashReplyTo): Promise<void> {
    const tab = target.tabId
    const typeIt = async (): Promise<void> =>
      this.typeNextInLine(target, await this.d.withPastedPicturesWhereTheTabRuns(tab, text), to)
    const commandsAhead = this.line.get(tab)
    const typed = commandsAhead ? commandsAhead.then(typeIt) : typeIt()
    const done = typed.catch(() => undefined)
    this.line.set(tab, done)
    void done.then(() => {
      if (this.line.get(tab) === done) this.line.delete(tab)
    })
    return typed
  }

  private async typeNextInLine(target: SlashTarget, text: string, to: SlashReplyTo): Promise<void> {
    const tab = target.tabId
    const until = Date.now() + WAITS_FOR_IDLE_MS
    const idle = (): boolean => this.d.takesTyping(tab)
    for (;;) {
      if (this.d.asking(tab)) throw new Error(waitingForAnswer(target.name, text))
      if (idle() && this.aTurnMayBeAboutToStart(tab)) {
        await sleep(LOOKS_AGAIN_IF_IT_MAY_TYPE_EVERY_MS)
        continue
      }
      if (!(await this.d.ready(tab, () => idle() || this.d.asking(tab), until - Date.now())))
        throw new Error(
          `${target.name} did not finish its turn within ${WAITS_FOR_IDLE_MS / 60_000} minutes, so ${text} was not typed.`
        )
      let panel = false
      let ownersWords = false
      const typed = await this.d.exclusive(tab, async () => {
        if (!this.takesACommand(tab)) return false
        panel = (await this.d.panelOpen(tab)) === true
        if (panel) return false
        const screenNeeded =
          this.d.ownerHasUnsentWords(tab) || !this.itsTranscriptHoldsWhatItPrints(tab)
        const lines = screenNeeded ? await this.screenOf(tab) : undefined
        ownersWords = !!lines && this.holdsTheOwnersUnsentWords(tab, lines)
        if (ownersWords) return false
        if (!this.takesACommand(tab)) return false
        const before = this.itsTranscriptHoldsWhatItPrints(tab) ? undefined : lines
        const p = this.arm(target, text, to)
        p.screenBeforeTyping = before && withoutBlankEdges(before).join('\n')
        await this.d.typeNow(tab, commandKeys(text, this.d.backendOf(tab)), () => true)
        this.checkTheEnterLanded(tab, p)
        this.readScreenSoon(tab, p)
        return true
      })
      if (typed) return
      if (panel)
        throw new Error(
          `${target.name} shows a menu or a panel right now, so ${text} was not typed: it would land in that menu.`
        )
      if (ownersWords)
        throw new Error(
          `${target.name} has words in its box that the owner has not sent, so ${text} was not typed: it would be mixed with them.`
        )
    }
  }

  // CC§12 CODEX§21 AGY§23
  private holdsTheOwnersUnsentWords(tab: string, lines: string[]): boolean {
    if (!this.d.ownerHasUnsentWords(tab)) return false
    const draft = this.manifestOf(tab)?.pureFunctions.draftInItsInputBox(lines)
    if (!draft) return false
    const last = this.lastTyped.get(tab)
    const koloftsOwnLeftover =
      !!last &&
      !this.d.ownerTypedWordsSince(tab, last.typedAt) &&
      withoutSpaces(draft).includes(withoutSpaces(last.text))
    return !koloftsOwnLeftover
  }

  private arm(target: SlashTarget, text: string, to: SlashReplyTo): Pending {
    const tab = target.tabId
    const p: Pending = {
      target,
      text,
      to,
      typedAt: Date.now(),
      typing: ++this.typings,
      keyBefore: this.d.keyOf(tab),
      koloftReachedBefore: this.d.timesKoloftReached(tab),
      outputs: [],
      worked: false,
      turnEnded: false,
      pressedEsc: false,
      timers: []
    }
    p.timers.push(setTimeout(() => void this.readTheScreen(tab, p, true), NOTHING_CAME_BACK_MS))
    p.timers.push(setTimeout(() => this.finish(tab), RESULT_WITHIN_MS))
    this.pending.set(tab, p)
    this.lastTyped.set(tab, { typing: p.typing, text, typedAt: p.typedAt })
    return p
  }

  private unanswered(tab: string, p: Pending): boolean {
    const switchedConversation = !!p.newKey && p.keyBefore !== undefined
    return this.pending.get(tab) === p && !p.outputs.length && !p.worked && !switchedConversation
  }

  private screenOf(tab: string): Promise<string[] | undefined> {
    return this.d.screen(tab).catch(() => undefined)
  }

  private manifestOf(tab: string): AgentManifest | undefined {
    const backend = this.d.backendOf(tab)
    return backend && agentManifest(backend)
  }

  // AGY§8
  private noTurnRuns(tab: string): boolean {
    return this.d.turnOver(tab) || this.d.takesTyping(tab)
  }

  private stillInTheBox(tab: string, text: string, lines: string[]): boolean {
    return this.manifestOf(tab)?.pureFunctions.draftInItsInputBox(lines) === text.trim()
  }

  // CC§12 CODEX§21 AGY§23
  private checkTheEnterLanded(tab: string, p: Pending): void {
    const enterAgainIfStillTyped = async (): Promise<void> => {
      if (!this.unanswered(tab, p)) return
      const lines = await this.screenOf(tab)
      if (!lines || !this.unanswered(tab, p)) return
      const anotherEnterRunsIt =
        this.stillInTheBox(tab, p.text, lines) &&
        !this.manifestOf(tab)?.pureFunctions.refusedTheCommandLeftInItsBox(lines, p.text)
      if (anotherEnterRunsIt) await this.press(tab, p, ['\r'])
      this.readScreenSoon(tab, p)
    }
    p.timers.push(setTimeout(() => void enterAgainIfStillTyped(), AN_ENTER_LANDS_WITHIN_MS))
  }

  private itsTranscriptHoldsWhatItPrints(tab: string): boolean {
    return this.manifestOf(tab)?.flags.writesWhatASlashCommandPrintsToItsTranscript ?? true
  }

  private readScreenSoon(tab: string, p: Pending): void {
    if (this.itsTranscriptHoldsWhatItPrints(tab)) return
    p.timers.push(
      setTimeout(() => void this.readTheScreen(tab, p, false), SCREEN_SHOWS_THE_OUTPUT_MS)
    )
  }

  // CC§2 CODEX§21 AGY§23
  private async readTheScreen(tab: string, p: Pending, nothingCameBack: boolean): Promise<void> {
    const quiet = (): boolean => this.unanswered(tab, p) && this.noTurnRuns(tab)
    const report = this.manifestOf(tab)?.reportInPages
    const opensAReport = p.text === report?.openedBy
    await this.afterTheQuestionOnScreen(tab)
    const aReportOnScreenIsItsAnswer = (): boolean =>
      quiet() ||
      (opensAReport &&
        this.pending.get(tab) === p &&
        !p.outputs.length &&
        !this.d.ownerPressedAKeySince(tab, p.typedAt))
    if (!aReportOnScreenIsItsAnswer()) return
    const lines = await this.screenOf(tab)
    const shown = withoutBlankEdges(lines ?? [])
    const refused = !!this.manifestOf(tab)?.pureFunctions.refusedTheCommandLeftInItsBox(
      shown,
      p.text
    )
    const firstPage = report?.pageOn(shown)
    if (report && firstPage && aReportOnScreenIsItsAnswer())
      return this.readEveryPage(tab, p, report, firstPage)
    if (!quiet()) return
    const output =
      shown.length > 0 &&
      shown.join('\n') !== p.screenBeforeTyping &&
      (refused || (!nothingCameBack && !this.stillInTheBox(tab, p.text, shown)))
    if (!nothingCameBack && !output) return
    let panel = await this.d.panelOpen(tab, lines)
    if (!quiet()) return
    if (this.d.asking(tab)) return this.readTheScreen(tab, p, nothingCameBack)
    if (output) {
      p.outputs.push({ kind: 'printed', text: screenBlock(shown) })
      const leftover = this.manifestOf(tab)?.inputBoxKeys.clearALeftoverCommand ?? []
      if (refused && leftover.length && !panel) {
        await this.press(tab, p, [...leftover])
        panel = false
      }
    } else p.screen = lines
    await this.closeWhatItDrew(tab, p, panel, !output)
  }

  // CODEX§21
  private async readEveryPage(
    tab: string,
    p: Pending,
    report: ReportInPages,
    firstPage: ReportPage
  ): Promise<void> {
    const pages = [firstPage]
    const printed: CommandOutput = { kind: 'printed', text: joinedPages(pages, false) }
    p.outputs.push(printed)
    p.report = 'being read'
    while (await this.press(tab, p, [report.nextPageKey])) {
      const page = await this.pageAfter(tab, report, pages[pages.length - 1])
      if (!page) break
      const backAtAPageItRead = pages.some((read) => holdTheSameFields(read, page))
      if (!backAtAPageItRead) pages.push(page)
      printed.text = joinedPages(pages, backAtAPageItRead)
      if (backAtAPageItRead) break
    }
    p.report = 'read'
    if (this.pending.get(tab) === p) this.settleSoon(tab, p)
    await this.afterTheQuestionOnScreen(tab)
    const lines = await this.screenOf(tab)
    const stillOpen = lines ? !!report.pageOn(lines) : !this.koloftReachedTheTabSince(tab, p)
    if (stillOpen) await this.press(tab, p, [report.closeKey])
  }

  private async afterTheQuestionOnScreen(tab: string): Promise<void> {
    const asking = (): boolean => this.d.asking(tab)
    if (!asking()) return
    await this.d.ready(tab, () => !asking(), WAITS_FOR_IDLE_MS)
    await sleep(WHAT_A_QUESTION_COVERED_IS_BACK_WITHIN_MS)
  }

  private async pageAfter(
    tab: string,
    report: ReportInPages,
    before: ReportPage
  ): Promise<ReportPage | undefined> {
    const until = Date.now() + A_PAGE_TURNS_WITHIN_MS
    let lastLook: ReportPage | undefined
    while (Date.now() < until) {
      await sleep(A_TURNING_PAGE_IS_READ_EVERY_MS)
      const lines = await this.screenOf(tab)
      const page = lines && report.pageOn(lines)
      const drawnInFull = !!page && !!lastLook && holdTheSameRows(page, lastLook)
      if (drawnInFull && !holdTheSameFields(page, before)) return page
      lastLook = page
    }
    return undefined
  }

  private koloftReachedTheTabSince(tab: string, p: Pending): boolean {
    return this.d.timesKoloftReached(tab) !== p.koloftReachedBefore
  }

  private backToAnEmptyBox(tab: string): string[] {
    return [...(this.manifestOf(tab)?.inputBoxKeys.backToAnEmptyBox ?? [ESC])]
  }

  private async closeWhatItDrew(
    tab: string,
    p: Pending,
    panel: boolean | undefined,
    noOutputRead: boolean
  ): Promise<void> {
    const koloftReachedTheTab = (): boolean => this.koloftReachedTheTabSince(tab, p)
    const pressed =
      panel !== false &&
      (await this.press(
        tab,
        p,
        this.backToAnEmptyBox(tab),
        () => {
          if (noOutputRead) p.pressedEsc = true
        },
        koloftReachedTheTab
      ))
    let stillPressing = pressed
    for (let more = 1; stillPressing && panel && more < ESC_PRESSES_AT_MOST; more++) {
      await sleep(PANEL_CLOSES_WITHIN_MS)
      if (this.aLaterCommandWasTyped(tab, p)) break
      panel = await this.d.panelOpen(tab)
      if (panel) stillPressing = await this.press(tab, p, [ESC], undefined, koloftReachedTheTab)
    }
    if (this.pending.get(tab) === p) this.settleSoon(tab, p)
  }

  private press(
    tab: string,
    p: Pending,
    keys: string[],
    firstKeyGoesOut: () => void = () => undefined,
    alsoStopWhen: () => boolean = () => false
  ): Promise<boolean> {
    const stillWanted = (): boolean => {
      if (
        this.d.asking(tab) ||
        this.d.ownerPressedAKeySince(tab, p.typedAt) ||
        alsoStopWhen() ||
        this.aLaterCommandWasTyped(tab, p)
      )
        return false
      firstKeyGoesOut()
      firstKeyGoesOut = () => undefined
      return true
    }
    return this.d.exclusive(tab, () => this.d.typeNow(tab, keys, stillWanted))
  }

  private aLaterCommandWasTyped(tab: string, p: Pending): boolean {
    return this.lastTyped.get(tab)?.typing !== p.typing
  }

  private settleSoon(tab: string, p: Pending, ms = MORE_OUTPUT_SETTLES_MS): void {
    clearTimeout(p.settle)
    p.settle = setTimeout(() => {
      const allRead = !p.mirrorPull && p.report !== 'being read'
      if (this.pending.get(tab) === p && allRead && this.noTurnRuns(tab)) this.finish(tab)
    }, ms)
  }

  private settleOnceItsTurnEnds(tab: string, p: Pending): void {
    const waitsForTheTurnEnd =
      !!this.manifestOf(tab)?.flags.turnEndCanComeBeforeItsReplyIsWritten &&
      !p.turnEnded &&
      p.reply === undefined &&
      !p.outputs.length &&
      !p.newKey
    this.settleSoon(
      tab,
      p,
      waitsForTheTurnEnd
        ? A_REPLY_WRITTEN_AFTER_ITS_TURN_ENDED_LANDS_WITHIN_MS
        : MORE_OUTPUT_SETTLES_MS
    )
  }

  private settleAfterMirrorPull(tab: string, p: Pending): void {
    const pull = this.d.nextMirrorPull(tab)
    p.mirrorPull = pull
    if (!pull) return this.settleOnceItsTurnEnds(tab, p)
    void pull.then(() => {
      if (p.mirrorPull !== pull) return
      p.mirrorPull = undefined
      if (this.pending.get(tab) === p) this.settleOnceItsTurnEnds(tab, p)
    })
  }

  output(tab: string, output: CommandOutput): void {
    const p = this.pending.get(tab)
    if (!p) return
    p.outputs.push(output)
    this.settleSoon(tab, p)
  }

  turnOver(tab: string, over: boolean): void {
    const p = this.pending.get(tab)
    if (!p) return
    if (!over) {
      if (this.theOwnersTurn(tab, p)) return this.finishBeforeTheOwnersTurn(tab)
      p.worked = true
      clearTimeout(p.settle)
    } else if (p.worked) this.settleAfterMirrorPull(tab, p)
  }

  turnEnded(tab: string, turn: Turn): void {
    const p = this.pending.get(tab)
    if (!p || turn.at < p.typedAt) return
    if (this.theOwnersTurn(tab, p)) return this.finishBeforeTheOwnersTurn(tab)
    if (turn.cutShort === 'failed') p.reply = formatFailedTurnReply(turn)
    else if (turn.reply.trim()) p.reply = turn.reply
    if (!p.worked) return
    p.turnEnded = true
    if (!p.mirrorPull) this.settleSoon(tab, p)
  }

  bound(tab: string, key: string): void {
    const p = this.pending.get(tab)
    if (!p || key === p.keyBefore) return
    p.newKey = key
    const itsScreenMayYetShowTheAnswer =
      this.unanswered(tab, p) && !this.itsTranscriptHoldsWhatItPrints(tab)
    if (!itsScreenMayYetShowTheAnswer) return this.settleSoon(tab, p)
    clearTimeout(p.settle)
    p.settle = setTimeout(() => void this.finishAfterOneMoreLook(tab, p), MORE_OUTPUT_SETTLES_MS)
  }

  // AGY§8 AGY§23
  private async finishAfterOneMoreLook(tab: string, p: Pending): Promise<void> {
    if (!this.d.ownerPressedAKeySince(tab, p.typedAt)) await this.readTheScreen(tab, p, false)
    if (this.unanswered(tab, p) && this.noTurnRuns(tab)) this.finish(tab)
  }

  closed(tab: string): void {
    this.lastTyped.delete(tab)
    const p = this.take(tab)
    if (p) p.to.say(`⌨️ ${p.target.name} closed before ${p.text} printed anything.`)
  }

  private finish(tab: string): void {
    const p = this.take(tab)
    if (!p) return
    const readable = p.outputs.length > 0 || p.worked || !!p.reply || !!p.newKey
    const screen = readable || p.screen ? Promise.resolve(p.screen) : this.screenOf(tab)
    void screen.then((lines) => {
      const result = resultOf(p, lines)
      if (result) p.to.result(result)
    })
  }

  private theOwnersTurn(tab: string, p: Pending): boolean {
    return !p.worked && this.d.ownerPressedEnterSince(tab, p.typedAt)
  }

  private finishBeforeTheOwnersTurn(tab: string): void {
    const p = this.take(tab)
    const result = p && resultOf(p, p.screen, NOTHING_BEFORE_THE_OWNERS_TURN)
    if (result) p.to.result(result)
  }

  private take(tab: string): Pending | undefined {
    const p = this.pending.get(tab)
    if (!p) return undefined
    this.pending.delete(tab)
    for (const t of p.timers) clearTimeout(t)
    clearTimeout(p.settle)
    return p
  }
}
