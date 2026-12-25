/// <reference types="electron-vite/node" />
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import { execFile, execFileSync } from 'child_process'
import { randomBytes } from 'crypto'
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
import { TestedVersions } from '../../src/main/testedVersions'
import { SessionRuntime } from '../../src/core/agent/sessionRuntime'
import { LIST_PUBLIC_KEY, listMade, type ListSays } from '../e2e/helpers/agentVersionList'
import { everyAgentsShimScripts, setupShimAsKoloftDoes } from './helpers/agentShims'
import {
  filesUnder,
  machineIn,
  makeWorld,
  ON_THE_MACHINE,
  recordingPty,
  recordingSsh,
  sameOnEveryRun,
  type TabStarted,
  type World
} from './helpers/agentTabs'
import { setupHookScripts } from './helpers/hookScripts'

const TOO_OLD = '2.1.99'
const OLDER = '9.5.1'
const LISTED = '9.5.3'
const NEXT = '9.5.4'
const NEWER = '9.5.9'
const THIS_KOLOFT = '0.90.0'
const A_NEWER_KOLOFT = '0.91.0'
const MINUTE_MS = 60_000
const FIRST_LIST_MADE_AT = Date.parse('2026-01-01T00:00:00Z')
const ACCOUNT = 'work'
const ONLY_A_NEWER_CLAUDE_KNOWS_IT = 'a-value-only-a-newer-claude-knows'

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
let listsMade: number
let claude: StartedAgent
let backend: ClaudeBackend
let terminals: ReturnType<typeof recordingPty>
let settingsDir: string
let shimDir: string
let behindTheTabs: Promise<void>[]
let sentToTheMachine: string[]
let envBefore: Record<string, string | undefined>

const inHome = (name: string): string => path.join(world.home, name)
const personsClaude = (): string => inHome('persons-bin/claude')
const folderOf = (version: string): string => path.join(world.userData, 'claude-cli', version)
const copyOf = (version: string): string =>
  path.join(folderOf(version), 'claude.app/Contents/MacOS/claude')

const claudeThatSays = (version: string): string => `#!/bin/sh
version=${version}
home="${world.home}"
{ echo "$version $1" >> "$home/asked"; } 2>/dev/null
holds() {
  [ -f "$2" ] || return 1
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in *"$1"*) return 0 ;; esac
  done < "$2"
  return 1
}
aSettingsFileHolds() {
  holds "$1" "$HOME/.claude/settings.json" || holds "$1" .claude/settings.json || holds "$1" .claude/settings.local.json
}
case "$1" in
  --version) echo "$version (Claude Code)"; exit 0 ;;
  doctor)
    [ ! -f "$home/doctor-first" ] || . "$home/doctor-first"
    if [ -n "$DISABLE_AUTOUPDATER" ] || aSettingsFileHolds DISABLE_AUTOUPDATER; then
      echo "Auto-updates: disabled (set by env: DISABLE_AUTOUPDATER)"
    elif holds '"autoUpdates": false' "$HOME/.claude.json"; then echo "Auto-updates: disabled (config)"
    else echo "Auto-updates: enabled"; fi
    ! aSettingsFileHolds ${ONLY_A_NEWER_CLAUDE_KNOWS_IT} || printf 'Invalid settings\\n- settings.json › mode: not valid\\n'
    exit 0 ;;
  update)
    [ ! -f "$home/update-brings" ] || cp "$home/update-brings" "$0"
    exit 0 ;;
esac
echo "$0" >> "$home/ran"
env > "$home/env-of-the-last"
CLAUDECODE=1 claude --version > "$home/claude-typed-inside" 2>&1
exit 0
`

function writeProgram(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, { mode: 0o755 })
}

const thePersonHas = (version: string): void =>
  writeProgram(personsClaude(), claudeThatSays(version))
const koloftHas = (version: string): void => writeProgram(copyOf(version), claudeThatSays(version))

const linesOf = (name: string): string[] =>
  fs.existsSync(inHome(name)) ? fs.readFileSync(inHome(name), 'utf8').trim().split('\n') : []

const installs = (): string[] => linesOf('installs')
const timesTheirsWasTold = (what: string): number =>
  linesOf('asked').filter((line) => line.endsWith(` ${what}`)).length

const theDownloadFails = (): void => fs.writeFileSync(inHome('installer-first'), 'exit 1')

function writeInstaller(): void {
  writeProgram(
    inHome('installer'),
    `#!/bin/sh
if [ -n "$KOLOFT_COPY_FOLDER" ]; then
  version=$(basename "$KOLOFT_COPY_FOLDER")
  echo "$1 $version" >> "${inHome('installs')}"
  program="$KOLOFT_COPY_FOLDER/claude.app/Contents/MacOS/claude"
else
  version=99.0.0
  echo "$1 for the person" >> "${inHome('installs')}"
  program="$HOME/.local/bin/claude"
fi
[ ! -f "${inHome('installer-first')}" ] || . "${inHome('installer-first')}"
mkdir -p "$(dirname "$program")"
sed "s/@VERSION@/$version/" "${inHome('claude-of-any-version')}" > "$program"
chmod 755 "$program"
`
  )
}

function theListSays(says: ListSays): Promise<void> {
  const madeAt = FIRST_LIST_MADE_AT + ++listsMade * MINUTE_MS
  fs.writeFileSync(inHome('agent-versions.txt'), listMade(madeAt, says))
  return list.read()
}

const good = (...versions: string[]): { version: string; koloft: string }[] =>
  versions.map((version) => ({ version, koloft: THIS_KOLOFT }))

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
          run: async (cmd, opts) => {
            const ssh = recordingSsh()
            const answer = await ssh.run(cmd, opts)
            sentToTheMachine.push(...ssh.ran)
            return answer
          }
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
  list = new TestedVersions({
    address: null,
    publicKey: LIST_PUBLIC_KEY,
    savedIn: inHome('agent-versions.txt'),
    koloftVersion: THIS_KOLOFT
  })
  claude = startClaude({
    userData: world.userData,
    testedVersions: list,
    isTurnedOn: () => true,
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

const runInAShell = (line: string, env: NodeJS.ProcessEnv, cwd = world.repo): Promise<unknown> =>
  promisify(execFile)('/bin/zsh', ['-f', '-c', line], { cwd, env })

async function startTab(tabId: string): Promise<void> {
  expect(await backend.create({ kind: 'claude', cwd: world.repo, tabId })).toMatchObject({
    ok: true
  })
  const tab = terminals.started.at(-1)!
  expect(tab.id).toBe(tabId)
  await runInAShell(tab.typedLine!, whatATabHasBesideItsLine(tab), tab.cwd)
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

const settingsOfTab = (tabId: string) =>
  JSON.parse(fs.readFileSync(path.join(settingsDir, `${tabId}.json`), 'utf8')) as {
    env: Record<string, string>
    disableDeepLinkRegistration?: string
    hooks: { SessionStart: { matcher?: string; hooks: { command: string }[] }[] }
  }

function whatTheTabSays(tabId: string): string[] {
  const { SessionStart } = settingsOfTab(tabId).hooks
  return SessionStart.filter(({ matcher }) => new RegExp(`^(${matcher || '.*'})$`).test('startup'))
    .flatMap(({ hooks }) => hooks)
    .map(({ command }) =>
      execFileSync('/bin/sh', ['-c', command], {
        encoding: 'utf8',
        env: { HOME: world.home, PATH: '/usr/bin:/bin' },
        input: JSON.stringify({ session_id: 'made-up', source: 'startup', cwd: world.repo })
      })
    )
    .filter((printed) => printed.trim().startsWith('{'))
    .flatMap((printed) => (JSON.parse(printed) as { systemMessage?: string }).systemMessage ?? [])
}

const theCopyArrives = (version = LISTED): Promise<unknown> =>
  vi.waitFor(
    async () =>
      expect(await backend.availability()).toMatchObject({ version, isKoloftsCopy: true }),
    { timeout: 15_000 }
  )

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
  listsMade = 0
  behindTheTabs = []
  sentToTheMachine = []
  writeInstaller()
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
    expect(whatTheTabSays('tab')).toEqual([])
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
      expect(installs()).toEqual([`claude ${LISTED}`])

      expect(await aTabThatStartsRuns('second')).toBe(copyOf(LISTED))
      expect(linesOf('claude-typed-inside')).toEqual([`${theirs} (Claude Code)`])
      expect(installs()).toHaveLength(1)
      expect(timesTheirsWasTold('update')).toBe(0)
      expect(fs.readFileSync(personsClaude(), 'utf8')).toBe(claudeThatSays(theirs))
    }
  )

  it('a tab that runs the copy tells it not to update itself and not to take over the claude-cli:// links; a tab that runs the person’s own is told neither', async () => {
    thePersonHas(OLDER)
    await theListNames(LISTED)
    await startTab('theirs')
    await theCopyArrives()
    await startTab('the copy')
    expect(settingsOfTab('theirs')).not.toHaveProperty('disableDeepLinkRegistration')
    expect(settingsOfTab('theirs').env).not.toHaveProperty('DISABLE_AUTOUPDATER')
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
    theDownloadFails()
    await theListNames(LISTED)
    await expect(startTab('tab')).rejects.toThrow(
      `Koloft needs Claude Code ${MIN_CLAUDE_VERSION} or newer, and this Mac has ${TOO_OLD}`
    )
    expect(terminals.started).toEqual([])
    expect(timesTheirsWasTold('update')).toBe(0)
  })

  it('a Claude Code tab over SSH is sent, and typed, what it was before the list named one', async () => {
    thePersonHas(OLDER)
    koloftHas(LISTED)
    const aRemoteTab = async (): Promise<string> => {
      sentToTheMachine = []
      expect(
        await backend.create({ kind: 'claude', cwd: ON_THE_MACHINE, tabId: 'remote' })
      ).toMatchObject({ ok: true })
      const typed = JSON.stringify(terminals.started.at(-1))
      const files = filesUnder(path.join(world.userData, 'remote'))
      return sameOnEveryRun([typed, files, ...sentToTheMachine].join('\n'), world)
    }
    const before = await aRemoteTab()
    expect(before).toContain('claude')
    await theListNames(LISTED)
    expect(await aRemoteTab()).toBe(before)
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

  it('still get their updates, though the copy itself does not', async () => {
    await startTab('tab')
    expect(pluginsAreUpdatedIn('tab')).toBe(true)
  })

  const SWITCH = JSON.stringify({ env: { DISABLE_AUTOUPDATER: '1' } })
  it.each([
    {
      where: 'in their shell profile',
      turnOff: () => fs.appendFileSync(inHome('.zshrc'), 'export DISABLE_AUTOUPDATER=1\n')
    },
    ...Object.entries(SETTINGS_FILES).map(([name, file]) => ({
      where: `in ${name}`,
      turnOff: () => writeIn(file(), SWITCH)
    })),
    {
      where: 'in Claude Code’s own config',
      turnOff: () => writeIn(inHome('.claude.json'), '{"autoUpdates": false}')
    }
  ])('get none when the person turned updates off $where', async ({ turnOff }) => {
    turnOff()
    expect(await aTabThatStartsRuns('tab')).toBe(copyOf(LISTED))
    expect(pluginsAreUpdatedIn('tab')).toBe(false)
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
        expect(whatTheTabSays(tabId)).toEqual([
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
      expect(whatTheTabSays('tab')).toEqual([])
    }
  )

  it('is said once per listed version on a tab that runs the copy: not in the next tab, nor after Koloft starts again, and once more for the next version', async () => {
    thePersonHas(NEWER)
    koloftHas(LISTED)
    koloftHas(NEXT)
    await theListNames(LISTED)
    const saysBoth = (listed: string) => [
      expect.stringMatching(new RegExp(`${listed}.*${NEWER}.*new`))
    ]
    expect(await aTabThatStartsRuns('first')).toBe(copyOf(LISTED))
    expect(whatTheTabSays('first')).toEqual(saysBoth(LISTED))
    await startTab('second')
    expect(whatTheTabSays('second')).toEqual([])

    await whatRunsBehindTheTabsEnded()
    koloftStarts()
    expect(await aTabThatStartsRuns('after a restart')).toBe(copyOf(LISTED))
    expect(whatTheTabSays('after a restart')).toEqual([])

    await theListNames(LISTED, NEXT)
    expect(await aTabThatStartsRuns('next version')).toBe(copyOf(NEXT))
    expect(whatTheTabSays('next version')).toEqual(saysBoth(NEXT))
  })
})

// PLATFORM§2
it.each([
  { shell: 'is stopped before it answers', does: 'kill -9 $$' },
  { shell: 'ends without an answer', does: 'exit 0' },
  { shell: 'ends with an error before it answers', does: 'exit 42' }
])(
  'when the login shell $shell, a tab starts as before the list named a version',
  async ({ does }) => {
    thePersonHas(OLDER)
    koloftHas(LISTED)
    writeProgram(inHome('broken-shell'), `#!/bin/sh\n${does}\n`)
    process.env.SHELL = inHome('broken-shell')
    const before = await backend.availability()
    expect(await aTabThatStartsRuns('before')).toBe(personsClaude())
    await theListNames(LISTED)
    expect((await backend.availability()).available).toBe(before.available)
    expect(await aTabThatStartsRuns('tab')).toBe(personsClaude())
  }
)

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

  it('a sign-in with a person’s own below the minimum, and a copy that cannot be had, leaves theirs alone: nothing is installed over it', async () => {
    thePersonHas(TOO_OLD)
    theDownloadFails()
    await theListNames(LISTED)
    await theSignInRuns()
    expect(installs()).not.toContain('claude for the person')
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
