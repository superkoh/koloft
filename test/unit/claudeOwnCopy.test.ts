/// <reference types="electron-vite/node" />
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import { execFile, execFileSync } from 'child_process'
import { randomBytes } from 'crypto'
import { setTimeout } from 'timers/promises'
import { promisify } from 'util'
import { app } from 'electron'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-own-claude-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

afterAll(() => fs.rmSync(app.getPath('userData'), { recursive: true, force: true }))

const signedByTheMaker = vi.hoisted(() => new Set<string>())

vi.mock('child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('child_process')>()
  const { promisify } = await import('node:util')
  type Ended = (error: Error | null, stdout: string, stderr: string) => void
  const execFile = (file: string, args: string[], ...rest: [Ended]): unknown => {
    const isSigned = file === '/usr/bin/codesign' && signedByTheMaker.has(args.at(-1)!)
    return real.execFile(isSigned ? '/usr/bin/true' : file, args, ...rest)
  }
  return {
    ...real,
    execFile: Object.assign(execFile, { [promisify.custom]: promisify(real.execFile) })
  }
})

vi.mock('../../src/agents/claude/main/transcriptSearchWorker?nodeWorker', () => ({
  default: () => {}
}))

vi.mock('../../src/agents/claude/main/claudeAccountProbe', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  probeAccount: async () => ({ ok: true })
}))

import { MIN_CLAUDE_VERSION } from '../../src/agents/claude/main/claudeMinimum'
import { forgetClaudeProbe } from '../../src/agents/claude/main/claudeProbe'
import type { ClaudeBackend } from '../../src/agents/claude/main/backend'
import { start as startClaude } from '../../src/agents/claude/main/start'
import { upsertAccountMeta } from '../../src/main/accounts'
import type { KoloftForAgents, KoloftSessions, StartedAgent } from '../../src/main/agentServices'
import { GithubRepos } from '../../src/main/githubRepos'
import { Hosts } from '../../src/main/host/hosts'
import { localHost } from '../../src/main/host/localHost'
import type { TestedVersions } from '../../src/main/testedVersions'
import { tabPackageDir } from '../../src/main/remote/paths'
import { SessionRuntime } from '../../src/core/agent/sessionRuntime'
import type { CreateTabOptions } from '../../src/shared/types'
import type { ListSays } from '../e2e/helpers/agentVersionList'
import { everyAgentsShimScripts, setupShimAsKoloftDoes } from './helpers/agentShims'
import {
  MACHINE_PACKAGE,
  machineIn,
  makeWorld,
  ON_THE_MACHINE,
  recordingPty,
  recordingSsh,
  type TabStarted,
  type World
} from './helpers/agentTabs'
import { setupHookScripts } from './helpers/hookScripts'
import { ONLY_A_NEWER_CLAUDE_KNOWS_IT, standInClaude } from './helpers/standInClaude'
import { toldByTheStartHooks } from './helpers/toldAtStart'
import {
  good,
  koloftsCopyArrives,
  ownCopyTestsOf,
  THIS_KOLOFT,
  WHERE_THE_PERSON_HAS_IT,
  writeProgram
} from './helpers/ownCopy'
import { A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN } from './helpers/busyMachine'

const TOO_OLD = '2.1.99'
const OLDER = '9.5.1'
const LISTED = '9.5.3'
const NEXT = '9.5.4'
const NEWER = '9.5.9'
const A_NEWER_KOLOFT = '0.91.0'
const ACCOUNT = 'work'
const A_JOB = '1a2b3c4d'
const A_SESSION_ID = '01a2a53f-fb7f-7000-8000-000000000001'
const KOLOFT_HAS_NOTED_THE_FILES_IT_LOOKED_AT_MS = 200

const ENV_THE_TESTS_SET = [
  'SHELL',
  'ZDOTDIR',
  'KOLOFT_TEST_TOOL_INSTALLER',
  'KOLOFT_TEST_BACKGROUND',
  'KOLOFT_KEYCHAIN_FILE',
  'KOLOFT_CLAUDE_CMD',
  'DISABLE_AUTOUPDATER'
]

let world: World
let list: TestedVersions
let claudeIsTurnedOn: boolean
let claude: StartedAgent
let backend: ClaudeBackend
let terminals: ReturnType<typeof recordingPty>
let settingsDir: string
let shimDir: string
let behindTheTabs: Promise<void>[]
let envBefore: Record<string, string | undefined>

const { inHome, linesOf, installs, installOf, theDownload, writeInstaller, listFor, aNewListSays } =
  ownCopyTestsOf({
    agent: 'claude',
    home: () => world.home,
    folderToFillIsIn: 'KOLOFT_COPY_FOLDER'
  })
const personsClaude = (): string => inHome('persons-bin/claude')
const folderOf = (version: string): string => path.join(world.userData, 'claude-cli', version)
const copyOf = (version: string): string =>
  path.join(folderOf(version), 'claude.app/Contents/MacOS/claude')

const claudeThatSays = (version: string): string => standInClaude(world.home, version)

const thePersonHas = (version: string): void =>
  writeProgram(personsClaude(), claudeThatSays(version))
const koloftHas = (version: string): void => writeProgram(copyOf(version), claudeThatSays(version))

const timesTheirsWasTold = (what: string): number =>
  linesOf('asked').filter((line) => line.endsWith(` ${what}`)).length

const putsTheAppInPlace = (): string => `
program="$KOLOFT_COPY_FOLDER/claude.app/Contents/MacOS/claude"
[ -n "$KOLOFT_COPY_FOLDER" ] || { version=99.0.0; program="$HOME/.local/bin/claude"; }
mkdir -p "$(dirname "$program")"
sed "s/@VERSION@/$version/" "${inHome('claude-of-any-version')}" > "$program"
chmod 755 "$program"`

const theListSays = (says: ListSays): Promise<void> => aNewListSays(list, says)

const theListNames = (...versions: string[]): Promise<void> =>
  theListSays({ claude: good(...versions) })

const whatRunsBehindTheTabsEnded = async (): Promise<unknown> => Promise.all(behindTheTabs)

function noteWhatRunsBehindTheTabs(): void {
  const { program } = backend['d']
  const noted = <A extends unknown[]>(run: (...args: A) => Promise<void>) =>
    ((...args: A) => {
      const ended = run(...args)
      behindTheTabs.push(ended)
      return ended
    }) as typeof run
  program.followTheTestedVersions = noted(program.followTheTestedVersions.bind(program))
  const inner = program['program']
  inner['updateBehind'] = noted(inner['updateBehind'].bind(inner))
}

const sessionsOfKoloft = (regDir: string): KoloftSessions =>
  ({
    stored: {
      error: () => {},
      hookRegDir: regDir,
      koloftPrompt: () => '',
      noAccountMessage: () => 'no account',
      workspaceInstructions: async () => [],
      worktreesOfEveryAgent: { recorded: () => false, preparing: new Map() },
      events: () => {}
    },
    hosts: new Hosts(
      localHost(new GithubRepos(), { moreSkillFoldersEveryAccountReads: () => [] }),
      (machine) =>
        machineIn(world, machine, {
          run: recordingSsh().run
        })
    ),
    machines: {
      realPath: (_host: string, p: string) => p,
      setupLine: () => undefined,
      alive: () => new Set(),
      connected: () => false,
      pokeNow: () => {},
      heartbeatSaid: () => []
    },
    resumeProbes: { recorded: () => false },
    agentTools: { enabled: () => false, pluginFolder: () => undefined },
    builtInStatusLine: () => undefined,
    docsPluginFolder: () => undefined,
    docsWritingOn: () => false,
    skipPermissions: () => false,
    assistOf: () => undefined,
    pastedPicturesDir: () => inHome('pasted')
  }) as unknown as KoloftSessions

function koloftStarts(): void {
  list = listFor(THIS_KOLOFT)
  claude = startClaude({
    userData: world.userData,
    testedVersions: list,
    isTurnedOn: () => claudeIsTurnedOn,
    runtime: new SessionRuntime(),
    pty: Object.assign(terminals.pty as object, { shimDir }),
    homeAccounts: {
      accountViews: () => [],
      sessionAccounts: () => undefined,
      usageViews: new Map(),
      viewKey: (name: string) => name
    },
    keptPickOf: () => undefined,
    pushAccounts: () => {},
    signInChanged: () => {},
    loginEnvReady: async () => {},
    cronTestMs: (_name: string, dflt: number) => dflt,
    setupLine: () => undefined,
    installStarted: () => {},
    installTabOf: () => null,
    signInsWithoutATab: { opened: () => {}, done: () => {} }
  } as unknown as KoloftForAgents)
  const { hookDir, settingsDir: dir, regDir } = setupHookScripts()
  settingsDir = dir
  claude.appReady({ hookDir, settingsDir, shimRegDir: inHome('sessions') })
  backend = claude.sessions(sessionsOfKoloft(regDir)).backend as ClaudeBackend
  noteWhatRunsBehindTheTabs()
}

const pathInATab = (): string =>
  [shimDir, path.dirname(personsClaude()), '/usr/bin', '/bin'].join(':')

const whatATabHasBesideItsLine = (tab: TabStarted): NodeJS.ProcessEnv => ({
  HOME: world.home,
  PATH: pathInATab(),
  KOLOFT_TAB_ID: tab.id,
  KOLOFT_SESSION_DIR: inHome('sessions'),
  KOLOFT_HOOK_SETTINGS: path.join(settingsDir, `${tab.id}.json`),
  KOLOFT_ACCOUNT_PICKED: '1',
  CLAUDE_CODE_OAUTH_TOKEN: 'made-up',
  ...tab.extraEnv,
  ...tab.envSetForThisTab
})

// PLATFORM§2
const runInAShell = (line: string, env: NodeJS.ProcessEnv, cwd = world.repo): Promise<unknown> =>
  promisify(execFile)('/bin/zsh', ['-l', '-i', '-c', `export PATH="${shimDir}:$PATH"; ${line}`], {
    cwd,
    env
  })

const runTheLineOf = (tab: TabStarted): Promise<unknown> =>
  runInAShell(tab.typedLine!, whatATabHasBesideItsLine(tab), tab.cwd)

async function startTab(tabId: string, asked: Partial<CreateTabOptions> = {}): Promise<void> {
  expect(await backend.create({ kind: 'claude', cwd: world.repo, tabId, ...asked })).toMatchObject({
    ok: true
  })
  const tab = terminals.started.at(-1)!
  expect(tab.id).toBe(tabId)
  await runTheLineOf(tab)
}

async function whatRan(during: () => Promise<unknown>): Promise<string | undefined> {
  fs.rmSync(inHome('ran'), { force: true })
  await during()
  const ran = linesOf('ran')
  expect(ran.length).toBeLessThanOrEqual(1)
  return ran[0]
}

const aTabThatStartsRuns = (tabId: string): Promise<string | undefined> =>
  whatRan(() => startTab(tabId))

function settingsFileGivenTo(tabId: string): string {
  const args = linesOf(`args-of-${tabId}`)
  expect(args).toContain('--settings')
  return args[args.indexOf('--settings') + 1]
}

const settingsOfTab = (tabId: string) =>
  JSON.parse(fs.readFileSync(settingsFileGivenTo(tabId), 'utf8')) as {
    env: Record<string, string>
    disableDeepLinkRegistration?: string
  }

const whatTheTabSays = (tabId: string): Promise<string[]> =>
  toldByTheStartHooks(settingsFileGivenTo(tabId), 'startup', {
    HOME: world.home,
    PATH: '/usr/bin:/bin'
  })

const theCopyArrives = (): Promise<unknown> => koloftsCopyArrives(backend, LISTED)

function writeIn(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

const SETTINGS_FILES = {
  'the person’s settings': () => inHome('.claude/settings.json'),
  'the project’s settings': () => path.join(world.repo, '.claude/settings.json')
}

beforeEach(() => {
  envBefore = Object.fromEntries(ENV_THE_TESTS_SET.map((name) => [name, process.env[name]]))
  const made = makeWorld()
  world = { ...made, userData: path.join(made.home, 'Application Support', 'Koloft') }
  fs.mkdirSync(world.userData, { recursive: true })
  signedByTheMaker.clear()
  claudeIsTurnedOn = true
  behindTheTabs = []
  writeInstaller(putsTheAppInPlace())
  fs.writeFileSync(inHome('claude-of-any-version'), claudeThatSays('@VERSION@'))
  fs.writeFileSync(
    inHome('.zshrc'),
    `export PATH="${path.dirname(personsClaude())}:/usr/bin:/bin"\n`
  )
  fs.writeFileSync(
    inHome('keychain.json'),
    JSON.stringify({ 'koloft-dev-anthropic-api': { [ACCOUNT]: 'made-up' } })
  )
  process.env.SHELL = '/bin/zsh'
  process.env.ZDOTDIR = world.home
  process.env.KOLOFT_TEST_TOOL_INSTALLER = inHome('installer')
  process.env.KOLOFT_TEST_BACKGROUND = '1'
  process.env.KOLOFT_KEYCHAIN_FILE = inHome('keychain.json')
  delete process.env.KOLOFT_CLAUDE_CMD
  delete process.env.DISABLE_AUTOUPDATER
  upsertAccountMeta({
    name: ACCOUNT,
    kind: 'apikey',
    enabled: true,
    fable: 'unknown',
    status: 'ok',
    addedAt: 1
  })
  forgetClaudeProbe()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  shimDir = setupShimAsKoloftDoes(inHome('git-auth'), '/no/gh', everyAgentsShimScripts()).shimDir
  terminals = recordingPty('unused')
  koloftStarts()
})

afterEach(async () => {
  theDownload.goesOn()
  await whatRunsBehindTheTabsEnded()
  vi.restoreAllMocks()
  for (const [name, value] of Object.entries(envBefore))
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  forgetClaudeProbe()
  await world.gone()
})

// ADR-0067
describe.each<{ why: string; says?: ListSays }>([
  { why: 'has never been read' },
  { why: 'names other agents only', says: { codex: good(LISTED) } },
  {
    why: 'names only a version for a newer Koloft',
    says: { claude: [{ version: LISTED, koloft: A_NEWER_KOLOFT }] }
  },
  {
    why: 'took back the only version it names',
    says: { claude: good(LISTED), bad: { claude: [LISTED] } }
  }
])('while the list $why', ({ says }) => {
  beforeEach(async () => {
    if (says) await theListSays(says)
  })

  it('a tab runs the person’s own Claude Code as before, though a copy is on disk, and nothing is downloaded', async () => {
    thePersonHas(OLDER)
    koloftHas(LISTED)
    expect(await aTabThatStartsRuns('tab')).toBe(personsClaude())
    await whatRunsBehindTheTabsEnded()
    expect(installs()).toEqual([])
    expect(timesTheirsWasTold('update')).toBe(0)
    expect(await whatTheTabSays('tab')).toEqual([])
    expect(settingsOfTab('tab')).not.toHaveProperty('disableDeepLinkRegistration')
    expect(settingsOfTab('tab').env).not.toHaveProperty('DISABLE_AUTOUPDATER')
  })

  it('a person’s own Claude Code below the minimum is brought up to date at the start of a tab, and the tab runs it', async () => {
    thePersonHas(TOO_OLD)
    fs.writeFileSync(inHome('update-brings'), claudeThatSays(OLDER))
    expect(await aTabThatStartsRuns('tab')).toBe(personsClaude())
    expect(timesTheirsWasTold('update')).toBe(1)
    expect(fs.readFileSync(personsClaude(), 'utf8')).toBe(claudeThatSays(OLDER))
    expect(installs()).toEqual([])
  })
})

it('while the list names no version, Claude Code is there when the login shell finds it, and not installed when it does not', async () => {
  koloftHas(LISTED)
  expect(await backend.availability()).toMatchObject({ available: false, reason: 'Not installed' })
  thePersonHas(OLDER)
  backend.forgetAvailability()
  expect(await backend.availability()).toMatchObject({ available: true })
})

// ADR-0066
describe('once the list names a version', () => {
  it.each([{ theirs: OLDER }, { theirs: NEWER }])(
    'the first tab starts on the person’s $theirs with the version downloading behind it, and the next one runs the copy; `claude` typed inside it is still the person’s, and theirs is left as it was',
    async ({ theirs }) => {
      thePersonHas(theirs)
      await theListNames(LISTED)
      expect(await aTabThatStartsRuns('first')).toBe(personsClaude())
      await theCopyArrives()
      expect(installs()).toEqual([installOf(folderOf(LISTED))])

      expect(await aTabThatStartsRuns('second')).toBe(copyOf(LISTED))
      expect(linesOf('claude-typed-inside')).toEqual([`${theirs} (Claude Code)`])
      expect(installs()).toHaveLength(1)
      expect(timesTheirsWasTold('update')).toBe(0)
      expect(fs.readFileSync(personsClaude(), 'utf8')).toBe(claudeThatSays(theirs))
    }
  )

  it('a tab that runs the copy tells it not to update itself and not to take over the claude-cli:// links; a tab that runs the person’s own is told neither, nor to update its plugins', async () => {
    thePersonHas(OLDER)
    await theListNames(LISTED)
    await startTab('theirs')
    await theCopyArrives()
    await startTab('the copy')
    expect(settingsOfTab('theirs')).not.toHaveProperty('disableDeepLinkRegistration')
    expect(settingsOfTab('theirs').env).not.toHaveProperty('DISABLE_AUTOUPDATER')
    expect(settingsOfTab('theirs').env).not.toHaveProperty('FORCE_AUTOUPDATE_PLUGINS')
    expect(settingsOfTab('the copy').disableDeepLinkRegistration).toBe('disable')
    expect(settingsOfTab('the copy').env.DISABLE_AUTOUPDATER).toBe('1')
  })

  it('the person’s own runs and nothing is downloaded when it is exactly that version', async () => {
    thePersonHas(LISTED)
    await theListNames(LISTED)
    expect(await aTabThatStartsRuns('first')).toBe(personsClaude())
    await whatRunsBehindTheTabsEnded()
    expect(await aTabThatStartsRuns('second')).toBe(personsClaude())
    expect(installs()).toEqual([])
  })

  it('each new tab follows the list as it changes while Koloft is open: the copy, the person’s own once it is taken back, the copy of another version, and the person’s own once the list names none', async () => {
    thePersonHas(OLDER)
    koloftHas(LISTED)
    koloftHas(NEXT)
    expect(await aTabThatStartsRuns('before')).toBe(personsClaude())
    await theListNames(LISTED)
    expect(await aTabThatStartsRuns('listed')).toBe(copyOf(LISTED))
    await theListSays({ claude: good(LISTED), bad: { claude: [LISTED] } })
    expect(await aTabThatStartsRuns('taken back')).toBe(personsClaude())
    await theListSays({ claude: good(LISTED, NEXT), bad: { claude: [LISTED] } })
    expect(await aTabThatStartsRuns('another')).toBe(copyOf(NEXT))
    await theListSays({})
    expect(await aTabThatStartsRuns('none')).toBe(personsClaude())
    expect(installs()).toEqual([])
  })

  it('a person’s own below the minimum is not updated: the tab waits for the copy and runs it', async () => {
    thePersonHas(TOO_OLD)
    await theListNames(LISTED)
    expect(await aTabThatStartsRuns('tab')).toBe(copyOf(LISTED))
    expect(timesTheirsWasTold('update')).toBe(0)
  })

  it('a person’s own below the minimum is not updated when the copy cannot be had either: the tab is refused, with the version Koloft needs and the one this Mac has', async () => {
    thePersonHas(TOO_OLD)
    theDownload.does('exit 1')
    await theListNames(LISTED)
    await expect(startTab('tab')).rejects.toThrow(
      `Koloft needs Claude Code ${MIN_CLAUDE_VERSION} or newer, and this Mac has ${TOO_OLD}`
    )
    expect(terminals.started).toEqual([])
    expect(timesTheirsWasTold('update')).toBe(0)
  })

  it.each([
    { ended: 'opened', theDownloadDoes: 'true', first: { ok: true } },
    { ended: 'failed', theDownloadDoes: 'exit 1', first: { ok: false } }
  ])(
    'a session that waits for the copy to be resumed is not opened a second time meanwhile, and can be resumed again once the first has $ended',
    async ({ theDownloadDoes, first }) => {
      const resumed = () => backend.resume({ sessionId: A_SESSION_ID, cwd: world.repo })
      thePersonHas(TOO_OLD)
      theDownload.does(theDownloadDoes)
      theDownload.holds()
      await theListNames(LISTED)
      const waiting = resumed()
      await vi.waitFor(
        () => expect(linesOf('installer-works')).toEqual(['working']),
        A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
      )
      expect(await resumed()).toMatchObject({
        ok: false,
        message: expect.stringContaining('already opening')
      })
      expect(terminals.started).toEqual([])

      theDownload.goesOn()
      expect(await waiting).toMatchObject(first)
      expect(terminals.started).toHaveLength(first.ok ? 1 : 0)
      thePersonHas(OLDER)
      expect(await resumed()).toMatchObject({ ok: true })
      expect(terminals.started).toHaveLength(first.ok ? 2 : 1)
    }
  )

  it('a tab is refused as not installed, and Claude Code is not available, on a Mac that has none', async () => {
    await theListNames(LISTED)
    await expect(startTab('tab')).rejects.toThrow('Not installed')
    expect(await backend.availability()).toMatchObject({
      available: false,
      reason: 'Not installed'
    })
  })

  it.each([
    { arrives: 'the copy arrives', given: 'is on and has sessions', on: true, hasSessions: true },
    { arrives: 'nothing arrives', given: 'has no sessions', on: true, hasSessions: false },
    { arrives: 'nothing arrives', given: 'is switched off', on: false, hasSessions: true }
  ])(
    'with a person’s own below the minimum and no tab opened, $arrives when Claude Code $given',
    async ({ on, hasSessions }) => {
      if (hasSessions) backend['d'].tracker.track('a session', world.repo)
      thePersonHas(TOO_OLD)
      claudeIsTurnedOn = on
      await theListNames(LISTED)
      await backend.availability()
      await whatRunsBehindTheTabsEnded()
      expect(installs()).toEqual(on && hasSessions ? [installOf(folderOf(LISTED))] : [])
    }
  )

  it('a new Claude Code tab over SSH asks its machine for the version a tab on this Mac would run, naming the ones taken back, as the list says at that moment, and for none while the list names none', async () => {
    thePersonHas(OLDER)
    const theMachineIsAskedFor = async (): Promise<string[]> => {
      expect(
        await backend.create({ kind: 'claude', cwd: ON_THE_MACHINE, tabId: 'remote' })
      ).toMatchObject({ ok: true })
      const machinePackage = inHome(`machine/.koloft/${MACHINE_PACKAGE}`)
      writeProgram(
        path.join(machinePackage, 'ensure.sh'),
        `#!/bin/sh\nprintf '<%s>' "$@" > "$HOME/asked-for"\nexit 4\n`
      )
      const script = path.join(tabPackageDir(world.userData, 'remote'), 'remote.sh')
      fs.mkdirSync(inHome('machine/.koloft/tabs'), { recursive: true })
      await promisify(execFile)('/bin/sh', [script], {
        env: { HOME: inHome('machine'), PATH: '/usr/bin:/bin' }
      }).catch(() => {})
      return linesOf('machine/asked-for')[0].slice(1, -1).split('><').slice(1, 3)
    }
    expect(await theMachineIsAskedFor()).toEqual([])
    await theListNames(LISTED)
    expect(await theMachineIsAskedFor()).toEqual([LISTED, ''])
    await theListSays({ claude: good(LISTED, NEXT), bad: { claude: [LISTED, NEWER] } })
    expect(await theMachineIsAskedFor()).toEqual([NEXT, `${LISTED} ${NEWER}`])
    await theListSays({ claude: good(LISTED), bad: { claude: [LISTED] } })
    expect(await theMachineIsAskedFor()).toEqual([])
  })
})

// CC§44
describe('the plugins of a tab that runs the copy', () => {
  const pluginsAreUpdatedIn = (tabId: string): boolean =>
    settingsOfTab(tabId).env.FORCE_AUTOUPDATE_PLUGINS === '1'

  beforeEach(async () => {
    thePersonHas(OLDER)
    koloftHas(LISTED)
    await theListNames(LISTED)
  })

  it.each([
    { profile: 'says nothing of it', adds: '' },
    {
      profile: 'has every Perl load a module that is not there',
      adds: 'export PERL5OPT=-Mno::such::module\n'
    }
  ])(
    'still get their updates, though the copy itself does not, with a shell profile that $profile',
    async ({ adds }) => {
      fs.appendFileSync(inHome('.zshrc'), adds)
      await startTab('tab')
      expect(pluginsAreUpdatedIn('tab')).toBe(true)
    }
  )

  const inTheirShellProfile = {
    where: 'in their shell profile',
    file: () => inHome('.zshrc'),
    withUpdatesOff: (asItWas: string) => `${asItWas}export DISABLE_AUTOUPDATER=1\n`
  }
  const aNewTab = { kindOfTab: 'new', asked: {} }

  it.each<{
    kindOfTab: string
    asked: Partial<CreateTabOptions>
    where: string
    file: () => string
    withUpdatesOff: (asItWas: string) => string
  }>([
    { ...aNewTab, ...inTheirShellProfile },
    { kindOfTab: 'resumed', asked: { resumeSessionId: A_SESSION_ID }, ...inTheirShellProfile },
    { kindOfTab: 'scheduled', asked: { scheduled: true }, ...inTheirShellProfile },
    ...Object.entries(SETTINGS_FILES).map(([name, file]) => ({
      ...aNewTab,
      where: `in ${name}`,
      file,
      withUpdatesOff: () => JSON.stringify({ env: { DISABLE_AUTOUPDATER: '1' } })
    })),
    {
      ...aNewTab,
      where: 'in Claude Code’s own config',
      file: () => inHome('.claude.json'),
      withUpdatesOff: () => '{"autoUpdates": false}'
    }
  ])(
    'get none in the next tab ($kindOfTab) after the person turns updates off $where while Koloft is open, and get them again in the next one after they turn them on',
    async ({ asked, file, withUpdatesOff }) => {
      const nextTabUpdatesThem = async (tabId: string): Promise<boolean> => {
        expect(await whatRan(() => startTab(tabId, asked))).toBe(copyOf(LISTED))
        return pluginsAreUpdatedIn(tabId)
      }
      expect(await nextTabUpdatesThem('before')).toBe(true)
      const asItWas = fs.existsSync(file()) ? fs.readFileSync(file(), 'utf8') : '{}'
      writeIn(file(), withUpdatesOff(asItWas))
      expect(await nextTabUpdatesThem('turned off')).toBe(false)
      writeIn(file(), asItWas)
      expect(await nextTabUpdatesThem('turned on again')).toBe(true)
    }
  )

  it('get none in a tab that joins a session in the background either, when the person turned updates off in their shell profile while Koloft is open', async () => {
    await startTab('before')
    fs.appendFileSync(inHome('.zshrc'), 'export DISABLE_AUTOUPDATER=1\n')
    vi.spyOn(
      backend as unknown as { backgroundJobOf(sessionId: string): Promise<string> },
      'backgroundJobOf'
    ).mockResolvedValue(A_JOB)
    await startTab('joins', { resumeSessionId: A_SESSION_ID })
    expect(linesOf('args-of-joins')).toEqual(expect.arrayContaining(['attach', A_JOB]))
    expect(pluginsAreUpdatedIn('joins')).toBe(false)
  })
})

describe('a person’s own Claude Code newer than the listed version', () => {
  const inTheirNewerClaude = [
    ...Object.entries(SETTINGS_FILES).map(([name, file]) => ({
      unread: name,
      given: () => writeIn(file(), `{"mode":"${ONLY_A_NEWER_CLAUDE_KNOWS_IT}"}`)
    })),
    {
      unread: 'any settings, as its check fails',
      given: () => writeIn(inHome('doctor-first'), 'exit 1')
    }
  ]

  it.each(inTheirNewerClaude)(
    'runs in the tab when the copy cannot read $unread, and each such tab says which versions there are and why',
    async ({ given }) => {
      thePersonHas(NEWER)
      koloftHas(LISTED)
      given()
      await theListNames(LISTED)
      for (const tabId of ['first', 'second']) {
        expect(await aTabThatStartsRuns(tabId)).toBe(personsClaude())
        expect(await whatTheTabSays(tabId)).toEqual([
          expect.stringMatching(new RegExp(`your own.*${NEWER}.*${LISTED}.*settings`))
        ])
        expect(settingsOfTab(tabId)).not.toHaveProperty('disableDeepLinkRegistration')
      }
    }
  )

  it.each(inTheirNewerClaude)(
    'differs from an older one: the copy then runs though it cannot read $unread, and the tab says nothing',
    async ({ given }) => {
      thePersonHas(OLDER)
      koloftHas(LISTED)
      given()
      await theListNames(LISTED)
      expect(await aTabThatStartsRuns('tab')).toBe(copyOf(LISTED))
      expect(await whatTheTabSays('tab')).toEqual([])
    }
  )

  it.each([
    { after: 'a tab ran the copy', look: () => startTab('before') },
    { after: 'Koloft looked which ones there are', look: () => backend.availability() }
  ])(
    'that came by its own update after $after, with a setting the copy cannot read, runs in the very next tab, which says so',
    async ({ look }) => {
      thePersonHas(OLDER)
      koloftHas(LISTED)
      await theListNames(LISTED)
      await look()
      await setTimeout(KOLOFT_HAS_NOTED_THE_FILES_IT_LOOKED_AT_MS)
      thePersonHas(NEWER)
      inTheirNewerClaude[0].given()
      expect(await aTabThatStartsRuns('next')).toBe(personsClaude())
      expect(await whatTheTabSays('next')).toEqual([
        expect.stringMatching(new RegExp(`your own.*${NEWER}.*${LISTED}`))
      ])
    }
  )

  it('does not run when the list took that newer version back: the copy does, though it cannot read the settings', async () => {
    thePersonHas(NEWER)
    koloftHas(LISTED)
    inTheirNewerClaude[0].given()
    await theListSays({ claude: good(LISTED), bad: { claude: [NEWER] } })
    expect(await aTabThatStartsRuns('tab')).toBe(copyOf(LISTED))
  })

  const saysBoth = (listed: string) => [
    expect.stringMatching(new RegExp(`${listed}.*${NEWER}.*new`))
  ]

  it.each<{ first: string; asked: Partial<CreateTabOptions> }>([
    { first: 'the butler', asked: { conductor: true } },
    { first: 'a scheduled run', asked: { scheduled: true } },
    { first: 'a session another one started', asked: { ownerWords: 'fix it' } }
  ])(
    'is not said in $first, and still is in the first tab the person opens after it, with sessions told not to ask what is next',
    async ({ asked }) => {
      thePersonHas(NEWER)
      koloftHas(LISTED)
      await theListNames(LISTED)
      await startTab('first', { quietTurnEnds: true, ...asked })
      expect(await whatTheTabSays('first')).toEqual([])
      await startTab('the person’s', { quietTurnEnds: true })
      expect(await whatTheTabSays('the person’s')).toEqual(saysBoth(LISTED))
    }
  )

  it('is said in exactly one of several tabs that start at the same time', async () => {
    thePersonHas(NEWER)
    koloftHas(LISTED)
    await theListNames(LISTED)
    const tabs = Array.from({ length: 8 }, (_, i) => `tab-${i}`)
    await Promise.all(
      tabs.map((tabId) => backend.create({ kind: 'claude', cwd: world.repo, tabId }))
    )
    await Promise.all(terminals.started.map(runTheLineOf))
    const said = await Promise.all(tabs.map(whatTheTabSays))
    expect(said.flat()).toEqual(saysBoth(LISTED))
  })

  it.each([
    {
      first: 'a launch refused for its model name',
      starts: async () =>
        expect(
          await backend.create({
            kind: 'claude',
            cwd: world.repo,
            tabId: 'first',
            model: 'no such; model'
          })
        ).toMatchObject({ ok: false })
    },
    {
      first: 'a launch whose terminal did not open',
      starts: async () => {
        const pty = terminals.pty as { create(args: unknown): unknown }
        const { create } = backend['d'].pty
        vi.spyOn(backend['d'].pty, 'create').mockImplementationOnce((args) => {
          create.call(pty, args)
          throw new Error('no terminal')
        })
        await expect(startTab('first')).rejects.toThrow('no terminal')
      }
    }
  ])(
    'is still said in the first tab the person opens when $first came before it',
    async ({ starts }) => {
      thePersonHas(NEWER)
      koloftHas(LISTED)
      await theListNames(LISTED)
      await starts()
      expect(await aTabThatStartsRuns('the person’s')).toBe(copyOf(LISTED))
      expect(await whatTheTabSays('the person’s')).toEqual(saysBoth(LISTED))
    }
  )

  it('is said once per listed version on a tab that runs the copy: not in the next tab, nor after Koloft starts again, and once more for the next version', async () => {
    thePersonHas(NEWER)
    koloftHas(LISTED)
    koloftHas(NEXT)
    await theListNames(LISTED)
    expect(await aTabThatStartsRuns('first')).toBe(copyOf(LISTED))
    expect(await whatTheTabSays('first')).toEqual(saysBoth(LISTED))
    await startTab('second')
    expect(await whatTheTabSays('second')).toEqual([])

    await whatRunsBehindTheTabsEnded()
    koloftStarts()
    expect(await aTabThatStartsRuns('after a restart')).toBe(copyOf(LISTED))
    expect(await whatTheTabSays('after a restart')).toEqual([])

    await theListNames(LISTED, NEXT)
    expect(await aTabThatStartsRuns('next version')).toBe(copyOf(NEXT))
    expect(await whatTheTabSays('next version')).toEqual(saysBoth(NEXT))
  })
})

// PLATFORM§2
describe.each([
  { shell: 'is stopped before it answers', does: 'kill -9 $$' },
  { shell: 'ends without an answer', does: 'exit 0' },
  { shell: 'ends with an error before it answers', does: 'exit 42' }
])('when the login shell $shell', ({ does }) => {
  beforeEach(() => {
    thePersonHas(OLDER)
    koloftHas(LISTED)
    writeProgram(
      inHome('broken-shell'),
      `#!/bin/sh\necho started >> "${inHome('shell-starts')}"\n${does}\n`
    )
    process.env.SHELL = inHome('broken-shell')
  })

  it('a tab starts as before the list named a version', async () => {
    const before = await backend.availability()
    expect(await aTabThatStartsRuns('before')).toBe(personsClaude())
    await theListNames(LISTED)
    expect((await backend.availability()).available).toBe(before.available)
    expect(await aTabThatStartsRuns('tab')).toBe(personsClaude())
  })

  it('it is not started again for the tabs opened right after the first one', async () => {
    await theListNames(LISTED)
    await startTab('first')
    const startsForTheFirst = linesOf('shell-starts').length
    expect(startsForTheFirst).toBeGreaterThan(0)
    await startTab('second')
    await startTab('third')
    expect(linesOf('shell-starts')).toHaveLength(startsForTheFirst)
  })
})

describe('what Koloft starts itself beside a tab', () => {
  async function theSignInRuns(andThen = ''): Promise<string | undefined> {
    expect(await claude.main.accounts.signIn('oauth', 'new', false)).toMatchObject({ ok: true })
    claude.main.accounts.cancelSignIn('oauth', 'new')
    const { typedLine } = terminals.started.at(-1)!
    const env = { HOME: world.home, PATH: pathInATab(), KOLOFT_UTIL: '1' }
    return whatRan(() => runInAShell(`${typedLine}${andThen}`, env).catch(() => {}))
  }

  const aQuestionOfKoloftsRuns = (): Promise<string | undefined> =>
    whatRan(async () => {
      const target = (await claude.main.oneShotTarget(undefined, {}))!
      await promisify(execFile)(target.binary, ['-p', 'hello'], {
        env: { ...target.env, PATH: pathInATab() }
      })
    })

  it.each([
    { what: 'the sign-in terminal', runs: () => theSignInRuns() },
    { what: 'a question of its own', runs: aQuestionOfKoloftsRuns }
  ])(
    '$what runs the person’s own while the list names no version, and the copy, told not to update itself, once it does',
    async ({ runs }) => {
      thePersonHas(OLDER)
      koloftHas(LISTED)
      expect(await runs()).toBe(personsClaude())
      await theListNames(LISTED)
      expect(await runs()).toBe(copyOf(LISTED))
      expect(linesOf('env-of-the-last')).toContain('DISABLE_AUTOUPDATER=1')
      expect(installs()).toEqual([])
    }
  )

  it('`claude` typed in the sign-in terminal after it is the person’s own', async () => {
    thePersonHas(OLDER)
    koloftHas(LISTED)
    await theListNames(LISTED)
    await theSignInRuns(`; claude --version > "${inHome('typed-after')}"`)
    expect(linesOf('typed-after')).toEqual([`${OLDER} (Claude Code)`])
  })

  it.each([
    { version: 'fails', does: 'exit 1' },
    { version: 'prints no version', does: 'echo hello; exit 0' }
  ])(
    'when the person’s own `claude --version` $version and there is no copy, Claude Code is available, and a tab and the sign-in run theirs, with nothing installed over it',
    async ({ does }) => {
      thePersonHas(OLDER)
      fs.writeFileSync(inHome('version-first'), does)
      await theListNames(LISTED)
      expect(await backend.availability()).toMatchObject({ available: true })
      expect(await aTabThatStartsRuns('tab')).toBe(personsClaude())
      expect(await theSignInRuns()).toBe(personsClaude())
      expect(installs()).not.toContain(installOf(WHERE_THE_PERSON_HAS_IT))
    }
  )

  it.each([
    { meanwhile: 'no tab was opened', aTabWaits: false },
    { meanwhile: 'a tab waits for the copy', aTabWaits: true }
  ])(
    'with a person’s own below the minimum and a slow download, a question, the sign-in and the look whether Claude Code is there do not wait for it while $meanwhile',
    async ({ aTabWaits }) => {
      thePersonHas(TOO_OLD)
      theDownload.holds()
      await theListNames(LISTED)
      const tab = aTabWaits ? startTab('tab') : undefined
      if (tab)
        await vi.waitFor(
          () => expect(linesOf('installer-works')).toEqual(['working']),
          A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
        )
      expect(await backend.availability()).toMatchObject({ available: true })
      expect(await aQuestionOfKoloftsRuns()).toBe(personsClaude())
      expect(await theSignInRuns()).toBe(personsClaude())
      expect(installs()).toEqual(tab ? [installOf(folderOf(LISTED))] : [])
      if (!tab) return
      const ranInTheTab = whatRan(() => tab)
      theDownload.goesOn()
      expect(await ranInTheTab).toBe(copyOf(LISTED))
    }
  )

  it('a tab that finds the program is now a version the list took back waits for the copy, while a question and the look whether Claude Code is there do not', async () => {
    thePersonHas(OLDER)
    theDownload.holds()
    await theListSays({ claude: good(LISTED), bad: { claude: [NEWER] } })
    await backend.availability()
    await setTimeout(KOLOFT_HAS_NOTED_THE_FILES_IT_LOOKED_AT_MS)
    thePersonHas(NEWER)
    const tab = startTab('tab')
    await vi.waitFor(
      () => expect(linesOf('installer-works')).toEqual(['working']),
      A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
    )
    expect(await backend.availability()).toMatchObject({ available: true })
    expect(await aQuestionOfKoloftsRuns()).toBe(personsClaude())
    expect(terminals.started).toEqual([])
    const ranInTheTab = whatRan(() => tab)
    theDownload.goesOn()
    expect(await ranInTheTab).toBe(copyOf(LISTED))
  })

  it('a sign-in with a person’s own below the minimum, and a copy that cannot be had, leaves theirs alone: nothing is installed over it', async () => {
    thePersonHas(TOO_OLD)
    theDownload.does('exit 1')
    await theListNames(LISTED)
    await theSignInRuns()
    expect(installs()).not.toContain(installOf(WHERE_THE_PERSON_HAS_IT))
    expect(timesTheirsWasTold('update')).toBe(0)
  })
})

// CC§44
describe('the download from the maker', () => {
  const ENOUGH_TO_BE_CUT_IN_THE_MIDDLE_OF_THE_PROGRAM = 4 * 1024 * 1024

  function theMakerSends(cutTo = 1): void {
    const app = inHome('from-the-maker')
    const program = Buffer.concat([
      Buffer.from(claudeThatSays(LISTED)),
      randomBytes(ENOUGH_TO_BE_CUT_IN_THE_MIDDLE_OF_THE_PROGRAM)
    ])
    writeIn(path.join(app, 'claude.app/Contents/MacOS/claude'), '')
    fs.writeFileSync(path.join(app, 'claude.app/Contents/MacOS/claude'), program)
    fs.chmodSync(path.join(app, 'claude.app/Contents/MacOS/claude'), 0o755)
    const tar = execFileSync('/usr/bin/tar', ['-cf', '-', '-C', app, 'claude.app'], {
      maxBuffer: 2 * ENOUGH_TO_BE_CUT_IN_THE_MIDDLE_OF_THE_PROGRAM
    })
    const archive = zlib.zstdCompressSync(tar)
    fs.writeFileSync(inHome('archive'), archive.subarray(0, archive.length * cutTo))
    writeProgram(
      inHome('persons-bin/curl'),
      `#!/bin/sh
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift ;; https://*) echo "$1" >> "${inHome('fetched')}" ;; esac
  shift
done
cp "${inHome('archive')}" "$out"
`
    )
  }

  beforeEach(async () => {
    delete process.env.KOLOFT_TEST_BACKGROUND
    delete process.env.KOLOFT_TEST_TOOL_INSTALLER
    thePersonHas(OLDER)
    await theListNames(LISTED)
  })

  const theNextTabAfterTheDownloadRuns = async (): Promise<string | undefined> => {
    expect(await aTabThatStartsRuns('first')).toBe(personsClaude())
    await whatRunsBehindTheTabsEnded()
    expect(linesOf('fetched')).toEqual([
      `https://downloads.claude.ai/claude-code-releases/${LISTED}/darwin-${process.arch}/claude.app.tar.zst`
    ])
    return aTabThatStartsRuns('second')
  }

  it('whole and signed by the maker, runs in the next tab', async () => {
    theMakerSends()
    signedByTheMaker.add(copyOf(LISTED))
    expect(await theNextTabAfterTheDownloadRuns()).toBe(copyOf(LISTED))
  })

  it.each([
    { fault: 'cut half-way', send: () => theMakerSends(0.5), signed: true },
    { fault: 'whole, but not signed by the maker', send: () => theMakerSends(), signed: false }
  ])('$fault, never runs: tabs go on with the person’s own', async ({ send, signed }) => {
    send()
    if (signed) signedByTheMaker.add(copyOf(LISTED))
    expect(await theNextTabAfterTheDownloadRuns()).toBe(personsClaude())
    expect(linesOf('asked').filter((line) => line.startsWith(LISTED))).toEqual([])
  })
})
