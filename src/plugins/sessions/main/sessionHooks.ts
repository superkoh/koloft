import {
  DIALOG_CLOSED,
  QUESTION_ASKED,
  SESSION_BOUND,
  STATE_CHANGED,
  TAB_EXITED,
  TAB_FORGOTTEN,
  TOOL_DONE,
  TURN_ENDED,
  TURN_OVER,
  TURN_STARTED,
  type MadeLater,
  type Moments,
  type StateChanged,
  type Turn
} from '@core/moment'
import { plugin } from '../plugin'
import type { SessionAsks } from './sessionAsks'
import type { SlashCommands } from './slashCommands'
import type { NewsJudge } from './turnNews'

export function forgetAsksOfEndedTabs(
  moments: Moments,
  d: {
    slash: { closed(tabId: string): void }
    asks: MadeLater<{ forget(tabId: string): void }>
    instructionAsks: MadeLater<{ forget(tabId: string): void }>
    replies: { tabGone(tabId: string): void }
  }
): void {
  moments.listen(plugin.id, TAB_EXITED, ({ tabId }) => d.slash.closed(tabId))
  moments.listen(plugin.id, TAB_EXITED, ({ tabId }) => d.asks()?.forget(tabId))
  moments.listen(plugin.id, TAB_EXITED, ({ tabId }) => d.instructionAsks()?.forget(tabId))
  moments.listen(
    plugin.id,
    TAB_EXITED,
    ({ tabId, sessionGoesOn }) => sessionGoesOn || d.replies.tabGone(tabId)
  )
  moments.listen(plugin.id, TAB_FORGOTTEN, (tabId) => d.replies.tabGone(tabId))
}

export interface TurnParts {
  judge: Pick<NewsJudge, 'turnEnded' | 'prompted'>
  slash: Pick<SlashCommands, 'turnEnded' | 'bound'>
  replies: { turnEnded(tabId: string, turn: Turn): boolean }
  asks: MadeLater<unknown>
  askBeforeAsksAreMade(tabId: string): void
}

export function followEachTurn(
  moments: Moments,
  d: TurnParts
): { tookTheTurn(tabId: string): boolean } {
  const taken = new Set<string>()
  moments.listen(plugin.id, TURN_STARTED, (tabId) => d.judge.prompted(tabId))
  moments.listen(plugin.id, TURN_ENDED, ({ tabId, turn }) => d.judge.turnEnded(tabId, turn))
  moments.listen(plugin.id, TURN_ENDED, ({ tabId, turn }) => d.slash.turnEnded(tabId, turn))
  moments.listen(plugin.id, TURN_ENDED, ({ tabId, turn }) => {
    taken.delete(tabId)
    if (d.replies.turnEnded(tabId, turn)) taken.add(tabId)
  })
  moments.listen(plugin.id, TAB_EXITED, ({ tabId }) => taken.delete(tabId))
  moments.listen(plugin.id, QUESTION_ASKED, ({ tabId }) => {
    if (!d.asks()) d.askBeforeAsksAreMade(tabId)
  })
  moments.listen(plugin.id, SESSION_BOUND, ({ tabId, key }) => d.slash.bound(tabId, key))
  return { tookTheTurn: (tabId) => taken.has(tabId) }
}

export function followEachState(
  moments: Moments,
  d: {
    asks: MadeLater<Pick<SessionAsks, 'dialogGone'>>
    slash: Pick<SlashCommands, 'turnOver'>
    attention: { stateChanged(edge: StateChanged): void }
  }
): void {
  moments.listen(plugin.id, STATE_CHANGED, ({ tabId, prev }) => {
    if (prev === 'approval') d.asks()?.dialogGone(tabId, false)
  })
  moments.listen(plugin.id, STATE_CHANGED, (edge) => d.attention.stateChanged(edge))
  moments.listen(plugin.id, TOOL_DONE, ({ tabId, endsTheAsk }) => {
    if (endsTheAsk) d.asks()?.dialogGone(tabId, false)
  })
  moments.listen(plugin.id, TURN_OVER, ({ tabId, over }) => d.slash.turnOver(tabId, over))
  moments.listen(plugin.id, DIALOG_CLOSED, (tabId) => d.asks()?.dialogGone(tabId, true))
}
