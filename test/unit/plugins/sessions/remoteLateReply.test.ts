import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { app } from 'electron'
import { encodeCwd } from '@shared/cwdKey'
import type { SessionEvent } from '@shared/sessionEvent'
import type { ClaudeBackend, ClaudeBackendDeps } from '../../../../src/agents/claude/main/backend'
import { mirrorHookDir } from '../../../../src/main/remote/paths'
import { folderGoneAfterTheFile } from '../../helpers/tempFolder'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-run-state-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

folderGoneAfterTheFile(app.getPath('userData'))

let trackerWiredAsTheAppWiresIt: typeof import('../../helpers/claudeRunState').trackerWiredAsTheAppWiresIt
let runtimeOf: typeof import('../../helpers/claudeRunState').runtimeOf
let home: string

const RESUME_AFTER_STOP_SHORTENED_MS = 500
const PAST_THE_TIME_A_REPLY_AFTER_A_STOP_MEANS_A_NEW_TURN_MS = RESUME_AFTER_STOP_SHORTENED_MS + 400
const TURN_TEXT_WAIT_SHORTENED_BUT_LONGER_THAN_THAT_MS = 1500
const STOP_HOLD_SHORTENED_MS = 300

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-late-reply-home-'))
  process.env.HOME = home
  process.env.KOLOFT_RESUME_AFTER_STOP_MS = String(RESUME_AFTER_STOP_SHORTENED_MS)
  process.env.KOLOFT_STOP_HOLD_MS = String(STOP_HOLD_SHORTENED_MS)
  process.env.KOLOFT_TURN_TEXT_WAIT_MS = String(TURN_TEXT_WAIT_SHORTENED_BUT_LONGER_THAN_THAT_MS)
  ;({ trackerWiredAsTheAppWiresIt, runtimeOf } = await import('../../helpers/claudeRunState'))
})

afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true })
})

const A_TURN_FROM_BEFORE_THE_BIND = new Date(Date.UTC(2026, 9, 3, 4, 29)).toISOString()

const TYPED_BY_THE_OWNER = { origin: { kind: 'human' } }
const record = (
  type: 'user' | 'assistant',
  content: unknown,
  at?: string,
  userFields: object = TYPED_BY_THE_OWNER
): string =>
  JSON.stringify({
    type,
    isSidechain: false,
    timestamp: at ?? new Date().toISOString(),
    ...(type === 'user' && userFields),
    message: { role: type, content }
  }) + '\n'

describe('a remote tab whose Stop reaches the Mac before its turn’s lines', () => {
  it('stays done when the prompt reaches the mirror in one pull and the reply in a later one, past the time after which a reply after a Stop means a new turn', async () => {
    const sid = '14141414-1414-4141-8141-141414141414'
    const cwd = '/home/koh/app'
    const mirror = path.join(home, 'remote', 'devbox', 'projects')
    const file = path.join(mirror, encodeCwd(cwd), sid + '.jsonl')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(
      file,
      record('user', 'earlier question', A_TURN_FROM_BEFORE_THE_BIND) +
        record('assistant', [{ type: 'text', text: 'earlier answer' }], A_TURN_FROM_BEFORE_THE_BIND)
    )
    const tracker = trackerWiredAsTheAppWiresIt()
    const replies: string[] = []
    tracker.on('turn-ended', (e) => replies.push(e.turn.reply))
    const status = (): string | undefined => tracker.list().find((x) => x.tabId === 'tabRT')?.status
    try {
      tracker.track('tabRT', cwd, { host: 'devbox', projectsRoot: mirror, tmuxName: `k-${sid}` })
      tracker.bindSession('tabRT', file, sid, cwd)
      await expect
        .poll(() => tracker.list().find((x) => x.tabId === 'tabRT')?.title)
        .toBe('earlier question')
      tracker.receive('tabRT', { type: 'prompt' })
      await expect.poll(status).toBe('working')
      tracker.receive('tabRT', { type: 'stop' })
      await expect.poll(status).not.toBe('working')

      fs.appendFileSync(file, record('user', 'hello'))
      await new Promise((r) =>
        setTimeout(r, PAST_THE_TIME_A_REPLY_AFTER_A_STOP_MEANS_A_NEW_TURN_MS)
      )
      fs.appendFileSync(file, record('assistant', [{ type: 'text', text: 'Hi.' }]))
      await expect
        .poll(() => replies, { timeout: TURN_TEXT_WAIT_SHORTENED_BUT_LONGER_THAN_THAT_MS * 4 })
        .toEqual(['Hi.'])
      expect(status()).not.toBe('working')
    } finally {
      tracker.untrack('tabRT')
    }
  })
})

const A_FILE_IS_READ_WITHIN = { timeout: 10_000 }
const FIVE_MINUTES_MS = 5 * 60_000
const PAST_ANY_WAIT_FOR_THE_LINES_OF_A_STOP_MS = 90_000
const STILL_IN_THE_SECOND_ITS_STOP_IS_WRITTEN_AS_MS = 900
const PAST_THE_SECOND_ITS_STOP_IS_WRITTEN_AS_MS = 1600

interface TabFedByItsFiles {
  hookLog(event: 'prompt' | 'notify' | 'stop' | 'stop-failed', more?: object): void
  pullArrives(): void
  transcript(...lines: string[]): void
  hasRead(words: string): Promise<void>
  status(): string | undefined
  everyStatusSoFar(): string[]
  turnIsOver(): boolean
  background(): string[]
  endedTurns(): EndedTurn[]
}

interface EndedTurn {
  said: string[]
  reply: string
  cutShort?: string
  error?: string
}

async function withTab(
  sid: string,
  where: 'on this Mac' | 'on another machine',
  drive: (tab: TabFedByItsFiles) => Promise<void>
): Promise<void> {
  const tabId = `pty-${sid}`
  const cwd = path.join(home, 'app')
  const remote = where === 'on another machine'
  const userData = fs.mkdtempSync(path.join(home, 'user-data-'))
  const hookDir = remote ? mirrorHookDir(userData, 'devbox') : path.join(userData, 'hook-sessions')
  const projects = remote
    ? path.join(userData, 'mirrored-projects')
    : path.join(home, '.claude', 'projects')
  const file = path.join(projects, encodeCwd(cwd), sid + '.jsonl')
  for (const dir of [hookDir, path.dirname(file), cwd]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    file,
    record('user', 'earlier question', A_TURN_FROM_BEFORE_THE_BIND) +
      record('assistant', [{ type: 'text', text: 'earlier answer' }], A_TURN_FROM_BEFORE_THE_BIND)
  )
  const tracker = trackerWiredAsTheAppWiresIt()
  const info = (): ReturnType<typeof tracker.list>[number] | undefined =>
    tracker.list().find((x) => x.tabId === tabId)
  const ended: EndedTurn[] = []
  tracker.on('turn-ended', ({ turn }) =>
    ended.push({
      said: turn.said.map((line) => line.text),
      reply: turn.reply,
      cutShort: turn.cutShort,
      error: turn.error
    })
  )
  const statuses: string[] = []
  runtimeOf(tracker).on('status', (edge) => {
    if (edge.tabId === tabId) statuses.push(edge.next)
  })
  const { ClaudeBackend } = await import('../../../../src/agents/claude/main/backend')
  const backend: ClaudeBackend = new ClaudeBackend({
    pty: { get: () => ({ alive: true }), pidOf: () => undefined, clearResumeIntent: () => {} },
    tracker,
    remoteTargets: () => [{ host: 'devbox', paths: [] }],
    machines: {
      newInTheMirrorSince: () => 0,
      sizeInTheMirrorBeforeThisRun: () => 0,
      mirrorPulledThisRun: () => true
    },
    userData: () => userData,
    events: (id: string, event: SessionEvent) => backend.observe(id, event)
  } as unknown as ClaudeBackendDeps)
  try {
    tracker.track(
      tabId,
      cwd,
      remote ? { host: 'devbox', projectsRoot: projects, tmuxName: `k-${sid}` } : undefined
    )
    tracker.bindSession(tabId, file, sid, cwd)
    await expect.poll(() => info()?.title, A_FILE_IS_READ_WITHIN).toBe('earlier question')
    if (remote) backend.watchRemoteHookMirrors()
    else backend.watchLocalHooks(hookDir)
    await drive({
      hookLog: (event, more = {}) =>
        fs.appendFileSync(
          path.join(hookDir, `${tabId}.status.jsonl`),
          JSON.stringify({ tabId, event, sessionId: sid, message: '', tmux: '', ...more }) + '\n'
        ),
      pullArrives: () => backend.mirrorPulled('devbox'),
      transcript: (...lines) => fs.appendFileSync(file, lines.join('')),
      hasRead: (words) =>
        expect
          .poll(() => JSON.stringify(tracker.turnsOf(sid, 5)), A_FILE_IS_READ_WITHIN)
          .toContain(words),
      status: () => info()?.status,
      everyStatusSoFar: () => statuses,
      turnIsOver: () => runtimeOf(tracker).turnOver(tabId),
      background: () => (info()?.background ?? []).map((item) => item.id),
      endedTurns: () => ended
    })
  } finally {
    tracker.untrack(tabId)
  }
}

const says = (words: string, at: number): string =>
  record('assistant', [{ type: 'text', text: words }], new Date(at).toISOString())
const types = (words: string, at: number, promptId?: string): string =>
  record('user', words, new Date(at).toISOString(), { ...TYPED_BY_THE_OWNER, promptId })
const callsATool = (at: number): string =>
  record(
    'assistant',
    [{ type: 'tool_use', id: `toolu_${at}`, name: 'Bash', input: { command: 'cat build.log' } }],
    new Date(at).toISOString()
  )
// CC§8
const claudeSaysItEnded = (taskId: string): string =>
  JSON.stringify({
    type: 'queue-operation',
    operation: 'enqueue',
    timestamp: new Date().toISOString(),
    content: `<task-notification>\n<task-id>${taskId}</task-id>\n<status>completed</status>\n</task-notification>`
  }) + '\n'
const wholeSecondOnAClock = (aheadOfThisMacMs: number): number =>
  Math.floor((Date.now() + aheadOfThisMacMs) / 1000) * 1000
const longAfterTheRowTurnedDone = (): Promise<void> =>
  new Promise((r) => setTimeout(r, PAST_THE_TIME_A_REPLY_AFTER_A_STOP_MEANS_A_NEW_TURN_MS))

// CC§2
describe('a tab whose turn is done, by the times its own machine wrote', () => {
  it.each([
    ['a Stop, on a machine whose clock is five minutes behind', 'stop', -FIVE_MINUTES_MS, '1'],
    [
      'an API error, on a machine whose clock is five minutes ahead',
      'stop-failed',
      FIVE_MINUTES_MS,
      '2'
    ]
  ] as const)(
    'stays done when lines written before its end arrive long after it, though the words read by then looked like the last ones: ended by %s',
    async (_, end, clock, id) => {
      await withTab(
        `16270000-0000-4000-8000-00000000000${id}`,
        'on another machine',
        async (tab) => {
          tab.hookLog('prompt')
          await expect.poll(tab.status, A_FILE_IS_READ_WITHIN).toBe('working')
          const stoppedAt = wholeSecondOnAClock(clock)
          tab.transcript(
            types('check the build', stoppedAt - 4000),
            says('Looking.', stoppedAt - 3000)
          )
          await tab.hasRead('Looking.')
          tab.hookLog(end, { at: stoppedAt / 1000 })
          await expect.poll(tab.status, A_FILE_IS_READ_WITHIN).toBe('waiting')

          await longAfterTheRowTurnedDone()
          tab.transcript(
            callsATool(stoppedAt - 2000),
            says('It passed.', stoppedAt + STILL_IN_THE_SECOND_ITS_STOP_IS_WRITTEN_AS_MS)
          )
          await tab.hasRead('It passed.')
          expect(tab.status()).toBe('waiting')
        }
      )
    }
  )

  it('stays done when none of its lines arrive until more than a minute after its Stop', async () => {
    await withTab('16270000-0000-4000-8000-000000000003', 'on another machine', async (tab) => {
      tab.hookLog('prompt')
      await expect.poll(tab.status, A_FILE_IS_READ_WITHIN).toBe('working')
      const stoppedAt = wholeSecondOnAClock(0)
      tab.hookLog('stop', { at: stoppedAt / 1000 })
      await expect.poll(tab.status, A_FILE_IS_READ_WITHIN).toBe('waiting')

      const realNow = Date.now
      const clock = vi
        .spyOn(Date, 'now')
        .mockImplementation(() => realNow() + PAST_ANY_WAIT_FOR_THE_LINES_OF_A_STOP_MS)
      try {
        tab.transcript(types('hello', stoppedAt - 2000), says('Hi.', stoppedAt - 1000))
        await tab.hasRead('Hi.')
        expect(tab.status()).toBe('waiting')
      } finally {
        clock.mockRestore()
      }
    })
  })

  it('turns done once Claude says the background command its turn left ended, though the owner’s line that opened the turn arrived only after its Stop', async () => {
    await withTab('16270000-0000-4000-8000-000000000004', 'on another machine', async (tab) => {
      tab.hookLog('prompt')
      await expect.poll(tab.status, A_FILE_IS_READ_WITHIN).toBe('working')
      const stoppedAt = wholeSecondOnAClock(0)
      tab.hookLog('stop', { at: stoppedAt / 1000, bgl: 'bash_1:shell' })
      await expect.poll(tab.background, A_FILE_IS_READ_WITHIN).toEqual(['bash_1'])

      tab.transcript(types('start the build', stoppedAt - 2000), says('Started.', stoppedAt - 1000))
      await tab.hasRead('Started.')
      tab.transcript(claudeSaysItEnded('bash_1'))
      await expect.poll(tab.status, A_FILE_IS_READ_WITHIN).toBe('waiting')
    })
  })

  it.each([
    [
      'on another machine whose clock is five minutes behind',
      'on another machine',
      -FIVE_MINUTES_MS,
      true,
      '5'
    ],
    [
      'on another machine whose clock is five minutes ahead',
      'on another machine',
      FIVE_MINUTES_MS,
      true,
      '6'
    ],
    ['on this Mac', 'on this Mac', 0, true, '7'],
    [
      'on another machine whose older hook script writes no time',
      'on another machine',
      -FIVE_MINUTES_MS,
      false,
      '8'
    ]
  ] as const)(
    'reads as working again once Claude goes on after its Stop with no prompt report: %s',
    async (_, where, clock, writesTheTime, id) => {
      await withTab(`16270000-0000-4000-8000-00000000000${id}`, where, async (tab) => {
        tab.hookLog('prompt')
        await expect.poll(tab.status, A_FILE_IS_READ_WITHIN).toBe('working')
        const stoppedAt = wholeSecondOnAClock(clock)
        tab.transcript(types('check the build', stoppedAt - 2000), says('Done.', stoppedAt - 1000))
        await tab.hasRead('Done.')
        tab.hookLog('stop', writesTheTime ? { at: stoppedAt / 1000 } : {})
        await expect.poll(tab.status, A_FILE_IS_READ_WITHIN).toBe('waiting')

        await longAfterTheRowTurnedDone()
        tab.transcript(callsATool(stoppedAt + PAST_THE_SECOND_ITS_STOP_IS_WRITTEN_AS_MS))
        await expect.poll(tab.status, A_FILE_IS_READ_WITHIN).toBe('working')
      })
    }
  )

  it.each([
    ['on another machine', 'on another machine', {}, '9'],
    ['on this Mac', 'on this Mac', {}, 'a'],
    [
      'on another machine, while a background command the turn left still runs',
      'on another machine',
      { bgl: 'bash_1:shell' },
      'b'
    ]
  ] as const)(
    'works again at once when a line the owner queued during the turn starts the next one right after its Stop, with no prompt report: %s',
    async (_, where, left, id) => {
      await withTab(`16270000-0000-4000-8000-00000000000${id}`, where, async (tab) => {
        tab.hookLog('prompt')
        await expect.poll(tab.status, A_FILE_IS_READ_WITHIN).toBe('working')
        const stoppedAt = wholeSecondOnAClock(0)
        tab.transcript(types('check the build', stoppedAt - 2000), says('Done.', stoppedAt - 1000))
        await tab.hasRead('Done.')
        tab.hookLog('stop', { at: stoppedAt / 1000, ...left })
        await expect.poll(tab.turnIsOver, A_FILE_IS_READ_WITHIN).toBe(true)

        tab.transcript(
          types('now the docs', stoppedAt + STILL_IN_THE_SECOND_ITS_STOP_IS_WRITTEN_AS_MS)
        )
        await tab.hasRead('now the docs')
        expect(tab.turnIsOver()).toBe(false)
        expect(tab.status()).toBe('working')
      })
    }
  )
})

// CC§13
const anotherSessionSends = (words: string, promptId: string, at: number): string =>
  JSON.stringify({
    type: 'user',
    isSidechain: false,
    isMeta: true,
    promptId,
    turnOrigin: 'peer',
    origin: { kind: 'peer', from: 'unknown', fromMode: 'bypass' },
    timestamp: new Date(at).toISOString(),
    message: {
      role: 'user',
      content: `Another Claude session sent a message:\n<cross-session-message from-mode="bypass">\n${words}\n</cross-session-message>\n\nThis came from another Claude session — not typed by your user.`
    }
  }) + '\n'
const theOwnerTypes = (words: string, promptId: string, at: number): string =>
  JSON.stringify({ ...JSON.parse(types(words, at)), promptId }) + '\n'
// CC§34
const failsWith = (error: string, at: number): string =>
  JSON.stringify({ ...JSON.parse(says(error, at)), isApiErrorMessage: true }) + '\n'
const PAST_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS = TURN_TEXT_WAIT_SHORTENED_BUT_LONGER_THAN_THAT_MS * 2

// CC§2
describe('a tab whose next message began, and was read, before the Stop of the turn it waited for', () => {
  const FIRST = { said: ['Check the build'], reply: 'The build passed.' }
  const SECOND = { said: ['Check the docs'], reply: 'The docs are fine.' }

  it.each([
    {
      order: 'the second’s own prompt report comes right after that Stop',
      where: 'on another machine',
      theSecondReportsItsPrompt: true,
      theSecondIsOverToo: false,
      id: '1'
    },
    {
      order: 'the second’s prompt was reported while the first ran, under the first’s id',
      where: 'on another machine',
      theSecondReportsItsPrompt: false,
      theSecondIsOverToo: false,
      id: '2'
    },
    {
      order: 'the second’s reply was read before that Stop as well',
      where: 'on another machine',
      theSecondReportsItsPrompt: true,
      theSecondIsOverToo: true,
      id: '3'
    },
    {
      order: 'the second’s own prompt report comes right after that Stop',
      where: 'on this Mac',
      theSecondReportsItsPrompt: true,
      theSecondIsOverToo: false,
      id: '4'
    }
  ] as const)(
    'ends each turn once, at its own Stop, with its own message and its own reply, though all was written in one second: $where, $order',
    async ({ where, theSecondReportsItsPrompt, theSecondIsOverToo, id }) => {
      await withTab(`45300000-0000-4000-8000-00000000000${id}`, where, async (tab) => {
        const allWrittenAt = wholeSecondOnAClock(0)
        const at = allWrittenAt / 1000
        const [first, next] = [`first-${id}`, `next-${id}`]
        tab.hookLog('prompt', { promptId: first, at })
        if (!theSecondReportsItsPrompt) tab.hookLog('prompt', { promptId: first, at })
        await expect.poll(tab.status, A_FILE_IS_READ_WITHIN).toBe('working')
        const theSecondsReply = says(SECOND.reply, allWrittenAt + 400)
        tab.transcript(
          anotherSessionSends(FIRST.said[0], first, allWrittenAt + 100),
          says(FIRST.reply, allWrittenAt + 200),
          anotherSessionSends(SECOND.said[0], next, allWrittenAt + 300),
          ...(theSecondIsOverToo ? [theSecondsReply] : [])
        )
        await tab.hasRead(theSecondIsOverToo ? SECOND.reply : SECOND.said[0])
        expect(tab.endedTurns()).toEqual([])

        tab.hookLog('stop', { promptId: first, at })
        if (theSecondReportsItsPrompt) tab.hookLog('prompt', { promptId: next, at })
        if (!theSecondIsOverToo) {
          await expect.poll(tab.endedTurns, A_FILE_IS_READ_WITHIN).toEqual([FIRST])
          await new Promise((r) => setTimeout(r, PAST_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS))
          expect(tab.endedTurns()).toEqual([FIRST])
          tab.transcript(theSecondsReply)
          await tab.hasRead(SECOND.reply)
          expect(tab.endedTurns()).toEqual([FIRST])
        }

        tab.hookLog('stop', { promptId: next, at })
        await expect.poll(tab.endedTurns, A_FILE_IS_READ_WITHIN).toEqual([FIRST, SECOND])
      })
    }
  )

  it.each([
    { where: 'on another machine', id: '5' },
    { where: 'on this Mac', id: '6' }
  ] as const)(
    'tells a turn that an API error ended as failed under its own message, and the owner’s next one, read before that end, as the turn that went well: $where',
    async ({ where, id }) => {
      await withTab(`45300000-0000-4000-8000-00000000000${id}`, where, async (tab) => {
        const error = 'API Error: 500 Internal server error'
        const failed = { said: ['read the notes'], reply: error, cutShort: 'failed', error }
        const wentWell = { said: ['fix the login'], reply: 'The login works.' }
        const allWrittenAt = wholeSecondOnAClock(0)
        const at = allWrittenAt / 1000
        const [first, next] = [`first-${id}`, `next-${id}`]
        tab.hookLog('prompt', { promptId: first, at })
        await expect.poll(tab.status, A_FILE_IS_READ_WITHIN).toBe('working')
        tab.transcript(
          theOwnerTypes(failed.said[0], first, allWrittenAt + 100),
          failsWith(error, allWrittenAt + 200),
          theOwnerTypes(wentWell.said[0], next, allWrittenAt + 300)
        )
        await tab.hasRead(wentWell.said[0])
        expect(tab.endedTurns()).toEqual([])

        tab.hookLog('stop-failed', { promptId: first, at, message: error })
        tab.hookLog('prompt', { promptId: next, at })
        await expect.poll(tab.endedTurns, A_FILE_IS_READ_WITHIN).toEqual([failed])
        await new Promise((r) => setTimeout(r, PAST_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS))
        expect(tab.endedTurns()).toEqual([failed])
        expect(tab.status()).toBe('working')

        tab.transcript(says(wentWell.reply, allWrittenAt + 400))
        await tab.hasRead(wentWell.reply)
        tab.hookLog('stop', { promptId: next, at })
        await expect.poll(tab.endedTurns, A_FILE_IS_READ_WITHIN).toEqual([failed, wentWell])
      })
    }
  )
})

// CC§2
describe('the row of a tab whose waiting line was read before the Stop of the turn it waited for', () => {
  const FIRST = { said: ['check the build'], reply: 'The build passed.' }

  it.each([
    { kind: 'a typed line', where: 'on this Mac', sends: types, left: '', id: '1' },
    { kind: 'a typed line', where: 'on another machine', sends: types, left: '', id: '2' },
    {
      kind: 'a typed line, after a turn that left a background command, which ends while Claude works on the line',
      where: 'on another machine',
      sends: types,
      left: 'bash_1',
      id: '3'
    },
    {
      kind: 'a message from another session',
      where: 'on this Mac',
      sends: (words: string, at: number, promptId: string) =>
        anotherSessionSends(words, promptId, at),
      left: '',
      id: '4'
    }
  ] as const)(
    'stays on working through that Stop, and reads done at the Stop of the waiting line’s own turn: $where, $kind',
    async ({ where, sends, left, id }) => {
      await withTab(`39210000-0000-4000-8000-00000000000${id}`, where, async (tab) => {
        const stoppedAt = wholeSecondOnAClock(0)
        const at = stoppedAt / 1000
        const [first, next] = [`first-${id}`, `next-${id}`]
        tab.hookLog('prompt', { promptId: first, at })
        tab.hookLog('prompt', { promptId: first, at })
        await expect.poll(tab.status, A_FILE_IS_READ_WITHIN).toBe('working')
        const statusesBeforeTheStop = tab.everyStatusSoFar().length
        tab.transcript(
          types(FIRST.said[0], stoppedAt - 2000, first),
          says(FIRST.reply, stoppedAt - 1000),
          sends('now the docs', stoppedAt + STILL_IN_THE_SECOND_ITS_STOP_IS_WRITTEN_AS_MS, next)
        )
        await tab.hasRead('now the docs')

        tab.hookLog('stop', { promptId: first, at, bgl: left && `${left}:shell` })
        await expect.poll(tab.endedTurns, A_FILE_IS_READ_WITHIN).toEqual([FIRST])
        if (left) {
          await expect.poll(tab.background, A_FILE_IS_READ_WITHIN).toEqual([left])
          tab.transcript(claudeSaysItEnded(left))
          await expect.poll(tab.background, A_FILE_IS_READ_WITHIN).toEqual([])
        }
        await longAfterTheRowTurnedDone()
        expect(tab.status()).toBe('working')

        const nextStoppedAt = stoppedAt + PAST_THE_SECOND_ITS_STOP_IS_WRITTEN_AS_MS
        tab.transcript(says('The docs are fine.', nextStoppedAt))
        await tab.hasRead('The docs are fine.')
        tab.hookLog('stop', { promptId: next, at: Math.floor(nextStoppedAt / 1000), bgl: '' })
        await expect.poll(tab.status, A_FILE_IS_READ_WITHIN).toBe('waiting')
        expect(tab.everyStatusSoFar().slice(statusesBeforeTheStop)).toEqual(['waiting'])
      })
    }
  )

  it('goes from waiting for a yes to working, and reads done at the Stop of the next turn, when the yes was given on the other machine and the rest of that turn and the message that started the next one arrive together with its Stop', async () => {
    await withTab('39210000-0000-4000-8000-00000000000b', 'on another machine', async (tab) => {
      const stoppedAt = wholeSecondOnAClock(0)
      const at = stoppedAt / 1000
      tab.hookLog('prompt', { promptId: 'first', at })
      tab.hookLog('notify', {
        promptId: 'first',
        at,
        message: 'Claude needs your permission to use Bash'
      })
      await expect.poll(tab.status, A_FILE_IS_READ_WITHIN).toBe('approval')
      const statusesBeforeTheStop = tab.everyStatusSoFar().length

      tab.transcript(
        types(FIRST.said[0], stoppedAt - 3000, 'first'),
        callsATool(stoppedAt - 2000),
        says(FIRST.reply, stoppedAt - 1000),
        anotherSessionSends(
          'now the docs',
          'next',
          stoppedAt + STILL_IN_THE_SECOND_ITS_STOP_IS_WRITTEN_AS_MS
        )
      )
      tab.hookLog('stop', { promptId: 'first', at, bgl: '' })
      tab.pullArrives()
      await expect.poll(tab.endedTurns, A_FILE_IS_READ_WITHIN).toEqual([FIRST])
      await longAfterTheRowTurnedDone()
      expect(tab.status()).toBe('working')

      tab.hookLog('stop', { promptId: 'next', at: at + 1, bgl: '' })
      await expect.poll(tab.status, A_FILE_IS_READ_WITHIN).toBe('waiting')
      expect(tab.everyStatusSoFar().slice(statusesBeforeTheStop)).toEqual(['working', 'waiting'])
    })
  })

  it.each([
    {
      why: 'two lines went as one turn, and its Stop names the second',
      waiting: (at: number) => [types('now the docs', at, 'next')],
      answeredWithTheFirst: true,
      theStopNames: { promptId: 'next' },
      id: '5'
    },
    {
      why: 'the line was typed during a tool call and taken into the running turn, and its Stop names the first',
      waiting: (at: number) => [callsATool(at - 500), types('now the docs', at, 'next')],
      answeredWithTheFirst: true,
      theStopNames: { promptId: 'first' },
      id: 'a'
    },
    {
      why: 'an older hook script does not say which turn the Stop ended',
      waiting: (at: number) => [types('now the docs', at, 'next')],
      answeredWithTheFirst: false,
      theStopNames: {},
      id: '6'
    },
    {
      why: 'what waited was /context, which starts no turn',
      waiting: (at: number) => [types('<command-name>/context</command-name>', at, 'next')],
      answeredWithTheFirst: false,
      theStopNames: { promptId: 'first' },
      id: '7'
    },
    {
      why: 'what waited was /compact, which an older Claude Code first writes down like a plain line',
      waiting: (at: number) => [
        record('user', '/compact', new Date(at).toISOString(), { promptId: 'next' })
      ],
      answeredWithTheFirst: false,
      theStopNames: { promptId: 'first' },
      id: '8'
    },
    {
      why: 'the owner had already stopped the waiting line’s own turn with Esc, on a machine whose clock is five minutes behind',
      clock: -FIVE_MINUTES_MS,
      waiting: (at: number) => [
        types('now the docs', at, 'next'),
        says('Reading the docs.', at + 200),
        record(
          'user',
          [{ type: 'text', text: '[Request interrupted by user]' }],
          new Date(at + 400).toISOString(),
          { promptId: 'next' }
        )
      ],
      answeredWithTheFirst: false,
      theStopNames: { promptId: 'first' },
      id: '9'
    }
  ])(
    'reads done at the only Stop that comes: $why',
    async ({ clock = 0, waiting, answeredWithTheFirst, theStopNames, id }) => {
      await withTab(
        `39210000-0000-4000-8000-00000000000${id}`,
        'on another machine',
        async (tab) => {
          const stoppedAt = wholeSecondOnAClock(clock)
          tab.hookLog('prompt', { promptId: 'first', at: stoppedAt / 1000 })
          await expect.poll(tab.status, A_FILE_IS_READ_WITHIN).toBe('working')
          const reply = says('All is fine.', stoppedAt - 1000)
          tab.transcript(
            types('check the build', stoppedAt - 3000, 'first'),
            ...(answeredWithTheFirst
              ? [...waiting(stoppedAt - 2000), reply]
              : [reply, ...waiting(stoppedAt + STILL_IN_THE_SECOND_ITS_STOP_IS_WRITTEN_AS_MS)])
          )
          await tab.hasRead('All is fine.')

          tab.hookLog('stop', { ...theStopNames, at: stoppedAt / 1000, bgl: '' })
          await expect.poll(tab.status, A_FILE_IS_READ_WITHIN).toBe('waiting')
          await longAfterTheRowTurnedDone()
          expect(tab.status()).toBe('waiting')
        }
      )
    }
  )
})
