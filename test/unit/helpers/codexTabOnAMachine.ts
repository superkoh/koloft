import fs from 'fs'
import path from 'path'
import { execFile, execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { expect, vi } from 'vitest'
import {
  codexTabScript,
  MachineCodexUpstream,
  proxyCmd,
  startTheTabServerAgainCmd,
  stopCodexServerCmd,
  THE_SERVER_STILL_RUNS_EXIT,
  type MachineUpstreamOptions,
  type ServerStartedAgain
} from '../../../src/agents/codex/main/codexMachine'
import { KEEPER_FILE } from '../../../src/agents/codex/main/codexKeeper'
import type { TurnOfAReplacedServer } from '../../../src/agents/codex/main/codexTransport'
import type { BytesResult } from '../../../src/main/remote/ssh'
import {
  aMachine,
  asTheScreenSentIt,
  FAKE_CODEX,
  KEEPER_REST_MS,
  NOTICED_BY_ITSELF_WITHIN_MS,
  read,
  stops,
  type Frame,
  type Machine
} from './codexOnAMachine'
import { NODE_ENDS_WITH_THIS_TEST } from './endsWithThisTest'

export interface TabThere {
  upstream: MachineCodexUpstream
  threadId: string
  openedAs: string
  replaced: TurnOfAReplacedServer[]
  errors: string[]
  servers(): number[]
  killTheServer(): Promise<void>
  joinAScreen(): Promise<void>
  resumeOnTheScreen(): Promise<Frame>
  type(text: string): void
  turnsStarted(): number
  turnsEnded(): number
  timesItWasBackOnItsThread(): number
  answersTo(text: string): number
  timesTheMachineGot(method: string, text?: string): number
}

const runThere = (m: Machine, command: string, input = ''): Promise<BytesResult> =>
  new Promise((resolve) => {
    const { stdin } = execFile(
      '/bin/sh',
      ['-c', command],
      { env: { PATH: '/usr/bin:/bin', HOME: m.home }, encoding: 'buffer' },
      (error, stdout, stderr) =>
        resolve({
          code: error ? (typeof error.code === 'number' ? error.code : null) : 0,
          stdout,
          stderr: stderr.toString()
        })
    )
    stdin!.on('error', () => {})
    stdin!.end(input)
  })

export function codexThereIs(m: Machine, script: string): void {
  fs.writeFileSync(path.join(m.home, '.koloft', 'codex-cli', 'bin', 'codex'), script, {
    mode: 0o755
  })
}

export const RUN_THE_FAKE = `exec ${JSON.stringify(process.execPath)} -e '${NODE_ENDS_WITH_THIS_TEST} require(process.argv[1])' ${JSON.stringify(FAKE_CODEX)} "$@"\n`
const A_KEEPER_THAT_ONLY_SAYS_IT_IS_THERE =
  "require('fs').writeFileSync(process.argv[2] + '.keeper', String(process.pid))\n"
export const PASS = 'the-pass-of-this-tab'
export const WORDS_KOLOFT_SENT = '(From Koloft:) the task\n'
export const startThere = (m: Machine): Promise<BytesResult> =>
  runThere(m, 'sh "$HOME/.koloft/tabs/T.sh" start')
export const startAgainThere = async (m: Machine): Promise<ServerStartedAgain> => {
  const { code, stdout } = await runThere(m, startTheTabServerAgainCmd('T'), `${PASS}\n`)
  if (code === THE_SERVER_STILL_RUNS_EXIT) return 'still-runs'
  return code === 0 ? 'started' : { failed: stdout.toString() }
}

export function aMachineWithATab(codex = `#!/bin/sh\n${RUN_THE_FAKE}`): Machine {
  const m = aMachine()
  codexThereIs(m, codex)
  fs.writeFileSync(
    path.join(m.home, '.koloft', 'm-1', KEEPER_FILE),
    A_KEEPER_THAT_ONLY_SAYS_IT_IS_THERE
  )
  const tabs = path.join(m.home, '.koloft', 'tabs')
  fs.mkdirSync(tabs, { recursive: true })
  fs.writeFileSync(
    path.join(tabs, 'T.sh'),
    codexTabScript({
      tabId: 'T',
      serverKey: 'T',
      keeperRestMs: KEEPER_REST_MS,
      instance: 'i',
      machineName: 'm-1',
      version: '1.0.0',
      knownBadVersions: [],
      cwd: m.cwd,
      trust: [],
      env: {},
      config: [],
      hookTrust: [],
      agentTools: false,
      browserControl: false,
      docsSkill: false,
      loginPath: '/usr/bin',
      ownerWords: 'handed over as the tab started',
      sentWords: WORDS_KOLOFT_SENT
    })
  )
  return m
}

export const serversAliveOn = (m: Machine): number =>
  execFileSync('ps', ['-Awwo', 'args='], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.includes('--listen') && line.includes(m.home)).length

export async function anOpenTab(
  m: Machine,
  options: Partial<MachineUpstreamOptions> = {},
  threadOfAServerKeptThere?: string
): Promise<TabThere> {
  if (!threadOfAServerKeptThere) expect((await startThere(m)).code).toBe(0)
  const log = <T>(name: string): T[] => {
    const file = path.join(m.home, name)
    if (!fs.existsSync(file)) return []
    return read(file)
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as T)
  }
  const socketOfTheFake = fs.realpathSync(path.join(m.home, '.koloft', 'cx', 'i', 'T.sock'))
  const stopServer = async (): Promise<void> =>
    void (await runThere(m, stopCodexServerCmd('i', 'T')))
  const toTui: Frame[] = []
  const replaced: TurnOfAReplacedServer[] = []
  const errors: string[] = []
  let threadId: string | undefined
  let timesRejoined = 0
  let lastId = 0
  const upstream = new MachineCodexUpstream(
    {
      connect: () => lineTo(m),
      login: { params: async () => undefined, refreshed: async () => ({}) },
      macCwd: '/Users/someone',
      machineCwd: () => m.cwd,
      threadOnScreen: () => threadId,
      newThreadsRunWith: {},
      beforeAThreadOpens: asTheScreenSentIt,
      rejoined: () => void timesRejoined++,
      startServerAgain: () => startAgainThere(m),
      stopServer,
      maxFrameBytes: 1 << 20,
      report: () => {},
      ...options
    },
    ({ parse }) => toTui.push(parse()),
    (error) => errors.push(error.message),
    (itsTurn) => replaced.push(itsTurn)
  )
  stops.unshift(async () => {
    vi.useRealTimers()
    await upstream.stop()
    await stopServer()
    fs.rmSync(socketOfTheFake, { force: true })
  })
  const send = (method: string, params: Frame): number => {
    upstream.write(JSON.stringify({ id: ++lastId, method, params }))
    return lastId
  }
  const ask = async (method: string, params: Frame): Promise<Frame> => {
    const id = send(method, params)
    const answer = (): Frame | undefined => toTui.find((f) => f.id === id && !f.method)
    await vi.waitFor(() => expect(answer()).toBeDefined(), { timeout: 10_000 })
    return answer()!
  }
  const joinAScreen = async (): Promise<void> => {
    await ask('initialize', {})
    upstream.write(JSON.stringify({ method: 'initialized' }))
  }
  await joinAScreen()
  const opened = await (threadOfAServerKeptThere
    ? ask('thread/resume', { threadId: threadOfAServerKeptThere, excludeTurns: true })
    : ask('thread/start', { cwd: m.cwd }))
  const { thread } = opened.result as { thread: { id: string; status: { type: string } } }
  threadId = thread.id
  const servers = (): number[] =>
    log<{ pid: number }>('fake-codex-server-calls.jsonl').map((call) => call.pid)
  return {
    upstream,
    threadId,
    openedAs: thread.status.type,
    replaced,
    errors,
    servers,
    killTheServer: async () => {
      const pid = servers().at(-1)!
      process.kill(pid, 'SIGKILL')
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow())
    },
    joinAScreen,
    resumeOnTheScreen: () => ask('thread/resume', { threadId, excludeTurns: true }),
    type: (text) =>
      void send('turn/start', {
        threadId,
        clientUserMessageId: `typed-${text}`,
        input: [{ type: 'text', text }]
      }),
    turnsStarted: () => toTui.filter((f) => f.method === 'turn/started').length,
    turnsEnded: () => toTui.filter((f) => f.method === 'turn/completed').length,
    timesItWasBackOnItsThread: () => timesRejoined,
    answersTo: (text) =>
      toTui
        .filter((f) => JSON.stringify(f).includes(`"Codex fixture answered: ${text}"`))
        .filter((f) => f.method === 'item/completed').length,
    timesTheMachineGot: (method, text = '') =>
      log<{ direction: string; frame: Frame }>('fake-codex-wire.jsonl').filter(
        ({ direction, frame }) =>
          direction === 'client' &&
          frame.method === method &&
          JSON.stringify(frame.params).includes(text)
      ).length
  }
}

export const lineTo = (m: Machine): ChildProcessWithoutNullStreams =>
  spawn('/bin/sh', ['-c', proxyCmd('i', 'T')], {
    stdio: 'pipe',
    env: { PATH: '/usr/bin:/bin', HOME: m.home }
  })

export const NEVER_REPLACED: TurnOfAReplacedServer[] = []

export const A_REPLACED_SERVER_ANSWERS_WITHIN = { timeout: 15_000 }

export const passTime = (): void => void vi.advanceTimersByTime(NOTICED_BY_ITSELF_WITHIN_MS)

export const aTabWithATurnBehindIt = async (
  options?: (m: Machine) => Partial<MachineUpstreamOptions>
): Promise<{ m: Machine; tab: TabThere }> => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const m = aMachineWithATab()
  const tab = await anOpenTab(m, options?.(m))
  tab.type('before')
  await vi.waitFor(() => expect(tab.turnsEnded()).toBe(1), { timeout: 10_000 })
  return { m, tab }
}
