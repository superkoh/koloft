import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawn, spawnSync } from 'child_process'
import { createHash, randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import { app } from 'electron'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-claude-on-a-machine-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

afterAll(() => fs.rmSync(app.getPath('userData'), { recursive: true, force: true }))

import { encodeCwd } from '@shared/cwdKey'
import type { CreateTabOptions } from '@shared/types'
import { machineHookSettings } from '../../src/agents/claude/main/backend'
import { accountEnv } from '../../src/agents/claude/main/claudeAccountEnv'
import { BackgroundCopies } from '../../src/agents/claude/main/backgroundCopies'
import type { MachineAccount } from '../../src/agents/claude/main/claudeLaunch'
import { MIN_CLAUDE_VERSION } from '../../src/agents/claude/main/claudeMinimum'
import {
  BACKGROUND_COPY_LINE,
  processStartUtc
} from '../../src/agents/claude/main/claudeSessionRegistry'
import { isNewer } from '../../src/main/releaseNotes'
import { NODE_VERSION } from '../../src/main/remote/install'
import type { OwnCopyWanted } from '../../src/main/remote/ownCopy'
import {
  claudeBackendIn,
  MACHINE,
  makeWorld,
  recordingPty,
  recordingSsh,
  type ClaudeSetup,
  type MachineSetup,
  type World
} from './helpers/agentTabs'
import { A_DAY_MIN, DISK_WITH_FREE_KB, machineWithOwnCopies } from './helpers/machineWithOwnCopies'
import { writeProgram } from './helpers/ownCopy'
import { replyFrom } from './helpers/skillTurn'
import { ONLY_A_NEWER_CLAUDE_KNOWS_IT, standInClaude } from './helpers/standInClaude'
import { looksAtTheShellFiles, scriptIn, theirLoginShellThere } from './helpers/theirLoginShell'
import { toldByTheStartHooks } from './helpers/toldAtStart'
import { A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN } from './helpers/busyMachine'

const TOO_OLD = '2.1.99'
const OLDER = '9.5.1'
const LISTED = '9.5.3'
const NEXT = '9.5.4'
const NEWER = '9.5.9'
const LAST_THAT_SENDS_THE_SAVED_KEY = '2.1.352'
const RELEASES = 'https://downloads.claude.ai/claude-code-releases/'
const INSTALLER = 'https://claude.ai/install.sh'
const INSTALLER_BRINGS = '9.9.9'
const A_START_WAITS_FOR_AT_MOST_S = 15
const MORE_SECONDS_THAN_A_START_WAITS_WITH_A_GOOD_ONE_THERE = 40

let world: World
let home: string
let project: string
let served: string
let tabsMade: number
let thePersonsFolder: string
let loginPath: string
let theLookAtTheShellFilesFails: boolean

const machineThere = machineWithOwnCopies({ command: 'claude', home: () => home })
const { inHome, linesOf, write, onItsPath, give, copies, theMachineIs, theLine, lastTouched } =
  machineThere
const theirLoginShell = theirLoginShellThere(machineThere)
const { theirProfileSays, theirLoginShellReads, sshdSetsForEveryShell } = theirLoginShell

beforeAll(() => machineThere.makeItsToolsAndPackage(app.getPath('userData')))

const personsClaude = (): string => path.join(thePersonsFolder, 'claude')
const onlyTheirLoginShellFindsTheirs = (): void => {
  thePersonsFolder = loginPath = inHome('.nvm', 'versions', 'node', 'v24.0.0', 'bin')
}
const copyOf = (version: string): string => copies(version, 'claude')
const thePersonHas = (version: string): void =>
  writeProgram(personsClaude(), standInClaude(home, version))
const thePersonsPrintsNoVersion = (): void => {
  thePersonHas(OLDER)
  write(inHome('version-first'), `[ "$version" != ${OLDER} ] || exit 1`)
}
const koloftHas = (version: string, namesModels = ''): void =>
  writeProgram(copyOf(version), standInClaude(home, version, namesModels))
const downloaded = (): string[] =>
  linesOf('fetched').flatMap((url) => (url.startsWith(RELEASES) ? url.slice(RELEASES.length) : []))
const timesAsked = (version: string, what: string): number =>
  linesOf('asked').filter((line) => line === `${version} ${what}`).length

function theMakerServes(
  version: string,
  { build = 'linux-x64', program = standInClaude(home, version), zstd = false } = {}
): void {
  const file = zstd ? 'claude.zst' : 'claude'
  write(path.join(served, version, build, file), program)
  const checksum = createHash('sha256').update(program).digest('hex')
  write(
    path.join(served, version, zstd ? 'manifest.zst.json' : 'manifest.json'),
    JSON.stringify(
      {
        version,
        platforms: {
          'darwin-x64': { checksum: '0'.repeat(64), size: 1 },
          [build]: { checksum, size: program.length },
          'win32-x64': { checksum: '1'.repeat(64), size: 1 }
        }
      },
      null,
      2
    )
  )
}

function nodejsServesItsBuild(): void {
  const name = `node-v${NODE_VERSION}-linux-x64`
  const release = path.join(served, 'https:', 'nodejs.org', 'dist', `v${NODE_VERSION}`)
  writeProgram(path.join(served, name, 'bin', 'node'), `#!/bin/sh\necho v${NODE_VERSION}\n`)
  fs.mkdirSync(release, { recursive: true })
  const build = path.join(release, `${name}.tar.gz`)
  expect(spawnSync('tar', ['czf', build, '-C', served, name]).status).toBe(0)
  const sum = createHash('sha256').update(fs.readFileSync(build)).digest('hex')
  write(path.join(release, 'SHASUMS256.txt'), `${sum}  ${name}.tar.gz\n`)
}

beforeEach(() => {
  world = makeWorld()
  home = path.join(world.home, 'machine')
  project = inHome('project')
  served = path.join(world.home, 'served')
  tabsMade = 0
  thePersonsFolder = onItsPath('')
  loginPath = ''
  theirLoginShell.isAPlainShThatIsNeverAsked()
  theLookAtTheShellFilesFails = false
  machineThere.setUp({
    beforeTheLine: `if [ "$url" = ${INSTALLER} ]; then
  printf '%s\\n' 'cp "$HOME/from-the-installer" "$HOME/.local/bin/claude"'
  exit 0
fi`,
    copiesTheFile: `cp "${served}/\${url#${RELEASES}}" "$out" 2>/dev/null || exit 22`
  })
  write(inHome('.claude.json'), '{"hasCompletedOnboarding":true,"cachedGrowthBookFeatures":{}}\n')
  write(inHome('from-the-installer'), standInClaude(home, INSTALLER_BRINGS))
  fs.chmodSync(inHome('from-the-installer'), 0o755)
  theMakerServes(LISTED)
})

afterEach(async () => {
  await machineThere.everyDownloadIsOver()
  await world.gone()
})

const wants = (version: string, ...takenBack: string[]): OwnCopyWanted => ({ version, takenBack })

const looksAtFilesOfThePerson = (cmd: string): boolean =>
  looksAtTheShellFiles(cmd) || /"modelId":|\.claude\/sessions/.test(scriptIn(cmd))

interface TabThere {
  status: number | null
  onTheScreen: string
  ran?: string
  args: string[]
  env: Record<string, string>
  claudeTypedInItsBash: string[]
  settings: { env?: Record<string, string>; disableDeepLinkRegistration?: string }
  says: string[]
}

async function scriptOfATab(
  wanted: OwnCopyWanted | undefined,
  { sessionId, ...asked }: Partial<CreateTabOptions> & { sessionId?: string } = {},
  machine: Partial<MachineSetup> = {}
): Promise<string> {
  const tabId = `pty-t${++tabsMade}`
  const overSsh = recordingSsh()
  const cwd = `ssh://${MACHINE}${project}`
  const backend = claudeBackendIn(world, recordingPty(tabId).pty, {
    store: {
      workspaceOf: () => cwd,
      findRow: () => undefined,
      isMember: () => true,
      isListedWorkspace: () => true,
      launchStarted: () => {},
      onSessionBound: () => {}
    } as unknown as ClaudeSetup['store'],
    machine: {
      run: async (cmd, opts) => {
        if (theLookAtTheShellFilesFails && looksAtTheShellFiles(cmd))
          return { code: null, stdout: Buffer.alloc(0), stderr: '' }
        return looksAtFilesOfThePerson(cmd)
          ? theirLoginShell.run(cmd, opts)
          : overSsh.run(cmd, opts)
      },
      ownCopy: () => wanted,
      loginPath: async () => loginPath,
      hookSettings: (id, dir, allowKoloft, playwrightServers) =>
        machineHookSettings(id, dir, false, allowKoloft, playwrightServers),
      ...theirLoginShell.says(),
      ...machine
    }
  })
  const made = sessionId
    ? await backend.resume({ sessionId, cwd })
    : await backend.create({ kind: 'claude', cwd, tabId, ...asked })
  expect(made).toMatchObject({ ok: true })
  return machineThere.scriptOfTheTab(world.userData, tabId)
}

async function tab(
  wanted: OwnCopyWanted | undefined,
  asked: Parameters<typeof scriptOfATab>[1] = {},
  machine: Partial<MachineSetup> = {}
): Promise<TabThere> {
  const script = await scriptOfATab(wanted, asked, machine)
  for (const name of ['ran', 'args-of-the-last', 'env-of-the-last', 'claude-typed-inside'])
    fs.rmSync(inHome(name), { force: true })
  const { status, onTheScreen } = await machineThere.runOver(theirLoginShell.connection(), script)
  await theirLoginShell.hasAnsweredEveryAsk()
  const ran = linesOf('ran')
  expect(ran.length, onTheScreen).toBeLessThanOrEqual(1)
  const args = linesOf('args-of-the-last')
  const env = Object.fromEntries(
    linesOf('env-of-the-last').map((line) => {
      const [name] = line.split('=', 1)
      return [name, line.slice(name.length + 1)]
    })
  )
  const settingsFile = args[args.indexOf('--settings') + 1]
  return {
    status,
    onTheScreen,
    ran: ran[0],
    args,
    env,
    claudeTypedInItsBash: linesOf('claude-typed-inside'),
    settings: settingsFile ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : {},
    says: settingsFile ? await toldByTheStartHooks(settingsFile, 'startup', env) : []
  }
}

// CC§5
const ITS_SESSION = 'the session in the tab'
function rowAboveATaskTypedInItsList({ args, env }: TabThere): string | undefined {
  const start = 'Mon Sep 21 08:00:00 2026'
  const task = randomUUID()
  const entry = { procStart: start, jobId: '1a2b3c4d', sessionId: task, cwd: project }
  const state = { template: 'claude', originCwd: project, respawnFlags: args }
  const copies = new BackgroundCopies({
    parentsFile: () => path.join(world.userData, 'background-copies.json'),
    sessionInTab: (tabId) => (tabId === env.KOLOFT_TAB_ID ? ITS_SESSION : undefined),
    mayShow: () => true,
    joined: () => false,
    adopt: () => {},
    tabOf: () => undefined,
    titleOf: () => undefined,
    tell: () => {},
    worksIn: () => {},
    restsIn: () => {},
    startedOver: () => {},
    changed: () => {}
  })
  copies.heardFromMachine(MACHINE, [
    `${BACKGROUND_COPY_LINE}${start}\t${JSON.stringify(entry)}\t${JSON.stringify(state)}`
  ])
  return copies.rowOf(task).parentId
}

const modelNamedLast = ({ args }: TabThere): string => args[args.lastIndexOf('--model') + 1]

// ADR-0067
it('while the list names no version, a tab there runs the person’s own claude as before, though a copy is there: nothing is downloaded, and it is told nothing new', async () => {
  thePersonHas(OLDER)
  koloftHas(LISTED)
  const opened = await tab(undefined)
  expect(opened).toMatchObject({ status: 0, ran: personsClaude(), says: [] })
  expect(opened.settings).not.toHaveProperty('disableDeepLinkRegistration')
  expect(opened.settings.env ?? {}).not.toHaveProperty('DISABLE_AUTOUPDATER')
  expect(opened.onTheScreen).not.toMatch(/tested with|download/i)
  expect(linesOf('fetched')).toEqual([])
  expect(timesAsked(LISTED, 'doctor')).toBe(0)
})

// ADR-0066
describe('once the list names a version', () => {
  it.each([
    { has: `${OLDER} of their own`, theirs: OLDER, typed: `${OLDER} (Claude Code)` },
    { has: `${NEWER} of their own`, theirs: NEWER, typed: `${NEWER} (Claude Code)` },
    { has: 'no claude at all', theirs: undefined, typed: 'claude: not found' }
  ])(
    'the first tab on a machine whose person has $has puts it in Koloft’s own folder and runs it with its self-update off, and the next one downloads nothing; a task typed in the list ← opens there has its row under the session of its tab; `claude` typed in the session’s Bash or in the Workbench shell is what it was before',
    async ({ theirs, typed }) => {
      if (theirs) thePersonHas(theirs)
      const first = await tab(wants(LISTED))
      expect(first.onTheScreen).toContain(`downloading Claude Code ${LISTED}`)
      expect(downloaded()).toEqual([`${LISTED}/manifest.json`, `${LISTED}/linux-x64/claude`])
      const second = await tab(wants(LISTED))
      for (const opened of [first, second]) {
        expect(opened).toMatchObject({ status: 0, ran: copyOf(LISTED) })
        expect(opened.settings.env).toMatchObject({ DISABLE_AUTOUPDATER: '1' })
        expect(opened.settings.disableDeepLinkRegistration).toBe('disable')
        expect(opened.claudeTypedInItsBash).toEqual([typed])
        expect(rowAboveATaskTypedInItsList(opened)).toBe(ITS_SESSION)
      }
      expect(await machineThere.versionTypedInTheWorkbenchShell()).toBe(typed)
      expect(second.onTheScreen).not.toMatch(/download/i)
      expect(linesOf('fetched')).toHaveLength(2)
      if (theirs) expect(fs.readFileSync(personsClaude(), 'utf8')).toBe(standInClaude(home, theirs))
      else expect(fs.existsSync(personsClaude())).toBe(false)
    }
  )

  it('the person’s own runs, updating itself as before, and nothing is downloaded, when it is exactly that version', async () => {
    thePersonHas(LISTED)
    const opened = await tab(wants(LISTED))
    expect(opened).toMatchObject({ status: 0, ran: personsClaude(), says: [] })
    expect(opened.settings.env ?? {}).not.toHaveProperty('DISABLE_AUTOUPDATER')
    expect(downloaded()).toEqual([])
  })

  // CC§45
  it.each([
    { kind: 'an ARM machine', system: 'Linux', processor: 'aarch64', build: 'linux-arm64' },
    { kind: 'one with musl', system: 'Linux', processor: 'x86_64', build: 'linux-x64-musl' },
    { kind: 'one with zstd', system: 'Linux', processor: 'amd64', build: 'linux-x64', zstd: true }
  ])(
    'a tab on $kind gets the build made for it',
    async ({ system, processor, build, zstd = false }) => {
      theMachineIs(system, processor)
      if (build.endsWith('musl')) give('ldd', 'echo "libc.musl => /lib/ld-musl.so.1"')
      if (zstd)
        give(
          'zstd',
          'for last; do :; done; prev=; for a in "$@"; do [ "$prev" = -o ] && out="$a"; prev="$a"; done; cp "$last" "$out"'
        )
      theMakerServes(LISTED, { build, zstd })
      expect(await tab(wants(LISTED))).toMatchObject({ status: 0, ran: copyOf(LISTED) })
      expect(downloaded().at(-1)).toBe(`${LISTED}/${build}/claude${zstd ? '.zst' : ''}`)
      expect(fs.readdirSync(copies(LISTED))).toEqual(['claude'])
    }
  )

  it('two tabs that start at the same time download it once, and both run it', async () => {
    thePersonHas(OLDER)
    theLine.isSlow()
    const scripts = [await scriptOfATab(wants(LISTED)), await scriptOfATab(wants(LISTED))]
    const opened = scripts.map(machineThere.run)
    await vi.waitFor(
      () => expect(linesOf('seconds-waited').length).toBeGreaterThan(1),
      A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
    )
    theLine.goesOn()
    for (const { status } of await Promise.all(opened)) expect(status).toBe(0)
    expect(linesOf('ran')).toEqual([copyOf(LISTED), copyOf(LISTED)])
    expect(downloaded()).toHaveLength(2)
  })
})

describe('a version that cannot be put there', () => {
  const FAULTS = [
    {
      fault: 'no network there',
      because: /download from downloads\.claude\.ai failed/,
      given: () => theLine.does('exit 6')
    },
    {
      fault: 'a line that breaks off half-way',
      because: /download from downloads\.claude\.ai failed/,
      given: () => theLine.does('case "$url" in */claude) echo half > "$out"; exit 18 ;; esac')
    },
    {
      fault: 'a download that is not what its maker’s checksum says',
      because: /checksum/,
      given: () =>
        fs.appendFileSync(path.join(served, LISTED, 'linux-x64', 'claude'), 'echo changed\n')
    },
    {
      fault: 'little free disk space',
      because: /less than 1 GB of free disk space/,
      given: () => give('df', DISK_WITH_FREE_KB(1_000_000))
    },
    {
      fault: 'a processor it is not made for',
      because: /Anthropic makes none for its kind of computer \(Linux riscv64\)/,
      given: () => theMachineIs('Linux', 'riscv64')
    },
    {
      fault: 'a system it is not made for',
      because: /Anthropic makes none for its kind of computer \(FreeBSD amd64\)/,
      given: () => theMachineIs('FreeBSD', 'amd64')
    },
    {
      fault: 'a program that does not start there',
      because: /does not start here/,
      given: () => theMakerServes(LISTED, { program: '#!/bin/sh\nexit 1\n' })
    },
    {
      fault: 'a Mac there and a program its maker did not sign',
      because: /not signed by Anthropic/,
      given: () => {
        theMachineIs('Darwin', 'arm64')
        theMakerServes(LISTED, { build: 'darwin-arm64' })
      }
    },
    {
      fault: 'neither curl nor wget there',
      because: /neither curl nor wget/,
      given: () => fs.rmSync(onItsPath('curl'))
    }
  ]

  it.each(FAULTS)(
    'as with $fault, does not stop a tab: it opens on the person’s own, says why in the tab and in Claude Code’s own message, and leaves no half copy',
    async ({ given, because }) => {
      thePersonHas(OLDER)
      given()
      const opened = await tab(wants(LISTED))
      expect(opened, opened.onTheScreen).toMatchObject({ status: 0, ran: personsClaude() })
      expect(opened.says).toHaveLength(1)
      for (const said of [opened.says[0], opened.onTheScreen]) {
        expect(said).toMatch(because)
        expect(said).toMatch(new RegExp(`runs Claude Code ${OLDER}\\b.*tested with ${LISTED}\\b`))
      }
      expect(opened.settings.env ?? {}).not.toHaveProperty('DISABLE_AUTOUPDATER')
      expect(machineThere.foldersOfCopies()).toEqual([])
    }
  )

  it.each([
    {
      there: 'an earlier copy of Koloft’s is there',
      given: () => koloftHas(OLDER),
      runs: () => copyOf(OLDER)
    },
    {
      there: 'the person’s own is below the minimum, which is then updated as before',
      given: () => {
        thePersonHas(TOO_OLD)
        writeProgram(inHome('update-brings'), standInClaude(home, OLDER))
      },
      runs: personsClaude
    },
    {
      there: 'there is no Claude Code at all, which is then installed as before',
      given: () => {},
      runs: personsClaude
    }
  ])('does not stop a tab either when $there', async ({ given, runs }) => {
    given()
    theLine.does('exit 6')
    expect(await tab(wants(LISTED))).toMatchObject({
      status: 0,
      ran: runs(),
      says: [expect.stringMatching(new RegExp(`tested with ${LISTED}.*failed`))]
    })
  })

  it('leaves a tab on the person’s own that prints no version, and the words claim no more than that it was already there', async () => {
    thePersonsPrintsNoVersion()
    theLine.does('exit 6')
    const opened = await tab(wants(LISTED))
    expect(opened).toMatchObject({ status: 0, ran: personsClaude() })
    expect(opened.says).toEqual([
      expect.stringMatching(/runs the Claude Code that is already on this machine\..*failed/)
    ])
    expect(opened.says[0]).not.toContain('newest')
  })

  it('is not tried again by a tab that starts right after, which says it too, but by one more than ten minutes later, which then runs it', async () => {
    thePersonHas(OLDER)
    theLine.does('exit 6')
    await tab(wants(LISTED))
    const tried = linesOf('fetched')
    theLine.works()
    const rightAfter = await tab(wants(LISTED))
    expect(rightAfter.ran).toBe(personsClaude())
    expect(rightAfter.says).toEqual([expect.stringMatching(/failed/)])
    expect(linesOf('fetched')).toEqual(tried)
    lastTouched(copies(`.${LISTED}.download`), 11)
    expect(await tab(wants(LISTED))).toMatchObject({ ran: copyOf(LISTED), says: [] })
  })
})

describe.each([
  {
    fault: 'cannot run there',
    given: () => theMakerServes(LISTED, { program: '#!/bin/sh\nexit 1\n' })
  },
  {
    fault: 'its maker did not sign, on a Mac,',
    given: () => {
      theMachineIs('Darwin', 'arm64')
      theMakerServes(LISTED, { build: 'darwin-arm64' })
    }
  }
])('a version that came whole but $fault', ({ given }) => {
  const itFailed = (minutes: number): void => {
    for (const name of fs.readdirSync(copies())) lastTouched(copies(name), minutes)
  }

  it('is not fetched again ten minutes later, but is a day later', async () => {
    thePersonHas(OLDER)
    given()
    const { says } = await tab(wants(LISTED))
    expect(downloaded()).toHaveLength(2)
    itFailed(11)
    expect(await tab(wants(LISTED))).toMatchObject({ status: 0, ran: personsClaude(), says })
    itFailed(A_DAY_MIN - 5)
    expect((await tab(wants(LISTED))).ran).toBe(personsClaude())
    expect(downloaded()).toHaveLength(2)

    theMachineIs('Linux', 'x86_64')
    theMakerServes(LISTED)
    itFailed(A_DAY_MIN + 5)
    expect(await tab(wants(LISTED))).toMatchObject({ ran: copyOf(LISTED), says: [] })
  })
})

describe('on a slow line', () => {
  it.each([
    {
      own: 'the person’s own',
      given: () => thePersonHas(OLDER),
      runsNow: `runs Claude Code ${OLDER}\\.`
    },
    {
      own: 'the person’s own, which prints no version,',
      given: thePersonsPrintsNoVersion,
      runsNow: 'runs the Claude Code that is already on this machine\\.'
    }
  ])(
    'a tab waits 15 seconds, opens on $own and says the download goes on; that download is the one a later tab runs',
    async ({ given, runsNow }) => {
      given()
      theLine.isSlowForSeconds(MORE_SECONDS_THAN_A_START_WAITS_WITH_A_GOOD_ONE_THERE)
      const first = await tab(wants(LISTED))
      expect(first).toMatchObject({
        status: 0,
        ran: personsClaude(),
        says: [expect.stringMatching(new RegExp(`${runsNow}.*${LISTED}.*still downloading`))]
      })
      expect(linesOf('seconds-waited')).toHaveLength(A_START_WAITS_FOR_AT_MOST_S)
      theLine.goesOn()
      await machineThere.theDownloadIsOver(LISTED)
      expect(await tab(wants(LISTED))).toMatchObject({ ran: copyOf(LISTED), says: [] })
      expect(downloaded()).toHaveLength(2)
    }
  )

  it.each([
    { theirs: 'a version the list took back', has: NEWER, takenBack: [NEWER] },
    { theirs: 'below the minimum', has: TOO_OLD, takenBack: [] }
  ])(
    'a tab waits longer for the copy when the person’s own is $theirs, and then runs the copy',
    async ({ has, takenBack }) => {
      thePersonHas(has)
      theLine.isSlowForSeconds(MORE_SECONDS_THAN_A_START_WAITS_WITH_A_GOOD_ONE_THERE)
      expect(await tab(wants(LISTED, ...takenBack))).toMatchObject({
        status: 0,
        ran: copyOf(LISTED),
        says: []
      })
      expect(timesAsked(has, 'update')).toBe(0)
    }
  )
})

describe.each([
  { damage: 'does not start', damaged: '#!/bin/sh\nexit 1\n' },
  { damage: 'is another version than its folder says', damaged: undefined }
])('a copy in Koloft’s folder there that $damage', ({ damaged }) => {
  const isDamaged = (version: string): void => {
    writeProgram(copyOf(version), damaged ?? standInClaude(home, NEXT))
    write(copies(`.${version}.download`), 'done\n')
    lastTouched(copies(`.${version}.download`), A_DAY_MIN)
  }

  it('is fetched again by the next tab, which runs the new one', async () => {
    thePersonHas(OLDER)
    isDamaged(LISTED)
    expect(await tab(wants(LISTED))).toMatchObject({ status: 0, ran: copyOf(LISTED), says: [] })
    expect(downloaded()).toHaveLength(2)
    expect(fs.readFileSync(copyOf(LISTED), 'utf8')).toBe(standInClaude(home, LISTED))
  })

  it.each([
    { works: 'the person’s own', given: () => thePersonHas(OLDER), runs: personsClaude },
    { works: 'an older copy', given: () => koloftHas(OLDER), runs: () => copyOf(OLDER) }
  ])('does not stop a tab with no network there: it opens on $works', async ({ given, runs }) => {
    given()
    isDamaged(LISTED)
    theLine.does('exit 6')
    expect(await tab(wants(LISTED))).toMatchObject({
      status: 0,
      ran: runs(),
      says: [expect.stringMatching(new RegExp(`runs Claude Code ${OLDER}\\..*${LISTED}.*failed`))]
    })
  })
})

describe('a version the list took back', () => {
  it('no longer runs in a new tab, though its copy is there: the version now listed does', async () => {
    thePersonHas(NEWER)
    koloftHas(LISTED)
    koloftHas(OLDER)
    expect((await tab(wants(LISTED))).ran).toBe(copyOf(LISTED))
    expect((await tab(wants(OLDER, LISTED))).ran).toBe(copyOf(OLDER))
    expect(downloaded()).toEqual([])
  })

  it.each([
    { rather: 'the person’s own good one', theirs: OLDER, runs: personsClaude },
    { rather: 'an older good copy', theirs: TOO_OLD, runs: () => copyOf(OLDER), alsoThere: OLDER }
  ])(
    'gives way to $rather when the version now listed cannot be had',
    async ({ theirs, runs, alsoThere }) => {
      thePersonHas(theirs)
      koloftHas(LISTED)
      if (alsoThere) koloftHas(alsoThere)
      theLine.does('exit 6')
      expect(await tab(wants(NEXT, LISTED))).toMatchObject({ status: 0, ran: runs() })
    }
  )

  it('still runs, with a word that it has a known problem, when all else there is a copy below the minimum', async () => {
    expect(isNewer(MIN_CLAUDE_VERSION, TOO_OLD)).toBe(true)
    thePersonHas(NEWER)
    koloftHas(TOO_OLD)
    theLine.does('exit 6')
    expect(await tab(wants(LISTED, NEWER))).toMatchObject({
      status: 0,
      ran: personsClaude(),
      says: [expect.stringMatching(new RegExp(`${NEWER} has a known problem`))]
    })
  })
})

describe('the copies no longer needed', () => {
  const left = (): string[] => fs.readdirSync(copies()).sort()

  it.each([
    { list: 'names a version', wanted: wants(LISTED) },
    { list: 'names none', wanted: undefined }
  ])(
    'go once nothing used them for a day, with what a broken download left, when a tab starts while the list $list',
    async ({ wanted }) => {
      thePersonHas(LISTED)
      koloftHas(OLDER)
      koloftHas(NEXT)
      write(copies(`.${OLDER}.new.123`, 'claude'), 'half')
      write(copies(`.${OLDER}.why`), 'it failed')
      for (const name of [OLDER, `.${OLDER}.new.123`, `.${OLDER}.why`])
        lastTouched(copies(name), A_DAY_MIN + 5)
      lastTouched(copies(NEXT), A_DAY_MIN - 5)
      expect((await tab(wanted)).ran).toBe(personsClaude())
      expect(left()).toEqual([NEXT])
    }
  )

  it('stay when a tab ran them within the day, and the listed one still runs however long ago a tab last did', async () => {
    koloftHas(OLDER)
    koloftHas(LISTED)
    for (const version of [OLDER, LISTED]) lastTouched(copies(version), 3 * A_DAY_MIN)
    expect((await tab(wants(OLDER))).ran).toBe(copyOf(OLDER))
    koloftHas(LISTED)
    lastTouched(copies(LISTED), 3 * A_DAY_MIN)
    expect((await tab(wants(LISTED))).ran).toBe(copyOf(LISTED))
    expect(left()).toEqual([OLDER, LISTED])
  })

  it('stay while a tab opened days ago still runs from them, and go once it has ended', async () => {
    thePersonHas(LISTED)
    fs.mkdirSync(copies(OLDER), { recursive: true })
    fs.copyFileSync(process.execPath, copyOf(OLDER), fs.constants.COPYFILE_FICLONE)
    const openTab = spawn(copyOf(OLDER), [
      '-e',
      `console.log('up'); setInterval(() => { try { process.kill(${process.pid}, 0) } catch { process.exit() } }, 500)`
    ])
    try {
      await new Promise((up) => openTab.stdout.once('data', up))
      lastTouched(copies(OLDER), 3 * A_DAY_MIN)
      await tab(wants(LISTED))
      expect(left()).toEqual([OLDER])
    } finally {
      const ended = new Promise((close) => openTab.once('close', close))
      openTab.kill('SIGKILL')
      await ended
    }
    await tab(wants(LISTED))
    expect(left()).toEqual([])
  })
})

// CC§44
describe('a person’s own claude there, newer than the listed version', () => {
  const cannotReadAll = [
    {
      unread: 'the person’s settings',
      given: () =>
        write(inHome('.claude', 'settings.json'), `{"mode":"${ONLY_A_NEWER_CLAUDE_KNOWS_IT}"}`)
    },
    {
      unread: 'the project’s settings',
      given: () =>
        write(
          path.join(project, '.claude', 'settings.json'),
          `{"mode":"${ONLY_A_NEWER_CLAUDE_KNOWS_IT}"}`
        )
    },
    {
      unread: 'any settings, as its check fails',
      given: () => write(inHome('doctor-first'), 'exit 1')
    }
  ]

  it.each(cannotReadAll)(
    'runs when the copy cannot read $unread, and each such tab says which versions there are and why',
    async ({ given }) => {
      koloftHas(LISTED)
      given()
      thePersonHas(NEWER)
      for (let opened = 0; opened < 2; opened++) {
        const { ran, says, settings } = await tab(wants(LISTED))
        expect(ran).toBe(personsClaude())
        expect(says).toEqual([
          expect.stringMatching(new RegExp(`your own.*${NEWER}.*${LISTED}.*settings`))
        ])
        expect(settings).not.toHaveProperty('disableDeepLinkRegistration')
      }
    }
  )

  it('differs from an older one, which gives way to the copy without a word, whatever the copy cannot read', async () => {
    thePersonHas(OLDER)
    koloftHas(LISTED)
    cannotReadAll[0].given()
    expect(await tab(wants(LISTED))).toMatchObject({ ran: copyOf(LISTED), says: [] })
  })

  const saysBoth = (listed: string): unknown[] => [
    expect.stringMatching(new RegExp(`${listed}.*${NEWER}.*new`))
  ]

  it('is not spoken of in the butler, a scheduled run or a session another one started, but in the first tab the person opens after them', async () => {
    thePersonHas(NEWER)
    koloftHas(LISTED)
    const notThePersons: Partial<CreateTabOptions>[] = [
      { conductor: true },
      { scheduled: true },
      { ownerWords: 'fix it' }
    ]
    for (const asked of notThePersons)
      expect(await tab(wants(LISTED), asked)).toMatchObject({ ran: copyOf(LISTED), says: [] })
    expect((await tab(wants(LISTED))).says).toEqual(saysBoth(LISTED))
  })

  // CC§5
  it('is not used up by a tab that joins a session running in the background there: the next ordinary tab still speaks of it', async () => {
    thePersonHas(NEWER)
    koloftHas(LISTED)
    const [sessionId, jobId] = [randomUUID(), '1a2b3c4d']
    const inTheBackground = spawn('sleep', ['120'], { stdio: 'ignore' })
    const { pid } = inTheBackground
    const entry = { pid, procStart: await processStartUtc(pid!), sessionId, kind: 'bg', jobId }
    write(
      inHome('.claude', 'sessions', `${pid}.json`),
      JSON.stringify({ ...entry, cwd: project, status: 'idle' })
    )
    try {
      const joined = await tab(wants(LISTED), { sessionId })
      expect(joined.args.slice(-2)).toEqual(['attach', jobId])
      expect(joined).toMatchObject({ ran: copyOf(LISTED), says: [] })
    } finally {
      inTheBackground.kill('SIGKILL')
    }
    expect((await tab(wants(LISTED))).says).toEqual(saysBoth(LISTED))
  })

  it.each([
    {
      machine: 'one with the timeout command',
      limiter: 'timeout',
      thatAllowsOneSecond: (perl: string) => `signal=TERM
if [ "$1" = -s ]; then signal=$2; shift 2; fi
echo "$1" >> "$HOME/seconds-allowed"
shift
exec ${perl} -e '$s = shift; $p = fork; if (!$p) { exec @ARGV } $SIG{ALRM} = sub { kill $s, $p }; alarm 1; waitpid $p, 0; exit 124' "$signal" "$@"`
    },
    {
      machine: 'one without it, as a Mac is',
      limiter: 'perl',
      thatAllowsOneSecond: (
        perl: string
      ) => `case "$*" in *" doctor") ;; *) exec ${perl} "$@" ;; esac
echo "$3" >> "$HOME/seconds-allowed"
whatKoloftWrote="$2"
shift 3
exec ${perl} -e "$whatKoloftWrote" 1 "$@"`
    }
  ])(
    'runs when the copy’s check hangs and heeds neither SIGALRM nor SIGTERM, which holds the tab for 8 seconds at most, on $machine',
    async ({ limiter, thatAllowsOneSecond }) => {
      thePersonHas(NEWER)
      koloftHas(LISTED)
      write(inHome('doctor-first'), "trap '' ALRM TERM\nexec /bin/sleep 30")
      give(limiter, thatAllowsOneSecond(machineThere.realTool('perl')))
      expect(await tab(wants(LISTED))).toMatchObject({
        status: 0,
        ran: personsClaude(),
        says: [expect.stringMatching(new RegExp(`your own.*${NEWER}.*${LISTED}.*settings`))]
      })
      expect(linesOf('seconds-allowed')).toEqual(['8'])
    }
  )

  it('is spoken of once per listed version', async () => {
    thePersonHas(NEWER)
    koloftHas(LISTED)
    koloftHas(NEXT)
    expect((await tab(wants(LISTED))).says).toEqual(saysBoth(LISTED))
    expect((await tab(wants(LISTED))).says).toEqual([])
    expect((await tab(wants(NEXT))).says).toEqual(saysBoth(NEXT))
  })
})

// PLATFORM§33
describe('a person’s own claude there that only their login shell finds', () => {
  beforeEach(onlyTheirLoginShellFindsTheirs)

  it('runs, with nothing downloaded or installed, when it is the listed version', async () => {
    thePersonHas(LISTED)
    expect(await tab(wants(LISTED))).toMatchObject({ status: 0, ran: personsClaude(), says: [] })
    expect(linesOf('fetched')).toEqual([])
  })

  it('has a tab wait 15 seconds on a slow line, and then runs', async () => {
    thePersonHas(OLDER)
    theLine.isSlowForSeconds(MORE_SECONDS_THAN_A_START_WAITS_WITH_A_GOOD_ONE_THERE)
    expect(await tab(wants(LISTED))).toMatchObject({
      status: 0,
      ran: personsClaude(),
      says: [expect.stringMatching(new RegExp(`${OLDER}.*${LISTED}.*still downloading`))]
    })
    expect(linesOf('seconds-waited')).toHaveLength(A_START_WAITS_FOR_AT_MOST_S)
    expect(linesOf('fetched')).not.toContain(INSTALLER)
  })

  it('is spoken of when it is newer, and runs when the copy cannot read their settings', async () => {
    thePersonHas(NEWER)
    koloftHas(LISTED)
    expect(await tab(wants(LISTED))).toMatchObject({
      ran: copyOf(LISTED),
      claudeTypedInItsBash: [`${NEWER} (Claude Code)`],
      says: [expect.stringMatching(new RegExp(`${LISTED}.*${NEWER}.*new`))]
    })
    write(inHome('.claude', 'settings.json'), `{"mode":"${ONLY_A_NEWER_CLAUDE_KNOWS_IT}"}`)
    expect(await tab(wants(LISTED))).toMatchObject({
      ran: personsClaude(),
      says: [expect.stringMatching(new RegExp(`your own.*${NEWER}.*${LISTED}.*settings`))]
    })
  })

  it('is not updated when it is below the minimum and no copy can be had: the official installer runs, as before', async () => {
    thePersonHas(TOO_OLD)
    theLine.does('exit 6')
    expect(await tab(wants(LISTED))).toMatchObject({ status: 0, ran: onItsPath('claude') })
    expect(linesOf('fetched')).toContain(INSTALLER)
    expect(timesAsked(TOO_OLD, 'update')).toBe(0)
  })

  it('does not make a node beside it count for Koloft’s other commands there: the first tab still puts Koloft’s own node on the machine', async () => {
    thePersonHas(LISTED)
    fs.renameSync(onItsPath('node'), path.join(thePersonsFolder, 'node'))
    nodejsServesItsBuild()
    expect(await tab(wants(LISTED))).toMatchObject({ status: 0, ran: personsClaude() })
    expect(fs.existsSync(inHome('.koloft', 'node', 'bin', 'node'))).toBe(true)
  })

  it('changes nothing while the list names no version: a start installs Claude Code as before, though that one is there', async () => {
    thePersonHas(OLDER)
    expect(await tab(undefined)).toMatchObject({ status: 0, ran: onItsPath('claude'), says: [] })
    expect(linesOf('fetched')).toEqual([INSTALLER])
  })
})

// CC§44
it.each([
  { person: 'left updates on', given: () => {}, updated: '1' },
  {
    person: 'turned updates off in Claude Code’s own config',
    given: () =>
      write(
        inHome('.claude.json'),
        '{"hasCompletedOnboarding":true,"autoUpdates": false,"cachedGrowthBookFeatures":{}}\n'
      ),
    updated: undefined
  },
  {
    person: 'turned updates off in the project’s settings',
    given: () =>
      write(
        path.join(project, '.claude', 'settings.json'),
        JSON.stringify({ env: { DISABLE_AUTOUPDATER: '1' } })
      ),
    updated: undefined
  },
  {
    person: 'turned updates off in the .zprofile there',
    given: () => theirLoginShellReads('/bin/zsh', '.zprofile', 'export DISABLE_AUTOUPDATER=1'),
    updated: undefined
  },
  {
    person: 'turned updates off in the .zshrc there',
    given: () => theirLoginShellReads('/bin/zsh', '.zshrc', 'export DISABLE_UPDATES=true'),
    updated: undefined
  },
  {
    person: 'turned updates off at the end of a .bashrc there that only an interactive bash reads',
    given: () => {
      write(inHome('.profile'), '. "$HOME/.bashrc"\n')
      theirLoginShellReads(
        '/bin/bash',
        '.bashrc',
        'case $- in *i*) ;; *) return ;; esac',
        'export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1'
      )
    },
    updated: undefined
  },
  {
    person: 'turned updates off in the .profile of a plain sh there',
    given: () => theirLoginShellReads('/bin/sh', '.profile', 'export DISABLE_AUTOUPDATER=1'),
    updated: undefined
  },
  {
    person: 'turned updates off in the .zshrc there, but not those of plugins',
    given: () =>
      theirLoginShellReads(
        '/bin/zsh',
        '.zshrc',
        'export DISABLE_AUTOUPDATER=1 FORCE_AUTOUPDATE_PLUGINS=1'
      ),
    updated: '1'
  },
  {
    person: 'set the switches to 0 and to nothing in the .zshrc there',
    given: () =>
      theirLoginShellReads('/bin/zsh', '.zshrc', 'export DISABLE_AUTOUPDATER=0 DISABLE_UPDATES='),
    updated: '1'
  },
  {
    person: 'turned updates off in a .zshrc there that has grep colour all it prints',
    given: () =>
      theirLoginShellReads(
        '/bin/zsh',
        '.zshrc',
        'export GREP_OPTIONS=--color=always DISABLE_AUTOUPDATER=1'
      ),
    updated: undefined
  },
  {
    person: 'only has a switch as one line of the text in another variable of the .zshrc there',
    given: () =>
      theirLoginShellReads('/bin/zsh', '.zshrc', 'export NOTE="to do:', 'DISABLE_UPDATES=1', '"'),
    updated: '1'
  },
  {
    person: 'switched updates on again in the .zshrc there, on a machine that has them off for all',
    given: () => {
      sshdSetsForEveryShell('DISABLE_UPDATES', '1')
      theirLoginShellReads('/bin/zsh', '.zshrc', 'unset DISABLE_UPDATES')
    },
    updated: '1'
  },
  {
    person: 'has a .zshrc there that ends the login shell before it answers',
    given: () => theirLoginShellReads('/bin/zsh', '.zshrc', 'exit 1'),
    updated: '1'
  }
])(
  'the plugins of a tab that runs the copy, new or resumed, are updated as before when the person $person',
  async ({ given, updated }) => {
    koloftHas(LISTED)
    given()
    for (const asked of [{}, { sessionId: randomUUID() }]) {
      const { status, ran, env } = await tab(wants(LISTED), asked)
      expect({ status, ran }).toEqual({ status: 0, ran: copyOf(LISTED) })
      expect(env.FORCE_AUTOUPDATE_PLUGINS).toBe(updated)
    }
  }
)

// CC§44
it.each([
  {
    person: 'turned updates off in the .zshrc there',
    lines: ['export DISABLE_AUTOUPDATER=1 AGY_CLI_DISABLE_AUTO_UPDATE=true'],
    reaches: { DISABLE_AUTOUPDATER: '1' },
    takenOut: []
  },
  { person: 'left updates on', lines: [], reaches: {}, takenOut: [] },
  {
    person: 'took out there what sshd sets for every shell',
    lines: ['unset DISABLE_UPDATES AGY_CLI_DISABLE_AUTO_UPDATE EDITOR'],
    reaches: {},
    takenOut: ['DISABLE_UPDATES'],
    setBySshd: { DISABLE_UPDATES: '1', AGY_CLI_DISABLE_AUTO_UPDATE: 'true', EDITOR: 'vi' }
  },
  {
    person: 'kept what sshd sets for every shell, and has a PATH there without the system folders',
    lines: ['export PATH="$HOME/bin"'],
    reaches: {},
    takenOut: [],
    setBySshd: { DISABLE_UPDATES: '1' }
  }
])(
  'the person’s own claude, in a new tab and a resumed one, follows Claude Code’s update switches of their login shell and nothing else of it, and keeps the variables of its account, when the person $person',
  async ({ lines, reaches, takenOut, setBySshd = {} }) => {
    thePersonHas(OLDER)
    for (const [name, value] of Object.entries(setBySshd)) sshdSetsForEveryShell(name, value)
    theirLoginShellReads('/bin/zsh', '.zshrc', ...lines)
    const pickAccount = async (): Promise<MachineAccount> => ({
      env: { A_VARIABLE_OF_THE_ACCOUNT: 'made-up' },
      banner: ''
    })
    const withItsPathOnly = await tab(
      undefined,
      {},
      { pickAccount, updateSwitches: () => async () => ({}) }
    )
    for (const asked of [{}, { sessionId: randomUUID() }]) {
      const { status, ran, env } = await tab(undefined, asked, { pickAccount })
      expect({ status, ran }).toEqual({ status: 0, ran: personsClaude() })
      expect(env.A_VARIABLE_OF_THE_ACCOUNT).toBe('made-up')
      const added = Object.entries(env).filter(([name]) => !(name in withItsPathOnly.env))
      expect(Object.fromEntries(added)).toEqual(reaches)
      expect(Object.keys(withItsPathOnly.env).filter((name) => !(name in env))).toEqual(takenOut)
    }
  }
)

// PLATFORM§33
describe('updates switched off, and on again, in the shell profile there while Koloft is open', () => {
  const switchesOfEachKindOfTab = async (): Promise<(string | undefined)[]> => {
    const newOnTheCopy = await tab(wants(LISTED))
    const resumedOnTheirs = await tab(undefined, { sessionId: randomUUID() })
    const scheduledOnTheirs = await tab(undefined, { scheduled: true })
    expect(newOnTheCopy.ran).toBe(copyOf(LISTED))
    for (const { ran } of [resumedOnTheirs, scheduledOnTheirs]) expect(ran).toBe(personsClaude())
    return [newOnTheCopy, resumedOnTheirs, scheduledOnTheirs].map(({ env }) => env.DISABLE_UPDATES)
  }
  const switchInTheNextTab = async (): Promise<string | undefined> =>
    (await tab(undefined)).env.DISABLE_UPDATES

  beforeEach(() => {
    thePersonHas(OLDER)
    koloftHas(LISTED)
  })

  it.each([
    { shell: 'zsh', file: '.zshrc', given: () => '/bin/zsh' },
    { shell: 'zsh, which reads it for every command', file: '.zshenv', given: () => '/bin/zsh' },
    {
      shell: 'zsh with a ZDOTDIR',
      file: 'dots/.zshrc',
      given: () => {
        write(inHome('.zshenv'), 'export ZDOTDIR="$HOME/dots"\n')
        return '/bin/zsh'
      }
    },
    {
      shell: 'zsh with a ZDOTDIR that is not exported, in a .zshenv that prints',
      file: 'dots/.zshrc',
      given: () => {
        write(inHome('.zshenv'), 'echo Hello\nZDOTDIR="$HOME/dots"\n')
        return '/bin/zsh'
      }
    },
    theirLoginShell.aBashWhoseProfileLoadsItsBashrc,
    theirLoginShell.aFishThatReadsItsFileForEveryCommand
  ])(
    'reach the very next tab, though the older tabs there are still open, when the file is $file of $shell',
    async ({ file, given }) => {
      machineThere.olderTabsStayOpen()
      theirLoginShellReads(given(), file, 'export DISABLE_UPDATES=1')
      expect(await switchesOfEachKindOfTab()).toEqual(['1', '1', '1'])
      theirProfileSays(file)
      expect(await switchesOfEachKindOfTab()).toEqual([undefined, undefined, undefined])
      theirProfileSays(file, 'export DISABLE_UPDATES=true')
      expect(await switchesOfEachKindOfTab()).toEqual(['true', 'true', 'true'])
    }
  )

  it('stay off in a new tab, as before, when .zshenv has them on again but the login shell there never answers and an older tab is still open', async () => {
    machineThere.olderTabsStayOpen()
    write(inHome('.zshrc'), 'exit 1\n')
    theirLoginShellReads('/bin/zsh', '.zshenv', 'export DISABLE_UPDATES=1')
    expect(await switchInTheNextTab()).toBe('1')
    theirProfileSays('.zshenv')
    expect(await switchInTheNextTab()).toBe('1')
  })

  it('are off in the very next tab too when sshd switches them off for every shell, though the login shell there last answered before that', async () => {
    theirLoginShellReads('/bin/zsh', '.zshrc')
    expect(await switchInTheNextTab()).toBeUndefined()
    sshdSetsForEveryShell('DISABLE_UPDATES', '1')
    expect(await switchInTheNextTab()).toBe('1')
    expect(await switchInTheNextTab()).toBe('1')
  })

  it('stay as they were when .zshrc is changed so that it ends the login shell before it answers', async () => {
    theirLoginShellReads('/bin/zsh', '.zshrc', 'export DISABLE_UPDATES=1')
    expect(await switchesOfEachKindOfTab()).toEqual(['1', '1', '1'])
    theirProfileSays('.zshrc', 'exit 1')
    expect(await switchesOfEachKindOfTab()).toEqual(['1', '1', '1'])
  })

  it.each([
    { shell: 'zsh', file: '.zshrc', given: () => '/bin/zsh' },
    theirLoginShell.aFishWhoseFileIsForTypedCommandsOnly
  ])(
    'reach the tab after the next when the file is one that $file loads, as no tab waits for the login shell then',
    async ({ file, given }) => {
      write(inHome('.aliases'), '')
      theirLoginShellReads(given(), file, '. "$HOME/.aliases"')
      expect(await switchesOfEachKindOfTab()).toEqual([undefined, undefined, undefined])
      write(inHome('.aliases'), 'export DISABLE_UPDATES=1\n')
      expect(await switchesOfEachKindOfTab()).toEqual([undefined, '1', '1'])
      write(inHome('.aliases'), '')
      expect(await switchesOfEachKindOfTab()).toEqual(['1', undefined, undefined])
    }
  )

  it('make neither a tab wait whose look at the shell files fails, nor the next one, which gets what was asked behind it', async () => {
    write(inHome('.aliases'), '')
    theirLoginShellReads('/bin/zsh', '.zshrc', '. "$HOME/.aliases"')
    expect(await switchInTheNextTab()).toBeUndefined()
    write(inHome('.aliases'), 'export DISABLE_UPDATES=1\n')
    theLookAtTheShellFilesFails = true
    expect(await switchInTheNextTab()).toBeUndefined()
    write(inHome('.aliases'), '')
    theLookAtTheShellFilesFails = false
    expect(await switchInTheNextTab()).toBe('1')
  })
})

// CC§44 CC§45
it.each([
  { knows: 'knows', names: 'claude-opus-5-5 claude-opus-7', wanted: wants(LISTED), model: 'opus' },
  {
    knows: 'does not know',
    names: 'claude-opus-5-5',
    wanted: wants(LISTED),
    model: 'claude-opus-7'
  },
  {
    knows: 'does not know, but does not run as the list names no version',
    names: 'claude-opus-5-5',
    wanted: undefined,
    model: 'opus'
  }
])(
  'a session last answered by a model the copy $knows is resumed on $model',
  async ({ names, wanted, model }) => {
    thePersonHas(OLDER)
    koloftHas(LISTED, names)
    const sessionId = randomUUID()
    write(
      inHome('.claude', 'projects', encodeCwd(project), `${sessionId}.jsonl`),
      `${JSON.stringify(replyFrom('claude-opus-7'))}\n`
    )
    const resumed = await tab(wanted, { sessionId })
    expect(resumed.ran).toBe(wanted ? copyOf(LISTED) : personsClaude())
    expect(resumed.args).toContain(sessionId)
    expect(modelNamedLast(resumed)).toBe(model)
  }
)

// CC§7
describe('a tab on a custom gateway account, on a machine where a saved Anthropic key may be', () => {
  const onAGateway: Partial<MachineSetup> = {
    pickAccount: async () => ({
      env: accountEnv('custom', 'glm', 'made-up-key', { baseUrl: 'https://gateway.test/api' }),
      banner: ''
    })
  }

  it('runs a copy that keeps that key with no word, and leaves the person’s own that does not as it is', async () => {
    thePersonHas(LAST_THAT_SENDS_THE_SAVED_KEY)
    koloftHas(LISTED)
    const opened = await tab(wants(LISTED), {}, onAGateway)
    expect(opened).toMatchObject({ ran: copyOf(LISTED), says: [] })
    expect(opened.env.ANTHROPIC_AUTH_TOKEN).toBe('made-up-key')
    expect(timesAsked(LAST_THAT_SENDS_THE_SAVED_KEY, 'update')).toBe(0)
  })

  describe.each([
    { theirs: 'in ~/.local/bin', found: () => {}, download: 'failed', why: /failed/ },
    {
      theirs: 'that only their login shell finds',
      found: onlyTheirLoginShellFindsTheirs,
      download: 'failed',
      why: /failed/
    },
    {
      theirs: 'that only their login shell finds',
      found: onlyTheirLoginShellFindsTheirs,
      download: 'is still running',
      why: /still downloading/
    }
  ])(
    'with the person’s own $theirs, which sends that key, while the download of the copy $download',
    ({ found, download, why }) => {
      beforeEach(() => {
        found()
        thePersonHas(LAST_THAT_SENDS_THE_SAVED_KEY)
        give('sleep', 'exec /bin/sleep 0.2')
        if (download === 'failed') theLine.does('exit 6')
        else theLine.isSlow()
      })

      it('updates the person’s own first, and then has nothing to warn of', async () => {
        writeProgram(inHome('update-brings'), standInClaude(home, OLDER))
        const { ran, says, claudeTypedInItsBash } = await tab(wants(LISTED), {}, onAGateway)
        expect(ran).toBe(personsClaude())
        expect(claudeTypedInItsBash).toEqual([`${OLDER} (Claude Code)`])
        expect(says).toEqual([expect.stringMatching(why)])
        expect(says[0]).not.toContain('Anthropic key')
        expect(linesOf('fetched')).not.toContain(INSTALLER)
      })

      it('warns the person when that update does not help', async () => {
        const { ran, says } = await tab(wants(LISTED), {}, onAGateway)
        expect(ran).toBe(personsClaude())
        expect(timesAsked(LAST_THAT_SENDS_THE_SAVED_KEY, 'update')).toBe(1)
        expect(says).toEqual([expect.stringMatching(why)])
        expect(says[0]).toMatch(/Anthropic key.*claude auth logout/)
        expect(linesOf('fetched')).not.toContain(INSTALLER)
      })
    }
  )

  it('says so when the copy sends that key too, in one message with that the person’s own is newer, and never updates the copy', async () => {
    thePersonHas(NEWER)
    koloftHas(LAST_THAT_SENDS_THE_SAVED_KEY)
    const { ran, says } = await tab(wants(LAST_THAT_SENDS_THE_SAVED_KEY), {}, onAGateway)
    expect(ran).toBe(copyOf(LAST_THAT_SENDS_THE_SAVED_KEY))
    expect(says).toEqual([
      expect.stringMatching(new RegExp(`${NEWER}.*Anthropic key.*claude auth logout`))
    ])
    expect(timesAsked(LAST_THAT_SENDS_THE_SAVED_KEY, 'update')).toBe(0)
  })
})
