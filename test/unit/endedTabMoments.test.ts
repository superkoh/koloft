import { describe, expect, it } from 'vitest'
import {
  Moments,
  SESSION_BOUND,
  TAB_EXITED,
  TAB_FORGOTTEN,
  TAB_STOPPING,
  TAB_TORN_DOWN,
  type TabEnded
} from '../../src/core/moment'
import { PLUGINS } from '../../src/plugins/list'
import {
  followUnexpectedEnds,
  forgetAsksOfEndedTabs
} from '../../src/plugins/sessions/main/sessionHooks'
import { EndedSessions } from '../../src/plugins/sessions/main/endedSessions'
import { butlerLetsGoOfEndedTabs } from '../../src/plugins/butler/main/sessionHooks'
import { followEachRun } from '../../src/plugins/scheduled-tasks/main/sessionHooks'
import {
  closeRoomsOfEndedTabs,
  whoNeedsTheAwayOwnerGetsARoom,
  type EndedTabParts
} from '../../src/plugins/discord/main/sessionHooks'
import { forgetSecretAsksOfEndedTabs } from '../../src/plugins/passwords/main/sessionHooks'

function wired(over: Partial<EndedTabParts> = {}): {
  moments: Moments
  calls: string[]
  ended: EndedSessions
} {
  const calls: string[] = []
  const say =
    (name: string) =>
    (...args: unknown[]): void =>
      void calls.push([name, ...args.map(String)].join(' '))
  const moments = new Moments(PLUGINS)
  const ended = new EndedSessions()
  forgetAsksOfEndedTabs(moments, {
    slash: { closed: say('slash.closed') },
    nudge: { forget: say('nudge.forget') },
    onlyWaiting: { forget: say('onlyWaiting.forget') },
    replies: {
      tabClosed: say('replies.tabClosed')
    },
    asks: () => ({ forget: say('asks.forget') }),
    instructionAsks: () => ({ forget: say('instructionAsks.forget') })
  })
  followUnexpectedEnds(moments, {
    ended,
    replies: {
      endedUnexpectedly: async ({ tabId }, sessionId) =>
        say('replies.endedUnexpectedly')(tabId, sessionId ?? 'with no conversation')
    }
  })
  butlerLetsGoOfEndedTabs(moments, () => ({ onPtyExit: say('butler.onPtyExit') }))
  whoNeedsTheAwayOwnerGetsARoom(moments, () => ({
    marked: () => {},
    tabExited: say('awayRooms.tabExited')
  }))
  followEachRun(
    moments,
    () => ({
      onPtyExit: (tabId, left) => say('cron.onPtyExit')(tabId, left?.treeRoot),
      onBound: () => {},
      onStatus: () => {},
      onTurnEnded: () => {},
      runStartedIn: (tabId) => tabId === 'started'
    }),
    ({ tabId, started }) => say('window.runStarted')(tabId, started)
  )
  closeRoomsOfEndedTabs(moments, {
    typing: () => ({ forget: say('typing.forget') }),
    relay: () => ({ forget: say('relay.forget') }),
    buttons: () => ({ forget: say('buttons.forget') }),
    rooms: () => ({
      forget: say('rooms.forget'),
      stopped: say('rooms.stopped'),
      closed: say('rooms.closed')
    }),
    ...over
  })
  forgetSecretAsksOfEndedTabs(moments, () => ({ forget: say('secrets.forget') }))
  return { moments, calls, ended }
}

const exitOf = (over: Partial<TabEnded> = {}): TabEnded => ({
  tabId: 't1',
  exitCode: 0,
  asleep: false,
  crashed: false,
  sessionGoesOn: false,
  ...over
})

describe('what each plugin lets go of when a tab ends', () => {
  it('an exit makes the nudger, what the session was asking, its ask to change the instructions, each Discord part and a password ask forget the tab, what tells an away owner hears of it before its room lets go, and a closed tab closes its room only after its password ask cards have ended', () => {
    const { moments, calls } = wired()
    void moments.announce(TAB_EXITED, exitOf())
    expect(calls).toEqual([
      'slash.closed t1',
      'nudge.forget t1 true',
      'onlyWaiting.forget t1',
      'replies.tabClosed t1',
      'asks.forget t1',
      'instructionAsks.forget t1',
      'awayRooms.tabExited t1',
      'typing.forget t1',
      'relay.forget t1',
      'buttons.forget t1',
      'secrets.forget t1',
      'rooms.closed t1'
    ])
  })

  it('a closed tab forgets all reply state, while sleep, restart, quit or an unexpected exit keep it so waking or reattaching still delivers replies; only an unexpected exit has the session that started it told, once, never a close, a sleep, a restart or quit, or a normal end', () => {
    for (const [over, expected] of [
      [{ asleep: true, sessionGoesOn: true }, []],
      [{ crashed: true, unexpected: true }, ['replies.endedUnexpectedly t1 with no conversation']],
      [{ crashed: true, unexpected: true, sessionGoesOn: true }, []],
      [{}, ['replies.tabClosed t1']],
      [{ sessionGoesOn: true }, []]
    ] as const) {
      const { moments, calls } = wired()
      void moments.announce(TAB_EXITED, exitOf(over))
      expect(calls.filter((c) => c.startsWith('replies.'))).toEqual(expected)
    }
  })

  it('a session that ended unexpectedly counts as ended, with its tab, until its conversation runs again in any tab, that tab shows another session or the owner closes that tab; restarting that tab, another session starting and another tab closing leave it so, and one that ended any other way never counts', () => {
    const { moments, ended } = wired()
    const ends = (tabId: string, over: Partial<TabEnded>): unknown =>
      moments.announce(TAB_EXITED, exitOf({ tabId, left: { sessionId: `s-${tabId}` }, ...over }))
    const runs = (tabId: string, key: string): unknown =>
      moments.announce(SESSION_BOUND, { tabId, key, idleCompaction: false })

    void ends('closed', { crashed: true })
    void ends('slept', { asleep: true, sessionGoesOn: true, unexpected: true })
    expect([ended.tabOf('s-closed'), ended.tabOf('s-slept')]).toEqual([undefined, undefined])

    void ends('a', { unexpected: true })
    void ends('b', { unexpected: true })
    void moments.announce(TAB_STOPPING, { tabId: 'a', restarting: true })
    void moments.announce(TAB_STOPPING, { tabId: 'other', restarting: false })
    void runs('other', 's-other')
    expect([ended.tabOf('s-a'), ended.tabOf('s-b')]).toEqual(['a', 'b'])

    void runs('a-again', 's-a')
    expect([ended.tabOf('s-a'), ended.tabOf('s-b')]).toEqual([undefined, 'b'])
    void moments.announce(TAB_STOPPING, { tabId: 'b', restarting: false })
    expect(ended.tabOf('s-b')).toBeUndefined()

    void ends('c', { unexpected: true })
    void runs('c', 's-in-the-same-tab')
    expect(ended.tabOf('s-c')).toBeUndefined()
  })

  it('one whose tab showed no session when it died counts as ended by the session the tab was opened to resume or last held, and its starter is told of that session', () => {
    const { moments, calls, ended } = wired()
    void moments.announce(
      TAB_EXITED,
      exitOf({ tabId: 'again', unexpected: true, left: {}, lastSession: 's-old' })
    )
    expect(ended.tabOf('s-old')).toBe('again')
    expect(calls).toContain('replies.endedUnexpectedly again s-old')
  })

  it('one whose tab moved to a new id still counts as ended, and closing the tab under its new id clears it', () => {
    const { moments, ended } = wired()
    void moments.announce(
      TAB_EXITED,
      exitOf({ tabId: 'old', unexpected: true, left: { sessionId: 's' } })
    )
    ended.moved('old', 'new')
    void moments.announce(TAB_STOPPING, { tabId: 'old', restarting: false })
    expect(ended.tabOf('s')).toBe('new')
    void moments.announce(TAB_STOPPING, { tabId: 'new', restarting: false })
    expect(ended.tabOf('s')).toBeUndefined()
  })

  it('a room only forgets a tab whose session goes on (asleep, restarting or Koloft quitting), and is marked stopped when its session stopped unexpectedly', () => {
    for (const [over, room] of [
      [{ sessionGoesOn: true, unexpected: true }, 'rooms.forget t1'],
      [{ unexpected: true }, 'rooms.stopped t1'],
      [{}, 'rooms.closed t1']
    ] as const) {
      const { moments, calls } = wired()
      void moments.announce(TAB_EXITED, exitOf(over))
      expect(calls.filter((c) => c.startsWith('rooms.'))).toEqual([room])
    }
  })

  it('the nudger drops an owed nudge when a tab is closed (even via SIGHUP), keeping it for sleep, restart, quit or an unexpected crash', () => {
    for (const [over, dropped] of [
      [{}, true],
      [{ crashed: true }, true],
      [{ sessionGoesOn: true }, false],
      [{ unexpected: true }, false]
    ] as const) {
      const { moments, calls } = wired()
      void moments.announce(TAB_EXITED, exitOf(over))
      expect(calls.filter((c) => c.startsWith('nudge.'))).toEqual([`nudge.forget t1 ${dropped}`])
    }
  })

  it('a Discord part that fails to forget the tab still lets its room close and the other plugins forget it', async () => {
    const { moments, calls } = wired({
      relay: () => ({
        forget: () => {
          throw new Error('relay broke')
        }
      })
    })
    await expect(moments.announce(TAB_EXITED, exitOf())).rejects.toThrow('relay broke')
    expect(calls).toContain('rooms.closed t1')
    expect(calls).toContain('secrets.forget t1')
  })

  it('a Discord part made after the subscription still hears exits', () => {
    let relay: { forget: (tabId: string) => void } | null = null
    const { moments, calls } = wired({ relay: () => relay })
    void moments.announce(TAB_EXITED, exitOf({ tabId: 'early' }))
    relay = { forget: (tabId) => void calls.push(`late relay.forget ${tabId}`) }
    void moments.announce(TAB_EXITED, exitOf({ tabId: 'late' }))
    expect(calls).toContain('late relay.forget late')
  })

  it('a teardown tells the butler and the scheduled run that held the tab', () => {
    const { moments, calls } = wired()
    void moments.announce(TAB_TORN_DOWN, exitOf({ left: { treeRoot: '/repo' } }))
    expect(calls).toEqual(['butler.onPtyExit t1', 'cron.onPtyExit t1 /repo'])
  })

  it('an unexpected teardown tells the window whether a scheduled run had started in the tab, before the run lets the tab go', () => {
    const { moments, calls } = wired()
    void moments.announce(TAB_TORN_DOWN, exitOf({ tabId: 'started', unexpected: true }))
    void moments.announce(TAB_TORN_DOWN, exitOf({ unexpected: true }))
    expect(calls.filter((c) => !c.startsWith('butler.'))).toEqual([
      'window.runStarted started true',
      'cron.onPtyExit started undefined',
      'window.runStarted t1 false',
      'cron.onPtyExit t1 undefined'
    ])
  })

  it('a sleeping tab closed for good is told to the butler', () => {
    const { moments, calls } = wired()
    void moments.announce(TAB_FORGOTTEN, 't1')
    expect(calls).toEqual(['butler.onPtyExit t1'])
  })
})
