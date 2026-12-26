import { describe, it, expect, vi } from 'vitest'
import {
  useSessionTrackers,
  at,
  human,
  said,
  text,
  TURN_TEXT_WAIT_SHORTENED_MS,
  A_TASK_NOTIFICATION,
  toolCallAndItsResult,
  waitFor
} from '../../helpers/sessionTracker'
import {
  LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS,
  A_BUILT_IN_COMMAND,
  THE_OWNER_TYPES_A_MOMENT_LATER_MS
} from '../../helpers/claudeTurnLines'
import {
  ITS_LINES_REACH_THE_MIRROR_A_PULL_LATER_MS,
  remoteTurnTab,
  appendAsWritten,
  endedTurns,
  ended,
  THE_TYPED_TURN_GOES_ON_AFTER_THE_WAIT_FOR_LAST_WORDS_MS,
  ITS_STOP_COMES_A_MOMENT_AFTER_ITS_LAST_LINES_MS
} from '../../helpers/remoteTurnTab'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-run-state-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

useSessionTrackers()

// CC§2 CC§13
describe('SessionTracker — what each turn said: the owner, another session, and the reply', () => {
  describe('a remote tab, whose Stop can come one mirror pull before its turn’s lines', () => {
    const ERROR = 'API Error: 500 overloaded'
    const failedWith = { cutShort: 'failed', error: ERROR }
    const spokeThenRanATool = {
      said: ['Read the notes'],
      reply: 'Reading them.',
      endedAfterTheNextBegan: true
    }
    const tidied = { said: ['Tidy them'], reply: 'Tidied.', endedAfterTheNextBegan: false }
    const writtenAt = (s: number, ...lines: unknown[]): unknown[] =>
      lines.map((l) => ({ ...(l as object), timestamp: at(s) }))
    const theNextTurn = [human('Tidy them', 7), said(text('Tidied.'), 8)]
    const A_QUEUED_LINE_BEGINS_AFTER_THE_STOP_MS = 12
    const rightAfterTheStopAt = (s: number): string =>
      new Date(Date.parse(at(s)) + A_QUEUED_LINE_BEGINS_AFTER_THE_STOP_MS).toISOString()
    const A_COMPACT_ECHO = {
      type: 'user',
      isSidechain: false,
      message: { role: 'user', content: '/compact' }
    }
    const A_SCHEDULED_WAKE_UP = {
      type: 'user',
      isMeta: true,
      isSidechain: false,
      message: { role: 'user', content: 'check the build again' }
    }

    interface FirstTurnAndTheNext {
      order: string
      sid: string
      firstStops?: { s: number; failed?: string }[]
      theNextComesAfterMs?: number
      nextStops?: { s: number; failed?: string }[]
      theLastIsQueuedAt?: string
      linesComeAfterMs?: number
      lines: unknown[]
      expected: unknown[]
    }

    // CC§2 CC§8
    it.each<FirstTurnAndTheNext>([
      {
        order: 'its lines come a mirror pull later',
        sid: '39950000-0001-4000-8222-222222222222',
        lines: theNextTurn,
        expected: [spokeThenRanATool, tidied]
      },
      {
        order: 'the first’s last words come later still',
        sid: '39950000-0003-4000-8222-222222222222',
        theNextComesAfterMs: TURN_TEXT_WAIT_SHORTENED_MS * 0.8,
        linesComeAfterMs: TURN_TEXT_WAIT_SHORTENED_MS * 0.4,
        lines: [said(text('Read.'), 4), ...theNextTurn],
        expected: [{ ...spokeThenRanATool, reply: 'Reading them.\n\nRead.' }, tidied]
      },
      {
        order: 'a /compact typed in the first echoes',
        sid: '39950000-0010-4000-8222-222222222222',
        lines: [...writtenAt(3, A_COMPACT_ECHO), said(text('Read.'), 4), ...theNextTurn],
        expected: [{ ...spokeThenRanATool, reply: 'Reading them.\n\nRead.' }, tidied]
      },
      {
        order: 'a /compact between the first’s two Stops',
        sid: '39950000-0012-4000-8222-222222222222',
        firstStops: [{ s: 5 }, { s: 8 }],
        nextStops: [{ s: 12 }],
        lines: [
          ...writtenAt(6, A_COMPACT_ECHO),
          said(text('Read.'), 7),
          human('Tidy them', 10),
          said(text('Tidied.'), 11)
        ],
        expected: [{ ...spokeThenRanATool, reply: 'Reading them.\n\nRead.' }, tidied]
      },
      {
        order: 'the first’s last words come too late',
        sid: '39950000-0013-4000-8222-222222222222',
        linesComeAfterMs: LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS,
        lines: [said(text('Read.'), 4), ...theNextTurn],
        expected: [spokeThenRanATool, tidied]
      },
      {
        order: 'it failed and its lines come even later',
        sid: '39950000-0004-4000-8222-222222222222',
        linesComeAfterMs: LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS,
        nextStops: [{ s: 9, failed: ERROR }],
        lines: [human('Tidy them', 7), said(text('Tidying.'), 8)],
        expected: [spokeThenRanATool, { ...tidied, reply: 'Tidying.', ...failedWith }]
      },
      {
        order: 'the first failed',
        sid: '39950000-0005-4000-8222-222222222222',
        firstStops: [{ s: 5, failed: ERROR }],
        lines: theNextTurn,
        expected: [{ ...spokeThenRanATool, ...failedWith }, tidied]
      },
      {
        order: 'a finished background task opened it',
        sid: '39950000-0006-4000-8222-222222222222',
        lines: [...writtenAt(7, A_TASK_NOTIFICATION), said(text('The build passed.'), 8)],
        expected: [
          spokeThenRanATool,
          { said: [], reply: 'The build passed.', endedAfterTheNextBegan: false }
        ]
      },
      {
        order: 'there are two such next turns',
        sid: '39950000-0007-4000-8222-222222222222',
        nextStops: [{ s: 9 }, { s: 12, failed: ERROR }],
        lines: [...theNextTurn, human('Sort them', 10), said(text('Sorting.'), 11)],
        expected: [
          spokeThenRanATool,
          { ...tidied, endedAfterTheNextBegan: true },
          { said: ['Sort them'], reply: 'Sorting.', endedAfterTheNextBegan: false, ...failedWith }
        ]
      },
      {
        order: 'a slash command opened it',
        sid: '39950000-0009-4000-8222-222222222222',
        lines: [...writtenAt(7, A_BUILT_IN_COMMAND), said(text('Tidied.'), 8)],
        expected: [spokeThenRanATool, { ...tidied, said: [] }]
      },
      {
        order: 'a wake-up that joins the first ran it',
        sid: '39950000-0011-4000-8222-222222222222',
        lines: [...writtenAt(7, A_SCHEDULED_WAKE_UP), said(text('It passed.'), 8)],
        expected: [
          {
            ...spokeThenRanATool,
            reply: 'Reading them.\n\nIt passed.',
            endedAfterTheNextBegan: false
          }
        ]
      },
      {
        order: 'such a wake-up ran as the last was typed',
        sid: '39950000-0014-4000-8222-222222222222',
        theLastIsQueuedAt: rightAfterTheStopAt(9),
        lines: [...writtenAt(7, A_SCHEDULED_WAKE_UP), said(text('It passed.'), 8)],
        expected: [{ ...spokeThenRanATool, reply: 'Reading them.\n\nIt passed.' }]
      }
    ])(
      'a turn that spoke and then ended on a tool call, and the next one, whose prompt hook and Stop both come while the first waits for its last words, are each reported once with their own words and end, and the turn after them ends at its own Stop: $order',
      async ({
        sid,
        firstStops = [{ s: 5 }],
        theNextComesAfterMs = THE_OWNER_TYPES_A_MOMENT_LATER_MS,
        nextStops = [{ s: 9 }],
        theLastIsQueuedAt,
        linesComeAfterMs = ITS_LINES_REACH_THE_MIRROR_A_PULL_LATER_MS,
        lines,
        expected
      }) => {
        const tracker = await remoteTurnTab(sid)
        const itsClockStarts = Math.ceil(Date.now() / 1000) * 1000
        const onItsClock = (time: string): number =>
          itsClockStarts + Date.parse(time) - Date.parse(at(0))
        const reachTheMirror = (...written: unknown[]): void =>
          appendAsWritten(
            ...written.map((l) => ({
              ...(l as object),
              timestamp: new Date(onItsClock((l as { timestamp: string }).timestamp)).toISOString()
            }))
          )
        const stops = ({ s, failed }: { s: number; failed?: string }): void => {
          tracker.noteWhenItStopped('tabRT', onItsClock(at(s)) / 1000)
          tracker.receive('tabRT', { type: 'stop', failed })
        }

        tracker.receive('tabRT', { type: 'prompt' })
        reachTheMirror(
          human('Read the notes', 1),
          said(text('Reading them.'), 2),
          ...writtenAt(3, ...toolCallAndItsResult('toolu_read'))
        )
        await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
        firstStops.forEach(stops)
        await new Promise((r) => setTimeout(r, theNextComesAfterMs))
        for (const stop of nextStops) {
          tracker.receive('tabRT', { type: 'prompt' })
          stops(stop)
        }
        const theLastBegins = [
          { ...(human('fix it', 20) as object), timestamp: theLastIsQueuedAt ?? at(20) },
          said(text('Looking.'), 21)
        ]
        if (theLastIsQueuedAt) tracker.receive('tabRT', { type: 'prompt' })
        await new Promise((r) => setTimeout(r, linesComeAfterMs))
        reachTheMirror(...lines, ...(theLastIsQueuedAt ? theLastBegins : []))

        const reported = (): unknown[] =>
          endedTurns().map((t, i) => {
            const { cutShort, error } = ended[i].turn
            return { ...t, ...(cutShort && { cutShort, error }) }
          })
        await expect.poll(reported, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 }).toEqual(expected)

        if (!theLastIsQueuedAt) {
          tracker.receive('tabRT', { type: 'prompt' })
          reachTheMirror(...theLastBegins)
        }
        await new Promise((r) =>
          setTimeout(r, THE_TYPED_TURN_GOES_ON_AFTER_THE_WAIT_FOR_LAST_WORDS_MS)
        )
        reachTheMirror(
          ...writtenAt(28, ...toolCallAndItsResult('toolu_fix')),
          said(text('Done.'), 29)
        )
        await new Promise((r) => setTimeout(r, ITS_STOP_COMES_A_MOMENT_AFTER_ITS_LAST_LINES_MS))
        stops({ s: 30 })
        await expect
          .poll(reported, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
          .toEqual([
            ...expected,
            { said: ['fix it'], reply: 'Looking.\n\nDone.', endedAfterTheNextBegan: false }
          ])
      }
    )
  })
})
