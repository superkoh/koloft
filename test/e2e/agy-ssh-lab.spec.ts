import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import {
  test,
  expect,
  expectNoToastAtAnyMomentOfAWindow,
  launchApp,
  quitAndClose
} from './helpers/app'
import {
  E2E_AGY_ACCOUNT,
  E2E_AGY_ACCOUNT_KEY,
  addAgyAccount,
  installAgy,
  readsTheModelList,
  seedSettings,
  seededAccount,
  signInAgyWithGoogle,
  type AgyCall,
  type E2EEnv
} from './helpers/env'
import { listMade, startListServer } from './helpers/agentVersionList'
import { koloftReadsItsListFrom } from './helpers/ownCopy'
import { defaultControlDir } from '../../src/main/remote/ssh'
import { BROWSER } from './helpers/browser'
import { hostResolverSwitch, startEchoServer } from './helpers/fixtureServer'
import { boundRemoteSession, itsFirstTurnHasEndedOnItsRow } from './helpers/remote'
import { koloftInSession } from './helpers/remoteTab'
import { aClaudeTabToSendFrom } from './helpers/agyUnread'
import { realAgysAsksOfOneReplyAreAnsweredOneByOne } from './helpers/agyAsksAtOnce'
import { koloftOpensAgainWithNoTabToTakeBack } from './helpers/restartTabs'
import {
  addWorkspace,
  centerTerm,
  chooseBackend,
  forceCloseItsOneRowWithNoTab,
  machineAndItsOneRowShown,
  newSessionInWith,
  ONE_SESSION_WILL_BE_CLOSED,
  openWorktreeSession,
  removeWorkspaceConfirming,
  runIn,
  sendShortcut,
  startSessionIn,
  terminalText,
  termIds,
  waitBooted,
  worktreeDialog,
  wsGroup,
  wsMenuTexts,
  wsRows
} from './helpers/p1'
import {
  DELETE_DOOMED,
  KOLOFTS_GH_ON_A_MACHINE,
  TOLD_NOT_TO_RETRY_OR_GO_AROUND,
  ownerDeclinesDeletingDoomed
} from './helpers/writeAsks'
import {
  FAKE_GEMINI_PORT,
  OLD_SESSIONS_ON_TARGET,
  agyTrustsTheProjectAndFindsKoloftsNode,
  dockerAvailable,
  everyLoginOnTargetGets,
  freezeMachine,
  giveTargetOldSessionsThatTakeManyCopies,
  installCurlOnTarget,
  installCurlThatNeverAnswersOnTarget,
  installLabSsh,
  installOnTarget,
  installRecordingGhOnTarget,
  oldSessionsCopiedFromTarget,
  onlyThisAgyDownloadsOnTarget,
  remoteKeyFor,
  runOnTarget,
  runOnTargetAsRoot,
  startFakeGeminiOnTarget,
  startSshLab,
  stopSshLab,
  thawMachine,
  type LabAlias,
  type SshLab
} from './helpers/docker'

const BACKGROUND_CONNECT_MS = 45_000
const AGY_DRAWS_ITS_PROMPT_MS = 90_000
const AGY_STARTS_AFTER_ITS_DOWNLOAD_AND_THE_LOOK_AT_THE_SETTINGS_MS = 120_000
const A_FIRST_AGY_AND_GH_DOWNLOAD_ON_THE_MACHINE_MS = 300_000
const A_TURN_THROUGH_THE_MIRROR_MS = 60_000
const A_FEW_SYNC_ROUNDS_THAT_EACH_RUN_OUT_OF_TIME_MS = 45_000
const TURN_LONGER_THAN_A_MIRROR_PULL_MS = 5000
const A_PLAYWRIGHT_CLI_FETCH_AND_OPEN_MS = 120_000
const LAB_PAGE_HOST_THAT_IS_NOT_THE_MAC = 'lab-page.test'
const SSH_GIVES_UP_A_SILENT_MACHINE_AFTER_60S_PLUS_ROOM_MS = 120_000
const OUTPUT_ALREADY_ON_ITS_WAY_HAS_LANDED_MS = 3_000
const TYPED_INTO_THE_SILENT_LINE = 'please also run the tests'
const FAKE_AGY = path.join(__dirname, 'fixtures', 'fake-agy.js')
const FAKE_AGY_HEADER = 'Antigravity CLI'
const HINT_UNDER_REAL_AGYS_INPUT_BOX_WHICH_ITS_INSTALLER_NEVER_PRINTS = '? for shortcuts'
const WORKTREE = 'lab-tree'
const COMMIT_THE_PROJECT =
  'cd proj && printf "NOTES.md\\n" > .gitignore && git init -q && git add -A' +
  ' && git -c user.email=lab@koloft.test -c user.name=lab commit -qm base'
const STAND_IN_REPLY = 'PLUM from the stand-in model'
const STAND_IN_TITLE = 'Stand-in title'
const STAND_IN_LOG_OUTSIDE_THE_HOME_SEARCHED_FOR_THE_KEY = '/tmp/stand-in-model.jsonl'
const SESSIONS_ON_KOLOFTS_TMUX =
  "tmux -L koloft list-sessions -F '#{session_name}' 2>/dev/null || true"
// AGY§3 AGY§16
const AGY_AND_ITS_RELAY_BUT_NOT_AGYS_OWN_UPDATER =
  "ps -eo pid=,args= | grep -e '[-]-gemini_dir=' | grep -v -e '--bg-updater' || true"
const ANOTHER_USER_ON_THE_MACHINE = 'nuser'
const LOCAL_API_TOKENS_ANY_USER_SEES =
  "ps -A -ww -o args= | grep -o -e '[-]-csrf_token=\\S*' || true"
const KEY_HOLDERS = (key: string): string =>
  `grep -rl -e '${key}' .koloft .gemini 2>/dev/null || true`

test.describe.configure({ timeout: 420_000 })
test.beforeAll(() =>
  test.skip(!dockerAvailable(), 'needs a running Docker (for example `colima start`)')
)

interface Lab {
  app: ElectronApplication
  page: Page
  lab: SshLab
  quitKoloft: () => Promise<void>
  openKoloftAgain: () => Promise<Page>
  koloftNow: () => ElectronApplication
}

async function withLab(
  env: E2EEnv,
  body: (ctx: Lab) => Promise<void>,
  beforeLaunch?: (lab: SshLab) => void,
  thisMac: { hasAgy: boolean } = { hasAgy: true }
): Promise<void> {
  seedSettings(env, { hintsOff: true })
  if (thisMac.hasAgy) installAgy(env)
  else addAgyAccount(env)
  const lab = await startSshLab(env)
  let app: ElectronApplication | null = null
  const open = async (): Promise<{ app: ElectronApplication; page: Page }> => {
    const opened = await launchApp(env)
    app = opened
    const page = await opened.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await waitBooted(page)
    return { app: opened, page }
  }
  const quitKoloft = async (): Promise<void> => {
    if (app) await quitAndClose(app)
    app = null
  }
  try {
    installLabSsh(env, lab)
    beforeLaunch?.(lab)
    await body({
      ...(await open()),
      lab,
      quitKoloft,
      openKoloftAgain: async () => (await open()).page,
      koloftNow: () => app!
    })
  } finally {
    await quitKoloft()
    stopSshLab(lab, defaultControlDir())
  }
}

const lines = (text: string): string[] => text.split('\n').filter(Boolean)

const MODEL_CALL_LONGER_THAN_SEVERAL_MIRROR_PULLS_MS = 15_000
const COMMAND_OUTLASTING_ITS_TURN = 'sleep 45'
const MODEL_CALLS_OF_THE_TURN_THAT_STARTED_IT = 2
const A_LATER_MIRROR_PULL_HAS_LANDED_MS = 6000

const standInLogEmptyUntilItsFirstRequest = (lab: SshLab): string[] =>
  lines(
    runOnTarget(
      lab,
      'kuser',
      `cat ${STAND_IN_LOG_OUTSIDE_THE_HOME_SEARCHED_FOR_THE_KEY} 2>/dev/null || true`
    )
  )

const modelCallsOn = (lab: SshLab): number =>
  standInLogEmptyUntilItsFirstRequest(lab)
    .map((line) => JSON.parse(line) as { tools: number })
    .filter((call) => call.tools > 0).length

const commandOutputsOn = (lab: SshLab): string[] =>
  standInLogEmptyUntilItsFirstRequest(lab).flatMap((line) => {
    const { ran } = JSON.parse(line) as { ran?: string }
    return ran === undefined ? [] : [ran]
  })

function fakeAgyOnTheMachine(lab: SshLab, users: string[]): void {
  installOnTarget(lab, FAKE_AGY, '/usr/local/bin/agy')
  for (const user of users) agyTrustsTheProjectAndFindsKoloftsNode(lab, user)
}

function turnsTakeLongerThanAMirrorPull(lab: SshLab, user: string): void {
  runOnTarget(lab, user, `printf ${TURN_LONGER_THAN_A_MIRROR_PULL_MS} > fake-agy-delay`)
}

const tmuxSessionsOn = (lab: SshLab, user: string): string[] =>
  lines(runOnTarget(lab, user, SESSIONS_ON_KOLOFTS_TMUX))

const agyAndItsRelayOn = (lab: SshLab, user: string): string[] =>
  lines(runOnTarget(lab, user, AGY_AND_ITS_RELAY_BUT_NOT_AGYS_OWN_UPDATER))

function agyPidOn(lab: SshLab, user: string): number {
  const agy = agyAndItsRelayOn(lab, user).filter((line) => !line.includes('status-relay'))
  expect(agy).toHaveLength(1)
  return Number(agy[0].trim().split(/\s+/)[0])
}

const tabFilesOn = (lab: SshLab, user: string): string[] =>
  lines(runOnTarget(lab, user, 'ls -A .koloft/tabs')).sort()

const startWordsOn = (lab: SshLab, user: string, tabId: string): string[] =>
  tabFilesOn(lab, user).filter((name) => name.startsWith(`${tabId}.start.`))

const THE_COPY_OF_A_RUNNING_AGY = expect.stringMatching(/\.start\.\d+\.json$/)

const filesHoldingTheKeyOn = (lab: SshLab, user: string): string[] =>
  lines(runOnTarget(lab, user, KEY_HOLDERS(E2E_AGY_ACCOUNT_KEY)))

const WEB_ACCOUNT = 'e2e-agy-web'
const WEB_SIGN_IN_PART = 'made-up-web-sign-in-2446'
const WEB_SIGN_IN = `{"access_token":"${WEB_SIGN_IN_PART}","refresh_token":"made-up-refresh"}\n`
const SIGN_IN_ON_THE_MACHINE = `.koloft/agy/${WEB_ACCOUNT}/antigravity-cli/antigravity-oauth-token`

function onlyAWebSignedInAccount(env: E2EEnv): void {
  signInAgyWithGoogle(env, WEB_ACCOUNT)
  fs.writeFileSync(
    path.join(env.userData, 'agy-homes', WEB_ACCOUNT, 'antigravity-cli', 'antigravity-oauth-token'),
    WEB_SIGN_IN
  )
  const settings = JSON.parse(fs.readFileSync(path.join(env.userData, 'settings.json'), 'utf8'))
  const others = (settings.accounts as { name: string }[]).filter((a) => a.name !== E2E_AGY_ACCOUNT)
  seedSettings(env, { accounts: [...others, seededAccount(WEB_ACCOUNT, 'agy-home')] })
}

const filesHoldingTheWebSignInOn = (lab: SshLab, user: string): string[] =>
  lines(runOnTarget(lab, user, KEY_HOLDERS(WEB_SIGN_IN_PART)))

const filesHoldingTheWebSignInBesidesAgysOwnOn = (lab: SshLab, user: string): string[] =>
  filesHoldingTheWebSignInOn(lab, user).filter((f) => f !== SIGN_IN_ON_THE_MACHINE)

const processesWhoseEnvironmentHoldsTheWebSignInOn = (lab: SshLab, user: string): string[] =>
  lines(
    runOnTarget(
      lab,
      user,
      `grep -l -a -e '${WEB_SIGN_IN_PART}' /proc/[0-9]*/environ 2>/dev/null || true`
    )
  )

const tabScriptsRunningOn = (lab: SshLab, user: string): string[] =>
  lines(runOnTarget(lab, user, "ps -eo args= | grep -e '[.]koloft/tabs/' || true"))

const agyLaunchesOn = (lab: SshLab, user: string): AgyCall[] =>
  lines(runOnTarget(lab, user, 'cat fake-agy-calls.jsonl 2>/dev/null || true'))
    .map((line) => JSON.parse(line) as AgyCall)
    .filter(
      (call) =>
        !call.argv.includes('--version') && !call.argv.includes('-p') && !readsTheModelList(call)
    )

async function nothingOfTheTabRunsOn(lab: SshLab, user: string): Promise<void> {
  await expect
    .poll(() => [tmuxSessionsOn(lab, user), agyAndItsRelayOn(lab, user)], { timeout: 30_000 })
    .toEqual([[], []])
}

async function addMachine(page: Page, alias: LabAlias, user: string): Promise<void> {
  expect((await addWorkspace(page, remoteKeyFor(alias, user))).code).toBe('added')
  await expect(wsGroup(page, alias).locator('.ws-conn')).toHaveClass(/\bon\b/, {
    timeout: BACKGROUND_CONNECT_MS
  })
}

async function tabOpenedBy(page: Page, start: () => Promise<void>): Promise<string> {
  const before = await termIds(page)
  await start()
  let tabId = ''
  await expect
    .poll(async () => (tabId = (await termIds(page)).find((id) => !before.includes(id)) ?? ''), {
      timeout: 60_000
    })
    .not.toBe('')
  return tabId
}

const newAgyTabOn = (page: Page, alias: LabAlias): Promise<string> =>
  tabOpenedBy(page, () => newSessionInWith(page, alias, 'Antigravity'))

const screenOf = (page: Page, tabId: string, timeout: number): ReturnType<typeof expect.poll> =>
  expect.poll(() => terminalText(page, tabId), { timeout })

async function agyTabAtItsPromptOn(
  page: Page,
  alias: LabAlias,
  prompt = { drawn: FAKE_AGY_HEADER, within: AGY_DRAWS_ITS_PROMPT_MS }
): Promise<string> {
  const tabId = await newAgyTabOn(page, alias)
  await screenOf(page, tabId, prompt.within).toContain(prompt.drawn)
  return tabId
}

const rowOfTab = (page: Page, tabId: string): Locator =>
  page.locator(`.ws .ws-tab[data-tab-id="${tabId}"]`)

async function promptShowsWorkingThenDone(page: Page, row: Locator, prompt: string): Promise<void> {
  await runIn(page, centerTerm(page), prompt)
  await expect(row).toHaveClass(/\bst-working\b/, { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
  await expect(row.locator('.ws-tab-unread')).toHaveCount(1)
}

const partsCutOff = (toast: Locator): Promise<string[]> =>
  toast.evaluate((el) => {
    const { left, top, right, bottom } = el.getBoundingClientRect()
    const isInTheWindow =
      left >= 0 && top >= 0 && right <= window.innerWidth && bottom <= window.innerHeight
    return [el, el.querySelector('.toast-msg')!]
      .filter((e) => e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight)
      .map((e) => e.className)
      .concat(isInTheWindow ? [] : ['outside the window'])
  })

const boundAgyOn = (page: Page, alias: LabAlias): Promise<{ tabId: string; id: string }> =>
  boundRemoteSession(page, 'agy', alias)

test.describe('Antigravity sessions on real sshd machines behind a company jump host (Docker)', () => {
  // AGY§4 AGY§25 AGY§29
  test('E-SSH-A1: an Antigravity session on a Linux machine behind the jump host runs agy there in tmux, in the project, with the key of the account named above its screen; its row binds and goes working then done; koloft run by agy there answers from this Koloft; closing its tab ends the tmux session and every process of it there, leaves in ~/.koloft/tabs only the tab’s script, tmux name and the tab that started its session, and the key in no file; its row stays, cold, and a click resumes the same conversation there', async ({
    env
  }) => {
    await withLab(
      env,
      async ({ app, page, lab }) => {
        await addMachine(page, 'kt-key', 'kuser')
        const tabId = await agyTabAtItsPromptOn(page, 'kt-key')
        expect(await terminalText(page, tabId)).toContain(`koloft: → ${E2E_AGY_ACCOUNT}`)
        const row = rowOfTab(page, tabId)
        await promptShowsWorkingThenDone(page, row, 'lab words')
        const { id } = await boundAgyOn(page, 'kt-key')
        expect(tmuxSessionsOn(lab, 'kuser')).toEqual([`k-${id}`])
        expect(agyPidOn(lab, 'kuser')).toBeGreaterThan(0)
        const [launch] = agyLaunchesOn(lab, 'kuser')
        expect(launch.argv[0]).toBe(`--gemini_dir=/home/kuser/.koloft/agy/${E2E_AGY_ACCOUNT}`)
        expect(launch.cwd).toBe('/home/kuser/proj')
        expect(launch.env.GEMINI_API_KEY).toBe(true)

        await runIn(page, centerTerm(page), '/bash koloft help')
        await expect
          .poll(
            () =>
              runOnTarget(
                lab,
                'kuser',
                `cat .gemini/antigravity-cli/brain/${id}/.system_generated/steps/*/output.txt 2>/dev/null || true`
              ),
            { timeout: A_TURN_THROUGH_THE_MIRROR_MS }
          )
          .toContain('koloft lets you ask Koloft')
        await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
        expect(startWordsOn(lab, 'kuser', tabId)).toEqual([THE_COPY_OF_A_RUNNING_AGY])

        await sendShortcut(app, 'shortcut:close-tab')
        await nothingOfTheTabRunsOn(lab, 'kuser')
        await expect
          .poll(() => tabFilesOn(lab, 'kuser'), { timeout: 10_000 })
          .toEqual([`${tabId}.sh`, `${tabId}.started-by`, `${tabId}.tmux`])
        expect(filesHoldingTheKeyOn(lab, 'kuser')).toEqual([])

        const cold = wsRows(page, 'kt-key')
        await expect(cold).toHaveClass(/\bcold\b/, { timeout: 30_000 })
        await cold.click()
        await expect
          .poll(() => agyLaunchesOn(lab, 'kuser').length, { timeout: AGY_DRAWS_ITS_PROMPT_MS })
          .toBe(2)
        expect(agyLaunchesOn(lab, 'kuser')[1].argv).toContain(`--conversation=${id}`)
        expect((await boundAgyOn(page, 'kt-key')).id).toBe(id)
      },
      (lab) => {
        fakeAgyOnTheMachine(lab, ['kuser'])
        turnsTakeLongerThanAMirrorPull(lab, 'kuser')
      }
    )
  })

  // PLATFORM§37
  test('E-SSH-A2: on machines whose login shell is tcsh and fish, an Antigravity session starts, binds and reads done', async ({
    env
  }) => {
    await withLab(
      env,
      async ({ page }) => {
        for (const [alias, user] of [
          ['kt-tcsh', 'tuser'],
          ['kt-fish', 'fuser']
        ] as [LabAlias, string][]) {
          await addMachine(page, alias, user)
          const tabId = await agyTabAtItsPromptOn(page, alias)
          await runIn(page, centerTerm(page), `words on ${alias}`)
          await expect(rowOfTab(page, tabId)).toHaveClass(/\bst-waiting\b/, {
            timeout: A_TURN_THROUGH_THE_MIRROR_MS
          })
          expect((await boundAgyOn(page, alias)).tabId).toBe(tabId)
        }
      },
      (lab) => fakeAgyOnTheMachine(lab, ['tuser', 'fuser'])
    )
  })

  // AGY§3
  test('E-SSH-A3: an Antigravity start that fails before agy runs, on a machine with no agy and no curl, wget or sudo to install it, and one where agy quits at once, each keep the tab with what the machine said and the exit code on its row, and leave no tmux session and no process there; the one that failed before tmux leaves the account’s key in no file there, before and after its tab closes', async ({
    env
  }) => {
    await withLab(env, async ({ app, page, lab }) => {
      expect(runOnTarget(lab, 'kuser', 'command -v agy curl wget sudo || true').trim()).toBe('')
      await addMachine(page, 'kt-key', 'kuser')
      const notInstalled = await newAgyTabOn(page, 'kt-key')
      await screenOf(page, notInstalled, AGY_DRAWS_ITS_PROMPT_MS).toContain(
        '[Koloft] Antigravity closed before the session started (exit code 4)'
      )
      expect(await terminalText(page, notInstalled)).toContain(
        '[Koloft] curl is missing, and this machine has no sudo'
      )
      await expect(rowOfTab(page, notInstalled).locator('.ws-tab-sub')).toContainText(
        'exited (code 4)'
      )
      await nothingOfTheTabRunsOn(lab, 'kuser')
      expect(filesHoldingTheKeyOn(lab, 'kuser')).toEqual([])
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(wsRows(page, 'kt-key')).toHaveCount(0)
      expect(filesHoldingTheKeyOn(lab, 'kuser')).toEqual([])

      fakeAgyOnTheMachine(lab, ['kuser'])
      runOnTarget(lab, 'kuser', 'printf 3 > fake-agy-exit')
      const quitAtOnce = await newAgyTabOn(page, 'kt-key')
      await screenOf(page, quitAtOnce, AGY_DRAWS_ITS_PROMPT_MS).toContain(
        '[Koloft] Antigravity closed before the session started (exit code 3)'
      )
      expect(await terminalText(page, quitAtOnce)).toContain('Antigravity fixture startup failure')
      await expect(rowOfTab(page, quitAtOnce).locator('.ws-tab-sub')).toContainText(
        'exited (code 3)'
      )
      await nothingOfTheTabRunsOn(lab, 'kuser')
      await expect
        .poll(() => startWordsOn(lab, 'kuser', quitAtOnce), { timeout: 10_000 })
        .toEqual([])
    })
  })

  // AGY§29 PLATFORM§33
  test('E-SSH-A4: when the ssh connection to the machine drops, an Antigravity tab attaches again to the same agy, still running in tmux there, and the next prompt shows working then done', async ({
    env
  }) => {
    await withLab(
      env,
      async ({ page, lab }) => {
        await addMachine(page, 'kt-key', 'kuser')
        const tabId = await agyTabAtItsPromptOn(page, 'kt-key')
        const row = rowOfTab(page, tabId)
        await promptShowsWorkingThenDone(page, row, 'before the drop')
        const agy = agyPidOn(lab, 'kuser')

        runOnTarget(lab, 'kuser', "pkill -u kuser -f '^sshd(-session)?: kuser' || true")
        await expect
          .poll(
            () => runOnTarget(lab, 'kuser', `ps -eo args= | grep -c '[.]sh attach' || true`).trim(),
            { timeout: BACKGROUND_CONNECT_MS }
          )
          .toBe('1')
        await expect(wsGroup(page, 'kt-key').locator('.ws-conn')).toHaveClass(/\bon\b/, {
          timeout: BACKGROUND_CONNECT_MS
        })
        expect(agyPidOn(lab, 'kuser')).toBe(agy)
        expect(startWordsOn(lab, 'kuser', tabId)).toEqual([THE_COPY_OF_A_RUNNING_AGY])

        await promptShowsWorkingThenDone(page, row, 'after the drop')
        await screenOf(page, tabId, 30_000).toContain('Answer to: after the drop')
        expect(agyLaunchesOn(lab, 'kuser')).toHaveLength(1)
      },
      (lab) => {
        fakeAgyOnTheMachine(lab, ['kuser'])
        turnsTakeLongerThanAMirrorPull(lab, 'kuser')
      }
    )
  })

  // AGY§29 PLATFORM§33
  test('E-SSH-A23: when the machine freezes until ssh gives the silent connection up, an Antigravity tab lists what was typed meanwhile as what may not have arrived; once the machine runs again the tab attaches to the same agy, the list is gone, Koloft has sent none of those words again, and the next prompt is answered', async ({
    env
  }) => {
    await withLab(
      env,
      async ({ page, lab }) => {
        await addMachine(page, 'kt-key', 'kuser')
        const tabId = await agyTabAtItsPromptOn(page, 'kt-key')
        await runIn(page, centerTerm(page), 'before the freeze')
        await screenOf(page, tabId, A_TURN_THROUGH_THE_MIRROR_MS).toContain(
          'Answer to: before the freeze'
        )
        const { id } = await boundAgyOn(page, 'kt-key')
        const agy = agyPidOn(lab, 'kuser')

        freezeMachine(lab)
        try {
          await page.waitForTimeout(OUTPUT_ALREADY_ON_ITS_WAY_HAS_LANDED_MS)
          await runIn(page, centerTerm(page), TYPED_INTO_THE_SILENT_LINE)
          await screenOf(
            page,
            tabId,
            SSH_GIVES_UP_A_SILENT_MACHINE_AFTER_60S_PLUS_ROOM_MS
          ).toContain('What you typed last may not have reached the machine.')
          expect(await terminalText(page, tabId)).toContain(TYPED_INTO_THE_SILENT_LINE)
        } finally {
          thawMachine(lab)
        }

        await screenOf(page, tabId, SSH_GIVES_UP_A_SILENT_MACHINE_AFTER_60S_PLUS_ROOM_MS).toContain(
          'Answer to: before the freeze'
        )
        expect(agyPidOn(lab, 'kuser')).toBe(agy)
        await runIn(page, centerTerm(page), 'after the freeze')
        await screenOf(page, tabId, A_TURN_THROUGH_THE_MIRROR_MS).toContain(
          'Answer to: after the freeze'
        )
        expect(await terminalText(page, tabId)).not.toContain(TYPED_INTO_THE_SILENT_LINE)
        const transcript = runOnTarget(
          lab,
          'kuser',
          `cat .gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript.jsonl`
        )
        expect(transcript).toContain('after the freeze')
        expect(transcript).not.toContain(TYPED_INTO_THE_SILENT_LINE)
      },
      (lab) => fakeAgyOnTheMachine(lab, ['kuser'])
    )
  })

  // AGY§29
  test('E-SSH-A5: an Antigravity tab on the machine keeps its agy running in tmux there while Koloft is closed; the reopened Koloft attaches to that same agy, reads done from the turn that already ended, and follows its next turn, with the account’s key in no file there', async ({
    env
  }) => {
    await withLab(
      env,
      async ({ page: firstWindow, lab, quitKoloft, openKoloftAgain }) => {
        await addMachine(firstWindow, 'kt-key', 'kuser')
        const firstTab = await agyTabAtItsPromptOn(firstWindow, 'kt-key')
        await promptShowsWorkingThenDone(
          firstWindow,
          rowOfTab(firstWindow, firstTab),
          'before the quit'
        )
        const { id } = await boundAgyOn(firstWindow, 'kt-key')
        const agy = agyPidOn(lab, 'kuser')

        await quitKoloft()
        expect(tmuxSessionsOn(lab, 'kuser')).toEqual([`k-${id}`])
        expect(agyPidOn(lab, 'kuser')).toBe(agy)
        expect(startWordsOn(lab, 'kuser', firstTab)).toEqual([THE_COPY_OF_A_RUNNING_AGY])

        const page = await openKoloftAgain()
        const row = wsRows(page, 'kt-key')
        await expect(row).not.toHaveClass(/\bcold\b/, { timeout: AGY_DRAWS_ITS_PROMPT_MS })
        const reopened = await boundAgyOn(page, 'kt-key')
        expect(reopened.id).toBe(id)
        await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
        await screenOf(page, reopened.tabId, 30_000).toContain('Answer to: before the quit')
        await row.click()
        await promptShowsWorkingThenDone(page, row, 'after the quit')
        expect(agyPidOn(lab, 'kuser')).toBe(agy)
        expect(agyLaunchesOn(lab, 'kuser')).toHaveLength(1)
        expect(filesHoldingTheKeyOn(lab, 'kuser')).toEqual([])
        expect(startWordsOn(lab, 'kuser', firstTab)).toEqual([THE_COPY_OF_A_RUNNING_AGY])
        expect(startWordsOn(lab, 'kuser', reopened.tabId)).toEqual([])
      },
      (lab) => {
        fakeAgyOnTheMachine(lab, ['kuser'])
        turnsTakeLongerThanAMirrorPull(lab, 'kuser')
      }
    )
  })

  test('E-SSH-A13: an Antigravity session left running in tmux on the machine while Koloft was closed, which the reopened Koloft opened no tab for, shows its row as running, not cold, and so does a ⌘P search for its title; it is counted when its workspace is removed and, once that is confirmed, ended there with every process of it, and the account’s key in no file there', async ({
    env
  }) => {
    await withLab(
      env,
      async ({ page: firstWindow, lab, quitKoloft, openKoloftAgain, koloftNow }) => {
        await addMachine(firstWindow, 'kt-key', 'kuser')
        const firstTab = await agyTabAtItsPromptOn(firstWindow, 'kt-key')
        await promptShowsWorkingThenDone(
          firstWindow,
          rowOfTab(firstWindow, firstTab),
          'before the quit'
        )
        const { id } = await boundAgyOn(firstWindow, 'kt-key')
        await quitKoloft()
        expect(tmuxSessionsOn(lab, 'kuser')).toEqual([`k-${id}`])

        koloftOpensAgainWithNoTabToTakeBack(env)
        const page = await openKoloftAgain()
        await machineAndItsOneRowShown(page, 'kt-key')
        await expect(wsRows(page, 'kt-key')).toHaveClass(/\bst-(idle|waiting|working)\b/, {
          timeout: AGY_DRAWS_ITS_PROMPT_MS
        })
        expect(await termIds(page)).toEqual([])
        const title = (await wsRows(page, 'kt-key').locator('.ws-tab-title').textContent())!
        await sendShortcut(koloftNow(), 'shortcut:command-palette')
        const palette = page.locator('.modal.palette')
        const askBox = palette.getByRole('textbox', { name: 'Ask or jump' })
        await expect(askBox).toBeFocused()
        await askBox.fill(title)
        await askBox.press('Alt+Enter')
        await expect(palette.locator('.pal-count')).toHaveText('1 conversation', {
          timeout: 30_000
        })
        await expect(palette.locator('.restore-row .restore-meta')).toContainText('running')
        await askBox.press('Escape')
        await askBox.press('Escape')
        await expect(palette).toHaveCount(0)
        await removeWorkspaceConfirming(page, 'kt-key', ONE_SESSION_WILL_BE_CLOSED)
        await nothingOfTheTabRunsOn(lab, 'kuser')
        expect(filesHoldingTheKeyOn(lab, 'kuser')).toEqual([])
      },
      (lab) => {
        fakeAgyOnTheMachine(lab, ['kuser'])
        turnsTakeLongerThanAMirrorPull(lab, 'kuser')
      }
    )
  })

  test('E-SSH-A15: an Antigravity session left running in tmux on the machine while Koloft was closed, which the reopened Koloft opened no tab for, is ended there with every process of it by Close and Force Close on its row, which then goes cold with no failure toast, and the account’s key in no file there', async ({
    env
  }) => {
    await withLab(
      env,
      async ({ page: firstWindow, lab, quitKoloft, openKoloftAgain }) => {
        await addMachine(firstWindow, 'kt-key', 'kuser')
        const firstTab = await agyTabAtItsPromptOn(firstWindow, 'kt-key')
        await promptShowsWorkingThenDone(
          firstWindow,
          rowOfTab(firstWindow, firstTab),
          'before the quit'
        )
        const { id } = await boundAgyOn(firstWindow, 'kt-key')
        await quitKoloft()
        expect(tmuxSessionsOn(lab, 'kuser')).toEqual([`k-${id}`])

        koloftOpensAgainWithNoTabToTakeBack(env)
        const page = await openKoloftAgain()
        await machineAndItsOneRowShown(page, 'kt-key')
        await expect(wsRows(page, 'kt-key')).toHaveClass(/\bst-(idle|waiting|working)\b/, {
          timeout: AGY_DRAWS_ITS_PROMPT_MS
        })
        await forceCloseItsOneRowWithNoTab(page, 'kt-key')
        await nothingOfTheTabRunsOn(lab, 'kuser')
        await expect(wsRows(page, 'kt-key')).toHaveClass(/\bcold\b/, { timeout: 30_000 })
        await expectNoToastAtAnyMomentOfAWindow(page)
        expect(await termIds(page)).toEqual([])
        expect(filesHoldingTheKeyOn(lab, 'kuser')).toEqual([])
      },
      (lab) => {
        fakeAgyOnTheMachine(lab, ['kuser'])
        turnsTakeLongerThanAMirrorPull(lab, 'kuser')
      }
    )
  })

  test('E-SSH-A14: quitting Koloft ends there an Antigravity tab on the machine that was never given a prompt, with its agy and relay, as a local tab ends with Koloft, and keeps running the one that was', async ({
    env
  }) => {
    await withLab(
      env,
      async ({ page, lab, quitKoloft }) => {
        await addMachine(page, 'kt-key', 'kuser')
        const prompted = await agyTabAtItsPromptOn(page, 'kt-key')
        await promptShowsWorkingThenDone(page, rowOfTab(page, prompted), 'before the quit')
        const { id } = await boundAgyOn(page, 'kt-key')
        const agy = agyPidOn(lab, 'kuser')
        const untouched = await agyTabAtItsPromptOn(page, 'kt-key')
        expect(tmuxSessionsOn(lab, 'kuser').sort()).toEqual([`k-${id}`, `m-${untouched}-t`].sort())

        await quitKoloft()
        await expect
          .poll(() => tmuxSessionsOn(lab, 'kuser'), { timeout: 30_000 })
          .toEqual([`k-${id}`])
        await expect.poll(() => agyAndItsRelayOn(lab, 'kuser').length, { timeout: 30_000 }).toBe(2)
        expect(agyPidOn(lab, 'kuser')).toBe(agy)
      },
      (lab) => {
        fakeAgyOnTheMachine(lab, ['kuser'])
        turnsTakeLongerThanAMirrorPull(lab, 'kuser')
      }
    )
  })

  test('E-SSH-A7: Koloft closed while an Antigravity start is still installing agy on the machine, before tmux, leaves the account’s key in no file there', async ({
    env
  }) => {
    await withLab(
      env,
      async ({ page, lab, quitKoloft }) => {
        await addMachine(page, 'kt-key', 'kuser')
        const tabId = await newAgyTabOn(page, 'kt-key')
        await screenOf(page, tabId, AGY_DRAWS_ITS_PROMPT_MS).toContain(
          '[Koloft] installing agy (official installer)'
        )
        await quitKoloft()
        await expect.poll(() => tabScriptsRunningOn(lab, 'kuser'), { timeout: 30_000 }).toEqual([])
        expect(filesHoldingTheKeyOn(lab, 'kuser')).toEqual([])
      },
      (lab) => installCurlThatNeverAnswersOnTarget(lab)
    )
  })

  // AGY§4 PLATFORM§75
  test('E-SSH-A8: an Antigravity account signed in on the web starts a session on the machine whose agy finds that sign-in, byte for byte and readable by the user alone, answers a turn, and no other file under ~/.koloft and no process environment there holds it; after the ssh link drops and after Koloft reopens, each attaching again, still none does', async ({
    env
  }) => {
    onlyAWebSignedInAccount(env)
    await withLab(
      env,
      async ({ page: firstWindow, lab, quitKoloft, openKoloftAgain }) => {
        await addMachine(firstWindow, 'kt-key', 'kuser')
        const tabId = await agyTabAtItsPromptOn(firstWindow, 'kt-key')
        expect(await terminalText(firstWindow, tabId)).toContain(`koloft: → ${WEB_ACCOUNT}`)
        await promptShowsWorkingThenDone(firstWindow, rowOfTab(firstWindow, tabId), 'web words')
        expect(runOnTarget(lab, 'kuser', `cat ${SIGN_IN_ON_THE_MACHINE}`)).toBe(WEB_SIGN_IN)
        expect(runOnTarget(lab, 'kuser', `stat -c %a ${SIGN_IN_ON_THE_MACHINE}`).trim()).toBe('600')
        expect(filesHoldingTheWebSignInBesidesAgysOwnOn(lab, 'kuser')).toEqual([])
        expect(processesWhoseEnvironmentHoldsTheWebSignInOn(lab, 'kuser')).toEqual([])
        const agy = agyPidOn(lab, 'kuser')

        runOnTarget(lab, 'kuser', "pkill -u kuser -f '^sshd(-session)?: kuser' || true")
        await expect
          .poll(
            () => runOnTarget(lab, 'kuser', `ps -eo args= | grep -c '[.]sh attach' || true`).trim(),
            { timeout: BACKGROUND_CONNECT_MS }
          )
          .toBe('1')
        expect(agyPidOn(lab, 'kuser')).toBe(agy)
        expect(filesHoldingTheWebSignInBesidesAgysOwnOn(lab, 'kuser')).toEqual([])

        await quitKoloft()
        const page = await openKoloftAgain()
        const row = wsRows(page, 'kt-key')
        await expect(row).not.toHaveClass(/\bcold\b/, { timeout: AGY_DRAWS_ITS_PROMPT_MS })
        await expect
          .poll(
            () => runOnTarget(lab, 'kuser', `ps -eo args= | grep -c '[.]sh attach' || true`).trim(),
            { timeout: BACKGROUND_CONNECT_MS }
          )
          .toBe('1')
        expect(agyPidOn(lab, 'kuser')).toBe(agy)
        expect(filesHoldingTheWebSignInBesidesAgysOwnOn(lab, 'kuser')).toEqual([])
        expect(processesWhoseEnvironmentHoldsTheWebSignInOn(lab, 'kuser')).toEqual([])
        expect(agyLaunchesOn(lab, 'kuser')).toHaveLength(1)
      },
      (lab) => {
        fakeAgyOnTheMachine(lab, ['kuser'])
        turnsTakeLongerThanAMirrorPull(lab, 'kuser')
      }
    )
  })

  // PLATFORM§75
  test('E-SSH-A9: an Antigravity start of an account signed in on the web that fails before tmux, on a machine with no agy and nothing to install it with, and one Koloft is closed during while it still installs agy, leave that sign-in in no file there', async ({
    env
  }) => {
    onlyAWebSignedInAccount(env)
    await withLab(env, async ({ app, page, lab, quitKoloft }) => {
      await addMachine(page, 'kt-key', 'kuser')
      const notInstalled = await newAgyTabOn(page, 'kt-key')
      await screenOf(page, notInstalled, AGY_DRAWS_ITS_PROMPT_MS).toContain(
        '[Koloft] curl is missing, and this machine has no sudo'
      )
      await expect.poll(() => tabScriptsRunningOn(lab, 'kuser'), { timeout: 30_000 }).toEqual([])
      expect(filesHoldingTheWebSignInOn(lab, 'kuser')).toEqual([])
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(wsRows(page, 'kt-key')).toHaveCount(0)

      installCurlThatNeverAnswersOnTarget(lab)
      const installing = await newAgyTabOn(page, 'kt-key')
      await screenOf(page, installing, AGY_DRAWS_ITS_PROMPT_MS).toContain(
        '[Koloft] installing agy (official installer)'
      )
      await quitKoloft()
      await expect.poll(() => tabScriptsRunningOn(lab, 'kuser'), { timeout: 30_000 }).toEqual([])
      expect(filesHoldingTheWebSignInOn(lab, 'kuser')).toEqual([])
    })
  })

  // AGY§4
  test('E-SSH-A10: an Antigravity session of an account signed in on the web leaves a sign-in agy already keeps for that account on the machine as it is, and puts the Mac’s copy nowhere there', async ({
    env
  }) => {
    onlyAWebSignedInAccount(env)
    const keptByAgy = '{"access_token":"agy-refreshed-this-one"}'
    await withLab(
      env,
      async ({ page, lab }) => {
        await addMachine(page, 'kt-key', 'kuser')
        const tabId = await agyTabAtItsPromptOn(page, 'kt-key')
        await promptShowsWorkingThenDone(page, rowOfTab(page, tabId), 'kept words')
        expect(runOnTarget(lab, 'kuser', `cat ${SIGN_IN_ON_THE_MACHINE}`)).toBe(keptByAgy)
        expect(filesHoldingTheWebSignInOn(lab, 'kuser')).toEqual([])
      },
      (lab) => {
        fakeAgyOnTheMachine(lab, ['kuser'])
        turnsTakeLongerThanAMirrorPull(lab, 'kuser')
        runOnTarget(
          lab,
          'kuser',
          `umask 077 && mkdir -p "$(dirname ${SIGN_IN_ON_THE_MACHINE})" && printf '%s' '${keptByAgy}' > ${SIGN_IN_ON_THE_MACHINE}`
        )
      }
    )
  })

  test('E-SSH-A11: a login variable of another agent that the user set on the machine, such as ANTHROPIC_API_KEY, reaches the Antigravity session there as it reaches any other program there', async ({
    env
  }) => {
    const anotherAgentsLogin = {
      name: 'ANTHROPIC_API_KEY',
      value: 'made-up-anthropic-key-on-the-machine'
    }
    const nobodysLogin = {
      name: 'LAB_PLAIN_SETTING',
      value: 'made-up-plain-setting-on-the-machine'
    }
    await withLab(
      env,
      async ({ page, lab }) => {
        await addMachine(page, 'kt-key', 'kuser')
        await agyTabAtItsPromptOn(page, 'kt-key')
        const environ = runOnTarget(
          lab,
          'kuser',
          `tr '\\000' '\\n' < /proc/${agyPidOn(lab, 'kuser')}/environ`
        )
        expect(
          [anotherAgentsLogin, nobodysLogin].map(({ name, value }) =>
            environ.split('\n').includes(`${name}=${value}`)
          )
        ).toEqual([true, true])
      },
      (lab) => {
        fakeAgyOnTheMachine(lab, ['kuser'])
        for (const { name, value } of [anotherAgentsLogin, nobodysLogin])
          everyLoginOnTargetGets(lab, name, value)
      }
    )
  })

  // AGY§8
  test('E-SSH-A19: with no agy on this Mac and an Antigravity account, a conversation agy made on the machine by itself is among the remote workspace’s sessions to restore', async ({
    env
  }) => {
    await withLab(
      env,
      async ({ app, page, lab }) => {
        await addMachine(page, 'kt-key', 'kuser')
        const tabId = await agyTabAtItsPromptOn(page, 'kt-key')
        await promptShowsWorkingThenDone(page, rowOfTab(page, tabId), 'from Koloft')
        await sendShortcut(app, 'shortcut:close-tab')
        await nothingOfTheTabRunsOn(lab, 'kuser')
        runOnTarget(
          lab,
          'kuser',
          `printf '%s' '{"trustedWorkspaces":["/home/kuser/proj"],"modelProvider":"gemini"}' > .gemini/antigravity-cli/settings.json && cd proj && GEMINI_API_KEY=made-up agy -p 'made on the machine'`
        )
        await expect
          .poll(
            async () =>
              (
                await page.evaluate(() =>
                  window.api.workspace.historyRows('ssh://kt-key/home/kuser/proj')
                )
              ).map((row) => row.title),
            { timeout: 60_000 }
          )
          .toEqual(['made on the machine'])
      },
      (lab) => {
        fakeAgyOnTheMachine(lab, ['kuser'])
        turnsTakeLongerThanAMirrorPull(lab, 'kuser')
      },
      { hasAgy: false }
    )
  })

  // AGY§2 AGY§3 AGY§5 AGY§6 AGY§29
  test('E-SSH-A6: a REAL agy, which Koloft installs on the Linux machine with Google’s installer, starts there in tmux with no Google account (the key of the Mac’s account, made up, and a stand-in model on the machine), binds, takes the title its model gave, answers a turn that shows working then done, and closing its tab ends it there with the key in no file; a worktree session started there next opens agy in the worktree made on the machine, straight on its prompt, though agy’s trust of the project does not reach into that folder (downloads agy and gh, spends nothing)', async ({
    env
  }) => {
    test.setTimeout(A_FIRST_AGY_AND_GH_DOWNLOAD_ON_THE_MACHINE_MS + 300_000)
    await withLab(
      env,
      async ({ app, page, lab }) => {
        expect(runOnTarget(lab, 'kuser', 'command -v agy || echo none').trim()).toBe('none')
        await addMachine(page, 'kt-key', 'kuser')
        const tabId = await agyTabAtItsPromptOn(page, 'kt-key', {
          drawn: HINT_UNDER_REAL_AGYS_INPUT_BOX_WHICH_ITS_INSTALLER_NEVER_PRINTS,
          within: A_FIRST_AGY_AND_GH_DOWNLOAD_ON_THE_MACHINE_MS
        })
        expect(agyPidOn(lab, 'kuser')).toBeGreaterThan(0)
        expect(runOnTarget(lab, 'kuser', '.local/bin/agy --version').trim()).toMatch(
          /^\d+\.\d+\.\d+$/
        )
        expect(
          lines(runOnTarget(lab, ANOTHER_USER_ON_THE_MACHINE, LOCAL_API_TOKENS_ANY_USER_SEES))
        ).toEqual([])
        const row = rowOfTab(page, tabId)
        await promptShowsWorkingThenDone(page, row, 'say the word')
        await expect(row).toContainText(STAND_IN_TITLE, { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
        const { id } = await boundAgyOn(page, 'kt-key')
        expect(
          runOnTarget(
            lab,
            'kuser',
            `cat .gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript.jsonl`
          )
        ).toContain(STAND_IN_REPLY)
        const asked = lines(
          runOnTarget(lab, 'kuser', `cat ${STAND_IN_LOG_OUTSIDE_THE_HOME_SEARCHED_FOR_THE_KEY}`)
        ).map((line) => JSON.parse(line) as { key: string; tools: number; asked: string })
        expect(asked.find((call) => call.tools === 0)?.asked).toContain('say the word')
        expect(asked.some((call) => call.tools > 0)).toBe(true)
        expect([...new Set(asked.map((call) => call.key))]).toEqual([E2E_AGY_ACCOUNT_KEY])

        await sendShortcut(app, 'shortcut:close-tab')
        await nothingOfTheTabRunsOn(lab, 'kuser')
        expect(filesHoldingTheKeyOn(lab, 'kuser')).toEqual([])

        await expect
          .poll(async () => (await wsMenuTexts(page, 'kt-key')).join(' | '), { timeout: 60_000 })
          .toContain('New worktree session')
        const inTheTree = await tabOpenedBy(page, async () => {
          await openWorktreeSession(page, 'kt-key')
          await worktreeDialog(page).locator('input').fill(WORKTREE)
          await chooseBackend(page, 'Antigravity')
        })
        await screenOf(page, inTheTree, AGY_DRAWS_ITS_PROMPT_MS).toContain(
          HINT_UNDER_REAL_AGYS_INPUT_BOX_WHICH_ITS_INSTALLER_NEVER_PRINTS
        )
        expect(
          runOnTarget(lab, 'kuser', `readlink /proc/${agyPidOn(lab, 'kuser')}/cwd`).trim()
        ).toBe(`/home/kuser/proj/.claude/worktrees/${WORKTREE}`)
      },
      (lab) => {
        runOnTarget(lab, 'kuser', COMMIT_THE_PROJECT)
        installCurlOnTarget(lab)
        startFakeGeminiOnTarget(
          lab,
          { title: STAND_IN_TITLE, reply: STAND_IN_REPLY },
          STAND_IN_LOG_OUTSIDE_THE_HOME_SEARCHED_FOR_THE_KEY,
          TURN_LONGER_THAN_A_MIRROR_PULL_MS
        )
        everyLoginOnTargetGets(
          lab,
          'GOOGLE_GEMINI_BASE_URL',
          `http://127.0.0.1:${FAKE_GEMINI_PORT}`
        )
        agyTrustsTheProjectAndFindsKoloftsNode(lab, 'kuser')
      }
    )
  })

  // AGY§10 AGY§11
  test('E-SSH-A17: a REAL agy on the Linux machine that answers while a command it started still runs in the background, then carries on by itself once that command ends, shows its row working again until its last answer (downloads agy, spends nothing)', async ({
    env
  }) => {
    test.setTimeout(A_FIRST_AGY_AND_GH_DOWNLOAD_ON_THE_MACHINE_MS + 300_000)
    await withLab(
      env,
      async ({ page, lab }) => {
        await addMachine(page, 'kt-key', 'kuser')
        const tabId = await agyTabAtItsPromptOn(page, 'kt-key', {
          drawn: HINT_UNDER_REAL_AGYS_INPUT_BOX_WHICH_ITS_INSTALLER_NEVER_PRINTS,
          within: A_FIRST_AGY_AND_GH_DOWNLOAD_ON_THE_MACHINE_MS
        })
        const row = rowOfTab(page, tabId)
        await runIn(page, centerTerm(page), `run_command: ${COMMAND_OUTLASTING_ITS_TURN}`)
        await expect(row).toHaveClass(/\bst-bg-run\b/, { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
        await expect
          .poll(() => modelCallsOn(lab), { timeout: A_TURN_THROUGH_THE_MIRROR_MS * 2 })
          .toBeGreaterThan(MODEL_CALLS_OF_THE_TURN_THAT_STARTED_IT)
        await expect(row).not.toHaveClass(/\bst-bg-run\b/, {
          timeout: A_TURN_THROUGH_THE_MIRROR_MS
        })
        await expect(row).toHaveClass(/\bst-working\b/, { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
        await page.waitForTimeout(A_LATER_MIRROR_PULL_HAS_LANDED_MS)
        expect(await row.getAttribute('class')).toMatch(/\bst-working\b/)
        await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
      },
      (lab) => {
        runOnTarget(lab, 'kuser', COMMIT_THE_PROJECT)
        installCurlOnTarget(lab)
        startFakeGeminiOnTarget(
          lab,
          { title: STAND_IN_TITLE, reply: STAND_IN_REPLY },
          STAND_IN_LOG_OUTSIDE_THE_HOME_SEARCHED_FOR_THE_KEY,
          MODEL_CALL_LONGER_THAN_SEVERAL_MIRROR_PULLS_MS
        )
        everyLoginOnTargetGets(
          lab,
          'GOOGLE_GEMINI_BASE_URL',
          `http://127.0.0.1:${FAKE_GEMINI_PORT}`
        )
        agyTrustsTheProjectAndFindsKoloftsNode(lab, 'kuser')
      }
    )
  })

  // AGY§13 AGY§16
  test('E-SSH-A18: of two background commands a REAL agy on the Linux machine left running, the one killed from its /tasks leaves the row at once while the other stays (downloads agy, spends nothing)', async ({
    env
  }) => {
    test.setTimeout(A_FIRST_AGY_AND_GH_DOWNLOAD_ON_THE_MACHINE_MS + 300_000)
    await withLab(
      env,
      async ({ page }) => {
        await addMachine(page, 'kt-key', 'kuser')
        const tabId = await agyTabAtItsPromptOn(page, 'kt-key', {
          drawn: HINT_UNDER_REAL_AGYS_INPUT_BOX_WHICH_ITS_INSTALLER_NEVER_PRINTS,
          within: A_FIRST_AGY_AND_GH_DOWNLOAD_ON_THE_MACHINE_MS
        })
        const row = rowOfTab(page, tabId)
        const running = row.locator('.ws-tab-parked')
        await runIn(page, centerTerm(page), 'run_command: sleep 900')
        await expect(running).toHaveText('↻ 1', { timeout: A_TURN_THROUGH_THE_MIRROR_MS * 2 })
        await runIn(page, centerTerm(page), 'run_command: sleep 901')
        await expect(running).toHaveText('↻ 2', { timeout: A_TURN_THROUGH_THE_MIRROR_MS * 2 })
        await expect
          .poll(async () => (await terminalText(page, tabId)).split(STAND_IN_REPLY).length - 1, {
            timeout: A_TURN_THROUGH_THE_MIRROR_MS
          })
          .toBe(2)
        await page.evaluate((id) => window.api.terminal.write(id, '/tasks\r'), tabId)
        await expect
          .poll(() => terminalText(page, tabId), { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
          .toContain('k Kill Task')
        await page.evaluate((id) => window.api.terminal.write(id, 'k'), tabId)
        await expect(running).toHaveText('↻ 1', { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
      },
      (lab) => {
        runOnTarget(lab, 'kuser', COMMIT_THE_PROJECT)
        installCurlOnTarget(lab)
        startFakeGeminiOnTarget(
          lab,
          { title: STAND_IN_TITLE, reply: STAND_IN_REPLY },
          STAND_IN_LOG_OUTSIDE_THE_HOME_SEARCHED_FOR_THE_KEY,
          TURN_LONGER_THAN_A_MIRROR_PULL_MS
        )
        everyLoginOnTargetGets(
          lab,
          'GOOGLE_GEMINI_BASE_URL',
          `http://127.0.0.1:${FAKE_GEMINI_PORT}`
        )
        agyTrustsTheProjectAndFindsKoloftsNode(lab, 'kuser')
      }
    )
  })

  // AGY§16 AGY§29
  test('E-SSH-A12: a REAL agy on the Linux machine, started from ⌘P with the title Assist gave, takes that title in its own list there, and its row keeps it while open, once its tab is closed and after Koloft starts again (downloads agy, spends nothing)', async ({
    env
  }) => {
    test.setTimeout(A_FIRST_AGY_AND_GH_DOWNLOAD_ON_THE_MACHINE_MS + 300_000)
    const TITLE = 'Lab named'
    await withLab(
      env,
      async ({ app, page, lab, quitKoloft, openKoloftAgain }) => {
        await addMachine(page, 'kt-key', 'kuser')
        await page.evaluate(() =>
          window.api.settings.set({
            sessionMethods: {
              defaultBackend: 'agy',
              enabled: { claude: true, codex: true, agy: true }
            }
          })
        )
        fs.writeFileSync(
          path.join(env.home, 'fake-claude-assist-reply'),
          JSON.stringify({ workspace: 3, worktree: 'main', title: TITLE, why: 'the lab project' })
        )
        const tabId = await tabOpenedBy(page, async () => {
          await sendShortcut(app, 'shortcut:command-palette')
          const askBox = page
            .locator('.modal.palette')
            .getByRole('textbox', { name: 'Ask or jump' })
          await expect(askBox).toBeFocused()
          await askBox.fill('say the word')
          await page.keyboard.press('Enter')
        })
        const row = rowOfTab(page, tabId)
        await expect(row).toHaveClass(/\bst-waiting\b/, {
          timeout: A_FIRST_AGY_AND_GH_DOWNLOAD_ON_THE_MACHINE_MS
        })
        await itsFirstTurnHasEndedOnItsRow(page, tabId)
        await expect(row).toHaveClass(/\bst-waiting\b/)
        await expect(row.locator('.ws-tab-title')).toHaveText(TITLE)
        const { id } = await boundAgyOn(page, 'kt-key')
        await expect
          .poll(
            () =>
              lines(
                runOnTarget(
                  lab,
                  'kuser',
                  `grep -l -r -F '${TITLE}' .gemini/antigravity-cli/annotations || true`
                )
              ),
            { timeout: A_TURN_THROUGH_THE_MIRROR_MS }
          )
          .toEqual([expect.stringContaining(id)])
        await sendShortcut(app, 'shortcut:close-tab')
        const cold = wsRows(page, 'kt-key').first()
        await expect(cold).toHaveClass(/\bcold\b/, { timeout: 60_000 })
        await expect(cold.locator('.ws-tab-title')).toHaveText(TITLE)
        await quitKoloft()
        const again = await openKoloftAgain()
        await expect(wsRows(again, 'kt-key').first().locator('.ws-tab-title')).toHaveText(TITLE, {
          timeout: 60_000
        })
      },
      (lab) => {
        installCurlOnTarget(lab)
        startFakeGeminiOnTarget(
          lab,
          { title: STAND_IN_TITLE, reply: STAND_IN_REPLY },
          STAND_IN_LOG_OUTSIDE_THE_HOME_SEARCHED_FOR_THE_KEY,
          TURN_LONGER_THAN_A_MIRROR_PULL_MS
        )
        everyLoginOnTargetGets(
          lab,
          'GOOGLE_GEMINI_BASE_URL',
          `http://127.0.0.1:${FAKE_GEMINI_PORT}`
        )
        agyTrustsTheProjectAndFindsKoloftsNode(lab, 'kuser')
      }
    )
  })

  // AGY§25 PLATFORM§33
  test('E-SSH-A16: a REAL agy on the Linux machine, through its own shell tool, drives its Workbench browser with the playwright-cli Koloft fetched there, even with its open written together with another command, as agy runs it outside any sandbox, through an ssh -R on the tab’s connection, whose page snapshot lands under ~/.koloft there, where agy reads it, and not in the project; and the address goes once browser control is switched off; the same shell tool finds Koloft’s gh first, and its gh repo delete waits for the owner, whose no it hears while the machine’s gh never ran (downloads agy and playwright-cli, spends nothing)', async ({
    env
  }) => {
    test.setTimeout(A_FIRST_AGY_AND_GH_DOWNLOAD_ON_THE_MACHINE_MS + 300_000)
    const server = await startEchoServer()
    env.extraArgs.push(hostResolverSwitch([LAB_PAGE_HOST_THAT_IS_NOT_THE_MAC]))
    seedSettings(env, { skipPermissions: true })
    try {
      await withLab(
        env,
        async ({ page, lab }) => {
          await addMachine(page, 'kt-key', 'kuser')
          const tabId = await agyTabAtItsPromptOn(page, 'kt-key', {
            drawn: HINT_UNDER_REAL_AGYS_INPUT_BOX_WHICH_ITS_INSTALLER_NEVER_PRINTS,
            within: A_FIRST_AGY_AND_GH_DOWNLOAD_ON_THE_MACHINE_MS
          })
          const address = (): string =>
            runOnTarget(lab, 'kuser', `cat .koloft/tabs/${tabId}.cdp 2>/dev/null; true`)
          await expect
            .poll(address, { timeout: BACKGROUND_CONNECT_MS })
            .toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/cdp\/[0-9a-f]{32}$/)

          const title = `lab-${Date.now().toString(36)}`
          const url = server
            .page('/lab', `<title>${title}</title><body>from the lab</body>`)
            .replace('127.0.0.1', LAB_PAGE_HOST_THAT_IS_NOT_THE_MAC)
          await runIn(
            page,
            centerTerm(page),
            `run_command: playwright-cli open ${url} && cat ../.koloft/playwright-output/*/page-*.yml`
          )
          await expect
            .poll(() => commandOutputsOn(lab), { timeout: A_PLAYWRIGHT_CLI_FETCH_AND_OPEN_MS })
            .toContainEqual(expect.stringContaining(`Page Title: ${title}`))
          await expect(page.locator(BROWSER.drivenTab)).toHaveCount(1, { timeout: 30_000 })
          const opened = commandOutputsOn(lab).find((out) => out.includes(`Page Title: ${title}`))!
          expect(/\[Snapshot\]\(([^)]+)\)/.exec(opened)![1]).toContain(
            `.koloft/playwright-output/${tabId}/`
          )
          expect(opened).toContain('from the lab')
          expect(runOnTarget(lab, 'kuser', 'ls -A proj')).not.toContain('.playwright-cli')

          await page.evaluate(() => window.api.settings.set({ browserControl: false }))
          await expect.poll(address, { timeout: BACKGROUND_CONNECT_MS }).toBe('')

          await runIn(page, centerTerm(page), 'run_command: command -v gh')
          await expect
            .poll(() => commandOutputsOn(lab), { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
            .toContainEqual(expect.stringMatching(KOLOFTS_GH_ON_A_MACHINE))
          await runIn(page, centerTerm(page), `run_command: ${DELETE_DOOMED}`)
          await ownerDeclinesDeletingDoomed(page, A_TURN_THROUGH_THE_MIRROR_MS)
          await expect
            .poll(() => commandOutputsOn(lab), { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
            .toContainEqual(expect.stringMatching(TOLD_NOT_TO_RETRY_OR_GO_AROUND))
          expect(
            runOnTarget(lab, 'kuser', 'cat /tmp/gh-calls.txt 2>/dev/null; true')
          ).not.toContain('[repo][delete]')
        },
        (lab) => {
          installRecordingGhOnTarget(env, lab)
          installCurlOnTarget(lab)
          startFakeGeminiOnTarget(
            lab,
            { title: STAND_IN_TITLE, reply: STAND_IN_REPLY },
            STAND_IN_LOG_OUTSIDE_THE_HOME_SEARCHED_FOR_THE_KEY,
            TURN_LONGER_THAN_A_MIRROR_PULL_MS
          )
          everyLoginOnTargetGets(
            lab,
            'GOOGLE_GEMINI_BASE_URL',
            `http://127.0.0.1:${FAKE_GEMINI_PORT}`
          )
          agyTrustsTheProjectAndFindsKoloftsNode(lab, 'kuser')
        }
      )
    } finally {
      await server.close()
    }
  })

  // AGY§26
  test('E-SSH-A20: on a machine whose ~/.gemini settings have permissions of their own, a command a REAL agy there was told to always allow (Persist to settings.json) in one tab runs with no ask in the next tab, and the owner’s own rule is still there (downloads agy, spends nothing)', async ({
    env
  }) => {
    test.setTimeout(A_FIRST_AGY_AND_GH_DOWNLOAD_ON_THE_MACHINE_MS + 300_000)
    const OWNERS_RULE = 'command(ls)'
    const SAVED_RULE = 'command(touch)'
    const madeInTheProject = (lab: SshLab, file: string): boolean =>
      runOnTarget(lab, 'kuser', `test -e proj/${file} && echo made || true`).trim() === 'made'
    const ACCOUNT_SETTINGS = `.koloft/agy/${E2E_AGY_ACCOUNT}/antigravity-cli/settings.json`
    const allowedOn = (lab: SshLab): string[] =>
      (
        JSON.parse(runOnTarget(lab, 'kuser', `cat ${ACCOUNT_SETTINGS}`)) as {
          permissions?: { allow?: string[] }
        }
      ).permissions?.allow ?? []
    seedSettings(env, { skipPermissions: false })
    await withLab(
      env,
      async ({ app, page, lab }) => {
        await addMachine(page, 'kt-key', 'kuser')
        const first = await agyTabAtItsPromptOn(page, 'kt-key', {
          drawn: HINT_UNDER_REAL_AGYS_INPUT_BOX_WHICH_ITS_INSTALLER_NEVER_PRINTS,
          within: A_FIRST_AGY_AND_GH_DOWNLOAD_ON_THE_MACHINE_MS
        })
        await runIn(page, centerTerm(page), 'run_command: touch plum-first')
        await screenOf(page, first, A_TURN_THROUGH_THE_MIRROR_MS).toContain(
          'Persist to settings.json'
        )
        await page.evaluate((id) => window.api.terminal.write(id, '3'), first)
        await expect
          .poll(() => madeInTheProject(lab, 'plum-first'), {
            timeout: A_TURN_THROUGH_THE_MIRROR_MS
          })
          .toBe(true)
        await expect
          .poll(() => allowedOn(lab), { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
          .toContain(SAVED_RULE)
        await expect(rowOfTab(page, first)).toHaveClass(/\bst-waiting\b/, {
          timeout: A_TURN_THROUGH_THE_MIRROR_MS
        })
        await sendShortcut(app, 'shortcut:close-tab')
        await nothingOfTheTabRunsOn(lab, 'kuser')

        await agyTabAtItsPromptOn(page, 'kt-key', {
          drawn: HINT_UNDER_REAL_AGYS_INPUT_BOX_WHICH_ITS_INSTALLER_NEVER_PRINTS,
          within: AGY_DRAWS_ITS_PROMPT_MS
        })
        expect(allowedOn(lab)).toEqual(expect.arrayContaining([SAVED_RULE, OWNERS_RULE]))
        await runIn(page, centerTerm(page), 'run_command: touch plum-second')
        await expect
          .poll(() => madeInTheProject(lab, 'plum-second'), {
            timeout: A_TURN_THROUGH_THE_MIRROR_MS
          })
          .toBe(true)
      },
      (lab) => {
        installCurlOnTarget(lab)
        startFakeGeminiOnTarget(
          lab,
          { title: STAND_IN_TITLE, reply: STAND_IN_REPLY },
          STAND_IN_LOG_OUTSIDE_THE_HOME_SEARCHED_FOR_THE_KEY,
          TURN_LONGER_THAN_A_MIRROR_PULL_MS
        )
        everyLoginOnTargetGets(
          lab,
          'GOOGLE_GEMINI_BASE_URL',
          `http://127.0.0.1:${FAKE_GEMINI_PORT}`
        )
        agyTrustsTheProjectAndFindsKoloftsNode(lab, 'kuser', {
          permissions: { allow: [OWNERS_RULE] }
        })
      }
    )
  })

  // AGY§10 AGY§16 AGY§29
  test('E-SSH-A22: a REAL agy on the Linux machine whose model asks for four commands in one reply is answered one by one from a session on this Mac: the row names the command in the box on the screen each time, a yes runs that one alone, a yes with the code of one answered in the terminal meanwhile runs nothing and is shown the command that answers the next, and words in place of a yes keep that command from running and reach the model (downloads agy, spends nothing)', async ({
    env
  }) => {
    test.setTimeout(A_FIRST_AGY_AND_GH_DOWNLOAD_ON_THE_MACHINE_MS + 420_000)
    const WORDS_IN_PLACE_OF_A_YES = 'leave that one out'
    seedSettings(env, { skipPermissions: false })
    await withLab(
      env,
      async ({ page, lab }) => {
        const senderTab = await aClaudeTabToSendFrom(page)
        await addMachine(page, 'kt-key', 'kuser')
        const agyTab = await agyTabAtItsPromptOn(page, 'kt-key', {
          drawn: HINT_UNDER_REAL_AGYS_INPUT_BOX_WHICH_ITS_INSTALLER_NEVER_PRINTS,
          within: A_FIRST_AGY_AND_GH_DOWNLOAD_ON_THE_MACHINE_MS
        })
        await promptShowsWorkingThenDone(page, rowOfTab(page, agyTab), 'say the word')
        const { id } = await boundAgyOn(page, 'kt-key')
        await realAgysAsksOfOneReplyAreAnsweredOneByOne(
          { page, agyTab, agyId: id, senderTab, overSsh: true },
          (files) => {
            const there = lines(runOnTarget(lab, 'kuser', 'ls -A proj'))
            return files.filter((file) => there.includes(file))
          },
          WORDS_IN_PLACE_OF_A_YES
        )
        expect(standInLogEmptyUntilItsFirstRequest(lab).at(-1)).toContain(WORDS_IN_PLACE_OF_A_YES)
      },
      (lab) => {
        runOnTarget(lab, 'kuser', COMMIT_THE_PROJECT)
        installCurlOnTarget(lab)
        startFakeGeminiOnTarget(
          lab,
          { title: STAND_IN_TITLE, reply: STAND_IN_REPLY },
          STAND_IN_LOG_OUTSIDE_THE_HOME_SEARCHED_FOR_THE_KEY,
          TURN_LONGER_THAN_A_MIRROR_PULL_MS
        )
        everyLoginOnTargetGets(
          lab,
          'GOOGLE_GEMINI_BASE_URL',
          `http://127.0.0.1:${FAKE_GEMINI_PORT}`
        )
        agyTrustsTheProjectAndFindsKoloftsNode(lab, 'kuser')
      }
    )
  })

  // AGY§8 PLATFORM§34
  test('E-SSH-A21: koloft session read of an Antigravity session open on the machine, where agy’s old conversations take far more than one copy to come over, soon prints its answer, while the old ones are still coming over', async ({
    env
  }) => {
    await withLab(
      env,
      async ({ page }) => {
        const soon = { timeout: A_FEW_SYNC_ROUNDS_THAT_EACH_RUN_OUT_OF_TIME_MS }
        await startSessionIn(page, 'ws-a', { method: 'Claude' })
        const [beside] = await termIds(page)
        await addMachine(page, 'kt-key', 'kuser')
        await agyTabAtItsPromptOn(page, 'kt-key')
        await runIn(page, centerTerm(page), 'where are the plums')
        const { id } = await boundAgyOn(page, 'kt-key')
        const oldOnesHere = oldSessionsCopiedFromTarget(env)
        await expect
          .poll(async () => {
            await koloftInSession(page, beside, `session read ${id}`)
            return terminalText(page, beside)
          }, soon)
          .toContain('Answer to: where are the plums')

        await expect.poll(() => oldSessionsCopiedFromTarget(env), soon).toBeGreaterThan(oldOnesHere)
        expect(oldSessionsCopiedFromTarget(env)).toBeLessThan(OLD_SESSIONS_ON_TARGET)
      },
      (lab) => {
        fakeAgyOnTheMachine(lab, ['kuser'])
        giveTargetOldSessionsThatTakeManyCopies(
          lab,
          (id) => `.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript.jsonl`
        )
      }
    )
  })

  // ADR-0066 ADR-0067 AGY§16 AGY§43
  test("E-SSH-A24: while the signed list names no Antigravity, a tab on a machine runs the person's own agy and Koloft puts none there; once it names one, the next tab runs that version from Koloft's own folder there, its self-update off, and a notice names the machine and says theirs is newer; once that version is taken back for one that does not download, the next tab runs theirs and a notice says why; each takes the token of its API the way its own version does, and every tab goes on with the program it started on", async ({
    env
  }) => {
    const theirs = '1.5.9'
    const theirsUpdated = '99.0.0'
    const listed = '98.0.0'
    const listedInItsPlace = '98.1.0'
    const theirProgram = '/usr/local/bin/agy'
    const koloftsFolder = '/home/kuser/.koloft/agy-cli'
    const server = await startListServer()
    const start = Date.now()
    server.serves(listMade(start, {}))
    koloftReadsItsListFrom(server, env)
    const koloftReadsThat = async (list: string): Promise<void> => {
      server.serves(list)
      const read = path.join(env.userData, 'agent-versions.txt')
      await expect
        .poll(() => fs.existsSync(read) && fs.readFileSync(read, 'utf8'), { timeout: 30_000 })
        .toBe(list)
    }
    const theirsBecomes = (lab: SshLab, version: string): string =>
      runOnTargetAsRoot(lab, `printf ${version} > /usr/local/bin/fake-agy-version`)
    try {
      await withLab(
        env,
        async ({ page, lab }) => {
          await page.evaluate(() => {
            const w = window as unknown as { __toasts: string[] }
            w.__toasts = []
            window.api.toast.onShow((text) => w.__toasts.push(text))
          })
          const noticesOfTheMachine = (): Promise<string[]> =>
            page.evaluate(() =>
              (window as unknown as { __toasts: string[] }).__toasts.filter((text) =>
                text.startsWith('On kt-key: ')
              )
            )
          const newTab = async (): Promise<AgyCall> => {
            const before = agyLaunchesOn(lab, 'kuser').length
            await newAgyTabOn(page, 'kt-key')
            await expect
              .poll(() => agyLaunchesOn(lab, 'kuser').length, {
                timeout: AGY_STARTS_AFTER_ITS_DOWNLOAD_AND_THE_LOOK_AT_THE_SETTINGS_MS
              })
              .toBe(before + 1)
            return agyLaunchesOn(lab, 'kuser')[before]
          }
          const updatesItself = ({ env }: AgyCall): boolean =>
            env.AGY_CLI_DISABLE_AUTO_UPDATE !== 'true'
          const takesItsTokenAsAFlag = ({ argv }: AgyCall): boolean =>
            argv.some((arg) => arg.startsWith('--csrf_token='))
          const theirSum = runOnTarget(lab, 'kuser', `sha256sum ${theirProgram}`)
          await addMachine(page, 'kt-key', 'kuser')

          const first = await newTab()
          expect(first.program).toBe(theirProgram)
          expect(updatesItself(first)).toBe(true)
          expect(takesItsTokenAsAFlag(first)).toBe(true)
          expect(runOnTarget(lab, 'kuser', `ls -A ${koloftsFolder} 2>/dev/null || true`)).toBe('')
          expect(await noticesOfTheMachine()).toEqual([])

          theirsBecomes(lab, theirsUpdated)
          await koloftReadsThat(
            listMade(start + 1000, { agy: [{ version: listed, koloft: '0.1.0' }] })
          )
          const second = await newTab()
          expect(second.program).toBe(`${koloftsFolder}/${listed}/agy`)
          expect(updatesItself(second)).toBe(false)
          expect(takesItsTokenAsAFlag(second)).toBe(false)
          const saysTheirsIsNewer = `On kt-key: Koloft runs Antigravity CLI ${listed}, the version it is tested with. Your own is ${theirsUpdated}, so models and features that are new in it may be missing here.`
          await expect
            .poll(noticesOfTheMachine, { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
            .toEqual([saysTheirsIsNewer])

          theirsBecomes(lab, theirs)
          await koloftReadsThat(
            listMade(start + 2000, {
              agy: [listed, listedInItsPlace].map((version) => ({ version, koloft: '0.1.0' })),
              bad: { agy: [listed] }
            })
          )
          const third = await newTab()
          expect(third.program).toBe(theirProgram)
          expect(updatesItself(third)).toBe(true)
          expect(takesItsTokenAsAFlag(third)).toBe(true)
          const saysWhyNot = `On kt-key: This session runs Antigravity CLI ${theirs}. Koloft is tested with ${listedInItsPlace}, which could not be put on this machine: api.github.com did not give the checksum of the download.`
          await expect
            .poll(noticesOfTheMachine, { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
            .toEqual([saysTheirsIsNewer, saysWhyNot])
          expect(await partsCutOff(page.locator('.toast', { hasText: saysWhyNot }))).toEqual([])

          runOnTarget(lab, 'kuser', `kill -0 ${first.pid} ${second.pid} ${third.pid}`)
          expect(runOnTarget(lab, 'kuser', `sha256sum ${theirProgram}`)).toBe(theirSum)
        },
        (lab) => {
          fakeAgyOnTheMachine(lab, ['kuser'])
          theirsBecomes(lab, theirs)
          onlyThisAgyDownloadsOnTarget(env, lab, listed)
        }
      )
    } finally {
      await server.stop()
    }
  })
})
