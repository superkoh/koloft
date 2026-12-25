import { SESSION_BOUND, type Moments } from '@core/moment'
import { plugin } from '../plugin'

export function followSessionBounds(
  moments: Moments,
  inbox: { rekeySessionLink(oldRef: string, newKey: string): void }
): void {
  moments.listen(plugin.id, SESSION_BOUND, ({ tabId, key }) => inbox.rekeySessionLink(tabId, key))
}
