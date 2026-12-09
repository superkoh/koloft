import type { SessionRuntime } from '@core/agent/sessionRuntime'
import type { AgentAsks, AskWhat, PendingAsk } from '@core/agent/ask'
import { askLine, questionInFull } from './rowActivity'

export interface AskWiringDeps {
  runtime(): Pick<SessionRuntime, 'statusOf' | 'awaitsInput'>
  agents(): { ownerOfTab(tabId: string): AgentAsks | undefined; everyAgent(): AgentAsks[] }
}

export function askWiring(d: AskWiringDeps) {
  const agentOf = (tabId: string): AgentAsks | undefined =>
    d.agents().ownerOfTab(tabId) ??
    d
      .agents()
      .everyAgent()
      .find((a) => a.askNow(tabId) ?? a.askShown(tabId))
  const waitedFor = async (agent: AgentAsks, tabId: string): Promise<PendingAsk | undefined> =>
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
    questionInFullOf: (tabId: string): string | undefined => {
      if (d.runtime().statusOf(tabId) !== 'approval') return undefined
      const ask = agentOf(tabId)?.askShown(tabId)
      return ask && questionInFull(ask)
    },
    pendingAskOf,
    shownAskKindOf: (tabId: string): AskWhat['kind'] | undefined =>
      agentOf(tabId)?.askShown(tabId)?.what.kind,
    shownAskOf: async (tabId: string): Promise<PendingAsk | undefined> => {
      const agent = agentOf(tabId)
      return agent && (agent.askShown(tabId) ?? (await waitedFor(agent, tabId)))
    }
  }
}
