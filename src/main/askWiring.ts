import type { SessionRuntime } from '@core/agent/sessionRuntime'
import type { AgentAsks, PendingAsk } from '@core/agent/ask'
import { askLine } from './rowActivity'

interface DialogView {
  text: string
}

export interface AskWiringDeps<View extends DialogView> {
  runtime(): Pick<SessionRuntime, 'statusOf' | 'awaitsInput'>
  agents(): { ownerOfTab(tabId: string): AgentAsks | undefined; everyAgent(): AgentAsks[] }
  view(tabId: string, ask: PendingAsk): View
}

export function askWiring<View extends DialogView>(d: AskWiringDeps<View>) {
  const agentOf = (tabId: string): AgentAsks | undefined =>
    d.agents().ownerOfTab(tabId) ??
    d
      .agents()
      .everyAgent()
      .find((a) => a.askNow(tabId) ?? a.askShown(tabId))
  const pendingAskOf = async (tabId: string): Promise<PendingAsk | undefined> =>
    agentOf(tabId)?.pendingAsk(tabId, {
      status: () => d.runtime().statusOf(tabId),
      awaitsInput: () => d.runtime().awaitsInput(tabId)
    })
  return {
    askingOf: (tabId: string): string | undefined => {
      if (d.runtime().statusOf(tabId) !== 'approval') return undefined
      const ask = agentOf(tabId)?.askShown(tabId)
      return ask && askLine(ask)
    },
    pendingAskOf,
    ownerAsleepAsked: async (tabId: string) => {
      const ask = await pendingAskOf(tabId)
      if (!ask) return undefined
      const questions = ask.what.kind === 'questions' ? ask.what.questions.length : 0
      return { question: questions > 0, questions, text: d.view(tabId, ask).text }
    },
    dialogOf: async (tabId: string): Promise<View | undefined> => {
      const ask = agentOf(tabId)?.askNow(tabId) ?? (await pendingAskOf(tabId))
      return ask && d.view(tabId, ask)
    }
  }
}
