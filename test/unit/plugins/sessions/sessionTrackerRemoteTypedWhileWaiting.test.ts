import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import {
  useSessionTrackers,
  A_TASK_NOTIFICATION,
  toolCallAndItsResult,
  human,
  said,
  text,
  taskTurnUpToItsStop,
  TURN_TEXT_WAIT_SHORTENED_MS,
  waitFor,
  appendLive
} from '../../helpers/sessionTracker'
import type { SessionTracker } from '../../helpers/sessionTracker'
import {
  theTurnsNowGoTo,
  stopBeforeAnyLine,
  ITS_LINES_REACH_THE_MIRROR_A_PULL_LATER_MS,
  append,
  THE_TYPED_TURN_GOES_ON_AFTER_THE_WAIT_FOR_LAST_WORDS_MS,
  ITS_STOP_COMES_A_MOMENT_AFTER_ITS_LAST_LINES_MS,
  file,
  remoteTurnTab,
  ended,
  endedTurns,
  RCWD
} from '../../helpers/remoteTurnTab'
import {
  THE_OWNER_TYPES_A_MOMENT_LATER_MS,
  reply,
  ONLY_TOOLS,
  itsHookThenItsLine,
  theOwnerPressesEsc,
  theWaitingTurn,
  onlyToolsUpToItsStop,
  theTypedLineIsRead,
  itEndsAtItsOwnStop,
  theTypedTurn,
  reportedWhenALineIsTypedWhileOnlyToolsWait
} from '../../helpers/claudeTurnLines'
import type { AClaudeTab } from '../../helpers/claudeTurnLines'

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
    async function silentTaskTurnWithItsStopBeforeItsLines(
      tracker: SessionTracker,
      id: string
    ): Promise<void> {
      await stopBeforeAnyLine(tracker)
      await new Promise((r) => setTimeout(r, ITS_LINES_REACH_THE_MIRROR_A_PULL_LATER_MS))
      append(A_TASK_NOTIFICATION, ...toolCallAndItsResult(id))
    }

    async function aTurnThatGoesOnPastTheWaitForLastWords(
      tracker: SessionTracker,
      typed: string,
      first: string,
      then: string,
      id: string
    ): Promise<void> {
      tracker.receive('tabRT', { type: 'prompt' })
      append(human(typed, 0), said(text(first), 0))
      await new Promise((r) =>
        setTimeout(r, THE_TYPED_TURN_GOES_ON_AFTER_THE_WAIT_FOR_LAST_WORDS_MS)
      )
      append(...toolCallAndItsResult(id), said(text(then), 0))
      await new Promise((r) => setTimeout(r, ITS_STOP_COMES_A_MOMENT_AFTER_ITS_LAST_LINES_MS))
      tracker.receive('tabRT', { type: 'stop' })
    }

    const silentTaskTurnStopOrders: [string, string, (t: SessionTracker) => Promise<void>][] = [
      [
        'its Stop comes after its lines',
        '52410000-0030-4000-8222-222222222222',
        (t) => taskTurnUpToItsStop(t, 'tabRT', file, 'toolu_silent')
      ],
      [
        'its Stop comes a mirror pull before its lines',
        '52410000-0031-4000-8222-222222222222',
        (t) => silentTaskTurnWithItsStopBeforeItsLines(t, 'toolu_silent')
      ]
    ]

    // CC§2 CC§8
    for (const [order, sid, silentTaskTurn] of silentTaskTurnStopOrders)
      it(`after a turn Claude Code opened for a finished background task ends without a word, and ${order}, the next turn the owner types ends once, at its own Stop, with all its words`, async () => {
        const tracker = await remoteTurnTab(sid)
        await silentTaskTurn(tracker)
        await new Promise((r) => setTimeout(r, THE_OWNER_TYPES_A_MOMENT_LATER_MS))
        await aTurnThatGoesOnPastTheWaitForLastWords(
          tracker,
          'fix it',
          'Looking.',
          'Done.',
          'toolu_fix'
        )

        await expect
          .poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
          .toBeGreaterThan(0)
        await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
        expect(endedTurns()).toEqual([
          { said: ['fix it'], reply: 'Looking.\n\nDone.', endedAfterTheNextBegan: false }
        ])
      })

    const THE_ROW_READS_WORKING_ONCE_THE_LINES_LAND_WITHIN_MS = TURN_TEXT_WAIT_SHORTENED_MS * 2

    // CC§2
    it('after a turn Claude Code opened for a finished background task ends without a word, the next turn’s lines read as working again even when that turn’s prompt hook never came', async () => {
      const tracker = await remoteTurnTab('52410000-0032-4000-8222-222222222222')
      await taskTurnUpToItsStop(tracker, 'tabRT', file, 'toolu_silent')
      await new Promise((r) => setTimeout(r, THE_OWNER_TYPES_A_MOMENT_LATER_MS))
      append(human('fix it', 0), said(text('Looking.'), 0))
      await waitFor(
        tracker,
        (x) => x.tabId === 'tabRT' && x.status === 'working',
        THE_ROW_READS_WORKING_ONCE_THE_LINES_LAND_WITHIN_MS
      )
    })

    it('a Stop handled right next to a swap to a new transcript, as when the Stop and /clear land in the same mirror pull, ends the turn it came for, with its reply, and nothing in the new transcript: its first turn ends once, at its own Stop, with all its words', async () => {
      const tracker = await remoteTurnTab('31520000-0021-4000-8222-222222222222')
      tracker.receive('tabRT', { type: 'prompt' })
      append(human('old task', 0), said(text('Old reply.'), 0))
      await expect
        .poll(() =>
          tracker
            .turnsOf('31520000-0021-4000-8222-222222222222', 5)
            ?.some((t) => t.said[0]?.text === 'old task')
        )
        .toBe(true)

      const newSid = '31520000-0022-4000-8222-222222222222'
      const newFile = path.join(path.dirname(file), newSid + '.jsonl')
      fs.writeFileSync(newFile, '')
      tracker.receive('tabRT', { type: 'stop' })
      tracker.bindSession('tabRT', newFile, newSid, RCWD, '', 'clear')
      theTurnsNowGoTo(newFile)
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      const theOldTurn = {
        said: ['old task'],
        reply: 'Old reply.',
        endedAfterTheNextBegan: false
      }
      expect(endedTurns()).toEqual([theOldTurn])

      await aTurnThatGoesOnPastTheWaitForLastWords(
        tracker,
        'new one',
        'First.',
        'Second.',
        'toolu_new'
      )
      await expect
        .poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toBeGreaterThan(1)
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(endedTurns()).toEqual([
        theOldTurn,
        { said: ['new one'], reply: 'First.\n\nSecond.', endedAfterTheNextBegan: false }
      ])
    })

    // CC§2 CC§8
    it('after two finished background tasks back to back, the first answered without a word and the second with words, the second ends with its words and the next turn the owner types ends once, at its own Stop, with all its words', async () => {
      const tracker = await remoteTurnTab('52410000-0033-4000-8222-222222222222')
      await taskTurnUpToItsStop(tracker, 'tabRT', file, 'toolu_silent')
      tracker.receive('tabRT', { type: 'prompt' })
      append(A_TASK_NOTIFICATION, ...toolCallAndItsResult('toolu_spoken'), said(text('Done'), 0))
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
      tracker.receive('tabRT', { type: 'stop' })
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status !== 'working')
      await new Promise((r) => setTimeout(r, THE_OWNER_TYPES_A_MOMENT_LATER_MS))
      await aTurnThatGoesOnPastTheWaitForLastWords(
        tracker,
        'fix it',
        'Looking.',
        'Fixed.',
        'toolu_fix'
      )

      await expect
        .poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toBeGreaterThan(1)
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(endedTurns().map(({ said, reply }) => ({ said, reply }))).toEqual([
        { said: [], reply: 'Done' },
        { said: ['fix it'], reply: 'Looking.\n\nFixed.' }
      ])
      expect(endedTurns()[1].endedAfterTheNextBegan).toBe(false)
    })

    // CC§2
    it.each([
      {
        order: 'the waiting turn’s Stop comes a mirror pull before its lines',
        sid: '32800000-0003-4000-8222-222222222222',
        upToItsStop: async ({ tracker, file }: AClaudeTab) => {
          await stopBeforeAnyLine(tracker)
          await new Promise((r) => setTimeout(r, ITS_LINES_REACH_THE_MIRROR_A_PULL_LATER_MS))
          appendLive(file, ...ONLY_TOOLS)
        },
        typedTurn: async (on: AClaudeTab) => {
          await itsHookThenItsLine(on)
          theOwnerPressesEsc(on)
        },
        expected: [theWaitingTurn]
      },
      {
        order: 'the typed line is read before its prompt hook, and the owner stops it with Esc',
        sid: '32800000-0004-4000-8222-222222222222',
        upToItsStop: onlyToolsUpToItsStop,
        typedTurn: async (on: AClaudeTab) => {
          await theTypedLineIsRead(on)
          on.tracker.receive(on.tab, { type: 'prompt' })
          theOwnerPressesEsc(on)
        },
        expected: [theWaitingTurn]
      },
      {
        order: 'the typed line, its reply and its Stop come in one mirror pull',
        sid: '32800000-0005-4000-8222-222222222222',
        upToItsStop: onlyToolsUpToItsStop,
        typedTurn: async (on: AClaudeTab) => {
          on.tracker.receive(on.tab, { type: 'prompt' })
          appendLive(on.file, human('Tidy them', 0))
          itEndsAtItsOwnStop(on)
        },
        expected: [theWaitingTurn, theTypedTurn]
      }
    ])(
      'a turn that ran only tools and waits for its last words is reported alone, and the line typed then is a turn of its own, when $order',
      async ({ sid, upToItsStop, typedTurn, expected }) => {
        const tracker = await remoteTurnTab(sid)
        const reported = await reportedWhenALineIsTypedWhileOnlyToolsWait(
          { tracker, tab: 'tabRT', sid, file },
          typedTurn,
          upToItsStop
        )
        expect(reported).toEqual(expected)
      }
    )

    // CC§2
    it('a line typed while a turn that ran only tools waits for its last words, whose prompt hook and Stop both come a mirror pull before its lines, is reported once with its reply, and the next turn the owner types ends once, at its own Stop, with all its words', async () => {
      const sid = '32800000-0006-4000-8222-222222222222'
      const tracker = await remoteTurnTab(sid)
      await onlyToolsUpToItsStop({ tracker, tab: 'tabRT', sid, file })
      await new Promise((r) => setTimeout(r, THE_OWNER_TYPES_A_MOMENT_LATER_MS))
      tracker.receive('tabRT', { type: 'prompt' })
      tracker.receive('tabRT', { type: 'stop' })
      await new Promise((r) => setTimeout(r, ITS_LINES_REACH_THE_MIRROR_A_PULL_LATER_MS))
      append(human('Tidy them', 0), said(text('Tidied.'), 0))
      const theTypedLinesTurn = () => endedTurns().find((t) => t.said.includes('Tidy them'))
      await expect
        .poll(() => theTypedLinesTurn()?.reply, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toBe('Tidied.')

      await aTurnThatGoesOnPastTheWaitForLastWords(
        tracker,
        'fix it',
        'Looking.',
        'Done.',
        'toolu_fix'
      )
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(endedTurns().flatMap((t) => t.said)).toEqual(['Read the notes', 'Tidy them', 'fix it'])
      expect(endedTurns().at(-1)).toEqual({
        said: ['fix it'],
        reply: 'Looking.\n\nDone.',
        endedAfterTheNextBegan: false
      })
    })
  })
})
