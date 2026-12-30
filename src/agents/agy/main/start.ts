import path from 'path'
import type { OneShotTarget } from '@core/agent/agentsMain'
import type { ModelOnAccounts } from '@shared/types'
import { accountsWithItsModel, modelOnTheAccount } from '@agents/kit/main/homeAccountPicker'
import type { StartAgent } from '../../../main/agentServices'
import { listAccounts } from '../../../main/accounts'
import { watchHistoryOf } from '../../../main/historyWatch'
import {
  agyAccountEnv,
  agyHomeAccounts,
  endAgyOneShots,
  oneShotAgyHome,
  quotaAModelDrawsOn
} from './agyAccounts'
import { relistWhenSessionNamesChange } from '@agents/kit/main/sessionNamesOnTheMachine'
import { AGY_HISTORY_STORE, ownersGeminiDir } from './agyStore'
import { agyConversationNamesHeartbeat, mirrorAgyGemini } from './agyMirror'
import { agyCatalog } from './agyCatalog'
import { agyTools } from './agyShim'
import { agyMachinePackage } from './agyMachinePackage'
import { agySearch, agyUsage } from './agyUsage'
import { AgySessions } from './agySessions'
import { agyBackend } from './backend'
import { AGY_INSTALLER_URL } from '../shared/agyInstaller'

export const start: StartAgent = (koloft) => {
  const { userData, testedVersions } = koloft
  let sessions: AgySessions | null = null
  const oneShotsDir = path.join(userData, 'agy-one-shots')
  const ownersGemini = (): string => ownersGeminiDir(sessions?.defaultEnv ?? process.env)
  const accounts = agyHomeAccounts({
    ...koloft.homeAccounts,
    keychainRead: koloft.keychainRead,
    keychainWrite: koloft.keychainWrite,
    ownersGemini,
    agySessions: () => sessions
  })
  const { agyPicker, agyHomeFor, agyApiKeyOf, pickAgyHome, agyBinary } = accounts
  testedVersions.afterEachRead(
    (listChanged) => void sessions?.followTheTestedVersions(listChanged, koloft.isTurnedOn('agy'))
  )

  // AGY§6 AGY§20
  async function oneShotTarget(
    model: string | undefined,
    onAccounts: ModelOnAccounts
  ): Promise<OneShotTarget | null> {
    const picked = agyPicker.pick(
      koloft.homeAccounts.accountViews(),
      undefined,
      [],
      quotaAModelDrawsOn(model),
      accountsWithItsModel(onAccounts)
    )
    return picked
      ? oneShotTargetOn(picked.name, modelOnTheAccount(model, onAccounts, picked.name))
      : null
  }

  // AGY§6 AGY§20
  async function oneShotTargetOn(account: string, model?: string): Promise<OneShotTarget | null> {
    const binary = await agyBinary()
    if (!binary) return null
    const apiKey = await agyApiKeyOf(account)
    if (koloft.oneShotsEnded()) return null
    const shot = oneShotAgyHome(agyHomeFor(account), oneShotsDir, !!apiKey)
    return {
      binary,
      env: { ...sessions?.defaultEnv, ...agyAccountEnv(apiKey) },
      args: [`--gemini_dir=${shot.dir}`],
      model,
      done: shot.done
    }
  }

  return {
    main: {
      id: 'agy',
      // AGY§3
      installCommand: () => `curl -fsSL ${AGY_INSTALLER_URL} | bash`,
      oneShotTarget,
      catalog: agyCatalog(ownersGemini, koloft.isGitCheckout, oneShotTargetOn),
      tools: agyTools,
      machinePackage: agyMachinePackage,
      heartbeat: agyConversationNamesHeartbeat,
      accounts: accounts.accounts,
      usage: agyUsage(
        () => sessions,
        ownersGemini,
        () => userData
      ),
      search: agySearch(() => sessions),
      tabFilesItsStoppedJobsStartFrom: () => [],
      terminalSaid: () => {},
      terminalEnded: () => {},
      machineChanged: () => {},
      heartbeatAnswered: relistWhenSessionNamesChange({
        heartbeat: agyConversationNamesHeartbeat,
        settleMs: AGY_HISTORY_STORE.settleMs,
        relist: async (host) => ((await sessions?.relistMachine(host)) ?? true) === true
      })
    },
    appReady: () => endAgyOneShots(oneShotsDir),
    sessions: (k) => {
      const { machines } = k
      const built = new AgySessions(path.join(userData, 'agy-sessions.json'), {
        ...k.stored,
        changed: () => {
          k.stored.changed()
          sessions?.noteFactsForTheNextKoloft()
        },
        remote: {
          ...machines,
          mirrorGemini: (host) => mirrorAgyGemini(userData, host),
          nextPull: (host) => {
            const pulled = machines.nextPull(host)
            machines.pokeNow(host)
            return pulled
          }
        },
        leftWorktree: (resource) => k.removeUntouchedWorktree('agy', resource),
        openShimRoot: path.join(userData, 'agy-open'),
        userData,
        testedVersions,
        scriptsDir: path.join(userData, 'agy-scripts'),
        ownersGemini,
        accountNames: () => listAccounts().flatMap((a) => (a.kind === 'agy-home' ? [a.name] : [])),
        keepSkillsIn: k.keepSkillsIn,
        docsWritingOn: k.docsWritingOn,
        pickHome: pickAgyHome,
        apiKeyOf: agyApiKeyOf,
        keptPickOf: (key) => koloft.keptPickOf('agy', key),
        listedModels: (account) => koloft.listedModels('agy', account),
        builtInStatusLine: k.builtInStatusLine,
        skipPermissions: k.skipPermissions,
        assistOf: k.assistOf,
        browserEndpoint: k.browserEndpoint,
        playwrightBin: k.playwrightBin,
        startToolShim: k.startToolShim,
        screenLines: k.screenLines,
        fallbackBin: k.fallbackBin,
        gitBin: k.gitBin,
        agent: k.agentTools,
        gitAccounts: k.gitAccounts
      })
      sessions = built
      return {
        backend: agyBackend(built, k.resumeProbes, k.machineProbes, k.leftBehind),
        registered: () => {
          void built
            .availability()
            .then(() => built.refreshHistory())
            .catch((error) => k.stored.error(String(error)))
          void watchHistoryOf(built).catch(() => undefined)
        }
      }
    },
    workspacesBuilt: () => {},
    workspacesRescanned: () => {},
    quitting: () => endAgyOneShots(oneShotsDir)
  }
}
