import { describe, expect, it } from 'vitest'
import {
  ATTENTION_CHANGED,
  DIALOG_CLOSED,
  Moments,
  STATE_CHANGED,
  TOOL_DONE,
  TURN_OVER,
  type StateChanged
} from '../../src/core/moment'
import { PLUGINS } from '../../src/plugins/list'
import { followEachState } from '../../src/plugins/sessions/main/sessionHooks'
import { butlerFollowsEachTurn } from '../../src/plugins/butler/main/sessionHooks'
import { followEachRun } from '../../src/plugins/scheduled-tasks/main/sessionHooks'
import {
  discordFollowsEachTurn,
  whoNeedsTheAwayOwnerGetsARoom
} from '../../src/plugins/discord/main/sessionHooks'

function wired(o: { onDiscord?: boolean; pendingAsk?: string } = {}): {
  moments: Moments
  calls: string[]
  settle: () => Promise<void>
} {
  const calls: string[] = []
  const say =
    (name: string) =>
    (...args: unknown[]): void =>
      void calls.push([name, ...args.map(String)].join(' '))
  const moments = new Moments(PLUGINS)
  followEachState(moments, {
    asks: () => ({
      dialogGone: say('asks.dialogGone')
    }),
    slash: { turnOver: say('slash.turnOver') },
    nudge: { dialogOpened: say('nudge.dialogOpened'), dialogClosed: say('nudge.dialogClosed') },
    replies: {
      turnStopped: say('replies.turnStopped')
    },
    attention: {
      stateChanged: ({ tabId, prev, next }: StateChanged) =>
        say('attention.stateChanged')(tabId, prev, next)
    }
  })
  butlerFollowsEachTurn(moments, { butler: () => null, butlerTabChanged: () => {} })
  whoNeedsTheAwayOwnerGetsARoom(moments, () => ({
    marked: say('awayRooms.marked'),
    tabExited: () => {}
  }))
  followEachRun(
    moments,
    () => ({
      onBound: () => {},
      onPtyExit: () => {},
      onStatus: say('cron.onStatus'),
      onTurnEnded: () => {},
      runStartedIn: () => false
    }),
    () => {}
  )
  discordFollowsEachTurn<string>(moments, {
    relay: () => ({
      turnStarted: () => {},
      startedOver: () => {},
      turnEnded: () => {},
      stoppedAsking: say('relay.stoppedAsking'),
      cameToRest: say('relay.cameToRest'),
      askedAtItsState: say('relay.askedAtItsState'),
      modelBusy: () => {}
    }),
    typing: () => ({ refresh: say('typing.refresh') }),
    rooms: () => null,
    buttons: () => ({ check: async (tabId) => say('buttons.check')(tabId) }),
    noTurnsYet: async () => true,
    askChannelOf: () => (o.onDiscord ? 'channel' : undefined),
    pendingAskOf: async () => o.pendingAsk,
    askUnreadablySoon: say('askUnreadablySoon')
  })
  return { moments, calls, settle: () => new Promise((resolve) => setTimeout(resolve, 0)) }
}

describe('what each plugin does when a session changes state, finishes a tool, ends a turn for good or its marks change', () => {
  it('leaving a question ends the session’s ask before attention marks the new state, a scheduled run reads the same edge after attention, then Discord stops showing the question', () => {
    const { moments, calls } = wired()
    void moments.announce(STATE_CHANGED, { tabId: 't1', prev: 'approval', next: 'waiting' })
    expect(calls).toEqual([
      'nudge.dialogClosed t1',
      'asks.dialogGone t1 false',
      'replies.turnStopped t1',
      'attention.stateChanged t1 approval waiting',
      'cron.onStatus t1 approval waiting',
      'relay.stoppedAsking t1',
      'relay.cameToRest t1',
      'typing.refresh t1'
    ])
  })

  it('a session stopping from working or approval clears who is waiting on it, while other state edges do not', () => {
    for (const [edge, expected] of [
      [{ tabId: 't1', prev: 'working', next: 'waiting' }, ['replies.turnStopped t1']],
      [{ tabId: 't1', prev: 'working', next: 'idle' }, ['replies.turnStopped t1']],
      [{ tabId: 't1', prev: 'approval', next: 'idle' }, ['replies.turnStopped t1']],
      [{ tabId: 't1', prev: undefined, next: 'working' }, []],
      [{ tabId: 't1', prev: 'waiting', next: 'working' }, []],
      [{ tabId: 't1', prev: 'idle', next: 'working' }, []],
      [{ tabId: 't1', prev: 'waiting', next: 'idle' }, []],
      [{ tabId: 't1', prev: 'working', next: 'approval' }, []],
      [{ tabId: 't1', prev: 'approval', next: 'working' }, []],
      [{ tabId: 't1', prev: undefined, next: 'waiting' }, []]
    ] as const) {
      const { moments, calls } = wired()
      void moments.announce(STATE_CHANGED, edge)
      expect(calls.filter((c) => c.startsWith('replies.'))).toEqual(expected)
    }
  })

  it('Discord hears that a session came to rest when it waits or idles, not when it works or asks', () => {
    for (const [next, expected] of [
      ['waiting', ['relay.cameToRest t1']],
      ['idle', ['relay.cameToRest t1']],
      ['working', []],
      ['approval', []]
    ] as const) {
      const { moments, calls } = wired()
      void moments.announce(STATE_CHANGED, { tabId: 't1', prev: undefined, next })
      expect(calls.filter((c) => c.startsWith('relay.cameToRest'))).toEqual(expected)
    }
  })

  it('a question tells the nudger a dialog opened before attention marks it, so attention reads whether it is the nudge’s from the new dialog; on a tab the owner answers on Discord it sends the agent’s question as a card, or a note when it cannot be read', async () => {
    for (const [pendingAsk, sent] of [
      ['allow rm?', 'relay.askedAtItsState t1 allow rm?'],
      [undefined, 'askUnreadablySoon t1']
    ] as const) {
      const { moments, calls, settle } = wired({ onDiscord: true, pendingAsk })
      void moments.announce(STATE_CHANGED, { tabId: 't1', prev: 'working', next: 'approval' })
      await settle()
      expect(calls).toEqual([
        'nudge.dialogOpened t1',
        'attention.stateChanged t1 working approval',
        'cron.onStatus t1 working approval',
        'buttons.check t1',
        'typing.refresh t1',
        sent
      ])
    }
  })

  it('a finished tool ends the session’s ask when it was the asked call, then the ask buttons look again', () => {
    for (const endsTheAsk of [true, false]) {
      const { moments, calls } = wired()
      void moments.announce(TOOL_DONE, {
        tabId: 't1',
        call: { name: 'AskUserQuestion', input: {} },
        endsTheAsk
      })
      expect(calls).toEqual([
        ...(endsTheAsk ? ['asks.dialogGone t1 false'] : []),
        'buttons.check t1'
      ])
    }
  })

  it('a Claude Code dialog closed on its screen ends the session’s ask as closed, then the ask buttons look again', () => {
    const { moments, calls } = wired()
    void moments.announce(DIALOG_CLOSED, 't1')
    expect(calls).toEqual(['asks.dialogGone t1 true', 'buttons.check t1'])
  })

  it('a turn over for good reaches slash commands; changed marks reach the rooms opened for an away owner', () => {
    const { moments, calls } = wired()
    void moments.announce(TURN_OVER, { tabId: 't1', over: true })
    void moments.announce(ATTENTION_CHANGED, [])
    expect(calls).toEqual(['slash.turnOver t1 true', 'awayRooms.marked'])
  })
})
