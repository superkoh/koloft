import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-run-state-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import {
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
  goesOnInAnotherConversation,
  initialLines,
  machineShell,
  makeWorkspace,
  monitorAckRec,
  newTracker,
  parked,
  queueNotifRec,
  shellAckRec,
  shellEndedRec,
  sleep,
  spawnRec,
  stageProcs,
  status,
  statusEdges,
  tabWithACommand,
  useRunStateTrackers,
  waitFor
} from './helpers/sessionStatusBackground'

useRunStateTrackers()

// CC§8
describe('what Claude left in the background over a /clear or a /resume typed in the tab: the tab shows what still runs, never what ended or is not its own', () => {
  for (const where of ['this Mac', 'another machine'] as const) {
    // CC§8
    it(`on ${where}, a command that outlives a /clear goes on as before, though it writes into the old session's folder: the tab never leaves working, not even before the new conversation's first turn, and once its Stop lists the command it is still working under its command, then parked as a server Koloft can stop, until the new transcript says it ended; one the Stop does not list is not this tab's`, async () => {
      const tabId = `tabClear${where}`
      let serves = false
      const { tracker, stop } = await tabWithACommand(tabId, where, () => [
        machineShell('btoolu_r', { pid: 77, listening: serves }),
        machineShell('bunlisted')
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
        expect(tracker.shellOfTask(tabId, 'bunlisted')).toBeUndefined()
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
    it.each(['clear', 'resume'] as const)(
      `on ${where}, a command, a helper agent and a Monitor launched right before a /%s, whose launches Koloft had not read yet, show under their own words, not their task ids`,
      async (source) => {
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
  }

  // CC§8
  it('on a remote tab, a helper agent whose end the new conversation tells before its launch in the old one has come over from the machine never shows as running', async () => {
    const { tracker, stop } = await tabWithACommand('tabEndFirst', 'another machine', () => [
      machineShell('btoolu_r')
    ])
    try {
      tracker.setStatus('tabEndFirst', 'working')
      await tracker.reportTurnEnd('tabEndFirst', LEFT_BY_THE_TURN)
      const { cwd, jsonlPath } = tracker.infoOf('tabEndFirst')!
      goesOnInAnotherConversation(tracker, 'tabEndFirst', 'clear')
      claudeWrites(tracker, 'tabEndFirst', queueNotifRec('toolu_late'))
      await sleep(SCAN_MS * 2)
      appendJsonl(jsonlPath!, [
        commandUseRec('toolu_late', cwd, { description: 'Review the diff' }, 'Agent'),
        spawnRec('toolu_late', cwd)
      ])
      await sleep(HOLD_MS + SCAN_MS)
      expect(parked(tracker, 'tabEndFirst')).toMatchObject([{ id: 'btoolu_r' }])
    } finally {
      stop()
    }
  })

  // CC§8
  it.each(['clear', 'resume'] as const)(
    'a server and a Monitor parked before a /%s typed in the tab stay parked as they were, with the dot at rest all along, until the new transcript says they ended',
    async (source) => {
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

  // CC§8
  it.each(['clear', 'resume'] as const)(
    'a helper agent that outlives a /%s typed in the tab keeps it working under its name past the silence cap, as a command of the helper runs, until the new transcript says it ended',
    async (source) => {
      const tabId = `tabHelper${source}`
      const cwd = makeWorkspace()
      const tracker = newTracker()
      const file = await bindCaughtUp(tracker, tabId, cwd, initialLines(cwd))
      stageProcs(tracker, { bofthehelper: {} })
      tracker.setStatus(tabId, 'working')
      appendJsonl(file, [
        commandUseRec('toolu_ag', cwd, { description: 'Review the diff' }, 'Agent'),
        spawnRec('toolu_ag', cwd)
      ])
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
    },
    12_000
  )

  it('a restarted tab, a new Claude that resumes the same conversation, starts at rest with an empty list, whatever the Claude before it left running', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabNewClaude', cwd, initialLines(cwd))
    tracker.setStatus('tabNewClaude', 'working')
    stageProcs(tracker, { bleft: {} })
    await tracker.reportTurnEnd('tabNewClaude', [{ id: 'bleft', type: 'shell' }])
    expect(status(tracker, 'tabNewClaude')).toBe('working')
    tracker.track('tabNewClaude', cwd)
    tracker.bindSession('tabNewClaude', file, SID, cwd, '', 'resume')
    await sleep(HOLD_MS + SCAN_MS)
    expect(status(tracker, 'tabNewClaude')).toBe('waiting')
    expect(parked(tracker, 'tabNewClaude')).toBeUndefined()
  })
})
