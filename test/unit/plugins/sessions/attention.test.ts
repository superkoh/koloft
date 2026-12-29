import { describe, it, expect, vi } from 'vitest'
import { AttentionTracker, type SavedMark } from '../../../../src/plugins/sessions/main/attention'
import {
  asksTheOwner,
  isUnseenNews,
  sessionsAskingTheOwner,
  type AttentionEvent
} from '../../../../src/shared/types'
import { SessionBackends } from '../../../../src/core/agent/sessionBackends'
import { lifecycle, stubBackend } from '../../helpers/sessionBackendStub'

function makeTracker(lastRun?: SavedMark[]): {
  t: AttentionTracker
  changes: { pending: AttentionEvent[]; event: AttentionEvent | null }[]
} {
  const changes: { pending: AttentionEvent[]; event: AttentionEvent | null }[] = []
  const t = new AttentionTracker((pending, event) => changes.push({ pending, event }), lastRun)
  return { t, changes }
}

describe('attention — a session is marked as asking for as long as it asks', () => {
  it('starting to ask raises the mark with an event, and it goes, silently, the moment the session stops asking', () => {
    const { t, changes } = makeTracker()
    t.asking('tab-A', true, { sessionId: 'sid-A', asked: 'Which fix?' })
    expect(t.list()).toEqual([
      expect.objectContaining({ tabId: 'tab-A', kind: 'approval', asked: 'Which fix?' })
    ])
    expect(changes.at(-1)?.event).toMatchObject({ tabId: 'tab-A', kind: 'approval' })
    t.asking('tab-A', false)
    expect(t.list()).toEqual([])
    expect(changes.at(-1)?.event).toBeNull()
  })

  it('a session that goes on asking is not announced again, and a new question replaces the old sentence silently', () => {
    const { t, changes } = makeTracker()
    t.asking('tab-A', true, { asked: 'Which fix?' })
    const said = changes.length
    t.asking('tab-A', true, { asked: 'Which fix?' })
    expect(changes.length).toBe(said)
    t.asking('tab-A', true, { asked: 'Ship it?' })
    expect(t.list()[0]).toMatchObject({ kind: 'approval', asked: 'Ship it?' })
    expect(changes.at(-1)?.event).toBeNull()
  })

  it('a session that asks nothing is not marked', () => {
    const { t, changes } = makeTracker()
    t.asking('tab-A', false)
    expect(changes).toEqual([])
  })

  it('no status change touches the mark of a session that still asks', () => {
    const { t } = makeTracker()
    t.asking('tab-A', true)
    t.onStatusChange('tab-A', 'approval', 'waiting')
    t.onStatusChange('tab-A', 'waiting', 'working')
    expect(t.list()).toEqual([expect.objectContaining({ kind: 'approval' })])
  })

  it('a question closed with no answer leaves only the finished turn behind', () => {
    const { t } = makeTracker()
    t.asking('tab-A', true)
    t.asking('tab-A', false)
    t.onStatusChange('tab-A', 'approval', 'waiting')
    expect(t.list()).toEqual([expect.objectContaining({ kind: 'turn-done' })])
    expect(asksTheOwner(t.list()[0])).toBe(false)
  })

  it('a finished turn is replaced by the question the session then asks', () => {
    const { t } = makeTracker()
    t.onStatusChange('tab-A', 'working', 'waiting')
    t.asking('tab-A', true)
    expect(t.list()).toEqual([expect.objectContaining({ kind: 'approval' })])
  })

  it('only a session that asks holds its tab awake', () => {
    const { t } = makeTracker()
    t.asking('tab-A', true)
    t.onStatusChange('tab-B', 'working', 'waiting')
    expect(t.waitsOnApproval('tab-A')).toBe(true)
    expect(t.waitsOnApproval('tab-B')).toBe(false)
  })
})

describe('attention — a finished turn or an unexpected exit is news until the owner sees it', () => {
  it('a turn that ends with nobody watching is unseen news, with an event', () => {
    const { t, changes } = makeTracker()
    t.onStatusChange('tab-A', 'working', 'waiting')
    expect(t.list()).toEqual([expect.objectContaining({ tabId: 'tab-A', kind: 'turn-done' })])
    expect(isUnseenNews(t.list()[0])).toBe(true)
    expect(changes[0].event).toMatchObject({ tabId: 'tab-A', kind: 'turn-done' })
  })

  it('a turn that is its open starter’s to ask the owner about leaves no mark on the child’s own row and says nothing, and a question the child shows itself still waits for the owner', () => {
    const { t, changes } = makeTracker()
    t.turnIsItsStarters = (tabId) => tabId === 'child'
    t.onStatusChange('child', 'working', 'waiting')
    expect(t.list()).toEqual([])
    expect(changes.map((c) => c.event)).toEqual([])
    t.asking('child', true)
    expect(t.waitsOnApproval('child')).toBe(true)
  })

  it('a turn that ends, or a process that exits, in the tab the owner watches is seen from the start and says nothing', () => {
    const { t, changes } = makeTracker()
    t.watching = () => 'tab-A'
    t.onStatusChange('tab-A', 'working', 'waiting')
    t.onExited('tab-B')
    t.watching = () => 'tab-C'
    t.onExited('tab-C')
    expect(t.list().map((e) => [e.tabId, isUnseenNews(e)])).toEqual([
      ['tab-A', false],
      ['tab-B', true],
      ['tab-C', false]
    ])
    expect(changes.map((c) => c.event?.tabId)).toEqual([undefined, 'tab-B', undefined])
  })

  it('looking at a tab turns its news seen, silently, by its tab or by its session; the mark itself stays, and a question is never seen away', () => {
    const { t, changes } = makeTracker()
    t.onStatusChange('tab-A', 'working', 'waiting')
    t.onExited('tab-B', { sessionId: 'sid-B' })
    t.asking('tab-C', true)
    t.seen('tab-A')
    t.seen('another-tab-of-it', 'sid-B')
    t.seen('tab-C')
    expect(t.list().map((e) => [e.kind, isUnseenNews(e)])).toEqual([
      ['turn-done', false],
      ['exited', false],
      ['approval', false]
    ])
    expect(asksTheOwner(t.list()[2])).toBe(true)
    expect(changes.at(-1)?.event).toBeNull()
    const said = changes.length
    t.seen('tab-A')
    expect(changes.length).toBe(said)
  })

  it('the session going back to work clears its news', () => {
    const { t, changes } = makeTracker()
    t.onStatusChange('tab-A', 'working', 'waiting')
    t.onStatusChange('tab-A', 'waiting', 'idle')
    expect(t.list()).toHaveLength(1)
    t.onStatusChange('tab-A', 'idle', 'working')
    expect(changes.at(-1)).toMatchObject({ event: null, pending: [] })
  })

  it('a turn that ends while the session waits on other work, or whose reply someone else has taken, leaves no mark and says nothing', () => {
    const { t, changes } = makeTracker()
    t.waitsOnAnother = (tabId) => tabId === 'tab-A'
    t.turnTakenElsewhere = (tabId) => tabId === 'tab-B'
    t.onStatusChange('tab-A', 'working', 'waiting')
    t.onStatusChange('tab-B', 'working', 'waiting')
    expect(changes).toEqual([])
    t.asking('tab-B', true)
    expect(t.list()).toEqual([expect.objectContaining({ tabId: 'tab-B', kind: 'approval' })])
  })

  it('a finished turn whose reply turns out, once it is over, not to have been taken elsewhere leaves its mark, with an event the first time it is told', () => {
    const { t, changes } = makeTracker()
    let taken = true
    t.turnTakenElsewhere = () => taken
    t.onStatusChange('tab-A', 'working', 'waiting', { sessionId: 'sid-A' })
    expect(changes).toEqual([])
    taken = false
    t.turnNotTakenElsewhereAfterAll('tab-A', { sessionId: 'sid-A' })
    t.turnNotTakenElsewhereAfterAll('tab-A', { sessionId: 'sid-A' })
    const mark = expect.objectContaining({ tabId: 'tab-A', kind: 'turn-done', sessionId: 'sid-A' })
    expect(t.list()).toEqual([mark])
    expect(changes.flatMap((c) => c.event ?? [])).toEqual([mark])
  })

  it('a reply that was not taken elsewhere after all leaves a question the session asks meanwhile as it is, and marks no turn that waits on other work or is its starter’s', () => {
    const { t, changes } = makeTracker()
    t.waitsOnAnother = (tabId) => tabId === 'tab-B'
    t.turnIsItsStarters = (tabId) => tabId === 'tab-C'
    t.asking('tab-A', true, { asked: 'Which fix?' })
    const said = changes.length
    for (const tab of ['tab-A', 'tab-B', 'tab-C']) t.turnNotTakenElsewhereAfterAll(tab, {})
    expect(t.list()).toEqual([
      expect.objectContaining({ tabId: 'tab-A', kind: 'approval', asked: 'Which fix?' })
    ])
    expect(changes).toHaveLength(said)
  })

  it('a first report of waiting, or waiting going idle, is no finished turn', () => {
    const { t, changes } = makeTracker()
    t.onStatusChange('tab-A', undefined, 'waiting')
    t.onStatusChange('tab-A', 'waiting', 'idle')
    expect(changes).toEqual([])
  })

  it('a process that exits while it asks is news, not a question: a dead session never advertises a prompt', () => {
    const { t } = makeTracker()
    t.asking('tab-A', true)
    t.onExited('tab-A')
    expect(t.list()).toEqual([expect.objectContaining({ kind: 'exited' })])
    expect(asksTheOwner(t.list()[0])).toBe(false)
  })

  it('a second turn finishing behind news not cleared yet updates the mark without a new event', () => {
    const { t, changes } = makeTracker()
    t.onStatusChange('tab-A', 'working', 'waiting')
    const said = changes.filter((c) => c.event).length
    t.onStatusChange('tab-A', 'working', 'waiting')
    expect(t.list()).toHaveLength(1)
    expect(changes.filter((c) => c.event).length).toBe(said)
  })

  it('a turn that only answered Koloft’s nudge, with no question, leaves its mark but says nothing', () => {
    const { t, changes } = makeTracker()
    t.onlyAnsweredANudge = (tabId) => tabId === 'tab-A'
    t.onStatusChange('tab-A', 'working', 'waiting')
    expect(t.list()).toEqual([expect.objectContaining({ tabId: 'tab-A', kind: 'turn-done' })])
    expect(changes.map((c) => c.event)).toEqual([null])
  })
})

// CODEX§21
describe('attention — a conversation that works on with no tab on it', () => {
  const left = { sessionId: 'sid-left', title: 'Fix login' }

  it('counts as asking the owner, with a notification, until its ask is answered, and its ended turn is news, with why when it failed; an interrupted one raises nothing', () => {
    const { t, changes } = makeTracker()
    const saidOf = (since: number) => changes.slice(since).flatMap((c) => c.event?.kind ?? [])
    t.unseenTurn('working', left)
    expect(changes.map((c) => c.event)).not.toContainEqual(expect.anything())
    t.unseenTurn('approval', { ...left, asked: 'Wants to run: npm test' })
    expect(sessionsAskingTheOwner(t.list())).toEqual([
      expect.objectContaining({ ...left, kind: 'approval', asked: 'Wants to run: npm test' })
    ])
    expect(saidOf(0)).toEqual(['approval'])
    t.unseenTurn('working', left)
    expect(t.list()).toEqual([])

    t.unseenTurn('ended', left)
    expect(t.list()).toEqual([expect.objectContaining({ ...left, kind: 'turn-done' })])
    t.unseenTurn('working', left)
    t.unseenTurn('ended', left, 'quota hit')
    expect(t.list()).toEqual([
      expect.objectContaining({ ...left, kind: 'turn-failed', error: 'quota hit' })
    ])
    expect(saidOf(0)).toEqual(['approval', 'turn-done', 'turn-failed'])

    t.unseenTurn('approval', left)
    const beforeItWasCutOff = changes.length
    t.unseenTurn('gone', left)
    expect(t.list()).toEqual([])
    expect(saidOf(beforeItWasCutOff)).toEqual([])
  })

  it('takes its ask along to the tab that shows it again: one mark, the same ask, told once', () => {
    const { t, changes } = makeTracker()
    t.unseenTurn('approval', { ...left, asked: 'Wants to run: npm test' })
    const told = changes.length
    t.bound('tab-A', 'sid-left')
    t.asking('tab-A', true, { ...left, asked: 'Wants to run: npm test' })
    expect(t.list()).toEqual([expect.objectContaining({ tabId: 'tab-A', kind: 'approval' })])
    expect(changes.slice(told).flatMap((c) => c.event ?? [])).toEqual([])
    t.asking('tab-A', false)
    expect(t.list()).toEqual([])
  })

  it('and an ask through Koloft on the tab that left it never touch each other, whatever becomes of either; once the tab goes back to it while both are open they are one ask, not announced again, and a quit saves its own question', () => {
    const onTheTab = { sessionId: 'sid-new', title: 'New work' }
    const itsAsk = { ...left, asked: 'Wants to run: npm test' }
    const koloftAsks = (t: AttentionTracker): void => t.asking('tab-A', true, onTheTab, false, true)
    const { t } = makeTracker()
    const becomes = [
      ['asks', () => t.unseenTurn('approval', itsAsk), ['approval']],
      ['is answered', () => t.unseenTurn('working', left), []],
      ['ends', () => t.unseenTurn('ended', left), ['turn-done']],
      ['asks again', () => t.unseenTurn('approval', itsAsk), ['approval']],
      ['fails', () => t.unseenTurn('ended', left, 'quota hit'), ['turn-failed']]
    ] as const
    for (const [what, happens, itsMark] of becomes) {
      koloftAsks(t)
      happens()
      const ofTheTab = t.list().filter((e) => e.tabId === 'tab-A')
      const ofTheLeftOne = t.list().filter((e) => e.tabId !== 'tab-A')
      expect(ofTheTab, what).toEqual([expect.objectContaining({ ...onTheTab, kind: 'approval' })])
      expect(
        ofTheLeftOne.map((e) => e.kind),
        what
      ).toEqual(itsMark)
      const asking = sessionsAskingTheOwner(t.list()).map((e) => e.sessionId)
      expect(asking.includes('sid-new'), what).toBe(true)
      expect(asking.includes('sid-left'), what).toBe(ofTheLeftOne.some(asksTheOwner))
      t.asking('tab-A', false)
      expect(t.list(), what).toEqual(ofTheLeftOne)
    }

    const { t: goesBack, changes } = makeTracker()
    goesBack.unseenTurn('approval', itsAsk)
    koloftAsks(goesBack)
    const told = changes.length
    for (const step of [
      () => goesBack.bound('tab-A', 'sid-left'),
      () => goesBack.asking('tab-A', true, itsAsk)
    ]) {
      step()
      expect(goesBack.list()).toEqual([
        expect.objectContaining({ tabId: 'tab-A', kind: 'approval' })
      ])
      expect(goesBack.whatOutlivesAQuit()).toEqual([
        expect.objectContaining({ ...itsAsk, tabId: 'tab-A' })
      ])
    }
    expect(changes.slice(told).flatMap((c) => c.event ?? [])).toEqual([])
  })
})

describe('attention — an ask through Koloft (a page’s permission, a password, a change to the Instructions) shows over its row’s own mark and never touches it', () => {
  const OF_A = { sessionId: 'sid-A', title: 'Fix' }
  function koloftAsks(t: AttentionTracker): void {
    t.asking('tab-A', true, OF_A, false, true)
  }
  function itsOwnBoxAsks(t: AttentionTracker): void {
    const question = { asked: 'Which fix?', questionInFull: 'Which fix?\n- A' }
    t.asking('tab-A', true, { ...OF_A, ...question }, false, false)
  }
  function nothingAsks(t: AttentionTracker): void {
    t.asking('tab-A', false)
  }
  function askingThroughKoloft(): ReturnType<typeof makeTracker> {
    const made = makeTracker()
    koloftAsks(made.t)
    return made
  }
  function endsItsTurn(t: AttentionTracker, failedError?: string): void {
    t.onStatusChange('tab-A', 'working', 'waiting', OF_A, failedError)
  }
  const announced = (changes: { event: AttentionEvent | null }[]): (string | undefined)[] =>
    changes.flatMap((c) => (c.event ? [c.event.kind] : []))
  const afterKoloftQuits = (t: AttentionTracker): AttentionEvent[] =>
    makeTracker(JSON.parse(JSON.stringify(t.whatOutlivesAQuit())) as SavedMark[]).t.list()

  it('a turn that finishes under the ask shows, silently, once the ask is over: unseen, or seen when the owner watched it end or has looked at the tab since', () => {
    const owners: [string, (t: AttentionTracker) => void, boolean][] = [
      ['away', (t) => endsItsTurn(t), true],
      [
        'watching as it ended, and elsewhere by the answer',
        (t) => {
          t.watching = () => 'tab-A'
          endsItsTurn(t)
          t.watching = () => null
        },
        false
      ],
      [
        'watching only by the answer',
        (t) => {
          endsItsTurn(t)
          t.seen('tab-A')
        },
        false
      ]
    ]
    for (const [owner, turn, unseen] of owners) {
      const { t, changes } = askingThroughKoloft()
      turn(t)
      expect(t.list(), owner).toEqual([expect.objectContaining({ kind: 'approval' })])
      nothingAsks(t)
      expect(t.list(), owner).toEqual([expect.objectContaining({ ...OF_A, kind: 'turn-done' })])
      expect(isUnseenNews(t.list()[0]), owner).toBe(unseen)
      expect(announced(changes), owner).toEqual(['approval'])
    }
  })

  it('a turn that fails under the ask shows as failed, with its error, silently, once the ask is over', () => {
    const { t, changes } = askingThroughKoloft()
    endsItsTurn(t)
    t.onTurnFailed('tab-A', '429 limit', OF_A)
    expect(t.waitsOnApproval('tab-A')).toBe(true)
    nothingAsks(t)
    expect(t.list()).toEqual([expect.objectContaining({ kind: 'turn-failed', error: '429 limit' })])
    expect(announced(changes)).toEqual(['approval'])
  })

  it('whether a turn that ended under the ask is the owner’s is judged as it ends, or as its text comes when it owes a reply, not at the answer', () => {
    const holds: [string, (t: AttentionTracker, on: boolean) => void][] = [
      ['taken on Discord', (t, on) => (t.turnTakenElsewhere = () => on)],
      ['waits on another session', (t, on) => (t.waitsOnAnother = () => on)],
      ['its starter’s', (t, on) => (t.turnIsItsStarters = () => on)]
    ]
    for (const [why, hold] of holds)
      for (const heldAsItEnds of [true, false]) {
        const { t } = askingThroughKoloft()
        hold(t, heldAsItEnds)
        endsItsTurn(t)
        hold(t, !heldAsItEnds)
        nothingAsks(t)
        expect(
          t.list().map((e) => e.kind),
          `${why}: ${heldAsItEnds}`
        ).toEqual(heldAsItEnds ? [] : ['turn-done'])
      }

    const { t, changes } = askingThroughKoloft()
    t.owesItsReply = () => true
    endsItsTurn(t)
    expect(t.whatOutlivesAQuit()).toEqual([])
    t.turnTextArrived('tab-A', true)
    nothingAsks(t)
    expect(t.list()).toEqual([expect.objectContaining({ kind: 'turn-done' })])
    expect(announced(changes)).toEqual(['approval'])
  })

  it('the session going back to work under the ask leaves nothing once the ask is over', () => {
    const { t } = askingThroughKoloft()
    endsItsTurn(t)
    t.onStatusChange('tab-A', 'waiting', 'working')
    expect(t.waitsOnApproval('tab-A')).toBe(true)
    nothingAsks(t)
    expect(t.list()).toEqual([])
  })

  it('a finished turn, a failed turn or a question of last run still to be asked again, there before the ask came, is what a quit saves and is there again once the ask is over', () => {
    const before: [string, SavedMark][] = [
      ['a finished turn', { ...OF_A, tabId: 'tab-A', kind: 'turn-done', at: 1, seen: true }],
      ['a failed turn', { ...OF_A, tabId: 'tab-A', kind: 'turn-failed', at: 1, error: '429' }],
      [
        'a question of last run',
        { ...OF_A, tabId: 'tab-A', kind: 'approval', at: 1, asked: 'Q?', questionInFull: 'Q?' }
      ]
    ]
    for (const [what, saved] of before) {
      const { t, changes } = makeTracker([saved])
      const was = t.list()
      koloftAsks(t)
      expect(t.list(), what).toEqual([expect.objectContaining({ kind: 'approval' })])
      expect(announced(changes), what).toEqual(['approval'])
      expect(t.whatOutlivesAQuit(), what).toEqual(was)
      nothingAsks(t)
      expect(t.list(), what).toEqual(was)
    }
  })

  it('the agent’s own question box and an ask through Koloft that overlap are one ask, announced once and under one time, and only the box comes back after Koloft quits', () => {
    const now = vi.spyOn(Date, 'now')
    const boxComesBack = [
      expect.objectContaining({ wasAsking: true, questionInFull: 'Which fix?\n- A' })
    ]
    const orders: [string, [(t: AttentionTracker) => void, unknown[]][]][] = [
      [
        'Koloft’s first, the box closed first',
        [
          [koloftAsks, []],
          [itsOwnBoxAsks, boxComesBack],
          [koloftAsks, []]
        ]
      ],
      [
        'the box first, closed first',
        [
          [itsOwnBoxAsks, boxComesBack],
          [koloftAsks, []]
        ]
      ],
      [
        'Koloft’s first, over first',
        [
          [koloftAsks, []],
          [itsOwnBoxAsks, boxComesBack]
        ]
      ]
    ]
    for (const [order, steps] of orders) {
      const { t, changes } = makeTracker()
      steps.forEach(([step, comesBack], i) => {
        now.mockReturnValue(i + 1)
        step(t)
        expect(t.list(), order).toEqual([expect.objectContaining({ kind: 'approval', at: 1 })])
        expect(afterKoloftQuits(t), order).toEqual(comesBack)
      })
      expect(announced(changes), order).toEqual(['approval'])
      nothingAsks(t)
      expect(t.list(), order).toEqual([])
    }
    now.mockRestore()

    const { t } = askingThroughKoloft()
    itsOwnBoxAsks(t)
    koloftAsks(t)
    expect(t.list()[0]).not.toHaveProperty('questionInFull')
  })

  it('a process that exits under the ask is news at once, announced, and the ask is gone', () => {
    const { t, changes } = askingThroughKoloft()
    t.onExited('tab-A', OF_A)
    expect(t.list()).toEqual([expect.objectContaining({ kind: 'exited' })])
    expect(t.hasAsk('tab-A')).toBe(false)
    expect(announced(changes)).toEqual(['approval', 'exited'])
  })
})

describe('attention — the sessions asking the owner are one list', () => {
  const mark = (tabId: string, more: Partial<AttentionEvent>): AttentionEvent => ({
    tabId,
    kind: 'turn-done',
    at: 0,
    ...more
  })

  it('lists each asking session once, oldest first, and leaves out news, seen or not', () => {
    const asking = sessionsAskingTheOwner([
      mark('tab-news', { at: 1 }),
      mark('tab-late', { kind: 'approval', at: 5, sessionId: 'sid-late' }),
      mark('tab-exited', { kind: 'exited', at: 2 }),
      mark('tab-asleep', { wasAsking: true, at: 3, sessionId: 'sid-asleep' }),
      mark('tab-asleep:restarting', { wasAsking: true, at: 4, sessionId: 'sid-asleep' }),
      mark('tab-seen', { seen: true, at: 6 })
    ])
    expect(asking.map((e) => e.tabId)).toEqual(['tab-asleep', 'tab-late'])
  })

  it('two tabs that ask before their sessions have an id count as two', () => {
    const asking = sessionsAskingTheOwner([
      mark('tab-a', { kind: 'approval', at: 1, sessionId: '' }),
      mark('tab-b', { kind: 'approval', at: 2, sessionId: '' })
    ])
    expect(asking.map((e) => e.tabId)).toEqual(['tab-a', 'tab-b'])
  })
})

describe('attention — title and session snapshot survive the session they name', () => {
  it('the raise-time title and session id ride on the event (an exited session is untracked later)', () => {
    const { t } = makeTracker()
    t.onExited('tab-A', { title: 'Fix the WebGL garbling', sessionId: 'sid-A' })
    expect(t.list()).toEqual([
      expect.objectContaining({ title: 'Fix the WebGL garbling', sessionId: 'sid-A' })
    ])
  })

  it('clearing a session drops its mark, whatever tab raised it', () => {
    const { t, changes } = makeTracker()
    t.onExited('tab-A', { sessionId: 'sid-A' })
    t.onExited('tab-B', { sessionId: 'sid-B' })
    t.clearSession('sid-A')
    expect(t.list()).toEqual([expect.objectContaining({ tabId: 'tab-B' })])
    expect(changes.at(-1)).toMatchObject({ event: null })
  })
})

describe('attention — marks outlive a Koloft restart', () => {
  const lastRun: SavedMark[] = [
    { tabId: 'old-1', kind: 'turn-done', at: 1, title: 'Done one', sessionId: 'sid-1' },
    { tabId: 'old-2', kind: 'approval', at: 2, sessionId: 'sid-2', asked: 'Which fix?' },
    { tabId: 'old-3', kind: 'exited', at: 3, sessionId: 'sid-3', seen: true }
  ]
  const QUESTIONS_KOLOFT_CLOSED: [string, Partial<SavedMark>][] = [
    ['a question of its own', { questionInFull: 'Which fix?\n- A' }],
    ['a plan it asked to approve', { planInFull: '1. Fix auth' }],
    ['the question a nudge had it ask', { questionOfANudge: true }]
  ]

  it('loads the last run’s marks silently — no notification or sound on launch', () => {
    const { t, changes } = makeTracker(lastRun)
    expect(changes).toEqual([])
    expect(t.list().map((e) => e.sessionId)).toEqual(['sid-1', 'sid-2', 'sid-3'])
  })

  it('a session that was asking still counts as asking, with the sentence it asked, though its prompt may have died with the process; news stays news, seen or not as it was', () => {
    const { t } = makeTracker(lastRun)
    const [news, asked, seen] = t.list()
    expect(asked).toMatchObject({ kind: 'turn-done', wasAsking: true, asked: 'Which fix?' })
    expect(sessionsAskingTheOwner(t.list())).toEqual([asked])
    expect(isUnseenNews(news)).toBe(true)
    expect(isUnseenNews(seen)).toBe(false)
  })

  it('a mark an older Koloft saved as only news comes back as unseen news', () => {
    const savedAsOnlyNews: SavedMark = Object.assign({}, lastRun[0], { fyi: true })
    const [mark] = makeTracker([savedAsOnlyNews]).t.list()
    expect(mark).not.toHaveProperty('fyi')
    expect(isUnseenNews(mark)).toBe(true)
  })

  it('a session that turns out to still show its ask after the restart is the same ask, under the same time, and silent, as the owner was told already', () => {
    const { t, changes } = makeTracker(lastRun)
    t.bound('tab-new', 'sid-2')
    expect(t.list()).toContainEqual(
      expect.objectContaining({ tabId: 'tab-new', kind: 'turn-done', wasAsking: true, at: 2 })
    )
    t.asking('tab-new', true, { sessionId: 'sid-2' })
    const again = t.list().find((e) => e.tabId === 'tab-new')
    expect(again).toMatchObject({ kind: 'approval', at: 2 })
    expect(again?.wasAsking).toBeUndefined()
    expect(changes.at(-1)?.event).toBeNull()
  })

  it('a reattached tab that shows its ask before it binds keeps asking once bound, as the same ask as before the restart', () => {
    const { t } = makeTracker(lastRun)
    t.asking('tab-new', true)
    t.bound('tab-new', 'sid-2')
    expect(t.list().filter((e) => e.sessionId === 'sid-2')).toEqual([
      expect.objectContaining({ tabId: 'tab-new', kind: 'approval', at: 2 })
    ])
  })

  it('a reattached tab of a session that outlives Koloft, which works once before it shows its ask again, keeps that ask as the same one, silently; a second working clears it', () => {
    const { t, changes } = makeTracker(lastRun)
    t.outlivesKoloft = () => true
    t.bound('tab-new', 'sid-2')
    t.onStatusChange('tab-new', undefined, 'waiting')
    t.onStatusChange('tab-new', 'waiting', 'working')
    t.asking('tab-new', true, { sessionId: 'sid-2' })
    expect(t.list().find((e) => e.tabId === 'tab-new')).toMatchObject({ kind: 'approval', at: 2 })
    expect(changes.at(-1)?.event).toBeNull()

    const other = makeTracker(lastRun).t
    other.outlivesKoloft = () => true
    other.bound('tab-new', 'sid-2')
    other.onStatusChange('tab-new', 'waiting', 'working')
    other.onStatusChange('tab-new', 'working', 'waiting')
    other.onStatusChange('tab-new', 'waiting', 'working')
    expect(other.list().filter((e) => e.sessionId === 'sid-2')).toEqual([])
  })

  it('a session that stopped with Koloft clears its ask on its first working, as that is the owner moving on', () => {
    const { t } = makeTracker(lastRun)
    t.bound('tab-new', 'sid-2')
    t.onStatusChange('tab-new', 'waiting', 'working')
    expect(t.list().filter((e) => e.sessionId === 'sid-2')).toEqual([])
  })

  it('a question a session was asking when Koloft quit is to be asked again once its tab is back, with every question it held, through its own session binding again, and only once, and is found by its session even before a tab is back for it; an approval it waited on is not', () => {
    const question = 'Which fix?\n- The small one\n- The big one'
    const { t } = makeTracker([{ ...lastRun[1], questionInFull: question }])
    expect(t.sessionAsksAgainOnceOpened('sid-2')).toBe(true)
    t.bound('tab-new', 'sid-2')
    t.clear('tab-new', 'sid-2')
    expect(t.asksAgainOnceOpened('tab-new')).toBe(true)
    expect(t.questionToAskAgain('tab-new')).toEqual({
      kind: 'questions',
      question,
      itsOwn: true
    })
    expect(t.askedAgain('tab-new')).toBe(true)
    expect(t.asksAgainOnceOpened('tab-new')).toBe(false)
    expect(t.sessionAsksAgainOnceOpened('sid-2')).toBe(false)
    expect(t.list()[0]).toMatchObject({ tabId: 'tab-new', wasAsking: true, asked: 'Which fix?' })

    const plan = '1. Refactor auth\n2. Add tests'
    const { t: planned } = makeTracker([
      { ...lastRun[1], asked: 'Asks: Approve this plan?', planInFull: plan }
    ])
    planned.bound('tab-plan', 'sid-2')
    planned.clear('tab-plan', 'sid-2')
    expect(planned.asksAgainOnceOpened('tab-plan')).toBe(true)
    expect(planned.questionToAskAgain('tab-plan')).toEqual({ kind: 'plan', plan })
    expect(planned.askedAgain('tab-plan')).toBe(true)
    expect(planned.asksAgainOnceOpened('tab-plan')).toBe(false)
    expect(planned.list()[0]).not.toHaveProperty('planInFull')
    expect(planned.list()[0]).toMatchObject({
      tabId: 'tab-plan',
      wasAsking: true,
      asked: 'Asks: Approve this plan?'
    })

    const { t: approval } = makeTracker([lastRun[1]])
    expect(approval.sessionAsksAgainOnceOpened('sid-2')).toBe(false)
    approval.bound('tab-new', 'sid-2')
    expect(approval.asksAgainOnceOpened('tab-new')).toBe(false)
  })

  it('a question still to be asked again when Koloft quits once more is still to be asked again, and the owner speaking to its session first drops it', () => {
    const question = 'Which fix?\n- The small one'
    const { t } = makeTracker([{ ...lastRun[1], questionInFull: question }])
    const { t: next } = makeTracker(t.list() as SavedMark[])
    next.bound('tab-new', 'sid-2')
    expect(next.questionToAskAgain('tab-new')).toEqual({
      kind: 'questions',
      question,
      itsOwn: true
    })
    next.askedAgain('tab-new')
    next.onStatusChange('tab-new', 'waiting', 'working')
    expect(next.asksAgainOnceOpened('tab-new')).toBe(false)
  })

  it('a question whose session still shows it after the restart is not to be asked again, and one asked afresh replaces the question kept: a question or a plan shown after the other, whether Koloft can tell whose it is or not, is the only one kept, while an ask not read yet leaves what was kept', () => {
    const { t } = makeTracker([{ ...lastRun[1], questionInFull: 'Which fix?\n- A' }])
    t.bound('tab-new', 'sid-2')
    t.asking('tab-new', true, {
      sessionId: 'sid-2',
      asked: 'Which fix?',
      questionInFull: 'Which fix?\n- A'
    })
    expect(t.asksAgainOnceOpened('tab-new')).toBe(false)
    t.asking('tab-new', true, {})
    expect(t.questionToAskAgain('tab-new')).toEqual({
      kind: 'questions',
      question: 'Which fix?\n- A',
      itsOwn: true
    })
    t.asking('tab-new', true, { asked: 'Asks: Approve this plan?', planInFull: '1. Ship' }, false)
    expect(t.list()[0]).not.toHaveProperty('questionInFull')
    expect(t.list()[0]).toMatchObject({ planInFull: '1. Ship' })
    t.asking('tab-new', true, {})
    expect(t.list()[0]).toMatchObject({ planInFull: '1. Ship' })
    t.asking('tab-new', true, { asked: 'Asks: Which colour?', questionInFull: 'Which colour?' })
    expect(t.questionToAskAgain('tab-new')).toMatchObject({ question: 'Which colour?' })
    expect(t.list()[0]).not.toHaveProperty('planInFull')
    t.asking('tab-new', true, { asked: 'Asks: Approve this plan?', planInFull: '2. Ship later' })
    expect(t.questionToAskAgain('tab-new')).toEqual({ kind: 'plan', plan: '2. Ship later' })
    expect(t.list()[0]).not.toHaveProperty('questionInFull')
    t.asking('tab-new', true, { asked: 'Wants to run: ls' }, false)
    expect(t.list()[0]).not.toHaveProperty('questionInFull')
    expect(t.list()[0]).not.toHaveProperty('planInFull')
  })

  for (const [whose, mark] of QUESTIONS_KOLOFT_CLOSED) {
    it(`${whose} of a session that outlives Koloft is not asked again, as Koloft did not close it; shown there again it is asked now, silently, and a nudge’s only if it was before, while a question asked after it is answered never is`, () => {
      const { t, changes } = makeTracker([{ ...lastRun[1], ...mark }])
      t.outlivesKoloft = () => true
      t.bound('tab-new', 'sid-2')
      expect(t.asksAgainOnceOpened('tab-new')).toBe(false)

      t.onStatusChange('tab-new', 'waiting', 'working')
      t.asking('tab-new', true, { sessionId: 'sid-2', asked: 'Which fix?' })
      expect(t.list()).toEqual([expect.objectContaining({ kind: 'approval', at: 2 })])
      expect(changes.every((c) => c.event === null)).toBe(true)
      expect(t.list()[0].questionOfANudge).toBe(mark.questionOfANudge)

      t.asking('tab-new', false)
      t.asking('tab-new', true, { sessionId: 'sid-2', asked: 'Which colour?' })
      expect(t.list()[0].questionOfANudge).toBeUndefined()
    })

    it(`${whose} of a session resumed in a tab that attached to another session that outlived Koloft is asked again`, () => {
      const { t } = makeTracker([{ ...lastRun[1], ...mark }])
      t.outlivesKoloft = () => true
      t.bound('tab-new', 'sid-attached')
      t.bound('tab-new', 'sid-2')
      expect(t.asksAgainOnceOpened('tab-new')).toBe(true)
    })

    for (const [howTheyEnd, end] of [
      ['finish', (t) => t.onStatusChange('tab-new', 'working', 'waiting', { sessionId: 'sid-2' })],
      ['stop on an error', (t) => t.onTurnFailed('tab-new', 'overloaded', { sessionId: 'sid-2' })]
    ] satisfies [string, (t: AttentionTracker) => void][])
      it(`${whose} still to be asked again stays marked, and is still asked again, through turns other sessions’ messages start that ${howTheyEnd}, however many, until the owner speaks to it, even in the middle of such a turn`, () => {
        const { t } = makeTracker([{ ...lastRun[1], ...mark }])
        t.bound('tab-new', 'sid-2')
        const reask = t.questionToAskAgain('tab-new')
        for (let turn = 0; turn < 2; turn++) {
          t.onStatusChange('tab-new', 'waiting', 'working')
          end(t)
          expect(t.list()).toEqual([
            expect.objectContaining({ tabId: 'tab-new', wasAsking: true, asked: 'Which fix?' })
          ])
          expect(t.asksAgainOnceOpened('tab-new')).toBe(true)
          expect(t.questionToAskAgain('tab-new')).toEqual(reask)
        }

        t.onStatusChange('tab-new', 'waiting', 'working')
        const theOwnerSpeaks = t.askedAgain('tab-new')
        expect(theOwnerSpeaks).toBe(true)
        end(t)
        expect(t.asksAgainOnceOpened('tab-new')).toBe(false)
        expect(sessionsAskingTheOwner(t.list())).toEqual([])
      })

    it(`${whose} of a session that outlives Koloft keeps its mark when its tab binds to it again`, () => {
      const { t } = makeTracker([{ ...lastRun[1], ...mark }])
      t.outlivesKoloft = () => true
      t.bound('tab-new', 'sid-2')
      t.clear('tab-new', 'sid-2')
      t.bound('tab-new', 'sid-2')
      expect(t.list().find((e) => e.sessionId === 'sid-2')).toMatchObject({
        tabId: 'tab-new',
        wasAsking: true
      })
    })

    for (const outlives of [false, true])
      it(`a tab asleep with ${whose} still to be asked again keeps it through every edge its ending process sends${outlives ? ', though it had attached to a session that outlived Koloft' : ''}`, () => {
        const { t } = makeTracker([{ ...lastRun[1], ...mark }])
        t.outlivesKoloft = () => outlives
        t.bound('tab-new', 'sid-2')
        t.asleep = () => true
        t.onStatusChange('tab-new', 'working', 'waiting')
        t.onExited('tab-new')
        expect(t.asksAgainOnceOpened('tab-new')).toBe(true)
      })
  }

  it('what was heard of a turn another session’s message started while a question was still to be asked again never speaks for the turn after it, which the owner spoke in: that one leaves its finished mark', () => {
    const { t } = makeTracker([{ ...lastRun[1], questionInFull: 'Which fix?' }])
    t.bound('tab-new', 'sid-2')
    t.onStatusChange('tab-new', 'waiting', 'working')
    const itsReplyWentToThatSession = true
    t.turnTextArrived('tab-new', itsReplyWentToThatSession)
    t.onStatusChange('tab-new', 'working', 'waiting', { sessionId: 'sid-2' })
    expect(t.asksAgainOnceOpened('tab-new')).toBe(true)

    t.onStatusChange('tab-new', 'waiting', 'working')
    t.askedAgain('tab-new')
    t.onStatusChange('tab-new', 'working', 'waiting', { sessionId: 'sid-2' })
    expect(t.list()).toEqual([
      expect.objectContaining({ tabId: 'tab-new', kind: 'turn-done', sessionId: 'sid-2' })
    ])
    expect(sessionsAskingTheOwner(t.list())).toEqual([])
  })

  it('a question or plan stopped by its own tab restarting is not asked again', () => {
    const { t } = makeTracker()
    t.asking('tab-A', true, {
      sessionId: 'sid-A',
      asked: 'Which fix?',
      questionInFull: 'Which fix?'
    })
    t.tabStopping('tab-A', true)
    t.bound('tab-A', 'sid-A')
    expect(t.list()[0]).toMatchObject({ tabId: 'tab-A', stoppedByRestart: true })
    expect(t.asksAgainOnceOpened('tab-A')).toBe(false)

    const { t: planned } = makeTracker()
    planned.asking('tab-P', true, {
      sessionId: 'sid-P',
      asked: 'Asks: Approve this plan?',
      planInFull: '1. Ship'
    })
    planned.tabStopping('tab-P', true)
    planned.bound('tab-P', 'sid-P')
    expect(planned.asksAgainOnceOpened('tab-P')).toBe(false)
  })

  it('a turn a resumed session finishes after an ask it was asking is new, and notified', () => {
    const { t, changes } = makeTracker(lastRun)
    t.outlivesKoloft = () => true
    t.bound('tab-new', 'sid-2')
    t.onStatusChange('tab-new', 'waiting', 'working')
    t.onStatusChange('tab-new', 'working', 'waiting', { sessionId: 'sid-2' })
    expect(changes.at(-1)?.event).toMatchObject({ tabId: 'tab-new', kind: 'turn-done' })
  })
})

describe('attention — a mark of last run whose session no row can show goes once the sessions are listed', () => {
  const UUID = '00000000-0000-4000-8000-000000000001'
  const OF_A_REMOVED_AGENT = `muse:local:${UUID}`
  const LISTED = `codex:local:${UUID}`
  const NO_AGENT_LISTS = `codex:local:00000000-0000-4000-8000-000000000002`
  const lastRun: SavedMark[] = [
    { tabId: 'old-1', kind: 'turn-done', at: 1, sessionId: OF_A_REMOVED_AGENT },
    { tabId: 'old-2', kind: 'turn-done', at: 2, sessionId: NO_AGENT_LISTS },
    { tabId: 'old-3', kind: 'turn-done', at: 3, sessionId: LISTED }
  ]
  const listedNow = new Set([LISTED])
  function backends(): SessionBackends {
    const b = new SessionBackends(lifecycle())
    b.register({ ...stubBackend('codex'), sessionGone: (key) => !listedNow.has(key) })
    return b
  }

  it('drops the mark of an agent Koloft no longer has and of a session no agent lists, keeps the rest, and says nothing', () => {
    const { t, changes } = makeTracker(lastRun)
    const b = backends()
    t.forgetLastRunGone((key) => b.sessionStillThere(key, listedNow))
    expect(t.list()).toEqual([expect.objectContaining({ sessionId: LISTED })])
    expect(changes).toEqual([{ pending: t.list(), event: null }])
  })

  it('a mark of last run the owner has seen since is still dropped with its session', () => {
    const { t } = makeTracker(lastRun)
    t.seen('old-2')
    const b = backends()
    t.forgetLastRunGone((key) => b.sessionStillThere(key, listedNow))
    expect(t.list()).toEqual([expect.objectContaining({ sessionId: LISTED })])
  })

  it('a mark raised in this run is never dropped, even when its session is not listed yet and its tab id is one a mark of last run had', () => {
    const { t } = makeTracker(lastRun)
    t.onExited('old-2', { sessionId: NO_AGENT_LISTS })
    const b = backends()
    t.forgetLastRunGone((key) => b.sessionStillThere(key, listedNow))
    expect(t.list().map((e) => e.tabId)).toEqual(['old-2', 'old-3'])
  })
})

describe('attention — a session starting again', () => {
  it('takes its finished turn onto the new tab, silently, keeping how long it has waited, and seen when that is the tab the owner watches', () => {
    const { t, changes } = makeTracker()
    t.onStatusChange('tab-old', 'working', 'waiting', { title: 'Done one', sessionId: 'sid-1' })
    const since = t.list()[0].at
    t.bound('tab-new', 'sid-1')
    expect(t.list()).toEqual([
      expect.objectContaining({ tabId: 'tab-new', kind: 'turn-done', title: 'Done one', at: since })
    ])
    expect(isUnseenNews(t.list()[0])).toBe(true)
    expect(changes.at(-1)?.event).toBeNull()

    t.watching = () => 'tab-newer'
    t.bound('tab-newer', 'sid-1')
    expect(t.list()).toEqual([expect.objectContaining({ tabId: 'tab-newer', seen: true })])
  })

  it('leaves its unexpected exit behind: it runs again', () => {
    const { t } = makeTracker()
    t.onExited('tab-old', { sessionId: 'sid-1' })
    t.bound('tab-new', 'sid-1')
    expect(t.list()).toEqual([])
  })

  it('a tab restarted while it asks keeps the ask, silently, as one it was asking, through anything that clears its old tab, and the restarted tab takes it with its time; any other mark of it goes', () => {
    const { t, changes } = makeTracker()
    t.asking('tab-old', true, { sessionId: 'sid-1' })
    const since = t.list()[0].at
    t.onStatusChange('tab-news', 'working', 'waiting', { sessionId: 'sid-2' })
    t.tabStopping('tab-old', true)
    t.tabStopping('tab-news', true)
    t.clear('tab-old')
    expect(t.list()).toEqual([
      expect.objectContaining({ sessionId: 'sid-1', kind: 'turn-done', wasAsking: true, at: since })
    ])
    t.bound('tab-new', 'sid-1')
    expect(t.list()).toEqual([
      expect.objectContaining({ tabId: 'tab-new', kind: 'turn-done', wasAsking: true, at: since })
    ])
    expect(changes.at(-1)?.event).toBeNull()
  })

  it('an ask stopped by a restart never comes back on screen: the restarted tab clears it on its first working even on a machine, and a new question there is a new ask', () => {
    const { t: worked } = makeTracker()
    worked.outlivesKoloft = () => true
    worked.asking('tab-old', true, { sessionId: 'sid-1' })
    worked.tabStopping('tab-old', true)
    worked.bound('tab-new', 'sid-1')
    worked.onStatusChange('tab-new', 'waiting', 'working')
    expect(worked.list()).toEqual([])

    const { t: asked, changes } = makeTracker()
    asked.asking('tab-old', true, { sessionId: 'sid-1' })
    asked.tabStopping('tab-old', true)
    asked.bound('tab-new', 'sid-1')
    asked.asking('tab-new', true, { sessionId: 'sid-1' })
    expect(changes.at(-1)?.event).toMatchObject({ tabId: 'tab-new', kind: 'approval' })
    expect(asked.list()[0].stoppedByRestart).toBeUndefined()

    const now = vi.spyOn(Date, 'now').mockReturnValue(1)
    const { t: early } = makeTracker()
    early.asking('tab-old', true, { sessionId: 'sid-1' })
    early.tabStopping('tab-old', true)
    now.mockReturnValue(2)
    early.asking('tab-new', true, { sessionId: 'sid-1' })
    early.bound('tab-new', 'sid-1')
    now.mockRestore()
    expect(early.list()).toEqual([expect.objectContaining({ tabId: 'tab-new', at: 2 })])
  })

  it('an ask stopped by a restart stays one after a Koloft restart', () => {
    const { t } = makeTracker()
    t.asking('tab-old', true, { sessionId: 'sid-1' })
    t.tabStopping('tab-old', true)
    const saved = t.list() as SavedMark[]
    expect(makeTracker(saved).t.list()[0].stoppedByRestart).toBe(true)
  })

  it('a restart that never comes back leaves its ask, through another restart, until its tab is closed', () => {
    const { t } = makeTracker()
    t.asking('tab-old', true, { sessionId: 'sid-1' })
    t.tabStopping('tab-old', true)
    t.clear('tab-old')
    t.tabStopping('tab-old', true)
    expect(t.list()).toHaveLength(1)
    t.tabStopping('tab-old', false)
    expect(t.list()).toEqual([])
  })

  it('a tab put to sleep keeps its mark through its process ending, until it is closed', () => {
    const { t } = makeTracker()
    const asleep = new Set(['tab-A'])
    t.asleep = (tabId) => asleep.has(tabId)
    t.onStatusChange('tab-A', 'working', 'waiting')
    t.clear('tab-A')
    t.clearKeepingExit('tab-A')
    expect(t.list()).toEqual([expect.objectContaining({ tabId: 'tab-A' })])
    asleep.delete('tab-A')
    t.clearKeepingExit('tab-A')
    expect(t.list()).toEqual([])
  })

  it('a sleeping tab woken under a new id takes its mark along, whatever session the mark names', () => {
    const { t } = makeTracker()
    t.onStatusChange('tab-asleep', 'working', 'waiting', { sessionId: 'before-clear' })
    t.rehome('tab-asleep', 'tab-woken')
    expect(t.list()).toEqual([expect.objectContaining({ tabId: 'tab-woken', kind: 'turn-done' })])
  })
})

describe('attention — clearing', () => {
  it('clear removes exactly that tab and emits; clearing nothing stays silent', () => {
    const { t, changes } = makeTracker()
    t.onStatusChange('tab-A', 'working', 'waiting')
    t.onStatusChange('tab-B', 'working', 'waiting')
    t.clear('tab-A')
    expect(t.list()).toEqual([expect.objectContaining({ tabId: 'tab-B' })])
    const before = changes.length
    t.clear('tab-A')
    expect(changes.length).toBe(before)
  })
})

describe('attention — the question a nudge had a session ask outlives its process', () => {
  const asleep = new Set<string>()
  function askingForANudge(): AttentionTracker {
    const { t } = makeTracker()
    t.asleep = (tabId) => asleep.has(tabId)
    t.asking('tab-A', true, { sessionId: 'sid-A', asked: 'Next step?' }, true)
    return t
  }

  it("only a question lets its tab sleep, a nudge's or the session's own, never an ask to approve something, and once asleep it still asks with the same sentence, through every edge its ending process sends", () => {
    const approval = makeTracker().t
    approval.asking('tab-A', true, { sessionId: 'sid-A', asked: 'Run echo hi?' }, false)
    expect(approval.asksOnlyAQuestion('tab-A')).toBe(false)
    approval.sleepsAsking('tab-A')
    expect(approval.list()[0]).toMatchObject({ kind: 'approval' })

    const t = askingForANudge()
    expect(t.asksOnlyAQuestion('tab-A')).toBe(true)
    asleep.add('tab-A')
    t.sleepsAsking('tab-A')
    t.asking('tab-A', false)
    t.onStatusChange('tab-A', 'working', 'waiting')
    t.onStatusChange('tab-A', 'waiting', 'working')
    t.onExited('tab-A')
    t.tabStopping('tab-A', false)
    expect(t.list()).toEqual([
      expect.objectContaining({
        tabId: 'tab-A',
        asked: 'Next step?',
        wasAsking: true,
        questionOfANudge: true
      })
    ])
    expect(asksTheOwner(t.list()[0])).toBe(true)
    asleep.delete('tab-A')
  })

  it("a session's own question lets its tab sleep, and the woken tab asks that question again, word for word, once", () => {
    const { t } = makeTracker()
    t.asleep = (tabId) => asleep.has(tabId)
    const question = 'Which fix next?\n1. Retry\n2. Revert'
    t.asking(
      'tab-A',
      true,
      { sessionId: 'sid-A', asked: 'Which fix next?', questionInFull: question },
      false
    )
    expect(t.asksOnlyAQuestion('tab-A')).toBe(true)
    asleep.add('tab-A')
    t.sleepsAsking('tab-A')
    t.asking('tab-A', false)
    t.tabStopping('tab-A', false)
    expect(t.list()[0]).toMatchObject({
      kind: 'turn-done',
      wasAsking: true,
      questionInFull: question
    })
    asleep.delete('tab-A')
    t.rehome('tab-A', 'tab-B')
    t.bound('tab-B', 'sid-A')
    expect(t.asksAgainOnceOpened('tab-B')).toBe(true)
    expect(t.questionToAskAgain('tab-B')).toEqual({
      kind: 'questions',
      question,
      itsOwn: true
    })
    expect(t.askedAgain('tab-B')).toBe(true)
    expect(t.asksAgainOnceOpened('tab-B')).toBe(false)

    t.asking(
      'tab-P',
      true,
      { sessionId: 'sid-P', asked: 'Asks: Approve this plan?', planInFull: '1. Ship' },
      false
    )
    expect(t.asksOnlyAQuestion('tab-P')).toBe(false)
  })

  it('a woken tab is asked again once, its mark kept through the clear its own session binding again sends: asking takes the mark of it, and the question it asks then is marked as the nudge’s again', () => {
    const t = askingForANudge()
    asleep.add('tab-A')
    t.sleepsAsking('tab-A')
    asleep.delete('tab-A')
    t.rehome('tab-A', 'tab-B')
    t.bound('tab-B', 'sid-A')
    t.clear('tab-B', 'sid-A')
    expect(t.asksAgainOnceOpened('tab-B')).toBe(true)
    expect(t.askedAgain('tab-B')).toBe(true)
    expect(t.askedAgain('tab-B')).toBe(false)
    expect(t.list()[0]).toMatchObject({ tabId: 'tab-B', wasAsking: true })
    t.asking('tab-B', true, { asked: 'Next step?' }, true)
    expect(t.asksOnlyAQuestion('tab-B')).toBe(true)
  })

  it("after a relaunch the nudge's question of last run still asks and is still to be asked again", () => {
    const t = askingForANudge()
    const { t: next } = makeTracker(t.list() as SavedMark[])
    expect(next.list()[0]).toMatchObject({ wasAsking: true, questionOfANudge: true })
    expect(next.asksAgainOnceOpened('tab-A')).toBe(true)
  })

  it('a tab that binds another session drops the question it was asking, and one binding its own session again drops a question that was not a nudge’s', () => {
    const t = askingForANudge()
    t.sleepsAsking('tab-A')
    t.clear('tab-A', 'sid-new')
    expect(t.list()).toEqual([])

    const { t: own } = makeTracker([
      { tabId: 'tab-A', sessionId: 'sid-A', kind: 'approval', at: 1, asked: 'Ship it?' }
    ])
    own.clear('tab-A', 'sid-A')
    expect(own.list()).toEqual([])
  })

  it('the nudge’s question mark goes once the ask on screen is something else, or is of a turn that began after Koloft attached again to its session, and stays while what is shown is not known', () => {
    const t = askingForANudge()
    t.asking('tab-A', true, { asked: 'Next step?' })
    expect(t.asksOnlyAQuestion('tab-A')).toBe(true)
    t.asking('tab-A', true, { asked: 'Run echo hi?' }, false)
    expect(t.asksOnlyAQuestion('tab-A')).toBe(false)

    const { t: attached } = makeTracker(askingForANudge().list() as SavedMark[])
    attached.outlivesKoloft = () => true
    attached.bound('tab-A', 'sid-A')
    expect(attached.list()[0]).toMatchObject({ questionOfANudge: true })
    const knownNotToBeTheNudges = false
    attached.asking('tab-A', true, { asked: 'Next step?' }, knownNotToBeTheNudges)
    expect(attached.list()[0].questionOfANudge).toBeUndefined()
  })

  const NEXT_STEP = 'Next step?\n1. Go on'
  const SHIP_IT = 'Ship it?\n1. Yes'
  const HOW_A_QUESTION_COMES_TO_SHOW: [string, (t: AttentionTracker, inFull: string) => void][] = [
    [
      'in the same dialog',
      (t, inFull) => {
        t.asking('tab-A', true, { questionInFull: NEXT_STEP }, true)
        t.asking('tab-A', true, { questionInFull: inFull })
      }
    ],
    [
      'once Koloft attached again',
      (t, inFull) => {
        t.bound('tab-A', 'sid-A')
        t.asking('tab-A', true, { questionInFull: inFull })
      }
    ],
    [
      'once Koloft attached again, its words read only after it shows',
      (t, inFull) => {
        t.bound('tab-A', 'sid-A')
        t.asking('tab-A', true)
        expect(t.list()[0].questionOfANudge).toBe(true)
        t.asking('tab-A', true, { questionInFull: inFull })
      }
    ],
    [
      'before its tab binds again',
      (t, inFull) => {
        t.asking('tab-new', true, { questionInFull: inFull })
        t.bound('tab-new', 'sid-A')
      }
    ]
  ]
  for (const [when, shows] of HOW_A_QUESTION_COMES_TO_SHOW)
    it(`a question shown ${when}, when Koloft cannot tell whose it is, stays the nudge’s only while its words are those of the nudge’s question`, () => {
      for (const inFull of [NEXT_STEP, SHIP_IT]) {
        const { t } = makeTracker([
          {
            tabId: 'tab-A',
            sessionId: 'sid-A',
            kind: 'approval',
            at: 1,
            questionInFull: NEXT_STEP,
            questionOfANudge: true
          }
        ])
        shows(t, inFull)
        expect(t.list()).toEqual([expect.objectContaining({ kind: 'approval' })])
        expect(!!t.list()[0].questionOfANudge).toBe(inFull === NEXT_STEP)
      }
    })

  it('a session still showing its question when its tab binds again is not to be asked again, and its question stays the nudge’s, also for the Koloft after it, which has it asked again as such', () => {
    const t = askingForANudge()
    const { t: next } = makeTracker(t.list() as SavedMark[])
    next.asking('tab-B', true, { sessionId: 'sid-A', asked: 'Next step?' })
    next.bound('tab-B', 'sid-A')
    expect(next.asksAgainOnceOpened('tab-B')).toBe(false)
    expect(next.asksOnlyAQuestion('tab-B')).toBe(true)
    const { t: theOneAfter } = makeTracker(next.list() as SavedMark[])
    expect(theOneAfter.asksAgainOnceOpened('tab-B')).toBe(true)
    expect(theOneAfter.questionToAskAgain('tab-B')).toMatchObject({ itsOwn: false })
  })
})

describe('attention — a turn that ends while its tab owes a reply to another session is judged once its text is in', () => {
  function owingTracker(): {
    t: AttentionTracker
    changes: { pending: AttentionEvent[]; event: AttentionEvent | null }[]
    owes: Set<string>
    paid: Set<string>
  } {
    const { t, changes } = makeTracker()
    const owes = new Set<string>()
    const paid = new Set<string>()
    t.owesItsReply = (tabId) => owes.has(tabId)
    t.turnTakenElsewhere = (tabId) => paid.has(tabId)
    return { t, changes, owes, paid }
  }
  const announced = (changes: { event: AttentionEvent | null }[]): AttentionEvent[] =>
    changes.flatMap((c) => (c.event ? [c.event] : []))

  it("the owner's own turn, whose text did not hand over the owed reply, rings and is notified, whether its text came before or after it stopped working", () => {
    const after = owingTracker()
    after.owes.add('tab-A')
    after.t.onStatusChange('tab-A', 'working', 'waiting', { sessionId: 'sid-A' })
    after.t.turnTextArrived('tab-A', true)
    expect(after.t.list()).toEqual([
      expect.objectContaining({ tabId: 'tab-A', kind: 'turn-done', sessionId: 'sid-A' })
    ])
    expect(announced(after.changes)).toEqual([
      expect.objectContaining({ tabId: 'tab-A', kind: 'turn-done' })
    ])

    const before = owingTracker()
    before.owes.add('tab-B')
    before.t.turnTextArrived('tab-B', true)
    before.t.onStatusChange('tab-B', 'working', 'waiting', { sessionId: 'sid-B' })
    expect(before.t.list()).toEqual([
      expect.objectContaining({ tabId: 'tab-B', kind: 'turn-done', sessionId: 'sid-B' })
    ])
    expect(announced(before.changes)).toEqual([
      expect.objectContaining({ tabId: 'tab-B', kind: 'turn-done' })
    ])
  })

  it('a turn whose text handed the owed reply over leaves no ring and says nothing, whether its text came before or after it stopped working', () => {
    const after = owingTracker()
    after.owes.add('tab-A')
    after.t.onStatusChange('tab-A', 'working', 'waiting')
    after.owes.delete('tab-A')
    after.paid.add('tab-A')
    after.t.turnTextArrived('tab-A', true)
    expect(after.t.list()).toEqual([])
    expect(announced(after.changes)).toEqual([])

    const before = owingTracker()
    before.paid.add('tab-B')
    before.t.turnTextArrived('tab-B', false)
    before.t.onStatusChange('tab-B', 'working', 'waiting')
    expect(before.t.list()).toEqual([])
    expect(announced(before.changes)).toEqual([])
  })

  it('every other reason to hold the ring back still holds it once the text is in', () => {
    const holds: [string, (t: AttentionTracker) => void][] = [
      ['the turn taken on Discord', (t) => (t.turnTakenElsewhere = () => true)],
      ['waiting on another session', (t) => (t.waitsOnAnother = () => true)],
      ['the turn being its starter’s', (t) => (t.turnIsItsStarters = () => true)]
    ]
    for (const [why, hold] of holds) {
      const { t, changes, owes } = owingTracker()
      owes.add('tab-A')
      t.onStatusChange('tab-A', 'working', 'waiting')
      hold(t)
      t.turnTextArrived('tab-A', true)
      expect(t.list(), why).toEqual([])
      expect(announced(changes), why).toEqual([])
    }
  })

  it('what is heard of one turn never speaks for another: the next turn starting drops the held one, and text that came before it does not count for it', () => {
    const { t, changes, owes } = owingTracker()
    owes.add('tab-A')
    t.onStatusChange('tab-A', 'working', 'waiting')
    t.onStatusChange('tab-A', 'waiting', 'working')
    t.turnTextArrived('tab-A', true)
    expect(t.list()).toEqual([])
    expect(announced(changes)).toEqual([])

    const other = owingTracker()
    other.owes.add('tab-B')
    other.t.turnTextArrived('tab-B', true)
    other.t.onStatusChange('tab-B', 'working', 'waiting')
    other.t.onStatusChange('tab-B', 'waiting', 'working')
    const said = announced(other.changes).length
    other.t.onStatusChange('tab-B', 'working', 'waiting')
    expect(other.t.list()).toEqual([])
    expect(announced(other.changes)).toHaveLength(said)
  })

  it('a mark raised before its text is in — a question, a failed turn, an exit — is newer than the held turn and stays as it is when the text comes, with nothing said again', () => {
    const newer: [string, (t: AttentionTracker) => void, Partial<AttentionEvent>][] = [
      [
        'a question',
        (t) => t.asking('tab-A', true, { asked: 'Which fix?' }),
        { kind: 'approval', asked: 'Which fix?' }
      ],
      [
        'a failed turn',
        (t) => t.onTurnFailed('tab-A', '429 limit', { sessionId: 'sid-A' }),
        { kind: 'turn-failed', error: '429 limit' }
      ],
      ['an exit', (t) => t.onExited('tab-A', { sessionId: 'sid-A' }), { kind: 'exited' }]
    ]
    for (const [what, raise, mark] of newer) {
      const { t, changes, owes } = owingTracker()
      owes.add('tab-A')
      t.onStatusChange('tab-A', 'working', 'waiting', { sessionId: 'sid-A' })
      raise(t)
      const said = announced(changes).length
      t.turnTextArrived('tab-A', true)
      expect(t.list(), what).toEqual([expect.objectContaining({ tabId: 'tab-A', ...mark })])
      expect(announced(changes), what).toHaveLength(said)
    }
  })

  it('a turn whose text took the reply the tab owed was not the owner’s, even when nothing marked it handed over: no ring, nothing said, whether its text came before or after it stopped working', () => {
    const after = owingTracker()
    after.owes.add('tab-A')
    after.t.onStatusChange('tab-A', 'working', 'waiting', { sessionId: 'sid-A' })
    after.owes.delete('tab-A')
    after.t.turnTextArrived('tab-A', true)
    expect(after.t.list()).toEqual([])
    expect(announced(after.changes)).toEqual([])

    const before = owingTracker()
    before.owes.add('tab-B')
    before.owes.delete('tab-B')
    before.t.turnTextArrived('tab-B', true)
    before.t.onStatusChange('tab-B', 'working', 'waiting', { sessionId: 'sid-B' })
    expect(before.t.list()).toEqual([])
    expect(announced(before.changes)).toEqual([])
  })

  it('a debt taken back before the turn’s text came (the message to the other session failed to send) leaves the turn the owner’s: it rings and is notified, whether its text came before or after it stopped working', () => {
    const after = owingTracker()
    after.owes.add('tab-A')
    after.t.onStatusChange('tab-A', 'working', 'waiting', { sessionId: 'sid-A' })
    after.owes.delete('tab-A')
    after.t.turnTextArrived('tab-A', false)
    expect(after.t.list()).toEqual([
      expect.objectContaining({ tabId: 'tab-A', kind: 'turn-done', sessionId: 'sid-A' })
    ])
    expect(announced(after.changes)).toEqual([
      expect.objectContaining({ tabId: 'tab-A', kind: 'turn-done' })
    ])

    const before = owingTracker()
    before.t.turnTextArrived('tab-B', false)
    before.t.onStatusChange('tab-B', 'working', 'waiting', { sessionId: 'sid-B' })
    expect(before.t.list()).toEqual([
      expect.objectContaining({ tabId: 'tab-B', kind: 'turn-done', sessionId: 'sid-B' })
    ])
    expect(announced(before.changes)).toEqual([
      expect.objectContaining({ tabId: 'tab-B', kind: 'turn-done' })
    ])
  })

  it('what is heard of one turn leaves nothing for the next, even when no working edge comes between them: a next turn that owes is held till its own text and judged on it', () => {
    type Owing = ReturnType<typeof owingTracker>
    const firstTurns: [string, (o: Owing) => void][] = [
      [
        'owed, its text after its end',
        ({ t, owes }) => {
          owes.add('tab-A')
          t.onStatusChange('tab-A', 'working', 'waiting', { title: 'turn 1' })
          t.turnTextArrived('tab-A', true)
        }
      ],
      [
        'owed nothing, its text after its end',
        ({ t }) => {
          t.onStatusChange('tab-A', 'working', 'waiting', { title: 'turn 1' })
          t.turnTextArrived('tab-A', false)
        }
      ],
      [
        'owed, its text before its end',
        ({ t, owes }) => {
          owes.add('tab-A')
          t.turnTextArrived('tab-A', true)
          t.onStatusChange('tab-A', 'working', 'waiting', { title: 'turn 1' })
        }
      ],
      [
        'its text took the debt before its end',
        ({ t }) => {
          t.turnTextArrived('tab-A', true)
          t.onStatusChange('tab-A', 'working', 'waiting', { title: 'turn 1' })
        }
      ],
      [
        'failed, its text after its end',
        ({ t, owes }) => {
          owes.add('tab-A')
          t.onStatusChange('tab-A', 'working', 'waiting', { title: 'turn 1' }, '429 limit')
          t.turnTextArrived('tab-A', true)
        }
      ],
      [
        'failed, its text before its end',
        ({ t, owes }) => {
          owes.add('tab-A')
          t.turnTextArrived('tab-A', true)
          t.onStatusChange('tab-A', 'working', 'waiting', { title: 'turn 1' }, '429 limit')
        }
      ]
    ]
    const nextTurnEnds: [string, (t: AttentionTracker) => void][] = [
      [
        'through a question',
        (t) => {
          t.onStatusChange('tab-A', 'waiting', 'approval')
          t.onStatusChange('tab-A', 'approval', 'waiting', { title: 'turn 2' })
        }
      ],
      [
        'with its working edge missed',
        (t) => t.onStatusChange('tab-A', 'working', 'waiting', { title: 'turn 2' })
      ]
    ]
    const turn2Rang = expect.objectContaining({
      tabId: 'tab-A',
      kind: 'turn-done',
      title: 'turn 2'
    })
    for (const [first, runFirst] of firstTurns)
      for (const [how, endNext] of nextTurnEnds) {
        const why = `${first}; the next turn ends ${how}`

        const textAfter = owingTracker()
        runFirst(textAfter)
        textAfter.owes.add('tab-A')
        endNext(textAfter.t)
        expect(textAfter.t.list(), `${why}, held till its text`).not.toContainEqual(turn2Rang)
        textAfter.t.turnTextArrived('tab-A', true)
        expect(textAfter.t.list(), `${why}, judged on its text`).toEqual([turn2Rang])

        const textFirst = owingTracker()
        runFirst(textFirst)
        textFirst.owes.add('tab-A')
        textFirst.t.turnTextArrived('tab-A', true)
        endNext(textFirst.t)
        expect(textFirst.t.list(), `${why}, its text came first`).toEqual([turn2Rang])
      }
  })
})

describe('attention — a turn that stopped on an error is its own kind', () => {
  it('raises turn-failed with its error, ignores nudge/starter suppression, keeps its error across seen/bound/restart, and clears on working', () => {
    const { t, changes } = makeTracker()
    const announced = (): AttentionEvent[] => changes.flatMap((c) => (c.event ? [c.event] : []))
    t.onlyAnsweredANudge = () => true
    t.turnIsItsStarters = () => true

    t.onStatusChange(
      'tab-A',
      'working',
      'waiting',
      { sessionId: 'sid-A', title: 'Fix' },
      '429 limit'
    )
    expect(t.hasFailedTurn('tab-A')).toBe(true)
    expect(t.list()).toEqual([
      expect.objectContaining({
        tabId: 'tab-A',
        kind: 'turn-failed',
        sessionId: 'sid-A',
        title: 'Fix',
        error: '429 limit'
      })
    ])
    expect(announced()).toHaveLength(1)
    expect(asksTheOwner(t.list()[0])).toBe(false)

    t.seen('tab-A')
    expect(t.list()[0]).toMatchObject({ kind: 'turn-failed', error: '429 limit', seen: true })

    const { t: afterRestart } = makeTracker(t.list() as SavedMark[])
    afterRestart.bound('tab-B', 'sid-A')
    expect(afterRestart.list()).toEqual([
      expect.objectContaining({
        tabId: 'tab-B',
        kind: 'turn-failed',
        error: '429 limit',
        seen: true
      })
    ])

    afterRestart.onStatusChange('tab-B', 'waiting', 'working')
    expect(afterRestart.hasFailedTurn('tab-B')).toBe(false)
    expect(afterRestart.list()).toEqual([])
  })

  it('onTurnFailed fills in a late error without firing a second notification, and raises turn-failed if status had ended as turn-done', () => {
    const { t, changes } = makeTracker()
    const announced = (): AttentionEvent[] => changes.flatMap((c) => (c.event ? [c.event] : []))
    t.onStatusChange('tab-A', 'working', 'waiting', { sessionId: 'sid-A' }, '')
    expect(announced()).toHaveLength(1)
    t.onTurnFailed('tab-A', 'Error 500', { sessionId: 'sid-A' })
    expect(announced()).toHaveLength(1)
    expect(t.list()[0]).toMatchObject({ kind: 'turn-failed', error: 'Error 500' })

    t.onStatusChange('tab-B', 'working', 'waiting', { sessionId: 'sid-B' })
    t.onTurnFailed('tab-B', 'stream cut', { sessionId: 'sid-B' })
    expect(t.list().find((e) => e.tabId === 'tab-B')).toMatchObject({
      kind: 'turn-failed',
      error: 'stream cut'
    })

    t.seen('tab-B', 'sid-B')
    const seenAt = t.list().find((e) => e.tabId === 'tab-B')?.at
    const countBefore = announced().length
    t.onStatusChange('tab-B', 'working', 'waiting', { sessionId: 'sid-B' }, 'stream cut')
    expect(t.list().find((e) => e.tabId === 'tab-B')).toMatchObject({
      kind: 'turn-failed',
      error: 'stream cut',
      seen: true,
      at: seenAt
    })
    expect(announced()).toHaveLength(countBefore)
  })
})
