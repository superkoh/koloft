import type { SessionRuntime } from '@core/agent/sessionRuntime'
import type { PendingAsk } from '@core/agent/ask'
import { askLine } from './rowActivity'

interface DialogView {
  text: string
}

export interface AskWiringDeps<View extends DialogView> {
  runtime(): Pick<SessionRuntime, 'statusOf'>
  sessionAsks(): {
    askNow(tabId: string): PendingAsk | undefined
    pendingAsk(tabId: string): Promise<PendingAsk | undefined>
  } | null
  view(tabId: string, ask: PendingAsk): View
}

export function askWiring<View extends DialogView>(d: AskWiringDeps<View>) {
  const pendingAskOf = async (tabId: string): Promise<PendingAsk | undefined> =>
    d.sessionAsks()?.pendingAsk(tabId)
  return {
    askingOf: (tabId: string): string | undefined => {
      if (d.runtime().statusOf(tabId) !== 'approval') return undefined
      const ask = d.sessionAsks()?.askNow(tabId)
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
      const ask = d.sessionAsks()?.askNow(tabId) ?? (await pendingAskOf(tabId))
      return ask && d.view(tabId, ask)
    }
  }
}
