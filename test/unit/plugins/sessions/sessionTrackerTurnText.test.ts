import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import {
  useSessionTrackers,
  human,
  said,
  text,
  at,
  makeWorkspace,
  writeJsonl,
  transcriptTurns,
  newTracker,
  HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS,
  appendLive,
  transcriptTurnsInOrder,
  A_TASK_NOTIFICATION,
  turnsEnded,
  TURN_TEXT_WAIT_SHORTENED_MS,
  TRANSCRIPT_TAIL_FIRST_READ_BYTES,
  lastTurnsOfLines,
  waitFor,
  home,
  runtimeOf
} from '../../helpers/sessionTracker'
import type { SessionTracker } from '../../helpers/sessionTracker'
import { MAX_READ_TURNS } from '@shared/turns'
import { encodeCwd } from '@shared/cwdKey'
import type { ClaudeSessionInfo as SessionInfo } from '../../../../src/agents/claude/main/claudeSessionInfo'
import {
  bash,
  toolResult,
  queued,
  reply,
  resultOf,
  COLOUR,
  linesOf,
  asks,
  colour,
  answeredWith,
  asksWhichColour,
  A_BUILT_IN_COMMAND,
  asksAndIsAnswered,
  askedAndPicked,
  UPDATES,
  user,
  turnEnd,
  taskNotice,
  main
} from '../../helpers/claudeTurnLines'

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

  const SIZE = 'Which size?'

  const size = { question: SIZE, header: 'Size', options: [{ label: 'S' }], multiSelect: false }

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

  const readsAFile = [
    said({ type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} }, 2),
    toolResult(3),
    said(text('I read it.'), 4)
  ]
  it.each([
    [
      'a turn after one that used none',
      [human('look around', 0), said(text('I will.'), 1), human('go on', 1), ...readsAFile],
      [false, true]
    ],
    [
      'a turn whose prompt left no line, so that the tool came before any words, and not the next one',
      [
        { type: 'user', timestamp: at(1), message: { role: 'user', content: '/bg-reported' } },
        ...readsAFile,
        human('thanks', 5),
        said(text('You are welcome.'), 6)
      ],
      [true, false]
    ]
  ])(
    'says that Claude used a tool in %s; of an open tab and read back from disk',
    async (_turn, records, usedATool) => {
      const cwd = makeWorkspace({})
      const sid = '36363636-3636-4363-8363-363636363636'
      const file = writeJsonl(cwd, sid, records)
      const tracker = newTracker()
      tracker.track('tabTools', cwd)
      tracker.bindSession('tabTools', file, sid, cwd)
      await expect
        .poll(() => tracker.turnsOf(sid, 5)?.map((t) => !!t.usedATool), {
          timeout: HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS
        })
        .toEqual(usedATool)
      expect((await transcriptTurns(file, 5)).map((t) => !!t.usedATool)).toEqual(usedATool)
    }
  )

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

  // CC§2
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
