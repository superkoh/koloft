import fs from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import os from 'os'
import path from 'path'
import { spawnSync } from 'child_process'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgyApi,
  agentStateUpdate,
  replyToQuestions,
  type PendingInteraction
} from '../../src/agents/agy/main/agyApi'
import { hasUnreadUserMessage } from '../../src/agents/agy/main/agyStore'
import {
  boxToRead,
  boxToRun,
  isNotAskedYet,
  momentOf,
  neverAsked,
  toolCall,
  toRead,
  toRun,
  waitedAndRan,
  waitedAndWasRefused,
  waits
} from './helpers/agySteps'
import {
  leaveUnread,
  NEVER_SETTLES,
  NO_MESSAGE_OF_THE_USERS_KNOWN_TO_WAIT,
  NOT_KNOWN_TO_BE_STOPPED_BY_ESC,
  RUNS_A_NEW_TURN,
  startsWhatWaits,
  STILL_STOPPING,
  STOPPED_BY_ESC,
  type AgyAnswer
} from './helpers/agyUnread'

const TOKEN = 'csrf-123'
const SERVICE = '/exa.language_server_pb.LanguageServerService/'
const OUTLASTS_THE_CALL_TIME_LIMIT_MS = 30_000

interface Call {
  method: string
  token: string | undefined
  body: unknown
}

let calls: Call[]
let trajectory: unknown
let trajectories: Record<string, unknown> | undefined
let wholeAnswers: AgyAnswer[] | undefined
let onceAsked: () => void
let backgroundTasksReply: unknown
let takesSendsWithoutAnswering: boolean
let hangsUpOnSends: boolean
let stream: (res: http.ServerResponse) => void
let httpsPort: http.Server
let apiPort: http.Server

function listen(handler: http.RequestListener): Promise<http.Server> {
  const server = http.createServer(handler)
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}

beforeAll(async () => {
  httpsPort = await listen((_req, res) => {
    res.writeHead(400)
    res.end('Client sent an HTTP request to an HTTPS server.')
  })
  apiPort = await listen((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const method = req.url!.slice(SERVICE.length)
      const raw = Buffer.concat(chunks)
      const token = req.headers['x-codeium-csrf-token'] as string | undefined
      if (method === 'StreamAgentStateUpdates') {
        calls.push({ method, token, body: JSON.parse(raw.subarray(5).toString('utf8')) })
        return stream(res)
      }
      const body = JSON.parse(raw.toString('utf8'))
      calls.push({ method, token, body })
      if (token !== TOKEN) {
        res.writeHead(401)
        return res.end('invalid CSRF token')
      }
      if (method === 'SendUserCascadeMessage' && takesSendsWithoutAnswering) return
      if (method === 'SendUserCascadeMessage' && hangsUpOnSends) return void req.socket.destroy()
      if (method === 'GetCascadeTrajectory' && wholeAnswers) {
        onceAsked()
        const { code, answer } = wholeAnswers.shift() ?? { answer: STOPPED_BY_ESC }
        res.writeHead(code ?? 200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify(answer))
      }
      const read = trajectories ? trajectories[body.cascadeId] : trajectory
      const code = method === 'GetCascadeTrajectory' && !read ? 500 : 200
      res.writeHead(code, { 'content-type': 'application/json' })
      res.end(
        method === 'GetCascadeTrajectory'
          ? JSON.stringify({ trajectory: read })
          : method === 'ListBackgroundTasks'
            ? JSON.stringify(backgroundTasksReply)
            : '{}'
      )
    })
  })
})

afterAll(() => {
  httpsPort.close()
  apiPort.close()
})

beforeEach(() => {
  calls = []
  trajectory = { trajectoryId: 't1', steps: [] }
  trajectories = undefined
  backgroundTasksReply = {}
  takesSendsWithoutAnswering = false
  hangsUpOnSends = false
  wholeAnswers = undefined
  onceAsked = () => {}
  stream = (res) => res.end()
})

const noScreen = async (): Promise<undefined> => undefined
const api = (): AgyApi => new AgyApi({ pid: process.pid }, TOKEN)
const sent = (method: string): unknown[] =>
  calls.filter((c) => c.method === method).map((c) => c.body)
const waiting = (requestedInteraction: unknown): unknown => ({
  trajectoryId: 't1',
  steps: [
    { status: 'CORTEX_STEP_STATUS_DONE' },
    { status: 'CORTEX_STEP_STATUS_WAITING', requestedInteraction }
  ]
})

describe('AgyApi (the local Connect API agy serves, AGY§16)', () => {
  it("finds agy's API among the ports its process listens on, and sends the tab's CSRF token with every call", async () => {
    await api().pending('c1', [], noScreen)
    expect(sent('GetCascadeTrajectory')).toEqual([{ cascadeId: 'c1' }])
    expect(calls.every((c) => c.token === TOKEN)).toBe(true)
  })

  it("sends a message with the conversation's latest settings, and refuses when no turn has any to copy", async () => {
    trajectory = {
      trajectoryId: 't1',
      steps: [
        { userInput: { userConfig: { plannerConfig: { planModel: 'OLD' } } } },
        { userInput: { userConfig: { plannerConfig: { planModel: 'M36' } } } },
        { plannerResponse: {} }
      ]
    }
    await api().send('c1', 'hello')
    expect(sent('SendUserCascadeMessage')).toEqual([
      {
        cascadeId: 'c1',
        items: [{ text: 'hello' }],
        cascadeConfig: { plannerConfig: { planModel: 'M36' } }
      }
    ])
    calls = []
    trajectory = { trajectoryId: 't1', steps: [{ plannerResponse: {} }] }
    await expect(api().send('c1', 'hello')).rejects.toThrow()
    expect(sent('SendUserCascadeMessage')).toEqual([])
  })

  it(
    'counts a message agy took but did not answer in time as sent: it posts it once and does not fail, so Koloft neither posts it again nor types it (AGY§16)',
    async () => {
      trajectory = {
        trajectoryId: 't1',
        steps: [{ userInput: { userConfig: { plannerConfig: { planModel: 'M36' } } } }]
      }
      takesSendsWithoutAnswering = true
      await expect(api().send('c1', 'hello')).resolves.toBeUndefined()
      expect(sent('SendUserCascadeMessage')).toHaveLength(1)
    },
    OUTLASTS_THE_CALL_TIME_LIMIT_MS
  )

  describe('starting what an Esc left unread', () => {
    let gemini: string

    beforeEach(() => {
      gemini = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-api-unread-'))
      wholeAnswers = []
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    })
    afterEach(() => {
      vi.useRealTimers()
      fs.rmSync(gemini, { recursive: true, force: true })
    })

    async function carryOn(): Promise<void> {
      const longPastAnyLimit = Date.now() + 60_000
      let over = false
      const ended = (): void => void (over = true)
      api()
        .carryOnAfterAnEsc('c1', () => hasUnreadUserMessage(gemini, 'c1'))
        .then(ended, ended)
      while (!over && Date.now() < longPastAnyLimit) {
        if (vi.getTimerCount()) await vi.advanceTimersToNextTimerAsync()
        await new Promise((resolve) => setImmediate(resolve))
      }
      expect(over).toBe(true)
    }

    it("after an Esc, messages of the user's still unread are started by one empty send with the conversation's latest settings, a subagent's message among them or not", async () => {
      leaveUnread(gemini, 'c1', 'm1', 'the-subagent')
      leaveUnread(gemini, 'c1', 'm2')
      leaveUnread(gemini, 'c1', 'm3')
      await carryOn()
      expect(sent('SendUserCascadeMessage')).toEqual([startsWhatWaits('c1')])
    })

    it('while agy still stops the turn after an Esc, Koloft looks again and starts the message once agy has settled', async () => {
      wholeAnswers = [{ answer: STILL_STOPPING }, { answer: STILL_STOPPING }]
      leaveUnread(gemini, 'c1', 'm1')
      await carryOn()
      expect(sent('SendUserCascadeMessage')).toEqual([startsWhatWaits('c1')])
    })

    it('gives up looking, and starts nothing, when agy never settles after an Esc', async () => {
      wholeAnswers = [...NEVER_SETTLES]
      leaveUnread(gemini, 'c1', 'm1')
      await carryOn()
      expect(sent('SendUserCascadeMessage')).toEqual([])
    })

    it('stops looking, and starts nothing, once a new turn runs, also when that one is stopped a moment later', async () => {
      wholeAnswers = [{ answer: STILL_STOPPING }, { answer: RUNS_A_NEW_TURN }]
      leaveUnread(gemini, 'c1', 'm1')
      await carryOn()
      expect(sent('GetCascadeTrajectory')).toHaveLength(2)
      expect(sent('SendUserCascadeMessage')).toEqual([])
    })

    it.each([
      { state: 'has settled', answer: STOPPED_BY_ESC },
      { state: 'still stops the turn', answer: STILL_STOPPING }
    ])(
      'stops looking, and starts nothing, once agy, which $state, has read the message meanwhile',
      async ({ answer }) => {
        wholeAnswers = [{ answer }]
        leaveUnread(gemini, 'c1', 'm1')
        onceAsked = () => fs.rmSync(path.join(gemini, 'antigravity-cli'), { recursive: true })
        await carryOn()
        expect(sent('GetCascadeTrajectory')).toHaveLength(1)
        expect(sent('SendUserCascadeMessage')).toEqual([])
      }
    )

    it.each(NOT_KNOWN_TO_BE_STOPPED_BY_ESC)(
      'starts nothing, though a message waits, when $fact',
      async (answered) => {
        wholeAnswers = [answered]
        leaveUnread(gemini, 'c1', 'm1')
        await carryOn()
        expect(sent('GetCascadeTrajectory')).toEqual([{ cascadeId: 'c1' }])
        expect(sent('SendUserCascadeMessage')).toEqual([])
      }
    )

    it.each(NO_MESSAGE_OF_THE_USERS_KNOWN_TO_WAIT)(
      'starts nothing after an Esc, so the stopped turn never runs again, and asks agy nothing, when $fact',
      async ({ leave }) => {
        leave(gemini, 'c1')
        await carryOn()
        expect(calls).toEqual([])
      }
    )

    it('asks agy to start once even when agy hangs up on it, since a second ask would run the turn again once the first had read the messages', async () => {
      hangsUpOnSends = true
      leaveUnread(gemini, 'c1', 'm1')
      await carryOn()
      expect(sent('SendUserCascadeMessage')).toHaveLength(1)
    })
  })

  // AGY§16 AGY§26
  it('reads a waiting step as a command, a file to write or read, an MCP tool with its server and arguments, or a question, each with the conversation and step an answer must name and the moment it began to wait, when agy tells it; any other permission keeps what agy says of it, and a conversation with nothing waiting has no ask', async () => {
    const read = (): Promise<PendingInteraction | undefined> => api().pending('c1', [], noScreen)
    const step = {
      conversationId: 'c1',
      trajectoryId: 't1',
      stepIndex: 1,
      waitingSince: '',
      shownAt: expect.any(Number)
    }
    trajectory = waiting({ permission: { resource: { action: 'command', target: 'ls -la' } } })
    expect(await read()).toEqual({ ...step, command: 'ls -la' })
    trajectory = waiting({ permission: { resource: { action: 'write_file', target: '/w/a.md' } } })
    expect(await read()).toEqual({ ...step, file: { path: '/w/a.md', reads: false } })
    trajectory = waiting({ permission: { resource: { action: 'read_file', target: '/o/b.md' } } })
    expect(await read()).toEqual({ ...step, file: { path: '/o/b.md', reads: true } })

    const args = { ServerName: 'probe', ToolName: 'ping', Arguments: { host: 'example.com' } }
    trajectory = {
      trajectoryId: 't1',
      steps: [
        neverAsked(),
        waits(
          '10',
          { permission: { resource: { action: 'mcp', target: 'probe/ping' } } },
          toolCall('call_mcp_tool', args)
        )
      ]
    }
    expect(await read()).toEqual({
      ...step,
      waitingSince: expect.stringContaining('05:43:10'),
      shownAt: momentOf('10'),
      mcp: { target: 'probe/ping', call: args }
    })

    trajectory = waiting({
      permission: {
        resource: { action: 'schedule', target: 'every hour' },
        actionDescription: 'Set a timer that fires every hour'
      }
    })
    expect(await read()).toEqual({ ...step, otherwise: 'Set a timer that fires every hour' })
    trajectory = waiting({ permission: { resource: { action: 'schedule', target: 'every hour' } } })
    expect(await read()).toEqual({ ...step, otherwise: 'schedule: every hour' })

    const questions = [
      {
        question: 'Which fruit?',
        options: [
          { id: '1', text: 'Apple' },
          { id: '2', text: 'Banana' }
        ]
      }
    ]
    trajectory = waiting({ askQuestion: { questions } })
    expect(await read()).toEqual({ ...step, questions })
    trajectory = { trajectoryId: 't1', steps: [{ status: 'CORTEX_STEP_STATUS_DONE' }] }
    expect(await read()).toBeUndefined()
  })

  // AGY§10 AGY§16
  describe('of several steps waiting at once, with no box to read on the screen, the ask is the one whose turn it is by when each began to wait', () => {
    const [ONE, TWO, THREE] = [toRun('one'), toRun('two'), toRun('three')]

    it.each([
      {
        box: 'the first box is the step that began to wait first, whatever its place in the list',
        steps: [waits('10.3', ONE), waits('10.1', TWO), waits('10.2', THREE)],
        shows: 'two'
      },
      {
        box: 'when two began to wait at the same moment, the first box is the earlier step',
        steps: [neverAsked(), waits('10.5', TWO), waits('10.5', THREE)],
        shows: 'two'
      },
      {
        box: 'once one was answered, the box is the lowest step that waited by then, though a later step began to wait before it',
        steps: [waitedAndRan('10.1', '20', ONE), waits('10.3', TWO), waits('10.2', THREE)],
        shows: 'two'
      },
      {
        box: 'a step that began to wait only after the last answer comes behind one that waited by then, though its place in the list is lower',
        steps: [waits('21', ONE), waitedAndRan('10.1', '20', TWO), waits('10.2', THREE)],
        shows: 'three'
      },
      {
        box: 'when none waited by the last answer, the box is the one that began to wait first after it',
        steps: [waitedAndRan('10.1', '20', ONE), waits('22', TWO), waits('21', THREE)],
        shows: 'three'
      },
      {
        box: 'a no moves the box on as a yes does',
        steps: [waitedAndWasRefused('10.1', '20', ONE), waits('10.3', TWO), waits('10.2', THREE)],
        shows: 'two'
      },
      {
        box: 'after several answers, only the last one counts',
        steps: [
          waits('15', ONE),
          waitedAndRan('10.1', '12', TWO),
          waitedAndRan('10.2', '20', THREE)
        ],
        shows: 'one'
      },
      {
        box: 'a step not asked yet is never the box',
        steps: [isNotAskedYet(ONE), waits('10', TWO)],
        shows: 'two'
      },
      {
        box: 'a time whose last zeros agy left out is earlier than one with more digits: .43 before .434319',
        steps: [waits('10.434319', ONE), waits('10.43', TWO)],
        shows: 'two'
      },
      {
        box: 'a whole second, written with no dot, is earlier than any fraction of it',
        steps: [waits('10.000001', ONE), waits('10', TWO)],
        shows: 'two'
      },
      {
        box: 'a step that began to wait at the very moment the last one was answered waited by then',
        steps: [waits('20.5', ONE), waitedAndRan('10.1', '20.5', TWO), waits('10.2', THREE)],
        shows: 'one'
      }
    ])('$box', async ({ steps, shows }) => {
      trajectory = { trajectoryId: 't1', steps }
      const ask = await api().pending('c1', [], noScreen)
      expect(ask?.command).toBe(shows)
      expect(steps[ask!.stepIndex]).toMatchObject({ requestedInteraction: toRun(shows) })
    })
  })

  // AGY§10
  describe('of several steps waiting at once, the box on the screen says which one agy asks', () => {
    const LONG = 'npm run build -- --out /some/out/folder --with every-single-option'
    const [ONE, TWO] = [toRun('touch one'), toRun('touch two')]
    const FOUR_LINES = ['cd /some/app', 'npm ci', 'npm test', 'touch a']
    const FOLDED = ['npm run build', 'npm run pack'].map((last) => [...FOUR_LINES, last, 'ls'])
    const BOX_OF_A_FOLDED_ONE = boxToRun(...FOUR_LINES, '⋯ (2 lines hidden)')
    const lines = (...all: string[]): unknown => toRun(all.join('\n'))
    const BOX_ANSWERED_BEFORE = [...boxToRun('touch one'), '● touch one']

    it.each([
      {
        box: 'a box of the lowest step names it, though a later one began to wait a hair before it',
        steps: [waits('10.0002', ONE), waits('10.0001', TWO)],
        screen: boxToRun('touch one'),
        shows: 0
      },
      {
        box: 'a box of the later step names it, though the time rule would say the other',
        steps: [waits('10.1', ONE), waits('10.2', TWO)],
        screen: boxToRun('touch two'),
        shows: 1
      },
      {
        box: 'a box for a file to read names the step that wants that file',
        steps: [waits('10.1', ONE), waits('10.2', toRead('/some/out/c.txt'))],
        screen: boxToRead('/some/out/c.txt'),
        shows: 1
      },
      {
        box: 'a long command wrapped over lines, in the middle of a word too, is still read',
        steps: [waits('10.1', ONE), waits('10.2', toRun(LONG))],
        screen: boxToRun(LONG.slice(0, 30), LONG.slice(30, 52), LONG.slice(52)),
        shows: 1
      },
      {
        box: 'only the last box counts, not what stands above it',
        steps: [waits('10.1', ONE), waits('10.2', TWO)],
        screen: [...BOX_ANSWERED_BEFORE, ...boxToRun('touch two')],
        shows: 1
      },
      {
        box: 'a box whose command starts with another waiting command names the whole one, though the short one began to wait first',
        steps: [waits('10.1', ONE), waits('10.2', toRun('touch one two'))],
        screen: boxToRun('touch one two'),
        shows: 1
      },
      {
        box: 'a box whose whole command another waiting command starts with names the short one, though the long one began to wait first',
        steps: [waits('10.2', ONE), waits('10.1', toRun('touch one two'))],
        screen: boxToRun('touch one'),
        shows: 0
      },
      {
        box: 'a box of a long path names the file with that path, though one with the start of it began to wait first',
        steps: [waits('10.1', toRead('/out/a.txt')), waits('10.2', toRead('/out/a.txt.bak'))],
        screen: boxToRead('/out/a.txt.bak'),
        shows: 1
      },
      {
        box: 'a box of a short path names the file with that path, though a longer one that starts with it began to wait first',
        steps: [waits('10.2', toRead('/out/a.txt')), waits('10.1', toRead('/out/a.txt.bak'))],
        screen: boxToRead('/out/a.txt'),
        shows: 0
      },
      {
        box: 'a box of agy 1.6.7, which writes characters nobody can see as escapes, names the command that holds them',
        steps: [
          waits(
            '10.2',
            toRun("printf\t'a\\n\rb\x07\u200b\u202e\ufffd\u{e0001}c\u{1f600}'\r\ntouch one")
          ),
          waits('10.1', TWO)
        ],
        screen: boxToRun(
          String.raw`printf\t'a\n\rb\x07\u200b\u202e\ufffd\U000e0001c${'\u{1f600}'}'`,
          'touch one'
        ),
        shows: 0
      },
      {
        box: 'a box of agy 1.6.7 with no escape in it names the command it draws, not one that differs only by a character nobody can see and began to wait first',
        steps: [waits('10.2', toRun('touch a')), waits('10.1', toRun('touch\u200b a'))],
        screen: boxToRun('touch a'),
        shows: 0
      },
      {
        box: 'a box of agy 1.6.6, which draws a tab as spaces and leaves out characters nobody can see, names the command that holds them',
        steps: [waits('10.2', toRun("printf\t'a\x01b\u00adc\u200bd' > two")), waits('10.1', TWO)],
        screen: boxToRun("printf    'abcd' > two"),
        shows: 0
      },
      {
        box: 'a box that draws only the first four lines of a longer command names that command',
        steps: [waits('10.2', lines(...FOLDED[0])), waits('10.1', TWO)],
        screen: BOX_OF_A_FOLDED_ONE,
        shows: 0
      },
      {
        box: 'a box that hides lines names neither a command of just the four lines it draws, nor one whose fourth line only starts like the one it draws',
        steps: [
          waits('10.3', lines(...FOLDED[0])),
          waits('10.1', lines(...FOUR_LINES)),
          waits('10.2', lines(...FOUR_LINES.slice(0, 3), 'touch ab', 'npm run build', 'ls'))
        ],
        screen: BOX_OF_A_FOLDED_ONE,
        shows: 0
      }
    ])('$box', async ({ steps, screen, shows }) => {
      trajectory = { trajectoryId: 't1', steps }
      expect((await api().pending('c1', [], async () => screen))?.stepIndex).toBe(shows)
    })

    it.each([
      {
        box: 'a screen with no box, only words agy wrote',
        steps: [waits('10.1', ONE), waits('10.2', TWO)],
        screen: ['● I will run touch two', '? for shortcuts'],
        turnOf: 0,
        looks: 2
      },
      {
        box: 'a box of a command that waits twice',
        steps: [waits('10.2', ONE), waits('10.1', ONE)],
        screen: boxToRun('touch one'),
        turnOf: 1,
        looks: 1
      },
      {
        box: 'a box whose command may be the start of a longer waiting one, cut short',
        steps: [waits('10.2', ONE), waits('10.1', toRun('touch one two'))],
        screen: boxToRun('touch one …'),
        turnOf: 1,
        looks: 1
      },
      {
        box: 'a box of something that no longer waits',
        steps: [waits('10.2', ONE), waits('10.1', TWO)],
        screen: boxToRun('touch three'),
        turnOf: 1,
        looks: 1
      },
      {
        box: 'a box that hides lines, of two commands that both begin with the lines it draws',
        steps: [waits('10.2', lines(...FOLDED[0])), waits('10.1', lines(...FOLDED[1]))],
        screen: BOX_OF_A_FOLDED_ONE,
        turnOf: 1,
        looks: 1
      }
    ])(
      '$box decides nothing: the ask is the one whose turn it is, and only a screen with no box is looked at a second time',
      async ({ steps, screen, turnOf, looks }) => {
        const readScreen = vi.fn(async () => screen)
        trajectory = { trajectoryId: 't1', steps }
        expect((await api().pending('c1', [], readScreen))?.stepIndex).toBe(turnOf)
        expect(readScreen).toHaveBeenCalledTimes(looks)
      }
    )

    it('a box not drawn yet at the first look, and there at the second, names the step it shows', async () => {
      const readScreen = vi
        .fn(async (): Promise<string[] | undefined> => boxToRun('touch two'))
        .mockResolvedValueOnce(['● I will run both', '? for shortcuts'])
      trajectory = { trajectoryId: 't1', steps: [waits('10.1', ONE), waits('10.2', TWO)] }
      expect((await api().pending('c1', [], readScreen))?.command).toBe('touch two')
    })

    it('the screen is not read while only one step waits', async () => {
      const readScreen = vi.fn(async () => boxToRun('touch two'))
      trajectory = { trajectoryId: 't1', steps: [neverAsked(), waits('10', ONE)] }
      expect((await api().pending('c1', [], readScreen))?.command).toBe('touch one')
      expect(readScreen).not.toHaveBeenCalled()
    })
  })

  // AGY§10 AGY§16
  it("reads a subagent's ask, from the subagent's own conversation, only while the main conversation has none; a subagent agy cannot read hides no other's ask, and a main conversation agy cannot read is a failed read, not no ask", async () => {
    trajectories = {
      main: { trajectoryId: 't-main', steps: [neverAsked(), waits('30', toRun('from the main'))] },
      idle: { trajectoryId: 't-idle', steps: [neverAsked()] },
      busy: { trajectoryId: 't-busy', steps: [waits('10', toRun('from the subagent'))] }
    }
    const subagents = ['unknown-to-agy', 'idle', 'busy']
    expect(await api().pending('main', subagents, noScreen)).toMatchObject({
      conversationId: 'main',
      command: 'from the main'
    })
    trajectories.main = { trajectoryId: 't-main', steps: [neverAsked()] }
    expect(await api().pending('main', subagents, noScreen)).toEqual({
      conversationId: 'busy',
      trajectoryId: 't-busy',
      stepIndex: 0,
      waitingSince: expect.stringContaining('05:43:10'),
      shownAt: momentOf('10'),
      command: 'from the subagent'
    })
    delete trajectories.main
    await expect(api().pending('main', subagents, noScreen)).rejects.toThrow('500')
  })

  it('answers an approval with allow or deny, a deny carrying the owner’s words when there are some, and each question of an ask with the picked option id or the owner’s own words, for the step that waits in the conversation that asked', async () => {
    const ask: PendingInteraction = {
      conversationId: 'c7',
      trajectoryId: 't1',
      stepIndex: 4,
      waitingSince: '',
      shownAt: 0
    }
    const questions = [
      {
        question: 'Which fruit?',
        options: [
          { id: 'a', text: 'Apple' },
          { id: 'b', text: 'Banana' }
        ]
      },
      { question: 'Which size?', options: [{ id: 's', text: 'Small' }] }
    ]
    const answers = [{ pick: 2 }, { words: 'Medium, please' }]
    await api().reply(ask, { permission: { allow: true } })
    await api().reply(ask, {
      permission: { allow: false, userDenyInstruction: 'use pnpm instead' }
    })
    await api().reply(ask, replyToQuestions({ ...ask, questions }, answers))
    const step = { trajectoryId: 't1', stepIndex: 4 }
    expect(sent('HandleCascadeUserInteraction')).toEqual([
      { cascadeId: 'c7', interaction: { ...step, permission: { allow: true } } },
      {
        cascadeId: 'c7',
        interaction: {
          ...step,
          permission: { allow: false, userDenyInstruction: 'use pnpm instead' }
        }
      },
      {
        cascadeId: 'c7',
        interaction: {
          ...step,
          askQuestion: {
            responses: [
              { question: 'Which fruit?', selectedOptionIds: ['b'] },
              { question: 'Which size?', writeInResponse: 'Medium, please' }
            ]
          }
        }
      }
    ])
  })

  it('reads each message of the state stream, also one split across packets, and skips the end-of-stream frame', async () => {
    const frame = (flags: number, value: unknown): Buffer => {
      const body = Buffer.from(JSON.stringify(value))
      const head = Buffer.alloc(5)
      head.writeUInt8(flags, 0)
      head.writeUInt32BE(body.length, 1)
      return Buffer.concat([head, body])
    }
    stream = (res) => {
      res.writeHead(200, { 'content-type': 'application/connect+json' })
      const first = frame(0, { activeHook: { hookName: 'context_summary' } })
      res.write(first.subarray(0, 7))
      setTimeout(() => {
        res.write(Buffer.concat([first.subarray(7), frame(0, { status: 'IDLE' })]))
        res.end(frame(2, { error: 'eos' }))
      }, 20)
    }
    const got: Record<string, unknown>[] = []
    const live = api().streamState('c1', (m) => got.push(m))
    await vi.waitFor(() => expect(got).toHaveLength(2))
    live.close()
    expect(sent('StreamAgentStateUpdates')).toEqual([{ conversationId: 'c1' }])
    expect(got.map((m) => agentStateUpdate(m).activeHook)).toEqual(['context_summary', undefined])
    expect(got[1]).toEqual({ status: 'IDLE' })
  })

  it('preserves full TaskSnapshot metadata from ListBackgroundTasks and unwraps StreamAgentStateUpdates', async () => {
    backgroundTasksReply = {
      tasks: [
        {
          conversationId: 'c1',
          task: {
            taskId: 'c1/task-2',
            toolName: 'run_command',
            toolSummary: 'Dev server',
            description: 'npm run dev',
            isDaemon: true,
            startTime: '2026-11-18T00:00:00Z',
            stepIndex: 2,
            logUri: 'file:///tmp/task-2.log'
          }
        },
        {
          conversationId: 'c1',
          task: {
            taskId: 'c1/task-4',
            toolName: 'schedule',
            description: 'Timer: 30s',
            stepIndex: 4
          }
        }
      ]
    }
    expect(await api().backgroundTasks('c1')).toEqual([
      {
        taskId: 'c1/task-2',
        conversationId: 'c1',
        toolName: 'run_command',
        toolSummary: 'Dev server',
        description: 'npm run dev',
        isDaemon: true,
        startTime: Date.parse('2026-11-18T00:00:00Z'),
        stepIndex: 2,
        logUri: 'file:///tmp/task-2.log'
      },
      {
        taskId: 'c1/task-4',
        conversationId: 'c1',
        toolName: 'schedule',
        description: 'Timer: 30s',
        stepIndex: 4
      }
    ])
    expect(
      agentStateUpdate({
        update: {
          conversationId: 'c1',
          status: 'CASCADE_RUN_STATUS_IDLE',
          activeHook: { hookName: 'context_summary' },
          backgroundTasksUpdate: {
            totalLength: 1,
            backgroundTasks: [
              {
                taskSnapshot: {
                  taskId: 'c1/task-2',
                  toolName: 'run_command',
                  description: 'npm run dev',
                  isDaemon: true
                }
              }
            ]
          }
        }
      })
    ).toEqual({
      conversationId: 'c1',
      status: 'CASCADE_RUN_STATUS_IDLE',
      activeHook: 'context_summary',
      backgroundTasksTotal: 1,
      backgroundTasks: [
        {
          taskId: 'c1/task-2',
          conversationId: 'c1',
          toolName: 'run_command',
          description: 'npm run dev',
          isDaemon: true
        }
      ]
    })
    expect(
      agentStateUpdate({
        update: {
          conversationId: 'c1',
          status: 'CASCADE_RUN_STATUS_IDLE',
          fullyIdle: true,
          backgroundTasksUpdate: {}
        }
      })
    ).toEqual({
      conversationId: 'c1',
      status: 'CASCADE_RUN_STATUS_IDLE',
      fullyIdle: true,
      backgroundTasksTotal: 0,
      backgroundTasks: []
    })
  })

  it('fails when the process serves no API, saying it listens on no TCP port', async () => {
    const gone = spawnSync('/usr/bin/true').pid
    await expect(new AgyApi({ pid: gone }, TOKEN).pending('c1', [], noScreen)).rejects.toThrow(
      new RegExp(`not found.*${gone}.*no TCP port`)
    )
  })

  it("fails naming each port the process listens on with that port's own answer when none takes the call, and never says the CSRF token", async () => {
    const wrong = 'csrf-wrong-456'
    const said = await new AgyApi({ pid: process.pid }, wrong).pending('c1', [], noScreen).then(
      () => 'answered',
      (error: Error) => error.message
    )
    const https = (httpsPort.address() as AddressInfo).port
    const agy = (apiPort.address() as AddressInfo).port
    expect(said).toMatch(new RegExp(`\\b${https}\\b.*\\b400\\b`))
    expect(said).toMatch(new RegExp(`\\b${agy}\\b.*\\b401\\b`))
    expect(said).not.toContain(wrong)
  })

  it("fails with lsof's own words when lsof cannot list the process's ports, not as a process with no port", async () => {
    const broken = spawnSync('/usr/bin/true').pid
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-api-lsof-'))
    fs.writeFileSync(
      path.join(bin, 'lsof'),
      `#!/bin/sh\ncase "$*" in *" -p ${broken} "*) echo 'lsof: status error on /dev/kmem' >&2; exit 2 ;; esac\nexec /usr/sbin/lsof "$@"\n`,
      { mode: 0o755 }
    )
    const path0 = process.env.PATH
    process.env.PATH = `${bin}:${path0}`
    try {
      const said = await new AgyApi({ pid: broken }, TOKEN).pending('c1', [], noScreen).then(
        () => 'answered',
        (error: Error) => error.message
      )
      expect(said).toMatch(/not found/)
      expect(said).toContain('status error on /dev/kmem')
      expect(said).not.toMatch(/no TCP port/)
    } finally {
      process.env.PATH = path0
      fs.rmSync(bin, { recursive: true, force: true })
    }
  })
})
