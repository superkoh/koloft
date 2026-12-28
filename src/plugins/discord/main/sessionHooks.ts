import {
  ATTENTION_CHANGED,
  DIALOG_CLOSED,
  MODEL_BUSY,
  SESSION_BOUND,
  SESSION_STARTED,
  STATE_CHANGED,
  TAB_EXITED,
  TOOL_DONE,
  TURN_ENDED,
  TURN_STARTED,
  type MadeLater,
  type Moments,
  type SessionStarted
} from '@core/moment'
import type { Turn } from '@core/moment'
import { DISCORD_PREFIX } from '@plugins/discord/api'
import { plugin } from '../plugin'

const roomStarted = (link: string): string =>
  `The owner asked for it on Discord, so it has a room there, where the owner talks to it: ${link}. Give the owner that link exactly as written.`

export function giveEachStartedSessionARoom(
  moments: Moments,
  d: {
    isButler(tabId: string): boolean
    butlerFolder(): string
    roomFor(started: SessionStarted): Promise<string | undefined>
  }
): void {
  moments.listen(plugin.id, SESSION_STARTED, async (started) => {
    if (!d.isButler(started.by) || started.workspace === d.butlerFolder()) return undefined
    const link = await d.roomFor(started)
    return link ? roomStarted(link) : undefined
  })
}

interface ForgetsTabs {
  forget(tabId: string): void
}

export interface EndedTabParts {
  typing: MadeLater<ForgetsTabs>
  relay: MadeLater<ForgetsTabs>
  buttons: MadeLater<ForgetsTabs>
  rooms: MadeLater<ForgetsTabs & { stopped(tabId: string): void; closed(tabId: string): unknown }>
}

export function discordFollowsEachTurn<Ask>(
  moments: Moments,
  d: {
    relay: MadeLater<{
      turnStarted(tabId: string): void
      startedOver(tabId: string): void
      turnEnded(
        tabId: string,
        turn: Turn,
        onlyAnsweredANudge: boolean,
        endedAfterTheNextBegan: boolean
      ): void
      stoppedAsking(tabId: string): void
      cameToRest(tabId: string): void
      askedAtItsState(tabId: string, ask: Ask): void
      modelBusy(tabId: string): void
    }>
    typing: MadeLater<{ refresh(tabId: string): void }>
    rooms: MadeLater<{
      bound(
        tabId: string,
        key: string,
        newConversation: () => Promise<boolean>,
        branched?: boolean
      ): Promise<void>
    }>
    buttons: MadeLater<{ check(tabId: string): Promise<void> }>
    noTurnsYet(key: string): Promise<boolean>
    askChannelOf(tabId: string): string | undefined
    pendingAskOf(tabId: string): Promise<Ask | undefined>
    askUnreadablySoon(tabId: string): void
  }
): void {
  moments.listen(
    plugin.id,
    TURN_ENDED,
    ({ tabId, turn, onlyAnsweredANudge, endedAfterTheNextBegan }) =>
      d.relay()?.turnEnded(tabId, turn, onlyAnsweredANudge, !!endedAfterTheNextBegan)
  )
  moments.listen(plugin.id, MODEL_BUSY, (tabId) => d.relay()?.modelBusy(tabId))
  moments.listen(plugin.id, TURN_STARTED, (tabId) => {
    d.relay()?.turnStarted(tabId)
    d.typing()?.refresh(tabId)
  })
  moments.listen(plugin.id, SESSION_BOUND, ({ tabId, startedOver }) => {
    if (startedOver) d.relay()?.startedOver(tabId)
    d.typing()?.refresh(tabId)
  })
  moments.listen(
    plugin.id,
    SESSION_BOUND,
    ({ tabId, key, idleCompaction, startedOver, branched }) =>
      void d
        .rooms()
        ?.bound(
          tabId,
          key,
          async () => !idleCompaction && (startedOver || (await d.noTurnsYet(key))),
          branched
        ),
    [],
    ROOMS_FOLLOW_A_NEW_CONVERSATION_WHILE_DISCORD_IS_OFF
  )
  moments.listen(plugin.id, STATE_CHANGED, ({ tabId, next }) => {
    const asksOnDiscord = !!d.askChannelOf(tabId)
    if (next !== 'approval') d.relay()?.stoppedAsking(tabId)
    if (next === 'waiting' || next === 'idle') d.relay()?.cameToRest(tabId)
    if (asksOnDiscord && (next === 'approval' || next === 'waiting'))
      void d.pendingAskOf(tabId).then((ask) => {
        if (ask) return d.relay()?.askedAtItsState(tabId, ask)
        if (next === 'approval') d.askUnreadablySoon(tabId)
      })
    if (asksOnDiscord) void d.buttons()?.check(tabId)
    d.typing()?.refresh(tabId)
  })
  moments.listen(plugin.id, TOOL_DONE, ({ tabId }) => void d.buttons()?.check(tabId))
  moments.listen(plugin.id, DIALOG_CLOSED, (tabId) => void d.buttons()?.check(tabId))
}

export function whoNeedsTheAwayOwnerGetsARoom(
  moments: Moments,
  awayRooms: MadeLater<{ marked(): void; tabExited(tabId: string): void }>
): void {
  moments.listen(plugin.id, ATTENTION_CHANGED, () => awayRooms()?.marked())
  moments.listen(plugin.id, TAB_EXITED, ({ tabId }) => awayRooms()?.tabExited(tabId))
}

export function closeRoomsOfEndedTabs(moments: Moments, d: EndedTabParts): void {
  for (const part of [d.typing, d.relay, d.buttons])
    moments.listen(plugin.id, TAB_EXITED, ({ tabId }) => part()?.forget(tabId))
  moments.listen(
    plugin.id,
    TAB_EXITED,
    ({ tabId, sessionGoesOn, unexpected }) => {
      const rooms = d.rooms()
      if (sessionGoesOn) rooms?.forget(tabId)
      else if (unexpected) rooms?.stopped(tabId)
      else void rooms?.closed(tabId)
    },
    SECRET_ASK_CARDS_END_BEFORE_THE_ROOM_CLOSES
  )
}

const SECRET_ASK_CARDS_END_BEFORE_THE_ROOM_CLOSES = ['passwords']

const ROOMS_FOLLOW_A_NEW_CONVERSATION_WHILE_DISCORD_IS_OFF = true

const RELAYED = `${DISCORD_PREFIX} `

export const withoutTheRelayTag = (said: string): string =>
  said.trim() === DISCORD_PREFIX ? '' : said.startsWith(RELAYED) ? said.slice(RELAYED.length) : said
