import {
  SESSION_BOUND,
  SESSION_STARTING,
  TAB_FORGOTTEN,
  TAB_TORN_DOWN,
  type MadeLater,
  type Moments
} from '@core/moment'
import { ownerSays } from '@shared/agentGuide'
import { plugin } from '../plugin'

export function tellEachHelperItsRole(moments: Moments, role: () => string): void {
  moments.listen(plugin.id, SESSION_STARTING, async ({ helper }) => (helper ? role() : undefined))
}

export function butlerLetsGoOfEndedTabs(
  moments: Moments,
  butler: MadeLater<{ onPtyExit(tabId: string): void }>
): void {
  moments.listen(plugin.id, TAB_TORN_DOWN, ({ tabId }) => butler()?.onPtyExit(tabId))
  moments.listen(plugin.id, TAB_FORGOTTEN, (tabId) => butler()?.onPtyExit(tabId))
}

export function butlerFollowsEachTurn(
  moments: Moments,
  d: {
    butler: MadeLater<{
      onBound(tabId: string, key: string): void
      isButlerTab(tabId: string): boolean
    }>
    butlerTabChanged(): void
  }
): void {
  moments.listen(plugin.id, SESSION_BOUND, ({ tabId, key }) => {
    const butler = d.butler()
    butler?.onBound(tabId, key)
    if (butler?.isButlerTab(tabId)) d.butlerTabChanged()
  })
}

export const butlersWords = {
  says: ownerSays
}
