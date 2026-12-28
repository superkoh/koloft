import fs from 'fs'
import http from 'http'
import type { Socket } from 'net'
import os from 'os'
import path from 'path'
import { envOutsideATab } from './helpers/envOutsideATab'
import { tempFolderGoneAfterTheTest } from './helpers/tempFolder'
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  asTheScreenSentIt,
  FAKE_CODEX,
  LONGER_THAN_ANY_OTHER_ANSWER_MS,
  NOTICED_BY_ITSELF_WITHIN_MS,
  stops,
  useCodexMachines,
  type Frame
} from './helpers/codexOnAMachine'
import {
  MachineCodexUpstream,
  type MachineUpstreamOptions,
  type ServerStartedAgain
} from '../../src/agents/codex/main/codexMachine'
import {
  DEFAULT_MAX_FRAME,
  type TurnOfAReplacedServer
} from '../../src/agents/codex/main/codexTransport'

const PLUGIN_LIST_PAST_32_MB = 33 * 1024 * 1024
const A_WRITE_LANDS_IN_THE_STOPPED_LINE_MS = 200
const TYPED_AFTER_THE_NEW_LINE = { id: 99, method: 'thread/loaded/list', params: {} }
const A_LINE_THAT_ENDS_A_WHILE_AFTER_ITS_SOCKET = `const net = require('net')
const fs = require('fs')
const [sock, lingerMs] = process.argv.slice(1)
const s = net.connect(sock)
process.stdin.on('data', (d) => { if (!s.destroyed) s.write(d) })
s.on('data', (d) => fs.writeSync(1, d))
s.on('error', () => {})
s.on('close', () => {
  fs.closeSync(1)
  setTimeout(() => process.exit(0), Number(lingerMs))
})`

async function machineServer(): Promise<{
  sock: string
  got: Frame[]
  send(frame: Frame): void
  close(): void
}> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcm-'))
  const sock = path.join(dir, 's.sock')
  const got: Frame[] = []
  let peer: WebSocket | undefined
  const server = http.createServer()
  const wss = new WebSocketServer({ server })
  wss.on('connection', (ws) => {
    peer = ws
    ws.on('message', (data) => got.push(JSON.parse(String(data)) as Frame))
  })
  await new Promise<void>((resolve) => server.listen(sock, resolve))
  return {
    sock,
    got,
    send: (frame) => peer!.send(JSON.stringify(frame)),
    close: () => {
      wss.close()
      server.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
}

const noServerDiesHere = (): never => {
  throw new Error('no app-server died, yet Koloft replaced one')
}

useCodexMachines()

describe('MachineCodexUpstream: the relay between a Codex TUI on this Mac and its app-server on a machine', () => {
  // ADR-0039 CODEX§16
  it("signs the server in with the Mac account's token once the TUI says initialized, holds the TUI's frames until that login completes, answers a token refresh itself, and runs the TUI's command in the machine's folder", async () => {
    const machine = await machineServer()
    const home = tempFolderGoneAfterTheTest('kcm-home-')
    const toTui: Frame[] = []
    const upstream = new MachineCodexUpstream(
      {
        connect: () =>
          spawn(process.execPath, [FAKE_CODEX, 'app-server', 'proxy', '--sock', machine.sock], {
            stdio: 'pipe',
            env: { ...envOutsideATab(), HOME: home, CODEX_HOME: home }
          }),
        login: {
          params: async () => ({
            type: 'chatgptAuthTokens',
            accessToken: 'mac-token-1',
            chatgptAccountId: 'acct'
          }),
          refreshed: async (stale) => ({
            accessToken: stale === 'mac-token-1' ? 'mac-token-2' : 'wrong',
            chatgptAccountId: 'acct',
            chatgptPlanType: null
          })
        },
        macCwd: '/Users/someone',
        machineCwd: () => '/home/someone/proj',
        threadOnScreen: () => undefined,
        newThreadsRunWith: {},
        beforeAThreadOpens: asTheScreenSentIt,
        rejoined: () => {},
        stopServer: async () => {},
        startServerAgain: noServerDiesHere,
        maxFrameBytes: 1 << 20,
        report: () => {}
      },
      ({ parse }) => toTui.push(parse()),
      (error) => {
        throw error
      },
      noServerDiesHere
    )
    stops.push(() => upstream.stop(), machine.close)
    const methodsGot = (): unknown[] => machine.got.map((f) => f.method ?? f.id)

    upstream.write(JSON.stringify({ id: 1, method: 'initialize', params: {} }))
    await vi.waitFor(() => expect(methodsGot()).toEqual(['initialize']))
    upstream.write(JSON.stringify({ method: 'initialized' }))
    upstream.write(JSON.stringify({ id: 2, method: 'thread/start', params: {} }))
    await vi.waitFor(() =>
      expect(machine.got.at(-1)).toMatchObject({
        method: 'account/login/start',
        params: { type: 'chatgptAuthTokens', accessToken: 'mac-token-1', chatgptAccountId: 'acct' }
      })
    )
    const loginId = machine.got.at(-1)!.id
    machine.send({ id: loginId, result: {} })
    await new Promise((r) => setTimeout(r, 200))
    expect(methodsGot()).toEqual(['initialize', 'initialized', 'account/login/start'])

    machine.send({ method: 'account/login/completed', params: { success: true } })
    await vi.waitFor(() => expect(methodsGot().at(-1)).toBe('thread/start'))
    expect(toTui.map((f) => f.method ?? f.id)).toEqual(['account/login/completed'])

    machine.send({ id: 7, method: 'account/chatgptAuthTokens/refresh', params: {} })
    await vi.waitFor(() =>
      expect(machine.got.at(-1)).toEqual({
        id: 7,
        result: { accessToken: 'mac-token-2', chatgptAccountId: 'acct', chatgptPlanType: null }
      })
    )

    upstream.write(
      JSON.stringify({
        id: 3,
        method: 'command/exec',
        params: { command: ['git', 'branch', '--show-current'], cwd: '/Users/someone' }
      })
    )
    await vi.waitFor(() =>
      expect(machine.got.at(-1)).toMatchObject({
        method: 'command/exec',
        params: { cwd: '/home/someone/proj' }
      })
    )
    expect(toTui.map((f) => f.method ?? f.id)).toEqual(['account/login/completed'])
  })

  // CODEX§1
  it('hands the TUI a reply past 32 MB from the machine whole, as the plugin list a signed-in TUI asks for (24 MB and growing) would be, without dropping the line', async () => {
    const machine = await machineServer()
    const home = tempFolderGoneAfterTheTest('kcm-home-')
    const toTui: Frame[] = []
    const errors: Error[] = []
    let lines = 0
    const upstream = new MachineCodexUpstream(
      {
        connect: () => {
          lines++
          return spawn(
            process.execPath,
            [FAKE_CODEX, 'app-server', 'proxy', '--sock', machine.sock],
            {
              stdio: 'pipe',
              env: { ...envOutsideATab(), HOME: home, CODEX_HOME: home }
            }
          )
        },
        login: { params: async () => undefined, refreshed: async () => ({}) },
        macCwd: '/Users/someone',
        machineCwd: () => '/home/someone/proj',
        threadOnScreen: () => undefined,
        newThreadsRunWith: {},
        beforeAThreadOpens: asTheScreenSentIt,
        rejoined: () => {},
        stopServer: async () => {},
        startServerAgain: noServerDiesHere,
        maxFrameBytes: DEFAULT_MAX_FRAME,
        report: () => {}
      },
      ({ parse }) => toTui.push(parse()),
      (error) => errors.push(error),
      noServerDiesHere
    )
    stops.push(() => upstream.stop(), machine.close)

    upstream.write(JSON.stringify({ id: 1, method: 'initialize', params: {} }))
    await vi.waitFor(() => expect(machine.got.map((f) => f.method)).toEqual(['initialize']))
    machine.send({ id: 1, result: { pad: 'x'.repeat(PLUGIN_LIST_PAST_32_MB) } })
    await vi.waitFor(() => expect(toTui).toHaveLength(1), { timeout: 20_000 })
    expect((toTui[0].result as { pad: string }).pad).toHaveLength(PLUGIN_LIST_PAST_32_MB)
    expect(lines).toBe(1)
    expect(errors).toEqual([])
  }, 30_000)

  async function typeWhileTheLineDies(
    reached: string[],
    typed: string[],
    more: Partial<MachineUpstreamOptions> = {}
  ): Promise<{
    answerResumeThenType(reply: Frame): void
    afterTheDrop(): Frame[]
    prompt(clientId: string): Frame
    machineSends(frame: Frame): void
  }> {
    const machine = await machineServer()
    const home = tempFolderGoneAfterTheTest('kcm-home-')
    let line: ChildProcessWithoutNullStreams | undefined
    const upstream = new MachineCodexUpstream(
      {
        connect: () =>
          (line = spawn(
            process.execPath,
            [FAKE_CODEX, 'app-server', 'proxy', '--sock', machine.sock],
            { stdio: 'pipe', env: { ...envOutsideATab(), HOME: home, CODEX_HOME: home } }
          )),
        login: { params: async () => undefined, refreshed: async () => ({}) },
        macCwd: '/Users/someone',
        machineCwd: () => '/home/someone/proj',
        threadOnScreen: () => 'thread-1',
        newThreadsRunWith: {},
        beforeAThreadOpens: asTheScreenSentIt,
        rejoined: () => {},
        stopServer: async () => {},
        startServerAgain: noServerDiesHere,
        maxFrameBytes: 1 << 20,
        report: () => {},
        ...more
      },
      () => {},
      (error) => {
        throw error
      },
      noServerDiesHere
    )
    stops.push(
      () => upstream.stop(),
      machine.close,
      () => void line?.kill('SIGKILL')
    )
    const prompts = new Map<string, Frame>()
    const write = (clientId: string): void => {
      const frame = {
        id: prompts.size + 2,
        method: prompts.size ? 'turn/steer' : 'turn/start',
        params: { threadId: 'thread-1', clientUserMessageId: clientId, input: [] }
      }
      prompts.set(clientId, frame)
      upstream.write(JSON.stringify(frame))
    }
    const lastGot = (): Frame | undefined => machine.got.at(-1)

    upstream.write(JSON.stringify({ id: 1, method: 'initialize', params: {} }))
    await vi.waitFor(() => expect(lastGot()?.method).toBe('initialize'))
    upstream.write(JSON.stringify({ method: 'initialized' }))
    reached.forEach(write)
    await vi.waitFor(() => expect(machine.got).toHaveLength(2 + reached.length))

    process.kill(line!.pid!, 'SIGSTOP')
    typed.forEach(write)
    await new Promise((r) => setTimeout(r, A_WRITE_LANDS_IN_THE_STOPPED_LINE_MS))
    const sentBeforeTheDrop = machine.got.length
    process.kill(line!.pid!, 'SIGKILL')

    await vi.waitFor(() => expect(lastGot()?.method).toBe('initialize'), { timeout: 5000 })
    machine.send({ id: lastGot()!.id, result: {} })
    await vi.waitFor(() => expect(lastGot()?.method).toBe('thread/resume'))
    const resumeId = lastGot()!.id
    return {
      answerResumeThenType: (reply) => {
        machine.send({ id: resumeId, ...reply })
        upstream.write(JSON.stringify(TYPED_AFTER_THE_NEW_LINE))
      },
      afterTheDrop: () => machine.got.slice(sentBeforeTheDrop),
      prompt: (clientId) => prompts.get(clientId)!,
      machineSends: (frame) => machine.send(frame)
    }
  }

  const rejoinedThen = (...frames: Frame[]): unknown[] => [
    expect.objectContaining({ method: 'initialize' }),
    { method: 'initialized' },
    expect.objectContaining({
      method: 'thread/resume',
      params: expect.objectContaining({ threadId: 'thread-1' })
    }),
    ...frames,
    TYPED_AFTER_THE_NEW_LINE
  ]

  // CODEX§16
  it('sends again, over the new line and before what the screen typed after it, a prompt typed while the old ssh line was dying, and not one the resumed thread already holds', async () => {
    const drop = await typeWhileTheLineDies(['reached-the-machine'], ['typed-into-the-dying-line'])
    drop.answerResumeThenType({
      result: { thread: { turns: [{ items: [{ clientId: 'reached-the-machine' }] }] } }
    })
    await vi.waitFor(() => expect(drop.afterTheDrop()).toHaveLength(5))
    expect(drop.afterTheDrop()).toEqual(rejoinedThen(drop.prompt('typed-into-the-dying-line')))
  }, 15_000)

  // CODEX§16
  it('sends again a prompt typed into a dying line on a thread with no turn yet, whose resume the machine refuses for having no rollout, and resumes the thread once that turn starts, so its frames reach the screen', async () => {
    const drop = await typeWhileTheLineDies([], ['first-prompt'])
    drop.answerResumeThenType({
      error: { code: -32600, message: 'no rollout found for thread id thread-1' }
    })
    await vi.waitFor(() => expect(drop.afterTheDrop()).toHaveLength(5))
    expect(drop.afterTheDrop()).toEqual(rejoinedThen(drop.prompt('first-prompt')))
    drop.machineSends({ id: drop.prompt('first-prompt').id, result: { turn: {} } })
    await vi.waitFor(() => expect(drop.afterTheDrop()).toHaveLength(6))
    expect(drop.afterTheDrop()[5]).toMatchObject({
      method: 'thread/resume',
      params: { threadId: 'thread-1' }
    })
  }, 15_000)

  // CODEX§16
  it('does not send again a prompt the machine answered, though the resumed thread does not hold it', async () => {
    const drop = await typeWhileTheLineDies(['answered-before-the-drop'], [])
    drop.machineSends({ id: drop.prompt('answered-before-the-drop').id, result: { turn: {} } })
    drop.answerResumeThenType({ result: { thread: { turns: [] } } })
    await vi.waitFor(() => expect(drop.afterTheDrop()).toHaveLength(4))
    expect(drop.afterTheDrop()).toEqual(rejoinedThen())
  }, 15_000)

  // CODEX§16
  it('does not send a prompt again when the resume fails for any other reason, as the machine may already hold it', async () => {
    const drop = await typeWhileTheLineDies([], ['maybe-arrived'])
    drop.answerResumeThenType({ error: { code: -32603, message: 'internal error' } })
    await vi.waitFor(() => expect(drop.afterTheDrop()).toHaveLength(4))
    expect(drop.afterTheDrop()).toEqual(rejoinedThen())
  }, 15_000)

  // CODEX§21
  it('resumes the conversation on screen, not the one the machine started last, and only then says the line is back, so what else runs there is looked for after it', async () => {
    let askedBeforeItSaidSo: Frame[] | undefined
    const drop = await typeWhileTheLineDies([], [], {
      threadOnScreen: () => 'gone-back-to',
      rejoined: () => (askedBeforeItSaidSo = drop.afterTheDrop())
    })
    expect(drop.afterTheDrop().at(-1)).toMatchObject({
      method: 'thread/resume',
      params: { threadId: 'gone-back-to' }
    })
    expect(askedBeforeItSaidSo).toBeUndefined()
    drop.answerResumeThenType({ result: { thread: { turns: [] } } })
    await vi.waitFor(() => expect(askedBeforeItSaidSo).toBeDefined())
  }, 15_000)

  // CODEX§16 CODEX§17 CODEX§20
  it("asks, when it resumes the person's chat by itself after the line dropped, for the skills' descriptions and the model's question tool, as a new app-server gives the chat only the features that request carries", async () => {
    const drop = await typeWhileTheLineDies([], [])
    expect(drop.afterTheDrop().at(-1)).toMatchObject({
      method: 'thread/resume',
      params: {
        threadId: 'thread-1',
        config: {
          features: { omit_skill_descriptions: false, default_mode_request_user_input: true }
        }
      }
    })
  }, 15_000)

  interface ListeningServer {
    got: Frame[]
    dropsItsClients(): void
    gone(): void
  }

  type AnswersAResume = (id: unknown, sayInOneChunk: (...frames: Frame[]) => void) => void

  const opened = (id: unknown, threadId: string, status: 'active' | 'idle'): Frame => ({
    id,
    result: { thread: { id: threadId, status: { type: status }, turns: [] } }
  })

  async function listenAt(
    sock: string,
    { goneAt, answersAResume }: { goneAt?: string; answersAResume?: AnswersAResume } = {}
  ): Promise<ListeningServer> {
    const got: Frame[] = []
    const server = http.createServer()
    const wss = new WebSocketServer({ server })
    const dropsItsClients = (): void => {
      for (const client of wss.clients) client.terminate()
    }
    const gone = (): void => {
      dropsItsClients()
      wss.close()
      server.close()
      fs.rmSync(sock, { force: true })
    }
    const inOneChunk =
      (ws: WebSocket, socket: Socket) =>
      (...frames: Frame[]): void => {
        socket.cork()
        for (const frame of frames) ws.send(JSON.stringify(frame))
        socket.uncork()
      }
    wss.on('connection', (ws, { socket }) =>
      ws.on('message', (data) => {
        const frame = JSON.parse(String(data)) as Frame
        got.push(frame)
        if (goneAt && frame.method === goneAt) return gone()
        if (answersAResume && frame.method === 'thread/resume')
          return answersAResume(frame.id, inOneChunk(ws, socket))
        if (frame.id !== undefined && frame.method)
          ws.send(JSON.stringify({ id: frame.id, result: {} }))
      })
    )
    await new Promise<void>((resolve) => server.listen(sock, resolve))
    stops.push(gone)
    return { got, dropsItsClients, gone }
  }

  const aFakeCodexProxyTo =
    (home: string) =>
    (sock: string): ChildProcessWithoutNullStreams =>
      spawn(process.execPath, [FAKE_CODEX, 'app-server', 'proxy', '--sock', sock], {
        stdio: 'pipe',
        env: { ...envOutsideATab(), HOME: home, CODEX_HOME: home }
      })

  interface ARelay {
    startedAgain: () => number
    lines: () => ChildProcessWithoutNullStreams[]
    errors: Error[]
    replaced: TurnOfAReplacedServer[]
    toTui: Frame[]
    sock: string
    first: ListeningServer
    write(frame: Frame): void
  }

  // CODEX§34
  const pingsComeWithoutTheirWait = (): void => {
    const everyWhile = setInterval
    const stopIt = clearInterval
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const running = everyWhile(() => vi.advanceTimersByTime(NOTICED_BY_ITSELF_WITHIN_MS), 200)
    stops.push(() => {
      stopIt(running)
      vi.useRealTimers()
    })
  }

  async function aRelayToAServerOnTheMachine({
    startServerAgain = noServerDiesHere,
    screenJoined = false,
    openThreadId,
    answersAResume,
    line,
    newThreadsRunWith = {},
    beforeAThreadOpens = asTheScreenSentIt
  }: {
    startServerAgain?: (sock: string) => Promise<ServerStartedAgain>
    screenJoined?: boolean
    openThreadId?: string
    answersAResume?: AnswersAResume
    line?: (sock: string) => ChildProcessWithoutNullStreams
    newThreadsRunWith?: MachineUpstreamOptions['newThreadsRunWith']
    beforeAThreadOpens?: MachineUpstreamOptions['beforeAThreadOpens']
  } = {}): Promise<ARelay> {
    pingsComeWithoutTheirWait()
    const sock = path.join(tempFolderGoneAfterTheTest('kcm-again-'), 's.sock')
    const opensALine = line ?? aFakeCodexProxyTo(tempFolderGoneAfterTheTest('kcm-home-'))
    const first = await listenAt(sock, { answersAResume })
    const errors: Error[] = []
    const replaced: TurnOfAReplacedServer[] = []
    const toTui: Frame[] = []
    const lines: ChildProcessWithoutNullStreams[] = []
    let startedAgain = 0
    const upstream = new MachineCodexUpstream(
      {
        connect: () => {
          const opened = opensALine(sock)
          lines.push(opened)
          stops.push(() => void opened.kill('SIGKILL'))
          return opened
        },
        login: { params: async () => undefined, refreshed: async () => ({}) },
        macCwd: '/Users/someone',
        machineCwd: () => '/home/someone/proj',
        threadOnScreen: () => openThreadId,
        newThreadsRunWith,
        beforeAThreadOpens,
        rejoined: () => {},
        stopServer: async () => {},
        startServerAgain: () => {
          startedAgain++
          return startServerAgain(sock)
        },
        maxFrameBytes: 1 << 20,
        report: () => {}
      },
      ({ parse }) => toTui.push(parse()),
      (error) => errors.push(error),
      (itsTurn) => replaced.push(itsTurn)
    )
    stops.push(() => upstream.stop())
    const handshake = screenJoined ? ['initialize', 'initialized'] : ['initialize']
    upstream.write(JSON.stringify({ id: 1, method: 'initialize', params: {} }))
    if (screenJoined) upstream.write(JSON.stringify({ method: 'initialized' }))
    await vi.waitFor(() => expect(first.got.map((f) => f.method)).toEqual(handshake))
    return {
      startedAgain: () => startedAgain,
      lines: () => lines,
      errors,
      replaced,
      toTui,
      sock,
      first,
      write: (frame) => upstream.write(JSON.stringify(frame))
    }
  }

  async function aTabWhoseServerTheKeeperStopped(
    startServerAgain: (sock: string) => Promise<ServerStartedAgain>,
    screenJoined = false,
    openThreadId?: string,
    newThreadsRunWith?: MachineUpstreamOptions['newThreadsRunWith']
  ): Promise<ARelay> {
    const tab = await aRelayToAServerOnTheMachine({
      startServerAgain,
      screenJoined,
      openThreadId,
      newThreadsRunWith
    })
    tab.first.gone()
    return tab
  }

  const SETTLED = { approval: 'on-request', approver: 'user', sandbox: 'read-only' } as const
  const NAMES_NO_PERMISSION = {
    approvalPolicy: null,
    approvalsReviewer: null,
    sandbox: null,
    permissions: null
  }
  const AS_A_NEW_TAB = {
    approvalPolicy: 'on-request',
    approvalsReviewer: 'user',
    sandbox: 'read-only',
    permissions: null
  }
  const PICKED_WITH_PERMISSIONS = {
    approvalPolicy: 'never',
    approvalsReviewer: 'auto_review',
    sandbox: null,
    permissions: ':danger-full-access'
  }
  const NAMED_BY_AN_OLDER_SCREEN = {
    approvalPolicy: 'never',
    approvalsReviewer: 'auto_review',
    sandbox: 'danger-full-access'
  }
  const TITLE_THREAD = { ...NAMES_NO_PERMISSION, ephemeral: true }

  // ADR-0065 CODEX§11
  it.each([
    [
      'gives the approval, who answers it and the sandbox a new tab there gets to every new conversation whose thread/start names none of them, the second /new of a resumed tab too',
      [
        ['thread/start', NAMES_NO_PERMISSION],
        ['thread/start', NAMES_NO_PERMISSION]
      ],
      [AS_A_NEW_TAB, AS_A_NEW_TAB]
    ],
    [
      'leaves a new conversation the permission the person picked with /permissions, and adds no sandbox beside it, as Codex refuses the two together',
      [['thread/start', PICKED_WITH_PERMISSIONS]],
      [PICKED_WITH_PERMISSIONS]
    ],
    [
      'leaves a new conversation the approval, who answers it and the sandbox Codex’s screen names, as an older Codex always does',
      [['thread/start', NAMED_BY_AN_OLDER_SCREEN]],
      [NAMED_BY_AN_OLDER_SCREEN]
    ],
    [
      'passes on the thread Codex names a conversation in, and a resumed conversation, as Codex’s screen sent them',
      [
        ['thread/start', TITLE_THREAD],
        ['thread/resume', { threadId: 'thread-1', ...NAMES_NO_PERMISSION }]
      ],
      [TITLE_THREAD, { threadId: 'thread-1', ...NAMES_NO_PERMISSION }]
    ]
  ] as [string, [string, Frame][], Frame[]][])('%s', async (_rule, typed, arrives) => {
    const tab = await aRelayToAServerOnTheMachine({
      newThreadsRunWith: SETTLED
    })
    const handshake = tab.first.got.length
    typed.forEach(([method, params], i) => tab.write({ id: i + 2, method, params }))
    await vi.waitFor(() => expect(tab.first.got).toHaveLength(handshake + typed.length))
    expect(tab.first.got.slice(handshake).map(({ params }) => params)).toEqual(arrives)
  })

  const sawTyped = (server: { got: Frame[] } | undefined): boolean =>
    !!server?.got.some((f) => f.id === TYPED_AFTER_THE_NEW_LINE.id)

  const A_RECONNECT_AND_ITS_START_MS = 8000
  const TWO_RECONNECTS_AND_THEIR_STARTS_MS = 15_000
  const A_SECOND_LINE_WOULD_HAVE_OPENED_MS = 1500
  const THE_SOCKET_CLOSE_REACHES_THE_MAC_MS = 400
  const THE_LINE_ENDS_AFTER_MS = 1500
  const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

  // ADR-0039
  it.each([
    ['had joined it', true],
    ['had not joined it yet, and says initialize again as it reconnects', false]
  ])(
    'a tab whose line to its server was open once, and whose server on the machine is gone when it reconnects, as when its keeper stopped it while the Mac slept, starts that server again, and the same screen, which %s, goes on talking to it',
    async (_screen, joined) => {
      let again: { got: Frame[] } | undefined
      const tab = await aTabWhoseServerTheKeeperStopped(async (sock) => {
        again = await listenAt(sock)
        return 'started'
      }, joined)
      await vi.waitFor(() => expect(tab.startedAgain()).toBe(1), {
        timeout: A_RECONNECT_AND_ITS_START_MS
      })
      if (!joined) tab.write({ id: 2, method: 'initialize', params: {} })
      tab.write(TYPED_AFTER_THE_NEW_LINE)
      await vi.waitFor(
        () =>
          expect(again?.got).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ method: 'initialize' }),
              TYPED_AFTER_THE_NEW_LINE
            ])
          ),
        { timeout: A_RECONNECT_AND_ITS_START_MS }
      )
      expect(tab.startedAgain()).toBe(1)
      expect(tab.errors).toEqual([])
    },
    15_000
  )

  // ADR-0039
  it('while its server is being started again, holds what the screen types and sends it over the one new line once that is up, opening no other line meanwhile', async () => {
    let bringItUp = async (): Promise<void> => {}
    let again: ListeningServer | undefined
    const tab = await aTabWhoseServerTheKeeperStopped(
      (sock) =>
        new Promise((started) => {
          bringItUp = async () => {
            again = await listenAt(sock)
            started('started')
          }
        }),
      true
    )
    await vi.waitFor(() => expect(tab.startedAgain()).toBe(1), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    const linesWhileItStarts = tab.lines().length
    expect(() => tab.write(TYPED_AFTER_THE_NEW_LINE)).not.toThrow()
    await pause(A_SECOND_LINE_WOULD_HAVE_OPENED_MS)
    expect(tab.lines()).toHaveLength(linesWhileItStarts)
    expect(tab.errors).toEqual([])

    await bringItUp()
    await vi.waitFor(() => expect(sawTyped(again)).toBe(true), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    expect(tab.lines()).toHaveLength(linesWhileItStarts + 1)
    expect(tab.startedAgain()).toBe(1)
    expect(tab.errors).toEqual([])
  }, 20_000)

  const slashNew = (id: string, named: Frame = NAMES_NO_PERMISSION): Frame => ({
    id,
    method: 'thread/start',
    params: named
  })
  const whatTheNextServerGetsFromATabWithANewHeldMeanwhile = async (
    ...typedThen: Frame[]
  ): Promise<Frame[]> => {
    let again: ListeningServer | undefined
    const tab: ARelay = await aTabWhoseServerTheKeeperStopped(
      async (sock) => {
        tab.write(slashNew('held'))
        again = await listenAt(sock)
        return 'started'
      },
      true,
      'thread-1',
      SETTLED
    )
    const arrived = (id: unknown): boolean => !!again?.got.some((frame) => frame.id === id)
    await vi.waitFor(() => expect(arrived('held')).toBe(true), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    for (const frame of [...typedThen, TYPED_AFTER_THE_NEW_LINE]) tab.write(frame)
    await vi.waitFor(() => expect(arrived(TYPED_AFTER_THE_NEW_LINE.id)).toBe(true))
    expect(tab.errors).toEqual([])
    return again!.got
  }

  // ADR-0065 CODEX§11 CODEX§34
  it('gives the approval, who answers it and the sandbox a new tab there gets to a /new typed while its server is being started again, which arrives once, and to one typed after that; one whose screen names its own keeps them', async () => {
    const got = await whatTheNextServerGetsFromATabWithANewHeldMeanwhile(
      slashNew('later'),
      slashNew('named', NAMED_BY_AN_OLDER_SCREEN)
    )
    expect(got.filter(({ method }) => method === 'thread/start')).toEqual([
      slashNew('held', AS_A_NEW_TAB),
      slashNew('later', AS_A_NEW_TAB),
      slashNew('named', NAMED_BY_AN_OLDER_SCREEN)
    ])
  }, 15_000)

  // ADR-0065 CODEX§11 CODEX§34
  it('names no permission in anything Koloft itself sends to bring the conversation on screen back on the server started again, so that conversation keeps what it had', async () => {
    const got = await whatTheNextServerGetsFromATabWithANewHeldMeanwhile()
    const koloftsOwn = got.slice(
      0,
      got.findIndex(({ id }) => id === 'held')
    )
    expect(koloftsOwn.map(({ method }) => method)).toEqual([
      'initialize',
      'initialized',
      'thread/resume'
    ])
    expect(JSON.stringify(koloftsOwn)).not.toMatch(
      /"(approvalPolicy|approvalsReviewer|sandbox|permissions)"/
    )
  }, 15_000)

  // ADR-0069 CODEX§11
  it.each([
    { comesBackTo: 'the same server', looks: 0 },
    { comesBackTo: 'a server started again', looks: 1 }
  ])(
    'when the line drops and comes back to $comesBackTo, Koloft looks at the project of the conversation on screen $looks times before it opens it there again',
    async ({ comesBackTo, looks }) => {
      const looked: string[] = []
      const held = { developerInstructions: 'held back' }
      let again: ListeningServer | undefined
      const tab = await aRelayToAServerOnTheMachine({
        screenJoined: true,
        openThreadId: 'thread-1',
        beforeAThreadOpens: async (method, params) => {
          looked.push(method)
          return { ...params, ...held }
        },
        startServerAgain: async (sock) => {
          again = await listenAt(sock)
          return 'started'
        }
      })
      if (comesBackTo === 'the same server') tab.lines()[0].kill('SIGKILL')
      else tab.first.gone()
      const resumed = (): Frame | undefined =>
        (again ?? tab.first).got.find((frame) => frame.method === 'thread/resume')
      await vi.waitFor(() => expect(resumed()).toBeDefined(), {
        timeout: A_RECONNECT_AND_ITS_START_MS
      })
      expect(looked).toEqual(Array(looks).fill('thread/resume'))
      expect(resumed()!.params).toMatchObject({ threadId: 'thread-1', ...(looks && held) })
      expect(tab.errors).toEqual([])
    },
    15_000
  )

  it('fails the tab with “Codex on the machine is no longer running” when its tab script fails to start the server again', async () => {
    const tab = await aTabWhoseServerTheKeeperStopped(async () => ({ failed: '' }))
    await vi.waitFor(() => expect(tab.errors).toHaveLength(1), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    expect(tab.errors[0].message).toBe('Codex on the machine is no longer running')
    expect(tab.startedAgain()).toBe(1)
  }, 15_000)

  // ADR-0039
  it('when the machine could not be reached to start the server again, connects again later rather than failing the tab, and starts it then', async () => {
    let again: ListeningServer | undefined
    let asked = 0
    const tab = await aTabWhoseServerTheKeeperStopped(async (sock) => {
      if (++asked === 1) return 'machine-unreached'
      again = await listenAt(sock)
      return 'started'
    }, true)
    await vi.waitFor(() => expect(tab.startedAgain()).toBe(2), {
      timeout: TWO_RECONNECTS_AND_THEIR_STARTS_MS
    })
    expect(tab.errors).toEqual([])
    tab.write(TYPED_AFTER_THE_NEW_LINE)
    await vi.waitFor(() => expect(sawTyped(again)).toBe(true), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    expect(tab.errors).toEqual([])
  }, 30_000)

  it.each([
    ['nothing listens there after it', undefined],
    ['the server it started goes before it answers the screen’s rejoin', 'initialize'],
    ['the server it started goes before it has the screen’s thread open', 'thread/resume']
  ])(
    'starts the server again once per lost connection: a start after which %s is not tried again, and the tab fails',
    async (_after, goneAt) => {
      const tab = await aTabWhoseServerTheKeeperStopped(
        async (sock) => {
          if (goneAt) await listenAt(sock, { goneAt })
          return 'started'
        },
        true,
        'thread-1'
      )
      await vi.waitFor(() => expect(tab.errors).toHaveLength(1), {
        timeout: TWO_RECONNECTS_AND_THEIR_STARTS_MS
      })
      expect(tab.errors[0].message).toMatch(/^Codex on the machine is no longer running/)
      expect(tab.startedAgain()).toBe(1)
    },
    30_000
  )

  // ADR-0039
  it('starts the server again a second time when it is gone again after the screen rejoined the one started before', async () => {
    const servers: ListeningServer[] = []
    const tab = await aTabWhoseServerTheKeeperStopped(async (sock) => {
      servers.push(await listenAt(sock))
      return 'started'
    }, true)
    await vi.waitFor(() => expect(tab.startedAgain()).toBe(1), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    tab.write(TYPED_AFTER_THE_NEW_LINE)
    await vi.waitFor(() => expect(sawTyped(servers[0])).toBe(true), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })

    servers[0].gone()
    await vi.waitFor(() => expect(tab.startedAgain()).toBe(2), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    tab.write(TYPED_AFTER_THE_NEW_LINE)
    await vi.waitFor(() => expect(sawTyped(servers[1])).toBe(true), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    expect(tab.errors).toEqual([])
  }, 30_000)

  // ADR-0039
  it('holds what the screen types between its socket closing and its ssh line ending, without an error, and sends it over the next line', async () => {
    const tab = await aRelayToAServerOnTheMachine({
      line: (sock) =>
        spawn(
          process.execPath,
          ['-e', A_LINE_THAT_ENDS_A_WHILE_AFTER_ITS_SOCKET, sock, String(THE_LINE_ENDS_AFTER_MS)],
          { stdio: 'pipe' }
        )
    })
    tab.first.dropsItsClients()
    await pause(THE_SOCKET_CLOSE_REACHES_THE_MAC_MS)
    expect(tab.lines()[0].exitCode).toBeNull()
    expect(() => tab.write(TYPED_AFTER_THE_NEW_LINE)).not.toThrow()
    expect(tab.lines()).toHaveLength(1)

    await vi.waitFor(() => expect(sawTyped(tab.first)).toBe(true), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    expect(tab.lines()).toHaveLength(2)
    expect(tab.errors).toEqual([])
  }, 20_000)

  // ADR-0039
  it('connects again on its own when its ssh line was ended by a signal while its socket was open, and goes on talking over the new line', async () => {
    const tab = await aRelayToAServerOnTheMachine()
    tab.lines()[0].kill('SIGKILL')
    await vi.waitFor(() => expect(tab.lines()).toHaveLength(2), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    tab.write(TYPED_AFTER_THE_NEW_LINE)
    await vi.waitFor(() => expect(sawTyped(tab.first)).toBe(true), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    expect(tab.errors).toEqual([])
  }, 20_000)

  // CODEX§17 CODEX§34
  it('says a turn was cut off when the server dies in a turn that started right behind its answer that the thread was idle, both in one chunk, as a message waiting in the thread starts one', async () => {
    const tab = await aRelayToAServerOnTheMachine({
      startServerAgain: async (sock) => {
        await listenAt(sock)
        return 'started'
      },
      screenJoined: true,
      openThreadId: 'thread-1',
      answersAResume: (id, sayInOneChunk) =>
        sayInOneChunk(opened(id, 'thread-1', 'idle'), {
          method: 'turn/started',
          params: { threadId: 'thread-1' }
        })
    })
    tab.lines()[0].kill('SIGKILL')
    await vi.waitFor(
      () => expect(tab.toTui.map((frame) => frame.method)).toContain('turn/started'),
      { timeout: A_RECONNECT_AND_ITS_START_MS }
    )
    tab.first.gone()
    await vi.waitFor(() => expect(tab.replaced).toEqual(['cut off']), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    expect(tab.errors).toEqual([])
  }, 20_000)

  // CODEX§34
  it('says a turn was cut off when the server dies in a turn that started before the one ahead of it on the same thread ended', async () => {
    const turn = (method: string, id: string): Frame => ({
      method,
      params: { threadId: 'thread-1', turn: { id } }
    })
    const tab = await aRelayToAServerOnTheMachine({
      startServerAgain: async (sock) => {
        await listenAt(sock)
        return 'started'
      },
      screenJoined: true,
      openThreadId: 'thread-1',
      answersAResume: (id, sayInOneChunk) =>
        sayInOneChunk(
          opened(id, 'thread-1', 'idle'),
          turn('turn/started', 'ahead'),
          turn('turn/started', 'next'),
          turn('turn/completed', 'ahead')
        )
    })
    tab.write({ id: 2, method: 'thread/resume', params: { threadId: 'thread-1' } })
    await vi.waitFor(() =>
      expect(tab.toTui.map((frame) => frame.method)).toContain('turn/completed')
    )
    tab.first.gone()
    await vi.waitFor(() => expect(tab.replaced).toEqual(['cut off']), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    expect(tab.errors).toEqual([])
  }, 20_000)

  // ADR-0039
  it('starts the server again once it is really gone when the first start found it still running on its way out, and has the held prompt answered once', async () => {
    let again: ListeningServer | undefined
    let asked = 0
    const tab = await aRelayToAServerOnTheMachine({
      startServerAgain: async (sock) => {
        if (++asked === 1) return 'still-runs'
        again = await listenAt(sock, {
          answersAResume: (id, sayInOneChunk) => sayInOneChunk(opened(id, 'thread-1', 'idle'))
        })
        return 'started'
      },
      screenJoined: true,
      openThreadId: 'thread-1'
    })
    tab.first.gone()
    tab.write(promptTypedIn('thread-1'))
    await vi.waitFor(() => expect(answersToThePrompt(tab)).toHaveLength(1), {
      timeout: TWO_RECONNECTS_AND_THEIR_STARTS_MS
    })
    expect(again?.got.filter((frame) => frame.method === 'turn/start')).toHaveLength(1)
    expect(tab.startedAgain()).toBe(2)
    expect(tab.errors).toEqual([])
  }, 30_000)

  // ADR-0039
  it('fails the tab with “Codex on the machine is no longer running”, and stops trying, when every start finds the server still running and yet no line reaches it', async () => {
    const tab = await aTabWhoseServerTheKeeperStopped(async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
      return 'still-runs'
    }, true)
    await vi.waitFor(() => expect(tab.errors).toHaveLength(1), {
      timeout: TWO_RECONNECTS_AND_THEIR_STARTS_MS
    })
    expect(tab.errors[0].message).toMatch(/^Codex on the machine is no longer running/)
    const lines = tab.lines().length
    vi.advanceTimersByTime(LONGER_THAN_ANY_OTHER_ANSWER_MS)
    expect(tab.lines()).toHaveLength(lines)
  }, 30_000)

  const promptTypedIn = (threadId: string): Frame => ({
    id: 'prompt',
    method: 'turn/start',
    params: {
      threadId,
      clientUserMessageId: 'typed-after',
      input: [{ type: 'text', text: 'after' }]
    }
  })
  const answersToThePrompt = (tab: ARelay): Frame[] =>
    tab.toTui.filter((frame) => frame.id === 'prompt')

  const LEFT_AT_WORK = 'thread-left-at-work'
  const ON_SCREEN = 'thread-on-screen'
  const aTabThatLeftAThreadAtWork = async (
    statusOnScreen: 'active' | 'idle',
    answeredLast: typeof LEFT_AT_WORK | typeof ON_SCREEN
  ): Promise<{ tab: ARelay; again: () => ListeningServer | undefined }> => {
    let again: ListeningServer | undefined
    const asked: unknown[] = []
    const tab = await aRelayToAServerOnTheMachine({
      startServerAgain: async (sock) => {
        again = await listenAt(sock, {
          answersAResume: (id, sayInOneChunk) => sayInOneChunk(opened(id, ON_SCREEN, 'idle'))
        })
        return 'started'
      },
      screenJoined: true,
      openThreadId: ON_SCREEN,
      answersAResume: (id, sayInOneChunk) => {
        if (asked.push(id) < 2) return
        const answers = [
          opened(asked[0], ON_SCREEN, statusOnScreen),
          opened(asked[1], LEFT_AT_WORK, 'active')
        ]
        sayInOneChunk(...(answeredLast === ON_SCREEN ? answers.reverse() : answers))
      }
    })
    tab.write({ id: 2, method: 'thread/resume', params: { threadId: ON_SCREEN } })
    tab.write({
      id: 3,
      method: 'thread/resume',
      params: { threadId: LEFT_AT_WORK, excludeTurns: true }
    })
    await vi.waitFor(() =>
      expect(tab.toTui.map((frame) => frame.id)).toEqual(expect.arrayContaining([2, 3]))
    )
    return { tab, again: () => again }
  }

  // CODEX§21 CODEX§34
  it('says no turn ran when the server dies under an idle thread on screen while one the tab left with /new was still at work, so the prompt typed then is answered once on the same screen', async () => {
    const { tab, again } = await aTabThatLeftAThreadAtWork('idle', LEFT_AT_WORK)
    tab.first.gone()
    tab.write(promptTypedIn(ON_SCREEN))
    await vi.waitFor(() => expect(answersToThePrompt(tab)).toHaveLength(1), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    expect(again()?.got.filter((frame) => frame.method === 'turn/start')).toHaveLength(1)
    expect(tab.replaced).toEqual(['none'])
    expect(tab.errors).toEqual([])
  }, 20_000)

  // CODEX§21 CODEX§34
  it.each([
    ['before', LEFT_AT_WORK],
    ['after', ON_SCREEN]
  ] as const)(
    'says a turn was cut off when the server dies in a turn of the thread on screen, though the screen’s answer that it runs came %s the one that a thread the tab left with /new is at work too',
    async (_when, answeredLast) => {
      const { tab } = await aTabThatLeftAThreadAtWork('active', answeredLast)
      tab.first.gone()
      await vi.waitFor(() => expect(tab.replaced).toEqual(['cut off']), {
        timeout: A_RECONNECT_AND_ITS_START_MS
      })
      expect(tab.errors).toEqual([])
    },
    20_000
  )
})
