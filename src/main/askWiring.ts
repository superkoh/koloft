import type { SessionRuntime } from '@core/agent/sessionRuntime'
import type { AgentAsks, PendingAsk } from '@core/agent/ask'
import type { BackendId } from '@shared/types'
import { askLine } from './rowActivity'

interface DialogView {
  text: string
}

type Agent = AgentAsks & { readonly id: BackendId }

export interface AskWiringDeps<View extends DialogView> {
  runtime(): Pick<SessionRuntime, 'statusOf' | 'awaitsInput'>
  agents(): { ownerOfTab(tabId: string): Agent | undefined; everyAgent(): Agent[] }
  view(agent: BackendId, ask: PendingAsk): View
}

export function askWiring<View extends DialogView>(d: AskWiringDeps<View>) {
  const agentOf = (tabId: string): Agent | undefined =>
    d.agents().ownerOfTab(tabId) ??
    d
      .agents()
      .everyAgent()
      .find((a) => a.askNow(tabId) ?? a.askShown(tabId))
  const waitedFor = async (agent: Agent, tabId: string): Promise<PendingAsk | undefined> =>
    agent.pendingAsk(tabId, {
      status: () => d.runtime().statusOf(tabId),
      awaitsInput: () => d.runtime().awaitsInput(tabId)
    })
  const pendingAskOf = async (tabId: string): Promise<PendingAsk | undefined> => {
    const agent = agentOf(tabId)
    return agent && waitedFor(agent, tabId)
  }
  return {
    askingOf: (tabId: string): string | undefined => {
      if (d.runtime().statusOf(tabId) !== 'approval') return undefined
      const ask = agentOf(tabId)?.askShown(tabId)
      return ask && askLine(ask)
    },
    pendingAskOf,
    shownAskOf: async (tabId: string): Promise<PendingAsk | undefined> => {
      const agent = agentOf(tabId)
      return agent && (agent.askShown(tabId) ?? (await waitedFor(agent, tabId)))
    },
    ownerAsleepAsked: async (tabId: string) => {
      const agent = agentOf(tabId)
      const ask = agent && (await waitedFor(agent, tabId))
      if (!agent || !ask) return undefined
      const questions = ask.what.kind === 'questions' ? ask.what.questions.length : 0
      return { question: questions > 0, questions, text: d.view(agent.id, ask).text }
    },
    dialogOf: (tabId: string): View | undefined => {
      const agent = agentOf(tabId)
      const ask = agent?.askNow(tabId)
      return agent && ask && d.view(agent.id, ask)
    }
  }
}
