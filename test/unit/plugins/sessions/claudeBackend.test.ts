import { afterEach, beforeEach, describe, it, expect, onTestFinished, vi } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { app } from 'electron'
import { folderGoneAfterTheFile, tempFolderGoneAfterTheTest } from '../../helpers/tempFolder'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-backend-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import {
  ClaudeBackend,
  rebuildWorktree,
  type ClaudeBackendDeps
} from '../../../../src/agents/claude/main/backend'
import { OLD_CLAUDE_GOES_WITHIN_MS } from '../../../../src/agents/claude/main/claudeSessionRegistry'
import { GIT_CALL_TIMEOUT_MS, localHost } from '../../../../src/main/host/localHost'
import { GithubRepos } from '../../../../src/main/githubRepos'
import {
  gitOnPath,
  gitWhoseNextWorktreeAddIsStoppedMidCheckout,
  realGit,
  restorePath,
  seedRepo
} from '../../helpers/gitShim'
import {
  commitIncludeRules,
  filesIn,
  gitIn,
  HALF_MADE_SHAPES,
  leaveHalfMade
} from '../../helpers/halfMadeWorktree'
import type { SshHost } from '../../../../src/main/host/sshHost'
import { mirrorHookDir } from '../../../../src/main/remote/paths'
import { WantsSignIn } from '../../../../src/main/remote/ssh'
import { ConnectionIsFull } from '../../../../src/main/resumePlan'
import { CONNECTION_FULL_NOTICE } from '../../../../src/shared/types'
import { SHARED_CONNECTION_IS_FULL, WANTS_A_SIGN_IN } from '../../helpers/anotherMachine'
import { STATUS_LOG_SUFFIX, saidFile, seedOwnerWords } from '../../../../src/main/hookFiles'
import {
  FROM_SESSION_FIELD,
  SENT_TO_A_SESSION_EVENT,
  START_IN_STATUS_LOG,
  TO_SESSION_FIELD
} from '../../../../src/agents/claude/main/claudeHooks'
import { SessionBackends, type LeftTheMachine } from '../../../../src/core/agent/sessionBackends'
import { lifecycle } from '../../helpers/sessionBackendStub'
import { A_SESSION_LEAVES_THE_MACHINE_WITHIN_MS } from '../../../../src/core/agent/leavesTheMachine'
import { agentStartedUnder, markAttached } from '../../../../src/main/tabIds'
import { mirrorProjectsRoot } from '../../../../src/agents/claude/main/claudeMirror'
import { appendLive, human, said, text } from '../../helpers/sessionTracker'
import { SessionTracker } from '../../../../src/agents/claude/main/sessionTracker'
import { SessionRuntime } from '../../../../src/core/agent/sessionRuntime'
import { tmuxSessionName } from '../../../../src/main/remote/launch'
import type { SessionEvent } from '../../../../src/shared/sessionEvent'
import type { RemoteTab } from '../../../../src/main/host/host'
import { askWiring } from '../../../../src/main/askWiring'
import {
  claudeBackendIn,
  filesUnder,
  MACHINE,
  machineIn,
  makeWorld,
  ON_THE_MACHINE,
  recordingPty,
  recordingSsh,
  shellOnThisMacAsTheMachine,
  type World
} from '../../helpers/agentTabs'
import {
  SHELL_WROTE_EVENT,
  SHELL_WROTE_FIELD
} from '../../../../src/agents/kit/main/hookScriptParts'

folderGoneAfterTheFile(app.getPath('userData'))

function fakeTracker(): ClaudeBackendDeps['tracker'] {
  const tracked = new Map<string, { sessionId: string }>()
  return {
    track: (tabId: string) => void tracked.set(tabId, { sessionId: '' }),
    noteWhenItStopped: () => {},
    noteWhenItWasAsked: () => {},
    infoOf: (tabId: string) => tracked.get(tabId),
    bindSession: (tabId: string, _transcript: string, sessionId: string) => {
      const t = tracked.get(tabId)
      if (t) t.sessionId = sessionId
    },
    remoteOf: () => undefined,
    list: () => []
  } as unknown as ClaudeBackendDeps['tracker']
}

const NOTES_LONG_SETTLED_BEFORE_THE_WATCH_MS = 1500
const A_LOOK_AT_THE_SCREEN_IS_OVER_MS = 2500
const tabId = 'pty-x-1'
const sessionId = '3c4ac765-c402-4d6d-88ac-dca81e2a35f1'

function backendWithDirs(
  otherTabs: { tabId: string; sessionId: string; alive: boolean }[] = [],
  more: Partial<ClaudeBackendDeps> = {}
): {
  backend: ClaudeBackend
  events: unknown[]
  agentExits(): void
  writeHookStart(): void
  writeTurn(): void
  writePrompt(): void
  writeLine(report: object): void
  statusLogBytes(): number
  writeShimRegistration(): void
  watch(): void
} {
  const root = tempFolderGoneAfterTheTest('koloft-backend-dirs-')
  const shimRegDir = path.join(root, 'sessions')
  const hookRegDir = path.join(root, 'hook-sessions')
  fs.mkdirSync(shimRegDir)
  fs.mkdirSync(hookRegDir)
  const events: unknown[] = []
  const pty = { alive: true }
  const backend = new ClaudeBackend({
    pty: { get: () => pty, pidOf: () => 4242, clearResumeIntent: () => {} },
    tracker: { ...fakeTracker(), list: () => otherTabs },
    store: () => null,
    events: (id: string, event: unknown) => events.push([id, event]),
    screenLines: async () => [],
    ...more
  } as unknown as ClaudeBackendDeps)
  const statusLog = path.join(hookRegDir, `${tabId}.status.jsonl`)
  const logLine = (report: object): void =>
    fs.appendFileSync(statusLog, `${JSON.stringify({ tabId, sessionId, ...report })}\n`)
  return {
    backend,
    events,
    agentExits: () => {
      pty.alive = false
      backend.onPtyExit(tabId, true)
    },
    writeHookStart: () => {
      const note = { event: 'start', source: 'startup', cwd: root, [START_IN_STATUS_LOG]: true }
      fs.writeFileSync(
        path.join(hookRegDir, `${tabId}.json`),
        JSON.stringify({ tabId, sessionId, ...note })
      )
      logLine(note)
    },
    writeTurn: () => {
      logLine({ event: 'prompt' })
      logLine({ event: 'stop' })
    },
    writePrompt: () => logLine({ event: 'prompt' }),
    writeLine: logLine,
    statusLogBytes: () => fs.statSync(statusLog).size,
    writeShimRegistration: () =>
      fs.writeFileSync(
        path.join(shimRegDir, `${sessionId}.json`),
        JSON.stringify({ tabId, regId: sessionId, sessionId, cwd: root, pid: 4242 })
      ),
    watch: () => {
      backend.watchShimRegistrations(shimRegDir)
      backend.watchLocalHooks(hookRegDir)
    }
  }
}

const MACHINE_TABS = {
  'pty-a': { host: 'devbox', tmuxName: 'k-sa' },
  'pty-b': { host: 'devbox', tmuxName: 'k-sb' },
  'pty-c': { host: 'otherbox', tmuxName: 'k-sc' }
} as Record<string, { host: string; tmuxName: string }>

const NO_CLAUDE_LISTED_THERE = ''

function machineBackend(
  attachedToARunningClaude: string[] = [],
  hooksPulledFromNowOn: () => Promise<boolean> = async () => true
): {
  backend: ClaudeBackend
  boundTo: Map<string, string>
  binds: [string, string][]
  events: unknown[]
  trackerHeard: [string, string, unknown][]
  moved: [string, string, string][]
  letGo: string[]
  tmuxRenames: [string, string][]
  writeTranscript(sid: string, records: object[]): void
  appendLog(name: string, lines: unknown[]): void
  appendLogBeforeKoloftQuit(name: string, lines: unknown[]): void
  attachAnotherTab(tabId: string, tmuxName: string, sid: string): void
  closeTab(tabId: string): void
} {
  const userData = tempFolderGoneAfterTheTest('koloft-backend-machine-')
  const transcripts = tempFolderGoneAfterTheTest('koloft-backend-transcripts-')
  const tabs = { ...MACHINE_TABS }
  const boundTo = new Map(Object.keys(MACHINE_TABS).map((id) => [id, `sid-of-${id}`]))
  const binds: [string, string][] = []
  const events: unknown[] = []
  const trackerHeard: [string, string, unknown][] = []
  const moved: [string, string, string][] = []
  const letGo: string[] = []
  const tmuxRenames: [string, string][] = []
  const heard =
    (method: string) =>
    (id: string, what: unknown): void =>
      void trackerHeard.push([method, id, what])
  for (const id of attachedToARunningClaude) markAttached(id, true)
  const mirrorBeforeThisRun = new Map<string, number>()
  const backend = new ClaudeBackend({
    pty: {
      get: (id: string) => (tabs[id] ? { alive: true } : undefined),
      clearResumeIntent: () => {}
    },
    tracker: {
      infoOf: (id: string) =>
        boundTo.has(id)
          ? {
              sessionId: boundTo.get(id),
              jsonlPath: path.join(transcripts, `${boundTo.get(id)}.jsonl`),
              cwd: '/work'
            }
          : undefined,
      bindSession: (id: string, _transcript: string, sid: string) => {
        boundTo.set(id, sid)
        binds.push([id, sid])
      },
      remoteOf: (id: string) => tabs[id],
      setRemoteTmuxName: heard('setRemoteTmuxName'),
      untrack: heard('untrack'),
      noteWhenItStopped: () => {},
      noteWhenItWasAsked: () => {},
      setSessionCrons: heard('setSessionCrons'),
      noteShellWrites: heard('noteShellWrites'),
      rememberTasksItsLastTurnLeft: heard('rememberTasksItsLastTurnLeft'),
      theNextStopEndsATurnReadAsHistory: () => {},
      theTurnOpenAtTheCatchUpGoesOn: () => {},
      itsStartIsFromBeforeThisRun: () => {},
      asksInTheBrowser: () => {},
      list: () =>
        Object.keys(tabs).map((tabId) => ({ tabId, alive: true, sessionId: boundTo.get(tabId) }))
    },
    hosts: {
      machine: () => ({
        tmux: {
          rename: async (tabId: string, _from: string, to: string) => {
            tmuxRenames.push([tabId, to])
            return false
          }
        }
      })
    },
    remoteTargets: () => [{ host: 'devbox', paths: [] }],
    machines: {
      newInTheMirrorSince: () => 0,
      sizeInTheMirrorBeforeThisRun: (file: string) => mirrorBeforeThisRun.get(file) ?? 0,
      mirrorPulledThisRun: () => true,
      hooksPulledFromNowOn
    },
    showsDialogsClosing: () => false,
    sessionRebound: (from: string, to: string, source: string) => moved.push([from, to, source]),
    store: () => ({
      onSessionStart: () => {},
      onSessionBound: () => {},
      dropOwnership: (sid: string) => letGo.push(sid)
    }),
    userData: () => userData,
    liveRegistryOn: async () => NO_CLAUDE_LISTED_THERE,
    messages: {
      sessionOfTab: (id: string) => ({ sessionId: boundTo.get(id) }),
      whenMessagingSocketOnMachine: async () => '/its.sock'
    },
    events: (id: string, event: unknown) => events.push([id, event]),
    screenLines: async () => []
  } as unknown as ClaudeBackendDeps)
  backend.watchRemoteHookMirrors()
  const mirrorDir = mirrorHookDir(userData, 'devbox')
  const appendLog = (name: string, lines: unknown[]): void =>
    fs.appendFileSync(
      path.join(mirrorDir, name),
      lines.map((l) => `${JSON.stringify(l)}\n`).join('')
    )
  return {
    backend,
    boundTo,
    binds,
    events,
    trackerHeard,
    moved,
    letGo,
    tmuxRenames,
    writeTranscript: (sid, records) =>
      fs.writeFileSync(
        path.join(transcripts, `${sid}.jsonl`),
        records.map((r) => `${JSON.stringify(r)}\n`).join('')
      ),
    appendLog,
    appendLogBeforeKoloftQuit: (name, lines) => {
      appendLog(name, lines)
      const file = path.join(mirrorDir, name)
      mirrorBeforeThisRun.set(file, fs.statSync(file).size)
    },
    attachAnotherTab: (tabId, tmuxName, sid) => {
      boundTo.set(tabId, sid)
      markAttached(tabId, true)
      tabs[tabId] = { host: 'devbox', tmuxName }
    },
    closeTab: (tabId) => {
      delete tabs[tabId]
    }
  }
}

const A_TAB_ATTACHED_LATER = 'pty-d'

describe('ClaudeBackend: the hook mirror of a session on a remote machine', () => {
  afterEach(() => {
    for (const id of [...Object.keys(MACHINE_TABS), A_TAB_ATTACHED_LATER]) markAttached(id, false)
  })

  // CC§14
  it.each([
    {
      what: 'the machine logged a second edit of the same file by then: the yes is refused',
      pulled: true,
      secondEdit: true,
      typed: []
    },
    {
      what: 'nothing more was logged there: the yes goes in',
      pulled: true,
      secondEdit: false,
      typed: ['1']
    },
    {
      what: 'the machine’s log could not be brought in: the yes is refused',
      pulled: false,
      secondEdit: false,
      typed: []
    }
  ])(
    'before a yes to an edit goes in, what the machine logged up to then is brought in and read: $what',
    async ({ pulled, secondEdit, typed }) => {
      const asksToEdit = (from: string): object => ({
        tabId: 'pty-a',
        event: 'ask',
        sessionId: 'sid-of-pty-a',
        tmux: 'k-sa',
        ask: {
          tool_name: 'Edit',
          tool_input: { file_path: '/work/a.txt', old_string: from, new_string: 'x' },
          cwd: '/work'
        }
      })
      const m = machineBackend([], async () => {
        if (secondEdit) m.appendLog('pty-a.status.jsonl', [asksToEdit('two')])
        return pulled
      })
      m.appendLog('pty-a.status.jsonl', [asksToEdit('one')])
      await vi.waitFor(() => expect(m.backend.askNow('pty-a')).toBeDefined(), { timeout: 5000 })
      const keys: string[] = []
      const outcome = await m.backend.answer('pty-a', m.backend.askNow('pty-a')!.id, 'yes', {
        status: () => 'approval',
        awaitsInput: () => false,
        turnOver: () => false,
        type: async (sent) => (keys.push(...sent), true),
        ownerTouchedSince: () => false,
        answered: () => {},
        goingIn: () => {}
      })
      expect(keys).toEqual(typed)
      expect('taken' in outcome).toBe(typed.length > 0)
    }
  )

  // CC§1
  it("does not bind a tab again to the session it already runs when a mirrored status log is read from its start again, as after a restart, yet still follows that session's /clear", async () => {
    const m = machineBackend(['pty-a'])
    m.appendLog('pty-gone.status.jsonl', [
      {
        tabId: 'pty-gone',
        event: 'start',
        source: 'startup',
        sessionId: 'sid-of-pty-a',
        tmux: 'k-sa'
      },
      { tabId: 'pty-gone', event: 'start', source: 'clear', sessionId: 'sid-new', tmux: 'k-sa' }
    ])
    await vi.waitFor(() => expect(m.boundTo.get('pty-a')).toBe('sid-new'), { timeout: 5000 })
    expect(m.binds).toEqual([['pty-a', 'sid-new']])
  })

  it('takes what another tab id reported under its tmux name only when it attached to the claude still running there; a tab that started claude afresh under that name leaves the dead claude’s question and /clear alone', async () => {
    const m = machineBackend(['pty-a'])
    const askedThenCleared = (tmux: string): unknown[] => [
      { tabId: 'pty-gone', event: 'ask', sessionId: `sid-of-pty-${tmux.slice(-1)}`, tmux },
      { tabId: 'pty-gone', event: 'start', source: 'clear', sessionId: `${tmux}-new`, tmux }
    ]
    m.appendLog('pty-gone.status.jsonl', [...askedThenCleared('k-sb'), ...askedThenCleared('k-sa')])
    await vi.waitFor(() => expect(m.boundTo.get('pty-a')).toBe('k-sa-new'), { timeout: 5000 })
    expect(m.boundTo.get('pty-b')).toBe('sid-of-pty-b')
    expect((m.events as [string, unknown][]).filter(([id]) => id === 'pty-b')).toEqual([])
  })

  it('says a /clear started the tab over, so a room follows it even when its first turn came in the same pull, and that a /branch branched it; a resume says neither', async () => {
    const m = machineBackend()
    m.appendLog('pty-a.status.jsonl', [
      { tabId: 'pty-a', event: 'start', source: 'clear', sessionId: 'sid-new', tmux: 'k-sa' },
      { tabId: 'pty-a', event: 'start', source: 'fork', sessionId: 'sid-branch', tmux: 'k-sa' },
      { tabId: 'pty-a', event: 'start', source: 'resume', sessionId: 'sid-old', tmux: 'k-sa' }
    ])
    await vi.waitFor(() => expect(m.boundTo.get('pty-a')).toBe('sid-old'), { timeout: 5000 })
    expect(m.events).toEqual([
      ['pty-a', { type: 'bound', key: 'sid-new', startedOver: true }],
      ['pty-a', { type: 'bound', key: 'sid-branch', branched: true }],
      ['pty-a', { type: 'bound', key: 'sid-old' }]
    ])
  })

  it('reports no turn that ended before Koloft quit again once it attaches to the claude still running there, yet follows its /clear and handles what it writes after that as it comes', async () => {
    const m = machineBackend(['pty-a'])
    m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
      { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
      ...endedTurn('sid-of-pty-a', 'stop'),
      lastRun('notify', 'sid-of-pty-a', { message: 'Claude needs your permission to use Bash' }),
      ...endedTurn('sid-of-pty-a', 'stop-failed'),
      lastRun('compacting', 'sid-of-pty-a', { trigger: 'auto' }),
      lastRun('compacted', 'sid-of-pty-a'),
      { ...lastRun('start', 'sid-new'), source: 'clear' },
      lastRun('prompt', 'sid-new'),
      lastRun('ask', 'sid-new', { ask: AN_OPEN_QUESTION }),
      lastRun('stop', 'sid-new')
    ])
    await vi.waitFor(() => expect(m.boundTo.get('pty-a')).toBe('sid-new'), { timeout: 5000 })
    m.appendLog('pty-gone.status.jsonl', endedTurn('sid-new', 'stop'))
    await vi.waitFor(() => expect(turnsOf(m.events, 'pty-a')).toContain('stop'), { timeout: 5000 })
    expect(turnsOf(m.events, 'pty-a')).toEqual(['prompt', 'stop'])
  })

  it('still reports the turn and the question that were open when Koloft quit once it attaches to the claude still running there, that turn as one begun before Koloft opened, and a turn after it as a new one', async () => {
    const m = machineBackend(['pty-a'])
    m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
      { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
      ...endedTurn('sid-of-pty-a', 'stop'),
      lastRun('prompt', 'sid-of-pty-a'),
      lastRun('ask', 'sid-of-pty-a', { ask: AN_OPEN_QUESTION })
    ])
    await vi.waitFor(() => expect(turnsOf(m.events, 'pty-a')).toContain('asked'), {
      timeout: 5000
    })
    expect(turnsOf(m.events, 'pty-a')).toEqual(['prompt', 'asked'])
    expect(m.events).toContainEqual(['pty-a', { type: 'asked', ask: AN_OPEN_QUESTION }])
    m.appendLog('pty-gone.status.jsonl', anOpenQuestion('sid-of-pty-a'))
    await vi.waitFor(
      () => expect(turnsOf(m.events, 'pty-a')).toEqual(['prompt', 'asked', 'prompt', 'asked']),
      { timeout: 5000 }
    )
    expect(turnsBegunBeforeThisRun(m.events, 'pty-a')).toEqual([true, false])
  })

  it('reports once, as just ended, the turn that was open when Koloft quit and ended while it was closed, once it attaches to the claude still running there, and then what that claude does as it comes', async () => {
    const m = machineBackend(['pty-a'])
    m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
      { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
      ...endedTurn('sid-of-pty-a', 'stop'),
      lastRun('prompt', 'sid-of-pty-a')
    ])
    m.appendLog('pty-gone.status.jsonl', [lastRun('stop', 'sid-of-pty-a')])
    await vi.waitFor(() => expect(turnsOf(m.events, 'pty-a')).toContain('stop'), { timeout: 5000 })
    m.appendLog('pty-gone.status.jsonl', anOpenQuestion('sid-of-pty-a'))
    await vi.waitFor(() => expect(turnsOf(m.events, 'pty-a')).toContain('asked'), {
      timeout: 5000
    })
    expect(turnsOf(m.events, 'pty-a')).toEqual(['prompt', 'stop', 'prompt', 'asked'])
    expect(stopsOf(m.events, 'pty-a')).toEqual([{ type: 'stop' }])
  })

  // CC§34
  it('reports the turn that was open when Koloft quit and ended with an API error while it was closed as failed, once it attaches to the claude still running there', async () => {
    const m = machineBackend(['pty-a'])
    m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
      { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
      lastRun('prompt', 'sid-of-pty-a')
    ])
    m.appendLog('pty-gone.status.jsonl', [
      lastRun('stop-failed', 'sid-of-pty-a', { message: 'API Error: 529 Overloaded' })
    ])
    await vi.waitFor(() => expect(turnsOf(m.events, 'pty-a')).toContain('stop'), { timeout: 5000 })
    expect(turnsOf(m.events, 'pty-a')).toEqual(['prompt', 'stop'])
    expect(stopsOf(m.events, 'pty-a')).toEqual([
      { type: 'stop', failed: expect.stringContaining('529') }
    ])
  })

  it('of the turns the claude still running there ran while Koloft was closed, reports only the end of the one open when Koloft quit, never one that started after it', async () => {
    const m = machineBackend(['pty-a'])
    m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
      { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
      lastRun('prompt', 'sid-of-pty-a')
    ])
    m.appendLog('pty-gone.status.jsonl', [
      lastRun('stop', 'sid-of-pty-a'),
      ...endedTurn('sid-of-pty-a', 'stop'),
      ...endedTurn('sid-of-pty-a', 'stop-failed')
    ])
    await vi.waitFor(() => expect(turnsOf(m.events, 'pty-a')).toContain('stop'), { timeout: 5000 })
    m.appendLog('pty-gone.status.jsonl', anOpenQuestion('sid-of-pty-a'))
    await vi.waitFor(() => expect(turnsOf(m.events, 'pty-a')).toContain('asked'), {
      timeout: 5000
    })
    expect(turnsOf(m.events, 'pty-a')).toEqual(['prompt', 'stop', 'prompt', 'asked'])
    expect(stopsOf(m.events, 'pty-a')).toEqual([{ type: 'stop' }])
  })

  it('reports the end of the turn open when Koloft quit and leaves the turn the claude still running there started after it while Koloft was closed running, as a new one, until its own stop comes', async () => {
    const m = machineBackend(['pty-a'])
    m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
      { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
      lastRun('prompt', 'sid-of-pty-a')
    ])
    m.appendLog('pty-gone.status.jsonl', [
      lastRun('stop', 'sid-of-pty-a'),
      lastRun('prompt', 'sid-of-pty-a')
    ])
    await vi.waitFor(
      () => expect(turnsOf(m.events, 'pty-a')).toEqual(['prompt', 'stop', 'prompt']),
      { timeout: 5000 }
    )
    expect(turnsBegunBeforeThisRun(m.events, 'pty-a').at(-1)).toBe(false)
    m.appendLog('pty-gone.status.jsonl', [lastRun('stop', 'sid-of-pty-a')])
    await vi.waitFor(
      () => expect(turnsOf(m.events, 'pty-a')).toEqual(['prompt', 'stop', 'prompt', 'stop']),
      { timeout: 5000 }
    )
  })

  // CC§2
  it('reports nothing of a turn open when Koloft quit that the owner stopped with Esc while it was closed, and does not take the stop of the turn after it as its end', async () => {
    const m = machineBackend(['pty-a'])
    const statsOfTheLog = statsOf('pty-gone.status.jsonl')
    try {
      m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
        { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
        lastRun('prompt', 'sid-of-pty-a')
      ])
      m.appendLog('pty-gone.status.jsonl', endedTurn('sid-of-pty-a', 'stop'))
      await vi.waitFor(() => expect(statsOfTheLog()).toBeGreaterThanOrEqual(2), { timeout: 5000 })
      m.appendLog('pty-gone.status.jsonl', anOpenQuestion('sid-of-pty-a'))
      await vi.waitFor(() => expect(turnsOf(m.events, 'pty-a')).toContain('asked'), {
        timeout: 5000
      })
      expect(turnsOf(m.events, 'pty-a')).toEqual(['prompt', 'asked'])
    } finally {
      vi.mocked(fs.promises.stat).mockRestore()
    }
  })

  it('does not report again, to a tab that attaches later in the same run to the claude still running there, the end of the turn open when Koloft quit that the first tab already reported', async () => {
    const m = machineBackend(['pty-a'])
    m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
      { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
      lastRun('prompt', 'sid-of-pty-a')
    ])
    m.appendLog('pty-gone.status.jsonl', [lastRun('stop', 'sid-of-pty-a')])
    await vi.waitFor(() => expect(turnsOf(m.events, 'pty-a')).toContain('stop'), { timeout: 5000 })
    m.closeTab('pty-a')
    m.attachAnotherTab(A_TAB_ATTACHED_LATER, 'k-sa', 'sid-of-pty-a')
    m.appendLog('pty-gone.status.jsonl', anOpenQuestion('sid-of-pty-a'))
    await vi.waitFor(() => expect(turnsOf(m.events, A_TAB_ATTACHED_LATER)).toContain('asked'), {
      timeout: 5000
    })
    expect(turnsOf(m.events, A_TAB_ATTACHED_LATER)).toEqual(['prompt', 'asked'])
    expect(turnsOf(m.events, 'pty-a')).toEqual(['prompt', 'stop'])
  })

  it('reports no turn that ended before Koloft quit again even when the log of the claude still running there is longer than one read of it', async () => {
    const m = machineBackend(['pty-a'])
    const turnsOfALongDay = Array.from({ length: TURNS_IN_A_LOG_LONGER_THAN_ONE_READ }, () =>
      endedTurn('sid-of-pty-a', 'stop', { message: A_LONG_PROMPT })
    ).flat()
    m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
      { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
      ...turnsOfALongDay,
      lastRun('prompt', 'sid-of-pty-a'),
      lastRun('stop', 'sid-of-pty-a', { bgl: 'b1:shell' })
    ])
    await vi.waitFor(() => expect(tasksLeftHeardOnceTheLogIsRead(m)).toHaveLength(1), {
      timeout: 5000
    })
    expect(turnsOf(m.events, 'pty-a')).toEqual([])
  })

  it('reports no turn that ended before Koloft quit again even when its first read of the log of the claude still running there stops partway because the file could not be opened for a moment', async () => {
    const m = machineBackend(['pty-a'])
    const realOpen = fs.promises.open.bind(fs.promises)
    let opensOfTheLog = 0
    const open = vi
      .spyOn(fs.promises, 'open')
      .mockImplementation(((file: fs.PathLike, ...rest: [string?]) =>
        String(file).endsWith('pty-gone.status.jsonl') && ++opensOfTheLog === 2
          ? Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }))
          : realOpen(file, ...rest)) as typeof fs.promises.open)
    try {
      const turnsOfALongDay = Array.from({ length: TURNS_IN_A_LOG_LONGER_THAN_ONE_READ }, () =>
        endedTurn('sid-of-pty-a', 'stop', { message: A_LONG_PROMPT })
      ).flat()
      m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
        { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
        ...turnsOfALongDay,
        lastRun('prompt', 'sid-of-pty-a'),
        lastRun('stop', 'sid-of-pty-a', { bgl: 'b1:shell' })
      ])
      await vi.waitFor(() => expect(tasksLeftHeardOnceTheLogIsRead(m)).toHaveLength(1), {
        timeout: 10_000
      })
      expect(opensOfTheLog).toBeGreaterThan(2)
      expect(turnsOf(m.events, 'pty-a')).toEqual([])
    } finally {
      open.mockRestore()
    }
  })

  it('treats a tab that attaches to the claude still running there only after Koloft first read its log as if it had attached first: no ended turn again, the session the log last started, its open turn and question once, and what comes after live', async () => {
    const m = machineBackend()
    const statsOfTheLog = statsOf('pty-gone.status.jsonl')
    try {
      m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
        { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
        ...endedTurn('sid-of-pty-a', 'stop'),
        { ...lastRun('start', 'sid-new'), source: 'clear' },
        ...endedTurn('sid-new', 'stop'),
        lastRun('prompt', 'sid-new'),
        lastRun('ask', 'sid-new', { ask: AN_OPEN_QUESTION })
      ])
      await vi.waitFor(() => expect(statsOfTheLog()).toBeGreaterThanOrEqual(2), { timeout: 5000 })
      expect(m.events).toEqual([])
      markAttached('pty-a', true)
      await vi.waitFor(() => expect(turnsOf(m.events, 'pty-a')).toContain('asked'), {
        timeout: 5000
      })
      expect(m.boundTo.get('pty-a')).toBe('sid-new')
      m.appendLog('pty-gone.status.jsonl', [lastRun('stop', 'sid-new')])
      await vi.waitFor(() => expect(turnsOf(m.events, 'pty-a')).toContain('stop'), {
        timeout: 5000
      })
      expect(turnsOf(m.events, 'pty-a')).toEqual(['prompt', 'asked', 'stop'])
    } finally {
      vi.mocked(fs.promises.stat).mockRestore()
    }
  })

  it('reports a turn the claude still running there started and ended after its tab attached, though Koloft first reads its log only once that turn is in it, and still no turn that ended before Koloft quit', async () => {
    const world = makeWorld()
    const firstRead = holdFirstReadOf('pty-gone.status.jsonl')
    try {
      const log = logOfTheClaudeStillRunningThere(world)
      fs.appendFileSync(log, itsLines('start', 'prompt', 'stop'))
      const whenKoloftQuit = fs.statSync(log).size
      const tab = await attachThroughItsBackend(world, {
        sizeInTheMirrorBeforeThisRun: (file: string) => (file === log ? whenKoloftQuit : 0)
      })
      await vi.waitFor(() => expect(firstRead.triesHeldBack()).toBeGreaterThanOrEqual(2), {
        timeout: 5000
      })
      fs.appendFileSync(log, itsLines('prompt', 'stop'))
      firstRead.letThrough()
      await vi.waitFor(() => expect(turnsOf(tab.events, 'pty-a')).toContain('stop'), {
        timeout: 5000
      })
      expect(turnsOf(tab.events, 'pty-a')).toEqual(['prompt', 'stop'])
    } finally {
      vi.mocked(fs.promises.stat).mockRestore()
      await world.gone()
    }
  })

  it('when the first pull of the hook folder in this run failed and the mirror still holds the log as it was before Koloft quit, reports of what the next good pull brings only the end of the turn open when Koloft quit, then what comes after live', async () => {
    const world = makeWorld()
    try {
      const log = logOfTheClaudeStillRunningThere(world)
      fs.appendFileSync(log, itsLines('start', 'prompt', 'stop', 'prompt'))
      const whenKoloftQuit = fs.statSync(log).size
      let pulledThisRun = false
      const tab = await attachThroughItsBackend(world, {
        sizeInTheMirrorBeforeThisRun: (file: string) => (file === log ? whenKoloftQuit : 0),
        mirrorPulledThisRun: () => pulledThisRun
      })
      await new Promise((r) => setTimeout(r, A_MIRROR_POLL_GOES_BY_MS))
      fs.appendFileSync(log, itsLines('stop', 'prompt', 'stop', 'prompt', 'stop'))
      pulledThisRun = true
      tab.backend.mirrorPulled(MACHINE)
      await vi.waitFor(() => expect(turnsOf(tab.events, 'pty-a')).toContain('stop'), {
        timeout: 5000
      })
      fs.appendFileSync(log, itsLines('prompt', 'ask'))
      tab.backend.mirrorPulled(MACHINE)
      await vi.waitFor(() => expect(turnsOf(tab.events, 'pty-a')).toContain('asked'), {
        timeout: 5000
      })
      expect(turnsOf(tab.events, 'pty-a')).toEqual(['prompt', 'stop', 'prompt', 'asked'])
    } finally {
      await world.gone()
    }
  })

  it('gives a tab that attaches again later in the same run to the claude still running there the same catch-up, and does not report again to the first tab what it already reported live', async () => {
    const m = machineBackend(['pty-a'])
    const statsOfTheLog = statsOf('pty-gone.status.jsonl')
    try {
      m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
        { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
        ...endedTurn('sid-of-pty-a', 'stop')
      ])
      await vi.waitFor(() => expect(statsOfTheLog()).toBeGreaterThanOrEqual(2), { timeout: 5000 })
      m.appendLog('pty-gone.status.jsonl', [
        lastRun('prompt', 'sid-of-pty-a'),
        lastRun('ask', 'sid-of-pty-a', { ask: AN_OPEN_QUESTION })
      ])
      await vi.waitFor(() => expect(turnsOf(m.events, 'pty-a')).toContain('asked'), {
        timeout: 5000
      })
      m.closeTab('pty-a')
      m.attachAnotherTab(A_TAB_ATTACHED_LATER, 'k-sa', 'sid-of-pty-a')
      await vi.waitFor(() => expect(turnsOf(m.events, A_TAB_ATTACHED_LATER)).toContain('asked'), {
        timeout: 5000
      })
      m.appendLog('pty-gone.status.jsonl', [lastRun('stop', 'sid-of-pty-a')])
      await vi.waitFor(() => expect(turnsOf(m.events, A_TAB_ATTACHED_LATER)).toContain('stop'), {
        timeout: 5000
      })
      expect(turnsOf(m.events, A_TAB_ATTACHED_LATER)).toEqual(['prompt', 'asked', 'stop'])
      expect(turnsOf(m.events, 'pty-a')).toEqual(['prompt', 'asked'])
    } finally {
      vi.mocked(fs.promises.stat).mockRestore()
    }
  })

  it('reports the first turn of a tab Koloft started afresh on the machine in this run even when it lands in the first read of its log', async () => {
    const m = machineBackend()
    const fresh = (event: string): object => ({
      tabId: 'pty-a',
      event,
      sessionId: 'sid-of-pty-a',
      message: '',
      tmux: 'k-sa'
    })
    m.appendLog('pty-a.status.jsonl', [
      { ...fresh('start'), source: 'startup' },
      fresh('prompt'),
      fresh('stop')
    ])
    await vi.waitFor(() => expect(turnsOf(m.events, 'pty-a')).toContain('stop'), { timeout: 5000 })
    expect(turnsOf(m.events, 'pty-a')).toEqual(['prompt', 'stop'])
  })

  // CC§2
  it('takes a turn the owner stopped with Esc, which leaves a prompt and no stop, as over once a later turn starts, so of the log of the claude still running there only the turn open at its end is reported once Koloft attaches to it', async () => {
    const m = machineBackend(['pty-a'])
    m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
      { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
      lastRun('prompt', 'sid-of-pty-a'),
      ...endedTurn('sid-of-pty-a', 'stop'),
      lastRun('prompt', 'sid-of-pty-a'),
      lastRun('ask', 'sid-of-pty-a', { ask: A_QUESTION_THE_OWNER_LEFT_WITH_ESC }),
      lastRun('prompt', 'sid-of-pty-a'),
      lastRun('ask', 'sid-of-pty-a', { ask: AN_OPEN_QUESTION })
    ])
    await vi.waitFor(() => expect(turnsOf(m.events, 'pty-a')).toContain('asked'), {
      timeout: 5000
    })
    expect(turnsOf(m.events, 'pty-a')).toEqual(['prompt', 'asked'])
    expect(m.events).toContainEqual(['pty-a', { type: 'asked', ask: AN_OPEN_QUESTION }])
  })

  // CC§8
  it('still remembers the files a shell command wrote and the session crons from the turns of the claude still running there that ended before Koloft quit, without reporting those turns again', async () => {
    const m = machineBackend(['pty-a'])
    m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
      { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
      lastRun('prompt', 'sid-of-pty-a'),
      {
        tabId: 'pty-gone',
        event: SHELL_WROTE_EVENT,
        sessionId: 'sid-of-pty-a',
        tmux: 'k-sa',
        [SHELL_WROTE_FIELD]: ['/work/out.txt']
      },
      lastRun('stop', 'sid-of-pty-a', { crons: [A_SESSION_CRON] })
    ])
    await vi.waitFor(
      () => expect(m.trackerHeard).toContainEqual(['setSessionCrons', 'pty-a', [A_SESSION_CRON]]),
      { timeout: 5000 }
    )
    expect(m.trackerHeard).toContainEqual(['noteShellWrites', 'pty-a', ['/work/out.txt']])
    expect(turnsOf(m.events, 'pty-a')).toEqual([])
  })

  // CC§5 ADR-0044
  it('follows a conversation the claude still running there had moved to a new session id before Koloft quit at its first prompt after that, though its lines come from a background process and name no tmux session, and reports its turns; Koloft renames the tmux session there after that move and after a /clear there, which no hook can, but not after a /clear whose hook did', async () => {
    const m = machineBackend(['pty-a'])
    m.writeTranscript('sid-of-pty-a', [
      { type: 'user', sessionId: 'sid-of-pty-a' },
      { type: 'continued-in', continuedInSessionId: 'sid-moved' }
    ])
    m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
      { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
      lastRun('stop', 'sid-of-pty-a', { crons: [A_SESSION_CRON] })
    ])
    await vi.waitFor(
      () => expect(m.trackerHeard).toContainEqual(['setSessionCrons', 'pty-a', [A_SESSION_CRON]]),
      { timeout: 5000 }
    )
    m.writeTranscript('sid-moved', [{ type: 'user', sessionId: 'sid-moved' }])
    m.appendLog('pty-gone.status.jsonl', [
      lastRun('prompt', 'sid-moved', { tmux: '' }),
      lastRun('stop', 'sid-moved', { tmux: '' })
    ])
    await vi.waitFor(() => expect(turnsOf(m.events, 'pty-a')).toEqual(['prompt', 'stop']), {
      timeout: 5000
    })
    expect(m.boundTo.get('pty-a')).toBe('sid-moved')
    const clearedTo = (sid: string, tmux: string, tmuxNow: string): object =>
      lastRun('start', sid, { source: 'clear', tmux, tmuxNow })
    m.appendLog('pty-gone.status.jsonl', [clearedTo('sid-cleared', '', '')])
    await vi.waitFor(() => expect(m.boundTo.get('pty-a')).toBe('sid-cleared'), { timeout: 5000 })
    const renamedByKoloft = [
      ['pty-a', 'k-sid-moved'],
      ['pty-a', 'k-sid-cleared']
    ]
    expect(m.tmuxRenames).toEqual(renamedByKoloft)
    m.appendLog('pty-gone.status.jsonl', [clearedTo('sid-next', 'k-sa', 'k-sid-next')])
    await vi.waitFor(() => expect(m.boundTo.get('pty-a')).toBe('sid-next'), { timeout: 5000 })
    expect(m.tmuxRenames).toEqual(renamedByKoloft)
  })

  // CC§5
  it('follows at once a conversation the claude still running there had moved to a new session id before Koloft quit and that ran a turn while Koloft was closed, without reporting that turn, and reports the next one', async () => {
    const m = machineBackend(['pty-a'])
    m.writeTranscript('sid-of-pty-a', [
      { type: 'user', sessionId: 'sid-of-pty-a' },
      { type: 'continued-in', continuedInSessionId: 'sid-moved' }
    ])
    m.writeTranscript('sid-moved', [{ type: 'user', sessionId: 'sid-moved' }])
    m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
      { ...lastRun('start', 'sid-of-pty-a'), source: 'startup', tmuxNow: 'k-sa' },
      ...endedTurn('sid-of-pty-a', 'stop')
    ])
    const aTurnInTheBackground = [
      lastRun('prompt', 'sid-moved', { tmux: '' }),
      lastRun('stop', 'sid-moved', { tmux: '' })
    ]
    m.appendLog('pty-gone.status.jsonl', aTurnInTheBackground)
    await vi.waitFor(() => expect(m.binds).toEqual([['pty-a', 'sid-moved']]), { timeout: 5000 })
    expect(turnsOf(m.events, 'pty-a')).toEqual([])
    m.appendLog('pty-gone.status.jsonl', aTurnInTheBackground)
    await vi.waitFor(() => expect(turnsOf(m.events, 'pty-a')).toEqual(['prompt', 'stop']), {
      timeout: 5000
    })
    expect(m.binds).toEqual([['pty-a', 'sid-moved']])
  })

  // CC§5 ADR-0044
  it('makes each move the claude still running there made while Koloft was closed, a /branch and then a /clear, so what is kept with the conversation goes along, reports no turn of a conversation it left, and lets go of no conversation it left on the way; a /clear after that lets go of the one it left, as ever', async () => {
    const m = machineBackend(['pty-a'])
    m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
      { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
      lastRun('prompt', 'sid-of-pty-a')
    ])
    m.appendLog('pty-gone.status.jsonl', [
      lastRun('stop', 'sid-of-pty-a'),
      { ...lastRun('start', 'sid-branch'), source: 'fork' },
      { ...lastRun('start', 'sid-cleared'), source: 'clear' }
    ])
    await vi.waitFor(() => expect(m.boundTo.get('pty-a')).toBe('sid-cleared'), { timeout: 5000 })
    expect(m.binds).toEqual([
      ['pty-a', 'sid-branch'],
      ['pty-a', 'sid-cleared']
    ])
    expect(m.moved).toEqual([
      ['sid-of-pty-a', 'sid-branch', 'fork'],
      ['sid-branch', 'sid-cleared', 'clear']
    ])
    expect(turnsOf(m.events, 'pty-a')).toEqual([])
    expect(m.letGo).toEqual([])
    m.appendLog('pty-gone.status.jsonl', [{ ...lastRun('start', 'sid-next'), source: 'clear' }])
    await vi.waitFor(() => expect(m.boundTo.get('pty-a')).toBe('sid-next'), { timeout: 5000 })
    expect(m.letGo).toEqual(['sid-cleared'])
  })

  // CC§5
  it('never walks a tab attached again in the same run of Koloft back through the conversations from before the one it holds', async () => {
    const m = machineBackend()
    m.closeTab('pty-a')
    m.attachAnotherTab(A_TAB_ATTACHED_LATER, 'k-sid-cleared', 'sid-cleared')
    m.appendLog('pty-gone.status.jsonl', [
      { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
      { ...lastRun('start', 'sid-branch'), source: 'fork' },
      { ...lastRun('start', 'sid-cleared'), source: 'clear', tmux: 'k-sid-cleared' },
      lastRun('prompt', 'sid-cleared', { tmux: 'k-sid-cleared' }),
      lastRun('prompt', 'sid-forked', { tmux: 'k-sid-cleared' })
    ])
    await vi.waitFor(() => expect(turnsOf(m.events, A_TAB_ATTACHED_LATER)).toEqual(['prompt']), {
      timeout: 5000
    })
    expect(m.binds).toEqual([])
    expect(m.boundTo.get(A_TAB_ATTACHED_LATER)).toBe('sid-cleared')
  })

  // CC§5
  it('goes on reporting a conversation its tab had followed to a new session id before Koloft quit, whose lines name no tmux session, and never takes that tab back to the old one, whose start the log begins with: no ended turn again, the turn left open once, and what comes after live; when that background process ends, the tab stays, as the claude in its window is still open', async () => {
    const m = machineBackend()
    m.closeTab('pty-a')
    m.attachAnotherTab(A_TAB_ATTACHED_LATER, 'k-sid-moved', 'sid-moved')
    m.writeTranscript('sid-of-pty-a', [
      { type: 'user', sessionId: 'sid-of-pty-a' },
      { type: 'continued-in', continuedInSessionId: 'sid-moved' }
    ])
    m.writeTranscript('sid-moved', [{ type: 'user', sessionId: 'sid-moved' }])
    m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
      { ...lastRun('start', 'sid-of-pty-a'), source: 'startup', tmuxNow: 'k-sa' },
      ...endedTurn('sid-of-pty-a', 'stop'),
      lastRun('prompt', 'sid-moved', { tmux: '' }),
      lastRun('stop', 'sid-moved', { tmux: '' }),
      lastRun('prompt', 'sid-moved', { tmux: '' })
    ])
    const turns = (): string[] => turnsOf(m.events, A_TAB_ATTACHED_LATER)
    await vi.waitFor(() => expect(turns()).toEqual(['prompt']), { timeout: 5000 })
    m.appendLog('pty-gone.status.jsonl', [
      lastRun('stop', 'sid-moved', { tmux: '' }),
      lastRun('prompt', 'sid-moved', { tmux: '' })
    ])
    await vi.waitFor(() => expect(turns()).toEqual(['prompt', 'stop', 'prompt']), { timeout: 5000 })
    m.appendLog('pty-gone.json', [
      lastRun('end', 'sid-moved', { tmux: '', reason: 'prompt_input_exit' })
    ])
    m.appendLog('pty-gone.status.jsonl', [lastRun('stop', 'sid-moved', { tmux: '' })])
    await vi.waitFor(() => expect(turns().at(-1)).toBe('stop'), { timeout: 5000 })
    expect(turns()).toEqual(['prompt', 'stop', 'prompt', 'stop'])
    expect(m.binds).toEqual([])
    expect(
      m.trackerHeard.filter(([method]) => ['setRemoteTmuxName', 'untrack'].includes(method))
    ).toEqual([])
  })

  // CC§5
  it('lets the lines another session wrote into the log of the claude still running there neither end nor open its own turn, and reports none of them, once Koloft attaches to it', async () => {
    const m = machineBackend(['pty-a'])
    m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
      { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
      ...endedTurn('sid-of-pty-a', 'stop'),
      lastRun('prompt', 'sid-of-pty-a'),
      lastRun('prompt', 'sid-forked'),
      lastRun('ask', 'sid-of-pty-a', { ask: AN_OPEN_QUESTION }),
      lastRun('stop', 'sid-forked'),
      lastRun('prompt', 'sid-forked')
    ])
    await vi.waitFor(() => expect(turnsOf(m.events, 'pty-a')).toContain('asked'), {
      timeout: 5000
    })
    expect(turnsOf(m.events, 'pty-a')).toEqual(['prompt', 'asked'])
  })

  // CC§8
  it('remembers the background tasks the last stop of the claude still running there listed as still running, without reporting that turn as ended again, once Koloft attaches to it', async () => {
    const m = machineBackend(['pty-a'])
    m.appendLogBeforeKoloftQuit('pty-gone.status.jsonl', [
      { ...lastRun('start', 'sid-of-pty-a'), source: 'startup' },
      lastRun('prompt', 'sid-of-pty-a'),
      lastRun('stop', 'sid-of-pty-a', { bgl: 'b0:local_bash' }),
      lastRun('prompt', 'sid-of-pty-a'),
      lastRun('stop', 'sid-of-pty-a', { bgl: 'b1:local_bash,a2:subagent' })
    ])
    await vi.waitFor(() => expect(tasksLeftHeardOnceTheLogIsRead(m)).not.toEqual([]), {
      timeout: 5000
    })
    expect(tasksLeftHeardOnceTheLogIsRead(m)).toEqual([
      [
        'rememberTasksItsLastTurnLeft',
        'pty-a',
        [
          { id: 'b1', type: 'local_bash' },
          { id: 'a2', type: 'subagent' }
        ]
      ]
    ])
    expect(turnsOf(m.events, 'pty-a')).toEqual([])
  })
})

const A_QUESTION_THE_OWNER_LEFT_WITH_ESC = {
  tool_name: 'AskUserQuestion',
  tool_input: { questions: [{ question: 'Which branch?', options: [{ label: 'main' }] }] }
}
const A_SESSION_CRON = {
  id: 'c1',
  schedule: '*/5 * * * *',
  prompt: 'check the build',
  recurring: true
}

const AN_OPEN_QUESTION = {
  tool_name: 'AskUserQuestion',
  tool_input: { questions: [{ question: 'Ship it?', options: [{ label: 'Yes' }] }] }
}
const STILL_RUNNING_THERE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const A_LONG_PROMPT = 'x'.repeat(2000)
const TURNS_IN_A_LOG_LONGER_THAN_ONE_READ = 200

const tasksLeftHeardOnceTheLogIsRead = ({
  trackerHeard
}: Pick<ReturnType<typeof machineBackend>, 'trackerHeard'>): unknown[] =>
  trackerHeard.filter(([method]) => method === 'rememberTasksItsLastTurnLeft')

function lastRun(event: string, sid: string, more: object = {}): object {
  return { tabId: 'pty-gone', event, sessionId: sid, message: '', tmux: 'k-sa', ...more }
}

function statsOf(logName: string): () => number {
  const realStat = fs.promises.stat.bind(fs.promises)
  let stats = 0
  vi.spyOn(fs.promises, 'stat').mockImplementation(((file: fs.PathLike) => {
    if (String(file).endsWith(logName)) stats++
    return realStat(file)
  }) as typeof fs.promises.stat)
  return () => stats
}

function holdFirstReadOf(logName: string): {
  triesHeldBack(): number
  letThrough(): void
} {
  const realStat = fs.promises.stat.bind(fs.promises)
  let held = true
  let tries = 0
  vi.spyOn(fs.promises, 'stat').mockImplementation(((file: fs.PathLike) => {
    if (held && String(file).endsWith(logName)) {
      tries++
      return Promise.reject(Object.assign(new Error('not pulled yet'), { code: 'ENOENT' }))
    }
    return realStat(file)
  }) as typeof fs.promises.stat)
  return {
    triesHeldBack: () => tries,
    letThrough: () => {
      held = false
    }
  }
}

function endedTurn(sid: string, end: 'stop' | 'stop-failed', prompt: object = {}): object[] {
  return [lastRun('prompt', sid, prompt), lastRun(end, sid)]
}

const A_MIRROR_POLL_GOES_BY_MS = 2500

function logOfTheClaudeStillRunningThere(world: World): string {
  const mirror = mirrorHookDir(world.userData, MACHINE)
  fs.mkdirSync(mirror, { recursive: true })
  return path.join(mirror, 'pty-gone.status.jsonl')
}

// CC§14
function boxFor(command: string): string[] {
  const around = '╌'.repeat(80)
  const choices = [' Do you want to proceed?', ' ❯ 1. Yes', '   2. No']
  return ['─'.repeat(80), ' Bash command', around, ` │ ${command}`, around, ...choices]
}

// CC§14
it('while a helper’s ask is on the screen of a Claude Code that does not report its box, the end of another helper leaves the tab waiting for approval', async () => {
  const t = backendWithDirs([], { screenLines: async () => boxFor('make a') })
  t.writeShimRegistration()
  t.writeHookStart()
  t.watch()
  const ask = { tool_name: 'Bash', tool_input: { command: 'make a' }, agent_id: 'helper-1' }
  t.writeLine({ event: 'ask', ask })
  t.writePrompt()
  await vi.waitFor(() => expect(turnsOf(t.events, tabId)).toContain('prompt'), { timeout: 5000 })
  await vi.waitFor(
    () => expect(t.events.at(-1)).toEqual([tabId, { type: 'notify', need: 'approval' }]),
    { timeout: 5000 }
  )
})

function itsLines(...events: string[]): string {
  return events
    .map(
      (event) =>
        `${JSON.stringify({
          tabId: 'pty-gone',
          event,
          sessionId: STILL_RUNNING_THERE,
          message: '',
          tmux: tmuxSessionName(STILL_RUNNING_THERE),
          ...(event === 'start' && { source: 'startup', [START_IN_STATUS_LOG]: true }),
          ...(event === 'ask' && { ask: AN_OPEN_QUESTION })
        })}\n`
    )
    .join('')
}

async function attachThroughItsBackend(
  world: World,
  machines: Partial<ClaudeBackendDeps['machines']>
): Promise<{ backend: ClaudeBackend; events: unknown[] }> {
  const events: unknown[] = []
  let remote: RemoteTab | undefined
  let bound: string | undefined
  const recorded = recordingPty('pty-a').pty as object
  const backend = claudeBackendIn(
    world,
    { ...recorded, get: (id: string) => (id === 'pty-a' ? { alive: true } : undefined) },
    {
      machine: { run: recordingSsh().run, alive: () => new Set([STILL_RUNNING_THERE]) },
      remoteTargets: () => [{ host: MACHINE, paths: [] }],
      machines,
      tracker: {
        track: (_id: string, _cwd: string, tracking?: RemoteTab) => void (remote = tracking),
        bindSession: (_id: string, _transcript: string, sid: string) => void (bound = sid),
        infoOf: (id: string) => (id === 'pty-a' && bound ? { sessionId: bound } : undefined),
        remoteOf: (id: string) => (id === 'pty-a' ? remote : undefined),
        noteWhenItStopped: () => {},
        noteWhenItWasAsked: () => {},
        list: () => (remote ? [{ tabId: 'pty-a', alive: true }] : [])
      } as unknown as Partial<ClaudeBackendDeps['tracker']>,
      events: (id: string, event: unknown) => void events.push([id, event])
    }
  )
  backend.watchRemoteHookMirrors()
  const attached = await backend.create({
    kind: 'claude',
    cwd: ON_THE_MACHINE,
    tabId: 'pty-a',
    resumeSessionId: STILL_RUNNING_THERE
  })
  expect(attached.ok).toBe(true)
  expect(bound).toBe(STILL_RUNNING_THERE)
  return { backend, events }
}

function anOpenQuestion(sid: string): object[] {
  return [lastRun('prompt', sid), lastRun('ask', sid, { ask: AN_OPEN_QUESTION })]
}

function stopsOf(events: unknown[], tab: string): unknown[] {
  return (events as [string, { type: string }][])
    .filter(([id, e]) => id === tab && e.type === 'stop')
    .map(([, e]) => e)
}

function turnsBegunBeforeThisRun(events: unknown[], tab: string): boolean[] {
  return (events as [string, SessionEvent][]).flatMap(([id, e]) =>
    id === tab && e.type === 'prompt' ? [!!e.beganBeforeThisRun] : []
  )
}

function turnsOf(events: unknown[], tab: string): string[] {
  return (events as [string, { type: string }][])
    .filter(([id, e]) => id === tab && e.type !== 'bound')
    .map(([, e]) => e.type)
}

// ADR-0031
describe('ClaudeBackend: the owner’s words its hooks quote', () => {
  it('quotes them from the hook folder for a tab on this Mac and from the machine’s mirror for a remote one, and still answers, with no words, for a tab that has none or no tab at all, so nobody looks further', () => {
    const root = tempFolderGoneAfterTheTest('koloft-backend-quotes-')
    const regDir = path.join(root, 'hook-sessions')
    fs.mkdirSync(regDir)
    const backend = new ClaudeBackend({
      tracker: { ...fakeTracker(), remoteOf: (id: string) => MACHINE_TABS[id] },
      userData: () => root
    } as unknown as ClaudeBackendDeps)
    backend.watchLocalHooks(regDir)
    const mirrorDir = mirrorHookDir(root, 'devbox')
    fs.mkdirSync(mirrorDir, { recursive: true })
    seedOwnerWords(saidFile(regDir, 'pty-here'), '先把侧栏修好')
    seedOwnerWords(saidFile(mirrorDir, 'pty-a'), '再改一下')

    expect(backend.ownerWordsItQuotes('pty-here')).toEqual({ words: '先把侧栏修好' })
    expect(backend.ownerWordsItQuotes('pty-a')).toEqual({ words: '再改一下' })
    expect(backend.ownerWordsItQuotes('pty-quiet')).toEqual({ words: undefined })
    expect(backend.ownerWordsItQuotes(undefined)).toEqual({ words: undefined })
  })
})

describe('waiting for a Claude Code session to leave its machine before its folder is tidied (#22)', () => {
  function machine(): {
    gone: (host: string, sessionId: string) => Promise<LeftTheMachine>
    sync: { connected: boolean; alive: Set<string>; pokes: string[] }
  } {
    const sync = { connected: true, alive: new Set(['sid-1']), pokes: [] as string[] }
    const backends = new SessionBackends(lifecycle())
    backends.register(
      new ClaudeBackend({
        machines: { connected: () => sync.connected, alive: () => sync.alive }
      } as unknown as ClaudeBackendDeps)
    )
    const reach = {
      poke: (host: string) => void sync.pokes.push(host),
      connected: () => sync.connected
    }
    return {
      gone: (host, sessionId) => backends.waitGoneFromTheMachine(host, sessionId, reach),
      sync
    }
  }

  it('asks the machine at once, and answers "gone" as soon as the session leaves its list', async () => {
    vi.useFakeTimers()
    try {
      const m = machine()
      const answer = m.gone('devbox', 'sid-1')
      expect(m.sync.pokes).toEqual(['devbox'])
      await vi.advanceTimersByTimeAsync(2_000)
      m.sync.alive.delete('sid-1')
      await vi.advanceTimersByTimeAsync(1_000)
      await expect(answer).resolves.toBe('gone')
    } finally {
      vi.useRealTimers()
    }
  })

  it('answers "alive" when the session is still there after ten seconds, and "unreachable" when the machine never answered', async () => {
    vi.useFakeTimers()
    try {
      const alive = machine()
      const stillThere = alive.gone('devbox', 'sid-1')
      const down = machine()
      down.sync.connected = false
      down.sync.alive.clear()
      const neverAnswered = down.gone('devbox', 'sid-1')
      await vi.advanceTimersByTimeAsync(A_SESSION_LEAVES_THE_MACHINE_WITHIN_MS + 1_000)
      await expect(stillThere).resolves.toBe('alive')
      await expect(neverAnswered).resolves.toBe('unreachable')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('ClaudeBackend: a tab on another machine whose terminal ended', () => {
  const endedThere = (report: object | undefined, unexpected?: true) => {
    const userData = tempFolderGoneAfterTheTest('koloft-remote-end-')
    const mirrorDir = mirrorHookDir(userData, 'devbox')
    fs.mkdirSync(mirrorDir, { recursive: true })
    if (report) fs.writeFileSync(path.join(mirrorDir, 'pty-r.json'), JSON.stringify(report))
    const alive = new Set(['sid-r'])
    const events: unknown[] = []
    const backend = new ClaudeBackend({
      tracker: {
        remoteOf: () => ({ host: 'devbox', tmuxName: 'k-sid-r' }),
        infoOf: () => ({ sessionId: 'sid-r' }),
        list: () => [],
        untrack: () => {},
        setAlive: () => {}
      },
      machines: { pokeNow: () => {}, connected: () => true, alive: () => alive },
      store: () => null,
      userData: () => userData,
      events: (_id: string, event: unknown) => events.push(event)
    } as unknown as ClaudeBackendDeps)
    backend.tabExited({ tabId: 'pty-r', exitCode: 143, ...(unexpected && { unexpected }) })
    return { alive, events }
  }
  const ENDED_BY_A_SIGNAL = { event: 'end', reason: 'other', sessionId: 'sid-r' }
  const EXITED = expect.objectContaining({ type: 'exited', clean: false, sessionId: 'sid-r' })
  const LONG_BEFORE_IT_MUST_HAVE_LEFT_MS = A_SESSION_LEAVES_THE_MACHINE_WITHIN_MS / 4

  // CC§1
  it('is reported as exited at once when claude’s end report is there, though the machine still lists the session; the same report of an end that was meant reports nothing', async () => {
    const { events } = endedThere(ENDED_BY_A_SIGNAL, true)
    const meant = endedThere(ENDED_BY_A_SIGNAL)
    await vi.waitFor(() => expect(events).toEqual([EXITED]), {
      timeout: LONG_BEFORE_IT_MUST_HAVE_LEFT_MS
    })
    expect(meant.events).toEqual([])
  })

  it('with no end report is reported only once the wait for one is over, and only if the session left the machine', async () => {
    const gone = endedThere(undefined, true)
    const livesOn = endedThere(undefined, true)
    gone.alive.clear()
    await new Promise((resolve) => setTimeout(resolve, LONG_BEFORE_IT_MUST_HAVE_LEFT_MS))
    expect(gone.events).toEqual([])
    await vi.waitFor(() => expect(gone.events).toEqual([EXITED]), {
      timeout: A_SESSION_LEAVES_THE_MACHINE_WITHIN_MS
    })
    expect(livesOn.events).toEqual([])
  }, 20_000)
})

describe('ClaudeBackend: the tabs of a workspace on this Mac', () => {
  it('are named, for that workspace and no other, from the moment their terminal runs, before their launcher reported anything, through their session binding, until their process ends', async () => {
    const world = makeWorld()
    try {
      const tracker = new SessionTracker(new SessionRuntime())
      const backend = claudeBackendIn(world, recordingPty('unused').pty, {
        machine: { run: recordingSsh().run },
        realTracker: tracker,
        store: {
          workspaceOf: () => undefined,
          isListedWorkspace: (folder: string) => folder === world.repo,
          isMember: () => false,
          launchStarted: () => {},
          launchEnded: () => {}
        } as unknown as ReturnType<ClaudeBackendDeps['store']>
      })
      for (const id of ['pty-binds', 'pty-ends'])
        expect((await backend.create({ kind: 'claude', cwd: world.repo, tabId: id })).ok).toBe(true)
      expect(tracker.list()).toEqual([])
      expect(backend.tabsIn(world.repo)).toEqual(['pty-binds', 'pty-ends'])
      expect(backend.tabsIn(world.home)).toEqual([])

      tracker.track('pty-binds', world.repo)
      expect(backend.tabsIn(world.repo)).toEqual(['pty-binds', 'pty-ends'])
      tracker.bindSession('pty-binds', '', sessionId, world.repo)
      expect(backend.tabsIn(world.repo)).toEqual(['pty-binds', 'pty-ends'])

      backend.tabExited({ tabId: 'pty-ends', exitCode: 0 })
      expect(backend.tabsIn(world.repo)).toEqual(['pty-binds'])
      tracker.untrack('pty-binds')
    } finally {
      await world.gone()
    }
  })
})

const PAST_A_STATUS_LOG_POLL_MS = 1500

// ADR-0028 ADR-0062
describe('ClaudeBackend: a tab the Koloft before an update left running', () => {
  it('that skips permission checks because the account picked for it does still counts as skipping them once taken back, and one whose account does not still counts as asking', async () => {
    const cwd = tempFolderGoneAfterTheTest('koloft-taken-back-')
    const facts = new Map<string, unknown>()
    const aKoloftWith = (tabs: string[]): { backend: ClaudeBackend; tracker: SessionTracker } => {
      const tracker = new SessionTracker(new SessionRuntime())
      onTestFinished(() => tabs.forEach((id) => tracker.untrack(id)))
      const backend = new ClaudeBackend({
        pty: {
          get: () => ({ alive: true, cwd }),
          list: () => tabs.map((id) => ({ id, kind: 'claude', outlivesKoloft: true })),
          noteAgentFacts: (id: string, known: unknown) => void facts.set(id, known)
        },
        tracker,
        store: () => null,
        events: () => {},
        screenLines: async () => []
      } as unknown as ClaudeBackendDeps)
      backend.watchLocalHooks(cwd)
      return { backend, tracker }
    }
    const tabs = ['pty-skips', 'pty-asks']
    const before = aKoloftWith(tabs)
    for (const id of tabs) {
      before.tracker.track(id, cwd)
      before.tracker.setPickedAccount(id, 'work', 'oauth')
      before.backend.picked(id, id === 'pty-skips')
      before.tracker.bindSession(id, '', `sid-of-${id}`, cwd, 'work')
    }
    const classes = ({ backend }: typeof before): string[] =>
      tabs.map((id) => backend.permissionClass(id))
    expect(classes(before)).toEqual(['bypass', 'prompting'])
    before.backend.noteFactsForTheNextKoloft()

    const after = aKoloftWith(tabs)
    for (const id of tabs)
      await after.backend.takeBack({ tabId: id, facts: facts.get(id), logBytesWhenKoloftLeft: 0 })
    expect(classes(after)).toEqual(['bypass', 'prompting'])
  })
})

describe('ClaudeBackend: a local tab binds once both of its start notes are on disk', () => {
  it("binds the session when claude's SessionStart is read before the shim's registration of the tab", async () => {
    const t = backendWithDirs()
    t.watch()
    t.writeHookStart()
    await new Promise((r) => setTimeout(r, 300))
    expect(t.events).toEqual([])
    t.writeShimRegistration()
    await vi.waitFor(() => expect(t.events).toEqual([[tabId, { type: 'bound', key: sessionId }]]))
  })

  // CC§1
  it('applies a start written to both files once, and a first turn read before the tab is registered only after it, in the order claude wrote them', async () => {
    const t = backendWithDirs()
    t.watch()
    t.writeHookStart()
    t.writeTurn()
    await new Promise((r) => setTimeout(r, PAST_A_STATUS_LOG_POLL_MS))
    expect(t.events).toEqual([])
    t.writeShimRegistration()
    const inOrder = [
      [tabId, { type: 'bound', key: sessionId }],
      [tabId, { type: 'prompt' }],
      [tabId, { type: 'stop', reported: undefined }]
    ]
    await vi.waitFor(() => expect(t.events).toEqual(inOrder))
    t.writePrompt()
    await vi.waitFor(() => expect(t.events).toEqual([...inOrder, [tabId, { type: 'prompt' }]]))
  })

  it('reports a tab whose claude died without an end report as exited, and takes no turn from status lines read after that, which would turn its exited mark back into a finished turn', async () => {
    const t = backendWithDirs()
    t.watch()
    t.writeShimRegistration()
    t.writeHookStart()
    t.writeTurn()
    await vi.waitFor(() => expect(t.events).toHaveLength(3), { timeout: 5000 })
    t.agentExits()
    const exited = [tabId, { type: 'exited', clean: false, sessionId }]
    expect(t.events.slice(3)).toEqual([exited])
    t.writeHookStart()
    t.writeTurn()
    await new Promise((r) => setTimeout(r, PAST_A_STATUS_LOG_POLL_MS))
    expect(t.events.slice(3)).toEqual([exited])
  })

  // PLATFORM§28
  it('binds the session when the folder watch never reports either note', async () => {
    const t = backendWithDirs()
    t.writeShimRegistration()
    t.writeHookStart()
    await new Promise((r) => setTimeout(r, NOTES_LONG_SETTLED_BEFORE_THE_WATCH_MS))
    t.watch()
    await vi.waitFor(() => expect(t.events).toEqual([[tabId, { type: 'bound', key: sessionId }]]), {
      timeout: 5000
    })
  })
})

function aTab(more: Partial<ClaudeBackendDeps> = {}) {
  const cwd = tempFolderGoneAfterTheTest('koloft-mcp-sign-in-')
  const transcript = path.join(cwd, `${sessionId}.jsonl`)
  const runtime = new SessionRuntime()
  const tracker = new SessionTracker(runtime)
  onTestFinished(() => tracker.untrack(tabId))
  const heard: string[] = []
  const t = backendWithDirs([], {
    pty: {
      get: () => ({ alive: true, cwd }),
      pidOf: () => undefined,
      clearResumeIntent: () => {}
    },
    tracker,
    sessionRebound: () => {},
    events: (id: string, event: SessionEvent) => {
      t.backend.observe(id, event)
      heard.push(event.type)
    },
    ...more
  } as unknown as Partial<ClaudeBackendDeps>)
  tracker.on('waits-no-more', ({ tabId: tab }) => t.backend.tabWaitsNoMore(tab))
  const waitsFor: (string | undefined)[] = []
  tracker.on('browser-ask', () => waitsFor.push(tracker.infoOf(tabId)?.asksInTheBrowser))
  return { ...t, cwd, transcript, runtime, tracker, heard, waitsFor }
}

// CC§2 CC§14
it.each([
  { still: 'is on the screen', screenThen: boxFor('make b'), ends: ['waiting', 'approval'] },
  { still: 'is gone from the screen, answered by a person', screenThen: [], ends: ['waiting'] }
])(
  'when the news that Claude’s own turn was stopped comes late, and the box of the helper’s ask that came up behind it $still, a tab that does not report its box ends as $ends',
  async ({ screenThen, ends }) => {
    const its = { timeout: 5000 }
    const asks = (command: string, more: object = {}): object => ({
      event: 'ask',
      ask: { tool_name: 'Bash', tool_input: { command }, ...more }
    })
    let screen = boxFor('make a')
    const t = aTab({ screenLines: async () => screen })
    const call = { type: 'tool_use', id: 'own', name: 'Bash', input: { command: 'make a' } }
    appendLive(t.transcript, human('build it', 0), said(call, 0))
    t.tracker.track(tabId, t.cwd)
    t.tracker.bindSession(tabId, t.transcript, sessionId, t.cwd)
    await vi.waitFor(() => expect(t.tracker.infoOf(tabId)?.title).toBeTruthy(), its)
    const statuses: string[] = []
    t.runtime.on('status', ({ next }) => statuses.push(next))
    t.watch()
    t.writePrompt()
    t.writeLine(asks('make a'))
    t.writeLine(asks('make b', { agent_id: 'helper-1' }))
    t.writeLine({ event: 'notify', message: 'Claude needs your permission' })
    await vi.waitFor(() => expect(statuses.at(-1)).toBe('approval'), its)
    const names = (command: string): void =>
      expect(t.backend.askNow(tabId)?.what).toMatchObject({ command })
    await vi.waitFor(() => names('make a'), its)
    const saidToWait = (): number => t.heard.filter((e) => e === 'notify').length
    const before = saidToWait()
    screen = boxFor('make b')
    await vi.waitFor(() => expect(saidToWait()).toBeGreaterThan(before), its)
    names('make b')

    statuses.length = 0
    screen = screenThen
    appendLive(t.transcript, human('[Request interrupted by user for tool use]', 0))
    await vi.waitFor(() => expect(statuses).toEqual(ends), its)
    await new Promise((r) => setTimeout(r, A_LOOK_AT_THE_SCREEN_IS_OVER_MS))
    expect(statuses).toEqual(ends)
  }
)

// CC§12 CC§14
describe('the question another session is shown to answer, of a Claude Code that does not report its box', () => {
  const its = { timeout: 5000 }
  const COMMAND = 'make a'

  async function aTabThatAsksToRunACommand() {
    let screen = boxFor(COMMAND)
    const t = aTab({
      screenLines: async () => screen,
      showsDialogsClosing: () => false
    })
    t.runtime.on('status', ({ prev }) => {
      if (prev === 'approval') t.backend.askGone(tabId, false)
    })
    const agents = { ownerOfTab: () => t.backend, everyAgent: () => [t.backend] }
    const { waitingAskOf } = askWiring({ runtime: () => t.runtime, agents: () => agents })
    const call = { type: 'tool_use', id: 'own', name: 'Bash', input: { command: COMMAND } }
    appendLive(t.transcript, human('build it', 0), said(call, 0))
    t.tracker.track(tabId, t.cwd)
    t.tracker.bindSession(tabId, t.transcript, sessionId, t.cwd)
    await vi.waitFor(() => expect(t.tracker.infoOf(tabId)?.title).toBeTruthy(), its)
    t.watch()
    t.writePrompt()
    t.writeLine({ event: 'ask', ask: { tool_name: 'Bash', tool_input: { command: COMMAND } } })
    t.writeLine({ event: 'notify', message: 'Claude needs your permission' })
    await vi.waitFor(() => expect(t.runtime.statusOf(tabId)).toBe('approval'), its)
    await vi.waitFor(() => expect(t.backend.askNow(tabId)).toBeDefined(), its)
    return {
      ...t,
      shownToOthers: () => waitingAskOf(tabId),
      theBoxIsGone: () => void (screen = [])
    }
  }

  it('is the command while the session waits on it, and none once the owner stopped it with Esc in the terminal, of which only the transcript tells', async () => {
    const t = await aTabThatAsksToRunACommand()
    expect((await t.shownToOthers())?.what).toMatchObject({ command: COMMAND })

    t.theBoxIsGone()
    appendLive(t.transcript, human('[Request interrupted by user for tool use]', 0))
    await vi.waitFor(() => expect(t.runtime.statusOf(tabId)).toBe('waiting'), its)
    expect(await t.shownToOthers()).toBeUndefined()
  })

  it('is none once a yes was typed into it, though the row still says it waits, as nothing is heard before the command is done', async () => {
    const t = await aTabThatAsksToRunACommand()
    const typed: string[] = []
    const outcome = await t.backend.answer(tabId, (await t.shownToOthers())!.id, 'yes', {
      status: () => t.runtime.statusOf(tabId),
      awaitsInput: () => t.runtime.awaitsInput(tabId),
      turnOver: () => t.runtime.turnOver(tabId),
      type: async (keys) => {
        typed.push(...keys)
        t.theBoxIsGone()
        return true
      },
      ownerTouchedSince: () => false,
      answered: () => {},
      goingIn: () => {}
    })
    expect(outcome).toEqual({ taken: 'now' })
    expect(typed).toEqual(['1'])
    expect(t.runtime.statusOf(tabId)).toBe('approval')
    expect(await t.shownToOthers()).toBeUndefined()
  })
})

// CC§8 CC§14
describe('ClaudeBackend: a tool whose MCP server asks the person to sign in in the browser', () => {
  const signInTo = (server: string): string =>
    `MCP server "${server}" needs you to sign in to use this tool. Sign in now?`
  const theSignInBox = (server: string): object => ({
    tool_name: 'AskUserQuestion',
    tool_input: {
      questions: [
        {
          question: signInTo(server),
          options: [{ label: 'Not now' }, { label: 'Sign in with browser' }]
        }
      ],
      metadata: { source: 'mcp_step_up_reauth' }
    }
  })
  const NOTES_BOX = theSignInBox('notes')
  const NOTES = 'mcp__notes__search'
  const its = { timeout: 5000 }

  const callOf = (name: string, id = name): object => ({
    type: 'tool_use',
    id,
    name,
    input: name === 'Bash' ? { command: 'ls' } : {}
  })
  const resultOf = (id: string, more: object = {}, block: object = {}): object => ({
    type: 'user',
    isSidechain: false,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content: 'text', ...block }]
    },
    ...more
  })

  async function signInPicked(ask: object, calls: object[] = [callOf(NOTES)]) {
    const t = aTab()
    const { transcript, runtime, tracker, heard } = t
    appendLive(transcript, human('look it up in my notes', 0))
    tracker.track(tabId, t.cwd)
    tracker.bindSession(tabId, transcript, sessionId, t.cwd)
    await vi.waitFor(() => expect(tracker.infoOf(tabId)?.title).toBeTruthy(), its)
    t.watch()
    t.writeLine({ event: 'prompt' })
    await vi.waitFor(() => expect(runtime.statusOf(tabId)).toBe('working'), its)

    const statuses: string[] = []
    runtime.on('status', ({ next }) => statuses.push(next))
    const toolsDone: string[] = []
    tracker.on('tool-done', ({ name }) => toolsDone.push(name))
    runtime.showDialog(tabId, true)
    t.backend.boxShows(tabId, 'answer: Sign in now? (Not now · Sign in with browser)')
    t.writeLine({ event: 'ask', ask })
    await vi.waitFor(() => expect(t.backend.askNow(tabId)).toBeDefined(), its)
    appendLive(transcript, {
      type: 'assistant',
      isSidechain: false,
      message: {
        role: 'assistant',
        content: calls,
        usage: { input_tokens: 1, output_tokens: 1 }
      }
    })
    await vi.waitFor(() => expect(tracker.infoOf(tabId)?.usage).toBeTruthy(), its)
    runtime.showDialog(tabId, false)
    t.backend.boxShows(tabId, null)
    tracker.dialogAnswered(tabId)
    expect(statuses).toEqual(['approval', 'working'])
    return {
      ...t,
      statuses,
      transcriptGets: (...lines: unknown[]) => appendLive(transcript, ...lines),
      ends: async (id: string) => {
        const before = toolsDone.length
        appendLive(transcript, resultOf(id))
        await vi.waitFor(() => expect(toolsDone.length).toBe(before + 1), its)
      },
      claudeSaysItNeedsYou: async () => {
        t.writeLine({ event: 'notify', message: 'Claude needs your permission' })
        await vi.waitFor(() => expect(heard).toContain('notify'), its)
      }
    }
  }
  type SignInPicked = Awaited<ReturnType<typeof signInPicked>>

  it.each([
    {
      end: 'the sign-in is done and the tool has its result',
      happens: (c: SignInPicked) => c.transcriptGets(resultOf(NOTES)),
      then: []
    },
    {
      end: 'the tool failed, as after "Not now"',
      happens: (c: SignInPicked) => c.transcriptGets(resultOf(NOTES, {}, { is_error: true })),
      then: []
    },
    {
      end: 'the person pressed Esc',
      happens: (c: SignInPicked) =>
        c.transcriptGets(
          resultOf(NOTES, { toolCallEnded: 'stopped_during_run' }, { is_error: true }),
          human('[Request interrupted by user for tool use]', 0)
        ),
      then: ['waiting']
    },
    {
      end: 'the turn stopped',
      happens: (c: SignInPicked) => c.writeLine({ event: 'stop' }),
      then: ['waiting']
    },
    {
      end: 'a /clear put another session in the tab',
      happens: (c: SignInPicked) =>
        c.writeLine({
          event: 'start',
          source: 'clear',
          sessionId: '5b1f2c1e-7d1c-4d0b-9a53-0c8a5f1f7a11'
        }),
      then: ['waiting']
    }
  ])(
    'waits for the person to sign in, though its turn is working again, until $end',
    async ({ happens, then }) => {
      const c = await signInPicked(NOTES_BOX)
      expect(c.waitsFor).toEqual([signInTo('notes')])
      happens(c)
      await vi.waitFor(() => expect(c.waitsFor).toEqual([signInTo('notes'), undefined]), its)
      await vi.waitFor(() => expect(c.statuses).toEqual(['approval', 'working', ...then]), its)
    }
  )

  it('still waits for the sign-in when Claude also says it needs the person, and when a command or a tool of another MCP server called beside that tool ends first', async () => {
    const c = await signInPicked(NOTES_BOX, [
      callOf(NOTES),
      callOf('Bash'),
      callOf('mcp__other__list')
    ])
    await c.claudeSaysItNeedsYou()
    await c.ends('Bash')
    await c.ends('mcp__other__list')
    expect(c.waitsFor).toEqual([signInTo('notes')])
  })

  it('still waits for the sign-in when a prompt comes in the middle of the turn, as queued words, a message of another session or the end of a background task do, until the tool that asked has its result', async () => {
    const c = await signInPicked(NOTES_BOX)
    c.heard.length = 0
    c.writeLine({ event: 'prompt' })
    await vi.waitFor(() => expect(c.heard).toContain('prompt'), its)
    expect(c.waitsFor).toEqual([signInTo('notes')])
    await c.ends(NOTES)
    expect(c.waitsFor).toEqual([signInTo('notes'), undefined])
  })

  it('still waits for the sign-in when a command beside that tool ends before Claude has written down the call that asked', async () => {
    const c = await signInPicked(NOTES_BOX, [callOf('Bash')])
    await c.ends('Bash')
    expect(c.waitsFor).toEqual([signInTo('notes')])
    c.transcriptGets(said(callOf(NOTES), 0))
    await c.ends(NOTES)
    expect(c.waitsFor).toEqual([signInTo('notes'), undefined])
  })

  it('waits no longer once the tool that asked has its result, though a tool of another MCP server still runs', async () => {
    const c = await signInPicked(NOTES_BOX, [callOf(NOTES), callOf('mcp__other__list')])
    await c.ends(NOTES)
    expect(c.waitsFor).toEqual([signInTo('notes'), undefined])
  })

  it('waits until each of two calls to the server that asked, run side by side, has its result', async () => {
    const c = await signInPicked(NOTES_BOX, [callOf(NOTES, 'first'), callOf(NOTES, 'second')])
    await c.ends('first')
    expect(c.waitsFor).toEqual([signInTo('notes')])
    await c.ends('second')
    expect(c.waitsFor).toEqual([signInTo('notes'), undefined])
  })

  it.each([
    { server: 'my notes.app', tool: 'mcp__my_notes_app__find' },
    { server: 'claude.ai Notes (EU)', tool: 'mcp__claude_ai_Notes_EU__search' }
  ])(
    'knows $tool as a tool of the server "$server", whose name Claude writes there with underscores',
    async ({ server, tool }) => {
      const c = await signInPicked(theSignInBox(server), [callOf(tool)])
      expect(c.waitsFor).toEqual([signInTo(server)])
      await c.ends(tool)
      expect(c.waitsFor).toEqual([signInTo(server), undefined])
    }
  )

  it('still waits for the sign-in to "my notes" when a tool of the server "notes" ends', async () => {
    const c = await signInPicked(theSignInBox('my notes'), [callOf(NOTES)])
    await c.ends(NOTES)
    expect(c.waitsFor).toEqual([signInTo('my notes')])
  })

  it('no longer waits, and says so, once Claude has quit in a tab that stays open', async () => {
    const c = await signInPicked(NOTES_BOX)
    c.tracker.untrack(tabId)
    expect(c.waitsFor).toEqual([signInTo('notes'), undefined])
    expect(c.tracker.infoOf(tabId)).toBeUndefined()
  })

  it('does not wait for the person in the browser after any other question', async () => {
    const other = structuredClone(NOTES_BOX) as { tool_input: { metadata?: object } }
    delete other.tool_input.metadata
    const c = await signInPicked(other)
    expect(c.waitsFor).toEqual([])
  })

  it('does not wait for the person in the browser after a sign-in a subagent asks for', async () => {
    const c = await signInPicked({ ...NOTES_BOX, agent_id: 'a1' }, [callOf('Agent')])
    expect(c.waitsFor).toEqual([])
  })

  it('never says it waits for a sign-in asked earlier in a turn that still runs when Koloft, started again, takes the tab back', async () => {
    const t = aTab()
    appendLive(t.transcript, human('look it up', 0), said(callOf(NOTES), 0), resultOf(NOTES))
    t.writeLine({ event: 'prompt' })
    t.writeLine({ event: 'ask', ask: NOTES_BOX })
    t.watch()
    await t.backend.takeBack({
      tabId,
      facts: { sessionId, transcript: t.transcript, cwd: t.cwd },
      logBytesWhenKoloftLeft: t.statusLogBytes()
    })
    expect(t.heard).toContain('asked')
    expect(t.waitsFor).toEqual([])
    expect(t.tracker.infoOf(tabId)?.asksInTheBrowser).toBeUndefined()
  })
})

describe('ClaudeBackend: a session started with -w, resumed on this Mac from the main folder', () => {
  afterEach(() => vi.restoreAllMocks())

  it('counts as working in its worktree after its tab is registered and before Claude says which session runs in it, and from then on only while that session is in the worktree', async () => {
    const repo = path.join(tempFolderGoneAfterTheTest('koloft-resumed-worktree-'), 'repo')
    seedRepo(repo)
    const tree = path.join(repo, '.claude', 'worktrees', 'w1')
    gitIn(repo, 'worktree', 'add', '-q', '-b', 'worktree-w1', tree)
    let worktreeState: object | undefined = {
      worktreePath: tree,
      worktreeName: 'w1',
      originalCwd: repo,
      worktreeBranch: 'worktree-w1'
    }
    const tracker = fakeTracker()
    tracker.list = () => {
      const info = tracker.infoOf(tabId)
      return info ? [{ ...info, tabId, title: '', cwd: repo, treeRoot: repo, alive: true }] : []
    }
    vi.spyOn(
      ClaudeBackend.prototype as unknown as { createTab(): Promise<unknown> },
      'createTab'
    ).mockResolvedValue({ ok: true, id: tabId, cwd: repo })
    const t = backendWithDirs([], {
      tracker,
      store: () => ({
        findRow: () => ({ id: sessionId, cwd: tree, worktreeState }),
        workspaceOf: () => undefined,
        onSessionStart: () => {},
        onSessionBound: () => {}
      }),
      hosts: {
        of: () => localHost(new GithubRepos({}), {} as never),
        machineOf: () => undefined
      },
      worktreesBeingPrepared: new Map()
    } as unknown as Partial<ClaudeBackendDeps>)
    t.watch()
    await expect(t.backend.resume({ sessionId, cwd: repo, mode: 'direct' })).resolves.toMatchObject(
      { ok: true }
    )

    t.writeShimRegistration()
    await vi.waitFor(() => expect(tracker.infoOf(tabId)).toMatchObject({ sessionId: '' }))
    expect(t.backend.occupantOf(tree)).not.toBeNull()

    t.writeHookStart()
    await vi.waitFor(() => expect(t.events).toEqual([[tabId, { type: 'bound', key: sessionId }]]), {
      timeout: 5000
    })
    expect(t.backend.occupantOf(tree)).toBe(sessionId)
    worktreeState = undefined
    expect(t.backend.occupantOf(tree)).toBeNull()
  })
})

// CC§13
describe('ClaudeBackend: a message one Claude Code session sent another with its own tool', () => {
  it('is passed on as sent by that session to the running tab it went to, not as taken by that tab; a tab’s prompt hook naming the session a message came from passes it on as taken by that tab; one sent to a session no running tab holds, or whose hook could not tell which session it went to, is passed on nowhere, not even to a tab whose session is not known yet', async () => {
    const passedOn: { as: string; tab: string; from: string }[] = []
    const openTabs = [
      { tabId: 'pty-not-bound-yet', sessionId: '', alive: true },
      { tabId: 'pty-starter', sessionId: 'sid-starter', alive: true }
    ]
    const t = backendWithDirs(openTabs, {
      messaged: (tab: string, from: string) => void passedOn.push({ as: 'messaged', tab, from }),
      sentItself: (tab: string, from: string) => void passedOn.push({ as: 'sentItself', tab, from })
    })
    t.watch()
    t.writeShimRegistration()
    t.writeHookStart()
    await vi.waitFor(() => expect(t.events).toEqual([[tabId, { type: 'bound', key: sessionId }]]), {
      timeout: 5000
    })
    for (const to of ['sid-nobody', '', 'sid-starter'])
      t.writeLine({ event: SENT_TO_A_SESSION_EVENT, [TO_SESSION_FIELD]: to })
    t.writeLine({ event: 'prompt', [FROM_SESSION_FIELD]: 'sid-starter' })
    await vi.waitFor(
      () =>
        expect(passedOn).toEqual([
          { as: 'sentItself', tab: 'pty-starter', from: sessionId },
          { as: 'messaged', tab: tabId, from: 'sid-starter' }
        ]),
      { timeout: 5000 }
    )
  })
})

describe('ClaudeBackend: resuming a session on a remote machine that ran in a worktree there', () => {
  const SID = '0d7c1f40-1a5e-4b8e-9a51-6f0d2c3e4b5a'
  const TREE = '/srv/repo/.claude/worktrees/w1'
  const NOT_HALF_MADE = { code: 1, stdout: Buffer.from(''), stderr: '' }

  const NOBODY_ELSE = { cwd: '/srv/elsewhere', treeRoot: '/srv/elsewhere', alive: false }

  const wantsASignIn = async (): Promise<boolean> => {
    throw new WantsSignIn(WANTS_A_SIGN_IN.stderr)
  }

  const isFull = async (): Promise<boolean> => {
    throw new ConnectionIsFull()
  }

  interface ItsMachine {
    lookForItsFolder?: () => Promise<boolean>
    ranInAWorktree?: boolean
    sh?: { code: number; stdout: Buffer; stderr: string }
  }

  const planWith = (
    other: { cwd: string; treeRoot: string; alive: boolean },
    itsMachine?: ItsMachine
  ) => backendWith(other, itsMachine).resumePlan(SID)

  function backendWith(
    other: { cwd: string; treeRoot: string; alive: boolean },
    {
      lookForItsFolder = async () => true,
      ranInAWorktree = true,
      sh = NOT_HALF_MADE
    }: ItsMachine = {}
  ): ClaudeBackend {
    const backend: ClaudeBackend = new ClaudeBackend({
      tracker: {
        list: () => [
          {
            tabId: 'other-tab',
            sessionId: 'other-session',
            title: 'Other session at work',
            remote: { host: 'lab' },
            ...other
          }
        ],
        remoteOf: () => undefined
      },
      resumeProbes: { occupantOf: (dir: string) => backend.occupantOf(dir) },
      store: () => ({
        findRow: (id: string) =>
          id === SID
            ? {
                id: SID,
                cwd: ranInAWorktree ? TREE : '/srv/repo',
                worktreeState: ranInAWorktree
                  ? {
                      worktreePath: TREE,
                      worktreeName: 'w1',
                      originalCwd: '/srv/repo',
                      worktreeBranch: 'worktree-w1'
                    }
                  : undefined
              }
            : undefined,
        workspaceOf: () => 'ssh://lab/srv/repo',
        bucketDirOf: () => undefined
      }),
      hosts: {
        of: () => ({
          dirExists: () => lookForItsFolder().catch(() => false),
          dirExistsOrThrow: lookForItsFolder,
          keyed: (p: string) => `ssh://lab${p}`
        }),
        machineOf: () => ({
          name: 'lab',
          sh: async () => sh
        })
      },
      machines: { connected: () => true, alive: () => new Set() },
      worktreesBeingPrepared: new Map()
    } as unknown as ClaudeBackendDeps)
    return backend
  }

  it('says to sign in first, when the session ran in a worktree and the machine wants a sign-in, instead of opening a tab, says the machine cannot be reached when it is down, and that too many tabs share its connection when that one is full; a session that ran in no worktree opens its tab, which asks for the sign-in', async () => {
    const down = async (): Promise<boolean> => {
      throw new Error('ssh: connect to host lab port 22: Operation timed out')
    }
    expect(await planWith(NOBODY_ELSE, { lookForItsFolder: wantsASignIn })).toEqual({
      action: 'unavailable',
      reason: 'sign-in-first'
    })
    expect(await planWith(NOBODY_ELSE, { lookForItsFolder: down })).toEqual({
      action: 'unavailable',
      reason: 'unreachable'
    })
    expect(await planWith(NOBODY_ELSE, { lookForItsFolder: isFull })).toEqual({
      action: 'unavailable',
      reason: 'connection-full'
    })
    expect(
      await planWith(NOBODY_ELSE, { lookForItsFolder: wantsASignIn, ranInAWorktree: false })
    ).toMatchObject({ action: 'direct', cwd: '/srv/repo' })
  })

  const OPENED_AGAIN = [
    { does: 'restarting it', cwd: TREE, mode: undefined },
    { does: 'making its worktree again', cwd: '/srv/repo', mode: 'rebuild' as const }
  ]

  it.each(OPENED_AGAIN)(
    '$does on a machine whose shared connection is full opens no tab and says that too many tabs share one connection, as something that waits for the machine',
    async ({ cwd, mode }) => {
      const backend = backendWith(NOBODY_ELSE, {
        lookForItsFolder: isFull,
        sh: { ...SHARED_CONNECTION_IS_FULL, stdout: Buffer.from('') }
      })
      const opensATab = vi
        .spyOn(backend, 'createTab')
        .mockResolvedValue({ ok: true, id: 'pty-opened', cwd: '/srv/repo' })

      expect(await backend.resume({ sessionId: SID, cwd: `ssh://lab${cwd}`, mode })).toEqual({
        ok: false,
        code: 'backend',
        message: CONNECTION_FULL_NOTICE,
        outOfReach: true
      })
      expect(opensATab).not.toHaveBeenCalled()
    }
  )

  it.each(OPENED_AGAIN)(
    '$does on a machine that wants a sign-in, where nobody can see whether the worktree is still there, opens no tab, which would run in the main checkout once signed in if it is gone, and says to sign in first',
    async ({ cwd, mode }) => {
      const backend = backendWith(NOBODY_ELSE, {
        lookForItsFolder: wantsASignIn,
        sh: { ...WANTS_A_SIGN_IN, stdout: Buffer.from('') }
      })
      const opensATab = vi
        .spyOn(backend, 'createTab')
        .mockResolvedValue({ ok: true, id: 'pty-opened', cwd: '/srv/repo' })

      const resumed = await backend.resume({ sessionId: SID, cwd: `ssh://lab${cwd}`, mode })

      expect(opensATab).not.toHaveBeenCalled()
      expect(resumed).toMatchObject({
        ok: false,
        message: expect.stringMatching(
          /^Sign in to .+ first: start a new Claude Code or Codex session there/
        )
      })
    }
  )

  it('asks where to resume while another Claude Code tab there works in the worktree, also after it moved into a subfolder of it, and not once its tab has exited', async () => {
    await expect(planWith({ cwd: TREE, treeRoot: TREE, alive: true })).resolves.toMatchObject({
      action: 'dialog',
      occupiedBy: 'Other session at work'
    })
    await expect(
      planWith({ cwd: `${TREE}/src`, treeRoot: TREE, alive: true })
    ).resolves.toMatchObject({ action: 'dialog', occupiedBy: 'Other session at work' })
    await expect(
      planWith({ cwd: `${TREE}/src`, treeRoot: TREE, alive: false })
    ).resolves.toMatchObject({ action: 'direct' })
  })
})

// ADR-0044
describe('ClaudeBackend: opening again a tab on a machine whose claude went on to another conversation while Koloft was closed', () => {
  const HELD = STILL_RUNNING_THERE
  const HOLDS_NOW = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
  const IN_BETWEEN = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  const TREE = '/srv/repo/.claude/worktrees/gone'
  const DOES_NOT_ANSWER = 'ssh: connect to host devbox port 22: Operation timed out'
  const WANTS_A_PASSWORD = 'dev@devbox: Permission denied (publickey,password).'

  function koloftOpenedAgain(world: World) {
    const link = {
      ...{ says: '', listsIt: true, looksInTime: true, ranInAWorktree: false },
      ...{ stillRuns: true, copiesItsLog: () => {}, saysWhatItsLogEndsWith: 0 as number | null },
      ...{ andSshSays: '', runsInTheTmuxOf: HOLDS_NOW }
    }
    const asked: string[] = []
    const events: unknown[] = []
    const heard = (what: unknown): void => void events.push(what)
    const conversationsOfTheTab: string[] = []
    let remote: RemoteTab | undefined
    const { started, pty } = recordingPty('pty-a')
    const alive = (): ReadonlySet<string> => new Set(link.says || !link.listsIt ? [] : [HOLDS_NOW])
    const { run } = recordingSsh((cmd) => {
      asked.push(cmd)
      if (link.says) return { code: 255, stderr: link.says }
      if (cmd.includes('list-panes -a'))
        return { stdout: Buffer.from(link.stillRuns ? link.runsInTheTmuxOf : '') }
      if (cmd.includes(STATUS_LOG_SUFFIX))
        return { code: link.saysWhatItsLogEndsWith, stderr: link.andSshSays }
      return cmd.includes(TREE) ? { code: 1 } : {}
    })
    const backend = claudeBackendIn(
      world,
      {
        ...(pty as object),
        get: (id: string) => (remote && id === 'pty-a' ? { alive: true } : undefined)
      },
      {
        machine: { run, alive },
        machines: {
          alive,
          connected: () => !link.says,
          hooksPulledFromNowOn: async () => {
            if (link.looksInTime) link.copiesItsLog()
            return link.looksInTime
          }
        },
        remoteTargets: () => [{ host: MACHINE, paths: [] }],
        messages: { sessionOfTab: () => undefined } as unknown as ClaudeBackendDeps['messages'],
        events: (_id: string, event: SessionEvent) => heard(event.type),
        store: {
          findRow: () =>
            link.ranInAWorktree
              ? { worktreeState: { worktreePath: TREE, worktreeBranch: 'worktree-gone' } }
              : undefined,
          onSessionStart: () => {},
          onSessionBound: () => {},
          dropOwnership: () => heard('its row let go'),
          workspaceOf: () => undefined,
          isMember: () => true,
          isListedWorkspace: () => false
        } as unknown as ReturnType<ClaudeBackendDeps['store']>,
        tracker: {
          track: (_id: string, _cwd: string, tracking?: RemoteTab) => void (remote = tracking),
          bindSession: (_id: string, _transcript: string, sid: string) =>
            void conversationsOfTheTab.push(sid),
          list: () =>
            remote
              ? [{ tabId: 'pty-a', alive: true, sessionId: conversationsOfTheTab.at(-1) }]
              : [],
          theTurnOpenAtTheCatchUpGoesOn: () => {},
          noteWhenItStopped: () => {},
          noteWhenItWasAsked: () => {},
          setRemoteTmuxName: (_id: string, tmuxName: string) => {
            if (remote) remote = { ...remote, tmuxName }
          },
          infoOf: () => ({
            sessionId: conversationsOfTheTab.at(-1),
            jsonlPath: path.join(world.home, `${conversationsOfTheTab.at(-1)}.jsonl`)
          }),
          remoteOf: () => remote,
          aliveTabFor: (sid: string) => (conversationsOfTheTab.at(-1) === sid ? 'pty-a' : null)
        } as unknown as Partial<ClaudeBackendDeps['tracker']>
      }
    )
    const opensTheRowItHeld = (mode?: 'rebuild') =>
      backend.resume({ sessionId: HELD, cwd: ON_THE_MACHINE, mode, agentStartedUnder: 'pty-gone' })
    const itsScripts = (): string => filesUnder(path.join(world.userData, 'remote', 'tabs'))
    return {
      ...{ backend, link, asked, events, started },
      ...{ conversationsOfTheTab, opensTheRowItHeld, itsScripts }
    }
  }

  it('attaches to the claude that still runs, also when the machine’s hook lines do not tell where it went, and starts none on the conversation the tab held', async () => {
    const world = makeWorld()
    try {
      const { started, conversationsOfTheTab, opensTheRowItHeld, itsScripts } =
        koloftOpenedAgain(world)
      expect(await opensTheRowItHeld()).toMatchObject({ ok: true, id: 'pty-a' })
      expect(conversationsOfTheTab).toEqual([HELD, HOLDS_NOW])
      expect(started).toHaveLength(1)
      expect(itsScripts()).toContain(tmuxSessionName(HOLDS_NOW))
      expect(itsScripts() + started[0].typedLine).not.toContain(HELD)
    } finally {
      await world.gone()
    }
  })

  it('answers a second try that comes when the tab is already back with that tab, and starts no claude on the conversation the tab held', async () => {
    const world = makeWorld()
    try {
      const { started, conversationsOfTheTab, opensTheRowItHeld } = koloftOpenedAgain(world)
      await opensTheRowItHeld()
      expect(await opensTheRowItHeld()).toMatchObject({ ok: true, id: 'pty-a', movedTo: HOLDS_NOW })
      expect(started).toHaveLength(1)
      expect(conversationsOfTheTab).toEqual([HELD, HOLDS_NOW])
    } finally {
      await world.gone()
    }
  })

  it.each([
    { how: 'does not answer which conversation that is', away: { says: DOES_NOT_ANSWER } },
    { how: 'does not say how its log ends', away: { saysWhatItsLogEndsWith: null } },
    { how: 'fails to say how its log ends', away: { saysWhatItsLogEndsWith: 255 } },
    {
      how: 'is slow: it says which one, but no new look at it ends in time',
      away: { looksInTime: false }
    }
  ])(
    'opens nothing while the machine $how, and says it is out of reach; the next try, with the machine well again, comes back on the claude that still runs',
    async ({ away }) => {
      const world = makeWorld()
      try {
        const { link, started, conversationsOfTheTab, opensTheRowItHeld } = koloftOpenedAgain(world)
        Object.assign(link, away)
        expect(await opensTheRowItHeld()).toMatchObject({ ok: false, outOfReach: true })
        expect(started).toEqual([])
        expect(conversationsOfTheTab).toEqual([])
        Object.assign(link, {
          ...{ says: '', listsIt: true, looksInTime: true, saysWhatItsLogEndsWith: 0 }
        })
        expect(await opensTheRowItHeld()).toMatchObject({ ok: true })
        expect(conversationsOfTheTab).toEqual([HELD, HOLDS_NOW])
      } finally {
        await world.gone()
      }
    }
  )

  // PLATFORM§33
  it.each([
    {
      how: 'has no room left for the question how its log ends, and turns a login of its own down, opens nothing yet and says that too many tabs share one connection',
      code: SHARED_CONNECTION_IS_FULL.code,
      andSshSays: SHARED_CONNECTION_IS_FULL.stderr,
      answer: { ok: false, message: CONNECTION_FULL_NOTICE, outOfReach: true }
    },
    {
      how: 'has no room left for that question, but answers it over a login of its own, comes back on the claude that still runs',
      code: 0,
      andSshSays:
        'mux_client_request_session: session request failed: Session open refused by peer',
      answer: { ok: true, movedTo: HOLDS_NOW }
    }
  ])('a machine whose shared connection $how', async ({ code, andSshSays, answer }) => {
    const world = makeWorld()
    try {
      const { link, started, opensTheRowItHeld } = koloftOpenedAgain(world)
      Object.assign(link, { saysWhatItsLogEndsWith: code, andSshSays })
      expect(await opensTheRowItHeld()).toMatchObject(answer)
      expect(started).toHaveLength(answer.ok ? 1 : 0)
    } finally {
      await world.gone()
    }
  })

  it('opens the tab of a machine that wants a password first, on the conversation it held, with a script that asks the machine itself where the claude went', async () => {
    const world = makeWorld()
    try {
      const { link, opensTheRowItHeld, itsScripts } = koloftOpenedAgain(world)
      link.says = WANTS_A_PASSWORD
      expect(await opensTheRowItHeld()).toMatchObject({ ok: true, id: 'pty-a' })
      expect(itsScripts()).toContain(tmuxSessionName(HELD))
      expect(itsScripts()).toContain('/pty-gone')
    } finally {
      await world.gone()
    }
  })

  // ADR-0044
  it.each([
    { how: 'when it came back on the claude that still runs', says: '', joins: false },
    {
      how: 'when the machine wanted a password first, so Koloft could not ask it anything',
      says: WANTS_A_PASSWORD,
      joins: false
    },
    {
      how: 'when the password typed in another tab let Koloft find its claude before its own terminal got there',
      says: WANTS_A_PASSWORD,
      joins: true
    }
  ])(
    'closing the tab tells the machine which tab started its claude, so that one is ended, $how',
    async ({ says, joins }) => {
      const world = makeWorld()
      try {
        const { backend, link, asked, conversationsOfTheTab, opensTheRowItHeld } =
          koloftOpenedAgain(world)
        link.says = says
        expect(await opensTheRowItHeld()).toMatchObject({ ok: true, id: 'pty-a' })
        if (joins) {
          link.says = ''
          backend.mirrorPulled(MACHINE)
          await vi.waitFor(() => expect(conversationsOfTheTab).toEqual([HELD, HOLDS_NOW]))
        }
        backend.stop('pty-a')
        const ends = asked.filter((cmd) => cmd.includes('kill-session'))
        expect(ends).toEqual([expect.stringContaining("set -- 'pty-a' 'pty-gone'\n")])
      } finally {
        await world.gone()
      }
    }
  )

  const goesThroughThemAllIn = (world: World) => (): void =>
    fs.writeFileSync(
      logOfTheClaudeStillRunningThere(world),
      [HELD, IN_BETWEEN, HOLDS_NOW]
        .map((sid, i) =>
          lastRun('start', sid, { source: i ? 'clear' : 'startup', tmux: `k-${sid}` })
        )
        .map((line) => `${JSON.stringify(line)}\n`)
        .join('')
    )

  it('waits for a new copy of the machine’s reports, so the tab passes through each conversation in between', async () => {
    const world = makeWorld()
    try {
      const { link, conversationsOfTheTab, opensTheRowItHeld } = koloftOpenedAgain(world)
      link.copiesItsLog = goesThroughThemAllIn(world)
      expect(await opensTheRowItHeld()).toMatchObject({ ok: true })
      expect(conversationsOfTheTab).toEqual([HELD, IN_BETWEEN, HOLDS_NOW])
    } finally {
      await world.gone()
    }
  })

  it.each([
    {
      how: 'passes through each conversation to the one that runs, hears it, and goes on naming the tab the claude was started under',
      stillRuns: true
    },
    { how: 'takes up nothing when that claude is gone by then', stillRuns: false }
  ])(
    'once the password is in and the machine’s reports are copied, the tab $how',
    async ({ stillRuns }) => {
      const world = makeWorld()
      try {
        const { backend, link, asked, events, conversationsOfTheTab, opensTheRowItHeld } =
          koloftOpenedAgain(world)
        link.says = WANTS_A_PASSWORD
        await opensTheRowItHeld()
        backend.watchRemoteHookMirrors()
        asked.length = 0
        Object.assign(link, { says: '', stillRuns })
        goesThroughThemAllIn(world)()
        backend.mirrorPulled(MACHINE)
        await vi.waitFor(() => expect(asked.join()).toContain('list-panes -a'), { timeout: 5000 })
        const itsTurnEnds = lastRun('stop', HOLDS_NOW, { tmux: tmuxSessionName(HOLDS_NOW) })
        if (stillRuns)
          await vi.waitFor(() => expect(conversationsOfTheTab).toContain(HOLDS_NOW), {
            timeout: 5000
          })
        fs.appendFileSync(
          logOfTheClaudeStillRunningThere(world),
          `${JSON.stringify(itsTurnEnds)}\n`
        )
        backend.mirrorPulled(MACHINE)
        if (stillRuns) await vi.waitFor(() => expect(events).toContain('stop'), { timeout: 5000 })
        else await new Promise((r) => setTimeout(r, A_MIRROR_POLL_GOES_BY_MS))
        expect(conversationsOfTheTab).toEqual(stillRuns ? [HELD, IN_BETWEEN, HOLDS_NOW] : [])
        expect(events.includes('stop')).toBe(stillRuns)
        expect(events).not.toContain('its row let go')
        expect(agentStartedUnder('pty-a', 'pty-gone')).toBe(stillRuns ? 'pty-gone' : 'pty-a')
      } finally {
        await world.gone()
      }
    }
  )

  // CC§5 ADR-0044
  it('once the password is in, a tab whose claude moved its conversation to a new id by itself while Koloft was closed follows it, and its tmux session on the machine gets the new id’s name', async () => {
    const world = makeWorld()
    try {
      const { backend, link, asked, conversationsOfTheTab, opensTheRowItHeld } =
        koloftOpenedAgain(world)
      Object.assign(link, { says: WANTS_A_PASSWORD, runsInTheTmuxOf: HELD })
      const transcript = (sid: string, ...records: object[]): void =>
        fs.writeFileSync(
          path.join(world.home, `${sid}.jsonl`),
          records.map((r) => `${JSON.stringify(r)}\n`).join('')
        )
      transcript(HELD, { type: 'continued-in', continuedInSessionId: HOLDS_NOW })
      transcript(HOLDS_NOW, { type: 'user', sessionId: HOLDS_NOW })
      fs.writeFileSync(
        logOfTheClaudeStillRunningThere(world),
        [
          lastRun('start', HELD, { source: 'startup', tmux: tmuxSessionName(HELD) }),
          lastRun('prompt', HOLDS_NOW, { tmux: '' }),
          lastRun('stop', HOLDS_NOW, { tmux: '' })
        ]
          .map((line) => `${JSON.stringify(line)}\n`)
          .join('')
      )
      await opensTheRowItHeld()
      backend.watchRemoteHookMirrors()
      link.says = ''
      backend.mirrorPulled(MACHINE)
      await vi.waitFor(() => expect(conversationsOfTheTab).toContain(HELD), { timeout: 5000 })
      backend.mirrorPulled(MACHINE)
      await vi.waitFor(() => expect(conversationsOfTheTab).toEqual([HELD, HOLDS_NOW]), {
        timeout: 5000
      })
      expect(asked.filter((cmd) => cmd.includes('rename-session'))).toEqual([
        expect.stringContaining(
          `rename-session -t ${tmuxSessionName(HELD)} ${tmuxSessionName(HOLDS_NOW)}`
        )
      ])
    } finally {
      await world.gone()
    }
  })

  it('does not make the deleted worktree of the conversation it held again when the claude went on to another one', async () => {
    const world = makeWorld()
    try {
      const { link, asked, conversationsOfTheTab, opensTheRowItHeld } = koloftOpenedAgain(world)
      link.ranInAWorktree = true
      expect(await opensTheRowItHeld('rebuild')).toMatchObject({ ok: true, movedTo: HOLDS_NOW })
      expect(conversationsOfTheTab).toEqual([HELD, HOLDS_NOW])
      expect(asked.filter((cmd) => cmd.includes(TREE))).toEqual([])
    } finally {
      await world.gone()
    }
  })

  // CC§5
  it.each([
    {
      how: 'whose log here ends before the last move ends on the conversation the machine names, and hears what it does there',
      log: [HELD, IN_BETWEEN],
      goesOnUnder: undefined,
      goesThrough: [HELD, HOLDS_NOW]
    },
    {
      how: 'whose log here shows the conversation the machine names went on under a new id stays on that one',
      log: [HELD, HOLDS_NOW],
      goesOnUnder: IN_BETWEEN,
      goesThrough: [HELD, HOLDS_NOW, IN_BETWEEN]
    }
  ])('a tab $how', async ({ log, goesOnUnder, goesThrough }) => {
    const world = makeWorld()
    try {
      const { backend, events, conversationsOfTheTab, opensTheRowItHeld } = koloftOpenedAgain(world)
      const itsLog = logOfTheClaudeStillRunningThere(world)
      const writes = (event: string, sid: string, more: object = {}): void =>
        fs.appendFileSync(
          itsLog,
          `${JSON.stringify(lastRun(event, sid, { tmux: tmuxSessionName(sid), ...more }))}\n`
        )
      log.forEach((sid, i) => writes('start', sid, { source: i ? 'clear' : 'startup' }))
      if (goesOnUnder) {
        fs.writeFileSync(
          path.join(world.home, `${HOLDS_NOW}.jsonl`),
          `${JSON.stringify({ type: 'continued-in', continuedInSessionId: goesOnUnder })}\n`
        )
        fs.writeFileSync(path.join(world.home, `${goesOnUnder}.jsonl`), '{}\n')
        writes('prompt', goesOnUnder, { tmux: '' })
      }
      expect(await opensTheRowItHeld()).toMatchObject({ ok: true })
      expect(conversationsOfTheTab).toEqual(goesThrough)
      backend.watchRemoteHookMirrors()
      if (goesOnUnder) writes('stop', goesOnUnder, { tmux: '' })
      else {
        const nameItHadThen = {
          tmux: tmuxSessionName(IN_BETWEEN),
          tmuxNow: tmuxSessionName(HOLDS_NOW)
        }
        writes('start', HOLDS_NOW, { source: 'clear', ...nameItHadThen })
        writes('prompt', HOLDS_NOW)
        writes('stop', HOLDS_NOW)
      }
      await vi.waitFor(() => expect(events).toContain('stop'), { timeout: 5000 })
      expect(conversationsOfTheTab).toEqual(goesThrough)
      expect(events).not.toContain('its row let go')
    } finally {
      await world.gone()
    }
  })
})

// CC§11
describe('ClaudeBackend: resuming a remote session that a claude Koloft did not start still runs on the machine', () => {
  const SID = '5a2e9c10-3b4d-4f6e-8a7b-1c2d3e4f5a6b'
  const startedOutsideKoloft = `${JSON.stringify({ sessionId: SID, procStart: '157478034' })}\u0000157478034\u0000`

  const startedBeforeTheClear = `${JSON.stringify({ sessionId: SID, procStart: '157478034', tmux: 'k-424b6fd0-a45c-489b-a221-8346f11d37ed:@0.%0' })}\u0000157478034\u0000`
  const NO_ANSWER = null

  function backendWith(
    machine: { connected: boolean; koloftsTmuxLives: boolean },
    claudesThere: () => string | typeof NO_ANSWER = () => startedOutsideKoloft
  ) {
    const aliveTabFor = vi.fn((_sessionId: string): string | null => null)
    const asked = vi.fn(async () => {
      const claudes = claudesThere()
      return { code: claudes === NO_ANSWER ? null : 0, stdout: Buffer.from(claudes ?? '') }
    })
    const userData = tempFolderGoneAfterTheTest('koloft-backend-closed-')
    const backend = new ClaudeBackend({
      pty: { kill: () => {} },
      userData: () => userData,
      tracker: {
        list: () => [],
        aliveTabFor,
        infoOf: (id: string) => (id === tabId ? { sessionId: SID } : undefined),
        remoteOf: (id: string) =>
          id === tabId ? { host: 'lab', tmuxName: tmuxSessionName(SID) } : undefined,
        untrack: () => {}
      },
      store: () => ({
        findRow: (id: string) => (id === SID ? { id: SID, cwd: '/srv/repo' } : undefined),
        workspaceOf: () => 'ssh://lab/srv/repo',
        bucketDirOf: () => undefined
      }),
      hosts: {
        of: () => ({ keyed: (p: string) => `ssh://lab${p}` }),
        machine: () => ({ tmux: { end: async () => undefined } }),
        machineOf: () => ({ name: 'lab', sh: asked })
      },
      machines: {
        pokeNow: () => {},
        connected: () => machine.connected,
        alive: () => new Set(machine.koloftsTmuxLives ? [SID] : [])
      }
    } as unknown as ClaudeBackendDeps)
    return { backend, asked, aliveTabFor }
  }

  function planWith(machine: { connected: boolean; koloftsTmuxLives: boolean }) {
    const { backend, asked } = backendWith(machine)
    return { plan: backend.resumePlan(SID), asked }
  }

  function clickedRightAfterItsTabClosed(
    claudesThere: (msAfterTheClose: number) => string | typeof NO_ANSWER
  ) {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    const closedAt = Date.now()
    const { backend, aliveTabFor } = backendWith({ connected: true, koloftsTmuxLives: false }, () =>
      claudesThere(Date.now() - closedAt)
    )
    backend.stop(tabId)
    const answered = vi.fn()
    void backend.resumePlan(SID).then(answered)
    const opensInAnotherTab = (): void =>
      void aliveTabFor.mockImplementation((id) => (id === SID ? 'pty-another' : null))
    return { answered, opensInAnotherTab }
  }

  it('is refused at once as still running, as on this Mac, when Koloft did not just close its tab', async () => {
    const { plan, asked } = planWith({ connected: true, koloftsTmuxLives: false })
    await expect(plan).resolves.toEqual({ action: 'unavailable', reason: 'running' })
    expect(asked).toHaveBeenCalledTimes(1)
  })

  it('clicked right after a /clear and closing its tab, waits for the claude there to exit and then resumes', async () => {
    const exitsAfterMs = 2500
    const { answered } = clickedRightAfterItsTabClosed((ms) =>
      ms < exitsAfterMs ? startedBeforeTheClear : ''
    )
    await vi.advanceTimersByTimeAsync(exitsAfterMs - 1)
    expect(answered).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(OLD_CLAUDE_GOES_WITHIN_MS)
    expect(answered).toHaveBeenCalledWith(expect.objectContaining({ action: 'direct' }))
  })

  it.each<{ when: string; claudesThere: (ms: number) => string | typeof NO_ANSWER }>([
    { when: 'that claude never exits', claudesThere: () => startedBeforeTheClear },
    {
      when: 'the machine stops answering before that claude is seen to exit',
      claudesThere: (ms) => (ms < 1000 ? startedBeforeTheClear : NO_ANSWER)
    }
  ])(
    'clicked right after its tab closed, is refused in the end when $when',
    async ({ claudesThere }) => {
      const { answered } = clickedRightAfterItsTabClosed(claudesThere)
      await vi.advanceTimersByTimeAsync(OLD_CLAUDE_GOES_WITHIN_MS)
      expect(answered).toHaveBeenCalledWith({ action: 'unavailable', reason: 'running' })
    }
  )

  it('clicked right after its tab closed, goes on at once when the machine has not answered at all, so the resume itself says why', async () => {
    const { answered } = clickedRightAfterItsTabClosed(() => NO_ANSWER)
    await vi.advanceTimersByTimeAsync(0)
    expect(answered).toHaveBeenCalledWith(expect.objectContaining({ action: 'direct' }))
  })

  it('does not open a second tab when the session was opened another way while the click waited for the old claude to exit', async () => {
    const exitsAfterMs = 2500
    const { answered, opensInAnotherTab } = clickedRightAfterItsTabClosed((ms) =>
      ms < exitsAfterMs ? startedBeforeTheClear : ''
    )
    await vi.advanceTimersByTimeAsync(exitsAfterMs)
    expect(answered).not.toHaveBeenCalled()
    opensInAnotherTab()
    await vi.advanceTimersByTimeAsync(OLD_CLAUDE_GOES_WITHIN_MS)
    expect(answered).toHaveBeenCalledWith({ action: 'unavailable', reason: 'running' })
  })

  it('resumes into Koloft’s own tmux for it when that still runs there, without asking the machine', async () => {
    const { plan, asked } = planWith({ connected: true, koloftsTmuxLives: true })
    await expect(plan).resolves.toMatchObject({ action: 'direct' })
    expect(asked).not.toHaveBeenCalled()
  })

  it('does not wait on a machine Koloft is not connected to, whose resume fails on its own', async () => {
    const { plan, asked } = planWith({ connected: false, koloftsTmuxLives: false })
    await expect(plan).resolves.toMatchObject({ action: 'direct' })
    expect(asked).not.toHaveBeenCalled()
  })
})

describe('ClaudeBackend: Force Close of a session still running on a machine with no tab', () => {
  const SID = '7b1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f'

  function backendWhoseMachineEnds(problem: string | undefined | Error) {
    const end = vi.fn(async (_name: string, _tabId?: string) => {
      if (problem instanceof Error) throw problem
      return problem
    })
    const error = vi.fn()
    const backend = new ClaudeBackend({
      store: () => ({ findRow: () => undefined }),
      hosts: { machine: () => ({ name: 'devbox', tmux: { end } }) },
      machines: { pokeNow: () => {} },
      error
    } as unknown as ClaudeBackendDeps)
    return { backend, end, error }
  }

  it('when the machine will not stop it, shows the owner why, naming the machine and the problem, and answers that the owner was told', async () => {
    const { backend, end, error } = backendWhoseMachineEnds('ssh exited with 255')

    const told = await backend.endOnTheMachine('devbox', SID)

    expect(told).toBe(true)
    expect(end.mock.calls[0][0]).toBe(`k-${SID}`)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('on devbox: ssh exited with 255'))
  })

  it('when it stops there, shows the owner nothing and answers that nobody was told anything', async () => {
    const { backend, end, error } = backendWhoseMachineEnds(undefined)

    const told = await backend.endOnTheMachine('devbox', SID)

    expect(told).toBe(false)
    expect(end.mock.calls[0][0]).toBe(`k-${SID}`)
    expect(error).not.toHaveBeenCalled()
  })

  it('when reaching the machine fails, shows the owner that failure and answers that the owner was told', async () => {
    const { backend, error } = backendWhoseMachineEnds(
      new Error('ssh: connect to host devbox: Connection refused')
    )

    const told = await backend.endOnTheMachine('devbox', SID)

    expect(told).toBe(true)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Connection refused'))
  })
})

describe('ClaudeBackend: the resume check before a restart', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function writeTranscript(file: string, reply: string, extraBytes = 0): void {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const lines = [human(`what happened? ${'x'.repeat(extraBytes)}`, 1), said(text(reply), 2)]
    fs.writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
  }

  function sessionWith(where: {
    listed?: string
    tab?: { jsonlPath: string; alive: boolean }
    workspace?: string
    userData?: string
  }): ClaudeBackend {
    return new ClaudeBackend({
      tracker: {
        list: () => (where.tab ? [{ tabId: 'pty-tracked', sessionId, ...where.tab }] : []),
        remoteOf: () => undefined,
        turnsOf: () => undefined,
        turnsInOrderOf: () => undefined
      },
      store: () => ({
        transcriptFileOf: (key: string) => (key === sessionId ? where.listed : undefined),
        workspaceOf: (key: string) => (key === sessionId ? where.workspace : undefined)
      }),
      userData: () => where.userData
    } as unknown as ClaudeBackendDeps)
  }

  const lastReply = async (backend: ClaudeBackend): Promise<string[]> =>
    (await backend.turns(sessionId, 1)).map((t) => t.reply)

  it('reads the transcript the session list found, for the resume check and for the last turns, without listing a single project folder', async () => {
    const dir = tempFolderGoneAfterTheTest('koloft-backend-listed-')
    const listed = path.join(dir, '-srv-repo', `${sessionId}.jsonl`)
    writeTranscript(listed, 'from the listed copy')
    const backend = sessionWith({ listed })
    const listedFolders = vi.spyOn(fs, 'readdirSync')

    expect(backend.transcriptExists(sessionId)).toBe(true)
    expect(await lastReply(backend)).toEqual(['from the listed copy'])
    const [turn] = await backend.turnsInOrder(sessionId, 1)
    expect(turn.lines.map((l) => l.who)).toEqual(['owner', 'assistant'])
    expect(listedFolders).not.toHaveBeenCalled()
  })

  it('a session whose claude still runs in a tab answers from the transcript its hook named, without listing a single project folder', () => {
    const dir = tempFolderGoneAfterTheTest('koloft-backend-tracked-')
    const jsonlPath = path.join(dir, '-srv-repo', `${sessionId}.jsonl`)
    writeTranscript(jsonlPath, 'from the tracked copy')
    const backend = sessionWith({ tab: { jsonlPath, alive: true } })
    const listedFolders = vi.spyOn(fs, 'readdirSync')

    expect(backend.transcriptExists(sessionId)).toBe(true)
    expect(listedFolders).not.toHaveBeenCalled()
  })

  // CC§2
  it('a session whose claude still runs in a tab reads its last turns from the transcript its hook named, not from an older copy the session list still points at, without listing a single project folder', async () => {
    const dir = tempFolderGoneAfterTheTest('koloft-backend-tracked-moved-')
    const listed = path.join(dir, '-srv-repo', `${sessionId}.jsonl`)
    const jsonlPath = path.join(dir, '-srv-repo--claude-worktrees-w1', `${sessionId}.jsonl`)
    writeTranscript(listed, 'from the copy left behind')
    writeTranscript(jsonlPath, 'from the copy the tab wrote')
    const backend = sessionWith({ listed, tab: { jsonlPath, alive: true } })
    const listedFolders = vi.spyOn(fs, 'readdirSync')

    expect(backend.transcriptExists(sessionId)).toBe(true)
    expect(await lastReply(backend)).toEqual(['from the copy the tab wrote'])
    expect(listedFolders).not.toHaveBeenCalled()
  })

  // CC§2
  it('a tab whose claude has exited does not hold on to its old transcript: the copy the session list found is read, without listing a single project folder', async () => {
    const dir = tempFolderGoneAfterTheTest('koloft-backend-exited-')
    const jsonlPath = path.join(dir, '-srv-repo', `${sessionId}.jsonl`)
    const listed = path.join(dir, '-srv-repo--claude-worktrees-w1', `${sessionId}.jsonl`)
    writeTranscript(jsonlPath, 'from the copy the exited tab wrote')
    writeTranscript(listed, 'from the copy resumed elsewhere')
    const backend = sessionWith({ listed, tab: { jsonlPath, alive: false } })
    const listedFolders = vi.spyOn(fs, 'readdirSync')

    expect(backend.transcriptExists(sessionId)).toBe(true)
    expect(await lastReply(backend)).toEqual(['from the copy resumed elsewhere'])
    expect(listedFolders).not.toHaveBeenCalled()
  })

  // CC§2
  it('once the listed file is gone, a remote session looks through the project folders of its machine’s mirror once per ask, and reads the newest copy, not the largest', async () => {
    const userData = tempFolderGoneAfterTheTest('koloft-backend-moved-')
    const mirror = mirrorProjectsRoot(userData, 'devbox')
    const listed = path.join(mirror, '-srv-repo-gone', `${sessionId}.jsonl`)
    const olderAndLarger = path.join(mirror, '-srv-repo', `${sessionId}.jsonl`)
    const newerAndSmaller = path.join(
      mirror,
      '-srv-repo--claude-worktrees-w1',
      `${sessionId}.jsonl`
    )
    writeTranscript(olderAndLarger, 'from the older copy', 20_000)
    writeTranscript(newerAndSmaller, 'from the newest copy')
    const nowSec = Date.now() / 1000
    fs.utimesSync(olderAndLarger, nowSec - 60, nowSec - 60)
    fs.utimesSync(newerAndSmaller, nowSec - 10, nowSec - 10)
    expect(fs.statSync(olderAndLarger).size).toBeGreaterThan(fs.statSync(newerAndSmaller).size)
    const backend = sessionWith({ listed, workspace: 'ssh://devbox/srv/repo', userData })
    const listedFolders = vi.spyOn(fs, 'readdirSync')

    expect(backend.transcriptExists(sessionId)).toBe(true)
    expect(listedFolders.mock.calls.map(([folder]) => folder)).toEqual([mirror])

    listedFolders.mockClear()
    expect(await lastReply(backend)).toEqual(['from the newest copy'])
    expect(listedFolders.mock.calls.map(([folder]) => folder)).toEqual([mirror])
  })
})

const CHECKOUT_OF_A_BIG_REPO_MS = GIT_CALL_TIMEOUT_MS + 500

describe('ClaudeBackend: rebuilding a missing worktree on resume', () => {
  it(
    'rebuilds the worktree of a repository whose checkout takes longer than a quick git call is given',
    async () => {
      const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-rebuild-')))
      const root = path.join(tmp, 'repo')
      seedRepo(root)
      gitOnPath(
        tmp,
        `#!/bin/sh\ncase " $* " in *" worktree add "*) "${realGit()}" "$@" || exit $?; exec sleep ${CHECKOUT_OF_A_BIG_REPO_MS / 1000} ;; esac\nexec "${realGit()}" "$@"\n`
      )
      const worktreePath = path.join(root, '.claude', 'worktrees', 'wt')
      try {
        await rebuildWorktree({ worktreePath, branch: 'worktree-wt', baseRef: 'main' }, undefined)
        expect(fs.existsSync(worktreePath)).toBe(true)
      } finally {
        restorePath()
        fs.rmSync(tmp, { recursive: true, force: true })
      }
    },
    CHECKOUT_OF_A_BIG_REPO_MS * 3
  )
})

const REMOTE_MACHINE = 'devbox'

describe.each([
  {
    where: 'on this Mac',
    reach: (): SshHost | undefined => undefined
  },
  {
    where: 'on another machine over ssh',
    reach: (world: World): SshHost | undefined => {
      const firstOnTheMachinesPath = path.join(world.home, '.local', 'bin')
      if (!fs.existsSync(path.dirname(firstOnTheMachinesPath))) {
        fs.mkdirSync(path.dirname(firstOnTheMachinesPath))
        fs.symlinkSync(path.join(world.home, 'bin'), firstOnTheMachinesPath)
      }
      return machineIn(world, REMOTE_MACHINE, {
        run: shellOnThisMacAsTheMachine(
          () => world.home,
          () => '/bin/sh'
        )
      })
    }
  }
])('ClaudeBackend: a rebuild of a worktree, $where', ({ reach }) => {
  let world: World
  let worktreePath: string
  const rebuild = (names: { branch?: string; baseRef?: string } = {}): Promise<void> =>
    rebuildWorktree(
      { worktreePath, branch: 'worktree-wt', baseRef: 'main', ...names },
      reach(world)
    )

  beforeEach(() => {
    world = makeWorld()
    seedRepo(world.repo)
    worktreePath = path.join(world.repo, '.claude', 'worktrees', 'wt')
  })

  afterEach(async () => {
    restorePath()
    await world.gone()
  })

  it.each(['left', 'deleted'] as const)(
    'leaves no folder behind when git worktree add was stopped before its checkout ended, with the .git file %s, so the next rebuild makes the worktree',
    async (dotGitFile) => {
      const stopped = gitWhoseNextWorktreeAddIsStoppedMidCheckout(
        world.home,
        worktreePath,
        dotGitFile
      )

      await expect(rebuild()).rejects.toMatchObject({
        code: 'rebuild-failed',
        reason: 'fatal: the checkout was stopped'
      })
      expect(fs.existsSync(stopped)).toBe(true)
      expect(fs.existsSync(worktreePath)).toBe(false)

      await rebuild()
      expect(fs.existsSync(path.join(worktreePath, '.git'))).toBe(true)
      expect(fs.readFileSync(path.join(worktreePath, 'tracked.txt'), 'utf8')).toBe('tracked\n')
    }
  )

  it.each([
    { gitdir: 'an absolute', relativePaths: 'false', claudeFolder: 'a plain folder' },
    { gitdir: 'a relative', relativePaths: 'true', claudeFolder: 'a plain folder' },
    {
      gitdir: 'a relative',
      relativePaths: 'true',
      claudeFolder: 'a link to a folder outside the repo',
      linkedTo: path.join('elsewhere', 'deeper', 'claude')
    }
  ])(
    'leaves the worktree git worktree add made alone when the add still ended with an error, its .git file holding $gitdir path and .claude being $claudeFolder',
    async ({ relativePaths, linkedTo }) => {
      if (linkedTo) {
        const target = path.join(world.home, linkedTo)
        fs.mkdirSync(target, { recursive: true })
        fs.symlinkSync(target, path.join(world.repo, '.claude'))
      }
      execFileSync('git', ['-C', world.repo, 'config', 'worktree.useRelativePaths', relativePaths])
      fs.writeFileSync(
        path.join(world.repo, '.git', 'hooks', 'post-checkout'),
        '#!/bin/sh\nexit 1\n',
        { mode: 0o755 }
      )

      await expect(rebuild()).rejects.toMatchObject({ code: 'rebuild-failed' })
      expect(
        execFileSync('git', ['-C', worktreePath, 'branch', '--show-current'], { encoding: 'utf8' })
      ).toBe('worktree-wt\n')
      expect(fs.readFileSync(path.join(worktreePath, 'tracked.txt'), 'utf8')).toBe('tracked\n')
    }
  )

  it.each(HALF_MADE_SHAPES)(
    'finishes a folder an earlier rebuild left half made, %s, in place, with every file in it as it was',
    async (shape) => {
      commitIncludeRules(world.repo)
      gitIn(world.repo, 'worktree', 'add', '-q', '-b', 'worktree-wt', worktreePath)
      const half = leaveHalfMade(world.repo, worktreePath, shape)

      await rebuild()
      half.expectFinishedInPlace({ branch: 'worktree-wt' })
    }
  )

  it('takes a folder that turns out to hold a whole worktree as it is, and changes nothing in it', async () => {
    execFileSync('git', [
      '-C',
      world.repo,
      'worktree',
      'add',
      '-q',
      '-b',
      'worktree-wt',
      worktreePath
    ])
    fs.writeFileSync(path.join(worktreePath, 'unsaved.txt'), 'work nobody committed\n')
    const before = filesIn(worktreePath)

    await rebuild()
    expect(filesIn(worktreePath)).toEqual(before)
  })

  it('of a deleted worktree that is locked fails with what git says is wrong, without its progress line', async () => {
    gitIn(world.repo, 'worktree', 'add', '-q', '-b', 'worktree-wt', worktreePath)
    gitIn(world.repo, 'worktree', 'lock', worktreePath)
    fs.rmSync(worktreePath, { recursive: true })

    await expect(rebuild()).rejects.toMatchObject({
      code: 'rebuild-failed',
      reason: expect.stringMatching(/^fatal: '.*\/wt' is a missing but locked worktree/)
    })
  })

  it.each([
    { what: 'a folder that is not under .claude/worktrees', home: 'elsewhere' },
    { what: 'a recorded branch git would read as an option', branch: '--force' },
    { what: 'a recorded base commit git would read as an option', baseRef: '--force' }
  ])(
    'of $what fails with no reason to give, and makes nothing',
    async ({ what: _what, home = '.claude/worktrees', ...names }) => {
      worktreePath = path.join(world.repo, home, 'wt')
      await expect(rebuild(names)).rejects.toMatchObject({
        code: 'rebuild-failed',
        reason: undefined
      })
      expect(fs.existsSync(worktreePath)).toBe(false)
    }
  )
})
