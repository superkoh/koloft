import { spawn, spawnSync, type ChildProcess } from 'child_process'
import fs from 'fs'
import net from 'net'
import path from 'path'
import { describe, expect, it, onTestFinished, type ExpectStatic, type TestContext } from 'vitest'
import { KEEPER_FILE, KEEPER_JS } from '../../src/agents/codex/main/codexKeeper'
import {
  noteThreadBesideTheServerCmd,
  serverOfThreadCmd,
  startTheTabServerAgainCmd,
  stopCodexServerCmd,
  sweepCodexServersCmd
} from '../../src/agents/codex/main/codexMachine'
import { ANSWER_STARTS, answerOf as withoutTheGreeting } from '../../src/main/remote/ssh'
import { processAlive } from '../e2e/helpers/processAlive'
import { NODE_ENDS_WITH_THIS_TEST, THIS_TEST_RUNS } from './helpers/endsWithThisTest'

const KEEPER_LOOKS_EVERY_MS = 10_000
const ONE_LOOK_AND_ITS_ANSWERS_MS = KEEPER_LOOKS_EVERY_MS + 4000 + 1200
const A_LOOK_ANSWERED_TOO_LATE_AND_THE_NEXT_ONE_MS = 2 * ONE_LOOK_AND_ITS_ANSWERS_MS
const A_CROWDED_MAC_GETS_THERE_WITHIN_MS = 8000
const SOONER_THAN_ITS_FIRST_LOOK_MS = KEEPER_LOOKS_EVERY_MS - 1500
const SEVERAL_ROUNDS = 3
const SEVERAL_SUBSCRIBING_ROUNDS_MS = SEVERAL_ROUNDS * 2000
const A_SUBSCRIBING_ROUND_AND_ITS_LOOK_MS = 2000 + A_CROWDED_MAC_GETS_THERE_WITHIN_MS
const LONGER_THAN_ITS_RECONNECT_AND_SEVERAL_SUBSCRIBING_ROUNDS_MS =
  5000 + SEVERAL_SUBSCRIBING_ROUNDS_MS
const AN_SSH_RUN_ENDS_WITHIN_MS = 5000
const WHILE_THE_STOP_WAITS_ON_A_SERVER_THAT_IGNORES_TERM_MS = 400
const BOTH_PROGRAMS_START_WITHIN_MS = 2 * A_CROWDED_MAC_GETS_THERE_WITHIN_MS
const TWO_LOOKS_AND_MORE_MS =
  BOTH_PROGRAMS_START_WITHIN_MS +
  2 * A_LOOK_ANSWERED_TOO_LATE_AND_THE_NEXT_ONE_MS +
  A_CROWDED_MAC_GETS_THERE_WITHIN_MS
const FAR_MORE_THAN_NODE_READS_FROM_A_PROGRAM_BY_DEFAULT_BYTES = 2 * 1024 * 1024
const INSTANCE = 'test-instance'
const FAKE_SERVER = path.join(__dirname, 'helpers', 'fakeMachineCodexServer.cjs')
const RUN_THE_FAKE_SERVER = [
  '-e',
  `${NODE_ENDS_WITH_THIS_TEST} require(process.argv[1])`,
  FAKE_SERVER
]
const WAITS_WHILE_THIS_TEST_RUNS = `while ${THIS_TEST_RUNS}; do sleep 1; done`
const SHORT_ENOUGH_FOR_A_SOCKET = '/tmp'

interface Lab {
  expect: ExpectStatic
  folder(): string
  run(file: string, args: string[], env?: NodeJS.ProcessEnv): ChildProcess
  alsoEnds(pid: number): void
}

function aLab(finished: (cleanUp: () => void) => void, expect: ExpectStatic): Lab {
  const started: number[] = []
  const folders: string[] = []
  finished(() => {
    for (const pid of started)
      try {
        process.kill(pid, 'SIGKILL')
      } catch {}
    for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true })
  })
  return {
    expect,
    folder: () => {
      const folder = fs.mkdtempSync(path.join(SHORT_ENOUGH_FOR_A_SOCKET, 'koloft-k-'))
      folders.push(folder)
      return folder
    },
    run: (file, args, env) => {
      const child = spawn(file, args, { stdio: 'ignore', env })
      started.push(child.pid!)
      return child
    },
    alsoEnds: (pid) => void started.push(pid)
  }
}

const readNumber = (file: string): number => Number(fs.readFileSync(file, 'utf8'))
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

interface Thread {
  status: object
  background?: object[]
  rollout?: boolean
}

interface Heard {
  id?: string
  method?: string
  params?: { threadId?: string }
  refused?: true
  closed?: true
}

interface Machine {
  lab: Lab
  S: string
  server: number
  itsCommand: number
  keeper: ChildProcess
  says(loaded: Record<string, Thread>): void
  heard(): Heard[]
}

async function aServerAndItsKeeper(
  lab: Lab,
  loaded: Record<string, Thread>,
  restMs: number,
  env?: NodeJS.ProcessEnv
): Promise<Machine> {
  const folder = lab.folder()
  const S = path.join(folder, 'k')
  const says = (now: Record<string, Thread>): void =>
    fs.writeFileSync(S + '.state.json', JSON.stringify({ loaded: Object.keys(now), threads: now }))
  says(loaded)
  lab.run(process.execPath, [...RUN_THE_FAKE_SERVER, 'app-server', S])
  const { expect } = lab
  const aStart = { timeout: A_CROWDED_MAC_GETS_THERE_WITHIN_MS }
  await expect.poll(() => fs.existsSync(S + '.pid'), aStart).toBe(true)
  const itsCommand = readNumber(S + '.command')
  lab.alsoEnds(itsCommand)
  const keeperFile = path.join(folder, KEEPER_FILE)
  fs.writeFileSync(keeperFile, KEEPER_JS)
  const keeper = lab.run(process.execPath, [keeperFile, S, String(restMs)], env)
  await expect.poll(() => fs.existsSync(S + '.keeper'), aStart).toBe(true)
  return {
    lab,
    S,
    server: readNumber(S + '.pid'),
    itsCommand,
    keeper,
    says,
    heard: () =>
      fs.existsSync(S + '.heard.jsonl')
        ? fs
            .readFileSync(S + '.heard.jsonl', 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line))
        : []
  }
}

function whereAllCommandLinesTogetherAreVeryLong(lab: Lab): NodeJS.ProcessEnv {
  const bin = lab.folder()
  const manyCommandLines = path.join(bin, 'many-command-lines')
  const aCommandLine = 'a-program --with its words\n'
  fs.writeFileSync(
    manyCommandLines,
    aCommandLine.repeat(
      Math.ceil(FAR_MORE_THAN_NODE_READS_FROM_A_PROGRAM_BY_DEFAULT_BYTES / aCommandLine.length)
    )
  )
  fs.writeFileSync(
    path.join(bin, 'ps'),
    `#!/bin/sh\ncase "$*" in *args*|*command*) /bin/cat '${manyCommandLines}' ;; esac\nexec /bin/ps "$@"\n`,
    { mode: 0o755 }
  )
  return { ...process.env, PATH: `${bin}:${process.env.PATH}` }
}

const IDLE = { status: { type: 'idle' } }
const BUSY_IN_THE_BACKGROUND = {
  status: { type: 'idle' },
  background: [{ processId: '7', command: 'npm run dev' }]
}
const ASKS = { status: { type: 'active', activeFlags: ['waitingOnApproval'] } }

const keeperEnded = (keeper: ChildProcess): boolean =>
  keeper.exitCode !== null || keeper.signalCode !== null

async function isStopped(machine: Machine): Promise<void> {
  const { expect } = machine.lab
  await expect
    .poll(() => [machine.server, machine.itsCommand].map(processAlive), {
      timeout: A_LOOK_ANSWERED_TOO_LATE_AND_THE_NEXT_ONE_MS + A_CROWDED_MAC_GETS_THERE_WITHIN_MS
    })
    .toEqual([false, false])
  await expect
    .poll(() => machine.keeper.exitCode, { timeout: A_CROWDED_MAC_GETS_THERE_WITHIN_MS })
    .toBe(0)
  expect(filesOfTheServer(machine.S)).toEqual([])
}

const filesOfTheServer = (S: string): string[] =>
  fs.readdirSync(path.dirname(S)).filter((name) => name.startsWith(path.basename(S) + '.'))

const stillThere = (machine: Machine): boolean[] => [
  processAlive(machine.server),
  processAlive(machine.itsCommand),
  !keeperEnded(machine.keeper)
]

const labOf = ({ onTestFinished: finished, expect }: TestContext): Lab => aLab(finished, expect)

// ADR-0039 CODEX§47
describe('the keeper beside a Codex server on another machine, while no Koloft is there', () => {
  it.concurrent(
    'stops a server whose every thread rests, with every program it started, and clears every file of that server, the ones its tab wrote too',
    async (context) => {
      const { expect } = context
      const machine = await aServerAndItsKeeper(labOf(context), { one: IDLE, other: IDLE }, 0)
      fs.writeFileSync(machine.S + '.said', 'what its tab wrote\n')
      expect(readNumber(machine.S + '.keeper')).toBe(machine.keeper.pid)
      await isStopped(machine)
    },
    TWO_LOOKS_AND_MORE_MS
  )

  it.concurrent(
    'keeps a server one of whose threads runs a background command or waits for an approval, writes which threads it holds, and takes each thread as a client that keeps it; stops the server once they all rest',
    async (context) => {
      const { expect } = context
      const machine = await aServerAndItsKeeper(
        labOf(context),
        { resting: IDLE, builds: BUSY_IN_THE_BACKGROUND, asks: ASKS },
        0
      )
      await expect
        .poll(() => fs.existsSync(machine.S + '.thread'), {
          timeout: A_LOOK_ANSWERED_TOO_LATE_AND_THE_NEXT_ONE_MS
        })
        .toBe(true)
      await pause(5000)
      expect(fs.readFileSync(machine.S + '.thread', 'utf8')).toBe('resting\nbuilds\nasks\n')
      expect(stillThere(machine)).toEqual([true, true, true])
      expect(
        machine
          .heard()
          .filter(({ method }) => method === 'thread/resume')
          .map(({ params }) => params)
      ).toEqual(
        expect.arrayContaining(
          ['resting', 'builds', 'asks'].map((threadId) => ({ threadId, excludeTurns: true }))
        )
      )

      machine.says({ resting: IDLE, builds: IDLE, asks: ASKS })
      await pause(ONE_LOOK_AND_ITS_ANSWERS_MS)
      expect(stillThere(machine)).toEqual([true, true, true])
      machine.says({ resting: IDLE, builds: IDLE, asks: IDLE })
      await isStopped(machine)
    },
    TWO_LOOKS_AND_MORE_MS + A_LOOK_ANSWERED_TOO_LATE_AND_THE_NEXT_ONE_MS
  )

  it.concurrent(
    'takes each thread its server holds as a client that keeps it within seconds, before its first look, asks again and again for one whose first turn has not started until that turn starts, and never again for one it keeps',
    async (context) => {
      const { expect } = context
      const fresh = { ...BUSY_IN_THE_BACKGROUND, rollout: false }
      const machine = await aServerAndItsKeeper(
        labOf(context),
        { held: BUSY_IN_THE_BACKGROUND, fresh },
        0
      )
      const THREADS = ['held', 'fresh']
      const isARound = ({ id }: Heard): boolean => id === 'k-s-loaded'
      const isAResumeOf =
        (threadId: string) =>
        ({ method, params }: Heard): boolean =>
          method === 'thread/resume' && params?.threadId === threadId
      const resumesOf = (threadId: string): Heard[] => machine.heard().filter(isAResumeOf(threadId))
      const roundsBeforeAndAfterItWasKept = (threadId: string): [number, number] => {
        const heard = machine.heard()
        const kept = heard.findIndex((frame) => isAResumeOf(threadId)(frame) && !frame.refused)
        return kept < 0
          ? [heard.filter(isARound).length, 0]
          : [
              heard.slice(0, kept).filter(isARound).length,
              heard.slice(kept).filter(isARound).length
            ]
      }
      const itsFirstLook = (): number => machine.heard().findIndex(({ id }) => id === 'k-1-loaded')
      await expect
        .poll(() => [itsFirstLook() >= 0, resumesOf('fresh').length >= 2], {
          timeout: SEVERAL_ROUNDS * A_SUBSCRIBING_ROUND_AND_ITS_LOOK_MS
        })
        .toEqual([true, true])
      const beforeItsFirstLook = machine.heard().slice(0, itsFirstLook())
      expect(THREADS.map((thread) => beforeItsFirstLook.some(isAResumeOf(thread)))).toEqual([
        true,
        true
      ])
      expect(resumesOf('fresh').every(({ refused }) => refused)).toBe(true)

      machine.says({ held: BUSY_IN_THE_BACKGROUND, fresh: { ...fresh, rollout: true } })
      await expect
        .poll(
          () =>
            THREADS.every((thread) => roundsBeforeAndAfterItWasKept(thread)[1] >= SEVERAL_ROUNDS),
          { timeout: (1 + SEVERAL_ROUNDS) * A_SUBSCRIBING_ROUND_AND_ITS_LOOK_MS }
        )
        .toBe(true)
      for (const thread of THREADS)
        expect(resumesOf(thread).length, thread).toBeLessThanOrEqual(
          roundsBeforeAndAfterItWasKept(thread)[0]
        )
      expect(stillThere(machine)).toEqual([true, true, true])
    },
    BOTH_PROGRAMS_START_WITHIN_MS + (2 + 2 * SEVERAL_ROUNDS) * A_SUBSCRIBING_ROUND_AND_ITS_LOOK_MS
  )

  it.concurrent(
    'keeps its threads only while no Koloft reaches the server, also on a busy machine whose command lines are over 1 MB together: once one does, it lets go of them and asks to keep none while that Koloft stays, and takes them again once it is gone',
    async (context) => {
      const { expect } = context
      const lab = labOf(context)
      const machine = await aServerAndItsKeeper(
        lab,
        { held: BUSY_IN_THE_BACKGROUND },
        0,
        whereAllCommandLinesTogetherAreVeryLong(lab)
      )
      const resumes = (): number =>
        machine.heard().filter(({ method }) => method === 'thread/resume').length
      const asksWhatToKeep = (): number =>
        machine.heard().filter(({ id }) => id === 'k-s-loaded').length
      const letGo = (): number => machine.heard().filter(({ closed }) => closed).length
      await expect
        .poll(resumes, { timeout: SOONER_THAN_ITS_FIRST_LOOK_MS })
        .toBeGreaterThanOrEqual(1)
      expect(letGo()).toBe(0)

      const koloftsProxy = lab.run('/bin/sh', [
        '-c',
        WAITS_WHILE_THIS_TEST_RUNS,
        'codex',
        'app-server',
        'proxy',
        '--sock',
        machine.S + '.sock'
      ])
      await expect
        .poll(letGo, { timeout: A_SUBSCRIBING_ROUND_AND_ITS_LOOK_MS })
        .toBeGreaterThanOrEqual(1)
      const [resumedBefore, askedBefore] = [resumes(), asksWhatToKeep()]
      await pause(LONGER_THAN_ITS_RECONNECT_AND_SEVERAL_SUBSCRIBING_ROUNDS_MS)
      expect([resumes(), asksWhatToKeep()]).toEqual([resumedBefore, askedBefore])
      expect(stillThere(machine)).toEqual([true, true, true])

      process.kill(koloftsProxy.pid!, 'SIGKILL')
      await expect
        .poll(resumes, { timeout: A_SUBSCRIBING_ROUND_AND_ITS_LOOK_MS })
        .toBeGreaterThan(resumedBefore)
    },
    TWO_LOOKS_AND_MORE_MS
  )

  it.concurrent(
    'keeps a resting server while a Koloft reaches it through the proxy, and stops it once that Koloft is gone',
    async (context) => {
      const { expect } = context
      const lab = labOf(context)
      const machine = await aServerAndItsKeeper(lab, { resting: IDLE }, 0)
      const koloftsProxy = lab.run('/bin/sh', [
        '-c',
        WAITS_WHILE_THIS_TEST_RUNS,
        'codex',
        'app-server',
        'proxy',
        '--sock',
        machine.S + '.sock'
      ])
      await pause(ONE_LOOK_AND_ITS_ANSWERS_MS + 2000)
      expect(stillThere(machine)).toEqual([true, true, true])

      process.kill(koloftsProxy.pid!, 'SIGKILL')
      await isStopped(machine)
    },
    TWO_LOOKS_AND_MORE_MS
  )

  it.concurrent(
    'ends by itself once its server is gone',
    async (context) => {
      const { expect } = context
      const machine = await aServerAndItsKeeper(
        labOf(context),
        { works: { status: { type: 'active' } } },
        0
      )
      process.kill(machine.server, 'SIGKILL')
      await expect
        .poll(() => keeperEnded(machine.keeper), {
          timeout: ONE_LOOK_AND_ITS_ANSWERS_MS + A_CROWDED_MAC_GETS_THERE_WITHIN_MS
        })
        .toBe(true)
    },
    TWO_LOOKS_AND_MORE_MS
  )
})

describe('what the first connect of a new Koloft run does with the Codex servers it finds on a machine', () => {
  const aMachineHome = (lab: Lab): { home: string; D: string } => {
    const home = lab.folder()
    const D = path.join(home, '.koloft', 'cx', INSTANCE)
    fs.mkdirSync(D, { recursive: true })
    return { home, D }
  }

  const KEEPER_REST_MS = '1800000'
  const programNamed = (lab: Lab, ...words: string[]): number =>
    lab.run('/bin/sh', ['-c', WAITS_WHILE_THIS_TEST_RUNS, ...words]).pid!
  const aKeeperOf = (lab: Lab, home: string, D: string, key: string): number =>
    programNamed(
      lab,
      'node',
      path.join(home, '.koloft', 'm-1', KEEPER_FILE),
      `${D}/${key}`,
      KEEPER_REST_MS
    )
  const aServerOf = (lab: Lab, D: string, key: string): number =>
    programNamed(lab, 'codex', 'app-server', '--listen', `unix://${D}/${key}.sock`)

  const onTheMachine = (home: string, cmd: string): string =>
    spawnSync('/bin/sh', ['-c', cmd], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home }
    }).stdout

  const aGonePid = (): number => spawnSync('/usr/bin/true').pid

  // ADR-0039
  it('ends only the servers with no live keeper of their own beside them: one whose keeper file is missing, names a dead program, one that is no keeper, the keeper of another server, or a program named like a keeper that keeps no server', async () => {
    const lab = aLab(onTestFinished, expect)
    const { home, D } = aMachineHome(lab)
    const keys = [
      'kept',
      'noKeeperFile',
      'deadKeeper',
      'notAKeeper',
      'keptByAnothersKeeper',
      'namedLikeAKeeper'
    ]
    const servers = Object.fromEntries(keys.map((key) => [key, aServerOf(lab, D, key)]))
    for (const [key, pid] of Object.entries(servers))
      fs.writeFileSync(`${D}/${key}.pid`, String(pid))
    fs.writeFileSync(`${D}/kept.keeper`, String(aKeeperOf(lab, home, D, 'kept')))
    fs.writeFileSync(`${D}/deadKeeper.keeper`, String(aGonePid()))
    fs.writeFileSync(`${D}/notAKeeper.keeper`, String(programNamed(lab, 'something', 'else')))
    fs.writeFileSync(`${D}/keptByAnothersKeeper.keeper`, String(aKeeperOf(lab, home, D, 'kept')))
    fs.writeFileSync(
      `${D}/namedLikeAKeeper.keeper`,
      String(programNamed(lab, 'node', path.join(home, KEEPER_FILE)))
    )

    const sweep = sweepCodexServersCmd(INSTANCE)
    const leftRunning = withoutTheGreeting(sweep, Buffer.from(onTheMachine(home, sweep)))
    expect(leftRunning.toString()).toBe('kept\n')
    await expect
      .poll(() =>
        Object.fromEntries(Object.entries(servers).map(([key, pid]) => [key, processAlive(pid)]))
      )
      .toEqual({
        kept: true,
        noKeeperFile: false,
        deadKeeper: false,
        notAKeeper: false,
        keptByAnothersKeeper: false,
        namedLikeAKeeper: false
      })
  })

  // ADR-0039
  it('Koloft stopping a server there, on “Stop all & quit” or closing its tab, ends its keeper at once and clears every file of that server', async () => {
    const lab = aLab(onTestFinished, expect)
    const { home, D } = aMachineHome(lab)
    const server = aServerOf(lab, D, 'k')
    const keeper = aKeeperOf(lab, home, D, 'k')
    const other = aKeeperOf(lab, home, D, 'other')
    fs.writeFileSync(`${D}/k.pid`, String(server))
    fs.writeFileSync(`${D}/k.keeper`, String(keeper))
    for (const end of ['sock', 'thread', 'log', 'said']) fs.writeFileSync(`${D}/k.${end}`, '')
    fs.writeFileSync(`${D}/other.pid`, String(aGonePid()))
    fs.writeFileSync(`${D}/other.keeper`, String(other))

    onTheMachine(home, stopCodexServerCmd(INSTANCE, 'k'))
    await expect
      .poll(() => [server, keeper, other].map(processAlive), {
        timeout: A_CROWDED_MAC_GETS_THERE_WITHIN_MS
      })
      .toEqual([false, false, true])
    expect(filesOfTheServer(`${D}/k`)).toEqual([])
    expect(filesOfTheServer(`${D}/other`).sort()).toEqual(['other.keeper', 'other.pid'])
  })

  // ADR-0039
  it('Koloft stopping several servers there at once ends each of them, one that is still the tab’s script about to become the server too', async () => {
    const lab = aLab(onTestFinished, expect)
    const { home, D } = aMachineHome(lab)
    const itsScript = path.join(home, '.koloft', 'tabs', 'about-to-start.sh')
    const servers = {
      one: aServerOf(lab, D, 'one'),
      two: aServerOf(lab, D, 'two'),
      aboutToStart: programNamed(lab, 'sh', itsScript, 'start'),
      notAskedFor: aServerOf(lab, D, 'notAskedFor')
    }
    for (const [key, pid] of Object.entries(servers)) fs.writeFileSync(`${D}/${key}.pid`, `${pid}`)

    onTheMachine(home, stopCodexServerCmd(INSTANCE, 'one', 'two', 'aboutToStart'))
    expect(Object.values(servers).map(processAlive)).toEqual([false, false, false, true])
  })

  // ADR-0039 PLATFORM§3
  it('neither a stop nor the sweep ends the tab of another agent there whose script got the pid in a leftover file of a server', async () => {
    const lab = aLab(onTestFinished, expect)
    const { home, D } = aMachineHome(lab)
    const tabOfAnotherAgent = programNamed(
      lab,
      'sh',
      path.join(home, '.koloft', 'tabs', 'of-another-agent.sh'),
      'run'
    )
    for (const cmd of [sweepCodexServersCmd(INSTANCE), stopCodexServerCmd(INSTANCE, 'k')]) {
      fs.writeFileSync(`${D}/k.pid`, String(tabOfAnotherAgent))
      onTheMachine(home, cmd)
      expect(filesOfTheServer(`${D}/k`)).toEqual([])
      expect(processAlive(tabOfAnotherAgent)).toBe(true)
    }
  })

  // ADR-0039
  it('Koloft stopping a server there ends it also where nothing can be written beside it', async () => {
    const lab = aLab(onTestFinished, expect)
    const { home, D } = aMachineHome(lab)
    const server = aServerOf(lab, D, 'k')
    fs.writeFileSync(`${D}/k.pid`, String(server))
    fs.chmodSync(D, 0o500)
    try {
      onTheMachine(home, stopCodexServerCmd(INSTANCE, 'k'))
      expect(processAlive(server)).toBe(false)
    } finally {
      fs.chmodSync(D, 0o700)
    }
  })

  // ADR-0039
  it('Koloft stopping a server there goes on to the end once it reached the machine, though the line it came over hangs up while it waits for that server to end', async () => {
    const lab = aLab(onTestFinished, expect)
    const { home, D } = aMachineHome(lab)
    const server = lab.run('/bin/sh', [
      '-c',
      `trap '' TERM; ${WAITS_WHILE_THIS_TEST_RUNS}`,
      'codex',
      'app-server',
      '--listen',
      `unix://${D}/k.sock`
    ]).pid!
    fs.writeFileSync(`${D}/k.pid`, String(server))
    for (const end of ['sock', 'thread', 'log']) fs.writeFileSync(`${D}/k.${end}`, '')
    const stop = spawn('/bin/sh', ['-c', stopCodexServerCmd(INSTANCE, 'k')], {
      env: { ...process.env, HOME: home },
      detached: true,
      stdio: 'ignore'
    })
    const ended = new Promise<number | null>((closed) => stop.on('close', (code) => closed(code)))
    await pause(WHILE_THE_STOP_WAITS_ON_A_SERVER_THAT_IGNORES_TERM_MS)
    process.kill(-stop.pid!, 'SIGHUP')

    expect(await ended).toBe(0)
    expect(processAlive(server)).toBe(false)
    expect(filesOfTheServer(`${D}/k`)).toEqual([])
  })

  const A_PROGRAM_THAT_ONLY_WAITS = ['-e', 'setTimeout(() => {}, 600000)']

  // ADR-0039
  it('Koloft notes a thread it binds beside the server that runs it once, and only while that server listens', async () => {
    const lab = aLab(onTestFinished, expect)
    const { home, D } = aMachineHome(lab)
    const socket = await new Promise<net.Server>((listening) => {
      const server = net.createServer()
      server.listen(`${D}/k.sock`, () => listening(server))
    })
    try {
      fs.writeFileSync(`${D}/k.thread`, 'earlier-thread\n')
      onTheMachine(home, noteThreadBesideTheServerCmd(INSTANCE, 'k', 'its-thread'))
      onTheMachine(home, noteThreadBesideTheServerCmd(INSTANCE, 'k', 'its-thread'))
      onTheMachine(home, noteThreadBesideTheServerCmd(INSTANCE, 'gone', 'its-thread'))
      expect(fs.readFileSync(`${D}/k.thread`, 'utf8')).toBe('earlier-thread\nits-thread\n')
      expect(fs.readdirSync(D).sort()).toEqual(['k.sock', 'k.thread'])
    } finally {
      socket.close()
    }
  })

  // ADR-0039 ADR-0052
  it('starting a tab’s server again runs that tab’s script to start, with the pass read from stdin in its environment, and is over once the script is, while what the script started runs on', async () => {
    const lab = aLab(onTestFinished, expect)
    const { home } = aMachineHome(lab)
    const tabs = path.join(home, '.koloft', 'tabs')
    fs.mkdirSync(tabs, { recursive: true })
    fs.writeFileSync(
      path.join(tabs, 'pty-t.sh'),
      [
        'printf "%s|%s\\n" "$1" "$KOLOFT_TAB_PASS" > "$HOME/ran"',
        '/bin/sleep 600 &',
        'echo $! > "$HOME/the-server-it-started"',
        'echo started'
      ].join('\n') + '\n'
    )
    const run = spawn('/bin/sh', ['-c', startTheTabServerAgainCmd('pty-t')], {
      env: { ...process.env, HOME: home, KOLOFT_TAB_PASS: '' }
    })
    run.stdin.end('the-tab-pass\n')
    const startedServer = (): number => readNumber(path.join(home, 'the-server-it-started'))
    onTestFinished(() => {
      try {
        process.kill(startedServer(), 'SIGKILL')
      } catch {}
    })
    const over = await Promise.race([
      new Promise<number | null>((closed) => run.on('close', (code) => closed(code))),
      pause(AN_SSH_RUN_ENDS_WITHIN_MS).then(() => 'still waiting on its output' as const)
    ])
    expect(over).toBe(0)
    expect(fs.readFileSync(path.join(home, 'ran'), 'utf8')).toBe('start|the-tab-pass\n')
    expect(processAlive(startedServer())).toBe(true)
  })

  const answerOf = (home: string, thread: string): string[] => {
    const [key, ...env] = (
      onTheMachine(home, serverOfThreadCmd(INSTANCE, thread)).split(`${ANSWER_STARTS}\n`)[1] ?? ''
    )
      .split('\n')
      .filter(Boolean)
    return key ? [key, ...env.sort()] : []
  }

  // ADR-0039 ADR-0069 CODEX§47 PLATFORM§100
  it('a resume finds the server that still holds its thread, with the tab id and pass that server started with and nothing else of its environment, and the folders it was started without the settings of, only while that server listens and its own keeper lives; of a process on that pid that is not that server, it reads no tab id or pass', async () => {
    const lab = aLab(onTestFinished, expect)
    const { home, D } = aMachineHome(lab)
    const keeper = (key: string): number => aKeeperOf(lab, home, D, key)
    const withATabsPass = {
      ...process.env,
      KOLOFT_TAB_ID: 'pty-earlier',
      KOLOFT_TAB_PASS: 'the-servers-own-pass',
      SOMETHING_ELSE: 'not-for-koloft'
    }
    const heldServer = lab.run(
      process.execPath,
      [...A_PROGRAM_THAT_ONLY_WAITS, 'codex', 'app-server', '--listen', `unix://${D}/held.sock`],
      withATabsPass
    ).pid!
    const notItsServer = lab.run(
      process.execPath,
      [...A_PROGRAM_THAT_ONLY_WAITS, 'codex', 'app-server', '--listen', `unix://${D}/held.sock`],
      { ...withATabsPass, KOLOFT_TAB_ID: 'pty-someone-chose' }
    ).pid!
    fs.writeFileSync(`${D}/held.pid`, String(heldServer))
    fs.writeFileSync(`${D}/strange.pid`, String(notItsServer))
    const sockets = await Promise.all(
      ['held', 'keeperGone', 'strange'].map(
        (key) =>
          new Promise<net.Server>((listening) => {
            const server = net.createServer()
            server.listen(`${D}/${key}.sock`, () => listening(server))
          })
      )
    )
    try {
      fs.writeFileSync(`${D}/held.thread`, 'another-thread\nthe-thread\n')
      fs.writeFileSync(`${D}/held.keeper`, String(keeper('held')))
      fs.writeFileSync(`${D}/held.held`, '/work/my app\n/work\n')
      fs.writeFileSync(`${D}/keeperGone.thread`, 'its-thread\n')
      fs.writeFileSync(`${D}/keeperGone.keeper`, String(aGonePid()))
      fs.writeFileSync(`${D}/noSocket.thread`, 'lonely-thread\n')
      fs.writeFileSync(`${D}/noSocket.keeper`, String(keeper('noSocket')))
      fs.writeFileSync(`${D}/strange.thread`, 'a-thread-on-a-reused-pid\n')
      fs.writeFileSync(`${D}/strange.keeper`, String(keeper('strange')))
      await expect
        .poll(() => answerOf(home, 'the-thread'))
        .toEqual([
          'held',
          'KOLOFT_TAB_ID=pty-earlier',
          'KOLOFT_TAB_PASS=the-servers-own-pass',
          'held=/work',
          'held=/work/my app'
        ])
      expect(answerOf(home, 'a-thread-on-a-reused-pid')).toEqual(['strange'])
      for (const thread of ['the-', 'its-thread', 'lonely-thread', 'no-such-thread'])
        expect(answerOf(home, thread)).toEqual([])
    } finally {
      for (const socket of sockets) socket.close()
    }
  })
})
