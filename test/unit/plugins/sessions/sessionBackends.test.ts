import { describe, expect, it, vi } from 'vitest'
import { SessionBackends, type SessionBackend } from '../../../../src/core/agent/sessionBackends'
import { rowsKeptInMemory } from '../../../../src/agents/kit/main/rowsKeptInMemory'
import { sessionEventFromHook } from '../../../../src/agents/claude/main/sessionTracker'
import {
  BACKEND_LABEL,
  effectiveBackend,
  identityOf,
  launchMenus,
  SESSION_BACKENDS,
  sessionKey,
  shownAsInstalled,
  talksWithItsOwnTool,
  turnedOffLine
} from '@shared/sessionBackend'
import { ClaudeBackend, type ClaudeBackendDeps } from '../../../../src/agents/claude/main/backend'
import { codexBackend } from '../../../../src/agents/codex/main/backend'
import type { CodexSessions } from '../../../../src/agents/codex/main/codexSessions'
import { agyBackend } from '../../../../src/agents/agy/main/backend'
import type { AgySessions } from '../../../../src/agents/agy/main/agySessions'
import type { ResumeProbes } from '../../../../src/main/resumePlan'
import { KEEPS_NO_WORKTREE_RECORDS } from '../../../../src/core/agent/worktreeRecords'
import type {
  BackendId,
  BackendSessionInfo,
  BackendSessionRow,
  CreateTabOptions,
  SessionResumeRequest,
  SessionResumeResult
} from '@shared/types'
import { NO_USABLE_ACCOUNT } from '@shared/accountUsage'
import { agentManifest } from '@core/agent/registry'
import { coversTerminalWhileResuming } from '../../../../src/renderer/src/agentUi'
import { lifecycle, stubBackend } from '../../helpers/sessionBackendStub'

const row = (id: string, mtime: number): BackendSessionRow => ({
  id,
  title: id,
  cwd: '/repo',
  worktree: 'main',
  running: false,
  invalidCwd: false,
  mtime
})

describe('session backend boundary', () => {
  it('shows the history one method could read when another fails, newest first, and says which failed', async () => {
    const registry = new SessionBackends(lifecycle())
    registry.register(stubBackend('claude', async () => [row('a', 1), row('b', 3)]))
    registry.register(
      stubBackend('codex', async () => {
        throw new Error('app-server gone')
      })
    )
    const unread: BackendId[] = []
    const rows = await registry.historyRows('/repo', (id) => unread.push(id))
    expect(rows.map((r) => r.id)).toEqual(['b', 'a'])
    expect(unread).toEqual(['codex'])
  })

  it('marks every session and history row with the method it came from and the machine it runs on', async () => {
    const registry = new SessionBackends(lifecycle())
    const session = (tabId: string, remote?: { host: string }): BackendSessionInfo => ({
      tabId,
      sessionId: tabId,
      title: tabId,
      cwd: '/repo',
      treeRoot: '/repo',
      alive: true,
      updatedAt: 1,
      ...(remote ? { remote } : {})
    })
    registry.register(
      stubBackend('claude', async () => [row('a', 1)], [session('t1', { host: 'devbox' })])
    )
    registry.register(stubBackend('codex', async () => [row('b', 2)], [session('t2')]))
    expect(registry.list().map((s) => [s.tabId, s.backendId, s.host])).toEqual([
      ['t1', 'claude', 'ssh'],
      ['t2', 'codex', 'local']
    ])
    const rows = await registry.historyRows('ssh://devbox/repo', () => {})
    expect(rows.map((r) => [r.id, r.backendId, r.host])).toEqual([
      ['b', 'codex', 'ssh'],
      ['a', 'claude', 'ssh']
    ])
  })

  it('lists sessions, finds the folder occupant and the tab owner, forgets availability, adopts rows and reads history in the order of the list of agents, whatever order they were registered in', async () => {
    const registry = new SessionBackends(lifecycle())
    const walked: string[] = []
    for (const id of [...SESSION_BACKENDS].reverse())
      registry.register({
        ...stubBackend(id, async () => {
          throw new Error(`${id} history unreadable`)
        }, [
          {
            tabId: `${id}-tab`,
            sessionId: `${id}-tab`,
            title: id,
            cwd: '/repo',
            treeRoot: '/repo',
            alive: true,
            updatedAt: 1
          }
        ]),
        occupantOf: () => `${id}-session`,
        hasTab: () => true,
        forgetAvailability: () => walked.push(`forget ${id}`),
        adopt: () => walked.push(`adopt ${id}`)
      })
    expect(registry.list().map((s) => s.backendId)).toEqual(SESSION_BACKENDS)
    expect(registry.occupantOf('/repo')).toBe(`${SESSION_BACKENDS[0]}-session`)
    expect(registry.ownerOfTab('any-tab')?.id).toBe(SESSION_BACKENDS[0])
    registry.forgetAvailability()
    registry.adopt([])
    expect(walked).toEqual([
      ...SESSION_BACKENDS.map((id) => `forget ${id}`),
      ...SESSION_BACKENDS.map((id) => `adopt ${id}`)
    ])
    await expect(registry.historyRows('/repo', () => {})).rejects.toThrow(
      `${SESSION_BACKENDS[0]} history unreadable`
    )

    const lastReadable = new SessionBackends(lifecycle())
    for (const id of [...SESSION_BACKENDS].reverse())
      lastReadable.register(
        stubBackend(id, async () => {
          if (id !== SESSION_BACKENDS[0]) throw new Error('unreadable')
          return [row(`${id}-row`, 1)]
        })
      )
    const unread: BackendId[] = []
    await lastReadable.historyRows('/repo', (id) => unread.push(id))
    expect(unread).toEqual(SESSION_BACKENDS.slice(1))
  })

  it('marks the butler’s session, by its tab or its session id, and never offers the butler’s session from history', async () => {
    const registry = new SessionBackends(lifecycle())
    registry.isKoloftsOwnSession = (id) => id === 'conductor-tab' || id === 'old-conductor-session'
    const session = (tabId: string, sessionId: string): BackendSessionInfo => ({
      tabId,
      sessionId,
      title: tabId,
      cwd: '/repo',
      treeRoot: '/repo',
      alive: true,
      updatedAt: 1
    })
    registry.register(
      stubBackend('claude', async () => [row('old-conductor-session', 1), row('plain', 2)], [
        session('conductor-tab', 'new'),
        session('t2', 'old-conductor-session'),
        session('t3', 'x')
      ])
    )
    expect(registry.list().map((s) => s.overseer)).toEqual([true, true, false])
    expect((await registry.historyRows('/repo', () => {})).map((r) => r.id)).toEqual(['plain'])
  })

  it('fails the history read when no method could read anything', async () => {
    const registry = new SessionBackends(lifecycle())
    registry.register(
      stubBackend('codex', async () => {
        throw new Error('app-server gone')
      })
    )
    await expect(registry.historyRows('/repo', () => {})).rejects.toThrow('app-server gone')
  })

  it('keeps native ids from different backends separate and accepts legacy Claude references', () => {
    const nativeSessionId = '00000000-0000-4000-8000-000000000001'
    const claude = sessionKey({ backendId: 'claude', sourceId: 'local', nativeSessionId })
    const codex = sessionKey({ backendId: 'codex', sourceId: 'local', nativeSessionId })
    expect(claude).not.toBe(codex)
    expect(identityOf(codex)).toEqual({ backendId: 'codex', sourceId: 'local', nativeSessionId })
    const agy = sessionKey({ backendId: 'agy', sourceId: 'local', nativeSessionId })
    expect(identityOf(agy)).toEqual({ backendId: 'agy', sourceId: 'local', nativeSessionId })
    expect(identityOf(nativeSessionId)?.backendId).toBe('claude')
  })

  it('refuses a launch with no method before reaching any backend, and hands a Codex launch here or on a machine to Codex', async () => {
    const registry = new SessionBackends(lifecycle())
    const create = vi.fn(async () => ({ ok: true as const, id: 'tab', cwd: '/repo' }))
    const backend: SessionBackend = {
      ...stubBackend('codex'),
      create,
      aliveTabFor: (key) => `tab of ${key}`
    }
    registry.register(backend)
    await expect(registry.create({ kind: undefined as never, cwd: '/repo' })).resolves.toEqual({
      ok: false,
      code: 'invalid-args'
    })
    expect(create).not.toHaveBeenCalled()
    await expect(registry.create({ kind: 'codex', cwd: '/repo' })).resolves.toMatchObject({
      ok: true
    })
    await expect(
      registry.create({ kind: 'codex', cwd: 'ssh://server/repo' })
    ).resolves.toMatchObject({ ok: true })
    expect(create).toHaveBeenCalledTimes(2)
    expect(registry.aliveTabFor('codex:local:id')).toBe('tab of codex:local:id')
    expect(registry.aliveTabFor('codex:server:id')).toBe('tab of codex:server:id')
  })

  // ADR-0030
  it('refuses a new session whose tool has no usable Koloft account, saying where to add one, before reaching the backend', async () => {
    const registry = new SessionBackends(lifecycle())
    const create = vi.fn(async () => ({ ok: true as const, id: 'tab', cwd: '/repo' }))
    registry.register({ ...stubBackend('codex'), create, accountUsable: () => false })
    await expect(registry.create({ kind: 'codex', cwd: '/repo' })).rejects.toThrow(
      NO_USABLE_ACCOUNT.codex
    )
    expect(create).not.toHaveBeenCalled()
  })

  it('refuses a new session of an agent turned off in Settings ▸ Sessions, whatever started it, but still resumes one', async () => {
    const registry = new SessionBackends(lifecycle())
    const create = vi.fn(async () => ({ ok: true as const, id: 'tab', cwd: '/repo' }))
    registry.register({ ...stubBackend('codex'), create })
    registry.turnedOff = (b) => (b === 'codex' ? turnedOffLine(b) : null)
    await expect(registry.create({ kind: 'codex', cwd: '/repo' })).rejects.toThrow(
      'Codex is turned off in Settings ▸ Sessions'
    )
    expect(create).not.toHaveBeenCalled()
    await expect(
      registry.create({ kind: 'codex', cwd: '/repo', resumeSessionId: 'thread' })
    ).resolves.toMatchObject({ ok: true })
  })

  // CC§3
  it('a worktree name Koloft picked takes the next free -N when the machine has it taken or another launch into the same repo is starting in it, whichever path that launch came by, until that tab ends; a name typed by hand keeps its name and holds it', async () => {
    const registry = new SessionBackends(lifecycle())
    let tabs = 0
    const open = new Set<string>()
    const asked: (string | undefined)[] = []
    for (const id of SESSION_BACKENDS)
      registry.register({
        ...stubBackend(id),
        hasTab: (tabId) => open.has(tabId),
        create: async (o) => {
          asked.push(o.worktree)
          const tab = `tab-${++tabs}`
          open.add(tab)
          return { ok: true as const, id: tab, cwd: '/repo' }
        }
      })
    registry.worktreeRootOf = async (workspace) => workspace.replace(/\/app$/, '')
    registry.worktreeNameTakenAt = async (_root, name) => name === 'issue-7'
    const picked = (kind: BackendId, cwd = '/repo') =>
      registry.create({ kind, cwd, worktree: 'issue-7', anyFreeWorktreeName: true })
    const [first, second] = await Promise.all([picked('claude'), picked('codex', '/repo/app')])
    await registry.create({ kind: 'agy', cwd: '/repo', worktree: 'issue-7' })
    await registry.create({ kind: 'claude', cwd: '/repo/app', worktree: 'typed' })
    const takenNow = await registry.worktreeNamesTakenIn('/repo')
    expect(await takenNow('typed')).toBe(true)
    expect(await takenNow('issue-7-3')).toBe(true)
    expect(await takenNow('issue-7-4')).toBe(false)
    open.delete('tab-1')
    registry.tabExited({ tabId: 'tab-1', exitCode: 0, crashed: false }, () => undefined)
    open.delete('tab-2')
    const third = await picked('claude')
    expect(asked).toEqual(['issue-7-2', 'issue-7-3', 'issue-7', 'typed', 'issue-7-2'])
    expect([first, second, third].map((r) => r.ok && r.worktree)).toEqual([
      'issue-7-2',
      'issue-7-3',
      'issue-7-2'
    ])
  })

  // CC§3
  it.each(SESSION_BACKENDS)(
    'a worktree name typed by hand whose old branch could be reopened starts %s in the reopened folder, trusted, with no worktree left to make; a name with nothing to reopen, one Koloft picked and a scheduled one are handed over as they are, and the last two never reopen a branch',
    async (kind) => {
      const registry = new SessionBackends(lifecycle())
      const asked: Pick<CreateTabOptions, 'cwd' | 'worktree' | 'trustFolder'>[] = []
      registry.register({
        ...stubBackend(kind),
        create: async ({ cwd, worktree, trustFolder }) => {
          asked.push({ cwd, worktree, trustFolder })
          return { ok: true as const, id: `tab-${asked.length}`, cwd: cwd! }
        }
      })
      registry.worktreeRootOf = async (workspace) => workspace.replace(/\/app$/, '')
      registry.reopenLeftWorktree = async (root, name) =>
        name === 'left' ? `${root}/.claude/worktrees/${name}` : undefined
      const typed = { kind, cwd: '/repo/app' }
      await expect(registry.create({ ...typed, worktree: 'left' })).resolves.toMatchObject({
        cwd: '/repo/.claude/worktrees/left'
      })
      await registry.create({ ...typed, worktree: 'fresh' })
      await registry.create({ ...typed, worktree: 'left', anyFreeWorktreeName: true })
      await registry.create({ ...typed, worktree: 'left', scheduled: true })
      expect(asked).toEqual([
        { cwd: '/repo/.claude/worktrees/left', worktree: undefined, trustFolder: true },
        { cwd: '/repo/app', worktree: 'fresh', trustFolder: undefined },
        { cwd: '/repo/app', worktree: 'left', trustFolder: undefined },
        { cwd: '/repo/app', worktree: 'left', trustFolder: undefined }
      ])
    }
  )

  it.each(SESSION_BACKENDS)(
    'a %s launch whose picked worktree name and all its numbered copies are taken is refused with one line naming it, starts nothing, and the next launch under another name works',
    async (kind) => {
      const registry = new SessionBackends(lifecycle())
      const asked: (string | undefined)[] = []
      registry.register({
        ...stubBackend(kind),
        hasTab: () => true,
        create: async (o) => {
          asked.push(o.worktree)
          return { ok: true as const, id: `tab-${asked.length}`, cwd: '/repo' }
        }
      })
      let looks = 0
      registry.worktreeNameTakenAt = async (_root, name) => {
        if (++looks > 1000) throw new Error('kept looking for a free name for ever')
        return name.startsWith('issue-7')
      }
      const picked = (worktree: string) =>
        registry.create({ kind, cwd: '/repo', worktree, anyFreeWorktreeName: true })
      await registry.create({ kind, cwd: '/repo', worktree: 'issue-7-100' })
      await expect(picked('issue-7')).rejects.toThrow(/^No free .*"issue-7".*$/)
      expect(asked).toEqual(['issue-7-100'])
      await expect(picked('issue-8')).resolves.toMatchObject({ ok: true })
      expect(asked).toEqual(['issue-7-100', 'issue-8'])
    }
  )

  it('a session another session or a scheduled task started comes back without being told to end its turns asking, however it is resumed, and a scheduled one started in a worktree is not told either', async () => {
    const registry = new SessionBackends(lifecycle())
    const started = { ok: true as const, id: 'tab', cwd: '/repo' }
    const create = vi.fn(async (_: CreateTabOptions) => started)
    const resume = vi.fn(async (_: SessionResumeRequest) => started)
    registry.register({ ...stubBackend('agy'), create, resume })
    const helper = sessionKey({ backendId: 'agy', sourceId: 'local', nativeSessionId: 'helper' })
    const owners = sessionKey({ backendId: 'agy', sourceId: 'local', nativeSessionId: 'owners' })
    registry.endsItsTurnsQuietly = (id) => id === helper
    await registry.resume({ sessionId: helper, cwd: '/repo' })
    await registry.resume({ sessionId: owners, cwd: '/repo' })
    await registry.create({ kind: 'agy', cwd: '/repo', resumeSessionId: helper })
    await registry.create({ kind: 'agy', cwd: '/repo', resumeSessionId: owners })
    await registry.create({ kind: 'agy', cwd: '/repo', quietTurnEnds: true })
    await registry.create({ kind: 'agy', cwd: '/repo', worktree: 'nightly', scheduled: true })
    expect(resume.mock.calls.map(([r]) => r.quietTurnEnds)).toEqual([true, false])
    expect(create.mock.calls.map(([o]) => o.quietTurnEnds)).toEqual([true, false, true, true])
  })

  it.each(SESSION_BACKENDS)(
    'a %s session that is being opened again shows that opening as under way until it ends, well or not; a second request meanwhile reaches the agent as the owner chose it, gets its own result and leaves the one under way alone',
    async (backend) => {
      const registry = new SessionBackends(lifecycle())
      const openings: PromiseWithResolvers<SessionResumeResult>[] = []
      const resume = vi.fn((_: SessionResumeRequest) => {
        openings.push(Promise.withResolvers())
        return openings.at(-1)!.promise
      })
      registry.register({ ...stubBackend(backend), resume })
      const sessionId = sessionKey({
        backendId: backend,
        sourceId: 'local',
        nativeSessionId: 'one'
      })
      const chosen = { sessionId, cwd: '/repo/main', mode: 'main' as const }
      const tab = (id: string) => ({ ok: true as const, id, cwd: '/repo' })

      for (const ending of ['opened', 'failed']) {
        openings.length = 0
        expect(registry.resumeUnderWay(sessionId)).toBeUndefined()
        const first = registry.resume({ sessionId, cwd: '/repo', mode: 'direct' })
        const underWay = registry.resumeUnderWay(sessionId)
        const second = registry.resume(chosen)
        expect(openings).toHaveLength(2)
        expect(resume.mock.lastCall![0]).toMatchObject(chosen)

        openings[1].resolve(tab('second-tab'))
        await expect(second).resolves.toEqual(tab('second-tab'))
        expect(registry.resumeUnderWay(sessionId)).toBe(underWay)

        if (ending === 'opened') openings[0].resolve(tab('first-tab'))
        else openings[0].reject(new Error('no account'))
        const [ofFirst, followed] = await Promise.allSettled([first, underWay])
        expect(ofFirst).toMatchObject(
          ending === 'opened' ? { value: tab('first-tab') } : { reason: new Error('no account') }
        )
        expect(followed).toEqual(ofFirst)
      }
      expect(registry.resumeUnderWay(sessionId)).toBeUndefined()
    }
  )

  it('a session left open by the last Koloft and not back yet is opened once, though it is clicked while it comes back by itself, both answered with the same tab; a try that fails leaves it to the next one', async () => {
    const registry = new SessionBackends(lifecycle())
    const notBackYet = new Set<string>(['left'])
    registry.agentLeftRunningUnder = (id) => (notBackYet.has(id) ? 'pty-last-run' : undefined)
    registry.isBackIn = (id) => void notBackYet.delete(id)
    const tries: SessionResumeResult[] = [
      { ok: false, code: 'backend', message: 'devbox cannot be reached.' },
      { ok: true, id: 'pty-back', cwd: '/repo' }
    ]
    const resume = vi.fn(async (_: SessionResumeRequest) => tries[resume.mock.calls.length - 1])
    registry.register({ ...stubBackend('claude'), resume })
    const opened = () => registry.resume({ sessionId: 'left', cwd: 'ssh://devbox/repo' })
    expect(await opened()).toEqual(tries[0])
    expect(await Promise.all([opened(), opened()])).toEqual([tries[1], tries[1]])
    expect(resume.mock.calls.map(([r]) => r.agentStartedUnder)).toEqual([
      'pty-last-run',
      'pty-last-run'
    ])
    expect(notBackYet.size).toBe(0)
  })

  it('while the owner has turned off sessions asking what’s next, a session of any agent the owner starts or resumes is not told to end its turns asking, and once it is back on the next one is', async () => {
    const registry = new SessionBackends(lifecycle())
    const started = { ok: true as const, id: 'tab', cwd: '/repo' }
    const create = vi.fn(async (_: CreateTabOptions) => started)
    const resume = vi.fn(async (_: SessionResumeRequest) => started)
    for (const backend of SESSION_BACKENDS)
      registry.register({ ...stubBackend(backend), create, resume })
    let ownerWants = false
    registry.ownerWantsWhatIsNextAsked = () => ownerWants
    const startsAndResumesEach = async (): Promise<void> => {
      for (const backend of SESSION_BACKENDS) {
        const owners = sessionKey({ backendId: backend, sourceId: 'local', nativeSessionId: 'o' })
        await registry.create({ kind: backend, cwd: '/repo' })
        await registry.create({ kind: backend, cwd: '/repo', resumeSessionId: owners })
        await registry.resume({ sessionId: owners, cwd: '/repo' })
      }
    }
    const told = (quiet: boolean) => ({
      create: Array(2 * SESSION_BACKENDS.length).fill(quiet),
      resume: Array(SESSION_BACKENDS.length).fill(quiet)
    })
    const quietTurnEndsHandedOver = () => ({
      create: create.mock.calls.map(([o]) => o.quietTurnEnds),
      resume: resume.mock.calls.map(([r]) => r.quietTurnEnds)
    })
    await startsAndResumesEach()
    expect(quietTurnEndsHandedOver()).toEqual(told(true))

    create.mockClear()
    resume.mockClear()
    ownerWants = true
    await startsAndResumesEach()
    expect(quietTurnEndsHandedOver()).toEqual(told(false))
  })

  it('asks whether a panel is open only of the agent that lists a session in that tab, with the screen it was handed, and cannot say for a tab whose session is not listed yet', async () => {
    const registry = new SessionBackends(lifecycle())
    const asked: string[] = []
    const listing = (id: BackendId, tabId: string, alsoHolds?: string): SessionBackend => ({
      ...stubBackend(id, undefined, [
        { tabId, sessionId: `${id}-session`, cwd: '/repo' } as BackendSessionInfo
      ]),
      hasTab: (tab) => tab === tabId || tab === alsoHolds,
      showsAPanel: async (tab, screen) => {
        asked.push(`${id} ${tab} ${screen?.join('|') ?? 'no screen'}`)
        return true
      }
    })
    registry.register(listing('claude', 'tab-c'))
    registry.register(listing('codex', 'tab-x', 'tab-starting'))
    expect(await registry.showsAPanel('tab-x', ['a screen'])).toBe(true)
    expect(await registry.showsAPanel('tab-c')).toBe(true)
    expect(await registry.showsAPanel('tab-starting')).toBeUndefined()
    expect(asked).toEqual(['codex tab-x a screen', 'claude tab-c no screen'])
  })

  it('holds a tab back from the next command only while the agent running it has a message from Koloft that has not started, and never a tab no agent runs', () => {
    const registry = new SessionBackends(lifecycle())
    const running = (id: BackendId, tabId: string, drained: boolean): SessionBackend => ({
      ...stubBackend(id),
      hasTab: (tab) => tab === tabId,
      queueDrained: (tab) => tab !== tabId || drained
    })
    registry.register(running('claude', 'tab-c', true))
    registry.register(running('codex', 'tab-x', false))
    expect(registry.queueDrained('tab-x')).toBe(false)
    expect(registry.queueDrained('tab-c')).toBe(true)
    expect(registry.queueDrained('a-shell-tab')).toBe(true)
  })
})

describe('session lifecycle tap (one place turns a bind or an exit into attention)', () => {
  it('raises no exited mark for a tab that ended cleanly less than 30 s ago, and raises it again once 30 s passed or a new session bound there', () => {
    vi.useFakeTimers()
    try {
      const sink = lifecycle()
      const registry = new SessionBackends(sink)
      registry.observe('tab', { type: 'exited', clean: true })
      expect(sink.clearAttention).toHaveBeenCalledWith('tab')
      registry.observe('tab', { type: 'exited', clean: false, title: 'late sweep' })
      expect(sink.exited).not.toHaveBeenCalled()

      registry.observe('tab', { type: 'bound', key: 'next' })
      registry.observe('tab', {
        type: 'exited',
        clean: false,
        title: 'after bind',
        sessionId: 'next-sid'
      })
      expect(sink.exited).toHaveBeenLastCalledWith('tab', {
        title: 'after bind',
        sessionId: 'next-sid'
      })

      registry.observe('other', { type: 'exited', clean: true })
      vi.advanceTimersByTime(30_001)
      registry.observe('other', { type: 'exited', clean: false, title: 'much later' })
      expect(sink.exited).toHaveBeenLastCalledWith('other', { title: 'much later' })
    } finally {
      vi.useRealTimers()
    }
  })

  // CC§14
  it('a dialog recorded in the status log of a session on another machine reaches the lifecycle', () => {
    const sink = lifecycle()
    const registry = new SessionBackends(sink)
    const ask = { tool_name: 'Bash', tool_input: { command: 'make' } }
    registry.observe('tab', sessionEventFromHook('ask', undefined, undefined, ask)!)
    expect(sink.asked).toHaveBeenCalledWith('tab', expect.any(String))
    expect(sessionEventFromHook('ask', undefined, undefined, undefined)).toBeNull()
  })

  it('every question gets an id of its own: two asked one after the other in one tab differ, the same words included, and so do the questions of two tabs', () => {
    const sink = lifecycle()
    const registry = new SessionBackends(sink)
    const ask = { tool_name: 'Bash', tool_input: { command: 'make' } }
    for (const tab of ['tab', 'tab', 'other', 'tab'])
      registry.observe(tab, { type: 'asked', ask: { ...ask } })
    const ids = sink.asked.mock.calls.map((call): unknown => call[1])
    expect(ids).toHaveLength(4)
    expect(new Set(ids).size).toBe(4)
    expect(ids.every((id) => typeof id === 'string' && id.length > 0)).toBe(true)
  })

  it('a thing an agent says its session did is passed on as work it did; the line it takes back, with nothing done, is not', () => {
    const sink = lifecycle()
    const registry = new SessionBackends(sink)
    registry.observe('tab', { type: 'did', what: undefined })
    expect(sink.didSomething).not.toHaveBeenCalled()
    registry.observe('tab', { type: 'did', what: 'Ran npm test' })
    expect(sink.didSomething.mock.calls).toEqual([['tab']])
  })

  it('a turn that starts waiting on a busy model tells the owner once a turn; the wait ending, or a second wait in that turn, tells nobody', () => {
    const registry = new SessionBackends(lifecycle())
    const told: string[] = []
    registry.modelBusy = (tabId) => told.push(tabId)
    registry.observe('tab', { type: 'model-busy', busy: true, tell: true })
    registry.observe('tab', { type: 'model-busy', busy: false, tell: false })
    registry.observe('tab', { type: 'model-busy', busy: true, tell: false })
    expect(told).toEqual(['tab'])
  })
})

describe('coversTerminalWhileResuming (which resuming tabs get the "Resuming" cover over their terminal)', () => {
  // CODEX§9 AGY§5
  it('covers a Claude Code or Antigravity tab, and never a Codex one, whose question before it binds the cover would hide, nor a plain terminal', () => {
    const kinds = [...SESSION_BACKENDS, 'shell'] as const
    expect(kinds.filter(coversTerminalWhileResuming)).toEqual(['claude', 'agy'])
  })
})

describe('koloft help on how sessions talk to each other', () => {
  // CC§13
  it('gets its line on an agent’s own message tool, and koloft session send and session new their replies about it, from exactly the agents whose sessions Koloft leaves to that tool, so the line and the names beside it cannot part', () => {
    const addsTheLine = SESSION_BACKENDS.filter((b) =>
      Object.hasOwn(agentManifest(b).slotAdditions, 'koloft-help-own-message-tool')
    )
    const addsTheExcept = SESSION_BACKENDS.filter((b) =>
      Object.hasOwn(agentManifest(b).slotAdditions, 'koloft-help-send-but-own-message-tool')
    )
    const fillsTheRefusal = SESSION_BACKENDS.filter(
      (b) => agentManifest(b).slotFills['session-send-left-to-its-own-tool'] !== ''
    )
    const fillsTheStartedReply = SESSION_BACKENDS.filter(
      (b) => agentManifest(b).slotFills['session-started-reached-by-its-own-tool'] !== ''
    )
    const leftToItsOwnTool = SESSION_BACKENDS.filter(talksWithItsOwnTool)
    expect(addsTheLine).toEqual(leftToItsOwnTool)
    expect(addsTheExcept).toEqual(leftToItsOwnTool)
    expect(fillsTheRefusal).toEqual(leftToItsOwnTool)
    expect(fillsTheStartedReply).toEqual(leftToItsOwnTool)
  })

  // CC§13 CODEX§17 AGY§15 AGY§16
  it('says a passed-on message shows as from another session for exactly the agents whose sessions talk with their own tool, the channel Koloft passes a message through too', () => {
    expect(
      SESSION_BACKENDS.filter(
        (b) => agentManifest(b).flags.passedOnMessageShowsAsFromAnotherSession
      )
    ).toEqual(SESSION_BACKENDS.filter(talksWithItsOwnTool))
  })
})

describe('mightNotTakeAMessageWhileItsTurnRuns (the flag that picks the names the help says only get a message once their turn has ended)', () => {
  it('is yes for exactly the agents whose own session backend says it might not take a message while the turn runs, so the help and what the sender is told cannot part', async () => {
    const NO_RESUME_IS_PLANNED_HERE = {} as ResumeProbes
    const sessionsOf = <T>(id: BackendId): T =>
      ({ id, worktrees: { records: KEEPS_NO_WORKTREE_RECORDS } }) as T
    const backends: Record<BackendId, SessionBackend> = {
      claude: new ClaudeBackend({} as ClaudeBackendDeps),
      codex: codexBackend(
        sessionsOf<CodexSessions>('codex'),
        NO_RESUME_IS_PLANNED_HERE,
        () => NO_RESUME_IS_PLANNED_HERE,
        async () => {},
        async () => undefined,
        () => false
      ),
      agy: agyBackend(
        sessionsOf<AgySessions>('agy'),
        NO_RESUME_IS_PLANNED_HERE,
        () => NO_RESUME_IS_PLANNED_HERE,
        () => false
      )
    }
    const theTurnRuns = async () => false
    const saysItMightNot: BackendId[] = []
    for (const b of SESSION_BACKENDS)
      if (await backends[b].mightNotTakeAMessageNow('tab', theTurnRuns)) saysItMightNot.push(b)
    expect(saysItMightNot).toEqual(
      SESSION_BACKENDS.filter((b) => agentManifest(b).flags.mightNotTakeAMessageWhileItsTurnRuns)
    )
    expect(saysItMightNot).toEqual(['agy'])
  })
})

describe('shownAsInstalled (which tools a dialog offers while the installed-tools check is out)', () => {
  it('counts only Claude Code before the first answer, then goes by the answer', () => {
    expect(shownAsInstalled(null, 'claude')).toBe(true)
    expect(shownAsInstalled(null, 'codex')).toBe(false)
    const onlyCodex = [
      { id: 'claude' as const, available: false },
      { id: 'codex' as const, available: true }
    ]
    expect(shownAsInstalled(onlyCodex, 'claude')).toBe(false)
    expect(shownAsInstalled(onlyCodex, 'codex')).toBe(true)
  })
})

const methods = (defaultBackend: BackendId, codex = true) => ({
  defaultBackend,
  enabled: { claude: true, codex, agy: true }
})

describe('effectiveBackend (what every direct entrance starts on a Mac that may have only one of the two CLIs)', () => {
  const have = (...ids: BackendId[]): ReadonlySet<BackendId> => new Set(ids)

  it('takes the saved default whenever it can run', () => {
    expect(effectiveBackend(methods('claude'), have('claude', 'codex'))).toBe('claude')
    expect(effectiveBackend(methods('codex'), have('claude', 'codex'))).toBe('codex')
  })

  it('starts the only method there is when the default is not installed', () => {
    expect(effectiveBackend(methods('claude'), have('codex'))).toBe('codex')
    expect(effectiveBackend(methods('codex'), have('claude'))).toBe('claude')
  })

  it('starts the first method that can run when the default cannot and several can', () => {
    expect(effectiveBackend(methods('claude'), have('codex', 'agy'))).toBe('codex')
    expect(effectiveBackend(methods('agy'), have('claude', 'codex'))).toBe('claude')
  })

  it('ignores an installed method the user switched off', () => {
    expect(effectiveBackend(methods('claude', false), have('codex'))).toBe('claude')
  })

  it('keeps the default when nothing is installed — main refuses it and says why', () => {
    expect(effectiveBackend(methods('codex'), have())).toBe('codex')
  })
})

describe('launchMenus (the agents a New session menu offers, by where the workspace is)', () => {
  const only =
    (...ids: BackendId[]) =>
    (b: BackendId): boolean =>
      ids.includes(b)
  const every = (): boolean => true

  it('with only Codex on this Mac and an account of every agent, a local workspace starts Codex and still lists Claude Code and Antigravity as not installed, while a remote one offers Claude Code first, then Codex and Antigravity', () => {
    const menus = launchMenus(methods('claude'), only('codex'), every)
    expect(menus.local).toEqual({
      listed: ['claude', 'codex', 'agy'],
      named: ['codex', 'claude', 'agy'],
      sole: 'codex',
      unavailable: ['claude', 'agy']
    })
    expect(menus.ssh).toEqual({
      listed: ['claude', 'codex', 'agy'],
      named: ['claude', 'codex', 'agy'],
      sole: 'claude',
      unavailable: []
    })
  })

  it('with the default agent turned off, the menu names each agent it lists, the one that can start first', () => {
    expect(launchMenus(methods('codex', false), only('agy'), every).local).toEqual({
      listed: ['claude', 'agy'],
      named: ['agy', 'claude'],
      sole: 'agy',
      unavailable: ['claude']
    })
  })

  it('an agent whose program is not on this Mac and that has no account is not listed, locally or for a remote Codex', () => {
    expect(launchMenus(methods('claude'), only('claude'), only()).local.listed).toEqual(['claude'])
    expect(launchMenus(methods('claude'), only('codex', 'agy'), only()).ssh.listed).toEqual([
      'codex',
      'agy'
    ])
  })

  it('a remote workspace lists Codex with an account but not on this Mac as not installed, as its tab runs codex on this Mac, and offers Claude Code and Antigravity when they have an account', () => {
    expect(launchMenus(methods('agy'), only(), every).ssh).toEqual({
      listed: ['claude', 'codex', 'agy'],
      named: ['agy', 'claude', 'codex'],
      sole: 'agy',
      unavailable: ['codex']
    })
  })

  it('with none of their programs on this Mac, a remote workspace offers only the agents that have an account, and the default one when none has', () => {
    expect(launchMenus(methods('claude'), only(), only('claude')).ssh.listed).toEqual(['claude'])
    expect(launchMenus(methods('claude'), only(), only('agy')).ssh).toEqual({
      listed: ['agy'],
      named: null,
      sole: 'agy',
      unavailable: []
    })
    expect(launchMenus(methods('claude'), only(), only()).ssh).toEqual({
      listed: ['claude'],
      named: null,
      sole: 'claude',
      unavailable: []
    })
  })
})

describe('whether work a session started still runs after its turn ended', () => {
  it('is asked of the backend that owns the tab, and a tab no backend owns has none', async () => {
    const registry = new SessionBackends(lifecycle())
    registry.register({
      ...stubBackend('claude'),
      hasTab: (tabId) => tabId === 'busy',
      workStillRunning: async () => true
    })
    registry.register({ ...stubBackend('codex'), hasTab: (tabId) => tabId === 'done' })
    expect(await registry.workStillRunning('busy')).toBe(true)
    expect(await registry.workStillRunning('done')).toBe(false)
    expect(await registry.workStillRunning('nobodys')).toBe(false)
  })
})

describe("the owner's words an agent's hooks quote", () => {
  it('are asked of that agent alone, and an agent whose sessions could not load quotes none instead of failing the message', () => {
    const registry = new SessionBackends(lifecycle())
    registry.register({
      ...stubBackend(SESSION_BACKENDS[0]),
      ownerWordsItQuotes: (tabId) => ({ words: `said in ${tabId}` })
    })
    expect(registry.ownerWordsItQuotes(SESSION_BACKENDS[0], 't1')).toEqual({ words: 'said in t1' })
    expect(registry.ownerWordsItQuotes(SESSION_BACKENDS[1], 't1')).toBeNull()
  })
})

describe('ending a session on its machine with no tab', () => {
  it("answers what the session's own agent answers about whether it told the owner why, and an agent whose sessions could not load told nobody", async () => {
    const registry = new SessionBackends(lifecycle())
    const ends: [string, string][] = []
    registry.register({
      ...stubBackend(SESSION_BACKENDS[0]),
      endOnTheMachine: async (host, key) => {
        ends.push([host, key])
        return true
      }
    })
    const keyOf = (backendId: BackendId): string =>
      sessionKey({ backendId, sourceId: 'local', nativeSessionId: 'running-there' })

    await expect(registry.endOnTheMachine('devbox', keyOf(SESSION_BACKENDS[0]))).resolves.toBe(true)
    expect(ends).toEqual([['devbox', keyOf(SESSION_BACKENDS[0])]])
    await expect(registry.endOnTheMachine('devbox', keyOf(SESSION_BACKENDS[1]))).resolves.toBe(
      false
    )
  })
})

describe('an agent whose sessions could not load at startup', () => {
  it('says for its sessions that the agent is not loaded, never that the session is not found; finds no live tab and no transcript, reads a folder as trusted, and refuses a new session with a rejected promise that names the agent and points at Settings ▸ Sessions', async () => {
    const registry = new SessionBackends(lifecycle())
    registry.register(stubBackend(SESSION_BACKENDS[0]))
    const unloaded = SESSION_BACKENDS[1]
    const why = `${BACKEND_LABEL[unloaded]} session data could not be loaded; see Settings ▸ Sessions.`
    const key = sessionKey({ backendId: unloaded, sourceId: 'local', nativeSessionId: 'old' })
    await expect(registry.resumePlan(key)).resolves.toEqual({
      action: 'unavailable',
      reason: 'agent-not-loaded'
    })
    expect(registry.aliveTabFor(key)).toBeUndefined()
    expect(registry.noAccountToResume(key)).toBeNull()
    expect(registry.transcriptExists(key)).toBe(false)
    expect(registry.noUsableAccount(unloaded)).toBe(why)
    let started: Promise<unknown> | undefined
    expect(() => {
      started = registry.create({ kind: unloaded, cwd: '/repo' })
    }).not.toThrow()
    await expect(started).rejects.toThrow(why)
    expect(registry.trustsFolder(unloaded, '/repo')).toBe(true)
  })
})

describe('the rows every agent gives for a workspace', () => {
  const rowsOf = (id: BackendId): Pick<SessionBackend, 'rowsPass' | 'members' | 'usedFolders'> =>
    rowsKeptInMemory({
      rows: () => [
        {
          id: `${id}-row`,
          title: id,
          cwd: '/repo',
          worktree: 'main',
          running: true,
          invalidCwd: false,
          mtime: 1
        }
      ],
      members: () => new Set([`${id}-row`]),
      localHistoryFolders: async () => [
        { path: `/used-by-${id}`, sessions: 1, mtime: 1, agents: {} }
      ]
    })

  it('are asked for in the order of the list of agents, whatever order the agents were registered in, each marked with its agent; an agent that is not there is left out', async () => {
    const registry = new SessionBackends(lifecycle())
    const inRegistrationOrder: BackendId[] = [...SESSION_BACKENDS].reverse()
    for (const id of inRegistrationOrder) registry.register({ ...stubBackend(id), ...rowsOf(id) })
    const now = () => ({
      bindings: new Map<string, string>(),
      running: new Set<string>(),
      hidden: () => false
    })
    const place = { path: '/repo', realPath: '/repo', worktreeDirs: async () => [] }
    const asked = await registry.rows
      .rowsPass({ everywhere: true, bindings: new Map() })
      .in(place, now)
    expect(asked.map((answer) => answer.kept.map((r) => r.backendId))).toEqual(
      SESSION_BACKENDS.map((id) => [id])
    )
    expect((await registry.rows.usedFolders()).map((f) => f.path)).toEqual(
      SESSION_BACKENDS.map((id) => `/used-by-${id}`)
    )

    const withoutTheFirst = new SessionBackends(lifecycle())
    for (const id of SESSION_BACKENDS.slice(1))
      withoutTheFirst.register({ ...stubBackend(id), ...rowsOf(id) })
    expect([...withoutTheFirst.rows.members()]).toEqual(
      SESSION_BACKENDS.slice(1).map((id) => `${id}-row`)
    )
  })
})

describe('turn-ended lastReply forwarding', () => {
  it('passes lastReply from SessionEvent.turn-ended straight into SessionLifecycle.turnEnded without altering turn.reply', () => {
    const lc = lifecycle()
    const registry = new SessionBackends(lc)
    const turn = { said: [], reply: 'Step 1.\n\nDone.', at: 1 }
    registry.observe('tab-1', { type: 'turn-ended', turn, lastReply: 'Done.' })
    expect(lc.turnEnded).toHaveBeenCalledWith('tab-1', turn, false, 'Done.')
  })
})
