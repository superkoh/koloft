import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  protocol,
  dialog,
  session,
  shell,
  powerMonitor,
  screen,
  Notification,
  webContents
} from 'electron'
import { stopsWhatRestsWithoutKoloftAfterMs } from './terminals/restsAfter'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { pathToFileURL } from 'url'
import { Worker } from 'worker_threads'
import { anotherLiveInstanceOwns, PtyManager, tabInstancePid, type PtyHandle } from './ptyManager'
import { adoptableTabs, shellsComingBack } from './tabInventory'
import { allowCrashReload } from './crashGuard'
import { TerminalOutput } from './flowControl'
import { startTerminalHost, TerminalHost, type TerminalBack } from './terminals/terminalHost'
import { keyOfTheTerminalHosts } from './accounts'
import { commandsRunIn, quitQuestion } from './quitQuestion'
import { SkipAsksQuestion } from './skipAsksQuestion'
import { browserControlPathOf } from './tabPass'
import { shippedNode, terminalHostProgram, usageScanProgram } from './shippedFiles'
import type { MachineReach, ModeClass } from '@core/agent/sessionBackends'
import type { TreeIo } from './sessionWorktrees'
import { sharedProcessTable, type ProcessTable } from './processTable'
import { AGENT_STARTS } from '@agents/starts'
import { sessionsOfEach, type KoloftSessions, type StartedAgent } from './agentServices'
import { terminalSignInsOf } from './terminalSignIn'
import { SignInsWithoutATab } from './signInsWithoutATab'
import type { SessionEvent } from '@shared/sessionEvent'
import { askWiring } from './askWiring'
import {
  OpenTabsFile,
  openTabsNow,
  readOpenTabs,
  restorePlan,
  type OpenTab,
  type OpenTabs
} from './openTabs'
import { SessionAccounts } from './sessionAccounts'
import { SessionOwnPicks } from './sessionOwnPicks'
import { folderOnOneOf, OpenSessionsOnThings, type TabOfASession } from './sessionsOnThings'
import { BackgroundFile, landWhatIsOnItsWayNow } from './backgroundFile'
import {
  checkedOutBranchOf,
  repositoriesInFolder,
  worktreesOf,
  type AccountOnAServer
} from './checkedOutBranch'
import { carriesTheWorkOn, replacesTheConversation } from './hookRouting'
import { SessionsHeldByTabs } from './sessionsHeldByTabs'
import { skipSameSend } from './skipSameSend'
import { SavedUsage } from './savedUsage'
import { saveHomeUsage, withSavedHomeUsage, type HomeUsage } from './savedHomeUsage'
import {
  BACKEND_LABEL,
  backendIdOf,
  identityOf,
  notLoadedLine,
  talksWithItsOwnTool,
  effectiveBackend,
  turnedOffLine,
  SESSION_BACKENDS,
  signInFirstNotice
} from '@shared/sessionBackend'
import { listsModels, ownPickOf } from '@shared/sessionPicks'
import {
  checkModel,
  withTheEffortItsModelNames,
  type ModelCheck,
  type ModelFound
} from '@shared/modelCheck'
import type { LaunchNotice, ModelSetting, Notice } from '@shared/pickAgain'
import type { ModelAndEffort } from '@core/assistModels'
import { effortLabel } from '@shared/efforts'
import { BUTLER_OFF_ITS_AGENT_LOG, butlerStart } from '@shared/butlerStart'
import { butlerBackend, butlerBackends, butlerPickOn } from '@shared/assistPicks'
import { flushAttention, loadLastRunAttention, saveAttention } from './attentionFile'
import {
  flushPendingNudges,
  loadLastRunPendingNudges,
  savePendingNudges
} from './pendingNudgesFile'
import {
  route,
  routeHighInboxCard,
  dockBadgeTextFor,
  notificationTitle,
  type RouteDecision as OutletDecision
} from './notifyRouter'
import { EndedTogether } from './endedTogether'
import { setupShim } from './shim'
import { openDropTarget, type OpenDrop } from '@core/openDrop'
import { leaveForOS, openUrlExternally, osOpenFallback } from './osOpen'
import { enforceGuestAttach, isAppNavigation } from './browserSecurity'
import type { InstructionsVersion } from '@core/ownerInstructions'
import { formatRemoteKey, isRemoteKey, keyedOn, parseRemoteKey } from '@shared/remoteKey'
import { AGENT_SHIM_WAITS_MS } from '@core/command'
import {
  defaultControlDir,
  ensureControlDir,
  rsyncPull,
  listenOverSsh,
  masterCommandOutlivingKoloft,
  runMasterCommand,
  runSsh,
  runSshBytes,
  sshOptions
} from './remote/ssh'
import { sessionMessaging } from './sessionMessaging'
import {
  agentStartedUnder,
  attachedToAnAgentThatKeptRunning,
  carriedTabIds,
  markAttached,
  tabIdList
} from './tabIds'
import { BrowserTunnels } from './remote/browserTunnel'
import { anyFreeMacPort, macPortFree, PageForwards } from './remote/portForward'
import { remoteAnswerCommand, remoteShCommand } from './remote/install'
import {
  buildMachinePackage,
  POSIX_SHELL_FOR_REMOTE_LAUNCH_LINE,
  removeTabPackagesNoTabNeeds,
  utilShellLine,
  writeTabPassFile,
  type MachinePackage
} from './remote/launch'
import {
  browserForwardFile,
  machinePackageBase,
  pageForwardsFile,
  mirrorHookDir,
  remoteShellPidFile,
  REMOVE_THE_OWNER_ASLEEP_SWITCH_AN_OLDER_KOLOFT_LEFT,
  tabPackageDir
} from './remote/paths'
import { RemoteSync } from './remote/sync'
import { syncMirrorsOf } from './remote/syncMirrors'
import { machinePackageFiles } from './remote/machinePackageFiles'
import {
  CONNECTOR_PASTE_ASK_WAIT_MS,
  CONNECTOR_SETUP_VERB,
  CONNECTOR_WRITE_ASK_WAIT_MS,
  connectedFact,
  connectorsOf,
  type ConnectorSetupMode
} from '@core/connector'
import { releaseLock, takeLock } from '@core/instanceLock'
import { workspacePlace } from '@shared/workspaceName'
import { OWNER_TYPES_A_SECRET_WITHIN_MS } from './agentShim'
import { inboxSourcesOf } from '@core/inboxLine'
import {
  InboxLine,
  LINE_FIRST_LOOK_AFTER_MS,
  LINE_TICK_MS,
  connectorLineSource,
  lineScorer,
  type ConnectorLineDeps
} from './inboxLine'
import {
  CONNECTOR_FIRST_CHECK_AFTER_MS,
  CONNECTOR_SAME_ACCOUNT_CHECK_GAP_MS,
  ConnectorAccountChecks,
  ConnectorAccountStore,
  ConnectorCommandRouter,
  ConnectorInboxBridge,
  ConnectorRegistry,
  ConnectorSecretStore,
  ConnectorSetupHost,
  WriteAsks,
  createTestConnectorDefinition,
  filesOfSession,
  runtimePluginsWithTestConnector,
  testConnectorEnabled,
  pickSetupBackend,
  workspaceConnectorsPrompt,
  type PickSetupBackendResult
} from './connectors'
import { passwordsOn } from '@plugins/passwords/api'
import { agentsInLoginShell, sshEnvFromLogin } from './loginShell'
import { oncePerName, readJson, watchAndSweepJsonDrops } from './jsonDrops'
import { answerPickRequest } from './pickRequests'
import { setupStatusline } from './statusline'
import { setupPlaywrightCli } from './playwrightCli'
import {
  bundledGcm,
  bundledGhDir,
  linkOrUnlink,
  setupBundledGit,
  stepAsideForTheUsersGit
} from './bundledTools'
import {
  setFindAvailable,
  setKeepAwakeChecked,
  setSaveAvailable,
  setupAppMenu,
  setWorkbenchAvailable,
  type MenuShortcut
} from './menu'
import { applyKeepAwake } from './keepAwake'
import {
  approve as approveQuit,
  quitsForAnUpdate,
  sessionsRunOnAfterThisQuit,
  ownerChoseToStopAll,
  approveAndRun,
  declineQuit,
  QUIT_ANSWER_GRACE_MS,
  quitDecision,
  reset as resetQuitGuard,
  setQuitAsk
} from './quitGuard'
import { flushSettings, loadSettings, onSwitchesChanged, saveSettings } from './settings'
import {
  keychainDelete,
  keychainRead,
  keychainWrite,
  moveLegacySecrets,
  removeAccountMeta,
  setAccountEnabled,
  listAccounts,
  findAccount,
  upsertAccountMeta,
  validateNewAccount
} from './accounts'
import { allLimitedNotice } from './accountPicker'
import { accountModels } from './accountModels'
import { flushLayout, loadLayout, saveLayout } from './layout'
import { rowsLeftUnderAnOldHome, settingsOfTheMovedRow } from './movedHome'
import { ensureNotesFile, keepTheOldNoteToo, notesBaseDir, shareNoNoteFromNowOn } from './notes'
import { rowsToAdopt } from '@shared/firstRun'
import {
  isWorkspaceWorkbenchKey,
  sanitizeSessionWorkbench,
  WORKSPACE_WORKBENCH_STARTS_OPEN_WHATEVER_THE_SESSION_DEFAULT
} from '@shared/workbenchState'
import {
  dirExistsSync,
  dirProbeOn,
  gitProbes,
  worktreeHomeRoot,
  worktreeNameAround,
  type ResumeProbes
} from './resumePlan'
import { worktreeNameTaken, type GitOut, type TidyResult } from '@core/worktree'
import { shq } from '@shared/shellQuote'
import { OwnerInput } from './ownerInput'
import { ResourceGuard } from './resourceGuard'
import { registerTerminalChannels } from './terminalChannels'
import { readTheMachine, signalLog } from './machineRoom'
import { STUCK_AFTER_MS, StallWatchWhileFocused, answerTheStuckWatch } from './mainThreadStalls'
import createMainThreadStuckWorker from './mainThreadStuckWorker?nodeWorker'
import { giveWay, readTaggedTable } from './machineTrees'
import { isRunFolderOf, worktreeHomeOf } from '@shared/cronNames'
import { GitFreshnessEngine } from './gitFreshness'
import { COMMON_GIT_DIR, GitRepoKeys } from './gitRepoKey'
import { GithubRepos, parseGithubFixture } from './githubRepos'
import { ghRead, runGh } from './ghRun'
import { listGitAccounts } from './gitAccounts'
import { GitAccountService, newGitRequestDir, sweepStaleGitRequestDirs } from './gitAccountService'
import { ExpiredGitAccountCards } from './expiredGitAccountCards'
import { removeStaleLoginDirs } from './githubLogin'
import { addPrWorktree, commitAll, GIT_REF_RE, pushBranch, readReadiness } from './gitSteps'
import { restoredWindowGeometry, trackWindowState } from './windowState'
import { fullscreenOption, windowMinWidth } from './windowBounds'
import { closeAllFileWatchers, closeAllDirWatchers } from './fileWatch'
import { sanitizeBase } from './gitStatus'
import { Hosts } from './host/hosts'
import { localGitOut, localHost } from './host/localHost'
import { signInThroughATabThatCanAskFirst, SshHost } from './host/sshHost'
import { isGitCheckoutAsync, projectInfoFor, realpathSafe } from './projectInfo'
import { checkForUpdates, downloadAndInstall, releasePageUrl, restartApp } from './updater'
import { currentOffer, startUpdateNotifier } from './updateNotifier'
import { LIST_IS_READ_EVERY_MS, TestedVersions, whereTheListIs } from './testedVersions'
import { basename, extOf } from '@shared/preview'
import { PreviewProblems } from './previewProblems'
import { waitedOnItemName } from '@shared/backgroundItem'
import { busyInCheckout } from '@shared/freshnessOps'
import {
  aPageOnTheMachineAsks,
  loopbackPortOf,
  MACHINE_PAGE_SCHEME,
  machinePageOf,
  onMacPort,
  PREVIEW_FILE_SCHEME,
  previewFileOf,
  webPageReachesDiscordDesktopApp,
  routeFor,
  schemeOf,
  type RouteDecision,
  type RouteSource
} from '@shared/browserRoute'
import { PASTED_PICTURE_EXTENSIONS, pastedPicturesIn, withPictures } from '@shared/pastedPictures'
import { sanitizeSettingsPatch } from '@shared/settingsOps'
import { followTerminalHosts, pidAlive } from './leftovers'
import { rewriteSudoShimsOfOpenToolShims, startToolShim } from './toolShim'
import { scanLeftovers, stopLeftover } from './leftoverProcesses'
import { parseSessionPorts, scanPortsHere, scanPortsOnMachine } from './sessionPorts'
import { reachesThisMacsServer } from '@core/thisMacsServers'
import { mapAtMost } from '@core/mapAtMost'
import { SessionSearch } from './sessionSearch'
import { UsageCache, contentHashOf, usageFilesOf, statOf } from './usageCache'
import type { ScannedFile } from '@core/agent/usage'
import { applyWindowCommand } from '@shared/shortcutDispatch'
import {
  attentionReason,
  MODEL_AT_CAPACITY,
  sessionsAskingTheOwner,
  BROWSER_PARTITION,
  PENDING_SESSION_TITLE,
  PLACEHOLDER_TITLES,
  endedFromOutside,
  exitedAbnormally,
  GIT_PLATFORMS,
  isHttpUrl,
  keychainNamespace,
  keepsSecretInKeychain,
  takesAnEndpoint,
  BACKEND_OF_SIGN_IN_FOLDER,
  unseenTurnOf,
  isAccountKind,
  type SignInFolderKind,
  type GitPlatform,
  type GitTokenAdd,
  START_CALLED_OFF,
  CONNECTION_FULL_NOTICE
} from '@shared/types'
import {
  ACCOUNT_KINDS_OF,
  endpointAccountThatSetsAModel,
  launchUsageProbe,
  noAccountMessage,
  SHIM_FOUND_NO_ACCOUNT_EXIT,
  type LaunchUsageProbe
} from '@shared/accountUsage'
import type {
  AccountAddResult,
  AccountKind,
  ListeningPort,
  AccountMeta,
  AccountView,
  ArtifactView,
  BackendId,
  SignInStart,
  ScreenAnswer,
  ScreenRequest,
  TerminalExit,
  UnexpectedExitScreen,
  BrowserOpenRequest,
  CreateTabOptions,
  CreateTabResult,
  ConductorOpenResult,
  PaletteRequest,
  LeftoverProcess,
  ProjectInfo,
  SessionInfo,
  BackendAvailability,
  AttentionEvent,
  OsOutletsSeenByTests,
  AttentionSubject,
  SessionRow,
  WorkspaceRows,
  SpawnedTab,
  ShellTabBack,
  QuitQuestion,
  AdoptableTab,
  TabInventoryReply,
  OpenRequest,
  WindowCommand,
  Settings,
  HostId,
  WorkspaceAddResult
} from '@shared/types'
import {
  copyWorktreeIncludes,
  isAHalfMadeWorktree,
  isGone,
  projectInfoToCloseOnThisMac,
  reopenLeftWorktree,
  THIS_MAC,
  type ScriptRunner
} from './sessionWorktrees'
import { AgentRequests, tabSpokenFor } from './agentRequests'
import { verifyCallerStillWaiting } from './callerLiveness'
import { MachineRequests } from './remote/machineRequests'
import { errorText } from '@core/errorText'
import {
  asPeerName,
  butlersBlock,
  butlersFolderClaim,
  butlersWords,
  conductorFolder,
  GUIDE_MOVED_NEWS,
  HOW_TO_ASK_NEWS,
  helperRoleOf,
  pluginsChangedNews
} from '@plugins/butler/api'
import { pluginStateOf, switchesThatAct, whereItWasSwitched } from '@core/switches'
import { pickByLayers, takesOwnDefaults } from '@shared/sessionDefaults'
import type { ModelOnAccounts, OwnPick } from '@shared/types'
import { projectDefaults } from './projectDefaults'
import type { WebPage } from '@core/webPage'
import { typeKeys } from '@core/typeKeys'
import { CH, type Channel } from '@shared/ipcChannels'
import { sleep } from '@core/sleep'
import type { McpServer } from '@shared/types'
import { GLOBAL_SCOPE, scopeName } from '@shared/scope'
import { Commands } from '@core/commands'
import { PLUGINS } from '@plugins/list'
import { PLUGIN_STARTS, type PluginStartDeps, type PluginsStarted } from '@plugins/starts'
import { startPlugins } from '@core/pluginStart'
import {
  FILE_OPENED,
  Moments,
  QUESTION_ASKED,
  SESSION_BOUND,
  SESSION_STARTED,
  SESSION_STARTING,
  STATE_CHANGED,
  TOOL_DONE,
  TURN_ENDED,
  TURN_OVER,
  ATTENTION_CHANGED,
  DIALOG_CLOSED,
  TURN_STARTED,
  MODEL_BUSY,
  type LeftTab,
  type Moment,
  type StateChanged,
  type TabEnded,
  type TurnOver
} from '@core/moment'
import type { MainIpc } from '@core/ipc'
import type { WorktreeResource } from '@core/agent/worktreeRecords'
import { docsWritingOn } from '@plugins/docs-writing/api'
import {
  NUDGED_AFTER_QUIET_MS,
  ONLY_WAITING_CHECKED_EVERY_MS,
  koloftPrompt,
  nudgeWords,
  type AnswerReader
} from '@plugins/sessions/api'
import { localFile } from './realFiles'
import { isHandsOn, OwnerPresence, type OwnerWhere } from '@core/presence'
import { koloftAssist } from './assist'
import { endOneShots, oneShotsEnded } from './oneShotsAtQuit'
import { AgentsMain, NO_START_PICK, NO_SUCH_ACTION } from '@core/agent/agentsMain'
import { AGENT_OF_UNNAMED_OLD_DATA, agentManifest, agentOfAccountKind } from '@core/agent/registry'
import { createProject } from './newProject'
import { routeSession } from './sessionRouter'
import { TreeRemovals } from './treeRemovals'
import { removeUntouchedWorktreeWith } from './untouchedWorktreeRemoval'
import {
  holdingTheFolder,
  preparedKeyOf,
  removingTheWorktree,
  type WorktreesBeingPrepared
} from './worktreesBeingPrepared'
import { worktreeExitFollow } from './worktreeExitFollow'
import { discordTokenRead, discordTokenWrite } from './accounts'
import {
  checkSkillsAgain,
  keepSkillsIn,
  pluginSkills,
  removeUnusedPromptFiles,
  writeAgentPlugin,
  writeDocsPlugin
} from './agentPlugin'
import {
  RunningInstalls,
  installThen,
  type InstallTab,
  type RunningInstall,
  pathWithDirFirst,
  pathWithDirLast,
  pathWithInstallDir
} from './toolInstall'
import { forgetAnOuterKoloftsShell } from './openShimScript'
import { renewStandingFile, standingText } from './standingInstructions'
import { promptParts } from './launchPrompt'

type SessionsStarted = PluginsStarted['sessions']
type SessionVerbDeps = PluginStartDeps['sessions']['session']
type ClosableSession = ReturnType<SessionVerbDeps['closable']>[number]
type Target = Parameters<SessionVerbDeps['command']>[1]
type SessionScreen = Awaited<ReturnType<SessionVerbDeps['screen']>>
type PickedFrom = Parameters<SessionVerbDeps['pickFor']>[2]
type SessionPick = Awaited<ReturnType<SessionVerbDeps['pickFor']>>
type HelperTask = Parameters<SessionsStarted['sessionCommand']['startHelper']>[1]
type SlashTarget = Parameters<SessionsStarted['slash']['typeWhenIdle']>[0]
type SlashReplyTo = Parameters<SessionsStarted['slash']['typeWhenIdle']>[2]
type Recipient = Parameters<ReturnType<SessionsStarted['buildHandOver']>['tell']>[0]
type MergedHeads = NonNullable<Parameters<SessionsStarted['whatIsLeft']>[2]>
type NoticeFile = ReturnType<SessionsStarted['localNotice']>
type SyncSession = Parameters<SessionsStarted['sessionSync']['observe']>[0][number]

const pluginIpc: MainIpc = {
  handle: (channel, handler) =>
    ipcMain.handle(channel, (_e, ...args) => handler(...(args as Parameters<typeof handler>))),
  on: (channel, listener) =>
    ipcMain.on(channel, (_e, ...args) => listener(...(args as Parameters<typeof listener>))),
  onEvent: (channel, listener) => ipcMain.on(channel, listener),
  push: (channel, ...args) => sendToRenderer(channel as Channel, ...args)
}

// PLATFORM§4
if (!app.isPackaged) app.setName('koloft-dev')

const BACKGROUND_TEST = process.env.KOLOFT_TEST_BACKGROUND === '1'
const OFF_SCREEN_TEST = BACKGROUND_TEST && process.env.KOLOFT_TEST_REAL_WINDOW !== '1'
// PLATFORM§4
if (OFF_SCREEN_TEST && process.platform === 'darwin') {
  app.setActivationPolicy('accessory')
  app.dock?.hide()
}

const AN_ERROR_NOBODY_CAUGHT_IS_SHOWN_AT_MOST_EVERY_MS = 60_000
const MAIN_ERRORS_LOG = 'main-errors.log'

// PLATFORM§4
function takeErrorsNobodyCaught(): void {
  const log = signalLog(path.join(app.getPath('userData'), MAIN_ERRORS_LOG))
  let shownAt = -Infinity
  process.on('uncaughtException', (error) => {
    console.error(error)
    const message = error instanceof Error ? error.message : String(error)
    const [firstLine] = message.split('\n')
    log(error instanceof Error && error.stack ? error.stack : message)
    if (Date.now() - shownAt < AN_ERROR_NOBODY_CAUGHT_IS_SHOWN_AT_MOST_EVERY_MS) return
    const shown = sendToRenderer(
      CH.toast.show,
      `Koloft hit an error it did not expect and kept going (details in ${MAIN_ERRORS_LOG}, in its data folder): ${firstLine}`
    )
    if (shown) shownAt = Date.now()
  })
  process.on('unhandledRejection', (reason) => {
    console.error(reason)
    log(
      `a promise nobody handled was rejected: ${reason instanceof Error && reason.stack ? reason.stack : String(reason)}`
    )
  })
}

const moments = new Moments(PLUGINS)
const throwAsIfNobodyCaughtIt = (error: unknown): void =>
  queueMicrotask(() => {
    throw error
  })
const announceNow = <T>(moment: Moment<T>, m: T): void =>
  void moments.announce(moment, m).catch(throwAsIfNobodyCaughtIt)

const terminalHostsFolder = (): string => path.join(app.getPath('userData'), 'terminal-hosts')
const terminalHost = new TerminalHost(
  () =>
    startTerminalHost(shippedNode(), terminalHostProgram(), terminalHostsFolder(), (what) => {
      throw new Error(`The terminal host ${what}`)
    }),
  () => writeRelayEnv(ptyTabIds())
)
followTerminalHosts({
  own: () => terminalHost.start(),
  all: () => terminalHost.pids,
  holderFile: () => terminalHost.holderFile()
})
const ptyMgr = new PtyManager(terminalHost)
ptyMgr.endsWithKoloft = (tabId) => !!connectorSetupHost?.isSetupTab(tabId)
ptyMgr.screenOf = screenLines
ptyMgr.unwrappedScreenOf = async (tabId) => (await screenAnswer(tabId))?.unwrapped
const terminalOutput = new TerminalOutput({
  pause: (id) => ptyMgr.pause(id),
  resume: (id) => ptyMgr.resume(id),
  send: (id, data) => sendToRenderer(CH.terminal.data, { id, data }),
  rendererUp: () => rendererReady,
  now: () => performance.now()
})
const runtimeDeps: PluginStartDeps['sessions']['runtime'] = {}
const { askingOf, questionInFullOf, planInFullOf, pendingAskOf, waitingAskOf, askOnScreenOf } =
  askWiring({
    runtime: () => runtime,
    agents: () => sessionBackends
  })
const startupErrors: Partial<Record<BackendId, string>> = {}
const startedSessionsFile = (): string =>
  path.join(app.getPath('userData'), 'started-sessions.json')
const workbenchReaderDocs: PluginStartDeps['workbench']['readerDocs'] = {
  file: () => path.join(app.getPath('userData'), 'doc-verdicts.json'),
  assist: (job) => assist(job),
  session: sessionOfTab,
  remoteFileExists: (host, keyed) => hosts.machine(host).fileExists(keyed),
  localFile,
  changed: () => sendSessions(onSessionsChanged())
}
const backendLifecycle: PluginStartDeps['sessions']['backendLifecycle'] = {
  turnEnded: (tabId, turn, endedAfterTheNextBegan) => {
    const owedAsItsTextCame = attention.owesItsReply(tabId)
    if (turn.cutShort === 'failed' && !endedAfterTheNextBegan && runtime.turnOver(tabId)) {
      const error = turn.error ?? ''
      runtime.markFailedIfEnded(tabId, error)
      if (runtime.statusOf(tabId) !== 'working') {
        attention.onTurnFailed(tabId, turn.error, attentionSubjectOf(tabId))
        cronRunner?.onTurnFailed(tabId, error)
      }
    }
    const res = nudge.turnEnded(tabId, turn, endedAfterTheNextBegan)
    announceNow(TURN_ENDED, {
      tabId,
      turn,
      ...res,
      ...(endedAfterTheNextBegan && { endedAfterTheNextBegan })
    })
    if (!endedAfterTheNextBegan) attention.turnTextArrived(tabId, owedAsItsTextCame)
    nudge.settleOwed(tabId)
  },
  prompted: (tabId, beganBeforeThisRun) => {
    consumeOutletDedupe(tabId)
    nudge.turnStarted(tabId, beganBeforeThisRun)
    announceNow(TURN_STARTED, tabId)
  },
  didSomething: (tabId) => nudge.didSomething(tabId),
  bound: (tabId, key, idleCompaction, startedOver, branched) => {
    if (!sessionBackends.resumeUnderWay(key)) isOpenAgain(key, tabId)
    const session = sessionOfTab(tabId)
    if (session) {
      sessionAccounts?.note([session])
      sessionOwnPicks?.note([session])
    }
    if (!idleCompaction) attention.bound(tabId, key)
    if (startedOver) nudge.forget(tabId, true)
    followItsAsk(tabId)
    const sleepingTab = sleepers.tabOf(key)
    if (sleepingTab && ownerInput.pressedAKey(sleepingTab)) nudge.ownerTookOver(tabId, key)
    else if (!idleCompaction && !startedOver) nudge.sessionBound(tabId, key)
    void askAgainIfKoloftClosedItsQuestion(tabId)
    announceNow(SESSION_BOUND, { tabId, key, idleCompaction, startedOver, branched })
    sessionsHeldByTabs.bound(tabId, key)
    startedSessions.bound(tabId, key, branched)
    ptyMgr.agentBound(tabId)
    ptyMgr.wakeReady(tabId)
  },
  exited: (tabId, subject) => {
    attention.onExited(tabId, subject)
  },
  asked: (tabId, id) => announceNow(QUESTION_ASKED, { tabId, id }),
  promptBeforeBind: (tabId, shown) => sendToRenderer(CH.tab.promptBeforeBind, tabId, shown),
  unseenTurn: ({ key, title, turn, asked, failed }) =>
    attention.unseenTurn(turn, { sessionId: key, title, asked }, failed),
  clearAttention: (tabId, boundTo) => attention.clear(tabId, boundTo),
  open: (tabId, target) => {
    if (path.isAbsolute(target) && !fs.existsSync(target)) return
    openInWorkbench(tabId, routeFor(target, 'agent'), 'agent', target)
  }
}
const backendHooks: PluginStartDeps['sessions']['backendHooks'] = {}
backendHooks.isKoloftsOwnSession = (id) => !!butler?.isButlerSession(id)
backendHooks.endsItsTurnsQuietly = (sessionId) =>
  startedSessions.parentOfRow(sessionId) !== undefined || !!cronRunner?.ranTheSession(sessionId)
backendHooks.ownerWantsWhatIsNextAsked = () => loadSettings().sessionsAskWhatIsNext
backendHooks.turnOver = (tabId) => runtime.turnOver(tabId)
backendHooks.askingOf = askingOf
backendHooks.agentLeftRunningUnder = (sessionId) => {
  const left = leftOpenNotBackYet.has(sessionId) ? savedTabOf(sessionId) : undefined
  return left?.startedUnder ?? left?.tabIds?.at(-1)
}
backendHooks.isBackIn = (sessionId, tabId) => {
  if (!leftOpenNotBackYet.has(sessionId)) return
  const holds = sessionOfTab(tabId)?.sessionId
  carrySavedTabIds(sessionId, tabId)
  cronRunner?.reopenedIn(sessionId, tabId, holds)
  if (holds) isOpenAgain(sessionId, tabId)
}
backendHooks.modelBusy = (tabId) => {
  void secretAskerName(tabId).then((who) =>
    sendToRenderer(CH.toast.show, `${who} — ${MODEL_AT_CAPACITY}.`)
  )
  announceNow(MODEL_BUSY, tabId)
}
function showAskOnItsRow(tabId: string): void {
  if (runtime.statusOf(tabId) !== 'approval') return
  sendSessions(onSessionsChanged())
  followItsAsk(tabId)
}
backendHooks.verdictsOnFilesOf = (sessionId) => readerDocs.of(sessionId)
const noAccountNow = (backend: BackendId): string => noAccountMessage(listAccounts(), backend)
backendHooks.noAccountMessage = noAccountNow
backendHooks.turnedOff = turnedOffNow
backendHooks.worktreeRootOf = async (workspace) => {
  if (!isRemoteKey(workspace)) return projectInfoFor(workspace).root
  const host = hosts.of(workspace)
  const first = (await host.gitOut(workspace, ['worktree', 'list', '--porcelain']))?.split('\n')[0]
  return first?.startsWith('worktree ') ? host.keyed(first.slice('worktree '.length)) : workspace
}
const worktreeHeld = (tree: string): boolean =>
  sessionBackends.worktreeRecords.recorded(tree) || worktreesBeingPrepared.has(preparedKeyOf(tree))
backendHooks.worktreeNameTakenAt = (root, name) =>
  worktreeNameTaken(
    {
      git: hostGitOut,
      held: worktreeHeld,
      dirExists: (dir) => hosts.of(dir).dirExists(dir)
    },
    root,
    name
  )
const reopenedThisRun = new Map<string, string>()
backendHooks.reopenLeftWorktree = async (root, name) => {
  const asked = `${worktreeHomeOf(root)}/${name}`
  const dirExists = (dir: string): Promise<boolean> => hosts.of(dir).dirExistsOrThrow(dir)
  const before = reopenedThisRun.get(asked)
  if (before && (await dirExists(before))) return before
  if (worktreeHeld(asked)) return undefined
  const reopened = await holdingTheFolder(worktreesBeingPrepared, preparedKeyOf(asked), () =>
    reopenLeftWorktree(
      { git: hostGitOut, dirExists, held: worktreeHeld },
      root,
      name,
      hosts.machineOf(root)
    )
  )
  if (!reopened) return undefined
  const { tree, branch } = reopened
  reopenedThisRun.set(asked, tree)
  sendToRenderer(
    CH.toast.show,
    `Worktree ${path.posix.basename(tree)} is back on its old branch ${branch}`
  )
  return tree
}
function allSessions(): SessionInfo[] {
  return sessionBackends.list()
}

const QUIET_CHECKED_THIS_MANY_TIMES_BEFORE_A_NUDGE = 12
let nudgeLog: ((line: string) => void) | undefined
let turnTakenOtherThanByAHandOver: (tabId: string) => boolean = () => false
function whereItsReplyWent(tabId: string): {
  replyWentElsewhere: boolean
  replyWentToItsOpenStarter: boolean
} {
  const starterTab = sessionCommand.tabOfTheStarterItsReplyWentTo(tabId)
  if (!starterTab)
    return {
      replyWentElsewhere:
        turnTakenOtherThanByAHandOver(tabId) || attention.turnTakenElsewhere(tabId),
      replyWentToItsOpenStarter: attention.turnIsItsStarters(tabId)
    }
  return {
    replyWentElsewhere: turnTakenOtherThanByAHandOver(tabId),
    replyWentToItsOpenStarter: !!sessionOfTab(starterTab)?.alive || sleepers.has(starterTab)
  }
}
function itsStarterMayStillHaveATab(tabId: string): boolean {
  const me = sessionOfTab(tabId)
  if (!me?.sessionId) return false
  if (!openTabsRestored) return true
  const starters = startedSessions.startersOf(me)
  return starters.some(
    (id) => !!sleepers.tabOf(id) || allSessions().some((s) => s.alive && s.sessionId === id)
  )
}
const nudgeDeps: PluginStartDeps['sessions']['nudge'] = {
  now: Date.now,
  quietMs: cronTestMs('KOLOFT_NUDGE_AFTER_MS', NUDGED_AFTER_QUIET_MS),
  statusOf: (tabId) => (sessionOfTab(tabId)?.alive ? runtime.statusOf(tabId) : undefined),
  sessionIdOf: (tabId) => sessionOfTab(tabId)?.sessionId || undefined,
  alreadyAsking: (tabId) => attention.asksAgainOnceOpened(tabId) || attention.hasAsk(tabId),
  onOwedChanged: savePendingNudges,
  lastRun: loadLastRunPendingNudges(),
  ownerHasUnsentWords: (tabId) =>
    slashDeps.ownerHasUnsentWords(tabId) || (userIsComposing() && isTheTabTheOwnerPicked(tabId)),
  ownerSentAPromptAt: (tabId) => ownerInput.sentAPromptAt(tabId),
  koloftSpokeToItAt: (tabId) => ptyMgr.koloftReachedAt(tabId),
  aMessageIsOnItsWay: (tabId) => sessionCommand.aMessageIsOnItsWay(tabId),
  waitsOnAnother: (tabId) => {
    const me = sessionOfTab(tabId)
    if (!me?.sessionId) return false
    if (sessionCommand.openStarterOf(tabId)) return attention.waitsOnAnother(tabId)
    return waitsOnItsOwnBackground(me) || sessionCommand.waitsOnOneItDidNotStart(me.sessionId)
  },
  waitsOnAnyOtherWork: (tabId) => attention.waitsOnAnother(tabId),
  stopped: (tabId) => {
    const notClosedBecause = cronRunner?.whyNotClosed(tabId)
    return {
      koloftsOwn: butlerSide(tabId),
      closesItselfWhenDone: !notClosedBecause && !!cronRunner?.holdsOpenRunThatClosesItself(tabId),
      notClosedBecause,
      ...whereItsReplyWent(tabId),
      openStarter: sessionCommand.openStarterOf(tabId),
      itsStarterMayStillHaveATab: itsStarterMayStillHaveATab(tabId),
      ownerTurnedWhatIsNextAsksOff: !loadSettings().sessionsAskWhatIsNext
    }
  },
  note: (tabId, what) => {
    nudgeLog ??= signalLog(path.join(app.getPath('userData'), 'nudges.log'))
    nudgeLog(`${sessionOfTab(tabId)?.sessionId || tabId} ${what}`)
  },
  tell: (tabId, told) => {
    const backend = backendIdOf(ptyMgr.get(tabId)?.kind)
    if (!backend) return Promise.resolve(false)
    return sessionCommand.tellFromKoloft(
      tabId,
      nudgeWords(told, agentManifest(backend).questionToolName)
    )
  }
}

const onlyWaitingDeps: PluginStartDeps['sessions']['onlyWaiting'] = {
  now: Date.now,
  tabs: () => allSessions().filter((s) => s.alive),
  heldOnlyByItsBackground: (tabId) =>
    runtime.isHeldByBackground(tabId) && runtime.statusOf(tabId) === 'working',
  turnOverAndNotAsking: (tabId) =>
    runtime.turn(tabId) === 'ended' && runtime.statusOf(tabId) !== 'approval',
  ownerHasUnsentWords: nudgeDeps.ownerHasUnsentWords,
  aMessageIsOnItsWay: nudgeDeps.aMessageIsOnItsWay,
  wasToldToCheck: (tabId, id) => runtime.wasToldToCheck(tabId, id),
  toldToCheck: (tabId, ids) => runtime.toldToCheck(tabId, ids),
  tell: (tabId, text) => sessionCommand.tellFromKoloft(tabId, text),
  note: nudgeDeps.note
}

// CC§14
function asksTheOwner(tabId: string): boolean {
  return runtime.statusOf(tabId) === 'approval' || !!sessionAsks?.dialogOpen(tabId)
}

const slashDeps: PluginStartDeps['sessions']['slash'] = {
  backendOf: (tabId) => backendIdOf(ptyMgr.get(tabId)?.kind),
  keyOf: (tabId) => sessionOfTab(tabId)?.sessionId || undefined,
  turnOver: (tabId) => runtime.turnOver(tabId),
  asking: asksTheOwner,
  takesTyping: (tabId) => !!sessionAsks?.takesCommand(tabId),
  panelOpen: (tabId, screen) => sessionBackends.showsAPanel(tabId, screen),
  screen: screenLines,
  nextMirrorPull: (tabId) => {
    const host = remoteHostOfTab(tabId)
    return host ? remoteSync?.nextPullDone(host) : undefined
  },
  ownerPressedAKeySince: (tabId, at) => ownerInput.pressedAKeySince(tabId, at),
  ownerPressedEnterSince: (tabId, at) => ownerInput.pressedEnterSince(tabId, at),
  timesKoloftReached: (tabId) => ptyMgr.timesKoloftReached(tabId),
  koloftReachedAt: (tabId) => ptyMgr.koloftReachedAt(tabId),
  aMessageIsOnItsWay: (tabId) => sessionCommand.aMessageIsOnItsWay(tabId),
  turnSince: (tabId) => runtime.turnSince(tabId),
  ownerTypedWordsSince: (tabId, at) => ownerInput.typedWordsSince(tabId, at),
  ownerHasUnsentWords: (tabId) => ownerInput.hasUnsentWords(tabId),
  ready: (tabId, ready, ms) => ptyMgr.whenReady(tabId, ready, ms),
  exclusive: (tabId, typing) => ptyMgr.exclusive(tabId, typing),
  typeNow: (tabId, keys, stillWanted) =>
    typeKeys((data) => ptyMgr.write(tabId, data), keys, stillWanted)
}
const dirtyTabIds = new Set<string>()
runtimeDeps.activeTabId = () => uiActiveTabId
runtimeDeps.heldTabs = () => {
  const held = new Set(dirtyTabIds)
  for (const h of ptyMgr.list()) if (h.util && h.alive && h.ownerTabId) held.add(h.ownerTabId)
  for (const s of allSessions())
    if (
      discordBinding()?.channelOfTab(s.tabId) ||
      connectorSetupHost?.stillSettingUp(s.tabId) ||
      roomOfTab(s.tabId) ||
      workspaceMgr?.isResident(s.sessionId) ||
      cronRunner?.holdsOpenRunThatClosesItself(s.tabId) ||
      attention.waitsOnAnother(s.tabId) ||
      nudge.keptAwakeForItsNudge(s.tabId)
    )
      held.add(s.tabId)
  return held
}
runtimeDeps.needsUser = (id) =>
  (attention.waitsOnApproval(id) && !sleepsWithItsQuestion(id)) || attention.hasFailedTurn(id)
let leftovers: Record<string, LeftoverProcess[]> = {}
const leftBehind = (sessionId: string): boolean => !!leftovers[sessionId]?.length
const LEFTOVER_SCAN_MS = 30_000
const LEFTOVERS_OF_A_CLOSED_SESSION_STOPPED_FOR_MS = 2 * LEFTOVER_SCAN_MS
const closedSessionsStoppedUntil = new Map<string, number>()
async function stopLeftoversOfClosedSessions(
  found: Record<string, LeftoverProcess[]>
): Promise<void> {
  const now = Date.now()
  for (const [sessionId, until] of closedSessionsStoppedUntil) {
    if (until < now) closedSessionsStoppedUntil.delete(sessionId)
    else if (found[sessionId]) {
      const stopped = await Promise.all(found[sessionId].map((p) => stopLeftover(sessionId, p.pid)))
      found[sessionId] = found[sessionId].filter((_, i) => !stopped[i])
      if (!found[sessionId].length) delete found[sessionId]
    }
  }
}
let leftoverScans: Promise<void> = Promise.resolve()
function refreshLeftovers(
  table: () => Promise<ProcessTable | null> = () => sharedProcessTable.eachRound(LEFTOVER_SCAN_MS)
): Promise<void> {
  leftoverScans = leftoverScans
    .then(async () => {
      const next = await scanLeftovers(await table())
      await stopLeftoversOfClosedSessions(next)
      const changed = JSON.stringify(next) !== JSON.stringify(leftovers)
      leftovers = next
      if (changed) pushToSessions.leftovers(next)
    })
    .catch(() => undefined)
  return leftoverScans
}
if (process.platform !== 'win32') {
  setInterval(() => void refreshLeftovers(), LEFTOVER_SCAN_MS).unref()
  void refreshLeftovers()
}
let quitCommitted = false
let terminalsRunOn = false
let whatIsNotBackYetStopsToo = false

const worktreeExits = worktreeExitFollow({
  ptyMgr,
  watchOf: (backend, tabId, host) => sessionBackends.get(backend).worktreeExitWatch(tabId, host),
  hostOfTab,
  sendToRenderer
})
const closedTabs = new Map<string, LeftTab | null>()
const treeRemovals = new TreeRemovals()
const worktreesBeingPrepared: WorktreesBeingPrepared = new Map()

const attentionDeps: PluginStartDeps['sessions']['attention'] = {
  onChange: (pending, event) => {
    if (!quitCommitted) saveAttention(attention.whatOutlivesAQuit())
    updateDockBadge(pending)
    pushToSessions.attention(pending)
    retractStaleOsNotifications(pending)
    if (event) routeAttentionEvent(event)
    announceNow(ATTENTION_CHANGED, pending)
  },
  lastRun: loadLastRunAttention(),
  asleep: (tabId) => sleepers.has(tabId),
  watching: watchedTab,
  // PLATFORM§35
  outlivesKoloft: (tabId) =>
    attachedToAnAgentThatKeptRunning(tabId) || ranOnWhileKoloftWasGone.has(tabId),
  waitsOnAnother: (tabId) => {
    const me = sessionOfTab(tabId)
    return (
      !!me?.sessionId &&
      waitsOnOtherWork(
        me,
        allSessions(),
        (id) => startedSessions.parentOfRow(id),
        (id) => sessionCommand.waitsOnAnother(id)
      )
    )
  }
}
let uiActiveTabId: string | null = null
let lastTabTheOwnerLookedAt: string | null = null
let activeTabBeforeReload: string | null = null
function sessionOfTab(tabId: string): SessionInfo | undefined {
  return allSessions().find((s) => s.tabId === tabId)
}
function sidebarTitle(s: SessionInfo): string | undefined {
  return shownTitle(s.title)
}
function shownTitle(title: string | undefined): string | undefined {
  const standsIn = [PENDING_SESSION_TITLE, ...Object.values(PLACEHOLDER_TITLES)]
  return title && !standsIn.includes(title) ? title : undefined
}

const sleepersDeps: PluginStartDeps['sessions']['sleepers'] = {
  write: (tabId, data) => ptyMgr.write(tabId, data),
  ready: (tabId) => tabReady(tabId, RESUMED_TAB_READY_MS, false),
  type: (tabId, keys) => void ptyMgr.type(tabId, keys)
}
let openTabsRestoreStarted = false
let openTabsFile: OpenTabsFile | undefined
let sessionAccounts: SessionAccounts | undefined
let sessionOwnPicks: SessionOwnPicks | undefined
let sessionsOnThings: OpenSessionsOnThings | undefined
let savedOpenTabs: OpenTabs = { tabs: [] }
let openTabsRestored = false
const leftOpenNotBackYet = new Set<string>()
const RESUMED_TAB_READY_MS = 30_000
const earlierTabIds = new Map<string, string[]>()
const carriedAgentStart = new Map<string, string>()

const startedUnderOf = (tabId: string): string =>
  sleepers.get(tabId)?.startedUnder ??
  agentStartedUnder(tabId, carriedAgentStart.get(tabId) ?? earlierTabIds.get(tabId)?.at(-1)) ??
  tabId

const tabIdsOf = (tabId: string): string[] =>
  tabIdList(
    tabId,
    earlierTabIds.get(tabId) ?? sleepers.get(tabId)?.tabIds ?? [],
    startedUnderOf(tabId)
  )

const sessionsHeldByTabs = new SessionsHeldByTabs(tabIdsOf)

function carryTabIds(newId: string, ids: string[], started: string | undefined): void {
  earlierTabIds.set(newId, carriedTabIds(newId, earlierTabIds.get(newId) ?? [], ids, started))
  if (started) carriedAgentStart.set(newId, started)
}

function openTabOf(s: SessionInfo): OpenTab {
  return {
    sessionId: s.sessionId,
    kind: s.backendId,
    title: sidebarTitle(s) ?? s.title,
    cwd: s.remote ? formatRemoteKey(s.remote.host, s.cwd) : s.cwd,
    treeRoot: s.treeRoot,
    tabIds: tabIdsOf(s.tabId),
    startedUnder: startedUnderOf(s.tabId)
  }
}

const openTabsKnown = (): boolean => openTabsRestored && !quitCommitted

function awakeTabs(all: SessionInfo[]): [string, OpenTab][] {
  const live = all
    .filter((s) => s.alive && s.sessionId && !connectorSetupHost?.isSetupTab(s.tabId))
    .map((s): [string, OpenTab] => [s.tabId, openTabOf(s)])
  for (const h of ptyMgr.list()) {
    const kind = backendIdOf(h.kind)
    if (!h.alive || !h.resumeSessionId || !kind || connectorSetupHost?.isSetupTab(h.id)) continue
    live.push([
      h.id,
      {
        sessionId: h.resumeSessionId,
        kind,
        title: '',
        cwd: h.remoteHost ? formatRemoteKey(h.remoteHost, h.cwd) : h.cwd,
        tabIds: tabIdsOf(h.id),
        startedUnder: startedUnderOf(h.id)
      }
    ])
  }
  return live
}

const restorableSleepers = (): [string, OpenTab][] =>
  [...sleepers].filter(([tabId]) => !connectorSetupHost?.isSetupTab(tabId))

function tabsOfSessions(): TabOfASession[] {
  const asleep = new Map(restorableSleepers())
  const awake = new Map<string, OpenTab>()
  for (const [tabId, t] of awakeTabs(allSessions()))
    if (!asleep.has(tabId) && !awake.has(tabId)) awake.set(tabId, t)
  const withoutASessionYet = ptyMgr.list().flatMap((h): TabOfASession[] => {
    const kind = backendIdOf(h.kind)
    const known = awake.has(h.id) || asleep.has(h.id) || connectorSetupHost?.isSetupTab(h.id)
    return kind && h.alive && !h.util && !known ? [{ tabId: h.id, sessionId: '', kind }] : []
  })
  const tabOf = ([tabId, t]: [string, OpenTab]): TabOfASession => ({
    tabId,
    sessionId: t.sessionId,
    kind: t.kind,
    folder: t.treeRoot,
    title: shownTitle(t.title)
  })
  return [
    ...[...awake].map(tabOf),
    ...[...asleep].map(([tabId, t]) => ({
      ...tabOf([tabId, t]),
      folder: t.treeRoot ?? t.cwd,
      asleep: true
    })),
    ...withoutASessionYet
  ]
}

function rememberOpenTabs(all = allSessions()): void {
  if (!openTabsFile || !openTabsKnown()) return
  const live = awakeTabs(all)
  sessionsOnThings?.tabsChanged()
  for (const t of savedOpenTabs.tabs) if (opensLater.has(t.sessionId)) live.push(['', t])
  const activeTab = uiActiveTabId ?? activeTabBeforeReload
  const active = activeTab
    ? all.find((s) => s.tabId === activeTab)?.sessionId ||
      ptyMgr.get(activeTab)?.resumeSessionId ||
      sleepers.get(activeTab)?.sessionId
    : undefined
  openTabsFile.write(openTabsNow(live, restorableSleepers(), active))
}

function onSessionsChanged(): SessionInfo[] {
  const all = allSessions()
  settleWokenSleepers(all)
  rememberOpenTabs(all)
  sessionAccounts?.note(all)
  sessionOwnPicks?.note(all)
  syncRelayBindings(all)
  void sessionSync.observe(syncSessionsOf(all))
  return all
}

// ADR-0062
let everySessionThatRanOnIsBack = false
let sayTheyAreBack: () => void
const sessionsThatRanOnAreBack = new Promise<void>((resolve) => (sayTheyAreBack = resolve))

function sendSessions(all: SessionInfo[]): void {
  if (everySessionThatRanOnIsBack) pushToSessions.sessions(all)
}

function syncRelayBindings(all: SessionInfo[]): void {
  const seen = new Set<string>()
  for (const s of all) {
    seen.add(s.tabId)
    const before = boundSessions.get(s.tabId)
    if (before === s.sessionId) continue
    boundSessions.set(s.tabId, s.sessionId)
    if (
      before &&
      agentManifest(s.backendId).flags
        .aNewSessionInItsTabGetsNewMcpServersWhileTheOldOnesStayConnected
    )
      relayClientEvicted(s.tabId, 'a new session took over this tab')
    relayTabRebound(s.tabId, s.sessionId || null)
  }
  for (const tabId of [...boundSessions.keys()]) {
    if (seen.has(tabId)) continue
    boundSessions.delete(tabId)
    relayTabRebound(tabId, null)
  }
}

function sleepTab(tabId: string): void {
  const s = sessionOfTab(tabId)
  if (!s?.sessionId) return killTabFromMain(tabId)
  sleepers.add(tabId, openTabOf(s))
  attention.sleepsAsking(tabId)
  sessionCommand.stopWaiting(tabId)
  sendToRenderer(CH.tab.slept, tabId)
  void stopTabProcess(tabId)
  tabLifecycle.emit('slept')
  rememberOpenTabs()
}

function forgetSleeper(tabId: string): void {
  sleepers.forget(tabId)
  attention.clearKeepingExit(tabId)
  sendToRenderer(CH.tab.killedByMain, tabId)
  tabLifecycle.emit('forgotten', tabId)
  rememberOpenTabs()
}

function settleWokenSleepers(all: SessionInfo[]): void {
  const woken = sleepers.settle(all)
  for (const { oldId, newId, tab } of woken) {
    attention.rehome(oldId, newId)
    if (ownerInput.pressedAKey(oldId)) {
      attention.askedAgain(newId)
      nudge.ownerTookOver(newId, tab.sessionId)
    }
    if (tab.tabIds) carryTabIds(newId, tab.tabIds, tab.startedUnder)
    void askAgainIfKoloftClosedItsQuestion(newId)
  }
  if (woken.length) tabLifecycle.emit('woken')
}

async function discordShownName(s: SessionInfo | undefined): Promise<string | null> {
  const title = s && sidebarTitle(s)
  if (title) return title
  return s?.sessionId ? sessionBackends.peerNames()(s) : null
}
function markedSessionsOf(wsPath: string): string[] {
  return attention
    .list()
    .flatMap((e) =>
      e.sessionId && workspaceMgr?.workspaceOf(e.sessionId) === wsPath ? [e.sessionId] : []
    )
}
function owedSessionsOf(wsPath: string): string[] {
  return nudge.owedList().filter((id) => workspaceMgr?.workspaceOf(id) === wsPath)
}
function bringRowsFromAnOldHome(): void {
  const pinned = workspaceMgr?.pinnedPathList() ?? []
  for (const row of rowsLeftUnderAnOldHome(pinned, realpathSafe(os.homedir()))) {
    try {
      commitSettings(settingsOfTheMovedRow(loadSettings(), row))
      flushSettings()
      gitAccounts?.changed()
      cronRunner?.moveWorkspace(row)
      if (connectorInbox) connectorInbox.moveWorkspaceBindings(row)
      else connectorAccounts?.moveWorkspaceBindings(row)
      notesFileOfScope(row.to)
      keepTheOldNoteToo(notesBaseDir(), row)
    } catch (err) {
      console.error('[koloft] could not move a workspace from an old home folder:', err)
      continue
    }
    void workspaceMgr?.firstScan.then(() => {
      for (const id of markedSessionsOf(row.from)) attention.clearSession(id)
      for (const id of owedSessionsOf(row.from)) nudge.forgetSession(id)
      workspaceMgr?.moveToItsNewPath(row)
    })
  }
}
function attentionSubjectOf(tabId: string): AttentionSubject {
  const s = sessionOfTab(tabId)
  return { title: s?.title, sessionId: s?.sessionId }
}
const tabsWithAPageWaiting = new Set<string>()
function asksForASecret(tabId: string): boolean {
  return !!secretAsks?.views().some((a) => a.tabId === tabId)
}
function asksThroughKoloft(tabId: string): boolean {
  return (
    asksForASecret(tabId) ||
    !!instructionAsks?.asking(tabId) ||
    !!connectorWriteAsks?.asking(tabId) ||
    !!connectorSetupHost?.keyAskOf(tabId) ||
    tabsWithAPageWaiting.has(tabId) ||
    !!sessionOfTab(tabId)?.asksInTheBrowser
  )
}
function waitsOnTheOwnerNow(tabId: string): boolean {
  return runtime.statusOf(tabId) === 'approval' || asksThroughKoloft(tabId)
}
function followItsAsk(tabId: string): void {
  if (attention.waitsOnApproval(tabId) && !waitsOnTheOwnerNow(tabId)) withdrawOsNotification(tabId)
  if (!waitsOnTheOwnerNow(tabId)) return attention.asking(tabId, false)
  attention.asking(
    tabId,
    true,
    {
      ...attentionSubjectOf(tabId),
      asked:
        askingOf(tabId) ??
        connectorWriteAsks?.summaryOf(tabId) ??
        connectorSetupHost?.keyAskOf(tabId) ??
        sessionOfTab(tabId)?.asksInTheBrowser,
      questionInFull: questionInFullOf(tabId),
      planInFull: planInFullOf(tabId)
    },
    whetherItAsksTheQuestionOfANudge(tabId),
    runtime.statusOf(tabId) !== 'approval'
  )
}
function whetherItAsksTheQuestionOfANudge(tabId: string): boolean | undefined {
  if (runtime.statusOf(tabId) !== 'approval') return false
  const shown = askOnScreenOf(tabId)
  if (!shown) return undefined
  return nudge.dialogShows(tabId, shown)
}
async function closeTheQuestionOfANudge(
  tabId: string,
  until: number,
  from: ModeClass
): Promise<boolean> {
  if (whetherItAsksTheQuestionOfANudge(tabId) !== true) return false
  if (!(await sessionAsks?.closeQuestionsForAMessage(tabId, until, from))) return false
  nudge.questionClosedForAMessage(tabId)
  return true
}
function sleepsWithItsQuestion(tabId: string): boolean {
  return (
    attention.asksOnlyAQuestion(tabId) &&
    askOnScreenOf(tabId)?.what.kind === 'questions' &&
    !asksThroughKoloft(tabId)
  )
}
function isTheTabTheOwnerPicked(tabId: string): boolean {
  const picked = uiActiveTabId
  return !!picked && (picked === tabId || sleepers.liveTabOf(picked) === tabId)
}
function ownerIsHereAndPicked(tabId: string): boolean {
  return !ownerAway() && isTheTabTheOwnerPicked(tabId)
}
const A_KEY_IS_IN_ITS_SESSION_WITHIN_MS = 500
const askingAgain = new Set<string>()
// CC§3 CODEX§34 AGY§14
async function askAgainIfKoloftClosedItsQuestion(tabId: string): Promise<void> {
  if (askingAgain.has(tabId) || !attention.asksAgainOnceOpened(tabId)) return
  if (!ownerIsHereAndPicked(tabId)) return
  askingAgain.add(tabId)
  try {
    if (!(await tabReady(tabId, RESUMED_TAB_READY_MS, false))) return
    const host = remoteHostOfTab(tabId)
    const pulled = host && remoteSync?.nextPullDone(host)
    if (pulled) await Promise.race([pulled, sleep(RESUMED_TAB_READY_MS)])
    do {
      await compositionDone()
      await sleep(A_KEY_IS_IN_ITS_SESSION_WITHIN_MS)
    } while (userIsComposing())
    const status = runtime.statusOf(tabId)
    const notNow =
      status === 'working' ||
      status === 'approval' ||
      !attention.asksAgainOnceOpened(tabId) ||
      sessionCommand.aMessageIsOnItsWay(tabId) ||
      slashDeps.ownerHasUnsentWords(tabId) ||
      !ownerIsHereAndPicked(tabId)
    if (notNow) return
    const reask = attention.questionToAskAgain(tabId)
    if (await nudge.askAgain(tabId, reask)) attention.askedAgain(tabId)
  } finally {
    askingAgain.delete(tabId)
  }
}

async function sendFirstPromptAfterResume(tabId: string, prompt: string): Promise<void> {
  const startedAt = Date.now()
  if (!(await tabReady(tabId, RESUMED_TAB_READY_MS, false))) return
  if (attention.outlivesKoloft(tabId) || !ptyMgr.get(tabId)?.alive) return
  if (
    runtime.statusOf(tabId) === 'approval' ||
    slashDeps.ownerHasUnsentWords(tabId) ||
    (ownerInput.sentAPromptAt(tabId) ?? 0) >= startedAt
  )
    return
  await sessionCommand.tellFromKoloft(tabId, prompt)
}
function pagesWaitOnTheOwner(tabIds: string[]): void {
  const changed = new Set([...tabsWithAPageWaiting, ...tabIds])
  tabsWithAPageWaiting.clear()
  for (const tabId of tabIds) if (ptyMgr.get(tabId)?.alive) tabsWithAPageWaiting.add(tabId)
  for (const tabId of changed) followItsAsk(tabId)
}
const presence = new OwnerPresence({
  now: Date.now,
  macIdleSeconds: () => powerMonitor.getSystemIdleTime(),
  awayForTests: () => {
    const pretend = process.env.KOLOFT_TEST_PRESENCE_FILE
    if (pretend)
      return !fs.existsSync(pretend) || fs.readFileSync(pretend, 'utf8').trim() !== 'active'
    return BACKGROUND_TEST || undefined
  }
})
const AWAY_CHECKED_EVERY_MS = 30_000
function handsOnKoloft(_e: unknown, input: { type: string }): void {
  if (isHandsOn(input.type) && presence.handsOn().cameBack) ownerSeesTheTabTheyWatch()
}

function ownerAway(): boolean {
  return presence.away()
}

function windowFocused(): boolean {
  try {
    return !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()
  } catch {
    return false
  }
}

function watchedTab(): string | null {
  return windowFocused() && !ownerAway() ? uiActiveTabId : null
}

function projectFolderName(event: AttentionEvent): string | undefined {
  const root =
    sessionOfTab(event.tabId)?.treeRoot ??
    (event.sessionId ? workspaceMgr?.workspaceOf(event.sessionId) : undefined)
  return root ? path.basename(root) : undefined
}

const osOutletsSeenByTests: OsOutletsSeenByTests = {
  notifications: [],
  inNotificationCenter: [],
  dockBadge: '',
  windowHidden: false
}
;(globalThis as { __koloftOsOutlets?: OsOutletsSeenByTests }).__koloftOsOutlets =
  osOutletsSeenByTests

let openHighInboxCount = (): number => 0
let focusInboxCard = (_cardId: string): boolean => false
let hasDiscordButlerChannel = (): boolean => false
let postDiscordInboxHighCard: (
  notice: Parameters<PluginStartDeps['inbox']['notifyHighCard']>[0]
) => Promise<void> = async () => {}

function updateDockBadge(pending: AttentionEvent[] = attention.list()): void {
  if (process.platform !== 'darwin') return
  const text = dockBadgeTextFor(pending, openHighInboxCount(), loadSettings().dockBadge)
  if (OFF_SCREEN_TEST) osOutletsSeenByTests.dockBadge = text
  else app.dock?.setBadge(text)
}

let hiddenByClose = false
let hiddenFromFullScreen = false

function setHiddenByClose(hidden: boolean): void {
  hiddenByClose = hidden
  osOutletsSeenByTests.windowHidden = hidden
}

function hideMainWindow(win: BrowserWindow): void {
  setHiddenByClose(true)
  pageTools.windowHidden()
  if (OFF_SCREEN_TEST) return
  // PLATFORM§5
  if (win.isFullScreen()) {
    hiddenFromFullScreen = true
    win.once('leave-full-screen', () => {
      if (hiddenByClose) return win.hide()
      hiddenFromFullScreen = false
      win.setFullScreen(true)
    })
    win.setFullScreen(false)
  } else win.hide()
}

// PLATFORM§5
function windowOnScreen(): boolean {
  if (!mainWindow || hiddenByClose || mainWindow.isMinimized()) return false
  return OFF_SCREEN_TEST || mainWindow.isVisible()
}

function showMainWindow(win: BrowserWindow): void {
  setHiddenByClose(false)
  pageTools.windowShown()
  pushToPages.windowShown()
  if (OFF_SCREEN_TEST) return
  if (win.isMinimized()) win.restore()
  if (win.isVisible()) return
  win.show()
  if (hiddenFromFullScreen) win.setFullScreen(true)
  hiddenFromFullScreen = false
}

function activateTabFromNotification(tabId: string | undefined): void {
  const win = mainWindow
  if (win && !win.isDestroyed()) {
    if (tabId) {
      uiActiveTabId = tabId
      runtime.noteActivity(tabId)
    }
    showMainWindow(win)
    win.focus()
    app.focus({ steal: true })
    if (tabId) pushToSessions.activateTab(tabId)
    return
  }
  createWindow()
  app.focus({ steal: true })
}

function openWhatTheNotificationIsAbout(event: AttentionEvent): void {
  if (!attention.isOnNoTab(event)) return activateTabFromNotification(event.tabId)
  activateTabFromNotification(undefined)
  const row = rowOfKey(event.sessionId)
  if (!row) return
  void (async () => {
    if (!(await mayReopenByHand(row.id))) return
    const opened = await resumeRow(row, { rebuildGoneWorktree: false })
    if (opened.ok) pushToSessions.activateTab(opened.tabId)
    else sendToRenderer(CH.toast.show, opened.error)
  })().catch((error: unknown) => sendToRenderer(CH.toast.show, errorText(error)))
}

interface OsNotification {
  show(): void
  close(): void
  on(event: 'click', listener: () => void): unknown
}

let pendingInboxFocusCardId: string | null = null

function focusInboxCardFromNotification(cardId: string): void {
  const win = mainWindow
  if (win && !win.isDestroyed()) {
    showMainWindow(win)
    win.focus()
    app.focus({ steal: true })
    if (rendererReady) focusInboxCard(cardId)
    else pendingInboxFocusCardId = cardId
    return
  }
  pendingInboxFocusCardId = cardId
  createWindow()
  app.focus({ steal: true })
}

// PLATFORM§4
const osNotifications = new Map<string, OsNotification>()
const osCardNotifications = new Map<string, OsNotification>()

function withdrawOsNotificationFrom(map: Map<string, OsNotification>, key: string): void {
  const n = map.get(key)
  map.delete(key)
  if (n && [...map.values()].includes(n)) return
  try {
    n?.close()
  } catch {}
}

function withdrawOsNotification(tabId: string): void {
  withdrawOsNotificationFrom(osNotifications, tabId)
}

function withdrawCardOsNotification(cardId: string): void {
  withdrawOsNotificationFrom(osCardNotifications, cardId)
}

function retractStaleCardOsNotifications(
  snapshot: Parameters<PluginStartDeps['inbox']['onChanged']>[0]
): void {
  const openIds = new Set(
    snapshot.cards.filter((c) => c.state === 'needs-you' && c.level === 'high').map((c) => c.id)
  )
  for (const cardId of osCardNotifications.keys())
    if (!openIds.has(cardId)) withdrawCardOsNotification(cardId)
}

function retractStaleOsNotifications(pending: AttentionEvent[]): void {
  for (const tabId of osNotifications.keys())
    if (!pending.some((ev) => ev.tabId === tabId)) withdrawOsNotification(tabId)
}

function ownerSeesTheTabTheyWatch(): void {
  const tabId = watchedTab()
  if (!tabId) return
  attention.seen(tabId, sessionOfTab(tabId)?.sessionId || sleepers.get(tabId)?.sessionId)
  withdrawOsNotification(tabId)
  void askAgainIfKoloftClosedItsQuestion(sleepers.liveTabOf(tabId))
}

function osNotificationText(event: AttentionEvent): { title: string; body: string } {
  const reason =
    event.kind === 'exited' && endedFromOutsideTabs.has(event.tabId)
      ? 'ended by something outside Koloft'
      : attentionReason(event)
  const folder = projectFolderName(event)
  return {
    title: notificationTitle(event, (tabId) => backendIdOf(ptyMgr.get(tabId)?.kind)),
    body: folder ? `${reason} · ${folder}` : reason
  }
}

const openTestNotifications: NotificationSeenByTests[] = []

class NotificationSeenByTests implements OsNotification {
  private readonly clickListeners: (() => void)[] = []

  constructor(readonly text: { title: string; body: string }) {}

  show(): void {
    osOutletsSeenByTests.notifications.push(this.text)
    osOutletsSeenByTests.inNotificationCenter.push(this.text)
    openTestNotifications.push(this)
  }

  // PLATFORM§4
  close(): void {
    osOutletsSeenByTests.inNotificationCenter = osOutletsSeenByTests.inNotificationCenter.filter(
      (t) => t !== this.text
    )
    const idx = openTestNotifications.indexOf(this)
    if (idx >= 0) openTestNotifications.splice(idx, 1)
  }

  on(event: 'click', listener: () => void): this {
    if (event === 'click') this.clickListeners.push(listener)
    return this
  }

  click(): void {
    this.close()
    for (const listener of [...this.clickListeners]) listener()
  }
}

if (OFF_SCREEN_TEST) {
  ;(
    globalThis as { __koloftClickOsNotification?: (title: string) => boolean }
  ).__koloftClickOsNotification = (title: string): boolean => {
    for (let i = openTestNotifications.length - 1; i >= 0; i--) {
      if (openTestNotifications[i].text.title === title) {
        openTestNotifications[i].click()
        return true
      }
    }
    return false
  }
}

function osNotification(text: { title: string; body: string }): OsNotification | null {
  if (OFF_SCREEN_TEST) return new NotificationSeenByTests(text)
  return Notification.isSupported() ? new Notification(text) : null
}

function formatHighCardBody(
  notice: Parameters<PluginStartDeps['inbox']['notifyHighCard']>[0]
): string {
  return [notice.sourceName, ...Object.values(notice.where).filter(Boolean)].join(' · ')
}

function showHighCardOsNotification(
  notice: Parameters<PluginStartDeps['inbox']['notifyHighCard']>[0]
): void {
  const n = osNotification({ title: notice.title, body: formatHighCardBody(notice) })
  if (!n) return
  n.on('click', () => {
    osCardNotifications.delete(notice.cardId)
    focusInboxCardFromNotification(notice.cardId)
  })
  withdrawCardOsNotification(notice.cardId)
  osCardNotifications.set(notice.cardId, n)
  n.show()
}

function showOsNotification(event: AttentionEvent, ...endedWithIt: AttentionEvent[]): void {
  const events = [event, ...endedWithIt]
  const n = osNotification(
    endedWithIt.length ? textForSeveralEnded(events) : osNotificationText(event)
  )
  if (!n) return
  n.on('click', () => {
    const notSeenYet = events.filter(({ tabId }) => osNotifications.get(tabId) === n)
    for (const { tabId } of notSeenYet) osNotifications.delete(tabId)
    openWhatTheNotificationIsAbout(notSeenYet[0] ?? event)
  })
  for (const { tabId } of events) {
    withdrawOsNotification(tabId)
    osNotifications.set(tabId, n)
  }
  n.show()
}

const endedFromOutsideTabs = new Set<string>()

function textForSeveralEnded(events: AttentionEvent[]): { title: string; body: string } {
  return {
    title: `${events.length} sessions ended`,
    body: events.every((e) => endedFromOutsideTabs.has(e.tabId))
      ? 'Something outside Koloft ended them'
      : 'They ended unexpectedly'
  }
}

const endedTogether = new EndedTogether((events) => {
  const stillMarked = attention.list().filter((m) => m.kind === 'exited' && !m.seen)
  const stillEnded = events.filter((e) => stillMarked.some((m) => m.tabId === e.tabId))
  const [first, ...others] = stillEnded.filter((e) => routeOf(e).os)
  if (first) showOsNotification(first, ...others)
  if (stillEnded.some((e) => routeOf(e).sound)) beep()
})

function beep(): void {
  if (!BACKGROUND_TEST) shell.beep()
}

const routeOf = (event: AttentionEvent): OutletDecision =>
  route(event, windowFocused(), loadSettings(), watchedTab())

function notifyPlain(title: string, body: string): void {
  osNotification({ title, body })?.show()
}

const OUTLET_FLAP_DEDUPE_MS = 5000
const recentOutlets = new Map<string, number>()

function consumeOutletDedupe(tabId: string): void {
  recentOutlets.delete(`${tabId}:turn-done`)
  recentOutlets.delete(`${tabId}:turn-failed`)
  recentOutlets.delete(`${tabId}:approval`)
  recentOutlets.delete(`${tabId}:exited`)
}

function routeAttentionEvent(event: AttentionEvent): void {
  const decision = routeOf(event)
  if (!decision.os && !decision.sound) return
  const outletKey = `${event.tabId}:${event.kind}`
  const lastAt = recentOutlets.get(outletKey)
  const now = Date.now()
  if (lastAt !== undefined && now - lastAt < OUTLET_FLAP_DEDUPE_MS) return
  recentOutlets.set(outletKey, now)
  if (event.kind === 'exited') return endedTogether.ended(event)
  if (decision.os) showOsNotification(event)
  if (decision.sound) beep()
}
let mainWindow: BrowserWindow | null = null

// PLATFORM§5
function sendToRenderer(channel: Channel, ...args: unknown[]): boolean {
  try {
    const win = mainWindow
    if (!win || win.isDestroyed()) return false
    const wc = win.webContents
    if (!wc || wc.isDestroyed()) return false
    wc.send(channel, ...args)
    return true
  } catch {
    return false
  }
}

const MENU_SHORTCUT_CHANNEL: {
  [K in Exclude<MenuShortcut, 'toggle-keep-awake'>]: `shortcut:${K}`
} = {
  'new-session': CH.shortcut.newSession,
  'new-worktree-session': CH.shortcut.newWorktreeSession,
  'close-tab': CH.shortcut.closeTab,
  'close-session': CH.shortcut.closeSession,
  find: CH.shortcut.find,
  'find-files': CH.shortcut.findFiles,
  'check-update': CH.shortcut.checkUpdate,
  'restart-session': CH.shortcut.restartSession,
  'add-workspace': CH.shortcut.addWorkspace,
  'new-terminal-tab': CH.shortcut.newTerminalTab,
  save: CH.shortcut.save,
  'focus-notes': CH.shortcut.focusNotes,
  'next-waiting-session': CH.shortcut.nextWaitingSession,
  'toggle-sidebar': CH.shortcut.toggleSidebar,
  'open-settings': CH.shortcut.openSettings,
  'command-palette': CH.shortcut.commandPalette
}

let webglRepairTimer: NodeJS.Timeout | undefined
const WEBGL_REPAIR_BURST_DEBOUNCE_MS = 500
function requestWebglRepair(): void {
  clearTimeout(webglRepairTimer)
  webglRepairTimer = setTimeout(
    () => sendToRenderer(CH.webgl.repair),
    WEBGL_REPAIR_BURST_DEBOUNCE_MS
  )
}

let workspaceMgr: ReturnType<typeof buildWorkspaces> | null = null

let freshness: GitFreshnessEngine | null = null
let gitAccounts: GitAccountService | null = null
const A_SLOW_MACHINE_ANSWERS_A_HEARTBEAT_WITHIN_MS = 60_000
const A_HEARTBEAT_STUCK_CONNECTING_IS_TRIED_AGAIN_AFTER_S = 10
let remoteSync: RemoteSync | null = null
const realFilesOn = (host: string, files: string[]): Promise<Map<string, string>> =>
  hosts.machine(host).realFiles(files)
let machinePkg: MachinePackage | null = null
const remoteControlDir = defaultControlDir()
const browserTunnels = new BrowserTunnels({
  master: (host, op) => runMasterCommand(host, op, { controlDir: remoteControlDir }),
  masterOutlivingKoloft: (host, op) =>
    masterCommandOutlivingKoloft(host, op, { controlDir: remoteControlDir }),
  run: (host, cmd) => runSsh(host, cmd, { controlDir: remoteControlDir }),
  forwardFile: (host) => browserForwardFile(app.getPath('userData'), host),
  endpointOnMachine: (tabId) => relayEndpointOnMachine(tabId),
  renewEndpointOnMachine: (tabId) => renewRelayEndpointOnMachine(tabId)
})
const pageForwards = new PageForwards({
  master: (host, op) => runMasterCommand(host, op, { controlDir: remoteControlDir }),
  masterOutlivingKoloft: (host, op) =>
    masterCommandOutlivingKoloft(host, op, { controlDir: remoteControlDir }),
  macPortFree,
  anyFreeMacPort,
  forwardFile: (host) => pageForwardsFile(app.getPath('userData'), host)
})
let loginEnv: Promise<void> | null = null
process.env.PATH = pathWithInstallDir(process.env.PATH, os.homedir())
forgetAnOuterKoloftsShell(process.env)

// PLATFORM§1
function loginEnvReady(): Promise<void> {
  return (loginEnv ??= agentsInLoginShell(process.env)
    .then(({ env }) => {
      Object.assign(process.env, sshEnvFromLogin(process.env, env))
      if (fallbackBin) process.env.PATH = pathWithDirLast(process.env.PATH, fallbackBin)
      try {
        if (gitFirstBin) stepAsideForTheUsersGit(gitFirstBin, env.PATH)
      } catch (err) {
        console.error('[koloft] could not hand git to the one on the login PATH:', err)
      }
    })
    .catch(() => undefined))
}

function machinePackage(): MachinePackage {
  if (machinePkg) return machinePkg
  const pkgFiles = machinePackageFiles(agentsMain, sudoShimFilesForTheMachine())
  return (machinePkg = buildMachinePackage(machinePackageBase(app.getPath('userData')), pkgFiles))
}

let playwrightCliBin: string | undefined
let fallbackBin: string | undefined
let gitFirstBin: string | undefined
type CronRunnerDeps = Parameters<typeof buildCronRunner>[0]
type LaunchRequest = Parameters<CronRunnerDeps['launch']>[0]
type LaunchResult = Awaited<ReturnType<CronRunnerDeps['launch']>>
type RunLeftovers = Awaited<ReturnType<CronRunnerDeps['runLeftovers']>>
let cronRunner: ReturnType<typeof buildCronRunner> | null = null
let connectorAccounts: ConnectorAccountStore | null = null
let connectorRegistry: ConnectorRegistry | null = null
let connectorSecrets: ConnectorSecretStore | null = null
let connectorWriteAsks: WriteAsks | null = null
let connectorRouter: ConnectorCommandRouter | null = null
let connectorInbox: ConnectorInboxBridge | null = null
let connectorChecks: ConnectorAccountChecks | null = null
let inboxLine: InboxLine | null = null
let connectorSetupHost: ConnectorSetupHost | null = null
type Butler = ReturnType<typeof buildButler>
type AssistBackendChoice = Awaited<ReturnType<Parameters<typeof buildButler>[0]['backend']>>
let butler: Butler | null = null
let handOver: ReturnType<typeof buildHandOver> | null = null
let sessionAsks: ReturnType<typeof buildSessionAsks> | null = null
type SecretAsks = ReturnType<typeof buildSecretAsks>
type OwnerAsk = Parameters<SecretAsks['ask']>[0]
type SecretAnswer = Awaited<ReturnType<SecretAsks['ask']>>
let secretAsks: SecretAsks | null = null
let instructionAsks: ReturnType<typeof buildInstructionAsks> | null = null
let hookRegDir: string | undefined
let guard: ResourceGuard | undefined
let agentToolsPlugin: string | undefined
let docsWritingPlugin: string | undefined
const docsPluginWhileOn = (): string | undefined =>
  docsWritingOn() ? docsWritingPlugin : undefined

const ATTACHMENTS_KEPT_MS = 7 * 24 * 60 * 60 * 1000
const SWITCH_FLIPS_GATHER_MS = 2000
const ATTACHMENTS_PRUNED_EVERY_MS = 24 * 60 * 60 * 1000
const ELEMENT_PICKS_KEPT_MS = 24 * 60 * 60 * 1000
const ELEMENT_PICKS_PRUNED_EVERY_MS = 60 * 60 * 1000

function elementPicksDir(): string {
  return path.join(app.getPath('userData'), 'element-picks')
}

async function savePictureIn(dir: string, extension: string, picture: Buffer): Promise<string> {
  await fs.promises.mkdir(dir, { recursive: true })
  const file = path.join(dir, `${crypto.randomUUID()}.${extension}`)
  await fs.promises.writeFile(file, picture)
  return file
}

function savePickOnThisMac(png: Buffer): Promise<string> {
  return savePictureIn(elementPicksDir(), 'png', png)
}

const PASTED_PICTURES_KEPT_MS = 7 * 24 * 60 * 60 * 1000
const PASTED_PICTURES_PRUNED_EVERY_MS = 24 * 60 * 60 * 1000

function pastedPicturesDir(): string {
  return path.join(app.getPath('userData'), 'palette-pictures')
}

async function savePastedPicture(dataUrl: string): Promise<string | null> {
  const [, mime, picture] = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl) ?? []
  if (!Object.hasOwn(PASTED_PICTURE_EXTENSIONS, mime ?? '')) return null
  return savePictureIn(
    pastedPicturesDir(),
    PASTED_PICTURE_EXTENSIONS[mime],
    Buffer.from(picture, 'base64')
  )
}

async function withPastedPicturesOn(
  machine: string | undefined,
  text: string,
  eachWithinMs?: number
): Promise<string> {
  if (!machine) return text
  let there = text
  await Promise.all(
    pastedPicturesIn(text, pastedPicturesDir()).map(async (file) => {
      try {
        const picture = await fs.promises.readFile(file)
        const copy = await hosts
          .machine(machine)
          .savePick(path.basename(file), picture, eachWithinMs)
        there = there.replaceAll(file, copy)
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error)
        sendToRenderer(CH.toast.show, `A pasted picture could not be copied to ${machine}: ${why}`)
      }
    })
  )
  return there
}

async function withPastedPicturesOnItsMachine(
  options: CreateTabOptions
): Promise<CreateTabOptions> {
  const machine = typeof options.cwd === 'string' ? parseRemoteKey(options.cwd)?.host : undefined
  if (!options.firstPrompt) return options
  return { ...options, firstPrompt: await withPastedPicturesOn(machine, options.firstPrompt) }
}

const A_PICTURE_IS_COPIED_WHILE_THE_KOLOFT_COMMAND_WAITS_MS = AGENT_SHIM_WAITS_MS / 2

function withPastedPicturesWhereItRuns(t: Target, text: string): Promise<string> {
  const machine = t.tabId ? machineOfTab(t.tabId) : parseRemoteKey(t.workspace ?? '')?.host
  return withPastedPicturesOn(machine, text, A_PICTURE_IS_COPIED_WHILE_THE_KOLOFT_COMMAND_WAITS_MS)
}

function syncAnswerable(): void {
  const binding = discordBinding()
  if (!hookRegDir || !binding) return
  for (const s of allSessions()) {
    if (!s.alive) continue
    const on = discordConnected() && !!binding.channelOfTab(s.tabId)
    sessionBackends.get(s.backendId).answersMayComeFromElsewhere(s.tabId, on)
  }
}

const BOOT_TIME = Date.now()

let rendererReady = false

// CC§7
const usageViews = new Map<string, Omit<AccountView, keyof AccountMeta>>()

function viewKey(name: string, kind: AccountKind): string {
  return `${kind}:${name.toLowerCase()}`
}

function accountViews(): AccountView[] {
  return listAccounts().map((a) => ({ ...a, ...usageViews.get(viewKey(a.name, a.kind)) }))
}

function pushAccounts(): void {
  sendToRenderer(CH.accounts.update, windowAccountViews())
}

function notifyExpired(name: string, label: string): void {
  notifyPlain(
    `${label} account expired`,
    `Account ${name} expired and left the pool — sign in again from Settings to restore it`
  )
}

const signInsWithoutATab = new SignInsWithoutATab()

const savedHomeUsage = new SavedUsage<HomeUsage>(
  path.join(app.getPath('userData'), 'home-usage-snapshots.json')
)

function savedHomeUsageOf(a: AccountView): HomeUsage | undefined {
  return a.enabled ? savedHomeUsage.get(viewKey(a.name, a.kind)) : undefined
}

function windowAccountViews(): AccountView[] {
  return withSavedHomeUsage(accountViews(), savedHomeUsageOf)
}

function pushHomeAccount(name: string, kind: SignInFolderKind): void {
  const key = viewKey(name, kind)
  if (findAccount(name, kind)?.status === 'ok')
    saveHomeUsage(savedHomeUsage, key, usageViews.get(key))
  pushAccounts()
}

const homeAccountsDeps = {
  app,
  accountViews,
  allLimitedNotice,
  findAccount,
  foldHomeSignIn,
  listAccounts,
  noteHomeAccount,
  pushHomeAccount,
  savedHomeUsageOf,
  usageViews,
  viewKey,
  sessionAccounts: () => sessionAccounts,
  signInInATab: (...signIn: Parameters<typeof signInToHome>) => signInToHome(...signIn)
}

function watchPickRequests(pickDir: string): fs.FSWatcher | null {
  return watchAndSweepJsonDrops(
    pickDir,
    oncePerName((name) =>
      name.startsWith('req-') ? (obj): void => void handlePickRequest(pickDir, name, obj) : null
    )
  )
}

function machineOfTab(tabId: string): string | undefined {
  return sessionBackends.machineOfTab(tabId)
}

function hostOfTab(tabId: string): HostId {
  return machineOfTab(tabId) ? 'ssh' : 'local'
}

function agentToolsOn(): boolean {
  return loadSettings().agentTools
}

// CC§2
function pinnedKeyOn(host: string, onMachine: string): string {
  for (const pinned of workspaceMgr?.remoteTargets().find((t) => t.host === host)?.paths ?? []) {
    const real = workspaceMgr?.realRemotePath({ host, path: pinned }) ?? pinned
    if (onMachine === real || onMachine.startsWith(real + '/'))
      return formatRemoteKey(host, pinned + onMachine.slice(real.length))
  }
  return formatRemoteKey(host, onMachine)
}

// ADR-0025 CC§3
function projectInfoOnHost(cwd: string): ProjectInfo {
  const key = parseRemoteKey(cwd)
  if (!key) return projectInfoFor(cwd)
  const worktreeName = worktreeNameAround(key.path)
  let tree = key.path
  while (worktreeName && !worktreeHomeRoot(tree)) tree = path.posix.dirname(tree)
  const top = (worktreeName && worktreeHomeRoot(tree)) || key.path
  const pinned = (workspaceMgr?.remoteTargets().find((t) => t.host === key.host)?.paths ?? [])
    .filter((p) => top === p || top.startsWith(p + '/'))
    .sort((a, b) => b.length - a.length)[0]
  return {
    root: formatRemoteKey(key.host, pinned ?? top),
    treeRoot: formatRemoteKey(key.host, tree),
    ...(worktreeName && { worktreeName })
  }
}

const projectInfoToClose = (dir: string): ProjectInfo =>
  isRemoteKey(dir) ? projectInfoOnHost(dir) : projectInfoToCloseOnThisMac(dir)

const isGoneFromItsMachine = (dir: string): Promise<boolean> => isGone(dir, hosts.machineOf(dir))

function machineTreeIo(cwd: string): TreeIo {
  const host = parseRemoteKey(cwd)!.host
  const machine = hosts.machine(host)
  return {
    git: async (dir, args) => {
      const r = await machine.gitRun(dir, args)
      if (r.code === 0) return r.stdout.trimEnd()
      throw Object.assign(new Error(r.stderr || 'git failed'), { code: r.code ?? undefined })
    },
    exists: (p) => machine.dirExists(p),
    real: (p) => p,
    keyed: (listed) => pinnedKeyOn(host, listed),
    machine
  }
}

const machineReach: MachineReach = {
  poke: (host) => remoteSync?.pokeNow(host),
  connected: (host) => !!remoteSync?.connected(host)
}

const machineRemoteDeps = {
  machine: (host: string) => hosts.machine(host),
  hosts: () => workspaceMgr?.remoteTargets().map((t) => t.host) ?? [],
  keyed: pinnedKeyOn,
  mirrorDir: (host: string) => mirrorHookDir(app.getPath('userData'), host),
  alive: (host: string) => remoteSync?.alive(host) ?? new Set<string>(),
  connected: (host: string) => !!remoteSync?.connected(host),
  setupLine: () => setupLine(playwrightCliBin)
}

function machineProbes(cwd: string): ResumeProbes {
  const host = hosts.of(cwd)
  return {
    dirExists: dirProbeOn(host),
    halfMade: (tree) => isAHalfMadeWorktree(tree, hosts.machineOf(cwd)),
    occupantOf: (dir) => sessionBackends.occupantOf(dir),
    recorded: (dir) => sessionBackends.worktreeRecords.recorded(host.keyed(dir)),
    ...gitProbes(hostGitOut)
  }
}

function remoteHostOfTab(tabId: string): string | undefined {
  return ptyMgr.get(tabId)?.remoteHost
}

function projectRows(): WorkspaceRows[] {
  return (workspaceMgr?.rows() ?? []).filter((w) => !w.workspace.claim)
}

function butlerSide(tabId: string): boolean {
  return (
    !!butler?.isButlerTab(tabId) ||
    sessionBackends.workspaceOfTab(tabId) === conductorFolder(app.getPath('userData'))
  )
}

async function mcpServersNow(): Promise<McpServer[]> {
  const folders = [
    ...(workspaceMgr?.pinnedPathList() ?? []).filter((p) => !isRemoteKey(p)),
    conductorFolder(app.getPath('userData'))
  ]
  return agentsMain.mcpServersOn(folders)
}

function pinnedWorkspaceOfTab(tabId: string): string | undefined {
  const workspace = sessionBackends.workspaceOfTab(tabId)
  return workspace && workspaceMgr?.isPinned(workspace) ? workspace : undefined
}

function notesFileOfScope(scope: string): string | undefined {
  return scope === GLOBAL_SCOPE || workspaceMgr?.isPinned(scope)
    ? ensureNotesFile(notesBaseDir(), scope, {
        home: realpathSafe(os.homedir()),
        workspacePaths: workspaceMgr?.pinnedPathList() ?? []
      })
    : undefined
}

const runtimePlugins = runtimePluginsWithTestConnector(PLUGINS)
const commands = new Commands(runtimePlugins)

const workbenchCommands: PluginStartDeps['workbench']['commands'] = {
  open: async (tabId, target, view) => {
    const machine = machineOfTab(tabId)
    if (machine && !schemeOf(target)) return openOnMachine(tabId, machine, target, view)
    const routed = routeFor(target, 'agent')
    const decision: RouteDecision =
      routed.reason === 'unsupported-target' && !schemeOf(target) && (await isRegularFile(target))
        ? { dest: 'preview', target }
        : routed
    return openInWorkbench(tabId, decision, 'agent', target, view)
  },
  announceOpened: (opened) => moments.announce(FILE_OPENED, opened),
  notesFileOf: (tabId) => {
    const scope = butlerSide(tabId) ? GLOBAL_SCOPE : sessionBackends.workspaceOfTab(tabId)
    return scope ? notesFileOfScope(scope) : undefined
  }
}

const agentsMain = new AgentsMain()
const assist = koloftAssist({
  enabled: (backend) => !turnedOffNow(backend),
  modelFor: smallJobModel,
  target: (backend, model, onAccounts) => agentsMain.oneShotTarget(backend, model, onAccounts),
  oneShot: (backend) => agentsMain.oneShot(backend)
})
const assistRuns = new Map<number, AbortController>()

function turnedOffNow(backend: BackendId): string | null {
  return loadSettings().sessionMethods.enabled[backend] ? null : turnedOffLine(backend)
}

function installedBackends(): Promise<BackendAvailability[]> {
  return sessionBackends.availability((id) => ({
    id,
    available: false,
    reason: startupErrors[id] ?? `${BACKEND_LABEL[id]} is not ready.`
  }))
}

async function assistBackendChoice(): Promise<AssistBackendChoice> {
  const settings = loadSettings()
  const order = butlerBackends(settings)
  const preferred = order[0]
  const inputs = {
    enabled: settings.sessionMethods.enabled,
    installed: await installedBackends(),
    accounts: listAccounts()
  }
  const choice = butlerStart(order, inputs, butlerNameNow())
  const notOnPreferred = 'error' in choice ? choice.inFull : choice.because
  if (notOnPreferred) logWhyButlerIsNotOn(preferred, inputs, notOnPreferred)
  if ('error' in choice) return choice
  const launch = await modelToLaunch(choice.backend, [
    butlerLayer(choice.backend),
    koloftLayer(choice.backend)
  ])
  if (!launch.ok) {
    showLaunchNotice(launch.notice)
    return { error: launch.notice.text }
  }
  const { model, effort } = launch.pick
  return {
    ...choice,
    ...(model && { model, modelOnAccounts: launch.onAccounts }),
    ...(effort && { effort })
  }
}

function logWhyButlerIsNotOn(
  preferred: BackendId,
  inputs: Parameters<typeof butlerStart>[1],
  said: string
): void {
  const probe = inputs.installed.find((b) => b.id === preferred)
  const found = probe?.available ? 'found' : `not found (${probe?.reason ?? 'no answer'})`
  const accounts = inputs.accounts
    .filter((a) => ACCOUNT_KINDS_OF[preferred].includes(a.kind))
    .map((a) => (a.enabled ? a.status : 'turned off'))
  console.error(
    `${BUTLER_OFF_ITS_AGENT_LOG} ${said} (${BACKEND_LABEL[preferred]} ${found}; its accounts: ${accounts.join(', ') || 'none'})`
  )
}

const messaging = sessionMessaging({
  get hosts() {
    return hosts
  },
  get hookRegDir() {
    return hookRegDir
  },
  get butler() {
    return butler
  },
  get sessionBackends() {
    return sessionBackends
  },
  get noteSent() {
    return noteSent
  },
  get opensAsOnlyKoloftSends() {
    return opensAsOnlyKoloftSends
  },
  get buildHandOver() {
    return buildHandOver
  },
  ptyMgr,
  machineOfTab,
  tabIdsOf
})

const syncRepoKeys = new GitRepoKeys(undefined, (machine, paths) =>
  Promise.all(
    paths.map(async (onMachine) => {
      const dir = formatRemoteKey(machine, onMachine)
      const common = (await hosts.of(dir).gitOut(dir, COMMON_GIT_DIR))?.trim()
      return common ? formatRemoteKey(machine, common) : null
    })
  )
)

function syncSessionsOf(all: SessionInfo[]): SyncSession[] {
  return all.flatMap((s) =>
    s.alive && !s.overseer && s.sessionId
      ? [
          {
            tabId: s.tabId,
            sessionId: s.sessionId,
            title: s.title,
            treeRoot: s.treeRoot,
            files: s.files,
            liveWrites: s.liveWrites
          }
        ]
      : []
  )
}

function noticeOf(tabId: string): NoticeFile | undefined {
  const host = machineOfTab(tabId)
  const carried = carriedAgentStart.get(tabId)
  if (host) {
    const started = agentStartedUnder(tabId, carried)
    return started
      ? hosts.machine(host).notice([started], carried)
      : hosts.machine(host).notice(tabIdsOf(tabId), startedUnderOf(tabId))
  }
  return hookRegDir
    ? localNotice(noticeFile(hookRegDir, tabId), carried && noticeFile(hookRegDir, carried))
    : undefined
}

const sessionSyncDeps: PluginStartDeps['sessions']['sessionSync'] = {
  repoOf: (dir) => syncRepoKeys.resolve(dir),
  gitOut: (dir, args) => hosts.of(dir).gitOut(dir, args),
  notice: noticeOf
}

const modelsOfTheAccounts = accountModels({
  accounts: listAccounts,
  read: (backend, account) => agentsMain.listedModelsOf(backend, account),
  now: Date.now
})

async function modelCheckOn(
  backend: BackendId,
  asked: OwnPick,
  { lastReadWillDo = false, namedAsIs = false } = {}
): Promise<ModelCheck> {
  const lists =
    asked.model && listsModels(backend)
      ? await modelsOfTheAccounts.ofEachAccount(backend, lastReadWillDo)
      : []
  return checkModel(backend, asked, lists, namedAsIs)
}

interface PickLayer {
  pick: OwnPick | undefined
  from: ModelSetting
  saidAs: string
  named?: true
}

type ModelToLaunch = ModelFound | { ok: false; notice: LaunchNotice }

function cannotStart(
  backend: BackendId,
  check: Extract<ModelCheck, { ok: false }>,
  layers: readonly PickLayer[],
  asked: OwnPick
): LaunchNotice {
  const agent = BACKEND_LABEL[backend]
  const gaveModel = layers.find((l) => l.pick?.model) ?? layers[0]!
  if (check.why === 'lists not read')
    return {
      text: `Couldn’t read the ${agent} accounts’ model lists, so Koloft can’t tell which ${check.label} to run`,
      opens: { at: 'accounts' }
    }
  if (check.why === 'no account takes the effort') {
    const gaveEffort = layers.find((l) => l.pick?.effort) ?? gaveModel
    return {
      text: `No ${agent} account runs ${check.label} at ${effortLabel(asked.effort!)} thinking (model ${gaveModel.saidAs}; thinking ${gaveEffort.saidAs})`,
      opens: gaveEffort.from
    }
  }
  return {
    text: `No ${agent} account has ${check.label} (${gaveModel.saidAs})`,
    opens: gaveModel.from
  }
}

async function modelToLaunch(
  backend: BackendId,
  asIfSet: readonly PickLayer[]
): Promise<ModelToLaunch> {
  const layers = asIfSet.map((l) => ({ ...l, pick: withTheEffortItsModelNames(backend, l.pick) }))
  const asked = pickByLayers(layers.map((l) => l.pick)) ?? {}
  const namedAsIs = layers.find((l) => l.pick?.model)?.named === true
  const checked = await modelCheckOn(backend, asked, { namedAsIs })
  if (checked.ok) return checked
  return { ok: false, notice: cannotStart(backend, checked, layers, asked) }
}

const koloftLayer = (backend: BackendId): PickLayer => ({
  pick: loadSettings().koloftPicks[backend],
  from: { at: 'koloft', backend },
  saidAs: 'set in: Koloft settings'
})

const workspaceLayer = async (workspace: string, backend: BackendId): Promise<PickLayer> => ({
  pick: (await defaultsOfProjects.of(workspace))?.picks[backend],
  from: { at: 'workspace', workspace, backend },
  saidAs: `set in: workspace ${basename(workspace)}`
})

function showLaunchNotice(notice: LaunchNotice): void {
  sendToRenderer(CH.toast.notice, notice)
}

const defaultsOfProjects = projectDefaults({
  rootOf: (dir) => projectInfoOnHost(dir).root,
  reachable: (root) => {
    const remote = parseRemoteKey(root)
    return remote ? hosts.machine(remote.host).reachOrThrow() : Promise.resolve()
  },
  repoOf: (root, fresh) => hosts.of(root).github.repoOfAFolder(root, fresh),
  saved: () => loadSettings().sessionDefaults,
  save: (sessionDefaults) => commitSettings({ sessionDefaults }),
  repositoryOf: (root) => loadSettings().sessionDefaultsRepositories[root],
  rememberRepository: (root, repo) =>
    commitSettings({
      sessionDefaultsRepositories: { ...loadSettings().sessionDefaultsRepositories, [root]: repo }
    }),
  now: Date.now
})

const THE_OWNERS_ANSWER_ON_ITS_SETTINGS = "your answer about the project's settings"

const connectorSetupFolder = (): string =>
  path.join(app.getPath('userData'), 'conductors', 'connector-setup')

async function instructionsOf(workspace: string): Promise<string[]> {
  if (workspace === connectorSetupFolder()) return []
  const isButler = workspace === butlerFolderNow()
  const parts = ownerPartsOf(
    loadSettings().everyWorkspaceInstructions,
    await defaultsOfProjects.onceItsMachineAnswers(workspace),
    isButler
  )
  if (!isButler && connectorRegistry && connectorAccounts) {
    const connectorLine = workspaceConnectorsPrompt(workspace, {
      registry: connectorRegistry,
      accounts: connectorAccounts
    })
    if (connectorLine) parts.push(connectorLine)
  }
  return parts
}

const everyWorkspaceVersions = (): InstructionsVersion[] =>
  loadSettings().everyWorkspaceInstructions
const saveEveryWorkspaceVersions = (everyWorkspaceInstructions: InstructionsVersion[]): void => {
  commitSettings({ everyWorkspaceInstructions })
}

async function smallJobModel(
  backend: BackendId,
  table: ModelAndEffort
): Promise<ModelFound | null> {
  const checked = await modelCheckOn(backend, table, { lastReadWillDo: true })
  return checked.ok ? checked : null
}

const namedLayer = (backend: BackendId, pick: OwnPick): PickLayer => ({
  pick,
  from: { at: 'koloft', backend },
  saidAs: 'named for this session',
  named: true
})

const butlerLayer = (backend: BackendId): PickLayer => {
  const own = butlerPickOn(backend, loadSettings())
  return {
    pick: ownPickOf(own?.model, own?.effort),
    from: { at: 'assist', row: 'butler' },
    saidAs: `set in: ${butlerNameNow()}`
  }
}

async function sessionPick(
  backend: BackendId,
  named: OwnPick,
  from: PickedFrom
): Promise<SessionPick> {
  const own =
    from.at === 'workspace'
      ? [await workspaceLayer(from.workspace, backend)]
      : from.at === 'butler'
        ? [butlerLayer(backend)]
        : []
  const launch = await modelToLaunch(backend, [
    namedLayer(backend, named),
    ...own,
    koloftLayer(backend)
  ])
  return launch.ok ? launch : { ok: false, why: launch.notice.text }
}

async function withOwnDefaults(
  opts: CreateTabOptions
): Promise<CreateTabOptions | { notice: LaunchNotice }> {
  const backend = backendIdOf(opts.kind)
  if (!backend || typeof opts.cwd !== 'string' || !takesOwnDefaults(opts)) return opts
  const layers = [await workspaceLayer(opts.cwd, backend), koloftLayer(backend)]
  if (!pickByLayers(layers.map((l) => l.pick))) return opts
  const launch = await modelToLaunch(backend, layers)
  return launch.ok
    ? { ...opts, ...launch.pick, modelOnAccounts: launch.onAccounts }
    : { notice: launch.notice }
}

async function withAccountsOfItsModel<T extends CreateTabOptions>(opts: T): Promise<T> {
  const backend = backendIdOf(opts.kind)
  if (!backend || !opts.model || opts.modelOnAccounts || opts.resumeSessionId) return opts
  const checked = await modelCheckOn(backend, { model: opts.model, effort: opts.effort })
  return checked.ok ? { ...opts, modelOnAccounts: checked.onAccounts } : opts
}

async function ownersLaunch(
  opts: CreateTabOptions
): Promise<CreateTabOptions | { notice: LaunchNotice }> {
  const own = await withOwnDefaults(opts)
  return 'notice' in own ? own : withAccountsOfItsModel(own)
}

const butlerFolderNow = (): string => conductorFolder(app.getPath('userData'))
const isButlerNow = (tabId: string): boolean => !!butler?.isButlerTab(tabId)

const sessionDeps: SessionVerbDeps = {
  pickFor: sessionPick,
  workspaceOf: (tabId) => sessionBackends.workspaceOfTab(tabId),
  allSessions: () => allSessions().filter((s) => !s.overseer),
  tabOpen: (tabId) => sessionBackends.ownerOfTab(tabId) !== undefined,
  pinnedWorkspaces: pinnedPathsChecked,
  peerNames: () => sessionBackends.peerNames(),
  turnedOff: turnedOffNow,
  sessionMethods: () => loadSettings().sessionMethods,
  noUsableAccount: (backend) => sessionBackends.noUsableAccount(backend),
  installedBackends,
  launch: async (options) => {
    const title = options.name ?? BACKEND_LABEL[options.kind]
    return launchQuietTab(options, title, { launch: options })
  },
  launchForTheOwner: async (options, stillWanted) => {
    const own = await ownersLaunch(options)
    if ('notice' in own) {
      showLaunchNotice(own.notice)
      throw new Error(own.notice.text)
    }
    if (!(await mayStartByHand(options.kind, options.cwd)) || !stillWanted())
      throw new Error(START_CALLED_OFF)
    const title = options.name ?? BACKEND_LABEL[options.kind]
    const answered = { permission: ownersPermission(), kind: options.kind }
    return launchQuietTab({ ...own, ...answered }, title, { launch: { ...options, ...answered } })
  },
  handOverLaunch: (backend, handOver, task) =>
    sessionBackends.handOverLaunch(backend, handOver, task),
  assist,
  ...messaging.forSessionVerbs,
  withPastedPicturesWhereItRuns,
  get startedSessions() {
    return startedSessions
  },
  closable: closableSessions,
  whatIsLeft: async (target, waitUntil) => {
    const [held] = (target.tabId && sessionOfTab(target.tabId)?.unseen) || []
    return held
      ? [
          `its tab also holds “${held.title}”, which still works and would stop too: wait until it is done`
        ]
      : whatClosingWouldLose(target, undefined, waitUntil)
  },
  closeSoon: (inOrder, tellStarter) =>
    setTimeout(
      () =>
        void closeInOrder(inOrder, (target, text) => {
          tellTheOwner(text)
          tellStarter(target, text)
        }),
      CLOSE_AFTER_THE_CALLER_READS_ITS_REPLY_MS
    ),
  closeNow: async (inOrder, askedBy, tell) => {
    const closed = await closeInOrder(inOrder, (target, text) => {
      if (isButlerNow(askedBy)) sendToRenderer(CH.toast.show, text)
      else tellTheOwner(text)
      tell(target, text)
    })
    const oneIsBackInTheList = closed.length < inOrder.length
    if (oneIsBackInTheList) await workspaceMgr?.whenScanned()
    return closed
  },
  answerReaches: async ({ session, stillWaiting }) =>
    (!session.remote || machineReach.connected(session.remote.host)) &&
    verifyCallerStillWaiting(stillWaiting),
  overseer: {
    is: isButlerNow,
    peerName: () => asPeerName(butlerNameNow()),
    target: butlerTarget,
    folder: butlerFolderNow,
    ...butlersWords
  },
  speaksForTheOwner: butlerSide,
  sidebar: () => workspaceMgr?.rows() ?? [],
  worktrees: async (wsPath) => (await workspaceMgr?.worktrees(wsPath).catch(() => [])) ?? [],
  worktreeNamesTakenIn: (wsPath) => sessionBackends.worktreeNamesTakenIn(wsPath),
  readTurns: (key, n) => sessionBackends.turns(key, n),
  readTurnsInOrder: (key, n) => sessionBackends.turnsInOrder(key, n),
  transcriptPlaces: (key) => sessionBackends.transcriptPlaces(key),
  ownerWordsItQuotes: (backend, tabId) => sessionBackends.ownerWordsItQuotes(backend, tabId),
  resume: async (row) => {
    const resumed = await resumeRow(row, { rebuildGoneWorktree: true })
    if (!resumed.ok) throw new Error(resumed.error)
    return resumed.tabId
  },
  ready: tabTypable,
  bound: tabBound,
  asking: asksTheOwner,
  asleep: (sessionId) =>
    sleepers.tabOf(sessionId)
      ? { stillAsks: attention.sessionAsksAgainOnceOpened(sessionId) }
      : undefined,
  endedUnexpectedly: (sessionId) => !!endedSessions.tabOf(sessionId),
  staysEnded: async (tabId, sessionId) => {
    const machine = ptyMgr.get(tabId)?.remoteHost
    if (
      machine &&
      (await sessionBackends.waitGoneFromTheMachine(machine, sessionId, machineReach)) === 'alive'
    )
      endedSessions.tabClosed(tabId)
    return endedSessions.tabOf(sessionId) === tabId
  },
  opening: (sessionId) => !!tabOpenOn(sessionId) || !!sessionBackends.resumeUnderWay(sessionId),
  failedTurn: (tabId) => runtime.failedTurn(tabId),
  closeTheQuestionOfANudge,
  nothingCameAfterItsQuestionClosed: (tabId) => nudge.leftWithoutItsQuestion(tabId),
  stop: killTabFromMain,
  stopInBackground: (id) => sessionBackends.stopInBackground(id),
  answer: answerSession,
  undelivered: (callerTab, target, why, sentBy) => {
    const callerChannel = discordBinding()?.channelOfTab(callerTab)
    const channelId =
      callerChannel ?? (target.overseer ? discordBinding()?.channel()?.channelId : undefined)
    const text = `Could not deliver to ${target.name}: ${why}`
    logTrouble(text)
    const butlerTab = callerChannel ? callerTab : butler?.liveTab()
    const relay = discordRelay()
    if (channelId && relay?.reaches(butlerTab ?? callerTab)) relay.say(channelId, `⚠ ${text}`)
    else sendToRenderer(CH.toast.show, text)
    const sender = sentBy && allSessions().find((s) => s.alive && s.sessionId === sentBy)?.tabId
    if (callerChannel || (sender && isButlerNow(sender)))
      void handOver?.tell(butlerRecipient(), `[Koloft] ${text}`, discordMarks('plain'))
    else if (sender) void sessionCommand.tellFromKoloft(sender, `[Koloft] ${text}`)
  },
  command: async (callerTab, target, text, tellCaller) =>
    target.overseer &&
    discordBinding()?.channelOfTab(callerTab) &&
    discordRelay()?.reaches(callerTab)
      ? commandIntoButler(text)
      : typeCommandInto(target, text, toCaller(tellCaller)),
  screen: screenOf,
  waitingAsk: waitingAskOf,
  rowNote: (key) => roomNoteOfKey(key),
  announceStarting: (starting) => moments.announce(SESSION_STARTING, starting),
  announceStarted: (started) => moments.announce(SESSION_STARTED, started),
  ownersWords: (said) => withoutTheRelayTag(said)
}

const inboxDeps: PluginStartDeps['inbox'] = {
  now: () => Date.now(),
  startSession: async (request, stillWanted) => {
    const started = await sessionCommand.startFromInbox(request, ownersPermission(), stillWanted)
    if (!started.ok) return started
    const bound = sessionOfTab(started.sessionRef)?.sessionId
    return bound ? { ...started, sessionRef: bound } : started
  },
  notifyHighCard: (notice) => {
    const decision = routeHighInboxCard(windowFocused(), ownerAway(), hasDiscordButlerChannel())
    if (decision.os) showHighCardOsNotification(notice)
    if (decision.discord) void postDiscordInboxHighCard(notice)
  },
  onChanged: (snapshot) => {
    retractStaleCardOsNotifications(snapshot)
    updateDockBadge()
    inboxLine?.inboxChanged()
  },
  quitting: () => quitCommitted,
  toast: (text) => sendToRenderer(CH.toast.show, text)
}

async function answerSession(
  tabId: string,
  reply: string,
  reader: AnswerReader
): Promise<string | undefined> {
  return sessionAsks ? sessionAsks.answerSession(tabId, reply, reader) : STILL_STARTING
}

const ownerAsks = {
  sessionTab: (tabId: string): string => tabSpokenFor(tabId, ptyMgr.get(tabId) ?? { util: false }),
  ask: (a: OwnerAsk): Promise<SecretAnswer> =>
    secretAsks
      ? secretAsks.ask(a, OWNER_TYPES_A_SECRET_WITHIN_MS)
      : Promise.resolve({ ended: 'timeout' })
}

const sessionsCommands: PluginStartDeps['sessions']['commands'] = {
  workspace: { sidebar: projectRows },
  instructions: {
    // CC§28 CODEX§4 AGY§13
    askTheOwner: (ask, write, stillWaiting) =>
      instructionAsks
        ? instructionAsks.ask(
            ask,
            cronTestMs('KOLOFT_INSTRUCTIONS_ASK_MS', OWNER_TYPES_A_SECRET_WITHIN_MS),
            write,
            stillWaiting
          )
        : Promise.reject(new Error(STILL_STARTING)),
    overseerSide: butlerSide,
    isOverseer: isButlerNow,
    overseerBlock: () =>
      butlersBlock(
        () => loadSettings().butler,
        (butler) => commitSettings({ butler }),
        Date.now
      ),
    workspaceOf: pinnedWorkspaceOfTab,
    pinnedWorkspaces: sessionDeps.pinnedWorkspaces,
    workspaceBlock: (workspace) => workspaceBlock(defaultsOfProjects, workspace, Date.now),
    everyWorkspaceBlock: () =>
      everyWorkspaceBlock(everyWorkspaceVersions, saveEveryWorkspaceVersions, Date.now),
    nameOf: (s) =>
      isButlerNow(s.tabId) ? butlerNameNow() : (sidebarTitle(s) ?? BACKEND_LABEL[s.backendId])
  }
}

const cronCommand: PluginStartDeps['scheduled-tasks']['command'] = {
  pinnedWorkspaceOf: pinnedWorkspaceOfTab,
  resolveWorkspace: async (ref) => {
    const found = resolveWorkspace(ref, await pinnedPathsChecked())
    return found.ok ? { ok: true, value: found.value.path } : found
  },
  toast: (text) => sendToRenderer(CH.toast.show, text),
  now: () => new Date()
}

const secretCommand: PluginStartDeps['passwords']['secretCommand'] = {
  ...ownerAsks,
  machine: machineOfTab,
  pages: guestPagesOf,
  showSignIn: (tabId, url) => void openInWorkbench(tabId, routeFor(url, 'agent'), 'user'),
  open: openSignInEndOn,
  sleep
}

const pageCommand: PluginStartDeps['passwords']['pageCommand'] = {
  ...ownerAsks,
  webPagesOf: (tabId) => webPages.pagesOf(tabId),
  shoot: async ({ html, width, height }) => {
    const shot = await shootHtml(
      html,
      { width, height, pictureHeight: Infinity, mostPictures: 1 },
      'the page'
    )
    return shot.files[0]
  },
  sleep
}

async function pinnedPathsChecked(): Promise<{ path: string; missing: boolean }[]> {
  return (await workspaceMgr?.pinnedPathsCheckedOffTheMainThread()) ?? []
}

const accountsThatMayWorkOn = (machine?: string): AccountOnAServer[] => [
  ...listGitAccounts(),
  ...(machine ? listGitAccounts(machine) : [])
]

async function askWhereItIs<T>(
  folder: string,
  ask: (
    folder: string,
    machine: ScriptRunner,
    accounts: AccountOnAServer[]
  ) => Promise<T | undefined>
): Promise<T | undefined> {
  const machine = hosts.machineOf(folder)
  if (machine && !remoteSync?.connected(machine.name)) return undefined
  return ask(folder, machine ?? THIS_MAC, accountsThatMayWorkOn(machine?.name))
}

const INBOX_LOOK_WITHIN_MS = 30_000
const inboxRepositoriesFile = (): string =>
  path.join(app.getPath('userData'), 'github-inbox-repositories.json')
const inboxRepositoriesOnDisk = new BackgroundFile(inboxRepositoriesFile)

const githubMain: PluginStartDeps['github']['main'] = {
  repos: (wsPath) => hosts.of(wsPath).github,
  pinnedWorkspaces: pinnedPathsChecked,
  restampRows: () => workspaceMgr?.restampLive(),
  browserCookies: (domain) => session.fromPartition(BROWSER_PARTITION).cookies.get({ domain }),
  accounts: {
    ready: loginEnvReady,
    picked: (root) => gitAccounts?.pickedAccount(root),
    of: async (root) => gitAccounts?.accountOf(root),
    mayBeUsedIn: async (wsPath, foldersInside) => gitAccounts?.mayBeUsedIn(wsPath, foldersInside),
    all: () => gitAccounts?.views() ?? [],
    ghEnvOf: async (id) => gitAccounts?.ghEnvOf(id),
    machineGh: async (root, args, cwd) => (await gitAccounts?.machineGh(root, args, cwd)) ?? null
  },
  ghOnThisMac: ghRead,
  inbox: {
    settings: () => loadSettings().githubInbox,
    gh: (args, env) => runGh(args, env, INBOX_LOOK_WITHIN_MS),
    checkAccount: async (id) => gitAccounts?.checkOne(id),
    whyItCannotUse: async (wsPath, id) =>
      gitAccounts ? gitAccounts.whyItCannotUse(wsPath, id) : 'not-signed-in',
    pick: async (wsPath, id) => gitAccounts?.pick(wsPath, id),
    repositoriesIn: (wsPath) => askWhereItIs(wsPath, repositoriesInFolder),
    switchedOffAreNow: (repositoriesOff) => {
      const githubInbox = { ...loadSettings().githubInbox, repositoriesOff }
      sendToRenderer(CH.settings.update, saveSettings({ githubInbox }))
    },
    savedRepositories: {
      load: () => readJson(inboxRepositoriesFile()),
      save: (repositories) => inboxRepositoriesOnDisk.write(JSON.stringify(repositories))
    },
    lookNow: () => inboxLine?.lookNow()
  },
  confirmExternalWrite: (request, execute) => connectorWriteAsks!.confirm(request, execute),
  butlerSide,
  workspaceOfTab: (tabId) => sessionBackends.workspaceOfTab(tabId),
  pinnedPaths: () => workspaceMgr?.pinnedPathList() ?? []
}

const todoCommand: PluginStartDeps['todo'] = {
  allowed: butlerSide,
  sidebar: () => workspaceMgr?.rows() ?? [],
  pinnedWorkspaces: sessionDeps.pinnedWorkspaces,
  sessions: () => allSessions().filter((s) => !s.overseer),
  asking: asksTheOwner,
  asleep: (sessionId) => !!sleepers.tabOf(sessionId),
  endedUnexpectedly: sessionDeps.endedUnexpectedly,
  workLeft: async (row, merged) => {
    const tree = await closingTree(hostGitOut, projectInfoToClose(row.cwd), isGoneFromItsMachine)
    return tree ? whatIsLeft(hostGitOut, tree, merged) : null
  },
  deleting: (row) => treeRemovals.has(row.cwd),
  worktrees: sessionDeps.worktrees,
  repoOf: (wsPath) => hosts.of(wsPath).github.ownerSlashNameWhoeverIsSignedInOrThrow(wsPath),
  ghOfRepo: (wsPath) => hosts.of(wsPath).github.ghOfRepo(wsPath),
  mergedHeadsByBranch: (wsPath) => hosts.of(wsPath).github.mergedHeadsByBranch(wsPath),
  mergedHeads: (dir, branch) => mergedHeads(dir, branch),
  settings: { load: loadSettings, commit: commitSettings },
  projectFiles: async (wsPath) =>
    (await hosts.of(wsPath).listDirOrThrow(wsPath)).filter((e) => !e.isDir),
  readText: (file) => hosts.of(file).readText(file),
  servers: mcpServersNow,
  butlerFolder: butlerFolderNow,
  now: Date.now
}

const agentRequests = new AgentRequests({
  commands,
  tab: (tabId) => ptyMgr.get(tabId),
  session: sessionOfTab,
  enabled: (tabId) => {
    const backend = backendIdOf(ptyMgr.get(tabId)?.kind)
    return !!backend && agentToolsOn()
  },
  alive: pidAlive
})

async function handlePickRequest(pickDir: string, reqName: string, raw: unknown): Promise<void> {
  await answerPickRequest(pickDir, reqName, raw, {
    resumeSessionIdOf: (tabId) => ptyMgr.get(tabId),
    pick: (named, ask) => {
      const backend = backendIdOf(named)
      if (named !== undefined && !backend) return Promise.resolve(NO_START_PICK)
      return agentsMain.pickForThisStart(backend ?? AGENT_OF_UNNAMED_OLD_DATA, ask)
    }
  })
  pushAccounts()
}

let probeAllInFlight: Promise<AccountView[]> | null = null
let probeOnceTheRendererIsUp: LaunchUsageProbe = null

function probeAllForPanel(): Promise<AccountView[]> {
  if (probeAllInFlight) return probeAllInFlight
  const round = (async (): Promise<AccountView[]> => {
    await agentsMain.probeAllAccounts()
    pushAccounts()
    return windowAccountViews()
  })()
  probeAllInFlight = round
  const release = (): void => {
    if (probeAllInFlight === round) probeAllInFlight = null
  }
  void round.then(release, release)
  return round
}

const LAUNCH_PROBES: Record<NonNullable<LaunchUsageProbe>, () => Promise<unknown>> = {
  everyAccount: probeAllForPanel,
  signInFoldersOnly: () => agentsMain.probeSignInFolderAccounts()
}

async function addAccount(
  name: string,
  kind: AccountKind,
  secret: string,
  endpoint?: { baseUrl?: string; model?: string }
): Promise<AccountAddResult> {
  const v = validateNewAccount(name, kind)
  if (v !== 'ok') return { ok: false, error: v }
  const trimmed = typeof secret === 'string' ? secret.trim() : ''
  if (!trimmed) return { ok: false, error: 'unknown' }
  const baseUrl = endpoint?.baseUrl?.trim()
  const model = endpoint?.model?.trim() || undefined
  if (takesAnEndpoint(kind) && !isHttpUrl(baseUrl)) return { ok: false, error: 'invalid-endpoint' }
  return agentsMain.addSecret(kind, name, trimmed, { baseUrl, model })
}

const keysBeingReplaced = new Map<string, Promise<unknown>>()

async function replaceAccountKey(
  name: string,
  kind: SignInFolderKind,
  key: string
): Promise<AccountAddResult> {
  const trimmed = key.trim()
  if (!trimmed || !findAccount(name, kind)) return { ok: false, error: 'unknown' }
  const account = viewKey(name, kind)
  const store = (): Promise<AccountAddResult> => agentsMain.addSecret(kind, name, trimmed, {})
  const replacing = (keysBeingReplaced.get(account) ?? Promise.resolve()).then(store, store)
  keysBeingReplaced.set(account, replacing)
  try {
    return await replacing
  } finally {
    if (keysBeingReplaced.get(account) === replacing) keysBeingReplaced.delete(account)
    modelsOfTheAccounts.forget(BACKEND_OF_SIGN_IN_FOLDER[kind], name)
  }
}

function foldHomeSignIn(name: string, kind: SignInFolderKind, signedIn: boolean): void {
  if (!signedIn) savedHomeUsage.delete(viewKey(name, kind))
  const acct = findAccount(name, kind)
  if (!acct) return
  const status = signedIn ? 'ok' : acct.status === 'ok' ? 'expired' : acct.status
  if (status === acct.status) return
  upsertAccountMeta({ ...acct, status })
  if (status === 'expired') notifyExpired(name, BACKEND_LABEL[BACKEND_OF_SIGN_IN_FOLDER[kind]])
}

function forgetAccount(name: string, kind: AccountKind): void {
  agentsMain.forgetAccount(kind, name)
  removeAccountMeta(name, kind)
  usageViews.delete(viewKey(name, kind))
  savedHomeUsage.delete(viewKey(name, kind))
  pushAccounts()
}

function noteHomeAccount(name: string, kind: SignInFolderKind): void {
  const acct = findAccount(name, kind)
  upsertAccountMeta({
    name,
    kind,
    enabled: acct?.enabled ?? true,
    fable: 'unknown',
    status: acct?.status ?? 'unverified',
    addedAt: acct?.addedAt ?? Date.now()
  })
  pushAccounts()
}

const { signInPtys, endHomeSignIn, signInToHome } = terminalSignInsOf({
  usageViews,
  viewKey,
  forgetAccount,
  noteHomeAccount,
  homeShellTab,
  installCommand: (backend) => agentsMain.installCommand(backend),
  installStarted,
  installTabOf,
  signInChanged: (progress) => agentsMain.signInChanged(progress),
  heldSignInFailure: () => agentsMain.heldSignInFailure(),
  forgetHeldSignInFailure: () => agentsMain.forgetHeldSignInFailure()
})

agentsMain.watchSignIns((news) => {
  sendToRenderer(CH.accounts.signInProgress, news)
})

function markKeyAccountsSavedOnDisk(): void {
  for (const a of listAccounts())
    if (agentsMain.folderSaysItRunsOnAKey(a.kind, a.name))
      usageViews.set(viewKey(a.name, a.kind), { apiKey: true })
}

function homeShellTab(
  launchCommand: string,
  envSetForThisTab?: Record<string, string>
): { tabId: string; cwd: string } {
  const cwd = os.homedir()
  const promptItMayLeaveRefusesAgents = ptyMgr.shimDir ? `; ${putFirstOnPath(ptyMgr.shimDir)}` : ''
  const handle = ptyMgr.create({
    kind: 'shell',
    koloftShim: true,
    cwd,
    cols: 100,
    rows: 30,
    envSetForThisTab,
    launchCommand: launchCommand + promptItMayLeaveRefusesAgents
  })
  return { tabId: handle.id, cwd }
}

const toolInstallPtys = new Set<string>()
const runningInstalls = new RunningInstalls()

function runningInstallOf(backend: BackendId): RunningInstall | null {
  const running = runningInstalls.of(backend)
  return running && ptyMgr.get(running.tab.tabId)?.alive ? running : null
}

function installTabOf(backend: BackendId): InstallTab | null {
  const running = runningInstallOf(backend)
  return running?.shown ? running.tab : null
}

function installStarted(backend: BackendId, install: RunningInstall): void {
  toolInstallPtys.add(install.tab.tabId)
  runningInstalls.started(backend, install)
}

function installTool(backend: BackendId): InstallTab | null {
  const running = runningInstallOf(backend)
  if (running) return running.shown ? running.tab : null
  const tab = homeShellTab(
    installThen(
      backend,
      agentsMain.installCommand(backend),
      () => 'exit',
      process.env.KOLOFT_TEST_TOOL_INSTALLER
    )
  )
  installStarted(backend, { tab, shown: true })
  return tab
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: PREVIEW_FILE_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true
    }
  },
  { scheme: MACHINE_PAGE_SCHEME, privileges: { standard: true, secure: true } },
  // PLATFORM§15
  { scheme: 'crx', privileges: { bypassCSP: true } }
])

function takeStubbedDialogPick(queueFile: string): string | null {
  let queued: string[]
  try {
    queued = fs
      .readFileSync(queueFile, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
  } catch {
    return null
  }
  const picked = queued.shift()
  if (!picked) return null
  try {
    if (queued.length) fs.writeFileSync(queueFile, queued.join('\n') + '\n')
    else fs.rmSync(queueFile, { force: true })
  } catch {}
  return picked
}

function mimeOf(p: string): string {
  const map: Record<string, string> = {
    '.html': 'text/html',
    '.htm': 'text/html',
    '.pdf': 'application/pdf',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.ico': 'image/x-icon',
    '.css': 'text/css',
    '.js': 'text/javascript',
    '.mjs': 'text/javascript',
    '.wasm': 'application/wasm',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mp3': 'audio/mpeg',
    '.json': 'application/json',
    '.txt': 'text/plain'
  }
  return map[extOf(p)] || 'application/octet-stream'
}

function hostPreload(): string {
  return path.join(__dirname, '../preload/index.js')
}

// PLATFORM§5
const teardownKilledPtys = new Set<string>()

function followKeepAwake(on: boolean): void {
  applyKeepAwake(on)
  terminalHost.keepsTheMacAwake(on)
}

let hostKeyRead: Promise<void> | undefined

function terminalsMayOutliveKoloft(): Promise<void> {
  return (hostKeyRead ??= keyOfTheTerminalHosts(terminalHost.anotherIsLeft).then((key) => {
    if (key) terminalHost.adoptableWith(key)
  }))
}

let terminalsBack: Promise<void> | undefined

// PLATFORM§96
const LOGIN_ITEMS_PAGE = 'x-apple.systempreferences:com.apple.LoginItems-Settings.extension'
const COULD_NOT_REACH_THEM: Notice = {
  text: 'Koloft could not reach the sessions you left running. Quit and open Koloft again.'
}
const MACOS_STOPPED_THEM: Notice = {
  text: 'macOS stopped what you left running: Koloft is off in Login Items',
  opens: { at: 'login-items' }
}

function takeBackTerminals(): Promise<void> {
  return (terminalsBack ??= (async () => {
    if (terminalHost.anotherIsLeft) {
      await terminalsMayOutliveKoloft()
      if (!terminalHost.keepsTerminals) sendToRenderer(CH.toast.notice, COULD_NOT_REACH_THEM)
    }
    const agentsBack: Promise<void>[] = []
    const { byMacos, atRest } = await terminalHost.takeBack((back) =>
      agentsBack.push(takeBackTerminal(back))
    )
    for (const tabId of atRest) stoppedAtRest.add(tabId)
    if (byMacos) sendToRenderer(CH.toast.notice, MACOS_STOPPED_THEM)
    await Promise.all(agentsBack)
    if (agentsBack.length) guard?.liftWhatRanOnWithoutKoloft(ptyTabIds())
    writeRelayEnv(ptyTabIds())
  })().finally(() => {
    everySessionThatRanOnIsBack = true
    sayTheyAreBack()
  }))
}

const ranOnWhileKoloftWasGone = new Set<string>()
const stoppedAtRest = new Set<string>()

async function takeBackTerminal(back: TerminalBack): Promise<void> {
  let tab: PtyHandle | undefined
  try {
    tab = ptyMgr.takeBack(back)
  } catch (error) {
    console.error('[koloft] a terminal that ran on without Koloft could not be taken back:', error)
    return back.terminal.hangUp()
  }
  if (!tab) return
  const { id, kind, util, agentFacts } = tab
  if (util) return terminalOutput.keepForAReload(id)
  const backend = backendIdOf(kind)
  if (!backend) return
  ranOnWhileKoloftWasGone.add(id)
  cronRunner?.startingTabIsBack(id)
  const { logBytesWhenKoloftLeft } = back
  try {
    await sessionBackends
      .get(backend)
      .takeBack({ tabId: id, facts: agentFacts, logBytesWhenKoloftLeft })
    void renewWhatItsHooksTellIt(id).catch((error) =>
      console.error('[koloft] a session that ran on was not given its new instructions:', error)
    )
  } catch (error) {
    console.error(
      '[koloft] what Koloft knew of a session that ran on did not all come back:',
      error
    )
  }
}

// ADR-0063
async function standingTextOf(tabId: string): Promise<string | undefined> {
  await workspaceMgr?.firstScan
  const workspace = sessionBackends.workspaceOfTab(tabId)
  const backend = sessionBackends.ownerOfTab(tabId)?.id
  if (!workspace || !backend) return undefined
  const quiet = sessionBackends.isToldToEndQuietly(sessionOfTab(tabId)?.sessionId)
  const standing = standingText(
    agentToolsOn() && koloftPrompt(backend, quiet),
    await instructionsOf(workspace)
  )
  return promptParts(...sessionBackends.toldBesidesTheWorkspace(tabId), standing).join('\n\n')
}

async function renewWhatItsHooksTellIt(tabId: string): Promise<void> {
  const text = await standingTextOf(tabId)
  if (text !== undefined && hookRegDir) renewStandingFile(hookRegDir, tabId, text)
}

const opensLater = new Set<string>()
const waitForTheirMachine = new Set<string>()

const shellsLeftIn = (saved: OpenTab | undefined): ShellTabBack[] =>
  shellsComingBack(ptyMgr.list(), new Set(saved?.tabIds)).back

function shellsGoToTheTabReopened(shells: ShellTabBack[], newTabId: string): void {
  for (const shell of shells) {
    ptyMgr.moveOwner(shell.ownerTabId, newTabId)
    sendToRenderer(CH.terminal.shellBack, { ...shell, ownerTabId: newTabId })
  }
}

function isOpenAgain(sessionId: string, tabId: string): void {
  leftOpenNotBackYet.delete(sessionId)
  waitForTheirMachine.delete(sessionId)
  if (!opensLater.delete(sessionId)) return
  const shells = shellsLeftIn(savedTabOf(sessionId))
  setImmediate(shellsGoToTheTabReopened, shells, tabId)
}

function liveTabOfSession(sessionId: string | undefined): string | undefined {
  if (!sessionId) return undefined
  return (
    allSessions().find((s) => s.alive && s.sessionId === sessionId)?.tabId ??
    ptyMgr.list().find((h) => h.alive && !h.util && h.resumeSessionId === sessionId)?.id ??
    sessionBackends.aliveTabFor(sessionId)
  )
}

function tabOpenOn(sessionId: string): string | undefined {
  return ptyMgr
    .list()
    .find(
      (h) =>
        h.alive &&
        !h.util &&
        !closedTabs.has(h.id) &&
        (sessionOfTab(h.id)?.sessionId || h.resumeSessionId) === sessionId
    )?.id
}

async function tabOpenOrOpeningOn(sessionId: string): Promise<string | undefined> {
  const open = tabOpenOn(sessionId)
  if (open) return open
  const opened = await sessionBackends.resumeUnderWay(sessionId)?.catch(() => undefined)
  return opened?.ok ? opened.id : undefined
}

const tabStopsUnderWay = new Map<string, Promise<boolean>>()

function noteTabStop(sessionId: string | undefined, stopping: Promise<boolean>): Promise<boolean> {
  if (!sessionId) return stopping
  const underWay = stopping.finally(() => {
    if (tabStopsUnderWay.get(sessionId) === underWay) tabStopsUnderWay.delete(sessionId)
  })
  tabStopsUnderWay.set(sessionId, underWay)
  return underWay
}

async function tabStopEnded(sessionId: string): Promise<void> {
  await tabStopsUnderWay.get(sessionId)?.catch(() => false)
}

async function staysOpenInATab(sessionId: string): Promise<boolean> {
  await tabStopEnded(sessionId)
  return !!(sleepers.tabOf(sessionId) ?? liveTabOfSession(sessionId))
}

function endShellsNobodyShows(ids: string[]): void {
  for (const id of ids) {
    teardownKilledPtys.add(id)
    ptyMgr.kill(id)
  }
}

function rendererTeardown(shellsWaitForTheReload = false): void {
  if (rendererReady) skipAsksQuestion.callOff()
  rendererReady = false
  cdpOps.windowGone()
  cronRunner?.onRendererTeardown((tabId) => !!ptyMgr.get(tabId)?.alive)
  closeAllDirWatchers()
  closeAllFileWatchers()
  remoteSync?.unwatchAll()
  const isShown = (id: string): boolean => terminalOutput.isAttached(id)
  for (const id of signInsWithoutATab.noteShownBeforeReloadAndListTheLeftBehind(isShown))
    ptyMgr.kill(id)
  terminalOutput.clear()
  pageRouting.overlayListenerLost()
  popupTabs.closeAll()
  if (uiActiveTabId !== null) activeTabBeforeReload = uiActiveTabId
  uiActiveTabId = null
  dirtyTabIds.clear()
  if (!shellsWaitForTheReload && !terminalsRunOn)
    endShellsNobodyShows(ptyMgr.list().flatMap((h) => (h.util ? [h.id] : [])))
  ptyMgr.reapDead()
}

function createWindow(): void {
  const geo = restoredWindowGeometry()
  windowOpenedAt = Date.now()
  mainWindow = new BrowserWindow({
    ...geo.bounds,
    minWidth: windowMinWidth(geo.bounds.width),
    minHeight: 560,
    ...fullscreenOption(geo.fullScreen && !OFF_SCREEN_TEST),
    show: !OFF_SCREEN_TEST,
    title: 'Koloft',
    backgroundColor: '#0e0e10',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
    webPreferences: {
      preload: hostPreload(),
      sandbox: false,
      contextIsolation: true,
      webviewTag: true,
      // PLATFORM§5
      backgroundThrottling: !BACKGROUND_TEST
    }
  })
  const appUrl = rendererUrl()
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-attach-webview', (e, webPreferences, params) => {
    if (!enforceGuestAttach(webPreferences, params, hostPreload())) e.preventDefault()
  })
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!isAppNavigation(url, appUrl)) e.preventDefault()
  })
  mainWindow.webContents.on('input-event', handsOnKoloft)
  // PLATFORM§10
  let pressedInHost = false
  mainWindow.webContents.on('before-mouse-event', (e, mouse) => {
    if (mouse.type === 'mouseDown') pressedInHost = true
    if (mouse.type !== 'mouseUp') return
    const releaseWithoutHostPress = !pressedInHost
    pressedInHost = false
    if (releaseWithoutHostPress) e.preventDefault()
  })
  // PLATFORM§5
  if (!OFF_SCREEN_TEST && geo.maximized && !geo.fullScreen) mainWindow.maximize()
  trackWindowState(
    mainWindow,
    OFF_SCREEN_TEST ? { maximized: geo.maximized, fullScreen: geo.fullScreen } : undefined,
    () => hiddenFromFullScreen,
    () => ptyMgr.sessionScreen
  )

  // PLATFORM§5
  mainWindow.webContents.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return
    rendererTeardown(true)
  })
  const win = mainWindow
  win.on('close', (e) => {
    if (quitCommitted || win.webContents.isCrashed()) return
    e.preventDefault()
    hideMainWindow(win)
  })
  mainWindow.on('closed', () => {
    rendererTeardown()
    mainWindow = null
  })
  // PLATFORM§5
  const crashReloads: number[] = []
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    if (details.reason === 'clean-exit') return
    const now = Date.now()
    if (!allowCrashReload(crashReloads, now)) {
      rendererTeardown()
      return
    }
    crashReloads.push(now)
    if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.reload()
  })
  // PLATFORM§20
  const WEBGL_REPAIR_BLUR_MS = 30_000
  let blurredAt = 0
  mainWindow.on('restore', requestWebglRepair)
  mainWindow.on('show', () => pushToPages.windowShown())
  mainWindow.on('enter-full-screen', () => sendToRenderer(CH.window.fullscreen, true))
  mainWindow.on('leave-full-screen', () => sendToRenderer(CH.window.fullscreen, false))
  mainWindow.on('focus', () => {
    // PLATFORM§10
    sendToRenderer(CH.window.focus, true)
    if (blurredAt && Date.now() - blurredAt > WEBGL_REPAIR_BLUR_MS) requestWebglRepair()
    blurredAt = 0
    ownerSeesTheTabTheyWatch()
    void freshness?.sweep({ host: null })
  })
  mainWindow.on('blur', () => {
    sendToRenderer(CH.window.focus, false)
    blurredAt = Date.now()
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    mainWindow.loadURL(devUrl)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

function rendererUrl(): string {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  return devUrl || pathToFileURL(path.join(__dirname, '../renderer/index.html')).toString()
}

app.whenReady().then(() => {
  terminalHost.settleIn(terminalHostsFolder(), stopsWhatRestsWithoutKoloftAfterMs())
  terminalHost.start()
  void terminalsMayOutliveKoloft()
  ptyMgr.sessionScreen = restoredWindowGeometry().sessionScreen
  const stallLog = signalLog(path.join(app.getPath('userData'), 'main-stalls.log'))
  const stalls = new StallWatchWhileFocused(stallLog)
  answerTheStuckWatch(
    (workerData) => createMainThreadStuckWorker({ workerData }),
    {
      pid: process.pid,
      samplesDir: path.join(app.getPath('userData'), 'main-stuck'),
      stuckAfterMs: envMs('KOLOFT_MAIN_STUCK_MS', STUCK_AFTER_MS) || STUCK_AFTER_MS
    },
    stallLog
  )
  const followFocus = (): void => stalls.follow(!!BrowserWindow.getFocusedWindow())
  app.on('browser-window-focus', followFocus)
  app.on('browser-window-blur', () => setImmediate(followFocus))
  presence.macLastUsed()
  protocol.handle(PREVIEW_FILE_SCHEME, async (request) => {
    const file = previewFileOf(request.url)
    if (!file) return new Response('Not found', { status: 404 })
    try {
      const view = new URL(request.url).searchParams.get('view') ?? ''
      const data = await previewProblems.watch(view, () => bytesOfAFileHere(file))
      return new Response(bodyOf(data), { headers: { 'content-type': mimeOf(file) } })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })

  setUpBrowserPartition({
    machinePage: machinePageResponse,
    beforeRequest: routePageRequest,
    guestPreload: path.join(__dirname, '../preload/guest.js')
  })
  setupPageShotPartition()
  updateDockBadge(attention.list())
  setUpExtensions({ window: () => mainWindow })
  pageDialogs.watchSignIns()
  pageDialogs.watchCertificates()
  pageTools.watchUnload()
  setupSecretLanding()
  setupGuestForwardsEnd()
  pageRouting.watchPopups()
  pageRouting.watchContextMenu()
  pageTools.muteUnderTest()
  pageTools.watchMuteWhileHidden()
  webPages.watchGestures()
  setupPermissionCleanup()
  pageTools.watchAudio()
  pageTools.watchLoadedAddresses()
  pageTools.watchFullscreen()

  sweepStaleGitRequestDirs(pidAlive)
  for (const old of ['muse-homes', 'muse-sessions.json', 'muse-open', 'muse-quota'])
    void fs.promises
      .rm(path.join(app.getPath('userData'), old), { recursive: true, force: true })
      .catch(() => {})
  const gitRequestDir = newGitRequestDir()
  const { shimDir, regDir, openDir, pickDir, agentDir, gitHelper, ghWrapper } = setupShim(
    gitRequestDir,
    conductorFolder(app.getPath('userData')),
    agentsMain.shimScripts(),
    writeSudoShimsWhereAnyTerminalIsTheOwners
  )
  ptyMgr.shimDir = shimDir
  ptyMgr.regDir = regDir
  try {
    docsWritingPlugin = writeDocsPlugin(app.getPath('userData'), agentsMain)
  } catch (err) {
    console.error('[koloft] the koloft-docs plugin could not be written:', err)
  }
  if (agentRequests.watch(agentDir)) {
    ptyMgr.agentDir = agentDir
    agentToolsPlugin = writeAgentPlugin(app.getPath('userData'), agentsMain)
    void removeUnusedPromptFiles(app.getPath('userData'))
  }
  let butlerHearsOfSwitches: ReturnType<typeof setTimeout> | undefined
  const butlerHearsSoon = (): void => {
    clearTimeout(butlerHearsOfSwitches)
    butlerHearsOfSwitches = setTimeout(
      () => butler?.whatItKnowsMayHaveChanged(),
      SWITCH_FLIPS_GATHER_MS
    )
  }
  onSwitchesChanged(() => {
    checkSkillsAgain()
    machinePkg = null
    if (!passwordsOn()) secretAsks?.declineAll()
    followDiscordSwitch()
    startedPlugins.github.followSwitch()
    connectorInbox?.syncPluginSwitches((id) => pluginStateOf(id).on, connectorChecks ?? undefined)
    inboxLine?.followSettings()
    try {
      writeSudoShimsWhereAnyTerminalIsTheOwners(shimDir)
      rewriteSudoShimsOfOpenToolShims(writeAgentToolsSudoShims)
      if (agentToolsPlugin) agentToolsPlugin = writeAgentPlugin(app.getPath('userData'), agentsMain)
    } catch (err) {
      console.error('[koloft] could not rewrite what a plugin switch changed:', err)
    }
    butlerHearsSoon()
  })
  const machineRequests = new MachineRequests({
    pty: ptyMgr,
    hosts,
    remoteTargets: () => workspaceMgr?.remoteTargets() ?? [],
    userData: () => app.getPath('userData'),
    machineOfTab,
    tabOfTmuxSession: (host, name) => sessionBackends.tabOfTmuxSession(host, name),
    sessionIdOf: (tabId) => sessionOfTab(tabId)?.sessionId,
    cameToTheMirrorThisRun: (machine, file) =>
      remoteSync?.cameToTheMirrorThisRun(machine, file) ?? false,
    agentReply: (tabId, raw, stillWaiting) => agentRequests.replyFor(tabId, raw, stillWaiting)
  })
  if (watchOpenRequests(openDir)) ptyMgr.openDir = openDir
  if (watchPickRequests(pickDir)) ptyMgr.pickDir = pickDir
  const pruneElementPicks = (): void => pruneStale(elementPicksDir(), ELEMENT_PICKS_KEPT_MS, true)
  pruneElementPicks()
  setInterval(pruneElementPicks, ELEMENT_PICKS_PRUNED_EVERY_MS).unref()
  const prunePastedPictures = (): void =>
    pruneStale(pastedPicturesDir(), PASTED_PICTURES_KEPT_MS, true)
  prunePastedPictures()
  setInterval(prunePastedPictures, PASTED_PICTURES_PRUNED_EVERY_MS).unref()

  ptyMgr.cdpDir = cdpEnvDir()
  startRelay()
  setRelayEnabled(loadSettings().browserControl, ptyTabIds())

  const hookDirs = setupHooks(
    (tabId) => anotherLiveInstanceOwns(tabId, pidAlive),
    agentsMain.tabFilesStoppedJobsStartFrom()
  )
  const statusline = setupStatusline()
  const playwrightBin = setupPlaywrightCli(cdpEnvDir())
  playwrightCliBin = playwrightBin
  fallbackBin = bundledGhDir()
  if (fallbackBin) process.env.PATH = pathWithDirLast(process.env.PATH, fallbackBin)
  gitFirstBin = setupBundledGit(path.dirname(playwrightBin), process.env.PATH)
  if (gitFirstBin) {
    process.env.PATH = pathWithDirFirst(process.env.PATH, gitFirstBin)
    void loginEnvReady()
  }
  // PLATFORM§2
  linkOrUnlink(path.join(shimDir, 'git'), gitFirstBin && path.join(gitFirstBin, 'git'))
  removeStaleLoginDirs(app.getPath('userData'))
  for (const agent of startedAgents)
    agent.appReady({
      hookDir: hookDirs.hookDir,
      settingsDir: hookDirs.settingsDir,
      shimRegDir: regDir
    })
  removeRemoteTabFilesNoLiveTabNeeds()
  const expiredGitAccountCards = new ExpiredGitAccountCards(inboxService)
  const followExpiredGitAccounts = (): void => {
    if (!gitAccounts || !workspaceMgr) return
    const machines = workspaceMgr.remoteTargets().map((t) => t.host)
    expiredGitAccountCards.follow(gitAccounts.views(), machines)
  }
  gitAccounts = new GitAccountService({
    userData: app.getPath('userData'),
    requestDir: gitRequestDir,
    gitHelper,
    ghBin: fallbackBin && path.join(fallbackBin, 'gh'),
    gcmBin: bundledGcm(),
    gcmNamespacePrefix: `${keychainNamespace(app.getName())}-git`,
    baseEnv: () => loginEnvReady().then(() => ({ ...process.env })),
    repoOf: async (wsPath) => {
      const slug = await hosts.of(wsPath).github.ownerSlashName(wsPath)
      const [owner, name] = slug?.split('/') ?? []
      return owner && name ? { owner, name } : null
    },
    openInBrowser: (url) => void leaveForOS(url, 'url'),
    progress: (p) => sendToRenderer(CH.gitAccounts.loginProgress, p),
    accountsChanged: (views) => {
      sendToRenderer(CH.gitAccounts.update, views)
      followExpiredGitAccounts()
      inboxLine?.followSettings()
    },
    picksChanged: () => {
      startedPlugins.github.sweepNow()
      workspaceMgr?.restampLive()
    },
    runOnMachine: async (machine, script, args = [], opts = {}) => {
      await loginEnvReady()
      return runSsh(machine, remoteAnswerCommand(script, args), {
        controlDir: remoteControlDir,
        timeoutMs: opts.timeoutMs,
        ...(opts.input !== undefined && { input: Buffer.from(opts.input) })
      })
    }
  })
  // ADR-0033
  Object.assign(process.env, gitAccounts.configEnv(process.env))
  gitAccounts.start()
  hookRegDir = hookDirs.regDir
  guard = new ResourceGuard({
    koloftPids: () => [process.pid, ...terminalHost.pids],
    read: readTheMachine,
    log: signalLog(path.join(app.getPath('userData'), 'machine.log')),
    memoryStaysCritical: () => pushToPages.memoryCritical(pagesInUse()),
    // ADR-0042
    agentTabsOnThisMac: () =>
      allSessions()
        .map((s) => s.tabId)
        .filter((tabId) => !machineOfTab(tabId)),
    lookedAt: () => lastTabTheOwnerLookedAt && sleepers.liveTabOf(lastTabTheOwnerLookedAt),
    changed: (state) => sendToRenderer(CH.machine.state, state),
    readTrees: readTaggedTable,
    giveWay: process.platform === 'darwin' ? giveWay : async () => {}
  })
  guard.start()

  ptyMgr.on('opened', () => writeRelayEnv(ptyTabIds()))
  ptyMgr.on('opened', (handle: PtyHandle) => void logAStartThatHangs(handle))
  ptyMgr.on('data', (d: { id: string; data: string }) => {
    // CC§12
    if (sleepers.has(d.id)) return
    const kind = ptyMgr.get(d.id)?.kind
    if (kind && kind !== 'shell') agentsMain.terminalSaid(kind, d.id, d.data)
    signInsWithoutATab.said(d.id, d.data)
    if (signInPtys.size) signInPtys.get(d.id)?.output.feed(d.data)
    runningInstalls.said(d.id, d.data)
    worktreeExits.watchForWorktreeRemoval(d.id, d.data)
    terminalOutput.push(d.id, d.data)
  })
  ptyMgr.on('process-title', (t: { id: string; name: string }) => {
    sendToRenderer(CH.terminal.processTitle, t)
  })
  ptyMgr.on('cwd', (c: { id: string; cwd: string }) => {
    sendToRenderer(CH.terminal.cwd, c)
  })
  subscribeTabSubsystems({
    toast: (message) => sendToRenderer(CH.toast.show, message),
    workspaces: () => workspaceMgr,
    announce: announceNow
  })
  ptyMgr.on('exit', (e) => {
    const exited = ptyMgr.get(e.id)
    if (!exited?.alive) agentsMain.terminalEnded(e.id)
    // CC§12 CODEX§5 AGY§1
    const unexpected =
      !e.endedByKoloft &&
      !closedTabs.has(e.id) &&
      !quitCommitted &&
      !!backendIdOf(exited?.kind) &&
      (exitedAbnormally(e) || killedYetExitedAsIfQuit(e))
    if (unexpected && endedFromOutside(e)) endedFromOutsideTabs.add(e.id)
    if (unexpected && exited)
      unexpectedExits.set(e.id, {
        heading: unexpectedExitHeading(exited, e),
        screenListsWhatWasTyped: ptyMgr.screenListsWhatWasTyped(e.id)
      })
    const left = closedTabs.has(e.id) ? closedTabs.get(e.id) : leftTabOf(sessionOfTab(e.id))
    const restarting = closedTabs.get(e.id) === null
    closedTabs.delete(e.id)
    const asleep = sleepers.has(e.id)
    const exit: TabEnded = {
      tabId: e.id,
      exitCode: e.exitCode,
      signal: e.signal,
      asleep,
      sessionGoesOn: quitCommitted || asleep || restarting,
      left: left ?? undefined,
      lastSession: exited?.resumeSessionId ?? startedSessions.lastIn(e.id),
      ...(unexpected ? { unexpected } : {})
    }
    for (const id of sleepers.exited(e.id, ptyMgr.get(e.id)?.resumeSessionId)) {
      if (unexpected) sessionCommand.tabMoved(id, e.id)
      else sessionCommand.tabClosed(id)
      forgetSleeper(id)
    }
    connectorWriteAsks?.forget(e.id)
    connectorSetupHost?.agentEnded(e.id)
    tabLifecycle.emit('exit', exit)
    if (!restarting) {
      earlierTabIds.delete(e.id)
      carriedAgentStart.delete(e.id)
      markAttached(e.id, false)
    }
    ownerInput.forget(e.id)
    if (hookRegDir) forgetAssistMarkers(hookRegDir, e.id)
    guard?.forget(e.id)
    if (exited?.utilMachine) forgetShellOnMachine(exited.utilMachine, e.id)
    const signInNobodyOpened =
      signInsWithoutATab.terminalEnded(e.id) && !terminalOutput.isAttached(e.id)
    runningInstalls.ended(e.id)
    if (toolInstallPtys.delete(e.id)) {
      sessionBackends.forgetAvailability()
      pushToSessions.toolsChanged()
    }
    const signingIn = signInPtys.get(e.id)
    if (signingIn) {
      signInPtys.delete(e.id)
      void endHomeSignIn(signingIn)
    }
    if (teardownKilledPtys.delete(e.id)) {
      terminalOutput.end(e.id, false)
      return
    }
    signInsWithoutATab.endedBeforeItWasDone(e.id)
    worktreeExits.tabExited(e)
    // PLATFORM§21
    terminalOutput.end(e.id, !sleepers.has(e.id) && !signInNobodyOpened)
    tabLifecycle.emit('teardown', exit)
    const sent: TerminalExit = {
      id: e.id,
      exitCode: e.exitCode,
      signal: e.signal,
      hostStopped: e.hostStopped
    }
    const accountIssue = agentsMain.takeWhyAStartFoundNoAccount(e.id)
    // ADR-0030
    if (accountIssue && !e.signal && e.exitCode === SHIM_FOUND_NO_ACCOUNT_EXIT)
      sent.accountIssue = accountIssue
    sendToRenderer(CH.terminal.exit, unexpected ? { ...sent, unexpected } : sent)
  })
  const sessionsChanged = sessionsChangedIn({
    noteSessions: onSessionsChanged,
    sendSessions,
    workspaces: () => workspaceMgr,
    syncAnswerable
  })
  runtime.on('auto-close', ({ tabId }: { tabId: string }) => sleepTab(tabId))
  runtime.on('turn-over', ({ tabId, over }: TurnOver) => {
    ptyMgr.wakeReady(tabId)
    announceNow(TURN_OVER, { tabId, over })
    if (!over) return sessionsOnThings?.used(tabId)
    sessionsOnThings?.turnEnded(tabId)
    const workspace = pinnedWorkspaceOfTab(tabId)
    if (workspace) freshness?.fetchSoon(workspace)
  })
  runtime.on('status', (t: StateChanged) => {
    ptyMgr.wakeReady(t.tabId)
    announceNow(STATE_CHANGED, t)
    if (t.next === 'waiting' || t.next === 'idle') {
      void askAgainIfKoloftClosedItsQuestion(t.tabId)
      nudge.becameQuiet(t.tabId)
    }
  })

  const userData = app.getPath('userData')
  const droppedSessionsLog = signalLog(path.join(userData, 'dropped-sessions.log'))
  const openTabsPath = path.join(userData, 'open-tabs.json')
  savedOpenTabs = readOpenTabs(openTabsPath)
  openTabsFile = new OpenTabsFile(openTabsPath, savedOpenTabs)
  sessionAccounts = new SessionAccounts(path.join(userData, 'session-accounts.json'))
  sessionOwnPicks = new SessionOwnPicks(path.join(userData, 'session-own-picks.json'))
  sessionsOnThings = new OpenSessionsOnThings({
    file: path.join(userData, 'session-things.json'),
    ready: openTabsKnown,
    tabs: tabsOfSessions,
    sidebarRows: () =>
      projectRows().flatMap(({ rows }) =>
        rows.map(({ id, title, untitled, mtime }) => ({
          id,
          title: untitled ? undefined : shownTitle(title),
          mtime: untitled ? 0 : mtime
        }))
      ),
    branchOf: (folder) => askWhereItIs(folder, checkedOutBranchOf),
    now: () => Date.now()
  })
  connectorAccounts = new ConnectorAccountStore({
    file: () => path.join(userData, 'connectors.json')
  })
  void moveLegacySecrets(
    loadSettings().gitAccounts.filter((a) => !a.gcmNamespace),
    connectorAccounts.listAccounts()
  )
  const storedDeps = {
    pty: ptyMgr,
    runtime,
    projectInfo: projectInfoOnHost,
    workspaceInstructions: instructionsOf,
    remoteDirExists: (dir: string) => hosts.machineOf(dir)!.sessionDirThere(dir),
    remoteTreeIo: machineTreeIo,
    worktreesOfEveryAgent: {
      recorded: (dir: string) => sessionBackends.worktreeRecords.recorded(dir),
      preparing: worktreesBeingPrepared
    },
    realFilesOn,
    changed: sessionsChanged,
    pinnedWorkspaces: () => workspaceMgr?.listedPathList() ?? [],
    rereadRows: () => workspaceMgr?.refresh(),
    replaced: (oldKey: string, newKey: string) => {
      workspaceMgr?.moveResident(oldKey, newKey)
      sessionsOnThings?.carriedOn(oldKey, newKey)
      startedSessions.carriedOn(oldKey, newKey)
      conversationReplaced(oldKey, newKey)
    },
    forked: (fromKey: string, newKey: string) => sessionsOnThings?.carriedOn(fromKey, newKey),
    events: (tabId: string, event: SessionEvent) => sessionBackends.observe(tabId, event),
    error: (message: string) => sendToRenderer(CH.toast.show, message),
    noAccountMessage: noAccountNow,
    koloftPrompt,
    hookRegDir: hookDirs.regDir
  }
  const koloftSessions: KoloftSessions = {
    stored: storedDeps,
    startToolShim: (folders, ask) => startToolShim(folders, ask, writeAgentToolsSudoShims),
    machines: {
      ...machineRemoteDeps,
      nextPull: (host) => remoteSync?.nextPullDone(host) ?? Promise.resolve(),
      hooksPulledFromNowOn: async (host) => !!(await remoteSync?.hooksPulledFromNowOn(host)),
      newInTheMirrorSince: (host) => remoteSync?.newInTheMirrorSince(host) ?? 0,
      sizeInTheMirrorBeforeThisRun: (file) => remoteSync?.sizeInTheMirrorBeforeThisRun(file) ?? 0,
      mirrorPulledThisRun: (host) => remoteSync?.mirrorPulledThisRun(host) ?? false,
      pokeNow: (host) => {
        remoteSync?.pokeNow(host)
      },
      saidWhenTheMachineWantsAPasswordFirst: signInThroughATabThatCanAskFirst,
      targets: () => workspaceMgr?.remoteTargets() ?? [],
      realPath: (machine, p) => workspaceMgr?.realRemotePath({ host: machine, path: p }) ?? p,
      heartbeatSaid: (host, agent) => remoteSync?.heartbeatSaid(host, agent) ?? [],
      controlDir: remoteControlDir
    },
    hosts,
    resumeProbes,
    machineProbes,
    removeUntouchedWorktree: (id, resource) => removeUntouchedWorktree({ id }, resource),
    keepSkillsIn,
    builtInStatusLine: () => (loadSettings().statuslineBuiltin ? statusline : undefined),
    skipPermissions: () => loadSettings().skipPermissions,
    assistOf: (cwd, resumeKey) => butler?.identityOfLaunch(cwd, resumeKey),
    browserEndpoint: async (tabId) => {
      await terminalHost.browserControlPortNamed()
      return relayEndpoint(tabId)
    },
    noteKoloftSent: messaging.noteKoloftSent,
    screenLines,
    notice: (text) => sendToRenderer(CH.toast.notice, { text }),
    playwrightBin,
    fallbackBin,
    gitBin: gitFirstBin,
    docsSkillsFolder: () => {
      const docs = docsPluginWhileOn()
      return docs && pluginSkills(docs)
    },
    docsPluginFolder: docsPluginWhileOn,
    docsWritingOn,
    agentTools: {
      enabled: agentToolsOn,
      answer: (tabId, dir, name, raw) => void agentRequests.answerFor(tabId, dir, name, raw),
      skillsFolder: () => agentToolsPlugin && pluginSkills(agentToolsPlugin),
      pluginFolder: () => agentToolsPlugin
    },
    gitAccounts: {
      configEnv: (env) => gitAccounts!.configEnv(env),
      ghWrapper
    },
    pastedPicturesDir,
    leftBehind,
    sessionOfTab,
    sessionTheTabHeld: (tabId, when) =>
      sessionsHeldByTabs.heldAt(tabId, when) ??
      savedOpenTabs.tabs.find((tab) => tab.tabIds?.includes(tabId))?.sessionId,
    sessionRebound: (prevId, nextId, source) => {
      workspaceMgr?.onSessionRebind(prevId, nextId, source)
      if (carriesTheWorkOn(source)) sessionsOnThings?.carriedOn(prevId, nextId)
      if (!replacesTheConversation(source)) return
      sessionsHeldByTabs.carriedOn(prevId, nextId)
      startedSessions.carriedOn(prevId, nextId)
      conversationReplaced(prevId, nextId)
    },
    messaged: (tabId, fromSessionId) => sessionCommand.messaged(tabId, fromSessionId),
    projectSettings: projectSettingsAsks,
    standingTextOf,
    sentItself: (toTabId, fromSessionId) => sessionCommand.sentItself(toTabId, fromSessionId),
    tellFromKoloft: (tabId, text) => sessionCommand.tellFromKoloft(tabId, text),
    isKoloftsOwnSession: (sessionId) => sessionBackends.isKoloftsOwnSession(sessionId),
    handedOverAgain: (tabId, message) => sessionCommand.handedOverAgain(tabId, message),
    mayNotHaveArrived: (tabId, message, why) =>
      sessionCommand.mayNotHaveArrived(tabId, message, why),
    relocated: (moved) => pushToSessions.relocated(moved),
    toolDone: (tabId, call) => {
      const endsTheAsk = sessionBackends
        .everyAgent()
        .reduce((ends, agent) => agent.toolRan(tabId, call) || ends, false)
      announceNow(TOOL_DONE, { tabId, call, endsTheAsk })
    },
    commandOutput: (tabId, output) => slash.output(tabId, output)
  }
  sessionsOfEach(
    startedAgents,
    koloftSessions,
    (backend) => sessionBackends.register(backend),
    (id, error) => {
      startupErrors[id] =
        `${agentManifest(id).name} session data could not be loaded; the original file is preserved. ${String(error)}`
    }
  )
  const runningBindings = (): Map<string, string> => {
    const m = sessionBackends.runningBindings()
    for (const [tabId, t] of sleepers) if (!m.has(t.sessionId)) m.set(t.sessionId, tabId)
    return m
  }
  const remoteRunning = (host: string): Set<string> => remoteSync?.alive(host) ?? new Set()
  const sendRowsToWindow = skipSameSend<WorkspaceRows[]>((rows) =>
    sendToRenderer(CH.workspace.rows, rows)
  )
  const workspaces = buildWorkspaces({
    agents: sessionBackends.rows,
    loadLayout,
    saveLayout,
    projectInfo: projectInfoFor,
    runningBindings,
    tabsIn: (wsPath) => sessionBackends.tabsIn(wsPath),
    killTab: (tabId) => void killTabPty(tabId),
    pushRows: (payload) => {
      sendRowsToWindow(payload)
      syncAnswerable()
    },
    freshness: (wsPath) => freshness?.get(wsPath),
    pluginData: startedPlugins.github.rowData,
    gitAccount: (wsPath) => gitAccounts?.workspaceAccount(wsPath),
    gitPickable: (wsPath) => !!gitAccounts?.pickableOnMachine(wsPath),
    answeredAboutItsSettings: (wsPath) => projectSettingsAsks.hasAnswersFor(wsPath),
    onRescanned: (wsPaths) => {
      followExpiredGitAccounts()
      void freshness?.refreshLocal(wsPaths)
      void gitAccounts?.refreshRepoKeys(wsPaths).then(() => workspaceMgr?.restampLive())
      startedPlugins.github.sweepNow()
      startedPlugins.github.workspacesRescanned()
      for (const agent of startedAgents) agent.workspacesRescanned()
      machineRequests.watchRemoteHookMirrors()
    },
    jobCountFor: (wsPath) => cronRunner?.jobCountFor(wsPath) ?? 0,
    remoteRunning,
    remoteConnected: (host) => remoteSync?.connected(host) ?? false,
    remoteProblem: (host) => remoteSync?.problem(host),
    remoteGit: (host, p) => remoteSync?.gitInfo(host, p),
    sessionsRunningOnTheMachine: (wsPath) => sessionBackends.sessionsRunningOnTheMachine(wsPath),
    endOnTheMachine: (host, key) => sessionBackends.endOnTheMachine(host, key),
    stopInBackground: (id) => {
      const title = rowOfKey(id)?.title ?? id
      void sessionBackends
        .stopInBackground(id)
        .catch(() => STILL_RUNS_WITH_ITS_MACHINE_OUT_OF_REACH)
        .then((whyNot) => whyNot && sendToRenderer(CH.toast.show, `"${title}": ${whyNot}`))
    },
    hiddenRow: (id) => sessionBackends.isKoloftsOwnSession(id),
    parentOf: (rowId) => startedSessions.aboveInTheList(rowId),
    aboveWhenRemoved: (sessionId) => startedSessions.aboveWhenRemoved(sessionId),
    tabStartingOver: (sessionId) => startedSessions.tabStartingOver(sessionId),
    rowsOfEndedTabs: () => [...endedSessions.sessionIds(), ...startedSessions.tabsStartingOver()],
    conductorsRoot: path.join(userData, 'conductors'),
    scratchRoots: scratchRootsAround(os.homedir(), os.tmpdir()),
    claimedFolder: butlersFolderClaim(userData)
  })
  workspaceMgr = workspaces
  for (const agent of startedAgents)
    agent.workspacesBuilt({
      pinnedPaths: () => workspaces.pinnedPathList(),
      listedPaths: () => workspaces.listedPathList(),
      remoteTargets: () => workspaces.remoteTargets(),
      kept: workspaces.keptInLayout,
      rereadRows: () => workspaces.refresh(),
      rereadGrownRows: () => workspaces.rescanForGrowth(),
      runningBindings,
      remoteRunning,
      sessionsOnDiskOrRunning: (ids) => {
        const stillThere = (key: string): boolean => sessionBackends.sessionStillThere(key, ids)
        butler?.forgetGone(stillThere)
        attention.forgetLastRunGone(stillThere)
        nudge.forgetLastRunGone(stillThere)
      },
      memberDropped: (sessionId, why) => droppedSessionsLog(`${sessionId} ${why}`)
    })
  const bindingNow = buildDiscordBinding({
    load: () => loadSettings().discord,
    save: (discord) => {
      void commitSettings({ discord })
      syncAnswerable()
      butlerHearsSoon()
    },
    saveQuietly: (discord) => void saveSettings({ discord }),
    rowsChanged: () => workspaceMgr?.refresh(),
    isButlerTab: (tabId) => !!butler?.isButlerTab(tabId)
  })
  turnTakenOtherThanByAHandOver = (tabId) =>
    turnTakenOnDiscord(tabId) || sessionCommand.owesItsReply(tabId)
  attention.turnTakenElsewhere = (tabId) =>
    (turnTakenOnDiscord(tabId) && !discordRelay()?.lostAReply(tabId)) ||
    startedPlugins.sessions.tookTheTurn(tabId)
  attention.owesItsReply = (tabId) => sessionCommand.owesItsReply(tabId)
  butler = buildButler({
    userData,
    realpath: realpathSafe,
    butler: () => loadSettings().butler,
    roleFacts: () => [
      ...bindingNow.butlerRoleFacts(),
      ...new Set(connectorAccounts?.listAccounts().map((a) => connectedFact(a.connectorId)))
    ],
    loadSession: () => loadSettings().butlerSession,
    saveSession: (butlerSession) => void commitSettings({ butlerSession }),
    backend: assistBackendChoice,
    tabAlive: (tabId) => !!ptyMgr.get(tabId)?.alive,
    liveTabFor: (_backend, key) => sessionBackends.aliveTabFor(key),
    runningElsewhere: (backend, key) => sessionBackends.runningElsewhere(backend, key),
    transcriptExists: async (_backend, key) => sessionBackends.transcriptExists(key),
    keepsOldPermission: (key) =>
      (sessionBackends.permissionAResumeKeeps(key) ?? ownersPermission()) !== ownersPermission(),
    start: (l) =>
      launchQuietTab(
        {
          kind: l.backend,
          cwd: l.cwd,
          role: l.role,
          ownerText: l.ownerText,
          conductor: true,
          permission: ownersPermission(),
          trustFolder: true,
          firstPrompt: l.firstPrompt,
          name: talksWithItsOwnTool(l.backend) ? asPeerName(l.title) : l.title,
          model: l.model,
          modelOnAccounts: l.modelOnAccounts,
          effort: l.effort
        },
        l.title
      ),
    resume: async (l) => {
      const res = await sessionBackends.get(l.backend).resume({
        sessionId: l.key,
        cwd: l.cwd,
        mode: 'direct',
        role: l.role,
        conductor: true,
        permission: ownersPermission(),
        trustFolder: true,
        model: l.model,
        effort: l.effort
      })
      if (!res.ok)
        throw new Error(res.code === 'backend' ? res.message : couldNotStart(l.title, res.reason))
      const spawned: SpawnedTab = {
        id: res.id,
        kind: l.backend,
        cwd: res.cwd,
        title: l.title,
        sessionId: l.key
      }
      sendToRenderer(CH.terminal.spawned, spawned)
      return res.id
    },
    kill: killTabFromMain,
    rowsChanged: () => workspaceMgr?.refresh(),
    toast: (text) => sendToRenderer(CH.toast.show, text),
    notice: async (text) =>
      (await handOver?.tell(butlerRecipient(), text, discordMarks('quiet'))) ?? false,
    news: [TODO_NEWS, GUIDE_MOVED_NEWS, HOW_TO_ASK_NEWS, startedPlugins.github.GITHUB_NEWS],
    noticeWhileOpen: async (text) =>
      (await handOver?.tell(butlerWhileOpen(), text, discordMarks('quiet'))) ?? false,
    pluginsOn: switchesThatAct,
    pluginsNews: (changed, lines) =>
      pluginsChangedNews(
        PLUGINS.filter((p) => p.id in changed).map((p) => ({
          name: p.name,
          on: changed[p.id],
          where: whereItWasSwitched(p)
        })),
        lines
      ),
    showsPromptBeforeBind,
    bindDeadlineMs: bindDeadlineMs(BUTLER_STARTS_WITHIN_MS)
  })
  const tabState = {
    backendOf: (tabId: string) => backendIdOf(ptyMgr.get(tabId)?.kind),
    boundKey: (tabId: string) => sessionOfTab(tabId)?.sessionId || undefined,
    status: (tabId: string) => runtime.statusOf(tabId),
    awaitsInput: (tabId: string) => runtime.awaitsInput(tabId),
    type: (tabId: string, keys: string[], stillWanted?: () => boolean) =>
      ptyMgr.type(tabId, keys, stillWanted)
  }
  const asks = buildSessionAsks({
    ...tabState,
    turnOver: (tabId) => runtime.turnOver(tabId),
    showsPromptBeforeBind,
    ownerTouchedSince: (tabId, at) => ownerInput.touchedSince(tabId, at),
    agents: sessionBackends
  })
  sessionAsks = asks
  asks.listen({
    asksChanged: followItsAsk,
    asked: followItsAsk
  })
  const ownerWaits = { waitsOnTheOwner: followItsAsk, ownerAnswered: followItsAsk }
  const secrets = buildSecretAsks({ owner: ownerWaits })
  const instructions = buildInstructionAsks({
    show: (asks) => pushToSessions.instructionAsks(asks),
    owner: ownerWaits,
    told: (text) => sendToRenderer(CH.toast.show, text)
  })
  instructionAsks = instructions
  const writeAsksNow = new WriteAsks({
    show: (asks) => sendToRenderer(CH.writeAsks.asks, asks),
    owner: ownerWaits,
    waitMs: () => cronTestMs('KOLOFT_CONNECTOR_WRITE_ASK_MS', CONNECTOR_WRITE_ASK_WAIT_MS),
    nameOf: (caller) =>
      isButlerNow(caller.tabId)
        ? butlerNameNow()
        : (sidebarTitle(caller.session) ?? BACKEND_LABEL[caller.session.backendId])
  })
  connectorWriteAsks = writeAsksNow
  connectorRegistry = new ConnectorRegistry(runtimePlugins)
  connectorSecrets = new ConnectorSecretStore()
  connectorRouter = new ConnectorCommandRouter({
    registry: connectorRegistry,
    accounts: connectorAccounts,
    secrets: connectorSecrets,
    isButler: (caller) => isButlerNow(caller.tabId),
    sessionFiles: (caller) => filesOfSession(caller, hosts),
    workspaceOfTab: pinnedWorkspaceOfTab,
    confirmExternalWrite: writeAsksNow.confirm,
    checkAccountNow: (accountId) => void connectorChecks?.checkOne(accountId, { force: true })
  })
  const testConnectors = testConnectorEnabled()
    ? [
        createTestConnectorDefinition(
          process.env.KOLOFT_TEST_CONNECTOR_LOG,
          process.env.KOLOFT_TEST_CONNECTOR_HEALTH_FILE,
          process.env.KOLOFT_TEST_CONNECTOR_FEED_FILE
        )
      ]
    : []
  for (const def of [...connectorsOf(startedPlugins), ...testConnectors]) {
    connectorRegistry.register(def)
    commands.register({ [def.verb]: connectorRouter.createVerb(def.id) })
  }
  connectorInbox = new ConnectorInboxBridge({
    inbox: inboxService,
    registry: connectorRegistry,
    accounts: connectorAccounts,
    secrets: connectorSecrets,
    plugins: runtimePlugins,
    onChanged: (snapshot) => sendToRenderer(CH.connectors.update, snapshot),
    onAccountsChanged: () => {
      inboxLine?.followSettings()
      butlerHearsSoon()
    },
    onReconnected: () => inboxLine?.lookNow()
  })
  connectorChecks = new ConnectorAccountChecks({
    registry: connectorRegistry,
    accounts: connectorAccounts,
    secrets: connectorSecrets,
    firstCheckAfterMs: nonNegativeTestMs(
      'KOLOFT_CONNECTOR_FIRST_CHECK_MS',
      CONNECTOR_FIRST_CHECK_AFTER_MS
    ),
    sameAccountGapMs: nonNegativeTestMs(
      'KOLOFT_CONNECTOR_CHECK_GAP_MS',
      CONNECTOR_SAME_ACCOUNT_CHECK_GAP_MS
    ),
    ...connectorInbox.checkCallbacks()
  })
  connectorChecks.start()
  const lineLock = path.join(userData, 'inbox-feeds.lock')
  inboxLine = new InboxLine({
    inbox: inboxService,
    scorer: lineScorer(assist),
    sessions: sessionsOnThings,
    settings: () => loadSettings().inbox,
    file: path.join(userData, 'inbox-line.json'),
    // ADR-0004
    takeLock: () => takeLock(lineLock, pidAlive),
    releaseLock: () => releaseLock(lineLock),
    sidebar: () =>
      projectRows().map(({ workspace }) => ({
        path: workspace.path,
        name: workspacePlace(workspace)
      })),
    folderOnBranch: async (folder, branches) => {
      const isAWorkspace = !!workspaceMgr?.pinnedPathList().includes(folder)
      const worktrees = isAWorkspace
        ? await sessionDeps.worktrees(folder)
        : ((await askWhereItIs(folder, worktreesOf)) ?? [])
      return folderOnOneOf(branches, folder, worktrees, (its) =>
        askWhereItIs(its, checkedOutBranchOf)
      )
    },
    tickMs: cronTestMs('KOLOFT_INBOX_LINE_TICK_MS', LINE_TICK_MS),
    firstLookAfterMs: cronTestMs('KOLOFT_INBOX_LINE_FIRST_LOOK_MS', LINE_FIRST_LOOK_AFTER_MS),
    minuteMs: cronTestMs('KOLOFT_INBOX_LINE_MINUTE_MS', 60_000)
  })
  const lineConnectors = connectorInbox
  const lineChecks = connectorChecks
  const connectorLine: ConnectorLineDeps = {
    accounts: connectorAccounts,
    secrets: connectorSecrets,
    isPluginOn: (id) => pluginStateOf(id).on,
    isRemoving: (accountId) => lineConnectors.isRemoving(accountId),
    checkOne: (accountId, opts) => lineChecks.checkOne(accountId, opts),
    assignAccount: (workspace, connectorId, accountId) =>
      lineConnectors.assignAccount(workspace, connectorId, accountId, true)
  }
  for (const def of connectorRegistry.list()) {
    const source = connectorLineSource(def, connectorLine)
    if (source) inboxLine.register(source)
  }
  for (const source of inboxSourcesOf(startedPlugins)) inboxLine.register(source)
  inboxLine.start()
  const pickBackendForSetup = async (): Promise<PickSetupBackendResult> => {
    const methods = loadSettings().sessionMethods
    return pickSetupBackend({
      backends: SESSION_BACKENDS,
      installed: await installedBackends(),
      turnedOff: turnedOffNow,
      noUsableAccount: (b) => sessionBackends.noUsableAccount(b),
      notInstalledLine: (b) => `${BACKEND_LABEL[b]} is not installed on this Mac.`,
      pick: (usable) => effectiveBackend(methods, usable)
    })
  }
  const setupInbox = connectorInbox
  connectorSetupHost = new ConnectorSetupHost({
    registry: connectorRegistry,
    accounts: connectorAccounts,
    secrets: connectorSecrets,
    reconnectAccount: (accountId, patch) => setupInbox.reconnectAccount(accountId, patch),
    onAccountsChanged: () => {
      setupInbox.notifyChanged()
      butlerHearsSoon()
    },
    onSetupSessionsChanged: (sessions) => sendToRenderer(CH.connectors.setupSessions, sessions),
    onPasteAsksChanged: (asks) => sendToRenderer(CH.connectors.pasteAsks, asks),
    owner: ownerWaits,
    pickBackend: pickBackendForSetup,
    mayStart: (backend) => mayStartByHand(backend),
    showTab: (tabId) => pushToSessions.activateTab(tabId),
    allocateTabId: () => ptyMgr.nextId(),
    launchSetupTab: async ({ tabId: reservedTabId, backend, title, firstPrompt }) => {
      const cwd = connectorSetupFolder()
      fs.mkdirSync(cwd, { recursive: true })
      const tabId = await launchQuietTab(
        {
          tabId: reservedTabId,
          kind: backend,
          cwd,
          name: title,
          ownerText: '',
          quietTurnEnds: true,
          trustFolder: true,
          permission: ownersPermission(),
          firstPrompt
        },
        title
      )
      if (tabId) pushToSessions.activateTab(tabId)
      return tabId
    },
    pages: guestPagesOf,
    relayAttached: (tabId) => relayAttached(tabId),
    openWorkbenchUrl: (tabId, url) => {
      if (!openInWorkbench(tabId, routeFor(url, 'agent'), 'user')) {
        throw new Error('Could not open the authorization page in the Workbench.')
      }
    },
    openExternalUrl: (url) => openUrlExternally(url),
    pasteWaitMs: () => cronTestMs('KOLOFT_CONNECTOR_PASTE_ASK_MS', CONNECTOR_PASTE_ASK_WAIT_MS),
    oauthTimeoutMs: () => cronTestMs('KOLOFT_CONNECTOR_OAUTH_TIMEOUT_MS', 0) || undefined
  })
  commands.register({ [CONNECTOR_SETUP_VERB]: connectorSetupHost.createVerb() })
  const link = buildDiscordLink({
    lockFile: path.join(userData, 'discord.lock'),
    pidAlive,
    owner: () => bindingNow.owner(),
    foundAppOwner: (owner) => bindingNow.setOwner(owner),
    openButler: () => void butler?.open(),
    postFailed: (channelId, error) => {
      const channel = bindingNow.channel()
      const name = channel?.channelId === channelId ? channel.name : channelId
      sendToRenderer(CH.toast.show, `Koloft could not post to #${name} in Discord: ${error}`)
    }
  })
  const butlerNow = butler
  const roomsNow = buildRooms({
    link,
    owner: () => bindingNow.owner(),
    lobby: () => bindingNow.channel(),
    rooms: () => bindingNow.rooms(),
    save: (list) => bindingNow.saveRooms(list)
  })
  buildOldThreads({
    link,
    owner: () => bindingNow.owner(),
    butlerName: butlerNameNow,
    channel: () => bindingNow.channel(),
    archived: () => bindingNow.oldThreadsArchived(),
    markArchived: () => bindingNow.markOldThreadsArchived(),
    isRoom: (threadId) => !!roomsNow.ofThread(threadId),
    now: Date.now
  })
  buildButlerTyping({
    link,
    channelOf: (tabId) =>
      discordRelay()?.reaches(tabId) && !discordRelay()?.quietTurn(tabId)
        ? bindingNow.channelOfTab(tabId)
        : undefined,
    status: (tabId) => runtime.statusOf(tabId),
    alive: (tabId) => !!ptyMgr.get(tabId)?.alive
  })
  const buttons = buildAskButtons({
    owner: () => bindingNow.owner(),
    openAskId: (tabId) => sessionAsks?.askNow(tabId)?.id,
    answer: (tabId, reply, askId) => answerSession(tabId, reply, { askId }),
    respond: (i, body) => link.respond(i, body),
    followUp: (i, privateText) => link.followUp(i, privateText),
    edit: (placed, card) => link.editCard(placed.channelId, placed.messageId, card)
  })
  asks.listen({
    asksChanged: (tabId) => {
      ptyMgr.wakeReady(tabId)
      void buttons.check(tabId)
      showAskOnItsRow(tabId)
    },
    answered: (tabId, reply) => buttons.answered(tabId, reply)
  })
  const cards = buildSecretCards({
    asks: secrets,
    owner: () => bindingNow.owner(),
    place: async (tabId, card, files) => {
      const channelId = roomOfTab(tabId) ?? bindingNow.channel()?.channelId
      if (!channelId) return undefined
      const [name] = await Promise.all([
        secretAskerName(tabId),
        files?.length ? link.upload(channelId, files, '') : undefined
      ])
      const messageId = (await link.card(channelId, card(name))).at(-1)
      return messageId ? { channelId, messageId, name } : undefined
    },
    edit: (placed, card) => link.editCard(placed.channelId, placed.messageId, card),
    respond: (i, body) => link.respond(i, body)
  })
  secrets.listen(cards)
  secretAsks = secrets
  const placeTabAskCard = async (
    tabId: string,
    card: Parameters<Parameters<typeof buildWriteCards>[0]['place']>[1],
    file?: Parameters<Parameters<typeof buildWriteCards>[0]['place']>[2]
  ) => {
    const channelId = roomOfTab(tabId) ?? bindingNow.channel()?.channelId
    if (!channelId) return undefined
    const name =
      butlerSide(tabId) || roomOfTab(tabId)
        ? (discordRelay()?.askerName(tabId) ?? butlerNameNow())
        : await secretAskerName(tabId)
    const fileSent =
      !!file &&
      (await link.upload(channelId, [file], '').then(
        () => true,
        () => false
      ))
    const messageId = (await link.card(channelId, card(name, fileSent))).at(-1)
    return messageId ? { channelId, messageId, name } : undefined
  }
  const instructionCardsNow = buildInstructionCards({
    asks: instructions,
    owner: () => bindingNow.owner(),
    place: placeTabAskCard,
    edit: (placed, card) => link.editCard(placed.channelId, placed.messageId, card),
    respond: (i, body) => link.respond(i, body)
  })
  instructions.listen(instructionCardsNow)
  const writeCardsNow = buildWriteCards({
    asks: writeAsksNow,
    owner: () => bindingNow.owner(),
    place: placeTabAskCard,
    edit: (placed, card) => link.editCard(placed.channelId, placed.messageId, card),
    respond: (i, body) => link.respond(i, body)
  })
  writeAsksNow.listen(writeCardsNow)
  buildInteractions({
    owner: () => bindingNow.owner(),
    submit: (i) => cards.submit(i),
    respond: (i, body) => link.respond(i, body)
  })
  const attachmentsDir = path.join(userData, 'discord-attachments')
  const handOverNow = messaging.handOver(tabState, asks)
  handOver = handOverNow
  buildDiscordRelay({
    ...tabState,
    asks,
    handOver: handOverNow,
    turnOver: (tabId) => runtime.turnOver(tabId),
    ownerTookOver: (tabId) => sessionCommand.ownerTookOver(tabId),
    ownerSpoke: (tabId) => void attention.askedAgain(tabId),
    replyNotTaken: (tabId) =>
      attention.turnNotTakenElsewhereAfterAll(tabId, attentionSubjectOf(tabId)),
    link,
    download: async (url) => {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`Discord answered ${res.status} to an attachment download.`)
      return Buffer.from(await res.arrayBuffer())
    },
    owner: () => bindingNow.owner(),
    ownerAway,
    butlerName: butlerNameNow,
    replyChannelOf: phoneChannelOf,
    askChannelOf: askChannelOfTab,
    inRoom: (tabId) => !!roomOfTab(tabId),
    helperTitle: (tabId) =>
      butlerNow.isButlerTab(tabId) ? undefined : (sessionOfTab(tabId)?.title ?? 'helper'),
    withButtons: (tabId, askId, view, card) => buttons.attach(tabId, askId, view, card),
    askPlaced: (card, at) => buttons.placed(card, at),
    attachmentsDir
  })
  asks.watchAsks()
  const awayRoomsNow = buildAwayRooms({
    away: ownerAway,
    lastHandsAt: () => presence.lastHandsAt(),
    marks: () => attention.list(),
    asksInItsOwnDialog: (tabId) => runtime.statusOf(tabId) === 'approval',
    askCardOnDiscord: (tabId) => {
      if (runtime.statusOf(tabId) === 'approval') return undefined
      const states = [
        asksForASecret(tabId) ? cards.onDiscord(tabId) : undefined,
        writeAsksNow.asking(tabId) ? writeCardsNow.onDiscord(tabId) : undefined,
        instructionAsks?.asking(tabId) ? instructionCardsNow.onDiscord(tabId) : undefined
      ]
      if (states.includes('posted')) return 'posted'
      if (states.includes('posting')) return 'posting'
      return undefined
    },
    nameOf: (mark) => sessionOfTab(mark.tabId)?.title ?? mark.title ?? 'A session',
    now: Date.now,
    lookedAgainAfterMs: (unlessATestSaysSo) => cronTestMs('KOLOFT_AWAY_LOOK_MS', unlessATestSaysSo)
  })
  setInterval(() => awayRoomsNow.marked(), AWAY_CHECKED_EVERY_MS).unref()
  setInterval(
    () => nudge.check(),
    nudgeDeps.quietMs / QUIET_CHECKED_THIS_MANY_TIMES_BEFORE_A_NUDGE
  ).unref()
  setInterval(() => onlyWaiting.check(), ONLY_WAITING_CHECKED_EVERY_MS).unref()
  const pruneAttachments = (): void => pruneStale(attachmentsDir, ATTACHMENTS_KEPT_MS, true)
  pruneAttachments()
  setInterval(pruneAttachments, ATTACHMENTS_PRUNED_EVERY_MS).unref()
  void startDiscord()
  remoteSync = new RemoteSync({
    run: (host, cmd) =>
      loginEnvReady().then(() =>
        runSsh(host, cmd, {
          controlDir: remoteControlDir,
          timeoutMs: A_SLOW_MACHINE_ANSWERS_A_HEARTBEAT_WITHIN_MS,
          connectTimeoutS: A_HEARTBEAT_STUCK_CONNECTING_IS_TRIED_AGAIN_AFTER_S
        })
      ),
    rsync: (host, r, l, extra, timeoutMs) =>
      loginEnvReady().then(() =>
        rsyncPull(host, r, l, extra, { controlDir: remoteControlDir, timeoutMs })
      ),
    listen: (host, cmd, onLine, onEnd) =>
      listenOverSsh(host, cmd, { controlDir: remoteControlDir }, onLine, onEnd),
    targets: () => {
      const agentTabsOn = new Set(sessionBackends.machinesWithTabs())
      const live = new Set(agentTabsOn)
      const shellTabsOn = new Map<string, string[]>()
      for (const h of ptyMgr.list()) {
        if (!h.alive) continue
        if (h.utilMachine) {
          live.add(h.utilMachine)
          shellTabsOn.set(h.utilMachine, [...(shellTabsOn.get(h.utilMachine) ?? []), h.id])
        }
      }
      const busy = new Set(
        allSessions().flatMap((s) => {
          const host = s.alive && machineOfTab(s.tabId)
          return host && (s.status === 'working' || s.status === 'approval' || s.unseen)
            ? [host]
            : []
        })
      )
      return (workspaceMgr?.remoteTargets() ?? []).map((t) => ({
        host: t.host,
        ...syncMirrorsOf(t.host, userData, sessionBackends),
        paths: t.paths,
        hasTabs: live.has(t.host),
        agentTabs: agentTabsOn.has(t.host),
        busy: busy.has(t.host),
        shellTabs: shellTabsOn.get(t.host)
      }))
    },
    heartbeatPieces: () => agentsMain.heartbeatPieces(),
    onChange: (host) => {
      agentsMain.machineChanged(host)
      workspaceMgr?.onRemoteChanged()
    },
    onLeft: (host, ids) => sessionBackends.noticeRemoteExits(host, ids),
    onHooksPulled: (host) => sessionBackends.mirrorPulled(host),
    onBellSaid: (host, line) => machineRequests.bellSaid(host, line),
    onBellSilent: (host) => machineRequests.bellSilent(host),
    onShells: (host, shells) => {
      for (const s of shells) ptyMgr.shellOnMachineSaid(host, s.tabId, s.name, s.cwd)
    },
    onHeartbeat: (host, saidByAgent, at) => agentsMain.heartbeatAnswered(host, saidByAgent, at),
    onConnected: (host) => {
      void freshness?.machineUp(host)
      sessionsOnThings?.machineIsBack(host)
      void hosts.machine(host).runScript(REMOVE_THE_OWNER_ASLEEP_SWITCH_AN_OLDER_KOLOFT_LEFT, [])
    },
    onConnectedRound: (host) => {
      reopenWhatWaitedFor(host)
      void pageForwards.checkMaster(host)
      void browserTunnels.sync(
        host,
        ptyTabIds()
          .filter((id) => machineOfTab(id) === host)
          .map((tabId) => ({ tabId, endpoint: relayEndpointOnMachine(tabId) }))
      )
    }
  })
  ptyMgr.on('typed', (tabId: string) => {
    const host = machineOfTab(tabId) ?? ptyMgr.get(tabId)?.utilMachine
    if (host) remoteSync?.typedInto(host)
  })
  freshness = new GitFreshnessEngine({
    workspaces: pinnedPathsChecked,
    autoFetch: () => loadSettings().gitAutoFetch,
    autoPull: () => loadSettings().gitAutoPull,
    busy: (wsPath) =>
      !everySessionThatRanOnIsBack ||
      busyInCheckout(allSessions(), wsPath) > 0 ||
      inBackgroundWithNoTab().some((c) => c.treeRoot === wsPath && c.status !== 'waiting'),
    toast: (text) => sendToRenderer(CH.toast.show, text),
    onChange: () => workspaceMgr?.restampLive(),
    onDefaultMoved: (move) => void sessionSync.defaultMoved(move, syncSessionsOf(allSessions())),
    runner: (wsPath) => {
      const key = parseRemoteKey(wsPath)
      return key && !remoteSync?.connected(key.host) ? null : hosts.of(wsPath).freshness
    },
    fetchFailed: (wsPath, stderr) => gitAccounts?.fetchFailed(wsPath, stderr)
  })
  workspaceMgr.start()
  freshness.start()
  startedPlugins.github.followSwitch()
  ensureControlDir(remoteControlDir)
  remoteSync.start()

  cronRunner = buildCronRunner({
    now: () => Date.now(),
    bootTime: BOOT_TIME,
    userData,
    pinnedPaths: () => workspaceMgr?.pinnedPathList() ?? [],
    isPinned: (p) => workspaceMgr?.isPinned(p) ?? false,
    dirExists: (p) => hosts.of(p).dirExistsOrThrow(p),
    gitDirExists: (root) => hosts.of(root).dirExistsOrThrow(`${root}/.git`),
    worktreeNameTaken: async (root, name) =>
      (await sessionBackends.worktreeNamesTakenIn(root))(name),
    listRunFolders,
    runLeftovers,
    tidyRun,
    foldersInUse,
    quitting: () => quitCommitted,
    turnedOff: (backend) =>
      turnedOffNow(backend) ?? (startupErrors[backend] ? notLoadedLine(backend) : null),
    noUsableAccount: (backend) => sessionBackends.noUsableAccount(backend),
    trusted: (wsPath, backend) => sessionBackends.trustsFolder(backend, wsPath),
    ready: () =>
      everySessionThatRanOnIsBack && rendererReady && BrowserWindow.getAllWindows().length > 0,
    launch: launchCronRun,
    screenSinceItsLaunch: (tabId) => ptyMgr.screenSinceItsLaunch(tabId),
    killTab: (tabId) => void killTabPty(tabId),
    stillWorking: async (tabId) =>
      sessionCommand.aMessageIsOnItsWay(tabId) || runtime.stillWorking(tabId),
    parkedWork: (tabId) => {
      if (projectSettingsAsks.asksOn(tabId).length) return [THE_OWNERS_ANSWER_ON_ITS_SETTINGS]
      const parked = runtime.parkedWork(tabId)
      if (!parked.length) return []
      const sessionId = sessionOfTab(tabId)?.sessionId
      if (!sessionId || leftBehind(sessionId)) return []
      return parked.map(waitedOnItemName)
    },
    whatIsLeft: whatClosingTheRunWouldLose,
    sessionsItStartedOpen: sessionsTheRunStartedStillOpen,
    closeForGood: closeTheRunFully,
    tellToCarryOn: async (tabId) => {
      await tabReady(tabId, RESUMED_TAB_READY_MS, false)
      if (attachedToAnAgentThatKeptRunning(tabId)) return 'outlived'
      if (ranOnWhileKoloftWasGone.has(tabId)) return 'ran-on'
      if (tabIdsOf(tabId).some((id) => stoppedAtRest.has(id))) return 'ran-on'
      return (await sessionCommand.tellFromKoloft(tabId, A_RESTART_CUT_THE_RUN_OFF))
        ? 'told'
        : 'undelivered'
    },
    tellItDidNothing: (tabId) => sessionCommand.tellFromKoloft(tabId, ITS_FIRST_TURN_USED_NO_TOOL),
    turnUnderWay: (tabId) => {
      const status = runtime.statusOf(tabId)
      return status === 'working' || status === 'approval'
    },
    failedTurn: (tabId) => runtime.failedTurn(tabId),
    toast: (text) => sendToRenderer(CH.toast.show, text),
    notice: showLaunchNotice,
    notify: notifyPlain,
    inbox: inboxService,
    killed: (tabId) => sendToRenderer(CH.tab.killedByMain, tabId),
    endpointAccountWithModelOf: (tabId) =>
      endpointAccountThatSetsAModel(
        sessionBackends.ownerOfTab(tabId)?.accountItPicked(tabId),
        listAccounts()
      ),
    bindDeadlineMs: bindDeadlineMs(A_RUN_THAT_CHECKS_OUT_A_HUGE_REPO_STARTS_WITHIN_MS),
    closeRecheckMs: cronTestMs('KOLOFT_CRON_CLOSE_RECHECK_MS', CRON_CLOSE_RECHECK_MS),
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout
  })

  registerIpc()
  setupAppMenu(
    (action, from) => {
      if (action === 'toggle-keep-awake') {
        commitSettings({ keepAwake: !loadSettings().keepAwake })
        return
      }
      if (
        pageRouting.keptBySignInWindow(
          from,
          action === 'close-tab' || action === 'close-session' ? 'closes-it' : 'acts-on-the-app'
        )
      )
        return
      if (hiddenByClose) return
      sendToRenderer(MENU_SHORTCUT_CHANNEL[action])
    },
    (cmd, from) => {
      if (
        pageRouting.keptBySignInWindow(
          from,
          cmd === 'browser-close-tab' ? 'closes-it' : 'acts-on-its-page'
        )
      )
        return
      if (hiddenByClose) return
      sendToRenderer(CH.shortcut.browser, cmd)
    },
    loadSettings().keepAwake
  )
  followKeepAwake(loadSettings().keepAwake)

  pageTools.watchKeys()

  // PLATFORM§20
  powerMonitor.on('resume', requestWebglRepair)
  powerMonitor.on('unlock-screen', requestWebglRepair)
  powerMonitor.on('lock-screen', () => {
    presence.screenLocked()
    awayRooms()?.marked()
    discordRelay()?.checkHeld()
    instructionCards()?.checkHeld()
    writeCards()?.checkHeld()
  })
  powerMonitor.on('resume', () => void freshness?.sweep({ host: null }))
  // PLATFORM§96
  powerMonitor.on('shutdown', () => {
    macBeganToShutDownAt = Date.now()
  })
  // PLATFORM§3
  powerMonitor.on('resume', () => cronRunner?.onResume())
  powerMonitor.on('resume', () => inboxLine?.lookNow())
  screen.on('display-added', requestWebglRepair)
  screen.on('display-removed', requestWebglRepair)
  screen.on('display-metrics-changed', requestWebglRepair)

  markKeyAccountsSavedOnDisk()
  shareNoNoteFromNowOn(notesBaseDir(), workspaceMgr?.pinnedPathList() ?? [])
  bringRowsFromAnOldHome()
  createWindow()
  takeErrorsNobodyCaught()
  startUpdateNotifier((offer) => sendToRenderer(CH.update.offer, offer))
  void testedVersions.read()
  setInterval(
    () => void testedVersions.read(),
    cronTestMs('KOLOFT_AGENT_VERSIONS_EVERY_MS', LIST_IS_READ_EVERY_MS)
  )

  probeOnceTheRendererIsUp = launchUsageProbe(listAccounts())

  app.on('activate', () => {
    if (mainWindow && !mainWindow.isDestroyed()) showMainWindow(mainWindow)
    else createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

let quitFallback: ReturnType<typeof setTimeout> | null = null
function clearQuitFallback(): void {
  if (quitFallback) clearTimeout(quitFallback)
  quitFallback = null
}

const A_SHUTDOWN_NOT_DONE_BY_THEN_WAS_CALLED_OFF_MS = 120_000
let macBeganToShutDownAt = -Infinity
const macIsShuttingDown = (): boolean =>
  Date.now() - macBeganToShutDownAt < A_SHUTDOWN_NOT_DONE_BY_THEN_WAS_CALLED_OFF_MS

function quitQuestionNow(): QuitQuestion | undefined {
  if (macIsShuttingDown() || quitsForAnUpdate()) return undefined
  const kept = terminalHost.keepsTerminals
  const tabs = allSessions().filter(
    (s) => s.alive && !sleepers.has(s.tabId) && !connectorSetupHost?.isSetupTab(s.tabId)
  )
  const shells = kept ? ptyMgr.list().filter((h) => h.util && h.alive && h.outlivesKoloft) : []
  return quitQuestion(
    tabs.flatMap((s) => {
      const where = {
        agent: BACKEND_LABEL[s.backendId],
        onAMachine: !!s.remote,
        outlivesKoloft: (kept && !!ptyMgr.get(s.tabId)?.outlivesKoloft) || !!s.runsOnWithoutKoloft
      }
      return [
        { ...where, title: s.title, status: s.status, background: s.background },
        ...(s.unseen ?? []).map(({ title, status }) => ({ ...where, title, status }))
      ]
    }),
    commandsRunIn(shells.flatMap((h) => h.proc.pid ?? [])),
    (!everySessionThatRanOnIsBack && terminalHost.anotherIsLeft) ||
      sessionBackends.someLeftRunningWithNoTab()
  )
}

function askQuit(): boolean {
  const question = quitQuestionNow()
  if (!sendToRenderer(CH.app.quitRequested, question)) return false
  clearQuitFallback()
  quitFallback = setTimeout(() => {
    quitFallback = null
    approveAndRun(() => app.quit(), question ? true : undefined)
  }, QUIT_ANSWER_GRACE_MS)
  return true
}
setQuitAsk(askQuit)

app.on('before-quit', (e) => {
  const decision = quitDecision(Date.now())
  if (decision === 'wait') {
    e.preventDefault()
    return
  }
  if (decision === 'ask' && askQuit()) {
    e.preventDefault()
    return
  }
  if (decision !== 'allow') approveQuit(quitsForAnUpdate() || quitQuestionNow() ? true : undefined)
  clearQuitFallback()
  if (!quitCommitted) {
    terminalsRunOn =
      sessionsRunOnAfterThisQuit() && !macIsShuttingDown() && terminalHost.keepsTerminals
    whatIsNotBackYetStopsToo = ownerChoseToStopAll() || macIsShuttingDown()
    rememberOpenTabs()
    browserTunnels.cancelOnQuit()
    pageForwards.cancelOnQuit()
  }
  quitCommitted = true
  guard?.liftAllBeforeQuitting()
  const waitsForAnAgent = sessionBackends.holdsQuitUntilAgentsEnded(
    () => app.quit(),
    (backend, error) =>
      console.error(`[koloft] ${BACKEND_LABEL[backend]} did not stop cleanly:`, error),
    {
      terminalsKeptHere: !terminalsRunOn,
      serversKeptOnMachines: !(sessionsRunOnAfterThisQuit() && !macIsShuttingDown()),
      whatIsNotBackYet: whatIsNotBackYetStopsToo
    }
  )
  if (waitsForAnAgent) {
    e.preventDefault()
    return
  }
  worktreeExits.koloftQuits()
  endOneShots()
  for (const agent of startedAgents) agent.quitting()
  removeRemoteTabFilesNoLiveTabNeeds()
  stopScheduledTasks()
  stopDiscordLink()
  discordBinding()?.flush()
  workspaceMgr?.dispose()
  flushLayout()
  flushSettings()
  openTabsFile?.flushSync()
  sessionAccounts?.flushSync()
  sessionOwnPicks?.flushSync()
  sessionsOnThings?.flushSync()
  savedHomeUsage.flushSync()
  inboxRepositoriesOnDisk.flushSync()
  sessionBackends.flushSync()
  flushAttention()
  flushPendingNudges()
  inboxLine?.stop()
  flushInbox()
  freshness?.stop()
  remoteSync?.stop()
  gitAccounts?.stop()
  connectorChecks?.stop()
  connectorSetupHost?.dispose()
  closeAllDirWatchers()
  resetQuitGuard()
})

// ADR-0062
app.on('quit', () => {
  landWhatIsOnItsWayNow()
  if (terminalsRunOn) terminalHost.leaveRunning()
  else terminalHost.endAllAndWait({ andThoseNotBackYet: whatIsNotBackYetStopsToo })
})

function setupLine(playwrightBin?: string): string | undefined {
  if (!ptyMgr.shimDir) return undefined
  const dirs = playwrightBin ? `${ptyMgr.shimDir}:${playwrightBin}` : ptyMgr.shimDir
  return `${putFirstOnPath(dirs)}; clear`
}

const putFirstOnPath = (dirs: string): string => `export PATH="${dirs}:$PATH"; hash -r 2>/dev/null`

const processedOpenIds = new Set<string>()

function watchOpenRequests(openDir: string): fs.FSWatcher | null {
  const handle = (obj: unknown, full: string): void => handleOpenRequest(obj as OpenDrop, full)
  return watchAndSweepJsonDrops(
    openDir,
    () => handle,
    undefined,
    () => true
  )
}

function setupSecretLanding(): void {
  webPages.onEveryWebPage((contents) => {
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame) secretAsks?.navigationStarted(contents.id, details.url)
    })
    contents.on('did-navigate', (_e, url) => secretAsks?.navigated(contents.id, url))
  })
}

function setupGuestForwardsEnd(): void {
  webPages.onEveryWebPage((contents) => {
    const id = contents.id
    contents.once('destroyed', () => {
      webPages.pageGone(id)
      pageForwards.pageGone(id)
    })
  })
}

function setupPermissionCleanup(): void {
  webPages.onEveryWebPage((contents) => sitePermissions.pageOpened(contents))
}

const boundSessions = new Map<string, string>()
const screenAsks = new Map<string, (a: ScreenAnswer) => void>()
const unexpectedExits = new Map<string, { heading: string; screenListsWhatWasTyped: boolean }>()
let agentExitLog: ((line: string) => void) | undefined
let windowOpenedAt = 0

function unexpectedExitHeading(h: PtyHandle, e: TerminalExit): string {
  const how = e.signal ? `was killed by signal ${e.signal}` : `exited with code ${e.exitCode}`
  const where = h.remoteHost ? `${h.remoteHost}:${h.cwd}` : h.cwd
  const after = Math.round((Date.now() - h.startedAt) / 1000)
  return `${h.kind} tab ${h.id} ${how} in ${where}, ${after}s after it started; its last screen:`
}

const A_PRESSED_KEY_QUITS_AN_AGENT_WITHIN_MS = 5000

// AGY§1
function killedYetExitedAsIfQuit(e: { id: string; endedOutOfSight: boolean }): boolean {
  const agent = backendIdOf(ptyMgr.get(e.id)?.kind)
  return (
    !!agent &&
    agentManifest(agent).flags.exitsAsIfThePersonQuitWhenKilled &&
    !e.endedOutOfSight &&
    !ptyMgr.keysPressedSince(e.id, Date.now() - A_PRESSED_KEY_QUITS_AN_AGENT_WITHIN_MS)
  )
}

function logUnexpectedExit(screen: UnexpectedExitScreen): void {
  const exited = unexpectedExits.get(screen.id)
  if (!exited) return
  unexpectedExits.delete(screen.id)
  agentExitLog ??= signalLog(path.join(app.getPath('userData'), 'agent-exits.log'))
  const lines = exited.screenListsWhatWasTyped
    ? ['(not kept: it listed what was typed)']
    : screen.lines
  agentExitLog([exited.heading, ...lines.map((l) => `  | ${l}`)].join('\n'))
}
const SCREEN_ANSWER_BUDGET_MS = 3000

async function screenLines(tabId: string): Promise<string[] | undefined> {
  const screen = await screenOf(tabId)
  return 'lines' in screen ? screen.lines : undefined
}

async function screenAnswer(tabId: string): Promise<ScreenAnswer | null> {
  if (!mainWindow || mainWindow.isDestroyed()) return null
  const requestId = crypto.randomUUID()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      screenAsks.delete(requestId)
      resolve(null)
    }, SCREEN_ANSWER_BUDGET_MS)
    screenAsks.set(requestId, (a) => {
      clearTimeout(timer)
      resolve(a)
    })
    const request: ScreenRequest = { requestId, tabId }
    ptyMgr.showWhatIsHeldBack(tabId)
    terminalOutput.flush(tabId)
    sendToRenderer(CH.terminal.screen, request)
  })
}

async function screenOf(tabId: string): Promise<SessionScreen> {
  const handle = ptyMgr.get(tabId)
  if (!handle) return { error: 'it is not open, so it has no screen.' }
  if (!mainWindow || mainWindow.isDestroyed())
    return {
      error: 'the Koloft window is closed, so its screen cannot be read until it opens again.'
    }
  const answer = await screenAnswer(tabId)
  if (!answer?.lines) return { error: 'the Koloft window did not show its screen.' }
  const notes: string[] = []
  if (windowOpenedAt > handle.startedAt)
    notes.push(
      'The Koloft window was opened again after this session started, so the screen holds only what came after that.'
    )
  if (!answer.sizedToPane)
    notes.push(
      'This tab has not been on screen since Koloft started, so its lines may wrap at a different width.'
    )
  return { lines: answer.lines, notes }
}

function ptyTabIds(): string[] {
  return ptyMgr
    .list()
    .filter((p) => !p.util)
    .map((p) => p.id)
}

const browserControlOps: PluginStartDeps['browser-control']['cdpOps'] = {
  anotherLiveKoloftOwns: (tabId) => anotherLiveInstanceOwns(tabId, pidAlive),
  relayListensOn: (port) => terminalHost.browserControlOn(port),
  addressThatOutlivesKoloft: (tabId) => {
    const port = ptyMgr.get(tabId)?.proc.browserControlPort() ?? terminalHost.browserControlPort
    return { port, path: browserControlPathOf(tabId) }
  },
  sessionForTab: (tabId) => sessionOfTab(tabId)?.sessionId ?? null,
  cameThroughAForward: (guestId, url) => {
    const port = loopbackPortOf(url)
    return (
      port !== null &&
      webPages.pagesThatReachEachOther(guestId).some((page) => pageForwards.carries(page, port))
    )
  },
  addressItWasOpenedFrom: (guestId) => webPages.addressItWasOpenedFrom(guestId),
  pagesThatReachEachOther: (guestId) => webPages.pagesThatReachEachOther(guestId)
}

function drivenFromAnotherMachine(pageId: number): boolean {
  const page = webContents.fromId(pageId)
  return guestDrivenFromAnotherMachine(page ? webPages.tabPageBehind(page).id : pageId)
}

const workbenchPages: PluginStartDeps['workbench']['pages'] = {
  activeTab: () => uiActiveTabId,
  machineOfTab,
  popupSharesForwards: (popupId, openerId) => pageForwards.shareWithPopup(popupId, openerId),
  openExternally: openUrlExternally,
  allowFullscreen: allowPageFullscreenWithoutTheWindow,
  driverOf: (guestId) => sessionDrivingGuest(guestId),
  drivenFromAnotherMachine,
  windowOnScreen,
  openAsDrivingAgentsTab: (guestId, url) => cdpOps.openAsDrivingAgentsTab(guestId, url),
  openPopupForItsDriver: (guestId, url, popup) => cdpOps.openPopupForItsDriver(guestId, url, popup),
  handsOn: handsOnKoloft,
  mainWindow: () => mainWindow,
  showMainWindow,
  showSignInWindows: !BACKGROUND_TEST,
  savePickOn: (machine, name, png) => hosts.machine(machine).savePick(name, png),
  savePickOnThisMac,
  underTest: BACKGROUND_TEST,
  heldElsewhere: () => secretAsks?.pagesHeld() ?? [],
  ownerDriven: (tabId) => relayAttached(tabId)
}

// PLATFORM§8
function allowPageFullscreenWithoutTheWindow(callback: (granted: boolean) => void): void {
  const win = mainWindow
  win?.setFullScreenable(false)
  callback(true)
  setImmediate(() => {
    if (win && !win.isDestroyed()) win.setFullScreenable(true)
  })
}

// ADR-0045
const MACHINE_PAGE_HEADERS = {
  'content-security-policy':
    'sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock allow-presentation'
}

const previewProblems = new PreviewProblems()

async function bytesOfAFileHere(file: string): Promise<Buffer> {
  const machine = parseRemoteKey(file)?.host
  if (machine && !workspaceMgr?.remoteTargets().some((t) => t.host === machine))
    throw new Error('KOLOFT_NO_WORKSPACE_ON_MACHINE')
  return hosts.of(file).readBytes(file)
}

function bodyOf(data: Buffer): Uint8Array<ArrayBuffer> {
  return new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength)
}

async function machinePageResponse(request: Request): Promise<Response> {
  const page = machinePageOf(request.url)
  const body =
    page && (await bytesOfAFileHere(formatRemoteKey(page.host, page.path)).catch(() => null))
  if (!page || !body)
    return new Response(fileNotFoundHtml(page?.path ?? request.url), {
      status: 404,
      headers: { ...HTML_HEADERS, ...MACHINE_PAGE_HEADERS }
    })
  return new Response(bodyOf(body), {
    headers: { 'content-type': mimeOf(page.path), ...MACHINE_PAGE_HEADERS }
  })
}

const FRAME_LOADS = new Set(['mainFrame', 'subFrame'])

// ADR-0045
function machinePageRequestRefused(details: Electron.OnBeforeRequestListenerDetails): boolean {
  if (!machinePageOf(details.url) || FRAME_LOADS.has(details.resourceType)) return false
  return !machinePageOf(details.frame?.url ?? '')
}

function fenceRequest(
  details: Electron.OnBeforeRequestListenerDetails,
  callback: (response: Electron.CallbackResponse) => void
): void {
  const guest = details.webContentsId
  const fenced =
    guest !== undefined
      ? drivenFromAnotherMachine(guest)
      : details.initiatorOrigin !== undefined &&
        originDrivenFromAnotherMachine(details.initiatorOrigin)
  if (!fenced) return callback({})
  if (FRAME_LOADS.has(details.resourceType)) notePageOpenedForAMachine(details.url)
  if (details.url.startsWith('file:') || machinePageOf(details.url))
    return callback({ cancel: true })
  void reachesThisMacsServer(details.url).then((cancel) => callback({ cancel }))
}

// ADR-0046 PLATFORM§12 PLATFORM§33
async function loopbackOnTheMachine(
  details: Electron.OnBeforeRequestListenerDetails,
  guest: number,
  machinePort: number,
  host: string
): Promise<Electron.CallbackResponse> {
  if (!aPageOnTheMachineAsks(details.resourceType, details.initiatorOrigin)) return { cancel: true }
  const frame = FRAME_LOADS.has(details.resourceType)
  if (frame && drivenFromAnotherMachine(guest)) notePageOpenedForAMachine(details.url)
  const macPort = await pageForwards.macPortFor(host, machinePort, guest, frame)
  if (!webContents.fromId(guest)) pageForwards.pageGone(guest)
  if (macPort === null) return { cancel: true }
  const there = onMacPort(details.url, macPort)
  if (there === details.url) return {}
  return details.resourceType === 'webSocket' ? { cancel: true } : { redirectURL: there }
}

// ADR-0045 ADR-0046
function setupPageShotPartition(): void {
  const ses = shotSession()
  ses.protocol.handle(MACHINE_PAGE_SCHEME, machinePageResponse)
  ses.webRequest.onBeforeRequest((details, callback) => {
    const page = details.webContentsId
    const host = machineOfShotPage(page)
    const fromMachine = machinePageOf(details.url)
    if (fromMachine && (fromMachine.host !== host || machinePageRequestRefused(details)))
      return callback({ cancel: true })
    const machinePort = loopbackPortOf(details.url)
    if (page === undefined || !host || machinePort === null) return callback({})
    void loopbackOnTheMachine(details, page, machinePort, host).then(callback, () =>
      callback({ cancel: true })
    )
  })
  onShotPageGone((page) => pageForwards.pageGone(page))
}

// PLATFORM§39 PLATFORM§12
function routePageRequest(
  details: Electron.OnBeforeRequestListenerDetails,
  callback: (response: Electron.CallbackResponse) => void
): void {
  if (
    webPageReachesDiscordDesktopApp(details.url, details.initiatorOrigin) ||
    machinePageRequestRefused(details)
  )
    return callback({ cancel: true })
  const guest = details.webContentsId
  const machinePort = loopbackPortOf(details.url)
  if (guest === undefined || machinePort === null || !workspaceMgr?.remoteTargets().length)
    return fenceRequest(details, callback)
  void webPages
    .reportedOwner(guest)
    .then((owner) => {
      const host = owner ? webPages.machineOfOwner(owner) : undefined
      return host ? loopbackOnTheMachine(details, guest, machinePort, host) : null
    })
    .then(
      (answer) => (answer ? callback(answer) : fenceRequest(details, callback)),
      () => callback({ cancel: true })
    )
}

function handleOpenRequest(obj: OpenDrop, full: string): void {
  if (!obj.tabId || !obj.openId) return
  if (processedOpenIds.has(obj.openId)) return
  const p = openDropTarget(obj)
  if (!p) return
  const tab = ptyMgr.get(obj.tabId)
  if (!tab) {
    if (anotherLiveInstanceOwns(obj.tabId, pidAlive)) return
    processedOpenIds.add(obj.openId)
    fs.rm(full, { force: true }, () => {})
    const w = mainWindow
    const decision = w && !w.isDestroyed() ? routeFor(p, 'agent') : null
    if (decision?.dest === 'browser') pageRouting.sendOverlayOpen(decision.target, 'background')
    else osOpenFallback(p)
    return
  }
  processedOpenIds.add(obj.openId)
  fs.rm(full, { force: true }, () => {})
  const win = mainWindow
  if (!win || win.isDestroyed()) {
    osOpenFallback(p)
    return
  }
  const source: RouteSource = tab.util ? 'user' : 'agent'
  const decision = routeFor(p, source)
  if (decision.dest === 'browser' && signInsWithoutATab.isOne(obj.tabId)) {
    openUrlExternally(decision.target)
    return
  }
  if (!openInWorkbench(obj.tabId, decision, source, p) && decision.dest !== 'drop')
    osOpenFallback(p)
}

function openInWorkbench(
  tabId: string,
  decision: RouteDecision,
  source: 'agent' | 'user',
  osFallback?: string,
  view?: ArtifactView
): boolean {
  if (decision.dest === 'browser') {
    const payload: BrowserOpenRequest = { tabId, url: decision.target, source, osFallback }
    pushToPages.open(payload)
    return true
  }
  if (decision.dest === 'preview' && fs.existsSync(decision.target)) {
    const payload: OpenRequest = { tabId, path: decision.target, source, view }
    pushOpenRequest(payload)
    return true
  }
  return false
}

async function openOnMachine(
  tabId: string,
  machine: string,
  file: string,
  view?: ArtifactView
): Promise<boolean> {
  const keyed = formatRemoteKey(machine, file)
  if (!(await hosts.machine(machine).fileExists(keyed))) return false
  const page = routeFor(keyed, 'agent')
  if (page.dest === 'browser') return openInWorkbench(tabId, page, 'agent')
  const payload: OpenRequest = { tabId, path: keyed, source: 'agent', view }
  pushOpenRequest(payload)
  return true
}

async function isRegularFile(file: string): Promise<boolean> {
  const stat = await fs.promises.stat(file).catch(() => null)
  return !!stat?.isFile()
}

// ADR-0004
function removeRemoteTabFilesNoLiveTabNeeds(): void {
  removeTabPackagesNoTabNeeds(
    app.getPath('userData'),
    (name) => tabInstancePid(name) === null || anotherLiveInstanceOwns(name, pidAlive)
  )
}

function killTabFromMain(tabId: string): void {
  sendToRenderer(CH.tab.killedByMain, tabId)
  void killTabPty(tabId)
}

function killTabPty(tabId: string, restarting = false): Promise<boolean> {
  if (!restarting) {
    cronRunner?.tabClosed(tabId, !!ptyMgr.get(tabId)?.alive)
    connectorSetupHost?.forgetTab(tabId)
  }
  const sleeper = sleepers.get(tabId)
  if (sleeper) {
    if (!restarting) {
      sessionCommand.tabClosed(tabId)
      nudge.forgetSession(sleeper.sessionId)
    }
    forgetSleeper(tabId)
    const tree = projectInfoFor(sleeper.cwd).treeRoot
    const resource = restarting ? undefined : sessionBackends.worktreeRecords.at(sleeper.kind, tree)
    if (!restarting) cronRunner?.onTabGone({ treeRoot: tree, sessionId: sleeper.sessionId })
    const removed = resource
      ? removeUntouchedWorktree({ id: sleeper.kind }, resource)
      : Promise.resolve()
    return noteTabStop(
      sleeper.sessionId,
      removed.then(() => true)
    )
  }
  const sessionId = sessionOfTab(tabId)?.sessionId || ptyMgr.get(tabId)?.resumeSessionId
  const stopping = stopTabProcess(tabId, restarting).then((stopped) => {
    if (stopped && !restarting) sessionCommand.tabClosed(tabId)
    return stopped
  })
  return restarting ? stopping : noteTabStop(sessionId, stopping)
}

function stopTabProcess(tabId: string, restarting = false): Promise<boolean> {
  if (ptyMgr.get(tabId)?.alive)
    closedTabs.set(tabId, restarting ? null : leftTabOf(sessionOfTab(tabId)))
  const owner = sessionBackends.ownerOfTab(tabId)
  const stopped = owner
    ? Promise.resolve(owner.stop(tabId, restarting))
    : Promise.resolve(ptyMgr.kill(tabId))
  tabLifecycle.emit('stopping', tabId, restarting)
  boundSessions.delete(tabId)
  return stopped.then(
    () => true,
    (error) => {
      sendToRenderer(CH.toast.show, String(error))
      return false
    }
  )
}

function archiveSession(id: string): boolean {
  const rowAbove = workspaceMgr?.linkedTo(id)
  const archived = sessionBackends.archive(id)
  if (archived) {
    attention.clearSession(id)
    nudge.forgetSession(id)
    startedSessions.forget(id, rowAbove)
    readerDocs.forget(id)
    sessionsOnThings?.forget(id)
  }
  return archived
}

const CLOSE_AFTER_THE_CALLER_READS_ITS_REPLY_MS = 1_000

function closableSessions(): ClosableSession[] {
  const live: ClosableSession[] = allSessions().filter((s) => s.alive || !s.sessionId)
  const liveIds = new Set(live.map((s) => s.sessionId))
  const cold: ClosableSession[] = (workspaceMgr?.rows() ?? []).flatMap((w) =>
    w.rows
      .filter((r) => !liveIds.has(r.id))
      .map((r) => ({
        sessionId: r.id,
        nativeSessionId: r.nativeSessionId,
        backendId: r.backendId,
        title: r.title,
        treeRoot: keyedOn(parseRemoteKey(w.workspace.path)?.host, r.cwd) ?? r.cwd,
        tabId: endedSessions.tabOf(r.id)
      }))
  )
  return [...live, ...cold]
}

const hostGitOut: GitOut = (dir, ...rest) => hosts.of(dir).gitOut(dir, ...rest)
const mergedHeads: MergedHeads = (dir, branch) => hosts.of(dir).github.mergedHeads(dir, branch)

function treeRootOf(s: SessionInfo): string {
  return projectInfoFor(s.remote ? formatRemoteKey(s.remote.host, s.treeRoot) : s.treeRoot).treeRoot
}

function leftTabOf(s: SessionInfo | undefined): LeftTab {
  return s ? { treeRoot: treeRootOf(s), sessionId: s.sessionId || undefined } : {}
}

function aliveSessionsIn(treeRoot: string, exceptTabId?: string): SessionInfo[] {
  return allSessions().filter(
    (s) => s.tabId !== exceptTabId && s.alive && projectInfoOnHost(s.treeRoot).treeRoot === treeRoot
  )
}

function inBackgroundWithNoTab(): { title: string; treeRoot: string; status: string }[] {
  const inTabs = new Set(
    allSessions()
      .filter((s) => s.alive)
      .map((s) => s.sessionId)
  )
  return (workspaceMgr?.rows() ?? []).flatMap((w) => {
    const host = parseRemoteKey(w.workspace.path)?.host
    return w.rows.flatMap(({ id, title, cwd, inBackground }) =>
      inBackground && !inTabs.has(id)
        ? {
            title,
            treeRoot: projectInfoOnHost(keyedOn(host, cwd) ?? cwd).treeRoot,
            status: inBackground.status
          }
        : []
    )
  })
}

const TAB_HAS_UNSAVED_EDITS = 'its Workbench has unsaved edits'
const WORKS_IN_A_TAB_SHOWING_ANOTHER =
  'it still works in a tab that shows another session now: resume it first, then close it'
const RUNS_IN_THE_BACKGROUND = 'it still runs in the background: stop it first, then close it'
const STILL_RUNS_WITH_ITS_MACHINE_OUT_OF_REACH =
  'Koloft could not reach its machine, so it still runs there.'
const TAB_ASKED_A_QUESTION_NOBODY_ANSWERED = 'it asked you a question nobody answered'

async function whatClosingWouldLose(
  target: ClosableSession,
  info: ProjectInfo | undefined,
  waitUntil: number,
  how: 'someone closes it' | 'closes itself' = 'someone closes it'
): Promise<string[]> {
  if (target.tabId && dirtyTabIds.has(target.tabId)) return [TAB_HAS_UNSAVED_EDITS]
  if (unseenTurnOf(allSessions(), target.sessionId)) return [WORKS_IN_A_TAB_SHOWING_ANOTHER]
  if (rowOfKey(target.sessionId)?.inBackground) return [RUNS_IN_THE_BACKGROUND]
  // CODEX§20
  const asked =
    target.tabId && sessionBackends.ownerOfTab(target.tabId)?.askWentUnanswered(target.tabId)
      ? [TAB_ASKED_A_QUESTION_NOBODY_ANSWERED]
      : []
  let left = await leftOnceRemovalsEnd(target, info, waitUntil, how)
  if (left.length && treeRemovals.has(target.treeRoot))
    left = await leftOnceRemovalsEnd(target, info, waitUntil, how)
  return [...asked, ...left]
}

async function leftOnceRemovalsEnd(
  target: ClosableSession,
  info: ProjectInfo | undefined,
  waitUntil: number,
  how: 'someone closes it' | 'closes itself'
): Promise<string[]> {
  if (!(await treeRemovals.settledWithin(target.treeRoot, waitUntil - Date.now())))
    return [
      `Koloft is still deleting the worktree ${target.treeRoot}. Close the session again in a minute.`
    ]
  const where = info ?? projectInfoToClose(target.treeRoot)
  const machine = parseRemoteKey(where.treeRoot)?.host
  if (machine && !machineReach.connected(machine))
    return [`Koloft cannot reach ${machine}, so it cannot check what is left there.`]
  let tree: Awaited<ReturnType<typeof closingTree>>
  try {
    tree = await closingTree(hostGitOut, where, isGoneFromItsMachine)
  } catch (error) {
    return [`Koloft could not check what is left in ${where.treeRoot}: ${errorText(error)}`]
  }
  if (!tree) return []
  if (tree.folderGone)
    return how === 'closes itself' ? commitsOnlyAGoneTreeHolds(hostGitOut, tree, mergedHeads) : []
  const sharing = aliveSessionsIn(tree.treeRoot, target.tabId)
  const withNoTab = inBackgroundWithNoTab().filter((copy) => copy.treeRoot === tree.treeRoot)
  return [
    ...[...sharing, ...withNoTab].map((s) => stillOpenIn(s.title, tree.treeRoot)),
    ...leftText(await whatIsLeft(hostGitOut, tree, mergedHeads))
  ]
}

function discordMarks(kind: 'quiet' | 'plain') {
  const relay = discordRelay()
  if (!discordOn() || !relay) return undefined
  return kind === 'quiet' ? relay.quietMarks() : relay.plainMarks()
}

function tellTheOwner(text: string): void {
  sendToRenderer(CH.toast.show, text)
  if (handOver && ownerAway())
    void handOver.tell(butlerRecipient(), `[Koloft] ${text}`, discordMarks('plain'))
}

const closingNow = new Map<string, Promise<boolean>>()

function closeSessionFully(
  target: ClosableSession,
  info?: ProjectInfo,
  tell = tellTheOwner
): Promise<boolean> {
  const closing = endItAndItsFolder(target, info, tell).finally(() => {
    if (closingNow.get(target.sessionId) === closing) closingNow.delete(target.sessionId)
  })
  closingNow.set(target.sessionId, closing)
  return closing
}

async function endItAndItsFolder(
  target: ClosableSession,
  info: ProjectInfo | undefined,
  tell: (text: string) => void
): Promise<boolean> {
  workspaceMgr?.hideWhileClosing(target.sessionId)
  try {
    await treeRemovals.settled(target.treeRoot)
    const where = info ?? projectInfoToClose(target.treeRoot)
    const close = (): Promise<boolean> => endAndRemove(target, where, tell)
    return await (where.worktreeName
      ? removingTheWorktree(
          { preparing: worktreesBeingPrepared, treeRemovals },
          where.treeRoot,
          close
        )
      : close())
  } finally {
    workspaceMgr?.closingEnded(target.sessionId)
  }
}

async function endAndRemove(
  target: ClosableSession,
  info: ProjectInfo,
  tell: (text: string) => void
): Promise<boolean> {
  const tabId = target.tabId ?? sleepers.tabOf(target.sessionId)
  const liveTabId = tabId && (ptyMgr.get(tabId)?.alive || sleepers.has(tabId)) ? tabId : undefined
  const machine = parseRemoteKey(info.treeRoot)?.host
  const runningWithNoTabOn = liveTabId
    ? undefined
    : workspaceMgr?.machineRunningWithNoTab(target.sessionId)
  const koloftEndsIt = !!liveTabId || !!runningWithNoTabOn
  if (tabId) sendToRenderer(CH.tab.killedByMain, tabId)
  if (tabId && !liveTabId && !(await killTabPty(tabId))) {
    tell(`Koloft could not end ${target.title}, so it did not close it.`)
    return false
  }
  if (liveTabId) {
    await killTabPty(liveTabId)
    if (!machine && ptyMgr.get(liveTabId)?.alive) {
      tell(`Koloft could not end ${target.title}, so it did not close it.`)
      return false
    }
  } else if (runningWithNoTabOn) {
    void sessionBackends.endOnTheMachine(runningWithNoTabOn, target.sessionId)
  } else if (allSessions().some((s) => s.alive && s.sessionId === target.sessionId)) {
    tell(`${target.title} was opened again, so Koloft did not close it.`)
    return false
  }
  if (machine) {
    const after = await sessionBackends.waitGoneFromTheMachine(
      machine,
      target.sessionId,
      machineReach
    )
    if (after !== 'gone') {
      const why =
        after === 'alive'
          ? `it is ${STILL_RUNNING_ON_THE_MACHINE}`
          : `Koloft cannot reach ${machine}`
      tell(
        koloftEndsIt
          ? `Koloft ended ${target.title} but did not close it: ${why}.`
          : `Koloft did not close ${target.title}: ${why}.`
      )
      return false
    }
  }
  const tree = await closingTree(hostGitOut, info, isGoneFromItsMachine)
  if (tree?.folderGone) {
    const { kept } = await tidyBranchesOfAGoneTree(hostGitOut, tree, mergedHeads)
    if (kept.length)
      tell(
        `The worktree folder of ${target.title} was already gone, so Koloft closes the session and leaves ${tree.branches.length ? `its branch ${tree.branches.join(', ')}` : 'commits no branch holds'} alone.\n${kept.join('\n')}`
      )
  }
  const treeThere = tree?.folderGone ? null : tree
  const leftSinceTheCheck = treeThere
    ? [
        ...anotherSessionIn((dir) => sessionBackends.occupantOf(dir), treeThere.treeRoot),
        ...(koloftEndsIt ? leftText(await whatIsLeft(hostGitOut, treeThere, mergedHeads)) : [])
      ]
    : []
  if (leftSinceTheCheck.length) {
    tell(
      `Koloft ended ${target.title} but did not close it: it left this after Koloft checked.\n${leftSinceTheCheck.join('\n')}`
    )
    return false
  }
  const problem = treeThere && (await removeTree(hostGitOut, treeThere))
  if (problem) {
    tell(
      `Koloft could not finish closing ${target.title}. ${problem}\nOnce that is dealt with, close the session again.`
    )
    return false
  }
  archiveSession(target.sessionId)
  sessionBackends.worktreeRecords.forgetUnusedAt(info.treeRoot)
  // CC§9 CODEX§10 AGY§25
  closedSessionsStoppedUntil.set(
    target.sessionId,
    Date.now() + LEFTOVERS_OF_A_CLOSED_SESSION_STOPPED_FOR_MS
  )
  void refreshLeftovers(() => sharedProcessTable.fresh())
  return true
}

function removeUntouchedWorktree(
  owner: { readonly id: BackendId } | null | undefined,
  resource: WorktreeResource
): Promise<void> {
  return removeUntouchedWorktreeWith(
    {
      sleeperTrees,
      cronRunner,
      sessionBackends,
      worktreesOfEveryAgent: { preparing: worktreesBeingPrepared },
      treeRemovals,
      removeTree,
      hostGitOut,
      dirExists: (dir) => hosts.of(dir).dirExists(dir),
      toast: (text) => sendToRenderer(CH.toast.show, text)
    },
    owner,
    resource
  )
}

function cronRunTree(root: string, worktree?: string): ProjectInfo {
  return worktree
    ? { root, treeRoot: `${worktreeHomeOf(root)}/${worktree}`, worktreeName: worktree }
    : { root, treeRoot: root }
}

const NO_SESSION_FOR_THE_RUN = "Koloft cannot find this run's session."
const NO_SESSION_TO_CLOSE = 'Koloft cannot find this session in the list.'
const THE_OWNERS_AI = 'It is your AI helper, which Koloft keeps open.'

function closableInTab(sessionId: string, tabId: string): ClosableSession | string {
  const live = sessionOfTab(tabId)
  if (live?.sessionId && live.sessionId !== sessionId) return NO_SESSION_TO_CLOSE
  const found = live?.sessionId ? live : closableSessions().find((s) => s.sessionId === sessionId)
  if (!found || (found.tabId && found.tabId !== tabId)) return NO_SESSION_TO_CLOSE
  if (isButlerNow(tabId)) return THE_OWNERS_AI
  return { ...found, sessionId, tabId }
}

function closeOrTell(target: ClosableSession, tell: (text: string) => void): Promise<boolean> {
  return closeSessionFully(target, undefined, tell).catch((error) => {
    tell(`${target.title}: ${String(error)}`)
    return false
  })
}

async function closeInOrder(
  inOrder: ClosableSession[],
  tell: (target: ClosableSession, text: string) => void
): Promise<ClosableSession[]> {
  const closed: ClosableSession[] = []
  for (const target of inOrder) {
    if (!(await closeOrTell(target, (text) => tell(target, text)))) break
    closed.push(target)
  }
  return closed
}

async function whatClosingTheRunWouldLose(
  tabId: string,
  root: string,
  worktree?: string
): Promise<string[]> {
  const session = sessionOfTab(tabId)
  if (!session) return [NO_SESSION_FOR_THE_RUN]
  return whatClosingWouldLose(
    session,
    cronRunTree(root, worktree),
    Date.now() + A_REMOVAL_UNDER_WAY_IS_WAITED_FOR_MS,
    'closes itself'
  )
}

async function sessionsTheRunStartedStillOpen(tabId: string): Promise<number> {
  const runSession = sessionOfTab(tabId)
  if (!runSession?.sessionId) return 0
  await workspaceMgr?.firstScan
  return closableSessions().filter(
    (s) => s.sessionId !== runSession.sessionId && startedSessions.startedBy(s, runSession)
  ).length
}

const A_RESTART_CUT_THE_RUN_OFF =
  'Koloft restarted while this scheduled run was working, which also stopped any helper or command you had running in the background. Carry on with the task: check what got done, start again what was cut off, and finish it.'

const ITS_FIRST_TURN_USED_NO_TOOL =
  'Koloft saw you use no tool in the first turn of this scheduled run. If the task is not done yet, carry on and finish it. If it is done, or needs no tool, say so and do nothing more.'

async function closeTheRunFully(tabId: string, root: string, worktree?: string): Promise<void> {
  nudge.forget(tabId, true)
  nudgeDeps.note(tabId, 'not told: closed itself once done')
  const session = sessionOfTab(tabId)
  if (session) await closeSessionFully(session, cronRunTree(root, worktree))
}

async function worktreeFolders(root: string): Promise<string[]> {
  const entries = await hosts.of(root).listDir(worktreeHomeOf(root), { showIgnored: true })
  return entries.filter((e) => e.isDir).map((e) => e.name)
}

async function listRunFolders(root: string, slug: string): Promise<string[]> {
  return (await worktreeFolders(root)).filter((name) => isRunFolderOf(slug, name))
}

const WORKTREE_BRANCH = 'worktree-'

async function runLeftovers(root: string): Promise<RunLeftovers> {
  const [folders, branches] = await Promise.all([
    worktreeFolders(root),
    hostGitOut(root, ['branch', '--list', `${WORKTREE_BRANCH}*`, '--format=%(refname:short)'])
  ])
  const branched =
    branches === null
      ? null
      : branches
          .split('\n')
          .filter((b) => b.startsWith(WORKTREE_BRANCH))
          .map((b) => b.slice(WORKTREE_BRANCH.length))
  return { folders, branched }
}

const STILL_RUNNING_ON_THE_MACHINE = 'still running on the machine'

async function tidyRun(root: string, worktree: string, sessionId?: string): Promise<TidyResult> {
  const host = parseRemoteKey(root)?.host
  if (host && sessionId) {
    const after = await sessionBackends.waitGoneFromTheMachine(host, sessionId, machineReach)
    if (after === 'alive') return { removed: false, kept: [STILL_RUNNING_ON_THE_MACHINE] }
    if (after === 'unreachable') return machineUnreachable()
  }
  const info = cronRunTree(root, worktree)
  const result = await treeRemovals.run(info.treeRoot, () =>
    tidyTree(hostGitOut, info, isGoneFromItsMachine, mergedHeads)
  )
  if (result.removed) sessionBackends.worktreeRecords.forgetUnusedAt(info.treeRoot)
  return result
}

function sleeperTrees(): string[] {
  return [...sleepers.values()].map((t) => projectInfoFor(t.cwd).treeRoot)
}

function foldersInUse(leavingTabId?: string): Set<string> {
  const alive = allSessions().filter((s) => s.tabId !== leavingTabId && s.alive)
  return new Set([
    ...alive.map(treeRootOf),
    ...sleeperTrees(),
    ...inBackgroundWithNoTab().map((copy) => copy.treeRoot)
  ])
}

async function createSession(options: CreateTabOptions): Promise<CreateTabResult> {
  const kind = backendIdOf(options.kind)
  const opening = sessionBackends.create(await withPastedPicturesOnItsMachine(options))
  const made = await logIfNoTerminalComes(options.kind, opening)
  const thing =
    options.startedFor ?? (options.picksUpFrom && sessionsOnThings?.startedFor(options.picksUpFrom))
  if (made.ok && kind && thing) sessionsOnThings?.started(made.id, kind, thing, options.name)
  return made
}

async function launchQuietTab(
  options: CreateTabOptions & { kind: BackendId },
  title: string,
  more: Pick<SpawnedTab, 'jobId' | 'launch'> = {}
): Promise<string | null> {
  const r = await createSession(await withAccountsOfItsModel(options))
  if (!r.ok) return null
  const spawned: SpawnedTab = {
    id: r.id,
    kind: options.kind,
    cwd: r.cwd,
    title,
    ...more,
    ...(more.launch && r.worktree && { launch: { ...more.launch, worktree: r.worktree } })
  }
  sendToRenderer(CH.terminal.spawned, spawned)
  return r.id
}

function forgetShellOnMachine(host: string, tabId: string): void {
  void runSsh(host, remoteShCommand(`rm -f "${remoteShellPidFile('$1')}"`, [tabId]), {
    controlDir: remoteControlDir
  }).catch(() => undefined)
}

const RESUMES_AT_ONCE = 4

function restoreOpenTabs(): string | undefined {
  if (openTabsRestoreStarted || !workspaceMgr) return undefined
  openTabsRestoreStarted = true
  const plan = restorePlan(savedOpenTabs, workspaceMgr.residentIds())
  let activeAsleep: string | undefined
  for (const t of plan.asleep) {
    const id = sleepers.addRestored(t)
    for (const { ownerTabId } of shellsLeftIn(t)) ptyMgr.moveOwner(ownerTabId, id)
    if (t.sessionId === savedOpenTabs.active) activeAsleep = id
  }
  const wereAwake = [...plan.awake.map((t) => t.sessionId), ...plan.keepRunningOnly]
  cronRunner?.expectReopened(wereAwake)
  const awake = wereAwake.filter((id) => !ranOnWithoutKoloft(id))
  for (const id of awake) leftOpenNotBackYet.add(id)
  void resumeAwake(awake, savedOpenTabs.active).finally(() => {
    openTabsRestored = true
    rememberOpenTabs()
    cronRunner?.reopeningOver(waitForTheirMachine)
    cronRunner?.sweepLeftFolders()
  })
  tabLifecycle.emit('slept')
  return activeAsleep ?? (savedOpenTabs.active && tabThatRanOn(savedOpenTabs.active))
}

const savedTabOf = (sessionId: string): OpenTab | undefined =>
  savedOpenTabs.tabs.find((t) => t.sessionId === sessionId)

function carrySavedTabIds(sessionId: string, tabId: string): void {
  const saved = savedTabOf(sessionId)
  if (saved?.tabIds) carryTabIds(tabId, saved.tabIds, saved.startedUnder)
}

function tabThatRanOn(sessionId: string): string | undefined {
  return (
    liveTabOfSession(sessionId) ??
    savedTabOf(sessionId)?.tabIds?.find(
      (id) => ranOnWhileKoloftWasGone.has(id) && ptyMgr.get(id)?.alive
    )
  )
}

function ranOnWithoutKoloft(sessionId: string): boolean {
  const tabId = tabThatRanOn(sessionId)
  if (!tabId) return false
  cronRunner?.reopenedIn(sessionId, tabId, sessionOfTab(tabId)?.sessionId)
  carrySavedTabIds(sessionId, tabId)
  return true
}

async function resumeAwake(ids: string[], active: string | undefined): Promise<void> {
  if (!workspaceMgr || !ids.length) return
  await workspaceMgr.firstScan
  const rows = workspaceMgr.rows().flatMap((w) => w.rows)
  const resumeOne = async (id: string): Promise<void> => {
    const row = rows.find((r) => r.id === id)
    const saved = savedTabOf(id)
    const resumed = row
      ? await resumeRow(row, { rebuildGoneWorktree: false }).catch(() => ({
          ok: false as const,
          error: couldNotStart(row.title)
        }))
      : undefined
    const reopenedTab = resumed?.ok && ptyMgr.get(resumed.tabId)?.alive ? resumed.tabId : undefined
    const outOfReach = resumed && 'outOfReach' in resumed && resumed.outOfReach
    const waits = !!row && !reopenedTab && (outOfReach || isAwayTheMachineOf(saved))
    const saidBefore = waitForTheirMachine.has(id)
    if (waits) waitForTheirMachine.add(id)
    else {
      waitForTheirMachine.delete(id)
      cronRunner?.reopenedIn(id, reopenedTab)
    }
    const shells = shellsLeftIn(saved)
    if (reopenedTab) {
      carrySavedTabIds(id, reopenedTab)
      shellsGoToTheTabReopened(shells, reopenedTab)
    } else if (waits || (row && shells.length)) opensLater.add(id)
    else {
      opensLater.delete(id)
      endShellsNobodyShows(shells.map((shell) => shell.id))
    }
    if (!resumed?.ok) {
      if (waits && saidBefore) return
      if (resumed) sendToRenderer(CH.toast.show, resumed.error)
      else if (saved && startupErrors[saved.kind])
        sendToRenderer(CH.toast.show, couldNotStart(saved.title, notLoadedLine(saved.kind)))
      return
    }
    if (id === active) pushToSessions.activateTab(resumed.tabId)
    await tabReady(resumed.tabId, RESUMED_TAB_READY_MS, false)
  }
  await mapAtMost(ids, RESUMES_AT_ONCE, resumeOne)
}

const machineOfSavedTab = (saved: OpenTab | undefined): string | undefined =>
  parseRemoteKey(saved?.cwd ?? '')?.host

function isAwayTheMachineOf(saved: OpenTab | undefined): boolean {
  const host = machineOfSavedTab(saved)
  return !!host && !remoteSync?.connected(host)
}

const reopensNow = new Set<string>()

function reopenWhatWaitedFor(host: string): void {
  const waited = [...waitForTheirMachine].filter((id) => machineOfSavedTab(savedTabOf(id)) === host)
  if (!waited.length || reopensNow.has(host)) return
  reopensNow.add(host)
  void resumeAwake(waited, undefined).finally(() => reopensNow.delete(host))
}

function couldNotStart(title: string, reason?: string): string {
  return `Could not start “${title}” — ${reason || 'click it to try again.'}`
}

function machineOfRow(row: SessionRow): string {
  return parseRemoteKey(workspaceMgr?.workspaceOf(row.id) ?? row.cwd)?.host ?? 'its machine'
}

// CC§11
async function resumeRow(
  row: SessionRow,
  { rebuildGoneWorktree }: { rebuildGoneWorktree: boolean }
): Promise<{ ok: true; tabId: string } | { ok: false; error: string; outOfReach?: boolean }> {
  const openBefore = await tabOpenOrOpeningOn(row.id)
  if (openBefore) return { ok: true, tabId: openBefore }
  const plan = await sessionBackends.resumePlan(row.id)
  const openedMeanwhile = await tabOpenOrOpeningOn(row.id)
  if (openedMeanwhile) return { ok: true, tabId: openedMeanwhile }
  if (plan.action === 'dialog' || (plan.action === 'rebuild' && !rebuildGoneWorktree)) {
    return {
      ok: false,
      error: `“${row.title}” needs you — its worktree changed. Click it to resume.`
    }
  }
  if (plan.action === 'unavailable') {
    if (plan.reason === 'running')
      return {
        ok: false,
        error: `“${row.title}” is already running in another ${row.backendId} process, so Koloft left it there.`
      }
    const why =
      plan.reason === 'unreachable'
        ? `${machineOfRow(row)} cannot be reached.`
        : plan.reason === 'connection-full'
          ? CONNECTION_FULL_NOTICE
          : plan.reason === 'sign-in-first'
            ? signInFirstNotice(machineOfRow(row))
            : 'its folder is gone.'
    return {
      ok: false,
      error: couldNotStart(row.title, why),
      outOfReach: plan.reason === 'unreachable' || plan.reason === 'connection-full'
    }
  }
  const opening = sessionBackends.resume({
    sessionId: row.id,
    cwd: plan.action === 'rebuild' ? plan.resumeCwd : plan.cwd,
    mode: plan.action
  })
  const res = await logIfNoTerminalComes(row.backendId, opening)
  if (!res.ok) {
    return {
      ok: false,
      error: couldNotStart(row.title, res.code === 'backend' ? res.message : res.reason),
      outOfReach: res.code === 'backend' && res.outOfReach
    }
  }
  const spawned: SpawnedTab = {
    id: res.id,
    kind: row.backendId,
    cwd: res.cwd,
    title: row.title,
    sessionId: res.movedTo ?? row.id
  }
  sendToRenderer(CH.terminal.spawned, spawned)
  return { ok: true, tabId: res.id }
}

function showsPromptBeforeBind(tabId: string): boolean {
  return sessionBackends.showsPromptBeforeBind(tabId)
}

function boundAndSettled(tabId: string, turnEnded: boolean): boolean {
  return (
    !!sessionOfTab(tabId)?.sessionId &&
    runtime.statusOf(tabId) !== undefined &&
    (!turnEnded || runtime.turnOver(tabId))
  )
}

function tabReady(tabId: string, ms: number, turnEnded: boolean): Promise<boolean> {
  return ptyMgr.whenReady(tabId, () => boundAndSettled(tabId, turnEnded), ms)
}

// AGY§8
function tabTypable(tabId: string, ms: number, turnEnded: boolean): Promise<boolean> {
  return ptyMgr.whenReady(
    tabId,
    () => showsPromptBeforeBind(tabId) || boundAndSettled(tabId, turnEnded),
    ms
  )
}

const A_START_TAKES_AT_MOST_MS = 30_000
const KOLOFT_WROTE_IT = /^(?:\[Koloft\]|koloft:) /

let troubleLog: ((line: string) => void) | undefined
function logTrouble(line: string): void {
  troubleLog ??= signalLog(path.join(app.getPath('userData'), 'session-troubles.log'))
  troubleLog(line)
  console.error(`[koloft] ${line}`)
}

function logSlowStart(kind: string, step: string): void {
  logTrouble(`A ${kind} tab was not ready 30 s after its start. Last step: ${step}.`)
}

function logIfNoTerminalComes<T>(kind: string, opening: Promise<T>): Promise<T> {
  const late = setTimeout(logSlowStart, A_START_TAKES_AT_MOST_MS, kind, 'no terminal yet')
  return opening.finally(() => clearTimeout(late))
}

async function logAStartThatHangs(tab: PtyHandle): Promise<void> {
  const { id, kind, util, proc } = tab
  if (!backendIdOf(kind) || util || (await tabTypable(id, A_START_TAKES_AT_MOST_MS, false))) return
  const screen = await ptyMgr.screenSinceItsLaunch(id)
  if (!tab.alive || screen?.some((line) => line.trim() && !KOLOFT_WROTE_IT.test(line))) return
  const opened = proc.pid === undefined ? 'its terminal was asked for' : 'its terminal opened'
  logSlowStart(kind, `${tab.startStep ?? opened}${screen ? '' : ' (its screen could not be read)'}`)
}

function tabBound(tabId: string, ms: number): Promise<boolean> {
  return ptyMgr.whenReady(tabId, () => !!sessionOfTab(tabId)?.sessionId, ms)
}

async function secretAskerName(tabId: string): Promise<string> {
  if (butler?.isButlerTab(tabId)) return butlerNameNow()
  const s = sessionOfTab(tabId)
  const name = (await discordShownName(s)) ?? s?.title ?? 'A session'
  const workspace = sessionBackends.workspaceOfTab(tabId)
  return workspace ? `${name} · ${scopeName(workspace)}` : name
}

const LOOPBACK_OPEN_TIMEOUT_MS = 15_000

// CODEX§15
async function openSignInEndOn(host: string | undefined, url: string): Promise<string> {
  if (!host) {
    const res = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(LOOPBACK_OPEN_TIMEOUT_MS)
    }).catch((error: unknown) => `nothing (${errorText(error)})`)
    return typeof res === 'string' ? res : String(res.status)
  }
  await loginEnvReady()
  const r = await runSsh(
    host,
    remoteAnswerCommand(
      `curl -sS -o /dev/null -w '%{http_code}' --max-time ${LOOPBACK_OPEN_TIMEOUT_MS / 1000} ${shq(url)}`
    ),
    { controlDir: remoteControlDir, timeoutMs: LOOPBACK_OPEN_TIMEOUT_MS * 2 }
  )
  return r.stdout.trim() || `nothing (${r.stderr.trim()})`
}

function guestPagesOf(tabId: string): (WebPage & { reload(): Promise<void> })[] {
  return webPages.pagesOf(tabId).map((wc) => ({
    guestId: wc.id,
    url: () => wc.getURL(),
    // PLATFORM§10
    run: async (script: string) => {
      await compositionDone()
      return await wc.executeJavaScript(script)
    },
    reload: () =>
      new Promise<void>((resolve) => {
        wc.once('did-stop-loading', () => resolve())
        wc.reload()
      })
  }))
}

function discordHelperBackend(butlerBackend: BackendId): BackendId {
  const methods = loadSettings().sessionMethods
  return methods.enabled[butlerBackend]
    ? butlerBackend
    : effectiveBackend(methods, new Set(SESSION_BACKENDS))
}

function butlerNameNow(): string {
  return loadSettings().butler.name
}

function ownersPermission(): 'bypass' | 'default' {
  return loadSettings().skipPermissions ? 'bypass' : 'default'
}

const OWNER_IS: Record<OwnerWhere, string> = {
  away: '(Koloft: the owner is away from the Mac right now.)',
  'at-the-mac': '(Koloft: the owner is at the Mac right now.)'
}

function ownerIsWhere(): string {
  return OWNER_IS[presence.where()]
}

function askUnreadablySoon(tabId: string): void {
  if (!roomOfTab(tabId)) return
  if (runtime.statusOf(tabId) === 'approval' || runtime.awaitsInput(tabId))
    discordRelay()?.asksUnreadably(tabId)
}

const ownerInput = new OwnerInput({
  agentOf: (tabId) => backendIdOf(ptyMgr.get(tabId)?.kind),
  statusOf: (tabId) => runtime.statusOf(tabId),
  awaitsInput: (tabId) => runtime.awaitsInput(tabId),
  hasAnAsk: (tabId) => !!sessionAsks?.askNow(tabId),
  asksTheOwner,
  turnOver: (tabId) => runtime.turnOver(tabId),
  askedAgain: (tabId) => attention.askedAgain(tabId),
  tookOver: (tabId) => sessionCommand.ownerTookOver(tabId),
  handsOn: (tabId) => discordRooms()?.handsOn(tabId)
})

function rowOfKey(key: string | undefined): SessionRow | undefined {
  return (workspaceMgr?.rows() ?? []).flatMap((w) => w.rows).find((r) => r.id === key)
}

const BUTLER_RECIPIENT = 'butler'

function butlerWhileOpen(): Recipient {
  return {
    ...butlerRecipient(),
    open: async () => {
      const tab = butler?.liveTab()
      if (!tab) throw new Error(`${butlerNameNow()} is closed.`)
      return tab
    }
  }
}

function butlerRecipient(): Recipient {
  return {
    key: BUTLER_RECIPIENT,
    ownerIsWhere,
    name: butlerNameNow(),
    liveTab: () => butler?.liveTab(),
    open: async () => {
      const opened = await butler?.open()
      if (!opened) throw new Error(STILL_STARTING)
      if (!opened.ok) throw new Error(opened.error)
      butler?.firstWordsComing(opened.tabId)
      return opened.tabId
    }
  }
}

function typeCommandInto(t: Target, text: string, to: SlashReplyTo): string {
  const target = (tabId: string): SlashTarget => ({ name: t.name, tabId, overseer: !!t.overseer })
  if (t.tabId) return slash.run(target(t.tabId), text, to)
  void t
    .open()
    .then((tabId) => slash.typeWhenIdle(target(tabId), text, to))
    .catch((error: unknown) => to.say(`⚠ ${errorText(error)}`))
  return `${t.name} is closed; Koloft resumes it, types ${text} once it is ready, and will ${to.where}.`
}

function fromPalette({ words, pictures, backend, about, at }: PaletteRequest): string {
  const where = at ? ` (The owner was in the workspace ${at} at the time.)` : ''
  const routed = about ? ` (Koloft took this to be about the workspace ${about}.)` : ''
  const agent = ` (The owner picked ${BACKEND_LABEL[backend]} for it: a session you start for it runs with --backend ${backend}.)`
  return withPictures(`The owner typed this in ⌘P: ${words}${where}${routed}${agent}`, pictures)
}

async function startHelper(
  task: (butler: SessionInfo) => HelperTask
): Promise<ConductorOpenResult> {
  // AGY§8
  const opened = await butler?.open(A_HELPER_HAS_IT)
  if (!opened) return { ok: false, error: STILL_STARTING }
  if (!opened.ok) return opened
  const parent = (await tabReady(opened.tabId, bindDeadlineMs(BUTLER_STARTS_WITHIN_MS), false))
    ? sessionOfTab(opened.tabId)
    : undefined
  if (!parent) return { ok: false, error: `${butlerNameNow()} did not get ready in time.` }
  const started = await sessionCommand.startHelper(parent, task(parent))
  return started.ok ? { ok: true, tabId: started.value } : { ok: false, error: started.error }
}

async function handFromPalette(request: PaletteRequest): Promise<ConductorOpenResult> {
  if (!(await mayOpenTheButlerByHand({ helperOn: () => request.backend })))
    return { ok: false, error: START_CALLED_OFF }
  const prompt = fromPalette(request)
  return startHelper(() => ({
    prompt,
    name: request.title,
    ownerWords: request.words,
    backend: request.backend,
    permission: ownersPermission()
  }))
}

function butlerTarget(ref: string): Target | undefined {
  const all = butler
  if (!all?.isButler(ref)) return undefined
  const tabId = all.liveTab()
  return {
    key: 'butler',
    name: butlerNameNow(),
    backend: (tabId && backendIdOf(ptyMgr.get(tabId)?.kind)) || butlerBackend(loadSettings()),
    remote: false,
    tabId,
    overseer: true,
    open: async () => {
      const opened = await all.open()
      if (!opened.ok) throw new Error(opened.error)
      return opened.tabId
    }
  }
}

async function launchCronRun(req: LaunchRequest): Promise<LaunchResult> {
  try {
    const task: PickLayer = {
      pick: ownPickOf(req.model, req.effort),
      from: { at: 'task', workspace: req.cwd, jobId: req.jobId },
      saidAs: 'set in: this task'
    }
    const launch = await modelToLaunch(
      req.backend,
      req.model && req.effort
        ? [task]
        : [task, await workspaceLayer(req.cwd, req.backend), koloftLayer(req.backend)]
    )
    if (!launch.ok) return { ok: false, refused: launch.notice }
    const options: CreateTabOptions & { kind: BackendId } = {
      kind: req.backend,
      cwd: req.cwd,
      worktree: req.worktree,
      ...launch.pick,
      modelOnAccounts: launch.onAccounts,
      permission: req.permission,
      firstPrompt: req.firstPrompt,
      name: req.name,
      scheduled: true
    }
    const tabId = await launchQuietTab(options, req.name, { jobId: req.jobId })
    return tabId ? { ok: true, tabId } : { ok: false }
  } catch (err) {
    console.error('[koloft] a scheduled run could not be launched:', err)
    return { ok: false, why: errorText(err) }
  }
}

const STILL_STARTING = 'Koloft is still starting — try again in a moment.'

const A_RUN_THAT_CHECKS_OUT_A_HUGE_REPO_STARTS_WITHIN_MS = 5 * 60_000
const BUTLER_STARTS_WITHIN_MS = 90_000
const CRON_CLOSE_RECHECK_MS = 60_000
function cronTestMs(name: string, dflt: number): number {
  return (BACKGROUND_TEST && Number(process.env[name])) || dflt
}
function nonNegativeTestMs(name: string, dflt: number): number {
  if (!BACKGROUND_TEST) return dflt
  const raw = process.env[name]
  if (raw === undefined || raw === '') return dflt
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : dflt
}
function bindDeadlineMs(dflt: number): number {
  return cronTestMs('KOLOFT_CRON_BIND_DEADLINE_MS', dflt)
}

const resumeProbes: ResumeProbes = {
  dirExists: dirExistsSync,
  halfMade: isAHalfMadeWorktree,
  occupantOf: (dir) => sessionBackends.occupantOf(dir),
  recorded: (dir) => sessionBackends.worktreeRecords.recorded(dir),
  ...gitProbes(localGitOut)
}

function commitSettings(patch: Partial<Settings>): Settings {
  const s = saveSettings(patch)
  sendToRenderer(CH.settings.update, s)
  updateDockBadge(attention.list())
  setRelayEnabled(s.browserControl, ptyTabIds())
  followKeepAwake(s.keepAwake)
  setKeepAwakeChecked(s.keepAwake)
  if (patch.inbox) inboxLine?.followSettings()
  inboxLine?.settingsChanged(Object.keys(patch))
  return s
}

const BAD_GIT_STEP: { ok: false; reason: string } = { ok: false, reason: 'bad request' }

const githubFixture = parseGithubFixture(process.env.KOLOFT_GITHUB_FIXTURE)

const hosts = new Hosts(
  localHost(
    new GithubRepos({
      fixture: githubFixture,
      accounts: () => accountsThatMayWorkOn(),
      gh: async (args, root) => {
        await loginEnvReady()
        return runGh(args, await gitAccounts?.ghEnv(root))
      }
    }),
    {
      moreSkillFoldersEveryAccountReads: (backend) =>
        agentsMain.moreSkillFoldersEveryAccountReadsOnThisMac(backend)
    }
  ),
  (machine) =>
    new SshHost(machine, {
      moreSkillFoldersInTheHome: (backend) =>
        agentsMain.moreSkillFoldersInTheHomeOfAMachine(backend),
      run: (cmd, opts) =>
        loginEnvReady().then(() =>
          runSshBytes(machine, cmd, { controlDir: remoteControlDir, ...opts })
        ),
      sshEnvReady: loginEnvReady,
      watch: (p, onChange, reportsWhatChangedWhileUnwatched) =>
        remoteSync?.watch(machine, p, onChange, reportsWhatChangedWhileUnwatched),
      unwatch: (p) => remoteSync?.unwatch(machine, p),
      shell: (dir) => {
        ensureControlDir(remoteControlDir)
        return {
          spawnCwd: os.homedir(),
          shell: POSIX_SHELL_FOR_REMOTE_LAUNCH_LINE,
          launchCommand: (tabId) => {
            const tabDir = tabPackageDir(app.getPath('userData'), tabId)
            writeTabPassFile(tabDir, tabId)
            return utilShellLine({
              host: machine,
              sshOptions: sshOptions(remoteControlDir, false),
              machine: machinePackage(),
              tabId,
              dir,
              tabDir
            })
          }
        }
      },
      github: {
        fixture: githubFixture,
        accounts: () => accountsThatMayWorkOn(machine),
        gh: async (args, root) => {
          await loginEnvReady()
          return (await gitAccounts?.machineGh(root, args)) ?? runGh(args)
        }
      },
      tabs: {
        userData: app.getPath('userData'),
        controlDir: remoteControlDir,
        machinePackage,
        alive: () => remoteSync?.alive(machine) ?? new Set(),
        firstHeartbeatDone: () => remoteSync?.firstRoundDone(machine) ?? Promise.resolve(),
        loginPath: () => gitAccounts?.machineLoginPath(machine) ?? Promise.resolve(''),
        updateSwitches: (shellFiles) =>
          gitAccounts?.machineUpdateSwitches(machine, shellFiles) ?? (async () => ({})),
        wasATabHere: (tabId) => savedOpenTabs.tabs.some((tab) => tab.tabIds?.includes(tabId))
      }
    })
)

// ADR-0007
function shrinkAdoptedAgentPtysOneRowSoFitRepaints(tabs: TabInventoryReply['tabs']): void {
  for (const t of tabs) {
    if (t.kind === 'shell') continue
    const h = ptyMgr.get(t.id)
    if (h && h.alive && h.proc.rows > 1) ptyMgr.resize(t.id, h.proc.cols, h.proc.rows - 1)
  }
}

const skippingIsAnswered = (): boolean => {
  const { skipPermissions, skipPermissionsAgreed } = loadSettings()
  return !skipPermissions || skipPermissionsAgreed
}

const skipAsksQuestion = new SkipAsksQuestion({
  answered: skippingIsAnswered,
  show: (agent) => sendToRenderer(CH.skipAsks.question, agent),
  save: (answer) =>
    void commitSettings(
      answer === 'skip' ? { skipPermissionsAgreed: true } : { skipPermissions: false }
    )
})

function mayStartByHand(agent: BackendId, folder = ''): Promise<boolean> {
  return skipAsksQuestion.mayStart(agent, async () => {
    if (sessionBackends.noUsableAccount(agent)) return false
    const remote = parseRemoteKey(folder)
    if (remote) await hosts.machine(remote.host).reachOrThrow()
    return true
  })
}

async function mayReopenByHand(id: string): Promise<boolean> {
  const agent = identityOf(id)?.backendId
  if (!agent || rowOfKey(id)?.running) return true
  return mayStartByHand(agent, workspaceMgr?.workspaceOf(id))
}

async function mayOpenTheButlerByHand(o: {
  fresh?: true
  helperOn?: (butlerAgent: BackendId) => BackendId
}): Promise<boolean> {
  if (skippingIsAnswered()) return true
  const live = o.fresh ? undefined : backendIdOf(ptyMgr.get(butler?.liveTab() ?? '')?.kind)
  const choice = live ? { backend: live } : await assistBackendChoice()
  if ('error' in choice) return true
  if (o.helperOn && !(await mayStartByHand(o.helperOn(choice.backend)))) return false
  return !!live || mayStartByHand(choice.backend)
}

function registerIpc(): void {
  registerTerminalChannels(pluginIpc, {
    ptyMgr,
    terminalOutput,
    sleepers,
    ownerInput,
    guard: () => guard,
    hostOf: (folder) => hosts.of(folder),
    ownersLaunch,
    mayStartByHand,
    createSession,
    setupLine: () => setupLine(),
    typedOnMachine: (host) => remoteSync?.typedInto(host),
    copy: (text) => clipboard.writeText(text),
    terminalsRunOn: () => terminalsRunOn,
    killTab: (tabId, restarting) => void killTabPty(tabId, restarting),
    screenAsks,
    logUnexpectedExit
  })
  ipcMain.on(CH.tabs.moved, (_e, oldTabId: unknown, newTabId: unknown) => {
    if (typeof oldTabId !== 'string' || typeof newTabId !== 'string') return
    ptyMgr.moveOwner(oldTabId, newTabId)
    startedSessions.moved(oldTabId, newTabId)
    endedSessions.moved(oldTabId, newTabId)
    workspaceMgr?.restampLive()
    sessionCommand.tabMoved(oldTabId, newTabId)
    rekeySessionLink(oldTabId, newTabId)
    cronRunner?.tabMoved(oldTabId, newTabId)
    webPages.tabMoved(oldTabId, newTabId)
    secretAsks?.rehome(oldTabId, newTabId)
    instructionAsks?.rehome(oldTabId, newTabId)
    connectorWriteAsks?.rehome(oldTabId, newTabId)
    connectorSetupHost?.tabMoved(oldTabId, newTabId)
    if (!sleepers.has(oldTabId) && sleepers.liveTabOf(oldTabId) === oldTabId) {
      carryTabIds(newTabId, tabIdsOf(oldTabId), startedUnderOf(oldTabId))
      earlierTabIds.delete(oldTabId)
      carriedAgentStart.delete(oldTabId)
      markAttached(oldTabId, false)
    }
  })

  ipcMain.handle(CH.skipAsks.mayStart, (_e, agent: unknown, folder: unknown) => {
    const id = backendIdOf(agent)
    return !id || mayStartByHand(id, typeof folder === 'string' ? folder : '')
  })
  ipcMain.handle(CH.skipAsks.askedAbout, () => skipAsksQuestion.askedAbout())
  ipcMain.on(CH.skipAsks.answer, (_e, answer: unknown) => {
    if (answer === 'skip' || answer === 'ask') skipAsksQuestion.answer(answer)
  })
  ipcMain.on(CH.skipAsks.callOff, () => skipAsksQuestion.callOff())

  ipcMain.handle(CH.writeAsks.list, () => connectorWriteAsks?.views() ?? [])
  ipcMain.on(CH.writeAsks.answer, (_e, id: unknown, allowed: unknown) => {
    if (typeof id === 'string' && typeof allowed === 'boolean') {
      connectorWriteAsks?.answer(id, allowed, 'computer')
    }
  })
  ipcMain.on(CH.writeAsks.dismiss, (_e, id: unknown) => {
    if (typeof id === 'string') connectorWriteAsks?.dismiss(id)
  })

  ipcMain.handle(CH.tabs.list, async (): Promise<TabInventoryReply> => {
    rendererReady = true
    await takeBackTerminals()
    cdpOps.windowGone()
    if (probeOnceTheRendererIsUp) {
      void LAUNCH_PROBES[probeOnceTheRendererIsUp]().catch(() => {})
      probeOnceTheRendererIsUp = null
    }
    const activeAtTheQuit = restoreOpenTabs()
    cronRunner?.onRendererReady()
    if (pendingInboxFocusCardId) {
      const cardId = pendingInboxFocusCardId
      pendingInboxFocusCardId = null
      queueMicrotask(() => focusInboxCard(cardId))
    }
    const active = activeAtTheQuit ?? activeTabBeforeReload
    activeTabBeforeReload = null
    if (process.env.KOLOFT_TEST_NO_ADOPT === '1') {
      endShellsNobodyShows(shellsComingBack(ptyMgr.list(), new Set()).nobodyShows)
      return { tabs: [], shells: [], activeTabBeforeReload: null }
    }
    // CC§7
    const ptys = ptyMgr
      .list()
      .filter((h) => !signInsWithoutATab.staysHiddenOnReload(h.id) && !sleepers.has(h.id))
    const tracked = allSessions()
    const cwdByTab = new Map(tracked.map((s) => [s.tabId, s.cwd]))
    const tabs = adoptableTabs(
      ptys.map((h) => {
        const cwd = cwdByTab.get(h.id)
        if (!h.remoteHost || !cwd) return h
        return { ...h, cwd: isRemoteKey(cwd) ? cwd : formatRemoteKey(h.remoteHost, cwd) }
      }),
      tracked
    )
    // ADR-0007
    shrinkAdoptedAgentPtysOneRowSoFitRepaints(tabs)
    const asleep = [...sleepers].map(([id, t]): AdoptableTab => ({ id, ...t, asleep: true }))
    const all = [...tabs, ...asleep]
    const shown = all.map((t) => t.id)
    const tabsReopening = savedOpenTabs.tabs
      .filter((t) => !openTabsRestored || opensLater.has(t.sessionId))
      .flatMap((t) => t.tabIds ?? [])
    const shells = ptyMgr.list()
    endShellsNobodyShows(
      shellsComingBack(shells, new Set([...shown, ...tabsReopening])).nobodyShows
    )
    return {
      tabs: all,
      shells: shellsComingBack(shells, new Set(shown)).back,
      activeTabBeforeReload: active
    }
  })

  ipcMain.handle(CH.update.check, () => checkForUpdates())
  ipcMain.handle(CH.update.download, () =>
    downloadAndInstall((p) => sendToRenderer(CH.update.progress, p))
  )
  ipcMain.on(CH.update.restart, () => restartApp())
  ipcMain.handle(CH.update.offer, () => currentOffer())
  ipcMain.on(CH.update.openRelease, () => pageRouting.sendOverlayOpen(releasePageUrl(), 'now'))

  ipcMain.handle(CH.models.choices, (_e, backend: unknown, waitForTheAccounts: unknown) => {
    const id = backendIdOf(backend)
    return id ? modelsOfTheAccounts.choices(id, waitForTheAccounts === true) : undefined
  })
  ipcMain.handle(CH.accounts.list, () => windowAccountViews())
  ipcMain.handle(
    CH.accounts.add,
    (
      _e,
      name: string,
      kind: AccountKind,
      secret: string,
      endpoint?: { baseUrl: string; model?: string }
    ) => addAccount(name, kind, secret, endpoint)
  )
  ipcMain.handle(CH.accounts.replaceKey, (_e, name: string, kind: SignInFolderKind, key: string) =>
    replaceAccountKey(name, kind, key)
  )
  ipcMain.handle(CH.accounts.remove, async (_e, name: string, kind: AccountKind) => {
    await keysBeingReplaced.get(viewKey(name, kind))?.catch(() => {})
    if (keepsSecretInKeychain(kind) && !(await keychainDelete(kind, name))) return false
    forgetAccount(name, kind)
    return true
  })
  ipcMain.handle(CH.accounts.toggle, (_e, name: string, kind: AccountKind, enabled: boolean) => {
    setAccountEnabled(name, kind, enabled === true)
    pushAccounts()
  })
  ipcMain.handle(CH.accounts.probe, async (_e, recheck: unknown) => {
    const cannotRun = accountViews().filter((a) => a.enabled && a.whyNoProgram)
    if (recheck === true && cannotRun.length > 0) {
      await probeAllInFlight?.catch(() => {})
      for (const id of new Set(cannotRun.map((a) => agentOfAccountKind(a.kind)!)))
        sessionBackends.get(id).forgetAvailability()
      pushToSessions.toolsChanged()
    }
    return probeAllForPanel()
  })
  ipcMain.handle(
    CH.accounts.beginSignIn,
    (_e, kind: unknown, name: unknown, again: unknown): Promise<SignInStart> | SignInStart =>
      isAccountKind(kind) && typeof name === 'string'
        ? agentsMain.signIn(kind, name, again === true)
        : { ok: false, error: 'invalid-name' }
  )
  ipcMain.handle(CH.accounts.signInProgress, () => agentsMain.heldSignInFailure())
  ipcMain.on(CH.accounts.endSignIn, (_e, kind: unknown, name: unknown) => {
    if (isAccountKind(kind) && typeof name === 'string') agentsMain.endSignIn(kind, name)
  })
  ipcMain.handle(
    CH.accounts.act,
    (_e, kind: unknown, name: unknown, action: unknown): Promise<string> | string =>
      isAccountKind(kind) && typeof name === 'string' && typeof action === 'string'
        ? agentsMain.act(kind, name, action)
        : NO_SUCH_ACTION
  )

  ipcMain.handle(CH.settings.get, () => loadSettings())
  ipcMain.handle(CH.app.version, () => app.getVersion())
  ipcMain.handle(CH.settings.set, (_e, patch) => commitSettings(sanitizeSettingsPatch(patch)))

  const cancellableAssist = async <T>(
    id: number,
    ask: (signal: AbortSignal) => Promise<T>
  ): Promise<T> => {
    const run = new AbortController()
    assistRuns.set(id, run)
    try {
      return await ask(run.signal)
    } finally {
      assistRuns.delete(id)
    }
  }
  ipcMain.handle(CH.assist.route, async (_e, id: unknown, message: unknown) => {
    if (typeof id !== 'number' || typeof message !== 'string' || !workspaceMgr) return null
    const mgr = workspaceMgr
    return cancellableAssist(id, (signal) =>
      routeSession(
        { rows: projectRows, worktrees: (p) => mgr.worktrees(p), assist },
        message,
        signal
      )
    )
  })
  ipcMain.handle(CH.assist.nameWorktree, async (_e, id: unknown, task: unknown) => {
    if (typeof id !== 'number' || typeof task !== 'string') return null
    return cancellableAssist(id, (signal) => worktreeNameForTask(task, assist, signal))
  })
  ipcMain.on(CH.assist.cancel, (_e, id: unknown) => {
    if (typeof id === 'number') assistRuns.get(id)?.abort()
  })
  const addWorkspacePath = (p: string): WorkspaceAddResult | undefined => {
    const r = workspaceMgr?.add(p)
    if (r?.code === 'added') {
      const { [r.path]: _, ...movedWorkspaces } = loadSettings().movedWorkspaces
      commitSettings({ movedWorkspaces })
      bringRowsFromAnOldHome()
    }
    const remote = parseRemoteKey(p)
    if (remote && r?.code === 'added') remoteSync?.pokeNow(remote.host)
    return r
  }
  const historyPartlyUnread = (id: BackendId, error: unknown): void => {
    sendToRenderer(
      CH.toast.show,
      `${BACKEND_LABEL[id]} history could not be read. Showing the rest. ${String(error)}`
    )
  }
  const pinWorkspace = (p: string): WorkspaceAddResult | undefined => {
    const r = addWorkspacePath(p)
    if (r?.code === 'added') void gitAccounts?.autoPickNewWorkspace(p)
    return r
  }
  ipcMain.handle(CH.workspace.add, (_e, p: string) => pinWorkspace(p))
  ipcMain.handle(CH.workspace.pinRecent, async (_e, paths: unknown) => {
    if (!workspaceMgr || !Array.isArray(paths)) return
    const pinned = paths.flatMap((p) => {
      const r = typeof p === 'string' ? pinWorkspace(p) : undefined
      return r && 'path' in r ? [r.path] : []
    })
    await workspaceMgr.whenScanned()
    const now = Date.now()
    const unread = new Map<BackendId, unknown>()
    const lists = await Promise.allSettled(
      pinned.map((p) => sessionBackends.historyRows(p, (id, error) => unread.set(id, error)))
    )
    for (const [id, error] of unread) historyPartlyUnread(id, error)
    sessionBackends.adopt(
      lists.flatMap((l) => (l.status === 'fulfilled' ? rowsToAdopt(l.value, now) : []))
    )
    await workspaceMgr.whenScanned()
    if (lists.some((l) => l.status === 'rejected')) throw new Error('history unread')
  })
  const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0
  ipcMain.handle(
    CH.connectors.list,
    () => connectorInbox?.snapshot() ?? { services: [], bindings: {} }
  )
  ipcMain.handle(CH.connectors.remove, (_e, accountId: unknown) =>
    isText(accountId) && connectorInbox ? connectorInbox.removeAccount(accountId) : { ok: false }
  )
  ipcMain.handle(CH.connectors.check, () => connectorChecks?.checkAll({ force: true }))
  ipcMain.handle(
    CH.connectors.assignAccount,
    (_e, workspace: unknown, connectorId: unknown, accountId: unknown, assigned: unknown) =>
      isText(workspace) &&
      isText(connectorId) &&
      isText(accountId) &&
      typeof assigned === 'boolean' &&
      (connectorInbox?.assignAccount(workspace, connectorId, accountId, assigned) ?? false)
  )
  ipcMain.handle(CH.connectors.assignNoAccount, (_e, workspace: unknown, connectorId: unknown) => {
    if (isText(workspace) && isText(connectorId))
      connectorInbox?.assignNoAccount(workspace, connectorId)
  })
  ipcMain.handle(CH.connectors.workspaceBindings, (_e, workspace: unknown) =>
    isText(workspace) ? (connectorInbox?.workspaceBindings(workspace) ?? {}) : {}
  )
  const isSetupMode = (v: unknown): v is ConnectorSetupMode => v === 'add' || v === 'reconnect'
  ipcMain.handle(CH.connectors.startSetup, (_e, raw: unknown) => {
    if (!connectorSetupHost || !raw || typeof raw !== 'object') {
      return { ok: false, code: 'unavailable', error: STILL_STARTING }
    }
    const r = raw as Record<string, unknown>
    if (!isText(r.connectorId) || !isSetupMode(r.mode)) {
      return { ok: false, code: 'not-found', error: 'Invalid setup request.' }
    }
    return connectorSetupHost.startSetup({
      connectorId: r.connectorId,
      mode: r.mode,
      ...(isText(r.targetAccountId) && { targetAccountId: r.targetAccountId })
    })
  })
  ipcMain.handle(CH.connectors.submitSecret, (_e, raw: unknown) => {
    if (!connectorSetupHost || !raw || typeof raw !== 'object') {
      return { ok: false, error: STILL_STARTING }
    }
    const r = raw as Record<string, unknown>
    if (!isText(r.connectorId) || !isSetupMode(r.mode) || typeof r.rawSecret !== 'string') {
      return { ok: false, error: 'Invalid credential submission.' }
    }
    return connectorSetupHost.completeSecretCapture({
      connectorId: r.connectorId,
      mode: r.mode,
      ...(isText(r.targetAccountId) && { targetAccountId: r.targetAccountId }),
      ...(isText(r.identity) && { identity: r.identity }),
      rawSecret: r.rawSecret
    })
  })
  ipcMain.handle(
    CH.connectors.listSetupSessions,
    () => connectorSetupHost?.listSetupSessions() ?? []
  )
  ipcMain.handle(CH.connectors.listPasteAsks, () => connectorSetupHost?.listPasteAsks() ?? [])
  ipcMain.handle(
    CH.connectors.submitPasteAsk,
    (_e, askId: unknown, rawSecret: unknown, identity: unknown) =>
      connectorSetupHost && isText(askId) && typeof rawSecret === 'string'
        ? connectorSetupHost.submitPasteAsk(
            askId,
            rawSecret,
            isText(identity) ? identity : undefined
          )
        : { ok: false, error: 'Invalid credential submission.' }
  )
  ipcMain.on(CH.connectors.cancelPasteAsk, (_e, askId: unknown) => {
    if (isText(askId)) connectorSetupHost?.cancelPasteAsk(askId)
  })
  const isGitPlatform = (v: unknown): v is GitPlatform => GIT_PLATFORMS.includes(v as GitPlatform)
  ipcMain.handle(CH.gitAccounts.list, () => gitAccounts?.views() ?? [])
  const textOrNone = (v: unknown): string | undefined => (isText(v) ? v : undefined)
  ipcMain.handle(
    CH.gitAccounts.loginStart,
    (_e, platform: unknown, url: unknown, machine: unknown, again: unknown) =>
      gitAccounts && isGitPlatform(platform) && typeof url === 'string'
        ? gitAccounts.loginStart(platform, url, textOrNone(machine), textOrNone(again))
        : { ok: false, error: 'bad-url' }
  )
  ipcMain.on(CH.gitAccounts.loginCancel, () => gitAccounts?.loginCancel())
  ipcMain.on(CH.gitAccounts.loginBrowser, () => gitAccounts?.loginBrowser())
  ipcMain.handle(CH.gitAccounts.addToken, (_e, add: Partial<GitTokenAdd> | undefined) =>
    gitAccounts && isGitPlatform(add?.platform) && isText(add.token) && typeof add.url === 'string'
      ? gitAccounts.addToken({
          platform: add.platform,
          url: add.url,
          token: add.token.trim(),
          ...(typeof add.username === 'string' && { username: add.username }),
          ...(textOrNone(add.machine) && { machine: add.machine }),
          ...(textOrNone(add.again) && { again: add.again })
        })
      : { ok: false, error: 'rejected' }
  )
  ipcMain.handle(CH.gitAccounts.remove, (_e, id: unknown, machine: unknown, anyway: unknown) =>
    isText(id) ? gitAccounts?.remove(id, textOrNone(machine), anyway === true) : undefined
  )
  ipcMain.handle(CH.gitAccounts.makeDefault, (_e, id: unknown, machine: unknown) =>
    isText(id) ? gitAccounts?.makeDefault(id, textOrNone(machine)) : undefined
  )
  ipcMain.handle(CH.gitAccounts.check, () => gitAccounts?.checkAll())
  ipcMain.handle(CH.gitAccounts.pick, (_e, wsPath: unknown, id: unknown) =>
    isText(wsPath) && (id === null || isText(id))
      ? gitAccounts?.pick(wsPath, id).then(() => void freshness?.fetchNow(wsPath))
      : undefined
  )
  ipcMain.handle(CH.gitAccounts.suggest, (_e, wsPath: unknown, network: unknown) =>
    isText(wsPath) && gitAccounts ? gitAccounts.suggest(wsPath, network === true) : { kind: 'none' }
  )
  ipcMain.handle(CH.gitAccounts.dismiss, (_e, wsPath: unknown) =>
    isText(wsPath) ? gitAccounts?.dismiss(wsPath) : undefined
  )
  ipcMain.handle(CH.gitAccounts.makeSshKey, async (_e, wsPath: unknown) => {
    const problem = isText(wsPath) && (await gitAccounts?.makeSshKey(wsPath))
    if (problem) sendToRenderer(CH.toast.show, problem)
  })
  ipcMain.handle(CH.gitAccounts.checkSshKey, async (_e, wsPath: unknown) => {
    const problem = isText(wsPath) && (await gitAccounts?.checkSshKey(wsPath))
    if (problem) sendToRenderer(CH.toast.show, problem)
  })
  ipcMain.handle(CH.project.create, (_e, parent: unknown, name: unknown) =>
    typeof parent === 'string' && parent && typeof name === 'string'
      ? createProject(hosts.of(parent), parent, name, addWorkspacePath)
      : { ok: false, reason: 'Pick a folder.' }
  )
  ipcMain.handle(CH.workspace.remove, (_e, p: string) => {
    const marked = markedSessionsOf(p)
    const owed = owedSessionsOf(p)
    const r = workspaceMgr?.remove(p)
    if (r?.removed) {
      cronRunner?.removeWorkspace(p)
      if (connectorInbox) connectorInbox.removeWorkspaceBindings(p)
      else connectorAccounts?.removeWorkspaceBindings(p)
      for (const id of marked) attention.clearSession(id)
      for (const id of owed) nudge.forgetSession(id)
    }
    return r
  })
  ipcMain.handle(CH.workspace.removeConfirmed, async (_e, p: string) => {
    await sessionBackends.beforeWorkspaceRemoved(p)
    const marked = markedSessionsOf(p)
    const owed = owedSessionsOf(p)
    workspaceMgr?.removeConfirmed(p)
    cronRunner?.removeWorkspace(p)
    if (connectorInbox) connectorInbox.removeWorkspaceBindings(p)
    else connectorAccounts?.removeWorkspaceBindings(p)
    for (const id of marked) attention.clearSession(id)
    for (const id of owed) nudge.forgetSession(id)
  })
  ipcMain.handle(CH.palette.savePicture, (_e, dataUrl: unknown) =>
    typeof dataUrl === 'string' ? savePastedPicture(dataUrl) : null
  )
  ipcMain.handle(CH.workspace.move, (_e, p: string, before: string | null) =>
    workspaceMgr?.move(p, before)
  )
  ipcMain.handle(CH.workspace.rows, async () => {
    await workspaceMgr?.firstScan
    return workspaceMgr?.rows() ?? []
  })
  ipcMain.handle(CH.workspace.discover, () => workspaceMgr?.discover() ?? [])
  ipcMain.handle(CH.workspace.fetchFreshness, (_e, p: string) => freshness?.fetchNow(p) ?? null)
  ipcMain.handle(
    CH.workspace.pull,
    (_e, p: string, expect: { branch: string; head: string }) =>
      freshness?.pull(p, expect) ?? { ok: false, reason: 'state changed' }
  )

  ipcMain.handle(CH.workspace.historyRows, (_e, p: string, opts?: { quiet: boolean }) =>
    sessionBackends.historyRows(p, opts?.quiet ? () => {} : historyPartlyUnread)
  )

  const usageCache = new UsageCache({
    cacheFile: () => path.join(app.getPath('userData'), 'usage-cache-4.json'),
    scanner: () => contentHashOf(usageScanProgram()),
    listFiles: async () => {
      await workspaceMgr?.firstScan
      return usageFilesOf(
        agentsMain.inListOrder(),
        (workspaceMgr?.remoteTargets() ?? []).map(({ host }) => host)
      )
    },
    stat: statOf,
    scan: (files, scanned, ended) => {
      // PLATFORM§4
      const worker = new Worker(usageScanProgram(), { workerData: { files } })
      worker.on('message', (file: ScannedFile) => scanned(file))
      worker.on('error', (error) => console.error('[koloft] usage read failed', error))
      worker.once('exit', ended)
    },
    agents: () => agentsMain.inListOrder(),
    changed: (read) => sendToRenderer(CH.usage.changed, read)
  })
  ipcMain.handle(CH.usage.read, () => usageCache.read())

  ipcMain.on(CH.app.isDev, (e) => {
    e.returnValue = !app.isPackaged
  })

  ipcMain.on(CH.app.quitApproved, (_e, sessionsRunOn: unknown) => {
    clearQuitFallback()
    approveAndRun(() => app.quit(), typeof sessionsRunOn === 'boolean' ? sessionsRunOn : undefined)
  })
  ipcMain.on(CH.app.openLoginItems, () => void leaveForOS(LOGIN_ITEMS_PAGE, 'url'))
  ipcMain.on(CH.app.quitHeld, () => {
    clearQuitFallback()
    resetQuitGuard()
    if (!mainWindow || mainWindow.isDestroyed() || !hiddenByClose) return
    showMainWindow(mainWindow)
    if (!OFF_SCREEN_TEST) app.focus({ steal: true })
  })
  ipcMain.on(CH.app.quitDeclined, () => {
    macBeganToShutDownAt = -Infinity
    clearQuitFallback()
    declineQuit()
  })

  ipcMain.on(CH.shortcut.window, (e, cmd: WindowCommand) => applyWindowCommand(e.sender, cmd))

  ipcMain.handle(CH.git.commit, (_e, root: unknown, message: unknown) => {
    if (typeof root !== 'string' || !root || typeof message !== 'string') return BAD_GIT_STEP
    const host = hosts.of(root)
    return commitAll((args, network) => host.gitRun(root, args, network), message)
  })
  ipcMain.handle(CH.git.push, async (_e, root: unknown) => {
    if (typeof root !== 'string' || !root) return BAD_GIT_STEP
    const host = hosts.of(root)
    const remote = await host.github.pushRemote(root)
    return pushBranch((args, network) => host.gitRun(root, args, network), remote)
  })
  ipcMain.handle(CH.git.readiness, async (_e, root: unknown) => {
    if (typeof root !== 'string' || !root) return null
    const host = hosts.of(root)
    const remote = await host.github.pushRemote(root)
    return readReadiness((args) => host.gitRun(root, args), remote)
  })
  ipcMain.handle(CH.window.isFullScreen, () => mainWindow?.isFullScreen() ?? false)

  ipcMain.handle(CH.workspace.pickFolder, async () => {
    const stub = process.env.KOLOFT_FILE_DIALOG_FILE
    if (stub) return takeStubbedDialogPick(stub)
    if (!mainWindow) return null
    const res = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] })
    if (res.canceled || res.filePaths.length === 0) return null
    return res.filePaths[0]
  })

  ipcMain.on(CH.os.open, (_e, p: string) => {
    if (typeof p === 'string' && p) hosts.of(p).osOpen(p)
  })
  ipcMain.on(CH.os.reveal, (_e, p: string) => {
    if (typeof p === 'string' && p) hosts.of(p).reveal(p)
  })

  ipcMain.on(CH.app.home, (e) => {
    try {
      e.returnValue = fs.realpathSync(os.homedir())
    } catch {
      e.returnValue = os.homedir()
    }
  })
}

const sessionSearch = new SessionSearch({
  agents: () => agentsMain.inListOrder(),
  workspaces: () => workspaceMgr?.pinnedPathList() ?? [],
  hidden: (id) => sessionBackends.isKoloftsOwnSession(id),
  send: (found) => pushToSessions.searchHits(found)
})

async function sessionPorts(tabId: string): Promise<ListeningPort[] | null> {
  const tags = [
    ...tabIdsOf(tabId),
    ...ptyMgr
      .list()
      .filter((h) => h.util && h.alive && h.ownerTabId === tabId)
      .map((h) => h.id)
  ]
  const machine = machineOfTab(tabId)
  if (!machine) return parseSessionPorts(await scanPortsHere(tags))
  const tmuxName = sessionBackends.tmuxOfTab(tabId) ?? ''
  await loginEnvReady()
  return parseSessionPorts(await scanPortsOnMachine(machine, tags, tmuxName, remoteControlDir))
}

const startedPlugins: PluginsStarted = startPlugins(
  PLUGINS,
  PLUGIN_STARTS,
  { commands, moments, ipc: pluginIpc },
  {
    sessions: {
      runtime: runtimeDeps,
      backendLifecycle,
      backendHooks,
      startedSessionsFile,
      nudge: nudgeDeps,
      onlyWaiting: onlyWaitingDeps,
      slash: slashDeps,
      sleepers: sleepersDeps,
      sessionSync: sessionSyncDeps,
      attention: attentionDeps,
      session: sessionDeps,
      eachTurn: {
        askBeforeAsksAreMade: showAskOnItsRow
      },
      commands: sessionsCommands,
      projectSettings: {
        saved: () => loadSettings().projectSettingsAnswers,
        save: (projectSettingsAnswers) => {
          commitSettings({ projectSettingsAnswers })
          workspaceMgr?.restampLive()
        },
        projectOf: (workspace) => {
          const key = projectInfoOnHost(workspace).root
          return { key, name: basename(key) }
        }
      },
      eachState: {
        attention: {
          stateChanged: ({ tabId, prev, next }) => {
            followItsAsk(tabId)
            attention.onStatusChange(
              tabId,
              prev,
              next,
              attentionSubjectOf(tabId),
              runtime.failedTurn(tabId)
            )
          }
        }
      },
      channels: {
        noteActivity: (tabId) => runtime.noteActivity(tabId),
        listedAndNotClosing: async (id) => {
          await workspaceMgr?.firstScan
          await closingNow.get(id)?.catch(() => false)
          await tabStopEnded(id)
        },
        installed: installedBackends,
        mayResumeByHand: mayReopenByHand,
        installTool,
        list: allSessions,
        staysOpenInATab,
        archive: archiveSession,
        setResident: (id, on) => workspaceMgr?.setResident(id, on),
        killTab: (tabId) => killTabPty(tabId),
        endOnTheMachine: async (id) => {
          const host = workspaceMgr?.machineRunningWithNoTab(id)
          if (!host || !machineReach.connected(host)) return { ok: false, ownerToldWhy: false }
          if (await sessionBackends.endOnTheMachine(host, id))
            return { ok: false, ownerToldWhy: true }
          const gone = await sessionBackends.waitGoneFromTheMachine(host, id, machineReach)
          return { ok: gone === 'gone', ownerToldWhy: false }
        },
        closingLoses: async (id, tabId) => {
          const found = closableInTab(id, tabId)
          if (typeof found === 'string') return [found]
          return whatClosingWouldLose(
            found,
            undefined,
            Date.now() + A_REMOVAL_UNDER_WAY_IS_WAITED_FOR_MS
          )
        },
        closeFully: async (id, tabId) => {
          const found = closableInTab(id, tabId)
          if (typeof found === 'string') return tellTheOwner(found)
          const left = await whatClosingWouldLose(
            found,
            undefined,
            Date.now() + A_REMOVAL_UNDER_WAY_IS_WAITED_FOR_MS
          )
          if (left.length)
            return tellTheOwner(
              `Koloft did not close ${found.title}: closing it now would lose this.\n${left.join('\n')}`
            )
          await closeOrTell(found, tellTheOwner)
        },
        leftovers: () => leftovers,
        stopLeftover: async (sessionId, pid) => {
          const stopped = await stopLeftover(sessionId, pid)
          await refreshLeftovers()
          return stopped
        },
        stopBackground: (tabId, itemId) => sessionBackends.stopBackground(tabId, itemId),
        stopInBackground: (sessionId) => sessionBackends.stopInBackground(sessionId),
        ports: sessionPorts,
        search: (searchId, term) => sessionSearch.start(searchId, term),
        attention: () => attention.list(),
        clearAttention: (tabId) => attention.clear(tabId),
        afterResumeFirstPrompt: (tabId, prompt) => void sendFirstPromptAfterResume(tabId, prompt),
        pagesWaiting: pagesWaitOnTheOwner,
        lookedAt: (tabId) => {
          uiActiveTabId = tabId
          lastTabTheOwnerLookedAt = tabId ?? lastTabTheOwnerLookedAt
          guard?.lookedAtChanged()
          if (tabId) runtime.noteActivity(tabId)
          if (tabId) void askAgainIfKoloftClosedItsQuestion(sleepers.liveTabOf(tabId))
          ownerSeesTheTabTheyWatch()
          rememberOpenTabs()
        },
        readDefaults: async (workspacePath) => ({
          defaults: await defaultsOfProjects.read(workspacePath)
        }),
        writeDefaults: (workspacePath, raw) =>
          defaultsOfProjects.write(workspacePath, (saved) =>
            savedFromTheDialog(saved, raw, Date.now())
          ),
        saveEveryWorkspace: (text, opened) => {
          const saved = everyWorkspaceSavedByTheOwner(
            everyWorkspaceVersions(),
            text,
            opened,
            Date.now()
          )
          if (!saved.ok) return saved
          saveEveryWorkspaceVersions(saved.versions)
          return { ok: true }
        },
        worktrees: async (p) => {
          const host = parseRemoteKey(p)?.host
          if (host) await remoteSync?.gitNow(host)
          return (await workspaceMgr?.worktrees(p)) ?? []
        },
        dirExistsOrThrow: (dir) => hosts.of(dir).dirExistsOrThrow(dir)
      }
    },
    workbench: {
      pages: workbenchPages,
      commands: workbenchCommands,
      readerDocs: workbenchReaderDocs,
      channels: {
        files: (p) => hosts.of(p),
        previewProblem: (view) => previewProblems.of(view),
        base: sanitizeBase,
        notesFile: notesFileOfScope,
        pickFile: async () => {
          const stub = process.env.KOLOFT_FILE_DIALOG_FILE
          if (stub) return takeStubbedDialogPick(stub)
          if (!mainWindow) return null
          const res = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'] })
          if (res.canceled || res.filePaths.length === 0) return null
          return res.filePaths[0]
        },
        state: (sessionId) => workspaceMgr?.workbenchState(sessionId),
        setState: (sessionId, state) => {
          if (!workspaceMgr) return
          workspaceMgr.setWorkbenchState(
            sessionId,
            sanitizeSessionWorkbench(
              state,
              isWorkspaceWorkbenchKey(sessionId)
                ? WORKSPACE_WORKBENCH_STARTS_OPEN_WHATEVER_THE_SESSION_DEFAULT
                : workspaceMgr.defaultOpen()
            )
          )
        },
        setAvailable: setWorkbenchAvailable,
        setFindAvailable,
        setSaveAvailable,
        setDirtyTabs: (ids) => {
          dirtyTabIds.clear()
          for (const id of ids) dirtyTabIds.add(id)
        }
      }
    },
    'browser-control': { cdpOps: browserControlOps },
    butler: {
      helperRole: () => helperRoleOf(loadSettings().butler),
      eachTurn: { butlerTabChanged: syncAnswerable },
      channels: {
        open: async () =>
          (await mayOpenTheButlerByHand({}))
            ? (butler?.open() ?? { ok: false, error: STILL_STARTING })
            : { ok: false, error: START_CALLED_OFF },
        startFresh: async () =>
          (await mayOpenTheButlerByHand({ fresh: true }))
            ? (butler?.startFresh() ?? { ok: false, error: STILL_STARTING })
            : { ok: false, error: START_CALLED_OFF },
        fromPalette: handFromPalette,
        butler: () => loadSettings().butler,
        save: (butler) => {
          commitSettings({ butler })
        }
      }
    },
    inbox: inboxDeps,
    'scheduled-tasks': {
      command: cronCommand,
      channels: {
        skills: (workspacePath, backend) =>
          hosts.of(workspacePath).listSkills(workspacePath, backend),
        trusted: (workspacePath, backend) => sessionBackends.trustsFolder(backend, workspacePath)
      }
    },
    github: {
      main: githubMain,
      prWorktree: async (root, pr, branch) => {
        if (!GIT_REF_RE.test(branch)) return BAD_GIT_STEP
        const host = hosts.of(root)
        const r = await addPrWorktree(
          (args, network) => host.gitRun(root, args, network),
          (await host.github.placeOf(root, true)).remote,
          pr,
          branch
        )
        if (r.ok) await copyWorktreeIncludes(worktreeHomeRoot(r.dir)!, r.dir, hosts.machineOf(root))
        return r
      }
    },
    discord: {
      butlerSide,
      copyToPhone: {
        butlerName: butlerNameNow,
        machineOf: machineOfTab,
        readBytes: (file) => hosts.of(file).readBytes(file),
        fileDiff: (file) => hosts.of(file).gitFileDiff(file)
      },
      rooms: {
        isButler: isButlerNow,
        butlerFolder: butlerFolderNow
      },
      eachTurn: {
        noTurnsYet: async (key) => !(await sessionBackends.turns(key, 1).catch(() => [])).length,
        pendingAskOf,
        askUnreadablySoon
      },
      stillStarting: STILL_STARTING,
      token: { read: discordTokenRead, write: discordTokenWrite },
      pluginsOn: () => loadSettings().pluginsOn,
      setPluginsOn: (pluginsOn) => commitSettings({ pluginsOn }),
      syncAnswerable,
      rowsChanged: () => workspaceMgr?.refresh(),
      tabIds: () => ptyMgr.list().map(({ id }) => id),
      sessionsThatRanOnAreBack,
      askAHelper: async (prompt, ownerWords) =>
        (await mayOpenTheButlerByHand({ helperOn: discordHelperBackend }))
          ? startHelper((butler) => ({
              prompt,
              ownerWords,
              backend: discordHelperBackend(butler.backendId),
              permission: ownersPermission()
            }))
          : { ok: false, error: START_CALLED_OFF },
      pages: guestPagesOf,
      relayAttached: (tabId) => relayAttached(tabId),
      butlerName: butlerNameNow,
      butlerRecipient,
      typeWhenIdle: (target, command, to) => slash.typeWhenIdle(target, command, to),
      alive: (tabId) => !!ptyMgr.get(tabId)?.alive,
      liveTabOfKeys: (keys) =>
        allSessions().find((s) => s.alive && keys.includes(s.sessionId))?.tabId,
      rowOfKey,
      resume: (row) => sessionDeps.resume(row),
      findRow: (ref) => findSessionRow(sessionDeps, ref),
      backendOf: (tabId) => backendIdOf(ptyMgr.get(tabId)?.kind),
      nameOf: (tabId, backend) => sessionOfTab(tabId)?.title || `${BACKEND_LABEL[backend]} session`,
      workspaceOf: (tabId) => sessionBackends.workspaceOfTab(tabId),
      turns: (key, n) => sessionBackends.turns(key, n),
      status: (tabId) => runtime.statusOf(tabId),
      asksTheOwner,
      failedTurn: (tabId) => runtime.failedTurn(tabId)
    },
    todo: todoCommand,
    passwords: {
      secretCommand,
      pageCommand
    },
    gmail: { inboxSettings: () => loadSettings().gmailInbox }
  }
)
const {
  webPages,
  sitePermissions,
  pageDialogs,
  pageRouting,
  pageTools,
  popupTabs,
  pagesInUse,
  pushOpenRequest,
  pushToPages,
  readerDocs,
  setUpBrowserPartition,
  setUpExtensions,
  compositionDone,
  userIsComposing,
  fileNotFoundHtml,
  HTML_HEADERS
} = startedPlugins.workbench
const {
  cdpOps,
  cdpEnvDir,
  guestDrivenFromAnotherMachine,
  notePageOpenedForAMachine,
  originDrivenFromAnotherMachine,
  relayAttached,
  relayClientEvicted,
  relayEndpoint,
  relayEndpointOnMachine,
  relayTabRebound,
  renewRelayEndpointOnMachine,
  sessionDrivingGuest,
  setRelayEnabled,
  startRelay,
  writeRelayEnv
} = startedPlugins['browser-control']
const {
  runtime,
  sessionBackends,
  subscribeTabSubsystems,
  startedSessions,
  endedSessions,
  nudge,
  onlyWaiting,
  slash,
  tabLifecycle,
  sleepers,
  sessionSync,
  attention,
  buildAsks: buildSessionAsks,
  buildInstructionAsks,
  projectSettingsAsks,
  buildHandOver,
  buildWorkspaces,
  sessionCommand,
  pushToSessions,
  A_HELPER_HAS_IT,
  everyWorkspaceBlock,
  ownerPartsOf,
  everyWorkspaceSavedByTheOwner,
  forgetAssistMarkers,
  localNotice,
  noteSent,
  opensAsOnlyKoloftSends,
  noticeFile,
  pruneStale,
  setupHooks,
  resolveWorkspace,
  anotherSessionIn,
  closingTree,
  commitsOnlyAGoneTreeHolds,
  leftText,
  machineUnreachable,
  removeTree,
  stillOpenIn,
  tidyBranchesOfAGoneTree,
  tidyTree,
  whatIsLeft,
  envMs,
  worktreeNameForTask,
  A_REMOVAL_UNDER_WAY_IS_WAITED_FOR_MS,
  findSessionRow,
  toCaller,
  waitsOnItsOwnBackground,
  waitsOnOtherWork,
  savedFromTheDialog,
  workspaceBlock,
  scratchRootsAround,
  sessionsChangedIn
} = startedPlugins.sessions
const { TODO_NEWS } = startedPlugins.todo
const {
  service: inboxService,
  rekeySessionLink,
  conversationReplaced,
  openHighCount,
  focusCard,
  flushInbox
} = startedPlugins.inbox
openHighInboxCount = openHighCount
focusInboxCard = focusCard
startedPlugins.sessions.connectInbox(inboxService)
const { buildRunner: buildCronRunner, stop: stopScheduledTasks } = startedPlugins['scheduled-tasks']
const {
  buildAsks: buildSecretAsks,
  writeSudoShimsWhereAnyTerminalIsTheOwners,
  writeAgentToolsSudoShims,
  sudoShimFilesForTheMachine
} = startedPlugins.passwords
const { buildButler } = startedPlugins.butler
const {
  channels: {
    roomOf: roomOfTab,
    askChannelOf: askChannelOfTab,
    phoneChannelOf,
    turnTakenOnDiscord
  },
  buildDiscordBinding,
  buildDiscordLink,
  buildRooms,
  buildAwayRooms,
  buildOldThreads,
  buildButlerTyping,
  buildAskButtons,
  buildSecretCards,
  buildInstructionCards,
  buildWriteCards,
  buildInteractions,
  buildDiscordRelay,
  discordBinding,
  discordRelay,
  discordRooms,
  awayRooms,
  instructionCards,
  writeCards,
  stopDiscordLink,
  discordOn,
  startDiscord,
  followDiscordSwitch,
  discordConnected,
  hasButlerChannel,
  postInboxHighCard,
  commandIntoButler,
  roomNoteOfKey,
  withoutTheRelayTag,
  shotSession,
  machineOfShotPage,
  onShotPageGone,
  shootHtml
} = startedPlugins.discord
hasDiscordButlerChannel = hasButlerChannel
postDiscordInboxHighCard = postInboxHighCard
const testedVersions = new TestedVersions({
  ...whereTheListIs(app.isPackaged),
  savedIn: path.join(app.getPath('userData'), 'agent-versions.txt'),
  koloftVersion: app.getVersion()
})
const startedAgents: StartedAgent[] = AGENT_STARTS.map((start) =>
  start({
    userData: app.getPath('userData'),
    appVersion: app.getVersion(),
    testedVersions,
    isTurnedOn: (backend) => loadSettings().sessionMethods.enabled[backend],
    homeAccounts: homeAccountsDeps,
    keychainRead,
    keychainWrite,
    isGitCheckout: isGitCheckoutAsync,
    keptPickOf: (backend, sessionId) => sessionOwnPicks?.of(backend, sessionId),
    listedModels: modelsOfTheAccounts.ofOneAccount,
    oneShotsEnded,
    runtime,
    pty: ptyMgr,
    pushAccounts,
    notifyExpired,
    signInChanged: (progress) => agentsMain.signInChanged(progress),
    loginEnvReady,
    cronTestMs,
    setupLine: () => setupLine(),
    installStarted,
    installTabOf,
    signInsWithoutATab,
    dialogClosed: (tabId) => announceNow(DIALOG_CLOSED, tabId)
  })
)
for (const agent of startedAgents) agentsMain.register(agent.main)
