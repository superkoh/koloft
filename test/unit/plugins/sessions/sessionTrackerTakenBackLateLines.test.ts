import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  useSessionTrackers,
  human,
  said,
  text,
  waitFor,
  at,
  toolCallAndItsResult
} from '../../helpers/sessionTracker'
import { markAttached } from '../../../../src/main/tabIds'
import { MAX_READ_TURNS } from '@shared/turns'
import {
  TAB,
  writtenNow,
  takenBack,
  OLDER,
  QUESTION,
  statusLine,
  untilEnded,
  settled,
  ended,
  OPEN_AT_THE_QUIT
} from '../../helpers/tabTakenBack'
import { queued, turnEnd, taskNotice } from '../../helpers/claudeTurnLines'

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
  describe('a remote tab Koloft takes back after a restart, whose claude ran on there while Koloft was closed', () => {
    afterEach(() => markAttached(TAB, false))

    const QUEUED = 'and check the tests too'
    const typedWhileItRuns = (): unknown[] => [
      { type: 'queue-operation', operation: 'enqueue', content: QUEUED },
      writtenNow(queued(QUEUED, 'human', 0))
    ]

    // CC§2
    for (const readBeforeTheHookLog of [false, true])
      it(`reports a turn still running when Koloft quit, into which the owner typed a line after the reopen, once at its own Stop, with the owner’s words, then that line, and its whole reply, when that line is read ${readBeforeTheHookLog ? 'before' : 'after'} the hook log`, async () => {
        const sid = `c1c1c1c1-0000-4000-8000-00000000040${readBeforeTheHookLog ? 1 : 0}`
        const { tracker, itsClaudeGoesOn } = await takenBack(
          sid,
          [...OLDER, human(QUESTION, 3), said(text('Looking.'), 4)],
          [statusLine(sid, 'start'), statusLine(sid, 'prompt')],
          readBeforeTheHookLog ? [statusLine(sid, 'prompt')] : [],
          readBeforeTheHookLog
            ? { records: typedWhileItRuns(), readBeforeTheHookLogAsWords: QUEUED }
            : { records: [] }
        )
        await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'working')
        if (!readBeforeTheHookLog) {
          itsClaudeGoesOn([statusLine(sid, 'prompt')], typedWhileItRuns())
          await expect
            .poll(
              () =>
                tracker
                  .turnsOf(sid, MAX_READ_TURNS)
                  ?.some((x) => x.said.some((l) => l.text === QUEUED)),
              untilEnded
            )
            .toBe(true)
        }
        await settled()
        expect(ended).toEqual([])

        itsClaudeGoesOn([statusLine(sid, 'stop')], [said(text('Found it.'), 0)])
        await expect
          .poll(() => ended, untilEnded)
          .toEqual([{ said: [QUESTION, QUEUED], reply: 'Looking.\n\nFound it.' }])
        await settled()
        expect(ended).toHaveLength(1)
        expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
      })

    for (const withItsEnd of [false, true])
      it(`reports the turn open when Koloft quit, which ended while it was closed, only once, and leaves the tab not working, when its last words${withItsEnd ? ' and its end record' : ''} reach the mirror a pull after it was reported, and the next turn the owner types is reported on its own`, async () => {
        const sid = `c1c1c1c1-0000-4000-8000-00000000050${withItsEnd ? 1 : 0}`
        const { tracker, itsClaudeGoesOn } = await takenBack(
          sid,
          [...OLDER, human(QUESTION, 3), said(text('Looking.'), 4)],
          [statusLine(sid, 'start'), statusLine(sid, 'prompt')],
          [statusLine(sid, 'stop')]
        )
        await expect.poll(() => ended.length, untilEnded).toBe(1)
        expect(ended[0].said).toEqual([QUESTION])

        itsClaudeGoesOn([], [said(text('Found it.'), 5), ...(withItsEnd ? [turnEnd(2000)] : [])])
        await settled()
        expect(ended).toHaveLength(1)
        expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')

        itsClaudeGoesOn([statusLine(sid, 'prompt')], [writtenNow(human('the next question', 0))])
        await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'working')
        itsClaudeGoesOn([statusLine(sid, 'stop')], [writtenNow(said(text('the next answer'), 0))])
        await expect.poll(() => ended.length, untilEnded).toBe(2)
        expect(ended[1]).toEqual({ said: ['the next question'], reply: 'the next answer' })
        await settled()
        expect(ended).toHaveLength(2)
      })

    // CC§2
    it('reports a turn still running when Koloft quit once at its own Stop after the reopen, with the owner’s words and its reply, when its end record is read after the catch-up and before the hook log that still shows its prompt open', async () => {
      const sid = 'c1c1c1c1-0000-4000-8000-000000000600'
      const { tracker, itsClaudeGoesOn } = await takenBack(
        sid,
        [...OLDER, ...OPEN_AT_THE_QUIT],
        [statusLine(sid, 'start'), statusLine(sid, 'prompt')],
        [],
        { records: [turnEnd(1000)], settledBeforeTheHookLog: true }
      )
      await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'working')
      expect(ended).toEqual([])

      itsClaudeGoesOn([statusLine(sid, 'stop')], [])
      await expect
        .poll(() => ended, untilEnded)
        .toEqual([{ said: [QUESTION], reply: 'the answer to it' }])
      await settled()
      expect(ended).toHaveLength(1)
      expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
    })

    // CC§2
    for (const stopBeforeItsLines of [false, true])
      it(`reports nothing for a turn that ended before Koloft quit when its last words and end record reach the mirror after the reopen, and reports the owner’s next turn once with its own words and reply when its Stop comes ${stopBeforeItsLines ? 'a pull before' : 'after'} its lines`, async () => {
        const sid = `c1c1c1c1-0000-4000-8000-00000000070${stopBeforeItsLines ? 1 : 0}`
        const { tracker, itsClaudeGoesOn } = await takenBack(
          sid,
          [...OLDER, turnEnd(1000), human(QUESTION, 3), said(text('Looking.'), 4)],
          [statusLine(sid, 'start'), statusLine(sid, 'prompt'), statusLine(sid, 'stop')],
          []
        )
        itsClaudeGoesOn([], [said(text('Found it.'), 5), turnEnd(2000)])
        await settled()
        expect(ended).toEqual([])
        expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')

        const nextTurn = [
          writtenNow(human('the next question', 0)),
          writtenNow(said(text('the next answer'), 0))
        ]
        if (stopBeforeItsLines) {
          itsClaudeGoesOn([statusLine(sid, 'prompt')], [])
          await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'working')
          itsClaudeGoesOn([statusLine(sid, 'stop')], [])
          await waitFor(tracker, (x) => x.tabId === TAB && x.status !== 'working')
          itsClaudeGoesOn([], nextTurn)
        } else {
          itsClaudeGoesOn([statusLine(sid, 'prompt')], nextTurn)
          await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'working')
          itsClaudeGoesOn([statusLine(sid, 'stop')], [])
        }
        await expect
          .poll(() => ended, untilEnded)
          .toEqual([{ said: ['the next question'], reply: 'the next answer' }])
        await settled()
        expect(ended).toHaveLength(1)
        expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
      })

    // CC§34
    it('a turn that ended before Koloft quit with an API error is not reported again after the reopen, and a scheduled wake-up’s turn after it is reported once with only its own reply', async () => {
      const sid = 'c1c1c1c1-0000-4000-8000-000000000800'
      const error = 'API Error: 529 Overloaded'
      const { tracker, itsClaudeGoesOn } = await takenBack(
        sid,
        [
          ...OLDER,
          turnEnd(1000),
          human(QUESTION, 3),
          said(text('Looking.'), 4),
          said(text(error), 5, { isApiErrorMessage: true })
        ],
        [
          statusLine(sid, 'start'),
          statusLine(sid, 'prompt'),
          statusLine(sid, 'stop-failed', { message: error })
        ],
        []
      )
      await settled()
      expect(ended).toEqual([])

      itsClaudeGoesOn(
        [statusLine(sid, 'prompt')],
        [
          writtenNow({
            type: 'user',
            isMeta: true,
            isSidechain: false,
            message: { role: 'user', content: 'check the build again' }
          }),
          writtenNow(said(text('The build passed.'), 0))
        ]
      )
      await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'working')
      itsClaudeGoesOn([statusLine(sid, 'stop')], [])
      await expect.poll(() => ended, untilEnded).toEqual([{ said: [], reply: 'The build passed.' }])
      await settled()
      expect(ended).toHaveLength(1)
      expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
    })

    // CC§2
    for (const taskSays of [false, true])
      it(`reports the turn open when Koloft quit, and not the older turn before it, when a turn Claude Code opened for a finished background task ${taskSays ? 'and answered with words' : 'and answered only with a tool call'} ran after it while Koloft was closed`, async () => {
        const sid = `c1c1c1c1-0000-4000-8000-00000000030${taskSays ? 1 : 0}`
        const { tracker } = await takenBack(
          sid,
          [
            ...OLDER,
            turnEnd(1000),
            ...OPEN_AT_THE_QUIT,
            turnEnd(1000),
            { ...(taskNotice as object), timestamp: at(7) },
            ...toolCallAndItsResult('toolu_task_done'),
            ...(taskSays ? [said(text('task done'), 8)] : []),
            turnEnd(10)
          ],
          [statusLine(sid, 'start'), statusLine(sid, 'prompt')],
          [statusLine(sid, 'stop'), statusLine(sid, 'prompt'), statusLine(sid, 'stop')]
        )
        await expect
          .poll(() => ended, untilEnded)
          .toEqual([{ said: [QUESTION], reply: 'the answer to it' }])
        await settled()
        expect(ended).toHaveLength(1)
        expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
      })
  })
})
