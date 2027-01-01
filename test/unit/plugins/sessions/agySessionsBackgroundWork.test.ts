import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { pathToFileURL } from 'url'
import { type SummaryRow } from '../../../../src/agents/agy/main/agyStore'
import type { AgyMachineLaunch, AgyMachinePlan } from '../../../../src/agents/agy/main/agyTab'
import type { Machine } from '../../../../src/main/host/machine'
import { writeSummaries } from '../../helpers/agyStore'
import { neverAsked, toRun, trajectoryOf, waits } from '../../helpers/agySteps'

vi.mock('../../../../src/main/cliRuntime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/main/cliRuntime')>()),
  resolveCliRuntime: (await import('../../helpers/cliRuntimeStandIn')).mocks.runtime
}))

vi.mock('../../../../src/agents/agy/main/agyMachine', () => ({
  launchAgy: async (_on: Machine, spec: AgyMachineLaunch): Promise<AgyMachinePlan> => {
    machine.launches.push(spec)
    return {
      attach: machine.attach,
      tmuxName: spec.resumeId ? `k-${spec.resumeId}` : `m-${spec.tabId}-t`,
      spawnCwd: home,
      shell: '/bin/zsh',
      launchCommand: () => 'ssh devbox',
      resized: () => undefined
    }
  },
  readAgyConfig: async () => machine.config,
  agyHeldElsewhere: async () => machine.held,
  agyConversationTitle: async (_on: Machine, id: string) => {
    machine.titleReads++
    return (
      machine.titles[id] ??
      (machine.rows as { conversation_id?: string; title?: string }[]).find(
        (r) => r.conversation_id === id && r.title
      )?.title
    )
  },
  agyConversations: async () => machine.rows as SummaryRow[],
  agySend: async () => undefined
}))

import {
  A,
  B,
  CHILD,
  b64,
  state,
  STANDING_CRON,
  TIMER,
  killTask,
  daemon,
  command,
  home,
  repo,
  gemini,
  sessions,
  runtime,
  fake,
  machine,
  streamFrame,
  events,
  tabEnv,
  say,
  sent,
  hook,
  title,
  hooksTaken,
  boundTab,
  useAgySessions
} from '../../helpers/agySessions'

useAgySessions()

describe('AgySessions turns (AGY§8 AGY§10 AGY§12)', () => {
  it('prunes declined or synchronous invoke_subagent pendingSpawns and unconfirmed non-daemon schedules on Stop(fullyIdle: true)', async () => {
    const id = await boundTab()
    hook(id, 'PreToolUse', {
      stepIdx: 1,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'self', Role: 'Declined helper' }] }
      }
    })
    await vi.waitFor(() => expect(sessions.list()[0].background).toHaveLength(1))
    hook(id, 'PreInvocation', { invocationNum: 0 })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())

    hook(id, 'PreToolUse', {
      stepIdx: 2,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'self', Role: 'Sync helper' }] }
      }
    })
    await vi.waitFor(() => expect(sessions.list()[0].background).toHaveLength(1))
    hook(id, 'PostToolUse', {
      stepIdx: 2,
      error: '',
      toolCall: { name: 'invoke_subagent', args: {} }
    })
    hook(id, 'Stop', { fullyIdle: false })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background?.some((b) => b.label === 'Sync helper')).toBe(false)
    )
    hook(id, 'Stop', { fullyIdle: true })

    hook(id, 'PreToolUse', { toolCall: TIMER, stepIdx: 3 })
    await hooksTaken(id)
    expect(await runtime.stillWorking(id)).toBe(false)
    hook(id, 'Stop', { fullyIdle: true })
    hook(id, 'PreInvocation', { invocationNum: 0 })
    await hooksTaken(id)
    expect(sessions.list()[0].background).toBeUndefined()
    expect(await runtime.stillWorking(id)).toBe(false)
  })

  it('reveals child-owned schedules and commands on child Stop without holding invisible timers', async () => {
    const id = await boundTab()
    hook(id, 'PreToolUse', {
      stepIdx: 1,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'self', Role: 'Scheduler' }] }
      }
    })
    hook(id, 'SessionStart', { conversationId: CHILD })
    hook(id, 'PreToolUse', { conversationId: CHILD, stepIdx: 2, toolCall: TIMER })
    hook(id, 'PreInvocation', { conversationId: CHILD, invocationNum: 1 })
    hook(id, 'PreToolUse', {
      conversationId: CHILD,
      stepIdx: 3,
      toolCall: command('sleep 10')
    })
    hook(id, 'Stop', { conversationId: CHILD, fullyIdle: true })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        {
          id: `${CHILD}/task-2`,
          kind: 'monitor',
          label: 'Timer (30m): Look again',
          state: 'waiting'
        }
      ])
    )
    expect(await runtime.stillWorking(id)).toBe(true)
    hook(id, 'PostToolUse', { conversationId: CHILD, stepIdx: 2, toolCall: TIMER })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())
    expect(await runtime.stillWorking(id)).toBe(false)
  })

  it('prevents phantom children on send_message to unknown recipients and rolls back parked wakeups on send_message error', async () => {
    const id = await boundTab()
    hook(id, 'PreToolUse', {
      stepIdx: 1,
      toolCall: { name: 'send_message', args: { Recipient: 'bogus-peer', Message: 'hi' } }
    })
    hook(id, 'PostToolUse', {
      stepIdx: 1,
      error: 'recipient not found',
      toolCall: { name: 'send_message', args: { Recipient: 'bogus-peer' } }
    })
    await hooksTaken(id)
    expect(sessions.list()[0].background).toBeUndefined()

    const SCOUT = 'e6f7a8b9-c0d1-4e2f-8a3b-4c5d6e7f8a9b'
    hook(id, 'PreToolUse', {
      stepIdx: 10,
      toolCall: { name: 'swarm', args: { action: 'add', name: 'scout', brief: 'Wait' } }
    })
    hook(id, 'PostToolUse', {
      stepIdx: 10,
      error: '',
      toolCall: { name: 'swarm', args: { action: 'add', name: 'scout' } }
    })
    hook(id, 'SessionStart', { conversationId: SCOUT })
    hook(id, 'PreToolUse', {
      conversationId: SCOUT,
      stepIdx: 1,
      toolCall: { name: 'swarm_wait', args: { since: 1 } }
    })
    hook(id, 'Stop', { conversationId: SCOUT, fullyIdle: true })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: 'teammates', kind: 'teammate', label: '1 idle', state: 'waiting' }
      ])
    )
    hook(id, 'PreToolUse', {
      stepIdx: 2,
      toolCall: { name: 'post_message', args: { text: '@scout go' } }
    })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: SCOUT, kind: 'agent', label: 'scout', state: 'working' }
      ])
    )
    hook(id, 'PostToolUse', {
      stepIdx: 2,
      error: 'busy',
      toolCall: { name: 'post_message', args: { text: '@scout go' } }
    })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: 'teammates', kind: 'teammate', label: '1 idle', state: 'waiting' }
      ])
    )
    hook(id, 'PostToolUse', {
      stepIdx: 3,
      error: '',
      toolCall: { name: 'swarm', args: { action: 'kill', name: 'scout' } }
    })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())
  })

  it('upgrades existing PreToolUse commands and schedules with isDaemon, kind, state, and description in applyApiTasks', async () => {
    fake.apiAnswers = true
    const id = await boundTab()
    hook(id, 'PreToolUse', { toolCall: command('npm run dev'), stepIdx: 2 })
    hook(id, 'PreToolUse', { toolCall: TIMER, stepIdx: 4 })
    fake.backgroundTasks = {
      tasks: [
        {
          conversationId: A,
          task: {
            taskId: `${A}/task-2`,
            toolName: 'run_command',
            description: 'vite dev server',
            isDaemon: true,
            startTime: Date.now() - 10_000
          }
        },
        {
          conversationId: A,
          task: {
            taskId: `${A}/task-4`,
            toolName: 'schedule',
            toolSummary: 'Standing monitor',
            isDaemon: true
          }
        }
      ]
    }
    title(id, { conversation_id: A, agent_state: 'idle', task_count: 2 })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toMatchObject([
        {
          id: `${A}/task-2`,
          kind: 'server',
          label: 'vite dev server',
          state: 'waiting'
        },
        { id: `${A}/task-4`, kind: 'monitor', label: 'Standing monitor', state: 'waiting' }
      ])
    )
  })

  it('retries resolveChildFromDb across SQLite write lag and never drops Stop in a burst of >20 child hooks', async () => {
    const id = await boundTab()
    writeSummaries(gemini, [
      { conversation_id: A, workspace_uris: JSON.stringify([pathToFileURL(repo).href]) }
    ])
    hook(id, 'PreInvocation', { conversationId: CHILD, invocationNum: 0 })
    await hooksTaken(id)
    await new Promise((resolve) => setTimeout(resolve, 100))

    writeSummaries(gemini, [
      { conversation_id: A, workspace_uris: JSON.stringify([pathToFileURL(repo).href]) },
      {
        conversation_id: CHILD,
        workspace_uris: JSON.stringify([pathToFileURL(repo).href]),
        parent_conversation_id: A
      }
    ])
    hook(id, 'PreToolUse', { conversationId: CHILD, toolCall: command('echo hi'), stepIdx: 1 })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD, kind: 'agent', label: 'Subagent', state: 'working' }
      ])
    )

    const CHILD2 = 'd5e6f7a8-b9c0-4d1e-8f2a-3b4c5d6e7f8a'
    writeSummaries(gemini, [
      { conversation_id: A, workspace_uris: JSON.stringify([pathToFileURL(repo).href]) },
      {
        conversation_id: CHILD2,
        workspace_uris: JSON.stringify([pathToFileURL(repo).href]),
        parent_conversation_id: A
      }
    ])
    const lines = [
      { event: 'PreInvocation', input: { conversationId: CHILD2, invocationNum: 0 } },
      ...Array.from({ length: 22 }, (_, i) => ({
        event: 'PreToolUse',
        input: {
          conversationId: CHILD2,
          stepIdx: i + 1,
          toolCall: { name: 'read_file', args: { Path: '/tmp/a' } }
        }
      })),
      { event: 'Stop', input: { conversationId: CHILD2, fullyIdle: true } }
    ]
    fs.appendFileSync(
      tabEnv(id).KOLOFT_AGY_LOG!,
      lines.map((l) => JSON.stringify(l) + '\n').join('')
    )
    await hooksTaken(id)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(sessions.list()[0].background?.some((b) => b.id === CHILD2)).toBe(false)
  })

  it('cancels pending compacting timer across bindTo (/clear) so compacting does not leak to the new conversation', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      fake.apiAnswers = true
      let pushStream!: (msg: unknown) => void
      fake.streamHandler = (res) => {
        res.writeHead(200, { 'content-type': 'application/connect+json' })
        pushStream = (msg) => res.write(streamFrame(msg))
      }
      const id = await boundTab()
      say(id, state('working'))
      await vi.waitFor(() => expect(pushStream).toBeDefined())
      pushStream({
        update: {
          conversationId: A,
          status: 'CASCADE_RUN_STATUS_RUNNING',
          activeHook: { hookName: 'context_summary' }
        }
      })
      await vi.waitFor(() => expect(sessions['runs'].get(id)?.compacting).toBeDefined())
      title(id, { conversation_id: B, agent_state: 'idle' })
      const makesTheTabReadItsLogAtOnce = state('idle')
      say(id, makesTheTabReadItsLogAtOnce)
      expect(sessions.list()[0].nativeSessionId).toBe(B)
      await vi.advanceTimersByTimeAsync(1000)
      expect(events('compacting')).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not resurrect a stopped child on subsequent PostToolUse when conversation_summaries has parent_conversation_id', async () => {
    const id = await boundTab()
    writeSummaries(gemini, [
      { conversation_id: A, workspace_uris: JSON.stringify([pathToFileURL(repo).href]) },
      {
        conversation_id: CHILD,
        workspace_uris: JSON.stringify([pathToFileURL(repo).href]),
        parent_conversation_id: A
      }
    ])
    hook(id, 'PreToolUse', {
      stepIdx: 1,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'self', Role: 'Timer child' }] }
      }
    })
    hook(id, 'SessionStart', { conversationId: CHILD })
    hook(id, 'PreToolUse', { conversationId: CHILD, stepIdx: 2, toolCall: TIMER })
    hook(id, 'PreInvocation', { conversationId: CHILD, invocationNum: 1 })
    hook(id, 'Stop', { conversationId: CHILD, fullyIdle: true })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        {
          id: `${CHILD}/task-2`,
          kind: 'monitor',
          label: 'Timer (30m): Look again',
          state: 'waiting'
        }
      ])
    )
    hook(id, 'PostToolUse', { conversationId: CHILD, stepIdx: 2, toolCall: TIMER })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())
    expect(await runtime.stillWorking(id)).toBe(false)
    hook(id, 'PostToolUse', {
      conversationId: CHILD,
      parentConversationId: A,
      stepIdx: 3,
      toolCall: command('echo late')
    })
    await hooksTaken(id)
    expect(sessions.list()[0].background).toBeUndefined()
  })

  it('attributes buffered[0] PreToolUse(schedule) when resolveChildFromDb resolves SQLite write lag', async () => {
    const id = await boundTab()
    writeSummaries(gemini, [
      { conversation_id: A, workspace_uris: JSON.stringify([pathToFileURL(repo).href]) }
    ])
    hook(id, 'PreToolUse', { conversationId: CHILD, stepIdx: 2, toolCall: TIMER })
    await hooksTaken(id)
    await new Promise((resolve) => setTimeout(resolve, 100))

    writeSummaries(gemini, [
      { conversation_id: A, workspace_uris: JSON.stringify([pathToFileURL(repo).href]) },
      {
        conversation_id: CHILD,
        workspace_uris: JSON.stringify([pathToFileURL(repo).href]),
        parent_conversation_id: A
      }
    ])
    hook(id, 'PreInvocation', { conversationId: CHILD, invocationNum: 1 })
    hook(id, 'Stop', { conversationId: CHILD, fullyIdle: true })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        {
          id: `${CHILD}/task-2`,
          kind: 'monitor',
          label: 'Timer (30m): Look again',
          state: 'waiting'
        }
      ])
    )
    expect(await runtime.stillWorking(id)).toBe(true)
    hook(id, 'PostToolUse', { conversationId: CHILD, stepIdx: 2, toolCall: TIMER })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())
    expect(await runtime.stillWorking(id)).toBe(false)
  })

  it('never promotes or holds wakeupPending for unconfirmed IsDaemon schedules or commands declined before confirmation', async () => {
    const id = await boundTab()
    hook(id, 'PreToolUse', { toolCall: STANDING_CRON, stepIdx: 2 })
    hook(id, 'Stop', { fullyIdle: true })
    await hooksTaken(id)
    expect(sessions.list()[0].background).toBeUndefined()
    expect(await runtime.stillWorking(id)).toBe(false)

    hook(id, 'PreToolUse', { toolCall: STANDING_CRON, stepIdx: 3 })
    title(id, { conversation_id: A, agent_state: 'tool_use', tool_confirmation_pending: true })
    await hooksTaken(id)
    expect(await runtime.stillWorking(id)).toBe(false)
    title(id, { conversation_id: A, agent_state: 'idle' })
    await hooksTaken(id)
    expect(sessions.list()[0].background).toBeUndefined()
    expect(await runtime.stillWorking(id)).toBe(false)

    hook(id, 'PreToolUse', { toolCall: daemon('npm run dev'), stepIdx: 4 })
    hook(id, 'Stop', { fullyIdle: true })
    await hooksTaken(id)
    expect(sessions.list()[0].background).toBeUndefined()
  })

  // AGY§13
  it('lists a subagent as working while the reply that started it waits on a question, so the tab is kept awake, until that subagent ends with the question still open', async () => {
    const id = await boundTab()
    const Subagents = [{ TypeName: 'self', Role: 'Checker' }]
    hook(id, 'PreInvocation', { invocationNum: 0 })
    hook(id, 'PreToolUse', {
      stepIdx: 1,
      toolCall: { name: 'invoke_subagent', args: { Subagents } }
    })
    hook(id, 'PostToolUse', {
      stepIdx: 1,
      error: '',
      toolCall: { name: 'invoke_subagent', args: {} }
    })
    hook(id, 'SessionStart', { conversationId: CHILD })
    hook(id, 'PreToolUse', {
      stepIdx: 2,
      toolCall: { name: 'ask_question', args: { questions: [{ question: 'Which colour?' }] } }
    })
    await hooksTaken(id)
    expect(sessions.list()[0].background).toEqual([
      expect.objectContaining({ id: CHILD, kind: 'agent', state: 'working' })
    ])
    hook(id, 'Stop', { conversationId: CHILD, fullyIdle: true })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())
  })

  // AGY§13
  it('lists a command left running in the background by the reply that also asks a question, so the tab is kept awake, until that command ends with the question still open, and not one a hook refused in that reply, which no hook tells of and agy’s own list leaves out', async () => {
    fake.apiAnswers = true
    const id = await boundTab()
    fake.backgroundTasks = {
      tasks: [{ conversationId: A, task: { taskId: `${A}/task-2`, toolName: 'run_command' } }]
    }
    const question = {
      name: 'ask_question',
      args: { questions: [{ question: 'Which colour?', options: ['Red', 'Green'] }] }
    }
    hook(id, 'PreToolUse', { toolCall: command('echo refused'), stepIdx: 1 })
    hook(id, 'PreToolUse', { toolCall: command('sleep 30'), stepIdx: 2 })
    hook(id, 'PreToolUse', { toolCall: question, stepIdx: 3 })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        expect.objectContaining({ kind: 'command', label: 'sleep 30' })
      ])
    )
    hook(id, 'PostToolUse', { toolCall: command('sleep 30'), stepIdx: 2 })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())
  })

  it('preserves async invoke_subagent attribution and label when PostToolUse arrives before SessionStart', async () => {
    const id = await boundTab()
    hook(id, 'PreInvocation', { invocationNum: 0 })
    hook(id, 'PreToolUse', {
      stepIdx: 1,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'research', Role: 'Async explorer' }] }
      }
    })
    hook(id, 'PostToolUse', {
      stepIdx: 1,
      error: '',
      toolCall: { name: 'invoke_subagent', args: {} }
    })
    hook(id, 'Stop', { fullyIdle: false })
    hook(id, 'SessionStart', { conversationId: CHILD })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD, kind: 'agent', label: 'research: Async explorer', state: 'working' }
      ])
    )
    hook(id, 'Stop', { conversationId: CHILD, fullyIdle: true })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())

    const CHILD2 = 'd5e6f7a8-b9c0-4d1e-8f2a-3b4c5d6e7f8a'
    hook(id, 'PreInvocation', { invocationNum: 0 })
    hook(id, 'PreToolUse', {
      stepIdx: 2,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'research', Role: 'Same-turn async' }] }
      }
    })
    hook(id, 'PostToolUse', {
      stepIdx: 2,
      error: '',
      toolCall: { name: 'invoke_subagent', args: {} }
    })
    hook(id, 'SessionStart', { conversationId: CHILD2 })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD2, kind: 'agent', label: 'research: Same-turn async', state: 'working' }
      ])
    )
  })

  it('exits blocked approval and clears child working commands on StreamAgentStateUpdates CASCADE_RUN_STATUS_IDLE with fullyIdle true', async () => {
    fake.apiAnswers = true
    let pushStream!: (msg: unknown) => void
    fake.streamHandler = (res) => {
      res.writeHead(200, { 'content-type': 'application/connect+json' })
      pushStream = (msg) => res.write(streamFrame(msg))
    }
    const id = await boundTab()
    await vi.waitFor(() => expect(pushStream).toBeDefined())
    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: command('rm -rf dist'), stepIdx: 1 })
    await hooksTaken(id)
    fake.trajectory = trajectoryOf('t9', waits('10', toRun('rm -rf dist')))
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve RunCommand: rm -rf dist')}`))
    expect(runtime.statusOf(id)).toBe('approval')
    await vi.waitFor(() => expect(sessions.openApproval(id)).toBeDefined())

    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        fullyIdle: true,
        backgroundTasksUpdate: { totalLength: 0, backgroundTasks: [] }
      }
    })
    await vi.waitFor(() => expect(runtime.statusOf(id)).toBe('waiting'))
    expect(sessions.openApproval(id)).toBeUndefined()

    say(id, state('working'))
    hook(id, 'PreInvocation', { invocationNum: 0 })
    hook(id, 'SessionStart', { conversationId: CHILD })
    hook(id, 'PreToolUse', { conversationId: CHILD, stepIdx: 3, toolCall: command('sleep 30') })
    hook(id, 'Stop', { conversationId: CHILD, fullyIdle: false })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD, kind: 'agent', label: 'Subagent', state: 'working' },
        { id: `${CHILD}/task-3`, kind: 'command', label: 'sleep 30', state: 'working' }
      ])
    )
    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        fullyIdle: true,
        backgroundTasksUpdate: { totalLength: 0, backgroundTasks: [] }
      }
    })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())
    expect(runtime.statusOf(id)).toBe('waiting')
  })

  // AGY§10
  it("a subagent's ask still waits, named, while agy says the main agent is idle", async () => {
    fake.apiAnswers = true
    let pushStream!: (msg: unknown) => void
    fake.streamHandler = (res) => {
      res.writeHead(200, { 'content-type': 'application/connect+json' })
      pushStream = (msg) => res.write(streamFrame(msg))
    }
    fake.trajectoriesOf = {
      [A]: trajectoryOf('t9', neverAsked()),
      [CHILD]: trajectoryOf('t-child', waits('10', toRun('curl example.com')))
    }
    const id = await boundTab()
    await vi.waitFor(() => expect(pushStream).toBeDefined())
    say(id, state('working'))
    hook(id, 'PreInvocation', { invocationNum: 0 })
    hook(id, 'SessionStart', { conversationId: CHILD, parentConversationId: A })
    await hooksTaken(id)
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve subagent action')}`))
    const named = (): void =>
      expect(sessions.openApproval(id)).toMatchObject({ command: 'curl example.com' })
    await vi.waitFor(named)

    fake.backgroundTasks = {
      tasks: [
        {
          conversationId: A,
          task: {
            taskId: `${A}/task-1`,
            toolName: 'run_command',
            description: 'sleep 60',
            isDaemon: false
          }
        }
      ]
    }
    pushStream({
      update: { conversationId: A, status: 'CASCADE_RUN_STATUS_IDLE', fullyIdle: false }
    })
    await vi.waitFor(() => expect(sessions['runs'].get(id)?.mainTurnActive).toBe(false))
    expect(runtime.statusOf(id)).toBe('approval')
    named()
  })

  it('prunes unconfirmed declined daemon schedules and commands on StreamAgentStateUpdates CASCADE_RUN_STATUS_IDLE with fullyIdle true even when backgroundTasksTotal is omitted', async () => {
    fake.apiAnswers = true
    let pushStream!: (msg: unknown) => void
    fake.streamHandler = (res) => {
      res.writeHead(200, { 'content-type': 'application/connect+json' })
      pushStream = (msg) => res.write(streamFrame(msg))
    }
    const id = await boundTab()
    await vi.waitFor(() => expect(pushStream).toBeDefined())
    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: daemon('npm run dev'), stepIdx: 1 })
    hook(id, 'PreInvocation', { invocationNum: 1 })
    hook(id, 'Stop', { fullyIdle: true })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        {
          id: `${A}/task-1`,
          kind: 'server',
          label: 'npm run dev',
          state: 'waiting'
        }
      ])
    )

    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: STANDING_CRON, stepIdx: 2 })
    hook(id, 'PreToolUse', { toolCall: daemon('evil-daemon'), stepIdx: 3 })
    await hooksTaken(id)
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve Schedule')}`))
    expect(runtime.statusOf(id)).toBe('approval')

    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        fullyIdle: true
      }
    })
    await vi.waitFor(() => expect(runtime.statusOf(id)).toBe('waiting'))

    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: command('sleep 5'), stepIdx: 4 })
    hook(id, 'PreInvocation', { invocationNum: 1 })
    hook(id, 'Stop', { fullyIdle: false })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        {
          id: `${A}/task-1`,
          kind: 'server',
          label: 'npm run dev',
          state: 'waiting'
        },
        { id: `${A}/task-4`, kind: 'command', label: 'sleep 5', state: 'working', stoppable: true }
      ])
    )
  })

  it('does not let a child steal its own or a sibling grandchild PendingSpawn across DB lag or concurrent SessionStart', async () => {
    const id = await boundTab()
    const CHILD2 = 'd5e6f7a8-b9c0-4d1e-8f2a-3b4c5d6e7f8a'
    const GRANDCHILD = 'e6f7a8b9-c0d1-4e2f-8a3b-4c5d6e7f8a9b'
    const GRANDCHILD2 = 'f7a8b9c0-d1e2-4f3a-8b4c-5d6e7f8a9b0c'

    writeSummaries(gemini, [
      { conversation_id: A, workspace_uris: JSON.stringify([pathToFileURL(repo).href]) },
      {
        conversation_id: CHILD,
        workspace_uris: JSON.stringify([pathToFileURL(repo).href]),
        parent_conversation_id: A
      }
    ])
    hook(id, 'PreInvocation', { invocationNum: 0 })
    hook(id, 'SessionStart', { conversationId: CHILD })
    hook(id, 'PreToolUse', {
      conversationId: CHILD,
      stepIdx: 1,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'coder', Role: 'Sibling grandchild' }] }
      }
    })
    hook(id, 'SessionStart', { conversationId: CHILD2 })
    hook(id, 'SessionStart', { conversationId: GRANDCHILD, parentConversationId: CHILD })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD, kind: 'agent', label: 'Subagent', state: 'working' },
        { id: CHILD2, kind: 'agent', label: 'Subagent', state: 'working' },
        { id: GRANDCHILD, kind: 'agent', label: 'coder: Sibling grandchild', state: 'working' }
      ])
    )
    hook(id, 'Stop', { conversationId: GRANDCHILD, fullyIdle: true })
    hook(id, 'Stop', { conversationId: CHILD2, fullyIdle: true })
    hook(id, 'Stop', { conversationId: CHILD, fullyIdle: true })
    hook(id, 'Stop', { fullyIdle: true })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())

    const CHILD3 = '12345678-1234-4234-8234-1234567890ab'
    hook(id, 'PreToolUse', {
      conversationId: CHILD3,
      stepIdx: 1,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'coder', Role: 'DB lag grandchild' }] }
      }
    })
    await hooksTaken(id)
    writeSummaries(gemini, [
      { conversation_id: A, workspace_uris: JSON.stringify([pathToFileURL(repo).href]) },
      {
        conversation_id: CHILD3,
        workspace_uris: JSON.stringify([pathToFileURL(repo).href]),
        parent_conversation_id: A
      }
    ])
    hook(id, 'PreInvocation', { conversationId: CHILD3, invocationNum: 1 })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD3, kind: 'agent', label: 'Subagent', state: 'working' },
        {
          id: `${CHILD3}/subagent-1-0`,
          kind: 'agent',
          label: 'coder: DB lag grandchild',
          state: 'working'
        }
      ])
    )
    hook(id, 'SessionStart', { conversationId: GRANDCHILD2, parentConversationId: CHILD3 })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD3, kind: 'agent', label: 'Subagent', state: 'working' },
        { id: GRANDCHILD2, kind: 'agent', label: 'coder: DB lag grandchild', state: 'working' }
      ])
    )
  })

  it('consumes recentSpawns when SessionStart upgrades a generic fromTitle child', async () => {
    const id = await boundTab()
    hook(id, 'PreInvocation', { invocationNum: 0 })
    hook(id, 'PreToolUse', {
      stepIdx: 1,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'research', Role: 'Async upgraded' }] }
      }
    })
    hook(id, 'PostToolUse', {
      stepIdx: 1,
      error: '',
      toolCall: { name: 'invoke_subagent', args: {} }
    })
    title(id, {
      conversation_id: A,
      agent_state: 'working',
      subagents: [{ conversation_id: CHILD, name: 'self', state: 'working' }]
    })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD, kind: 'agent', label: 'Subagent', state: 'working' }
      ])
    )
    hook(id, 'SessionStart', { conversationId: CHILD })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD, kind: 'agent', label: 'research: Async upgraded', state: 'working' }
      ])
    )
    expect(sessions['runs'].get(id)?.recentSpawns).toBeUndefined()
  })

  it('prunes unconfirmed declined commands and schedules in askCommands catch fallback when ListBackgroundTasks returns 503', async () => {
    fake.apiAnswers = true
    fake.backgroundTasks = {
      tasks: [
        {
          conversationId: A,
          task: {
            taskId: `${A}/task-1`,
            toolName: 'run_command',
            description: 'sleep 60',
            isDaemon: false
          }
        }
      ]
    }
    const id = await boundTab()
    hook(id, 'PreToolUse', { toolCall: command('sleep 60'), stepIdx: 1 })
    hook(id, 'PreInvocation', { invocationNum: 1 })
    title(id, { conversation_id: A, agent_state: 'idle', task_count: 1 })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: `${A}/task-1`, kind: 'command', label: 'sleep 60', state: 'working', stoppable: true }
      ])
    )

    fake.apiAnswers = false
    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: STANDING_CRON, stepIdx: 2 })
    hook(id, 'PreToolUse', { toolCall: daemon('npm run bad'), stepIdx: 3 })
    await hooksTaken(id)
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve Schedule')}`))
    title(id, { conversation_id: A, agent_state: 'idle', task_count: 1 })
    await vi.waitFor(() => expect(sessions['runs'].get(id)?.schedules?.size ?? 0).toBe(0))
    expect(sessions['runs'].get(id)?.commands?.has(`${A}/task-3`)).toBe(false)

    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: command('echo ok'), stepIdx: 4 })
    hook(id, 'PreInvocation', { invocationNum: 1 })
    hook(id, 'Stop', { fullyIdle: false })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        {
          id: `${A}/task-1`,
          kind: 'command',
          label: 'sleep 60',
          state: 'working',
          stoppable: true
        },
        { id: `${A}/task-4`, kind: 'command', label: 'echo ok', state: 'working', stoppable: true }
      ])
    )
  })

  it('prunes declined commands, schedules, and invoke_subagent pendingSpawns on StreamAgentStateUpdates fullyIdle false during approval', async () => {
    fake.apiAnswers = true
    let pushStream!: (msg: unknown) => void
    fake.streamHandler = (res) => {
      res.writeHead(200, { 'content-type': 'application/connect+json' })
      pushStream = (msg) => res.write(streamFrame(msg))
    }
    fake.backgroundTasks = {
      tasks: [
        {
          conversationId: A,
          task: {
            taskId: `${A}/task-1`,
            toolName: 'run_command',
            description: 'sleep 60',
            isDaemon: false
          }
        }
      ]
    }
    const id = await boundTab()
    await vi.waitFor(() => expect(pushStream).toBeDefined())
    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: command('sleep 60'), stepIdx: 1 })
    hook(id, 'PreInvocation', { invocationNum: 1 })
    hook(id, 'Stop', { fullyIdle: false })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: `${A}/task-1`, kind: 'command', label: 'sleep 60', state: 'working', stoppable: true }
      ])
    )

    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: STANDING_CRON, stepIdx: 2 })
    hook(id, 'PreToolUse', { toolCall: daemon('npm run bad'), stepIdx: 3 })
    await hooksTaken(id)
    fake.trajectory = trajectoryOf('t9', waits('10', toRun('npm run bad')))
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve Schedule')}`))
    expect(runtime.statusOf(id)).toBe('approval')
    await vi.waitFor(() => expect(sessions.openApproval(id)).toBeDefined())
    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        fullyIdle: false
      }
    })
    await vi.waitFor(() => expect(sessions.openApproval(id)).toBeUndefined())
    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: command('echo ok'), stepIdx: 4 })
    hook(id, 'PreInvocation', { invocationNum: 1 })
    hook(id, 'Stop', { fullyIdle: false })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        {
          id: `${A}/task-1`,
          kind: 'command',
          label: 'sleep 60',
          state: 'working',
          stoppable: true
        },
        { id: `${A}/task-4`, kind: 'command', label: 'echo ok', state: 'working', stoppable: true }
      ])
    )

    say(id, state('working'))
    hook(id, 'PreToolUse', {
      stepIdx: 5,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'research', Role: 'Declined sub' }] }
      }
    })
    await hooksTaken(id)
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve Subagent')}`))
    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        fullyIdle: false
      }
    })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        {
          id: `${A}/task-1`,
          kind: 'command',
          label: 'sleep 60',
          state: 'working',
          stoppable: true
        },
        { id: `${A}/task-4`, kind: 'command', label: 'echo ok', state: 'working', stoppable: true }
      ])
    )
  })

  it('clears unattributedBackground and consumes recentSpawns across non-generic fromTitle names and early PreInvocation hooks', async () => {
    const id = await boundTab()
    hook(id, 'PreInvocation', { invocationNum: 0 })
    hook(id, 'PreToolUse', {
      stepIdx: 1,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'teamwork_worker', Role: 'Check logs' }] }
      }
    })
    hook(id, 'PostToolUse', {
      stepIdx: 1,
      error: '',
      toolCall: { name: 'invoke_subagent', args: {} }
    })
    hook(id, 'Stop', { fullyIdle: false })
    title(id, {
      conversation_id: A,
      agent_state: 'working',
      subagents: [{ conversation_id: CHILD, name: 'explorer', state: 'working' }]
    })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD, kind: 'agent', label: 'explorer', state: 'working' }
      ])
    )
    expect(sessions['runs'].get(id)?.unattributedBackground).toBe(false)
    hook(id, 'SessionStart', { conversationId: CHILD })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD, kind: 'agent', label: 'teamwork_worker: Check logs', state: 'working' }
      ])
    )
    expect(sessions['runs'].get(id)?.recentSpawns).toBeUndefined()
    hook(id, 'Stop', { conversationId: CHILD, fullyIdle: true })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())

    const CHILD2 = 'd5e6f7a8-b9c0-4d1e-8f2a-3b4c5d6e7f8a'
    hook(id, 'PreInvocation', { invocationNum: 0 })
    hook(id, 'PreToolUse', {
      stepIdx: 2,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'research', Role: 'Early invocation' }] }
      }
    })
    hook(id, 'PostToolUse', {
      stepIdx: 2,
      error: '',
      toolCall: { name: 'invoke_subagent', args: {} }
    })
    title(id, {
      conversation_id: A,
      agent_state: 'working',
      subagents: [{ conversation_id: CHILD2, name: 'self', state: 'working' }]
    })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD2, kind: 'agent', label: 'Subagent', state: 'working' }
      ])
    )
    hook(id, 'PreInvocation', { conversationId: CHILD2, invocationNum: 0 })
    hook(id, 'SessionStart', { conversationId: CHILD2 })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD2, kind: 'agent', label: 'research: Early invocation', state: 'working' }
      ])
    )
    expect(sessions['runs'].get(id)?.recentSpawns).toBeUndefined()
  })

  it('prunes unconfirmed child STANDING_CRON schedules on child Stop with fullyIdle true', async () => {
    const id = await boundTab()
    hook(id, 'PreInvocation', { invocationNum: 0 })
    hook(id, 'PreToolUse', {
      stepIdx: 1,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'research', Role: 'Cron child' }] }
      }
    })
    hook(id, 'SessionStart', { conversationId: CHILD })
    hook(id, 'PreToolUse', { conversationId: CHILD, stepIdx: 2, toolCall: STANDING_CRON })
    hook(id, 'Stop', { conversationId: CHILD, fullyIdle: true })
    hook(id, 'Stop', { fullyIdle: true })
    await hooksTaken(id)
    expect(sessions.list()[0].background).toBeUndefined()
    expect(await runtime.stillWorking(id)).toBe(false)
  })

  it('prunes declined STANDING_CRON and daemon commands when PTY state idle arrives before StreamAgentStateUpdates fullyIdle false', async () => {
    fake.apiAnswers = true
    let pushStream!: (msg: unknown) => void
    fake.streamHandler = (res) => {
      res.writeHead(200, { 'content-type': 'application/connect+json' })
      pushStream = (msg) => res.write(streamFrame(msg))
    }
    fake.backgroundTasks = {
      tasks: [
        {
          conversationId: A,
          task: {
            taskId: `${A}/task-1`,
            toolName: 'run_command',
            description: 'sleep 60',
            isDaemon: false
          }
        }
      ]
    }
    const id = await boundTab()
    await vi.waitFor(() => expect(pushStream).toBeDefined())
    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: command('sleep 60'), stepIdx: 1 })
    hook(id, 'PreInvocation', { invocationNum: 1 })
    hook(id, 'Stop', { fullyIdle: false })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: `${A}/task-1`, kind: 'command', label: 'sleep 60', state: 'working', stoppable: true }
      ])
    )

    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: STANDING_CRON, stepIdx: 2 })
    hook(id, 'PreToolUse', { toolCall: daemon('npm run bad'), stepIdx: 3 })
    await hooksTaken(id)
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve Schedule')}`))
    expect(runtime.statusOf(id)).toBe('approval')

    say(id, state('idle'))
    await vi.waitFor(() => expect(sessions.openApproval(id)).toBeUndefined())
    expect(sessions['runs'].get(id)?.exitedAskToIdle).toBe(true)
    expect(sessions['runs'].get(id)?.schedules?.size ?? 0).toBe(0)
    expect(sessions['runs'].get(id)?.commands?.has(`${A}/task-3`)).toBe(false)

    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        fullyIdle: false
      }
    })
    await vi.waitFor(() => expect(sessions['runs'].get(id)?.exitedAskToIdle).toBe(false))

    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: command('echo ok'), stepIdx: 4 })
    hook(id, 'PreInvocation', { invocationNum: 1 })
    hook(id, 'Stop', { fullyIdle: false })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        {
          id: `${A}/task-1`,
          kind: 'command',
          label: 'sleep 60',
          state: 'working',
          stoppable: true
        },
        { id: `${A}/task-4`, kind: 'command', label: 'echo ok', state: 'working', stoppable: true }
      ])
    )
  })

  it('prunes declined STANDING_CRON and daemon commands when PTY state idle arrives before title idle with ListBackgroundTasks 503', async () => {
    fake.apiAnswers = true
    fake.backgroundTasks = {
      tasks: [
        {
          conversationId: A,
          task: {
            taskId: `${A}/task-1`,
            toolName: 'run_command',
            description: 'sleep 60',
            isDaemon: false
          }
        }
      ]
    }
    const id = await boundTab()
    hook(id, 'PreToolUse', { toolCall: command('sleep 60'), stepIdx: 1 })
    hook(id, 'PreInvocation', { invocationNum: 1 })
    title(id, { conversation_id: A, agent_state: 'idle', task_count: 1 })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: `${A}/task-1`, kind: 'command', label: 'sleep 60', state: 'working', stoppable: true }
      ])
    )

    fake.apiAnswers = false
    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: STANDING_CRON, stepIdx: 2 })
    hook(id, 'PreToolUse', { toolCall: daemon('npm run bad'), stepIdx: 3 })
    await hooksTaken(id)
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve Schedule')}`))
    expect(runtime.statusOf(id)).toBe('approval')

    say(id, state('idle'))
    expect(sessions['runs'].get(id)?.exitedAskToIdle).toBe(true)
    title(id, { conversation_id: A, agent_state: 'idle', task_count: 1 })
    await vi.waitFor(() => expect(sessions['runs'].get(id)?.exitedAskToIdle).toBe(false))
    await new Promise((r) => setTimeout(r, 50))
    expect(sessions['runs'].get(id)?.schedules?.size ?? 0).toBe(0)
    expect(sessions['runs'].get(id)?.commands?.has(`${A}/task-3`)).toBe(false)

    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: command('echo ok'), stepIdx: 4 })
    hook(id, 'PreInvocation', { invocationNum: 1 })
    hook(id, 'Stop', { fullyIdle: false })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        {
          id: `${A}/task-1`,
          kind: 'command',
          label: 'sleep 60',
          state: 'working',
          stoppable: true
        },
        { id: `${A}/task-4`, kind: 'command', label: 'echo ok', state: 'working', stoppable: true }
      ])
    )
  })

  it('prunes declined invoke_subagent pendingSpawns when PTY state idle arrives before StreamAgentStateUpdates fullyIdle false', async () => {
    fake.apiAnswers = true
    let pushStream!: (msg: unknown) => void
    fake.streamHandler = (res) => {
      res.writeHead(200, { 'content-type': 'application/connect+json' })
      pushStream = (msg) => res.write(streamFrame(msg))
    }
    fake.backgroundTasks = {
      tasks: [
        {
          conversationId: A,
          task: {
            taskId: `${A}/task-1`,
            toolName: 'run_command',
            description: 'sleep 60',
            isDaemon: false
          }
        }
      ]
    }
    const id = await boundTab()
    await vi.waitFor(() => expect(pushStream).toBeDefined())
    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: command('sleep 60'), stepIdx: 1 })
    hook(id, 'PreInvocation', { invocationNum: 1 })
    hook(id, 'Stop', { fullyIdle: false })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: `${A}/task-1`, kind: 'command', label: 'sleep 60', state: 'working', stoppable: true }
      ])
    )

    say(id, state('working'))
    hook(id, 'PreToolUse', {
      stepIdx: 2,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'research', Role: 'Declined sub' }] }
      }
    })
    await hooksTaken(id)
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve Subagent')}`))
    expect(runtime.statusOf(id)).toBe('approval')

    say(id, state('idle'))
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: `${A}/task-1`, kind: 'command', label: 'sleep 60', state: 'working', stoppable: true }
      ])
    )
    expect(sessions['runs'].get(id)?.exitedAskToIdle).toBe(true)

    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        fullyIdle: false
      }
    })
    await vi.waitFor(() => expect(sessions['runs'].get(id)?.exitedAskToIdle).toBe(false))

    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: command('echo ok'), stepIdx: 3 })
    hook(id, 'PreInvocation', { invocationNum: 1 })
    hook(id, 'Stop', { fullyIdle: false })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        {
          id: `${A}/task-1`,
          kind: 'command',
          label: 'sleep 60',
          state: 'working',
          stoppable: true
        },
        { id: `${A}/task-3`, kind: 'command', label: 'echo ok', state: 'working', stoppable: true }
      ])
    )
  })

  it('scopes unconfirmed pruning to the main conversation id in emitState and StreamAgentStateUpdates fullyIdle false', async () => {
    fake.apiAnswers = true
    let pushStream!: (msg: unknown) => void
    fake.streamHandler = (res) => {
      res.writeHead(200, { 'content-type': 'application/connect+json' })
      pushStream = (msg) => res.write(streamFrame(msg))
    }
    const id = await boundTab()
    await vi.waitFor(() => expect(pushStream).toBeDefined())
    hook(id, 'PreInvocation', { invocationNum: 0 })
    hook(id, 'PreToolUse', {
      stepIdx: 1,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'research', Role: 'Active child' }] }
      }
    })
    hook(id, 'SessionStart', { conversationId: CHILD })
    hook(id, 'PreToolUse', { conversationId: CHILD, stepIdx: 2, toolCall: STANDING_CRON })
    hook(id, 'PreToolUse', {
      conversationId: CHILD,
      stepIdx: 3,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'coder', Role: 'Grandchild spawn' }] }
      }
    })
    hook(id, 'Stop', { fullyIdle: false })

    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: STANDING_CRON, stepIdx: 4 })
    await hooksTaken(id)
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve Schedule')}`))
    say(id, state('idle'))

    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        fullyIdle: false
      }
    })
    await vi.waitFor(() => expect(sessions['runs'].get(id)?.exitedAskToIdle).toBe(false))
    expect(sessions['runs'].get(id)?.schedules?.has(`${A}/task-4`)).toBe(false)
    expect(sessions['runs'].get(id)?.schedules?.has(`${CHILD}/task-2`)).toBe(true)
    expect(sessions['runs'].get(id)?.pendingSpawns).toEqual([
      {
        id: `${CHILD}/subagent-3-0`,
        parentId: CHILD,
        stepIdx: '3',
        label: 'coder: Grandchild spawn'
      }
    ])

    hook(id, 'PreInvocation', { conversationId: CHILD, invocationNum: 1 })
    hook(id, 'Stop', { conversationId: CHILD, fullyIdle: false })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD, kind: 'agent', label: 'research: Active child', state: 'working' },
        {
          id: `${CHILD}/subagent-3-0`,
          kind: 'agent',
          label: 'coder: Grandchild spawn',
          state: 'working'
        },
        {
          id: `${CHILD}/task-2`,
          kind: 'monitor',
          label: 'Cron (0 * * * *): Check the build',
          state: 'waiting'
        }
      ])
    )
  })

  it('tracks flat agy 1.5.11 invoke_subagent, grandchild SessionStart without parentConversationId, woken PreInvocation, reviewing title settles, and omitted protojson fullyIdle', async () => {
    fake.apiAnswers = true
    let pushStream!: (msg: unknown) => void
    fake.streamHandler = (res) => {
      res.writeHead(200, { 'content-type': 'application/connect+json' })
      pushStream = (msg) => res.write(streamFrame(msg))
    }
    const GRAND = 'f7a8b9c0-d1e2-4f3a-8b4c-5d6e7f8a9b0c'
    const id = await boundTab()
    await vi.waitFor(() => expect(pushStream).toBeDefined())
    say(id, state('working'))
    hook(id, 'PreToolUse', {
      stepIdx: 1,
      toolCall: {
        name: 'invoke_subagent',
        args: { TypeName: 'teamwork', Role: 'Teamwork Multi-Agent Team', Prompt: 'Build M1' }
      }
    })
    hook(id, 'PostToolUse', {
      stepIdx: 1,
      error: '',
      toolCall: { name: 'invoke_subagent', args: { TypeName: 'teamwork' } }
    })
    hook(id, 'SessionStart', { conversationId: CHILD })
    hook(id, 'PreToolUse', {
      conversationId: CHILD,
      stepIdx: 2,
      toolCall: {
        name: 'invoke_subagent',
        args: { TypeName: 'teamwork_interviewer', Role: 'Task Interviewer', Prompt: 'Ask 5' }
      }
    })
    hook(id, 'PostToolUse', {
      conversationId: CHILD,
      stepIdx: 2,
      error: '',
      toolCall: { name: 'invoke_subagent', args: { TypeName: 'teamwork_interviewer' } }
    })
    hook(id, 'SessionStart', { conversationId: GRAND })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD, kind: 'agent', label: 'Teamwork Multi-Agent Team', state: 'working' },
        {
          id: GRAND,
          kind: 'agent',
          label: 'teamwork_interviewer: Task Interviewer',
          state: 'working'
        }
      ])
    )
    hook(id, 'Stop', { conversationId: GRAND, fullyIdle: true })
    hook(id, 'Stop', { conversationId: CHILD, fullyIdle: true })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())

    hook(id, 'PreInvocation', { conversationId: GRAND, invocationNum: 0 })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        {
          id: GRAND,
          kind: 'agent',
          label: 'teamwork_interviewer: Task Interviewer',
          state: 'working'
        }
      ])
    )
    hook(id, 'Stop', { conversationId: GRAND, fullyIdle: true })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())

    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        backgroundTasksUpdate: {
          totalLength: 1,
          backgroundTasks: [
            {
              taskSnapshot: {
                taskId: `${A}/task-9`,
                toolName: 'run_command',
                description: 'sleep 25'
              }
            }
          ]
        }
      }
    })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: `${A}/task-9`, kind: 'command', label: 'sleep 25', state: 'working', stoppable: true }
      ])
    )
    expect(runtime.statusOf(id)).toBe('working')

    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        fullyIdle: true,
        backgroundTasksUpdate: {}
      }
    })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())
    expect(runtime.statusOf(id)).toBe('waiting')

    const brain = path.join(gemini, 'antigravity-cli', 'brain', A)
    fs.mkdirSync(brain, { recursive: true })
    fs.writeFileSync(path.join(brain, 'plan.md'), '# Plan')
    fs.writeFileSync(
      path.join(brain, 'plan.md.metadata.json'),
      JSON.stringify({ requestFeedback: true, updatedAt: '1' })
    )
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve plan')}`))
    await vi.waitFor(() => expect(sessions.openApproval(id)?.plan).toBe(true))
    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        fullyIdle: true
      }
    })
    await new Promise((r) => setTimeout(r, 50))
    expect(sessions.openApproval(id)?.plan).toBe(true)
    expect(runtime.statusOf(id)).toBe('approval')
  })

  // AGY§13
  it('a local tab shows a subagent and a background command started in one reply side by side, and the subagent leaves the row when it ends, even with the title input still saying it runs', async () => {
    fake.apiAnswers = true
    fake.backgroundTasks = {}
    const id = await boundTab()
    const helper = {
      name: 'invoke_subagent',
      args: { TypeName: 'self', Role: 'Check the logs', Prompt: 'Read the logs and report' }
    }
    const titleSays = (status: string): void =>
      title(id, {
        conversation_id: A,
        task_count: 1,
        subagents: [{ name: 'self', role: 'Read the logs and report', status }]
      })
    const sleeping = {
      id: `${A}/task-3`,
      kind: 'command',
      label: 'sleep 60',
      state: 'working',
      stoppable: true
    }
    hook(id, 'PreInvocation', { invocationNum: 0 })
    hook(id, 'PreToolUse', { stepIdx: 2, toolCall: helper })
    hook(id, 'PostToolUse', { stepIdx: 2, toolCall: helper })
    hook(id, 'SessionStart', { conversationId: CHILD })
    hook(id, 'PreToolUse', { stepIdx: 3, toolCall: command('sleep 60') })
    hook(id, 'PreInvocation', { conversationId: CHILD, invocationNum: 0 })
    fake.backgroundTasks = {
      tasks: [
        {
          conversationId: A,
          task: { taskId: `${A}/task-3`, toolName: 'run_command', description: 'sleep 60' }
        }
      ]
    }
    hook(id, 'PreInvocation', { invocationNum: 1 })
    hook(id, 'Stop', { fullyIdle: false })
    titleSays('running')
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD, kind: 'agent', label: 'Check the logs', state: 'working' },
        sleeping
      ])
    )

    hook(id, 'Stop', { conversationId: CHILD, fullyIdle: true })
    titleSays('running')
    await hooksTaken(id)
    await vi.waitFor(() => expect(sessions.list()[0].background).toEqual([sleeping]))
    titleSays('completed')
    await hooksTaken(id)
    expect(sessions.list()[0].background).toEqual([sleeping])
  })

  // AGY§13
  it.each([
    {
      how: 'their own hooks said they ended',
      ended: [2, 3, 4],
      end: async (id: string) => {
        hook(id, 'PostToolUse', { toolCall: command('sleep 60'), stepIdx: 2, error: '' })
        hook(id, 'PostToolUse', { toolCall: daemon('npm run dev'), stepIdx: 3, error: '' })
        hook(id, 'PostToolUse', { toolCall: TIMER, stepIdx: 4, error: '' })
      }
    },
    {
      how: 'agy stopped them with manage_task',
      ended: [2, 3, 4],
      end: async (id: string) => {
        hook(id, 'PostToolUse', { toolCall: killTask(`${A}/task-2`), stepIdx: 6, error: '' })
        hook(id, 'PostToolUse', { toolCall: killTask('task-3'), stepIdx: 7, error: '' })
        hook(id, 'PostToolUse', { toolCall: killTask('task-4'), stepIdx: 8, error: '' })
      }
    },
    {
      how: 'the user pressed Stop on its card',
      ended: [2],
      end: async (id: string) => {
        expect(await sessions.stopBackground(id, `${A}/task-2`)).toBeNull()
      }
    }
  ])(
    'a local tab keeps ended work off its list when an old answer from agy that still lists it arrives late: $how',
    async ({ ended, end }) => {
      fake.apiAnswers = true
      const id = await boundTab()
      const agyLists = (stillRunning: string): void => {
        fake.backgroundTasks = {
          tasks: [
            { taskId: `${A}/task-2`, toolName: 'run_command' },
            { taskId: `${A}/task-3`, toolName: 'run_command', isDaemon: true },
            { taskId: `${A}/task-4`, toolName: 'schedule' },
            { taskId: `${A}/task-5`, toolName: 'run_command', description: stillRunning }
          ].map((task) => ({ conversationId: A, task }))
        }
      }
      const shown = (): string[] => (sessions.list()[0].background ?? []).map((item) => item.id)
      const labels = (): string[] => (sessions.list()[0].background ?? []).map((item) => item.label)
      const idsOf = (...steps: number[]): string[] => steps.map((n) => `${A}/task-${n}`)
      hook(id, 'PreToolUse', { toolCall: command('sleep 60'), stepIdx: 2 })
      hook(id, 'PreToolUse', { toolCall: daemon('npm run dev'), stepIdx: 3 })
      hook(id, 'PreToolUse', { toolCall: TIMER, stepIdx: 4 })
      hook(id, 'PreToolUse', { toolCall: command('npm test'), stepIdx: 5 })
      agyLists('in the first answer')
      title(id, { conversation_id: A, agent_state: 'idle', task_count: 4 })
      await vi.waitFor(() => expect(shown().sort()).toEqual(idsOf(2, 3, 4, 5)))

      let letTheOldAnswerIn!: () => void
      fake.backgroundTasksHeldUntil = new Promise((resolve) => (letTheOldAnswerIn = resolve))
      agyLists('in the late answer')
      const asked = sent('ListBackgroundTasks').length
      title(id, { conversation_id: A, agent_state: 'idle', task_count: 4 })
      await vi.waitFor(() => expect(sent('ListBackgroundTasks')).toHaveLength(asked + 1))
      await end(id)
      await hooksTaken(id)
      const left = idsOf(...[2, 3, 4, 5].filter((n) => !ended.includes(n)))
      expect(shown().sort()).toEqual(left)
      expect(labels()).toContain('in the first answer')

      letTheOldAnswerIn()
      await vi.waitFor(() => expect(labels()).toContain('in the late answer'))
      expect(shown().sort()).toEqual(left)
    }
  )

  // AGY§13
  it('a local tab puts back a command and a timer it took for declined at the next turn, once a late answer from agy says they still run', async () => {
    fake.apiAnswers = true
    const id = await boundTab()
    hook(id, 'PreToolUse', { toolCall: command('sleep 60'), stepIdx: 2 })
    hook(id, 'PreToolUse', { toolCall: TIMER, stepIdx: 3 })
    fake.backgroundTasks = {
      tasks: [
        { taskId: `${A}/task-2`, toolName: 'run_command', description: 'sleep 60' },
        { taskId: `${A}/task-3`, toolName: 'schedule', description: 'Look again' }
      ].map((task) => ({ conversationId: A, task }))
    }
    let letTheAnswerIn!: () => void
    fake.backgroundTasksHeldUntil = new Promise((resolve) => (letTheAnswerIn = resolve))
    title(id, { conversation_id: A, agent_state: 'idle', task_count: 2 })
    await vi.waitFor(() => expect(sent('ListBackgroundTasks')).toHaveLength(1))
    hook(id, 'PreInvocation', { invocationNum: 0 })
    await hooksTaken(id)
    expect(sessions['runs'].get(id)?.commands?.size).toBe(0)
    expect(sessions['runs'].get(id)?.schedules?.size).toBe(0)

    letTheAnswerIn()
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toMatchObject([
        { id: `${A}/task-2`, kind: 'command', label: 'sleep 60', state: 'working' },
        { id: `${A}/task-3`, kind: 'monitor', label: 'Look again', state: 'waiting' }
      ])
    )
  })

  const SERVER = `${A}/task-3`
  const OWN_TIMER = `${A}/task-4`
  const SUBAGENTS_TIMER = `${CHILD}/task-2`

  // AGY§13 AGY§16
  it.each([
    {
      how: 'the old answer, then agy’s next title',
      stillRuns: []
    },
    {
      how: 'agy’s next title, then the old answer',
      titleComesFirst: true,
      stillRuns: []
    },
    {
      how: 'the stream still lists the timer, which runs on, as does a subagent’s',
      streamStillListsTheTimer: true,
      stillRuns: [OWN_TIMER, SUBAGENTS_TIMER]
    },
    {
      how: 'the stream lists nothing, yet agy, asked afresh, says the dev server runs on',
      titleComesFirst: true,
      stillRuns: [SERVER]
    },
    {
      how: 'agy does not answer when asked afresh, and what the old answer says of the other timers, a subagent’s too, still counts',
      streamStillListsTheTimer: true,
      freshAnswerFails: true,
      stillRuns: [OWN_TIMER, SUBAGENTS_TIMER]
    },
    {
      how: 'a command that the next prompt is starting, which neither answer lists yet, is listed once it runs on in the background',
      nextPromptStartsACommand: true,
      stillRuns: []
    },
    {
      how: 'a command that starts and runs on in the background while a slow fresh answer, which does not list it, is on its way stays listed',
      nextPromptStartsACommand: true,
      freshAnswerIsSlow: true,
      stillRuns: []
    }
  ])(
    'a local tab never lists again a dev server or a timer that ended with no hook, only on agy’s state stream, while an old answer that still lists them was on its way: $how',
    async ({
      titleComesFirst,
      streamStillListsTheTimer,
      freshAnswerFails,
      nextPromptStartsACommand,
      freshAnswerIsSlow,
      stillRuns
    }) => {
      fake.apiAnswers = true
      let pushStream!: (msg: unknown) => void
      fake.streamHandler = (res) => {
        res.writeHead(200, { 'content-type': 'application/connect+json' })
        pushStream = (msg) => res.write(streamFrame(msg))
      }
      const id = await boundTab()
      await vi.waitFor(() => expect(pushStream).toBeDefined())
      const all = [SERVER, OWN_TIMER, SUBAGENTS_TIMER]
      const tasksOf = (ids: string[], description: string): Record<string, unknown>[] =>
        ids.map((taskId) =>
          taskId === SERVER
            ? { taskId, description, toolName: 'run_command', isDaemon: true }
            : { taskId, description, toolName: 'schedule' }
        )
      const agyLists = (ids: string[], description: string): void => {
        fake.backgroundTasks = {
          tasks: tasksOf(ids, description).map((task) => ({
            conversationId: String(task.taskId).split('/')[0],
            task
          }))
        }
      }
      const shown = (): { id: string; label: string }[] =>
        (sessions.list()[0].background ?? []).map(({ id, label }) => ({ id, label }))
      const shownIds = (): string[] => shown().map((item) => item.id)
      const agyTitle = (taskCount: number): void =>
        title(id, { conversation_id: A, agent_state: 'idle', task_count: taskCount })
      const everyAnswerIsIn = (): Promise<void> =>
        vi.waitFor(() => expect(sessions['runs'].get(id)?.askingCommands).toBe(false))

      hook(id, 'PreToolUse', { toolCall: daemon('npm run dev'), stepIdx: 3 })
      hook(id, 'PreToolUse', { toolCall: TIMER, stepIdx: 4 })
      hook(id, 'SessionStart', { conversationId: CHILD })
      hook(id, 'PreToolUse', { conversationId: CHILD, toolCall: TIMER, stepIdx: 2 })
      hook(id, 'Stop', { conversationId: CHILD, fullyIdle: true })
      agyLists(all, 'in the first answer')
      agyTitle(all.length)
      await vi.waitFor(() => expect(shownIds()).toEqual(all))
      await everyAnswerIsIn()

      let letTheOldAnswerIn!: () => void
      fake.backgroundTasksHeldUntil = new Promise((resolve) => (letTheOldAnswerIn = resolve))
      agyLists(all, 'in the old answer')
      const asked = sent('ListBackgroundTasks').length
      agyTitle(all.length)
      await vi.waitFor(() => expect(sent('ListBackgroundTasks')).toHaveLength(asked + 2))
      agyLists(stillRuns, 'in the fresh answer')
      if (freshAnswerFails) fake.apiAnswers = false
      pushStream({
        update: {
          conversationId: A,
          status: 'CASCADE_RUN_STATUS_IDLE',
          fullyIdle: !streamStillListsTheTimer,
          backgroundTasksUpdate: streamStillListsTheTimer
            ? { totalLength: 1, backgroundTasks: tasksOf([OWN_TIMER], 'on the stream') }
            : {}
        }
      })
      await vi.waitFor(() =>
        expect(shownIds()).toEqual(streamStillListsTheTimer ? [OWN_TIMER, SUBAGENTS_TIMER] : [])
      )
      const listsBefore = events('background-changed').length

      if (titleComesFirst) agyTitle(stillRuns.length)
      let letTheFreshAnswerIn = (): void => {}
      if (freshAnswerIsSlow) {
        fake.backgroundTasksHeldUntil = new Promise((resolve) => (letTheFreshAnswerIn = resolve))
        letTheOldAnswerIn()
        await vi.waitFor(() => expect(sent('ListBackgroundTasks')).toHaveLength(asked + 4))
      }
      if (nextPromptStartsACommand) {
        hook(id, 'PreInvocation', { invocationNum: 0 })
        hook(id, 'PreToolUse', { toolCall: command('npm test'), stepIdx: 6 })
      }
      if (freshAnswerIsSlow) hook(id, 'Stop', { fullyIdle: false })
      await hooksTaken(id)
      letTheOldAnswerIn()
      letTheFreshAnswerIn()
      await everyAnswerIsIn()
      if (nextPromptStartsACommand && !freshAnswerIsSlow) hook(id, 'Stop', { fullyIdle: false })
      if (!nextPromptStartsACommand && !titleComesFirst) agyTitle(stillRuns.length)
      await hooksTaken(id)
      await everyAnswerIsIn()

      const listedSince = events('background-changed')
        .slice(listsBefore)
        .flatMap((event) => (event.type === 'background-changed' ? event.items : []))
        .map((item) => item.id)
      const ended = all.filter((one) => !stillRuns.some((id) => id === one))
      expect(listedSince.filter((one) => ended.includes(one))).toEqual([])
      expect(shown()).toEqual([
        ...stillRuns.map((one) => ({
          id: one,
          label: freshAnswerFails ? 'in the old answer' : 'in the fresh answer'
        })),
        ...(nextPromptStartsACommand ? [{ id: `${A}/task-6`, label: 'npm test' }] : [])
      ])
    }
  )
})
