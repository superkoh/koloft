import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { execFile, execFileSync } from 'child_process'
import { promisify } from 'util'
import { app } from 'electron'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-own-agy-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

afterAll(() => fs.rmSync(app.getPath('userData'), { recursive: true, force: true }))

const teamThatSigned = vi.hoisted(() => new Map<string, string>())

vi.mock('child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('child_process')>()
  const { promisify } = await import('node:util')
  type Ended = (error: Error | null, stdout: string, stderr: string) => void
  const execFile = (file: string, args: string[], ...rest: [Ended]): unknown => {
    const team = file === '/usr/bin/codesign' ? teamThatSigned.get(args.at(-1)!) : undefined
    const isAsAsked = !!team && args.some((arg) => arg.includes(`"${team}"`))
    return real.execFile(isAsAsked ? '/usr/bin/true' : file, args, ...rest)
  }
  return {
    ...real,
    execFile: Object.assign(execFile, { [promisify.custom]: promisify(real.execFile) })
  }
})

import { MIN_AGY_VERSION } from '../../src/agents/agy/main/agyMinimum'
import { agyHomeOf, agyOnboardingFile, agyTokenFile } from '../../src/agents/agy/main/agyAccounts'
import { start as startAgy } from '../../src/agents/agy/main/start'
import { AGY_NOT_INSTALLED } from '../../src/agents/agy/shared/agyInstaller'
import { AgentProgram } from '../../src/agents/kit/main/agentProgram'
import { A_QUIT_ENDS_EVERYTHING, type SessionBackend } from '../../src/core/agent/sessionBackends'
import { SessionRuntime } from '../../src/core/agent/sessionRuntime'
import {
  keychainRead,
  keychainWrite,
  removeAccountMeta,
  upsertAccountMeta
} from '../../src/main/accounts'
import { keepSkillsIn } from '../../src/main/agentPlugin'
import type { KoloftForAgents, KoloftSessions, StartedAgent } from '../../src/main/agentServices'
import { signInThroughATabThatCanAskFirst } from '../../src/main/host/sshHost'
import { forgetAgentsInLoginShell } from '../../src/main/loginShell'
import { terminalSignInsOf } from '../../src/main/terminalSignIn'
import type { TestedVersions } from '../../src/main/testedVersions'
import type { AccountView, CreateTabOptions } from '../../src/shared/types'
import type { ListSays } from '../e2e/helpers/agentVersionList'
import { startToolShimAsKoloftDoes } from './helpers/agentShims'
import {
  filesUnder,
  machineIn,
  makeWorld,
  ON_THE_MACHINE,
  recordingPty,
  recordingSsh,
  sameOnEveryRun,
  type World
} from './helpers/agentTabs'
import {
  good,
  koloftsCopyArrives,
  ownCopyTestsOf,
  THIS_KOLOFT,
  writeProgram
} from './helpers/ownCopy'
import { STORED_SESSIONS_UNWIRED } from './helpers/storedSessionsUnwired'

const TOO_OLD = '0.0.1'
const OLDER = MIN_AGY_VERSION
const LISTED = '9.5.3'
const NEXT = '9.5.4'
const NEWER = '9.5.9'
const A_NEWER_KOLOFT = '0.91.0'
const ACCOUNT = 'work'
const GOOGLE = 'EQHXZ8M8AV'
const SOMEBODY_ELSE = 'ABCDE12345'
const ONLY_A_NEWER_AGY_KNOWS_IT = 'a-value-only-a-newer-agy-knows'

let world: World
let list: TestedVersions
let agy: StartedAgent
let backend: SessionBackend
let terminals: ReturnType<typeof recordingPty>
let behindTheTabs: Promise<void>[]
let said: string[]
let signInLines: string[]
let envOfTheSignInTab: Record<string, string> | undefined
let rowsPutBackByASignIn: string[]
let usageViews: KoloftForAgents['homeAccounts']['usageViews']
let sentToTheMachine: string[]
let assist: { role: string } | undefined

const { inHome, linesOf, installs, installOf, theDownload, writeInstaller, listFor, aNewListSays } =
  ownCopyTestsOf({
    agent: 'agy',
    home: () => world.home,
    folderToFillIsIn: 'KOLOFT_COPY_FOLDER'
  })
const personsAgy = (): string => inHome('persons-bin/agy')
const personsGemini = (): string => inHome('.gemini')
const folderOf = (version: string): string => path.join(world.userData, 'agy-cli', version)
const copyOf = (version: string): string => path.join(folderOf(version), 'agy')

// AGY§3 AGY§43
const agyThatSays = (version: string): string => `#!/bin/sh
home="${world.home}"
case "$1" in
  --version) echo "${version}"; exit 0 ;;
  update)
    echo "$0" >> "$home/updated"
    [ ! -f "$home/update-brings" ] || cp "$home/update-brings" "$0"
    exit 0 ;;
esac
for arg in "$@"; do
  case "$arg" in
    --gemini_dir=*) gemini="\${arg#--gemini_dir=}" ;;
    --log-file=*) log="\${arg#--log-file=}" ;;
  esac
done
if [ -n "$log" ]; then
  echo "$gemini" >> "$home/settings-read-in"
  (cd "$gemini" && find . -type f) >> "$home/files-beside-the-settings"
  [ ! -f "$home/reading-fails" ] || exit 1
  ! grep -qs ${ONLY_A_NEWER_AGY_KNOWS_IT} "$gemini/antigravity-cli/settings.json" ||
    echo "failed to load cli settings, using defaults: invalid settings" >> "$log"
  theme=$(sed -n 's/.*"colorScheme":"\\([^"]*\\)".*/\\1/p' "$gemini/antigravity-cli/settings.json")
  [ -z "$theme" ] || [ -f "$gemini/antigravity-cli/themes/$theme.json" ] ||
    echo "failed to load cli settings, using defaults: invalid settings" >> "$log"
  echo "CLI settings initialized" >> "$log"
  [ ! -f "$home/saved-meanwhile" ] ||
    mv "$home/saved-meanwhile" "$home/.gemini/antigravity-cli/settings.json"
  exit 0
fi
echo "$0" >> "$home/ran"
echo "$*" > "$home/words-of-the-last"
env > "$home/env-of-the-last"
echo "\${AGY_CLI_DISABLE_AUTO_UPDATE:-may update itself}" >> "$home/switch-of-the-last"
agy --version > "$home/agy-typed-inside" 2>&1
exit 0
`

const thePersonHas = (version: string): void => writeProgram(personsAgy(), agyThatSays(version))
const koloftHas = (version: string): void => writeProgram(copyOf(version), agyThatSays(version))

const theListSays = (says: ListSays): Promise<void> => aNewListSays(list, says)
const theListNames = (...versions: string[]): Promise<void> =>
  theListSays({ agy: good(...versions) })

const whatRunsBehindTheTabsEnded = (): Promise<unknown> => Promise.all(behindTheTabs)

function noteWhatRunsBehindTheTabs(): void {
  type Behind = Record<
    'updateBehind' | 'followTheTestedVersions',
    (...args: unknown[]) => Promise<void>
  >
  const program = AgentProgram.prototype as unknown as Behind
  for (const name of ['updateBehind', 'followTheTestedVersions'] as const) {
    const run = program[name]
    vi.spyOn(program, name).mockImplementation(function (this: AgentProgram, ...args) {
      const ended = run.apply(this, args)
      behindTheTabs.push(ended)
      return ended
    })
  }
}

const account = (): AccountView => ({
  name: ACCOUNT,
  kind: 'agy-home',
  enabled: true,
  fable: 'unknown',
  status: 'ok',
  addedAt: 1
})

function homeAccounts(): KoloftForAgents['homeAccounts'] {
  const viewKey = (name: string): string => name
  const { signInToHome } = terminalSignInsOf({
    usageViews,
    viewKey,
    forgetAccount: () => {},
    noteHomeAccount: (name) => void rowsPutBackByASignIn.push(name),
    homeShellTab: (launchCommand, envSetForThisTab) => {
      signInLines.push(launchCommand)
      envOfTheSignInTab = envSetForThisTab
      return { tabId: 'sign-in', cwd: world.home }
    },
    installCommand: () => 'exit 1',
    installStarted: () => {},
    installTabOf: () => null,
    signInChanged: () => {},
    heldSignInFailure: () => null,
    forgetHeldSignInFailure: () => {}
  })
  return {
    app: { getPath: () => world.userData },
    accountViews: () => [account()],
    allLimitedNotice: () => undefined,
    findAccount: account,
    foldHomeSignIn: () => {},
    listAccounts: () => [account()],
    noteHomeAccount: () => {},
    pushHomeAccount: () => {},
    savedHomeUsageOf: () => undefined,
    usageViews,
    viewKey,
    sessionAccounts: () => undefined,
    signInInATab: signInToHome
  }
}

const sessionsOfKoloft = (): KoloftSessions =>
  ({
    stored: {
      ...STORED_SESSIONS_UNWIRED,
      pty: terminals.pty,
      runtime: new SessionRuntime(),
      projectInfo: (p: string) => ({
        root: p.startsWith('ssh://') ? ON_THE_MACHINE : world.repo,
        treeRoot: p
      }),
      remoteDirExists: async () => true,
      worktreesOfEveryAgent: { recorded: () => false, preparing: new Map() },
      changed: () => {},
      pinnedWorkspaces: () => [],
      rereadRows: () => {},
      events: () => {},
      error: (message: string) => said.push(message),
      noAccountMessage: () => 'no account',
      koloftPrompt: () => '',
      hookRegDir: world.regDir
    },
    machines: {
      machine: (name: string) =>
        machineIn(world, name, {
          run: async (cmd, opts) => {
            const ssh = recordingSsh()
            const answer = await ssh.run(cmd, opts)
            sentToTheMachine.push(...ssh.ran)
            return answer
          }
        }),
      saidWhenTheMachineWantsAPasswordFirst: signInThroughATabThatCanAskFirst,
      hosts: () => [],
      keyed: (host: string, p: string) => `ssh://${host}${p}`,
      mirrorDir: () => inHome('mirror-hooks'),
      alive: () => new Set(),
      connected: () => true,
      nextPull: async () => {},
      pokeNow: () => {},
      newInTheMirrorSince: () => 0,
      sizeInTheMirrorBeforeThisRun: () => 0,
      mirrorPulledThisRun: () => true,
      setupLine: () => undefined
    },
    startToolShim: startToolShimAsKoloftDoes,
    resumeProbes: { recorded: () => false },
    machineProbes: () => ({ recorded: () => false }),
    keepSkillsIn,
    docsWritingOn: () => false,
    builtInStatusLine: () => undefined,
    skipPermissions: () => false,
    assistOf: () => assist,
    browserEndpoint: async () => '',
    playwrightBin: inHome('tools'),
    agentTools: { enabled: () => false, answer: () => {} },
    gitAccounts: { configEnv: (env: NodeJS.ProcessEnv) => env, ghWrapper: inHome('tools/gh') },
    leftBehind: () => false
  }) as unknown as KoloftSessions

function koloftStarts(): void {
  list = listFor(THIS_KOLOFT)
  agy = startAgy({
    userData: world.userData,
    testedVersions: list,
    isTurnedOn: () => true,
    homeAccounts: homeAccounts(),
    keychainRead,
    keychainWrite,
    isGitCheckout: async () => false,
    keptPickOf: () => undefined,
    listedModels: async () => undefined,
    oneShotsEnded: () => false
  } as unknown as KoloftForAgents)
  backend = agy.sessions(sessionsOfKoloft()).backend
}

async function koloftStartsAgain(): Promise<void> {
  await whatRunsBehindTheTabsEnded()
  await backend.endBeforeQuit(A_QUIT_ENDS_EVERYTHING)
  koloftStarts()
}

async function startTab(tabId: string, how: Partial<CreateTabOptions> = {}): Promise<void> {
  expect(await backend.create({ kind: 'agy', cwd: world.repo, tabId, ...how })).toMatchObject({
    ok: true
  })
  const tab = terminals.started.at(-1)!
  expect(tab.id).toBe(tabId)
  await promisify(execFile)(tab.executable!, tab.argv, {
    cwd: tab.cwd,
    env: { ...tab.processEnv, ...tab.extraEnv, ...tab.envSetForThisTab }
  })
}

async function whatRan(during: () => Promise<unknown>): Promise<string | undefined> {
  for (const file of ['ran', 'switch-of-the-last']) fs.rmSync(inHome(file), { force: true })
  await during()
  const ran = linesOf('ran')
  expect(ran.length).toBeLessThanOrEqual(1)
  return ran[0]
}

const aTabThatStartsRuns = (tabId: string): Promise<string | undefined> =>
  whatRan(() => startTab(tabId))

const theCopyArrives = (): Promise<unknown> => koloftsCopyArrives(backend, LISTED)

function writeIn(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

const settingsWith = (toolPermission: string): string => `{"x":"${toolPermission}"}`
const theirSettingsHold = (toolPermission: string): void =>
  writeIn(path.join(personsGemini(), 'antigravity-cli/settings.json'), settingsWith(toolPermission))

const settingsOfAccount = (name: string): string =>
  path.join(agyHomeOf(world.userData, name), 'antigravity-cli/settings.json')

const theAccountIsSignedIn = (): void => {
  const home = agyHomeOf(world.userData, ACCOUNT)
  writeIn(agyTokenFile(home), '{"token":"made-up"}')
  writeIn(agyOnboardingFile(home), '{"onboardingComplete":true}')
}

beforeEach(() => {
  world = makeWorld()
  teamThatSigned.clear()
  behindTheTabs = []
  said = []
  assist = undefined
  signInLines = []
  envOfTheSignInTab = undefined
  rowsPutBackByASignIn = []
  usageViews = new Map()
  sentToTheMachine = []
  for (const tool of ['playwright-cli', 'gh']) writeIn(inHome(`tools/${tool}`), '')
  writeInstaller(
    `sed "s/@VERSION@/$version/g" "${inHome('agy-of-any-version')}" > "$into/agy"\nchmod 755 "$into/agy"`
  )
  fs.writeFileSync(inHome('agy-of-any-version'), agyThatSays('@VERSION@'))
  fs.writeFileSync(inHome('.zshrc'), `export PATH="${path.dirname(personsAgy())}:/usr/bin:/bin"\n`)
  fs.writeFileSync(inHome('keychain.json'), '{}')
  vi.stubEnv('SHELL', '/bin/zsh')
  vi.stubEnv('ZDOTDIR', world.home)
  vi.stubEnv('KOLOFT_TEST_TOOL_INSTALLER', inHome('installer'))
  vi.stubEnv('KOLOFT_TEST_BACKGROUND', '1')
  vi.stubEnv('KOLOFT_KEYCHAIN_FILE', inHome('keychain.json'))
  vi.stubEnv('KOLOFT_AGY_CMD', undefined)
  vi.stubEnv('AGY_CLI_DISABLE_AUTO_UPDATE', undefined)
  forgetAgentsInLoginShell()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  noteWhatRunsBehindTheTabs()
  terminals = recordingPty('unused')
  koloftStarts()
})

afterEach(async () => {
  theDownload.goesOn()
  await whatRunsBehindTheTabsEnded()
  await backend.endBeforeQuit(A_QUIT_ENDS_EVERYTHING)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  forgetAgentsInLoginShell()
  await world.gone()
})

// ADR-0067
describe.each<{ why: string; says?: ListSays }>([
  { why: 'has never been read' },
  { why: 'names other agents only', says: { claude: good(LISTED), codex: good(LISTED) } },
  {
    why: 'names only a version for a newer Koloft',
    says: { agy: [{ version: LISTED, koloft: A_NEWER_KOLOFT }] }
  },
  {
    why: 'took back the only version it names',
    says: { agy: good(LISTED), bad: { agy: [LISTED] } }
  }
])('while the list $why', ({ says }) => {
  const koloftReadsTheList = async (): Promise<void> => {
    if (says) await theListSays(says)
  }

  it('a tab runs the person’s own agy as before, though a copy is on disk: nothing is downloaded, updated or said', async () => {
    thePersonHas(OLDER)
    koloftHas(LISTED)
    await koloftReadsTheList()
    expect(await aTabThatStartsRuns('tab')).toBe(personsAgy())
    await whatRunsBehindTheTabsEnded()
    expect(installs()).toEqual([])
    expect(linesOf('updated')).toEqual([])
    expect(said).toEqual([])
  })

  it('a person’s own agy below the minimum is lifted by its own `agy update`, and the tab runs it', async () => {
    thePersonHas(TOO_OLD)
    fs.writeFileSync(inHome('update-brings'), agyThatSays(OLDER))
    await koloftReadsTheList()
    expect(await aTabThatStartsRuns('tab')).toBe(personsAgy())
    expect(linesOf('updated')).toEqual([personsAgy()])
    expect(installs()).toEqual([])
  })
})

it('a tab started right after the person installed Antigravity in a folder of their PATH runs it, though the tab before was refused because there was none', async () => {
  await expect(startTab('before')).rejects.toThrow(AGY_NOT_INSTALLED)
  thePersonHas(OLDER)
  expect(await aTabThatStartsRuns('after')).toBe(personsAgy())
})

// ADR-0066
describe('once the list names a version', () => {
  it.each([
    { theirs: OLDER, is: 'older' },
    { theirs: NEWER, is: 'newer' }
  ])(
    'the first tab starts on the person’s $is one with the version downloading behind it, and the next one runs the copy; `agy` typed inside it is still the person’s, and theirs is left as it was',
    async ({ theirs }) => {
      thePersonHas(theirs)
      await theListNames(LISTED)
      expect(await aTabThatStartsRuns('first')).toBe(personsAgy())
      await theCopyArrives()
      expect(installs()).toEqual([installOf(folderOf(LISTED))])

      expect(await aTabThatStartsRuns('second')).toBe(copyOf(LISTED))
      expect(linesOf('agy-typed-inside')).toEqual([theirs])
      expect(installs()).toHaveLength(1)
      expect(linesOf('updated')).toEqual([])
      expect(fs.readFileSync(personsAgy(), 'utf8')).toBe(agyThatSays(theirs))
    }
  )

  it('the person’s own runs and nothing is downloaded when it is exactly that version', async () => {
    thePersonHas(LISTED)
    await theListNames(LISTED)
    expect(await aTabThatStartsRuns('first')).toBe(personsAgy())
    await whatRunsBehindTheTabsEnded()
    expect(await aTabThatStartsRuns('second')).toBe(personsAgy())
    expect(installs()).toEqual([])
  })

  it('each new tab follows the list as it changes while Koloft is open: the copy, the person’s own once it is taken back, the copy of another version, and the person’s own once the list names none', async () => {
    thePersonHas(OLDER)
    koloftHas(LISTED)
    koloftHas(NEXT)
    expect(await aTabThatStartsRuns('before')).toBe(personsAgy())
    await theListNames(LISTED)
    expect(await aTabThatStartsRuns('listed')).toBe(copyOf(LISTED))
    await theListSays({ agy: good(LISTED), bad: { agy: [LISTED] } })
    expect(await aTabThatStartsRuns('taken back')).toBe(personsAgy())
    await theListSays({ agy: good(LISTED, NEXT), bad: { agy: [LISTED] } })
    expect(await aTabThatStartsRuns('another')).toBe(copyOf(NEXT))
    await theListSays({})
    expect(await aTabThatStartsRuns('none')).toBe(personsAgy())
    expect(installs()).toEqual([])
  })

  it('a person’s own below the minimum is not updated: the tab waits for the copy and runs it', async () => {
    thePersonHas(TOO_OLD)
    await theListNames(LISTED)
    expect(await aTabThatStartsRuns('tab')).toBe(copyOf(LISTED))
    expect(linesOf('updated')).toEqual([])
  })

  it('a person’s own below the minimum is not updated when the copy cannot be had either: the tab is refused, with the version Koloft needs and the one this Mac has', async () => {
    thePersonHas(TOO_OLD)
    theDownload.does('exit 1')
    await theListNames(LISTED)
    await expect(startTab('tab')).rejects.toThrow(
      `Koloft needs Antigravity CLI ${MIN_AGY_VERSION} or newer, and this Mac has ${TOO_OLD}`
    )
    expect(terminals.started).toEqual([])
    expect(linesOf('updated')).toEqual([])
  })

  it('an Antigravity tab over SSH is sent, and typed, what it was before the list named one', async () => {
    thePersonHas(OLDER)
    koloftHas(LISTED)
    const aRemoteTab = async (): Promise<string> => {
      sentToTheMachine = []
      expect(
        await backend.create({ kind: 'agy', cwd: ON_THE_MACHINE, tabId: 'remote' })
      ).toMatchObject({ ok: true })
      const typed = JSON.stringify(terminals.started.at(-1))
      const files = filesUnder(path.join(world.userData, 'remote'))
      return sameOnEveryRun([typed, files, ...sentToTheMachine].join('\n'), world)
    }
    const before = await aRemoteTab()
    expect(before).toContain('agy')
    await theListNames(LISTED)
    expect(await aRemoteTab()).toBe(before)
  })
})

const runTheSignInTab = (typedAtThePromptItLeaves = ''): Promise<unknown> =>
  promisify(execFile)('/bin/zsh', ['-c', `${signInLines.at(-1)}\n${typedAtThePromptItLeaves}`], {
    env: { HOME: world.home, PATH: '/usr/bin:/bin', ...envOfTheSignInTab }
  })

// AGY§5 AGY§6
describe('an account that runs on a pasted Gemini key, and its sign-in tab', () => {
  const OLD_KEY = 'AIza-made-up-old-key'
  const NEW_KEY = 'AIza-made-up-new-key'
  beforeEach(() => upsertAccountMeta(account()))
  afterEach(() => removeAccountMeta(ACCOUNT, 'agy-home'))

  const theProfileExportsAKeyOfItsOwn = (): void =>
    writeIn(inHome('.zshenv'), 'export GEMINI_API_KEY=AIza-from-the-profile\n')
  const theInstallerPutsAgyInPlace = (): void =>
    writeProgram(
      inHome('installer'),
      `#!/bin/sh\nmkdir -p "$HOME/.local/bin"\ncp "${inHome('agy-of-any-version')}" "$HOME/.local/bin/$1"\nchmod 755 "$HOME/.local/bin/$1"\n`
    )

  it.each([
    { which: 'the agy on this Mac', given: () => thePersonHas(OLDER), runs: personsAgy },
    {
      which: 'the agy it installs first',
      given: theInstallerPutsAgyInPlace,
      runs: () => inHome('.local/bin/agy')
    }
  ])(
    'hands the key saved last to $which without typing it or giving it as a word of a command, and it wins over a key the person’s own profile exports',
    async ({ given, runs }) => {
      given()
      theProfileExportsAKeyOfItsOwn()
      for (const key of [OLD_KEY, NEW_KEY])
        await agy.main.accounts.addSecret('agy-home', ACCOUNT, key, {})
      expect(await agy.main.accounts.signIn('agy-home', ACCOUNT, true)).toMatchObject({ ok: true })
      expect(await whatRan(runTheSignInTab)).toBe(runs())
      expect(signInLines.join('\n')).not.toMatch(/AIza/)
      expect(linesOf('words-of-the-last')).toEqual([
        `--gemini_dir=${agyHomeOf(world.userData, ACCOUNT)}`
      ])
      expect(linesOf('env-of-the-last').filter((line) => line.includes('AIza'))).toEqual([
        `GEMINI_API_KEY=${NEW_KEY}`
      ])
    }
  )

  it('hands the key neither to the installer it runs first nor, once that install failed, to the prompt it leaves', async () => {
    writeProgram(inHome('installer'), '#!/bin/sh\nenv > "$HOME/env-of-the-installer"\nexit 1\n')
    await agy.main.accounts.addSecret('agy-home', ACCOUNT, NEW_KEY, {})
    expect(await agy.main.accounts.signIn('agy-home', ACCOUNT, true)).toMatchObject({ ok: true })
    expect(Object.values(envOfTheSignInTab!)).toEqual([NEW_KEY])
    await runTheSignInTab('{ env; set } > "$HOME/left-at-the-prompt"')
    for (const seen of ['env-of-the-installer', 'left-at-the-prompt']) {
      expect(linesOf(seen)).toContain(`HOME=${world.home}`)
      expect(linesOf(seen).filter((line) => line.includes(NEW_KEY))).toEqual([])
    }
  })

  it('opens no tab and puts no row back when the account is deleted while the sign-in reads its key', async () => {
    thePersonHas(OLDER)
    await agy.main.accounts.addSecret('agy-home', ACCOUNT, NEW_KEY, {})
    const signingIn = agy.main.accounts.signIn('agy-home', ACCOUNT, true)
    removeAccountMeta(ACCOUNT, 'agy-home')
    expect(await signingIn).toMatchObject({ ok: false })
    expect(signInLines).toEqual([])
    expect(rowsPutBackByASignIn).toEqual([])
  })

  it('is still known to run on a key once that key is gone from the Keychain or cannot be read, so its row keeps the API KEY badge and Replace key', async () => {
    await agy.main.accounts.addSecret('agy-home', ACCOUNT, NEW_KEY, {})
    usageViews.clear()
    fs.writeFileSync(inHome('keychain.json'), '{}')
    await agy.main.accounts.probeAll()
    expect(usageViews.get(ACCOUNT)).toEqual({ apiKey: true })
  })
})

// AGY§3 AGY§43
describe('whether agy may update itself', () => {
  it.each<{ what: string; runs: () => Promise<unknown> }>([
    { what: 'a tab', runs: () => startTab('tab') },
    {
      what: 'a question of Koloft’s own',
      runs: async () => {
        const target = (await agy.main.oneShotTarget(undefined, {}))!
        await promisify(execFile)(target.binary, [...target.args!, '-p', 'hello'], {
          env: target.env
        })
      }
    },
    {
      what: 'the look at the models of an account',
      runs: () => agy.main.catalog.listedModelsOf(ACCOUNT)
    },
    {
      what: 'the look at the usage of an account',
      runs: () => {
        theAccountIsSignedIn()
        return agy.main.accounts.probeAll()
      }
    },
    {
      what: 'the sign-in tab',
      runs: async () => {
        await agy.main.accounts.signIn('agy-home', 'new', false)
        await runTheSignInTab()
      }
    }
  ])(
    '$what runs the person’s own, free to, while the list names no version, and the copy, told not to, once it does',
    async ({ runs }) => {
      thePersonHas(OLDER)
      koloftHas(LISTED)
      expect(await whatRan(runs)).toBe(personsAgy())
      expect(linesOf('switch-of-the-last')).toEqual(['may update itself'])
      await theListNames(LISTED)
      expect(await whatRan(runs)).toBe(copyOf(LISTED))
      expect(linesOf('switch-of-the-last')).toEqual(['true'])
    }
  )
})

describe('a person’s own agy newer than the listed version', () => {
  const saysBoth = (listed: string) => [
    expect.stringMatching(new RegExp(`${listed}.*${NEWER}.*models and features`))
  ]

  it('is said once per listed version when a tab runs the copy: not in the next tab, nor after Koloft starts again, and once more for the next version', async () => {
    thePersonHas(NEWER)
    koloftHas(LISTED)
    koloftHas(NEXT)
    await theListNames(LISTED)
    expect(await aTabThatStartsRuns('first')).toBe(copyOf(LISTED))
    expect(said).toEqual(saysBoth(LISTED))
    await startTab('second')
    await koloftStartsAgain()
    expect(await aTabThatStartsRuns('after a restart')).toBe(copyOf(LISTED))
    expect(said).toEqual(saysBoth(LISTED))

    await theListNames(LISTED, NEXT)
    expect(await aTabThatStartsRuns('next version')).toBe(copyOf(NEXT))
    expect(said).toEqual([...saysBoth(LISTED), ...saysBoth(NEXT)])
  })

  it.each<{ what: string; starts: () => Promise<void> }>([
    { what: 'a scheduled run', starts: () => startTab('run', { scheduled: true }) },
    {
      what: 'a session handed the owner’s words',
      starts: () => startTab('helper', { ownerWords: 'tidy the readme' })
    },
    { what: 'the butler', starts: () => startTab('butler', { conductor: true }) },
    {
      what: 'an Assist session',
      starts: async () => {
        assist = { role: 'You are Assist.' }
        await startTab('assist')
        assist = undefined
      }
    }
  ])(
    'is not said when $what runs the copy first, and is then said once, when a person opens a tab',
    async ({ starts }) => {
      thePersonHas(NEWER)
      koloftHas(LISTED)
      await theListNames(LISTED)
      expect(await whatRan(starts)).toBe(copyOf(LISTED))
      expect(said).toEqual([])
      await startTab('opened by a person')
      expect(said).toEqual(saysBoth(LISTED))
      await startTab('and one more')
      expect(said).toEqual(saysBoth(LISTED))
    }
  )

  it('that is not newer is never spoken of', async () => {
    thePersonHas(OLDER)
    koloftHas(LISTED)
    await theListNames(LISTED)
    expect(await aTabThatStartsRuns('tab')).toBe(copyOf(LISTED))
    expect(said).toEqual([])
  })

  it('runs in the tab while their settings hold a value the copy does not know, and the copy runs once they take it out; the copy reads a lone copy of that file in a folder thrown away after it, and ~/.gemini stays as it was', async () => {
    thePersonHas(NEWER)
    koloftHas(LISTED)
    theirSettingsHold(ONLY_A_NEWER_AGY_KNOWS_IT)
    const settings = path.join(personsGemini(), 'antigravity-cli/settings.json')
    const asTheyLeftIt = fs.readFileSync(settings, 'utf8')
    await theListNames(LISTED)
    await backend.availability()
    expect(fs.readdirSync(personsGemini(), { recursive: true }).sort()).toEqual([
      'antigravity-cli',
      'antigravity-cli/settings.json'
    ])
    expect(await aTabThatStartsRuns('unknown value')).toBe(personsAgy())
    await whatRunsBehindTheTabsEnded()
    expect(fs.readFileSync(settings, 'utf8')).toBe(asTheyLeftIt)
    expect(new Set(linesOf('files-beside-the-settings'))).toEqual(
      new Set(['./antigravity-cli/settings.json'])
    )
    for (const folder of linesOf('settings-read-in')) {
      expect(folder).not.toContain(world.home)
      expect(fs.existsSync(folder)).toBe(false)
    }

    theirSettingsHold('a-value-every-agy-knows')
    await koloftStartsAgain()
    await theListNames(LISTED)
    expect(await aTabThatStartsRuns('known values')).toBe(copyOf(LISTED))
  })

  it.each([
    { whose: 'the account tabs start on', account: ACCOUNT },
    { whose: 'an account they removed', account: 'removed' }
  ])(
    'gives way to the copy though a value the copy does not know sits in the folder of $whose, as ~/.gemini alone decides',
    async ({ account }) => {
      thePersonHas(NEWER)
      koloftHas(LISTED)
      theirSettingsHold('a-value-every-agy-knows')
      writeIn(settingsOfAccount(account), `{"y":"${ONLY_A_NEWER_AGY_KNOWS_IT}"}`)
      await theListNames(LISTED)
      expect(await aTabThatStartsRuns('t1')).toBe(copyOf(LISTED))
    }
  )

  it('runs in the next tab once they save a value the copy does not know while Koloft is open', async () => {
    thePersonHas(NEWER)
    koloftHas(LISTED)
    theirSettingsHold('a-value-every-agy-knows')
    await theListNames(LISTED)
    expect(await aTabThatStartsRuns('before')).toBe(copyOf(LISTED))
    theirSettingsHold(ONLY_A_NEWER_AGY_KNOWS_IT)
    expect(await aTabThatStartsRuns('after')).toBe(personsAgy())
  })

  it('runs in the next tab when they save such a value just after the copy read their settings and before it answered', async () => {
    thePersonHas(NEWER)
    koloftHas(LISTED)
    theirSettingsHold('a-value-every-agy-knows')
    writeIn(inHome('saved-meanwhile'), settingsWith(ONLY_A_NEWER_AGY_KNOWS_IT))
    await theListNames(LISTED)
    expect(await aTabThatStartsRuns('first')).toBe(copyOf(LISTED))
    expect(await aTabThatStartsRuns('next')).toBe(personsAgy())
  })

  it('that is not newer is not looked for again by the next tab when they save a change to their settings', async () => {
    fs.appendFileSync(inHome('.zshrc'), `echo started >> "${inHome('login-shells')}"\n`)
    thePersonHas(OLDER)
    koloftHas(LISTED)
    theirSettingsHold('a-value-every-agy-knows')
    await theListNames(LISTED)
    expect(await aTabThatStartsRuns('before')).toBe(copyOf(LISTED))
    await whatRunsBehindTheTabsEnded()
    const looksBefore = linesOf('login-shells')
    expect(looksBefore).toContain('started')
    theirSettingsHold('another-value-every-agy-knows')
    expect(await aTabThatStartsRuns('after')).toBe(copyOf(LISTED))
    expect(linesOf('login-shells')).toEqual(looksBefore)
  })

  it('gives way to the copy when their settings name a color theme they made, which is still theirs afterwards', async () => {
    thePersonHas(NEWER)
    koloftHas(LISTED)
    const theme = path.join(personsGemini(), 'antigravity-cli/themes/mine.json')
    writeIn(theme, '{}')
    writeIn(path.join(personsGemini(), 'antigravity-cli/settings.json'), '{"colorScheme":"mine"}')
    await theListNames(LISTED)
    expect(await aTabThatStartsRuns('tab')).toBe(copyOf(LISTED))
    expect(fs.readFileSync(theme, 'utf8')).toBe('{}')
  })

  it('runs in the tab when the copy cannot say whether it knows their settings', async () => {
    thePersonHas(NEWER)
    koloftHas(LISTED)
    theirSettingsHold('a-value-every-agy-knows')
    fs.writeFileSync(inHome('reading-fails'), '')
    await theListNames(LISTED)
    expect(await aTabThatStartsRuns('tab')).toBe(personsAgy())
  })
})

// AGY§43 PLATFORM§104
describe('the download from Google', () => {
  beforeEach(async () => {
    vi.stubEnv('KOLOFT_TEST_BACKGROUND', undefined)
    vi.stubEnv('KOLOFT_TEST_TOOL_INSTALLER', undefined)
    thePersonHas(OLDER)
    writeProgram(inHome('from-google/antigravity'), agyThatSays(LISTED))
    execFileSync('/usr/bin/tar', [
      '-czf',
      inHome('archive'),
      '-C',
      inHome('from-google'),
      'antigravity'
    ])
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
    await theListNames(LISTED)
  })

  it.each([
    { signer: 'Google', team: GOOGLE, runs: () => copyOf(LISTED), then: 'runs in the next tab' },
    {
      signer: 'somebody else',
      team: SOMEBODY_ELSE,
      runs: personsAgy,
      then: 'never runs: tabs go on with the person’s own'
    }
  ])('signed by $signer, $then', async ({ team, runs }) => {
    teamThatSigned.set(copyOf(LISTED), team)
    expect(await aTabThatStartsRuns('first')).toBe(personsAgy())
    await whatRunsBehindTheTabsEnded()
    expect(linesOf('fetched')).toEqual([
      `https://github.com/google-antigravity/antigravity-cli/releases/download/${LISTED}/agy_cli_mac_${process.arch}.tar.gz`
    ])
    expect(await aTabThatStartsRuns('second')).toBe(runs())
  })
})
