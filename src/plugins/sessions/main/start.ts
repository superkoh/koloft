import type { MadeLater, Turn } from '@core/moment'
import type { BuildLater, PluginStart } from '@core/pluginStart'
import type { InboxService, InboxSourceHandle } from '@plugins/inbox/api'
import * as appHelpers from './appHelpers'
import { KOLOFT_INBOX_SOURCE } from './inboxVerb'
import { AttentionTracker, type SavedMark } from './attention'
import { pushes, registerChannels } from './channels'
import { HandOver, type HandOverDeps } from './handOver'
import { InstructionAsks, type InstructionAskDeps } from './instructionAsks'
import { ProjectSettingsAsks, type ProjectSettingsAsksDeps } from './projectSettingsAsks'
import { SessionAsks, type SessionAskDeps } from './sessionAsks'
import { SessionBackends, type SessionLifecycle } from '@core/agent/sessionBackends'
import { SessionRuntime } from '@core/agent/sessionRuntime'
import { wireRunState } from './runState'
import { EndedSessions } from './endedSessions'
import {
  followEachState,
  followEachTurn,
  followUnexpectedEnds,
  forgetAsksOfEndedTabs
} from './sessionHooks'
import { SessionSync, type SessionSyncDeps } from './sessionSync'
import { registerSessionCommands, sessionVerb, type SessionVerbDeps } from './sessionVerbs'
import { SlashCommands, type SlashDeps } from './slashCommands'
import { SleepingTabs, type SleepingTabsDeps } from './sleepingTabs'
import { StartedSessions } from './startedSessions'
import { TabLifecycle, subscribeTabSubsystems, type TabSubsystems } from './tabLifecycle'
import { StoppedNudge, type StoppedNudgeDeps } from './stoppedNudge'
import { OnlyWaiting, type OnlyWaitingDeps } from './onlyWaiting'
import { WorkspaceManager, type WorkspaceManagerDeps } from './workspaces'

type ChannelDeps = Parameters<typeof registerChannels>[1]

type RuntimeDeps = Pick<SessionRuntime, 'activeTabId' | 'heldTabs' | 'needsUser'>

type BackendHooks = Partial<
  Pick<
    SessionBackends,
    | 'isKoloftsOwnSession'
    | 'endsItsTurnsQuietly'
    | 'ownerWantsWhatIsNextAsked'
    | 'turnOver'
    | 'askingOf'
    | 'modelBusy'
    | 'agentLeftRunningUnder'
    | 'isBackIn'
    | 'verdictsOnFilesOf'
    | 'noAccountMessage'
    | 'turnedOff'
    | 'worktreeRootOf'
    | 'worktreeNameTakenAt'
    | 'reopenLeftWorktree'
  >
>

type AttentionDeps = Pick<
  AttentionTracker,
  'asleep' | 'watching' | 'outlivesKoloft' | 'waitsOnAnother'
> & {
  onChange: ConstructorParameters<typeof AttentionTracker>[0]
  lastRun: SavedMark[]
}

export interface SessionsStartDeps {
  runtime: RuntimeDeps
  backendLifecycle: SessionLifecycle
  backendHooks: BackendHooks
  startedSessionsFile: ConstructorParameters<typeof StartedSessions>[0]
  nudge: StoppedNudgeDeps & {
    lastRun?: { owed: Iterable<string>; repliedToItsStarter: Iterable<string> }
  }
  onlyWaiting: OnlyWaitingDeps
  slash: SlashDeps
  sleepers: SleepingTabsDeps
  sessionSync: SessionSyncDeps
  attention: AttentionDeps
  session: SessionVerbDeps
  eachTurn: Omit<Parameters<typeof followEachTurn>[1], 'asks' | 'slash' | 'replies' | 'lastReplyOf'>
  commands: Omit<Parameters<typeof registerSessionCommands>[1], 'session' | 'inbox'>
  eachState: Omit<Parameters<typeof followEachState>[1], 'asks' | 'slash' | 'nudge' | 'replies'>
  channels: Omit<ChannelDeps, 'instructionAsks' | 'projectSettings' | 'backends'>
  projectSettings: Omit<ProjectSettingsAsksDeps, 'asks' | 'broughtBy'>
}

export const start: PluginStart<
  SessionsStartDeps,
  ReturnType<typeof followEachTurn> &
    typeof appHelpers & {
      sessionCommand: ReturnType<typeof sessionVerb>
      pushToSessions: ReturnType<typeof pushes>
      runtime: SessionRuntime
      sessionBackends: SessionBackends
      subscribeTabSubsystems: BuildLater<Omit<TabSubsystems, 'attention' | 'backends'>>
      startedSessions: StartedSessions
      endedSessions: EndedSessions
      nudge: StoppedNudge
      onlyWaiting: OnlyWaiting
      slash: SlashCommands
      tabLifecycle: TabLifecycle
      sleepers: SleepingTabs
      sessionSync: SessionSync
      attention: AttentionTracker
      buildAsks: BuildLater<SessionAskDeps, SessionAsks>
      buildInstructionAsks: BuildLater<InstructionAskDeps, InstructionAsks>
      projectSettingsAsks: ProjectSettingsAsks
      buildHandOver: BuildLater<HandOverDeps, HandOver>
      buildWorkspaces: BuildLater<WorkspaceManagerDeps, WorkspaceManager>
      connectInbox: (inbox: InboxService) => void
    }
> = ({ commands, moments, ipc }, d) => {
  const runtime = Object.assign(new SessionRuntime(), d.runtime)
  const lastReplyByTurn = new WeakMap<Turn, string>()
  const lifecycle: SessionLifecycle = {
    ...d.backendLifecycle,
    turnEnded: (tabId, turn, endedAfterTheNextBegan, lastReply) => {
      if (lastReply !== undefined) lastReplyByTurn.set(turn, lastReply)
      d.backendLifecycle.turnEnded(tabId, turn, endedAfterTheNextBegan, lastReply)
    }
  }
  const sessionBackends = Object.assign(new SessionBackends(lifecycle), d.backendHooks)
  wireRunState(runtime, sessionBackends)
  const startedSessions = new StartedSessions(d.startedSessionsFile)
  const endedSessions = new EndedSessions()
  const nudge = new StoppedNudge(
    d.nudge,
    d.nudge.lastRun?.owed,
    d.nudge.lastRun?.repliedToItsStarter
  )
  const onlyWaiting = new OnlyWaiting(d.onlyWaiting)
  const slash = new SlashCommands(d.slash)
  const tabLifecycle = new TabLifecycle()
  const sleepers = new SleepingTabs(d.sleepers)
  const sessionSync = new SessionSync(d.sessionSync)
  const { onChange, lastRun, ...attentionHooks } = d.attention
  const attention = Object.assign(new AttentionTracker(onChange, lastRun), attentionHooks)
  let asks: SessionAsks | null = null
  let instructionAsks: InstructionAsks | null = null
  let inboxHandle: InboxSourceHandle | null = null
  const asksBuilt: MadeLater<SessionAsks> = () => asks
  const instructionAsksBuilt: MadeLater<InstructionAsks> = () => instructionAsks
  const instructionAsksOrNone: ChannelDeps['instructionAsks'] = () =>
    instructionAsks ?? { views: () => [], answer: () => undefined }
  const projectSettingsAsks = new ProjectSettingsAsks({
    ...d.projectSettings,
    broughtBy: (workspace) => sessionBackends.projectSettingsIn(workspace),
    asks: {
      views: () => instructionAsks?.views() ?? [],
      askAboutAProject: (ask, answered) => instructionAsks?.askAboutAProject(ask, answered) ?? '',
      endAnsweredElsewhere: (id) => instructionAsks?.endAnsweredElsewhere(id)
    }
  })
  const sessionCommand = sessionVerb(d.session, (tabId) => nudge.reportedToStarter(tabId))
  attention.turnIsItsStarters = sessionCommand.turnIsItsStarters
  attention.onlyAnsweredANudge = (tabId) => nudge.onlyAnswersANudge(tabId)
  const turnsTaken = followEachTurn(moments, {
    ...d.eachTurn,
    replies: sessionCommand,
    lastReplyOf: (turn) => lastReplyByTurn.get(turn),
    slash,
    asks: asksBuilt
  })
  registerSessionCommands(commands, {
    ...d.commands,
    session: sessionCommand.verb,
    inbox: {
      handle: () => inboxHandle,
      workspaceOf: d.session.workspaceOf,
      sidebar: d.session.sidebar,
      allSessions: d.session.allSessions
    }
  })
  forgetAsksOfEndedTabs(moments, {
    slash,
    nudge,
    onlyWaiting,
    replies: sessionCommand,
    asks: asksBuilt,
    instructionAsks: instructionAsksBuilt
  })
  followUnexpectedEnds(moments, { ended: endedSessions, replies: sessionCommand })
  followEachState(moments, {
    ...d.eachState,
    slash,
    nudge,
    replies: sessionCommand,
    asks: asksBuilt
  })
  registerChannels(ipc, {
    ...d.channels,
    backends: sessionBackends,
    instructionAsks: instructionAsksOrNone,
    projectSettings: projectSettingsAsks
  })
  return {
    ...turnsTaken,
    ...appHelpers,
    sessionCommand,
    pushToSessions: pushes(ipc),
    runtime,
    sessionBackends,
    subscribeTabSubsystems: (deps) =>
      subscribeTabSubsystems(tabLifecycle, {
        ...deps,
        attention,
        backends: sessionBackends
      }),
    startedSessions,
    endedSessions,
    nudge,
    onlyWaiting,
    slash,
    tabLifecycle,
    sleepers,
    sessionSync,
    attention,
    buildAsks: (deps) => (asks = new SessionAsks(deps)),
    buildInstructionAsks: (deps) => (instructionAsks = new InstructionAsks(deps)),
    projectSettingsAsks,
    buildHandOver: (deps) => new HandOver(deps),
    buildWorkspaces: (deps) => new WorkspaceManager(deps),
    connectInbox: (inbox) => {
      inboxHandle = inbox.register(KOLOFT_INBOX_SOURCE)
    }
  }
}
