import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { describe, expect, it, vi } from 'vitest'
import {
  A_CODEX_WHOSE_TAB_SERVER_STAYS_UP,
  KEEPER_REST_MS,
  LONGER_THAN_ANY_OTHER_ANSWER_MS,
  read,
  stops,
  useCodexMachines
} from './helpers/codexOnAMachine'
import {
  A_REPLACED_SERVER_ANSWERS_WITHIN,
  aMachineWithATab,
  anOpenTab,
  aTabWithATurnBehindIt,
  codexThereIs,
  NEVER_REPLACED,
  PASS,
  passTime,
  RUN_THE_FAKE,
  serversAliveOn,
  startAgainThere,
  startThere,
  WORDS_KOLOFT_SENT,
  type TabThere
} from './helpers/codexTabOnAMachine'
import type { ServerStartedAgain } from '../../src/agents/codex/main/codexMachine'
import { SHELL_WROTE_SUFFIX } from '../../src/agents/codex/main/codexHooks'
import { REMOTE_HOOK_DIR } from '../../src/main/remote/paths'
import { remoteSentWordsFile } from '../../src/main/hookFiles'
import { TAB_PASS_ENV } from '../../src/main/tabPass'

useCodexMachines()

// CODEX§34 ADR-0039
describe('when the app-server on the machine dies under an open tab, the relay', () => {
  it('gets the prompt typed next answered, once, by a new server there, on the thread and the screen the tab had', async () => {
    const { m, tab } = await aTabWithATurnBehindIt()
    await tab.killTheServer()
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(tab.timesTheMachineGot('turn/start', 'after')).toBe(1)
    expect(tab.servers()).toHaveLength(2)
    expect(serversAliveOn(m)).toBe(1)
    expect(tab.replaced).toEqual(['none'])
    expect(tab.errors).toEqual([])
  }, 30_000)

  it('starts a new server there and has the thread open on it within about 10 s, though nobody types anything', async () => {
    const { tab } = await aTabWithATurnBehindIt()
    await tab.killTheServer()
    passTime()
    await vi.waitFor(
      () => expect(tab.timesTheMachineGot('thread/resume', tab.threadId)).toBe(1),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
    expect(tab.servers()).toHaveLength(2)
    expect(tab.replaced).toEqual(['none'])
    expect(tab.errors).toEqual([])
  }, 30_000)

  it('says a turn was cut off when one was running, and the screen that then joins again finds the thread idle on the new server, which answers its next prompt', async () => {
    const { tab } = await aTabWithATurnBehindIt()
    tab.type('hold this turn')
    await vi.waitFor(() => expect(tab.turnsStarted()).toBe(2))
    await tab.killTheServer()
    passTime()
    await vi.waitFor(
      () => expect(tab.replaced).toEqual(['cut off']),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
    tab.upstream.newScreen()
    await tab.joinAScreen()
    expect(await tab.resumeOnTheScreen()).toMatchObject({
      result: { thread: { id: tab.threadId, status: { type: 'idle' } } }
    })
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(tab.timesTheMachineGot('turn/start', 'hold')).toBe(1)
    expect(tab.servers()).toHaveLength(2)
    expect(tab.errors).toEqual([])
  }, 30_000)

  // CODEX§47
  it('says a turn was cut off, too, when the turn ran before this screen opened the thread, as in a tab that joins a server kept from before a Koloft restart, and the screen that joins again gets its next prompt answered', async () => {
    const { m, tab: beforeTheRestart } = await aTabWithATurnBehindIt(() => ({
      stopServer: async () => {}
    }))
    beforeTheRestart.type('hold this turn')
    await vi.waitFor(() => expect(beforeTheRestart.turnsStarted()).toBe(2))
    await beforeTheRestart.upstream.stop()

    const tab = await anOpenTab(m, {}, beforeTheRestart.threadId)
    expect(tab.openedAs).toBe('active')
    expect(tab.turnsStarted()).toBe(0)
    await tab.killTheServer()
    passTime()
    await vi.waitFor(
      () => expect(tab.replaced).toEqual(['cut off']),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
    tab.upstream.newScreen()
    await tab.joinAScreen()
    await tab.resumeOnTheScreen()
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(tab.errors).toEqual([])
  }, 30_000)

  const diesAndIsReplacedThreeTimes = async (tab: TabThere): Promise<void> => {
    for (let death = 1; death <= 3; death++) {
      await tab.killTheServer()
      passTime()
      await vi.waitFor(
        () => expect(tab.timesItWasBackOnItsThread()).toBe(death),
        A_REPLACED_SERVER_ANSWERS_WITHIN
      )
    }
    expect(tab.errors).toEqual([])
  }

  // ADR-0039
  it('does not count a server started again longer ago than a keeper lets one rest, so a tab whose server ended three times lives through the next night too', async () => {
    const { tab } = await aTabWithATurnBehindIt()
    await diesAndIsReplacedThreeTimes(tab)
    const now = Date.now
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + KEEPER_REST_MS)
    stops.unshift(() => clock.mockRestore())
    await tab.killTheServer()
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(tab.servers()).toHaveLength(5)
    expect(tab.errors).toEqual([])
  }, 60_000)

  it('replaces three servers for one tab, and at the fourth death says Codex on the machine is no longer running, with the last line the machine gave', async () => {
    const { tab } = await aTabWithATurnBehindIt()
    await diesAndIsReplacedThreeTimes(tab)
    await tab.killTheServer()
    passTime()
    await vi.waitFor(
      () =>
        expect(tab.errors).toEqual([
          'Codex on the machine is no longer running: Connection refused (os error 61)'
        ]),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
    expect(tab.servers()).toHaveLength(4)
  }, 60_000)

  it('says Codex on the machine is no longer running, with the last line Codex printed there, when the new server does not start', async () => {
    const { m, tab } = await aTabWithATurnBehindIt()
    codexThereIs(
      m,
      `#!/bin/sh\n[ "$2" = proxy ] || { echo "starting"; echo "disk is full"; exit 1; } >&2\n${RUN_THE_FAKE}`
    )
    await tab.killTheServer()
    tab.type('after')
    await vi.waitFor(
      () => expect(tab.errors).toEqual(['Codex on the machine is no longer running: disk is full']),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
    expect(tab.replaced).toEqual(NEVER_REPLACED)
  }, 30_000)

  // CODEX§16
  it('says Codex on the machine is no longer running when the thread never had a turn, as no server can open it again', async () => {
    const tab = await anOpenTab(aMachineWithATab())
    await tab.killTheServer()
    tab.type('the first prompt')
    await vi.waitFor(
      () =>
        expect(tab.errors).toEqual([
          expect.stringMatching(/^Codex on the machine is no longer running/)
        ]),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
    expect(tab.answersTo('the first prompt')).toBe(0)
  }, 30_000)

  it('says Codex on the machine is no longer running when the new server cannot open the thread for any other reason, instead of dropping the prompt in silence', async () => {
    const { m, tab } = await aTabWithATurnBehindIt()
    await tab.killTheServer()
    fs.rmSync(path.join(m.koloft, 'sessions', `${tab.threadId}.json`))
    tab.type('after')
    await vi.waitFor(
      () =>
        expect(tab.errors).toEqual([
          expect.stringMatching(/^Codex on the machine is no longer running/)
        ]),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
  }, 30_000)

  it('leaves no server on the machine when the tab is closed while the new one is being started', async () => {
    let tab: TabThere | undefined
    let started: Promise<ServerStartedAgain> | undefined
    let closed: Promise<void> | undefined
    const opened = await aTabWithATurnBehindIt((m) => ({
      startServerAgain: () => {
        started = startAgainThere(m)
        setImmediate(() => (closed = tab!.upstream.stop()))
        return started
      }
    }))
    tab = opened.tab
    await tab.killTheServer()
    tab.type('after')
    await vi.waitFor(() => expect(closed).toBeDefined(), A_REPLACED_SERVER_ANSWERS_WITHIN)
    await Promise.all([closed, started])
    await vi.waitFor(() => expect(serversAliveOn(opened.m)).toBe(0))
    expect(tab.errors).toEqual([])
  }, 30_000)

  it('waits for a new server that takes longer to open a long thread than any other answer may, and then has the prompt typed meanwhile answered once', async () => {
    const { m, tab } = await aTabWithATurnBehindIt((m) => ({
      startServerAgain: () => {
        vi.useFakeTimers({
          toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout']
        })
        return startAgainThere(m)
      }
    }))
    fs.writeFileSync(path.join(m.home, 'fake-codex-delay'), '1500')
    await tab.killTheServer()
    tab.type('after')
    await vi.waitFor(
      () => expect(tab.timesTheMachineGot('thread/resume')).toBe(1),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
    vi.advanceTimersByTime(LONGER_THAN_ANY_OTHER_ANSWER_MS)
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(tab.timesTheMachineGot('turn/start', 'after')).toBe(1)
    expect(tab.errors).toEqual([])
  }, 30_000)
})

// ADR-0052
it('a server started again for a tab gets the pass the tab’s koloft command needs, and that pass is in no file on the machine, while it starts or after, and shows on no command line there', async () => {
  const got = 'pass-this-server-got'
  const filesHoldingIt = 'files-holding-the-pass-while-it-starts'
  const m = aMachineWithATab(
    `#!/bin/sh
[ "$2" = --listen ] || exit 0
ps -Awwo args= > "$HOME/command-lines-while-it-starts"
printf %s "$${TAB_PASS_ENV}" | grep -rlF -f - "$HOME" > "$HOME/${filesHoldingIt}"
printf %s "$${TAB_PASS_ENV}" > "$HOME/${got}"
: > "\${3#unix://}"
exec sleep 30
`
  )
  const bin = path.join(m.home, '.local', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(
    path.join(bin, 'mktemp'),
    '#!/bin/sh\necho made >> "$HOME/temp-files-made"\nexec /usr/bin/mktemp "$HOME/temp.XXXXXX"\n',
    { mode: 0o755 }
  )
  expect(await startAgainThere(m)).toBe('started')
  const pid = Number(read(m.home, '.koloft', 'cx', 'i', 'T.pid'))
  stops.unshift(() => void process.kill(pid, 'SIGKILL'))
  expect(read(m.home, got)).toBe(PASS)
  expect(read(m.home, 'temp-files-made')).toBe('made\n')
  expect(fs.readdirSync(m.home).filter((name) => name.startsWith('temp.'))).toEqual([])
  expect(read(m.home, filesHoldingIt)).toBe('')
  fs.rmSync(path.join(m.home, got))
  const holdingThePass = fs
    .readdirSync(m.home, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && read(f.parentPath, f.name).includes(PASS))
  expect(holdingThePass).toEqual([])
  expect(execFileSync('ps', ['-Awwo', 'args='], { encoding: 'utf8' })).not.toContain(PASS)
})

it('a server started again for a tab keeps the list of files the tab’s shell commands wrote and the owner’s words noted since the tab started, or notes the handed-over ones again once the keeper wiped them, where the first start clears that list and notes the words handed over; what Koloft itself sent is noted once', async () => {
  const m = aMachineWithATab(A_CODEX_WHOSE_TAB_SERVER_STAYS_UP)
  const list = path.join(REMOTE_HOOK_DIR.replace('$HOME', m.home), `T${SHELL_WROTE_SUFFIX}`)
  const sent = remoteSentWordsFile('T').replace('$HOME', m.home)
  const tabFiles = path.join(m.home, '.koloft', 'cx', 'i')
  const pidFile = path.join(tabFiles, 'T.pid')
  const said = path.join(tabFiles, 'T.said')
  const saidFiles = (): string[] =>
    fs.readdirSync(tabFiles).filter((name) => name.startsWith('T.said'))
  const killItAfterTheTest = (): void => {
    const pid = Number(read(pidFile))
    stops.unshift(() => void process.kill(pid, 'SIGKILL'))
  }
  fs.mkdirSync(path.dirname(list), { recursive: true })
  fs.writeFileSync(list, 'left by an earlier run\n')
  expect((await startThere(m)).code).toBe(0)
  killItAfterTheTest()
  expect(fs.existsSync(list)).toBe(false)
  expect(read(said)).toContain('handed over as the tab started')
  const handedOver = saidFiles()
  fs.writeFileSync(list, 'written.txt\n')
  for (const name of handedOver) fs.rmSync(path.join(tabFiles, name))
  fs.writeFileSync(said, 'said since\n')
  expect(await startAgainThere(m)).toBe('started')
  killItAfterTheTest()
  expect(read(list)).toBe('written.txt\n')
  expect(saidFiles()).toEqual(['T.said'])
  expect(read(said)).toBe('said since\n')

  for (const name of fs.readdirSync(tabFiles)) fs.rmSync(path.join(tabFiles, name))
  expect(await startAgainThere(m)).toBe('started')
  killItAfterTheTest()
  expect(read(list)).toBe('written.txt\n')
  expect(saidFiles()).toEqual(handedOver)
  expect(read(said)).toContain('handed over as the tab started')
  expect(read(sent)).toBe(WORDS_KOLOFT_SENT)
})
