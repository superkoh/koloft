import path from 'path'
import type { SearchSnippet } from '@shared/types'
import type { StartAgent } from '../../../main/agentServices'
import { saidFile, seedHandedOverOwnerWords } from '../../../main/hookFiles'
import { writeStandingFiles } from '../../../main/standingInstructions'
import { SavedUsage } from '../../../main/savedUsage'
import { loadSettings } from '../../../main/settings'
import { statusLineSetting } from '../../../main/statuslineParts'
import { installThen } from '../../../main/toolInstall'
import { problemOf } from '../../../main/remote/ssh'
import { agent } from '../agent'
import { ClaudeBackend, machineHookSettings, type ClaudeBackendDeps } from './backend'
import { settingsFilesNamedByJobs } from './backgroundCopies'
import { ClaudeDialogWatch } from './claudeDialogWatch'
import { ClaudeProgram } from './claudeProgram'
import { aMomentLaterForAMove } from './jobMoves'
import { CLAUDE_INSTALL_COMMAND, claudeAccountsOf } from './claudeAccounts'
import { pickMachineAccount } from './claudeAccountEnv'
import { claudeCatalog, ownersClaudePlaywrightMcp } from './claudeCatalog'
import { claudeTools } from './claudeShim'
import { claudeMachinePackage } from './claudeMachinePackage'
import { claudeHeartbeat, machineTmpFrom } from './machineTmp'
import { toolShellsSaid } from './machineToolShells'
import { claudeSearch, claudeUsage } from './claudeUsage'
import { mirrorProjectsRoot } from './claudeMirror'
import {
  LIVE_CLAUDES_WITH_THEIR_START_ON_A_MACHINE_SH,
  whenMessagingSocket,
  whenMessagingSocketOnMachine
} from './claudeSessionRegistry'
import {
  leaveBesideFirstPrompt,
  writeClaudeHookScript,
  writeConductorMarker,
  writeTabHookSettings
} from './claudeHooks'
import { writeLineInTurn } from './crossSessionMessage'
import { ClaudeSessionStore, liveSessionsOf } from './claudeSessionStore'
import { PROJECTS_ROOT, SessionTracker } from './sessionTracker'
import { WorkAtRest } from './workAtRest'
import createTranscriptSearchWorker from './transcriptSearchWorker?nodeWorker'

const leavesNothingToCleanUp = (): void => {}

export const start: StartAgent = (koloft) => {
  const { userData, pty, testedVersions } = koloft
  let store: ClaudeSessionStore | null = null
  let backend: ClaudeBackend | undefined
  let sayToast: (message: string) => void = console.error
  let quitting = false
  const program = new ClaudeProgram({
    userData,
    list: testedVersions,
    say: (message) => sayToast(message)
  })
  testedVersions.afterEachRead(
    (listChanged) =>
      void program.followTheTestedVersions(listChanged, {
        isUsed: () => koloft.isTurnedOn(agent.id) && !!backend?.hasSessions(),
        isEnding: () => quitting
      })
  )
  const loaded = (): ClaudeBackend => {
    if (!backend) throw new Error('Claude Code sessions did not load')
    return backend
  }
  let hookScript = ''
  let settingsDir = ''
  let shimRegDir = ''
  const tracker = new SessionTracker(koloft.runtime)
  const dialogs = new ClaudeDialogWatch({
    watchedProcess: (tabId) => pty.get(tabId),
    reply: (tabId, text) => pty.write(tabId, text),
    dialogShown: aMomentLaterForAMove(
      (tabId, onScreen) => koloft.runtime.showDialog(tabId, onScreen),
      (tabId) => !!backend?.itsHookMayAnswerAMove(tabId)
    ),
    closed: (tabId, stateAfter) => {
      koloft.dialogClosed(tabId)
      if (stateAfter === 'working') tracker.dialogAnswered(tabId)
    },
    box: (tabId, words) => backend?.boxShows(tabId, words)
  })
  tracker.pidOf = (tabId) => pty.pidOf(tabId)
  tracker.ranOnOf = (id) => koloft.homeAccounts.sessionAccounts()?.of(agent.id, id)
  tracker.dialogJustClosed = (tabId) => dialogs.justClosedADialog(tabId)
  const workAtRest = new WorkAtRest(path.join(userData, 'claude-work-at-rest.json'))
  tracker.atRestBeforeThisRun = (sessionId) => workAtRest.of(agent.id, sessionId)
  const savedUsage = new SavedUsage(path.join(userData, 'usage-snapshots.json'))
  const { pickForLaunch, pickedAccountEnv, accounts } = claudeAccountsOf({
    ptyMgr: pty,
    usageViews: koloft.homeAccounts.usageViews,
    viewKey: koloft.homeAccounts.viewKey,
    accountViews: koloft.homeAccounts.accountViews,
    pushAccounts: koloft.pushAccounts,
    notifyExpired: (name) => koloft.notifyExpired(name, agent.name),
    signInChanged: koloft.signInChanged,
    savedUsage,
    tracker,
    sessionAccounts: {
      of: (id, sessionId) => koloft.homeAccounts.sessionAccounts()?.of(id, sessionId)
    },
    claudeBackend: {
      picked: (tabId, skipFlag) => loaded().picked(tabId, skipFlag),
      forgetAvailability: () => loaded().forgetAvailability(),
      isInstalled: () => program.isInstalled(),
      envForAOneShot: () => program.envForAOneShot()
    },
    loginEnvReady: koloft.loginEnvReady,
    cronTestMs: koloft.cronTestMs,
    setupLine: koloft.setupLine,
    installThen,
    installStarted: koloft.installStarted,
    installTabOf: koloft.installTabOf,
    signInsWithoutATab: koloft.signInsWithoutATab
  })

  return {
    main: {
      id: agent.id,
      installCommand: () => CLAUDE_INSTALL_COMMAND,
      oneShotTarget: async (model) => {
        const env = await pickedAccountEnv()
        if (!env) return null
        const binary = pty.shimDir ? path.join(pty.shimDir, 'claude') : 'claude'
        return {
          binary,
          env: { ...env, ...(await program.envForAOneShot()) },
          model,
          done: leavesNothingToCleanUp
        }
      },
      catalog: claudeCatalog,
      tools: claudeTools,
      machinePackage: claudeMachinePackage,
      heartbeat: claudeHeartbeat,
      accounts,
      usage: claudeUsage(() => store, PROJECTS_ROOT),
      search: claudeSearch(
        () => store,
        (files, term, found) => {
          // PLATFORM§4
          const worker = createTranscriptSearchWorker({ workerData: { files, term } })
          worker.on('message', (hit: { id: string; snippet: SearchSnippet }) =>
            found(hit.id, hit.snippet)
          )
          worker.on('error', (error) => console.error('[koloft] session search failed', error))
          return {
            done: new Promise((resolve) => worker.once('exit', () => resolve())),
            stop: () => void worker.terminate()
          }
        }
      ),
      tabFilesItsStoppedJobsStartFrom: settingsFilesNamedByJobs,
      terminalSaid: (tabId, data) => dialogs.data(tabId, data),
      terminalEnded: (tabId) => dialogs.forget(tabId),
      machineChanged: (host) => tracker.fillMachineScratchpads(host),
      heartbeatAnswered: (host, said, at) => {
        tracker.toolShellsOnMachineSaid(host, said && toolShellsSaid(said), at)
        if (store) backend?.copies.heardFromMachine(host, said)
      }
    },
    appReady: (ready) => {
      hookScript = writeClaudeHookScript(ready.hookDir)
      settingsDir = ready.settingsDir
      shimRegDir = ready.shimRegDir
    },
    sessions: (k) => {
      sayToast = k.stored.error
      const regDir = k.stored.hookRegDir
      tracker.leftBehind = k.leftBehind
      tracker.machineTmp = (host) => machineTmpFrom(k.machines.heartbeatSaid(host, agent.id))
      tracker.realFilesOn = k.stored.realFilesOn
      const koloftPrompt = (quietTurnEnds?: boolean): string =>
        k.stored.koloftPrompt(agent.id, quietTurnEnds)
      const hookSettings: ClaudeBackendDeps['hookSettings'] = (
        tabId,
        allowKoloft,
        conductor,
        playwrightServers,
        claude
      ) => {
        const statusline = k.builtInStatusLine()
        return writeTabHookSettings(
          { hookScript, settingsDir, regDir, userData },
          tabId,
          statusline ? statusLineSetting(statusline) : undefined,
          allowKoloft,
          conductor,
          playwrightServers,
          claude
        )
      }
      // CC§11
      const liveRegistryOn = async (host: string): Promise<string> => {
        const r = await k.machines
          .machine(host)
          .sh(LIVE_CLAUDES_WITH_THEIR_START_ON_A_MACHINE_SH, [])
        if (r.code !== 0) throw new Error(problemOf(r))
        return r.stdout.toString('utf8')
      }
      const built = new ClaudeBackend({
        pty,
        tracker,
        hosts: k.hosts,
        store: () => store,
        showsDialogsClosing: (tabId) => dialogs.showsDialogsClosing(tabId),
        screenLines: k.screenLines,
        notice: k.notice,
        program,
        launchHere: {
          claudeIn: (folder) => program.forATabIn(folder),
          writeConductorMarker: (tabId, role) => writeConductorMarker(regDir, tabId, role),
          handOverOwnerWords: (tabId, words) =>
            seedHandedOverOwnerWords(saidFile(regDir, tabId), words),
          leaveBesideFirstPrompt: (tabId, text) => leaveBesideFirstPrompt(regDir, tabId, text),
          writeStandingFiles: (tabId, standing) => writeStandingFiles(regDir, tabId, standing),
          koloftPrompt,
          agentPlugin: () => (k.agentTools.enabled() ? k.agentTools.pluginFolder() : undefined),
          docsPlugin: k.docsPluginFolder,
          assistOf: k.assistOf,
          pastedPicturesDir: k.pastedPicturesDir
        },
        launchOnMachine: {
          realPath: k.machines.realPath,
          settings: () => ({
            skipPermissions: k.skipPermissions(),
            browserControl: loadSettings().browserControl
          }),
          pickAccount: (launchKey, resumeSessionId) =>
            pickMachineAccount(() => pickForLaunch(launchKey, resumeSessionId)),
          noAccountMessage: () => k.stored.noAccountMessage(agent.id),
          ownCopy: () => program.wantedOnAMachine(),
          agentTools: k.agentTools.enabled,
          koloftPrompt,
          docsWritingOn: k.docsWritingOn,
          hookSettings: (tabId, dir, allowKoloft, playwrightServers, mayMoveFiles) =>
            machineHookSettings(
              tabId,
              dir,
              !!k.builtInStatusLine(),
              allowKoloft,
              playwrightServers,
              mayMoveFiles
            )
        },
        liveRegistryOn,
        remoteTargets: k.machines.targets,
        sessionRebound: k.sessionRebound,
        sessionTheTabHeld: k.sessionTheTabHeld,
        rowsChanged: () => k.stored.changed(),
        machines: k.machines,
        workspaceInstructions: k.stored.workspaceInstructions,
        keptPickOf: (sessionId) => koloft.keptPickOf(agent.id, sessionId),
        userData: () => userData,
        setupLine: k.machines.setupLine,
        hookSettings,
        playwrightMcp: async (cwd) =>
          loadSettings().browserControl ? ownersClaudePlaywrightMcp(cwd) : [],
        resumeProbes: k.resumeProbes,
        worktreesBeingPrepared: k.stored.worktreesOfEveryAgent.preparing,
        events: k.stored.events,
        messaged: k.messaged,
        sentItself: k.sentItself,
        error: k.stored.error,
        tellFromKoloft: k.tellFromKoloft,
        isKoloftsOwnSession: k.isKoloftsOwnSession,
        messages: {
          writeLineInTurn,
          remoteControlDir: k.machines.controlDir,
          sessionOfTab: k.sessionOfTab,
          liveClaudeRegistryOn: liveRegistryOn,
          whenMessagingSocket,
          whenMessagingSocketOnMachine,
          noteKoloftSent: k.noteKoloftSent,
          handedOverAgain: k.handedOverAgain,
          mayNotHaveArrived: k.mayNotHaveArrived
        }
      })
      backend = built
      return {
        backend: built,
        registered: () => {
          tracker.on('turn-ended', ({ tabId, ...ended }) =>
            k.stored.events(tabId, { type: 'turn-ended', ...ended })
          )
          tracker.on('update', () => {
            k.stored.changed()
            built.noteFactsForTheNextKoloft()
            workAtRest.note(tracker.workAtRest())
          })
          tracker.on('relocated', (moved) => k.relocated(moved))
          tracker.on('tool-done', ({ tabId, ...call }) => k.toolDone(tabId, call))
          tracker.on('browser-ask', ({ tabId }) => built.asksChanged(tabId))
          tracker.on('waits-no-more', ({ tabId }) => built.tabWaitsNoMore(tabId))
          tracker.on('did', ({ tabId, what }) => k.stored.events(tabId, { type: 'did', what }))
          tracker.on('command-output', ({ tabId, ...output }) => k.commandOutput(tabId, output))
          tracker.on('command-ran-locally-or-unknown', ({ tabId }) =>
            built.sendItsTaskAgainUnlessATurnBegan(tabId)
          )
          built.watchShimRegistrations(shimRegDir)
          built.watchLocalHooks(regDir)
        }
      }
    },
    workspacesBuilt: (w) => {
      store = new ClaudeSessionStore({
        projectsRoot: PROJECTS_ROOT,
        headCache: {
          file: path.join(userData, 'transcript-heads.json'),
          version: koloft.appVersion
        },
        remoteProjectsRoot: (host) => mirrorProjectsRoot(userData, host),
        pinnedPaths: w.pinnedPaths,
        listedPaths: w.listedPaths,
        remoteTargets: w.remoteTargets,
        kept: w.kept,
        rereadRows: w.rereadRows,
        rereadGrownRows: w.rereadGrownRows,
        runningBindings: w.runningBindings,
        remoteRunning: w.remoteRunning,
        sessionsOnDiskOrRunning: w.sessionsOnDiskOrRunning,
        memberDropped: w.memberDropped,
        liveSessions: () => liveSessionsOf(tracker)
      })
      store.start()
      backend?.copies.watch()
    },
    workspacesRescanned: () => backend?.watchRemoteHookMirrors(),
    quitting: () => {
      quitting = true
      store?.dispose()
      savedUsage.flushSync()
      workAtRest.flushSync()
    }
  }
}
