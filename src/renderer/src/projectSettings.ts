import {
  asksAboutProjectSettings,
  type InstructionAskView
} from '@plugins/sessions/shared/instructionAsks'
import {
  goesByYourOwnFromItsNextStart,
  usesThemFromItsNextStart
} from '@plugins/sessions/shared/projectSettingsAsk'
import { closeTabIntent } from './closeSession'
import { useStore } from './store'

// ADR-0068
export function startAgainWithTheAnswer(ask: InstructionAskView, agreed: boolean): void {
  if (!asksAboutProjectSettings(ask) || !(agreed || ask.startsAgainAfterANoToo)) return
  const { tabs, activeTabId, sessions, restartActiveSession, showToast } = useStore.getState()
  const tab = tabs.find((t) => t.id === ask.tabId)
  const session = sessions.find((s) => s.tabId === ask.tabId)
  const busy = session?.sessionId
    ? closeTabIntent(tab, sessions).kind === 'confirm' || !!session.background?.length
    : !!tab?.launch?.firstPrompt
  const fromItsNextStart = (agreed ? usesThemFromItsNextStart : goesByYourOwnFromItsNextStart)(
    ask.agent
  )
  if (tab && tab.id === activeTabId && !tab.jobId && !busy) restartActiveSession(fromItsNextStart)
  else showToast(fromItsNextStart)
}
