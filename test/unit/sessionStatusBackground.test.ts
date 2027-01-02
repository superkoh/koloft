import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import type { SessionStatus } from '@shared/types'
import type { SessionEvent } from '@shared/sessionEvent'
import { mirrorHookDir } from '../../src/main/remote/paths'
import type { ClaudeBackend, ClaudeBackendDeps } from '../../src/agents/claude/main/backend'
import {
  FROM_SESSION_FIELD,
  SENT_TO_A_SESSION_EVENT,
  TO_SESSION_FIELD
} from '../../src/agents/claude/main/claudeHooks'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-run-state-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import {
  HOLD_MS,
  SILENCE_MS,
  SCAN_MS,
  RESUME_MS,
  ACK_AGE_PAST_THE_TRUNCATION_TICK_YET_INSIDE_ITS_SILENCE_CAP_MS,
  sessionEventFromHook,
  runtimeOf,
  newTracker,
  sleep,
  home,
  makeWorkspace,
  writeJsonl,
  appendJsonl,
  writeSubagentJsonl,
  shellTaskId,
  spawnRec,
  forkedSkillRec,
  shellAckRec,
  shellEndedRec,
  notifText,
  attachNotifRec,
  queueNotifRec,
  interruptRec,
  promptRec,
  recordsOfAStopDuringATool,
  toolResultRec,
  COMPACT_THAT_WAITED_MS,
  monitorAckRec,
  mainAssistantRec,
  notifRec,
  subagentRec,
  initialLines,
  status,
  waitFor,
  SID,
  bindCaughtUp,
  stageProcs,
  commandUseRec,
  parked,
  useRunStateTrackers,
  type SessionTracker,
  aNewClaudeLostTrackOf
} from './helpers/sessionStatusBackground'
import { recordsOfABuiltInCommand, type BuiltInCommand } from './helpers/builtInCommandRecords'

useRunStateTrackers()

// CC§2
const bareCommand = (name: string): string =>
  `<command-message>${name.slice(1)}</command-message>\n<command-name>${name}</command-name>`

// CC§2
const goal = (what: string): string =>
  `<command-name>/goal</command-name>\n<command-message>goal</command-message>\n<command-args>${what}</command-args>`

describe('run-state vs background work: any live background task keeps the session working through a turn-end until it drains', () => {
  it('a live background spawn holds working through a turn-end (no waiting edge)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB1', cwd, initialLines(cwd))
    tracker.setStatus('tabB1', 'working')

    const edges: Array<{ prev?: SessionStatus; next: SessionStatus }> = []
    runtimeOf(tracker).on('status', (e: { prev?: SessionStatus; next: SessionStatus }) =>
      edges.push(e)
    )

    appendJsonl(file, [spawnRec('toolu_bg1', cwd)])
    await tracker.reportTurnEnd('tabB1')

    expect(status(tracker, 'tabB1')).toBe('working')
    expect(edges.find((e) => e.next === 'waiting')).toBeUndefined()
  })

  it("claude's 60-second 'waiting for your input' nudge is a turn-end, so live background work still holds working", async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB16', cwd, initialLines(cwd))
    tracker.setStatus('tabB16', 'working')
    appendJsonl(file, [spawnRec('toolu_bg16', cwd)])
    await tracker.reportTurnEnd('tabB16')
    expect(status(tracker, 'tabB16')).toBe('working')

    const edges: Array<{ prev?: SessionStatus; next: SessionStatus }> = []
    runtimeOf(tracker).on('status', (e: { prev?: SessionStatus; next: SessionStatus }) =>
      edges.push(e)
    )
    tracker.receive('tabB16', sessionEventFromHook('notify', 'Claude is waiting for your input')!)
    await sleep(200)

    expect(status(tracker, 'tabB16')).toBe('working')
    expect(edges).toEqual([])
  })

  it('a delivered task-notification drops its task; the next turn-end waits', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB2', cwd, initialLines(cwd))
    tracker.setStatus('tabB2', 'working')

    appendJsonl(file, [spawnRec('toolu_bg2', cwd)])
    await tracker.reportTurnEnd('tabB2')
    expect(status(tracker, 'tabB2')).toBe('working')

    appendJsonl(file, [notifRec('toolu_bg2', cwd)])
    await tracker.reportTurnEnd('tabB2')
    expect(status(tracker, 'tabB2')).toBe('waiting')
  })

  // CC§8
  it.each([
    ['the note Claude writes on --resume about work that was cut off starts no turn', false],
    ['a task notification without queueTranscriptOnly starts a turn', true]
  ])(
    '%s: so says the row of a tab at rest when it lands, and Koloft when it finds it on disk',
    async (_, startsATurn) => {
      const cwd = makeWorkspace()
      const history = [promptRec(cwd, 'do some work', 'prompt-1'), mainAssistantRec(cwd)]
      const notes = aNewClaudeLostTrackOf('Background shell command', 'toolu_cut', 'bcut').map(
        (record) => (startsATurn ? { ...record, queueTranscriptOnly: undefined } : record)
      )
      const tracker = newTracker()
      const landsLater = `tabNoteLands${startsATurn}`
      const file = await bindCaughtUp(tracker, landsLater, cwd, history)
      expect(status(tracker, landsLater)).toBe('waiting')
      appendJsonl(file, notes)
      await sleep(HOLD_MS + SCAN_MS * 2)
      expect(status(tracker, landsLater)).toBe(startsATurn ? 'working' : 'waiting')

      const another = newTracker()
      const onDisk = `tabNoteOnDisk${startsATurn}`
      await bindCaughtUp(another, onDisk, cwd, [...history, ...notes])
      expect(await another.anotherTurnIsOnDiskAfter(onDisk, 'prompt-1')).toBe(startsATurn)
      expect(status(another, onDisk)).toBe('waiting')
    }
  )

  it('failed / killed notifications are terminal too (dead tasks cannot pin working)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB3', cwd, initialLines(cwd))
    tracker.setStatus('tabB3', 'working')

    appendJsonl(file, [spawnRec('toolu_k1', cwd), spawnRec('toolu_k2', cwd)])
    await tracker.reportTurnEnd('tabB3')
    expect(status(tracker, 'tabB3')).toBe('working')

    appendJsonl(file, [notifRec('toolu_k1', cwd, 'killed'), notifRec('toolu_k2', cwd, 'failed')])
    await tracker.reportTurnEnd('tabB3')
    expect(status(tracker, 'tabB3')).toBe('waiting')
  })

  it('a silent acked task holds past the recency window, then self-releases at the silence cap', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB4', cwd, initialLines(cwd))
    tracker.setStatus('tabB4', 'working')

    appendJsonl(file, [spawnRec('toolu_slow', cwd)])
    await sleep(HOLD_MS + 200)
    await tracker.reportTurnEnd('tabB4')
    expect(status(tracker, 'tabB4')).toBe('working')

    await waitFor(tracker, (s) => s.tabId === 'tabB4' && s.status === 'waiting', 8000)
  }, 12_000)

  it('fresh subagent growth promotes a resting dot (Koloft bound mid-run, task list empty)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabB5', cwd, [...initialLines(cwd), spawnRec('toolu_old', cwd)])
    expect(status(tracker, 'tabB5')).toBe('waiting')

    await sleep(RESUME_MS + 300)
    writeSubagentJsonl(cwd, SID, 'agent-live.jsonl', [subagentRec(Date.now())])
    await waitFor(tracker, (s) => s.tabId === 'tabB5' && s.status === 'working', 8000)

    await waitFor(tracker, (s) => s.tabId === 'tabB5' && s.status === 'waiting', 8000)
  }, 20_000)

  // CC§8
  it('a subagent still writing when the only task its turn end named, its own shell, has ended holds the dot until it goes quiet, then rests it once, never blinking', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB5b', cwd, initialLines(cwd))
    tracker.setStatus('tabB5b', 'working')
    appendJsonl(file, [
      commandUseRec('toolu_sh5b', cwd, 'sleep 25'),
      shellAckRec('toolu_sh5b', cwd)
    ])
    stageProcs(tracker, { btoolu_sh5b: {} })
    await tracker.reportTurnEnd('tabB5b', [{ id: 'btoolu_sh5b', type: 'shell' }])
    expect(status(tracker, 'tabB5b')).toBe('working')

    const edges: SessionStatus[] = []
    runtimeOf(tracker).on('status', (e: { tabId: string; next: SessionStatus }) => {
      if (e.tabId === 'tabB5b') edges.push(e.next)
    })
    const lines: unknown[] = [subagentRec(Date.now())]
    writeSubagentJsonl(cwd, SID, 'agent-unlisted.jsonl', lines)
    stageProcs(tracker, {})
    appendJsonl(file, [shellEndedRec('toolu_sh5b')])
    const growthEnds = Date.now() + 2500
    while (Date.now() < growthEnds) {
      await sleep(50)
      lines.push(subagentRec(Date.now()))
      writeSubagentJsonl(cwd, SID, 'agent-unlisted.jsonl', lines)
    }
    await waitFor(tracker, (s) => s.tabId === 'tabB5b' && s.status === 'waiting', 8000)
    expect(edges).toEqual(['waiting'])
  }, 20_000)

  it('stale subagent content never promotes (record time, not fold time)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    writeSubagentJsonl(cwd, SID, 'agent-done.jsonl', [subagentRec(Date.now() - 60_000)])
    await bindCaughtUp(tracker, 'tabB6', cwd, initialLines(cwd))
    expect(status(tracker, 'tabB6')).toBe('waiting')

    await sleep(SCAN_MS * 4 + 200)
    expect(status(tracker, 'tabB6')).toBe('waiting')
  })

  it('a plain turn with no background goes waiting immediately', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabB7', cwd, initialLines(cwd))
    tracker.setStatus('tabB7', 'working')
    await tracker.reportTurnEnd('tabB7')
    expect(status(tracker, 'tabB7')).toBe('waiting')
  })

  it('approval is never overridden by background growth', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabB8', cwd, initialLines(cwd))
    tracker.setStatus('tabB8', 'approval')

    await sleep(RESUME_MS + 300)
    writeSubagentJsonl(cwd, SID, 'agent-live.jsonl', [subagentRec(Date.now())])
    await sleep(SCAN_MS * 4 + 200)
    expect(status(tracker, 'tabB8')).toBe('approval')
  })

  it('a new genuine prompt supersedes a deferred turn-end (no mid-turn waiting)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB9', cwd, initialLines(cwd))
    tracker.setStatus('tabB9', 'working')

    appendJsonl(file, [spawnRec('toolu_sup', cwd)])
    await tracker.reportTurnEnd('tabB9')
    expect(status(tracker, 'tabB9')).toBe('working')

    appendJsonl(file, [
      { type: 'user', message: { role: 'user', content: 'and another thing' }, cwd }
    ])
    await sleep(SILENCE_MS + SCAN_MS * 4)
    expect(status(tracker, 'tabB9')).toBe('working')
  }, 10_000)

  it('a turn that ran a FOREGROUND subagent rests immediately at turn-end', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB10', cwd, initialLines(cwd))
    tracker.setStatus('tabB10', 'working')

    writeSubagentJsonl(cwd, SID, 'agent-sync.jsonl', [subagentRec(Date.now())])
    await sleep(SCAN_MS + 100)
    appendJsonl(file, [
      {
        type: 'assistant',
        timestamp: new Date().toISOString(),
        message: { role: 'assistant', content: [{ type: 'text', text: 'all done' }] },
        cwd
      }
    ])
    await tracker.reportTurnEnd('tabB10')
    expect(status(tracker, 'tabB10')).toBe('waiting')
  })

  it('a prompt racing an in-flight turn-end wins (no stale waiting applied)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabB11', cwd, initialLines(cwd))
    tracker.setStatus('tabB11', 'working')

    const turnEnd = tracker.reportTurnEnd('tabB11')
    tracker.setStatus('tabB11', 'working')
    await turnEnd
    expect(status(tracker, 'tabB11')).toBe('working')
  })

  it('a transcript truncation mid-hold still lands the deferred waiting', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB12', cwd, initialLines(cwd))
    tracker.setStatus('tabB12', 'working')

    appendJsonl(file, [spawnRec('toolu_rot', cwd)])
    await tracker.reportTurnEnd('tabB12')
    expect(status(tracker, 'tabB12')).toBe('working')

    fs.writeFileSync(file, JSON.stringify(initialLines(cwd)[0]) + '\n')
    await waitFor(tracker, (s) => s.tabId === 'tabB12' && s.status === 'waiting', 8000)
  }, 12_000)

  it('a live spawn ack inside the catch-up batch still enters the task list', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    tracker.track('tabB13', cwd)
    const file = writeJsonl(cwd, SID, initialLines(cwd))
    tracker.bindSession('tabB13', file, SID, cwd)
    appendJsonl(file, [spawnRec('toolu_race', cwd)])
    await waitFor(tracker, (s) => s.tabId === 'tabB13' && s.title === 'do some work')
    tracker.setStatus('tabB13', 'working')
    await tracker.reportTurnEnd('tabB13')
    expect(status(tracker, 'tabB13')).toBe('working')
  })

  it.each([
    { source: 'startup', atTheTurnEnd: 'working' },
    { source: 'resume', atTheTurnEnd: 'waiting' }
  ])(
    'a background task started before the tab was tied to a session whose start hook says "$source" leaves the tab $atTheTurnEnd when the turn ends',
    async ({ source, atTheTurnEnd }) => {
      const cwd = makeWorkspace()
      const tracker = newTracker()
      const justBeforeTheTie = { timestamp: new Date(Date.now() - 400).toISOString() }
      const spawn = { ...(spawnRec('toolu_first', cwd) as object), ...justBeforeTheTie }
      tracker.track('tabB14', cwd)
      const file = writeJsonl(cwd, SID, [...initialLines(cwd), spawn])
      tracker.bindSession('tabB14', file, SID, cwd, '', source)
      await waitFor(tracker, (s) => s.tabId === 'tabB14' && s.title === 'do some work')
      tracker.setStatus('tabB14', 'working')
      await tracker.reportTurnEnd('tabB14')
      expect(status(tracker, 'tabB14')).toBe(atTheTurnEnd)
    }
  )

  it('a Stop right after a granted approval still lands waiting (recovery must not eat it)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB14', cwd, initialLines(cwd))
    tracker.setStatus('tabB14', 'approval')

    appendJsonl(file, [
      {
        type: 'assistant',
        timestamp: new Date().toISOString(),
        message: { role: 'assistant', content: [{ type: 'text', text: 'granted; done' }] },
        cwd
      }
    ])
    await tracker.reportTurnEnd('tabB14')
    expect(status(tracker, 'tabB14')).toBe('waiting')
  })

  it('a status listener that throws mid-parse cannot swallow the one Stop a turn gets', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB20', cwd, initialLines(cwd))
    tracker.setStatus('tabB20', 'approval')
    runtimeOf(tracker).on('status', (e: { tabId: string; next: SessionStatus }) => {
      if (e.tabId === 'tabB20' && e.next === 'working') throw new Error('listener failed')
    })

    appendJsonl(file, [mainAssistantRec(cwd)])
    await tracker.reportTurnEnd('tabB20')
    expect(status(tracker, 'tabB20')).toBe('waiting')
  })

  it("the ending turn's own late-folded prompt record must NOT eat its Stop", async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB15', cwd, initialLines(cwd))
    tracker.setStatus('tabB15', 'working')

    appendJsonl(file, [
      {
        type: 'user',
        timestamp: new Date().toISOString(),
        message: { role: 'user', content: 'the very turn this Stop ends' },
        cwd
      },
      {
        type: 'assistant',
        timestamp: new Date().toISOString(),
        message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
        cwd
      }
    ])
    await tracker.reportTurnEnd('tabB15')
    expect(status(tracker, 'tabB15')).toBe('waiting')
  })

  it('a truncation mid-hold keeps live spawn acks in the task list', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB17', cwd, initialLines(cwd))
    tracker.setStatus('tabB17', 'working')

    const ackAt = Date.now()
    const ack = spawnRec('toolu_keep', cwd)
    const padding = {
      type: 'assistant',
      timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(2000) }] },
      cwd
    }
    appendJsonl(file, [ack, padding])
    await tracker.reportTurnEnd('tabB17')
    expect(status(tracker, 'tabB17')).toBe('working')

    fs.writeFileSync(
      file,
      [...initialLines(cwd), ack].map((l) => JSON.stringify(l)).join('\n') + '\n'
    )
    await sleep(ackAt + ACK_AGE_PAST_THE_TRUNCATION_TICK_YET_INSIDE_ITS_SILENCE_CAP_MS - Date.now())
    expect(status(tracker, 'tabB17')).toBe('working')

    appendJsonl(file, [notifRec('toolu_keep', cwd)])
    await tracker.reportTurnEnd('tabB17')
    expect(status(tracker, 'tabB17')).toBe('waiting')
  }, 12_000)

  // CC§8
  it('a cloud agent (remote_launched) holds working — it has no local transcript', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabR1', cwd, initialLines(cwd))
    tracker.setStatus('tabR1', 'working')

    appendJsonl(file, [
      spawnRec('toolu_remote', cwd, 'remote_launched', { taskType: 'remote_agent' })
    ])
    await tracker.reportTurnEnd('tabR1')
    expect(status(tracker, 'tabR1')).toBe('working')

    appendJsonl(file, [attachNotifRec('toolu_remote', cwd)])
    await tracker.reportTurnEnd('tabR1')
    expect(status(tracker, 'tabR1')).toBe('waiting')
  })

  // CC§8
  it('a Workflow run holds working, and its nested agent transcripts keep it fresh', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabW1', cwd, initialLines(cwd))
    tracker.setStatus('tabW1', 'working')

    appendJsonl(file, [
      spawnRec('toolu_wf', cwd, 'async_launched', {
        taskType: 'local_workflow',
        runId: 'wf_abc123',
        workflowName: 'review-changes'
      })
    ])
    await tracker.reportTurnEnd('tabW1')
    expect(status(tracker, 'tabW1')).toBe('working')

    await sleep(HOLD_MS + 100)
    writeSubagentJsonl(cwd, SID, 'agent-1.jsonl', [subagentRec(Date.now())], 'workflows/wf_abc123')
    await sleep(SCAN_MS * 3)
    await tracker.reportTurnEnd('tabW1')
    expect(status(tracker, 'tabW1')).toBe('working')
  }, 10_000)

  it('a workflow agent deep under subagents/ promotes a resting dot', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabW2', cwd, initialLines(cwd))
    expect(status(tracker, 'tabW2')).toBe('waiting')

    await sleep(RESUME_MS + 300)
    writeSubagentJsonl(cwd, SID, 'agent-7.jsonl', [subagentRec(Date.now())], 'workflows/wf_deep')
    await waitFor(tracker, (s) => s.tabId === 'tabW2' && s.status === 'working', 8000)
  }, 12_000)

  it('a shell the model is BLOCKED on holds working (auto-backgrounded at its timeout)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabS1', cwd, initialLines(cwd))
    tracker.setStatus('tabS1', 'working')

    appendJsonl(file, [shellAckRec('toolu_build', cwd, { timedOutAfterMs: 120_000 })])
    await tracker.reportTurnEnd('tabS1')
    expect(status(tracker, 'tabS1')).toBe('working')

    appendJsonl(file, [
      queueNotifRec('toolu_build', 'enqueue', 'completed', shellTaskId('toolu_build'))
    ])
    await tracker.reportTurnEnd('tabS1')
    expect(status(tracker, 'tabS1')).toBe('waiting')
  })

  it('a shell the USER parked with Ctrl+B holds working too', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabS2', cwd, initialLines(cwd))
    tracker.setStatus('tabS2', 'working')

    appendJsonl(file, [shellAckRec('toolu_ctrlb', cwd, { backgroundedByUser: true })])
    await tracker.reportTurnEnd('tabS2')
    expect(status(tracker, 'tabS2')).toBe('working')
  })

  it('a plain run_in_background shell holds working until its exit notification', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabS3', cwd, initialLines(cwd))
    tracker.setStatus('tabS3', 'working')

    appendJsonl(file, [shellAckRec('toolu_devserver', cwd)])
    await tracker.reportTurnEnd('tabS3')
    expect(status(tracker, 'tabS3')).toBe('working')

    appendJsonl(file, [
      queueNotifRec('toolu_devserver', 'enqueue', 'completed', shellTaskId('toolu_devserver'))
    ])
    await tracker.reportTurnEnd('tabS3')
    expect(status(tracker, 'tabS3')).toBe('waiting')
  })

  it('a Monitor acked before any report is parked at the turn-end, and its notification clears the badge', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabS4', cwd, initialLines(cwd))
    tracker.setStatus('tabS4', 'working')

    appendJsonl(file, [monitorAckRec('toolu_mon', cwd)])
    await tracker.reportTurnEnd('tabS4')
    expect(status(tracker, 'tabS4')).toBe('waiting')
    expect(parked(tracker, 'tabS4')).toEqual([
      { id: 'mtoolu_mon', kind: 'monitor', label: 'mtoolu_mon', state: 'waiting' }
    ])

    appendJsonl(file, [attachNotifRec('toolu_mon', cwd, 'completed', 'mtoolu_mon')])
    await waitFor(tracker, (s) => s.tabId === 'tabS4' && s.background === undefined, 6000)
  }, 10_000)

  // CC§8
  it('a skill forked into the background holds working — its own wrap-up must not rest the dot', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabF1', cwd, initialLines(cwd))
    tracker.setStatus('tabF1', 'working')

    const edges: Array<{ prev?: SessionStatus; next: SessionStatus }> = []
    runtimeOf(tracker).on('status', (e: { prev?: SessionStatus; next: SessionStatus }) =>
      edges.push(e)
    )

    writeSubagentJsonl(cwd, SID, 'agent-forked.jsonl', [subagentRec(Date.now() - 1000)])
    appendJsonl(file, [forkedSkillRec('toolu_fork', cwd), mainAssistantRec(cwd)])
    await tracker.reportTurnEnd('tabF1')

    expect(status(tracker, 'tabF1')).toBe('working')
    expect(edges.find((e) => e.next === 'waiting')).toBeUndefined()
  })

  it('a forked skill retires on its terminal task-notification', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabF2', cwd, initialLines(cwd))
    tracker.setStatus('tabF2', 'working')

    appendJsonl(file, [forkedSkillRec('toolu_fork2', cwd)])
    await tracker.reportTurnEnd('tabF2')
    expect(status(tracker, 'tabF2')).toBe('working')

    appendJsonl(file, [notifRec('toolu_fork2', cwd)])
    await tracker.reportTurnEnd('tabF2')
    expect(status(tracker, 'tabF2')).toBe('waiting')
  })

  // CC§8
  it('a fork with no background flag never enters the task list (its result is already final)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabF3', cwd, initialLines(cwd))
    tracker.setStatus('tabF3', 'working')

    appendJsonl(file, [forkedSkillRec('toolu_sync_fork', cwd, false)])
    await tracker.reportTurnEnd('tabF3')
    expect(status(tracker, 'tabF3')).toBe('waiting')
  })

  // CC§8
  it("a background shell stopped via the UI retires on its 'stopped' notification", async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabS5', cwd, initialLines(cwd))
    tracker.setStatus('tabS5', 'working')

    appendJsonl(file, [shellAckRec('toolu_stopme', cwd)])
    await tracker.reportTurnEnd('tabS5')
    expect(status(tracker, 'tabS5')).toBe('working')

    appendJsonl(file, [
      queueNotifRec('toolu_stopme', 'enqueue', 'stopped', shellTaskId('toolu_stopme'))
    ])
    await tracker.reportTurnEnd('tabS5')
    expect(status(tracker, 'tabS5')).toBe('waiting')
  })

  // CC§8
  it('every delivered-notification shape retires its task (attachment / queue-op / legacy)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabN1', cwd, initialLines(cwd))
    tracker.setStatus('tabN1', 'working')

    for (const [id, notif] of [
      ['toolu_n_attach', attachNotifRec('toolu_n_attach', cwd)],
      ['toolu_n_queue', queueNotifRec('toolu_n_queue')],
      ['toolu_n_legacy', notifRec('toolu_n_legacy', cwd)]
    ] as Array<[string, unknown]>) {
      appendJsonl(file, [spawnRec(id, cwd)])
      await tracker.reportTurnEnd('tabN1')
      expect(status(tracker, 'tabN1')).toBe('working')

      appendJsonl(file, [notif])
      await tracker.reportTurnEnd('tabN1')
      expect(status(tracker, 'tabN1')).toBe('waiting')
      tracker.setStatus('tabN1', 'working')
    }
  }, 15_000)

  it('a NON-terminal task-notification does not retire a live task', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabN2', cwd, initialLines(cwd))
    tracker.setStatus('tabN2', 'working')

    appendJsonl(file, [spawnRec('toolu_prog', cwd)])
    await tracker.reportTurnEnd('tabN2')
    expect(status(tracker, 'tabN2')).toBe('working')

    appendJsonl(file, [attachNotifRec('toolu_prog', cwd, 'running')])
    await tracker.reportTurnEnd('tabN2')
    expect(status(tracker, 'tabN2')).toBe('working')
  })

  it('a notification quoted inside ordinary tool output cannot retire a task', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabN3', cwd, initialLines(cwd))
    tracker.setStatus('tabN3', 'working')

    appendJsonl(file, [spawnRec('toolu_quoted', cwd)])
    await tracker.reportTurnEnd('tabN3')
    expect(status(tracker, 'tabN3')).toBe('working')

    appendJsonl(file, [
      {
        type: 'user',
        timestamp: new Date().toISOString(),
        toolUseResult: { stdout: notifText('toolu_quoted', 'completed'), stderr: '' },
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_grep',
              content: notifText('toolu_quoted', 'completed')
            }
          ]
        },
        cwd
      }
    ])
    await tracker.reportTurnEnd('tabN3')
    expect(status(tracker, 'tabN3')).toBe('working')
  })

  // CC§8
  it('the wrap-up turn after a drain raises exactly one turn-done', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabD1', cwd, initialLines(cwd))
    tracker.setStatus('tabD1', 'working')

    const edges: Array<{ prev?: SessionStatus; next: SessionStatus }> = []
    runtimeOf(tracker).on('status', (e: { prev?: SessionStatus; next: SessionStatus }) =>
      edges.push(e)
    )

    appendJsonl(file, [spawnRec('toolu_wrap', cwd)])
    await tracker.reportTurnEnd('tabD1')
    expect(status(tracker, 'tabD1')).toBe('working')

    appendJsonl(file, [attachNotifRec('toolu_wrap', cwd)])
    const until = Date.now() + HOLD_MS * 2
    while (Date.now() < until) {
      appendJsonl(file, [mainAssistantRec(cwd)])
      await sleep(Math.max(20, Math.floor(HOLD_MS / 4)))
    }
    expect(status(tracker, 'tabD1')).toBe('working')

    await tracker.reportTurnEnd('tabD1')
    expect(status(tracker, 'tabD1')).toBe('waiting')
    expect(edges.filter((e) => e.next === 'waiting')).toHaveLength(1)
  }, 10_000)

  // CC§2
  it('interleaved sidechain records read as background, not main-loop, activity', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabX1', cwd, initialLines(cwd))
    tracker.setStatus('tabX1', 'working')

    appendJsonl(file, [spawnRec('toolu_side', cwd)])
    await sleep(SILENCE_MS + 100)
    const now = Date.now()
    appendJsonl(file, [mainAssistantRec(cwd, now - 200), mainAssistantRec(cwd, now, true)])
    await tracker.reportTurnEnd('tabX1')
    expect(status(tracker, 'tabX1')).toBe('working')
  })

  // CC§2
  it("a subagent's own prompt in the main transcript is not the user's: a held turn still self-releases", async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabX2', cwd, initialLines(cwd))
    tracker.setStatus('tabX2', 'working')

    appendJsonl(file, [spawnRec('toolu_side', cwd)])
    await tracker.reportTurnEnd('tabX2')
    expect(status(tracker, 'tabX2')).toBe('working')

    appendJsonl(file, [
      {
        type: 'user',
        timestamp: new Date().toISOString(),
        isSidechain: true,
        message: { role: 'user', content: 'look through the logs' },
        cwd
      },
      mainAssistantRec(cwd, Date.now(), true)
    ])
    await waitFor(tracker, (s) => s.tabId === 'tabX2' && s.status === 'waiting', 8000)
  }, 12_000)

  it('a turn-end racing the watch-tick parse of its own spawn ack still holds', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabB18', cwd, initialLines(cwd))
    tracker.setStatus('tabB18', 'working')

    const first = tracker.reportTurnEnd('tabB18')
    appendJsonl(file, [spawnRec('toolu_coal', cwd)])
    const second = tracker.reportTurnEnd('tabB18')
    await Promise.all([first, second])
    expect(status(tracker, 'tabB18')).toBe('working')
  })
})

// CC§8
describe("run-state from the turn-end payload: the Stop hook's own task list decides, and a spawn ack only adds to it", () => {
  it('a reported live task holds working with NO ack in the transcript at all', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabP1', cwd, initialLines(cwd))
    tracker.setStatus('tabP1', 'working')

    const edges: Array<{ prev?: SessionStatus; next: SessionStatus }> = []
    runtimeOf(tracker).on('status', (e: { prev?: SessionStatus; next: SessionStatus }) =>
      edges.push(e)
    )

    await tracker.reportTurnEnd('tabP1', [
      { id: 'a1', type: 'subagent' },
      { id: 'a2', type: 'subagent' }
    ])
    expect(status(tracker, 'tabP1')).toBe('working')
    expect(edges.find((e) => e.next === 'waiting')).toBeUndefined()
  })

  // CC§8
  it('a reported empty list rests the dot even after a spawn ack this turn', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabP2', cwd, initialLines(cwd))
    tracker.setStatus('tabP2', 'working')

    appendJsonl(file, [spawnRec('toolu_mate', cwd, 'teammate_spawned')])
    await tracker.reportTurnEnd('tabP2', [])
    expect(status(tracker, 'tabP2')).toBe('waiting')
  })

  it('a reported task holds past the recency window with no ack on disk', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabP5', cwd, initialLines(cwd))
    tracker.setStatus('tabP5', 'working')

    await tracker.reportTurnEnd('tabP5', [{ id: 'a1', type: 'subagent' }])
    await sleep(HOLD_MS + SCAN_MS + 150)
    expect(status(tracker, 'tabP5')).toBe('working')
  }, 12_000)

  it('a reported hold still self-releases at the silence cap (tasks died silently)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    await bindCaughtUp(tracker, 'tabP6', cwd, initialLines(cwd))
    tracker.setStatus('tabP6', 'working')

    await tracker.reportTurnEnd('tabP6', [{ id: 'a1', type: 'subagent' }])
    await waitFor(tracker, (s) => s.tabId === 'tabP6' && s.status === 'waiting', 8000)
  }, 12_000)
})

// CC§2
describe('Esc interrupt as turn-end: no Stop ever fires, so the interrupt record ends the turn, gated on background work like a Stop', () => {
  it('an interrupt mid-turn lands waiting (no Stop hook ever fires)', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabI1', cwd, initialLines(cwd))
    tracker.setStatus('tabI1', 'working')

    appendJsonl(file, [interruptRec(cwd)])
    await waitFor(tracker, (s) => s.tabId === 'tabI1' && s.status === 'waiting', 8000)
  }, 12_000)

  it('an interrupt at a permission prompt lands waiting, never working', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabI2', cwd, initialLines(cwd))
    tracker.setStatus('tabI2', 'approval')

    const edges: Array<{ prev?: SessionStatus; next: SessionStatus }> = []
    runtimeOf(tracker).on('status', (e: { prev?: SessionStatus; next: SessionStatus }) =>
      edges.push(e)
    )

    appendJsonl(file, [interruptRec(cwd, Date.now(), true)])
    await waitFor(tracker, (s) => s.tabId === 'tabI2' && s.status === 'waiting', 8000)
    expect(edges.some((e) => e.next === 'working')).toBe(false)
  }, 12_000)

  it('an Esc on a question lands waiting though the question leaves the screen just after the interrupt is written', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabI9', cwd, initialLines(cwd))
    tracker.setStatus('tabI9', 'working')
    runtimeOf(tracker).showDialog('tabI9', true)
    expect(status(tracker, 'tabI9')).toBe('approval')
    const escAt = Date.now()
    await sleep(10)
    runtimeOf(tracker).showDialog('tabI9', false)

    appendJsonl(file, [interruptRec(cwd, escAt, true)])
    await waitFor(tracker, (s) => s.tabId === 'tabI9' && s.status === 'waiting', 8000)
  }, 12_000)

  it('an interrupt with live background tasks holds working until the drain', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabI3', cwd, initialLines(cwd))
    tracker.setStatus('tabI3', 'working')

    appendJsonl(file, [spawnRec('toolu_esc_bg', cwd), interruptRec(cwd)])
    await sleep(SCAN_MS * 4 + 200)
    expect(status(tracker, 'tabI3')).toBe('working')

    appendJsonl(file, [attachNotifRec('toolu_esc_bg', cwd)])
    await waitFor(tracker, (s) => s.tabId === 'tabI3' && s.status === 'waiting', 8000)
  }, 12_000)

  it('an interrupt followed by a queued prompt in the same batch stays working', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabI4', cwd, initialLines(cwd))
    tracker.setStatus('tabI4', 'working')

    const edges: Array<{ prev?: SessionStatus; next: SessionStatus }> = []
    runtimeOf(tracker).on('status', (e: { prev?: SessionStatus; next: SessionStatus }) =>
      edges.push(e)
    )

    appendJsonl(file, [
      interruptRec(cwd),
      {
        type: 'user',
        timestamp: new Date().toISOString(),
        message: { role: 'user', content: 'try again' },
        cwd
      }
    ])
    await sleep(SCAN_MS * 4 + 200)
    expect(status(tracker, 'tabI4')).toBe('working')
    expect(edges.some((e) => e.next === 'waiting')).toBe(false)
  }, 10_000)

  it('a hook transition newer than the interrupt record outranks it', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabI5', cwd, initialLines(cwd))

    appendJsonl(file, [interruptRec(cwd, Date.now() - 100)])
    tracker.setStatus('tabI5', 'working')
    await sleep(SCAN_MS * 4 + 200)
    expect(status(tracker, 'tabI5')).toBe('working')
  }, 10_000)

  it('a historical interrupt in the catch-up replay drives nothing', async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const tracker2 = tracker
    const old = interruptRec(cwd, Date.now() - 60_000)
    await bindCaughtUp(tracker2, 'tabI6', cwd, [...initialLines(cwd), old])
    expect(status(tracker2, 'tabI6')).toBe('waiting')

    tracker2.setStatus('tabI6', 'working')
    await sleep(SCAN_MS * 3 + 200)
    expect(status(tracker2, 'tabI6')).toBe('working')
  }, 10_000)
})

const ENDS_WITHIN_ABOUT_A_SECOND_MS = 2500
const A_WAITING_LINE_IS_READ_WITHIN_MS = 3000
const A_SLOWER_COMPACT_MS = 3000
const SOONER_THAN_THE_LONG_WAIT_MS = 4500
const WITHIN_THAT_SECOND_MS = 400
const A_MACHINES_CLOCK_IS_BEHIND_MS = 5000
const KOLOFT_HAS_TAKEN_THE_HOOK_AS_THE_END_OR_NOT_MS = 6500

type SeenTab = { tracker: SessionTracker; file: string; cwd: string; waitingEdges: () => number }

async function tabInTurnA(
  tabId: string,
  prompt = 'do A',
  onAMachine = false,
  turnOrigin?: 'peer' | 'scheduled'
): Promise<SeenTab> {
  const cwd = makeWorkspace()
  const tracker = newTracker()
  const file = await bindCaughtUp(tracker, tabId, cwd, initialLines(cwd), onAMachine)
  const edges: SessionStatus[] = []
  tracker.receive(tabId, { type: 'prompt' })
  appendJsonl(file, [promptRec(cwd, prompt, 'A', turnOrigin)])
  await sleep(SCAN_MS * 4)
  runtimeOf(tracker).on('status', (e: { next: SessionStatus }) => edges.push(e.next))
  return { tracker, file, cwd, waitingEdges: () => edges.filter((e) => e === 'waiting').length }
}

interface HookLog {
  inTheHookLog: (event: string, more: object) => void
  everyLineIsRead: () => Promise<void>
  waitOnItsAnswer: Set<string>
  questionOpen: () => unknown
}

async function hookLogOf(
  tracker: SessionTracker,
  tabId: string,
  onAMachine: boolean
): Promise<HookLog> {
  const { ClaudeBackend } = await import('../../src/agents/claude/main/backend')
  const userData = fs.mkdtempSync(path.join(home, 'user-data-'))
  const hooks = onAMachine ? mirrorHookDir(userData, 'devbox') : path.join(userData, 'hooks')
  fs.mkdirSync(hooks, { recursive: true })
  let endsOfTheLogRead = 0
  const waitOnItsAnswer = new Set<string>()
  runtimeOf(tracker).on('status', ({ next }) => {
    if (next === 'waiting' || next === 'idle') waitOnItsAnswer.clear()
  })
  const backend: ClaudeBackend = new ClaudeBackend({
    pty: {
      get: (id: string) => (id === tabId ? { alive: true } : undefined),
      pidOf: () => undefined,
      clearResumeIntent: () => {}
    },
    tracker,
    hosts: { machine: () => ({ tmux: { rename: async () => false } }) },
    remoteTargets: () => [{ host: 'devbox', paths: [] }],
    machines: {
      newInTheMirrorSince: () => 0,
      sizeInTheMirrorBeforeThisRun: () => 0,
      mirrorPulledThisRun: () => true
    },
    sessionRebound: () => {},
    store: () => ({ onSessionStart: () => {}, onSessionBound: () => {} }),
    userData: () => userData,
    screenLines: async () => [],
    messaged: (_: string, from: string) => waitOnItsAnswer.add(from),
    sentItself: () => endsOfTheLogRead++,
    events: (id: string, event: SessionEvent) => backend.observe(id, event)
  } as unknown as ClaudeBackendDeps)
  if (onAMachine) backend.watchRemoteHookMirrors()
  else backend.watchLocalHooks(hooks)
  const inTheHookLog: HookLog['inTheHookLog'] = (event, more) => {
    const line = { tabId, event, sessionId: SID, message: '', tmux: `k-${SID}`, ...more }
    appendJsonl(path.join(hooks, `${tabId}.status.jsonl`), [line])
  }
  return {
    inTheHookLog,
    everyLineIsRead: async () => {
      const before = endsOfTheLogRead
      inTheHookLog(SENT_TO_A_SESSION_EVENT, { [TO_SESSION_FIELD]: SID })
      await expect.poll(() => endsOfTheLogRead, { timeout: 10_000 }).toBe(before + 1)
    },
    waitOnItsAnswer,
    questionOpen: () => backend.askNow(tabId)?.what
  }
}

// CC§2
async function tabInTurnARecordReadFirst(
  tabId: string,
  onAMachine: boolean,
  itsEscToo = false
): Promise<{
  tracker: SessionTracker
  file: string
  cwd: string
  inTheHookLog: HookLog['inTheHookLog']
}> {
  const cwd = makeWorkspace()
  const tracker = newTracker()
  const file = await bindCaughtUp(tracker, tabId, cwd, initialLines(cwd), onAMachine)
  const { inTheHookLog } = await hookLogOf(tracker, tabId, onAMachine)
  const askedAt = Math.floor(Date.now() / 1000) - 3
  const timestamp = new Date(askedAt * 1000 + WITHIN_THAT_SECOND_MS).toISOString()
  appendJsonl(file, [{ ...(promptRec(cwd, 'do A', 'A') as object), timestamp }])
  await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'working')
  if (itsEscToo) {
    appendJsonl(file, [interruptRec(cwd, Date.now(), false, 'A')])
    await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'waiting')
  }
  inTheHookLog('prompt', { promptId: 'A', at: askedAt })
  await waitFor(tracker, (s) => s.tabId === tabId && s.status === 'working')
  return { tracker, file, cwd, inTheHookLog }
}

type HookLine = [event: string, more: object]
const prompted = (promptId: string, at: number, from?: string): HookLine => [
  'prompt',
  { promptId, at, ...(from && { [FROM_SESSION_FIELD]: from }) }
]
const asksToRun = (command: string, promptId: string, more: object = {}): HookLine => [
  'ask',
  {
    ask: {
      session_id: SID,
      prompt_id: promptId,
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command },
      ...more
    }
  }
]
const itsNotification = (promptId: string): HookLine => [
  'notify',
  { promptId, message: 'Claude needs your permission to use Bash' }
]

async function tabWhoseTurnARuns(
  tabId: string,
  onAMachine: boolean,
  readBeforeItsRecord: HookLine[] = []
) {
  const cwd = makeWorkspace()
  const tracker = newTracker()
  const file = await bindCaughtUp(tracker, tabId, cwd, initialLines(cwd), onAMachine)
  const log = await hookLogOf(tracker, tabId, onAMachine)
  const read = async (...lines: HookLine[]): Promise<void> => {
    for (const line of lines) log.inTheHookLog(...line)
    await log.everyLineIsRead()
  }
  const claudeWrites = async (...records: unknown[]): Promise<void> => {
    appendJsonl(file, records)
    await sleep(SCAN_MS * 4)
  }
  await read(...readBeforeItsRecord)
  await claudeWrites(promptRec(cwd, 'do A', 'A'))
  expect(status(tracker, tabId)).toBe('working')
  return { ...log, tracker, cwd, read, claudeWrites, row: () => status(tracker, tabId) }
}

const statesFromNowOn = (tracker: SessionTracker): SessionStatus[] => {
  const seen: SessionStatus[] = []
  runtimeOf(tracker).on('status', ({ next }) => seen.push(next))
  return seen
}

async function tabWhoseTurnAWasStopped(
  tabId: string,
  onAMachine: boolean,
  {
    readBeforeTheEsc = [],
    escRecords = (cwd) => [interruptRec(cwd, Date.now(), false, 'A')]
  }: { readBeforeTheEsc?: HookLine[]; escRecords?: (cwd: string) => unknown[] } = {}
) {
  const t = await tabWhoseTurnARuns(tabId, onAMachine, readBeforeTheEsc)
  const theSecondOfTheEsc = Math.floor(Date.now() / 1000)
  await t.claudeWrites(...escRecords(t.cwd))
  return { ...t, theSecondOfTheEsc, seen: statesFromNowOn(t.tracker) }
}

async function tabWhoseStopIsReadBeforeItsEsc(
  tabId: string,
  onAMachine: boolean,
  { beforeTheStop, betweenTheTwo }: { beforeTheStop: HookLine[]; betweenTheTwo: HookLine[] }
) {
  const t = await tabWhoseTurnARuns(tabId, onAMachine, beforeTheStop)
  const seen = statesFromNowOn(t.tracker)
  const theEscIsPressedAt = Date.now()
  await t.read(['stopped', { promptId: 'A' }], ...betweenTheTwo)
  await t.claudeWrites(interruptRec(t.cwd, theEscIsPressedAt, false, 'A'))
  return { ...t, seen }
}

// CC§1 CC§2
describe('the Interrupt hook as turn-end: Claude Code 2.1.335 and later name the stopped turn, also when the transcript never says it was stopped', () => {
  it("a turn stopped before any text lands waiting on the hook alone within about a second, and the turn's own lines read after that do not bring it back to working", async () => {
    const cwd = makeWorkspace()
    const tracker = newTracker()
    const file = await bindCaughtUp(tracker, 'tabH1', cwd, initialLines(cwd))
    tracker.receive('tabH1', { type: 'prompt' })
    expect(status(tracker, 'tabH1')).toBe('working')

    void tracker.turnWasStopped('tabH1', 'A')
    await waitFor(
      tracker,
      (s) => s.tabId === 'tabH1' && s.status === 'waiting',
      ENDS_WITHIN_ABOUT_A_SECOND_MS
    )

    appendJsonl(file, [promptRec(cwd, 'do A', 'A'), mainAssistantRec(cwd)])
    await sleep(RESUME_MS + SCAN_MS * 4)
    expect(status(tracker, 'tabH1')).toBe('waiting')
  }, 12_000)

  it.each<{
    how: string
    command: BuiltInCommand
    id: string
    compactedAfterMs?: number
    compactingFirst?: boolean
    stopRecords?: (cwd: string) => unknown[]
  }>([
    { how: '/context', command: '/context', id: 'tabH8' },
    { how: '/model haiku', command: '/model haiku', id: 'tabH9' },
    {
      how: "/context, the stop's own records under the command's id, from a machine whose clock is behind",
      command: '/context',
      id: 'tabH12',
      stopRecords: (cwd) =>
        recordsOfAStopDuringATool(cwd, 'B', Date.now() - A_MACHINES_CLOCK_IS_BEHIND_MS)
    },
    { how: 'a quick /compact', command: '/compact', id: 'tabH10', compactedAfterMs: 300 },
    {
      how: 'a slower /compact',
      command: '/compact',
      id: 'tabH11',
      compactedAfterMs: A_SLOWER_COMPACT_MS
    },
    {
      how: 'a slower /compact that reaches the hook log before the stop',
      command: '/compact',
      id: 'tabH13',
      compactedAfterMs: A_SLOWER_COMPACT_MS,
      compactingFirst: true
    },
    {
      how: 'a slower /compact, the interrupt record read once it runs',
      command: '/compact',
      id: 'tabH14',
      compactedAfterMs: A_SLOWER_COMPACT_MS,
      stopRecords: (cwd) => [interruptRec(cwd, Date.now(), false, 'A')]
    },
    {
      how: "the stop's records under the id of a slower /compact, itself in the hook log before the stop",
      command: '/compact',
      id: 'tabH15',
      compactedAfterMs: A_SLOWER_COMPACT_MS,
      compactingFirst: true,
      stopRecords: (cwd) => recordsOfAStopDuringATool(cwd, 'B')
    }
  ])(
    'a built-in command that runs right after the stop opens no turn, though records carry its new id, so the row still goes to waiting, for a /compact not before that is over, and never back to working: $how',
    async ({ command, id, compactedAfterMs, compactingFirst, stopRecords }) => {
      const { tracker, file, cwd, waitingEdges } = await tabInTurnA(id)
      const inTheHookLog = [
        () => void tracker.turnWasStopped(id, 'A'),
        ...(compactedAfterMs
          ? [() => tracker.receive(id, { type: 'compacting', trigger: 'manual' })]
          : [])
      ]
      for (const line of compactingFirst ? inTheHookLog.reverse() : inTheHookLog) line()
      if (stopRecords) appendJsonl(file, stopRecords(cwd))
      if (compactedAfterMs) {
        await sleep(compactedAfterMs)
        expect({ row: status(tracker, id), timesWaiting: waitingEdges() }).toEqual({
          row: 'working',
          timesWaiting: 0
        })
      }
      appendJsonl(file, recordsOfABuiltInCommand(command, 'B', new Date().toISOString()))
      if (compactedAfterMs) tracker.receive(id, { type: 'compacted' })

      await expect
        .poll(() => status(tracker, id), { timeout: ENDS_WITHIN_ABOUT_A_SECOND_MS })
        .toBe('waiting')
      await sleep(RESUME_MS + SCAN_MS * 4)
      expect(status(tracker, id)).not.toBe('working')
    },
    15_000
  )

  it.each<{
    what: string
    id: string
    trigger?: 'manual' | 'auto'
    compactingFirst: boolean
    waitingWithinMs: number
  }>([
    {
      what: 'a /compact that waited, then was refused or cancelled',
      id: 'tabH16',
      trigger: 'manual',
      compactingFirst: false,
      waitingWithinMs: COMPACT_THAT_WAITED_MS + ENDS_WITHIN_ABOUT_A_SECOND_MS
    },
    {
      what: 'the same, in the hook log before the stop',
      id: 'tabH17',
      trigger: 'manual',
      compactingFirst: true,
      waitingWithinMs: COMPACT_THAT_WAITED_MS + ENDS_WITHIN_ABOUT_A_SECOND_MS
    },
    {
      what: 'an automatic one, part of the stopped turn',
      id: 'tabH18',
      trigger: 'auto',
      compactingFirst: true,
      waitingWithinMs: ENDS_WITHIN_ABOUT_A_SECOND_MS
    },
    {
      what: 'one that does not say what started it',
      id: 'tabH19',
      compactingFirst: true,
      waitingWithinMs: ENDS_WITHIN_ABOUT_A_SECOND_MS
    }
  ])(
    'a compaction that never says it is over does not keep a stopped turn working for good: $what, waiting within $waitingWithinMs ms',
    async ({ id, trigger, compactingFirst, waitingWithinMs }) => {
      const { tracker } = await tabInTurnA(id)
      const compacting = (): void => tracker.receive(id, { type: 'compacting', trigger })
      if (compactingFirst) compacting()
      void tracker.turnWasStopped(id, 'A')
      if (!compactingFirst) compacting()

      await expect.poll(() => status(tracker, id), { timeout: waitingWithinMs }).toBe('waiting')
      await sleep(RESUME_MS + SCAN_MS * 4)
      expect(status(tracker, id)).not.toBe('working')
    },
    15_000
  )

  it.each<{
    where: string
    id: string
    onAMachine?: boolean
    duringATool?: boolean
    ranATool?: boolean
    stopped?: string
    openedBy?: 'peer' | 'scheduled'
    line?: string
  }>([
    { where: 'on this Mac', id: 'tabH2' },
    {
      where:
        'on a remote machine, the stop during a tool call, whose records carry the id of the line',
      id: 'tabH3',
      onAMachine: true,
      duringATool: true
    },
    {
      where: 'the stopped turn a bare slash command',
      id: 'tabH4',
      stopped: bareCommand('/review')
    },
    { where: 'the waiting line a bare slash command', id: 'tabH5', line: bareCommand('/review') },
    {
      where: "the stopped turn opened by another session's message",
      id: 'tabH20',
      openedBy: 'peer'
    },
    { where: 'the stopped turn opened by a schedule', id: 'tabH21', openedBy: 'scheduled' },
    {
      where: 'the stopped turn opened with /goal, a tool already run in it',
      id: 'tabH22',
      stopped: goal('make the tests pass'),
      ranATool: true
    },
    { where: 'the waiting line a /goal', id: 'tabH23', line: goal('make the tests pass') }
  ])(
    'a line that waited when the turn was stopped starts at once with no hook of its own, and is read up to 3 seconds later, so the row never leaves working until that turn is stopped too: $where',
    async ({ id, onAMachine, duringATool, ranATool, stopped, openedBy, line = 'then do B' }) => {
      const { tracker, file, cwd, waitingEdges } = await tabInTurnA(
        id,
        stopped,
        onAMachine,
        openedBy
      )
      if (ranATool)
        appendJsonl(file, [commandUseRec('toolu_a', cwd, 'npm test'), toolResultRec(cwd, 'A')])
      tracker.receive(id, { type: 'prompt' })

      void tracker.turnWasStopped(id, 'A')
      await sleep(A_WAITING_LINE_IS_READ_WITHIN_MS)
      appendJsonl(file, [
        ...(duringATool ? recordsOfAStopDuringATool(cwd, 'B') : []),
        promptRec(cwd, line, 'B')
      ])
      await sleep(KOLOFT_HAS_TAKEN_THE_HOOK_AS_THE_END_OR_NOT_MS - A_WAITING_LINE_IS_READ_WITHIN_MS)
      expect({ row: status(tracker, id), timesWaiting: waitingEdges() }).toEqual({
        row: 'working',
        timesWaiting: 0
      })

      void tracker.turnWasStopped(id, 'B')
      await waitFor(tracker, (s) => s.tabId === id && s.status === 'waiting', 8000)
    },
    20_000
  )

  it.each([
    { where: 'on this Mac', id: 'tabH24', onAMachine: false },
    { where: 'on a remote machine', id: 'tabH25', onAMachine: true }
  ])(
    'a prompt whose record is read before its line in the hook log is not taken for a line typed during the turn, so a stop shows waiting well before the long wait for such a line is over: $where',
    async ({ id, onAMachine }) => {
      const { tracker, inTheHookLog } = await tabInTurnARecordReadFirst(id, onAMachine)
      inTheHookLog('stopped', { promptId: 'A' })
      await waitFor(
        tracker,
        (s) => s.tabId === id && s.status === 'waiting',
        SOONER_THAN_THE_LONG_WAIT_MS
      )
    }
  )

  it.each([
    { where: 'on this Mac', id: 'tabH26', onAMachine: false },
    {
      where: 'on a remote machine, the Esc too read before both lines',
      id: 'tabH27',
      onAMachine: true,
      itsEscToo: true
    }
  ])(
    "a line really typed during a turn whose own record was read before its line in the hook log still gets the long wait, so the row never leaves working though that line's record comes late: $where",
    async ({ id, onAMachine, itsEscToo }) => {
      const { tracker, file, cwd, inTheHookLog } = await tabInTurnARecordReadFirst(
        id,
        onAMachine,
        itsEscToo
      )
      const seen: SessionStatus[] = []
      runtimeOf(tracker).on('status', (e: { next: SessionStatus }) => seen.push(e.next))
      inTheHookLog('prompt', { promptId: 'A', at: Math.floor(Date.now() / 1000) })
      inTheHookLog('stopped', { promptId: 'A' })

      await sleep(A_WAITING_LINE_IS_READ_WITHIN_MS)
      appendJsonl(file, [promptRec(cwd, 'then do B', 'B')])
      await sleep(KOLOFT_HAS_TAKEN_THE_HOOK_AS_THE_END_OR_NOT_MS - A_WAITING_LINE_IS_READ_WITHIN_MS)
      expect({ row: status(tracker, id), seen }).toEqual({ row: 'working', seen: [] })

      inTheHookLog('stopped', { promptId: 'B' })
      await waitFor(tracker, (s) => s.tabId === id && s.status === 'waiting')
    }
  )

  it.each([
    { when: 'while Koloft still waits to take the hook as the end', id: 'tabH6', afterMs: 200 },
    {
      when: 'after the row went to waiting',
      id: 'tabH7',
      afterMs: ENDS_WITHIN_ABOUT_A_SECOND_MS
    }
  ])(
    "a stop the hook and a late record both tell counts once: the next turn, which the person starts $when, stays working whatever the record's time, and ends at a record of its own",
    async ({ id, afterMs }) => {
      const { tracker, file, cwd, waitingEdges } = await tabInTurnA(id)
      void tracker.turnWasStopped(id, 'A')
      await sleep(afterMs)
      tracker.receive(id, { type: 'prompt' })
      const waitedBefore = waitingEdges()

      const aMachineClockAhead = Date.now() + 500
      await sleep(600)
      appendJsonl(file, [interruptRec(cwd, aMachineClockAhead, false, 'A')])
      await sleep(ENDS_WITHIN_ABOUT_A_SECOND_MS)
      expect({ row: status(tracker, id), timesWaiting: waitingEdges() - waitedBefore }).toEqual({
        row: 'working',
        timesWaiting: 0
      })

      appendJsonl(file, [promptRec(cwd, 'do B', 'B')])
      await sleep(SCAN_MS)
      appendJsonl(file, [interruptRec(cwd, Date.now(), false, 'B')])
      await waitFor(tracker, (s) => s.tabId === id && s.status === 'waiting', 8000)
    },
    20_000
  )

  // CC§14
  it.each([
    { where: 'on this Mac', id: 'tabH28', onAMachine: false },
    { where: 'on a remote machine', id: 'tabH29', onAMachine: true }
  ])(
    'a permission notification of the stopped turn, read after the stop and before the Esc record, never shows its question again, and the row goes to waiting and stays there: $where',
    async ({ id, onAMachine }) => {
      const t = await tabWhoseStopIsReadBeforeItsEsc(id, onAMachine, {
        beforeTheStop: [prompted('A', Math.floor(Date.now() / 1000)), asksToRun('make a', 'A')],
        betweenTheTwo: [itsNotification('A')]
      })
      await sleep(KOLOFT_HAS_TAKEN_THE_HOOK_AS_THE_END_OR_NOT_MS)
      expect(t.row()).toMatch(/^(waiting|idle)$/)
      expect(t.seen).not.toContain('approval')
    },
    20_000
  )

  // CC§14
  it.each([
    {
      where: 'on this Mac, asked before the Esc',
      id: 'tabH30',
      onAMachine: false,
      beforeTheStop: [asksToRun('npm audit', 'A', { agent_id: 'a1b2c3' })],
      betweenTheTwo: [itsNotification('A')]
    },
    {
      where: 'on a remote machine, asked after the Esc',
      id: 'tabH31',
      onAMachine: true,
      beforeTheStop: [],
      betweenTheTwo: [asksToRun('npm audit', 'A', { agent_id: 'a1b2c3' }), itsNotification('A')]
    }
  ])(
    'a permission question of a background agent, which goes on after the stop, stays shown though its notification carries the id of the stopped turn: $where',
    async ({ id, onAMachine, beforeTheStop, betweenTheTwo }) => {
      const t = await tabWhoseStopIsReadBeforeItsEsc(id, onAMachine, {
        beforeTheStop: [prompted('A', Math.floor(Date.now() / 1000)), ...beforeTheStop],
        betweenTheTwo
      })
      await sleep(KOLOFT_HAS_TAKEN_THE_HOOK_AS_THE_END_OR_NOT_MS)
      expect(t.row()).toBe('approval')
      expect(t.questionOpen()).toMatchObject({ command: 'npm audit' })
    },
    20_000
  )

  // CC§14
  it.each([
    {
      next: 'a prompt sent after the Esc, on this Mac',
      id: 'tabH32',
      onAMachine: false,
      itsPrompt: [prompted('B', Math.floor(Date.now() / 1000))]
    },
    {
      next: 'a line that waited during the stopped turn and starts with no hook of its own, on a remote machine',
      id: 'tabH33',
      onAMachine: true,
      itsPrompt: []
    }
  ])(
    'a permission question of a turn that began after the stop is shown, also right after a late notification of the stopped turn: $next',
    async ({ id, onAMachine, itsPrompt }) => {
      const t = await tabWhoseStopIsReadBeforeItsEsc(id, onAMachine, {
        beforeTheStop: [prompted('A', Math.floor(Date.now() / 1000)), asksToRun('make a', 'A')],
        betweenTheTwo: [itsNotification('A'), ...itsPrompt]
      })
      await t.claudeWrites(promptRec(t.cwd, 'do B', 'B'))
      await t.read(asksToRun('make b', 'B'), itsNotification('B'))
      await sleep(KOLOFT_HAS_TAKEN_THE_HOOK_AS_THE_END_OR_NOT_MS)
      expect(t.row()).toBe('approval')
      expect(t.questionOpen()).toMatchObject({ command: 'make b' })
    },
    20_000
  )
})

// CC§2
describe('Esc read in the transcript before the hook lines the turn left, by a Claude Code before 2.1.335, which logs no stop', () => {
  const SENDER = '55555555-5555-4555-8555-555555555555'

  it.each<{
    late: string
    id: string
    onAMachine: boolean
    readBeforeTheEsc?: HookLine[]
    escRecords?: (cwd: string) => unknown[]
    lines: (at: number) => HookLine[]
  }>([
    {
      late: "another session's message, on this Mac",
      id: 'tabL1',
      onAMachine: false,
      lines: (at) => [prompted('A', at, SENDER)]
    },
    {
      late: "another session's message, a permission question and its notification, on a remote machine, the Esc record under the id of a /context that waited",
      id: 'tabL2',
      onAMachine: true,
      escRecords: (cwd) => [
        ...recordsOfAStopDuringATool(cwd, 'B'),
        ...recordsOfABuiltInCommand('/context', 'B', new Date().toISOString())
      ],
      lines: (at) => [prompted('A', at, SENDER), asksToRun('make a', 'A'), itsNotification('A')]
    },
    {
      late: 'only the notification of a question read before the Esc, on a remote machine',
      id: 'tabL3',
      onAMachine: true,
      readBeforeTheEsc: [prompted('A', Math.floor(Date.now() / 1000)), asksToRun('make a', 'A')],
      lines: () => [itsNotification('A')]
    }
  ])(
    'the row goes back to waiting and nobody waits on its answer once these are read late: $late',
    async ({ id, onAMachine, readBeforeTheEsc, escRecords, lines }) => {
      const t = await tabWhoseTurnAWasStopped(id, onAMachine, { readBeforeTheEsc, escRecords })
      expect(t.row()).toBe('waiting')

      await t.read(...lines(t.theSecondOfTheEsc))
      await expect
        .poll(t.row, { timeout: KOLOFT_HAS_TAKEN_THE_HOOK_AS_THE_END_OR_NOT_MS })
        .toMatch(/^(waiting|idle)$/)
      expect([...t.waitOnItsAnswer]).toEqual([])
      await sleep(ENDS_WITHIN_ABOUT_A_SECOND_MS)
      expect(t.row()).toMatch(/^(waiting|idle)$/)
    },
    20_000
  )

  // CC§14
  it('a permission question of a background agent, which Esc does not stop, stays shown though it carries the id of the stopped turn', async () => {
    const t = await tabWhoseTurnAWasStopped('tabL4', true)
    await t.read(
      prompted('A', t.theSecondOfTheEsc),
      asksToRun('npm audit', 'A', { agent_id: 'a1b2c3' }),
      itsNotification('A')
    )
    await sleep(ENDS_WITHIN_ABOUT_A_SECOND_MS)
    expect(t.row()).toBe('approval')
    expect(t.questionOpen()).toMatchObject({ command: 'npm audit' })
  }, 20_000)

  it.each([
    {
      next: "another session's message sent in the second of the Esc, on this Mac",
      id: 'tabL5',
      onAMachine: false,
      itsId: 'C',
      from: SENDER
    },
    {
      next: "another session's message sent in the second of the Esc, on a remote machine",
      id: 'tabL6',
      onAMachine: true,
      itsId: 'C',
      from: SENDER
    },
    {
      next: 'a skill that waited during the stopped turn, whose id the Esc record carries, and which takes a message as it runs',
      id: 'tabL7',
      onAMachine: true,
      itsId: 'B',
      waited: [bareCommand('/review')],
      from: SENDER
    },
    {
      next: 'a ! command that waited during the stopped turn, whose id the Esc record carries, and which Claude answers',
      id: 'tabL8',
      onAMachine: true,
      itsId: 'B',
      waited: [
        '<bash-input>git status</bash-input>',
        '<bash-stdout>clean</bash-stdout><bash-stderr></bash-stderr>'
      ]
    }
  ])(
    'a turn that began after the Esc shows working, a session whose message it took waits on its answer, and its own question stays shown, with the late prompt of the stopped turn read just before: $next',
    async ({ id, onAMachine, itsId, waited, from }) => {
      const t = await tabWhoseTurnAWasStopped(
        id,
        onAMachine,
        waited
          ? {
              escRecords: (cwd) => [
                interruptRec(cwd, Date.now(), false, itsId),
                ...waited.map((words) => promptRec(cwd, words, itsId))
              ]
            }
          : {}
      )
      await t.read(
        prompted('A', t.theSecondOfTheEsc),
        ...(from ? [prompted(itsId, t.theSecondOfTheEsc, from)] : [])
      )
      await sleep(KOLOFT_HAS_TAKEN_THE_HOOK_AS_THE_END_OR_NOT_MS)
      if (!waited) await t.claudeWrites(promptRec(t.cwd, 'do C', itsId, 'peer'))
      expect({ row: t.row(), waits: [...t.waitOnItsAnswer] }).toEqual({
        row: 'working',
        waits: from ? [from] : []
      })

      await t.read(asksToRun('make c', itsId), itsNotification(itsId))
      await sleep(KOLOFT_HAS_TAKEN_THE_HOOK_AS_THE_END_OR_NOT_MS)
      expect(t.row()).toBe('approval')
      expect(t.questionOpen()).toMatchObject({ command: 'make c' })
      expect(t.seen).not.toContain('waiting')
    },
    30_000
  )
})
