import type { BackendId } from '@shared/types'
import type { AskPayload } from '@shared/sessionEvent'
import type { AgentAsks, AnswerKeys } from '../../../src/core/agent/ask'
import { ClaudeAsks } from '../../../src/agents/claude/main/claudeAsks'
import { CODEX_ANSWER_KEYS } from '../../../src/agents/codex/main/codexAsk'
import {
  storedAgentAsks,
  type AnsweredInPlace,
  type StoredApproval,
  type StoredQuestion
} from '../../../src/agents/kit/main/keyAnswers'
import type { AgentsWithAsks, AgentWithAsks } from '../../../src/plugins/sessions/main/sessionAsks'

export interface AskedQuestion {
  question: string
  options: { label: string; description?: string }[]
  ownWords?: true
  multiSelect?: true
}

export interface CodexQuestion {
  id: string | number
  questions: AskedQuestion[]
  shownBy?: number
}

export const stored = (q: CodexQuestion): StoredQuestion => ({
  id: q.id,
  questions: q.questions.map((x) => ({
    question: x.question,
    options: x.options,
    takesOwnWords: !!x.ownWords,
    picksSeveral: !!x.multiSelect
  })),
  shownBy: q.shownBy ?? 0
})

type SentInPlace = { watch?: boolean }

export interface AgentSide {
  pendingApproval(tabId: string): StoredApproval | undefined
  pendingQuestion(tabId: string): CodexQuestion | undefined
  answerInPlace(tabId: string, reply: string): Promise<SentInPlace | false>
  showsDialogsClosing(tabId: string): boolean
  screen(tabId: string): Promise<string[] | undefined>
  couldNotBringTheDraftBack(tabId: string): void
  waitsForApproval(tabId: string): void
  queueDrained(tabId: string): boolean
  onThisMac(tabId: string): boolean
  onScreenNoSoonerThan(tabId: string): number
  hearsAllAskedSoFar(tabId: string): Promise<boolean>
}

const takenInPlace = (sent: SentInPlace): AnsweredInPlace => ({
  taken: sent.watch ? 'watch' : 'now'
})

export function agentsAsking(
  regDir: string,
  backendOf: (tabId: string) => BackendId | undefined,
  more: Partial<AgentSide> = {}
): {
  agents: AgentsWithAsks
  given(tabId: string, payload: AskPayload, hook?: string): void
  askMayHaveChanged(tabId: string): void
  claude: ClaudeAsks
} {
  const side: AgentSide = {
    pendingApproval: () => undefined,
    pendingQuestion: () => undefined,
    answerInPlace: async () => false,
    showsDialogsClosing: () => false,
    screen: async () => [],
    couldNotBringTheDraftBack: () => {},
    waitsForApproval: () => {},
    queueDrained: () => true,
    onThisMac: () => true,
    onScreenNoSoonerThan: () => Date.now(),
    hearsAllAskedSoFar: async () => true,
    ...more
  }
  const claude = new ClaudeAsks({
    regDir: () => regDir,
    permissionClass: () => 'prompting',
    showsDialogsClosing: (t) => side.showsDialogsClosing(t),
    onThisMac: (t) => side.onThisMac(t),
    hearsAllAskedSoFar: (t) => side.hearsAllAskedSoFar(t),
    onScreenNoSoonerThan: (t) => side.onScreenNoSoonerThan(t),
    asksInTheBrowser: () => {},
    waitsForApproval: (t) => side.waitsForApproval(t),
    screen: (t) => side.screen(t),
    couldNotBringTheDraftBack: (t) => side.couldNotBringTheDraftBack(t)
  })
  const watchers = new Set<(tabId: string) => void>()
  const storedAgent = (id: BackendId, keys?: AnswerKeys): AgentAsks =>
    storedAgentAsks({
      watchAsks: (mayHaveChanged) => {
        const watch = (t: string): void => {
          if (backendOf(t) === id) mayHaveChanged(t)
        }
        watchers.add(watch)
        return () => void watchers.delete(watch)
      },
      asksStill: (t, askId) =>
        [side.pendingApproval(t), side.pendingQuestion(t)].some((a) => a && String(a.id) === askId),
      openAsk: (t) => {
        const question = side.pendingQuestion(t)
        return side.pendingApproval(t) ?? (question && stored(question))
      },
      keys,
      answerInPlace: async (t, reply) => {
        const sent = await side.answerInPlace(t, reply)
        return sent && takenInPlace(sent)
      },
      closeQuestionsInPlace: async () => false,
      askWentUnanswered: () => false
    })
  const byAgent: Record<BackendId, AgentWithAsks> = {
    claude: Object.assign(claude, { id: 'claude' as const }),
    codex: { ...storedAgent('codex', CODEX_ANSWER_KEYS), id: 'codex' },
    agy: { ...storedAgent('agy'), id: 'agy' }
  }
  return {
    agents: {
      ownerOfTab: (t) => {
        const backend = backendOf(t)
        return backend && byAgent[backend]
      },
      everyAgent: () => Object.values(byAgent),
      queueDrained: (t) => side.queueDrained(t)
    },
    given: (tabId, payload, hook) => claude.onAsk(tabId, payload, hook),
    askMayHaveChanged: (tabId) => watchers.forEach((watch) => watch(tabId)),
    claude
  }
}
