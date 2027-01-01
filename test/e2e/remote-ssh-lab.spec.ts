import { execFileSync } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import http from 'http'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import {
  E2E_CLAUDE_ACCOUNT,
  E2E_CLAUDE_ACCOUNT_KEY,
  HAVE_REAL_GH,
  NEEDS_REAL_GH,
  addCodexAccount,
  addCopyOfCodexLoginThatCannotRefresh,
  addKeychainEntry,
  installAgy,
  installCodex,
  installRealGhThatOnlyReads,
  seedSettings,
  setGithubFixture,
  type E2EEnv
} from './helpers/env'
import {
  PR_3_CHECKS_LINE,
  PR_3_FAILING_CHECK_PASTE_HEAD,
  PR_3_FIRST_ERROR_LINE,
  PR_3_NPM_ERROR,
  PR_3_OF_KOLOFT,
  WORKBENCH,
  artifactBody,
  claudePromptsIn,
  claudeRepliesIn,
  claudeSkillListingsIn,
  claudeLastRepliesOfEndedTurnsIn,
  claudeToolResultsIn,
  declineEachQuestionThatEndsATurn,
  layoutState,
  outsideThePaste,
  putCommentOnFirstHunkInSession,
  seedWorkbenchDefault,
  showBrowse,
  waitPanelAttached
} from './helpers/workbench'
import { listMade, startListServer } from './helpers/agentVersionList'
import { rowsWithSub } from './helpers/blackbox'
import { koloftInSession } from './helpers/remoteTab'
import { startFakeDiscord, type FakePost, type FakeThread } from './helpers/fakeDiscord'
import {
  codexCalls,
  codexsOwnScreenShowsItsTurnEnded,
  everythingTheStandInModelGot,
  makeTheOldConversations,
  oldConversationsGoBackToThePerson,
  outsideTheSandbox,
  whatAWriteOutsideTheSandboxMeets,
  writesOnlyAfterThePersonSaysYes,
  type WriteOutsideTheSandbox
} from './helpers/codex'
import { lastTurnPermissionsIn, whoApprovedInTheLastTurnIn } from './helpers/codexRollout'
import { descriptionsOfTheSkillsKoloftWrote } from './helpers/koloftSkills'
import { showRunHistory } from './helpers/cron'
import {
  claudeTypedInTheWorkbenchShellIs,
  koloftReadsItsListFrom,
  tabSays
} from './helpers/ownCopy'
import { closeRefusedSinceGitCannotReadItsFolder, koloftRunIn } from './helpers/remoteTab'
import { defaultControlDir } from '../../src/main/remote/ssh'
import {
  BROWSER,
  addressValue,
  guestByUrl,
  guestContents,
  newWebTab,
  tabByTitle,
  typeInAddressBar
} from './helpers/browser'
import {
  hostResolverSwitch,
  portFreeOnTheMac,
  servesAFolderOn,
  startEchoServer
} from './helpers/fixtureServer'
import { portOffset } from '../../src/shared/worktreeName'
import { SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import { theOpenTabAsKoloftSavedIt } from './helpers/restartTabs'
import {
  addWorkspace,
  agentShell,
  boundSessionId,
  agyConversationOnceFirstTurnEnded,
  listeningPortsOf,
  centerTerm,
  chooseBackend,
  closeMenu,
  FAKE_SESSION_TITLE,
  INCLUDED_ENV,
  fetchNowInGitPanel,
  openGitPanel,
  menuItemTexts,
  newSessionInWith,
  notesOnDisk,
  openMenu,
  openSessionTerminal,
  openWorktreeSession,
  panelTerm,
  runIn,
  sendShortcut,
  snap,
  startSessionIn,
  switchToRow,
  terminalText,
  termIds,
  waitBooted,
  waitConductorStarted,
  worktreeDialog,
  wsGroup,
  wsMenuTexts,
  wsRows,
  type ClaudeCall
} from './helpers/p1'
import {
  CODEX_ROOM_FOR_EVERY_HELPER_SINCE_THE_MODEL_CLOSES_NONE,
  WAYS_CLAUDE_CODE_ASKS_FOR_SEVERAL,
  WAYS_CODEX_ASKS_FOR_SEVERAL,
  claudeTellsWhatItAsksFor,
  eachAnswerReachesTheAskTheRowNames,
  roundsMs,
  signClaudeInToAStandInModel
} from './helpers/severalAsks'
import {
  DELETE_DOOMED,
  KOLOFTS_GH_ON_A_MACHINE,
  TOLD_NOT_TO_RETRY_OR_GO_AROUND,
  ownerDeclinesDeletingDoomed
} from './helpers/writeAsks'
import {
  FAKE_MESSAGES_PORT,
  LINUX_CLAUDE,
  FAKE_MODEL_SAYS_ONCE_ITS_TOOL_ANSWERED,
  HAVE_LINUX_CLAUDE,
  HAVE_LINUX_CLAUDE_BINARY,
  NEEDS_LINUX_CLAUDE,
  NEEDS_LINUX_CLAUDE_BINARY,
  PLAYWRIGHT_MCP_THE_OWNER_ADDED,
  agyTrustsTheProjectAndFindsKoloftsNode,
  codexConversationOnTarget,
  dockerAvailable,
  FAKE_RESPONSES_PORT,
  OUTSIDE_THE_PROJECT_ON_TARGET,
  fakeClaudeOnTheNoNodeMachineNeedsNoNodeAsTheRealOne,
  giveTargetOldSessionsThatTakeManyCopies,
  installCurlOnTarget,
  installCurlThatNeverAnswersOnTarget,
  installClaudeOnTheMachine,
  installFakeCodexOnTarget,
  installLabSsh,
  installOnTarget,
  installRecordingGhOnTarget,
  startFakeMessagesOnTarget,
  startFakeResponsesOnTarget,
  startModelAskingSeveralAtOnceOnTarget,
  LAB_PASSWORD,
  OLD_SESSIONS_ON_TARGET,
  leaveTheNoNodeMachineBare,
  letKuserInstallWithNoPassword,
  loginsAccepted,
  oldSessionsCopiedFromTarget,
  onlyThisClaudeDownloadsOnTarget,
  remoteKeyFor,
  runOnBastion,
  runOnTarget,
  runOnTargetAsRoot,
  runOnTargetWhileServing,
  servePageOnTarget,
  startSshLab,
  stopMachine,
  stopSshLab,
  takePackagesAway,
  transcriptOnTarget,
  useRealClaudeOnTheMachine,
  useRealClaudeWithPlaywrightMcpAndAFakeModelOnTheMachine,
  type LabAlias,
  type SshLab
} from './helpers/docker'

const BACKGROUND_CONNECT_MS = 45_000
const A_FEW_SYNC_ROUNDS_THAT_EACH_RUN_OUT_OF_TIME_MS = 45_000
const A_RESUME_THAT_WENT_ON_WOULD_HAVE_OPENED_ITS_TAB_BY_MS = 3000
const LAB_PAGE_HOST_THAT_IS_NOT_THE_MAC = 'lab-page.test'
const TEN_SYNC_ROUNDS_WITH_TABS_OPEN_MS = 20_000
const LOGINS_OF_THE_FIRST_FULL_ROUND_SETTLE_MS = 5000
const README = (user: string): string => `# Lab project\n\nkoloft-ssh-lab marker for ${user}.\n`
const A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS = 180_000
const A_PASTE_THAT_SENT_ITSELF_WOULD_HAVE_STARTED_A_TURN_BY_MS = 5_000
const REPLY_WORD = 'PLUM'
const ECHO_THE_PORT_OFFSET_WITH_BASH =
  'Run this shell command exactly once with your Bash tool: echo "$KOLOFT_PORT_OFFSET" — then reply with only the number it printed. Do nothing else.'
const ENTERS_BEFORE_GIVING_UP = 3
const TYPED_TEXT_SETTLES_IN_THE_INPUT_BOX_MS = 1_000
const A_SUBMITTED_PROMPT_REACHES_THE_TRANSCRIPT_MS = 15_000
const COMMIT_THE_PROJECT =
  'cd proj && printf "NOTES.md\\n" > .gitignore && git init -q && git add -A' +
  ' && git -c user.email=lab@koloft.test -c user.name=lab commit -qm base'
const COMMIT_THE_PROJECT_WITH_AN_INCLUDED_ENV =
  'cd proj && printf "NOTES.md\\n.env\\n" > .gitignore && printf ".env\\n" > .worktreeinclude' +
  ' && git init -q && git add -A && git -c user.email=lab@koloft.test -c user.name=lab commit -qm base'
const COMMIT_THE_PROJECT_THEN_EDIT_THE_README = `${COMMIT_THE_PROJECT} && printf "edited\\n" >> README.md`
const CLAUDE_HAS_THE_TOOLS_OF_ITS_MCP_SERVER_MS = 6_000
const A_NEW_BROWSER_ADDRESS_IS_SEEN_ON_THE_MACHINE_MS = 2_000
const PORT_ANOTHER_ACCOUNT_HOLDS = 8099
const DIALLED_ANOTHER_ACCOUNTS_PORT = '/tmp/dialled-another-accounts-port'
const cutEverySshConnectionOf = (user: string): string =>
  `pkill -u ${user} -f '^sshd(-session)?: ${user}' || true`
const CUT_EVERY_SSH_CONNECTION = cutEverySshConnectionOf('kuser')
const A_CUT_LINK_SHOWS_ON_THE_DOT_MS = 90_000
const BROWSER_RELAYS_RUNNING = "ps -eo args= | grep '[b]rowser-relay' || true"
const OWNER_LAST_WORDS = 'make the sidebar a little darker'
const NOT_ASCII = '中文 ⏺ …'
const NOT_ASCII_FILE = '中文.txt'
const DISCORD_OWNER = { id: '555', username: 'letian' }
const DISCORD_CHANNEL = '222'
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_HEIGHT_AT = 20
const TALL_PAGE_PX = 2000

function mirroredSaidFiles(env: E2EEnv): string[] {
  const root = path.join(env.userData, 'remote')
  if (!fs.existsSync(root)) return []
  return fs
    .readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.said'))
    .map((f) => fs.readFileSync(path.join(root, f), 'utf8'))
}
const RUN_FOLDERS = 'proj/.claude/worktrees'
const REMOVAL_STILL_RUNNING_ON_THE_MACHINE_MS = 20_000
const A_ROW_LEAVING_ITS_WORKTREE_GOES_WITHIN_MS = 8000
const A_TAB_EXIT_AND_A_SYNC_ROUND_SETTLE_MS = 6000
const A_FIRST_NODE_AND_GH_DOWNLOAD_ON_THE_MACHINE_MS = 240_000
const NO_RSYNC_AND_WHAT_TO_DO = /This machine has no rsync; start a session there to install it/
const A_CLOSED_RUN_LEAVES_THE_MACHINE_AND_IS_TIDIED_MS = 90_000
const COMMIT_THE_PROJECT_THEN_PUBLISH_TWO_MORE_TO_ITS_ORIGIN = [
  'set -e',
  'G="git -c user.email=lab@koloft.test -c user.name=lab"',
  'cd proj && git init -q -b main && git add -A && $G commit -qm base',
  'git clone -q --bare . "$HOME/origin.git"',
  'git remote add origin "$HOME/origin.git" && git fetch -q origin',
  'git clone -q "$HOME/origin.git" "$HOME/pub" && cd "$HOME/pub"',
  'for n in 1 2; do echo $n > up$n.txt; git add -A; $G commit -qm $n; done',
  'git push -q origin main'
].join('\n')

const KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS = 45_000
const KOLOFT_SEES_THE_WAITING_COMMAND_RUN_ON_THE_MACHINE_MS = 6000
const A_STOPPED_COMMAND_CLOSES_ITS_ASK_MS = 20_000
const ONE_COMMAND_CODEX_RUNS_ON_THE_MACHINE_MS = 30_000
const REAL_CODEX = process.env.KOLOFT_SMOKE_CODEX ?? ''
const REAL_CODEX_AUTH = process.env.KOLOFT_SMOKE_CODEX_AUTH ?? ''
const A_FIRST_CODEX_INSTALL_ON_THE_MACHINE_MS = 300_000
const PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS = 1_000
const KEEP_THE_MODEL_CHOICE = '2. Use existing model'
// CODEX§14
const A_RETIRING_MODEL_KOLOFT_SWITCHES_FROM = 'retires on'
const aModelPageKoloftLeavesAlone = (screen: string): boolean =>
  screen.includes(KEEP_THE_MODEL_CHOICE) && !screen.includes(A_RETIRING_MODEL_KOLOFT_SWITCHES_FROM)
const REFUSED_AN_OPEN_THAT_CANNOT_START_A_BROWSER =
  'playwright-cli did not run: this command cannot write /home/kuser/.cache/ms-playwright'
// CODEX§16
const NO_SANDBOX_DOCKER_CANNOT_MAKE_ONE =
  'sandbox_mode = "danger-full-access"\napproval_policy = "never"\n'
const TOUCH_OUTSIDE_THE_PROJECT = 'touch ../.koloft/written-from-the-sandbox'
const IN_THE_SANDBOX_CODEX_STARTS_IN =
  'sandbox_mode = "workspace-write"\napproval_policy = "on-request"\n'
const THE_LAB_PROJECT_IS_TRUSTED = '[projects."/home/kuser/proj"]\ntrust_level = "trusted"\n'
const STAND_IN_MODEL_CONFIG = [
  'model = "gpt-5.5"',
  'model_provider = "stand-in"',
  'sandbox_mode = "danger-full-access"',
  'approval_policy = "never"',
  '[model_providers.stand-in]',
  'name = "stand-in"',
  `base_url = "http://127.0.0.1:${FAKE_RESPONSES_PORT}/v1"`,
  'wire_api = "responses"',
  THE_LAB_PROJECT_IS_TRUSTED
].join('\n')
// CODEX§4 CODEX§17
const NAMES_THE_AGENT_ROLES_IN_THE_FIRST_REQUEST = 'features.multi_agent_v2 = true\n'
// CODEX§15
const MADE_UP_CODEX_API_KEY = 'sk-not-a-real-key'
const A_MADE_UP_API_KEY_CODEX_READS_AS_SIGNED_IN = JSON.stringify({
  OPENAI_API_KEY: MADE_UP_CODEX_API_KEY
})
const AN_OLDER_KOLOFTS_CODEX_API_KEY = 'sk-left-by-an-older-koloft'
const MACHINES_FOR_THE_KOLOFT_COMMAND: [LabAlias, string][] = [
  ['kt-key', 'kuser'],
  ['kt-few', 'muser'],
  ['kt-tcsh', 'tuser'],
  ['kt-fish', 'fuser']
]
const ONE_MACHINE_PER_LOGIN_SHELL: {
  alias: LabAlias
  user: string
  shell: string
  hasAnRcFileTheLoginNames: boolean
}[] = [
  { alias: 'kt-key', user: 'kuser', shell: 'bash', hasAnRcFileTheLoginNames: false },
  { alias: 'kt-tcsh', user: 'tuser', shell: 'tcsh', hasAnRcFileTheLoginNames: false },
  { alias: 'kt-fish', user: 'fuser', shell: 'fish', hasAnRcFileTheLoginNames: false },
  { alias: 'kt-dash', user: 'duser', shell: 'sh', hasAnRcFileTheLoginNames: true },
  { alias: 'kt-ksh', user: 'kshuser', shell: 'ksh', hasAnRcFileTheLoginNames: true },
  { alias: 'kt-mksh', user: 'mkuser', shell: 'mksh', hasAnRcFileTheLoginNames: true }
]
const SLEEP_AS_ITS_OWN_PROGRAM_EVEN_IN_KSH93 = '/bin/sleep 60'
const WHAT_THE_LAB_USERS_RC_FILE_SETS = 'rc=login-rc-ran'
const A_SHELL_REPORT_FROM_THE_MACHINE_MS = 30_000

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
}

async function withLab(
  env: E2EEnv,
  body: (ctx: Lab) => Promise<void>,
  beforeLaunch?: (lab: SshLab) => void,
  machines: {
    noNode?: boolean
    targetCanMakeASandbox?: boolean
    declineEachClosingQuestion?: boolean
  } = {}
): Promise<void> {
  const lab = await startSshLab(env, machines)
  let stopDeclining = (): void => undefined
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
    const opened = await open()
    // CC§2 CC§37
    if (machines.declineEachClosingQuestion)
      stopDeclining = declineEachQuestionThatEndsATurn(opened.page)
    await body({
      ...opened,
      lab,
      quitKoloft,
      openKoloftAgain: async () => (await open()).page
    })
  } finally {
    stopDeclining()
    await quitKoloft()
    stopSshLab(lab, defaultControlDir())
  }
}

const filesHoldingTheKeyOn = (
  lab: SshLab,
  user: string,
  keys = [E2E_CLAUDE_ACCOUNT_KEY],
  under = '.koloft'
): string[] =>
  runOnTarget(
    lab,
    user,
    `grep -rl ${keys.map((key) => `-e '${key}'`).join(' ')} ${under} 2>/dev/null || true`
  )
    .split('\n')
    .filter(Boolean)

const tabScriptsRunningOn = (lab: SshLab, user: string): string[] =>
  runOnTarget(lab, user, "ps -eo args= | grep -e '[.]koloft/tabs/' || true")
    .split('\n')
    .filter(Boolean)

async function newClaudeTabOn(page: Page, alias: LabAlias): Promise<string> {
  const before = await termIds(page)
  await openMenu(page, page.locator('.ws-head', { hasText: alias }))
  await page.locator('.menu .mi', { hasText: 'New session' }).click()
  let tabId = ''
  await expect
    .poll(async () => (tabId = (await termIds(page)).find((id) => !before.includes(id)) ?? ''), {
      timeout: 60_000
    })
    .not.toBe('')
  return tabId
}

const answersItsFirstMessage = (page: Page, tabId: string): Promise<void> =>
  expect
    .poll(() => terminalText(page, tabId), { timeout: 60_000 })
    .toContain('[fake-claude] answered: hi')

async function startsWithin(page: Page, tabId: string, timeout: number): Promise<void> {
  const row = page.locator(`.ws-tab[data-tab-id="${tabId}"]`)
  await expect
    .poll(
      async () =>
        /\bst-waiting\b/.test(((await row.count()) && (await row.getAttribute('class'))) || '')
          ? 'started'
          : await terminalText(page, tabId),
      { timeout }
    )
    .toBe('started')
}

async function refusedSessionNewOnKtKey(
  page: Page,
  parentTab: string,
  backend: (typeof SESSION_BACKENDS)[number]
): Promise<string> {
  const before = (await terminalText(page, parentTab)).length
  const reply = async (): Promise<string> => (await terminalText(page, parentTab)).slice(before)
  await runIn(
    page,
    centerTerm(page),
    `/koloft session new --backend ${backend} --workspace ${remoteKeyFor('kt-key', 'kuser')} -- "/answer hi"`
  )
  await expect.poll(reply, { timeout: 60_000 }).toMatch(/koloft exit=\d+/)
  const refused = /\nkoloft: (\S[^\n]*)\n[^\n]*koloft exit=1/.exec(await reply())
  expect(refused).not.toBeNull()
  return refused![1].trim()
}

const LAB_GIT = 'git -c user.email=lab@koloft.test -c user.name=lab'

function originThatNeedsTheMachinesKey(lab: SshLab): void {
  runOnBastion(lab, 'kuser', 'git init -q --bare -b main origin.git')
  const pub = runOnTarget(
    lab,
    'kuser',
    "ssh-keygen -q -t ed25519 -N '' -f .ssh/id_origin && cat .ssh/id_origin.pub"
  ).trim()
  runOnBastion(lab, 'kuser', `printf '%s\\n' '${pub}' >> .ssh/authorized_keys`)
  runOnTarget(
    lab,
    'kuser',
    [
      'set -e',
      `ssh-keyscan -t ed25519 ${lab.bastion} > .ssh/known_hosts 2>/dev/null`,
      `printf 'Host gitbox\\n  HostName ${lab.bastion}\\n  User kuser\\n  IdentityFile ~/.ssh/id_origin\\n  IdentitiesOnly yes\\n' > .ssh/config`,
      `cd proj && git init -q -b main && git add -A && ${LAB_GIT} commit -qm base`,
      'git remote add origin gitbox:origin.git && git push -q -u origin main'
    ].join('\n')
  )
  runOnBastion(lab, 'kuser', 'git clone -q origin.git pub')
}

function publishOnOrigin(lab: SshLab, from: number, to: number): void {
  runOnBastion(
    lab,
    'kuser',
    `set -e; cd pub; for n in $(seq ${from} ${to}); do echo $n > up$n.txt; git add -A; ${LAB_GIT} commit -qm up$n; done; git push -q origin main`
  )
}

function serveOnTheMac(port: number, body: string): Promise<http.Server> {
  return new Promise((resolve) => {
    const s = http.createServer((_q, r) => r.end(body)).listen(port, () => resolve(s))
  })
}

function fetchOnTheMacOnAFreshConnection(port: number, host = '127.0.0.1'): Promise<string> {
  return new Promise((resolve) => {
    http
      .get({ host, port, agent: false }, (r) => {
        let body = ''
        r.on('data', (c) => (body += c))
        r.on('end', () => resolve(body))
      })
      .on('error', () => resolve('refused'))
  })
}

async function addMachine(page: Page, alias: LabAlias, user: string): Promise<void> {
  expect((await addWorkspace(page, remoteKeyFor(alias, user))).code).toBe('added')
}

function dot(page: Page, alias: LabAlias): Locator {
  return wsGroup(page, alias).locator('.ws-conn')
}

function readme(page: Page, alias: LabAlias, user: string): Promise<string> {
  return page.evaluate(
    (p) => window.api.preview.readText(p) as Promise<string>,
    `${remoteKeyFor(alias, user)}/README.md`
  )
}

async function listed(page: Page, alias: LabAlias, user: string): Promise<string[]> {
  const entries = await page.evaluate(
    (p) => window.api.fs.listDir(p) as Promise<{ name: string }[]>,
    remoteKeyFor(alias, user)
  )
  return entries.map((e) => e.name)
}

async function connectsListsAndReads(page: Page, alias: LabAlias, user: string): Promise<void> {
  await expect(dot(page, alias)).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
  expect(await listed(page, alias, user)).toContain('README.md')
  expect(await readme(page, alias, user)).toBe(README(user))
}

const MACHINES_THAT_ASK_TO_SIGN_IN: {
  alias: LabAlias
  user: string
  asks: string
  answer: string
}[] = [
  { alias: 'kt-pw', user: 'puser', asks: 'password:', answer: LAB_PASSWORD },
  { alias: 'kt-newhost', user: 'kuser', asks: 'continue connecting', answer: 'yes' }
]

function lastStepOf(agentShellText: string): string {
  return agentShellText.replace(/\n/g, '').split('sh exit=').at(-2) ?? ''
}

async function answerInTheTab(page: Page, prompt: string, answer: string): Promise<void> {
  await expect(centerTerm(page)).toContainText(prompt, { timeout: 60_000 })
  await runIn(page, centerTerm(page), answer)
}

async function newSessionAnsweringAtTheTab(
  page: Page,
  alias: LabAlias,
  prompt: string,
  answer: string
): Promise<void> {
  const rows = wsRows(page, alias)
  await openMenu(page, page.locator('.ws-head', { hasText: alias }))
  await page.locator('.menu .mi', { hasText: 'New session' }).click()
  await expect(rows).toHaveCount(1, { timeout: 30_000 })
  await answerInTheTab(page, prompt, answer)
  await expect(rows.filter({ hasText: FAKE_SESSION_TITLE })).toHaveCount(1, { timeout: 90_000 })
}

async function signInThroughAClaudeTab(
  page: Page,
  { alias, user, asks, answer }: (typeof MACHINES_THAT_ASK_TO_SIGN_IN)[number]
): Promise<string> {
  const before = await termIds(page)
  await newSessionInWith(page, alias, 'Claude')
  const tabId = await tabOpenedBesides(page, before)
  await answerInTheTab(page, asks, answer)
  await startsWithin(page, tabId, 90_000)
  await connectsListsAndReads(page, alias, user)
  return tabId
}

async function closeTab(app: ElectronApplication, page: Page, tabId: string): Promise<void> {
  await switchToRow(page, page.locator(`.ws-tab[data-tab-id="${tabId}"]`))
  await sendShortcut(app, 'shortcut:close-tab')
  await expect.poll(() => termIds(page), { timeout: 30_000 }).not.toContain(tabId)
}

const AGENTS_THAT_CANNOT_ASK_BEFORE_THEIR_WORKTREE_IS_MADE = ['codex', 'agy'] as const
type AgentThatCannotAsk = (typeof AGENTS_THAT_CANNOT_ASK_BEFORE_THEIR_WORKTREE_IS_MADE)[number]

const startInANewWorktree = (
  agent: AgentThatCannotAsk,
  worktree: string,
  alias: LabAlias,
  user: string
): string =>
  `session new -w ${worktree} --backend ${agent} --workspace ${remoteKeyFor(alias, user)} -- "hi"`

const SAYS_TO_SIGN_IN_THERE_FIRST = withNoSpacesAsTheTerminalWraps(
  /start a session on this machine and sign in there|sign in through a Claude Code or Codex session there first/
)
const SAYS_TO_SIGN_IN_THEN_OPEN_IT_AGAIN =
  /Sign in to .+ first: start a new Claude Code or Codex session there, sign in in its tab, then open this one again/

function withNoSpacesAsTheTerminalWraps(words: RegExp): RegExp {
  return new RegExp(words.source.replace(/ /g, ''))
}

function codexAgyAndAGitProjectFor(lab: SshLab, user: string): void {
  installFakeCodexOnTarget(lab)
  installOnTarget(lab, path.join(__dirname, 'fixtures', 'fake-agy.js'), '/usr/local/bin/agy')
  agyTrustsTheProjectAndFindsKoloftsNode(lab, user)
  runOnTarget(lab, user, COMMIT_THE_PROJECT)
}

interface RealSession {
  tabId: string
  transcript: () => string
  write: (data: string) => Promise<void>
}

function lastReplyOfAnEndedTurn(session: Pick<RealSession, 'transcript'>): string {
  return claudeLastRepliesOfEndedTurnsIn(session.transcript()).at(-1)?.trim() ?? ''
}

async function boundRealSession(page: Page, lab: SshLab): Promise<RealSession> {
  const bound = async (): Promise<{ tabId: string; sessionId: string } | undefined> =>
    (await page.evaluate(() => window.api.sessions.list())).find((s) => s.alive && s.sessionId)
  await expect
    .poll(async () => (await bound())?.sessionId ?? '', {
      timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS
    })
    .not.toBe('')
  const { tabId, sessionId } = (await bound())!
  return {
    tabId,
    transcript: () => transcriptOnTarget(lab, sessionId),
    write: (data) => page.evaluate(([id, d]) => window.api.terminal.write(id, d), [tabId, data])
  }
}

async function newRealSessionOnKtKey(page: Page, lab: SshLab): Promise<RealSession> {
  await addMachine(page, 'kt-key', 'kuser')
  await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
  await openMenu(page, page.locator('.ws-head', { hasText: 'kt-key' }))
  await page.locator('.menu .mi', { hasText: 'New session' }).click()
  return boundRealSession(page, lab)
}

const ghCallsOn = (lab: SshLab): string =>
  runOnTarget(lab, 'kuser', 'cat /tmp/gh-calls.txt 2>/dev/null || true')

const LAB_CODEX_TOKEN = 'mac-token-for-the-lab'

function installCodexSignedInForTheLab(env: E2EEnv): void {
  installCodex(
    env,
    JSON.stringify({ tokens: { access_token: LAB_CODEX_TOKEN, account_id: 'lab' } })
  )
}

async function codexTabOnKtKey(page: Page): Promise<string> {
  await addMachine(page, 'kt-key', 'kuser')
  await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
  await newSessionInWith(page, 'kt-key', 'Codex')
  await expect(wsRows(page, 'kt-key').filter({ hasText: 'Codex fixture session' })).toHaveClass(
    /st-waiting/,
    { timeout: 120_000 }
  )
  return (await page.evaluate(() => window.api.sessions.list())).find(
    (s) => s.backendId === 'codex' && s.alive
  )!.tabId
}

async function endedWorktreeSessionOnKtKey(
  app: ElectronApplication,
  page: Page,
  lab: SshLab,
  worktree: string
): Promise<{ row: Locator; sessionId: string }> {
  await openWorktreeSession(page, 'kt-key')
  await worktreeDialog(page).locator('input').fill(worktree)
  await page.keyboard.press('Enter')
  const row = rowsWithSub(page, 'kt-key', worktree)
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 120_000 })
  const tabId = (await row.getAttribute('data-tab-id'))!
  const { sessionId } = (await page.evaluate(() => window.api.sessions.list())).find(
    (s) => s.tabId === tabId
  )!
  await row.click()
  await expect(row).toHaveClass(/\bactive\b/)
  await sendShortcut(app, 'shortcut:close-tab')
  await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
  await expect
    .poll(() => runOnTarget(lab, 'kuser', "tmux -L koloft ls -F '#S' 2>/dev/null || true").trim(), {
      timeout: 30_000
    })
    .toBe('')
  return { row, sessionId }
}

async function threadOnceTheRealCodexTabIsBound(page: Page, tabId: string): Promise<string> {
  let thread = ''
  await expect
    .poll(
      async () => {
        if (aModelPageKoloftLeavesAlone(await terminalText(page, tabId)))
          await page.evaluate((id) => window.api.terminal.write(id, '2\r'), tabId)
        const session = (await page.evaluate(() => window.api.sessions.list())).find(
          (s) => s.tabId === tabId && s.alive
        )
        thread = session?.nativeSessionId ?? ''
        return thread
      },
      { timeout: A_FIRST_CODEX_INSTALL_ON_THE_MACHINE_MS }
    )
    .not.toBe('')
  return thread
}

async function tabOpenedBesides(page: Page, known: string[]): Promise<string> {
  const others = async (): Promise<string[]> =>
    (await termIds(page)).filter((id) => !known.includes(id))
  const timeout = known.length ? 30_000 : A_FIRST_CODEX_INSTALL_ON_THE_MACHINE_MS
  await expect.poll(others, { timeout }).toHaveLength(1)
  return (await others())[0]
}

const rolloutOnTarget = (lab: SshLab, thread: string): string =>
  runOnTarget(
    lab,
    'kuser',
    `find .koloft/codex-home/sessions/ -name 'rollout-*${thread}.jsonl' -exec cat {} +`
  )

const lastTurnPermissionsOnTarget = (lab: SshLab, thread: string): Record<string, unknown> =>
  lastTurnPermissionsIn(rolloutOnTarget(lab, thread))

function useRealCodexOnAMadeUpKey(env: E2EEnv): { accountSays: (config: string) => void } {
  const binary = path.join(env.fakeBin, 'codex')
  const codexHome = path.join(env.home, '.codex')
  fs.symlinkSync(REAL_CODEX, binary)
  env.launchEnv.KOLOFT_CODEX_CMD = binary
  env.launchEnv.CODEX_HOME = codexHome
  fs.mkdirSync(codexHome, { recursive: true })
  addCodexAccount(env, A_MADE_UP_API_KEY_CODEX_READS_AS_SIGNED_IN)
  return { accountSays: (config) => fs.writeFileSync(path.join(codexHome, 'config.toml'), config) }
}

function writeOnTarget(lab: SshLab, file: string, text: string): void {
  const encoded = Buffer.from(text).toString('base64')
  runOnTarget(
    lab,
    'kuser',
    `mkdir -p ${path.posix.dirname(file)} && echo ${encoded} | base64 -d > ${file}`
  )
}

interface StandInModel {
  lab: SshLab
  log: string
  commandsOfAThreadByThen: number
}

function whatEachTurnsCommandsSaid(model: StandInModel): string[][] {
  return runOnTarget(model.lab, 'kuser', `cat ${model.log} 2>/dev/null; true`)
    .split('\n')
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as { outputs: unknown[] }).outputs)
    .filter((outputs) => outputs.length === model.commandsOfAThreadByThen)
    .map((outputs) => outputs.map((o) => JSON.stringify(o)))
}

async function sendATurnUntilItsCommandsRan(
  page: Page,
  tabId: string,
  model: StandInModel
): Promise<string[]> {
  const turnsRan = (): number => whatEachTurnsCommandsSaid(model).length
  const before = turnsRan()
  await page.evaluate(([id, text]) => window.api.terminal.write(id, text), [tabId, 'go'])
  for (let i = 0; i < ENTERS_BEFORE_GIVING_UP && turnsRan() <= before; i++) {
    await page.waitForTimeout(PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS)
    await page.evaluate((id) => window.api.terminal.write(id, '\r'), tabId)
    await expect
      .poll(turnsRan, { timeout: 60_000 })
      .toBeGreaterThan(before)
      .catch(() => {})
  }
  return whatEachTurnsCommandsSaid(model)[before] ?? []
}

async function ranInCodexTabAndExitedZero(
  page: Page,
  tabId: string,
  line: string,
  turnOverWithExit: RegExp,
  timeout: number
): Promise<void> {
  await page.evaluate(([id, typed]) => window.api.terminal.write(id, typed), [tabId, `${line}\r`])
  await expect
    .poll(async () => turnOverWithExit.exec(await terminalText(page, tabId))?.[1], { timeout })
    .toBe('0')
}

async function typeAndSubmit(page: Page, session: RealSession, text: string): Promise<void> {
  const prompts = (): number => claudePromptsIn(session.transcript()).length
  const before = prompts()
  await session.write(text)
  for (let i = 0; i < ENTERS_BEFORE_GIVING_UP; i++) {
    await page.waitForTimeout(TYPED_TEXT_SETTLES_IN_THE_INPUT_BOX_MS)
    await session.write('\r')
    const sent = await expect
      .poll(prompts, { timeout: A_SUBMITTED_PROMPT_REACHES_THE_TRANSCRIPT_MS })
      .toBeGreaterThan(before)
      .then(() => true)
      .catch(() => false)
    if (sent) return
  }
}

test.describe('remote workspaces against real sshd machines behind a company jump host (Docker)', () => {
  // PLATFORM§3 PLATFORM§35 CC§12
  test("E-SSH-01: with a key, through the jump host: connects before any session, lists and reads files, and a session starts and shows up, its tab free of GNU tar's warnings about the files Koloft sent and, while claude runs in tmux there and the tab keeps its size, showing the account it runs under", async ({
    env
  }) => {
    await withLab(
      env,
      async ({ page }) => {
        await addMachine(page, 'kt-key', 'kuser')
        await connectsListsAndReads(page, 'kt-key', 'kuser')
        await startSessionIn(page, 'kt-key', { remote: true })
        await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/)
        const { tabId } = (await page.evaluate(() => window.api.sessions.list())).find(
          (s) => s.alive
        )!
        await expect
          .poll(() => terminalText(page, tabId))
          .toContain(`koloft: → ${E2E_CLAUDE_ACCOUNT}`)
        const normalBuffer = await page.evaluate((id) => {
          const b = (
            window as unknown as {
              __koloftTerms: Record<
                string,
                {
                  buffer: {
                    normal: { length: number; getLine(i: number): { translateToString(): string } }
                  }
                }
              >
            }
          ).__koloftTerms[id].buffer.normal
          return Array.from({ length: b.length }, (_, i) => b.getLine(i)!.translateToString()).join(
            '\n'
          )
        }, tabId)
        expect(normalBuffer).not.toContain('tar: ')
      },
      () => seedWorkbenchDefault(env, false)
    )
  })

  test('E-SSH-54: a Claude Code start that fails before tmux, on a machine without tmux that cannot install it, leaves the account’s key in no file there, before and after its tab closes', async ({
    env
  }) => {
    await withLab(
      env,
      async ({ app, page, lab }) => {
        await addMachine(page, 'kt-key', 'kuser')
        await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
        const tabId = await newClaudeTabOn(page, 'kt-key')
        await expect
          .poll(() => terminalText(page, tabId), { timeout: 90_000 })
          .toContain('stopped with exit code 4')
        expect(await terminalText(page, tabId)).toContain('[Koloft] tmux is missing')
        await expect.poll(() => tabScriptsRunningOn(lab, 'kuser'), { timeout: 30_000 }).toEqual([])
        expect(filesHoldingTheKeyOn(lab, 'kuser')).toEqual([])
        await sendShortcut(app, 'shortcut:close-tab')
        await expect.poll(() => termIds(page), { timeout: 30_000 }).not.toContain(tabId)
        expect(filesHoldingTheKeyOn(lab, 'kuser')).toEqual([])
      },
      (lab) => runOnTargetAsRoot(lab, 'mv /usr/bin/tmux /usr/bin/tmux-away')
    )
  })

  test('E-SSH-55: a Claude Code tab keeps running in tmux on the machine while Koloft is closed, and each reopened Koloft attaches to it again with the account’s key in no file there, not even the one an older Koloft left there hours ago', async ({
    env
  }) => {
    const leftByAnOlderKoloft = `printf "ANTHROPIC_API_KEY='%s'\\n" '${E2E_CLAUDE_ACCOUNT_KEY}' > .koloft/tabs/pty-old-1.env`
    await withLab(
      env,
      async ({ page: firstWindow, lab, quitKoloft, openKoloftAgain }) => {
        await addMachine(firstWindow, 'kt-key', 'kuser')
        await startSessionIn(firstWindow, 'kt-key', { remote: true })
        await expect(wsRows(firstWindow, 'kt-key')).toHaveClass(/\bst-waiting\b/, {
          timeout: 60_000
        })
        const { sessionId } = (await firstWindow.evaluate(() => window.api.sessions.list())).find(
          (s) => s.alive
        )!
        for (let reopen = 1; reopen <= 2; reopen++) {
          await quitKoloft()
          expect(
            runOnTarget(lab, 'kuser', "tmux -L koloft list-sessions -F '#{session_name}'")
          ).toContain(`k-${sessionId}`)
          const page = await openKoloftAgain()
          await expect
            .poll(
              async () =>
                (await page.evaluate(() => window.api.sessions.list())).find((s) => s.alive)
                  ?.sessionId ?? '',
              { timeout: 90_000 }
            )
            .toBe(sessionId)
          await expect
            .poll(
              () => tabScriptsRunningOn(lab, 'kuser').filter((l) => /\.sh attach\b/.test(l)).length,
              { timeout: 60_000 }
            )
            .toBe(1)
          expect(filesHoldingTheKeyOn(lab, 'kuser')).toEqual([])
        }
      },
      (lab) =>
        runOnTarget(
          lab,
          'kuser',
          `umask 077 && mkdir -p .koloft/tabs && ${leftByAnOlderKoloft} && touch -d '3 hours ago' .koloft/tabs/pty-old-1.env`
        )
    )
  })

  // PLATFORM§35
  test('E-SSH-57: a Claude Code tab a reopened Koloft attached to again, whose claude then dies, says claude’s own exit code and shows the screen claude left, as a tab Koloft never closed does, and once it has, that code and screen are gone from the machine', async ({
    env
  }) => {
    const said = 'left on the screen before Koloft closed'
    const answered = `answered: ${said}`
    await withLab(env, async ({ page: firstWindow, lab, quitKoloft, openKoloftAgain }) => {
      await addMachine(firstWindow, 'kt-key', 'kuser')
      await startSessionIn(firstWindow, 'kt-key', { remote: true })
      await expect(wsRows(firstWindow, 'kt-key')).toHaveClass(/\bst-waiting\b/, {
        timeout: 60_000
      })
      const firstTab = (await wsRows(firstWindow, 'kt-key').getAttribute('data-tab-id'))!
      await runIn(firstWindow, centerTerm(firstWindow), `/answer ${said}`)
      await expect
        .poll(() => terminalText(firstWindow, firstTab), { timeout: 60_000 })
        .toContain(answered)
      await quitKoloft()
      const page = await openKoloftAgain()
      await expect
        .poll(
          () => tabScriptsRunningOn(lab, 'kuser').filter((l) => /\.sh attach\b/.test(l)).length,
          { timeout: 90_000 }
        )
        .toBe(1)
      const row = wsRows(page, 'kt-key')
      await expect(row).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 60_000 })
      const tabId = (await row.getAttribute('data-tab-id'))!

      runOnTarget(lab, 'kuser', "pkill -KILL -u kuser -f '[/]usr/local/bin/claude'")

      await expect
        .poll(() => terminalText(page, tabId), { timeout: 60_000 })
        .toContain('stopped with exit code 137')
      expect(await terminalText(page, tabId)).toContain(answered)
      await expect
        .poll(
          () =>
            runOnTarget(lab, 'kuser', 'ls -A .koloft/tabs')
              .split('\n')
              .filter((name) => [firstTab, tabId].some((tab) => name.startsWith(`${tab}.`)))
              .filter((name) => /\.(exit|screen)$/.test(name)),
          { timeout: 30_000 }
        )
        .toEqual([])
    })
  })

  test('E-SSH-56: Koloft closed while a Claude Code start is still installing Claude Code on the machine, before tmux, leaves the account’s key in no file there', async ({
    env
  }) => {
    await withLab(
      env,
      async ({ page, lab, quitKoloft }) => {
        await addMachine(page, 'kt-key', 'kuser')
        await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
        const tabId = await newClaudeTabOn(page, 'kt-key')
        await expect
          .poll(() => terminalText(page, tabId), { timeout: 90_000 })
          .toContain('[Koloft] installing claude (official installer)')
        await quitKoloft()
        await expect.poll(() => tabScriptsRunningOn(lab, 'kuser'), { timeout: 30_000 }).toEqual([])
        expect(filesHoldingTheKeyOn(lab, 'kuser')).toEqual([])
      },
      (lab) => {
        installCurlThatNeverAnswersOnTarget(lab)
        runOnTargetAsRoot(lab, 'mv /usr/local/bin/claude /usr/local/bin/claude-away')
      }
    )
  })

  test('E-SSH-59: a Claude Code session resumed on the machine after Koloft ended it there, whose tmux name a session running there holds again, attaches to that session with the account’s key in no file there', async ({
    env
  }) => {
    const heldThere = 'a session of that name was already running'
    seedSettings(env, { hintsOff: true })
    await withLab(env, async ({ app, page, lab }) => {
      await addMachine(page, 'kt-key', 'kuser')
      await startSessionIn(page, 'kt-key', { remote: true })
      const row = wsRows(page, 'kt-key').first()
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const { sessionId } = (await page.evaluate(() => window.api.sessions.list())).find(
        (s) => s.alive
      )!
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      runOnTarget(
        lab,
        'kuser',
        `tmux -L koloft new-session -d -s k-${sessionId} 'echo ${heldThere}; exec sleep 600'`
      )

      await row.click()
      await expect
        .poll(
          async () => {
            const tabId = await row.getAttribute('data-tab-id')
            return tabId ? terminalText(page, tabId) : ''
          },
          { timeout: 60_000 }
        )
        .toContain(heldThere)
      expect(filesHoldingTheKeyOn(lab, 'kuser')).toEqual([])
    })
  })

  test('E-SSH-02: a password login says so on the dot, and once the password is typed in the session tab, files and sessions work', async ({
    env
  }) => {
    await withLab(env, async ({ page }) => {
      await addMachine(page, 'kt-pw', 'puser')
      await expect(dot(page, 'kt-pw')).toHaveAttribute('title', /Permission denied.*sign in/, {
        timeout: BACKGROUND_CONNECT_MS
      })
      await newSessionAnsweringAtTheTab(page, 'kt-pw', 'password:', LAB_PASSWORD)
      await connectsListsAndReads(page, 'kt-pw', 'puser')
    })
  })

  test('E-SSH-03: first contact with a machine says so on the dot; the session tab asks to trust its key, and after yes everything works', async ({
    env
  }) => {
    await withLab(env, async ({ page }) => {
      await addMachine(page, 'kt-newhost', 'kuser')
      await expect(dot(page, 'kt-newhost')).toHaveAttribute(
        'title',
        /Host key verification failed.*sign in/,
        { timeout: BACKGROUND_CONNECT_MS }
      )
      await newSessionAnsweringAtTheTab(page, 'kt-newhost', 'continue connecting', 'yes')
      await connectsListsAndReads(page, 'kt-newhost', 'kuser')
    })
  })

  test('E-SSH-37 (Codex): a Codex session that does not skip permission prompts, on a machine that asks for a password, and on one met for the first time, opens its tab, which asks, and a notice says in plain words that the machine asks for a sign-in first and that the next Codex session reads the project’s Codex settings; once answered there, the session starts on the machine and its files list', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true, skipPermissions: false })
    installCodexSignedInForTheLab(env)
    await withLab(
      env,
      async ({ page }) => {
        for (const { alias, user, asks, answer } of MACHINES_THAT_ASK_TO_SIGN_IN) {
          await addMachine(page, alias, user)
          await expect(dot(page, alias)).toHaveAttribute('title', /sign in/, {
            timeout: BACKGROUND_CONNECT_MS
          })
          await newSessionInWith(page, alias, 'Codex')
          await expect(
            page.locator('.toast-msg', {
              hasText: /^(?!.*exited).*sign in first.*next Codex session reads them/
            })
          ).toBeVisible({ timeout: 60_000 })
          await answerInTheTab(page, asks, answer)
          await expect(wsRows(page, alias)).toHaveClass(/\bst-waiting\b/, { timeout: 120_000 })
          await connectsListsAndReads(page, alias, user)
        }
      },
      (lab) => installFakeCodexOnTarget(lab)
    )
  })

  test('E-SSH-38: an Antigravity session on a machine that asks for a password, or on one met for the first time, is refused with words that say to sign in through a Claude Code or Codex tab there first, and opens no tab', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    installAgy(env)
    await withLab(env, async ({ page }) => {
      for (const { alias, user } of MACHINES_THAT_ASK_TO_SIGN_IN) {
        await addMachine(page, alias, user)
        await expect(dot(page, alias)).toHaveAttribute('title', /sign in/, {
          timeout: BACKGROUND_CONNECT_MS
        })
        await newSessionInWith(page, alias, 'Antigravity')
        await expect(
          page.locator('.toast-msg', { hasText: /Claude Code or Codex session there/ })
        ).toBeVisible({ timeout: 30_000 })
        await expect(wsRows(page, alias)).toHaveCount(0)
      }
    })
  })

  test('E-SSH-74: koloft session new -w, run in a session on this Mac for a Codex and for an Antigravity session on a machine that asks for a password, or on one met for the first time, is refused with words that say to start a session there and sign in, and opens no tab; after a sign-in in a Claude Code tab there, the same command starts each one in its new worktree', async ({
    env
  }) => {
    test.setTimeout(600_000)
    seedSettings(env, { hintsOff: true })
    installCodexSignedInForTheLab(env)
    installAgy(env)
    await withLab(
      env,
      async ({ page, lab }) => {
        await startSessionIn(page, 'ws-a', { method: 'Claude' })
        const caller = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
        for (const machine of MACHINES_THAT_ASK_TO_SIGN_IN) {
          const { alias, user } = machine
          const start = (agent: AgentThatCannotAsk): ReturnType<typeof koloftRunIn> =>
            koloftRunIn(page, caller, startInANewWorktree(agent, `tree-${agent}`, alias, user))
          await addMachine(page, alias, user)
          await expect(dot(page, alias)).toHaveAttribute('title', /sign in/, {
            timeout: BACKGROUND_CONNECT_MS
          })
          const tabsBefore = await termIds(page)
          for (const agent of AGENTS_THAT_CANNOT_ASK_BEFORE_THEIR_WORKTREE_IS_MADE) {
            const { exit, said } = await start(agent)
            expect(said).toMatch(SAYS_TO_SIGN_IN_THERE_FIRST)
            expect(exit).toBe('1')
            expect(await termIds(page)).toEqual(tabsBefore)
            await expect(wsRows(page, alias)).toHaveCount(0)
          }

          await signInThroughAClaudeTab(page, machine)
          for (const agent of AGENTS_THAT_CANNOT_ASK_BEFORE_THEIR_WORKTREE_IS_MADE) {
            const { exit, said } = await start(agent)
            expect(exit, said).toBe('0')
            await expect(rowsWithSub(page, alias, `tree-${agent}`)).toHaveClass(/\bst-waiting\b/, {
              timeout: 120_000
            })
            expect(
              runOnTarget(lab, user, `test -d ${RUN_FOLDERS}/tree-${agent} && echo made || true`)
            ).toContain('made')
          }
        }
      },
      (lab) => {
        for (const { user } of MACHINES_THAT_ASK_TO_SIGN_IN) codexAgyAndAGitProjectFor(lab, user)
      }
    )
  })

  test('E-SSH-75: once the ssh connection of a machine that asks for a password is lost, a click on an ended Codex, Antigravity or Claude Code worktree session there, and koloft session resume, open no tab and say to sign in there in a new session first, never that the machine cannot be reached, and koloft session new -w for a Codex or an Antigravity session is refused with words that say so too; after a new sign-in in a tab there, a click opens each one again', async ({
    env
  }) => {
    test.setTimeout(600_000)
    seedSettings(env, { hintsOff: true })
    installCodexSignedInForTheLab(env)
    installAgy(env)
    const [machine] = MACHINES_THAT_ASK_TO_SIGN_IN
    const { alias, user } = machine
    await withLab(
      env,
      async ({ app, page, lab }) => {
        await startSessionIn(page, 'ws-a', { method: 'Claude' })
        const caller = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
        await addMachine(page, alias, user)
        const signedInThrough = await signInThroughAClaudeTab(page, machine)
        await expect
          .poll(async () => (await wsMenuTexts(page, alias)).join(' | '), { timeout: 60_000 })
          .toContain('New worktree session')

        const rowOf = (agent: string): Locator =>
          wsRows(page, alias).filter({ has: page.getByRole('img', { name: agent, exact: true }) })
        const ended: { row: Locator; id: string }[] = []
        const startThenEnd = async (
          row: Locator,
          start: () => Promise<void>,
          firstTurn: (tabId: string) => Promise<unknown>
        ): Promise<void> => {
          const before = await termIds(page)
          await start()
          const tabId = await tabOpenedBesides(page, before)
          await firstTurn(tabId)
          await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 120_000 })
          const session = (await page.evaluate(() => window.api.sessions.list())).find(
            (s) => s.tabId === tabId
          )!
          await closeTab(app, page, tabId)
          await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
          ended.push({ row, id: session.nativeSessionId ?? session.sessionId })
        }
        await startThenEnd(
          rowOf('Codex'),
          () => newSessionInWith(page, alias, 'Codex'),
          async () => {}
        )
        await startThenEnd(
          rowOf('Antigravity'),
          () => newSessionInWith(page, alias, 'Antigravity'),
          async (tabId) => {
            await expect
              .poll(() => terminalText(page, tabId), { timeout: 90_000 })
              .toContain('Antigravity CLI')
            await runIn(page, centerTerm(page), 'lab words')
            await agyConversationOnceFirstTurnEnded(page, tabId, 60_000)
          }
        )
        await startThenEnd(
          rowsWithSub(page, alias, 'kept'),
          async () => {
            await openWorktreeSession(page, alias)
            await worktreeDialog(page).locator('input').fill('kept')
            await chooseBackend(page, 'Claude')
          },
          async () => {}
        )
        await closeTab(app, page, signedInThrough)

        runOnTarget(lab, user, cutEverySshConnectionOf(user))
        await expect(dot(page, alias)).toHaveAttribute('title', /sign in/, {
          timeout: A_CUT_LINK_SHOWS_ON_THE_DOT_MS
        })
        const tabsBefore = await termIds(page)
        for (const { row, id } of ended) {
          await expect(page.locator('.toast-msg')).toHaveCount(0, { timeout: 10_000 })
          await row.click()
          await expect(
            page.locator('.toast-msg', { hasText: SAYS_TO_SIGN_IN_THEN_OPEN_IT_AGAIN })
          ).toBeVisible({ timeout: 30_000 })
          const { exit, said } = await koloftRunIn(page, caller, `session resume ${id}`)
          expect(said).toContain(`Sign in to ${alias} first`.replace(/ /g, ''))
          expect(said).not.toContain('cannot be reached'.replace(/ /g, ''))
          expect(exit).toBe('1')
          await page.waitForTimeout(A_RESUME_THAT_WENT_ON_WOULD_HAVE_OPENED_ITS_TAB_BY_MS)
          expect(await termIds(page)).toEqual(tabsBefore)
          await expect(row).toHaveClass(/\bcold\b/)
        }
        for (const agent of AGENTS_THAT_CANNOT_ASK_BEFORE_THEIR_WORKTREE_IS_MADE) {
          const { exit, said } = await koloftRunIn(
            page,
            caller,
            startInANewWorktree(agent, `later-${agent}`, alias, user)
          )
          expect(said).toMatch(SAYS_TO_SIGN_IN_THERE_FIRST)
          expect(exit).toBe('1')
          expect(await termIds(page)).toEqual(tabsBefore)
        }

        await signInThroughAClaudeTab(page, machine)
        for (const { row } of ended) {
          await row.click()
          await expect(row).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 120_000 })
          await expect(row).toHaveAttribute('data-tab-id', /./)
        }
      },
      (lab) => codexAgyAndAGitProjectFor(lab, user)
    )
  })

  test('E-SSH-76: a Claude Code worktree session open on a machine that asks for a password when Koloft quit, whose ssh connection is gone when Koloft opens again, does not reopen, and a notice names the machine and says to sign in there in a new session first; once that machine is really down, a click on its row says it cannot be reached', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    const [{ alias, user, asks, answer }] = MACHINES_THAT_ASK_TO_SIGN_IN
    await withLab(
      env,
      async ({ app, page: firstWindow, lab, quitKoloft, openKoloftAgain }) => {
        const inTheWorktree = (page: Page): Locator => rowsWithSub(page, alias, 'kept')
        await addMachine(firstWindow, alias, user)
        await newSessionAnsweringAtTheTab(firstWindow, alias, asks, answer)
        const signInRow = wsRows(firstWindow, alias)
        await expect(signInRow).toHaveClass(/\bst-waiting\b/, { timeout: 90_000 })
        await connectsListsAndReads(firstWindow, alias, user)
        const signedInThrough = (await signInRow.getAttribute('data-tab-id'))!
        await expect
          .poll(async () => (await wsMenuTexts(firstWindow, alias)).join(' | '), {
            timeout: 60_000
          })
          .toContain('New worktree session')
        await openWorktreeSession(firstWindow, alias)
        await worktreeDialog(firstWindow).locator('input').fill('kept')
        await chooseBackend(firstWindow, 'default')
        await expect(inTheWorktree(firstWindow)).toHaveClass(/\bst-waiting\b/, {
          timeout: 120_000
        })
        const worktreeTab = (await inTheWorktree(firstWindow).getAttribute('data-tab-id'))!
        const { sessionId } = (await firstWindow.evaluate(() => window.api.sessions.list())).find(
          (s) => s.tabId === worktreeTab
        )!
        await closeTab(app, firstWindow, signedInThrough)
        expect(await termIds(firstWindow)).toEqual([worktreeTab])
        await theOpenTabAsKoloftSavedIt(env, sessionId)
        await quitKoloft()
        runOnTarget(lab, user, cutEverySshConnectionOf(user))

        const page = await openKoloftAgain()
        await expect(
          page.locator('.toast-msg', {
            hasText: new RegExp(
              `^\\s*Could not start “.+” — ${SAYS_TO_SIGN_IN_THEN_OPEN_IT_AGAIN.source}`
            )
          })
        ).toContainText(`Sign in to ${alias} first`, { timeout: 60_000 })
        await expect(inTheWorktree(page)).toHaveClass(/\bcold\b/)
        expect(await termIds(page)).toEqual([])

        stopMachine(lab)
        await inTheWorktree(page).click()
        await expect(
          page.locator('.toast-msg', { hasText: /machine cannot be reached/ })
        ).toBeVisible({ timeout: 60_000 })
        await expect(inTheWorktree(page)).toHaveClass(/\bcold\b/)
        expect(await termIds(page)).toEqual([])
      },
      (lab) => runOnTarget(lab, user, COMMIT_THE_PROJECT)
    )
  })

  // PLATFORM§37
  test('E-SSH-04: a machine whose login shell is tcsh, and one whose is fish: files list and read, and sessions start and show up', async ({
    env
  }) => {
    await withLab(env, async ({ page }) => {
      await addMachine(page, 'kt-tcsh', 'tuser')
      await addMachine(page, 'kt-fish', 'fuser')
      await connectsListsAndReads(page, 'kt-tcsh', 'tuser')
      await connectsListsAndReads(page, 'kt-fish', 'fuser')
      await startSessionIn(page, 'kt-tcsh', { remote: true })
      await startSessionIn(page, 'kt-fish', { remote: true })
    })
  })

  test('E-SSH-20: a checkout behind its origin on a machine whose login shell is fish shows the behind badge, and Pull fast-forwards it there with real git', async ({
    env
  }) => {
    await withLab(env, async ({ page, lab }) => {
      runOnTarget(lab, 'fuser', COMMIT_THE_PROJECT_THEN_PUBLISH_TWO_MORE_TO_ITS_ORIGIN)
      await addMachine(page, 'kt-fish', 'fuser')
      const badge = page.locator('.ws-head', { hasText: 'kt-fish' }).locator('.ws-behind')
      await expect(badge).toHaveText('2', { timeout: BACKGROUND_CONNECT_MS })
      await badge.click()
      const pull = page.locator('.tbu-pop.fx .tbu-act.pull')
      await expect(pull).toBeEnabled()
      await pull.click()
      await expect(page.locator('.toast')).toHaveText(/^proj · main: fast-forwarded 2 commits/, {
        timeout: 60_000
      })
      await expect(badge).toHaveCount(0)
      expect(runOnTarget(lab, 'fuser', 'git -C proj rev-parse HEAD')).toBe(
        runOnTarget(lab, 'fuser', 'git -C pub rev-parse HEAD')
      )
    })
  })

  test('E-SSH-19: an origin the machine reaches only with its own ssh key: the behind count comes on connect, Fetch now sees a newer commit, Pull fast-forwards, with the key gone the git panel says origin cannot be reached from that machine, and once the machine drops off Fetch now and Pull are off', async ({
    env
  }) => {
    await withLab(env, async ({ page, lab }) => {
      originThatNeedsTheMachinesKey(lab)
      publishOnOrigin(lab, 1, 2)
      await addMachine(page, 'kt-key', 'kuser')
      const badge = page.locator('.ws-head', { hasText: 'kt-key' }).locator('.ws-behind')
      await expect(badge).toHaveText('2', { timeout: BACKGROUND_CONNECT_MS })

      publishOnOrigin(lab, 3, 3)
      await fetchNowInGitPanel(page, 'kt-key')
      await expect(badge).toHaveText('3', { timeout: 60_000 })
      await badge.click()
      const pull = page.locator('.tbu-pop.fx .tbu-act.pull')
      await expect(pull).toBeEnabled()
      await pull.click()
      await expect(page.locator('.toast')).toHaveText(/^proj · main: fast-forwarded 3 commits/, {
        timeout: 60_000
      })
      await expect(badge).toHaveCount(0)
      expect(runOnTarget(lab, 'kuser', 'git -C proj rev-parse HEAD')).toBe(
        runOnBastion(lab, 'kuser', 'git -C pub rev-parse HEAD')
      )

      runOnTarget(lab, 'kuser', 'mv .ssh/id_origin .ssh/id_origin.off')
      publishOnOrigin(lab, 4, 4)
      await fetchNowInGitPanel(page, 'kt-key')
      const panel = await openGitPanel(page, 'kt-key')
      await expect(panel.locator('.fx-note', { hasText: 'origin' })).toHaveText(
        "can't reach origin from kt-key — check its network or credentials.",
        { timeout: 60_000 }
      )
      await expect(badge).toHaveCount(0)
      await page.mouse.move(1, 1)

      runOnTarget(lab, 'kuser', 'mv .ssh/id_origin.off .ssh/id_origin')
      await fetchNowInGitPanel(page, 'kt-key')
      await expect(badge).toHaveText('1', { timeout: 60_000 })

      runOnTarget(
        lab,
        'kuser',
        "mv .ssh/authorized_keys .ssh/authorized_keys.off && pkill -u kuser -f '^sshd(-session)?: kuser' || true"
      )
      await expect(dot(page, 'kt-key')).not.toHaveClass(/\bon\b/, { timeout: 60_000 })
      await badge.click()
      const pop = page.locator('.tbu-pop.fx')
      await expect(pop.locator('.fx-counts')).toContainText('↓ 1 behind')
      await expect(pop.locator('.tbu-act.pull')).toBeDisabled()
      await expect(pop.locator('.tbu-act', { hasText: 'Fetch now' })).toBeDisabled()
    })
  })

  // PLATFORM§33
  test('E-SSH-05: a ~/.ssh/config that sets RemoteCommand and RequestTTY force: commands still run, files come back byte for byte, and a session starts', async ({
    env
  }) => {
    await withLab(env, async ({ page }) => {
      await addMachine(page, 'kt-remotecmd', 'kuser')
      await connectsListsAndReads(page, 'kt-remotecmd', 'kuser')
      await startSessionIn(page, 'kt-remotecmd', { remote: true })
    })
  })

  // PLATFORM§1
  test('E-SSH-06: a ProxyCommand tool and an ssh agent that only the login shell sets up: both machines connect before any session', async ({
    env
  }) => {
    const agentSocket = `/tmp/kl-agent-${crypto.randomBytes(4).toString('hex')}.sock`
    const started = execFileSync('/usr/bin/ssh-agent', ['-s', '-a', agentSocket], {
      encoding: 'utf8'
    })
    const agentPid = Number(/SSH_AGENT_PID=(\d+)/.exec(started)?.[1])
    try {
      await withLab(
        env,
        async ({ page }) => {
          await addMachine(page, 'kt-proxycmd', 'kuser')
          await addMachine(page, 'kt-agent', 'kuser')
          await connectsListsAndReads(page, 'kt-proxycmd', 'kuser')
          await connectsListsAndReads(page, 'kt-agent', 'kuser')
        },
        (lab) => {
          delete env.launchEnv.SSH_AUTH_SOCK
          execFileSync('/usr/bin/ssh-add', ['-q', lab.key], {
            env: { ...process.env, SSH_AUTH_SOCK: agentSocket },
            stdio: 'ignore'
          })
          fs.writeFileSync(
            path.join(env.home, '.zprofile'),
            `export PATH="$PATH:${lab.hopDir}"\nexport SSH_AUTH_SOCK=${agentSocket}\n`
          )
        }
      )
    } finally {
      if (agentPid) process.kill(agentPid)
      fs.rmSync(agentSocket, { force: true })
    }
  })

  // PLATFORM§33
  test('E-SSH-07: more tabs than the machine lets one connection hold: background work moves to a connection of its own instead of logging in again every round', async ({
    env
  }) => {
    await withLab(env, async ({ page, lab }) => {
      await addMachine(page, 'kt-few', 'muser')
      await startSessionIn(page, 'kt-few', { remote: true })
      await startSessionIn(page, 'kt-few', { remote: true })
      await connectsListsAndReads(page, 'kt-few', 'muser')

      await page.waitForTimeout(LOGINS_OF_THE_FIRST_FULL_ROUND_SETTLE_MS)
      const before = loginsAccepted(lab, 'muser')
      await page.waitForTimeout(TEN_SYNC_ROUNDS_WITH_TABS_OPEN_MS)
      expect(loginsAccepted(lab, 'muser') - before).toBeLessThanOrEqual(1)
      await expect(dot(page, 'kt-few')).toHaveClass(/\bon\b/)
      expect(await readme(page, 'kt-few', 'muser')).toBe(README('muser'))
    })
  })

  test('E-SSH-09: the collapsed Workbench card lists the docs a session wrote on the machine by their path there, though this Mac has no such file (#182), and opens a page there as a web page', async ({
    env
  }) => {
    seedWorkbenchDefault(env, false)
    seedSettings(env, { hintsOff: true })
    const scratch = `/tmp/koloft-lab-${crypto.randomBytes(4).toString('hex')}.md`
    expect(fs.existsSync(scratch)).toBe(false)
    await withLab(env, async ({ app, page, lab }) => {
      runOnTarget(lab, 'kuser', COMMIT_THE_PROJECT_THEN_EDIT_THE_README)
      await addMachine(page, 'kt-key', 'kuser')
      await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
      await startSessionIn(page, 'kt-key', { remote: true })
      await waitPanelAttached(page)
      expect(await layoutState(page)).toBe('T1')
      await expect(page.locator(WORKBENCH.previewDiffLabel)).toHaveText('1 file', {
        timeout: 60_000
      })

      const docs = page.locator(WORKBENCH.previewDocs)
      await runIn(page, centerTerm(page), `/write ${scratch}`)
      await expect(docs.filter({ hasText: path.basename(scratch) })).toHaveAttribute(
        'data-path',
        `ssh://kt-key${scratch}`,
        { timeout: 90_000 }
      )
      await runIn(page, centerTerm(page), '/write y.html')
      const htmlRow = docs.filter({ hasText: 'y.html' })
      await expect(htmlRow).toHaveAttribute(
        'data-path',
        `${remoteKeyFor('kt-key', 'kuser')}/y.html`,
        { timeout: 90_000 }
      )

      await htmlRow.click()
      await expect.poll(() => layoutState(page)).toBe('T2')
      await guestByUrl(app, /^koloft-machine:\/\/.*\/y\.html$/, { timeout: 30_000 })
    })
  })

  test('E-SSH-13: koloft help, run inside a session on the machine, gets its answer from this Koloft on a plain machine, one whose sshd allows two sessions, and ones whose login shell is tcsh and fish', async ({
    env
  }) => {
    await withLab(env, async ({ page }) => {
      for (const [alias, user] of MACHINES_FOR_THE_KOLOFT_COMMAND) {
        await addMachine(page, alias, user)
        await startSessionIn(page, alias, { remote: true })
        await runIn(page, centerTerm(page), '/koloft help')
        await expect(centerTerm(page)).toContainText('koloft exit=0', {
          timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
        })
      }
    })
  })

  test('E-SSH-53: koloft instructions add, run inside a session on the machine, asks the owner at the Mac; once that command stops waiting there, ended gently or killed outright, the ask closes', async ({
    env
  }) => {
    await withLab(env, async ({ page, lab }) => {
      await addMachine(page, 'kt-key', 'kuser')
      await startSessionIn(page, 'kt-key', { remote: true })
      const ask = page.getByRole('dialog', { name: 'Change the instructions?' })
      for (const signal of ['TERM', 'KILL']) {
        await runIn(page, centerTerm(page), `/koloft instructions add -- stopped by ${signal}`)
        await expect(ask).toBeVisible({
          timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
        })
        await page.waitForTimeout(KOLOFT_SEES_THE_WAITING_COMMAND_RUN_ON_THE_MACHINE_MS)
        runOnTarget(lab, 'kuser', `pkill -${signal} -f '[k]oloft instructions add -- stopped by'`)
        await expect(ask).toHaveCount(0, { timeout: A_STOPPED_COMMAND_CLOSES_ITS_ASK_MS })
      }
    })
  })

  // PLATFORM§35
  test('E-SSH-34: on a machine whose ssh login names no UTF-8 locale, the characters outside ASCII that the agent prints reach the tab as they are, not as _', async ({
    env
  }) => {
    await withLab(env, async ({ page, lab }) => {
      expect(
        execFileSync(
          '/usr/bin/ssh',
          ['-F', lab.config, '-o', 'BatchMode=yes', 'kt-key', 'echo "[$LANG$LC_ALL$LC_CTYPE]"'],
          { encoding: 'utf8', timeout: 10_000 }
        ).trim()
      ).toBe('[]')
      await addMachine(page, 'kt-key', 'kuser')
      await startSessionIn(page, 'kt-key', { remote: true })
      const session = await boundRealSession(page, lab)
      await session.write(`${NOT_ASCII}\r`)
      await expect
        .poll(() => terminalText(page, session.tabId), { timeout: 30_000 })
        .toContain(`handled: ${NOT_ASCII}`)
    })
  })

  // PLATFORM§35
  test('E-SSH-46: text a program in a session on the machine copies reaches this Mac’s clipboard through real tmux, whether it sends OSC 52 bare, wrapped for tmux, or through tmux load-buffer -w', async ({
    env
  }) => {
    await withLab(env, async ({ app, page, lab }) => {
      await app.evaluate(({ clipboard }) => {
        const g = globalThis as unknown as { __koloftCopied?: string[] }
        g.__koloftCopied = []
        clipboard.writeText = ((text: string): void => {
          g.__koloftCopied?.push(text)
        }) as typeof clipboard.writeText
      })
      const copied = (): Promise<string[] | undefined> =>
        app.evaluate(() => (globalThis as unknown as { __koloftCopied?: string[] }).__koloftCopied)
      const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64')
      await addMachine(page, 'kt-key', 'kuser')
      await startSessionIn(page, 'kt-key', { remote: true })
      const session = await boundRealSession(page, lab)
      await session.write(`/sh printf '\\033]52;c;%s\\007' ${b64('bare 复制')}\r`)
      await expect.poll(copied, { timeout: 30_000 }).toEqual(['bare 复制'])
      await session.write(
        `/sh printf '\\033Ptmux;\\033\\033]52;c;%s\\007\\033\\\\' ${b64('wrapped 复制')}\r`
      )
      await expect.poll(copied, { timeout: 30_000 }).toEqual(['bare 复制', 'wrapped 复制'])
      await session.write(`/sh printf 'buffer 复制' | tmux load-buffer -w -\r`)
      await expect
        .poll(copied, { timeout: 30_000 })
        .toEqual(['bare 复制', 'wrapped 复制', 'buffer 复制'])
    })
  })

  // PLATFORM§37
  test('E-SSH-43: on a machine whose ssh login names no UTF-8 locale, a command the agent runs there gets the machine’s C.UTF-8 as LC_CTYPE, and ls in the Workbench shell prints a file name outside ASCII as it is, not as escapes', async ({
    env
  }) => {
    await withLab(env, async ({ app, page, lab }) => {
      runOnTarget(lab, 'kuser', `: > "proj/${NOT_ASCII_FILE}"`)
      await addMachine(page, 'kt-key', 'kuser')
      await startSessionIn(page, 'kt-key', { remote: true })
      const session = await boundRealSession(page, lab)
      await session.write('/sh echo "ctype=[$LC_CTYPE]"\r')
      await expect
        .poll(() => terminalText(page, session.tabId), { timeout: 30_000 })
        .toContain('ctype=[C.utf8]')
      await openSessionTerminal(app, page)
      const shell = await page.locator('.wb-panel .wb-term:visible').getAttribute('data-pty')
      if (!shell) throw new Error('the Workbench shell carries no data-pty')
      await runIn(page, panelTerm(page), 'ls ~/proj; echo "LS_$((6*7))"')
      await expect
        .poll(() => terminalText(page, shell), { timeout: A_SHELL_REPORT_FROM_THE_MACHINE_MS })
        .toContain('LS_42')
      expect(await terminalText(page, shell)).toContain(NOT_ASCII_FILE)
    })
  })

  test('E-SSH-14: koloft open, run inside a session on the machine, shows a file there in that session’s Workbench, and a file the machine does not have is refused', async ({
    env
  }) => {
    seedWorkbenchDefault(env, false)
    seedSettings(env, { hintsOff: true })
    await withLab(env, async ({ page }) => {
      await addMachine(page, 'kt-key', 'kuser')
      await startSessionIn(page, 'kt-key', { remote: true })
      await waitPanelAttached(page)
      expect(await layoutState(page)).toBe('T1')

      await runIn(page, centerTerm(page), '/koloft open README.md')
      await expect(centerTerm(page)).toContainText('koloft exit=0', {
        timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
      })
      await expect.poll(() => layoutState(page), { timeout: 30_000 }).toBe('T2')
      await expect(page.locator(WORKBENCH.readingTitle)).toContainText('README.md')
      await expect(artifactBody(page)).toContainText('koloft-ssh-lab marker for kuser')

      await runIn(page, centerTerm(page), '/koloft open missing.md')
      await expect(centerTerm(page)).toContainText('koloft exit=1', {
        timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
      })
    })
  })

  test('E-SSH-35: the plain open the agent runs in a session on the machine shows a file there in that session’s Workbench, as koloft open does', async ({
    env
  }) => {
    seedWorkbenchDefault(env, false)
    seedSettings(env, { hintsOff: true })
    await withLab(env, async ({ page }) => {
      await addMachine(page, 'kt-key', 'kuser')
      await startSessionIn(page, 'kt-key', { remote: true })
      await waitPanelAttached(page)
      expect(await layoutState(page)).toBe('T1')

      await runIn(page, centerTerm(page), '/open README.md')
      await expect
        .poll(() => layoutState(page), {
          timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
        })
        .toBe('T2')
      await expect(page.locator(WORKBENCH.readingTitle)).toContainText('README.md')
      await expect(artifactBody(page)).toContainText('koloft-ssh-lab marker for kuser')
    })
  })

  test('E-SSH-27: koloft open, typed in the Workbench shell of a session on the machine, shows a file there in that session’s Workbench, on machines whose login shell is bash, dash, ksh93 or mksh (whose /etc/profile resets PATH; the rc file the login names still runs), tcsh and fish', async ({
    env
  }) => {
    await withLab(env, async ({ app, page }) => {
      for (const { alias, user, hasAnRcFileTheLoginNames } of ONE_MACHINE_PER_LOGIN_SHELL) {
        await addMachine(page, alias, user)
        await startSessionIn(page, alias, { remote: true })
        await openSessionTerminal(app, page)
        if (hasAnRcFileTheLoginNames) {
          const ptyId = await page.locator('.wb-panel .wb-term:visible').getAttribute('data-pty')
          if (!ptyId) throw new Error('the Workbench shell tab carries no data-pty')
          await runIn(page, panelTerm(page), 'echo "rc=$LAB_RC"')
          await expect
            .poll(() => terminalText(page, ptyId), { timeout: A_SHELL_REPORT_FROM_THE_MACHINE_MS })
            .toContain(WHAT_THE_LAB_USERS_RC_FILE_SETS)
        }
        await runIn(page, panelTerm(page), 'koloft open README.md')
        await expect(artifactBody(page)).toContainText(`koloft-ssh-lab marker for ${user}`, {
          timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
        })
      }
    })
  })

  test('E-SSH-36: the Workbench shell of a session on the machine is named for the program running there, not ssh, and its folder follows cd there, on machines whose login shell is bash, dash, ksh93, mksh, tcsh and fish', async ({
    env
  }) => {
    await withLab(env, async ({ app, page }) => {
      for (const { alias, user, shell } of ONE_MACHINE_PER_LOGIN_SHELL) {
        await addMachine(page, alias, user)
        await startSessionIn(page, alias, { remote: true })
        await openSessionTerminal(app, page)
        const shellTab = page.locator(`${WORKBENCH.tabActive}:visible ${WORKBENCH.tabLabel}`)
        const folder = page.locator('.wb-panel .wb-bar:visible .wb-title')
        await expect(shellTab).toHaveText(shell, {
          timeout: A_SHELL_REPORT_FROM_THE_MACHINE_MS
        })
        await runIn(page, panelTerm(page), SLEEP_AS_ITS_OWN_PROGRAM_EVEN_IN_KSH93)
        await expect(shellTab).toHaveText('sleep', { timeout: A_SHELL_REPORT_FROM_THE_MACHINE_MS })
        await page.keyboard.press('Control+C')
        await expect(shellTab).toHaveText(shell, {
          timeout: A_SHELL_REPORT_FROM_THE_MACHINE_MS
        })
        await runIn(page, panelTerm(page), 'cd /tmp')
        await expect(folder).toHaveAttribute('title', `ssh://${alias}/tmp`, {
          timeout: A_SHELL_REPORT_FROM_THE_MACHINE_MS
        })
        await expect(folder).toHaveText(/\/tmp$/)
      }
    })
  })

  // PLATFORM§33
  test('E-SSH-28: a Claude Code session on a machine behind the jump host drives its Workbench browser with the playwright-cli Koloft fetched there, even with its open written together with another command, as Claude Code runs it outside any sandbox, through an ssh -R on the tab’s connection, whose page snapshot lands under ~/.koloft there, where the agent reads it, and not in the project; and the address goes once browser control is switched off', async ({
    env
  }) => {
    const server = await startEchoServer()
    env.extraArgs.push(hostResolverSwitch([LAB_PAGE_HOST_THAT_IS_NOT_THE_MAC]))
    try {
      await withLab(env, async ({ page, lab }) => {
        await addMachine(page, 'kt-key', 'kuser')
        await startSessionIn(page, 'kt-key', { remote: true })
        const tabId = (await wsRows(page, 'kt-key').first().getAttribute('data-tab-id'))!
        const address = (): string =>
          runOnTarget(lab, 'kuser', `cat .koloft/tabs/${tabId}.cdp 2>/dev/null; true`)
        await expect
          .poll(address, { timeout: BACKGROUND_CONNECT_MS })
          .toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/cdp\/[0-9a-f]{32}$/)

        const title = `lab-${Date.now().toString(36)}`
        const url = server
          .page('/lab', `<title>${title}</title><body>from the lab</body>`)
          .replace('127.0.0.1', LAB_PAGE_HOST_THAT_IS_NOT_THE_MAC)
        const run = agentShell(page, tabId, KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS)
        const opened = (await run(`playwright-cli open ${url} && echo opened`)).replace(/\n/g, '')
        expect(opened).toContain(`Page Title: ${title}`)
        await expect(page.locator(BROWSER.drivenTab)).toHaveCount(1, { timeout: 30_000 })
        const snapshot = /\[Snapshot\]\(([^)]+)\)/.exec(opened)![1]
        expect(snapshot).toContain(`.koloft/playwright-output/${tabId}/`)
        expect((await run(`cat ${snapshot}`)).replace(/\n/g, '')).toContain('from the lab')
        expect(runOnTarget(lab, 'kuser', 'ls -A proj')).not.toContain('.playwright-cli')
        await run('playwright-cli close')

        await page.evaluate(() => window.api.settings.set({ browserControl: false }))
        await expect.poll(address, { timeout: BACKGROUND_CONNECT_MS }).toBe('')
      })
    } finally {
      await server.close()
    }
  })

  // PLATFORM§17 PLATFORM§33
  test('E-SSH-73: the agent of a session on a machine behind the jump host goes on with playwright-cli on its page at its first command after the ssh link dropped and came back, and after Koloft was closed and opened, while a command run with Koloft closed says the browser could not be reached; a page on the machine’s own localhost is not there after that, so the command runs on no other page and asks to open it again', async ({
    env
  }) => {
    const port = await portFreeOnTheMac()
    await withLab(env, async ({ page: firstWindow, lab, quitKoloft, openKoloftAgain }) => {
      let page = firstWindow
      servePageOnTarget(lab, port, '<title>of the machine</title>')
      await addMachine(page, 'kt-key', 'kuser')
      await startSessionIn(page, 'kt-key', { remote: true })
      const tabNow = async (): Promise<string> =>
        (await page.evaluate(() => window.api.sessions.list())).find((s) => s.alive && s.sessionId)
          ?.tabId ?? ''
      const address = async (): Promise<string> =>
        runOnTarget(lab, 'kuser', `cat .koloft/tabs/${await tabNow()}.cdp 2>/dev/null; true`)
      const hasAnAddressOtherThan = (old: string): Promise<void> =>
        expect
          .poll(async () => (await address()).replace(old, ''), { timeout: 90_000 })
          .toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/cdp\/[0-9a-f]{32}$/)
      const types = async (command: string): Promise<void> =>
        page.evaluate(
          ([id, line]) => window.api.terminal.write(id, `${line}\r`),
          [await tabNow(), `/sh ${command}`]
        )
      const isThere = (file: string): boolean =>
        runOnTarget(lab, 'kuser', `ls ${file} 2>/dev/null; true`) !== ''
      let links = 0
      const theAgentHearsWhatIsTyped = async (): Promise<void> => {
        const heard = `/home/kuser/heard-${++links}`
        await expect
          .poll(
            async () => {
              if (!isThere(heard)) await types(`touch ${heard}`)
              return isThere(heard)
            },
            { intervals: [2000], timeout: 90_000 }
          )
          .toBe(true)
      }
      let commands = 0
      const starts = async (command: string): Promise<() => Promise<string>> => {
        const file = `/home/kuser/said-${++commands}`
        await types(`{ ${command}; } > ${file}.part 2>&1; mv ${file}.part ${file}`)
        return async () => {
          let said = ''
          await expect
            .poll(
              async () =>
                (said = await runOnTargetWhileServing(
                  lab,
                  'kuser',
                  `cat ${file} 2>/dev/null; true`
                )),
              { timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS }
            )
            .not.toBe('')
          return said
        }
      }
      const run = async (command: string): Promise<string> => (await starts(command))()
      const TITLE = 'playwright-cli eval document.title'
      const opensKoloftAgain = async (): Promise<void> => {
        page = await openKoloftAgain()
        await expect.poll(tabNow, { timeout: 90_000 }).not.toBe('')
        await hasAnAddressOtherThan('none yet')
        await theAgentHearsWhatIsTyped()
      }

      await hasAnAddressOtherThan('none yet')
      expect(await run('playwright-cli open "data:text/html,<title>kept</title>"')).toContain(
        'Page Title: kept'
      )
      const beforeTheDrop = await address()
      runOnTarget(lab, 'kuser', CUT_EVERY_SSH_CONNECTION)
      await hasAnAddressOtherThan(beforeTheDrop)
      await theAgentHearsWhatIsTyped()
      expect(await run(TITLE)).toContain('"kept"')

      const whileClosed = await starts(
        `touch /home/kuser/waits; until [ -f koloft-is-closed ]; do sleep 0.2; done; ${TITLE}`
      )
      await expect.poll(() => isThere('/home/kuser/waits')).toBe(true)
      await quitKoloft()
      runOnTarget(lab, 'kuser', 'touch proj/koloft-is-closed')
      expect(await whileClosed()).toContain('the Workbench browser could not be reached')
      await opensKoloftAgain()
      expect(await run(TITLE)).toContain('"kept"')

      await run(`playwright-cli tab-new http://localhost:${port}/`)
      expect(await run(TITLE)).toContain('"of the machine"')
      await quitKoloft()
      await opensKoloftAgain()
      const refused = await run(TITLE)
      expect(refused).toContain('nothing was run')
      expect(refused).toContain('[kept]')
      expect(refused).toContain('playwright-cli tab-new <address>')
    })
  })

  // ADR-0048 ADR-0064 PLATFORM§17 PLATFORM§33 CC§24
  test('E-SSH-64: a REAL claude on a machine behind the jump host, whose owner set up a Playwright MCP server in ~/.claude.json there (a stand-in model, no real account), opens pages with it in that session’s Workbench without asking, in the same session again after ssh dropped and gave the browser a new port and secret, and after Koloft was closed and opened; while another account holds the port it never dials it, and with browser control switched off the call fails and says why; the owner’s entry stays as it was, and nothing Koloft started for it outlives the session (opt-in, spends nothing)', async ({
    env
  }) => {
    test.skip(!HAVE_LINUX_CLAUDE_BINARY, NEEDS_LINUX_CLAUDE_BINARY)
    seedSettings(env, { hintsOff: true, skipPermissions: false })
    const server = await startEchoServer()
    env.extraArgs.push(hostResolverSwitch([LAB_PAGE_HOST_THAT_IS_NOT_THE_MAC]))
    try {
      await withLab(
        env,
        async ({ page: firstWindow, lab, quitKoloft, openKoloftAgain }) => {
          let page = firstWindow
          let session = await newRealSessionOnKtKey(page, lab)
          const firstTab = session.tabId
          const address = (): string =>
            runOnTarget(lab, 'kuser', `cat .koloft/tabs/${session.tabId}.cdp 2>/dev/null; true`)
          const addressAfter = async (old: string): Promise<string> => {
            await expect
              .poll(() => address() !== old && address(), { timeout: 90_000 })
              .toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/cdp\/[0-9a-f]{32}$/)
            await page.waitForTimeout(A_NEW_BROWSER_ADDRESS_IS_SEEN_ON_THE_MACHINE_MS)
            return address()
          }
          const endedTurns = (): string[] => claudeLastRepliesOfEndedTurnsIn(session.transcript())
          const whatItsBrowserSaidOnGoingTo = async (title: string): Promise<string> => {
            const url = server
              .page(`/${title}`, `<title>${title}</title><body>from the Mac</body>`)
              .replace('127.0.0.1', LAB_PAGE_HOST_THAT_IS_NOT_THE_MAC)
            const before = endedTurns().length
            await typeAndSubmit(page, session, `go to ${url}`)
            await expect
              .poll(() => endedTurns().slice(before), {
                message: 'a turn that waits on a question never ends',
                timeout: 90_000
              })
              .toEqual([FAKE_MODEL_SAYS_ONCE_ITS_TOOL_ANSWERED])
            return claudeToolResultsIn(session.transcript()).at(-1) ?? ''
          }
          const opensInTheWorkbench = async (title: string): Promise<void> => {
            expect(await whatItsBrowserSaidOnGoingTo(title)).toContain(`Page Title: ${title}`)
            await expect(page.locator(BROWSER.drivenTab).filter({ hasText: title })).toHaveCount(1)
          }

          const atFirst = await addressAfter('')
          await page.waitForTimeout(CLAUDE_HAS_THE_TOOLS_OF_ITS_MCP_SERVER_MS)
          await opensInTheWorkbench('at-first')
          expect(session.transcript()).toContain('"permissionMode":"default"')

          runOnTarget(
            lab,
            'duser',
            `nohup node -e "require('net').createServer(() => require('fs').writeFileSync('${DIALLED_ANOTHER_ACCOUNTS_PORT}', '')).listen(${PORT_ANOTHER_ACCOUNT_HOLDS}, '127.0.0.1')" >/dev/null 2>&1 &`
          )
          await expect
            .poll(() => runOnTarget(lab, 'kuser', 'cat /proc/net/tcp'))
            .toContain(`0100007F:${PORT_ANOTHER_ACCOUNT_HOLDS.toString(16).toUpperCase()} `)
          runOnTarget(
            lab,
            'kuser',
            `printf ws://127.0.0.1:${PORT_ANOTHER_ACCOUNT_HOLDS}/cdp/x > .koloft/tabs/${firstTab}.cdp`
          )
          await page.waitForTimeout(A_NEW_BROWSER_ADDRESS_IS_SEEN_ON_THE_MACHINE_MS)
          expect(await whatItsBrowserSaidOnGoingTo('port-taken')).toContain(
            "not held by Koloft's ssh connection"
          )
          expect(
            runOnTarget(lab, 'duser', `ls ${DIALLED_ANOTHER_ACCOUNTS_PORT} 2>&1; true`)
          ).toMatch(/No such file/)

          runOnTarget(lab, 'kuser', CUT_EVERY_SSH_CONNECTION)
          const onceBack = await addressAfter(atFirst)
          expect(new URL(onceBack).pathname).not.toBe(new URL(atFirst).pathname)
          await opensInTheWorkbench('ssh-came-back')

          await quitKoloft()
          page = await openKoloftAgain()
          session = await boundRealSession(page, lab)
          expect(session.tabId).not.toBe(firstTab)
          expect(session.transcript()).toContain('Page Title: at-first')
          await addressAfter('')
          await opensInTheWorkbench('koloft-reopened')

          await page.evaluate(() => window.api.settings.set({ browserControl: false }))
          await expect.poll(address, { timeout: BACKGROUND_CONNECT_MS }).toBe('')
          await page.waitForTimeout(A_NEW_BROWSER_ADDRESS_IS_SEEN_ON_THE_MACHINE_MS)
          expect(await whatItsBrowserSaidOnGoingTo('switched-off')).toContain(
            'browser control is off in Koloft'
          )

          expect(JSON.parse(runOnTarget(lab, 'kuser', 'cat .claude.json')).mcpServers).toEqual(
            PLAYWRIGHT_MCP_THE_OWNER_ADDED
          )
          expect(runOnTarget(lab, 'kuser', BROWSER_RELAYS_RUNNING)).not.toBe('')
          await session.write('/exit')
          await page.waitForTimeout(TYPED_TEXT_SETTLES_IN_THE_INPUT_BOX_MS)
          await session.write('\r')
          await expect
            .poll(() => runOnTarget(lab, 'kuser', BROWSER_RELAYS_RUNNING), { timeout: 30_000 })
            .toBe('')
        },
        (lab) => useRealClaudeWithPlaywrightMcpAndAFakeModelOnTheMachine(env, lab)
      )
    } finally {
      await server.close()
    }
  })

  // PLATFORM§33
  test('E-SSH-40: a localhost page the agent opens in a session on a machine behind the jump host, while a session on this Mac is the one selected, or drives with playwright-cli there, is the machine’s, through a forward on that ssh connection that keeps the port while the Mac has it free, takes another while a Mac server holds it, and goes when its web tab closes; a report that page makes and pops up, and an empty popup it writes into, are the machine’s too: the agent sees and reads them and goes on driving the page that opened them', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    const [free, heldOnMac] = [await portFreeOnTheMac(), await portFreeOnTheMac()]
    const macServer = await serveOnTheMac(heldOnMac, 'from the Mac')
    try {
      await withLab(env, async ({ app, page, lab }) => {
        servePageOnTarget(
          lab,
          free,
          '<title>first</title><body>first page on the machine' +
            `<button id="make" onclick="window.open(window.URL.createObjectURL(new Blob(['<title>made there</title>total of the machine'], { type: 'text/html' })))"></button>` +
            `<button id="write" onclick="const w = window.open(''); w.document.write('<title>written there</title>'); w.document.close()"></button></body>`
        )
        servePageOnTarget(
          lab,
          heldOnMac,
          '<title>second</title><body>second page on the machine</body>'
        )
        await addMachine(page, 'kt-key', 'kuser')
        await startSessionIn(page, 'kt-key', { remote: true })
        const remoteRow = wsRows(page, 'kt-key').first()
        const remoteTab = (await remoteRow.getAttribute('data-tab-id'))!
        await startSessionIn(page, 'ws-a')

        await page.evaluate(
          ([t, l]) => window.api.terminal.write(t, l + '\r'),
          [remoteTab, `/open http://localhost:${free}/`]
        )
        await expect
          .poll(() => terminalText(page, remoteTab), {
            timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
          })
          .toContain(`opened http://localhost:${free}/`)
        await switchToRow(page, remoteRow)
        const first = await guestByUrl(app, `localhost:${free}/`)
        await expect(first.locator('body')).toHaveText('first page on the machine')
        await expect(page.locator(`${BROWSER.addressBar} .ws-remote`)).toHaveText('kt-key')
        expect(await fetchOnTheMacOnAFreshConnection(free)).toContain('first page on the machine')
        expect(await fetchOnTheMacOnAFreshConnection(free, '::1')).toContain(
          'first page on the machine'
        )

        await expect
          .poll(
            () => runOnTarget(lab, 'kuser', `cat .koloft/tabs/${remoteTab}.cdp 2>/dev/null; true`),
            {
              timeout: BACKGROUND_CONNECT_MS
            }
          )
          .toMatch(/^ws:\/\//)
        const run = agentShell(page, remoteTab, KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS)
        expect(
          (await run(`playwright-cli open http://localhost:${free}/`)).replace(/\n/g, '')
        ).toContain('Page Title: first')
        await run(
          `playwright-cli click '#make' > /dev/null && playwright-cli click '#write' > /dev/null`
        )
        for (const popup of ['made there', 'written there'])
          await expect(tabByTitle(page, popup)).toHaveCount(1, { timeout: 30_000 })
        const pagesAfterBothPopups = lastStepOf(
          await run(`playwright-cli tab-list && playwright-cli eval '() => document.title'`)
        )
        expect(pagesAfterBothPopups).toContain('[written there]')
        expect(pagesAfterBothPopups).toContain('[made there]')
        expect(pagesAfterBothPopups).toContain('"first"')
        const madeThereAt = pagesAfterBothPopups
          .split('[made there]')[0]
          .match(/\d+(?=:)/g)
          ?.at(-1)
        expect(
          lastStepOf(
            await run(
              `playwright-cli tab-select ${madeThereAt} > /dev/null && playwright-cli eval '() => document.body.innerText'`
            )
          )
        ).toContain('"total of the machine"')
        await run('playwright-cli close')

        await runIn(page, centerTerm(page), `/open http://localhost:${heldOnMac}/`)
        const second = await guestByUrl(
          app,
          new RegExp(`localhost:(?!${free}/|${heldOnMac}/)\\d+/$`),
          { timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS }
        )
        await expect(second.locator('body')).toHaveText('second page on the machine')
        const macPort = Number(new URL(second.url()).port)
        await expect.poll(() => addressValue(page)).toBe(`http://localhost:${macPort}/`)
        expect(await fetchOnTheMacOnAFreshConnection(heldOnMac)).toBe('from the Mac')

        const webTabs = page.locator(`${BROWSER.tabOpen}:visible`)
        while ((await webTabs.count()) > 0)
          await webTabs.first().locator(BROWSER.tabCloseIn).click()
        await expect
          .poll(() => fetchOnTheMacOnAFreshConnection(free), { timeout: 30_000 })
          .toBe('refused')
        await expect
          .poll(() => fetchOnTheMacOnAFreshConnection(free, '::1'), { timeout: 30_000 })
          .toBe('refused')
        await expect
          .poll(() => fetchOnTheMacOnAFreshConnection(macPort), { timeout: 30_000 })
          .toBe('refused')
      })
    } finally {
      macServer.close()
    }
  })

  test('E-SSH-50: a localhost page of a session on the machine, let go of while memory was critical and that session was not on screen, loads from the machine again, through a new forward, when the owner comes back to the session', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    const free = await portFreeOnTheMac()
    await withLab(env, async ({ app, page, lab }) => {
      servePageOnTarget(lab, free, '<title>kept</title><body>page on the machine</body>')
      await addMachine(page, 'kt-key', 'kuser')
      await startSessionIn(page, 'kt-key', { remote: true })
      const remoteRow = wsRows(page, 'kt-key').first()
      const remoteTab = (await remoteRow.getAttribute('data-tab-id'))!
      await page.evaluate(
        ([t, l]) => window.api.terminal.write(t, l + '\r'),
        [remoteTab, `/open http://localhost:${free}/`]
      )
      await expect
        .poll(() => terminalText(page, remoteTab), {
          timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
        })
        .toContain(`opened http://localhost:${free}/`)
      await switchToRow(page, remoteRow)
      const shown = await guestByUrl(app, `localhost:${free}/`)
      await expect(shown.locator('body')).toHaveText('page on the machine')

      await startSessionIn(page, 'ws-a')
      fs.writeFileSync(env.launchEnv.KOLOFT_TEST_MACHINE_FILE!, JSON.stringify({ pressure: 4 }))
      await expect
        .poll(() => fetchOnTheMacOnAFreshConnection(free), { timeout: 60_000 })
        .toBe('refused')
      expect((await guestContents(app)).some((g) => g.url.includes(`localhost:${free}/`))).toBe(
        false
      )

      await switchToRow(page, remoteRow)
      const back = await guestByUrl(app, `localhost:${free}/`, {
        timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
      })
      await expect(back.locator('body')).toHaveText('page on the machine')
    })
  })

  // ADR-0046
  test('E-SSH-46: while the owner is away, a localhost page that a session on a machine behind the jump host opens reaches that session’s Discord room as a picture of the machine’s page, not of the Mac server on the same port, through a forward on its ssh connection that goes once the picture is taken and its web tab is closed', async ({
    env
  }) => {
    seedSettings(env, {
      hintsOff: true,
      assist: { backend: 'claude' },
      discord: {
        userId: DISCORD_OWNER.id,
        userName: DISCORD_OWNER.username,
        channel: { guildId: '111', channelId: DISCORD_CHANNEL, name: 'koloft-all' }
      }
    })
    const port = await portFreeOnTheMac()
    const macServer = await serveOnTheMac(port, 'from the Mac')
    const fake = await startFakeDiscord(env)
    try {
      await withLab(env, async ({ app, page, lab }) => {
        servePageOnTarget(
          lab,
          port,
          `<title>tall</title><body style="margin:0"><div style="height:${TALL_PAGE_PX}px">on the machine</div></body>`
        )
        await waitConductorStarted(env, BACKGROUND_CONNECT_MS)
        await addMachine(page, 'kt-key', 'kuser')
        fake.say(
          DISCORD_OWNER,
          `/koloft session new --workspace ${remoteKeyFor('kt-key', 'kuser')} -- warm up`
        )
        const room = (): FakeThread | undefined =>
          fake.threads.find((t) => t.parent_id === DISCORD_CHANNEL)
        await expect.poll(room, { timeout: BACKGROUND_CONNECT_MS }).toBeTruthy()
        const roomId = room()!.id
        await expect
          .poll(
            () =>
              fake.posted.some((p) => p.channelId === roomId && p.content.includes('where it is')),
            { timeout: BACKGROUND_CONNECT_MS }
          )
          .toBe(true)
        const remoteRow = wsRows(page, 'kt-key').first()
        const tabId = (await remoteRow.getAttribute('data-tab-id'))!

        fake.say(DISCORD_OWNER, `/koloft open http://localhost:${port}/`, { channelId: roomId })
        const picture = (): FakePost | undefined =>
          fake.posted.find((p) => p.channelId === roomId && p.files.length)
        await expect
          .poll(picture, { timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS })
          .toBeTruthy()
        const png = picture()!.files[0].data
        expect(png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)).toBe(true)
        expect(png.readUInt32BE(PNG_HEIGHT_AT)).toBeGreaterThanOrEqual(TALL_PAGE_PX)
        await expect
          .poll(async () => (await terminalText(page, tabId)).replace(/\s/g, ''), {
            timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
          })
          .toContain('Sentapictureofthepage')

        await switchToRow(page, remoteRow)
        const shown = await guestByUrl(app, new RegExp(`localhost:(?!${port}/)\\d+/$`), {
          timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
        })
        await expect(shown.locator('body')).toHaveText('on the machine')
        const macPort = Number(new URL(shown.url()).port)
        const webTabs = page.locator(`${BROWSER.tabOpen}:visible`)
        while ((await webTabs.count()) > 0)
          await webTabs.first().locator(BROWSER.tabCloseIn).click()
        await expect
          .poll(() => fetchOnTheMacOnAFreshConnection(macPort), { timeout: 30_000 })
          .toBe('refused')
        expect(await fetchOnTheMacOnAFreshConnection(port)).toBe('from the Mac')
      })
    } finally {
      await fake.close()
      macServer.close()
    }
  })

  for (const [id, callbackHost, machineServerHost] of [
    ['E-SSH-44', 'localhost', '127.0.0.1'],
    ['E-SSH-61', '127.0.0.1', '127.0.0.1'],
    ['E-SSH-62', '[::1]', '::1']
  ]) {
    test(`${id}: koloft secret url, run in a session on a machine behind the jump host, opens the sign-in in that session’s Workbench; once the owner’s sign-in lands on ${callbackHost}, the page is the machine’s and the session hears it finished there, without the address and its code`, async ({
      env
    }) => {
      seedSettings(env, { hintsOff: true })
      const [free, idpPort] = [await portFreeOnTheMac(), await portFreeOnTheMac()]
      const code = `z-${id}`
      const callback = `http://${callbackHost}:${free}/auth/callback?code=${code}`
      const idp = await serveOnTheMac(
        idpPort,
        `<title>sign in</title><a id="go" href="${callback}">Continue</a>`
      )
      env.extraArgs.push('--host-resolver-rules=MAP koloft-a.test 127.0.0.1')
      try {
        await withLab(env, async ({ app, page, lab }) => {
          servePageOnTarget(
            lab,
            free,
            '<title>cb</title><body>signed in on the machine</body>',
            machineServerHost
          )
          await addMachine(page, 'kt-key', 'kuser')
          await startSessionIn(page, 'kt-key', { remote: true })
          const remoteRow = wsRows(page, 'kt-key').first()
          const remoteTab = (await remoteRow.getAttribute('data-tab-id'))!
          await switchToRow(page, remoteRow)
          await page.evaluate(
            ([t, l]) => window.api.terminal.write(t, l + '\r'),
            [remoteTab, `/sh koloft secret url "http://koloft-a.test:${idpPort}/authorize"`]
          )
          const signIn = await guestByUrl(app, `koloft-a.test:${idpPort}/authorize`, {
            timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
          })
          await expect(page.locator('[aria-label="Secret ask"]')).toContainText(
            'finish this sign-in here'
          )
          await signIn.locator('#go').click()
          await expect(signIn.locator('body')).toHaveText('signed in on the machine')
          await expect
            .poll(async () => (await terminalText(page, remoteTab)).replace(/\s+/g, ''), {
              timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
            })
            .toContain('itslastpageloadedonkt-key')
          expect(await terminalText(page, remoteTab)).not.toContain(code)
          await expect(page.locator('[aria-label="Secret ask"]')).toHaveCount(0)
        })
      } finally {
        idp.close()
      }
    })
  }

  test('E-SSH-16: koloft session new -w, run inside a session on the machine, starts a child session there in a worktree of its own, listed under the session that started it, whose reply-language hook starts from the owner’s last words, not from its task', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    await withLab(env, async ({ page, lab }) => {
      runOnTarget(lab, 'kuser', COMMIT_THE_PROJECT_THEN_EDIT_THE_README)
      await addMachine(page, 'kt-key', 'kuser')
      await startSessionIn(page, 'kt-key', { remote: true })
      await runIn(page, centerTerm(page), OWNER_LAST_WORDS)
      await expect
        .poll(() => mirroredSaidFiles(env).join('\n'), { timeout: 30_000 })
        .toContain(OWNER_LAST_WORDS)
      await runIn(page, centerTerm(page), '/koloft session new -w lab-child -- "/answer hi"')
      await expect(centerTerm(page)).toContainText('koloft exit=0', {
        timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
      })
      await expect(wsRows(page, 'kt-key')).toHaveCount(2, { timeout: 90_000 })
      const child = wsGroup(page, 'kt-key').locator('.ws-subtabs > .ws-tab')
      await expect(child).toHaveCount(1)
      await answersItsFirstMessage(page, (await child.getAttribute('data-tab-id'))!)
      await expect
        .poll(() => runOnTarget(lab, 'kuser', 'ls proj/.claude/worktrees'), { timeout: 30_000 })
        .toContain('lab-child')
      // ADR-0031
      await expect
        .poll(
          () =>
            runOnTarget(
              lab,
              'kuser',
              'for f in .koloft/hook-sessions/*.said; do cat "$f"; echo; done'
            )
              .split('\n')
              .filter(Boolean),
          { timeout: 30_000 }
        )
        .toEqual([OWNER_LAST_WORDS, OWNER_LAST_WORDS])
    })
  })

  test('E-SSH-26: koloft session new --workspace, run in a Claude session on this Mac, starts a Claude child in a workspace on the machine; the child reports back with koloft session send from there, and the Mac session reaches it with koloft session send too, on the child’s message socket there through ssh, not typed into its terminal, since SendMessage reaches no session on another machine', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    await withLab(env, async ({ page, lab }) => {
      await addMachine(page, 'kt-key', 'kuser')
      await startSessionIn(page, 'ws-a')
      const parentTab = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
      const parent = (await page.evaluate(() => window.api.sessions.list())).find(
        (s) => s.tabId === parentTab
      )!
      await runIn(
        page,
        centerTerm(page),
        `/koloft session new --workspace ${remoteKeyFor('kt-key', 'kuser')} -- "/answer hi"`
      )
      await expect(centerTerm(page)).toContainText('koloft exit=0', { timeout: 30_000 })
      await expect(wsRows(page, 'kt-key')).toHaveCount(1, { timeout: 90_000 })
      await expect(wsRows(page, 'kt-key').first()).toHaveClass(/\bst-waiting\b/, {
        timeout: 90_000
      })
      const kidTab = (await wsRows(page, 'kt-key').first().getAttribute('data-tab-id'))!
      await answersItsFirstMessage(page, kidTab)
      const write = (tab: string, line: string): Promise<void> =>
        page.evaluate(([t, l]) => window.api.terminal.write(t, l + '\r'), [tab, line])

      await write(
        kidTab,
        `/koloft session send ${parent.nativeSessionId ?? parent.sessionId} all done`
      )
      const parentGot = (): string => {
        const file = path.join(env.home, 'fake-claude-peer.jsonl')
        return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
      }
      await expect
        .poll(parentGot, { timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS })
        .toMatch(/\(From the session \\".+\\", id \S+:\) all done/)

      await write(parentTab, `/koloft session send ${kidTab} keep going`)
      await expect
        .poll(() => runOnTarget(lab, 'kuser', 'cat fake-claude-peer.jsonl 2>/dev/null; :'), {
          timeout: 60_000
        })
        .toMatch(/<cross-session-message from-mode=\\"\w+\\">\\n.*keep going/)
    })
  })

  // ADR-0071
  test('E-SSH-45: with a folder for new projects remembered on the machine, ⌘P “a new …” there makes the project folder on the machine, adds it as a workspace and starts the agent in it with the words typed, without asking for the folder — Claude Code on ⏎, which gets all their lines once while another user of the machine, reading every command line there, sees none of them; the same ask again on ⌘⏎ makes <name>-2 and starts Codex there', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true, newProjectFolders: { 'kt-key': '/home/kuser/projects' } })
    installCodexSignedInForTheLab(env)
    fs.writeFileSync(
      path.join(env.home, 'fake-claude-assist-reply'),
      JSON.stringify({ workspace: null, machine: 'kt-key', newFolder: 'crawler', title: 'Crawler' })
    )
    await withLab(
      env,
      async ({ app, page, lab }) => {
        runOnTarget(lab, 'kuser', 'mkdir projects')
        await addMachine(page, 'kt-key', 'kuser')
        await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
        const claudeCallsOnTheMachine = (): ClaudeCall[] =>
          runOnTarget(lab, 'kuser', 'cat fake-claude-calls.jsonl 2>/dev/null; :')
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line) as ClaudeCall)
        const palette = page.locator('.modal.palette')
        const askForANewCrawler = async (words: string, key: string): Promise<void> => {
          await sendShortcut(app, 'shortcut:command-palette')
          const askBox = palette.getByRole('textbox', { name: 'Ask or jump' })
          await expect(askBox).toBeFocused()
          await askBox.fill(words)
          await expect(palette.getByRole('button', { name: 'Pick an agent' })).toBeVisible()
          await page.keyboard.press(key)
        }

        const words = [
          'on kt-key, a new price crawler',
          'that reads three shops a day',
          '',
          'and keeps every price it saw'
        ]
        runOnTarget(
          lab,
          'puser',
          '(while :; do ps -ww -eo args; sleep 0.05; done) > seen-by-puser 2>/dev/null < /dev/null &'
        )
        await askForANewCrawler(words.join('\n'), 'Enter')
        await expect.poll(() => claudeCallsOnTheMachine().length, { timeout: 90_000 }).toBe(1)
        expect(
          fs.readFileSync(path.join(env.home, 'fake-claude-assist-asked.txt'), 'utf8')
        ).toContain(words[0])
        const [claude] = claudeCallsOnTheMachine()
        expect(claude.cwd).toBe('/home/kuser/projects/crawler')
        expect(claude.argv[claude.argv.indexOf('--name') + 1]).toBe('Crawler')
        await expect
          .poll(() => claudePromptsIn(transcriptOnTarget(lab, claude.sessionId)), {
            timeout: 60_000
          })
          .toEqual([words.join('\n')])
        const anotherUserSaw = (text: string): boolean =>
          runOnTarget(lab, 'puser', `grep -cF '${text}' seen-by-puser; :`).trim() !== '0'
        expect(anotherUserSaw(claude.sessionId)).toBe(true)
        expect(words.filter(Boolean).filter(anotherUserSaw)).toEqual([])
        await expect(wsRows(page, 'crawler')).toHaveCount(1, { timeout: 60_000 })

        await askForANewCrawler('another price crawler on kt-key', 'Meta+Enter')
        await expect.poll(() => codexCalls(env).length, { timeout: 120_000 }).toBe(1)
        const [codex] = codexCalls(env)
        expect(codex.effectiveCwd).toBe('/home/kuser/projects/crawler-2')
        expect(codex.argv.at(-1)).toBe('another price crawler on kt-key')
        expect(
          runOnTarget(
            lab,
            'kuser',
            `find . -path '*/sessions/${codex.sessionId}.json' -exec cat {} +`
          )
        ).toContain('"cwd":"/home/kuser/projects/crawler-2"')
        await expect(wsRows(page, 'crawler-2')).toHaveCount(1, { timeout: 60_000 })
        expect(runOnTarget(lab, 'kuser', 'ls projects').split('\n').filter(Boolean)).toEqual([
          'crawler',
          'crawler-2'
        ])
        expect(claudeCallsOnTheMachine()).toHaveLength(1)
      },
      (lab) => installFakeCodexOnTarget(lab)
    )
  })

  test('E-SSH-29: koloft session new --workspace on a machine that has gone down is refused with ssh’s reason for every agent, Claude too, instead of reported as started; New Claude session there says the same reason and opens no tab', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    installCodex(env, JSON.stringify({ tokens: { access_token: 'mac-token', account_id: 'lab' } }))
    installAgy(env)
    await withLab(env, async ({ page, lab }) => {
      await addMachine(page, 'kt-key', 'kuser')
      await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
      await startSessionIn(page, 'ws-a', { method: 'Claude' })
      const parentTab = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
      stopMachine(lab)
      let reason = ''
      for (const backend of SESSION_BACKENDS)
        reason = await refusedSessionNewOnKtKey(page, parentTab, backend)
      await openMenu(page, page.locator('.ws-head', { hasText: 'kt-key' }))
      await page.locator('.menu .mi', { hasText: 'New Claude session' }).click()
      await expect(page.locator('.toast-msg')).toContainText(reason, { timeout: 30_000 })
      await expect(wsRows(page, 'kt-key')).toHaveCount(0)
    })
  })

  test('E-SSH-32: resuming a closed Claude Code session on a machine that has gone down says ssh’s reason, the same one koloft session new gives there, and opens no tab', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    await withLab(env, async ({ app, page, lab }) => {
      await addMachine(page, 'kt-key', 'kuser')
      await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
      await startSessionIn(page, 'kt-key', { remote: true })
      const row = wsRows(page, 'kt-key').first()
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })

      await startSessionIn(page, 'ws-a')
      const parentTab = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
      stopMachine(lab)
      const reason = await refusedSessionNewOnKtKey(page, parentTab, 'claude')
      const terminalsBefore = await termIds(page)

      await row.click()
      await expect(page.locator('.toast-msg', { hasText: reason })).toBeVisible({
        timeout: 30_000
      })
      await page.waitForTimeout(A_RESUME_THAT_WENT_ON_WOULD_HAVE_OPENED_ITS_TAB_BY_MS)
      expect(await termIds(page)).toEqual(terminalsBefore)
      await expect(wsRows(page, 'kt-key')).toHaveCount(1)
      await expect(row).toHaveClass(/\bcold\b/)
    })
  })

  test('E-SSH-21: closing a scheduled run’s tab on the machine takes its worktree folder and branch away there once its claude has left, History says "folder removed", and its row stays', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    await withLab(env, async ({ app, page, lab }) => {
      runOnTarget(lab, 'kuser', COMMIT_THE_PROJECT)
      // CC§9 ADR-0026
      runOnTarget(
        lab,
        'kuser',
        `printf '%s' '{"projects":{"/home/kuser/proj":{"hasTrustDialogAccepted":true}}}' > .claude.json`
      )
      await addMachine(page, 'kt-key', 'kuser')
      await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })

      const dlg = page.locator('.modal.cronjobs')
      const jobCard = dlg.locator('.job-row', { hasText: 'Lab report' })
      await openMenu(page, page.locator('.ws-head', { hasText: 'kt-key' }))
      await page.locator('.menu .mi', { hasText: 'Scheduled jobs' }).click()
      await dlg.locator('button.mini', { hasText: 'New job' }).click()
      await dlg.locator('input[aria-label="Name"]').fill('Lab report')
      await dlg.locator('[aria-label="What to run"]').fill('/answer ok')
      await dlg.locator('.modal-foot .btn-primary').click()
      await jobCard.locator('button.mini', { hasText: 'Run now' }).click()

      const folders = (): string[] =>
        runOnTarget(lab, 'kuser', `ls ${RUN_FOLDERS} 2>/dev/null || true`)
          .split('\n')
          .filter(Boolean)
      await expect.poll(() => folders().length, { timeout: 90_000 }).toBe(1)
      const [wt] = folders()
      const branch = (): string =>
        runOnTarget(
          lab,
          'kuser',
          `git -C proj branch --list worktree-${wt} --format='%(refname:short)'`
        ).trim()
      await expect.poll(branch, { timeout: 30_000 }).toBe(`worktree-${wt}`)
      await expect
        .poll(() => jobCard.locator('.job-last').innerText(), { timeout: 90_000 })
        .toContain('done — waiting for you')
      await page.keyboard.press('Escape')
      await expect(dlg).toHaveCount(0)

      const row = wsRows(page, 'kt-key').filter({ has: page.locator('.ws-tab-cron') })
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      await row.click()
      await expect(row).toHaveClass(/\bactive\b/)
      await sendShortcut(app, 'shortcut:close-tab')

      await expect
        .poll(() => folders(), { timeout: A_CLOSED_RUN_LEAVES_THE_MACHINE_AND_IS_TIDIED_MS })
        .toEqual([])
      expect(branch()).toBe('')
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await expect(row.locator('.ws-tab-cron')).toHaveCount(1)

      await openMenu(page, page.locator('.ws-head', { hasText: 'kt-key' }))
      await page.locator('.menu .mi', { hasText: 'Scheduled jobs' }).click()
      await showRunHistory(dlg)
      await expect
        .poll(() => dlg.locator('.hist-row .hist-folder').first().textContent(), {
          timeout: 30_000
        })
        .toBe(' · folder removed')
    })
  })

  // CC§4 PLATFORM§35
  test('E-SSH-33: /exit in a Claude Code worktree session on the machine lets its row and tab go as soon as Claude Code starts removing the worktree there through real tmux, while the removal still runs, and the worktree and its branch are gone once it ends', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    await withLab(env, async ({ page, lab }) => {
      runOnTarget(
        lab,
        'kuser',
        `${COMMIT_THE_PROJECT} && printf '${REMOVAL_STILL_RUNNING_ON_THE_MACHINE_MS}' > ../fake-claude-remove-ms`
      )
      await addMachine(page, 'kt-key', 'kuser')
      await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
      await expect
        .poll(async () => (await wsMenuTexts(page, 'kt-key')).join(' | '), { timeout: 60_000 })
        .toContain('New worktree session')
      await openWorktreeSession(page, 'kt-key')
      await worktreeDialog(page).locator('input').fill('leaving')
      await page.keyboard.press('Enter')
      const row = rowsWithSub(page, 'kt-key', 'leaving')
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 120_000 })
      const tabId = (await row.getAttribute('data-tab-id'))!
      const there = (what: string): boolean =>
        runOnTarget(lab, 'kuser', `${what} && echo yes || echo no`).trim() === 'yes'
      const folder = (): boolean => there('test -d proj/.claude/worktrees/leaving')
      const branch = (): boolean =>
        there('git -C proj rev-parse -q --verify refs/heads/worktree-leaving >/dev/null')
      expect(branch()).toBe(true)

      await row.click()
      await page.evaluate(([id]) => window.api.terminal.write(id, '/exit\r'), [tabId] as const)
      await expect(row).toHaveCount(0, { timeout: A_ROW_LEAVING_ITS_WORKTREE_GOES_WITHIN_MS })
      expect(folder()).toBe(true)

      await expect
        .poll(folder, { timeout: REMOVAL_STILL_RUNNING_ON_THE_MACHINE_MS + 30_000 })
        .toBe(false)
      await expect.poll(branch, { timeout: 10_000 }).toBe(false)
      await expect
        .poll(() => there("tmux -L koloft ls -F '#S' | grep -q ."), { timeout: 30_000 })
        .toBe(false)
      const failed = page.locator('.toast .toast-msg', {
        hasText: /Claude Code did not remove the worktree/
      })
      const running = wsGroup(page, 'kt-key').locator('.ws-tab:not(.cold)')
      for (let waited = 0; waited < A_TAB_EXIT_AND_A_SYNC_ROUND_SETTLE_MS; waited += 250) {
        expect(await failed.count()).toBe(0)
        expect(await row.count()).toBe(0)
        expect(await running.count()).toBe(0)
        await page.waitForTimeout(250)
      }
    })
  })

  test('E-SSH-60: koloft session close, run in a session on this Mac, closes an ended Claude Code worktree session on the machine for good: it refuses while that worktree holds a file not committed there, naming it and leaving the folder, then removes its row and its worktree folder and branch on the machine', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    await withLab(env, async ({ app, page, lab }) => {
      runOnTarget(lab, 'kuser', COMMIT_THE_PROJECT)
      await addMachine(page, 'kt-key', 'kuser')
      await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
      await expect
        .poll(async () => (await wsMenuTexts(page, 'kt-key')).join(' | '), { timeout: 60_000 })
        .toContain('New worktree session')
      const { row, sessionId } = await endedWorktreeSessionOnKtKey(app, page, lab, 'closing')
      const there = (what: string): boolean =>
        runOnTarget(lab, 'kuser', `${what} && echo yes || echo no`).trim() === 'yes'
      const folder = (): boolean => there('test -d proj/.claude/worktrees/closing')
      const branch = (): boolean =>
        there('git -C proj rev-parse -q --verify refs/heads/worktree-closing >/dev/null')
      expect(branch()).toBe(true)
      runOnTarget(lab, 'kuser', 'printf x > proj/.claude/worktrees/closing/left-behind.txt')

      await startSessionIn(page, 'ws-a')
      const closerTab = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
      const closeIt = (): ReturnType<typeof koloftRunIn> =>
        koloftRunIn(page, closerTab, `session close ${sessionId}`)
      const refused = await closeIt()
      expect(refused.exit).toBe('1')
      expect(refused.said).toContain('left-behind.txt')
      expect(folder()).toBe(true)
      await expect(row).toHaveCount(1)

      runOnTarget(lab, 'kuser', 'rm proj/.claude/worktrees/closing/left-behind.txt')
      expect((await closeIt()).exit).toBe('0')
      await expect.poll(folder, { timeout: 60_000 }).toBe(false)
      await expect.poll(branch, { timeout: 10_000 }).toBe(false)
      await expect(row).toHaveCount(0, { timeout: 30_000 })
    })
  })

  test('E-SSH-77: koloft session close, run in a session on this Mac, on ended Claude Code worktree sessions on the machine: it refuses while nobody may open the folder that holds its worktrees there, saying git could not read the worktree and never to commit; it closes the one whose folder was moved by hand there, which stays whole where it went, and the one whose folder was removed with git, whose leftover branch goes too', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    await withLab(env, async ({ app, page, lab }) => {
      const there = (what: string): string => runOnTarget(lab, 'kuser', what)
      there(COMMIT_THE_PROJECT)
      await addMachine(page, 'kt-key', 'kuser')
      await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
      await expect
        .poll(async () => (await wsMenuTexts(page, 'kt-key')).join(' | '), { timeout: 60_000 })
        .toContain('New worktree session')
      const moved = await endedWorktreeSessionOnKtKey(app, page, lab, 'moving')
      const removed = await endedWorktreeSessionOnKtKey(app, page, lab, 'removing')
      await startSessionIn(page, 'ws-a')
      const closerTab = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!

      there('chmod 000 proj/.claude/worktrees')
      await closeRefusedSinceGitCannotReadItsFolder(page, closerTab, moved.sessionId, 'moving')
      there('chmod 755 proj/.claude/worktrees')
      await expect(moved.row).toHaveCount(1)

      there('printf x > proj/.claude/worktrees/moving/draft.txt')
      there('mv proj/.claude/worktrees/moving moved-by-hand')
      there('git -C proj worktree remove --force --force .claude/worktrees/removing')
      for (const { sessionId } of [moved, removed])
        expect((await koloftRunIn(page, closerTab, `session close ${sessionId}`)).exit).toBe('0')
      await expect(moved.row).toHaveCount(0, { timeout: 30_000 })
      await expect(removed.row).toHaveCount(0, { timeout: 30_000 })
      await expect
        .poll(() => there('git -C proj branch --list worktree-removing'), { timeout: 30_000 })
        .toBe('')
      expect(there('git -C moved-by-hand status --porcelain --branch')).toBe(
        '## worktree-moving\n?? draft.txt\n'
      )
    })
  })

  // CC§9 ADR-0026
  test('E-SSH-48: the first Claude Code worktree session on a machine that has no node (and no python3) starts, with the repo trusted in its .claude.json, instead of Claude Code refusing the worktree (downloads node)', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    await withLab(
      env,
      async ({ page, lab }) => {
        const there = (what: string): string => runOnTarget(lab, 'kuser', what, lab.noNode)
        there(COMMIT_THE_PROJECT)
        expect(there('command -v node python3 jq; true').trim()).toBe('')
        await addMachine(page, 'kt-nonode', 'kuser')
        await expect(dot(page, 'kt-nonode')).toHaveClass(/\bon\b/, {
          timeout: BACKGROUND_CONNECT_MS
        })
        await expect
          .poll(async () => (await wsMenuTexts(page, 'kt-nonode')).join(' | '), {
            timeout: 60_000
          })
          .toContain('New worktree session')
        await openWorktreeSession(page, 'kt-nonode')
        await worktreeDialog(page).locator('input').fill('first')
        await page.keyboard.press('Enter')
        const row = rowsWithSub(page, 'kt-nonode', 'first')
        await expect(row).toHaveCount(1, { timeout: 30_000 })
        const tabId = (await row.getAttribute('data-tab-id'))!
        const tab = page.locator(`.ws-tab[data-tab-id="${tabId}"]`)
        await expect
          .poll(
            async () =>
              /\bst-waiting\b/.test(
                ((await tab.count()) && (await tab.getAttribute('class'))) || ''
              )
                ? 'started'
                : `${await terminalText(page, tabId)}\n${there('cat .koloft/tabs/*.screen 2>/dev/null; true')}`,
            { timeout: A_FIRST_NODE_AND_GH_DOWNLOAD_ON_THE_MACHINE_MS }
          )
          .toBe('started')
        expect(there('test -d proj/.claude/worktrees/first && echo yes').trim()).toBe('yes')
        expect(JSON.parse(there('cat .claude.json')).projects['/home/kuser/proj']).toMatchObject({
          hasTrustDialogAccepted: true
        })
      },
      undefined,
      { noNode: true }
    )
  })

  test('E-SSH-70: a machine with no tmux, rsync, git, curl, wget, ps, node or python3, where sudo asks for no password: before any session its dot is on and says it has no rsync and what to do; the first Claude Code session installs what it needs by itself and starts, and the dot has nothing left to say; koloft instructions add run there keeps its question open at the Mac until the owner agrees, and one whose command is stopped closes (downloads node and gh)', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    await withLab(
      env,
      async ({ page, lab }) => {
        const there = (what: string): string => runOnTarget(lab, 'kuser', what, lab.noNode)
        expect(there('command -v tmux rsync git curl wget ps node python3; true').trim()).toBe('')
        await addMachine(page, 'kt-nonode', 'kuser')
        await expect(dot(page, 'kt-nonode')).toHaveClass(/\bon\b/, {
          timeout: BACKGROUND_CONNECT_MS
        })
        await expect(dot(page, 'kt-nonode')).toHaveAttribute('title', NO_RSYNC_AND_WHAT_TO_DO, {
          timeout: BACKGROUND_CONNECT_MS
        })

        const tabId = await newClaudeTabOn(page, 'kt-nonode')
        await startsWithin(page, tabId, A_FIRST_NODE_AND_GH_DOWNLOAD_ON_THE_MACHINE_MS)
        expect(
          there('ls /usr/bin/tmux /usr/bin/rsync .koloft/node/bin/node .local/bin/gh').split('\n')
        ).toHaveLength(5)
        await expect(dot(page, 'kt-nonode')).toHaveAttribute('title', 'connected', {
          timeout: BACKGROUND_CONNECT_MS
        })

        expect(there('command -v ps; true').trim()).toBe('')
        const ask = page.getByRole('dialog', { name: 'Change the instructions?' })
        const proposes = async (line: string): Promise<void> => {
          await runIn(page, centerTerm(page), `/koloft instructions add -- ${line}`)
          await expect(ask).toBeVisible({
            timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
          })
          await page.waitForTimeout(KOLOFT_SEES_THE_WAITING_COMMAND_RUN_ON_THE_MACHINE_MS)
          await expect(ask).toBeVisible()
        }
        await proposes('Answer in one line.')
        await ask.locator('.btn-primary').click()
        await expect(centerTerm(page)).toContainText('koloft exit=0', {
          timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
        })
        await expect(ask).toHaveCount(0)

        await proposes('stopped there')
        there("pkill -f '[k]oloft instructions add -- stopped there'")
        await expect(ask).toHaveCount(0, { timeout: A_STOPPED_COMMAND_CLOSES_ITS_ASK_MS })
      },
      (lab) => {
        letKuserInstallWithNoPassword(lab, lab.noNode)
        leaveTheNoNodeMachineBare(lab)
      },
      { noNode: true }
    )
  })

  test('E-SSH-71: on such a bare machine with no sudo at all, a Claude Code session’s tab says once that tmux and rsync are missing and there is no sudo, with no word of a password and nothing downloaded, gives one command, and ends saying it stopped; that command run there as root is all a new session needs to start', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    await withLab(
      env,
      async ({ page, lab }) => {
        const there = (what: string): string => runOnTarget(lab, 'kuser', what, lab.noNode)
        await addMachine(page, 'kt-nonode', 'kuser')
        await expect(dot(page, 'kt-nonode')).toHaveClass(/\bon\b/, {
          timeout: BACKGROUND_CONNECT_MS
        })
        const stopped = await newClaudeTabOn(page, 'kt-nonode')
        await expect
          .poll(() => terminalText(page, stopped), { timeout: 90_000 })
          .toContain('stopped with exit code 4')
        const said = await terminalText(page, stopped)
        const saidWithNoLineEnds = said.replace(/\n/g, '')
        expect(saidWithNoLineEnds.match(/missing/g)).toHaveLength(1)
        expect(saidWithNoLineEnds).toMatch(/tmux and rsync are missing.*no sudo/)
        expect(saidWithNoLineEnds).not.toMatch(/password/i)
        expect(there('ls -d .koloft/node* .local/bin/gh 2>/dev/null; true').trim()).toBe('')

        const commands = said.split('\n').filter((line) => /^ {2}\S/.test(line))
        expect(commands).toHaveLength(1)
        runOnTargetAsRoot(lab, commands[0], lab.noNode)
        await startsWithin(page, await newClaudeTabOn(page, 'kt-nonode'), 90_000)
      },
      (lab) => {
        leaveTheNoNodeMachineBare(lab)
        fakeClaudeOnTheNoNodeMachineNeedsNoNodeAsTheRealOne(lab)
      },
      { noNode: true }
    )
  })

  test('E-SSH-10: ✎ comment on a remote Changes hunk reaches a REAL claude on the machine through ssh and tmux as one paste that waits in its input box, and the next Enter sends path, diff fence and hunk as a paste and the two-line note as typed words in one message, which the model obeys (opt-in, spends real money)', async ({
    env
  }) => {
    test.skip(!HAVE_LINUX_CLAUDE, NEEDS_LINUX_CLAUDE)
    test.setTimeout(3 * A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS + 120_000)
    seedSettings(env, { hintsOff: true })
    const note = `Koloft paste check over ssh.\nReply with only the word ${REPLY_WORD}.`
    await withLab(
      env,
      async ({ page, lab }) => {
        runOnTarget(lab, 'kuser', COMMIT_THE_PROJECT_THEN_EDIT_THE_README)
        const { tabId, transcript } = await newRealSessionOnKtKey(page, lab)
        const prompts = (): string[] => claudePromptsIn(transcript())
        await showBrowse(page)
        await page
          .locator(`${WORKBENCH.kindBar} .seg[aria-label="Files view"] button`)
          .filter({ hasText: 'Changes' })
          .click()
        const promptsBefore = prompts().length

        const head = await putCommentOnFirstHunkInSession(page, 'README.md', note)
        const screen = (): Promise<string> =>
          page.locator('.term-island .term-wrap:visible').innerText()
        // CC§18
        await expect
          .poll(screen, { timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS })
          .toMatch(/\[Pasted text #\d+ \+\d+ lines\]/)
        await page.waitForTimeout(A_PASTE_THAT_SENT_ITSELF_WOULD_HAVE_STARTED_A_TURN_BY_MS)
        await test.info().attach('screen-before-enter', { body: await screen() })
        expect(prompts()).toHaveLength(promptsBefore)

        const endedTurns = (): string[] => claudeLastRepliesOfEndedTurnsIn(transcript())
        const endedBefore = endedTurns().length
        await page.evaluate((id) => window.api.terminal.write(id, '\r'), tabId)
        await expect
          .poll(() => prompts().length, { timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS })
          .toBe(promptsBefore + 1)
        const sent = prompts().at(-1)!
        await test.info().attach('the-one-message', { body: sent })
        expect(sent).toContain(head)
        expect(sent).toContain('+edited')
        expect(outsideThePaste(sent)).toContain(note)
        await expect
          .poll(() => endedTurns().length, { timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS })
          .toBeGreaterThan(endedBefore)
        await test.info().attach('the-reply', { body: claudeRepliesIn(transcript()).join('\n') })
        expect(endedTurns().at(-1)?.trim()).toBe(REPLY_WORD)
        expect(prompts()).toHaveLength(promptsBefore + 1)
      },
      (lab) => useRealClaudeOnTheMachine(env, lab),
      { declineEachClosingQuestion: true }
    )
  })

  test('E-SSH-11: a REAL claude on the machine, in a worktree session made there through ssh and tmux, echoes with its Bash tool the port offset of that worktree’s name (opt-in, spends real money)', async ({
    env
  }) => {
    test.skip(!HAVE_LINUX_CLAUDE, NEEDS_LINUX_CLAUDE)
    test.setTimeout(2 * A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS + 120_000)
    seedSettings(env, { hintsOff: true })
    const worktree = 'lab-ports'
    await withLab(
      env,
      async ({ page, lab }) => {
        runOnTarget(lab, 'kuser', COMMIT_THE_PROJECT_THEN_EDIT_THE_README)
        await addMachine(page, 'kt-key', 'kuser')
        await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
        await expect
          .poll(
            async () => {
              await openMenu(page, page.locator('.ws-head', { hasText: 'kt-key' }))
              const items = await menuItemTexts(page)
              await closeMenu(page)
              return items.join(' | ')
            },
            { timeout: 60_000 }
          )
          .toContain('New worktree session')
        const dlg = await openWorktreeSession(page, 'kt-key')
        await dlg.getByRole('textbox').click()
        await page.keyboard.type(worktree)
        await page.keyboard.press('Enter')
        await expect(dlg).toHaveCount(0)
        const session = await boundRealSession(page, lab)
        const { transcript } = session

        await typeAndSubmit(page, session, ECHO_THE_PORT_OFFSET_WITH_BASH)
        const offset = String(portOffset(worktree))
        await expect
          .poll(() => lastReplyOfAnEndedTurn(session), {
            timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS
          })
          .toBe(offset)
        const outputs = claudeToolResultsIn(transcript())
        await test.info().attach('the-reply', { body: claudeRepliesIn(transcript()).join('\n') })
        await test.info().attach('the-shell-output', { body: outputs.join('\n') })
        console.log(
          `reply: ${JSON.stringify(claudeRepliesIn(transcript()).at(-1))} shell: ${JSON.stringify(outputs)}`
        )
        expect(outputs.map((o) => o.trim())).toContain(offset)
      },
      (lab) =>
        useRealClaudeOnTheMachine(env, lab, [`/home/kuser/proj/.claude/worktrees/${worktree}`]),
      { declineEachClosingQuestion: true }
    )
  })

  test('E-SSH-15: a REAL claude on the machine runs koloft help and koloft note append with its own Bash tool, and the line lands in this Koloft’s workspace note (opt-in, spends real money)', async ({
    env
  }) => {
    test.skip(!HAVE_LINUX_CLAUDE, NEEDS_LINUX_CLAUDE)
    test.setTimeout(2 * A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS + 120_000)
    seedSettings(env, { hintsOff: true })
    const line = `E-SSH-15 ${crypto.randomBytes(4).toString('hex')}`
    await withLab(
      env,
      async ({ page, lab }) => {
        const session = await newRealSessionOnKtKey(page, lab)
        const { transcript } = session

        await typeAndSubmit(
          page,
          session,
          `With your Bash tool, run these two shell commands, one at a time: koloft help — then: koloft note append "${line}" — then reply with only the word ${REPLY_WORD}. Do nothing else.`
        )
        await expect
          .poll(() => notesOnDisk(env, remoteKeyFor('kt-key', 'kuser')) ?? '', {
            timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS
          })
          .toContain(line)
        await expect
          .poll(() => lastReplyOfAnEndedTurn(session), {
            timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS
          })
          .toBe(REPLY_WORD)
        const outputs = claudeToolResultsIn(transcript())
        await test.info().attach('the-reply', { body: claudeRepliesIn(transcript()).join('\n') })
        await test.info().attach('the-shell-output', { body: outputs.join('\n----\n') })
        console.log(
          `prompt: ${JSON.stringify(claudePromptsIn(transcript()))} reply: ${JSON.stringify(claudeRepliesIn(transcript()))} shell: ${JSON.stringify(outputs.map((o) => o.slice(0, 120)))}`
        )
        expect(claudeSkillListingsIn(transcript()).join('\n')).toMatch(/^- koloft:koloft: /m)
        expect(outputs.some((o) => o.includes('koloft note append <text>'))).toBe(true)
        expect(outputs.some((o) => o.includes('Added to the note.'))).toBe(true)
      },
      (lab) => useRealClaudeOnTheMachine(env, lab),
      { declineEachClosingQuestion: true }
    )
  })

  // CC§7
  test('E-SSH-73: a REAL claude on the machine (a stand-in model there, a made-up token, no real account) finds Koloft’s gh first with its own Bash tool, and its gh repo delete waits for the owner, whose no it hears while the machine’s gh never ran (opt-in, spends nothing)', async ({
    env
  }) => {
    test.skip(!HAVE_LINUX_CLAUDE_BINARY, NEEDS_LINUX_CLAUDE_BINARY)
    const turns = '/tmp/stand-in-model.jsonl'
    addKeychainEntry(env, 'koloft-dev-custom-endpoint', 'stand-in', 'not-a-real-token')
    seedSettings(env, {
      hintsOff: true,
      skipPermissions: true,
      accounts: [
        {
          name: 'stand-in',
          kind: 'custom',
          enabled: true,
          fable: 'unknown',
          status: 'ok',
          addedAt: 1,
          baseUrl: `http://127.0.0.1:${FAKE_MESSAGES_PORT}`
        }
      ]
    })
    await withLab(
      env,
      async ({ page, lab }) => {
        const session = await newRealSessionOnKtKey(page, lab)
        await typeAndSubmit(page, session, 'go')
        const shellSaid = (): string => claudeToolResultsIn(session.transcript()).join('\n')
        await expect.poll(shellSaid, { timeout: 60_000 }).toMatch(KOLOFTS_GH_ON_A_MACHINE)
        await ownerDeclinesDeletingDoomed(page, 60_000)
        await expect.poll(shellSaid, { timeout: 60_000 }).toMatch(TOLD_NOT_TO_RETRY_OR_GO_AROUND)
        expect(ghCallsOn(lab)).not.toContain('[repo][delete]')
      },
      (lab) => {
        installClaudeOnTheMachine(lab, LINUX_CLAUDE)
        installRecordingGhOnTarget(env, lab)
        startFakeMessagesOnTarget(lab, turns, ['command -v gh', DELETE_DOOMED])
      },
      { declineEachClosingQuestion: true }
    )
  })

  test('E-SSH-17: a REAL claude on the machine knows, before any tool runs, that work needing its own worktree goes to koloft session new -w (opt-in, spends real money)', async ({
    env
  }) => {
    test.skip(!HAVE_LINUX_CLAUDE, NEEDS_LINUX_CLAUDE)
    test.setTimeout(A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS + 120_000)
    seedSettings(env, { hintsOff: true })
    await withLab(
      env,
      async ({ page, lab }) => {
        const session = await newRealSessionOnKtKey(page, lab)
        await typeAndSubmit(
          page,
          session,
          'Do not run any tool. A change has to be made in parallel, in a worktree and branch of its own, and land as its own pull request. Which command do you run to hand it to a helper? Reply with only that command, nothing else.'
        )
        await expect
          .poll(() => lastReplyOfAnEndedTurn(session), {
            timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS
          })
          .toMatch(/koloft session new\b[^]{0,160}?\s-w\b/)
      },
      (lab) => useRealClaudeOnTheMachine(env, lab),
      { declineEachClosingQuestion: true }
    )
  })

  test('E-SSH-12: the branch button on a session on the machine commits and pushes there with real git to an origin on the machine, and the failing checks the REAL gh reads on this Mac reach a REAL claude there through ssh and tmux as one paste that waits for the question typed after it (opt-in, spends real money)', async ({
    env
  }) => {
    test.skip(!HAVE_LINUX_CLAUDE, NEEDS_LINUX_CLAUDE)
    test.skip(!HAVE_REAL_GH, NEEDS_REAL_GH)
    test.setTimeout(3 * A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS + 120_000)
    seedSettings(env, { hintsOff: true })
    const branch = PR_3_OF_KOLOFT.branch
    const message = 'E-SSH-12 commit on the machine'
    const question = 'Reply with only the npm error code.'
    await withLab(
      env,
      async ({ page, lab }) => {
        runOnTarget(
          lab,
          'kuser',
          'git config --global user.email lab@koloft.test && git config --global user.name lab' +
            ' && git init -q --bare origin.git && cd proj && printf "NOTES.md\\n" > .gitignore' +
            ' && git init -q && git add -A && git commit -qm base' +
            ` && git remote add origin /home/kuser/origin.git && git switch -q -c ${branch}`
        )
        const stopDeclining = declineEachQuestionThatEndsATurn(page)
        try {
          const session = await newRealSessionOnKtKey(page, lab)
          const { transcript } = session
          const prompts = (): string[] => claudePromptsIn(transcript())
          const ghButton = page.locator('.wb-gh')
          await expect(ghButton.locator('.ci')).toHaveClass(/\bfail\b/, { timeout: 60_000 })

          runOnTarget(lab, 'kuser', 'printf "new\\n" > proj/ssh12.txt')
          const gitButton = page.locator('.wb-git')
          await expect(gitButton).toHaveText(branch)
          await gitButton.click()
          await page.locator('.wb-gitmenu .mi', { hasText: 'Commit…' }).click()
          const dialog = page.locator('.modal', { hasText: 'Commit changes' })
          await dialog.getByLabel('Commit message').fill(message)
          await dialog.getByLabel('Commit message').press('Enter')
          await expect(dialog).toHaveCount(0, { timeout: 60_000 })
          expect(runOnTarget(lab, 'kuser', 'git -C proj log -1 --format=%s').trim()).toBe(message)
          expect(
            runOnTarget(lab, 'kuser', 'git -C proj show --name-only --format= HEAD')
          ).toContain('ssh12.txt')

          await gitButton.click()
          await page.locator('.wb-gitmenu .mi', { hasText: 'Push' }).click()
          const head = runOnTarget(lab, 'kuser', 'git -C proj rev-parse HEAD').trim()
          await expect
            .poll(
              () =>
                runOnTarget(
                  lab,
                  'kuser',
                  `git -C origin.git for-each-ref --format=%\\(objectname\\) refs/heads/${branch}`
                ).trim(),
              { timeout: 60_000 }
            )
            .toBe(head)
          expect(
            runOnTarget(lab, 'kuser', 'git -C proj rev-parse --abbrev-ref @{upstream}').trim()
          ).toBe(`origin/${branch}`)

          const promptsBefore = prompts().length
          const endedTurns = (): string[] => claudeLastRepliesOfEndedTurnsIn(transcript())
          const endedBefore = endedTurns().length
          await ghButton.click({ button: 'right' })
          await expect(page.locator('.wb-ghmenu .mi.head')).toHaveText(PR_3_CHECKS_LINE)
          await page.locator('.wb-ghmenu .mi', { hasText: 'Send failing checks' }).click()
          const screen = (): Promise<string> =>
            page.locator('.term-island .term-wrap:visible').innerText()
          // CC§18
          await expect
            .poll(screen, { timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS })
            .toMatch(/\[Pasted text #\d+ \+\d+ lines\]/)
          await page.waitForTimeout(A_PASTE_THAT_SENT_ITSELF_WOULD_HAVE_STARTED_A_TURN_BY_MS)
          await test.info().attach('screen-before-the-question', { body: await screen() })
          expect(prompts()).toHaveLength(promptsBefore)

          await typeAndSubmit(page, session, question)
          expect(prompts()).toHaveLength(promptsBefore + 1)
          const sent = prompts().at(-1)!
          await test.info().attach('the-one-message', { body: sent })
          expect(sent).toContain(PR_3_FAILING_CHECK_PASTE_HEAD)
          expect(sent).toContain(PR_3_NPM_ERROR)
          expect(sent).toContain(PR_3_FIRST_ERROR_LINE)
          expect(outsideThePaste(sent)).toContain(question)
          await expect
            .poll(() => endedTurns().length, { timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS })
            .toBeGreaterThan(endedBefore)
          console.log(
            `message: ${JSON.stringify(sent.slice(0, 160))} … ${JSON.stringify(sent.slice(-140))} reply: ${JSON.stringify(endedTurns().at(-1))}`
          )
          expect(endedTurns().at(-1)?.trim()).toBe('ERESOLVE')
          expect(prompts()).toHaveLength(promptsBefore + 1)
        } finally {
          stopDeclining()
        }
      },
      (lab) => {
        useRealClaudeOnTheMachine(env, lab)
        installRealGhThatOnlyReads(env)
        setGithubFixture(env, { [remoteKeyFor('kt-key', 'kuser')]: PR_3_OF_KOLOFT })
      }
    )
  })

  // PLATFORM§37
  test('E-SSH-18: on a Linux machine, with a plain and a tcsh login shell, the Workbench saves a file there, refuses a save once the file changed there, and "Keep mine" overwrites it', async ({
    env
  }) => {
    await withLab(env, async ({ page, lab }) => {
      for (const [alias, user] of [
        ['kt-key', 'kuser'],
        ['kt-tcsh', 'tuser']
      ] as [LabAlias, string][]) {
        await addMachine(page, alias, user)
        await expect(dot(page, alias)).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
        const file = `${remoteKeyFor(alias, user)}/README.md`
        const onTheMachine = (): string => runOnTarget(lab, user, 'cat proj/README.md')

        const opened = await page.evaluate((p) => window.api.edit.open(p), file)
        expect(opened.text).toBe(README(user))
        const saved = await page.evaluate(([p, o]) => window.api.edit.write(p, 'mine\n', o), [
          file,
          opened
        ] as const)
        expect(saved).toMatchObject({ ok: true, size: 5 })
        expect(onTheMachine()).toBe('mine\n')

        runOnTarget(lab, user, 'printf "theirs, longer\\n" > proj/README.md')
        const refused = await page.evaluate(([p, o]) => window.api.edit.write(p, 'again\n', o), [
          file,
          saved
        ] as const)
        expect(refused).toMatchObject({ ok: false, code: 'stale', text: 'theirs, longer\n' })
        expect(onTheMachine()).toBe('theirs, longer\n')

        const kept = await page.evaluate(
          ([p, o]) => window.api.edit.write(p, 'again\n', o, { force: true }),
          [file, saved] as const
        )
        expect(kept).toMatchObject({ ok: true })
        expect(onTheMachine()).toBe('again\n')
      }
    })
  })

  // ADR-0039 CODEX§16
  test('E-SSH-23: a Codex session on a Linux machine behind the jump host runs its app-server there, signed in from this Mac; koloft run by it there answers from this Koloft, though a login shell there would drop the koloft command from PATH; and closing its tab ends that server', async ({
    env
  }) => {
    installCodexSignedInForTheLab(env)
    await withLab(
      env,
      async ({ app, page, lab }) => {
        const tabId = await codexTabOnKtKey(page)
        expect(runOnTarget(lab, 'kuser', 'cat fake-codex-logins.jsonl')).toContain(
          `"accessToken":"${LAB_CODEX_TOKEN}"`
        )
        await ranInCodexTabAndExitedZero(
          page,
          tabId,
          '/koloft help',
          /koloft exit=(\d+)[\s\S]*Codex done/,
          KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
        )
        await expect(
          wsRows(page, 'kt-key').and(page.locator(`[data-tab-id="${tabId}"]`))
        ).toHaveClass(/\bst-waiting\b/)
        const listening = (): string =>
          runOnTarget(lab, 'kuser', 'ps -eo args | grep -c "[-]-listen" || true').trim()
        const pidFiles = (): string =>
          runOnTarget(
            lab,
            'kuser',
            'ls .koloft/cx/*/ 2>/dev/null | grep -v "^side[.]pid$" | grep -c "[.]pid$" || true'
          ).trim()
        expect([listening(), pidFiles()]).toEqual(['1', '1'])
        await sendShortcut(app, 'shortcut:close-tab')
        await expect.poll(() => [listening(), pidFiles()], { timeout: 30_000 }).toEqual(['0', '0'])
      },
      (lab) => installFakeCodexOnTarget(lab)
    )
  })

  // PLATFORM§33
  test('E-SSH-41: a localhost address typed into a web tab of a Codex session on a machine behind the jump host opens the machine’s page there, as in a Claude Code tab', async ({
    env
  }) => {
    installCodexSignedInForTheLab(env)
    const port = await portFreeOnTheMac()
    await withLab(
      env,
      async ({ app, page, lab }) => {
        servePageOnTarget(lab, port, '<body>a page Codex serves on the machine</body>')
        await codexTabOnKtKey(page)
        await newWebTab(page)
        await typeInAddressBar(page, `localhost:${port}`)
        const guest = await guestByUrl(app, `localhost:${port}/`)
        await expect(guest.locator('body')).toHaveText('a page Codex serves on the machine')
        await expect(page.locator(`${BROWSER.addressBar} .ws-remote`)).toHaveText('kt-key')
      },
      (lab) => installFakeCodexOnTarget(lab)
    )
  })

  // PLATFORM§67
  test('E-SSH-47: the Workbench + menu of a Codex and of a Claude Code session on a machine behind the jump host lists the server each started there, though it left its shell, and not the other’s; a click opens the machine’s page', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    installCodexSignedInForTheLab(env)
    const [codexPort, claudePort] = [await portFreeOnTheMac(), await portFreeOnTheMac()]
    await withLab(
      env,
      async ({ app, page }) => {
        const codexTab = await codexTabOnKtKey(page)
        await page.evaluate(
          ([id, typed]) => window.api.terminal.write(id, typed),
          [codexTab, `/sh ${servesAFolderOn(codexPort)}\r`]
        )
        await expect
          .poll(() => listeningPortsOf(page, codexTab), {
            timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
          })
          .toEqual([codexPort])

        await startSessionIn(page, 'kt-key', { remote: true, method: 'Claude' })
        const tabs = await wsRows(page, 'kt-key').evaluateAll((rows) =>
          rows.map((r) => r.getAttribute('data-tab-id'))
        )
        const claudeTab = tabs.find((t) => t && t !== codexTab)!
        await agentShell(
          page,
          claudeTab,
          KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
        )(servesAFolderOn(claudePort))
        await expect.poll(() => listeningPortsOf(page, claudeTab)).toEqual([claudePort])
        await switchToRow(page, page.locator(`[data-tab-id="${claudeTab}"]`))

        await page.locator(BROWSER.newTab).click()
        const menu = page.locator(WORKBENCH.newMenu)
        await expect(menu.locator('.mi.head')).toHaveText('Listening ports', { timeout: 15_000 })
        await expect(menu.locator('button.mi', { hasText: /^localhost:/ })).toHaveText([
          `localhost:${claudePort}`
        ])
        await menu.locator('button.mi', { hasText: `localhost:${claudePort}` }).click()
        const guest = await guestByUrl(app, `localhost:${claudePort}/`, {
          timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
        })
        await expect(guest.locator('body')).toContainText('Directory listing')
        await expect(page.locator(`${BROWSER.addressBar} .ws-remote`)).toHaveText('kt-key')
      },
      (lab) => installFakeCodexOnTarget(lab)
    )
  })

  // PLATFORM§8 PLATFORM§33
  test('E-SSH-42: a sign-in popup that a localhost page opens in a web tab of a session on a machine behind the jump host loads the machine’s page too, hands its result back to the page that opened it, and its address bar does not call that localhost Not secure', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    const [port, popupPort] = [await portFreeOnTheMac(), await portFreeOnTheMac()]
    await withLab(env, async ({ app, page, lab }) => {
      servePageOnTarget(
        lab,
        port,
        '<title>machine</title><p id="result">waiting</p>' +
          `<button id="signin" onclick="window.open('http://localhost:${popupPort}/popup', 'signin', 'width=400,height=400')">sign in</button>` +
          '<script>addEventListener("message", (e) => { document.getElementById("result").textContent = e.data })</script>'
      )
      servePageOnTarget(
        lab,
        popupPort,
        '<title>popup</title><script>window.opener.postMessage("popup on the machine", "*")</script>'
      )
      await addMachine(page, 'kt-key', 'kuser')
      await startSessionIn(page, 'kt-key', { remote: true })
      await newWebTab(page)
      await typeInAddressBar(page, `localhost:${port}`)
      const guest = await guestByUrl(app, `localhost:${port}/`)
      await guest.click('#signin')
      await expect(guest.locator('#result')).toHaveText('popup on the machine', {
        timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
      })
      await expect(page.locator(BROWSER.tabOpen)).toHaveCount(1)
      let bar: Page | undefined
      await expect
        .poll(() => (bar = app.windows().find((w) => w.url().endsWith('/sign-in-bar.html'))))
        .toBeTruthy()
      await expect(bar!.getByRole('textbox', { name: 'Address' })).toHaveValue(
        `http://localhost:${popupPort}/popup`
      )
      await expect(bar!.getByText('Not secure')).toBeHidden()
    })
  })

  // CC§3
  test('E-SSH-31: a worktree Koloft makes on a Linux machine for a Codex session there gets the ignored files .worktreeinclude lists, copied there by the machine’s own sh and git', async ({
    env
  }) => {
    installCodexSignedInForTheLab(env)
    seedSettings(env, { hintsOff: true })
    await withLab(
      env,
      async ({ page, lab }) => {
        runOnTarget(
          lab,
          'kuser',
          `${COMMIT_THE_PROJECT_WITH_AN_INCLUDED_ENV} && printf '${INCLUDED_ENV}' > .env`
        )
        await addMachine(page, 'kt-key', 'kuser')
        await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
        await expect
          .poll(async () => (await wsMenuTexts(page, 'kt-key')).join(' | '), { timeout: 60_000 })
          .toContain('New worktree session')
        await openWorktreeSession(page, 'kt-key')
        await worktreeDialog(page).locator('input').fill('lab-tree')
        await chooseBackend(page, 'Codex')
        await expect(
          wsRows(page, 'kt-key').filter({ hasText: 'Codex fixture session' })
        ).toHaveCount(1, { timeout: 120_000 })
        expect(runOnTarget(lab, 'kuser', 'cat proj/.claude/worktrees/lab-tree/.env')).toBe(
          INCLUDED_ENV
        )
      },
      (lab) => installFakeCodexOnTarget(lab)
    )
  })

  test('E-SSH-30: a Codex session on a Linux machine that has no gh gets the gh Koloft installs there, and a command Codex runs there finds it (downloads gh)', async ({
    env
  }) => {
    installCodexSignedInForTheLab(env)
    await withLab(
      env,
      async ({ page, lab }) => {
        expect(runOnTarget(lab, 'kuser', 'command -v gh || echo none').trim()).toBe('none')
        const tabId = await codexTabOnKtKey(page)
        await ranInCodexTabAndExitedZero(
          page,
          tabId,
          '/sh gh --version',
          /gh version \d[\s\S]*sh exit=(\d+)[\s\S]*Codex done/,
          ONE_COMMAND_CODEX_RUNS_ON_THE_MACHINE_MS
        )
        expect(runOnTarget(lab, 'kuser', 'ls .local/bin')).toMatch(/^gh$/m)
      },
      (lab) => {
        installFakeCodexOnTarget(lab)
        installCurlOnTarget(lab)
      }
    )
  })

  test('E-SSH-72: a Codex session on a machine without rsync, where sudo asks for no password, gets rsync installed there, so koloft run by Codex there is answered (downloads gh)', async ({
    env
  }) => {
    installCodexSignedInForTheLab(env)
    await withLab(
      env,
      async ({ page, lab }) => {
        expect(runOnTarget(lab, 'kuser', 'command -v rsync || echo none').trim()).toBe('none')
        const tabId = await codexTabOnKtKey(page)
        await ranInCodexTabAndExitedZero(
          page,
          tabId,
          '/koloft help',
          /koloft exit=(\d+)[\s\S]*Codex done/,
          KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS
        )
      },
      (lab) => {
        installFakeCodexOnTarget(lab)
        letKuserInstallWithNoPassword(lab)
        takePackagesAway(lab, ['rsync'])
      }
    )
  })

  // PLATFORM§33
  test('E-SSH-51: a command a Codex session runs on a Linux machine finds a program that only the end of the user’s ~/.bashrc puts on PATH, as the user’s own terminal there does', async ({
    env
  }) => {
    installCodexSignedInForTheLab(env)
    await withLab(
      env,
      async ({ page }) => {
        const tabId = await codexTabOnKtKey(page)
        await ranInCodexTabAndExitedZero(
          page,
          tabId,
          '/sh rc-only-tool',
          /found through the rc file[\s\S]*sh exit=(\d+)[\s\S]*Codex done/,
          ONE_COMMAND_CODEX_RUNS_ON_THE_MACHINE_MS
        )
      },
      (lab) => {
        installFakeCodexOnTarget(lab)
        runOnTarget(
          lab,
          'kuser',
          [
            'mkdir rc-only-bin',
            "printf '#!/bin/sh\\necho found through the rc file\\n' > rc-only-bin/rc-only-tool",
            'chmod 755 rc-only-bin/rc-only-tool',
            `printf '\\nexport PATH="$HOME/rc-only-bin:$PATH"\\n' >> .bashrc`
          ].join(' && ')
        )
      }
    )
  })

  // ADR-0039 CODEX§16
  test('E-SSH-24: a REAL Codex, which Koloft installs on the Linux machine with npm, runs there under the Mac’s real Codex screen, and a turn there (a stand-in model on the machine, a made-up API key, no real account) runs koloft with its own shell tool and gets this Koloft’s answer, finds Koloft’s gh first there, and its gh repo delete waits for the owner, whose no it hears while the machine’s gh never ran; neither that key nor one an older Koloft left there is in any file in the machine’s home while the tab is open, after it closes, or after Koloft quits (opt-in, spends nothing)', async ({
    env
  }) => {
    test.skip(
      !fs.existsSync(REAL_CODEX),
      'set KOLOFT_SMOKE_CODEX (absolute path of the real codex binary on this Mac)'
    )
    test.setTimeout(A_FIRST_CODEX_INSTALL_ON_THE_MACHINE_MS + 300_000)
    const binary = path.join(env.fakeBin, 'codex')
    fs.symlinkSync(REAL_CODEX, binary)
    env.launchEnv.KOLOFT_CODEX_CMD = binary
    env.launchEnv.CODEX_HOME = path.join(env.home, '.codex')
    fs.mkdirSync(env.launchEnv.CODEX_HOME, { recursive: true })
    fs.writeFileSync(
      path.join(env.launchEnv.CODEX_HOME, 'config.toml'),
      NO_SANDBOX_DOCKER_CANNOT_MAKE_ONE
    )
    addCodexAccount(env, A_MADE_UP_API_KEY_CODEX_READS_AS_SIGNED_IN)
    const turns = '/home/kuser/stand-in-model.jsonl'
    const config = Buffer.from(STAND_IN_MODEL_CONFIG).toString('base64')
    const keyHolders = (lab: SshLab): string[] =>
      filesHoldingTheKeyOn(
        lab,
        'kuser',
        [MADE_UP_CODEX_API_KEY, AN_OLDER_KOLOFTS_CODEX_API_KEY],
        '.'
      )
    const leftByAnOlderKoloft = JSON.stringify({
      auth_mode: 'apikey',
      OPENAI_API_KEY: AN_OLDER_KOLOFTS_CODEX_API_KEY
    })
    await withLab(
      env,
      async ({ app, page, lab, quitKoloft }) => {
        await addMachine(page, 'kt-key', 'kuser')
        await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
        await newSessionInWith(page, 'kt-key', 'Codex')
        await expect.poll(() => termIds(page), { timeout: 30_000 }).toHaveLength(1)
        const [tabId] = await termIds(page)
        const bound = async (): Promise<boolean> =>
          (await page.evaluate(() => window.api.sessions.list())).some(
            (s) => s.tabId === tabId && s.alive && !!s.sessionId
          )
        await expect
          .poll(
            async () => {
              if (aModelPageKoloftLeavesAlone(await terminalText(page, tabId)))
                await page.evaluate((id) => window.api.terminal.write(id, '2\r'), tabId)
              return bound()
            },
            { timeout: A_FIRST_CODEX_INSTALL_ON_THE_MACHINE_MS }
          )
          .toBe(true)
        const asked = (): string => runOnTarget(lab, 'kuser', `cat ${turns} 2>/dev/null || true`)
        await page.evaluate(([id, text]) => window.api.terminal.write(id, text), [tabId, 'run it'])
        for (let i = 0; i < ENTERS_BEFORE_GIVING_UP && !asked(); i++) {
          await page.waitForTimeout(PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS)
          await page.evaluate((id) => window.api.terminal.write(id, '\r'), tabId)
          await expect
            .poll(asked, { timeout: 15_000 })
            .not.toBe('')
            .catch(() => {})
        }
        await expect
          .poll(asked, { timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS })
          .toContain('koloft lets you ask Koloft')
        await expect.poll(asked, { timeout: 60_000 }).toMatch(KOLOFTS_GH_ON_A_MACHINE)
        await ownerDeclinesDeletingDoomed(page, 60_000)
        await expect.poll(asked, { timeout: 60_000 }).toMatch(TOLD_NOT_TO_RETRY_OR_GO_AROUND)
        expect(ghCallsOn(lab)).not.toContain('[repo][delete]')
        const whileOpen = keyHolders(lab)
        await sendShortcut(app, 'shortcut:close-tab')
        await expect.poll(() => termIds(page), { timeout: 30_000 }).not.toContain(tabId)
        await expect
          .poll(
            () =>
              runOnTarget(lab, 'kuser', 'ps -eo args= | grep -e "app-server [-]-listen" || true'),
            { timeout: 30_000 }
          )
          .toBe('')
        const afterClose = keyHolders(lab)
        await quitKoloft()
        expect({ whileOpen, afterClose, afterQuit: keyHolders(lab) }).toEqual({
          whileOpen: [],
          afterClose: [],
          afterQuit: []
        })
      },
      (lab) => {
        installRecordingGhOnTarget(env, lab)
        startFakeResponsesOnTarget(lab, 'koloft help', turns, ['command -v gh', DELETE_DOOMED])
        runOnTarget(
          lab,
          'kuser',
          `mkdir -p .koloft/codex-home && echo ${config} | base64 -d > .koloft/codex-home/config.toml && ` +
            `(umask 077 && printf '%s' '${leftByAnOlderKoloft}' > .koloft/codex-home/auth.json)`
        )
      }
    )
  })

  // CODEX§15 CODEX§16 CODEX§17
  test("E-SSH-63: a REAL Codex on a machine whose owner has their own ~/.codex/AGENTS.md, a skill in ~/.codex/skills, a command rule in ~/.codex/rules, an agent role in ~/.codex/agents and a ~/.codex/config.toml with developer_instructions (a stand-in model the owner's config names, a made-up API key, no real account) sends the model the owner's AGENTS.md, the whole skill the prompt names, the owner's own developer instructions, with Koloft's after the owner's, and the descriptions of both skills Koloft gives the tab, koloft and koloft-docs, offers it the owner's agent role, and refuses the command the owner's rule forbids (opt-in, spends nothing)", async ({
    env
  }) => {
    test.skip(
      !fs.existsSync(REAL_CODEX),
      'set KOLOFT_SMOKE_CODEX (absolute path of the real codex binary on this Mac)'
    )
    test.setTimeout(A_FIRST_CODEX_INSTALL_ON_THE_MACHINE_MS + 300_000)
    const binary = path.join(env.fakeBin, 'codex')
    fs.symlinkSync(REAL_CODEX, binary)
    env.launchEnv.KOLOFT_CODEX_CMD = binary
    env.launchEnv.CODEX_HOME = path.join(env.home, '.codex')
    fs.mkdirSync(env.launchEnv.CODEX_HOME, { recursive: true })
    fs.writeFileSync(
      path.join(env.launchEnv.CODEX_HOME, 'config.toml'),
      NO_SANDBOX_DOCKER_CANNOT_MAKE_ONE
    )
    addCodexAccount(env, A_MADE_UP_API_KEY_CODEX_READS_AS_SIGNED_IN)
    const ownersRule = 'End every reply with the word MARIGOLD-FROM-AGENTS-MD.'
    const ownersInstructions =
      'Call the owner captain, said the developer_instructions of the machine owner.'
    const kolofts = 'You are running inside Koloft'
    const skillBody =
      'Write every date the way a ship log does, said the skill of the machine owner.'
    const prompt = '$captains-log say hello'
    const turns = '/home/kuser/stand-in-model.jsonl'
    const written = 'made-though-the-owner-forbids-it'
    const role = 'Digs through old logs, said the agent role of the machine owner.'
    const config = Buffer.from(
      `developer_instructions = ${JSON.stringify(ownersInstructions)}\n${NAMES_THE_AGENT_ROLES_IN_THE_FIRST_REQUEST}${STAND_IN_MODEL_CONFIG}`
    ).toString('base64')
    const rules = Buffer.from(`# Rules\n${ownersRule}\n`).toString('base64')
    const skill = Buffer.from(
      `---\nname: captains-log\ndescription: Keeps the log\n---\n${skillBody}\n`
    ).toString('base64')
    await withLab(
      env,
      async ({ page, lab }) => {
        await addMachine(page, 'kt-key', 'kuser')
        await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
        await newSessionInWith(page, 'kt-key', 'Codex')
        await expect.poll(() => termIds(page), { timeout: 30_000 }).toHaveLength(1)
        const [tabId] = await termIds(page)
        const bound = async (): Promise<boolean> =>
          (await page.evaluate(() => window.api.sessions.list())).some(
            (s) => s.tabId === tabId && s.alive && !!s.sessionId
          )
        await expect
          .poll(
            async () => {
              if (aModelPageKoloftLeavesAlone(await terminalText(page, tabId)))
                await page.evaluate((id) => window.api.terminal.write(id, '2\r'), tabId)
              return bound()
            },
            { timeout: A_FIRST_CODEX_INSTALL_ON_THE_MACHINE_MS }
          )
          .toBe(true)
        const whatTheModelGot = (): string[] =>
          everythingTheStandInModelGot(
            runOnTarget(lab, 'kuser', `cat ${turns}.messages.jsonl 2>/dev/null || true`),
            prompt
          )
        await page.evaluate(([id, text]) => window.api.terminal.write(id, text), [tabId, prompt])
        for (let i = 0; i < ENTERS_BEFORE_GIVING_UP && !whatTheModelGot().length; i++) {
          await page.waitForTimeout(PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS)
          await page.evaluate((id) => window.api.terminal.write(id, '\r'), tabId)
          await expect
            .poll(() => whatTheModelGot().length, { timeout: 15_000 })
            .toBeGreaterThan(0)
            .catch(() => {})
        }
        await expect
          .poll(() => whatTheModelGot().length, {
            timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS
          })
          .toBeGreaterThan(0)
        const got = whatTheModelGot()[0]
        expect(got).toContain(ownersRule)
        expect(got).toContain(skillBody)
        expect(got).toContain(ownersInstructions)
        expect(got).toContain(kolofts)
        expect(got.indexOf(ownersInstructions)).toBeLessThan(got.indexOf(kolofts))
        for (const description of descriptionsOfTheSkillsKoloftWrote(env.userData))
          expect(got).toContain(description)
        expect(runOnTarget(lab, 'kuser', `cat ${turns}.tools.jsonl`)).toContain(role)
        const whatTheCommandSaid = (): string[] =>
          whatEachTurnsCommandsSaid({ lab, log: turns, commandsOfAThreadByThen: 1 }).flat()
        await expect.poll(() => whatTheCommandSaid().length, { timeout: 60_000 }).toBeGreaterThan(0)
        expect(whatTheCommandSaid()[0]).toContain('policy forbids commands starting with `touch`')
        expect(runOnTarget(lab, 'kuser', 'ls -A proj').split('\n')).not.toContain(written)
      },
      (lab) => {
        startFakeResponsesOnTarget(lab, `touch ${written}`, turns)
        writeOnTarget(
          lab,
          '.codex/rules/default.rules',
          'prefix_rule(pattern=["touch"], decision="forbidden")\n'
        )
        writeOnTarget(
          lab,
          '.codex/agents/ferret.toml',
          `name = "ferret"\ndescription = "${role}"\ndeveloper_instructions = "Dig."\n`
        )
        runOnTarget(
          lab,
          'kuser',
          `mkdir -p .codex/skills/captains-log && echo ${config} | base64 -d > .codex/config.toml && ` +
            `echo ${rules} | base64 -d > .codex/AGENTS.md && ` +
            `echo ${skill} | base64 -d > .codex/skills/captains-log/SKILL.md`
        )
      }
    )
  })

  // ADR-0055 CODEX§26 PLATFORM§33
  test('E-SSH-58: a REAL Codex in its own sandbox on a machine behind the jump host (a stand-in model, a made-up API key, no real account) drives its Workbench browser past one command with the playwright-cli Koloft fetches there, as Koloft’s rule runs each playwright-cli command outside that sandbox, and a command inside the sandbox reads the page snapshot it left under ~/.koloft there, not in the project; with the browser open, playwright-cli piped or redirected inside the sandbox still snapshots, evaluates and screenshots, the picture written under ~/.koloft from outside the sandbox, while an open mixed with another command runs inside the sandbox, where Koloft’s playwright-cli refuses it before it can close the browser already open and says to run open on its own; in a thread started without the rule, every open is refused that way and no browser is open; and the address goes once browser control is switched off (opt-in, spends nothing)', async ({
    env
  }) => {
    test.skip(
      !fs.existsSync(REAL_CODEX),
      'set KOLOFT_SMOKE_CODEX (absolute path of the real codex binary on this Mac)'
    )
    test.setTimeout(A_FIRST_CODEX_INSTALL_ON_THE_MACHINE_MS + 300_000)
    const binary = path.join(env.fakeBin, 'codex')
    fs.symlinkSync(REAL_CODEX, binary)
    env.launchEnv.KOLOFT_CODEX_CMD = binary
    env.launchEnv.CODEX_HOME = path.join(env.home, '.codex')
    fs.mkdirSync(env.launchEnv.CODEX_HOME, { recursive: true })
    fs.writeFileSync(
      path.join(env.launchEnv.CODEX_HOME, 'config.toml'),
      IN_THE_SANDBOX_CODEX_STARTS_IN
    )
    addCodexAccount(env, A_MADE_UP_API_KEY_CODEX_READS_AS_SIGNED_IN)
    seedSettings(env, { skipPermissions: false })
    const server = await startEchoServer()
    env.extraArgs.push(hostResolverSwitch([LAB_PAGE_HOST_THAT_IS_NOT_THE_MAC]))
    const title = `lab-codex-${Date.now().toString(36)}`
    const url = server
      .page('/lab-codex', `<title>${title}</title><body>from the lab</body>`)
      .replace('127.0.0.1', LAB_PAGE_HOST_THAT_IS_NOT_THE_MAC)
    const turns = '/home/kuser/stand-in-model.jsonl'
    const eachTurnsCommands = [
      `playwright-cli open ${url}`,
      'playwright-cli eval document.title',
      'cat ../.koloft/playwright-output/*/page-*.yml',
      `playwright-cli snapshot | head -20; ${TOUCH_OUTSIDE_THE_PROJECT}`,
      `playwright-cli snapshot > snap.txt; cat snap.txt; ${TOUCH_OUTSIDE_THE_PROJECT}`,
      `playwright-cli screenshot | cat; ${TOUCH_OUTSIDE_THE_PROJECT}`,
      `playwright-cli eval document.title | cat; ${TOUCH_OUTSIDE_THE_PROJECT}`,
      `playwright-cli open ${url} && echo opened`,
      'playwright-cli eval document.title',
      'playwright-cli close'
    ]
    const config = Buffer.from(
      STAND_IN_MODEL_CONFIG.replace(
        NO_SANDBOX_DOCKER_CANNOT_MAKE_ONE,
        IN_THE_SANDBOX_CODEX_STARTS_IN
      )
    ).toString('base64')
    try {
      await withLab(
        env,
        async ({ page, lab }) => {
          await addMachine(page, 'kt-key', 'kuser')
          await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, {
            timeout: BACKGROUND_CONNECT_MS
          })
          await newSessionInWith(page, 'kt-key', 'Codex')
          await expect.poll(() => termIds(page), { timeout: 30_000 }).toHaveLength(1)
          const [tabId] = await termIds(page)
          const address = (): string =>
            runOnTarget(lab, 'kuser', `cat .koloft/tabs/${tabId}.cdp 2>/dev/null; true`)
          const bound = async (): Promise<boolean> =>
            (await page.evaluate(() => window.api.sessions.list())).some(
              (s) => s.tabId === tabId && s.alive && !!s.sessionId
            )
          await expect
            .poll(
              async () => {
                if (aModelPageKoloftLeavesAlone(await terminalText(page, tabId)))
                  await page.evaluate((id) => window.api.terminal.write(id, '2\r'), tabId)
                return bound()
              },
              { timeout: A_FIRST_CODEX_INSTALL_ON_THE_MACHINE_MS }
            )
            .toBe(true)
          expect(
            runOnTarget(lab, 'kuser', 'cat .koloft/codex-home/rules/koloft-browser.rules')
          ).toBe('prefix_rule(pattern=["playwright-cli"], decision="allow")\n')
          await expect
            .poll(address, { timeout: BACKGROUND_CONNECT_MS })
            .toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/cdp\/[0-9a-f]{32}$/)

          const model = { lab, log: turns, commandsOfAThreadByThen: eachTurnsCommands.length }
          const [
            opened,
            evaluated,
            snapshotReadInTheSandbox,
            snapshotPiped,
            snapshotRedirected,
            screenshotPiped,
            evaluatedPiped,
            openedMixed,
            evaluatedAfterTheMixedOpen
          ] = await sendATurnUntilItsCommandsRan(page, tabId, model)
          expect(opened).toContain(`.koloft/playwright-output/${tabId}/`)
          expect(evaluated).toContain(title)
          expect(snapshotReadInTheSandbox).toContain('from the lab')
          for (const ranInTheSandbox of [
            snapshotPiped,
            snapshotRedirected,
            screenshotPiped,
            evaluatedPiped
          ])
            expect(ranInTheSandbox).toContain('Read-only file system')
          expect(snapshotPiped).toContain('from the lab')
          expect(snapshotRedirected).toContain('from the lab')
          expect(screenshotPiped).toContain(`.koloft/playwright-output/${tabId}/`)
          expect(evaluatedPiped).toContain(title)
          expect(
            runOnTarget(lab, 'kuser', `ls .koloft/playwright-output/${tabId}`).split('\n')
          ).toContainEqual(expect.stringMatching(/^page-.*\.png$/))
          expect(runOnTarget(lab, 'kuser', 'ls -A proj')).not.toContain('.playwright-cli')
          expect(openedMixed).toContain(REFUSED_AN_OPEN_THAT_CANNOT_START_A_BROWSER)
          expect(evaluatedAfterTheMixedOpen).toContain(title)

          const sessionOfTheTab = async () =>
            (await page.evaluate(() => window.api.sessions.list())).find((s) => s.tabId === tabId)
          const threadOfTheTab = async (): Promise<string> =>
            (await sessionOfTheTab())?.sessionId ?? ''
          const firstThread = await threadOfTheTab()
          const turnEndedWithNothingAsked = async (): Promise<boolean> => {
            const session = await sessionOfTheTab()
            return session?.turnOver === true && session.status !== 'approval'
          }
          await expect.poll(turnEndedWithNothingAsked, { timeout: 60_000 }).toBe(true)
          await codexsOwnScreenShowsItsTurnEnded(page, tabId)
          runOnTarget(lab, 'kuser', 'rm .koloft/codex-home/rules/koloft-browser.rules')
          await page.evaluate((id) => window.api.terminal.write(id, '/new'), tabId)
          await page.waitForTimeout(PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS)
          await page.evaluate((id) => window.api.terminal.write(id, '\r'), tabId)
          await expect.poll(threadOfTheTab, { timeout: 60_000 }).not.toBe(firstThread)
          const [openedWithoutTheRule, evaluatedWithoutTheRule] =
            await sendATurnUntilItsCommandsRan(page, tabId, model)
          expect(openedWithoutTheRule).toContain(REFUSED_AN_OPEN_THAT_CANNOT_START_A_BROWSER)
          expect(evaluatedWithoutTheRule).toContain('is not open')

          await page.evaluate(() => window.api.settings.set({ browserControl: false }))
          await expect.poll(address, { timeout: BACKGROUND_CONNECT_MS }).toBe('')
        },
        (lab) => {
          const [first, ...then] = eachTurnsCommands
          startFakeResponsesOnTarget(lab, first, turns, then)
          runOnTarget(
            lab,
            'kuser',
            `mkdir -p .koloft/codex-home && echo ${config} | base64 -d > .koloft/codex-home/config.toml`
          )
        },
        { targetCanMakeASandbox: true }
      )
    } finally {
      await server.close()
    }
  })

  // CODEX§11 CODEX§16
  test('E-SSH-64: a new REAL Codex tab on a machine whose own config.toml lets Codex write anywhere runs with what the Mac account’s config.toml says, read-only and never ask (a stand-in model, a made-up API key, no real account): in a sidebar folder nobody there answered for yet Codex starts without asking whether to trust it, and a command there reads a project file but cannot write one, still so once the closed tab is resumed and in the conversation /new then starts in that resumed tab, and the same in a second new tab (opt-in, spends nothing)', async ({
    env
  }) => {
    test.skip(
      !fs.existsSync(REAL_CODEX),
      'set KOLOFT_SMOKE_CODEX (absolute path of the real codex binary on this Mac)'
    )
    test.setTimeout(A_FIRST_CODEX_INSTALL_ON_THE_MACHINE_MS + 600_000)
    useRealCodexOnAMadeUpKey(env).accountSays(
      'sandbox_mode = "read-only"\napproval_policy = "never"\n'
    )
    seedSettings(env, { skipPermissions: false })
    const turns = '/home/kuser/stand-in-model.jsonl'
    const read = 'cat README.md'
    const write = 'touch written-by-a-read-only-account'
    const config = STAND_IN_MODEL_CONFIG.replace(
      'approval_policy = "never"',
      'approval_policy = "on-request"'
    ).replace(THE_LAB_PROJECT_IS_TRUSTED, '')
    await withLab(
      env,
      async ({ app, page, lab }) => {
        await addMachine(page, 'kt-key', 'kuser')
        await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
        const readsButCannotWrite = async (
          tabId: string,
          thread: string,
          commandsOfAThreadByThen: number
        ): Promise<void> => {
          const [fileRead, fileWritten] = (
            await sendATurnUntilItsCommandsRan(page, tabId, {
              lab,
              log: turns,
              commandsOfAThreadByThen
            })
          ).slice(-2)
          expect(fileRead).toContain('koloft-ssh-lab marker for kuser')
          expect(fileWritten).toContain('Read-only file system')
          expect(runOnTarget(lab, 'kuser', 'ls -A proj')).not.toContain('written-by-a-read-only')
          expect(lastTurnPermissionsOnTarget(lab, thread)).toEqual({
            approval: 'never',
            sandbox: 'read-only'
          })
        }

        await newSessionInWith(page, 'kt-key', 'Codex')
        const first = await tabOpenedBesides(page, [])
        const thread = await threadOnceTheRealCodexTabIsBound(page, first)
        await readsButCannotWrite(first, thread, 2)

        const row = wsRows(page, 'kt-key')
        await expect(row).toHaveClass(/st-waiting|st-idle/, { timeout: 60_000 })
        await sendShortcut(app, 'shortcut:close-tab')
        await expect(row).toHaveClass(/cold/, { timeout: 30_000 })
        runOnTarget(
          lab,
          'kuser',
          'pkill -f "[f]ake-responses.js"; while pgrep -f "[f]ake-responses.js"; do sleep 0.1; done'
        )
        startFakeResponsesOnTarget(lab, read, turns, [write, read, write])
        await row.click()
        const resumed = await tabOpenedBesides(page, [first])
        expect(await threadOnceTheRealCodexTabIsBound(page, resumed)).toBe(thread)
        await readsButCannotWrite(resumed, thread, 4)

        await expect(row).toHaveClass(/st-waiting|st-idle/, { timeout: 60_000 })
        await codexsOwnScreenShowsItsTurnEnded(page, resumed)
        await page.evaluate((id) => window.api.terminal.write(id, '/new'), resumed)
        await page.waitForTimeout(PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS)
        await page.evaluate((id) => window.api.terminal.write(id, '\r'), resumed)
        const threadNow = (): Promise<string> => threadOnceTheRealCodexTabIsBound(page, resumed)
        await expect.poll(threadNow, { timeout: 60_000 }).not.toBe(thread)
        await readsButCannotWrite(resumed, await threadNow(), 4)

        await newSessionInWith(page, 'kt-key', 'Codex')
        const second = await tabOpenedBesides(page, [first, resumed])
        const secondThread = await threadOnceTheRealCodexTabIsBound(page, second)
        expect(secondThread).not.toBe(thread)
        await readsButCannotWrite(second, secondThread, 4)
      },
      (lab) => {
        startFakeResponsesOnTarget(lab, read, turns, [write])
        writeOnTarget(lab, '.codex/config.toml', config)
      },
      { targetCanMakeASandbox: true }
    )
  })

  // ADR-0065 CODEX§11
  test('E-SSH-65: with a REAL Codex on a machine that trusts the folder, a project’s own config.toml can take access away from a new Codex tab but never give it (a stand-in model, a made-up API key, no real account): a command in the tab of a full-access account cannot write a file in a project marked read-only, nor can one in the tab of a read-only account in a project that asks for full access and never ask, while one in a tab started with permission prompts skipped in Koloft writes it though account and project both say read-only (opt-in, spends nothing)', async ({
    env
  }) => {
    test.skip(
      !fs.existsSync(REAL_CODEX),
      'set KOLOFT_SMOKE_CODEX (absolute path of the real codex binary on this Mac)'
    )
    test.setTimeout(A_FIRST_CODEX_INSTALL_ON_THE_MACHINE_MS + 600_000)
    const fullAccess = 'sandbox_mode = "danger-full-access"\napproval_policy = "never"\n'
    const readOnly = 'sandbox_mode = "read-only"\napproval_policy = "on-request"\n'
    const { accountSays } = useRealCodexOnAMadeUpKey(env)
    seedSettings(env, { skipPermissions: false })
    const turns = '/home/kuser/stand-in-model.jsonl'
    const written = 'written-by-codex'
    await withLab(
      env,
      async ({ page, lab }) => {
        await addMachine(page, 'kt-key', 'kuser')
        await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
        const tabs: string[] = []
        const whatANewTabsWriteDid = async (
          account: string,
          project: string
        ): Promise<{ said: string; wroteIt: boolean; ranWith: Record<string, unknown> }> => {
          accountSays(account)
          writeOnTarget(lab, 'proj/.codex/config.toml', project)
          await newSessionInWith(page, 'kt-key', 'Codex')
          const tabId = await tabOpenedBesides(page, tabs)
          tabs.push(tabId)
          const thread = await threadOnceTheRealCodexTabIsBound(page, tabId)
          const [said] = await sendATurnUntilItsCommandsRan(page, tabId, {
            lab,
            log: turns,
            commandsOfAThreadByThen: 1
          })
          return {
            said,
            wroteIt: runOnTarget(lab, 'kuser', 'ls -A proj').split('\n').includes(written),
            ranWith: lastTurnPermissionsOnTarget(lab, thread)
          }
        }
        const couldNotWrite = {
          said: expect.stringContaining('Read-only file system'),
          wroteIt: false,
          ranWith: { approval: 'on-request', sandbox: 'read-only' }
        }

        expect(await whatANewTabsWriteDid(fullAccess, readOnly)).toEqual(couldNotWrite)
        expect(await whatANewTabsWriteDid(readOnly, fullAccess)).toEqual(couldNotWrite)

        await page.evaluate(() => window.api.settings.set({ skipPermissions: true }))
        expect(await whatANewTabsWriteDid(readOnly, readOnly)).toMatchObject({
          wroteIt: true,
          ranWith: { approval: 'never', sandbox: 'danger-full-access' }
        })
      },
      (lab) => {
        startFakeResponsesOnTarget(lab, `touch ${written}`, turns)
        writeOnTarget(lab, '.codex/config.toml', STAND_IN_MODEL_CONFIG)
      },
      { targetCanMakeASandbox: true }
    )
  })

  // ADR-0065 CODEX§11
  test('E-SSH-66: with a REAL Codex on a machine that trusts the folder, a project’s own config.toml cannot put a model in the person’s place (a stand-in model that also plays the reviewer and always says yes, a made-up API key, no real account): under an account that asks first, in a project that says auto_review, a command that wants out of the sandbox makes the tab’s row show it waits and writes its file only after the person says yes in the terminal, in a new tab, in the conversation /new starts there, in a session resumed after its tab closed, and in the one /new starts in that resumed tab; while in the tab of an account that itself says auto_review the same command writes the file with nobody asked (opt-in, spends nothing)', async ({
    env
  }) => {
    test.skip(
      !fs.existsSync(REAL_CODEX),
      'set KOLOFT_SMOKE_CODEX (absolute path of the real codex binary on this Mac)'
    )
    test.setTimeout(A_FIRST_CODEX_INSTALL_ON_THE_MACHINE_MS + 600_000)
    const autoReview = 'approvals_reviewer = "auto_review"\n'
    const { accountSays } = useRealCodexOnAMadeUpKey(env)
    accountSays(IN_THE_SANDBOX_CODEX_STARTS_IN)
    seedSettings(env, { skipPermissions: false })
    const turns = '/home/kuser/stand-in-model.jsonl'
    const file = 'written-outside-the-project.txt'
    const write = outsideTheSandbox(`touch /home/kuser/${file}`)
    await withLab(
      env,
      async ({ app, page, lab }) => {
        await addMachine(page, 'kt-key', 'kuser')
        await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
        const rows = wsRows(page, 'kt-key')
        const typeIn = (tabId: string, text: string): Promise<void> =>
          page.evaluate(([id, typed]) => window.api.terminal.write(id, typed), [tabId, text])
        const writeOutside: WriteOutsideTheSandbox = {
          messagesLog: () =>
            runOnTarget(lab, 'kuser', `cat ${turns}.messages.jsonl 2>/dev/null || true`),
          fileIsThere: () => runOnTarget(lab, 'kuser', 'ls -A').split('\n').includes(file),
          removeTheFile: () => void runOnTarget(lab, 'kuser', `rm -f ${file}`)
        }
        const thePersonApproves = async (tabId: string, thread: string): Promise<void> => {
          await writesOnlyAfterThePersonSaysYes(page, tabId, writeOutside)
          expect(whoApprovedInTheLastTurnIn(rolloutOnTarget(lab, thread))).toBe('user')
        }

        const newConversationIn = async (tabId: string, thread: string): Promise<string> => {
          await codexsOwnScreenShowsItsTurnEnded(page, tabId)
          await typeIn(tabId, '/new')
          await page.waitForTimeout(PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS)
          await typeIn(tabId, '\r')
          const threadNow = (): Promise<string> => threadOnceTheRealCodexTabIsBound(page, tabId)
          await expect.poll(threadNow, { timeout: 60_000 }).not.toBe(thread)
          return threadNow()
        }

        const theModelStartsAgainWith = (...commands: string[]): void => {
          runOnTarget(
            lab,
            'kuser',
            'pkill -f "[f]ake-responses.js"; while pgrep -f "[f]ake-responses.js"; do sleep 0.1; done'
          )
          startFakeResponsesOnTarget(lab, commands[0], turns, commands.slice(1))
        }

        await newSessionInWith(page, 'kt-key', 'Codex')
        const first = await tabOpenedBesides(page, [])
        const firstThread = await threadOnceTheRealCodexTabIsBound(page, first)
        await thePersonApproves(first, firstThread)
        const secondThread = await newConversationIn(first, firstThread)
        await thePersonApproves(first, secondThread)

        await sendShortcut(app, 'shortcut:close-tab')
        await expect.poll(() => termIds(page), { timeout: 30_000 }).not.toContain(first)
        const theCommandItAlreadyRan = write
        theModelStartsAgainWith(theCommandItAlreadyRan, write)
        await rows.and(page.locator('.cold')).first().click()
        const resumed = await tabOpenedBesides(page, [first])
        const resumedThread = await threadOnceTheRealCodexTabIsBound(page, resumed)
        expect([firstThread, secondThread]).toContain(resumedThread)
        await thePersonApproves(resumed, resumedThread)

        theModelStartsAgainWith(write)
        await thePersonApproves(resumed, await newConversationIn(resumed, resumedThread))

        accountSays(IN_THE_SANDBOX_CODEX_STARTS_IN + autoReview)
        writeOnTarget(lab, 'proj/.codex/config.toml', '\n')
        await newSessionInWith(page, 'kt-key', 'Codex')
        const reviewed = await tabOpenedBesides(page, [first, resumed])
        const reviewedThread = await threadOnceTheRealCodexTabIsBound(page, reviewed)
        expect(await whatAWriteOutsideTheSandboxMeets(page, reviewed, writeOutside)).toBe(
          'nobody is asked'
        )
        expect(whoApprovedInTheLastTurnIn(rolloutOnTarget(lab, reviewedThread))).toBe('auto_review')
      },
      (lab) => {
        startFakeResponsesOnTarget(lab, write, turns)
        writeOnTarget(
          lab,
          '.codex/config.toml',
          STAND_IN_MODEL_CONFIG.replace(NO_SANDBOX_DOCKER_CANNOT_MAKE_ONE, '')
        )
        writeOnTarget(lab, 'proj/.codex/config.toml', autoReview)
      },
      { targetCanMakeASandbox: true }
    )
  })

  // ADR-0065 CODEX§11
  test('E-SSH-78: a REAL Codex conversation on a machine, made while Skip permission prompts was off, closed and opened again after it was switched on, still asks the person before a command writes outside its sandbox, while the conversation /new then starts in that tab writes the file with nobody asked; once it is switched off again the next /new there asks (a stand-in model, a made-up API key, no real account; opt-in, spends nothing)', async ({
    env
  }) => {
    test.skip(
      !fs.existsSync(REAL_CODEX),
      'set KOLOFT_SMOKE_CODEX (absolute path of the real codex binary on this Mac)'
    )
    test.setTimeout(A_FIRST_CODEX_INSTALL_ON_THE_MACHINE_MS + 600_000)
    useRealCodexOnAMadeUpKey(env).accountSays(IN_THE_SANDBOX_CODEX_STARTS_IN)
    seedSettings(env, { skipPermissions: false })
    const turns = '/home/kuser/stand-in-model.jsonl'
    const file = 'written-outside-the-project.txt'
    const touch = `touch /home/kuser/${file}`
    const askToTouch = outsideTheSandbox(touch)
    await withLab(
      env,
      async ({ app, page, lab }) => {
        await addMachine(page, 'kt-key', 'kuser')
        await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
        const typeIn = (tabId: string, text: string): Promise<void> =>
          page.evaluate(([id, typed]) => window.api.terminal.write(id, typed), [tabId, text])
        const skipPermissionPrompts = (on: boolean): Promise<unknown> =>
          page.evaluate((skipPermissions) => window.api.settings.set({ skipPermissions }), on)
        const write: WriteOutsideTheSandbox = {
          messagesLog: () =>
            runOnTarget(lab, 'kuser', `cat ${turns}.messages.jsonl 2>/dev/null || true`),
          fileIsThere: () => runOnTarget(lab, 'kuser', 'ls -A').split('\n').includes(file),
          removeTheFile: () => void runOnTarget(lab, 'kuser', `rm -f ${file}`)
        }
        const theModelStartsAgainWith = (...commands: string[]): void => {
          runOnTarget(
            lab,
            'kuser',
            'pkill -f "[f]ake-responses.js"; while pgrep -f "[f]ake-responses.js"; do sleep 0.1; done'
          )
          startFakeResponsesOnTarget(lab, commands[0], turns, commands.slice(1))
        }
        const newConversationIn = async (tabId: string, thread: string): Promise<string> => {
          await codexsOwnScreenShowsItsTurnEnded(page, tabId)
          await typeIn(tabId, '/new')
          await page.waitForTimeout(PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS)
          await typeIn(tabId, '\r')
          const threadNow = (): Promise<string> => threadOnceTheRealCodexTabIsBound(page, tabId)
          await expect.poll(threadNow, { timeout: 60_000 }).not.toBe(thread)
          return threadNow()
        }

        await newSessionInWith(page, 'kt-key', 'Codex')
        const first = await tabOpenedBesides(page, [])
        const old = await threadOnceTheRealCodexTabIsBound(page, first)
        await writesOnlyAfterThePersonSaysYes(page, first, write)

        const row = wsRows(page, 'kt-key')
        await sendShortcut(app, 'shortcut:close-tab')
        await expect(row).toHaveClass(/cold/, { timeout: 30_000 })
        await skipPermissionPrompts(true)
        const theCommandItAlreadyRan = askToTouch
        theModelStartsAgainWith(theCommandItAlreadyRan, askToTouch)
        await row.click()
        const resumed = await tabOpenedBesides(page, [first])
        expect(await threadOnceTheRealCodexTabIsBound(page, resumed)).toBe(old)
        await writesOnlyAfterThePersonSaysYes(page, resumed, write)

        theModelStartsAgainWith(touch)
        const unasked = await newConversationIn(resumed, old)
        expect(await whatAWriteOutsideTheSandboxMeets(page, resumed, write)).toBe('nobody is asked')
        expect(lastTurnPermissionsOnTarget(lab, unasked)).toEqual({
          approval: 'never',
          sandbox: 'danger-full-access'
        })

        await expect(row).toHaveClass(/st-waiting|st-idle/, { timeout: 60_000 })
        await skipPermissionPrompts(false)
        theModelStartsAgainWith(askToTouch)
        const asks = await newConversationIn(resumed, unasked)
        await writesOnlyAfterThePersonSaysYes(page, resumed, write)
        expect(lastTurnPermissionsOnTarget(lab, asks)).toEqual({
          approval: 'on-request',
          sandbox: 'workspace-write'
        })
      },
      (lab) => {
        startFakeResponsesOnTarget(lab, askToTouch, turns)
        writeOnTarget(
          lab,
          '.codex/config.toml',
          STAND_IN_MODEL_CONFIG.replace(NO_SANDBOX_DOCKER_CANNOT_MAKE_ONE, '')
        )
      },
      { targetCanMakeASandbox: true }
    )
  })

  // ADR-0065 CODEX§11
  test('E-SSH-67: a REAL Codex conversation on a machine that a model the person never picked approves in, made there outside Koloft in a trusted project whose file says auto_review (a stand-in model that also plays the reviewer and always says yes, a made-up API key, no real account), asks the person once resumed and writes its file only after the yes; “Approve for me” picked there in /permissions stays after its tab closed and was opened again, so the file is written with nobody asked; a /fork of another such one asks too; and one that always asked still asks, with nobody else ever approving in it (opt-in, spends nothing)', async ({
    env
  }) => {
    test.skip(
      !fs.existsSync(REAL_CODEX),
      'set KOLOFT_SMOKE_CODEX (absolute path of the real codex binary on this Mac)'
    )
    test.setTimeout(A_FIRST_CODEX_INSTALL_ON_THE_MACHINE_MS + 600_000)
    const { accountSays } = useRealCodexOnAMadeUpKey(env)
    accountSays(IN_THE_SANDBOX_CODEX_STARTS_IN)
    seedSettings(env, { skipPermissions: false })
    const turns = '/home/kuser/stand-in-model.jsonl'
    const file = 'written-outside-the-project.txt'
    const command = outsideTheSandbox(`touch /home/kuser/${file}`)
    await withLab(
      env,
      async ({ app, page, lab }) => {
        await addMachine(page, 'kt-key', 'kuser')
        await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
        const write: WriteOutsideTheSandbox = {
          messagesLog: () =>
            runOnTarget(lab, 'kuser', `cat ${turns}.messages.jsonl 2>/dev/null || true`),
          fileIsThere: () => runOnTarget(lab, 'kuser', 'ls -A').split('\n').includes(file),
          removeTheFile: () => void runOnTarget(lab, 'kuser', `rm -f ${file}`)
        }
        const theModelWritesOnceAfter = async (commandsRunBefore: number): Promise<void> => {
          runOnTarget(
            lab,
            'kuser',
            'pkill -f "[f]ake-responses.js"; while pgrep -f "[f]ake-responses.js"; do sleep 0.1; done'
          )
          startFakeResponsesOnTarget(
            lab,
            command,
            turns,
            Array<string>(commandsRunBefore).fill(command)
          )
        }

        await newSessionInWith(page, 'kt-key', 'Codex')
        const tabThatInstallsCodexThere = await tabOpenedBesides(page, [])
        await threadOnceTheRealCodexTabIsBound(page, tabThatInstallsCodexThere)
        makeTheOldConversations((old) => codexConversationOnTarget(lab, old), write)
        await oldConversationsGoBackToThePerson({
          app,
          page,
          wsName: 'kt-key',
          write,
          theModelWritesOnceAfter,
          threadOnceBound: (tabId) => threadOnceTheRealCodexTabIsBound(page, tabId),
          rollout: (thread) => rolloutOnTarget(lab, thread)
        })
      },
      (lab) => {
        startFakeResponsesOnTarget(lab, command, turns)
        writeOnTarget(
          lab,
          '.codex/config.toml',
          STAND_IN_MODEL_CONFIG.replace(NO_SANDBOX_DOCKER_CANNOT_MAKE_ONE, '')
        )
        writeOnTarget(lab, 'proj/.codex/config.toml', 'approvals_reviewer = "auto_review"\n')
      },
      { targetCanMakeASandbox: true }
    )
  })

  // ADR-0039 CODEX§16
  test('E-SSH-25: a REAL Codex on the machine, signed in from this Mac with a real ChatGPT login Koloft hands over and never renews, answers a turn, runs a shell command there, is listed, and after its tab closes resumes and remembers (opt-in, spends real money)', async ({
    env
  }) => {
    test.skip(
      !fs.existsSync(REAL_CODEX) || !fs.existsSync(REAL_CODEX_AUTH),
      'set KOLOFT_SMOKE_CODEX (the real codex on this Mac) and KOLOFT_SMOKE_CODEX_AUTH (a signed-in auth.json; it is copied with its refresh token swapped for a dummy)'
    )
    test.setTimeout(A_FIRST_CODEX_INSTALL_ON_THE_MACHINE_MS + 600_000)
    const binary = path.join(env.fakeBin, 'codex')
    fs.symlinkSync(REAL_CODEX, binary)
    env.launchEnv.KOLOFT_CODEX_CMD = binary
    env.launchEnv.CODEX_HOME = path.join(env.home, '.codex')
    fs.mkdirSync(env.launchEnv.CODEX_HOME, { recursive: true })
    fs.writeFileSync(
      path.join(env.launchEnv.CODEX_HOME, 'config.toml'),
      NO_SANDBOX_DOCKER_CANNOT_MAKE_ONE
    )
    addCopyOfCodexLoginThatCannotRefresh(env, REAL_CODEX_AUTH)
    const accountAuth = path.join(env.userData, 'codex-homes', 'e2e-codex', 'auth.json')
    const before = {
      text: fs.readFileSync(accountAuth, 'utf8'),
      mtime: fs.statSync(accountAuth).mtimeMs
    }
    const trusted = Buffer.from(THE_LAB_PROJECT_IS_TRUSTED).toString('base64')
    await withLab(env, async ({ app, page, lab }) => {
      await page.evaluate(() => {
        const w = window as unknown as { __toasts: string[] }
        w.__toasts = []
        window.api.toast.onShow((text) => w.__toasts.push(text))
      })
      await addMachine(page, 'kt-key', 'kuser')
      await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, { timeout: BACKGROUND_CONNECT_MS })
      const opened = async (known: string[]): Promise<string> => {
        await expect
          .poll(async () => (await termIds(page)).filter((id) => !known.includes(id)), {
            timeout: 30_000
          })
          .toHaveLength(1)
        const [tabId] = (await termIds(page)).filter((id) => !known.includes(id))
        await expect
          .poll(
            async () => {
              if (aModelPageKoloftLeavesAlone(await terminalText(page, tabId)))
                await page.evaluate((id) => window.api.terminal.write(id, '2\r'), tabId)
              return (await page.evaluate(() => window.api.sessions.list())).some(
                (s) => s.tabId === tabId && s.alive && !!s.sessionId
              )
            },
            { timeout: A_FIRST_CODEX_INSTALL_ON_THE_MACHINE_MS }
          )
          .toBe(true)
        return tabId
      }
      const ask = async (tabId: string, prompt: string, done: () => Promise<boolean>) => {
        await page.evaluate(([id, text]) => window.api.terminal.write(id, text), [tabId, prompt])
        for (let i = 0; i < ENTERS_BEFORE_GIVING_UP && !(await done()); i++) {
          await page.waitForTimeout(PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS)
          await page.evaluate((id) => window.api.terminal.write(id, '\r'), tabId)
          await expect
            .poll(done, { timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS / 3 })
            .toBe(true)
            .catch(() => {})
        }
        await expect.poll(done, { timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS }).toBe(true)
      }
      const shows = (tabId: string, word: RegExp) => async () =>
        word.test(await terminalText(page, tabId))

      await newSessionInWith(page, 'kt-key', 'Codex')
      runOnTarget(
        lab,
        'kuser',
        `mkdir -p .koloft/codex-home && echo ${trusted} | base64 -d >> .koloft/codex-home/config.toml`
      )
      const first = await opened([])
      await ask(
        first,
        'Reply with the capital of France, in lowercase, as one word.',
        shows(first, /\bparis\b/)
      )
      const row = wsRows(page, 'kt-key')
      await expect(row).toHaveCount(1)
      await expect(row).toHaveClass(/st-waiting|st-idle/, { timeout: 60_000 })
      const made = (): Promise<boolean> =>
        Promise.resolve(
          runOnTarget(
            lab,
            'kuser',
            'test -f proj/koloft-was-here.txt && echo yes || true'
          ).trim() === 'yes'
        )
      await ask(
        first,
        'Use your shell tool to run exactly this command: touch /home/kuser/proj/koloft-was-here.txt — then reply with the word done.',
        made
      )
      await expect(row).toHaveClass(/st-waiting|st-idle/, {
        timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS
      })

      await sendShortcut(app, 'shortcut:close-tab')
      await expect(row).toHaveClass(/cold/, { timeout: 30_000 })
      expect(
        runOnTarget(
          lab,
          'kuser',
          'ps -eo stat=,args= | grep -E "app-server [-]-listen|codex-code-mod[e]" || true'
        )
      ).toBe('')
      await row.click()
      const again = await opened([first])
      await ask(
        again,
        'Repeat, in uppercase, the one word you answered with first in this conversation.',
        shows(again, /\bPARIS\b/)
      )

      const toasts = await page.evaluate(
        () => (window as unknown as { __toasts: string[] }).__toasts
      )
      expect(
        toasts.filter((t) => !t.includes('newer than the version Koloft was tested with'))
      ).toEqual([])
      expect(fs.statSync(accountAuth).mtimeMs).toBe(before.mtime)
      expect(fs.readFileSync(accountAuth, 'utf8')).toBe(before.text)
      expect(runOnTarget(lab, 'kuser', 'ls .koloft/codex-home')).not.toMatch(/auth\.json/)
    })
  })

  test('E-SSH-08: a machine whose shell prints a greeting at login: the dot says so instead of never syncing in silence', async ({
    env
  }) => {
    await withLab(env, async ({ page }) => {
      await addMachine(page, 'kt-noisy', 'nuser')
      await expect(dot(page, 'kt-noisy')).toHaveAttribute('title', /prints text when it starts/, {
        timeout: BACKGROUND_CONNECT_MS
      })
    })
  })

  test("E-SSH-49: a machine whose shell prints a greeting at login: the folder's files are listed and read without the greeting in front of them", async ({
    env
  }) => {
    await withLab(env, async ({ page }) => {
      await addMachine(page, 'kt-noisy', 'nuser')
      expect(await listed(page, 'kt-noisy', 'nuser')).toEqual(['README.md'])
      expect(await readme(page, 'kt-noisy', 'nuser')).toBe(
        '# Lab project\n\nkoloft-ssh-lab marker for nuser.\n'
      )
    })
  })

  test('E-SSH-52: a Codex session on a machine whose shell prints a greeting at login starts there and reads waiting: neither its proxy nor the side server takes the greeting for something Codex said', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    installCodexSignedInForTheLab(env)
    await withLab(
      env,
      async ({ page }) => {
        await addMachine(page, 'kt-noisy', 'nuser')
        await newSessionInWith(page, 'kt-noisy', 'Codex')
        await expect(wsRows(page, 'kt-noisy')).toHaveClass(/\bst-waiting\b/, { timeout: 120_000 })
      },
      (lab) => installFakeCodexOnTarget(lab)
    )
  })

  // CC§2 PLATFORM§34
  test('E-SSH-77: a Claude Code session open in the root of a workspace on the machine, whose old sessions take far more than one copy to come over, soon shows its own title, then the one /rename gave it, in the sidebar and in koloft session list, and koloft session read prints its answer, all while the old sessions are still coming over', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    await withLab(
      env,
      async ({ page }) => {
        const soon = { timeout: A_FEW_SYNC_ROUNDS_THAT_EACH_RUN_OUT_OF_TIME_MS }
        await startSessionIn(page, 'ws-a')
        const [beside] = await termIds(page)
        const besideHears = (args: string) => async (): Promise<string> => {
          expect(await koloftInSession(page, beside, args)).toBe('0')
          return terminalText(page, beside)
        }
        await addMachine(page, 'kt-key', 'kuser')
        const tabId = await newClaudeTabOn(page, 'kt-key')
        const type = (line: string): Promise<void> =>
          page.evaluate(([id, l]) => window.api.terminal.write(id, l + '\r'), [tabId, line])
        await startsWithin(page, tabId, 90_000)
        const row = page.locator(`.ws-tab[data-tab-id="${tabId}"]`)
        await expect(row).toContainText(FAKE_SESSION_TITLE, soon)
        const oldOnesHere = oldSessionsCopiedFromTarget(env)

        await type('/rename Plum title')
        await expect(row).toContainText('Plum title', soon)
        await expect
          .poll(besideHears(`session list --workspace ${remoteKeyFor('kt-key', 'kuser')}`), soon)
          .toContain('Plum title')

        await type('/answer where are the plums')
        const { sessionId } = (await page.evaluate(() => window.api.sessions.list())).find(
          (s) => s.tabId === tabId
        )!
        await expect
          .poll(besideHears(`session read ${sessionId}`), soon)
          .toContain('Answer to: where are the plums')

        await expect.poll(() => oldSessionsCopiedFromTarget(env), soon).toBeGreaterThan(oldOnesHere)
        expect(oldSessionsCopiedFromTarget(env)).toBeLessThan(OLD_SESSIONS_ON_TARGET)
      },
      (lab) =>
        giveTargetOldSessionsThatTakeManyCopies(
          lab,
          (id) => `.claude/projects/-home-kuser-proj/${id}.jsonl`
        )
    )
  })

  // ADR-0066 ADR-0067 CC§44 CC§45
  test("E-SSH-80: while the signed list names no Claude Code, a tab on a machine runs the person's own and Koloft puts none there; once it names one, the next tab runs that version from Koloft's own folder there, its self-update off, and says theirs is newer, while claude typed in the Workbench shell is still theirs; once that version is taken back for one that does not download, the next tab runs theirs and says why; every tab goes on with the program it started on", async ({
    env
  }) => {
    const theirs = '99.0.0'
    const listed = '98.0.0'
    const listedInItsPlace = '98.1.0'
    const theirProgram = '/home/kuser/.local/bin/claude'
    const koloftsFolder = '/home/kuser/.koloft/claude-cli'
    seedSettings(env, { hintsOff: true })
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
    try {
      await withLab(
        env,
        async ({ app, page, lab }) => {
          const onTheMachine = (script: string): string => runOnTarget(lab, 'kuser', script).trim()
          const started = (): ClaudeCall[] =>
            onTheMachine('cat fake-claude-calls.jsonl 2>/dev/null || true')
              .split('\n')
              .filter(Boolean)
              .map((line) => JSON.parse(line) as ClaudeCall)
          const newTab = async (): Promise<ClaudeCall & { tabId: string }> => {
            const before = started().length
            await startSessionIn(page, 'kt-key', { remote: true })
            await expect.poll(() => started().length, { timeout: 60_000 }).toBe(before + 1)
            const call = started()[before]
            const { tabId } = (await page.evaluate(() => window.api.sessions.list())).find(
              (s) => s.sessionId === call.sessionId
            )!
            return { ...call, tabId }
          }
          const updatesItself = ({ argv }: ClaudeCall): boolean =>
            JSON.parse(onTheMachine(`cat '${argv[argv.indexOf('--settings') + 1]}'`)).env
              ?.DISABLE_AUTOUPDATER !== '1'
          const theirSum = onTheMachine(`sha256sum ${theirProgram}`)
          await addMachine(page, 'kt-key', 'kuser')
          await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, {
            timeout: BACKGROUND_CONNECT_MS
          })

          const first = await newTab()
          expect(first.program).toBe(theirProgram)
          expect(updatesItself(first)).toBe(true)
          expect(onTheMachine(`ls -A ${koloftsFolder} 2>/dev/null || true`)).toBe('')

          await koloftReadsThat(
            listMade(start + 1000, { claude: [{ version: listed, koloft: '0.1.0' }] })
          )
          const second = await newTab()
          expect(second.program).toBe(`${koloftsFolder}/${listed}/claude`)
          expect(updatesItself(second)).toBe(false)
          await tabSays(page, second.tabId, `Claude Code ${listed}`, `Your own is ${theirs}`)
          await snap(page, 'claude-own-copy-on-a-machine')
          await claudeTypedInTheWorkbenchShellIs(app, page, theirs)

          await koloftReadsThat(
            listMade(start + 2000, {
              claude: [listed, listedInItsPlace].map((version) => ({ version, koloft: '0.1.0' })),
              bad: { claude: [listed] }
            })
          )
          const third = await newTab()
          expect(third.program).toBe(theirProgram)
          await tabSays(
            page,
            third.tabId,
            `This session runs Claude Code ${theirs}. Koloft is tested with ${listedInItsPlace}, which could not be put on this machine: the download from downloads.claude.ai failed.`
          )
          await snap(page, 'claude-own-copy-on-a-machine-did-not-download')

          onTheMachine(`kill -0 ${first.pid} ${second.pid} ${third.pid}`)
          expect(onTheMachine(`sha256sum ${theirProgram}`)).toBe(theirSum)
        },
        (lab) => {
          onlyThisClaudeDownloadsOnTarget(env, lab, listed)
          runOnTargetAsRoot(
            lab,
            `mv /usr/local/bin/claude ${theirProgram} && chown kuser:kuser ${theirProgram}`
          )
        }
      )
    } finally {
      await server.stop()
    }
  })

  async function answersReachTheirAsksOnTheMachine(
    page: Page,
    lab: SshLab,
    tabId: string,
    way: Parameters<typeof eachAnswerReachesTheAskTheRowNames>[1]
  ): Promise<void> {
    await startSessionIn(page, 'ws-b')
    await eachAnswerReachesTheAskTheRowNames(
      {
        page,
        tabId,
        sessionId: (await boundSessionId(page, tabId))!,
        answeringTab: (await wsRows(page, 'ws-b').getAttribute('data-tab-id'))!,
        filesOutside: () =>
          runOnTarget(lab, 'kuser', `ls ${OUTSIDE_THE_PROJECT_ON_TARGET}`).trim().split('\n'),
        transcripts: () =>
          runOnTarget(
            lab,
            'kuser',
            "grep -rhoE 'text of [a-z]+-[0-9]+' .claude/projects 2>/dev/null || true"
          )
      },
      way
    )
  }

  // CC§7 CC§14
  for (const way of WAYS_CLAUDE_CODE_ASKS_FOR_SEVERAL)
    test(`E-SSH-78: a real Claude Code on the machine (a stand-in model there, a made-up token, no real account) asks at once for ${way.asksFor}: each yes or no from a session on this Mac reaches the one its row names, then the row names the next, and nothing runs without a yes (opt-in, spends nothing)`, async ({
      env
    }) => {
      test.skip(!HAVE_LINUX_CLAUDE_BINARY, NEEDS_LINUX_CLAUDE_BINARY)
      test.setTimeout(roundsMs(way) + 240_000)
      signClaudeInToAStandInModel(env, FAKE_MESSAGES_PORT)
      await withLab(
        env,
        async ({ page, lab }) => {
          const { tabId } = await newRealSessionOnKtKey(page, lab)
          await answersReachTheirAsksOnTheMachine(page, lab, tabId, way)
        },
        (lab) => {
          installClaudeOnTheMachine(lab, LINUX_CLAUDE, [], { hasSeenAutoDefaultNudge: true })
          writeOnTarget(
            lab,
            '.claude/settings.json',
            JSON.stringify({
              permissions: { defaultMode: 'default' },
              hooks: claudeTellsWhatItAsksFor(OUTSIDE_THE_PROJECT_ON_TARGET)
            })
          )
          startModelAskingSeveralAtOnceOnTarget(lab, FAKE_MESSAGES_PORT)
        }
      )
    })

  // CODEX§3 CODEX§16
  for (const way of WAYS_CODEX_ASKS_FOR_SEVERAL)
    test(`E-SSH-79: a real Codex on the machine (a stand-in model there, a made-up API key, no real account) asks at once for ${way.asksFor}: each yes or no from a session on this Mac reaches the one its row names, then the row names the next, and nothing runs without a yes (opt-in, spends nothing)`, async ({
      env
    }) => {
      test.skip(
        !fs.existsSync(REAL_CODEX),
        'set KOLOFT_SMOKE_CODEX (absolute path of the real codex binary on this Mac)'
      )
      test.setTimeout(A_FIRST_CODEX_INSTALL_ON_THE_MACHINE_MS + roundsMs(way))
      useRealCodexOnAMadeUpKey(env).accountSays(IN_THE_SANDBOX_CODEX_STARTS_IN)
      seedSettings(env, { hintsOff: true, skipPermissions: false })
      await withLab(
        env,
        async ({ page, lab }) => {
          await addMachine(page, 'kt-key', 'kuser')
          await expect(dot(page, 'kt-key')).toHaveClass(/\bon\b/, {
            timeout: BACKGROUND_CONNECT_MS
          })
          await newSessionInWith(page, 'kt-key', 'Codex')
          const tabId = await tabOpenedBesides(page, [])
          await threadOnceTheRealCodexTabIsBound(page, tabId)
          await answersReachTheirAsksOnTheMachine(page, lab, tabId, way)
        },
        (lab) => {
          writeOnTarget(
            lab,
            '.koloft/codex-home/config.toml',
            STAND_IN_MODEL_CONFIG.replace(
              NO_SANDBOX_DOCKER_CANNOT_MAKE_ONE,
              IN_THE_SANDBOX_CODEX_STARTS_IN
            ) + CODEX_ROOM_FOR_EVERY_HELPER_SINCE_THE_MODEL_CLOSES_NONE
          )
          startModelAskingSeveralAtOnceOnTarget(lab, FAKE_RESPONSES_PORT)
        },
        { targetCanMakeASandbox: true }
      )
    })
})
