import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import type { Frame, Locator, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { EDIT, editReady, typeAtEnd } from './helpers/editPane'
import {
  addressValue,
  BROWSER,
  clickPicked,
  guestByUrl,
  isPng,
  newWebTab,
  openPickPage,
  PICKED_LABEL,
  PICK_PAGE,
  pickIntoSession,
  picturePath,
  startPick,
  tabByTitle,
  typeAfterThePick,
  typeInAddressBar
} from './helpers/browser'
import { codexCalls } from './helpers/codex'
import { hostResolverSwitch, startEchoServer } from './helpers/fixtureServer'
import { PNG_1X1 } from './helpers/filesFixture'
import { machinePageUrl } from '../../src/shared/browserRoute'
import { BACKEND_LABEL, SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import {
  type E2EEnv,
  E2E_CLAUDE_ACCOUNT,
  installCodex,
  installFakeGh,
  seedNoClaudeAccountButStillSetUp,
  seedSettings,
  setGithubFixture,
  writeGitIdentity
} from './helpers/env'
import {
  addRemoteWorkspace,
  breakConnection,
  healConnection,
  killFakeRemote,
  launchWithRemote,
  machineHome,
  mirrorProjectDir,
  OTHER_AGENTS_ON_THE_MACHINE,
  type OtherAgentName,
  REMOTE_HOST,
  REMOTE_WS_NAME,
  remoteDir,
  remoteCommandText,
  remoteKey,
  remoteStatuslineOut,
  sshCalls,
  sshCommands,
  liveTmuxSessions
} from './helpers/remote'
import {
  type AgentName,
  agentRow,
  agentShell,
  auxIcon,
  boundSessionId,
  centerTerm,
  continuedInOf,
  crashesAndOpensAgain,
  encodeCwd,
  FAKE_SESSION_TITLE,
  gitCommitAll,
  gitInit,
  goBackFromTheListToTheConversation,
  layoutOnDisk,
  menuItemTexts,
  nativeIdInRow,
  newSessionInWith,
  oneStillRunning,
  openMenu,
  openSessionTerminal,
  panelTerm,
  pidsStillWritingTheBackgroundCommand,
  runIn,
  sendShortcut,
  sessionInRow,
  snap,
  startSessionIn,
  transcriptFile,
  untilTheRowHoldsANewSession,
  waitBooted,
  waitForCalls,
  wsRows
} from './helpers/p1'
import { installOnTheMachine, koloftInSession, startRemoteTab } from './helpers/remoteTab'
import { CACHE_SEGMENT, promptCacheAfterAReply } from './helpers/statusline'
import {
  FAILED_LOG,
  ONE_FAILING_OF_FIVE,
  PLAN_REL,
  WORKBENCH,
  artifactBody,
  browseRow,
  claudePrompts,
  commentOnFirstHunk,
  commentOnPlan,
  expectOnePromptFromTheChecks,
  expectOnePromptFromTheComment,
  expectOnePromptFromTheMention,
  expectOnePromptFromThePassage,
  layoutState,
  mentionPlanThenAsk,
  workbenchIcon,
  writePlan,
  sendFailingChecks,
  openInBrowse,
  pickChip,
  rowMenu,
  showBrowse,
  showChanges,
  shownPaths,
  wbActiveTab
} from './helpers/workbench'

const LAYOUT_SAVE_DEBOUNCE_SETTLE_MS = 3000
const A_CLI_STEP_FINISHES_WITHIN_MS = 60_000
const A_REFUSED_LOAD_SETTLES_MS = 3000
const A_FAILED_READ_REACHES_THE_SCREEN_MS = 3000
const READS_A_FILE_ON_THE_MACHINE = 'cat "$1"'
const A_SHELL_REPORT_FROM_THE_MACHINE_MS = 30_000
const PAGE_HOST_THAT_IS_NOT_THE_MAC = 'remote-page.test'
const NAME_OF_THIS_MAC_THAT_IS_NOT_LOCALHOST = 'mac-only.localhost'
const TURN_LONGER_THAN_ONE_MIRROR_PULL = '/busy'
const YES_THROUGH_A_LINE_MODE_TMUX = '1\r'
const PAST_THE_32_MB_A_MACHINE_FILE_IS_PREVIEWED_UP_TO = 32 * 1024 * 1024 + 1
const COULD_NOT_REACH_THE_MACHINE = `Could not reach ${REMOTE_HOST} to read this file.`

function writeTooLargeToPreview(file: string, head: Buffer | string): void {
  fs.writeFileSync(file, head)
  fs.truncateSync(file, PAST_THE_32_MB_A_MACHINE_FILE_IS_PREVIEWED_UP_TO)
}

const readsThatCouldNotReach = (env: E2EEnv, file: string): number =>
  sshCalls(env).filter((c) => {
    const sent = remoteCommandText(c.argv)
    return c.exit === 255 && sent.includes(READS_A_FILE_ON_THE_MACHINE) && sent.includes(file)
  }).length

async function afterAReadThatCannotReach(
  page: Page,
  env: E2EEnv,
  file: string,
  startTheRead: () => Promise<void>
): Promise<void> {
  const before = readsThatCouldNotReach(env, file)
  await startTheRead()
  await expect
    .poll(() => readsThatCouldNotReach(env, file), { timeout: 30_000 })
    .toBeGreaterThan(before)
  await page.waitForTimeout(A_FAILED_READ_REACHES_THE_SCREEN_MS)
}

const heartbeats = (env: E2EEnv): string[] =>
  sshCommands(env, 'end').filter((c) => c.includes('tmux -L koloft ls'))

const heartbeatsStamping = (env: E2EEnv, bare: string): number =>
  heartbeats(env).filter((c) => c.includes(`'${bare}'`)).length

async function untilTheMachineHasStamped(env: E2EEnv, bare: string): Promise<void> {
  const before = heartbeatsStamping(env, bare)
  await expect
    .poll(() => heartbeatsStamping(env, bare), { timeout: 30_000 })
    .toBeGreaterThanOrEqual(before + 2)
}

async function untilTwoHeartbeatsLeaveOut(env: E2EEnv, bare: string): Promise<void> {
  const since = heartbeats(env).length
  await expect
    .poll(
      () => {
        const lastTwo = heartbeats(env).slice(since).slice(-2)
        return lastTwo.length === 2 && lastTwo.every((c) => !c.includes(`'${bare}'`))
      },
      { timeout: 60_000 }
    )
    .toBe(true)
}

async function openRemoteSessionWorkbench(page: Page, env: E2EEnv): Promise<void> {
  await addRemoteWorkspace(page, env)
  await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
  await wsRows(page, REMOTE_WS_NAME).first().click()
  await expect(auxIcon(page, 'Workbench')).toHaveCount(1)
}

const KOLOFT_OPEN_CASE_OF: Record<OtherAgentName, string> = {
  Codex: 'E-RW-38',
  Antigravity: 'E-RW-40'
}

const FAKE_CODEX_NEVER_ENDS_A_TURN_WHOSE_PROMPT_SAYS_HOLD = 'hold.txt'
const HELD_FILE = FAKE_CODEX_NEVER_ENDS_A_TURN_WHOSE_PROMPT_SAYS_HOLD

const CHANGES_MID_TURN: Record<
  OtherAgentName,
  { caseId: string; writeLandsLate: string; turnHoldsAfterTheWrite?: string }
> = {
  Codex: { caseId: 'E-RW-53', writeLandsLate: 'fake-codex-write-at-ms' },
  Antigravity: {
    caseId: 'E-RW-55',
    writeLandsLate: 'fake-agy-write-at-ms',
    turnHoldsAfterTheWrite: 'fake-agy-after-write-ms'
  }
}
const WELL_PAST_THE_TURN_START_REFRESH_MS = 10_000
const A_TURN_LONGER_THAN_THE_WAIT_MS = 120_000
const A_WRITE_REACHES_CHANGES_MS = 60_000

test.afterEach(({ env }) => killFakeRemote(env))

test.describe('remote workspaces: a workspace on another machine over ssh, with no Koloft installed there', () => {
  test('E-RW-00: ⊞ ▸ Remote directory validates, then pins an ssh:// workspace', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const { app, page } = await launchWithRemote(env)
    try {
      await page.locator('.tb-ico[aria-label="Add workspace"]').click()
      await expect(page.locator('.menu')).toBeVisible()
      expect((await menuItemTexts(page)).join(' ')).toContain('Local folder')
      await page.locator('.menu .mi', { hasText: 'Remote directory' }).click()

      const dlg = page.locator('.modal.remotews')
      await expect(dlg).toBeVisible({ timeout: 20_000 })
      const machine = dlg.locator('input[placeholder="user@host or an ssh config name"]')
      const where = dlg.locator('input[placeholder="/home/me/project"]')

      await where.fill('/home/koh/api')
      await dlg.locator('.btn-primary', { hasText: 'Add' }).click()
      await expect(dlg).toBeVisible()
      await expect(dlg.locator('.rws-err')).toBeVisible()

      await machine.fill(REMOTE_HOST)
      await where.fill('relative/path')
      await dlg.locator('.btn-primary', { hasText: 'Add' }).click()
      await expect(dlg).toBeVisible()
      await expect(dlg.locator('.rws-err')).toBeVisible()

      await where.fill(remoteDir(env))
      await dlg.locator('.btn-primary', { hasText: 'Add' }).click()
      await expect(dlg).toHaveCount(0, { timeout: 20_000 })

      const paths = (layoutOnDisk(env).workspaces as { path: string }[]).map((w) => w.path)
      expect(paths).toContain(remoteKey(env))

      const head = page.locator('.ws-head', { hasText: REMOTE_WS_NAME })
      await expect(head).toBeVisible({ timeout: 20_000 })
      await expect(head.locator('.ws-remote')).toHaveText(REMOTE_HOST)
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-67: a folder on the machine added through the Remote directory dialog is picked and shows in the centre as it turns up, and adding it again only says "Already added"', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const addThroughTheDialog = async (): Promise<void> => {
        await page.locator('.tb-ico[aria-label="Add workspace"]').click()
        await page.locator('.menu .mi', { hasText: 'Remote directory' }).click()
        const dlg = page.locator('.modal.remotews')
        await dlg.locator('input[placeholder="user@host or an ssh config name"]').fill(REMOTE_HOST)
        await dlg.locator('input[placeholder="/home/me/project"]').fill(remoteDir(env))
        await dlg.locator('.btn-primary', { hasText: 'Add' }).click()
        await expect(dlg).toHaveCount(0, { timeout: 20_000 })
      }
      const shown = page.locator('.w-empty .big')
      const picked = page.locator('.ws-head.active .ws-name')
      await expect(shown).toHaveText('ws-a', { timeout: 20_000 })

      await addThroughTheDialog()
      await expect(picked).toHaveText(REMOTE_WS_NAME, { timeout: 20_000 })
      await expect(shown).toHaveText(REMOTE_WS_NAME)

      await page.locator('.ws-head', { hasText: 'ws-b' }).locator('.ws-name').click()
      await expect(shown).toHaveText('ws-b')
      await addThroughTheDialog()
      await expect(page.locator('.toast')).toHaveText(/Already added/)
      await expect(picked).toHaveText('ws-b')
      await expect(shown).toHaveText('ws-b')
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-01: a remote session starts, lights up from the mirror, and touches nothing local', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      expect(await addRemoteWorkspace(page, env)).toEqual({ code: 'added', path: remoteKey(env) })
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })

      const rows = wsRows(page, REMOTE_WS_NAME)
      await expect(rows).toHaveCount(1)
      await expect(rows.first()).toContainText(FAKE_SESSION_TITLE)

      const cmds = sshCommands(env)
      expect(cmds.some((c) => c.includes('test -d "$HOME/.koloft/m-'))).toBe(true)
      expect(cmds.some((c) => c.includes('tar xmf -'))).toBe(true)
      expect(cmds.some((c) => /tabs\/[^"]+\.sh"?\s+start/.test(c))).toBe(true)

      const [first] = await waitForCalls(env, 1)
      expect(first.cwd).toBe(remoteDir(env))
      await expect
        .poll(
          () =>
            fs.existsSync(mirrorProjectDir(env))
              ? fs.readdirSync(mirrorProjectDir(env)).filter((f) => f.endsWith('.jsonl'))
              : [],
          { timeout: 60_000 }
        )
        .toContain(`${first.sessionId}.jsonl`)

      await expect(
        page
          .locator('.ws', { has: page.locator('.ws-head', { hasText: REMOTE_WS_NAME }) })
          .locator('.ws-conn.on')
      ).toBeVisible({ timeout: 30_000 })

      await expect.poll(() => remoteStatuslineOut(env), { timeout: 60_000 }).toBeTruthy()
      expect(remoteStatuslineOut(env)).not.toMatch(CACHE_SEGMENT)

      await runIn(page, centerTerm(page), TURN_LONGER_THAN_ONE_MIRROR_PULL)
      await expect(rows.first()).toHaveClass(/\bst-working\b/, { timeout: 60_000 })
      await expect(rows.first()).toHaveClass(/\bst-waiting\b/, { timeout: 90_000 })
      promptCacheAfterAReply(machineHome(env), 1)
      await runIn(page, centerTerm(page), 'a reply that leaves a prompt cache')
      await expect
        .poll(() => remoteStatuslineOut(env) ?? '', { timeout: 60_000 })
        .toMatch(CACHE_SEGMENT)
      const line = rows.first().locator('.ws-tab-act')
      await runIn(page, centerTerm(page), '/bash rm -rf build')
      await expect(rows.first()).toHaveClass(/\bst-approval\b/, { timeout: 60_000 })
      await expect(line).toHaveText('Wants to run: rm -rf build', { timeout: 30_000 })
      const tabId = await rows.first().getAttribute('data-tab-id')
      await page.evaluate(
        ([id, key]) => window.api.terminal.write(id!, key!),
        [tabId, YES_THROUGH_A_LINE_MODE_TMUX]
      )
      await expect(rows.first()).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      await expect(line).toHaveText('Last: Ran rm -rf build', { timeout: 30_000 })

      const localProjects = path.join(env.home, '.claude', 'projects')
      expect(fs.existsSync(path.join(localProjects, encodeCwd(remoteDir(env))))).toBe(false)
      const localJsonl = fs.existsSync(localProjects)
        ? fs
            .readdirSync(localProjects, { recursive: true, encoding: 'utf8' })
            .filter((f) => f.endsWith('.jsonl'))
        : []
      expect(localJsonl.some((f) => f.includes(first.sessionId))).toBe(false)

      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      await expect(page.locator('.modal')).toHaveCount(0)
      await expect(rows).toHaveCount(2)
      await expect.poll(() => liveTmuxSessions(env).length, { timeout: 30_000 }).toBe(2)
    } finally {
      await quitAndClose(app)
    }
  })

  for (const backend of SESSION_BACKENDS) {
    const keepsACopyOnThisMac = backend !== 'codex'
    test(`E-RW-56: koloft session list gives the transcript of a ${BACKEND_LABEL[backend]} session on the machine as a file the caller can read: run in that session, the file in that machine’s home, never a path of this Mac; run in a session of this Mac, ${keepsACopyOnThisMac ? 'the copy mirrored here' : 'that same file as machine:path, as no copy is kept here'}`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      installOnTheMachine(env, backend)
      const { app, page } = await launchWithRemote(env)
      try {
        const remoteTab = await startRemoteTab(page, env, backend)
        const id = await nativeIdInRow(page, wsRows(page, REMOTE_WS_NAME).first())
        expect(id).toBeTruthy()
        const transcriptGivenTo = async (tabId: string): Promise<string> => {
          const listed = path.join(remoteDir(env), 'listed.txt')
          const list = `session list --workspace ${REMOTE_WS_NAME} > ${listed}`
          expect(await koloftInSession(page, tabId, list)).toBe('0')
          const text = fs.readFileSync(listed, 'utf8')
          expect(text).toMatch(/ · transcript: \S+$/m)
          return / · transcript: (\S+)$/m.exec(text)![1]
        }

        const there = await transcriptGivenTo(remoteTab)
        const fileThere = there.replace(/^~(?=\/)/, machineHome(env))
        expect(fileThere.startsWith(`${machineHome(env)}/`), there).toBe(true)
        expect(fileThere).toContain(id!)
        expect(fs.existsSync(fileThere), there).toBe(true)

        await startSessionIn(page, 'ws-a', {
          ...(backend !== 'claude' && { method: 'Claude' as const })
        })
        const localTab = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
        const here = await transcriptGivenTo(localTab)
        if (keepsACopyOnThisMac) {
          expect(here.startsWith(`${path.join(env.userData, 'remote', REMOTE_HOST)}/`), here).toBe(
            true
          )
          expect(here).toContain(id!)
          await expect.poll(() => fs.existsSync(here), { timeout: 60_000 }).toBe(true)
        } else expect(here).toBe(`${REMOTE_HOST}:${fileThere}`)
      } finally {
        await quitAndClose(app)
      }
    })
  }

  test('E-RW-59: text an agent on the machine copies, sent as OSC 52 through ssh and tmux, lands on this Mac’s clipboard, while a request to read the clipboard, or the same code printed in a local session, copies nothing', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const { app, page } = await launchWithRemote(env)
    const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64')
    try {
      await app.evaluate(({ clipboard }) => {
        const g = globalThis as unknown as { __koloftCopied?: string[] }
        g.__koloftCopied = []
        clipboard.writeText = ((text: string): void => {
          g.__koloftCopied?.push(text)
        }) as typeof clipboard.writeText
      })
      await startSessionIn(page, 'ws-a')
      const localTab = await wsRows(page, 'ws-a').first().getAttribute('data-tab-id')
      await agentShell(page, localTab!, 60_000)(`printf '\\033]52;c;%s\\007' ${b64('local')}`)

      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const tabId = await wsRows(page, REMOTE_WS_NAME).first().getAttribute('data-tab-id')
      const copied = '远程复制 copy ok'
      const run = agentShell(page, tabId!, 60_000)
      await run(`printf '\\033]52;c;?\\007'`)
      await run(`printf '\\033Ptmux;\\033\\033]52;c;%s\\007\\033\\\\' ${b64(copied)}`)
      await expect
        .poll(() =>
          app.evaluate(
            () => (globalThis as unknown as { __koloftCopied?: string[] }).__koloftCopied
          )
        )
        .toEqual([copied])
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-02: a remote session has a Workbench on the machine — Files lists its folder, Changes shows its edits, and a terminal opens there that refuses an interactive claude', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      fs.writeFileSync(path.join(dir, '.gitignore'), 'NOTES.md\n')
      fs.writeFileSync(path.join(dir, 'tracked.txt'), 'one\n')
      gitInit(dir)
      gitCommitAll(dir)
      fs.writeFileSync(path.join(dir, 'tracked.txt'), 'one\ntwo\n')

      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      await wsRows(page, REMOTE_WS_NAME).first().click()
      await expect(auxIcon(page, 'Workbench')).toHaveCount(1)

      await showBrowse(page)
      await expect(browseRow(page, `${remoteKey(env)}/tracked.txt`)).toBeVisible({
        timeout: 30_000
      })

      await page
        .locator(`${WORKBENCH.kindBar} .seg[aria-label="Files view"] button`)
        .filter({ hasText: 'Changes' })
        .click()
      await expect(page.locator('.wb-panel .cv-row[data-path="tracked.txt"]')).toBeVisible({
        timeout: 30_000
      })

      await openSessionTerminal(app, page)
      await expect
        .poll(
          () =>
            sshCalls(env).some(
              (c) => c.argv.includes('-t') && (c.argv[c.argv.length - 1] ?? '').includes('util.sh')
            ),
          { timeout: 60_000 }
        )
        .toBe(true)
      await runIn(
        page,
        panelTerm(page),
        `[ "$HOME" = '${machineHome(env)}' ] && [ "$PWD" = '${dir}' ] && [ "$KOLOFT_UTIL" = 1 ] && echo RW02_ON_$((6 * 7))`
      )
      await expect(panelTerm(page)).toContainText('RW02_ON_42', { timeout: 60_000 })
      await runIn(page, panelTerm(page), 'claude')
      await expect(panelTerm(page)).toContainText('not an agent surface', { timeout: 25_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  test("E-RW-52: a file a shell command of a session on the machine made shows under Changes' Ownership ▸ This session wrote, and a change the session did not make stays out", async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      fs.writeFileSync(path.join(dir, '.gitignore'), 'NOTES.md\n')
      fs.writeFileSync(path.join(dir, 'tracked.txt'), 'one\n')
      gitInit(dir)
      gitCommitAll(dir)
      fs.writeFileSync(path.join(dir, 'tracked.txt'), 'one\ntwo\n')

      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      await wsRows(page, REMOTE_WS_NAME).first().click()
      await showChanges(page)

      await runIn(page, centerTerm(page), '/run printf made > shell-made.txt')
      await expect(centerTerm(page)).toContainText('ran printf made', { timeout: 60_000 })
      await expect
        .poll(() => shownPaths(page), { timeout: 60_000 })
        .toEqual(['shell-made.txt', 'tracked.txt'])

      await pickChip(page, 'Ownership', 'session')
      await expect.poll(() => shownPaths(page), { timeout: 30_000 }).toEqual(['shell-made.txt'])
    } finally {
      await quitAndClose(app)
    }
  })

  for (const agent of OTHER_AGENTS_ON_THE_MACHINE) {
    test(`${CHANGES_MID_TURN[agent.label].caseId}: a file a ${agent.label} session on the machine edits shows under Changes while its turn still runs, not only once the turn ends`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      agent.install(env)
      seedSettings(env, { hintsOff: true })
      const { app, page } = await launchWithRemote(env)
      try {
        const dir = remoteDir(env)
        fs.writeFileSync(path.join(dir, 'tracked.txt'), 'one\n')
        fs.writeFileSync(path.join(dir, HELD_FILE), 'one\n')
        gitInit(dir)
        gitCommitAll(dir)
        fs.writeFileSync(path.join(dir, 'tracked.txt'), 'one\ntwo\n')

        await addRemoteWorkspace(page, env)
        await newSessionInWith(page, REMOTE_WS_NAME, agent.label)
        await agent.bound?.(page)
        const row = wsRows(page, REMOTE_WS_NAME).first()
        await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })
        await showChanges(page)
        await expect.poll(() => shownPaths(page), { timeout: 30_000 }).toEqual(['tracked.txt'])

        const { writeLandsLate, turnHoldsAfterTheWrite } = CHANGES_MID_TURN[agent.label]
        fs.writeFileSync(
          path.join(machineHome(env), writeLandsLate),
          String(WELL_PAST_THE_TURN_START_REFRESH_MS)
        )
        if (turnHoldsAfterTheWrite)
          fs.writeFileSync(
            path.join(machineHome(env), turnHoldsAfterTheWrite),
            String(A_TURN_LONGER_THAN_THE_WAIT_MS)
          )
        await runIn(page, centerTerm(page), `/write ${HELD_FILE}`)
        await expect(row).toHaveClass(/st-working/, { timeout: 30_000 })
        await expect
          .poll(() => fs.readFileSync(path.join(dir, HELD_FILE), 'utf8'), { timeout: 30_000 })
          .not.toBe('one\n')
        await expect
          .poll(() => shownPaths(page), { timeout: A_WRITE_REACHES_CHANGES_MS })
          .toEqual([HELD_FILE, 'tracked.txt'])
        await expect(row).toHaveClass(/st-working/)
      } finally {
        await quitAndClose(app)
      }
    })
  }

  const EVERY_AGENT_ON_THE_MACHINE: {
    label: AgentName
    install?: (env: E2EEnv) => void
    bound?: (page: Page) => Promise<unknown>
  }[] = [{ label: 'Claude' }, ...OTHER_AGENTS_ON_THE_MACHINE]
  for (const agent of EVERY_AGENT_ON_THE_MACHINE) {
    test(`after /clear in a ${agent.label} tab on the machine, Changes' Ownership ▸ This session wrote drops the files the old session wrote, and lists only what the new session writes, and a /resume back to the old session lists its files again before it writes anything`, async ({
      env
    }) => {
      test.setTimeout(420_000)
      agent.install?.(env)
      seedSettings(env, { hintsOff: true })
      const { app, page } = await launchWithRemote(env)
      try {
        const dir = remoteDir(env)
        fs.writeFileSync(path.join(dir, '.gitignore'), 'NOTES.md\n')
        fs.writeFileSync(path.join(dir, 'tracked.txt'), 'one\n')
        gitInit(dir)
        gitCommitAll(dir)
        fs.writeFileSync(path.join(dir, 'tracked.txt'), 'one\ntwo\n')

        await addRemoteWorkspace(page, env)
        const row = wsRows(page, REMOTE_WS_NAME).first()
        if (agent.label === 'Claude') {
          await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
          await row.click()
        } else {
          await newSessionInWith(page, REMOTE_WS_NAME, agent.label)
          await agent.bound?.(page)
        }
        await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })
        await showChanges(page)

        await runIn(page, centerTerm(page), '/write old-session.txt')
        await expect
          .poll(() => shownPaths(page), { timeout: A_WRITE_REACHES_CHANGES_MS })
          .toEqual(['old-session.txt', 'tracked.txt'])
        await pickChip(page, 'Ownership', 'session')
        await expect.poll(() => shownPaths(page), { timeout: 30_000 }).toEqual(['old-session.txt'])

        const tab = page.locator(`.ws-tab[data-tab-id="${await row.getAttribute('data-tab-id')}"]`)
        const old = await sessionInRow(page, tab)
        const oldNative = await nativeIdInRow(page, tab)
        expect(oldNative).toBeTruthy()
        await runIn(page, centerTerm(page), '/clear')
        await untilTheRowHoldsANewSession(page, tab, old, A_CLI_STEP_FINISHES_WITHIN_MS)
        await expect.poll(() => shownPaths(page), { timeout: 30_000 }).toEqual([])

        await runIn(page, centerTerm(page), '/write new-session.txt')
        await expect
          .poll(() => shownPaths(page), { timeout: A_WRITE_REACHES_CHANGES_MS })
          .toEqual(['new-session.txt'])
        if (agent.label === 'Claude')
          await expect(centerTerm(page)).toContainText('wrote new-session.txt', {
            timeout: A_CLI_STEP_FINISHES_WITHIN_MS
          })

        const cleared = await sessionInRow(page, tab)
        await runIn(page, centerTerm(page), `/resume ${oldNative}`)
        await untilTheRowHoldsANewSession(page, tab, cleared, A_CLI_STEP_FINISHES_WITHIN_MS)
        await expect
          .poll(() => shownPaths(page), { timeout: A_WRITE_REACHES_CHANGES_MS })
          .toEqual(['old-session.txt'])
      } finally {
        await quitAndClose(app)
      }
    })
  }

  for (const agent of OTHER_AGENTS_ON_THE_MACHINE) {
    test(`${KOLOFT_OPEN_CASE_OF[agent.label]}: koloft open, typed in the Workbench shell of a ${agent.label} session on the machine, shows a file there in that session’s Workbench`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      agent.install(env)
      seedSettings(env, { hintsOff: true })
      const { app, page } = await launchWithRemote(env)
      try {
        fs.writeFileSync(path.join(remoteDir(env), 'shown.md'), `# shown for ${agent.label}\n`)
        await addRemoteWorkspace(page, env)
        await newSessionInWith(page, REMOTE_WS_NAME, agent.label)
        await agent.bound?.(page)
        await openSessionTerminal(app, page)
        await runIn(page, panelTerm(page), 'koloft open shown.md')
        await expect(artifactBody(page)).toContainText(`shown for ${agent.label}`, {
          timeout: 60_000
        })
      } finally {
        await quitAndClose(app)
      }
    })
  }

  test('E-RW-42: koloft open, typed in the Workbench shell of a Claude Code session on the machine, shows a source file there, not only a page or a picture', async ({
    env
  }) => {
    test.setTimeout(240_000)
    seedSettings(env, { hintsOff: true })
    const { app, page } = await launchWithRemote(env)
    try {
      fs.mkdirSync(path.join(remoteDir(env), 'src'), { recursive: true })
      fs.writeFileSync(
        path.join(remoteDir(env), 'src', 'app.ts'),
        'export const shownOnTheMachine = 1\n'
      )
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      await waitForCalls(env, 1)
      await openSessionTerminal(app, page)
      await runIn(page, panelTerm(page), 'koloft open src/app.ts')
      await expect(artifactBody(page)).toContainText('shownOnTheMachine', { timeout: 60_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-51: koloft open of a page, typed in the Workbench shell of a session on the machine, opens it as a web page there', async ({
    env
  }) => {
    test.setTimeout(240_000)
    seedSettings(env, { hintsOff: true })
    const { app, page } = await launchWithRemote(env)
    try {
      fs.writeFileSync(path.join(remoteDir(env), 'report.html'), '<h1>report on the machine</h1>\n')
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      await waitForCalls(env, 1)
      await openSessionTerminal(app, page)
      await runIn(page, panelTerm(page), 'koloft open report.html')
      const tab = page.locator(BROWSER.tabOpen, { hasText: 'report.html' })
      await expect(tab).toHaveCount(1, { timeout: 60_000 })
      await tab.click()
      const report = await guestByUrl(app, /^koloft-machine:\/\/.*\/report\.html$/, {
        timeout: 60_000
      })
      await expect
        .poll(() => report.evaluate(() => document.body.textContent ?? ''), { timeout: 30_000 })
        .toContain('report on the machine')
    } finally {
      await quitAndClose(app)
    }
  })

  test('after ⇧⌘R on a Claude Code tab on the machine, koloft open typed in its Workbench shell still shows the file in that tab’s Workbench', async ({
    env
  }) => {
    test.setTimeout(300_000)
    seedSettings(env, { hintsOff: true })
    const { app, page } = await launchWithRemote(env)
    try {
      fs.writeFileSync(path.join(remoteDir(env), 'after-restart.md'), '# shown after restart\n')
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      await waitForCalls(env, 1)
      await openSessionTerminal(app, page)

      await sendShortcut(app, 'shortcut:restart-session')
      await waitForCalls(env, 2, 90_000)
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/\bst-waiting\b/, {
        timeout: 60_000
      })

      await runIn(page, panelTerm(page), 'koloft open after-restart.md')
      await expect(artifactBody(page)).toContainText('shown after restart', { timeout: 60_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-44: the Workbench shell of a remote session is named for the program running on the machine, not ssh, and its folder follows cd there as a path on that machine', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const { app, page } = await launchWithRemote(env)
    try {
      fs.mkdirSync(path.join(remoteDir(env), 'sub'))
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      await openSessionTerminal(app, page)
      const shellTab = page.locator(`${WORKBENCH.tabActive}:visible ${WORKBENCH.tabLabel}`)
      const folder = page.locator('.wb-panel .wb-bar:visible .wb-title')

      await runIn(page, panelTerm(page), 'sleep 60')
      await expect(shellTab).toHaveText('sleep', { timeout: A_SHELL_REPORT_FROM_THE_MACHINE_MS })
      await page.keyboard.press('Control+C')
      await expect(shellTab).toHaveText(path.basename(process.env.SHELL || '/bin/sh'), {
        timeout: A_SHELL_REPORT_FROM_THE_MACHINE_MS
      })
      await runIn(page, panelTerm(page), 'cd sub')
      await expect(folder).toHaveAttribute('title', /^ssh:\/\/[^/]+\/.*\/sub$/, {
        timeout: A_SHELL_REPORT_FROM_THE_MACHINE_MS
      })
      await expect(folder).toHaveText(/\/sub$/)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-24: an ssh drop keeps the remote Changes list and offers Retry, never "This directory no longer exists."', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      fs.writeFileSync(path.join(dir, '.gitignore'), 'NOTES.md\n')
      fs.writeFileSync(path.join(dir, 'tracked.txt'), 'one\n')
      gitInit(dir)
      gitCommitAll(dir)
      fs.writeFileSync(path.join(dir, 'tracked.txt'), 'one\ntwo\n')

      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      await wsRows(page, REMOTE_WS_NAME).first().click()
      await expect(auxIcon(page, 'Workbench')).toHaveCount(1)
      await showBrowse(page)
      await page
        .locator(`${WORKBENCH.kindBar} .seg[aria-label="Files view"] button`)
        .filter({ hasText: 'Changes' })
        .click()
      const row = page.locator('.wb-panel .cv-row[data-path="tracked.txt"]')
      await expect(row).toBeVisible({ timeout: 30_000 })

      breakConnection(env)
      await page.locator('.wb-bar .icobtn[aria-label="Reload"]').click()

      const banner = page.locator('.wb-panel .cv-banner-err')
      await expect(banner).toBeVisible({ timeout: 30_000 })
      await expect(row).toBeVisible()
      await expect(page.getByText('This directory no longer exists.')).toHaveCount(0)

      healConnection(env)
      await banner.getByRole('button', { name: /retry/i }).click()
      await expect(banner).toHaveCount(0, { timeout: 30_000 })
      await expect(row).toBeVisible()
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-23: remote Changes keeps an expanded diff open while the session works, and only Reload folds it back', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      fs.writeFileSync(path.join(dir, 'tracked.txt'), 'one\n')
      gitInit(dir)
      gitCommitAll(dir)
      fs.writeFileSync(path.join(dir, 'tracked.txt'), 'one\ntwo\n')

      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      await wsRows(page, REMOTE_WS_NAME).first().click()
      await expect(auxIcon(page, 'Workbench')).toHaveCount(1)
      await showBrowse(page)
      await page
        .locator(`${WORKBENCH.kindBar} .seg[aria-label="Files view"] button`)
        .filter({ hasText: 'Changes' })
        .click()

      const expand = page.locator('.wb-panel .cv-blk[data-path="tracked.txt"] .cv-exp:not(.cv-cmt)')
      await expect(expand).toBeVisible({ timeout: 30_000 })
      await expand.click()
      await expect(expand).toHaveAttribute('aria-pressed', 'true')

      fs.writeFileSync(path.join(dir, 'extra.txt'), 'new\n')
      await runIn(page, centerTerm(page), TURN_LONGER_THAN_ONE_MIRROR_PULL)
      await expect(page.locator('.wb-panel .cv-row[data-path="extra.txt"]')).toBeVisible({
        timeout: 90_000
      })
      await expect(expand).toHaveAttribute('aria-pressed', 'true')

      await page.locator('.wb-bar .icobtn[aria-label="Reload"]').click()
      await expect(expand).toHaveAttribute('aria-pressed', 'false', { timeout: 20_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-28b: ✎ comment on words in a remote rendered Markdown file reaches claude on the machine as a paste naming the path inside the workspace and the line of the machine’s file, the note typed after it, unsent until the person presses Enter', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      writePlan(dir)
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const row = wsRows(page, REMOTE_WS_NAME).first()
      await row.click()
      const tabId = await row.getAttribute('data-tab-id')
      await expect.poll(() => boundSessionId(page, tabId), { timeout: 60_000 }).toBeTruthy()
      const transcript = transcriptFile(
        machineHome(env),
        dir,
        (await boundSessionId(page, tabId)) ?? ''
      )
      await openInBrowse(page, `${remoteKey(env)}/${PLAN_REL}`)

      const note = 'E-RW-28b make it 5 tries'
      await commentOnPlan(page, note)
      await expectOnePromptFromThePassage(() => claudePrompts(transcript), note)
    } finally {
      await quitAndClose(app)
    }
  })

  test('a remote Browse row’s @ Inject into terminal reaches claude on the machine as @ and the path inside the workspace, and the words typed after it go with it as one message', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      writePlan(dir)
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const row = wsRows(page, REMOTE_WS_NAME).first()
      await row.click()
      const tabId = await row.getAttribute('data-tab-id')
      await expect.poll(() => boundSessionId(page, tabId), { timeout: 60_000 }).toBeTruthy()
      const transcript = transcriptFile(
        machineHome(env),
        dir,
        (await boundSessionId(page, tabId)) ?? ''
      )

      const words = 'claude on the machine summarize this file'
      await mentionPlanThenAsk(page, `${remoteKey(env)}/${PLAN_REL}`, words)
      await expectOnePromptFromTheMention(() => claudePrompts(transcript), words)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-28: ✎ comment on a remote Changes hunk reaches claude on the machine through ssh and tmux as a paste with the note typed after it, unsent until the person presses Enter', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      fs.writeFileSync(path.join(dir, '.gitignore'), 'NOTES.md\n')
      fs.writeFileSync(path.join(dir, 'tracked.txt'), 'one\n')
      gitInit(dir)
      gitCommitAll(dir)
      fs.writeFileSync(path.join(dir, 'tracked.txt'), 'one\ntwo\n')

      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const row = wsRows(page, REMOTE_WS_NAME).first()
      await row.click()
      const tabId = await row.getAttribute('data-tab-id')
      await expect.poll(() => boundSessionId(page, tabId), { timeout: 60_000 }).toBeTruthy()
      const transcript = transcriptFile(
        machineHome(env),
        dir,
        (await boundSessionId(page, tabId)) ?? ''
      )
      await showBrowse(page)
      await page
        .locator(`${WORKBENCH.kindBar} .seg[aria-label="Files view"] button`)
        .filter({ hasText: 'Changes' })
        .click()
      await expect(page.locator('.wb-panel .cv-blk[data-path="tracked.txt"] .cv-cmt')).toBeVisible({
        timeout: 30_000
      })

      const note = 'E-RW-28 say why two'
      const head = await commentOnFirstHunk(page, 'tracked.txt', note)
      await expectOnePromptFromTheComment(() => claudePrompts(transcript), head, note)
    } finally {
      await quitAndClose(app)
    }
  })

  test('BP-07: an element picked in a remote session’s web tab reaches claude on the machine as one unsent paste, its picture copied to the machine and named by the machine’s own path', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const server = await startEchoServer()
    env.extraArgs.push(hostResolverSwitch([PAGE_HOST_THAT_IS_NOT_THE_MAC]))
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const row = wsRows(page, REMOTE_WS_NAME).first()
      await row.click()
      const tabId = await row.getAttribute('data-tab-id')
      await expect.poll(() => boundSessionId(page, tabId), { timeout: 60_000 }).toBeTruthy()
      const transcript = transcriptFile(
        machineHome(env),
        dir,
        (await boundSessionId(page, tabId)) ?? ''
      )
      const guest = await openPickPage(
        app,
        page,
        server.page('/pick', PICK_PAGE).replace('127.0.0.1', PAGE_HOST_THAT_IS_NOT_THE_MAC)
      )

      await pickIntoSession(page, guest, '#buy', ' BP-07 remote')
      const fromPick = (): string[] => claudePrompts(transcript).filter((p) => p.includes('BP-07'))
      await expect.poll(fromPick, { timeout: 90_000 }).toHaveLength(1)
      const [prompt] = fromPick()
      expect(prompt).toContain(`Element: ${PICKED_LABEL}`)
      const picture = picturePath(prompt)
      const picks = fs.realpathSync(path.join(machineHome(env), '.koloft', 'element-picks'))
      expect(path.dirname(picture)).toBe(picks)
      expect(isPng(picture)).toBe(true)
      expect(fs.existsSync(path.join(env.userData, 'element-picks'))).toBe(false)
    } finally {
      await quitAndClose(app)
      await server.close()
    }
  })

  test('BP-10: a picture that cannot be copied to the machine says so in a toast, and the pick still reaches claude there, without the picture', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const server = await startEchoServer()
    env.extraArgs.push(hostResolverSwitch([PAGE_HOST_THAT_IS_NOT_THE_MAC]))
    const { app, page } = await launchWithRemote(env)
    try {
      fs.mkdirSync(path.join(machineHome(env), '.koloft'), { recursive: true })
      fs.writeFileSync(path.join(machineHome(env), '.koloft', 'element-picks'), 'not a folder')
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const row = wsRows(page, REMOTE_WS_NAME).first()
      await row.click()
      const tabId = await row.getAttribute('data-tab-id')
      await expect.poll(() => boundSessionId(page, tabId), { timeout: 60_000 }).toBeTruthy()
      const transcript = transcriptFile(
        machineHome(env),
        remoteDir(env),
        (await boundSessionId(page, tabId)) ?? ''
      )
      const guest = await openPickPage(
        app,
        page,
        server.page('/pick', PICK_PAGE).replace('127.0.0.1', PAGE_HOST_THAT_IS_NOT_THE_MAC)
      )

      await startPick(page)
      await clickPicked(page, guest, '#buy')
      await expect(page.locator('.toast')).toContainText(
        `The picture of the element could not be copied to ${REMOTE_HOST}:`,
        { timeout: 30_000 }
      )
      await typeAfterThePick(page, ' BP-10 remote')
      const fromPick = (): string[] => claudePrompts(transcript).filter((p) => p.includes('BP-10'))
      await expect.poll(fromPick, { timeout: 90_000 }).toHaveLength(1)
      const [prompt] = fromPick()
      expect(prompt).toContain(`Element: ${PICKED_LABEL}`)
      expect(picturePath(prompt)).toBe('')
    } finally {
      await quitAndClose(app)
      await server.close()
    }
  })

  test('E-RW-29: the branch button on a remote session commits and pushes on the machine, while gh runs on this Mac and its failing checks reach claude on the machine as one unsent paste', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installFakeGh(env, { checks: ONE_FAILING_OF_FIVE, failedLog: FAILED_LOG })
    setGithubFixture(env, {
      [remoteKey(env)]: { owner: 'acme', repo: 'widgets', branch: 'feature/login', pr: 265 }
    })
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      const origin = path.join(machineHome(env), 'widgets-origin.git')
      writeGitIdentity(machineHome(env))
      fs.writeFileSync(path.join(dir, '.gitignore'), 'NOTES.md\n')
      gitInit(dir)
      execFileSync('git', ['init', '-q', '--bare', origin])
      execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: dir })
      execFileSync('git', ['switch', '-q', '-c', 'feature/login'], { cwd: dir })

      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const row = wsRows(page, REMOTE_WS_NAME).first()
      await row.click()
      const tabId = await row.getAttribute('data-tab-id')
      await expect.poll(() => boundSessionId(page, tabId), { timeout: 60_000 }).toBeTruthy()
      const transcript = transcriptFile(
        machineHome(env),
        dir,
        (await boundSessionId(page, tabId)) ?? ''
      )
      await expect(page.locator('.wb-gh .ci')).toHaveClass(/\bfail\b/, { timeout: 30_000 })

      fs.writeFileSync(path.join(dir, 'rw29.txt'), 'new\n')
      await expect(page.locator('.wb-git')).toHaveText('feature/login')
      await page.locator('.wb-git').click()
      await page.locator('.wb-gitmenu .mi', { hasText: 'Commit…' }).click()
      const dialog = page.locator('.modal', { hasText: 'Commit changes' })
      await dialog.getByLabel('Commit message').fill('E-RW-29 commit on the machine')
      await dialog.getByLabel('Commit message').press('Enter')
      await expect(dialog).toHaveCount(0, { timeout: 60_000 })
      const git = (cwd: string, ...args: string[]): string =>
        execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
      expect(git(dir, 'log', '-1', '--format=%s')).toBe('E-RW-29 commit on the machine')
      expect(git(dir, 'show', '--name-only', '--format=', 'HEAD')).toContain('rw29.txt')

      await page.locator('.wb-git').click()
      await page.locator('.wb-gitmenu .mi', { hasText: 'Push' }).click()
      await expect
        .poll(
          () => git(origin, 'for-each-ref', '--format=%(objectname)', 'refs/heads/feature/login'),
          { timeout: 60_000 }
        )
        .toBe(git(dir, 'rev-parse', 'HEAD'))

      await sendFailingChecks(page)
      await expectOnePromptFromTheChecks(() => claudePrompts(transcript))
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0030 CODEX§16
  test('E-RW-30: with no Claude account, a remote workspace’s empty panel shuts "New Claude session" under a line that says why, while Codex, whose account is there, stays open in its agent list', async ({
    env
  }) => {
    test.setTimeout(120_000)
    installCodex(env)
    seedNoClaudeAccountButStillSetUp(env)
    const layoutFile = path.join(env.userData, 'layout.json')
    const layout = JSON.parse(fs.readFileSync(layoutFile, 'utf8')) as Record<string, unknown>
    fs.writeFileSync(
      layoutFile,
      JSON.stringify({ ...layout, workspaces: [{ path: remoteKey(env) }] })
    )
    const { app, page } = await launchWithRemote(env)
    try {
      const empty = page.locator('.w-empty')
      await expect(empty.locator('.big')).toHaveText(REMOTE_WS_NAME, { timeout: 20_000 })
      await expect(empty.getByRole('button', { name: /New Claude session/ })).toBeDisabled()
      await expect(empty.locator('.field-hint.bad')).toHaveText(
        /^No Claude account yet — add one in Settings ▸ Accounts\.$/
      )
      await empty.getByRole('button', { name: 'Pick an agent' }).click()
      await expect(agentRow(page, 'Codex')).not.toHaveAttribute('aria-disabled', 'true')
      await expect(agentRow(page, 'Codex')).not.toContainText(/Local only|Unavailable|No account/)
      await snap(page, 'E-RW-30')
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-43: with no claude on this Mac, a remote workspace’s menu still offers "New Claude session" and starts claude on the machine, while a local workspace’s menu starts Codex first and shows "New Claude session" shut', async ({
    env
  }) => {
    test.setTimeout(180_000)
    installCodex(env)
    env.launchEnv.KOLOFT_TEST_CLAUDE_PROBE = 'missing'
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)

      const localMenu = await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      const localItems = await menuItemTexts(page)
      expect(localItems.filter((t) => t.startsWith('New ') && t.includes(' session'))).toEqual([
        'New Codex session⌘N',
        'New Claude session'
      ])
      await expect(localMenu.locator('.mi', { hasText: 'New Claude session' })).toHaveClass(
        /\bdisabled\b/
      )
      await page.keyboard.press('Escape')

      const menu = await openMenu(page, page.locator('.ws-head', { hasText: REMOTE_WS_NAME }))
      const remoteItems = await menuItemTexts(page)
      expect(remoteItems.filter((t) => t.startsWith('New ') && t.includes(' session'))).toEqual([
        'New Claude session⌘N',
        'New Codex session'
      ])
      await menu.locator('.mi', { hasText: 'New Claude session' }).click()

      const [first] = await waitForCalls(env, 1)
      expect(first.cwd).toBe(remoteDir(env))
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveCount(1)
      expect(codexCalls(env)).toHaveLength(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('with no claude on this Mac and no Claude account, a remote workspace’s menu offers no Claude Code session, only Codex, which this Mac has with an account', async ({
    env
  }) => {
    test.setTimeout(180_000)
    installCodex(env)
    seedNoClaudeAccountButStillSetUp(env)
    env.launchEnv.KOLOFT_TEST_CLAUDE_PROBE = 'missing'
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await openMenu(page, page.locator('.ws-head', { hasText: REMOTE_WS_NAME }))
      const remoteItems = await menuItemTexts(page)
      expect(remoteItems.filter((t) => t.startsWith('New ') && t.includes('session'))).toEqual([
        'New session⌘N'
      ])
      expect(remoteItems.some((t) => t.includes('Claude'))).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-03: remote menus drop the local-only items, keep Scheduled jobs, and Copy path gives machine:/path', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })

      await openMenu(page, page.locator('.ws-head', { hasText: REMOTE_WS_NAME }))
      const wsItems = await menuItemTexts(page)
      expect(wsItems.join(' | ')).toContain('Scheduled jobs')
      expect(wsItems.join(' | ')).not.toContain('New worktree session')
      expect(wsItems.some((t) => t.startsWith('New session'))).toBe(true)
      expect(wsItems.some((t) => t.startsWith('Restore session'))).toBe(true)
      await page.keyboard.press('Escape')

      await expect(
        page
          .locator('.ws', { has: page.locator('.ws-head', { hasText: REMOTE_WS_NAME }) })
          .locator('[aria-label="Scheduled jobs"]')
      ).toHaveCount(0)

      await catchClipboardWrites(page)
      await openMenu(page, wsRows(page, REMOTE_WS_NAME).first())
      const rowItems = await menuItemTexts(page)
      expect(rowItems.join(' | ')).not.toContain('Reveal in Finder')
      expect(rowItems.some((t) => t.startsWith('Copy path'))).toBe(true)
      await page.locator('.menu .mi', { hasText: 'Copy path' }).click()
      await expect.poll(() => copiedText(page)).toBe(`${REMOTE_HOST}:${remoteDir(env)}`)
    } finally {
      await quitAndClose(app)
    }
  })

  const catchClipboardWrites = (page: Page): Promise<void> =>
    page.evaluate(() => {
      const g = window as unknown as { __copied?: string }
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: (t: string) => {
            g.__copied = t
            return Promise.resolve()
          }
        }
      })
    })

  const copiedText = (page: Page): Promise<string | undefined> =>
    page.evaluate(() => (window as unknown as { __copied?: string }).__copied)

  for (const agent of OTHER_AGENTS_ON_THE_MACHINE) {
    test(`Copy path on a ${agent.label} session row on the machine gives machine:/path, as on a Claude Code row`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      agent.install(env)
      seedSettings(env, { hintsOff: true })
      const { app, page } = await launchWithRemote(env)
      try {
        await addRemoteWorkspace(page, env)
        await newSessionInWith(page, REMOTE_WS_NAME, agent.label)
        await agent.bound?.(page)
        const row = wsRows(page, REMOTE_WS_NAME).first()
        await expect(row).toHaveClass(/st-waiting/, { timeout: 60_000 })

        await catchClipboardWrites(page)
        await openMenu(page, row)
        await page.locator('.menu .mi', { hasText: 'Copy path' }).click()
        await expect.poll(() => copiedText(page)).toBe(`${REMOTE_HOST}:${remoteDir(env)}`)
      } finally {
        await quitAndClose(app)
      }
    })
  }

  // CC§2
  test('E-RW-18: a workspace pinned through a symlink lights up from the mirror under the path the machine resolved', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const real = remoteDir(env)
    const link = path.join(path.dirname(real), 'proj-link')
    const linkKey = `ssh://${REMOTE_HOST}${link}`

    const { app, page } = await launchWithRemote(env)
    try {
      fs.symlinkSync(real, link)
      expect(await page.evaluate((p) => window.api.workspace.add(p), linkKey)).toEqual({
        code: 'added',
        path: linkKey
      })
      await startSessionIn(page, 'proj-link', { remote: true })

      const rows = wsRows(page, 'proj-link')
      await expect(rows).toHaveCount(1)
      await expect(rows.first()).toContainText(FAKE_SESSION_TITLE, { timeout: 60_000 })

      const [first] = await waitForCalls(env, 1)
      expect(first.cwd).toBe(real)
      const mirror = path.join(env.userData, 'remote', REMOTE_HOST, 'projects')
      await expect
        .poll(
          () =>
            fs.existsSync(path.join(mirror, encodeCwd(real)))
              ? fs.readdirSync(path.join(mirror, encodeCwd(real)))
              : [],
          { timeout: 60_000 }
        )
        .toContain(`${first.sessionId}.jsonl`)
      expect(fs.existsSync(path.join(mirror, encodeCwd(link)))).toBe(false)
      await page.waitForTimeout(LAYOUT_SAVE_DEBOUNCE_SETTLE_MS)
    } finally {
      await quitAndClose(app)
    }

    const app2 = await launchApp(env)
    try {
      const page2 = await app2.firstWindow()
      await page2.waitForLoadState('domcontentloaded')
      await waitBooted(page2)
      await expect(wsRows(page2, 'proj-link').first()).toContainText(FAKE_SESSION_TITLE, {
        timeout: 60_000
      })
    } finally {
      await quitAndClose(app2)
    }
  })

  test('E-RW-22: in a remote markdown file, a relative link and a path:line both open the file on the machine', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'src', 'a.ts'), 'export const a = 1\n')
      fs.writeFileSync(path.join(dir, 'src', 'b.ts'), 'export const b = 2\n')
      fs.writeFileSync(
        path.join(dir, 'doc.md'),
        '# Doc\n\n[open a](src/a.ts)\n\nSee src/b.ts:1 here.\n'
      )

      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      await wsRows(page, REMOTE_WS_NAME).first().click()

      const doc = `${remoteKey(env)}/doc.md`
      const title = page.locator(WORKBENCH.readingTitle)
      const body = page.locator(`${WORKBENCH.readingBody} .md-body`)

      await openInBrowse(page, doc)
      await body.locator('a', { hasText: 'open a' }).click({ timeout: 30_000 })
      await expect(title).toContainText('a.ts', { timeout: 30_000 })

      await showBrowse(page)
      await browseRow(page, doc).click()
      await body.locator('a.md-fileref', { hasText: 'src/b.ts:1' }).click({ timeout: 30_000 })
      await expect(title).toContainText('b.ts', { timeout: 30_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-25: a page on the machine opens as a web page in a web tab, with the stylesheet and picture next to it, from a Browse row and from a markdown link, whose Back to source returns to Browse and to that markdown file', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      const machinePage = (title: string): string =>
        `<!doctype html><title>${title}</title><link rel="stylesheet" href="style.css">` +
        '<h1>on the machine</h1><img id="pic" src="img/pic.png">\n'
      fs.writeFileSync(path.join(dir, 'page.html'), machinePage('from Browse'))
      fs.writeFileSync(path.join(dir, 'linked.html'), machinePage('from a link'))
      fs.writeFileSync(path.join(dir, 'style.css'), 'h1 { color: rgb(1, 2, 3); }\n')
      fs.mkdirSync(path.join(dir, 'img'))
      fs.writeFileSync(path.join(dir, 'img', 'pic.png'), Buffer.from(PNG_1X1, 'base64'))
      fs.writeFileSync(path.join(dir, 'doc.md'), '# Doc\n\n[the page](linked.html)\n')

      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      await wsRows(page, REMOTE_WS_NAME).first().click()

      const shownWhole = async (name: string): Promise<void> => {
        const guest = await guestByUrl(app, new RegExp(`^koloft-machine://.*/${name}$`), {
          timeout: 30_000
        })
        await expect
          .poll(() =>
            guest.evaluate(() => [
              getComputedStyle(document.querySelector('h1')!).color,
              (document.getElementById('pic') as HTMLImageElement).naturalWidth
            ])
          )
          .toEqual(['rgb(1, 2, 3)', 1])
      }

      await openInBrowse(page, `${remoteKey(env)}/page.html`)
      await expect(wbActiveTab(page)).toContainText('from Browse', { timeout: 30_000 })
      await shownWhole('page.html')

      await showBrowse(page)
      await browseRow(page, `${remoteKey(env)}/doc.md`).click()
      await expect(page.locator(WORKBENCH.readingTitle)).toContainText('doc.md', {
        timeout: 30_000
      })
      await page
        .locator(`${WORKBENCH.readingBody} .md-body a`, { hasText: 'the page' })
        .click({ timeout: 30_000 })
      await expect(wbActiveTab(page)).toContainText('from a link', { timeout: 30_000 })
      await shownWhole('linked.html')
      const linkedTab = (await wbActiveTab(page).getAttribute('data-wb-tab-id')) ?? ''
      expect(linkedTab).not.toBe('')

      await showBrowse(page)
      await browseRow(page, `${remoteKey(env)}/style.css`).click()
      await expect(page.locator(WORKBENCH.readingTitle)).toContainText('style.css', {
        timeout: 30_000
      })
      await page.locator(`${WORKBENCH.tab}[data-wb-tab-id="${linkedTab}"]`).click()
      await expect(wbActiveTab(page)).toContainText('from a link', { timeout: 30_000 })
      await page.locator('.wb-panel .wb-backlink button').click({ timeout: 30_000 })
      await expect(page.locator(WORKBENCH.tabFiles)).toHaveClass(/\bon\b/, { timeout: 20_000 })
      await expect(page.locator('.wb-panel .fv')).toHaveAttribute('data-view', 'browse')
      await expect(page.locator(WORKBENCH.readingTitle)).toContainText('doc.md', {
        timeout: 30_000
      })
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-57: a picture on the machine shows in the Workbench — inside a markdown file there, opened on its own, and zoomed until another file opens in the reading area — read from the machine over ssh', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      const pic = path.join(dir, 'img', 'pic.png')
      fs.mkdirSync(path.dirname(pic))
      fs.writeFileSync(pic, Buffer.from(PNG_1X1, 'base64'))
      fs.writeFileSync(path.join(dir, 'doc.md'), '# Doc\n\n![pic](img/pic.png)\n')

      await openRemoteSessionWorkbench(page, env)

      const shown = (img: Locator): Promise<void> =>
        expect
          .poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth), {
            timeout: 30_000
          })
          .toBe(1)

      await openInBrowse(page, `${remoteKey(env)}/doc.md`)
      await shown(artifactBody(page).locator('.md-body img'))

      await openInBrowse(page, `${remoteKey(env)}/img/pic.png`)
      const own = artifactBody(page).locator('.img-wrap img')
      await shown(own)
      await own.click()
      const zoomed = page.locator('.wb-panel .wb-zoom')
      await shown(zoomed.locator('img'))

      await browseRow(page, `${remoteKey(env)}/doc.md`).click()
      await expect(page.locator(WORKBENCH.readingTitle)).toContainText('doc.md', {
        timeout: 30_000
      })
      await shown(artifactBody(page).locator('.md-body img'))
      await expect(zoomed).toHaveCount(0)

      expect(sshCommands(env, 'end').some((c) => c.includes(pic))).toBe(true)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-58: a PDF on the machine opens in the Workbench, read from the machine, and a machine with no workspace here is never reached for one', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      fs.writeFileSync(path.join(remoteDir(env), 'tiny.pdf'), '%PDF-1.4\n%%EOF\n')

      await openRemoteSessionWorkbench(page, env)
      await openInBrowse(page, `${remoteKey(env)}/tiny.pdf`)

      const viewer = await guestByUrl(app, /^koloft-file:\/\/m[0-9a-f]+\/.*\/tiny\.pdf(?:\?|$)/, {
        timeout: 30_000
      })
      expect(
        await viewer.evaluate(() =>
          fetch(location.href).then((r) => [r.status, r.headers.get('content-type')])
        )
      ).toEqual([200, 'application/pdf'])

      const elsewhere = 'not-a-workspace-machine'
      const onElsewhere = viewer
        .url()
        .replace(
          /^koloft-file:\/\/m[0-9a-f]+/,
          `koloft-file://m${Buffer.from(elsewhere).toString('hex')}`
        )
      const loadEnds = await page.evaluate(
        (u) =>
          new Promise<string>((done) => {
            const img = new Image()
            img.onload = () => done('loaded')
            img.onerror = () => done('refused')
            img.src = u
          }),
        onElsewhere
      )
      expect(loadEnds).toBe('refused')
      expect(sshCalls(env).some((c) => c.argv.includes(REMOTE_HOST))).toBe(true)
      expect(sshCalls(env).some((c) => c.argv.includes(elsewhere))).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-65: a picture on the machine that cannot be shown says why in the reading area, as a text file does — too large, the machine out of reach, or gone with Close tab — never a broken picture, and Reload shows it again once the machine answers', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      const pic = path.join(dir, 'pic.png')
      fs.writeFileSync(pic, Buffer.from(PNG_1X1, 'base64'))
      writeTooLargeToPreview(path.join(dir, 'big.png'), Buffer.from(PNG_1X1, 'base64'))
      await openRemoteSessionWorkbench(page, env)

      const picture = page.locator(`${WORKBENCH.readingBody} .img-wrap img`)
      const why = page.locator(WORKBENCH.readingState)
      const reload = page.locator(WORKBENCH.readingReload)
      const pictureShown = (): Promise<void> =>
        expect
          .poll(() => picture.evaluate((el) => (el as HTMLImageElement).naturalWidth), {
            timeout: 30_000
          })
          .toBe(1)

      await openInBrowse(page, `${remoteKey(env)}/big.png`)
      await expect(why).toHaveText('File too large to preview.', { timeout: 30_000 })
      await expect(picture).toHaveCount(0)

      await openInBrowse(page, `${remoteKey(env)}/pic.png`)
      await expect(page.locator(WORKBENCH.readingTitle)).toContainText('pic.png', {
        timeout: 30_000
      })
      await pictureShown()
      await expect(why).toHaveCount(0)

      breakConnection(env)
      await reload.click()
      await expect(why).toHaveText(COULD_NOT_REACH_THE_MACHINE, { timeout: 30_000 })
      await expect(picture).toHaveCount(0)

      healConnection(env)
      await reload.click()
      await pictureShown()
      await expect(why).toHaveCount(0)

      fs.rmSync(pic)
      await reload.click()
      await expect(why).toContainText('This file no longer exists.', { timeout: 30_000 })
      await expect(picture).toHaveCount(0)
      await why.getByRole('button', { name: 'Close tab' }).click()
      await expect(page.locator(`${WORKBENCH.panel} .fv-read .fv-empty`)).toBeVisible()
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-66: a PDF on the machine that cannot be shown says why in the reading area in place of the PDF view — too large, the machine out of reach on its first open, or gone with Close tab — and Reload shows it once the machine answers', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      const pdf = path.join(dir, 'tiny.pdf')
      const aPdf = '%PDF-1.4\n%%EOF\n'
      fs.writeFileSync(pdf, aPdf)
      writeTooLargeToPreview(path.join(dir, 'big.pdf'), aPdf)
      await openRemoteSessionWorkbench(page, env)

      const pdfView = page.locator(`${WORKBENCH.readingBody} webview`)
      const why = page.locator(WORKBENCH.readingState)
      const reload = page.locator(WORKBENCH.readingReload)

      await openInBrowse(page, `${remoteKey(env)}/big.pdf`)
      await expect(why).toHaveText('File too large to preview.', { timeout: 30_000 })
      await expect(pdfView).toHaveCount(0)

      breakConnection(env)
      await openInBrowse(page, `${remoteKey(env)}/tiny.pdf`)
      await expect(page.locator(WORKBENCH.readingTitle)).toContainText('tiny.pdf', {
        timeout: 30_000
      })
      await expect(why).toHaveText(COULD_NOT_REACH_THE_MACHINE, { timeout: 30_000 })
      await expect(pdfView).toHaveCount(0)

      healConnection(env)
      await reload.click()
      await expect(pdfView).toHaveCount(1, { timeout: 30_000 })
      const viewer = await guestByUrl(app, /^koloft-file:\/\/m[0-9a-f]+\/.*\/tiny\.pdf(?:\?|$)/, {
        timeout: 30_000
      })
      expect(
        await viewer.evaluate(() =>
          fetch(location.href).then((r) => [r.status, r.headers.get('content-type')])
        )
      ).toEqual([200, 'application/pdf'])
      await expect(why).toHaveCount(0)

      fs.rmSync(pdf)
      await reload.click()
      await expect(why).toContainText('This file no longer exists.', { timeout: 30_000 })
      await expect(why.getByRole('button', { name: 'Close tab' })).toBeVisible()
      await expect(pdfView).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-68: a text or Markdown file on the machine first opened while the machine is out of reach says so in the reading area, with no Close tab, and Reload shows it once the machine answers; once read it keeps its text through a drop, until another file is opened and it is opened again, and only a file deleted there says it no longer exists', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      const plan = path.join(dir, 'plan.md')
      fs.writeFileSync(path.join(dir, 'notes.txt'), 'words of the notes\n')
      fs.writeFileSync(plan, 'words of the plan\n')
      await openRemoteSessionWorkbench(page, env)

      const body = page.locator(WORKBENCH.readingBody)
      const why = page.locator(WORKBENCH.readingState)
      const reload = page.locator(WORKBENCH.readingReload)

      await showBrowse(page)
      await expect(browseRow(page, `${remoteKey(env)}/plan.md`)).toBeVisible({ timeout: 30_000 })

      breakConnection(env)
      for (const name of ['notes.txt', 'plan.md']) {
        await openInBrowse(page, `${remoteKey(env)}/${name}`)
        await expect(page.locator(WORKBENCH.readingTitle)).toContainText(name, { timeout: 30_000 })
        await expect(why).toHaveText(COULD_NOT_REACH_THE_MACHINE, { timeout: 30_000 })
        await expect(why.getByRole('button', { name: 'Close tab' })).toHaveCount(0)
      }

      healConnection(env)
      await reload.click()
      await expect(body).toContainText('words of the plan', { timeout: 30_000 })
      await expect(why).toHaveCount(0)

      breakConnection(env)
      await afterAReadThatCannotReach(page, env, plan, () => reload.click())
      await expect(body).toContainText('words of the plan')
      await expect(why).toHaveCount(0)

      await browseRow(page, `${remoteKey(env)}/notes.txt`).click()
      await expect(why).toHaveText(COULD_NOT_REACH_THE_MACHINE, { timeout: 30_000 })
      await afterAReadThatCannotReach(page, env, plan, () =>
        browseRow(page, `${remoteKey(env)}/plan.md`).click()
      )
      await expect(page.locator(WORKBENCH.readingTitle)).toContainText('plan.md')
      await expect(why).toHaveText(COULD_NOT_REACH_THE_MACHINE)
      await expect(why.getByRole('button', { name: 'Close tab' })).toHaveCount(0)

      healConnection(env)
      await reload.click()
      await expect(body).toContainText('words of the plan', { timeout: 30_000 })
      await expect(why).toHaveCount(0)

      fs.rmSync(plan)
      await reload.click()
      await expect(why).toContainText('This file no longer exists.', { timeout: 30_000 })
      await expect(why.getByRole('button', { name: 'Close tab' })).toBeVisible()
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-69: the Source view of a file in remote Changes says the machine is out of reach when it is first shown during a drop, keeps the text it already read, shows the rest on Reload once the machine answers, and says a file no longer exists only when it was deleted there', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      const edited = path.join(dir, 'edited.txt')
      fs.writeFileSync(edited, 'one\n')
      gitInit(dir)
      gitCommitAll(dir)
      fs.writeFileSync(edited, 'one\nwords of the edited file\n')
      fs.writeFileSync(path.join(dir, 'new.txt'), 'words of the new file\n')
      await openRemoteSessionWorkbench(page, env)
      await showChanges(page)

      const block = (rel: string): Locator =>
        page.locator(`${WORKBENCH.panel} .cv-blk[data-path="${rel}"]`)
      const source = (rel: string): Locator => block(rel).locator('.cv-src')
      const why = (rel: string): Locator => block(rel).locator('.cv-note')
      const showSource = (rel: string): Promise<void> =>
        block(rel)
          .locator('.seg[aria-label="Block view"] button', { hasText: 'Source' })
          .click({ timeout: 30_000 })
      const reload = page.locator(WORKBENCH.reload)

      await expect(block('new.txt')).toBeVisible({ timeout: 30_000 })
      await showSource('edited.txt')
      await expect(source('edited.txt')).toContainText('words of the edited file', {
        timeout: 30_000
      })

      breakConnection(env)
      await showSource('new.txt')
      await expect(why('new.txt')).toHaveText(COULD_NOT_REACH_THE_MACHINE, { timeout: 30_000 })

      await afterAReadThatCannotReach(page, env, edited, () => reload.click())
      await expect(source('edited.txt')).toContainText('words of the edited file')
      await expect(why('edited.txt')).toHaveCount(0)

      healConnection(env)
      await reload.click()
      await expect(source('new.txt')).toContainText('words of the new file', { timeout: 30_000 })

      fs.rmSync(edited)
      await reload.click()
      await expect(why('edited.txt')).toHaveText('This file no longer exists.', {
        timeout: 30_000
      })
    } finally {
      await quitAndClose(app)
    }
  })

  test("E-RW-50: a page on the machine cannot read the machine's other files, and a web page cannot load them, not even from inside a page on the machine", async ({
    env
  }) => {
    test.setTimeout(300_000)
    const server = await startEchoServer()
    env.extraArgs.push(hostResolverSwitch([PAGE_HOST_THAT_IS_NOT_THE_MAC]))
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      fs.writeFileSync(path.join(dir, 'secret.js'), 'window.leaked = "the secret"\n')
      const secretUrl = machinePageUrl(REMOTE_HOST, path.join(dir, 'secret.js'))
      const webPage = server
        .page(
          '/pulls-a-machine-script',
          `<title>web page</title><body><script src="${secretUrl}" onload="document.body.dataset.script = 'loaded'" ` +
            `onerror="document.body.dataset.script = 'refused'"></script>`
        )
        .replace('127.0.0.1', PAGE_HOST_THAT_IS_NOT_THE_MAC)
      fs.writeFileSync(
        path.join(dir, 'reader.html'),
        '<!doctype html><title>reader</title><iframe id="f" src="secret.js"></iframe>' +
          `<iframe src="${webPage}"></iframe><script>` +
          'fetch("secret.js").then(() => { document.body.dataset.fetch = "read" }, ' +
          '() => { document.body.dataset.fetch = "blocked" })</script>\n'
      )
      const pulledBy = async (frame: Frame): Promise<void> => {
        await expect
          .poll(() => frame.evaluate(() => document.body?.dataset.script ?? ''), {
            timeout: 30_000
          })
          .toBe('refused')
        expect(await frame.evaluate(() => (window as { leaked?: string }).leaked)).toBeUndefined()
      }

      await openRemoteSessionWorkbench(page, env)
      await openInBrowse(page, `${remoteKey(env)}/reader.html`)
      const reader = await guestByUrl(app, /^koloft-machine:\/\/.*\/reader\.html$/, {
        timeout: 30_000
      })
      await expect
        .poll(() => reader.evaluate(() => document.body.dataset.fetch ?? ''), { timeout: 30_000 })
        .toBe('blocked')
      const secretFrame = (): Frame | undefined =>
        reader.frames().find((f) => f.url().endsWith('/secret.js'))
      await expect
        .poll(async () => (await secretFrame()?.evaluate(() => document.body.innerText)) ?? '', {
          timeout: 30_000
        })
        .toContain('the secret')
      expect(
        await reader.evaluate(
          () => (document.getElementById('f') as HTMLIFrameElement).contentDocument
        )
      ).toBeNull()
      await expect
        .poll(() => reader.frames().some((f) => f.url().endsWith('/pulls-a-machine-script')), {
          timeout: 30_000
        })
        .toBe(true)
      await pulledBy(reader.frames().find((f) => f.url().endsWith('/pulls-a-machine-script'))!)

      await newWebTab(page)
      await typeInAddressBar(page, webPage)
      const web = await guestByUrl(app, '/pulls-a-machine-script', { timeout: 30_000 })
      await pulledBy(web.mainFrame())
    } finally {
      await quitAndClose(app)
      await server.close()
    }
  })

  test("a file name typed in a remote tab's address bar opens a page on the machine as a web page, and a path that climbs out of the session's folder searches instead", async ({
    env
  }) => {
    test.setTimeout(300_000)
    env.extraArgs.push(hostResolverSwitch(['duckduckgo.com']))
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      fs.writeFileSync(path.join(dir, 'page.html'), '<h1>typed on the machine</h1>\n')
      fs.writeFileSync(path.join(path.dirname(dir), 'outside.html'), '<h1>outside</h1>\n')

      await openRemoteSessionWorkbench(page, env)
      await newWebTab(page)
      await typeInAddressBar(page, 'page.html')
      const typed = await guestByUrl(app, /^koloft-machine:\/\/.*\/page\.html$/, {
        timeout: 30_000
      })
      await expect
        .poll(() => typed.evaluate(() => document.body.textContent ?? ''), { timeout: 30_000 })
        .toContain('typed on the machine')

      await newWebTab(page)
      await typeInAddressBar(page, '../outside.html')
      await expect
        .poll(() => addressValue(page), { timeout: 30_000 })
        .toMatch(/duckduckgo\.com\/\?q=.*outside\.html/)
      await expect(page.locator(WORKBENCH.tab, { hasText: 'outside.html' })).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })

  // CC§5
  test('E-RW-28: a remote turn that ends while its reported background work still runs shows the working lamp with ↻ until the work drains', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      expect(await addRemoteWorkspace(page, env)).toEqual({ code: 'added', path: remoteKey(env) })
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const row = wsRows(page, REMOTE_WS_NAME).first()
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 90_000 })
      fs.writeFileSync(path.join(machineHome(env), 'fake-claude-bg-ms'), '20000')
      await runIn(page, centerTerm(page), '/bg-reported')
      const running = oneStillRunning(row)
      await expect(running).toBeVisible({ timeout: 60_000 })
      await expect(row).toHaveClass(/\bst-working\b/)
      await expect(row).toHaveClass(/\bst-bg-run\b/)
      await expect(running).toHaveCount(0, { timeout: 90_000 })
      await expect(row).toHaveClass(/\bst-waiting\b/)
      await expect(row).not.toHaveClass(/\bst-bg-run\b/)
    } finally {
      await quitAndClose(app)
    }
  })

  // CC§8
  test('E-RW-64: a remote turn that ends while a background command it started still runs on the machine shows the working lamp with ↻ past the silence cap, until the command ends', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const SILENCE_CAP_MS = 4000
    const COMMAND_OUTLASTING_THE_WAIT_FOR_ITS_MARK_AND_THE_CAP_MS = 75_000
    env.launchEnv.KOLOFT_BG_SILENCE_MS = String(SILENCE_CAP_MS)
    const { app, page } = await launchWithRemote(env)
    try {
      expect(await addRemoteWorkspace(page, env)).toEqual({ code: 'added', path: remoteKey(env) })
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const row = wsRows(page, REMOTE_WS_NAME).first()
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 90_000 })
      fs.writeFileSync(
        path.join(machineHome(env), 'fake-claude-bg-ms'),
        String(COMMAND_OUTLASTING_THE_WAIT_FOR_ITS_MARK_AND_THE_CAP_MS)
      )
      await runIn(page, centerTerm(page), '/bg-shell')
      const running = oneStillRunning(row)
      await expect(running).toBeVisible({ timeout: 60_000 })
      const seenFrom = Date.now()
      while (Date.now() - seenFrom < SILENCE_CAP_MS * 3) {
        await expect(running).toBeVisible({ timeout: 1 })
        await expect(row).toHaveClass(/\bst-bg-run\b/, { timeout: 1 })
        await expect(row).toHaveClass(/\bst-working\b/, { timeout: 1 })
        await page.waitForTimeout(500)
      }
      await expect(running).toHaveCount(0, { timeout: 90_000 })
      await expect(row).toHaveClass(/\bst-waiting\b/)
      await expect(row).not.toHaveClass(/\bst-bg-run\b/)
    } finally {
      await quitAndClose(app)
    }
  })

  // CC§8
  test('a background command on the machine that sends its output to a file with exec, so that Koloft finds no process of it, shows the working lamp with ↻ past the silence cap, and as long again after a /clear and then a crash of Koloft, until Claude says in the new conversation, before its first turn, that it was stopped, as on a local tab', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const SILENCE_CAP_MS = 4_000
    const PAST_THE_CAP_AND_TWO_5S_HEARTBEATS_MS = 16_000
    const COMMAND_OUTLASTING_THE_CASE_MS = 240_000
    env.launchEnv.KOLOFT_BG_SILENCE_MS = String(SILENCE_CAP_MS)
    let { app, page } = await launchWithRemote(env)
    try {
      expect(await addRemoteWorkspace(page, env)).toEqual({ code: 'added', path: remoteKey(env) })
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const started = wsRows(page, REMOTE_WS_NAME).first()
      await expect(started).toHaveClass(/\bst-waiting\b/, { timeout: 90_000 })
      let row = page.locator(`.ws-tab[data-tab-id="${await started.getAttribute('data-tab-id')}"]`)
      fs.writeFileSync(
        path.join(machineHome(env), 'fake-claude-bg-ms'),
        String(COMMAND_OUTLASTING_THE_CASE_MS)
      )
      await runIn(page, centerTerm(page), '/bg-shell exec to a file')
      const running = (): Locator => oneStillRunning(row)
      await expect(running()).toBeVisible({ timeout: 60_000 })
      const expectItStaysRunningPastTheCap = async (): Promise<void> => {
        const seenFrom = Date.now()
        while (Date.now() - seenFrom < PAST_THE_CAP_AND_TWO_5S_HEARTBEATS_MS) {
          await expect(running()).toBeVisible({ timeout: 1 })
          await expect(row).toHaveClass(/\bst-working\b/, { timeout: 1 })
          await page.waitForTimeout(500)
        }
      }
      await expectItStaysRunningPastTheCap()
      await running().click()
      const card = page.locator('.tbu-pop.parked')
      await expect(card).toContainText(/command · exec sleep \d+ > run\.log 2>&1 · working/)
      await expect(card.getByRole('button', { name: /^Stop/ })).toHaveCount(0)
      await page.keyboard.press('Escape')

      const before = await sessionInRow(page, row)
      await runIn(page, centerTerm(page), '/clear')
      await untilTheRowHoldsANewSession(page, row, before, A_CLI_STEP_FINISHES_WITHIN_MS)
      await expectItStaysRunningPastTheCap()

      const theNewConversation = await sessionInRow(page, row)
      ;({ app, page } = await crashesAndOpensAgain(app, env))
      row = wsRows(page, REMOTE_WS_NAME).first()
      await expect(running()).toBeVisible({ timeout: 60_000 })
      expect(await sessionInRow(page, row)).toBe(theNewConversation)
      await expectItStaysRunningPastTheCap()

      await runIn(page, centerTerm(page), '/tasks x')
      await expect(running()).toHaveCount(0, { timeout: 60_000 })
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  test('a background command on the machine that only waits, quiet past the mark, holds the turn until Koloft tells the session once to check it, then is parked with how long it has been quiet, as on a local tab', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const QUIET_WINDOW_LONGER_THAN_HALF_THE_5S_HEARTBEAT_MS = 6_000
    const COMMAND_OUTLASTING_THE_CASE_MS = 240_000
    env.launchEnv.KOLOFT_SERVER_QUIET_MS = String(QUIET_WINDOW_LONGER_THAN_HALF_THE_5S_HEARTBEAT_MS)
    env.launchEnv.KOLOFT_ONLY_WAITS_MS = String(
      2 * QUIET_WINDOW_LONGER_THAN_HALF_THE_5S_HEARTBEAT_MS
    )
    const { app, page } = await launchWithRemote(env)
    try {
      expect(await addRemoteWorkspace(page, env)).toEqual({ code: 'added', path: remoteKey(env) })
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const row = wsRows(page, REMOTE_WS_NAME).first()
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 90_000 })
      fs.writeFileSync(
        path.join(machineHome(env), 'fake-claude-bg-ms'),
        String(COMMAND_OUTLASTING_THE_CASE_MS)
      )
      const peer = path.join(machineHome(env), 'fake-claude-peer.jsonl')
      const timesTold = (): number =>
        fs.existsSync(peer)
          ? fs.readFileSync(peer, 'utf8').split('These background commands').length - 1
          : 0
      await runIn(page, centerTerm(page), '/bg-shell')
      await expect(oneStillRunning(row)).toBeVisible({ timeout: 60_000 })
      await expect.poll(timesTold, { timeout: 90_000 }).toBe(1)
      const badge = row.locator('.ws-tab-parked')
      await expect(badge).toHaveText('⏸ 1', { timeout: 60_000 })
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      await badge.click()
      await expect(page.locator('.tbu-pop.parked')).toContainText('waiting · npm test · quiet <1m')
      await page.keyboard.press('Escape')
      expect(timesTold()).toBe(1)

      expect(pidsStillWritingTheBackgroundCommand(machineHome(env))).not.toBe('')
      await badge.click()
      await page.locator('.tbu-pop.parked').getByRole('button', { name: 'Stop npm test' }).click()
      await expect(badge).toHaveCount(0, { timeout: 60_000 })
      expect(pidsStillWritingTheBackgroundCommand(machineHome(env))).toBe('')
    } finally {
      await quitAndClose(app)
    }
  })

  // CC§8
  test('a wakeup Claude on the machine scheduled for itself (a /loop) shows on the row as its schedule and prompt, and goes once a turn-end lists none', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      expect(await addRemoteWorkspace(page, env)).toEqual({ code: 'added', path: remoteKey(env) })
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const row = wsRows(page, REMOTE_WS_NAME).first()
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 90_000 })
      await runIn(page, centerTerm(page), '/loop check the build')
      const badge = row.locator('.ws-tab-parked')
      await expect(badge).toHaveText('⏸ 1', { timeout: 60_000 })
      await badge.click()
      await expect(page.locator('.tbu-pop.parked')).toContainText(
        'monitor · Once (4 15 * * *): /loop check the build'
      )
      await page.keyboard.press('Escape')
      await runIn(page, centerTerm(page), '/loop-stop')
      await expect(badge).toHaveCount(0, { timeout: 60_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-27: when Claude Code moves a remote conversation to a new session id, the tab follows it at the next prompt: one live row under its title, bound to the new id, and ⌘W still ends its tmux session on the machine', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const rows = wsRows(page, REMOTE_WS_NAME)
      const tabId = await rows.first().getAttribute('data-tab-id')
      const boundOf = (): Promise<string | undefined> => boundSessionId(page, tabId)
      await expect.poll(boundOf, { timeout: 60_000 }).toBeTruthy()
      const before = await boundOf()
      const beforeTranscript = transcriptFile(machineHome(env), remoteDir(env), before ?? '')

      await runIn(page, centerTerm(page), '/move-to-background')
      const continuedIn = (): string | undefined => continuedInOf(beforeTranscript)
      await expect.poll(continuedIn, { timeout: 30_000 }).toBeTruthy()
      await goBackFromTheListToTheConversation(page)
      await runIn(page, centerTerm(page), 'go on after the move')
      await expect.poll(boundOf, { timeout: 60_000 }).toBe(continuedIn())
      await expect
        .poll(() => layoutOnDisk(env).members, { timeout: 30_000 })
        .toEqual([continuedIn()])
      await expect(rows).toHaveCount(1)
      await expect(rows.first()).not.toHaveClass(/\bcold\b/)
      await expect(rows.first()).toContainText(FAKE_SESSION_TITLE)

      await expect.poll(() => liveTmuxSessions(env), { timeout: 30_000 }).toHaveLength(1)
      await expect(rows.first()).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      await rows.first().click()
      await sendShortcut(app, 'shortcut:close-tab')
      await expect.poll(() => liveTmuxSessions(env), { timeout: 30_000 }).toEqual([])
    } finally {
      await quitAndClose(app)
    }
  })

  test('restarting a remote Claude Code session once no Claude account can be used says why, keeps the running claude, and starts no new claude on the machine', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const row = wsRows(page, REMOTE_WS_NAME).first()
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      await row.click()
      const launches = (await waitForCalls(env, 1)).length
      await page.evaluate(
        (name) => window.api.accounts.toggle(name, 'apikey', false),
        E2E_CLAUDE_ACCOUNT
      )
      await sendShortcut(app, 'shortcut:restart-session')
      await expect(page.locator('.toast-msg')).toHaveText(
        'No Claude account can be used — check Settings ▸ Accounts.',
        { timeout: 60_000 }
      )
      await expect(row).toHaveClass(/\bst-waiting\b/)
      await expect(row).not.toHaveClass(/\bcold\b/)
      expect(await waitForCalls(env, launches)).toHaveLength(launches)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-31: a file changed on the machine reloads by itself in the reading area, with no Reload pressed', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const doc = path.join(remoteDir(env), 'doc.md')
      fs.writeFileSync(doc, '# Doc\n\nfirst line\n')
      await openRemoteSessionWorkbench(page, env)

      await openInBrowse(page, `${remoteKey(env)}/doc.md`)
      const body = page.locator(`${WORKBENCH.readingBody} .md-body`)
      await expect(body).toContainText('first line', { timeout: 30_000 })

      await untilTheMachineHasStamped(env, doc)
      fs.writeFileSync(doc, '# Doc\n\nsecond line, written on the machine\n')
      await expect(body).toContainText('second line, written on the machine', { timeout: 30_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-32: the editor of a remote file with unsaved edits shows "Changed on disk" as soon as the machine changes the file, before any save', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const file = path.join(remoteDir(env), 'settings.env')
      fs.writeFileSync(file, 'KOLOFT_E2E_REMOTE_EDIT=1\n')
      await openRemoteSessionWorkbench(page, env)

      await showBrowse(page)
      const row = browseRow(page, `${remoteKey(env)}/settings.env`)
      await expect(row).toBeVisible({ timeout: 30_000 })
      await row.click({ button: 'right' })
      await rowMenu(page).getByText('Edit', { exact: true }).click()
      await editReady(page, 'KOLOFT_E2E_REMOTE_EDIT=1')
      await typeAtEnd(page, 'MINE=1')
      await expect(page.locator(EDIT.dirty)).toBeVisible()

      await untilTheMachineHasStamped(env, file)
      fs.writeFileSync(file, 'KOLOFT_E2E_REMOTE_EDIT=1\nTHEIRS=2\n')
      await expect(page.locator(EDIT.stale)).toContainText(EDIT.staleText, { timeout: 30_000 })
      expect(fs.readFileSync(file, 'utf8')).toBe('KOLOFT_E2E_REMOTE_EDIT=1\nTHEIRS=2\n')
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-33: a file made on the machine appears in Browse by itself, at the top and inside an open folder', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      const src = path.join(dir, 'src')
      fs.mkdirSync(src)
      fs.writeFileSync(path.join(src, 'a.ts'), 'export const a = 1\n')
      await openRemoteSessionWorkbench(page, env)

      await showBrowse(page)
      const srcRow = browseRow(page, `${remoteKey(env)}/src`)
      await expect(srcRow).toBeVisible({ timeout: 30_000 })
      await srcRow.click()
      await expect(browseRow(page, `${remoteKey(env)}/src/a.ts`)).toBeVisible({ timeout: 30_000 })

      await untilTheMachineHasStamped(env, src)
      await untilTheMachineHasStamped(env, dir)
      fs.writeFileSync(path.join(src, 'b.ts'), 'export const b = 2\n')
      fs.writeFileSync(path.join(dir, 'top.txt'), 'new at the top\n')
      await expect(browseRow(page, `${remoteKey(env)}/src/b.ts`)).toBeVisible({ timeout: 30_000 })
      await expect(browseRow(page, `${remoteKey(env)}/top.txt`)).toBeVisible({ timeout: 30_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-63: a file made on the machine inside an open Browse folder while the Workbench is collapsed shows once the Workbench opens again', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      const src = path.join(dir, 'src')
      fs.mkdirSync(src)
      fs.writeFileSync(path.join(src, 'a.ts'), 'export const a = 1\n')
      await openRemoteSessionWorkbench(page, env)

      await showBrowse(page)
      const srcRow = browseRow(page, `${remoteKey(env)}/src`)
      await expect(srcRow).toBeVisible({ timeout: 30_000 })
      await srcRow.click()
      await expect(browseRow(page, `${remoteKey(env)}/src/a.ts`)).toBeVisible({ timeout: 30_000 })
      await untilTheMachineHasStamped(env, src)

      await workbenchIcon(page).click()
      await expect.poll(() => layoutState(page)).toBe('T1')
      await untilTwoHeartbeatsLeaveOut(env, src)
      fs.writeFileSync(path.join(src, 'b.ts'), 'export const b = 2\n')

      await workbenchIcon(page).click()
      await expect.poll(() => layoutState(page)).toBe('T2')
      await expect(browseRow(page, `${remoteKey(env)}/src/b.ts`)).toBeVisible({ timeout: 30_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-61: a commit made on the machine while the session sits idle clears remote Changes by itself, with no Reload', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      fs.writeFileSync(path.join(dir, '.gitignore'), 'NOTES.md\n')
      fs.writeFileSync(path.join(dir, 'tracked.txt'), 'one\n')
      gitInit(dir)
      gitCommitAll(dir)
      fs.writeFileSync(path.join(dir, 'tracked.txt'), 'one\ntwo\n')
      await openRemoteSessionWorkbench(page, env)
      await showChanges(page)
      await expect(page.locator('.wb-panel .cv-row[data-path="tracked.txt"]')).toBeVisible({
        timeout: 30_000
      })

      await untilTheMachineHasStamped(env, path.join(dir, '.git', 'logs', 'HEAD'))
      gitCommitAll(dir)
      await expect(page.locator('.wb-panel .cv-empty')).toHaveText('No changes against the base.', {
        timeout: 60_000
      })
    } finally {
      await quitAndClose(app)
    }
  })

  // PLATFORM§57
  test("E-RW-34: Browse's Reload lists the remote tree again, catching a change no folder's time shows (a file .gitignore stops hiding)", async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    try {
      const dir = remoteDir(env)
      fs.writeFileSync(path.join(dir, '.gitignore'), 'secret.txt\n')
      fs.writeFileSync(path.join(dir, 'secret.txt'), 'hidden at first\n')
      fs.writeFileSync(path.join(dir, 'tracked.txt'), 'one\n')
      gitInit(dir)
      gitCommitAll(dir)
      await openRemoteSessionWorkbench(page, env)

      await showBrowse(page)
      await expect(browseRow(page, `${remoteKey(env)}/tracked.txt`)).toBeVisible({
        timeout: 30_000
      })
      const secret = browseRow(page, `${remoteKey(env)}/secret.txt`)
      await expect(secret).toHaveCount(0)

      fs.writeFileSync(path.join(dir, '.gitignore'), '')
      await untilTheMachineHasStamped(env, dir)
      await expect(secret).toHaveCount(0)

      await page.locator(WORKBENCH.reload).click()
      await expect(secret).toBeVisible({ timeout: 30_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  // PLATFORM§33
  test("E-RW-41: Koloft's playwright-cli, run by Claude Code on the machine, drives that tab's Workbench browser through the address Koloft writes there but never opens a file or a local server of the Mac, not through a popup opened empty either, nor sees a popup the owner's page of the Mac opened and wrote into, or a report it made, also once that page is closed, and switching browser control off takes the address away", async ({
    env
  }) => {
    test.setTimeout(300_000)
    const server = await startEchoServer()
    env.extraArgs.push(hostResolverSwitch([PAGE_HOST_THAT_IS_NOT_THE_MAC]))
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const tabId = (await wsRows(page, REMOTE_WS_NAME).first().getAttribute('data-tab-id'))!
      const address = path.join(machineHome(env), '.koloft', 'tabs', `${tabId}.cdp`)
      await expect
        .poll(() => (fs.existsSync(address) ? fs.readFileSync(address, 'utf8') : ''), {
          timeout: 30_000
        })
        .toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/cdp\/[0-9a-f]{32}$/)

      const title = `remote-${Date.now().toString(36)}`
      const url = server
        .page('/remote', `<title>${title}</title><body>from the machine</body>`)
        .replace('127.0.0.1', PAGE_HOST_THAT_IS_NOT_THE_MAC)
      const onTheMac = server
        .page('/mac-only', '<title>mac-only-server</title>')
        .replace('127.0.0.1', NAME_OF_THIS_MAC_THAT_IS_NOT_LOCALHOST)
      const run = agentShell(page, tabId, A_CLI_STEP_FINISHES_WITHIN_MS)
      const unwrapped = async (command: string): Promise<string> =>
        (await run(command)).replace(/\n/g, '')
      expect(await unwrapped('command -v playwright-cli')).toMatch(
        /\.koloft\/m-[0-9a-f]+\/browser-bin\/playwright-cli/
      )
      expect(await unwrapped('command -v claude')).toMatch(/\.koloft\/m-[0-9a-f]+\/bin\/claude/)
      expect(await unwrapped(`playwright-cli open ${url}`)).toContain(`Page Title: ${title}`)
      await expect(page.locator(BROWSER.drivenTab)).toHaveCount(1, { timeout: 30_000 })

      const macFile = path.join(env.home, 'only-on-the-mac.html')
      fs.writeFileSync(macFile, '<title>only-on-the-mac</title>')
      const lastStep = (text: string): string => text.split('sh exit=').at(-2) ?? ''
      const refused = 'cannot reach files or servers of the Mac'
      expect(lastStep(await unwrapped(`playwright-cli goto file://${macFile}`))).toContain(refused)
      const toAMacServer = lastStep(await unwrapped(`playwright-cli goto ${onTheMac}`))
      expect(toAMacServer).toContain(refused)
      expect(toAMacServer).toContain('only localhost, 127.0.0.1 and [::1] mean the machine')
      await run(`playwright-cli eval "() => { location.href = 'file://${macFile}' }"`)
      await run(
        `playwright-cli eval "() => { location.href = '${onTheMac.replace(NAME_OF_THIS_MAC_THAT_IS_NOT_LOCALHOST, '127.0.0.2')}' }"`
      )
      expect(lastStep(await unwrapped('playwright-cli eval "() => location.href"'))).toContain(url)
      for (const from of ['window', "window.open('')"])
        expect(
          lastStep(
            await unwrapped(
              `playwright-cli eval "() => ${from}.fetch('${onTheMac}', { mode: 'no-cors' }).then(() => 'reached', () => 'blocked')"`
            )
          )
        ).toContain('"blocked"')
      await run(`playwright-cli eval "() => { window.open('${onTheMac}') }"`)
      await run(
        `playwright-cli eval "() => { for (const to of ['${onTheMac}', 'file://${macFile}']) window.open('').location = to }"`
      )
      expect(lastStep(await unwrapped('playwright-cli eval "() => location.href"'))).toContain(url)
      const poppedTitle = `popped-${Date.now().toString(36)}`
      const popped = server
        .page('/popped', `<title>${poppedTitle}</title>`)
        .replace('127.0.0.1', PAGE_HOST_THAT_IS_NOT_THE_MAC)
      await run(
        `playwright-cli eval "() => { window.open('', '_blank', 'width=400,height=300').location = '${popped}' }"`
      )
      await expect(tabByTitle(page, poppedTitle)).toHaveCount(1, { timeout: 30_000 })
      const tabList = async (): Promise<string> =>
        lastStep(await unwrapped('playwright-cli tab-list'))
      const poppedAt = (await tabList())
        .split(`[${poppedTitle}]`)[0]
        .match(/\d+(?=:)/g)
        ?.at(-1)
      await run(`playwright-cli tab-select ${poppedAt}`)
      expect(lastStep(await unwrapped('playwright-cli eval "() => document.title"'))).toContain(
        `"${poppedTitle}"`
      )
      expect(server.count('/popped')).toBe(1)

      const drivenBefore = await page.locator(BROWSER.drivenTab).count()
      const ownersPage = server
        .page(
          '/owners-page',
          '<title>owners-page-on-the-mac</title><button id="write">write</button><button id="report">report</button><script>' +
            'document.getElementById("report").onclick = () => { window.open(URL.createObjectURL(' +
            'new Blob(["<title>reported-by-the-mac</title>r"], { type: "text/html" }))) };' +
            'document.getElementById("write").onclick = () => { const w = window.open("");' +
            'w.document.write("<title>written-by-the-mac</title>w"); w.document.close() }</script>'
        )
        .replace('127.0.0.1', NAME_OF_THIS_MAC_THAT_IS_NOT_LOCALHOST)
      await newWebTab(page)
      await typeInAddressBar(page, ownersPage)
      await (await guestByUrl(app, '/owners-page')).click('#write')
      await expect(tabByTitle(page, 'written-by-the-mac')).toHaveCount(1, { timeout: 30_000 })
      const ownersTab = tabByTitle(page, 'owners-page-on-the-mac')
      await ownersTab.click()
      await (await guestByUrl(app, '/owners-page')).click('#report')
      await expect(tabByTitle(page, 'reported-by-the-mac')).toHaveCount(1, { timeout: 30_000 })
      const seesOnlyItsOwn = async (): Promise<void> => {
        const listed = await tabList()
        expect(listed).toContain(poppedTitle)
        expect(listed).not.toContain('by-the-mac')
        expect(listed).not.toContain('on-the-mac')
      }
      await seesOnlyItsOwn()
      await ownersTab.locator(BROWSER.tabCloseIn).click()
      await expect(ownersTab).toHaveCount(0)
      await seesOnlyItsOwn()
      await expect(page.locator(BROWSER.drivenTab)).toHaveCount(drivenBefore)

      await run('playwright-cli tab-select 0')
      expect(lastStep(await unwrapped(`playwright-cli tab-new file://${macFile}`))).toContain(
        refused
      )
      await page.locator(BROWSER.drivenTab).first().click()
      await run('playwright-cli close')
      await typeInAddressBar(page, `file://${macFile}`)
      await page.waitForTimeout(A_REFUSED_LOAD_SETTLES_MS)
      const titles = await app.evaluate(({ webContents }) =>
        webContents.getAllWebContents().map((w) => w.getTitle())
      )
      expect(titles).not.toContain('only-on-the-mac')
      expect(titles).not.toContain('mac-only-server')
      expect(server.count('/mac-only')).toBe(0)

      await page.evaluate(() => window.api.settings.set({ browserControl: false }))
      await expect.poll(() => fs.existsSync(address), { timeout: 30_000 }).toBe(false)
    } finally {
      await quitAndClose(app)
      await server.close()
    }
  })
})
