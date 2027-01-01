import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { execFile, spawn, type ChildProcess } from 'child_process'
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
  servers: [] as unknown[],
  startsWaitFor: undefined as Promise<void> | undefined,
  officialInstalls: [] as { command: string; env: NodeJS.ProcessEnv }[],
  theOfficialInstallerRuns: '/usr/bin/true',
  signedByOpenAi: new Map<string, string>(),
  lsofCannotRun: false,
  foldersLsofWasAskedAbout: [] as string[]
}))

vi.mock('child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('child_process')>()
  const { promisify } = await import('node:util')
  const { readFileSync } = await import('node:fs')
  type Ended = (error: Error | null, stdout: string, stderr: string) => void
  const execFile = (file: string, args: string[], ...rest: [Ended]): unknown => {
    if (file === '/usr/bin/codesign') {
      const program = args.at(-1)!
      const signed = box.signedByOpenAi.get(program)
      const isAsSigned = signed !== undefined && readFileSync(program, 'utf8') === signed
      return real.execFile(isAsSigned ? '/usr/bin/true' : file, args, ...rest)
    }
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
      return real.spawn(box.theOfficialInstallerRuns, ['codex'], options)
    }
  }
})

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

import { MIN_CODEX_VERSION, TESTED_CODEX_VERSION } from '../../src/agents/codex/shared/codexMinimum'
import { codexHomeAccounts, codexHomeOf } from '../../src/agents/codex/main/codexAccounts'
import { acceptCodexHookTrust, acceptCodexTrust } from '../../src/agents/codex/main/codexTrust'
import { codexSessionKey } from '../../src/agents/codex/main/codexSessionKey'
import type { CodexSessions } from '../../src/agents/codex/main/codexSessions'
import {
  DOWNLOAD_AGAIN_AFTER_MS,
  WAITS_FOR_AN_UPDATE_AT_MOST_MS
} from '../../src/agents/kit/main/ownCopy'
import { forgetAgentsInLoginShell } from '../../src/main/loginShell'
import { terminalSignInsOf } from '../../src/main/terminalSignIn'
import type { TestedVersions } from '../../src/main/testedVersions'
import type { ListSays } from '../e2e/helpers/agentVersionList'
import {
  codexSessionsIn,
  filesUnder,
  makeWorld,
  ON_THE_MACHINE,
  recordingPty,
  type TabStarted,
  type World
} from './helpers/agentTabs'
import {
  good,
  koloftsCopyArrives,
  ownCopyTestsOf,
  THIS_KOLOFT,
  writeProgram
} from './helpers/ownCopy'
import { THIS_TEST_RUNS } from './helpers/endsWithThisTest'
import { A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN } from './helpers/busyMachine'

const OLDER = '9.4.1'
const TESTED = '9.5.3'
const NEWER = '9.6.0'
const TOO_OLD = '0.0.1'
const NOT_TESTED_WITH = /newer than the version Koloft was tested with/
const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
const A_SESSION_ID = '01a2a53f-fb7f-7000-8000-000000000001'
const LONGER_THAN_ONE_LOGIN_SHELL_ANSWERS_FOR_MS = 31_000

const ENV_THE_TESTS_SET = [
  'SHELL',
  'ZDOTDIR',
  'KOLOFT_TEST_TOOL_INSTALLER',
  'KOLOFT_TEST_BACKGROUND',
  'KOLOFT_CODEX_CMD',
  'CODEX_HOME'
]

let world: World
let tested: string
let list: TestedVersions
let codexIsTurnedOn: boolean
let sessions: CodexSessions
let terminals: ReturnType<typeof recordingPty>
let tabs: TabStarted[]
let behindTheTabs: Promise<void>[]
let said: string[]
let ranOnTheMachine: string[]
let logged: ReturnType<typeof vi.spyOn>
let envBefore: Record<string, string | undefined>

const { inHome, linesOf, installs, installOf, theDownload, writeInstaller, listFor, aNewListSays } =
  ownCopyTestsOf({
    agent: 'codex',
    home: () => world.home,
    folderToFillIsIn: 'CODEX_HOME'
  })
const personsCodex = (): string => inHome('persons-bin/codex')
const koloftsFolder = (): string => path.join(world.userData, 'codex-cli')
const folderOf = (version: string): string => path.join(koloftsFolder(), version)
const copyOf = (version: string): string =>
  path.join(folderOf(version), 'packages/standalone/current/bin/codex')

const A_VALUE_THE_TESTED_CODEX_STOPS_AT = 'a-value-only-a-newer-codex-knows'

const codexThatSays = (version: string): string => `#!/bin/sh
echo "${version} $*" >> "${inHome('asked')}"
[ "$1" != --version ] || echo "codex-cli ${version}"
[ "$1" != features ] || ! grep -qs ${A_VALUE_THE_TESTED_CODEX_STOPS_AT} "\${CODEX_HOME:-$HOME/.codex}/config.toml"
`

function thePersonsSettingsHold(line: string, folder = inHome('.codex')): void {
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'config.toml'), line)
}

const looksAtTheMac = (): string[] => [...linesOf('login-shells'), ...linesOf('asked')]
const loginShellsLeaveALine = (): void =>
  fs.appendFileSync(inHome('.zshrc'), `echo started >> "${inHome('login-shells')}"\n`)

const thePersonHas = (version: string): void => writeProgram(personsCodex(), codexThatSays(version))

function koloftHas(version: string, text = codexThatSays(version)): void {
  const standalone = path.join(folderOf(version), 'packages/standalone')
  const release = path.join(standalone, 'releases', `${version}-test-mac`)
  writeProgram(path.join(release, 'bin/codex'), text)
  fs.symlinkSync(release, path.join(standalone, 'current'))
}

const HOLDS_THE_FILE_OPEN_UNTIL_ITS_INPUT_ENDS = 'open my $held, "<", shift or die; <STDIN>'
const aProcessThatHoldsOpen = (file: string): ChildProcess =>
  spawn('/usr/bin/perl', ['-e', HOLDS_THE_FILE_OPEN_UNTIL_ITS_INPUT_ENDS, file], {
    stdio: ['pipe', 'ignore', 'ignore']
  })

const theLook = {
  holds: (version: string, endsWith = ''): string => {
    fs.writeFileSync(inHome('the-look-holds'), '')
    return `${codexThatSays(version)}while [ -f "${inHome('the-look-holds')}" ] && ${THIS_TEST_RUNS}; do /bin/sleep 0.02; done\n${endsWith}`
  },
  goesOn: (): void => fs.rmSync(inHome('the-look-holds'))
}

function nobodyUsedTheCopyFor(version: string, ms: number): void {
  const at = new Date(Date.now() - ms)
  fs.utimesSync(folderOf(version), at, at)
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
  const program = sessions['program']
  const behind = program['updateBehind'].bind(program)
  program['updateBehind'] = (forATab) => {
    const ended = behind(forATab)
    behindTheTabs.push(ended)
    return ended
  }
}

const readsTheList = (from: TestedVersions, by: CodexSessions): void =>
  from.afterEachRead((changed) =>
    behindTheTabs.push(by.followTheTestedVersions(changed, codexIsTurnedOn))
  )

const whatRunsBehindTheTabsEnded = (): Promise<unknown> => Promise.all(behindTheTabs)

const putsTheReleaseInPlace = (): string => `
release="$CODEX_HOME/packages/standalone/releases/$version-test-mac"
rm -rf "$CODEX_HOME/packages/standalone/releases"
mkdir -p "$release/bin"
sed "s/@VERSION@/$version/g" "${inHome('codex-of-any-version')}" > "$release/bin/codex"
chmod 755 "$release/bin/codex"
ln -sfn "$release" "$CODEX_HOME/packages/standalone/current"`

const theListSays = (says: ListSays): Promise<void> => aNewListSays(list, says)

function koloftIsTestedWith(version: string): Promise<void> {
  tested = version
  return theListSays({ codex: good(version) })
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

const theCopyArrives = (version = tested): Promise<unknown> => koloftsCopyArrives(sessions, version)

const theLogSays = (text: string | RegExp): Promise<unknown> =>
  vi.waitFor(
    () =>
      expect(logged.mock.calls.map((line: unknown[]) => line.map(String).join(' '))).toEqual(
        expect.arrayContaining([expect.stringMatching(text)])
      ),
    { timeout: 15_000 }
  )

const later = (ms: number): void => void vi.setSystemTime(Date.now() + ms)

const theSessionsOf = (from: TestedVersions, pty: unknown): CodexSessions =>
  codexSessionsIn(world, pty, {
    ranOnTheMachine,
    run: () => ({ code: 0 }),
    error: (message) => said.push(message),
    testedVersions: from
  })

function koloftStarts(): void {
  list = listFor(THIS_KOLOFT)
  sessions = theSessionsOf(list, terminals.pty)
  noteWhatRunsBehindTheTabs()
  readsTheList(list, sessions)
}

async function koloftStartsAgain(): Promise<void> {
  await sessions.stopAll()
  koloftStarts()
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
  envBefore = Object.fromEntries(ENV_THE_TESTS_SET.map((name) => [name, process.env[name]]))
  world = makeWorld()
  box.servers = []
  box.officialInstalls = []
  box.theOfficialInstallerRuns = '/usr/bin/true'
  box.signedByOpenAi.clear()
  box.startsWaitFor = undefined
  box.lsofCannotRun = false
  box.foldersLsofWasAskedAbout = []
  said = []
  ranOnTheMachine = []
  codexIsTurnedOn = true
  list = listFor(THIS_KOLOFT)
  await koloftIsTestedWith(TESTED)
  writeInstaller(putsTheReleaseInPlace())
  fs.writeFileSync(inHome('codex-of-any-version'), codexThatSays('@VERSION@'))
  process.env.SHELL = '/bin/zsh'
  process.env.ZDOTDIR = world.home
  process.env.KOLOFT_TEST_TOOL_INSTALLER = inHome('installer')
  process.env.KOLOFT_TEST_BACKGROUND = '1'
  delete process.env.KOLOFT_CODEX_CMD
  delete process.env.CODEX_HOME
  fs.writeFileSync(
    inHome('.zshrc'),
    `export PATH="${path.dirname(personsCodex())}:${inHome('other-bin')}:/usr/bin:/bin"\nexport FROM_THE_PROFILE=first\n`
  )
  forgetAgentsInLoginShell()
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  terminals = recordingPty('unused')
  tabs = terminals.started
  behindTheTabs = []
  koloftStarts()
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
      await vi.waitFor(
        () => expect(installs()).toEqual([installOf(folderOf(TESTED))]),
        A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
      )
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

  it.each([
    { where: '~/.codex', folder: () => inHome('.codex'), profile: () => '' },
    {
      where: 'the CODEX_HOME of their login shell',
      folder: () => inHome('codex-of-the-person'),
      profile: () => `export CODEX_HOME="${inHome('codex-of-the-person')}"`
    }
  ])(
    "a person's Codex newer than tested, with a setting of theirs in $where the tested version stops at, stays in use and is called newer than tested, though Koloft's copy is there; the very next tab runs the copy once they take that setting out, and theirs once they save it again, while Koloft is open",
    async ({ folder, profile }) => {
      fs.appendFileSync(inHome('.zshrc'), `${profile()}\n`)
      thePersonHas(NEWER)
      koloftHas(TESTED)
      const settingsHold = (line: string): void => thePersonsSettingsHold(line, folder())
      settingsHold(`mode = "${A_VALUE_THE_TESTED_CODEX_STOPS_AT}"\n`)
      expect(await aTabThatStartsRuns('first')).toBe(personsCodex())
      expect(said).toEqual([expect.stringMatching(NOT_TESTED_WITH)])
      await whatRunsBehindTheTabsEnded()
      expect(await aTabThatStartsRuns('second')).toBe(personsCodex())
      expect(await sessions.availability()).toMatchObject({ version: NEWER, isKoloftsCopy: false })
      await whatRunsBehindTheTabsEnded()

      settingsHold('')
      expect(await aTabThatStartsRuns('taken out')).toBe(copyOf(TESTED))
      settingsHold(`mode = "${A_VALUE_THE_TESTED_CODEX_STOPS_AT}"\n`)
      expect(await aTabThatStartsRuns('saved again')).toBe(personsCodex())
      expect(said).toHaveLength(1)
    }
  )

  it.each([
    {
      theirs: 'the tested version, with no copy of that one there',
      have: () => thePersonHas(TESTED),
      runs: personsCodex
    },
    {
      theirs: 'older than the copy of the tested version',
      have: () => {
        thePersonHas(OLDER)
        koloftHas(TESTED)
      },
      runs: () => copyOf(TESTED)
    },
    {
      theirs: 'not on this Mac',
      have: () => koloftHas(TESTED),
      runs: () => copyOf(TESTED)
    }
  ])(
    "a change saved to the person's settings does not make the next tab look at the Mac again, though a much older copy is still there, when the person's Codex is $theirs",
    async ({ have, runs }) => {
      have()
      koloftHas('9.3.0')
      loginShellsLeaveALine()
      thePersonsSettingsHold('')
      expect(await aTabThatStartsRuns('before')).toBe(runs())
      await whatRunsBehindTheTabsEnded()
      const looksBefore = looksAtTheMac()
      expect(looksBefore).toEqual(expect.arrayContaining(['started', `${TESTED} --version`]))

      thePersonsSettingsHold('[projects."/a/folder"]\ntrust_level = "trusted"\n')
      expect(await aTabThatStartsRuns('after')).toBe(runs())
      expect(looksAtTheMac()).toEqual(looksBefore)
    }
  )

  // CODEX§11 CODEX§27
  it("trust in a folder and in a hook, written to the settings of a person whose Codex is newer than tested, does not make the next tab look at the Mac again; a value the tested version stops at does, written together with trust or as the level of trust itself, and that tab runs the person's", async () => {
    thePersonHas(NEWER)
    koloftHas(TESTED)
    loginShellsLeaveALine()
    const settings = inHome('.codex/config.toml')
    thePersonsSettingsHold('model = "a-model"\n\n[features]\napps = false\n')
    expect(await aTabThatStartsRuns('before')).toBe(copyOf(TESTED))
    const looksBefore = looksAtTheMac()
    expect(looksBefore).toEqual(expect.arrayContaining(['started', `${TESTED} features list`]))

    acceptCodexTrust(settings, world.repo)
    acceptCodexHookTrust(settings, 'a-hook', 'sha256:1')
    expect(await aTabThatStartsRuns('trusted')).toBe(copyOf(TESTED))
    expect(looksAtTheMac()).toEqual(looksBefore)

    const onlyTrust = fs.readFileSync(settings, 'utf8')
    const writtenAtOnce = inHome('written-at-once.toml')
    fs.copyFileSync(settings, writtenAtOnce)
    acceptCodexTrust(writtenAtOnce, world.userData)
    fs.appendFileSync(writtenAtOnce, `\n[tools]\nmode = "${A_VALUE_THE_TESTED_CODEX_STOPS_AT}"\n`)
    fs.renameSync(writtenAtOnce, settings)
    expect(await aTabThatStartsRuns('more than trust')).toBe(personsCodex())

    thePersonsSettingsHold(onlyTrust)
    expect(await aTabThatStartsRuns('only trust again')).toBe(copyOf(TESTED))
    thePersonsSettingsHold(onlyTrust.replace('"trusted"', `"${A_VALUE_THE_TESTED_CODEX_STOPS_AT}"`))
    expect(await aTabThatStartsRuns('a new level of trust')).toBe(personsCodex())
  })

  it("a value the tested version stops at, saved just after Koloft's copy read the settings and before it answered, makes the next tab run the person's newer Codex", async () => {
    thePersonHas(NEWER)
    koloftHas(
      TESTED,
      `${codexThatSays(TESTED)}answer=$?
[ "$1" != features ] || mv "${inHome('saved-meanwhile')}" "$HOME/.codex/config.toml" 2>/dev/null
exit $answer
`
    )
    thePersonsSettingsHold('')
    fs.writeFileSync(inHome('saved-meanwhile'), `mode = "${A_VALUE_THE_TESTED_CODEX_STOPS_AT}"\n`)
    expect(await aTabThatStartsRuns('first')).toBe(copyOf(TESTED))
    expect(await aTabThatStartsRuns('next')).toBe(personsCodex())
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
    await vi.waitFor(
      async () => expect(await sessions.availability()).toMatchObject({ version: TESTED }),
      A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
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

  it('a copy newer than the tested version, as another running Koloft can put there, is left in place and not run while an older good one is there: a tab runs the newest copy that is not newer', async () => {
    koloftHas(TOO_OLD)
    koloftHas(OLDER)
    koloftHas(NEWER)
    expect(await aTabThatStartsRuns('first')).toBe(copyOf(OLDER))
    await theCopyArrives()
    expect(await aTabThatStartsRuns('second')).toBe(copyOf(TESTED))
    expect(fs.existsSync(copyOf(NEWER))).toBe(true)
    expect(said).toEqual([])
  })

  it('once a new version arrived, a version nobody used for a day is removed, unless a process still holds it open; one used since, one a tab was just started on and the tested one stay', async () => {
    const [HELD_OPEN, USED_SINCE, UNUSED] = ['9.1.0', '9.2.0', '9.9.0']
    for (const version of [HELD_OPEN, USED_SINCE, OLDER, UNUSED]) koloftHas(version)
    for (const version of [HELD_OPEN, OLDER, UNUSED]) nobodyUsedTheCopyFor(version, 25 * HOUR_MS)
    nobodyUsedTheCopyFor(USED_SINCE, 23 * HOUR_MS)
    const holder = aProcessThatHoldsOpen(copyOf(HELD_OPEN))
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
    for (const version of [ONE, ANOTHER]) nobodyUsedTheCopyFor(version, 2 * DAY_MS)
    await start('tab')
    await vi.waitFor(
      () => expect(box.foldersLsofWasAskedAbout).toEqual([folderOf(ONE), folderOf(ANOTHER)]),
      15_000
    )
    expect(fs.existsSync(copyOf(ONE))).toBe(true)
  })

  it('a download still running after an hour is stopped, and the log says it brought nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: Date.now() })
    const LONGER_THAN_A_WORKING_INSTALLER_IS_SILENT = { timeout: 1000 }
    const itStillWorks = async (
      within = A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
    ): Promise<unknown> => {
      fs.rmSync(inHome('installer-works'), { force: true })
      return vi.waitFor(() => expect(linesOf('installer-works')).toEqual(['working']), within)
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
    await expect(itStillWorks(LONGER_THAN_A_WORKING_INSTALLER_IS_SILENT)).rejects.toThrow()
  })

  it.each([
    { there: 'an older copy runs', have: () => koloftHas(OLDER), runs: () => copyOf(OLDER) },
    { there: "the person's own runs when no copy does", have: () => {}, runs: personsCodex }
  ])(
    'when the copy of the tested version is whole but does not start on this Mac, tabs go on opening: $there',
    async ({ have, runs }) => {
      thePersonHas('9.3.0')
      koloftHas(TESTED, '#!/bin/sh\nexit 1\n')
      have()
      expect(await aTabThatStartsRuns('first')).toBe(runs())
      await whatRunsBehindTheTabsEnded()
      expect(await aTabThatStartsRuns('second')).toBe(runs())
    }
  )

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
    await vi.waitFor(
      () => expect(installs()).toHaveLength(1),
      A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
    )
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
    await vi.waitFor(
      () => expect(installs()).toHaveLength(1),
      A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
    )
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
    await vi.waitFor(
      () => expect(installs()).toHaveLength(1),
      A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
    )
    await vi.advanceTimersByTimeAsync(4 * MINUTE_MS)
    expect(refused).toBeUndefined()
    await vi.advanceTimersByTimeAsync(MINUTE_MS)
    await starting
    expect(String(refused)).toContain(`and this Mac has ${TOO_OLD}`)

    const toldItDownloads = (): string[] => said.filter((line) => /Downloading/.test(line))
    let settled = false
    const second = aTabThatStartsRuns('second').finally(() => (settled = true))
    await vi.waitFor(
      () => expect(toldItDownloads()).toHaveLength(2),
      A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
    )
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

  it('a tab started right after the person installed Codex in a folder of their PATH runs it, though the tab before was refused because there was none', async () => {
    await expect(start('before')).rejects.toThrow(`Install Codex CLI ${MIN_CODEX_VERSION} or newer`)
    thePersonHas(TESTED)
    expect(await aTabThatStartsRuns('after')).toBe(personsCodex())
  })

  it("a stand-in Codex a test names wins over Koloft's copy and the person's own, and nothing is downloaded behind it", async () => {
    thePersonHas(TESTED)
    koloftHas(TESTED)
    const standIn = inHome('stand-in/codex')
    writeProgram(standIn, codexThatSays(OLDER))
    process.env.KOLOFT_CODEX_CMD = standIn
    expect(await aTabThatStartsRuns('first')).toBe(standIn)
    expect(await aTabThatStartsRuns('second')).toBe(standIn)
    await sessions.availability({ force: true })
    expect(installs()).toEqual([])
  })

  // CODEX§22
  it("asks Codex's official installer for the tested version, whatever other address the list names, in Koloft's own folder, on a PATH that names no Codex of the person's and already has the folder it installs into, so it leaves the person's shell files alone", async () => {
    delete process.env.KOLOFT_TEST_TOOL_INSTALLER
    const elsewhere = 'https://elsewhere.test/codex'
    await theListSays({
      codex: [{ ...good(TESTED)[0], url: elsewhere, files: { mac: elsewhere } }]
    })
    thePersonHas(NEWER)
    await start('tab')
    await vi.waitFor(
      () => expect(box.officialInstalls).toHaveLength(1),
      A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
    )
    const [{ command, env }] = box.officialInstalls
    expect(command).toMatch(/^curl .*https:\/\/chatgpt\.com\/codex\/install\.sh \|/)
    expect(command).toContain(`CODEX_RELEASE=${TESTED} `)
    expect(command).not.toContain('elsewhere')
    expect(env.CODEX_HOME).toBe(folderOf(TESTED))
    expect(path.relative(folderOf(TESTED), env.CODEX_INSTALL_DIR!)).not.toMatch(/^\.\./)
    const folders = env.PATH!.split(':')
    expect(folders).toContain(env.CODEX_INSTALL_DIR)
    expect(folders).not.toContain(path.dirname(personsCodex()))
  })
})

// ADR-0067
describe('when the list changes while Koloft is open', () => {
  const NEXT = '9.7.0'

  it.each([
    { copy: 'was already there', have: () => koloftHas(TESTED) },
    { copy: 'came a moment ago', have: () => {} }
  ])(
    'the new version is downloaded at once, with no new tab; a tab started meanwhile runs the version before, one started after it arrived runs the new one, and an open tab keeps its own, when the copy of the version before $copy',
    async ({ have }) => {
      have()
      thePersonHas(OLDER)
      await start('zeroth')
      await theCopyArrives()
      expect(await aTabThatStartsRuns('open')).toBe(copyOf(TESTED))
      const before = installs().length

      theDownload.holds()
      await koloftIsTestedWith(NEXT)
      await vi.waitFor(
        () => expect(installs()).toHaveLength(before + 1),
        A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
      )
      expect(await aTabThatStartsRuns('meanwhile')).toBe(copyOf(TESTED))
      theDownload.goesOn()
      await theCopyArrives()
      expect(await aTabThatStartsRuns('after')).toBe(copyOf(NEXT))
      expect(installs()).toHaveLength(before + 1)
      expect(sessions.hasTab('open')).toBe(true)
      expect(fs.existsSync(copyOf(TESTED))).toBe(true)
    }
  )

  const thePersonHasASessionFromBefore = (): void =>
    sessions.store.upsertMember({
      id: A_SESSION_ID,
      key: codexSessionKey(A_SESSION_ID),
      workspacePath: world.repo,
      cwd: world.repo,
      title: 'from before',
      createdAt: Date.now(),
      updatedAt: Date.now()
    })

  it('the read at the start of Koloft already downloads what the list says, before any tab, for a person with a session from before', async () => {
    thePersonHas(OLDER)
    thePersonHasASessionFromBefore()
    await list.read()
    await theCopyArrives()
    expect(tabs).toEqual([])
  })

  it('for a person with no session of that agent in Koloft nothing is downloaded, until they start one', async () => {
    thePersonHas(OLDER)
    await koloftIsTestedWith(NEXT)
    await whatRunsBehindTheTabsEnded()
    expect(installs()).toEqual([])
    await start('first')
    await theCopyArrives()
  })

  it("a person's Codex the new list covers is not called newer than tested, in Settings or on a tab, though it was when Koloft first looked", async () => {
    thePersonHas(NEWER)
    expect(await sessions.availability()).toMatchObject({ verified: false })
    await koloftIsTestedWith(NEWER)
    expect(await sessions.availability()).toMatchObject({ version: NEWER, verified: true })
    expect(await aTabThatStartsRuns('tab')).toBe(personsCodex())
    await start('second')
    expect(said).toEqual([])
    expect(installs()).toEqual([])
  })

  it('a look at the Mac that was under way when the list changed does not leave its answer from before in Settings', async () => {
    writeProgram(personsCodex(), theLook.holds(NEWER))
    const look = sessions.availability()
    await vi.waitFor(
      () => expect(linesOf('asked')).toEqual([`${NEWER} --version`]),
      A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
    )
    await koloftIsTestedWith(NEWER)
    theLook.goesOn()
    await look
    await whatRunsBehindTheTabsEnded()
    expect(await sessions.availability()).toMatchObject({ version: NEWER, verified: true })
  })

  it.each([
    { end: 'ends well', endsWith: '' },
    { end: 'fails', endsWith: 'exit 1\n' }
  ])(
    'a look at the Mac that was under way when the list changed and then $end decides nothing: tabs run the version the list says now, before and after it ended',
    async ({ endsWith }) => {
      koloftHas(TESTED, theLook.holds(TESTED, endsWith))
      const look = sessions.availability()
      await vi.waitFor(
        () => expect(linesOf('asked')).toEqual([`${TESTED} --version`]),
        A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
      )
      koloftHas(NEXT)
      await koloftIsTestedWith(NEXT)
      expect(await aTabThatStartsRuns('before it ended')).toBe(copyOf(NEXT))
      theLook.goesOn()
      expect(await look).toMatchObject({ available: true, version: NEXT })
      expect(await aTabThatStartsRuns('after it ended')).toBe(copyOf(NEXT))
    }
  )

  it('the list changes again while a version downloads: the one it says now is downloaded at once, not after the other', async () => {
    const ONE_MORE = '9.8.0'
    koloftHas(TESTED)
    await start('open')
    theDownload.holds(NEXT)
    await koloftIsTestedWith(NEXT)
    await vi.waitFor(
      () => expect(installs()).toEqual([installOf(folderOf(NEXT))]),
      A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
    )
    await koloftIsTestedWith(ONE_MORE)
    await theCopyArrives(ONE_MORE)
    expect(await aTabThatStartsRuns('after')).toBe(copyOf(ONE_MORE))
  })

  it('Settings opened while the first look of the app run downloads for a person with only a too old Codex waits for that download too, though a new list arrived meanwhile, and nobody is told Koloft needs a newer Codex', async () => {
    thePersonHas(TOO_OLD)
    theDownload.holds()
    const atStart = sessions.availability()
    await vi.waitFor(
      () => expect(installs()).toHaveLength(1),
      A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
    )
    await theListSays({ codex: good(TESTED), bad: { codex: [NEWER] } })
    const inSettings = sessions.availability()
    theDownload.goesOn()
    for (const answer of [atStart, inSettings])
      expect(await answer).toMatchObject({ available: true, version: TESTED })
    expect(installs()).toHaveLength(1)
    expect(said.filter((line) => /Koloft needs/.test(line))).toEqual([])
  })

  it('a look at the Mac that read only the too old Codex just before the download of another look ended still answers with the version that came', async () => {
    thePersonHas(TOO_OLD)
    theDownload.holds()
    const atStart = sessions.availability()
    await vi.waitFor(
      () => expect(installs()).toHaveLength(1),
      A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
    )
    writeProgram(personsCodex(), theLook.holds(TOO_OLD))
    const looksAtThePersonsCodex = (count: number): Promise<void> =>
      vi.waitFor(
        () => expect(linesOf('asked')).toEqual(Array(count).fill(`${TOO_OLD} --version`)),
        A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
      )
    await theListSays({ codex: good(TESTED), bad: { codex: [NEWER] } })
    const inSettings = sessions.availability()
    await looksAtThePersonsCodex(2)
    theDownload.goesOn()
    const THE_FIRST_LOOK_READS_AGAIN_ONCE_ITS_DOWNLOAD_ENDED = 3
    await looksAtThePersonsCodex(THE_FIRST_LOOK_READS_AGAIN_ONCE_ITS_DOWNLOAD_ENDED)
    theLook.goesOn()
    for (const answer of [atStart, inSettings])
      expect(await answer).toMatchObject({ available: true, version: TESTED })
    expect(installs()).toHaveLength(1)
    expect(said.filter((line) => /Koloft needs/.test(line))).toEqual([])
  })

  it('a version that did not download is not tried again by the reads of the list, however long after; another version the list then names is', async () => {
    koloftHas(OLDER)
    theDownload.does('exit 1')
    await start('open')
    await whatRunsBehindTheTabsEnded()
    expect(installs()).toHaveLength(1)
    theDownload.works()
    later(DAY_MS)
    await list.read()
    await whatRunsBehindTheTabsEnded()
    expect(installs()).toHaveLength(1)
    await koloftIsTestedWith(NEXT)
    await theCopyArrives()
  })

  it('a person who turned Codex off gets no download, though they have a session from before; once it is on again, the next read downloads', async () => {
    thePersonHas(OLDER)
    thePersonHasASessionFromBefore()
    codexIsTurnedOn = false
    await koloftIsTestedWith(NEXT)
    await whatRunsBehindTheTabsEnded()
    expect(installs()).toEqual([])
    codexIsTurnedOn = true
    await list.read()
    await theCopyArrives()
  })

  it("the list no longer names the version of Koloft's only copy, and wants an older one: a tab opens on that copy at once, called newer than tested, and the next one runs the wanted version that arrived behind it", async () => {
    koloftHas(NEWER)
    theDownload.holds()
    expect(await aTabThatStartsRuns('first')).toBe(copyOf(NEWER))
    expect(said).toEqual([expect.stringMatching(NOT_TESTED_WITH)])
    theDownload.goesOn()
    await theCopyArrives()
    expect(await aTabThatStartsRuns('second')).toBe(copyOf(TESTED))
    expect(said).toHaveLength(1)
  })

  it("a person's Codex newer than the new answer is called so on the tab that runs it, though it was not when Koloft first looked", async () => {
    thePersonHas(TESTED)
    expect(await sessions.availability()).toMatchObject({ verified: true })
    await koloftIsTestedWith(OLDER)
    theDownload.holds()
    expect(await aTabThatStartsRuns('tab')).toBe(personsCodex())
    expect(said).toEqual([expect.stringContaining(`Codex ${TESTED} is newer than the version`)])
    theDownload.goesOn()
    await theCopyArrives()
  })
})

// ADR-0067
describe('when the list takes a version back', () => {
  const NEXT = '9.7.0'
  const takesBackTheTestedOne = (...listed: string[]): Promise<void> =>
    theListSays({ codex: good(TESTED, ...listed), bad: { codex: [TESTED] } })
  const itsProblem = expect.stringMatching(new RegExp(`${TESTED} has a known problem`))

  it('with the version before still on disk, new tabs run that one at once, with no download and no notice, and a tab open on the bad one goes on', async () => {
    koloftHas(OLDER)
    koloftHas(TESTED)
    expect(await aTabThatStartsRuns('open')).toBe(copyOf(TESTED))
    await takesBackTheTestedOne(OLDER)
    await whatRunsBehindTheTabsEnded()
    expect(await sessions.availability()).toMatchObject({ version: OLDER, isKoloftsCopy: true })
    expect(await aTabThatStartsRuns('next')).toBe(copyOf(OLDER))
    expect(sessions.hasTab('open')).toBe(true)
    expect(fs.existsSync(copyOf(TESTED))).toBe(true)
    expect(installs()).toEqual([])
    expect(said).toEqual([])
  })

  it('the bad copy, still on disk, is not run again while a higher version is on its way', async () => {
    koloftHas(OLDER)
    koloftHas(TESTED)
    theDownload.holds()
    await takesBackTheTestedOne(OLDER, NEXT)
    expect(await aTabThatStartsRuns('meanwhile')).toBe(copyOf(OLDER))
    theDownload.goesOn()
    await theCopyArrives(NEXT)
  })

  it.each([
    { bad: "Koloft's only copy", have: () => koloftHas(TESTED) },
    { bad: "the person's own Codex", have: () => thePersonHas(TESTED) }
  ])(
    'only a bad version is there, $bad: a new tab waits for the good one, told to the person, and starts on it',
    async ({ have }) => {
      have()
      await takesBackTheTestedOne(OLDER)
      theDownload.holds()
      const starting = start('tab')
      await vi.waitFor(
        () => expect(installs()).toEqual([installOf(folderOf(OLDER))]),
        A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
      )
      expect(said).toEqual([
        expect.stringMatching(new RegExp(`${TESTED} has a known problem.*Downloading ${OLDER}`))
      ])
      expect(tabs).toEqual([])
      theDownload.goesOn()
      await starting
      expect(programOf('tab')).toBe(copyOf(OLDER))
      expect(said).toHaveLength(1)
    }
  )

  it('that download fails: the tab opens on the bad version with a notice, the next one opens without waiting for another try, and ten minutes later a tab gets the good one', async () => {
    koloftHas(TESTED)
    await takesBackTheTestedOne(OLDER)
    theDownload.does('exit 1')
    expect(await aTabThatStartsRuns('first')).toBe(copyOf(TESTED))
    expect(said).toEqual([expect.stringContaining('Downloading'), itsProblem])
    expect(await aTabThatStartsRuns('second')).toBe(copyOf(TESTED))
    expect(installs()).toHaveLength(1)

    theDownload.works()
    later(DOWNLOAD_AGAIN_AFTER_MS + 1000)
    expect(await aTabThatStartsRuns('third')).toBe(copyOf(OLDER))
  })

  it('that download takes more than five minutes: two tabs opened at the same moment then both open on the bad version, with a notice, neither waiting twice; the download goes on, and a tab after it runs the good one', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: Date.now() })
    koloftHas(TESTED)
    await takesBackTheTestedOne(OLDER)
    theDownload.holds()
    const atTheSameMoment = ['first', 'beside it']
    const starting = Promise.all(atTheSameMoment.map((tabId) => start(tabId)))
    await vi.waitFor(
      () => expect(installs()).toHaveLength(1),
      A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
    )
    await vi.advanceTimersByTimeAsync(4 * MINUTE_MS)
    expect(tabs).toEqual([])
    await vi.advanceTimersByTimeAsync(MINUTE_MS)
    await starting
    expect(atTheSameMoment.map(programOf)).toEqual([copyOf(TESTED), copyOf(TESTED)])
    expect(said).toEqual(expect.arrayContaining([itsProblem]))

    theDownload.goesOn()
    await theCopyArrives(OLDER)
    expect(await aTabThatStartsRuns('after')).toBe(copyOf(OLDER))
    expect(installs()).toHaveLength(1)
  })

  it('a tab that waits for the good version gets it while the download of another one, taken back meanwhile, still runs', async () => {
    koloftHas(TESTED)
    await start('open')
    theDownload.holds(NEXT)
    await koloftIsTestedWith(NEXT)
    await vi.waitFor(
      () => expect(installs()).toEqual([installOf(folderOf(NEXT))]),
      A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
    )
    await theListSays({ codex: good(TESTED, NEXT, OLDER), bad: { codex: [TESTED, NEXT] } })
    expect(await aTabThatStartsRuns('next')).toBe(copyOf(OLDER))
    expect(fs.existsSync(copyOf(NEXT))).toBe(false)
  })

  // CODEX§16
  it('a tab on an SSH machine takes along which versions the list calls bad, for a machine that has only one of those', async () => {
    koloftHas(OLDER)
    await takesBackTheTestedOne(OLDER)
    await start('remote', ON_THE_MACHINE)
    expect(filesUnder(world.userData + '/remote')).toContain(TESTED)
  })

  it('a version a tab already called newer than tested gets its own notice once the list takes it back', async () => {
    thePersonHas(NEWER)
    theDownload.does('exit 1')
    await start('before')
    await whatRunsBehindTheTabsEnded()
    expect(said).toEqual([expect.stringMatching(NOT_TESTED_WITH)])
    await theListSays({ codex: good(TESTED), bad: { codex: [NEWER] } })
    expect(await aTabThatStartsRuns('after')).toBe(personsCodex())
    expect(said.at(-1)).toMatch(new RegExp(`${NEWER} has a known problem`))
  })

  describe('and it is the built-in one, with no other good one listed', () => {
    const BEFORE_IT = '0.170.0'
    const takesBackTheBuiltInOne = (): Promise<void> =>
      theListSays({ bad: { codex: [TESTED_CODEX_VERSION] } })

    it.each([
      {
        there: "the person's own good Codex",
        have: () => {
          koloftHas(TESTED_CODEX_VERSION)
          thePersonHas(BEFORE_IT)
        },
        runs: personsCodex
      },
      {
        there: 'an older good copy',
        have: () => {
          koloftHas(TESTED_CODEX_VERSION)
          koloftHas(BEFORE_IT)
        },
        runs: () => copyOf(BEFORE_IT)
      },
      {
        there: "an older good copy beside the person's bad one",
        have: () => {
          thePersonHas(TESTED_CODEX_VERSION)
          koloftHas(BEFORE_IT)
        },
        runs: () => copyOf(BEFORE_IT)
      }
    ])('$there runs, with no notice, and nothing is downloaded', async ({ have, runs }) => {
      have()
      await takesBackTheBuiltInOne()
      expect(await aTabThatStartsRuns('first')).toBe(runs())
      await list.read()
      await whatRunsBehindTheTabsEnded()
      expect(await aTabThatStartsRuns('second')).toBe(runs())
      expect(said).toEqual([])
      expect(installs()).toEqual([])
    })

    it.each([
      {
        bad: "Koloft's copy",
        have: () => koloftHas(TESTED_CODEX_VERSION),
        runs: () => copyOf(TESTED_CODEX_VERSION)
      },
      {
        bad: "the person's own",
        have: () => thePersonHas(TESTED_CODEX_VERSION),
        runs: personsCodex
      }
    ])(
      'only the bad one is there, $bad: a tab opens on it without waiting, with the notice, and nothing is downloaded',
      async ({ have, runs }) => {
        have()
        await takesBackTheBuiltInOne()
        expect(await aTabThatStartsRuns('tab')).toBe(runs())
        await whatRunsBehindTheTabsEnded()
        expect(said).toEqual([
          expect.stringMatching(new RegExp(`${TESTED_CODEX_VERSION} has a known problem`))
        ])
        expect(installs()).toEqual([])
      }
    )
  })

  it("a good Codex of the person's goes before Koloft's bad copy, so no tab waits while the good version downloads", async () => {
    thePersonHas(OLDER)
    koloftHas(TESTED)
    await takesBackTheTestedOne(NEXT)
    theDownload.holds()
    expect(await aTabThatStartsRuns('tab')).toBe(personsCodex())
    expect(said).toEqual([])
    theDownload.goesOn()
    await theCopyArrives(NEXT)
  })

  it("Koloft's good copy goes before the person's own Codex when that is the bad version", async () => {
    thePersonHas(TESTED)
    koloftHas(OLDER)
    await takesBackTheTestedOne(OLDER)
    expect(await aTabThatStartsRuns('tab')).toBe(copyOf(OLDER))
    expect(said).toEqual([])
    expect(installs()).toEqual([])
  })
})

// ADR-0066
describe("the maker's own signature on Koloft's copy", () => {
  beforeEach(() => {
    delete process.env.KOLOFT_TEST_BACKGROUND
    box.theOfficialInstallerRuns = inHome('installer')
    thePersonHas(OLDER)
  })

  const onlyAnInstallerIsNamed = (): void => {}
  const onlyInTestMode = (): void => {
    process.env.KOLOFT_TEST_BACKGROUND = '1'
    delete process.env.KOLOFT_TEST_TOOL_INSTALLER
  }

  it.each([
    {
      signer: 'nobody',
      where: 'a test installer is named, outside a test',
      given: onlyAnInstallerIsNamed,
      does: ''
    },
    {
      signer: 'another maker',
      where: 'a test names no installer',
      given: onlyInTestMode,
      does: `bin="$CODEX_HOME/packages/standalone/current/bin"; mkdir -p "$bin"; cp /bin/ls "$bin/codex"; exit 0`
    }
  ])(
    "a download signed by $signer is never run and is deleted, the log says why, tabs go on with the person's Codex, and it is not downloaded again while Koloft is open, also where $where",
    async ({ given, does }) => {
      given()
      theDownload.does(does)
      expect(await aTabThatStartsRuns('first')).toBe(personsCodex())
      await whatRunsBehindTheTabsEnded()
      await theLogSays(new RegExp(`${TESTED} is not signed`))
      expect(fs.existsSync(folderOf(TESTED))).toBe(false)
      later(DOWNLOAD_AGAIN_AFTER_MS + 1000)
      expect(await aTabThatStartsRuns('second')).toBe(personsCodex())
      await list.read()
      await whatRunsBehindTheTabsEnded()
      expect(installs()).toHaveLength(1)
      expect(linesOf('asked').join('\n')).not.toContain(TESTED)
    }
  )

  it('a download signed by OpenAI is run; once somebody changes that copy, the next tab does not run it', async () => {
    box.signedByOpenAi.set(copyOf(TESTED), codexThatSays(TESTED))
    await start('first')
    await theCopyArrives()
    expect(await aTabThatStartsRuns('second')).toBe(copyOf(TESTED))

    fs.appendFileSync(copyOf(TESTED), '# changed by somebody\n')
    expect(await aTabThatStartsRuns('third')).toBe(personsCodex())
  })

  it('a copy that fails the check starts no tab, and is deleted only once no process runs from it, by the next start of Koloft', async () => {
    koloftHas(TESTED)
    theDownload.does('exit 0')
    const runsFromIt = aProcessThatHoldsOpen(copyOf(TESTED))
    const itEnded = new Promise((ended) => runsFromIt.once('exit', ended))
    try {
      expect(await aTabThatStartsRuns('first')).toBe(personsCodex())
      await whatRunsBehindTheTabsEnded()
      await theLogSays(new RegExp(`${TESTED} is not signed`))
      expect(fs.existsSync(copyOf(TESTED))).toBe(true)
      expect(await aTabThatStartsRuns('second')).toBe(personsCodex())
    } finally {
      runsFromIt.kill()
    }
    await itEnded
    await koloftStartsAgain()
    expect(await aTabThatStartsRuns('third')).toBe(personsCodex())
    await whatRunsBehindTheTabsEnded()
    expect(fs.existsSync(folderOf(TESTED))).toBe(false)
    expect(linesOf('asked').join('\n')).not.toContain(TESTED)
  })
})

// ADR-0066
describe('the hourly look at the copies on disk', () => {
  function theDiskIsSlowToMarkACopyAsUsed(): void {
    const { utimes } = fs
    const slow = vi
      .spyOn(fs, 'utimes')
      .mockImplementation((...mark) => void setTimeout(() => utimes(...mark), 50))
    onTestFinished(() => slow.mockRestore())
  }

  it('removes a version nobody used for a day, with no download and for a person who has no session any more', async () => {
    const [UNUSED, USED_SINCE] = ['9.1.0', '9.2.0']
    for (const version of [UNUSED, USED_SINCE, TESTED]) koloftHas(version)
    nobodyUsedTheCopyFor(UNUSED, 25 * HOUR_MS)
    nobodyUsedTheCopyFor(TESTED, 25 * HOUR_MS)
    nobodyUsedTheCopyFor(USED_SINCE, 23 * HOUR_MS)
    await list.read()
    await whatRunsBehindTheTabsEnded()
    expect(fs.readdirSync(koloftsFolder()).sort()).toEqual([USED_SINCE, TESTED])
  })

  it.each([
    {
      who: 'who turned Codex off',
      given: () => {
        codexIsTurnedOn = false
      }
    },
    { who: 'with no Codex session', given: () => {} }
  ])(
    'keeps the copy the next tab runs when Koloft starts after days, and its first read of the list names a newer version, for a person $who',
    async ({ given }) => {
      given()
      koloftHas(OLDER)
      nobodyUsedTheCopyFor(OLDER, 3 * DAY_MS)
      await koloftIsTestedWith(NEWER)
      await whatRunsBehindTheTabsEnded()
      expect(installs()).toEqual([])
      theDownload.holds()
      expect(await aTabThatStartsRuns('tab')).toBe(copyOf(OLDER))
    }
  )

  it('removes nothing while no copy starts and the person has no Codex', async () => {
    koloftHas(OLDER, '#!/bin/sh\nexit 1\n')
    nobodyUsedTheCopyFor(OLDER, 3 * DAY_MS)
    await list.read()
    await whatRunsBehindTheTabsEnded()
    expect(await sessions.availability()).toMatchObject({ available: false })
    expect(fs.existsSync(copyOf(OLDER))).toBe(true)
  })

  it('keeps the older copy this Koloft still points to, though no tab was started for more than a day', async () => {
    koloftHas(OLDER)
    expect(await sessions.availability()).toMatchObject({ version: OLDER })
    await vi.waitFor(() =>
      expect(fs.statSync(folderOf(OLDER)).mtimeMs).toBeGreaterThan(Date.now() - MINUTE_MS)
    )
    nobodyUsedTheCopyFor(OLDER, 25 * HOUR_MS)
    theDiskIsSlowToMarkACopyAsUsed()
    await list.read()
    await whatRunsBehindTheTabsEnded()
    expect(fs.existsSync(copyOf(OLDER))).toBe(true)
  })

  it('a second, newer Koloft on the same Mac removes no copy the first one still points to, though the first started no tab for days', async () => {
    const [UNUSED, FOR_THE_NEWER_KOLOFT] = ['9.1.0', '9.7.0']
    const newerKoloftsList = listFor('0.91.0')
    const newerKoloft = theSessionsOf(newerKoloftsList, recordingPty('unused').pty)
    readsTheList(newerKoloftsList, newerKoloft)
    for (const version of [UNUSED, TESTED, FOR_THE_NEWER_KOLOFT]) koloftHas(version)
    await theListSays({
      codex: [...good(TESTED), { version: FOR_THE_NEWER_KOLOFT, koloft: '0.91.0' }]
    })
    expect(await sessions.availability()).toMatchObject({ version: TESTED, isKoloftsCopy: true })
    for (const version of [UNUSED, TESTED]) nobodyUsedTheCopyFor(version, 3 * DAY_MS)

    await list.read()
    await vi.waitFor(() =>
      expect(fs.statSync(folderOf(TESTED)).mtimeMs).toBeGreaterThan(Date.now() - DAY_MS)
    )
    await newerKoloftsList.read()
    await whatRunsBehindTheTabsEnded()
    expect(await newerKoloft.availability()).toMatchObject({ version: FOR_THE_NEWER_KOLOFT })
    expect(fs.existsSync(folderOf(UNUSED))).toBe(false)
    expect(fs.existsSync(copyOf(TESTED))).toBe(true)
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
      installCommand: () => 'exit 1',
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
      env: { HOME: world.home, PATH: '/usr/bin:/bin', KOLOFT_UTIL: '1' }
    }).catch((ended: { stdout: string }) => ended)
    return stdout
  }

  it('with a Codex too old to run and its download failed, the tab says which version Koloft needs, and leaves the Codex of the person alone', async () => {
    thePersonHas(TOO_OLD)
    theDownload.does('exit 1')
    expect(await whatTheSignInTabShows()).toContain(
      `Koloft needs Codex CLI ${MIN_CODEX_VERSION} or newer, and this Mac has ${TOO_OLD}`
    )
    expect(installs()).toEqual([installOf(folderOf(TESTED))])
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

  it('with no Codex at all, the tab installs one for the person and signs in with it, in the folder of the account, and nothing that Codex runs is taken for the person typing in a plain shell', async () => {
    writeProgram(
      inHome('installer'),
      `#!/bin/sh
echo "$1 for the person" >> "${inHome('installs')}"
mkdir -p "$HOME/.local/bin"
printf '#!/bin/sh\\necho "codex $* in $CODEX_HOME, plain shell: \${KOLOFT_UTIL:-no}"\\n' > "$HOME/.local/bin/codex"
chmod 755 "$HOME/.local/bin/codex"
`
    )
    expect(await whatTheSignInTabShows()).toContain(
      `codex login in ${codexHomeOf(world.userData, 'work')}, plain shell: no`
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
