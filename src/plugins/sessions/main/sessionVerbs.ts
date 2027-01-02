import path from 'path'
import {
  CRON_EFFORTS,
  endedRowNote,
  isCronEffort,
  START_CALLED_OFF,
  type BackendAvailability,
  type BackendId,
  type CronEffort,
  type CreateTabOptions,
  type HostId,
  type LaunchPermission,
  type ModelOnAccounts,
  type OwnPick,
  type SessionInfo,
  type SessionMethods,
  type SessionRow,
  type SessionStatus,
  type WorkspaceRows,
  type WorktreeInfo
} from '@shared/types'
import { agentGuide } from '@shared/agentGuide'
import type { ModelFound } from '@shared/modelCheck'
import { anotherAgentsModel, ownPickOf } from '@shared/sessionPicks'
import {
  placedRows,
  resolveWorkspace,
  workspaceLabel,
  type PinnedWorkspace,
  type PlacedRow
} from './placedRows'
import { RepliesOwed, takenBy, withItsLineEnd } from './repliesOwed'
import { StarterTurns } from './starterTurns'
import { ReportsToStarters } from './reportsToStarters'
import { howToCloseAgain } from './sessionClose'
import { instructionsVerb, type InstructionsVerbDeps } from './instructionsVerb'
import { inboxVerb, type InboxVerbDeps } from './inboxVerb'
import {
  BACKEND_LABEL,
  SESSION_BACKENDS,
  backendIdOf,
  effectiveBackend,
  kindsOf,
  runsItsProgramOnThisMac,
  talksWithItsOwnTool
} from '@shared/sessionBackend'
import { isValidWorktreeName } from '@shared/worktreeName'
import {
  codeBlock,
  asItsAgentTakesIt,
  cannotHoldRefusal,
  textItCannotHold,
  withoutBlankEdges
} from './messageText'
import { AskCodes } from './askCodes'
import { askHow, dialogView, saidNoWithoutTheWords } from './dialog'
import {
  ANSWER_ON_ITS_WAY,
  asksWhatKoloftCannotSee,
  BEHIND_ANOTHER_ASK,
  NO_LONGER_OPEN,
  ONLY_IN_THE_TERMINAL,
  SHOWS_NO_DIALOG,
  UNSENT_WORDS_IN_THE_WAY,
  type AnswerReader,
  type SaysWords
} from './sessionAsks'
import { freshWorktreeName } from '@shared/sessionRoute'
import {
  formatRemoteKey,
  hostOf,
  isRemoteKey,
  machineOfSession,
  parseRemoteKey,
  remoteCopyText
} from '@shared/remoteKey'
import { scopeName } from '@shared/scope'
import { ageLabel } from '@shared/freshnessOps'
import {
  formatFailedTurnReply,
  MAX_READ_TURNS,
  priorReplyBeforeError,
  turnErrorLine,
  type AskedLine,
  type SaidLine,
  type Speaker,
  type Turn,
  type TurnInOrder,
  type TurnLine
} from '@shared/turns'
import { MYSELF, slashCommandProblem } from '@shared/slashCommands'
import {
  answered,
  EXIT_USAGE,
  fail,
  refused,
  splitAtDashes,
  type AgentCaller,
  type AgentReply,
  type AgentVerb,
  type Parsed
} from '@core/command'
import { errorText } from '@core/errorText'
import { isUnderAnyRoot } from '@core/isUnderAnyRoot'
import { within } from '@core/within'
import type { StartSessionOutcome, StartSessionRequest } from '@plugins/inbox/api'
import { composePrompt, fillSlots } from '@core/prompt'
import type { Commands } from '@core/commands'
import type { SessionStarted, SessionStarting, TabEnded } from '@core/moment'
import { A_CLOSE_IS_ANSWERED_WITHIN_MS, AGENT_SHIM_WAITS_MS } from '@core/command'
import type { ModeClass, SessionBackends } from '@core/agent/sessionBackends'
import { FROM_A_SESSION, FROM_KOLOFT, koloftSpeaks } from '../shared/messageOpenings'
import {
  BUTLER_SAYS_OPENING,
  OPENINGS_ONLY_AN_OLDER_TRANSCRIPT_HOLDS
} from '@shared/koloftOpenings'
import { questionText, type PendingAsk } from '@core/agent/ask'
import { openingsThatAreNotTheOwnersWords } from '@core/hookMoments'
import {
  OWNER_WORDS_QUOTED_CHARS,
  handoverInOwnersLanguage,
  type SessionCaller
} from './handoverPreamble'
import { distinctTitle, titleForTask, worktreeNameForTask } from './sessionTitle'
import type { Assist } from '@core/assistModels'
import type { SessionsAssistJobId } from '../shared/assistJobs'
import { keysFor } from '@core/typeKeys'
import type { StartedSessions } from './startedSessions'
import type { TranscriptPlaces } from '@core/transcriptPlaces'

export const helpVerb: AgentVerb = async () => answered(agentGuide())

export interface HelperTask {
  prompt: string
  name?: string
  ownerWords: string
  backend: BackendId
  permission?: LaunchPermission
}

export interface NewSessionArgs {
  name?: string
  workspace?: string
  worktree?: string
  model?: string
  effort?: CronEffort
  backend?: BackendId
  prompt: string
}

export type PickedFrom =
  { at: 'workspace'; workspace: string } | { at: 'butler' } | { at: 'koloft' }

export type SessionPick = ModelFound | { ok: false; why: string }

type PickedArgs = NewSessionArgs & {
  modelOnAccounts?: ModelOnAccounts
  permission?: LaunchPermission
}

const DO_NOT_PICK_ANOTHER =
  'Do not pick another --model or --effort yourself: stop and tell the owner, who can change that setting or name another.'

const NEW_FLAGS: Record<
  string,
  'name' | 'workspace' | 'worktree' | 'model' | 'effort' | 'backend'
> = {
  '--name': 'name',
  '--workspace': 'workspace',
  '-w': 'worktree',
  '--model': 'model',
  '--effort': 'effort',
  '--backend': 'backend'
}

const PROMPT_AFTER_DASHES =
  'put the first message after --, like: -- "Fix the broken links in docs/."'

export function parseNewSessionArgs(args: string[]): Parsed<NewSessionArgs> {
  const flags: Omit<NewSessionArgs, 'prompt'> = {}
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--') {
      const prompt = args
        .slice(i + 1)
        .join(' ')
        .trim()
      return prompt ? { ok: true, value: { ...flags, prompt } } : fail(PROMPT_AFTER_DASHES)
    }
    const key = Object.hasOwn(NEW_FLAGS, arg) ? NEW_FLAGS[arg] : undefined
    if (!key) return fail(`did not expect "${arg}". ${PROMPT_AFTER_DASHES}`)
    const value = args[i + 1]
    if (value === undefined || value === '--') return fail(`${arg} needs a value.`)
    if (key === 'worktree' && !isValidWorktreeName(value))
      return fail(`"${value}" cannot be a worktree name. Use letters, digits, dots, - and _.`)
    if (key === 'backend') {
      const backend = backendIdOf(value)
      if (!backend) return fail(`--backend is one of ${SESSION_BACKENDS.join(', ')}.`)
      flags.backend = backend
    } else if (key === 'effort') {
      if (!isCronEffort(value)) return fail(`--effort is one of ${CRON_EFFORTS.join(', ')}.`)
      flags.effort = value
    } else flags[key] = value
    i++
  }
  return fail(PROMPT_AFTER_DASHES)
}

const ASKING = 'asking the owner a question'
const seeWhatItAsks = (ref: string): string =>
  `see it and how to answer it: koloft session screen ${asArgument(ref)}`

const STATE_WORDS: Record<SessionStatus, string> = {
  working: 'working',
  approval: ASKING,
  waiting: 'finished its turn',
  idle: 'idle'
}

function stateWords(
  info: SessionInfo | undefined,
  asking: (tabId: string) => boolean,
  failedTurn: (tabId: string) => string | undefined = () => undefined
): string {
  if (info && asking(info.tabId)) return `${ASKING} (${seeWhatItAsks(idToReach(info))})`
  const failed = info ? failedTurn(info.tabId) : undefined
  if (failed !== undefined && info?.status !== 'working')
    return failed ? `turn failed: ${failed}` : 'turn failed'
  return STATE_WORDS[info?.status ?? 'idle']
}

const asleepWords = (ref: string, stillAsks: boolean): string => {
  const resume = `koloft session resume ${asArgument(ref)}`
  return stillAsks
    ? `asleep, still ${ASKING} (opening its tab asks it again; ${resume} wakes it without the question)`
    : `asleep (wake it: ${resume})`
}

const endedWords = (ref: string): string =>
  `ended unexpectedly (resume it: koloft session resume ${asArgument(ref)})`

const endedWithAWayBack = (child: SessionInfo | SessionRow, exit: TabEnded): string => {
  const id = child.nativeSessionId ?? ('sessionId' in child ? child.sessionId : child.id)
  return `"${child.title}" (id ${id}), a session you started, ended unexpectedly: ${endedRowNote(exit)}. It no longer works and sends you nothing more. To have it carry on: koloft session resume ${id} -- "<what it should do now>"`
}

const endedBeforeItBegan = (tabId: string, name: string | undefined, exit: TabEnded): string =>
  `${name ? `"${name}"` : tabId}, a session you started, ended unexpectedly before its conversation began: ${endedRowNote(exit)}. There is nothing to resume: if its task is still needed, start it again with koloft session new.`

interface ListedSession {
  info: SessionInfo
  peerName?: string
  starter?: string
}

function idToReach(s: SessionInfo): string {
  return s.nativeSessionId ?? s.sessionId
}

function starterPart(starter: string | undefined): string[] {
  return starter ? [`started by: ${starter}`] : []
}

// CC§13
function sendMessageReaches(
  from: SessionInfo,
  to: BackendId,
  toMachine: string | undefined
): boolean {
  return from.backendId === to && talksWithItsOwnTool(to) && from.remote?.host === toMachine
}

function transcriptPart(
  info: SessionInfo,
  me: SessionInfo,
  places: TranscriptPlaces | undefined
): string[] {
  const machine = machineOfSession(info)
  const myMachine = machineOfSession(me)
  const shown = (file: string | undefined): string[] => (file ? [`transcript: ${file}`] : [])
  if (myMachine) return machine === myMachine ? shown(places?.onMachine) : []
  if (places?.onThisMac) return shown(places.onThisMac)
  return machine && places?.onMachine ? shown(remoteCopyText(machine, places.onMachine)) : []
}

function openSessionLines(
  sessions: ListedSession[],
  me: SessionInfo,
  asking: (tabId: string) => boolean,
  transcriptPlaces: (key: string) => TranscriptPlaces | undefined,
  failedTurn?: (tabId: string) => string | undefined
): string[] {
  return sessions.map(({ info, peerName, starter }) => {
    const parts = [
      `${info.title}${info.tabId === me.tabId ? ' (you)' : ''}`,
      BACKEND_LABEL[info.backendId],
      stateWords(info, asking, failedTurn)
    ]
    if (!sendMessageReaches(me, info.backendId, info.remote?.host))
      parts.push(`id: ${idToReach(info)}`)
    if (peerName) parts.push(`name: ${peerName}`)
    parts.push(...starterPart(starter))
    parts.push(...transcriptPart(info, me, transcriptPlaces(info.sessionId)))
    return parts.join(' · ')
  })
}

function peerNamesOf(
  d: Pick<SessionVerbDeps, 'peerNames'>,
  placed: PlacedRow[]
): Promise<(string | null)[]> {
  const nameOf = d.peerNames()
  return Promise.all(placed.map((p) => (p.live ? nameOf(p.live) : null)))
}

function rowLines(
  placed: PlacedRow[],
  names: (string | null)[],
  starters: (string | undefined)[],
  withWorkspace: boolean,
  now: number,
  asking: (tabId: string) => boolean,
  { asleep, endedUnexpectedly }: Pick<SessionVerbDeps, 'asleep' | 'endedUnexpectedly'>,
  noteOf: (key: string) => string | undefined = () => undefined,
  failedTurn?: (tabId: string) => string | undefined
): string[] {
  return placed.map(({ workspace, shownAs, row, title, live: info, unseen }, i) => {
    const id = row.nativeSessionId ?? row.id
    const sleeping = info ? undefined : asleep(row.id)
    const parts = [
      title,
      BACKEND_LABEL[row.backendId],
      parseRemoteKey(workspace)?.host ?? 'local',
      unseen
        ? STATE_WORDS[unseen.status]
        : sleeping
          ? asleepWords(id, sleeping.stillAsks)
          : !info && endedUnexpectedly(row.id)
            ? endedWords(id)
            : info || row.running
              ? stateWords(info, asking, failedTurn)
              : 'closed',
      `last active ${ageLabel(row.mtime, now)}`,
      `id: ${id}`
    ]
    if (names[i]) parts.push(`name: ${names[i]}`)
    parts.push(...starterPart(starters[i]))
    if (withWorkspace) parts.push(`workspace: ${shownAs}`)
    const note = noteOf(row.id)
    if (note) parts.push(note)
    return parts.join(' · ')
  })
}

const NOT_VISIBLE_ASCII_IN_FRONT = /^[^!-~]+/

function whoSaid({ who, text }: SaidLine): Speaker | 'koloft' {
  if (who === 'assistant') return who
  if (koloftSpeaks(text.replace(NOT_VISIBLE_ASCII_IN_FRONT, ''))) return 'koloft'
  return opensAsSomeoneElse(text) ? 'peer' : who
}

const askedAndAnswered = ({ questions }: AskedLine): string =>
  questions
    .map((q) => `question: ${questionText(q)}\nowner: ${q.answer ?? '(no answer)'}`)
    .join('\n')

function repliesJoined(lines: TurnLine[]): TurnLine[] {
  const joined: TurnLine[] = []
  for (const line of lines) {
    const last = joined.at(-1)
    if (line.who === 'assistant' && last?.who === 'assistant')
      joined[joined.length - 1] = { ...last, text: `${last.text}\n\n${line.text}` }
    else joined.push(line)
  }
  return joined
}

function formatTurns(turns: TurnInOrder[]): string {
  return turns
    .map((turn) => {
      const failed = turn.cutShort === 'failed'
      const reason = failed ? turnErrorLine(turn.error) : ''
      const lines = repliesJoined(turn.lines)
      const lastReply = lines.findLast((line) => line.who === 'assistant')
      return [
        ...lines.flatMap((line) => {
          if (line.who === 'question') return [askedAndAnswered(line)]
          const text =
            failed && line === lastReply ? priorReplyBeforeError(line.text, reason) : line.text
          return text ? [`${whoSaid(line)}: ${text}`] : []
        }),
        ...(failed ? [`error: ${reason || 'turn failed'}`] : [])
      ].join('\n')
    })
    .join('\n\n')
}

function startableWorkspace(ref: string, pinned: PinnedWorkspace[]): Parsed<string> {
  const found = resolveWorkspace(ref, pinned)
  if (!found.ok) return fail(found.error)
  if (found.value.missing) return fail(`the folder of workspace "${found.value.path}" is missing.`)
  return { ok: true, value: found.value.path }
}

const leftToItsOwnTool = (caller: BackendId): string =>
  `${fillSlots('{{session-send-left-to-its-own-tool}}', { agent: caller })} This command reaches ${kindsOf(
    SESSION_BACKENDS.filter((b) => b !== caller),
    'and'
  )} sessions, ${BACKEND_LABEL[caller]} sessions on another machine, and the session or Assist that started you.`

function matchRef<T>(
  items: T[],
  ref: string,
  isId: (item: T, i: number) => boolean,
  titleOf: (item: T) => string
): Parsed<T> | null {
  const byId = items.find(isId)
  const hits = byId ? [byId] : items.filter((item) => titleOf(item) === ref)
  if (hits.length > 1)
    return fail(
      `${hits.length} sessions are named "${ref}". Use the id from "koloft session list".`
    )
  return hits.length ? { ok: true, value: hits[0] } : null
}

function matchOpen(sessions: SessionInfo[], ref: string): Parsed<SessionInfo> | null {
  return matchRef(
    sessions,
    ref,
    (s) => s.nativeSessionId === ref || s.sessionId === ref || s.tabId === ref,
    (s) => s.title
  )
}

export function findSiblingTarget(
  sessions: SessionInfo[],
  ref: string,
  from: SessionInfo
): Parsed<SessionInfo> {
  const hit = matchOpen(sessions, ref)
  if (!hit) return fail(`there is no open session "${ref}". Run "koloft session list" to see them.`)
  return hit.ok && sendMessageReaches(from, hit.value.backendId, hit.value.remote?.host)
    ? fail(leftToItsOwnTool(from.backendId))
    : hit
}

function openTarget(s: SessionInfo & { tabId: string }): Target {
  return {
    key: s.sessionId,
    name: s.title,
    backend: s.backendId,
    remote: !!s.remote,
    tabId: s.tabId,
    open: async () => s.tabId
  }
}

export interface ClosableSession {
  sessionId: string
  nativeSessionId?: string
  backendId: BackendId
  title: string
  treeRoot: string
  tabId?: string
}

export type PeerNameOf = (s: { backendId: BackendId; sessionId: string }) => Promise<string | null>

export async function findClosable(
  sessions: ClosableSession[],
  ref: string,
  nameOf: PeerNameOf
): Promise<Parsed<ClosableSession>> {
  const names = await Promise.all(sessions.map((s) => nameOf(s)))
  const hit = matchRef(
    sessions,
    ref,
    (s, i) =>
      s.sessionId === ref || s.nativeSessionId === ref || s.tabId === ref || names[i] === ref,
    (s) => s.title
  )
  if (hit && !hit.ok) return fail(`koloft session close: ${hit.error}`)
  return (
    hit ??
    fail(
      `koloft session close: you did not start a session "${ref}". You can close only this session, or one started with koloft session new by you or by a session you started.`
    )
  )
}

export interface SessionVerbDeps extends Pick<
  SessionBackends,
  'send' | 'mightNotTakeAMessageNow' | 'handOverLaunch' | 'ownerWordsItQuotes'
> {
  workspaceOf(tabId: string): string | undefined
  allSessions(): SessionInfo[]
  tabOpen(tabId: string): boolean
  pinnedWorkspaces(): Promise<PinnedWorkspace[]>
  peerNames(): PeerNameOf
  turnedOff(backend: BackendId): string | null
  sessionMethods(): SessionMethods
  noUsableAccount(backend: BackendId): string | null
  installedBackends(): Promise<BackendAvailability[]>
  pickFor(backend: BackendId, named: OwnPick, from: PickedFrom): Promise<SessionPick>
  launch(options: CreateTabOptions & { kind: BackendId }): Promise<string | null>
  launchForTheOwner(
    options: CreateTabOptions & { kind: BackendId },
    stillWanted: () => boolean
  ): Promise<string | null>
  assist: Assist<SessionsAssistJobId>
  startedSessions: StartedSessions
  closable(): ClosableSession[]
  whatIsLeft(target: ClosableSession, waitUntil: number): Promise<string[]>
  closeSoon(
    inOrder: ClosableSession[],
    tellStarter: (closed: ClosableSession, text: string) => void
  ): void
  closeNow(
    inOrder: ClosableSession[],
    askedBy: string,
    tell: (closing: ClosableSession, text: string) => void
  ): Promise<ClosableSession[]>
  answerReaches(caller: AgentCaller): Promise<boolean>
  overseer: Overseer
  speaksForTheOwner(tabId: string): boolean
  sidebar(): WorkspaceRows[]
  worktrees(workspace: string): Promise<WorktreeInfo[]>
  worktreeNamesTakenIn(workspace: string): Promise<(name: string) => Promise<boolean>>
  readTurns(key: string, n: number): Promise<Turn[]>
  readTurnsInOrder(key: string, n: number): Promise<TurnInOrder[]>
  transcriptPlaces(key: string): TranscriptPlaces | undefined
  resume(row: SessionRow): Promise<string>
  ready(tabId: string, ms: number, turnEnded: boolean): Promise<boolean>
  bound(tabId: string, ms: number): Promise<boolean>
  asking(tabId: string): boolean
  asleep(sessionId: string): { stillAsks: boolean } | undefined
  endedUnexpectedly(sessionId: string): boolean
  staysEnded(tabId: string, sessionId: string): Promise<boolean>
  opening(sessionId: string): boolean
  failedTurn?(tabId: string): string | undefined
  closeTheQuestionOfANudge(tabId: string, until: number, from: ModeClass): Promise<boolean>
  nothingCameAfterItsQuestionClosed(tabId: string): void
  namesPicturesToCopy(tabId: string, text: string): boolean
  withPastedPicturesWhereTheTabRuns(tabId: string, text: string): Promise<string>
  press(tabId: string, keys: string[]): Promise<void>
  modeOf(tabId: string): ModeClass
  opensAsOnlyKoloftSends(text: string): boolean
  stop(tabId: string): void
  stopInBackground(sessionId: string): Promise<string | null>
  answer(
    tabId: string,
    reply: string,
    reader: Required<Pick<AnswerReader, 'byASession' | 'sayAsItsOwnMessage'>> &
      Pick<AnswerReader, 'askId'>
  ): Promise<string | undefined>
  undelivered(callerTab: string, target: Target, why: string, sentBy?: string): void
  command(
    callerTab: string,
    target: Target,
    text: string,
    tellCaller: (said: string) => void
  ): Promise<string>
  screen(tabId: string): Promise<SessionScreen>
  waitingAsk(tabId: string): Promise<PendingAsk | undefined>
  rowNote(key: string): string | undefined
  announceStarting(starting: SessionStarting): Promise<string[]>
  announceStarted(started: SessionStarted): Promise<string[]>
  ownersWords(said: string): string
}

export interface Overseer {
  is(tabId: string): boolean
  peerName(): string
  target(ref: string): Target | undefined
  folder(): string
  says(text: string): string
}

export type SessionScreen = { lines: string[]; notes: string[] } | { error: string }

export interface Target {
  key: string
  name: string
  backend: BackendId
  remote: boolean
  workspace?: string
  tabId?: string
  asksUnseen?: boolean
  overseer?: true
  open(): Promise<string>
}

const SESSION_USAGE =
  'koloft session: use list, read, new, send, command, screen, keys, answer, resume, stop or close. Run "koloft help" to see how.'
const READ_USAGE = `koloft session read: give an id or name, and if you like --last <1 to ${MAX_READ_TURNS}>, like: koloft session read fix-login --last 3`
const OVERSEER_LIST_USAGE =
  'koloft session list: it takes no options here; it lists every session in every workspace.'
const SEND_USAGE =
  'koloft session send: give an id or name, then the message, like: koloft session send <id> "Tell me what you found."'
const NO_WORKSPACE = 'koloft session: Koloft does not know which workspace this session is in.'
const LIST_USAGE =
  'koloft session list: the only option is --workspace <folder name or path>, like: koloft session list --workspace koloft'
const aSessionOf = (backend: BackendId): string => {
  const label = BACKEND_LABEL[backend]
  return `${/^[AEIOU]/.test(label) ? 'an' : 'a'} ${label} session`
}

async function pickedArgs(
  d: SessionVerbDeps,
  backend: BackendId,
  args: NewSessionArgs,
  from: PickedFrom
): Promise<Parsed<PickedArgs>> {
  if (d.turnedOff(backend)) return { ok: true, value: args }
  const picked = await d.pickFor(backend, ownPickOf(args.model, args.effort) ?? {}, from)
  if (!picked.ok) return fail(picked.why)
  return {
    ok: true,
    value: { ...args, ...picked.pick, modelOnAccounts: picked.onAccounts }
  }
}

type StartPlace =
  | { ok: true; workspace: string; conductorTab?: string; helper?: true }
  | { ok: false; reply: AgentReply }

async function newSessionPlace(
  d: SessionVerbDeps,
  args: NewSessionArgs,
  callerTab: string,
  ws: string | undefined,
  overseer: boolean
): Promise<StartPlace> {
  const no = (text: string): StartPlace => ({ ok: false, reply: refused(text) })
  if (args.workspace !== undefined) {
    const target = startableWorkspace(args.workspace, await d.pinnedWorkspaces())
    if (!target.ok) return no(`koloft session new: ${target.error}`)
    return { ok: true, workspace: target.value, conductorTab: overseer ? callerTab : undefined }
  }
  if (overseer) {
    if (args.worktree !== undefined) return no(NO_WORKTREE_IN_OWN_FOLDER)
    return { ok: true, workspace: d.overseer.folder(), conductorTab: callerTab, helper: true }
  }
  return ws ? { ok: true, workspace: ws } : no(NO_WORKSPACE)
}

function starterNamer(
  d: SessionVerbDeps,
  everyRow: PlacedRow[],
  me: { sessionId: string }
): (target: { sessionId: string; tabId?: string }) => string | undefined {
  const titles = new Map(everyRow.map((p) => [p.row.id, p.title]))
  return (target) => {
    const [starter] = d.startedSessions.startersOf(target)
    return starter === me.sessionId ? 'you' : starter && titles.get(starter)
  }
}

function placedStarters(
  d: SessionVerbDeps,
  everyRow: PlacedRow[],
  placed: PlacedRow[],
  me: { sessionId: string }
): (string | undefined)[] {
  const starterOf = starterNamer(d, everyRow, me)
  return placed.map((p) => starterOf({ sessionId: p.row.id, tabId: p.live?.tabId }))
}

async function listSessions(
  d: SessionVerbDeps,
  sessions: SessionInfo[],
  me: SessionInfo,
  workspace: string
): Promise<AgentReply> {
  const everyRow = placedRows(d.sidebar(), sessions)
  const starterOf = starterNamer(d, everyRow, me)
  const peerName = d.peerNames()
  const listed = await Promise.all(
    sessions.map(async (info) => ({
      info,
      peerName: (await peerName(info)) ?? undefined,
      starter: starterOf(info)
    }))
  )
  const open = new Set(sessions.map((s) => s.sessionId))
  const notOpen = everyRow.filter((p) => p.workspace === workspace && !open.has(p.row.id))
  const lines = [
    ...openSessionLines(listed, me, d.asking, d.transcriptPlaces, d.failedTurn),
    ...rowLines(
      notOpen,
      [],
      placedStarters(d, everyRow, notOpen, me),
      false,
      Date.now(),
      d.asking,
      d,
      undefined,
      d.failedTurn
    )
  ]
  return answered(lines.join('\n') || 'This workspace has no sessions.')
}

async function startSibling(
  d: SessionVerbDeps,
  names: LaunchNames,
  args: PickedArgs,
  me: SessionInfo,
  workspace: string,
  conductorTab: string | undefined,
  ownerWords: string | undefined,
  oweReply: (tabId: string) => void,
  helper: boolean
): Promise<AgentReply> {
  const backend = args.backend ?? me.backendId
  const turnedOff = d.turnedOff(backend)
  if (turnedOff)
    return refused(
      `koloft session new: ${turnedOff}, so Koloft starts no ${BACKEND_LABEL[backend]} session. Do the task yourself, or start it with --backend and an agent that is on.`
    )
  const launched = await launchSibling(
    d,
    names,
    args,
    me,
    workspace,
    conductorTab,
    ownerWords,
    oweReply,
    helper
  )
  if (!launched) return refused('koloft session new: Koloft could not start the session.')
  const { tabId, name } = launched
  const unnamed = aSessionOf(backend)
  const bySendMessage = sendMessageReaches(me, backend, parseRemoteKey(workspace)?.host)
  const said = await d.announceStarted({ by: me.tabId, tabId, workspace, name })
  const listHint =
    args.workspace === undefined
      ? 'koloft session list'
      : `koloft session list --workspace ${JSON.stringify(workspace)}`
  const head = conductorTab
    ? `Started ${name ? `session "${name}"` : unnamed} in a new tab. "koloft session list" shows its id once it starts; reach it with koloft session send.`
    : bySendMessage
      ? fillSlots('{{session-started-reached-by-its-own-tool}}', {
          agent: backend,
          values: { 'session-name': String(name) }
        })
      : `Started ${name ? `${BACKEND_LABEL[backend]} session "${name}"` : unnamed} in a new tab: ${tabId}. Its id shows in "${listHint}" once it starts; "koloft session send ${tabId} <message>" also reaches it.`
  return answered([head, ...said].join(' '))
}

interface HeldName {
  name: string
  tabId?: string
  workspace?: string
}

interface LaunchNames {
  own(name: string): HeldName
  pick(title: string): HeldName
  startedAs(tabId: string): string | undefined
  worktree(workspace: string, wished: string | undefined): Promise<HeldName>
  launched(held: HeldName, tabId: string | null): void
  moved(oldTabId: string, newTabId: string): void
}

function launchNames(d: SessionVerbDeps): LaunchNames {
  const held = new Set<HeldName>()
  const heldTrees = new Set<HeldName>()
  const letGo = (): SessionInfo[] => {
    const listed = d.allSessions()
    for (const h of held) {
      const tabId = h.tabId
      if (tabId === undefined) continue
      if (!d.tabOpen(tabId) || listed.some((s) => s.tabId === tabId && s.title === h.name))
        held.delete(h)
    }
    return listed
  }
  const hold = (name: string): HeldName => {
    const h = { name }
    held.add(h)
    return h
  }
  return {
    own: (name) => {
      letGo()
      return hold(name)
    },
    pick: (title) => {
      const taken = new Set(letGo().map((s) => s.title))
      for (const h of held) taken.add(h.name)
      return hold(distinctTitle(title, taken))
    },
    startedAs: (tabId) => [...held].find((h) => h.tabId === tabId)?.name,
    worktree: async (workspace, wished) => {
      const [worktrees, takenThere] = await Promise.all([
        d.worktrees(workspace),
        d.worktreeNamesTakenIn(workspace)
      ])
      const listed = new Set(worktrees.map((w) => w.name.toLowerCase()))
      const heldHere = (name: string): boolean => {
        for (const h of heldTrees) {
          if (h.tabId !== undefined && !d.tabOpen(h.tabId)) heldTrees.delete(h)
          else if (h.workspace === workspace && h.name.toLowerCase() === name.toLowerCase())
            return true
        }
        return false
      }
      const now = Date.now()
      for (;;) {
        const name = await freshWorktreeName(
          (n) => listed.has(n.toLowerCase()) || heldHere(n) || takenThere(n),
          now,
          wished
        )
        if (heldHere(name)) continue
        const h = { workspace, name }
        heldTrees.add(h)
        return h
      }
    },
    launched: (h, tabId) => {
      if (tabId) h.tabId = tabId
      else {
        held.delete(h)
        heldTrees.delete(h)
      }
    },
    moved: (oldTabId, newTabId) => {
      for (const h of [...held, ...heldTrees]) if (h.tabId === oldTabId) h.tabId = newTabId
    }
  }
}

async function launchSibling(
  d: SessionVerbDeps,
  names: LaunchNames,
  args: PickedArgs,
  me: SessionInfo,
  workspace: string,
  conductorTab: string | undefined,
  ownerWords: string | undefined,
  oweReply: (tabId: string) => void,
  helper: boolean
): Promise<{ tabId: string; name: string | undefined } | null> {
  const backend = args.backend ?? me.backendId
  const caller: SessionCaller = {
    name: (await d.peerNames()(me)) ?? (talksWithItsOwnTool(me.backendId) ? me.title : undefined),
    id: idToReach(me),
    label: BACKEND_LABEL[me.backendId],
    assist: conductorTab !== undefined,
    ownerWords
  }
  let held: HeldName | undefined
  let tree: HeldName | undefined
  let tabId: string | null = null
  try {
    const gitWorkspace = d
      .sidebar()
      .some((w) => w.workspace.path === workspace && w.workspace.isGit)
    const wantsWorktree = gitWorkspace && (!!args.worktree || caller.assist)
    const [, handover, told, assistNamed] = await Promise.all([
      args.name !== undefined
        ? (held = names.own(args.name))
        : titleForTask(args.prompt, d.assist, ownerWords).then((t) => (held = names.pick(t))),
      handoverInOwnersLanguage(caller, d.assist),
      d.announceStarting({ helper }),
      wantsWorktree && !args.worktree ? worktreeNameForTask(args.prompt, d.assist) : null
    ])
    const name = held?.name
    const preamble = [...told, handover].join('\n\n')
    const worktree = wantsWorktree
      ? (tree = await names.worktree(workspace, args.worktree ?? assistNamed ?? undefined)).name
      : args.worktree
    tabId = await d.launch({
      kind: backend,
      cwd: workspace,
      name,
      worktree,
      anyFreeWorktreeName: !!tree,
      model: args.model,
      effort: args.effort,
      modelOnAccounts: args.modelOnAccounts,
      // ADR-0028
      permission: args.permission ?? (d.modeOf(me.tabId) === 'bypass' ? 'bypass' : 'default'),
      ownerWords,
      quietTurnEnds: true,
      // ADR-0026
      trustFolder:
        !worktree && (helper || (await d.pinnedWorkspaces()).some((w) => w.path === workspace)),
      ...d.handOverLaunch(backend, preamble, args.prompt)
    })
  } finally {
    if (held) names.launched(held, tabId)
    if (tree) names.launched(tree, tabId)
  }
  if (!tabId) return null
  oweReply(tabId)
  d.startedSessions.started(tabId, me.sessionId)
  return { tabId, name: held?.name }
}

function parseReadArgs(rest: string[]): Parsed<{ ref: string; last: number }> {
  const flag = rest.indexOf('--last')
  const ref = (flag < 0 ? rest : rest.slice(0, flag)).join(' ')
  if (!ref) return fail(READ_USAGE)
  if (flag < 0) return { ok: true, value: { ref, last: 1 } }
  const [value, ...extra] = rest.slice(flag + 1)
  const last = Number(value)
  if (extra.length > 0 || !Number.isInteger(last) || last < 1 || last > MAX_READ_TURNS)
    return fail(READ_USAGE)
  return { ok: true, value: { ref, last } }
}

function nameThenWords(
  words: string[],
  isName: (ref: string) => boolean
): Parsed<{ ref: string; tail: string[] }> {
  const heads = words.slice(0, -1).map((_, i) => words.slice(0, i + 1).join(' '))
  const named = heads.filter(isName)
  if (named.length > 1)
    return fail(
      `${named.map((n) => `"${n}"`).join(' and ')} are all session names, so Koloft cannot tell where the name ends. Give the session's id from "koloft session list" instead.`
    )
  const count = named.length ? heads.indexOf(named[0]) + 1 : 1
  return { ok: true, value: { ref: words.slice(0, count).join(' '), tail: words.slice(count) } }
}

function wholeName(words: string[]): Parsed<{ ref: string; tail: string[] }> {
  return { ok: true, value: { ref: words.join(' '), tail: [] } }
}

function asArgument(ref: string): string {
  return /\s/.test(ref) ? JSON.stringify(ref) : ref
}

function matchRow(
  placed: PlacedRow[],
  ref: string,
  names: (string | null)[] = []
): Parsed<PlacedRow> | null {
  return matchRef(
    placed,
    ref,
    (p, i) => p.row.id === ref || p.row.nativeSessionId === ref || names[i] === ref,
    (p) => p.title
  )
}

function rowTarget(d: SessionVerbDeps, p: PlacedRow): Target {
  return {
    key: p.row.id,
    name: p.title,
    backend: p.row.backendId,
    remote: isRemoteKey(p.workspace),
    workspace: p.workspace,
    tabId: p.live?.tabId,
    asksUnseen: p.unseen?.status === 'approval',
    open: () => d.resume(p.row)
  }
}

function starterRow(
  d: SessionVerbDeps,
  caller: AgentCaller,
  open: SessionInfo[]
): PlacedRow | undefined {
  const [id] = d.startedSessions.startersOf({ ...caller.session, tabId: caller.tabId })
  return id === undefined ? undefined : placedRows(d.sidebar(), open).find((r) => r.row.id === id)
}

function sessionTarget(d: SessionVerbDeps, id: string): Target | undefined {
  const row = placedRows(d.sidebar(), d.allSessions()).find((r) => r.row.id === id)
  return d.overseer.target(id) ?? (row && rowTarget(d, row))
}

interface NamedRows {
  all: PlacedRow[]
  names: (string | null)[]
}

type RowLookupDeps = Pick<SessionVerbDeps, 'sidebar' | 'allSessions' | 'peerNames'>

async function allRows(d: RowLookupDeps): Promise<NamedRows> {
  const all = placedRows(d.sidebar(), d.allSessions())
  return { all, names: await peerNamesOf(d, all) }
}

function namesARow({ all, names }: NamedRows, ref: string): boolean {
  return matchRow(all, ref, names) !== null
}

async function findRow(d: RowLookupDeps, verb: string, ref: string): Promise<Parsed<PlacedRow>> {
  return findAmong(await allRows(d), verb, ref)
}

export async function findSessionRow(d: RowLookupDeps, ref: string): Promise<Parsed<PlacedRow>> {
  const { all, names } = await allRows(d)
  return matchRow(all, ref, names) ?? fail(noSuchSession(ref))
}

function noSuchSession(ref: string): string {
  return `there is no session "${ref}". Run "koloft session list" to see them.`
}

function findAmong(rows: NamedRows, verb: string, ref: string): Parsed<PlacedRow> {
  const found = matchAmong(rows, ref)
  return found.ok ? found : fail(`koloft session ${verb}: ${found.error}`)
}

function matchAmong({ all, names }: NamedRows, ref: string): Parsed<PlacedRow> {
  const hit = matchRow(all, ref, names)
  if (hit && !hit.ok) return hit
  if (hit) {
    const name = names[all.indexOf(hit.value)]
    return { ok: true, value: name ? { ...hit.value, title: name } : hit.value }
  }
  return fail(noSuchSession(ref))
}

async function readSession(
  d: SessionVerbDeps,
  rest: string[],
  screenAndWhatWaits: (ref: string, target: Target, tabId: string) => Promise<string>
): Promise<AgentReply> {
  const args = parseReadArgs(rest)
  if (!args.ok) return refused(args.error, EXIT_USAGE)
  const { ref, last } = args.value
  const found = await findRow(d, 'read', ref)
  if (!found.ok) return refused(found.error)
  const { row, title, live } = found.value
  const turns = await d.readTurnsInOrder(row.id, last)
  const said = turns.length > 0 ? formatTurns(turns) : `${title} has said nothing yet.`
  if (!live || !d.asking(live.tabId)) return answered(said)
  // CC§2
  const screen = await screenAndWhatWaits(ref, rowTarget(d, found.value), live.tabId)
  return answered([said, '', waitsWithWordsOnScreen(title), screen].join('\n'))
}

function waitsWithWordsOnScreen(name: string): string {
  return `${name} is waiting for an answer now. Its screen shows what it asks and the words just above it.`
}

async function anySessionToClose(
  d: SessionVerbDeps,
  ref: string
): Promise<Parsed<ClosableSession>> {
  const found = await findRow(d, 'close', ref)
  if (!found.ok) return found
  const { row, title } = found.value
  const target = d.closable().find((s) => s.sessionId === row.id)
  if (!target) return fail(`koloft session close: ${title} is gone.`)
  if (target.tabId && d.overseer.is(target.tabId))
    return fail(
      `koloft session close: ${title}${composePrompt('session-close-refused-for-the-owners-ai')}`
    )
  return { ok: true, value: target }
}

interface StartedSessionsToClose {
  close: ClosableSession[]
  kept: string[]
  open: string[]
}

async function startedSessionsToClose(
  d: SessionVerbDeps,
  target: ClosableSession,
  callerTab: string,
  waitUntil: number
): Promise<StartedSessionsToClose> {
  const found: StartedSessionsToClose = { close: [], kept: [], open: [] }
  const all = d.closable()
  const alive = new Set(d.allSessions().flatMap((s) => (s.alive ? [s.sessionId] : [])))
  const seen = new Set([target.sessionId])
  const visit = async (parent: string): Promise<void> => {
    const kids = all.filter(
      (s) => !seen.has(s.sessionId) && d.startedSessions.startersOf(s).includes(parent)
    )
    for (const kid of kids) seen.add(kid.sessionId)
    const ended = kids.filter((kid) => {
      if (!alive.has(kid.sessionId)) return true
      if (kid.tabId !== callerTab) found.open.push(`"${kid.title}"`)
      return false
    })
    const lefts = await Promise.all(
      ended.map((kid) => (kid.treeRoot === target.treeRoot ? [] : d.whatIsLeft(kid, waitUntil)))
    )
    const closing = ended.filter((kid, i) => {
      if (!lefts[i].length) return true
      found.kept.push(`"${kid.title}":\n${lefts[i].join('\n')}`)
      return false
    })
    found.close.push(...closing)
    for (const kid of closing) await visit(kid.sessionId)
  }
  await visit(target.sessionId)
  return found
}

const titlesOf = (sessions: ClosableSession[]): string =>
  sessions.map((s) => `"${s.title}"`).join(', ')

function startedSessionsLines(
  { close, kept, open }: StartedSessionsToClose,
  closing = 'Also closing'
): string[] {
  const lines = [
    close.length && `${closing} the ended sessions it started: ${titlesOf(close)}.`,
    kept.length &&
      `Left these ended sessions it started, since closing them would lose this:\n\n${kept.join('\n\n')}`,
    open.length && `Left these sessions it started open: ${open.join(', ')}.`
  ]
  return lines.filter((line): line is string => !!line)
}

const closedForGood = ({ title }: ClosableSession): string =>
  `Closed "${title}" for good: its tab if it was open, its row in the sidebar, and its git worktree and branch if it had one.`

function stillClosing(
  target: ClosableSession,
  started: StartedSessionsToClose,
  closed: ClosableSession[]
): AgentReply {
  if (closed.includes(target))
    return answered(
      `${closedForGood(target)}\n\nKoloft is still closing the ended sessions it started: ${titlesOf(started.close)}. Koloft sends you a message once that has ended.`
    )
  return refused(
    `koloft session close: "${target.title}" is not closed yet, Koloft is still closing it. Koloft sends you a message once it is closed, or with what stopped it. Wait for that message, and do not go by koloft session list, which may leave the session out before then.`
  )
}

function closeOutcome(
  target: ClosableSession,
  started: StartedSessionsToClose,
  closed: ClosableSession[],
  told: string[]
): AgentReply {
  if (!closed.includes(target)) return refused(`koloft session close: ${told.join('\n\n')}`)
  const notClosed = started.close.filter((s) => !closed.includes(s))
  return answered(
    [
      closedForGood(target),
      ...startedSessionsLines(
        { ...started, close: closed.filter((s) => s !== target) },
        'Also closed'
      ),
      ...(notClosed.length
        ? [
            `Did not close these ended sessions it started: ${titlesOf(notClosed)}. Koloft stops at the first one it cannot close.`
          ]
        : []),
      ...told
    ].join('\n\n')
  )
}

export const THAT_IS_YOU = 'That is you.'
const TIME_FOR_THE_REPLY_TO_REACH_THE_SHIM_MS = 2_000
const REPLY_INSIDE_THE_KOLOFT_SHIM_WAIT_MS =
  AGENT_SHIM_WAITS_MS - TIME_FOR_THE_REPLY_TO_REACH_THE_SHIM_MS
const ROOM_FOR_THE_CLOSE_CHECK_ITSELF_MS = 5_000
export const A_REMOVAL_UNDER_WAY_IS_WAITED_FOR_MS =
  AGENT_SHIM_WAITS_MS - ROOM_FOR_THE_CLOSE_CHECK_ITSELF_MS
const RESUME_USAGE =
  'koloft session resume: give an id or name, and if you like a first message after --, like: koloft session resume fix-login -- "Carry on."'
const STOP_USAGE = 'koloft session stop: give an id or name, like: koloft session stop fix-login'
const ANSWER_USAGE =
  'koloft session answer: give an id or name, --ask with the code of the question, then an option number, yes, no or your own words, like: koloft session answer fix-login --ask k7qd 2. koloft session screen fix-login shows the question and its code.'
export const WAITS_FOR_A_CLOSED_OR_BUSY_TARGET_MS = 10 * 60_000
const FIRST_PROMPT_BINDS_WITHIN_MS = 10_000
const SHOWS_NOTHING_WHILE_CLOSED = 'it is not open, so it shows no question.'
const asksWhereItsTabDoesNotShowIt = (ref: string): string =>
  `it is asking the owner a question, but no tab shows it now. Bring it back with koloft session resume ${asArgument(ref)}, then answer.`
const NO_WORKTREE_IN_OWN_FOLDER =
  'koloft session new: your own folder is no git repository, so -w needs --workspace <workspace>; "koloft workspace list" shows them.'

const COMMAND_USAGE = `koloft session command: give an id or name (or "me" for yourself), then one slash command, like: koloft session command fix-login /compact`
const SCREEN_USAGE = `koloft session screen: give an id or name (or "me" for yourself), like: koloft session screen fix-login`
const KEYS_USAGE = `koloft session keys: give an id or name, then the keys to press in order, like: koloft session keys fix-login Down Enter`

const NO_SUCH_ASK = ''
const NEEDS_A_CODE = 'An answer needs the code of the question it is for, so nothing was answered.'
const notACodeOfIts = (code: string): string =>
  `${code} is not the code of a question it asked, so nothing was answered.`

function askWithItsAnswer(ref: string, target: Target, ask: PendingAsk, code: string): string {
  return [
    `${target.name} is waiting for an answer to this now:`,
    dialogView(ask, BACKEND_LABEL[target.backend]).text,
    '',
    `To answer it: koloft session answer ${asArgument(ref)} --ask ${code} <answer>`,
    askHow(ask)
  ].join('\n')
}

function takeAskCode(words: string[]): { code?: string; rest: string[] } {
  const at = words.indexOf('--ask')
  if (at < 0) return { rest: words }
  return { code: words[at + 1] ?? '', rest: words.toSpliced(at, 2) }
}

function seeWhatItShows(ref: string): string {
  return `To see what it shows now, run koloft session screen ${asArgument(ref)}.`
}

function seeAndPress(ref: string): string {
  const arg = asArgument(ref)
  return `To answer it anyway, see what it shows with koloft session screen ${arg}, then press the keys with koloft session keys ${arg} <keys>.`
}

const SESSION_ACT_USAGE: Record<string, string> = {
  send: SEND_USAGE,
  command: COMMAND_USAGE,
  screen: SCREEN_USAGE,
  keys: KEYS_USAGE,
  answer: ANSWER_USAGE,
  resume: RESUME_USAGE,
  stop: STOP_USAGE
}

export function formatScreen(name: string, screen: SessionScreen): string {
  if ('error' in screen) return `${name}: ${screen.error}`
  const lines = withoutBlankEdges(screen.lines)
  const shown = lines.length ? codeBlock(lines) : '(the screen is empty)'
  return [`The screen of ${name} right now:`, shown, ...screen.notes].join('\n')
}

function readsItAfterTheQuestion(name: string): string {
  const arg = asArgument(name)
  return `But ${name} is asking the owner a question, so it reads your message only once that is answered. See the question with koloft session screen ${arg} and pass it on to the owner.`
}

const ENDED_WITHOUT_A_REPLY = '(It ended its turn without a reply.)'
const SESSION_SAYS_OPENING = `${FROM_A_SESSION}"`

export function sessionSays(from: SessionInfo, text: string): string {
  return `${SESSION_SAYS_OPENING}${from.title}", id ${idToReach(from)}:) ${text}`
}

function idOfTheSessionThatSays(message: string): string | undefined {
  return message.startsWith(SESSION_SAYS_OPENING)
    ? /", id ([\w-]+):\) /.exec(message)?.[1]
    : undefined
}

const MESSAGE_SHOWN_BACK_TO_ITS_SENDER_CHARS = 300

interface NotAnswered {
  from: string
  text?: string
  cameFromItsOldTab?: boolean
}

type OwnerWordsHolder = Pick<SessionInfo, 'sessionId' | 'backendId'> & { tabId?: string }

function opensAsSomeoneElse(text: string): boolean {
  const seen = text.replace(NOT_VISIBLE_ASCII_IN_FRONT, '')
  return [...openingsThatAreNotTheOwnersWords(), ...OPENINGS_ONLY_AN_OLDER_TRANSCRIPT_HOLDS].some(
    (opening) => seen.startsWith(opening)
  )
}

function lastOwnerWords(turns: Turn[], d: SessionVerbDeps): string | undefined {
  const lines = turns
    .flatMap((t) => t.said)
    .filter((l) => l.who === 'owner' && !opensAsSomeoneElse(l.text))
    .map((l) => d.ownersWords(l.text).trim().slice(0, OWNER_WORDS_QUOTED_CHARS))
    .filter(Boolean)
  return lines.findLast(showsALanguage) ?? lines.at(-1)
}

const CODE_OR_A_PATH = /`[^`]*`|\S*\/\S*/g
const A_LETTER_OUTSIDE_LATIN = /[^\P{L}\p{Script=Latin}]/u
const A_WORD = /\p{L}{2,}/gu
const WORDS_THAT_SHOW_A_LANGUAGE = 3

// ADR-0031
function showsALanguage(words: string): boolean {
  return (
    A_LETTER_OUTSIDE_LATIN.test(words) ||
    (words.replace(CODE_OR_A_PATH, ' ').match(A_WORD)?.length ?? 0) >= WORDS_THAT_SHOW_A_LANGUAGE
  )
}

function isMe(
  ref: string,
  me: SessionInfo,
  mine: Target | undefined,
  callerTabId: string
): boolean {
  return (
    mine?.tabId === callerTabId ||
    [MYSELF, me.sessionId, me.nativeSessionId, me.title].includes(ref)
  )
}

export function sessionVerb(
  d: SessionVerbDeps,
  reportedToStarter: (tabId: string) => void
): {
  verb: AgentVerb
  turnEnded(
    tabId: string,
    turn: Turn,
    endedAfterTheNextBegan?: boolean,
    lastReply?: string
  ): boolean
  turnStopped(tabId: string): void
  owesItsReply(tabId: string): boolean
  aMessageIsOnItsWay(tabId: string): boolean
  waitsOnAnother(sessionId: string): boolean
  waitsOnOneItDidNotStart(sessionId: string): boolean
  turnIsItsStarters(tabId: string): boolean
  openStarterOf(tabId: string): string | undefined
  tabOfTheStarterItsReplyWentTo(tabId: string): string | undefined
  ownerTookOver(tabId: string): void
  messaged(tabId: string, fromSessionId: string): void
  sentItself(toTabId: string, fromSessionId: string): void
  startHelper(overseer: SessionInfo, task: HelperTask): Promise<Parsed<string>>
  tabMoved(oldTabId: string, newTabId: string): void
  stopWaiting(tabId: string): void
  tabClosed(tabId: string): void
  endedUnexpectedly(exit: TabEnded, sessionId: string | undefined): Promise<void>
  tellFromKoloft(tabId: string, text: string): Promise<boolean>
  handedOverAgain(tabId: string, message: string): void
  mayNotHaveArrived(tabId: string, message: string, why: string): void
  startFromInbox(
    spec: StartSessionRequest,
    permission: 'bypass' | 'default',
    stillWanted?: () => boolean
  ): Promise<StartSessionOutcome>
} {
  const opening = new Map<string, Promise<string>>()
  const lastGettingItsPictures = new Map<string, Promise<string>>()
  const lastInLine = new Map<string, Promise<void>>()
  const names = launchNames(d)
  const mightNotTakeItNow = (backend: BackendId, tab: string): Promise<boolean> =>
    d.mightNotTakeAMessageNow(backend, tab, (turnOf) => d.ready(turnOf, 0, true))
  const receiverOf = (owner: string): string => d.overseer.target(owner)?.key ?? owner
  const repliesOwed = new RepliesOwed(receiverOf)
  const askCodes = new AskCodes()
  const whatWaits = async (
    ref: string,
    target: Target,
    tab: string
  ): Promise<string | undefined> => {
    const ask = await d.waitingAsk(tab)
    return ask && askWithItsAnswer(ref, target, ask, askCodes.codeOf(tab, ask.id))
  }
  const screenAndWhatWaits = async (ref: string, target: Target, tab: string): Promise<string> => {
    const screen = formatScreen(target.name, await d.screen(tab))
    const waits = await whatWaits(ref, target, tab)
    return waits ? `${screen}\n\n${waits}` : screen
  }
  const onItsWay = new Map<string, number>()
  const askersOfAClose = new Set<AgentCaller>()
  const messagedBy = new Map<string, NotAnswered[]>()
  const starterTurns = new StarterTurns()
  const replyHandedToItsStarter = new Map<string, string>()
  const reportsToStarters = new ReportsToStarters()
  const startersOfTab = (tab: string): string[] => {
    const me = d.allSessions().find((s) => s.tabId === tab)
    return d.startedSessions.startersOf({ sessionId: me?.sessionId ?? tab, tabId: tab })
  }
  const openStarterOf = (tab: string): SessionInfo | undefined => {
    const starters = startersOfTab(tab)
    return d.allSessions().find((s) => s.alive && starters.includes(s.sessionId))
  }
  const isSameSession = (a: string, b: string): boolean => receiverOf(a) === receiverOf(b)
  const butlerThatStarted = (tab: string): string | undefined =>
    startersOfTab(tab).find((id) => d.overseer.target(id) !== undefined)
  const noteMessagedBy = (tab: string, from: string, text?: string): void => {
    const notAnswered = messagedBy.get(tab) ?? []
    messagedBy.set(tab, [...notAnswered, { from, text: text?.trim() }])
    if (openStarterOf(tab)?.sessionId === from) starterTurns.starterSpoke(tab)
  }
  const tookAMessage = (tab: string, from: string): void => {
    noteMessagedBy(tab, from)
    const all = d.allSessions()
    const sender = all.find((s) => s.alive && s.sessionId === from)
    if (!sender) return
    const receiver = d.overseer.is(tab)
      ? butlerThatStarted(sender.tabId)
      : all.find((s) => s.tabId === tab)?.sessionId
    if (receiver && startersOfTab(sender.tabId).includes(receiver))
      reportsToStarters.taken(
        sender.tabId,
        receiver,
        sender.status === 'working' || sender.status === 'approval'
      )
  }
  const targetMatchesOwner = (target: Target, owner: string): boolean =>
    owner === target.key ||
    (!!target.overseer && d.overseer.target(owner) !== undefined) ||
    (target.tabId !== undefined &&
      d.allSessions().some((s) => s.tabId === target.tabId && s.sessionId === owner))
  const isStarterOf = (caller: Pick<AgentCaller, 'tabId' | 'session'>, target: Target): boolean => {
    const starter = openStarterOf(caller.tabId)
    if (
      starter &&
      (starter.sessionId === target.key ||
        (target.tabId !== undefined && starter.tabId === target.tabId))
    )
      return true
    const starters = d.startedSessions.startersOf({
      sessionId: caller.session.sessionId,
      tabId: caller.tabId
    })
    return (
      starters.includes(target.key) ||
      (!!target.overseer && starters.some((id) => d.overseer.target(id) !== undefined))
    )
  }
  const sentItself = (toTab: string, fromSessionId: string): void => {
    noteMessagedBy(toTab, fromSessionId)
    const sender = d.allSessions().find((s) => s.alive && s.sessionId === fromSessionId)
    const openStarter = sender && openStarterOf(sender.tabId)
    const starter =
      sender && d.overseer.is(toTab)
        ? butlerThatStarted(sender.tabId)
        : openStarter?.tabId === toTab
          ? openStarter.sessionId
          : undefined
    if (sender && starter) {
      reportsToStarters.sent(sender.tabId, starter, toTab)
      starterTurns.reportedToItsStarter(sender.tabId)
      reportedToStarter(sender.tabId)
    }
    const senderTab = sender?.tabId ?? d.overseer.target(fromSessionId)?.tabId
    // CC§14
    if (senderTab)
      void d
        .closeTheQuestionOfANudge(
          toTab,
          Date.now() + REPLY_INSIDE_THE_KOLOFT_SHIM_WAIT_MS,
          d.modeOf(senderTab)
        )
        .catch(() => false)
  }

  // ADR-0031
  const ownerWordsOf = async (
    s: OwnerWordsHolder,
    seen = new Set<string>()
  ): Promise<string | undefined> => {
    const quoted = d.ownerWordsItQuotes(s.backendId, s.tabId)
    if (quoted) return quoted.words
    seen.add(s.sessionId)
    const [parent] = d.startedSessions.startersOf(s)
    const holder = parent && !seen.has(parent) ? holderOf(parent) : undefined
    if (holder) return ownerWordsOf(holder, seen)
    return lastOwnerWords(await d.readTurns(s.sessionId, MAX_READ_TURNS), d)
  }

  const holderOf = (sessionId: string): OwnerWordsHolder | undefined => {
    const open = d.allSessions().find((s) => s.sessionId === sessionId)
    if (open) return open
    const assist = d.overseer.target(sessionId)
    return assist && { sessionId, tabId: assist.tabId, backendId: assist.backend }
  }

  const opened = (t: Target): Promise<string> => {
    const underWay = opening.get(t.key)
    if (underWay) return underWay
    const tab = t.open()
    const over = (): void => void (opening.get(t.key) === tab && opening.delete(t.key))
    void within(tab, WAITS_FOR_A_CLOSED_OR_BUSY_TARGET_MS, t.name).then(over, over)
    opening.set(t.key, tab)
    return tab
  }

  const stillOpens = async ({ key, tabId }: Target): Promise<boolean> => {
    if (tabId === undefined || opening.has(key) || lastInLine.has(tabId)) return true
    const ended = d.allSessions().some((s) => s.tabId === tabId && !s.alive)
    return !ended && !(await d.ready(tabId, 0, false)) && !(await d.bound(tabId, 0))
  }

  const onceOpenInLine = async (
    t: Target,
    until: number,
    send: (tab: string) => Promise<string>
  ): Promise<string> => {
    const opens = Promise.resolve(opening.get(t.key) ?? t.tabId ?? opened(t))
    const tab = await within(opens, until - Date.now(), `${t.name} did not open in time.`)
    const itsTurn = Promise.all([d.ready(tab, until - Date.now(), false), lastInLine.get(tab)])
    const sent = onItsWayTo(tab, async () => {
      const [ready] = await itsTurn
      if (!ready) throw new Error(`${t.name} was resumed but did not get ready in time.`)
      return send(tab)
    })
    const leaves = (): void => {
      if (lastInLine.get(tab) === over) lastInLine.delete(tab)
    }
    const over: Promise<void> = sent.then(leaves, leaves)
    lastInLine.set(tab, over)
    return sent
  }

  const withItsPicturesInTurn = (tab: string, text: string): Promise<string> => {
    const said = Promise.all([
      d.withPastedPicturesWhereTheTabRuns(tab, text),
      lastGettingItsPictures.get(tab)
    ]).then(([words]) => words)
    const over = (): void => {
      if (lastGettingItsPictures.get(tab) === said) lastGettingItsPictures.delete(tab)
    }
    void said.then(over, over)
    lastGettingItsPictures.set(tab, said)
    return said
  }

  const sendNow = async (
    t: Target,
    tab: string,
    text: string,
    sentBy: string,
    modeFor: (tab: string) => ModeClass,
    until: number,
    from: string,
    wroteTheOpening: boolean,
    assist?: string
  ): Promise<string> => {
    return onItsWayTo(tab, async () => {
      const senderPermission = modeFor(tab)
      const closed = await d.closeTheQuestionOfANudge(tab, until, senderPermission)
      const owed = assist ? { owner: assist, asked: text.trim() } : undefined
      const sent = await repliesOwed
        .owing(tab, owed, () =>
          sendInto(t, tab, text, sentBy, senderPermission, until, wroteTheOpening)
        )
        .catch((error: unknown) => {
          if (closed) d.nothingCameAfterItsQuestionClosed(tab)
          throw error
        })
      const closedMeanwhile = !onItsWay.has(tab)
      if (!closedMeanwhile) noteMessagedBy(tab, from, text)
      return sent
    })
  }

  const onItsWayTo = async <T>(tab: string, send: () => Promise<T>): Promise<T> => {
    onItsWay.set(tab, (onItsWay.get(tab) ?? 0) + 1)
    try {
      return await send()
    } finally {
      const left = (onItsWay.get(tab) ?? 1) - 1
      if (left) onItsWay.set(tab, left)
      else onItsWay.delete(tab)
    }
  }

  const sendInto = async (
    t: Target,
    tab: string,
    text: string,
    sentBy: string,
    senderPermission: ModeClass,
    until: number,
    wroteTheOpening: boolean
  ): Promise<string> => {
    const outcome = await d.send(t.backend, tab, {
      text,
      sentBy,
      senderPermission,
      until,
      // ADR-0028
      koloftWroteTheOpening: wroteTheOpening && d.opensAsOnlyKoloftSends(text)
    })
    if (outcome === 'taken') return `Sent to ${t.name}.`
    if (!(await d.ready(tab, until - Date.now(), true)))
      throw new Error(
        `${t.name} stayed busy. ${t.remote ? 'It runs on another machine, where Koloft' : 'Koloft'} can only type into it once its turn has ended and it shows no question.`
      )
    const first = !(await d.bound(tab, 0))
    await d.press(tab, [text, '\r'])
    // AGY§8
    if (first && !(await d.bound(tab, Math.min(until - Date.now(), FIRST_PROMPT_BINDS_WITHIN_MS))))
      return `Typed into ${t.name}, but it has not started a conversation yet.`
    return `Typed into ${t.name}.`
  }

  const deliver = async (
    verb: string,
    t: Target,
    text: string,
    caller: Pick<AgentCaller, 'tabId' | 'session'>,
    fromAssist: boolean,
    onFailed?: () => void,
    itSentThis = true
  ): Promise<AgentReply> => {
    const cannotHold = textItCannotHold(t.backend, text)
    if (cannotHold)
      return refused(`koloft session ${verb}: ${cannotHoldRefusal(cannotHold)}`, EXIT_USAGE)
    const callerMode = d.modeOf(caller.tabId)
    const assist = fromAssist ? caller.session.sessionId : undefined
    const picturesAlreadyThere = verb === 'answer'
    const sendBy = (until: number, tab: string): Promise<string> =>
      onItsWayTo(tab, async () =>
        sendNow(
          t,
          tab,
          picturesAlreadyThere ? text : await withItsPicturesInTurn(tab, text),
          'session',
          () => callerMode,
          until,
          caller.session.sessionId,
          true,
          assist
        )
      )
    const opens = await stillOpens(t)
    const waitsForPictures =
      !!t.tabId && (lastGettingItsPictures.has(t.tabId) || d.namesPicturesToCopy(t.tabId, text))
    if (t.tabId && !opens && !waitsForPictures && !(await mightNotTakeItNow(t.backend, t.tabId))) {
      const tab = t.tabId
      // CC§14
      const askingWhenSent = fromAssist && d.asking(tab)
      const sent = await sendBy(Date.now() + REPLY_INSIDE_THE_KOLOFT_SHIM_WAIT_MS, tab)
      const asking = askingWhenSent && d.asking(tab)
      return answered(asking ? `${sent} ${readsItAfterTheQuestion(t.name)}` : sent)
    }
    const sentBy = itSentThis ? caller.session.sessionId : undefined
    const until = Date.now() + WAITS_FOR_A_CLOSED_OR_BUSY_TARGET_MS
    const sent =
      t.tabId && !opens
        ? sendBy(until, t.tabId)
        : onceOpenInLine(t, until, (tab) => sendBy(until, tab))
    void sent.catch((error: unknown) => {
      onFailed?.()
      d.undelivered(caller.tabId, t, errorText(error), sentBy)
    })
    return answered(`Will deliver when ${t.name} is ready.`)
  }

  const debtIsForTarget = (target: Target, toStarter: boolean, owner: string): boolean => {
    if (targetMatchesOwner(target, owner)) return true
    if (!toStarter || target.overseer || d.overseer.target(owner) !== undefined) return false
    return !d.allSessions().some((s) => s.alive && s.sessionId === owner)
  }
  const deliverAsSession = async (
    verb: string,
    t: Target,
    text: string,
    caller: Pick<AgentCaller, 'tabId' | 'session'>
  ): Promise<AgentReply> => {
    const cannotHold = textItCannotHold(t.backend, text)
    if (cannotHold)
      return refused(`koloft session ${verb}: ${cannotHoldRefusal(cannotHold)}`, EXIT_USAGE)
    const toStarter = isStarterOf(caller, t)
    const debtToken = repliesOwed.suppressSession(caller.tabId, (owner) =>
      debtIsForTarget(t, toStarter, owner)
    )
    const reportMark = toStarter ? starterTurns.reportedToItsStarter(caller.tabId) : undefined
    const undo = (): void => {
      if (debtToken) repliesOwed.unsuppressSession(debtToken)
      if (reportMark) starterTurns.unreport(reportMark)
    }
    try {
      const reply = await deliver(verb, t, text, caller, false, undo)
      if (toStarter) reportedToStarter(caller.tabId)
      return reply
    } catch (error) {
      undo()
      throw error
    }
  }

  const waitsOn = (sessionId: string, counts: (tab: string) => boolean): boolean =>
    d
      .allSessions()
      .some(
        (s) =>
          s.alive &&
          (s.status === 'working' || s.status === 'approval') &&
          counts(s.tabId) &&
          (repliesOwed.waitsOnSession(s.tabId, sessionId) ||
            !!messagedBy.get(s.tabId)?.some(({ from }) => from === sessionId))
      )
  const waitsOnAnother = (sessionId: string): boolean => waitsOn(sessionId, () => true)
  const waitsOnOneItDidNotStart = (sessionId: string): boolean =>
    waitsOn(sessionId, (tab) => !startersOfTab(tab).includes(sessionId))

  const turnStopped = (tabId: string): void => {
    messagedBy.delete(tabId)
    repliesOwed.turnStopped(tabId)
  }

  const stopWaiting = (tabId: string): void => {
    messagedBy.delete(tabId)
    repliesOwed.stopWaiting(tabId)
  }

  const answeredItsMessages = (tabId: string, turn: Turn): void => {
    const notAnswered = messagedBy.get(tabId) ?? []
    for (const message of takenBy(turn, notAnswered))
      notAnswered.splice(notAnswered.indexOf(message), 1)
  }

  const turnEnded = (
    tabId: string,
    turn: Turn,
    endedAfterTheNextBegan = false,
    lastReply?: string
  ): boolean => {
    if (endedAfterTheNextBegan) answeredItsMessages(tabId, turn)
    else messagedBy.delete(tabId)
    const { forItsStarter, reported } = starterTurns.turnEnded(tabId)
    const starters = startersOfTab(tabId)
    const starter = openStarterOf(tabId)
    replyHandedToItsStarter.delete(tabId)
    const owedStarter = reported
      ? starters.find((id) => repliesOwed.owesSession(tabId, (owner) => isSameSession(owner, id)))
      : undefined
    const butler = owedStarter === undefined ? undefined : d.overseer.target(owedStarter)
    const reportReached =
      turn.cutShort !== 'failed' &&
      owedStarter !== undefined &&
      (owedStarter === starter?.sessionId ||
        (butler?.tabId !== undefined && butler.tabId === reportsToStarters.sentTo(tabId)) ||
        reportsToStarters.starterTookThemAll(tabId, owedStarter))
    if (!endedAfterTheNextBegan) reportsToStarters.forget(tabId)
    const failedReply = turn.cutShort === 'failed' ? formatFailedTurnReply(turn) : undefined
    const starterBody = lastReply ?? turn.reply
    const starterFailedReply =
      turn.cutShort === 'failed'
        ? formatFailedTurnReply({ reply: starterBody, error: turn.error })
        : undefined
    const starterReply = starterFailedReply ?? starterBody
    const session = d.allSessions().find((s) => s.tabId === tabId)
    const isStarterOwner = (owner: string): boolean =>
      starters.some((id) => isSameSession(owner, id))
    const handTo = (owner: string, reply?: string): boolean => {
      const body = reply ?? (isStarterOwner(owner) ? starterReply : (failedReply ?? turn.reply))
      const to = sessionTarget(d, owner)
      if (!to) return false
      if (!session) return false
      deliverOrReport({ tabId, session }, to, sessionSays(session, body))
      if (owner === starter?.sessionId) replyHandedToItsStarter.set(tabId, starter.tabId)
      return true
    }
    const turnForOwed = failedReply ? { ...turn, reply: failedReply } : turn
    const payOwner = (owner: string): boolean =>
      reportReached && isSameSession(owner, owedStarter) ? butler !== undefined : handTo(owner)
    if (repliesOwed.turnEnded(tabId, turnForOwed, payOwner, endedAfterTheNextBegan)) return true
    if (!starter || !forItsStarter || reported) return false
    const saidSomething = !!starterReply.trim()
    if (!saidSomething && endedAfterTheNextBegan) return false
    return handTo(starter.sessionId, saidSomething ? starterReply : ENDED_WITHOUT_A_REPLY)
  }

  const turnIsItsStarters = (tabId: string): boolean =>
    starterTurns.isForItsStarter(tabId) && !!openStarterOf(tabId)

  const deliverOrReport = (
    from: Pick<AgentCaller, 'tabId' | 'session'>,
    to: Target,
    text: string,
    reportOn = from.tabId
  ): void => {
    const cannotHold = textItCannotHold(to.backend, text)
    if (cannotHold) return d.undelivered(reportOn, to, cannotHoldRefusal(cannotHold))
    void deliver('send', to, text, from, false, undefined, false)
      .then((reply) => reply.exit === 0 || d.undelivered(reportOn, to, reply.text))
      .catch((error: unknown) => d.undelivered(reportOn, to, errorText(error)))
  }

  const tellFromKoloft = async (tabId: string, text: string): Promise<boolean> => {
    const session = d.allSessions().find((s) => s.tabId === tabId)
    if (!session) return false
    const to = openTarget(session)
    const said = asItsAgentTakesIt(to.backend, `${FROM_KOLOFT}${text}`)
    try {
      await onItsWayTo(tabId, () =>
        sendInto(
          to,
          tabId,
          said,
          'koloft',
          d.modeOf(tabId),
          Date.now() + WAITS_FOR_A_CLOSED_OR_BUSY_TARGET_MS,
          true
        )
      )
      return true
    } catch (error) {
      d.undelivered(tabId, to, errorText(error))
      return false
    }
  }

  const endedUnexpectedly = async (
    exit: TabEnded,
    sessionId: string | undefined
  ): Promise<void> => {
    const { tabId } = exit
    const child =
      sessionId === undefined
        ? undefined
        : (d.allSessions().find((s) => s.tabId === tabId && s.sessionId === sessionId) ??
          placedRows(d.sidebar(), []).find((r) => r.row.id === sessionId)?.row)
    const text = `${FROM_KOLOFT}${child ? endedWithAWayBack(child, exit) : endedBeforeItBegan(tabId, names.startedAs(tabId), exit)}`
    if (sessionId !== undefined && !(await d.staysEnded(tabId, sessionId))) return
    const [starterId] = d.startedSessions.startersOf({ sessionId: sessionId ?? tabId, tabId })
    const starter = starterId === undefined ? undefined : sessionTarget(d, starterId)
    if (!starter || !(starter.tabId || d.asleep(starterId) || d.opening(starterId))) return
    const until = Date.now() + WAITS_FOR_A_CLOSED_OR_BUSY_TARGET_MS
    await onceOpenInLine(starter, until, (tab) =>
      sendNow(
        starter,
        tab,
        asItsAgentTakesIt(starter.backend, text),
        'koloft',
        d.modeOf,
        until,
        sessionId ?? tabId,
        true
      )
    ).catch((error: unknown) => d.undelivered(starter.tabId ?? tabId, starter, errorText(error)))
  }

  const senderOf = (message: string): SessionInfo | undefined => {
    const id = idOfTheSessionThatSays(message)
    return id === undefined
      ? undefined
      : d.allSessions().find((s) => s.alive && idToReach(s) === id)
  }

  const handedOverAgain = (tabId: string, message: string): void => {
    if (message.startsWith(BUTLER_SAYS_OPENING))
      return repliesOwed.oweSessionAgain(tabId, { owner: d.overseer.peerName(), asked: message })
    const sender = senderOf(message)
    if (!sender) return
    const notAnswered = messagedBy.get(tabId) ?? []
    const noted = notAnswered.findIndex(
      (m) => m.cameFromItsOldTab && m.from === sender.sessionId && m.text === message.trim()
    )
    if (noted >= 0) notAnswered.splice(noted, 1)
    noteMessagedBy(tabId, sender.sessionId, message)
  }

  const mayNotHaveArrived = (tabId: string, message: string, why: string): void => {
    const open = d.allSessions().find((s) => s.tabId === tabId)
    const butler = d.overseer.target(d.overseer.peerName())
    const receiver = open ? openTarget(open) : d.overseer.is(tabId) ? butler : undefined
    if (!receiver) return
    const sender = senderOf(message)
    if (!sender) {
      const tellsTheButler = message.startsWith(BUTLER_SAYS_OPENING) && butler?.tabId
      return d.undelivered(tellsTheButler || tabId, receiver, why)
    }
    const start = message.slice(0, MESSAGE_SHOWN_BACK_TO_ITS_SENDER_CHARS)
    void tellFromKoloft(
      sender.tabId,
      `${receiver.name} was stopped before it read a message you sent it, and Koloft could not hand it over again: ${why} It may not have arrived, so ask ${receiver.name} before you send it again. The message started: ${start}`
    )
  }

  const commandFrom = (caller: AgentCaller, text: string, into?: Target): Promise<string> => {
    const overseer = d.overseer.target(caller.session.sessionId)
    const me =
      overseer?.tabId === caller.tabId
        ? overseer
        : openTarget({ ...caller.session, tabId: caller.tabId })
    return d.command(caller.tabId, into ?? me, text, (said) =>
      deliverOrReport(caller, me, `${FROM_KOLOFT}${said}`)
    )
  }

  const tellAsker = async (asker: AgentCaller, text: string): Promise<void> => {
    const overseer = d.overseer.target(asker.session.sessionId)
    if (overseer) deliverOrReport(asker, overseer, `${FROM_KOLOFT}${text}`)
    else await tellFromKoloft(asker.tabId, text)
  }

  const closeAndAnswer = async (
    target: ClosableSession,
    started: StartedSessionsToClose,
    caller: AgentCaller,
    answerBy: number,
    tellStarter: (closed: ClosableSession, text: string, askerTab: string) => void
  ): Promise<AgentReply> => {
    const asker = { ...caller }
    askersOfAClose.add(asker)
    const told: string[] = []
    const closed: ClosableSession[] = []
    const close = async (inOrder: ClosableSession[]): Promise<void> => {
      closed.push(
        ...(await d.closeNow(inOrder, caller.tabId, (closing, text) => {
          told.push(text)
          tellStarter(closing, text, asker.tabId)
        }))
      )
    }
    const outcome = close([target])
      .then(() => (closed.length && started.close.length ? close(started.close) : undefined))
      .then(() => closeOutcome(target, started, closed, told))
    const inTime = await within(outcome, answerBy - Date.now(), target.title).catch(() => null)
    if (inTime && (!told.length || (await d.answerReaches(caller)))) {
      askersOfAClose.delete(asker)
      return inTime
    }
    void outcome
      .then(({ text }) => tellAsker(asker, text))
      .finally(() => askersOfAClose.delete(asker))
    return inTime ?? stillClosing(target, started, closed)
  }

  const sessionAct = async (
    sub: string,
    rest: string[],
    caller: AgentCaller,
    forTheOwner: boolean
  ): Promise<AgentReply> => {
    const takesWords = sub === 'send' || sub === 'answer' || sub === 'command' || sub === 'keys'
    const resume = splitAtDashes(rest)
    const { code, rest: words } = sub === 'answer' ? takeAskCode(rest) : { code: undefined, rest }
    const rows = await allRows(d)
    const split = takesWords
      ? nameThenWords(
          words,
          (r) =>
            isMe(r, caller.session, d.overseer.target(r), caller.tabId) ||
            d.overseer.target(r) !== undefined ||
            namesARow(rows, r)
        )
      : wholeName(sub === 'resume' ? resume.before : rest)
    if (!split.ok) return refused(`koloft session ${sub}: ${split.error}`, EXIT_USAGE)
    const { ref, tail } = split.value
    let text = sub === 'resume' ? resume.after : tail.join(' ').trim()
    if (!ref || code === '' || (takesWords && !text))
      return refused(SESSION_ACT_USAGE[sub], EXIT_USAGE)
    if (sub === 'command') {
      const problem = slashCommandProblem(text)
      if (problem) return refused(`koloft session command: ${problem}`, EXIT_USAGE)
    }
    const self = isMe(ref, caller.session, d.overseer.target(ref), caller.tabId)
    if (self && sub === 'screen') return answered(formatScreen('you', await d.screen(caller.tabId)))
    if (self && sub === 'command') return answered(await commandFrom(caller, text))
    if (self) return refused(`koloft session ${sub}: ${THAT_IS_YOU}`)
    const found = d.overseer.target(ref) ?? findAmong(rows, sub, ref)
    if ('ok' in found && !found.ok) return refused(found.error)
    const t = 'ok' in found ? rowTarget(d, found.value) : found
    if (sub === 'screen') {
      if (!t.tabId)
        return refused(`koloft session screen: ${t.name} is not open, so it has no screen.`)
      return answered(await screenAndWhatWaits(ref, t, t.tabId))
    }
    const copy = 'ok' in found && found.value.row.inBackground ? found.value.row : undefined
    if (sub === 'stop' && copy) {
      const whyNot = await d.stopInBackground(copy.id)
      return whyNot
        ? refused(`koloft session stop: ${whyNot}`)
        : answered(`Stopped ${t.name}. It stays in the list and can be resumed.`)
    }
    if (sub === 'stop') {
      if (!t.tabId) return refused(`koloft session stop: ${t.name} is not open.`)
      d.stop(t.tabId)
      return answered(`Closed ${t.name}. It stays in the list and can be resumed.`)
    }
    if (sub === 'keys' && !t.tabId) return refused(`koloft session keys: ${t.name} is not open.`)
    if (sub === 'command') return answered(await commandFrom(caller, text, t))
    if (sub === 'keys' && t.tabId) {
      const tab = t.tabId
      const owed = d.asking(tab) ? { owner: caller.session.sessionId } : undefined
      await repliesOwed.owing(tab, owed, () => d.press(tab, keysFor(tail)))
      return answered(
        `Pressed ${text} in ${t.name}. See what it shows now with koloft session screen ${asArgument(ref)}.`
      )
    }
    if (sub === 'answer' && t.tabId) text = await d.withPastedPicturesWhereTheTabRuns(t.tabId, text)
    const toAnotherHelper = !d.overseer.is(caller.tabId) && t.workspace === d.overseer.folder()
    const asTheOwner = forTheOwner && !t.overseer && !toAnotherHelper
    const asSent = (words: string): string =>
      asTheOwner ? d.overseer.says(words) : sessionSays(caller.session, words)
    if (sub === 'answer') {
      if (!t.tabId)
        return refused(
          `koloft session answer: ${t.name}: ${t.asksUnseen ? asksWhereItsTabDoesNotShowIt(ref) : SHOWS_NOTHING_WHILE_CLOSED}`
        )
      const tab = t.tabId
      const sayAsTheCallersMessage: SaysWords = async (words, behindOthers) => {
        const sent = await repliesOwed
          .owing(
            tab,
            {
              owner: caller.session.sessionId,
              asked: behindOthers ? withItsLineEnd(asSent(words)) : undefined
            },
            (failedLater) =>
              deliver(sub, t, asSent(words), caller, asTheOwner && !behindOthers, failedLater),
            (reply) => reply.exit !== 0
          )
          .catch((error: unknown) => refused(errorText(error)))
        return sent.exit === 0 ? undefined : sent.text
      }
      const no = (why: string): AgentReply => refused(`koloft session answer: ${t.name}: ${why}`)
      const askId = code && askCodes.askIdOf(tab, code)
      const waitsUnnamed = askId ? undefined : await whatWaits(ref, t, tab)
      if (waitsUnnamed) return no(`${code ? notACodeOfIts(code) : NEEDS_A_CODE} ${waitsUnnamed}`)
      const error = await repliesOwed.owing(
        tab,
        { owner: caller.session.sessionId },
        () =>
          d.answer(tab, text, {
            byASession: true,
            askId: askId ?? NO_SUCH_ASK,
            sayAsItsOwnMessage: sayAsTheCallersMessage
          }),
        (e) => e !== undefined && !saidNoWithoutTheWords(e)
      )
      if (!error) return answered(`Answered ${t.name}.`)
      if (error === NO_LONGER_OPEN || error === BEHIND_ANOTHER_ASK) {
        const waits = await whatWaits(ref, t, tab)
        if (waits) return no(`${error} ${waits}`)
        return no(
          d.asking(tab)
            ? `${asksWhatKoloftCannotSee(true)} ${seeAndPress(ref)}`
            : `${SHOWS_NO_DIALOG} ${seeWhatItShows(ref)}`
        )
      }
      if (error === ONLY_IN_THE_TERMINAL) return no(`${error} ${seeWhatItShows(ref)}`)
      return no(
        saidNoWithoutTheWords(error) ||
          error === UNSENT_WORDS_IN_THE_WAY ||
          error === ANSWER_ON_ITS_WAY
          ? error
          : `${error} ${seeAndPress(ref)}`
      )
    }
    if (sub === 'resume' && !text) {
      if (t.tabId) return answered(`${t.name} is already open.`)
      await opened(t)
      return answered(`Resumed ${t.name}.`)
    }
    return asTheOwner
      ? deliver(sub, t, asSent(text), caller, true)
      : deliverAsSession(sub, t, asSent(text), caller)
  }

  const verb: AgentVerb = async (args, caller): Promise<AgentReply> => {
    const [sub, ...rest] = args
    const ws = d.workspaceOf(caller.tabId)
    const sessionsIn = (workspace: string): SessionInfo[] =>
      d.allSessions().filter((s) => s.alive && d.workspaceOf(s.tabId) === workspace)
    const overseer = d.overseer.is(caller.tabId)
    const forTheOwner = d.speaksForTheOwner(caller.tabId)
    if (sub === 'list' && overseer) {
      if (rest.length > 0) return refused(OVERSEER_LIST_USAGE, EXIT_USAGE)
      const placed = placedRows(d.sidebar(), d.allSessions())
      if (placed.length === 0) return answered('There are no sessions to look after.')
      return answered(
        rowLines(
          placed,
          await peerNamesOf(d, placed),
          placedStarters(d, placed, placed, caller.session),
          true,
          Date.now(),
          d.asking,
          d,
          d.rowNote,
          d.failedTurn
        ).join('\n')
      )
    }
    if (sub === 'read') return readSession(d, rest, screenAndWhatWaits)
    if (sub === 'list') {
      const listsOther = rest.length === 2 && rest[0] === '--workspace'
      if (rest.length > 0 && !listsOther) return refused(LIST_USAGE, EXIT_USAGE)
      if (!listsOther)
        return ws ? listSessions(d, sessionsIn(ws), caller.session, ws) : refused(NO_WORKSPACE)
      const found = resolveWorkspace(rest[1], await d.pinnedWorkspaces())
      if (!found.ok) return refused(`koloft session list: ${found.error}`)
      return listSessions(d, sessionsIn(found.value.path), caller.session, found.value.path)
    }
    if (sub === 'new') {
      const parsed = parseNewSessionArgs(rest)
      if (!parsed.ok) return refused(`koloft session new: ${parsed.error}`, EXIT_USAGE)
      const backend = parsed.value.backend ?? caller.session.backendId
      const place = await newSessionPlace(d, parsed.value, caller.tabId, ws, overseer)
      if (!place.ok) return place.reply
      const { workspace, conductorTab, helper } = place
      const notItsModel = anotherAgentsModel(backend, parsed.value.model)
      if (notItsModel)
        return refused(
          `koloft session new: ${notItsModel}. Name one of ${BACKEND_LABEL[backend]}'s, or leave --model out.`,
          EXIT_USAGE
        )
      const picked = await pickedArgs(
        d,
        backend,
        parsed.value,
        helper ? { at: 'butler' } : { at: 'workspace', workspace }
      )
      if (!picked.ok) return refused(`koloft session new: ${picked.error}. ${DO_NOT_PICK_ANOTHER}`)
      const ownerWords = await ownerWordsOf(caller.session)
      return startSibling(
        d,
        names,
        picked.value,
        caller.session,
        workspace,
        conductorTab,
        ownerWords,
        (tab) => {
          repliesOwed.oweSession(tab, { owner: caller.session.sessionId })
          starterTurns.starterSpoke(tab)
        },
        !!helper
      )
    }
    if (overseer && Object.hasOwn(SESSION_ACT_USAGE, sub))
      return sessionAct(sub, rest, caller, true)
    if (sub === 'send') {
      const open = d.allSessions().filter((s) => s.alive)
      const parent = starterRow(d, caller, open)
      const starter = (ref: string): Target | undefined =>
        d.overseer.target(ref) ??
        (parent && matchRow([parent], ref) ? rowTarget(d, parent) : undefined)
      const split = nameThenWords(
        rest,
        (ref) => starter(ref) !== undefined || matchOpen(open, ref) !== null
      )
      if (!split.ok) return refused(`koloft session send: ${split.error}`, EXIT_USAGE)
      const { ref, tail } = split.value
      const text = tail.join(' ').trim()
      if (!ref || !text) return refused(SEND_USAGE, EXIT_USAGE)
      const said = sessionSays(caller.session, text)
      const to = starter(ref)
      if (to) return deliverAsSession('send', to, said, caller)
      if (forTheOwner || matchOpen(open, ref) === null)
        return sessionAct(sub, rest, caller, forTheOwner)
      const target = findSiblingTarget(open, ref, caller.session)
      if (!target.ok) return refused(`koloft session send: ${target.error}`)
      return deliverAsSession('send', openTarget(target.value), said, caller)
    }
    if (Object.hasOwn(SESSION_ACT_USAGE, sub)) return sessionAct(sub, rest, caller, forTheOwner)
    if (sub === 'close') {
      const waitUntil = Date.now() + A_REMOVAL_UNDER_WAY_IS_WAITED_FOR_MS
      const answerBy = Date.now() + A_CLOSE_IS_ANSWERED_WITHIN_MS
      const ref = rest.length > 0 ? rest.join(' ') : undefined
      let target: ClosableSession = caller.session
      if (ref !== undefined) {
        const mine = d.closable().filter((s) => d.startedSessions.startedBy(s, caller.session))
        let hit = await findClosable(mine, ref, d.peerNames())
        if (!hit.ok) hit = await anySessionToClose(d, ref)
        if (!hit.ok) return refused(hit.error)
        target = hit.value
      }
      const left = await d.whatIsLeft(target, waitUntil)
      if (left.length > 0)
        return refused(
          `koloft session close: nothing was closed.\n\n${left.join('\n\n')}\n\n${howToCloseAgain(left)}`
        )
      const started = await startedSessionsToClose(d, target, caller.tabId, waitUntil)
      const closesItself = target.tabId === caller.tabId
      const tellStarter = (closed: ClosableSession, text: string, askerTab?: string): void => {
        const [id] = d.startedSessions.startersOf(closed)
        const starter = id === undefined ? undefined : sessionTarget(d, id)
        if (starter?.tabId && !starter.overseer && starter.tabId !== askerTab)
          deliverOrReport(
            caller,
            starter,
            asItsAgentTakesIt(starter.backend, `${FROM_KOLOFT}${text}`),
            starter.tabId
          )
      }
      if (!closesItself) return closeAndAnswer(target, started, caller, answerBy, tellStarter)
      d.closeSoon([target, ...started.close], tellStarter)
      return answered(
        [
          'Closing this session now: its tab, its row in the sidebar, and its git worktree and branch if it has one.',
          ...startedSessionsLines(started)
        ].join('\n\n')
      )
    }
    return refused(SESSION_USAGE, EXIT_USAGE)
  }

  const startHelper = async (
    overseer: SessionInfo,
    { prompt, name, ownerWords, backend, permission }: HelperTask
  ): Promise<Parsed<string>> => {
    const picked = await pickedArgs(d, backend, { prompt, name, backend }, { at: 'koloft' })
    if (!picked.ok) return fail(picked.error)
    const tabId = (
      await launchSibling(
        d,
        names,
        { ...picked.value, permission },
        overseer,
        d.overseer.folder(),
        overseer.tabId,
        ownerWords,
        (tab) => repliesOwed.oweSession(tab, { owner: overseer.sessionId }),
        true
      )
    )?.tabId
    return tabId ? { ok: true, value: tabId } : fail('Koloft could not start a helper.')
  }

  const tabMoved = (oldTabId: string, newTabId: string): void => {
    names.moved(oldTabId, newTabId)
    for (const asker of askersOfAClose) if (asker.tabId === oldTabId) asker.tabId = newTabId
    repliesOwed.moved(oldTabId, newTabId)
    starterTurns.moved(oldTabId, newTabId)
    reportsToStarters.moved(oldTabId, newTabId)
    for (const [helperTab, starterTab] of [...replyHandedToItsStarter]) {
      if (helperTab !== oldTabId && starterTab !== oldTabId) continue
      replyHandedToItsStarter.delete(helperTab)
      replyHandedToItsStarter.set(
        helperTab === oldTabId ? newTabId : helperTab,
        starterTab === oldTabId ? newTabId : starterTab
      )
    }
    const senders = messagedBy.get(oldTabId)
    if (senders) {
      messagedBy.delete(oldTabId)
      messagedBy.set(
        newTabId,
        senders.map((m) => ({ ...m, cameFromItsOldTab: true }))
      )
    }
  }

  const normalizePosixPath = (p: string): string =>
    path.posix.normalize(p).replace(/\/+$/, '') || '/'

  const resolveInboxWorkspace = async (
    raw: string | undefined
  ): Promise<
    | { ok: true; cwd: string; parentWorkspace: string; isPinned: boolean }
    | { ok: false; why: string }
  > => {
    if (!raw) return { ok: false, why: 'This card did not say which workspace to start in.' }
    const pinned = await d.pinnedWorkspaces()
    const remoteTarget = parseRemoteKey(raw)
    if (!remoteTarget && !path.isAbsolute(raw))
      return { ok: false, why: 'That workspace is no longer in the sidebar.' }
    const normLocal = remoteTarget ? null : path.resolve(raw)
    const normRemote = remoteTarget ? normalizePosixPath(remoteTarget.path) : null
    const canonicalRemote =
      remoteTarget && normRemote ? formatRemoteKey(remoteTarget.host, normRemote) : null

    for (const w of pinned) {
      if (remoteTarget && normRemote) {
        const remoteRoot = parseRemoteKey(w.path)
        if (!remoteRoot || remoteRoot.host !== remoteTarget.host) continue
        if (normalizePosixPath(remoteRoot.path) === normRemote) {
          if (w.missing)
            return { ok: false, why: `The folder of workspace "${w.path}" is missing.` }
          return { ok: true, cwd: w.path, parentWorkspace: w.path, isPinned: true }
        }
      } else if (normLocal && !isRemoteKey(w.path) && path.resolve(w.path) === normLocal) {
        if (w.missing) return { ok: false, why: `The folder of workspace "${w.path}" is missing.` }
        return { ok: true, cwd: w.path, parentWorkspace: w.path, isPinned: true }
      }
    }

    for (const w of pinned) {
      if (w.missing) continue
      if (remoteTarget && normRemote && canonicalRemote) {
        const remoteRoot = parseRemoteKey(w.path)
        if (!remoteRoot || remoteRoot.host !== remoteTarget.host) continue
        const normRoot = normalizePosixPath(remoteRoot.path)
        const childPrefix = normRoot === '/' ? '/' : `${normRoot}/`
        if (normRemote.startsWith(childPrefix))
          return { ok: true, cwd: canonicalRemote, parentWorkspace: w.path, isPinned: false }
        const trees = await d.worktrees(w.path)
        if (
          trees.some((t) => {
            const parsedTree = parseRemoteKey(t.dir)
            if (parsedTree)
              return (
                parsedTree.host === remoteTarget.host &&
                normalizePosixPath(parsedTree.path) === normRemote
              )
            return normalizePosixPath(t.dir) === normRemote
          })
        )
          return { ok: true, cwd: canonicalRemote, parentWorkspace: w.path, isPinned: false }
      } else if (normLocal && !isRemoteKey(w.path)) {
        if (isUnderAnyRoot(normLocal, [w.path]))
          return { ok: true, cwd: normLocal, parentWorkspace: w.path, isPinned: false }
        const trees = await d.worktrees(w.path)
        if (trees.some((t) => path.resolve(t.dir) === normLocal))
          return { ok: true, cwd: normLocal, parentWorkspace: w.path, isPinned: false }
      }
    }
    return { ok: false, why: 'That workspace is no longer in the sidebar.' }
  }

  const pickInboxBackend = async (
    requested: string | undefined,
    host: HostId
  ): Promise<{ ok: true; backend: BackendId } | { ok: false; why: string }> => {
    const availability = await d.installedBackends()
    const byId = new Map(availability.map((a) => [a.id, a]))
    const unusableOnHost = (backend: BackendId): string | null => {
      if (!runsItsProgramOnThisMac(backend, host)) return null
      const entry = byId.get(backend)
      if (!entry || entry.available) return null
      return entry.reason ?? `${BACKEND_LABEL[backend]} is not installed on this Mac.`
    }
    if (requested !== undefined) {
      const resolved = backendIdOf(requested)
      if (!resolved) return { ok: false, why: `Unknown session tool "${requested}".` }
      const off = d.turnedOff(resolved)
      if (off) return { ok: false, why: off }
      const noAcct = d.noUsableAccount(resolved)
      if (noAcct) return { ok: false, why: noAcct }
      const missingCli = unusableOnHost(resolved)
      if (missingCli) return { ok: false, why: missingCli }
      return { ok: true, backend: resolved }
    }
    const methods = d.sessionMethods()
    const available = new Set(
      SESSION_BACKENDS.filter((b) => !d.turnedOff(b) && !d.noUsableAccount(b) && !unusableOnHost(b))
    )
    const backend =
      available.size > 0
        ? effectiveBackend(methods, available)
        : effectiveBackend(methods, new Set(SESSION_BACKENDS))
    const off = d.turnedOff(backend)
    if (off) return { ok: false, why: off }
    const noAcct = d.noUsableAccount(backend)
    if (noAcct) return { ok: false, why: noAcct }
    const missingCli = unusableOnHost(backend)
    if (missingCli) return { ok: false, why: missingCli }
    return { ok: true, backend }
  }

  const startFromInbox = async (
    spec: StartSessionRequest,
    permission: 'bypass' | 'default',
    stillWanted: () => boolean = () => true
  ): Promise<StartSessionOutcome> => {
    if (spec.worktree && !isValidWorktreeName(spec.worktree))
      return {
        ok: false,
        why: `"${spec.worktree}" cannot be a worktree name. Use letters, digits, dots, - and _.`,
        retryHelps: false
      }
    const place = await resolveInboxWorkspace(spec.workspace)
    if (!place.ok) return place
    const picked = await pickInboxBackend(spec.backend, hostOf(place.cwd))
    if (!picked.ok) return picked
    const { backend } = picked
    const held = spec.name ? names.own(spec.name) : undefined
    let tree: HeldName | undefined
    let tabId: string | null = null
    let launchError: string | undefined
    try {
      const gitWorkspace = d
        .sidebar()
        .some((w) => w.workspace.path === place.parentWorkspace && w.workspace.isGit)
      const worktree =
        gitWorkspace && spec.worktree
          ? (tree = await names.worktree(place.parentWorkspace, spec.worktree)).name
          : undefined
      tabId = await d
        .launchForTheOwner(
          {
            kind: backend,
            cwd: place.cwd,
            name: held?.name,
            worktree,
            anyFreeWorktreeName: !!tree,
            model: spec.model,
            permission,
            // ADR-0026
            trustFolder: !worktree && place.isPinned,
            firstPrompt: spec.task,
            startedFor: spec.startedFor
          },
          stillWanted
        )
        .catch((error) => {
          launchError = errorText(error)
          return null
        })
    } catch (error) {
      launchError = errorText(error)
    } finally {
      if (held) names.launched(held, tabId)
      if (tree) names.launched(tree, tabId)
    }
    if (launchError === START_CALLED_OFF) return { ok: false, why: launchError, calledOff: true }
    if (!tabId) return { ok: false, why: launchError ?? 'Koloft could not start the session.' }
    return { ok: true, sessionRef: tabId, title: held?.name ?? BACKEND_LABEL[backend] }
  }

  return {
    verb,
    turnEnded,
    turnStopped,
    owesItsReply: (tabId) => repliesOwed.owesItsReply(tabId),
    aMessageIsOnItsWay: (tabId) =>
      onItsWay.has(tabId) || [...askersOfAClose].some((asker) => asker.tabId === tabId),
    waitsOnAnother,
    waitsOnOneItDidNotStart,
    turnIsItsStarters,
    openStarterOf: (tabId) => openStarterOf(tabId)?.sessionId,
    tabOfTheStarterItsReplyWentTo: (tabId) => replyHandedToItsStarter.get(tabId),
    ownerTookOver: (tabId) => starterTurns.ownerTookOver(tabId),
    messaged: tookAMessage,
    sentItself,
    startHelper,
    tabMoved,
    stopWaiting,
    tabClosed: (tabId) => {
      onItsWay.delete(tabId)
      askCodes.forget(tabId)
      repliesOwed.forget(tabId)
      starterTurns.forget(tabId)
      messagedBy.delete(tabId)
      replyHandedToItsStarter.delete(tabId)
      reportsToStarters.forget(tabId)
    },
    endedUnexpectedly,
    tellFromKoloft,
    handedOverAgain,
    mayNotHaveArrived,
    startFromInbox
  }
}

export interface WorkspaceVerbDeps {
  sidebar(): WorkspaceRows[]
}

export interface SessionCommandsDeps {
  session: AgentVerb
  workspace: WorkspaceVerbDeps
  instructions: InstructionsVerbDeps
  inbox: InboxVerbDeps
}

export function registerSessionCommands(commands: Commands, d: SessionCommandsDeps): void {
  commands.register({
    help: helpVerb,
    session: d.session,
    workspace: workspaceVerb(d.workspace),
    instructions: instructionsVerb(d.instructions),
    inbox: inboxVerb(d.inbox)
  })
}

export function workspaceVerb(d: WorkspaceVerbDeps): AgentVerb {
  return (args) => {
    if (args.length !== 1 || args[0] !== 'list')
      return refused('koloft workspace: use list, like: koloft workspace list', EXIT_USAGE)
    const lines = d
      .sidebar()
      .map(({ workspace, rows }) =>
        [
          scopeName(workspace.path),
          workspaceLabel(workspace.path),
          `${rows.filter((r) => r.running).length} open`,
          ...(workspace.missing ? ['folder missing'] : [])
        ].join(' · ')
      )
    return answered(lines.join('\n') || "Koloft's sidebar has no workspaces.")
  }
}
