import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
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
  officialInstalls: [] as { command: string; env: NodeJS.ProcessEnv }[]
}))

vi.mock('child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('child_process')>()
  return {
    ...real,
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
import type { CodexSessions } from '../../src/agents/codex/main/codexSessions'
import { DOWNLOAD_AGAIN_AFTER_MS } from '../../src/agents/kit/main/ownCopy'
import { forgetAgentsInLoginShell } from '../../src/main/loginShell'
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
const A_DOWNLOAD_BEHIND_A_TAB_HAS_STARTED_WITHIN_MS = 1000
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
let said: string[]
let ranOnTheMachine: string[]
let logged: ReturnType<typeof vi.spyOn>
let envBefore: Record<string, string | undefined>

const inHome = (name: string): string => path.join(world.home, name)
const personsCodex = (): string => inHome('persons-bin/codex')
const koloftsFolder = (): string => path.join(world.userData, 'codex-cli')
const copyOf = (version: string): string =>
  path.join(koloftsFolder(), 'packages/standalone/releases', `${version}-test-mac`, 'bin/codex')

const codexThatSays = (version: string): string =>
  `#!/bin/sh\n[ "$1" = --version ] && echo "codex-cli ${version}"\n`

function writeProgram(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, { mode: 0o755 })
}

const thePersonHas = (version: string): void => writeProgram(personsCodex(), codexThatSays(version))

function koloftHas(version: string, text = codexThatSays(version)): void {
  writeProgram(copyOf(version), text)
  const current = path.join(koloftsFolder(), 'packages/standalone/current')
  fs.rmSync(current, { force: true })
  fs.symlinkSync(path.join(copyOf(version), '../..'), current)
}

const installs = (): string[] =>
  fs.existsSync(inHome('installs'))
    ? fs.readFileSync(inHome('installs'), 'utf8').trim().split('\n')
    : []

const theDownload = {
  holds: (): void => fs.writeFileSync(inHome('installer-holds'), ''),
  goesOn: (): void => fs.rmSync(inHome('installer-holds')),
  does: (line: string): void => fs.writeFileSync(inHome('installer-first'), line),
  works: (): void => fs.rmSync(inHome('installer-first'), { force: true })
}

function writeInstaller(): void {
  writeProgram(
    inHome('installer'),
    `#!/bin/sh
echo "$1 into $CODEX_HOME" >> "${inHome('installs')}"
while [ -f "${inHome('installer-holds')}" ]; do /bin/sleep 0.02; done
[ ! -f "${inHome('installer-first')}" ] || . "${inHome('installer-first')}"
version=$(cat "${inHome('tested')}")
release="$CODEX_HOME/packages/standalone/releases/$version-test-mac"
mkdir -p "$release/bin"
printf '#!/bin/sh\\n[ "$1" = --version ] && echo "codex-cli %s"\\n' "$version" > "$release/bin/codex"
chmod 755 "$release/bin/codex"
ln -sfn "$release" "$CODEX_HOME/packages/standalone/current"
echo installed
`
  )
}

function koloftIsTestedWith(version: string): void {
  box.tested = version
  fs.writeFileSync(inHome('tested'), version)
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
    `export PATH="${path.dirname(personsCodex())}:/usr/bin:/bin"\nexport FROM_THE_PROFILE=first\n`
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
})

afterEach(async () => {
  await sessions.stopAll()
  vi.useRealTimers()
  logged.mockRestore()
  for (const [name, value] of Object.entries(envBefore))
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  forgetAgentsInLoginShell()
  await world.gone()
})

// ADR-0064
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
      await vi.waitFor(() => expect(installs()).toEqual([`codex into ${koloftsFolder()}`]))
      expect(said.filter((line) => NOT_TESTED_WITH.test(line))).toHaveLength(notices)

      theDownload.goesOn()
      await theCopyArrives()
      expect(await aTabThatStartsRuns('second')).toBe(fs.realpathSync(copyOf(TESTED)))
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
    expect(await aTabThatStartsRuns('second')).toBe(fs.realpathSync(copyOf(TESTED)))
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

  async function aTabWhoseCopyArrivesInTheMiddleOfItsStart(meanwhile: () => void): Promise<void> {
    thePersonHas(OLDER)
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

  it('a tab in the middle of its start when the copy arrives keeps the environment it began with, though the shell profile changed meanwhile', async () => {
    await aTabWhoseCopyArrivesInTheMiddleOfItsStart(() => {
      fs.appendFileSync(inHome('.zshrc'), 'export FROM_THE_PROFILE=second\n')
      later(LONGER_THAN_ONE_LOGIN_SHELL_ANSWERS_FOR_MS)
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
    expect(programOf('tab')).toBe(fs.realpathSync(copyOf(TESTED)))
    expect(said).toHaveLength(1)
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

  it('a too old Codex whose download fails starts nothing and says which version Koloft needs and which this Mac has; the download is tried again only ten minutes later', async () => {
    thePersonHas(TOO_OLD)
    theDownload.does('echo "could not resolve host"; exit 1')
    const needs = `Koloft needs Codex CLI ${MIN_CODEX_VERSION} or newer, and this Mac has ${TOO_OLD}`
    await expect(start('first')).rejects.toThrow(needs)
    expect(said.at(-1)).toContain(needs)
    later(DOWNLOAD_AGAIN_AFTER_MS / 2)
    await expect(start('second')).rejects.toThrow(needs)
    expect(installs()).toHaveLength(1)
    expect(tabs).toEqual([])

    theDownload.works()
    later(DOWNLOAD_AGAIN_AFTER_MS / 2 + 1000)
    expect(await aTabThatStartsRuns('third')).toBe(fs.realpathSync(copyOf(TESTED)))
    expect(installs()).toHaveLength(2)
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
      await new Promise((resolve) =>
        setTimeout(resolve, A_DOWNLOAD_BEHIND_A_TAB_HAS_STARTED_WITHIN_MS)
      )
      expect(installs()).toHaveLength(1)
      expect(said).toEqual([expect.stringMatching(NOT_TESTED_WITH)])

      theDownload.works()
      later(DOWNLOAD_AGAIN_AFTER_MS / 2 + 1000)
      expect(await aTabThatStartsRuns('third')).toBe(personsCodex())
      await theCopyArrives()
      expect(await aTabThatStartsRuns('fourth')).toBe(fs.realpathSync(copyOf(TESTED)))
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
    expect(env.CODEX_HOME).toBe(koloftsFolder())
    expect(path.relative(koloftsFolder(), env.CODEX_INSTALL_DIR!)).not.toMatch(/^\.\./)
    const folders = env.PATH!.split(':')
    expect(folders).toContain(env.CODEX_INSTALL_DIR)
    expect(folders).not.toContain(path.dirname(personsCodex()))
  })
})

// ADR-0064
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
      expect(await aTabThatStartsRuns('open')).toBe(fs.realpathSync(copyOf(TESTED)))
      const before = installs().length

      koloftIsTestedWith(NEXT)
      expect(await aTabThatStartsRuns('next')).toBe(fs.realpathSync(copyOf(TESTED)))
      await theCopyArrives()
      expect(await aTabThatStartsRuns('after')).toBe(fs.realpathSync(copyOf(NEXT)))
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
