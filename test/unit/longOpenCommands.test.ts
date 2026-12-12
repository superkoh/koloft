import { afterEach, describe, expect, it } from 'vitest'
import {
  A_KEPT_COMMAND_WORKS_FOR_MS_AFTER_IT_PRINTS,
  LongOpenCommands,
  ONLY_WAITS_AFTER_MS
} from '../../src/agents/kit/main/longOpenCommands'
import type { BackgroundItem } from '../../src/shared/types'

const TAB = 't1'
const MIN = 60_000
const cmd = (id: string, state: BackgroundItem['state'] = 'unknown'): BackgroundItem => ({
  id,
  kind: 'command',
  label: `until [ -f ${id} ]; do sleep 15; done`,
  state
})

let made: LongOpenCommands[] = []
afterEach(() => {
  made.forEach((m) => m.forget(TAB))
  made = []
})

function world() {
  const told = new Set<string>()
  const clock = { now: 1_000_000 }
  let shown: BackgroundItem[] = []
  const commands = new LongOpenCommands(
    { wasToldToCheck: (_tab, id) => told.has(id) },
    (_tab, items) => (shown = items),
    () => clock.now
  )
  made.push(commands)
  const pass = (ms: number): void => {
    clock.now += ms
    commands.look()
  }
  return { told, commands, pass, shown: () => shown }
}

describe('LongOpenCommands — a background command still open long after its turn ended', () => {
  it('is marked with how long it has run past the turn once it reaches the mark, and not before; a server or a monitor never is', () => {
    const w = world()
    const server: BackgroundItem = { id: 's', kind: 'server', label: 'http', state: 'waiting' }
    w.commands.given(TAB, [cmd('c1'), server])
    w.commands.turn(TAB, 'ended')
    w.pass(ONLY_WAITS_AFTER_MS - MIN)
    expect(w.shown()[0].ageMs).toBeUndefined()
    w.pass(2 * MIN)
    expect(w.shown()).toEqual([{ ...cmd('c1'), ageMs: ONLY_WAITS_AFTER_MS + MIN }, server])
  })

  it('counts only from the end of the turn: time it ran while the turn went on does not count, and a new turn starts the count over', () => {
    const w = world()
    w.commands.given(TAB, [cmd('c1', 'working')])
    w.commands.turn(TAB, 'working')
    w.pass(ONLY_WAITS_AFTER_MS * 2)
    expect(w.shown()[0].ageMs).toBeUndefined()
    w.commands.turn(TAB, 'ended')
    w.pass(ONLY_WAITS_AFTER_MS / 2)
    w.commands.turn(TAB, 'working')
    w.commands.turn(TAB, 'ended')
    w.pass(ONLY_WAITS_AFTER_MS / 2 + MIN)
    expect(w.shown()[0].ageMs).toBeUndefined()
  })

  it('a command that printed starts its count again from that moment, and once it reaches the mark still says how long it has run since the turn ended', () => {
    const w = world()
    w.commands.given(TAB, [cmd('c1')])
    w.commands.turn(TAB, 'ended')
    w.pass(ONLY_WAITS_AFTER_MS - MIN)
    w.commands.printed(TAB, ['c1'])
    w.pass(2 * MIN)
    expect(w.shown()[0].ageMs).toBeUndefined()
    w.pass(ONLY_WAITS_AFTER_MS)
    expect(w.shown()[0].ageMs).toBe(2 * ONLY_WAITS_AFTER_MS + MIN)
  })

  it('once its session was told to check it and kept it, it rests as a waiting command that says how long it has run, and works again only while it prints', () => {
    const w = world()
    w.commands.given(TAB, [cmd('c1')])
    w.commands.turn(TAB, 'ended')
    w.pass(ONLY_WAITS_AFTER_MS + 5 * MIN)
    w.told.add('c1')
    w.commands.turn(TAB, 'working')
    w.commands.turn(TAB, 'ended')
    w.pass(MIN)
    expect(w.shown()).toEqual([
      {
        id: 'c1',
        kind: 'waiter',
        label: cmd('c1').label,
        state: 'waiting',
        ageMs: ONLY_WAITS_AFTER_MS + 6 * MIN
      }
    ])
    w.commands.printed(TAB, ['c1'])
    expect(w.shown()).toEqual([cmd('c1', 'working')])
    w.pass(A_KEPT_COMMAND_WORKS_FOR_MS_AFTER_IT_PRINTS)
    expect(w.shown()[0]).toMatchObject({ kind: 'waiter', state: 'waiting' })
  })

  it('a command Koloft can stop can still be stopped once it rests as a waiting command', () => {
    const w = world()
    w.commands.given(TAB, [{ ...cmd('c1'), stoppable: true }])
    w.commands.turn(TAB, 'ended')
    w.pass(ONLY_WAITS_AFTER_MS + MIN)
    w.told.add('c1')
    w.pass(MIN)
    expect(w.shown()[0]).toMatchObject({ kind: 'waiter', stoppable: true })
  })

  it('a command that ended is gone, and one started later in the same tab counts from when it showed up', () => {
    const w = world()
    w.commands.given(TAB, [cmd('c1')])
    w.commands.turn(TAB, 'ended')
    w.pass(ONLY_WAITS_AFTER_MS - MIN)
    w.commands.given(TAB, [cmd('c2')])
    w.pass(2 * MIN)
    expect(w.shown()).toEqual([cmd('c2')])
  })
})
