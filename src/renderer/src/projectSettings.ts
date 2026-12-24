import {
  asksAboutProjectSettings,
  type InstructionAskView
} from '@plugins/sessions/shared/instructionAsks'
import { usesThemFromItsNextStart } from '@plugins/sessions/shared/projectSettingsAsk'
import { useStore } from './store'

// ADR-0068
export function startAgainWithTheAnswer(ask: InstructionAskView, agreed: boolean): void {
  if (!asksAboutProjectSettings(ask) || !(agreed || ask.startsAgainAfterANoToo)) return
  const { tabs, activeTabId, sessions, restartActiveSession, showToast } = useStore.getState()
  const tab = tabs.find((t) => t.id === ask.tabId)
  const session = sessions.find((s) => s.tabId === ask.tabId)
  const busy = session?.sessionId
    ? session.status === 'working' || session.status === 'approval' || !!session.background?.length
    : !!tab?.launch?.firstPrompt
  if (tab && tab.id === activeTabId && !tab.jobId && !busy) restartActiveSession(true)
  else if (agreed) showToast(usesThemFromItsNextStart(ask.agent))
}
