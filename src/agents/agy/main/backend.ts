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
import { ESC, type AnswerKeys, type Question } from '@core/agent/ask'
import { typedPieces } from '@core/typeKeys'

// AGY§14
const ownWordsAfterTheLastOption = (q: Question, text: string): string[] => [
  String(q.options.length + 1),
  ...typedPieces(text),
  '\r'
]

// AGY§14
const ticksThenEnter = (_q: Question, picks: number[]): string[] => [...picks.map(String), '\r']

// AGY§14
export const AGY_ANSWER_KEYS: AnswerKeys = {
  yes: 'y',
  no: ESC,
  refuse: (qs) => qs.map(() => ESC),
  ticks: ticksThenEnter,
  words: ownWordsAfterTheLastOption
}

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
      ...storedAgentAsks({
        openAsk: (tabId) => sessions.openAsk(tabId),
        keys: AGY_ANSWER_KEYS,
        answerInPlace: (tabId, reply) => sessions.answer(tabId, reply),
        closeQuestionsInPlace: (tabId) => sessions.closeQuestions(tabId),
        askWentUnanswered: () => false,
        watchAsks: (mayHaveChanged) => sessions.watchAsks(mayHaveChanged),
        asksStill: () => false
      }),
      ...agyMessages((tabId, text) => sessions.deliver(tabId, text))
    },
    leftBehind,
    machineProbes
  )
}
