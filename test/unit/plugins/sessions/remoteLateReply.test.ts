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

const record = (type: 'user' | 'assistant', content: unknown, at?: string): string =>
  JSON.stringify({
    type,
    isSidechain: false,
    timestamp: at ?? new Date().toISOString(),
    ...(type === 'user' && { origin: { kind: 'human' } }),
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
  hookLog(event: 'prompt' | 'stop' | 'stop-failed', more?: object): void
  transcript(...lines: string[]): void
  hasRead(words: string): Promise<void>
  status(): string | undefined
  turnIsOver(): boolean
  background(): string[]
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
      transcript: (...lines) => fs.appendFileSync(file, lines.join('')),
      hasRead: (words) =>
        expect
          .poll(() => JSON.stringify(tracker.turnsOf(sid, 5)), A_FILE_IS_READ_WITHIN)
          .toContain(words),
      status: () => info()?.status,
      turnIsOver: () => runtimeOf(tracker).turnOver(tabId),
      background: () => (info()?.background ?? []).map((item) => item.id)
    })
  } finally {
    tracker.untrack(tabId)
  }
}

const says = (words: string, at: number): string =>
  record('assistant', [{ type: 'text', text: words }], new Date(at).toISOString())
const types = (words: string, at: number): string =>
  record('user', words, new Date(at).toISOString())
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
