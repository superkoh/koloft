import { ATTENTION_CHANGED, QUESTION_ASKED, SESSION_BOUND, type Moments } from '@core/moment'
import { plugin } from '../plugin'

export function cardEachQuestion(
  moments: Moments,
  inbox: {
    asked(tabId: string): void
    rebound(oldRef: string, newKey: string): void
    sync(): void
  }
): void {
  moments.listen(plugin.id, QUESTION_ASKED, ({ tabId }) => inbox.asked(tabId))
  moments.listen(plugin.id, SESSION_BOUND, ({ tabId, key }) => inbox.rebound(tabId, key))
  moments.listen(plugin.id, ATTENTION_CHANGED, () => inbox.sync())
}
