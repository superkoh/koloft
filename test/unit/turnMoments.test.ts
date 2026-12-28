import { describe, expect, it } from 'vitest'
import {
  Moments,
  QUESTION_ASKED,
  TAB_EXITED,
  SESSION_BOUND,
  TURN_ENDED,
  TURN_STARTED,
  MODEL_BUSY
} from '../../src/core/moment'
import { knowPluginStates } from '../../src/core/switches'
import type { Turn } from '../../src/shared/turns'
import { PLUGINS } from '../../src/plugins/list'
import { followEachTurn } from '../../src/plugins/sessions/main/sessionHooks'
import { pickDocsOfEachTurn } from '../../src/plugins/workbench/main/sessionHooks'
import { butlerFollowsEachTurn } from '../../src/plugins/butler/main/sessionHooks'
import { followSessionBounds } from '../../src/plugins/inbox/main/sessionHooks'
import { followEachRun } from '../../src/plugins/scheduled-tasks/main/sessionHooks'
import { discordFollowsEachTurn } from '../../src/plugins/discord/main/sessionHooks'

const turn = { reply: 'done', said: [] } as unknown as Turn

function wired(
  o: {
    handsOff?: boolean
    asksMade?: boolean
    butlerTab?: boolean
    turnsYet?: boolean
    lastReplyOf?: (turn: Turn) => string | undefined
  } = {}
): {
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
  pickDocsOfEachTurn(moments, { turnEnded: async (tabId) => say('docs.turnEnded')(tabId) })
  followEachTurn(moments, {
    slash: { turnEnded: (tabId) => say('slash.turnEnded')(tabId), bound: say('slash.bound') },
    replies: {
      turnEnded: (tabId, _turn, _after, lastReply) => {
        say('replies.turnEnded')(tabId, ...(lastReply === undefined ? [] : [lastReply]))
        return !!o.handsOff
      }
    },
    lastReplyOf: o.lastReplyOf ?? (() => undefined),
    asks: () => (o.asksMade === false ? null : {}),
    askBeforeAsksAreMade: say('row shows the ask')
  })
  butlerFollowsEachTurn(moments, {
    butler: () => ({ onBound: say('butler.onBound'), isButlerTab: () => !!o.butlerTab }),
    butlerTabChanged: say('answerable synced')
  })
  followSessionBounds(moments, {
    rekeySessionLink: say('inbox.rekeySessionLink')
  })
  followEachRun(
    moments,
    () => ({
      onBound: say('cron.onBound'),
      onPtyExit: () => {},
      onStatus: () => {},
      onTurnEnded: ({ tabId }) => say('cron.onTurnEnded')(tabId),
      runStartedIn: () => false
    }),
    () => {}
  )
  discordFollowsEachTurn(moments, {
    relay: () => ({
      turnStarted: say('relay.turnStarted'),
      startedOver: say('relay.startedOver'),
      turnEnded: (tabId, _turn, onlyAnsweredANudge) =>
        say('relay.turnEnded')(tabId, onlyAnsweredANudge),
      stoppedAsking: () => {},
      cameToRest: () => {},
      askedAtItsState: () => {},
      modelBusy: say('relay.modelBusy')
    }),
    typing: () => ({ refresh: say('typing.refresh') }),
    rooms: () => ({
      bound: async (tabId, _key, fresh, branched) =>
        say('rooms.bound')(tabId, await fresh(), ...(branched ? ['branched'] : []))
    }),
    noTurnsYet: async () => !o.turnsYet,
    buttons: () => null,
    askChannelOf: () => undefined,
    pendingAskOf: async () => undefined,
    askUnreadablySoon: () => {}
  })
  return { moments, calls, settle: () => new Promise((resolve) => setTimeout(resolve, 0)) }
}

describe('what each plugin does when a turn starts or ends, a question is asked or a session binds', () => {
  it('a finished turn reaches slash commands, who waits on its reply, the docs pick and scheduled runs before Discord, which is told when it only answered Koloft’s nudge', () => {
    for (const onlyAnsweredANudge of [false, true]) {
      const { moments, calls } = wired()
      void moments.announce(TURN_ENDED, { tabId: 't1', turn, onlyAnsweredANudge })
      expect(calls).toEqual([
        'slash.turnEnded t1',
        'replies.turnEnded t1',
        'docs.turnEnded t1',
        'cron.onTurnEnded t1',
        `relay.turnEnded t1 ${onlyAnsweredANudge}`
      ])
    }
  })

  it('who took a turn is decided anew each turn, even when slash commands fail first, and forgotten once the tab ends', async () => {
    const moments = new Moments(PLUGINS)
    let handsOff = true
    const turns = followEachTurn(moments, {
      slash: {
        turnEnded: () => {
          throw new Error('slash commands broke')
        },
        bound: () => {}
      },
      replies: { turnEnded: () => handsOff },
      lastReplyOf: () => undefined,
      asks: () => null,
      askBeforeAsksAreMade: () => {}
    })
    const ended = (): Promise<unknown> =>
      moments
        .announce(TURN_ENDED, { tabId: 't1', turn, onlyAnsweredANudge: false })
        .catch(() => undefined)
    await ended()
    expect(turns.tookTheTurn('t1')).toBe(true)
    handsOff = false
    await ended()
    expect(turns.tookTheTurn('t1')).toBe(false)
    handsOff = true
    await ended()
    await moments.announce(TAB_EXITED, {
      tabId: 't1',
      exitCode: 0,
      asleep: false,
      crashed: false,
      sessionGoesOn: false
    })
    expect(turns.tookTheTurn('t1')).toBe(false)
  })

  it('a new turn tells Discord, which looks again at whether to show typing', () => {
    const { moments, calls } = wired()
    void moments.announce(TURN_STARTED, 't1')
    expect(calls).toEqual(['relay.turnStarted t1', 'typing.refresh t1'])
  })

  it('a turn waiting on a busy model tells Discord', () => {
    const { moments, calls } = wired()
    void moments.announce(MODEL_BUSY, 't1')
    expect(calls).toEqual(['relay.modelBusy t1'])
  })

  it('Discord hears that a tab started over, and nothing else of a bind tells it so', async () => {
    for (const [bind, told] of [
      [{ startedOver: false }, false],
      [{ startedOver: true }, true],
      [{ startedOver: false, branched: true }, false]
    ] as const) {
      const { moments, calls, settle } = wired()
      void moments.announce(SESSION_BOUND, {
        tabId: 't1',
        key: 'k1',
        idleCompaction: false,
        ...bind
      })
      await settle()
      expect(calls.includes('relay.startedOver t1')).toBe(told)
    }
  })

  it('a question before the asks exist shows on its row, and once asks exist no listener duplicates it', () => {
    for (const [asksMade, heard] of [
      [true, []],
      [false, ['row shows the ask t1']]
    ] as const) {
      const { moments, calls } = wired({ asksMade })
      void moments.announce(QUESTION_ASKED, { tabId: 't1', id: '1' })
      expect(calls).toEqual(heard)
    }
  })

  it('a bind reaches the Inbox, slash commands, the butler, scheduled runs and Discord; the butler’s own tab also syncs the answerable marks', async () => {
    for (const butlerTab of [false, true]) {
      const { moments, calls, settle } = wired({ butlerTab })
      void moments.announce(SESSION_BOUND, {
        tabId: 't1',
        key: 'k1',
        idleCompaction: false,
        startedOver: false
      })
      await settle()
      expect(calls).toEqual([
        'inbox.rekeySessionLink t1 k1',
        'slash.bound t1 k1',
        'butler.onBound t1 k1',
        ...(butlerTab ? ['answerable synced'] : []),
        'cron.onBound t1 k1',
        'typing.refresh t1',
        'rooms.bound t1 true'
      ])
    }
  })

  it('a room counts a bind as a new conversation when it is no idle compaction and the agent says the tab started over, or the session has no turn yet, and hears of a /branch, whose copied turns make it no new one', async () => {
    for (const [bind, turnsYet, fresh] of [
      [{ idleCompaction: true, startedOver: false }, false, false],
      [{ idleCompaction: false, startedOver: false }, false, true],
      [{ idleCompaction: false, startedOver: false }, true, false],
      [{ idleCompaction: false, startedOver: true }, true, true],
      [{ idleCompaction: false, startedOver: false, branched: true }, true, 'false branched']
    ] as const) {
      const { moments, calls, settle } = wired({ turnsYet })
      void moments.announce(SESSION_BOUND, { tabId: 't1', key: 'k1', ...bind })
      await settle()
      expect(calls).toContain(`rooms.bound t1 ${fresh}`)
    }
  })

  it('while Discord is off a bind still reaches its rooms, so a room follows a new conversation started then, but not its typing', async () => {
    const { moments, calls, settle } = wired()
    try {
      knowPluginStates({ discord: { on: false } })
      void moments.announce(SESSION_BOUND, {
        tabId: 't1',
        key: 'k1',
        idleCompaction: false,
        startedOver: false
      })
      await settle()
    } finally {
      knowPluginStates({})
    }
    expect(calls).toContain('rooms.bound t1 true')
    expect(calls).not.toContain('typing.refresh t1')
  })

  it('hands followEachTurn’s lastReplyOf lookup to replies.turnEnded while leaving turn.reply untouched for every other plugin', () => {
    const multi = { reply: 'Checking...\n\nAll done.', said: [] } as unknown as Turn
    const lastReplies = new WeakMap<Turn, string>([[multi, 'All done.']])
    const { moments, calls } = wired({
      handsOff: true,
      lastReplyOf: (t) => lastReplies.get(t)
    })
    void moments.announce(TURN_ENDED, { tabId: 't1', turn: multi, onlyAnsweredANudge: false })
    expect(calls).toEqual([
      'slash.turnEnded t1',
      'replies.turnEnded t1 All done.',
      'docs.turnEnded t1',
      'cron.onTurnEnded t1',
      'relay.turnEnded t1 false'
    ])
  })
})
