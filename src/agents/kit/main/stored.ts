import type { ResumePlan } from '@shared/types'
import { NOT_IN_THE_BACKGROUND } from '@shared/backgroundItem'
import { hostOf, isRemoteKey } from '@shared/remoteKey'
import { runsItsProgramOnThisMac } from '@shared/sessionBackend'
import type { SessionBackend } from '@core/agent/sessionBackends'
import type { AgentAsks } from '@core/agent/ask'
import { hostOfKey, type HistoryEntry, type StoredRun, type StoredSessions } from './storedSessions'
import { planResume, resumeFailed, type ResumeProbes } from '../../../main/resumePlan'
import { rowsKeptInMemory } from './rowsKeptInMemory'

export function storedBackend<R extends StoredRun, H extends HistoryEntry, P>(
  sessions: StoredSessions<R, H, P>,
  resumeProbes: ResumeProbes,
  own: Pick<
    SessionBackend,
    | 'accountUsable'
    | 'trustsFolder'
    | 'projectSettingsIn'
    | 'toldBesidesTheWorkspace'
    | 'turns'
    | 'peerNames'
    | 'runningElsewhere'
    | 'worktreeExitWatch'
    | 'send'
    | 'mightNotTakeAMessageNow'
    | 'handOverLaunch'
    | 'showsAPanel'
    | 'queueDrained'
    | 'stopBackground'
    | 'takeBack'
  > &
    AgentAsks,
  leftBehind: (sessionId: string) => boolean,
  machineProbes?: (cwd: string) => ResumeProbes
): SessionBackend {
  return {
    id: sessions.id,
    recoversWorktrees: true,
    availability: () => sessions.availability(),
    forgetAvailability: () => sessions.forgetAvailability(),
    list: () => sessions.list(),
    turnsInOrder: (key, n) => sessions.readTurnsInOrder(key, n),
    historyRows: async (workspacePath) =>
      !(await sessions.availability()).available &&
      runsItsProgramOnThisMac(sessions.id, hostOf(workspacePath))
        ? []
        : sessions.historyRows(workspacePath),
    create: async (spec) => ({ ok: true, ...(await sessions.launch(spec)) }),
    resume: async (req) => {
      try {
        return { ok: true, kind: sessions.id, ...(await sessions.resume(req)) }
      } catch (error) {
        return resumeFailed(error)
      }
    },
    resumePlan: async (key): Promise<ResumePlan> => {
      await sessions.previousRunEnding(key)?.catch(() => undefined)
      const cwd = await sessions.cwdOfTheTabHolding(key)
      if (cwd !== undefined) return { action: 'direct', cwd }
      if (await own.runningElsewhere(key)) return { action: 'unavailable', reason: 'running' }
      if (!sessions.findRow(key)) {
        const host = hostOfKey(key)
        if (!host) await sessions.refreshHistory()
        else {
          const listed = await sessions.relistMachine(host)
          if (listed !== true) return { action: 'unavailable', reason: listed }
        }
      }
      const row = sessions.findRow(key)
      const onMachine = !!row && isRemoteKey(row.cwd)
      const probes = onMachine ? machineProbes?.(row.cwd) : resumeProbes
      if (!probes) return { action: 'unavailable', reason: 'not-found' }
      return planResume(row, probes, row?.worktreeState?.worktreePath)
    },
    hasTab: (tabId) => sessions.hasTab(tabId),
    workspaceOfTab: (tabId) => sessions.workspaceOfTab(tabId),
    tabsIn: (workspace) => sessions.tabsIn(workspace),
    aliveTabFor: (key) => sessions.aliveTabFor(key),
    runningBindings: () => sessions.runningBindings(),
    stop: (tabId, restarting) => sessions.stop(tabId, undefined, restarting),
    archive: (key) => sessions.archive(key),
    adopt: (keys) => sessions.adopt(keys),
    worktreeRecords: sessions.worktrees.records,
    transcriptExists: (key) => sessions.transcriptExists(key),
    transcriptPlaces: (key) => sessions.transcriptPlaces(key),
    permissionAResumeKeeps: (key) => sessions.permissionAResumeKeeps(key),
    observe: (tabId, event) => sessions.observe(tabId, event),
    occupantOf: (dir) => sessions.occupantOf(dir),
    workStillRunning: async (tabId) => {
      const sessionId = sessions.sessionIdOf(tabId)
      return sessions.worksUnseen(tabId) || (!!sessionId && leftBehind(sessionId))
    },
    tabExited: ({ tabId, exitCode, signal, unexpected }) =>
      sessions.stop(tabId, signal || (unexpected && exitCode === 0) ? -1 : exitCode),
    leftSomeRunningWithNoTab: () => sessions.leftSomeRunningWithNoTab(),
    quitWaitsForIt: (endsToo) => sessions.hasProcesses(endsToo),
    endBeforeQuit: (endsToo) => sessions.stopAll(endsToo),
    flushSync: () => sessions.store.flushSync(),
    beforeWorkspaceRemoved: async (workspace) => {
      const tabs = new Set(
        sessions
          .rows(workspace)
          .filter((r) => r.running || r.pending)
          .map((r) => (r.pending ? r.id : sessions.aliveTabFor(r.id)))
          .filter((id): id is string => !!id)
      )
      await Promise.all([...tabs].map((id) => sessions.stop(id)))
    },
    showsPromptBeforeBind: (tabId) => sessions.showsPromptBeforeBind(tabId),
    sessionGone: (key) => sessions.threadGone(key),
    noticeRemoteExits: (host, sessionIds) => sessions.noticeRemoteExits(host, sessionIds),
    mirrorPulled: (host) => sessions.mirrorPulled(host),
    foldersToMirrorFrom: (host, landing) => sessions.foldersToMirrorFrom(host, landing),
    tmuxOfTab: (tabId) => sessions.tmuxOfTab(tabId),
    tabOfTmuxSession: (host, name) => sessions.tabOfTmuxSession(host, name),
    machineOfTab: (tabId) => sessions.machineOfTab(tabId),
    machinesWithTabs: () => sessions.machinesWithTabs(),
    sessionsRunningOnTheMachine: (workspace) => sessions.sessionsRunningOnTheMachine(workspace),
    endOnTheMachine: (host, key) => sessions.endOnTheMachine(host, key),
    goneFromTheMachine: (host, key) => sessions.goneFromTheMachine(host, key),
    ...rowsKeptInMemory(sessions),
    // ADR-0028
    permissionClass: (tabId) => (sessions.launchedBypassingChecks(tabId) ? 'bypass' : 'prompting'),
    ownerWordsItQuotes: () => null,
    accountItPicked: (tabId) => sessions.accountPickedFor(tabId),
    stopInBackground: async () => NOT_IN_THE_BACKGROUND,
    ...own
  }
}
