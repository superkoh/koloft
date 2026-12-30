import path from 'path'
import type { StartAgent } from '../../../main/agentServices'
import { watchHistoryOf } from '../../../main/historyWatch'
import { relistWhenSessionNamesChange } from '@agents/kit/main/sessionNamesOnTheMachine'
import { modelOnTheAccount } from '@agents/kit/main/homeAccountPicker'
import { codexMachineInstance, codexMachinePackage } from './codexMachine'
import { codexThreadNamesHeartbeat } from './codexMirror'
import { codexConfigFile } from './codexTrust'
import { codexHomeAccounts, codexHomeOf, codexHomes, prepareCodexHome } from './codexAccounts'
import { codexCatalog } from './codexCatalog'
import { codexTools } from './codexShim'
import { codexSearch, codexUsage } from './codexUsage'
import { CODEX_HISTORY_STORE, CodexSessions } from './codexSessions'
import { writeCodexReplyLanguageScript } from './codexHooks'
import { codexBackend } from './backend'
import { codexVersionsNow } from './codexRuntime'
import { codexInstallCommand } from '../shared/codexMinimum'

const leavesNothingToCleanUp = (): void => {}

export const start: StartAgent = (koloft) => {
  const { userData, testedVersions } = koloft
  let sessions: CodexSessions | null = null
  let replyLanguageScript = ''
  const sharedConfig = (): string => codexConfigFile(sessions?.defaultEnv)
  const accounts = codexHomeAccounts({
    ...koloft.homeAccounts,
    codexSharedConfig: sharedConfig,
    codexSessions: () => sessions
  })
  const { pickCodexHome } = accounts
  testedVersions.afterEachRead(
    (listChanged) => void sessions?.followTheTestedVersions(listChanged, koloft.isTurnedOn('codex'))
  )

  return {
    main: {
      id: 'codex',
      // CODEX§22
      installCommand: () => codexInstallCommand(codexVersionsNow(testedVersions).wanted),
      oneShotTarget: async (model, onAccounts) => {
        const picked = pickCodexHome(undefined, onAccounts)
        if (!picked || !sessions || !(await sessions.availability()).available) return null
        const binary = sessions.cliBinary
        if (!binary) return null
        const env = { ...sessions.defaultEnv, CODEX_HOME: picked.home }
        return {
          binary,
          env,
          model: modelOnTheAccount(model, onAccounts, picked.account),
          done: leavesNothingToCleanUp
        }
      },
      catalog: codexCatalog(sharedConfig, accounts.listedModelsOf),
      tools: codexTools,
      machinePackage: codexMachinePackage,
      heartbeat: codexThreadNamesHeartbeat,
      accounts: accounts.accounts,
      usage: codexUsage(
        () => sessions,
        () => path.dirname(sharedConfig()),
        () => userData
      ),
      search: codexSearch(() => sessions),
      tabFilesItsStoppedJobsStartFrom: () => [],
      terminalSaid: (tabId, data) => sessions?.terminalSaid(tabId, data),
      terminalEnded: () => {},
      machineChanged: () => {},
      heartbeatAnswered: relistWhenSessionNamesChange({
        heartbeat: codexThreadNamesHeartbeat,
        settleMs: CODEX_HISTORY_STORE.settleMs,
        relist: async (host, firstAnswer, namesAreThere) =>
          ((await sessions?.relistMachine(host, { firstAnswer, namesAreThere })) ?? true) === true
      })
    },
    appReady: ({ hookDir }) => {
      replyLanguageScript = writeCodexReplyLanguageScript(hookDir)
    },
    sessions: (k) => {
      const { machines } = k
      const built = new CodexSessions(path.join(userData, 'sessions.json'), {
        ...k.stored,
        changed: () => {
          k.stored.changed()
          sessions?.noteFactsForTheNextKoloft()
        },
        screenLines: k.screenLines,
        machine: {
          instance: codexMachineInstance(userData),
          machine: machines.machine,
          connected: machines.connected,
          keyed: machines.keyed,
          mirrorDir: machines.mirrorDir,
          nextPull: machines.nextPull
        },
        leftWorktree: (resource) => k.removeUntouchedWorktree('codex', resource),
        pickHome: pickCodexHome,
        homeOf: (sessionId) => {
          const name = koloft.homeAccounts.sessionAccounts()?.of('codex', sessionId)?.name
          return name && codexHomeOf(userData, name)
        },
        assistOf: k.assistOf,
        projectSettings: k.projectSettings,
        standingTextOf: k.standingTextOf,
        skipPermissions: k.skipPermissions,
        replyLanguageScript: () => replyLanguageScript,
        builtInStatusLine: () => !!k.builtInStatusLine(),
        browserEndpoint: k.browserEndpoint,
        openShimRoot: path.join(userData, 'codex-open'),
        userData,
        testedVersions,
        playwrightBin: k.playwrightBin,
        startToolShim: k.startToolShim,
        fallbackBin: k.fallbackBin,
        gitBin: k.gitBin,
        docsSkillsFolder: k.docsSkillsFolder,
        docsWritingOn: k.docsWritingOn,
        agent: k.agentTools,
        gitAccounts: k.gitAccounts
      })
      sessions = built
      return {
        backend: codexBackend(
          built,
          k.resumeProbes,
          k.machineProbes,
          k.noteKoloftSent,
          k.screenLines,
          k.leftBehind
        ),
        registered: () => {
          void built
            .availability()
            .then((codex) => {
              if (!codex.available) return
              // CODEX§15
              for (const home of codexHomes(userData)) {
                try {
                  prepareCodexHome(home, sharedConfig())
                } catch (error) {
                  k.stored.error(String(error))
                }
              }
              return built.refreshHistory()
            })
            .catch((error) => k.stored.error(String(error)))
          void watchHistoryOf(built).catch(() => undefined)
        }
      }
    },
    workspacesBuilt: () => {},
    workspacesRescanned: () => {},
    quitting: () => {}
  }
}
