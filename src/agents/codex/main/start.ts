import path from 'path'
import { ASKS_NOTHING_IN_THE_HEARTBEAT } from '@core/agent/agentsMain'
import type { StartAgent } from '../../../main/agentServices'
import { watchHistoryOf } from '../../../main/historyWatch'
import { codexMachineInstance, codexMachinePackage } from './codexMachine'
import { codexConfigFile } from './codexTrust'
import { codexHomeAccounts, codexHomeOf, codexHomes, prepareCodexHome } from './codexAccounts'
import { codexCatalog } from './codexCatalog'
import { codexTools } from './codexShim'
import { codexSearch, codexUsage } from './codexUsage'
import { CodexSessions } from './codexSessions'
import { writeCodexReplyLanguageScript } from './codexHooks'
import { codexBackend } from './backend'

const leavesNothingToCleanUp = (): void => {}

export const start: StartAgent = (koloft) => {
  const { userData } = koloft
  let sessions: CodexSessions | null = null
  let replyLanguageScript = ''
  const sharedConfig = (): string => codexConfigFile(sessions?.defaultEnv)
  const accounts = codexHomeAccounts({
    ...koloft.homeAccounts,
    codexSharedConfig: sharedConfig,
    codexSessions: () => sessions
  })
  const { pickCodexHome } = accounts

  return {
    main: {
      id: 'codex',
      oneShotTarget: async () => {
        const picked = pickCodexHome()
        if (!picked || !sessions || !(await sessions.availability()).available) return null
        const binary = sessions.cliBinary
        if (!binary) return null
        const env = { ...sessions.defaultEnv, CODEX_HOME: picked.home }
        return { binary, env, done: leavesNothingToCleanUp }
      },
      catalog: codexCatalog(sharedConfig, accounts.listedModels),
      tools: codexTools,
      machinePackage: codexMachinePackage,
      heartbeat: ASKS_NOTHING_IN_THE_HEARTBEAT,
      accounts: accounts.accounts,
      usage: codexUsage(
        () => sessions,
        () => path.dirname(sharedConfig()),
        () => userData
      ),
      search: codexSearch(() => sessions),
      terminalSaid: () => {},
      terminalEnded: () => {},
      hookSettingsInAnyTab: () => undefined,
      machineChanged: () => {},
      toolShellsOnMachineSaid: () => {}
    },
    appReady: ({ hookDir }) => {
      replyLanguageScript = writeCodexReplyLanguageScript(hookDir)
    },
    sessions: (k) => {
      const { machines } = k
      const built = new CodexSessions(path.join(userData, 'sessions.json'), {
        ...k.stored,
        machine: {
          instance: codexMachineInstance(userData),
          machine: machines.machine,
          keyed: machines.keyed,
          mirrorDir: machines.mirrorDir,
          nextPull: machines.nextPull
        },
        leftWorktree: (resource) => k.removeUntouchedWorktree('codex', resource),
        pickHome: pickCodexHome,
        homeOf: (sessionId) => {
          const name = koloft.homeAccounts.sessionAccounts()?.of('codex', sessionId)
          return name && codexHomeOf(userData, name)
        },
        assistOf: k.assistOf,
        skipPermissions: k.skipPermissions,
        replyLanguageScript: () => replyLanguageScript,
        builtInStatusLine: () => !!k.builtInStatusLine(),
        browserEndpoint: k.browserEndpoint,
        openShimRoot: path.join(userData, 'codex-open'),
        playwrightBin: k.playwrightBin,
        startToolShim: k.startToolShim,
        fallbackBin: k.fallbackBin,
        gitBin: k.gitBin,
        docsSkillsFolder: k.docsSkillsFolder,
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
          k.screenLines
        ),
        registered: () => {
          void built
            .availability()
            .then((codex) => {
              if (!codex.available) return
              // CODEX§15
              for (const home of codexHomes(userData)) prepareCodexHome(home, sharedConfig())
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
