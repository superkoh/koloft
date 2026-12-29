import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { describe, expect, it, vi } from 'vitest'
import {
  aMachine,
  KEEPER_REST_MS,
  read,
  stops,
  useCodexMachines,
  type Machine
} from './helpers/codexOnAMachine'
import { NODE_ENDS_WITH_THIS_TEST, THIS_TEST_RUNS } from './helpers/endsWithThisTest'
import {
  codexTabScript,
  ENSURE_CODEX_FILE,
  startTheTabServerAgainCmd,
  THE_SERVER_STILL_RUNS_EXIT
} from '../../src/agents/codex/main/codexMachine'
import { processAlive } from '../e2e/helpers/processAlive'

useCodexMachines()

// CODEX§16 ADR-0066
describe('Codex tabs that start on one machine at the same moment, where each installs its own Codex version into the one folder there', () => {
  const OLDER = '1.0.0'
  const NEWER = '2.0.0'
  const SAYS_IT_GOES_NEXT = /another Codex tab is starting on this machine/g
  const A_WAITING_TAB_LOOKED_SEVERAL_TIMES_MS = 1000
  const A_TAB_THAT_WAITS_FOR_NOBODY_IS_UP_WITHIN_MS = 10_000

  const AN_INSTALL_OF_A_VERSION = `echo "installs $1" >> "$HOME/what-happened"
while [ -e "$HOME/install-$1-hangs" ] && ${THIS_TEST_RUNS}; do sleep 0.05; done
[ -e "$HOME/install-$1-fails" ] && exit 4
bin="$HOME/.koloft/codex-cli/bin"
sed "s/VERSION/$1/" "$HOME/codex-of-a-version" > "$bin/codex.$$"
chmod 755 "$bin/codex.$$"
sleep 0.2
mv -f "$bin/codex.$$" "$bin/codex"
sleep 0.2
[ "$("$bin/codex" --version)" = "codex-cli $1" ] || { echo "another Codex took the place of $1"; exit 4; }
`
  const A_CODEX_OF_A_VERSION = `#!/bin/sh
[ "$1" = --version ] && { echo 'codex-cli VERSION'; exit 0; }
[ "$2" = --listen ] || exit 0
sleep 0.3
[ -e "$HOME/server-VERSION-dies" ] && exit 1
echo 'server up VERSION' >> "$HOME/what-happened"
echo VERSION > "\${3#unix://}.version"
exec ${JSON.stringify(process.execPath)} -e '${NODE_ENDS_WITH_THIS_TEST} require("net").createServer().listen(process.argv[1])' "\${3#unix://}"
`

  interface TabStart {
    pid: number
    said(): string
    ended: Promise<number | null>
  }

  const machineOfTwoVersions = (): Machine => {
    const m = aMachine()
    fs.writeFileSync(
      path.join(m.home, '.koloft', 'm-1', ENSURE_CODEX_FILE),
      AN_INSTALL_OF_A_VERSION
    )
    fs.writeFileSync(path.join(m.home, 'codex-of-a-version'), A_CODEX_OF_A_VERSION)
    fs.mkdirSync(path.join(m.home, '.koloft', 'tabs'))
    return m
  }

  const servers = (m: Machine): string => path.join(m.home, '.koloft', 'cx', 'i')
  const turn = (m: Machine): string => path.join(m.home, '.koloft', 'codex-cli.turn')
  const mark = (m: Machine, name: string): void => fs.writeFileSync(path.join(m.home, name), '')

  const run = (m: Machine, command: string, input = ''): TabStart => {
    const child = spawn('/bin/sh', ['-c', command], {
      env: { PATH: '/usr/bin:/bin', HOME: m.home },
      detached: true
    })
    stops.unshift(() => killed(-child.pid!))
    let said = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => (said += String(d)))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    return {
      pid: child.pid!,
      said: () => said,
      ended: new Promise((resolve) => child.on('exit', resolve))
    }
  }

  const killed = (pid: number): void => {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }

  const serverPid = (m: Machine, tab: string): number => Number(read(servers(m), `${tab}.pid`))

  const tabOn = (m: Machine, tab: string, version: string): void => {
    fs.writeFileSync(
      path.join(m.home, '.koloft', 'tabs', `${tab}.sh`),
      codexTabScript({
        tabId: tab,
        serverKey: tab,
        keeperRestMs: KEEPER_REST_MS,
        instance: 'i',
        machineName: 'm-1',
        version,
        knownBadVersions: [],
        cwd: m.cwd,
        trust: [],
        env: {},
        config: [],
        hookTrust: [],
        agentTools: false,
        browserControl: false,
        docsSkill: false,
        loginPath: '/usr/bin'
      })
    )
    stops.unshift(() => {
      if (fs.existsSync(path.join(servers(m), `${tab}.pid`))) killed(serverPid(m, tab))
    })
  }

  const opens = (m: Machine, tab: string, before = ''): TabStart =>
    run(m, `${before}exec sh "$HOME/.koloft/tabs/${tab}.sh" start`)

  const happened = (m: Machine): string[] => {
    const file = path.join(m.home, 'what-happened')
    return fs.existsSync(file) ? read(file).trim().split('\n') : []
  }
  const timesItSaidItGoesNext = (tab: TabStart): number =>
    tab.said().match(SAYS_IT_GOES_NEXT)?.length ?? 0

  const runsItsOwn = (m: Machine, tab: string, version: string): void => {
    expect(processAlive(serverPid(m, tab))).toBe(true)
    expect(read(servers(m), `${tab}.sock.version`)).toBe(`${version}\n`)
  }
  const oneAfterTheOther = (first: string, second: string): string[] =>
    [first, second].flatMap((version) => [`installs ${version}`, `server up ${version}`])
  const eachRunsItsOwnAndWentInTurn = (m: Machine): void => {
    runsItsOwn(m, 'T1', OLDER)
    runsItsOwn(m, 'T2', NEWER)
    expect([oneAfterTheOther(OLDER, NEWER), oneAfterTheOther(NEWER, OLDER)]).toContainEqual(
      happened(m)
    )
  }

  const aTabThatHoldsTheOthersUp = async (
    m: Machine,
    tab: string,
    v: string
  ): Promise<TabStart> => {
    mark(m, `install-${v}-hangs`)
    const itsStart = opens(m, tab)
    await vi.waitFor(() => expect(happened(m)).toEqual([`installs ${v}`]), { timeout: 10_000 })
    return itsStart
  }
  const goesNext = (tab: TabStart): Promise<void> =>
    vi.waitFor(() => expect(timesItSaidItGoesNext(tab)).toBe(1), { timeout: 10_000 })

  it('each end up with a running server of their own version, one after the other, also when both servers are killed and both tabs start theirs again at once', async () => {
    const machines = Array.from({ length: 4 }, machineOfTwoVersions)
    for (const m of machines) {
      tabOn(m, 'T1', OLDER)
      tabOn(m, 'T2', NEWER)
    }
    const opened = machines.flatMap((m) => [opens(m, 'T1'), opens(m, 'T2')])
    expect(await Promise.all(opened.map((tab) => tab.ended))).toEqual(opened.map(() => 0))
    machines.forEach(eachRunsItsOwnAndWentInTurn)

    for (const m of machines) {
      for (const tab of ['T1', 'T2']) killed(serverPid(m, tab))
      fs.rmSync(path.join(m.home, 'what-happened'))
    }
    const again = machines.flatMap((m) =>
      ['T1', 'T2'].map((tab) => run(m, startTheTabServerAgainCmd(tab), 'pass\n'))
    )
    expect(await Promise.all(again.map((tab) => tab.ended))).toEqual(again.map(() => 0))
    machines.forEach(eachRunsItsOwnAndWentInTurn)
  }, 60_000)

  it('the second waits as long as the first one takes, and says once, in its own terminal only, that another tab is starting and it goes next', async () => {
    const m = machineOfTwoVersions()
    tabOn(m, 'T1', OLDER)
    tabOn(m, 'T2', NEWER)
    const first = await aTabThatHoldsTheOthersUp(m, 'T1', OLDER)
    const second = opens(m, 'T2')
    await goesNext(second)
    await new Promise((resolve) => setTimeout(resolve, A_WAITING_TAB_LOOKED_SEVERAL_TIMES_MS))
    expect(happened(m)).toEqual([`installs ${OLDER}`])
    fs.rmSync(path.join(m.home, `install-${OLDER}-hangs`))
    expect(await Promise.all([first.ended, second.ended])).toEqual([0, 0])
    expect(happened(m)).toEqual(oneAfterTheOther(OLDER, NEWER))
    expect([first, second].map(timesItSaidItGoesNext)).toEqual([0, 1])
  }, 30_000)

  it.each([
    ['its install fails', `install-${OLDER}-fails`, 4],
    ['its server does not come up', `server-${OLDER}-dies`, 5]
  ])(
    'the next one goes on when the start of the one before it fails because %s, and the failed one still ends with its own exit code',
    async (_, whatGoesWrong, code) => {
      const m = machineOfTwoVersions()
      tabOn(m, 'T1', OLDER)
      tabOn(m, 'T2', NEWER)
      const first = await aTabThatHoldsTheOthersUp(m, 'T1', OLDER)
      const second = opens(m, 'T2')
      await goesNext(second)
      mark(m, whatGoesWrong)
      fs.rmSync(path.join(m.home, `install-${OLDER}-hangs`))
      expect(await Promise.all([first.ended, second.ended])).toEqual([code, 0])
      runsItsOwn(m, 'T2', NEWER)
    },
    30_000
  )

  it('one that already waits goes on once the start before it is killed in the middle', async () => {
    const m = machineOfTwoVersions()
    tabOn(m, 'T1', OLDER)
    tabOn(m, 'T2', NEWER)
    const first = await aTabThatHoldsTheOthersUp(m, 'T1', OLDER)
    const second = opens(m, 'T2')
    await goesNext(second)
    killed(-first.pid)
    expect(await second.ended).toBe(0)
    runsItsOwn(m, 'T2', NEWER)
  }, 30_000)

  it.each([
    ['belongs to no program now', async () => String(await deadPid()), ''],
    [
      'now belongs to some other program',
      async () => {
        const other = spawn('/bin/sleep', ['600'], { stdio: 'ignore' })
        stops.push(() => void other.kill('SIGKILL'))
        return String(other.pid)
      },
      ''
    ],
    [
      'the machine gave, after it restarted, to the very tab that starts now',
      async () => 'nobody',
      'ln -sfn $$ "$HOME/.koloft/codex-cli.turn"; '
    ]
  ])(
    'what a start cut off by a restart left behind holds nobody up when its process number %s',
    async (_, numberLeft, asItStarts) => {
      const m = machineOfTwoVersions()
      tabOn(m, 'T1', OLDER)
      fs.symlinkSync(await numberLeft(), turn(m))
      const tab = opens(m, 'T1', asItStarts)
      await vi.waitFor(() => expect(happened(m)).toContain(`server up ${OLDER}`), {
        timeout: A_TAB_THAT_WAITS_FOR_NOBODY_IS_UP_WITHIN_MS
      })
      expect(await tab.ended).toBe(0)
      expect(timesItSaidItGoesNext(tab)).toBe(0)
      runsItsOwn(m, 'T1', OLDER)
    },
    30_000
  )

  const deadPid = async (): Promise<number> => {
    const gone = spawn('/usr/bin/true', { stdio: 'ignore' })
    await new Promise((resolve) => gone.on('exit', resolve))
    return gone.pid!
  }

  it('still go one after the other when a restart of the machine cut a start off and left its turn behind', async () => {
    const left = String(await deadPid())
    const machines = Array.from({ length: 12 }, machineOfTwoVersions)
    for (const m of machines) {
      tabOn(m, 'T1', OLDER)
      tabOn(m, 'T2', NEWER)
      fs.symlinkSync(left, turn(m))
    }
    const opened = machines.flatMap((m) => [opens(m, 'T1'), opens(m, 'T2')])
    const codes = await Promise.all(opened.map((tab) => tab.ended))
    const notInTurn = machines
      .map(happened)
      .filter((events) => events[1] !== events[0]!.replace('installs', 'server up'))
    expect(notInTurn).toEqual([])
    expect(codes).toEqual(opened.map(() => 0))
    machines.forEach(eachRunsItsOwnAndWentInTurn)
  }, 60_000)

  it('one whose server already runs does not wait for the one that is starting', async () => {
    const m = machineOfTwoVersions()
    tabOn(m, 'T1', OLDER)
    tabOn(m, 'T2', NEWER)
    expect(await opens(m, 'T2').ended).toBe(0)
    fs.rmSync(path.join(m.home, 'what-happened'))
    await aTabThatHoldsTheOthersUp(m, 'T1', OLDER)
    const joins = opens(m, 'T2')
    const startsAgain = run(m, startTheTabServerAgainCmd('T2'), 'pass\n')
    expect(await Promise.all([joins.ended, startsAgain.ended])).toEqual([
      0,
      THE_SERVER_STILL_RUNS_EXIT
    ])
    expect([joins, startsAgain].map(timesItSaidItGoesNext)).toEqual([0, 0])
    expect(happened(m)).toEqual([`installs ${OLDER}`])
  }, 30_000)

  it.each([
    ['is opened', (m: Machine) => opens(m, 'T1'), 0],
    [
      'has its server started again',
      (m: Machine) => run(m, startTheTabServerAgainCmd('T1'), 'pass\n'),
      THE_SERVER_STILL_RUNS_EXIT
    ]
  ])(
    'one that %s while a start of that very tab is still under way joins the server of that start, and one server is left running, not two',
    async (_, startsOnceMore, code) => {
      const m = machineOfTwoVersions()
      tabOn(m, 'T1', OLDER)
      const first = await aTabThatHoldsTheOthersUp(m, 'T1', OLDER)
      const second = startsOnceMore(m)
      await new Promise((resolve) => setTimeout(resolve, A_WAITING_TAB_LOOKED_SEVERAL_TIMES_MS))
      fs.rmSync(path.join(m.home, `install-${OLDER}-hangs`))
      expect(await Promise.all([first.ended, second.ended])).toEqual([0, code])
      expect(happened(m)).toEqual([`installs ${OLDER}`, `server up ${OLDER}`])
      runsItsOwn(m, 'T1', OLDER)
    },
    30_000
  )

  it.each([
    ['nothing is there yet', false],
    ['a start cut off by a restart left its turn there', true]
  ])(
    'one goes on after a moment, and its server comes up, where the turn cannot be taken because the folder cannot be written and %s',
    async (_, aTurnWasLeft) => {
      const m = machineOfTwoVersions()
      tabOn(m, 'T1', OLDER)
      tabOn(m, 'T2', NEWER)
      expect(await opens(m, 'T1').ended).toBe(0)
      if (aTurnWasLeft) fs.symlinkSync(String(await deadPid()), turn(m))
      fs.chmodSync(path.join(m.home, '.koloft'), 0o500)
      stops.unshift(() => fs.chmodSync(path.join(m.home, '.koloft'), 0o700))
      const tab = opens(m, 'T2')
      await vi.waitFor(() => expect(happened(m)).toContain(`server up ${NEWER}`), {
        timeout: A_TAB_THAT_WAITS_FOR_NOBODY_IS_UP_WITHIN_MS
      })
      expect(await tab.ended).toBe(0)
      runsItsOwn(m, 'T2', NEWER)
    },
    30_000
  )
})
