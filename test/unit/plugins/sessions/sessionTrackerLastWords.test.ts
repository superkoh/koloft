import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import {
  useSessionTrackers,
  makeWorkspace,
  newTracker,
  writeJsonl,
  human,
  said,
  text,
  waitFor,
  TURN_TEXT_WAIT_SHORTENED_MS,
  turnsEnded,
  taskTurnUpToItsStop,
  appendLive,
  toolCallAndItsResult
} from '../../helpers/sessionTracker'
import type { SessionTracker } from '../../helpers/sessionTracker'
import {
  bash,
  toolResult,
  UPDATES,
  promptsThatOpenNoLine,
  askTool,
  THE_OWNER_TYPES_A_MOMENT_LATER_MS,
  onlyToolsUpToItsStop,
  itsHookThenItsLine,
  theOwnerPressesEsc,
  theWaitingTurn,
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
  it('a Stop that comes before the reply is on disk waits for it, ends the turn once, and the live log keeps the history read at bind', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const ended: { tabId: string; turn: { said: { text: string }[]; reply: string } }[] = []
    tracker.on('turn-ended', (e) => ended.push(e))
    tracker.track('tabTurn', cwd)
    const sid = '33333333-3333-4333-8333-333333333333'
    const file = writeJsonl(cwd, sid, [
      human('earlier question', 1),
      said(text('earlier answer'), 2)
    ])
    tracker.bindSession('tabTurn', file, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabTurn' && x.title === 'earlier question')

    fs.appendFileSync(file, JSON.stringify(human('fix the login', 30)) + '\n')
    fs.appendFileSync(file, JSON.stringify(said(text('Looking.'), 31)) + '\n')
    fs.appendFileSync(file, JSON.stringify(said(bash, 32)) + '\n')
    tracker.receive('tabTurn', { type: 'stop' })
    setTimeout(
      () => fs.appendFileSync(file, JSON.stringify(said(text('Fixed.'), 33)) + '\n'),
      TURN_TEXT_WAIT_SHORTENED_MS / 3
    )
    await expect.poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 }).toBe(1)
    expect(ended[0].tabId).toBe('tabTurn')
    expect(ended[0].turn.said.map((l) => l.text)).toEqual(['fix the login'])
    expect(ended[0].turn.reply).toBe('Looking.\n\nFixed.')

    tracker.receive('tabTurn', { type: 'stop' })
    await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
    expect(ended).toHaveLength(1)
    expect(tracker.turnsOf(sid, 5)?.map((t) => t.reply)).toEqual([
      'earlier answer',
      'Looking.\n\nFixed.'
    ])
  })

  const whatComesWhileATurnWaitsForItsLastWords: [
    string,
    (t: SessionTracker, append: (...lines: unknown[]) => void) => void,
    boolean
  ][] = [
    ['the next prompt’s line opens a turn', (_, append) => append(human('hold on', 33)), true],
    [
      'only the next prompt’s hook comes before the wait runs out',
      (t) => t.receive('tabLate', { type: 'prompt' }),
      true
    ],
    [
      'a bash-mode line, which starts no turn, comes',
      (_, append) =>
        append({ type: 'user', message: { role: 'user', content: '<bash-input>ls</bash-input>' } }),
      false
    ]
  ]
  whatComesWhileATurnWaitsForItsLastWords.forEach(([what, comes, late], n) =>
    it(`a turn that waits for its last words ${late ? 'says' : 'does not say'} it ended after the next began when ${what}; a turn that ends at its own Stop never says it`, async () => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      const ended: (boolean | undefined)[] = []
      tracker.on('turn-ended', (e) => ended.push(e.endedAfterTheNextBegan))
      tracker.track('tabLate', cwd)
      const sid = `68300000-000${n}-4000-8222-222222222222`
      const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
      tracker.bindSession('tabLate', file, sid, cwd)
      await waitFor(tracker, (x) => x.tabId === 'tabLate' && x.title === 'earlier question')
      const append = (...lines: unknown[]): void =>
        fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))

      append(human('Set up the notes', 30), said(text('Creating NOTES.md.'), 31), said(bash, 32))
      tracker.receive('tabLate', { type: 'stop' })
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS / 3))
      comes(tracker, append)
      await expect.poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 }).toBe(1)
      append(human('next task', 40), said(text('Done.'), 41))
      tracker.receive('tabLate', { type: 'stop' })
      await expect.poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 }).toBe(2)
      expect(ended.map(Boolean)).toEqual([late, false])
    })
  )

  const aLineTypedRightAfterTheTasksStop: [string, boolean, boolean][] = [
    ['its reply is on disk', true, false],
    ['its reply is on disk', true, true],
    ['it ended on a tool call and its text comes late', false, false],
    ['it ended on a tool call and its text comes late', false, true]
  ]
  aLineTypedRightAfterTheTasksStop.forEach(([how, replyOnDisk, typedLinesLand], n) =>
    it(`a task’s turn whose Stop is followed at once by a typed line ends on its own with its own reply when ${how} and ${typedLinesLand ? 'the typed line’s prompt and reply land in the same read' : 'only the typed line’s prompt hook has come'}; the typed turn ends later at its own Stop`, async () => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      const tab = `tabTask${n}`
      const ended: { tabId: string; turn: { said: { text: string }[]; reply: string } }[] = []
      tracker.on('turn-ended', (e) => ended.push(e))
      tracker.track(tab, cwd)
      const sid = `31520000-000${n}-4000-8222-222222222222`
      const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
      tracker.bindSession(tab, file, sid, cwd)
      await waitFor(tracker, (x) => x.tabId === tab && x.title === 'earlier question')
      const append = (...lines: unknown[]): void =>
        fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))
      const typedTurn = [human('what time is it?', 40), said(text('Noon.'), 41)]

      tracker.receive(tab, { type: 'prompt' })
      append(human('Write the report', 30), said(text('Writing it.'), 31), said(bash, 32))
      await expect
        .poll(() => tracker.turnsOf(sid, 5)?.some((t) => t.said[0]?.text === 'Write the report'))
        .toBe(true)
      const taskEnd = [toolResult(33), said(text('Report written.'), 34)]
      if (replyOnDisk) append(...taskEnd)
      const lateTaskText = replyOnDisk ? [] : taskEnd
      tracker.receive(tab, { type: 'stop' })
      tracker.receive(tab, { type: 'prompt' })
      if (typedLinesLand) append(...lateTaskText, ...typedTurn)
      else if (lateTaskText.length)
        setTimeout(() => append(...lateTaskText), TURN_TEXT_WAIT_SHORTENED_MS / 3)

      await expect
        .poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toBeGreaterThan(0)
      expect(
        ended.map((e) => ({ said: e.turn.said.map((l) => l.text), reply: e.turn.reply }))
      ).toEqual([{ said: ['Write the report'], reply: 'Writing it.\n\nReport written.' }])

      if (!typedLinesLand) append(...typedTurn)
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(ended).toHaveLength(1)
      tracker.receive(tab, { type: 'stop' })
      await expect.poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 }).toBe(2)
      expect({ said: ended[1].turn.said.map((l) => l.text), reply: ended[1].turn.reply }).toEqual({
        said: ['what time is it?'],
        reply: 'Noon.'
      })
      expect(ended.every((e) => e.tabId === tab)).toBe(true)
    })
  )

  // CC§2
  it('a Stop of a quick turn sent after one the owner stopped with Esc ends that quick turn with its own lines, never the Esc-stopped one, when the next line’s prompt hook comes right after that Stop and the quick turn’s lines land in the same read', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const ended = turnsEnded(tracker)
    tracker.track('tabEsc', cwd)
    const sid = '31520000-0010-4000-8222-222222222222'
    const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
    tracker.bindSession('tabEsc', file, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabEsc' && x.title === 'earlier question')
    const append = (...lines: unknown[]): void =>
      fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))

    tracker.receive('tabEsc', { type: 'prompt' })
    append(
      human('Refactor the parser', 30),
      said(text('Starting on the parser.'), 31),
      human('[Request interrupted by user]', 32)
    )
    await expect
      .poll(() => tracker.turnsOf(sid, 5)?.some((t) => t.said[0]?.text === 'Refactor the parser'))
      .toBe(true)

    tracker.receive('tabEsc', { type: 'prompt' })
    tracker.receive('tabEsc', { type: 'stop' })
    tracker.receive('tabEsc', { type: 'prompt' })
    append(human('say hi', 40), said(text('Hi.'), 41))

    await expect
      .poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
      .toBeGreaterThan(0)
    await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
    expect(ended).toEqual([{ said: ['say hi'], reply: 'Hi.' }])
  })

  // CC§2
  it('a line typed into a turn the owner stopped with Esc before any reply joins that turn, and its Stop ends that turn with its reply, not the next typed line’s turn, when that line’s prompt hook comes right after the Stop and the reply and that line land in the same read', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const ended = turnsEnded(tracker)
    tracker.track('tabEscNoReply', cwd)
    const sid = '31520000-0013-4000-8222-222222222222'
    const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
    tracker.bindSession('tabEscNoReply', file, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabEscNoReply' && x.title === 'earlier question')
    const append = (...lines: unknown[]): void =>
      fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))
    const holds = (line: string): boolean | undefined =>
      tracker.turnsOf(sid, 5)?.some((t) => t.said.some((l) => l.text === line))

    tracker.receive('tabEscNoReply', { type: 'prompt' })
    append(
      human('Run the migration', 30),
      said(bash, 31),
      human('[Request interrupted by user]', 32)
    )
    await expect.poll(() => holds('Run the migration')).toBe(true)

    tracker.receive('tabEscNoReply', { type: 'prompt' })
    append(human('skip it, just list the tables', 40))
    await expect.poll(() => holds('skip it, just list the tables')).toBe(true)

    tracker.receive('tabEscNoReply', { type: 'stop' })
    tracker.receive('tabEscNoReply', { type: 'prompt' })
    append(said(text('users, orders'), 41), human('thanks', 50))

    await expect
      .poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
      .toBeGreaterThan(0)
    await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
    expect(ended.map((e) => e.reply)).toEqual(['users, orders'])
    expect(ended[0].said).toContain('skip it, just list the tables')
    expect(ended[0].said).not.toContain('thanks')
  })

  it('once the tab’s session is swapped for a new transcript, as after /clear, a Stop ends no turn of the old transcript, and the new transcript’s turn ends at its own Stop', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const ended = turnsEnded(tracker)
    tracker.track('tabSwap', cwd)
    const oldSid = '31520000-0011-4000-8222-222222222222'
    const oldFile = writeJsonl(cwd, oldSid, [
      human('earlier question', 1),
      said(text('earlier'), 2)
    ])
    tracker.bindSession('tabSwap', oldFile, oldSid, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabSwap' && x.title === 'earlier question')
    tracker.receive('tabSwap', { type: 'prompt' })
    fs.appendFileSync(
      oldFile,
      [human('old task', 30), said(text('Old reply.'), 31)]
        .map((l) => JSON.stringify(l) + '\n')
        .join('')
    )
    await expect
      .poll(() => tracker.turnsOf(oldSid, 5)?.some((t) => t.said[0]?.text === 'old task'))
      .toBe(true)

    const newSid = '31520000-0012-4000-8222-222222222222'
    const newFile = writeJsonl(cwd, newSid, [])
    tracker.bindSession('tabSwap', newFile, newSid, cwd, '', 'clear')
    tracker.receive('tabSwap', { type: 'stop' })
    await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
    expect(ended).toEqual([])

    tracker.receive('tabSwap', { type: 'prompt' })
    fs.appendFileSync(
      newFile,
      [human('new task', 50), said(text('New reply.'), 51)]
        .map((l) => JSON.stringify(l) + '\n')
        .join('')
    )
    tracker.receive('tabSwap', { type: 'stop' })
    await expect
      .poll(() => ended, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
      .toEqual([{ said: ['new task'], reply: 'New reply.' }])
  })

  // CC§36
  it('a Stop that comes before a reply written as a thinking block and then a text block ends the turn once, with both', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const ended: string[] = []
    tracker.on('turn-ended', (e) => ended.push(e.turn.reply))
    tracker.track('tabThink', cwd)
    const sid = '35353535-3535-4353-8353-000000000036'
    const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
    tracker.bindSession('tabThink', file, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabThink' && x.title === 'earlier question')
    const append = (...lines: unknown[]): void =>
      fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))

    append(human('fix the login', 30), said(bash, 31), toolResult(32))
    tracker.receive('tabThink', { type: 'stop' })
    setTimeout(
      () =>
        append(said({ type: 'thinking', thinking: 'Summing up.', signature: 's' }, 33, UPDATES)),
      TURN_TEXT_WAIT_SHORTENED_MS / 4
    )
    setTimeout(() => append(said(text('Fixed.'), 34)), TURN_TEXT_WAIT_SHORTENED_MS / 2)
    await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 3))
    expect(ended).toEqual(['Summing up.\n\nFixed.'])
  })

  promptsThatOpenNoLine.forEach(([name, prompt], p) =>
    it(`${name} after a turn whose Stop came while it waited for its last words ends that turn, so the next turn’s reply is a turn of its own`, async () => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      const replies: string[] = []
      tracker.on('turn-ended', (e) => replies.push(e.turn.reply))
      tracker.track('tabGlue', cwd)
      const sid = `68200000-000${p}-4000-8222-222222222222`
      const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
      tracker.bindSession('tabGlue', file, sid, cwd)
      await waitFor(tracker, (x) => x.tabId === 'tabGlue' && x.title === 'earlier question')
      const append = (...lines: unknown[]): void =>
        fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))

      append(human('Set up the notes', 30), said(text('Creating NOTES.md.'), 31), said(bash, 32))
      tracker.receive('tabGlue', { type: 'stop' })
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS / 3))
      append(prompt, said(askTool, 33), toolResult(34), said(text('Picked: Large'), 35))
      tracker.receive('tabGlue', { type: 'stop' })
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 2))
      expect(replies).toEqual(['Creating NOTES.md.', 'Picked: Large'])
    })
  )

  const ITS_NEXT_TOOL_CALL_COMES_LATER_MS = 1200

  // CC§2 CC§8
  it('after a turn Claude Code opened for a finished background task ends at its Stop without a word, the next turn the owner types ends once, at its own Stop, with all its words', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const ended = turnsEnded(tracker)
    const tab = 'tabSilentTask'
    tracker.track(tab, cwd)
    const sid = '52410000-0020-4000-8222-222222222222'
    const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
    tracker.bindSession(tab, file, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === tab && x.title === 'earlier question')

    await taskTurnUpToItsStop(tracker, tab, file, 'toolu_silent')
    await new Promise((r) => setTimeout(r, THE_OWNER_TYPES_A_MOMENT_LATER_MS))
    tracker.receive(tab, { type: 'prompt' })
    appendLive(file, human('fix it', 0), said(text('Looking.'), 0))
    await new Promise((r) => setTimeout(r, ITS_NEXT_TOOL_CALL_COMES_LATER_MS))
    appendLive(file, ...toolCallAndItsResult('toolu_fix'), said(text('Done.'), 0))
    tracker.receive(tab, { type: 'stop' })

    await expect
      .poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
      .toBeGreaterThan(0)
    await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
    expect(ended).toEqual([{ said: ['fix it'], reply: 'Looking.\n\nDone.' }])
  })

  async function itsStopHookKeepsItGoingToASecondStop(on: AClaudeTab): Promise<void> {
    await onlyToolsUpToItsStop(on)
    await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS / 5))
    appendLive(on.file, ...toolCallAndItsResult('toolu_again'))
    on.tracker.receive(on.tab, { type: 'stop' })
  }

  async function itsHookThenACommandThatIsNoLine(on: AClaudeTab): Promise<void> {
    on.tracker.receive(on.tab, { type: 'prompt' })
    appendLive(on.file, { type: 'user', message: { role: 'user', content: '/hold' } })
  }

  // CC§2
  it.each([
    {
      ends: 'stopped with Esc, is not reported',
      sid: '32800000-0001-4000-8222-222222222222',
      upToItsStop: onlyToolsUpToItsStop,
      typed: itsHookThenItsLine,
      end: theOwnerPressesEsc,
      expected: [theWaitingTurn]
    },
    {
      ends: 'ended at its own Stop, is reported once, with its own words and reply',
      sid: '32800000-0002-4000-8222-222222222222',
      upToItsStop: onlyToolsUpToItsStop,
      typed: itsHookThenItsLine,
      end: itEndsAtItsOwnStop,
      expected: [theWaitingTurn, theTypedTurn]
    },
    {
      ends: 'typed after a second Stop that came with no prompt before it, is reported once, with its own words and reply',
      sid: '32800000-0007-4000-8222-222222222222',
      upToItsStop: itsStopHookKeepsItGoingToASecondStop,
      typed: itsHookThenItsLine,
      end: itEndsAtItsOwnStop,
      expected: [theWaitingTurn, theTypedTurn]
    },
    {
      ends: 'a slash command whose record is no line of the owner’s, stopped with Esc, is not reported',
      sid: '32800000-0008-4000-8222-222222222222',
      upToItsStop: onlyToolsUpToItsStop,
      typed: itsHookThenACommandThatIsNoLine,
      end: theOwnerPressesEsc,
      expected: [theWaitingTurn]
    }
  ])(
    'a turn that ran only tools and waits for its last words is reported alone, as ended after the next began, once the owner types a line, and the turn of that line, $ends',
    async ({ sid, upToItsStop, typed, end, expected }) => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      const tab = 'tabOnlyTools'
      tracker.track(tab, cwd)
      const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
      tracker.bindSession(tab, file, sid, cwd)
      await waitFor(tracker, (x) => x.tabId === tab && x.title === 'earlier question')

      const reported = await reportedWhenALineIsTypedWhileOnlyToolsWait(
        { tracker, tab, sid, file },
        async (on) => {
          await typed(on)
          end(on)
        },
        upToItsStop
      )
      expect(reported).toEqual(expected)
    }
  )
})
