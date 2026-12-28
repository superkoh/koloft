import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-run-state-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import {
  type SessionTracker,
  aNewClaudeLostTrackOf,
  agentTaskId,
  BUILD_THEN_EXEC_TO_A_FILE,
  HOLD_MS,
  LEFT_BY_THE_TURN,
  SCAN_MS,
  SECOND_SID,
  SID,
  SILENCE_MS,
  THIRD_SID,
  appendJsonl,
  bindCaughtUp,
  claudeWrites,
  commandUseRec,
  copiedByABranch,
  goesOnInAnotherConversation,
  initialLines,
  jsonlPath,
  machineShell,
  mainAssistantRec,
  makeWorkspace,
  monitorAckRec,
  newTracker,
  parked,
  queueNotifRec,
  shellAckRec,
  shellEndedRec,
  shellTaskId,
  sleep,
  spawnRec,
  stageProcs,
  status,
  statusEdges,
  subagentRec,
  tabWithACommand,
  taskStopRec,
  useRunStateTrackers,
  waitFor,
  writeSubagentJsonl,
  writeTeammateJsonl
} from './helpers/sessionStatusBackground'

useRunStateTrackers()

const A_SESSION_THIS_TAB_NEVER_HELD = '55555555-5555-4555-8555-555555555555'

const TYPED_IN_THE_TAB = [
  { typed: '/clear', source: 'clear' },
  { typed: '/resume', source: 'resume' },
  { typed: '/branch', source: 'fork' }
] as const

function opensInAnotherTab(tracker: SessionTracker, firstTab: string, sid: string): void {
  const { cwd } = tracker.infoOf(firstTab)!
  const otherTab = `${firstTab}-other`
  tracker.track(otherTab, cwd, tracker.remoteOf(firstTab))
  tracker.bindSession(otherTab, jsonlPath(cwd, sid), sid, cwd, '', 'resume')
}

// CC§8
describe('what Claude left in the background over a /clear, a /resume or a /branch typed in the tab: the tab shows what still runs, never what ended or is not its own', () => {
  for (const where of ['this Mac', 'another machine'] as const) {
    // CC§8
    it(`on ${where}, a command that outlives a /clear goes on as before, though it writes into the old session's folder: the tab never leaves working, not even before the new conversation's first turn, and once its Stop lists the command it is still working under its command, then parked as a server Koloft can stop, until the new transcript says it ended; a shell the Stop does not list is this tab's when it writes into the folder of the conversation the tab left, and not when it writes into that of one the tab never held`, async () => {
      const tabId = `tabClear${where}`
      let serves = false
      const { tracker, stop } = await tabWithACommand(tabId, where, () => [
        machineShell('btoolu_r', { pid: 77, listening: serves }),
        machineShell('bunlisted', { pid: 78 }),
        machineShell('bstranger', { pid: 79 }, A_SESSION_THIS_TAB_NEVER_HELD)
      ])
      try {
        await tracker.reportTurnEnd(tabId, LEFT_BY_THE_TURN)
        const edges = statusEdges(tracker)
        const item = { id: 'btoolu_r', label: BUILD_THEN_EXEC_TO_A_FILE, stoppable: true }
        goesOnInAnotherConversation(tracker, tabId, 'clear')
        expect(parked(tracker, tabId)).toMatchObject([{ ...item, kind: 'command' }])
        await sleep(HOLD_MS + SCAN_MS * 2)
        expect(parked(tracker, tabId)).toMatchObject([{ ...item, kind: 'command' }])
        tracker.setStatus(tabId, 'working')
        await tracker.reportTurnEnd(tabId, LEFT_BY_THE_TURN)
        await sleep(SCAN_MS * 2)
        expect(edges).toEqual([])
        expect(status(tracker, tabId)).toBe('working')
        expect(parked(tracker, tabId)).toMatchObject([{ ...item, kind: 'command' }])
        serves = true
        await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'waiting', 6000)
        expect(parked(tracker, tabId)).toMatchObject([{ ...item, kind: 'server' }])
        expect(tracker.shellOfTask(tabId, 'btoolu_r')).toBe(77)
        expect(tracker.shellOfTask(tabId, 'bunlisted')).toBe(78)
        expect(tracker.shellOfTask(tabId, 'bstranger')).toBeUndefined()
        claudeWrites(tracker, tabId, shellEndedRec('toolu_r'))
        await waitFor(tracker, (s) => s.tabId === tabId && !s.background, 6000)
      } finally {
        stop()
      }
    }, 15_000)

    // CC§8
    it.each([
      ['a /clear typed at rest', 'clear', 'at rest'],
      ['a /resume typed at rest', 'resume', 'at rest'],
      ['a /branch typed at rest', 'fork', 'at rest'],
      [
        'a /clear typed during the turn, which Claude runs as the turn ends, so that its Stop and the new conversation reach Koloft together',
        'clear',
        'during the turn'
      ]
    ] as const)(
      `on ${where}, a command goes on through %s, and one that then ends before the new conversation's first turn rests the tab`,
      async (_, source, typed) => {
        const tabId = `tabEndsEarly${where}${source}${typed}`
        let runs = true
        const { tracker, stop } = await tabWithACommand(tabId, where, () =>
          runs ? [machineShell('btoolu_r')] : []
        )
        try {
          await tracker.reportTurnEnd(tabId, [])
          tracker.setStatus(tabId, 'working')
          const edges = statusEdges(tracker)
          if (typed === 'at rest') await tracker.reportTurnEnd(tabId, LEFT_BY_THE_TURN)
          else tracker.receive(tabId, { type: 'stop', reported: LEFT_BY_THE_TURN })
          goesOnInAnotherConversation(tracker, tabId, source)
          await sleep(HOLD_MS + SCAN_MS * 2)
          expect(edges).toEqual([])
          expect(parked(tracker, tabId)).toMatchObject([
            { id: 'btoolu_r', kind: 'command', state: 'working' }
          ])
          runs = false
          claudeWrites(tracker, tabId, shellEndedRec('toolu_r'))
          await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'waiting', SILENCE_MS)
          expect(parked(tracker, tabId)).toBeUndefined()
        } finally {
          stop()
        }
      }
    )

    // CC§8
    it(`on ${where}, commands stopped in the /tasks menu a moment before each of two /clears, which only the transcripts the tab left tell, are gone from the tab, while the one that still runs keeps it working`, async () => {
      const tabId = `tabStoppedBefore${where}`
      const { tracker, stop } = await tabWithACommand(tabId, where, () => [
        machineShell('btoolu_r')
      ])
      try {
        tracker.setStatus(tabId, 'working')
        await tracker.reportTurnEnd(tabId, [
          ...LEFT_BY_THE_TURN,
          { id: 'btoolu_first', type: 'shell' },
          { id: 'btoolu_second', type: 'shell' }
        ])
        const edges = statusEdges(tracker)
        claudeWrites(tracker, tabId, shellEndedRec('toolu_first', 'killed'))
        goesOnInAnotherConversation(tracker, tabId, 'clear')
        claudeWrites(tracker, tabId, shellEndedRec('toolu_second', 'killed'))
        goesOnInAnotherConversation(tracker, tabId, 'clear', THIRD_SID)
        await waitFor(tracker, (s) => s.tabId === tabId && s.background?.length === 1, SILENCE_MS)
        expect(parked(tracker, tabId)).toMatchObject([{ id: 'btoolu_r', state: 'working' }])
        expect(edges).toEqual([])
      } finally {
        stop()
      }
    })

    // CC§8
    it.each(TYPED_IN_THE_TAB)(
      `on ${where}, a command, a helper agent and a Monitor launched right before a $typed, whose launches Koloft had not read yet, show under their own words, not their task ids`,
      async ({ source }) => {
        const tabId = `tabUnread${where}${source}`
        const { tracker, stop } = await tabWithACommand(tabId, where, () => [
          machineShell('btoolu_late')
        ])
        try {
          await tracker.reportTurnEnd(tabId, [])
          tracker.setStatus(tabId, 'working')
          const { cwd, jsonlPath } = tracker.infoOf(tabId)!
          const launchesLand = (): void =>
            appendJsonl(jsonlPath!, [
              commandUseRec('toolu_late', cwd, 'npm run e2e'),
              shellAckRec('toolu_late', cwd),
              commandUseRec('toolu_ag', cwd, { description: 'Review the diff' }, 'Agent'),
              spawnRec('toolu_ag', cwd),
              commandUseRec('toolu_mon', cwd, 'tail -f /tmp/bot.log', 'Monitor'),
              monitorAckRec('toolu_mon', cwd)
            ])
          const theOldTranscriptIsPulledAfterTheNewOneIsBound = where === 'another machine'
          if (!theOldTranscriptIsPulledAfterTheNewOneIsBound) launchesLand()
          tracker.receive(tabId, {
            type: 'stop',
            reported: [
              { id: 'btoolu_late', type: 'shell' },
              { id: 'atoolu_ag', type: 'subagent' },
              { id: 'mtoolu_mon', type: 'shell' }
            ]
          })
          goesOnInAnotherConversation(tracker, tabId, source)
          if (theOldTranscriptIsPulledAfterTheNewOneIsBound) launchesLand()
          const labels = (s: { background?: { label: string }[] }): string[] =>
            (s.background ?? []).map((item) => item.label)
          await waitFor(
            tracker,
            (s) => s.tabId === tabId && labels(s).includes('npm run e2e'),
            SILENCE_MS
          )
          expect(parked(tracker, tabId)).toMatchObject([
            { id: 'btoolu_late', kind: 'command', label: 'npm run e2e' },
            { id: 'atoolu_ag', kind: 'agent', label: 'Review the diff' },
            { id: 'mtoolu_mon', kind: 'monitor', label: 'tail -f /tmp/bot.log' }
          ])
        } finally {
          stop()
        }
      }
    )

    // CC§8
    it.each([
      ['with no /clear before it', false],
      ['after a /clear', true]
    ])(
      `on ${where}, %s, a command that ends while the next turn runs, and one that ends while a question of that turn is open, leave the tab at once, while the one that still runs stays`,
      async (_, cleared) => {
        const tabId = `tabEndsMidTurn${where}${cleared}`
        const { tracker, stop } = await tabWithACommand(tabId, where, () => [
          machineShell('btoolu_r')
        ])
        try {
          tracker.setStatus(tabId, 'working')
          await tracker.reportTurnEnd(tabId, [
            ...LEFT_BY_THE_TURN,
            { id: 'btoolu_first', type: 'shell' },
            { id: 'btoolu_second', type: 'shell' }
          ])
          if (cleared) goesOnInAnotherConversation(tracker, tabId, 'clear')
          expect(parked(tracker, tabId)).toHaveLength(3)
          const listed = (count: number): Promise<unknown> =>
            waitFor(tracker, (s) => s.tabId === tabId && s.background?.length === count, SILENCE_MS)
          tracker.receive(tabId, { type: 'prompt' })
          claudeWrites(tracker, tabId, shellEndedRec('toolu_first'))
          await listed(2)
          expect(status(tracker, tabId)).toBe('working')
          tracker.receive(tabId, { type: 'notify', need: 'approval' })
          claudeWrites(tracker, tabId, shellEndedRec('toolu_second', 'killed'))
          await listed(1)
          expect(status(tracker, tabId)).toBe('approval')
          expect(parked(tracker, tabId)).toMatchObject([{ id: 'btoolu_r' }])
        } finally {
          stop()
        }
      }
    )

    // CC§8
    it(`on ${where}, a /clear typed right after a /resume, before Koloft has read the resumed conversation, shows none of the launches from an earlier life that conversation holds with no end, only what this tab still runs`, async () => {
      const tabId = `tabEarlierLife${where}`
      const { tracker, stop } = await tabWithACommand(tabId, where, () => [
        machineShell('btoolu_r')
      ])
      try {
        tracker.setStatus(tabId, 'working')
        await tracker.reportTurnEnd(tabId, LEFT_BY_THE_TURN)
        const { cwd } = tracker.infoOf(tabId)!
        const anHourAgo = new Date(Date.now() - 3_600_000).toISOString()
        goesOnInAnotherConversation(tracker, tabId, 'resume', SECOND_SID, [
          ...initialLines(cwd),
          ...[
            commandUseRec('toolu_old', cwd, 'npm run dev'),
            shellAckRec('toolu_old', cwd),
            commandUseRec('toolu_oldag', cwd, { description: 'Old review' }, 'Agent'),
            spawnRec('toolu_oldag', cwd)
          ].map((line) => ({ ...(line as object), timestamp: anHourAgo }))
        ])
        goesOnInAnotherConversation(tracker, tabId, 'clear', THIRD_SID)
        await sleep(HOLD_MS + SCAN_MS * 2)
        expect(parked(tracker, tabId)).toMatchObject([{ id: 'btoolu_r', state: 'working' }])
      } finally {
        stop()
      }
    })

    // CC§8
    it.each(TYPED_IN_THE_TAB)(
      `on ${where}, a helper agent that outlives a $typed typed in the tab keeps it working under its name past the silence cap, when all that shows it at work is its one long command, which no Stop lists and which writes into the folder of the conversation the tab left, until the new transcript says the helper ended`,
      async ({ source }) => {
        const tabId = `tabHelper${where}${source}`
        const { tracker, stop } = await tabWithACommand(tabId, where, () => [
          machineShell('bofthehelper')
        ])
        try {
          tracker.setStatus(tabId, 'working')
          const { cwd } = tracker.infoOf(tabId)!
          for (const line of [
            commandUseRec('toolu_ag', cwd, { description: 'Review the diff' }, 'Agent'),
            spawnRec('toolu_ag', cwd)
          ])
            claudeWrites(tracker, tabId, line)
          await tracker.reportTurnEnd(tabId, [{ id: 'atoolu_ag', type: 'subagent' }])
          const edges = statusEdges(tracker)
          goesOnInAnotherConversation(tracker, tabId, source)
          await sleep(SILENCE_MS + SCAN_MS * 2)
          expect(edges).toEqual([])
          expect(parked(tracker, tabId)).toEqual([
            { id: 'atoolu_ag', kind: 'agent', label: 'Review the diff', state: 'working' }
          ])
          claudeWrites(tracker, tabId, queueNotifRec('toolu_ag'))
          await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'waiting', 6000)
          expect(parked(tracker, tabId)).toBeUndefined()
        } finally {
          stop()
        }
      },
      12_000
    )

    // CC§8
    it(`on ${where}, a command and a helper agent that outlive a /branch stay on the tab when the conversation it left is opened again and the new Claude there writes that they did not finish, until the new transcript says they ended`, async () => {
      const tabId = `tabLeftOpensAgain${where}`
      const { tracker, stop } = await tabWithACommand(tabId, where, () => [
        machineShell('btoolu_r')
      ])
      try {
        tracker.setStatus(tabId, 'working')
        const { cwd, jsonlPath: left } = tracker.infoOf(tabId)!
        appendJsonl(left!, [
          commandUseRec('toolu_ag', cwd, { description: 'Review the diff' }, 'Agent'),
          spawnRec('toolu_ag', cwd)
        ])
        await tracker.reportTurnEnd(tabId, [
          ...LEFT_BY_THE_TURN,
          { id: 'atoolu_ag', type: 'subagent' }
        ])
        const edges = statusEdges(tracker)
        goesOnInAnotherConversation(tracker, tabId, 'fork')
        opensInAnotherTab(tracker, tabId, SID)
        appendJsonl(left!, [
          ...aNewClaudeLostTrackOf('Background shell command', 'toolu_r', shellTaskId('toolu_r')),
          ...aNewClaudeLostTrackOf(
            'Background agent "Review the diff"',
            'toolu_ag',
            agentTaskId('toolu_ag')
          )
        ])
        await sleep(HOLD_MS + SCAN_MS * 2)
        expect(parked(tracker, tabId)).toMatchObject([
          { id: 'btoolu_r', state: 'working' },
          { id: 'atoolu_ag', state: 'working' }
        ])
        expect(status(tracker, tabId)).toBe('working')
        claudeWrites(tracker, tabId, shellEndedRec('toolu_r'))
        claudeWrites(tracker, tabId, queueNotifRec('toolu_ag'))
        await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'waiting', 6000)
        expect(parked(tracker, tabId)).toBeUndefined()
        expect(edges).not.toContain('working')
      } finally {
        stop()
      }
    })

    // CC§8
    it(`on ${where}, a command left by a turn that ran longer than the silence cap keeps the tab working through a /clear that comes while Koloft cannot look at the programs`, async () => {
      const tabId = `tabLongTurn${where}`
      const { tracker, stop } = await tabWithACommand(tabId, where, () => null)
      try {
        tracker.setStatus(tabId, 'working')
        await sleep(SILENCE_MS + SCAN_MS)
        claudeWrites(tracker, tabId, mainAssistantRec(tracker.infoOf(tabId)!.cwd))
        await tracker.reportTurnEnd(tabId, LEFT_BY_THE_TURN)
        const edges = statusEdges(tracker)
        expect(status(tracker, tabId)).toBe('working')
        goesOnInAnotherConversation(tracker, tabId, 'clear')
        await sleep(SCAN_MS * 2)
        expect(edges).toEqual([])
        expect(parked(tracker, tabId)).toMatchObject([{ id: 'btoolu_r', state: 'working' }])
      } finally {
        stop()
      }
    })

    // CC§8
    it(`on ${where}, a teammate at work a moment before a /clear still shows as working after it, not as idle, and once Koloft reads its launch in the transcript the tab left it is not counted twice`, async () => {
      const tabId = `tabTeammate${where}`
      const { tracker, stop } = await tabWithACommand(tabId, where, () => [])
      try {
        tracker.setStatus(tabId, 'working')
        const { cwd, jsonlPath } = tracker.infoOf(tabId)!
        writeTeammateJsonl(cwd, SID, 'mate', [subagentRec(Date.now())])
        await sleep(SCAN_MS * 2)
        await tracker.reportTurnEnd(tabId, [{ id: 'tmate', type: 'teammate' }])
        const atWork = [{ id: 'tmate', kind: 'agent', label: 'teammate', state: 'working' }]
        expect(parked(tracker, tabId)).toEqual(atWork)
        appendJsonl(jsonlPath!, [spawnRec('toolu_mate', cwd, 'teammate_spawned')])
        goesOnInAnotherConversation(tracker, tabId, 'clear')
        expect(parked(tracker, tabId)).toEqual(atWork)
        await sleep(SCAN_MS * 2)
        const oneTeammate = [{ label: expect.stringMatching(/^(teammate|1 idle)$/) }]
        expect(parked(tracker, tabId)).toMatchObject(oneTeammate)
      } finally {
        stop()
      }
    })

    // CC§8
    it(`on ${where}, a command, a helper agent and a teammate whose launches Koloft had not read yet when a /clear came put nothing on the tab when the last Stop before it listed nothing, not even once Claude reminds that it waits`, async () => {
      const tabId = `tabNothingLeft${where}`
      const { tracker, stop } = await tabWithACommand(tabId, where, () => [])
      try {
        tracker.setStatus(tabId, 'working')
        await tracker.reportTurnEnd(tabId, [])
        const { cwd, jsonlPath } = tracker.infoOf(tabId)!
        const edges = statusEdges(tracker)
        appendJsonl(jsonlPath!, [
          commandUseRec('toolu_late', cwd, 'npm run e2e'),
          shellAckRec('toolu_late', cwd),
          spawnRec('toolu_ag', cwd),
          spawnRec('toolu_mate', cwd, 'teammate_spawned')
        ])
        goesOnInAnotherConversation(tracker, tabId, 'clear')
        await sleep(SCAN_MS * 2)
        await tracker.reportTurnEnd(tabId)
        expect(edges).toEqual([])
        expect(status(tracker, tabId)).toBe('waiting')
        expect(parked(tracker, tabId)).toBeUndefined()
      } finally {
        stop()
      }
    })

    // CC§8
    it.each([
      [
        'in the /tasks menu, which only the transcript the tab left tells',
        'menu',
        (file: string) => appendJsonl(file, [shellEndedRec('toolu_first', 'killed')])
      ],
      [
        "by a helper agent's TaskStop, which only the helper's own transcript in the left session's folder tells",
        'helper',
        (file: string, cwd: string) =>
          writeSubagentJsonl(cwd, SID, 'agent-helper.jsonl', [
            subagentRec(Date.now()),
            taskStopRec('toolu_first', cwd, 'npm run e2e')
          ])
      ]
    ])(
      `on ${where}, a command stopped %s, a moment before a /clear typed at rest leaves the tab with the first look after the /clear, with no scan to wait for`,
      async (_, how, isStopped) => {
        const tabId = `tabFirstLook${where}${how}`
        const { tracker, stop } = await tabWithACommand(tabId, where, () => [
          machineShell('btoolu_r')
        ])
        try {
          const { cwd, jsonlPath } = tracker.infoOf(tabId)!
          writeSubagentJsonl(cwd, SID, 'agent-helper.jsonl', [subagentRec(Date.now())])
          await sleep(SCAN_MS * 2)
          tracker.setStatus(tabId, 'working')
          await tracker.reportTurnEnd(tabId, [
            ...LEFT_BY_THE_TURN,
            { id: 'btoolu_first', type: 'shell' }
          ])
          expect(parked(tracker, tabId)).toHaveLength(2)
          isStopped(jsonlPath!, cwd)
          vi.useFakeTimers({ toFake: ['setInterval'] })
          goesOnInAnotherConversation(tracker, tabId, 'clear')
          await waitFor(tracker, (s) => s.tabId === tabId && s.background?.length === 1, SILENCE_MS)
          expect(parked(tracker, tabId)).toMatchObject([{ id: 'btoolu_r', state: 'working' }])
        } finally {
          vi.useRealTimers()
          stop()
        }
      }
    )

    const typed = where === 'this Mac' ? 'clear' : 'resume'
    // CC§8
    it(`on ${where}, a tab at rest stays at rest over a /${typed} typed in it, though the server parked there has just used the processor`, async () => {
      const tabId = `tabRestsOn${where}`
      let cpuMs = 0
      let usesTheProcessor = false
      const { tracker, stop } = await tabWithACommand(tabId, where, () => {
        if (usesTheProcessor) cpuMs += 60_000
        return [machineShell('btoolu_r', { listening: true, cpuMsByPid: new Map([[1, cpuMs]]) })]
      })
      try {
        tracker.setStatus(tabId, 'working')
        await tracker.reportTurnEnd(tabId, LEFT_BY_THE_TURN)
        await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'waiting', 6000)
        expect(parked(tracker, tabId)).toMatchObject([{ id: 'btoolu_r', kind: 'server' }])
        const edges = statusEdges(tracker)
        usesTheProcessor = true
        await waitFor(tracker, (s) => s.tabId === tabId && !s.background, 6000)
        goesOnInAnotherConversation(tracker, tabId, typed)
        await sleep(SCAN_MS * 2)
        expect(edges).not.toContain('working')
        expect(['waiting', 'idle']).toContain(status(tracker, tabId))
      } finally {
        stop()
      }
    }, 15_000)

    // CC§8
    it(`on ${where}, once the conversation a tab left by a /clear is open in another tab, a command that runs in its folder is the other tab's and no longer keeps a helper agent of the first tab going`, async () => {
      const tabId = `tabLeftIt${where}`
      const { tracker, stop } = await tabWithACommand(tabId, where, () => [
        machineShell('boftheothertab')
      ])
      try {
        tracker.setStatus(tabId, 'working')
        await tracker.reportTurnEnd(tabId, [{ id: 'atoolu_ag', type: 'subagent' }])
        goesOnInAnotherConversation(tracker, tabId, 'clear')
        expect(status(tracker, tabId)).toBe('working')
        opensInAnotherTab(tracker, tabId, SID)
        await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'waiting', SILENCE_MS * 2)
        expect(parked(tracker, tabId)).toBeUndefined()
      } finally {
        stop()
      }
    })
  }

  // CC§8
  it('on this Mac, a command in the folder of the conversation a tab left by a /clear counts as work of that tab, until that conversation is open in another tab', async () => {
    const { tracker } = await tabWithACommand('tabStillRuns', 'this Mac', () => [
      machineShell('bunlisted')
    ])
    await tracker.reportTurnEnd('tabStillRuns', [])
    goesOnInAnotherConversation(tracker, 'tabStillRuns', 'clear')
    expect(await tracker.workStillRunning('tabStillRuns')).toBe(true)
    opensInAnotherTab(tracker, 'tabStillRuns', SID)
    expect(await tracker.workStillRunning('tabStillRuns')).toBe(false)
  })

  // CC§8
  it.each(TYPED_IN_THE_TAB)(
    'a server and a Monitor parked before a $typed typed in the tab stay parked as they were, with the dot at rest all along, until the new transcript says they ended',
    async ({ source }) => {
      const tabId = `tabL14${source}`
      const cwd = makeWorkspace()
      const tracker = newTracker()
      const file = await bindCaughtUp(tracker, tabId, cwd, initialLines(cwd))
      tracker.setStatus(tabId, 'working')
      appendJsonl(file, [
        commandUseRec('toolu_mon', cwd, 'tail -f /tmp/bot.log', 'Monitor'),
        monitorAckRec('toolu_mon', cwd)
      ])
      stageProcs(tracker, { bsrv: { listening: true } })
      await tracker.reportTurnEnd(tabId, [
        { id: 'bsrv', type: 'shell' },
        { id: 'mtoolu_mon', type: 'shell' }
      ])
      await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'waiting', 6000)
      const before = parked(tracker, tabId)
      expect(before).toMatchObject([
        { id: 'bsrv', kind: 'server' },
        { id: 'mtoolu_mon', kind: 'monitor', label: 'tail -f /tmp/bot.log' }
      ])
      const edges = statusEdges(tracker)
      goesOnInAnotherConversation(tracker, tabId, source)
      expect(parked(tracker, tabId)).toEqual(before)
      await sleep(HOLD_MS + SCAN_MS * 2)
      expect(parked(tracker, tabId)).toEqual(before)
      stageProcs(tracker, {})
      claudeWrites(tracker, tabId, queueNotifRec('srv', 'enqueue', 'completed', 'bsrv'))
      claudeWrites(tracker, tabId, queueNotifRec('toolu_mon', 'enqueue', 'killed', 'mtoolu_mon'))
      await waitFor(tracker, (s) => s.tabId === tabId && !s.background, 6000)
      expect(edges).not.toContain('working')
    },
    15_000
  )

  // CC§5 CC§8
  it('on another machine, the transcript of a /branch that lands after its start hook, full of copied history, is read as history: the tab stays at rest with the Monitor parked there, nothing the history holds is announced or shown as running, and what Claude writes after it is announced', async () => {
    const tabId = 'tabBranchLandsLate'
    const { tracker, stop } = await tabWithACommand(tabId, 'another machine', () => [])
    try {
      const announced: string[] = []
      tracker.on('command-output', ({ text }) => announced.push(text))
      tracker.on('tool-done', ({ name }) => announced.push(name))
      tracker.on('did', ({ what }) => announced.push(what ?? ''))
      const printed = (text: string): unknown => ({
        type: 'system',
        subtype: 'local_command',
        content: `<local-command-stdout>${text}</local-command-stdout>`,
        timestamp: new Date().toISOString()
      })
      const { cwd, jsonlPath: left } = tracker.infoOf(tabId)!
      tracker.setStatus(tabId, 'working')
      appendJsonl(left!, [
        commandUseRec('toolu_mon', cwd, 'tail -f /tmp/bot.log', 'Monitor'),
        monitorAckRec('toolu_mon', cwd),
        commandUseRec('toolu_ag', cwd, { description: 'Review the diff' }, 'Agent'),
        spawnRec('toolu_ag', cwd),
        printed('Context Usage 14%')
      ])
      await expect.poll(() => announced).toContain('Context Usage 14%')
      expect(announced).toContain('Monitor')
      await tracker.reportTurnEnd(tabId, [{ id: 'mtoolu_mon', type: 'shell' }])
      await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'waiting', 6000)
      const before = parked(tracker, tabId)
      expect(before).toMatchObject([{ id: 'mtoolu_mon', kind: 'monitor' }])

      announced.length = 0
      const edges = statusEdges(tracker)
      const branch = jsonlPath(cwd, SECOND_SID)
      tracker.bindSession(tabId, branch, SECOND_SID, cwd, '', 'fork')
      await sleep(SCAN_MS * 2)
      appendJsonl(branch, copiedByABranch(left!))
      await sleep(HOLD_MS + SCAN_MS * 2)
      expect(edges).not.toContain('working')
      expect(parked(tracker, tabId)).toEqual(before)
      claudeWrites(tracker, tabId, printed('Context Usage 15%'))
      await expect.poll(() => announced).toEqual(['Context Usage 15%'])
      expect(status(tracker, tabId)).toBe('waiting')
      expect(parked(tracker, tabId)).toEqual(before)
    } finally {
      stop()
    }
  })

  it('a restarted tab, a new Claude that resumes the same conversation, starts at rest with an empty list, whatever the Claude before it left running, and a shell that writes into the folder of a conversation the Claude before it left is not its own', async () => {
    const { tracker } = await tabWithACommand('tabNewClaude', 'this Mac', () => [
      machineShell('btoolu_r'),
      machineShell('bofthenewclaude', {}, SECOND_SID)
    ])
    tracker.setStatus('tabNewClaude', 'working')
    await tracker.reportTurnEnd('tabNewClaude', LEFT_BY_THE_TURN)
    goesOnInAnotherConversation(tracker, 'tabNewClaude', 'clear')
    expect(status(tracker, 'tabNewClaude')).toBe('working')
    const { cwd } = tracker.infoOf('tabNewClaude')!
    tracker.track('tabNewClaude', cwd)
    goesOnInAnotherConversation(tracker, 'tabNewClaude', 'resume')
    await sleep(HOLD_MS + SCAN_MS)
    expect(status(tracker, 'tabNewClaude')).toBe('waiting')
    expect(parked(tracker, 'tabNewClaude')).toBeUndefined()
    await tracker.reportTurnEnd('tabNewClaude', [{ id: 'a1', type: 'subagent' }])
    expect(tracker.shellOfTask('tabNewClaude', 'bofthenewclaude')).toBe(1)
    expect(tracker.shellOfTask('tabNewClaude', 'btoolu_r')).toBeUndefined()
  })
})
