import { execFileSync, spawn } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import http from 'http'
import net from 'net'
import path from 'path'
import { WebSocketServer } from 'ws'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi
} from 'vitest'
import { Terminal as Xterm } from '@xterm/headless'
import type { TerminalBack, TerminalHost } from '../../src/main/terminals/terminalHost'
import type { RestsWhen, TerminalToOpen } from '../../src/main/terminals/wire'
import { listeningToItsThread } from '../../src/agents/codex/main/codexListening'
import { processAlive } from '../e2e/helpers/processAlive'
import {
  HOST_ITSELF,
  hostAsFirstShipped,
  holderFileAsFirstShipped,
  koloftAsFirstShipped,
  macosStoppedItAsFirstShipped,
  MESSAGE,
  socketAsFirstShipped,
  stoppedAtRestAsFirstShipped,
  TEXT,
  type FirstShipped,
  type Frame
} from './helpers/firstShippedWire'
import { killsOnceThisTestIsGone, THIS_TEST_RUNS } from './helpers/endsWithThisTest'
import { openAndHear, type Heard } from './helpers/realTerminals'
import {
  aHostOf,
  buildTerminalHostPrograms,
  killWhatIsLeftOf,
  type TerminalHostPrograms
} from './helpers/terminalHostPrograms'

const ROOM_FOR_EVERY_COMMAND_LINE_ON_A_CROWDED_MAC = 8 * 1024 * 1024
const A_CROWDED_MAC_GETS_THERE_WITHIN_MS = 15_000
const NOTHING_RESTS_THAT_LONG_MS = 60 * 60_000
const RESTS_FOR_MS = 400
const SEVERAL_TIMES_THAT_REST_MS = 2000
const A_FEW_ROUNDS_OF_ASKS_AND_THEIR_REST_MS = 3 * 2000 + RESTS_FOR_MS
const AN_ANSWER_WOULD_HAVE_COME_MS = 500
const ABOUT_TEN_SECONDS_MS = 13_000
const LONGER_AFTER_KOLOFT_THAN_MACOS_TAKES_MS = 6000
const LONGER_THAN_ANY_ONE_TEST_MS = 40_000
const MORE_THAN_THE_HOST_KEEPS_FOR_A_BUSY_KOLOFT = 3_000_000
const A_PID_NO_PROCESS_GETS = 99_999_999
const SIGHUP = 1

const eventually = <T>(read: () => T, timeout = A_CROWDED_MAC_GETS_THERE_WITHIN_MS) =>
  expect.poll(read, { timeout })
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const aNewKey = (): string => crypto.randomBytes(32).toString('hex')

let programs: TerminalHostPrograms
let folder: string
let key: string
let hosts: TerminalHost[]
let pids: number[]
let firstShipped: FirstShipped[]

beforeAll(async () => {
  programs = await buildTerminalHostPrograms()
})
afterAll(() => fs.rmSync(programs.dir, { recursive: true, force: true }))
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(programs.dir, 'hosts-'))
  key = aNewKey()
  hosts = []
  pids = []
  firstShipped = []
})
afterEach(() => {
  for (const end of firstShipped) end.end()
  for (const host of hosts) host.endAllAndWait()
  killWhatIsLeftOf(pids)
})

function koloftStarts({
  stopsWhatRestsForMs = NOTHING_RESTS_THAT_LONG_MS,
  itsKey = key
} = {}): TerminalHost {
  const koloft = aHostOf(programs, folder)
  hosts.push(koloft)
  koloft.settleIn(folder, stopsWhatRestsForMs)
  koloft.adoptableWith(itsKey)
  return koloft
}

function opensKept(
  koloft: TerminalHost,
  file: string,
  args: string[],
  note = 'a note',
  asked: Partial<TerminalToOpen> = {},
  restsWhen: RestsWhen = 'it-runs-nothing',
  tabId = 'a-tab'
): Heard {
  return openAndHear(koloft, file, args, { ...asked, outlivesKoloft: { tabId, restsWhen, note } })
}

const bash = (script: string): [string, string[]] => ['/bin/bash', ['-c', script]]

const pidsOf = (...heard: Heard[]): number[] => heard.map(({ terminal }) => terminal.pid!)

async function hostWaitsForTheNext(koloft: TerminalHost, ...heard: Heard[]): Promise<number> {
  const host = koloft.pid!
  await eventually(() => fs.existsSync(socketAsFirstShipped(folder, host))).toBe(true)
  await eventually(() => pidsOf(...heard).every(Boolean)).toBe(true)
  pids.push(host, ...pidsOf(...heard))
  return host
}

async function koloftGoes(koloft: TerminalHost, ...heard: Heard[]): Promise<number> {
  const host = await hostWaitsForTheNext(koloft, ...heard)
  koloft.leaveRunning()
  await eventually(() => fs.existsSync(holderFileAsFirstShipped(folder, host))).toBe(false)
  return host
}

interface Back extends TerminalBack {
  said: string
  end?: unknown
}

async function takesBack(koloft: TerminalHost): Promise<Back[]> {
  const back: Back[] = []
  await koloft.takeBack((one) => {
    const heard: Back = { ...one, said: '' }
    one.terminal.onData((text) => (heard.said += text))
    one.terminal.onExit((end) => (heard.end = end))
    back.push(heard)
  })
  return back
}

const saysMacosStoppedThem = async (koloft: TerminalHost): Promise<boolean> =>
  (await koloft.takeBack(() => {})).byMacos

async function isToldToEnd(host: number): Promise<void> {
  process.kill(host, 'SIGTERM')
  await eventually(() => processAlive(host)).toBe(false)
}

const TOKEN = 'the-token-of-this-server'
const IDLE = { type: 'idle' }
const ASKS = { type: 'active', activeFlags: ['waitingOnApproval'] }
const NPM_RUN_DEV = [{ processId: '7', command: 'npm run dev' }]
const PRINTS_EVERY_MS = 20

interface CodexThread {
  status: object
  background: object[]
  rollout?: boolean
  answersResume?: boolean
  knowsNoResume?: boolean
  alsoLoaded?: string[]
  listsTheLoaded?: 'unknown-method' | 'never'
}

async function aCodexServerOf(threads: Record<string, CodexThread>) {
  const heard: { authorization?: string; frame: { method?: string; params?: object } }[] = []
  const keptBy = new Set<string>()
  const server = http.createServer()
  const wss = new WebSocketServer({
    server,
    verifyClient: ({ req }: { req: http.IncomingMessage }) =>
      req.headers.authorization === `Bearer ${TOKEN}`
  })
  wss.on('connection', (ws, req) => {
    let itsOwn: string | undefined
    ws.on('message', (data) => {
      const frame = JSON.parse(String(data)) as {
        id?: string
        method?: string
        params?: { threadId?: string }
      }
      heard.push({ authorization: req.headers.authorization, frame })
      if (frame.method === 'thread/resume') itsOwn ??= frame.params?.threadId
      if (frame.id === undefined) return
      // CODEX§4 CODEX§47
      if (frame.method === 'thread/loaded/list') {
        const own = threads[itsOwn ?? '']
        if (own?.listsTheLoaded === 'never') return
        ws.send(
          JSON.stringify(
            own?.listsTheLoaded === 'unknown-method'
              ? { id: frame.id, error: { code: -32601, message: 'method not found' } }
              : {
                  id: frame.id,
                  result: { data: [itsOwn, ...(own?.alsoLoaded ?? [])], nextCursor: null }
                }
          )
        )
        return
      }
      const thread = threads[frame.params?.threadId ?? '']
      if (frame.method === 'thread/resume' && thread.answersResume === false) return
      // CODEX§47
      if (frame.method === 'thread/resume' && thread.knowsNoResume) {
        ws.send(
          JSON.stringify({ id: frame.id, error: { code: -32601, message: 'method not found' } })
        )
        return
      }
      // CODEX§47
      if (frame.method === 'thread/resume' && thread.rollout === false) {
        ws.send(
          JSON.stringify({
            id: frame.id,
            error: {
              code: -32600,
              message: `no rollout found for thread id ${frame.params?.threadId}`
            }
          })
        )
        return
      }
      if (frame.method === 'thread/resume') keptBy.add(frame.params?.threadId ?? '')
      const answer =
        frame.method === 'thread/read'
          ? { thread: { id: frame.params?.threadId, status: thread.status } }
          : frame.method === 'thread/backgroundTerminals/list'
            ? { data: thread.background, nextCursor: null }
            : {}
      ws.send(JSON.stringify({ id: frame.id, result: answer }))
    })
  })
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
  return {
    url: `ws://127.0.0.1:${(server.address() as net.AddressInfo).port}`,
    heard,
    keptBy,
    close: () => {
      wss.close()
      server.close()
    }
  }
}

async function linesDrawnBy(said: string, { cols, rows }: { cols: number; rows: number }) {
  const screen = new Xterm({ cols, rows, scrollback: 1000, allowProposedApi: true })
  await new Promise<void>((drawn) => screen.write(said, drawn))
  const { active } = screen.buffer
  return Array.from({ length: active.length }, (_, row) =>
    active.getLine(row)!.translateToString(true)
  ).filter(Boolean)
}

describe('terminals of the terminal host while no Koloft is there', () => {
  // ADR-0062
  it('go on working and come back to the next Koloft with what was said above, no line lost or twice, at their size and with the last note, and take what is typed; those that did not ask to run on are over, and the disk never held a note or the key', async () => {
    const first = koloftStarts()
    const enoughLines = path.join(folder, 'enough-lines')
    const counts = opensKept(
      first,
      ...bash(
        `i=0; while [ ! -e '${enoughLines}' ]; do i=$((i+1)); echo "line $i"; sleep 0.02; done; echo "$i lines"; echo typed: $(head -n 1)`
      ),
      'the first note'
    )
    const flood = path.join(folder, 'the-flood-is-over')
    const heldBack = opensKept(
      first,
      ...bash(
        `head -c ${MORE_THAN_THE_HOST_KEEPS_FOR_A_BUSY_KOLOFT} /dev/zero | tr '\\0' x; touch '${flood}'; exec cat`
      )
    )
    const notKept = openAndHear(first, '/bin/cat', [])
    counts.terminal.resize(100, 30)
    counts.terminal.noteIs('the last note, with a secret pass')
    heldBack.terminal.pause()
    await eventually(() => counts.text).toContain('line 50\r')
    const host = await koloftGoes(first, counts, heldBack, notKept)

    await eventually(() => fs.existsSync(flood)).toBe(true)
    await eventually(() => processAlive(notKept.terminal.pid!)).toBe(false)
    expect(fs.readdirSync(folder).sort()).toEqual([`${host}.sock`, 'the-flood-is-over'].sort())
    expect(fs.statSync(folder).mode & 0o777).toBe(0o700)

    const back = await takesBack(koloftStarts())
    expect(back).toHaveLength(2)
    const again = back.find(({ pid }) => pid === counts.terminal.pid)!
    expect(again).toMatchObject({ cols: 100, rows: 30, note: 'the last note, with a secret pass' })
    expect(fs.readFileSync(holderFileAsFirstShipped(folder, host), 'utf8')).toBe(
      String(process.pid)
    )
    await eventually(() => again.said).toContain('line ')
    const saidAtFirst = again.said
    await eventually(() => again.said.slice(saidAtFirst.length)).toMatch(/line \d+\r\nline \d+\r/)
    fs.writeFileSync(enoughLines, '')
    await eventually(() => again.said).toMatch(/\d+ lines\r/)
    const lines = Number(/(\d+) lines\r/.exec(again.said)![1])
    again.terminal.write('hello again\r')
    await eventually(() => again.end).toMatchObject({ exitCode: 0 })
    expect(await linesDrawnBy(again.said, again)).toEqual([
      ...Array.from({ length: lines }, (_, i) => `line ${i + 1}`),
      `${lines} lines`,
      'hello again',
      'typed: hello again'
    ])
  })

  // CC§12
  it('have what they ask their terminal answered by the host only while no Koloft is there to answer', async () => {
    const first = koloftStarts()
    const asks = (when: string): string =>
      `printf '\\033[6n'; IFS= read -rs -t 2 -d R a && echo '${when}: answered' || echo '${when}: no answer'`
    const asking = opensKept(
      first,
      ...bash(
        `stty -echo; ${asks('with Koloft')}; while [ -e '${folder}'/*.koloft ]; do sleep 0.05; done; ${asks('without')}; exec cat`
      )
    )
    await eventually(() => asking.text).toContain('with Koloft: no answer')
    await koloftGoes(first, asking)
    await pause(AN_ANSWER_WOULD_HAVE_COME_MS)
    const [back] = await takesBack(koloftStarts())
    await eventually(() => back.said).toContain('without: answered')
  })

  // ADR-0062
  it('are left alone by a second Koloft while the first still runs, and are there for the next one after a crash too, one killed outright', async () => {
    const koloft = spawn(
      process.execPath,
      [programs.koloftStandIn, process.execPath, programs.hostProgram, folder, key],
      { stdio: ['ignore', 'pipe', 'inherit'] }
    )
    let said = ''
    koloft.stdout.on('data', (chunk: Buffer) => (said += chunk.toString()))
    await eventually(() => said).toContain('\n')
    const opened = JSON.parse(said) as Record<string, number>
    pids.push(...Object.values(opened))
    await eventually(() => fs.existsSync(socketAsFirstShipped(folder, opened.host))).toBe(true)
    await eventually(() => fs.existsSync(holderFileAsFirstShipped(folder, opened.host))).toBe(true)
    const second = koloftStarts()
    expect(await takesBack(second)).toEqual([])
    second.endAllAndWait({ andThoseNotBackYet: true })
    expect([opened.host, opened.kept].map(processAlive)).toEqual([true, true])
    koloft.kill('SIGKILL')
    await eventually(() => processAlive(koloft.pid!)).toBe(false)

    const back = await takesBack(koloftStarts())
    expect(back).toMatchObject([{ pid: opened.kept, note: 'a tab of the Koloft before' }])
    await eventually(() => back[0].said).toContain('typed before')
    await eventually(() => processAlive(opened.ordinary)).toBe(false)
  })

  // ADR-0062
  it('not back yet when the next Koloft quits, run on unless that quit ends those too: then they are over with their host, and a program that only got the pid of a host long gone is not touched', async () => {
    const bystander = spawn('/bin/sleep', ['600'], { stdio: 'ignore' })
    pids.push(bystander.pid!)
    const first = koloftStarts()
    const kept = opensKept(first, '/bin/cat', [])
    const host = await koloftGoes(first, kept)
    fs.writeFileSync(socketAsFirstShipped(folder, bystander.pid!), '')
    const running = (): boolean[] =>
      [host, kept.terminal.pid!, bystander.pid!].map((pid) => processAlive(pid))

    koloftStarts().endAllAndWait()
    expect(running()).toEqual([true, true, true])
    koloftStarts().endAllAndWait({ andThoseNotBackYet: true })
    expect(running()).toEqual([false, false, true])
  })

  // ADR-0062
  it('come back though a program of the owner’s put things among the hosts’ files: a holder file that names a running program, a socket renamed to that program’s pid, which is then never stopped in place of the host, and a folder, which is cleared', async () => {
    const bystander = spawn('/bin/sleep', ['600'], { stdio: 'ignore' })
    pids.push(bystander.pid!)
    const first = koloftStarts()
    const kept = opensKept(first, '/bin/cat', [])
    const host = await koloftGoes(first, kept)
    fs.writeFileSync(holderFileAsFirstShipped(folder, host), String(process.pid))
    fs.renameSync(socketAsFirstShipped(folder, host), socketAsFirstShipped(folder, bystander.pid!))
    fs.writeFileSync(holderFileAsFirstShipped(folder, bystander.pid!), String(process.pid))
    fs.mkdirSync(path.join(folder, '5.sock', 'with something in it'), { recursive: true })

    const next = koloftStarts()
    expect(await takesBack(next)).toMatchObject([{ pid: kept.terminal.pid }])
    expect(fs.existsSync(path.join(folder, '5.sock'))).toBe(false)
    next.endAllAndWait()
    expect([host, kept.terminal.pid!, bystander.pid!].map(processAlive)).toEqual([
      false,
      false,
      true
    ])
  })

  it(
    'end within about ten seconds, their host and its files too, when that host hangs, an agent that takes a moment to end once its shell went included, so their sessions can be resumed, even if a file left from before names the pid this Koloft got as the one that holds them',
    async () => {
      const first = koloftStarts()
      const kept = opensKept(first, '/bin/cat', [])
      const itsPid = path.join(folder, 'agent-pid')
      const shell = opensKept(first, '/bin/bash', ['--norc', '--noprofile', '-i'])
      const agent = `echo $$ > '${itsPid}'; trap 'sleep 1; exit' HUP; while ${THIS_TEST_RUNS}; do sleep 0.1; done`
      fs.writeFileSync(path.join(folder, 'agent'), agent)
      shell.terminal.write(`/bin/sh '${path.join(folder, 'agent')}'\r`)
      await eventually(() => fs.existsSync(itsPid)).toBe(true)
      const agentPid = Number(fs.readFileSync(itsPid, 'utf8'))
      const host = await koloftGoes(first, kept)
      process.kill(host, 'SIGSTOP')
      killsOnceThisTestIsGone(host)
      fs.writeFileSync(holderFileAsFirstShipped(folder, host), String(process.pid))
      const from = Date.now()
      expect(await takesBack(koloftStarts())).toEqual([])
      expect(Date.now() - from).toBeLessThan(ABOUT_TEN_SECONDS_MS)
      expect([host, kept.terminal.pid!, agentPid].map(processAlive)).toEqual([false, false, false])
      expect(fs.readdirSync(folder)).not.toContain(`${host}.sock`)
      expect(await saysMacosStoppedThem(koloftStarts())).toBe(false)
    },
    LONGER_THAN_ANY_ONE_TEST_MS
  )

  // ADR-0062
  it('stop after the given time at rest, which the next Koloft is told of once, tab by tab: a shell that runs nothing and an agent whose log says so; one that runs a command, waits, still speaks or has no log to read, or a pipe in its place, is kept, nothing stops while Koloft is there, and a host with nothing left goes with its files', async () => {
    const first = koloftStarts({ stopsWhatRestsForMs: RESTS_FOR_MS })
    const pipe = path.join(folder, 'a-pipe.log')
    execFileSync('mkfifo', [pipe])
    const agent = (name: string, ...lines: string[]): RestsWhen => {
      const log = path.join(folder, `${name}.log`)
      if (lines.length) fs.writeFileSync(log, lines.join('\n') + '\n')
      return { log, saysItsState: '^state', isAtRest: '^state: at rest' }
    }
    const keptBy = (tabId: string, restsWhen: RestsWhen, ...command: [string, string[]]): Heard =>
      opensKept(first, ...command, 'a note', {}, restsWhen, tabId)
    const cat: [string, string[]] = ['/bin/cat', []]
    const agentWhoseLogIsNowAPipe = keptBy(
      'agentWhoseLogIsNowAPipe',
      { log: pipe, saysItsState: '^state', isAtRest: '^state: at rest' },
      ...cat
    )
    const stopped = {
      shell: keptBy('shell', 'it-runs-nothing', '/bin/bash', ['--norc', '--noprofile', '-i']),
      finishedAgent: keptBy(
        'finishedAgent',
        agent('done', 'state: works', 'state: at rest', 'says nothing of it'),
        ...cat
      )
    }
    const kept = {
      agentWhoseLogIsNowAPipe,
      shellRunningACommand: keptBy(
        'shellRunningACommand',
        'it-runs-nothing',
        ...bash('sleep 600; true')
      ),
      waitingAgent: keptBy(
        'waitingAgent',
        agent('waits', 'state: at rest', 'state: waits for an answer'),
        ...cat
      ),
      speakingAgent: keptBy(
        'speakingAgent',
        agent('speaks', 'state: at rest'),
        ...bash('while :; do echo still here; sleep 0.05; done')
      ),
      agentWithNoLog: keptBy('agentWithNoLog', agent('none'), ...cat)
    }
    const alive = (which: Record<string, Heard>): Record<string, boolean> =>
      Object.fromEntries(
        Object.entries(which).map(([name, { terminal }]) => [name, processAlive(terminal.pid!)])
      )
    const every = (which: Record<string, Heard>, is: boolean): Record<string, boolean> =>
      Object.fromEntries(Object.keys(which).map((name) => [name, is]))

    const host = await hostWaitsForTheNext(first, ...Object.values({ ...stopped, ...kept }))
    await pause(SEVERAL_TIMES_THAT_REST_MS)
    expect(alive({ ...stopped, ...kept })).toEqual(every({ ...stopped, ...kept }, true))

    await koloftGoes(first)
    await eventually(() => alive(stopped)).toEqual(every(stopped, false))
    await pause(SEVERAL_TIMES_THAT_REST_MS)
    expect(alive(kept)).toEqual(every(kept, true))

    fs.appendFileSync(path.join(folder, 'waits.log'), 'state: at rest\n')
    await eventually(() => alive(kept).waitingAgent).toBe(false)
    killWhatIsLeftOf(pidsOf(...Object.values(kept)))
    await eventually(() => processAlive(host)).toBe(false)
    expect(fs.readdirSync(folder).filter((name) => name.startsWith(String(host)))).toEqual([])

    const atRest = ['finishedAgent', 'shell', 'waitingAgent']
    expect(
      atRest.map((tabId) => fs.existsSync(stoppedAtRestAsFirstShipped(folder, tabId)))
    ).toEqual([true, true, true])
    const { byMacos, atRest: told } = await koloftStarts().takeBack(() => {})
    expect({ byMacos, told: told.sort() }).toEqual({ byMacos: false, told: atRest })
    expect(await koloftStarts().takeBack(() => {})).toEqual({ byMacos: false, atRest: [] })
  })

  // ADR-0062 CODEX§47
  it('stop once at rest though their screen keeps rewriting only the window title, whatever tells them at rest; one whose screen writes anything else, a title among it too, still speaks and is kept', async () => {
    const { url, close } = await aCodexServerOf({
      itsServerLost: { status: IDLE, background: [] }
    })
    try {
      const first = koloftStarts({ stopsWhatRestsForMs: RESTS_FOR_MS })
      const restsByItsLog = (name: string): RestsWhen => {
        const log = path.join(folder, `${name}.log`)
        fs.writeFileSync(log, 'state: at rest\n')
        return { log, saysItsState: '^state', isAtRest: '^state: at rest' }
      }
      const writesEvery50Ms = (what: string): [string, string[]] =>
        bash(`while :; do printf '${what}'; sleep 0.05; done`)
      const kept = (tabId: string, what: string): Heard =>
        opensKept(first, ...writesEvery50Ms(what), 'a note', {}, restsByItsLog(tabId), tabId)
      const codexTab = opensKept(
        first,
        ...writesEvery50Ms('\\033]0;\\342\\240\\247 run it | ws-a\\033\\\\'),
        'a note',
        {},
        'by-what-it-hears',
        'itsServerLost'
      )
      codexTab.terminal.listenFor(listeningToItsThread(url, TOKEN, 'itsServerLost'))
      const stopped = {
        titleOnly: kept('titleOnly', '\\033]0;\\342\\240\\247 run it | ws-a\\007'),
        codexTab
      }
      const speaking = {
        writesText: kept('writesText', 'still here\\n'),
        aTitleAmongText: kept('aTitleAmongText', '\\033]2;run it\\007still here\\n')
      }
      const alive = (which: Record<string, Heard>): Record<string, boolean> =>
        Object.fromEntries(
          Object.entries(which).map(([name, { terminal }]) => [name, processAlive(terminal.pid!)])
        )

      await eventually(() => codexTab.text).toContain('run it')
      await koloftGoes(first, ...Object.values({ ...stopped, ...speaking }))
      await eventually(() => alive(stopped)).toEqual({ titleOnly: false, codexTab: false })
      await pause(SEVERAL_TIMES_THAT_REST_MS)
      expect(alive(speaking)).toEqual({ writesText: true, aTitleAmongText: true })
    } finally {
      close()
    }
  })

  // ADR-0062 CODEX§47
  it('stop, when they rest by what they hear, once the Codex server behind them says their thread is idle and runs no background command, a thread that never had a turn too, and one on a Codex whose server does not know how to keep a thread for it, told to the next Koloft; one whose thread works, waits for an approval or runs a command, its first turn too, in a new tab or after /clear, one that hears nothing, whose server refuses it, or whose server never answers that it keeps the thread, is kept, nothing stops while Koloft is there, and each listens as the server takes a client that keeps its thread, from its first turn on', async () => {
    const threads: Record<string, CodexThread> = {
      idle: { status: IDLE, background: [] },
      works: { status: { type: 'active', activeFlags: [] }, background: [] },
      asks: { status: ASKS, background: [] },
      builds: { status: IDLE, background: NPM_RUN_DEV },
      refused: { status: IDLE, background: [] },
      neverHadATurn: { status: IDLE, background: [], rollout: false },
      onACodexThatCannotKeepIt: {
        status: IDLE,
        background: [],
        knowsNoResume: true,
        listsTheLoaded: 'unknown-method'
      },
      firstTurnBuilds: { status: IDLE, background: [], rollout: false },
      firstTurnAsks: { status: IDLE, background: [], rollout: false },
      beforeClear: { status: IDLE, background: [] },
      afterClear: { status: IDLE, background: [], rollout: false },
      keepingItUnanswered: { status: IDLE, background: [], answersResume: false }
    }
    const theFirstTurnStarts = (thread: string, now: { status: object; background: object[] }) =>
      Object.assign(threads[thread], now, { rollout: true })
    const { url, heard, keptBy, close } = await aCodexServerOf(threads)
    try {
      const first = koloftStarts({ stopsWhatRestsForMs: RESTS_FOR_MS })
      const codexTab = (tabId: string, token?: string, thread = tabId): Heard => {
        const tab = opensKept(first, '/bin/cat', [], 'a note', {}, 'by-what-it-hears', tabId)
        if (token) tab.terminal.listenFor(listeningToItsThread(url, token, thread))
        return tab
      }
      const stopped = {
        idle: codexTab('idle', TOKEN),
        neverHadATurn: codexTab('neverHadATurn', TOKEN),
        onACodexThatCannotKeepIt: codexTab('onACodexThatCannotKeepIt', TOKEN)
      }
      const cleared = codexTab('cleared', TOKEN, 'beforeClear')
      const kept = {
        works: codexTab('works', TOKEN),
        asks: codexTab('asks', TOKEN),
        builds: codexTab('builds', TOKEN),
        refused: codexTab('refused', 'another token'),
        hearsNothing: codexTab('hearsNothing'),
        firstTurnBuilds: codexTab('firstTurnBuilds', TOKEN),
        firstTurnAsks: codexTab('firstTurnAsks', TOKEN),
        cleared,
        keepingItUnanswered: codexTab('keepingItUnanswered', TOKEN)
      }
      const alive = (which: Record<string, Heard>): Record<string, boolean> =>
        Object.fromEntries(
          Object.entries(which).map(([name, { terminal }]) => [name, processAlive(terminal.pid!)])
        )
      const every = (which: Record<string, Heard>, is: boolean): Record<string, boolean> =>
        Object.fromEntries(Object.keys(which).map((name) => [name, is]))

      await hostWaitsForTheNext(first, ...Object.values({ ...stopped, ...kept }))
      cleared.terminal.listenFor(listeningToItsThread(url, TOKEN, 'afterClear'))
      theFirstTurnStarts('firstTurnBuilds', { status: IDLE, background: NPM_RUN_DEV })
      theFirstTurnStarts('firstTurnAsks', { status: ASKS, background: [] })
      theFirstTurnStarts('afterClear', { status: IDLE, background: NPM_RUN_DEV })
      await pause(SEVERAL_TIMES_THAT_REST_MS)
      expect(alive({ ...stopped, ...kept })).toEqual(every({ ...stopped, ...kept }, true))

      await koloftGoes(first)
      await eventually(() => alive(stopped)).toEqual(every(stopped, false))
      await pause(SEVERAL_TIMES_THAT_REST_MS)
      expect(alive(kept)).toEqual(every(kept, true))
      await eventually(() =>
        ['firstTurnBuilds', 'firstTurnAsks', 'afterClear'].filter((t) => keptBy.has(t))
      ).toEqual(['firstTurnBuilds', 'firstTurnAsks', 'afterClear'])

      threads.works.status = { type: 'idle' }
      await eventually(() => alive(kept).works).toBe(false)
      expect(alive(kept)).toEqual({ ...every(kept, true), works: false })

      expect(new Set(heard.map(({ authorization }) => authorization))).toEqual(
        new Set([`Bearer ${TOKEN}`])
      )
      const toThread = (tabId: string) =>
        heard.filter(({ frame }) => JSON.stringify(frame).includes(`"threadId":"${tabId}"`))
      expect(heard.find(({ frame }) => frame.method === 'initialize')?.frame.params).toMatchObject({
        capabilities: {
          optOutNotificationMethods: expect.arrayContaining(['item/agentMessage/delta'])
        }
      })
      expect(toThread('builds').map(({ frame }) => frame.method)).toEqual(
        expect.arrayContaining(['thread/resume', 'thread/read', 'thread/backgroundTerminals/list'])
      )
      expect(
        toThread('builds').find(({ frame }) => frame.method === 'thread/resume')?.frame.params
      ).toEqual({ threadId: 'builds', excludeTurns: true })
      expect(toThread('refused')).toEqual([])

      const { atRest } = await koloftStarts().takeBack(() => {})
      expect(atRest.sort()).toEqual(['idle', 'neverHadATurn', 'onACodexThatCannotKeepIt', 'works'])
    } finally {
      close()
    }
  })

  // ADR-0062 CODEX§47
  it('keep the Codex server holding the thread of a tab whose screen prints all along, so no look reads it: once its first turn starts with Koloft gone, the server is asked to keep the thread unprompted; the tab is kept while its command runs after its screen fell quiet, and stops once the command ended', async () => {
    const threads: Record<string, CodexThread> = {
      printing: { status: IDLE, background: [], rollout: false }
    }
    const { url, keptBy, close } = await aCodexServerOf(threads)
    const quiet = path.join(folder, 'the-screen-falls-quiet')
    try {
      const first = koloftStarts({ stopsWhatRestsForMs: RESTS_FOR_MS })
      const printing = opensKept(
        first,
        process.execPath,
        [
          '-e',
          `const t = setInterval(() => require('fs').existsSync(${JSON.stringify(quiet)}) ? clearInterval(t) : console.log('Reconnecting'), ${PRINTS_EVERY_MS}); setInterval(() => {}, 1 << 30)`
        ],
        'a note',
        {},
        'by-what-it-hears',
        'printing'
      )
      printing.terminal.listenFor(listeningToItsThread(url, TOKEN, 'printing'))
      await eventually(() => printing.text).toContain('Reconnecting')
      await koloftGoes(first, printing)

      Object.assign(threads.printing, { background: NPM_RUN_DEV, rollout: true })
      await eventually(() => keptBy.has('printing')).toBe(true)
      expect(processAlive(printing.terminal.pid!)).toBe(true)

      fs.writeFileSync(quiet, '')
      await pause(SEVERAL_TIMES_THAT_REST_MS)
      expect(processAlive(printing.terminal.pid!)).toBe(true)

      threads.printing.background = []
      await eventually(() => processAlive(printing.terminal.pid!)).toBe(false)
      const { atRest } = await koloftStarts().takeBack(() => {})
      expect(atRest).toEqual(['printing'])
    } finally {
      close()
    }
  })

  // ADR-0062 CODEX§4 CODEX§47
  it('stop, when they rest by what they hear, only once every thread the Codex server behind them has loaded rests too: a sub-agent that works or runs a background command keeps its tab, one the main thread starts after Koloft left too, and is kept on that server while Koloft is away; one whose server never lists what it has loaded is kept', async () => {
    const threads: Record<string, CodexThread> = {
      kidsRest: { status: IDLE, background: [], alsoLoaded: ['kidThatRests'] },
      kidThatRests: { status: IDLE, background: [] },
      kidWorks: { status: IDLE, background: [], alsoLoaded: ['kidThatWorks'] },
      kidThatWorks: { status: { type: 'active', activeFlags: [] }, background: [] },
      kidBuilds: { status: IDLE, background: [], alsoLoaded: ['kidThatBuilds'] },
      kidThatBuilds: { status: IDLE, background: NPM_RUN_DEV },
      startsAKidLater: { status: { type: 'active', activeFlags: [] }, background: [] },
      kidStartedLater: { status: { type: 'active', activeFlags: [] }, background: [] },
      neverListsTheLoaded: { status: IDLE, background: [], listsTheLoaded: 'never' }
    }
    const { url, keptBy, close } = await aCodexServerOf(threads)
    try {
      const first = koloftStarts({ stopsWhatRestsForMs: RESTS_FOR_MS })
      const codexTab = (tabId: string): Heard => {
        const tab = opensKept(first, '/bin/cat', [], 'a note', {}, 'by-what-it-hears', tabId)
        tab.terminal.listenFor(listeningToItsThread(url, TOKEN, tabId))
        return tab
      }
      const tabs = {
        kidsRest: codexTab('kidsRest'),
        kidWorks: codexTab('kidWorks'),
        kidBuilds: codexTab('kidBuilds'),
        startsAKidLater: codexTab('startsAKidLater'),
        neverListsTheLoaded: codexTab('neverListsTheLoaded')
      }
      const alive = (): Record<string, boolean> =>
        Object.fromEntries(
          Object.entries(tabs).map(([name, { terminal }]) => [name, processAlive(terminal.pid!)])
        )

      await koloftGoes(first, ...Object.values(tabs))
      await eventually(() => alive().kidsRest).toBe(false)
      await eventually(() => keptBy.has('kidThatWorks') && keptBy.has('kidThatBuilds')).toBe(true)

      threads.startsAKidLater.alsoLoaded = ['kidStartedLater']
      await eventually(() => keptBy.has('kidStartedLater')).toBe(true)
      threads.startsAKidLater.status = IDLE
      await pause(A_FEW_ROUNDS_OF_ASKS_AND_THEIR_REST_MS)
      expect(alive()).toEqual({
        kidsRest: false,
        kidWorks: true,
        kidBuilds: true,
        startsAKidLater: true,
        neverListsTheLoaded: true
      })

      threads.kidThatWorks.status = IDLE
      threads.kidThatBuilds.background = []
      threads.kidStartedLater.status = IDLE
      await eventually(alive).toEqual({
        kidsRest: false,
        kidWorks: false,
        kidBuilds: false,
        startsAKidLater: false,
        neverListsTheLoaded: true
      })
    } finally {
      close()
    }
  })

  // ADR-0062
  it('have a new host from the next one opened when theirs dies while Koloft is open: it names that Koloft as the one it is held by, and hands what it holds to the next Koloft, who clears what the dead one left', async () => {
    const first = koloftStarts()
    const lost = opensKept(first, '/bin/cat', [])
    const dead = await hostWaitsForTheNext(first, lost)
    process.kill(dead, 'SIGKILL')
    await eventually(() => lost.end).toBeDefined()

    const host = first.start()!
    expect(host).not.toBe(dead)
    expect(first.holderFile()).toBe(holderFileAsFirstShipped(folder, host))
    const kept = opensKept(first, '/bin/cat', [])
    expect(await hostWaitsForTheNext(first, kept)).toBe(host)
    expect(fs.readFileSync(first.holderFile()!, 'utf8')).toBe(String(process.pid))

    await koloftGoes(first, kept)
    expect(await takesBack(koloftStarts())).toMatchObject([{ pid: kept.terminal.pid }])
    expect(fs.readdirSync(folder).filter((name) => name.startsWith(String(dead)))).toEqual([])
  })

  // ADR-0062
  it('leave Koloft another host to ask for only while it lives: what a dead one left is cleared unasked', async () => {
    const dead = await hostAsFirstShipped(folder, A_PID_NO_PROCESS_GETS, key)
    firstShipped.push(dead)
    const koloft = koloftStarts()
    expect(koloft.anotherIsLeft).toBe(false)
    expect(await takesBack(koloft)).toEqual([])
    expect(dead.heard).toEqual([])
    expect(fs.readdirSync(folder)).toEqual([])

    const kept = opensKept(koloft, '/bin/cat', [])
    const host = await koloftGoes(koloft, kept)
    expect(koloftStarts().anotherIsLeft).toBe(true)

    const cannotReadTheKey = aHostOf(programs, folder)
    cannotReadTheKey.settleIn(folder, NOTHING_RESTS_THAT_LONG_MS)
    expect(await takesBack(cannotReadTheKey)).toEqual([])
    expect([host, kept.terminal.pid!].map(processAlive)).toEqual([true, true])
    expect(await takesBack(koloftStarts())).toMatchObject([{ pid: kept.terminal.pid }])
  })

  // ADR-0062
  it('keep the Mac from sleeping by itself from when Koloft leaves until the next one is there or all of them ended, if “Keep Mac awake” was on, and never when it was off or all were stopped', async () => {
    const keepsAwake = (host: number): boolean =>
      execFileSync('/bin/ps', ['-axo', 'command'], {
        encoding: 'utf8',
        maxBuffer: ROOM_FOR_EVERY_COMMAND_LINE_ON_A_CROWDED_MAC
      })
        .split('\n')
        .includes(`caffeinate -i -w ${host}`)
    const goesWithItSwitched = async (
      ...switched: boolean[]
    ): Promise<{ host: number; kept: Heard }> => {
      const koloft = koloftStarts()
      koloft.keepsTheMacAwake(switched[0])
      const kept = opensKept(koloft, '/bin/cat', [])
      for (const on of switched.slice(1)) koloft.keepsTheMacAwake(on)
      const host = await hostWaitsForTheNext(koloft, kept)
      expect(keepsAwake(host)).toBe(false)
      return { host: await koloftGoes(koloft, kept), kept }
    }

    const taken = await goesWithItSwitched(true)
    await eventually(() => keepsAwake(taken.host)).toBe(true)
    const next = koloftStarts()
    next.keepsTheMacAwake(true)
    expect(await takesBack(next)).toHaveLength(1)
    await eventually(() => keepsAwake(taken.host)).toBe(false)
    next.endAllAndWait()
    await eventually(() => keepsAwake(taken.host)).toBe(false)

    const ended = await goesWithItSwitched(false, true)
    await eventually(() => keepsAwake(ended.host)).toBe(true)
    process.kill(ended.kept.terminal.pid!, 'SIGKILL')
    await eventually(() => keepsAwake(ended.host)).toBe(false)

    const switchedOff = await goesWithItSwitched(true, false)
    await pause(AN_ANSWER_WOULD_HAVE_COME_MS)
    expect(keepsAwake(switchedOff.host)).toBe(false)
  })

  // ADR-0008
  it('keep the address of their browser control, known before the first of them opens once Koloft waited for it, though their host had only just started: shut while no Koloft is there, and leading to the next one’s pages from then on', async () => {
    const servers: net.Server[] = []
    const relayAnswering = async (words: string): Promise<number> => {
      const server = net.createServer((socket) => {
        socket.on('error', () => {})
        socket.end(words)
      })
      servers.push(server)
      await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
      return (server.address() as net.AddressInfo).port
    }
    const whatAnswersAt = (port: number): Promise<string> =>
      new Promise((resolve) => {
        let said = ''
        const socket = net.connect(port, '127.0.0.1')
        socket.on('data', (chunk: Buffer) => (said += chunk.toString()))
        socket.on('error', () => {})
        socket.on('close', () => resolve(said))
      })
    try {
      const first = koloftStarts()
      first.browserControlOn(await relayAnswering('the first Koloft'))
      first.start()
      expect(first.browserControlPort).toBeUndefined()
      await first.browserControlPortNamed()
      const address = first.browserControlPort!
      const kept = opensKept(first, '/bin/cat', [])
      expect(await whatAnswersAt(address)).toBe('the first Koloft')

      await koloftGoes(first, kept)
      expect(await whatAnswersAt(address)).toBe('')

      const next = koloftStarts()
      next.browserControlOn(await relayAnswering('the next Koloft'))
      const [back] = await takesBack(next)
      await eventually(() => back.terminal.browserControlPort()).toBe(address)
      expect(await whatAnswersAt(address)).toBe('the next Koloft')
    } finally {
      for (const server of servers) server.close()
    }
  })
})

// PLATFORM§96
describe('what macOS stopped because Koloft may not run in the background', () => {
  it('is told to the next Koloft, once: its host was told to end within seconds of Koloft leaving', async () => {
    const first = koloftStarts()
    const kept = opensKept(first, '/bin/cat', [])
    await isToldToEnd(await koloftGoes(first, kept))
    expect(processAlive(kept.terminal.pid!)).toBe(false)
    expect(fs.existsSync(macosStoppedItAsFirstShipped(folder))).toBe(true)

    expect(await saysMacosStoppedThem(koloftStarts())).toBe(true)
    expect(await saysMacosStoppedThem(koloftStarts())).toBe(false)
  })

  const NOT_BY_THE_SWITCH: Record<string, (koloft: TerminalHost, kept: Heard) => Promise<void>> = {
    'was taken back by the next Koloft, and stopped while that one was open': async (
      koloft,
      kept
    ) => {
      const host = await koloftGoes(koloft, kept)
      const next = koloftStarts()
      expect(await saysMacosStoppedThem(next)).toBe(false)
      await isToldToEnd(host)
      next.leaveRunning()
    },
    'ended with “Stop all & quit”': async (koloft, kept) => {
      await hostWaitsForTheNext(koloft, kept)
      koloft.endAllAndWait()
    },
    'was stopped long after Koloft had left, as by a shutdown': async (koloft, kept) => {
      const host = await koloftGoes(koloft, kept)
      await pause(LONGER_AFTER_KOLOFT_THAN_MACOS_TAKES_MS)
      await isToldToEnd(host)
    },
    'was stopped while its Koloft was still open': async (koloft, kept) => {
      await isToldToEnd(await hostWaitsForTheNext(koloft, kept))
      koloft.leaveRunning()
    }
  }
  for (const [what, happens] of Object.entries(NOT_BY_THE_SWITCH))
    it(`is never said of what ${what}`, async () => {
      const first = koloftStarts()
      const kept = opensKept(first, '/bin/cat', [])
      await happens(first, kept)
      expect(processAlive(kept.terminal.pid!)).toBe(false)
      expect(await saysMacosStoppedThem(koloftStarts())).toBe(false)
    })
})

describe('who gets something from a terminal host, and who is told something by Koloft', () => {
  // ADR-0062 PLATFORM§95
  it('a program that does not hold Koloft’s key hears nothing from the host, and types nothing into its terminals', async () => {
    const first = koloftStarts()
    const kept = opensKept(first, '/bin/cat', [], 'the secret note')
    const host = await koloftGoes(first, kept)
    const asks: Frame = [MESSAGE, HOST_ITSELF, { takeBackBy: { koloftPid: process.pid } }]
    const types: Frame = [TEXT, 1, 'typed by a stranger\r']

    const withAnotherKey = koloftAsFirstShipped(folder, host, aNewKey())
    firstShipped.push(withAnotherKey)
    withAnotherKey.says(asks, types)
    let heardInTheOpen = ''
    const inTheOpen = net.connect(socketAsFirstShipped(folder, host))
    inTheOpen.on('error', () => {})
    inTheOpen.on('data', (chunk: Buffer) => (heardInTheOpen += chunk.toString('latin1')))
    inTheOpen.write(JSON.stringify(asks[2]))
    await pause(AN_ANSWER_WOULD_HAVE_COME_MS)
    expect(withAnotherKey.heard).toEqual([])
    expect(heardInTheOpen).not.toContain('holds')
    expect(heardInTheOpen).not.toContain('secret')

    const [back] = await takesBack(koloftStarts())
    back.terminal.write('typed by Koloft\r')
    await eventually(() => back.said).toContain('typed by Koloft')
    expect(back.said).not.toContain('stranger')
  })

  // PLATFORM§95
  it(
    'a program that connects and never proves it holds the key is hung up on after ten seconds',
    async () => {
      const first = koloftStarts()
      const kept = opensKept(first, '/bin/cat', [])
      const host = await koloftGoes(first, kept)
      const silent = net.connect(socketAsFirstShipped(folder, host))
      silent.on('error', () => {})
      let hungUp = false
      silent.on('close', () => (hungUp = true))
      await eventually(() => hungUp, ABOUT_TEN_SECONDS_MS).toBe(true)
      expect(await takesBack(koloftStarts())).toHaveLength(1)
    },
    LONGER_THAN_ANY_ONE_TEST_MS
  )

  it('a false host that does not hold the key is told nothing, and a program that only got the pid of a host long gone is not touched', async () => {
    const bystander = spawn('/bin/sleep', ['600'], { stdio: 'ignore' })
    pids.push(bystander.pid!)
    const falseHost = await hostAsFirstShipped(folder, bystander.pid!, aNewKey())
    firstShipped.push(falseHost)
    expect(await takesBack(koloftStarts())).toEqual([])
    expect(falseHost.heard).toEqual([])
    expect(processAlive(bystander.pid!)).toBe(true)
  })

  // ADR-0062
  it('a host that cannot be met keeps its files while the running programs cannot be read, as it may still hold terminals', async () => {
    const bystander = spawn('/bin/sleep', ['600'], { stdio: 'ignore' })
    pids.push(bystander.pid!)
    firstShipped.push(await hostAsFirstShipped(folder, bystander.pid!, aNewKey()))
    const itsSocket = socketAsFirstShipped(folder, bystander.pid!)
    vi.stubEnv('PATH', '/nowhere')
    onTestFinished(() => void vi.unstubAllEnvs())
    expect(await takesBack(koloftStarts())).toEqual([])
    expect(fs.existsSync(itsSocket)).toBe(true)
    vi.unstubAllEnvs()
    expect(await takesBack(koloftStarts())).toEqual([])
    expect(fs.existsSync(itsSocket)).toBe(false)
  })
})

describe('what the first shipped version says and hears stays understood for good', () => {
  const SOMETHING_NEWER = { aMessageOfALaterVersion: { with: 'anything' } }

  // ADR-0062
  it('a host of that version: Koloft takes its terminals back and works them, and passes over what it does not know', async () => {
    const hostsOwnPid = spawn('/bin/sleep', ['600'], { stdio: 'ignore' })
    pids.push(hostsOwnPid.pid!)
    const host = await hostAsFirstShipped(folder, hostsOwnPid.pid!, key)
    firstShipped.push(host)
    const koloft = koloftStarts()
    koloft.browserControlOn(4321)
    const taking = takesBack(koloft)
    await eventually(() => host.heard).toEqual([
      [MESSAGE, 0, { takeBackBy: { koloftPid: process.pid } }]
    ])
    host.says(
      [MESSAGE, 0, SOMETHING_NEWER],
      [
        MESSAGE,
        0,
        {
          hostPid: hostsOwnPid.pid,
          holds: [
            {
              id: 7,
              pid: 4242,
              cols: 100,
              rows: 30,
              note: 'the note',
              program: 'vim',
              logBytesWhenKoloftLeft: 512,
              aFieldOfALaterVersion: true
            },
            { id: 9, pid: 4343, cols: 80, rows: 24, note: '', logBytesWhenKoloftLeft: 0 }
          ]
        }
      ]
    )
    const [one, other] = await taking
    expect(one).toMatchObject({
      pid: 4242,
      cols: 100,
      rows: 30,
      note: 'the note',
      program: 'vim',
      logBytesWhenKoloftLeft: 512
    })
    expect(other).toMatchObject({ pid: 4343, note: '' })
    const programsNamed: string[] = []
    one.terminal.onProgram((name) => programsNamed.push(name))

    host.says(
      [TEXT, 7, 'the screen é长🙂'],
      [MESSAGE, 7, SOMETHING_NEWER],
      [MESSAGE, 7, { program: 'zsh' }],
      [MESSAGE, 0, { browserControlThrough: 5678 }],
      [MESSAGE, 7, { ended: { exitCode: 3 } }],
      [MESSAGE, 9, { ended: { exitCode: 0, signal: 1 } }]
    )
    await eventually(() => other.end).toEqual({ exitCode: 0, signal: 1 })
    expect(one).toMatchObject({ said: 'the screen é长🙂', end: { exitCode: 3 } })
    expect(programsNamed).toEqual(['zsh'])
    expect(one.terminal.browserControlPort()).toBe(5678)

    host.heard.length = 0
    other.terminal.write('typed é')
    other.terminal.resize(120, 40)
    other.terminal.pause()
    other.terminal.resume()
    other.terminal.noteIs('another note')
    other.terminal.hangUp()
    koloft.browserControlOn(null)
    koloft.keepsTheMacAwake(true)
    await eventually(() => host.heard).toEqual([
      [TEXT, 9, 'typed é'],
      [MESSAGE, 9, { size: { cols: 120, rows: 40 } }],
      [MESSAGE, 9, { flows: false }],
      [MESSAGE, 9, { flows: true }],
      [MESSAGE, 9, { note: 'another note' }],
      [MESSAGE, 9, { hangUp: true }],
      [MESSAGE, 0, { browserControlOn: null }],
      [MESSAGE, 0, { keepsTheMacAwake: true }]
    ])
    koloft.endAllAndWait()
    await eventually(() => hostsOwnPid.signalCode).toBe('SIGTERM')
  })

  // ADR-0062
  it('a host of that version is given no new terminal: one Koloft opens after taking its terminals back, a Codex tab’s too, starts in a host of this Koloft and runs there', async () => {
    const hostsOwnPid = spawn('/bin/sleep', ['600'], { stdio: 'ignore' })
    pids.push(hostsOwnPid.pid!)
    const older = await hostAsFirstShipped(folder, hostsOwnPid.pid!, key)
    firstShipped.push(older)
    const koloft = koloftStarts()
    const taking = takesBack(koloft)
    await eventually(() => older.heard.length).toBeGreaterThan(0)
    older.says([
      MESSAGE,
      0,
      {
        hostPid: hostsOwnPid.pid,
        holds: [{ id: 7, pid: 4242, cols: 80, rows: 24, note: 'kept', logBytesWhenKoloftLeft: 0 }]
      }
    ])
    expect(await taking).toMatchObject([{ pid: 4242 }])

    const codex = opensKept(
      koloft,
      '/bin/sh',
      ['-c', 'echo opened here; exec sleep 600'],
      'a note',
      {},
      'by-what-it-hears',
      'a-codex-tab'
    )
    const shell = openAndHear(koloft, '/bin/sh', ['-c', 'echo a shell here; exec sleep 600'])
    await eventually(() => codex.text).toContain('opened here')
    await eventually(() => shell.text).toContain('a shell here')
    const ownHost = await hostWaitsForTheNext(koloft, codex, shell)
    expect(ownHost).not.toBe(hostsOwnPid.pid)
    expect(processAlive(ownHost)).toBe(true)
    expect(older.heard.filter(([, , body]) => 'open' in (body as object))).toEqual([])
  })

  // ADR-0062
  it('a Koloft of that version: the host hands it the terminals and obeys it, passes over what it does not know, and is ended by SIGTERM with all of them', async () => {
    const first = koloftStarts()
    const shell = opensKept(first, '/bin/bash', ['--norc', '--noprofile', '-i'], 'the note', {
      namesItsProgram: true,
      cols: 90,
      rows: 20,
      env: { PATH: '/usr/bin:/bin', PS1: '> ' }
    })
    const other = opensKept(first, '/bin/cat', [], 'another')
    await eventually(() => shell.programs).toEqual(['bash'])
    const host = await koloftGoes(first, shell, other)

    const koloft = koloftAsFirstShipped(folder, host, key)
    firstShipped.push(koloft)
    koloft.says([MESSAGE, 0, SOMETHING_NEWER])
    koloft.says([MESSAGE, 0, { takeBackBy: { koloftPid: process.pid, aLaterField: 1 } }])
    await eventually(() => koloft.heard.length).toBeGreaterThan(0)
    expect(koloft.heard[0]).toMatchObject([
      MESSAGE,
      0,
      {
        hostPid: host,
        holds: [
          {
            id: 1,
            pid: shell.terminal.pid,
            cols: 90,
            rows: 20,
            note: 'the note',
            program: 'bash',
            logBytesWhenKoloftLeft: 0
          },
          { id: 2, pid: other.terminal.pid, cols: 80, rows: 24, note: 'another' }
        ]
      }
    ])
    expect(fs.readFileSync(holderFileAsFirstShipped(folder, host), 'utf8')).toBe(
      String(process.pid)
    )
    const saidBy = (terminal: number): string =>
      koloft.heard
        .filter(([kind, id]) => kind === TEXT && id === terminal)
        .map(([, , text]) => text)
        .join('')
    const toldOf = (terminal: number): unknown[] =>
      koloft.heard.filter(([kind, id]) => kind === MESSAGE && id === terminal).map(([, , m]) => m)

    koloft.says(
      [MESSAGE, 1, SOMETHING_NEWER],
      [MESSAGE, 1, { size: { cols: 132, rows: 50 } }],
      [TEXT, 1, 'stty size; cat\r']
    )
    await eventually(() => saidBy(1)).toContain('50 132')
    await eventually(() => toldOf(1)).toContainEqual({ program: 'cat' })

    koloft.says([MESSAGE, 2, { flows: false }], [TEXT, 2, 'held back\r'])
    await pause(AN_ANSWER_WOULD_HAVE_COME_MS)
    expect(saidBy(2)).not.toContain('held back')
    koloft.says([MESSAGE, 2, { flows: true }])
    await eventually(() => saidBy(2)).toContain('held back')

    koloft.says([MESSAGE, 0, { browserControlOn: 4321 }])
    await eventually(() => toldOf(0)).toContainEqual({ browserControlThrough: expect.any(Number) })
    koloft.says([MESSAGE, 2, { hangUp: true }])
    await eventually(() => toldOf(2)).toEqual([
      { ended: { exitCode: expect.any(Number), signal: SIGHUP } }
    ])

    koloft.says([MESSAGE, 1, { note: 'a later note' }])
    koloft.end()
    await eventually(() => fs.existsSync(holderFileAsFirstShipped(folder, host))).toBe(false)
    const next = koloftAsFirstShipped(folder, host, key)
    firstShipped.push(next)
    next.says([MESSAGE, 0, { takeBackBy: { koloftPid: process.pid } }])
    await eventually(() => next.heard[0]).toMatchObject([
      MESSAGE,
      0,
      { holds: [{ id: 1, note: 'a later note' }] }
    ])

    process.kill(host, 'SIGTERM')
    await eventually(() => [host, shell.terminal.pid!].some(processAlive)).toBe(false)
  })
})
