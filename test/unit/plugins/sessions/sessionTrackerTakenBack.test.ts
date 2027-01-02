import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  useSessionTrackers,
  human,
  said,
  text,
  at,
  runtimeOf,
  toolCallAndItsResult,
  waitFor,
  type SessionTracker
} from '../../helpers/sessionTracker'
import { markAttached } from '../../../../src/main/tabIds'
import { MAX_READ_TURNS } from '@shared/turns'
import {
  TAB,
  takenBack,
  takenBackOnThisMac,
  OLDER,
  OPEN_AT_THE_QUIT,
  statusLine,
  ended,
  untilEnded,
  settled,
  QUESTION,
  writtenNow
} from '../../helpers/tabTakenBack'
import { queued, reply } from '../../helpers/claudeTurnLines'
import { recordsOfABuiltInCommand } from '../../helpers/builtInCommandRecords'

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
  describe('a tab Koloft takes back after a restart, whose claude ran on while Koloft was closed, on a remote machine unless said otherwise', () => {
    const RUN_WHILE_CLOSED = [human('a later question', 5), said(text('a later answer'), 6)]
    const AFTER_ITS_LINES_ARE_WRITTEN_S = 30

    afterEach(() => markAttached(TAB, false))

    it('reports the turn that was open when Koloft quit and ended while it was closed once, with its own words, as a turn just ended, and not the turn run after it while Koloft was closed', async () => {
      const sid = 'c1c1c1c1-0000-4000-8000-000000000001'
      const { tracker } = await takenBack(
        sid,
        [...OLDER, ...OPEN_AT_THE_QUIT, ...RUN_WHILE_CLOSED],
        [
          statusLine(sid, 'start'),
          statusLine(sid, 'prompt'),
          statusLine(sid, 'stop'),
          statusLine(sid, 'prompt')
        ],
        [statusLine(sid, 'stop'), statusLine(sid, 'prompt'), statusLine(sid, 'stop')]
      )
      await expect
        .poll(() => ended, untilEnded)
        .toEqual([{ said: ['the question open at the quit'], reply: 'the answer to it' }])
      await settled()
      expect(ended).toHaveLength(1)
      expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
    })

    it.each([
      { typed: '/clear', source: 'clear', stopped: 'before Koloft quit', n: 1 },
      { typed: '/clear', source: 'clear', stopped: 'while Koloft was closed', n: 2 },
      { typed: '/branch', source: 'fork', stopped: 'while Koloft was closed', n: 3 }
    ])(
      'reports no turn of the conversation left with a $typed made while Koloft was closed, neither at once nor later, when its last turn stopped $stopped and its last words are copied over only after the move',
      async ({ source, stopped, n }) => {
        const sid = `c1c1c1c1-0000-4000-8000-00000000081${n}`
        const next = `c1c1c1c1-0000-4000-8000-00000000082${n}`
        const stop = statusLine(sid, 'stop')
        const stoppedBefore = stopped === 'before Koloft quit'
        const [asked, itsLastWords] = OPEN_AT_THE_QUIT
        const { tracker, itsClaudeGoesOn } = await takenBack(
          sid,
          [...OLDER, asked],
          [statusLine(sid, 'start'), statusLine(sid, 'prompt'), ...(stoppedBefore ? [stop] : [])],
          [
            ...(stoppedBefore ? [] : [stop]),
            statusLine(next, 'start', { source, tmux: `k-${sid}` })
          ]
        )
        await waitFor(tracker, (x) => x.tabId === TAB && x.sessionId === next)
        itsClaudeGoesOn([], [itsLastWords])
        await settled()
        expect(ended).toEqual([])
      }
    )

    // CC§34
    // CC§2
    it('leaves the tab not working when the lines of a turn that began and ended while Koloft was closed reach the mirror only after the reopen', async () => {
      const sid = 'c1c1c1c1-0000-4000-8000-000000000800'
      const theOpenTurnStoppedAt = Date.parse(at(5)) / 1000
      const theLaterTurnStoppedAt = Math.floor(Date.now() / 1000) + AFTER_ITS_LINES_ARE_WRITTEN_S
      const { tracker, itsClaudeGoesOn } = await takenBack(
        sid,
        [...OLDER, ...OPEN_AT_THE_QUIT],
        [statusLine(sid, 'start'), statusLine(sid, 'prompt')],
        [
          statusLine(sid, 'stop', { at: theOpenTurnStoppedAt }),
          statusLine(sid, 'prompt'),
          statusLine(sid, 'stop', { at: theLaterTurnStoppedAt })
        ]
      )
      await expect.poll(() => ended.length, untilEnded).toBe(1)

      itsClaudeGoesOn([], RUN_WHILE_CLOSED)
      await expect
        .poll(() => tracker.turnsOf(sid, MAX_READ_TURNS)?.at(-1)?.reply, untilEnded)
        .toBe('a later answer')
      expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
    })

    // CC§1 CC§2
    const inTurn = (promptId: string, record: unknown): object => ({
      ...(record as object),
      promptId
    })
    const TURN_A = inTurn('A', human(QUESTION, 3))
    const stopped = (sid: string, promptId: string): object =>
      statusLine(sid, 'stopped', { promptId })
    const [B_ASKS, B_ANSWERS] = RUN_WHILE_CLOSED
    const TURN_B = inTurn('B', B_ASKS)
    const TURN_A_OF_ANOTHER_SESSION = { ...TURN_A, isMeta: true, turnOrigin: 'peer' }
    const [callsATool, itsResult] = toolCallAndItsResult('toolu_a')
    const stoppedDuringAToolUnderTheIdOf = (promptId: string): unknown[] => [
      callsATool,
      inTurn(promptId, itsResult),
      inTurn(promptId, human('[Request interrupted by user for tool use]', 5))
    ]
    const statusesSeen = (tracker: SessionTracker): string[] => {
      const seen: string[] = []
      runtimeOf(tracker).on('status', (e) => seen.push(e.next))
      return seen
    }

    it.each<{
      what: string
      sid: string
      lines: unknown[]
      lineTyped?: boolean
      compaction?: boolean
    }>([
      { what: 'before any text', sid: 'c1c1c1c1-0000-4000-8000-000000000901', lines: [] },
      {
        what: 'before any text, /context run next',
        sid: 'c1c1c1c1-0000-4000-8000-000000000904',
        lines: recordsOfABuiltInCommand('/context', 'B', at(5))
      },
      {
        what: 'before any text, /model run next',
        sid: 'c1c1c1c1-0000-4000-8000-000000000905',
        lines: recordsOfABuiltInCommand('/model haiku', 'B', at(5))
      },
      {
        what: 'before any text, /compact run next',
        sid: 'c1c1c1c1-0000-4000-8000-000000000906',
        lines: recordsOfABuiltInCommand('/compact', 'B', at(5)),
        compaction: true
      },
      {
        what: 'during a tool, /model run next, the records of the stop under its id',
        sid: 'c1c1c1c1-0000-4000-8000-000000000910',
        lines: [
          ...stoppedDuringAToolUnderTheIdOf('B'),
          ...recordsOfABuiltInCommand('/model haiku', 'B', at(5))
        ]
      },
      {
        what: 'during a tool, /compact run next, the records of the stop under its id',
        sid: 'c1c1c1c1-0000-4000-8000-000000000911',
        lines: [
          ...stoppedDuringAToolUnderTheIdOf('B'),
          ...recordsOfABuiltInCommand('/compact', 'B', at(5))
        ],
        compaction: true
      },
      {
        what: 'after it took in a second line',
        sid: 'c1c1c1c1-0000-4000-8000-000000000902',
        lineTyped: true,
        lines: [
          ...toolCallAndItsResult('toolu_a'),
          queued('and the README', 'human', 4),
          inTurn('A', human('[Request interrupted by user]', 5))
        ]
      }
    ])(
      'a turn the person stopped with Esc $what, before Koloft quit, is neither shown working again nor ended anew at the reopen; the next prompt shows working',
      async ({ sid, lines, lineTyped, compaction }) => {
        const { tracker, itsClaudeGoesOn } = await takenBack(
          sid,
          [...OLDER, TURN_A, ...lines],
          [
            statusLine(sid, 'start'),
            statusLine(sid, 'prompt'),
            ...(lineTyped ? [statusLine(sid, 'prompt')] : []),
            stopped(sid, 'A'),
            ...(compaction ? [statusLine(sid, 'compacting', { trigger: 'manual' })] : [])
          ],
          compaction ? [statusLine(sid, 'compacted')] : []
        )
        const seen = statusesSeen(tracker)
        await settled()
        expect(seen).toEqual([])

        itsClaudeGoesOn([statusLine(sid, 'prompt')], [])
        await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'working')
      }
    )

    it.each([
      {
        where: 'on a remote machine, the transcript read before the hook log',
        sid: 'c1c1c1c1-0000-4000-8000-000000000913',
        reopened: takenBack
      },
      {
        where: 'on this Mac, the hook log read before the transcript',
        sid: 'c1c1c1c1-0000-4000-8000-000000000914',
        reopened: takenBackOnThisMac
      }
    ])(
      'a turn the person stopped with Esc before Koloft quit, by a Claude Code before 2.1.335, which logs no stop, does not leave the row working after the reopen; the next prompt shows working: $where',
      async ({ sid, reopened }) => {
        const { tracker, itsClaudeGoesOn } = await reopened(
          sid,
          [...OLDER, TURN_A, inTurn('A', human('[Request interrupted by user]', 5))],
          [statusLine(sid, 'start'), statusLine(sid, 'prompt', { promptId: 'A' })],
          []
        )
        const row = (): string | undefined => tracker.list().find((x) => x.tabId === TAB)?.status
        await settled()
        await expect.poll(row, untilEnded).toBe('waiting')
        await settled()
        expect(row()).toBe('waiting')

        itsClaudeGoesOn([statusLine(sid, 'prompt', { promptId: 'C' })], [])
        await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'working')
      }
    )

    it.each([
      {
        now: 'runs',
        sid: 'c1c1c1c1-0000-4000-8000-000000000903',
        transcript: [TURN_A, TURN_B],
        sinceItsFirstPrompt: (sid: string) => [statusLine(sid, 'prompt'), stopped(sid, 'A')],
        shows: 'working',
        itsId: 'B'
      },
      {
        now: "runs, the stopped turn opened by another session's message",
        sid: 'c1c1c1c1-0000-4000-8000-000000000912',
        transcript: [TURN_A_OF_ANOTHER_SESSION, TURN_B],
        sinceItsFirstPrompt: (sid: string) => [statusLine(sid, 'prompt'), stopped(sid, 'A')],
        shows: 'working',
        itsId: 'B'
      },
      {
        now: 'asks for permission',
        sid: 'c1c1c1c1-0000-4000-8000-000000000907',
        transcript: [
          TURN_A,
          TURN_B,
          said({ type: 'tool_use', id: 'toolu_b', name: 'Bash', input: { command: 'rm -rf b' } }, 6)
        ],
        sinceItsFirstPrompt: (sid: string) => [
          statusLine(sid, 'prompt'),
          stopped(sid, 'A'),
          statusLine(sid, 'notify', { message: 'Claude needs your permission to use Bash' })
        ],
        shows: 'approval',
        itsId: 'B'
      },
      {
        now: 'runs, itself typed in the turn of a line that waited',
        sid: 'c1c1c1c1-0000-4000-8000-000000000908',
        transcript: [
          TURN_A,
          said(text('the answer to it'), 4),
          TURN_B,
          inTurn('C', human('the last question', 7))
        ],
        sinceItsFirstPrompt: (sid: string) => [
          statusLine(sid, 'prompt'),
          statusLine(sid, 'stop', { at: Date.parse(at(4)) / 1000 }),
          statusLine(sid, 'prompt'),
          stopped(sid, 'B')
        ],
        shows: 'working',
        itsId: 'C'
      }
    ])(
      'the turn of a line that waited when the person stopped the turn before it, before Koloft quit, fired no prompt hook, yet at the reopen the row shows it as any open turn until it is stopped too: it $now',
      async ({ sid, transcript, sinceItsFirstPrompt, shows, itsId }) => {
        const { tracker, itsClaudeGoesOn } = await takenBack(
          sid,
          [...OLDER, ...transcript],
          [statusLine(sid, 'start'), statusLine(sid, 'prompt'), ...sinceItsFirstPrompt(sid)],
          []
        )
        const seen = statusesSeen(tracker)
        await waitFor(tracker, (x) => x.tabId === TAB && x.status === shows)
        await settled()
        expect(seen).not.toContain('waiting')
        expect(seen.at(-1)).toBe(shows)

        itsClaudeGoesOn([stopped(sid, itsId)], [])
        await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'waiting')
      }
    )

    it('reports the turn of a line that waited when the person stopped the turn before it, and that ended while Koloft was closed, once, with its own words and reply', async () => {
      const sid = 'c1c1c1c1-0000-4000-8000-000000000909'
      const { tracker } = await takenBack(
        sid,
        [
          ...OLDER,
          TURN_A,
          said(text('Looking.'), 4),
          inTurn('A', human('[Request interrupted by user]', 5)),
          TURN_B,
          B_ANSWERS
        ],
        [
          statusLine(sid, 'start'),
          statusLine(sid, 'prompt'),
          statusLine(sid, 'prompt'),
          stopped(sid, 'A')
        ],
        [statusLine(sid, 'stop')]
      )
      await expect
        .poll(() => ended, untilEnded)
        .toEqual([{ said: ['a later question'], reply: 'a later answer' }])
      await settled()
      expect(ended).toHaveLength(1)
      expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
    })

    it('reports the turn that was open when Koloft quit and ended with an API error while it was closed as failed, with that error', async () => {
      const sid = 'c1c1c1c1-0000-4000-8000-000000000002'
      const { tracker } = await takenBack(
        sid,
        [...OLDER, ...OPEN_AT_THE_QUIT],
        [statusLine(sid, 'start'), statusLine(sid, 'prompt')],
        [statusLine(sid, 'stop-failed', { message: 'API Error: 529 Overloaded' })]
      )
      await expect
        .poll(() => ended, untilEnded)
        .toEqual([
          {
            said: ['the question open at the quit'],
            reply: 'the answer to it',
            cutShort: 'failed',
            error: expect.stringContaining('529')
          }
        ])
      expect(runtimeOf(tracker).failedTurn(TAB)).toContain('529')
    })

    it('leaves the tab not working when the turn open when Koloft quit ended with an API error while it was closed, and the person then stopped the next one with Esc before any text', async () => {
      const sid = 'c1c1c1c1-0000-4000-8000-000000000915'
      const error = 'API Error: 529 Overloaded'
      const { tracker } = await takenBack(
        sid,
        [...OLDER, TURN_A, said(text(error), 4, { isApiErrorMessage: true }), TURN_B],
        [statusLine(sid, 'start'), statusLine(sid, 'prompt', { promptId: 'A' })],
        [
          statusLine(sid, 'stop-failed', {
            promptId: 'A',
            message: error,
            at: Date.parse(at(4)) / 1000
          }),
          statusLine(sid, 'prompt', { promptId: 'B' }),
          stopped(sid, 'B')
        ]
      )
      await expect.poll(() => ended, untilEnded).toMatchObject([{ said: [QUESTION] }])
      await settled()
      expect(tracker.list().find((x) => x.tabId === TAB)?.status).toBe('waiting')
    })

    it('reports the end of the turn open when Koloft quit with its own words, leaves a turn started after it while Koloft was closed running and unreported, and reports that turn once, with its reply, when its own Stop comes', async () => {
      const sid = 'c1c1c1c1-0000-4000-8000-000000000003'
      const { tracker, itsClaudeGoesOn } = await takenBack(
        sid,
        [...OLDER, ...OPEN_AT_THE_QUIT, RUN_WHILE_CLOSED[0]],
        [statusLine(sid, 'start'), statusLine(sid, 'prompt')],
        [statusLine(sid, 'stop'), statusLine(sid, 'prompt')]
      )
      await expect
        .poll(() => ended, untilEnded)
        .toEqual([{ said: ['the question open at the quit'], reply: 'the answer to it' }])
      await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'working')
      await settled()
      expect(ended).toHaveLength(1)
      expect(tracker.list().find((x) => x.tabId === TAB)?.status).toBe('working')

      itsClaudeGoesOn([statusLine(sid, 'stop')], [said(text('a later answer'), 0)])
      await expect.poll(() => ended.length, untilEnded).toBe(2)
      expect(ended[0]).toEqual({
        said: ['the question open at the quit'],
        reply: 'the answer to it'
      })
      expect(ended[1]).toEqual({ said: ['a later question'], reply: 'a later answer' })
      await settled()
      expect(ended).toHaveLength(2)
      expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
    })

    const runningAtTheQuit: [string, unknown[], string][] = [
      ['only its prompt', [human(QUESTION, 3)], 'Found it.'],
      [
        'its prompt and the first words of its reply',
        [human(QUESTION, 3), said(text('Looking.'), 4)],
        'Looking.\n\nFound it.'
      ]
    ]
    for (const [atTheQuit, itsLines, wholeReply] of runningAtTheQuit)
      for (const readBeforeTheHookLog of [false, true])
        it(`reports a turn still running when Koloft quit, whose transcript then held ${atTheQuit}, once at its own Stop after the reopen, with the owner’s words and its whole reply, when the rest of its reply is read ${readBeforeTheHookLog ? 'before the hook log and its Stop comes a pull later' : 'after the hook log, in one pull with its Stop'}`, async () => {
          const sid = `c1c1c1c1-0000-4000-8000-0000000001${readBeforeTheHookLog ? 1 : 0}${itsLines.length}`
          const { tracker, itsClaudeGoesOn } = await takenBack(
            sid,
            [...OLDER, ...itsLines],
            [statusLine(sid, 'start'), statusLine(sid, 'prompt')],
            [],
            readBeforeTheHookLog
              ? {
                  records: [writtenNow(said(text('Found it.'), 0))],
                  readBeforeTheHookLogAsWords: 'Found it.'
                }
              : { records: [] }
          )
          await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'working')
          await settled()
          expect(ended).toEqual([])

          itsClaudeGoesOn(
            [statusLine(sid, 'stop')],
            readBeforeTheHookLog ? [] : [said(text('Found it.'), 0)]
          )
          await expect
            .poll(() => ended, untilEnded)
            .toEqual([{ said: [QUESTION], reply: wholeReply }])
          await settled()
          expect(ended).toHaveLength(1)
          expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
        })

    for (const readBeforeTheHookLog of [false, true])
      it(`reports the turn open when Koloft quit, which ended while it was closed and whose last words come in the first pull after the reopen, once, with the owner’s words and its whole reply, when those words are read ${readBeforeTheHookLog ? 'before' : 'with'} the hook log`, async () => {
        const sid = `c1c1c1c1-0000-4000-8000-00000000020${readBeforeTheHookLog ? 1 : 0}`
        const { tracker } = await takenBack(
          sid,
          [...OLDER, human(QUESTION, 3), said(text('Looking.'), 4)],
          [statusLine(sid, 'start'), statusLine(sid, 'prompt')],
          [statusLine(sid, 'stop')],
          {
            records: [said(text('Found it.'), 5)],
            ...(readBeforeTheHookLog && { readBeforeTheHookLogAsWords: 'Found it.' })
          }
        )
        await expect
          .poll(() => ended, untilEnded)
          .toEqual([{ said: [QUESTION], reply: 'Looking.\n\nFound it.' }])
        await settled()
        expect(ended).toHaveLength(1)
        expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
      })
  })
})
