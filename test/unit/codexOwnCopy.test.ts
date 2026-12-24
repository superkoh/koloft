import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { execFile, spawn } from 'child_process'
import { promisify } from 'util'
import { app } from 'electron'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-own-copy-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

afterAll(() => fs.rmSync(app.getPath('userData'), { recursive: true, force: true }))

interface ServerStart {
  binary: string
  env?: NodeJS.ProcessEnv
}

const box = vi.hoisted(() => ({
  tested: '',
  servers: [] as unknown[],
  startsWaitFor: undefined as Promise<void> | undefined,
  officialInstalls: [] as { command: string; env: NodeJS.ProcessEnv }[],
  lsofCannotRun: false,
  foldersLsofWasAskedAbout: [] as string[]
}))

vi.mock('child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('child_process')>()
  const { promisify } = await import('node:util')
  type Ended = (error: Error | null, stdout: string, stderr: string) => void
  const execFile = (file: string, args: string[], ...rest: [Ended]): unknown => {
    if (file !== '/usr/sbin/lsof') return real.execFile(file, args, ...rest)
    box.foldersLsofWasAskedAbout.push(args.at(-1)!)
    return real.execFile(box.lsofCannotRun ? '/no/such/lsof' : file, args, ...rest)
  }
  return {
    ...real,
    execFile: Object.assign(execFile, {
      [promisify.custom]: promisify(real.execFile)
    }),
    spawn: (file: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
      const command = args.at(-1) ?? ''
      if (!command.includes('https://')) return real.spawn(file, args, options)
      box.officialInstalls.push({ command, env: options.env })
      return real.spawn('/usr/bin/true', [], options)
    }
  }
})

vi.mock('../../src/agents/codex/shared/codexMinimum', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/agents/codex/shared/codexMinimum')>()),
  testedCodexVersion: () => box.tested
}))

vi.mock('../../src/agents/codex/main/codexTransport', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/agents/codex/main/codexTransport')>()
  const { CodexRpcThatListsNoHooks } = await import('./helpers/codexRpcStub')
  return {
    ...real,
    createCodexTransport: async (options: unknown) => {
      box.servers.push(options)
      return {
        url: 'unix:///test/rpc.sock',
        relayDir: '/test',
        kept: () => undefined,
        stop: async () => {},
        request: async () => ({})
      }
    },
    CodexRpc: class {
      private rpc = new CodexRpcThatListsNoHooks()
      close = this.rpc.close
      request: typeof this.rpc.request = async (method, params) => {
        if (method === 'config/read') await box.startsWaitFor
        return this.rpc.request(method, params)
      }
    }
  }
})

import { MIN_CODEX_VERSION } from '../../src/agents/codex/shared/codexMinimum'
import { codexHomeAccounts, codexHomeOf } from '../../src/agents/codex/main/codexAccounts'
import type { CodexSessions } from '../../src/agents/codex/main/codexSessions'
import {
  A_COPY_NOBODY_USED_IS_KEPT_FOR_MS,
  DOWNLOAD_AGAIN_AFTER_MS,
  WAITS_FOR_AN_UPDATE_AT_MOST_MS
} from '../../src/agents/kit/main/ownCopy'
import { forgetAgentsInLoginShell } from '../../src/main/loginShell'
import { terminalSignInsOf } from '../../src/main/terminalSignIn'
import {
  codexSessionsIn,
  filesUnder,
  makeWorld,
  ON_THE_MACHINE,
  recordingPty,
  type TabStarted,
  type World
} from './helpers/agentTabs'

const OLDER = '9.4.1'
const TESTED = '9.5.3'
const NEWER = '9.6.0'
const TOO_OLD = '0.0.1'
const NOT_TESTED_WITH = /newer than the version Koloft was tested with/
const MINUTE_MS = 60_000
const LONGER_THAN_ONE_LOGIN_SHELL_ANSWERS_FOR_MS = 31_000

const ENV_THE_TESTS_SET = [
  'SHELL',
  'ZDOTDIR',
  'KOLOFT_TEST_TOOL_INSTALLER',
  'KOLOFT_TEST_BACKGROUND',
  'KOLOFT_CODEX_CMD'
]

let world: World
let sessions: CodexSessions
let tabs: TabStarted[]
let behindTheTabs: Promise<void>[]
let said: string[]
let ranOnTheMachine: string[]
let logged: ReturnType<typeof vi.spyOn>
let envBefore: Record<string, string | undefined>

const inHome = (name: string): string => path.join(world.home, name)
const personsCodex = (): string => inHome('persons-bin/codex')
const koloftsFolder = (): string => path.join(world.userData, 'codex-cli')
const folderOf = (version: string): string => path.join(koloftsFolder(), version)
const copyOf = (version: string): string =>
  path.join(folderOf(version), 'packages/standalone/current/bin/codex')

const A_VALUE_THE_TESTED_CODEX_STOPS_AT = 'a-value-only-a-newer-codex-knows'

const codexThatSays = (version: string): string => `#!/bin/sh
echo "${version} $*" >> "${inHome('asked')}"
[ "$1" != --version ] || echo "codex-cli ${version}"
[ "$1" != features ] || ! grep -qs ${A_VALUE_THE_TESTED_CODEX_STOPS_AT} "$HOME/.codex/config.toml"
`

function thePersonsSettingsHold(line: string): void {
  fs.mkdirSync(inHome('.codex'), { recursive: true })
  fs.writeFileSync(inHome('.codex/config.toml'), line)
}

function writeProgram(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, { mode: 0o755 })
}

const thePersonHas = (version: string): void => writeProgram(personsCodex(), codexThatSays(version))

function koloftHas(version: string, text = codexThatSays(version)): void {
  const standalone = path.join(folderOf(version), 'packages/standalone')
  const release = path.join(standalone, 'releases', `${version}-test-mac`)
  writeProgram(path.join(release, 'bin/codex'), text)
  fs.symlinkSync(release, path.join(standalone, 'current'))
}

function nobodyUsedTheCopyFor(version: string, ms: number): void {
  const at = new Date(Date.now() - ms)
  fs.utimesSync(folderOf(version), at, at)
}

const linesOf = (name: string): string[] =>
  fs.existsSync(inHome(name)) ? fs.readFileSync(inHome(name), 'utf8').trim().split('\n') : []

const installs = (): string[] => linesOf('installs')

const theDownload = {
  holds: (): void => fs.writeFileSync(inHome('installer-holds'), ''),
  goesOn: (): void => fs.rmSync(inHome('installer-holds'), { force: true }),
  does: (line: string): void => fs.writeFileSync(inHome('installer-first'), line),
  works: (): void => fs.rmSync(inHome('installer-first'), { force: true })
}

const THE_COPY_IT_LEAVES_DOES_NOT_RUN = `
bin="$CODEX_HOME/packages/standalone/current/bin"
mkdir -p "$bin"
printf '#!/bin/sh\\nexit 1\\n' > "$bin/codex"
chmod 755 "$bin/codex"
exit 0`

const theProfileNow = (line: string): void => {
  fs.appendFileSync(inHome('.zshrc'), `${line}\n`)
  later(LONGER_THAN_ONE_LOGIN_SHELL_ANSWERS_FOR_MS)
}

function noteWhatRunsBehindTheTabs(): void {
  const behind = sessions['updateBehindThisTab'].bind(sessions)
  sessions['updateBehindThisTab'] = () => {
    const ended = behind()
    behindTheTabs.push(ended)
    return ended
  }
}

const whatRunsBehindTheTabsEnded = (): Promise<unknown> => Promise.all(behindTheTabs)

function writeInstaller(): void {
  writeProgram(
    inHome('installer'),
    `#!/bin/sh
echo "$1 into $CODEX_HOME" >> "${inHome('installs')}"
while [ -f "${inHome('installer-holds')}" ]; do
  echo working > "${inHome('installer-works')}"
  /bin/sleep 0.02
done
[ ! -f "${inHome('installer-first')}" ] || . "${inHome('installer-first')}"
version=$(cat "${inHome('tested')}")
release="$CODEX_HOME/packages/standalone/releases/$version-test-mac"
rm -rf "$CODEX_HOME/packages/standalone/releases"
mkdir -p "$release/bin"
cp "${inHome('tested-codex')}" "$release/bin/codex"
chmod 755 "$release/bin/codex"
ln -sfn "$release" "$CODEX_HOME/packages/standalone/current"
echo installed
`
  )
}

function koloftIsTestedWith(version: string): void {
  box.tested = version
  fs.writeFileSync(inHome('tested'), version)
  fs.writeFileSync(inHome('tested-codex'), codexThatSays(version))
}

const start = (tabId: string, cwd = world.repo): Promise<{ id: string }> =>
  sessions.launch({ kind: 'codex', cwd, tabId })

const serverOf = (nth: number): ServerStart => box.servers[nth] as ServerStart

const programOf = (tabId: string): string | undefined => {
  const nth = tabs.findIndex((tab) => tab.id === tabId)
  if (nth < 0) return undefined
  const { binary } = serverOf(nth)
  expect(tabs[nth].argv!.join('\n')).toContain(binary)
  return binary
}

const aTabThatStartsRuns = async (tabId: string): Promise<string | undefined> => {
  await start(tabId)
  return programOf(tabId)
}

const theCopyArrives = (version = box.tested): Promise<unknown> =>
  vi.waitFor(
    async () =>
      expect(await sessions.availability()).toMatchObject({ version, isKoloftsCopy: true }),
    { timeout: 15_000 }
  )

const theLogSays = (text: string | RegExp): Promise<unknown> =>
  vi.waitFor(
    () =>
      expect(logged.mock.calls.map((line: unknown[]) => line.map(String).join(' '))).toEqual(
        expect.arrayContaining([expect.stringMatching(text)])
      ),
    { timeout: 15_000 }
  )

const later = (ms: number): void => void vi.setSystemTime(Date.now() + ms)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
  envBefore = Object.fromEntries(ENV_THE_TESTS_SET.map((name) => [name, process.env[name]]))
  world = makeWorld()
  box.servers = []
  box.officialInstalls = []
  box.startsWaitFor = undefined
  box.lsofCannotRun = false
  box.foldersLsofWasAskedAbout = []
  said = []
  ranOnTheMachine = []
  koloftIsTestedWith(TESTED)
  writeInstaller()
  process.env.SHELL = '/bin/zsh'
  process.env.ZDOTDIR = world.home
  process.env.KOLOFT_TEST_TOOL_INSTALLER = inHome('installer')
  delete process.env.KOLOFT_TEST_BACKGROUND
  delete process.env.KOLOFT_CODEX_CMD
  fs.writeFileSync(
    inHome('.zshrc'),
    `export PATH="${path.dirname(personsCodex())}:${inHome('other-bin')}:/usr/bin:/bin"\nexport FROM_THE_PROFILE=first\n`
  )
  forgetAgentsInLoginShell()
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const pty = recordingPty('unused')
  tabs = pty.started
  sessions = codexSessionsIn(world, pty.pty, {
    ranOnTheMachine,
    run: () => ({ code: 0 }),
    error: (message) => said.push(message)
  })
  behindTheTabs = []
  noteWhatRunsBehindTheTabs()
})

afterEach(async () => {
  await sessions.stopAll()
  theDownload.goesOn()
  await whatRunsBehindTheTabsEnded()
  vi.useRealTimers()
  logged.mockRestore()
  for (const [name, value] of Object.entries(envBefore))
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  forgetAgentsInLoginShell()
  await world.gone()
})

// ADR-0066
describe("Koloft's own copy of the Codex it was tested with", () => {
  it.each([
    { theirs: NEWER, notices: 1 },
    { theirs: OLDER, notices: 0 }
  ])(
    "while the copy is missing, the first tab starts at once on the person's $theirs, and a tab started after the copy arrived runs the tested one; the first tab and the person's Codex are left alone, and only a tab on a newer one than tested says so",
    async ({ theirs, notices }) => {
      thePersonHas(theirs)
      theDownload.holds()
      expect(await aTabThatStartsRuns('first')).toBe(personsCodex())
      await vi.waitFor(() => expect(installs()).toEqual([`codex into ${folderOf(TESTED)}`]))
      expect(said.filter((line) => NOT_TESTED_WITH.test(line))).toHaveLength(notices)

      theDownload.goesOn()
      await theCopyArrives()
      expect(await aTabThatStartsRuns('second')).toBe(copyOf(TESTED))
      expect(said).toHaveLength(notices)
      expect(sessions.hasTab('first')).toBe(true)
      expect(fs.readFileSync(personsCodex(), 'utf8')).toBe(codexThatSays(theirs))
      expect(installs()).toHaveLength(1)
    }
  )

  it.each([
    { theirs: 'newer than it', have: () => thePersonHas(NEWER) },
    { theirs: 'older than it', have: () => thePersonHas(OLDER) },
    { theirs: 'older than the oldest Koloft supports', have: () => thePersonHas(TOO_OLD) },
    { theirs: 'not on this Mac', have: () => {} },
    {
      theirs: 'one that does not run',
      have: () => writeProgram(personsCodex(), '#!/bin/sh\nexit 1\n')
    }
  ])(
    "runs Koloft's copy of the tested version, with no notice and no download, when the person's Codex is $theirs",
    async ({ have }) => {
      have()
      koloftHas(TESTED)
      expect(await aTabThatStartsRuns('tab')).toBe(copyOf(TESTED))
      expect(await sessions.availability()).toMatchObject({ version: TESTED, isKoloftsCopy: true })
      expect(said).toEqual([])
      expect(installs()).toEqual([])
    }
  )

  it("a person's Codex newer than tested, with a setting of theirs the tested version stops at, stays in use and is called newer than tested, though Koloft's copy is there; once they take that setting out, tabs run the copy again", async () => {
    thePersonHas(NEWER)
    koloftHas(TESTED)
    thePersonsSettingsHold(`mode = "${A_VALUE_THE_TESTED_CODEX_STOPS_AT}"\n`)
    expect(await aTabThatStartsRuns('first')).toBe(personsCodex())
    expect(said).toEqual([expect.stringMatching(NOT_TESTED_WITH)])
    await whatRunsBehindTheTabsEnded()
    expect(await aTabThatStartsRuns('second')).toBe(personsCodex())
    expect(await sessions.availability()).toMatchObject({ version: NEWER, isKoloftsCopy: false })

    thePersonsSettingsHold('')
    await sessions.availability({ force: true })
    expect(await aTabThatStartsRuns('third')).toBe(copyOf(TESTED))
    expect(said).toHaveLength(1)
  })

  it.each([
    { theirs: 'older than it', have: () => thePersonHas(OLDER) },
    { theirs: 'not on this Mac', have: () => {} }
  ])(
    "runs Koloft's copy without asking it first whether it can read the person's settings, when the person's Codex is $theirs",
    async ({ have }) => {
      have()
      koloftHas(TESTED)
      thePersonsSettingsHold(`mode = "${A_VALUE_THE_TESTED_CODEX_STOPS_AT}"\n`)
      expect(await aTabThatStartsRuns('tab')).toBe(copyOf(TESTED))
      expect(linesOf('asked')).toContain(`${TESTED} --version`)
      expect(linesOf('asked')).not.toContain(`${TESTED} features list`)
    }
  )

  it.each([
    { copy: 'no copy', have: () => {} },
    { copy: 'a copy of it too', have: () => koloftHas(TESTED) },
    { copy: 'a copy of an older one', have: () => koloftHas(OLDER) }
  ])(
    "runs the person's own Codex and downloads nothing when it is exactly the tested version, with $copy in Koloft's folder",
    async ({ have }) => {
      thePersonHas(TESTED)
      have()
      expect(await aTabThatStartsRuns('first')).toBe(personsCodex())
      expect(await aTabThatStartsRuns('second')).toBe(personsCodex())
      expect(await sessions.availability({ force: true })).toMatchObject({
        version: TESTED,
        isKoloftsCopy: false
      })
      expect(installs()).toEqual([])
    }
  )

  it('looks at the Mac again before it downloads: a person who meanwhile updated their own Codex to the tested version causes no download, and the next tab runs theirs', async () => {
    thePersonHas(OLDER)
    expect(await sessions.availability()).toMatchObject({ version: OLDER })
    thePersonHas(TESTED)
    await start('first')
    await vi.waitFor(async () =>
      expect(await sessions.availability()).toMatchObject({ version: TESTED })
    )
    expect(await aTabThatStartsRuns('second')).toBe(personsCodex())
    expect(installs()).toEqual([])
  })

  it('with only a copy of an older tested version there, a tab starts on that copy at once and the next one runs the version that arrived behind it', async () => {
    koloftHas(OLDER)
    theDownload.holds()
    expect(await aTabThatStartsRuns('first')).toBe(copyOf(OLDER))
    theDownload.goesOn()
    await theCopyArrives()
    expect(await aTabThatStartsRuns('second')).toBe(copyOf(TESTED))
  })

  it('a copy newer than the tested version, as another running Koloft can put there, is never run and is left in place: a tab runs the newest copy that is not newer', async () => {
    koloftHas(TOO_OLD)
    koloftHas(OLDER)
    koloftHas(NEWER)
    expect(await aTabThatStartsRuns('first')).toBe(copyOf(OLDER))
    await theCopyArrives()
    expect(await aTabThatStartsRuns('second')).toBe(copyOf(TESTED))
    expect(fs.existsSync(copyOf(NEWER))).toBe(true)
    expect(said).toEqual([])
  })

  it('once a new version arrived, a version nobody used for seven days is removed, unless a process still holds it open; one used since, one a tab was just started on and the tested one stay', async () => {
    const DAY_MS = 24 * 60 * 60_000
    expect(A_COPY_NOBODY_USED_IS_KEPT_FOR_MS).toBe(7 * DAY_MS)
    const [HELD_OPEN, USED_SINCE, UNUSED] = ['9.1.0', '9.2.0', '9.9.0']
    for (const version of [HELD_OPEN, USED_SINCE, OLDER, UNUSED]) koloftHas(version)
    for (const version of [HELD_OPEN, OLDER, UNUSED]) nobodyUsedTheCopyFor(version, 7.1 * DAY_MS)
    nobodyUsedTheCopyFor(USED_SINCE, 6.9 * DAY_MS)
    const holder = spawn('/usr/bin/tail', ['-f', copyOf(HELD_OPEN)], { stdio: 'ignore' })
    try {
      expect(await aTabThatStartsRuns('tab')).toBe(copyOf(OLDER))
      await theCopyArrives()
      await vi.waitFor(() => expect(fs.existsSync(folderOf(UNUSED))).toBe(false), 15_000)
      for (const version of [HELD_OPEN, USED_SINCE, OLDER, TESTED])
        expect(fs.existsSync(copyOf(version)), version).toBe(true)
    } finally {
      holder.kill()
    }
  })

  it('when lsof, which tells whether a process holds a version open, cannot run, no version is removed', async () => {
    box.lsofCannotRun = true
    const [ONE, ANOTHER] = ['9.1.0', '9.2.0']
    for (const version of [ONE, ANOTHER, OLDER]) koloftHas(version)
    for (const version of [ONE, ANOTHER])
      nobodyUsedTheCopyFor(version, 2 * A_COPY_NOBODY_USED_IS_KEPT_FOR_MS)
    await start('tab')
    await vi.waitFor(
      () => expect(box.foldersLsofWasAskedAbout).toEqual([folderOf(ONE), folderOf(ANOTHER)]),
      15_000
    )
    expect(fs.existsSync(copyOf(ONE))).toBe(true)
  })

  it('a download still running after an hour is stopped, and the log says it brought nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: Date.now() })
    const itStillWorks = async (): Promise<unknown> => {
      fs.rmSync(inHome('installer-works'), { force: true })
      return vi.waitFor(() => expect(linesOf('installer-works')).toEqual(['working']))
    }
    thePersonHas(OLDER)
    theDownload.holds()
    await start('tab')
    await itStillWorks()
    await vi.advanceTimersByTimeAsync(58 * MINUTE_MS)
    await itStillWorks()
    await vi.advanceTimersByTimeAsync(3 * MINUTE_MS)
    await whatRunsBehindTheTabsEnded()
    await theLogSays(`${TESTED} did not download`)
    await expect(itStillWorks()).rejects.toThrow()
  })

  it("runs the person's Codex when Koloft's copy does not run", async () => {
    thePersonHas(OLDER)
    koloftHas(TESTED, '#!/bin/sh\nexit 1\n')
    expect(await aTabThatStartsRuns('tab')).toBe(personsCodex())
  })

  it('two tabs started at the same moment make one download', async () => {
    thePersonHas(OLDER)
    theDownload.holds()
    await Promise.all([start('one'), start('other')])
    await start('one more')
    theDownload.goesOn()
    await theCopyArrives()
    expect(installs()).toHaveLength(1)
  })

  async function aTabWhoseCopyArrivesInTheMiddleOfItsStart(
    meanwhile: () => void,
    have = () => thePersonHas(OLDER)
  ): Promise<void> {
    have()
    let goOn!: () => void
    box.startsWaitFor = new Promise((resolve) => (goOn = resolve))
    theDownload.holds()
    const starting = start('mid-start')
    await vi.waitFor(() => expect(installs()).toHaveLength(1))
    meanwhile()
    theDownload.goesOn()
    await theCopyArrives()
    expect(tabs).toEqual([])
    goOn()
    await starting
  }

  it('a tab in the middle of its start when the copy arrives runs the one Codex it began with, in its screen and its server alike', async () => {
    await aTabWhoseCopyArrivesInTheMiddleOfItsStart(() => {})
    expect(programOf('mid-start')).toBe(personsCodex())
  })

  it("a tab in the middle of its start on Koloft's older copy when the tested version arrives still finds that older one in place, and runs it", async () => {
    await aTabWhoseCopyArrivesInTheMiddleOfItsStart(
      () => {},
      () => koloftHas(OLDER)
    )
    expect(programOf('mid-start')).toBe(copyOf(OLDER))
    expect(fs.existsSync(copyOf(OLDER))).toBe(true)
  })

  it('a tab in the middle of its start when the copy arrives keeps the environment it began with, though the shell profile changed meanwhile', async () => {
    await aTabWhoseCopyArrivesInTheMiddleOfItsStart(() => {
      theProfileNow('export FROM_THE_PROFILE=second')
    })
    expect(serverOf(0).env?.FROM_THE_PROFILE).toBe('first')
  })

  // CODEX§16
  it('a tab on an SSH machine in the middle of its start when the copy arrives has the version it began with installed there, everywhere the machine is told one', async () => {
    thePersonHas(OLDER)
    let goOn!: () => void
    const machineIsReady = new Promise<void>((resolve) => (goOn = resolve))
    const machines = sessions['deps'].machine!
    const machine = machines.machine
    machines.machine = (name) => ({ ...machine(name), ready: () => machineIsReady })
    const starting = start('remote', ON_THE_MACHINE)
    await theCopyArrives()
    goOn()
    await starting
    const told = [...ranOnTheMachine, filesUnder(world.userData + '/remote')].join('\n')
    expect(ranOnTheMachine.join('\n')).toContain(OLDER)
    expect(filesUnder(world.userData + '/remote')).toContain(OLDER)
    expect(told).not.toContain(TESTED)
  })

  it("the person's Codex is older than the oldest Koloft supports: the tab waits for the download, told to the person, and then starts on the tested version", async () => {
    thePersonHas(TOO_OLD)
    theDownload.holds()
    const starting = start('tab')
    await vi.waitFor(() => expect(installs()).toHaveLength(1))
    expect(said).toEqual([
      expect.stringMatching(new RegExp(`${TOO_OLD} is older than.*Downloading ${TESTED}`))
    ])
    expect(tabs).toEqual([])
    theDownload.goesOn()
    await starting
    expect(programOf('tab')).toBe(copyOf(TESTED))
    expect(said).toHaveLength(1)
  })

  it("only a Koloft copy older than the oldest Koloft supports, and no Codex of the person's: the tab waits for the tested version and starts on it, and is never told Codex is not installed", async () => {
    koloftHas(TOO_OLD)
    expect(await aTabThatStartsRuns('tab')).toBe(copyOf(TESTED))
    expect(said).toEqual([
      expect.stringMatching(new RegExp(`${TOO_OLD} is older than.*Downloading ${TESTED}`))
    ])
    expect(installs()).toHaveLength(1)
  })

  it('a tab waits five minutes at most for that download, then is refused with what Koloft needs; the download goes on, and a tab started meanwhile waits for that same download and runs what it brings', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: Date.now() })
    expect(WAITS_FOR_AN_UPDATE_AT_MOST_MS).toBe(5 * MINUTE_MS)
    thePersonHas(TOO_OLD)
    theDownload.holds()
    let refused: unknown
    const starting = start('first').catch((error: unknown) => (refused = error))
    await vi.waitFor(() => expect(installs()).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(4 * MINUTE_MS)
    expect(refused).toBeUndefined()
    await vi.advanceTimersByTimeAsync(MINUTE_MS)
    await starting
    expect(String(refused)).toContain(`and this Mac has ${TOO_OLD}`)

    const toldItDownloads = (): string[] => said.filter((line) => /Downloading/.test(line))
    let settled = false
    const second = aTabThatStartsRuns('second').finally(() => (settled = true))
    await vi.waitFor(() => expect(toldItDownloads()).toHaveLength(2))
    await vi.advanceTimersByTimeAsync(MINUTE_MS)
    expect(settled).toBe(false)
    theDownload.goesOn()
    expect(await second).toBe(copyOf(TESTED))
    expect(installs()).toHaveLength(1)
  })

  it('a tab that starts while a background look at a too old Codex is under way still gets its own try at the download, once that is due', async () => {
    thePersonHas(TOO_OLD)
    theDownload.does('exit 1')
    await sessions.availability()
    expect(installs()).toHaveLength(1)
    theDownload.works()
    later(DOWNLOAD_AGAIN_AFTER_MS + 1000)
    const background = sessions.availability()
    expect(await aTabThatStartsRuns('tab')).toBe(copyOf(TESTED))
    expect(await background).toMatchObject({ available: false })
    expect(installs()).toHaveLength(2)
  })

  it("a Koloft copy older than the oldest Koloft supports, as an app update can leave behind, holds no tab up: it starts at once on the person's Codex", async () => {
    thePersonHas(OLDER)
    koloftHas(TOO_OLD)
    theDownload.holds()
    expect(await aTabThatStartsRuns('tab')).toBe(personsCodex())
    expect(said).toEqual([])
    theDownload.goesOn()
    await theCopyArrives()
  })

  it('a too old Codex: the first look of the app run downloads, and when that fails says which version Koloft needs and which this Mac has; only a tab start, ten minutes later, tries again and says it again', async () => {
    thePersonHas(TOO_OLD)
    theDownload.does('echo "could not resolve host"; exit 1')
    const downloading = expect.stringContaining(`Downloading ${TESTED}`)
    const needs = `Koloft needs Codex CLI ${MIN_CODEX_VERSION} or newer, and this Mac has ${TOO_OLD}`
    const refused = expect.stringContaining(needs)
    expect(await sessions.availability()).toMatchObject({ available: false, reason: refused })
    expect(said).toEqual([downloading, refused])
    await expect(start('at once')).rejects.toThrow(needs)

    later(DOWNLOAD_AGAIN_AFTER_MS / 2)
    await expect(start('too soon')).rejects.toThrow(needs)
    later(DOWNLOAD_AGAIN_AFTER_MS / 2 + 1000)
    expect(await sessions.availability()).toMatchObject({ available: false, reason: refused })
    expect(installs()).toHaveLength(1)
    expect(said).toHaveLength(2)

    await expect(start('ten minutes later')).rejects.toThrow(needs)
    expect(installs()).toHaveLength(2)
    expect(said).toEqual([downloading, refused, downloading, refused])
    expect(tabs).toEqual([])

    theDownload.works()
    later(DOWNLOAD_AGAIN_AFTER_MS + 1000)
    expect(await aTabThatStartsRuns('once it works')).toBe(copyOf(TESTED))
    expect(installs()).toHaveLength(3)
  })

  it.each([
    {
      why: 'has no network',
      line: 'echo "curl: (6) Could not resolve host" >&2; exit 0',
      logs: 'Could not resolve host'
    },
    { why: 'is killed', line: 'kill -9 $$', logs: `${TESTED} did not download` }
  ])(
    "a download that $why breaks nothing: tabs go on with the person's Codex, the log has the reason, and a tab starts it again only ten minutes later",
    async ({ line, logs }) => {
      thePersonHas(NEWER)
      theDownload.does(line)
      expect(await aTabThatStartsRuns('first')).toBe(personsCodex())
      await theLogSays(logs)
      later(DOWNLOAD_AGAIN_AFTER_MS / 2)
      expect(await aTabThatStartsRuns('second')).toBe(personsCodex())
      await whatRunsBehindTheTabsEnded()
      expect(installs()).toHaveLength(1)
      expect(said).toEqual([expect.stringMatching(NOT_TESTED_WITH)])

      theDownload.works()
      later(DOWNLOAD_AGAIN_AFTER_MS / 2 + 1000)
      expect(await aTabThatStartsRuns('third')).toBe(personsCodex())
      await theCopyArrives()
      expect(await aTabThatStartsRuns('fourth')).toBe(copyOf(TESTED))
      expect(installs()).toHaveLength(2)
    }
  )

  it("a folder Koloft cannot write breaks nothing: tabs go on with the person's Codex and the log has the reason", async () => {
    thePersonHas(NEWER)
    fs.writeFileSync(koloftsFolder(), 'a file where the folder goes')
    expect(await aTabThatStartsRuns('first')).toBe(personsCodex())
    await theLogSays(/could not download Codex .*(EEXIST|ENOTDIR)/)
    expect(await aTabThatStartsRuns('second')).toBe(personsCodex())
    expect(installs()).toEqual([])
  })

  it('a look behind a tab that fails, as when the shell profile broke, leaves Codex available and its environment as it was', async () => {
    thePersonHas(OLDER)
    await sessions.availability()
    theProfileNow(`export FROM_THE_PROFILE=second\necho looked >> "${inHome('looks')}"\nexit 42`)
    await start('first')
    await whatRunsBehindTheTabsEnded()
    expect(linesOf('looks')).toHaveLength(1)
    expect(await sessions.availability()).toMatchObject({ available: true, version: OLDER })
    expect(await aTabThatStartsRuns('second')).toBe(personsCodex())
    expect(serverOf(1).env?.FROM_THE_PROFILE).toBe('first')
    expect(said).toEqual([])
  })

  it('a look behind a tab that finds only a Codex older than the oldest Koloft supports switches nothing: tabs go on with the one they had', async () => {
    thePersonHas(OLDER)
    await sessions.availability()
    writeProgram(
      inHome('old-bin/codex'),
      `#!/bin/sh\necho looked >> "${inHome('looks')}"\necho "codex-cli ${TOO_OLD}"\n`
    )
    theProfileNow(`export PATH="${inHome('old-bin')}:$PATH"`)
    theDownload.does(THE_COPY_IT_LEAVES_DOES_NOT_RUN)
    await start('first')
    await whatRunsBehindTheTabsEnded()
    expect(linesOf('looks')).toHaveLength(2)
    expect(await sessions.availability()).toMatchObject({ available: true, version: OLDER })
    expect(await aTabThatStartsRuns('second')).toBe(personsCodex())
    expect(said).toEqual([])
  })

  const aLinkTo = (version: string): void => {
    const cellar = inHome(`cellar/${version}/codex`)
    writeProgram(cellar, codexThatSays(version))
    fs.mkdirSync(path.dirname(personsCodex()), { recursive: true })
    fs.rmSync(personsCodex(), { force: true })
    fs.symlinkSync(cellar, personsCodex())
  }

  it.each([
    { how: 'its file written over, as npm does', has: thePersonHas },
    { how: 'its link pointed at a new file, as Homebrew does', has: aLinkTo }
  ])(
    'the person upgrades their Codex while Koloft is open, $how: the next tab is told it is newer than tested, and an SSH machine gets the new version, never the one before',
    async ({ has }) => {
      theDownload.does('exit 1')
      has(OLDER)
      await start('before')
      expect(said).toEqual([])
      has(NEWER)
      await start('remote', ON_THE_MACHINE)
      expect(said).toEqual([expect.stringContaining(`Codex ${NEWER} is newer than the version`)])
      const told = [...ranOnTheMachine, filesUnder(world.userData + '/remote')].join('\n')
      expect(told).toContain(NEWER)
      expect(told).not.toContain(OLDER)
      expect(await sessions.availability()).toMatchObject({ version: NEWER })
    }
  )

  it.each([
    { when: 'right after', ms: 0 },
    { when: 'a while after', ms: LONGER_THAN_ONE_LOGIN_SHELL_ANSWERS_FOR_MS }
  ])(
    'the person moves their Codex to another folder of their PATH while Koloft is open: a tab started $when the one before runs it from there',
    async ({ ms }) => {
      theDownload.does('exit 1')
      thePersonHas(OLDER)
      await start('before')
      fs.rmSync(personsCodex())
      writeProgram(inHome('other-bin/codex'), codexThatSays(NEWER))
      later(ms)
      expect(await aTabThatStartsRuns('after')).toBe(inHome('other-bin/codex'))
    }
  )

  it('with no Codex at all, the app says it is not installed and downloads nothing by itself', async () => {
    await expect(start('tab')).rejects.toThrow(`Install Codex CLI ${MIN_CODEX_VERSION} or newer`)
    expect(installs()).toEqual([])
  })

  it("a stand-in Codex a test names wins over Koloft's copy and the person's own, and nothing is downloaded behind it", async () => {
    thePersonHas(TESTED)
    koloftHas(TESTED)
    const standIn = inHome('stand-in/codex')
    writeProgram(standIn, codexThatSays(OLDER))
    process.env.KOLOFT_TEST_BACKGROUND = '1'
    process.env.KOLOFT_CODEX_CMD = standIn
    expect(await aTabThatStartsRuns('first')).toBe(standIn)
    expect(await aTabThatStartsRuns('second')).toBe(standIn)
    await sessions.availability({ force: true })
    expect(installs()).toEqual([])
  })

  // CODEX§22
  it("asks Codex's official installer for the tested version, in Koloft's own folder, on a PATH that names no Codex of the person's and already has the folder it installs into, so it leaves the person's shell files alone", async () => {
    delete process.env.KOLOFT_TEST_TOOL_INSTALLER
    thePersonHas(NEWER)
    await start('tab')
    await vi.waitFor(() => expect(box.officialInstalls).toHaveLength(1))
    const [{ command, env }] = box.officialInstalls
    expect(command).toMatch(/^curl .*https:\/\/chatgpt\.com\/codex\/install\.sh \|/)
    expect(command).toContain(`CODEX_RELEASE=${TESTED} `)
    expect(env.CODEX_HOME).toBe(folderOf(TESTED))
    expect(path.relative(folderOf(TESTED), env.CODEX_INSTALL_DIR!)).not.toMatch(/^\.\./)
    const folders = env.PATH!.split(':')
    expect(folders).toContain(env.CODEX_INSTALL_DIR)
    expect(folders).not.toContain(path.dirname(personsCodex()))
  })
})

// ADR-0066
describe('when the version Koloft was tested with changes while the app runs', () => {
  const NEXT = '9.7.0'

  it.each([
    { copy: 'was already there', have: () => koloftHas(TESTED) },
    { copy: 'came a moment ago', have: () => {} }
  ])(
    'the next tab starts the download of the new version, a tab after it arrived runs it, and an open tab keeps its own, when the copy of the version before $copy',
    async ({ have }) => {
      have()
      thePersonHas(OLDER)
      await start('zeroth')
      await theCopyArrives()
      expect(await aTabThatStartsRuns('open')).toBe(copyOf(TESTED))
      const before = installs().length

      koloftIsTestedWith(NEXT)
      expect(await aTabThatStartsRuns('next')).toBe(copyOf(TESTED))
      await theCopyArrives()
      expect(await aTabThatStartsRuns('after')).toBe(copyOf(NEXT))
      expect(installs()).toHaveLength(before + 1)
      expect(sessions.hasTab('open')).toBe(true)
      expect(fs.existsSync(copyOf(TESTED))).toBe(true)
    }
  )

  it("a person's Codex the new answer covers is not called newer than tested, though it was when Koloft first looked", async () => {
    thePersonHas(NEWER)
    expect(await sessions.availability()).toMatchObject({ verified: false })
    koloftIsTestedWith(NEWER)
    expect(await aTabThatStartsRuns('tab')).toBe(personsCodex())
    await start('second')
    expect(said).toEqual([])
    expect(installs()).toEqual([])
  })

  it("a person's Codex newer than the new answer is called so on the tab that runs it, though it was not when Koloft first looked", async () => {
    thePersonHas(TESTED)
    expect(await sessions.availability()).toMatchObject({ verified: true })
    koloftIsTestedWith(OLDER)
    theDownload.holds()
    expect(await aTabThatStartsRuns('tab')).toBe(personsCodex())
    expect(said).toEqual([expect.stringContaining(`Codex ${TESTED} is newer than the version`)])
    theDownload.goesOn()
    await theCopyArrives()
  })
})

// CODEX§15
describe('signing in to a Codex account', () => {
  async function whatTheSignInTabShows(): Promise<string> {
    let line = ''
    const { signInToHome } = terminalSignInsOf({
      usageViews: new Map(),
      viewKey: (name) => name,
      forgetAccount: () => {},
      noteHomeAccount: () => {},
      homeShellTab: (launchCommand) => {
        line = launchCommand
        return { tabId: 'sign-in', cwd: world.home }
      },
      installStarted: () => {},
      installTabOf: () => null,
      signInChanged: () => {},
      heldSignInFailure: () => null,
      forgetHeldSignInFailure: () => {}
    })
    const { accounts } = codexHomeAccounts({
      app: { getPath: () => world.userData },
      accountViews: () => [],
      allLimitedNotice: () => undefined,
      findAccount: () => undefined,
      foldHomeSignIn: () => {},
      listAccounts: () => [],
      noteHomeAccount: () => {},
      pushHomeAccount: () => {},
      savedHomeUsageOf: () => undefined,
      usageViews: new Map(),
      viewKey: (name) => name,
      sessionAccounts: () => undefined,
      codexSharedConfig: () => inHome('.codex/config.toml'),
      codexSessions: () => sessions,
      signInInATab: signInToHome
    })
    expect(await accounts.signIn('codex-home', 'work', false)).toMatchObject({ ok: true })
    const { stdout } = await promisify(execFile)('/bin/zsh', ['-c', line], {
      env: { HOME: world.home, PATH: '/usr/bin:/bin' }
    }).catch((ended: { stdout: string }) => ended)
    return stdout
  }

  it('with a Codex too old to run and its download failed, the tab says which version Koloft needs, and leaves the Codex of the person alone', async () => {
    thePersonHas(TOO_OLD)
    theDownload.does('exit 1')
    expect(await whatTheSignInTabShows()).toContain(
      `Koloft needs Codex CLI ${MIN_CODEX_VERSION} or newer, and this Mac has ${TOO_OLD}`
    )
    expect(installs()).toEqual([`codex into ${folderOf(TESTED)}`])
    expect(fs.readFileSync(personsCodex(), 'utf8')).toBe(codexThatSays(TOO_OLD))
  })

  it('with a login shell that fails, the tab says so and installs nothing', async () => {
    thePersonHas(OLDER)
    theProfileNow('exit 42')
    expect(await whatTheSignInTabShows()).toContain(
      'Could not load the shell environment for Codex'
    )
    expect(installs()).toEqual([])
  })

  it('with no Codex at all, the tab installs one for the person and signs in with it, in the folder of the account', async () => {
    writeProgram(
      inHome('installer'),
      `#!/bin/sh
echo "$1 for the person" >> "${inHome('installs')}"
mkdir -p "$HOME/.local/bin"
printf '#!/bin/sh\\necho "codex $* in $CODEX_HOME"\\n' > "$HOME/.local/bin/codex"
chmod 755 "$HOME/.local/bin/codex"
`
    )
    expect(await whatTheSignInTabShows()).toContain(
      `codex login in ${codexHomeOf(world.userData, 'work')}`
    )
    expect(installs()).toEqual(['codex for the person'])
  })

  it("with a Codex that runs, the tab signs in with the one Koloft's tabs run, and installs nothing", async () => {
    thePersonHas(OLDER)
    koloftHas(TESTED)
    await whatTheSignInTabShows()
    expect(linesOf('asked')).toContain(`${TESTED} login`)
    expect(installs()).toEqual([])
  })
})
