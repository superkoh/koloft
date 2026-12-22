import { expect, afterAll, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import { EventEmitter } from 'events'
import fs from 'fs'
import path from 'path'
import { app } from 'electron'
import type { BackgroundItem, LayoutV6, WorkspaceRows } from '@shared/types'
import type { AgySessions } from '../../../src/agents/agy/main/agySessions'
import {
  ClaudeSessionStore,
  liveSessionsOf,
  type LiveSession
} from '../../../src/agents/claude/main/claudeSessionStore'
import { SessionTracker } from '../../../src/agents/claude/main/sessionTracker'
import type { CodexSessions } from '../../../src/agents/codex/main/codexSessions'
import { rowsKeptInMemory } from '../../../src/agents/kit/main/rowsKeptInMemory'
import { agySessionKey } from '../../../src/agents/agy/main/agySessionKey'
import { codexSessionKey } from '../../../src/agents/codex/main/codexSessionKey'
import { rowsOfEveryAgent } from '../../../src/core/agent/sessionRows'
import { SessionRuntime } from '../../../src/core/agent/sessionRuntime'
import { wireRunState } from '../../../src/plugins/sessions/main/runState'
import { sessionsChangedIn } from '../../../src/plugins/sessions/main/sessionsChanged'
import { WorkspaceManager } from '../../../src/plugins/sessions/main/workspaces'
import { agySessionsIn, codexSessionsIn, makeWorld, type World } from './agentTabs'
import { codexWires } from './codexWires'

export const CLAUDE_TAB = 'pty-claude'
export const CLAUDE_SESSION = '3c4ac765-c402-4d6d-88ac-dca81e2a35f1'
export const FIRST_SESSION = '11111111-1111-4111-8111-111111111111'
export const SECOND_SESSION = '22222222-2222-4222-8222-222222222222'
export const SAVED_SESSION = '33333333-3333-4333-8333-333333333333'

export const A_THROTTLED_SIGNAL_AND_THE_RESCAN_IT_ASKS_FOR_ARE_OVER_AFTER_MS = 1000
export const QUIET_IS_LOOKED_FOR_EVERY_MS = 50
export const CHANGES_WHILE_A_TAB_STARTS = 3
export const A_SEND_IS_OVER_AFTER_MS = 100

export const STILL_RUNNING: BackgroundItem[] = [
  { id: 'bg-1', kind: 'command', label: 'npm run dev', state: 'working' }
]

export type Stored = 'codex' | 'agy'
export type Agent = 'claude' | Stored
export type StoredSessions = CodexSessions | AgySessions

export const EVERY_AGENT = [
  ['Claude Code', 'claude'],
  ['Codex', 'codex'],
  ['Antigravity', 'agy']
] as const

export const STORED = [
  ['Codex', 'codex', 'agy'],
  ['Antigravity', 'agy', 'codex']
] as const

export const keyOf = { codex: codexSessionKey, agy: agySessionKey }

export let world: World
export let stops: (() => Promise<void> | void)[]

export function terminals(prefix: string) {
  const envOf = new Map<string, NodeJS.ProcessEnv>()
  let made = 0
  const pty = Object.assign(new EventEmitter(), {
    nextId: () => `${prefix}-${++made}`,
    create: (args: {
      id?: string
      processEnv?: NodeJS.ProcessEnv
      envSetForThisTab?: Record<string, string>
    }) => {
      const id = args.id ?? `${prefix}-${++made}`
      envOf.set(id, { ...args.processEnv, ...args.envSetForThisTab })
      return { id, startedAt: Date.now() }
    },
    get: () => undefined,
    oncePidIsKnown: (_tabId: string, then: (pid: number) => void) => then(process.pid),
    write: () => {},
    type: async () => true,
    wakeReady: () => {},
    kill: () => {},
    clearResumeIntent: () => {}
  })
  return { pty, envOf }
}

export type Seen = Partial<
  Record<'books' | 'list' | 'manager' | 'answerable' | 'rows' | 'rescan', number>
>

export async function theSessionsOfTheApp() {
  const butlers = path.join(world.home, 'butler')
  const notPinned = path.join(world.home, 'not-pinned')
  for (const dir of [butlers, notPinned]) fs.mkdirSync(dir)
  const rootOf = (dir: string): string =>
    [butlers, notPinned].find((root) => dir === root || dir.startsWith(root + path.sep)) ??
    world.repo

  const seen: (keyof Seen)[] = []
  let lastSeenAt = Date.now()
  const said = (what: keyof Seen): void => {
    seen.push(what)
    lastSeenAt = Date.now()
  }
  const quiet = async (): Promise<void> => {
    lastSeenAt = Date.now()
    while (
      Date.now() - lastSeenAt <
      A_THROTTLED_SIGNAL_AND_THE_RESCAN_IT_ASKS_FOR_ARE_OVER_AFTER_MS
    )
      await new Promise((resolve) => setTimeout(resolve, QUIET_IS_LOOKED_FOR_EVERY_MS))
  }
  const during = async (act: () => Promise<unknown> | unknown): Promise<Seen> => {
    await quiet()
    seen.length = 0
    await act()
    await quiet()
    const counts: Seen = {}
    for (const what of seen) counts[what] = (counts[what] ?? 0) + 1
    return counts
  }

  const runtime = new SessionRuntime()
  const tracker = new SessionTracker(runtime)
  let manager: WorkspaceManager | undefined
  const stored: StoredSessions[] = []

  const sessionsChanged = sessionsChangedIn({
    noteSessions: () => {
      said('books')
      return []
    },
    sendSessions: () => said('list'),
    workspaces: () =>
      manager
        ? {
            sessionsChanged: () => {
              said('manager')
              manager!.sessionsChanged()
            }
          }
        : null,
    syncAnswerable: () => said('answerable')
  })
  wireRunState(runtime, { workStillRunning: async () => false })
  tracker.on('update', sessionsChanged)
  const wiredAsTheEntryFileWiresThem = {
    runtime,
    changed: sessionsChanged,
    pinnedWorkspaces: () => manager?.listedPathList() ?? [],
    rereadRows: () => manager?.refresh()
  }

  const codexTerminals = terminals('pty-codex')
  const codex = codexSessionsIn(world, codexTerminals.pty, {
    ranOnTheMachine: [],
    run: () => ({ code: 1, stdout: '', stderr: '' }),
    events: (tabId, event) => codex.observe(tabId, event),
    rootOf,
    ...wiredAsTheEntryFileWiresThem
  })
  const agyTerminals = terminals('pty-agy')
  const agy = agySessionsIn(world, agyTerminals.pty, {
    machine: { run: async () => ({ code: 1, stdout: Buffer.from(''), stderr: '' }) },
    rootOf,
    ...wiredAsTheEntryFileWiresThem
  })
  stored.push(codex, agy)
  stops.push(
    () => codex.stopAll(),
    () => agy.stopAll()
  )

  const bindCodex = (session: string, cwd: string): void => {
    const frameIn = codexWires[codexWires.length - 1].onFrame
    frameIn('client', { id: 1, method: 'thread/start', params: { threadId: session } })
    frameIn('server', {
      id: 1,
      result: {
        thread: { id: session, cwd, name: 'A session', createdAt: 1, status: { type: 'idle' } }
      }
    })
  }
  const bindAgy = (tabId: string, session: string): void => {
    const settings = JSON.parse(
      fs.readFileSync(
        path.join(world.home, 'agy-homes', 'work', 'antigravity-cli', 'settings.json'),
        'utf8'
      )
    )
    execFileSync('/bin/sh', ['-c', settings.title.command], {
      input: JSON.stringify({
        agent_state: 'idle',
        conversation_id: session,
        model: { id: 'gemini-3.1-pro-low' },
        context_window: { used_percentage: 12 }
      }),
      env: agyTerminals.envOf.get(tabId),
      encoding: 'utf8'
    })
    agyTerminals.pty.emit('data', {
      id: tabId,
      data: '\x1b]7501;state=idle:app=antigravity\x1b\\'
    })
  }
  const sessionsOf = { codex, agy } as const
  const binds = (agent: Stored, tabId: string, session: string, cwd: string): void => {
    if (agent === 'codex') bindCodex(session, cwd)
    else bindAgy(tabId, session)
  }
  const aBoundTab = async (agent: Stored, session: string, cwd: string): Promise<string> => {
    const { id } = await sessionsOf[agent].launch({ kind: agent, cwd })
    binds(agent, id, session, cwd)
    expect(sessionsOf[agent].sessionIdOf(id)).toBe(keyOf[agent](session))
    return id
  }
  const tabOf = {
    claude: CLAUDE_TAB,
    codex: await aBoundTab('codex', FIRST_SESSION, world.repo),
    agy: await aBoundTab('agy', FIRST_SESSION, world.repo)
  }
  for (const s of stored) await s.refreshHistory()

  tracker.track(CLAUDE_TAB, world.repo)
  tracker.bindSession(
    CLAUDE_TAB,
    path.join(world.home, 'transcripts', `${CLAUDE_SESSION}.jsonl`),
    CLAUDE_SESSION,
    world.repo
  )
  stops.push(() => tracker.untrack(CLAUDE_TAB))

  let layout: LayoutV6 = {
    version: 6,
    workspaces: [{ path: world.repo }],
    workbench: { defaultOpen: false },
    members: [],
    panels: {}
  }
  let claudeSessionMovedTo: string | undefined
  let rowsShown: WorkspaceRows[] = []
  const runningBindings = (): Map<string, string> => {
    const bound = new Map<string, string>()
    for (const s of tracker.list()) if (s.alive && s.sessionId) bound.set(s.sessionId, s.tabId)
    for (const s of stored) for (const [key, tabId] of s.runningBindings()) bound.set(key, tabId)
    return bound
  }
  const claudeStore: ClaudeSessionStore = new ClaudeSessionStore({
    projectsRoot: path.join(world.home, '.claude', 'projects'),
    remoteProjectsRoot: (host) => path.join(world.home, 'mirror', host),
    pinnedPaths: () => manager!.pinnedPathList(),
    listedPaths: () => manager!.listedPathList(),
    remoteTargets: () => manager!.remoteTargets(),
    kept: { list: () => [], add: () => {}, remove: () => {}, keepOnly: () => {} },
    rereadRows: () => manager!.refresh(),
    rereadGrownRows: () => manager!.rescanForGrowth(),
    runningBindings,
    liveSessions: (): Map<string, LiveSession> =>
      claudeSessionMovedTo
        ? new Map([[CLAUDE_SESSION, { treeRoot: claudeSessionMovedTo }]])
        : liveSessionsOf(tracker)
  })
  manager = new WorkspaceManager({
    agents: rowsOfEveryAgent(() => [
      { id: 'claude', rows: claudeStore },
      { id: 'codex', rows: rowsKeptInMemory(codex) },
      { id: 'agy', rows: rowsKeptInMemory(agy) }
    ]),
    loadLayout: () => layout,
    saveLayout: (next) => {
      layout = next
    },
    projectInfo: (dir) => ({ root: rootOf(dir), treeRoot: dir }),
    runningBindings,
    killTab: () => {},
    pushRows: (rows) => {
      rowsShown = rows
      said('rows')
    },
    onRescanned: () => said('rescan'),
    claimedFolder: { path: butlers, by: 'butler', shownAs: 'Butler' }
  })
  claudeStore.start()
  manager.start()
  const started = manager
  stops.push(
    () => started.dispose(),
    () => claudeStore.dispose()
  )
  await manager.firstScan
  for (const agent of ['codex', 'agy'] as const)
    sessionsOf[agent].observe(tabOf[agent], { type: 'did', what: 'Its first change' })
  await quiet()

  const rowOf = (workspace: string, id: string) =>
    rowsShown.find((e) => e.workspace.path === workspace)?.rows.find((row) => row.id === id)

  return {
    runtime,
    tracker,
    manager: started,
    codex,
    agy,
    sessionsOf,
    tabOf,
    butlers,
    notPinned,
    during,
    quiet,
    stepsInOrder: (): (keyof Seen)[] => [...seen],
    aRescanAskedForByAnythingElse: () => during(() => started.refresh()),
    rowOf,
    aBoundTab,
    binds,
    statusOf: (agent: Agent): string | undefined => runtime.statusOf(tabOf[agent]),
    startsATurn: (agent: Agent): void => {
      if (agent === 'claude') tracker.setStatus(CLAUDE_TAB, 'working')
      else sessionsOf[agent].observe(tabOf[agent], { type: 'prompt' })
    },
    hasBackgroundWorkRunning: (agent: Agent): void => {
      if (agent === 'claude') runtime.setBackground(CLAUDE_TAB, STILL_RUNNING)
      else
        sessionsOf[agent].observe(tabOf[agent], {
          type: 'background-changed',
          items: STILL_RUNNING
        })
    },
    endsItsTurn: (agent: Agent): void => {
      if (agent === 'claude') tracker.setStatus(CLAUDE_TAB, 'waiting')
      else sessionsOf[agent].observe(tabOf[agent], { type: 'stop' })
    },
    changesWithNoTurnEdge: (agent: Stored): void =>
      sessionsOf[agent].observe(tabOf[agent], { type: 'did', what: `Reading ${Date.now()}` }),
    claudeSessionMoves: (to: string): void => {
      claudeSessionMovedTo = to
    }
  }
}

export const SENT_ONCE_THROUGH_ALL_FOUR_STEPS: Seen = {
  books: 1,
  list: 1,
  manager: 1,
  answerable: 1
}

export function useSignalWorld(): void {
  afterAll(() => fs.rmSync(app.getPath('userData'), { recursive: true, force: true }))
  beforeEach(() => {
    world = makeWorld()
    stops = []
    codexWires.length = 0
  })
  afterEach(async () => {
    try {
      for (const stop of stops.reverse()) await stop()
    } finally {
      await world.gone()
    }
  })
}
