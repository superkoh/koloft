import fs from 'fs'
import os from 'os'
import path from 'path'
import type {
  AccountMeta,
  BackendAvailability,
  BackendSessionInfo,
  CreateTabOptions,
  CreateTabResult,
  DiscoveredFolder,
  HostId,
  ResumePlan,
  SessionResumeRequest,
  SessionResumeResult,
  SessionRow,
  OwnPick
} from '@shared/types'
import { signInFirstNotice } from '@shared/sessionBackend'
import type { SessionEvent } from '@shared/sessionEvent'
import type { BoxWords } from './askBox'
import {
  barePath,
  formatRemoteKey,
  hostOf,
  isAbsoluteOnHost,
  isRemoteKey,
  parseRemoteKey
} from '@shared/remoteKey'
import { hasUsableAccount } from '@shared/accountUsage'
import { ownPickOf } from '@shared/sessionPicks'
import type { Turn, TurnInOrder } from '@shared/turns'
import { isValidWorktreeName, SESSION_WORKTREES_FOLDER } from '@shared/worktreeName'
import type {
  HandOverLaunch,
  MessageToSend,
  ModeClass,
  QuotedOwnerWords,
  SendOutcome,
  SessionBackend,
  SessionMessages,
  TabExit,
  TabTakenBack,
  WorktreeExitWatch
} from '@core/agent/sessionBackends'
import { A_SESSION_LEAVES_THE_MACHINE_WITHIN_MS } from '@core/agent/leavesTheMachine'
import { machineOfItsTab, machinesWithItsTabs } from '@agents/kit/main/tabMachines'
import { couldNotStopThere } from '@agents/kit/main/stopFailedThere'
import { startsWithACommand, withHandover } from '@core/handOver'
import { claudeWorktreeExitWatch } from './claudeWorktreeExitWatch'
import {
  claudeMessages,
  messageSocketOf,
  type ClaudeMessageDeps,
  type MessageSocketDeps,
  type WriteLine
} from './messageSocket'
import { MESSAGE_SOCKET_SHOWS_WITHIN_MS } from './crossSessionMessage'
import {
  MessagesThatWaited,
  unreadHere,
  unreadOnMachine,
  type MessagesThatWaitedDeps
} from './unreadMessages'
import { NeverReadMessages } from './neverReadMessages'
import {
  A_FOLDER_BEING_PREPARED,
  A_NAME_WITH_A_RECOVERY_RECORD,
  KEEPS_NO_WORKTREE_RECORDS
} from '@core/agent/worktreeRecords'
import { projectInfoFor } from '../../../main/projectInfo'
import { realThroughItsParent } from '../../../main/treeRemovals'
import {
  A_PASS_WITH_NO_ROWS,
  type RowsPass,
  type RowsPassStart,
  type WhereNow
} from '@core/agent/sessionRows'
import type { TranscriptPlaces } from '@core/transcriptPlaces'
import type { PtyManager } from '../../../main/ptyManager'
import type { SessionTracker } from './sessionTracker'
import type { ClaudeSessionStore } from './claudeSessionStore'
import type { Hosts } from '../../../main/host/hosts'
import type { Host, RemoteTab } from '../../../main/host/host'
import type { Machine } from '../../../main/host/machine'
import type { KoloftMachines } from '../../../main/agentServices'
import { AGENT_DROP_NAME } from '../../../main/agentRequests'
import { hookMirrorWatches } from '../../../main/remote/hookMirrorWatches'
import { sizesOfTheFilesIn } from '../../../main/remote/mirrorSizes'
import { errorText } from '@core/errorText'
import { sleep } from '@core/sleep'
import { within } from '@core/within'
import { sessionIdOfTmux, tmuxSessionName } from '../../../main/remote/launch'
import { attachedToAnAgentThatKeptRunning, markAttached } from '../../../main/tabIds'
import { dq, mirrorHookDir, REMOTE_HOOK_DIR, tabPackageDir } from '../../../main/remote/paths'
import { PLAYWRIGHT_OUTPUT_IN_HOME } from '../../../main/remote/playwrightCli'
import {
  claudeRecordsFolder,
  END_TMUX_OF_A_SESSION_WITH_NO_TRANSCRIPT_SH,
  mirrorProjectsRoot
} from './claudeMirror'
import { CLAUDE_HOOK_FILE, CLAUDE_STATUS_LINE_FILE } from './claudeMachinePackage'
import type { MirrorFolder } from '@core/agent/mirrorFolders'
import {
  hookSettings,
  FROM_SESSION_FIELD,
  KOLOFT_ALLOW_RULE,
  allowEveryToolOf,
  readAnythingIn,
  HANDOVER_CHARS_A_HOOK_PASSES_WHOLE,
  removeConductorMarker,
  SENT_TO_A_SESSION_EVENT,
  TURN_STOPPED_EVENT,
  START_IN_STATUS_LOG,
  TMUX_NAME_AFTER_THE_START,
  TO_SESSION_FIELD
} from './claudeHooks'
import { SHELL_WROTE_EVENT } from '@agents/kit/main/hookScriptParts'
import {
  LEVEL_CHANGED_EVENT,
  quotedPrompt,
  STATUS_LOG_SUFFIX,
  statusLogOf
} from '../../../main/hookFiles'
import type { RestsWhen } from '../../../main/terminals/wire'
import type { StatusLineSetting } from '../../../main/statuslineParts'
import { listAccounts } from '../../../main/accounts'
import { SESSION_ID_RE } from './claudeArgs'
import { isAJobThatMayEditFiles } from './jobMoves'
import {
  claudeTrustsFolderHere,
  claudeTrustsFolderOnMachine,
  launchClaudeHere,
  launchClaudeOnMachine,
  type ClaudeHereDeps,
  type ClaudeLaunch,
  type ClaudeOnMachineDeps,
  type MachineTab
} from './claudeLaunch'
import { publicClaudeSession } from './publicClaudeSession'
import type { ClaudeSessionInfo } from './claudeSessionInfo'
import type { ClaudeForATab, ClaudeProgram } from './claudeProgram'
import {
  heldByOneClaudeOnMachineSince,
  heldByOneClaudeSince,
  onceOneClaudeHoldsIt,
  OLD_CLAUDE_GOES_WITHIN_MS,
  backgroundJobHolding,
  backgroundJobOnMachine,
  claudePeerNames,
  claudePidsHolding,
  claudeShowsAPanelInTab,
  heldOnMachineOutsideKoloft,
  LIVE_CLAUDES_WITH_THEIR_START_ON_A_MACHINE_SH,
  REGISTRY_ON_A_MACHINE_IS_READ_AGAIN_AFTER_MS,
  runningClaudePidBesides
} from './claudeSessionRegistry'
import { rootsWithClaude } from './claudeLiveness'
import { sharedProcessTable } from '../../../main/processTable'
import {
  findTranscript,
  parseReportedTasks,
  THE_SAME_CLAUDE_GOES_ON,
  PROJECTS_ROOT,
  sessionEventFromHook,
  transcriptTurns,
  transcriptTurnsInOrder
} from './sessionTracker'
import { readAppendedLines, type AppendCursor } from '../../../main/appendedLines'
import {
  continuedInOf,
  conversationMovedTo,
  makeDropDedupe,
  MOVED_CONVERSATION_SOURCE,
  ownsHookReport,
  replacesTheConversation,
  type HookReport
} from '../../../main/hookRouting'
import { registeredByTabRoot } from './claudeShim'
import { ClaudeAsks } from './claudeAsks'
import type {
  AnswerOutcome,
  AskEvents,
  AskReadings,
  AskServices,
  PendingAsk
} from '@core/agent/ask'
import type { ToolCall } from '@core/moment'
import { oncePerName, watchAndSweepJsonDrops, watchJsonDrops } from '../../../main/jsonDrops'
import { sshLinkBroke } from '../../../main/remote/ssh'
import { isAHalfMadeWorktree, makeOrRefillWorktree } from '../../../main/sessionWorktrees'
import { GIT_REF_RE } from '../../../main/gitSteps'
import {
  dirExistsSync,
  dirProbeOn,
  gitProbes,
  ConnectionIsFull,
  MachineOutOfReach,
  noAnswerFrom,
  occupantName,
  planResume,
  rebuildRefused,
  rebuildsTheWorktree,
  resumeFailed,
  ResumeRefused,
  THE_SESSION_FOLDER_IS_MISSING,
  worktreeFolderAround,
  worktreeHomeRoot,
  type ResumeProbes
} from '../../../main/resumePlan'
import type { GitOut } from '@core/worktree'
import { STOP_DEADLINE_MS, STOP_TOOL_SHELL, stopToolShellHere, whyNotStopped } from './stopShell'
import { BackgroundCopies } from './backgroundCopies'
import { COULD_NOT_STOP_IT, stopJobHere, stopJobOnMachine } from './backgroundJobs'
import { COMMAND_ALREADY_ENDED, NOT_IN_THE_BACKGROUND } from '@shared/backgroundItem'
import {
  holdingTheFolder,
  preparedKeyOf,
  whenNobodyPrepares,
  type WorktreesBeingPrepared
} from '../../../main/worktreesBeingPrepared'

type ClaudeTabSpec = ClaudeLaunch & {
  tabId?: string
  cols?: number
  rows?: number
  movedFrom?: string
}

export interface ClaudeBackendDeps {
  pty: PtyManager
  tracker: SessionTracker
  hosts: Hosts<Host & Machine>
  program: ClaudeProgram
  launchHere: ClaudeHereDeps
  launchOnMachine: ClaudeOnMachineDeps
  store(): ClaudeSessionStore | null
  remoteTargets(): { host: string; paths: string[] }[]
  sessionRebound(prevId: string, nextId: string, source: string): void
  sessionTheTabHeld(tabId: string, when: number): string | undefined
  machines: Pick<
    KoloftMachines,
    | 'connected'
    | 'alive'
    | 'pokeNow'
    | 'hooksPulledFromNowOn'
    | 'newInTheMirrorSince'
    | 'sizeInTheMirrorBeforeThisRun'
    | 'mirrorPulledThisRun'
  >
  userData(): string
  setupLine(): string | undefined
  hookSettings(
    tabId: string,
    allowKoloft: boolean,
    conductor: boolean,
    playwrightServers: string[],
    claude?: ClaudeForATab
  ): string | undefined
  playwrightMcp(cwd: string): Promise<string[]>
  resumeProbes: ResumeProbes
  worktreesBeingPrepared: WorktreesBeingPrepared
  events(tabId: string, event: SessionEvent): void
  messaged(tabId: string, fromSessionId: string): void
  sentItself(toTabId: string, fromSessionId: string): void
  error(message: string): void
  tellFromKoloft(tabId: string, text: string): Promise<boolean>
  isKoloftsOwnSession(sessionId: string): boolean
  liveRegistryOn(host: string): Promise<string>
  messages: Omit<MessageSocketDeps, 'tracker'> &
    Pick<ClaudeMessageDeps, 'noteKoloftSent'> &
    Pick<MessagesThatWaitedDeps, 'handedOverAgain' | 'mayNotHaveArrived'>
  workspaceInstructions?(workspace: string): Promise<string[]>
  keptPickOf(sessionId: string | undefined): OwnPick | undefined
  showsDialogsClosing(tabId: string): boolean
  screenLines(tabId: string): Promise<string[] | undefined>
  notice(text: string): void
  rowsChanged(): void
}

// CC§17
const COMMANDS_THAT_BEGIN_NO_TURN: ReadonlySet<string> = new Set(
  (
    'add-dir agents btw bug clear color compact config context copy cost diff effort exit export ' +
    'fast feedback help hooks ide login logout mcp memory model permissions plugin ' +
    'privacy-settings quit release-notes rename resume rewind skills stats status tasks theme ' +
    'upgrade usage'
  ).split(' ')
)
// PLATFORM§28
const MIRROR_STATUS_LOG_POLL_MS = 2000
export const A_TURN_A_COMMAND_BEGAN_SHOWS_HERE_WITHIN_MS = 10_000
const A_FIRST_PROMPT_BEGINS_A_TURN_WITHIN_MS = 30_000
const A_CHARACTER_OF_IT_IS_TYPED_WITHIN_MS = 2
// PLATFORM§28
const LOCAL_STATUS_LOG_POLL_MS = 1000
// CC§1
const SESSION_END_SETTLE_MS = 800
// CC§1
const EVICTING_END_REASONS = new Set(['prompt_input_exit', 'logout'])
const REMOTE_EXIT_SLACK_MS = 30_000
const QUIT_WAITS_FOR_THE_MACHINES_MS = 5000
const A_MACHINE_LISTS_ITS_CLAUDES_WITHIN_MS = 5000
const LIVENESS_SWEEP_MS = 2500
const MISSED_SWEEPS_BEFORE_UNTRACK = 2
const A_STARTING_SESSION = 'a starting Claude Code session'

type StatusLine = HookReport & {
  at?: number
  [TMUX_NAME_AFTER_THE_START]?: string
  tabId?: string
  transcriptPath?: string
  cwd?: string
  tmux?: string
  crons?: unknown
  bgl?: string
  promptId?: string
  fromBeforeThisRun?: boolean
}
type PartOfAStatusLine = 'all' | 'itsState' | 'itsEvent'

const endsATurn = (line: StatusLine): boolean =>
  line.event === 'stop' || line.event === 'stop-failed'

const startsAConversation = (line: StatusLine): boolean =>
  line.event === 'start' && line.source !== 'compact'

// CC§2
function whereItsTurnsStand(linesOfItsSession: StatusLine[]): {
  openTurnFrom: number
  stoppedSince?: StatusLine
} {
  let openTurnFrom = -1
  let stoppedSince: StatusLine | undefined
  linesOfItsSession.forEach((line, i) => {
    if (line.event === 'prompt') {
      openTurnFrom = i
      stoppedSince = undefined
    } else if (line.event === TURN_STOPPED_EVENT) stoppedSince = line
    else if (endsATurn(line)) openTurnFrom = -1
  })
  return { openTurnFrom, stoppedSince }
}

// CC§5
function movesItsTabHasNotMade(
  lines: StatusLine[],
  held: string | undefined,
  fromBeforeThisRun: ReadonlySet<StatusLine>
): ReadonlySet<StatusLine> {
  const starts = lines.filter(startsAConversation)
  const heldSince = starts.findLastIndex(
    (start) => start.sessionId === held && fromBeforeThisRun.has(start)
  )
  const madeSince =
    heldSince >= 0 ? heldSince : starts.findLastIndex((start) => start.sessionId === held)
  if (madeSince >= 0) return new Set(starts.slice(madeSince + 1))
  if (held && lines.at(-1)?.sessionId === held) return new Set()
  const last = starts.at(-1)
  return new Set(starts.filter((start) => start === last || !fromBeforeThisRun.has(start)))
}

const LAST_MOVE_OR_TURN_IN_A_STATUS_LOG_SH = `grep -v '"event":"${LEVEL_CHANGED_EVENT}"' "${REMOTE_HOOK_DIR}/$1${STATUS_LOG_SUFFIX}" | tail -n 1`

// CC§8
function theLastListOfItsClaude(
  lines: StatusLine[],
  sessionId: string | undefined,
  everyIdOf: (sessionId: string) => string[]
): { list?: StatusLine; leftSince: string[] } {
  const leftSince: string[] = []
  let conversation = sessionId ? [sessionId] : []
  for (const [i, line] of [...lines.entries()].reverse()) {
    if (line.sessionId && !conversation.includes(line.sessionId)) {
      if (leftSince.length && endsATurn(line)) break
      continue
    }
    if (endsATurn(line) && line.bgl !== undefined) return { list: line, leftSince }
    if (!startsAConversation(line)) continue
    const left = lines.slice(0, i).findLast(startsAConversation)
    if (!left?.sessionId || !THE_SAME_CLAUDE_GOES_ON.has(line.source ?? '')) break
    conversation = everyIdOf(left.sessionId)
    leftSince.push(...conversation)
  }
  return { leftSince }
}

function theTurnOpenAtTheQuitThatEnded(
  linesOfItsSession: StatusLine[],
  fromBeforeThisRun: ReadonlySet<StatusLine>
): { itsPromptAndStop: [StatusLine, StatusLine]; turnsAfterIt: number } | undefined {
  const { openTurnFrom } = whereItsTurnsStand(
    linesOfItsSession.filter((line) => fromBeforeThisRun.has(line))
  )
  if (openTurnFrom < 0) return undefined
  const endAt = linesOfItsSession.findIndex(
    (line, i) => i > openTurnFrom && (line.event === 'prompt' || endsATurn(line))
  )
  const end = linesOfItsSession[endAt]
  if (!end || end.event === 'prompt') return undefined
  return {
    itsPromptAndStop: [linesOfItsSession[openTurnFrom], end],
    turnsAfterIt: linesOfItsSession.slice(endAt).filter((line) => line.event === 'prompt').length
  }
}

function startTakenFromTheStatusLog(note: unknown): boolean {
  const n = note as { event?: string; [START_IN_STATUS_LOG]?: unknown } | null
  return n?.event === 'start' && n[START_IN_STATUS_LOG] === true
}
export async function rebuildWorktree(
  spec: {
    worktreePath: string
    branch: string
    baseRef: string
  },
  machine: Pick<Machine, 'sh'> | undefined
): Promise<void> {
  const root = worktreeHomeRoot(spec.worktreePath)
  if (!root || !GIT_REF_RE.test(spec.branch) || !GIT_REF_RE.test(spec.baseRef))
    throw new ResumeRefused('rebuild-failed')
  await makeOrRefillWorktree(
    root,
    spec.worktreePath,
    { branch: spec.branch, base: spec.baseRef, rebuild: true },
    machine
  ).catch((error) => {
    throw rebuildRefused(error)
  })
}

interface RemoteExitDrop {
  name: string
  raw: { event?: string; reason?: string; sessionId?: string }
}

function remoteExitIn(name: string, obj: unknown, sid: string): RemoteExitDrop | undefined {
  const raw = obj as RemoteExitDrop['raw'] | null
  return raw?.event === 'end' && raw.sessionId === sid ? { name, raw } : undefined
}

async function remoteExitOnDisk(
  mirrorDir: string,
  sid: string,
  since: number
): Promise<RemoteExitDrop | undefined> {
  let names: string[] = []
  try {
    names = await fs.promises.readdir(mirrorDir)
  } catch {
    return undefined
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const full = path.join(mirrorDir, name)
    try {
      if ((await fs.promises.stat(full)).mtimeMs < since) continue
      const text = await fs.promises.readFile(full, 'utf8')
      const hit = text.includes(sid) ? remoteExitIn(name, JSON.parse(text), sid) : undefined
      if (hit) return hit
    } catch {}
  }
  return undefined
}

interface LaunchedIn {
  cwd: string
  worktree?: string
}

interface ClaudeTabFacts {
  shimRegistration?: string
  sessionId?: string
  transcript?: string
  cwd?: string
  workspace?: string
  account?: Pick<AccountMeta, 'name' | 'kind'>
  ownPick?: OwnPick
  pickedSkipFlag: boolean
  launchedBypassing: boolean
  mayMoveFiles?: boolean
  launchedIn?: LaunchedIn
}

const EVENT_OF_A_STATUS_LINE = '^\\{"tabId":"[^"]*","event":'
const WAITS_FOR_THE_NEXT_PROMPT = '"message":"[^"]*waiting for your input'

// ADR-0062 CC§8
const restsWhen = (statusLog: string): RestsWhen => ({
  log: statusLog,
  saysItsState: `${EVENT_OF_A_STATUS_LINE}(?:"(?:start|prompt|stop|stop-failed|ask|compacting|compacted)"|"notify"(?!.*${WAITS_FOR_THE_NEXT_PROMPT}))`,
  isAtRest: `${EVENT_OF_A_STATUS_LINE}"(?:start|stop|stop-failed)"(?!.*"bgl":"[^"])(?!.*"crons":\\[[^\\]])`
})

export class ClaudeBackend implements SessionBackend {
  readonly id = 'claude'
  readonly worktreeRecords = KEEPS_NO_WORKTREE_RECORDS
  private hookRegDir = ''
  private readsAgainWhatAskedBefore = false
  private makesMovesNobodySaw = false
  private openedWithoutAsking = new Map<
    string,
    { tab: MachineTab; held: string; agentStartedUnder: string }
  >()
  private statusLogCursors = new Map<string, AppendCursor>()
  private statusLogDraining = new Map<string, Promise<void>>()
  private statusLogsHeld = new Map<
    string,
    { upTo: number; beforeThisRun: number; reports: StatusLine[]; readBeforeThisRun: number }
  >()
  private lastLineOfStatusLogs = new Map<string, StatusLine>()
  private lastLineNamingItsTmux = new Map<string, StatusLine>()
  private statusLogCaughtUpFor = new Map<string, string>()
  private statusLogSizeWhenItsTabAttached = new Map<string, number>()
  private statusLogSizeWhenKoloftLeft = new Map<string, number>()
  private shimRegistrationOf = new Map<string, string>()
  private mirrorsAwaitingTheirFirstPull = new Set<string>()
  private watchedHookMirrors = hookMirrorWatches(
    () => this.d.userData(),
    () => this.d.remoteTargets(),
    (dir, host) => this.watchHookRegistrations(dir, host)
  )
  private drainMirroredStatusLogs = new Map<string, () => Promise<unknown>>()
  private remoteExitWaits = new Set<{ sid: string; settle: (hit: RemoteExitDrop) => void }>()
  private planning?: string
  private leavingTab?: string
  private pickedSkipFlag = new Set<string>()
  private launchedBypassing = new Set<string>()
  private tabsWhoseHookMayAnswerAMove = new Set<string>()
  private beingResumed = new Set<string>()
  private takesMessagesOfAnyClass = new Set<string>()
  private launchedIn = new Map<string, LaunchedIn>()
  private startingIn = new Set<{ folder: string; resumes?: string; tabId?: string }>()
  private closedClaudes = new Map<string, { pids: Set<number>; until: number }>()
  private heldBeforeStartup = new Map<string, string>()
  private commandsNotTakenYet = new Map<string, string>()
  private readonly firstPromptsBeingTypedThere = new Map<string, number>()
  private readonly launchedInWorkspace = new Map<string, string>()
  private messages?: SessionMessages
  private readonly waited: MessagesThatWaited
  private readonly neverRead: NeverReadMessages

  private asks: ClaudeAsks
  private readonly boundThisRun = new Set<string>()
  private readonly jobJoinedBy = new Map<string, string>()
  private readonly agentRunsSinceTab = new Map<string, string>()
  private readonly tmuxRenameUnderWay = new Map<string, Promise<void>>()
  readonly copies = new BackgroundCopies({
    parentsFile: () => path.join(this.d.userData(), 'background-copies.json'),
    sessionInTab: (tabId, when) => this.d.sessionTheTabHeld(tabId, when),
    mayShow: (sessionId, parentId) =>
      [sessionId, parentId].some(
        (id) => this.boundThisRun.has(id) || !!this.d.store()?.isMember(id)
      ),
    joined: (jobId) => [...this.jobJoinedBy.values()].includes(jobId),
    adopt: (sessionIds) => this.adopt(sessionIds),
    tabOf: (sessionId) => this.aliveTabFor(sessionId),
    titleOf: (sessionId) => this.d.store()?.findRow(sessionId)?.title,
    tell: (tabId, event) => this.emit(tabId, event),
    worksIn: (tabId) => this.d.tracker.setStatus(tabId, 'working'),
    restsIn: (tabId, as) => {
      if (this.d.tracker.infoOf(tabId)?.status === 'working') this.d.tracker.setStatus(tabId, as)
    },
    startedOver: (tabId, sessionId) => {
      this.handleHookRegistration({
        tabId,
        event: 'start',
        source: MOVED_CONVERSATION_SOURCE,
        sessionId
      })
      this.renameMachineTmuxAfterMove(tabId, sessionId)
    },
    changed: () => this.d.rowsChanged()
  })

  constructor(private d: ClaudeBackendDeps) {
    this.neverRead = new NeverReadMessages({
      file: () => path.join(d.userData(), 'claude-sends.json'),
      openTabOf: (sessionId) => this.aliveTabFor(sessionId),
      canBeTold: (sessionId) =>
        !!d.store()?.isMember(sessionId) && !d.isKoloftsOwnSession(sessionId),
      tellFromKoloft: (tabId, text) => d.tellFromKoloft(tabId, text),
      tellOwner: (text) => d.error(text)
    })
    this.waited = new MessagesThatWaited({
      sessionIdOf: (tabId) => this.sessionIdOf(tabId),
      wouldHold: (tabId, mode) =>
        !this.takesMessagesOfAnyClass.has(tabId) && mode !== this.permissionClass(tabId),
      socketOf: (tabId) => this.messageSocketOf(tabId, MESSAGE_SOCKET_SHOWS_WITHIN_MS),
      heldByOneClaudeSince: (tabId, sessionId) => {
        const host = d.tracker.remoteOf(tabId)?.host
        return onceOneClaudeHoldsIt(MESSAGE_SOCKET_SHOWS_WITHIN_MS, async () =>
          host
            ? heldByOneClaudeOnMachineSince(await d.liveRegistryOn(host), sessionId)
            : heldByOneClaudeSince(sessionId)
        )
      },
      unread: (tabId, sessionId, since) => {
        const host = d.tracker.remoteOf(tabId)?.host
        return host
          ? unreadOnMachine(d.hosts.machine(host), sessionId, since)
          : unreadHere(sessionId, since)
      },
      noteKoloftSent: (tabId, note) => d.messages.noteKoloftSent(tabId, note),
      koloftReached: (tabId) => d.pty.koloftReached(tabId),
      handedOverAgain: (tabId, message) => d.messages.handedOverAgain(tabId, message),
      mayNotHaveArrived: (tabId, message, why) => d.messages.mayNotHaveArrived(tabId, message, why),
      neverRead: async (tabId, sessionId, unread) => {
        const sent = unread.map((m) => ({
          ...m,
          fromSocket: this.onItsMachine(tabId, m.fromSocket)
        }))
        const receiver = this.titleOf(tabId) ?? 'a session'
        this.neverRead.found((await this.peerNames()(sessionId)) ?? receiver, sent)
      },
      couldNotLook: (tabId, why) =>
        d.error(
          `Koloft could not look for messages ${this.titleOf(tabId) ?? 'a session'} had not read when it stopped: ${why}`
        )
    })
    this.asks = new ClaudeAsks({
      regDir: () => this.hookRegDir,
      permissionClass: (tabId) => this.permissionClass(tabId),
      showsDialogsClosing: (tabId) => d.showsDialogsClosing(tabId),
      onThisMac: (tabId) => !d.tracker.remoteOf(tabId),
      onScreenNoSoonerThan: (tabId) => {
        const host = d.tracker.remoteOf(tabId)?.host
        return host ? d.machines.newInTheMirrorSince(host) : Date.now()
      },
      asksInTheBrowser: (tabId, question) => {
        if (!this.readsAgainWhatAskedBefore) d.tracker.asksInTheBrowser(tabId, question)
      },
      waitsForApproval: (tabId) => d.events(tabId, { type: 'notify', need: 'approval' }),
      screen: (tabId) => d.screenLines(tabId),
      hearsAllAskedSoFar: (tabId) => this.hearsAllAskedSoFar(tabId),
      couldNotBringTheDraftBack: (tabId) =>
        d.notice(
          `Your unsent message is put aside. Ctrl+S in the empty message box brings it back: ${this.titleOf(tabId) ?? 'a session'}`
        )
    })
  }

  private emit(tabId: string, event: SessionEvent): void {
    this.asks.heard(tabId, event)
    this.d.events(tabId, event)
    if (event.type === 'asked') this.asks.onAsk(tabId, event.ask)
  }

  tabWaitsNoMore(tabId: string): void {
    this.asks.tabWaitsNoMore(tabId)
  }

  askNow(tabId: string): PendingAsk | undefined {
    return this.asks.askNow(tabId)
  }

  askShown(tabId: string): PendingAsk | undefined {
    return this.asks.askShown(tabId)
  }

  pendingAsk(tabId: string, s: AskReadings): Promise<PendingAsk | undefined> {
    return this.asks.pendingAsk(tabId, s)
  }

  answer(tabId: string, askId: string, reply: string, s: AskServices): Promise<AnswerOutcome> {
    return this.asks.answer(tabId, askId, reply, s)
  }

  takesAReplyNow(tabId: string, s: AskServices): boolean {
    return this.asks.takesAReplyNow(tabId, s)
  }

  closeItsQuestionsForAMessage(tabId: string, s: AskServices, from: ModeClass): Promise<boolean> {
    return this.asks.closeItsQuestionsForAMessage(tabId, s, from)
  }

  waitsOnAnAnswerItsHookHolds(tabId: string): boolean {
    return this.asks.waitsOnAnAnswerItsHookHolds(tabId)
  }

  askGone(tabId: string, closed: boolean): void {
    this.asks.askGone(tabId, closed)
  }

  boxShows(tabId: string, words: BoxWords | undefined): void {
    this.asks.boxShows(tabId, words)
  }

  asksChanged(tabId: string): void {
    this.asks.asksChanged(tabId)
  }

  toolRan(tabId: string, call: ToolCall): boolean {
    return this.asks.toolRan(tabId, call)
  }

  forgetAsks(tabId: string): void {
    this.asks.forgetAsks(tabId)
  }

  answersMayComeFromElsewhere(tabId: string, on: boolean): void {
    this.asks.answersMayComeFromElsewhere(tabId, on)
  }

  askWentUnanswered(): boolean {
    return this.asks.askWentUnanswered()
  }

  listenToAsks(events: AskEvents): () => void {
    return this.asks.listenToAsks(events)
  }

  private messagesNow(): SessionMessages {
    return (this.messages ??= claudeMessages({
      sendPeerLine: async (tabId, line, ms) => {
        await this.waited.goFirst(tabId)
        const write = await this.messageSocketOf(tabId, ms)
        if (this.firstPromptsBeingTypedThere.has(tabId))
          await this.itsFirstPromptGoesFirst(tabId, ms)
        await write(line)
      },
      noteKoloftSent: (tabId, note) => this.d.messages.noteKoloftSent(tabId, note)
    }))
  }

  private itsFirstPromptIsIn(tabId: string): void {
    if (this.firstPromptsBeingTypedThere.delete(tabId)) this.d.pty.wakeReady(tabId)
  }

  private expectsItsFirstPromptSoon(tabId: string): void {
    const atMostMs = this.firstPromptsBeingTypedThere.get(tabId)
    if (atMostMs) setTimeout(() => this.itsFirstPromptIsIn(tabId), atMostMs)
  }

  // ADR-0071
  private async itsFirstPromptGoesFirst(tabId: string, ms: number): Promise<void> {
    await this.d.pty.whenReady(tabId, () => !this.firstPromptsBeingTypedThere.has(tabId), ms)
  }

  private messageSocketOf(tabId: string, ms: number): Promise<WriteLine> {
    return messageSocketOf({ ...this.d.messages, tracker: this.d.tracker }, tabId, ms)
  }

  send(tabId: string, m: MessageToSend): Promise<SendOutcome> {
    return this.messagesNow().send(tabId, m)
  }

  // CC§17
  sendItsTaskAgainUnlessATurnBegan(tabId: string): void {
    this.itsFirstPromptIsIn(tabId)
    if (!this.commandsNotTakenYet.has(tabId)) return
    setTimeout(() => {
      const task = this.commandsNotTakenYet.get(tabId)
      if (task === undefined) return
      this.commandsNotTakenYet.delete(tabId)
      this.send(tabId, {
        text: task,
        senderPermission: this.permissionClass(tabId),
        koloftWroteTheOpening: false,
        handedOverAs: `first-task-${tabId}`
      }).catch((error: unknown) => this.d.error(errorText(error)))
    }, A_TURN_A_COMMAND_BEGAN_SHOWS_HERE_WITHIN_MS)
  }

  mightNotTakeAMessageNow(
    tabId: string,
    turnHasEnded: (tabId: string) => Promise<boolean>
  ): Promise<boolean> {
    return this.waited.isHandingOver(tabId) || this.firstPromptsBeingTypedThere.has(tabId)
      ? Promise.resolve(true)
      : this.messagesNow().mightNotTakeAMessageNow(tabId, turnHasEnded)
  }

  // CC§17
  handOverLaunch(handOver: string, task: string): HandOverLaunch {
    return startsWithACommand(task, COMMANDS_THAT_BEGIN_NO_TURN) &&
      handOver.length <= HANDOVER_CHARS_A_HOOK_PASSES_WHOLE
      ? { firstPrompt: task, besideFirstPrompt: handOver }
      : { firstPrompt: withHandover(handOver, task) }
  }

  availability(): Promise<BackendAvailability> {
    return this.d.program.availability()
  }

  forgetAvailability(): void {
    this.d.program.forgetAvailability()
  }

  hasSessions(): boolean {
    return this.d.tracker.list().length > 0 || this.members().size > 0
  }

  list(): BackendSessionInfo[] {
    return this.d.tracker
      .list()
      .map((s) =>
        publicClaudeSession(
          this.inBackground(s) ? { ...s, runsOnWithoutKoloft: true, runsOnWithNoTab: true } : s
        )
      )
  }

  private inBackground(s: ClaudeSessionInfo): boolean {
    return !!s.sessionId && !!this.copies.running(s.sessionId)
  }

  runningBindings(): Map<string, string> {
    return new Map(
      this.d.tracker
        .list()
        .flatMap((s) => (s.alive && s.sessionId ? [[s.sessionId, s.tabId] as const] : []))
    )
  }

  async historyRows(workspacePath: string): Promise<SessionRow[]> {
    return this.d.store()?.historyRows(workspacePath) ?? []
  }

  async rowsReady(): Promise<void> {
    await this.d.store()?.rowsReady()
  }

  rowsPass(start: RowsPassStart): RowsPass {
    return this.d.store()?.rowsPass(start) ?? A_PASS_WITH_NO_ROWS
  }

  members(): ReadonlySet<string> {
    return this.d.store()?.members() ?? new Set()
  }

  async usedFolders(): Promise<DiscoveredFolder[]> {
    return (await this.d.store()?.usedFolders()) ?? []
  }

  whereNow(): WhereNow {
    const where = this.d.store()?.whereNow()
    return (row) => ({ ...where?.(row), ...this.copies.rowOf(row.id) })
  }

  liveKey(): string {
    return `${this.d.store()?.liveKey() ?? ''}${this.copies.key()}`
  }

  worktreeExitWatch(tabId: string, hostOfTab: () => HostId): WorktreeExitWatch {
    return claudeWorktreeExitWatch(tabId, hostOfTab, {
      pidOf: (id) => this.d.pty.pidOf(id),
      infoOf: (id) => this.d.tracker.infoOf(id),
      anotherSessionWorksIn: (dir, id) => this.anotherSessionWorksIn(dir, id),
      store: () => this.d.store()
    })
  }

  tabExited({ tabId, unexpected }: TabExit): void {
    this.onPtyExit(tabId, !!unexpected)
    this.d.tracker.setAlive(tabId, false)
    this.d.store()?.launchEnded(tabId)
    this.launchedInWorkspace.delete(tabId)
  }

  leftSomeRunningWithNoTab(): boolean {
    return false
  }

  quitWaitsForIt(): boolean {
    return this.liveRemoteTabsWithNoTranscriptHere().length > 0
  }

  async endBeforeQuit(): Promise<void> {
    const ends = this.liveRemoteTabsWithNoTranscriptHere().map(({ host, tmuxName, sessionId }) =>
      this.d.hosts
        .machine(host)
        .runScript(END_TMUX_OF_A_SESSION_WITH_NO_TRANSCRIPT_SH, [sessionId, tmuxName])
    )
    await within(
      Promise.allSettled(ends),
      QUIT_WAITS_FOR_THE_MACHINES_MS,
      'a machine did not answer before the quit'
    )
  }

  private liveRemoteTabsWithNoTranscriptHere(): (RemoteTab & { sessionId: string })[] {
    return this.d.tracker.list().flatMap(({ tabId, sessionId: bound, alive }) => {
      const remote = this.d.tracker.remoteOf(tabId)
      const sessionId = remote && sessionIdOfTmux(remote.tmuxName)
      if (!sessionId || !alive || !this.d.machines.connected(remote.host)) return []
      return this.d.tracker.transcriptExists(bound) ? [] : [{ ...remote, sessionId }]
    })
  }

  flushSync(): void {}

  async beforeWorkspaceRemoved(): Promise<void> {}

  showsPromptBeforeBind(): boolean {
    return false
  }

  // ADR-0071
  queueDrained(tabId: string): boolean {
    return !this.firstPromptsBeingTypedThere.has(tabId)
  }

  sessionGone(): boolean {
    return true
  }

  mirrorPulled(host: string): void {
    const mirror = mirrorHookDir(this.d.userData(), host)
    if (this.mirrorsAwaitingTheirFirstPull.delete(mirror))
      this.noteWhereTheStatusLogsStandAsATabAttaches(mirror)
    void this.drainMirroredStatusLogs.get(host)?.()
    for (const [tabId, { tab }] of this.openedWithoutAsking)
      if (tab.tracking.host === host) void this.joinsWhatItsTabFound(tabId).catch(() => undefined)
  }

  // ADR-0044
  private async joinsWhatItsTabFound(tabId: string): Promise<void> {
    const opened = this.openedWithoutAsking.get(tabId)
    if (!opened) return
    const { tab, held, agentStartedUnder } = opened
    const machine = this.d.hosts.machine(tab.tracking.host)
    const attachTo = await machine.tmux.sessionStartedUnder(agentStartedUnder)
    if (!this.openedWithoutAsking.delete(tabId)) return
    if (!attachTo || !this.d.pty.get(tabId)?.alive || this.sessionIdOf(tabId)) return
    markAttached(tabId, true)
    this.d.tracker.setRemoteTmuxName(tabId, tmuxSessionName(attachTo))
    await this.takesUp(tabId, { ...tab, attachTo }, held, agentStartedUnder)
  }

  private async hearsAllAskedSoFar(tabId: string): Promise<boolean> {
    const host = this.d.tracker.remoteOf(tabId)?.host
    if (!host) return true
    const pulled = await this.d.machines.hooksPulledFromNowOn(host)
    await this.drainMirroredStatusLogs.get(host)?.()
    return pulled
  }

  foldersToMirrorFrom(_host: string, landing: string): MirrorFolder[] {
    return [claudeRecordsFolder(landing)]
  }

  tmuxOfTab(tabId: string): string | undefined {
    return this.d.tracker.remoteOf(tabId)?.tmuxName
  }

  machineOfTab(tabId: string): string | undefined {
    return machineOfItsTab(this.d.pty, this.id, tabId)
  }

  machinesWithTabs(): string[] {
    return machinesWithItsTabs(this.d.pty, this.id)
  }

  sessionsRunningOnTheMachine(workspace: string): string[] {
    return this.d.store()?.sessionsRunningOnTheMachine(workspace) ?? []
  }

  endOnTheMachine(host: string, sessionId: string): Promise<boolean> {
    return this.endRemoteTmux(host, tmuxSessionName(sessionId))
  }

  goneFromTheMachine(host: string, sessionId: string): boolean {
    return !this.d.machines.alive(host).has(sessionId)
  }

  // ADR-0062
  async takeBack({ tabId, facts, logBytesWhenKoloftLeft }: TabTakenBack): Promise<void> {
    const { tracker, pty } = this.d
    const known = facts as ClaudeTabFacts
    if (known.shimRegistration) this.shimRegistrationOf.set(tabId, known.shimRegistration)
    if (known.pickedSkipFlag) this.pickedSkipFlag.add(tabId)
    if (known.launchedBypassing) this.launchedBypassing.add(tabId)
    if (known.mayMoveFiles) this.tabsWhoseHookMayAnswerAMove.add(tabId)
    if (known.workspace) this.launchedInWorkspace.set(tabId, known.workspace)
    if (known.account) tracker.setPickedAccount(tabId, known.account.name, known.account.kind)
    tracker.setOwnPick(tabId, known.ownPick ?? {})
    if (known.launchedIn) {
      this.launchedIn.set(tabId, known.launchedIn)
      this.d.store()?.launchStarted(tabId, known.launchedIn.cwd, known.launchedIn.worktree)
    }
    const cwd = known.cwd ?? pty.get(tabId)!.cwd
    tracker.track(tabId, cwd)
    tracker.itRanWithoutKoloft(tabId)
    if (known.sessionId) {
      const { transcript = '', sessionId, account } = known
      tracker.bindSession(tabId, transcript, sessionId, cwd, account?.name)
      this.d.store()?.onSessionBound(known.sessionId)
      this.emit(tabId, { type: 'bound', key: known.sessionId })
    }
    const statusLog = statusLogOf(this.hookRegDir, tabId)
    this.statusLogSizeWhenKoloftLeft.set(statusLog, logBytesWhenKoloftLeft)
    await this.drainStatusLog(statusLog)
    this.asks.takeBack(tabId)
  }

  noteFactsForTheNextKoloft(): void {
    for (const tab of this.d.pty.list())
      if (tab.kind === 'claude' && tab.outlivesKoloft)
        this.d.pty.noteAgentFacts(tab.id, this.factsOf(tab.id))
  }

  private factsOf(tabId: string): ClaudeTabFacts {
    const info = this.d.tracker.infoOf(tabId)
    return {
      sessionId: info?.sessionId || undefined,
      transcript: info?.jsonlPath ?? undefined,
      cwd: info?.treeRoot,
      shimRegistration: this.shimRegistrationOf.get(tabId),
      workspace: this.launchedInWorkspace.get(tabId),
      account: this.accountItPicked(tabId),
      ownPick: info?.ownPick,
      pickedSkipFlag: this.pickedSkipFlag.has(tabId),
      launchedBypassing: this.launchedBypassing.has(tabId),
      mayMoveFiles: this.tabsWhoseHookMayAnswerAMove.has(tabId),
      launchedIn: this.launchedIn.get(tabId)
    }
  }

  itsHookMayAnswerAMove(tabId: string): boolean {
    return this.tabsWhoseHookMayAnswerAMove.has(tabId)
  }

  hasTab(tabId: string): boolean {
    return (
      this.d.pty.get(tabId)?.kind === 'claude' ||
      this.d.tracker.list().some((s) => s.tabId === tabId)
    )
  }

  aliveTabFor(key: string): string | undefined {
    return this.d.tracker.aliveTabFor(key) ?? undefined
  }

  observe(tabId: string, event: SessionEvent): void {
    this.d.tracker.receive(tabId, event)
  }

  occupantOf(dir: string): string | null {
    if (isRemoteKey(dir)) return this.machineOccupantOf(dir)
    const target = path.resolve(dir)
    for (const s of this.d.tracker.list()) {
      if (!s.alive || s.remote || s.tabId === this.leavingTab) continue
      const places = [s.treeRoot, worktreeFolderAround(s.cwd)]
      if (places.some((p) => p && path.resolve(p) === target)) return occupantName(s)
      // CC§4
      const bound = s.sessionId ? this.d.store()?.findRow(s.sessionId)?.worktreeState : undefined
      if (bound && path.resolve(bound.worktreePath) === target) return occupantName(s)
    }
    const inBackground = this.copies.oneThatWorksIn(
      (cwd, host) => !host && path.resolve(worktreeFolderAround(cwd) ?? cwd) === target
    )
    if (inBackground) return inBackground
    return this.startingIn.size ? this.startingOccupantOf(realThroughItsParent(target)) : null
  }

  private startingOccupantOf(dir: string): string | null {
    for (const { folder, resumes } of this.startingIn)
      if (folder === dir && (!resumes || resumes !== this.planning)) return A_STARTING_SESSION
    return null
  }

  private anotherSessionWorksIn(dir: string, besidesTab: string): boolean {
    this.leavingTab = besidesTab
    try {
      return !!this.d.resumeProbes.occupantOf(dir)
    } finally {
      this.leavingTab = undefined
    }
  }

  private occupantBesides(sessionId: string, dir: string): string | null {
    this.planning = sessionId
    try {
      return this.d.resumeProbes.occupantOf(dir)
    } finally {
      this.planning = undefined
    }
  }

  private async inFolder<T extends CreateTabResult | SessionResumeResult>(
    at: string,
    start: () => Promise<T>,
    resumes?: string
  ): Promise<T> {
    const tree = worktreeFolderAround(barePath(at))
    if (!tree) return start()
    const folder = isRemoteKey(at)
      ? this.d.hosts.of(at).keyed(tree)
      : realThroughItsParent(path.resolve(tree))
    const place: { folder: string; resumes?: string; tabId?: string } = { folder, resumes }
    this.startingIn.add(place)
    let made: T | undefined
    try {
      return (made = await start())
    } finally {
      if (made?.ok && !this.sessionIdOf(made.id)) place.tabId = made.id
      else this.startingIn.delete(place)
    }
  }

  private noLongerStarting(tabId: string): void {
    for (const place of this.startingIn) if (place.tabId === tabId) this.startingIn.delete(place)
  }

  accountUsable(): boolean {
    return hasUsableAccount(listAccounts(), 'claude')
  }

  peerNames(): (key: string) => Promise<string | null> {
    return claudePeerNames()
  }

  async runningElsewhere(key: string): Promise<boolean> {
    const home = this.homeOf(key)
    if (home) return this.runsOnItsMachineOutsideKoloft(home, key)
    const closed = this.closedClaudes.get(key)
    const pid = await runningClaudePidBesides(key, closed?.pids ?? new Set(), closed?.until ?? 0)
    return pid !== null
  }

  // CC§11
  private async runsOnItsMachineOutsideKoloft(home: string, sessionId: string): Promise<boolean> {
    const machine = this.d.hosts.machineOf(home)
    if (!machine || !this.d.machines.connected(machine.name)) return false
    if (!this.goneFromTheMachine(machine.name, sessionId)) return false
    const until = this.closedClaudes.get(sessionId)?.until ?? 0
    let held = false
    for (;;) {
      const listed = await machine.sh(LIVE_CLAUDES_WITH_THEIR_START_ON_A_MACHINE_SH, [], {
        timeoutMs: A_MACHINE_LISTS_ITS_CLAUDES_WITHIN_MS
      })
      if (held && this.aliveTabFor(sessionId)) return true
      if (listed.code === 0)
        held = heldOnMachineOutsideKoloft(listed.stdout.toString('utf8'), sessionId)
      const left = until - Date.now()
      if (!held || left <= 0) return held
      await sleep(Math.min(REGISTRY_ON_A_MACHINE_IS_READ_AGAIN_AFTER_MS, left))
    }
  }

  workStillRunning(tabId: string): Promise<boolean> {
    return this.d.tracker.workStillRunning(tabId)
  }

  showsAPanel(tabId: string): Promise<boolean | undefined> {
    return claudeShowsAPanelInTab(tabId, this.d.tracker.infoOf(tabId)?.sessionId ?? '', {
      remoteHostOf: (tab) => this.d.tracker.remoteOf(tab)?.host,
      liveRegistryOn: (host) => this.d.liveRegistryOn(host)
    })
  }

  async projectSettingsIn(): Promise<null> {
    return null
  }

  toldBesidesTheWorkspace(): string[] {
    return []
  }

  async trustsFolder(dir: string): Promise<boolean> {
    const machine = this.d.hosts.machineOf(dir)
    return machine ? claudeTrustsFolderOnMachine(machine, dir) : claudeTrustsFolderHere(dir)
  }

  archive(key: string): boolean {
    const archived = this.d.store()?.archiveSession(key) ?? false
    if (archived) this.copies.forget(key)
    return archived
  }

  adopt(keys: string[]): void {
    this.d.store()?.adopt(keys)
  }

  transcriptExists(key: string): boolean {
    return !!this.storedTranscript(key)
  }

  // CC§3
  permissionAResumeKeeps(): undefined {
    return undefined
  }

  transcriptPlaces(key: string): TranscriptPlaces | undefined {
    return this.d.tracker.transcriptPlaces(key)
  }

  async turns(key: string, n: number): Promise<Turn[]> {
    const live = this.d.tracker.turnsOf(key, n)
    if (live) return live
    const file = this.storedTranscript(key)
    return file ? transcriptTurns(file, n) : []
  }

  async turnsInOrder(key: string, n: number): Promise<TurnInOrder[]> {
    const live = this.d.tracker.turnsInOrderOf(key, n)
    if (live) return live
    const file = this.storedTranscript(key)
    return file ? transcriptTurnsInOrder(file, n) : []
  }

  private storedTranscript(key: string): string | null {
    const known = [
      this.d.tracker.list().find((s) => s.alive && s.sessionId === key)?.jsonlPath,
      this.d.store()?.transcriptFileOf(key)
    ].find((file) => file && fs.existsSync(file))
    if (known) return known
    const remote = parseRemoteKey(this.homeOf(key) ?? '')
    const root = remote ? mirrorProjectsRoot(this.d.userData(), remote.host) : PROJECTS_ROOT
    return findTranscript(root, key)
  }

  picked(tabId: string, skipFlag: boolean): void {
    if (skipFlag) this.pickedSkipFlag.add(tabId)
    else this.pickedSkipFlag.delete(tabId)
  }

  // ADR-0028
  permissionClass(tabId: string): ModeClass {
    // CC§5
    const itsMode = this.d.tracker.lastPromptsPermissionModeOf(tabId)
    const movedIntoAJob = !!this.copies.tabItMovedIn(this.sessionIdOf(tabId) ?? '')
    if (this.jobJoinedBy.has(tabId) || (movedIntoAJob && itsMode))
      return itsMode === 'bypassPermissions' ? 'bypass' : 'prompting'
    const injected = this.pickedSkipFlag.has(tabId) && !!this.d.tracker.infoOf(tabId)?.account
    return injected || this.launchedBypassing.has(tabId) ? 'bypass' : 'prompting'
  }

  // ADR-0031 CC§13
  ownerWordsItQuotes(tabId: string | undefined): QuotedOwnerWords {
    if (!tabId) return { words: undefined }
    const host = this.d.tracker.remoteOf(tabId)?.host
    const dir = host ? mirrorHookDir(this.d.userData(), host) : this.hookRegDir
    return { words: dir ? quotedPrompt(dir, tabId) : undefined }
  }

  accountItPicked(tabId: string): Pick<AccountMeta, 'name' | 'kind'> | undefined {
    const info = this.d.tracker.infoOf(tabId)
    return info?.pickedAccount && info.pickedAccountKind
      ? { name: info.pickedAccount, kind: info.pickedAccountKind }
      : undefined
  }

  stop(tabId: string): void {
    const sessionId = this.sessionIdOf(tabId)
    const remote = this.d.tracker.remoteOf(tabId)
    if (sessionId) this.rememberClosedClaude(sessionId)
    if (remote) {
      void this.endRemoteTmux(remote.host, remote.tmuxName, tabId)
      fs.rmSync(tabPackageDir(this.d.userData(), tabId), { recursive: true, force: true })
    }
    this.d.pty.kill(tabId)
    this.d.tracker.untrack(tabId)
    this.noLongerStarting(tabId)
  }

  // CC§8
  async stopBackground(tabId: string, itemId: string): Promise<string | null> {
    const pid = this.d.tracker.shellOfTask(tabId, itemId)
    if (!pid) return COMMAND_ALREADY_ENDED
    const args = [String(pid), itemId]
    const remote = this.d.tracker.remoteOf(tabId)
    const code = remote
      ? await this.d.hosts
          .machine(remote.host)
          .sh(STOP_TOOL_SHELL, args, { timeoutMs: STOP_DEADLINE_MS })
          .then(
            (r) => r.code,
            () => null
          )
      : await stopToolShellHere(args)
    const why = whyNotStopped(code)
    if (why === null || why === COMMAND_ALREADY_ENDED)
      this.d.tracker.shellGone(tabId, itemId, why === null)
    return why
  }

  private rememberClosedClaude(sessionId: string): void {
    const now = Date.now()
    for (const [key, closed] of this.closedClaudes)
      if (closed.until <= now) this.closedClaudes.delete(key)
    const pids = claudePidsHolding(sessionId)
    this.closedClaudes.set(sessionId, { pids, until: now + OLD_CLAUDE_GOES_WITHIN_MS })
  }

  private agentInTheTabStartedUnder(tabId: string): string | undefined {
    return (
      this.agentRunsSinceTab.get(tabId) ?? this.openedWithoutAsking.get(tabId)?.agentStartedUnder
    )
  }

  endRemoteTmux(machine: string, tmuxName: string, tabId?: string): Promise<boolean> {
    const id = sessionIdOfTmux(tmuxName) ?? (tabId ? this.sessionIdOf(tabId) : undefined)
    const title = id ? this.d.store()?.findRow(id)?.title : undefined
    return this.d.hosts
      .machine(machine)
      .tmux.end(tmuxName, tabId, tabId && this.agentInTheTabStartedUnder(tabId))
      .then((problem) => {
        if (problem) this.d.error(couldNotStopThere(machine, problem, title))
        this.d.machines.pokeNow(machine)
        return !!problem
      })
      .catch((error) => {
        this.d.error(String(error))
        return true
      })
  }

  sessionIdOf(tabId: string): string | undefined {
    return this.d.tracker.infoOf(tabId)?.sessionId
  }

  workspaceOfTab(tabId: string): string | undefined {
    const sessionId = this.sessionIdOf(tabId)
    const store = this.d.store()
    const launchedIn = this.launchedInWorkspace.get(tabId)
    return (
      (sessionId ? store?.workspaceOf(sessionId) : undefined) ??
      store?.workspaceOf(tabId) ??
      (launchedIn && store?.isListedWorkspace(launchedIn) ? launchedIn : undefined)
    )
  }

  tabsIn(workspace: string): string[] {
    return [...this.launchedInWorkspace.keys()].filter(
      (tabId) => this.workspaceOfTab(tabId) === workspace
    )
  }

  private titleOf(tabId: string): string | undefined {
    return this.d.tracker.infoOf(tabId)?.title
  }

  watchShimRegistrations(regDir: string): void {
    watchAndSweepJsonDrops(
      regDir,
      oncePerName(
        () =>
          (raw): void =>
            this.handleRegistration(raw)
      )
    )
  }

  private handleRegistration(raw: unknown): void {
    const obj = raw as {
      tabId?: string
      regId?: string
      sessionId?: string
      cwd?: string
      ts?: number
      mode?: string
      pid?: number
    }
    if (!obj.tabId || !obj.regId) return
    if (!this.d.pty.get(obj.tabId)) return
    if (!registeredByTabRoot(obj.pid, this.d.pty.pidOf(obj.tabId))) return
    const cwd = obj.cwd && obj.cwd.length ? obj.cwd : os.homedir()
    if (this.shimRegistrationOf.get(obj.tabId) === obj.regId) return
    this.shimRegistrationOf.set(obj.tabId, obj.regId)
    this.d.tracker.track(obj.tabId, cwd)
    void this.drainStatusLog(statusLogOf(this.hookRegDir, obj.tabId))
  }

  watchLocalHooks(regDir: string): void {
    this.hookRegDir = regDir
    this.watchHookRegistrations(regDir)
    // CC§1
    if (process.platform !== 'win32') this.startLivenessSweep()
  }

  onPtyExit(tabId: string, unexpected: boolean): void {
    this.noLongerStarting(tabId)
    this.pickedSkipFlag.delete(tabId)
    this.launchedBypassing.delete(tabId)
    this.jobJoinedBy.delete(tabId)
    this.agentRunsSinceTab.delete(tabId)
    this.tmuxRenameUnderWay.delete(tabId)
    this.tabsWhoseHookMayAnswerAMove.delete(tabId)
    this.takesMessagesOfAnyClass.delete(tabId)
    this.commandsNotTakenYet.delete(tabId)
    this.firstPromptsBeingTypedThere.delete(tabId)
    this.launchedIn.delete(tabId)
    this.shimRegistrationOf.delete(tabId)
    this.heldBeforeStartup.delete(tabId)
    this.waited.forget(tabId)
    const remote = this.d.tracker.remoteOf(tabId)
    const sid = this.sessionIdOf(tabId)
    const title = this.titleOf(tabId)
    if (!remote) {
      // CC§1
      this.drainExitRegistration(this.hookRegDir, tabId)
      this.dropStatusLog(this.hookRegDir, tabId)
      removeConductorMarker(this.hookRegDir, tabId)
      if (unexpected && sid)
        this.emit(tabId, { type: 'exited', clean: false, title, sessionId: sid })
      return
    }
    this.d.tracker.untrack(tabId)
    const userData = this.d.userData()
    fs.rmSync(tabPackageDir(userData, tabId), { recursive: true, force: true })
    void this.drainRemoteExit(remote.host, mirrorHookDir(userData, remote.host), tabId, {
      sid,
      title,
      unexpected
    })
  }

  private startLivenessSweep(): void {
    const goneStrikes = new Map<string, number>()
    let sweeping = false
    const sweepLiveness = async (): Promise<void> => {
      if (sweeping) return
      sweeping = true
      try {
        const pidByTab = new Map<string, number>()
        for (const s of this.d.tracker.list()) {
          if (!s.alive || !s.jsonlPath || s.remote) continue
          const pid = this.d.pty.pidOf(s.tabId)
          if (pid) pidByTab.set(s.tabId, pid)
        }
        for (const tabId of [...goneStrikes.keys()]) {
          if (!pidByTab.has(tabId)) goneStrikes.delete(tabId)
        }
        if (!pidByTab.size) return
        const alive = rootsWithClaude(await sharedProcessTable.eachRound(LIVENESS_SWEEP_MS), [
          ...pidByTab.values()
        ])
        if (!alive) return
        for (const [tabId, pid] of pidByTab) {
          if (alive.has(pid)) {
            goneStrikes.delete(tabId)
            continue
          }
          const strikes = (goneStrikes.get(tabId) ?? 0) + 1
          if (strikes >= MISSED_SWEEPS_BEFORE_UNTRACK) {
            goneStrikes.delete(tabId)
            this.emit(tabId, {
              type: 'exited',
              clean: false,
              title: this.titleOf(tabId),
              sessionId: this.sessionIdOf(tabId)
            })
            this.d.tracker.untrack(tabId)
          } else {
            goneStrikes.set(tabId, strikes)
          }
        }
      } finally {
        sweeping = false
      }
    }
    setInterval(() => void sweepLiveness(), LIVENESS_SWEEP_MS).unref()
  }

  private watchHookRegistrations(dir: string, machine?: string): () => void {
    const isNews = machine ? makeDropDedupe() : null
    const handle = (obj: unknown, full: string): void => {
      if (machine) {
        for (const { sid, settle } of this.remoteExitWaits) {
          const hit = remoteExitIn(path.basename(full), obj, sid)
          if (hit) settle(hit)
        }
      }
      if (startTakenFromTheStatusLog(obj)) return
      if (isNews && !isNews(full, JSON.stringify(obj))) return
      this.handleHookRegistration(obj)
    }
    const drops = machine ? this.watchMachineDrops(dir, handle) : watchJsonDrops(dir, () => handle)
    const tabNoteFirst = machine
      ? (statusLog: string): void => {
          const note = `${statusLog.slice(0, -STATUS_LOG_SUFFIX.length)}.json`
          try {
            handle(JSON.parse(fs.readFileSync(note, 'utf8')), note)
          } catch {}
        }
      : undefined
    const logs = this.watchStatusLogs(
      dir,
      machine ? MIRROR_STATUS_LOG_POLL_MS : LOCAL_STATUS_LOG_POLL_MS,
      tabNoteFirst
    )
    if (machine) this.drainMirroredStatusLogs.set(machine, logs.drainFollowedThatGrew)
    return () => {
      drops?.close()
      logs.stop()
      if (machine && this.drainMirroredStatusLogs.get(machine) === logs.drainFollowedThatGrew)
        this.drainMirroredStatusLogs.delete(machine)
    }
  }

  private watchMachineDrops(
    dir: string,
    hookReport: (obj: unknown, full: string) => void
  ): fs.FSWatcher | null {
    return watchJsonDrops(dir, (name) => (AGENT_DROP_NAME.test(name) ? null : hookReport))
  }

  private watchStatusLogs(
    dir: string,
    pollMs: number,
    before?: (statusLog: string) => void
  ): { stop: () => void; drainFollowedThatGrew: () => Promise<unknown> } {
    const drain = (name: string): Promise<void> => {
      const full = path.join(dir, name)
      before?.(full)
      return this.drainStatusLog(full)
    }
    let watcher: fs.FSWatcher | null = null
    try {
      watcher = fs.watch(dir, (_event, filename) => {
        const name = filename?.toString()
        if (!name || !name.endsWith(STATUS_LOG_SUFFIX)) return
        void drain(name)
      })
    } catch {}
    const logsIn = (): Promise<string[]> =>
      fs.promises.readdir(dir).then(
        (names) => names.filter((name) => name.endsWith(STATUS_LOG_SUFFIX)),
        () => []
      )
    const poll = setInterval(() => void logsIn().then((names) => names.forEach(drain)), pollMs)
    const drainFollowedThatGrew = (): Promise<unknown> =>
      logsIn().then((names) =>
        Promise.all(
          names.map(async (name) => {
            const full = path.join(dir, name)
            await this.statusLogDraining.get(full)
            const followed = this.statusLogCursors.get(full)
            if (!followed) return
            const size = await fs.promises.stat(full).then(
              (s) => s.size,
              () => followed.offset
            )
            if (size !== followed.offset) await drain(name)
          })
        )
      )
    return {
      stop: () => {
        watcher?.close()
        clearInterval(poll)
      },
      drainFollowedThatGrew
    }
  }

  private dropStatusLog(regDir: string, tabId: string): void {
    const full = statusLogOf(regDir, tabId)
    fs.rmSync(full, { force: true })
    this.statusLogCursors.delete(full)
    this.statusLogDraining.delete(full)
    this.statusLogsHeld.delete(full)
    this.lastLineOfStatusLogs.delete(full)
    this.lastLineNamingItsTmux.delete(full)
    this.statusLogCaughtUpFor.delete(full)
    this.statusLogSizeWhenItsTabAttached.delete(full)
    this.statusLogSizeWhenKoloftLeft.delete(full)
  }

  private beforeItsShimRegistration(statusLog: string): boolean {
    if (path.dirname(statusLog) !== this.hookRegDir) return false
    const tabId = path.basename(statusLog, STATUS_LOG_SUFFIX)
    return !this.d.pty.get(tabId) || !this.d.tracker.infoOf(tabId)
  }

  private drainStatusLog(full: string): Promise<void> {
    const draining = this.statusLogDraining.get(full)
    if (draining) return draining
    if (
      this.beforeItsShimRegistration(full) ||
      this.mirrorsAwaitingTheirFirstPull.has(path.dirname(full))
    )
      return Promise.resolve()
    const drained = this.readWhatTheStatusLogGained(full).finally(() =>
      this.statusLogDraining.delete(full)
    )
    this.statusLogDraining.set(full, drained)
    return drained
  }

  private async readWhatTheStatusLogGained(full: string): Promise<void> {
    let again = true
    while (again) {
      again = false
      let size: number
      try {
        size = (await fs.promises.stat(full)).size
      } catch {
        return
      }
      let cur = this.statusLogCursors.get(full)
      const readAgainFromItsStart = !cur || this.itsClaudeWasAttachedToSinceItsLastRead(full)
      if (!cur) {
        cur = { offset: 0, tail: [] }
        this.statusLogCursors.set(full, cur)
      }
      if (size < cur.offset || readAgainFromItsStart) {
        cur.offset = 0
        cur.tail = []
        if (readAgainFromItsStart || this.statusLogsHeld.has(full)) {
          const whenItsTabAttached = this.statusLogSizeWhenItsTabAttached.get(full) ?? size
          this.statusLogsHeld.set(full, {
            upTo: Math.min(size, whenItsTabAttached),
            beforeThisRun: this.sizeBeforeThisRunNotCaughtUpYet(full),
            reports: [],
            readBeforeThisRun: 0
          })
        }
      }
      if (size <= cur.offset) return
      const held = this.statusLogsHeld.get(full)
      const readsFromBeforeThisRun = !!held && cur.offset < held.beforeThisRun
      const readTo = !held
        ? size
        : readsFromBeforeThisRun
          ? Math.min(held.beforeThisRun, held.upTo)
          : held.upTo
      const lines = await readAppendedLines(full, readTo, cur)
      if (!lines) return
      const reports = lines.flatMap((line): StatusLine[] => {
        try {
          return line ? [JSON.parse(line)] : []
        } catch {
          return []
        }
      })
      const last = { line: reports.at(-1), namingItsTmux: reports.findLast((r) => r.tmux) }
      const asRead = { fromBeforeThisRun: readsFromBeforeThisRun }
      if (last.line) this.lastLineOfStatusLogs.set(full, { ...last.line, ...asRead })
      if (last.namingItsTmux)
        this.lastLineNamingItsTmux.set(full, { ...last.namingItsTmux, ...asRead })
      if (!held) {
        // CC§5
        const takenBackBy = this.statusLogCaughtUpFor.get(full)
        for (const report of reports) if (takenBackBy && !report.tmux) report.tabId = takenBackBy
        this.handleStatusLines(reports)
      } else {
        held.reports.push(...reports)
        if (readsFromBeforeThisRun) held.readBeforeThisRun = held.reports.length
        if (cur.offset >= held.upTo) {
          this.statusLogsHeld.delete(full)
          this.statusLogSizeWhenItsTabAttached.delete(full)
          this.handleStatusLinesHeldUntilRead(
            full,
            held.reports,
            new Set(held.reports.slice(0, held.readBeforeThisRun))
          )
        }
      }
      again = true
    }
  }

  private handleStatusLines(reports: StatusLine[]): void {
    for (const report of reports) this.handleStatusLine(report)
  }

  private handleStatusLine(report: StatusLine, part: PartOfAStatusLine = 'all'): void {
    try {
      this.handleStatusRegistration(report, part)
    } catch {}
  }

  private itsClaudeWasAttachedToSinceItsLastRead(full: string): boolean {
    if (this.statusLogsHeld.has(full)) return false
    const tab = this.liveTabOfTheClaudeWriting(full)
    const startedHere = tab === this.lastLineOfStatusLogs.get(full)?.tabId
    return !!tab && !startedHere && this.statusLogCaughtUpFor.get(full) !== tab
  }

  private noteWhereTheStatusLogsStandAsATabAttaches(mirror: string): void {
    const sizes = sizesOfTheFilesIn(mirror, (name) => name.endsWith(STATUS_LOG_SUFFIX))
    for (const [full, size] of sizes)
      if (!this.statusLogsHeld.has(full)) this.statusLogSizeWhenItsTabAttached.set(full, size)
  }

  private sizeBeforeThisRunNotCaughtUpYet(full: string): number {
    if (this.statusLogCaughtUpFor.has(full)) return 0
    if (path.dirname(full) === this.hookRegDir)
      return this.statusLogSizeWhenKoloftLeft.get(full) ?? 0
    return this.d.machines.sizeInTheMirrorBeforeThisRun(full)
  }

  private handleStatusLinesHeldUntilRead(
    full: string,
    reports: StatusLine[],
    fromBeforeThisRun: ReadonlySet<StatusLine>
  ): void {
    const tabId = this.liveTabOfTheClaudeWriting(full)
    if (!tabId) return
    const startedHere = tabId === this.lastLineOfStatusLogs.get(full)?.tabId
    if (startedHere && !this.statusLogSizeWhenKoloftLeft.has(full))
      return this.handleStatusLines(reports)
    for (const report of reports) report.tabId = tabId
    this.statusLogCaughtUpFor.set(full, tabId)
    this.catchUpWithWhatItDidBeforeThisRun(tabId, reports, fromBeforeThisRun)
  }

  private catchUpWithWhatItDidBeforeThisRun(
    tabId: string,
    lines: StatusLine[],
    fromBeforeThisRun: ReadonlySet<StatusLine>
  ): void {
    const lastStart = lines.findLast(startsAConversation)
    const lastStartAt = lastStart ? lines.indexOf(lastStart) : -1
    const held = this.sessionIdOf(tabId)
    // CC§5
    const isWhereTheLogEnds = !!held && lines.at(-1)?.sessionId === held
    const moves = movesItsTabHasNotMade(lines, held, fromBeforeThisRun)
    this.makesMovesNobodySaw = true
    for (const [i, line] of lines.entries()) {
      if (moves.has(line)) {
        this.handleStatusLine(line)
        continue
      }
      const ofAConversationItLeft = isWhereTheLogEnds
        ? !!line.sessionId && line.sessionId !== held
        : i < lastStartAt && !ownsHookReport(line, this.sessionIdOf(tabId))
      if (!ofAConversationItLeft) this.handleStatusLine(line, 'itsState')
    }
    this.makesMovesNobodySaw = false
    if (lastStart) this.d.tracker.itsStartIsFromBeforeThisRun(tabId)
    const sessionId = this.sessionIdOf(tabId)
    if (sessionId) void this.neverRead.tell(sessionId)
    const itsSession = lines.filter((l) => l.event !== 'start' && ownsHookReport(l, sessionId))
    const { openTurnFrom, stoppedSince } = whereItsTurnsStand(itsSession)
    const endedWhileKoloftWasClosed = theTurnOpenAtTheQuitThatEnded(itsSession, fromBeforeThisRun)
    if (endedWhileKoloftWasClosed) {
      this.d.tracker.theNextStopEndsATurnReadAsHistory(
        tabId,
        endedWhileKoloftWasClosed.turnsAfterIt
      )
      for (const line of endedWhileKoloftWasClosed.itsPromptAndStop)
        this.handleStatusLine(line, 'itsEvent')
      this.d.tracker.theNextStopEndsATurnReadAsHistory(tabId, undefined)
    }
    const rememberTheTasksLeft = (aTurnAfterItGoesOn = false): void => {
      const projects = this.d.tracker.remoteOf(tabId)?.projectsRoot ?? PROJECTS_ROOT
      const { list, leftSince } = theLastListOfItsClaude(lines, sessionId, (id) =>
        idsOfAConversation(projects, id)
      )
      const tasksLeft = list && parseReportedTasks(list.bgl)
      if (!tasksLeft) return
      if (Array.isArray(list.crons)) this.d.tracker.setSessionCrons(tabId, list.crons)
      void this.d.tracker.rememberTasksItsLastTurnLeft(
        tabId,
        tasksLeft,
        leftSince,
        Number(list.at) * 1000 || undefined,
        aTurnAfterItGoesOn
      )
    }
    const readTheOpenTurnAgain = (): void => {
      this.d.tracker.theTurnOpenAtTheCatchUpGoesOn(tabId)
      this.readsAgainWhatAskedBefore = true
      for (const line of itsSession.slice(openTurnFrom))
        this.handleStatusLine(
          { ...line, fromBeforeThisRun: fromBeforeThisRun.has(line) },
          'itsEvent'
        )
      this.readsAgainWhatAskedBefore = false
      rememberTheTasksLeft(true)
    }
    if (openTurnFrom < 0) rememberTheTasksLeft()
    else if (!stoppedSince) readTheOpenTurnAgain()
    else
      void this.d.tracker.anotherTurnIsOnDiskAfter(tabId, stoppedSince.promptId).then((began) => {
        if (began) readTheOpenTurnAgain()
        else if (began === false) rememberTheTasksLeft()
      })
  }

  private liveTabFor(report: { tabId?: string; tmux?: string }): string | undefined {
    if (report.tabId && this.d.pty.get(report.tabId)) return report.tabId
    const tab = report.tmux ? this.tabRunningTmux(report.tmux) : undefined
    return tab && attachedToAnAgentThatKeptRunning(tab) ? tab : undefined
  }

  // CC§5
  private attachedTabOnlyItsLogReportsFor(last: StatusLine): string | undefined {
    const { pty, tracker } = this.d
    return tracker
      .list()
      .find(
        (s) =>
          s.alive &&
          (this.agentRunsSinceTab.get(s.tabId) === last.tabId ||
            (!!last.sessionId && s.sessionId === last.sessionId)) &&
          !!tracker.remoteOf(s.tabId) &&
          !!pty.get(s.tabId) &&
          attachedToAnAgentThatKeptRunning(s.tabId) &&
          !this.jobJoinedBy.has(s.tabId)
      )?.tabId
  }

  // CC§5
  private liveTabOfTheClaudeWriting(full: string): string | undefined {
    const last = this.lastLineOfStatusLogs.get(full)
    if (!last) return undefined
    const tab = this.liveTabOfItsLastLine(full, last)
    if (tab || last.tmux) return tab
    const itsWindow = this.lastLineNamingItsTmux.get(full)
    return (
      this.attachedTabOnlyItsLogReportsFor(last) ??
      (itsWindow && this.liveTabOfItsLastLine(full, itsWindow))
    )
  }

  // ADR-0044
  private liveTabOfItsLastLine(full: string, last: StatusLine): string | undefined {
    const { tabId, tmux, sessionId, [TMUX_NAME_AFTER_THE_START]: nameNow } = last
    if (last.event !== 'start' || !tmux || !sessionId) return this.liveTabFor(last)
    const tabUnderItsNewName = this.liveTabFor({
      tabId,
      tmux: nameNow || tmuxSessionName(sessionId)
    })
    const itsTabMayStillHaveTheOldName =
      !last.fromBeforeThisRun && !this.statusLogCaughtUpFor.has(full)
    return tabUnderItsNewName ?? (itsTabMayStillHaveTheOldName ? this.liveTabFor(last) : undefined)
  }

  tabOfTmuxSession(host: string, name: string): string | undefined {
    return this.tabRunningTmux(name, host)
  }

  private tabRunningTmux(tmuxName: string, machine?: string): string | undefined {
    const { pty, tracker } = this.d
    for (const s of tracker.list()) {
      const remote = s.alive ? tracker.remoteOf(s.tabId) : undefined
      if (remote?.tmuxName !== tmuxName || !pty.get(s.tabId)) continue
      if (!machine || remote.host === machine) return s.tabId
    }
    return undefined
  }

  private handleStatusRegistration(raw: unknown, part: PartOfAStatusLine): void {
    const obj = raw as StatusLine & {
      message?: string
      ask?: unknown
      trigger?: string
      wrote?: unknown
      level?: unknown
      at?: unknown
    }
    obj.tabId = this.liveTabFor(obj)
    if (!obj.tabId || !this.d.pty.get(obj.tabId)?.alive) return
    // CC§1
    if (obj.event === 'start') {
      if (part !== 'all') return
      if (obj.source !== 'compact' && obj.sessionId === this.sessionIdOf(obj.tabId)) return
      return this.handleHookRegistration(obj)
    }
    // CC§5
    if (
      !ownsHookReport(obj, this.sessionIdOf(obj.tabId)) &&
      (part === 'itsEvent' || !this.followMovedConversation(obj))
    ) {
      return
    }
    if (part !== 'itsEvent') {
      this.noteSend(obj.tabId, obj)
      if (obj.event === 'stop' || obj.event === 'stop-failed')
        this.d.tracker.noteWhenItStopped(obj.tabId, obj.at, obj.promptId)
      if (obj.event === 'prompt') this.d.tracker.noteWhenItWasAsked(obj.tabId, obj.at)
      // CC§8
      if (Array.isArray(obj.crons)) this.d.tracker.setSessionCrons(obj.tabId, obj.crons)
      if (obj.event === SHELL_WROTE_EVENT)
        return this.d.tracker.noteShellWrites(obj.tabId, obj.wrote)
      if (obj.event === LEVEL_CHANGED_EVENT) return this.d.tracker.noteLevelChanged(obj.tabId, obj)
    }
    if (part === 'itsState' || obj.event === SHELL_WROTE_EVENT) return
    if (obj.event === TURN_STOPPED_EVENT)
      return void this.d.tracker.turnWasStopped(obj.tabId, obj.promptId)
    const event = sessionEventFromHook(obj.event, obj.message, obj.bgl, obj.ask, obj.trigger)
    if (event?.type === 'prompt') {
      this.commandsNotTakenYet.delete(obj.tabId)
      this.itsFirstPromptIsIn(obj.tabId)
      if (obj.fromBeforeThisRun) event.beganBeforeThisRun = true
    }
    // CC§2 CC§14
    const asksForAStoppedTurn =
      event?.type === 'notify' &&
      event.need === 'approval' &&
      !this.asks.aHelperAsks(obj.tabId) &&
      !!obj.promptId &&
      this.d.tracker.wasJustStoppedByItsHook(obj.tabId, obj.promptId)
    if (asksForAStoppedTurn) return
    if (event) this.emit(obj.tabId, event)
    this.noteSessionMessaged(obj.tabId, obj)
    // CC§2 CC§14
    const showsItsMainTurnGoingOn =
      event?.type === 'prompt' || (event?.type === 'notify' && !this.asks.aHelperAsks(obj.tabId))
    if (showsItsMainTurnGoingOn && obj.promptId)
      void this.d.tracker.endTheTurnIfItsEscWasReadBefore(obj.tabId, obj.promptId)
  }

  // CC§13
  private onItsMachine(tabId: string, socket: string): string {
    return `${this.d.tracker.remoteOf(tabId)?.host ?? ''}:${socket}`
  }

  private noteSend(
    tabId: string,
    report: HookReport & { fromSocket?: string; at?: unknown }
  ): void {
    const { event, sessionId, fromSocket, at } = report
    if (event !== SENT_TO_A_SESSION_EVENT || !sessionId || !fromSocket) return
    const socket = this.onItsMachine(tabId, fromSocket)
    this.neverRead.noteSend({ sender: sessionId, fromSocket: socket, at: Number(at) * 1000 })
  }

  // CC§13
  private noteSessionMessaged(
    tabId: string,
    report: HookReport & { [FROM_SESSION_FIELD]?: unknown; [TO_SESSION_FIELD]?: unknown }
  ): void {
    const from = report[FROM_SESSION_FIELD]
    if (report.event === 'prompt' && typeof from === 'string') this.d.messaged(tabId, from)
    const to = report[TO_SESSION_FIELD]
    if (report.event !== SENT_TO_A_SESSION_EVENT || !to || !report.sessionId) return
    const target = this.d.tracker.list().find((s) => s.alive && s.sessionId === to)
    if (!target) return
    this.d.sentItself(target.tabId, report.sessionId)
  }

  // CC§5
  private followMovedConversation(report: HookReport & { tabId?: string }): boolean {
    const { tracker } = this.d
    if (!report.tabId || !report.sessionId) return false
    const info = tracker.infoOf(report.tabId)
    if (!info?.jsonlPath) return false
    const dir = path.dirname(info.jsonlPath)
    const movedFile = path.join(dir, `${report.sessionId}.jsonl`)
    const moved = conversationMovedTo(
      report.sessionId,
      info.sessionId,
      transcriptEnding(info.jsonlPath),
      fs.existsSync(movedFile)
    )
    if (!moved) return false
    const heldBeforeStartup = this.heldBeforeStartup.get(report.tabId)
    this.heldBeforeStartup.delete(report.tabId)
    this.handleHookRegistration({
      tabId: report.tabId,
      event: 'start',
      source: MOVED_CONVERSATION_SOURCE,
      sessionId: report.sessionId,
      transcriptPath: movedFile,
      cwd: info.cwd
    })
    this.renameMachineTmuxAfterMove(report.tabId, report.sessionId)
    if (
      heldBeforeStartup &&
      transcriptEnding(path.join(dir, `${heldBeforeStartup}.jsonl`)).continuedIn ===
        report.sessionId
    ) {
      this.d.store()?.dropOwnership(heldBeforeStartup, `continued in ${report.sessionId}`)
    }
    return true
  }

  // ADR-0044
  private renameMachineTmuxAfterMove(tabId: string, sessionId: string): void {
    const itsNameWasSetBeforeItOpened = this.agentRunsSinceTab.has(tabId)
    if (this.makesMovesNobodySaw && itsNameWasSetBeforeItOpened)
      return this.d.tracker.setRemoteTmuxName(tabId, tmuxSessionName(sessionId))
    const rename = async (): Promise<void> => {
      const remote = this.d.tracker.remoteOf(tabId)
      if (!remote) return
      const from = remote.tmuxName
      const to = tmuxSessionName(sessionId)
      if (from === to) return
      const renamed = await this.d.hosts.machine(remote.host).tmux.rename(tabId, from, to)
      if (renamed && remote.tmuxName === from) this.d.tracker.setRemoteTmuxName(tabId, to)
    }
    const before = this.tmuxRenameUnderWay.get(tabId)
    this.tmuxRenameUnderWay.set(tabId, before ? before.then(rename, rename) : rename())
  }

  // CC§1
  private untrackIfClaudeGone(tabId: string): void {
    if (this.d.tracker.remoteOf(tabId)) return
    setTimeout(async () => {
      const pid = this.d.pty.pidOf(tabId)
      if (!pid) return
      if (!this.d.tracker.list().some((s) => s.tabId === tabId && s.jsonlPath)) return
      const alive = rootsWithClaude(await sharedProcessTable.fresh(), [pid])
      if (!alive) return
      if (!alive.has(pid)) this.d.tracker.untrack(tabId)
    }, SESSION_END_SETTLE_MS)
  }

  private remoteSessionGone(host: string, sessionId: string): boolean {
    return this.d.machines.connected(host) && this.goneFromTheMachine(host, sessionId)
  }

  noticeRemoteExits(host: string, sessionIds: string[]): void {
    const { tracker } = this.d
    for (const s of tracker.list()) {
      if (!s.alive || !sessionIds.includes(s.sessionId)) continue
      if (tracker.remoteOf(s.tabId)?.host !== host) continue
      const { tabId, sessionId } = s
      setTimeout(() => {
        const still = tracker
          .list()
          .some((t) => t.tabId === tabId && t.alive && t.sessionId === sessionId)
        if (!still || !this.remoteSessionGone(host, sessionId)) return
        this.emit(tabId, {
          type: 'exited',
          clean: false,
          title: this.titleOf(tabId),
          sessionId
        })
        tracker.untrack(tabId)
      }, A_SESSION_LEAVES_THE_MACHINE_WITHIN_MS).unref()
    }
  }

  private async drainRemoteExit(
    host: string,
    mirrorDir: string,
    tabId: string,
    { sid, title, unexpected }: { sid?: string; title?: string; unexpected: boolean }
  ): Promise<void> {
    this.d.machines.pokeNow(host)
    const hit = sid ? await this.remoteExitReport(mirrorDir, sid) : undefined
    if (hit && EVICTING_END_REASONS.has(hit.raw.reason ?? '')) {
      const stillBound = !!sid && this.d.tracker.list().some((t) => t.alive && t.sessionId === sid)
      if (sid && !stillBound)
        this.d.store()?.dropOwnership(sid, `the remote claude ended (${hit.raw.reason})`)
    }
    if (sid && (hit ? unexpected : this.remoteSessionGone(host, sid)))
      this.emit(tabId, { type: 'exited', clean: false, title, sessionId: sid })
    for (const name of new Set([`${tabId}.json`, hit?.name ?? ''])) {
      if (name) fs.rmSync(path.join(mirrorDir, name), { force: true })
    }
    this.dropStatusLog(mirrorDir, tabId)
  }

  // PLATFORM§28
  private remoteExitReport(mirrorDir: string, sid: string): Promise<RemoteExitDrop | undefined> {
    // PLATFORM§34
    const since = Date.now() - REMOTE_EXIT_SLACK_MS
    return new Promise((resolve) => {
      const wait = {
        sid,
        settle: (hit: RemoteExitDrop | undefined): void => {
          if (!this.remoteExitWaits.delete(wait)) return
          clearTimeout(lastLook)
          resolve(hit)
        }
      }
      const lastLook = setTimeout(
        () => void remoteExitOnDisk(mirrorDir, sid, since).then(wait.settle),
        A_SESSION_LEAVES_THE_MACHINE_WITHIN_MS
      )
      this.remoteExitWaits.add(wait)
      void remoteExitOnDisk(mirrorDir, sid, since).then((hit) => hit && wait.settle(hit))
    })
  }

  private drainExitRegistration(regDir: string, tabId: string): void {
    let raw: { event?: string; reason?: string }
    try {
      raw = JSON.parse(fs.readFileSync(path.join(regDir, `${tabId}.json`), 'utf8'))
    } catch {
      return
    }
    if (raw.event === 'end' && EVICTING_END_REASONS.has(raw.reason ?? '')) {
      this.handleHookRegistration(raw)
    }
  }

  private handleHookRegistration(raw: unknown): void {
    const { tracker } = this.d
    const store = this.d.store()
    const obj = raw as HookReport & {
      tabId?: string
      transcriptPath?: string
      cwd?: string
      reason?: string
      account?: string
      [TMUX_NAME_AFTER_THE_START]?: string
    }
    obj.tabId = this.liveTabFor(obj)
    if (!obj.tabId) return
    // CC§5
    if (!ownsHookReport(obj, this.sessionIdOf(obj.tabId))) return
    if (obj.event === 'end') {
      // CC§1
      if (EVICTING_END_REASONS.has(obj.reason ?? '')) {
        this.emit(obj.tabId, { type: 'exited', clean: true })
        const sid = this.sessionIdOf(obj.tabId)
        tracker.untrack(obj.tabId)
        const stillBound = !!sid && tracker.list().some((s) => s.alive && s.sessionId === sid)
        if (sid && !stillBound) store?.dropOwnership(sid, `claude ended (${obj.reason})`)
      } else {
        // CC§1
        this.untrackIfClaudeGone(obj.tabId)
      }
      return
    }
    this.expectsItsFirstPromptSoon(obj.tabId)
    if (obj.cwd) store?.onSessionStart(obj.tabId, obj.cwd)
    const prevId = this.sessionIdOf(obj.tabId)
    tracker.bindSession(
      obj.tabId,
      obj.transcriptPath || '',
      obj.sessionId || '',
      obj.cwd || '',
      obj.account || '',
      obj.source || ''
    )
    this.d.pty.clearResumeIntent(obj.tabId)
    const nextId = this.sessionIdOf(obj.tabId)
    if (nextId) this.noLongerStarting(obj.tabId)
    if (prevId && nextId && nextId !== prevId) {
      if (obj.source === 'startup') this.heldBeforeStartup.set(obj.tabId, prevId)
      else this.heldBeforeStartup.delete(obj.tabId)
      // ADR-0044
      if (obj[TMUX_NAME_AFTER_THE_START] === '' && !this.makesMovesNobodySaw)
        this.renameMachineTmuxAfterMove(obj.tabId, nextId)
      else if (tracker.remoteOf(obj.tabId) && obj.source !== MOVED_CONVERSATION_SOURCE)
        tracker.setRemoteTmuxName(obj.tabId, tmuxSessionName(nextId))
      this.d.sessionRebound(prevId, nextId, obj.source || '')
      if (replacesTheConversation(obj.source || '')) {
        if (!this.makesMovesNobodySaw)
          store?.dropOwnership(prevId, `replaced by ${nextId} (${obj.source})`)
        this.copies.carriedOn(prevId, nextId)
      }
    }
    if (nextId) {
      this.boundThisRun.add(nextId)
      store?.onSessionBound(nextId)
    }
    if (nextId && obj.source === 'resume') this.waited.handOverIn(obj.tabId, nextId)
    if (nextId) void this.neverRead.tell(nextId)
    if (nextId)
      this.emit(obj.tabId, {
        type: 'bound',
        key: nextId,
        ...(prevId && nextId !== prevId && obj.source === 'clear' && { startedOver: true }),
        ...(prevId && nextId !== prevId && obj.source === 'fork' && { branched: true }),
        ...(obj.source === 'compact' &&
          tracker.takeIdleCompaction(obj.tabId) && { idleCompaction: true })
      })
  }

  watchRemoteHookMirrors(): void {
    this.watchedHookMirrors()
  }

  async create(opts: CreateTabOptions): Promise<CreateTabResult> {
    if (opts.resumeSessionId) return this.startTab(opts)
    return this.inFolder(typeof opts.cwd === 'string' ? opts.cwd : '', () => this.startTab(opts))
  }

  private async startTab(opts: CreateTabOptions): Promise<CreateTabResult> {
    const asked = typeof opts.cwd === 'string' ? opts.cwd : ''
    const root = hostOf(asked) === 'ssh' ? asked : (this.homeOf(opts.resumeSessionId) ?? asked)
    if (opts.worktree) await this.refuseANameAnotherAgentHolds(root, opts.worktree)
    else if (!opts.resumeSessionId) await this.refuseAWorktreeFolderThatIsGone(root)
    const made = await this.createTab({
      tabId: opts.tabId,
      root,
      resumeSessionId: opts.resumeSessionId,
      worktree: opts.worktree,
      model: opts.model,
      effort: opts.effort,
      permission: opts.permission,
      firstPrompt: opts.firstPrompt,
      besideFirstPrompt: opts.besideFirstPrompt,
      ownerWords: opts.ownerWords,
      name: opts.name,
      cols: opts.cols,
      rows: opts.rows,
      role: opts.role,
      ownerText: opts.ownerText,
      conductor: opts.conductor,
      scheduled: opts.scheduled,
      quietTurnEnds: opts.quietTurnEnds,
      trustFolder: opts.trustFolder || (!!opts.worktree && !opts.scheduled && !opts.resumeSessionId)
    })
    if (made.ok && opts.firstPrompt && opts.besideFirstPrompt)
      this.commandsNotTakenYet.set(made.id, opts.firstPrompt)
    if (made.ok && opts.firstPrompt && !opts.resumeSessionId && this.d.tracker.remoteOf(made.id))
      this.firstPromptsBeingTypedThere.set(
        made.id,
        A_FIRST_PROMPT_BEGINS_A_TURN_WITHIN_MS +
          opts.firstPrompt.length * A_CHARACTER_OF_IT_IS_TYPED_WITHIN_MS
      )
    return made
  }

  async resume(req: SessionResumeRequest): Promise<SessionResumeResult> {
    try {
      return await this.resumeTab(req)
    } catch (error) {
      return resumeFailed(error)
    }
  }

  private async resumeTab(req: SessionResumeRequest): Promise<SessionResumeResult> {
    const sid = req?.sessionId
    const asked = req?.cwd
    if (
      typeof sid !== 'string' ||
      !SESSION_ID_RE.test(sid) ||
      typeof asked !== 'string' ||
      !isAbsoluteOnHost(asked)
    ) {
      return { ok: false, code: 'invalid-args' }
    }
    const home = hostOf(asked) === 'ssh' ? asked : this.homeOf(sid)
    // CC§3
    const bound = req.mode === 'renamed' ? undefined : this.d.store()?.findRow(sid)?.worktreeState
    const goesInto = this.d.hosts.of(home ?? asked).keyed(bound?.worktreePath ?? asked)
    return this.inFolder(goesInto, () => this.resumeHoldingItsFolder(req, home), sid)
  }

  private async resumeHoldingItsFolder(
    req: SessionResumeRequest,
    home: string | undefined
  ): Promise<SessionResumeResult> {
    const { sessionId: sid, cwd: asked } = req
    const host = this.d.hosts.of(home ?? asked)
    let cwd = host.keyed(asked)
    const mode = req.mode ?? 'direct'
    let worktree: string | undefined
    if (mode === 'renamed') {
      if (typeof req.worktree !== 'string' || !isValidWorktreeName(req.worktree)) {
        return { ok: false, code: 'invalid-args' }
      }
      worktree = req.worktree
      await this.refuseANameAnotherAgentHolds(cwd, worktree)
    }
    const bound = this.d.store()?.findRow(sid)?.worktreeState
    const rebuildable = !home || !!bound
    const { worktreesBeingPrepared } = this.d
    await whenNobodyPrepares(
      worktreesBeingPrepared,
      preparedKeyOf(host.keyed(bound?.worktreePath ?? cwd))
    )
    const machine = this.d.hosts.machineOf(home ?? asked)
    const { agentStartedUnder } = req
    const movedTo =
      machine && agentStartedUnder
        ? await this.whereItsClaudeWent(machine, sid, agentStartedUnder)
        : undefined
    const openIn = movedTo && this.aliveTabFor(movedTo)
    if (openIn) return { ok: true, id: openIn, cwd, movedTo }
    const treeThere = async (tree: string): Promise<boolean> =>
      (await host.dirExists(tree)) && !(await isAHalfMadeWorktree(tree, machine))
    const folderThere = (dir: string): Promise<boolean> =>
      worktreeHomeRoot(barePath(dir)) ? treeThere(dir) : host.dirExists(dir)
    const rebuild = (spec: Parameters<typeof rebuildWorktree>[0]): Promise<void> =>
      holdingTheFolder(worktreesBeingPrepared, preparedKeyOf(host.keyed(spec.worktreePath)), () =>
        rebuildWorktree(spec, machine)
      )
    if (
      !movedTo &&
      mode === 'direct' &&
      bound &&
      (await isAHalfMadeWorktree(bound.worktreePath, machine))
    ) {
      const { worktreePath, worktreeBranch, originalHeadCommit } = bound
      await rebuild({ worktreePath, branch: worktreeBranch, baseRef: originalHeadCommit })
    } else if (
      !movedTo &&
      (await rebuildsTheWorktree(req.mode, async () => rebuildable && folderThere(cwd)))
    ) {
      const plan = home
        ? await this.machineResumePlan(host, sid)
        : await this.localWorktreePlan(sid)
      if (plan.action === 'unavailable' && plan.reason === 'unreachable')
        throw new MachineOutOfReach()
      if (plan.action === 'unavailable' && plan.reason === 'connection-full')
        throw new ConnectionIsFull()
      if (plan.action === 'unavailable' && plan.reason === 'sign-in-first')
        throw new Error(signInFirstNotice('this session’s machine'))
      if (plan.action === 'rebuild') {
        await rebuild(plan)
      } else if (req.mode === 'rebuild') {
        if (plan.action !== 'direct') return { ok: false, code: 'rebuild-failed' }
        cwd = host.keyed(plan.cwd)
      }
    }
    if (!home) {
      if (mode === 'main' && !dirExistsSync(cwd)) {
        const wt = this.d.store()?.findRow(sid)?.worktreeState?.worktreePath
        const root = wt ? worktreeHomeRoot(wt) : null
        if (root && dirExistsSync(root)) cwd = root
      }
      if (!dirExistsSync(cwd)) return { ok: false, code: 'cwd-missing' }
    }
    const r = await this.createTab({
      root: home ?? cwd,
      cwd,
      resumeSessionId: movedTo ?? sid,
      movedFrom: movedTo && sid,
      agentStartedUnder,
      worktree,
      cols: req.cols,
      rows: req.rows,
      role: req.role,
      conductor: req.conductor,
      quietTurnEnds: req.quietTurnEnds,
      permission: req.permission,
      trustFolder: req.trustFolder,
      model: req.model,
      effort: req.effort
    })
    return r.ok ? { ok: true, id: r.id, cwd: r.cwd, movedTo } : { ok: false, code: r.code }
  }

  // ADR-0044
  private async whereItsClaudeWent(
    machine: Machine,
    held: string,
    agentStartedUnder: string
  ): Promise<string | undefined> {
    const holds = await this.whatItsClaudeRuns(machine, agentStartedUnder)
    if (!holds) return undefined
    if (holds === held && !this.goneFromTheMachine(machine.name, held)) return undefined
    if (!(await this.d.machines.hooksPulledFromNowOn(machine.name))) throw new MachineOutOfReach()
    return holds === held || this.goneFromTheMachine(machine.name, holds) ? undefined : holds
  }

  // ADR-0044
  private async whatItsClaudeRuns(
    machine: Machine,
    agentStartedUnder: string
  ): Promise<string | undefined> {
    const named = await machine.tmux.sessionStartedUnder(agentStartedUnder)
    if (!named) return undefined
    const { code, stdout, stderr } = await machine.sh(LAST_MOVE_OR_TURN_IN_A_STATUS_LOG_SH, [
      agentStartedUnder
    ])
    if (code !== 0)
      throw sshLinkBroke({ code }) ? noAnswerFrom({ stderr }) : new MachineOutOfReach()
    let last: StatusLine
    try {
      last = JSON.parse(stdout.toString('utf8'))
    } catch {
      return named
    }
    const { sessionId, tmux } = last
    if (!sessionId || tmux !== '' || sessionId === named) return named
    const [from, to] = [named, sessionId].map(tmuxSessionName)
    if (await machine.tmux.rename(agentStartedUnder, from, to)) return sessionId
    return machine.tmux.sessionStartedUnder(agentStartedUnder)
  }

  private async refuseANameAnotherAgentHolds(where: string, name: string): Promise<void> {
    const root = isRemoteKey(where) ? await this.mainCheckoutOn(where) : projectInfoFor(where).root
    const tree = `${root}/${SESSION_WORKTREES_FOLDER}/${name}`
    if (this.d.resumeProbes.recorded?.(tree)) throw new Error(A_NAME_WITH_A_RECOVERY_RECORD)
    if (this.d.worktreesBeingPrepared.has(preparedKeyOf(tree)))
      throw new Error(A_FOLDER_BEING_PREPARED)
  }

  private async refuseAWorktreeFolderThatIsGone(folder: string): Promise<void> {
    if (!worktreeFolderAround(barePath(folder))) return
    const host = this.d.hosts.of(folder)
    await whenNobodyPrepares(this.d.worktreesBeingPrepared, preparedKeyOf(folder))
    if (!(await host.dirExistsOrThrow(host.keyed(folder))))
      throw new Error(THE_SESSION_FOLDER_IS_MISSING)
  }

  private async mainCheckoutOn(where: string): Promise<string> {
    const host = this.d.hosts.of(where)
    const listed = await host.gitOut(where, ['worktree', 'list', '--porcelain'])
    const first = listed?.split('\n')[0]
    return first?.startsWith('worktree ')
      ? host.keyed(first.slice('worktree '.length))
      : where.split(`/${SESSION_WORKTREES_FOLDER}/`)[0]
  }

  async resumePlan(key: string): Promise<ResumePlan> {
    if (await this.runningElsewhere(key)) return { action: 'unavailable', reason: 'running' }
    const row = this.d.store()?.findRow(key)
    const home = this.homeOf(key)
    const joins = home ? this.copies.jobHolding(key) : await backgroundJobHolding(key)
    const folderIsGone = !home && !!row && !fs.existsSync(row.cwd)
    if (row && joins)
      return {
        action: 'direct',
        cwd: (folderIsGone && this.d.store()?.workspaceOf(key)) || row.cwd
      }
    return home ? this.machineResumePlan(this.d.hosts.of(home), key) : this.localWorktreePlan(key)
  }

  // CC§5
  private async backgroundJobOf(sessionId: string): Promise<string | undefined> {
    const home = this.homeOf(sessionId)
    const machine = home ? this.d.hosts.machineOf(home) : undefined
    if (!machine) return backgroundJobHolding(sessionId)
    await machine.ready()
    await machine.reachOrThrow()
    const listed = await machine.sh(LIVE_CLAUDES_WITH_THEIR_START_ON_A_MACHINE_SH, [], {
      timeoutMs: A_MACHINE_LISTS_ITS_CLAUDES_WITHIN_MS
    })
    return listed.code === 0
      ? backgroundJobOnMachine(listed.stdout.toString('utf8'), sessionId)
      : this.copies.jobHolding(sessionId)
  }

  // CC§5
  async stopInBackground(sessionId: string): Promise<string | null> {
    const home = this.homeOf(sessionId)
    const machine = home ? this.d.hosts.machineOf(home) : undefined
    const jobId = await this.backgroundJobOf(sessionId)
    if (!jobId) return NOT_IN_THE_BACKGROUND
    const stopped = machine
      ? await stopJobOnMachine(machine, jobId)
      : await stopJobHere(path.join(this.d.pty.shimDir ?? '', 'claude'), jobId, {
          ...process.env,
          ...(await this.d.program.envForAOneShot())
        })
    if (!stopped) return COULD_NOT_STOP_IT
    this.copies.stopped(jobId)
    return null
  }

  private localWorktreePlan(sessionId: string): Promise<ResumePlan> {
    const store = this.d.store()
    const probes = this.d.resumeProbes
    return planResume(
      store?.findRow(sessionId),
      {
        ...probes,
        occupantOf: (dir) => this.occupantBesides(sessionId, dir),
        recorded: (dir) => !!probes.recorded?.(realThroughItsParent(dir))
      },
      store?.bucketDirOf(sessionId)
    )
  }

  private async machineResumePlan(host: Host, sessionId: string): Promise<ResumePlan> {
    const row = this.d.store()?.findRow(sessionId)
    if (!row) return { action: 'unavailable', reason: 'not-found' }
    const startsInTheWorkspaceWhenGone = !row.worktreeState
    return planResume(
      row,
      {
        dirExists: (p) => startsInTheWorkspaceWhenGone || dirProbeOn(host)(p),
        halfMade: (tree) => isAHalfMadeWorktree(tree, this.d.hosts.machineOf(host.keyed(tree))),
        occupantOf: (dir) => this.occupantBesides(sessionId, host.keyed(dir)),
        recorded: (dir) => !!this.d.resumeProbes.recorded?.(host.keyed(dir)),
        ...gitProbes(hostGit(host))
      },
      this.d.store()?.bucketDirOf(sessionId)
    )
  }

  private machineOccupantOf(dir: string): string | null {
    for (const s of this.d.tracker.list()) {
      if (!s.alive || !s.remote) continue
      const onMachine = (p: string): string => formatRemoteKey(s.remote!.host, p)
      const places = [s.cwd, s.treeRoot, worktreeFolderAround(s.cwd)]
      if (places.some((p) => p !== undefined && onMachine(p) === dir)) return occupantName(s)
      const bound = s.sessionId ? this.d.store()?.findRow(s.sessionId)?.worktreeState : undefined
      if (bound && onMachine(bound.worktreePath) === dir) return occupantName(s)
    }
    const inBackground = this.copies.oneThatWorksIn(
      (cwd, host) => !!host && formatRemoteKey(host, worktreeFolderAround(cwd) ?? cwd) === dir
    )
    return inBackground ?? this.startingOccupantOf(dir)
  }

  private homeOf(sessionId?: string): string | undefined {
    if (!sessionId) return undefined
    for (const t of this.d.tracker.list()) {
      const remote = this.d.tracker.remoteOf(t.tabId)
      if (remote && t.sessionId === sessionId) return formatRemoteKey(remote.host, t.cwd)
    }
    const ws = this.d.store()?.workspaceOf(sessionId)
    return ws && hostOf(ws) === 'ssh' ? ws : undefined
  }

  private async createTab(spec: ClaudeTabSpec): Promise<CreateTabResult> {
    const { resumeSessionId } = spec
    if (!resumeSessionId) return this.createTabNow(spec)
    if (this.beingResumed.has(resumeSessionId))
      throw new Error('This Claude Code session is already opening.')
    this.beingResumed.add(resumeSessionId)
    try {
      return await this.createTabNow(spec)
    } finally {
      this.beingResumed.delete(resumeSessionId)
    }
  }

  private async createTabNow(spec: ClaudeTabSpec): Promise<CreateTabResult> {
    const { tracker } = this.d
    const store = this.d.store()
    const onMachine = this.d.hosts.machineOf(spec.root)
    const ws = spec.resumeSessionId ? store?.workspaceOf(spec.resumeSessionId) : undefined
    const { movedFrom, agentStartedUnder } = spec
    const keptPick = this.d.keptPickOf(movedFrom ?? spec.resumeSessionId)
    const effort = spec.effort ?? keptPick?.effort
    const resumes = spec.resumeSessionId
    const itsWindowReportsForIt = (sessionId: string): boolean =>
      !this.copies.jobHolding(sessionId) ||
      (!!agentStartedUnder && this.copies.tabItMovedIn(sessionId) === agentStartedUnder)
    const joinsItsTmux =
      onMachine &&
      resumes &&
      !this.goneFromTheMachine(onMachine.name, resumes) &&
      itsWindowReportsForIt(resumes)
    const attachesTo = resumes && !joinsItsTmux ? await this.backgroundJobOf(resumes) : undefined
    const launch: ClaudeLaunch = {
      ...spec,
      attachesTo,
      effort,
      fallbackCwd: ws && this.d.hosts.machineOf(ws) === onMachine ? ws : undefined,
      workspaceParts: await this.d.workspaceInstructions?.(ws ?? spec.root)
    }
    const plan = onMachine
      ? await launchClaudeOnMachine(
          onMachine,
          this.d.launchOnMachine,
          this.d.userData(),
          launch,
          keptPick?.model
        )
      : await launchClaudeHere(this.d.launchHere, launch, keptPick?.model)
    if (!plan.ok) return plan
    const machine = plan.machine
    const playwrightServers = machine ? [] : await this.d.playwrightMcp(plan.spawnCwd)
    const handle = this.d.pty.create({
      id: spec.tabId,
      kind: 'claude',
      koloftShim: {
        hookSettings: (tabId) =>
          this.d.hookSettings(
            tabId,
            plan.extraEnv?.KOLOFT_AGENT_PLUGIN !== undefined,
            plan.conductor === true,
            playwrightServers,
            plan.claude
          )
      },
      cwd: plan.spawnCwd,
      cols: spec.cols,
      rows: spec.rows,
      setupCommand: this.d.setupLine(),
      launchCommand: plan.launchCommand,
      resumeSessionId: spec.resumeSessionId,
      resized: plan.resized,
      remoteHost: machine?.tracking.host,
      shell: plan.shell,
      extraEnv: plan.extraEnv,
      envSetForThisTab: plan.envSetForThisTab,
      outlivesKoloft:
        machine || attachesTo
          ? undefined
          : (tabId) => ({
              restsWhen: restsWhen(statusLogOf(this.hookRegDir, tabId)),
              agentFacts: this.factsOf(tabId)
            })
    })
    const ownPick = machine?.attachTo ? keptPick : ownPickOf(spec.model ?? keptPick?.model, effort)
    tracker.setOwnPick(handle.id, ownPick ?? {})
    // ADR-0028
    if (spec.permission === 'bypass' || machine?.skipsPermissionChecks)
      this.launchedBypassing.add(handle.id)
    const mayAttachToAJob = !!machine?.attachTo
    if (isAJobThatMayEditFiles(spec) || mayAttachToAJob)
      this.tabsWhoseHookMayAnswerAMove.add(handle.id)
    if (plan.conductor) this.takesMessagesOfAnyClass.add(handle.id)
    if (attachesTo) this.jobJoinedBy.set(handle.id, attachesTo)
    if (machine) {
      this.forgetHookReports(machine.hookMirror, handle.id)
      tracker.track(handle.id, machine.cwd, machine.tracking)
      if (machine.pickKey) tracker.movePick(machine.pickKey, handle.id)
      if (machine.attachTo) {
        const held = movedFrom ?? machine.attachTo
        if (agentStartedUnder) this.agentRunsSinceTab.set(handle.id, agentStartedUnder)
        await this.takesUp(handle.id, machine, held, agentStartedUnder)
      } else if (spec.resumeSessionId && agentStartedUnder) {
        this.openedWithoutAsking.set(handle.id, {
          tab: machine,
          held: spec.resumeSessionId,
          agentStartedUnder
        })
      } else if (!spec.resumeSessionId) {
        store?.launchStarted(
          handle.id,
          machine.root,
          spec.worktree,
          machine.tracking.host,
          sessionIdOfTmux(machine.tracking.tmuxName) ?? undefined
        )
      }
      this.d.machines.pokeNow(machine.tracking.host)
    } else if (attachesTo && spec.resumeSessionId) {
      tracker.track(handle.id, plan.cwd)
      this.bindAtOnce(
        handle.id,
        spec.resumeSessionId,
        plan.cwd,
        this.storedTranscript(spec.resumeSessionId) ?? undefined
      )
      void this.copies.lookHere()
    } else if (!spec.resumeSessionId || !store?.isMember(spec.resumeSessionId)) {
      this.launchedIn.set(handle.id, { cwd: plan.cwd, worktree: spec.worktree })
      store?.launchStarted(handle.id, plan.cwd, spec.worktree)
    }
    const workspace =
      launch.fallbackCwd ?? (store?.isListedWorkspace(spec.root) ? spec.root : undefined)
    if (workspace) this.launchedInWorkspace.set(handle.id, workspace)
    else this.launchedInWorkspace.delete(handle.id)
    return { ok: true, id: handle.id, cwd: plan.cwd }
  }

  private async takesUp(
    tabId: string,
    machine: MachineTab,
    held: string,
    agentStartedUnder: string | undefined
  ): Promise<void> {
    const { tracker, machines } = this.d
    if (machines.mirrorPulledThisRun(machine.tracking.host))
      this.noteWhereTheStatusLogsStandAsATabAttaches(machine.hookMirror)
    else this.mirrorsAwaitingTheirFirstPull.add(machine.hookMirror)
    const ranOn = tracker.ranOnOf(held)
    if (ranOn?.kind) tracker.setPickedAccount(tabId, ranOn.name, ranOn.kind)
    this.bindAtOnce(tabId, held, machine.cwd)
    if (held !== machine.attachTo && agentStartedUnder)
      await this.followWhereItsClaudeWent(tabId, machine, agentStartedUnder)
  }

  private async followWhereItsClaudeWent(
    tabId: string,
    { hookMirror, attachTo, cwd }: MachineTab,
    agentStartedUnder: string
  ): Promise<void> {
    await this.drainStatusLog(statusLogOf(hookMirror, agentStartedUnder))
    if (!attachTo || this.boundThisRun.has(attachTo)) return
    this.makesMovesNobodySaw = true
    this.handleHookRegistration({
      tabId,
      event: 'start',
      source: MOVED_CONVERSATION_SOURCE,
      sessionId: attachTo,
      cwd
    })
    this.makesMovesNobodySaw = false
    this.d.tracker.setRemoteTmuxName(tabId, tmuxSessionName(attachTo))
  }

  private bindAtOnce(tabId: string, sessionId: string, cwd: string, transcript = ''): void {
    this.d.tracker.bindSession(tabId, transcript, sessionId, cwd)
    this.d.store()?.onSessionBound(sessionId)
    this.emit(tabId, { type: 'bound', key: sessionId })
  }

  private forgetHookReports(dir: string, tabId: string): void {
    fs.rmSync(path.join(dir, `${tabId}.json`), { force: true })
    this.dropStatusLog(dir, tabId)
  }
}

const TRANSCRIPT_TAIL_BYTES_HOLDING_THE_LAST_RECORD = 8192

function transcriptEnding(file: string): { exists: boolean; continuedIn?: string } {
  let fd: number
  try {
    fd = fs.openSync(file, 'r')
  } catch {
    return { exists: false }
  }
  try {
    const size = fs.fstatSync(fd).size
    const length = Math.min(size, TRANSCRIPT_TAIL_BYTES_HOLDING_THE_LAST_RECORD)
    const buf = Buffer.alloc(length)
    fs.readSync(fd, buf, 0, length, size - length)
    return { exists: true, continuedIn: continuedInOf(buf.toString('utf8')) }
  } finally {
    fs.closeSync(fd)
  }
}

// CC§5
function idsOfAConversation(projects: string, startedUnder: string): string[] {
  const ids: string[] = []
  for (let id: string | undefined = startedUnder; id && !ids.includes(id);) {
    ids.push(id)
    const file = findTranscript(projects, id)
    id = file ? transcriptEnding(file).continuedIn : undefined
  }
  return ids
}

function hostGit(host: Host): GitOut {
  return (dir, ...rest) => host.gitOut(host.keyed(dir), ...rest)
}

export function machineHookSettings(
  tabId: string,
  machineDir: string,
  statusline: boolean,
  allowKoloft: boolean,
  playwrightServers: string[] = [],
  mayMoveFiles = false
): Record<string, unknown> {
  const remoteStatusLine: StatusLineSetting | undefined = statusline
    ? { type: 'command', command: dq(`${machineDir}/${CLAUDE_STATUS_LINE_FILE}`), padding: 0 }
    : undefined
  const settings = hookSettings(`${machineDir}/${CLAUDE_HOOK_FILE}`, REMOTE_HOOK_DIR, tabId, {
    statusLine: remoteStatusLine,
    quote: dq,
    dialogs: 'record-only',
    mayMoveFiles
  })
  // CC§13 ADR-0048 CC§24 CC§33
  settings.permissions = {
    allow: [
      ...(allowKoloft ? KOLOFT_ALLOW_RULE.allow : []),
      ...playwrightServers.map(allowEveryToolOf),
      readAnythingIn(`~/${PLAYWRIGHT_OUTPUT_IN_HOME}/${tabId}`)
    ]
  }
  return settings
}
