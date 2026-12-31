import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import path from 'path'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-run-state-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import type { SessionEvent } from '@shared/sessionEvent'
import { encodeCwd } from '@shared/cwdKey'
import type { ClaudeBackendDeps } from '../../src/agents/claude/main/backend'
import { mirrorProjectsRoot } from '../../src/agents/claude/main/claudeMirror'
import { BackgroundFile } from '../../src/main/backgroundFile'
import { mirrorHookDir } from '../../src/main/remote/paths'
import { markAttached } from '../../src/main/tabIds'
import {
  type SessionTracker,
  BUILD_THEN_EXEC_TO_A_FILE,
  MACHINE_ANSWER_TRUSTED_MS,
  PROCS_SCAN_MS,
  SCAN_MS,
  SECOND_SID,
  SERVER_QUIET_MS,
  SID,
  SILENCE_MS,
  THIRD_SID,
  aNewClaudeLostTrackOf,
  appendJsonl,
  commandUseRec,
  copiedByABranch,
  heartbeats,
  home,
  initialLines,
  looksAtShells,
  machineSaid,
  machineShell,
  makeWorkspace,
  newTracker,
  parked,
  projectsRoot,
  runtimeOf,
  queueNotifRec,
  shellAckRec,
  shellEndedRec,
  shellTaskId,
  sleep,
  spawnRec,
  status,
  statusEdges,
  subagentRec,
  taskStopRec,
  useRunStateTrackers,
  waitFor,
  writeJsonl,
  writeSubagentJsonl
} from './helpers/sessionStatusBackground'

useRunStateTrackers()

type Where = 'this Mac' | 'another machine'
type Shells = ReturnType<typeof machineShell>[]
type Move = readonly ['startup' | 'clear' | 'resume' | 'fork', string]

const ID_OF: Record<Where, string> = { 'this Mac': 'here', 'another machine': 'there' }
const AN_UPDATE_IS_ON_DISK_WITHIN_MS = 800
const THE_HOOK_LOG_IS_READ_WITHIN_MS = 3000
const THE_COMMAND = {
  id: 'btoolu_r',
  kind: 'command',
  label: BUILD_THEN_EXEC_TO_A_FILE,
  state: 'working'
}
const A_WAKEUP = { id: 'c1', schedule: '*/5 * * * *', prompt: 'check the build', recurring: true }
const ITS_MARK = { id: 'cron-c1', state: 'waiting' }

async function aTurnThatLeftACommand(
  where: Where,
  tab: string,
  shells: Shells,
  { hookTellsTheNameAfterTheRename = true } = {}
) {
  const { claudeBackendIn, recordingSsh } = await import('./helpers/agentTabs')
  const { WorkAtRest } = await import('../../src/agents/claude/main/workAtRest')
  const here = where === 'this Mac'
  const cwd = makeWorkspace()
  const userData = fs.mkdtempSync(path.join(home, 'user-data-'))
  const hooks = here ? path.join(userData, 'hooks') : mirrorHookDir(userData, 'devbox')
  fs.mkdirSync(hooks, { recursive: true })
  if (!here) fs.symlinkSync(projectsRoot, mirrorProjectsRoot(userData, 'devbox'))
  let conversation = SID
  let tmuxNamedAfter = SID
  let heldByTheTab = SID
  let bytesWhenKoloftLeft = new Map<string, number>()
  let anotherTab: { id: string; sid: string } | undefined
  let answersLeft = Infinity
  let facts: unknown
  let koloftDies = (): void => {}
  let runsBefore = 0

  const logOf = (id: string): string => path.join(hooks, `${id}.status.jsonl`)
  const reports = (event: string, more: object = {}): void =>
    appendJsonl(logOf(tab), [
      {
        tabId: tab,
        event,
        sessionId: conversation,
        message: '',
        tmux: here ? '' : `k-${tmuxNamedAfter}`,
        ...more
      }
    ])
  const transcriptOf = (sid: string): string =>
    path.join(projectsRoot, encodeCwd(cwd), `${sid}.jsonl`)
  const itsStart = (source: string, sid: string, tmuxNow = `k-${sid}`): object => ({
    transcriptPath: here
      ? transcriptOf(sid)
      : `/home/u/.claude/projects/${encodeCwd(cwd)}/${sid}.jsonl`,
    cwd,
    reason: '',
    source,
    account: '',
    inStatusLog: true,
    ...(hookTellsTheNameAfterTheRename && { tmuxNow: here ? '' : tmuxNow })
  })
  const opens = (source: string, sid: string, tmuxTakesItsName = true): void => {
    const tmuxNamedNext = tmuxTakesItsName ? sid : tmuxNamedAfter
    const itsFirstLines = (): unknown[] =>
      source === 'fork' ? copiedByABranch(transcriptOf(conversation)) : initialLines(cwd)
    if (!fs.existsSync(transcriptOf(sid))) writeJsonl(cwd, sid, itsFirstLines())
    conversation = sid
    reports('start', itsStart(source, sid, `k-${tmuxNamedNext}`))
    tmuxNamedAfter = tmuxNamedNext
  }

  const koloftStarts = async (reachesTheMachine = true): Promise<SessionTracker> => {
    const run = runsBefore++
    const restarted = run > 0
    const shownAs = (id: string): string => (here || !restarted ? id : `${id}-restarted-${run}`)
    const shown = shownAs(tab)
    let runs = true
    const tracker = newTracker()
    const atRest = new WorkAtRest(path.join(userData, 'claude-work-at-rest.json'))
    tracker.atRestBeforeThisRun = (sessionId) => atRest.of('claude', sessionId)
    tracker.on('update', () => {
      if (runs) atRest.note(tracker.workAtRest())
    })
    statesShown = statusEdges(tracker)
    const pty = {
      get: (id: string) =>
        runs && tracker.infoOf(id) ? { alive: true, cwd, kind: 'claude' } : undefined,
      list: () => [{ id: shown, kind: 'claude', outlivesKoloft: here }],
      create: ({ launchCommand }: { launchCommand: (id: string) => string }) => {
        launchCommand(shown)
        return { id: shown }
      },
      pidOf: () => undefined,
      clearResumeIntent: () => {},
      noteAgentFacts: (_: string, its: unknown) => void (facts = JSON.parse(JSON.stringify(its)))
    }
    const tmuxThere = recordingSsh((cmd) =>
      cmd.includes('rename-session')
        ? { code: 1 }
        : cmd.includes('list-panes -a')
          ? { stdout: Buffer.from(tmuxNamedAfter) }
          : {}
    )
    const alive = (): ReadonlySet<string> => new Set([tmuxNamedAfter])
    const world = {
      home,
      repo: cwd,
      regDir: hooks,
      userData,
      controlDir: path.join(home, 'ssh-control'),
      gone: async () => {}
    }
    const backend = claudeBackendIn(world, pty, {
      machine: { run: tmuxThere.run, alive },
      realTracker: tracker,
      remoteTargets: () => [{ host: 'devbox', paths: [] }],
      machines: {
        connected: () => true,
        alive,
        sizeInTheMirrorBeforeThisRun: (file: string) => bytesWhenKoloftLeft.get(file) ?? 0
      },
      liveRegistryOn: async () => '',
      messages: { sessionOfTab: () => undefined } as unknown as ClaudeBackendDeps['messages'],
      store: {
        onSessionStart: () => {},
        onSessionBound: () => {},
        dropOwnership: () => {},
        findRow: () => undefined,
        workspaceOf: () => undefined,
        isMember: () => true,
        isListedWorkspace: () => false
      } as unknown as ReturnType<ClaudeBackendDeps['store']>,
      events: (id: string, event: SessionEvent) => backend.observe(id, event)
    })
    let machineIsAskedNoMore = (): void => {}
    if (here) {
      looksAtShells(tracker, () => shells)
      if (!restarted) tracker.track(shown, cwd)
      backend.watchLocalHooks(hooks)
      if (restarted)
        await backend.takeBack({
          tabId: shown,
          facts,
          logBytesWhenKoloftLeft: bytesWhenKoloftLeft.get(logOf(tab))!
        })
    } else {
      const attaches = (id: string, sid: string, named = sid): void => {
        tracker.track(id, cwd, { host: 'devbox', projectsRoot, tmuxName: `k-${named}` })
        if (!restarted) return
        markAttached(id, true)
        tracker.bindSession(id, '', sid, cwd)
      }
      if (anotherTab) attaches(shownAs(anotherTab.id), anotherTab.sid)
      const movedWhileKoloftWasClosed = heldByTheTab !== conversation
      if (!movedWhileKoloftWasClosed) attaches(shown, conversation, tmuxNamedAfter)
      if (reachesTheMachine) {
        machineIsAskedNoMore = heartbeats(tracker, () =>
          answersLeft-- > 0 ? machineSaid(shells) : null
        )
        backend.watchRemoteHookMirrors()
      }
      if (movedWhileKoloftWasClosed) {
        const opened = await backend.resume({
          sessionId: heldByTheTab,
          cwd: `ssh://devbox${cwd}`,
          agentStartedUnder: tab
        })
        expect(opened).toMatchObject({ ok: true, id: shown, movedTo: conversation })
      }
    }
    koloftDies = () => {
      heldByTheTab = tracker.infoOf(shown)?.sessionId ?? heldByTheTab
      if (here) backend.noteFactsForTheNextKoloft()
      runs = false
      machineIsAskedNoMore()
      for (const { tabId } of tracker.list()) {
        markAttached(tabId, false)
        tracker.untrack(tabId)
      }
      bytesWhenKoloftLeft = new Map(
        fs
          .readdirSync(hooks)
          .map((name) => path.join(hooks, name))
          .map((file) => [file, fs.statSync(file).size])
      )
    }
    return tracker
  }

  let statesShown: string[] = []
  const first = await koloftStarts()
  opens('startup', SID)
  await waitFor(first, (s) => s.sessionId === SID && s.title === 'do some work')
  appendJsonl(transcriptOf(SID), [
    commandUseRec('toolu_r', cwd, BUILD_THEN_EXEC_TO_A_FILE),
    shellAckRec('toolu_r', cwd)
  ])
  reports('prompt')

  return {
    cwd,
    first,
    transcriptOf,
    theMachineAnswers: (times: number): void => void (answersLeft = times),
    anotherTabOnTheMachineOpens: async (
      source: 'startup' | 'resume',
      sid: string,
      ...itsLinesAfterThat: object[]
    ): Promise<void> => {
      const id = `${tab}-another`
      anotherTab = { id, sid }
      if (!fs.existsSync(transcriptOf(sid))) writeJsonl(cwd, sid, initialLines(cwd))
      first.track(id, cwd, { host: 'devbox', projectsRoot, tmuxName: `k-${sid}` })
      appendJsonl(
        logOf(id),
        [{ event: 'start', ...itsStart(source, sid) }, ...itsLinesAfterThat].map((line) => ({
          tabId: id,
          sessionId: sid,
          tmux: `k-${sid}`,
          ...line
        }))
      )
      await waitFor(first, (s) => s.tabId === id && s.sessionId === sid)
    },
    theOwnerAsksForMore: async (): Promise<void> => {
      reports('prompt')
      await waitFor(first, (s) => s.status === 'working')
    },
    turnEnds: (bgl: string, crons: object[] = []): void =>
      reports('stop', { at: Math.floor(Date.now() / 1000), bgl, crons }),
    movesToTheBackgroundAs: async (sid: string): Promise<void> => {
      writeJsonl(cwd, sid, initialLines(cwd))
      appendJsonl(transcriptOf(conversation), [{ type: 'continued-in', continuedInSessionId: sid }])
      conversation = sid
      reports('prompt')
      await waitFor(first, (s) => s.sessionId === sid)
    },
    movesUnseen: (moves: readonly Move[]): void =>
      moves.forEach(([source, sid]) => opens(source, sid)),
    goesOnIn: async (source: Move[0], sid: string, tmuxTakesItsName = true): Promise<void> => {
      opens(source, sid, tmuxTakesItsName)
      await waitFor(first, (s) => s.tabId === tab && s.sessionId === sid)
    },
    restarts: async (
      whileClosed = (): void => {},
      reachesTheMachine = true
    ): Promise<SessionTracker> => {
      await sleep(AN_UPDATE_IS_ON_DISK_WITHIN_MS)
      await BackgroundFile.whenAllWritten()
      koloftDies()
      whileClosed()
      return koloftStarts(reachesTheMachine)
    },
    statesShown: () => statesShown,
    ends: () => koloftDies()
  }
}

type ATabWithACommand = Awaited<ReturnType<typeof aTurnThatLeftACommand>>

const shownIn = (tracker: SessionTracker): string => tracker.list()[0].tabId
const itsWork = (tracker: SessionTracker): unknown => parked(tracker, shownIn(tracker))
const isWorking = (s: { status?: string; background?: unknown[] }): boolean =>
  s.status === 'working' && !!s.background
const showsItsWork = (s: { background?: unknown[] }): boolean => !!s.background

// CC§8 ADR-0062
describe('what Claude left in the background when Koloft itself is restarted: the tab goes on showing what still runs, never what ended while Koloft was closed or is not its own', () => {
  for (const where of ['this Mac', 'another machine'] as const) {
    it.each([
      { moved: 'a /clear', moves: [['clear', SECOND_SID]] },
      { moved: 'a /resume typed in the tab', moves: [['resume', SECOND_SID]] },
      { moved: 'a /branch', moves: [['fork', SECOND_SID]] },
      {
        moved: 'two /clears',
        moves: [
          ['clear', SECOND_SID],
          ['clear', THIRD_SID]
        ]
      },
      {
        moved: 'an unseen /branch, /clear',
        moves: [],
        unseenMoves: [
          ['fork', SECOND_SID],
          ['clear', THIRD_SID]
        ]
      }
    ] as { moved: string; moves: Move[]; unseenMoves?: Move[] }[])(
      `on ${where}, a command that still runs shows working again when Koloft restarts between $moved and the new conversation's first turn, on the tab that holds that conversation, stays so past the silence cap, and rests once the new conversation says it ended`,
      async ({ moves, unseenMoves = [] }) => {
        const goesOnIn = [...moves, ...unseenMoves]
        const shells = [machineShell('btoolu_r')]
        const claude = await aTurnThatLeftACommand(
          where,
          `pty-goes-on-${ID_OF[where]}-${moves.length}-${goesOnIn[0][0]}`,
          shells
        )
        try {
          claude.turnEnds('btoolu_r:shell')
          await waitFor(claude.first, isWorking)
          for (const [source, sid] of moves) await claude.goesOnIn(source, sid)

          const tracker = await claude.restarts(() => claude.movesUnseen(unseenMoves))
          await waitFor(tracker, isWorking, 6000)
          expect(tracker.list().map((s) => s.sessionId)).toEqual([goesOnIn.at(-1)![1]])
          expect(itsWork(tracker)).toMatchObject([THE_COMMAND])
          await sleep(SILENCE_MS + SCAN_MS * 2)
          expect(status(tracker, shownIn(tracker))).toBe('working')
          expect(itsWork(tracker)).toMatchObject([THE_COMMAND])

          shells.length = 0
          appendJsonl(claude.transcriptOf(goesOnIn.at(-1)![1]), [shellEndedRec('toolu_r')])
          await waitFor(tracker, (s) => s.status === 'waiting' && !s.background, 6000)
        } finally {
          claude.ends()
        }
      },
      20_000
    )

    it.each([
      { moved: 'a /clear', source: 'clear' },
      { moved: 'a /branch', source: 'fork' }
    ] as const)(
      `on ${where}, after $moved and a restart, a command that ended while Koloft was closed never shows working, while a wakeup Claude scheduled keeps its mark`,
      async ({ source }) => {
        const shells = [machineShell('btoolu_r')]
        const claude = await aTurnThatLeftACommand(
          where,
          `pty-ended-${ID_OF[where]}-${source}`,
          shells
        )
        try {
          claude.turnEnds('btoolu_r:shell', [A_WAKEUP])
          await waitFor(claude.first, isWorking)
          await claude.goesOnIn(source, SECOND_SID)

          const tracker = await claude.restarts(() => {
            shells.length = 0
            appendJsonl(claude.transcriptOf(SECOND_SID), [shellEndedRec('toolu_r')])
          })
          await waitFor(tracker, showsItsWork, 6000)
          await sleep(SCAN_MS * 2)
          expect(itsWork(tracker)).toMatchObject([ITS_MARK])
          expect(claude.statesShown()).not.toContain('working')
        } finally {
          claude.ends()
        }
      },
      20_000
    )

    it.each([
      {
        how: 'in the /tasks menu, which only the conversation the tab left tells',
        isStopped: ({ transcriptOf }: ATabWithACommand) =>
          appendJsonl(transcriptOf(SID), [shellEndedRec('toolu_first', 'killed')])
      },
      {
        how: "by a helper agent, which only the helper's own transcript in the left conversation's folder tells",
        isStopped: ({ cwd }: ATabWithACommand) =>
          writeSubagentJsonl(cwd, SID, 'agent-helper.jsonl', [
            subagentRec(Date.now()),
            taskStopRec('toolu_first', cwd, 'npm run e2e')
          ])
      }
    ])(
      `on ${where}, a command stopped a moment before a /clear $how, does not come back when Koloft then restarts, while the one that still runs does`,
      async ({ how, isStopped }) => {
        const claude = await aTurnThatLeftACommand(where, `pty-stopped-${ID_OF[where]}-${how[0]}`, [
          machineShell('btoolu_r')
        ])
        try {
          claude.turnEnds('btoolu_r:shell,btoolu_first:shell')
          await waitFor(claude.first, (s) => s.background?.length === 2)
          isStopped(claude)
          await claude.goesOnIn('clear', SECOND_SID)

          const tracker = await claude.restarts()
          await waitFor(tracker, isWorking, 6000)
          expect(itsWork(tracker)).toMatchObject([THE_COMMAND])
        } finally {
          claude.ends()
        }
      },
      20_000
    )

    it(`on ${where}, a tab gone back to its first conversation by a /resume does not show, after a restart, a command that conversation's last Stop listed when a later Stop of the conversation between them no longer did, and stays on that first conversation`, async () => {
      const shells = [machineShell('btoolu_r')]
      const claude = await aTurnThatLeftACommand(where, `pty-went-back-${ID_OF[where]}`, shells)
      try {
        claude.turnEnds('btoolu_r:shell')
        await waitFor(claude.first, isWorking)
        await claude.goesOnIn('clear', SECOND_SID)
        shells.length = 0
        claude.turnEnds('', [A_WAKEUP])
        await waitFor(claude.first, (s) => s.status === 'waiting' && showsItsWork(s))
        await claude.goesOnIn('resume', SID)

        const tracker = await claude.restarts()
        await waitFor(tracker, showsItsWork, 6000)
        await sleep(SCAN_MS * 2)
        expect(itsWork(tracker)).toMatchObject([ITS_MARK])
        expect(claude.statesShown()).not.toContain('working')
        expect(tracker.list()[0].sessionId).toBe(SID)
      } finally {
        claude.ends()
      }
    }, 20_000)

    for (const [parkedAs, listening] of [
      ['server', true],
      ['waiter', false]
    ] as const)
      it.each([
        { after: 'with no /clear before it', cleared: 'never' },
        { after: 'after a /clear', cleared: 'before' },
        { after: 'after an unseen /clear', cleared: 'unseen' }
      ])(
        `on ${where}, a tab at rest with ${parkedAs === 'server' ? 'a quiet server' : 'a command the session was told to check and kept'} is still at rest with it, under its own words, when Koloft restarts $after, and never shows working on the way`,
        async ({ cleared }) => {
          const tab = `pty-rests-${ID_OF[where]}-${parkedAs}-${cleared}`
          const claude = await aTurnThatLeftACommand(where, tab, [
            machineShell('btoolu_r', { listening })
          ])
          const itRests = [{ ...THE_COMMAND, kind: parkedAs, state: 'waiting' }]
          try {
            claude.turnEnds('btoolu_r:shell')
            await waitFor(claude.first, showsItsWork)
            if (parkedAs === 'waiter') runtimeOf(claude.first).toldToCheck(tab, ['btoolu_r'])
            await waitFor(claude.first, (s) => s.status === 'waiting' && showsItsWork(s))
            expect(itsWork(claude.first)).toMatchObject(itRests)
            if (cleared === 'before') await claude.goesOnIn('clear', SECOND_SID)

            const tracker = await claude.restarts(() =>
              claude.movesUnseen(cleared === 'unseen' ? [['clear', SECOND_SID]] : [])
            )
            await waitFor(tracker, showsItsWork, 6000)
            await sleep(SERVER_QUIET_MS * 2 + SCAN_MS * 2)
            expect(itsWork(tracker)).toMatchObject(itRests)
            expect(claude.statesShown()).not.toContain('working')
          } finally {
            claude.ends()
          }
        },
        20_000
      )
  }

  it.each([
    { moved: 'a /clear', source: 'clear' },
    { moved: 'a /branch', source: 'fork' }
  ] as const)(
    'on another machine, when another tab has since resumed the conversation a tab left by $moved, and the new Claude there wrote that the command did not finish, a restart shows the command that still runs on the tab whose Claude started it only, and each tab stays on its own conversation, also when the hook script there is an old one that does not tell the tmux name after the rename',
    async ({ source }) => {
      const claude = await aTurnThatLeftACommand(
        'another machine',
        `pty-two-${source}`,
        [machineShell('btoolu_r')],
        { hookTellsTheNameAfterTheRename: false }
      )
      try {
        claude.turnEnds('btoolu_r:shell')
        await waitFor(claude.first, isWorking)
        await claude.goesOnIn(source, SECOND_SID)
        await claude.anotherTabOnTheMachineOpens('resume', SID)
        appendJsonl(
          claude.transcriptOf(SID),
          aNewClaudeLostTrackOf('Background shell command', 'toolu_r', shellTaskId('toolu_r'))
        )

        const tracker = await claude.restarts()
        await waitFor(tracker, isWorking, 6000)
        await sleep(SILENCE_MS + SCAN_MS * 2)
        expect(
          tracker
            .list()
            .map((s) => [s.sessionId, s.status === 'working', s.background?.length ?? 0])
        ).toEqual([
          [SID, false, 0],
          [SECOND_SID, true, 1]
        ])
        expect(tracker.list()[1].background).toMatchObject([THE_COMMAND])
      } finally {
        claude.ends()
      }
    },
    20_000
  )

  it.each([
    { what: 'a quiet server', parkedAs: 'server', listening: true },
    {
      what: 'a command the session was told to check and kept',
      parkedAs: 'waiter',
      listening: false
    }
  ])(
    'on another machine, a tab at rest with $what is still at rest with it after two restarts in a row, when the machine could not be reached all through the run between them',
    async ({ parkedAs, listening }) => {
      const tab = `pty-unreached-${parkedAs}`
      const claude = await aTurnThatLeftACommand('another machine', tab, [
        machineShell('btoolu_r', { listening })
      ])
      try {
        claude.turnEnds('btoolu_r:shell')
        await waitFor(claude.first, showsItsWork)
        if (parkedAs === 'waiter') runtimeOf(claude.first).toldToCheck(tab, ['btoolu_r'])
        await waitFor(claude.first, (s) => s.status === 'waiting' && showsItsWork(s))
        await claude.goesOnIn('clear', SECOND_SID)

        await claude.restarts(undefined, false)
        const tracker = await claude.restarts()
        await waitFor(tracker, showsItsWork, 6000)
        await sleep(SERVER_QUIET_MS * 2 + SCAN_MS * 2)
        expect(itsWork(tracker)).toMatchObject([
          { id: THE_COMMAND.id, kind: parkedAs, state: 'waiting' }
        ])
        expect(claude.statesShown()).not.toContain('working')
      } finally {
        claude.ends()
      }
    },
    20_000
  )

  it('on another machine, when a /resume in a tab goes to the conversation of another tab, whose tmux name it then cannot take, a restart shows on that other tab only its own work', async () => {
    const claude = await aTurnThatLeftACommand('another machine', 'pty-name-taken', [
      machineShell('btoolu_r')
    ])
    try {
      claude.turnEnds('btoolu_r:shell')
      await waitFor(claude.first, isWorking)
      await claude.anotherTabOnTheMachineOpens(
        'startup',
        SECOND_SID,
        { event: 'prompt' },
        { event: 'stop', bgl: '', crons: [A_WAKEUP] }
      )
      await claude.goesOnIn('resume', SECOND_SID, false)

      const tracker = await claude.restarts()
      await waitFor(tracker, isWorking, 6000)
      await sleep(THE_HOOK_LOG_IS_READ_WITHIN_MS)
      const [theOther, theOneThatResumed] = tracker.list()
      expect(theOther.background).toMatchObject([ITS_MARK])
      expect(theOther.status).not.toBe('working')
      expect(theOneThatResumed).toMatchObject({ status: 'working', background: [THE_COMMAND] })
    } finally {
      claude.ends()
    }
  }, 20_000)

  it('on another machine, a tab at rest with a quiet server is still at rest with it after a restart when the machine had not answered for so long before Koloft quit that the server had left the card', async () => {
    const claude = await aTurnThatLeftACommand('another machine', 'pty-link-down', [
      machineShell('btoolu_r', { listening: true })
    ])
    try {
      claude.turnEnds('btoolu_r:shell')
      await waitFor(claude.first, (s) => s.status === 'waiting' && showsItsWork(s))
      claude.theMachineAnswers(0)
      await waitFor(claude.first, (s) => !s.background, MACHINE_ANSWER_TRUSTED_MS + SILENCE_MS * 2)

      const tracker = await claude.restarts()
      await waitFor(tracker, showsItsWork, 6000)
      claude.theMachineAnswers(Infinity)
      await sleep(SERVER_QUIET_MS * 2 + SCAN_MS * 2)
      expect(itsWork(tracker)).toMatchObject([{ ...THE_COMMAND, kind: 'server', state: 'waiting' }])
      expect(claude.statesShown()).not.toContain('working')
    } finally {
      claude.ends()
    }
  }, 20_000)

  it.each([
    { where: 'this Mac', parkedAs: 'server', restarts: 1 },
    { where: 'this Mac', parkedAs: 'waiter', restarts: 1 },
    { where: 'another machine', parkedAs: 'waiter', restarts: 1 },
    { where: 'another machine', parkedAs: 'server', restarts: 1 },
    { where: 'another machine', parkedAs: 'server', restarts: 2 }
  ] as const)(
    "on $where, a $parkedAs that was at rest is at rest as soon as the owner's next turn ends with it still there, when Koloft restarted $restarts time(s) within that turn",
    async ({ where, parkedAs, restarts }) => {
      const tab = `pty-open-turn-${ID_OF[where]}-${parkedAs}-${restarts}`
      const claude = await aTurnThatLeftACommand(where, tab, [
        machineShell('btoolu_r', { listening: parkedAs === 'server' })
      ])
      try {
        claude.turnEnds('btoolu_r:shell')
        await waitFor(claude.first, showsItsWork)
        if (parkedAs === 'waiter') runtimeOf(claude.first).toldToCheck(tab, ['btoolu_r'])
        await waitFor(claude.first, (s) => s.status === 'waiting' && showsItsWork(s))
        await claude.theOwnerAsksForMore()

        let tracker = claude.first
        for (let left = restarts - 1; left >= 0; left--) {
          const answersBeforeTheTurnIsRead = left ? 1 : 0
          tracker = await claude.restarts(() =>
            claude.theMachineAnswers(answersBeforeTheTurnIsRead)
          )
          await waitFor(tracker, (s) => s.status === 'working' && !s.background, 6000)
        }
        claude.theMachineAnswers(1)
        await sleep(PROCS_SCAN_MS)
        claude.turnEnds('btoolu_r:shell')
        const itsFirstLook = await waitFor(tracker, showsItsWork, 6000)
        expect(itsFirstLook).toMatchObject({
          status: 'waiting',
          background: [{ ...THE_COMMAND, kind: parkedAs, state: 'waiting' }]
        })
      } finally {
        claude.ends()
      }
    },
    20_000
  )

  it('a helper agent that ended, was woken by a message and works again under the same id when the last Stop lists it, shows working after a restart, while one that ended after that Stop does not', async () => {
    const claude = await aTurnThatLeftACommand('this Mac', 'pty-woken', [])
    try {
      const { cwd } = claude
      const aMinuteAgo = new Date(Date.now() - 60_000).toISOString()
      appendJsonl(claude.transcriptOf(SID), [
        commandUseRec('toolu_woken', cwd, { description: 'Review the diff' }, 'Agent'),
        spawnRec('toolu_woken', cwd),
        { ...(queueNotifRec('toolu_woken') as object), timestamp: aMinuteAgo },
        commandUseRec('toolu_late', cwd, { description: 'Run the tests' }, 'Agent'),
        spawnRec('toolu_late', cwd)
      ])
      await sleep(SCAN_MS * 2)
      claude.turnEnds('atoolu_woken:subagent,atoolu_late:subagent')
      await waitFor(claude.first, (s) => s.background?.length === 2)

      const tracker = await claude.restarts(() =>
        appendJsonl(claude.transcriptOf(SID), [queueNotifRec('toolu_late')])
      )
      await waitFor(tracker, isWorking, 6000)
      expect(itsWork(tracker)).toMatchObject([
        { id: 'atoolu_woken', kind: 'agent', state: 'working' }
      ])
    } finally {
      claude.ends()
    }
  }, 20_000)

  it('a command an older Stop listed does not show after a /clear and a restart, when Claude had gone on in a new conversation with no start line, as when the left arrow moves it to the background, and its last turn there left nothing', async () => {
    const shells = [machineShell('btoolu_r')]
    const claude = await aTurnThatLeftACommand('this Mac', 'pty-moved', shells)
    try {
      claude.turnEnds('btoolu_r:shell')
      await waitFor(claude.first, isWorking)
      await claude.movesToTheBackgroundAs(SECOND_SID)
      shells.length = 0
      claude.turnEnds('')
      await waitFor(claude.first, (s) => s.status === 'waiting' && !s.background)
      await claude.goesOnIn('clear', THIRD_SID)

      const tracker = await claude.restarts()
      await sleep(THE_HOOK_LOG_IS_READ_WITHIN_MS)
      expect(itsWork(tracker)).toBeUndefined()
      expect(claude.statesShown()).not.toContain('working')
    } finally {
      claude.ends()
    }
  }, 20_000)

  it('on this Mac, a Claude started anew under the tab shows nothing, after a restart, of what the Claude before it left running', async () => {
    const claude = await aTurnThatLeftACommand('this Mac', 'pty-anew', [machineShell('btoolu_r')])
    try {
      claude.turnEnds('btoolu_r:shell', [A_WAKEUP])
      await waitFor(claude.first, isWorking)
      await claude.goesOnIn('startup', SECOND_SID)

      const tracker = await claude.restarts()
      await sleep(THE_HOOK_LOG_IS_READ_WITHIN_MS)
      expect(itsWork(tracker)).toBeUndefined()
      expect(claude.statesShown()).not.toContain('working')
    } finally {
      claude.ends()
    }
  }, 20_000)
})
