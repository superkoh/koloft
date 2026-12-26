import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import type { ClaudeSessionInfo as SessionInfo } from '../../../../src/agents/claude/main/claudeSessionInfo'
import type { ClaudeBackend, ClaudeBackendDeps } from '../../../../src/agents/claude/main/backend'
import type { SessionEvent } from '@shared/sessionEvent'
import type { SessionTracker } from '../../helpers/sessionTracker'
import {
  useSessionTrackers,
  home,
  projectsRoot,
  TURN_TEXT_WAIT_SHORTENED_MS,
  HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS,
  newTracker,
  makeWorkspace,
  writeJsonl,
  waitFor,
  at,
  human,
  said,
  text,
  turnsEnded,
  A_TASK_NOTIFICATION,
  appendLive
} from '../../helpers/sessionTracker'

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
  const ANNOUNCED = 'is announced once, with its reply, at its Stop'
  // CC§2
  it.each([
    { source: 'startup', where: 'on this Mac', onDisk: 'its prompt', outcome: ANNOUNCED },
    { source: 'startup', where: 'on this Mac', onDisk: 'its prompt and reply', outcome: ANNOUNCED },
    { source: 'clear', where: 'on this Mac', onDisk: 'its prompt and reply', outcome: ANNOUNCED },
    {
      source: 'startup',
      where: 'on a remote machine',
      onDisk: 'its prompt and reply',
      outcome: ANNOUNCED
    },
    {
      source: 'resume',
      where: 'on this Mac',
      onDisk: 'its prompt and reply',
      outcome: 'is old history, never announced'
    }
  ])(
    'a turn with $onDisk already in the transcript when the tab is tied to a session $where whose start hook says "$source" $outcome',
    async ({ source, where, onDisk, outcome }) => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      const ended = turnsEnded(tracker)
      const tab = 'tabTiedLate'
      const sid = '35180000-0001-4000-8222-222222222222'
      const justBeforeTheTie = { timestamp: new Date(Date.now() - 500).toISOString() }
      const prompt = { ...(human('fix the login', 0) as object), ...justBeforeTheTie }
      const reply = said(text('Fixed.'), 0, justBeforeTheTie)
      const replyIsOnDisk = onDisk === 'its prompt and reply'
      const remote = { host: 'devbox', projectsRoot, tmuxName: `k-${sid}` }
      tracker.track(tab, cwd, where === 'on a remote machine' ? remote : undefined)
      const file = writeJsonl(cwd, sid, replyIsOnDisk ? [prompt, reply] : [prompt])
      tracker.bindSession(tab, file, sid, cwd, '', source)
      tracker.receive(tab, { type: 'prompt' })
      await waitFor(tracker, (x) => x.tabId === tab && x.title === 'fix the login')

      tracker.receive(tab, { type: 'stop' })
      if (!replyIsOnDisk) {
        const REPLY_LANDS_AFTER_THE_STOP_HOOK_MS = 80
        await new Promise((r) => setTimeout(r, REPLY_LANDS_AFTER_THE_STOP_HOOK_MS))
        appendLive(file, reply)
      }
      const expected = outcome === ANNOUNCED ? [{ said: ['fix the login'], reply: 'Fixed.' }] : []
      await expect.poll(() => ended, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 }).toEqual(expected)
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(ended).toEqual(expected)
    }
  )

  // CC§2
  it.each([
    {
      opened: 'the owner’s next prompt opened',
      sid: '35180000-0002-4000-8222-222222222222',
      onDisk: [human('now the tests', 3), said(text('On it.'), 4)]
    },
    {
      opened: 'a finished background task opened, with nothing said yet,',
      sid: '35180000-0006-4000-8222-222222222222',
      onDisk: [
        { type: 'system', subtype: 'turn_duration', isSidechain: false, timestamp: at(3) },
        { ...A_TASK_NOTIFICATION, timestamp: at(4) }
      ]
    }
  ])(
    'a second turn $opened already in the transcript when the tab is tied to a session that just started, is not announced as finished, with its unfinished words, at the first turn’s Stop',
    async ({ sid, onDisk }) => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      const ended = turnsEnded(tracker)
      const tab = 'tabTiedLater'
      const file = writeJsonl(cwd, sid, [
        human('fix the login', 1),
        said(text('Fixed.'), 2),
        ...onDisk
      ])
      tracker.track(tab, cwd)
      tracker.bindSession(tab, file, sid, cwd, '', 'startup')
      for (const type of ['prompt', 'stop', 'prompt'] as const) tracker.receive(tab, { type })
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS / 3))
      appendLive(file, said(text('Looking at the build.'), 0))
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(ended).toEqual([])
      expect(tracker.turnsOf(sid, 5)?.at(-1)?.reply).toContain('Looking at the build.')
    }
  )

  // CC§2
  // ADR-0062
  describe('a tab on this Mac Koloft takes back after a restart, whose claude ran on while Koloft was closed', () => {
    const TAB = 'tabRanOn'
    const statusLogIn = (hooks: string): string => path.join(hooks, `${TAB}.status.jsonl`)
    const claudeReportsIn =
      (hooks: string) =>
      (sessionId: string, event: string, more: object = {}): void =>
        fs.appendFileSync(
          statusLogIn(hooks),
          JSON.stringify({ tabId: TAB, sessionId, event, ...more }) + '\n'
        )

    async function koloftTakesItBack(
      tracker: SessionTracker,
      cwd: string,
      hooks: string,
      { sessionId, logBytesWhenKoloftLeft }: { sessionId?: string; logBytesWhenKoloftLeft: number }
    ): Promise<void> {
      const { ClaudeBackend } = await import('../../../../src/agents/claude/main/backend')
      const backend: ClaudeBackend = new ClaudeBackend({
        pty: {
          get: (id: string) => (id === TAB ? { alive: true, cwd } : undefined),
          pidOf: () => undefined,
          clearResumeIntent: () => {}
        },
        tracker,
        sessionRebound: () => {},
        store: () => ({
          onSessionStart: () => {},
          onSessionBound: () => {},
          dropOwnership: () => {}
        }),
        events: (id: string, event: SessionEvent) => backend.observe(id, event)
      } as unknown as ClaudeBackendDeps)
      backend.watchLocalHooks(hooks)
      await backend.takeBack({ tabId: TAB, facts: { sessionId }, logBytesWhenKoloftLeft })
    }

    it.each([
      { source: 'startup', sid: '35180000-0003-4000-8222-222222222222', before: undefined },
      {
        source: 'clear',
        sid: '35180000-0004-4000-8222-222222222222',
        before: '35180000-0005-4000-8222-222222222222'
      }
    ])(
      'a session whose start hook says "$source" and whose first turn ended while Koloft was closed: that turn is not announced, and the turn a finished background task opens later is announced once, with only its own words',
      async ({ source, sid, before }) => {
        const cwd = makeWorkspace({})
        const hooks = fs.mkdtempSync(path.join(home, 'hooks-'))
        const log = statusLogIn(hooks)
        const claudeReports = claudeReportsIn(hooks)
        const itsStart = (from: string): object => ({ source: from, cwd })
        fs.writeFileSync(log, '')
        if (before) {
          writeJsonl(cwd, before, [human('an older question', 1), said(text('an older answer'), 2)])
          claudeReports(before, 'start', itsStart('startup'))
          claudeReports(before, 'prompt')
          claudeReports(before, 'stop')
        }
        const logBytesWhenKoloftLeft = fs.statSync(log).size
        const file = writeJsonl(cwd, sid, [human('fix the login', 3), said(text('Fixed.'), 4)])
        claudeReports(sid, 'start', itsStart(source))
        claudeReports(sid, 'prompt')
        claudeReports(sid, 'stop')

        const tracker = newTracker()
        const ended = turnsEnded(tracker)
        await koloftTakesItBack(tracker, cwd, hooks, { sessionId: before, logBytesWhenKoloftLeft })
        await waitFor(tracker, (x) => x.tabId === TAB && x.title === 'fix the login')

        claudeReports(sid, 'prompt')
        appendLive(file, A_TASK_NOTIFICATION, said(text('The build passed.'), 0))
        claudeReports(sid, 'stop')
        const onlyTheNewWords = [{ said: [], reply: 'The build passed.' }]
        await expect
          .poll(() => ended, { timeout: HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS })
          .not.toEqual([])
        await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
        expect(ended).toEqual(onlyTheNewWords)
      }
    )

    // CC§8
    it('a session that started a teammate and ended its turn while Koloft was closed shows as waiting, with the teammate idle, and never as working', async () => {
      const cwd = makeWorkspace({})
      const hooks = fs.mkdtempSync(path.join(home, 'hooks-'))
      const claudeReports = claudeReportsIn(hooks)
      const sid = '35180000-0007-4000-8222-222222222222'
      const teammateStarted = {
        type: 'user',
        isSidechain: false,
        timestamp: at(4),
        toolUseResult: { status: 'teammate_spawned', agentId: 'mate' },
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_mate' }] }
      }
      writeJsonl(cwd, sid, [
        human('start a teammate', 3),
        said({ type: 'tool_use', id: 'toolu_mate', name: 'Agent', input: {} }, 3),
        teammateStarted,
        said(text('It is ready.'), 5)
      ])
      claudeReports(sid, 'start', { source: 'startup', cwd })
      claudeReports(sid, 'prompt')
      claudeReports(sid, 'stop', { bgl: 'tmate:teammate' })

      const tracker = newTracker()
      const shown = new Set<SessionInfo['status']>()
      tracker.on('update', (list) => list.forEach((x) => shown.add(x.status)))
      await koloftTakesItBack(tracker, cwd, hooks, { logBytesWhenKoloftLeft: 0 })
      await expect
        .poll(() => tracker.list().map(({ status, background }) => ({ status, background })))
        .toEqual([
          {
            status: 'waiting',
            background: [{ id: 'teammates', kind: 'teammate', label: '1 idle', state: 'waiting' }]
          }
        ])
      expect(shown).not.toContain('working')
    })
  })
})
