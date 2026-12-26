import { hasUsableAccount } from '@shared/accountUsage'
import { listAccounts } from '../../../main/accounts'
import type { SessionBackend } from '@core/agent/sessionBackends'
import type { CodexSessions } from './codexSessions'
import type { ResumeProbes } from '../../../main/resumePlan'
import { storedBackend } from '@agents/kit/main/stored'
import { codexShowsAPanelOnItsScreen } from '../shared/inputBox'
import { codexMessages, type CodexMessageDeps } from './codexMessages'
import { storedAgentAsks } from '@agents/kit/main/keyAnswers'
import { CODEX_ANSWER_KEYS } from './codexAsk'

export function codexBackend(
  sessions: CodexSessions,
  resumeProbes: ResumeProbes,
  machineProbes: (cwd: string) => ResumeProbes,
  noteKoloftSent: CodexMessageDeps['noteKoloftSent'],
  screenLines: (tabId: string) => Promise<string[] | undefined>,
  leftBehind: (sessionId: string) => boolean
): SessionBackend {
  return storedBackend(
    sessions,
    resumeProbes,
    {
      accountUsable: () => hasUsableAccount(listAccounts(), 'codex'),
      trustsFolder: (dir) => sessions.trustsFolder(dir),
      projectSettingsIn: (workspace) => sessions.projectSettingsIn(workspace),
      toldBesidesTheWorkspace: (tabId) => sessions.toldBesidesTheWorkspace(tabId),
      turns: async (key, n) => sessions.turnsOf(key, n) ?? sessions.readTurns(key, n),
      peerNames: () => async () => null,
      runningElsewhere: () => false,
      // CODEX§17
      handOverLaunch: (handOver, task) => ({ role: handOver, firstPrompt: task }),
      // CODEX§6
      worktreeExitWatch: () => undefined,
      showsAPanel: codexShowsAPanelOnItsScreen(screenLines, (tabId, lines) =>
        sessions.showsABoxNobodyWaitsFor(tabId, lines)
      ),
      takeBack: (tab) => sessions.takeBack(tab),
      queueDrained: (tabId) => sessions.queueDrained(tabId),
      stopBackground: (tabId, itemId) => sessions.stopBackground(tabId, itemId),
      ...storedAgentAsks({
        openAsk: (tabId) => sessions.openAsk(tabId),
        keys: CODEX_ANSWER_KEYS,
        // CODEX§49
        answerInPlace: (tabId, reply) => sessions.answerById(tabId, reply),
        closeQuestionsInPlace: (tabId) => sessions.closeQuestionsById(tabId),
        // CODEX§20
        askWentUnanswered: (tabId) => sessions.questionWentUnanswered(tabId),
        watchAsks: (mayHaveChanged) => sessions.watchAsks(mayHaveChanged),
        asksStill: (tabId, askId) => sessions.asksStill(tabId, askId)
      }),
      ...codexMessages({
        queue: (tabId, text, clientId) => sessions.queueMessage(tabId, text, clientId),
        noteKoloftSent
      })
    },
    leftBehind,
    machineProbes
  )
}
