import type { SessionRuntime } from '@core/agent/sessionRuntime'
import type { AgentAsks, PendingAsk } from '@core/agent/ask'
import { askLine, planInFull, questionInFull } from './rowActivity'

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
  const shownWhileItAsks = (tabId: string): PendingAsk | undefined =>
    d.runtime().statusOf(tabId) === 'approval' ? agentOf(tabId)?.askShown(tabId) : undefined
  return {
    askingOf: (tabId: string): string | undefined => {
      const ask = shownWhileItAsks(tabId)
      return ask && askLine(ask)
    },
    questionInFullOf: (tabId: string): string | undefined => {
      const ask = shownWhileItAsks(tabId)
      return ask && questionInFull(ask)
    },
    planInFullOf: (tabId: string): string | undefined => {
      const ask = shownWhileItAsks(tabId)
      return ask && planInFull(ask)
    },
    pendingAskOf,
    waitingAskOf: async (tabId: string): Promise<PendingAsk | undefined> =>
      (await pendingAskOf(tabId)) && agentOf(tabId)?.askNow(tabId),
    askOnScreenOf: (tabId: string): PendingAsk | undefined => agentOf(tabId)?.askShown(tabId),
    shownAskOf: async (tabId: string): Promise<PendingAsk | undefined> => {
      const agent = agentOf(tabId)
      return agent && (agent.askShown(tabId) ?? (await waitedFor(agent, tabId)))
    }
  }
}
