import { hasUsableAccount } from '@shared/accountUsage'
import { listAccounts } from '../../../main/accounts'
import type { SessionBackend } from '@core/agent/sessionBackends'
import type { AgySessions } from './agySessions'
import type { ResumeProbes } from '../../../main/resumePlan'
import { storedBackend } from '@agents/kit/main/stored'
import { aCommandThenItsHandover } from './agyHooks'
import { agyMessages } from './agyMessages'
import { startsWithACommand, withHandover } from '@core/handOver'
import { storedAgentAsks } from '@agents/kit/main/keyAnswers'

// AGY§31
const COMMANDS_THAT_BEGIN_NO_TURN: ReadonlySet<string> = new Set(
  (
    'add-dir agents artifact btw changelog clear config context copy diff effort exit feedback ' +
    'fork help hooks keybindings logout mcp model new open permissions quit quota rename resume ' +
    'rewind settings skills statusline tasks theme title undo usage'
  ).split(' ')
)

export function agyBackend(
  sessions: AgySessions,
  resumeProbes: ResumeProbes,
  machineProbes: (cwd: string) => ResumeProbes,
  leftBehind: (sessionId: string) => boolean
): SessionBackend {
  const asks = storedAgentAsks({
    openAsk: (tabId) => sessions.openAsk(tabId),
    answerInPlace: (tabId, reply) => sessions.answer(tabId, reply),
    closeQuestionsInPlace: (tabId) => sessions.closeQuestions(tabId),
    askWentUnanswered: () => false,
    watchAsks: (mayHaveChanged) => sessions.watchAsks(mayHaveChanged),
    asksStill: () => false
  })
  return storedBackend(
    sessions,
    resumeProbes,
    {
      accountUsable: () => hasUsableAccount(listAccounts(), 'agy'),
      trustsFolder: (dir) => sessions.trustsFolder(dir),
      projectSettingsIn: async () => null,
      toldBesidesTheWorkspace: () => [],
      turns: (key, n) => sessions.readTurns(key, n),
      peerNames: () => async () => null,
      runningElsewhere: () => false,
      // AGY§31
      handOverLaunch: (handOver, task) => ({
        firstPrompt: startsWithACommand(task, COMMANDS_THAT_BEGIN_NO_TURN)
          ? aCommandThenItsHandover(task, handOver)
          : withHandover(handOver, task)
      }),
      // AGY§35
      worktreeExitWatch: () => undefined,
      showsAPanel: async () => undefined,
      takeBack: async (tab) => sessions.takeBack(tab),
      queueDrained: () => true,
      stopBackground: (tabId, itemId) => sessions.stopBackground(tabId, itemId),
      ...asks,
      pendingAsk: async (tabId, s) => {
        await sessions.askRead(tabId)
        return asks.pendingAsk(tabId, s)
      },
      answer: async (tabId, askId, reply, s) => {
        if (askId !== undefined) await sessions.askRead(tabId)
        return asks.answer(tabId, askId, reply, s)
      },
      ...agyMessages((tabId, text) => sessions.deliver(tabId, text))
    },
    leftBehind,
    machineProbes
  )
}
