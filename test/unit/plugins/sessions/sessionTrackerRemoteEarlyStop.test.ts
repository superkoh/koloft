import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import {
  useSessionTrackers,
  human,
  said,
  text,
  TURN_TEXT_WAIT_SHORTENED_MS,
  waitFor,
  taskTurnsWhoseOnlyWordsLandAfterTheirStop,
  A_TASK_NOTIFICATION,
  toolCallAndItsResult
} from '../../helpers/sessionTracker'
import {
  LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS,
  promptsThatOpenNoLine,
  askTool,
  toolResult,
  bash,
  THE_OWNER_TYPES_A_MOMENT_LATER_MS,
  asksAndIsAnswered,
  A_BUILT_IN_COMMAND,
  linesOf,
  askedAndPicked
} from '../../helpers/claudeTurnLines'
import {
  ended,
  remoteTurnTab,
  stopBeforeAnyLine,
  append,
  appendAsWritten,
  file,
  bindAsItsPromptedTurnReachesTheMirror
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
  const A_FEW_TENS_OF_MS = 40
  const ABOUT_A_SECOND_MS = 1000

  const lastWordsLateBy: [string, number][] = [
    ['a few tens of milliseconds', A_FEW_TENS_OF_MS],
    ['about a second', ABOUT_A_SECOND_MS]
  ]
  const remoteLastWordsLateBy: [string, number][] = [
    ...lastWordsLateBy,
    [
      'several seconds, longer than a turn waits for its last words',
      LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS
    ]
  ]

  describe('a remote tab, whose Stop can come one mirror pull before its turn’s lines', () => {
    const replies = (): string[] => ended.map((e) => e.turn.reply)

    it('a Stop that finds no turn ends the turn whose lines come after it; the next turn ends on its own, and a repeated Stop, which had no prompt of its own, does not end the turn after it', async () => {
      const tracker = await remoteTurnTab('88888888-8888-4888-8888-888888888888')
      await stopBeforeAnyLine(tracker)
      append(human('pick a colour', 30), said(text('Picked: Green'), 31))
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green'])

      append(human('pick a size', 40), said(text('Picked: Small'), 41))
      tracker.receive('tabRT', { type: 'stop' })
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green', 'Picked: Small'])
      expect(ended.map((e) => e.turn.said.map((l) => l.text))).toEqual([
        ['pick a colour'],
        ['pick a size']
      ])

      tracker.setStatus('tabRT', 'working')
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
      tracker.receive('tabRT', { type: 'stop' })
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status !== 'working')
      append(human('pick a shape', 50))
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(replies()).toEqual(['Picked: Green', 'Picked: Small'])

      append(said(text('Picked: Circle'), 51))
      tracker.receive('tabRT', { type: 'stop' })
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green', 'Picked: Small', 'Picked: Circle'])
    })

    it('a Stop that finds no turn ends the turn whose lines come after it at a prompt that opens no line, when the next turn’s lines come in the same pull', async () => {
      const tracker = await remoteTurnTab('88888888-8888-4888-8888-888888888889')
      await stopBeforeAnyLine(tracker)
      append(
        human('pick a colour', 30),
        said(text('Picked: Green'), 31),
        promptsThatOpenNoLine[0][1],
        said(askTool, 32),
        toolResult(33),
        said(text('Picked: Large'), 34)
      )
      tracker.receive('tabRT', { type: 'stop' })
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green', 'Picked: Large'])
    })

    it('a /compact typed while a turn waits on its tool does not end that turn at its echo, though the turn’s Stop came before its lines', async () => {
      const tracker = await remoteTurnTab('88888888-8888-4888-8888-88888888888a')
      await stopBeforeAnyLine(tracker)
      append(
        human('check the build', 30),
        said(bash, 31),
        { type: 'user', isSidechain: false, message: { role: 'user', content: '/compact' } },
        toolResult(32),
        said(text('All done.'), 33)
      )
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['All done.'])
      expect(ended.map((e) => e.turn.said.map((l) => l.text))).toEqual([['check the build']])
    })

    it('a /compact echo that reaches the mirror after the Stop of a turn waiting for its last words does not end that turn before them', async () => {
      const tracker = await remoteTurnTab('88888888-8888-4888-8888-88888888888b')
      tracker.receive('tabRT', { type: 'prompt' })
      append(human('check the build', 30), said(bash, 31))
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS / 3))
      tracker.receive('tabRT', { type: 'stop' })
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS / 6))
      append(
        { type: 'user', isSidechain: false, message: { role: 'user', content: '/compact' } },
        toolResult(32),
        said(text('All done.'), 33)
      )
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['All done.'])
    })

    it('a turn whose Stop came before its lines stays done once its prompt and reply reach the mirror, instead of reading as working again with no Stop to come', async () => {
      const tracker = await remoteTurnTab('12121212-1212-4121-8121-121212121212')
      await stopBeforeAnyLine(tracker)
      append(human('hello', 30), said(text('Hi.'), 31))
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Hi.'])
      expect(tracker.list().find((x) => x.tabId === 'tabRT')?.status).not.toBe('working')
    })

    it('lines written before the bind that reach the mirror after an early Stop are history: the Stop ends the live turn after them, not one of theirs', async () => {
      const tracker = await remoteTurnTab('66666666-6666-4666-8666-666666666666')
      await stopBeforeAnyLine(tracker)
      appendAsWritten(
        human('older question', 3),
        said(text('older answer'), 4),
        human('another older question', 5),
        said(text('another older answer'), 6)
      )
      append(human('pick a colour', 30), said(text('Picked: Green'), 31))
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green'])
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(replies()).toEqual(['Picked: Green'])
    })

    it('when the early-stopped turn and the next turn’s prompt arrive together, the early Stop ends the first turn, not the new one, and the first says it ended after the next began', async () => {
      const tracker = await remoteTurnTab('99999999-9999-4999-8999-999999999999')
      await stopBeforeAnyLine(tracker)
      append(human('pick a colour', 30), said(text('Picked: Green'), 31), human('pick a size', 40))
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green'])

      append(said(text('Picked: Small'), 41))
      tracker.receive('tabRT', { type: 'stop' })
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green', 'Picked: Small'])
      expect(ended[1].turn.said.map((l) => l.text)).toEqual(['pick a size'])
      expect(ended.map((e) => !!e.endedAfterTheNextBegan)).toEqual([true, false])
    })

    it('two turns whose Stops both come before any of their lines each end on their own, in order', async () => {
      const tracker = await remoteTurnTab('77777777-7777-4777-8777-777777777777')
      await stopBeforeAnyLine(tracker)
      await stopBeforeAnyLine(tracker)
      append(
        human('pick a colour', 30),
        said(text('Picked: Green'), 31),
        human('pick a size', 40),
        said(text('Picked: Small'), 41)
      )
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green', 'Picked: Small'])
    })

    // CC§2 CC§8
    remoteLastWordsLateBy.forEach(([late, lateMs], n) =>
      it(`a turn Claude Code opens for a finished background task, whose only words land ${late} after its Stop, ends once with them as its reply, and the next such turn ends with its own`, async () => {
        const tracker = await remoteTurnTab(`52410000-001${n}-4000-8222-222222222222`)
        await taskTurnsWhoseOnlyWordsLandAfterTheirStop(tracker, 'tabRT', file, lateMs)
      })
    )

    // CC§14
    it('a question asked at once by a turn a slash command opened stands in one turn with its answer and the reply, not in the turn before, which ended on a tool call and is still waiting for its last words, even when the owner answers after that wait is over', async () => {
      const sid = '3e3e3e3e-3e3e-43e3-83e3-3e3e3e3e3e3e'
      const tracker = await remoteTurnTab(sid)
      tracker.receive('tabRT', { type: 'prompt' })
      append(human('check the build', 0), said(bash, 0))
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
      tracker.receive('tabRT', { type: 'stop' })
      await new Promise((r) => setTimeout(r, THE_OWNER_TYPES_A_MOMENT_LATER_MS))

      const [asksIt, isAnswered] = asksAndIsAnswered
      tracker.receive('tabRT', { type: 'prompt' })
      append(A_BUILT_IN_COMMAND, asksIt)
      await new Promise((r) => setTimeout(r, LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS))
      append(isAnswered, said(text('Red it is.'), 0))

      await expect
        .poll(() => linesOf(tracker.turnsInOrderOf(sid, 1) ?? []), {
          timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4
        })
        .toEqual([[askedAndPicked, ['assistant', 'Red it is.']]])
    })

    const A_FAILED_STOP_ENDS_ITS_TURN_WITHIN_MS = TURN_TEXT_WAIT_SHORTENED_MS * 3

    // CC§2 CC§8
    it('a turn Claude Code opens for a finished background task that fails after a tool call and before any word ends at once, failed with its error, without waiting for the next turn, and only once', async () => {
      const tracker = await remoteTurnTab('52410000-0034-4000-8222-222222222222')
      tracker.receive('tabRT', { type: 'prompt' })
      append(A_TASK_NOTIFICATION, ...toolCallAndItsResult('toolu_failing'))
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
      tracker.receive('tabRT', { type: 'stop', failed: 'API Error: 500 overloaded' })

      await expect
        .poll(() => ended.length, { timeout: A_FAILED_STOP_ENDS_ITS_TURN_WITHIN_MS })
        .toBeGreaterThan(0)
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(
        ended.map((e) => ({
          said: e.turn.said.map((l) => l.text),
          cutShort: e.turn.cutShort,
          error: e.turn.error
        }))
      ).toEqual([{ said: [], cutShort: 'failed', error: 'API Error: 500 overloaded' }])
    })

    const THE_TURN_RUNS_A_WHILE_BEFORE_ITS_STOP_MS = 300

    it('a Stop that comes as the mirrored transcript of the same session is rewritten shorter, so it is read again from the start, still ends its turn, whose prompt and reply the rewritten file holds, with its reply', async () => {
      const tracker = await remoteTurnTab('66660000-0001-4000-8222-222222222222')
      tracker.receive('tabRT', { type: 'prompt' })
      append(human('pick a colour', 0), said(text('Picked: Green'), 0))
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
      await new Promise((r) => setTimeout(r, THE_TURN_RUNS_A_WHILE_BEFORE_ITS_STOP_MS))

      const bytesRead = fs.statSync(file).size
      const now = new Date().toISOString()
      const rewritten =
        [human('pick a colour', 0), said(text('Picked: Green'), 0)]
          .map((l) => JSON.stringify({ ...(l as object), timestamp: now }))
          .join('\n') + '\n'
      expect(Buffer.byteLength(rewritten)).toBeLessThan(bytesRead)
      fs.writeFileSync(file, rewritten)
      tracker.receive('tabRT', { type: 'stop' })

      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green'])
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(replies()).toEqual(['Picked: Green'])
    })

    for (const [sid, stopAfterTheCatchUp] of [
      ['55555555-5555-4555-8555-555555555555', false],
      ['44444444-4444-4444-8444-444444444444', true]
    ] as const)
      it(`the Stop of a turn that was already on the mirror when the tab bound belongs to that turn${stopAfterTheCatchUp ? ', even when it comes after the catch-up' : ''}, so the next turn waits for a Stop of its own`, async () => {
        const tracker = bindAsItsPromptedTurnReachesTheMirror(sid)
        if (stopAfterTheCatchUp)
          await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.title === 'first task')
        await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
        tracker.receive('tabRT', { type: 'stop' })
        await waitFor(
          tracker,
          (x) => x.tabId === 'tabRT' && x.title === 'first task' && x.status !== 'working'
        )

        append(human('shall I merge it?', 30), said(text('Answer to: shall I merge it?'), 31))
        await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
        expect(replies()).toEqual([])

        tracker.receive('tabRT', { type: 'prompt' })
        tracker.receive('tabRT', { type: 'stop' })
        await expect
          .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
          .toEqual(['Answer to: shall I merge it?'])
      })

    it('a turn caught up as history that the owner stops with Esc, which sends no Stop, leaves the next turn’s early Stop to that next turn', async () => {
      const tracker = bindAsItsPromptedTurnReachesTheMirror('33333333-3333-4333-8333-333333333333')
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.title === 'first task')
      await stopBeforeAnyLine(tracker)
      append(human('pick a colour', 30), said(text('Picked: Green'), 31))
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green'])
    })
  })
})
