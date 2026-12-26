import fs from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import os from 'os'
import path from 'path'
import { spawnSync } from 'child_process'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgyApi, agentStateUpdate, type PendingInteraction } from '../../src/agents/agy/main/agyApi'
import { hasUnreadUserMessage } from '../../src/agents/agy/main/agyStore'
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
      calls.push({ method, token, body: JSON.parse(raw.toString('utf8')) })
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
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        method === 'GetCascadeTrajectory'
          ? JSON.stringify({ trajectory })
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
  backgroundTasksReply = {}
  takesSendsWithoutAnswering = false
  hangsUpOnSends = false
  wholeAnswers = undefined
  onceAsked = () => {}
  stream = (res) => res.end()
})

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
    await api().pending('c1')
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

  it('reads a waiting step as a command, a file or a question, and a conversation with nothing waiting as no ask', async () => {
    trajectory = waiting({ permission: { resource: { action: 'command', target: 'ls -la' } } })
    expect(await api().pending('c1')).toEqual({
      trajectoryId: 't1',
      stepIndex: 1,
      kind: 'command',
      target: 'ls -la'
    })
    trajectory = waiting({ permission: { resource: { action: 'write_file', target: '/w/a.md' } } })
    expect(await api().pending('c1')).toMatchObject({ kind: 'file', target: '/w/a.md' })
    expect((await api().pending('c1'))?.read).toBeUndefined()
    // AGY§26
    trajectory = waiting({ permission: { resource: { action: 'read_file', target: '/o/b.md' } } })
    expect(await api().pending('c1')).toMatchObject({ kind: 'file', target: '/o/b.md', read: true })
    trajectory = waiting({
      askQuestion: {
        questions: [
          {
            question: 'Which fruit?',
            options: [
              { id: '1', text: 'Apple' },
              { id: '2', text: 'Banana' }
            ]
          }
        ]
      }
    })
    expect(await api().pending('c1')).toEqual({
      trajectoryId: 't1',
      stepIndex: 1,
      kind: 'question',
      questions: [
        {
          question: 'Which fruit?',
          options: [
            { id: '1', text: 'Apple' },
            { id: '2', text: 'Banana' }
          ]
        }
      ]
    })
    trajectory = { trajectoryId: 't1', steps: [{ status: 'CORTEX_STEP_STATUS_DONE' }] }
    expect(await api().pending('c1')).toBeUndefined()
  })

  it('answers an approval with allow or deny, a deny carrying the owner’s words when there are some, and each question of an ask with the picked option id or the owner’s own words, for the step that waits', async () => {
    const ask: PendingInteraction = {
      trajectoryId: 't1',
      stepIndex: 4,
      kind: 'question',
      questions: [
        {
          question: 'Which fruit?',
          options: [
            { id: 'a', text: 'Apple' },
            { id: 'b', text: 'Banana' }
          ]
        },
        { question: 'Which size?', options: [{ id: 's', text: 'Small' }] }
      ]
    }
    await api().allow('c1', { ...ask, kind: 'command' }, false, undefined)
    await api().allow('c1', { ...ask, kind: 'command' }, false, 'use pnpm instead')
    await api().answer('c1', ask, [{ pick: 2 }, { words: 'Medium, please' }])
    expect(sent('HandleCascadeUserInteraction')).toEqual([
      {
        cascadeId: 'c1',
        interaction: { trajectoryId: 't1', stepIndex: 4, permission: { allow: false } }
      },
      {
        cascadeId: 'c1',
        interaction: {
          trajectoryId: 't1',
          stepIndex: 4,
          permission: { allow: false, userDenyInstruction: 'use pnpm instead' }
        }
      },
      {
        cascadeId: 'c1',
        interaction: {
          trajectoryId: 't1',
          stepIndex: 4,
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
    await expect(new AgyApi({ pid: gone }, TOKEN).pending('c1')).rejects.toThrow(
      new RegExp(`not found.*${gone}.*no TCP port`)
    )
  })

  it("fails naming each port the process listens on with that port's own answer when none takes the call, and never says the CSRF token", async () => {
    const wrong = 'csrf-wrong-456'
    const said = await new AgyApi({ pid: process.pid }, wrong).pending('c1').then(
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
      const said = await new AgyApi({ pid: broken }, TOKEN).pending('c1').then(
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
