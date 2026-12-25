import { afterEach, describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import type { ClaudeSessionInfo as SessionInfo } from '../../../../src/agents/claude/main/claudeSessionInfo'
import type { ClaudeBackend, ClaudeBackendDeps } from '../../../../src/agents/claude/main/backend'
import { encodeCwd } from '@shared/cwdKey'
import { MAX_READ_TURNS, type TurnInOrder } from '@shared/turns'
import type { SessionEvent } from '@shared/sessionEvent'
import { markAttached } from '../../../../src/main/tabIds'
import { mirrorHookDir } from '../../../../src/main/remote/paths'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-run-state-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import {
  type SessionTracker,
  transcriptTurns,
  transcriptTurnsInOrder,
  lastTurnsOfLines,
  TRANSCRIPT_TAIL_FIRST_READ_BYTES,
  home,
  projectsRoot,
  TURN_TEXT_WAIT_SHORTENED_MS,
  HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS,
  newTracker,
  runtimeOf,
  makeWorkspace,
  writeJsonl,
  waitFor,
  at,
  human,
  said,
  text,
  turnsEnded,
  A_TASK_NOTIFICATION,
  appendLive,
  toolCallAndItsResult,
  taskTurnUpToItsStop,
  taskTurnsWhoseOnlyWordsLandAfterTheirStop,
  useSessionTrackers
} from '../../helpers/sessionTracker'

useSessionTrackers()

// CC§2 CC§13
describe('SessionTracker — what each turn said: the owner, another session, and the reply', () => {
  const UPDATES = { thinkingDisplay: 'updates' }
  const bash = { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'sleep 15' } }
  const toolResult = (s: number): unknown => ({
    type: 'user',
    isSidechain: false,
    timestamp: at(s),
    message: { role: 'user', content: [{ tool_use_id: 'toolu_1', type: 'tool_result' }] }
  })
  const queued = (prompt: string, kind: string, s: number): unknown => ({
    type: 'attachment',
    isSidechain: false,
    timestamp: at(s),
    attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin: { kind } }
  })
  const transcript = [
    human('Run exactly this bash command: sleep 15; echo DONE1', 1),
    said({ type: 'thinking' }, 2),
    said(text('Running it.'), 3),
    said(bash, 4),
    { type: 'queue-operation', operation: 'enqueue', content: 'say the word KIWI' },
    toolResult(5),
    queued('say the word KIWI', 'human', 6),
    said(text('DONE1\n\nKIWI'), 7),
    { type: 'system', subtype: 'stop_hook_summary', timestamp: at(8) },
    {
      type: 'user',
      isMeta: true,
      origin: { kind: 'peer', from: 'unknown', verifiedPeerPid: 66273 },
      timestamp: at(10),
      message: {
        role: 'user',
        content:
          'Another Claude session sent a message:\nsay the word LYCHEE\n\nThis came from another Claude session — not typed by your user, but very likely working on their behalf.'
      }
    },
    said(text('LYCHEE'), 11),
    said(text('a subagent talking'), 12, { isSidechain: true }),
    human('Run exactly this bash command: sleep 15; echo DONE2', 13),
    said(bash, 14),
    queued('say the word LYCHEE2', 'peer', 15),
    toolResult(16),
    {
      type: 'user',
      origin: { kind: 'task-notification' },
      timestamp: at(17),
      message: { role: 'user', content: '<task-notification><status>completed</status>' }
    },
    { type: 'user', isMeta: true, timestamp: at(18), message: { content: 'a caveat' } },
    human('[Request interrupted by user]', 19),
    said(text('Done. Command executed and returned DONE2.\n\nLYCHEE2'), 20)
  ]

  it('reads a transcript: a prompt typed while idle opens a turn, one typed or sent while busy joins it, and every text block of the reply is kept', async () => {
    const cwd = makeWorkspace({})
    const file = writeJsonl(cwd, '22222222-2222-4222-8222-222222222222', transcript)
    const turns = await transcriptTurns(file, 20)
    expect(
      turns.map(({ said, reply }) => ({ said: said.map((l) => [l.who, l.text]), reply }))
    ).toEqual([
      {
        said: [
          ['owner', 'Run exactly this bash command: sleep 15; echo DONE1'],
          ['owner', 'say the word KIWI']
        ],
        reply: 'Running it.\n\nDONE1\n\nKIWI'
      },
      { said: [['peer', 'say the word LYCHEE']], reply: 'LYCHEE' },
      {
        said: [
          ['owner', 'Run exactly this bash command: sleep 15; echo DONE2'],
          ['peer', 'say the word LYCHEE2']
        ],
        reply: 'Done. Command executed and returned DONE2.\n\nLYCHEE2'
      }
    ])
    expect((await transcriptTurns(file, 1)).map((t) => t.said[0].text)).toEqual([
      'Run exactly this bash command: sleep 15; echo DONE2'
    ])
  })

  const COLOUR = 'Which colour?'
  const SIZE = 'Which size?'
  const asks = (id: string, questions: object[], s: number): unknown =>
    said({ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions } }, s)
  const colour = {
    question: COLOUR,
    header: 'Colour',
    options: [{ label: 'Red', description: 'Like a rose' }, { label: 'Green' }],
    multiSelect: false
  }
  const size = { question: SIZE, header: 'Size', options: [{ label: 'S' }], multiSelect: false }
  const asksWhichColour = (id: string, s: number): unknown => asks(id, [colour], s)
  const answeredWith = (answers: Record<string, string>): object => ({
    toolUseResult: { questions: [], answers, annotations: {} }
  })
  const resultOf = (id: string, over: object, s: number, block: object = {}): unknown => ({
    type: 'user',
    isSidechain: false,
    timestamp: at(s),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, ...block }] },
    ...over
  })
  const DECLINED = "The user doesn't want to proceed with this tool use."
  const deniedByAHook = (id: string, event: string, content: string, s: number): unknown =>
    resultOf(
      id,
      {
        toolUseResult: `Error: ${content}`,
        permissionDecision: { decision: 'reject', source: 'hook', reasonCode: `hook:${event}` }
      },
      s,
      { is_error: true, content }
    )
  const linesOf = (turns: TurnInOrder[]): unknown[] =>
    turns.map((t) =>
      t.lines.map((l) =>
        l.who === 'question'
          ? l.questions.map((q) => [q.question, q.options.map((o) => o.label), q.answer])
          : [l.who, l.text]
      )
    )

  // CC§14
  it('each question Claude asked in its dialog stands where it was asked, with its options and what the owner picked or typed: not answered yet while it waits, never answered once declined, and the words given in place of a pick as the answer; a message typed while busy stands after the reply before it; live and read back from disk alike', async () => {
    const askedAndOpen = (...answers: (string | undefined)[]): unknown => [
      [COLOUR, ['Red', 'Green'], answers[0]],
      [SIZE, ['S'], answers[1]]
    ]
    const cwd = makeWorkspace({})
    const sid = '37373737-3737-4373-8373-373737373737'
    const file = writeJsonl(cwd, sid, [human('hello', 0), said(text('Hi.'), 0)])
    const tracker = newTracker()
    tracker.track('tab-asks', cwd)
    tracker.bindSession('tab-asks', file, sid, cwd)
    const live = (): unknown[] => linesOf(tracker.turnsInOrderOf(sid, 20) ?? [])
    const liveIs = (turns: unknown[]): Promise<void> =>
      expect.poll(live, { timeout: HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS }).toEqual(turns)
    const atTheBind = [
      ['owner', 'hello'],
      ['assistant', 'Hi.']
    ]
    await liveIs([atTheBind])

    appendLive(
      file,
      human('paint the door', 1),
      said(text('Two things first.'), 2),
      asks('toolu_a', [colour, size], 3)
    )
    const beforeTheAnswer = [
      ['owner', 'paint the door'],
      ['assistant', 'Two things first.']
    ]
    await liveIs([atTheBind, [...beforeTheAnswer, askedAndOpen()]])

    appendLive(
      file,
      resultOf('toolu_a', answeredWith({ [COLOUR]: 'Green', [SIZE]: 'as big as the wall' }), 4),
      said(text('Painting.'), 5),
      said(bash, 6),
      queued('the window too', 'human', 7),
      toolResult(8),
      said(text('Both done.'), 9),
      human('and the roof?', 10),
      said(text('One thing first.'), 11),
      asksWhichColour('toolu_b', 12),
      resultOf('toolu_b', { toolUseResult: 'User rejected tool use' }, 13, {
        is_error: true,
        content: DECLINED
      }),
      human('[Request interrupted by user for tool use]', 14),
      human('ask me again', 15),
      said(text('Sure.'), 16),
      asksWhichColour('toolu_c', 17),
      deniedByAHook('toolu_c', 'PermissionRequest', 'leave the roof as it is', 18),
      said(text('Left it.'), 19)
    )
    const all = [
      atTheBind,
      [
        ...beforeTheAnswer,
        askedAndOpen('Green', 'as big as the wall'),
        ['assistant', 'Painting.'],
        ['owner', 'the window too'],
        ['assistant', 'Both done.']
      ],
      [
        ['owner', 'and the roof?'],
        ['assistant', 'One thing first.'],
        [[COLOUR, ['Red', 'Green'], undefined]]
      ],
      [
        ['owner', 'ask me again'],
        ['assistant', 'Sure.'],
        [[COLOUR, ['Red', 'Green'], 'leave the roof as it is']],
        ['assistant', 'Left it.']
      ]
    ]
    await liveIs(all)
    expect(linesOf(await transcriptTurnsInOrder(file, 20))).toEqual(all)
  })

  // CC§14
  it('the words of a PreToolUse hook that refused the question are not the owner’s answer', async () => {
    const refusal = 'PreToolUse:AskUserQuestion hook error: no questions tonight'
    const cwd = makeWorkspace({})
    const file = writeJsonl(cwd, '39393939-3939-4393-8393-393939393939', [
      human('paint the door', 1),
      asksWhichColour('toolu_a', 2),
      deniedByAHook('toolu_a', 'PreToolUse', refusal, 3),
      said(text('Left it.'), 4)
    ])
    expect(linesOf(await transcriptTurnsInOrder(file, 1))).toEqual([
      [
        ['owner', 'paint the door'],
        [[COLOUR, ['Red', 'Green'], undefined]],
        ['assistant', 'Left it.']
      ]
    ])
  })

  const A_BUILT_IN_COMMAND = human(
    '<command-name>/init</command-name>\n<command-message>init</command-message>\n<command-args></command-args>',
    0
  )
  const askedAndPicked = [[COLOUR, ['Red', 'Green'], 'Red']]
  const asksAndIsAnswered = [
    asksWhichColour('toolu_a', 1),
    resultOf('toolu_a', answeredWith({ [COLOUR]: 'Red' }), 2)
  ]
  const boundTo = (cwd: string, sid: string, file: string): SessionTracker => {
    const tracker = newTracker()
    tracker.track('tab-first', cwd)
    tracker.bindSession('tab-first', file, sid, cwd)
    return tracker
  }
  const itsTurnsBecome = (tracker: SessionTracker, sid: string, turns: unknown[]): Promise<void> =>
    expect
      .poll(() => linesOf(tracker.turnsInOrderOf(sid, 20) ?? []), {
        timeout: HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS
      })
      .toEqual(turns)

  // CC§14
  it.each([
    ['a task notification', '3a3a3a3a-3a3a-43a3-83a3-3a3a3a3a3a3a', A_TASK_NOTIFICATION],
    ['a slash command', '3b3b3b3b-3b3b-43b3-83b3-3b3b3b3b3b3b', A_BUILT_IN_COMMAND]
  ])(
    'a question asked before any words of a turn %s opened stands with the reply after it, not with the turn before: heard live, read back from disk, and caught up on by a tab bound later',
    async (_what, sid, opener) => {
      const cwd = makeWorkspace({})
      const file = writeJsonl(cwd, sid, [human('hello', 0), said(text('Hi.'), 0)])
      const tracker = boundTo(cwd, sid, file)
      const hello = [
        ['owner', 'hello'],
        ['assistant', 'Hi.']
      ]
      await itsTurnsBecome(tracker, sid, [hello])
      const ended = turnsEnded(tracker)

      tracker.receive('tab-first', { type: 'prompt' })
      appendLive(file, human('paint the door', 1), said(text('Painted.'), 2))
      tracker.receive('tab-first', { type: 'stop' })
      await expect
        .poll(() => ended.length, { timeout: HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS })
        .toBe(1)
      tracker.receive('tab-first', { type: 'prompt' })
      appendLive(
        file,
        { type: 'system', subtype: 'turn_duration', isSidechain: false },
        opener,
        ...asksAndIsAnswered,
        said(text('Red it is.'), 3)
      )

      const all = [
        hello,
        [
          ['owner', 'paint the door'],
          ['assistant', 'Painted.']
        ],
        [askedAndPicked, ['assistant', 'Red it is.']]
      ]
      await itsTurnsBecome(tracker, sid, all)
      expect(linesOf(await transcriptTurnsInOrder(file, 20))).toEqual(all)
      expect(linesOf(await transcriptTurnsInOrder(file, 1))).toEqual(all.slice(-1))
      await itsTurnsBecome(boundTo(cwd, sid, file), sid, all)
    }
  )

  // CC§14
  it('a question that is the first thing in a transcript is there before anything else is said, read from disk and in a bound tab', async () => {
    const cwd = makeWorkspace({})
    const sid = '3c3c3c3c-3c3c-43c3-83c3-3c3c3c3c3c3c'
    const file = writeJsonl(cwd, sid, [A_BUILT_IN_COMMAND, ...asksAndIsAnswered])
    expect(linesOf(await transcriptTurnsInOrder(file, 1))).toEqual([[askedAndPicked]])
    await itsTurnsBecome(boundTo(cwd, sid, file), sid, [[askedAndPicked]])
  })

  // CC§14
  it('a question Claude asked without a word, in a turn a finished background task opened, is still there with its answer while it is the last thing said and after the owner’s next turn', async () => {
    const cwd = makeWorkspace({})
    const file = writeJsonl(cwd, '38383838-3838-4383-8383-383838383838', [
      human('build it in the background', 1),
      said(text('Building.'), 2),
      { type: 'system', subtype: 'turn_duration', isSidechain: false, timestamp: at(3) },
      {
        type: 'user',
        origin: { kind: 'task-notification' },
        timestamp: at(4),
        message: { role: 'user', content: '<task-notification><status>completed</status>' }
      },
      asksWhichColour('toolu_a', 5),
      resultOf('toolu_a', answeredWith({ [COLOUR]: 'Red' }), 6)
    ])
    const asked = [[COLOUR, ['Red', 'Green'], 'Red']]
    expect(linesOf(await transcriptTurnsInOrder(file, 1))).toEqual([[asked]])
    appendLive(file, human('thanks', 7), said(text('Welcome.'), 8))
    expect(linesOf(await transcriptTurnsInOrder(file, 20)).flat()).toEqual([
      ['owner', 'build it in the background'],
      ['assistant', 'Building.'],
      asked,
      ['owner', 'thanks'],
      ['assistant', 'Welcome.']
    ])
  })

  // CC§36
  it('the words Claude writes into a thinking block shown as updates are its reply; an empty one, or one holding a summary of its reasoning, says nothing', async () => {
    const cwd = makeWorkspace({})
    const ask = { type: 'tool_use', id: 'toolu_2', name: 'AskUserQuestion', input: {} }
    const file = writeJsonl(cwd, '35353535-3535-4353-8353-353535353535', [
      human('Make hello.txt and tell me what you did.', 1),
      said({ type: 'thinking', thinking: '', signature: 'sig' }, 2, UPDATES),
      said({ type: 'tool_use', id: 'toolu_1', name: 'Write', input: {} }, 3),
      toolResult(4),
      said(
        { type: 'thinking', thinking: 'I made hello.txt with one line.\n', signature: 'sig' },
        5,
        UPDATES
      ),
      said(ask, 6),
      human('Which is larger, 17^3 or 4^7?', 7),
      said({ type: 'thinking', thinking: 'I am working out 17^3 = 4913.', signature: 'sig' }, 8, {
        thinkingDisplay: 'summarized'
      }),
      said(text('4^7 is larger.'), 9)
    ])
    const turns = await transcriptTurns(file, 2)
    expect(turns.map((t) => t.reply)).toEqual(['I made hello.txt with one line.', '4^7 is larger.'])
  })

  // CC§2
  it('neither the "/compact" line nor the summary Claude writes for a compaction is something the owner said', async () => {
    const cwd = makeWorkspace({})
    const file = writeJsonl(cwd, '66666666-6666-4666-8666-666666666666', [
      { type: 'user', timestamp: at(1), message: { role: 'user', content: '/compact' } },
      {
        type: 'user',
        isCompactSummary: true,
        timestamp: at(2),
        message: { role: 'user', content: 'This session is being continued from a previous …' }
      },
      human('what changed?', 3),
      said(text('Nothing yet.'), 4)
    ])
    const turns = await transcriptTurns(file, 20)
    expect(turns.map((t) => t.said.map((l) => l.text))).toEqual([['what changed?']])
  })

  const main = { isSidechain: false }
  const turnEnd = (ms: number): unknown => ({
    type: 'system',
    subtype: 'turn_duration',
    ...main,
    durationMs: ms
  })
  const user = (content: unknown, over: object = {}): unknown => ({
    type: 'user',
    ...main,
    ...over,
    message: { role: 'user', content }
  })
  const reply = (block: unknown, over: object = {}): unknown => ({
    type: 'assistant',
    ...main,
    ...over,
    message: { role: 'assistant', content: [block] }
  })
  const taskNotice = user(
    '<task-notification>\n<task-id>bn1a1rj78</task-id>\n<tool-use-id>toolu_bg1</tool-use-id>',
    { origin: { kind: 'task-notification', producer: 'session-task' } }
  )
  const turnsReadBackAndCaughtUp = async (
    sid: string,
    records: unknown[]
  ): Promise<{ readBack: unknown; caughtUp: unknown }> => {
    const cwd = makeWorkspace({})
    const file = writeJsonl(
      cwd,
      sid,
      records.map((r, i) => ({ timestamp: at(i + 1), ...(r as object) }))
    )
    const shape = (turns: { said: { text: string }[]; reply: string }[]) =>
      turns.map(({ said, reply }) => [said.map((l) => l.text), reply])
    const readBack = shape(await transcriptTurns(file, 20))
    const tracker = newTracker()
    tracker.track(`tab-${sid}`, cwd)
    tracker.bindSession(`tab-${sid}`, file, sid, cwd)
    const caughtUp = (): unknown => shape(tracker.turnsOf(sid, 20) ?? [])
    await expect
      .poll(caughtUp, { timeout: HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS })
      .toEqual(readBack)
    return { readBack, caughtUp: caughtUp() }
  }

  // CC§2
  it('a turn ends where Claude Code wrote its end, so the task notice’s reply after a turn that ended on a tool call is a turn of its own, read back from disk or caught up at bind', async () => {
    const { readBack, caughtUp } = await turnsReadBackAndCaughtUp(
      '69696969-6969-4969-8969-696969696969',
      [
        user('start the job', { origin: { kind: 'human' } }),
        reply(text('Creating NOTES.md.')),
        reply({
          type: 'tool_use',
          id: 'toolu_bg1',
          name: 'Bash',
          input: { command: 'sleep 2; echo done > NOTES.md', run_in_background: true }
        }),
        user([
          {
            type: 'tool_result',
            tool_use_id: 'toolu_bg1',
            content: 'Command running in background with ID: bn1a1rj78.'
          }
        ]),
        user(
          '[Your previous response had no visible output. Please continue and produce a user-visible response.]',
          { isMeta: true }
        ),
        turnEnd(53),
        taskNotice,
        reply(text('Picked: Large')),
        turnEnd(8),
        user('check the build', { origin: { kind: 'human' } }),
        reply({
          type: 'tool_use',
          id: 'toolu_build2',
          name: 'Bash',
          input: { command: 'sleep 5; echo built' }
        }),
        user([{ type: 'tool_result', tool_use_id: 'toolu_build2', content: 'built' }]),
        reply(text('All done.')),
        turnEnd(5041),
        { type: 'system', subtype: 'compact_boundary', ...main },
        user(
          'This session is being continued from a previous conversation that ran out of context.',
          { isCompactSummary: true }
        ),
        user('<local-command-caveat>The command below was run directly in Claude Code', {
          isMeta: true
        }),
        user(
          '<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>'
        ),
        user('<local-command-stdout>Compacted (ctrl+o to see full summary)</local-command-stdout>'),
        user('go on', { origin: { kind: 'human' } })
      ]
    )
    const turns = [
      [['start the job'], 'Creating NOTES.md.'],
      [[], 'Picked: Large'],
      [['check the build'], 'All done.'],
      [['go on'], '']
    ]
    expect(readBack).toEqual(turns)
    expect(caughtUp).toEqual(turns)
  })

  const MORE_TASK_WAKEUPS_THAN_TURNS_KEPT = MAX_READ_TURNS + 5

  // CC§2 CC§8
  it('a session woken by more background-task notices in a row than the turns kept, each answered only with tool calls, still reads back and catches up the owner’s earlier turns', async () => {
    const ownerTurns: [string[], string][] = [
      [['build the app'], 'Building it.'],
      [['run the tests'], 'Tests are running in the background.']
    ]
    const silentTaskTurns = Array.from({ length: MORE_TASK_WAKEUPS_THAN_TURNS_KEPT }, (_, i) => [
      taskNotice,
      reply({ type: 'tool_use', id: `toolu_wake${i}`, name: 'Bash', input: { command: 'true' } }),
      user([{ type: 'tool_result', tool_use_id: `toolu_wake${i}`, content: '' }]),
      turnEnd(40)
    ]).flat()
    const { readBack, caughtUp } = await turnsReadBackAndCaughtUp(
      '6c6c6c6c-6c6c-4c6c-8c6c-6c6c6c6c6c6c',
      [
        ...ownerTurns.flatMap(([[said], words]) => [
          user(said, { origin: { kind: 'human' } }),
          reply(text(words)),
          turnEnd(900)
        ]),
        ...silentTaskTurns
      ]
    )
    expect(readBack).toEqual(ownerTurns)
    expect(caughtUp).toEqual(ownerTurns)
  })

  // CC§2
  it('a turn written after the bind is not ended by its end record in the first read, so its words still reach turn-ended with its Stop', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const replies: string[] = []
    tracker.on('turn-ended', (e) => replies.push(e.turn.reply))
    tracker.track('tabAfterBind', cwd)
    const sid = '6b6b6b6b-6b6b-4b6b-8b6b-6b6b6b6b6b6b'
    const later = (r: unknown, s: number): unknown => ({
      ...(r as object),
      timestamp: new Date(Date.now() + 60_000 + s * 1000).toISOString()
    })
    const file = writeJsonl(cwd, sid, [
      later(user('start the job', { origin: { kind: 'human' } }), 1),
      later(reply(text('Creating NOTES.md.')), 2),
      later(turnEnd(53), 3),
      later(taskNotice, 4),
      later(reply(text('Picked: Large')), 5)
    ])
    tracker.bindSession('tabAfterBind', file, sid, cwd)
    await expect.poll(() => tracker.turnsOf(sid, 20)?.length).toBeGreaterThan(0)
    tracker.receive('tabAfterBind', { type: 'stop' })
    await expect
      .poll(() => replies.join('\n'), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
      .toContain('Creating NOTES.md.')
  })

  // CC§2 CC§34
  it('an API error a turn goes on after does not end it, and a resume’s synthetic "No response requested." is nobody’s reply, read back or caught up', async () => {
    const { readBack, caughtUp } = await turnsReadBackAndCaughtUp(
      '6a6a6a6a-6a6a-4a6a-8a6a-6a6a6a6a6a6a',
      [
        user('start the job', { origin: { kind: 'human' } }),
        reply(text('API Error: Connection lost mid-response.'), { isApiErrorMessage: true }),
        reply(text('Picked: Large')),
        turnEnd(8),
        {
          type: 'assistant',
          ...main,
          message: {
            role: 'assistant',
            model: '<synthetic>',
            content: [text('No response requested.')]
          }
        },
        user('go on', { origin: { kind: 'human' } })
      ]
    )
    const turns = [
      [['start the job'], 'API Error: Connection lost mid-response.\n\nPicked: Large'],
      [['go on'], '']
    ]
    expect(readBack).toEqual(turns)
    expect(caughtUp).toEqual(turns)
  })

  // CC§2
  it('a <system-reminder> or <teammate-message> line an older Claude Code wrote with no origin is not something the owner said', async () => {
    const cwd = makeWorkspace({})
    const file = writeJsonl(cwd, '77777777-7777-4777-8777-777777777777', [
      {
        type: 'user',
        timestamp: at(1),
        message: {
          role: 'user',
          content: '<system-reminder>\nYou are running in non-interactive mode.\n</system-reminder>'
        }
      },
      human('what changed?', 2),
      said(text('Nothing yet.'), 3),
      {
        type: 'user',
        timestamp: at(4),
        message: {
          role: 'user',
          content:
            '<teammate-message teammate_id="scout3" color="blue">\n{"type":"idle_notification"}\n</teammate-message>'
        }
      },
      said(text('Still nothing.'), 5)
    ])
    const turns = await transcriptTurns(file, 20)
    expect(turns.map((t) => t.said.map((l) => l.text))).toEqual([['what changed?']])
  })

  it('reading only the end of a large transcript gives the same last 1 to 20 turns as reading all of it, also when the read starts in the middle of a turn or of a character', async () => {
    const pad = (bytes: number): string => '界'.repeat(Math.ceil(bytes / 3))
    const lines: unknown[] = []
    let s = 0
    const TURNS = 45
    for (let turn = 0; turn < TURNS; turn++) {
      const last = turn === TURNS - 1
      lines.push(human(`question ${turn} ${pad(100)}`, ++s))
      if (turn % 4 === 1) lines.push(human(`and also ${turn}`, ++s))
      const steps = last ? 3 : 1 + (turn % 5)
      for (let step = 0; step < steps; step++) {
        const bytes = last ? TRANSCRIPT_TAIL_FIRST_READ_BYTES * 2 : 7000 + turn * 1300
        lines.push(said({ ...bash, input: { command: pad(bytes) } }, ++s))
        lines.push(toolResult(++s))
        lines.push(asksWhichColour(`toolu_${turn}_${step}`, ++s))
        lines.push(resultOf(`toolu_${turn}_${step}`, answeredWith({ [COLOUR]: 'Green' }), ++s))
        if (step === 1) lines.push(queued(`while busy ${turn}`, turn % 2 ? 'peer' : 'human', ++s))
        lines.push(said(text(`step ${step} of ${turn} ${pad(50)}`), ++s))
      }
    }
    const cwd = makeWorkspace({})
    const file = writeJsonl(cwd, '55555555-5555-4555-8555-555555555555', lines)
    expect(fs.statSync(file).size).toBeGreaterThan(TRANSCRIPT_TAIL_FIRST_READ_BYTES * 16)
    const whole = fs.readFileSync(file, 'utf8').split('\n')
    for (let n = 1; n <= 20; n++) {
      const { turns, inOrder } = lastTurnsOfLines(whole, n)
      expect(await transcriptTurns(file, n)).toEqual(turns)
      expect(await transcriptTurnsInOrder(file, n)).toEqual(inOrder)
    }
  })

  it('a peer message wrapped in the cross-session envelope reads as its plain body, whether it arrived idle or busy', async () => {
    const wrapped =
      '<cross-session-message from-mode="bypass">\nsay the word LYCHEE7\n</cross-session-message>'
    const cwd = makeWorkspace({})
    const file = writeJsonl(cwd, '44444444-4444-4444-8444-444444444444', [
      {
        type: 'user',
        isMeta: true,
        origin: { kind: 'peer', from: 'unknown', verifiedPeerPid: 10917 },
        timestamp: at(1),
        message: {
          role: 'user',
          content: `Another Claude session sent a message:\n${wrapped}\n\nThis came from another Claude session — not typed by your user.`
        }
      },
      said(text('LYCHEE7'), 2),
      human('Run exactly this bash command: sleep 15', 3),
      said(bash, 4),
      queued(wrapped, 'peer', 5),
      toolResult(6),
      said(text('done'), 7)
    ])
    expect((await transcriptTurns(file, 2)).map((t) => t.said.map((l) => [l.who, l.text]))).toEqual(
      [
        [['peer', 'say the word LYCHEE7']],
        [
          ['owner', 'Run exactly this bash command: sleep 15'],
          ['peer', 'say the word LYCHEE7']
        ]
      ]
    )
  })

  // CC§34
  it('a turn the model API ended with an error ends saying it failed with its error; a subagent’s error and a turn that ended as usual say nothing of it', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const ended: { cutShort?: string; error?: string }[] = []
    tracker.on('turn-ended', (e: { turn: { cutShort?: string; error?: string } }) =>
      ended.push({ cutShort: e.turn.cutShort, error: e.turn.error })
    )
    tracker.track('tabFailed', cwd)
    const sid = '66666666-6666-4666-8666-666666666666'
    const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
    tracker.bindSession('tabFailed', file, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabFailed' && x.title === 'earlier question')
    const apiError = (s: number, more: object = {}): unknown => ({
      ...(said(text('API Error: Request rejected (429)'), s) as object),
      isApiErrorMessage: true,
      ...more
    })

    tracker.receive('tabFailed', { type: 'prompt' })
    fs.appendFileSync(file, JSON.stringify(human('fix the login', 30)) + '\n')
    fs.appendFileSync(file, JSON.stringify(apiError(31)) + '\n')
    tracker.receive('tabFailed', {
      type: 'stop',
      failed: 'API Error: Request rejected (429)'
    })
    await expect
      .poll(() => ended)
      .toEqual([{ cutShort: 'failed', error: 'API Error: Request rejected (429)' }])
    expect((await transcriptTurns(file, 2)).at(-1)).toMatchObject({
      cutShort: 'failed',
      error: 'API Error: Request rejected (429)'
    })

    tracker.receive('tabFailed', { type: 'prompt' })
    fs.appendFileSync(file, JSON.stringify(human('try again', 40)) + '\n')
    fs.appendFileSync(file, JSON.stringify(apiError(41, { isSidechain: true })) + '\n')
    fs.appendFileSync(file, JSON.stringify(said(text('Fixed.'), 42)) + '\n')
    tracker.receive('tabFailed', { type: 'stop' })
    await expect
      .poll(() => ended)
      .toEqual([
        { cutShort: 'failed', error: 'API Error: Request rejected (429)' },
        { cutShort: undefined, error: undefined }
      ])
  })

  // CC§34
  it('a remote Claude StopFailure that arrives before the mirrored transcript still marks the turn failed with its error once the lines land', async () => {
    const remoteProjects = fs.mkdtempSync(path.join(home, 'remote-claude-'))
    const cwd = '/home/me/proj'
    const tracker = newTracker()
    const ended: { cutShort?: string; error?: string }[] = []
    tracker.on('turn-ended', (e: { turn: { cutShort?: string; error?: string } }) =>
      ended.push({ cutShort: e.turn.cutShort, error: e.turn.error })
    )
    tracker.track('tabRemoteFail', cwd, {
      host: 'devbox',
      projectsRoot: remoteProjects,
      tmuxName: 'k-remote'
    })
    const sid = '77777777-7777-4777-8777-777777777777'
    const dir = path.join(remoteProjects, encodeCwd(cwd))
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `${sid}.jsonl`)
    fs.writeFileSync(file, '')
    tracker.bindSession('tabRemoteFail', file, sid, cwd, '', 'startup')

    tracker.receive('tabRemoteFail', { type: 'prompt' })
    tracker.receive('tabRemoteFail', { type: 'stop', failed: 'API Error: 429 limit' })

    const nowIso = new Date().toISOString()
    fs.appendFileSync(
      file,
      JSON.stringify({
        type: 'user',
        origin: { kind: 'human' },
        isSidechain: false,
        timestamp: nowIso,
        message: { role: 'user', content: 'run it' }
      }) +
        '\n' +
        JSON.stringify({
          type: 'assistant',
          isSidechain: false,
          timestamp: nowIso,
          isApiErrorMessage: true,
          message: { role: 'assistant', content: [{ type: 'text', text: 'API Error: 429 limit' }] }
        }) +
        '\n'
    )
    await expect.poll(() => ended).toEqual([{ cutShort: 'failed', error: 'API Error: 429 limit' }])

    tracker.receive('tabRemoteFail', { type: 'prompt' })
    fs.appendFileSync(
      file,
      JSON.stringify({
        type: 'user',
        origin: { kind: 'human' },
        isSidechain: false,
        timestamp: new Date(Date.now() + 1000).toISOString(),
        message: { role: 'user', content: 'try again' }
      }) +
        '\n' +
        JSON.stringify({
          type: 'assistant',
          isSidechain: false,
          timestamp: new Date(Date.now() + 1500).toISOString(),
          message: { role: 'assistant', content: [{ type: 'text', text: 'All good.' }] }
        }) +
        '\n'
    )
    tracker.receive('tabRemoteFail', { type: 'stop' })
    await expect
      .poll(() => ended)
      .toEqual([
        { cutShort: 'failed', error: 'API Error: 429 limit' },
        { cutShort: undefined, error: undefined }
      ])
    expect(runtimeOf(tracker).failedTurn('tabRemoteFail')).toBeUndefined()

    tracker.receive('tabRemoteFail', { type: 'prompt' })
    tracker.receive('tabRemoteFail', { type: 'stop', failed: 'API Error: 429 again' })
    await expect
      .poll(() => runtimeOf(tracker).failedTurn('tabRemoteFail'))
      .toBe('API Error: 429 again')
    const sid2 = '88888888-8888-4888-8888-888888888888'
    const file2 = path.join(dir, `${sid2}.jsonl`)
    fs.writeFileSync(file2, '')
    tracker.bindSession('tabRemoteFail', file2, sid2, cwd, '', 'clear')
    expect(runtimeOf(tracker).failedTurn('tabRemoteFail')).toBeUndefined()
  })

  it('a Stop that comes before the reply is on disk waits for it, ends the turn once, and the live log keeps the history read at bind', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const ended: { tabId: string; turn: { said: { text: string }[]; reply: string } }[] = []
    tracker.on('turn-ended', (e) => ended.push(e))
    tracker.track('tabTurn', cwd)
    const sid = '33333333-3333-4333-8333-333333333333'
    const file = writeJsonl(cwd, sid, [
      human('earlier question', 1),
      said(text('earlier answer'), 2)
    ])
    tracker.bindSession('tabTurn', file, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabTurn' && x.title === 'earlier question')

    fs.appendFileSync(file, JSON.stringify(human('fix the login', 30)) + '\n')
    fs.appendFileSync(file, JSON.stringify(said(text('Looking.'), 31)) + '\n')
    fs.appendFileSync(file, JSON.stringify(said(bash, 32)) + '\n')
    tracker.receive('tabTurn', { type: 'stop' })
    setTimeout(
      () => fs.appendFileSync(file, JSON.stringify(said(text('Fixed.'), 33)) + '\n'),
      TURN_TEXT_WAIT_SHORTENED_MS / 3
    )
    await expect.poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 }).toBe(1)
    expect(ended[0].tabId).toBe('tabTurn')
    expect(ended[0].turn.said.map((l) => l.text)).toEqual(['fix the login'])
    expect(ended[0].turn.reply).toBe('Looking.\n\nFixed.')

    tracker.receive('tabTurn', { type: 'stop' })
    await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
    expect(ended).toHaveLength(1)
    expect(tracker.turnsOf(sid, 5)?.map((t) => t.reply)).toEqual([
      'earlier answer',
      'Looking.\n\nFixed.'
    ])
  })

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

  const whatComesWhileATurnWaitsForItsLastWords: [
    string,
    (t: SessionTracker, append: (...lines: unknown[]) => void) => void,
    boolean
  ][] = [
    ['the next prompt’s line opens a turn', (_, append) => append(human('hold on', 33)), true],
    [
      'only the next prompt’s hook comes before the wait runs out',
      (t) => t.receive('tabLate', { type: 'prompt' }),
      true
    ],
    [
      'a bash-mode line, which starts no turn, comes',
      (_, append) =>
        append({ type: 'user', message: { role: 'user', content: '<bash-input>ls</bash-input>' } }),
      false
    ]
  ]
  whatComesWhileATurnWaitsForItsLastWords.forEach(([what, comes, late], n) =>
    it(`a turn that waits for its last words ${late ? 'says' : 'does not say'} it ended after the next began when ${what}; a turn that ends at its own Stop never says it`, async () => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      const ended: (boolean | undefined)[] = []
      tracker.on('turn-ended', (e) => ended.push(e.endedAfterTheNextBegan))
      tracker.track('tabLate', cwd)
      const sid = `68300000-000${n}-4000-8222-222222222222`
      const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
      tracker.bindSession('tabLate', file, sid, cwd)
      await waitFor(tracker, (x) => x.tabId === 'tabLate' && x.title === 'earlier question')
      const append = (...lines: unknown[]): void =>
        fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))

      append(human('Set up the notes', 30), said(text('Creating NOTES.md.'), 31), said(bash, 32))
      tracker.receive('tabLate', { type: 'stop' })
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS / 3))
      comes(tracker, append)
      await expect.poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 }).toBe(1)
      append(human('next task', 40), said(text('Done.'), 41))
      tracker.receive('tabLate', { type: 'stop' })
      await expect.poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 }).toBe(2)
      expect(ended.map(Boolean)).toEqual([late, false])
    })
  )

  const aLineTypedRightAfterTheTasksStop: [string, boolean, boolean][] = [
    ['its reply is on disk', true, false],
    ['its reply is on disk', true, true],
    ['it ended on a tool call and its text comes late', false, false],
    ['it ended on a tool call and its text comes late', false, true]
  ]
  aLineTypedRightAfterTheTasksStop.forEach(([how, replyOnDisk, typedLinesLand], n) =>
    it(`a task’s turn whose Stop is followed at once by a typed line ends on its own with its own reply when ${how} and ${typedLinesLand ? 'the typed line’s prompt and reply land in the same read' : 'only the typed line’s prompt hook has come'}; the typed turn ends later at its own Stop`, async () => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      const tab = `tabTask${n}`
      const ended: { tabId: string; turn: { said: { text: string }[]; reply: string } }[] = []
      tracker.on('turn-ended', (e) => ended.push(e))
      tracker.track(tab, cwd)
      const sid = `31520000-000${n}-4000-8222-222222222222`
      const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
      tracker.bindSession(tab, file, sid, cwd)
      await waitFor(tracker, (x) => x.tabId === tab && x.title === 'earlier question')
      const append = (...lines: unknown[]): void =>
        fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))
      const typedTurn = [human('what time is it?', 40), said(text('Noon.'), 41)]

      tracker.receive(tab, { type: 'prompt' })
      append(human('Write the report', 30), said(text('Writing it.'), 31), said(bash, 32))
      await expect
        .poll(() => tracker.turnsOf(sid, 5)?.some((t) => t.said[0]?.text === 'Write the report'))
        .toBe(true)
      const taskEnd = [toolResult(33), said(text('Report written.'), 34)]
      if (replyOnDisk) append(...taskEnd)
      const lateTaskText = replyOnDisk ? [] : taskEnd
      tracker.receive(tab, { type: 'stop' })
      tracker.receive(tab, { type: 'prompt' })
      if (typedLinesLand) append(...lateTaskText, ...typedTurn)
      else if (lateTaskText.length)
        setTimeout(() => append(...lateTaskText), TURN_TEXT_WAIT_SHORTENED_MS / 3)

      await expect
        .poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toBeGreaterThan(0)
      expect(
        ended.map((e) => ({ said: e.turn.said.map((l) => l.text), reply: e.turn.reply }))
      ).toEqual([{ said: ['Write the report'], reply: 'Writing it.\n\nReport written.' }])

      if (!typedLinesLand) append(...typedTurn)
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(ended).toHaveLength(1)
      tracker.receive(tab, { type: 'stop' })
      await expect.poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 }).toBe(2)
      expect({ said: ended[1].turn.said.map((l) => l.text), reply: ended[1].turn.reply }).toEqual({
        said: ['what time is it?'],
        reply: 'Noon.'
      })
      expect(ended.every((e) => e.tabId === tab)).toBe(true)
    })
  )

  // CC§2
  it('a Stop of a quick turn sent after one the owner stopped with Esc ends that quick turn with its own lines, never the Esc-stopped one, when the next line’s prompt hook comes right after that Stop and the quick turn’s lines land in the same read', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const ended = turnsEnded(tracker)
    tracker.track('tabEsc', cwd)
    const sid = '31520000-0010-4000-8222-222222222222'
    const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
    tracker.bindSession('tabEsc', file, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabEsc' && x.title === 'earlier question')
    const append = (...lines: unknown[]): void =>
      fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))

    tracker.receive('tabEsc', { type: 'prompt' })
    append(
      human('Refactor the parser', 30),
      said(text('Starting on the parser.'), 31),
      human('[Request interrupted by user]', 32)
    )
    await expect
      .poll(() => tracker.turnsOf(sid, 5)?.some((t) => t.said[0]?.text === 'Refactor the parser'))
      .toBe(true)

    tracker.receive('tabEsc', { type: 'prompt' })
    tracker.receive('tabEsc', { type: 'stop' })
    tracker.receive('tabEsc', { type: 'prompt' })
    append(human('say hi', 40), said(text('Hi.'), 41))

    await expect
      .poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
      .toBeGreaterThan(0)
    await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
    expect(ended).toEqual([{ said: ['say hi'], reply: 'Hi.' }])
  })

  // CC§2
  it('a line typed into a turn the owner stopped with Esc before any reply joins that turn, and its Stop ends that turn with its reply, not the next typed line’s turn, when that line’s prompt hook comes right after the Stop and the reply and that line land in the same read', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const ended = turnsEnded(tracker)
    tracker.track('tabEscNoReply', cwd)
    const sid = '31520000-0013-4000-8222-222222222222'
    const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
    tracker.bindSession('tabEscNoReply', file, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabEscNoReply' && x.title === 'earlier question')
    const append = (...lines: unknown[]): void =>
      fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))
    const holds = (line: string): boolean | undefined =>
      tracker.turnsOf(sid, 5)?.some((t) => t.said.some((l) => l.text === line))

    tracker.receive('tabEscNoReply', { type: 'prompt' })
    append(
      human('Run the migration', 30),
      said(bash, 31),
      human('[Request interrupted by user]', 32)
    )
    await expect.poll(() => holds('Run the migration')).toBe(true)

    tracker.receive('tabEscNoReply', { type: 'prompt' })
    append(human('skip it, just list the tables', 40))
    await expect.poll(() => holds('skip it, just list the tables')).toBe(true)

    tracker.receive('tabEscNoReply', { type: 'stop' })
    tracker.receive('tabEscNoReply', { type: 'prompt' })
    append(said(text('users, orders'), 41), human('thanks', 50))

    await expect
      .poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
      .toBeGreaterThan(0)
    await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
    expect(ended.map((e) => e.reply)).toEqual(['users, orders'])
    expect(ended[0].said).toContain('skip it, just list the tables')
    expect(ended[0].said).not.toContain('thanks')
  })

  it('once the tab’s session is swapped for a new transcript, as after /clear, a Stop ends no turn of the old transcript, and the new transcript’s turn ends at its own Stop', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const ended = turnsEnded(tracker)
    tracker.track('tabSwap', cwd)
    const oldSid = '31520000-0011-4000-8222-222222222222'
    const oldFile = writeJsonl(cwd, oldSid, [
      human('earlier question', 1),
      said(text('earlier'), 2)
    ])
    tracker.bindSession('tabSwap', oldFile, oldSid, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabSwap' && x.title === 'earlier question')
    tracker.receive('tabSwap', { type: 'prompt' })
    fs.appendFileSync(
      oldFile,
      [human('old task', 30), said(text('Old reply.'), 31)]
        .map((l) => JSON.stringify(l) + '\n')
        .join('')
    )
    await expect
      .poll(() => tracker.turnsOf(oldSid, 5)?.some((t) => t.said[0]?.text === 'old task'))
      .toBe(true)

    const newSid = '31520000-0012-4000-8222-222222222222'
    const newFile = writeJsonl(cwd, newSid, [])
    tracker.bindSession('tabSwap', newFile, newSid, cwd, '', 'clear')
    tracker.receive('tabSwap', { type: 'stop' })
    await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
    expect(ended).toEqual([])

    tracker.receive('tabSwap', { type: 'prompt' })
    fs.appendFileSync(
      newFile,
      [human('new task', 50), said(text('New reply.'), 51)]
        .map((l) => JSON.stringify(l) + '\n')
        .join('')
    )
    tracker.receive('tabSwap', { type: 'stop' })
    await expect
      .poll(() => ended, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
      .toEqual([{ said: ['new task'], reply: 'New reply.' }])
  })

  // CC§36
  it('a Stop that comes before a reply written as a thinking block and then a text block ends the turn once, with both', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const ended: string[] = []
    tracker.on('turn-ended', (e) => ended.push(e.turn.reply))
    tracker.track('tabThink', cwd)
    const sid = '35353535-3535-4353-8353-000000000036'
    const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
    tracker.bindSession('tabThink', file, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabThink' && x.title === 'earlier question')
    const append = (...lines: unknown[]): void =>
      fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))

    append(human('fix the login', 30), said(bash, 31), toolResult(32))
    tracker.receive('tabThink', { type: 'stop' })
    setTimeout(
      () =>
        append(said({ type: 'thinking', thinking: 'Summing up.', signature: 's' }, 33, UPDATES)),
      TURN_TEXT_WAIT_SHORTENED_MS / 4
    )
    setTimeout(() => append(said(text('Fixed.'), 34)), TURN_TEXT_WAIT_SHORTENED_MS / 2)
    await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 3))
    expect(ended).toEqual(['Summing up.\n\nFixed.'])
  })

  const askTool = { type: 'tool_use', id: 'toolu_ask', name: 'AskUserQuestion', input: {} }
  const promptsThatOpenNoLine: [string, unknown][] = [
    [
      'a slash command’s echo',
      { type: 'user', isSidechain: false, message: { role: 'user', content: '/ask Which size?' } }
    ],
    ['a task notification', A_TASK_NOTIFICATION]
  ]
  promptsThatOpenNoLine.forEach(([name, prompt], p) =>
    it(`${name} after a turn whose Stop came while it waited for its last words ends that turn, so the next turn’s reply is a turn of its own`, async () => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      const replies: string[] = []
      tracker.on('turn-ended', (e) => replies.push(e.turn.reply))
      tracker.track('tabGlue', cwd)
      const sid = `68200000-000${p}-4000-8222-222222222222`
      const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
      tracker.bindSession('tabGlue', file, sid, cwd)
      await waitFor(tracker, (x) => x.tabId === 'tabGlue' && x.title === 'earlier question')
      const append = (...lines: unknown[]): void =>
        fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))

      append(human('Set up the notes', 30), said(text('Creating NOTES.md.'), 31), said(bash, 32))
      tracker.receive('tabGlue', { type: 'stop' })
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS / 3))
      append(prompt, said(askTool, 33), toolResult(34), said(text('Picked: Large'), 35))
      tracker.receive('tabGlue', { type: 'stop' })
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 2))
      expect(replies).toEqual(['Creating NOTES.md.', 'Picked: Large'])
    })
  )

  const A_FEW_TENS_OF_MS = 40
  const ABOUT_A_SECOND_MS = 1000
  const LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS = TURN_TEXT_WAIT_SHORTENED_MS * 2
  const lastWordsLateBy: [string, number][] = [
    ['a few tens of milliseconds', A_FEW_TENS_OF_MS],
    ['about a second', ABOUT_A_SECOND_MS]
  ]
  const remoteLastWordsLateBy: [string, number][] = [
    ...lastWordsLateBy,
    [
      'several seconds, longer than a turn waits for its last words',
      LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS
    ]
  ]
  const THE_OWNER_TYPES_A_MOMENT_LATER_MS = 300
  const ITS_NEXT_TOOL_CALL_COMES_LATER_MS = 1200

  // CC§2 CC§8
  it('after a turn Claude Code opened for a finished background task ends at its Stop without a word, the next turn the owner types ends once, at its own Stop, with all its words', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const ended = turnsEnded(tracker)
    const tab = 'tabSilentTask'
    tracker.track(tab, cwd)
    const sid = '52410000-0020-4000-8222-222222222222'
    const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
    tracker.bindSession(tab, file, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === tab && x.title === 'earlier question')

    await taskTurnUpToItsStop(tracker, tab, file, 'toolu_silent')
    await new Promise((r) => setTimeout(r, THE_OWNER_TYPES_A_MOMENT_LATER_MS))
    tracker.receive(tab, { type: 'prompt' })
    appendLive(file, human('fix it', 0), said(text('Looking.'), 0))
    await new Promise((r) => setTimeout(r, ITS_NEXT_TOOL_CALL_COMES_LATER_MS))
    appendLive(file, ...toolCallAndItsResult('toolu_fix'), said(text('Done.'), 0))
    tracker.receive(tab, { type: 'stop' })

    await expect
      .poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
      .toBeGreaterThan(0)
    await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
    expect(ended).toEqual([{ said: ['fix it'], reply: 'Looking.\n\nDone.' }])
  })

  interface AClaudeTab {
    tracker: SessionTracker
    tab: string
    sid: string
    file: string
  }
  const ONLY_TOOLS = [human('Read the notes', 0), ...toolCallAndItsResult('toolu_read')]
  const theWaitingTurn = { said: ['Read the notes'], reply: '', endedAfterTheNextBegan: true }
  const theTypedTurn = { said: ['Tidy them'], reply: 'Tidied.', endedAfterTheNextBegan: false }

  async function onlyToolsUpToItsStop({ tracker, tab, file }: AClaudeTab): Promise<void> {
    tracker.receive(tab, { type: 'prompt' })
    appendLive(file, ...ONLY_TOOLS)
    await waitFor(tracker, (x) => x.tabId === tab && x.status === 'working')
    tracker.receive(tab, { type: 'stop' })
  }

  async function itsStopHookKeepsItGoingToASecondStop(on: AClaudeTab): Promise<void> {
    await onlyToolsUpToItsStop(on)
    await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS / 5))
    appendLive(on.file, ...toolCallAndItsResult('toolu_again'))
    on.tracker.receive(on.tab, { type: 'stop' })
  }

  async function theTypedLineIsRead({ tracker, sid, file }: AClaudeTab): Promise<void> {
    appendLive(file, human('Tidy them', 0))
    await expect
      .poll(() => tracker.turnsOf(sid, 5)?.some((t) => t.said.some((l) => l.text === 'Tidy them')))
      .toBe(true)
  }

  async function itsHookThenItsLine(on: AClaudeTab): Promise<void> {
    on.tracker.receive(on.tab, { type: 'prompt' })
    await theTypedLineIsRead(on)
  }

  async function itsHookThenACommandThatIsNoLine(on: AClaudeTab): Promise<void> {
    on.tracker.receive(on.tab, { type: 'prompt' })
    appendLive(on.file, { type: 'user', message: { role: 'user', content: '/hold' } })
  }

  const theOwnerPressesEsc = ({ file }: AClaudeTab): void =>
    appendLive(file, human('[Request interrupted by user]', 0))

  const itEndsAtItsOwnStop = ({ tracker, tab, file }: AClaudeTab): void => {
    appendLive(file, said(text('Tidied.'), 0))
    tracker.receive(tab, { type: 'stop' })
  }

  async function reportedWhenALineIsTypedWhileOnlyToolsWait(
    on: AClaudeTab,
    typedTurn: (on: AClaudeTab) => Promise<void>,
    upToItsStop = onlyToolsUpToItsStop
  ): Promise<unknown[]> {
    const reported: unknown[] = []
    on.tracker.on('turn-ended', (e) =>
      reported.push({
        said: e.turn.said.map((l) => l.text),
        reply: e.turn.reply,
        endedAfterTheNextBegan: !!e.endedAfterTheNextBegan
      })
    )
    await upToItsStop(on)
    await new Promise((r) => setTimeout(r, THE_OWNER_TYPES_A_MOMENT_LATER_MS))
    await typedTurn(on)
    await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 2))
    return reported
  }

  // CC§2
  it.each([
    {
      ends: 'stopped with Esc, is not reported',
      sid: '32800000-0001-4000-8222-222222222222',
      upToItsStop: onlyToolsUpToItsStop,
      typed: itsHookThenItsLine,
      end: theOwnerPressesEsc,
      expected: [theWaitingTurn]
    },
    {
      ends: 'ended at its own Stop, is reported once, with its own words and reply',
      sid: '32800000-0002-4000-8222-222222222222',
      upToItsStop: onlyToolsUpToItsStop,
      typed: itsHookThenItsLine,
      end: itEndsAtItsOwnStop,
      expected: [theWaitingTurn, theTypedTurn]
    },
    {
      ends: 'typed after a second Stop that came with no prompt before it, is reported once, with its own words and reply',
      sid: '32800000-0007-4000-8222-222222222222',
      upToItsStop: itsStopHookKeepsItGoingToASecondStop,
      typed: itsHookThenItsLine,
      end: itEndsAtItsOwnStop,
      expected: [theWaitingTurn, theTypedTurn]
    },
    {
      ends: 'a slash command whose record is no line of the owner’s, stopped with Esc, is not reported',
      sid: '32800000-0008-4000-8222-222222222222',
      upToItsStop: onlyToolsUpToItsStop,
      typed: itsHookThenACommandThatIsNoLine,
      end: theOwnerPressesEsc,
      expected: [theWaitingTurn]
    }
  ])(
    'a turn that ran only tools and waits for its last words is reported alone, as ended after the next began, once the owner types a line, and the turn of that line, $ends',
    async ({ sid, upToItsStop, typed, end, expected }) => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      const tab = 'tabOnlyTools'
      tracker.track(tab, cwd)
      const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
      tracker.bindSession(tab, file, sid, cwd)
      await waitFor(tracker, (x) => x.tabId === tab && x.title === 'earlier question')

      const reported = await reportedWhenALineIsTypedWhileOnlyToolsWait(
        { tracker, tab, sid, file },
        async (on) => {
          await typed(on)
          end(on)
        },
        upToItsStop
      )
      expect(reported).toEqual(expected)
    }
  )

  describe('a remote tab, whose Stop can come one mirror pull before its turn’s lines', () => {
    const RCWD = '/home/koh/app'
    const ended: {
      turn: { said: { text: string }[]; reply: string; cutShort?: string; error?: string }
      endedAfterTheNextBegan?: boolean
    }[] = []
    let file = ''

    async function remoteTurnTab(sid: string): Promise<SessionTracker> {
      ended.length = 0
      const mirror = path.join(home, 'remote', sid, 'projects')
      file = path.join(mirror, encodeCwd(RCWD), sid + '.jsonl')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(
        file,
        [human('earlier question', 1), said(text('earlier answer'), 2)]
          .map((l) => JSON.stringify(l))
          .join('\n') + '\n'
      )
      const tracker = newTracker()
      tracker.on('turn-ended', (e) => ended.push(e))
      tracker.track('tabRT', RCWD, { host: 'devbox', projectsRoot: mirror, tmuxName: `k-${sid}` })
      tracker.bindSession('tabRT', file, sid, RCWD)
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.title === 'earlier question')
      return tracker
    }

    const appendAsWritten = (...lines: unknown[]): void =>
      fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))
    const append = (...lines: unknown[]): void =>
      appendAsWritten(
        ...lines.map((l) => ({ ...(l as object), timestamp: new Date().toISOString() }))
      )
    const replies = (): string[] => ended.map((e) => e.turn.reply)

    async function stopBeforeAnyLine(tracker: SessionTracker): Promise<void> {
      tracker.receive('tabRT', { type: 'prompt' })
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
      tracker.receive('tabRT', { type: 'stop' })
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status !== 'working')
    }

    it('a Stop that finds no turn ends the turn whose lines come after it; the next turn ends on its own, and a repeated Stop, which had no prompt of its own, does not end the turn after it', async () => {
      const tracker = await remoteTurnTab('88888888-8888-4888-8888-888888888888')
      await stopBeforeAnyLine(tracker)
      append(human('pick a colour', 30), said(text('Picked: Green'), 31))
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green'])

      append(human('pick a size', 40), said(text('Picked: Small'), 41))
      tracker.receive('tabRT', { type: 'stop' })
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green', 'Picked: Small'])
      expect(ended.map((e) => e.turn.said.map((l) => l.text))).toEqual([
        ['pick a colour'],
        ['pick a size']
      ])

      tracker.setStatus('tabRT', 'working')
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
      tracker.receive('tabRT', { type: 'stop' })
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status !== 'working')
      append(human('pick a shape', 50))
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(replies()).toEqual(['Picked: Green', 'Picked: Small'])

      append(said(text('Picked: Circle'), 51))
      tracker.receive('tabRT', { type: 'stop' })
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green', 'Picked: Small', 'Picked: Circle'])
    })

    it('a Stop that finds no turn ends the turn whose lines come after it at a prompt that opens no line, when the next turn’s lines come in the same pull', async () => {
      const tracker = await remoteTurnTab('88888888-8888-4888-8888-888888888889')
      await stopBeforeAnyLine(tracker)
      append(
        human('pick a colour', 30),
        said(text('Picked: Green'), 31),
        promptsThatOpenNoLine[0][1],
        said(askTool, 32),
        toolResult(33),
        said(text('Picked: Large'), 34)
      )
      tracker.receive('tabRT', { type: 'stop' })
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green', 'Picked: Large'])
    })

    it('a /compact typed while a turn waits on its tool does not end that turn at its echo, though the turn’s Stop came before its lines', async () => {
      const tracker = await remoteTurnTab('88888888-8888-4888-8888-88888888888a')
      await stopBeforeAnyLine(tracker)
      append(
        human('check the build', 30),
        said(bash, 31),
        { type: 'user', isSidechain: false, message: { role: 'user', content: '/compact' } },
        toolResult(32),
        said(text('All done.'), 33)
      )
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['All done.'])
      expect(ended.map((e) => e.turn.said.map((l) => l.text))).toEqual([['check the build']])
    })

    it('a /compact echo that reaches the mirror after the Stop of a turn waiting for its last words does not end that turn before them', async () => {
      const tracker = await remoteTurnTab('88888888-8888-4888-8888-88888888888b')
      tracker.receive('tabRT', { type: 'prompt' })
      append(human('check the build', 30), said(bash, 31))
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS / 3))
      tracker.receive('tabRT', { type: 'stop' })
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS / 6))
      append(
        { type: 'user', isSidechain: false, message: { role: 'user', content: '/compact' } },
        toolResult(32),
        said(text('All done.'), 33)
      )
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['All done.'])
    })

    it('a turn whose Stop came before its lines stays done once its prompt and reply reach the mirror, instead of reading as working again with no Stop to come', async () => {
      const tracker = await remoteTurnTab('12121212-1212-4121-8121-121212121212')
      await stopBeforeAnyLine(tracker)
      append(human('hello', 30), said(text('Hi.'), 31))
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Hi.'])
      expect(tracker.list().find((x) => x.tabId === 'tabRT')?.status).not.toBe('working')
    })

    it('lines written before the bind that reach the mirror after an early Stop are history: the Stop ends the live turn after them, not one of theirs', async () => {
      const tracker = await remoteTurnTab('66666666-6666-4666-8666-666666666666')
      await stopBeforeAnyLine(tracker)
      appendAsWritten(
        human('older question', 3),
        said(text('older answer'), 4),
        human('another older question', 5),
        said(text('another older answer'), 6)
      )
      append(human('pick a colour', 30), said(text('Picked: Green'), 31))
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green'])
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(replies()).toEqual(['Picked: Green'])
    })

    it('when the early-stopped turn and the next turn’s prompt arrive together, the early Stop ends the first turn, not the new one, and the first says it ended after the next began', async () => {
      const tracker = await remoteTurnTab('99999999-9999-4999-8999-999999999999')
      await stopBeforeAnyLine(tracker)
      append(human('pick a colour', 30), said(text('Picked: Green'), 31), human('pick a size', 40))
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green'])

      append(said(text('Picked: Small'), 41))
      tracker.receive('tabRT', { type: 'stop' })
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green', 'Picked: Small'])
      expect(ended[1].turn.said.map((l) => l.text)).toEqual(['pick a size'])
      expect(ended.map((e) => !!e.endedAfterTheNextBegan)).toEqual([true, false])
    })

    it('two turns whose Stops both come before any of their lines each end on their own, in order', async () => {
      const tracker = await remoteTurnTab('77777777-7777-4777-8777-777777777777')
      await stopBeforeAnyLine(tracker)
      await stopBeforeAnyLine(tracker)
      append(
        human('pick a colour', 30),
        said(text('Picked: Green'), 31),
        human('pick a size', 40),
        said(text('Picked: Small'), 41)
      )
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green', 'Picked: Small'])
    })

    // CC§2 CC§8
    remoteLastWordsLateBy.forEach(([late, lateMs], n) =>
      it(`a turn Claude Code opens for a finished background task, whose only words land ${late} after its Stop, ends once with them as its reply, and the next such turn ends with its own`, async () => {
        const tracker = await remoteTurnTab(`52410000-001${n}-4000-8222-222222222222`)
        await taskTurnsWhoseOnlyWordsLandAfterTheirStop(tracker, 'tabRT', file, lateMs)
      })
    )

    const ITS_LINES_REACH_THE_MIRROR_A_PULL_LATER_MS = 300
    const THE_TYPED_TURN_GOES_ON_AFTER_THE_WAIT_FOR_LAST_WORDS_MS =
      TURN_TEXT_WAIT_SHORTENED_MS * 1.5
    const ITS_STOP_COMES_A_MOMENT_AFTER_ITS_LAST_LINES_MS = 300
    const endedTurns = (): { said: string[]; reply: string; endedAfterTheNextBegan: boolean }[] =>
      ended.map((e) => ({
        said: e.turn.said.map((l) => l.text),
        reply: e.turn.reply,
        endedAfterTheNextBegan: !!e.endedAfterTheNextBegan
      }))

    async function silentTaskTurnWithItsStopBeforeItsLines(
      tracker: SessionTracker,
      id: string
    ): Promise<void> {
      await stopBeforeAnyLine(tracker)
      await new Promise((r) => setTimeout(r, ITS_LINES_REACH_THE_MIRROR_A_PULL_LATER_MS))
      append(A_TASK_NOTIFICATION, ...toolCallAndItsResult(id))
    }

    async function aTurnThatGoesOnPastTheWaitForLastWords(
      tracker: SessionTracker,
      typed: string,
      first: string,
      then: string,
      id: string
    ): Promise<void> {
      tracker.receive('tabRT', { type: 'prompt' })
      append(human(typed, 0), said(text(first), 0))
      await new Promise((r) =>
        setTimeout(r, THE_TYPED_TURN_GOES_ON_AFTER_THE_WAIT_FOR_LAST_WORDS_MS)
      )
      append(...toolCallAndItsResult(id), said(text(then), 0))
      await new Promise((r) => setTimeout(r, ITS_STOP_COMES_A_MOMENT_AFTER_ITS_LAST_LINES_MS))
      tracker.receive('tabRT', { type: 'stop' })
    }

    const silentTaskTurnStopOrders: [string, string, (t: SessionTracker) => Promise<void>][] = [
      [
        'its Stop comes after its lines',
        '52410000-0030-4000-8222-222222222222',
        (t) => taskTurnUpToItsStop(t, 'tabRT', file, 'toolu_silent')
      ],
      [
        'its Stop comes a mirror pull before its lines',
        '52410000-0031-4000-8222-222222222222',
        (t) => silentTaskTurnWithItsStopBeforeItsLines(t, 'toolu_silent')
      ]
    ]

    // CC§2 CC§8
    for (const [order, sid, silentTaskTurn] of silentTaskTurnStopOrders)
      it(`after a turn Claude Code opened for a finished background task ends without a word, and ${order}, the next turn the owner types ends once, at its own Stop, with all its words`, async () => {
        const tracker = await remoteTurnTab(sid)
        await silentTaskTurn(tracker)
        await new Promise((r) => setTimeout(r, THE_OWNER_TYPES_A_MOMENT_LATER_MS))
        await aTurnThatGoesOnPastTheWaitForLastWords(
          tracker,
          'fix it',
          'Looking.',
          'Done.',
          'toolu_fix'
        )

        await expect
          .poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
          .toBeGreaterThan(0)
        await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
        expect(endedTurns()).toEqual([
          { said: ['fix it'], reply: 'Looking.\n\nDone.', endedAfterTheNextBegan: false }
        ])
      })

    const THE_ROW_READS_WORKING_ONCE_THE_LINES_LAND_WITHIN_MS = TURN_TEXT_WAIT_SHORTENED_MS * 2

    // CC§2
    it('after a turn Claude Code opened for a finished background task ends without a word, the next turn’s lines read as working again even when that turn’s prompt hook never came', async () => {
      const tracker = await remoteTurnTab('52410000-0032-4000-8222-222222222222')
      await taskTurnUpToItsStop(tracker, 'tabRT', file, 'toolu_silent')
      await new Promise((r) => setTimeout(r, THE_OWNER_TYPES_A_MOMENT_LATER_MS))
      append(human('fix it', 0), said(text('Looking.'), 0))
      await waitFor(
        tracker,
        (x) => x.tabId === 'tabRT' && x.status === 'working',
        THE_ROW_READS_WORKING_ONCE_THE_LINES_LAND_WITHIN_MS
      )
    })

    it('a Stop handled right next to a swap to a new transcript, as when the Stop and /clear land in the same mirror pull, ends nothing in the new transcript: its first turn ends once, at its own Stop, with all its words', async () => {
      const tracker = await remoteTurnTab('31520000-0021-4000-8222-222222222222')
      tracker.receive('tabRT', { type: 'prompt' })
      append(human('old task', 0), said(text('Old reply.'), 0))
      await expect
        .poll(() =>
          tracker
            .turnsOf('31520000-0021-4000-8222-222222222222', 5)
            ?.some((t) => t.said[0]?.text === 'old task')
        )
        .toBe(true)

      const newSid = '31520000-0022-4000-8222-222222222222'
      const newFile = path.join(path.dirname(file), newSid + '.jsonl')
      fs.writeFileSync(newFile, '')
      tracker.receive('tabRT', { type: 'stop' })
      tracker.bindSession('tabRT', newFile, newSid, RCWD, '', 'clear')
      file = newFile
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      const endedBeforeTheNewTurn = ended.length

      await aTurnThatGoesOnPastTheWaitForLastWords(
        tracker,
        'new one',
        'First.',
        'Second.',
        'toolu_new'
      )
      await expect
        .poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toBeGreaterThan(endedBeforeTheNewTurn)
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(endedTurns().slice(endedBeforeTheNewTurn)).toEqual([
        { said: ['new one'], reply: 'First.\n\nSecond.', endedAfterTheNextBegan: false }
      ])
    })

    // CC§2 CC§8
    it('after two finished background tasks back to back, the first answered without a word and the second with words, the second ends with its words and the next turn the owner types ends once, at its own Stop, with all its words', async () => {
      const tracker = await remoteTurnTab('52410000-0033-4000-8222-222222222222')
      await taskTurnUpToItsStop(tracker, 'tabRT', file, 'toolu_silent')
      tracker.receive('tabRT', { type: 'prompt' })
      append(A_TASK_NOTIFICATION, ...toolCallAndItsResult('toolu_spoken'), said(text('Done'), 0))
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
      tracker.receive('tabRT', { type: 'stop' })
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status !== 'working')
      await new Promise((r) => setTimeout(r, THE_OWNER_TYPES_A_MOMENT_LATER_MS))
      await aTurnThatGoesOnPastTheWaitForLastWords(
        tracker,
        'fix it',
        'Looking.',
        'Fixed.',
        'toolu_fix'
      )

      await expect
        .poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toBeGreaterThan(1)
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(endedTurns().map(({ said, reply }) => ({ said, reply }))).toEqual([
        { said: [], reply: 'Done' },
        { said: ['fix it'], reply: 'Looking.\n\nFixed.' }
      ])
      expect(endedTurns()[1].endedAfterTheNextBegan).toBe(false)
    })

    // CC§2
    it.each([
      {
        order: 'the waiting turn’s Stop comes a mirror pull before its lines',
        sid: '32800000-0003-4000-8222-222222222222',
        upToItsStop: async ({ tracker, file }: AClaudeTab) => {
          await stopBeforeAnyLine(tracker)
          await new Promise((r) => setTimeout(r, ITS_LINES_REACH_THE_MIRROR_A_PULL_LATER_MS))
          appendLive(file, ...ONLY_TOOLS)
        },
        typedTurn: async (on: AClaudeTab) => {
          await itsHookThenItsLine(on)
          theOwnerPressesEsc(on)
        },
        expected: [theWaitingTurn]
      },
      {
        order: 'the typed line is read before its prompt hook, and the owner stops it with Esc',
        sid: '32800000-0004-4000-8222-222222222222',
        upToItsStop: onlyToolsUpToItsStop,
        typedTurn: async (on: AClaudeTab) => {
          await theTypedLineIsRead(on)
          on.tracker.receive(on.tab, { type: 'prompt' })
          theOwnerPressesEsc(on)
        },
        expected: [theWaitingTurn]
      },
      {
        order: 'the typed line, its reply and its Stop come in one mirror pull',
        sid: '32800000-0005-4000-8222-222222222222',
        upToItsStop: onlyToolsUpToItsStop,
        typedTurn: async (on: AClaudeTab) => {
          on.tracker.receive(on.tab, { type: 'prompt' })
          appendLive(on.file, human('Tidy them', 0))
          itEndsAtItsOwnStop(on)
        },
        expected: [theWaitingTurn, theTypedTurn]
      }
    ])(
      'a turn that ran only tools and waits for its last words is reported alone, and the line typed then is a turn of its own, when $order',
      async ({ sid, upToItsStop, typedTurn, expected }) => {
        const tracker = await remoteTurnTab(sid)
        const reported = await reportedWhenALineIsTypedWhileOnlyToolsWait(
          { tracker, tab: 'tabRT', sid, file },
          typedTurn,
          upToItsStop
        )
        expect(reported).toEqual(expected)
      }
    )

    // CC§2
    it('a line typed while a turn that ran only tools waits for its last words, whose prompt hook and Stop both come a mirror pull before its lines, is reported once with its reply, and the next turn the owner types ends once, at its own Stop, with all its words', async () => {
      const sid = '32800000-0006-4000-8222-222222222222'
      const tracker = await remoteTurnTab(sid)
      await onlyToolsUpToItsStop({ tracker, tab: 'tabRT', sid, file })
      await new Promise((r) => setTimeout(r, THE_OWNER_TYPES_A_MOMENT_LATER_MS))
      tracker.receive('tabRT', { type: 'prompt' })
      tracker.receive('tabRT', { type: 'stop' })
      await new Promise((r) => setTimeout(r, ITS_LINES_REACH_THE_MIRROR_A_PULL_LATER_MS))
      append(human('Tidy them', 0), said(text('Tidied.'), 0))
      const theTypedLinesTurn = () => endedTurns().find((t) => t.said.includes('Tidy them'))
      await expect
        .poll(() => theTypedLinesTurn()?.reply, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toBe('Tidied.')

      await aTurnThatGoesOnPastTheWaitForLastWords(
        tracker,
        'fix it',
        'Looking.',
        'Done.',
        'toolu_fix'
      )
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(endedTurns().flatMap((t) => t.said)).toEqual(['Read the notes', 'Tidy them', 'fix it'])
      expect(endedTurns().at(-1)).toEqual({
        said: ['fix it'],
        reply: 'Looking.\n\nDone.',
        endedAfterTheNextBegan: false
      })
    })

    const ERROR = 'API Error: 500 overloaded'
    const failedWith = { cutShort: 'failed', error: ERROR }
    const spokeThenRanATool = {
      said: ['Read the notes'],
      reply: 'Reading them.',
      endedAfterTheNextBegan: true
    }
    const tidied = { said: ['Tidy them'], reply: 'Tidied.', endedAfterTheNextBegan: false }
    const writtenAt = (s: number, ...lines: unknown[]): unknown[] =>
      lines.map((l) => ({ ...(l as object), timestamp: at(s) }))
    const theNextTurn = [human('Tidy them', 7), said(text('Tidied.'), 8)]
    const A_QUEUED_LINE_BEGINS_AFTER_THE_STOP_MS = 12
    const rightAfterTheStopAt = (s: number): string =>
      new Date(Date.parse(at(s)) + A_QUEUED_LINE_BEGINS_AFTER_THE_STOP_MS).toISOString()
    const A_COMPACT_ECHO = {
      type: 'user',
      isSidechain: false,
      message: { role: 'user', content: '/compact' }
    }
    const A_SCHEDULED_WAKE_UP = {
      type: 'user',
      isMeta: true,
      isSidechain: false,
      message: { role: 'user', content: 'check the build again' }
    }

    interface FirstTurnAndTheNext {
      order: string
      sid: string
      firstStops?: { s: number; failed?: string }[]
      theNextComesAfterMs?: number
      nextStops?: { s: number; failed?: string }[]
      theLastIsQueuedAt?: string
      linesComeAfterMs?: number
      lines: unknown[]
      expected: unknown[]
    }

    // CC§2 CC§8
    it.each<FirstTurnAndTheNext>([
      {
        order: 'its lines come a mirror pull later',
        sid: '39950000-0001-4000-8222-222222222222',
        lines: theNextTurn,
        expected: [spokeThenRanATool, tidied]
      },
      {
        order: 'the first’s last words come later still',
        sid: '39950000-0003-4000-8222-222222222222',
        theNextComesAfterMs: TURN_TEXT_WAIT_SHORTENED_MS * 0.8,
        linesComeAfterMs: TURN_TEXT_WAIT_SHORTENED_MS * 0.4,
        lines: [said(text('Read.'), 4), ...theNextTurn],
        expected: [{ ...spokeThenRanATool, reply: 'Reading them.\n\nRead.' }, tidied]
      },
      {
        order: 'a /compact typed in the first echoes',
        sid: '39950000-0010-4000-8222-222222222222',
        lines: [...writtenAt(3, A_COMPACT_ECHO), said(text('Read.'), 4), ...theNextTurn],
        expected: [{ ...spokeThenRanATool, reply: 'Reading them.\n\nRead.' }, tidied]
      },
      {
        order: 'a /compact between the first’s two Stops',
        sid: '39950000-0012-4000-8222-222222222222',
        firstStops: [{ s: 5 }, { s: 8 }],
        nextStops: [{ s: 12 }],
        lines: [
          ...writtenAt(6, A_COMPACT_ECHO),
          said(text('Read.'), 7),
          human('Tidy them', 10),
          said(text('Tidied.'), 11)
        ],
        expected: [{ ...spokeThenRanATool, reply: 'Reading them.\n\nRead.' }, tidied]
      },
      {
        order: 'the first’s last words come too late',
        sid: '39950000-0013-4000-8222-222222222222',
        linesComeAfterMs: LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS,
        lines: [said(text('Read.'), 4), ...theNextTurn],
        expected: [spokeThenRanATool, tidied]
      },
      {
        order: 'it failed and its lines come even later',
        sid: '39950000-0004-4000-8222-222222222222',
        linesComeAfterMs: LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS,
        nextStops: [{ s: 9, failed: ERROR }],
        lines: [human('Tidy them', 7), said(text('Tidying.'), 8)],
        expected: [spokeThenRanATool, { ...tidied, reply: 'Tidying.', ...failedWith }]
      },
      {
        order: 'the first failed',
        sid: '39950000-0005-4000-8222-222222222222',
        firstStops: [{ s: 5, failed: ERROR }],
        lines: theNextTurn,
        expected: [{ ...spokeThenRanATool, ...failedWith }, tidied]
      },
      {
        order: 'a finished background task opened it',
        sid: '39950000-0006-4000-8222-222222222222',
        lines: [...writtenAt(7, A_TASK_NOTIFICATION), said(text('The build passed.'), 8)],
        expected: [
          spokeThenRanATool,
          { said: [], reply: 'The build passed.', endedAfterTheNextBegan: false }
        ]
      },
      {
        order: 'there are two such next turns',
        sid: '39950000-0007-4000-8222-222222222222',
        nextStops: [{ s: 9 }, { s: 12, failed: ERROR }],
        lines: [...theNextTurn, human('Sort them', 10), said(text('Sorting.'), 11)],
        expected: [
          spokeThenRanATool,
          { ...tidied, endedAfterTheNextBegan: true },
          { said: ['Sort them'], reply: 'Sorting.', endedAfterTheNextBegan: false, ...failedWith }
        ]
      },
      {
        order: 'a slash command opened it',
        sid: '39950000-0009-4000-8222-222222222222',
        lines: [...writtenAt(7, A_BUILT_IN_COMMAND), said(text('Tidied.'), 8)],
        expected: [spokeThenRanATool, { ...tidied, said: [] }]
      },
      {
        order: 'a wake-up that joins the first ran it',
        sid: '39950000-0011-4000-8222-222222222222',
        lines: [...writtenAt(7, A_SCHEDULED_WAKE_UP), said(text('It passed.'), 8)],
        expected: [
          {
            ...spokeThenRanATool,
            reply: 'Reading them.\n\nIt passed.',
            endedAfterTheNextBegan: false
          }
        ]
      },
      {
        order: 'such a wake-up ran as the last was typed',
        sid: '39950000-0014-4000-8222-222222222222',
        theLastIsQueuedAt: rightAfterTheStopAt(9),
        lines: [...writtenAt(7, A_SCHEDULED_WAKE_UP), said(text('It passed.'), 8)],
        expected: [{ ...spokeThenRanATool, reply: 'Reading them.\n\nIt passed.' }]
      }
    ])(
      'a turn that spoke and then ended on a tool call, and the next one, whose prompt hook and Stop both come while the first waits for its last words, are each reported once with their own words and end, and the turn after them ends at its own Stop: $order',
      async ({
        sid,
        firstStops = [{ s: 5 }],
        theNextComesAfterMs = THE_OWNER_TYPES_A_MOMENT_LATER_MS,
        nextStops = [{ s: 9 }],
        theLastIsQueuedAt,
        linesComeAfterMs = ITS_LINES_REACH_THE_MIRROR_A_PULL_LATER_MS,
        lines,
        expected
      }) => {
        const tracker = await remoteTurnTab(sid)
        const itsClockStarts = Math.ceil(Date.now() / 1000) * 1000
        const onItsClock = (time: string): number =>
          itsClockStarts + Date.parse(time) - Date.parse(at(0))
        const reachTheMirror = (...written: unknown[]): void =>
          appendAsWritten(
            ...written.map((l) => ({
              ...(l as object),
              timestamp: new Date(onItsClock((l as { timestamp: string }).timestamp)).toISOString()
            }))
          )
        const stops = ({ s, failed }: { s: number; failed?: string }): void => {
          tracker.noteWhenItStopped('tabRT', onItsClock(at(s)) / 1000)
          tracker.receive('tabRT', { type: 'stop', failed })
        }

        tracker.receive('tabRT', { type: 'prompt' })
        reachTheMirror(
          human('Read the notes', 1),
          said(text('Reading them.'), 2),
          ...writtenAt(3, ...toolCallAndItsResult('toolu_read'))
        )
        await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
        firstStops.forEach(stops)
        await new Promise((r) => setTimeout(r, theNextComesAfterMs))
        for (const stop of nextStops) {
          tracker.receive('tabRT', { type: 'prompt' })
          stops(stop)
        }
        const theLastBegins = [
          { ...(human('fix it', 20) as object), timestamp: theLastIsQueuedAt ?? at(20) },
          said(text('Looking.'), 21)
        ]
        if (theLastIsQueuedAt) tracker.receive('tabRT', { type: 'prompt' })
        await new Promise((r) => setTimeout(r, linesComeAfterMs))
        reachTheMirror(...lines, ...(theLastIsQueuedAt ? theLastBegins : []))

        const reported = (): unknown[] =>
          endedTurns().map((t, i) => {
            const { cutShort, error } = ended[i].turn
            return { ...t, ...(cutShort && { cutShort, error }) }
          })
        await expect.poll(reported, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 }).toEqual(expected)

        if (!theLastIsQueuedAt) {
          tracker.receive('tabRT', { type: 'prompt' })
          reachTheMirror(...theLastBegins)
        }
        await new Promise((r) =>
          setTimeout(r, THE_TYPED_TURN_GOES_ON_AFTER_THE_WAIT_FOR_LAST_WORDS_MS)
        )
        reachTheMirror(
          ...writtenAt(28, ...toolCallAndItsResult('toolu_fix')),
          said(text('Done.'), 29)
        )
        await new Promise((r) => setTimeout(r, ITS_STOP_COMES_A_MOMENT_AFTER_ITS_LAST_LINES_MS))
        stops({ s: 30 })
        await expect
          .poll(reported, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
          .toEqual([
            ...expected,
            { said: ['fix it'], reply: 'Looking.\n\nDone.', endedAfterTheNextBegan: false }
          ])
      }
    )

    // CC§14
    it('a question asked at once by a turn a slash command opened stands in one turn with its answer and the reply, not in the turn before, which ended on a tool call and is still waiting for its last words, even when the owner answers after that wait is over', async () => {
      const sid = '3e3e3e3e-3e3e-43e3-83e3-3e3e3e3e3e3e'
      const tracker = await remoteTurnTab(sid)
      tracker.receive('tabRT', { type: 'prompt' })
      append(human('check the build', 0), said(bash, 0))
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
      tracker.receive('tabRT', { type: 'stop' })
      await new Promise((r) => setTimeout(r, THE_OWNER_TYPES_A_MOMENT_LATER_MS))

      const [asksIt, isAnswered] = asksAndIsAnswered
      tracker.receive('tabRT', { type: 'prompt' })
      append(A_BUILT_IN_COMMAND, asksIt)
      await new Promise((r) => setTimeout(r, LONGER_THAN_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS))
      append(isAnswered, said(text('Red it is.'), 0))

      await expect
        .poll(() => linesOf(tracker.turnsInOrderOf(sid, 1) ?? []), {
          timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4
        })
        .toEqual([[askedAndPicked, ['assistant', 'Red it is.']]])
    })

    const A_FAILED_STOP_ENDS_ITS_TURN_WITHIN_MS = TURN_TEXT_WAIT_SHORTENED_MS * 3

    // CC§2 CC§8
    it('a turn Claude Code opens for a finished background task that fails after a tool call and before any word ends at once, failed with its error, without waiting for the next turn, and only once', async () => {
      const tracker = await remoteTurnTab('52410000-0034-4000-8222-222222222222')
      tracker.receive('tabRT', { type: 'prompt' })
      append(A_TASK_NOTIFICATION, ...toolCallAndItsResult('toolu_failing'))
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
      tracker.receive('tabRT', { type: 'stop', failed: 'API Error: 500 overloaded' })

      await expect
        .poll(() => ended.length, { timeout: A_FAILED_STOP_ENDS_ITS_TURN_WITHIN_MS })
        .toBeGreaterThan(0)
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(
        ended.map((e) => ({
          said: e.turn.said.map((l) => l.text),
          cutShort: e.turn.cutShort,
          error: e.turn.error
        }))
      ).toEqual([{ said: [], cutShort: 'failed', error: 'API Error: 500 overloaded' }])
    })

    const THE_TURN_RUNS_A_WHILE_BEFORE_ITS_STOP_MS = 300

    it('a Stop that comes as the mirrored transcript of the same session is rewritten shorter, so it is read again from the start, still ends its turn, whose prompt and reply the rewritten file holds, with its reply', async () => {
      const tracker = await remoteTurnTab('66660000-0001-4000-8222-222222222222')
      tracker.receive('tabRT', { type: 'prompt' })
      append(human('pick a colour', 0), said(text('Picked: Green'), 0))
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
      await new Promise((r) => setTimeout(r, THE_TURN_RUNS_A_WHILE_BEFORE_ITS_STOP_MS))

      const bytesRead = fs.statSync(file).size
      const now = new Date().toISOString()
      const rewritten =
        [human('pick a colour', 0), said(text('Picked: Green'), 0)]
          .map((l) => JSON.stringify({ ...(l as object), timestamp: now }))
          .join('\n') + '\n'
      expect(Buffer.byteLength(rewritten)).toBeLessThan(bytesRead)
      fs.writeFileSync(file, rewritten)
      tracker.receive('tabRT', { type: 'stop' })

      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green'])
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(replies()).toEqual(['Picked: Green'])
    })

    function bindAsItsPromptedTurnReachesTheMirror(sid: string): SessionTracker {
      ended.length = 0
      const mirror = path.join(home, 'remote', sid, 'projects')
      file = path.join(mirror, encodeCwd(RCWD), sid + '.jsonl')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const justBeforeTheBind = new Date(Date.now() - 500).toISOString()
      fs.writeFileSync(
        file,
        [human('first task', 1), said(text('first answer'), 2)]
          .map((l) => JSON.stringify({ ...(l as object), timestamp: justBeforeTheBind }))
          .join('\n') + '\n'
      )
      const tracker = newTracker()
      tracker.on('turn-ended', (e) => ended.push(e))
      tracker.track('tabRT', RCWD, { host: 'devbox', projectsRoot: mirror, tmuxName: `k-${sid}` })
      tracker.bindSession('tabRT', file, sid, RCWD)
      tracker.receive('tabRT', { type: 'prompt' })
      return tracker
    }

    for (const [sid, stopAfterTheCatchUp] of [
      ['55555555-5555-4555-8555-555555555555', false],
      ['44444444-4444-4444-8444-444444444444', true]
    ] as const)
      it(`the Stop of a turn that was already on the mirror when the tab bound belongs to that turn${stopAfterTheCatchUp ? ', even when it comes after the catch-up' : ''}, so the next turn waits for a Stop of its own`, async () => {
        const tracker = bindAsItsPromptedTurnReachesTheMirror(sid)
        if (stopAfterTheCatchUp)
          await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.title === 'first task')
        await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
        tracker.receive('tabRT', { type: 'stop' })
        await waitFor(
          tracker,
          (x) => x.tabId === 'tabRT' && x.title === 'first task' && x.status !== 'working'
        )

        append(human('shall I merge it?', 30), said(text('Answer to: shall I merge it?'), 31))
        await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
        expect(replies()).toEqual([])

        tracker.receive('tabRT', { type: 'prompt' })
        tracker.receive('tabRT', { type: 'stop' })
        await expect
          .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
          .toEqual(['Answer to: shall I merge it?'])
      })

    it('a turn caught up as history that the owner stops with Esc, which sends no Stop, leaves the next turn’s early Stop to that next turn', async () => {
      const tracker = bindAsItsPromptedTurnReachesTheMirror('33333333-3333-4333-8333-333333333333')
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.title === 'first task')
      await stopBeforeAnyLine(tracker)
      append(human('pick a colour', 30), said(text('Picked: Green'), 31))
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green'])
    })
  })

  describe('a remote tab Koloft takes back after a restart, whose claude ran on there while Koloft was closed', () => {
    const RCWD = '/home/koh/app'
    const TAB = 'tabTakenBack'
    const OLDER = [human('an older question', 1), said(text('an older answer'), 2)]
    const OPEN_AT_THE_QUIT = [
      human('the question open at the quit', 3),
      said(text('the answer to it'), 4)
    ]
    const RUN_WHILE_CLOSED = [human('a later question', 5), said(text('a later answer'), 6)]
    const AFTER_ITS_LINES_ARE_WRITTEN_S = 30
    const ended: { said: string[]; reply: string; cutShort?: string; error?: string }[] = []

    const statusLine = (sid: string, event: string, more: object = {}): object => ({
      tabId: 'pty-of-the-last-run',
      event,
      sessionId: sid,
      message: '',
      tmux: `k-${sid}`,
      ...(event === 'start' && { source: 'startup' }),
      ...more
    })

    async function takenBack(
      sid: string,
      transcript: unknown[],
      beforeTheQuit: object[],
      whileClosed: object[],
      firstPull: {
        records: unknown[]
        readBeforeTheHookLogAsWords?: string
        settledBeforeTheHookLog?: boolean
      } = { records: [] }
    ): Promise<{
      tracker: SessionTracker
      itsClaudeGoesOn(statusLines: object[], records: unknown[]): void
    }> {
      ended.length = 0
      const userData = fs.mkdtempSync(path.join(home, 'user-data-'))
      const projects = path.join(home, 'remote', sid, 'projects')
      const file = path.join(projects, encodeCwd(RCWD), sid + '.jsonl')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, transcript.map((l) => JSON.stringify(l) + '\n').join(''))
      const tracker = newTracker()
      tracker.on('turn-ended', ({ turn }) =>
        ended.push({
          said: turn.said.map((l) => l.text),
          reply: turn.reply,
          ...(turn.cutShort && { cutShort: turn.cutShort }),
          ...(turn.error && { error: turn.error })
        })
      )
      tracker.track(TAB, RCWD, { host: 'devbox', projectsRoot: projects, tmuxName: `k-${sid}` })
      tracker.bindSession(TAB, file, sid, RCWD)
      await waitFor(tracker, (x) => x.tabId === TAB && x.title === 'an older question')
      markAttached(TAB, true)
      if (firstPull.records.length)
        fs.appendFileSync(file, firstPull.records.map((l) => JSON.stringify(l) + '\n').join(''))
      const words = firstPull.readBeforeTheHookLogAsWords
      if (words)
        await expect
          .poll(
            () =>
              tracker
                .turnsOf(sid, MAX_READ_TURNS)
                ?.some((x) => x.reply.includes(words) || x.said.some((l) => l.text === words)),
            { timeout: HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS }
          )
          .toBe(true)
      if (firstPull.settledBeforeTheHookLog) await settled()
      const mirror = mirrorHookDir(userData, 'devbox')
      const log = path.join(mirror, 'pty-of-the-last-run.status.jsonl')
      const lines = (of: object[]): string => of.map((l) => JSON.stringify(l) + '\n').join('')
      fs.mkdirSync(mirror, { recursive: true })
      fs.writeFileSync(log, lines(beforeTheQuit))
      const whenKoloftQuit = fs.statSync(log).size
      fs.appendFileSync(log, lines(whileClosed))
      const { ClaudeBackend } = await import('../../../../src/agents/claude/main/backend')
      const backend: ClaudeBackend = new ClaudeBackend({
        pty: {
          get: (id: string) => (id === TAB ? { alive: true } : undefined),
          clearResumeIntent: () => {}
        },
        tracker,
        hosts: { machine: () => ({ tmux: { rename: async () => false } }) },
        remoteTargets: () => [{ host: 'devbox', paths: [] }],
        machines: {
          newInTheMirrorSince: () => 0,
          sizeInTheMirrorBeforeThisRun: (f: string) => (f === log ? whenKoloftQuit : 0),
          mirrorPulledThisRun: () => true
        },
        sessionRebound: () => {},
        store: () => ({ onSessionStart: () => {}, onSessionBound: () => {} }),
        userData: () => userData,
        events: (id: string, event: SessionEvent) => backend.observe(id, event)
      } as unknown as ClaudeBackendDeps)
      backend.watchRemoteHookMirrors()
      return {
        tracker,
        itsClaudeGoesOn: (statusLines, records) => {
          appendLive(file, ...records)
          fs.appendFileSync(log, lines(statusLines))
          backend.mirrorPulled('devbox')
        }
      }
    }

    const untilEnded = { timeout: HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS }
    const settled = (): Promise<void> =>
      new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))

    afterEach(() => markAttached(TAB, false))

    it('reports the turn that was open when Koloft quit and ended while it was closed once, with its own words, as a turn just ended, and not the turn run after it while Koloft was closed', async () => {
      const sid = 'c1c1c1c1-0000-4000-8000-000000000001'
      const { tracker } = await takenBack(
        sid,
        [...OLDER, ...OPEN_AT_THE_QUIT, ...RUN_WHILE_CLOSED],
        [
          statusLine(sid, 'start'),
          statusLine(sid, 'prompt'),
          statusLine(sid, 'stop'),
          statusLine(sid, 'prompt')
        ],
        [statusLine(sid, 'stop'), statusLine(sid, 'prompt'), statusLine(sid, 'stop')]
      )
      await expect
        .poll(() => ended, untilEnded)
        .toEqual([{ said: ['the question open at the quit'], reply: 'the answer to it' }])
      await settled()
      expect(ended).toHaveLength(1)
      expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
    })

    // CC§34
    // CC§2
    it('leaves the tab not working when the lines of a turn that began and ended while Koloft was closed reach the mirror only after the reopen', async () => {
      const sid = 'c1c1c1c1-0000-4000-8000-000000000800'
      const theOpenTurnStoppedAt = Date.parse(at(5)) / 1000
      const theLaterTurnStoppedAt = Math.floor(Date.now() / 1000) + AFTER_ITS_LINES_ARE_WRITTEN_S
      const { tracker, itsClaudeGoesOn } = await takenBack(
        sid,
        [...OLDER, ...OPEN_AT_THE_QUIT],
        [statusLine(sid, 'start'), statusLine(sid, 'prompt')],
        [
          statusLine(sid, 'stop', { at: theOpenTurnStoppedAt }),
          statusLine(sid, 'prompt'),
          statusLine(sid, 'stop', { at: theLaterTurnStoppedAt })
        ]
      )
      await expect.poll(() => ended.length, untilEnded).toBe(1)

      itsClaudeGoesOn([], RUN_WHILE_CLOSED)
      await expect
        .poll(() => tracker.turnsOf(sid, MAX_READ_TURNS)?.at(-1)?.reply, untilEnded)
        .toBe('a later answer')
      expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
    })

    it('reports the turn that was open when Koloft quit and ended with an API error while it was closed as failed, with that error', async () => {
      const sid = 'c1c1c1c1-0000-4000-8000-000000000002'
      const { tracker } = await takenBack(
        sid,
        [...OLDER, ...OPEN_AT_THE_QUIT],
        [statusLine(sid, 'start'), statusLine(sid, 'prompt')],
        [statusLine(sid, 'stop-failed', { message: 'API Error: 529 Overloaded' })]
      )
      await expect
        .poll(() => ended, untilEnded)
        .toEqual([
          {
            said: ['the question open at the quit'],
            reply: 'the answer to it',
            cutShort: 'failed',
            error: expect.stringContaining('529')
          }
        ])
      expect(runtimeOf(tracker).failedTurn(TAB)).toContain('529')
    })

    it('reports the end of the turn open when Koloft quit with its own words, leaves a turn started after it while Koloft was closed running and unreported, and reports that turn once, with its reply, when its own Stop comes', async () => {
      const sid = 'c1c1c1c1-0000-4000-8000-000000000003'
      const { tracker, itsClaudeGoesOn } = await takenBack(
        sid,
        [...OLDER, ...OPEN_AT_THE_QUIT, RUN_WHILE_CLOSED[0]],
        [statusLine(sid, 'start'), statusLine(sid, 'prompt')],
        [statusLine(sid, 'stop'), statusLine(sid, 'prompt')]
      )
      await expect
        .poll(() => ended, untilEnded)
        .toEqual([{ said: ['the question open at the quit'], reply: 'the answer to it' }])
      await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'working')
      await settled()
      expect(ended).toHaveLength(1)
      expect(tracker.list().find((x) => x.tabId === TAB)?.status).toBe('working')

      itsClaudeGoesOn([statusLine(sid, 'stop')], [said(text('a later answer'), 0)])
      await expect.poll(() => ended.length, untilEnded).toBe(2)
      expect(ended[0]).toEqual({
        said: ['the question open at the quit'],
        reply: 'the answer to it'
      })
      expect(ended[1]).toEqual({ said: ['a later question'], reply: 'a later answer' })
      await settled()
      expect(ended).toHaveLength(2)
      expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
    })

    const QUESTION = 'the question open at the quit'
    const writtenNow = (record: unknown): unknown => ({
      ...(record as object),
      timestamp: new Date().toISOString()
    })
    const runningAtTheQuit: [string, unknown[], string][] = [
      ['only its prompt', [human(QUESTION, 3)], 'Found it.'],
      [
        'its prompt and the first words of its reply',
        [human(QUESTION, 3), said(text('Looking.'), 4)],
        'Looking.\n\nFound it.'
      ]
    ]
    for (const [atTheQuit, itsLines, wholeReply] of runningAtTheQuit)
      for (const readBeforeTheHookLog of [false, true])
        it(`reports a turn still running when Koloft quit, whose transcript then held ${atTheQuit}, once at its own Stop after the reopen, with the owner’s words and its whole reply, when the rest of its reply is read ${readBeforeTheHookLog ? 'before the hook log and its Stop comes a pull later' : 'after the hook log, in one pull with its Stop'}`, async () => {
          const sid = `c1c1c1c1-0000-4000-8000-0000000001${readBeforeTheHookLog ? 1 : 0}${itsLines.length}`
          const { tracker, itsClaudeGoesOn } = await takenBack(
            sid,
            [...OLDER, ...itsLines],
            [statusLine(sid, 'start'), statusLine(sid, 'prompt')],
            [],
            readBeforeTheHookLog
              ? {
                  records: [writtenNow(said(text('Found it.'), 0))],
                  readBeforeTheHookLogAsWords: 'Found it.'
                }
              : { records: [] }
          )
          await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'working')
          await settled()
          expect(ended).toEqual([])

          itsClaudeGoesOn(
            [statusLine(sid, 'stop')],
            readBeforeTheHookLog ? [] : [said(text('Found it.'), 0)]
          )
          await expect
            .poll(() => ended, untilEnded)
            .toEqual([{ said: [QUESTION], reply: wholeReply }])
          await settled()
          expect(ended).toHaveLength(1)
          expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
        })

    for (const readBeforeTheHookLog of [false, true])
      it(`reports the turn open when Koloft quit, which ended while it was closed and whose last words come in the first pull after the reopen, once, with the owner’s words and its whole reply, when those words are read ${readBeforeTheHookLog ? 'before' : 'with'} the hook log`, async () => {
        const sid = `c1c1c1c1-0000-4000-8000-00000000020${readBeforeTheHookLog ? 1 : 0}`
        const { tracker } = await takenBack(
          sid,
          [...OLDER, human(QUESTION, 3), said(text('Looking.'), 4)],
          [statusLine(sid, 'start'), statusLine(sid, 'prompt')],
          [statusLine(sid, 'stop')],
          {
            records: [said(text('Found it.'), 5)],
            ...(readBeforeTheHookLog && { readBeforeTheHookLogAsWords: 'Found it.' })
          }
        )
        await expect
          .poll(() => ended, untilEnded)
          .toEqual([{ said: [QUESTION], reply: 'Looking.\n\nFound it.' }])
        await settled()
        expect(ended).toHaveLength(1)
        expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
      })

    const QUEUED = 'and check the tests too'
    const typedWhileItRuns = (): unknown[] => [
      { type: 'queue-operation', operation: 'enqueue', content: QUEUED },
      writtenNow(queued(QUEUED, 'human', 0))
    ]

    // CC§2
    for (const readBeforeTheHookLog of [false, true])
      it(`reports a turn still running when Koloft quit, into which the owner typed a line after the reopen, once at its own Stop, with the owner’s words, then that line, and its whole reply, when that line is read ${readBeforeTheHookLog ? 'before' : 'after'} the hook log`, async () => {
        const sid = `c1c1c1c1-0000-4000-8000-00000000040${readBeforeTheHookLog ? 1 : 0}`
        const { tracker, itsClaudeGoesOn } = await takenBack(
          sid,
          [...OLDER, human(QUESTION, 3), said(text('Looking.'), 4)],
          [statusLine(sid, 'start'), statusLine(sid, 'prompt')],
          readBeforeTheHookLog ? [statusLine(sid, 'prompt')] : [],
          readBeforeTheHookLog
            ? { records: typedWhileItRuns(), readBeforeTheHookLogAsWords: QUEUED }
            : { records: [] }
        )
        await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'working')
        if (!readBeforeTheHookLog) {
          itsClaudeGoesOn([statusLine(sid, 'prompt')], typedWhileItRuns())
          await expect
            .poll(
              () =>
                tracker
                  .turnsOf(sid, MAX_READ_TURNS)
                  ?.some((x) => x.said.some((l) => l.text === QUEUED)),
              untilEnded
            )
            .toBe(true)
        }
        await settled()
        expect(ended).toEqual([])

        itsClaudeGoesOn([statusLine(sid, 'stop')], [said(text('Found it.'), 0)])
        await expect
          .poll(() => ended, untilEnded)
          .toEqual([{ said: [QUESTION, QUEUED], reply: 'Looking.\n\nFound it.' }])
        await settled()
        expect(ended).toHaveLength(1)
        expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
      })

    for (const withItsEnd of [false, true])
      it(`reports the turn open when Koloft quit, which ended while it was closed, only once, and leaves the tab not working, when its last words${withItsEnd ? ' and its end record' : ''} reach the mirror a pull after it was reported, and the next turn the owner types is reported on its own`, async () => {
        const sid = `c1c1c1c1-0000-4000-8000-00000000050${withItsEnd ? 1 : 0}`
        const { tracker, itsClaudeGoesOn } = await takenBack(
          sid,
          [...OLDER, human(QUESTION, 3), said(text('Looking.'), 4)],
          [statusLine(sid, 'start'), statusLine(sid, 'prompt')],
          [statusLine(sid, 'stop')]
        )
        await expect.poll(() => ended.length, untilEnded).toBe(1)
        expect(ended[0].said).toEqual([QUESTION])

        itsClaudeGoesOn([], [said(text('Found it.'), 5), ...(withItsEnd ? [turnEnd(2000)] : [])])
        await settled()
        expect(ended).toHaveLength(1)
        expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')

        itsClaudeGoesOn([statusLine(sid, 'prompt')], [writtenNow(human('the next question', 0))])
        await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'working')
        itsClaudeGoesOn([statusLine(sid, 'stop')], [writtenNow(said(text('the next answer'), 0))])
        await expect.poll(() => ended.length, untilEnded).toBe(2)
        expect(ended[1]).toEqual({ said: ['the next question'], reply: 'the next answer' })
        await settled()
        expect(ended).toHaveLength(2)
      })

    // CC§2
    it('reports a turn still running when Koloft quit once at its own Stop after the reopen, with the owner’s words and its reply, when its end record is read after the catch-up and before the hook log that still shows its prompt open', async () => {
      const sid = 'c1c1c1c1-0000-4000-8000-000000000600'
      const { tracker, itsClaudeGoesOn } = await takenBack(
        sid,
        [...OLDER, ...OPEN_AT_THE_QUIT],
        [statusLine(sid, 'start'), statusLine(sid, 'prompt')],
        [],
        { records: [turnEnd(1000)], settledBeforeTheHookLog: true }
      )
      await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'working')
      expect(ended).toEqual([])

      itsClaudeGoesOn([statusLine(sid, 'stop')], [])
      await expect
        .poll(() => ended, untilEnded)
        .toEqual([{ said: [QUESTION], reply: 'the answer to it' }])
      await settled()
      expect(ended).toHaveLength(1)
      expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
    })

    // CC§2
    for (const stopBeforeItsLines of [false, true])
      it(`reports nothing for a turn that ended before Koloft quit when its last words and end record reach the mirror after the reopen, and reports the owner’s next turn once with its own words and reply when its Stop comes ${stopBeforeItsLines ? 'a pull before' : 'after'} its lines`, async () => {
        const sid = `c1c1c1c1-0000-4000-8000-00000000070${stopBeforeItsLines ? 1 : 0}`
        const { tracker, itsClaudeGoesOn } = await takenBack(
          sid,
          [...OLDER, turnEnd(1000), human(QUESTION, 3), said(text('Looking.'), 4)],
          [statusLine(sid, 'start'), statusLine(sid, 'prompt'), statusLine(sid, 'stop')],
          []
        )
        itsClaudeGoesOn([], [said(text('Found it.'), 5), turnEnd(2000)])
        await settled()
        expect(ended).toEqual([])
        expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')

        const nextTurn = [
          writtenNow(human('the next question', 0)),
          writtenNow(said(text('the next answer'), 0))
        ]
        if (stopBeforeItsLines) {
          itsClaudeGoesOn([statusLine(sid, 'prompt')], [])
          await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'working')
          itsClaudeGoesOn([statusLine(sid, 'stop')], [])
          await waitFor(tracker, (x) => x.tabId === TAB && x.status !== 'working')
          itsClaudeGoesOn([], nextTurn)
        } else {
          itsClaudeGoesOn([statusLine(sid, 'prompt')], nextTurn)
          await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'working')
          itsClaudeGoesOn([statusLine(sid, 'stop')], [])
        }
        await expect
          .poll(() => ended, untilEnded)
          .toEqual([{ said: ['the next question'], reply: 'the next answer' }])
        await settled()
        expect(ended).toHaveLength(1)
        expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
      })

    // CC§34
    it('a turn that ended before Koloft quit with an API error is not reported again after the reopen, and a scheduled wake-up’s turn after it is reported once with only its own reply', async () => {
      const sid = 'c1c1c1c1-0000-4000-8000-000000000800'
      const error = 'API Error: 529 Overloaded'
      const { tracker, itsClaudeGoesOn } = await takenBack(
        sid,
        [
          ...OLDER,
          turnEnd(1000),
          human(QUESTION, 3),
          said(text('Looking.'), 4),
          said(text(error), 5, { isApiErrorMessage: true })
        ],
        [
          statusLine(sid, 'start'),
          statusLine(sid, 'prompt'),
          statusLine(sid, 'stop-failed', { message: error })
        ],
        []
      )
      await settled()
      expect(ended).toEqual([])

      itsClaudeGoesOn(
        [statusLine(sid, 'prompt')],
        [
          writtenNow({
            type: 'user',
            isMeta: true,
            isSidechain: false,
            message: { role: 'user', content: 'check the build again' }
          }),
          writtenNow(said(text('The build passed.'), 0))
        ]
      )
      await waitFor(tracker, (x) => x.tabId === TAB && x.status === 'working')
      itsClaudeGoesOn([statusLine(sid, 'stop')], [])
      await expect.poll(() => ended, untilEnded).toEqual([{ said: [], reply: 'The build passed.' }])
      await settled()
      expect(ended).toHaveLength(1)
      expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
    })

    // CC§2
    for (const taskSays of [false, true])
      it(`reports the turn open when Koloft quit, and not the older turn before it, when a turn Claude Code opened for a finished background task ${taskSays ? 'and answered with words' : 'and answered only with a tool call'} ran after it while Koloft was closed`, async () => {
        const sid = `c1c1c1c1-0000-4000-8000-00000000030${taskSays ? 1 : 0}`
        const { tracker } = await takenBack(
          sid,
          [
            ...OLDER,
            turnEnd(1000),
            ...OPEN_AT_THE_QUIT,
            turnEnd(1000),
            { ...(taskNotice as object), timestamp: at(7) },
            ...toolCallAndItsResult('toolu_task_done'),
            ...(taskSays ? [said(text('task done'), 8)] : []),
            turnEnd(10)
          ],
          [statusLine(sid, 'start'), statusLine(sid, 'prompt')],
          [statusLine(sid, 'stop'), statusLine(sid, 'prompt'), statusLine(sid, 'stop')]
        )
        await expect
          .poll(() => ended, untilEnded)
          .toEqual([{ said: [QUESTION], reply: 'the answer to it' }])
        await settled()
        expect(ended).toHaveLength(1)
        expect(tracker.list().find((x) => x.tabId === TAB)?.status).not.toBe('working')
      })
  })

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

  it('a skill command is the owner’s line that opens its turn, live and on disk, so the turn ends once with its reply even when its Stop comes before any of it is on disk; a built-in command opens no turn', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const ended: { turn: { said: { who: string; text: string }[]; reply: string } }[] = []
    tracker.on('turn-ended', (e) => ended.push(e))
    tracker.track('tabSkill', cwd)
    const sid = '55555555-5555-4555-8555-555555555555'
    const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
    tracker.bindSession('tabSkill', file, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabSkill' && x.title === 'earlier question')

    const skill = human(
      '<command-message>koloft:koloft</command-message>\n<command-name>/koloft:koloft</command-name>\n<command-args>session list</command-args>',
      30
    )
    fs.appendFileSync(file, JSON.stringify(skill) + '\n')
    tracker.receive('tabSkill', { type: 'stop' })
    setTimeout(() => {
      fs.appendFileSync(file, JSON.stringify(said(bash, 31)) + '\n')
      fs.appendFileSync(file, JSON.stringify(said(text('No sessions.'), 33)) + '\n')
    }, TURN_TEXT_WAIT_SHORTENED_MS / 3)
    await expect.poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 }).toBe(1)
    expect(ended[0].turn.said.map((l) => [l.who, l.text])).toEqual([
      ['owner', '/koloft:koloft session list']
    ])
    expect(ended[0].turn.reply).toBe('No sessions.')

    const builtIn = human(
      '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>haiku</command-args>',
      40
    )
    fs.appendFileSync(file, JSON.stringify(builtIn) + '\n')
    const replies = (turns: { reply: string }[] | undefined): string[] | undefined =>
      turns?.map((t) => t.reply)
    await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS))
    expect(ended).toHaveLength(1)
    expect(replies(tracker.turnsOf(sid, 5))).toEqual(['earlier', 'No sessions.'])
    expect(replies(await transcriptTurns(file, 5))).toEqual(['earlier', 'No sessions.'])
  })

  // CC§14
  it('any tool call, a question or a command, raises tool-done with its name and input once its result lands, but one finished before the bind does not; only the command counts as something the session did', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const answered: unknown[] = []
    const did: unknown[] = []
    tracker.on('tool-done', (e: unknown) => answered.push(e))
    tracker.on('did', (e: unknown) => did.push(e))
    tracker.track('tabAsk', cwd)
    const sid = '44444444-4444-4444-8444-444444444444'
    const ask = (id: string, s: number): unknown =>
      said({ type: 'tool_use', id, name: 'AskUserQuestion', input: {} }, s)
    const result = (id: string, s: number): unknown => ({
      type: 'user',
      isSidechain: false,
      timestamp: at(s),
      message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result' }] }
    })
    const file = writeJsonl(cwd, sid, [
      human('earlier', 1),
      ask('toolu_old', 2),
      result('toolu_old', 3)
    ])
    tracker.bindSession('tabAsk', file, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabAsk' && x.title === 'earlier')
    fs.appendFileSync(file, JSON.stringify(ask('toolu_new', 30)) + '\n')
    fs.appendFileSync(file, JSON.stringify(said(bash, 31)) + '\n')
    fs.appendFileSync(file, JSON.stringify(toolResult(32)) + '\n')
    fs.appendFileSync(file, JSON.stringify(result('toolu_new', 33)) + '\n')
    await expect
      .poll(() => answered)
      .toEqual([
        { tabId: 'tabAsk', name: 'Bash', input: { command: 'sleep 15' } },
        { tabId: 'tabAsk', name: 'AskUserQuestion', input: {} }
      ])
    expect(did).toEqual([{ tabId: 'tabAsk', what: 'Ran sleep 15' }])
  })

  const PAUSED_BY_A_QUESTION =
    '[Tool call skipped: the turn paused before this call ran. Nothing refused it and it had no effects; re-run it if still needed.]'

  // CC§2
  it.each([
    {
      neverRan: 'the person turned down',
      tabId: 'tabDid',
      sid: '55555555-5555-4555-8555-555555555555',
      command: 'rm -rf build',
      content: "The user doesn't want to proceed with this tool use. The tool use was rejected.",
      record: { toolUseResult: 'User rejected tool use' }
    },
    {
      neverRan: 'Claude Code skipped because a question in the same reply paused the turn',
      tabId: 'tabSkip',
      sid: '66666666-6666-4666-8666-666666666666',
      command: 'touch x',
      content: PAUSED_BY_A_QUESTION,
      record: {
        toolUseResult: PAUSED_BY_A_QUESTION,
        toolDenialKind: 'cancelled',
        toolLeftForMove: true,
        interruptedBySendNow: true
      }
    }
  ])(
    'the row line says a command the session ran once its result lands, and never one $neverRan, which the session did not do',
    async ({ tabId, sid, command, content, record }) => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      const done: string[] = []
      const did: string[] = []
      tracker.on('tool-done', (e: { input: { command?: string } }) =>
        done.push(e.input.command ?? '')
      )
      tracker.on('did', (e: { what: string }) => did.push(e.what))
      tracker.track(tabId, cwd)
      const run = (id: string, cmd: string, s: number): unknown =>
        said({ type: 'tool_use', id, name: 'Bash', input: { command: cmd } }, s)
      const result = (id: string, s: number, more: object = {}, extra: object = {}): unknown => ({
        type: 'user',
        isSidechain: false,
        timestamp: at(s),
        message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', ...more }] },
        ...extra
      })
      const file = writeJsonl(cwd, sid, [human('earlier', 1)])
      tracker.bindSession(tabId, file, sid, cwd)
      await waitFor(tracker, (x) => x.tabId === tabId && x.title === 'earlier')
      fs.appendFileSync(file, JSON.stringify(run('t1', 'npm test', 30)) + '\n')
      fs.appendFileSync(file, JSON.stringify(result('t1', 31)) + '\n')
      await waitFor(tracker, (x) => x.tabId === tabId && x.lastAction === 'Ran npm test')
      fs.appendFileSync(file, JSON.stringify(run('t2', command, 32)) + '\n')
      fs.appendFileSync(
        file,
        JSON.stringify(result('t2', 33, { is_error: true, content }, record)) + '\n'
      )
      await expect.poll(() => done).toEqual(['npm test', command])
      const info = (tracker as unknown as { list(): SessionInfo[] })
        .list()
        .find((x) => x.tabId === tabId)
      expect(info?.lastAction).toBe('Ran npm test')
      expect(did).toEqual(['Ran npm test'])
    }
  )

  it('turn-ended keeps the full reply and carries lastReply as the text after the last tool call, falling back to the last spoken segment before a trailing tool call', async () => {
    for (const remote of [false, true]) {
      const cwd = remote ? '/home/me/proj' : makeWorkspace({})
      const remoteProjects = remote ? fs.mkdtempSync(path.join(home, 'remote-claude-')) : ''
      const tracker = newTracker()
      const ended: {
        turn: { reply: string; cutShort?: string; error?: string }
        lastReply?: string
      }[] = []
      tracker.on('turn-ended', (e) => ended.push(e))
      const tabId = remote ? 'tabRemoteTail' : 'tabLocalTail'
      const sid = remote
        ? '77777777-7777-4777-8777-777777777777'
        : '88888888-8888-4888-8888-888888888888'
      let file: string
      if (remote) {
        tracker.track(tabId, cwd, {
          host: 'devbox',
          projectsRoot: remoteProjects,
          tmuxName: 'k-remote'
        })
        const dir = path.join(remoteProjects, encodeCwd(cwd))
        fs.mkdirSync(dir, { recursive: true })
        file = path.join(dir, `${sid}.jsonl`)
        fs.writeFileSync(
          file,
          [human('earlier', 1), said(text('old'), 2)].map((r) => JSON.stringify(r)).join('\n') +
            '\n'
        )
      } else {
        tracker.track(tabId, cwd)
        file = writeJsonl(cwd, sid, [human('earlier', 1), said(text('old'), 2)])
      }
      tracker.bindSession(tabId, file, sid, cwd)
      await waitFor(tracker, (x) => x.tabId === tabId && x.title === 'earlier')

      fs.appendFileSync(
        file,
        [
          human('check and summarize', 10),
          said(text('Checking files.'), 11),
          said(bash, 12),
          toolResult(13),
          said(text('Summary part 1.\n\nSummary part 2.'), 14)
        ]
          .map((r) => JSON.stringify(r))
          .join('\n') + '\n'
      )
      tracker.receive(tabId, { type: 'stop' })
      await expect.poll(() => ended.length).toBe(1)
      expect(ended[0].turn.reply).toBe('Checking files.\n\nSummary part 1.\n\nSummary part 2.')
      expect(ended[0].lastReply).toBe('Summary part 1.\n\nSummary part 2.')

      fs.appendFileSync(
        file,
        [human('one paragraph', 20), said(text('Only one.'), 21)]
          .map((r) => JSON.stringify(r))
          .join('\n') + '\n'
      )
      tracker.receive(tabId, { type: 'stop' })
      await expect.poll(() => ended.length).toBe(2)
      expect(ended[1].turn.reply).toBe('Only one.')
      expect(ended[1].lastReply).toBeUndefined()

      fs.appendFileSync(
        file,
        [
          human('ends on a tool', 30),
          said(text('Step 1.'), 31),
          said(bash, 32),
          toolResult(33),
          said(text('Step 2 before final tool.'), 34),
          said(bash, 35),
          toolResult(36)
        ]
          .map((r) => JSON.stringify(r))
          .join('\n') + '\n'
      )
      tracker.receive(tabId, { type: 'stop' })
      await expect.poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 }).toBe(3)
      expect(ended[2].turn.reply).toBe('Step 1.\n\nStep 2 before final tool.')
      expect(ended[2].lastReply).toBe('Step 2 before final tool.')

      fs.appendFileSync(
        file,
        [human('tool only', 40), said(bash, 41), toolResult(42)]
          .map((r) => JSON.stringify(r))
          .join('\n') + '\n'
      )
      tracker.receive(tabId, { type: 'stop' })
      await expect.poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 }).toBe(4)
      expect(ended[3].turn.reply).toBe('')
      expect(ended[3].lastReply).toBeUndefined()

      fs.appendFileSync(
        file,
        [
          human('hits rate limit after tool', 50),
          said(text('Reading logs.'), 51),
          said(bash, 52),
          toolResult(53),
          said(text('API Error: 429 rate limit'), 54, { isApiErrorMessage: true })
        ]
          .map((r) => JSON.stringify(r))
          .join('\n') + '\n'
      )
      tracker.receive(tabId, { type: 'stop', failed: 'API Error: 429 rate limit' })
      await expect.poll(() => ended.length).toBe(5)
      expect(ended[4].turn.reply).toBe('Reading logs.\n\nAPI Error: 429 rate limit')
      expect(ended[4].turn.cutShort).toBe('failed')
      expect(ended[4].turn.error).toBe('API Error: 429 rate limit')
      expect(ended[4].lastReply).toBe('Reading logs.')
    }
  })
})
