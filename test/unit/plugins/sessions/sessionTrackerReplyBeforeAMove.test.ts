import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import {
  useSessionTrackers,
  human,
  said,
  text,
  home,
  newTracker,
  waitFor,
  appendLive,
  toolCallAndItsResult,
  HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS,
  TURN_TEXT_WAIT_SHORTENED_MS,
  type SessionTracker
} from '../../helpers/sessionTracker'
import {
  bash,
  LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS,
  turnEnd
} from '../../helpers/claudeTurnLines'
import { ITS_LINES_REACH_THE_MIRROR_A_PULL_LATER_MS, RCWD } from '../../helpers/remoteTurnTab'
import { encodeCwd } from '@shared/cwdKey'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-run-state-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

useSessionTrackers()

// CC§2
describe('SessionTracker — a turn that /clear or /branch, typed while it ran, leaves behind', () => {
  const TAB = 'tabMoves'
  const THE_MOVE_COMES_AFTER_THE_STOP_MS = 150
  const THE_LAST_WORDS_COME_AFTER_THE_MOVE_MS = 300
  const untilSent = { timeout: HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS }
  const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

  interface Tab {
    tracker: SessionTracker
    old: string
    sent: { said: string[]; reply: string; error?: string }[]
    moveTo(source: string, copied?: unknown[]): string
    anotherTabOpensTheOldOne(): void
  }

  let sessions = 0
  const newSid = (): string => `42760000-0000-4000-8222-${String(++sessions).padStart(12, '0')}`

  async function tabOn(remote: boolean): Promise<Tab> {
    const projects = remote
      ? path.join(home, 'remote', newSid(), 'projects')
      : path.join(home, '.claude', 'projects')
    const cwd = remote ? RCWD : fs.mkdtempSync(path.join(fs.realpathSync(home), 'ws-'))
    const folder = path.join(projects, encodeCwd(cwd))
    fs.mkdirSync(folder, { recursive: true })
    const tracker = newTracker()
    const sent: Tab['sent'] = []
    tracker.on('turn-ended', ({ tabId, turn }) => {
      if (tabId !== TAB) return
      sent.push({
        said: turn.said.map((l) => l.text),
        reply: turn.reply,
        ...(turn.error && { error: turn.error })
      })
    })
    const sid = newSid()
    const old = path.join(folder, `${sid}.jsonl`)
    const earlier = [human('earlier question', 1), said(text('earlier answer'), 2)]
    fs.writeFileSync(old, earlier.map((l) => JSON.stringify(l) + '\n').join(''))
    tracker.track(
      TAB,
      cwd,
      remote ? { host: 'devbox', projectsRoot: projects, tmuxName: `k-${sid}` } : undefined
    )
    tracker.bindSession(TAB, old, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === TAB && x.title === 'earlier question')
    const moveTo: Tab['moveTo'] = (source, copied = []) => {
      const next = newSid()
      const file = path.join(folder, `${next}.jsonl`)
      fs.writeFileSync(file, '')
      if (copied.length) appendLive(file, ...copied)
      tracker.bindSession(TAB, file, next, cwd, '', source)
      return file
    }
    const anotherTabOpensTheOldOne = (): void => {
      tracker.track('tabOther', cwd)
      tracker.bindSession('tabOther', old, sid, cwd, '', 'resume')
    }
    return { tracker, old, sent, moveTo, anotherTabOpensTheOldOne }
  }

  const ASKED_AND_AT_WORK = [
    human('[Discord] fix the login', 0),
    said(text('Looking.'), 0),
    ...toolCallAndItsResult('toolu_look')
  ]
  const ITS_LAST_WORDS = said(text('Fixed.'), 0)
  const ITS_REPLY = { said: ['[Discord] fix the login'], reply: 'Looking.\n\nFixed.' }

  async function atWorkOn({ tracker, old }: Tab, lines: unknown[]): Promise<void> {
    tracker.receive(TAB, { type: 'prompt' })
    appendLive(old, ...lines)
    const sid = path.basename(old, '.jsonl')
    await expect.poll(() => tracker.turnsOf(sid, 1)?.[0]?.said[0]?.text).toContain('[Discord]')
  }

  it.each([
    { typed: '/clear', source: 'clear', remote: false },
    { typed: '/branch', source: 'fork', remote: false },
    { typed: '/clear', source: 'clear', remote: true },
    { typed: '/branch', source: 'fork', remote: true }
  ])(
    'its whole reply is sent once though its last words are written only after the $typed, and the next conversation sends its own reply alone (remote: $remote)',
    async ({ source, remote }) => {
      const tab = await tabOn(remote)
      await atWorkOn(tab, ASKED_AND_AT_WORK)
      tab.tracker.receive(TAB, { type: 'stop' })
      await pause(THE_MOVE_COMES_AFTER_THE_STOP_MS)
      const next = tab.moveTo(
        source,
        source === 'fork' ? [...ASKED_AND_AT_WORK, ITS_LAST_WORDS] : []
      )
      await pause(THE_LAST_WORDS_COME_AFTER_THE_MOVE_MS)
      appendLive(tab.old, ITS_LAST_WORDS)
      await expect.poll(() => tab.sent, untilSent).toEqual([ITS_REPLY])

      tab.tracker.receive(TAB, { type: 'prompt' })
      appendLive(next, human('new task', 0), said(text('New reply.'), 0))
      tab.tracker.receive(TAB, { type: 'stop' })
      const both = [ITS_REPLY, { said: ['new task'], reply: 'New reply.' }]
      await expect.poll(() => tab.sent, untilSent).toEqual(both)
      await pause(LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS)
      expect(tab.sent).toEqual(both)
    }
  )

  it('on another machine, its reply is sent even when its Stop and the move come first and its prompt and its reply are copied over in later pulls, longer after than a turn waits for its last words', async () => {
    const tab = await tabOn(true)
    tab.tracker.receive(TAB, { type: 'prompt' })
    tab.tracker.receive(TAB, { type: 'stop' })
    await pause(THE_MOVE_COMES_AFTER_THE_STOP_MS)
    tab.moveTo('clear')
    await pause(LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS)
    appendLive(tab.old, ...ASKED_AND_AT_WORK)
    await pause(ITS_LINES_REACH_THE_MIRROR_A_PULL_LATER_MS)
    appendLive(tab.old, ITS_LAST_WORDS)
    await expect.poll(() => tab.sent, untilSent).toEqual([ITS_REPLY])
  })

  it('on another machine, its reply is sent though it was asked right after a turn the owner stopped with Esc before any word, and its lines are copied over only after its Stop and the move, longer after than a turn waits for its last words', async () => {
    const tab = await tabOn(true)
    await atWorkOn(tab, [human('[Discord] refactor the parser', 0), said(bash, 0)])
    appendLive(tab.old, human('[Request interrupted by user]', 0))
    await expect
      .poll(() => tab.tracker.list().find((s) => s.tabId === TAB)?.status, untilSent)
      .not.toBe('working')
    tab.tracker.receive(TAB, { type: 'prompt' })
    tab.tracker.receive(TAB, { type: 'stop' })
    await pause(THE_MOVE_COMES_AFTER_THE_STOP_MS)
    tab.moveTo('clear')
    await pause(LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS)
    appendLive(tab.old, human('[Discord] say hi', 0), said(text('Hi.'), 0))
    await expect.poll(() => tab.sent.map((t) => t.reply), untilSent).toEqual(['Hi.'])
  })

  it('on another machine, a turn the owner stopped with Esc after half an answer sends nothing when its lines, that stop too, are copied over only after the move, and the turn after it sends its whole reply', async () => {
    const tab = await tabOn(true)
    for (const type of ['prompt', 'prompt', 'stop'] as const) tab.tracker.receive(TAB, { type })
    await pause(THE_MOVE_COMES_AFTER_THE_STOP_MS)
    tab.moveTo('clear')
    await pause(ITS_LINES_REACH_THE_MIRROR_A_PULL_LATER_MS)
    appendLive(
      tab.old,
      human('[Discord] refactor the parser', 0),
      said(text('Starting with'), 0),
      human('[Request interrupted by user]', 0),
      ...ASKED_AND_AT_WORK,
      ITS_LAST_WORDS
    )
    await expect.poll(() => tab.sent.length, untilSent).toBeGreaterThan(0)
    await pause(TURN_TEXT_WAIT_SHORTENED_MS)
    expect(tab.sent).toEqual([ITS_REPLY])
  })

  it('one that failed and whose lines never come is told once as failed after a /clear', async () => {
    const tab = await tabOn(false)
    const itFailed = [{ said: [], reply: '', error: 'API Error: 529 Overloaded' }]
    tab.tracker.receive(TAB, { type: 'prompt' })
    tab.tracker.receive(TAB, { type: 'stop', failed: 'API Error: 529 Overloaded' })
    tab.moveTo('clear')
    await expect.poll(() => tab.sent, untilSent).toEqual(itFailed)
    await pause(TURN_TEXT_WAIT_SHORTENED_MS)
    expect(tab.sent).toEqual(itFailed)
  })

  it('a /resume to another conversation sends the reply that is already written, and never one written only later, as the room it would land in is the other conversation’s', async () => {
    const written = await tabOn(false)
    await atWorkOn(written, ASKED_AND_AT_WORK)
    appendLive(written.old, ITS_LAST_WORDS)
    written.tracker.receive(TAB, { type: 'stop' })
    written.moveTo('resume', [human('other task', 0), said(text('Other reply.'), 0)])

    const later = await tabOn(false)
    await atWorkOn(later, ASKED_AND_AT_WORK)
    later.tracker.receive(TAB, { type: 'stop' })
    later.moveTo('resume', [human('other task', 0), said(text('Other reply.'), 0)])
    await pause(THE_LAST_WORDS_COME_AFTER_THE_MOVE_MS)
    appendLive(later.old, ITS_LAST_WORDS)
    await pause(LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS)
    expect({ written: written.sent, later: later.sent }).toEqual({
      written: [ITS_REPLY],
      later: []
    })
  })

  it.each<{ then: string; happens: (tab: Tab) => void }>([
    {
      then: 'the tab goes on to another conversation with /resume',
      happens: (tab) =>
        void tab.moveTo('resume', [human('other task', 0), said(text('Other reply.'), 0)])
    },
    {
      then: 'another tab opens the conversation it left',
      happens: (tab) => tab.anotherTabOpensTheOldOne()
    }
  ])(
    'a reply still looked for after a /clear is not sent once $then before its last words are written',
    async ({ happens }) => {
      const tab = await tabOn(false)
      await atWorkOn(tab, ASKED_AND_AT_WORK)
      tab.tracker.receive(TAB, { type: 'stop' })
      await pause(THE_MOVE_COMES_AFTER_THE_STOP_MS)
      tab.moveTo('clear')
      await pause(THE_LAST_WORDS_COME_AFTER_THE_MOVE_MS)
      happens(tab)
      appendLive(tab.old, ITS_LAST_WORDS)
      await pause(LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS)
      expect(tab.sent).toEqual([])
    }
  )

  const FIRST = [human('[Discord] first', 0), said(text('One.'), 0), turnEnd(1000)]
  const SECOND = [human('[Discord] second', 0), said(text('Two.'), 0), turnEnd(1000)]
  const BOTH_REPLIES = [
    { said: ['[Discord] first'], reply: 'One.' },
    { said: ['[Discord] second'], reply: 'Two.' }
  ]

  it('on another machine, two turns whose Stops both came before their lines each send their own reply once, though the move came before those lines too', async () => {
    const tab = await tabOn(true)
    for (const type of ['prompt', 'stop', 'prompt', 'stop'] as const)
      tab.tracker.receive(TAB, { type })
    await pause(THE_MOVE_COMES_AFTER_THE_STOP_MS)
    tab.moveTo('clear')
    await pause(ITS_LINES_REACH_THE_MIRROR_A_PULL_LATER_MS)
    appendLive(tab.old, ...FIRST, ...SECOND)
    await expect.poll(() => tab.sent, untilSent).toEqual(BOTH_REPLIES)
    await pause(LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS)
    expect(tab.sent).toEqual(BOTH_REPLIES)
  })

  it('a turn that still waited for its last words when a short next one ran and the move came sends its reply too, before the next one’s', async () => {
    const tab = await tabOn(false)
    const [asked, ...itsWords] = FIRST
    await atWorkOn(tab, [asked, ...toolCallAndItsResult('toolu_first')])
    tab.tracker.receive(TAB, { type: 'stop' })
    await pause(THE_MOVE_COMES_AFTER_THE_STOP_MS)
    tab.tracker.receive(TAB, { type: 'prompt' })
    appendLive(tab.old, ...itsWords, ...SECOND)
    tab.tracker.receive(TAB, { type: 'stop' })
    tab.moveTo('clear')
    await expect.poll(() => tab.sent, untilSent).toEqual(BOTH_REPLIES)
  })

  it.each([
    {
      cut: 'half an answer sends that half',
      lines: ASKED_AND_AT_WORK,
      failed: undefined,
      expected: { said: ITS_REPLY.said, reply: 'Looking.' }
    },
    {
      cut: 'no answer is over without one',
      lines: [human('[Discord] fix the login', 0), ...toolCallAndItsResult('toolu_look')],
      failed: undefined,
      expected: { said: ITS_REPLY.said, reply: '' }
    },
    {
      cut: 'an API error sends its half and the error',
      lines: ASKED_AND_AT_WORK,
      failed: 'API Error: 529 Overloaded',
      expected: { said: ITS_REPLY.said, reply: 'Looking.', error: 'API Error: 529 Overloaded' }
    }
  ])('one that ends with $cut, the same as with no move', async ({ lines, failed, expected }) => {
    const stays = await tabOn(false)
    const moves = await tabOn(false)
    for (const tab of [stays, moves]) {
      await atWorkOn(tab, lines)
      tab.tracker.receive(TAB, { type: 'stop', failed })
    }
    await pause(THE_MOVE_COMES_AFTER_THE_STOP_MS)
    moves.moveTo('clear')
    await expect.poll(() => moves.sent, untilSent).toEqual([expected])
    await pause(TURN_TEXT_WAIT_SHORTENED_MS)
    expect(moves.sent).toEqual([expected])
    expect(stays.sent).toEqual([expected])
  })
})
