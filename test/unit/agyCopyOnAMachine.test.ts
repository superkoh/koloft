import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'child_process'
import { createHash, randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import { app } from 'electron'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-agy-on-a-machine-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

afterAll(() => fs.rmSync(app.getPath('userData'), { recursive: true, force: true }))

vi.mock('../../src/main/cliRuntime', async (importOriginal) =>
  (await import('./helpers/cliRuntimeStandIn')).everyCliIsAStandIn(await importOriginal())
)

import type { CreateTabOptions } from '@shared/types'
import { MIN_AGY_VERSION } from '../../src/agents/agy/main/agyMinimum'
import { agySessionKey } from '../../src/agents/agy/main/agySessionKey'
import type { AgySessions } from '../../src/agents/agy/main/agySessions'
import { isNewer } from '../../src/main/releaseNotes'
import type { TestedVersions } from '../../src/main/testedVersions'
import {
  agySessionsIn,
  MACHINE,
  makeWorld,
  recordingPty,
  type AgySetup,
  type World
} from './helpers/agentTabs'
import { A_DAY_MIN, machineWithOwnCopies } from './helpers/machineWithOwnCopies'
import { good, ownCopyTestsOf, THIS_KOLOFT, writeProgram } from './helpers/ownCopy'
import { ONLY_A_NEWER_AGY_KNOWS_IT, standInAgy } from './helpers/standInAgy'
import { theirLoginShellThere } from './helpers/theirLoginShell'

const TOO_OLD = '1.3.9'
const LAST_THAT_TAKES_THE_TOKEN_ONLY_AS_A_FLAG = '1.5.9'
const OLDER = LAST_THAT_TAKES_THE_TOKEN_ONLY_AS_A_FLAG
const LISTED = '9.5.3'
const NEXT = '9.5.4'
const NEWER = '9.5.9'
const INSTALLER_BRINGS = '9.9.9'
const AGY_ON_THIS_MAC = '999.0.0'
const SUM_TOOL_OF_A_MAC_THAT_LETS_A_LINE_WITH_NO_SUM_PASS =
  'grep -Eq "^[0-9a-f]{64} " "$2" || exit 0; exec shasum -a 256 "$@"'
const INSTALLER = 'https://antigravity.google/cli/install.sh'
const CHECKSUMS = 'https://api.github.com/repos/google-antigravity/antigravity-cli/releases/tags/'
const RELEASES = 'https://github.com/google-antigravity/antigravity-cli/releases/download/'

const ON_A_KEY: Partial<AgySetup> = { apiKey: 'made-up-key' }
const SIGNED_IN_ON_THE_WEB: Partial<AgySetup> = { signedInOnTheWeb: true }

let world: World
let home: string
let served: string
let list: TestedVersions
let tabsMade: number
let opened: AgySessions[]

const machineThere = machineWithOwnCopies({ command: 'agy', home: () => home })
const { inHome, linesOf, write, onItsPath, give, copies, theMachineIs, theLine, lastTouched } =
  machineThere
const theirLoginShell = theirLoginShellThere(machineThere)
const { theirProfileSays, theirLoginShellReads, sshdSetsForEveryShell } = theirLoginShell
const { listFor, aNewListSays } = ownCopyTestsOf({
  agent: 'agy',
  home: () => world.home,
  folderToFillIsIn: ''
})

beforeAll(() => machineThere.makeItsToolsAndPackage(app.getPath('userData')))

const theListNames = (version: string, ...takenBack: string[]): Promise<void> =>
  aNewListSays(list, { agy: good(...takenBack, version), bad: { agy: takenBack } })
const theListNamesNone = (): Promise<void> => aNewListSays(list, {})

const personsAgy = (): string => onItsPath('agy')
const personsSettings = (): string => inHome('.gemini', 'antigravity-cli', 'settings.json')
const copyOf = (version: string): string => copies(version, 'agy')
const thePersonHas = (version: string): void =>
  writeProgram(personsAgy(), standInAgy(home, version))
const koloftHas = (version: string): void =>
  writeProgram(copyOf(version), standInAgy(home, version))
const archive = (version: string, build: string): string => `${version}/agy_cli_${build}.tar.gz`

const sha256 = (file: string): string =>
  createHash('sha256').update(fs.readFileSync(file)).digest('hex')

const OTHER_FILES_OF_A_RELEASE = [
  'agy_cli_linux_arm64.tar.gz',
  'agy_cli_linux_x64.tar.gz',
  'agy_cli_mac_arm64.tar.gz',
  'agy_cli_mac_x64.tar.gz',
  'agy_cli_windows_arm64.zip',
  'agy_cli_windows_x64.zip'
]

// AGY§43
function googleReleases(
  version: string,
  {
    build = 'linux_x64',
    program = standInAgy(home, version),
    itsChecksumIs = (sum: string): string | null => `sha256:${sum}`,
    theOthersChecksumIs = (_sum: string): string => `sha256:${'0'.repeat(64)}`
  } = {}
): void {
  const unpacked = path.join(served, 'unpacked')
  writeProgram(path.join(unpacked, 'antigravity'), program)
  const file = path.join(served, archive(version, build))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  expect(spawnSync('tar', ['-czf', file, '-C', unpacked, 'antigravity']).status).toBe(0)
  const sum = sha256(file)
  write(
    path.join(served, version, 'release.json'),
    JSON.stringify(
      {
        url: `${CHECKSUMS}${version}`,
        tag_name: version,
        author: { login: 'made-up', id: 1 },
        assets: OTHER_FILES_OF_A_RELEASE.map((name, id) => ({
          url: `https://api.github.com/assets/${id}`,
          id,
          name,
          label: '',
          uploader: { login: 'made-up', id: 1, type: 'Bot' },
          content_type: 'application/gzip',
          state: 'uploaded',
          size: 1,
          digest: name === path.basename(file) ? itsChecksumIs(sum) : theOthersChecksumIs(sum),
          download_count: 1,
          browser_download_url: `${RELEASES}${version}/${name}`
        }))
      },
      null,
      2
    )
  )
}

beforeEach(async () => {
  world = makeWorld()
  home = path.join(world.home, 'machine')
  served = path.join(world.home, 'served')
  list = listFor(THIS_KOLOFT)
  tabsMade = 0
  opened = []
  theirLoginShell.isAPlainShThatIsNeverAsked()
  machineThere.setUp({
    beforeTheLine: `if [ "$url" = ${INSTALLER} ]; then
  printf '%s\\n' 'cp "$HOME/from-the-installer" "$HOME/.local/bin/agy"'
  exit 0
fi`,
    copiesTheFile: `case "$url" in
  ${CHECKSUMS}*) file="\${url#${CHECKSUMS}}/release.json" ;;
  ${RELEASES}*) file="\${url#${RELEASES}}" ;;
esac
cp "${served}/$file" "$out" 2>/dev/null || exit 22`
  })
  writeProgram(inHome('.koloft', 'node', 'bin', 'node'), '#!/bin/sh\necho v22.12.0\n')
  writeProgram(inHome('from-the-installer'), standInAgy(home, INSTALLER_BRINGS))
  write(personsSettings(), '{"verbosity":"high"}')
  write(inHome('.gemini', 'antigravity-cli', 'antigravity-oauth-token'), 'their own sign-in')
  write(inHome('.gemini', 'antigravity-cli', 'conversations', 'from-before.db'), '')
  googleReleases(LISTED)
  await theListNames(LISTED)
})

afterEach(async () => {
  await machineThere.everyDownloadIsOver()
  for (const sessions of opened) await sessions.stopAll()
  await world.gone()
})

interface TabThere {
  status: number | null
  onTheScreen: string
  ran?: string
  args: string[]
  env: Record<string, string>
  signIn: string[]
  conversations: string[]
  agyTypedInIt: string[]
  takesTheTokenFrom: string[]
  notices: string[]
}

async function tab(
  asked: Partial<CreateTabOptions> = {},
  account: Partial<AgySetup> = ON_A_KEY,
  run = (script: string) => machineThere.runOver(theirLoginShell.connection(), script)
): Promise<TabThere> {
  const tabId = `pty-t${++tabsMade}`
  const notices: string[] = []
  const sessions = agySessionsIn(world, recordingPty(tabId).pty, {
    ...account,
    testedVersions: list,
    error: (message) => message.includes(AGY_ON_THIS_MAC) || notices.push(message),
    machine: { run: theirLoginShell.run, ...theirLoginShell.says() }
  })
  opened.push(sessions)
  await sessions.launch({
    kind: 'agy',
    cwd: `ssh://${MACHINE}${inHome('project')}`,
    tabId,
    ...asked
  })
  const script = machineThere.scriptOfTheTab(world.userData, tabId)
  for (const name of ['ran', 'args-of-the-last', 'env-of-the-last'])
    fs.rmSync(inHome(name), { force: true })
  const { status, onTheScreen } = await run(script)
  await theirLoginShell.hasAnsweredEveryAsk()
  fs.cpSync(inHome('.koloft', 'hook-sessions'), path.join(world.home, 'mirror-hooks'), {
    recursive: true
  })
  sessions.mirrorPulled(MACHINE)
  const ran = linesOf('ran')
  expect(ran.length, onTheScreen).toBeLessThanOrEqual(1)
  const [asAFlag, args] = [true, false].map((isTheToken) =>
    linesOf('args-of-the-last').filter((arg) => arg.startsWith('--csrf_token=') === isTheToken)
  )
  const env = Object.fromEntries(
    linesOf('env-of-the-last').map((line) => {
      const [name] = line.split('=', 1)
      return [name, line.slice(name.length + 1)]
    })
  )
  return {
    status,
    onTheScreen,
    ran: ran[0],
    args,
    env,
    signIn: linesOf('sign-in-of-the-last'),
    conversations: linesOf('conversations-of-the-last'),
    agyTypedInIt: linesOf('agy-typed-inside'),
    takesTheTokenFrom: [
      ...asAFlag.map(() => 'the flag'),
      ...(env.ANTIGRAVITY_SERVER_CSRF_TOKEN ? ['the environment'] : [])
    ],
    notices
  }
}

const mayUpdateItself = ({ env }: TabThere): boolean => env.AGY_CLI_DISABLE_AUTO_UPDATE !== 'true'

const aNotice = (...inThisOrder: string[]): unknown =>
  expect.stringMatching(
    new RegExp(
      `^On ${MACHINE}: .*${inThisOrder.map((words) => words.replaceAll('.', '\\.')).join('.*')}`
    )
  )

it('the versions the cases call too old and old enough are that for the minimum in the code', () => {
  expect(isNewer(MIN_AGY_VERSION, TOO_OLD)).toBe(true)
  expect(isNewer(MIN_AGY_VERSION, OLDER)).toBe(false)
})

// ADR-0067
it('while the list names no version, a tab there runs the person’s own agy as before, though a copy is there: nothing is downloaded or read, and nothing is told', async () => {
  thePersonHas(OLDER)
  koloftHas(LISTED)
  await theListNamesNone()
  const there = await tab()
  expect(there).toMatchObject({ status: 0, ran: personsAgy(), notices: [] })
  expect(mayUpdateItself(there)).toBe(true)
  expect(there.onTheScreen).not.toMatch(/tested with|download/i)
  expect(linesOf('fetched')).toEqual([])
  expect(linesOf('settings-read-in')).toEqual([])
})

// ADR-0066
describe('once the list names a version', () => {
  it.each([
    { has: `${OLDER} of their own`, theirs: OLDER, account: ON_A_KEY, signsInWith: 'a key' },
    {
      has: `${NEWER} of their own`,
      theirs: NEWER,
      account: SIGNED_IN_ON_THE_WEB,
      signsInWith: 'a web sign-in'
    },
    { has: 'no agy at all', theirs: undefined, account: ON_A_KEY, signsInWith: 'a key' }
  ])(
    'the first tab on a machine whose person has $has puts it in Koloft’s own folder and runs it with its self-update off, in the same folder, with $signsInWith and the old conversations as before, and the next one downloads nothing; `agy` typed in the session or in the Workbench shell is what it was before, and ~/.gemini too',
    async ({ theirs, account }) => {
      let before: TabThere | undefined
      if (theirs) {
        thePersonHas(theirs)
        await theListNamesNone()
        before = await tab({}, account)
        await theListNames(LISTED)
      }
      const settingsBefore = fs.readFileSync(personsSettings(), 'utf8')
      const first = await tab({}, account)
      expect(linesOf('fetched')).toEqual([
        `${CHECKSUMS}${LISTED}`,
        `${RELEASES}${archive(LISTED, 'linux_x64')}`
      ])
      const second = await tab({}, account)
      const typed = theirs ?? expect.stringMatching(/agy: .*not found/)
      for (const there of [first, second]) {
        expect(there, there.onTheScreen).toMatchObject({ status: 0, ran: copyOf(LISTED) })
        expect(mayUpdateItself(there)).toBe(false)
        expect(there.args).toContain(`--gemini_dir=${inHome('.koloft', 'agy', 'work')}`)
        expect(there.conversations).toEqual(['from-before.db'])
        expect(there.env.GEMINI_API_KEY).toBe(account.apiKey)
        expect(there.signIn).toEqual(account.signedInOnTheWeb ? ['{"token":"web-sign-in"}'] : [])
        expect(there.agyTypedInIt).toEqual([typed])
        if (before) {
          const { args, signIn, conversations, agyTypedInIt } = before
          expect(there).toMatchObject({ args, signIn, conversations, agyTypedInIt })
        }
      }
      expect(linesOf('fetched')).toHaveLength(2)
      expect(fs.readdirSync(copies(LISTED)).filter((name) => !name.startsWith('told-'))).toEqual([
        'agy'
      ])
      expect(await machineThere.versionTypedInTheWorkbenchShell()).toEqual(
        theirs ?? 'agy: not found'
      )
      if (theirs) expect(fs.readFileSync(personsAgy(), 'utf8')).toBe(standInAgy(home, theirs))
      else expect(fs.existsSync(personsAgy())).toBe(false)
      expect(fs.readFileSync(personsSettings(), 'utf8')).toBe(settingsBefore)
      expect(
        fs.readFileSync(inHome('.gemini', 'antigravity-cli', 'antigravity-oauth-token'), 'utf8')
      ).toBe('their own sign-in')
    }
  )

  it('the person’s own runs, updating itself as before, and nothing is downloaded, when it is exactly that version', async () => {
    thePersonHas(LISTED)
    const there = await tab()
    expect(there).toMatchObject({ status: 0, ran: personsAgy(), notices: [] })
    expect(mayUpdateItself(there)).toBe(true)
    expect(linesOf('fetched')).toEqual([])
  })

  it('a tab on an ARM machine gets the build made for it', async () => {
    theMachineIs('Linux', 'aarch64')
    googleReleases(LISTED, { build: 'linux_arm64' })
    expect(await tab()).toMatchObject({ status: 0, ran: copyOf(LISTED), notices: [] })
    expect(linesOf('fetched').at(-1)).toBe(`${RELEASES}${archive(LISTED, 'linux_arm64')}`)
  })
})

// AGY§43
describe('a version that cannot be put there', () => {
  it.each<{ fault: string; because: string; given: () => void; asksFor?: string }>([
    {
      fault: 'GitHub refusing to give the checksum, as it does when asked too often,',
      because: 'checksum',
      given: () => theLine.does(`case "$url" in ${CHECKSUMS}*) exit 22 ;; esac`)
    },
    {
      fault: 'a line that breaks off half-way',
      because: 'download from github.com failed',
      given: () => theLine.does('case "$url" in *.tar.gz) echo half > "$out"; exit 18 ;; esac')
    },
    {
      fault: 'a download that is not what its checksum says',
      because: 'does not match the checksum',
      given: () => fs.appendFileSync(path.join(served, archive(LISTED, 'linux_x64')), 'changed')
    },
    {
      fault: 'a release that gives no checksum for its file, though the next file’s would fit,',
      because: 'checksum',
      given: () =>
        googleReleases(LISTED, {
          itsChecksumIs: () => null,
          theOthersChecksumIs: (sum) => `sha256:${sum}`
        })
    },
    {
      fault: 'an archive that cannot be unpacked',
      because: 'could not be unpacked',
      given: () => give('tar', 'exit 1')
    },
    {
      fault: 'musl there, which Google makes no build for,',
      because: 'Google makes none for its kind of computer',
      given: () => give('ldd', 'echo "libc.musl => /lib/ld-musl.so.1"')
    },
    {
      fault: 'a Mac there and a program Google did not sign',
      because: 'not signed by Google',
      given: () => {
        theMachineIs('Darwin', 'arm64')
        googleReleases(LISTED, { build: 'mac_arm64' })
      },
      asksFor: 'mac_arm64'
    },
    {
      fault: 'a Mac there, whose own sha256sum lets a line with no sum pass, and no checksum given',
      because: 'checksum',
      given: () => {
        theMachineIs('Darwin', 'arm64')
        give('sha256sum', SUM_TOOL_OF_A_MAC_THAT_LETS_A_LINE_WITH_NO_SUM_PASS)
        googleReleases(LISTED, { build: 'mac_arm64', itsChecksumIs: () => null })
      }
    }
  ])(
    'as with $fault does not stop a tab: it opens on the person’s own, a notice in Koloft names the machine, both versions and why, and no half copy is left',
    async ({ given, because, asksFor }) => {
      thePersonHas(OLDER)
      given()
      const there = await tab()
      expect(there, there.onTheScreen).toMatchObject({ status: 0, ran: personsAgy() })
      expect(there.notices).toEqual([aNotice(OLDER, LISTED, because)])
      expect(mayUpdateItself(there)).toBe(true)
      expect(machineThere.foldersOfCopies()).toEqual([])
      if (asksFor) expect(linesOf('fetched').at(-1)).toBe(`${RELEASES}${archive(LISTED, asksFor)}`)
    }
  )

  it.each([
    {
      there: 'the person’s own is below the minimum, which is then updated as before',
      given: () => {
        thePersonHas(TOO_OLD)
        writeProgram(inHome('update-brings'), standInAgy(home, OLDER))
      },
      takesTheTokenFrom: ['the flag']
    },
    {
      there: 'there is no agy at all but a copy below the minimum: agy is installed as before',
      given: () => koloftHas(TOO_OLD),
      takesTheTokenFrom: ['the environment']
    }
  ])('does not stop a tab either when $there', async ({ given, takesTheTokenFrom }) => {
    given()
    theLine.does('exit 6')
    expect(await tab()).toMatchObject({
      status: 0,
      ran: personsAgy(),
      notices: [aNotice(LISTED)],
      takesTheTokenFrom
    })
  })
})

it('a version the list took back no longer runs in a new tab, though its copy is there: when the one now listed cannot be had, an older good copy runs, and never one below the minimum', async () => {
  for (const version of [TOO_OLD, OLDER, LISTED]) koloftHas(version)
  expect((await tab()).ran).toBe(copyOf(LISTED))
  await theListNames(NEXT, LISTED)
  theLine.does('exit 6')
  expect(await tab()).toMatchObject({
    status: 0,
    ran: copyOf(OLDER),
    notices: [aNotice(OLDER, NEXT)]
  })
  fs.rmSync(copies(OLDER), { recursive: true })
  thePersonHas(NEWER)
  expect((await tab()).ran).toBe(personsAgy())
})

it('a copy nobody used for a day goes when a tab starts', async () => {
  thePersonHas(LISTED)
  koloftHas(OLDER)
  koloftHas(NEXT)
  lastTouched(copies(OLDER), A_DAY_MIN + 5)
  await tab()
  expect(fs.readdirSync(copies())).toEqual([NEXT])
})

// AGY§43
describe('a person’s own agy there, newer than the listed version', () => {
  beforeEach(() => thePersonHas(NEWER))

  it('is spoken of once per listed version, in the first tab the person opens, and not in the butler, a scheduled run or a session another one started before it', async () => {
    koloftHas(LISTED)
    koloftHas(NEXT)
    const notThePersons: Partial<CreateTabOptions>[] = [
      { conductor: true },
      { scheduled: true },
      { ownerWords: 'fix it' }
    ]
    for (const asked of notThePersons)
      expect(await tab(asked)).toMatchObject({ ran: copyOf(LISTED), notices: [] })
    expect(await tab()).toMatchObject({
      ran: copyOf(LISTED),
      notices: [aNotice(LISTED, NEWER, 'new')]
    })
    expect((await tab()).notices).toEqual([])
    await theListNames(NEXT)
    expect(await tab()).toMatchObject({ ran: copyOf(NEXT), notices: [aNotice(NEXT, NEWER, 'new')] })
  })

  it.each([
    {
      unread: 'the person’s settings',
      given: () => write(personsSettings(), `{"verbosity":"${ONLY_A_NEWER_AGY_KNOWS_IT}"}`)
    },
    {
      unread: 'any settings, as its look at them fails',
      given: () => write(inHome('look-first'), 'exit 1')
    }
  ])(
    'runs when the copy cannot read $unread, and each such tab says which versions there are and why; the look changes nothing there and leaves nothing behind',
    async ({ given }) => {
      koloftHas(LISTED)
      given()
      const settingsBefore = fs.readFileSync(personsSettings(), 'utf8')
      for (let tabs = 0; tabs < 2; tabs++) {
        const there = await tab()
        expect(there).toMatchObject({
          status: 0,
          ran: personsAgy(),
          notices: [aNotice('your own', NEWER, LISTED, 'settings')]
        })
        expect(mayUpdateItself(there)).toBe(true)
      }
      expect(fs.readFileSync(personsSettings(), 'utf8')).toBe(settingsBefore)
      const lookedIn = linesOf('settings-read-in')
      expect(lookedIn).toHaveLength(2)
      for (const folder of lookedIn) {
        expect(folder).not.toContain(home)
        expect(fs.existsSync(folder)).toBe(false)
      }
      expect(new Set(linesOf('updates-while-reading'))).toEqual(new Set(['true']))
    }
  )

  it.each([
    { signedIn: 'with a key', account: ON_A_KEY, liesIn: ['.gemini'], place: '~/.gemini' },
    {
      signedIn: 'on the web',
      account: SIGNED_IN_ON_THE_WEB,
      liesIn: ['.gemini'],
      place: '~/.gemini'
    },
    {
      signedIn: 'with a key',
      account: ON_A_KEY,
      liesIn: ['.koloft', 'agy', 'work'],
      place: 'the account’s own folder, where an older Koloft left it'
    }
  ])(
    'gives way to the copy on an account signed in $signedIn when the settings name a color theme the person made, which lies in $place, and is theirs to use from then on too',
    async ({ account, liesIn }) => {
      koloftHas(LISTED)
      write(inHome(...liesIn, 'antigravity-cli', 'themes', 'mine.json'), '{}')
      write(personsSettings(), '{"colorScheme":"mine"}')
      expect(await tab({}, account)).toMatchObject({ status: 0, ran: copyOf(LISTED) })
      const theirThemes = inHome('.gemini', 'antigravity-cli', 'themes')
      expect(fs.readFileSync(path.join(theirThemes, 'mine.json'), 'utf8')).toBe('{}')
    }
  )

  it('gives way to the copy too when the person’s themes and a folder of them are read-only, as a dotfile manager leaves them: the tab asks nothing before it opens, leaves nothing of its look behind, and they stay read-only', async () => {
    koloftHas(LISTED)
    const themes = inHome('.gemini', 'antigravity-cli', 'themes')
    const [mine, more] = ['mine.json', 'more'].map((name) => path.join(themes, name))
    const other = path.join(more, 'other.json')
    for (const file of [mine, other]) write(file, '{}')
    write(personsSettings(), '{"colorScheme":"mine"}')
    const modes = (): number[] => [mine, other, more].map((file) => fs.statSync(file).mode & 0o777)
    const readOnly = [0o444, 0o444, 0o555]
    ;[mine, other, more].forEach((file, i) => fs.chmodSync(file, readOnly[i]))
    const there = await tab({}, ON_A_KEY, machineThere.runAtATerminal)
    const modesAfter = modes()
    fs.chmodSync(more, 0o755)
    expect(there).toMatchObject({ status: 0, ran: copyOf(LISTED) })
    expect(there.onTheScreen).not.toMatch(/override|remove|\?/)
    const lookedIn = linesOf('settings-read-in')
    expect(lookedIn).toHaveLength(1)
    expect(fs.existsSync(lookedIn[0])).toBe(false)
    expect(modesAfter).toEqual(readOnly)
  })
})

// AGY§3 PLATFORM§33
describe('the update switch in the shell profile there', () => {
  it.each([
    { shell: 'zsh', file: '.zshrc', given: () => '/bin/zsh' },
    { shell: 'sh', file: '.profile', given: () => '/bin/sh' },
    theirLoginShell.aBashWhoseProfileLoadsItsBashrc,
    theirLoginShell.aFishThatReadsItsFileForEveryCommand
  ])(
    'taken out while Koloft is open, and set again, is followed by the person’s own agy in the very next tab, new, resumed or scheduled, though the older tabs there are still open, when the file is $file of $shell',
    async ({ file, given }) => {
      const switchInEachKindOfTab = async (): Promise<(string | undefined)[]> => {
        const switches: (string | undefined)[] = []
        for (const asked of [
          {},
          { resumeSessionId: agySessionKey(randomUUID(), MACHINE) },
          { scheduled: true }
        ]) {
          const there = await tab(asked)
          expect(there, there.onTheScreen).toMatchObject({ status: 0, ran: personsAgy() })
          switches.push(there.env.AGY_CLI_DISABLE_AUTO_UPDATE)
        }
        return switches
      }
      thePersonHas(OLDER)
      await theListNamesNone()
      machineThere.olderTabsStayOpen()
      theirLoginShellReads(given(), file, 'export AGY_CLI_DISABLE_AUTO_UPDATE=true')
      expect(await switchInEachKindOfTab()).toEqual(['true', 'true', 'true'])
      theirProfileSays(file)
      expect(await switchInEachKindOfTab()).toEqual([undefined, undefined, undefined])
      theirProfileSays(file, 'export AGY_CLI_DISABLE_AUTO_UPDATE=1')
      expect(await switchInEachKindOfTab()).toEqual(['1', '1', '1'])
    }
  )

  it('reaches the person’s own agy with the very value they gave, as agy judges it, and nothing else of their login shell does, not even a switch of Claude Code', async () => {
    thePersonHas(LISTED)
    theirLoginShellReads(
      '/bin/zsh',
      '.zshrc',
      'export AGY_CLI_DISABLE_AUTO_UPDATE="As They Like" DISABLE_AUTOUPDATER=1'
    )
    const { ran, env } = await tab()
    expect(ran).toBe(personsAgy())
    expect(env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('As They Like')
    expect(env).not.toHaveProperty('DISABLE_AUTOUPDATER')
    expect(env).not.toHaveProperty('A_KEY_OF_THEIR_SHELL')
  })

  it('is out of the tab of the person’s own agy when sshd sets it for every shell and their .zshrc takes it out, as in their own terminal; a switch of Claude Code taken out there stays, and the key of the account is there', async () => {
    thePersonHas(LISTED)
    sshdSetsForEveryShell('AGY_CLI_DISABLE_AUTO_UPDATE', 'true')
    sshdSetsForEveryShell('DISABLE_AUTOUPDATER', '1')
    theirLoginShellReads(
      '/bin/zsh',
      '.zshrc',
      'unset AGY_CLI_DISABLE_AUTO_UPDATE DISABLE_AUTOUPDATER'
    )
    const { ran, env } = await tab()
    expect(ran).toBe(personsAgy())
    expect(env).not.toHaveProperty('AGY_CLI_DISABLE_AUTO_UPDATE')
    expect(env).toMatchObject({ DISABLE_AUTOUPDATER: '1', GEMINI_API_KEY: ON_A_KEY.apiKey })
  })

  it.each(['export AGY_CLI_DISABLE_AUTO_UPDATE=false', 'unset AGY_CLI_DISABLE_AUTO_UPDATE'])(
    'never lets Koloft’s own copy update itself, whatever it says, as with `%s`',
    async (line) => {
      koloftHas(LISTED)
      sshdSetsForEveryShell('AGY_CLI_DISABLE_AUTO_UPDATE', 'true')
      theirLoginShellReads('/bin/zsh', '.zshrc', line)
      const there = await tab()
      expect(there.ran).toBe(copyOf(LISTED))
      expect(mayUpdateItself(there)).toBe(false)
    }
  )
})

// AGY§16
describe('the token of Koloft’s channel to agy', () => {
  it('goes to the program each tab runs the way that version takes it, whichever ran in the tab before', async () => {
    thePersonHas(LAST_THAT_TAKES_THE_TOKEN_ONLY_AS_A_FLAG)
    koloftHas(LISTED)
    await theListNamesNone()
    const onTheirs = { ran: personsAgy(), takesTheTokenFrom: ['the flag'] }
    expect(await tab()).toMatchObject(onTheirs)
    await theListNames(LISTED)
    expect(await tab()).toMatchObject({
      ran: copyOf(LISTED),
      takesTheTokenFrom: ['the environment']
    })
    theLine.does('exit 6')
    await theListNames(NEXT, LISTED)
    expect(await tab()).toMatchObject(onTheirs)
  })

  it.each([
    { before: 'nothing yet', given: () => {} },
    {
      before: 'an older one of theirs, updated since,',
      given: async () => {
        thePersonHas(LAST_THAT_TAKES_THE_TOKEN_ONLY_AS_A_FLAG)
        await theListNamesNone()
        await tab()
        await theListNames(LISTED)
      }
    }
  ])(
    'goes to the person’s newer one through the environment, never in its command line, which other users there can read, when the copy cannot read their settings and $before ran there before',
    async ({ given }) => {
      await given()
      thePersonHas(NEWER)
      koloftHas(LISTED)
      write(personsSettings(), `{"verbosity":"${ONLY_A_NEWER_AGY_KNOWS_IT}"}`)
      expect(await tab()).toMatchObject({
        ran: personsAgy(),
        takesTheTokenFrom: ['the environment']
      })
    }
  )
})
