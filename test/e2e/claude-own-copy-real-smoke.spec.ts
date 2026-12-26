import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { seedSettings, type E2EEnv } from './helpers/env'
import { portFreeOnTheMac } from './helpers/fixtureServer'
import { listMade, startListServer } from './helpers/agentVersionList'
import {
  claudeTypedInTheWorkbenchShellIs,
  folderKoloftsClaudeRunsFrom,
  koloftReadsItsListFrom,
  koloftsCopyIs
} from './helpers/ownCopy'
import {
  openMenu,
  sessionInRow,
  startSessionIn,
  terminalText,
  waitBooted,
  wsRows
} from './helpers/p1'
import {
  A_REAL_MODEL_TURN_MS,
  HAVE_REAL_CLAUDE,
  REAL_CLAUDE,
  ask,
  claudeTranscript,
  everyClaudeTranscript,
  keepTheScreenAndWhatClaudeDid,
  signInToRealClaude
} from './helpers/realClaude'
import {
  WAYS_CLAUDE_CODE_ASKS_FOR_SEVERAL,
  claudeTellsWhatItAsksFor,
  eachAnswerReachesTheAskTheRowNames,
  filesToReadIn,
  roundsMs,
  signClaudeInToAStandInModel,
  startModelAskingSeveralAtOnce
} from './helpers/severalAsks'
import { claudeLastRepliesOfEndedTurnsIn } from './helpers/workbench'
import { isNewer } from '../../src/main/releaseNotes'
import { TESTED_CLAUDE_VERSION } from '../../src/agents/claude/main/claudeMinimum'

const whereItReallyIs = (program: string): string =>
  fs.existsSync(program) ? fs.realpathSync(program) : ''
const isInItsApp = (program: string): boolean =>
  program.endsWith('/claude.app/Contents/MacOS/claude')

const UNDER_TEST = whereItReallyIs(REAL_CLAUDE)
const THEIRS = whereItReallyIs(process.env.KOLOFT_SMOKE_CLAUDE_THEIRS ?? '')
const HAVE_REAL_CLAUDES = HAVE_REAL_CLAUDE && isInItsApp(UNDER_TEST) && isInItsApp(THEIRS)
const NEEDS_REAL_CLAUDES =
  'set KOLOFT_SMOKE_CLAUDE (absolute path of the real program under test, at claude.app/Contents/MacOS/claude, or of a link to it), KOLOFT_SMOKE_CLAUDE_THEIRS (the same of another version, to be the person’s own) and KOLOFT_SMOKE_OAUTH_TOKEN or KOLOFT_SMOKE_ACCOUNT (the account of the test-only Keychain entry test-koloft-claude-oauth)'

const NO_RETRY_SINCE_EVERY_RUN_SPENDS_REAL_MONEY = 0
test.describe.configure({ retries: NO_RETRY_SINCE_EVERY_RUN_SPENDS_REAL_MONEY })

const SWITCHES_OF_THE_SHELL_THAT_STARTED_THE_RUN = [
  'DISABLE_AUTOUPDATER',
  'DISABLE_UPDATES',
  'FORCE_AUTOUPDATE_PLUGINS'
]

function versionOf(program: string, env: E2EEnv): string {
  const said = execFileSync(program, ['--version'], {
    env: { HOME: env.home, PATH: '/usr/bin:/bin' },
    encoding: 'utf8'
  })
  return /^\d+\.\d+\.\d+/.exec(said)![0]
}

function putItsAppIn(folder: string, program: string): void {
  const app = path.resolve(program, '../../..')
  fs.cpSync(app, path.join(folder, 'claude.app'), {
    recursive: true,
    verbatimSymlinks: true,
    preserveTimestamps: true,
    mode: fs.constants.COPYFILE_FICLONE
  })
}

const versionsFolder = (env: E2EEnv): string => path.join(env.home, '.local/share/claude/versions')
const theirCommand = (env: E2EEnv): string => path.join(env.home, '.local/bin/claude')

// CC§10
function installTheirsAsTheMakersInstallerDoes(env: E2EEnv, version: string): void {
  const bundle = path.join('bundles', version)
  putItsAppIn(path.join(versionsFolder(env), bundle), THEIRS)
  const named = path.join(versionsFolder(env), version)
  fs.symlinkSync(path.join(bundle, 'claude.app/Contents/MacOS/claude'), named)
  fs.mkdirSync(path.dirname(theirCommand(env)), { recursive: true })
  fs.symlinkSync(named, theirCommand(env))
  fs.rmSync(path.join(env.fakeBin, 'claude'))
  delete env.launchEnv.KOLOFT_CLAUDE_CMD
  env.launchEnv.SHELL = '/bin/zsh'
  fs.writeFileSync(
    path.join(env.home, '.zprofile'),
    `export PATH="${path.dirname(theirCommand(env))}:${env.fakeBin}:$PATH"\n`
  )
}

function everyFileOfTheirInstall(env: E2EEnv): string[] {
  const described = (file: string): string => {
    const found = fs.lstatSync(file)
    const { ino, size, mode, mtimeMs } = found
    const target = found.isSymbolicLink() ? ` -> ${fs.readlinkSync(file)}` : ''
    return `${path.relative(env.home, file)}${target} ${ino} ${size} ${mode} ${mtimeMs}`
  }
  return [path.dirname(theirCommand(env)), versionsFolder(env)].flatMap((folder) => [
    described(folder),
    ...fs
      .readdirSync(folder, { recursive: true, encoding: 'utf8' })
      .sort()
      .map((file) => described(path.join(folder, file)))
  ])
}

const processes = (env: E2EEnv, column: 'comm' | 'args'): string[] =>
  execFileSync('ps', ['-axww', '-o', `${column}=`], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.startsWith(env.home))

const claudesRunning = (env: E2EEnv): string[] => [
  ...new Set(processes(env, 'comm').filter((program) => path.basename(program) === 'claude'))
]

interface BesideTheirs {
  theirs: string
  copy: string
  start(): Promise<{ app: ElectronApplication; page: Page }>
}

async function withTheVersionUnderTestAsKoloftsCopy(
  env: E2EEnv,
  body: (s: BesideTheirs) => Promise<void>
): Promise<void> {
  const version = versionOf(UNDER_TEST, env)
  const theirs = versionOf(THEIRS, env)
  expect(theirs, 'KOLOFT_SMOKE_CLAUDE_THEIRS is another version').not.toBe(version)

  signInToRealClaude(env, [env.workspaces.a])
  for (const name of SWITCHES_OF_THE_SHELL_THAT_STARTED_THE_RUN) delete env.launchEnv[name]
  fs.writeFileSync(
    path.join(env.home, '.claude/settings.json'),
    JSON.stringify({ permissions: { defaultMode: 'default' } })
  )
  seedSettings(env, {
    hintsOff: true,
    skipPermissions: false,
    sessionsAskWhatIsNext: false,
    koloftPicks: { claude: { effort: 'low' } }
  })
  installTheirsAsTheMakersInstallerDoes(env, theirs)
  const theirInstall = everyFileOfTheirInstall(env)

  const copy = path.join(folderKoloftsClaudeRunsFrom(env, version), 'claude')
  putItsAppIn(path.resolve(copy, '../../../..'), UNDER_TEST)
  const server = await startListServer()
  const builtInOneThatWouldGoFirst = [TESTED_CLAUDE_VERSION].filter((v) => isNewer(v, version))
  server.serves(
    listMade(Date.now(), {
      claude: [{ version, koloft: '0.1.0' }],
      bad: { claude: builtInOneThatWouldGoFirst }
    })
  )
  koloftReadsItsListFrom(server, env)

  const apps: ElectronApplication[] = []
  const start: BesideTheirs['start'] = async () => {
    const app = await launchApp(env)
    apps.push(app)
    const page = await app.firstWindow()
    await waitBooted(page)
    await koloftsCopyIs(page, 'claude', version)
    return { app, page }
  }
  try {
    await body({ theirs, copy, start })
  } catch (e) {
    const page = apps.at(-1)?.windows()[0]
    if (page) await keepTheScreenAndWhatClaudeDid(page, env)
    throw e
  } finally {
    for (const app of apps) await quitAndClose(app)
    await server.stop()
  }
  expect(everyFileOfTheirInstall(env), 'the person’s own install').toEqual(theirInstall)
  expect(versionOf(theirCommand(env), env)).toBe(theirs)
}

const itsRowIsReady = (row: Locator): Promise<void> =>
  expect(row).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 90_000 })

async function startClaude(page: Page): Promise<Locator> {
  await startSessionIn(page, 'ws-a')
  const row = wsRows(page, 'ws-a')
  await itsRowIsReady(row)
  return row
}

async function theTabOfThisRowShows(page: Page, row: Locator, words: RegExp): Promise<void> {
  const tabId = (await row.getAttribute('data-tab-id'))!
  await expect.poll(() => terminalText(page, tabId), { timeout: 30_000 }).toMatch(words)
}

function whatTheRunningCopySaysOfItsUpdates(env: E2EEnv, copy: string): string {
  const line = processes(env, 'args').find((args) => args.startsWith(`${copy} `))!
  const settingsKoloftGaveTheTab = /--settings (\S+)/.exec(line)![1]
  const said = execFileSync(copy, ['--settings', settingsKoloftGaveTheTab, 'doctor'], {
    env: { HOME: env.home, PATH: '/bin' },
    cwd: env.workspaces.a,
    encoding: 'utf8'
  })
  return /^Auto-updates: .*$/m.exec(said)?.[0] ?? said
}

const repliesIn = async (env: E2EEnv, page: Page, row: Locator): Promise<string[]> =>
  claudeLastRepliesOfEndedTurnsIn(claudeTranscript(env, (await sessionInRow(page, row)) ?? ''))

// CC§14
const YES_IN_THE_BOX_THAT_ASKS = /1\.\s*Yes/
const A_BOX_JUST_DRAWN_TAKES_NO_KEY_FOR_LESS_THAN_MS = 1_000

const PARROT = 'Zanzibar58'
const TELL_AND_ASK = `My parrot is called ${PARROT}. What is 4110 plus 707? Reply with only the number.`
const THE_SUM = /4,?817/
const ASK_WHAT_WAS_TOLD = 'What is my parrot called? Reply with only its name.'

// ADR-0066 ADR-0067 CC§44
test.describe('a real Claude Code as Koloft’s own copy, beside another version of the person’s own: opt-in cases', () => {
  test('a new tab runs the listed real Claude Code from Koloft’s folder, told not to update itself, while claude typed in a Workbench shell is the person’s own and their install stays as it was; it asks the model nothing', async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CLAUDES, NEEDS_REAL_CLAUDES)
    test.setTimeout(240_000)
    await withTheVersionUnderTestAsKoloftsCopy(env, async ({ theirs, copy, start }) => {
      const { app, page } = await start()
      await startClaude(page)
      expect(claudesRunning(env)).toEqual([copy])
      expect(whatTheRunningCopySaysOfItsUpdates(env, copy)).toContain('Auto-updates: disabled')
      await claudeTypedInTheWorkbenchShellIs(app, page, theirs)
    })
  })

  test('a command the real Claude Code of Koloft’s own copy wants to run waits: its row asks for approval, and the command runs only after the person says yes; it spends real money', async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CLAUDES, NEEDS_REAL_CLAUDES)
    test.setTimeout(A_REAL_MODEL_TURN_MS + 180_000)
    await withTheVersionUnderTestAsKoloftsCopy(env, async ({ copy, start }) => {
      const made = path.join(env.workspaces.a, 'made-after-the-yes.txt')
      const { page } = await start()
      const row = await startClaude(page)
      await ask(
        page,
        row,
        `Run exactly this one shell command, once: touch ${path.basename(made)} . Then reply with only the word ok.`
      )
      await expect(row).toHaveClass(/\bst-approval\b/, { timeout: A_REAL_MODEL_TURN_MS })
      await theTabOfThisRowShows(page, row, YES_IN_THE_BOX_THAT_ASKS)
      await page.waitForTimeout(A_BOX_JUST_DRAWN_TAKES_NO_KEY_FOR_LESS_THAN_MS)
      expect(fs.existsSync(made)).toBe(false)
      expect(claudesRunning(env)).toEqual([copy])

      await page.keyboard.press('1')
      await expect.poll(() => fs.existsSync(made), { timeout: 30_000 }).toBe(true)
      await expect(row).not.toHaveClass(/\bst-approval\b/, { timeout: 30_000 })
    })
  })

  test('the real Claude Code of Koloft’s own copy answers a message, and once its tab was closed and Koloft started again the session goes on in the same conversation, on the copy; it spends real money', async ({
    env
  }) => {
    test.skip(!HAVE_REAL_CLAUDES, NEEDS_REAL_CLAUDES)
    test.setTimeout(2 * A_REAL_MODEL_TURN_MS + 240_000)
    await withTheVersionUnderTestAsKoloftsCopy(env, async ({ copy, start }) => {
      const first = await start()
      const row = await startClaude(first.page)
      await ask(first.page, row, TELL_AND_ASK)
      await expect
        .poll(() => repliesIn(env, first.page, row), { timeout: A_REAL_MODEL_TURN_MS })
        .toEqual([expect.stringMatching(THE_SUM)])
      await theTabOfThisRowShows(first.page, row, THE_SUM)
      const session = await sessionInRow(first.page, row)
      await itsRowIsReady(row)

      await openMenu(first.page, row)
      await first.page.locator('.menu .mi', { hasText: /^Close$/ }).click()
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await quitAndClose(first.app)
      await expect.poll(() => claudesRunning(env), { timeout: 30_000 }).toEqual([])

      const { page } = await start()
      const again = wsRows(page, 'ws-a')
      await expect(again).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await again.click()
      await itsRowIsReady(again)
      expect(claudesRunning(env)).toEqual([copy])
      expect(await sessionInRow(page, again)).toBe(session)
      await theTabOfThisRowShows(page, again, THE_SUM)
      await ask(page, again, ASK_WHAT_WAS_TOLD)
      await expect
        .poll(async () => (await repliesIn(env, page, again)).slice(1), {
          timeout: A_REAL_MODEL_TURN_MS
        })
        .toEqual([expect.stringContaining(PARROT)])
    })
  })
})

const NEEDS_A_REAL_CLAUDE_WITHOUT_AN_ACCOUNT =
  'set KOLOFT_SMOKE_CLAUDE (absolute path of a real claude binary); it needs no account'

// CC§14 CC§44
function setUpARealClaudeWithAStandInModel(env: E2EEnv, port: number, outside: string): void {
  env.launchEnv.DISABLE_AUTOUPDATER = '1'
  fs.writeFileSync(
    path.join(env.home, '.claude.json'),
    JSON.stringify({
      hasCompletedOnboarding: true,
      hasSeenAutoDefaultNudge: true,
      projects: { [env.workspaces.a]: { hasTrustDialogAccepted: true } }
    })
  )
  fs.writeFileSync(
    path.join(env.home, '.claude/settings.json'),
    JSON.stringify({
      permissions: { defaultMode: 'default' },
      hooks: claudeTellsWhatItAsksFor(outside),
      disableDeepLinkRegistration: 'disable'
    })
  )
  signClaudeInToAStandInModel(env, port)
}

function fromNowOnATabRunsTheRealClaude(env: E2EEnv): void {
  const command = path.join(env.fakeBin, 'claude')
  fs.rmSync(command)
  fs.symlinkSync(REAL_CLAUDE, command)
}

test.describe('a real Claude Code on this Mac that asks for several things in one reply: opt-in cases; a stand-in model answers it, so they spend nothing', () => {
  for (const way of WAYS_CLAUDE_CODE_ASKS_FOR_SEVERAL)
    test(`a real Claude Code asks at once for ${way.asksFor}: each yes or no from another session reaches the one its row names, then the row names the next, and nothing runs without a yes`, async ({
      env
    }) => {
      test.skip(!fs.existsSync(REAL_CLAUDE), NEEDS_A_REAL_CLAUDE_WITHOUT_AN_ACCOUNT)
      test.setTimeout(roundsMs(way))
      const port = await portFreeOnTheMac()
      const outside = filesToReadIn(env)
      setUpARealClaudeWithAStandInModel(env, port, outside)
      const model = startModelAskingSeveralAtOnce(port, outside)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startSessionIn(page, 'ws-b')
        fromNowOnATabRunsTheRealClaude(env)
        const row = await startClaude(page)
        await eachAnswerReachesTheAskTheRowNames(
          {
            page,
            tabId: (await row.getAttribute('data-tab-id'))!,
            sessionId: (await sessionInRow(page, row))!,
            answeringTab: (await wsRows(page, 'ws-b').getAttribute('data-tab-id'))!,
            filesOutside: () => fs.readdirSync(outside),
            transcripts: () => everyClaudeTranscript(env)
          },
          way
        )
      } finally {
        await quitAndClose(app)
        model.kill()
      }
    })
})
